import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appModule } from './app-module.mjs'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const { fabricSelling, labelPrice, labelPriceText, validFabricLength } = appModule('@/lib/label-pricing')
const { fabricTransferQuantities } = appModule('@/lib/stock-transfer')
const { prepareFabricLabelUnits } = appModule('@/lib/fabric-labels')

test('2.5 m printing automatically prepares a whole 6 m piece and labels its remainder without changing total metres', async () => {
  const original = { barcode: 'WHOLE', product_id: 'fabric', item_name: 'Cotton', unit_type: 'fabric_cut', current_quantity: 6,
    location_type: 'br', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 6 } }
  const requests = []
  const roll = { ...original, unit_type: 'fabric_roll', updated_at: 'after-conversion', metadata: { fabricSellingMode: 'metre' } }
  const labels = await prepareFabricLabelUnits([original], 'fixed', async change => {
    requests.push(change)
    if (change.action === 'unit') return { units: [roll] }
    return { units: ['ONE', 'TWO'].map(barcode => ({ ...original, barcode, current_quantity: 2.5, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } })), remaining: 1 }
  })
  assert.deepEqual(requests.map(change => change.action), ['unit', 'split'])
  assert.equal(requests[1].expectedUpdatedAt, 'after-conversion')
  assert.equal(requests[1].copies, 2)
  assert.deepEqual(labels.map(unit => unit.current_quantity), [2.5, 2.5, 1])
  assert.equal(labels.reduce((total, unit) => total + unit.current_quantity, 0), 6)
  assert.equal(labels[2].barcode, 'WHOLE')
  assert.equal(fabricSelling(labels[2]).mode, 'metre')
  assert.equal(original.current_quantity, 6)
})
test('matching 2.5 m and shorter pieces are reused while by-metre printing retains barcode identities', async () => {
  const piece = { barcode: 'CUT', product_id: 'fabric', unit_type: 'fabric_cut', current_quantity: 2.5, updated_at: 'before',
    metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } }
  const short = { ...piece, barcode: 'SHORT', current_quantity: 1, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 1 } }
  assert.deepEqual(await prepareFabricLabelUnits([piece, short], 'fixed', async () => assert.fail('No changes needed')), [piece, short])
  const requests = []
  const labels = await prepareFabricLabelUnits([piece, short], 'metre', async change => {
    requests.push(change)
    return { units: [{ ...(change.barcode === 'CUT' ? piece : short), unit_type: 'fabric_roll', metadata: { fabricSellingMode: 'metre' } }] }
  })
  assert.deepEqual(labels.map(unit => unit.barcode), ['CUT', 'SHORT'])
  assert.ok(requests.every(change => change.action === 'unit' && change.mode === 'metre'))
  assert.deepEqual(labels.map(unit => unit.current_quantity), [2.5, 1])
})
test('invalid piece metadata fails before changing any labels', async () => {
  await assert.rejects(prepareFabricLabelUnits([
    { barcode: 'ROLL', unit_type: 'fabric_roll', current_quantity: 5 },
    { barcode: 'STALE', unit_type: 'fabric_cut', current_quantity: 3, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 5 } },
  ], 'fixed', async () => assert.fail('Must validate all labels before updates')), /no longer matches/)
})

test('fabric transfers accept 2.5 m from a 5 m roll and 5 m across two fixed 2.5 m pieces', () => {
  const roll = { barcode: 'ROLL', unit_type: 'fabric_roll', current_quantity: 5, location_type: 'online' }
  const piece = { ...roll, unit_type: 'fabric_cut', current_quantity: 2.5, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } }
  assert.deepEqual(fabricTransferQuantities([roll], 2.5), { quantities: { ROLL: 2.5 } })
  assert.deepEqual(fabricTransferQuantities([{ ...piece, barcode: 'ONE' }, { ...piece, barcode: 'TWO' }], 5), { quantities: { ONE: 2.5, TWO: 2.5 } })
  assert.deepEqual(fabricTransferQuantities([{ ...roll, current_quantity: 0.1 }, { ...roll, barcode: 'OTHER', current_quantity: 0.2 }], 0.3),
    { quantities: { ROLL: 0.1, OTHER: 0.2 } })
  assert.deepEqual(fabricTransferQuantities([roll, { ...piece, barcode: 'CUT' }], 5), { quantities: { CUT: 2.5, ROLL: 2.5 } })
})
test('fabric transfer plans block shortages, unused labels, mixed locations and partial fixed pieces before sending', () => {
  const unit = { barcode: 'ROLL', unit_type: 'fabric_roll', current_quantity: 5, location_type: 'online' }
  assert.match(fabricTransferQuantities([unit], 6).error, /1 m more needed/)
  assert.match(fabricTransferQuantities([unit, { ...unit, barcode: 'EXTRA' }], 5).error, /unused rolls/)
  assert.match(fabricTransferQuantities([unit, { ...unit, barcode: 'BR', location_type: 'br' }], 10).error, /one source/)
  assert.match(fabricTransferQuantities([{ ...unit, unit_type: 'fabric_cut', metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 5 } }], 2.5).error, /transfer whole/)
  assert.match(fabricTransferQuantities([{ ...unit, unit_type: 'fabric_cut', metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 3 } }], 3).error, /no longer matches/)
})
test('roll prices are per metre at every store, not an assumed 2.5 m', () => {
  for (const store of ['fc', 'br', 'online']) assert.deepEqual(labelPrice(400, 'fabric_roll', store), { amount: 400, basis: 'metre' })
  assert.equal(labelPriceText(labelPrice(400, 'fabric_roll', 'br')), 'Rs 400 / m')
  assert.deepEqual(labelPrice(800, 'outfit', 'fc'), { amount: 800, basis: 'piece' })
})
test('each fixed length prints its exact amount in paise', () => {
  for (const length of [1, 2.5, 3, 1.275]) {
    const price = labelPrice(399.5, 'fabric_cut', 'fc', { current_quantity: length })
    assert.deepEqual(price, { amount: Math.round(399.5 * length * 100) / 100, basis: 'cut', length })
    assert.ok(labelPriceText(price).endsWith(` / ${length} m`))
  }
  assert.equal(labelPriceText(labelPrice(400, 'fabric_cut', 'br', { current_quantity: 3 })), 'Rs 1,200 / 3 m')
})
test('invalid or stale fixed metadata is explicit; lengths accept up to 3 decimals', () => {
  assert.throws(() => fabricSelling({ unit_type: 'fabric_cut', current_quantity: 1, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 3 } }), /no longer matches/)
  assert.throws(() => fabricSelling({ unit_type: 'fabric_cut', current_quantity: 0 }), /no longer matches/)
  assert.throws(() => fabricSelling({ unit_type: 'fabric_roll', current_quantity: 3, metadata: { fabricSellingMode: 'invalid' } }), /no longer matches/)
  for (const length of [0, -1, 0.0001, NaN, Infinity, '3', 10001]) assert.equal(validFabricLength(length), false)
  for (const length of [0.001, 1, 2.5, 3, 10000]) assert.equal(validFabricLength(length), true)
})
test('different fabric barcodes stay on separate checkout lines', () => {
  const { mergeCheckoutLine } = appModule('@/lib/unified-checkout')
  const line = { id: 'one', stockId: 'fabric', category: 'Fabric', qty: 1, size: '', price: 400, barcodes: ['one'], jobs: [] }
  const result = mergeCheckoutLine([line], { ...line, id: 'three', qty: 3, barcodes: ['three'] })
  assert.equal(result.length, 2)
  assert.deepEqual(result.map(line => line.qty), [1, 3])
})
test('split pieces retain cost provenance without counting the invoice received cost twice', () => {
  const module = { exports: {} }
  const source = ts.transpileModule(readFileSync('src/lib/invoice-cost.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  new Function('require', 'module', 'exports', source)(() => appModule('@/lib/label-pricing'), module, module.exports)
  const cost = module.exports.invoiceUnitCost
  const root = { unit_type: 'fabric_roll', cost_status: 'set', unit_cost: 75, original_quantity: 10 }
  const child = { ...root, unit_type: 'fabric_cut', original_quantity: 3, metadata: { source: 'fabric_split' } }
  assert.equal(cost(root, 'Fabric').verifiedCost + cost(child, 'Fabric').verifiedCost, 750)
  assert.equal(child.unit_cost, 75)
})
