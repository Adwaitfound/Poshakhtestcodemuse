import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { reset, sql, value } from './tailor-db.mjs'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || (appModule(name) || require(name)), module, module.exports)
  return module.exports
}
const json = data => `'${JSON.stringify(data).replaceAll("'", "''")}'::jsonb`
const groupId = '00000000-0000-4000-8000-000000000901'
const red = '00000000-0000-4000-8000-000000000902'
const blue = '00000000-0000-4000-8000-000000000903'
const green = '00000000-0000-4000-8000-000000000904'
const members = () => [{ id: red, colourName: 'Red', sellingPriceOverride: null }, { id: blue, colourName: 'Blue', sellingPriceOverride: 250 }]
function save({ list = members(), price = 200, version = null, name = 'Mahi Silk', role = 'admin', store = 'br', id = groupId } = {}) {
  return JSON.parse(sql(`select save_offline_stock_group('${id}','${store}',${json(name)}#>>'{}',${price},'Fine fabric','',${json(list)},${version === null ? 'null' : version},'Admin','${role}');`))
}
const item = id => JSON.parse(sql(`select data from fc_fabrics where id='${id}';`))
const sizeRemovalMigration = () => sql(readFileSync('supabase/migrations/20261124000000_size_stock_adjustments.sql', 'utf8'))
beforeEach(() => {
  reset()
  sql(`truncate offline_stock_group_history,offline_stock_groups;
    insert into fc_fabrics(id,store_id,data) values
    ('${red}','br','{"name":"Old red","itemType":"Fabric","stockMeters":1.5,"costPerMeter":80,"sellingPrice":200,"invoiceId":"saved-invoice"}'),
    ('${blue}','br','{"name":"Old blue","itemType":"Fabric","stockMeters":3.5,"costPerMeter":90,"sellingPrice":250}');
    select create_inventory_unit('RED-LABEL','fabric_roll','Old red','${red}',null,null,null,1.5,'metre','br',null,null,'Admin');
    insert into offline_orders(id,data) values('historical','{"fabricName":"Old red","totalBill":300,"advancePaid":300,"balanceDue":0}');`)
})

test('grouping keeps child IDs, costs, metres, invoices, barcode links and historical bills', () => {
  const events = value('count(*) from inventory_events')
  save()
  assert.equal(item(red).name, 'Mahi Silk - Red')
  assert.equal(item(red).stockMeters, 1.5)
  assert.equal(item(red).costPerMeter, 80)
  assert.equal(item(red).invoiceId, 'saved-invoice')
  assert.equal(item(blue).sellingPrice, 250)
  assert.equal(value('count(*) from fc_fabrics'), 2)
  assert.equal(sql(`select product_id from inventory_units where barcode='RED-LABEL';`), red)
  assert.equal(sql(`select item_name from inventory_units where barcode='RED-LABEL';`), 'Mahi Silk - Red')
  assert.equal(sql(`select data->>'fabricName' from offline_orders where id='historical';`), 'Old red')
  assert.equal(value('count(*) from inventory_events'), events)
  assert.equal(value('count(*) from offline_stock_group_history'), 1)
})

test('standalone size removal updates only the chosen size and store, retires its label and is retry safe', () => {
  sizeRemovalMigration()
  sizeRemovalMigration()
  for (const store of ['br', 'fc']) {
    sql(`delete from inventory_events; delete from inventory_units;
      update fc_fabrics set store_id='${store}',data=data || '{"itemType":"Shirt","stockMeters":0,"quantity":5,"stockBreakdown":{"M":2,"L":3},"sizeBreakdown":{"M":2,"L":3}}' where id='${red}';
      select create_inventory_unit('SIZE-M','outfit','Shirt','${red}',null,'M',null,1,'piece','${store}',null,null,'Admin');
      select create_inventory_unit('SIZE-L','outfit','Shirt','${red}',null,'L',null,1,'piece','${store}',null,null,'Admin');`)
    const before = item(red), other = item(blue)
    const operation = store === 'br' ? '00000000-0000-4000-8000-000000000980' : '00000000-0000-4000-8000-000000000981'
    const remove = `select remove_offline_variation_stock('${operation}','${red}','${store}','M',2,1,'Admin','admin');`
    assert.deepEqual(JSON.parse(sql(remove)), { quantity: 4, stockBreakdown: { M: 1, L: 3 }, sizeBreakdown: { M: 1, L: 3 } })
    sql(remove)
    assert.equal(item(red).quantity, 4)
    assert.equal(item(red).invoiceId, before.invoiceId)
    assert.equal(item(red).sellingPrice, before.sellingPrice)
    assert.deepEqual(item(blue), other)
    assert.equal(sql("select status from inventory_units where barcode='SIZE-M'"), 'lost')
    assert.equal(sql("select status from inventory_units where barcode='SIZE-L'"), 'available')
    assert.equal(value(`count(*) from inventory_operations where id='${operation}'`), 1)
    const fresh = remove.replace(operation, '00000000-0000-4000-8000-000000000982')
    assert.throws(() => sql(fresh), /Stock changed/)
    assert.throws(() => sql(fresh.replace("'M',2,1", "'M',1,2")), /more pieces/)
    assert.equal(item(red).stockBreakdown.L, 3)
  }
})

test('legacy numeric size removal uses the secondary breakdown and the transferred source-branch barcode', () => {
  sizeRemovalMigration()
  sql(`delete from inventory_events; delete from inventory_units;
    insert into fabrics(id,name,type,"stockBreakdown") values('online-shirt','Online shirt','outfit','{"38":9}');
    update fc_fabrics set store_id='fc',data=data || '{"sourceFabricId":"online-shirt","itemType":"Shirt","stockMeters":0,"quantity":5,"stockBreakdown":{"38":2,"40":3}}' where id='${red}';
    update fc_fabrics set data=data || '{"sourceFabricId":"online-shirt","itemType":"Shirt","stockMeters":0,"quantity":5,"stockBreakdown":{},"sizeBreakdown":{"38":2,"40":3}}' where id='${blue}';
    select create_inventory_unit('LEGACY-38','outfit','Shirt','${red}',null,'38',null,1,'piece','br',null,null,'Admin');`)
  const source = item(red)
  sql(`select remove_offline_variation_stock('00000000-0000-4000-8000-000000000983','${blue}','br','38',2,1,'Admin','admin');`)
  assert.deepEqual(item(blue).stockBreakdown, { '38': 1, '40': 3 })
  assert.deepEqual(item(blue).sizeBreakdown, { '38': 1, '40': 3 })
  assert.equal(item(blue).quantity, 4)
  assert.deepEqual(item(red), source)
  assert.equal(sql(`select "stockBreakdown"->>'38' from fabrics where id='online-shirt'`), '9')
  assert.equal(sql("select status from inventory_units where barcode='LEGACY-38'"), 'lost')
})

test('standalone size corrections reject protected labels, unauthorized roles and ambiguous aliases without changes', () => {
  sizeRemovalMigration()
  sql(`delete from inventory_events; delete from inventory_units;
    update fc_fabrics set data=data || '{"sourceFabricId":"source-shirt","itemType":"Shirt","stockMeters":0,"quantity":2,"stockBreakdown":{"M":2}}' where id='${red}';
    select create_inventory_unit('HELD-M','outfit','Shirt','${red}',null,'M',null,1,'piece','br',null,null,'Admin');
    update inventory_units set status='reserved' where barcode='HELD-M';`)
  const before = item(red)
  const remove = `select remove_offline_variation_stock('00000000-0000-4000-8000-000000000984','${red}','br','M',2,1,'Admin','admin');`
  assert.throws(() => sql(remove), /held, transit/)
  assert.throws(() => sql(remove.replace("'Admin','admin'", "'Counter','fc'")), /Administrator access/)
  assert.throws(() => sql(remove.replace("'M',2,1", "'M',2,0.5")), /whole-piece/)
  sql(`update inventory_units set status='available' where barcode='HELD-M';
    update fc_fabrics set data=data || '{"sourceFabricId":"source-shirt"}' where id='${blue}';`)
  assert.throws(() => sql(remove), /Ambiguous store stock identity/)
  assert.deepEqual(item(red), before)
  assert.equal(sql("select status from inventory_units where barcode='HELD-M'"), 'available')
  assert.equal(value("count(*) from inventory_operations where id='00000000-0000-4000-8000-000000000984'"), 0)
})
test('barcode fabric sales and cancellation affect only the chosen colour and retain its bill name', () => {
  save()
  const orderId = '00000000-0000-4000-8000-000000000910'
  const lines = [{ stockId: `fc_fab:${red}`, qty: 1, unitType: 'fabric_roll', barcodes: ['RED-LABEL'] }]
  const sale = `select master_offline_sell_readymades('${orderId}','br','Buyer','',${json(lines)},null,'Cash','Admin');`
  const bill = JSON.parse(sql(sale))
  assert.equal(bill.items[0].itemName, 'Mahi Silk - Red')
  assert.equal(bill.totalBill, 200)
  assert.equal(item(red).stockMeters, 0.5)
  assert.equal(item(blue).stockMeters, 3.5)
  sql(sale)
  assert.equal(item(red).stockMeters, 0.5)
  save({ version: 1, name: 'Renamed Mahi Silk' })
  assert.equal(JSON.parse(sql(`select data from offline_orders where id='${orderId}';`)).items[0].itemName, 'Mahi Silk - Red')
  sql(`select cancel_offline_order('00000000-0000-4000-8000-000000000911','${orderId}','${bill.createdAt}','Returned',true,true,'Admin','admin');`)
  assert.equal(item(red).stockMeters, 1.5)
  assert.equal(item(blue).stockMeters, 3.5)
})
test('colour metre corrections add/remove only the selected variant and remain retry safe', () => {
  save()
  const add = `select set_branch_fabric_metres('00000000-0000-4000-8000-000000000912','${red}','br',1.5,4,'Admin','admin');`
  sql(add); sql(add)
  assert.equal(item(red).stockMeters, 4)
  assert.equal(item(blue).stockMeters, 3.5)
  assert.equal(value(`sum(current_quantity) from inventory_units where product_id='${red}'`), 4)
  const remove = `select set_branch_fabric_metres('00000000-0000-4000-8000-000000000913','${red}','br',4,1,'Admin','admin');`
  sql(remove); sql(remove)
  assert.equal(item(red).stockMeters, 1)
  assert.equal(item(blue).stockMeters, 3.5)
  assert.equal(value(`sum(current_quantity) from inventory_units where product_id='${red}'`), 1)
  assert.equal(item(red).name, 'Mahi Silk - Red')
})
test('parent default updates inherited prices, preserves overrides and rejects stale versions', () => {
  save()
  save({ price: 220, version: 1, name: 'Mahi Silk Premium' })
  assert.equal(item(red).sellingPrice, 220)
  assert.equal(item(blue).sellingPrice, 250)
  assert.equal(item(red).name, 'Mahi Silk Premium - Red')
  assert.throws(() => save({ price: 100, version: 1 }), /changed; refresh/)
  assert.equal(item(red).sellingPrice, 220)
  sql(`update fc_fabrics set data=data || '{"sellingPrice":1,"name":"Bad rename","stockMeters":1}' where id='${red}';`)
  assert.equal(item(red).sellingPrice, 220)
  assert.equal(item(red).name, 'Mahi Silk Premium - Red')
  assert.equal(item(red).stockMeters, 1)
})
test('new colours start at zero stock, removing members restores standalone name without deleting stock', () => {
  save()
  save({ version: 1, list: [{ id: red, colourName: 'Red', sellingPriceOverride: null }, { id: green, colourName: 'Green', isNew: true }] })
  assert.equal(item(green).stockMeters, 0)
  assert.equal(item(green).sellingPrice, 200)
  assert.equal(item(blue).stockGroupId, undefined)
  assert.equal(item(blue).name, 'Old blue')
  assert.equal(item(blue).stockMeters, 3.5)
  assert.equal(item(blue).sellingPrice, 250)
  assert.equal(value('count(*) from inventory_units'), 1)
})
test('invalid colours, wrong stores, non-fabrics and insufficient permissions roll back atomically', () => {
  assert.throws(() => save({ list: [{ id: red, colourName: 'Red' }, { id: blue, colourName: ' red ' }] }), /unique/)
  assert.throws(() => save({ store: 'fc' }), /does not belong/)
  assert.throws(() => save({ role: 'fc' }), /Administrator/)
  assert.throws(() => save({ list: [{ id: red, colourName: 'Red', sellingPriceOverride: -2 }] }), /greater than zero/)
  sql(`update fc_fabrics set data=data || '{"itemType":"Saree"}' where id='${red}';`)
  assert.throws(() => save(), /fabric items only/)
  assert.equal(value('count(*) from offline_stock_groups'), 0)
  assert.equal(item(blue).name, 'Old blue')
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; select save_offline_stock_group('${groupId}','br','Test',100,'','',${json(members())},null,'Admin','admin');`), /permission denied/)
})
test('migration is repeatable and deferred colour checks support swapping colour names', () => {
  save()
  sql(readFileSync('supabase/migrations/20261028010000_offline_colour_inventory.sql', 'utf8'))
  sql(readFileSync('supabase/migrations/20261028010000_offline_colour_inventory.sql', 'utf8'))
  save({ version: 1, list: [{ id: red, colourName: 'Blue' }, { id: blue, colourName: 'Red' }] })
  assert.equal(item(red).name, 'Mahi Silk - Blue')
  assert.throws(() => sql(`update fc_fabrics set data=data || '{"colourName":"Blue"}' where id='${blue}';`), /unique name/)
  assert.equal(item(blue).colourName, 'Red')
  sql(readFileSync('supabase/migrations/20261028020000_offline_product_variations.sql', 'utf8'))
})
test('group summaries count full pieces per colour and keep filtering groups separate', () => {
  const { colourStockTotals, colourStockEntries } = load('src/lib/offline-colour-stock.ts')
  const colours = [{ id: red, stockGroupId: groupId, stockGroupName: 'Mahi Silk', stockMeters: 1.5, sellingPrice: 200 },
    { id: blue, stockGroupId: groupId, stockGroupName: 'Mahi Silk', stockMeters: 3.5, sellingPrice: 250 }]
  assert.deepEqual(colourStockTotals(colours), { colours: 2, metres: 5, pieces: 1, leftoverMetres: 2.5, price: null })
  assert.equal(colourStockEntries([...colours, { id: green, name: 'Standalone' }]).length, 2)
  const { offlineStockCsv } = load('src/lib/offline-stock-export.ts')
  const csv = offlineStockCsv(colours.map(row => ({ ...row, itemType: 'Fabric' })), true, true)
  assert.ok(csv.includes('Mahi Silk,Varies,2.5 metres,Fabric,1,2.5-metre pieces,5,2.5,2'))
})
test('colour group API enforces access, validates duplicates and uses authenticated actor/role', async () => {
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    const calls = []
    let user = { name: 'Admin', role: 'admin' }
    let failure = null
    const categories = ['Fabric', 'Suit Set', 'Trousers'].map((name, index) => ({ id: `category-${index}`, name }))
    const route = load('src/app/api/fc/stock-groups/route.ts', {
      '@/lib/offline-colour-stock': load('src/lib/offline-colour-stock.ts'),
      '@/lib/server-auth': { getSessionUser: () => user },
      '@supabase/supabase-js': { createClient: () => ({
        from: () => {
          const query = { select: () => query, order: () => query, then: resolve => Promise.resolve({ data: categories, error: null }).then(resolve) }
          return query
        },
        rpc: async (name, args) => { calls.push({ name, args }); return { data: { group: { id: groupId, version: 1 }, units: [] }, error: failure } },
      }) },
    })
    const body = { id: groupId, storeId: 'br', name: 'Mahi Silk', itemType: 'Fabric', sellingPrice: 200, version: null, members: members(), role: 'owner' }
    const request = data => ({ json: async () => data })
    user = null
    assert.equal((await route.POST(request(body))).status, 401)
    user = { role: 'fc', name: 'Counter' }
    assert.equal((await route.POST(request(body))).status, 403)
    user = { role: 'admin', name: 'Admin' }
    assert.equal((await route.POST(request({ ...body, members: [members()[0], members()[0]] }))).status, 400)
    assert.equal((await route.POST(request(body))).status, 200)
    assert.equal(calls[0].args.p_actor, 'Admin')
    assert.equal(calls[0].args.p_role, 'admin')
    assert.equal(calls[0].name, 'save_offline_product_group_purchase')
    assert.equal(calls[0].args.p_item_type, 'Fabric')
    assert.equal((await route.POST(request({ ...body, itemType: 'Suit Set' }))).status, 200)
    assert.equal(calls[1].args.p_item_type, 'Suit Set')
    assert.equal((await route.POST(request({ ...body, itemType: ' trousers ' }))).status, 200)
    assert.equal(calls[2].args.p_item_type, 'Trousers')
    assert.equal((await route.POST(request({ ...body, itemType: 'Not registered' }))).status, 400)
    for (const sizes of [['M', 'm'], [''], ['__proto__'], 'M, L', [4]]) {
      assert.equal((await route.POST(request({ ...body, members: [{ ...members()[0], sizes }] }))).status, 400)
    }
    for (const imageUrl of [null, 4, 'javascript:alert(1)', 'https://other.example/photo.png', 'data:image/svg+xml;base64,AAAA', 'x'.repeat(2000001)]) {
      assert.equal((await route.POST(request({ ...body, members: [{ ...members()[0], imageUrl }] }))).status, 400)
    }
    assert.equal((await route.POST(request({ ...body, members: [{ ...members()[0], imageUrl: 'data:image/webp;base64,AAAA' }] }))).status, 200)
    assert.equal(calls.at(-1).args.p_members[0].imageUrl, 'data:image/webp;base64,AAAA')
    failure = { code: 'PGRST202', message: 'missing' }
    const response = await route.POST(request(body))
    assert.equal(response.status, 503)
    assert.match((await response.json()).error, /No stock was changed/)
  } finally {
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey
  }
})

test('common-name matching suggests Malai Cotton without merging duplicates or guessing unnamed variations', () => {
  const { commonProductNames, matchesProductName, suggestedVariationName } = load('src/lib/offline-colour-stock.ts')
  const items = ['Black Malai Cotton', 'Dark Blue malai Cotton', 'Green Malai Cotton', 'Green Malai Cotton', 'Malai Cotton'].map((name, n) => ({ id: String(n), name, itemType: 'Fabric' }))
  assert.ok(commonProductNames(items, 'Fabric').some(name => name.toLowerCase() === 'malai cotton'))
  assert.equal(items.filter(item => matchesProductName(item.name, 'Malai Cotton')).length, 5)
  assert.equal(suggestedVariationName('Dark Blue malai Cotton', 'Malai Cotton'), 'Dark Blue')
  assert.equal(suggestedVariationName('Malai Cotton - Turquoise', 'Malai Cotton'), 'Turquoise')
  assert.equal(suggestedVariationName('Malai Cotton', 'Malai Cotton'), '')
  assert.equal(matchesProductName('Black Malai Cottonwood', 'Malai Cotton'), false)
  assert.equal(matchesProductName('Black Malai Cotton', ''), false)
  assert.equal(commonProductNames(items, 'Suit Set').length, 0)
  assert.equal(suggestedVariationName(items[2].name, 'Malai Cotton'), suggestedVariationName(items[3].name, 'Malai Cotton'))
})

test('smart stock suggestions match existing names, numbered siblings and same-category groups without changing inventory', () => {
  const { stockNameSuggestions } = load('src/lib/offline-colour-stock.ts')
  const items = [{ id: red, name: 'Malai Cotton 1', itemType: 'Fabric', sellingPrice: 200, stockMeters: 10, imageUrl: 'original' },
    { id: blue, name: 'Malai Cotton 2', itemType: 'Fabric', sellingPrice: 250 },
    { id: green, name: 'Malai Cotton Saree', itemType: 'Saree', sellingPrice: 2000 }]
  const before = structuredClone(items)
  let result = stockNameSuggestions('malAI cot', 'Fabric', items, [])
  assert.equal(result.items.length, 2)
  assert.ok(result.groupNames.includes('Malai Cotton'))
  result = stockNameSuggestions('Malai Cotton 3', 'Fabric', [items[0]], [])
  assert.equal(result.items[0].id, red)
  assert.deepEqual(result.groupNames, ['Malai Cotton'])
  const groups = [{ id: groupId, name: 'Malai Cotton', item_type: 'Fabric' }, { id: green, name: 'Malai Cotton', item_type: 'Saree' }]
  result = stockNameSuggestions('Malai Cotton Red', 'Fabric', items, groups)
  assert.deepEqual(result.groups.map(group => group.id), [groupId])
  assert.ok(!result.groupNames.includes('Malai Cotton'))
  assert.deepEqual(stockNameSuggestions('m', 'Fabric', items, groups), { groups: [], items: [], groupNames: [] })
  assert.equal(stockNameSuggestions('silk', 'Fabric', items, groups).items.length, 0)
  assert.deepEqual(items, before)
})

test('variation photos are created, replaced, removed and preserved atomically without stock or historical changes', () => {
  const photo = 'data:image/webp;base64,AAAA'
  sql(`update fc_fabrics set data=data || '{"imageUrl":"saved-original-photo"}' where id='${red}';`)
  const call = (list, version) => `select save_offline_product_group_photos('${groupId}','br','Malai Cotton',200,'','',${json(list)},${version === null ? 'null' : version},'Admin','admin','Fabric');`
  const list = [...members(), { id: green, colourName: 'Lotus', isNew: true, imageUrl: photo }]
  sql(call(list, null))
  assert.equal(item(green).imageUrl, photo)
  assert.equal(item(green).stockMeters, 0)
  assert.equal(item(red).imageUrl, 'saved-original-photo')
  assert.equal(item(red).stockMeters, 1.5)
  assert.equal(item(red).invoiceId, 'saved-invoice')
  assert.equal(sql(`select data->>'fabricName' from offline_orders where id='historical';`), 'Old red')
  const updated = [{ ...members()[0], imageUrl: photo }, members()[1], { id: green, colourName: 'Lotus', imageUrl: '' }]
  sql(call(updated, 1))
  assert.equal(item(red).imageUrl, photo)
  assert.equal(item(green).imageUrl, undefined)
  assert.throws(() => sql(call([{ ...members()[0], imageUrl: '' }, members()[1]], 1)), /refresh before saving/)
  assert.equal(item(red).imageUrl, photo)
  for (const invalid of [null, 4, 'https://other.example/photo', 'data:image/svg+xml;base64,AAAA']) {
    assert.throws(() => sql(call([{ ...members()[0], imageUrl: invalid }], 2)), /variation photo/)
    assert.equal(item(red).imageUrl, photo)
    assert.equal(value(`version from offline_stock_groups where id='${groupId}'`), 2)
  }
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; ${call(updated, 2)}`), /permission denied/)
  assert.throws(() => sql(call(updated, 2).replace("'Admin','admin'", "'Counter','fc'")), /Administrator access/)
  sql(readFileSync('supabase/migrations/20261028040000_offline_variation_photos.sql', 'utf8'))
  sql(call([{ ...members()[0], imageUrl: '' }, members()[1], { id: green, colourName: 'Lotus' }], 2))
  assert.equal(item(red).imageUrl, undefined)
  assert.equal(item(red).stockMeters, 1.5)
})

test('group purchase defaults are saved and audited without changing existing stock or receipts', () => {
  const invoice = '00000000-0000-4000-8000-000000000990'
  sql(`insert into vendors(id,name) values('group-vendor','Vendor') on conflict(id) do nothing;
    insert into purchase_invoices(id,vendor_id,invoice_no,code,invoice_date,amount_ex_gst,payment_type)
    values('${invoice}','group-vendor','991','INV 991',current_date,1000,'credit');`)
  const before = item(red), unitBefore = sql("select jsonb_build_array(current_quantity,purchase_invoice_id,unit_cost,cost_status) from inventory_units where barcode='RED-LABEL'")
  const call = (purchase, version = null, role = 'admin') => `select save_offline_product_group_purchase(
    '${groupId}','br','Mahi Silk',200,'','',${json(members())},${version === null ? 'null' : version},'Admin','${role}','Fabric',${purchase === null ? 'null' : json(purchase)},'[]'::jsonb);`
  const result = JSON.parse(sql(call({ invoiceId: invoice, unitCost: 123.45 }))).group
  assert.equal(result.purchase_invoice_id, invoice)
  assert.equal(result.purchase_unit_cost, 123.45)
  assert.equal(item(red).invoiceId, before.invoiceId)
  assert.equal(item(red).costPerMeter, before.costPerMeter)
  assert.equal(item(red).stockMeters, before.stockMeters)
  assert.equal(sql("select jsonb_build_array(current_quantity,purchase_invoice_id,unit_cost,cost_status) from inventory_units where barcode='RED-LABEL'"), unitBefore)
  assert.equal(sql(`select snapshot->'group'->>'purchase_invoice_id' from offline_stock_group_history where group_id='${groupId}'`), invoice)
  sql(call(null, 1))
  assert.equal(sql(`select purchase_unit_cost from offline_stock_groups where id='${groupId}'`), '123.45')
  assert.throws(() => sql(call({ invoiceId: invoice, unitCost: -1 }, 2)), /valid purchase cost/)
  assert.throws(() => sql(call({ invoiceId: null, unitCost: 1 }, 2)), /Choose an invoice/)
  assert.throws(() => sql(call({ invoiceId: invoice, unitCost: 1 }, 1)), /refresh before saving/)
  assert.throws(() => sql(call({ invoiceId: invoice, unitCost: 1 }, 2, 'fc')), /Administrator access/)
  assert.equal(value(`version from offline_stock_groups where id='${groupId}'`), 2)
  sql(`update purchase_invoices set status='closed' where id='${invoice}';`)
  sql(call({ invoiceId: invoice, unitCost: 123.45 }, 2))
  sql(call({ invoiceId: null, unitCost: null }, 3))
  assert.throws(() => sql(call({ invoiceId: invoice, unitCost: 123.45 }, 4)), /live supplier invoice/)
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; ${call({ invoiceId: invoice, unitCost: 1 }, 4)}`), /permission denied/)
})

test('new variation opening stock is saved atomically with invoice, cost and labels', () => {
  const invoice = '00000000-0000-4000-8000-000000000990'
  sql(`insert into vendors(id,name) values('group-vendor','Vendor') on conflict(id) do nothing;
    insert into purchase_invoices(id,vendor_id,invoice_no,code,invoice_date,amount_ex_gst,payment_type)
    values('${invoice}','group-vendor','991','INV 991',current_date,1000,'credit');`)
  const list = [{ id: green, colourName: 'Green', isNew: true }]
  const opening = [{ id: green, quantity: 7.5 }]
  const call = (entries, listValue = list) => `select save_offline_product_group_purchase(
    '${groupId}','br','New Fabric',200,'','',${json(listValue)},null,'Admin','admin','Fabric',
    ${json({ invoiceId: invoice, unitCost: 125 })},${json(entries)});`
  assert.throws(() => sql(call([{ id: green, quantity: -1 }])), /valid opening metres/)
  assert.equal(value(`count(*) from offline_stock_groups where id='${groupId}'`), 0)
  assert.equal(value(`count(*) from fc_fabrics where id='${green}'`), 0)
  const result = JSON.parse(sql(call(opening)))
  assert.equal(item(green).stockMeters, 7.5)
  assert.equal(item(green).invoiceId, invoice)
  assert.equal(item(green).costPerMeter, 125)
  assert.equal(result.units.length, 1)
  assert.equal(sql(`select purchase_invoice_id from inventory_units where product_id='${green}'`), invoice)
  assert.equal(value(`unit_cost from inventory_units where product_id='${green}'`), 125)
  assert.equal(value(`count(*) from inventory_units where product_id='${green}'`), 1)
  assert.throws(() => sql(call(opening)), /changed; refresh/)
  assert.equal(item(green).stockMeters, 7.5)
})

test('sized opening quantities create separate labels and reject stock on existing variations', () => {
  const list = [{ id: green, colourName: 'Blue', isNew: true, sizes: ['M', 'L'] }]
  const call = entries => `select save_offline_product_group_purchase(
    '${groupId}','br','Kurta',200,'','',${json(list)},null,'Admin','admin','Kurta Set',${json({ invoiceId: null, unitCost: null })},${json(entries)});`
  assert.throws(() => sql(call([{ id: green, variants: { M: 2, XL: 1 } }])), /variation sizes/)
  assert.equal(value(`count(*) from offline_stock_groups where id='${groupId}'`), 0)
  const result = JSON.parse(sql(call([{ id: green, variants: { M: 2, L: 1 } }])))
  assert.equal(item(green).quantity, 3)
  assert.deepEqual(item(green).stockBreakdown, { M: 2, L: 1 })
  assert.equal(result.units.length, 3)
  assert.equal(value(`count(*) from inventory_units where product_id='${green}'`), 3)
})

test('opening stock rejects existing members and rolls back earlier receipts in the same group', () => {
  const list = [{ id: green, colourName: 'New', isNew: true }, { id: red, colourName: 'Old' }]
  const opening = [{ id: green, quantity: 3 }, { id: red, quantity: 4 }]
  assert.throws(() => sql(`select save_offline_product_group_purchase(
    '${groupId}','br','Mixed Fabric',200,'','',${json(list)},null,'Admin','admin','Fabric',
    ${json({ invoiceId: null, unitCost: null })},${json(opening)});`), /only be recorded for a new variation/)
  assert.equal(value(`count(*) from offline_stock_groups where id='${groupId}'`), 0)
  assert.equal(value(`count(*) from fc_fabrics where id='${green}'`), 0)
  assert.equal(value(`count(*) from inventory_units where product_id='${green}'`), 0)
  assert.equal(item(red).stockMeters, 1.5)
})

test('suit set variations preserve size stock, use piece prices and sell only the chosen variation', () => {
  sql(`update fc_fabrics set data=data || '{"itemType":"Suit Set","quantity":5,"stockMeters":0,"stockBreakdown":{"M":2,"L":3},"sizeBreakdown":{"M":2,"L":3},"sellingPrice":2000}' where id='${red}';
    update fc_fabrics set data=data || '{"itemType":"Suit Set","quantity":3,"stockMeters":0,"stockBreakdown":{"M":3},"sizeBreakdown":{"M":3},"sellingPrice":2500}' where id='${blue}';
    delete from inventory_events; delete from inventory_units;
    select create_inventory_unit('SUIT-RED','outfit','Old red','${red}',null,'M',null,1,'piece','br',null,null,'Admin');`)
  const list = [{ id: red, colourName: 'Pink - Lotus', sellingPriceOverride: null }, { id: blue, colourName: 'Green - Design 02', sellingPriceOverride: 2500 },
    { id: green, colourName: 'Blue - Design 03', isNew: true, sizes: ['M', 'L', 'XL'] }]
  const call = (version, price = 2000, category = 'Suit Set') => `select save_offline_product_group('${groupId}','br','Maheshwari Suit Set',${price},'','',${json(list)},${version === null ? 'null' : version},'Admin','admin','${category}');`
  sql(call(null))
  assert.equal(item(red).name, 'Maheshwari Suit Set - Pink - Lotus')
  assert.deepEqual(item(red).stockBreakdown, { M: 2, L: 3 })
  assert.equal(item(red).invoiceId, 'saved-invoice')
  assert.equal(item(green).quantity, 0)
  assert.equal(item(green).stockMeters, undefined)
  assert.deepEqual(item(green).stockBreakdown, { M: 0, L: 0, XL: 0 })
  list[2].isNew = false
  sql(call(1, 2200))
  assert.equal(item(red).sellingPrice, 2200)
  assert.equal(item(blue).sellingPrice, 2500)
  assert.throws(() => sql(call(2, 2200, 'Fabric')), /category cannot be changed/)
  const { colourStockTotals } = load('src/lib/offline-colour-stock.ts')
  const { offlineStockCsv } = load('src/lib/offline-stock-export.ts')
  const children = [red, blue, green].map(id => ({ id, ...item(id) }))
  assert.equal(colourStockTotals(children).pieces, 8)
  assert.equal(colourStockTotals(children).metres, 0)
  const csv = offlineStockCsv(children, true, true)
  assert.ok(csv.includes('Maheshwari Suit Set,Varies,piece,Suit Set,8,pieces,,,3'))
  const bill = JSON.parse(sql(`select master_offline_sell_readymades('00000000-0000-4000-8000-000000000920','br','Buyer','',${json([{ stockId: `fc_fab:${red}`, size: 'M', qty: 1, barcodes: ['SUIT-RED'] }])},null,'Cash','Admin');`))
  assert.equal(bill.totalBill, 2200)
  assert.equal(bill.items[0].itemName, 'Maheshwari Suit Set - Pink - Lotus')
  assert.equal(item(red).stockBreakdown.M, 1)
  assert.equal(item(red).quantity, 4)
  assert.equal(item(blue).quantity, 3)
})

test('general variation migration is repeatable and prevents category/store mixing without altering stock', () => {
  sql(readFileSync('supabase/migrations/20261028020000_offline_product_variations.sql', 'utf8'))
  sql(readFileSync('supabase/migrations/20261028020000_offline_product_variations.sql', 'utf8'))
  const request = `select save_offline_product_group('${groupId}','br','Maheshwari',2000,'','',${json(members())},null,'Admin','admin','Suit Set');`
  assert.throws(() => sql(request), /matching the group category/)
  assert.equal(value('count(*) from offline_stock_groups'), 0)
  assert.equal(item(red).stockMeters, 1.5)
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; ${request}`), /permission denied/)
})

test('new piece variation sizes reject duplicates and invalid lists transactionally', () => {
  for (const sizes of [['M', 'm'], [''], ['__proto__'], 'M, L', [4]]) {
    const list = [{ id: green, colourName: 'Lotus', isNew: true, sizes }]
    assert.throws(() => sql(`select save_offline_product_group('${groupId}','br','Maheshwari',2000,'','',${json(list)},null,'Admin','admin','Suit Set');`), /sizes/i)
    assert.equal(value('count(*) from offline_stock_groups'), 0)
    assert.equal(value(`count(*) from fc_fabrics where id='${green}'`), 0)
  }
})

test('product summary price lists retain aligned columns for standalone and grouped items', () => {
  const { offlineStockCsv } = load('src/lib/offline-stock-export.ts')
  const items = [{ id: red, name: 'Maheshwari - Lotus', itemType: 'Suit Set', stockGroupId: groupId, stockGroupName: 'Maheshwari', sellingPrice: 2000, quantity: 3 },
    { id: blue, name: 'Standalone', itemType: 'Suit Set', sellingPrice: 1000, quantity: 1 }]
  const rows = offlineStockCsv(items, false, true).replace(/^\uFEFF/, '').split('\r\n').map(row => row.split(','))
  assert.equal(rows[0].at(-1), 'Variation Count')
  assert.deepEqual(rows.map(row => row.length), [5, 5, 5])
  assert.deepEqual(rows[1], ['Maheshwari', '2000', 'piece', 'Suit Set', '1'])
  assert.deepEqual(rows[2], ['Standalone', '1000', 'piece', 'Suit Set', ''])
})

function seedGroupedSuits() {
  sql(`update fc_fabrics set data=data || '{"itemType":"Suit Set","quantity":5,"stockMeters":0,"stockBreakdown":{"M":2,"L":3},"sizeBreakdown":{"M":2,"L":3}}' where id='${red}';
    update fc_fabrics set data=data || '{"itemType":"Suit Set","quantity":3,"stockMeters":0,"stockBreakdown":{"M":3},"sizeBreakdown":{"M":3}}' where id='${blue}';
    delete from inventory_events; delete from inventory_units;
    select create_inventory_unit('RED-M','outfit','Old red','${red}',null,'M',null,1,'piece','br',null,null,'Admin');
    select create_inventory_unit('RED-L','outfit','Old red','${red}',null,'L',null,1,'piece','br',null,null,'Admin');
    select save_offline_product_group('${groupId}','br','Maheshwari',2000,'','',${json(members())},null,'Admin','admin','Suit Set');`)
}
test('grouped piece removal updates only the selected size, label and variation and is retry safe', () => {
  seedGroupedSuits()
  const remove = `select remove_offline_variation_stock('00000000-0000-4000-8000-000000000930','${red}','br','M',2,1,'Admin','admin');`
  const result = JSON.parse(sql(remove))
  assert.deepEqual(result, { quantity: 4, stockBreakdown: { M: 1, L: 3 }, sizeBreakdown: { M: 1, L: 3 } })
  sql(remove)
  assert.equal(item(red).quantity, 4)
  assert.equal(item(red).stockBreakdown.M, 1)
  assert.equal(item(red).stockBreakdown.L, 3)
  assert.equal(item(blue).quantity, 3)
  assert.equal(item(red).invoiceId, 'saved-invoice')
  assert.equal(item(red).name, 'Maheshwari - Red')
  assert.equal(sql(`select status from inventory_units where barcode='RED-M'`), 'lost')
  assert.equal(sql(`select status from inventory_units where barcode='RED-L'`), 'available')
  assert.equal(value(`count(*) from inventory_operations where id='00000000-0000-4000-8000-000000000930'`), 1)
  assert.throws(() => sql(remove.replace("'M',2,1", "'L',3,1")), /different request/)
  const fresh = remove.replace(/000000000930/g, '000000000931')
  assert.throws(() => sql(fresh), /Stock changed/)
  assert.throws(() => sql(fresh.replace("'M',2,1", "'M',1,2")), /more pieces/)
  assert.throws(() => sql(fresh.replace("'br','M'", "'fc','M'")), /not found in this store/)
  assert.equal(item(red).quantity, 4)
})
test('grouped piece removal rejects held labels and unauthorized or fractional changes without stock mutation', () => {
  seedGroupedSuits()
  const remove = `select remove_offline_variation_stock('00000000-0000-4000-8000-000000000932','${red}','br','M',2,1,'Admin','admin');`
  for (const role of ['anon', 'authenticated']) assert.throws(() => sql(`set role ${role}; ${remove}`), /permission denied/)
  assert.throws(() => sql(remove.replace("'Admin','admin'", "'Counter','fc'")), /Administrator access/)
  assert.throws(() => sql(remove.replace("'M',2,1", "'M',2,0.5")), /whole-piece/)
  assert.throws(() => sql(remove.replace("'M',2,1", "'XL',0,1")), /recorded variation size/)
  sql(`update inventory_units set status='reserved' where barcode='RED-M';`)
  assert.throws(() => sql(remove), /held, transit/)
  assert.equal(item(red).quantity, 5)
  assert.deepEqual(item(red).stockBreakdown, { M: 2, L: 3 })
})
test('one-size grouped piece removal works for pre-existing unlabelled quantity stock', () => {
  seedGroupedSuits()
  sql(`delete from inventory_events; delete from inventory_units;
    update fc_fabrics set data=(data-'stockBreakdown'-'sizeBreakdown') || '{"quantity":5}' where id='${red}';`)
  sql(`select remove_offline_variation_stock('00000000-0000-4000-8000-000000000933','${red}','br','quantity',5,2,'Admin','admin');`)
  assert.equal(item(red).quantity, 3)
  assert.deepEqual(item(red).stockBreakdown, { quantity: 3 })
})

test('combined rollout SQL can be repeated over existing suit groups without reverting categories or stock', () => {
  seedGroupedSuits()
  const statements = ['20261028010000_offline_colour_inventory.sql', '20261028020000_offline_product_variations.sql', '20261028030000_offline_group_id_compatibility.sql', '20261028040000_offline_variation_photos.sql']
    .map(file => readFileSync(`supabase/migrations/${file}`, 'utf8').replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')).join('\n')
  const combined = `begin;\n${statements}\ncommit;`
  sql(combined)
  sql(combined)
  assert.equal(sql(`select item_type from offline_stock_groups where id='${groupId}';`), 'Suit Set')
  assert.equal(item(red).quantity, 5)
  assert.deepEqual(item(red).stockBreakdown, { M: 2, L: 3 })
  sql(`update fc_fabrics set data=data || '{"name":"Wrong","sellingPrice":1}' where id='${red}';`)
  assert.equal(item(red).name, 'Maheshwari - Red')
  assert.equal(item(red).sellingPrice, 2000)
  sql(`select remove_offline_variation_stock('00000000-0000-4000-8000-000000000934','${red}','br','M',2,1,'Admin','admin');`)
  assert.equal(item(red).stockBreakdown.M, 1)
})

test('group saves support text stock IDs as well as UUID stock IDs without changing existing IDs', () => {
  const repair = readFileSync('supabase/migrations/20261028030000_offline_group_id_compatibility.sql', 'utf8')
  sql(readFileSync('supabase/migrations/20261028010000_offline_colour_inventory.sql', 'utf8'))
  sql(readFileSync('supabase/migrations/20261028020000_offline_product_variations.sql', 'utf8'))
  sql(`alter table fc_fabrics alter column id type text using id::text;`)
  try {
    assert.throws(() => save(), /UNION types text and uuid/)
    assert.equal(value('count(*) from offline_stock_groups'), 0)
    sql(repair)
    sql(repair)
    save()
    assert.equal(item(red).name, 'Mahi Silk - Red')
    assert.equal(item(red).stockMeters, 1.5)
    assert.equal(item(red).invoiceId, 'saved-invoice')
    const list = [...members(), { id: green, colourName: 'Green', isNew: true }]
    sql(`select save_offline_product_group('${groupId}','br','Mahi Silk',220,'','',${json(list)},1,'Admin','admin','Fabric');`)
    assert.equal(item(green).stockMeters, 0)
    assert.equal(item(red).sellingPrice, 220)
    assert.equal(sql(`select product_id from inventory_units where barcode='RED-LABEL'`), red)
    assert.equal(sql(`select item_name from inventory_units where barcode='RED-LABEL'`), 'Mahi Silk - Red')
    list[2].isNew = false
    sql(`select save_offline_product_group('${groupId}','br','Mahi Silk',220,'','',${json([list[0], list[2]])},2,'Admin','admin','Fabric');`)
    assert.equal(item(blue).name, 'Old blue')
    assert.equal(item(blue).stockMeters, 3.5)
    assert.equal(sql(`select data->>'fabricName' from offline_orders where id='historical'`), 'Old red')
  } finally {
    sql(`alter table fc_fabrics alter column id type uuid using id::uuid;`)
  }
  sql(repair)
  sql(`select save_offline_product_group('${groupId}','br','Mahi Silk',230,'','',${json([{ id: red, colourName: 'Red' }])},3,'Admin','admin','Fabric');`)
  assert.equal(item(red).sellingPrice, 230)
})

test('variation removal API checks access, whole quantities and authenticated actor', async () => {
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    let user = { name: 'Admin', role: 'admin' }
    const calls = []
    let failure = null
    const route = load('src/app/api/inventory/operations/route.ts', {
      '@/lib/server-auth': { getSessionUser: () => user },
      '@supabase/supabase-js': { createClient: () => ({ rpc: async (name, args) => { calls.push({ name, args }); return { data: { quantity: 4 }, error: failure } } }) },
    })
    const body = { action: 'remove_variation_stock', operationId: groupId, productId: red, locationType: 'br', size: 'M', quantity: 1, expectedQuantity: 2, role: 'owner' }
    const request = data => ({ json: async () => data })
    user = null
    assert.equal((await route.POST(request(body))).status, 401)
    user = { name: 'Counter', role: 'fc' }
    assert.equal((await route.POST(request(body))).status, 403)
    user = { name: 'Admin', role: 'admin' }
    for (const change of [{ quantity: 0.5 }, { quantity: 0 }, { expectedQuantity: -1 }, { size: '' }, { locationType: 'online' }]) {
      assert.equal((await route.POST(request({ ...body, ...change }))).status, 400)
    }
    assert.equal(calls.length, 0)
    assert.equal((await route.POST(request(body))).status, 200)
    assert.equal(calls[0].name, 'remove_offline_variation_stock')
    assert.equal(calls[0].args.p_actor, 'Admin')
    assert.equal(calls[0].args.p_role, 'admin')
    assert.equal(calls[0].args.p_size, 'M')
    failure = { code: 'PGRST202' }
    assert.equal((await route.POST(request(body))).status, 503)
  } finally {
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey
  }
})
