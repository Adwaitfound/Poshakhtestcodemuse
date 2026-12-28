import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { sql } from './tailor-db.mjs'
const q = data => `'${JSON.stringify(data).replaceAll("'", "''")}'::jsonb`
const rpc = (name, data) => JSON.parse(sql(`select ${name}(${q(data)},'Owner','owner')`))
const job = () => ({ id: randomUUID(), type: 'Kurta with Trousers', quantity: 1, serviceCharge: 400, addonCharges: 50,
  addons: [], instructions: '', dueDate: '2026-11-20', designPhotos: [], measurementPhotos: [], measurements: { chest: '36' }, measurementUnit: 'in', measurementsConfirmed: true })
const fixtures = () => {
  const customerId = `legacy-${randomUUID()}`, sourceId = randomUUID(), first = randomUUID(), second = randomUUID()
  sql(`begin; select set_config('poshakh.unified_order','${sourceId}',true);
    insert into offline_customers(id,data) values('${customerId}',${q({ name: 'Legacy customer', createdFromStore: 'fc' })});
    insert into offline_orders(id,data) values('${sourceId}',${q({ customerId, storeId: 'fc', status: 'Sold', totalBill: 1000, orderNumber: 'SOURCE',
      unifiedCheckout: true, billKind: 'product', items: [{ id: first, itemName: 'Kurta fabric', qty: 3, price: 100, imageUrl: '/kurta.jpg' },
        { id: second, itemName: 'Trouser fabric', qty: 2, price: 100, imageUrl: '/trouser.jpg' }], garments: [] })}); commit;`)
  return { customerId, sourceId, first, second }
}
test('a legacy customer can receive a tailoring bill at the other store', () => {
  const { customerId } = fixtures()
  const bill = rpc('unified_offline_checkout', { requestId: randomUUID(), orderId: randomUUID(),
    customerId, customerName: 'Legacy customer', phone: '', storeId: 'br', billKind: 'tailoring',
    purchaseId: randomUUID(), items: [], customerJobs: [job()], advancePaid: 0, paymentMode: 'Cash' })
  assert.equal(bill.customerId, customerId)
  assert.equal(bill.storeId, 'br')
  const customer = JSON.parse(sql(`select data from offline_customers where id='${customerId}'`))
  assert.ok(customer.storeTags.includes('br'))
})
test('editable book survives checkout, updates, correction and audit while lists and stage locks remain safe', () => {
  const f = fixtures()
  const book = { version: 1, background: 'lined', strokes: [{ color: '#123456', width: 4, points: [[10, 20], [30, 40]] }],
    images: [{ src: '/kurta.jpg', label: 'fabric', x: 10, y: 10, width: 300, height: 300 }] }
  const garment = { ...job(), measurementBook: book }
  const request = { requestId: randomUUID(), orderId: randomUUID(), customerId: f.customerId, customerName: 'Legacy customer', phone: '',
    storeId: 'fc', billKind: 'tailoring', items: [], customerJobs: [garment], advancePaid: 0, paymentMode: 'Cash' }
  const before = sql('select coalesce(sum(current_quantity),0) from inventory_units')
  const bill = rpc('unified_offline_checkout', request)
  assert.deepEqual(bill.garments[0].measurementBook, book)
  assert.deepEqual(rpc('unified_offline_checkout', request), bill)
  assert.equal(sql('select coalesce(sum(current_quantity),0) from inventory_units'), before)
  assert.equal(JSON.parse(sql(`select list_data from offline_orders where id='${request.orderId}'`)).garments[0].measurementBook, undefined)
  const changedBook = { ...book, background: 'blank' }
  const updateBody = { action: 'fulfillment', requestId: randomUUID(), orderId: request.orderId, expectedRevision: bill.checkoutRevision,
    jobUpdates: [{ id: garment.id, measurements: garment.measurements, measurementUnit: 'in', measurementsConfirmed: true, measurementBook: changedBook }] }
  const updated = rpc('update_unified_offline_order', updateBody)
  assert.deepEqual(updated.garments[0].measurementBook, changedBook)
  assert.deepEqual(rpc('update_unified_offline_order', updateBody), updated)
  const audit = JSON.parse(sql(`select after_data from offline_order_changes where request_id='${updateBody.requestId}'`))
  assert.deepEqual(audit.garments[0].measurementBook, changedBook)
  const corrected = rpc('edit_unified_offline_order', { action: 'edit', requestId: randomUUID(), orderId: request.orderId, expectedRevision: updated.checkoutRevision,
    reason: 'Correct instructions', customerName: 'Legacy customer', phone: '', customerId: f.customerId,
    items: [], garments: [{ ...updated.garments[0], instructions: 'Corrected' }], physicallyReturnedLineIds: [], refundConfirmed: false, preserveDiscount: true })
  assert.deepEqual(corrected.garments[0].measurementBook, changedBook)
  const assigned = rpc('manage_offline_tailoring_job', { action: 'assign', requestId: randomUUID(), orderId: request.orderId, jobId: garment.id,
    expectedRevision: corrected.checkoutRevision, tailorName: 'Tailor' })
  const progressed = rpc('manage_offline_tailoring_job', { action: 'send', requestId: randomUUID(), orderId: request.orderId, jobId: garment.id,
    expectedRevision: assigned.checkoutRevision })
  assert.throws(() => rpc('update_unified_offline_order', { ...updateBody, requestId: randomUUID(), expectedRevision: progressed.checkoutRevision }), /read-only|stage|work starts/i)
  assert.deepEqual(JSON.parse(sql(`select data from offline_orders where id='${request.orderId}'`)).garments[0].measurementBook, changedBook)
  const historyCorrection = rpc('edit_unified_offline_order', { action: 'edit', requestId: randomUUID(), orderId: request.orderId, expectedRevision: progressed.checkoutRevision,
    reason: 'Correct instructions', customerName: 'Legacy customer', phone: '', customerId: f.customerId,
    items: [], garments: progressed.garments, physicallyReturnedLineIds: [], refundConfirmed: false, preserveDiscount: true })
  assert.deepEqual(historyCorrection.garments[0].measurementBook, changedBook)
  assert.deepEqual(historyCorrection.garments[0].tailoringHistory, progressed.garments[0].tailoringHistory)
  assert.equal(sql(`select has_function_privilege('authenticated','validate_measurement_book(jsonb)','execute')`), 'f')
})
test('invalid measurement book is rejected by checkout validation', () => {
  const invalid = { ...job(), measurementBook: { version: 1, background: 'blank', strokes: [{ color: '#123456', width: 4, points: [[1001, 0]] }], images: [] } }
  assert.throws(() => sql(`select unified_checkout_job(${q(invalid)},null)`), /Invalid book point/)
  invalid.measurementBook.strokes = []
  invalid.measurementBook.images = [{ src: 'javascript:alert(1)', label: 'bad', x: 0, y: 0, width: 100, height: 100 }]
  assert.throws(() => sql(`select unified_checkout_job(${q(invalid)},null)`), /Invalid book image/)
})
test('legacy text customer identity supports multiple labelled fabrics without selling or deducting again', () => {
  const f = fixtures(), garment = job()
  garment.materials = [{ sourceOrderId: f.sourceId, sourceLineId: f.first, usage: 'Kurta', quantity: '3 m' },
    { sourceOrderId: f.sourceId, sourceLineId: f.second, usage: 'Trouser', quantity: '2 m' }]
  const request = { requestId: randomUUID(), orderId: randomUUID(), customerId: f.customerId, customerName: 'Legacy customer', phone: '',
    storeId: 'fc', billKind: 'tailoring', items: [], customerJobs: [garment], advancePaid: 0, paymentMode: 'Cash' }
  const stockBefore = sql(`select coalesce(sum(current_quantity),0) from inventory_units`)
  const sourceBefore = sql(`select data from offline_orders where id='${f.sourceId}'`)
  const bill = rpc('unified_offline_checkout', request)
  assert.equal(bill.customerId, f.customerId)
  assert.equal(bill.garments[0].materials.length, 2)
  assert.equal(bill.garments[0].materials[1].sourceItemName, 'Trouser fabric')
  assert.equal(bill.garments[0].materials[0].sourceImageUrl, '/kurta.jpg')
  assert.equal(bill.totalBill, 450)
  assert.equal(sql(`select coalesce(sum(current_quantity),0) from inventory_units`), stockBefore)
  assert.equal(sql(`select data from offline_orders where id='${f.sourceId}'`), sourceBefore)
  assert.deepEqual(rpc('unified_offline_checkout', request), bill)
  const cached = JSON.parse(sql(`select list_data from offline_orders where id='${request.orderId}'`))
  assert.equal(cached.garments[0].materials[1].usage, 'Trouser')
  const audited = JSON.parse(sql(`select after_data from offline_order_changes where request_id='${request.requestId}'`))
  assert.deepEqual(audited.garments[0].materials, bill.garments[0].materials)
  const updated = rpc('edit_unified_offline_order', { action: 'edit', requestId: randomUUID(), orderId: request.orderId, expectedRevision: bill.checkoutRevision,
    reason: 'Change fabric allocation', customerName: 'Legacy customer', phone: '', customerId: f.customerId,
    items: [], garments: [{ ...bill.garments[0], materials: [] }], physicallyReturnedLineIds: [], refundConfirmed: false, preserveDiscount: true })
  assert.deepEqual(updated.garments[0].materials, [])
  assert.ok(!updated.garments[0].sourceOrderId)
})
test('material validation rejects other customers, stores, duplicate lines, deleted lines and blank usage', () => {
  const f = fixtures(), garment = job()
  const material = { sourceOrderId: f.sourceId, sourceLineId: f.first, usage: 'Trim / add-on' }
  const body = { requestId: randomUUID(), orderId: randomUUID(), customerId: f.customerId, customerName: 'Customer', storeId: 'fc', billKind: 'tailoring',
    items: [], customerJobs: [{ ...garment, materials: [material] }], advancePaid: 0, paymentMode: 'Cash' }
  assert.throws(() => rpc('unified_offline_checkout', { ...body, storeId: 'br' }), /this customer at this store/)
  assert.throws(() => rpc('unified_offline_checkout', { ...body, customerId: 'another-customer' }), /this customer at this store/)
  for (const materials of [[material, material], [{ ...material, sourceLineId: randomUUID() }], [{ ...material, usage: '' }]]) {
    assert.throws(() => rpc('unified_offline_checkout', { ...body, customerJobs: [{ ...garment, materials }] }), /already selected|no longer exists|usage label/)
  }
})
test('historical linked product bills get stable material line references without rewriting the receipt', () => {
  const f = fixtures(), sourceId = randomUUID()
  const historical = { customerId: f.customerId, storeId: 'fc', orderType: 'readymade', orderNumber: 'OLD-1', status: 'Sold', totalBill: 300,
    items: [{ itemName: 'Historical fabric', qty: 3, price: 100 }], garments: [] }
  sql(`insert into offline_orders(id,data) values('${sourceId}',${q(historical)});`)
  const before = sql(`select data from offline_orders where id='${sourceId}'`)
  const bill = rpc('unified_offline_checkout', { requestId: randomUUID(), orderId: randomUUID(), customerId: f.customerId, customerName: 'Legacy customer', phone: '',
    storeId: 'fc', billKind: 'tailoring', items: [], customerJobs: [{ ...job(), materials: [{ sourceOrderId: sourceId, sourceLineId: 'legacy-item-1', usage: 'Kurta' }] }], advancePaid: 0, paymentMode: 'Cash' })
  assert.equal(bill.garments[0].materials[0].sourceItemName, 'Historical fabric')
  assert.equal(sql(`select data from offline_orders where id='${sourceId}'`), before)
})
test('unfinished order edits persist across database reads without changing the saved bill, audit, payments or stock', () => {
  const f = fixtures()
  const before = {
    order: sql(`select data from offline_orders where id='${f.sourceId}'`),
    orders: sql('select count(*) from offline_orders'),
    changes: sql('select count(*) from offline_order_changes'),
    stock: sql('select coalesce(sum(current_quantity),0) from inventory_units'),
    events: sql('select count(*) from inventory_events'),
  }
  const data = { orderId: f.sourceId, lines: [], customerJobs: [{ ...job(), type: '', dueDate: '', measurements: { 'Sleeve Round': '31.5' }, designPhotos: ['/work.jpg'] }],
    notes: 'Confirm the neckline later', step: 2,
    editing: { orderId: f.sourceId, expectedRevision: 7, reason: '', preserveDiscount: true } }
  const request = { id: randomUUID(), requestId: randomUUID(), expectedRevision: 0, storeId: 'fc', billKind: 'product', data }
  const owner = `account-${randomUUID()}`
  const save = body => JSON.parse(sql(`select save_offline_checkout_draft(${q(body)},'${owner}')`))
  const result = save(request)
  assert.deepEqual(save(request), result)
  assert.deepEqual(JSON.parse(sql(`select data from offline_checkout_drafts where id='${result.id}' and owner_key='${owner}'`)), data)
  assert.equal(sql(`select count(*) from offline_checkout_drafts where data->'editing'->>'orderId'='${f.sourceId}' and owner_key='${owner}'`), '1')
  const updated = { ...data, notes: 'Added sleeve instructions' }
  assert.equal(save({ ...request, requestId: randomUUID(), expectedRevision: 1, data: updated }).revision, 2)
  assert.deepEqual(JSON.parse(sql(`select data from offline_checkout_drafts where id='${result.id}'`)), updated)
  assert.deepEqual({
    order: sql(`select data from offline_orders where id='${f.sourceId}'`),
    orders: sql('select count(*) from offline_orders'),
    changes: sql('select count(*) from offline_order_changes'),
    stock: sql('select coalesce(sum(current_quantity),0) from inventory_units'),
    events: sql('select count(*) from inventory_events'),
  }, before)
})

test('account drafts persist incomplete work, enforce ownership/revision/idempotency, and finish atomically without double billing', () => {
  const f = fixtures()
  for (const table of ['offline_checkout_drafts', 'offline_checkout_draft_requests']) assert.equal(sql(`select has_table_privilege('authenticated','${table}','select')`), 'f')
  assert.equal(sql(`select has_function_privilege('authenticated','save_offline_checkout_draft(jsonb,text)','execute')`), 'f')
  const book = { version: 1, background: 'blank', strokes: [{ color: '#000000', width: 4, points: [[10, 10]] }], images: [] }
  const data = { customerName: 'Legacy customer', customerId: f.customerId, customerJobs: [{ ...job(), dueDate: '', measurements: {}, measurementBook: book }], lines: [], step: 2, orderId: randomUUID() }
  const request = { id: randomUUID(), requestId: randomUUID(), expectedRevision: 0, storeId: 'fc', billKind: 'tailoring', data }
  const save = (body, owner = 'account') => JSON.parse(sql(`select save_offline_checkout_draft(${q(body)},'${owner}')`))
  const countBefore = sql(`select count(*) from offline_orders`)
  const result = save(request)
  assert.equal(result.revision, 1)
  assert.deepEqual(JSON.parse(sql(`select data from offline_checkout_drafts where id='${result.id}'`)).customerJobs[0].measurementBook, book)
  assert.equal(sql(`select count(*) from offline_orders`), countBefore)
  assert.deepEqual(save(request), result)
  assert.throws(() => save({ ...request, requestId: randomUUID() }, 'other-account'), /not accessible/)
  assert.throws(() => save({ ...request, requestId: randomUUID() }), /Draft changed/)
  const checkout = { requestId: randomUUID(), orderId: data.orderId, customerName: 'Legacy customer', phone: '', customerId: f.customerId,
    storeId: 'fc', billKind: 'tailoring', customerJobs: [job()], items: [], paymentMode: 'Cash', advancePaid: 0,
    draftId: result.id, draftRevision: result.revision, draftOwner: 'account' }
  assert.throws(() => rpc('unified_offline_checkout', { ...checkout, draftOwner: 'other-account' }), /not accessible/)
  const bill = rpc('unified_offline_checkout', checkout)
  assert.equal(sql(`select completed_order_id from offline_checkout_drafts where id='${result.id}'`), data.orderId)
  assert.deepEqual(rpc('unified_offline_checkout', checkout), bill)
  assert.throws(() => rpc('unified_offline_checkout', { ...checkout, orderId: randomUUID(), requestId: randomUUID() }), /already billed/)
  assert.throws(() => save({ ...request, expectedRevision: 1, requestId: randomUUID() }), /already a saved bill/)
})
