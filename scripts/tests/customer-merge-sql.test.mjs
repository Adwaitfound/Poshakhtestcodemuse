import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { reset, sql } from './tailor-db.mjs'

const text = value => `'${String(value).replaceAll("'", "''")}'`
const json = value => `${text(JSON.stringify(value))}::jsonb`
const rpc = (name, body, role = 'owner') => JSON.parse(sql(`select ${name}(${json(body)},'Owner',${text(role)})`))
const makeCustomer = name => {
  const customerId = randomUUID()
  rpc('manage_offline_customer', { action: 'create', customerId, name, phone: '', storeId: 'br', requestId: randomUUID() })
  return customerId
}
const makeBill = customerId => {
  const orderId = randomUUID()
  const saved = rpc('unified_offline_checkout', { action: 'checkout', requestId: randomUUID(), orderId, storeId: 'br',
    customerId, customerName: 'Customer', phone: '', paymentMode: 'Cash', advancePaid: 0,
    billKind: 'tailoring', items: [], customerJobs: [{ id: randomUUID(), type: 'Blouse', quantity: 1,
      serviceCharge: 100, addonCharges: 0, addons: [], instructions: '', dueDate: '2026-12-01',
      designPhotos: [], measurementPhotos: [], measurements: { chest: '36' }, measurementUnit: 'in', measurementsConfirmed: true }] })
  return { ...saved, id: orderId }
}
const request = (targetId, sourceId) => ({ action: 'merge', requestId: randomUUID(), targetId, sourceId,
  targetRevision: 1, sourceRevision: 1, confirmed: true,
  targetUpdatedAt: JSON.parse(sql(`select data from offline_customers where id=${text(targetId)}`)).updatedAt ?? null,
  sourceUpdatedAt: JSON.parse(sql(`select data from offline_customers where id=${text(sourceId)}`)).updatedAt ?? null })

test('merge moves bills atomically, retains measurements and audit, and is replay safe', () => {
  reset()
  const targetId = makeCustomer('Adwait'), sourceId = makeCustomer('ADWAIT')
  const bill = makeBill(sourceId)
  const before = JSON.parse(sql(`select data from offline_orders where id=${text(bill.id)}`))
  const body = request(targetId, sourceId)
  const result = rpc('merge_offline_customers', body)
  assert.equal(result.ordersMoved, 1)
  assert.deepEqual(rpc('merge_offline_customers', body), result)
  assert.equal(sql(`select count(*) from offline_customers where id=${text(sourceId)}`), '0')
  const after = JSON.parse(sql(`select data from offline_orders where id=${text(bill.id)}`))
  assert.equal(after.customerId, targetId)
  assert.equal(after.checkoutRevision, before.checkoutRevision + 1)
  for (const key of ['totalBill', 'advancePaid', 'paymentReceipts', 'garments', 'orderDate', 'status']) assert.deepEqual(after[key], before[key])
  const customer = JSON.parse(sql(`select data from offline_customers where id=${text(targetId)}`))
  assert.equal(customer.name, 'Adwait')
  assert.equal(customer.measurementProfilesByGarment.Blouse.measurements.chest, '36')
  const audit = JSON.parse(sql(`select before_data from offline_customer_audit where request_id=${text(body.requestId)}`))
  assert.equal(audit.source.name, 'ADWAIT')
  assert.deepEqual(audit.orderIds, [bill.id])
})

test('unauthorized, stale, unconfirmed and in-progress draft merges change nothing', () => {
  reset()
  const targetId = makeCustomer('Keep'), sourceId = makeCustomer('Duplicate')
  const body = request(targetId, sourceId)
  assert.throws(() => rpc('merge_offline_customers', body, 'staff'), /Only owners and administrators/)
  assert.throws(() => rpc('merge_offline_customers', { ...body, targetRevision: 0 }), /changed/)
  assert.throws(() => rpc('merge_offline_customers', { ...body, confirmed: false }), /confirmation/)
  sql(`insert into offline_checkout_drafts(id,owner_key,store_id,bill_kind,data)
    values(${text(randomUUID())},'staff','br','tailoring',${json({ customerId: sourceId })})`)
  assert.throws(() => rpc('merge_offline_customers', body), /unfinished saved checkout/)
  assert.equal(sql(`select count(*) from offline_customers where id in (${text(targetId)},${text(sourceId)})`), '2')
  assert.equal(sql(`select count(*) from offline_customer_audit where action='merge'`), '0')
})

test('conflicting measurement profiles are retained in history and stale timestamps reject the merge', () => {
  reset()
  const targetId = makeCustomer('Keep'), sourceId = makeCustomer('Duplicate')
  const measure = (customerId, chest) => rpc('manage_offline_customer', { action: 'measurement', requestId: randomUUID(),
    customerId, garmentType: 'Blouse', measurements: { chest }, measurementUnit: 'in', measurementPhotos: [],
    confirmed: true, expectedRevision: 1 })
  measure(targetId, '36'); measure(sourceId, '40')
  const body = { ...request(targetId, sourceId), targetRevision: 2, sourceRevision: 2 }
  assert.throws(() => rpc('merge_offline_customers', { ...body, sourceUpdatedAt: 'stale' }), /changed/)
  rpc('merge_offline_customers', body)
  const customer = JSON.parse(sql(`select data from offline_customers where id=${text(targetId)}`))
  assert.equal(customer.measurementProfilesByGarment.Blouse.measurements.chest, '36')
  assert.ok(customer.measurementHistory.some(entry => entry.measurements?.chest === '40'))
  assert.equal(sql(`select has_function_privilege('authenticated','public.merge_offline_customers(jsonb,text,text)','execute')`), 'f')
})
