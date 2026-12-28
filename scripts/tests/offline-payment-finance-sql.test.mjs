import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { sql } from './tailor-db.mjs'

const q = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const report = (store = 'fc', start = '2000-01-01', end = '2099-12-31') => JSON.parse(sql(`select offline_payment_finance_report('${store}','${start}','${end}');`))
const action = (body, role = 'owner') => JSON.parse(sql(`select manage_offline_payment_finance(${q({ requestId: randomUUID(), storeId: 'fc', ...body })},'Owner','${role}');`))
const setup = () => sql(`truncate offline_receipt_modes,offline_bank_settlements,offline_finance_requests,offline_orders cascade;`)
const add = (id, mode, amount, storeId = 'fc') => sql(`insert into offline_orders(id,data) values('${id}',${q({
  storeId, customerName: 'Test', orderNumber: id, status: 'Taken', totalBill: 1000, advancePaid: amount, paymentMode: mode,
})});`)

test('new migration leaves historical receipt amounts, dates and unknown modes untouched', () => {
  const before = JSON.parse(sql(`select data from offline_orders where id='business-history-known';`))
  assert.deepEqual(before.paymentReceipts.map(r => r.amount), [100, 200, -50])
  assert.ok(before.paymentReceipts.every(r => !('paymentMode' in r)))
  const rows = report().receipts.filter(r => r.orderId === 'business-history-known')
  assert.ok(rows.every(r => r.paymentMode === 'Unclassified'))
  assert.equal(sql(`select bool_and(o.data-array['orderDate','paymentReceipts']=b.data and o.created_at=b.created_at)
    from offline_orders o join business_date_test_before b using(id);`), 't')
  assert.equal(sql(`select has_table_privilege('authenticated','offline_bank_settlements','insert');`), 'f')
  assert.equal(sql(`select has_function_privilege('authenticated','manage_offline_payment_finance(jsonb,text,text)','execute');`), 'f')
})

test('receipt modes snapshot each collection and cannot be rewritten through later bill mode changes', () => {
  setup(); add('mixed', 'Cash', 100)
  sql(`update offline_orders set data=data||'{"advancePaid":300,"paymentMode":"UPI"}' where id='mixed';`)
  const receipts = report().receipts.sort((a, b) => a.receiptIndex - b.receiptIndex)
  assert.deepEqual(receipts.map(r => [r.amount, r.paymentMode]), [[100, 'Cash'], [200, 'UPI']])
  sql(`update offline_orders set data=data||'{"paymentMode":"Card","paymentReceipts":[]}' where id='mixed';`)
  assert.deepEqual(report().receipts.sort((a, b) => a.receiptIndex - b.receiptIndex).map(r => r.paymentMode), ['Cash', 'UPI'])
  sql(`update offline_orders set data=data||'{"advancePaid":250}' where id='mixed';`)
  assert.equal(report().receipts.find(r => r.amount < 0).paymentMode, 'Unclassified')
  assert.equal(report().balances.find(b => b.paymentMode === 'UPI').outstanding, 200)
})

test('verified historical/refund classification is audited, idempotent and never changes bill/payment snapshots', () => {
  setup(); add('unknown', 'Other', 200)
  const before = sql(`select data from offline_orders where id='unknown';`)
  const r = report().receipts[0]
  const requestId = randomUUID()
  const body = { action: 'classify', requestId, orderId: r.orderId, receiptIndex: r.receiptIndex, amount: r.amount,
    receivedAt: r.receivedAt, paymentMode: 'UPI' }
  assert.throws(() => action({ ...body, amount: 100 }), /Receipt changed/)
  assert.throws(() => action({ ...body, storeId: 'br' }), /Receipt not found/)
  assert.deepEqual(action(body), action(body))
  assert.equal(sql(`select data from offline_orders where id='unknown';`), before)
  assert.equal(report().receipts[0].paymentMode, 'UPI')
  assert.throws(() => action({ ...body, requestId: randomUUID() }), /already has a verified mode/)
  assert.throws(() => action({ ...body, paymentMode: 'Card' }), /Request ID belongs/)
  assert.equal(sql('select count(*) from offline_receipt_modes;'), '1')
})

test('settlements include fees, respect store/mode balances, reject duplicate/overpay and void with retained history', () => {
  setup(); add('upi', 'UPI', 300); add('br-upi', 'UPI', 1000, 'br'); add('card', 'Card', 50)
  const requestId = randomUUID(), date = sql(`select to_char(clock_timestamp() at time zone 'Asia/Kolkata','YYYY-MM-DD');`)
  const body = { action: 'settle', requestId, paymentMode: 'UPI', grossAmount: 200, bankAmount: 195,
    settledDate: date, reference: 'BANK-1', notes: 'Payout verified' }
  assert.throws(() => action(body, 'staff'), /Administrator/)
  assert.throws(() => action({ ...body, bankAmount: 201 }), /valid gross/)
  assert.throws(() => action({ ...body, grossAmount: 200.001 }), /two decimals/)
  assert.throws(() => action({ ...body, grossAmount: 301 }), /exceeds/)
  assert.deepEqual(action(body), action(body))
  assert.equal(report().balances.find(b => b.paymentMode === 'UPI').outstanding, 100)
  assert.equal(report('br').balances.find(b => b.paymentMode === 'UPI').outstanding, 1000)
  assert.equal(report().settlements[0].fees, 5)
  assert.throws(() => action({ ...body, requestId: randomUUID(), grossAmount: 50, bankAmount: 50 }), /unique constraint/)
  assert.throws(() => action({ ...body, requestId: randomUUID(), reference: 'BANK-2', grossAmount: 101, bankAmount: 101 }), /exceeds/)
  const voidBody = { action: 'void', settlementId: requestId, reason: 'Wrong reference', requestId: randomUUID() }
  action(voidBody); action(voidBody)
  assert.equal(report().balances.find(b => b.paymentMode === 'UPI').outstanding, 300)
  assert.equal(report().settlements[0].voidReason, 'Wrong reference')
  assert.ok(report().settlements[0].voidedAt)
  assert.throws(() => action({ ...voidBody, requestId: randomUUID() }), /Active settlement not found/)
})

test('refunds reduce verified outstanding; negative over-settlement remains visible rather than hidden', () => {
  setup(); add('refund', 'UPI', 100)
  const date = sql(`select to_char(clock_timestamp() at time zone 'Asia/Kolkata','YYYY-MM-DD');`)
  action({ action: 'settle', paymentMode: 'UPI', grossAmount: 100, bankAmount: 100, settledDate: date, reference: 'BANK-R', notes: '' })
  sql(`update offline_orders set data=data||'{"advancePaid":60}' where id='refund';`)
  const r = report().receipts.find(r => r.amount < 0)
  action({ action: 'classify', orderId: r.orderId, receiptIndex: r.receiptIndex, amount: r.amount, receivedAt: r.receivedAt, paymentMode: 'UPI' })
  assert.equal(report().balances.find(b => b.paymentMode === 'UPI').outstanding, -40)
  assert.throws(() => action({ action: 'settle', paymentMode: 'UPI', grossAmount: 1, bankAmount: 1, settledDate: date, reference: 'BANK-N', notes: '' }), /exceeds/)
})

test('collection-date filtering uses India time and unsettled totals do not change with selected report dates', () => {
  setup(); add('date', 'UPI', 120)
  const current = report()
  const old = report('fc', '2000-01-01', '2000-01-01')
  assert.deepEqual(old.receipts, [])
  assert.deepEqual(old.balances, current.balances)
  assert.throws(() => report('fc', '2026-11-10', '2026-11-01'), /valid store and date/)
})

test('real unified checkout and later payments retain separate receipt modes, audit snapshots and slim cache', () => {
  setup()
  const orderId = randomUUID()
  const body = { requestId: randomUUID(), orderId, storeId: 'fc', customerId: '', customerName: 'Split receipt',
    phone: '', paymentMode: 'Cash', advancePaid: 100, items: [], customerJobs: [{
      id: randomUUID(), type: 'Kurta', quantity: 1, dueDate: '2026-12-10', serviceCharge: 300, addonCharges: 0,
      addons: [], instructions: '', designPhotos: [], measurementPhotos: [], measurements: {}, measurementUnit: 'in',
      measurementsConfirmed: false,
    }] }
  const bill = JSON.parse(sql(`select unified_offline_checkout(${q(body)},'Owner','owner');`))
  assert.equal(bill.paymentReceipts[0].paymentMode, 'Cash')
  const request = { requestId: randomUUID(), orderId, expectedRevision: bill.checkoutRevision, action: 'payment',
    advancePaid: 300, paymentMode: 'Card' }
  const paid = JSON.parse(sql(`select update_unified_offline_order_quality(${q(request)},'Owner','owner');`))
  assert.deepEqual(paid.paymentReceipts.map(r => [r.amount, r.paymentMode]), [[100, 'Cash'], [200, 'Card']])
  assert.equal(sql(`select data->'paymentReceipts'=list_data->'paymentReceipts' from offline_orders where id='${orderId}';`), 't')
  assert.equal(sql(`select after_data->'paymentReceipts'=(select data->'paymentReceipts' from offline_orders where id='${orderId}')
    from offline_order_changes where request_id='${request.requestId}';`), 't')
  assert.deepEqual(JSON.parse(sql(`select update_unified_offline_order_quality(${q(request)},'Owner','owner');`)), paid)
  assert.equal(report().receipts.length, 2)
})

test('checkout split is atomic, replayable, and reported under each payment method', () => {
  setup()
  const orderId = randomUUID()
  const body = { requestId: randomUUID(), orderId, storeId: 'fc', customerId: '', customerName: 'Split',
    phone: '', paymentMode: 'Mixed', advancePaid: 10000, items: [], customerJobs: [{
      id: randomUUID(), type: 'Kurta', quantity: 1, dueDate: '2026-12-10', serviceCharge: 10000, addonCharges: 0,
      addons: [], instructions: '', designPhotos: [], measurementPhotos: [], measurements: {}, measurementUnit: 'in',
      measurementsConfirmed: false,
    }], paymentParts: [{ paymentMode: 'Cash', amount: 5000 }, { paymentMode: 'UPI', amount: 3000 }, { paymentMode: 'Card', amount: 2000 }] }
  const call = request => JSON.parse(sql(`select unified_offline_checkout(${q(request)},'Owner','owner');`))
  assert.throws(() => call({ ...body, paymentParts: body.paymentParts.slice(0, 2) }), /must equal/)
  assert.throws(() => call({ ...body, paymentParts: [body.paymentParts[0], body.paymentParts[0]] }), /Invalid split/)
  assert.throws(() => call({ ...body, paymentParts: undefined }), /amounts are required/)
  assert.equal(sql(`select count(*) from offline_orders where id='${orderId}'`), '0')
  const bill = call(body)
  assert.deepEqual(bill.paymentReceipts.map(r => [r.paymentMode, r.amount]), [['Cash', 5000], ['UPI', 3000], ['Card', 2000]])
  assert.deepEqual(call(body), bill)
  assert.equal(sql(`select data->'paymentReceipts'=list_data->'paymentReceipts' from offline_orders where id='${orderId}'`), 't')
  assert.deepEqual(report().receipts.map(r => [r.paymentMode, r.amount]).sort(), [['Card', 2000], ['Cash', 5000], ['UPI', 3000]])
  assert.throws(() => call({ ...body, paymentParts: [body.paymentParts[0], { paymentMode: 'UPI', amount: 5000 }] }), /Request ID belongs/)
})

test('a tailoring bill can split an advance and retain receipt history after another payment', () => {
  setup()
  const orderId = randomUUID(), customerId = randomUUID()
  sql(`insert into offline_customers(id,data) values('${customerId}',${q({ name: 'Split advance', createdFromStore: 'br', storeTags: ['br'] })})`)
  const body = { requestId: randomUUID(), orderId, storeId: 'br', customerId, customerName: 'Split advance',
    phone: '', paymentMode: 'Mixed', advancePaid: 5000, billKind: 'tailoring', purchaseId: orderId, items: [],
    customerJobs: [{ id: randomUUID(), type: 'Kurta', quantity: 1, dueDate: '2026-12-10', serviceCharge: 10000,
      addonCharges: 0, addons: [], instructions: '', designPhotos: [], measurementPhotos: [], measurements: {},
      measurementUnit: 'in', measurementsConfirmed: false }],
    paymentParts: [{ paymentMode: 'Cash', amount: 3000 }, { paymentMode: 'UPI', amount: 2000 }] }
  const call = request => JSON.parse(sql(`select unified_offline_checkout(${q(request)},'Owner','owner');`))
  const bill = call(body)
  assert.equal(Number(bill.balanceDue), 5000)
  assert.deepEqual(call(body), bill)
  const paid = JSON.parse(sql(`select update_unified_offline_order_quality(${q({
    requestId: randomUUID(), orderId, expectedRevision: bill.checkoutRevision, action: 'payment', advancePaid: 6000, paymentMode: 'Card',
  })},'Owner','owner');`))
  assert.deepEqual(paid.paymentReceipts.map(r => [r.paymentMode, r.amount]), [['Cash', 3000], ['UPI', 2000], ['Card', 1000]])
})

test('saved orders accept atomic split payments during correction and later collection', () => {
  setup()
  const orderId = randomUUID()
  const body = { requestId: randomUUID(), orderId, storeId: 'fc', customerId: '', customerName: 'Saved split',
    phone: '', paymentMode: 'Cash', advancePaid: 100, items: [], customerJobs: [{
      id: randomUUID(), type: 'Kurta', quantity: 1, dueDate: '2026-12-10', serviceCharge: 1000, addonCharges: 0,
      addons: [], instructions: '', designPhotos: [], measurementPhotos: [], measurements: {}, measurementUnit: 'in', measurementsConfirmed: false,
    }] }
  const bill = JSON.parse(sql(`select unified_offline_checkout(${q(body)},'Owner','owner');`))
  const edit = { action: 'edit', requestId: randomUUID(), orderId, expectedRevision: bill.checkoutRevision, customerId: '',
    customerName: 'Updated', phone: '', reason: 'Correct name and receive payment', items: [], garments: bill.garments,
    physicallyReturnedLineIds: [], refundConfirmed: false, preserveDiscount: true, paymentNow: 300, paymentMode: 'Mixed',
    paymentParts: [{ paymentMode: 'Cash', amount: 100 }, { paymentMode: 'UPI', amount: 200 }] }
  const correct = request => JSON.parse(sql(`select edit_unified_offline_order(${q(request)},'Owner','owner');`))
  assert.throws(() => sql(`select edit_unified_offline_order(${q(edit)},'Staff','staff');`), /administrators/)
  assert.throws(() => correct({ ...edit, paymentNow: 1000, paymentParts: [{ paymentMode: 'Cash', amount: 500 }, { paymentMode: 'UPI', amount: 500 }] }), /Payment must/)
  assert.throws(() => correct({ ...edit, paymentParts: [{ paymentMode: 'Cash', amount: 100 }, { paymentMode: 'UPI', amount: 100 }] }), /must equal/)
  assert.equal(JSON.parse(sql(`select data from offline_orders where id='${orderId}'`)).customerName, 'Saved split')
  const corrected = correct(edit)
  assert.equal(corrected.advancePaid, 400)
  assert.equal(corrected.balanceDue, 600)
  assert.deepEqual(corrected.paymentReceipts.map(r => [r.paymentMode, r.amount]), [['Cash', 100], ['Cash', 100], ['UPI', 200]])
  assert.deepEqual(correct(edit), corrected)
  assert.throws(() => correct({ ...edit, paymentParts: [{ paymentMode: 'Cash', amount: 200 }, { paymentMode: 'UPI', amount: 100 }] }), /Request ID belongs/)
  const later = { action: 'payment', requestId: randomUUID(), orderId, expectedRevision: corrected.checkoutRevision,
    advancePaid: 700, paymentMode: 'Mixed', paymentParts: [{ paymentMode: 'Card', amount: 100 }, { paymentMode: 'UPI', amount: 200 }] }
  const pay = request => JSON.parse(sql(`select update_unified_offline_order_quality(${q(request)},'Owner','owner');`))
  assert.throws(() => pay({ ...later, paymentParts: [later.paymentParts[0], later.paymentParts[0]] }), /Invalid split/)
  assert.throws(() => pay({ ...later, advancePaid: 650 }), /must equal/)
  const updated = pay(later)
  assert.equal(updated.balanceDue, 300)
  assert.deepEqual(updated.paymentReceipts.map(r => [r.paymentMode, r.amount]), [['Cash', 100], ['Cash', 100], ['UPI', 200], ['Card', 100], ['UPI', 200]])
  assert.deepEqual(pay(later), updated)
  assert.throws(() => pay({ ...later, paymentParts: [{ paymentMode: 'Card', amount: 200 }, { paymentMode: 'UPI', amount: 100 }] }), /Request ID belongs/)
  assert.throws(() => pay({ ...later, requestId: randomUUID() }), /must equal|Order changed/)
  assert.deepEqual(report().receipts.map(r => [r.paymentMode, r.amount]).sort(), [['Card', 100], ['Cash', 100], ['Cash', 100], ['UPI', 200], ['UPI', 200]])
  assert.equal(sql(`select data->'paymentReceipts'=list_data->'paymentReceipts' from offline_orders where id='${orderId}'`), 't')
})

test('adding a pending garment and collecting a split retain progressed tailoring history', () => {
  setup()
  const orderId = randomUUID()
  const job = { id: randomUUID(), type: 'Kurta', quantity: 1, dueDate: '2026-12-10', serviceCharge: 1000, addonCharges: 0,
    addons: [], instructions: '', designPhotos: [], measurementPhotos: [], measurements: { Chest: '38' }, measurementUnit: 'in', measurementsConfirmed: true }
  const bill = JSON.parse(sql(`select unified_offline_checkout(${q({ requestId: randomUUID(), orderId, storeId: 'fc',
    customerId: '', customerName: 'Progressed', phone: '', paymentMode: 'Cash', advancePaid: 0, items: [], customerJobs: [job] })},'Owner','owner');`))
  const assigned = JSON.parse(sql(`select manage_offline_tailoring_job(${q({ action: 'assign', requestId: randomUUID(),
    orderId, jobId: job.id, expectedRevision: bill.checkoutRevision, tailorName: 'Tailor A' })},'Owner','owner');`))
  const extra = { ...job, id: randomUUID(), serviceCharge: 500, measurementsConfirmed: false }
  const edit = { action: 'edit', requestId: randomUUID(), orderId, expectedRevision: assigned.checkoutRevision, customerId: '',
    customerName: 'Progressed', phone: '', reason: 'Add garment and collect', items: [], garments: [...assigned.garments, extra],
    physicallyReturnedLineIds: [], refundConfirmed: false, preserveDiscount: true, paymentNow: 300, paymentMode: 'Mixed',
    paymentParts: [{ paymentMode: 'Cash', amount: 100 }, { paymentMode: 'UPI', amount: 200 }] }
  const saved = JSON.parse(sql(`select edit_unified_offline_order(${q(edit)},'Owner','owner');`))
  assert.equal(saved.status, 'In Progress')
  assert.equal(saved.garments[0].tailoringStage, 'Assigned')
  assert.deepEqual(saved.garments[0].tailoringHistory, assigned.garments[0].tailoringHistory)
  assert.equal(saved.garments[1].status, 'Pending')
  assert.equal(saved.advancePaid, 300)
  assert.equal(saved.balanceDue, 1200)
  assert.deepEqual(saved.paymentReceipts.map(r => [r.paymentMode, r.amount]), [['Cash', 100], ['UPI', 200]])
})

test('incorrect payment entries are reversed once with audit history and accurate mode totals', () => {
  setup()
  const orderId = randomUUID()
  const body = { requestId: randomUUID(), orderId, storeId: 'fc', customerId: '', customerName: 'Correction',
    phone: '', paymentMode: 'Mixed', advancePaid: 2000, items: [], customerJobs: [{
      id: randomUUID(), type: 'Kurta', quantity: 1, dueDate: '2026-12-10', serviceCharge: 6900, addonCharges: 0,
      addons: [], instructions: '', designPhotos: [], measurementPhotos: [], measurements: {}, measurementUnit: 'in', measurementsConfirmed: false,
    }], paymentParts: [{ paymentMode: 'Cash', amount: 1000 }, { paymentMode: 'Card', amount: 1000 }] }
  const bill = JSON.parse(sql(`select unified_offline_checkout(${q(body)},'Owner','owner');`))
  const correction = { action: 'correct_payment', requestId: randomUUID(), orderId, expectedRevision: bill.checkoutRevision,
    receiptIndex: 0, reason: 'Wrong amounts entered', mistakeConfirmed: true }
  const correct = request => JSON.parse(sql(`select correct_unified_payment_entry(${q(request)},'Owner','owner');`))
  assert.throws(() => sql(`select correct_unified_payment_entry(${q(correction)},'Staff','staff');`), /administrators/)
  assert.throws(() => correct({ ...correction, mistakeConfirmed: false }), /confirm/)
  assert.throws(() => correct({ ...correction, receiptIndex: 99 }), /Choose a recorded payment/)
  const first = correct(correction)
  assert.equal(first.advancePaid, 1000)
  assert.equal(first.balanceDue, 5900)
  assert.equal(first.paymentReceipts.length, 3)
  assert.deepEqual(first.paymentReceipts.slice(0, 2), bill.paymentReceipts)
  assert.equal(first.paymentReceipts[2].amount, -1000)
  assert.equal(first.paymentReceipts[2].paymentMode, 'Cash')
  assert.equal(first.paymentReceipts[2].correctionOf, 0)
  assert.equal(first.paymentReceipts[2].reason, 'Wrong amounts entered')
  assert.deepEqual(correct(correction), first)
  assert.throws(() => correct({ ...correction, requestId: randomUUID(), expectedRevision: first.checkoutRevision }), /already corrected/)
  assert.throws(() => correct({ ...correction, receiptIndex: 1 }), /Request ID belongs/)
  assert.throws(() => correct({ ...correction, requestId: randomUUID(), receiptIndex: 1 }), /Order changed/)
  const second = correct({ ...correction, requestId: randomUUID(), receiptIndex: 1, expectedRevision: first.checkoutRevision })
  assert.equal(second.advancePaid, 0)
  assert.equal(second.balanceDue, 6900)
  assert.equal(second.paymentReceipts[3].paymentMode, 'Card')
  assert.equal(second.paymentReceipts[3].correctionOf, 1)
  assert.deepEqual(report().receipts.map(r => [r.paymentMode, r.amount]).sort(), [['Card', -1000], ['Card', 1000], ['Cash', -1000], ['Cash', 1000]])
  assert.equal(sql(`select count(*) from offline_order_changes where order_id='${orderId}' and action='unified_payment_correction'`), '2')
  assert.equal(sql(`select data->'paymentReceipts'=list_data->'paymentReceipts' from offline_orders where id='${orderId}'`), 't')
})

test('payment correction refuses unverified methods and previously unlinked refunds', () => {
  setup()
  const orderId = randomUUID()
  const body = { requestId: randomUUID(), orderId, storeId: 'fc', customerId: '', customerName: 'Review',
    phone: '', paymentMode: 'Other', advancePaid: 200, items: [], customerJobs: [{
      id: randomUUID(), type: 'Kurta', quantity: 1, dueDate: '2026-12-10', serviceCharge: 1000, addonCharges: 0,
      addons: [], instructions: '', designPhotos: [], measurementPhotos: [], measurements: {}, measurementUnit: 'in', measurementsConfirmed: false,
    }] }
  const bill = JSON.parse(sql(`select unified_offline_checkout(${q(body)},'Owner','owner');`))
  const request = { action: 'correct_payment', requestId: randomUUID(), orderId, expectedRevision: bill.checkoutRevision,
    receiptIndex: 0, reason: 'Wrong amount', mistakeConfirmed: true }
  const correct = value => JSON.parse(sql(`select correct_unified_payment_entry(${q(value)},'Owner','owner');`))
  assert.throws(() => correct(request), /Verify the payment method/)
  const receipt = report().receipts.find(r => r.orderId === orderId)
  action({ action: 'classify', orderId, receiptIndex: 0, amount: 200, receivedAt: receipt.receivedAt, paymentMode: 'UPI' })
  const saved = correct(request)
  assert.equal(saved.paymentReceipts.at(-1).paymentMode, 'UPI')
  assert.equal(saved.advancePaid, 0)
  const secondId = randomUUID()
  const second = JSON.parse(sql(`select unified_offline_checkout(${q({ ...body, requestId: randomUUID(), orderId: secondId, paymentMode: 'Cash' })},'Owner','owner');`))
  const edit = { action: 'edit', requestId: randomUUID(), orderId: secondId, expectedRevision: second.checkoutRevision, customerId: '',
    customerName: 'Review', phone: '', reason: 'Reduce price', items: [], garments: [{ ...second.garments[0], serviceCharge: 150 }],
    physicallyReturnedLineIds: [], refundConfirmed: true, preserveDiscount: true }
  const refunded = JSON.parse(sql(`select edit_unified_offline_order(${q(edit)},'Owner','owner');`))
  assert.throws(() => correct({ ...request, requestId: randomUUID(), orderId: secondId, expectedRevision: refunded.checkoutRevision }), /refunds or unlinked reversals/)
})

test('concurrent settlement writers cannot consume the same outstanding balance twice', async () => {
  setup(); add('concurrent', 'UPI', 100)
  const date = sql(`select to_char(clock_timestamp() at time zone 'Asia/Kolkata','YYYY-MM-DD');`)
  const exec = promisify(execFile)
  const requests = [1, 2].map(n => ({ requestId: randomUUID(), action: 'settle', storeId: 'fc', paymentMode: 'UPI',
    grossAmount: 80, bankAmount: 80, settledDate: date, reference: `CONCURRENT-${n}`, notes: '' }))
  const results = await Promise.allSettled(requests.map(body => exec('psql', [process.env.TEST_DATABASE_URL, '-X', '-A', '-t',
    '-v', 'ON_ERROR_STOP=1', '-c', `select manage_offline_payment_finance(${q(body)},'Owner','owner');`])))
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1)
  assert.equal(results.filter(r => r.status === 'rejected').length, 1)
  assert.equal(report().balances.find(b => b.paymentMode === 'UPI').outstanding, 20)
  assert.equal(report().settlements.length, 1)
})
