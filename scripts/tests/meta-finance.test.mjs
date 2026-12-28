import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(file, overrides = {}, fetcher) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const env = {
    META_ACCESS_TOKEN: 'synthetic-test-token', META_AD_ACCOUNT_IDS: 'act_1,act_2,act_3,act_3',
    META_AD_ACCOUNT_NAMES: 'act_3=PoshakhINR', NEXT_PUBLIC_SUPABASE_URL: 'https://db.invalid',
    SUPABASE_SERVICE_ROLE_KEY: 'synthetic-test-key',
  }
  new Function('require', 'module', 'exports', 'fetch', 'process', code)(
    name => name in overrides ? overrides[name] : require(name), module, module.exports, fetcher, { env },
  )
  return module.exports
}
const dates = load('src/lib/offline-order-dates.ts')
const helper = load('src/lib/meta-finance.ts', { './offline-order-dates': dates })
const day = '2026-11-16'
const order = (overrides = {}) => ({
  id: 'existing-order', createdAt: '2026-11-15T20:17:48Z', orderDate: null,
  platform: 'Shopify', source: 'Shopify Webhook', status: 'Order Placed', quantity: 1,
  finalSellingPrice: 3113, orderTotal: 3113, discount: 0,
  fabricCost: 0, stitchingCost: 0, productionCostPerPiece: 200, acquisitionCost: 0,
  codCharge: 0, shippingCost: 0, deliveryCost: 0, otherExpenses: 0, ...overrides,
})
const row = (overrides = {}) => ({ date_start: day, date_stop: day, spend: '100', ...overrides })
const actions = (value, types = ['offsite_conversion.fb_pixel_purchase', 'purchase', 'omni_purchase']) => types.map(action_type => ({ action_type, value: String(value) }))

function fixture() {
  const state = {
    rows: { act_1: [], act_2: [], act_3: [] }, orders: [order()], requests: [],
    failOrders: false, failMeta: false, noCount: false, metaPages: false,
  }
  const fetcher = async (input, options) => {
    const url = new URL(input)
    state.requests.push({ url, options })
    if (url.hostname === 'graph.facebook.com') {
      if (state.failMeta) return Response.json({ error: { code: 190 } }, { status: 400 })
      const account = url.pathname.split('/')[2]
      return Response.json({ data: state.rows[account] || [], ...(state.metaPages ? { paging: { next: url.toString() } } : {}) })
    }
    assert.equal(url.pathname, '/rest/v1/production_orders')
    if (state.failOrders) return Response.json({ message: 'Test failure' }, { status: 503 })
    const [start, end] = options.headers.Range.split('-').map(Number)
    // Simulate a server page cap smaller than the requested page size.
    const page = state.orders.slice(start, Math.min(end + 1, start + 2))
    return Response.json(page, { headers: state.noCount ? {} : { 'content-range': `${start}-${start + page.length - 1}/${state.orders.length}` } })
  }
  const route = load('src/app/api/finance/meta/insights/route.ts', {
    '@/lib/offline-order-dates': dates, '@/lib/meta-finance': helper,
  }, fetcher)
  const get = async (params = `from=${day}&to=${day}`) => {
    const response = await route.GET(new (require('next/server').NextRequest)(`https://app.invalid/api/finance/meta/insights?${params}`))
    return { status: response.status, body: await response.json() }
  }
  return { state, get }
}

test('India date bounds include the existing order and use an exclusive next day', () => {
  const range = helper.financeDateRange(day, day)
  assert.deepEqual(range.dates, [day])
  assert.equal(range.start, '2026-11-16T00:00:00+05:30')
  assert.equal(range.end, '2026-11-17T00:00:00+05:30')
  assert.equal(dates.indiaDate(new Date('2026-11-15T20:17:48Z')), day)
  for (const [from, to] of [['2026-02-30', day], [day, '2026-11-15'], ['not-a-date', day]]) {
    assert.throws(() => helper.financeDateRange(from, to))
  }
})

test('Purchase aliases are selected, not summed, and count/value stay in the same family', () => {
  const [result] = helper.metaFinanceDays([row({
    actions: actions(1),
    action_values: [...actions(3113, ['offsite_conversion.fb_pixel_purchase']), ...actions(9000, ['purchase', 'omni_purchase'])],
  })], [day])
  assert.equal(result.purchases, 1)
  assert.equal(result.purchaseValue, 3113)
})

test('fallbacks are selected before combining accounts or campaign rows', () => {
  const [result] = helper.metaFinanceDays([
    row({ actions: actions(1), action_values: actions(3113) }),
    row({ actions: actions(2, ['purchase', 'omni_purchase']), action_values: actions(5000, ['purchase', 'omni_purchase']) }),
    row({ actions: actions(3, ['omni_purchase']), action_values: actions(6000, ['omni_purchase']) }),
  ], [day])
  assert.equal(result.purchases, 6)
  assert.equal(result.purchaseValue, 14113)
  assert.equal(result.spend, 300)
})

test('zero website purchases do not fall back to broader purchases', () => {
  const [result] = helper.metaFinanceDays([row({ actions: [...actions(0, ['offsite_conversion.fb_pixel_purchase']), ...actions(5, ['purchase'])] })], [day])
  assert.equal(result.purchases, 0)
  assert.equal(result.purchaseValue, 0)
})

test('cart and checkout aliases are not multiplied either', () => {
  const [result] = helper.metaFinanceDays([row({ actions: [
    ...actions(2, ['offsite_conversion.fb_pixel_add_to_cart', 'add_to_cart', 'omni_add_to_cart']),
    ...actions(1, ['offsite_conversion.fb_pixel_initiate_checkout', 'initiate_checkout', 'omni_initiated_checkout']),
  ] })], [day])
  assert.equal(result.addToCart, 2)
  assert.equal(result.initiateCheckout, 1)
})

test('store calculation preserves revenue/cost rules, exclusions and India day boundaries', () => {
  const days = ['2026-11-15', day, '2026-11-17']
  const result = helper.storeFinanceDays([
    order(), order({ id: 'cancelled', status: 'Cancelled' }),
    order({ id: 'zero', finalSellingPrice: 0, orderTotal: 0 }),
    order({ id: 'discounted', finalSellingPrice: 1000, discount: 100, fabricCost: 80, stitchingCost: 20 }),
    order({ id: 'last-microsecond', createdAt: '2026-11-16T18:29:59.999999Z', platform: 'Amazon', source: 'Amazon Sync', finalSellingPrice: 500 }),
    order({ id: 'next-day', createdAt: '2026-11-16T18:30:00Z' }),
  ], days)
  assert.equal(result.get(day).orders, 3)
  assert.equal(result.get(day).revenue, 4513)
  assert.equal(result.get(day).shopify, 4013)
  assert.equal(result.get(day).amazon, 500)
  assert.equal(result.get(day).nonAdCost, 500)
  assert.equal(result.get('2026-11-17').orders, 1)
})

test('null createdAt falls back to orderDate without UTC shifting date-only values', () => {
  const result = helper.storeFinanceDays([order({ createdAt: null, orderDate: day })], [day])
  assert.equal(result.get(day).revenue, 3113)
})

test('duplicate records and malformed financial data fail explicitly', () => {
  assert.throws(() => helper.storeFinanceDays([order(), order()], [day]), /repeated row IDs/)
  assert.throws(() => helper.storeFinanceDays([order({ orderTotal: '1.2.3', finalSellingPrice: 0 })], [day]), /invalid financial/)
  assert.throws(() => helper.metaFinanceDays([row({ spend: 'bad' })], [day]), /invalid report metric/)
})

test('existing order survives zero Meta rows, with all requested accounts and calendar dates', async () => {
  const { get, state } = fixture()
  const result = await get()
  assert.equal(result.status, 200)
  assert.deepEqual(result.body.accounts, ['act_1', 'act_2', 'act_3'])
  assert.equal(result.body.accountNames.act_3, 'PoshakhINR')
  assert.equal(state.requests.filter(r => r.url.hostname === 'graph.facebook.com').length, 3)
  assert.equal(result.body.totals.trueRevenue, 3113)
  assert.equal(result.body.totals.trueOrders, 1)
  assert.equal(result.body.totals.spend, 0)
  assert.equal(result.body.daily.length, 1)
  assert.equal(result.body.timezone, 'Asia/Kolkata')
  const request = state.requests.find(r => r.url.pathname.includes('production_orders'))
  assert.match(request.url.searchParams.get('or'), /createdAt.gte.2026-11-16T00:00:00\+05:30/)
  assert.match(request.url.searchParams.get('or'), /createdAt.lt.2026-11-17T00:00:00\+05:30/)
  assert.match(request.url.searchParams.get('or'), /createdAt.is.null,orderDate.gte/)
})

test('paginated stored orders are complete even when the server caps each page', async () => {
  const { get, state } = fixture()
  state.orders = Array.from({ length: 5 }, (_, i) => order({ id: `row-${i}` }))
  const result = await get()
  assert.equal(result.status, 200)
  assert.equal(result.body.totals.trueOrders, 5)
  assert.equal(result.body.totals.trueRevenue, 15565)
  assert.equal(state.requests.filter(r => r.url.pathname.includes('production_orders')).length, 3)
})

test('empty store and Meta produce actual zeroes on every calendar day', async () => {
  const { get, state } = fixture()
  state.orders = []
  const result = await get('from=2026-11-01&to=2026-11-16')
  assert.equal(result.status, 200)
  assert.equal(result.body.daily.length, 16)
  assert.equal(result.body.totals.trueRevenue, 0)
})

test('seven-day trends use calendar days, not the last seven activity rows', async () => {
  const { get, state } = fixture()
  state.rows.act_1 = [
    row({ date_start: '2026-11-01', spend: '1000' }),
    row({ date_start: '2026-11-09', spend: '200' }),
    row({ date_start: '2026-11-16', spend: '300' }),
  ]
  const result = await get('from=2026-11-01&to=2026-11-16')
  assert.equal(result.body.trend.last7.spend, 300)
  assert.equal(result.body.trend.prev7.spend, 200)
  assert.equal(result.body.trend.last7.trueRevenue, 3113)
})

test('single-account report retains store-wide totals but cannot suggest budget changes', async () => {
  const { get, state } = fixture()
  state.rows.act_3 = [row()]
  const result = await get(`from=${day}&to=${day}&account=act_3`)
  assert.equal(result.status, 200)
  assert.equal(result.body.activeAccount, 'act_3')
  assert.equal(result.body.totals.trueRevenue, 3113)
  assert.equal(result.body.recommendation.delta, 0)
  assert.equal(result.body.recommendation.action, 'none')
  assert.match(result.body.recommendation.reason, /not attributed/)
})

test('invalid range and unconfigured account fail before any data access', async () => {
  const { get, state } = fixture()
  assert.equal((await get('from=2026-02-30&to=2026-11-16')).status, 400)
  assert.equal((await get(`from=${day}&to=${day}&account=act_missing`)).status, 400)
  assert.equal(state.requests.length, 0)
})

test('database failure, missing count and Meta failure never return success-shaped zeroes', async () => {
  for (const flag of ['failOrders', 'noCount', 'failMeta', 'metaPages']) {
    const { get, state } = fixture()
    state[flag] = true
    const result = await get()
    assert.equal(result.status, 500, flag)
    assert.equal(result.body.ok, false, flag)
    assert.equal(result.body.totals, undefined, flag)
    assert.ok(!JSON.stringify(result.body).includes('synthetic-test'), flag)
  }
})

test('finance UI describes recorded versus attributed sales and suppresses misleading suggestions', () => {
  const source = readFileSync('src/components/Finance.tsx', 'utf8')
  assert.ok(!source.includes('missed by pixel'))
  assert.ok(!source.includes('Revenue (true)'))
  assert.ok(source.includes('Not a tracking-loss estimate'))
  assert.ok(source.includes('Store orders (recorded)'))
  assert.ok(source.includes('data && !err && !loading'))
  assert.ok(source.includes('allAccounts && <div className={`rounded-xl p-4'))
  assert.ok(source.includes("const today = indiaDate()"))
})
