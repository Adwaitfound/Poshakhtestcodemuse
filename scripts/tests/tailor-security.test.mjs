import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { production, reset, sql, value, write } from './tailor-db.mjs'
import { appModule } from './app-module.mjs'

beforeEach(reset)

const require = createRequire(import.meta.url)

test('offline admin edits reconcile garments, audit changes and block employee or stale corrections', () => {
  const fabricId = '00000000-0000-4000-8000-000000001501'
  sql(`insert into fc_fabrics(id,store_id,data) values('${fabricId}','fc','{"name":"Trial fabric","itemType":"Fabric","stockMeters":10}');`)
  let serial = 1510
  const save = (action, fields, role = 'admin', revision = null, request = null) => JSON.parse(sql(`select save_offline_order('${request || `00000000-0000-4000-8000-${String(serial++).padStart(12,'0')}`}','custom-edit','${action}','${JSON.stringify(fields).replaceAll("'", "''")}',${revision ? `'${revision}'` : 'null'},'Trial user','${role}');`))
  const garment = { type: 'Kurta', fabricId, fabricMeters: 2, serviceCharge: 1000, measurements: { Bust: '36' } }
  let order = save('create', { customerName: 'Trial customer', storeId: 'fc', garments: [garment], totalBill: 1000, advancePaid: 100 }, 'fc')
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${fabricId}'`), 8)
  assert.throws(() => save('edit', { totalBill: 1200 }, 'fc', order.updatedAt), /Only administrators/)
  assert.throws(() => save('workflow', { notes: 'employee correction' }, 'fc', order.updatedAt), /Only administrators/)
  assert.throws(() => save('workflow', { advancePaid: 50 }, 'fc', order.updatedAt), /reduce payments/)
  assert.throws(() => save('workflow', { advancePaid: 200 }, 'fc', order.updatedAt), /matching proof/)
  assert.throws(() => save('workflow', { status: 'Ready' }, 'fc', order.updatedAt), /next status/)
  const initialRevision = order.updatedAt
  order = save('workflow', { advancePaid: 200, paymentProofs: [{ amount: 100, proof: 'trial-proof' }] }, 'fc', order.updatedAt)
  assert.equal(order.balanceDue, 800)
  assert.throws(() => save('edit', { notes: 'stale' }, 'admin', initialRevision), /changed since/)
  order = save('edit', { customerName: 'Corrected name', garments: [{ ...garment, type: 'Dress', fabricMeters: 3 }], totalBill: 1500, advancePaid: 150 }, 'admin', order.updatedAt)
  assert.equal(order.balanceDue, 1350)
  assert.equal(order.garments[0].type, 'Dress')
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${fabricId}'`), 7)
  assert.throws(() => save('edit', { garments: [{ ...garment, fabricMeters: 20 }] }, 'admin', order.updatedAt), /Insufficient fabric/)
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${fabricId}'`), 7)
  assert.equal(value(`count(*) from offline_order_changes where order_id='custom-edit'`), 3)
  assert.equal(sql(`select has_table_privilege('anon','offline_orders','UPDATE');`), 'f')
  assert.equal(sql(`select has_function_privilege('authenticated','save_offline_order(uuid,text,text,jsonb,text,text,text)','EXECUTE');`), 'f')
  const item = { itemName: 'Trial dress', stockId: 'online_outfit:outfit', productId: 'outfit', size: 'M', qty: 1, barcodes: ['trial-billed-unit'], price: 1000 }
  sql(`insert into offline_orders(id,data) values('trial-bill','${JSON.stringify({ customerName: 'Trial', orderType: 'readymade', storeId: 'fc', status: 'Paid', totalAmount: 1000, paidAmount: 1000, items: [item] })}');`)
  const bill = JSON.parse(sql(`select save_offline_order('00000000-0000-4000-8000-000000001540','trial-bill','edit','${JSON.stringify({ totalBill: 1200, advancePaid: 1100, items: [{ ...item, price: 1200 }] })}',null,'Admin','admin');`))
  assert.equal(bill.balanceAmount, 100)
  assert.throws(() => sql(`select save_offline_order('00000000-0000-4000-8000-000000001541','trial-bill','edit','${JSON.stringify({ items: [{ ...item, qty: 2 }] })}','${bill.updatedAt}','Admin','admin');`), /require an exchange/)
  sql(`insert into offline_orders(id,data) values('legacy-edit','${JSON.stringify({ customerName: 'Legacy', storeId: 'fc', status: 'Taken', garmentType: 'Kurta', totalBill: 100, advancePaid: 0, fabricId, fabricMeters: 2 })}');`)
  const legacy = JSON.parse(sql(`select save_offline_order('00000000-0000-4000-8000-000000001542','legacy-edit','edit','${JSON.stringify({ garments: [garment], advancePaid: 20 })}',null,'Admin','admin');`))
  assert.equal(legacy.garments[0].fabricStockStatus, 'unverified')
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${fabricId}'`), 7)
  assert.throws(() => sql(`select save_offline_order('00000000-0000-4000-8000-000000001543','legacy-edit','edit','${JSON.stringify({ garments: [{ ...garment, fabricMeters: 3 }] })}','${legacy.updatedAt}','Admin','admin');`), /needs reconciliation/)
})

test('manual inventory adjustment handles legacy stock, labelled receipts, retries and protected stock', () => {
  const adjust = (id, product, size, quantity, role = 'admin') => sql(`select manual_inventory_adjustment('${id}','${product}',${size ? `'${size}'` : 'null'},${quantity},'Test admin','${role}');`)
  const id = '00000000-0000-4000-8000-000000000901'
  adjust(id, 'fabric', null, -2.5)
  adjust(id, 'fabric', null, -2.5)
  assert.equal(value('"currentLength" from fabrics where id=\'fabric\''), 97.5)
  assert.throws(() => adjust(id, 'fabric', null, -3), /different request/)
  adjust('00000000-0000-4000-8000-000000000902', 'outfit', 'M', 2)
  assert.equal(value(`("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`), 7)
  assert.equal(value(`count(*) from inventory_units where product_id='outfit'`), 2)
  adjust('00000000-0000-4000-8000-000000000903', 'outfit', 'M', -3)
  assert.equal(value(`("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`), 4)
  assert.equal(value(`sum(current_quantity) from inventory_units where product_id='outfit'`), 0)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000904', 'outfit', 'M', -5), /more than physical/)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000905', 'outfit', 'quantity', 1), /Choose a size/)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000906', 'outfit', 'M', 0.5), /whole pieces/)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000907', 'outfit', 'M', 1, 'fc'), /Administrator/)
  adjust('00000000-0000-4000-8000-000000000908', 'fabric', null, 5)
  adjust('00000000-0000-4000-8000-000000000909', 'fabric', null, -2)
  assert.equal(value(`current_quantity from inventory_units where product_id='fabric'`), 3)
  assert.equal(value('"currentLength" from fabrics where id=\'fabric\''), 100.5)
  sql(`insert into production_orders(id,"orderNumber",platform,status) values('manual-held','HELD','Shopify','Order Placed');
    select tailor_sync_order('manual-held','[{"productId":"outfit","size":"M","quantity":4}]',false);`)
  assert.throws(() => adjust('00000000-0000-4000-8000-000000000910', 'outfit', 'M', -1), /reserved/)
  assert.equal(value(`("stockBreakdown"->>'M')::numeric from fabrics where id='outfit'`), 4)
  assert.equal(value(`count(*) from inventory_operations where id='00000000-0000-4000-8000-000000000910'`), 0)
})

test('branch fabric metre edits preserve decimals, labels, retries and stale-stock protection', () => {
  const productId = '00000000-0000-4000-8000-000000002501'
  sql(`insert into fc_fabrics(id,store_id,data) values('${productId}','br','{"name":"Metre trial","itemType":"Fabric","stockMeters":0}');`)
  let serial = 2510
  const edit = (expected, metres, role = 'admin', id = `00000000-0000-4000-8000-${String(serial++).padStart(12,'0')}`, location = 'br') => sql(`select set_branch_fabric_metres('${id}','${productId}','${location}',${expected},${metres},'Trial','${role}');`)
  const stock = () => value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${productId}'`)
  const tracked = () => value(`coalesce(sum(current_quantity),0) from inventory_units where product_id='${productId}'`)
  edit(0, 2.5)
  assert.equal(stock(), 2.5)
  assert.equal(tracked(), 2.5)
  const retry = '00000000-0000-4000-8000-000000002599'
  edit(2.5, 1.275, 'admin', retry)
  edit(2.5, 1.275, 'admin', retry)
  assert.equal(stock(), 1.275)
  assert.equal(tracked(), 1.275)
  assert.throws(() => edit(2.5, 3), /changed since/)
  assert.throws(() => edit(1.275, -1), /valid metres/)
  assert.throws(() => edit(1.275, 1.2345), /decimal places/)
  assert.throws(() => edit(1.275, 3, 'fc'), /Administrator/)
  assert.throws(() => edit(1.275, 3, 'admin', undefined, 'fc'), /not found/)
  sql(`update inventory_units set status='in_transit' where product_id='${productId}';`)
  assert.throws(() => edit(1.275, 0), /transit/)
  assert.equal(stock(), 1.275)
  assert.equal(tracked(), 1.275)
  sql(`update inventory_units set status='available',current_quantity=2 where product_id='${productId}';`)
  assert.throws(() => edit(1.275, 0), /exceed physical/)
  sql(`update inventory_units set current_quantity=1.275 where product_id='${productId}';`)
  edit(1.275, 0)
  assert.equal(stock(), 0)
  assert.equal(tracked(), 0)
  assert.equal(sql(`select has_function_privilege('authenticated','set_branch_fabric_metres(uuid,text,text,numeric,numeric,text,text)','EXECUTE');`), 'f')
})

test('fabric form carries fractional opening receipts and guarded metre edits without direct balance writes', async () => {
  const source = readFileSync(new URL('../../src/components/fc/FCFabrics.tsx', import.meta.url), 'utf8')
  const tree = ts.createSourceFile('fabric.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callback
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'handleSave') callback = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.ok(callback)
  assert.match(source, /inputMode="decimal" min="0" step="0.001"/)
  assert.match(source, /editId \? 'Stock \(mtrs\)' : 'Opening stock \(mtrs\)'/)
  const compiled = ts.transpileModule(`return ${callback}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  const form = { name: 'Trial fabric', notes: '', itemType: 'Fabric', stockMeters: '2.5', sellingPrice: '100' }
  let added, receipt, updated, payload, failure = false
  const alerts = []
  const draft = { current: { expectedMetres: 2.5, operationId: 'stable-id' } }
  const run = async editId => {
    const dependencies = {
      form, editId, stockEditRef: draft, isAdmin: true, storeId: 'br', fabrics: [{ id: 'trial', itemType: 'Fabric' }],
      formInvoice: null, imgFile: null, emptyFab: {}, createUuid: () => 'new-id', genFCFabricSKU: () => 'TRIAL',
      alert: message => alerts.push(message), console: { error() {} },
      onAdd: async data => { added = data; return 'trial' }, onUpdate: async (id, data) => { updated = data },
      setReceiveFab: value => { receipt = value }, fetch: async (url, options) => { payload = JSON.parse(options.body); return { ok: !failure, json: async () => failure ? { error: 'Stock changed since editing started' } : { stockMeters: payload.metres } } },
      ...Object.fromEntries(['setSaving','setUploading','setEditId','setViewFab','setFormInvoice','setForm','setImgFile','setImgPreview','setShowForm','onRefresh'].map(name => [name, () => {}])),
    }
    await new Function(...Object.keys(dependencies), compiled)(...Object.values(dependencies))()
  }
  await run(null)
  assert.equal(added.stockMeters, 0)
  assert.equal(receipt.quantity, '2.5')
  assert.equal(receipt.fabric, true)
  form.stockMeters = '1.275'
  await run('trial')
  assert.equal(payload.expectedMetres, 2.5)
  assert.equal(payload.metres, 1.275)
  assert.equal(payload.locationType, 'br')
  assert.equal('stockMeters' in updated, false)
  assert.equal(draft.current.expectedMetres, 1.275)
  failure = true
  updated = null
  form.stockMeters = '4.5'
  await run('trial')
  assert.equal(updated, null)
  const failedId = payload.operationId
  await run('trial')
  assert.equal(payload.operationId, failedId)
  assert.match(alerts.at(-1), /Stock changed/)
  form.itemType = 'Dupatta'
  form.quantity = '2.5'
  added = null
  await run(null)
  assert.equal(added, null)
  assert.match(alerts.at(-1), /whole number/)
})

test('branch fabric corrections reconcile source labels and legacy unlabelled metres only at their store', () => {
  const sourceId = '00000000-0000-4000-8000-000000002601'
  const branchId = '00000000-0000-4000-8000-000000002602'
  sql(`insert into fc_fabrics(id,store_id,data) values('${sourceId}','fc','{"name":"Source","itemType":"Fabric","stockMeters":7}'),('${branchId}','br','{"name":"Branch","itemType":"Fabric","stockMeters":3.5,"sourceFabricId":"${sourceId}"}');
    select create_inventory_unit('metres-source-br','fabric_roll','Source','${sourceId}',null,null,null,2.5,'m','br',null,'BR','Trial','{}');
    select create_inventory_unit('metres-source-fc','fabric_roll','Source','${sourceId}',null,null,null,7,'m','fc',null,'FC','Trial','{}');
    select set_branch_fabric_metres('00000000-0000-4000-8000-000000002610','${branchId}','br',3.5,1.25,'Trial','admin');`)
  assert.equal(value(`current_quantity from inventory_units where barcode='metres-source-br'`), 0.25)
  assert.equal(value(`current_quantity from inventory_units where barcode='metres-source-fc'`), 7)
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${sourceId}'`), 7)
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${branchId}'`), 1.25)
  sql(`select set_branch_fabric_metres('00000000-0000-4000-8000-000000002611','${branchId}','br',1.25,0,'Trial','admin');`)
  assert.equal(value(`current_quantity from inventory_units where barcode='metres-source-br'`), 0)
  assert.equal(value(`(data->>'stockMeters')::numeric from fc_fabrics where id='${branchId}'`), 0)
})

test('fabric stock API requires administrator session and passes exact decimal quantities', async context => {
  apiEnvironment(context)
  let role = 'fc', received
  const route = loadTypeScript('../../src/app/api/inventory/operations/route.ts', name => name === '@/lib/server-auth'
    ? { getSessionUser: () => ({ role, name: 'Verified admin' }) }
    : name === '@supabase/supabase-js' ? { createClient: () => ({ rpc: async (name, args) => { received = { name, args }; return { data: { stockMeters: args.p_metres }, error: null } } }) } : (appModule(name) || require(name)))
  const payload = { action: 'set_fabric_stock', operationId: '00000000-0000-4000-8000-000000002701', productId: 'trial', locationType: 'br', expectedMetres: 2.5, metres: 1.275, role: 'admin', actor: 'Forged' }
  const send = () => route.POST({ json: async () => payload })
  assert.equal((await send()).status, 403)
  assert.equal(received, undefined)
  role = 'admin'
  assert.equal((await send()).status, 200)
  assert.equal(received.name, 'set_branch_fabric_metres')
  assert.equal(received.args.p_expected, 2.5)
  assert.equal(received.args.p_metres, 1.275)
  assert.equal(received.args.p_actor, 'Verified admin')
  payload.metres = null
  assert.equal((await send()).status, 400)
})

test('fabric detail saves reject changed stock and failed reads instead of overwriting balances', async () => {
  const source = ts.createSourceFile('store.tsx', readFileSync(new URL('../../src/components/OfflineStore.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callback
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'updateFcFabric') callback = node.initializer.getText(source)
    ts.forEachChild(node, visit)
  }
  visit(source)
  const compiled = ts.transpileModule(`return ${callback}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  let reading = true, conflict = false, failure = false, saves = 0, stateUpdates = 0
  let current = { name: 'Trial', itemType: 'Fabric', stockMeters: 1.275 }
  let savedData
  const filters = []
  const query = {
    select() { if (reading) return this; return Promise.resolve({ data: conflict ? [] : [{ id: 'trial' }], error: null }) },
    eq(field, value) { filters.push([field, value]); return this }, is(field, value) { filters.push([field, value]); return this },
    maybeSingle: async () => ({ data: { data: current }, error: failure ? new Error('Read failed') : null }),
    update(row) { savedData = row.data; reading = false; saves++; return this },
  }
  const update = new Function('supabase','offlineStoreId','setFcFabrics',compiled)({ from: () => query }, 'br', () => { stateUpdates++ })
  await update('trial', { notes: 'Edited' })
  assert.ok(filters.some(([field, value]) => field === 'data->>stockMeters' && value === '1.275'))
  assert.equal(stateUpdates, 1)
  assert.ok(filters.some(([field, value]) => field === 'data->>stockGroupId' && value === null))
  reading = true
  current = { ...current, name: 'Trial - Red', stockGroupId: 'colour-parent', stockGroupVersion: 3, sellingPrice: 200 }
  await update('trial', { notes: 'Colour photo edit', name: 'Wrong name', sellingPrice: 1 })
  assert.ok(filters.some(([field, value]) => field === 'data->>stockGroupVersion' && value === '3'))
  assert.equal(savedData.name, 'Trial - Red')
  assert.equal(savedData.sellingPrice, 200)
  assert.equal(stateUpdates, 2)
  reading = true
  conflict = true
  await assert.rejects(update('trial', { notes: 'Stale' }), /Stock or colour group changed/)
  assert.equal(stateUpdates, 2)
  reading = true
  failure = true
  await assert.rejects(update('trial', { notes: 'Unverified' }), /Read failed/)
  assert.equal(saves, 3)
})

function loadTypeScript(relativePath, resolve = require) {
  const compiled = ts.transpileModule(readFileSync(new URL(relativePath, import.meta.url), 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React } }).outputText
  const loaded = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(resolve, loaded, loaded.exports)
  return loaded.exports
}

function apiEnvironment(context) {
  for (const [field, fixture] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: 'https://trial.invalid', SUPABASE_SERVICE_ROLE_KEY: 'trial-only' })) {
    const previous = process.env[field]
    process.env[field] = fixture
    context.after(() => { if (previous === undefined) delete process.env[field]; else process.env[field] = previous })
  }
}

test('stock creation opens receipt without waiting for unrelated store reloads', async () => {
  const source = ts.createSourceFile('store.tsx', readFileSync(new URL('../../src/components/OfflineStore.tsx', import.meta.url), 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callback
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(source) === 'addFcFabric') callback = node.initializer.getText(source)
    ts.forEachChild(node, visit)
  }
  visit(source)
  assert.ok(callback)
  const compiled = ts.transpileModule(`module.exports = ${callback}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const loaded = { exports: {} }
  let rows = [], failure = null, reloads = 0, stored
  const cache = { current: new Map() }
  new Function('module', 'exports', 'createUuid', 'supabase', 'offlineStoreId', 'setFcFabrics', 'stockCache', 'loadAll', compiled)(
    loaded, loaded.exports, () => 'trial-id', { from: () => ({ insert: async row => { stored = row; return { error: failure } } }) },
    'br', update => { rows = update(rows) }, cache, () => { reloads++; return new Promise(() => {}) },
  )
  assert.equal(await loaded.exports({ name: 'Trial', quantity: 0 }), 'trial-id')
  assert.equal(stored.store_id, 'br')
  assert.equal(rows[0].id, 'trial-id')
  assert.equal(cache.current.get('br')[0].name, 'Trial')
  assert.equal(reloads, 0)
  failure = new Error('Denied')
  await assert.rejects(() => loaded.exports({ name: 'Rejected' }), /Denied/)
  assert.equal(rows.length, 1)
})

test('invoice picker reuses scoped requests and retries failures without caching them', async context => {
  const { createInvoicePickerSource } = loadTypeScript('../../src/components/InvoicePicker.tsx')
  let requests = 0, release
  const fetchMock = context.mock.method(globalThis, 'fetch', async () => {
    requests++
    return new Promise(resolve => { release = () => resolve(Response.json({ role: 'admin', vendors: [], invoices: [] })) })
  })
  const source = createInvoicePickerSource()
  const first = source.load()
  assert.equal(source.load(), first)
  await Promise.resolve()
  release()
  await first
  assert.equal((await source.load()).role, 'admin')
  assert.equal(requests, 1)
  source.invalidate()
  const next = source.load()
  await Promise.resolve()
  release()
  await next
  assert.equal(requests, 2)
  const clock = context.mock.method(Date, 'now', () => 0)
  source.invalidate()
  const beforeExpiry = source.load()
  await Promise.resolve()
  release()
  await beforeExpiry
  clock.mock.mockImplementation(() => 60001)
  const expired = source.load()
  await Promise.resolve()
  release()
  await expired
  assert.equal(requests, 4)
  source.invalidate()
  fetchMock.mock.mockImplementation(async () => { requests++; return new Response('Unavailable', { status: 503 }) })
  await assert.rejects(() => source.load(), /Could not load vendors/)
  await assert.rejects(() => source.load(), /Could not load vendors/)
  assert.equal(requests, 6)
})

test('invoice picker loads on older phones and reports timed-out requests', async context => {
  const { createInvoicePickerSource } = loadTypeScript('../../src/components/InvoicePicker.tsx')
  const nativeTimeout = AbortSignal.timeout
  AbortSignal.timeout = undefined
  context.after(() => { AbortSignal.timeout = nativeTimeout })
  let abortRequest, cleared = 0
  context.mock.method(globalThis, 'setTimeout', callback => { abortRequest = callback; return 1 })
  context.mock.method(globalThis, 'clearTimeout', () => { cleared++ })
  const fetchMock = context.mock.method(globalThis, 'fetch', async () => Response.json({ role: 'fc', vendors: [{ id: 'supplier' }], invoices: [] }))
  const source = createInvoicePickerSource()
  assert.equal((await source.load()).vendors.length, 1)
  assert.equal(cleared, 1)
  source.invalidate()
  fetchMock.mock.mockImplementation((_input, options) => new Promise((_resolve, reject) => {
    options.signal.addEventListener('abort', () => reject(new Error('Aborted')), { once: true })
  }))
  const pending = source.load()
  await Promise.resolve()
  abortRequest()
  await assert.rejects(() => pending, /Loading vendors timed out/)
  assert.equal(cleared, 2)
  fetchMock.mock.mockImplementation(async () => Response.json({ role: 'fc', vendors: [{ id: 'supplier' }], invoices: [] }))
  assert.equal((await source.load()).vendors.length, 1)
  source.invalidate()
  fetchMock.mock.mockImplementation(async () => Response.json({ error: 'Authentication required' }, { status: 401 }))
  await assert.rejects(() => source.load(), /Sign in again on this phone/)
})

test('compact invoice picker avoids finance scans and excludes internal vendors for admin and staff', async context => {
  apiEnvironment(context)
  let session = { role: 'admin' }
  const calls = []
  let clientOptions, signalCount = 0
  const fixtures = {
    vendors: [{ id: 'supplier', name: 'Supplier' }, { id: 'empty', name: 'No invoices' }, { id: 'internal', name: 'BR', is_internal: true }],
    purchase_invoices: [{ id: 'bill', code: 'SB1', vendor_id: 'supplier' }, { id: 'transfer', code: 'INT1', vendor_id: 'internal' }],
  }
  const db = { from: table => {
    calls.push(table)
    const query = { select: () => query, eq: () => query, order: () => query, abortSignal: signal => { assert.ok(signal instanceof AbortSignal); signalCount++; return query }, then: resolve => Promise.resolve({ data: fixtures[table], error: null }).then(resolve) }
    return query
  } }
  const route = loadTypeScript('../../src/app/api/purchase-invoices/route.ts', name => name === '@supabase/supabase-js'
    ? { createClient: (_url, _key, options) => { clientOptions = options; return db } } : name === '@/lib/server-auth' ? { getSessionUser: () => session } : name.startsWith('@/') ? (appModule(name) || {}) : (appModule(name) || require(name)))
  const { NextRequest } = require('next/server')
  const request = () => new NextRequest('https://trial.invalid/api/purchase-invoices?picker=1')
  let result = await (await route.GET(request())).json()
  assert.equal(result.invoices.length, 1)
  assert.equal(result.vendors.length, 2)
  assert.deepEqual(calls, ['purchase_invoices', 'vendors'])
  assert.equal(signalCount, 2)
  let fetchOptions
  context.mock.method(globalThis, 'fetch', async (_input, options) => { fetchOptions = options; return Response.json([]) })
  await clientOptions.global.fetch('https://trial.invalid', { cache: 'force-cache' })
  assert.equal(fetchOptions.cache, 'no-store')
  session = { role: 'fc' }
  result = await (await route.GET(request())).json()
  assert.equal(result.vendors.length, 1)
  assert.equal(result.role, 'fc')
  session = { role: 'staff' }
  assert.equal((await route.GET(request())).status, 403)
  session = null
  assert.equal((await route.GET(request())).status, 401)
})

test('expense drivers stays dynamic and bounds uncached Supabase reads', async context => {
  apiEnvironment(context)
  const route = loadTypeScript('../../src/app/api/finance/expense-drivers/route.ts')
  assert.equal(route.dynamic, 'force-dynamic')
  let requestOptions
  let timeoutMs
  context.mock.method(AbortSignal, 'timeout', milliseconds => {
    timeoutMs = milliseconds
    return new AbortController().signal
  })
  const fetchMock = context.mock.method(globalThis, 'fetch', async (_url, options) => {
    requestOptions = options
    return Response.json([
      { particulars: ' Rent ', debit: 5, credit: 0 },
      { particulars: 'Rent', debit: 10, credit: 1 },
    ])
  })
  const response = await route.GET()
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), {
    drivers: [{ particulars: 'Rent', count: 2, sum_debit: 15, sum_credit: 1 }], total: 1,
  })
  assert.equal(requestOptions.cache, 'no-store')
  assert.equal(timeoutMs, 10000)
  assert.ok(requestOptions.signal instanceof AbortSignal)
  fetchMock.mock.mockImplementation(async () => new Response('Unavailable', { status: 503 }))
  assert.equal((await route.GET()).status, 502)
  fetchMock.mock.mockImplementation(async () => { throw new DOMException('Timed out', 'TimeoutError') })
  assert.equal((await route.GET()).status, 500)
})

test('offline order API derives editor permissions and actor from the signed session', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  let session = { name: 'Cashier', role: 'fc' }
  const calls = []
  const route = loadTypeScript('../../src/app/api/fc/orders/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => session }
    if (name === '@supabase/supabase-js') return { createClient: () => ({
      from: () => ({ select() { return this }, eq() { return this }, maybeSingle: async () => ({ data: { unifiedCheckout: false }, error: null }) }),
      rpc: async (rpc, fields) => { calls.push({ rpc, fields }); return { data: { customerName: 'Trial' }, error: null } },
    }) }
    return (appModule(name) || require(name))
  })
  const request = fields => new NextRequest('https://trial.invalid/api/fc/orders', { method: 'POST', body: JSON.stringify({ action: 'edit', orderId: 'trial', requestId: '00000000-0000-4000-8000-000000001601', updates: { totalBill: 100 }, role: 'admin', actor: 'Spoofed', ...fields }) })
  assert.equal((await route.POST(request({}))).status, 403)
  assert.equal(calls.length, 0)
  assert.equal((await route.POST(request({ action: 'workflow', updates: { status: 'Cutting' } }))).status, 200)
  assert.equal(calls[0].fields.p_role, 'fc')
  assert.equal(calls[0].fields.p_actor, 'Cashier')
  session = { name: 'Admin', role: 'admin' }
  assert.equal((await route.POST(request({}))).status, 200)
  assert.equal((await route.POST(request({ requestId: '------------------------------------' }))).status, 400)
  session = null
  assert.equal((await route.POST(request({}))).status, 401)
})

test('offline order detail exposes correction controls only to administrators', () => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const source = readFileSync(new URL('../../src/components/fc/FCOrders.tsx', import.meta.url), 'utf8') + '\nexport { OrderDetailModal };'
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText
  const loaded = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => {
    if (name === './FCDashboard') return { StatusBadge: () => React.createElement('span', null, 'Taken') }
    if (name.startsWith('./') || name.startsWith('../') || name.startsWith('@/')) return appModule(name) || {}
    return (appModule(name) || require(name))
  }, loaded, loaded.exports)
  const order = { customerName: 'Trial', orderNumber: 'FC-TRIAL', status: 'Taken', totalBill: 100, advancePaid: 20, balanceDue: 80, garments: [{ type: 'Kurta', serviceCharge: 100 }] }
  const employee = renderToStaticMarkup(React.createElement(loaded.exports.OrderDetailModal, { order, canEdit: false }))
  const admin = renderToStaticMarkup(React.createElement(loaded.exports.OrderDetailModal, { order, canEdit: true }))
  assert.equal(employee.includes('title="Edit order details"'), false)
  assert.equal(admin.includes('title="Edit order details"'), true)
  assert.ok(employee.includes('Collect Payment'))
})

test('incoming stock stays visible while the initial BR or FC queue is loading', () => {
  const React = require('react')
  const { renderToStaticMarkup } = require('react-dom/server')
  const source = readFileSync(new URL('../../src/components/fc/IncomingTransfers.tsx', import.meta.url), 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const loaded = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => name.startsWith('@/') ? (appModule(name) || {}) : (appModule(name) || require(name)), loaded, loaded.exports)
  for (const storeId of ['br', 'fc']) {
    const html = renderToStaticMarkup(React.createElement(loaded.exports.default, { storeId, onReceived: () => {} }))
    assert.match(html, new RegExp(`Incoming stock for Poshakh ${storeId.toUpperCase()}`))
    assert.match(html, /Receive stock/)
    assert.match(html, /aria-label="Refresh incoming stock"/)
    assert.match(html, /Checking incoming stock/)
  }
  const storeSource = readFileSync(new URL('../../src/components/OfflineStore.tsx', import.meta.url), 'utf8')
  const tree = ts.createSourceFile('OfflineStore.tsx', storeSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let main
  const visit = node => {
    if (ts.isJsxElement(node) && node.openingElement.tagName.getText(tree) === 'main') main = node
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const expressions = main.children.filter(ts.isJsxExpression)
  assert.match(expressions[0].getText(tree), /activeTab === 'fabrics'.*IncomingTransfers/)
  assert.match(expressions[1].getText(tree), /^\{loading \?/)
  assert.equal((storeSource.match(/<IncomingTransfers /g) || []).length, 1)
})

test('universal barcode payloads use only explicit identities and never fuzzy substrings', () => {
  const { barcodeValue, physicalBarcode } = loadTypeScript('../../src/lib/barcode-identity.ts', name => name === './create-uuid' ? loadTypeScript('../../src/lib/create-uuid.ts') : (appModule(name) || require(name)))
  assert.equal(barcodeValue('  POSH-U-ABC  '), 'POSH-U-ABC')
  assert.equal(barcodeValue('https://example.invalid/scan?barcode=POSH-U-ABC'), 'POSH-U-ABC')
  assert.equal(barcodeValue('{"barcode":"POSH-U-ABC","name":"Another product"}'), 'POSH-U-ABC')
  assert.throws(() => barcodeValue('{"name":"Kurta","quantity":5}'), /does not contain/)
  assert.throws(() => barcodeValue('https://example.invalid/anything'), /does not contain/)
  assert.throws(() => barcodeValue('ABC\u0000DEF'), /Invalid barcode/)
  const identities = Array.from({ length: 100 }, physicalBarcode)
  assert.equal(new Set(identities).size, 100)
  assert.ok(identities.every(identity => /^POSH-U-[A-F0-9]{32}$/.test(identity)))
})

test('exact barcode lookup permits cross-store inspection but rejects ambiguous product codes', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  let ambiguous = false
  const route = loadTypeScript('../../src/app/api/barcode/lookup/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role: 'fc', name: 'Cashier' }) }
    if (name === '@/lib/barcode-identity') return loadTypeScript('../../src/lib/barcode-identity.ts', dependency => dependency === './create-uuid' ? loadTypeScript('../../src/lib/create-uuid.ts') : require(dependency))
    if (name === '@/lib/inventory-location') return { locationCode: () => 'BR', locationName: () => 'Poshakh BR' }
    if (name === '@supabase/supabase-js') return { createClient: () => ({ from: table => {
      const filters = []
      const query = {
        select: () => query, eq: (field, value) => { filters.push([field, value]); return query }, order: () => query,
        maybeSingle: async () => ({ data: table === 'inventory_units' && !ambiguous ? { id: 'piece', barcode: 'POSH-U-ABC', product_id: 'product', location_type: 'br', unit_type: 'outfit', metadata: {} } : table === 'fabrics' && !ambiguous ? { id: 'product', type: 'outfit' } : null, error: null }),
        limit: async () => ({ data: table === 'fabrics' && ambiguous && filters.some(([field]) => field === 'sku') ? [{ id: 'one' }, { id: 'two' }] : [], error: null }),
      }
      return query
    } }) }
    return (appModule(name) || require(name))
  })
  const response = await route.GET(new NextRequest('https://trial.invalid/api/barcode/lookup?barcode=POSH-U-ABC'))
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.equal(result.unit.location_type, 'br')
  assert.equal(result.stockSource, 'shared_readymade')
  ambiguous = true
  assert.equal((await route.GET(new NextRequest('https://trial.invalid/api/barcode/lookup?barcode=SKU'))).status, 409)
})

test('read polling pauses hidden tabs, prevents overlap, spaces refreshes and caps outage retries', context => {
  const { createReadPollingPolicy } = loadTypeScript('../../src/lib/read-polling.ts')
  let now = 0
  context.mock.method(Date, 'now', () => now)
  const polling = createReadPollingPolicy()
  assert.equal(polling.start(false), false)
  assert.equal(polling.start(true), true)
  assert.equal(polling.start(true), false)
  polling.success()
  now = 59999
  assert.equal(polling.start(true), false)
  now = 60000
  for (const delay of [60000, 120000, 240000, 300000, 300000]) {
    assert.equal(polling.start(true), true)
    polling.failure()
    now += delay - 1
    assert.equal(polling.start(true), false)
    now += 1
  }
  assert.equal(polling.start(true), true)
  polling.success()
  now += 60000
  assert.equal(polling.start(true), true)
  polling.failure()
  now += 60000
  assert.equal(polling.start(true), true)
  const stock = createReadPollingPolicy(30000)
  assert.equal(stock.start(true), true)
  stock.success()
  now += 29999
  assert.equal(stock.start(true), false)
  now += 1
  assert.equal(stock.start(true), true)
})

test('Master Offline stock migration keeps legacy FC rows separate from BR rows', () => {
  sql(`insert into fc_fabrics(id,data) values('00000000-0000-4000-8000-000000000001','{"name":"FC-only stock"}');`)
  const migration = readFileSync(new URL('../../supabase/migrations/20261012000000_master_offline_branch_inventory.sql', import.meta.url), 'utf8')
  sql(migration)
  sql(migration)
  assert.equal(sql(`select store_id from fc_fabrics where id='00000000-0000-4000-8000-000000000001';`), 'fc')
  assert.throws(() => sql(`insert into fc_fabrics(id,data,store_id) values('00000000-0000-4000-8000-000000000002','{}','warehouse');`), /fc_fabrics_store_id_check/)
  sql(`insert into fc_fabrics(id,data,store_id) values('00000000-0000-4000-8000-000000000003','{"name":"BR-only stock"}','br');`)
  assert.equal(value("count(*) from fc_fabrics where store_id='fc'"), 1)
  assert.equal(value("count(*) from fc_fabrics where store_id='br'"), 1)
})

test('retired barcode writers cannot reappear beside universal operations', () => {
  for (const path of ['events','transfers','backfill','reconcile-movements']) assert.equal(existsSync(new URL(`../../src/app/api/inventory/${path}/route.ts`,import.meta.url)),false)
  assert.equal(existsSync(new URL('../../src/lib/inventory-aggregate-sync.ts',import.meta.url)),false)
  const scanner = readFileSync(new URL('../../src/app/scan/page.tsx',import.meta.url),'utf8')
  assert.doesNotMatch(scanner,/reconcile-movements|\.from\(|Html5Qrcode/)
})

test('Ledger metadata stays photo-free and synchronized without changing stored photos or stock', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261006030000_tailor_floor_cached_list_data.sql', import.meta.url), 'utf8')
  sql(`insert into tailor_floor_documents(collection_name,document_id,data) values('ledger','cached','{"type":"production","qcStatus":"pending","imageUrls":{"chest":"original"},"imageUrl":"legacy"}');`)
  assert.equal(sql(`select data->>'qcStatus' from tailor_floor_documents_list where document_id='cached';`), 'pending')
  assert.equal(sql(`select (data ? 'imageUrls') or (data ? 'imageUrl') from tailor_floor_documents_list where document_id='cached';`), 'f')
  write('cached', { qcStatus: 'approved' }, true)
  assert.equal(sql(`select data->>'qcStatus' from tailor_floor_documents_list where document_id='cached';`), 'approved')
  assert.equal(sql(`select data->'imageUrls'->>'chest' from tailor_floor_documents where document_id='cached';`), 'original')
  sql(`update tailor_floor_documents set list_data=null where document_id='cached';`)
  sql(`begin;${migration}commit;`)
  assert.equal(sql(`select data->>'qcStatus' from tailor_floor_documents_list where document_id='cached';`), 'approved')
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  for (const role of ['anon', 'authenticated']) {
    assert.throws(() => sql(`set role ${role}; select * from tailor_floor_documents_list;`), /permission denied/)
  }
})

test('active-task index preserves data, covers approval requests and is safe to replay', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261006070000_tailor_active_task_read_index.sql', import.meta.url), 'utf8')
  const before = sql('select md5(coalesce(string_agg(data::text, document_id order by collection_name,document_id),\'\')) from tailor_floor_documents;')
  sql(migration)
  sql(migration)
  assert.equal(sql('select md5(coalesce(string_agg(data::text, document_id order by collection_name,document_id),\'\')) from tailor_floor_documents;'), before)
  const definition = sql("select indexdef from pg_indexes where indexname='tailor_floor_active_tasks_idx';")
  assert.ok(definition.includes('awaiting_approval'))
  assert.ok(definition.includes('priority_tasks'))
  assert.ok(definition.includes('document_id'))
})

test('available stock excludes commitments without pretending unmade pieces are physical', () => {
  const { stockAvailability } = loadTypeScript('../../src/lib/stock-availability.ts')
  const commitment = { quantity: 1 }
  assert.deepEqual(stockAvailability(1, [commitment]), { physical: 1, reserved: 1, available: 0, awaitingProduction: 0, committed: 1 })
  assert.deepEqual(stockAvailability(0, [commitment]), { physical: 0, reserved: 0, available: 0, awaitingProduction: 1, committed: 1 })
  assert.deepEqual(stockAvailability(1, [commitment, commitment]), { physical: 1, reserved: 1, available: 0, awaitingProduction: 1, committed: 2 })
})

test('stock availability API denies anonymous and non-inventory roles', async () => {
  const { NextRequest } = require('next/server')
  for (const role of [null, 'fc', 'franchise']) {
    const route = loadTypeScript('../../src/app/api/inventory/availability/route.ts', name => name === '@/lib/server-auth' ? { getSessionUser: () => role ? { role } : null } : (appModule(name) || require(name)))
    const response = await route.GET(new NextRequest('https://trial.invalid/api/inventory/availability'))
    assert.equal(response.status, role ? 403 : 401)
  }
})

test('stock availability API returns the complete RPC snapshot and fails closed on migration errors', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  const snapshot = { outfit: { M: { physical: 1, reserved: 1, available: 0, orders: [{ order_number: 'HELD' }] } } }
  let payload = { data: snapshot, error: null }
  const route = loadTypeScript('../../src/app/api/inventory/availability/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role: 'staff' }) }
    if (name === '@supabase/supabase-js') return { createClient: () => ({ rpc: async function (name) { assert.equal(name, 'tailor_stock_availability'); return payload } }) }
    return (appModule(name) || require(name))
  })
  const response = await route.GET(new NextRequest('https://trial.invalid/api/inventory/availability'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'no-store')
  assert.deepEqual((await response.json()).products, snapshot)
  payload = { data: null, error: { code: 'PGRST202' } }
  assert.equal((await route.GET(new NextRequest('https://trial.invalid/api/inventory/availability'))).status, 503)
})

test('universal barcode operations cannot bypass online dispatch or store bills', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  let calls = 0
  const route = loadTypeScript('../../src/app/api/inventory/operations/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role: 'admin', name: 'Trial' }) }
    if (name === '@supabase/supabase-js') return { createClient: () => ({
      rpc: async () => { calls++; return { data: { status: 'sold' }, error: null } },
    }) }
    return (appModule(name) || require(name))
  })
  const request = action => new NextRequest('https://trial.invalid/api/inventory/operations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operationId:'00000000-0000-4000-8000-000000001199',barcodes:['held-piece'],action,quantity:-1 }) })
  for (const action of ['sold','dispatched','quantity_adjustment']) assert.equal((await route.POST(request(action))).status,400)
  assert.equal(calls, 0)
})

test('historical shortage approval RPC remains inaccessible to public roles', () => {
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; select tailor_approve_order_task('saved-task',2,'Forged');`), /permission denied/)
})

test('historical legacy start RPC remains inaccessible to public roles', () => {
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; select tailor_start_legacy('00000000-0000-4000-8000-000000000501','[]','Trial','Trial','admin');`), /permission denied/)
})

test('historical live undo RPC remains inaccessible to public roles', () => {
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; select tailor_undo_live_start('00000000-0000-4000-8000-000000000301','live-task',0,'Wrong fabric','Forged');`), /permission denied/)
})

test('Master Offline checkout selects FC or BR bill series and requires one barcode per item', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  const calls = []
  const routeFor = role => loadTypeScript('../../src/app/api/fc/readymade/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => role ? ({ role, name: 'Cashier' }) : null }
    if (name === '@supabase/supabase-js') return { createClient: () => ({ rpc: async (rpc, params) => {
      calls.push({ rpc, params, role })
      if (rpc === 'master_offline_sell_readymades') return { data: { storeId: params.p_store_id, orderNumber: params.p_store_id === 'fc' ? 'FC-R-000001' : 'BR-R-000001' }, error: null }
      return { data: {}, error: null }
    }, from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }) }) }
    return (appModule(name) || require(name))
  })
  const request = body => new NextRequest('https://trial.invalid/api/fc/readymade', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId: '00000000-0000-4000-8000-000000000001', customerId: 'shared-customer', customerName: 'Customer', items: [{ stockId: 'online_outfit:outfit', qty: 1, size: 'M', barcodes: ['piece-1'] }], ...body }) })
  const fc = await routeFor('fc').POST(request({ storeId: 'fc' }))
  const br = await routeFor('fc').POST(request({ storeId: 'br' }))
  assert.equal((await fc.json()).order.orderNumber, 'FC-R-000001')
  assert.equal((await br.json()).order.orderNumber, 'BR-R-000001')
  assert.deepEqual(calls.slice(0, 2).map(call => call.params.p_store_id), ['fc', 'br'])
  assert.ok(calls.slice(0, 2).every(call => call.rpc === 'master_offline_sell_readymades' && call.params.p_performed_by === 'Cashier' && call.params.p_customer_id === 'shared-customer'))
  assert.equal((await routeFor('admin').POST(request({ storeId: 'other' }))).status, 400)
  assert.equal((await routeFor('fc').POST(request({ storeId: 'br', items: [{ stockId: 'online_outfit:outfit', qty: 2, size: 'M', barcodes: ['piece-1'] }] }))).status, 400)
  assert.equal((await routeFor('staff').POST(request({ storeId: 'fc' }))).status, 403)
  assert.equal((await routeFor(null).POST(request({ storeId: 'fc' }))).status, 401)
  assert.equal((await routeFor('fc').POST(request({}))).status, 409)
  assert.equal(calls.length, 2)
})

test('barcode registration accepts BR and counts shared Readymades labels across FC and BR', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  const calls = []
  const routeFor = (role, existingCount) => loadTypeScript('../../src/app/api/inventory/units/bulk-register/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role, name: 'Master cashier' }) }
    if (name === '@supabase/supabase-js') return { createClient: () => ({
      rpc: async (rpc, params) => {
        calls.push({ rpc, params })
        return existingCount >= 2 ? { data: null, error: { message: 'Stock is already fully labeled' } } : { data: params.p_labels, error: null }
      },
    }) }
    return (appModule(name) || require(name))
  })
  const request = labels => new NextRequest('https://trial.invalid/api/inventory/units/bulk-register', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ labels }) })
  const label = { barcode: 'BR-SHARED-002', itemName: 'Shared Readymade', productId: 'outfit', size: 'M', unitType: 'outfit', locationType: 'br', sharedReadymade: true }
  const blocked = await routeFor('fc', 2).POST(request([label]))
  assert.equal(blocked.status, 409)
  assert.equal(calls[0].rpc, 'register_inventory_labels')
  assert.equal(calls[0].params.p_actor, 'Master cashier')
  calls.length = 0
  const allowed = await routeFor('fc', 0).POST(request([label]))
  assert.equal(allowed.status, 200)
  assert.ok(calls.some(call => call.rpc === 'register_inventory_labels' && call.params.p_labels[0].locationType === 'br'))
  assert.equal((await routeFor('franchise', 0).POST(request([label]))).status, 403)
})

test('label product reads retain identity for renamed-product reprints and bypass cached stock', async context => {
  apiEnvironment(context)
  let clientOptions, projection
  const client = { from: table => {
    const query = {
      select: fields => { if (table === 'inventory_units') projection = fields; return query },
      eq: () => query, not: () => query, order: () => query, in: () => query, limit: () => query,
      then: resolve => Promise.resolve({ data: table === 'inventory_units' ? [{ id: 'unit', product_id: 'product', barcode: 'LABEL', item_name: 'Old name', location_type: 'br' }] : [], error: null }).then(resolve),
    }
    return query
  } }
  const route = loadTypeScript('../../src/app/api/inventory/units/route.ts', name => {
    if (name === '@supabase/supabase-js') return { createClient: (_url, _key, options) => { clientOptions = options; return client } }
    if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role: 'admin' }) }
    if (name === '@/lib/inventory-location') return { locationCode: () => 'BR' }
    if (name.startsWith('.')) return {}
    return (appModule(name) || require(name))
  })
  const { NextRequest } = require('next/server')
  const response = await route.GET(new NextRequest('https://trial.invalid/api/inventory/units?productId=product'))
  assert.equal(response.status, 200)
  assert.ok(projection.split(',').map(field => field.trim()).includes('product_id'))
  assert.equal((await response.json()).units[0].product_id, 'product')
  let fetchOptions
  context.mock.method(globalThis, 'fetch', async (_input, options) => { fetchOptions = options; return Response.json([]) })
  await clientOptions.global.fetch('https://trial.invalid', { cache: 'force-cache' })
  assert.equal(fetchOptions.cache, 'no-store')
})

test('branch reprints use the renamed catalogue name for branch and transferred labels', async context => {
  const source = readFileSync(new URL('../../src/components/PrintLabelsModal.tsx', import.meta.url), 'utf8')
  const tree = ts.createSourceFile('modal.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const expressions = {}
  const visit = node => {
    if (ts.isVariableDeclaration(node) && ['productIds', 'productForUnit', 'reprintExisting', 'refresh', 'createMissing'].includes(node.name.getText(tree))) expressions[node.name.getText(tree)] = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const products = [{ id: 'br-product', sourceFabricId: 'fc-product', name: 'Pure Banarasi Silk Yellow Dupatta', sku: 'YELLOW' }]
  const units = [
    { barcode: 'BR-LABEL', product_id: 'br-product', item_name: 'Yellow Dupatta', location_type: 'br' },
    { barcode: 'FC-LABEL', product_id: 'fc-product', item_name: 'Yellow Dupatta', location_type: 'br' },
  ]
  const compiled = ts.transpileModule(`const productIds = ${expressions.productIds}; const productForUnit = ${expressions.productForUnit}; module.exports = ${expressions.reprintExisting}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const loaded = { exports: {} }, patches = []
  let labels
  context.mock.method(globalThis, 'fetch', async (_url, options) => { patches.push(JSON.parse(options.body)); return Response.json({ updated: 1 }) })
  new Function('module', 'products', 'defaultLocationType', 'existing', 'setBusy', 'setError', 'setLabels', 'refresh', 'onDataChanged', compiled)(
    loaded, products, 'br', units, () => {}, message => { assert.equal(message, '') }, result => { labels = result }, async () => {}, undefined,
  )
  await loaded.exports()
  assert.deepEqual(patches.map(patch => patch.productId), ['br-product', 'fc-product'])
  assert.ok(patches.every(patch => patch.itemName === products[0].name))
  assert.deepEqual(labels.map(label => label.barcode), ['BR-LABEL', 'FC-LABEL'])
  assert.ok(labels.every(label => label.itemName === products[0].name))
  assert.match(expressions.refresh, /products.flatMap\(productIds\)/)
  assert.match(expressions.createMissing, /productIds\(product\).includes\(unit.product_id\)/)
})

test('reprint name sync updates only registered labels for the selected product and store role', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  const calls = []
  const labels = [
    { id: 'unit-1', barcode: 'LABEL-1', product_id: 'product-1', location_type: 'br', location_id: null },
    { id: 'unit-2', barcode: 'LABEL-2', product_id: 'product-1', location_type: 'br', location_id: null },
  ]
  const routeFor = (role, units = labels) => loadTypeScript('../../src/app/api/inventory/units/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role, name: 'Master admin', franchiseId: 'assigned' }) }
    if (name === '@/lib/inventory-location') return { locationCode: () => '' }
    if (name === './bulk-register/route' || name === '../operations/route') return { POST: async () => new Response('{}') }
    if (name === '@supabase/supabase-js') {
      const client = { from: table => {
        assert.equal(table, 'inventory_units')
        const query = {
          select: () => query,
          in: (field, values) => { calls.push(['in', field, values]); return query },
          eq: (field, value) => { calls.push(['eq', field, value]); return query },
          neq: (field, value) => { calls.push(['neq', field, value]); return query },
          limit: () => query,
          update: values => { calls.push(['update', values]); return query },
          then: resolve => Promise.resolve({ data: units, error: null }).then(resolve),
        }
        return query
      } }
      return { createClient: () => client }
    }
    return (appModule(name) || require(name))
  })
  const request = (overrides = {}) => new NextRequest('https://trial.invalid/api/inventory/units', { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'sync_product_name', productId: 'product-1', itemName: 'Renamed Malai Cotton', sku: 'MC-1', barcodes: ['LABEL-1', 'LABEL-2'], ...overrides }) })
  assert.equal((await routeFor('admin').PATCH(request())).status, 200)
  assert.deepEqual(calls.find(call => call[0] === 'update'), ['update', { item_name: 'Renamed Malai Cotton', sku: 'MC-1' }])
  assert.ok(calls.some(call => call[0] === 'eq' && call[1] === 'product_id' && call[2] === 'product-1'))
  calls.length = 0
  assert.equal((await routeFor('fc', labels.map(unit => ({ ...unit, location_type: 'online' }))).PATCH(request())).status, 403)
  assert.equal((await routeFor('franchise').PATCH(request())).status, 403)
  assert.equal((await routeFor('admin', [labels[0]]).PATCH(request())).status, 409)
  calls.length = 0
  assert.equal((await routeFor('fc').PATCH(request({ barcodes: undefined, locationType: 'br' }))).status, 200)
  assert.ok(calls.some(call => call[0] === 'eq' && call[1] === 'location_type' && call[2] === 'br'))
})

test('store staff can load incoming transfer labels for BR', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  let clientOptions
  const route = loadTypeScript('../../src/app/api/inventory/incoming/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role: 'staff', name: 'BR tailor' }) }
    if (name === '@/lib/inventory-location') return { locationName: () => 'Poshakh FC' }
    if (name === '@supabase/supabase-js') {
      const client = { from: table => {
        const rows = table === 'inventory_units'
          ? [{ id: 'unit-1', barcode: 'INCOMING-1', item_name: 'Test dupatta', size: 'quantity', unit_type: 'accessory', unit_of_measure: 'piece', current_quantity: 1, product_id: 'product-1', updated_at: '2026-10-24T00:00:00Z' }]
          : [{ inventory_unit_id: 'unit-1', from_location_type: 'fc', from_location_id: null, from_location_name: 'Poshakh FC', performed_by: 'FC staff', occurred_at: '2026-10-24T00:00:00Z' }]
        const query = {
          select: () => query,
          eq: () => query,
          order: () => query,
          limit: () => query,
          in: () => query,
          then: resolve => Promise.resolve({ data: rows, error: null }).then(resolve),
        }
        return query
      } }
      return { createClient: (_url, _key, options) => { clientOptions = options; return client } }
    }
    return (appModule(name) || require(name))
  })
  const response = await route.GET(new NextRequest('https://trial.invalid/api/inventory/incoming?store=br'))
  assert.equal(response.status, 200)
  const body = await response.json()
  assert.equal(body.incoming[0].barcode, 'INCOMING-1')
  assert.equal(body.incoming[0].from, 'Poshakh FC')
  let fetchOptions
  context.mock.method(globalThis, 'fetch', async (_input, options) => {
    fetchOptions = options
    return Response.json([])
  })
  await clientOptions.global.fetch('https://trial.invalid/rest/v1/inventory_units', { cache: 'force-cache', headers: { apikey: 'trial-only' } })
  assert.equal(fetchOptions.cache, 'no-store')
  assert.equal(fetchOptions.headers.apikey, 'trial-only')
})

test('universal label registry retries preserve identity and shared capacity spans FC and BR', () => {
  const labels = [{ barcode: 'UNIVERSAL-FC-1', productId: 'outfit', itemName: 'Test outfit', unitType: 'outfit', size: 'M', locationType: 'fc' }]
  const register = entries => sql(`select register_inventory_labels('${JSON.stringify(entries)}'::jsonb,'Test admin');`)
  register(labels)
  register(labels)
  assert.equal(value("count(*) from inventory_units where barcode='UNIVERSAL-FC-1'"), 1)
  register(Array.from({ length: 4 }, (_, index) => ({ ...labels[0], barcode: `UNIVERSAL-BR-${index}`, locationType: 'br' })))
  assert.throws(() => register([{ ...labels[0], barcode: 'OVER-CAPACITY', locationType: 'online' }]), /fully labeled/)
  assert.equal(value("count(*) from inventory_units where product_id='outfit' and size='M'"), 5)
  assert.equal(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`), '5')
})

test('universal label registry rolls back the entire batch and rejects relinking a barcode', () => {
  const label = { barcode: 'REGISTRY-FIRST', productId: 'outfit', itemName: 'Test outfit', size: 'M', unitType: 'outfit', locationType: 'fc' }
  const register = entries => sql(`select register_inventory_labels('${JSON.stringify(entries)}'::jsonb,'Test admin');`)
  assert.throws(() => register([label, { ...label, barcode: 'REGISTRY-BAD', size: 'L' }]), /fully labeled/)
  assert.equal(value("count(*) from inventory_units where barcode like 'REGISTRY-%'"), 0)
  register([label])
  assert.throws(() => register([{ ...label, size: 'L' }]), /different physical unit/)
  assert.equal(sql(`select size from inventory_units where barcode='REGISTRY-FIRST';`), 'M')
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; select register_inventory_labels('[]','Forged');`), /permission denied/)
})

test('universal transfer requires receipt, preserves shared stock, and retries exactly once', () => {
  sql(`select register_inventory_labels('[{"barcode":"TRANSFER-UNIT","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');`)
  const send = `select universal_inventory_operation('00000000-0000-4000-8000-000000000901','send','["TRANSFER-UNIT"]','Trial','fc','br',null,'BR replenishment');`
  sql(send)
  sql(send)
  assert.equal(sql(`select status from inventory_units where barcode='TRANSFER-UNIT';`), 'in_transit')
  assert.equal(sql(`select location_type from inventory_units where barcode='TRANSFER-UNIT';`), 'br')
  assert.equal(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`), '5')
  assert.equal(value("count(*) from inventory_events where reference_id='00000000-0000-4000-8000-000000000901'"), 1)
  const receive = `select universal_inventory_operation('00000000-0000-4000-8000-000000000902','receive','["TRANSFER-UNIT"]','Trial','fc');`
  sql(receive)
  sql(receive)
  assert.equal(sql(`select status from inventory_units where barcode='TRANSFER-UNIT';`), 'available')
  assert.equal(value("count(*) from inventory_events where reference_id='00000000-0000-4000-8000-000000000902'"), 1)
  assert.throws(() => sql(send.replace('BR replenishment','Another request')), /different request/)
})

test('FC to BR receipt creates one payable without replacing supplier cost, and reverse transfer keeps both balances', () => {
  const sourceInvoice='00000000-0000-4000-8000-000000001301'
  const transferOne='00000000-0000-4000-8000-000000001302'
  const receiptOne='00000000-0000-4000-8000-000000001303'
  const transferTwo='00000000-0000-4000-8000-000000001304'
  const receiptTwo='00000000-0000-4000-8000-000000001305'
  sql(`insert into vendors(id,name,short_code) values('TEST-SUPPLIER','Test supplier','TS');
    insert into purchase_invoices(id,vendor_id,invoice_no,code,invoice_date,amount_ex_gst,payment_type)
      values('${sourceInvoice}','TEST-SUPPLIER','SUP-1','TS SUP-1','2026-10-01',30,'credit');
    select register_inventory_labels('[
      {"barcode":"INTERSTORE-COSTED","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"},
      {"barcode":"INTERSTORE-PENDING","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}
    ]'::jsonb,'Trial');
    update inventory_units set purchase_invoice_id='${sourceInvoice}',unit_cost=30,cost_status='set' where barcode='INTERSTORE-COSTED';`)
  sql(`select universal_inventory_operation('${transferOne}','send','["INTERSTORE-COSTED","INTERSTORE-PENDING"]','Trial','fc','br',null,'Replenishment');`)
  sql(`select universal_inventory_operation('${receiptOne}','receive','["INTERSTORE-COSTED","INTERSTORE-PENDING"]','Trial','fc','br');`)
  sql(`select universal_inventory_operation('${receiptOne}','receive','["INTERSTORE-COSTED","INTERSTORE-PENDING"]','Trial','fc','br');`)
  const brInvoice=sql(`select id from purchase_invoices where internal_transfer_id='${transferOne}';`)
  assert.equal(sql(`select vendor_id||'/'||internal_transfer_from||'/'||internal_transfer_to from purchase_invoices where id='${brInvoice}';`),'internal-poshakh-fc/fc/br')
  assert.equal(sql(`select purchase_invoice_id||'/'||interstore_invoice_id from inventory_units where barcode='INTERSTORE-COSTED';`),`${sourceInvoice}/${brInvoice}`)
  assert.equal(sql(`select amount_ex_gst from purchase_invoices where id='${brInvoice}';`),'30.00')
  assert.equal(value(`count(*) from interstore_invoice_lines where invoice_id='${brInvoice}'`),2)
  assert.equal(value(`count(*) from inventory_events where reference_id='${receiptOne}' and event_type='transfer_in'`),2)
  assert.equal(value(`count(*) from purchase_invoices where internal_transfer_id='${transferOne}'`),1)
  sql(`select set_pending_unit_cost('["INTERSTORE-PENDING"]'::jsonb,12,'Admin','admin');`)
  assert.equal(sql(`select amount_ex_gst from purchase_invoices where id='${brInvoice}';`),'42.00')
  assert.equal(sql(`select amount_ex_gst from purchase_invoices where id='${sourceInvoice}';`),'30.00')
  sql(`select universal_inventory_operation('${transferTwo}','send','["INTERSTORE-COSTED"]','Trial','fc','fc',null,'Return to FC');
    select universal_inventory_operation('${receiptTwo}','receive','["INTERSTORE-COSTED"]','Trial','fc','fc');`)
  const fcInvoice=sql(`select id from purchase_invoices where internal_transfer_id='${transferTwo}';`)
  assert.equal(sql(`select vendor_id||'/'||internal_transfer_from||'/'||internal_transfer_to from purchase_invoices where id='${fcInvoice}';`),'internal-poshakh-br/br/fc')
  assert.equal(sql(`select amount_ex_gst from purchase_invoices where id='${brInvoice}';`),'42.00')
  assert.equal(sql(`select amount_ex_gst from purchase_invoices where id='${fcInvoice}';`),'30.00')
})

test('universal branch transfer changes branch balances atomically and failed batches roll back', () => {
  const productId = '00000000-0000-4000-8000-000000000910'
  sql(`insert into fc_fabrics(id,store_id,data) values('${productId}','fc','{"name":"Branch accessory","quantity":2}');
    select register_inventory_labels('[{"barcode":"BRANCH-UNIT","productId":"${productId}","itemName":"Branch accessory","unitType":"accessory","locationType":"fc"}]','Trial');`)
  assert.throws(() => sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000000911','send','["BRANCH-UNIT","ZZ-UNKNOWN"]','Trial','fc','br',null,'Transfer');`), /unregistered/)
  assert.equal(sql(`select status from inventory_units where barcode='BRANCH-UNIT';`), 'available')
  assert.equal(sql(`select data->>'quantity' from fc_fabrics where id='${productId}';`), '2')
  sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000000912','send','["BRANCH-UNIT"]','Trial','fc','br',null,'Transfer');
    select universal_inventory_operation('00000000-0000-4000-8000-000000000913','receive','["BRANCH-UNIT"]','Trial','fc');`)
  assert.equal(Number(sql(`select data->>'quantity' from fc_fabrics where id='${productId}';`)), 1)
  assert.equal(Number(sql(`select data->>'quantity' from fc_fabrics where store_id='br' and data->>'sourceFabricId'='${productId}';`)), 1)
})

test('universal deductions protect online commitments and forbid cashier stock corrections', () => {
  sql(`select register_inventory_labels('[{"barcode":"HELD-UNIT","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');
    insert into production_orders(id,"orderNumber",platform,status) values('hold-universal','HELD','Shopify','Order Placed');
    select tailor_sync_order('hold-universal','[{"productId":"outfit","size":"M","quantity":5}]',false);`)
  const operation = `select universal_inventory_operation('00000000-0000-4000-8000-000000000920','deduct','["HELD-UNIT"]','Trial','admin',null,null,'Damaged',1);`
  assert.throws(() => sql(operation), /reserved/)
  assert.throws(() => sql(operation.replace("'admin'","'fc'")), /administrator approval/)
  assert.equal(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`), '5')
  assert.equal(sql(`select status from inventory_units where barcode='HELD-UNIT';`), 'available')
})

test('universal returns require the original bill and keep returned pieces in inspection', () => {
  sql(`update fabrics set "sellingPrice"=1000 where id='outfit';
    select register_inventory_labels('[{"barcode":"RETURN-UNIT","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');
    select master_offline_sell_readymades('00000000-0000-4000-8000-000000000930','fc','Customer','','[{"stockId":"online_outfit:outfit","qty":1,"size":"M","barcodes":["RETURN-UNIT"]}]',null,'Cash','Trial');`)
  const operation = `select universal_inventory_operation('00000000-0000-4000-8000-000000000931','return','["RETURN-UNIT"]','Trial','fc',null,null,'Customer return',null,'00000000-0000-4000-8000-000000000930');`
  assert.throws(() => sql(operation.replace('000000000930','000000000939')), /does not belong/)
  sql(operation)
  sql(operation)
  assert.equal(sql(`select status from inventory_units where barcode='RETURN-UNIT';`), 'inspection')
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)), 4)
  sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000000932','inspect','["RETURN-UNIT"]','Trial','fc');`)
  assert.equal(sql(`select status from inventory_units where barcode='RETURN-UNIT';`), 'available')
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)), 5)
})

const trialInvoice = (status = 'live') => {
  sql(`insert into vendors(id,name) values('vendor-sb','Shobhna') on conflict do nothing;
    insert into purchase_invoices(id,vendor_id,invoice_no,code,invoice_date,amount_ex_gst,gst_enabled,gst_rate,payment_type,credit_days,status)
    values('00000000-0000-4000-8000-0000000009a0','vendor-sb','1214','SB 1214','2026-10-01',150000,true,5,'credit',90,'${status}') on conflict (id) do update set status=excluded.status;`)
  return '00000000-0000-4000-8000-0000000009a0'
}

test('universal new stock receipt atomically increases stock and creates labels once', () => {
  const invoice = trialInvoice()
  const receipt = `select universal_stock_receipt('00000000-0000-4000-8000-000000000940','outfit','br','M',2,'Supplier invoice 42','Trial','fc','${invoice}',null);`
  sql(receipt)
  sql(receipt)
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)), 7)
  assert.equal(value("count(*) from inventory_units where product_id='outfit' and location_type='br'"), 2)
  assert.throws(() => sql(receipt.replace("'fc'","'staff'")), /access required/)
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)), 7)
})

test('purchase invoices link received stock, keep employee costs pending and block closed or missing invoices', () => {
  const invoice = trialInvoice()
  const receive = (id, role, cost = 'null', invoiceId = `'${invoice}'`) => sql(`select universal_stock_receipt('00000000-0000-4000-8000-${id}','outfit','fc','M',1,${invoiceId === 'null' ? "'Production batch 7'" : 'null'},'Trial','${role}',${invoiceId},${cost});`)
  assert.throws(() => receive('0000000009a1', 'fc', 'null', 'null'), /Select the purchase invoice/)
  assert.throws(() => receive('0000000009a2', 'fc', '500'), /Only administrators/)
  receive('0000000009a3', 'fc')
  assert.equal(sql(`select cost_status||':'||coalesce(unit_cost::text,'') from inventory_units where location_type='fc' and product_id='outfit';`), 'pending:')
  receive('0000000009a4', 'admin', '650')
  assert.equal(value(`count(*) from inventory_units where purchase_invoice_id='${invoice}' and cost_status='set' and unit_cost=650`), 1)
  const pending = sql(`select barcode from inventory_units where cost_status='pending';`)
  assert.throws(() => sql(`select set_pending_unit_cost('["${pending}"]',600,'Trial','fc');`), /Only administrators/)
  assert.equal(sql(`select set_pending_unit_cost('["${pending}"]',600,'Trial','admin');`), '1')
  assert.equal(value(`count(*) from inventory_units where cost_status='pending'`), 0)
  assert.equal(value(`gst_amount from purchase_invoices where id='${invoice}'`), 7500)
  assert.equal(sql(`select due_date from purchase_invoices where id='${invoice}';`), '2026-12-30')
  trialInvoice('closed')
  assert.throws(() => receive('0000000009a5', 'admin', '650'), /closed/)
  receive('0000000009a6', 'admin', 'null', 'null')
  assert.equal(value(`count(*) from inventory_units where cost_status='none'`), 1)
  assert.throws(() => sql(`insert into purchase_invoices(vendor_id,invoice_no,code,invoice_date,amount_ex_gst,payment_type) values('vendor-sb',' 1214 ','SB 1214','2026-10-02',1,'credit');`), /duplicate key/)
  assert.equal(sql(`select has_table_privilege('anon','purchase_invoices','SELECT');`), 'f')
  sql(`insert into bank_transactions(id,txn_date,particulars,debit) values('00000000-0000-4000-8000-0000000009b0','2026-10-05','NEFT SHOBHNA',50000);
    insert into purchase_invoice_payments(invoice_id,paid_on,amount,mode,bank_transaction_id) values('${invoice}','2026-10-05',50000,'bank','00000000-0000-4000-8000-0000000009b0');`)
  assert.throws(() => sql(`insert into purchase_invoice_payments(invoice_id,paid_on,amount,mode,bank_transaction_id) values('${invoice}','2026-10-05',50000,'upi','00000000-0000-4000-8000-0000000009b0');`), /duplicate key/)
  sql(`delete from bank_transactions where id='00000000-0000-4000-8000-0000000009b0';`)
  assert.equal(value(`count(*) from purchase_invoice_payments where bank_transaction_id is null`), 1)
})

test('universal fabric receipt tracks metres and correction decreases both roll and balance', () => {
  const created = JSON.parse(sql(`select universal_stock_receipt('00000000-0000-4000-8000-000000000950','fabric','online',null,2.5,'Supplier roll 42','Trial','admin');`))
  assert.equal(created.length, 1)
  assert.equal(Number(created[0].current_quantity), 2.5)
  assert.equal(Number(sql(`select "currentLength" from fabrics where id='fabric';`)), 102.5)
  sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000000951','deduct','["${created[0].barcode}"]','Trial','admin',null,null,'Measured damage',0.5);`)
  assert.equal(Number(sql(`select "currentLength" from fabrics where id='fabric';`)), 102)
  assert.equal(Number(sql(`select current_quantity from inventory_units where barcode='${created[0].barcode}';`)), 2)
})

test('universal operation API uses authenticated actor and scope and rejects nonbill sales', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  const calls = []
  const routeFor = role => loadTypeScript('../../src/app/api/inventory/operations/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => role ? { role, name: 'Real cashier', franchiseId: 'assigned-franchise' } : null }
    if (name === '@supabase/supabase-js') return { createClient: () => ({
      from: () => { const query = { select: () => query, in: () => query, eq: async () => ({ data: [], error: null }) }; return query },
      rpc: async (rpc, params) => { calls.push({ rpc, params }); return { data: [], error: null } },
    }) }
    return (appModule(name) || require(name))
  })
  const request = updates => new NextRequest('https://trial.invalid/api/inventory/operations', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ operationId: '00000000-0000-4000-8000-000000000960', action: 'send', barcodes: ['piece'], locationType: 'br', reason: 'Replenishment', performedBy: 'Forged', role: 'admin', franchiseId: 'other', ...updates }) })
  assert.equal((await routeFor('fc').POST(request({}))).status, 200)
  assert.equal(calls[0].rpc, 'universal_inventory_operation')
  assert.equal(calls[0].params.p_actor, 'Real cashier')
  assert.equal(calls[0].params.p_role, 'fc')
  assert.equal(calls[0].params.p_franchise_id, null)
  assert.equal((await routeFor('admin').POST(request({ action: 'sold' }))).status, 400)
  assert.equal((await routeFor(null).POST(request({}))).status, 401)
  assert.equal((await routeFor('admin').POST(request({ operationId: '' }))).status, 400)
  assert.equal(calls.length, 1)
})

test('legacy stock entry readiness fails closed before any aggregate write can start', async context => {
  const { requireBarcodeSchema } = loadTypeScript('../../src/lib/barcode-identity.ts', name => name === './create-uuid' ? loadTypeScript('../../src/lib/create-uuid.ts') : (appModule(name) || require(name)))
  let ready = false
  context.mock.method(globalThis, 'fetch', async (path, options) => {
    assert.equal(path, '/api/inventory/operations')
    assert.equal(options.credentials, 'include')
    return Response.json(ready ? { ready: true } : { error: 'Universal stock migrations are pending' }, { status: ready ? 200 : 503 })
  })
  await assert.rejects(requireBarcodeSchema(), /migrations are pending/)
  ready = true
  await requireBarcodeSchema()
})

test('barcode conversion updates codes in one batch without changing stock, unit IDs or historical bills', () => {
  sql(`update fabrics set "sellingPrice"=1000 where id='outfit';
    select register_inventory_labels('[{"barcode":"LEGACY-PRINTED-M","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');
    select master_offline_sell_readymades('00000000-0000-4000-8000-000000000970','fc','Customer','','[{"stockId":"online_outfit:outfit","qty":1,"size":"M","barcodes":["LEGACY-PRINTED-M"]}]',null,'Cash','Trial');`)
  const snapshot = () => sql(`select jsonb_build_object('stock',(select "stockBreakdown" from fabrics where id='outfit'),'units',(select jsonb_agg(jsonb_build_object('id',id,'quantity',current_quantity,'status',status,'product',product_id,'location',location_type)) from inventory_units),'bills',(select jsonb_agg(data) from offline_orders),'events',(select jsonb_agg(to_jsonb(event) order by id) from inventory_events event),'reservations',(select jsonb_agg(to_jsonb(reservation)) from tailor_order_reservations reservation));`)
  const before = snapshot()
  const preview = JSON.parse(sql(`select standardize_inventory_barcodes('Trial',true);`))
  assert.equal(preview.count, 1)
  assert.equal(sql(`select barcode from inventory_units;`), 'LEGACY-PRINTED-M')
  assert.equal(value('count(*) from inventory_barcode_replacements'), 0)
  const applied = JSON.parse(sql(`select standardize_inventory_barcodes('Trial',false);`))
  assert.equal(applied.mappings[0].barcode, `POSH-U-${applied.mappings[0].unitId.replaceAll('-','').toUpperCase()}`)
  assert.equal(applied.mappings[0].needsPhysicalLabel, false)
  assert.equal(snapshot(), before)
  assert.equal(value('count(*) from inventory_barcode_replacements'), 1)
  assert.equal(JSON.parse(sql(`select standardize_inventory_barcodes('Trial',false);`)).count, 0)
})

test('barcode conversion preserves modern codes and rolls back every change on collision', () => {
  sql(`select create_inventory_unit('LEGACY-FIRST','outfit','First','outfit',null,'M');
    select create_inventory_unit('LEGACY-SECOND','outfit','Second','outfit',null,'M');`)
  const units = JSON.parse(sql(`select jsonb_agg(to_jsonb(unit) order by id) from inventory_units unit;`))
  const collision = `POSH-U-${units[1].id.replaceAll('-','').toUpperCase()}`
  sql(`select create_inventory_unit('${collision}','outfit','Modern','outfit',null,'M');`)
  assert.throws(() => sql(`select standardize_inventory_barcodes('Trial',false);`), /collides/)
  assert.equal(value('count(*) from inventory_barcode_replacements'), 0)
  assert.equal(value("count(*) from inventory_units where barcode in ('LEGACY-FIRST','LEGACY-SECOND')"), 2)
  for (const role of ['anon','authenticated']) assert.throws(() => sql(`set role ${role}; select standardize_inventory_barcodes('Forged',false);`), /permission denied/)
})

test('barcode conversion rejects a stale preview fingerprint without updating any code', () => {
  sql(`select create_inventory_unit('BEFORE-PREVIEW','outfit','First','outfit',null,'M');`)
  const preview = JSON.parse(sql(`select standardize_inventory_barcodes('Trial',true);`))
  sql(`select create_inventory_unit('AFTER-PREVIEW','outfit','Second','outfit',null,'M');`)
  assert.throws(() => sql(`select standardize_inventory_barcodes('Trial',false,'${preview.fingerprint}');`), /changed since preview/)
  assert.equal(value('count(*) from inventory_barcode_replacements'), 0)
  assert.equal(value("count(*) from inventory_units where barcode in ('BEFORE-PREVIEW','AFTER-PREVIEW')"), 2)
})

test('barcode conversion API is admin-only, defaults to preview and requires explicit apply confirmation', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  const calls = []
  const routeFor = role => loadTypeScript('../../src/app/api/barcode/standardize/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => role ? { role, name: 'Real admin' } : null }
    if (name === '@supabase/supabase-js') return { createClient: () => ({ rpc: async (rpc, params) => { calls.push({ rpc, params }); return { data: { count: 1 }, error: null } } }) }
    return (appModule(name) || require(name))
  })
  const request = body => new NextRequest('https://trial.invalid/api/barcode/standardize',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
  assert.equal((await routeFor('admin').POST(request({}))).status,200)
  assert.equal(calls[0].params.p_dry_run,true)
  assert.equal((await routeFor('admin').POST(request({apply:true}))).status,400)
  assert.equal((await routeFor('fc').POST(request({}))).status,403)
  assert.equal((await routeFor(null).POST(request({}))).status,401)
  assert.equal((await routeFor('admin').POST(request({apply:true,confirm:'REPLACE_OLD_BARCODES',fingerprint:'a'.repeat(32)}))).status,200)
  assert.equal(calls[1].params.p_dry_run,false)
  assert.equal(calls[1].params.p_actor,'Real admin')
  assert.equal(calls.length,2)
})

test('replacement label export paginates and excludes retired units', async context=>{
  apiEnvironment(context)
  const {NextRequest}=require('next/server')
  const route=loadTypeScript('../../src/app/api/barcode/standardize/route.ts',name=>{
    if(name==='@/lib/server-auth')return {getSessionUser:()=>({role:'admin',name:'Trial'})}
    if(name==='@supabase/supabase-js')return {createClient:()=>({from:table=>{
      assert.equal(table,'inventory_barcode_replacements')
      const builder={
        select(selection){assert.ok(selection.includes('inventory_units('));return builder},
        order(){return builder},
        async range(from){return {data:from===0 ? [
      {old_barcode:'OLD-1',new_barcode:'POSH-U-1',inventory_units:{id:'1',barcode:'POSH-U-1',item_name:'Kurta',size:'M',status:'available',current_quantity:1,location_type:'fc',location_name:'Poshakh FC'}},
      {old_barcode:'OLD-2',new_barcode:'POSH-U-2',inventory_units:{id:'2',barcode:'POSH-U-2',item_name:'Saree',status:'sold',current_quantity:0,location_type:'br',location_name:'Poshakh BR'}},
        ]:[],error:null}}
      }
      return builder
    }})}
    return (appModule(name) || require(name))
  })
  const response=await route.GET(new NextRequest('https://trial.invalid/api/barcode/standardize'))
  const result=await response.json()
  assert.equal(response.status,200)
  assert.equal(response.headers.get('cache-control'),'private, no-store')
  assert.equal(result.count,2)
  assert.equal(result.labels.length,1)
  assert.deepEqual(result.labels[0],{barcode:'POSH-U-1',itemName:'Kurta',size:'M',locationType:'fc',locationName:'Poshakh FC'})
})

test('operation retry after barcode conversion returns current labels without rewriting its audit snapshot', () => {
  sql(`select register_inventory_labels('[{"barcode":"LEGACY-RETRY","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');`)
  const operation = `select universal_inventory_operation('00000000-0000-4000-8000-000000000980','send','["LEGACY-RETRY"]','Trial','fc','br',null,'Replenishment');`
  sql(operation)
  const stored = sql(`select result::text from inventory_operations where id='00000000-0000-4000-8000-000000000980';`)
  sql(`select standardize_inventory_barcodes('Trial',false);`)
  const retry = JSON.parse(sql(operation))
  assert.match(retry[0].barcode,/^POSH-U-[A-F0-9]{32}$/)
  assert.equal(sql(`select result::text from inventory_operations where id='00000000-0000-4000-8000-000000000980';`),stored)
  assert.equal(value("count(*) from inventory_events where reference_id='00000000-0000-4000-8000-000000000980'"),1)
})

test('external transfers decrement shared stock on send and credit destination only on receipt', () => {
  for (const [destination,locationId,suffix] of [['fba',null,'1'],['franchise','trial-franchise','2']]) {
    const barcode = `EXTERNAL-${suffix}`
    const idLiteral = locationId ? `'${locationId}'` : 'null'
    sql(`select register_inventory_labels('[{"barcode":"${barcode}","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');`)
    const before = Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`))
    sql(`select universal_inventory_operation('00000000-0000-4000-8000-00000000100${suffix}','send','["${barcode}"]','Trial','admin','${destination}',${idLiteral},'External replenishment');`)
    assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)),before-1)
    assert.equal(sql(`select status from inventory_units where barcode='${barcode}';`),'in_transit')
    const balance = destination==='fba' ? `select coalesce(sum((data->'stockBreakdown'->>'M')::numeric),0) from fba_inventory;` : `select coalesce(sum(quantity),0) from franchise_stock;`
    assert.equal(Number(sql(balance)),0)
    const receipt = `select universal_inventory_operation('00000000-0000-4000-8000-00000000101${suffix}','receive','["${barcode}"]','Trial','${destination==='franchise' ? 'franchise' : 'admin'}',null,null,null,null,null,${idLiteral});`
    sql(receipt)
    sql(receipt)
    assert.equal(Number(sql(balance)),1)
    sql(`select universal_inventory_operation('00000000-0000-4000-8000-00000000102${suffix}','send','["${barcode}"]','Trial','admin','fc',null,'Return replenishment');`)
    assert.equal(Number(sql(balance)),0)
    sql(`select universal_inventory_operation('00000000-0000-4000-8000-00000000103${suffix}','receive','["${barcode}"]','Trial','fc');`)
    assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)),before)
  }
})

test('franchise receipt rejects another franchise and external transfer cannot take reserved stock', () => {
  sql(`select register_inventory_labels('[{"barcode":"FRANCHISE-SCOPE","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');
    select universal_inventory_operation('00000000-0000-4000-8000-000000001110','send','["FRANCHISE-SCOPE"]','Trial','admin','franchise','assigned','Replenishment');`)
  assert.throws(() => sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000001111','receive','["FRANCHISE-SCOPE"]','Trial','franchise',null,null,null,null,null,'other');`),/outside your franchise/)
  assert.equal(value('count(*) from franchise_stock'),0)
  sql(`select register_inventory_labels('[{"barcode":"EXTERNAL-HELD","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');
    insert into production_orders(id,"orderNumber",platform,status) values('external-hold','HELD','Shopify','Order Placed');
    select tailor_sync_order('external-hold','[{"productId":"outfit","size":"M","quantity":4}]',false);`)
  assert.throws(() => sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000001112','send','["EXTERNAL-HELD"]','Trial','admin','fba',null,'Replenishment');`),/reserved/)
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)),4)
  assert.equal(sql(`select status from inventory_units where barcode='EXTERNAL-HELD';`),'available')
})

test('partial fabric transfer creates a child cut and preserves parent metres and aggregate balances', () => {
  sql(`select register_inventory_labels('[{"barcode":"PARENT-ROLL","productId":"fabric","itemName":"Test fabric","unitType":"fabric_roll","originalQuantity":10,"unitOfMeasure":"m","locationType":"online"}]','Trial');`)
  const transfer = `select universal_inventory_operation('00000000-0000-4000-8000-000000001120','send','["PARENT-ROLL"]','Trial','admin','franchise','trial-franchise','Transfer cut',2.5);`
  const sent = JSON.parse(sql(transfer))
  assert.equal(sent.length,1)
  assert.equal(sent[0].unit_type,'fabric_cut')
  assert.match(sent[0].barcode,/^POSH-U-/)
  assert.equal(Number(sent[0].current_quantity),2.5)
  assert.equal(Number(sql(`select current_quantity from inventory_units where barcode='PARENT-ROLL';`)),7.5)
  assert.equal(Number(sql(`select "currentLength" from fabrics where id='fabric';`)),97.5)
  sql(transfer)
  assert.equal(value("count(*) from inventory_units where unit_type='fabric_cut'"),1)
  sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000001121','receive','["${sent[0].barcode}"]','Trial','franchise',null,null,null,null,null,'trial-franchise');`)
  assert.equal(Number(sql(`select meters from franchise_stock;`)),2.5)
})

test('scan-sale handoff preserves branch and rejects duplicate, malformed or expired payloads', () => {
  const {readSaleHandoff,saveSaleHandoff,SALE_HANDOFF_KEY} = loadTypeScript('../../src/lib/scan-sale-handoff.ts')
  const values = new Map()
  const storage = {getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}
  saveSaleHandoff(storage,'br',['piece-1','piece-1','piece-2'])
  assert.deepEqual(readSaleHandoff(storage),{storeId:'br',barcodes:['piece-1','piece-2']})
  for (const invalid of [{storeId:'online',barcodes:['piece'],createdAt:Date.now()},{storeId:'fc',barcodes:['piece','piece'],createdAt:Date.now()},{storeId:'fc',barcodes:['piece'],createdAt:Date.now()-31*60*1000}]) {
    storage.setItem(SALE_HANDOFF_KEY,JSON.stringify(invalid))
    assert.equal(readSaleHandoff(storage),null)
  }
})

test('FBA multi-size receipt atomically creates stock and labels without increasing the shared pool', () => {
  const receipt = `select universal_stock_batch_receipt('00000000-0000-4000-8000-000000001130','outfit','fba','{"M":2,"L":1}','FBA opening receipt','Trial','admin');`
  const result = JSON.parse(sql(receipt))
  assert.equal(result.length,3)
  sql(receipt)
  assert.equal(value("count(*) from inventory_units where location_type='fba'"),3)
  assert.equal(Number(sql(`select data->>'quantity' from fba_inventory;`)),3)
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)),5)
  assert.throws(()=>sql(`select universal_stock_batch_receipt('00000000-0000-4000-8000-000000001131','outfit','fba','{"M":1,"L":0}','FBA bad receipt','Trial','admin');`),/positive receipt/)
  assert.equal(value("count(*) from inventory_units where location_type='fba'"),3)
  assert.equal(Number(sql(`select data->>'quantity' from fba_inventory;`)),3)
})

test('franchise barcode billing uses canonical price and decrements stock exactly once', () => {
  sql(`update fabrics set "sellingPrice"=500 where id='outfit';
    select register_inventory_labels('[{"barcode":"FR-BILL-UNIT","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');
    select universal_inventory_operation('00000000-0000-4000-8000-000000001140','send','["FR-BILL-UNIT"]','Trial','admin','franchise','trial-franchise','Replenishment');
    select universal_inventory_operation('00000000-0000-4000-8000-000000001141','receive','["FR-BILL-UNIT"]','Trial','franchise',null,null,null,null,null,'trial-franchise');`)
  const stockId = sql(`select id from franchise_stock;`)
  const sale = `select universal_franchise_bill('00000000-0000-4000-8000-000000001142','trial-franchise','{"name":"Customer"}','[{"stockItemId":"${stockId}","qty":1,"price":1,"barcodes":["FR-BILL-UNIT"]}]',500,'Cash','Trial');`
  const bill = JSON.parse(sql(sale))
  sql(sale)
  assert.equal(Number(bill.total_amount),500)
  assert.equal(value('count(*) from franchise_orders'),1)
  assert.equal(Number(sql(`select quantity from franchise_stock;`)),0)
  assert.equal(value('sold_count from franchise_stock'),1)
  assert.equal(value('count(*) from stock_requests'),1)
  assert.equal(sql(`select status from inventory_units where barcode='FR-BILL-UNIT';`),'sold')
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)),4)
  assert.throws(()=>sql(sale.replace('000000001142','000000001143')),/Insufficient/)
  assert.equal(value('count(*) from franchise_orders'),1)
})

test('retired franchise endpoints are no longer shipped', () => {
  for (const route of ['franchise-bill', 'franchises']) {
    assert.equal(existsSync(new URL(`../../src/app/api/inventory/${route}/route.ts`, import.meta.url)), false)
  }
})

test('batch receipt rejects a wrong destination and makes no stock change', () => {
  sql(`select register_inventory_labels('[{"barcode":"RECEIPT-DEST","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');
    select universal_inventory_operation('00000000-0000-4000-8000-000000001151','send','["RECEIPT-DEST"]','Trial','fc','br',null,'Replenishment');`)
  assert.throws(()=>sql(`select universal_inventory_operation('00000000-0000-4000-8000-000000001152','receive','["RECEIPT-DEST"]','Trial','fc','fc');`),/another location/)
  assert.equal(sql(`select status from inventory_units where barcode='RECEIPT-DEST';`),'in_transit')
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)),5)
})

test('piece size correction moves aggregate quantity and audits the same immutable barcode', () => {
  sql(`select register_inventory_labels('[{"barcode":"SIZE-CORRECTION","productId":"outfit","itemName":"Test outfit","size":"M","unitType":"outfit","locationType":"fc"}]','Trial');`)
  const operation=`select universal_inventory_operation('00000000-0000-4000-8000-000000001160','correct_size','["SIZE-CORRECTION"]','Trial','admin',null,null,'Correct counted size',null,'L');`
  sql(operation)
  sql(operation)
  assert.equal(Number(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`)),4)
  assert.equal(Number(sql(`select "stockBreakdown"->>'L' from fabrics where id='outfit';`)),1)
  assert.equal(sql(`select size from inventory_units where barcode='SIZE-CORRECTION';`),'L')
  assert.equal(value("count(*) from inventory_events where reference_id='00000000-0000-4000-8000-000000001160'"),1)
})

test('retired franchise handoffs are rejected and barcode rendering has one physical-label implementation', () => {
  const {readSaleHandoff,saveSaleHandoff,SALE_HANDOFF_KEY}=loadTypeScript('../../src/lib/scan-sale-handoff.ts')
  const values=new Map()
  const storage={getItem:key=>values.get(key)||null,setItem:(key,value)=>values.set(key,value),removeItem:key=>values.delete(key)}
  storage.setItem(SALE_HANDOFF_KEY,JSON.stringify({storeId:'franchise',franchiseId:'assigned',barcodes:['piece'],createdAt:Date.now()}))
  assert.equal(readSaleHandoff(storage),null)
  saveSaleHandoff(storage,'br',['piece'])
  assert.deepEqual(readSaleHandoff(storage),{storeId:'br',barcodes:['piece']})
  for(const file of ['Inventory.tsx','fc/FCFabrics.tsx'])assert.doesNotMatch(readFileSync(new URL(`../../src/components/${file}`,import.meta.url),'utf8'),/JsBarcode|jsbarcode|BarcodeDetector|Html5Qrcode/)
  assert.match(readFileSync(new URL('../../src/components/PhysicalLabelsModal.tsx',import.meta.url),'utf8'),/JsBarcode/)
})

test('Master Offline shared Readymade catalog includes both size-stock and quantity-stock items', async context => {
  apiEnvironment(context)
  const { NextRequest } = require('next/server')
  const route = loadTypeScript('../../src/app/api/fc/readymade/route.ts', name => {
    if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role: 'fc', name: 'Master cashier' }) }
    if (name === '@supabase/supabase-js') return { createClient: () => ({ from: table => {
      assert.equal(table, 'fabrics')
      const builder = {
        select: selection => { assert.equal(selection.includes(',quantity,'), false); return builder },
        neq: () => builder,
        order: () => builder,
        range: async () => ({ data: [
          { id: 'sized', name: 'Sized Readymade', type: 'outfit', stockBreakdown: { M: 2 } },
          { id: 'quantity', name: 'Quantity Readymade', type: 'jewellery', stockBreakdown: { quantity: 3 } },
          { id: 'empty', name: 'Empty Readymade', type: 'outfit', stockBreakdown: {} },
        ], error: null }),
      }
      return builder
    } }) }
    return (appModule(name) || require(name))
  })
  const response = await route.GET(new NextRequest('https://trial.invalid/api/fc/readymade'))
  assert.equal(response.status, 200)
  assert.deepEqual((await response.json()).items.map(item => item.id), ['sized', 'quantity'])
})

test('Master Offline order list cache omits large photos, preserves order fields and syncs on update', () => {
  sql(`insert into offline_orders(id,data) values('bill','{"orderNumber":"FC-R-000001","storeId":"fc","status":"Paid","totalBill":500,"items":[{"itemName":"Saree"}],"garments":[{"type":"Kurta"}],"trialImages":["large-trial-photo"],"qcImages":["large-qc-photo"],"paymentProofs":["large-proof"]}');`)
  const migration = readFileSync(new URL('../../supabase/migrations/20261012020000_offline_order_cached_list_data.sql', import.meta.url), 'utf8')
  sql(migration)
  assert.equal(sql(`select list_data->>'orderNumber' from offline_orders where id='bill';`), 'FC-R-000001')
  assert.equal(sql(`select list_data->>'totalBill' from offline_orders where id='bill';`), '500')
  assert.equal(sql(`select list_data->'items'->0->>'itemName' from offline_orders where id='bill';`), 'Saree')
  assert.equal(sql(`select (list_data ? 'trialImages') or (list_data ? 'qcImages') or (list_data ? 'paymentProofs') from offline_orders where id='bill';`), 'f')
  assert.equal(sql(`select data ? 'trialImages' and data ? 'qcImages' and data ? 'paymentProofs' from offline_orders where id='bill';`), 't')
  sql(`update offline_orders set data=data || '{"balanceDue":100}' where id='bill';`)
  assert.equal(sql(`select list_data->>'balanceDue' from offline_orders where id='bill';`), '100')
  const beforeReplay = sql(`select md5(data::text) from offline_orders where id='bill';`)
  sql(migration)
  assert.equal(sql(`select md5(data::text) from offline_orders where id='bill';`), beforeReplay)
})

test('Shopify product correction replaces demand without stock movements and survives repeat imports', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261006080000_tailor_shopify_product_correction.sql', import.meta.url), 'utf8')
  sql(migration)
  sql(migration)
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('correct','Correct outfit','outfit','{"L":0}');
    insert into production_orders(id,"orderNumber",platform,status) values('mapped','MAPPED','Shopify','Order Placed');
    select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":2},{"productId":"outfit","size":"M","quantity":1}]',false);`)
  sql(`select tailor_correct_order_task_product('order-demand:mapped:outfit:L','correct',2,'Test admin');`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='order-demand:mapped:outfit:L';`), 'cancelled')
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='order-demand:mapped:correct:L';`), 'awaiting_approval')
  assert.equal(value("quantity from tailor_order_reservations where order_id='mapped' and product_id='correct' and size='L'"), 2)
  assert.equal(value("quantity from tailor_order_reservations where order_id='mapped' and product_id='outfit' and size='M'"), 1)
  sql(`select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":2},{"productId":"outfit","size":"M","quantity":1}]',false);`)
  assert.equal(value("quantity from tailor_order_reservations where order_id='mapped' and product_id='outfit' and size='L'"), 0)
  assert.equal(value("quantity from tailor_order_reservations where order_id='mapped' and product_id='correct' and size='L'"), 2)
  assert.equal(JSON.parse(sql(`select tailor_approve_order_task('order-demand:mapped:correct:L',2,'Test admin');`)).approved, true)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  assert.equal(sql(`select "currentLength" from fabrics where id='fabric';`), '100')
  assert.equal(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`), '5')
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; select tailor_correct_order_task_product('order-demand:mapped:correct:L','outfit',2,'Forged');`), /permission denied/)
})

test('Shopify product correction closes unnecessary production and rejects stale or invalid changes atomically', () => {
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('correct','Correct outfit','outfit','{"L":3}');
    insert into production_orders(id,"orderNumber",platform,status) values('mapped','MAPPED','Shopify','Order Placed');
    select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":2}]',false);`)
  for (const [product, quantity, pattern] of [['fabric', 2, /valid inventory outfit/], ['correct', 1, /Shortage quantity changed/]]) {
    assert.throws(() => sql(`select tailor_correct_order_task_product('order-demand:mapped:outfit:L','${product}',${quantity},'Test admin');`), pattern)
  }
  assert.equal(sql(`select product_corrections::text from tailor_order_links where order_id='mapped';`), '{}')
  const result = JSON.parse(sql(`select tailor_correct_order_task_product('order-demand:mapped:outfit:L','correct',2,'Test admin');`))
  assert.equal(result.requiresProduction, false)
  assert.equal(value("quantity from tailor_stock_commitments where order_id='mapped' and product_id='correct'"), 2)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  assert.throws(() => sql(`select tailor_correct_order_task_product('order-demand:mapped:outfit:L','correct',2,'Test admin');`), /awaiting approval/)
})

test('correction into another source product preserves distinct mappings during approval and reimport', () => {
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('correct','Correct outfit','outfit','{"L":0}'),('other','Other outfit','outfit','{"L":0}');
    insert into production_orders(id,"orderNumber",platform,status) values('mapped','MAPPED','Shopify','Order Placed');
    select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":1},{"productId":"other","size":"L","quantity":2}]',false);
    select tailor_correct_order_task_product('order-demand:mapped:outfit:L','correct',1,'Test admin');
    select tailor_correct_order_task_product('order-demand:mapped:other:L','outfit',2,'Test admin');`)
  assert.equal(JSON.parse(sql(`select tailor_approve_order_task('order-demand:mapped:outfit:L',2,'Test admin');`)).approved, true)
  sql(`select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":1},{"productId":"other","size":"L","quantity":2}]',false);`)
  assert.equal(value("quantity from tailor_order_reservations where order_id='mapped' and product_id='outfit' and size='L'"), 2)
  assert.equal(value("quantity from tailor_order_reservations where order_id='mapped' and product_id='correct' and size='L'"), 1)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='order-demand:mapped:outfit:L';`), 'pending')
})

test('product corrections merge quantities and can be changed back without duplicate demand', () => {
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('correct','Correct outfit','outfit','{"L":0}');
    insert into production_orders(id,"orderNumber",platform,status) values('mapped','MAPPED','Shopify','Order Placed');
    select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":1},{"productId":"correct","size":"L","quantity":2}]',false);
    select tailor_correct_order_task_product('order-demand:mapped:outfit:L','correct',1,'Test admin');`)
  assert.equal(value("quantity from tailor_order_reservations where order_id='mapped' and product_id='correct' and size='L'"), 3)
  sql(`select tailor_correct_order_task_product('order-demand:mapped:correct:L','outfit',3,'Test admin');
    select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":1},{"productId":"correct","size":"L","quantity":2}]',false);`)
  assert.equal(value("quantity from tailor_order_reservations where order_id='mapped' and product_id='outfit' and size='L'"), 3)
  assert.equal(value("count(*) from tailor_floor_documents where collection_name='priority_tasks' and data->>'status'='awaiting_approval'"), 1)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; select tailor_sync_matched_order('mapped','[]','Forged');`), /permission denied/)
})

test('product correction rejects fulfilled orders and work already started', () => {
  sql(`insert into fabrics(id,name,type,"stockBreakdown") values('correct','Correct outfit','outfit','{"L":0}');
    insert into production_orders(id,"orderNumber",platform,status) values('mapped','MAPPED','Shopify','Order Placed');
    select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":2}]',false);
    update production_orders set "fulfillmentStatus"='FULFILLED' where id='mapped';`)
  assert.throws(() => sql(`select tailor_correct_order_task_product('order-demand:mapped:outfit:L','correct',2,'Test admin');`), /no longer awaiting production/)
  sql(`update production_orders set "fulfillmentStatus"=null where id='mapped';`)
  write('started', { productId: 'outfit', size: 'L', quantity: 1, linkedOrderId: 'mapped', createdBy: 'Cut workflow', platform: 'Shopify / Website', status: 'in_progress' }, false, 'priority_tasks')
  assert.throws(() => sql(`select tailor_correct_order_task_product('order-demand:mapped:outfit:L','correct',2,'Test admin');`), /already started/)
  assert.equal(sql(`select product_corrections::text from tailor_order_links where order_id='mapped';`), '{}')
  assert.equal(value('count(*) from tailor_stock_events'), 0)
})

test('Shopify product correction cannot change an approved request', () => {
  sql(`insert into production_orders(id,"orderNumber",platform,status) values('mapped','MAPPED','Shopify','Order Placed');
    select tailor_sync_order('mapped','[{"productId":"outfit","size":"L","quantity":2}]',false);
    select tailor_approve_order_task('order-demand:mapped:outfit:L',2,'Test admin');`)
  assert.throws(() => sql(`select tailor_correct_order_task_product('order-demand:mapped:outfit:L','outfit',2,'Test admin');`), /awaiting approval/)
})

test('queued manual tasks can be edited and deleted without moving stock; started work is protected', () => {
  const migration = readFileSync(new URL('../../supabase/migrations/20261006090000_tailor_task_management.sql', import.meta.url), 'utf8')
  sql(migration)
  sql(migration)
  write('manual', { product: 'Test outfit', productId: 'outfit', size: 'M', quantity: 1, status: 'pending', workType: 'Both', createdBy: 'Admin' }, false, 'priority_tasks')
  const edited = JSON.parse(sql(`select tailor_manage_task('manual','edit','{"quantity":3,"size":"L","assignee":"Sajid","priority":"1","productId":"outfit"}','Test admin');`))
  assert.equal(edited.quantity, 3)
  assert.equal(edited.size, 'L')
  assert.equal(edited.editedBy, 'Test admin')
  assert.throws(() => sql(`select tailor_manage_task('manual','edit','{"quantity":0}','Test admin');`), /positive whole/)
  assert.throws(() => sql(`select tailor_manage_task('manual','edit','{"status":"completed"}','Test admin');`), /cannot be edited/)
  sql(`select tailor_manage_task('manual','delete','{}','Test admin'); select tailor_manage_task('manual','delete','{}','Test admin');`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='manual';`), 'cancelled')
  assert.throws(() => write('manual', { status: 'in_progress' }, true, 'priority_tasks'), /cannot be restarted/)
  assert.throws(() => sql(`delete from tailor_floor_documents where document_id='manual';`), /audit cannot be removed/)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  write('started', { productId: 'outfit', size: 'M', quantity: 1, status: 'in_progress', createdBy: 'Admin' }, false, 'priority_tasks')
  for (const action of ['edit', 'delete']) assert.throws(() => sql(`select tailor_manage_task('started','${action}','{"quantity":2}','Test admin');`), /Only queued/)
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; select tailor_manage_task('manual','delete','{}','Forged');`), /permission denied/)
})

test('deleting an order-generated task keeps its reservation but repeat imports do not recreate it', () => {
  sql(`insert into production_orders(id,"orderNumber",platform,status) values('dismissed','DISMISSED','Shopify','Order Placed');
    select tailor_sync_order('dismissed','[{"productId":"outfit","size":"L","quantity":2}]',false);`)
  assert.throws(() => sql(`select tailor_manage_task('order-demand:dismissed:outfit:L','edit','{"quantity":9}','Test admin');`), /managed by their source/)
  sql(`select tailor_manage_task('order-demand:dismissed:outfit:L','edit','{"assignee":"Sajid","priority":"1"}','Test admin');`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='order-demand:dismissed:outfit:L';`), 'awaiting_approval')
  sql(`select tailor_manage_task('order-demand:dismissed:outfit:L','delete','{}','Test admin');
    select tailor_sync_order('dismissed','[{"productId":"outfit","size":"L","quantity":2}]',false);`)
  assert.equal(sql(`select data->>'status' from tailor_floor_documents where document_id='order-demand:dismissed:outfit:L';`), 'cancelled')
  assert.equal(value("quantity from tailor_order_reservations where order_id='dismissed'"), 2)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
})

test('manually numbered QC stock is held and later order import does not double-reserve it', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":0}' where id='outfit';`)
  write('held', production({ orderNumber: 'MANUAL', totalPieces: 1, sizes: { M: 1 } }))
  write('held', { qcStatus: 'approved' }, true)
  assert.equal(value('sum(quantity) from tailor_stock_commitments'), 1)
  assert.equal(value('sum(allocated_quantity) from tailor_stock_commitments'), 1)
  assert.equal(JSON.parse(sql(`select tailor_stock_availability();`)).outfit.M.available, 0)
  assert.throws(() => sql(`update fabrics set "stockBreakdown"='{"M":0}' where id='outfit';`), /committed to another order/)
  sql(`insert into production_orders(id,"orderNumber",platform,status) values('imported','MANUAL','Shopify','Order Placed');
    select tailor_sync_order('imported','[{"productId":"outfit","size":"M","quantity":1}]',false);`)
  assert.equal(value('sum(quantity) from tailor_stock_commitments'), 1)
  sql(`select tailor_sync_order('imported','[{"productId":"outfit","size":"M","quantity":1}]',true);`)
  assert.equal(value('count(*) from tailor_stock_commitments'), 0)
  assert.equal(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`), '0')
})

test('a second order cannot dispatch another orders only piece; cancellation releases it', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":1}' where id='outfit';
    insert into production_orders(id,"orderNumber",platform,status) values('first','FIRST','Shopify','Order Placed'),('second','SECOND','Shopify','Order Placed');
    select tailor_sync_order('first','[{"productId":"outfit","size":"M","quantity":1}]',false);
    select tailor_sync_order('second','[{"productId":"outfit","size":"M","quantity":1}]',false);`)
  assert.equal(value("allocated_quantity from tailor_stock_commitments where order_id='first'"), 1)
  assert.equal(value("allocated_quantity from tailor_stock_commitments where order_id='second'"), 0)
  assert.throws(() => sql(`select tailor_sync_order('second','[{"productId":"outfit","size":"M","quantity":1}]',true);`), /committed to another order/)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  sql(`update production_orders set status='Cancelled' where id='first'; select tailor_sync_order('first','[]',false);`)
  assert.equal(value("allocated_quantity from tailor_stock_commitments where order_id='second'"), 1)
  sql(`select tailor_sync_order('second','[{"productId":"outfit","size":"M","quantity":1}]',true);`)
  assert.equal(value('count(*) from tailor_stock_commitments'), 0)
})

test('manual unrelated sales cannot take a floor-held piece and repeated migration is safe', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":0}' where id='outfit';`)
  write('held', production({ orderNumber: 'HELD', totalPieces: 1, sizes: { M: 1 } }))
  write('held', { qcStatus: 'approved' }, true)
  assert.throws(() => sql(`select tailor_apply_stock('unrelated','outfit','M',-1,'manual_dispatch','other-order','Trial');`), /committed to another order/)
  const migration = readFileSync(new URL('../../supabase/migrations/20261006040000_tailor_stock_commitments.sql', import.meta.url), 'utf8')
  sql('alter table fabrics add column if not exists created_at timestamptz default now();')
  sql(migration)
  assert.equal(value('sum(allocated_quantity) from tailor_stock_commitments'), 1)
  assert.equal(sql(`select "stockBreakdown"->>'M' from fabrics where id='outfit';`), '1')
})

test('new order production demand respects manually held stock and resync does not duplicate shortages', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":0}' where id='outfit';`)
  write('held', production({ orderNumber: 'HELD', totalPieces: 1, sizes: { M: 1 } }))
  write('held', { qcStatus: 'approved' }, true)
  sql(`insert into production_orders(id,"orderNumber",platform,status) values('new','NEW','Shopify','Order Placed');
    select tailor_sync_order('new','[{"productId":"outfit","size":"M","quantity":1}]',false);
    select tailor_sync_order('new','[{"productId":"outfit","size":"M","quantity":1}]',false);`)
  assert.equal(value("sum((data->>'quantity')::integer) from tailor_floor_documents where collection_name='priority_tasks' and data->>'status'='awaiting_approval' and data->>'linkedOrderId'='new'"), 1)
  assert.equal(value("allocated_quantity from tailor_stock_commitments where order_id='new'"), 0)
})

test('partial dispatch holds the remainder and clears its stock-writer authorization', () => {
  sql(`update fabrics set "stockBreakdown"='{"M":2}' where id='outfit';
    insert into production_orders(id,"orderNumber",platform,status) values('partial','PARTIAL','Shopify','Order Placed');
    select tailor_sync_order('partial','[{"productId":"outfit","size":"M","quantity":2}]',false);
    do $$ begin
      perform tailor_dispatch_order('partial','first-piece','[{"productId":"outfit","size":"M","quantity":1}]','Trial');
      if nullif(current_setting('poshakh.stock_order',true),'') is not null then raise exception 'Stock writer authorization leaked'; end if;
    end $$;
    select tailor_sync_order('partial','[{"productId":"outfit","size":"M","quantity":2}]',false);`)
  assert.equal(value('sum(quantity) from tailor_stock_commitments'), 1)
  assert.equal(JSON.parse(sql(`select tailor_stock_availability();`)).outfit.M.available, 0)
  assert.throws(() => sql(`update fabrics set "stockBreakdown"='{"M":0}' where id='outfit';`), /committed to another order/)
})

test('Live elapsed time and ordering handle missing dates and both drag directions', () => {
  const { elapsedProductionTime, moveLiveTask, firstProductionStart } = loadTypeScript('../../src/lib/tailor-live.ts')
  assert.equal(elapsedProductionTime('2026-10-06T00:00:00Z', '2026-10-07T01:02:03Z'), '1d 01:02:03')
  assert.equal(elapsedProductionTime(undefined), 'Not recorded')
  assert.equal(elapsedProductionTime('invalid'), 'Not recorded')
  assert.equal(elapsedProductionTime('2026-10-07T00:00:00Z', '2026-10-06T00:00:00Z'), '00:00:00')
  assert.deepEqual(moveLiveTask(['a', 'b', 'c'], 'a', 'c'), ['b', 'c', 'a'])
  assert.deepEqual(moveLiveTask(['a', 'b', 'c'], 'c', 'a'), ['c', 'a', 'b'])
  assert.deepEqual(moveLiveTask(['a', 'b', 'c'], 'missing', 'a'), ['a', 'b', 'c'])
  assert.equal(firstProductionStart([{ startedAt: 'invalid' }, { startedAt: '2026-10-06T02:00:00Z' }, { startedAt: '2026-10-06T01:00:00Z' }]), '2026-10-06T01:00:00Z')
})

test('Live priorities persist without moving stock and production timing survives QC', () => {
  const timingMigration = readFileSync(new URL('../../supabase/migrations/20261006020000_tailor_live_handover_timing.sql', import.meta.url), 'utf8')
  sql(timingMigration)
  sql(`select tailor_write_document('config','live-priority','{"order":["second","first"]}'::jsonb,false,'Trial');`)
  assert.equal(sql(`select data->'order' from tailor_floor_documents where document_id='live-priority';`), '["second", "first"]')
  assert.equal(value('count(*) from tailor_stock_events'), 0)
  write('timed', { ...production(), liveStartedAt: '2026-10-06T01:00:00Z', liveSubmittedAt: '2026-10-06T02:00:00Z' })
  const approved = write('timed', { qcStatus: 'approved', floorDeliveredAt: '2026-10-06T03:00:00Z' }, true)
  assert.equal(approved.liveStartedAt, '2026-10-06T01:00:00Z')
  assert.equal(approved.liveSubmittedAt, '2026-10-06T02:00:00Z')
  assert.ok(Number.isFinite(Date.parse(approved.floorDeliveredAt)))
  assert.notEqual(approved.floorDeliveredAt, '2026-10-06T03:00:00Z')
  const replay = write('timed', { qcStatus: 'approved', floorDeliveredAt: '1900-01-01' }, true)
  assert.equal(replay.floorDeliveredAt, approved.floorDeliveredAt)
  sql(timingMigration)
  assert.equal(write('timed', { qcStatus: 'approved' }, true).floorDeliveredAt, approved.floorDeliveredAt)
})

test('public roles cannot execute inventory functions or read internal tables', () => {
  for (const role of ['anon', 'authenticated']) {
    assert.throws(() => sql(`set role ${role}; select tailor_write_document('ledger','bad','{}');`), /permission denied/)
    assert.throws(() => sql(`set role ${role}; select * from tailor_stock_events;`), /permission denied/)
  }
  assert.equal(value('count(*) from tailor_floor_documents'), 0)
})

test('historical QC approval preserves photos and never moves inventory', () => {
  sql(`insert into tailor_floor_documents values('ledger','historical','{"type":"production","workType":"Both","qcStatus":"pending","imageUrls":{"chest":"original"}}',now());`)
  const result = write('historical', { qcStatus: 'approved', inventoryVersion: 1 }, true)
  assert.equal(result.imageUrls.chest, 'original')
  assert.equal(result.inventoryVersion, undefined)
  assert.equal(value('count(*) from tailor_stock_events'), 0)
})

test('inventory logs cannot be edited to change quantities, deleted or unapproved', () => {
  write('batch', production())
  assert.throws(() => write('batch', { totalPieces: 100 }, true), /fields are locked/)
  assert.throws(() => sql(`delete from tailor_floor_documents where document_id='batch';`), /cannot be deleted/)
  write('batch', { qcStatus: 'approved' }, true)
  assert.throws(() => write('batch', { qcStatus: 'rejected' }, true), /cannot be rejected/)
  assert.equal(sql(`select data->>'qcStatus' from tailor_floor_documents where document_id='batch';`), 'approved')
})