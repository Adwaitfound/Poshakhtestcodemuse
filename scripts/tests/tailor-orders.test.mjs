import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { reset, sql, value, production, write } from './tailor-db.mjs'

beforeEach(reset)
test('physical label prices use saved cut lengths, per-metre rolls and saved piece prices only', () => {
  const compiled = ts.transpileModule(readFileSync('src/lib/label-pricing.ts','utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const loaded = { exports: {} }
  new Function('module','exports',compiled)(loaded,loaded.exports)
  const { labelPrice, labelPriceText, labelInventoryTypeMatches } = loaded.exports
  assert.equal(labelInventoryTypeMatches('Suit Set','fabric_roll'), false)
  assert.equal(labelInventoryTypeMatches('Fabric','outfit'), false)
  assert.equal(labelInventoryTypeMatches('Suit Set','outfit'), true)
  assert.equal(labelInventoryTypeMatches('Fabric','fabric_roll'), true)
  assert.deepEqual(labelPrice(600,'fabric_roll','br'), { amount: 600, basis: 'metre' })
  assert.deepEqual(labelPrice('600','fabric_cut','fc',{current_quantity:3}), { amount: 1800, basis: 'cut', length: 3 })
  assert.deepEqual(labelPrice(600,'fabric_roll','online'), { amount: 600, basis: 'metre' })
  assert.deepEqual(labelPrice(1599,'outfit','br'), { amount: 1599, basis: 'piece' })
  assert.deepEqual(labelPrice(350,'accessory','online'), { amount: 350, basis: 'piece' })
  assert.equal(labelPriceText(labelPrice(600,'fabric_roll','br')), 'Rs 600 / m')
  assert.equal(labelPriceText(labelPrice(600,'fabric_roll','online')), 'Rs 600 / m')
  assert.equal(labelPriceText(labelPrice(599.5,'fabric_cut','fc',{current_quantity:2.5})), 'Rs 1,498.75 / 2.5 m')
  for (const missing of [null,undefined,'',0,-1,'not-a-price',Infinity,NaN]) assert.equal(labelPrice(missing,'outfit','br'),null)
})
test('invoice-linked value never treats fabric metres as piece-cost quantity', () => {
  const compiled = ts.transpileModule(readFileSync('src/lib/invoice-cost.ts','utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const loaded = { exports: {} }
  const pricing = ts.transpileModule(readFileSync('src/lib/label-pricing.ts','utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const child = { exports: {} }
  new Function('module','exports',pricing)(child,child.exports)
  new Function('require','module','exports',compiled)(name=>name==='./label-pricing'?child.exports:{},loaded,loaded.exports)
  assert.deepEqual(loaded.exports.invoiceUnitCost({unit_type:'fabric_roll',unit_cost:2150,cost_status:'set',original_quantity:4550},'Suit Set'), {classificationMismatch:true,verifiedCost:0,mismatchedCost:9782500})
  assert.deepEqual(loaded.exports.invoiceUnitCost({unit_type:'accessory',unit_cost:2150,cost_status:'set',original_quantity:1},'Suit Set'), {classificationMismatch:false,verifiedCost:2150,mismatchedCost:0})
  assert.deepEqual(loaded.exports.invoiceUnitCost({unit_type:'fabric_roll',unit_cost:200,cost_status:'set',original_quantity:8},'Fabric'), {classificationMismatch:false,verifiedCost:1600,mismatchedCost:0})
})
test('Live-start selection grouping aggregates task pieces but separates order, batch and product identity', () => {
  const compiled=ts.transpileModule(readFileSync('src/lib/tailor-live-start.ts','utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2020}}).outputText
  const loaded={exports:{}}
  new Function('module','exports',compiled)(loaded,loaded.exports)
  const groups=loaded.exports.groupLiveStartTasks([
    {id:'task-a',productId:'outfit-a',product:'A',size:'M',quantity:2,platform:'Shopify / Website',orderNumber:'O-1',workType:'Both',pieceRate:250,selectedQuantity:1},
    {id:'task-a',productId:'outfit-a',product:'A',size:'M',quantity:2,platform:'Shopify / Website',orderNumber:'O-1',workType:'Both',pieceRate:250,selectedQuantity:1},
    {id:'task-b',productId:'outfit-a',product:'A',size:'S',quantity:1,platform:'Shopify / Website',orderNumber:'O-1',workType:'Both',pieceRate:250,selectedQuantity:1},
    {id:'task-c',productId:'outfit-a',product:'A',size:'M',quantity:1,platform:'Shopify / Website',orderNumber:'O-2',workType:'Both',pieceRate:250,selectedQuantity:1},
    {id:'task-d',productId:'outfit-b',product:'B',size:'M',quantity:1,platform:'Shopify / Website',orderNumber:'O-1',workType:'Both',pieceRate:250,selectedQuantity:1},
  ])
  assert.equal(groups.length,3)
  assert.deepEqual(groups[0].selections,[{taskId:'task-a',quantity:2,size:'M'},{taskId:'task-b',quantity:1,size:'S'}])
  assert.equal(groups[1].orderNumber,'O-2')
  assert.equal(groups[2].productId,'outfit-b')
  assert.throws(()=>loaded.exports.groupLiveStartTasks([{id:'unmatched',product:'A',selectedQuantity:1}]),/Match each selected task/)
})
const duplicateRollId = '00000000-0000-4000-8000-000000000095'
const duplicateRollRequest = '00000000-0000-4000-8000-000000000096'
function duplicateRollFixture({ moved = false, itemType = 'Suit Set', invoice = false } = {}) {
  const invoiceId = invoice ? '00000000-0000-4000-8000-000000000097' : null
  if (invoice) sql(`insert into vendors(id,name,short_code) values('test-vendor','Test Vendor','TV') on conflict(id) do nothing;
    insert into purchase_invoices(id,vendor_id,invoice_no,code,invoice_date,amount_ex_gst,payment_type)
    values('${invoiceId}','test-vendor','999','TV 999','2026-10-20',20000,'paid_on_delivery') on conflict(id) do nothing;`)
  sql(`insert into fc_fabrics(id,store_id,data) values('${duplicateRollId}','br','{"name":"Gold suit","itemType":"${itemType}","quantity":1,"stockMeters":4550,"sellingPrice":4550}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,original_quantity,unit_of_measure,location_type,location_name,status,purchase_invoice_id,unit_cost,cost_status)
      values('BAD-ROLL','fabric_roll','${duplicateRollId}','Gold suit',4550,4550,'m','br','Poshakh BR','available',${invoiceId?`'${invoiceId}'`:'null'},2150,'set'),
        ('GOOD-PIECE','accessory','${duplicateRollId}','Gold suit',1,1,'piece','br','Poshakh BR','available',${invoiceId?`'${invoiceId}'`:'null'},2150,'set');
    select record_inventory_event('BAD-ROLL','created',null,null,null,0,null,null,'EMP1',null,'{}');
    select record_inventory_event('GOOD-PIECE','created',null,null,null,0,null,null,'EMP1',null,'{}');
    ${moved ? "select record_inventory_event('BAD-ROLL','rack_in',null,null,null,0,'inventory_operation','prior-move','EMP1','Moved to rack','{}');" : ''}`)
  return invoiceId
}
function reconcileDuplicateRoll({ barcode='BAD-ROLL',request=duplicateRollRequest,invoice='null',cost=2150,metres=4550,reason='Incorrect duplicate metre label',role='admin' }={}) {
  return `select reconcile_duplicate_suit_rolls('${request}','["${barcode}"]'::jsonb,${invoice},${cost},${metres},'${reason}','Test admin','${role}');`
}
test('saved receipt cost can be corrected without changing catalogue cost or stock', () => {
  duplicateRollFixture({invoice:true})
  sql(`update fc_fabrics set data=data || '{"costPrice":2150}'::jsonb where id='${duplicateRollId}';`)
  assert.throws(()=>sql(`select set_pending_unit_cost('["GOOD-PIECE"]'::jsonb,2200,'Employee','fc');`),/Only administrators/)
  assert.equal(sql(`select set_pending_unit_cost('["GOOD-PIECE"]'::jsonb,2200,'Test admin','admin');`),'1')
  assert.equal(sql(`select unit_cost from inventory_units where barcode='GOOD-PIECE';`),'2200.00')
  assert.equal(sql(`select metadata->>'costSetBy' from inventory_units where barcode='GOOD-PIECE';`),'Test admin')
  assert.equal(sql(`select data->>'costPrice' from fc_fabrics where id='${duplicateRollId}';`),'2150')
  assert.equal(sql(`select current_quantity from inventory_units where barcode='GOOD-PIECE';`),'1.000')
  assert.equal(sql(`select status from inventory_units where barcode='GOOD-PIECE';`),'available')
  assert.equal(sql(`select unit_cost from inventory_units where barcode='BAD-ROLL';`),'2150.00')
})
test('duplicate fabric-roll reconciliation voids only verified roll and keeps suit piece stock', () => {
  const invoiceId=duplicateRollFixture({invoice:true})
  const request=reconcileDuplicateRoll({invoice:`'${invoiceId}'`})
  const corrected=JSON.parse(sql(request))
  assert.equal(corrected[0].status,'lost')
  assert.equal(corrected[0].current_quantity,0)
  assert.equal(corrected[0].unit_type,'fabric_roll')
  assert.equal(corrected[0].purchase_invoice_id,null)
  assert.equal(corrected[0].unit_cost,null)
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${duplicateRollId}';`),'0.000')
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${duplicateRollId}';`),'1')
  assert.equal(sql(`select status from inventory_units where barcode='GOOD-PIECE';`),'available')
  assert.equal(sql(`select current_quantity from inventory_units where barcode='GOOD-PIECE';`),'1.000')
  assert.equal(value(`count(*) from inventory_events where reference_type='inventory_reconciliation'`),1)
  assert.equal(sql(`select performed_by from inventory_operations where id='${duplicateRollRequest}';`),'Test admin')
  assert.deepEqual(JSON.parse(sql(request)),corrected)
  assert.equal(value(`count(*) from inventory_events where reference_type='inventory_reconciliation'`),1)
})
test('duplicate fabric-roll reconciliation blocks nonadmin and records that moved roll requires review', () => {
  duplicateRollFixture({moved:true})
  assert.throws(()=>sql(reconcileDuplicateRoll({role:'fc'})),/Only administrators/)
  assert.throws(()=>sql(reconcileDuplicateRoll()),/differs from the verified duplicate-roll record/)
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${duplicateRollId}';`),'4550')
  assert.equal(value(`count(*) from inventory_events where reference_type='inventory_reconciliation'`),0)
})
const shobhnaReconciliation = readFileSync('scripts/reconcile-shobhna-bills.sql', 'utf8')
const shobhnaProducts = JSON.parse(shobhnaReconciliation.split('$bill_products$')[1])
function shobhnaBillFixture() {
  sql(`insert into vendors(id,name,short_code) values('shobhna-fixture','Shobhna Fabrics','SF') on conflict(id) do nothing;
    insert into purchase_invoices(id,vendor_id,invoice_no,code,invoice_date,amount_ex_gst,gst_enabled,gst_rate,payment_type) values
      ('984afa80-f8d6-407e-834d-02726bbfb87e','shobhna-fixture','1214','SB 1214','2026-10-16',73950,true,5,'credit'),
      ('6fe5a0a8-1f0e-4873-8d25-5de72e14b251','shobhna-fixture','1215','SB 1215','2026-10-16',97550,true,5,'credit');`)
  for (const [index, product] of shobhnaProducts.entries()) {
    const data = JSON.stringify({ name: product.name, itemType: product.type, quantity: 1, costPrice: product.cost })
    sql(`insert into fc_fabrics(id,store_id,data) values('${product.id}','br','${data}');`)
    if (index >= 6 && index <= 12) sql(`insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,original_quantity,unit_of_measure,location_type,status)
      values('SHOBHNA-EXISTING-${index}','accessory','${product.id}','${product.name}',1,1,'piece','br','available');`)
  }
  sql(`insert into fc_fabrics(id,store_id,data) values
    ('5b4e9499-1d43-400c-8eff-55bcb0fd3922','br','{"name":"Chanderi Embroidery set 2","itemType":"Suit Set","quantity":1}'),
    ('ca838d0e-fe2e-40be-97a8-d0e3abf6e1ba','br','{"name":"Chanderi Embroidery set 3","itemType":"Suit Set","quantity":1}'),
    ('aebc7b92-2ae3-4af8-a34f-661e8e021bdd','br','{"name":"Blue malai cotto","itemType":"Fabric","stockMeters":5,"costPerMeter":200}'),
    ('00000000-0000-4000-8000-000000001299','br','{"name":"Unrelated Pichwai stock","itemType":"Suit Set","quantity":1,"costPrice":2500}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,original_quantity,unit_of_measure,location_type,status,purchase_invoice_id,unit_cost,cost_status,metadata)
      select barcode,'fabric_roll','aebc7b92-2ae3-4af8-a34f-661e8e021bdd','Blue malai cotto',2.5,2.5,'m','br','available','984afa80-f8d6-407e-834d-02726bbfb87e',200,'set','{"labelAttached":false}' from unnest(array['POSH-U-75D747F248EC4B74BCF0757A2C05B2AA','POSH-U-BB120343FA154402A9A25F7905CCF2FD','POSH-U-251BA38EED2B47BEBE32A7DF5EFA2124']) barcode;
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,original_quantity,unit_of_measure,location_type,status,purchase_invoice_id,unit_cost,cost_status)
      select 'SHOBHNA-FABRIC-'||number,'fabric_roll','existing-fabric','Other bill fabric',case when number<=2 then 2.5 else 5 end,case when number<=2 then 2.5 else 5 end,'m','br','available','984afa80-f8d6-407e-834d-02726bbfb87e',200,'set' from generate_series(1,15) number;
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,original_quantity,unit_of_measure,location_type,status,purchase_invoice_id,unit_cost,cost_status)
      select 'SHOBHNA-PIECE-'||number,'accessory','existing-piece','Existing bill piece',1,1,'piece','br','available','984afa80-f8d6-407e-834d-02726bbfb87e',case when number<=3 then 2300 when number<=9 then 1450 else 1500 end,'set' from generate_series(1,11) number;
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,original_quantity,unit_of_measure,location_type,status,purchase_invoice_id,unit_cost,cost_status) values
      ('POSH-U-B548C53568E6468596582ABF83877891','accessory','f1a45724-ef38-4eaa-ac43-693b1cc61f49','Kaftaan',1,1,'piece','br','available','984afa80-f8d6-407e-834d-02726bbfb87e',550,'set'),
      ('POSH-U-82E7B575FA3244B3BEBBFD342CF94557','accessory','5b4e9499-1d43-400c-8eff-55bcb0fd3922','Chanderi Embroidery set 2',1,1,'piece','br','available','6fe5a0a8-1f0e-4873-8d25-5de72e14b251',1450,'set'),
      ('POSH-U-CC794F5CF69B470AA33DA525C6593646','accessory','ca838d0e-fe2e-40be-97a8-d0e3abf6e1ba','Chanderi Embroidery set 3',1,1,'piece','br','available','6fe5a0a8-1f0e-4873-8d25-5de72e14b251',1450,'set'),
      ('SHOBHNA-CHANDERI-1','accessory','existing-chanderi','Chanderi Embroidery set',1,1,'piece','br','available','6fe5a0a8-1f0e-4873-8d25-5de72e14b251',1600,'set');
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,original_quantity,unit_of_measure,location_type,status,purchase_invoice_id,unit_cost,cost_status)
      select 'SHOBHNA-1215-'||number,'accessory','existing-1215','Existing 1215 piece',1,1,'piece','br','available','6fe5a0a8-1f0e-4873-8d25-5de72e14b251',case when number=33 then 12750 else 2500 end,'set' from generate_series(1,33) number;`)
}
test('photographed Shobhna bills reconcile exactly without changing physical stock and retry safely', () => {
  shobhnaBillFixture()
  const quantities = sql(`select jsonb_agg(jsonb_build_array(barcode,current_quantity,original_quantity,status) order by barcode) from inventory_units;`)
  const countBefore = value('count(*) from inventory_units')
  sql(shobhnaReconciliation)
  assert.equal(value('count(*) from inventory_units'), countBefore + 13)
  const originalBarcodes = JSON.parse(quantities).map(row => row[0])
  assert.equal(sql(`select jsonb_agg(jsonb_build_array(barcode,current_quantity,original_quantity,status) order by barcode) from inventory_units where barcode in (${originalBarcodes.map(barcode => `'${barcode}'`).join(',')});`), quantities)
  assert.equal(value(`sum(unit_cost*original_quantity) from inventory_units where purchase_invoice_id='984afa80-f8d6-407e-834d-02726bbfb87e'`),73950)
  assert.equal(value(`sum(unit_cost*original_quantity) from inventory_units where purchase_invoice_id='6fe5a0a8-1f0e-4873-8d25-5de72e14b251'`),97550)
  assert.equal(sql(`select data->>'costPrice' from fc_fabrics where id='5b4e9499-1d43-400c-8eff-55bcb0fd3922';`),'1600')
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='aebc7b92-2ae3-4af8-a34f-661e8e021bdd';`),'5')
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='00000000-0000-4000-8000-000000001299';`),'1')
  assert.equal(value(`count(*) from inventory_units where metadata->>'labelAttached'='false' and metadata->>'billReconciliationId'='47b8fa12-2f39-4be1-a810-000000001214'`),14)
  const finalUnits = sql('select jsonb_agg(to_jsonb(u) order by id) from inventory_units u;')
  sql(shobhnaReconciliation)
  assert.equal(sql('select jsonb_agg(to_jsonb(u) order by id) from inventory_units u;'),finalUnits)
  assert.equal(value(`count(*) from inventory_operations where id='47b8fa12-2f39-4be1-a810-000000001214'`),1)
})
test('photographed bill reconciliation rolls back all links if a product quantity changed', () => {
  shobhnaBillFixture()
  sql(`update fc_fabrics set data=jsonb_set(data,'{quantity}','2') where id='${shobhnaProducts[19].id}';`)
  const countBefore = value('count(*) from inventory_units')
  assert.throws(()=>sql(shobhnaReconciliation),/changed since bill review/)
  assert.equal(value('count(*) from inventory_units'),countBefore)
  assert.equal(value(`sum(unit_cost*original_quantity) from inventory_units where purchase_invoice_id='984afa80-f8d6-407e-834d-02726bbfb87e'`),34650)
  assert.equal(value(`count(*) from inventory_operations where id='47b8fa12-2f39-4be1-a810-000000001214'`),0)
})
test('photographed bill reconciliation refuses to unlink an attached Blue malai label', () => {
  shobhnaBillFixture()
  sql(`update inventory_units set metadata='{"labelAttached":true}' where barcode='POSH-U-251BA38EED2B47BEBE32A7DF5EFA2124';`)
  assert.throws(()=>sql(shobhnaReconciliation),/Blue malai label has movement or attachment history/)
  assert.equal(value(`sum(unit_cost*original_quantity) from inventory_units where purchase_invoice_id='6fe5a0a8-1f0e-4873-8d25-5de72e14b251'`),97250)
})
const liveStartRequest = '00000000-0000-4000-8000-000000000201'
function liveStartFixture({ fabricMetres = 100 } = {}) {
  sql(`update fabrics set "currentLength"=${fabricMetres} where id='fabric';
    insert into tailor_floor_documents(collection_name,document_id,data) values
      ('priority_tasks','live-task-M','{"product":"Test outfit","productId":"outfit","size":"M","quantity":2,"platform":"Shopify / Website","orderNumber":"ORDER-1","workType":"Both","pieceRate":250,"status":"pending","assignee":"Any","createdBy":"Manual"}'),
      ('priority_tasks','live-task-S','{"product":"Test outfit","productId":"outfit","size":"S","quantity":1,"platform":"Shopify / Website","orderNumber":"ORDER-1","workType":"Both","pieceRate":250,"status":"pending","assignee":"Sajid","createdBy":"Manual"}');`)
}
function startLive({ request = liveStartRequest, selections = '[{"taskId":"live-task-M","quantity":1},{"taskId":"live-task-S","quantity":1}]', metres = 3.5, tailor = 'Sajid', role = 'admin' } = {}) {
  const group = JSON.stringify({ productId:'outfit', platform:'Shopify / Website', orderNumber:'ORDER-1', workType:'Both', actualFabricUsed:metres, pieceRate:250, selections:JSON.parse(selections) })
  return `select tailor_start_live('${request}','[${group.replaceAll("'", "''")}]'::jsonb,'${tailor}','Test actor','${role}');`
}
test('Start Live atomically splits selected pieces and issues measured fabric exactly once', () => {
  liveStartFixture()
  const result = JSON.parse(sql(startLive()))
  assert.equal(result.groups[0].batchId, `live:${liveStartRequest}:1`)
  assert.equal(result.groups[0].fabricUsed, 3.5)
  assert.deepEqual(result.groups[0].sizes, { M: 1, S: 1 })
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '96.5')
  assert.equal(value(`count(*) from tailor_stock_events where event_key='fabric:live:${liveStartRequest}:1' and event_type='fabric_issue' and quantity_delta=-3.5`), 1)
  assert.equal(sql(`select data->>'quantity' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live-task-M';`), '1')
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live-task-M';`), 'pending')
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live-task-S';`), 'in_progress')
  assert.equal(sql(`select data->>'productionBatchId' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live-task-S';`), result.groups[0].batchId)
  assert.equal(sql(`select data->>'quantity' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live:${liveStartRequest}:1:live-task-M';`), '1')
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live:${liveStartRequest}:1:live-task-M';`), 'in_progress')
  assert.equal(sql(`select sizes::text from tailor_production_batches where id='${result.groups[0].batchId}';`), '{"M": 1, "S": 1}')
  assert.equal(sql(`select "fabricLength" from production_line where id='tf:${result.groups[0].batchId}';`), '3.5')
  assert.deepEqual(JSON.parse(sql(startLive())), result)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '96.5')
  assert.equal(value(`count(*) from tailor_stock_events where event_key='fabric:live:${liveStartRequest}:1'`), 1)
})
test('Start Live rejects stale, unapproved, incompatible and insufficient-stock selections atomically', () => {
  liveStartFixture({ fabricMetres: 3 })
  assert.throws(() => sql(startLive()), /Insufficient fabric/)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '3')
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live-task-S';`), 'pending')
  assert.equal(value(`count(*) from tailor_stock_events where event_type='fabric_issue'`), 0)
  assert.throws(() => sql(startLive({ request: '00000000-0000-4000-8000-000000000202', metres: null })), /Measured fabric metres are required/)
  assert.throws(() => sql(startLive({ request: '00000000-0000-4000-8000-000000000203', selections: '[{"taskId":"live-task-M","quantity":3}]' })), /Selected quantity exceeds the queued task/)
  sql(`update tailor_floor_documents set data=data||'{"status":"awaiting_approval","createdBy":"Order demand"}' where collection_name='priority_tasks' and document_id='live-task-M';`)
  assert.throws(() => sql(startLive({ request: '00000000-0000-4000-8000-000000000204', selections: '[{"taskId":"live-task-M","quantity":1}]' })), /Approve the Shopify shortage request/)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '3')
  assert.equal(value(`count(*) from tailor_stock_events where event_type='fabric_issue'`), 0)
})
test('Only Start Live can begin batch-backed tasks and begun fabric work cannot return to queue without reconciliation', () => {
  liveStartFixture()
  assert.throws(() => sql(`update tailor_floor_documents set data=data||'{"status":"in_progress"}' where collection_name='priority_tasks' and document_id='live-task-S';`), /Use the atomic Start Live action/)
  assert.throws(() => sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','bypass-live','{"status":"in_progress","productId":"outfit"}');`), /Use the atomic Start Live action/)
  sql(startLive())
  assert.throws(() => sql(`update tailor_floor_documents set data=data||'{"status":"pending"}' where collection_name='priority_tasks' and document_id='live-task-S';`), /Started production cannot be edited outside QC or material reconciliation/)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '96.5')
})
test('Pre-cutover tasks start through the legacy action without fabric, and linked tasks cannot use it', () => {
  liveStartFixture()
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values
    ('priority_tasks','old-stitch','{"product":"Old style","size":"M","quantity":3,"platform":"Shopify / Website","workType":"Stitch","status":"pending","assignee":"Any","legacyStart":true}');`)
  const legacy = (request, selections, tailor = 'Sajid', role = 'admin') => `select tailor_start_legacy('${request}','${selections}'::jsonb,'${tailor}','${role === 'staff' ? tailor : 'Admin'}','${role}');`
  const result = JSON.parse(sql(legacy('00000000-0000-4000-8000-000000000501', '[{"taskId":"old-stitch","quantity":2}]')))
  assert.equal(result.tasks[0].taskId, 'legacy:00000000-0000-4000-8000-000000000501:old-stitch')
  assert.equal(sql(`select data->>'quantity' from tailor_floor_documents where collection_name='priority_tasks' and document_id='old-stitch';`), '1')
  assert.equal(sql(`select data->>'status'||'/'||(data->>'quantity')||'/'||(data->>'startedBy') from tailor_floor_documents where collection_name='priority_tasks' and document_id='${result.tasks[0].taskId}';`), 'in_progress/2/Sajid')
  assert.deepEqual(JSON.parse(sql(legacy('00000000-0000-4000-8000-000000000501', '[{"taskId":"old-stitch","quantity":2}]'))), result)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '100')
  assert.equal(value(`count(*) from tailor_stock_events`), 0)
  assert.throws(() => sql(legacy('00000000-0000-4000-8000-000000000502', '[{"taskId":"live-task-S","quantity":1}]')), /use Start Live/)
  assert.throws(() => sql(`update tailor_floor_documents set data=data||'{"legacyStart":true}' where collection_name='priority_tasks' and document_id='live-task-S';`), /Only pre-cutover tasks/)
  assert.throws(() => sql(legacy('00000000-0000-4000-8000-000000000503', '[{"taskId":"old-stitch","quantity":1}]', 'Rafiq', 'staff').replace(`'Rafiq','Rafiq'`, `'Sajid','Rafiq'`)), /own name/)
  sql(`update tailor_floor_documents set data=data||'{"status":"pending"}' where collection_name='priority_tasks' and document_id='${result.tasks[0].taskId}';`)
})
test('Start Live uses a chosen fabric for styles without a recipe and rejects a mismatched recipe fabric', () => {
  liveStartFixture()
  sql(`insert into fabrics(id,name,type,"currentLength","costPerMeter") values('fabric-2','Second fabric','fabric',20,300);
    update fabrics set "parentFabricId"=null,"lengthRequiredPerOutfit"=null where id='outfit';`)
  const group = (fabricId) => `[{"productId":"outfit","platform":"Shopify / Website","orderNumber":"ORDER-1","workType":"Both","actualFabricUsed":3,"pieceRate":250${fabricId ? `,"fabricId":"${fabricId}"` : ''},"selections":[{"taskId":"live-task-S","quantity":1}]}]`
  const start = (request, fabricId) => `select tailor_start_live('${request}','${group(fabricId)}'::jsonb,'Sajid','Test actor','admin');`
  assert.throws(() => sql(start('00000000-0000-4000-8000-000000000601')), /Choose the fabric being cut/)
  const result = JSON.parse(sql(start('00000000-0000-4000-8000-000000000602', 'fabric-2')))
  assert.equal(result.groups[0].fabricRate, 300)
  assert.equal(sql(`select "currentLength"::numeric=17 from fabrics where id='fabric-2';`), 't')
  assert.equal(sql(`select fabric_id||'/'||(fabric_per_piece=3)::text from tailor_production_batches where id='${result.groups[0].batchId}';`), 'fabric-2/true')
  sql(`update fabrics set "parentFabricId"='fabric',"lengthRequiredPerOutfit"=2.5 where id='outfit';`)
  sql(`update tailor_floor_documents set data=data||'{"quantity":2}' where collection_name='priority_tasks' and document_id='live-task-M';`)
  assert.throws(() => sql(start('00000000-0000-4000-8000-000000000603', 'fabric-2').replace('live-task-S', 'live-task-M')), /recipe uses a different fabric/)
})
const undoRequest = '00000000-0000-4000-8000-000000000301'
const undoLive = ({ request = undoRequest, task = 'live-task-S', metres = 3, reason = 'Wrong fabric cut' } = {}) =>
  `select tailor_undo_live_start('${request}','${task}',${metres},'${reason}','Admin');`
test('Admin undo of a Live start returns usable fabric once, records wastage and restores queued tasks', () => {
  liveStartFixture()
  const started = JSON.parse(sql(startLive()))
  const batch = started.groups[0].batchId
  const result = JSON.parse(sql(undoLive()))
  assert.equal(result.returnedMetres, 3)
  assert.equal(result.wastageMetres, 0.5)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '99.5')
  assert.equal(value(`count(*) from tailor_stock_events where event_key='fabric-return:${batch}' and event_type='fabric_return' and quantity_delta=3`), 1)
  assert.equal(sql(`select data->>'quantity' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live-task-M';`), '2')
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live:${liveStartRequest}:1:live-task-M';`), 'cancelled')
  assert.equal(sql(`select (data ? 'deletedAt')::text from tailor_floor_documents where collection_name='priority_tasks' and document_id='live:${liveStartRequest}:1:live-task-M';`), 'true')
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where collection_name='priority_tasks' and document_id='live-task-S';`), 'pending')
  assert.equal(sql(`select coalesce(data->>'productionBatchId','none')||'/'||coalesce(data->>'liveStartRequestId','none') from tailor_floor_documents where collection_name='priority_tasks' and document_id='live-task-S';`), 'none/none')
  assert.equal(value(`count(*) from production_line where id='tf:${batch}'`), 0)
  assert.equal(value(`count(*) from production_batches where id='tf:${batch}'`), 0)
  assert.deepEqual(JSON.parse(sql(undoLive())), result)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '99.5')
  assert.throws(() => sql(undoLive({ metres: 1 })), /different operation/)
  sql(startLive({ request: '00000000-0000-4000-8000-000000000302' }))
  assert.equal(sql(`select "currentLength"::numeric=96 from fabrics where id='fabric';`), 't')
})
test('Live undo rejects invalid returns, missing reasons, unstarted tasks and batches already in QC', () => {
  liveStartFixture()
  const batch = JSON.parse(sql(startLive())).groups[0].batchId
  assert.throws(() => sql(undoLive({ metres: 4 })), /between 0 and 3.5/)
  assert.throws(() => sql(undoLive({ reason: 'x' })), /Give a reason/)
  assert.throws(() => sql(undoLive({ task: 'live-task-M' })), /Only work started with Start Live/)
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('ledger','qc-proof','{"productionBatchId":"${batch}"}');`)
  assert.throws(() => sql(undoLive({ request: '00000000-0000-4000-8000-000000000303' })), /already submitted for QC/)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '96.5')
  assert.equal(value(`count(*) from tailor_stock_events where event_type='fabric_return'`), 0)
})
test('Stitch Live starts reserve one cut batch cumulatively until QC accepts each size quantity', () => {
  write('cut-proof', production({ workType: 'Cut', pieceRate: 120, platform:'Shopify / Website', orderNumber:'123' }))
  write('cut-proof', { qcStatus: 'approved' }, true)
  const taskId='stitch:cut-proof:M'
  const start = (request, task) => `select tailor_start_live('${request}','[{"productId":"outfit","platform":"Shopify / Website","orderNumber":"123","workType":"Stitch","productionBatchId":"cut-proof","pieceRate":120,"selections":[{"taskId":"${task}","quantity":1}]}]'::jsonb,'Sajid','Test admin','admin');`
  const first = JSON.parse(sql(start('00000000-0000-4000-8000-000000000401',taskId)))
  const firstLiveTask=first.tasks[0].taskId
  const second = JSON.parse(sql(start('00000000-0000-4000-8000-000000000402',taskId)))
  const secondLiveTask = second.tasks[0].taskId
  assert.equal(sql(`select live_sizes->>'M' from tailor_production_batches where id='cut-proof';`),'2')
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','stitch-overflow','{"productId":"outfit","product":"Test outfit","platform":"Shopify / Website","orderNumber":"123","workType":"Stitch","productionBatchId":"cut-proof","size":"M","quantity":1,"pieceRate":120,"status":"pending"}');`)
  assert.throws(()=>sql(start('00000000-0000-4000-8000-000000000403','stitch-overflow')),/Stitch selection exceeds remaining approved cut quantity/)
  const qc = production({ platform:'Shopify / Website',orderNumber:'123',workType:'Stitch',productionBatchId:'cut-proof',sizes:{M:1},totalPieces:1,pieceRate:999,amount:999,sourceTasks:[{taskId:firstLiveTask,quantity:1}],liveStartRequestId:'00000000-0000-4000-8000-000000000401' })
  write('stitch-qc-one',qc)
  assert.equal(value(`(data->>'pieceRate')::numeric from tailor_floor_documents where document_id='stitch-qc-one';`),120)
  assert.equal(value(`(data->>'amount')::numeric from tailor_floor_documents where document_id='stitch-qc-one';`),120)
  write('stitch-qc-one',{qcStatus:'approved'},true)
  assert.equal(sql(`select live_sizes->>'M' from tailor_production_batches where id='cut-proof';`),'1')
  assert.equal(sql(`select received_sizes->>'M' from tailor_production_batches where id='cut-proof';`),'1')
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`),'95.0')
  assert.throws(()=>sql(`select tailor_undo_live_start('00000000-0000-4000-8000-000000000404','${secondLiveTask}',1,'Wrong tailor','Admin');`),/no fabric to return/)
  sql(`select tailor_undo_live_start('00000000-0000-4000-8000-000000000404','${secondLiveTask}',0,'Wrong tailor','Admin');`)
  assert.equal(sql(`select live_sizes->>'M' from tailor_production_batches where id='cut-proof';`),'0')
  assert.equal(sql(`select data->>'status'||'/'||(data->>'productionBatchId') from tailor_floor_documents where collection_name='priority_tasks' and document_id='${secondLiveTask}';`),'pending/cut-proof')
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`),'95.0')
})
const combinedId = '00000000-0000-4000-8000-000000000090'
const combinedRequest = '00000000-0000-4000-8000-000000000091'
function combinedFixture(meters = 2.5) {
  sql(`update fabrics set "sellingPrice"=1200 where id='outfit';
    insert into fc_fabrics(id,store_id,data) values('${combinedId}','br','{"name":"Cotton","itemType":"Fabric","stockMeters":5,"costPerMeter":200,"sellingPrice":600}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
      values('COMBINED-001','outfit','outfit','Test outfit','M',1,'br','Poshakh BR');`)
  return { storeId: 'br', customerName: 'Combined buyer', orderType: 'combined', totalBill: 1,
    advancePaid: 2000, paymentMode: 'UPI', dueDate: '2026-11-01',
    garments: [{ type: 'Kurta', serviceCharge: 1500, addonCharges: 0, fabricId: combinedId,
      fabricMeters: meters, fabricSellPerMeter: 1, fabricRevenue: 1 }],
    items: [{ stockId: 'online_outfit:outfit', size: 'M', qty: 1, barcodes: ['COMBINED-001'] }] }
}
function combinedSave(updates, request = combinedRequest, action = 'create', revision = null, role = 'fc') {
  return `select save_offline_order('${request}','${combinedId}','${action}','${JSON.stringify(updates)}'::jsonb,${revision ? `'${revision}'` : 'null'},'Cashier','${role}');`
}

test('combined bill uses saved prices, one balance and one stock deduction on retry', () => {
  const updates = combinedFixture()
  const bill = JSON.parse(sql(combinedSave(updates)))
  assert.equal(bill.orderType, 'combined')
  assert.equal(bill.totalBill, 4200)
  assert.equal(bill.readymadeTotal, 1200)
  assert.equal(bill.balanceDue, 2200)
  assert.equal(bill.garments[0].fabricRevenue, 1500)
  assert.equal(bill.fabricRevenue, 1500)
  assert.equal(bill.totalServiceCharge, 1500)
  assert.match(bill.orderNumber, /^BR-R-/)
  assert.deepEqual(JSON.parse(sql(combinedSave(updates))), bill)
  assert.equal(value('count(*) from offline_orders'), 1)
  assert.equal(value('count(*) from offline_order_changes'), 1)
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${combinedId}';`), '2.5')
  assert.equal(sql(`select status from inventory_units where barcode='COMBINED-001';`), 'sold')
  assert.equal(value(`count(*) from inventory_events where reference_id='${combinedId}'`), 1)
  assert.throws(() => sql(combinedSave({ ...updates, advancePaid: 1 })), /different order change/)
})

test('failed custom stock deduction rolls back the readymade sale and combined bill', () => {
  const updates = combinedFixture(20)
  assert.throws(() => sql(combinedSave(updates)), /Insufficient fabric stock/)
  assert.equal(value('count(*) from offline_orders'), 0)
  assert.equal(value('count(*) from offline_order_changes'), 0)
  assert.equal(value(`count(*) from inventory_events where reference_id='${combinedId}'`), 0)
  assert.equal(sql(`select status from inventory_units where barcode='COMBINED-001';`), 'available')
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${combinedId}';`), '5')
})

test('combined checkout consumes two grouped piece labels exactly once each', () => {
  const updates = combinedFixture()
  sql(`insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
    values('COMBINED-002','outfit','outfit','Test outfit','M',1,'br','Poshakh BR');`)
  updates.items[0].qty = 2
  updates.items[0].barcodes.push('COMBINED-002')
  const bill = JSON.parse(sql(combinedSave(updates)))
  assert.equal(bill.totalBill, 5400)
  assert.equal(bill.readymadeTotal, 2400)
  assert.equal(bill.items[0].qty, 2)
  assert.equal(value(`("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`), 3)
  assert.equal(value(`count(*) from inventory_events where reference_id='${combinedId}'`), 2)
})

test('combined bill rejects wrong-store labels and overpayment without saving either half', () => {
  const updates = combinedFixture()
  sql(`update inventory_units set location_type='fc' where barcode='COMBINED-001';`)
  assert.throws(() => sql(combinedSave(updates)), /unavailable for this store/)
  sql(`update inventory_units set location_type='br' where barcode='COMBINED-001';`)
  assert.throws(() => sql(combinedSave({ ...updates, advancePaid: 5000 })), /Payment must be/)
  assert.equal(value('count(*) from offline_orders'), 0)
  assert.equal(sql(`select status from inventory_units where barcode='COMBINED-001';`), 'available')
})

test('combined order corrections retain readymades and reject sold-line mutations', () => {
  const bill = JSON.parse(sql(combinedSave(combinedFixture())))
  const request = '00000000-0000-4000-8000-000000000092'
  sql(`update fc_fabrics set data=jsonb_set(data,'{sellingPrice}','900') where id='${combinedId}';`)
  assert.throws(() => sql(combinedSave({ items: [] }, request, 'edit', bill.updatedAt, 'admin')), /require an exchange/)
  const updated = JSON.parse(sql(combinedSave({ notes: 'Customer called', totalBill: 1 }, request, 'edit', bill.updatedAt, 'admin')))
  assert.equal(updated.totalBill, 4200)
  assert.deepEqual(updated.items, bill.items)
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${combinedId}';`), '2.5')
})
const lines = `'[{"productId":"outfit","size":"M","quantity":2}]'::jsonb`
const cancellationRequest = '00000000-0000-4000-8000-000000000093'
function cancelCombined(bill, { request = cancellationRequest, role = 'admin', stock = true, refund = true, reason = 'Customer cancelled' } = {}) {
  return `select cancel_offline_order('${request}','${combinedId}','${bill.updatedAt}','${reason}',${stock},${refund},'Test admin','${role}');`
}

test('whole combined cancellation restores fabric and readymades once and records a full refund', () => {
  const bill = JSON.parse(sql(combinedSave(combinedFixture())))
  const cancelled = JSON.parse(sql(cancelCombined(bill)))
  assert.equal(cancelled.status, 'Cancelled')
  assert.equal(cancelled.balanceDue, 0)
  assert.equal(cancelled.balanceAmount, 0)
  assert.equal(cancelled.refundedAmount, 2000)
  assert.equal(cancelled.totalBill, 4200)
  assert.equal(cancelled.advancePaid, 2000)
  assert.equal(cancelled.cancelledBy, 'Test admin')
  assert.deepEqual(JSON.parse(sql(cancelCombined(bill))), cancelled)
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${combinedId}';`), '5.0')
  assert.equal(value(`("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`), 5)
  assert.equal(sql(`select status from inventory_units where barcode='COMBINED-001';`), 'available')
  assert.equal(value(`current_quantity from inventory_units where barcode='COMBINED-001'`), 1)
  assert.equal(value(`count(*) from inventory_events where reference_type='offline_cancellation'`), 2)
  assert.equal(value(`count(*) from offline_order_changes where action='cancel'`), 1)
  assert.throws(() => sql(cancelCombined(cancelled, { request: '00000000-0000-4000-8000-000000000094' })), /already cancelled/)
})

test('cancellation requires admin, a reason, returned stock, refund confirmation and a current revision', () => {
  const bill = JSON.parse(sql(combinedSave(combinedFixture())))
  assert.throws(() => sql(cancelCombined(bill, { role: 'fc' })), /Only administrators/)
  assert.throws(() => sql(cancelCombined(bill, { reason: '' })), /reason is required/)
  assert.throws(() => sql(cancelCombined(bill, { stock: false })), /Confirm all items/)
  assert.throws(() => sql(cancelCombined(bill, { refund: false })), /payment has been refunded/)
  assert.throws(() => sql(cancelCombined({ ...bill, updatedAt: 'stale' })), /Order changed/)
  assert.equal(sql(`select data->>'status' from offline_orders where id='${combinedId}';`), 'Taken')
  assert.equal(sql(`select status from inventory_units where barcode='COMBINED-001';`), 'sold')
})

test('changed physical units block the entire cancellation without reversing finance or fabric', () => {
  const bill = JSON.parse(sql(combinedSave(combinedFixture())))
  sql(`update inventory_units set location_type='online' where barcode='COMBINED-001';`)
  assert.throws(() => sql(cancelCombined(bill)), /has changed since sale/)
  assert.equal(sql(`select data->>'status' from offline_orders where id='${combinedId}';`), 'Taken')
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where id='${combinedId}';`), '2.5')
  assert.equal(value(`("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`), 4)
  assert.equal(value(`count(*) from inventory_events where reference_type='offline_cancellation'`), 0)
})

test('status edits cannot bypass cancellation and cancelled orders cannot be reopened or edited', () => {
  const bill = JSON.parse(sql(combinedSave(combinedFixture())))
  const editRequest = '00000000-0000-4000-8000-000000000094'
  assert.throws(() => sql(combinedSave({ status: 'Cancelled' }, editRequest, 'edit', bill.updatedAt, 'admin')), /Use Cancel order/)
  const cancelled = JSON.parse(sql(cancelCombined(bill)))
  assert.throws(() => sql(combinedSave({ status: 'Taken' }, editRequest, 'edit', cancelled.updatedAt, 'admin')), /read-only/)
})

test('standalone fabric bill cancellation restores aggregate metres and the partially sold roll', () => {
  combinedFixture()
  sql(`insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,unit_of_measure,location_type,location_name)
    values('CANCEL-ROLL','fabric_roll','${combinedId}','Cotton',5,'m','br','Poshakh BR');`)
  const bill = JSON.parse(sql(`select master_offline_sell_readymades('${combinedId}','br','Buyer','','[{"stockId":"fc_fab:${combinedId}","qty":2.5,"unitType":"fabric_roll","barcodes":["CANCEL-ROLL"]}]'::jsonb,1500,'Cash','Test admin');`))
  const cancelled = JSON.parse(sql(cancelCombined({ ...bill, updatedAt: bill.createdAt })))
  assert.equal(cancelled.refundedAmount, 1500)
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${combinedId}'`), 5)
  assert.equal(value(`current_quantity from inventory_units where barcode='CANCEL-ROLL'`), 5)
  assert.equal(sql(`select status from inventory_units where barcode='CANCEL-ROLL';`), 'available')
})

test('unpaid custom cancellation restores confirmed fabric usage without a refund', () => {
  const updates = combinedFixture()
  delete updates.items
  updates.orderType='custom'
  updates.totalBill=3000
  updates.advancePaid=0
  const bill = JSON.parse(sql(combinedSave(updates)))
  const cancelled = JSON.parse(sql(cancelCombined(bill, { refund: false })))
  assert.equal(cancelled.refundedAmount, 0)
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${combinedId}'`), 5)
})
function order(extra = '') {
  sql(`insert into production_orders(id,platform,"orderNumber",status,"createdAt"${extra ? ',"stockDeductedAt"' : ''}) values('order','Shopify','123','Order Placed',now()${extra});`)
}

test('order sync reserves without deduction; confirmed dispatch deducts once', () => {
  order()
  sql(`select tailor_sync_order('order',${lines},false);`)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 5)
  assert.equal(value('quantity from tailor_order_reservations'), 2)
  sql(`select tailor_sync_order('order',${lines},true); select tailor_sync_order('order',${lines},true);`)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 3)
  assert.equal(value('count(*) from tailor_stock_events'), 1)
  assert.equal(sql(`select state from tailor_order_links;`), 'dispatched')
})

test('cancellation releases reservations without adding stock', () => {
  order()
  sql(`select tailor_sync_order('order',${lines},false); update production_orders set status='Cancelled'; select tailor_sync_order('order',${lines},false);`)
  assert.equal(sql(`select state from tailor_order_links;`), 'cancelled')
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 5)
})

test('previously deducted and historical shipped imports never deduct again', () => {
  order(',now()')
  sql(`select tailor_sync_order('order',${lines},true);`)
  assert.equal(sql(`select state from tailor_order_links;`), 'legacy')
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  sql(`insert into production_orders(id,platform,"orderNumber",status,"createdAt") values('old','Amazon','old','Order Shipped (Completed)',now()-interval '1 year'); select tailor_sync_order('old',${lines},true,'Sync',true);`)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
})

test('insufficient dispatch stock rolls back the entire order movement', () => {
  order()
  assert.throws(() => sql(`select tailor_sync_order('order','[{"productId":"outfit","size":"M","quantity":2},{"productId":"outfit","size":"L","quantity":1}]',true);`), /Insufficient finished stock/)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 5)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
})

test('FC and BR barcode bills use separate series and consume one shared Readymade pool once', () => {
  sql(`update fabrics set "sellingPrice"=1200 where id='outfit';
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
      values('FC-READYMade-001','outfit','outfit','Test outfit','M',1,'fc','Poshakh FC'),
        ('BR-READYMede-001','outfit','outfit','Test outfit','M',1,'br','Poshakh BR');`)
  const sale = (id, store, barcode) => `select master_offline_sell_readymades('${id}','${store}','Customer','', '[{"stockId":"online_outfit:outfit","size":"M","qty":1,"barcodes":["${barcode}"]}]'::jsonb,null,'Cash','Test cashier');`
  const fc = JSON.parse(sql(sale('00000000-0000-4000-8000-000000000001', 'fc', 'FC-READYM ade-001'.replaceAll(' ', ''))))
  const br = JSON.parse(sql(sale('00000000-0000-4000-8000-000000000002', 'br', 'BR-READYMede-001')))
  assert.equal(fc.orderNumber, 'FC-R-000001')
  assert.equal(br.orderNumber, 'BR-R-000001')
  assert.equal(fc.storeId, 'fc')
  assert.equal(br.storeId, 'br')
  assert.equal(fc.totalBill, 1200)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 3)
  assert.equal(value("count(*) from inventory_events where event_type='sold'"), 2)
  assert.equal(value("count(*) from offline_orders where data->>'storeId'='fc'"), 1)
  assert.equal(value("count(*) from offline_orders where data->>'storeId'='br'"), 1)
  assert.equal(JSON.parse(sql(sale('00000000-0000-4000-8000-000000000001', 'fc', 'FC-READYM ADE-001'.replaceAll(' ', '')))).orderNumber, 'FC-R-000001')
  assert.equal(value("count(*) from inventory_events where event_type='sold'"), 2)
})

test('shared barcode bill retries cannot sell a barcode twice or consume committed online stock', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":2}', "sellingPrice"=1200 where id='outfit';
    insert into production_orders(id,platform,"orderNumber",status) values('reserved','Shopify','RESERVED','Order Placed');
    select tailor_sync_order('reserved','[{"productId":"outfit","size":"M","quantity":2}]',false);
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
      values('FC-ONLY-001','outfit','outfit','Test outfit','M',1,'fc','Poshakh FC');`)
  const sale = `select master_offline_sell_readymades('00000000-0000-4000-8000-000000000003','fc','Customer','','[{"stockId":"online_outfit:outfit","size":"M","qty":1,"barcodes":["FC-ONLY-001"]}]'::jsonb,null,'Cash','Test cashier');`
  assert.throws(() => sql(sale), /unreserved pieces available/)
  assert.equal(sql(`select status from inventory_units where barcode='FC-ONLY-001';`), 'available')
  assert.equal(value("count(*) from offline_orders"), 0)
  assert.equal(sql(`select ("stockBreakdown"->>'M') from fabrics where id='outfit';`), '2')
})

test('offline bill rejects a Readymade barcode still located in the online warehouse', () => {
  sql(`update fabrics set "sellingPrice"=1000 where id='outfit';
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
      values('ONLINE-ONLY-001','outfit','outfit','Test outfit','M',1,'online','Online Readymades');`)
  assert.throws(() => sql(`select master_offline_sell_readymades('00000000-0000-4000-8000-000000000006','fc','Customer','','[{"stockId":"online_outfit:outfit","size":"M","qty":1,"barcodes":["ONLINE-ONLY-001"]}]'::jsonb,null,'Cash','Cashier');`), /unavailable for this store/)
  assert.equal(sql(`select ("stockBreakdown"->>'M') from fabrics where id='outfit';`), '5')
  assert.equal(sql(`select status from inventory_units where barcode='ONLINE-ONLY-001';`), 'available')
})

test('shared Readymade bill rejects wrong-store, mismatched and repeated barcodes atomically', () => {
  sql(`update fabrics set "sellingPrice"=1000 where id='outfit';
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
      values('FC-ONLY-002','outfit','outfit','Test outfit','M',1,'fc','Poshakh FC'),
        ('BR-ONLY-002','outfit','outfit','Test outfit','M',1,'br','Poshakh BR');`)
  assert.throws(() => sql(`select master_offline_sell_readymades('00000000-0000-4000-8000-000000000004','br','Customer','','[{"stockId":"online_outfit:outfit","size":"M","qty":1,"barcodes":["FC-ONLY-002"]}]'::jsonb,null,'Cash','Cashier');`), /unavailable for this store/)
  assert.throws(() => sql(`select master_offline_sell_readymades('00000000-0000-4000-8000-000000000005','fc','Customer','','[{"stockId":"online_outfit:outfit","size":"M","qty":2,"barcodes":["FC-ONLY-002","FC-ONLY-002"]}]'::jsonb,null,'Cash','Cashier');`), /one barcode per piece|only be sold once/)
  assert.equal(sql(`select ("stockBreakdown"->>'M') from fabrics where id='outfit';`), '5')
  assert.equal(value("count(*) from inventory_events where event_type='sold'"), 0)
})

test('branch-owned barcode bill deducts only selected store stock and prints its bill series', () => {
  sql(`insert into fc_fabrics(id,store_id,data) values('00000000-0000-4000-8000-000000000010','br','{"name":"BR Saree","itemType":"Saree","quantity":2,"sellingPrice":800}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,location_type,location_name)
      values('BR-SAREE-001','accessory','00000000-0000-4000-8000-000000000010','BR Saree',1,'br','Poshakh BR');`)
  const bill = JSON.parse(sql(`select master_offline_sell_readymades('00000000-0000-4000-8000-000000000010','br','Customer','','[{"stockId":"fc_fab:00000000-0000-4000-8000-000000000010","qty":1,"barcodes":["BR-SAREE-001"]}]'::jsonb,null,'UPI','Cashier');`))
  assert.equal(bill.orderNumber, 'BR-R-000001')
  assert.equal(bill.items[0].stockSource, 'br')
  assert.equal(bill.totalBill, 800)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where store_id='br';`), '1')
  assert.equal(sql(`select status from inventory_units where barcode='BR-SAREE-001';`), 'sold')
  assert.equal(value("count(*) from offline_orders where data->>'storeId'='fc'"), 0)
})

test('size-less branch accessories bill against branch quantity without an invented size', () => {
  sql(`insert into fc_fabrics(id,store_id,data) values('00000000-0000-4000-8000-000000000013','br','{"name":"BR Earrings","itemType":"Accessories","quantity":2,"sellingPrice":300}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
      values('BR-EARRING-001','accessory','00000000-0000-4000-8000-000000000013','BR Earrings',null,1,'br','Poshakh BR');`)
  const bill = JSON.parse(sql(`select master_offline_sell_readymades('00000000-0000-4000-8000-000000000013','br','Customer','','[{"stockId":"fc_fab:00000000-0000-4000-8000-000000000013","qty":1,"barcodes":["BR-EARRING-001"]}]'::jsonb,null,'Cash','Cashier');`))
  assert.equal(bill.totalBill, 300)
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where store_id='br';`), '1')
  assert.equal(sql(`select size from inventory_units where barcode='BR-EARRING-001';`), '')
})

test('branch fabric roll barcode supports partial metre bills without losing the remaining unit', () => {
  sql(`insert into fc_fabrics(id,store_id,data) values('00000000-0000-4000-8000-000000000011','fc','{"name":"FC Silk","itemType":"Fabric","stockMeters":10,"costPerMeter":200,"sellingPrice":600}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,current_quantity,unit_of_measure,location_type,location_name)
      values('FC-SILK-ROLL-001','fabric_roll','00000000-0000-4000-8000-000000000011','FC Silk',10,'m','fc','Poshakh FC');`)
  const bill = JSON.parse(sql(`select master_offline_sell_readymades('00000000-0000-4000-8000-000000000011','fc','Customer','','[{"stockId":"fc_fab:00000000-0000-4000-8000-000000000011","qty":2.5,"unitType":"fabric_roll","barcodes":["FC-SILK-ROLL-001"]}]'::jsonb,null,'Cash','Cashier');`))
  assert.equal(bill.items[0].qty, 2.5)
  assert.equal(bill.totalBill, 1500)
  assert.equal(sql(`select data->>'stockMeters' from fc_fabrics where store_id='fc';`), '7.5')
  assert.equal(sql(`select current_quantity from inventory_units where barcode='FC-SILK-ROLL-001';`), '7.500')
  assert.equal(sql(`select status from inventory_units where barcode='FC-SILK-ROLL-001';`), 'available')
  assert.equal(sql(`select event_type from inventory_events where inventory_unit_id=(select id from inventory_units where barcode='FC-SILK-ROLL-001') order by occurred_at desc limit 1;`), 'quantity_adjustment')
})

test('shared quantity-based Readymade accessories use the one shared quantity and store bill series', () => {
  sql(`insert into fabrics(id,name,type,"stockBreakdown","sellingPrice") values('jewel','Shared earrings','jewellery','{"quantity":3}',500);
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
      values('FC-JEWEL-001','accessory','jewel','Shared earrings','quantity',1,'fc','Poshakh FC');`)
  const bill = JSON.parse(sql(`select master_offline_sell_readymades('00000000-0000-4000-8000-000000000012','fc','Customer','','[{"stockId":"online_outfit:jewel","qty":1,"size":"quantity","barcodes":["FC-JEWEL-001"]}]'::jsonb,null,'Cash','Cashier');`))
  assert.equal(bill.orderNumber, 'FC-R-000001')
  assert.equal(bill.totalBill, 500)
  assert.equal(sql(`select "stockBreakdown"->>'quantity' from fabrics where id='jewel';`), '2')
  assert.equal(sql(`select status from inventory_units where barcode='FC-JEWEL-001';`), 'sold')
})

test('shared customer receives both branch tags while each bill retains its selling store', () => {
  sql(`insert into offline_customers(id,data) values('shared-customer','{"name":"Shared Buyer","storeTags":["fc"],"createdFromStore":"fc"}');
    insert into inventory_units(barcode,unit_type,product_id,item_name,size,current_quantity,location_type,location_name)
      values('BR-CUSTOMER-001','outfit','outfit','Test outfit','M',1,'br','Poshakh BR');`)
  const sale = `select master_offline_sell_readymades('00000000-0000-4000-8000-000000000013','br','Shared Buyer','','[{"stockId":"online_outfit:outfit","qty":1,"size":"M","barcodes":["BR-CUSTOMER-001"]}]'::jsonb,null,'Cash','Cashier','shared-customer');`
  assert.throws(() => sql(sale), /no selling price/)
  assert.equal(sql(`select status from inventory_units where barcode='BR-CUSTOMER-001';`), 'available')
  sql(`update fabrics set "sellingPrice"=1200 where id='outfit';`)
  const bill = JSON.parse(sql(sale))
  assert.equal(bill.totalBill, 1200)
  assert.equal(bill.storeId, 'br')
  assert.equal(bill.customerId, 'shared-customer')
  assert.deepEqual(JSON.parse(sql(`select data->'storeTags' from offline_customers where id='shared-customer';`)), ['fc', 'br'])
  assert.equal(sql(`select data->>'createdFromStore' from offline_customers where id='shared-customer';`), 'fc')
  assert.equal(sql(`select data->>'customerId' from offline_orders where id='00000000-0000-4000-8000-000000000013';`), 'shared-customer')
})

test('manual Myntra stock dispatch and correction are idempotent', () => {
  sql(`select tailor_manual_dispatch('request','MY-STOCK','outfit','M',2,'Admin'); select tailor_manual_dispatch('request','MY-STOCK','outfit','M',2,'Admin');`)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 3)
  sql(`select tailor_reverse_dispatch('manual:request','Admin','Not shipped'); select tailor_reverse_dispatch('manual:request','Admin','Not shipped');`)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 5)
  assert.equal(sql(`select state from tailor_order_links;`), 'reserved')
})

test('stock shortages create one linked demand task and cancellation closes it', () => {
  order()
  sql(`update fabrics set "stockBreakdown"='{"M":0}'; select tailor_sync_order('order',${lines},false); select tailor_sync_order('order',${lines},false);`)
  assert.equal(value('count(*) from tailor_floor_documents'), 1)
  assert.equal(sql(`select data->>'quantity' from tailor_floor_documents;`), '2')
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'awaiting_approval')
  sql(`update production_orders set status='Cancelled'; select tailor_sync_order('order',${lines},false);`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'cancelled')
})

test('Shopify shortage approval is stock-neutral, idempotent and cannot be bypassed by task progress', () => {
  order()
  sql(`update fabrics set "stockBreakdown"='{"M":0}'; select tailor_sync_order('order',${lines},false);`)
  assert.throws(() => sql(`update tailor_floor_documents set data=data || '{"status":"in_progress"}';`), /atomic Start Live action/)
  sql(`update tailor_floor_documents set data=data || '{"status":"cancelled"}';`)
  assert.throws(() => sql(`update tailor_floor_documents set data=data || '{"status":"in_progress"}';`), /atomic Start Live action/)
  sql(`select tailor_sync_order('order',${lines},false);`)
  assert.throws(() => write('blocked', production({sourceTasks:[{taskId:'order-demand:order:outfit:M',quantity:2}]})), /Selected task quantity is no longer available/)
  assert.throws(() => sql(`select tailor_approve_order_task('order-demand:order:outfit:M',1,'Admin');`), /quantity changed/)
  sql(`select tailor_approve_order_task('order-demand:order:outfit:M',2,'Admin'); select tailor_approve_order_task('order-demand:order:outfit:M',2,'Admin'); select tailor_sync_order('order',${lines},false);`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'pending')
  assert.equal(sql(`select data->>'approvedBy' from tailor_floor_documents;`), 'Admin')
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  assert.equal(value('"currentLength" from fabrics where id=\'fabric\''), 100)
})

test('Shopify approval rechecks stock and increased demand requires a fresh approval', () => {
  order()
  sql(`update fabrics set "stockBreakdown"='{"M":0}'; select tailor_sync_order('order',${lines},false); select tailor_approve_order_task('order-demand:order:outfit:M',2,'Admin');
    select tailor_sync_order('order','[{"productId":"outfit","size":"M","quantity":3}]',false);`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'awaiting_approval')
  sql(`select tailor_sync_order('order','[{"productId":"outfit","size":"M","quantity":3}]',false);`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'awaiting_approval')
  sql(`update fabrics set "stockBreakdown"='{"M":5}'; select tailor_approve_order_task('order-demand:order:outfit:M',3,'Admin');`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'cancelled')
  assert.equal(value('count(*) from tailor_stock_events'), 0)
})

test('Shopify shortage approval cannot reactivate an order already dispatched', () => {
  order()
  sql(`update fabrics set "stockBreakdown"='{"M":0}'; select tailor_sync_order('order',${lines},false);
    update fabrics set "stockBreakdown"='{"M":5}'; select tailor_sync_order('order',${lines},true);
    select tailor_approve_order_task('order-demand:order:outfit:M',2,'Admin');`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'cancelled')
  assert.equal(value('count(*) from tailor_stock_events'), 1)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 3)
  assert.throws(() => sql(`update tailor_floor_documents set data=data || '{"status":"in_progress"}';`), /atomic Start Live action/)
})

test('Shopify approval migration replays without changing stock; available orders and Amazon retain their paths', () => {
  order()
  sql(`select tailor_sync_order('order',${lines},false);`)
  assert.equal(value('count(*) from tailor_floor_documents'), 0)
  sql(`select tailor_sync_order('order','[{"productId":"outfit","size":"M","quantity":8}]',false);`)
  sql(readFileSync('supabase/migrations/20261006060000_tailor_shopify_task_approval.sql', 'utf8'))
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'awaiting_approval')
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 5)
  sql(`insert into production_orders(id,platform,"orderNumber",status) values('amazon','Amazon','AM-1','Order Placed'); select tailor_sync_order('amazon',${lines},false);`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where data->>'linkedOrderId'='amazon';`), 'pending')
})

test('partial manual dispatch preserves outstanding demand and survives retries', () => {
  order()
  sql(`select tailor_sync_order('order',${lines},false); select tailor_dispatch_order('order','partial','[{"productId":"outfit","size":"M","quantity":1}]','Admin'); select tailor_dispatch_order('order','partial','[{"productId":"outfit","size":"M","quantity":1}]','Admin');`)
  assert.equal(value('dispatched_quantity from tailor_order_reservations'), 1)
  assert.equal(sql(`select state from tailor_order_links;`), 'reserved')
  sql(`select tailor_sync_order('order',${lines},true);`)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 3)
})

test('resync closes pending shortages when stock becomes available', () => {
  order()
  sql(`update fabrics set "stockBreakdown"='{"M":0}'; select tailor_sync_order('order',${lines},false); update fabrics set "stockBreakdown"='{"M":5}'; select tailor_sync_order('order',${lines},false);`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents;`), 'cancelled')
})

test('resync accounts for partial production and work already underway', () => {
  order()
  sql(`begin; update fabrics set "stockBreakdown"='{"M":0}'; select tailor_sync_order('order',${lines},false); select tailor_approve_order_task('order-demand:order:outfit:M',2,'Admin'); select set_config('poshakh.live_start','order-demand:order:outfit:M',true); update tailor_floor_documents set data=data || '{"status":"in_progress"}'; commit;`)
  write('partial-production', production({sizes:{M:1},totalPieces:1,amount:250,platform:'Shopify / Website',orderNumber:'123',sourceTasks:[{taskId:'order-demand:order:outfit:M',quantity:1}]}))
  sql(`select tailor_sync_order('order',${lines},false);`)
  assert.equal(sql(`select data->>'quantity' from tailor_floor_documents where collection_name='priority_tasks' and document_id like 'order-demand:%';`), '1')
  assert.equal(value(`count(*) from tailor_floor_documents where collection_name='priority_tasks' and data->>'status'='pending'`), 0)
})

test('Myntra dispatch reuses an existing order number without doubling its quantity', () => {
  sql(`insert into production_orders(id,platform,"orderNumber",quantity,status) values('existing','Myntra','MY-EXISTING',2,'Order Placed'); select tailor_manual_dispatch('existing-request','MY-EXISTING','outfit','M',2,'Admin');`)
  assert.equal(value('count(*) from production_orders'), 1)
  assert.equal(value('quantity from production_orders'), 2)
  assert.equal(sql(`select order_id from tailor_order_links;`), 'existing')
  assert.equal(value('jsonb_array_length(items) from production_orders'), 1)
})

test('Myntra multi-outfit dispatch accumulates weighted cost and order items', () => {
  sql(`update fabrics set "productionCostPerPiece"=500 where id='outfit'; insert into fabrics(id,name,type,"stockBreakdown","productionCostPerPiece") values('second','Second outfit','outfit','{"S":2}',800); select tailor_manual_dispatch('first-item','MY-MULTI','outfit','M',2,'Admin'); select tailor_manual_dispatch('second-item','MY-MULTI','second','S',1,'Admin');`)
  assert.equal(value('quantity from production_orders'), 3)
  assert.equal(value('jsonb_array_length(items) from production_orders'), 2)
  assert.equal(value('"productionCostPerPiece" from production_orders'), 600)
})

test('pending Myntra tasks queue their saved details and existing-stock dispatch closes the task once', () => {
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','myntra-task','{"productId":"outfit","platform":"Myntra","orderNumber":"MY-TASK","size":"M","quantity":2,"workType":"Both","status":"pending"}');`)
  assert.equal(value('quantity from tailor_myntra_dispatch_queue'), 2)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  sql(`select tailor_dispatch_myntra_task('myntra-task','Admin'); select tailor_dispatch_myntra_task('myntra-task','Admin');`)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 3)
  assert.equal(value('count(*) from tailor_stock_events'), 1)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='myntra-task';`), 'completed')
  assert.equal(sql(`select metadata->>'taskId' from tailor_stock_events;`), 'myntra-task')
  assert.equal(value('count(*) from tailor_myntra_dispatch_queue'), 0)
  assert.equal(value('"currentLength" from fabrics where id=\'fabric\''), 100)
})

test('Myntra queue excludes started work, Stitch tasks and orders already automatically dispatched at QC', () => {
  sql(`begin; select set_config('poshakh.live_start','started',true);
    insert into tailor_floor_documents(collection_name,document_id,data) values
    ('priority_tasks','started','{"productId":"outfit","platform":"Myntra","orderNumber":"STARTED","size":"M","quantity":1,"workType":"Both","status":"in_progress"}'),
    ('priority_tasks','started-sibling','{"productId":"outfit","platform":"Myntra","orderNumber":"STARTED","size":"M","quantity":1,"status":"pending"}'),
    ('priority_tasks','stitch','{"productId":"outfit","platform":"Myntra","orderNumber":"STITCH","size":"M","quantity":1,"workType":"Stitch","status":"pending"}'),
    ('priority_tasks','already-qc','{"productId":"outfit","platform":"Myntra","orderNumber":"QC-DONE","size":"M","quantity":1,"workType":"Both","status":"pending"}'); commit;`)
  write('qc', production({ platform: 'Myntra', orderNumber: 'QC-DONE', totalPieces: 1, sizes: { M: 1 } }))
  write('qc', { qcStatus: 'approved' }, true)
  assert.equal(value("count(*) from tailor_stock_events where event_type='assumed_dispatch'"), 1)
  assert.equal(value('count(*) from tailor_myntra_dispatch_queue'), 0)
  assert.throws(() => sql(`select tailor_dispatch_myntra_task('already-qc','Admin');`), /no longer eligible/)
  assert.equal(value("count(*) from tailor_stock_events where event_type='manual_dispatch'"), 0)
})

test('one Myntra dispatch fulfills every saved order line atomically and retries any line safely', () => {
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('second','Second outfit','outfit','{"S":2}');
    insert into tailor_floor_documents(collection_name,document_id,data) values
    ('priority_tasks','line-one','{"productId":"outfit","platform":"Myntra","orderNumber":"MULTI-TASK","size":"M","quantity":1,"status":"pending"}'),
    ('priority_tasks','line-two','{"productId":"second","platform":"Myntra","orderNumber":"MULTI-TASK","size":"S","quantity":1,"status":"pending"}');
    select tailor_dispatch_myntra_task('line-one','Admin'); select tailor_dispatch_myntra_task('line-two','Admin');`)
  assert.equal(value('quantity from production_orders'), 2)
  assert.equal(value('count(*) from tailor_stock_events'), 2)
  assert.equal(value("count(*) from tailor_floor_documents where data->>'status'='completed'"), 2)
  assert.equal(value('count(*) from tailor_myntra_dispatch_queue'), 0)
})

test('Myntra multi-line stock failure rolls back every line and leaves all tasks pending', () => {
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('second','Second outfit','outfit','{"S":0}');
    insert into tailor_floor_documents(collection_name,document_id,data) values
    ('priority_tasks','line-one','{"productId":"outfit","platform":"Myntra","orderNumber":"MULTI-FAIL","size":"M","quantity":1,"status":"pending"}'),
    ('priority_tasks','line-two','{"productId":"second","platform":"Myntra","orderNumber":"MULTI-FAIL","size":"S","quantity":1,"status":"pending"}');`)
  assert.throws(() => sql(`select tailor_dispatch_myntra_task('line-one','Admin');`), /Insufficient finished stock/)
  assert.equal(value('("stockBreakdown"->>\'M\')::numeric from fabrics where id=\'outfit\''), 5)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  assert.equal(value("count(*) from tailor_floor_documents where data->>'status'='pending'"), 2)
})

test('registered Myntra orders stay in the order dispatch list without duplicate task shortcuts', () => {
  sql(`insert into production_orders(id,platform,"orderNumber",quantity,status) values('registered','Myntra','REGISTERED',1,'Order Placed');
    select tailor_sync_order('registered','[{"productId":"outfit","size":"M","quantity":1}]',false);
    insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','registered-task','{"productId":"outfit","platform":"Myntra","orderNumber":"REGISTERED","size":"M","quantity":1,"status":"pending"}');`)
  assert.equal(value('count(*) from tailor_myntra_dispatch_queue'), 0)
  assert.equal(sql(`select state from tailor_order_links where order_id='registered';`), 'reserved')
})

test('Myntra task dispatch rolls back on missing stock and public roles cannot execute it', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":0}' where id='outfit';
    insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','no-stock','{"productId":"outfit","platform":"Myntra","orderNumber":"NO-STOCK","size":"M","quantity":1,"status":"pending"}');`)
  assert.throws(() => sql(`select tailor_dispatch_myntra_task('no-stock','Admin');`), /Insufficient finished stock/)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='no-stock';`), 'pending')
  assert.equal(value('count(*) from production_orders'), 0)
  for (const role of ['anon', 'authenticated']) {
    assert.throws(() => sql(`set role ${role}; select tailor_dispatch_myntra_task('no-stock','Trial');`), /permission denied/)
    assert.throws(() => sql(`set role ${role}; select * from tailor_myntra_dispatch_queue;`), /permission denied/)
  }
})

test('Shopify upsert preserves explicit cancellation before inventory reconciliation', async () => {
  let saved
  let reconciled
  const module = {exports:{}}
  const source = readFileSync(new URL('../../src/lib/shopify-mappers.ts', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, {compilerOptions:{module:ts.ModuleKind.CommonJS}})
  const modules = {
    './match-inventory': {},
    './tailor-order-stock': {syncTailorOrderStock:async (_admin, row) => {reconciled=row}},
  }
  new Function('require','module','exports',compiled.outputText)((name) => {
    if (!(name in modules)) throw new Error(`Unexpected mapper dependency: ${name}`)
    return modules[name]
  }, module, module.exports)
  const query = {
    select:()=>query,or:()=>query,limit:()=>query,
    maybeSingle:async()=>({data:{id:'existing',status:'Sent to Tailor'}}),
    update:(patch)=>{saved=patch;return {eq:async()=>({error:null})}},
  }
  await module.exports.upsertShopifyRow({from:()=>query}, {id:'incoming',shopifyOrderId:'123',orderNumber:'123',outfitId:'outfit',status:'Cancelled',fulfillmentStatus:'UNFULFILLED',paymentMethod:'PAID',items:[{title:'Test outfit'}]})
  assert.equal(saved.status, 'Cancelled')
  assert.equal(reconciled.status, 'Cancelled')
  assert.equal(reconciled.id, 'existing')
})