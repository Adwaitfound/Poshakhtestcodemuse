import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { readFileSync, mkdirSync, existsSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { once } from 'node:events'

// Always an isolated local cluster; never app credentials, remote SQL, or the shared 55440 runner.
const directory = join(process.cwd(), '.tailor-production-costing-test-db')
const url = 'postgresql://postgres@127.0.0.1:55448/postgres'
let started = false
const args = [url, '-X', '-A', '-t', '-q', '-v', 'ON_ERROR_STOP=1']
const sql = statement => execFileSync('psql', args, { input: statement, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'] }).trim()
const json = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const uid = n => `31000000-0000-4000-8000-${String(n).padStart(12, '0')}`
const create = (n = 1, extra = {}) => ({ action: 'create', requestId: uid(n), expectedRevision: 0, productId: 'outfit', sizes: { M: 10 },
  workType: 'Both', plannedMetres: 5, cuttingRate: 0, stitchingRate: 250, accessoriesCost: 0, packagingCost: 0, otherCost: 0,
  tailor: 'Tailor A', date: '2026-10-31', ...extra })
const command = (value, actor = 'Admin', role = 'admin') => `select tailor_production_costing_commit(${json(value)},'${actor}','${role}');`
const inspect = expression => JSON.parse(sql(`select to_jsonb(${expression});`).split('\n').at(-1))
const batch = () => inspect(`tailor_production_costing_workspace()` ).batches.find(b => !b.parentBatchId)
const photos = { chest: 'https://example.com/chest.jpg', waist: 'https://example.com/waist.jpg', hip: 'https://example.com/hip.jpg' }
const receive = (n, b, extra = {}) => ({ action: 'receive', requestId: uid(n), expectedRevision: b.revision, batchId: b.id,
  date: '2026-10-31', actualFabricMetres: 5, accepted: { M: 10 }, rejected: {}, rework: {}, imageUrls: photos, confirmed: true, ...extra })
const fails = (statement, pattern) => assert.throws(() => sql(statement), error => pattern.test(error.stderr || error.message))
function reset() {
  sql(`truncate tailor_production_costing_requests,tailor_production_costing_receipts,tailor_production_costing_batches,
    tailor_floor_documents,tailor_stock_events,tailor_order_reservations,tailor_order_links,tailor_production_batches,
    inventory_events,inventory_operations,inventory_units,inventory_rack_periods,online_sku_channels,online_sku_variants,fabrics cascade;
    insert into fabrics(id,name,type,"currentLength","costPerMeter") values('fabric','Blue fabric','fabric',100,200);
    insert into fabrics(id,name,type,sku,"parentFabricId","lengthRequiredPerOutfit","stockBreakdown")
      values('outfit','Blue dress','outfit','BLUE','fabric',0.5,'{"M":5,"L":0}');
    insert into online_sku_variants(sku,product_id,size,shopify_variant_id,shopify_product_id,product_title,variant_title,updated_by)
      values('BLUE-M','outfit','M','gid://shopify/ProductVariant/1','gid://shopify/Product/1','Blue dress','M','Admin'),
      ('BLUE-L','outfit','L','gid://shopify/ProductVariant/2','gid://shopify/Product/1','Blue dress','L','Admin');`)
}
before(() => {
  if (existsSync(directory)) throw new Error('Costing test cluster already exists; refusing to overwrite it')
  mkdirSync(directory)
  execFileSync('initdb', ['-D', directory, '-A', 'trust', '-U', 'postgres'], { stdio: ['ignore', 'ignore', 'pipe'] })
  execFileSync('pg_ctl', ['-D', directory, '-l', join(directory, 'server.log'), '-o', `-p 55448 -h 127.0.0.1 -k "${process.cwd()}"`, '-w', 'start'], { stdio: 'pipe' })
  started = true
  // Reuse the established baseline DDL and migration order, without running its server or tests.
  const baseline = readFileSync('scripts/test-tailor-workflow.mjs', 'utf8').split('  const result =')[0]
  const schema = baseline.match(/input: `([\s\S]*?)`, stdio:/)[1]
  sql(schema)
  const migrations = [...baseline.matchAll(/'(?:supabase\/migrations\/)?(\d{14}_[^']+\.sql)'/g)].map(m => m[1])
  for (const migration of [...migrations, '20261027020000_simple_online_stock.sql', '20261028000000_online_readymade_manual_stock.sql',
    '20261030070000_retire_readymade_tailor_floor.sql', '20261030080000_retire_production_line.sql',
    '20261030090000_online_sku_master.sql', '20261031020000_restore_readymade_tailor_floor.sql',
    '20261031030000_tailor_production_costing.sql', '20261031050000_tailor_source_plan_defaults.sql']) {
    sql(readFileSync(`supabase/migrations/${migration}`, 'utf8'))
  }
})
test('imported name-only task converts using unique exact outfit without editing source during planning', () => {
  reset()
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values
    ('priority_tasks','firebase-task','{"product":"Blue dress","size":"M","quantity":10,"status":"pending","workType":"Both","pieceRate":250}');
    update fabrics set "stitchingCost"=250 where id='outfit';`)
  assert.equal(inspect('tailor_production_costing_workspace()').products[0].stitchingCost, 250)
  sql(command(create(80, { sourceTaskId: 'firebase-task' })))
  assert.equal(batch().taskId, 'firebase-task')
  assert.equal(batch().productId, 'outfit')
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 100)
  reset()
  sql(`insert into fabrics(id,name,type) values('duplicate','Blue dress','outfit');
    insert into tailor_floor_documents(collection_name,document_id,data) values
    ('priority_tasks','firebase-task','{"product":"Blue dress","size":"M","quantity":10,"status":"pending"}');`)
  fails(command(create(81, { sourceTaskId: 'firebase-task' })), /unique exact outfit/)
  assert.equal(inspect(`(select count(*) from tailor_production_costing_batches)`), 0)
})
after(() => {
  if (started) execFileSync('pg_ctl', ['-D', directory, '-m', 'immediate', '-w', 'stop'], { stdio: 'pipe' })
  if (existsSync(directory)) rmSync(directory, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
})

test('creation and start snapshot canonical identity and inventory price without changing stock', () => {
  reset()
  sql(command(create()))
  const b = batch()
  assert.equal(b.estimatedCostPerPiece, 350)
  assert.equal(b.fabricCostPerMetre, 200)
  assert.deepEqual(b.variants, [{ sku: 'BLUE-M', size: 'M' }])
  assert.equal(b.status, 'queued')
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 100)
  sql(command({ action: 'start', requestId: uid(2), batchId: b.id, expectedRevision: 0 }))
  assert.equal(batch().status, 'in_production')
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 100)
  assert.equal(inspect(`(select data->>'status' from tailor_floor_documents where document_id='${b.taskId}')`), 'in_progress')
  assert.equal(inspect(`(select count(*) from production_batches)`), 0)
})
test('confirmed receipt atomically deducts material, adds only accepted stock, and earns only labour', () => {
  reset()
  sql(command(create(1, { accessoriesCost: 100, packagingCost: 50, otherCost: 25 })))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  const request = receive(3, batch(), { accepted: { M: 8 }, rejected: { M: 1 }, rework: { M: 1 } })
  sql(command(request))
  sql(command(request))
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 95)
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`), 13)
  assert.equal(inspect(`(select count(*) from tailor_production_costing_receipts)`), 1)
  assert.equal(inspect(`(select (data->>'amount')::numeric from tailor_floor_documents where collection_name='ledger')`), 2000)
  assert.equal(inspect(`(select (data->>'totalPieces')::integer from tailor_floor_documents where collection_name='ledger')`), 8)
  assert.equal(batch().revision, 2)
  assert.equal(batch().status, 'in_production')
  assert.deepEqual(batch().reworkSizes, { M: 1 })
  sql(command(receive(4, batch(), { accepted: { M: 1 }, actualFabricMetres: 0 })))
  assert.equal(batch().status, 'completed')
  assert.equal(inspect(`(select sum((data->>'amount')::numeric) from tailor_floor_documents where collection_name='ledger')`), 2250)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 95)
})
test('Cut receipt creates linked Stitch work carrying material/cutting/extras exactly once', () => {
  reset()
  sql(command(create(1, { workType: 'Cut', cuttingRate: 50, stitchingRate: 250, accessoriesCost: 100 })))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  sql(command(receive(3, batch())))
  const workspace = inspect('tailor_production_costing_workspace()')
  const cut = workspace.batches.find(b => b.workType === 'Cut')
  const stitch = workspace.batches.find(b => b.workType === 'Stitch')
  assert.equal(cut.status, 'completed')
  assert.equal(stitch.parentBatchId, cut.id)
  assert.equal(stitch.carriedCost, 1600)
  assert.equal(stitch.cuttingRate, 0)
  assert.equal(stitch.estimatedCostPerPiece, 410)
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`), 5)
  assert.equal(inspect(`(select (data->>'amount')::numeric from tailor_floor_documents where collection_name='ledger')`), 500)
  sql(command({ action: 'start', requestId: uid(4), batchId: stitch.id, expectedRevision: 0 }))
  fails(command(receive(5, { ...stitch, revision: 1 })), /already deducted/)
  const request = receive(6, { ...stitch, revision: 1 }, { actualFabricMetres: 0 })
  sql(command(request)); sql(command(request))
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 95)
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`), 15)
  assert.equal(inspect(`(select sum((data->>'amount')::numeric) from tailor_floor_documents where collection_name='ledger')`), 3000)
  assert.equal(inspect(`(select count(*) from production_batches)`), 0)
  assert.equal(inspect(`(select count(*) from production_line)`), 0)
})
test('manual Stitch consumes explicitly selected future material but never charges unperformed cutting', () => {
  reset()
  fails(command(create(1, { workType: 'Stitch', cuttingRate: 50 })), /cannot charge cutting/)
  sql(command(create(1, { workType: 'Stitch' })))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  fails(command(receive(3, batch(), { actualFabricMetres: 0 })), /positive actual fabric/)
  sql(command(receive(3, batch())))
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 95)
  assert.equal(inspect(`(select (data->>'amount')::numeric from tailor_floor_documents where collection_name='ledger')`), 2500)
  assert.equal(batch().status, 'completed')
})
test('rework-only cutting retains material cost and later carries it once with no premature wages or outfits', () => {
  reset()
  sql(command(create(1, { workType: 'Cut', cuttingRate: 50 })))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  sql(command(receive(3, batch(), { accepted: {}, rework: { M: 10 } })))
  assert.equal(inspect(`(select count(*) from tailor_floor_documents where collection_name='ledger')`), 0)
  assert.equal(inspect(`(select count(*) from tailor_production_costing_batches)`), 1)
  sql(command(receive(4, batch(), { actualFabricMetres: 0 })))
  const child = inspect('tailor_production_costing_workspace()').batches.find(b => b.parentBatchId)
  assert.equal(child.carriedCost, 1500)
  assert.equal(child.estimatedCostPerPiece, 400)
  assert.deepEqual(batch().reworkSizes, { M: 0 })
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 95)
})
test('final rejected work consumes material but earns no wages or ledger production, preserving original policy', () => {
  reset()
  sql(command(create(1, { accessoriesCost: 100 })))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  sql(command(receive(3, batch(), { accepted: {}, rejected: { M: 10 } })))
  const receipt = inspect('tailor_production_costing_workspace()').receipts[0]
  assert.equal(receipt.earnedAmount, 0)
  assert.equal(receipt.fabricCost, 1000)
  assert.equal(receipt.actualTotalCost, 1100)
  assert.equal(receipt.actualCostPerAcceptedPiece, null)
  assert.equal(inspect(`(select count(*) from tailor_floor_documents where collection_name='ledger')`), 0)
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`), 5)
  assert.equal(batch().status, 'completed')
})
test('mixed Cut QC carries actual fabric and only accepted cutting wages to the Stitch child', () => {
  reset()
  sql(command(create(1, { workType: 'Cut', cuttingRate: 50, accessoriesCost: 100 })))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  sql(command(receive(3, batch(), { accepted: { M: 8 }, rejected: { M: 2 } })))
  const workspace = inspect('tailor_production_costing_workspace()')
  const child = workspace.batches.find(b => b.parentBatchId)
  assert.equal(workspace.receipts[0].earnedAmount, 400)
  assert.equal(workspace.receipts[0].actualTotalCost, 1500)
  assert.equal(child.carriedCost, 1500)
  assert.equal(child.estimatedTotalCost, 3500)
  assert.equal(inspect(`(select (data->>'amount')::numeric from tailor_floor_documents where collection_name='ledger')`), 400)
  assert.equal(inspect(`(select (data->>'totalPieces')::integer from tailor_floor_documents where collection_name='ledger')`), 8)
})
test('invalid price, size, quantities, photos, confirmation and stock underflow roll back all writes', () => {
  reset()
  sql(`update fabrics set "costPerMeter"=null where id='fabric';`)
  fails(command(create()), /Missing or invalid/)
  assert.equal(inspect(`(select count(*) from tailor_floor_documents)`), 0)
  sql(`update fabrics set "costPerMeter"=200 where id='fabric';`)
  fails(command(create(1, { sizes: { XS: 1 } })), /canonical SKU/)
  fails(command(create(1, { sizes: { M: 1.5 } })), /integer/)
  sql(command(create()))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  for (const [extra, pattern] of [
    [{ confirmed: false }, /confirmation/], [{ imageUrls: { chest: photos.chest } }, /QC photo/],
    [{ accepted: { M: 11 } }, /exceeds remaining/], [{ actualFabricMetres: 101 }, /Insufficient/],
    [{ accepted: { L: 1 } }, /exceeds remaining/],
  ]) fails(command(receive(3, batch(), extra)), pattern)
  assert.equal(batch().revision, 1)
  assert.equal(inspect(`(select count(*) from tailor_production_costing_receipts)`), 0)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 100)
})
test('request conflicts and stale revisions never mutate stock or task state', () => {
  reset(); sql(command(create()))
  fails(command(create(1, { plannedMetres: 6 })), /REQUEST_CONFLICT/)
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  fails(command(receive(3, { ...batch(), revision: 0 })), /REVISION_CONFLICT/)
  sql(command(receive(3, batch())))
  fails(command(receive(4, batch())), /Start the batch/)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 95)
})
test('partial selected Shopify task conversion conserves source quantities and metadata', () => {
  reset()
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','source',
    '{"productId":"outfit","product":"Blue dress","size":"M","quantity":12,"approvedQuantity":12,"status":"pending","approvedBy":"Admin","workType":"Both","pieceRate":250,"platform":"Shopify / Website","orderNumber":"#123","linkedOrderId":"original-order","createdBy":"Manual"}');`)
  sql(command(create(1, { sourceTaskId: 'source', sizes: { M: 5 } })))
  assert.equal(inspect(`(select (data->>'quantity')::integer from tailor_floor_documents where document_id='source')`), 7)
  assert.equal(batch().orderNumber, '#123')
  assert.equal(inspect(`(select data->>'linkedOrderId' from tailor_floor_documents where document_id='${batch().taskId}')`), 'original-order')
  fails(command(create(2, { sourceTaskId: 'source', sizes: { L: 1 } })), /do not match/)
  sql(command(create(2, { sourceTaskId: 'source', sizes: { M: 7 } })))
  assert.equal(inspect(`(select sum((data->>'quantity')::integer) from tailor_floor_documents where collection_name='priority_tasks')`), 12)
  assert.equal(inspect(`(select count(*) from tailor_floor_documents where collection_name='priority_tasks')`), 2)
  assert.equal(inspect(`(select count(*) from tailor_production_costing_batches)`), 2)
})
test('unapproved order tasks and started/historical work cannot be converted implicitly', () => {
  reset()
  sql(`select set_config('poshakh.task_approval','source',false);
    insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','source',
    '{"productId":"outfit","product":"Blue dress","size":"M","quantity":10,"status":"awaiting_approval","createdBy":"Order demand","platform":"Shopify / Website"}');`)
  fails(command(create(1, { sourceTaskId: 'source' })), /unstarted queued/)
  assert.equal(inspect(`(select count(*) from tailor_production_costing_batches)`), 0)
})
test('approved Shopify source conversion retains the same original task at full selected quantity', () => {
  reset()
  sql(`begin; select set_config('poshakh.live_start','source',true);
    insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','source',
    '{"productId":"outfit","product":"Blue dress","size":"M","quantity":10,"approvedQuantity":10,"status":"pending","approvedBy":"Admin","createdBy":"Order demand","platform":"Shopify / Website","orderNumber":"SHOP-10","linkedOrderId":"shop-order"}'); commit;`)
  sql(command(create(1, { sourceTaskId: 'source' })))
  assert.equal(batch().taskId, 'source')
  assert.equal(batch().platform, 'Shopify / Website')
  assert.equal(batch().orderNumber, 'SHOP-10')
  assert.equal(inspect(`(select count(*) from tailor_floor_documents where collection_name='priority_tasks')`), 1)
  fails(`delete from tailor_floor_documents where document_id='source';`, /Production costing/)
})
test('legacy APIs cannot change linked tasks or create a duplicate stock-blind ledger, payments still work', () => {
  reset(); sql(command(create()))
  const b = batch()
  fails(`select tailor_manage_task('${b.taskId}','delete','{}','Admin');`, /Production costing/)
  fails(`select tailor_write_document_manual_stock('priority_tasks','${b.taskId}','{"status":"completed"}',true,'Admin');`, /Production costing/)
  fails(`select tailor_write_document_manual_stock('ledger','unsafe','{"type":"production","product":"Blue dress","platform":"Shopify / Website","workType":"Both","sizes":{"M":1},"totalPieces":1,"pieceRate":250,"qcStatus":"pending"}',false,'Admin');`, /Production costing/)
  sql(`select tailor_write_document_manual_stock('ledger','payment','{"type":"payment","date":"2026-10-31","tailor":"Tailor A","amount":100}',false,'Admin');`)
  assert.equal(inspect(`(select (data->>'amount')::numeric from tailor_floor_documents where document_id='payment')`), 100)
})
test('saved prices remain frozen after inventory changes and proof detail persists without list payload duplication', () => {
  reset(); sql(command(create()))
  sql(`update fabrics set "costPerMeter"=999 where id='fabric';`)
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII='
  sql(command(receive(3, batch(), { imageUrls: { chest: png, waist: png, hip: png } })))
  const workspace = inspect('tailor_production_costing_workspace()')
  assert.equal(workspace.receipts[0].fabricCostPerMetre, 200)
  assert.equal(workspace.receipts[0].actualTotalCost, 3500)
  assert.deepEqual(workspace.receipts[0].imageUrls, {})
  assert.equal(workspace.receipts[0].hasImages, true)
  assert.equal(inspect(`tailor_production_costing_receipt('${uid(3)}')`).imageUrls.chest, png)
  fails(`update tailor_floor_documents set data=jsonb_set(data,'{amount}','1') where collection_name='ledger';`, /Production costing/)
})
test('admin-only confirmation and assigned staff start are enforced inside the RPC', () => {
  reset(); sql(command(create()))
  const b = batch()
  fails(command({ action: 'start', requestId: uid(2), batchId: b.id, expectedRevision: 0 }, 'Other tailor', 'staff'), /assigned batch/)
  sql(command({ action: 'start', requestId: uid(2), batchId: b.id, expectedRevision: 0 }, 'Tailor A', 'staff'))
  fails(command(receive(3, batch()), 'Tailor A', 'staff'), /Only admin/)
  assert.equal(batch().revision, 1)
  assert.equal(inspect(`has_function_privilege('anon','tailor_production_costing_commit(jsonb,text,text)','EXECUTE')`), false)
  assert.equal(inspect(`has_table_privilege('service_role','tailor_production_costing_batches','INSERT')`), false)
})
test('queue return and cancellation never adjust stock; no undo is allowed after receipts', () => {
  reset(); sql(command(create()))
  const b = batch()
  sql(command({ action: 'start', requestId: uid(2), batchId: b.id, expectedRevision: 0 }))
  sql(command({ action: 'return-to-queue', requestId: uid(3), batchId: b.id, expectedRevision: 1 }))
  assert.equal(batch().status, 'queued')
  sql(command({ action: 'cancel', requestId: uid(4), batchId: b.id, expectedRevision: 2 }))
  assert.equal(batch().status, 'cancelled')
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 100)
})
test('concurrent identical receipts serialize and add stock/earnings only once', async () => {
  reset(); sql(command(create()))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  const statement = command(receive(3, batch()))
  const children = [1, 2].map(() => {
    const child = spawn('psql', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdout.resume()
    let error = ''
    child.stderr.on('data', chunk => { error += chunk })
    child.stdin.end(statement)
    return { child, error: () => error }
  })
  await Promise.all(children.map(async ({ child, error }) => {
    const [code] = await once(child, 'exit'); assert.equal(code, 0, error())
  }))
  assert.equal(inspect(`(select count(*) from tailor_production_costing_receipts)`), 1)
  assert.equal(inspect(`(select ("stockBreakdown"->>'M')::integer from fabrics where id='outfit')`), 15)
})
test('concurrent distinct confirmations at one revision cannot over-receive the batch', async () => {
  reset(); sql(command(create()))
  sql(command({ action: 'start', requestId: uid(2), batchId: batch().id, expectedRevision: 0 }))
  const b = batch()
  const children = [3, 4].map(n => {
    const child = spawn('psql', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    child.stdout.resume()
    let error = ''
    child.stderr.on('data', chunk => { error += chunk })
    child.stdin.end(command(receive(n, b)))
    return { child, error: () => error }
  })
  const codes = await Promise.all(children.map(async ({ child, error }) => {
    const [code] = await once(child, 'exit')
    if (code !== 0) assert.match(error(), /REVISION_CONFLICT/)
    return code
  }))
  assert.equal(codes.filter(code => code === 0).length, 1)
  assert.equal(inspect(`(select count(*) from tailor_production_costing_receipts)`), 1)
  assert.equal(inspect(`(select "currentLength" from fabrics where id='fabric')`), 95)
})
