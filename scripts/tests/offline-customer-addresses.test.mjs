import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { reset, sql, value } from './tailor-db.mjs'

const text = input => `'${String(input).replaceAll("'", "''")}'`
const json = input => `${text(JSON.stringify(input))}::jsonb`
const read = id => JSON.parse(sql(`select data from offline_orders where id=${text(id)}`))
const customer = id => JSON.parse(sql(`select data from offline_customers where id=${text(id)}`))
const audit = id => JSON.parse(sql(`select to_jsonb(c) from offline_order_changes c where request_id=${text(id)}`))
const withId = (bill, id) => Object.hasOwn(bill, 'id') ? bill : Object.defineProperty(bill, 'id', { value: id, enumerable: false })
const checkout = (body, role = 'owner') => withId(JSON.parse(sql(`select unified_offline_checkout(${json(body)},'Owner',${text(role)})`)), body.orderId)
const edit = (body, role = 'owner') => withId(JSON.parse(sql(`select edit_unified_offline_order(${json(body)},'Owner',${text(role)})`)), body.orderId)
const setup = () => { reset(); sql(`update fabrics set "sellingPrice"=500 where id='outfit'`) }
const basket = extra => ({
  requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc', customerId: '',
  customerName: 'Address customer', phone: '', paymentMode: 'Cash', advancePaid: 100,
  items: [{ id: randomUUID(), stockId: 'online_outfit:outfit', size: 'M', qty: 1, jobs: [] }],
  customerJobs: [], ...extra,
})
const correction = (bill, extra) => ({
  action: 'edit', requestId: randomUUID(), orderId: bill.id, expectedRevision: bill.checkoutRevision,
  reason: 'Correct customer address', customerId: bill.customerId, customerName: bill.customerName, phone: bill.phone,
  items: bill.items.map(({ id, stockId, size, qty, price, barcodes }) => ({ id, stockId, size, qty, price, barcodes })),
  garments: bill.garments, physicallyReturnedLineIds: [], refundConfirmed: false, ...extra,
})
const stock = () => sql(`select jsonb_build_object('fabrics',(select jsonb_agg(to_jsonb(f) order by id) from fabrics f),
  'units',(select jsonb_agg(to_jsonb(u) order by id) from inventory_units u),
  'events',(select jsonb_agg(to_jsonb(e) order by id) from inventory_events e))`)
const assertSnapshots = (bill, request) => {
  assert.deepEqual(read(bill.id), bill)
  assert.deepEqual(audit(request.requestId).after_data, bill)
  const cached = JSON.parse(sql(`select list_data from offline_orders where id=${text(bill.id)}`))
  assert.equal(cached.address, bill.address)
  assert.deepEqual(audit(request.requestId).request[request.action === 'edit' ? 'unifiedEdit' : 'checkout'], request)
}
const addCustomer = data => {
  const id = randomUUID()
  sql(`insert into offline_customers(id,data) values(${text(id)},${json(data)})`)
  return id
}

test('create persists exact multiline address to customer, bill, cache and audit; retry returns original without stock writes', () => {
  setup()
  const address = "Flat 4, O'Brien Road\nपुणे – 411001"
  const input = basket({ address, orderDate: '2024-02-29' })
  const bill = checkout(input, 'fc')
  assert.equal(bill.address, address)
  assert.equal(bill.orderDate, input.orderDate)
  assert.equal(customer(bill.customerId).address, address)
  assertSnapshots(bill, input)
  const beforeStock = stock()
  assert.deepEqual(checkout(input, 'fc'), bill)
  assert.equal(stock(), beforeStock)
  for (const address of ['Different address', '', undefined]) {
    assert.throws(() => checkout({ ...input, address }, 'fc'), /Request ID belongs/)
  }
  assert.equal(stock(), beforeStock)
  assert.equal(value('(select count(*) from offline_order_changes)'), 1)
})

test('address-only owner correction persists after name/phone changes and keeps payments, allocations and stock unchanged', () => {
  setup()
  const input = basket({ address: 'Old address' })
  const bill = checkout(input)
  const beforeStock = stock()
  const request = correction(bill, { address: 'New address', customerName: 'Renamed', phone: '9876543210', orderDate: '2026-10-10' })
  const saved = edit(request)
  assert.equal(saved.address, request.address)
  assert.equal(saved.customerName, request.customerName)
  assert.equal(customer(saved.customerId).address, request.address)
  assert.equal(customer(saved.customerId).name, request.customerName)
  assert.equal(customer(saved.customerId).phone, request.phone)
  assert.equal(saved.orderDate, request.orderDate)
  assert.equal(saved.checkoutRevision, bill.checkoutRevision + 1)
  for (const key of ['createdAt', 'items', 'garments', 'paymentReceipts', 'advancePaid', 'totalBill', 'balanceDue']) {
    assert.deepEqual(saved[key], bill[key], key)
  }
  assert.equal(saved.lastCorrection.refundAmount, 0)
  assert.equal(stock(), beforeStock)
  assertSnapshots(saved, request)
  assert.deepEqual(audit(request.requestId).before_data, bill)
  assert.deepEqual(edit(request), saved)
  for (const address of ['Other', '', undefined]) assert.throws(() => edit({ ...request, address }), /Request ID belongs/)
  assert.equal(stock(), beforeStock)
})

test('omitted address preserves existing snapshots; explicit empty clears customer and order including new checkout', () => {
  setup()
  const id = addCustomer({ name: 'Existing', phone: '', address: 'Saved address', unrelated: 'kept' })
  const input = basket({ customerId: id })
  const bill = checkout(input)
  assert.equal(bill.address, 'Saved address')
  const request = correction(bill, {})
  const preserved = edit(request)
  assert.equal(preserved.address, bill.address)
  assert.equal(customer(id).address, bill.address)
  assertSnapshots(preserved, request)
  const clear = correction(preserved, { address: '' })
  const cleared = edit(clear)
  assert.equal(cleared.address, '')
  assert.equal(customer(id).address, '')
  assert.equal(customer(id).unrelated, 'kept')
  assertSnapshots(cleared, clear)
  const omitted = edit(correction(cleared, {}))
  assert.equal(omitted.address, '')
  const next = basket({ customerId: id, address: '' })
  assert.equal(checkout(next).address, '')
})

test('changing selected customer without address loads only that customer address, including new and phone-matched customers', () => {
  setup()
  const bill = checkout(basket({ address: 'Previous person' }))
  const selectedId = addCustomer({ name: 'Selected', phone: '222', address: 'Selected address' })
  const selected = edit(correction(bill, { customerId: selectedId, customerName: 'Selected', phone: '222' }))
  assert.equal(selected.address, 'Selected address')
  assert.equal(customer(bill.customerId).address, 'Previous person')
  const newPerson = edit(correction(selected, { customerId: '', customerName: 'Brand new', phone: '' }))
  assert.notEqual(newPerson.customerId, selectedId)
  assert.equal(Object.hasOwn(newPerson, 'address'), false)
  assert.equal(Object.hasOwn(customer(newPerson.customerId), 'address'), false)
  const matched = edit(correction(newPerson, { customerId: '', customerName: 'Matched by phone', phone: '222' }))
  assert.equal(matched.customerId, selectedId)
  assert.equal(matched.address, 'Selected address')
  const noAddressId = addCustomer({ name: 'No address', phone: '' })
  const without = edit(correction(matched, { customerId: noAddressId, customerName: 'No address', phone: '' }))
  assert.equal(Object.hasOwn(without, 'address'), false)
  const changed = edit(correction(without, { customerId: selectedId, address: 'Explicit replacement' }))
  assert.equal(changed.address, 'Explicit replacement')
  assert.equal(customer(selectedId).address, 'Explicit replacement')
})

test('SQL rejects non-string or overlong addresses atomically and accepts 1000 Unicode characters', () => {
  setup()
  const bill = checkout(basket({ address: 'Original' }))
  const beforeStock = stock()
  const beforeCustomer = customer(bill.customerId)
  for (const address of [null, 12, true, {}, [], 'a'.repeat(1001), '😀'.repeat(1001)]) {
    assert.throws(() => checkout(basket({ address })), /Address must be a string of at most 1000 characters/)
    assert.throws(() => edit(correction(bill, { address })), /Address must be a string of at most 1000 characters/)
  }
  assert.deepEqual(read(bill.id), bill)
  assert.deepEqual(customer(bill.customerId), beforeCustomer)
  assert.equal(stock(), beforeStock)
  assert.equal(value('(select count(*) from offline_order_changes)'), 1)
  const address = '😀'.repeat(1000)
  const request = correction(bill, { address })
  const saved = edit(request)
  assert.equal(saved.address, address)
  assert.equal(customer(bill.customerId).address, address)
  assertSnapshots(saved, request)
})

test('stale revisions and unauthorized correction never change address, customer, stock or audit', () => {
  setup()
  const bill = checkout(basket({ address: 'Original' }))
  const beforeStock = stock()
  const beforeCustomer = customer(bill.customerId)
  assert.throws(() => edit(correction(bill, { address: 'Rejected', expectedRevision: 0 })), /Order changed/)
  assert.throws(() => edit(correction(bill, { address: 'Rejected' }), 'fc'), /Only administrators/)
  assert.throws(() => checkout(basket({ address: 'Rejected' }), 'viewer'), /Offline checkout access/)
  assert.deepEqual(read(bill.id), bill)
  assert.deepEqual(customer(bill.customerId), beforeCustomer)
  assert.equal(stock(), beforeStock)
  assert.equal(value('(select count(*) from offline_order_changes)'), 1)
})

test('backcompat retries preserve original omitted payload; same customer retains bill snapshot independently of newer shared address', () => {
  setup()
  const id = addCustomer({ name: 'Existing', phone: '', address: 'Original shared address' })
  const input = basket({ customerId: id })
  const bill = checkout(input)
  sql(`update offline_customers set data=data || '{"address":"Newer shared address"}' where id=${text(id)}`)
  const request = correction(bill, {})
  const saved = edit(request)
  assert.equal(saved.address, bill.address)
  assert.equal(customer(id).address, 'Newer shared address')
  assert.deepEqual(checkout(input), bill)
  assert.deepEqual(edit(request), saved)
  assert.throws(() => checkout({ ...input, address: 'Original shared address' }), /Request ID belongs/)
  assert.throws(() => edit({ ...request, address: 'Original shared address' }), /Request ID belongs/)
  assert.equal(customer(id).address, 'Newer shared address')
  assertSnapshots(saved, request)
})

test('concurrent create and address correction retries return identical audited snapshots with one stock deduction and no refund', async () => {
  setup()
  const exec = promisify(execFile)
  const call = async (fn, body) => {
    const { stdout } = await exec('psql', [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1',
      '-c', `select ${fn}(${json(body)},'Owner','owner')`])
    return withId(JSON.parse(stdout.trim()), body.orderId)
  }
  const input = basket({ address: 'Concurrent creation' })
  const [first, retry] = await Promise.all([call('unified_offline_checkout', input), call('unified_offline_checkout', input)])
  assert.deepEqual(first, retry)
  assert.equal(value(`(select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit')`), 4)
  const beforeStock = stock()
  const request = correction(first, { address: 'Concurrent correction' })
  const [saved, savedRetry] = await Promise.all([call('edit_unified_offline_order', request), call('edit_unified_offline_order', request)])
  assert.deepEqual(saved, savedRetry)
  assert.equal(stock(), beforeStock)
  assert.equal(saved.lastCorrection.refundAmount, 0)
  assert.equal(value('(select count(*) from offline_order_changes)'), 2)
  assert.equal(customer(saved.customerId).address, request.address)
  assertSnapshots(saved, request)
})
