import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { reset, sql, value } from './tailor-db.mjs'

const exec = promisify(execFile)
const quote = input => `'${JSON.stringify(input).replaceAll("'", "''")}'::jsonb`
const text = input => input == null ? 'null' : `'${String(input).replaceAll("'", "''")}'`
const read = id => JSON.parse(sql(`select data from offline_orders where id=${text(id)};`))
const checkout = (body, role = 'owner') => JSON.parse(sql(`select unified_offline_checkout(${quote(body)},'Owner',${text(role)});`))
const edit = (body, role = 'owner') => JSON.parse(sql(`select edit_unified_offline_order(${quote(body)},'Owner',${text(role)});`))
const payment = (input, bill, paid) => ({
  action: 'payment', requestId: randomUUID(), orderId: input.orderId,
  expectedRevision: bill.checkoutRevision, advancePaid: paid, paymentMode: 'Cash',
})
const update = body => JSON.parse(sql(`select update_unified_offline_order_quality(${quote(body)},'Owner','owner');`))
const basket = (extra = {}) => ({
  requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc', customerId: '',
  customerName: 'Date customer', phone: '', paymentMode: 'Cash', advancePaid: 100,
  items: [{ id: randomUUID(), stockId: 'online_outfit:outfit', size: 'M', qty: 1, jobs: [] }],
  customerJobs: [], ...extra,
})
const correction = (input, bill, extra = {}) => ({
  action: 'edit', requestId: randomUUID(), orderId: input.orderId, expectedRevision: bill.checkoutRevision,
  reason: 'Correct business date', customerId: bill.customerId, customerName: bill.customerName, phone: bill.phone,
  items: bill.items.map(({ id, stockId, size, qty, price, barcodes }) => ({ id, stockId, size, qty, price, barcodes })),
  garments: bill.garments, physicallyReturnedLineIds: [], refundConfirmed: false, ...extra,
})
const setup = () => { reset(); sql(`update fabrics set "sellingPrice"=500 where id='outfit';`) }
const total = bill => bill.paymentReceipts.reduce((sum, event) => sum + event.amount, 0)
const assertHistory = (bill, expected) => {
  assert.equal(total(bill), expected)
  for (const receipt of bill.paymentReceipts) {
    assert.deepEqual(Object.keys(receipt).sort(), ['amount', 'receivedAt'])
    assert.ok(Number.isFinite(receipt.amount))
    if (receipt.receivedAt !== null) assert.ok(Number.isFinite(Date.parse(receipt.receivedAt)))
  }
}
const audit = requestId => JSON.parse(sql(`select to_jsonb(c) from offline_order_changes c where request_id=${text(requestId)};`))

test('installed-data backfill uses audit deltas, signed refunds and explicitly unresolved timings', () => {
  const known = read('business-history-known')
  assert.equal(known.orderDate, '2026-10-01')
  assert.deepEqual(known.paymentReceipts.map(event => event.amount), [100, 200, -50])
  assert.deepEqual(known.paymentReceipts.map(event => new Date(event.receivedAt).toISOString()),
    ['2026-09-30T18:35:00.000Z', '2026-10-05T11:00:00.000Z', '2026-10-06T11:00:00.000Z'])
  assertHistory(known, 250)
  const gap = read('business-history-gap')
  assert.equal(gap.orderDate, '2026-08-01')
  assert.deepEqual(gap.paymentReceipts.map(event => event.amount), [100, 50, 50])
  assert.deepEqual(gap.paymentReceipts.map(event => event.receivedAt === null), [true, false, true])
  assertHistory(gap, 200)
  const cancelled = read('business-history-cancel')
  assert.equal(cancelled.advancePaid, 700)
  assert.equal(cancelled.refundedAmount, 1000)
  assert.deepEqual(cancelled.paymentReceipts.map(event => event.amount), [1000, -300, -700])
  assertHistory(cancelled, 0)
  assert.deepEqual(read('business-history-unverified').paymentReceipts, [{ amount: 80, receivedAt: null }])
  const undated = read('business-history-undated-refund')
  assert.deepEqual(undated.paymentReceipts, [{ amount: 400, receivedAt: null }, { amount: -400, receivedAt: null }])
  assertHistory(undated, 0)
  assert.equal(read('business-history-boundary').orderDate, '2026-09-30')
  assert.equal(read('business-history-invalid-time').orderDate, '2026-10-01')
  assert.equal(read('business-history-unified').checkoutRevision, 1)
  assert.deepEqual(read('business-history-unified').paymentReceipts, [{ amount: 100, receivedAt: null }])
  assert.equal(sql(`select bool_and(o.data-array['orderDate','paymentReceipts']=b.data and o.created_at=b.created_at)
    from offline_orders o join business_date_test_before b using(id);`), 't')
  assert.equal(sql(`select bool_and(o.list_data-array['orderDate','paymentReceipts']=b.list_data)
    from offline_orders o join business_date_list_before b using(id);`), 't')
  assert.equal(sql(`select not exists(select * from offline_order_changes except select * from business_date_audit_before)
    and not exists(select * from business_date_audit_before except select * from offline_order_changes);`), 't')
  assert.equal(sql(`select not exists(select * from offline_customers except select * from business_date_customers_before)
    and not exists(select * from business_date_customers_before except select * from offline_customers);`), 't')
  assert.throws(() => sql(`update offline_orders set data=data where id='business-history-cancel';`), /Cancelled bills are read-only/)
  assert.throws(() => sql(`update offline_orders set data=data where id='business-history-unified';`), /unified checkout/)
  assert.equal(sql(`select position('business_date_backfill' in pg_get_functiondef('guard_offline_cancellation()'::regprocedure))=0;`), 't')
  assert.equal(value('(select count(*) from inventory_events)'), 0)
  // Original financial/audit payloads are not rewritten during the metadata backfill.
  assert.equal(audit('ba000000-0000-4000-8000-000000000003').after_data.advancePaid, 250)
})

test('new checkout date is editable business metadata; default and receipts use actual creation', () => {
  setup()
  const input = basket({ orderDate: '2026-02-28' })
  const bill = checkout(input, 'fc')
  assert.equal(bill.orderDate, input.orderDate)
  assertHistory(bill, 100)
  assert.notEqual(bill.paymentReceipts[0].receivedAt.slice(0, 10), input.orderDate)
  assert.equal(bill.createdAt, read(input.orderId).createdAt)
  assert.deepEqual(read(input.orderId), bill)
  assert.deepEqual(audit(input.requestId).after_data, bill)
  assert.deepEqual(audit(input.requestId).request.checkout, input)
  const events = value('(select count(*) from inventory_events)')
  assert.deepEqual(checkout(input, 'fc'), bill)
  assert.equal(value('(select count(*) from inventory_events)'), events)
  assert.throws(() => checkout({ ...input, orderDate: '2026-03-01' }, 'fc'), /Request ID belongs/)
  assert.throws(() => checkout({ ...input, orderDate: undefined }, 'fc'), /Request ID belongs/)
  const defaultInput = basket({ advancePaid: 0 })
  const defaultBill = checkout(defaultInput)
  const date = sql(`select to_char(${text(defaultBill.createdAt)}::timestamptz at time zone 'Asia/Kolkata','YYYY-MM-DD');`)
  assert.equal(defaultBill.orderDate, date)
  assert.deepEqual(defaultBill.paymentReceipts, [])
  assert.equal(defaultBill.orderDate, read(defaultInput.orderId).orderDate)
})

test('date-only correction preserves createdAt, stock allocations, amounts and receipts; idempotency matches original payload', () => {
  setup()
  const input = basket()
  const bill = checkout(input)
  const events = value('(select count(*) from inventory_events)')
  const stock = value(`(select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit')`)
  const request = correction(input, bill, { orderDate: '2024-02-29' })
  const corrected = edit(request)
  assert.equal(corrected.orderDate, '2024-02-29')
  for (const key of ['createdAt', 'advancePaid', 'paidAmount', 'totalBill', 'totalAmount', 'balanceDue', 'balanceAmount', 'paymentReceipts', 'items']) {
    assert.deepEqual(corrected[key], bill[key], key)
  }
  assert.equal(value('(select count(*) from inventory_events)'), events)
  assert.equal(value(`(select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit')`), stock)
  assert.deepEqual(edit(request), corrected)
  assert.throws(() => edit({ ...request, orderDate: '2024-03-01' }), /Request ID belongs/)
  assert.throws(() => edit({ ...request, requestId: randomUUID() }), /Order changed/)
  assert.deepEqual(audit(request.requestId).before_data, bill)
  assert.deepEqual(audit(request.requestId).after_data, corrected)
  assert.deepEqual(audit(request.requestId).request.unifiedEdit, request)
  assert.deepEqual(read(input.orderId), corrected)
  assert.equal(JSON.parse(sql(`select list_data from offline_orders where id=${text(input.orderId)};`)).orderDate, corrected.orderDate)
  const next = checkout(basket())
  assert.notEqual(next.orderDate, corrected.orderDate, 'per-order override must not leak')
})

test('real collections, partial correction refunds and cancellation keep signed net receipts without double subtraction', () => {
  setup()
  const input = basket({ orderDate: '2025-01-01' })
  let bill = checkout(input)
  const payRequest = payment(input, bill, 450)
  bill = update(payRequest)
  assert.deepEqual(bill.paymentReceipts.map(event => event.amount), [100, 350])
  assert.equal(bill.orderDate, input.orderDate)
  assertHistory(bill, 450)
  assert.deepEqual(update(payRequest), bill)
  assert.deepEqual(audit(payRequest.requestId).after_data, bill)
  const refundRequest = correction(input, bill, {
    items: bill.items.map(item => ({ ...item, price: 300 })), refundConfirmed: true, orderDate: '2024-12-31',
  })
  bill = edit(refundRequest)
  assert.equal(bill.advancePaid, 300)
  assert.equal(bill.refundedAmount, 150)
  assert.deepEqual(bill.paymentReceipts.map(event => event.amount), [100, 350, -150])
  assertHistory(bill, 300)
  assert.deepEqual(edit(refundRequest), bill)
  const cancelRequest = { requestId: randomUUID(), orderId: input.orderId, expectedRevision: bill.checkoutRevision,
    action: 'cancel', reason: 'Refund and cancel', stockReturned: false, refundConfirmed: true }
  const cancelled = update(cancelRequest)
  assert.equal(cancelled.advancePaid, 300)
  assert.equal(cancelled.refundedAmount, 450)
  assert.deepEqual(cancelled.paymentReceipts.map(event => event.amount), [100, 350, -150, -300])
  assertHistory(cancelled, 0)
  assert.equal(cancelled.orderDate, '2024-12-31')
  assert.deepEqual(update(cancelRequest), cancelled)
  assert.deepEqual(read(input.orderId), cancelled)
  assert.deepEqual(audit(cancelRequest.requestId).after_data, cancelled)
})

test('legacy saved dates and subsequent workflow collections use the same receipt contract', () => {
  setup()
  const id = randomUUID()
  const save = (requestId, action, updates, expected, role = 'owner') => JSON.parse(sql(
    `select save_offline_order(${text(requestId)}::uuid,${text(id)},${text(action)},${quote(updates)},${text(expected)},'Owner',${text(role)});`))
  let bill = save(randomUUID(), 'create', { customerName: 'Legacy customer', storeId: 'fc', orderType: 'tailoring',
    totalBill: 500, advancePaid: 100, orderDate: '2026-01-01' }, null)
  assert.equal(bill.orderDate, '2026-01-01')
  assertHistory(bill, 100)
  const requestId = randomUUID()
  const expected = bill.updatedAt
  const original = bill
  bill = save(requestId, 'edit', { orderDate: '2024-02-29' }, expected)
  assert.equal(bill.orderDate, '2024-02-29')
  assert.equal(bill.createdAt, original.createdAt)
  assert.deepEqual(bill.paymentReceipts, original.paymentReceipts)
  assert.deepEqual(save(requestId, 'edit', { orderDate: '2024-02-29' }, expected), bill)
  assert.throws(() => save(requestId, 'edit', { orderDate: '2024-03-01' }, expected), /Request ID belongs/)
  assert.throws(() => save(randomUUID(), 'edit', { orderDate: '2024-03-01' }, bill.updatedAt, 'fc'), /Only administrators/)
  assert.throws(() => save(randomUUID(), 'workflow', { orderDate: '2024-03-01' }, bill.updatedAt, 'fc'), /Only administrators/)
  bill = save(randomUUID(), 'workflow', { advancePaid: 150, paymentProofs: [{ amount: 50, proof: 'test-proof' }] }, bill.updatedAt, 'fc')
  assert.deepEqual(bill.paymentReceipts.map(event => event.amount), [100, 50])
  assertHistory(bill, 150)
  bill = save(randomUUID(), 'edit', { advancePaid: 120 }, bill.updatedAt)
  assert.deepEqual(bill.paymentReceipts.map(event => event.amount), [100, 50, -30])
  assertHistory(bill, 120)
  assert.deepEqual(read(id), bill)
  assert.equal(value('(select count(*) from inventory_events)'), 0)
})

test('invalid dates, forged receipt histories and creation changes fail closed without stock/payment drift', () => {
  setup()
  for (const date of ['2026-02-29', '2026-04-31', '0000-01-01', '2026-13-01', '2026-00-10', '2026-01-00',
    '2026-1-01', 'NaN', 'Infinity', '', null, 123, {}, '2026-01-01T00:00:00Z']) {
    assert.throws(() => checkout(basket({ orderDate: date })), /real YYYY-MM-DD/)
  }
  assert.equal(value('(select count(*) from offline_orders)'), 0)
  assert.equal(value('(select count(*) from inventory_events)'), 0)
  const input = basket()
  const bill = checkout(input)
  const events = value('(select count(*) from inventory_events)')
  for (const date of ['2026-02-29', null]) assert.throws(() => edit(correction(input, bill, { orderDate: date })), /real YYYY-MM-DD/)
  assert.throws(() => edit(correction(input, bill, { orderDate: '2026-01-01' }), 'staff'), /Only administrators/)
  assert.throws(() => checkout(basket({ paymentReceipts: [{ amount: 100, receivedAt: '2020-01-01T00:00:00Z' }] })), /server managed/)
  assert.throws(() => update({ ...payment(input, bill, 200), orderDate: '2026-01-01' }), /administrator correction/)
  assert.throws(() => sql(`update offline_orders set data=data || '{"paymentReceipts":[]}' where id=${text(input.orderId)};`), /unified checkout/)
  sql(`begin; select set_config('poshakh.unified_order',${text(input.orderId)},true);
    update offline_orders set created_at='2020-01-01T00:00:00Z',data=data || '{"createdAt":"2020-01-01T00:00:00Z","orderDate":"2020-01-01","paymentReceipts":[{"amount":999999,"receivedAt":"2020-01-01T00:00:00Z"}]}' where id=${text(input.orderId)}; commit;`)
  assert.deepEqual(read(input.orderId), bill)
  assert.equal(sql(`select created_at=${text(bill.createdAt)}::timestamptz from offline_orders where id=${text(input.orderId)};`), 't')
  assert.equal(value('(select count(*) from inventory_events)'), events)
  for (const signature of ['unified_offline_checkout_before_business_dates(jsonb,text,text)',
    'edit_unified_offline_order_before_business_dates(jsonb,text,text)',
    'save_offline_order_before_business_dates(uuid,text,text,jsonb,text,text,text)']) {
    assert.equal(sql(`select has_function_privilege('service_role',${text(signature)},'execute');`), 'f')
  }
  assert.equal(sql(`select has_function_privilege('authenticated','unified_offline_checkout(jsonb,text,text)','execute');`), 'f')
})

test('concurrent retry of checkout and date correction does not re-deduct stock or append receipts twice', async () => {
  setup()
  const input = basket({ orderDate: '2026-01-01' })
  const query = `select unified_offline_checkout(${quote(input)},'Owner','owner');`
  const args = [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', query]
  const [first, second] = await Promise.all([exec('psql', args), exec('psql', args)])
  assert.deepEqual(JSON.parse(first.stdout), JSON.parse(second.stdout))
  const bill = read(input.orderId)
  const events = value('(select count(*) from inventory_events)')
  const request = correction(input, bill, { orderDate: '2026-02-01' })
  args[args.length - 1] = `select edit_unified_offline_order(${quote(request)},'Owner','owner');`
  const [edited, retried] = await Promise.all([exec('psql', args), exec('psql', args)])
  assert.deepEqual(JSON.parse(edited.stdout), JSON.parse(retried.stdout))
  assert.equal(value('(select count(*) from inventory_events)'), events)
  assert.deepEqual(read(input.orderId).paymentReceipts, bill.paymentReceipts)
  assertHistory(read(input.orderId), 100)
})
