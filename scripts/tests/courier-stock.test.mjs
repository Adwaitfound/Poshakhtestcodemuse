import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  new Function('require', 'module', 'exports', code)(name => {
    if (name in overrides) return overrides[name]
    if (name.startsWith('@/')) return load(`src/${name.slice(2)}.ts`, overrides)
    if (name.startsWith('.')) { const file = resolve(dirname(path), `${name}.ts`); return load(existsSync(file) ? file : `${file}x`, overrides) }
    return require(name)
  }, module, module.exports)
  return module.exports
}
const payload = { awb: 'AWB-1', order_id: '#123', current_status: 'PICKED UP', shipment_status: 'PICKED UP', is_return: 0 }
function fixture() {
  const state = {
    enabled: true, eventState: 'pending', payload: { ...payload },
    orders: [{ id: 'order', shopifyOrderId: '44', orderNumber: '123', status: 'Order Placed', outfitId: 'stock' }],
    items: [{ id: 'line', title: 'Reviewed Shopify name', sku: 'BLUE-M', variantTitle: 'M/38', quantity: 3 }],
    shipments: [{ id: 'fulfillment1', status: 'SUCCESS', trackingInfo: [{ number: 'AWB-1' }],
      fulfillmentLineItems: { nodes: [{ quantity: 1, lineItem: { id: 'line' } }], pageInfo: { hasNextPage: false } } }],
    writes: [], calls: [], graphqlCalls: 0, stockError: null, mapped: true,
  }
  const admin = {
    from(table) {
      const query = {
        select: () => query, eq: () => query, in: () => query, neq: () => query,
        update: value => { state.writes.push({ table, value }); return query },
        single: async () => ({ data: table === 'courier_tracking_events'
          ? { id: 'event', payload: state.payload, state: state.eventState } : { enabled: state.enabled }, error: null }),
        limit: async () => ({ data: state.orders, error: null }),
        then: resolve => resolve({ error: null }),
      }
      return query
    },
    rpc: async (name, args) => { state.calls.push({ name, args }); return { data: { state: 'partially_dispatched' }, error: state.stockError } },
  }
  const helper = load('src/lib/courier-stock.ts', {
    './shopify': { shopifyGraphQL: async () => { state.graphqlCalls++; return { order: {
      id: 'gid://shopify/Order/44', name: '#123', cancelledAt: null, fulfillments: state.shipments,
      lineItems: { nodes: state.items, pageInfo: { hasNextPage: false } },
    } } } },
    './match-inventory': { findOutfitByTitle: async () => ({ id: 'stock' }) },
    './online-sku-store': { resolveOnlineSku: async () => state.mapped ? ({ product_id: 'stock', size: 'M' }) : null },
    './listing-combinations-store': { resolveListingTitle: async () => null },
  })
  return { helper, state, admin }
}

test('only outbound picked-up or transit statuses qualify, never labels, pickup booking, returns or delivery', () => {
  const { helper } = fixture()
  for (const status of ['PICKED UP', 'IN TRANSIT', 'picked_up', 'in-transit']) {
    assert.equal(helper.pickupConfirmed(helper.trackingUpdate({ ...payload, current_status: status, shipment_status: status })), true)
  }
  for (const status of ['AWB ASSIGNED', 'PICKUP SCHEDULED', 'PICKUP GENERATED', 'PICKUP EXCEPTION', 'RTO IN TRANSIT', 'DELIVERED', 'CANCELLED']) {
    assert.equal(helper.pickupConfirmed(helper.trackingUpdate({ ...payload, current_status: status })), false, status)
  }
  for (const is_return of [1, '1', true, 'true', 'unexpected']) {
    assert.equal(helper.pickupConfirmed(helper.trackingUpdate({ ...payload, is_return })), false)
  }
  assert.equal(helper.pickupConfirmed(helper.trackingUpdate({ ...payload, current_status: 'IN TRANSIT', shipment_status: 'SHIPPED' })), true)
  assert.equal(helper.pickupConfirmed(helper.trackingUpdate({ ...payload, current_status: 'IN TRANSIT', shipment_status: 'RTO IN TRANSIT' })), false)
  assert.throws(() => helper.trackingUpdate({ awb: '' }), /awb/)
})

test('verified AWB uses actual partial fulfillment quantity, not whole order or callback quantities', async () => {
  const { helper, state, admin } = fixture()
  state.payload.quantity = 999
  const result = await helper.processCourierEvent(admin, 'event')
  assert.equal(result.state, 'partially_dispatched')
  assert.equal(state.calls.length, 1)
  assert.equal(state.calls[0].name, 'apply_courier_pickup_stock')
  assert.deepEqual(state.calls[0].args.p_lines, [{ productId: 'stock', size: 'M', quantity: 1 }])
  assert.deepEqual(state.calls[0].args.p_expected, [{ productId: 'stock', size: 'M', quantity: 3 }])
})

test('unknown, ambiguous and cancelled order matches never process stock', async () => {
  for (const orders of [[], [{ shopifyOrderId: null }], [1, 2], [{ id: 'order', shopifyOrderId: '44', status: 'Cancelled' }]]) {
    const { helper, state, admin } = fixture(); state.orders = orders
    await assert.rejects(helper.processCourierEvent(admin, 'event'), /match|reconciliation/)
    assert.equal(state.calls.length, 0)
  }
})

test('unknown AWB, cancelled fulfillment and multi-package ambiguity fail closed', async () => {
  for (const change of [
    shipment => shipment.trackingInfo[0].number = 'other-awb',
    shipment => shipment.status = 'CANCELLED',
    shipment => shipment.trackingInfo.push({ number: 'second-package' }),
    shipment => shipment.fulfillmentLineItems.pageInfo.hasNextPage = true,
    shipment => shipment.fulfillmentLineItems.nodes[0].quantity = 4,
  ]) {
    const { helper, state, admin } = fixture(); change(state.shipments[0])
    await assert.rejects(helper.processCourierEvent(admin, 'event'), /AWB|manual|quantities/)
    assert.equal(state.calls.length, 0)
  }
})

test('ignored and processed events, disabled policy and saved product conflicts never deduct', async () => {
  for (const eventState of ['processed', 'ignored']) {
    const { helper, state, admin } = fixture(); state.eventState = eventState
    assert.equal((await helper.processCourierEvent(admin, 'event')).state, eventState)
    assert.equal(state.graphqlCalls, 0)
  }
  const { helper, state, admin } = fixture()
  state.enabled = false
  await assert.rejects(helper.processCourierEvent(admin, 'event'), /not enabled/)
  state.enabled = true; state.orders[0].outfitId = 'different'
  await assert.rejects(helper.processCourierEvent(admin, 'event'), /Saved order product conflicts/)
  assert.equal(state.calls.length, 0)
})

test('courier stock requires reviewed identity instead of a fuzzy inventory-name guess', async () => {
  const { helper, state, admin } = fixture()
  state.mapped = false
  await assert.rejects(helper.processCourierEvent(admin, 'event'), /Confirm a SKU or listing mapping/)
  assert.equal(state.calls.length, 0)
})

test('stock failures remain visible in durable pending inbox; irrelevant statuses are ignored', async () => {
  const { helper, state, admin } = fixture()
  state.stockError = { message: 'Insufficient finished stock' }
  assert.deepEqual(await helper.retryCourierEvent(admin, 'event'), { state: 'pending' })
  assert.ok(state.writes.some(write => write.value.state === 'pending' && /Insufficient/.test(write.value.error)))
  state.payload.current_status = 'PICKUP SCHEDULED'
  assert.deepEqual(await helper.processCourierEvent(admin, 'event'), { state: 'ignored' })
  assert.ok(state.writes.some(write => write.value.state === 'ignored'))
})

test('Shopify fulfillment policy defers before resolving inventory while courier mode is enabled', async () => {
  const { syncTailorOrderStock } = load('src/lib/tailor-order-stock.ts', {
    './match-inventory': { findOutfitByTitle() { throw new Error('Must not match stock') } },
    './online-sku-store': {},
  })
  const admin = { from: table => {
    assert.equal(table, 'courier_stock_settings')
    return { select: () => ({ limit: async () => ({ data: [{ enabled: true }], error: null }) }) }
  } }
  assert.deepEqual(await syncTailorOrderStock(admin, { platform: 'Shopify', fulfillmentStatus: 'FULFILLED' }), { state: 'awaiting_courier_pickup' })
})

test('tracking receiver authenticates, validates, stores before processing and returns 200 for durable pending work', async context => {
  for (const [key, value] of Object.entries({ SHIPROCKET_WEBHOOK_TOKEN: 'test-secret', NEXT_PUBLIC_SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test' })) {
    const old = process.env[key]; process.env[key] = value
    context.after(() => old === undefined ? delete process.env[key] : process.env[key] = old)
  }
  const calls = []
  let writeError = null
  const route = load('src/app/api/courier/tracking/route.ts', {
    '@/lib/courier-stock': { trackingUpdate: fixture().helper.trackingUpdate, retryCourierEvent: async () => { calls.push('process'); return { state: 'pending' } } },
    '@supabase/supabase-js': { createClient: () => ({ from: () => {
      const q = { upsert: async () => { calls.push('persist'); return { error: writeError } }, select: () => q, eq: () => q, single: async () => ({ data: { id: 'event' }, error: null }) }; return q
    } }) },
  })
  const request = (body, token = 'test-secret') => new Request('https://test.invalid/api/courier/tracking', {
    method: 'POST', headers: { 'x-api-key': token }, body: JSON.stringify(body),
  })
  assert.equal((await route.POST(request(payload, 'wrong'))).status, 401)
  assert.equal(calls.length, 0)
  assert.equal((await route.POST(request({ awb: '' }))).status, 400)
  const response = await route.POST(request(payload))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), { accepted: true, state: 'pending' })
  assert.deepEqual(calls, ['persist', 'process'])
  writeError = { message: 'Database unavailable' }
  assert.equal((await route.POST(request(payload))).status, 503)
  assert.equal(calls.filter(call => call === 'process').length, 1)
})

test('courier settings require admin and explicit same-origin actions; server secrets never render', async context => {
  let role = null
  const route = load('src/app/api/courier/stock/route.ts', {
    '@/lib/server-auth': { getSessionUser: () => role ? { role, name: 'Admin' } : null },
    '@/lib/courier-stock': {},
    '@supabase/supabase-js': { createClient: () => ({}) },
  })
  const request = (body = {}, origin) => new (require('next/server').NextRequest)('https://test.invalid/api/courier/stock', {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(origin ? { origin } : {}) }, body: JSON.stringify(body),
  })
  assert.equal((await route.GET(request())).status, 401)
  role = 'staff'
  assert.equal((await route.POST(request())).status, 403)
  role = 'admin'
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL, oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY, oldToken = process.env.SHIPROCKET_WEBHOOK_TOKEN
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test', SHIPROCKET_WEBHOOK_TOKEN: '' })
  context.after(() => {
    for (const [key, value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: oldUrl, SUPABASE_SERVICE_ROLE_KEY: oldKey, SHIPROCKET_WEBHOOK_TOKEN: oldToken })) value === undefined ? delete process.env[key] : process.env[key] = value
  })
  assert.equal((await route.POST(request({ action: 'configure', enabled: true }, 'https://other.invalid'))).status, 403)
  assert.equal((await route.POST(request({ action: 'configure', enabled: 'yes' }))).status, 400)
  assert.equal((await route.POST(request({ action: 'configure', enabled: true }))).status, 409)
  const React = require('react')
  const Component = load('src/components/CourierStockSettings.tsx', { react: { ...React, useEffect() {} } }).default
  const html = require('react-dom/server').renderToStaticMarkup(React.createElement(Component))
  assert.match(html, /api\/courier\/tracking/)
  assert.match(html, /Never enter that token/)
  assert.doesNotMatch(html, /type="password"/)
})
