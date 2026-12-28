import assert from 'node:assert/strict'
import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { test } from 'node:test'
import { reset, sql } from './tailor-db.mjs'

const text = value => `'${String(value).replaceAll("'", "''")}'`
const json = value => `${text(JSON.stringify(value))}::jsonb`
const rpc = (name, body) => JSON.parse(sql(`select ${name}(${json(body)},'Test cashier','owner')`))

function billFixture(tailoring) {
  reset()
  sql('truncate offline_order_media_assets')
  const customerId = randomUUID()
  rpc('manage_offline_customer', { action: 'create', requestId: randomUUID(), customerId, storeId: 'fc', name: 'QC test' })
  const job = {
    id: randomUUID(), type: 'Blouse', quantity: 1, serviceCharge: 0, addonCharges: 0, addons: [],
    instructions: '', dueDate: '2026-12-20', designPhotos: [], measurementPhotos: [],
    measurements: { chest: '36' }, measurementUnit: 'in', measurementsConfirmed: true,
  }
  const request = {
    requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc', customerId, customerName: 'QC test',
    phone: '', paymentMode: 'Cash', advancePaid: 0, items: [], customerJobs: [job],
    ...(tailoring ? { billKind: 'tailoring' } : {}),
  }
  return { orderId: request.orderId, jobId: job.id, bill: rpc('unified_offline_checkout', request) }
}

function asset(orderId) {
  const id = randomUUID()
  const digest = randomBytes(32).toString('hex')
  sql(`insert into offline_order_media_assets(id,order_id,object_path,content_type,sha256,byte_size)
    values(${text(id)},${text(orderId)},${text(`images/${digest}.jpg`)},'image/jpeg',${text(digest)},100)`)
  return `/api/fc/order-media/${id}`
}

function rejectedPhotos(orderId) {
  return [
    asset(randomUUID()),
    `/api/fc/order-media/${randomUUID()}`,
    '/api/fc/order-media/not-a-uuid',
    `https://example.com${asset(orderId)}`,
    'data:image/jpeg;base64,YQ==',
    null,
  ]
}

function assertPhotoLight(orderId) {
  for (const [table, column] of [['offline_orders', 'id'], ['offline_order_changes', 'order_id'], ['offline_tailoring_actions', 'order_id']]) {
    assert.equal(sql(`select count(*) from ${table} t where ${column}=${text(orderId)} and to_jsonb(t)::text like '%data:image/%'`), '0')
  }
}

test('tailoring QC and delivery accept registered same-order photos, persist evidence and retry safely', () => {
  const fixture = billFixture(true)
  let bill = fixture.bill
  const action = (name, extra = {}) => ({
    requestId: randomUUID(), orderId: fixture.orderId, jobId: fixture.jobId,
    expectedRevision: bill.checkoutRevision, action: name, ...extra,
  })
  for (const [name, extra] of [['assign', { tailorName: 'QC tailor' }], ['send', {}], ['receive', {}]]) {
    bill = rpc('manage_offline_tailoring_job', action(name, extra))
  }
  const before = sql(`select data from offline_orders where id=${text(fixture.orderId)}`)
  for (const photo of rejectedPhotos(fixture.orderId)) {
    assert.throws(() => rpc('manage_offline_tailoring_job', action('qc', { passed: true, photos: [photo] })), /Invalid QC photo|photos must be uploaded/)
    assert.equal(sql(`select data from offline_orders where id=${text(fixture.orderId)}`), before)
  }
  const photo = asset(fixture.orderId)
  const qc = action('qc', { passed: true, photos: [photo] })
  bill = rpc('manage_offline_tailoring_job', qc)
  assert.deepEqual(bill.qualityChecks[fixture.jobId].trial.photos, [photo])
  assert.deepEqual(rpc('manage_offline_tailoring_job', qc), bill)
  bill = rpc('manage_offline_tailoring_job', action('ready'))
  bill = rpc('manage_offline_tailoring_job', action('deliver', { photos: [photo] }))
  assert.equal(bill.garments[0].tailoringStage, 'Delivered')
  assert.deepEqual(bill.qualityChecks[fixture.jobId].delivered.photos, [photo])
  assertPhotoLight(fixture.orderId)
})

test('historical stitching QC accepts stored photos while keeping stage sequence and trial skip behavior', () => {
  const fixture = billFixture(false)
  let bill = rpc('update_unified_offline_order_dispatch', {
    requestId: randomUUID(), orderId: fixture.orderId, jobId: fixture.jobId,
    expectedRevision: fixture.bill.checkoutRevision, action: 'send_to_tailor',
  })
  const stage = (name, photos, skipReason = '') => ({
    requestId: randomUUID(), orderId: fixture.orderId, expectedRevision: bill.checkoutRevision,
    qualityCheck: { jobId: fixture.jobId, stage: name, photos, skipReason },
    fulfillment: [{ lineId: fixture.jobId, status: name === 'delivered' ? 'Delivered' : 'Ready' }],
  })
  const before = sql(`select data from offline_orders where id=${text(fixture.orderId)}`)
  for (const photo of rejectedPhotos(fixture.orderId)) {
    assert.throws(() => rpc('update_unified_offline_order_quality', stage('received', [photo])), /Invalid QC photo|photos must be uploaded/)
    assert.equal(sql(`select data from offline_orders where id=${text(fixture.orderId)}`), before)
  }
  const photo = asset(fixture.orderId)
  assert.throws(() => rpc('update_unified_offline_order_quality', stage('delivered', [photo])), /earlier QC stages/)
  const received = stage('received', [photo])
  bill = rpc('update_unified_offline_order_quality', received)
  assert.deepEqual(bill.qualityChecks[fixture.jobId].received.photos, [photo])
  assert.deepEqual(rpc('update_unified_offline_order_quality', received), bill)
  bill = rpc('update_unified_offline_order_quality', stage('trial', [], 'Customer waived trial'))
  bill = rpc('update_unified_offline_order_quality', stage('delivered', [photo]))
  assert.deepEqual(bill.qualityChecks[fixture.jobId].delivered.photos, [photo])
  assert.equal(bill.qualityChecks[fixture.jobId].trial.skipReason, 'Customer waived trial')
  assertPhotoLight(fixture.orderId)
})

test('product bills store the inline catalogue photo as a registered same-order reference', () => {
  reset()
  sql('truncate offline_order_media_assets')
  const product = randomUUID()
  const bytes = randomBytes(64)
  const photo = `data:image/jpeg;base64,${bytes.toString('base64')}`
  sql(`insert into fc_fabrics(id,store_id,data) values(${text(product)},'fc',${json({ name: 'Printed cotton', itemType: 'Fabric', stockMeters: 10, sellingPrice: 400, imageUrl: photo })})`)
  const sale = orderId => rpc('unified_offline_checkout', {
    requestId: randomUUID(), orderId, storeId: 'fc', customerName: 'Walk-in', customerId: '', phone: '',
    paymentMode: 'Cash', advancePaid: 0, items: [{ id: randomUUID(), stockId: `fc_fab:${product}`, qty: 1, jobs: [] }], customerJobs: [],
  })
  const unregistered = randomUUID()
  assert.throws(() => sale(unregistered), /photos must be uploaded/)
  assert.equal(sql(`select count(*) from offline_orders where id=${text(unregistered)}`), '0')
  const orderId = randomUUID()
  const id = randomUUID()
  const digest = createHash('sha256').update(bytes).digest('hex')
  sql(`insert into offline_order_media_assets(id,order_id,object_path,content_type,sha256,byte_size)
    values(${text(id)},${text(orderId)},${text(`images/${digest}.jpg`)},'image/jpeg',${text(digest)},${bytes.length})`)
  const bill = sale(orderId)
  assert.equal(bill.items[0].imageUrl, `/api/fc/order-media/${id}`)
  assertPhotoLight(orderId)
  assert.equal(sql(`select data->>'imageUrl' from fc_fabrics where id=${text(product)}`), photo)
})
