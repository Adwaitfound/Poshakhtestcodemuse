import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function compile(path, resolve) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  new Function('require', 'module', 'exports', code)(resolve, module, module.exports)
  return module.exports
}
const helper = compile('src/app/api/fc/_server/tailoring-order.ts', name => appModule(name) || require(name))
function api(user, rows, active = true, customers = [], customerError = null) {
  const calls = []
  let detail = false
  const client = {
    from(table) {
      calls.push(table)
      const query = {
        select() { return query }, eq(field) { detail = field === 'id'; return query },
        or() { return query }, order() { return query },
        async in(field, ids) {
          assert.equal(table, 'offline_customers')
          assert.equal(field, 'id')
          return { data: customers.filter(customer => ids.includes(customer.id)), error: customerError }
        },
        async maybeSingle() { return { data: rows[0] || null, error: null } },
        async range(start, end) { return { data: rows.slice(start, end + 1).map(row => ({ id: row.id, list_data: row.data, created_at: row.created_at })), error: null } },
      }
      return query
    },
  }
  const keys = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
  const previous = keys.map(key => process.env[key])
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    return { ...compile('src/app/api/fc/tailoring/route.ts', name => {
      if (name === '../_server/tailoring-order') return helper
      if (name === '@supabase/supabase-js') return { createClient: () => client }
      if (name === '@/lib/server-auth') return { getSessionUser: () => user }
      if (name === '@/lib/team-auth') return { activeTeamSession: async () => ({ session: active ? user : null }), logTeamActivity: async () => {} }
      if (name === '@/lib/offline-order-media') return { storeOfflineOrderMedia: async () => { throw new Error('Read routes must not write media') } }
      return appModule(name) || require(name)
    }), calls }
  } finally {
    keys.forEach((key, index) => previous[index] === undefined ? delete process.env[key] : process.env[key] = previous[index])
  }
}
const request = query => ({ nextUrl: new URL(`https://example.invalid/api/fc/tailoring?${query}`) })
const staff = { name: 'FC Staff', role: 'fc', teamRole: 'staff', storeId: 'fc' }
const legacy = { id: 'old-order', data: { storeId: 'fc', garmentType: 'Blouse', garments: [], measurements: { chest: '36' }, measurementPhotos: ['secret-photo'], costPrice: 123 } }

test('customer name edits appear on full orders, queues and reprinted bills while saved records stay unchanged', async () => {
  const profile = { id: 'customer-a', name: 'Original name', profileRevision: 1 }
  const saved = { ...legacy, data: { ...legacy.data, customerId: profile.id, customerName: 'Original name', totalBill: 800, advancePaid: 300 } }
  const snapshot = structuredClone(saved)
  const routes = api(staff, [saved], true, [profile])
  assert.equal((await (await routes.GET(request('orderId=old-order'))).json()).order.customerName, 'Original name')
  Object.assign(profile, { name: 'Corrected name', profileRevision: 2 })
  const detail = (await (await routes.GET(request('orderId=old-order'))).json()).order
  assert.equal(detail.customerName, 'Corrected name')
  assert.equal(appModule('@/lib/offline-bill').orderReceipt(detail).customerName, 'Corrected name')
  assert.equal((await (await routes.GET(request('storeId=fc'))).json()).orders[0].customerName, 'Corrected name')
  assert.equal(detail.totalBill, 800)
  assert.equal(detail.advancePaid, 300)
  assert.deepEqual(saved, snapshot)
})

test('customer name lookup failures are explicit and store denial does not read profiles', async () => {
  const saved = { ...legacy, data: { ...legacy.data, customerId: 'customer-a' } }
  const routes = api(staff, [saved], true, [], { message: 'Unavailable' })
  const response = await routes.GET(request('orderId=old-order'))
  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /Retry before printing/)
  const denied = api(staff, [{ ...saved, data: { ...saved.data, storeId: 'br' } }])
  assert.equal((await denied.GET(request('orderId=old-order'))).status, 403)
  assert.equal(denied.calls.includes('offline_customers'), false)
})

test('shared projection normalizes empty legacy garments, stable IDs and full detail without writes', () => {
  const original = JSON.stringify(legacy)
  const first = helper.normalizeTailoringOrder(legacy)
  assert.equal(first.garments.length, 1)
  assert.equal(first.garments[0].type, 'Blouse')
  assert.equal(first.garments[0].id, helper.normalizeTailoringOrder(legacy).garments[0].id)
  assert.equal(first.garments[0].id, helper.normalizeTailoringOrder({ ...legacy, data: { ...legacy.data, garments: [{ type: 'Blouse' }] } }).garments[0].id)
  assert.deepEqual(first.garments[0].measurementPhotos, ['secret-photo'])
  assert.equal(JSON.stringify(legacy), original)
  const summary = helper.tailoringQueueOrder(legacy)
  assert.equal(summary.garments[0].id, first.garments[0].id)
  assert.equal(JSON.stringify(summary).includes('secret-photo'), false)
  assert.equal('costPrice' in summary, false)
  const uk = helper.tailoringQueueOrder({ ...legacy, data: { ...legacy.data, source: 'customer-app', appMarket: 'GB', appIntakeKind: 'quote' } })
  assert.equal(uk.appMarket, 'GB')
  assert.equal(uk.appIntakeKind, 'quote')
})

test('delivered historical orders do not show unstaged garments as taken', () => {
  const row = { ...legacy, data: { ...legacy.data, status: 'Delivered', garments: [{ type: 'Blouse' }] } }
  assert.equal(helper.normalizeTailoringOrder(row).garments[0].tailoringStage, 'Delivered')
  assert.equal(helper.tailoringQueueOrder(row).garments[0].tailoringStage, 'Delivered')
  assert.equal(helper.normalizeTailoringOrder({ ...row, data: { ...row.data, status: 'Ready' } }).garments[0].tailoringStage, 'Taken')
  assert.equal(helper.normalizeTailoringOrder({ ...row, data: { ...row.data, garments: [{ type: 'Blouse', tailoringStage: 'Ready' }] } }).garments[0].tailoringStage, 'Ready')
})

test('store floor history includes recorded handovers without costs or photos', async () => {
  const events = [
    { action: 'send', stage: 'Sent to tailor', at: '2026-12-13T19:00:00Z', tailorName: 'First tailor', photos: ['private'] },
    { action: 'receive', stage: 'Received from tailor', at: '2026-12-15T10:00:00Z', tailorName: 'First tailor' },
    { action: 'send', stage: 'Sent to tailor', at: '2026-12-15T11:00:00Z', tailorName: 'Second tailor' },
    { action: 'receive', stage: 'Received from tailor', at: '2026-12-20T19:00:00Z', tailorName: 'Second tailor' },
  ]
  const saved = { id: 'fc-job', data: { storeId: 'fc', garments: [
    { id: 'job', type: 'Blouse', quantity: 2, tailorName: 'Second tailor', tailorCost: 123, tailoringStage: 'Sent to tailor', tailoringHistory: events },
  ] } }
  const routes = api({ name: 'Legacy FC', role: 'fc' }, [saved])
  const { orders } = await (await routes.GET(request('storeId=fc'))).json()
  assert.equal(orders[0].garments[0].tailoringHistory[0].photos, undefined)
  assert.equal(orders[0].garments[0].tailorCost, undefined)
  const { order } = await (await routes.GET(request('orderId=fc-job'))).json()
  assert.equal(order.garments[0].tailorCost, undefined)
  const { tailorHandoverTally } = appModule('@/lib/customer-tailoring')
  assert.deepEqual(tailorHandoverTally(orders, '2026-12-14', '2026-12-20'), [
    { tailor: 'First tailor', sent: 2, received: 2, outstanding: 0 },
    { tailor: 'Second tailor', sent: 2, received: 0, outstanding: 2 },
  ])
})

test('tailoring reads authenticate live sessions and enforce store ACL before returning full details', async () => {
  assert.equal((await api(null, [legacy]).GET(request('orderId=old-order'))).status, 401)
  assert.equal((await api({ name: 'Other', role: 'vendor' }, [legacy]).GET(request('storeId=fc'))).status, 403)
  assert.equal((await api(staff, [legacy], false).GET(request('storeId=fc'))).status, 401)
  assert.equal((await api(staff, [legacy]).GET(request('storeId=br'))).status, 403)
  assert.equal((await api(staff, [{ ...legacy, data: { ...legacy.data, storeId: 'br' } }]).GET(request('orderId=old-order'))).status, 403)
  const detail = await api(staff, [legacy]).GET(request('orderId=old-order'))
  assert.equal(detail.status, 200)
  assert.deepEqual((await detail.json()).order.garments[0].measurements, { chest: '36' })
  const protectedDetail = await (await api(staff, [legacy]).GET(request('orderId=old-order'))).json()
  assert.equal('costPrice' in protectedDetail.order, false)
  assert.equal(helper.protectOfflineCosts({ nested: { fabricCostPerMeter: 99, serviceCharge: 10 } }, staff).nested.fabricCostPerMeter, undefined)
  assert.equal(helper.protectOfflineCosts({ costPrice: 123 }, { role: 'owner' }).costPrice, 123)
  const product = { id: 'product', data: { billKind: 'product', storeId: 'fc', items: [{ id: 'stock', itemName: 'Silk' }] } }
  const productResponse = await api(staff, [product]).GET(request('orderId=product'))
  assert.equal(productResponse.status, 200)
  assert.equal((await productResponse.json()).order.items[0].itemName, 'Silk')
})

test('queue reads paginate and exclude product bills, photos and costs while retaining legacy job identity', async () => {
  const rows = Array.from({ length: 501 }, (_, index) => ({ ...legacy, id: `old-${index}` }))
  rows.push({ id: 'product', data: { billKind: 'product', storeId: 'fc', garments: [{ id: 'not-a-job' }] } })
  const response = await api(staff, rows).GET(request('storeId=fc'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.orders.length, 501)
  assert.equal(body.orders[500].garments.length, 1)
  assert.equal(JSON.stringify(body).includes('secret-photo'), false)
  assert.equal(JSON.stringify(body).includes('costPrice'), false)
})

test('read-only material enrichment never resolves another customer or store', async () => {
  const source = { customerId: 'customer', storeId: 'fc', billKind: 'product', orderNumber: 'FC-123',
    items: [{ id: 'line', itemName: 'Purchased silk' }] }
  const client = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data: source } }) }) }) }) }
  const order = { id: 'tailoring', customerId: 'customer', storeId: 'fc', relatedProductOrderId: 'source',
    garments: [{ id: 'job', sourceOrderId: 'source', sourceLineId: 'line' }] }
  const [saved] = await helper.enrichTailoringReferences(client, [order], staff)
  assert.equal(saved.relatedProductOrderNumber, 'FC-123')
  assert.equal(saved.garments[0].sourceItemName, 'Purchased silk')
  const [other] = await helper.enrichTailoringReferences(client, [{ ...order, customerId: 'other' }], staff)
  assert.equal(other.relatedProductOrderNumber, undefined)
  assert.equal(other.garments[0].sourceItemName, undefined)
  for (const invalid of [{ storeId: 'br' }, { status: 'Cancelled' }]) {
    const previous = { ...source }
    Object.assign(source, invalid)
    const [blocked] = await helper.enrichTailoringReferences(client, [order], staff)
    assert.equal(blocked.relatedProductOrderNumber, undefined)
    assert.equal(blocked.garments[0].sourceItemName, undefined)
    Object.assign(source, previous)
    delete source.status
  }
  assert.equal(order.garments[0].sourceItemName, undefined)
})

test('tailor payout range lists jobs sent to one tailor between inclusive dates', () => {
  const { tailorJobsSentInRange } = appModule('@/lib/customer-tailoring')
  const orders = [
    { id: 'o1', orderNumber: 'BR-R-1', customerName: 'Asha', status: 'Pending', garments: [
      { id: 'j1', type: 'Kurta', quantity: 1, tailorName: 'AZIM', tailoringStage: 'Received from tailor', tailoringHistory: [
        { action: 'send', stage: 'Sent to tailor', at: '2026-12-12T05:00:00Z', tailorName: 'AZI' },
        { action: 'receive', stage: 'Received from tailor', at: '2026-12-18T05:00:00Z', tailorName: 'Azeem Bhai' },
        { action: 'send', stage: 'Sent to tailor', at: '2026-12-20T05:00:00Z', tailorName: 'Azeem bhai' },
      ] },
      { id: 'j2', type: 'Blouse', quantity: 2, tailorName: 'Other', sentToTailor: { sentAt: '2026-12-15T05:00:00Z', sentBy: 'Sayali' } },
    ] },
    { id: 'o2', orderNumber: 'BR-R-2', customerName: 'Meera', status: 'Pending', garments: [
      { id: 'j3', type: 'Dress', quantity: 1, tailorName: 'Azeem Bhai', sentToTailor: { sentAt: '2026-12-24T18:00:00Z', sentBy: 'Sayali' } },
      { id: 'j4', type: 'Top', quantity: 1, tailorName: 'Azeem Bhai', sentToTailor: { sentAt: '2026-12-25T05:00:00Z', sentBy: 'Sayali' } },
    ] },
  ]
  const rows = tailorJobsSentInRange(orders, 'Azeem Bhai', '2026-12-12', '2026-12-24')
  assert.equal(rows.length, 2)
  assert.equal(new Set(rows.map(row => row.orderId)).size, 2)
  assert.deepEqual(rows[0].sentDates, ['2026-12-12', '2026-12-20'])
  assert.equal(rows[0].trips, 2)
  assert.equal(rows[0].tailor, 'Azeem')
  assert.deepEqual(rows[0].recordedNames, ['AZI', 'Azeem bhai'])
  assert.equal(rows[0].receivedDate, '2026-12-18')
  assert.deepEqual(rows[1].sentDates, ['2026-12-24'])
  assert.equal(tailorJobsSentInRange(orders, 'Azeem Bhai', '2026-12-24', '2026-12-12').length, 0)
})
