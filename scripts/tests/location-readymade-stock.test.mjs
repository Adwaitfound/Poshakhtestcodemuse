import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'
import { reset, sql, value } from './tailor-db.mjs'

const exec = promisify(execFile)
const json = x => `'${JSON.stringify(x).replaceAll("'", "''")}'::jsonb`
const migration = readFileSync('supabase/migrations/20261102010000_location_readymade_stock.sql', 'utf8')
const fabricDetailsMigration = readFileSync('supabase/migrations/20261118000000_transferred_fabric_details.sql', 'utf8')
const quantity = (location, size = 'M') => value(location === 'online'
  ? `(select coalesce(("stockBreakdown"->>'${size}')::numeric,0) from fabrics where id='outfit')`
  : `(select coalesce(sum((data->'stockBreakdown'->>'${size}')::numeric),0) from fc_fabrics where store_id='${location}' and data->>'sourceFabricId'='outfit')`)
const branchId = location => sql(`select id from fc_fabrics where store_id='${location}' and data->>'sourceFabricId'='outfit';`)
const receipt = (location, qty = 2, size = 'M') => JSON.parse(sql(`select universal_stock_receipt('${randomUUID()}','outfit','${location}','${size}',${qty},'Verified test receipt','Test owner','owner');`))
const operation = (action, barcodes, location, id = randomUUID(), extra = {}) => {
  const query = `select universal_inventory_operation('${id}','${action}',${json(barcodes)},'Test owner','owner',
    ${location ? `'${location}'` : 'null'},null,'Verified test movement',${extra.quantity ?? 'null'},
    ${extra.reference ? `'${extra.reference}'` : 'null'},null);`
  return JSON.parse(sql(query))
}
const basket = (location, barcodes, extra = {}) => ({
  requestId: randomUUID(), orderId: randomUUID(), storeId: location, customerId: '',
  customerName: 'Inventory test', phone: '9876543210', paymentMode: 'Cash', advancePaid: 0,
  items: [{ id: randomUUID(), stockId: `fc_fab:${branchId(location)}`, size: 'M',
    qty: barcodes.length, barcodes, jobs: [] }], customerJobs: [], ...extra,
})
const checkout = body => JSON.parse(sql(`select unified_offline_checkout(${json(body)},'Test owner','owner');`))
const correction = (input, bill, items, extra = {}) => ({
  requestId: randomUUID(), orderId: input.orderId, action: 'edit', expectedRevision: bill.checkoutRevision,
  reason: 'Verified correction', customerName: bill.customerName, phone: bill.phone, customerId: bill.customerId,
  items, garments: bill.garments, physicallyReturnedLineIds: [], refundConfirmed: false, ...extra,
})
const edit = body => JSON.parse(sql(`select edit_unified_offline_order(${json(body)},'Test owner','owner');`))

beforeEach(() => {
  reset()
  sql(`update fabrics set "sellingPrice"=500,sku='CANONICAL-SKU',"imageUrl"='data:image/jpeg;base64,YQ==',
    "stockBreakdown"='{"M":0,"L":0}',"productCategory"='Kurta Set' where id='outfit';`)
})

test('merged clothing types match in both stores for existing, in-transit and future size-based transfers', () => {
  sql(`insert into product_types(name) values('Shirt'),('Men''s Shirt') on conflict do nothing;
    update fabrics set "productCategory"='Shirt' where id='outfit';`)
  try {
    const units = receipt('online', 2, 'M')
    operation('send', [units[0].barcode], 'br')
    operation('receive', [units[0].barcode], 'br')
    operation('send', [units[1].barcode], 'fc')
    const before = sql('select jsonb_agg(to_jsonb(u) order by id) from inventory_units u;')
    sql(`select remove_product_type('Shirt','Men''s Shirt','Test owner','owner');`)
    assert.equal(sql('select jsonb_agg(to_jsonb(u) order by id) from inventory_units u;'), before)
    operation('receive', [units[1].barcode], 'fc')
    const numeric = receipt('online', 2, '38')
    for (const [index, store] of ['br', 'fc'].entries()) {
      operation('send', [numeric[index].barcode], store)
      operation('receive', [numeric[index].barcode], store)
      assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='${branchId(store)}';`), "Men's Shirt")
      assert.equal(quantity(store, 'M'), 1)
      assert.equal(quantity(store, '38'), 1)
    }
    assert.equal(sql(`select "productCategory" from fabrics where id='outfit';`), "Men's Shirt")
    assert.equal(value(`count(*) from product_types where name='Shirt'`), 0)
    assert.equal(value('count(*) from inventory_units'), 4)
  } finally { sql(`insert into product_types(name) values('Shirt') on conflict do nothing;`) }
})

test('a measured Online fabric transfer inherits per-metre rates and details only when received', () => {
  sql(`update fabrics set "costPerMeter"=150,"sellingPrice"=480,sku='GREEN-FABRIC',unit='meters',"vendorName"='Test fabric vendor' where id='fabric';`)
  const [unit] = JSON.parse(sql(`select register_inventory_labels(${json([{ barcode: 'FABRIC-ROLL', productId: 'fabric', itemName: 'Test fabric',
    unitType: 'fabric_roll', originalQuantity: 5, unitOfMeasure: 'm', locationType: 'online' }])},'Test owner');`))
  const sent = operation('send', [unit.barcode], 'br', randomUUID(), { quantity: 2.5 })
  assert.equal(value(`(select "currentLength" from fabrics where id='fabric')`), 97.5)
  assert.equal(value(`(select count(*) from fc_fabrics where data->>'sourceFabricId'='fabric')`), 0)
  operation('receive', [sent[0].barcode], 'br')
  const data = JSON.parse(sql(`select data from fc_fabrics where store_id='br' and data->>'sourceFabricId'='fabric';`))
  assert.equal(data.stockMeters, 2.5)
  assert.equal(data.costPerMeter, 150)
  assert.equal(data.sellingPrice, 480)
  assert.equal(data.itemType, 'Fabric')
  assert.equal(data.sku, 'GREEN-FABRIC')
  assert.equal(data.unit, 'meters')
  assert.equal(data.vendorName, 'Test fabric vendor')
  assert.equal(value(`(select sum(current_quantity) from inventory_units where product_id='fabric')`), 5)
})

test('fabric inheritance preserves explicit branch prices including zero, custom details and unrelated products', () => {
  sql(`update fabrics set "costPerMeter"=150,"sellingPrice"=480,sku='ONLINE-SKU' where id='fabric';
    insert into fc_fabrics(id,store_id,data) values
      ('${randomUUID()}','br','{"sourceFabricId":"fabric","name":"Branch name","itemType":"Fabric","stockMeters":5,"costPerMeter":0,"sellingPrice":550,"sku":"BR-SKU","notes":"Keep me"}'),
      ('${randomUUID()}','fc','{"sourceFabricId":"outfit","name":"Outfit","quantity":2}'),
      ('${randomUUID()}','br','{"name":"Local fabric","itemType":"Fabric","stockMeters":3}');`)
  const before = sql('select jsonb_agg(to_jsonb(b) order by id) from fc_fabrics b;')
  sql(`update fabrics set "costPerMeter"=200,"sellingPrice"=700 where id='fabric';
    update fc_fabrics set data=data;`)
  assert.equal(sql('select jsonb_agg(to_jsonb(b) order by id) from fc_fabrics b;'), before)
  const data = JSON.parse(sql(`select data from fc_fabrics where data->>'sourceFabricId'='fabric';`))
  assert.equal(data.costPerMeter, 0)
  assert.equal(data.sellingPrice, 550)
  assert.equal(data.sku, 'BR-SKU')
  assert.equal(data.stockMeters, 5)
  assert.equal(data.notes, 'Keep me')
})

test('historical missing fabric rates are repaired idempotently without rewriting stock, images or financial history', () => {
  sql(`update fabrics set "costPerMeter"=150,"sellingPrice"=480 where id='fabric';
    alter table fc_fabrics disable trigger fc_transferred_fabric_details;
    insert into fc_fabrics(id,store_id,data) values('${randomUUID()}','br',
      '{"sourceFabricId":"fabric","name":"Existing fabric","stockMeters":5,"quantity":0,"costPerMeter":"","sellingPrice":null,"imageUrl":"custom-photo","notes":"Historical","stockBreakdown":{}}');
    alter table fc_fabrics enable trigger fc_transferred_fabric_details;`)
  const snapshot = () => sql(`select jsonb_build_object('source',(select jsonb_agg(to_jsonb(f)) from fabrics f),
    'units',(select jsonb_agg(to_jsonb(u)) from inventory_units u),'bills',(select jsonb_agg(to_jsonb(o)) from offline_orders o),
    'invoices',(select jsonb_agg(to_jsonb(i)) from purchase_invoices i));`)
  const before = snapshot()
  sql(fabricDetailsMigration)
  const data = JSON.parse(sql(`select data from fc_fabrics where data->>'sourceFabricId'='fabric';`))
  assert.equal(data.costPerMeter, 150)
  assert.equal(data.sellingPrice, 480)
  assert.equal(data.stockMeters, 5)
  assert.equal(data.quantity, 0)
  assert.equal(data.name, 'Existing fabric')
  assert.equal(data.imageUrl, 'custom-photo')
  assert.equal(data.notes, 'Historical')
  assert.equal(snapshot(), before)
  const saved = sql('select jsonb_agg(to_jsonb(b) order by id) from fc_fabrics b;')
  sql(fabricDetailsMigration)
  assert.equal(sql('select jsonb_agg(to_jsonb(b) order by id) from fc_fabrics b;'), saved)
})

test('garment transfers retain selected letter and numeric sizes separately in BR and FC', () => {
  for (const category of ['Shirt', "Men's Kurta", 'Top', 'Dress', 'Kurti']) {
    sql(`update fabrics set "productCategory"=${json(category)}#>>'{}' where id='outfit';`)
    for (const store of ['br', 'fc']) {
      const [letter] = receipt('online', 1, 'M')
      const [numeric] = receipt('online', 1, '38')
      operation('send', [letter.barcode, numeric.barcode], store)
      const before = quantity(store, 'M')
      operation('receive', [letter.barcode, numeric.barcode], store)
      assert.equal(quantity(store, 'M'), before + 1)
      assert.equal(quantity(store, '38'), quantity(store, 'M'))
      assert.equal(quantity('online', 'M'), 0)
      assert.equal(quantity('online', '38'), 0)
      assert.equal(sql(`select size from inventory_units where barcode='${numeric.barcode}';`), '38')
      assert.equal(value(`(select "stockBreakdown"->>'38' from fabrics where id='outfit')::numeric`), 0)
    }
  }
})

test('Online send deducts once; only confirmed receipt creates sellable branch stock and preserves metadata', () => {
  const [unit] = receipt('online')
  const id = randomUUID()
  operation('send', [unit.barcode], 'br', id)
  assert.equal(quantity('online'), 1)
  assert.equal(quantity('br'), 0)
  assert.equal(sql(`select status from inventory_units where barcode='${unit.barcode}';`), 'in_transit')
  assert.deepEqual(operation('send', [unit.barcode], 'br', id)[0].status, 'in_transit')
  assert.equal(quantity('online'), 1)
  assert.throws(() => operation('receive', [unit.barcode], 'fc'), /another location/)
  const received = randomUUID()
  operation('receive', [unit.barcode], 'br', received)
  operation('receive', [unit.barcode], 'br', received)
  assert.equal(quantity('br'), 1)
  assert.equal(quantity('online'), 1)
  const data = JSON.parse(sql(`select data from fc_fabrics where id='${branchId('br')}';`))
  assert.equal(data.sourceFabricId, 'outfit')
  assert.equal(data.sellingPrice, 500)
  assert.equal(data.productCategory, 'Kurta Set')
  assert.equal(data.name, 'Test outfit')
  assert.equal(data.sku, 'CANONICAL-SKU')
  assert.equal(data.imageUrl, 'data:image/jpeg;base64,YQ==')
  assert.equal(sql(`select product_id from inventory_units where barcode='${unit.barcode}';`), 'outfit')
  assert.throws(() => operation('receive', [unit.barcode], 'br'), /Only incoming/)
})

test('branch to Online and branch to branch transfers do not credit a destination before receipt', () => {
  const [unit] = receipt('fc')
  operation('send', [unit.barcode], 'br')
  assert.equal(quantity('fc'), 1)
  assert.equal(quantity('br'), 0)
  operation('receive', [unit.barcode], 'br')
  operation('send', [unit.barcode], 'online')
  assert.equal(quantity('br'), 0)
  assert.equal(quantity('online'), 0)
  operation('receive', [unit.barcode], 'online')
  assert.equal(quantity('online'), 1)
  assert.equal(quantity('fc'), 1)
})

test('FBA round trip is location-specific and cannot duplicate an identity', () => {
  const [unit] = receipt('online')
  operation('send', [unit.barcode], 'fba')
  assert.equal(quantity('online'), 1)
  assert.equal(value("(select count(*) from fba_inventory)"), 0)
  operation('receive', [unit.barcode], 'fba')
  assert.equal(value("(select (data->'stockBreakdown'->>'M')::numeric from fba_inventory)"), 1)
  operation('send', [unit.barcode], 'fc')
  assert.equal(value("(select (data->'stockBreakdown'->>'M')::numeric from fba_inventory)"), 0)
  assert.equal(quantity('fc'), 0)
  operation('receive', [unit.barcode], 'fc')
  assert.equal(quantity('fc'), 1)
  assert.equal(quantity('online'), 1)
})

test('branch barcode checkout only deducts physical stock, and Online stock cannot be billed through either RPC', () => {
  receipt('online', 3)
  const [unit] = receipt('fc')
  const input = basket('fc', [unit.barcode])
  const bill = checkout(input)
  assert.equal(quantity('fc'), 1)
  assert.equal(quantity('online'), 3)
  assert.equal(bill.items[0].stockId, input.items[0].stockId)
  assert.equal(bill.items[0].price, 500)
  assert.deepEqual(checkout(input), bill)
  assert.equal(quantity('fc'), 1)
  const bad = basket('fc', [receipt('online', 1)[0].barcode])
  bad.items[0].stockId = 'online_outfit:outfit'
  assert.throws(() => checkout(bad), /Online inventory cannot be billed/)
  assert.throws(() => sql(`select master_offline_sell_readymades('${randomUUID()}','fc','Test','',${json(bad.items)},0,'Cash','Test');`), /Online inventory cannot be billed/)
})

test('incoming stock is never sellable even if destination has another available piece', () => {
  const [online] = receipt('online')
  receipt('fc', 1)
  operation('send', [online.barcode], 'fc')
  assert.throws(() => checkout(basket('fc', [online.barcode])), /not available/)
  assert.equal(quantity('fc'), 1)
  assert.equal(quantity('online'), 1)
})

test('competing checkouts of the same branch barcode produce exactly one sale', async () => {
  const [unit] = receipt('br', 1)
  const a = basket('br', [unit.barcode]); const b = basket('br', [unit.barcode])
  const call = body => exec('psql', [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1',
    '-c', `select unified_offline_checkout(${json(body)},'Test owner','owner');`])
  const results = await Promise.allSettled([call(a), call(b)])
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(quantity('br'), 0)
  assert.equal(value("(select count(*) from offline_orders)"), 1)
  assert.equal(value("(select count(*) from inventory_events where event_type='sold')"), 1)
})

test('size corrections and deductions stay in the unit location', () => {
  receipt('online', 3)
  const [unit] = receipt('fc')
  operation('correct_size', [unit.barcode], null, randomUUID(), { reference: 'L' })
  assert.equal(quantity('fc'), 1)
  assert.equal(quantity('fc', 'L'), 1)
  assert.equal(quantity('online'), 3)
  operation('deduct', [unit.barcode], null)
  assert.equal(quantity('fc', 'L'), 0)
  assert.equal(quantity('online'), 3)
})

test('returns stay excluded until inspection and restore only their physical location', () => {
  receipt('online', 3)
  const [unit] = receipt('br')
  const input = basket('br', [unit.barcode])
  checkout(input)
  operation('return', [unit.barcode], null, randomUUID(), { reference: input.orderId })
  assert.equal(quantity('br'), 1)
  assert.throws(() => checkout(basket('br', [unit.barcode])), /not available/)
  operation('inspect', [unit.barcode], null)
  assert.equal(quantity('br'), 2)
  assert.equal(quantity('online'), 3)
})

test('complete-order correction consumes delta, confirmed return and cancellation never touch Online', () => {
  receipt('online', 3)
  const units = receipt('fc', 3)
  const input = basket('fc', [units[0].barcode])
  let bill = checkout(input)
  const increase = correction(input, bill, [{ ...bill.items[0], qty: 2, barcodes: [units[0].barcode, units[1].barcode] }])
  bill = edit(increase)
  assert.equal(quantity('fc'), 1)
  assert.equal(quantity('online'), 3)
  assert.deepEqual(edit(increase), bill)
  const reduce = correction(input, bill, [{ ...bill.items[0], qty: 1, barcodes: [units[0].barcode] }],
    { physicallyReturnedLineIds: [bill.items[0].id] })
  bill = edit(reduce)
  assert.equal(quantity('fc'), 2)
  assert.equal(quantity('online'), 3)
  const cancel = randomUUID()
  const call = () => JSON.parse(sql(`select cancel_offline_order('${cancel}','${input.orderId}','${bill.updatedAt}','Verified cancellation',true,true,'Test owner','owner');`))
  assert.equal(call().status, 'Cancelled')
  assert.equal(quantity('fc'), 3)
  assert.equal(quantity('online'), 3)
  assert.deepEqual(call().status, 'Cancelled')
  assert.equal(quantity('fc'), 3)
})

test('historical completed shared bill corrects retained ownership without re-deduction, then cancels into its branch only', () => {
  receipt('online', 3)
  const units = receipt('fc', 3)
  const input = basket('fc', [units[0].barcode], { advancePaid: 500 })
  const created = checkout(input)
  const oldItems = created.items.map(item => ({ ...item, stockId: 'online_outfit:outfit', productId: 'outfit', stockSource: 'shared_readymade', status: 'Delivered' }))
  sql(`begin; select set_config('poshakh.unified_order','${input.orderId}',true);
    update offline_orders set data=data || jsonb_build_object('items',${json(oldItems)},'status','Delivered') where id='${input.orderId}'; commit;`)
  const historical = JSON.parse(sql(`select data from offline_orders where id='${input.orderId}';`))
  const request = correction(input, historical, oldItems, { customerName: 'Corrected historic name' })
  let bill = edit(request)
  assert.equal(bill.status, 'Delivered')
  assert.equal(bill.items[0].stockId, `fc_fab:${branchId('fc')}`)
  assert.equal(quantity('fc'), 2)
  assert.equal(quantity('online'), 3)
  assert.deepEqual(JSON.parse(sql(`select before_data from offline_order_changes where request_id='${request.requestId}';`)), historical)
  bill = edit(correction(input, bill, [{ ...bill.items[0], qty: 2, barcodes: [units[0].barcode, units[1].barcode] }]))
  assert.equal(quantity('fc'), 1)
  assert.equal(quantity('online'), 3)
  assert.throws(() => sql(`select cancel_offline_order('${randomUUID()}','${input.orderId}','${bill.updatedAt}','Verify progressed ownership',true,true,'Test owner','owner');`), /manual stock reconciliation/)
  const result = JSON.parse(sql(`select cancel_offline_order('${randomUUID()}','${input.orderId}','${bill.updatedAt}','Verified historical cancellation',false,true,'Test owner','owner');`))
  assert.equal(result.status, 'Cancelled')
  assert.equal(quantity('fc'), 1)
  for (const unit of units.slice(0, 2)) {
    operation('return', [unit.barcode], null, randomUUID(), { reference: input.orderId })
    operation('inspect', [unit.barcode], null)
  }
  assert.equal(quantity('fc'), 3)
  assert.equal(quantity('online'), 3)
})

test('legacy shared non-unified cancellation credits physically returned units at branch, not Online', () => {
  receipt('online', 3)
  const [unit] = receipt('br', 1)
  const input = basket('br', [unit.barcode])
  const created = checkout(input)
  const items = created.items.map(item => ({ ...item, stockId: 'online_outfit:outfit', productId: 'outfit' }))
  sql(`begin; select set_config('poshakh.unified_order','${input.orderId}',true);
    update offline_orders set data=(data-'unifiedCheckout') || jsonb_build_object('items',${json(items)},'orderType','readymade') where id='${input.orderId}'; commit;`)
  const result = JSON.parse(sql(`select cancel_offline_order('${randomUUID()}','${input.orderId}','${created.updatedAt}','Verified legacy return',true,true,'Test owner','owner');`))
  assert.equal(result.status, 'Cancelled')
  assert.equal(quantity('br'), 1)
  assert.equal(quantity('online'), 3)
})

test('genuine duplicate canonical aliases are rejected, not selected arbitrarily', () => {
  const [unit] = receipt('fc')
  const input = basket('fc', [unit.barcode])
  sql(`insert into fc_fabrics(id,store_id,data) select gen_random_uuid(),store_id,data-'locationInventoryVersion' from fc_fabrics where id='${branchId('fc')}';`)
  assert.throws(() => checkout(input), /Ambiguous/)
  assert.throws(() => operation('deduct', [unit.barcode], null), /Ambiguous/)
  assert.equal(quantity('online'), 0)
})

test('canonical branch receipts and generated checkout identities preserve original product ID', () => {
  receipt('fc', 1)
  sql(`select universal_stock_receipt('${randomUUID()}','${branchId('fc')}','fc','M',1,'Verified supplier','Test owner','owner');`)
  assert.equal(quantity('fc'), 2)
  assert.equal(value("(select count(*) from inventory_units where product_id<>'outfit')"), 0)
  sql('delete from inventory_events; delete from inventory_units;')
  const bill = checkout(basket('fc', ['placeholder'], { items: [{ id: randomUUID(), stockId: `fc_fab:${branchId('fc')}`, qty: 1, size: 'M', jobs: [] }] }))
  assert.equal(bill.items[0].barcodes.length, 1)
  assert.equal(sql(`select product_id from inventory_units where barcode='${bill.items[0].barcodes[0]}';`), 'outfit')
  assert.equal(quantity('fc'), 1)
})

test('hosted-style text branch IDs support materialization, receipt and canonical barcode billing', () => {
  const barcode = 'TEXT-LOCATION-UNIT'
  const send = randomUUID(); const receive = randomUUID(); const sale = randomUUID()
  const output = sql(`begin;
    alter table fc_fabrics alter column id drop default;
    alter table fc_fabrics alter column id type text using id::text;
    update fabrics set "stockBreakdown"='{"M":2}' where id='outfit';
    select create_inventory_unit('${barcode}','outfit','Test outfit','outfit',null,'M',null,1,'piece','online',null,null,'Test owner','{}');
    select universal_inventory_operation('${send}','send','["${barcode}"]','Test owner','owner','br',null,'Text receipt');
    select universal_inventory_operation('${receive}','receive','["${barcode}"]','Test owner','owner','br',null,'Text receipt');
    select master_offline_sell_readymades('${sale}','br','Text ID customer','',
      jsonb_build_array(jsonb_build_object('stockId','fc_fab:'||(select id from fc_fabrics where store_id='br'),
        'size','M','qty',1,'unitType','outfit','barcodes',jsonb_build_array('${barcode}'))),0,'Cash','Test owner');
    select jsonb_build_object('online',(select "stockBreakdown"->'M' from fabrics where id='outfit'),
      'branch',(select data->'stockBreakdown'->'M' from fc_fabrics where store_id='br'),
      'canonical',(select product_id from inventory_units where barcode='${barcode}'));
    rollback;`)
  const result = output.split('\n').filter(row => row.startsWith('{')).map(row => JSON.parse(row)).find(row => row.canonical)
  assert.deepEqual(result, { online: 1, branch: 0, canonical: 'outfit' })
})

test('verified physical backfill preserves identities, timestamps and total quantity, and runs only once', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":5}' where id='outfit';
    select create_inventory_unit('BACKFILL-FC','outfit','Test outfit','outfit',null,'M',null,1,'piece','fc',null,null,'Test owner','{}');
    select create_inventory_unit('BACKFILL-BR','outfit','Test outfit','outfit',null,'M',null,1,'piece','br',null,null,'Test owner','{}');
    truncate location_readymade_reconciliations,location_readymade_installation;`)
  const units = sql('select jsonb_agg(to_jsonb(u) order by barcode) from inventory_units u;')
  const events = sql('select jsonb_agg(to_jsonb(e) order by id) from inventory_events e;')
  sql(migration)
  assert.equal(quantity('online'), 3)
  assert.equal(quantity('fc'), 1)
  assert.equal(quantity('br'), 1)
  assert.equal(sql('select jsonb_agg(to_jsonb(u) order by barcode) from inventory_units u;'), units)
  assert.equal(sql('select jsonb_agg(to_jsonb(e) order by id) from inventory_events e;'), events)
  sql(migration)
  assert.equal(quantity('online') + quantity('fc') + quantity('br'), 5)
  assert.equal(value('(select count(*) from location_readymade_reconciliations)'), 1)
})

test('legacy shared in-transit quantity leaves Online once and is not sellable until destination receives', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":3}' where id='outfit';
    select create_inventory_unit('OLD-TRANSIT','outfit','Test outfit','outfit',null,'M',null,1,'piece','online',null,null,'Test owner','{}');
    select record_inventory_event('OLD-TRANSIT','transfer_out','br',null,null,0,'inventory_operation','${randomUUID()}','Test owner','Old shared transfer','{"sharedReadymade":true,"aggregateSynced":true}');
    truncate location_readymade_reconciliations,location_readymade_installation;`)
  sql(migration)
  assert.equal(quantity('online'), 2)
  assert.equal(quantity('br'), 0)
  assert.equal(value("(select shared_transit from location_readymade_reconciliations where product_id='outfit' and size='M')"), 1)
  operation('receive', ['OLD-TRANSIT'], 'br')
  assert.equal(quantity('br'), 1)
  assert.equal(quantity('online'), 2)
})

test('competing send and sale cannot deduct the same physical branch piece twice', async () => {
  const [unit] = receipt('fc', 1)
  const sale = basket('fc', [unit.barcode])
  const args = [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c']
  const outcomes = await Promise.allSettled([
    exec('psql', [...args, `select unified_offline_checkout(${json(sale)},'Test owner','owner');`]),
    exec('psql', [...args, `select universal_inventory_operation('${randomUUID()}','send',${json([unit.barcode])},'Test owner','owner','br',null,'Competing transfer');`]),
  ])
  assert.equal(outcomes.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(quantity('fc'), 0)
  assert.equal(quantity('br'), 0)
  const status = sql(`select status from inventory_units where barcode='${unit.barcode}';`)
  assert.ok(['sold', 'in_transit'].includes(status))
  assert.equal(value("(select count(*) from inventory_events where event_type in ('sold','transfer_out'))"), 1)
})

test('negative/ambiguous physical backfill fails atomically without invented stock', () => {
  sql(`select create_inventory_unit('NEGATIVE-FC','outfit','Test outfit','outfit',null,'M',null,1,'piece','fc',null,null,'Test owner','{}');
    truncate location_readymade_reconciliations,location_readymade_installation;`)
  assert.throws(() => sql(migration), /check constraint/)
  assert.equal(quantity('online'), 0)
  assert.equal(quantity('fc'), 0)
  assert.equal(value('(select count(*) from location_readymade_reconciliations)'), 0)
  assert.equal(value('(select count(*) from inventory_units)'), 1)
  sql("update fabrics set \"stockBreakdown\"='{\"M\":1}' where id='outfit';")
  sql(migration)
  assert.equal(quantity('online'), 0)
  assert.equal(quantity('fc'), 1)
})

test('explicit barcode-authoritative reconciliation audits deficits without rewriting barcodes, events or orders', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":1}' where id='outfit';
    select create_inventory_unit('TRUTH-FC-1','outfit','Test outfit','outfit',null,'M',null,1,'piece','fc',null,null,'Test owner','{}');
    select create_inventory_unit('TRUTH-FC-2','outfit','Test outfit','outfit',null,'M',null,1,'piece','fc',null,null,'Test owner','{}');
    select create_inventory_unit('TRUTH-ONLINE','outfit','Test outfit','outfit',null,'M',null,1,'piece','online',null,null,'Test owner','{}');
    truncate location_readymade_reconciliations,location_readymade_installation;`)
  const units = sql('select jsonb_agg(to_jsonb(u) order by barcode) from inventory_units u;')
  const events = sql('select jsonb_agg(to_jsonb(e) order by id) from inventory_events e;')
  sql(migration.replace('begin;', "begin; select set_config('poshakh.location_reconciliation','active_barcode_locations',true);"))
  assert.equal(quantity('online'), 1)
  assert.equal(quantity('fc'), 2)
  assert.equal(value("(select approved_adjustment from location_readymade_reconciliations where product_id='outfit')"), 2)
  assert.equal(sql("select reconciliation_basis from location_readymade_reconciliations where product_id='outfit';"), 'active_barcode_locations')
  assert.equal(sql('select jsonb_agg(to_jsonb(u) order by barcode) from inventory_units u;'), units)
  assert.equal(sql('select jsonb_agg(to_jsonb(e) order by id) from inventory_events e;'), events)
  sql(migration)
  assert.equal(quantity('fc'), 2)
  assert.equal(quantity('online'), 1)
})

test('barcode-authoritative reconciliation preserves unlabelled surplus and existing zero-stock branch metadata', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":5,"L":7}' where id='outfit';
    select create_inventory_unit('SURPLUS-FC','outfit','Test outfit','outfit',null,'M',null,1,'piece','fc',null,null,'Test owner','{}');
    insert into fc_fabrics(id,store_id,data) values(gen_random_uuid(),'fc',
      '{"sourceFabricId":"outfit","name":"Local name","sellingPrice":650,"notes":"Keep branch notes","itemType":"outfit","quantity":0,"stockBreakdown":{}}');
    truncate location_readymade_reconciliations,location_readymade_installation;`)
  sql(migration.replace('begin;', "begin; select set_config('poshakh.location_reconciliation','active_barcode_locations',true);"))
  assert.equal(quantity('online'), 4)
  assert.equal(quantity('online','L'), 7)
  assert.equal(quantity('fc'), 1)
  const data = JSON.parse(sql(`select data from fc_fabrics where id='${branchId('fc')}';`))
  assert.equal(data.name, 'Local name')
  assert.equal(data.sellingPrice, 650)
  assert.equal(data.notes, 'Keep branch notes')
  assert.equal(value("(select approved_adjustment from location_readymade_reconciliations where product_id='outfit')"), 0)
})

test('accessories preserve semantic category instead of inserting invalid physical jewellery category', () => {
  sql(`update fabrics set type='jewellery',"productCategory"='Accessories' where id='outfit';`)
  const [unit] = receipt('online', 1)
  operation('send', [unit.barcode], 'br')
  operation('receive', [unit.barcode], 'br')
  assert.equal(sql(`select data->>'itemType' from fc_fabrics where id='${branchId('br')}';`), 'Accessories')
  assert.equal(sql(`select data->>'productCategory' from fc_fabrics where id='${branchId('br')}';`), 'Accessories')
  assert.equal(quantity('br'), 1)
  assert.equal(quantity('online'), 0)
  const bill = checkout(basket('br', [unit.barcode]))
  assert.equal(bill.items[0].category, 'accessories')
  assert.equal(quantity('br'), 0)
  assert.equal(quantity('online'), 0)
})

test('fabric transfers retain fractional metres and remain separate from piece stock', () => {
  const [unit] = JSON.parse(sql(`select universal_stock_receipt('${randomUUID()}','fabric','online',null,2.5,'Verified fabric roll','Test owner','owner');`))
  assert.equal(value('(select "currentLength" from fabrics where id=\'fabric\')'), 102.5)
  operation('send', [unit.barcode], 'br')
  assert.equal(value('(select "currentLength" from fabrics where id=\'fabric\')'), 100)
  assert.equal(value("(select count(*) from fc_fabrics where data->>'sourceFabricId'='fabric')"), 0)
  operation('receive', [unit.barcode], 'br')
  assert.equal(value("(select (data->>'stockMeters')::numeric from fc_fabrics where data->>'sourceFabricId'='fabric')"), 2.5)
  operation('deduct', [unit.barcode], null, randomUUID(), { quantity: 0.5 })
  assert.equal(value("(select (data->>'stockMeters')::numeric from fc_fabrics where data->>'sourceFabricId'='fabric')"), 2)
  assert.equal(value('(select "currentLength" from fabrics where id=\'fabric\')'), 100)
  assert.equal(quantity('online'), 0)
})
