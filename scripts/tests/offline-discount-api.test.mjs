import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || (appModule(name) || require(name)), module, module.exports)
  return module.exports
}
const discounts = load('src/lib/offline-discounts.ts')
const colourStock = load('src/lib/offline-colour-stock.ts')
const garmentMeasurements = load('src/lib/garment-measurements.ts')
const { offlineStockCsv } = load('src/lib/offline-stock-export.ts')
test('realtime catalogue refreshes only for stock events and preserves stock invalidation across event bursts', async () => {
  const source = readFileSync('src/components/OfflineStore.tsx', 'utf8')
  const tree = ts.createSourceFile('store.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let effect
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect'
      && node.arguments[0]?.getText(tree).includes("supabase.channel('offline-store-realtime')")) effect = node.arguments[0].getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.ok(effect)
  const handlers = {}, timers = new Map(), calls = []
  let timer = 0, customRefresh, removed = false
  const channel = { on(_, config, callback) { handlers[config.table] = callback; return channel }, subscribe() { return channel } }
  const run = new Function('supabase', 'loadAll', 'refreshTimer', 'setTimeout', 'clearTimeout', 'localStorage', 'window', 'refreshCurrentStore',
    ts.transpileModule(`return ${effect}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText)(
    { channel: () => channel, removeChannel: () => { removed = true } },
    async (...args) => { calls.push(args) }, { current: null },
    callback => { timers.set(++timer, callback); return timer }, id => timers.delete(id),
    { getItem: () => 'br' }, { addEventListener(_, callback) { customRefresh = callback }, removeEventListener() {} },
    { current: refreshCatalog => calls.push([true, 'br', false, refreshCatalog]) },
  )
  const cleanup = run()
  calls.length = 0
  const flush = () => { const callbacks = [...timers.values()]; timers.clear(); callbacks.forEach(callback => callback()) }
  for (const table of ['offline_orders', 'offline_customers', 'offline_prices', 'fc_expenses']) handlers[table]()
  assert.equal(timers.size, 1)
  flush()
  assert.deepEqual(calls.pop(), [true, 'br', false, false])
  for (const table of ['fc_fabrics', 'fabrics', 'inventory_units']) {
    handlers[table]()
    handlers.offline_customers()
    flush()
    assert.deepEqual(calls.pop(), [true, 'br', false, true])
  }
  customRefresh()
  flush()
  assert.deepEqual(calls.pop(), [true, 'br', false, true])
  cleanup()
  assert.equal(removed, true)
  assert.match(source, /if \(!catalogRefreshPending\.current\) return true\s+let catalogResponse/)
})

test('a later non-stock refresh cannot discard an in-flight stock catalogue update', async () => {
  const tree = ts.createSourceFile('store.tsx', readFileSync('src/components/OfflineStore.tsx', 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callback
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'loadAll') callback = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.ok(callback)
  const pending = { current: false }, requests = [], outfits = [], errors = []
  const query = {
    select: () => query, eq: () => query, order: () => query, range: () => query,
    maybeSingle: async () => ({ data: null, error: null }),
    then(resolve, reject) { return Promise.resolve({ data: [], error: null }).then(resolve, reject) },
  }
  const noop = () => {}
  const context = {
    offlineStoreId: 'fc', catalogRefreshPending: pending, loadSeq: { current: 0 },
    activeLoads: { current: 0 }, setLoadError: noop,
    setLoading: noop, allOrdersRaw: { current: [] }, allExpensesRaw: { current: [] },
    access: { canSeeMoney: false }, branchPhotoLinks: { current: new Map() },
    supabase: { from: () => query }, setTimeout: () => 0,
    setOrders: noop, setCustomers: noop, setPrices: noop, setFcFabricsError: noop,
    setFcFabrics: noop, stockFor: (_, rows) => rows, setStoreLoading: noop, setExpenses: noop,
    setOnlineOutfits: rows => outfits.push(rows), setOnlineFabrics: noop, setReadymadeError: noop,
    initialLoadDone: { current: false }, console: { error: (...args) => errors.push(args) },
    fetch: () => new Promise(resolve => requests.push(resolve)),
  }
  const compiled = ts.transpileModule(`return ${callback}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  const refresh = new Function(...Object.keys(context), compiled)(...Object.values(context))
  const settle = () => new Promise(resolve => setImmediate(resolve))
  const stock = refresh(true, 'fc', false, true)
  await settle()
  assert.equal(requests.length, 1)
  const customer = refresh(true, 'fc', false, false)
  await settle()
  assert.equal(requests.length, 2)
  requests[0]({ ok: true, json: async () => ({ items: ['stale'] }) })
  await stock
  assert.equal(pending.current, true)
  requests[1]({ ok: true, json: async () => ({ items: ['fresh'] }) })
  await customer
  assert.deepEqual(outfits, [['fresh']])
  assert.equal(pending.current, false)
  await refresh(true, 'fc', false, false)
  assert.equal(requests.length, 2)
  const manual = refresh()
  await settle()
  assert.equal(requests.length, 3)
  requests[2]({ ok: true, json: async () => ({ items: ['manual'] }) })
  await manual
  assert.deepEqual(outfits, [['fresh'], ['manual']])
  assert.deepEqual(errors, [])
})

test('stock grid thumbnails load lazily and branch image reads exclude unrelated product data', () => {
  const source = readFileSync('src/components/fc/FCFabrics.tsx', 'utf8')
  const tree = ts.createSourceFile('stock.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let thumbnails = 0
  const visit = node => {
    if (ts.isJsxSelfClosingElement(node) && node.tagName.getText(tree) === 'CatalogueImage') {
      const attributes = node.attributes.properties
      const className = attributes.find(attribute => attribute.name?.text === 'className')?.initializer?.getText(tree) || ''
      if (/absolute inset-0|h-16 w-16|h-24 w-full/.test(className)) {
        assert.ok(attributes.some(attribute => attribute.name?.text === 'loading' && attribute.initializer?.getText(tree) === '"lazy"'))
        thumbnails++
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.equal(thumbnails, 6)
  assert.match(readFileSync('src/app/api/fc/readymade/route.ts', 'utf8'), /select\('type:data->>itemType,imageUrl:data->>imageUrl'\)/)
})

test('group photo URLs change with the saved group version without transferring inline image data', async () => {
  const tree = ts.createSourceFile('store.tsx', readFileSync('src/components/OfflineStore.tsx', 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callback
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'safeFCFabrics') callback = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.ok(callback)
  const compiled = ts.transpileModule(`return ${callback}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  let version = '1', projection
  const query = {
    select(fields) { projection = fields; return this },
    eq() { return this },
    order: async () => ({ data: [{ id: 'existing-id', stockGroupVersion: version }], error: null }),
  }
  const links = { current: new Map() }
  const read = new Function('supabase', 'selectedStoreId', 'setTimeout', 'access', 'branchPhotoLinks', compiled)({ from: () => query }, 'br', () => 0, { canSeeMoney: true }, links)
  const first = await read()
  version = '2'
  const second = await read()
  assert.match(projection, /stockGroupVersion:data->>stockGroupVersion/)
  assert.ok(!projection.includes('imageUrl'))
  assert.equal(first.data[0].imageUrl, '/api/fc/readymade?image=existing-id&storeId=br&v=1')
  assert.equal(second.data[0].imageUrl, '/api/fc/readymade?image=existing-id&storeId=br&v=2')
  version = undefined
  assert.equal((await read()).data[0].imageUrl, '/api/fc/readymade?image=existing-id&storeId=br')
  links.current.set('br', { expiresAt: Date.now() + 10000, links: { 'existing-id': 'https://storage.example/signed-photo' } })
  const signed = await read()
  assert.equal(signed.data[0].signedImageUrl, 'https://storage.example/signed-photo')
  assert.equal(signed.data[0].imageUrl, '/api/fc/readymade?image=existing-id&storeId=br')
  links.current.get('br').expiresAt = 0
  assert.equal((await read()).data[0].signedImageUrl, undefined)
})
test('offline stock export sorts names naturally and prices fabric per 2.5 metres without changing catalogue data', () => {
  const items = [
    { id: 'm', name: 'Mahi Silk', itemType: 'Fabric', sellingPrice: 200, stockMeters: 12.5 },
    { id: 'e10', name: 'Embroidery 10', itemType: 'Fabric', sellingPrice: 125.55, stockMeters: 25.75 },
    { id: 's', name: 'Saree', itemType: 'Saree', sellingPrice: 2000, quantity: 3 },
    { id: 'e2', name: 'embroidery 2', itemType: 'Fabric', sellingPrice: '', stockMeters: 0 },
  ]
  const before = structuredClone(items)
  assert.equal(offlineStockCsv(items), '\uFEFFName of Product,Selling Price,Price Unit,Category\r\nembroidery 2,,2.5 metres,Fabric\r\nEmbroidery 10,313.88,2.5 metres,Fabric\r\nMahi Silk,500,2.5 metres,Fabric\r\nSaree,2000,piece,Saree')
  assert.deepEqual(items, before)
  const csv = offlineStockCsv(items, true)
  assert.ok(csv.includes('Quantity,Quantity Unit,Available Metres,Leftover Metres'))
  assert.ok(csv.includes('Mahi Silk,500,2.5 metres,Fabric,5,2.5-metre pieces,12.5,0'))
  assert.ok(csv.includes('Embroidery 10,313.88,2.5 metres,Fabric,10,2.5-metre pieces,25.75,0.75'))
  assert.ok(csv.includes('Saree,2000,piece,Saree,3,pieces,,'))
})
test('quantity export handles size totals, fabric remainders, CSV escaping and invalid stock explicitly', () => {
  const csv = offlineStockCsv([
    { name: 'Kurta', itemType: 'Kurta Set', sellingPrice: 1000, quantity: 99, stockBreakdown: { M: '2', L: 3 } },
    { name: 'Legacy', itemType: 'Other', sizeBreakdown: { quantity: 4 } },
    { name: 'Small cut', itemType: 'Fabric', sellingPrice: 100, stockMeters: 2.499 },
    { name: '=Formula,"quoted"\nname', itemType: 'Fabric', stockMeters: 0 },
  ], true)
  assert.ok(csv.includes('Kurta,1000,piece,Kurta Set,5,pieces,,'))
  assert.ok(csv.includes('Legacy,,piece,Other,4,pieces,,'))
  assert.ok(csv.includes('Small cut,250,2.5 metres,Fabric,0,2.5-metre pieces,2.499,2.499'))
  assert.ok(csv.includes('"\'=Formula,""quoted""\nname"'))
  for (const patch of [{ sellingPrice: 'bad' }, { stockMeters: -1 }, { stockMeters: Infinity }]) {
    assert.throws(() => offlineStockCsv([{ name: 'Bad fabric', itemType: 'Fabric', ...patch }], true), /Invalid .*Bad fabric/)
  }
  assert.equal(offlineStockCsv([], true).split('\r\n').length, 1)
})
const sample = { name: 'Welcome', code: 'hello', kind: 'percent', value: 10, audience: 'first', active: true, storeIds: ['fc'] }
function route({ path = 'src/app/api/fc/discounts/route.ts', user = { role: 'admin', name: 'Admin' }, error = null, teamMember = null } = {}) {
  const calls = []
  const client = {
    from(table) {
      calls.push(table)
      const query = {
        maybeSingle: async () => ({ data: table === 'offline_team_members' ? teamMember : null, error: null }),
        then(resolve) { return Promise.resolve({ data: [{ id: 'offer', data: sample }], error }).then(resolve) },
      }
      for (const method of ['select', 'order', 'eq']) query[method] = () => query
      for (const method of ['insert', 'update']) query[method] = row => { calls.push(row); return query }
      query.single = async () => ({ data: { id: 'offer', data: sample }, error })
      return query
    },
    async rpc(name, args) { calls.push({ name, args }); return { data: { total: 900 }, error } },
  }
  const originalUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const originalKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
  try { return { ...load(path, {
    '@supabase/supabase-js': { createClient: () => client },
    '@/lib/server-auth': { getSessionUser: () => user },
    '@/lib/offline-discounts': discounts,
    '@/lib/offline-colour-stock': colourStock,
  }), calls } } finally {
    if (originalUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = originalUrl
    if (originalKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = originalKey
  }
}
const request = body => ({ json: async () => body })
test('existing-order edit renders null item/add-on lists and saves measurements without repricing', () => {
  for (const items of [null, undefined, [], [{ stockId: 'fc_fab:piece', itemName: 'Saree', qty: 1, price: 500, barcodes: ['PIECE'] }]]) {
    const state = []
    const effects = []
    let cursor = 0
    let initial = true
    const React = {
      ...require('react'),
      useState(value) {
        const index = cursor++
        if (!(index in state)) state[index] = typeof value === 'function' ? value() : value
        return [state[index], next => { state[index] = typeof next === 'function' ? next(state[index]) : next }]
      },
      useEffect(effect) { if (initial) effects.push(effect) },
      useRef(value) { return { current: value } },
      useMemo(value) { return value() },
    }
    const noop = () => null
    const { default: FCNewOrder } = load('src/components/fc/FCNewOrder.tsx', {
      react: React, '../BarcodeScanner': { default: noop }, './GarmentSketch': { default: noop },
      '@/lib/supabase': {}, '@/lib/utils': {},
      '@/lib/create-uuid': { createUuid: () => 'test-only' },
      './DiscountCheckout': { default: noop }, './SareeStockPicker': { default: noop },
      '@/lib/offline-discounts': discounts,
      '@/lib/offline-colour-stock': colourStock,
      '@/lib/garment-measurements': garmentMeasurements,
    })
    const template = {
      id: 'existing', customerName: 'Test customer', items,
      garments: [{ type: 'Kurta', serviceCharge: 1000, addons: null, measurements: null, fabricId: 'fabric', fabricMeters: 2.5, fabricRevenue: 500 }],
      measurementsByGarment: { Kurta: { Bust: '36', Waist: '30' } },
      totalBill: 1700, advancePaid: 800, balanceDue: 900, status: 'Taken',
    }
    let saved
    const props = { editing: true, template, customers: [], prices: { Kurta: { basePrice: 1000, addons: { Lining: 100 } } }, fcFabrics: [], onSave: value => { saved = value } }
    const render = () => { cursor = 0; return FCNewOrder(props) }
    render()
    initial = false
    for (const effect of effects) effect()
    let tree = render()
    const nodes = root => {
      if (!root || typeof root !== 'object') return []
      if (Array.isArray(root)) return root.flatMap(nodes)
      return [root, ...nodes(root.props?.children)]
    }
    const label = nodes(tree).find(node => node.type === 'label' && nodes(node.props.children).some(child => child.type === 'span' && Array.isArray(child.props.children) && child.props.children[0] === 'Bust'))
    assert.ok(label, 'Measurement input is available after loading the saved order')
    const input = nodes(label).find(node => node.type === 'input')
    assert.equal(input.props.value, '36')
    input.props.onChange({ target: { value: '38' } })
    tree = render()
    const save = nodes(tree).find(node => node.type === 'button' && node.props.children === 'Save order changes')
    assert.ok(save)
    save.props.onClick()
    assert.equal(saved.garments[0].measurements.Bust, '38')
    assert.equal(saved.measurementsByGarment.Kurta.Waist, '30')
    assert.deepEqual(saved.garments[0].addons, [])
    assert.equal(saved.totalBill, 1700)
    assert.equal(saved.advancePaid, 800)
    assert.equal(saved.balanceDue, 900)
    assert.equal(saved.garments[0].fabricMeters, 2.5)
    assert.deepEqual(saved.items, items?.length ? items : undefined)
  }
})
test('Master Offline latest-added sorting handles loaded/new entries, date offsets and missing dates', () => {
  const { latestStockFirst } = load('src/components/fc/FCFabrics.tsx', {
    '@/lib/utils': {}, '@/lib/create-uuid': {}, '@/lib/supabase': {},
    '../PrintLabelsModal': {}, '../StockScanResult': {}, '../BarcodeScanner': {},
    '../BarcodeScanListener': {}, '../InvoicePicker': {}, './ReadymadeBill': {},
    '@/lib/offline-colour-stock': colourStock, './ColourGroupEditor': {}, './CatalogueImage': {}, './TailoringStock': {},
    '../ProductCategorySelect': {},
  })
  const items = [
    { id: 'missing', name: 'Missing' },
    { id: 'older', created_at: '2026-10-25T10:00:00Z' },
    { id: 'invalid', name: 'Invalid', createdAt: 'bad-date' },
    { id: 'new', createdAt: '2026-10-27T10:00:00+05:30' },
    { id: 'loaded', createdAt: '2026-10-27T05:00:00Z' },
  ]
  assert.deepEqual([...items].sort(latestStockFirst).map(item => item.id), ['loaded', 'new', 'older', 'invalid', 'missing'])
  assert.equal(latestStockFirst({ id: 'a', createdAt: '2026-10-27' }, { id: 'b', created_at: '2026-10-27' }), -1)
  assert.deepEqual([...items].filter(item => item.id === 'new' || item.id === 'older').sort(latestStockFirst).map(item => item.id), ['new', 'older'])
  assert.equal(items[0].id, 'missing')
})

test('historical delivery conflicts stay in the order, never retry automatically, and allow explicit recovery', async () => {
  const source = readFileSync('src/components/fc/FCOrders.tsx', 'utf8')
  const tree = ts.createSourceFile('orders.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const detail = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'OrderDetailModal')
  const expression = name => {
    let found
    const visit = node => {
      if (ts.isVariableDeclaration(node) && node.name.getText(tree) === name) found = node.initializer.getText(tree)
      ts.forEachChild(node, visit)
    }
    visit(detail)
    assert.ok(found, name)
    return ts.transpileModule(`return ${found}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  }
  const order = { status: 'Ready' }, updateInFlight = { current: false }
  let error = '', saving = false, calls = 0, reject = true
  const setSaving = value => { saving = value }
  const tryUpdateOrder = new Function('onUpdateOrder', 'updateInFlight', 'setSaving', 'setSaveError', expression('tryUpdateOrder'))(
    async updates => {
      calls++
      assert.deepEqual(updates, { status: 'Delivered' })
      if (reject) throw new Error('Order changed since it was opened. Reload before saving')
      order.status = updates.status
    }, updateInFlight, setSaving, value => { error = value },
  )
  const advance = new Function('order', 'STATUS_PIPELINE', 'trialImages', 'qcImages', 'REQUIRED_PHOTOS', 'setShowTrialDatePicker', 'setSaving', 'tryUpdateOrder', expression('advanceStatus'))(
    order, ['Taken', 'Cutting', 'Stitching', 'Trial', 'Ready', 'Delivered'], [], ['qc1', 'qc2'], 2, () => {}, setSaving, tryUpdateOrder,
  )
  await assert.doesNotReject(() => advance())
  assert.equal(order.status, 'Ready')
  assert.match(error, /Reload before saving/)
  assert.equal(calls, 1)
  assert.equal(saving, false)
  reject = false
  await advance()
  assert.equal(order.status, 'Delivered')
  assert.equal(error, '')
  assert.equal(calls, 2)
  assert.match(source, /onReload=\{\(\) => openOrder\(viewOrder\)\}/)
  assert.match(source, /disabled=\{saving \|\| qcUploading \|\| trialUploading \|\| blocked\}/)
})

test('historical-order saves prevent simultaneous writes and retain failed photo/payment state', async () => {
  const source = readFileSync('src/components/fc/FCOrders.tsx', 'utf8')
  const tree = ts.createSourceFile('orders.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const detail = tree.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'OrderDetailModal')
  const expressions = {}
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.initializer) expressions[node.name.getText(tree)] = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(detail)
  const compiled = ts.transpileModule(`return ${expressions.tryUpdateOrder}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  let release, calls = 0, error = ''
  const lock = { current: false }
  const save = new Function('onUpdateOrder', 'updateInFlight', 'setSaving', 'setSaveError', compiled)(
    async () => { calls++; await new Promise(resolve => { release = resolve }) }, lock, () => {}, value => { error = value },
  )
  const first = save({ qcImages: ['a', 'b'] })
  assert.equal(await save({ status: 'Delivered' }), false)
  assert.equal(calls, 1)
  assert.match(error, /still saving/)
  release()
  assert.equal(await first, true)
  assert.equal(lock.current, false)
  assert.match(source, /if \(await tryUpdateOrder\(\{ qcImages: updated \}\)\) setQcImages\(updated\)/)
  assert.match(source, /if \(await tryUpdateOrder\(\{ trialImages: updated \}\)\) setTrialImages\(updated\)/)
  assert.match(source, /if \(!await tryUpdateOrder\(\{ advancePaid: newAdvance, balanceDue: newBalance, paymentProofs: updatedProofs \}\)\) return/)
})

test('discount configuration requires authentication and owner/admin permission', async () => {
  const anonymous = route({ user: null })
  assert.equal((await anonymous.GET(request())).status, 401)
  assert.equal((await anonymous.POST(request(sample))).status, 401)
  assert.equal(anonymous.calls.length, 0)
  const cashier = route({ user: { role: 'fc', name: 'Cashier' } })
  assert.equal((await cashier.GET(request())).status, 200)
  assert.equal((await cashier.POST(request(sample))).status, 403)
  const manager = route({ user: { role: 'fc', name: 'Manager', teamRole: 'manager', storeId: 'br', teamMemberId: 'm1' },
    teamMember: { id: 'm1', username: 'manager', display_name: 'Manager', role: 'manager', store_id: 'br', active: true } })
  assert.equal((await manager.POST(request(sample))).status, 403)
})
test('discount management validates and normalizes stored rules and reports failures', async () => {
  const api = route()
  assert.equal((await api.POST(request(sample))).status, 200)
  assert.equal(api.calls[1].data.code, 'HELLO')
  assert.equal(api.calls[1].data.updatedBy, 'Admin')
  for (const changes of [{ value: 101 }, { inactiveDays: 0 }, { minOrders: 0.5 }, { storeIds: [] }, { endsAt: 'invalid' }, { minSpend: -1 }]) {
    assert.throws(() => discounts.validateOffer({ ...sample, ...changes }))
  }
  const duplicate = route({ error: { code: '23505', message: 'duplicate' } })
  assert.equal((await duplicate.POST(request(sample))).status, 409)
  const missing = route({ error: { code: 'PGRST205', message: 'missing' } })
  assert.equal((await missing.GET(request())).status, 503)
  for (const kind of ['saree1get1', 'buy3get1']) {
    const offer = discounts.validateOffer({ ...sample, kind, value: 0 })
    assert.equal(offer.kind, kind)
    assert.equal(offer.value, 0)
  }
})
test('quote service uses authenticated role, not client role and returns explicit setup failure', async () => {
  const path = 'src/app/api/fc/discounts/quote/route.ts'
  const api = route({ path, user: { role: 'fc', name: 'Cashier' } })
  const response = await api.POST(request({ order: { storeId: 'br', items: [], totalBill: 1000 }, selection: { code: 'HELLO' }, role: 'owner' }))
  assert.equal(response.status, 200)
  assert.equal(api.calls[0].args.p_role, 'fc')
  const anonymous = route({ path, user: null })
  assert.equal((await anonymous.POST(request({}))).status, 401)
  assert.equal((await api.POST(request({ order: { storeId: 'unknown', items: [] } }))).status, 400)
  const missing = route({ path, error: { code: 'PGRST202', message: 'missing' } })
  assert.equal((await missing.POST(request({ order: { storeId: 'fc', items: [] } }))).status, 503)
})

test('employee quote authorization comes from the session, not supplied approval or role', async () => {
  const path = 'src/app/api/fc/discounts/quote/route.ts'
  for (const role of ['fc', 'staff', 'employee']) {
    const api = route({ path, user: { role, name: 'Cashier' } })
    const response = await api.POST(request({
      order: { storeId: 'br', items: [], totalBill: 1000 }, role: 'owner',
      selection: { manual: { kind: 'fixed', value: 100, reason: 'Courtesy' }, managerApproval: { by: 'Owner' } },
    }))
    assert.equal(response.status, 200)
    const call = api.calls.find(call => call.name === 'offline_discount_quote')
    assert.equal(call.args.p_role, role)
    assert.deepEqual(call.args.p_selection.managerApproval, { by: 'Cashier' })
  }
})

test('employee discounts still reject inactive sessions and another store', async () => {
  const path = 'src/app/api/fc/discounts/quote/route.ts'
  const user = { role: 'fc', name: 'Cashier', teamRole: 'staff', storeId: 'br', teamMemberId: 'member', iat: 2000 }
  const teamMember = { id: 'member', role: 'staff', store_id: 'br', active: true, password_changed_at: null }
  const selection = { manual: { kind: 'fixed', value: 100, reason: 'Courtesy' } }
  const otherStore = route({ path, user, teamMember })
  assert.equal((await otherStore.POST(request({ order: { storeId: 'fc', totalBill: 1000, items: [] }, selection }))).status, 403)
  assert.equal(otherStore.calls.some(call => call.name === 'offline_discount_quote'), false)
  const inactive = route({ path, user, teamMember: { ...teamMember, active: false } })
  assert.equal((await inactive.POST(request({ order: { storeId: 'br', totalBill: 1000, items: [] }, selection }))).status, 401)
  assert.equal(inactive.calls.some(call => call.name === 'offline_discount_quote'), false)
})

function sareeRoute({ user = { role: 'admin' }, rows = {}, error = null } = {}) {
  const calls = []
  const client = {
    from(table) {
      let range = 0
      const query = {
        then(resolve) {
          calls.push(table)
          return Promise.resolve({ data: range === 0 ? rows[table] || [] : [], error }).then(resolve)
        },
      }
      for (const method of ['select', 'eq', 'in', 'gte', 'order']) query[method] = () => query
      query.range = offset => { range = offset; return query }
      return query
    },
  }
  return { ...load('src/app/api/fc/discounts/sarees/route.ts', {
    '@supabase/supabase-js': { createClient: () => client },
    '@/lib/server-auth': { getSessionUser: () => user },
  }), calls }
}
const stockRequest = store => ({ nextUrl: new URL(`http://localhost/api/fc/discounts/sarees?storeId=${store}`) })
test('saree stock picker API requires sale access and returns only categorized available catalogue matches', async () => {
  const anonymous = sareeRoute({ user: null })
  assert.equal((await anonymous.GET(stockRequest('br'))).status, 401)
  assert.equal(anonymous.calls.length, 0)
  const cashier = sareeRoute({ user: { role: 'staff' } })
  assert.equal((await cashier.GET(stockRequest('br'))).status, 403)
  const api = sareeRoute({ rows: {
    fc_fabrics: [
      { id: 'branch', name: 'Cotton', itemType: 'Saree', sellingPrice: '1000' },
      { id: 'cheap', name: 'Silk', itemType: ' Sari ', sellingPrice: '500' },
      { id: 'fake', name: 'Saree dress', itemType: 'Dress', sellingPrice: '200' },
      { id: 'unpriced', name: 'Unpriced', itemType: 'Saree', sellingPrice: '0' },
    ],
    fabrics: [{ id: 'shared', name: 'Shared saree', type: 'sarees', sellingPrice: 1500 }],
    inventory_units: [
      { product_id: 'branch', barcode: 'BR-1', size: 'quantity' },
      { product_id: 'cheap', barcode: 'BR-2' },
      { product_id: 'fake', barcode: 'FAKE' },
      { product_id: 'unpriced', barcode: 'UNPRICED' },
      { product_id: 'shared', barcode: 'SHARED' },
      { product_id: 'missing', barcode: 'MISSING' },
    ],
  } })
  assert.equal((await api.GET(stockRequest('online'))).status, 400)
  const response = await api.GET(stockRequest('br'))
  assert.equal(response.status, 200)
  const { sarees } = await response.json()
  assert.deepEqual(sarees.map(item => item.barcode), ['BR-2', 'BR-1', 'SHARED'])
  assert.ok(sarees.every(item => !('unit_cost' in item)))
  const failed = sareeRoute({ error: { message: 'Inventory unavailable' } })
  assert.equal((await failed.GET(stockRequest('br'))).status, 503)
})
