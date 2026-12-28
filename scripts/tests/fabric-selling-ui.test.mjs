import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
const noop = () => null
const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
const text = n => n == null || typeof n === 'boolean' ? '' : typeof n !== 'object' ? String(n) : Array.isArray(n) ? n.map(text).join('') : text(n.props?.children)
function fixture(file, props) {
  const states = [], refs = [], effects = []
  let i = 0, r = 0
  const react = { useState(initial) { const j = i++; if (!(j in states)) states[j] = typeof initial === 'function' ? initial() : initial; return [states[j], next => { states[j] = typeof next === 'function' ? next(states[j]) : next }] },
    useRef(initial) { return refs[r++] ||= { current: initial } }, useEffect(fn) { effects.push(fn) } }
  const source = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', source)(name => ({
    react, '@/lib/utils': { SIZE_ORDER: [] }, '@/lib/scan-sale-handoff': {}, '@/lib/offline-bill': {},
    './CheckoutCustomerFields': { default: noop }, './DiscountCheckout': { default: noop },
    '../BarcodeScanListener': { default: noop }, '../BarcodeScanner': { default: noop }, './ReadymadeBill': { default: noop },
    './MeasurementImageReader': { default: noop }, './CheckoutBatchScanner': { default: noop }, './StitchingSetupCard': { default: noop },
    './BarcodeScanner': { default: noop }, './PhysicalLabelsModal': { default: noop },
    './FabricSellingSettings': { default: noop },
    '../StockPriceGuidance': { __esModule: true, default: noop }, './StockPriceGuidance': { __esModule: true, default: noop },
    './ScanThumb': { default: noop }, './InvoicePicker': { default: noop, invoicePayload: () => ({ payload: {} }) },
  }[name] || appModule(name) || require(name)), module, module.exports)
  const render = () => { i = 0; r = 0; effects.length = 0; return nodes(module.exports.default(props)) }
  return { render, effects, control: label => render().find(n => n.props?.['aria-label'] === label),
    button: label => render().find(n => n.type === 'button' && text(n).startsWith(label)) }
}
const settle = () => new Promise(resolve => setImmediate(resolve))

function orderScan(stock) {
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', {
    stock, storeId: 'fc', prices: {}, customers: [], canManualDiscount: false, onSaved: noop, onClose: noop,
  })
  ui.button('Batch scan stock').props.onClick()
  return { ...ui, scan: code => ui.render().find(node => typeof node.props?.onScan === 'function' && typeof node.props?.onClose === 'function').props.onScan(code) }
}

test('stocked SKU scans add the named product, use its current price and retain real labels in mixed batches', async context => {
  const stock = [{ id: 'local', sourceFabricId: 'online', name: 'Kurta', itemType: 'Kurta', sellingPrice: 1000, quantity: 3, stockBreakdown: { M: 3 } }]
  const ui = orderScan(stock)
  context.mock.method(globalThis, 'fetch', async url => {
    const code = new URL(url, 'http://localhost').searchParams.get('barcode')
    return Response.json(code.startsWith('SKU') ? { kind: 'location_item', location: 'fc', stockId: 'fc_fab:local', item: { id: 'local', sellingPrice: 1150 } }
      : { kind: 'physical_unit', unit: { barcode: code, product_id: 'original-branch', stockId: 'fc_fab:local', sellingPrice: 1150,
        location_type: code === 'OTHER-STORE' ? 'br' : 'fc', status: 'available', unit_type: 'outfit', size: 'M', current_quantity: 1 } })
  })
  await ui.scan('SKU')
  assert.equal(ui.control('Quantity Kurta').props.value, 1)
  assert.ok(ui.render().some(node => text(node).includes('1,150')))
  await ui.scan('PHYSICAL')
  assert.equal(ui.control('Quantity Kurta').props.value, 2)
  await assert.rejects(ui.scan('PHYSICAL'), /already in this bill/)
  await assert.rejects(ui.scan('OTHER-STORE'), /not available/)
  await ui.scan('SKU-SECOND')
  await assert.rejects(ui.scan('SKU-THIRD'), /exceed available stock/)
  assert.equal(ui.control('Quantity Kurta').props.value, 3)
})

test('a generic SKU with multiple sizes asks for the size instead of reporting an unavailable label', async context => {
  const ui = orderScan([{ id: 'local', sourceFabricId: 'online', name: 'Sized Kurta', itemType: 'Kurta', sellingPrice: 1000, quantity: 2, stockBreakdown: { M: 1, L: 1 } }])
  context.mock.method(globalThis, 'fetch', async () => Response.json({ kind: 'product', stockId: 'fc_fab:local', item: { id: 'online', sellingPrice: 1150 } }))
  await assert.rejects(ui.scan('SKU'), /Choose a size.*Sized Kurta/)
  assert.equal(ui.control('Quantity Sized Kurta'), undefined)
  ui.button('L · 1').props.onClick()
  assert.equal(ui.control('Quantity Sized Kurta').props.value, 1)
  assert.ok(ui.render().some(node => text(node).includes('1,150')), 'the size choice must retain the fresh scanned price')
})

test('a generic SKU with an unset price cannot bill the cached price after choosing a size', async context => {
  const ui = orderScan([{ id: 'local', name: 'Sized Kurta', itemType: 'Kurta', sellingPrice: 1000, quantity: 2, stockBreakdown: { M: 1, L: 1 } }])
  context.mock.method(globalThis, 'fetch', async () => Response.json({ kind: 'location_item', location: 'fc', stockId: 'fc_fab:local', item: { id: 'local', sellingPrice: null } }))
  await assert.rejects(ui.scan('SKU'), /selling price/)
  ui.button('L · 1').props.onClick()
  assert.equal(ui.control('Quantity Sized Kurta'), undefined)
})

test('physical order scans use current-store stock IDs and never use a cached price when the saved price is unset', async context => {
  const ui = orderScan([{ id: 'local', sourceFabricId: 'online', name: 'Kurta', itemType: 'Kurta', sellingPrice: 1000, quantity: 2, stockBreakdown: { M: 2 } }])
  let price = 1150
  context.mock.method(globalThis, 'fetch', async url => Response.json({ kind: 'physical_unit', unit: {
    barcode: new URL(url, 'http://localhost').searchParams.get('barcode'), product_id: 'original-branch', stockId: 'fc_fab:local',
    sellingPrice: price, location_type: 'fc', status: 'available', unit_type: 'outfit', size: 'M', current_quantity: 1,
  } }))
  await ui.scan('FIRST')
  assert.equal(ui.control('Quantity Kurta').props.value, 1)
  price = null
  await assert.rejects(ui.scan('SECOND'), /selling price/)
  assert.equal(ui.control('Quantity Kurta').props.value, 1)
})

test('fabric transfer dialog scans two 2.5 m pieces, explains shortages and sends exactly 5 m once complete', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const writes = [], completed = []
  global.fetch = async (url, options) => {
    if (options?.method === 'POST') {
      writes.push(JSON.parse(options.body))
      return Response.json({ units: writes[0].barcodes.map(barcode => ({ barcode, item_name: 'Cotton' })) })
    }
    const barcode = new URL(url, 'http://localhost').searchParams.get('barcode')
    return Response.json({ kind: 'physical_unit', unit: { barcode, product_id: 'fabric', current_quantity: 2.5,
      unit_type: 'fabric_cut', location_type: barcode === 'WRONG-STORE' ? 'br' : 'online', status: 'available',
      metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } } })
  }
  const ui = fixture('src/components/StockTransferDialog.tsx', { destination: { type: 'br', name: 'BR' },
    expectedItems: [{ productId: 'fabric', quantity: 5, fabric: true, locationType: 'online' }], reason: 'Store replenishment',
    onClose: noop, onComplete: () => completed.push(true) })
  ui.button('Scan transfer items').props.onClick()
  const scan = barcode => ui.render().find(n => typeof n.props?.onScanned === 'function').props.onScanned(barcode)
  assert.equal(await scan('WRONG-STORE'), false)
  assert.equal(await scan('ONE'), true)
  assert.equal(await scan('ONE'), false)
  await ui.button('Send 1 scanned units').props.onClick()
  assert.equal(writes.length, 0)
  assert.ok(ui.render().some(n => n.props?.role === 'alert' && text(n).includes('2.5 m more needed')))
  assert.equal(await scan('TWO'), true)
  assert.ok(ui.render().some(n => text(n) === 'Send 2.5 m · 0 m stays at source'))
  await ui.button('Send 2 scanned units').props.onClick()
  await settle()
  assert.equal(writes.length, 1)
  assert.deepEqual(writes[0].barcodes, ['ONE', 'TWO'])
  assert.deepEqual(writes[0].quantities, { ONE: 2.5, TWO: 2.5 })
  assert.equal(writes[0].locationType, 'br')
  assert.equal(completed.length, 1)
})
test('fabric transfer dialog previews and submits a 2.5 m partial cut without changing the source roll in the browser', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const writes = []
  const unit = { barcode: 'ROLL', product_id: 'fabric', current_quantity: 5, unit_type: 'fabric_roll',
    location_type: 'online', status: 'available', metadata: { fabricSellingMode: 'metre' } }
  global.fetch = async (url, options) => {
    if (options?.method === 'POST') { writes.push(JSON.parse(options.body)); return Response.json({ units: [{ barcode: 'NEW-CUT', item_name: 'Cotton' }] }) }
    return Response.json({ kind: 'physical_unit', unit })
  }
  const ui = fixture('src/components/StockTransferDialog.tsx', { destination: { type: 'fc', name: 'FC' },
    expectedItems: [{ productId: 'fabric', quantity: 2.5, fabric: true, locationType: 'online' }], reason: 'Store replenishment', onClose: noop, onComplete: noop })
  ui.button('Scan transfer items').props.onClick()
  await ui.render().find(n => typeof n.props?.onScanned === 'function').props.onScanned('ROLL')
  assert.ok(ui.render().some(n => text(n) === 'Send 2.5 m · 2.5 m stays at source'))
  await ui.button('Send 1 scanned units').props.onClick()
  await settle()
  assert.deepEqual(writes[0].quantities, { ROLL: 2.5 })
  assert.equal(unit.current_quantity, 5)
})
test('single-barcode transfers explain a fixed-piece cut restriction but allow measured roll transfers', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  for (const mode of ['fixed', 'metre']) {
    const writes = []
    const unit = { barcode: 'ROLL', product_id: 'fabric', current_quantity: 5, unit_type: mode === 'fixed' ? 'fabric_cut' : 'fabric_roll',
      location_type: 'online', status: 'available', metadata: { fabricSellingMode: mode, ...(mode === 'fixed' ? { fabricSellingLength: 5 } : {}) } }
    global.fetch = async (url, options) => {
      if (options?.method === 'POST') { writes.push(JSON.parse(options.body)); return Response.json({ units: [{ ...unit, barcode: 'NEW-CUT', current_quantity: 2.5 }] }) }
      if (url.startsWith('/api/auth/session')) return Response.json({ user: { role: 'admin' } })
      if (url.startsWith('/api/barcode/lookup')) return Response.json({ unit })
      return Response.json({ product: { type: 'fabric' }, units: [unit] })
    }
    const ui = fixture('src/components/StockScanResult.tsx', { unit, productId: 'fabric', initialAction: 'send',
      defaultDestination: 'br', initialQuantity: '2.5', onClose: noop })
    ui.render(); ui.effects.forEach(effect => effect()); await settle()
    await ui.button('Confirm stock action').props.onClick(); await settle()
    if (mode === 'fixed') {
      assert.equal(writes.length, 0)
      assert.ok(ui.render().some(n => text(n).includes('change a piece to By metre')))
    } else {
      assert.equal(writes.length, 1)
      assert.equal(writes[0].quantity, 2.5)
      assert.deepEqual(writes[0].barcodes, ['ROLL'])
    }
  }
})
test('fabric printing offers two choices and prepares fixed 5 m stock as three 2.5 m labels with one print action', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const writes = [], printed = [], seen = []
  const unit = { barcode: 'FIVE', product_id: 'fabric', item_name: 'Cotton', unit_type: 'fabric_cut', current_quantity: 5,
    location_type: 'br', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 5 } }
  const matching = { ...unit, barcode: 'MATCHING', current_quantity: 2.5, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } }
  global.fetch = async (url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: [] })
    const body = JSON.parse(options.body); writes.push(body)
    if (body.action === 'default') return Response.json({ profile: { product_id: body.productId, mode: body.mode, length: body.length, revision: 1 } })
    if (body.action === 'unit') return Response.json({ units: [{ ...unit, unit_type: 'fabric_roll', updated_at: 'converted', metadata: { fabricSellingMode: 'metre' } }] })
    return Response.json({ units: ['ONE', 'TWO'].map(barcode => ({ ...matching, barcode })), remaining: 0 })
  }
  const ui = fixture('src/components/FabricSellingSettings.tsx', { products: [{ id: 'fabric', name: 'Cotton', sellingPrice: 400 }], units: [unit, matching, { ...unit, barcode: 'ONLINE', location_type: 'online' }],
    storeId: 'br', onProfiles: profiles => seen.push(profiles), onChanged: async () => {}, onLabels: units => printed.push(units), onRegisterMissing: async () => [] })
  ui.render(); ui.effects[0](); await settle()
  ui.button('2.5 m pieces').props.onClick()
  assert.ok(ui.render().some(n => text(n) === 'Rs 1,000 / 2.5 m'))
  assert.equal(ui.button('Save default'), undefined)
  assert.equal(ui.button('Change to by metre'), undefined)
  await ui.button('Print labels').props.onClick(); await settle()
  assert.deepEqual(writes.map(write => write.action), ['default', 'unit', 'split'])
  assert.equal(writes[0].length, 2.5)
  assert.equal(writes[0].expectedRevision, 0)
  assert.equal(writes[2].expectedUpdatedAt, 'converted')
  assert.equal(seen.at(-1)[0].length, 2.5)
  assert.deepEqual(printed[0].map(unit => unit.barcode), ['ONE', 'TWO', 'MATCHING'])
  assert.equal(printed[0].reduce((total, unit) => total + unit.current_quantity, 0), 7.5)
})
test('printing retries a lost split response with the same request ID and no repeated conversion or registration', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const writes = [], printed = []
  let registrations = 0, split = null
  const unit = { barcode: 'FIVE', product_id: 'fabric', item_name: 'Cotton', unit_type: 'fabric_cut', current_quantity: 5,
    location_type: 'online', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 5 } }
  global.fetch = async (url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: [] })
    const body = JSON.parse(options.body); writes.push(body)
    if (body.action === 'default') return Response.json({ profile: { product_id: 'fabric', mode: 'fixed', length: 2.5, revision: 1 } })
    if (body.action === 'unit') return Response.json({ units: [{ ...unit, unit_type: 'fabric_roll', updated_at: 'converted', metadata: { fabricSellingMode: 'metre' } }] })
    if (!split) { split = body; throw new Error('Connection interrupted after saving') }
    assert.deepEqual(body, split)
    return Response.json({ units: ['ONE', 'TWO'].map(barcode => ({ ...unit, barcode, current_quantity: 2.5, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } })), remaining: 0 })
  }
  const ui = fixture('src/components/FabricSellingSettings.tsx', { products: [{ id: 'fabric', name: 'Cotton', sellingPrice: 400 }], units: [unit],
    storeId: 'online', onProfiles: noop, onChanged: async () => {}, onLabels: units => printed.push(units),
    onRegisterMissing: async () => { registrations++; return [] } })
  ui.render(); ui.effects[0](); await settle()
  ui.button('2.5 m pieces').props.onClick()
  await ui.button('Print labels').props.onClick(); await settle()
  assert.equal(printed.length, 0)
  assert.ok(ui.render().some(n => n.props?.role === 'alert' && text(n).includes('Connection interrupted')))
  await ui.button('Retry printing labels').props.onClick(); await settle()
  assert.deepEqual(writes.map(write => write.action), ['default', 'unit', 'split', 'split'])
  assert.equal(registrations, 1)
  assert.equal(printed[0].length, 2)
})
test('by-metre printing updates the existing fixed barcode automatically without splitting stock', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const writes = [], printed = []
  const unit = { barcode: 'FIVE', product_id: 'fabric', item_name: 'Cotton', unit_type: 'fabric_cut', current_quantity: 5,
    location_type: 'fc', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 5 } }
  global.fetch = async (url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: [{ product_id: 'fabric', mode: 'fixed', length: 2.5, revision: 3 }] })
    const body = JSON.parse(options.body); writes.push(body)
    if (body.action === 'default') return Response.json({ profile: { product_id: 'fabric', mode: 'metre', length: null, revision: 4 } })
    return Response.json({ units: [{ ...unit, unit_type: 'fabric_roll', metadata: { fabricSellingMode: 'metre' } }] })
  }
  const ui = fixture('src/components/FabricSellingSettings.tsx', { products: [{ id: 'fabric', name: 'Cotton', sellingPrice: 400 }], units: [unit],
    storeId: 'fc', onProfiles: noop, onChanged: async () => {}, onLabels: units => printed.push(units), onRegisterMissing: async () => [] })
  ui.render(); ui.effects[0](); await settle()
  ui.button('By metre').props.onClick()
  assert.ok(ui.render().some(n => text(n) === 'Rs 400 / m'))
  await ui.button('Print labels').props.onClick(); await settle()
  assert.deepEqual(writes.map(write => write.action), ['default', 'unit'])
  assert.equal(writes[0].expectedRevision, 3)
  assert.equal(writes[1].mode, 'metre')
  assert.equal(printed[0][0].barcode, 'FIVE')
  assert.equal(printed[0][0].current_quantity, 5)
})
test('one shared fixed-length choice prints selected fabrics together and skips empty variations', async context => {
  const writes = [], printed = [], registrations = []
  const roll = { barcode: 'ROLL', product_id: 'one', item_name: 'One', unit_type: 'fabric_roll', current_quantity: 5,
    location_type: 'br', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'metre' } }
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: [] })
    const body = JSON.parse(options.body); writes.push(body)
    if (body.action === 'default') return Response.json({ profile: { product_id: body.productId, mode: body.mode, length: body.length, revision: 1 } })
    return Response.json({ units: ['CUT1', 'CUT2'].map(barcode => ({ ...roll, barcode, unit_type: 'fabric_cut', current_quantity: 2.5,
      metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } })), remaining: 0 })
  })
  const ui = fixture('src/components/FabricSellingSettings.tsx', {
    products: [{ id: 'one', name: 'One', sellingPrice: 400, stockQuantity: 5 }, { id: 'two', name: 'Two', sellingPrice: 500, stockQuantity: 2.5 },
      { id: 'empty', name: 'Empty', sellingPrice: 0, stockQuantity: 0 }],
    units: [roll], storeId: 'br', onProfiles: noop, onChanged: async () => {}, onLabels: labels => printed.push(labels),
    onRegisterMissing: async id => { registrations.push(id); return id === 'two' ? [{ ...roll, barcode: 'NEW', product_id: 'two', item_name: 'Two',
      unit_type: 'fabric_cut', current_quantity: 2.5, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } }] : [] },
  })
  ui.render(); ui.effects[0](); await settle()
  ui.button('All 2.5 m pieces').props.onClick()
  await ui.button('Print all fabric labels').props.onClick(); await settle()
  assert.deepEqual(registrations.sort(), ['one', 'two'])
  assert.deepEqual(writes.filter(write => write.productId === 'one').map(write => write.action), ['default', 'split'])
  assert.deepEqual(writes.filter(write => write.productId === 'two').map(write => write.action), ['default'])
  assert.equal(printed.length, 1)
  assert.deepEqual(printed[0].map(unit => unit.barcode), ['CUT1', 'CUT2', 'NEW'])
  assert.ok(ui.render().some(node => node.props?.role === 'status' && text(node).includes('Empty')))
})
test('a bulk retry resumes the interrupted product without repeating completed labels', async context => {
  const writes = [], printed = []
  let interrupted = false
  const units = ['one', 'two'].map(id => ({ barcode: id.toUpperCase(), product_id: id, item_name: id, unit_type: 'fabric_roll',
    current_quantity: 5, location_type: 'br', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'metre' } }))
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: [] })
    const body = JSON.parse(options.body); writes.push(body)
    if (body.action === 'default') return Response.json({ profile: { product_id: body.productId, mode: body.mode, length: body.length, revision: 1 } })
    if (body.productId === 'two' && !interrupted) { interrupted = true; throw new Error('Connection interrupted') }
    return Response.json({ units: [{ ...units.find(unit => unit.product_id === body.productId), barcode: `${body.productId}-cut`, unit_type: 'fabric_cut',
      current_quantity: 2.5, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } }], remaining: 0 })
  })
  const ui = fixture('src/components/FabricSellingSettings.tsx', {
    products: units.map(unit => ({ id: unit.product_id, name: unit.item_name, sellingPrice: 400, stockQuantity: 5 })), units, storeId: 'br',
    onProfiles: noop, onChanged: async () => {}, onLabels: labels => printed.push(labels), onRegisterMissing: async () => [],
  })
  ui.render(); ui.effects[0](); await settle()
  ui.button('All 2.5 m pieces').props.onClick()
  await ui.button('Print all fabric labels').props.onClick(); await settle()
  assert.equal(printed.length, 0)
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('Connection interrupted')))
  await ui.button('Retry printing all labels').props.onClick(); await settle()
  assert.equal(writes.filter(write => write.productId === 'one' && write.action === 'split').length, 1)
  const retries = writes.filter(write => write.productId === 'two' && write.action === 'split')
  assert.equal(retries.length, 2)
  assert.equal(retries[0].requestId, retries[1].requestId)
  assert.deepEqual(printed[0].map(unit => unit.barcode), ['one-cut', 'two-cut'])
})
test('one by-metre choice reuses existing fixed barcodes for every selected fabric', async context => {
  const writes = [], printed = []
  const units = ['one', 'two'].map(id => ({ barcode: id.toUpperCase(), product_id: id, item_name: id, unit_type: 'fabric_cut',
    current_quantity: 2.5, location_type: 'br', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 2.5 } }))
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: units.map(unit => ({ product_id: unit.product_id, mode: 'fixed', length: 2.5, revision: 1 })) })
    const body = JSON.parse(options.body); writes.push(body)
    if (body.action === 'default') return Response.json({ profile: { product_id: body.productId, mode: 'metre', length: null, revision: 2 } })
    return Response.json({ units: [{ ...units.find(unit => unit.product_id === body.productId), unit_type: 'fabric_roll', metadata: { fabricSellingMode: 'metre' } }] })
  })
  const ui = fixture('src/components/FabricSellingSettings.tsx', {
    products: units.map(unit => ({ id: unit.product_id, name: unit.item_name, sellingPrice: 400, stockQuantity: 2.5 })),
    units, storeId: 'br', onProfiles: noop, onChanged: async () => {}, onLabels: labels => printed.push(labels), onRegisterMissing: async () => [],
  })
  ui.render(); ui.effects[0](); await settle()
  await ui.button('Print all fabric labels').props.onClick(); await settle()
  for (const id of ['one', 'two']) assert.deepEqual(writes.filter(write => write.productId === id).map(write => [write.action, write.mode]),
    [['default', 'metre'], ['unit', 'metre']])
  assert.equal(printed.length, 1)
  assert.deepEqual(printed[0].map(unit => unit.barcode), ['ONE', 'TWO'])
})
test('bulk label preparation runs four independent products at once and retains output order', async context => {
  const pending = [], printed = [], busy = []
  const units = Array.from({ length: 8 }, (_, index) => ({ barcode: `CODE-${index}`, product_id: `product-${index}`, item_name: `Product ${index}`,
    unit_type: 'fabric_roll', current_quantity: 1, location_type: 'br', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'metre' } }))
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: [] })
    const body = JSON.parse(options.body)
    return new Promise(resolve => pending.push({ body, resolve }))
  })
  const ui = fixture('src/components/FabricSellingSettings.tsx', {
    products: units.map(unit => ({ id: unit.product_id, name: unit.item_name, sellingPrice: 400, stockQuantity: 1 })),
    units, storeId: 'br', onProfiles: noop, onChanged: async () => {}, onLabels: labels => printed.push(labels),
    onBusyChange: value => busy.push(value), onRegisterMissing: async () => [],
  })
  ui.render(); ui.effects[0](); await settle()
  ui.button('Print all fabric labels').props.onClick()
  await settle()
  assert.equal(pending.length, 4)
  assert.ok(ui.render().some(node => node.props?.role === 'status' && text(node).includes('0 of 8')))
  const finish = requests => requests.forEach(({ body, resolve }) => resolve(Response.json({ profile: { product_id: body.productId, mode: body.mode, length: body.length, revision: 1 } })))
  finish(pending.splice(0))
  await settle()
  assert.equal(pending.length, 4)
  assert.ok(ui.render().some(node => node.props?.role === 'status' && text(node).includes('4 of 8')))
  finish(pending.splice(0))
  await settle()
  assert.deepEqual(printed[0].map(unit => unit.barcode), units.map(unit => unit.barcode))
  assert.deepEqual(busy, [true, false])
})
test('a concurrent failure waits for in-flight work before retry and preserves completed products', async context => {
  const pending = [], calls = [], printed = [], busy = []
  const units = Array.from({ length: 5 }, (_, index) => ({ barcode: `CODE-${index}`, product_id: `product-${index}`, item_name: `Product ${index}`,
    unit_type: 'fabric_roll', current_quantity: 1, location_type: 'br', status: 'available', updated_at: 'before', metadata: { fabricSellingMode: 'metre' } }))
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: [] })
    const body = JSON.parse(options.body); calls.push(body)
    return new Promise(resolve => pending.push({ body, resolve }))
  })
  const ui = fixture('src/components/FabricSellingSettings.tsx', {
    products: units.map(unit => ({ id: unit.product_id, name: unit.item_name, sellingPrice: 400, stockQuantity: 1 })),
    units, storeId: 'br', onProfiles: noop, onChanged: async () => {}, onLabels: labels => printed.push(labels),
    onBusyChange: value => busy.push(value), onRegisterMissing: async () => [],
  })
  const finish = requests => requests.forEach(({ body, resolve }) => resolve(Response.json({ profile: { product_id: body.productId, mode: body.mode, length: body.length, revision: 1 } })))
  ui.render(); ui.effects[0](); await settle()
  ui.button('Print all fabric labels').props.onClick()
  await settle()
  const first = pending.shift()
  first.resolve(Response.json({ error: 'Connection interrupted' }, { status: 409 }))
  await settle()
  assert.equal(calls.length, 4, 'no additional product starts after an error')
  assert.deepEqual(busy, [true], 'retry stays blocked while other writes are in flight')
  assert.equal(printed.length, 0)
  finish(pending.splice(0)); await settle()
  assert.deepEqual(busy, [true, false])
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('Product 0: Connection interrupted')))
  ui.button('Retry printing all labels').props.onClick()
  await settle()
  assert.equal(pending.length, 2)
  const retry = pending.find(request => request.body.productId === first.body.productId)
  assert.equal(retry.body.requestId, first.body.requestId)
  finish(pending.splice(0)); await settle()
  for (const id of ['product-1', 'product-2', 'product-3']) assert.equal(calls.filter(call => call.productId === id).length, 1)
  assert.deepEqual(printed[0].map(unit => unit.barcode), units.map(unit => unit.barcode))
})
test('bulk printing refuses shared stock identities before changing any labels', async context => {
  const writes = []
  context.mock.method(globalThis, 'fetch', async (_url, options) => {
    if (options?.method !== 'POST') return Response.json({ profiles: [] })
    writes.push(options)
    return Response.json({})
  })
  const ui = fixture('src/components/FabricSellingSettings.tsx', {
    products: [{ id: 'one', sourceFabricId: 'shared', name: 'One', sellingPrice: 400 },
      { id: 'two', sourceFabricId: 'shared', name: 'Two', sellingPrice: 400 }],
    units: [], storeId: 'br', onProfiles: noop, onChanged: async () => {}, onLabels: noop, onRegisterMissing: async () => [],
  })
  ui.render(); ui.effects[0](); await settle()
  await ui.button('Print all fabric labels').props.onClick(); await settle()
  assert.equal(writes.length, 0)
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('share a stock identity')))
})
test('fabric-only modal hides extra controls and registers unlabelled 6 m as two pieces plus a metre-priced remainder', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const writes = [], reads = []
  global.fetch = async (url, options) => {
    if (options?.method !== 'POST') { reads.push(url); return Response.json({ units: [] }) }
    const body = JSON.parse(options.body); writes.push(body)
    return Response.json({ registered: body.labels.map(label => ({ barcode: label.barcode, current_quantity: label.originalQuantity, unit_type: label.unitType })) })
  }
  const ui = fixture('src/components/PrintLabelsModal.tsx', { item: { id: 'fabric', name: 'Cotton', type: 'fabric', currentLength: 6 }, onClose: noop })
  ui.render(); ui.effects[0](); await settle()
  assert.equal(new URL(reads[0], 'http://localhost').searchParams.get('includeEvents'), '0')
  assert.equal(ui.button('Create missing labels'), undefined)
  assert.equal(ui.button('Reprint existing labels'), undefined)
  assert.ok(!ui.render().some(node => text(node).includes('New labels per size')))
  const settings = ui.render().find(node => typeof node.props?.onRegisterMissing === 'function')
  const registered = await settings.props.onRegisterMissing('fabric', { product_id: 'fabric', mode: 'fixed', length: 2.5, revision: 1 })
  assert.deepEqual(writes[0].labels.map(label => [label.unitType, label.originalQuantity]), [['fabric_cut', 2.5], ['fabric_cut', 2.5], ['fabric_roll', 1]])
  assert.equal(registered.reduce((total, unit) => total + unit.current_quantity, 0), 6)
})
test('registration retries only the unfinished batch and keeps ambiguous-response barcode IDs', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const writes = []
  let interrupted = false
  global.fetch = async (url, options) => {
    if (options?.method !== 'POST') return Response.json({ units: [] })
    const body = JSON.parse(options.body); writes.push(body)
    if (body.labels.length === 1 && !interrupted) { interrupted = true; throw new Error('Connection interrupted') }
    return Response.json({ registered: body.labels.map(label => ({ barcode: label.barcode, current_quantity: label.originalQuantity, unit_type: label.unitType })) })
  }
  const ui = fixture('src/components/PrintLabelsModal.tsx', { item: { id: 'fabric', name: 'Cotton', type: 'fabric', currentLength: 1251 }, onClose: noop })
  ui.render(); ui.effects[0](); await settle()
  const settings = ui.render().find(node => typeof node.props?.onRegisterMissing === 'function')
  const profile = { product_id: 'fabric', mode: 'fixed', length: 2.5, revision: 1 }
  await assert.rejects(settings.props.onRegisterMissing('fabric', profile), /Connection interrupted/)
  const registered = await settings.props.onRegisterMissing('fabric', profile)
  assert.deepEqual(writes.map(write => write.labels.length), [500, 1, 1])
  assert.deepEqual(writes[1], writes[2])
  assert.equal(registered.length, 501)
  assert.equal(new Set(registered.map(unit => unit.barcode)).size, 501)
  assert.equal(registered.reduce((total, unit) => total + unit.current_quantity, 0), 1251)
})
test('reloading after an ambiguous registration response uses refreshed stock instead of replaying the old label plan', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const writes = []
  let units = []
  global.fetch = async (url, options) => {
    if (options?.method !== 'POST') return Response.json({ units })
    const body = JSON.parse(options.body); writes.push(body)
    units = body.labels.map(label => ({ barcode: label.barcode, product_id: 'fabric', current_quantity: label.originalQuantity,
      unit_type: label.unitType, location_type: 'online', status: 'available' }))
    throw new Error('Response lost after registering')
  }
  const ui = fixture('src/components/PrintLabelsModal.tsx', { item: { id: 'fabric', name: 'Cotton', type: 'fabric', currentLength: 6 }, onClose: noop })
  ui.render(); ui.effects[0](); await settle()
  let settings = ui.render().find(node => typeof node.props?.onRegisterMissing === 'function')
  const profile = { product_id: 'fabric', mode: 'fixed', length: 2.5, revision: 1 }
  await assert.rejects(settings.props.onRegisterMissing('fabric', profile), /Response lost/)
  await settings.props.onChanged()
  settings = ui.render().find(node => typeof node.props?.onRegisterMissing === 'function')
  assert.deepEqual(await settings.props.onRegisterMissing('fabric', profile), [])
  assert.equal(writes.length, 1)
  assert.equal(settings.props.units.length, 3)
})
test('scanner uses fixed piece metres, leaves rolls blank and prevents duplicate labels', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', { stock: [{ id: 'fabric', name: 'Cotton', itemType: 'Fabric', sellingPrice: 400, stockMeters: 10 }],
    customers: [], prices: {}, storeId: 'fc', canManualDiscount: false, onSaved: async () => {}, onClose: noop, billKind: 'product' })
  global.fetch = async url => {
    if (url.startsWith('/api/inventory/fabric-selling')) return Response.json({ profiles: [] })
    const barcode = new URL(url, 'http://localhost').searchParams.get('barcode')
    return Response.json({ kind: 'physical_unit', unit: { barcode, product_id: 'fabric', unit_type: barcode === 'CUT' ? 'fabric_cut' : 'fabric_roll',
      current_quantity: barcode === 'CUT' ? 3 : 7, location_type: 'fc', status: 'available', metadata: {} } })
  }
  ui.button('Batch scan stock').props.onClick()
  const scan = code => ui.render().find(node => typeof node.props?.onScan === 'function' && typeof node.props?.onClose === 'function').props.onScan(code)
  await scan('CUT'); await settle()
  let quantities = ui.render().filter(n => n.props?.['aria-label'] === 'Quantity Cotton')
  assert.equal(quantities.length, 1)
  assert.equal(quantities[0].props.value, 3)
  assert.equal(quantities[0].props.disabled, true)
  await scan('ROLL'); await settle()
  quantities = ui.render().filter(n => n.props?.['aria-label'] === 'Quantity Cotton')
  assert.equal(quantities.length, 2)
  assert.equal(quantities[1].props.value, '')
  assert.equal(quantities[1].props.disabled, false)
  assert.ok(ui.render().some(n => text(n).includes('Enter the actual metres')))
  await assert.rejects(scan('CUT'), /already in this bill/)
  assert.equal(ui.render().filter(n => n.props?.['aria-label'] === 'Quantity Cotton').length, 2)
})
