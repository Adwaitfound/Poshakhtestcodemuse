import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { reset, sql } from './tailor-db.mjs'

const text = input => `'${String(input).replaceAll("'", "''")}'`
const json = input => `${text(JSON.stringify(input))}::jsonb`
const rpc = (name, body, role = 'owner') => JSON.parse(sql(`select ${name}(${json(body)},'Owner',${text(role)})`))
const makeCustomer = (name, phone = '') => {
  const id = randomUUID()
  const body = { action: 'create', requestId: randomUUID(), customerId: id, storeId: 'fc', name, phone }
  const result = rpc('manage_offline_customer', body)
  assert.equal(result.customer.name, name)
  return id
}
const job = () => ({
  id: randomUUID(), type: 'Blouse', quantity: 1, serviceCharge: 0, addonCharges: 0, addons: [],
  instructions: '', dueDate: '2026-11-20', designPhotos: [], measurementPhotos: [],
  measurements: { chest: '36' }, measurementUnit: 'in', measurementsConfirmed: true,
})
const tailoringBill = (customerId, customerJob) => ({
  action: 'checkout', requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc',
  customerId, customerName: 'Customer', phone: '', paymentMode: 'Cash', advancePaid: 0,
  billKind: 'tailoring', purchaseId: 'purchase-001', items: [], customerJobs: [customerJob],
})
const stageAction = (bill, garment, action, extra = {}) => ({
  requestId: randomUUID(), orderId: bill.id, jobId: garment.id, action,
  expectedRevision: bill.checkoutRevision, ...extra,
})
const updateStage = (bill, garment, action, extra = {}) => ({
  ...rpc('manage_offline_tailoring_job', stageAction(bill, garment, action, extra)),
  id: bill.id,
})

test('stable customer profiles and confirmed measurement history are persisted and audited', () => {
  reset()
  const id = makeCustomer('Exact Identity', '+91 9123456789')
  const duplicate = { action: 'create', requestId: randomUUID(), customerId: randomUUID(), storeId: 'fc', name: 'Same phone', phone: '9123456789' }
  assert.throws(() => rpc('manage_offline_customer', duplicate), /duplicate_phone/)
  const measure = {
    action: 'measurement', requestId: randomUUID(), customerId: id, garmentType: 'Blouse',
    measurements: { chest: '36', length: '14' }, measurementUnit: 'in', measurementPhotos: [],
    confirmed: true, expectedRevision: 1,
  }
  const saved = rpc('manage_offline_customer', measure)
  assert.equal(saved.customer.name, 'Exact Identity')
  assert.equal(saved.customer.latestMeasurementProfile.garmentType, 'Blouse')
  assert.equal(saved.customer.measurementProfilesByGarment.Blouse.measurementUnit, 'in')
  assert.equal(saved.customer.measurementHistory.length, 1)
  assert.equal(Number(sql('select count(*) from offline_customer_audit')), 2)
})

test('a saved customer can receive tailoring bills at either store without creating another profile', () => {
  reset()
  for (const [origin, destination] of [['fc', 'br'], ['br', 'fc']]) {
    const customerId = randomUUID()
    rpc('manage_offline_customer', { action: 'create', requestId: randomUUID(), customerId, storeId: origin, name: `${origin} customer` })
    const request = { ...tailoringBill(customerId, job()), storeId: destination, customerName: `${origin} customer`, purchaseId: randomUUID() }
    const saved = rpc('unified_offline_checkout', request, 'fc')
    assert.equal(saved.customerId, customerId)
    assert.equal(saved.storeId, destination)
    const customer = JSON.parse(sql(`select data from offline_customers where id=${text(customerId)}`))
    assert.equal(customer.createdFromStore, origin)
    assert.ok(customer.storeTags.includes(destination))
    assert.equal(Number(sql(`select count(*) from offline_customers where id=${text(customerId)}`)), 1)
  }
})

test('corrections retain progressed tailoring status and history without permitting job progress changes', () => {
  reset()
  const customerId = makeCustomer('Correction customer')
  const garment = { ...job(), serviceCharge: 1000 }
  const request = { ...tailoringBill(customerId, garment), advancePaid: 400 }
  let bill = { ...rpc('unified_offline_checkout', request), id: request.orderId }
  bill = updateStage(bill, garment, 'assign', { tailorName: 'Tailor A' })
  assert.equal(bill.status, 'In Progress')
  const correction = { action: 'edit', requestId: randomUUID(), orderId: bill.id,
    expectedRevision: bill.checkoutRevision, customerId, customerName: 'Corrected name', phone: '',
    reason: 'Correct customer name', items: [], garments: bill.garments,
    physicallyReturnedLineIds: [], refundConfirmed: false, preserveDiscount: true }
  const saved = rpc('edit_unified_offline_order', correction)
  assert.equal(saved.customerName, 'Corrected name')
  assert.equal(saved.status, 'In Progress')
  assert.deepEqual(saved.garments[0].tailoringHistory, bill.garments[0].tailoringHistory)
  assert.equal(saved.garments[0].tailoringStage, 'Assigned')
  const extra = { ...job(), serviceCharge: 250, measurementsConfirmed: false }
  const addRequest = { ...correction, requestId: randomUUID(), expectedRevision: saved.checkoutRevision,
    garments: [...saved.garments, extra] }
  const added = rpc('edit_unified_offline_order', addRequest)
  assert.equal(added.status, 'In Progress')
  assert.equal(added.garments.length, 2)
  assert.equal(added.garments[0].tailoringStage, 'Assigned')
  assert.deepEqual(added.garments[0].tailoringHistory, saved.garments[0].tailoringHistory)
  assert.equal(added.garments[1].status, 'Pending')
  assert.equal(added.garments[1].measurementsConfirmed, false)
  assert.equal(added.totalBill, 1250)
  assert.equal(added.advancePaid, 400)
  assert.equal(added.balanceDue, 850)
  assert.equal(added.fulfillment.find(line => line.lineId === extra.id).status, 'Pending')
  assert.deepEqual(rpc('edit_unified_offline_order', addRequest), added)
  assert.throws(() => sql(`begin; select set_config('poshakh.tailoring_correction',${text(bill.id)},true);
    update offline_orders set data=jsonb_set(data,'{status}','"Delivered"') where id=${text(bill.id)}; commit;`),
  /Order status cannot change independently/)
  assert.throws(() => rpc('edit_unified_offline_order', { ...addRequest, requestId: randomUUID(),
    expectedRevision: added.checkoutRevision, garments: [extra], refundConfirmed: true }), /progress|stage|remove/i)
})

test('assigned jobs accept measurement confirmation until they are sent to the tailor', () => {
  reset()
  const customerId = makeCustomer('Handover customer')
  const garment = { ...job(), measurements: {}, measurementsConfirmed: false }
  const request = tailoringBill(customerId, garment)
  let bill = { ...rpc('unified_offline_checkout', request), id: request.orderId }
  bill = updateStage(bill, garment, 'assign', { tailorName: 'Tailor A' })
  assert.equal(bill.garments[0].status, 'In progress')
  assert.throws(() => updateStage(bill, garment, 'send'), /measurement/i)
  const measurementUpdate = revision => ({ requestId: randomUUID(), orderId: bill.id, expectedRevision: revision,
    action: 'fulfillment', jobUpdates: [{ id: garment.id, measurements: { chest: '38' }, measurementUnit: 'in', measurementsConfirmed: true }] })
  bill = { ...rpc('update_unified_offline_order', measurementUpdate(bill.checkoutRevision)), id: bill.id }
  assert.equal(bill.garments[0].measurementsConfirmed, true)
  assert.equal(bill.garments[0].measurements.chest, '38')
  bill = updateStage(bill, garment, 'send')
  assert.equal(bill.garments[0].tailoringStage, 'Sent to tailor')
  assert.throws(() => rpc('update_unified_offline_order', measurementUpdate(bill.checkoutRevision)), /read-only after work starts/)
})

test('adding a pending garment reopens ready or delivered bills without altering finished work', () => {
  for (const finalStage of ['ready', 'deliver']) {
    reset()
    const customerId = makeCustomer('Finished customer')
    const garment = job()
    const request = tailoringBill(customerId, garment)
    let bill = { ...rpc('unified_offline_checkout', request), id: request.orderId }
    for (const [action, options] of [
      ['assign', { tailorName: 'Tailor A' }], ['send', {}], ['receive', {}],
      ['qc', { passed: true, photos: ['data:image/jpeg;base64,AAAA'] }], ['ready', {}],
      ...(finalStage === 'deliver' ? [['deliver', { photos: ['data:image/jpeg;base64,AAAA'] }]] : []),
    ]) bill = updateStage(bill, garment, action, options)
    const before = bill.garments[0]
    const added = rpc('edit_unified_offline_order', { action: 'edit', requestId: randomUUID(), orderId: bill.id,
      expectedRevision: bill.checkoutRevision, customerId, customerName: 'Finished customer', phone: '',
      reason: 'Add another garment', items: [], garments: [...bill.garments, { ...job(), measurementsConfirmed: false }],
      physicallyReturnedLineIds: [], refundConfirmed: false, preserveDiscount: true })
    assert.equal(added.status, 'In Progress')
    assert.equal(added.garments[0].tailoringStage, before.tailoringStage)
    assert.deepEqual(added.garments[0].tailoringHistory, before.tailoringHistory)
    assert.equal(added.garments[1].status, 'Pending')
  }
})

test('separate tailoring checkout persists purchase grouping and per-job independent stages without stock changes', () => {
  reset()
  const customerId = makeCustomer('Tailoring customer')
  const customerJob = job()
  const request = tailoringBill(customerId, customerJob)
  const before = sql(`select coalesce(sum(current_quantity),0) from inventory_units`)
  const bill = JSON.parse(sql(`select unified_offline_checkout(${json(request)},'Owner','owner')`))
  bill.id = request.orderId
  assert.equal(bill.billKind, 'tailoring')
  assert.equal(bill.purchaseId, request.purchaseId)
  assert.equal(bill.customerId, customerId)
  assert.equal(bill.items.length, 0)
  assert.equal(bill.garments[0].id, customerJob.id)
  assert.equal(bill.garments[0].sourceOrderId, undefined)
  const cached = JSON.parse(sql(`select list_data from offline_orders where id=${text(bill.id)}`))
  assert.equal(cached.billKind, 'tailoring')
  assert.equal(cached.purchaseId, 'purchase-001')
  assert.equal(cached.garments[0].tailoringStage, 'Taken')
  assert.equal(sql(`select coalesce(sum(current_quantity),0) from inventory_units`), before)

  assert.throws(() => sql(`select update_unified_offline_order(${json({
    action: 'fulfillment', requestId: randomUUID(), orderId: bill.id,
    expectedRevision: bill.checkoutRevision, fulfillment: [{ lineId: customerJob.id, status: 'Ready' }],
  })},'Owner','owner')`), /Use the tailoring stage actions/)
  const assignRequest = stageAction(bill, customerJob, 'assign', { tailorName: 'Named tailor' })
  const assigned = rpc('manage_offline_tailoring_job', assignRequest)
  let current = { ...assigned, id: bill.id }
  assert.deepEqual(rpc('manage_offline_tailoring_job', assignRequest), assigned)
  for (const action of ['send', 'receive']) {
    current = updateStage(current, customerJob, action)
  }
  const qcRequest = stageAction(current, customerJob, 'qc', { passed: true, photos: ['data:image/jpeg;base64,AAAA'] })
  const qcResult = rpc('manage_offline_tailoring_job', qcRequest)
  assert.equal(qcResult.qualityChecks[customerJob.id].received.photoCount, 1)
  assert.equal(qcResult.qualityChecks[customerJob.id].trial.photoCount, 1)
  assert.deepEqual(rpc('manage_offline_tailoring_job', qcRequest), qcResult)
  current = { ...qcResult, id: bill.id }
  for (const [action, extra] of [
    ['ready', {}],
    ['deliver', { photos: ['data:image/jpeg;base64,AAAA'] }],
  ]) {
    current = updateStage(current, customerJob, action, extra)
    assert.equal(current.garments[0].tailoringStage, ({
      assign: 'Assigned', send: 'Sent to tailor', receive: 'Received from tailor',
      qc: 'QC', ready: 'Ready', deliver: 'Delivered',
    })[action])
  }
  assert.deepEqual(current.garments[0].tailoringHistory.map(entry => entry.stage), [
    'Assigned', 'Sent to tailor', 'Received from tailor', 'QC', 'Ready', 'Delivered',
  ])
  assert.equal(current.qualityChecks[customerJob.id].delivered.photoCount, 1)
  const finalCache = JSON.parse(sql(`select list_data from offline_orders where id=${text(bill.id)}`))
  assert.equal(finalCache.billKind, 'tailoring')
  assert.equal(finalCache.garments[0].tailoringHistory.at(-1).stage, 'Delivered')
  assert.equal(finalCache.qualityChecks[customerJob.id].received.photoCount, 1)
  assert.equal('photos' in finalCache.qualityChecks[customerJob.id].received, false)
  assert.equal(Number(sql('select count(*) from offline_tailoring_actions')), 6)
  assert.equal(sql(`select coalesce(sum(current_quantity),0) from inventory_units`), before)
})

test('explicit product bill deducts stock once and uses its order ID as the independent purchase group', () => {
  reset()
  sql(`update fabrics set "sellingPrice"=500 where id='outfit'`)
  const customerId = makeCustomer('Product-only customer')
  const request = {
    action: 'checkout', requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc',
    customerId, customerName: 'Product-only customer', phone: '', paymentMode: 'Cash', advancePaid: 0,
    billKind: 'product', items: [{ id: randomUUID(), stockId: 'online_outfit:outfit', size: 'M', qty: 1, jobs: [] }],
    customerJobs: [],
  }
  const before = Number(sql(`select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`))
  const bill = JSON.parse(sql(`select unified_offline_checkout(${json(request)},'Owner','owner')`))
  assert.equal(bill.billKind, 'product')
  assert.equal(bill.purchaseId, request.orderId)
  assert.equal(bill.garments.length, 0)
  assert.equal(Number(sql(`select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`)), before - 1)
  assert.deepEqual(JSON.parse(sql(`select unified_offline_checkout(${json(request)},'Owner','owner')`)), bill)
  assert.equal(Number(sql(`select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`)), before - 1)
})

test('multi-job delivery derives fulfillment and does not deliver the whole bill early', () => {
  reset()
  const customerId = makeCustomer('Two jobs')
  const jobs = [job(), job()]
  const input = { ...tailoringBill(customerId, jobs[0]), customerJobs: jobs }
  let bill = { ...JSON.parse(sql(`select unified_offline_checkout(${json(input)},'Owner','owner')`)), id: input.orderId }
  for (let index = 0; index < jobs.length; index++) {
    for (const [action, extra] of [
      ['assign', { tailorName: 'Tailor' }], ['send', {}], ['receive', {}],
      ['qc', { passed: true, photos: ['data:image/jpeg;base64,AAAA'] }], ['ready', {}],
      ['deliver', { photos: ['data:image/jpeg;base64,AAAA'] }],
    ]) bill = updateStage(bill, jobs[index], action, extra)
    assert.equal(bill.fulfillment.find(line => line.lineId === jobs[index].id).status, 'Delivered')
    assert.equal(bill.status, index === 0 ? 'In Progress' : 'Delivered')
  }
  assert.equal(bill.fulfillment.every(line => line.status === 'Delivered'), true)
})

test('administrators can update one saved garment delivery date without changing its tailoring stage', () => {
  reset()
  const customerId = makeCustomer('Date correction customer')
  const garments = [
    { ...job(), id: randomUUID(), dueDate: '2026-12-10' },
    { ...job(), id: randomUUID(), dueDate: '2026-12-30' },
  ]
  const request = { ...tailoringBill(customerId, garments[0]), customerJobs: garments }
  let bill = { ...rpc('unified_offline_checkout', request), id: request.orderId }
  bill = updateStage(bill, garments[0], 'assign', { tailorName: 'Tailor A' })
  bill = updateStage(bill, garments[0], 'send')

  const change = stageAction(bill, garments[0], 'reschedule_due_date', { dueDate: '2026-12-20' })
  const updated = rpc('manage_offline_tailoring_job', change, 'employee')
  assert.equal(updated.garments[0].dueDate, '2026-12-20')
  assert.equal(updated.garments[0].tailoringStage, 'Sent to tailor')
  assert.equal(updated.garments[0].tailoringHistory.at(-1).action, 'reschedule_due_date')
  assert.equal(updated.garments[0].tailoringHistory.at(-1).previousDueDate, '2026-12-10')
  assert.equal(updated.garments[1].dueDate, '2026-12-30')
  assert.equal(updated.dueDate, '2026-12-20')
  assert.deepEqual(rpc('manage_offline_tailoring_job', change, 'employee'), updated)
  assert.equal(Number(sql(`select count(*) from offline_tailoring_actions where action='reschedule_due_date'`)), 1)

  assert.throws(() => rpc('manage_offline_tailoring_job', {
    ...stageAction(updated, garments[0], 'reschedule_due_date', { dueDate: '2026-02-31' }),
  }, 'owner'), /valid delivery date/)
})

test('legacy combined bill can deliver its final stock line without changing delivered tailoring', () => {
  reset()
  sql(`update fabrics set "sellingPrice"=500 where id='outfit'`)
  const customerId = makeCustomer('Combined bill')
  const garment = job()
  const lineId = randomUUID()
  const request = { ...tailoringBill(customerId, garment), advancePaid: 500,
    items: [{ id: lineId, stockId: 'online_outfit:outfit', size: 'M', qty: 1, jobs: [] }] }
  delete request.billKind
  delete request.purchaseId
  let bill = { ...rpc('unified_offline_checkout', request), id: request.orderId }
  for (const [action, extra] of [
    ['assign', { tailorName: 'Tailor' }], ['send', {}], ['receive', {}],
    ['qc', { passed: true, photos: ['data:image/jpeg;base64,AAAA'] }], ['ready', {}],
    ['deliver', { photos: ['data:image/jpeg;base64,AAAA'] }],
  ]) bill = updateStage(bill, garment, action, extra)
  assert.equal(bill.status, 'Ready')
  const history = bill.garments[0].tailoringHistory
  const requestDelivery = { action: 'fulfillment', requestId: randomUUID(), orderId: bill.id,
    expectedRevision: bill.checkoutRevision, fulfillment: [{ lineId, status: 'Delivered' }] }
  const result = rpc('update_unified_offline_order', requestDelivery)
  assert.equal(result.status, 'Delivered')
  assert.deepEqual(result.garments[0].tailoringHistory, history)
  assert.equal(result.fulfillment.find(line => line.lineId === lineId).status, 'Delivered')
  assert.deepEqual(rpc('update_unified_offline_order', requestDelivery), result)
  assert.equal(Number(sql(`select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`)), 4)
})

test('tailor reassignment permits taken, assigned and rework jobs but preserves rework and blocks sent jobs', () => {
  reset()
  const customerId = makeCustomer('Reassignment')
  const garment = job()
  const request = tailoringBill(customerId, garment)
  let bill = { ...JSON.parse(sql(`select unified_offline_checkout(${json(request)},'Owner','owner')`)), id: request.orderId }
  bill = updateStage(bill, garment, 'assign', { tailorName: 'First' })
  bill = updateStage(bill, garment, 'assign', { tailorName: 'Second' })
  assert.equal(bill.garments[0].tailorName, 'Second')
  const forceUpdate = patch => sql(`begin; select set_config('poshakh.unified_order',${text(bill.id)},true);
    update offline_orders set data=data||${json(patch)} where id=${text(bill.id)}; commit;`)
  assert.throws(() => forceUpdate({ garments: [] }), /generic updates cannot remove/)
  assert.throws(() => forceUpdate({ status: 'Delivered' }), /status cannot change independently/)
  assert.throws(() => forceUpdate({ garments: [{ ...bill.garments[0], tailoringHistory: [] }] }), /generic updates cannot remove/)
  bill = updateStage(bill, garment, 'send')
  assert.throws(() => updateStage(bill, garment, 'assign', { tailorName: 'Blocked' }), /Assign a named tailor/)
  bill = updateStage(bill, garment, 'receive')
  bill = updateStage(bill, garment, 'qc', { passed: false, reason: 'Fit correction', photos: ['data:image/jpeg;base64,AAAA'] })
  bill = updateStage(bill, garment, 'assign', { tailorName: 'Rework tailor' })
  assert.equal(bill.garments[0].tailoringStage, 'Rework')
  assert.equal(bill.garments[0].tailorName, 'Rework tailor')
  bill = updateStage(bill, garment, 'send')
  assert.equal(bill.garments[0].tailoringStage, 'Sent to tailor')
})

test('bill kind guards reject combined stock-and-service input while legacy checkout remains available', () => {
  reset()
  const customerId = makeCustomer('Separate only')
  const jobInput = job()
  const mixed = { ...tailoringBill(customerId, jobInput), items: [{ id: randomUUID(), stockId: 'fc_fab:nope', qty: 1, jobs: [] }] }
  assert.throws(() => sql(`select unified_offline_checkout(${json(mixed)},'Owner','owner')`), /Tailoring bills accept customer jobs only/)
  const product = { ...tailoringBill(customerId, jobInput), billKind: 'product' }
  assert.throws(() => sql(`select unified_offline_checkout(${json(product)},'Owner','owner')`), /Product bills accept stock items only/)
  const legacy = tailoringBill(customerId, job())
  delete legacy.billKind
  delete legacy.purchaseId
  const saved = JSON.parse(sql(`select unified_offline_checkout(${json(legacy)},'Owner','owner')`))
  assert.equal(saved.billKind, undefined)
  assert.equal(saved.purchaseId, undefined)
})

test('material references resolve only to existing product lines from the same customer and store', () => {
  reset()
  const customerId = makeCustomer('Material owner')
  const sourceOrderId = randomUUID()
  const sourceLineId = randomUUID()
  const sourceBill = {
    unifiedCheckout: true, billKind: 'product', purchaseId: 'purchase-source', customerId,
    storeId: 'fc', status: 'Paid', items: [{ id: sourceLineId, qty: 1, itemName: 'Purchased fabric' }],
    garments: [], totalBill: 100, advancePaid: 100, balanceDue: 0,
  }
  sql(`begin; select set_config('poshakh.unified_order',${text(sourceOrderId)},true);
    insert into offline_orders(id,data) values(${text(sourceOrderId)},${json(sourceBill)}); commit;`)
  const customerJob = { ...job(), sourceOrderId, sourceLineId }
  const request = { ...tailoringBill(customerId, customerJob), purchaseId: 'purchase-source', relatedProductOrderId: sourceOrderId }
  const saved = JSON.parse(sql(`select unified_offline_checkout(${json(request)},'Owner','owner')`))
  assert.equal(saved.garments[0].sourceOrderId, sourceOrderId)
  assert.equal(saved.garments[0].sourceLineId, sourceLineId)
  assert.equal(saved.purchaseId, sourceBill.purchaseId)

  const otherCustomer = makeCustomer('Different material owner')
  const invalid = { ...tailoringBill(otherCustomer, { ...job(), sourceOrderId, sourceLineId }), relatedProductOrderId: undefined }
  assert.throws(() => sql(`select unified_offline_checkout(${json(invalid)},'Owner','owner')`), /Material reference must resolve/)
})

test('historical explicit customer linking is owner-only and leaves bill snapshots intact', () => {
  reset()
  const customerId = makeCustomer('Manual link')
  const orderId = randomUUID()
  const snapshot = { customerName: 'Historical snapshot', phone: '111', totalBill: 50, items: [], garments: [] }
  sql(`insert into offline_orders(id,data) values(${text(orderId)},${json(snapshot)})`)
  const request = { action: 'link', requestId: randomUUID(), customerId, orderId, reason: 'Identity verified in person' }
  assert.throws(() => rpc('manage_offline_customer', request, 'fc'), /Only administrators/)
  rpc('manage_offline_customer', request, 'owner')
  const after = JSON.parse(sql(`select data from offline_orders where id=${text(orderId)}`))
  assert.equal(after.customerId, customerId)
  for (const field of Object.keys(snapshot)) assert.deepEqual(after[field], snapshot[field])
  assert.equal(Number(sql(`select count(*) from offline_order_changes where action='customer_link'`)), 1)
})

test('historical top-level garments receive a stable synthetic job ID only when a stage action is saved', () => {
  reset()
  const customerId = makeCustomer('Historical tailoring')
  const orderId = 'historic-order-17'
  const oldBill = {
    customerId, customerName: 'Snapshot name', storeId: 'fc', status: 'In Progress',
    garmentType: 'Blouse', serviceCharge: 75, advancePaid: 0, totalBill: 75, balanceDue: 75,
    measurements: { chest: '36' }, measurementUnit: 'in', measurementsConfirmed: true,
    tailorName: 'Assigned tailor', updatedAt: '2026-10-01T10:00:00.000Z',
  }
  sql(`insert into offline_orders(id,data) values(${text(orderId)},${json(oldBill)})`)
  const hash = sql(`select md5(${text(`${orderId}:legacy-job:1`)})`)
  const syntheticJobId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`
  const request = {
    requestId: randomUUID(), orderId, jobId: syntheticJobId, action: 'send',
    expectedRevision: '2026-10-01T10:00:00.000Z',
  }
  const saved = rpc('manage_offline_tailoring_job', request)
  assert.equal(saved.garments[0].id, syntheticJobId)
  assert.equal(saved.garments[0].tailoringStage, 'Sent to tailor')
  assert.equal(saved.customerName, oldBill.customerName)
  assert.equal(saved.totalBill, oldBill.totalBill)
  assert.equal(saved.advancePaid, oldBill.advancePaid)
  const persisted = JSON.parse(sql(`select data from offline_orders where id=${text(orderId)}`))
  assert.equal(persisted.garments[0].tailoringHistory.length, 1)
  assert.equal(persisted.totalBill, oldBill.totalBill)
})

test('a delivered historical order cannot restart a garment without a recorded job status', () => {
  reset()
  const orderId = 'historic-delivered'
  const garmentId = randomUUID()
  const bill = { storeId: 'fc', status: 'Delivered', updatedAt: '2026-10-01T10:00:00.000Z',
    garments: [{ id: garmentId, type: 'Blouse' }], items: [], totalBill: 100, advancePaid: 100, balanceDue: 0 }
  sql(`insert into offline_orders(id,data) values(${text(orderId)},${json(bill)})`)
  const before = JSON.parse(sql(`select data from offline_orders where id=${text(orderId)}`))
  assert.throws(() => rpc('manage_offline_tailoring_job', { requestId: randomUUID(), orderId, jobId: garmentId,
    action: 'assign', tailorName: 'Tailor', expectedRevision: bill.updatedAt }), /Assign a named tailor/)
  assert.deepEqual(JSON.parse(sql(`select data from offline_orders where id=${text(orderId)}`)), before)
})

test('one customer payment is atomically allocated across bills and receipts are counted once', () => {
  reset()
  const customerId = makeCustomer('Allocated payment')
  const firstInput = tailoringBill(customerId, job())
  firstInput.customerJobs[0].serviceCharge = 100
  const secondInput = tailoringBill(customerId, job())
  secondInput.orderId = randomUUID()
  secondInput.requestId = randomUUID()
  secondInput.customerJobs[0].serviceCharge = 100
  const first = JSON.parse(sql(`select unified_offline_checkout(${json(firstInput)},'Owner','owner')`))
  const second = JSON.parse(sql(`select unified_offline_checkout(${json(secondInput)},'Owner','owner')`))
  const request = {
    action: 'payment', requestId: randomUUID(), customerId, amount: 150, paymentMode: 'Cash',
    allocations: [
      { orderId: firstInput.orderId, amount: 75, expectedRevision: first.checkoutRevision },
      { orderId: secondInput.orderId, amount: 75, expectedRevision: second.checkoutRevision },
    ],
  }
  const saved = rpc('allocate_offline_customer_payment', request)
  assert.equal(saved.payment.amount, 150)
  assert.equal(saved.orders.reduce((sum, order) => sum + order.paymentReceipts.at(-1).amount, 0), 150)
  assert.deepEqual(rpc('allocate_offline_customer_payment', request), saved)
  assert.equal(Number(sql(`select count(*) from offline_customer_audit where action='payment'`)), 1)
  assert.equal(Number(sql(`select sum((receipt->>'amount')::numeric) from offline_orders cross join lateral jsonb_array_elements(data->'paymentReceipts') receipt`)), 150)
  const mismatch = { ...request, amount: 149 }
  assert.throws(() => rpc('allocate_offline_customer_payment', mismatch), /allocations must equal/)
  const overpay = { ...request, requestId: randomUUID(), amount: 300, allocations: [{ orderId: firstInput.orderId, amount: 300 }] }
  assert.throws(() => rpc('allocate_offline_customer_payment', overpay), /Allocation exceeds/)
})

test('customer and tailoring routes expose stable IDs, full bill data and canonical guarded actions', () => {
  const customers = readFileSync('src/app/api/fc/customers/route.ts', 'utf8')
  const tailoring = readFileSync('src/app/api/fc/tailoring/route.ts', 'utf8')
  const checkout = readFileSync('src/app/api/fc/checkout/route.ts', 'utf8')
  assert.match(customers, /list_data->>customerId/)
  // Filtering on data->> unpacks every bill's photos and drawings and starves the database.
  for (const file of ['customers', 'tailoring', 'tailors']) {
    assert.doesNotMatch(readFileSync(`src/app/api/fc/${file}/route.ts`, 'utf8'), /\.(eq|or|in|neq)\('(?:[^']*[,(])?data->>/)
  }
  assert.match(customers, /measurementHistory/)
  assert.match(customers, /manage_offline_customer/)
  assert.doesNotMatch(customers, /ilike|name.*match/i)
  assert.match(tailoring, /manage_offline_tailoring_job/)
  assert.match(tailoring, /expectedRevision/)
  assert.match(checkout, /body\.billKind/)
  assert.match(customers, /allocate_offline_customer_payment/)
  assert.match(customers, /action === 'payment'/)
})
