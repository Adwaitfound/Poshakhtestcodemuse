import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(file, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  new Function('require', 'module', 'exports', code)(name => {
    if (name in overrides) return overrides[name]
    if (name === '@/lib/shipping-stats') return helper
    return appModule(name) || require(name)
  }, module, module.exports)
  return module.exports
}
const helper = load('src/lib/shipping-stats.ts')
const order = (extra = {}) => ({ id: 'one', orderNumber: '123', customerName: 'Customer', outfitName: 'Kurta', platform: 'Shopify',
  status: 'Order Placed', fulfillmentStatus: 'UNFULFILLED', awbNumber: null, courierName: null,
  createdAt: '2026-11-05T00:00:00Z', orderDate: null, stockDeductedAt: null, ...extra })
const event = (extra = {}) => ({ id: 'event1', payload: { awb: 'AWB1', order_id: '#123', current_status: 'IN TRANSIT', is_return: false },
  state: 'processed', error: null, received_at: '2026-11-05T12:00:00Z', ...extra })

test('shipping classifications do not treat Shopify fulfilled as confirmed pickup or delivery', () => {
  for (const [status, expected] of [['FULFILLED', 'Shipped - unconfirmed'], ['Order Shipped (Completed)', 'Shipped - unconfirmed'],
    ['SHIPPED', 'Shipped - unconfirmed'],
    ['IN_TRANSIT', 'In transit'], ['PICKED UP', 'Picked up'], ['OUT FOR DELIVERY', 'Out for delivery'],
    ['DELIVERED', 'Delivered'], ['RTO DELIVERED', 'Returns / RTO'], ['PICKUP SCHEDULED', 'Awaiting shipment'],
    ['Ready to Ship', 'Ready to ship'], ['Cancelled', 'Cancelled'], ['PARTIALLY_FULFILLED', 'Partial / mixed']]) {
    assert.equal(helper.shippingStage(status), expected, status)
  }
  const result = helper.buildShippingStats([order({ fulfillmentStatus: 'FULFILLED' })], [])
  assert.equal(result.rows[0].stage, 'Shipped - unconfirmed')
  assert.equal(result.rows[0].source, 'Order record')
})

test('latest received callback per AWB outranks order record and preserves earlier failed stock processing', () => {
  const pending = event({ state: 'pending', error: 'Insufficient stock' })
  const delivered = event({ id: 'later', payload: { ...pending.payload, current_status: 'DELIVERED' }, state: 'ignored', received_at: '2026-11-05T14:00:00Z' })
  const result = helper.buildShippingStats([order()], [pending, delivered])
  assert.equal(result.rows.length, 1)
  assert.equal(result.rows[0].stage, 'Delivered')
  assert.equal(result.rows[0].source, 'Shiprocket')
  assert.equal(result.rows[0].shipments.length, 1)
  assert.equal(result.rows[0].needsReview, true)
  assert.match(result.rows[0].reviewErrors[0], /Insufficient stock/)
  assert.equal(result.unmatched.length, 0)
})

test('split shipments and partial fulfillment are not shown as wholly delivered; cancellations keep conflicts visible', () => {
  const first = event({ payload: { ...event().payload, current_status: 'DELIVERED' } })
  const second = event({ id: 'second', payload: { ...event().payload, awb: 'AWB2' } })
  assert.equal(helper.buildShippingStats([order()], [first, second]).rows[0].stage, 'Partial / mixed')
  assert.equal(helper.buildShippingStats([order({ fulfillmentStatus: 'PARTIALLY_FULFILLED' })], [first]).rows[0].stage, 'Partial / mixed')
  const cancelled = helper.buildShippingStats([order({ status: 'Cancelled' })], [second]).rows[0]
  assert.equal(cancelled.stage, 'Cancelled')
  assert.equal(cancelled.needsReview, true)
})

test('ambiguous orders and cross-platform order-number collisions never acquire a guessed courier identity', () => {
  const amazon = order({ id: 'amazon', platform: 'Amazon' })
  const duplicate = order({ id: 'duplicate' })
  assert.equal(helper.buildShippingStats([order(), amazon], [event()]).rows.find(row => row.order.id === 'amazon').shipments.length, 0)
  assert.equal(helper.buildShippingStats([order(), duplicate], [event()]).unmatched.length, 1)
  assert.equal(helper.buildShippingStats([amazon], [event()]).unmatched.length, 1)
  const conflicted = helper.buildShippingStats([order(), order({ id: 'other', orderNumber: '999', awbNumber: 'AWB1' })], [event()])
  assert.equal(conflicted.unmatched.length, 1)
  const returned = helper.buildShippingStats([order()], [event({ payload: { ...event().payload, is_return: true } })])
  assert.equal(returned.rows[0].stage, 'Returns / RTO')
})

test('shipping stats API authenticates first, reads every page and never writes or calls courier APIs', async context => {
  const original = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }
  Object.assign(process.env, { NEXT_PUBLIC_SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test' })
  context.after(() => {
    for (const [key, value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: original.url, SUPABASE_SERVICE_ROLE_KEY: original.key })) value === undefined ? delete process.env[key] : process.env[key] = value
  })
  let role = null, fail = false
  const pages = []
  const route = load('src/app/api/shipping-stats/route.ts', {
    '@/lib/server-auth': { getSessionUser: () => role ? { role } : null },
    '@supabase/supabase-js': { createClient: () => ({ from: table => {
      const query = { select: () => query, order: () => query, range: async (start, end) => {
        pages.push([table, start, end])
        if (fail) return { error: { message: 'Database unavailable' } }
        return { data: table === 'production_orders' ? (start === 0 ? Array.from({ length: 500 }, (_, i) => order({ id: `order-${i}`, orderNumber: `${i}` })) : [order({ id: 'last' })]) : [], error: null }
      } }
      return query
    } }) },
  })
  const request = new (require('next/server').NextRequest)('https://test.invalid/api/shipping-stats')
  assert.equal((await route.GET(request)).status, 401)
  role = 'staff'
  assert.equal((await route.GET(request)).status, 403)
  assert.equal(pages.length, 0)
  role = 'admin'
  const response = await route.GET(request)
  assert.equal(response.status, 200)
  assert.equal((await response.json()).rows.length, 501)
  assert.ok(pages.some(([table, start]) => table === 'production_orders' && start === 500))
  assert.match(response.headers.get('Cache-Control'), /no-store/)
  fail = true
  assert.equal((await route.GET(request)).status, 503)
})

test('shipping tab is role gated and lazy; overview renders accessible search, refresh and honest coverage notice', () => {
  const page = readFileSync('src/app/page.tsx', 'utf8')
  assert.match(page, /id: 'shipping_stats', label: 'Shipping Stats'/)
  assert.match(page, /activeTab === 'shipping_stats' && \['admin', 'owner'\]\.includes/)
  assert.match(page, /React.lazy\(\(\) => import\('@\/components\/ShippingStats'\)\)/)
  const React = require('react')
  const Component = load('src/components/ShippingStats.tsx', { react: { ...React, useEffect() {} } }).default
  const html = require('react-dom/server').renderToStaticMarkup(React.createElement(Component))
  for (const text of ['Shipping Stats', 'Refresh shipping stats', 'Search order, customer, item or AWB', 'not a live historical backfill', 'Shopify fulfilled is not proof']) assert.ok(html.includes(text), text)
})
