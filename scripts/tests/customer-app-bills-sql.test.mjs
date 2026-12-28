import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from './tailor-db.mjs'

const text = value => value == null ? 'null' : `'${String(value).replaceAll("'", "''")}'`
const json = value => `${text(JSON.stringify(value))}::jsonb`
function fixture(kind = 'payment', phone = `9${String(Date.now()).slice(-9)}`) {
  const ref = `APP-TEST-${randomUUID()}`
  const product = randomUUID(), tailoring = randomUUID()
  const date = sql(`select to_char(now() at time zone 'Asia/Kolkata','YYYY-MM-DD')`)
  const common = { source: 'customer-app', appOrderRef: ref, purchaseId: ref, storeId: 'fc',
    customerName: 'App test customer', phone, address: '', unifiedCheckout: true, checkoutRevision: 1,
    createdAt: new Date().toISOString(), orderDate: date, paymentMode: 'Razorpay', fulfillment: [], discountTotal: 0 }
  const bills = [
    { ...common, id: product, billKind: 'product', orderNumber: `${ref}-P`, items: [{ id: 'fabric', qty: 1, price: kind === 'payment' ? 100 : 0, itemName: 'Test fabric', status: 'Pending' }], garments: [],
      totalBill: kind === 'payment' ? 100 : 0, advancePaid: kind === 'payment' ? 100 : 0, balanceDue: 0, status: kind === 'payment' ? 'Paid' : 'Quote requested' },
    { ...common, id: tailoring, billKind: 'tailoring', relatedProductOrderId: product, orderNumber: `${ref}-T`, items: [],
      garments: [{ id: randomUUID(), type: 'Kurta', quantity: 1, measurements: { Chest: '38' }, measurementUnit: 'in', measurementsConfirmed: false,
        instructions: 'Reference design', designPhotos: ['data:image/jpeg;base64,AAAA'], measurementPhotos: [], tailoringStage: 'Taken', tailoringHistory: [], status: 'Pending' }],
      totalBill: kind === 'payment' ? 1000 : 0, advancePaid: kind === 'payment' ? 200 : 0, balanceDue: kind === 'payment' ? 800 : 0,
      quoteEstimate: 1000, status: kind === 'payment' ? 'Taken' : 'Quote requested' },
  ]
  const intake = { ref, amount: kind === 'payment' ? 30000 : 0, customer: { name: 'App test customer', phone }, storeId: 'fc', bills }
  const draft = `gid://shopify/DraftOrder/${Date.now()}`
  const payment = kind === 'payment' ? `pay_${randomUUID()}` : null
  sql(`insert into customer_app_intakes(ref,kind,amount,intake,draft_id) values(${text(ref)},${text(kind)},${intake.amount},${json(intake)},${text(draft)})`)
  const publish = (overrides = {}) => {
    const args = { draft, payment, amount: intake.amount, ...overrides }
    return JSON.parse(sql(`select publish_customer_app_intake(${text(ref)},${text(args.draft)},${text(kind === 'payment' ? 'gid://shopify/Order/123' : null)},
      ${text(kind === 'payment' ? '#123' : null)},${text(args.payment)},${args.amount})`))
  }
  return { ref, intake, product, tailoring, publish }
}

test('paid app intake publishes linked split bills atomically and webhook/browser retries never duplicate receipts', () => {
  const f = fixture()
  assert.equal(sql(`select count(*) from offline_orders where data->>'appOrderRef'=${text(f.ref)}`), '0')
  assert.throws(() => f.publish({ amount: 29999 }), /Verified payment/)
  assert.throws(() => f.publish({ draft: 'gid://shopify/DraftOrder/wrong' }), /draft does not match/)
  assert.equal(sql(`select count(*) from offline_orders where data->>'appOrderRef'=${text(f.ref)}`), '0')
  assert.deepEqual(f.publish(), [f.product, f.tailoring])
  assert.deepEqual(f.publish(), [f.product, f.tailoring])
  const rows = JSON.parse(sql(`select json_agg(data order by data->>'billKind') from offline_orders where data->>'appOrderRef'=${text(f.ref)}`))
  assert.deepEqual(rows.map(row => row.billKind), ['product', 'tailoring'])
  assert.equal(rows[1].relatedProductOrderId, f.product)
  assert.equal(rows[0].customerId, rows[1].customerId)
  assert.equal(rows.reduce((sum, row) => sum + row.advancePaid, 0), 300)
  assert.equal(rows[1].balanceDue, 800)
  assert.ok(rows.every(row => row.paymentReceipts.length === 1 && row.source === 'customer-app' && row.shopifyOrderName === '#123'))
  assert.equal(rows[1].garments[0].measurementsConfirmed, false)
  assert.equal(rows[1].garments[0].designPhotos.length, 1)
  assert.throws(() => f.publish({ payment: 'pay_different' }), /different payment/)
  assert.throws(() => sql(`begin; select set_config('poshakh.unified_order',${text(f.tailoring)},true);
    update offline_orders set data=jsonb_set(data,'{advancePaid}','300') where id=${text(f.tailoring)}; commit;`), /Customer App finances/)
  assert.equal(sql(`select data->>'advancePaid' from offline_orders where id=${text(f.tailoring)}`), '200')
})

test('an existing verified-phone customer is reused without replacing staff-confirmed measurements', () => {
  const id = randomUUID(), phone = '9876543210'
  sql(`insert into offline_customers(id,data) values(${text(id)},${json({ name: 'Existing customer', phone: '+91 98765 43210', measurements: { Chest: '40' } })})`)
  const f = fixture('payment', phone)
  f.publish()
  const customer = JSON.parse(sql(`select data from offline_customers where id=${text(id)}`))
  assert.equal(customer.name, 'Existing customer')
  assert.equal(customer.measurements.Chest, '40')
  assert.equal(sql(`select data->>'customerId' from offline_orders where id=${text(f.tailoring)}`), id)
})

test('quote requests retain references without recording sales, receipts or stock movements', () => {
  const before = sql('select count(*) from inventory_events')
  const f = fixture('quote')
  f.publish()
  const rows = JSON.parse(sql(`select json_agg(data) from offline_orders where data->>'appOrderRef'=${text(f.ref)}`))
  assert.ok(rows.every(row => row.appIntakeKind === 'quote' && row.totalBill === 0 && row.advancePaid === 0 && row.paymentReceipts.length === 0))
  assert.equal(sql('select count(*) from inventory_events'), before)
})

test('a malformed second bill rolls back the first bill, new customer and import marker', () => {
  const f = fixture()
  sql(`update customer_app_intakes set intake=jsonb_set(intake,'{bills,1,advancePaid}','1001') where ref=${text(f.ref)}`)
  assert.throws(() => f.publish(), /Invalid app bill amounts/)
  assert.equal(sql(`select count(*) from offline_orders where data->>'appOrderRef'=${text(f.ref)}`), '0')
  assert.equal(sql(`select published_at is null from customer_app_intakes where ref=${text(f.ref)}`), 't')
})

test('customer app intake and publishing are unavailable to anonymous and ordinary authenticated clients', () => {
  for (const role of ['anon', 'authenticated']) {
    assert.equal(sql(`select has_table_privilege('${role}','customer_app_intakes','select')`), 'f')
    assert.equal(sql(`select has_table_privilege('${role}','customer_app_intakes','insert')`), 'f')
    assert.equal(sql(`select has_function_privilege('${role}','publish_customer_app_intake(text,text,text,text,text,bigint)','execute')`), 'f')
  }
})
