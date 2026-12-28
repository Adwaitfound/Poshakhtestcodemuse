import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { production, reset, sql, value, write } from './tailor-db.mjs'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const lines = `'[{"productId":"outfit","size":"M","quantity":2}]'::jsonb`
const count = () => value(`("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`)
function order(id = 'order', platform = 'Shopify') {
  sql(`insert into production_orders(id,platform,"orderNumber",status,"createdAt") values('${id}','${platform}','${id}','Order Placed',now());`)
}
function adjust(id, quantity, role = 'admin') {
  return sql(`select manual_inventory_adjustment('${id}','outfit','M',${quantity},'Test admin','${role}');`)
}
function load(path, overrides = {}, appended = '') {
  const compiled = ts.transpileModule(readFileSync(path, 'utf8') + appended, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
  const loaded = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || (appModule(name) || require(name)), loaded, loaded.exports)
  return loaded.exports
}

beforeEach(reset)

test('pending orders do not reserve stock, require matching, or generate shortage tasks', () => {
  order()
  sql(`update fabrics set "stockBreakdown"='{"M":0}' where id='outfit';`)
  assert.equal(JSON.parse(sql(`select tailor_sync_order('order','[]',false);`)).state, 'unreserved')
  sql(`select tailor_sync_order('order',${lines},false); select tailor_sync_order('order',${lines},false);`)
  for (const table of ['tailor_order_reservations', 'tailor_order_links', 'tailor_floor_documents', 'tailor_stock_events', 'tailor_stock_commitments']) {
    assert.equal(value(`count(*) from ${table}`), 0)
  }
  assert.equal(count(), 0)
})

test('old reservations and QC holds do not block simple stock removal; migration is repeatable and preserves history', () => {
  order()
  sql(`insert into tailor_order_links(order_id,platform,order_number) values('order','Shopify','order');
    insert into tailor_order_reservations values('order','outfit','M',5,0);
    insert into tailor_stock_events(event_key,product_id,size,quantity_delta,event_type,reference_id,performed_by)
      values('old-event','outfit','M',2,'qc_receipt','old-batch','Admin');`)
  sql(readFileSync('supabase/migrations/20261027020000_simple_online_stock.sql', 'utf8'))
  sql(readFileSync('supabase/migrations/20261027020000_simple_online_stock.sql', 'utf8'))
  assert.equal(count(), 5)
  assert.equal(value('quantity from tailor_order_reservations'), 5)
  assert.equal(value('count(*) from tailor_stock_events'), 1)
  assert.equal(value('count(*) from tailor_stock_commitments'), 0)
  const snapshot = JSON.parse(sql('select tailor_stock_availability();'))
  assert.equal(snapshot.outfit.M.available, 5)
  assert.equal(snapshot.outfit.M.reserved, 0)
  adjust('00000000-0000-4000-8000-000000000801', -5)
  assert.equal(count(), 0)
  assert.equal(value('quantity from tailor_order_reservations'), 5)
})

test('manual add/remove needs no barcodes, is retry-safe and rejects excess removal', () => {
  const add = '00000000-0000-4000-8000-000000000802'
  adjust(add, 2)
  adjust(add, 2)
  assert.equal(count(), 7)
  assert.equal(value(`count(*) from inventory_units where product_id='outfit'`), 0)
  adjust('00000000-0000-4000-8000-000000000803', -7)
  assert.equal(count(), 0)
  assert.equal(value(`count(*) from inventory_units where product_id='outfit'`), 0)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000804', -1), /Cannot remove more/)
  assert.equal(count(), 0)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000805', 1, 'staff'), /Administrator access/)
  assert.equal(count(), 0)
})

test('barcode mismatches and unavailable labels do not block online corrections or alter branch labels', () => {
  for (let n = 0; n < 7; n++) sql(`select create_inventory_unit('ONLINE-${n}','outfit','Test outfit','outfit',null,'M',null,1,'piece','online',null,null,'Admin');`)
  sql(`select create_inventory_unit('RESERVED','outfit','Test outfit','outfit',null,'M',null,1,'piece','online',null,null,'Admin');
    select record_inventory_event('RESERVED','reserve');
    select create_inventory_unit('TRANSIT','outfit','Test outfit','outfit',null,'M',null,1,'piece','online',null,null,'Admin');
    select record_inventory_event('TRANSIT','transfer_out');
    select create_inventory_unit('BRANCH','outfit','Test outfit','outfit',null,'M',null,1,'piece','br',null,null,'Admin');`)
  const operation = '00000000-0000-4000-8000-000000000811'
  adjust(operation, -2)
  adjust(operation, -2)
  assert.equal(count(), 3)
  assert.equal(value(`sum(current_quantity) from inventory_units where barcode like 'ONLINE-%'`), 3)
  assert.equal(value(`count(*) from inventory_events where reference_id='${operation}'`), 4)
  for (const barcode of ['RESERVED', 'TRANSIT', 'BRANCH']) assert.equal(value(`current_quantity from inventory_units where barcode='${barcode}'`), 1)
  adjust('00000000-0000-4000-8000-000000000812', -3)
  assert.equal(count(), 0)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000813', -1), /Cannot remove more/)
  assert.throws(() => adjust(operation, 2), /different request/)
  assert.equal(count(), 0)
})

test('manual stock policies can be reapplied and preserve size isolation and manual fabric additions', () => {
  sql(readFileSync('supabase/migrations/20261028000000_online_readymade_manual_stock.sql', 'utf8'))
  sql(readFileSync('supabase/migrations/20261028000000_online_readymade_manual_stock.sql', 'utf8'))
  sql(`update fabrics set "stockBreakdown"='{"M":5,"L":2}' where id='outfit';`)
  adjust('00000000-0000-4000-8000-000000000814', 3)
  assert.equal(count(), 8)
  assert.equal(value(`("stockBreakdown"->>'L')::numeric from fabrics where id='outfit'`), 2)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000815', 0.5), /whole pieces/)
  sql(`select manual_inventory_adjustment('00000000-0000-4000-8000-000000000816','fabric',null,2,'Admin','admin');`)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 102)
  assert.equal(value(`count(*) from inventory_units where product_id='fabric'`), 0)
})

test('manual fabric corrections support fractional metres, retries and removing all stock without labels', () => {
  const migration = readFileSync('supabase/migrations/20261217000000_online_fabric_manual_stock.sql', 'utf8')
  sql(migration)
  sql(migration)
  const add = `select manual_inventory_adjustment('00000000-0000-4000-8000-000000000821','fabric',null,2.375,'Admin','admin');`
  sql(add)
  sql(add)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 102.375)
  assert.equal(value(`count(*) from inventory_units where product_id='fabric'`), 0)
  const remove = `select manual_inventory_adjustment('00000000-0000-4000-8000-000000000822','fabric',null,-102.375,'Admin','admin');`
  sql(remove)
  sql(remove)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 0)
  assert.equal(value(`count(*) from inventory_operations`), 2)
  assert.throws(() => sql(add.replace('2.375', '3')), /different request/)
  assert.throws(() => sql(`select manual_inventory_adjustment(gen_random_uuid(),'fabric',null,-0.001,'Admin','admin');`), /Cannot remove more/)
  assert.throws(() => sql(`select manual_inventory_adjustment(gen_random_uuid(),'fabric',null,0.0001,'Admin','admin');`), /3 decimal places/)
  assert.throws(() => sql(`select manual_inventory_adjustment(gen_random_uuid(),'fabric',null,1,'Staff','staff');`), /Administrator access/)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 0)
})

test('fabric corrections reconcile stale available rolls without blocking on protected or branch labels', () => {
  sql(`update fabrics set "currentLength"=5 where id='fabric';`)
  for (const [barcode, location, quantity] of [['ROLL', 'online', 8], ['CUT', 'online', 2], ['RESERVED', 'online', 1], ['TRANSIT', 'online', 1], ['INSPECT', 'online', 1], ['BRANCH', 'br', 7]]) {
    sql(`select create_inventory_unit('${barcode}','${barcode === 'CUT' ? 'fabric_cut' : 'fabric_roll'}','Test fabric','fabric',null,null,null,${quantity},'m','${location}',null,null,'Admin');`)
  }
  sql(`select record_inventory_event('RESERVED','reserve');
    select record_inventory_event('TRANSIT','transfer_out');
    update inventory_units set metadata='{"stockExcludedUntilInspection":true}' where barcode='INSPECT';`)
  const remove = `select manual_inventory_adjustment('00000000-0000-4000-8000-000000000823','fabric',null,-1.125,'Admin','admin');`
  sql(remove)
  sql(remove)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 3.875)
  assert.equal(value(`sum(current_quantity) from inventory_units where barcode in ('ROLL','CUT')`), 3.875)
  for (const barcode of ['RESERVED', 'TRANSIT', 'INSPECT']) assert.equal(value(`current_quantity from inventory_units where barcode='${barcode}'`), 1)
  assert.equal(value(`current_quantity from inventory_units where barcode='BRANCH'`), 7)
  assert.equal(value(`count(*) from inventory_operations`), 1)
})

test('fabric deductions never partially cut fixed-length pieces', () => {
  sql(`update fabrics set "currentLength"=5 where id='fabric';`)
  for (const [barcode, quantity] of [['FIXED', 2], ['METRE', 4]]) {
    sql(`select create_inventory_unit('${barcode}','fabric_cut','Test fabric','fabric',null,null,null,${quantity},'m','online',null,null,'Admin');`)
  }
  sql(`update inventory_units set metadata='{"fabricSellingMode":"fixed","fabricSellingLength":2}' where barcode='FIXED';`)
  sql(`select manual_inventory_adjustment(gen_random_uuid(),'fabric',null,-1.5,'Admin','admin');`)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 3.5)
  assert.equal(value(`current_quantity from inventory_units where barcode='FIXED'`), 2)
  assert.equal(value(`current_quantity from inventory_units where barcode='METRE'`), 1.5)
  sql(`select manual_inventory_adjustment(gen_random_uuid(),'fabric',null,-3.5,'Admin','admin');`)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 0)
  assert.equal(value(`current_quantity from inventory_units where barcode='FIXED'`), 0)
})

test('QC records completion and costs without changing fabric, stock or labels', () => {
  const submitted = write('batch', production())
  assert.equal(submitted.costSnapshot.totalCostPerPiece, 500)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 100)
  const approved = JSON.parse(sql(`select tailor_write_document_manual_stock('ledger','batch','{"qcStatus":"approved"}',true,'Test admin');`))
  write('batch', { qcStatus: 'approved' }, true)
  assert.equal(approved.dispatchBasis, 'Manual stock; QC does not add or dispatch inventory')
  assert.equal(count(), 5)
  assert.equal(value('count(*) from inventory_units'), 0)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  assert.equal(value('"totalReceivedPieces" from production_batches'), 2)
  assert.equal(value('"totalCostPerPiece" from production_batches'), 500)
  assert.equal(sql('select "currentStage" from production_line;'), 'ready_to_sell')
})

test('partial QC retains weighted costs and over-receipt protection without automatic stock receipts', () => {
  write('cut', production({ workType: 'Cut', pieceRate: 100 }))
  write('cut', { qcStatus: 'approved' }, true)
  write('one', production({ workType: 'Stitch', productionBatchId: 'cut', sizes: { M: 1 }, totalPieces: 1, pieceRate: 150 }))
  write('one', { qcStatus: 'approved' }, true)
  write('two', production({ workType: 'Stitch', productionBatchId: 'cut', sizes: { M: 1 }, totalPieces: 1, pieceRate: 250 }))
  write('two', { qcStatus: 'approved' }, true)
  assert.equal(value('"totalCostPerPiece" from production_batches'), 550)
  write('excess', production({ workType: 'Stitch', productionBatchId: 'cut', sizes: { M: 1 }, totalPieces: 1 }))
  assert.throws(() => write('excess', { qcStatus: 'approved' }, true), /QC quantity exceeds/)
  assert.equal(count(), 5)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 100)
})

test('Myntra QC neither creates a sale nor ships an existing order', () => {
  order('MY-1', 'Myntra')
  write('myntra', production({ platform: 'Myntra', orderNumber: 'MY-1' }))
  write('myntra', { qcStatus: 'approved' }, true)
  assert.equal(sql(`select status from production_orders where id='MY-1';`), 'Order Placed')
  assert.equal(sql(`select "stockDeductedAt" is null from production_orders where id='MY-1';`), 't')
  assert.equal(value('count(*) from tailor_order_links'), 0)
  write('unmatched', production({ platform: 'Myntra', orderNumber: 'MY-2' }))
  write('unmatched', { qcStatus: 'approved' }, true)
  assert.equal(value('count(*) from production_orders'), 1)
  assert.equal(count(), 5)
})

test('Live start and undo track fabric usage without deducting or returning stock', () => {
  sql(`update fabrics set "currentLength"=0 where id='fabric';
    insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks','task',
      '{"product":"Test outfit","productId":"outfit","platform":"Shopify / Website","orderNumber":"","workType":"Both","pieceRate":250,"status":"pending","size":"M","quantity":2}');`)
  const result = JSON.parse(sql(`select tailor_start_live_manual_stock('00000000-0000-4000-8000-000000000806',
    '[{"productId":"outfit","platform":"Shopify / Website","orderNumber":"","workType":"Both","pieceRate":250,"actualFabricUsed":5,"selections":[{"taskId":"task","quantity":2}]}]',
    'Sajid','Test admin','admin');`))
  assert.equal(result.groups.length, 1)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 0)
  const taskId = sql(`select document_id from tailor_floor_documents where collection_name='priority_tasks' and data->>'status'='in_progress' limit 1;`)
  sql(`select tailor_undo_live_start_manual_stock('00000000-0000-4000-8000-000000000807','${taskId}',3,'Unused fabric','Test admin');`)
  assert.equal(value(`"currentLength" from fabrics where id='fabric'`), 0)
  assert.equal(count(), 5)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='task';`), 'pending')
})

test('confirmed platform sales deduct stock and physical labels exactly once without pending reservations', () => {
  for (const [index, platform] of ['Shopify', 'Amazon'].entries()) {
    const id = `sale-${index}`
    order(id, platform)
    sql(`insert into inventory_units(barcode,unit_type,product_id,item_name,size,location_type)
      values('SALE-${index}-1','outfit','outfit','Test outfit','M','online'),
        ('SALE-${index}-2','outfit','outfit','Test outfit','M','online');`)
    const before = count()
    sql(`select tailor_sync_order('${id}',${lines},false);`)
    assert.equal(count(), before)
    sql(`select tailor_sync_order('${id}',${lines},true); select tailor_sync_order('${id}',${lines},true);`)
    assert.equal(count(), before - 2)
    assert.equal(sql(`select "stockDeductedAt" is not null from production_orders where id='${id}';`), 't')
  }
  assert.equal(value(`count(*) from inventory_units where status='sold'`), 4)
  assert.equal(value('count(*) from tailor_stock_commitments'), 0)
})

test('legacy partial dispatch deducts only the remaining pieces and retries never deduct twice', () => {
  order()
  sql(`insert into tailor_order_links(order_id,platform,order_number) values('order','Shopify','order');
    insert into tailor_order_reservations values('order','outfit','M',2,1);`)
  sql(`select tailor_sync_order('order',${lines},true); select tailor_sync_order('order',${lines},true);`)
  assert.equal(count(), 4)
  assert.equal(value('dispatched_quantity from tailor_order_reservations'), 2)
})

test('insufficient stock rolls back every sale line and does not mark the order deducted', () => {
  order()
  assert.throws(() => sql(`select tailor_sync_order('order','[{"productId":"outfit","size":"M","quantity":2},{"productId":"outfit","size":"L","quantity":1}]',true);`), /Insufficient finished stock/)
  assert.equal(count(), 5)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  assert.equal(value('count(*) from tailor_order_reservations'), 0)
  assert.equal(sql(`select "stockDeductedAt" is null from production_orders;`), 't')
})

test('historical fulfilled imports are not deducted again', () => {
  order()
  sql(`update production_orders set "createdAt"='2000-01-01'; select tailor_sync_order('order',${lines},true,'Shopify sync',true);`)
  assert.equal(count(), 5)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
})

test('pending platform sync skips inventory matching; shipped sync still calls the transactional sale RPC', async () => {
  let matches = 0
  const calls = []
  const { syncTailorOrderStock } = load('src/lib/tailor-order-stock.ts', {
    './match-inventory': { findOutfitByTitle: async () => { matches++; return null }, sizeFromSku: () => '', sizeFromTitle: () => '' },
    './online-sku-store': { resolveOnlineSku: async () => null, onlineProductIsMapped: async () => false },
  })
  const admin = {
    from: () => ({ select: () => ({ limit: async () => ({ error: null }) }) }),
    rpc: async (name, args) => { calls.push({ name, args }); return { data: { state: 'dispatched' }, error: null } },
  }
  assert.equal((await syncTailorOrderStock(admin, { id: 'pending', outfitName: 'Unmatched', fulfillmentStatus: 'UNFULFILLED' })).state, 'unreserved')
  assert.equal(matches, 0)
  assert.equal(calls.length, 0)
  await syncTailorOrderStock(admin, { id: 'shipped', platform: 'Shopify', outfitId: 'outfit', size: 'M', quantity: 2, fulfillmentStatus: 'FULFILLED' })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].name, 'tailor_sync_order')
  assert.equal(calls[0].args.p_dispatch, true)
  assert.deepEqual(calls[0].args.p_lines, [{ productId: 'outfit', size: 'M', quantity: 2 }])
})

test('public database roles cannot mutate stock through the replacement function', () => {
  order()
  for (const role of ['anon', 'authenticated']) {
    assert.throws(() => sql(`set role ${role}; select tailor_sync_order('order',${lines},true);`), /permission denied/)
    assert.throws(() => sql(`set role ${role}; select tailor_write_document_manual_stock('ledger','bad','{}');`), /permission denied/)
    assert.throws(() => sql(`set role ${role}; select tailor_start_live_manual_stock(gen_random_uuid(),'[]','Tailor','Actor','admin');`), /permission denied/)
    assert.throws(() => sql(`set role ${role}; select tailor_undo_live_start_manual_stock(gen_random_uuid(),'task',0,'Reason','Actor');`), /permission denied/)
  }
  assert.equal(count(), 5)
})

test('online stock modal shows simple size controls without reservation data or an availability request', () => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const noop = () => {}
  const { InventoryDetailModal } = load('src/components/Inventory.tsx', {
    '@/lib/supabase': { supabase: {} },
    '@/lib/create-uuid': { createUuid: () => 'test' },
    '@/lib/utils': { SIZE_ORDER: ['XS', 'S', 'M', 'L'], imgUrl: value => value },
    '@/lib/useImageMap': { sharedImageCache: new Map(), useImageMap: () => ({}) },
    './ProductCategorySelect': {},
    '@/lib/stockHistory': {}, '@/lib/skuBarcode': { getOutfitSizeSKUs: () => [], generateSKU: () => 'SKU' },
    './ImageSelect': {}, './PhysicalLabelsModal': {}, './PrintLabelsModal': {}, './StockTransferDialog': {}, './InvoicePicker': {}, './LegacyInventoryReview': {},
  }, '\nexport { InventoryDetailModal };')
  const html = renderToStaticMarkup(React.createElement(InventoryDetailModal, {
    item: { id: 'outfit', name: 'Test outfit', type: 'outfit', stockBreakdown: { M: 2, FREE: 1 } },
    soldCounts: {}, onClose: noop, onDataChanged: noop,
  }))
  assert.match(html, /Stock by Size/)
  assert.match(html, /aria-label="Add stock M"/)
  assert.match(html, /aria-label="Remove stock M"/)
  assert.match(html, /aria-label="Add stock FREE"/)
  assert.doesNotMatch(html, /Reserved|Checking availability|Stock availability/)
})
