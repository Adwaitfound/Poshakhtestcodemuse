import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { production, reset, sql, value, write } from './tailor-db.mjs'

beforeEach(reset)

test('fabric issue, QC receipt, cost snapshot and repeated approval are idempotent', () => {
  sql(`update fabrics set "actualCostPerMeter"=0 where id='fabric';`)
  const submitted = write('batch', production())
  assert.equal(value('"currentLength" from fabrics where id=\'fabric\''), 95)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 5)
  assert.equal(submitted.costSnapshot.totalCostPerPiece, 500)
  write('batch', production())
  sql(`update fabrics set "costPerMeter"=900 where id='fabric';`)
  const approved = write('batch', { qcStatus: 'approved' }, true)
  assert.equal(approved.costSnapshot.totalCostPerPiece, 500)
  write('batch', { qcStatus: 'approved' }, true)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 7)
  assert.equal(value('count(*) from inventory_units'), 2)
  assert.equal(value('count(*) from tailor_stock_events'), 2)
  assert.equal(sql(`select "currentStage" from production_line;`), 'ready_to_sell')
  assert.equal(value('"totalReceivedPieces" from production_batches'), 2)
})

test('cutting and stitching share fabric, handoff and combined labour cost', () => {
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','task','{"product":"Test outfit","productId":"outfit","platform":"Myntra","orderNumber":"MY-1","workType":"Cut","pieceRate":120,"status":"pending","size":"M","quantity":2}');`)
  const cutStart = JSON.parse(sql(`select tailor_start_live('00000000-0000-4000-8000-000000000301','[{"productId":"outfit","platform":"Myntra","orderNumber":"MY-1","workType":"Cut","pieceRate":120,"actualFabricUsed":5,"selections":[{"taskId":"task","quantity":2}]}]'::jsonb,'Sajid','Test admin','admin');`))
  const cutBatch = cutStart.groups[0].batchId
  write('cut', production({ platform: 'Myntra', orderNumber: 'MY-1', workType: 'Cut', pieceRate: 120, productId: 'outfit', productionBatchId: cutBatch, liveStartRequestId: '00000000-0000-4000-8000-000000000301', actualFabricUsed: 5, sourceTasks: [{ taskId: 'task', quantity: 2 }] }))
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='task';`), 'completed')
  assert.equal(sql(`select data->>'productionBatchId' from tailor_floor_documents where document_id='stitch:cut:M';`), cutBatch)
  write('cut', { qcStatus: 'approved' }, true)
  sql(`select tailor_start_live('00000000-0000-4000-8000-000000000302','[{"productId":"outfit","platform":"Myntra","orderNumber":"MY-1","workType":"Stitch","pieceRate":120,"productionBatchId":"${cutBatch}","selections":[{"taskId":"stitch:cut:M","quantity":2}]}]'::jsonb,'Sajid','Test admin','admin');`)
  const stitched = write('stitch', production({ platform: 'Myntra', orderNumber: 'MY-1', workType: 'Stitch', pieceRate: 120, productId: 'outfit', productionBatchId: cutBatch, liveStartRequestId: '00000000-0000-4000-8000-000000000302', sourceTasks: [{ taskId: 'stitch:cut:M', quantity: 2 }] }))
  assert.equal(stitched.costSnapshot.totalCostPerPiece, 490)
  assert.equal(value('"currentLength" from fabrics where id=\'fabric\''), 95)
  write('stitch', { qcStatus: 'approved' }, true)
  write('stitch', { qcStatus: 'approved' }, true)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 5)
  assert.equal(value('quantity from production_orders where platform=\'Myntra\''), 2)
  assert.equal(sql(`select dispatch_basis from tailor_order_links;`), 'Assumed dispatched at QC')
  assert.equal(value('count(*) from inventory_units where status=\'sold\''), 2)
})

test('partial stitched approvals cannot exceed cut quantities', () => {
  write('cut', production({ workType: 'Cut', pieceRate: 120 }))
  write('cut', { qcStatus: 'approved' }, true)
  write('one', production({ workType: 'Stitch', productionBatchId: 'cut', sizes: { M: 1 }, totalPieces: 1, pieceRate: 120 }))
  write('one', { qcStatus: 'approved' }, true)
  write('two', production({ workType: 'Stitch', productionBatchId: 'cut', pieceRate: 120 }))
  assert.throws(() => write('two', { qcStatus: 'approved' }, true), /QC quantity exceeds/)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 6)
  assert.equal(sql(`select data->>'qcStatus' from tailor_floor_documents where document_id='two';`), 'pending')
})

test('insufficient fabric rolls back task completion and production', () => {
  sql(`update fabrics set "currentLength"=1 where id='fabric';`)
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','task','{"product":"Test outfit","productId":"outfit","platform":"Shopify / Website","workType":"Both","status":"pending","size":"M","quantity":2}');`)
  assert.throws(() => sql(`select tailor_start_live('00000000-0000-4000-8000-000000000303','[{"productId":"outfit","platform":"Shopify / Website","orderNumber":"","workType":"Both","actualFabricUsed":5,"pieceRate":250,"selections":[{"taskId":"task","quantity":2}]}]'::jsonb,'Sajid','Test admin','admin');`), /Insufficient fabric/)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='task';`), 'pending')
  assert.equal(value('count(*) from tailor_production_batches'), 0)
  assert.equal(value('count(*) from tailor_floor_documents where collection_name=\'ledger\''), 0)
})

test('partial receipts retain weighted batch costs across different tailoring rates', () => {
  write('cut-cost', production({workType:'Cut',pieceRate:100}))
  write('cut-cost', {qcStatus:'approved'}, true)
  write('stitch-first', production({workType:'Stitch',productionBatchId:'cut-cost',sizes:{M:1},totalPieces:1,pieceRate:150}))
  write('stitch-first', {qcStatus:'approved'}, true)
  write('stitch-second', production({workType:'Stitch',productionBatchId:'cut-cost',sizes:{M:1},totalPieces:1,pieceRate:250}))
  write('stitch-second', {qcStatus:'approved'}, true)
  assert.equal(value('"totalCostPerPiece" from production_batches'), 550)
})

test('a retry cannot silently replace different production details', () => {
  write('request', production())
  assert.throws(() => write('request', production({sizes:{M:1},totalPieces:1})), /different production details/)
  assert.equal(value('"currentLength" from fabrics where id=\'fabric\''), 95)
})

test('fabric labels and received outfit labels follow dispatch and reversal once', () => {
  sql(`insert into inventory_units(barcode,unit_type,product_id,item_name,original_quantity,current_quantity,unit_of_measure,location_type) values('roll','fabric_roll','fabric','Test fabric',100,100,'m','online');
    insert into production_orders(id,platform,"orderNumber",status,"createdAt") values('trace-order','Shopify','TRACE','Order Placed',now());
    select tailor_sync_order('trace-order','[{"productId":"outfit","size":"M","quantity":2}]',false);`)
  write('trace-batch', production({orderNumber:'TRACE'}))
  assert.equal(value(`current_quantity from inventory_units where barcode='roll'`), 95)
  write('trace-batch', {qcStatus:'approved'}, true)
  sql(`select tailor_sync_order('trace-order','[{"productId":"outfit","size":"M","quantity":2}]',true);`)
  assert.equal(value(`count(*) from inventory_units where unit_type='outfit' and status='sold'`), 2)
  sql(`select tailor_reverse_dispatch('dispatch:trace-order:outfit:M:2','Admin','Test correction'); select tailor_reverse_dispatch('dispatch:trace-order:outfit:M:2','Admin','Test correction');`)
  assert.equal(value(`sum(current_quantity) from inventory_units where unit_type='outfit'`), 2)
  assert.equal(value(`count(*) from inventory_units where unit_type='outfit'`), 2)
  assert.equal(value(`count(*) from inventory_events where metadata->>'aggregateSynced' <> 'true'`), 0)
})