import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { reset, sql, value } from './tailor-db.mjs'

const product = '20000000-0000-4000-8000-000000000001'
const quote = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const change = body => JSON.parse(sql(`select manage_fabric_selling(${quote({ requestId: randomUUID(), productId: product, storeId: 'fc', ...body })},'Test admin','owner',array['fc','br','online']);`))
const register = (barcode = 'ROLL', length = 10, type = 'fabric_roll') => JSON.parse(sql(`select register_inventory_labels(${quote([{ barcode, productId: product, locationType: 'fc', itemName: 'Cotton', unitType: type, originalQuantity: length, unitOfMeasure: 'm' }])},'Test admin');`))[0]
const current = (barcode = 'ROLL') => JSON.parse(sql(`select to_jsonb(u) from inventory_units u where barcode='${barcode}';`))
const unitChange = (unit, fields) => ({ barcode: unit.barcode, expectedUpdatedAt: unit.updated_at, expectedQuantity: Number(unit.current_quantity), ...fields })
const sale = (qty, barcodes = []) => JSON.parse(sql(`select unified_offline_checkout(${quote({ requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc', customerName: 'Test customer',
  customerId: '', phone: '', paymentMode: 'Cash', advancePaid: 0, items: [{ id: randomUUID(), stockId: `fc_fab:${product}`, qty, barcodes, jobs: [] }], customerJobs: [] })},'Test admin','owner');`))
beforeEach(() => {
  reset()
  sql(`insert into fc_fabrics(id,store_id,data) values('${product}','fc','{"name":"Cotton","itemType":"Fabric","stockMeters":10,"sellingPrice":400}');`)
})
test('defaults are revisioned, idempotent and do not change stock, receipts or existing barcodes', () => {
  register()
  const before = current()
  const requestId = randomUUID()
  const body = { action: 'default', mode: 'fixed', length: 3, expectedRevision: 0, requestId }
  assert.equal(change(body).profile.length, 3)
  assert.equal(change(body).profile.revision, 1)
  assert.throws(() => change({ ...body, requestId: randomUUID() }), /changed/)
  assert.throws(() => change({ ...body, length: 1 }), /different change/)
  assert.deepEqual(current(), before)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${product}')`), 10)
  assert.equal(value('(select count(*) from offline_orders)'), 0)
})
test('splitting 1m and 3m pieces preserves total physical/aggregate stock and is retry-safe', () => {
  let unit = register()
  sql(`update inventory_units set unit_cost=75,cost_status='set' where barcode='ROLL';`)
  unit = current()
  const request = unitChange(unit, { action: 'split', length: 1, copies: 1, requestId: randomUUID() })
  const first = change(request)
  assert.equal(first.units[0].current_quantity, 1)
  assert.deepEqual(change(request), first)
  assert.equal(value("(select unit_cost from inventory_units where unit_type='fabric_cut')"), 75)
  const second = change(unitChange(current(), { action: 'split', length: 3, copies: 1 }))
  assert.equal(second.units[0].current_quantity, 3)
  assert.equal(current().current_quantity, 6)
  assert.equal(value('(select sum(current_quantity) from inventory_units)'), 10)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${product}')`), 10)
  assert.equal(value('(select sum(quantity_delta) from inventory_events)'), 10)
  assert.equal(value('(select count(*) from offline_orders)'), 0)
  assert.throws(() => change(unitChange(unit, { action: 'split', length: 3, copies: 1 })), /changed/)
})
test('fixed label conversion must match actual metres; partial cuts and over-allocation roll back', () => {
  const unit = register('PIECE', 3)
  assert.throws(() => change(unitChange(unit, { action: 'unit', mode: 'fixed', length: 2.5 })), /actual metres/)
  const result = change(unitChange(unit, { action: 'unit', mode: 'fixed', length: 3 }))
  assert.equal(result.units[0].unit_type, 'fabric_cut')
  assert.throws(() => sale(1, ['PIECE']), /sold in full/)
  assert.equal(current('PIECE').current_quantity, 3)
  assert.equal(value('(select count(*) from offline_orders)'), 0)
  const bill = sale(3, ['PIECE'])
  assert.equal(bill.totalBill, 1200)
  assert.equal(bill.items[0].qty, 3)
  assert.equal(current('PIECE').current_quantity, 0)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${product}')`), 7)
})
test('by-metre rolls sell the entered length and retain existing pooled allocation behavior', () => {
  register('ONE', 1)
  register('OTHER', 9)
  assert.equal(sale(1, ['ONE']).totalBill, 400)
  assert.equal(sale(3, ['OTHER']).totalBill, 1200)
  assert.equal(current('OTHER').current_quantity, 6)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${product}')`), 6)
})
test('registration saves fixed lengths and automatic sales skip pieces too large for the quantity', () => {
  const unit = register('THREE', 3, 'fabric_cut')
  assert.equal(unit.metadata.fabricSellingLength, 3)
  register('ROLL', 7)
  assert.equal(sale(1).totalBill, 400)
  assert.equal(current('THREE').current_quantity, 3)
  assert.equal(current().current_quantity, 6)
})
test('splitting all metres retires the roll; converting a cut to by-metre permits a deliberate recut', () => {
  const unit = register('ROLL', 3)
  const result = change(unitChange(unit, { action: 'split', length: 1, copies: 3 }))
  assert.equal(result.units.length, 3)
  assert.equal(current().status, 'finished')
  assert.equal(current().current_quantity, 0)
  const child = current(result.units[0].barcode)
  assert.throws(() => change(unitChange(child, { action: 'split', length: 0.5, copies: 2 })), /by-metre/)
  change(unitChange(child, { action: 'unit', mode: 'metre', length: null }))
  assert.equal(change(unitChange(current(child.barcode), { action: 'split', length: 0.5, copies: 2 })).units.length, 2)
  assert.equal(value('(select sum(current_quantity) from inventory_units)'), 3)
})
test('fixed-piece guard blocks partial stock changes, invalid inputs and foreign stores', () => {
  const unit = register('THREE', 3, 'fabric_cut')
  assert.throws(() => sql(`update inventory_units set current_quantity=2 where barcode='THREE';`), /sold or returned in full/)
  assert.throws(() => change(unitChange(unit, { action: 'unit', mode: 'fixed', length: 0.0001 })), /positive fixed length/)
  assert.throws(() => change(unitChange(unit, { storeId: 'br', action: 'unit', mode: 'fixed', length: 3 })), /does not belong/)
  assert.throws(() => change(unitChange(unit, { action: 'split', length: 3, copies: 501 })), /1 to 500/)
  assert.equal(sql(`select has_table_privilege('authenticated','fabric_selling_defaults','select');`), 'f')
  assert.equal(sql(`select has_function_privilege('authenticated','manage_fabric_selling(jsonb,text,text,text[])','execute');`), 'f')
})
test('existing source-linked fabric barcodes can be configured without rewriting their identity', () => {
  sql(`update fc_fabrics set data=data||'{"sourceFabricId":"legacy-source"}' where id='${product}';
    select create_inventory_unit('LEGACY','fabric_roll','Cotton','legacy-source',null,null,null,3,'m','fc');`)
  const result = change(unitChange(current('LEGACY'), { action: 'unit', mode: 'fixed', length: 3 }))
  assert.equal(result.units[0].product_id, 'legacy-source')
  assert.equal(result.units[0].metadata.fabricSellingLength, 3)
})
test('500-piece boundary preserves stock and concurrent stale splits cannot duplicate metres', async () => {
  const unit = register()
  const exec = promisify(execFile)
  const requests = [0, 1].map(() => ({ requestId: randomUUID(), productId: product, storeId: 'fc',
    ...unitChange(unit, { action: 'split', length: 0.02, copies: 500 }) }))
  const results = await Promise.allSettled(requests.map(request => exec('psql', [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c',
    `select manage_fabric_selling(${quote(request)},'Test admin','owner',array['fc']);`])))
  assert.equal(results.filter(result => result.status === 'fulfilled').length, 1)
  assert.equal(value("(select count(*) from inventory_units where unit_type='fabric_cut')"), 500)
  assert.equal(value('(select sum(current_quantity) from inventory_units)'), 10)
  assert.equal(current().current_quantity, 0)
})
