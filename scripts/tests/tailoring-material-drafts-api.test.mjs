import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
const { NextRequest, NextResponse } = require('next/server')
const compile = (file, overrides) => {
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', code)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}
const request = (url, body) => new NextRequest(`http://localhost${url}`, body ? { method: 'POST', body: JSON.stringify(body) } : undefined)
const fail = (error, status = 400) => NextResponse.json({ error }, { status })
const staff = { name: 'Test staff', role: 'fc', teamRole: 'staff', storeId: 'fc', teamMemberId: 'staff-1' }

test('staff can resume, save and bill another account’s draft only within its store and bill kind', async () => {
  const second = { ...staff, name: 'Other staff', teamMemberId: 'staff-2' }
  const owner = appModule('../_server/checkout-draft').checkoutDraftOwner(staff)
  const rows = [], calls = []
  const admin = {
    from: table => {
      assert.equal(table, 'offline_checkout_drafts')
      const filters = []
      const matches = row => filters.every(([key, value]) => {
        const actual = key === 'data->editing' ? row.data.editing ?? null
          : key === 'data->editing->>orderId' ? row.data.editing?.orderId : row[key]
        return actual === value
      })
      const query = { select: () => query, eq: (key, value) => { filters.push([key, value]); return query },
        is: (key, value) => { filters.push([key, value]); return query }, order: () => query,
        range: async () => ({ data: rows.filter(matches), error: null }),
        maybeSingle: async () => ({ data: rows.find(matches) || null, error: null }) }
      return query
    },
    rpc: async (name, args) => {
      calls.push([name, args])
      const row = rows.find(item => item.id === (args.p_request.draftId || args.p_request.id))
      if (name === 'save_offline_checkout_draft') {
        if (row && (row.completed_order_id || row.revision !== args.p_request.expectedRevision)) return { error: { message: 'Draft changed or already billed' } }
        if (row) { row.data = args.p_request.data; row.revision++ }
        else rows.push({ id: args.p_request.id, owner_key: args.p_owner, store_id: args.p_request.storeId, bill_kind: args.p_request.billKind,
          data: args.p_request.data, revision: 1, completed_order_id: null })
        return { data: { id: args.p_request.id, revision: row?.revision || 1 }, error: null }
      }
      if (row.revision !== args.p_request.draftRevision || row.completed_order_id) return { error: { message: 'Draft changed or already billed' } }
      row.completed_order_id = args.p_request.orderId
      return { data: {}, error: null }
    },
  }
  const api = session => compile('src/app/api/fc/drafts/route.ts', {
    '@/lib/team-server': { teamRequestContext: async () => ({ session, admin }), teamFail: fail,
      isOfflineAdmin: value => ['admin', 'owner'].includes(value.role) },
  })
  const body = { id: randomUUID(), requestId: randomUUID(), expectedRevision: 0, storeId: 'fc', billKind: 'tailoring',
    data: { orderId: randomUUID(), customerId: '', customerName: 'Fixture', phone: '', address: '', orderDate: '', advance: '', paymentMode: '',
      notes: '', expandedJob: '', jobSections: {}, discountSelection: {}, lines: [], customerJobs: [], step: 0 } }
  assert.equal((await api(staff).POST(request('/api/fc/drafts', body))).status, 200)
  const list = await api(second).GET(request('/api/fc/drafts?storeId=fc&billKind=tailoring'))
  assert.equal((await list.json()).drafts.length, 1)
  const url = `/api/fc/drafts?storeId=fc&billKind=tailoring&id=${body.id}`
  const resumed = await api(second).GET(request(url))
  assert.equal(resumed.status, 200)
  assert.equal((await resumed.json()).draft.owner_key, undefined)
  assert.equal((await api(second).GET(request(`/api/fc/drafts?storeId=br&billKind=tailoring&id=${body.id}`))).status, 403)
  const bothStores = { ...second, storeId: 'both' }
  assert.equal((await api(bothStores).GET(request(`/api/fc/drafts?storeId=br&billKind=tailoring&id=${body.id}`))).status, 404)
  assert.equal((await api(bothStores).POST(request('/api/fc/drafts', { ...body, storeId: 'br', expectedRevision: 1 }))).status, 404)
  assert.equal((await api(second).POST(request('/api/fc/drafts', { ...body, requestId: randomUUID(), expectedRevision: 1,
    data: { ...body.data, customerName: 'Updated' }, owner_key: 'forged' }))).status, 200)
  assert.equal(calls.at(-1)[1].p_owner, owner)
  assert.equal((await api(staff).POST(request('/api/fc/drafts', { ...body, requestId: randomUUID(), expectedRevision: 1 }))).status, 409)
  assert.equal((await api(second).POST(request('/api/fc/drafts', { ...body, billKind: 'product', expectedRevision: 2 }))).status, 404)
  assert.equal((await api(second).POST(request('/api/fc/drafts', { ...body, expectedRevision: 2, data: { ...body.data, orderId: randomUUID() } }))).status, 404)
  rows[0].data.costPrice = 42
  assert.equal((await api(second).GET(request(url))).status, 403)
  assert.equal((await api(second).POST(request('/api/fc/drafts', { ...body, expectedRevision: 2 }))).status, 403)
  delete rows[0].data.costPrice
  const checkout = legacyApi('src/app/api/fc/checkout/route.ts', admin, second)
  const bill = { requestId: randomUUID(), orderId: body.data.orderId, billKind: 'tailoring', customerId: 'legacy',
    storeId: 'fc', customerName: 'Fixture', phone: '', items: [], customerJobs: [], advancePaid: 0,
    draftId: body.id, draftRevision: 2, draftOwner: 'forged' }
  assert.equal((await checkout.POST(request('/api/fc/checkout', bill))).status, 200)
  assert.equal(calls.at(-1)[1].p_request.draftOwner, owner)
  assert.equal((await api(staff).GET(request(url))).status, 404)
  assert.equal((await api(second).POST(request('/api/fc/drafts', { ...body, expectedRevision: 2 }))).status, 409)

  const firstAdmin = { name: 'Owner A', role: 'owner' }, otherAdmin = { name: 'Owner B', role: 'owner' }
  const editId = randomUUID(), editOrderId = randomUUID()
  rows.push({ id: editId, owner_key: appModule('../_server/checkout-draft').checkoutDraftOwner(firstAdmin),
    store_id: 'fc', bill_kind: 'product', data: { orderId: editOrderId, editing: { orderId: editOrderId } }, revision: 1, completed_order_id: null })
  const editUrl = `/api/fc/drafts?storeId=fc&billKind=product&id=${editId}&editOrderId=${editOrderId}`
  assert.equal((await api(firstAdmin).GET(request(editUrl))).status, 200)
  assert.equal((await api(otherAdmin).GET(request(editUrl))).status, 404)
  assert.equal((await api(firstAdmin).GET(request(`/api/fc/drafts?storeId=fc&billKind=product&id=${editId}`))).status, 404)
  const resolve = appModule('../_server/checkout-draft').resolveCheckoutDraftOwner
  assert.equal((await resolve(admin, firstAdmin, editId, 'fc', 'product', editOrderId, false, false)).status, 404)
  assert.equal((await resolve(admin, otherAdmin, editId, 'fc', 'product', editOrderId, true, false)).status, 404)
})
test('draft API shares ordinary drafts by store, validates writes and never calls billing', async () => {
  const calls = [], filters = []
  const admin = {
    from: table => {
      calls.push(table)
      const query = { select: () => query, eq: (key, value) => { filters.push([key, value]); return query }, is: (key, value) => { filters.push([key, value]); return query },
        order: () => query, range: async () => ({ data: [], error: null }), maybeSingle: async () => ({ data: null, error: null }) }
      return query
    },
    rpc: async (name, parameters) => { calls.push([name, parameters]); return { data: { id: parameters.p_request.id, revision: 1 }, error: null } },
  }
  const api = session => compile('src/app/api/fc/drafts/route.ts', { '@/lib/team-server': { teamRequestContext: async () => session ? { session, admin } : { response: fail('Sign in', 401) }, teamFail: fail } })
  assert.equal((await api(null).GET(request('/api/fc/drafts?storeId=fc&billKind=tailoring'))).status, 401)
  assert.equal((await api(staff).GET(request('/api/fc/drafts?storeId=br&billKind=tailoring'))).status, 403)
  assert.equal(calls.length, 0)
  assert.equal((await api(staff).GET(request('/api/fc/drafts?storeId=fc&billKind=tailoring'))).status, 200)
  assert.ok(!filters.some(([field]) => field === 'owner_key'))
  assert.ok(filters.some(([field, value]) => field === 'completed_order_id' && value === null))
  assert.ok(filters.some(([field, value]) => field === 'data->editing' && value === null))
  const body = { id: randomUUID(), requestId: randomUUID(), expectedRevision: 0, storeId: 'fc', billKind: 'tailoring',
    data: { orderId: randomUUID(), customerId: 'legacy', customerName: 'Test', phone: '', address: '', orderDate: '', advance: '', paymentMode: 'Cash', notes: '', expandedJob: '', jobSections: {}, discountSelection: {},
      lines: [], customerJobs: [{ id: randomUUID(), type: '', quantity: 1, serviceCharge: 0, addonCharges: 0, dueDate: '', measurements: {}, addons: [], designPhotos: [], measurementPhotos: [] }], step: 2 } }
  const response = await api(staff).POST(request('/api/fc/drafts', body))
  assert.equal(response.status, 200)
  assert.equal(calls.at(-1)[0], 'save_offline_checkout_draft')
  assert.equal(calls.at(-1)[1].p_request.data.jobCount, 1)
  const landscapeBook = { version: 1, layout: 'landscape', background: 'blank', strokes: [{ color: '#000000', width: 4, points: [[950, 500]] }], images: [] }
  const landscapeJob = { ...body.data.customerJobs[0], measurementBook: landscapeBook }
  assert.equal((await api(staff).POST(request('/api/fc/drafts', { ...body, data: { ...body.data, customerJobs: [landscapeJob] } }))).status, 200)
  assert.deepEqual(calls.at(-1)[1].p_request.data.customerJobs[0].measurementBook, landscapeBook)
  assert.equal((await api(staff).POST(request('/api/fc/drafts', { ...body, data: { ...body.data, lines: [{ id: 'stock' }] } }))).status, 400)
  const invalidBook = { ...body.data.customerJobs[0], measurementBook: { version: 1, background: 'blank', strokes: [], images: [{ src: 'javascript:bad' }] } }
  assert.equal((await api(staff).POST(request('/api/fc/drafts', { ...body, data: { ...body.data, customerJobs: [invalidBook] } }))).status, 400)
  const product = { ...body, billKind: 'product', data: { ...body.data, customerJobs: [], step: 3, productView: 'review' } }
  assert.equal((await api(staff).POST(request('/api/fc/drafts', product))).status, 200)
  assert.equal(calls.at(-1)[1].p_request.data.productView, 'review')
  assert.equal((await api(staff).POST(request('/api/fc/drafts', { ...product, data: { ...product.data, step: 1 } }))).status, 400)
  assert.equal((await api(staff).POST(request('/api/fc/drafts', { ...product, data: { ...product.data, productView: 'unknown' } }))).status, 400)
  assert.equal((await api(staff).POST(request('/api/fc/drafts', { ...body, data: { ...body.data, productView: 'review' } }))).status, 400)
})

test('edit-progress drafts are admin-only, tied to the original order/store and never apply financial changes', async () => {
  const orderId = randomUUID(), draftId = randomUUID(), calls = [], filters = []
  let originalStore = 'br'
  const admin = {
    from: table => {
      calls.push(table)
      const query = { select: () => query, eq: (key, value) => { filters.push([table, key, value]); return query },
        is: (key, value) => { filters.push([table, key, value]); return query }, order: () => query,
        range: async () => ({ data: [], error: null }),
        maybeSingle: async () => ({ data: table === 'offline_orders' ? { data: { unifiedCheckout: true, storeId: originalStore, checkoutRevision: 8 } } : null, error: null }) }
      return query
    },
    rpc: async (name, parameters) => { calls.push([name, parameters]); return { data: { id: draftId, revision: 1 }, error: null } },
  }
  const owner = { name: 'Owner', role: 'owner' }
  const api = session => compile('src/app/api/fc/drafts/route.ts', {
    '@/lib/team-server': { teamRequestContext: async () => ({ session, admin }), teamFail: fail,
      isOfflineAdmin: value => ['admin', 'owner'].includes(value.role) },
  })
  const body = { id: draftId, requestId: randomUUID(), expectedRevision: 0, storeId: 'br', billKind: 'product',
    data: { orderId, customerId: '', customerName: '', phone: '', address: '', orderDate: '', advance: '', paymentMode: '', notes: '', expandedJob: '',
      jobSections: {}, discountSelection: {}, lines: [], customerJobs: [], step: 0,
      editing: { orderId, expectedRevision: 7, reason: '', preserveDiscount: true } } }
  assert.equal((await api(staff).POST(request('/api/fc/drafts', { ...body, storeId: 'fc' }))).status, 403)
  assert.equal((await api(staff).GET(request(`/api/fc/drafts?storeId=fc&billKind=product&editOrderId=${orderId}`))).status, 403)
  assert.equal(calls.length, 0)
  const response = await api(owner).POST(request('/api/fc/drafts', body))
  assert.equal(response.status, 200, 'Incomplete progress can be saved even if the original revision has since changed')
  assert.equal(calls.at(-1)[0], 'save_offline_checkout_draft')
  assert.equal(calls.at(-1)[1].p_request.data.editing.expectedRevision, 7)
  const review = { ...body, data: { ...body.data, step: 3, productView: 'review' } }
  assert.equal((await api(owner).POST(request('/api/fc/drafts', review))).status, 200)
  assert.equal(calls.at(-1)[1].p_request.data.productView, 'review')
  assert.equal((await api(owner).POST(request('/api/fc/drafts', { ...review, data: { ...review.data, step: 1 } }))).status, 400)
  assert.ok(calls.filter(Array.isArray).every(([name]) => name === 'save_offline_checkout_draft'))
  assert.equal((await api(owner).GET(request(`/api/fc/drafts?storeId=br&billKind=product&editOrderId=${orderId}`))).status, 200)
  assert.ok(filters.some(([table, key, value]) => table === 'offline_checkout_drafts' && key === 'data->editing->>orderId' && value === orderId))
  assert.ok(filters.some(([table, key, value]) => table === 'offline_checkout_drafts' && key === 'owner_key'
    && value === appModule('../_server/checkout-draft').checkoutDraftOwner(owner)))
  originalStore = 'fc'
  assert.equal((await api(owner).POST(request('/api/fc/drafts', body))).status, 404)
  const badIdentity = { ...body, data: { ...body.data, editing: { ...body.data.editing, orderId: randomUUID() } } }
  assert.equal((await api(owner).POST(request('/api/fc/drafts', badIdentity))).status, 400)
})

function legacyApi(file, admin, session) {
  const keys = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'], previous = keys.map(key => process.env[key])
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture'
  try {
    return compile(file, { '@supabase/supabase-js': { createClient: () => admin }, '@/lib/server-auth': { getSessionUser: () => session },
      '@/lib/team-auth': { activeTeamSession: async () => ({ session }), logTeamActivity: async () => {}, teamDiscountSelection: value => value } })
  } finally { keys.forEach((key, i) => previous[i] === undefined ? delete process.env[key] : process.env[key] = previous[i]) }
}
test('customer history, profile updates and split checkout accept a saved legacy text customer ID', async () => {
  const calls = []
  const orderId = randomUUID()
  const admin = { from: table => {
    const query = { select: () => query, eq: () => query, order: () => query,
      maybeSingle: async () => ({ data: table === 'offline_checkout_drafts'
        ? { owner_key: appModule('../_server/checkout-draft').checkoutDraftOwner(staff), store_id: 'fc', bill_kind: 'tailoring', data: { orderId } }
        : { id: 'legacy-customer', data: { id: 'stale-id', name: 'Fixture', storeTags: ['fc'] } }, error: null }),
      range: async () => ({ data: [], error: null }) }
    return query
  }, rpc: async (name, body) => { calls.push([name, body]); return { data: name === 'manage_offline_customer' ? { customer: { id: 'legacy-customer', name: 'Updated' } } : {}, error: null } } }
  const api = legacyApi('src/app/api/fc/customers/route.ts', admin, staff)
  const history = await api.GET(request('/api/fc/customers?customerId=legacy-customer'))
  assert.equal(history.status, 200)
  assert.equal((await history.json()).customer.id, 'legacy-customer')
  assert.equal((await api.POST(request('/api/fc/customers', { action: 'update', requestId: randomUUID(), customerId: 'legacy-customer', updates: { name: 'Updated' } }))).status, 200)
  const checkout = legacyApi('src/app/api/fc/checkout/route.ts', admin, staff)
  const response = await checkout.POST(request('/api/fc/checkout', { requestId: randomUUID(), orderId, billKind: 'tailoring', customerId: 'legacy-customer',
    storeId: 'fc', customerName: 'Fixture', phone: '', items: [], customerJobs: [{ type: 'Kurta' }], advancePaid: 0,
    draftId: randomUUID(), draftRevision: 1, draftOwner: 'injected-other-owner' }))
  assert.equal(response.status, 200)
  assert.equal(calls.at(-1)[1].p_request.customerId, 'legacy-customer')
  assert.equal(calls.at(-1)[1].p_request.draftOwner, appModule('../_server/checkout-draft').checkoutDraftOwner(staff))
})

test('Sayali can select an FC customer for BR bills without seeing the FC bill or customer history', async () => {
  const sayali = { name: 'BR staff', role: 'fc', teamRole: 'staff', storeId: 'br', teamMemberId: '7e00f447-4a98-49fd-a0d0-da8519068584' }
  const customer = { id: 'existing', data: { name: 'Existing', phone: '123', address: 'Address', storeTags: ['fc'],
    measurementHistory: [{ orderId: 'fc-order' }], latestMeasurementProfile: { orderId: 'fc-order' } } }
  const orders = [
    { id: 'fc-order', data: { customerId: 'existing', customerName: 'Existing', storeId: 'fc', garments: [] } },
    { id: 'br-order', data: { customerId: 'existing', customerName: 'Existing', storeId: 'br', garments: [] } },
  ]
  const admin = { from: table => {
    const query = { select: () => query, eq: () => query, order: () => query,
      maybeSingle: async () => ({ data: table === 'offline_customers' ? customer : null, error: null }),
      range: async () => ({ data: orders, error: null }) }
    return query
  } }
  const api = legacyApi('src/app/api/fc/customers/route.ts', admin, sayali)
  const response = await api.GET(request('/api/fc/customers?customerId=existing'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.deepEqual(body.orders.map(order => order.id), ['br-order'])
  assert.equal(body.customer.name, 'Existing')
  assert.equal(body.customer.latestMeasurementProfile, undefined)
  assert.deepEqual(body.measurementHistory, [])
  customer.data.storeTags = ['fc', 'br']
  customer.data.measurementHistory = [{ orderId: 'fc-order' }, { orderId: 'br-order' }]
  const sharedBody = await (await api.GET(request('/api/fc/customers?customerId=existing'))).json()
  assert.deepEqual(sharedBody.measurementHistory.map(entry => entry.orderId), ['br-order'])
  assert.equal(sharedBody.customer.latestMeasurementProfile, undefined)
  customer.data.storeTags = ['fc']
  const otherBrStaff = { ...sayali, teamMemberId: '414fba42-63f8-4e75-a430-8e2d560459db' }
  assert.equal((await legacyApi('src/app/api/fc/customers/route.ts', admin, otherBrStaff).GET(request('/api/fc/customers?customerId=existing'))).status, 403)
  customer.data.storeTags = ['br']
  const fcStaff = { ...staff, teamMemberId: 'fc-staff' }
  const fcResponse = await legacyApi('src/app/api/fc/customers/route.ts', admin, fcStaff).GET(request('/api/fc/customers?customerId=existing'))
  assert.equal(fcResponse.status, 200)
  const fcBody = await fcResponse.json()
  assert.deepEqual(fcBody.orders.map(order => order.id), ['fc-order'])
  assert.equal(fcBody.customer.latestMeasurementProfile, undefined)
})

test('customer merge requires an owner, same-origin confirmation and an installed merge RPC', async () => {
  const calls = []
  let rpcError = null
  const admin = { rpc: async (name, body) => {
    calls.push([name, body])
    return rpcError ? { data: null, error: rpcError } : { data: { targetId: 'target', sourceId: 'source', ordersMoved: 1 }, error: null }
  } }
  const owner = { name: 'Owner', role: 'owner' }
  const body = { action: 'merge', requestId: randomUUID(), targetId: 'target', sourceId: 'source',
    targetRevision: 0, sourceRevision: 1, targetUpdatedAt: null, sourceUpdatedAt: '2026-01-01', confirmed: true }
  const send = (api, value, headers = { origin: 'https://app.invalid' }) => api.POST(new NextRequest('https://app.invalid/api/fc/customers', {
    method: 'POST', headers, body: JSON.stringify(value),
  }))
  const ownerApi = legacyApi('src/app/api/fc/customers/route.ts', admin, owner)
  const staffApi = legacyApi('src/app/api/fc/customers/route.ts', admin, staff)
  assert.equal((await send(staffApi, body)).status, 403)
  assert.equal((await send(ownerApi, body, { origin: 'https://other.invalid' })).status, 403)
  assert.equal((await send(ownerApi, { ...body, confirmed: false })).status, 400)
  assert.equal((await send(ownerApi, { ...body, sourceId: body.targetId })).status, 400)
  assert.equal(calls.length, 0)
  rpcError = { code: 'PGRST202', message: 'missing function' }
  const unavailable = await send(ownerApi, body)
  assert.equal(unavailable.status, 503)
  assert.match((await unavailable.json()).error, /No customers were changed/)
  rpcError = null
  const result = await send(ownerApi, body)
  assert.equal(result.status, 200)
  assert.equal((await result.json()).ordersMoved, 1)
  assert.equal(calls.at(-1)[0], 'merge_offline_customers')
  assert.equal(calls.at(-1)[1].p_role, 'owner')
  assert.deepEqual(calls.at(-1)[1].p_request, body)
})

test('checkout rejects book writes until the database migration is ready', async () => {
  const calls = []
  let ready = false
  const admin = { rpc: async (name) => {
    calls.push(name)
    if (name === 'measurement_book_ready') return ready ? { data: true, error: null } : { data: null, error: { code: 'PGRST202' } }
    return { data: {}, error: null }
  } }
  const api = legacyApi('src/app/api/fc/checkout/route.ts', admin, { name: 'Owner', role: 'owner' })
  const body = { requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc', items: [],
    customerJobs: [{ measurementBook: { version: 1, background: 'lined', strokes: [], images: [] } }], advancePaid: 0 }
  assert.equal((await api.POST(request('/api/fc/checkout', body))).status, 503)
  assert.deepEqual(calls, ['measurement_book_ready'])
  ready = true
  assert.equal((await api.POST(request('/api/fc/checkout', body))).status, 200)
  assert.equal(calls.at(-1), 'unified_offline_checkout')
  body.customerJobs[0].measurementBook.version = 2
  assert.equal((await api.POST(request('/api/fc/checkout', body))).status, 400)
})

test('advanced drawings require their own migration before checkout', async () => {
  const calls = []
  let advancedReady = false
  const admin = { rpc: async name => {
    calls.push(name)
    if (name === 'measurement_book_ready') return { data: true, error: null }
    if (name === 'measurement_book_v2_ready') return advancedReady ? { data: true, error: null } : { data: null, error: { code: 'PGRST202' } }
    return { data: {}, error: null }
  } }
  const api = legacyApi('src/app/api/fc/checkout/route.ts', admin, { name: 'Owner', role: 'owner' })
  const book = { version: 2, layout: 'landscape', background: 'lined', strokes: [], images: [], texts: [], layers: [{ id: 'layer-1', name: 'Layer 1', visible: true }] }
  const body = { requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc', items: [], customerJobs: [{ measurementBook: book }], advancePaid: 0 }
  assert.equal((await api.POST(request('/api/fc/checkout', body))).status, 503)
  assert.deepEqual(calls, ['measurement_book_ready', 'measurement_book_v2_ready'])
  advancedReady = true
  assert.equal((await api.POST(request('/api/fc/checkout', body))).status, 200)
  assert.equal(calls.at(-1), 'unified_offline_checkout')
})

test('drawing setup reports an uninstalled upgrade without disabling legacy drawing', async () => {
  let advancedError = { code: 'PGRST202' }
  const admin = { rpc: async name => name === 'measurement_book_ready' ? { data: true, error: null } : { data: advancedError ? null : true, error: advancedError } }
  const api = compile('src/app/api/fc/measurement-book/route.ts', { '@/lib/team-server': { teamRequestContext: async () => ({ session: staff, admin }), teamFail: fail } })
  let response = await api.GET(request('/api/fc/measurement-book'))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).advancedReady, false)
  advancedError = { code: 'unexpected' }
  response = await api.GET(request('/api/fc/measurement-book'))
  assert.equal(response.status, 503)
  advancedError = null
  response = await api.GET(request('/api/fc/measurement-book'))
  assert.equal((await response.json()).advancedReady, true)
})

test('draft saving blocks layered drawings until the upgrade is ready', async () => {
  const calls = []
  let ready = false
  const admin = { rpc: async name => {
    calls.push(name)
    if (name === 'measurement_book_v2_ready') return ready ? { data: true, error: null } : { data: null, error: { code: 'PGRST202' } }
    return { data: { revision: 1 }, error: null }
  } }
  const api = compile('src/app/api/fc/drafts/route.ts', {
    '@/lib/team-server': { teamRequestContext: async () => ({ session: staff, admin }), teamFail: fail, isOfflineAdmin: () => false },
    '../_server/checkout-draft': { resolveCheckoutDraftOwner: async () => ({ owner: 'test' }) },
  })
  const book = { version: 2, layout: 'landscape', background: 'lined', strokes: [], images: [], texts: [], layers: [{ id: 'layer-1', name: 'Layer 1', visible: true }] }
  const job = { id: randomUUID(), type: 'Kurta', quantity: 1, serviceCharge: 0, addonCharges: 0, measurements: {}, addons: [], designPhotos: [], measurementPhotos: [], measurementBook: book }
  const body = { id: randomUUID(), requestId: randomUUID(), expectedRevision: 0, storeId: 'fc', billKind: 'tailoring',
    data: { orderId: randomUUID(), customerName: '', customerId: '', phone: '', address: '', orderDate: '', advance: '', paymentMode: '', notes: '', expandedJob: '', jobSections: {}, discountSelection: {}, lines: [], customerJobs: [job], step: 0 } }
  assert.equal((await api.POST(request('/api/fc/drafts', body))).status, 503)
  assert.deepEqual(calls, ['measurement_book_v2_ready'])
  ready = true
  assert.equal((await api.POST(request('/api/fc/drafts', body))).status, 200)
  assert.equal(calls.at(-1), 'save_offline_checkout_draft')
})
