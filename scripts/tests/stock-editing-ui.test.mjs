import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const compile = source => ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
const text = node => node == null ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
function load(file, overrides = {}, appended = '') {
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compile(readFileSync(file, 'utf8') + appended))(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}

function stockEditor(data, { beforeUpdate = () => {}, rawMetres = '5.000' } = {}) {
  let saved = structuredClone(data), state = [{ id: 'item', ...data }]
  const source = readFileSync('src/components/OfflineStore.tsx', 'utf8')
  const tree = ts.createSourceFile('store.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let initializer
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'updateFcFabric') initializer = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const supabase = { from() {
    let writing = false, patch, matches = true
    const query = {
      select() { return query },
      eq(field, value) {
        if (field.startsWith('data->>')) matches &&= (field === 'data->>stockMeters' ? rawMetres : String(saved[field.slice(7)])) === value
        return query
      },
      is(field, value) { matches &&= (saved[field.slice(7)] ?? null) === value; return query },
      contains(_field, expected) {
        matches &&= Object.entries(expected).every(([key, value]) => JSON.stringify(saved[key]) === JSON.stringify(value))
        return query
      },
      update(value) { writing = true; patch = value.data; beforeUpdate(saved); return query },
      async maybeSingle() { return { data: { data: structuredClone(saved) } } },
      then(resolve) {
        if (!writing) throw new Error('Unexpected read')
        if (matches) saved = patch
        return Promise.resolve({ data: matches ? [{ id: 'item' }] : [], error: null }).then(resolve)
      },
    }
    return query
  } }
  const module = { exports: {} }
  new Function('supabase', 'offlineStoreId', 'setFcFabrics', 'fetch', 'module', compile(`module.exports = ${initializer}`))(
    supabase, 'br', next => { state = next(state) }, () => { throw new Error('Unexpected API request') }, module,
  )
  return { update: module.exports, saved: () => saved, state: () => state }
}

function scanDialog(unit) {
  const slots = [], pending = []
  let cursor = 0
  const React = {
    useState(initial) {
      const i = cursor++
      if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }]
    },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useEffect(callback, dependencies) {
      const i = cursor++, previous = slots[i]
      if (!previous || dependencies.some((value, index) => !Object.is(value, previous.dependencies[index]))) {
        previous?.cleanup?.()
        slots[i] = { dependencies }
        pending.push(() => { slots[i].cleanup = callback() })
      }
    },
  }
  const Component = load('src/components/StockScanResult.tsx', {
    react: React,
    '@/lib/create-uuid': { createUuid: () => 'test-operation' },
    '@/lib/team-access': appModule('@/lib/team-access'),
    '@/lib/stock-transfer': appModule('@/lib/stock-transfer'),
    '@/lib/offline-maintenance': appModule('@/lib/offline-maintenance'),
    '@/lib/scan-sale-handoff': {},
    '@/lib/utils': { SIZE_ORDER: [] },
    './PhysicalLabelsModal': { default: () => null },
    './ScanThumb': { default: () => null },
    './InvoicePicker': { default: () => null, invoicePayload: () => ({ payload: {} }) },
    './StockPriceGuidance': { __esModule: true, default: () => null },
  }).default
  const props = { unit, productId: 'product', onClose() {} }
  const render = () => {
    cursor = 0
    const result = Component(props)
    pending.splice(0).forEach(effect => effect())
    return result
  }
  return { render, close: () => slots.forEach(slot => slot?.cleanup?.()) }
}

const tick = () => new Promise(resolve => setImmediate(resolve))
const scanned = { barcode: 'SCAN-A', product_id: 'product', unit_type: 'outfit', location_type: 'br', location_id: null, status: 'available', sellingPrice: 500, current_quantity: 1 }

function onlineStockDialog() {
  const slots = []
  let cursor = 0, refreshed = 0
  const React = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useEffect() {},
  }
  const componentModule = { __esModule: true, default: () => null }
  const { InventoryDetailModal } = load('src/components/Inventory.tsx', {
    react: React, '@/lib/supabase': { supabase: {} }, '@/lib/create-uuid': { createUuid: () => 'operation-id' },
    '@/lib/utils': { SIZE_ORDER: ['M'], imgUrl: value => value },
    '@/lib/useImageMap': { sharedImageCache: new Map() }, '@/lib/stockHistory': {},
    '@/lib/skuBarcode': { generateSKU: () => 'SKU' },
    './ImageSelect': componentModule, './PhysicalLabelsModal': componentModule, './PrintLabelsModal': componentModule,
    './StockTransferDialog': componentModule, './LegacyInventoryReview': componentModule, './ProductCategorySelect': componentModule,
    './InvoicePicker': load('src/components/InvoicePicker.tsx'),
  }, '\nexport { InventoryDetailModal };')
  const render = () => { cursor = 0; return InventoryDetailModal({
    item: { id: 'fabric', name: 'Silk', type: 'fabric', currentLength: 5 }, soldCounts: {},
    onDataChanged: async () => { refreshed++ },
  }) }
  return {
    render,
    click(label) { nodes(render()).find(node => node.type === 'button' && text(node) === label).props.onClick() },
    quantity(value) { nodes(render()).find(node => node.props?.['aria-label'] === 'Stock quantity').props.onChange({ target: { value } }) },
    async submit() { nodes(render()).find(node => node.type === 'form').props.onSubmit({ preventDefault() {} }); await tick() },
    refreshed: () => refreshed,
  }
}

test('online fabric add and deduct submit fractional manual corrections without an invoice', async context => {
  const requests = []
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    requests.push(JSON.parse(options.body))
    return Response.json({ units: [] })
  })
  const dialog = onlineStockDialog()
  dialog.click('+ Add Length')
  dialog.quantity('2.375')
  await dialog.submit()
  assert.deepEqual(requests[0], { action: 'manual_adjust', productId: 'fabric', quantity: 2.375, operationId: 'operation-id' })
  assert.match(text(dialog.render()), /2.375 metres added/)
  dialog.click('- Deduct Length')
  dialog.quantity('0.125')
  await dialog.submit()
  assert.equal(requests[1].quantity, -0.125)
  assert.equal(requests[1].action, 'manual_adjust')
  assert.match(text(dialog.render()), /0.125 metres removed/)
  assert.equal(dialog.refreshed(), 2)
})

test('online fabric corrections surface invalid lengths and server rejection without reporting success', async context => {
  let requests = 0
  context.mock.method(globalThis, 'fetch', async () => { requests++; return Response.json({ error: 'Cannot remove more than physical stock' }, { status: 409 }) })
  const dialog = onlineStockDialog()
  dialog.click('- Deduct Length')
  dialog.quantity('0.0001')
  await dialog.submit()
  assert.equal(requests, 0)
  assert.match(text(dialog.render()), /3 decimal places/)
  dialog.quantity('6')
  await dialog.submit()
  assert.equal(requests, 1)
  assert.match(text(dialog.render()), /Cannot remove more than physical stock/)
  assert.equal(dialog.refreshed(), 0)
  assert.ok(nodes(dialog.render()).some(node => node.type === 'form'))
})

test('online fabric invoice-linked additions keep the purchase receipt flow', async context => {
  let request
  context.mock.method(globalThis, 'fetch', async (_url, options) => { request = JSON.parse(options.body); return Response.json({ units: [] }) })
  const dialog = onlineStockDialog()
  dialog.click('+ Add Length')
  const picker = nodes(dialog.render()).find(node => node.props?.costUnit === 'metre')
  picker.props.onInvoiceChange('invoice-id')
  picker.props.onUnitCostChange('125')
  dialog.quantity('1.5')
  await dialog.submit()
  assert.deepEqual(request, { action: 'add', productId: 'fabric', locationType: 'online', quantity: 1.5, invoiceId: 'invoice-id', unitCost: 125, operationId: 'operation-id' })
})

test('group selection works across groups, individual variations, and filtered views', () => {
  const slots = []
  let cursor = 0
  const React = {
    useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
      return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }] },
    useRef(initial) { const i = cursor++; return slots[i] ||= { current: initial } },
    useEffect() { cursor++ },
    useMemo(fn) { cursor++; return fn() },
  }
  const component = () => null
  const componentModule = { __esModule: true, default: component }
  const overrides = {
    react: React, 'react/jsx-runtime': { jsx: (type, props) => ({ type, props }), jsxs: (type, props) => ({ type, props }) },
    '@/lib/utils': { SIZE_ORDER: [] }, '@/lib/supabase': { supabase: {} },
    '@/lib/offline-colour-stock': load('src/lib/offline-colour-stock.ts'),
    '../PrintLabelsModal': componentModule, '../StockScanResult': componentModule, '../BarcodeScanner': componentModule,
    '../BarcodeScanListener': componentModule, '../InvoicePicker': { ...componentModule, InvoicePickerProvider: component },
    './ReadymadeBill': componentModule, './ColourGroupEditor': componentModule, './CatalogueImage': componentModule,
    './TailoringStock': componentModule, '../PhysicalLabelsModal': componentModule,
    '../ProductCategorySelect': { ...componentModule, useProductCategories: () => ({ names: [] }) },
  }
  const module = { exports: {} }
  const source = `${readFileSync('src/components/fc/FCFabrics.tsx', 'utf8')}\nexport { FCFabricsContent }`
  new Function('require', 'module', 'exports', compile(source))(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  const fabrics = [
    { id: 'red', name: 'Silk Red', colourName: 'Red', stockGroupId: 'silk', stockGroupName: 'Silk', stockMeters: 1, sellingPrice: 100 },
    { id: 'blue', name: 'Silk Blue', colourName: 'Blue', stockGroupId: 'silk', stockGroupName: 'Silk', stockMeters: 2, sellingPrice: 100 },
    { id: 'green', name: 'Cotton Green', colourName: 'Green', stockGroupId: 'cotton', stockGroupName: 'Cotton', stockMeters: 3, sellingPrice: 100 },
  ]
  const render = () => { cursor = 0; return nodes(module.exports.FCFabricsContent({ fabrics, storeId: 'br' })) }
  const button = label => render().find(node => node.type === 'button' && text(node).trim().startsWith(label))
  button('Select products to print').props.onClick()
  button('Red').props.onClick()
  assert.ok(render().some(node => text(node) === '1 selected'))
  button('Select Silk').props.onClick()
  button('Select Cotton').props.onClick()
  assert.ok(render().some(node => text(node) === '3 selected'))
  button('✓ Blue').props.onClick()
  assert.ok(render().some(node => text(node) === '2 selected'))
  assert.equal(button('Select Silk').props['aria-pressed'], false)
  render().find(node => node.props?.placeholder === 'Search stock...').props.onChange({ target: { value: 'Blue' } })
  button('Select Silk').props.onClick()
  assert.ok(render().some(node => text(node) === '3 selected'))
  button('Deselect Silk').props.onClick()
  assert.ok(render().some(node => text(node) === '2 selected'))
  button('Print selected').props.onClick()
  const modal = render().find(node => node.type === component && Array.isArray(node.props?.items))
  assert.deepEqual(modal.props.items.map(item => item.id), ['red', 'green'])
  assert.ok(modal.props.items.every(item => item.type === 'fabric'))
})

test('later variation receipts use group defaults without mixing costs from another invoice', () => {
  const { variationReceiptDefaults } = load('src/lib/offline-colour-stock.ts')
  const group = { purchase_invoice_id: 'group-invoice', purchase_unit_cost: 125 }
  assert.deepEqual(variationReceiptDefaults({ id: 'new', itemType: 'Fabric' }, group), { invoiceId: 'group-invoice', unitCost: '125' })
  assert.deepEqual(variationReceiptDefaults({ id: 'unlinked', itemType: 'Fabric', costPerMeter: 400 }, group), { invoiceId: 'group-invoice', unitCost: '125' })
  assert.deepEqual(variationReceiptDefaults({ id: 'old', itemType: 'Fabric', invoiceId: 'old-invoice' }, group), { invoiceId: 'old-invoice', unitCost: '' })
  assert.deepEqual(variationReceiptDefaults({ id: 'old', itemType: 'Saree', invoiceId: 'old-invoice', costPrice: 0 }, group), { invoiceId: 'old-invoice', unitCost: '0' })
})

test('only administrators can set group purchase defaults and opening stock', async context => {
  const Picker = () => null
  let saved, savedLabels, groups = []
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (!options?.method) return Response.json({ groups })
    saved = JSON.parse(options.body)
    return Response.json({ group: { version: 1 }, units: [{ barcode: 'LABEL', item_name: 'Silk - Red', size: null }] })
  })
  const makeEditor = (canManagePurchase, editing = false, initialQuantity = '5') => {
    const slots = [], pending = []
    let cursor = 0
    const React = {
      useState(initial) { const i = cursor++; if (!(i in slots)) slots[i] = typeof initial === 'function' ? initial() : initial
        return [slots[i], next => { slots[i] = typeof next === 'function' ? next(slots[i]) : next }] },
      useEffect(effect) { const i = cursor++; if (!(i in slots)) { slots[i] = true; pending.push(effect) } },
    }
    const Component = load('src/components/fc/ColourGroupEditor.tsx', {
      react: React, '@/lib/create-uuid': { createUuid: () => 'new-id' }, '@/lib/utils': {},
      '@/lib/offline-colour-stock': load('src/lib/offline-colour-stock.ts'),
      '../ProductCategorySelect': { __esModule: true, default: () => null }, '../InvoicePicker': { __esModule: true, default: Picker },
    }).default
    const fabrics = editing ? [{ id: 'existing', stockGroupId: 'group', name: 'Silk - Red', colourName: 'Red', itemType: 'Fabric' }] : []
    const render = () => { cursor = 0; const result = Component({ storeId: 'br', fabrics, canManagePurchase,
      ...(editing ? { groupId: 'group' } : { initialDraft: { productName: 'Silk', itemType: 'Fabric', sellingPrice: '200', variationName: 'Red',
        receipt: { quantity: initialQuantity, invoiceId: '', unitCost: '' } } }),
      onClose() {}, onSaved: async labels => { savedLabels = labels }, onReceive() {},
    }); pending.splice(0).forEach(effect => effect()); return result }
    return { render }
  }
  const employee = makeEditor(false)
  employee.render(); await tick()
  assert.equal(nodes(employee.render()).some(node => node.type === Picker), false)
  const blank = makeEditor(true, false, '')
  blank.render(); await tick()
  nodes(blank.render()).find(node => node.type === 'button' && text(node) === 'Preview group').props.onClick()
  assert.match(text(blank.render()), /Enter opening metres/)
  nodes(blank.render()).find(node => node.props?.['aria-label'] === 'Variation 1 opening stock').props.onChange({ target: { value: '0' } })
  nodes(blank.render()).find(node => node.type === 'button' && text(node) === 'Preview group').props.onClick()
  assert.match(text(blank.render()), /opening 0 m/)
  const admin = makeEditor(true)
  admin.render(); await tick()
  let picker = nodes(admin.render()).find(node => node.type === Picker)
  assert.ok(picker)
  picker.props.onInvoiceChange('00000000-0000-4000-8000-000000000990')
  picker = nodes(admin.render()).find(node => node.type === Picker)
  picker.props.onUnitCostChange('123.45')
  nodes(admin.render()).find(node => node.type === 'button' && text(node) === 'Preview group').props.onClick()
  assert.match(text(admin.render()), /1 variations · 5 m/)
  await nodes(admin.render()).find(node => node.type === 'button' && text(node) === 'Save product group').props.onClick()
  await tick()
  assert.deepEqual(saved.purchase, { invoiceId: '00000000-0000-4000-8000-000000000990', unitCost: 123.45 })
  assert.deepEqual(saved.opening, [{ id: 'new-id', quantity: 5 }])
  assert.equal(savedLabels[0].barcode, 'LABEL')
  groups = [{ id: 'group', item_type: 'Fabric', name: 'Silk', selling_price: 200, notes: '', image_url: '', version: 1,
    purchase_invoice_id: saved.purchase.invoiceId, purchase_unit_cost: saved.purchase.unitCost }]
  const reopened = makeEditor(true, true)
  reopened.render(); await tick()
  picker = nodes(reopened.render()).find(node => node.type === Picker)
  assert.equal(picker.props.invoiceId, saved.purchase.invoiceId)
  assert.equal(picker.props.unitCost, '123.45')
})

test('group API restricts purchase defaults to administrators and hides them from other staff', async () => {
  const oldUrl = process.env.NEXT_PUBLIC_SUPABASE_URL, oldKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    let user = { role: 'fc', name: 'Manager' }, fields, args
    const route = load('src/app/api/fc/stock-groups/route.ts', {
      '@/lib/server-auth': { getSessionUser: () => user },
      '@/lib/offline-colour-stock': load('src/lib/offline-colour-stock.ts'),
      '@/lib/team-auth': { activeTeamSession: async () => ({ session: user }) },
      '@/lib/team-access': { canManageOfflineOperations: () => true, canUseTeamStore: () => true, operationsRpcRole: () => 'admin' },
      '@supabase/supabase-js': { createClient: () => ({
        from: table => {
          const query = { select: value => { if (table === 'offline_stock_groups') fields = value; return query },
            eq: () => query, order: () => query, then: resolve => Promise.resolve({ data: table === 'product_types' ? [{ name: 'Fabric' }] : [], error: null }).then(resolve) }
          return query
        },
        rpc: async (_name, value) => { args = value; return { data: { group: { version: 1, purchase_invoice_id: 'private', purchase_unit_cost: 125 }, units: [] }, error: null } },
      }) },
    })
    const body = { id: '00000000-0000-4000-8000-000000000901', storeId: 'br', name: 'Silk', itemType: 'Fabric',
      sellingPrice: 200, members: [{ id: '00000000-0000-4000-8000-000000000902', colourName: 'Red' }],
      purchase: { invoiceId: '00000000-0000-4000-8000-000000000990', unitCost: 0.29 } }
    const request = { json: async () => body, nextUrl: new URL('https://test.invalid?storeId=br') }
    assert.equal((await route.POST(request)).status, 403)
    assert.equal((await route.GET(request)).status, 200)
    assert.doesNotMatch(fields, /purchase_/)
    const ordinary = { ...body }
    delete ordinary.purchase
    assert.equal((await route.POST({ json: async () => ({ ...ordinary, opening: [{ id: ordinary.members[0].id, quantity: 5 }] }) })).status, 403)
    const employeeResponse = await route.POST({ json: async () => ordinary })
    assert.equal(employeeResponse.status, 200)
    assert.deepEqual((await employeeResponse.json()).group, { version: 1 })
    assert.equal(args.p_purchase, null)
    user = { role: 'admin', name: 'Admin' }
    assert.equal((await route.POST(request)).status, 200)
    assert.deepEqual(args.p_purchase, body.purchase)
    assert.equal((await route.GET(request)).status, 200)
    assert.match(fields, /purchase_invoice_id,purchase_unit_cost/)
    for (const cost of [-1, 0.001, '123']) {
      body.purchase.unitCost = cost
      assert.equal((await route.POST(request)).status, 400)
    }
  } finally {
    if (oldUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL; else process.env.NEXT_PUBLIC_SUPABASE_URL = oldUrl
    if (oldKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY; else process.env.SUPABASE_SERVICE_ROLE_KEY = oldKey
  }
})

test('scan details reread current prices on same-barcode refresh and never fall back after an unset price or failure', async context => {
  let price = 975, fail = false, lookupCount = 0
  context.mock.method(globalThis, 'fetch', async url => {
    if (String(url).startsWith('/api/barcode/lookup')) {
      lookupCount++
      return fail ? Response.json({ error: 'Could not load current store price' }, { status: 503 })
        : Response.json({ unit: { ...scanned, sellingPrice: price } })
    }
    return Response.json(url === '/api/auth/session' ? { user: { role: 'fc', teamRole: 'staff', storeId: 'br' } }
      : { product: { name: 'Kurta', sellingPrice: 500 }, units: [scanned], locations: [] })
  })
  const dialog = scanDialog(scanned)
  context.after(dialog.close)
  assert.match(text(dialog.render()), /Refreshing selling price/)
  await tick()
  assert.match(text(dialog.render()), /₹975/)
  const refresh = async () => {
    nodes(dialog.render()).find(node => node.props?.['aria-label'] === 'Refresh stock').props.onClick()
    dialog.render()
    await tick()
    return text(dialog.render())
  }
  price = 1125
  assert.match(await refresh(), /₹1,125/)
  price = null
  assert.match(await refresh(), /Selling price not set/)
  assert.doesNotMatch(text(dialog.render()), /₹500/)
  fail = true
  assert.match(await refresh(), /Selling price unavailable/)
  assert.match(text(dialog.render()), /Could not load current store price/)
  assert.equal(lookupCount, 4, 'refreshing prices must not create an effect loop')
})

test('selecting a new physical unit ignores an older price response', async context => {
  const responses = new Map()
  const second = { ...scanned, barcode: 'SCAN-B' }
  context.mock.method(globalThis, 'fetch', url => {
    if (String(url).startsWith('/api/barcode/lookup')) return new Promise(resolve => responses.set(new URL(url, 'http://localhost').searchParams.get('barcode'), resolve))
    return Promise.resolve(Response.json(url === '/api/auth/session' ? { user: { role: 'admin' } }
      : { product: { sellingPrice: 500 }, units: [scanned, second], locations: [] }))
  })
  const dialog = scanDialog()
  context.after(dialog.close)
  dialog.render(); await tick()
  const select = barcode => {
    nodes(dialog.render()).find(node => node.props?.['aria-label'] === 'Physical unit').props.onChange({ target: { value: barcode } })
    dialog.render()
  }
  select('SCAN-A'); select('SCAN-B')
  responses.get('SCAN-B')(Response.json({ unit: { ...second, sellingPrice: 850 } }))
  await tick()
  assert.match(text(dialog.render()), /₹850/)
  responses.get('SCAN-A')(Response.json({ unit: { ...scanned, sellingPrice: 999 } }))
  await tick()
  assert.match(text(dialog.render()), /SCAN-B/)
  assert.doesNotMatch(text(dialog.render()), /₹999/)
})

test('editing unchanged 5.000-metre fabric succeeds and preserves stock and photo', async () => {
  for (const stockGroupId of [undefined, '']) {
    const data = { name: 'Leaf butti', itemType: 'Fabric', stockMeters: 5, costPerMeter: 150, sellingPrice: 480, imageUrl: 'original-photo', ...(stockGroupId === undefined ? {} : { stockGroupId }) }
    const editor = stockEditor(data)
    await editor.update('item', { sellingPrice: 420, imageUrl: '/api/fc/readymade?image=item' })
    assert.deepEqual(editor.saved(), { ...data, sellingPrice: 420 })
    assert.equal(editor.state()[0].sellingPrice, 420)
  }
})

test('metadata editing never overwrites a concurrent fabric or sized clothing stock movement', async () => {
  for (const [data, movement] of [
    [{ itemType: 'Fabric', stockMeters: 5, sellingPrice: 480 }, row => { row.stockMeters = 2.5 }],
    [{ itemType: 'Shirt', quantity: 3, stockBreakdown: { M: 2, L: 1 } }, row => { row.quantity = 2; row.stockBreakdown.M = 1 }],
    [{ itemType: 'Shirt', quantity: 3, stockBreakdown: { M: 2, L: 1 } }, row => { row.stockBreakdown = { M: 1, L: 2 } }],
    [{ itemType: 'Fabric', stockMeters: 5, stockGroupId: 'group', stockGroupVersion: 1 }, row => { row.stockGroupVersion = 2 }],
  ]) {
    const editor = stockEditor(data, { beforeUpdate: movement })
    await assert.rejects(editor.update('item', { notes: 'New notes' }), /Stock or colour group changed/)
    assert.equal(editor.saved().notes, undefined)
    assert.notDeepEqual(editor.saved(), data)
  }
})

function inventoryFixture({ items = [], isAdmin = true, storeId = 'br' } = {}) {
  const states = []
  let cursor = 0
  const React = {
    useEffect() {}, useMemo: fn => fn(),
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    useRef(initial) { return this.useState(() => ({ current: initial }))[0] },
  }
  // Named imports call useRef without a receiver.
  React.useRef = initial => React.useState(() => ({ current: initial }))[0]
  const source = readFileSync('src/components/fc/FCFabrics.tsx', 'utf8')
  const tree = ts.createSourceFile('inventory.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const overrides = Object.fromEntries(tree.statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
    .filter(name => !['react', 'lucide-react'].includes(name)).map(name => [name, { __esModule: true, default: () => null }]))
  const Select = () => null, Receipt = () => null
  Object.assign(overrides, {
    react: React,
    '@/lib/utils': { SIZE_ORDER: ['XS', 'S', 'M', 'L', 'XL', 'XXL'], compressImage: () => 'photo' },
    '@/lib/product-categories': appModule('@/lib/product-categories'),
    '@/lib/offline-colour-stock': appModule('./offline-colour-stock'),
    '@/lib/create-uuid': { createUuid: () => 'request' },
    '../ProductCategorySelect': { __esModule: true, default: Select, useProductCategories: () => ({ names: [], error: '' }) },
    '../StockScanResult': { __esModule: true, default: Receipt },
    '../InvoicePicker': { __esModule: true, default: () => null, InvoicePickerProvider: () => null },
  })
  const Component = load('src/components/fc/FCFabrics.tsx', overrides).default
  const created = [], updated = []
  const props = { fabrics: items, storeId, isAdmin, onAdd: async data => { created.push(data); return 'new-item' }, onUpdate: async (...args) => updated.push(args) }
  const render = () => {
    cursor = 0
    const root = Component(props)
    return nodes(root.props.children.type(root.props.children.props))
  }
  const click = label => {
    const button = render().findLast(node => node.type === 'button' && text(node).includes(label))
    assert.ok(button, `Missing button: ${label}`)
    return button.props.onClick()
  }
  const change = (label, value) => {
    const input = render().find(node => node.props?.['aria-label'] === label)
    assert.ok(input, `Missing field: ${label}`)
    input.props.onChange({ target: { value } })
  }
  return { render, click, change, created, updated, Select, Receipt }
}

test('BR clothing opening stock collects standard and numeric sizes and passes them through the barcode receipt', async () => {
  const originalAlert = globalThis.alert
  globalThis.alert = message => { throw new Error(message) }
  try {
    for (const category of ['Shirt', "Men's Kurta", 'Top', 'Dress', 'Kurti']) {
      const ui = inventoryFixture()
      ui.click('Add Item'); ui.click('Standalone item')
      ui.render().find(node => node.type === ui.Select).props.onChange(category)
      ui.change('Inventory item name', `${category} stock`)
      const selling = ui.render().find(node => node.type === 'div' && node.props.children?.some?.(child => child?.type === 'label' && text(child).includes('Selling')))
      nodes(selling).find(node => node.type === 'input').props.onChange({ target: { value: '800' } })
      ui.change('Opening quantity M', '2')
      ui.change('Custom opening size', '38'); ui.click('Add size')
      ui.change('Opening quantity 38', '1')
      await ui.click('Add Item')
      assert.equal(ui.created[0].quantity, 0, 'unapproved stock is not added directly')
      const receipt = ui.render().find(node => node.type === ui.Receipt)
      assert.deepEqual(receipt.props.initialVariants, { M: 2, '38': 1 })
      assert.equal(receipt.props.initialSize, undefined)
      assert.ok(receipt.props.sizes.includes('L'))
      assert.ok(receipt.props.sizes.includes('38'))
    }
  } finally { globalThis.alert = originalAlert }
})

test('transferred numeric clothing sizes show even when the primary breakdown is empty; staff type stays locked', () => {
  const item = { id: 'shirt', name: 'Transferred shirt', itemType: 'Shirt', quantity: 2, stockBreakdown: {}, sizeBreakdown: { '38': 2 }, sellingPrice: 800 }
  for (const isAdmin of [true, false]) {
    const ui = inventoryFixture({ items: [item], isAdmin })
    assert.ok(ui.render().some(node => node.type === 'p' && text(node).includes('38: 2')))
    ui.render().find(node => node.type === 'h4' && text(node) === item.name)
    const card = ui.render().find(node => node.type === 'div' && node.props.onClick && nodes(node).some(child => child.type === 'h4' && text(child) === item.name))
    card.props.onClick()
    ui.click('Edit')
    assert.equal(ui.render().find(node => node.type === ui.Select).props.disabled, !isAdmin)
  }
})

function openStockItem(ui, item) {
  const card = ui.render().find(node => node.type === 'div' && node.props.onClick
    && nodes(node).some(child => child.type === 'h4' && text(child) === item.name))
  assert.ok(card, 'Stock card is visible')
  card.props.onClick()
}

test('standalone BR and FC outfits remove the selected size through the guarded stock operation', async () => {
  const originalFetch = globalThis.fetch
  try {
    for (const storeId of ['br', 'fc']) {
      const item = { id: 'shirt', name: 'Sized shirt', itemType: 'Shirt', quantity: 5, stockBreakdown: { M: 2, L: 3 }, sellingPrice: 800 }
      const calls = []
      globalThis.fetch = async (url, options) => {
        const body = JSON.parse(options.body)
        calls.push({ url, body })
        const result = { quantity: 4, stockBreakdown: { M: 1, L: 3 }, sizeBreakdown: { M: 1, L: 3 } }
        Object.assign(item, result)
        return { ok: true, json: async () => result }
      }
      const ui = inventoryFixture({ items: [item], storeId })
      openStockItem(ui, item)
      ui.change('Stock adjustment size', 'M')
      ui.change('Adjustment quantity', '1')
      await ui.click('−')
      assert.equal(calls.length, 1)
      assert.equal(calls[0].url, '/api/inventory/operations')
      assert.deepEqual(Object.fromEntries(Object.entries(calls[0].body).filter(([key]) => key !== 'operationId')),
        { action: 'remove_variation_stock', productId: 'shirt', locationType: storeId, size: 'M', expectedQuantity: 2, quantity: 1 })
      assert.equal(ui.updated.length, 0, 'never edits aggregate quantity independently')
      assert.equal(item.stockBreakdown.L, 3)
      assert.ok(ui.render().some(node => node.type === 'span' && text(node) === 'M: 1'))
    }
  } finally { globalThis.fetch = originalFetch }
})

test('size removal requires a size, rejects fractions and shortages, and surfaces server conflicts', async () => {
  const originalFetch = globalThis.fetch
  let calls = 0
  globalThis.fetch = async () => { calls++; return { ok: false, json: async () => ({ error: 'Stock changed; refresh before removing' }) } }
  try {
    const item = { id: 'shirt', name: 'Sized shirt', itemType: 'Shirt', quantity: 5, stockBreakdown: { M: 2, L: 3 } }
    const ui = inventoryFixture({ items: [item] })
    openStockItem(ui, item)
    ui.change('Adjustment quantity', '1')
    await ui.click('−')
    assert.ok(ui.render().some(node => node.props?.role === 'alert' && /Choose the size/.test(text(node))))
    ui.change('Stock adjustment size', 'M')
    for (const amount of ['1.5', '3']) {
      ui.change('Adjustment quantity', amount)
      await ui.click('−')
      assert.ok(ui.render().some(node => node.props?.role === 'alert'))
    }
    assert.equal(calls, 0)
    ui.change('Adjustment quantity', '1')
    await ui.click('−')
    assert.equal(calls, 1)
    assert.ok(ui.render().some(node => node.props?.role === 'alert' && /Stock changed/.test(text(node))))
    assert.equal(item.stockBreakdown.M, 2)
    assert.equal(ui.updated.length, 0)
  } finally { globalThis.fetch = originalFetch }
})

test('a single available numeric size is selected despite empty primary data and zero-stock other sizes', async () => {
  const originalFetch = globalThis.fetch
  const calls = []
  globalThis.fetch = async (_url, options) => {
    calls.push(JSON.parse(options.body))
    return { ok: true, json: async () => ({ quantity: 1, stockBreakdown: { '38': 1, '40': 0 }, sizeBreakdown: { '38': 1, '40': 0 } }) }
  }
  try {
    const item = { id: 'shirt', name: 'Numeric shirt', itemType: 'Shirt', quantity: 2, stockBreakdown: {}, sizeBreakdown: { '38': 2, '40': 0 } }
    const ui = inventoryFixture({ items: [item] })
    openStockItem(ui, item)
    const select = ui.render().find(node => node.props?.['aria-label'] === 'Stock adjustment size')
    assert.ok(select)
    assert.equal(select.props.value, '38')
    ui.change('Adjustment quantity', '1')
    await ui.click('−')
    assert.equal(calls[0].size, '38')
    assert.equal(calls[0].expectedQuantity, 2)
    assert.equal(ui.updated.length, 0)
  } finally { globalThis.fetch = originalFetch }
})
