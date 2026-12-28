import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from './tailor-db.mjs'

const text = value => `'${String(value).replaceAll("'", "''")}'`
const json = value => `${text(JSON.stringify(value))}::jsonb`
function fixture(accountId = `gid://shopify/Customer/${Date.now()}${Math.floor(Math.random() * 10000)}`) {
  const ref = `UK-TEST-${randomUUID()}`, id = randomUUID(), draft = `gid://shopify/DraftOrder/${Date.now()}`
  const bill = { id, source: 'customer-app', appOrderRef: ref, purchaseId: ref, storeId: 'br', billKind: 'tailoring',
    customerName: 'UK test customer', phone: '+919876543210', address: '', unifiedCheckout: true, checkoutRevision: 1,
    orderNumber: ref, orderDate: sql(`select to_char(now() at time zone 'Asia/Kolkata','YYYY-MM-DD')`),
    createdAt: new Date().toISOString(), paymentMode: '', items: [], fulfillment: [], discountTotal: 0,
    totalBill: 0, advancePaid: 0, balanceDue: 0, status: 'Quote requested',
    garments: [{ id: randomUUID(), type: 'Pant', quantity: 1, measurements: { Waist: '30' }, measurementUnit: 'in', measurementsConfirmed: false,
      instructions: '', designPhotos: [], measurementPhotos: [], tailoringStage: 'Taken', tailoringHistory: [], status: 'Pending' }] }
  const intake = { ref, amount: 0, market: 'GB', currency: 'GBP', storeId: 'br',
    customer: { name: 'UK test customer', phone: bill.phone, email: 'uk-test@example.invalid', accountId }, bills: [bill] }
  sql(`insert into customer_app_intakes(ref,kind,amount,intake,draft_id) values(${text(ref)},'quote',0,${json(intake)},${text(draft)})`)
  const publish = () => sql(`select publish_uk_customer_app_intake(${text(ref)},${text(draft)})`)
  return { ref, id, draft, accountId, publish }
}

test('UK publication separates unverified phones, reuses only the verified account, and saves self measurements', () => {
  const indian = randomUUID()
  sql(`insert into offline_customers(id,data) values(${text(indian)},'{"name":"Existing India customer","phone":"9876543210","measurements":{"Waist":"32"}}')`)
  const first = fixture()
  first.publish(); first.publish()
  const customerId = sql(`select data->>'customerId' from offline_orders where id=${text(first.id)}`)
  assert.notEqual(customerId, indian)
  const second = fixture(first.accountId)
  second.publish()
  assert.equal(sql(`select data->>'customerId' from offline_orders where id=${text(second.id)}`), customerId)
  const different = fixture()
  different.publish()
  assert.notEqual(sql(`select data->>'customerId' from offline_orders where id=${text(different.id)}`), customerId)
  assert.equal(sql(`select data->>'phone' from offline_customers where id=${text(customerId)}`), '')
  assert.equal(sql(`select data->'appMeasurementsByGarment'->'Pant'->'measurements'->>'Waist' from offline_customers where id=${text(customerId)}`), '30')
  assert.equal(sql(`select data->'measurements'->>'Waist' from offline_customers where id=${text(indian)}`), '32')
  assert.equal(sql(`select data->>'appMarket' from offline_orders where id=${text(first.id)}`), 'GB')
})

test('UK quote acceptance locks revisions, validates GBP pence, and records INR ledger amounts exactly once', () => {
  const f = fixture()
  f.publish()
  const quote = { fabric: 0, tailoring: 3600, deposit: 720, balance: 2880, dueNow: 720, dueNowPaise: 72000, sentAt: new Date().toISOString(),
    uk: { fabric: 0, tailoring: 29.81, deposit: 5.96, balance: 23.85, dueNow: 5.96, total: 29.81, currency: 'GBP',
      rate: { gbpPerInr: 0.0082806, date: new Date().toISOString().slice(0, 10) }, base: { fabric: 0, tailoring: 1200 } } }
  sql(`select send_uk_customer_app_quote(${text(f.ref)},${json(quote)})`)
  assert.throws(() => sql(`select lock_uk_customer_app_quote(${text(f.ref)},'gid://shopify/Customer/1')`), /not found/)
  sql(`select lock_uk_customer_app_quote(${text(f.ref)},${text(f.accountId)})`)
  assert.throws(() => sql(`select send_uk_customer_app_quote(${text(f.ref)},${json(quote)})`), /Checkout has started/)
  assert.throws(() => sql(`select cancel_uk_customer_app_quote(${text(f.ref)},'cancel','Customer',${text(f.accountId)})`), /Checkout has started/)
  const pay = amount => sql(`select pay_uk_customer_app_quote(${text(f.ref)},${text(f.draft)},'gid://shopify/Order/19','#UK19',${amount})`)
  assert.throws(() => pay(595), /GBP payment does not match/)
  pay(596); pay(596)
  const bill = JSON.parse(sql(`select data from offline_orders where id=${text(f.id)}`))
  assert.equal(bill.totalBill, 3600)
  assert.equal(bill.advancePaid, 720)
  assert.equal(bill.balanceDue, 2880)
  assert.equal(bill.appPaymentCurrency, 'GBP')
  assert.equal(bill.appPaymentPence, 596)
  assert.equal(bill.paymentMode, 'Shopify')
  assert.equal(bill.paymentReceipts.length, 1)
  assert.equal(bill.appLedgerCurrency, 'INR')
  assert.equal(bill.appPaymentRate.gbpPerInr, 0.0082806)
  assert.equal(bill.razorpayPaymentId, undefined)
  assert.equal(sql(`select amount from customer_app_intakes where ref=${text(f.ref)}`), '596')
})
