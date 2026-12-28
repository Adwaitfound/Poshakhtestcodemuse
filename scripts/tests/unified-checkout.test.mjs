import { test, beforeEach } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { reset, sql, value } from './tailor-db.mjs'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const exec = promisify(execFile)
const quote = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const fabric = '10000000-0000-4000-8000-000000000001'
const piece = '10000000-0000-4000-8000-000000000002'
const physical = '10000000-0000-4000-8000-000000000004'
const job = (extra = {}) => ({ id: randomUUID(), type: 'Kurta', serviceCharge: 300, addonCharges: 50,
  addons: ['Lining'], designPhotos: ['data:image/jpeg;base64,design'], measurementPhotos: ['data:image/jpeg;base64,measurement'],
  instructions: 'Keep original border', measurements: { chest: '38', length: '42' }, measurementUnit: 'in',
  measurementsConfirmed: true, dueDate: '2026-12-01', quantity: 2, ...extra })
const line = (extra = {}) => ({ id: randomUUID(), stockId: `fc_fab:${fabric}`, qty: 2.5, jobs: [], ...extra })
const basket = (extra = {}) => ({ requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc',
  customerId: '', customerName: 'Test customer', phone: '+91 9876543210', paymentMode: 'Cash',
  advancePaid: 0, items: [line()], customerJobs: [], ...extra })
const checkout = (body, role = 'owner') => JSON.parse(sql(`select unified_offline_checkout(${quote(body)},'Test cashier','${role}');`))
const update = (orderId, revision, extra = {}, role = 'owner') => {
  const body = { requestId: randomUUID(), orderId, expectedRevision: revision, ...extra }
  return JSON.parse(sql(`select update_unified_offline_order(${quote(body)},'Test cashier','${role}');`))
}
const qc = (orderId, bill, jobId, stage, extra = {}) => update(orderId, bill.checkoutRevision, {
  qualityCheck: { jobId, stage, photos: ['data:image/jpeg;base64,YQ=='], skipReason: '', ...extra },
  fulfillment: [{ lineId: jobId, status: stage === 'delivered' ? 'Delivered' : 'Ready' }],
})
const fail = (body, pattern = /ERROR/, role = 'owner') => assert.throws(() => checkout(body, role), pattern)

beforeEach(() => {
  reset()
  sql(`insert into fc_fabrics(id,store_id,data) values
    ('${fabric}','fc','{"name":"Cotton blue","itemType":"Fabric","stockMeters":10,"sellingPrice":100,"imageUrl":"data:image/jpeg;base64,material"}'),
    ('${piece}','fc','{"name":"Dupatta","itemType":"Dupatta","quantity":4,"sellingPrice":200,"imageUrl":"dupatta-photo"}');
    update fabrics set "sellingPrice"=500,"imageUrl"='kurta-photo',"stockBreakdown"='{"M":5,"L":0}' where id='outfit';
    insert into fc_fabrics(id,store_id,data) values('${physical}','fc',
      '{"name":"Test outfit","itemType":"outfit","sourceFabricId":"outfit","locationInventoryVersion":1,"quantity":5,"stockBreakdown":{"M":5,"L":0},"sellingPrice":500,"imageUrl":"kurta-photo"}');`)
})

const correction = (input, bill, extra = {}) => ({
  action: 'edit', requestId: randomUUID(), orderId: input.orderId, expectedRevision: bill.checkoutRevision,
  reason: 'Customer requested correction', customerName: bill.customerName, phone: bill.phone, customerId: bill.customerId,
  items: bill.items.map(({ id, stockId, size, qty, price, barcodes }) => ({ id, stockId, size, qty, price, barcodes })),
  garments: bill.garments, physicallyReturnedLineIds: [], refundConfirmed: false, ...extra,
})
const edit = (request, role = 'owner') => JSON.parse(sql(`select edit_unified_offline_order(${quote(request)},'Test cashier','${role}');`))

test('full correction retains stock/proof, updates customer and financial surfaces, audits and retries', () => {
  const input = basket({ items: [line({ jobs: [job()] })], advancePaid: 100 })
  let bill = checkout(input)
  bill = JSON.parse(sql(`select update_unified_offline_order_dispatch(${quote({
    requestId: randomUUID(), orderId: input.orderId, expectedRevision: bill.checkoutRevision,
    action: 'send_to_tailor', jobId: bill.garments[0].id,
  })},'Test cashier','fc');`))
  bill = qc(input.orderId, bill, bill.garments[0].id, 'received')
  const events = value('(select count(*) from inventory_events)')
  const request = correction(input, bill, { customerName: 'Corrected customer', phone: '9876500000', notes: 'Keep all retained proof',
    items: bill.items.map(i => ({ ...i, price: 110 })),
    garments: bill.garments.map(j => ({ ...j, measurements: { chest: '39' }, serviceCharge: 320, status: 'Delivered', sentToTailor: { forged: true } })),
  })
  const result = edit(request)
  assert.equal(result.totalBill, 645)
  assert.equal(result.advancePaid, 100)
  assert.equal(result.balanceDue, 545)
  assert.equal(result.customerName, 'Corrected customer')
  assert.equal(result.notes, request.notes)
  assert.deepEqual(result.items[0].allocations, bill.items[0].allocations)
  assert.deepEqual(result.garments[0].sentToTailor, bill.garments[0].sentToTailor)
  assert.deepEqual(result.qualityChecks, bill.qualityChecks)
  assert.equal(result.garments[0].status, bill.garments[0].status)
  assert.equal(value('(select count(*) from inventory_events)'), events)
  assert.deepEqual(edit(request), result)
  assert.throws(() => edit({ ...request, reason: 'different' }), /Request ID belongs/)
  assert.throws(() => edit({ ...request, requestId: randomUUID() }), /Order changed/)
  const customer = JSON.parse(sql(`select data from offline_customers where id='${result.customerId}';`))
  assert.equal(customer.name, 'Corrected customer')
  assert.equal(customer.measurements.chest, '39')
  const audit = JSON.parse(sql(`select to_jsonb(c) from offline_order_changes c where request_id='${request.requestId}';`))
  assert.equal(audit.action, 'unified_edit')
  assert.deepEqual(audit.before_data, bill)
  assert.deepEqual(audit.after_data, result)
  assert.equal(JSON.parse(sql(`select list_data from offline_orders where id='${input.orderId}';`)).notes, request.notes)
})

test('stock additions, increases and swaps consume only delta; reduction without return never restocks', () => {
  const input = basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 1 })] })
  const bill = checkout(input)
  const request = correction(input, bill, { items: [{ ...bill.items[0], qty: 2, price: 210 }] })
  const increased = edit(request)
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 2)
  assert.equal(increased.items[0].barcodes.length, 2)
  assert.ok(increased.items[0].barcodes.includes(bill.items[0].barcodes[0]))
  const reduced = edit(correction(input, increased, { items: [{ ...increased.items[0], qty: 1 }] }))
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 2)
  assert.equal(reduced.lastCorrection.stockDispositions[0].physicallyReturned, false)
  const swapped = edit(correction(input, reduced, { items: [{ id: reduced.items[0].id, stockId: `fc_fab:${fabric}`, qty: 1, price: 90 }] }))
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 9)
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 2)
  assert.equal(swapped.items[0].price, 90)
  assert.equal(swapped.items[0].itemName, 'Cotton blue')
})

test('explicit physical unused return restores exact allocations and totals even for progressed references', () => {
  const input = basket({ items: [line({ qty: 3 })], customerJobs: [job()] })
  const bill = checkout(input)
  const returned = edit(correction(input, bill, { items: [{ ...bill.items[0], qty: 1.5 }],
    physicallyReturnedLineIds: [bill.items[0].id] }))
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 8.5)
  assert.equal(returned.items[0].allocations[0].qty, 1.5)
  assert.equal(returned.lastCorrection.stockDispositions[0].physicallyReturned, true)
  assert.throws(() => edit(correction(input, returned, { physicallyReturnedLineIds: [returned.items[0].id] })), /old removed/)
  const linkedInput = basket({ items: [line({ jobs: [job()] })] })
  let linked = checkout(linkedInput)
  linked = JSON.parse(sql(`select update_unified_offline_order_dispatch(${quote({
    requestId: randomUUID(), orderId: linkedInput.orderId, expectedRevision: linked.checkoutRevision,
    action: 'send_to_tailor', jobId: linked.garments[0].id,
  })},'Test cashier','fc');`))
  const corrected = edit(correction(linkedInput, linked, {
    items: [{ ...linked.items[0], qty: 1 }], physicallyReturnedLineIds: [linked.items[0].id],
  }))
  assert.deepEqual(corrected.garments[0].sentToTailor, linked.garments[0].sentToTailor)
  assert.equal(corrected.garments[0].status, linked.garments[0].status)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
})

test('stock correction filters sold labels, consumes appended barcode only, and restores a returned piece exactly', () => {
  sql(`insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,location_type)
    values('EDIT-OLD','other','${piece}','Dupatta',1,'fc'),('EDIT-PIN','other','${piece}','Dupatta',1,'fc');`)
  const input = basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 1, barcodes: ['EDIT-OLD'] })] })
  const bill = checkout(input)
  const increased = edit(correction(input, bill, {
    items: [{ ...bill.items[0], qty: 2, barcodes: ['EDIT-OLD', 'EDIT-PIN'] }],
  }))
  assert.deepEqual(increased.items[0].barcodes, ['EDIT-OLD', 'EDIT-PIN'])
  assert.equal(value(`(select count(*) from inventory_events e join inventory_units u on u.id=e.inventory_unit_id
    where u.barcode='EDIT-OLD' and e.quantity_delta<0)`), 1)
  assert.equal(value(`(select count(*) from inventory_events e join inventory_units u on u.id=e.inventory_unit_id
    where u.barcode='EDIT-PIN' and e.quantity_delta<0)`), 1)
  const returned = edit(correction(input, increased, {
    items: [{ ...increased.items[0], qty: 1 }], physicallyReturnedLineIds: [increased.items[0].id],
  }))
  assert.deepEqual(returned.items[0].barcodes, ['EDIT-OLD'])
  assert.equal(sql(`select status from inventory_units where barcode='EDIT-PIN';`), 'available')
  assert.equal(value(`(select current_quantity from inventory_units where barcode='EDIT-PIN')`), 1)
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 3)
})

test('correction cancellation returns only retained ownership, never non-returned reductions, and retries exactly', () => {
  const input = basket({ items: [line({ qty: 3 })], advancePaid: 300 })
  const bill = checkout(input)
  const reduced = edit(correction(input, bill, {
    items: [{ ...bill.items[0], qty: 1 }], refundConfirmed: true,
  }))
  assert.equal(reduced.refundedAmount, 200)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7)
  const cancellation = { requestId: randomUUID(), orderId: input.orderId, expectedRevision: reduced.checkoutRevision,
    action: 'cancel', reason: 'Retained metre returned', stockReturned: true, refundConfirmed: true }
  const call = () => JSON.parse(sql(`select update_unified_offline_order_dispatch(${quote(cancellation)},'Test cashier','owner');`))
  const cancelled = call()
  assert.equal(cancelled.refundedAmount, 300)
  assert.equal(cancelled.stockReturned, true)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 8)
  assert.equal(value(`(select current_quantity from inventory_units where barcode='${reduced.items[0].barcodes[0]}')`), 1)
  assert.deepEqual(call(), cancelled)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 8)
  assert.equal(value(`(select count(*) from offline_order_changes where request_id='${cancellation.requestId}')`), 1)
})

test('completed correction swaps retained stock and size, moves progressed material reference, and preserves delivery/QC', () => {
  sql(`update fc_fabrics set data=data || '{"stockBreakdown":{"M":5,"L":2}}' where id='${physical}';`)
  const attached = job()
  const input = basket({ items: [line({ jobs: [attached] })], advancePaid: 600 })
  let bill = checkout(input)
  bill = JSON.parse(sql(`select update_unified_offline_order_dispatch(${quote({
    requestId: randomUUID(), orderId: input.orderId, expectedRevision: bill.checkoutRevision,
    action: 'send_to_tailor', jobId: attached.id,
  })},'Test cashier','fc');`))
  bill = qc(input.orderId, bill, attached.id, 'received')
  bill = qc(input.orderId, bill, attached.id, 'trial')
  bill = qc(input.orderId, bill, attached.id, 'delivered')
  bill = update(input.orderId, bill.checkoutRevision, {
    fulfillment: [{ lineId: bill.items[0].id, status: 'Delivered' }],
  })
  assert.equal(bill.status, 'Delivered')
  const oldId = bill.items[0].id
  const swap = correction(input, bill, {
    items: [{ id: oldId, stockId: `fc_fab:${physical}`, size: 'M', qty: 1, price: 250 }],
  })
  const swapped = edit(swap)
  assert.equal(swapped.status, 'Delivered')
  assert.equal(swapped.items[0].status, 'Delivered')
  assert.deepEqual(swapped.qualityChecks, bill.qualityChecks)
  assert.deepEqual(swapped.garments[0].sentToTailor, bill.garments[0].sentToTailor)
  assert.equal(swapped.garments[0].materialLineId, oldId)
  assert.equal(swapped.garments[0].fabricName, 'Test outfit')
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
  assert.equal(value(`(select (data->'stockBreakdown'->>'M')::numeric from fc_fabrics where id='${physical}')`), 4)
  assert.equal(value(`(select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit')`), 5)
  assert.deepEqual(edit(swap), swapped)
  const resized = edit(correction(input, swapped, { items: [{ ...swapped.items[0], size: 'L' }] }))
  assert.equal(resized.status, 'Delivered')
  assert.equal(resized.items[0].size, 'L')
  assert.equal(value(`(select (data->'stockBreakdown'->>'M')::numeric from fc_fabrics where id='${physical}')`), 4)
  assert.equal(value(`(select (data->'stockBreakdown'->>'L')::numeric from fc_fabrics where id='${physical}')`), 1)
  const newId = randomUUID()
  const moved = edit(correction(input, resized, {
    items: [{ id: newId, stockId: `fc_fab:${piece}`, qty: 1, price: 250 }],
    garments: [{ ...resized.garments[0], materialLineId: newId }],
  }))
  assert.equal(moved.garments[0].materialLineId, newId)
  assert.equal(moved.garments[0].fabricName, 'Dupatta')
  assert.equal(moved.garments[0].status, 'Delivered')
  assert.equal(moved.items[0].status, 'Pending')
  assert.deepEqual(moved.qualityChecks, bill.qualityChecks)
  assert.deepEqual(moved.garments[0].sentToTailor, bill.garments[0].sentToTailor)
  assert.equal(value(`(select (data->'stockBreakdown'->>'L')::numeric from fc_fabrics where id='${physical}')`), 1)
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 3)
  const beforeCancel = sql(`select jsonb_build_object('branch',(select jsonb_agg(data order by id) from fc_fabrics),
    'shared',(select "stockBreakdown" from fabrics where id='outfit'));`)
  const cancelled = update(input.orderId, moved.checkoutRevision, {
    action: 'cancel', reason: 'Completed work retained', stockReturned: false, refundConfirmed: true,
  })
  assert.equal(cancelled.refundedAmount, 600)
  assert.deepEqual(cancelled.qualityChecks, bill.qualityChecks)
  assert.equal(sql(`select jsonb_build_object('branch',(select jsonb_agg(data order by id) from fc_fabrics),
    'shared',(select "stockBreakdown" from fabrics where id='outfit'));`), beforeCancel)
})

test('completed correction explicitly returns unused replaced material without resetting proof', () => {
  const attached = job()
  const input = basket({ items: [line({ jobs: [attached] })], advancePaid: 600 })
  let bill = checkout(input)
  bill = qc(input.orderId, bill, attached.id, 'received')
  bill = qc(input.orderId, bill, attached.id, 'trial')
  bill = qc(input.orderId, bill, attached.id, 'delivered')
  bill = update(input.orderId, bill.checkoutRevision, {
    fulfillment: [{ lineId: bill.items[0].id, status: 'Delivered' }],
  })
  const corrected = edit(correction(input, bill, {
    items: [{ id: bill.items[0].id, stockId: `fc_fab:${piece}`, qty: 1, price: 250 }],
    physicallyReturnedLineIds: [bill.items[0].id],
  }))
  assert.equal(corrected.status, 'Delivered')
  assert.deepEqual(corrected.qualityChecks, bill.qualityChecks)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 10)
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 3)
  assert.equal(corrected.lastCorrection.stockDispositions[0].physicallyReturned, true)
})

test('stock correction reduce then increase sells only added quantity and cancellation cannot return discarded consumption', () => {
  const input = basket({ items: [line({ qty: 3 })] })
  const initial = checkout(input)
  const reduced = edit(correction(input, initial, { items: [{ ...initial.items[0], qty: 1 }] }))
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7)
  const increased = edit(correction(input, reduced, { items: [{ ...reduced.items[0], qty: 2 }] }))
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 6)
  const consumption = () => value(`(select -sum(quantity_delta) from inventory_events where reference_id='${input.orderId}'
    and reference_type in ('offline_bill','offline_order_edit') and quantity_delta<0)`)
  assert.equal(consumption(), 4)
  const stock = sql(`select data from fc_fabrics where id='${fabric}';`)
  const repriced = edit(correction(input, increased, { items: [{ ...increased.items[0], price: 110 }] }))
  assert.equal(consumption(), 4)
  assert.equal(sql(`select data from fc_fabrics where id='${fabric}';`), stock)
  const cancelled = update(input.orderId, repriced.checkoutRevision, {
    action: 'cancel', reason: 'Only current two metres unused and returned', stockReturned: true, refundConfirmed: true,
  })
  assert.equal(cancelled.status, 'Cancelled')
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 8)
  assert.equal(consumption(), 4)
  assert.equal(value(`(select sum(quantity_delta) from inventory_events where reference_id='${input.orderId}'
    and reference_type='offline_order_edit' and event_type='return_received')`), 2)
})

test('completed orders permit corrections and explicit refund; added jobs remain pending without supplied proof', () => {
  const input = basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 1 })], advancePaid: 200 })
  const bill = checkout(input)
  assert.equal(bill.status, 'Paid')
  const request = correction(input, bill, { items: [{ ...bill.items[0], price: 150 }] })
  assert.throws(() => edit(request), /Confirm customer refund of 50/)
  assert.equal(value(`(select (data->>'totalBill')::numeric from offline_orders where id='${input.orderId}')`), 200)
  const corrected = edit({ ...request, refundConfirmed: true })
  assert.equal(corrected.advancePaid, 150)
  assert.equal(corrected.refundedAmount, 50)
  assert.equal(corrected.balanceDue, 0)
  const added = edit(correction(input, corrected, { garments: [job({ status: 'Delivered', sentToTailor: { forged: true }, qualityChecks: [{ forged: true }] })] }))
  assert.equal(added.garments[0].status, 'Pending')
  assert.equal(added.garments[0].sentToTailor, undefined)
  assert.equal(added.garments[0].qualityChecks, undefined)
  assert.equal(added.status, 'Taken')
})

test('failed swaps roll back physical returns, edits, customer writes and audit', () => {
  const input = basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 1 })] })
  const bill = checkout(input)
  const request = correction(input, bill, { physicallyReturnedLineIds: [bill.items[0].id],
    items: [{ id: bill.items[0].id, stockId: `fc_fab:${physical}`, size: 'L', qty: 1, price: 500 }] })
  const before = sql(`select jsonb_build_object('order',(select data from offline_orders where id='${input.orderId}'),
    'stock',(select data from fc_fabrics where id='${piece}'),'events',(select jsonb_agg(to_jsonb(e)) from inventory_events e));`)
  assert.throws(() => edit(request), /unavailable stock quantity/)
  assert.equal(sql(`select jsonb_build_object('order',(select data from offline_orders where id='${input.orderId}'),
    'stock',(select data from fc_fabrics where id='${piece}'),'events',(select jsonb_agg(to_jsonb(e)) from inventory_events e));`), before)
  assert.equal(value(`(select count(*) from offline_order_changes where request_id='${request.requestId}')`), 0)
  assert.throws(() => edit(correction(input, bill, { advancePaid: 0 })), /paid amount are not editable/)
  for (const role of ['tailor', 'fc', 'staff', 'employee']) assert.throws(() => edit(correction(input, bill), role), /Only administrators/)
})

test('saved discount preservation keeps expired offer and authorized manual snapshot exact; new selections revalidate', () => {
  sql('truncate offline_discount_offers;')
  const offer = { name: 'Old offer', code: 'OLD', kind: 'percent', value: 10, audience: 'all', minOrders: 0,
    minSpend: 0, inactiveDays: 90, minSubtotal: 0, maxDiscount: null, startsAt: null, endsAt: null, active: true, storeIds: ['fc'] }
  sql(`insert into offline_discount_offers(data) values(${quote(offer)});`)
  const input = basket({ discountSelection: { code: 'OLD', manual: { kind: 'fixed', value: 20, reason: 'Owner approval' } } })
  const bill = checkout(input)
  assert.equal(bill.discountTotal, 45)
  sql(`update offline_discount_offers set data=data || '{"active":false}';`)
  const request = correction(input, bill, { items: [{ ...bill.items[0], price: 110 }],
    preserveDiscount: true, discountSelection: input.discountSelection, expectedTotal: 230 })
  const preserved = edit(request)
  assert.equal(preserved.totalBill, 230)
  assert.equal(preserved.discountTotal, 45)
  assert.deepEqual(preserved.discount, bill.discount)
  assert.throws(() => edit(correction(input, preserved, {
    items: [{ ...preserved.items[0], price: 10 }], preserveDiscount: true,
  })), /Saved discount exceeds/)
  assert.throws(() => edit(correction(input, preserved, {
    preserveDiscount: false, discountSelection: input.discountSelection,
  })), /invalid, inactive/)
  const changed = edit(correction(input, preserved, {
    preserveDiscount: false, discountSelection: { manual: { kind: 'fixed', value: 20, reason: 'New discount' } },
  }))
  assert.equal(changed.discountTotal, 20)
  const cleared = edit(correction(input, changed, { preserveDiscount: false, discountSelection: {}, expectedTotal: 275 }))
  assert.equal(cleared.discountTotal, 0)
  assert.equal(cleared.totalBill, 275)
})

test('concurrent edit retries deduct once; different stale edits serialize; cancelled corrections stay locked', async () => {
  const input = basket({ items: [line({ stockId: `fc_fab:${physical}`, size: 'M', qty: 1 })] })
  const bill = checkout(input)
  const request = correction(input, bill, { items: [{ ...bill.items[0], qty: 2 }] })
  const statement = `select edit_unified_offline_order(${quote(request)},'Test cashier','owner');`
  const run = text => exec('psql', [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', text])
  const [a, b] = await Promise.all([run(statement), run(statement)])
  assert.deepEqual(JSON.parse(a.stdout), JSON.parse(b.stdout))
  const saved = JSON.parse(a.stdout)
  assert.equal(value(`(select (data->'stockBreakdown'->>'M')::numeric from fc_fabrics where id='${physical}')`), 3)
  assert.equal(value(`(select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit')`), 5)
  const edits = [correction(input, saved, { notes: 'First' }), correction(input, saved, { notes: 'Second' })]
  const outcomes = await Promise.allSettled(edits.map(body => run(`select edit_unified_offline_order(${quote(body)},'Test cashier','owner');`)))
  assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1)
  const latest = JSON.parse(sql(`select data from offline_orders where id='${input.orderId}';`))
  const cancelled = update(input.orderId, latest.checkoutRevision, { action: 'cancel', reason: 'No physical stock returned', stockReturned: false, refundConfirmed: true })
  assert.throws(() => edit(correction(input, cancelled)), /Cancelled orders are read-only/)
  assert.equal(value(`(select (data->'stockBreakdown'->>'M')::numeric from fc_fabrics where id='${physical}')`), 3)
  assert.equal(value(`(select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit')`), 5)
})

test('manual tailor dispatch updates one job with audited actor/time, never stock or payment; retry is idempotent', () => {
  const input = basket({ items: [line({ jobs: [job(), job()] })], advancePaid: 100 })
  const bill = checkout(input)
  const snapshot = () => sql(`select jsonb_build_object(
    'stock',(select data from fc_fabrics where id='${fabric}'),
    'events',(select jsonb_agg(to_jsonb(e)) from inventory_events e where reference_id='${input.orderId}'));`)
  const before = snapshot()
  const request = { requestId: randomUUID(), orderId: input.orderId, expectedRevision: bill.checkoutRevision, action: 'send_to_tailor', jobId: bill.garments[0].id }
  const call = () => JSON.parse(sql(`select update_unified_offline_order_dispatch(${quote(request)},'Test cashier','fc');`))
  const sent = call()
  assert.equal(sent.garments[0].status, 'In progress')
  assert.equal(sent.garments[0].sentToTailor.sentBy, 'Test cashier')
  assert.ok(Number.isFinite(Date.parse(sent.garments[0].sentToTailor.sentAt)))
  assert.equal(sent.garments[1].status, 'Pending')
  assert.equal(sent.garments[1].sentToTailor, undefined)
  assert.equal(sent.advancePaid, 100)
  assert.equal(sent.balanceDue, bill.balanceDue)
  assert.equal(sent.checkoutRevision, bill.checkoutRevision + 1)
  assert.equal(sent.qualityChecks, undefined)
  assert.equal(snapshot(), before)
  assert.deepEqual(call(), sent)
  const audit = JSON.parse(sql(`select to_jsonb(c) from offline_order_changes c where request_id='${request.requestId}';`))
  assert.equal(audit.action, 'unified_send_to_tailor')
  assert.deepEqual(audit.before_data, bill)
  assert.deepEqual(audit.after_data, sent)
  const cached = JSON.parse(sql(`select list_data from offline_orders where id='${input.orderId}';`))
  assert.deepEqual(cached.garments[0].sentToTailor, sent.garments[0].sentToTailor)
  assert.throws(() => sql(`select update_unified_offline_order_dispatch(${quote({ ...request, jobId: sent.garments[1].id })},'Test cashier','fc');`), /Request ID belongs/)
  assert.throws(() => sql(`select update_unified_offline_order_dispatch(${quote({ ...request, requestId: randomUUID(), expectedRevision: sent.checkoutRevision })},'Test cashier','fc');`), /already sent/)
  assert.throws(() => sql(`select update_unified_offline_order_dispatch(${quote({ ...request, requestId: randomUUID(), jobId: sent.garments[1].id })},'Test cashier','fc');`), /Order changed/)
  const received = qc(input.orderId, sent, sent.garments[0].id, 'received')
  assert.deepEqual(received.garments[0].sentToTailor, sent.garments[0].sentToTailor)
  assert.equal(snapshot(), before)
})

test('dispatch refuses unconfirmed measurements, non-job IDs, unauthorized roles and extra mutations', () => {
  const input = basket({ items: [line()], customerJobs: [job({ measurementsConfirmed: false })] })
  const bill = checkout(input)
  const request = { requestId: randomUUID(), orderId: input.orderId, expectedRevision: bill.checkoutRevision, action: 'send_to_tailor', jobId: bill.garments[0].id }
  const call = (patch = {}, role = 'fc') => sql(`select update_unified_offline_order_dispatch(${quote({ ...request, ...patch })},'Test cashier','${role}');`)
  assert.throws(() => call(), /Confirmed manual measurements/)
  assert.throws(() => call({ jobId: input.items[0].id }), /Stitching job not found/)
  assert.throws(() => call({}, 'tailor'), /Offline checkout access/)
  assert.throws(() => call({ advancePaid: 100 }), /One stitching job/)
  assert.equal(value(`(select count(*) from offline_order_changes where request_id='${request.requestId}')`), 0)
  const persisted = JSON.parse(sql(`select data from offline_orders where id='${input.orderId}';`))
  assert.deepEqual(persisted, bill)
})

test('mixed stock/services bill snapshots actual prices, photos and one stock deduction', () => {
  const attached = job()
  const input = basket({ items: [
    line({ jobs: [attached], price: 1, imageUrl: 'forged' }),
    line({ stockId: `fc_fab:${piece}`, qty: 1, size: 'quantity' }),
    line({ stockId: `fc_fab:${physical}`, qty: 1, size: 'M' }),
  ], customerJobs: [job({ serviceCharge: 100, addonCharges: 0 })], advancePaid: 100 })
  const bill = checkout(input)
  assert.equal(bill.unifiedCheckout, true)
  assert.equal(bill.orderType, 'combined')
  assert.equal(bill.status, 'Taken')
  assert.equal(bill.materialTotal, 950)
  assert.equal(bill.totalServiceCharge, 400)
  assert.equal(bill.totalAddonCharges, 50)
  assert.equal(bill.totalBill, 1400)
  assert.equal(bill.balanceDue, 1300)
  const material = bill.items.find(item => item.stockId === `fc_fab:${fabric}`)
  assert.equal(material.price, 100)
  assert.equal(material.itemName, 'Cotton blue')
  assert.equal(material.fabricPhotoUrl, 'data:image/jpeg;base64,material')
  assert.equal(bill.garments[0].fabricId, null)
  assert.equal(bill.garments[0].materialLineId, input.items[0].id)
  assert.equal(bill.garments[0].fabricPhotoUrl, material.fabricPhotoUrl)
  assert.deepEqual(bill.garments[0].designPhotos, attached.designPhotos)
  assert.equal(bill.garments[0].quantity, 2)
  assert.equal(bill.dueDate, '2026-12-01')
  assert.equal(bill.checkoutRevision, 1)
  assert.equal(bill.fulfillment.length, 5)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
  assert.equal(value(`(select (data->'stockBreakdown'->>'M')::numeric from fc_fabrics where id='${physical}')`), 4)
  assert.equal(value(`(select ("stockBreakdown"->>'M')::numeric from fabrics where id='outfit')`), 5)
  assert.equal(value(`(select count(*) from inventory_events where reference_id='${input.orderId}' and quantity_delta<0)`), 3)
  const cached = JSON.parse(sql(`select list_data from offline_orders where id='${input.orderId}';`))
  assert.equal(cached.unifiedCheckout, true)
  assert.equal(cached.checkoutRevision, 1)
  assert.equal(cached.garments[0].designPhotos, undefined)
})

test('direct sales use Paid or Taken and service-only bills do not move inventory', () => {
  assert.equal(checkout(basket({ advancePaid: 250 })).status, 'Paid')
  const service = checkout(basket({ items: [], customerJobs: [job()], advancePaid: 100 }))
  assert.equal(service.orderType, 'combined')
  assert.equal(service.totalBill, 350)
  assert.equal(service.items.length, 0)
  assert.equal(service.garments[0].materialLineId, null)
  assert.equal(service.garments[0].fabricName, 'Customer fabric')
  assert.equal(value('(select count(*) from offline_customers)'), 1)
})

test('customer-fabric stitching saves fabric photos and length without stock or barcodes', () => {
  const photo = 'data:image/jpeg;base64,customerfabric'
  const input = basket({ items: [], customerJobs: [job({ customerFabricPhotos: [photo], customerFabricQty: '2.5 m' })] })
  const order = checkout(input)
  assert.equal(order.items.length, 0)
  assert.equal(order.garments[0].fabricName, 'Customer fabric · 2.5 m')
  assert.equal(order.garments[0].fabricSource, 'Customer')
  assert.equal(order.garments[0].fabricPhotoUrl, photo)
  assert.deepEqual(order.garments[0].customerFabricPhotos, [photo])
  assert.equal(value(`(select count(*) from inventory_events where reference_id='${input.orderId}')`), 0)
  const cached = JSON.parse(sql(`select list_data from offline_orders where id='${input.orderId}';`))
  assert.equal(cached.garments[0].customerFabricPhotos, undefined)
  assert.equal(cached.garments[0].fabricName, 'Customer fabric · 2.5 m')
  fail(basket({ items: [line({ jobs: [job({ customerFabricQty: '2 m' })] })] }), /only when the customer brings/)
  fail(basket({ items: [], customerJobs: [job({ customerFabricPhotos: Array(5).fill(photo) })] }), /Invalid job photos/)
  fail(basket({ items: [], customerJobs: [job({ customerFabricQty: 'x'.repeat(61) })] }), /short text/)
})

test('confirmed measurements sync to the customer with units; drafts and payment changes do not replace them', () => {
  const first = checkout(basket({ items: [], customerJobs: [job({ measurements: { Chest: '96', Waist: '', 'Tuck Point': '25' }, measurementUnit: 'cm' })] }))
  const customerId = first.customerId
  const readCustomer = () => JSON.parse(sql(`select data from offline_customers where id='${customerId}';`))
  const profile = readCustomer().latestMeasurementProfile
  assert.equal(profile.measurementUnit, 'cm')
  assert.equal(profile.orderId, first.id || sql(`select id from offline_orders limit 1;`))
  assert.deepEqual(profile.measurements, { Chest: '96', 'Tuck Point': '25' })
  const second = checkout(basket({ items: [], customerJobs: [job({ measurementsConfirmed: false, measurements: { Chest: '40' } })] }))
  assert.deepEqual(readCustomer().latestMeasurementProfile, profile)
  const changed = second.garments[0]
  const updated = update(second.id || sql(`select id from offline_orders where data->>'orderNumber'='${second.orderNumber}';`), second.checkoutRevision, {
    action: 'fulfillment', jobUpdates: [{ id: changed.id, measurements: { Chest: '40' }, measurementUnit: 'in', measurementsConfirmed: true }],
  })

  assert.equal(readCustomer().measurementProfilesByGarment.Kurta.measurementUnit, 'in')
  assert.equal(readCustomer().measurementsByGarment.Kurta.Chest, '40')
  assert.equal(readCustomer().latestMeasurementProfile.jobId, changed.id)
  const latest = readCustomer().latestMeasurementProfile
  update(profile.orderId, first.checkoutRevision, { action: 'payment', advancePaid: 10, paymentMode: 'Cash' })
  assert.deepEqual(readCustomer().latestMeasurementProfile, latest)
  assert.equal(updated.garments[0].measurements.Chest, '40')
})

test('measurement migration backfill restores confirmed profiles without changing orders or inventory', () => {
  const first = checkout(basket({ items: [], customerJobs: [job({ measurements: { Chest: '96' }, measurementUnit: 'cm' })] }))
  const second = checkout(basket({ items: [], customerJobs: [job({ type: 'Blouse', measurements: { Chest: '38' } })] }))
  sql(`update offline_customers set data=data-array['latestMeasurementProfile','measurementProfilesByGarment'];`)
  const before = sql(`select jsonb_agg(data order by id) from offline_orders;`)
  sql(`do $$ declare saved record; begin
    for saved in select data || jsonb_build_object('id',id) as data from offline_orders
      order by coalesce((data->>'updatedAt')::timestamptz,created_at),id
    loop perform sync_confirmed_customer_measurements(saved.data,null); end loop;
  end; $$;`)
  const data = JSON.parse(sql(`select data from offline_customers where id='${first.customerId}';`))
  assert.equal(data.measurementProfilesByGarment.Kurta.measurementUnit, 'cm')
  assert.equal(data.measurementProfilesByGarment.Blouse.measurementUnit, 'in')
  assert.equal(data.latestMeasurementProfile.garmentType, 'Blouse')
  assert.equal(data.latestMeasurementProfile.jobId, second.garments[0].id)
  assert.equal(sql(`select jsonb_agg(data order by id) from offline_orders;`), before)
  assert.equal(value(`(select count(*) from inventory_events)`), 0)
})

test('black Malai kurta and separate suit-set top/bottom jobs retain tailor material, designs, units and measurements', () => {
  sql(`update fc_fabrics set data=data || '{"name":"Black Malai Cotton"}' where id='${fabric}';
    update fc_fabrics set data=data || '{"name":"Maheshwari 3pc Suit Set","itemType":"Suit Set"}' where id='${piece}';`)
  const kurta = job({ quantity: 1, measurements: { 'Tuck Point': '10', 'Upper Chest': '36', Chest: '38', 'Cross Front': '14', Armhole: '17', Flare: '28' } })
  const top = job({ quantity: 1, type: 'Top', measurementUnit: 'cm', measurements: { Chest: '96', 'Top Length': '100' } })
  const bottom = job({ quantity: 1, type: 'Salwar', measurements: { 'Salwar Length': '40', Waist: '30', Hip: '40', Bottom: '14' } })
  const input = basket({ items: [line({ jobs: [kurta] }), line({ stockId: `fc_fab:${piece}`, qty: 1, size: 'quantity', jobs: [top, bottom] })] })
  const bill = checkout(input)
  assert.equal(bill.items.length, 2)
  assert.equal(bill.garments.length, 3)
  for (const [index, original] of [kurta, top, bottom].entries()) {
    const saved = bill.garments[index]
    assert.equal(saved.materialLineId, input.items[index === 0 ? 0 : 1].id)
    assert.equal(saved.fabricName, index === 0 ? 'Black Malai Cotton' : 'Maheshwari 3pc Suit Set')
    assert.deepEqual(saved.designPhotos, original.designPhotos)
    assert.deepEqual(saved.measurementPhotos, original.measurementPhotos)
    assert.deepEqual(saved.measurements, original.measurements)
    assert.equal(saved.measurementUnit, original.measurementUnit)
  }
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 3)
  assert.equal(value(`(select count(*) from inventory_events where reference_id='${input.orderId}' and quantity_delta<0)`), 2)
})

test('idempotent equal requests preserve stock once; changed retries and reused order IDs fail', () => {
  const input = basket()
  const first = checkout(input)
  assert.deepEqual(checkout(input), first)
  fail({ ...input, advancePaid: 10 }, /different checkout/)
  fail({ ...input, requestId: randomUUID() }, /already exists/)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
})

test('eligible physical labels are selected without scanning; held/transit and other stores cannot be reidentified', () => {
  sql(`select create_inventory_unit('ON-RACK','outfit','Test outfit','outfit',null,'M',null,1,'piece','fc');
    select create_inventory_unit('HELD','outfit','Test outfit','outfit',null,'M',null,1,'piece','fc');
    select record_inventory_event('HELD','reserve');
    select create_inventory_unit('TRANSIT','outfit','Test outfit','outfit',null,'M',null,1,'piece','br');
    select record_inventory_event('TRANSIT','transfer_out');
    update fc_fabrics set data=data || '{"stockBreakdown":{"M":2}}' where id='${physical}';`)
  const bill = checkout(basket({ items: [line({ stockId: `fc_fab:${physical}`, size: 'M', qty: 1 })] }))
  assert.deepEqual(bill.items[0].barcodes, ['ON-RACK'])
  fail(basket({ items: [line({ stockId: `fc_fab:${physical}`, size: 'M', qty: 1 })] }), /held\/transit/)
  fail(basket({ items: [line({ stockId: `fc_fab:${physical}`, size: 'L', qty: 1 })] }), /unavailable/)
})

test('explicit labels enforce product/size/store and single use; historical aliases reconcile conservatively', () => {
  sql(`select create_inventory_unit('WRONG','outfit','Test outfit','outfit',null,'M',null,1,'piece','br');`)
  fail(basket({ items: [line({ stockId: `fc_fab:${physical}`, qty: 1, size: 'M', barcodes: ['WRONG'] })] }), /not available/)
  sql(`update fc_fabrics set data=data || '{"sourceFabricId":"legacy-fabric"}' where id='${fabric}';
    select create_inventory_unit('LEGACY-ROLL','fabric_roll','Cotton blue','legacy-fabric',null,null,null,10,'meter','fc');`)
  const bill = checkout(basket())
  assert.deepEqual(bill.items[0].barcodes, ['LEGACY-ROLL'])
  assert.equal(value(`(select count(*) from inventory_units where unit_type='fabric_roll')`), 1)
})

test('one material line can consume multiple existing rolls without creating or billing extra metres', () => {
  sql(`select create_inventory_unit('ROLL-A','fabric_roll','Cotton blue','${fabric}',null,null,null,4,'meter','fc');
    select create_inventory_unit('ROLL-B','fabric_roll','Cotton blue','${fabric}',null,null,null,6,'meter','fc');`)
  const input = basket({ items: [line({ qty: 8, jobs: [job()] })] })
  const bill = checkout(input)
  assert.equal(bill.items.length, 1)
  assert.equal(bill.items[0].qty, 8)
  assert.equal(bill.items[0].allocations.length, 2)
  assert.equal(bill.totalBill, 1150)
  assert.equal(value(`(select sum(current_quantity) from inventory_units)`), 2)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 2)
  assert.equal(value(`(select count(*) from inventory_units)`), 2)
})

test('partially scanned pieces prefer pinned labels then allocate physical and reconciled balance exactly once', () => {
  sql(`select create_inventory_unit('PIECE1','other','Dupatta','${piece}',null,null,null,1,'piece','fc');
    select create_inventory_unit('PIECE2','other','Dupatta','${piece}',null,null,null,1,'piece','fc');`)
  const input = basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 3, barcodes: ['PIECE1'] })] })
  const bill = checkout(input)
  assert.equal(bill.items[0].barcodes.length, 3)
  assert.deepEqual(bill.items[0].barcodes.slice(0, 2), ['PIECE1', 'PIECE2'])
  assert.equal(bill.totalBill, 600)
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 1)
  assert.deepEqual(checkout(input), bill)
  assert.equal(value(`(select count(*) from inventory_events where reference_id='${input.orderId}' and quantity_delta<0)`), 3)
})

test('partially scanned fabric fills remaining metres from eligible rolls and reconciled balance', () => {
  sql(`select create_inventory_unit('PINNED-2M','fabric_roll','Cotton blue','${fabric}',null,null,null,2,'meter','fc');
    select create_inventory_unit('AUTO-2M','fabric_roll','Cotton blue','${fabric}',null,null,null,2,'meter','fc');`)
  const input = basket({ items: [line({ qty: 5, barcodes: ['PINNED-2M'] })] })
  const bill = checkout(input)
  assert.deepEqual(bill.items[0].allocations.slice(0, 2), [
    { barcode: 'PINNED-2M', qty: 2 }, { barcode: 'AUTO-2M', qty: 2 },
  ])
  assert.equal(bill.items[0].allocations[2].qty, 1)
  assert.equal(bill.totalBill, 500)
  assert.deepEqual(checkout(input), bill)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 5)
})

test('partial entry never ignores stale held labels, duplicate labels, or oversupplied pieces', () => {
  sql(`select create_inventory_unit('HELD-PIECE','other','Dupatta','${piece}',null,null,null,1,'piece','fc');
    select record_inventory_event('HELD-PIECE','reserve');
    select create_inventory_unit('AVAILABLE-PIECE','other','Dupatta','${piece}',null,null,null,1,'piece','fc');`)
  fail(basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 3, barcodes: ['HELD-PIECE'] })] }), /not available/)
  fail(basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 3, barcodes: ['AVAILABLE-PIECE', 'AVAILABLE-PIECE'] })] }), /Duplicate supplied/)
  sql(`select create_inventory_unit('AVAILABLE-PIECE2','other','Dupatta','${piece}',null,null,null,1,'piece','fc');`)
  fail(basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 1, barcodes: ['AVAILABLE-PIECE', 'AVAILABLE-PIECE2'] })] }), /Too many/)
  assert.equal(value(`(select count(*) from offline_orders)`), 0)
  assert.equal(value(`(select count(*) from inventory_units)`), 3)
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 4)
})

test('no-size historical labels normalize identity without adding quantity, and BR stock is scoped', () => {
  sql(`select create_inventory_unit('NO-SIZE','other','Dupatta','${piece}',null,'quantity',null,1,'piece','fc');
    insert into fc_fabrics(id,store_id,data) values('10000000-0000-4000-8000-000000000003','br',
      '{"name":"BR Saree","itemType":"Saree","stockBreakdown":{"quantity":2},"sellingPrice":900}');
    select create_inventory_unit('BR-NULL-SIZE','other','BR Saree','10000000-0000-4000-8000-000000000003',null,null,null,1,'piece','br');`)
  const fc = checkout(basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 1, size: 'quantity' })] }))
  assert.deepEqual(fc.items[0].barcodes, ['NO-SIZE'])
  const br = checkout(basket({ storeId: 'br', items: [line({
    stockId: 'fc_fab:10000000-0000-4000-8000-000000000003', qty: 1, size: 'quantity',
  })], advancePaid: 900 }))
  assert.equal(br.status, 'Paid')
  assert.equal(br.storeId, 'br')
  assert.deepEqual(br.items[0].barcodes, ['BR-NULL-SIZE'])
  assert.equal(value(`(select count(*) from inventory_events where reference_type='unified_identity_reconciliation')`), 2)
})

test('failed jobs, pricing, discount and overpayment roll back identities, counters, customer and stock', () => {
  for (const invalid of [
    basket({ customerJobs: [job({ dueDate: '2026-02-30' })] }),
    basket({ customerJobs: [job({ serviceCharge: -1 })] }),
    basket({ customerJobs: [job({ measurementsConfirmed: true, measurements: {} })] }),
    basket({ discountSelection: { code: 'INVALID' } }),
    basket({ advancePaid: 1000 }),
    basket({ expectedTotal: 249 }),
  ]) fail(invalid)
  assert.equal(value('(select count(*) from inventory_units)'), 0)
  assert.equal(value('(select count(*) from offline_orders)'), 0)
  assert.equal(value('(select count(*) from offline_customers)'), 0)
  assert.equal(value('(select count(*) from offline_store_bill_counters)'), 0)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 10)
  sql(`update fc_fabrics set data=data || '{"sellingPrice":0}' where id='${fabric}';`)
  fail(basket(), /selling price/)
  assert.equal(value('(select count(*) from inventory_units)'), 0)
})

test('scope, roles, duplicate IDs and invalid quantities are rejected', () => {
  fail(basket(), /access required/, 'franchise')
  fail(basket({ storeId: 'br' }), /selected store/)
  fail(basket({ items: [line({ qty: 11 })] }), /unavailable/)
  fail(basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 0.5 })] }), /quantity/)
  const repeated = randomUUID()
  fail(basket({ items: [line({ id: repeated, jobs: [job({ id: repeated })] })] }), /unique/)
  fail(basket({ items: [line(), line()] }), /duplicate/)
  assert.equal(sql(`select has_function_privilege('authenticated','public.unified_offline_checkout(jsonb,text,text)','execute');`), 'f')
  assert.equal(sql(`select has_function_privilege('service_role','public.unified_checkout_labels(jsonb,text,text)','execute');`), 'f')
})

test('discounts include material and job totals, but do not change quantity metadata or stock', () => {
  const bill = checkout(basket({ customerJobs: [job()], discountSelection: { manual: { kind: 'percent', value: 10, reason: 'Approved' } } }))
  assert.equal(bill.subtotal, 600)
  assert.equal(bill.discountTotal, 60)
  assert.equal(bill.totalBill, 540)
  fail(basket({ discountSelection: { manual: { kind: 'fixed', value: 10, reason: 'No authority' } } }), /Only owners/, 'staff')
})

test('measurement completion and per-line fulfillment never reprice or deduct; payment and revision gates', () => {
  const attached = job({ measurements: {}, measurementsConfirmed: false })
  const input = basket({ items: [line({ jobs: [attached] })] })
  const first = checkout(input)
  assert.throws(() => update(input.orderId, first.updatedAt, { fulfillment: [{ lineId: attached.id, status: 'In progress' }] }), /Confirmed/)
  const measured = update(input.orderId, first.updatedAt, { action: 'fulfillment',
    jobUpdates: [{ id: attached.id, measurements: { chest: '96' }, measurementUnit: 'cm', measurementsConfirmed: true }],
    fulfillment: [{ lineId: attached.id, status: 'In progress' }] })
  assert.equal(measured.garments[0].status, 'In progress')
  assert.equal(measured.garments[0].measurementUnit, 'cm')
  assert.equal(measured.garments[0].materialLineId, input.items[0].id)
  assert.equal(measured.totalBill, 600)
  assert.throws(() => update(input.orderId, first.updatedAt, { action: 'payment', advancePaid: 600, paymentMode: 'UPI' }), /changed/)
  const received = qc(input.orderId, measured, attached.id, 'received')
  const trial = qc(input.orderId, received, attached.id, 'trial')
  assert.throws(() => qc(input.orderId, trial, attached.id, 'delivered'), /payment/)
  const paid = update(input.orderId, trial.updatedAt, { action: 'payment', advancePaid: 600, paymentMode: 'UPI' }, 'staff')
  assert.equal(paid.balanceDue, 0)
  const jobDelivered = qc(input.orderId, paid, attached.id, 'delivered')
  const delivered = update(input.orderId, jobDelivered.updatedAt, { fulfillment: [
    { lineId: input.items[0].id, status: 'Delivered' },
  ] })
  assert.equal(delivered.status, 'Delivered')
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
  assert.equal(value(`(select count(*) from inventory_events where reference_id='${input.orderId}' and quantity_delta<0)`), 1)
})

test('stage QC enforces photos, sequence, trial skip reason, payment, revision and retry safety without moving stock', () => {
  const attached = job()
  const input = basket({ items: [line({ jobs: [attached] })] })
  let bill = checkout(input)
  const beforeEvents = value(`count(*) from inventory_events`)
  assert.throws(() => update(input.orderId, bill.checkoutRevision, { fulfillment: [{ lineId: attached.id, status: 'Ready' }] }), /QC photo/)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'trial'), /earlier QC/)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'received', { photos: [] }), /photo required/)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'received', { photos: ['not-an-image'] }), /Invalid QC photo/)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'received', { photos: [], skipReason: 'skip' }), /Only trial/)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'received', { photos: Array(5).fill('data:image/jpeg;base64,YQ==') }), /photo required/)
  const request = { requestId: randomUUID(), orderId: input.orderId, expectedRevision: bill.checkoutRevision,
    action: 'fulfillment', qualityCheck: { jobId: attached.id, stage: 'received', photos: ['data:image/jpeg;base64,YQ=='], skipReason: '' },
    fulfillment: [{ lineId: attached.id, status: 'Ready' }] }
  const call = () => JSON.parse(sql(`select update_unified_offline_order_quality(${quote(request)},'Test cashier','fc');`))
  bill = call()
  assert.deepEqual(call(), bill)
  assert.equal(bill.qualityChecks[attached.id].received.completedBy, 'Test cashier')
  assert.equal(bill.qualityChecks[attached.id].received.photos.length, 1)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'received'), /already completed/)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'delivered'), /earlier QC/)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'trial', { photos: [], skipReason: '   ' }), /photo required/)
  bill = qc(input.orderId, bill, attached.id, 'trial', { photos: [], skipReason: 'Customer declined fitting' })
  assert.equal(bill.qualityChecks[attached.id].trial.skipReason, 'Customer declined fitting')
  assert.equal(bill.qualityChecks[attached.id].trial.photos.length, 0)
  assert.throws(() => qc(input.orderId, bill, attached.id, 'delivered'), /payment/)
  bill = update(input.orderId, bill.checkoutRevision, { action: 'payment', advancePaid: bill.totalBill, paymentMode: 'Cash' })
  bill = qc(input.orderId, bill, attached.id, 'delivered')
  const cached = JSON.parse(sql(`select list_data from offline_orders where id='${input.orderId}';`))
  assert.equal(cached.qualityChecks[attached.id].received.photos, undefined)
  assert.equal(cached.qualityChecks[attached.id].received.photoCount, 1)
  assert.equal(bill.totalBill, 600)
  assert.equal(value(`count(*) from inventory_events`), beforeEvents)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
})

test('old Ready and Delivered jobs keep prior stages without fabricated photos', () => {
  for (const status of ['Ready', 'Delivered']) {
    const attached = job()
    const input = basket({ items: [], customerJobs: [attached], advancePaid: 350 })
    let bill = checkout(input)
    sql(`begin; select set_config('poshakh.unified_order','${input.orderId}',true);
      update offline_orders set data=jsonb_set(data,'{garments,0,status}','"${status}"') where id='${input.orderId}'; commit;`)
    if (status === 'Ready') {
      assert.throws(() => update(input.orderId, bill.checkoutRevision, { fulfillment: [{ lineId: attached.id, status: 'Delivered' }] }), /Delivery QC photo/)
      bill = qc(input.orderId, bill, attached.id, 'delivered')
      assert.equal(bill.qualityChecks[attached.id].legacyCompleted, true)
      assert.equal(bill.qualityChecks[attached.id].received, undefined)
    } else {
      assert.throws(() => qc(input.orderId, bill, attached.id, 'delivered'), /already completed/)
    }
  }
})

test('payment/job update retries are stable and cannot smuggle charges or change original snapshots', () => {
  const input = basket({ customerJobs: [job()] })
  const first = checkout(input)
  const body = { requestId: randomUUID(), orderId: input.orderId, expectedRevision: first.updatedAt,
    action: 'payment', advancePaid: 600, paymentMode: 'Cash' }
  const call = () => JSON.parse(sql(`select update_unified_offline_order(${quote(body)},'Test cashier','owner');`))
  const paid = call()
  assert.deepEqual(call(), paid)
  assert.equal(paid.checkoutRevision, 2)
  assert.throws(() => update(input.orderId, paid.updatedAt, { jobUpdates: [{ id: input.customerJobs[0].id, serviceCharge: 1 }] }), /Only measurements/)
  assert.throws(() => sql(`select save_offline_order('${randomUUID()}','${input.orderId}','edit','{"notes":"bypass"}',${quote(paid.updatedAt)}#>>'{}','Test cashier','owner');`), /unified checkout|legacy editing/)
})

test('job references and measurements freeze after work starts at every progressed status', () => {
  for (const status of ['In progress', 'Ready', 'Delivered']) {
    const attached = job()
    const input = basket({ items: [], customerJobs: [attached], advancePaid: 350 })
    const initial = checkout(input)
    let progressed = update(input.orderId, initial.checkoutRevision, { fulfillment: [{ lineId: attached.id, status: 'In progress' }] })
    if (status !== 'In progress') progressed = qc(input.orderId, progressed, attached.id, 'received')
    if (status === 'Delivered') {
      progressed = qc(input.orderId, progressed, attached.id, 'trial')
      progressed = qc(input.orderId, progressed, attached.id, 'delivered')
    }
    const attempted = {
      id: attached.id, measurements: { chest: '44' }, measurementUnit: 'cm',
      measurementsConfirmed: true, instructions: 'Changed after starting',
      designPhotos: ['replacement-design'], measurementPhotos: ['replacement-measurement'],
    }
    assert.throws(() => update(input.orderId, progressed.checkoutRevision, { jobUpdates: [attempted] }), /read-only after work starts/)
    const persisted = JSON.parse(sql(`select data from offline_orders where id='${input.orderId}';`))
    assert.equal(persisted.checkoutRevision, progressed.checkoutRevision)
    assert.deepEqual(persisted.garments[0].measurements, attached.measurements)
    assert.deepEqual(persisted.garments[0].designPhotos, attached.designPhotos)
    assert.deepEqual(persisted.garments[0].measurementPhotos, attached.measurementPhotos)
    assert.equal(persisted.garments[0].instructions, attached.instructions)
  }
})

test('progressed material cannot be automatically returned even while its attached job remains Pending', () => {
  const attached = job()
  const input = basket({ items: [line({ jobs: [attached] })] })
  const initial = checkout(input)
  const progressed = update(input.orderId, initial.checkoutRevision, {
    fulfillment: [{ lineId: input.items[0].id, status: 'In progress' }],
  })
  assert.equal(progressed.garments[0].status, 'Pending')
  assert.throws(() => update(input.orderId, progressed.checkoutRevision, {
    action: 'cancel', reason: 'Potentially cut material', stockReturned: true, refundConfirmed: true,
  }), /Progressed material lines/)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
  assert.equal(value(`(select count(*) from inventory_events where reference_type='offline_cancellation')`), 0)
  const cancelled = update(input.orderId, progressed.checkoutRevision, {
    action: 'cancel', reason: 'Retain cut material', stockReturned: false, refundConfirmed: true,
  })
  assert.equal(cancelled.status, 'Cancelled')
  assert.equal(cancelled.stockReturned, false)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
})

test('numeric revision updates and direct cancellation support explicit restock with stale-request protection', () => {
  const input = basket({ items: [line({ stockId: `fc_fab:${piece}`, qty: 1 })], advancePaid: 200 })
  const bill = checkout(input)
  assert.equal(bill.checkoutRevision, 1)
  assert.throws(() => update(input.orderId, 0, { action: 'cancel', reason: 'Wrong', stockReturned: true, refundConfirmed: true }), /changed/)
  const cancelled = update(input.orderId, 1, { action: 'cancel', reason: 'Uncut return', stockReturned: true, refundConfirmed: true })
  assert.equal(cancelled.status, 'Cancelled')
  assert.equal(value(`(select (data->>'quantity')::numeric from fc_fabrics where id='${piece}')`), 4)
})

test('explicit sellable return can restore wholly unstarted work, while service-only cancellation has no inventory movement', () => {
  const pending = basket({ items: [line({ jobs: [job()] })] })
  const bill = checkout(pending)
  const cancelled = update(pending.orderId, bill.checkoutRevision, { action: 'cancel',
    reason: 'Uncut material returned', stockReturned: true, refundConfirmed: true })
  assert.equal(cancelled.status, 'Cancelled')
  assert.equal(cancelled.stockReturned, true)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 10)
  const service = basket({ items: [], customerJobs: [job()] })
  const serviceBill = checkout(service)
  const result = update(service.orderId, serviceBill.checkoutRevision, { action: 'cancel',
    reason: 'No work started', stockReturned: true, refundConfirmed: true })
  assert.equal(result.status, 'Cancelled')
  assert.equal(result.stockDisposition, 'No stock items on this bill')
})

test('cancelled work retains stock; legacy cancellation still requires returned stock', () => {
  const input = basket({ customerJobs: [job()], advancePaid: 10 })
  let first = checkout(input)
  first = update(input.orderId, first.checkoutRevision, { fulfillment: [{ lineId: input.customerJobs[0].id, status: 'In progress' }] })
  assert.throws(() => update(input.orderId, first.updatedAt, { action: 'cancel', reason: 'Cancel', stockReturned: true, refundConfirmed: true }), /manual stock/)
  assert.throws(() => update(input.orderId, first.updatedAt, { action: 'cancel', reason: 'Cancel', stockReturned: false, refundConfirmed: true }, 'staff'), /administrators/)
  const cancelled = update(input.orderId, first.updatedAt, { action: 'cancel', reason: 'Cut material', stockReturned: false, refundConfirmed: true })
  assert.equal(cancelled.status, 'Cancelled')
  assert.equal(cancelled.stockReturned, false)
  assert.equal(cancelled.refundedAmount, 10)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 7.5)
  assert.equal(value(`(select count(*) from inventory_events where reference_type='offline_cancellation')`), 0)
  sql(`insert into offline_orders(id,data) values('historical','{"status":"Taken","storeId":"fc","createdAt":"2026-01-01","customerName":"Old","advancePaid":0}');`)
  assert.throws(() => sql(`select cancel_offline_order('${randomUUID()}','historical','2026-01-01','Cancel',false,true,'Admin','owner');`), /sellable stock/)
})

test('concurrent retries/overselling serialize and deduct exactly once', async () => {
  const input = basket({ items: [line({ qty: 8 })] })
  const statement = `select unified_offline_checkout(${quote(input)},'Test cashier','owner');`
  const run = text => exec('psql', [process.env.TEST_DATABASE_URL, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1', '-c', text])
  const [a, b] = await Promise.all([run(statement), run(statement)])
  assert.deepEqual(JSON.parse(a.stdout), JSON.parse(b.stdout))
  const next = [basket({ items: [line({ qty: 2 })] }), basket({ items: [line({ qty: 2 })] })]
  const outcomes = await Promise.allSettled(next.map(body => run(`select unified_offline_checkout(${quote(body)},'Test cashier','owner');`)))
  assert.equal(outcomes.filter(item => item.status === 'fulfilled').length, 1)
  assert.equal(value(`(select (data->>'stockMeters')::numeric from fc_fabrics where id='${fabric}')`), 0)
})

test('canonical branch aliases also work with a UUID-typed fabrics primary key', () => {
  const id = randomUUID()
  const body = basket({ items: [line({ stockId: `fc_fab:${physical}`, size: 'M', qty: 1 })] })
  const result = sql(`begin; drop view tailor_myntra_dispatch_queue cascade; truncate fabrics; alter table fabrics alter column id type uuid using gen_random_uuid();
    insert into fabrics(id,name,type,"sellingPrice","stockBreakdown") values('${id}','UUID outfit','outfit',500,'{"M":1}');
    update fc_fabrics set data=data || jsonb_build_object('sourceFabricId','${id}') where id='${physical}';
    select unified_offline_checkout(${quote(body)},'Test cashier','owner'); rollback;`)
  const bill = JSON.parse(result.split('\n').find(row => row.startsWith('{')))
  assert.equal(bill.items[0].productId, physical)
  assert.equal(bill.totalBill, 500)
})

test('mixed checkout supports arbitrary legacy text branch IDs and partially scanned identities', () => {
  const legacyId = 'firebase-branch_fabric-legacy'
  const input = basket({ items: [
    line({ stockId: `fc_fab:${legacyId}`, qty: 5, barcodes: ['LEGACY-PINNED'], jobs: [job()] }),
    line({ stockId: `fc_fab:${physical}`, size: 'M', qty: 1 }),
  ], customerJobs: [job({ serviceCharge: 100, addonCharges: 0 })] })
  const result = sql(`begin;
    alter table fc_fabrics alter column id drop default;
    alter table fc_fabrics alter column id type text using id::text;
    insert into fc_fabrics(id,store_id,data) values('${legacyId}','fc',
      '{"name":"Legacy cotton","itemType":"Fabric","stockMeters":8,"sellingPrice":100,"imageUrl":"legacy-photo"}');
    select create_inventory_unit('LEGACY-PINNED','fabric_roll','Legacy cotton','${legacyId}',null,null,null,2,'meter','fc');
    select unified_offline_checkout(${quote(input)},'Test cashier','owner');
    select jsonb_build_object('remaining',(data->>'stockMeters')::numeric) from fc_fabrics where id='${legacyId}';
    select unified_offline_checkout(${quote(input)},'Test cashier','owner');
    rollback;`)
  const rows = result.split('\n').filter(row => row.startsWith('{')).map(row => JSON.parse(row))
  const bill = rows.find(row => row.unifiedCheckout)
  const material = bill.items.find(item => item.stockId === `fc_fab:${legacyId}`)
  assert.equal(material.productId, legacyId)
  assert.equal(material.allocations[0].barcode, 'LEGACY-PINNED')
  assert.equal(material.allocations[0].qty, 2)
  assert.equal(material.allocations[1].qty, 3)
  assert.equal(material.fabricPhotoUrl, 'legacy-photo')
  assert.equal(bill.totalBill, 1450)
  assert.equal(bill.garments.find(item => item.materialLineId === input.items[0].id).fabricId, null)
  assert.equal(rows.find(row => row.remaining !== undefined).remaining, 3)
  assert.deepEqual(rows.filter(row => row.unifiedCheckout), [bill, bill])
})

function api(user = { role: 'fc', name: 'Cashier' }, failure, storeId = 'fc') {
  const calls = []
  const client = {
    rpc: async (name, args) => { calls.push({ name, args }); return failure || { data: { updatedAt: 'revision', unifiedCheckout: true }, error: null } },
    from: table => ({
      select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { storeId }, error: null }) }) }),
      insert: async () => ({ error: null }),
    }),
  }
  const compiled = ts.transpileModule(readFileSync('src/app/api/fc/checkout/route.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  const previous = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    new Function('require', 'module', 'exports', compiled)(name => {
      if (name === '@supabase/supabase-js') return { createClient: () => client }
      if (name === '@/lib/server-auth') return { getSessionUser: () => user }
      return (appModule(name) || require(name))
    }, module, module.exports)
  } finally {
    for (const [index, key] of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].entries()) {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    }
  }
  return { ...module.exports, calls }
}
const request = body => ({ text: async () => JSON.stringify(body), headers: { get: () => null } })
test('API correction validates contract, normalizes optional customer and restricts full edits to admin/owner', async () => {
  const input = basket()
  const bill = checkout(input)
  const body = correction(input, bill, { preserveDiscount: true, notes: 'Customer notes' })
  delete body.customerId
  const success = api({ role: 'owner', name: 'Owner' })
  const response = await success.PATCH(request(body))
  assert.equal(response.status, 200)
  assert.equal(success.calls[0].name, 'edit_unified_offline_order')
  assert.equal(success.calls[0].args.p_request.customerId, '')
  assert.equal(success.calls[0].args.p_role, 'owner')
  assert.equal(success.calls[0].args.p_request.preserveDiscount, true)
  assert.equal((await api(null).PATCH(request(body))).status, 401)
  assert.equal((await success.PATCH(request({ ...body, reason: '' }))).status, 400)
  assert.equal((await success.PATCH(request({ ...body, refundConfirmed: null }))).status, 400)
  assert.equal((await success.PATCH(request({ ...body, notes: 'x'.repeat(2001) }))).status, 400)
  assert.equal((await success.PATCH(request({ ...body, physicallyReturnedLineIds: null }))).status, 400)
  const team = { role: 'fc', name: 'Cashier', teamRole: 'staff', storeId: 'fc' }
  const forbidden = api(team, undefined, 'br')
  assert.equal((await forbidden.PATCH(request(body))).status, 403)
  assert.deepEqual(forbidden.calls, [])
  for (const role of ['fc', 'staff', 'employee']) {
    const restricted = api({ role, name: 'Team' })
    assert.equal((await restricted.PATCH(request(body))).status, 403)
    assert.deepEqual(restricted.calls, [])
  }
  const unavailable = api({ role: 'admin', name: 'Admin' }, { data: null, error: { code: 'PGRST202', message: 'Missing' } })
  assert.equal((await unavailable.PATCH(request(body))).status, 503)
})
test('API authenticates before calling RPC, never success-falls-back, and forwards trusted role', async () => {
  const input = basket()
  const unauth = api(null)
  assert.equal((await unauth.POST(request(input))).status, 401)
  assert.deepEqual(unauth.calls, [])
  assert.equal((await api({ role: 'franchise', name: 'No' }).POST(request(input))).status, 403)
  const failed = api(undefined, { data: null, error: { code: 'P0001', message: 'Unavailable stock' } })
  assert.equal((await failed.POST(request(input))).status, 409)
  const missing = api(undefined, { data: null, error: { code: 'PGRST202', message: 'Missing RPC' } })
  assert.equal((await missing.POST(request(input))).status, 503)
  const success = api()
  const response = await success.POST(request({ ...input, role: 'owner' }))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).order.id, input.orderId)
  assert.equal(success.calls[0].args.p_role, 'fc')
  assert.equal(success.calls[0].name, 'unified_offline_checkout')
  const patch = await success.PATCH(request({ requestId: randomUUID(), orderId: input.orderId, expectedRevision: 'revision', action: 'payment', advancePaid: 1, paymentMode: 'Cash' }))
  assert.equal(patch.status, 200)
  assert.equal(success.calls[1].name, 'update_unified_offline_order_quality')
  const sentRequest = { requestId: randomUUID(), orderId: input.orderId, expectedRevision: 'revision', action: 'send_to_tailor', jobId: randomUUID() }
  assert.equal((await success.PATCH(request(sentRequest))).status, 200)
  assert.equal(success.calls[2].name, 'update_unified_offline_order_dispatch')
  assert.equal((await success.PATCH(request({ ...sentRequest, jobId: 'not-a-job' }))).status, 400)
  assert.equal((await success.POST({ text: async () => 'x', headers: { get: () => '20000000' } })).status, 413)
  let cancelled = false
  const huge = { headers: { get: () => null }, body: { getReader: () => ({
    read: async () => ({ done: false, value: new Uint8Array(16 * 1024 * 1024 + 1) }),
    cancel: async () => { cancelled = true },
  }) } }
  assert.equal((await success.POST(huge)).status, 413)
  assert.equal(cancelled, true)
})
