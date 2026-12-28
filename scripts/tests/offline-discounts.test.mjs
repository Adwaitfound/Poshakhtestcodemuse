import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { reset, sql, value } from './tailor-db.mjs'

const json = data => `'${JSON.stringify(data).replaceAll("'", "''")}'::jsonb`
const id = '00000000-0000-4000-8000-000000000081'
const product = '00000000-0000-4000-8000-000000000082'
beforeEach(() => { reset(); sql('truncate offline_discount_offers;') })
function offer(patch = {}) {
  const data = { name: 'Test', code: 'SAVE', kind: 'percent', value: 10, audience: 'all', minOrders: 0, minSpend: 0,
    inactiveDays: 90, minSubtotal: 0, maxDiscount: null, startsAt: null, endsAt: null, active: true, storeIds: ['fc', 'br'], ...patch }
  sql(`insert into offline_discount_offers(data) values(${json(data)});`)
}
function quote(order, selection = {}, role = 'admin') {
  return JSON.parse(sql(`select offline_discount_quote(${json({ storeId: 'br', totalBill: 1000, items: [], phone: '', ...order })},${json(selection)},'${role}');`))
}
function seed() {
  sql(`do $$ begin
      if to_regclass('public.product_types') is not null then
        insert into public.product_types(name) values('Kurta'),('Dress') on conflict do nothing;
      end if;
    end $$;
    insert into fc_fabrics(id,store_id,data) values('${product}','br','{"name":"Kurta","itemType":"Kurta","quantity":6,"sellingPrice":200,"stockBreakdown":{"M":6}}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type)
    select 'DISC-'||n,'outfit','${product}','Kurta','M',1,'br' from generate_series(1,6) n;`)
}
const pieces = qty => [{ stockId: `fc_fab:${product}`, price: 1, size: 'M', qty, barcodes: Array.from({ length: qty }, (_, n) => `DISC-${n + 1}`) }]
function sell(selection, { qty = 3, paid = 'null', role = 'admin' } = {}) {
  return JSON.parse(sql(`select sell_offline_discounted('${id}','br','Buyer','8484820051',${json(pieces(qty))},${paid},'UPI','Admin',null,${json(selection)},'${role}');`))
}
function custom(updates, request = '00000000-0000-4000-8000-000000000083') {
  return JSON.parse(sql(`select save_offline_order('${request}','${id}','create',${json({
    storeId: 'br', orderType: 'custom', customerName: 'Buyer', phone: '8484820051', totalBill: 1000, advancePaid: 0,
    garments: [{ type: 'Kurta', serviceCharge: 1000 }], ...updates,
  })},null,'Admin','admin');`))
}

test('measurement edits on existing custom orders persist without changing payments or stock', () => {
  const saved = custom({ garments: [{ type: 'Kurta', serviceCharge: 1000, measurements: { Bust: '36', Waist: '30' } }], advancePaid: 400 })
  const garments = saved.garments.map(garment => ({ ...garment, measurements: { ...garment.measurements, Bust: '38' } }))
  const updates = {
    garments, measurements: { Bust: '38', Waist: '30' },
    measurementsByGarment: { Kurta: { Bust: '38', Waist: '30' } },
    customerMeasurementsByGarment: { Kurta: { Bust: '38', Waist: '30' } },
    totalBill: saved.totalBill, advancePaid: saved.advancePaid, balanceDue: saved.balanceDue,
  }
  const result = JSON.parse(sql(`select save_offline_order('00000000-0000-4000-8000-000000000084','${id}','edit',${json(updates)},'${saved.updatedAt}','Admin','admin');`))
  assert.equal(result.garments[0].measurements.Bust, '38')
  assert.equal(result.measurementsByGarment.Kurta.Waist, '30')
  assert.equal(result.totalBill, saved.totalBill)
  assert.equal(result.advancePaid, saved.advancePaid)
  assert.equal(result.balanceDue, saved.balanceDue)
  assert.equal(JSON.parse(sql(`select data from offline_orders where id='${id}';`)).garments[0].measurements.Bust, '38')
  assert.equal(value('count(*) from inventory_events'), 0)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
})

test('buy2get1 frees globally cheapest eligible units, repeats for six, and excludes metres', () => {
  offer({ kind: 'buy2get1', value: 0 })
  const cart = { totalBill: 5000, items: [{ qty: 2, price: 100 }, { qty: 2, price: 300 }, { qty: 2, price: 200 }, { qty: 3, price: 50, unitType: 'fabric_roll' }] }
  const result = quote(cart, { code: 'save' })
  assert.equal(result.offerAmount, 200)
  assert.equal(result.total, 4800)
  assert.equal(quote({ items: [{ qty: 2, price: 100 }] }).suggestions.length, 0)
  assert.throws(() => quote({ items: [{ qty: 2, price: 100 }] }, { code: 'SAVE' }), /not eligible/)
})
test('percent manual discount applies after one offer, caps and paise round correctly', () => {
  offer({ maxDiscount: 50 })
  const result = quote({ totalBill: 999.99 }, { code: 'SAVE', manual: { kind: 'percent', value: 10, reason: 'Loyal customer' } })
  assert.equal(result.offerAmount, 50)
  assert.equal(result.manualAmount, 95)
  assert.equal(result.total, 854.99)
  assert.throws(() => quote({}, { manual: { kind: 'percent', value: 101, reason: 'x' } }), /valid amount/)
  assert.throws(() => quote({}, { manual: { kind: 'fixed', value: 1001, reason: 'x' } }), /exceeds/)
  assert.throws(() => quote({}, { manual: { kind: 'fixed', value: 50, reason: '' } }), /reason/)
  assert.throws(() => quote({}, { manual: { kind: 'fixed', value: 50, reason: 'x' } }, 'fc'), /Only owners/)
})
test('eligibility respects dates, stores, thresholds and ranks best saving', () => {
  offer({ minSubtotal: 500 })
  offer({ code: 'BEST', kind: 'fixed', value: 200 })
  offer({ code: 'EXPIRED', endsAt: '2020-01-01T00:00:00Z' })
  offer({ code: 'FUTURE', startsAt: '2100-01-01T00:00:00Z' })
  offer({ code: 'OTHER', storeIds: ['fc'] })
  offer({ code: 'OFF', active: false })
  const result = quote({})
  assert.deepEqual(result.suggestions.map(item => item.offer.code), ['BEST', 'SAVE'])
  assert.equal(quote({ totalBill: 499 }).suggestions.length, 1)
  for (const code of ['EXPIRED', 'FUTURE', 'OTHER', 'OFF', 'MISSING']) assert.throws(() => quote({}, { code }), /not eligible/)
})
test('loyalty matches Indian phone formats, excludes cancelled/uncompleted and uses completed net spend', () => {
  offer({ code: 'FIRST', audience: 'first' })
  offer({ code: 'VIP', audience: 'vip', minOrders: 2, minSpend: 1500 })
  offer({ code: 'BACK', audience: 'winback', inactiveDays: 30 })
  assert.equal(quote({ phone: '' }).suggestions.length, 0)
  assert.equal(quote({ phone: '8484820051' }, { code: 'FIRST' }).offerAmount, 100)
  sql(`insert into offline_orders(id,data,created_at) values
    ('old1','{"storeId":"fc","phone":"+91 84848 20051","status":"Paid","totalBill":1000,"createdAt":"2020-01-01T00:00:00Z"}','2020-01-01'),
    ('old2','{"storeId":"br","customerPhone":"8484820051","status":"Delivered","totalBill":1000,"refundedAmount":200,"createdAt":"2020-01-01T00:00:00Z"}','2020-01-01'),
    ('cancel','{"storeId":"br","phone":"8484820051","status":"Cancelled","totalBill":9000}',now()),
    ('pending','{"storeId":"br","phone":"8484820051","status":"Taken","totalBill":9000}',now());`)
  const result = quote({ phone: '8484820051' })
  assert.equal(result.loyalty.orders, 2)
  assert.equal(result.loyalty.spend, 1800)
  assert.deepEqual(result.suggestions.map(item => item.offer.code).sort(), ['BACK', 'VIP'])
  assert.throws(() => quote({ phone: '8484820051' }, { code: 'FIRST' }), /not eligible/)
})
test('discounted barcode sale uses authoritative price, deducts all units once and retains snapshot', () => {
  seed(); offer({ kind: 'buy2get1', value: 0 })
  const bill = sell({ code: 'SAVE', manual: { kind: 'fixed', value: 50, reason: 'Courtesy' } })
  assert.equal(bill.subtotal, 600)
  assert.equal(bill.discountTotal, 250)
  assert.equal(bill.totalBill, 350)
  assert.equal(bill.advancePaid, 350)
  assert.equal(bill.balanceDue, 0)
  assert.equal(bill.discount.appliedBy, 'Admin')
  assert.equal(value(`count(*) from inventory_units where status='sold'`), 3)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '3')
  sql(`update offline_discount_offers set data=data || '{"active":false}';`)
  assert.deepEqual(sell({ code: 'SAVE' }), bill)
  assert.equal(value(`count(*) from inventory_events where event_type='sold'`), 3)
  const stored = JSON.parse(sql(`select data from offline_orders where id='${id}';`))
  assert.equal(stored.discount.offer.kind, 'buy2get1')
  sql(`select cancel_offline_order('00000000-0000-4000-8000-000000000084','${id}','${bill.createdAt}','Returned',true,true,'Admin','admin');`)
  assert.equal(value(`(data->>'refundedAmount')::numeric from offline_orders where id='${id}'`), 350)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '6')
})

test('invalid offer, unauthorized manual and overpayment roll back bills and all stock movements', () => {
  seed(); offer()
  for (const run of [
    () => sell({ code: 'BAD' }),
    () => sell({ manual: { kind: 'fixed', value: 50, reason: 'x' } }, { role: 'fc' }),
    () => sell({ code: 'SAVE' }, { paid: 600 }),
    () => sell({ code: 'SAVE', expectedTotal: 500 }),
  ]) {
    assert.throws(run)
    assert.equal(value('count(*) from offline_orders'), 0)
    assert.equal(value(`count(*) from inventory_events where event_type='sold'`), 0)
    assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '6')
  }
})
test('custom checkout computes subtotal, saves net payments and retries without discount duplication', () => {
  offer()
  const updates = { totalBill: 1, advancePaid: 200, discountSelection: { code: 'SAVE' } }
  const bill = custom(updates)
  assert.equal(bill.subtotal, 1000)
  assert.equal(bill.totalBill, 900)
  assert.equal(bill.balanceDue, 700)
  assert.deepEqual(custom(updates), bill)
  assert.equal(value('count(*) from offline_order_changes'), 1)
  assert.throws(() => sql(`select save_offline_order('00000000-0000-4000-8000-000000000085','${id}','edit','{"totalBill":1}','${bill.updatedAt}','Admin','admin');`), /locked/)
  const edited = JSON.parse(sql(`select save_offline_order('00000000-0000-4000-8000-000000000086','${id}','edit','{"notes":"Updated"}','${bill.updatedAt}','Admin','admin');`))
  assert.equal(edited.totalBill, 900)
  assert.equal(edited.discountTotal, 100)
  const payment = JSON.parse(sql(`select save_offline_order('00000000-0000-4000-8000-000000000087','${id}','workflow',
    '{"advancePaid":300,"balanceDue":600,"paymentProofs":[{"amount":100,"proof":"test-proof"}]}','${edited.updatedAt}','Cashier','fc');`))
  assert.equal(payment.totalBill, 900)
  assert.equal(payment.balanceDue, 600)
  assert.equal(payment.discountTotal, 100)
})
test('combined checkout discounts stitching and scanned items together without changing full stock use', () => {
  seed(); offer({ kind: 'buy2get1', value: 0 })
  const bill = custom({ items: pieces(3), orderType: 'combined', totalBill: 1600, discountSelection: { code: 'SAVE' } })
  assert.equal(bill.subtotal, 1600)
  assert.equal(bill.totalBill, 1400)
  assert.equal(bill.items[0].price, 200)
  assert.equal(value(`count(*) from inventory_units where status='sold'`), 3)
  const edited = JSON.parse(sql(`select save_offline_order('00000000-0000-4000-8000-000000000088','${id}','edit',
    '{"notes":"Customer confirmed"}','${bill.updatedAt}','Admin','admin');`))
  assert.equal(edited.totalBill, 1400)
  assert.equal(edited.subtotal, 1600)
  assert.equal(value(`count(*) from inventory_events where event_type='sold'`), 3)
})
test('discount functions and offer table are not directly writable/executable by browser roles', () => {
  assert.equal(sql(`select has_table_privilege('anon','offline_discount_offers','insert');`), 'f')
  assert.equal(sql(`select has_table_privilege('authenticated','offline_discount_offers','update');`), 'f')
  assert.equal(sql(`select has_function_privilege('anon','offline_discount_quote(jsonb,jsonb,text)','execute');`), 'f')
  assert.equal(sql(`select has_function_privilege('authenticated','apply_offline_discount(text,jsonb,numeric,text,text)','execute');`), 'f')
})

test('saree offer uses catalogue category, frees cheapest every pair, ignores fake labels and other products', () => {
  seed()
  sql(`update fc_fabrics set data=data || '{"itemType":"Saree"}' where id='${product}';`)
  offer({ kind: 'saree1get1', value: 0 })
  const result = quote({ totalBill: 2500, items: [
    { stockId: `fc_fab:${product}`, qty: 1, price: 800 },
    { stockId: `fc_fab:${product}`, qty: 1, price: 300 },
    { stockId: `fc_fab:${product}`, qty: 1, price: 500 },
    { stockId: `fc_fab:${product}`, qty: 1, price: 200 },
    { stockId: 'online_outfit:outfit', qty: 2, price: 50, itemType: 'Saree', itemName: 'Saree' },
    { qty: 2, price: 1, unitType: 'fabric_roll' },
  ] }, { code: 'SAVE' })
  assert.equal(result.offerAmount, 500)
  assert.equal(result.total, 2000)
  assert.throws(() => quote({ items: [{ stockId: `fc_fab:${product}`, qty: 1, price: 800 }] }, { code: 'SAVE' }), /not eligible/)
})
test('saree sale deducts both selected physical pieces and cancellation refunds only net payment', () => {
  seed()
  sql(`update fc_fabrics set data=data || '{"itemType":"Sari"}' where id='${product}';`)
  offer({ kind: 'saree1get1', value: 0 })
  const bill = sell({ code: 'SAVE' }, { qty: 2 })
  assert.equal(bill.subtotal, 400)
  assert.equal(bill.discountTotal, 200)
  assert.equal(bill.totalBill, 200)
  assert.equal(bill.items[0].qty, 2)
  assert.equal(value(`count(*) from inventory_units where status='sold'`), 2)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '4')
  assert.deepEqual(sell({ code: 'SAVE' }, { qty: 2 }), bill)
  sql(`select cancel_offline_order('00000000-0000-4000-8000-000000000089','${id}','${bill.createdAt}','Returned',true,true,'Admin','admin');`)
  assert.equal(value(`(data->>'refundedAmount')::numeric from offline_orders where id='${id}'`), 200)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${product}';`), '6')
})
test('shared catalogue saree categories qualify but product names alone never do', () => {
  offer({ kind: 'saree1get1', value: 0 })
  sql(`update fabrics set type=' Sarees ' where id='outfit';`)
  const cart = { items: [{ stockId: 'online_outfit:outfit', qty: 2, price: 450 }] }
  assert.equal(quote(cart, { code: 'SAVE' }).offerAmount, 450)
  sql(`update fabrics set type='outfit',name='Lovely Saree' where id='outfit';`)
  assert.throws(() => quote(cart, { code: 'SAVE' }), /not eligible/)
})
test('buy4pay3 ranks 2.5 metre fabric products with readymades and repeats for eight', () => {
  offer({ kind: 'buy3get1', value: 0 })
  const result = quote({ totalBill: 6000, items: [
    { qty: 2, price: 1000 },
    { qty: 5, price: 200, unitType: 'fabric_roll' },
  ] }, { code: 'SAVE' })
  assert.equal(result.offerAmount, 500)
  const eight = quote({ totalBill: 10000, items: [
    { qty: 4, price: 1000 }, { qty: 10, price: 200, unitType: 'fabric_cut' },
  ] }, { code: 'SAVE' })
  assert.equal(eight.offerAmount, 1000)
  assert.equal(quote({ totalBill: 4000, items: [{ qty: 10, price: 100, unitType: 'fabric_roll' }] }, { code: 'SAVE' }).offerAmount, 250)
})
test('non-multiple fabric lines are entirely ineligible, not rounded or partially counted', () => {
  offer({ kind: 'buy3get1', value: 0 })
  for (const qty of [2.49, 2.501, 3, 4.99, 5.001, 7.4]) {
    assert.throws(() => quote({ items: [{ qty: 3, price: 500 }, { qty, price: 100, unitType: 'fabric_roll' }] }, { code: 'SAVE' }), /not eligible/)
  }
  const result = quote({ totalBill: 3000, items: [{ qty: 4, price: 500 }, { qty: 3, price: 1, unitType: 'fabric_roll' }] }, { code: 'SAVE' })
  assert.equal(result.offerAmount, 500)
  assert.throws(() => quote({ items: [{ qty: 3, price: 500 }, { qty: 1, price: 200, lineType: 'service' }] }, { code: 'SAVE' }), /not eligible/)
})
test('garment fabric charges qualify once in mixed offer; services and aggregate fabric do not double count', () => {
  offer({ kind: 'buy3get1', value: 0 })
  const result = quote({ totalBill: 4000, items: [{ qty: 2, price: 900 }],
    garments: [{ type: 'Kurta', serviceCharge: 800, fabricMeters: 5, fabricRevenue: 1000 }],
    fabricMeters: 5, fabricRevenue: 1000 }, { code: 'SAVE' })
  assert.equal(result.offerAmount, 500)
  assert.throws(() => quote({ items: [], garments: [{ serviceCharge: 5000, fabricMeters: 7.5, fabricRevenue: 1500 }] }, { code: 'SAVE' }), /not eligible/)
  const customBill = custom({ garments: [{ type: 'Kurta', serviceCharge: 800, fabricMeters: 10, fabricRevenue: 2000 }],
    fabricMeters: 10, fabricRevenue: 2000, discountSelection: { code: 'SAVE' } })
  assert.equal(customBill.subtotal, 2800)
  assert.equal(customBill.discountTotal, 500)
  assert.equal(customBill.totalBill, 2300)
})
test('mixed scanned roll checkout charges 2.5m as one product and deducts full metres atomically', () => {
  seed()
  const fabricId = '00000000-0000-4000-8000-000000000090'
  sql(`insert into fc_fabrics(id,store_id,data) values('${fabricId}','br','{"name":"Cotton","itemType":"fabric","stockMeters":10,"sellingPrice":50}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,location_type)
      values('DISC-ROLL','fabric_roll','${fabricId}','Cotton',10,'br');`)
  offer({ kind: 'buy3get1', value: 0 })
  const lines = [...pieces(3), { stockId: `fc_fab:${fabricId}`, unitType: 'fabric_roll', qty: 2.5, barcodes: ['DISC-ROLL'] }]
  const statement = `select sell_offline_discounted('${id}','br','Buyer','',${json(lines)},null,'UPI','Admin',null,'{"code":"SAVE"}','admin');`
  const bill = JSON.parse(sql(statement))
  assert.equal(bill.subtotal, 725)
  assert.equal(bill.discountTotal, 125)
  assert.equal(bill.totalBill, 600)
  assert.equal(value(`current_quantity from inventory_units where barcode='DISC-ROLL'`), 7.5)
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${fabricId}'`), 7.5)
  assert.deepEqual(JSON.parse(sql(statement)), bill)
  assert.equal(value(`current_quantity from inventory_units where barcode='DISC-ROLL'`), 7.5)
})
