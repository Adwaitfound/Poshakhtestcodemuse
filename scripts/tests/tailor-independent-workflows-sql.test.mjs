import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFile, execFileSync } from 'node:child_process'
import { readFileSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'

const directory = join(process.cwd(), '.tailor-independent-test-db')
const args = ['postgresql://postgres@127.0.0.1:55450/postgres', '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1']
let started = false
const sql = statement => execFileSync('psql', args, { input: statement, encoding: 'utf8', stdio: ['pipe','pipe','pipe'] }).trim()
const json = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const uid = n => `60000000-0000-4000-8000-${String(n).padStart(12,'0')}`
const inspect = expression => JSON.parse(sql(`select to_jsonb(${expression});`).split('\n').at(-1))
const fail = (statement, pattern) => assert.throws(() => sql(statement), error => pattern.test(error.stderr || error.message))
const commit = value => `select tailor_production_costing_commit(${json(value)},'Admin','admin');`
const photos = { chest:'https://example.com/chest.jpg', waist:'https://example.com/waist.jpg', hip:'https://example.com/hip.jpg' }
const write = (id, data, patch = false) => `select tailor_write_task_document('ledger','${id}',${json(data)},${patch},'Admin');`
const entry = (extra = {}) => ({ type:'production', product:'Blue dress', productId:'outfit', platform:'BR', workType:'Both',
  sizes:{ 'Custom size':2 }, totalPieces:2, pieceRate:250, tailor:'Tailor A', date:'2026-10-31', qcStatus:'pending', imageUrls:photos, ...extra })
const create = (n, extra = {}) => ({ action:'create', requestId:uid(n), expectedRevision:0, productId:'outfit', fabricId:'fabric',
  sizes:{ 'Custom size':2 }, workType:'Both', plannedMetres:2, cuttingRate:0, stitchingRate:250,
  accessoriesCost:0, packagingCost:0, otherCost:0, tailor:'Tailor A', date:'2026-10-31', ...extra })
const batch = () => inspect('tailor_production_costing_workspace()').batches[0]
function reset() {
  sql('truncate courier_stock_shipments,courier_tracking_events,courier_stock_eligible; update courier_stock_settings set enabled=false,enabled_at=null; truncate online_listing_variant_links,online_listing_links,online_listing_decisions,online_listing_audit;')
  sql(`truncate tailor_ledger_corrections,tailor_store_stock_receipts,tailor_task_stock_receipts,tailor_production_costing_requests,
    tailor_production_costing_receipts,tailor_production_costing_batches,tailor_floor_documents,inventory_operations,
    inventory_units,inventory_events,tailor_stock_events,tailor_order_reservations,tailor_order_links,production_orders,online_sku_variants,fabrics cascade;
    insert into fabrics(id,name,type,"currentLength","costPerMeter") values('fabric','Blue fabric','fabric',100,200);
    insert into fabrics(id,name,type,"parentFabricId","lengthRequiredPerOutfit","stockBreakdown") values('outfit','Blue dress','outfit','fabric',1,'{"M":5}');
    insert into online_sku_variants(sku,product_id,size,shopify_variant_id,shopify_product_id,product_title,variant_title,updated_by)
      values('BLUE-M','outfit','M','variant-M','product-blue','Blue dress','M','Admin');`)
}
before(() => {
  if (existsSync(directory)) throw new Error('Independent test cluster already exists')
  mkdirSync(directory)
  execFileSync('initdb',['-D',directory,'-A','trust','-U','postgres'],{stdio:['ignore','ignore','pipe']})
  execFileSync('pg_ctl',['-D',directory,'-l',join(directory,'server.log'),'-o',`-p 55450 -h 127.0.0.1 -k "${process.cwd()}"`,'-w','start'],{stdio:'pipe'})
  started = true
  const baseline = readFileSync('scripts/test-tailor-workflow.mjs','utf8').split('  const result =')[0]
  sql(baseline.match(/input: `([\s\S]*?)`, stdio:/)[1])
  const migrations = [...baseline.matchAll(/'(?:supabase\/migrations\/)?(\d{14}_[^']+\.sql)'/g)].map(m => m[1])
  for (const migration of [...migrations,'20261027020000_simple_online_stock.sql','20261028000000_online_readymade_manual_stock.sql',
    '20261030070000_retire_readymade_tailor_floor.sql','20261030080000_retire_production_line.sql',
    '20261030090000_online_sku_master.sql','20261031020000_restore_readymade_tailor_floor.sql',
    '20261031030000_tailor_production_costing.sql','20261031050000_tailor_source_plan_defaults.sql',
    '20261031060000_tailor_independent_workflows.sql','20261031080000_tailor_ledger_corrections.sql',
    '20261105000000_online_listing_combinations.sql',
    '20261105010000_courier_pickup_stock.sql',
    '20261116000000_tailor_order_shortage_review.sql',
    '20261120130000_tailor_second_fabric.sql']) sql(readFileSync(`supabase/migrations/${migration}`,'utf8'))
})
after(() => {
  if (started) execFileSync('pg_ctl',['-D',directory,'-m','immediate','-w','stop'],{stdio:'pipe'})
  if (existsSync(directory)) rmSync(directory,{recursive:true,force:true,maxRetries:3,retryDelay:100})
})

const shortageTask = () => ({ productId:'outfit',product:'Blue dress',size:'M',quantity:3,platform:'Shopify / Website',
  status:'pending',workType:'Both',assignee:'Any',priority:'3',createdBy:'Order shortage review',approvedBy:'Admin',
  orderNumber:'',demandOrders:[{id:'review-order',number:'S-1',platform:'Shopify',quantity:8}] })
const shortagePreview = () => inspect('tailor_order_shortage_review()')
const shortageApprove = (n, revision, task = shortageTask()) =>
  `select tailor_approve_shortage_review('${uid(n)}','${revision}',${json(task)},'Admin');`
function shortageOrder() {
  sql(`insert into production_orders(id,"orderNumber",platform,status,"fulfillmentStatus",items)
    values('review-order','S-1','Shopify','Order Placed','UNFULFILLED','[{"sku":"BLUE-M","quantity":8}]');`)
}
test('shortage review reads sources without writes and approval creates a queued task only, idempotently', () => {
  reset(); shortageOrder()
  const preview = shortagePreview()
  assert.equal(preview.snapshot.orders[0].id,'review-order')
  assert.equal(preview.snapshot.variants[0].sku,'BLUE-M')
  assert.equal(preview.snapshot.products.find(row=>row.id==='outfit').stockBreakdown.M,5)
  assert.equal(inspect('(select count(*) from tailor_floor_documents)'),0)
  sql(shortageApprove(900,preview.revision)); sql(shortageApprove(900,preview.revision))
  assert.equal(inspect('(select count(*) from tailor_floor_documents)'),1)
  const task = inspect(`(select data from tailor_floor_documents where document_id='shortage:${uid(900)}')`)
  assert.equal(task.status,'pending')
  assert.equal(task.quantity,3)
  assert.equal(task.startedAt,undefined)
  assert.equal(task.approvedBy,'Admin')
  assert.equal(task.createdBy,'Order shortage review')
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5})
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
  assert.equal(inspect('(select count(*) from tailor_stock_events)'),0)
  assert.equal(inspect('(select count(*) from tailor_order_reservations)'),0)
  fail(shortageApprove(900,preview.revision,{...shortageTask(),quantity:4}),/another operation/)
})
test('shortage approval rejects stock/order/mapping/queue changes after the preview', () => {
  for (const change of [
    `update fabrics set "stockBreakdown"='{"M":6}' where id='outfit';`,
    `update production_orders set status='Cancelled' where id='review-order';`,
    `update online_sku_variants set size='L' where sku='BLUE-M';`,
    `insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','other',
      '{"productId":"outfit","platform":"Amazon","status":"pending","size":"M","quantity":1}');`,
  ]) {
    reset(); shortageOrder()
    const revision = shortagePreview().revision
    sql(change)
    fail(shortageApprove(901,revision),/SHORTAGE_CHANGED/)
    assert.equal(inspect(`(select count(*) from tailor_floor_documents where document_id like 'shortage:%')`),0)
  }
})
test('shortage concurrent approvals against the same snapshot create at most one task', async () => {
  reset(); shortageOrder()
  const revision = shortagePreview().revision
  const run = statement => new Promise(resolve => {
    const child = execFile('psql',args,{encoding:'utf8'},(error,stdout,stderr) => resolve({error,stdout,stderr}))
    child.stdin.end(statement)
  })
  const results = await Promise.all([run(shortageApprove(902,revision)),run(shortageApprove(903,revision))])
  assert.equal(results.filter(result=>!result.error).length,1)
  assert.match(results.find(result=>result.error).stderr,/SHORTAGE_CHANGED/)
  assert.equal(inspect(`(select count(*) from tailor_floor_documents where document_id like 'shortage:%')`),1)
})
test('shortage RPCs are service-only and do not reactivate automatic order-demand generation', () => {
  reset(); shortageOrder()
  fail('set role authenticated; select tailor_order_shortage_review();',/permission denied/)
  fail(`set role authenticated; ${shortageApprove(904,shortagePreview().revision)}`,/permission denied/)
  sql(`select tailor_sync_order('review-order','[{"productId":"outfit","size":"M","quantity":8}]',false);`)
  assert.equal(inspect('(select count(*) from tailor_floor_documents)'),0)
})

test('both fabrics are costed separately, validated and atomically deducted only once on receipt', () => {
  reset()
  sql(`insert into fabrics(id,name,type,"currentLength","costPerMeter") values('trim','Trim fabric','fabric',1,80);`)
  const secondFabric = { fabricId:'trim', plannedMetres:2 }
  fail(commit(create(41, {secondFabric:{...secondFabric,fabricId:'fabric'}})),/different fabrics/)
  fail(`set role authenticated; ${commit(create(41,{secondFabric}))}`,/permission denied/)
  sql(commit(create(41,{secondFabric})))
  assert.equal(inspect('tailor_production_costing_workspace()').supportsSecondFabric,true)
  assert.deepEqual(batch().fabricPlan.map(line=>[line.fabricId,line.plannedMetres,line.fabricCostPerMetre]),[['fabric',2,200],['trim',2,80]])
  assert.equal(batch().estimatedTotalCost,1060)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
  sql(commit({action:'start',requestId:uid(42),expectedRevision:0,batchId:batch().id}))
  const receipt = {action:'receive',requestId:uid(43),expectedRevision:1,batchId:batch().id,date:'2026-10-31',
    actualFabricMetres:1.5,accepted:{'Custom size':2},rejected:{},rework:{},imageUrls:{},confirmed:true}
  fail(commit(receipt),/actual second fabric metres/)
  fail(commit({...receipt,actualSecondFabricMetres:1.25}),/Insufficient fabric stock for Trim fabric/)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='trim')`),1)
  assert.equal(batch().revision,1)
  assert.equal(inspect('(select count(*) from tailor_production_costing_receipts)'),0)
  sql(`update fabrics set "currentLength"=3,"costPerMeter"=100 where id='trim';`)
  const received = {...receipt,actualSecondFabricMetres:1.25}
  sql(commit(received)); sql(commit(received))
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),98.5)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='trim')`),1.75)
  const records = inspect('tailor_production_costing_workspace()').receipts
  assert.equal(records.length,1)
  assert.equal(records[0].actualFabricMetres,2.75)
  assert.equal(records[0].fabricCost,400)
  assert.deepEqual(records[0].fabricUsage.map(line=>[line.fabricId,line.actualMetres,line.fabricCost]),[['fabric',1.5,300],['trim',1.25,100]])
  assert.equal(batch().status,'completed')
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5})
})

test('independent production creates no tasks; Received deducts only fabric once', () => {
  reset()
  const request = create(1)
  sql(commit(request)); sql(commit(request))
  assert.equal(batch().taskId,null)
  assert.equal(inspect('(select count(*) from tailor_floor_documents)'),0)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
  sql(commit({action:'start',requestId:uid(2),expectedRevision:0,batchId:batch().id}))
  const receipt = {action:'receive',requestId:uid(3),expectedRevision:1,batchId:batch().id,date:'2026-10-31',
    actualFabricMetres:2,accepted:{'Custom size':2},rejected:{},rework:{},imageUrls:{},confirmed:true}
  sql(commit(receipt)); sql(commit(receipt))
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),98)
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5})
  assert.equal(inspect('(select count(*) from tailor_floor_documents)'),0)
  assert.equal(inspect('(select count(*) from tailor_production_costing_batches)'),1)
  assert.equal(batch().status,'completed')
  assert.equal(inspect('tailor_production_costing_workspace()').receipts[0].hasImages,false)
  assert.equal(inspect('(select (data->>\'earnedAmount\')::numeric from tailor_production_costing_receipts)'),0)
})
test('production rejects task links, changed retries, insufficient fabric and excess receipt quantities atomically', () => {
  reset()
  fail(commit(create(4,{sourceTaskId:'task'})),/independent/)
  sql(commit(create(5)))
  fail(commit(create(5,{plannedMetres:3})),/another operation/)
  sql(commit({action:'start',requestId:uid(6),expectedRevision:0,batchId:batch().id}))
  const receipt = {action:'receive',requestId:uid(7),expectedRevision:1,batchId:batch().id,date:'2026-10-31',
    actualFabricMetres:101,accepted:{'Custom size':2},rejected:{},rework:{},imageUrls:{},confirmed:true}
  fail(commit(receipt),/Insufficient fabric/)
  fail(commit({...receipt,actualFabricMetres:2,accepted:{'Custom size':3}}),/remaining quantity/)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
  assert.equal(inspect('(select count(*) from tailor_production_costing_receipts)'),0)
})
test('Cut receipt creates no follow-on work; partial rework and later receipt remain fabric-only', () => {
  reset(); sql(commit(create(8,{workType:'Cut',cuttingRate:100})))
  sql(commit({action:'start',requestId:uid(9),expectedRevision:0,batchId:batch().id}))
  const receipt = {action:'receive',requestId:uid(10),expectedRevision:1,batchId:batch().id,date:'2026-10-31',
    actualFabricMetres:2,accepted:{'Custom size':1},rejected:{},rework:{'Custom size':1},imageUrls:{},confirmed:true}
  sql(commit(receipt))
  sql(commit({...receipt,requestId:uid(11),expectedRevision:2,actualFabricMetres:0,accepted:{'Custom size':1},rework:{}}))
  assert.equal(batch().status,'completed')
  assert.equal(inspect('(select count(*) from tailor_production_costing_batches)'),1)
  assert.equal(inspect('(select count(*) from tailor_floor_documents)'),0)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),98)
})
test('BR/FC approved QC writes reference receipts only, never labels or sellable stock', () => {
  for (const platform of ['BR','FC']) {
    reset()
    sql(write('receipt',entry({platform,productId:'setup-product',product:'Setup only style'})))
    assert.equal(inspect('(select count(*) from tailor_store_stock_receipts)'),0)
    sql(write('receipt',{qcStatus:'approved'},true)); sql(write('receipt',{qcStatus:'approved'},true))
    const receipt = inspect('(select to_jsonb(r) from tailor_store_stock_receipts r)')
    assert.equal(receipt.store_id,platform.toLowerCase())
    assert.equal(receipt.data.itemType,'Tailoring stock')
    assert.deepEqual(receipt.sizes,{'Custom size':2})
    assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'),1)
    assert.equal(inspect('(select count(*) from inventory_units)'),0)
    assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5})
    assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
    fail(write('receipt',{qcStatus:'rejected'},true),/cannot be rejected/)
    fail(`delete from tailor_floor_documents where document_id='receipt'`,/audit cannot be deleted/)
  }
})
test('Online task QC adds custom finished stock once without fabric deduction or fabricated SKU', () => {
  reset(); sql(write('online',entry({platform:'Shopify / Website'})))
  sql(write('online',{qcStatus:'approved'},true)); sql(write('online',{qcStatus:'approved'},true))
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5,'Custom size':2})
  assert.equal(inspect('(select count(*) from tailor_store_stock_receipts)'),0)
  assert.equal(inspect('(select count(*) from online_sku_variants)'),1)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
})
test('photos and approval are required; rejected and Cut-only tasks never add finished stock', () => {
  reset(); sql(write('missing',entry({imageUrls:{}})))
  fail(write('missing',{qcStatus:'approved'},true),/photo required/)
  sql(write('missing',{qcStatus:'rejected'},true))
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'),0)
  sql(write('cut',entry({workType:'Cut',imageUrls:{chest:photos.chest}})))
  sql(write('cut',{qcStatus:'approved'},true))
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'),0)
  fail(write('direct',entry({qcStatus:'approved'})),/await QC/)
})
test('task start and source QC are atomic, partial and independent of Production', () => {
  reset()
  sql(`select tailor_write_task_document('priority_tasks','task',${json({product:'Blue dress',productId:'outfit',platform:'BR',
    size:'Custom size',quantity:3,status:'pending',workType:'Both',pieceRate:250,assignee:'Any'})},false,'Admin');`)
  const start = `select tailor_start_task_work('${uid(20)}','[{"taskId":"task","quantity":2}]','Tailor A','Admin','admin');`
  sql(start); sql(start)
  assert.equal(inspect(`(select (data->>'quantity')::integer from tailor_floor_documents where document_id='task')`),1)
  const live = inspect(`(select document_id from tailor_floor_documents where data->>'status'='in_progress')`)
  sql(write('source',entry({sourceTasks:[{taskId:live,quantity:2}]})))
  assert.equal(inspect(`(select data->>'status' from tailor_floor_documents where document_id='${live}')`),'completed')
  sql(write('source',entry({sourceTasks:[{taskId:live,quantity:2}]})))
  sql(write('source',{qcStatus:'approved'},true))
  assert.equal(inspect('(select count(*) from tailor_production_costing_batches)'),0)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
})
test('historical approved ledger is not replayed and received work details cannot be changed', () => {
  reset()
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('ledger','history',${json(entry({qcStatus:'approved'}))});`)
  sql(write('history',{note:'Old record'},true))
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'),0)
  sql(write('new',entry())); sql(write('new',{qcStatus:'approved'},true))
  fail(write('new',{sizes:{M:100},totalPieces:100},true),/details are locked/)
  sql(write('new',{note:'Receipt checked'},true))
  fail(`set role service_role; delete from tailor_store_stock_receipts`,/permission denied/)
})
test('QC source identity requires the saved product name, not a cleaned display label', () => {
  reset()
  const product = '  Peacock Pichwai Top - Sleeveless, \t[https://example.com/image.jpg'
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','legacy-name',${json({
    product_name: product, product_id: 'outfit', order_number: 'ORDER-123', platform: 'BR',
    size: 'Custom size', quantity: 2, status: 'pending', workType: 'Both', pieceRate: 250, assignee: 'Any',
  })});`)
  sql(`select tailor_start_task_work('${uid(21)}','[{"taskId":"legacy-name","quantity":2}]','Tailor A','Admin','admin');`)
  const data = entry({ product, orderNumber: 'ORDER-123', sourceTasks: [{ taskId: 'legacy-name', quantity: 2 }] })
  fail(write('legacy-name-ledger', { ...data, product: 'Peacock Pichwai Top - Sleeveless' }), /QC must match its source tasks/)
  assert.equal(inspect(`(select data->>'status' from tailor_floor_documents where document_id='legacy-name')`), 'in_progress')
  assert.equal(inspect(`(select count(*) from tailor_floor_documents where collection_name='ledger')`), 0)
  sql(write('legacy-name-ledger', data))
  assert.equal(inspect(`(select data->>'status' from tailor_floor_documents where document_id='legacy-name')`), 'completed')
  assert.equal(inspect(`(select data->>'product' from tailor_floor_documents where document_id='legacy-name-ledger')`), product)
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'), 0)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 100)
})

test('unmatched Online QC can be explicitly linked through an audited correction before approval adds stock once', () => {
  reset()
  sql(write('unlinked-online', entry({ productId: null, product: 'Legacy display name', platform: 'Shopify / Website', sizes: { M: 2 } })))
  fail(write('unlinked-online', { qcStatus: 'approved' }, true), /unique Online Readymade outfit/)
  assert.equal(inspect(`(select data->>'qcStatus' from tailor_floor_documents where document_id='unlinked-online')`), 'pending')
  assert.equal(inspect(`(select "stockBreakdown"->>'M' from fabrics where id='outfit')`), '5')
  sql(`select tailor_correct_ledger_entry('unlinked-online','{"productId":"outfit","product":"Blue dress"}'::jsonb,'Admin');`)
  assert.equal(inspect(`(select count(*) from tailor_ledger_corrections where ledger_id='unlinked-online')`), 1)
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'), 0)
  assert.equal(inspect(`(select data->>'qcStatus' from tailor_floor_documents where document_id='unlinked-online')`), 'pending')
  sql(write('unlinked-online', { qcStatus: 'approved' }, true))
  sql(write('unlinked-online', { qcStatus: 'approved' }, true))
  assert.equal(inspect(`(select "stockBreakdown"->>'M' from fabrics where id='outfit')`), '7')
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'), 1)
})

const listingRequest = (extra = {}) => ({ decision: 'combine', productId: 'outfit', listings: [
  { id: 'gid://shopify/Product/101', title: 'Sacred-Grove Vanaspati Halter Top', variants: [{ id: 'gid://shopify/ProductVariant/1001', sku: 'HALT-S', size: 'M' }] },
  { id: 'gid://shopify/Product/102', title: 'Sage Green Cotton Halter Neck Top', variants: [{ id: 'gid://shopify/ProductVariant/1002', sku: '', size: 'M' }] },
], ...extra })
const reviewListings = (request, apply = false, revision = null) => `select review_online_listings(${json(request)},'Admin',${apply},${revision ? `'${revision}'` : 'null'});`

test('listing combinations preview quantities without stock writes and require a current explicit confirmation', () => {
  reset()
  const request = listingRequest()
  const preview = JSON.parse(sql(reviewListings(request)))
  assert.deepEqual(preview.stockBreakdown, { M: 5 })
  assert.equal(preview.stockChanged, false)
  assert.equal(inspect('(select count(*) from online_listing_links)'), 0)
  fail(reviewListings(request, true, 'a'.repeat(32)), /changed since preview/)
  sql(reviewListings(request, true, preview.revision))
  assert.equal(inspect('(select count(*) from online_listing_links)'), 2)
  assert.equal(inspect('(select count(*) from online_listing_variant_links)'), 2)
  assert.equal(inspect('(select count(*) from online_listing_audit)'), 1)
  assert.equal(inspect(`(select "stockBreakdown"->>'M' from fabrics where id='outfit')`), '5')
  assert.equal(inspect('(select count(*) from inventory_events)'), 0)
  assert.equal(inspect('(select count(*) from inventory_units)'), 0)
  fail(reviewListings(request, true, preview.revision), /changed since preview/)
})

test('listing preview becomes stale if physical stock changes; keep separate saves a review without links', () => {
  reset()
  const request = listingRequest()
  const revision = JSON.parse(sql(reviewListings(request))).revision
  sql(`update fabrics set "stockBreakdown"='{"M":6}' where id='outfit';`)
  fail(reviewListings(request, true, revision), /changed since preview/)
  const separate = listingRequest({ decision: 'separate', productId: null })
  const preview = JSON.parse(sql(reviewListings(separate)))
  sql(reviewListings(separate, true, preview.revision))
  assert.equal(inspect('(select count(*) from online_listing_links)'), 0)
  assert.equal(inspect(`(select decision from online_listing_decisions)`), 'separate')
})

test('reviewed listing titles let pending Online QC find its confirmed stock pool, idempotently', () => {
  reset()
  const request = listingRequest()
  sql(reviewListings(request, true, JSON.parse(sql(reviewListings(request))).revision))
  sql(write('listing-qc', entry({ productId: null, product: request.listings[1].title, platform: 'Shopify / Website', sizes: { M: 2 } })))
  sql(write('listing-qc', { qcStatus: 'approved' }, true))
  sql(write('listing-qc', { qcStatus: 'approved' }, true))
  assert.equal(inspect(`(select "stockBreakdown"->>'M' from fabrics where id='outfit')`), '7')
  assert.equal(inspect(`(select data->>'productId' from tailor_floor_documents where document_id='listing-qc')`), 'outfit')
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'), 1)
})

test('listing mapping conflicts fail atomically and old SKU Master cannot override reviewed ownership', () => {
  reset()
  const request = listingRequest()
  sql(reviewListings(request, true, JSON.parse(sql(reviewListings(request))).revision))
  const conflicting = listingRequest({ productId: 'fabric' })
  fail(reviewListings(conflicting), /existing Online Readymade outfit/)
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('other','Different outfit','outfit','{}');`)
  fail(reviewListings(listingRequest({ productId: 'other' })), /different inventory item/)
  fail(`insert into online_sku_variants(sku,product_id,size,shopify_variant_id,shopify_product_id,product_title,variant_title,updated_by)
    values('HALT-S','other','M','gid://shopify/ProductVariant/999','gid://shopify/Product/999','Other','M','Admin');`, /conflicts with a reviewed/)
  assert.equal(inspect('(select count(*) from online_listing_links)'), 2)
  assert.equal(inspect('(select count(*) from online_listing_audit)'), 1)
  fail(`set role anon; select review_online_listings(${json(request)},'spoof');`, /permission denied/)
})
test('historical linked production is preserved read-only without replaying fabric or stock', () => {
  reset()
  sql(`set poshakh.costing_commit='on';
    insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','old-task','{"status":"pending","costingBatchId":"${uid(30)}"}');
    insert into tailor_production_costing_batches(id,task_id,data) values('${uid(30)}','old-task',${json({status:'queued',productId:'outfit',fabricId:'fabric',sizes:{M:2}})});`)
  fail(commit({action:'start',requestId:uid(31),expectedRevision:0,batchId:uid(30)}),/Historical linked batches are read-only/)
  assert.equal(inspect(`(select data->>'status' from tailor_floor_documents where document_id='old-task')`),'pending')
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
})
test('BR/FC Setup styles and Custom size can be edited while start permission and quantity remain guarded', () => {
  reset()
  sql(`select tailor_write_task_document('priority_tasks','setup',${json({product:'Setup style',platform:'FC',size:'M',quantity:2,status:'pending',assignee:'Tailor A',workType:'Stitch'})},false,'Admin');
    select tailor_manage_task('setup','edit','{"product":"Setup only revised","productId":"setup-only","size":"Custom size"}','Admin');`)
  assert.equal(inspect(`(select data->>'size' from tailor_floor_documents where document_id='setup')`),'Custom size')
  fail(`select tailor_start_task_work('${uid(40)}','[{"taskId":"setup","quantity":1}]','Tailor B','Tailor B','staff');`,/assigned to another/)
  fail(`select tailor_start_task_work('${uid(41)}','[{"taskId":"setup","quantity":3}]','Tailor A','Admin','admin');`,/exceeds queued/)
  fail(`select tailor_start_task_work('${uid(42)}','[{"taskId":"setup","quantity":0.5}]','Tailor A','Admin','admin');`,/integer/)
  assert.equal(inspect(`(select data->>'status' from tailor_floor_documents where document_id='setup')`),'pending')
})
test('agreed queued task rates persist through Live and QC; started rates cannot be changed', () => {
  for (const [index, pieceRate] of [175.5, 0].entries()) {
    reset()
    const task = { product:'Blue dress',productId:'outfit',platform:'BR',size:'Custom size',quantity:2,status:'pending',assignee:'Tailor A',workType:'Both',pieceRate:250 }
    sql(`select tailor_write_task_document('priority_tasks','rated',${json(task)},false,'Admin');
      select tailor_manage_task('rated','edit',${json({pieceRate})},'Admin');`)
    fail(`select tailor_manage_task('rated','edit','{"pieceRate":-1}','Admin');`,/Invalid piece rate/)
    sql(`select tailor_start_task_work('${uid(50 + index)}','[{"taskId":"rated","quantity":2}]','Tailor A','Admin','admin');`)
    assert.equal(inspect(`(select (data->>'pieceRate')::numeric from tailor_floor_documents where document_id='rated')`),pieceRate)
    fail(`select tailor_manage_task('rated','edit','{"pieceRate":999}','Admin');`,/work already started/)
    fail(write('rated-ledger',entry({pieceRate:999,sourceTasks:[{taskId:'rated',quantity:2}]})),/match|source/i)
    sql(write('rated-ledger',entry({pieceRate,sourceTasks:[{taskId:'rated',quantity:2}]})))
    sql(write('rated-ledger',{qcStatus:'approved'},true))
    assert.equal(inspect(`(select (data->>'amount')::numeric from tailor_floor_documents where document_id='rated-ledger')`),pieceRate * 2)
    assert.equal(inspect('(select count(*) from tailor_store_stock_receipts)'),1)
    assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
  }
})
test('product-name repair fixes only exact ID-valued queued manual tasks and is idempotent without stock writes', () => {
  reset()
  const task = { product:'outfit',platform:'BR',size:'M',quantity:1,status:'pending',assignee:'Tailor A',workType:'Both',pieceRate:175.5 }
  const cases = {
    repair: task,
    missing: { ...task, product:'missing-product-id' },
    name: { ...task, product:'Blue dress' },
    linked: { ...task, linkedOrderId:'order' },
    started: { ...task, status:'in_progress' },
    completed: { ...task, status:'completed' },
    identified: { ...task, productId:'outfit' },
    deleted: { ...task, deletedAt:'2026-10-31' },
  }
  for (const [id, data] of Object.entries(cases)) sql(`select set_config('poshakh.live_start','${id}',false); insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','${id}',${json(data)});`)
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('ledger','history',${json(entry({product:'outfit'}))});`)
  const migration = readFileSync('supabase/migrations/20261031070000_repair_tailor_task_product_names.sql','utf8')
  sql(migration)
  const repaired = inspect(`(select data from tailor_floor_documents where document_id='repair')`)
  assert.equal(repaired.product,'Blue dress')
  assert.equal(repaired.productId,'outfit')
  assert.equal(repaired.pieceRate,175.5)
  assert.equal(repaired.quantity,1)
  for (const [id, data] of Object.entries(cases).filter(([id]) => id !== 'repair')) {
    assert.deepEqual(inspect(`(select data from tailor_floor_documents where document_id='${id}')`),data,id)
  }
  const afterFirst = inspect(`(select jsonb_agg(to_jsonb(d) order by document_id) from tailor_floor_documents d)`)
  sql(migration)
  assert.deepEqual(inspect(`(select jsonb_agg(to_jsonb(d) order by document_id) from tailor_floor_documents d)`),afterFirst)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5})
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'),0)
  assert.equal(inspect('(select count(*) from inventory_operations)'),0)
  sql(`select tailor_start_task_work('${uid(60)}','[{"taskId":"repair","quantity":1}]','Tailor A','Admin','admin');`)
  sql(write('repaired-ledger',entry({sizes:{M:1},totalPieces:1,pieceRate:175.5,sourceTasks:[{taskId:'repair',quantity:1}]})))
  assert.equal(inspect(`(select data->>'product' from tailor_floor_documents where document_id='repaired-ledger')`),'Blue dress')
})

const correct = (id, updates) => `select tailor_correct_ledger_entry('${id}',${json(updates)},'Admin');`
const courierLines = quantity => [{ productId:'outfit',size:'M',quantity }]
const courierEvent = (id, awb, status = 'PICKED UP', extra = {}) => sql(`insert into courier_tracking_events(id,event_key,payload) values('${uid(id)}','event-${id}',${json({awb,order_id:'123',current_status:status,is_return:false,...extra})});`)
const courierApply = (id, awb, quantity, expected = 3) => `select apply_courier_pickup_stock('${uid(id)}','courier-order','${awb}',${json(courierLines(quantity))},${json(courierLines(expected))});`
function courierOrder(extra = '') {
  sql(`insert into production_orders(id,platform,"orderNumber",status,"createdAt","fulfillmentStatus")
    values('courier-order','Shopify','123','Order Placed',now()-interval '1 day','UNFULFILLED'); ${extra}`)
}
test('courier policy defaults off; enabling preserves stock and blocks Shopify/manual dispatch until pickup', () => {
  reset(); courierOrder()
  assert.equal(inspect('(select enabled from courier_stock_settings)'),false)
  sql(`select configure_courier_stock(true,'Admin');`)
  assert.equal(inspect(`(select count(*) from courier_stock_eligible where order_id='courier-order')`),1)
  assert.equal(inspect(`tailor_sync_order('courier-order',${json(courierLines(3))},true)->>'state'`),'awaiting_courier_pickup')
  fail(`select tailor_dispatch_order('courier-order','request',${json(courierLines(3))},'Admin');`,/courier pickup stock/)
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5})
  assert.equal(inspect('(select count(*) from courier_stock_shipments)'),0)
})
test('courier partial shipments deduct actual quantities once, transit retries never rededuct, full receipt completes order', () => {
  reset(); courierOrder(`select configure_courier_stock(true,'Admin');`)
  courierEvent(301,'AWB-1')
  assert.equal(inspect(`(${courierApply(301,'AWB-1',1).replace(/^select |;$/g,'')})->>'state'`),'partially_dispatched')
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`),4)
  assert.equal(inspect(`(select "stockDeductedAt" is null from production_orders where id='courier-order')`),true)
  courierEvent(302,'AWB-1','IN TRANSIT')
  sql(courierApply(302,'AWB-1',1)); sql(courierApply(302,'AWB-1',1))
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`),4)
  fail(courierApply(302,'AWB-1',2),/different order items/)
  fail(`select configure_courier_stock(false,'Admin');`,/partial courier shipments/)
  courierEvent(303,'AWB-2')
  sql(courierApply(303,'AWB-2',2))
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`),2)
  assert.equal(inspect(`(select "stockDeductedAt" is not null from production_orders where id='courier-order')`),true)
  sql(`select configure_courier_stock(false,'Admin');`)
  sql(`select tailor_sync_order('courier-order',${json(courierLines(3))},true);`)
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`),2)
  assert.equal(inspect('(select count(*) from courier_stock_shipments)'),2)
})
test('courier invalid statuses, returns, historical orders and already-deducted sales cannot replay stock', () => {
  reset(); courierOrder(`update production_orders set "fulfillmentStatus"='FULFILLED',status='Order Shipped (Completed)' where id='courier-order'; select configure_courier_stock(true,'Admin');`)
  courierEvent(304,'OLD-AWB')
  fail(courierApply(304,'OLD-AWB',1),/Historical order/)
  sql(`insert into courier_stock_eligible values('courier-order');`)
  courierEvent(305,'SCHEDULED','PICKUP SCHEDULED')
  fail(courierApply(305,'SCHEDULED',1),/outbound pickup/)
  courierEvent(306,'RETURN','IN TRANSIT',{is_return:true})
  fail(courierApply(306,'RETURN',1),/outbound pickup/)
  sql(`update production_orders set "stockDeductedAt"=now() where id='courier-order';`)
  sql(courierApply(304,'OLD-AWB',1))
  assert.equal(inspect(`(select state from courier_tracking_events where id='${uid(304)}')`),'ignored')
  assert.equal(inspect('(select count(*) from courier_stock_shipments)'),0)
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5})
})
test('courier over-shipment and insufficient-stock errors roll back shipment receipts and every stock line', () => {
  reset(); courierOrder(`select configure_courier_stock(true,'Admin');`)
  courierEvent(307,'TOO-MUCH')
  fail(courierApply(307,'TOO-MUCH',4),/exceeds remaining/)
  fail(courierApply(307,'TOO-MUCH',6,6),/Insufficient/)
  assert.equal(inspect('(select count(*) from courier_stock_shipments)'),0)
  assert.equal(inspect('(select count(*) from tailor_stock_events)'),0)
  assert.equal(inspect(`(select state from courier_tracking_events where id='${uid(307)}')`),'pending')
  sql(courierApply(307,'TOO-MUCH',2))
  courierEvent(308,'NEXT')
  fail(courierApply(308,'NEXT',2),/exceeds remaining/)
  assert.equal(inspect('(select count(*) from courier_stock_shipments)'),1)
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`),3)
})
test('courier multi-product stock failure rolls back deductions on earlier products', () => {
  reset(); courierOrder(`select configure_courier_stock(true,'Admin');`)
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('zzoutfit','Missing stock','outfit','{"M":0}');`)
  courierEvent(310,'MULTI')
  const lines = [...courierLines(1),{productId:'zzoutfit',size:'M',quantity:1}]
  fail(`select apply_courier_pickup_stock('${uid(310)}','courier-order','MULTI',${json(lines)},${json(lines)});`,/Insufficient/)
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`),5)
  assert.equal(inspect('(select count(*) from courier_stock_shipments)'),0)
  assert.equal(inspect('(select count(*) from tailor_stock_events)'),0)
})
test('concurrent pickup and transit events for the same AWB deduct stock once', async () => {
  reset(); courierOrder(`select configure_courier_stock(true,'Admin');`)
  courierEvent(311,'CONCURRENT','PICKED UP')
  courierEvent(312,'CONCURRENT','IN TRANSIT')
  const run = statement => new Promise((resolve,reject) => {
    const child = execFile('psql',args,{encoding:'utf8'},(error,stdout,stderr) => error ? reject(new Error(stderr || error.message)) : resolve(stdout))
    child.stdin.end(statement)
  })
  await Promise.all([run(courierApply(311,'CONCURRENT',1)),run(courierApply(312,'CONCURRENT',1))])
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`),4)
  assert.equal(inspect('(select count(*) from courier_stock_shipments)'),1)
  assert.equal(inspect(`(select count(*) from courier_tracking_events where state='processed')`),2)
})
test('courier mutations are service-only and prior manual partial dispatch requires reconciliation', () => {
  reset(); courierOrder(`select configure_courier_stock(true,'Admin');`)
  courierEvent(309,'PARTIAL')
  sql(`insert into tailor_order_links(order_id,platform,order_number) values('courier-order','Shopify','123');
    insert into tailor_order_reservations(order_id,product_id,size,quantity,dispatched_quantity) values('courier-order','outfit','M',3,1);`)
  fail(courierApply(309,'PARTIAL',1),/Prior partial/)
  for (const role of ['anon','authenticated']) {
    fail(`set role ${role}; select configure_courier_stock(true,'Admin');`,/permission denied/)
    fail(`set role ${role}; ${courierApply(309,'PARTIAL',1)}`,/permission denied/)
    fail(`set role ${role}; select * from courier_tracking_events;`,/permission denied/)
  }
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),{M:5})
})
test('pending ledger corrections are audited, validate inputs and preserve source task consumption', () => {
  reset()
  sql(`select tailor_write_task_document('priority_tasks','source-task',${json({product:'Blue dress',productId:'outfit',platform:'BR',size:'Custom size',quantity:2,status:'pending',assignee:'Tailor A',workType:'Both',pieceRate:250})},false,'Admin');
    select tailor_start_task_work('${uid(70)}','[{"taskId":"source-task","quantity":2}]','Tailor A','Admin','admin');`)
  sql(write('correctable',entry({sourceTasks:[{taskId:'source-task',quantity:2}]})))
  sql(correct('correctable',{pieceRate:175.5,product:'Corrected custom work',productId:null,sizes:{M:3},totalPieces:3,platform:'FC',orderNumber:'Corrected',workType:'Stitch',tailor:'Tailor B'}))
  const corrected = inspect(`(select data from tailor_floor_documents where document_id='correctable')`)
  assert.equal(corrected.amount,526.5)
  assert.equal(corrected.platform,'FC')
  assert.equal(corrected.product,'Corrected custom work')
  assert.deepEqual(corrected.sourceTasks,[{taskId:'source-task',quantity:2}])
  assert.equal(inspect(`(select data->>'status' from tailor_floor_documents where document_id='source-task')`),'completed')
  fail(correct('correctable',{pieceRate:-1}),/Invalid tailor rate/)
  fail(correct('correctable',{totalPieces:99}),/Size quantities/)
  fail(correct('correctable',{sourceTasks:[]}),/cannot be corrected/)
  fail(correct('correctable',{qcStatus:'approved'}),/separate QC/)
  assert.equal(inspect(`(select count(*) from tailor_ledger_corrections where ledger_id='correctable')`),1)
  sql(write('correctable',{qcStatus:'approved'},true))
  assert.equal(inspect(`(select store_id from tailor_store_stock_receipts where ledger_id='correctable')`),'fc')
  assert.deepEqual(inspect(`(select sizes from tailor_store_stock_receipts where ledger_id='correctable')`),{M:3})
})
test('approved rate corrections change only payment with immutable audit and no receipt or stock replay', () => {
  reset(); sql(write('approved',entry({platform:'Shopify / Website'}))); sql(write('approved',{qcStatus:'approved'},true))
  const stock = inspect(`(select "stockBreakdown" from fabrics where id='outfit')`)
  const receipt = inspect(`(select to_jsonb(r) from tailor_task_stock_receipts r where ledger_id='approved')`)
  sql(correct('approved',{pieceRate:100}))
  assert.equal(inspect(`(select (data->>'amount')::numeric from tailor_floor_documents where document_id='approved')`),200)
  sql(correct('approved',{pieceRate:100}))
  assert.equal(inspect(`(select count(*) from tailor_ledger_corrections where ledger_id='approved')`),1)
  sql(correct('approved',{pieceRate:0}))
  assert.equal(inspect(`(select (data->>'amount')::numeric from tailor_floor_documents where document_id='approved')`),0)
  fail(correct('approved',{platform:'BR'}),/stock details are locked/)
  fail(correct('approved',{sizes:{M:9},totalPieces:9}),/stock details are locked/)
  fail(`select tailor_void_ledger_entry('approved','Admin');`,/cannot be deleted/)
  assert.deepEqual(inspect(`(select "stockBreakdown" from fabrics where id='outfit')`),stock)
  assert.deepEqual(inspect(`(select to_jsonb(r) from tailor_task_stock_receipts r where ledger_id='approved')`),receipt)
  fail(`set role service_role; delete from tailor_ledger_corrections;`,/permission denied/)
})
test('Delete voids pending task QC once without returning work to Live or affecting stock', () => {
  reset()
  sql(`select tailor_write_task_document('priority_tasks','void-task',${json({product:'Blue dress',productId:'outfit',platform:'BR',size:'Custom size',quantity:2,status:'pending',assignee:'Tailor A',workType:'Both',pieceRate:250})},false,'Admin');
    select tailor_start_task_work('${uid(71)}','[{"taskId":"void-task","quantity":2}]','Tailor A','Admin','admin');`)
  sql(write('voidable',entry({sourceTasks:[{taskId:'void-task',quantity:2}]})))
  sql(`select tailor_void_ledger_entry('voidable','Admin'); select tailor_void_ledger_entry('voidable','Admin');`)
  assert.equal(inspect(`(select data->>'status' from tailor_floor_documents where document_id='void-task')`),'completed')
  const voided = inspect(`(select data from tailor_floor_documents where document_id='voidable')`)
  assert.equal(voided.qcStatus,'voided')
  assert.equal(voided.amount,0)
  assert.ok(voided.voidedAt)
  assert.equal(inspect(`(select count(*) from tailor_ledger_corrections where ledger_id='voidable')`),1)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`),100)
  assert.equal(inspect('(select count(*) from tailor_task_stock_receipts)'),0)
  fail(write('voidable',{qcStatus:'approved'},true),/Voided/)
  fail(correct('voidable',{pieceRate:99}),/Voided/)
  fail(`delete from tailor_floor_documents where document_id='voidable';`,/Voided/)
  fail(`set role authenticated; select tailor_void_ledger_entry('voidable','Spoof');`,/permission denied/)
})
