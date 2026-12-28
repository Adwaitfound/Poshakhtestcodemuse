import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { reset, sql, value } from './tailor-db.mjs'

beforeEach(reset)
const product = '00000000-0000-4000-8000-000000000090'
const order = '00000000-0000-4000-8000-000000000091'
const quote = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const line = (barcodes, size = 'M', qty = barcodes.length) => ({ stockId: `fc_fab:${product}`, size, qty, barcodes })
const sell = (items, paid = 'null', id = order) => `select master_offline_sell_readymades('${id}','br','Buyer','',${quote(items)},${paid},'UPI','Cashier');`
function seed() {
  sql(`insert into fc_fabrics(id,store_id,data) values('${product}','br','{"name":"BR Kurta","itemType":"Kurta Set","quantity":5,"sellingPrice":2200,"stockBreakdown":{"M":3,"L":2},"sizeBreakdown":{"M":3,"L":2}}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type)
      values('SALE-M1','outfit','${product}','BR Kurta','M',1,'br'),
        ('SALE-M2','outfit','${product}','BR Kurta','M',1,'br'),
        ('SALE-L1','outfit','${product}','BR Kurta','L',1,'br');`)
}

test('multi-piece scanned line saves names and deducts exactly two, not four', () => {
  seed()
  const bill = JSON.parse(sql(sell([line(['SALE-M1', 'SALE-M2'])], 3000)))
  assert.equal(bill.items[0].itemName, 'BR Kurta')
  assert.equal(bill.items[0].qty, 2)
  assert.equal(bill.totalBill, 4400)
  assert.equal(bill.balanceDue, 1400)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '3')
  assert.equal(sql(`select data->'stockBreakdown'->>'M' from fc_fabrics where id='${product}';`), '1')
  assert.equal(value(`count(*) from inventory_units where status='sold'`), 2)
  assert.equal(JSON.parse(sql(`select data from offline_orders where id='${order}';`)).items[0].itemName, 'BR Kurta')
  assert.deepEqual(JSON.parse(sql(sell([line(['SALE-M1', 'SALE-M2'])], 3000))), bill)
  assert.equal(value(`count(*) from inventory_events where event_type='sold'`), 2)
})

test('sold-out size remains zero and cancellation synchronises size and total once', () => {
  seed()
  sql(`update fc_fabrics set data=data || '{"stockBreakdown":{"M":2,"L":2},"sizeBreakdown":{"M":2,"L":2}}' where id='${product}';`)
  const bill = JSON.parse(sql(sell([line(['SALE-M1', 'SALE-M2'])])))
  assert.equal(sql(`select data->'stockBreakdown'->>'M' from fc_fabrics where id='${product}';`), '0')
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '2')
  const cancel = `select cancel_offline_order('00000000-0000-4000-8000-000000000092','${order}','${bill.createdAt}','Returned',true,true,'Admin','admin');`
  sql(cancel)
  sql(cancel)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '4')
  assert.equal(sql(`select data->'stockBreakdown'->>'M' from fc_fabrics where id='${product}';`), '2')
})

test('mixed sizes preserve every name, and invalid later line rolls back all movements', () => {
  seed()
  const invalid = [line(['SALE-M1']), line(['SALE-L1'], 'XL')]
  assert.throws(() => sql(sell(invalid)), /unavailable|stock available/)
  assert.equal(value(`count(*) from offline_orders`), 0)
  assert.equal(value(`count(*) from inventory_events where event_type='sold'`), 0)
  const bill = JSON.parse(sql(sell([line(['SALE-M1']), line(['SALE-L1'], 'L')])))
  assert.equal(bill.items.length, 2)
  assert.ok(bill.items.every(item => item.itemName === 'BR Kurta'))
  assert.equal(bill.totalBill, 4400)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '3')
})

test('duplicate, fractional and wrong-location pieces are rejected without a bill', () => {
  seed()
  assert.throws(() => sql(sell([line(['SALE-M1', 'SALE-M1'])])), /only be sold once/)
  assert.throws(() => sql(sell([line(['SALE-M1'], 'M', 1.2)])), /matching scanned barcode/)
  sql(`update inventory_units set location_type='fc' where barcode='SALE-M1';`)
  assert.throws(() => sql(sell([line(['SALE-M1'])])), /unavailable for this store/)
  assert.equal(value(`count(*) from offline_orders`), 0)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '5')
})

test('quantity-only branch stock stays synchronised through sale and cancellation', () => {
  sql(`insert into fc_fabrics(id,store_id,data) values('${product}','br','{"name":"Earrings","itemType":"Accessories","quantity":2,"sellingPrice":300,"stockBreakdown":{"quantity":2}}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,location_type)
      values('EARRING','accessory','${product}','Earrings',1,'br');`)
  const bill = JSON.parse(sql(sell([line(['EARRING'], null)])))
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '1')
  assert.equal(sql(`select data->'stockBreakdown'->>'quantity' from fc_fabrics where id='${product}';`), '1')
  sql(`select cancel_offline_order('00000000-0000-4000-8000-000000000092','${order}','${bill.createdAt}','Returned',true,true,'Admin','admin');`)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '2')
  assert.equal(sql(`select data->'stockBreakdown'->>'quantity' from fc_fabrics where id='${product}';`), '2')
})

test('multi-piece shared line consumes and bills two pieces once', () => {
  sql(`update fabrics set "sellingPrice"=1104 where id='outfit';
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,location_type,size)
      values('SHARED-1','outfit','outfit','Test outfit',1,'br','M'),
        ('SHARED-2','outfit','outfit','Test outfit',1,'br','M');`)
  const bill = JSON.parse(sql(sell([{ stockId: 'online_outfit:outfit', qty: 2, size: 'M', barcodes: ['SHARED-1', 'SHARED-2'] }])))
  assert.equal(bill.totalBill, 2208)
  assert.equal(bill.items[0].qty, 2)
  assert.equal(value(`("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`), 3)
  assert.equal(value(`count(*) from inventory_events where event_type='sold'`), 2)
})

test('multiple fabric rolls and mixed shared pieces retain prices and exact metres', () => {
  sql(`insert into fc_fabrics(id,store_id,data) values('${product}','br','{"name":"Silk","itemType":"Fabric","stockMeters":10,"sellingPrice":600}');
    update fabrics set "sellingPrice"=1104 where id='outfit';
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,unit_of_measure,location_type,size)
      values('ROLL-1','fabric_roll','${product}','Silk',5,'m','br',null),
        ('ROLL-2','fabric_roll','${product}','Silk',5,'m','br',null),
        ('SHARED-1','outfit','outfit','Test outfit',1,'piece','br','M');`)
  const items = [
    { ...line(['ROLL-1'], null, 2.5), unitType: 'fabric_roll' },
    { ...line(['ROLL-2'], null, 1.5), unitType: 'fabric_roll' },
    { stockId: 'online_outfit:outfit', qty: 1, size: 'M', barcodes: ['SHARED-1'] },
  ]
  const bill = JSON.parse(sql(sell(items)))
  assert.equal(bill.totalBill, 3504)
  assert.deepEqual(bill.items.map(item => item.itemName).sort(), ['Silk', 'Silk', 'Test outfit'])
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${product}';`), '6.0')
  assert.equal(value(`current_quantity from inventory_units where barcode='ROLL-1'`), 2.5)
  assert.equal(value(`current_quantity from inventory_units where barcode='ROLL-2'`), 3.5)
  assert.equal(sql(`select status from inventory_units where barcode='SHARED-1';`), 'sold')
})
