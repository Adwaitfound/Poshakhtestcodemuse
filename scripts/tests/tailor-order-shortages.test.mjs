import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(file, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  new Function('require', 'module', 'exports', code)(
    name => name in overrides ? overrides[name] : require(name), module, module.exports,
  )
  return module.exports
}
const helper = load('src/lib/tailor-order-shortages.ts', {
  './online-sku': load('src/lib/online-sku.ts'),
  './tailor-product': load('src/lib/tailor-product.ts'),
})
const order = (extra = {}) => ({ id: 'one', orderNumber: '1001', platform: 'Shopify',
  status: 'Order Placed', fulfillmentStatus: 'UNFULFILLED', items: [{ sku: 'BLUE-M', quantity: 5 }], ...extra })
const work = (extra = {}) => ({ id: 'work', collection: 'priority_tasks', productId: 'blue',
  platform: 'Shopify / Website', workType: 'Both', status: 'pending', size: 'M', quantity: 1, ...extra })
const snapshot = () => ({
  orders: [order()], products: [{ id: 'blue', name: 'Blue dress', stockBreakdown: { M: 2 } }],
  variants: [{ sku: 'BLUE-M', product_id: 'blue', size: 'M' }], listings: [], titles: [], work: [],
})
const report = source => helper.orderShortageReport(source, 'revision')

test('pools demand and shares stock/work only once across Shopify and Amazon MFN', () => {
  const source = snapshot()
  source.orders.push(order({ id: 'amazon', platform: 'Amazon', fulfillmentChannel: 'MFN', fulfillmentStatus: 'Unshipped' }))
  source.work = [work({ quantity: 3 })]
  const result = report(source)
  assert.equal(result.eligibleOrders, 2)
  assert.equal(result.groups.length, 1)
  assert.deepEqual([result.groups[0].demand, result.groups[0].ready, result.groups[0].queued, result.groups[0].shortage], [10, 2, 3, 5])
  assert.equal(result.groups[0].orders.length, 2)
})
test('excludes cancelled, dispatched, delivered, deducted and FBA orders', () => {
  const source = snapshot()
  source.orders = [
    order({ status: 'Cancelled' }), order({ status: 'Order Shipped (Completed)' }), order({ status: 'Delivered' }),
    order({ fulfillmentStatus: 'FULFILLED' }), order({ stockDeductedAt: '2026-11-16' }),
    order({ platform: 'Amazon', fulfillmentChannel: 'AFN' }),
  ]
  assert.equal(report(source).groups.length, 0)
  assert.equal(report(source).issues.length, 0)
})
test('unknown merchant channels and partial fulfilment are explicit blockers', () => {
  for (const extra of [{ platform: 'Amazon', fulfillmentStatus: 'Unshipped' }, { fulfillmentStatus: 'PARTIALLY_FULFILLED' }, { fulfillmentStatus: null }]) {
    const result = report({ ...snapshot(), orders: [order(extra)] })
    assert.equal(result.canApprove, false)
    assert.equal(result.groups.length, 0)
    assert.equal(result.issues.length, 1)
  }
})
test('flags missing, ambiguous or conflicting product mappings; does not guess titles', () => {
  for (const mutate of [
    source => { source.orders[0].items[0].sku = '' },
    source => { source.variants = [] },
    source => { source.variants.push({ sku: 'BLUE-M', product_id: 'other', size: 'M' }) },
    source => { source.orders[0].items[0].outfitId = 'wrong' },
  ]) {
    const source = snapshot(); mutate(source)
    assert.equal(report(source).canApprove, false)
    assert.equal(report(source).groups.length, 0)
  }
})
test('uses reviewed listing aliases for Shopify only', () => {
  const source = snapshot()
  source.listings = source.variants; source.variants = []
  assert.equal(report(source).groups[0].shortage, 3)
  source.orders[0] = order({ platform: 'Amazon', fulfillmentStatus: 'Unshipped', fulfillmentChannel: 'MFN' })
  assert.equal(report(source).canApprove, false)
})
test('does not partially suggest a multi-line order with an invalid line', () => {
  const source = snapshot()
  source.orders[0].items.push({ sku: 'MISSING', quantity: 1 })
  assert.equal(report(source).groups.length, 0)
  assert.equal(report(source).canApprove, false)
})
test('uses current remaining line quantity, merges repeated product lines and handles no-shortage state', () => {
  const source = snapshot()
  source.orders[0].items = [{ sku: 'BLUE-M', quantity: 9, currentQuantity: 1 }, { sku: 'BLUE-M', quantity: 1 }]
  const group = report(source).groups[0]
  assert.equal(group.demand, 2)
  assert.equal(group.orders.length, 1)
  assert.equal(group.orders[0].quantity, 2)
  assert.equal(group.shortage, 0)
})
test('queued/live/awaiting and pending QC count; cut/branch/deleted/costing/completed do not', () => {
  const source = snapshot()
  source.orders[0].items[0].quantity = 20
  source.work = [
    work(), work({ id: 'live', status: 'in_progress' }), work({ id: 'approval', status: 'awaiting_approval' }),
    work({ id: 'qc', collection: 'ledger', type: 'production', qcStatus: 'pending', sizes: { M: 2 } }),
    work({ id: 'cut', workType: 'Cut' }), work({ id: 'branch', platform: 'BR' }),
    work({ id: 'costing', costingBatchId: 'batch' }), work({ id: 'deleted', deletedAt: 'now' }),
    work({ id: 'done', status: 'completed' }), work({ id: 'received', collection: 'ledger', type: 'production', qcStatus: 'approved', sizes: { M: 8 } }),
  ]
  assert.equal(report(source).groups[0].queued, 5)
  assert.equal(report(source).groups[0].shortage, 13)
})
test('unmapped active work prevents overproduction; unique exact legacy name is supported', () => {
  const source = snapshot()
  source.work = [work({ productId: '', product: 'Blue dress' })]
  assert.equal(report(source).groups[0].queued, 1)
  source.work[0].product = 'Unknown'
  assert.equal(report(source).canApprove, false)
  source.titles = [{ title: 'Unknown', product_id: 'blue' }]
  assert.equal(report(source).canApprove, true)
  assert.equal(report(source).groups[0].queued, 1)
})
test('invalid stock and invalid/missing/negative/fractional demand are never treated as zero', () => {
  for (const value of [-1, 0.5, 'NaN', null, undefined]) {
    const source = snapshot(); source.orders[0].items[0].quantity = value
    assert.equal(report(source).canApprove, false)
  }
  const source = snapshot(); source.products[0].stockBreakdown.M = -1
  assert.equal(report(source).canApprove, false)
})
test('approval creates only an editable pending task, preserving source evidence', () => {
  const group = report(snapshot()).groups[0]
  const task = helper.shortageTask(group, 'Admin')
  assert.equal(task.quantity, 3)
  assert.equal(task.status, 'pending')
  assert.equal(task.approvedBy, 'Admin')
  assert.equal(task.linkedOrderId, undefined)
  assert.equal(task.taskStockReceived, undefined)
  assert.equal(task.startedAt, undefined)
  assert.deepEqual(task.demandOrders, group.orders)
  assert.throws(() => helper.shortageTask({ ...group, shortage: 0 }, 'Admin'), /No shortage/)
})
test('GET is admin-only and read-only; POST rejects stale reports before calling approval RPC', async () => {
  const { NextRequest, NextResponse } = require('next/server')
  let user = { name: 'Admin', role: 'admin' }
  let writes = 0
  const source = snapshot()
  const admin = {
    rpc: async name => {
      if (name === 'tailor_order_shortage_review') return { data: { snapshot: source, revision: 'a'.repeat(32) }, error: null }
      writes++; return { data: { taskId: 'new', quantity: 3 }, error: null }
    },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  }
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic'
  const route = load('src/app/api/readymade/tailor/order-shortages/route.ts', {
    'next/server': { NextResponse }, '@supabase/supabase-js': { createClient: () => admin },
    '../access': { getTailorFloorUser: () => user, requireSameOrigin: request =>
      request.headers.get('origin') === 'https://evil.invalid' ? NextResponse.json({ error: 'Denied' }, { status: 403 }) : null },
    '@/lib/tailor-order-shortages': helper,
  })
  const get = () => route.GET(new NextRequest('https://app.invalid/api'))
  assert.equal((await get()).status, 200)
  assert.equal(writes, 0)
  user = { name: 'Staff', role: 'staff' }; assert.equal((await get()).status, 403)
  user = null; assert.equal((await get()).status, 401)
  user = { name: 'Admin', role: 'admin' }
  const body = { requestId: '11111111-1111-4111-8111-111111111111', revision: 'a'.repeat(32), key: JSON.stringify(['blue', 'M']), quantity: 3 }
  const post = (value, origin = 'https://app.invalid') => route.POST(new NextRequest('https://app.invalid/api', {
    method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(value),
  }))
  assert.equal((await post({ ...body, revision: 'b'.repeat(32) })).status, 409)
  assert.equal((await post({ ...body, quantity: 99 })).status, 409)
  assert.equal((await post(body, 'https://evil.invalid')).status, 403)
  assert.equal(writes, 0)
  assert.equal((await post(body)).status, 200)
  assert.equal(writes, 1)
})
