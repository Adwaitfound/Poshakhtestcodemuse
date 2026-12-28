import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appModule } from './app-module.mjs'

const { DEFAULT_STOCK_RULES: rules, ageDiscount, analyseStock, pairRules, oldStockBillDiscount, classifyProduct, kindReport, scanInsight } = appModule('@/lib/stock-insights')
const now = new Date('2026-12-20T06:00:00Z')
const daysAgo = days => new Date(now.getTime() - days * 86_400_000).toISOString()
const item = (patch = {}) => ({ id: 'a', storeId: 'fc', name: 'Silk', groupKey: 'silk', groupName: 'Silk', colourName: '', itemType: 'Fabric', unit: 'm',
  onHand: 20, unitCost: 100, unitPrice: 200, receivedAt: daysAgo(200), receivedSource: 'set', vendorName: '', invoiceCode: '', reorderPoint: null, ...patch })
const sale = (productId, days, qty) => ({ id: `${productId}${days}`, storeId: 'fc', createdAt: daysAgo(days), customerKey: '', linkedIds: [], services: [], discount: null,
  lines: [{ productId, name: '', category: 'Fabric', qty, value: qty * 200 }] })

test('age discount follows the tier but never goes below cost plus the margin', () => {
  assert.deepEqual(ageDiscount(item(), 200, rules), { maxPercent: 20, blocked: '' })
  assert.deepEqual(ageDiscount(item({ unitCost: 160 }), 200, rules), { maxPercent: 8, blocked: 'margin' })
  assert.deepEqual(ageDiscount(item({ unitCost: null }), 200, rules), { maxPercent: 0, blocked: 'no-cost' })
  assert.deepEqual(ageDiscount(item(), 40, rules), { maxPercent: 0, blocked: '' })
})

test('unsold old stock is dead and repeat sellers running low are reordered in 2.5 m steps', () => {
  const [dead, low] = analyseStock([item(), item({ id: 'b', groupKey: 'b', onHand: 1 })], [sale('b', 5, 4), sale('b', 20, 4)], rules, now)
  assert.equal(dead.status, 'dead')
  assert.equal(dead.reorderQty, 0)
  assert.ok(low.reorderQty > 0 && low.reorderQty % 2.5 === 0)
})

test('a one-off sale is not a reorder candidate', () => {
  const [single] = analyseStock([item({ unit: 'pcs', itemType: 'Kurta', onHand: 0 })], [sale('a', 3, 1)], rules, now)
  assert.equal(single.reorderQty, 0)
})

test('pair rules keep pairs seen enough times', () => {
  const baskets = [['x', 'y'], ['x', 'y'], ['x', 'y'], ['x', 'z'], ['y'], ['z'], ['w'], ['w']]
  const rules3 = pairRules(baskets, { x: 'X', y: 'Y', z: 'Z' }, 3)
  assert.ok(rules3.some(rule => rule.from === 'x' && rule.to === 'y' && rule.count === 3))
  assert.ok(!rules3.some(rule => rule.to === 'z' || rule.from === 'z'))
})

test('old-stock bill discount is capped by the staff limit', () => {
  const lines = [{ stockId: 'fc_fab:a', name: 'Silk', qty: 10, price: 2000 }, { stockId: 'fc_fab:n', name: 'New', qty: 1, price: 500 }]
  const ageing = { a: { ageDays: 200, maxPercent: 20, blocked: '' } }
  assert.equal(oldStockBillDiscount(lines, ageing, 20500, null).amount, 4000)
  const capped = oldStockBillDiscount(lines, ageing, 20500, { percent: 25, amount: 2000 })
  assert.equal(capped.amount, 2000)
  assert.equal(capped.capped, true)
  assert.match(capped.reason, /^Old stock: Silk 200d up to 20%/)
})

test('two unsold rows of one product become a single move that does not exceed the other store’s monthly need', () => {
  const { transferSuggestions } = appModule('@/lib/stock-insights')
  const base = { name: 'Kurti', groupKey: 'k', groupName: 'Kurti', unit: 'pcs', itemType: 'Kurta', unitCost: null, receivedAt: daysAgo(120) }
  const insights = analyseStock([item({ ...base, id: 'f1', onHand: 2 }), item({ ...base, id: 'f2', onHand: 2 }), item({ ...base, id: 'b1', storeId: 'br', onHand: 1 })],
    [{ ...sale('b1', 10, 1), storeId: 'br' }, { ...sale('b1', 40, 1), storeId: 'br' }], rules, now)
  const moves = transferSuggestions(insights)
  assert.equal(moves.length, 1)
  assert.equal(moves[0].qty, 1)
})

test('ready-mades saved as Other are grouped by cut, and the print wins over the base fabric', () => {
  assert.deepEqual(classifyProduct('Other', 'Halter Neck Racerback Midnight Bloom'), { family: 'Ready-made', style: 'Racerback', craft: 'Not in name' })
  assert.equal(classifyProduct('Other', 'Mirae Classic Green Ajrakh').style, 'Kurti & tunic')
  assert.deepEqual(classifyProduct('Fabric', 'Ajrakh cotton'), { family: 'Fabric', style: 'Ajrakh', craft: 'Ajrakh' })
  assert.equal(classifyProduct('Other', 'Fran Test').family, 'Other')
})

test('type report shows how much of each type sold and sorts best sellers first', () => {
  const stock = [
    item({ id: 'h', groupKey: 'h', name: 'Ruby Halter', groupName: 'Ruby Halter', itemType: 'Outfit', unit: 'pcs', onHand: 1 }),
    item({ id: 'r', groupKey: 'r', name: 'Racerback Dress', groupName: 'Racerback Dress', itemType: 'Other', unit: 'pcs', onHand: 4 }),
    item({ id: 'f', groupKey: 'f', name: 'Malai Cotton', groupName: 'Malai Cotton', onHand: 30 }),
  ]
  const [ready, fabric] = kindReport(analyseStock(stock, [sale('h', 5, 3), sale('f', 10, 0.5)], rules, now))
  assert.equal(ready.label, 'Ready-made')
  assert.equal(ready.sellThrough, 0.375)
  assert.deepEqual(ready.groups.map(group => [group.label, group.verdict]), [['Halter', 'fast'], ['Racerback', 'stuck']])
  assert.equal(fabric.verdict, 'slow')
})

test('scan insight matches a label by source id, hides cost from staff, and lists the same product at the other store and similar cuts with the size', () => {
  const top = patch => item({ itemType: 'Other', unit: 'pcs', onHand: 3, unitCost: 300, unitPrice: 1000, ...patch })
  const insights = analyseStock([
    top({ id: 'br-top', storeId: 'br', name: 'Racerback Top', groupKey: 'g1', groupName: 'Racerback Top', sourceId: 'online-1', sizes: { M: 3 } }),
    top({ id: 'fc-top', name: 'Racerback Top', groupKey: 'g2', groupName: 'Racerback Top', sizes: { M: 1 }, onHand: 1 }),
    top({ id: 'br-other', storeId: 'br', name: 'Racerback Dress Blue', groupKey: 'g3', groupName: 'Racerback Dress Blue', sizes: { S: 2 }, onHand: 2 }),
    top({ id: 'br-with-m', storeId: 'br', name: 'Racerback Crop', groupKey: 'g4', groupName: 'Racerback Crop', sizes: { M: 1 }, onHand: 1 }),
    top({ id: 'br-halter', storeId: 'br', name: 'Halter Top', groupKey: 'g5', groupName: 'Halter Top' }),
    top({ id: 'br-top-copy', storeId: 'br', name: 'Racerback Top', groupKey: 'g6', groupName: 'Racerback Top', onHand: 1 }),
  ], [], rules, now)
  const together = { baskets: 0, categories: [], products: [] }
  const staff = scanInsight(insights, together, 'online-1', 'br', { size: 'M' })
  assert.equal(staff.item.id, 'br-top')
  assert.equal(staff.item.maxDiscountPercent, 20)
  assert.equal(staff.item.discountPerUnit, 200)
  assert.equal(staff.admin, undefined)
  assert.deepEqual(staff.elsewhere.map(other => other.id), ['fc-top'])
  assert.deepEqual(staff.similar.map(other => other.id), ['br-with-m', 'br-other'])
  const owner = scanInsight(insights, together, 'br-top', 'br', { admin: true })
  assert.equal(owner.admin.marginPercent, 70)
  assert.equal(owner.admin.marginAfterDiscountPercent, 62.5)
})
