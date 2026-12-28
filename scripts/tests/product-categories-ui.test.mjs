import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const categories = appModule('@/lib/product-categories')
test('product categories preserve explicit online types and physical stock classification', () => {
  assert.equal(categories.productCategory({ type: 'shirt', itemType: 'Other' }), 'Shirt')
  assert.equal(categories.productCategory({ type: 'outfit', productCategory: "Men's Kurta" }), "Men's Kurta")
  assert.equal(categories.productCategory({ type: 'outfit', productCategory: 'Trousers' }), 'Trousers')
  assert.equal(categories.productCategory({ itemType: 'Suit Set' }), 'Suit Set')
  assert.equal(categories.productCategory({ type: 'outfit' }), 'Outfit')
  assert.equal(categories.categoryStockType("Men's Kurta"), 'outfit')
  assert.equal(categories.categoryStockType('Trousers'), 'outfit')
  assert.equal(categories.categoryStockType('Fabric'), 'fabric')
  assert.equal(categories.categoryStockType('Shirt'), 'shirt')
  assert.equal(categories.productCategoryOptions(['Trousers', 'Trousers']).filter(name => name === 'Trousers').length, 1)
})

test('clothing receipts offer new and recorded sizes without treating fabric pieces or accessories as garments', () => {
  for (const name of ["Men's Shirt", "Men's Kurta", 'Tops', 'Dresses', 'Kurtis']) {
    assert.equal(categories.categoryUsesSizes(name), true)
    assert.deepEqual(categories.stockReceiptSizes(name, ['38', 'quantity'], ['S', 'M', 'L']), ['S', 'M', 'L', '38', 'Free size'])
  }
  for (const name of ['Fabric', 'Kurta Piece', 'Blouse Piece', 'Saree', 'Accessories']) {
    assert.equal(categories.categoryUsesSizes(name), false)
    assert.deepEqual(categories.stockReceiptSizes(name, ['quantity'], ['S', 'M', 'L']), ['quantity'])
  }
  assert.deepEqual(categories.stockReceiptSizes('Custom clothing', ['38', '40'], ['M']), ['38', '40'])
})

test('all mounted category pickers refresh after peer changes, focus and hidden-tab recovery', async () => {
  const saved = { fetch: globalThis.fetch, document: globalThis.document, window: globalThis.window }
  const states = [], effects = [], documentEvents = new Map(), windowEvents = new Map()
  let cursor = 0, remote, cleared = false, unsubscribed = false
  let types = ['Shirt']
  globalThis.document = { visibilityState: 'visible', addEventListener: (name, callback) => documentEvents.set(name, callback), removeEventListener: name => documentEvents.delete(name) }
  globalThis.window = { setInterval: () => 1, clearInterval: () => { cleared = true }, addEventListener: (name, callback) => windowEvents.set(name, callback), removeEventListener: name => windowEvents.delete(name) }
  globalThis.fetch = async () => Response.json({ types: types.map(name => ({ name })) })
  const React = {
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    useEffect(callback) { if (!effects.length) effects.push(callback) },
  }
  const module = { exports: {} }
  try {
    const compiled = ts.transpileModule(readFileSync('src/components/ProductCategorySelect.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
    new Function('require', 'module', 'exports', compiled)(name => name === 'react' ? React
      : name === '@/lib/product-type-sync' ? { subscribeProductTypeChanges: callback => { remote = callback; return () => { unsubscribed = true } } }
        : appModule(name) || require(name), module, module.exports)
    const render = () => { cursor = 0; return module.exports.useProductCategories() }
    render()
    const cleanup = effects[0]()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(render().names, ['Shirt'])
    types.push('Custom staff type')
    remote()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(render().names, types)
    globalThis.document.visibilityState = 'hidden'
    types.push('Another type')
    remote()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(render().names.includes('Another type'), false)
    globalThis.document.visibilityState = 'visible'
    documentEvents.get('visibilitychange')()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(render().names, types)
    types.push('Focus type')
    windowEvents.get('focus')()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(render().names, types)
    cleanup()
    assert.equal(cleared && unsubscribed, true)
  } finally { Object.assign(globalThis, saved) }
})

test('product type broadcasts invalidate every local subscriber and remove the shared channel only after the last closes', async () => {
  const savedDocument = globalThis.document
  globalThis.document = { visibilityState: 'visible' }
  let remote, sent, removed = 0, first = 0, second = 0
  const channel = { on(_kind, _event, callback) { remote = callback; return channel }, subscribe() { return channel },
    send: async payload => { sent = payload; return 'ok' } }
  const module = { exports: {} }
  try {
    const compiled = ts.transpileModule(readFileSync('src/lib/product-type-sync.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
    new Function('require', 'module', 'exports', compiled)(() => ({ supabase: { channel: () => channel, removeChannel: async () => { removed++ } } }), module, module.exports)
    const one = module.exports.subscribeProductTypeChanges(() => first++)
    const two = module.exports.subscribeProductTypeChanges(() => second++)
    module.exports.notifyProductTypesChanged()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual([first, second], [1, 1])
    assert.deepEqual(sent, { type: 'broadcast', event: 'changed', payload: {} })
    remote()
    assert.deepEqual([first, second], [2, 2])
    one(); assert.equal(removed, 0)
    two(); assert.equal(removed, 1)
  } finally { globalThis.document = savedDocument }
})

function fixture(canCreate, registered = []) {
  const states = []
  let cursor = 0, selected = 'Shirt'
  const React = {
    useEffect() {},
    useState(initial) { const index = cursor++; if (!(index in states)) states[index] = index === 0 ? registered : initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
  }
  const compiled = ts.transpileModule(readFileSync('src/components/ProductCategorySelect.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => name === 'react' ? React : appModule(name) || require(name), module, module.exports)
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const render = () => { cursor = 0; return nodes(module.exports.default({ value: selected, onChange: value => { selected = value }, canCreate, pieceOnly: true })) }
  return { render, selected: () => selected }
}

test('custom product type creation is owner-only in UI, confirms persisted type, and errors explicitly', async () => {
  assert.ok(!fixture(false).render().some(node => node.type === 'button'))
  const ui = fixture(true)
  assert.ok(ui.render().some(node => node.type === 'option' && node.props.children === "Men's Kurta"))
  assert.ok(!ui.render().some(node => node.type === 'option' && node.props.children === 'Fabric'))
  const original = globalThis.fetch
  const calls = []
  globalThis.fetch = async (_url, options) => {
    calls.push(options)
    return options?.method === 'POST' ? Response.json({ type: { id: 'type', name: 'Trousers' } }) : Response.json({ types: [{ id: 'type', name: 'Trousers' }] })
  }
  try {
    ui.render().find(node => node.type === 'button').props.onClick()
    ui.render().find(node => node.props?.['aria-label'] === 'New product type name').props.onChange({ target: { value: '  Trousers  ' } })
    ui.render().find(node => node.type === 'button' && node.props.children === 'Save product type').props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(JSON.parse(calls[0].body), { name: 'Trousers' })
    assert.equal(ui.selected(), 'Trousers')
    assert.ok(ui.render().some(node => node.type === 'option' && node.props.children === 'Trousers'))
    globalThis.fetch = async () => Response.json({ error: 'Permission denied' }, { status: 403 })
    ui.render().find(node => node.type === 'button').props.onClick()
    ui.render().find(node => node.props?.['aria-label'] === 'New product type name').props.onChange({ target: { value: 'Another type' } })
    ui.render().find(node => node.type === 'button' && node.props.children === 'Save product type').props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(ui.selected(), 'Trousers')
    assert.ok(ui.render().some(node => node.props?.role === 'alert' && node.props.children === 'Permission denied'))
  } finally { globalThis.fetch = original }
})

test('type removal requires explicit confirmation, exposes in-use errors, merges selected types and does not resurrect defaults', async () => {
  let names = ['Fabric', 'Outfit', 'Other', 'Shirt', "Men's Shirt", 'Kurta', "Men's Kurta"]
  const ui = fixture(true, names)
  const savedFetch = globalThis.fetch
  const deletes = []
  globalThis.fetch = async (_url, options) => {
    if (options?.method !== 'DELETE') return Response.json({ types: names.map(name => ({ name })) })
    const body = JSON.parse(options.body)
    deletes.push(body)
    if (!body.replacement) return Response.json({ error: 'Used type: choose a replacement' }, { status: 409 })
    names = names.filter(name => name !== body.name)
    return Response.json({ removed: body.name, replacement: body.replacement })
  }
  const click = label => ui.render().find(node => node.type === 'button' && node.props.children === label).props.onClick()
  const choose = (label, value) => ui.render().find(node => node.props?.['aria-label'] === label).props.onChange({ target: { value } })
  try {
    click('Manage product types')
    const sourceOptions = ui.render().find(node => node.props?.['aria-label'] === 'Type to remove').props.children
    assert.ok(!JSON.stringify(sourceOptions).includes('"Fabric"'))
    choose('Type to remove', 'Shirt')
    click('Review removal')
    assert.equal(deletes.length, 0)
    click('Confirm remove product type')
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(ui.render().some(node => node.props?.role === 'alert' && node.props.children === 'Used type: choose a replacement'))
    assert.equal(ui.selected(), 'Shirt')
    choose('Replace product type with', "Men's Shirt")
    click('Review removal')
    assert.equal(deletes.length, 1)
    click('Confirm remove product type')
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(deletes[1], { name: 'Shirt', replacement: "Men's Shirt" })
    assert.equal(ui.selected(), "Men's Shirt")
    assert.ok(!ui.render().some(node => node.type === 'option' && node.props.children === 'Shirt'))
    assert.ok(ui.render().some(node => node.props?.role === 'status' && String(node.props.children).includes('merged into')))
    assert.deepEqual(categories.productCategoryOptions(['Shirt', 'Kurta'], ['Fabric', "Men's Shirt"]), ['Fabric', "Men's Shirt"])
  } finally { globalThis.fetch = savedFetch }
})

test('Online, BR and FC physical inventory filters expose shirts, mens kurtas and custom types', () => {
  const items = [
    { id: 'shirt', name: 'Cotton shirt', type: 'shirt', itemType: 'Shirt', stockBreakdown: { M: 1 }, atStore: { M: 1 } },
    { id: 'kurta', name: 'Cotton mens kurta', type: 'outfit', productCategory: "Men's Kurta", itemType: "Men's Kurta", stockBreakdown: { M: 1 }, atStore: { M: 1 } },
    { id: 'trousers', name: 'Formal trousers', type: 'outfit', productCategory: 'Trousers', itemType: 'Trousers', stockBreakdown: { M: 1 }, atStore: { M: 1 } },
  ]
  for (const file of ['src/components/Inventory.tsx', 'src/components/fc/FCFabrics.tsx']) {
    const source = readFileSync(file, 'utf8')
    const states = []
    let cursor = 0
    const React = {
      useEffect() {}, useMemo: fn => fn(), useRef: value => ({ current: value }),
      useState(initial) { const index = cursor++; if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    }
    const imports = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
    const overrides = Object.fromEntries(imports.filter(name => !['react', 'lucide-react'].includes(name)).map(name => [name, { __esModule: true, default: () => null }]))
    overrides.react = React
    overrides['@/lib/product-categories'] = categories
    overrides['@/lib/useImageMap'] = { sharedImageCache: new Map(), useImageMap: () => ({}) }
    overrides['./LegacyInventoryReview'] = { useLegacyInventory: () => ({ items: null, error: '', retry() {} }), legacyItemMatches: () => false }
    overrides['@/lib/offline-colour-stock'] = { stockBreakdownOf: item => item.stockBreakdown || item.sizeBreakdown || {}, stockNameSuggestions: () => [], colourStockEntries: rows => rows.map(item => ({ kind: 'item', item })), colourStockTotals: () => ({}) }
    for (const name of ['./ProductCategorySelect', '../ProductCategorySelect']) overrides[name] = { __esModule: true, default: () => null, useProductCategories: () => ({ names: categories.productCategoryOptions(['Trousers']), error: '' }) }
    overrides['../InvoicePicker'] = { __esModule: true, default: () => null, InvoicePickerProvider: ({ children }) => children }
    const module = { exports: {} }
    const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
    new Function('require', 'module', 'exports', compiled)(name => overrides[name] || require(name), module, module.exports)
    const props = file.includes('/fc/') ? { fabrics: items.map(item => ({ ...item, quantity: 1 })), onlineOutfits: items, storeId: 'br', isAdmin: true } : { inventoryItems: items }
    const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
    const text = node => node == null ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
    const render = () => {
      cursor = 0
      const root = module.exports.default(props)
      return nodes(file.includes('/fc/') ? root.props.children.type(root.props.children.props) : root)
    }
    for (const label of ['Shirt', "Men's Kurta", 'Trousers']) {
      const button = render().find(node => node.type === 'button' && text(node).includes(label))
      assert.ok(button, `${file}: ${label} filter`)
      button.props.onClick()
      const titles = render().filter(node => node.type === 'h4').map(text)
      const expected = items.find(item => categories.productCategory(item) === label).name
      assert.deepEqual(titles, [expected], `${file}: filter ${label} must retain the right shared product`)
    }
  }
})

test('online Add Item saves mens kurta and custom semantic categories without changing piece stock type', async () => {
  const source = readFileSync('src/components/AddItem.tsx', 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const states = [], rows = []
  let cursor = 0
  const React = {
    useRef: value => ({ current: value }),
    useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
  }
  const Select = () => null
  const overrides = {
    react: React,
    './ProductCategorySelect': { __esModule: true, default: Select },
    '@/lib/product-categories': categories,
    '@/lib/supabase': { supabase: { from: () => ({ insert: async records => { rows.push(...records); return { error: null } } }) } },
    '@/lib/utils': { STOCK_BREAKDOWN_TEMPLATE: {}, SIZE_ORDER: [], generatePlaceholderImage: () => 'placeholder', parsePrice: value => Number(value || 0) },
    '@/lib/skuBarcode': { generateSKU: () => 'TEST' },
    '@/lib/notificationLogger': { logInventoryAdded: async () => {} },
    '@/lib/barcode-identity': { requireBarcodeSchema: async () => {} },
    '@/lib/create-uuid': { createUuid: () => 'id' },
    '@/components/PhysicalLabelsModal': {},
    '@/components/InvoicePicker': { __esModule: true, default: () => null, invoicePayload: () => ({ payload: {} }) },
  }
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || require(name), module, module.exports)
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const render = () => { cursor = 0; return nodes(module.exports.default({ userProfile: { name: 'Admin', role: 'admin' } })) }
  for (const category of ["Men's Kurta", 'Trousers']) {
    const selector = render().find(node => node.type === Select)
    assert.equal(selector.props.canCreate, true)
    selector.props.onChange(category)
    states[2] = { ...states[2], name: 'Test product', sellingPrice: '500' }
    await render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.equal(rows.at(-1).productCategory, category)
    assert.equal(rows.at(-1).type, 'outfit')
    assert.deepEqual(rows.at(-1).stockBreakdown, {})
  }
})

test('Online editing exposes shared type creation only when permitted and saves the exact type without stock changes', async () => {
  const file = 'src/components/Inventory.tsx'
  const source = readFileSync(file, 'utf8')
  const imports = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX).statements
    .filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  for (const permitted of [false, true]) {
    const states = [], writes = []
    let cursor = 0, mounted = false, refreshed = false, closed = false
    const React = {
      useRef: value => ({ current: value }),
      useEffect(callback) { if (!mounted) callback() },
      useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    }
    const Select = () => null
    const overrides = Object.fromEntries(imports.filter(name => !['react', 'lucide-react'].includes(name))
      .map(name => [name, { __esModule: true, default: () => null }]))
    overrides.react = React
    overrides['./ProductCategorySelect'] = { __esModule: true, default: Select }
    overrides['@/lib/product-categories'] = categories
    overrides['@/lib/useImageMap'] = { sharedImageCache: new Map(), useImageMap: () => ({}) }
    overrides['@/lib/utils'] = { SIZE_ORDER: ['M', '38'], STOCK_BREAKDOWN_TEMPLATE: {} }
    overrides['@/lib/supabase'] = { supabase: { from: table => ({ update: data => ({ eq: async (key, id) => { writes.push({ table, data, key, id }); return { error: null } } }) }) } }
    const module = { exports: {} }
    new Function('require', 'module', 'exports', `${compiled}\nmodule.exports.EditItemModal = EditItemModal;`)(name => overrides[name] || require(name), module, module.exports)
    const item = { id: 'existing-online', type: 'outfit', name: 'Existing garment', productCategory: "Men's Shirt", stockBreakdown: { M: 2, 38: 1 }, sellingPrice: 1200 }
    const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
    const render = () => {
      cursor = 0
      const result = nodes(module.exports.EditItemModal({ item, inventoryItems: [item], canCreateProductTypes: permitted,
        onDataChanged: async () => { refreshed = true }, onClose: () => { closed = true } }))
      mounted = true
      return result
    }
    render()
    assert.deepEqual(render().find(node => node.type === 'h3').props.children, ['Edit ', "Men's Shirt"])
    const selector = render().find(node => node.type === Select)
    assert.equal(selector.props.canCreate, permitted)
    assert.equal(selector.props.pieceOnly, true)
    assert.equal(selector.props.disabled, false)
    selector.props.onChange('Trousers')
    await render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.equal(writes.length, 1)
    assert.equal(writes[0].data.productCategory, 'Trousers')
    assert.equal(writes[0].data.type, 'outfit')
    assert.equal(writes[0].id, item.id)
    assert.ok(!('stockBreakdown' in writes[0].data))
    assert.ok(!('currentLength' in writes[0].data))
    assert.deepEqual(item.stockBreakdown, { M: 2, 38: 1 })
    assert.ok(refreshed && closed)
  }
})
