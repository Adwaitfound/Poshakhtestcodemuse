import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(file, overrides = {}) {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}
const shared = load('src/lib/unified-checkout.ts')
const measurements = load('src/lib/garment-measurements.ts')
const discount = load('src/lib/offline-discounts.ts')
function fixture(customers = [], editOrder) {
  const states = [], refs = [], sellingEffects = []
  let cursor = 0, refCursor = 0, id = 0
  const React = {
    useEffect(fn, dependencies) {
      if (dependencies?.[0] === 'fc' && dependencies.length === 3 && typeof dependencies[1] === 'boolean') sellingEffects.push(fn)
    },
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    useRef(initial) { const i = refCursor++; return refs[i] ||= { current: initial } },
  }
  const noop = () => null
  const CustomerFields = noop, DiscountCheckout = () => null, BatchScanner = () => null
  const { default: Component } = load('src/components/fc/UnifiedCheckout.tsx', {
    react: React,
    '@/lib/create-uuid': { createUuid: () => `fixture-${++id}` },
    '@/lib/utils': { compressImage: async () => 'data:image/jpeg;base64,photo' },
    '@/lib/unified-checkout': shared, '@/lib/garment-measurements': measurements, '@/lib/offline-discounts': discount,
    '@/lib/offline-order-dates': load('src/lib/offline-order-dates.ts'),
    '@/lib/product-categories': load('src/lib/product-categories.ts'),
    '@/lib/offline-bill': { orderReceipt: value => value }, '@/lib/scan-sale-handoff': {},
    './CheckoutCustomerFields': { __esModule: true, default: CustomerFields }, './DiscountCheckout': { __esModule: true, default: DiscountCheckout },
    '../BarcodeScanListener': { __esModule: true, default: noop }, '../BarcodeScanner': { __esModule: true, default: noop },
    '../StockPriceGuidance': { __esModule: true, default: noop },
    './ReadymadeBill': { __esModule: true, default: noop }, './MeasurementImageReader': { __esModule: true, default: noop },
    './CheckoutBatchScanner': { __esModule: true, default: BatchScanner },
    './StitchingSetupCard': { __esModule: true, default: load('src/components/fc/StitchingSetupCard.tsx').default },
  })

  test('saved tailor details show linked purchased material and full fields without losing historical measurements', () => {
    const states = []
    let cursor = 0
    const { default: Component } = load('src/components/fc/UnifiedOrderDetail.tsx', {
      './StitchingQualityChecks': { __esModule: true, default: () => null },
      './TailoringJobProgress': { __esModule: true, default: () => null },
      react: {
        useEffect() {},
        useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
        useRef: initial => ({ current: initial }),
      },
      '@/lib/create-uuid': { createUuid: () => 'fixture' },
      '@/lib/garment-measurements': measurements,
      '@/lib/stitching-quality': load('src/lib/stitching-quality.ts'),
      '@/lib/offline-bill': {}, '@/lib/utils': {},
      './ReadymadeBill': { __esModule: true, default: () => null },
      './MeasurementImageReader': { __esModule: true, default: () => null },
    })
    const props = { order: {
      id: 'order', checkoutRevision: 1, totalBill: 1000, customerName: 'Test',
      items: [{ id: 'black', itemName: 'Black Malai Cotton', qty: 2.5, price: 100, unitType: 'fabric_roll' }],
      garments: [{ id: 'kurta', type: 'Kurta', materialLineId: 'black', fabricName: 'Black Malai Cotton', quantity: 1,
        measurements: { Bust: '36' }, measurementUnit: 'in', measurementsConfirmed: false, serviceCharge: 500, addonCharges: 0 }],
      fulfillment: [{ lineId: 'kurta', status: 'Pending' }],
    }, canCancel: false, onSaved: async () => {}, onClose() {} }
    const tree = Component(props)
    const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
    const fields = nodes(tree)
    assert.ok(fields.some(n => n.props?.['aria-label'] === 'Saved Tuck Point kurta'))
    assert.ok(fields.some(n => n.props?.['aria-label'] === 'Saved Cross Back kurta'))
    assert.ok(fields.some(n => n.props?.['aria-label'] === 'Saved Salwar Length kurta'))
    assert.ok(fields.some(n => n.props?.['aria-label'] === 'Saved Skirt Length kurta'))
    assert.ok(fields.some(n => n.props?.['aria-label'] === 'Saved Fork kurta'))
    assert.equal(fields.find(n => n.props?.['aria-label'] === 'Saved Bust kurta').props.value, '36')
    assert.equal(fields.find(n => n.props?.['aria-label'] === 'Saved units kurta').props.value, 'in')
    const strings = JSON.stringify(tree)
    assert.ok(strings.includes('Black Malai Cotton'))
    assert.ok(strings.includes('2.5 m purchased'))
    const render = () => { cursor = 0; return nodes(Component(props)) }
    const text = n => n == null ? '' : typeof n !== 'object' ? String(n) : Array.isArray(n) ? n.map(text).join('') : text(n.props?.children)
    const click = label => render().find(n => n.type === 'button' && text(n).startsWith(label)).props.onClick()
    assert.equal(render().find(n => n.props?.['aria-label'] === 'Saved stock step').props.hidden, false)
    assert.ok(render().some(n => n.props?.className?.includes('order-detail-reference')))
    assert.equal(render().find(n => n.props?.['aria-label'] === 'Order overview progress').props['aria-valuenow'], 1)
    click('2. Stitching')
    assert.equal(render().find(n => n.props?.['aria-label'] === 'Order overview progress').props['aria-valuenow'], 2)
    assert.equal(render().find(n => n.props?.['aria-label'] === 'Saved stitching step').props.hidden, false)
    render().find(n => n.props?.['aria-label'] === 'Saved Chest kurta').props.onChange({ target: { value: '38' } })
    click('3. Payment')
    assert.equal(render().find(n => n.props?.['aria-label'] === 'Saved payment step').props.hidden, false)
    assert.ok(render().some(n => n.props?.role === 'status' && text(n).includes('Unsaved job changes retained')))
    click('Back')
    assert.equal(render().find(n => n.props?.['aria-label'] === 'Saved Chest kurta').props.value, '38')
  })
  const props = { stock: [
    { id: 'black', name: 'Black Malai Cotton', itemType: 'Fabric', sellingPrice: 100, stockMeters: 10 },
    { id: 'set', name: '3pc suit set', itemType: 'Suit Set', sellingPrice: 1000, quantity: 3 },
  ], customers, prices: { Kurta: { basePrice: 500 } }, storeId: 'fc', canManualDiscount: false, onSaved: async () => {}, onClose() {}, editOrder }
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const render = () => { cursor = 0; refCursor = 0; return nodes(Component(props)) }
  const text = n => n == null ? '' : typeof n !== 'object' ? String(n) : Array.isArray(n) ? n.map(text).join('') : text(n.props?.children)
  const button = (textMatch, index = 0) => render().filter(n => n.type === 'button' && text(n).includes(textMatch))[index]
  const control = prefix => render().find(n => n.props?.['aria-label']?.startsWith(prefix))
  const change = (prefix, value) => render().find(n => n.props?.['aria-label']?.startsWith(prefix) && typeof n.props.onChange === 'function').props.onChange({ target: { value } })
  const ready = async () => {
    render()
    const oldFetch = global.fetch
    global.fetch = async url => {
      assert.equal(url, '/api/inventory/fabric-selling?storeId=fc')
      return Response.json({ profiles: [{ product_id: 'black', mode: 'fixed', length: 2.5, revision: 1 }] })
    }
    try { sellingEffects[0](); await new Promise(resolve => setImmediate(resolve)) }
    finally { global.fetch = oldFetch }
  }
  return { render, button, control, change, ready, CustomerFields, DiscountCheckout, BatchScanner, props }
}

test('saved-order draft retains sold identities, completed-job references and detached customer material', () => {
  const job = { id: 'job', type: 'Kurta', quantity: 1, serviceCharge: 500, addonCharges: 0, dueDate: '2026-12-01',
    measurements: { Bust: '36' }, measurementsConfirmed: true, sentToTailor: { sentAt: '2026-11-01', sentBy: 'Staff' }, status: 'Delivered' }
  const order = { items: [{ id: 'line', stockId: 'fc_fab:black', itemName: 'Fabric', unitType: 'fabric_roll', qty: 2.5, price: 100 }],
    garments: [{ ...job, materialLineId: 'line' }, { ...job, id: 'own', materialLineId: null }] }
  const draft = shared.checkoutOrderDraft(order)
  assert.equal(draft.lines[0].id, 'line')
  assert.equal(draft.lines[0].category, 'Fabric')
  assert.equal(draft.lines[0].jobs[0].status, 'Delivered')
  assert.deepEqual(draft.lines[0].jobs[0].sentToTailor, job.sentToTailor)
  assert.equal(draft.customerJobs[0].id, 'own')
  assert.deepEqual(shared.checkoutStockReductions(order, draft.lines), [])
  assert.equal(shared.checkoutStockReductions(order, [{ ...draft.lines[0], qty: 1 }])[0].removed, 1.5)
  assert.equal(shared.checkoutStockReductions(order, [{ ...draft.lines[0], stockId: 'fc_fab:replacement' }])[0].removed, 2.5)
})

test('received online products bill from physical branch stock using canonical barcode identity', async () => {
  const ui = fixture()
  ui.props.stock = [{ id: 'branch-shirt', sourceFabricId: 'online-shirt', name: 'Received shirt', itemType: 'Shirt', sellingPrice: 500, quantity: 2, stockBreakdown: { M: 2 } }]
  ui.props.onlineStock = [{ id: 'online-shirt', name: 'Online shirt', type: 'shirt', atStore: { M: 2 }, stockBreakdown: { M: 10 } }]
  ui.render().find(node => node.type === ui.CustomerFields).props.onChange({ id: '', name: 'Customer', phone: '', address: '' })
  const previous = globalThis.fetch
  let payload
  globalThis.fetch = async (url, options) => {
    if (url.startsWith('/api/barcode/lookup')) return Response.json({ kind: 'physical_unit', unit: { barcode: 'ORIGINAL-LABEL', product_id: 'online-shirt', location_type: 'fc', status: 'available', unit_type: 'outfit', size: 'M', current_quantity: 1 } })
    payload = JSON.parse(options.body)
    return Response.json({ order: { id: payload.orderId } })
  }
  try {
    ui.button('2. Stock').props.onClick()
    ui.button('Batch scan stock').props.onClick()
    const scanner = ui.render().find(node => node.type === ui.BatchScanner)
    assert.ok(scanner)
    await scanner.props.onScan('ORIGINAL-LABEL')
    ui.button('4. Payment').props.onClick()
    ui.button('Pay & complete').props.onClick({ detail: 0 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(payload.items[0].stockId, 'fc_fab:branch-shirt')
    assert.deepEqual(payload.items[0].barcodes, ['ORIGINAL-LABEL'])
    assert.equal(payload.expectedTotal, 500)
  } finally { globalThis.fetch = previous }
})

test('edited paid bills review and save added stitching without recharging material or losing the discount', async () => {
  const order = { id: 'saved-order', orderNumber: 'BR-test', checkoutRevision: 7, customerName: 'Test customer',
    orderDate: '2026-11-01', advancePaid: 7300, discountTotal: 1300, status: 'Paid',
    items: [{ id: 'line', stockId: 'br_fab:sold', itemName: 'Previously sold material', unitType: 'fabric_roll', qty: 10, price: 860 }],
    garments: [] }
  const ui = fixture([], order)
  ui.props.storeId = 'br'
  const oldFetch = globalThis.fetch
  const requests = []
  globalThis.fetch = async (url, options) => {
    assert.equal(url, '/api/fc/checkout')
    assert.equal(options.method, 'PATCH')
    const payload = JSON.parse(options.body)
    requests.push(payload)
    return Response.json({ order: { ...order, checkoutRevision: 8, garments: payload.garments, totalBill: payload.expectedTotal } })
  }
  try {
    for (const step of ['1. Customer', '2. Stock', '3. Stitching']) {
      ui.button(step).props.onClick()
      assert.ok(ui.button('Save order'), `Save order remains available at ${step}`)
    }
    ui.button('Add stitching / alteration').props.onClick()
    ui.change('Garment fixture-', 'Kurta')
    ui.change('Stitching charge', '700')
    ui.change('Design charge', '100')
    ui.change('Delivery fixture-', '2026-12-01')
    ui.button('4. Payment').props.onClick()
    assert.equal(requests.length, 0, 'Opening review does not apply the correction')
    assert.equal(ui.control('Payment step').props.hidden, false)
    ui.button('Apply order changes').props.onClick()
    assert.equal(requests.length, 0, 'A reason is still required')
    ui.change('Order correction reason', 'Add agreed stitching service')
    ui.button('Apply order changes').props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(requests.length, 1)
    const payload = requests[0]
    assert.equal(payload.expectedTotal, 8100)
    assert.equal(payload.preserveDiscount, true)
    assert.deepEqual(payload.items.map(item => [item.id, item.qty, item.price]), [['line', 10, 860]])
    assert.equal(payload.garments.length, 1)
    assert.equal(payload.garments[0].materialLineId, 'line')
    assert.equal(payload.garments[0].serviceCharge, 700)
    assert.equal(payload.garments[0].addonCharges, 100)
    assert.equal(payload.advancePaid, undefined, 'Adding stitching must not collect another payment')
    const reopened = fixture([], { ...order, garments: payload.garments })
    assert.equal(reopened.control('Stitching charge').props.value, 700)
    assert.equal(reopened.control('Design charge').props.value, 100)
  } finally { globalThis.fetch = oldFetch }
})

test('design Camera attaches captured photos separately from Gallery and sleeve round survives saving and reopening', async () => {
  const order = { id: 'saved-order', orderNumber: 'BR-test', customerName: 'Test', checkoutRevision: 7,
    orderDate: '2026-11-01', advancePaid: 0, items: [],
    garments: [{ id: 'job', type: 'Kurta', quantity: 1, serviceCharge: 700, addonCharges: 0, dueDate: '2026-12-01',
      measurements: { 'Sleeve Length': '18' }, measurementUnit: 'in', measurementsConfirmed: false,
      designPhotos: [], measurementPhotos: [], addons: [], instructions: '' }] }
  const ui = fixture([], order)
  ui.button('3. Stitching').props.onClick()
  ui.control('Stitching Kurta').props.onToggle({ currentTarget: { open: true } })
  ui.render().find(n => n.props?.title === 'Design' && n.props?.onToggle).props.onToggle()
  const cameras = ui.render().filter(n => n.props?.compact && typeof n.props?.onCapture === 'function')
  const camera = cameras.find(n => n.props.label === 'design reference job')
  assert.ok(camera, 'Design uses the live-camera component rather than a capture file input')
  assert.equal(camera.props.disabled, false)
  assert.equal(ui.control('designPhotos Camera'), undefined)
  const gallery = ui.control('designPhotos Gallery')
  assert.equal(gallery.props.capture, undefined)
  assert.equal(gallery.props.multiple, true)
  camera.props.onCapture('data:image/jpeg;base64,camera')
  await new Promise(resolve => setImmediate(resolve))
  ui.control('designPhotos Gallery').props.onChange({ target: { files: [{}], value: 'gallery' } })
  await new Promise(resolve => setImmediate(resolve))
  ui.change('Sleeve Round job', '12.5')
  ui.change('Order correction reason', 'Add sleeve round and design photos')
  ui.button('4. Payment').props.onClick()
  assert.equal(ui.render().find(n => n.props?.label === 'design reference job').props.disabled, true, 'Leaving Stitching stops the camera')
  const oldFetch = globalThis.fetch
  let payload
  globalThis.fetch = async (_url, options) => {
    payload = JSON.parse(options.body)
    return Response.json({ order: { ...order, garments: payload.garments } })
  }
  try {
    ui.button('Apply order changes').props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    assert.deepEqual(payload.garments[0].designPhotos, ['data:image/jpeg;base64,camera', 'data:image/jpeg;base64,photo'])
    assert.equal(payload.garments[0].measurements['Sleeve Round'], '12.5')
    assert.equal(payload.garments[0].measurements['Sleeve Length'], '18')
    const reopened = fixture([], { ...order, garments: payload.garments })
    assert.equal(reopened.control('Sleeve Round job').props.value, '12.5')
  } finally { globalThis.fetch = oldFetch }
})

test('full order editor prefills references, submits PATCH and requires correction/refund confirmation', async () => {
  const order = { id: 'saved-order', customerId: 'saved-customer', address: 'Original address', orderDate: '2026-10-30', orderNumber: 'FC-1', checkoutRevision: 7, customerName: 'Original', phone: '9876543210',
    advancePaid: 750, status: 'Delivered', items: [{ id: 'line', stockId: 'fc_fab:black', itemName: 'Black Malai Cotton',
      unitType: 'fabric_roll', qty: 2.5, price: 100, barcodes: ['SOLD-LABEL'] }],
    garments: [{ id: 'job', materialLineId: 'line', type: 'Kurta', quantity: 1, serviceCharge: 500, addonCharges: 0,
      dueDate: '2026-12-01', measurements: { Bust: '36' }, measurementUnit: 'in', measurementsConfirmed: true,
      designPhotos: ['design'], measurementPhotos: [], addons: [], instructions: 'Original design',
      sentToTailor: { sentAt: '2026-11-01', sentBy: 'Staff' } }] }
  const ui = fixture([], order)
  assert.ok(ui.render().some(n => n.props?.className?.includes('checkout-compact')))
  assert.equal(ui.control('Edit progress').props['aria-valuemax'], 4)
  assert.ok(ui.button('3. Stitching'))
  const customerFields = ui.render().find(n => n.type === ui.CustomerFields)
  assert.equal(customerFields.props.address, 'Original address')
  customerFields.props.onChange({ name: order.customerName, phone: order.phone, id: order.customerId, address: 'Corrected address' })
  assert.equal(ui.control('Unit price Black').props.value, 100)
  assert.equal(ui.control('Billing advance'), undefined)
  assert.equal(ui.control('Billing order date').props.value, '2026-10-30')
  ui.change('Billing order date', '2026-10-29')
  ui.change('Unit price Black', 80)
  ui.change('Quantity Black', 2)
  ui.change('Order correction reason', 'Correct agreed pricing and fabric length')
  ui.button('4. Payment').props.onClick()
  const oldFetch = globalThis.fetch
  let payload
  globalThis.fetch = async (_url, options) => {
    assert.equal(options.method, 'PATCH')
    payload = JSON.parse(options.body)
    return { ok: true, json: async () => ({ order: { ...order, totalBill: 660, advancePaid: 660 } }) }
  }
  try {
    await ui.button('Apply order changes').props.onClick()
    assert.equal(payload, undefined)
    assert.ok(ui.render().some(n => n.props?.role === 'alert'))
    const refundLabel = ui.render().find(n => n.type === 'label' && JSON.stringify(n.props.children).includes('I have refunded'))
    const confirmation = refundLabel?.props.children.find(n => n?.type === 'input')
    assert.ok(confirmation)
    confirmation.props.onChange({ target: { checked: true } })
    await ui.button('Apply order changes').props.onClick()
    assert.equal(payload.action, 'edit')
    assert.equal(payload.orderId, order.id)
    assert.equal(payload.expectedRevision, 7)
    assert.equal(payload.orderDate, '2026-10-29')
    assert.equal(payload.createdAt, undefined)
    assert.equal(payload.address, 'Corrected address')
    assert.equal(payload.customerId, order.customerId)
    assert.deepEqual(payload.garments[0].measurements, order.garments[0].measurements)
    assert.equal(payload.items[0].price, 80)
    assert.deepEqual(payload.physicallyReturnedLineIds, [])
    assert.equal(payload.refundConfirmed, true)
    assert.equal(payload.garments[0].id, 'job')
    assert.deepEqual(payload.garments[0].sentToTailor, order.garments[0].sentToTailor)
    assert.equal(payload.garments[0].materialLineId, 'line')
  } finally { globalThis.fetch = oldFetch }
})

test('unrelated corrections retain original discounts and do not require sold stock to remain available', async () => {
  const order = { id: 'saved-order', createdAt: '2026-11-01T12:00:00Z', orderNumber: 'FC-2', checkoutRevision: 2, customerName: 'Original', advancePaid: 0,
    discountTotal: 50, discount: { offer: { code: 'OLD-OFFER' }, offerAmount: 50 },
    items: [{ id: 'line', stockId: 'fc_fab:removed-from-catalog', itemName: 'Sold fabric', qty: 2, price: 100, unitType: 'fabric_roll' }],
    garments: [] }
  const ui = fixture([], order)
  ui.change('Order correction reason', 'Correct customer contact only')
  ui.render().find(n => n.type === ui.CustomerFields).props.onChange({ name: 'Correct customer', phone: '9999999999', address: '', id: '' })
  ui.button('4. Payment').props.onClick()
  const oldFetch = globalThis.fetch
  let payload
  globalThis.fetch = async (_url, options) => {
    payload = JSON.parse(options.body)
    return { ok: true, json: async () => ({ order: { ...order, totalBill: 150 } }) }
  }
  try {
    await ui.button('Apply order changes').props.onClick()
    assert.equal(payload.customerName, 'Correct customer')
    assert.equal(payload.preserveDiscount, true)
    assert.equal(payload.discountSelection, undefined)
    assert.equal(payload.expectedTotal, 150)
    assert.equal(payload.items[0].stockId, 'fc_fab:removed-from-catalog')
    assert.deepEqual(payload.physicallyReturnedLineIds, [])
  } finally { globalThis.fetch = oldFetch }
})

test('billing UI links purchased material, uploads design, captures full measurements and submits exactly one job', async () => {
  const ui = fixture()
  await ui.ready()
  ui.render().find(n => n.type === ui.CustomerFields).props.onChange({ name: 'Test customer', phone: '', address: '  Test street\nPune 411001  ', id: '' })
  ui.button('Add fabric').props.onClick()
  ui.button('Add item').props.onClick()
  ui.button('Add stitching / alteration').props.onClick()
  ui.change('Garment ', 'Kurta')
  ui.change('Delivery ', '2026-12-01')
  ui.change('Chest ', '38')
  assert.ok(ui.control('Salwar Length '))
  assert.ok(ui.control('Skirt Length '))
  assert.ok(ui.control('Fork '))
  ui.change('Garment ', 'Blouse')
  assert.equal(ui.control('Chest ').props.value, '38')
  assert.ok(ui.control('Trouser Length '))
  ui.change('Garment ', 'Kurta')
  ui.change('Measurement units ', 'cm')
  ui.change('Instructions ', 'Round neck, full sleeves')
  ui.control('designPhotos Gallery ').props.onChange({ target: { files: [{}], value: 'photo' } })
  await new Promise(resolve => setImmediate(resolve))
  const drawing = ui.render().find(n => n.type?.name === 'MeasurementDrawing')
  assert.ok(drawing)
  const book = { version: 1, background: 'lined', strokes: [{ color: '#111827', width: 4, points: [[20, 30]] }], images: [] }
  drawing.props.onSave(book)
  const selector = ui.control('Stitching material ')
  const options = ui.render().filter(n => n.type === 'option')
  const suit = options.find(n => String(n.props.children).includes('3pc suit set'))
  assert.ok(suit)
  ui.change('Stitching material ', suit.props.value)
  assert.notEqual(ui.control('Stitching material ').props.value, selector.props.value)
  assert.equal(ui.control('Chest ').props.value, '38')
  assert.equal(ui.control('Measurement units ').props.value, 'cm')
  assert.equal(ui.control('Instructions ').props.value, 'Round neck, full sleeves')
  assert.equal(ui.render().filter(n => n.props?.alt === 'Design 1').length, 1)
  ui.button('Remove item', 1).props.onClick()
  assert.match(String(ui.render().find(n => n.props?.role === 'alert').props.children), /Move the attached stitching/)
  let payload
  const original = global.fetch
  global.fetch = async (url, options) => {
    assert.equal(url, '/api/fc/checkout')
    payload = JSON.parse(options.body)
    return Response.json({ order: { id: payload.orderId } })
  }
  try {
    ui.button('4. Payment').props.onClick()
    ui.button('Take advance & save order').props.onClick({ detail: 0 })
    await new Promise(resolve => setImmediate(resolve))
    assert.ok(payload)
    assert.equal(payload.address, 'Test street\nPune 411001')
    assert.equal(payload.items.length, 2)
    assert.equal(payload.items[0].jobs.length, 0)
    assert.equal(payload.items[1].jobs.length, 1)
    assert.deepEqual(payload.items[1].jobs[0].designPhotos, ['data:image/jpeg;base64,photo'])
    assert.deepEqual(payload.items[1].jobs[0].measurementBook, book)
    assert.deepEqual(payload.items[1].jobs[0].measurements, { Chest: '38' })
    assert.equal(payload.items[1].jobs[0].measurementUnit, 'cm')
    assert.equal(payload.items[1].jobs[0].measurementsConfirmed, false)
    assert.equal(payload.expectedTotal, 1750)
    assert.equal(payload.customerJobs.length, 0)
  } finally { global.fetch = original }
})

test('checkout steps show one panel at a time and preserve inputs and collapsible job state', async () => {
  const ui = fixture()
  await ui.ready()
  const panel = label => ui.render().find(n => n.props?.['aria-label'] === label)
  assert.equal(panel('Customer step').props.hidden, false)
  assert.equal(panel('Stock step').props.hidden, true)
  ui.render().find(n => n.type === ui.CustomerFields).props.onChange({ name: 'Test customer', phone: '123', address: '', id: '' })
  ui.button('Next: Stock').props.onClick({ detail: 0 })
  assert.equal(panel('Stock step').props.hidden, false)
  assert.equal(panel('Customer step').props.hidden, true)
  ui.button('Add fabric').props.onClick()
  ui.button('Add stitching / alteration').props.onClick()
  assert.equal(panel('Stitching step').props.hidden, false)
  ui.change('Garment ', 'Kurta')
  ui.change('Chest ', '38')
  const card = panel('Stitching Kurta')
  assert.equal(card.type, 'details')
  assert.equal(card.props.open, true, 'newly added job opens automatically')
  card.props.onToggle({ currentTarget: { open: false } })
  assert.equal(panel('Stitching Kurta').props.open, false)
  ui.button('4. Payment').props.onClick()
  assert.equal(panel('Payment step').props.hidden, false)
  assert.equal(panel('Stitching step').props.hidden, true)
  ui.button('Back').props.onClick()
  assert.equal(ui.control('Chest ').props.value, '38')
  ui.button('1. Customer').props.onClick()
  assert.equal(ui.render().find(n => n.type === ui.CustomerFields).props.name, 'Test customer')
  assert.equal(ui.render().filter(n => n.props?.['aria-current'] === 'step').length, 1)
  assert.equal(panel('Stitching Kurta').props.open, false, 'collapsed state survives step changes')
  assert.ok(ui.render().some(n => n.type === 'footer' && n.props.className.includes('shrink-0')))
})

test('duplicate job copies references and values with a new identity and requires measurement review', async () => {
  const ui = fixture()
  await ui.ready()
  ui.button('Add fabric').props.onClick()
  ui.button('Add stitching / alteration').props.onClick()
  ui.change('Garment ', 'Kurta')
  ui.change('Chest ', '38')
  ui.change('Delivery ', '2026-12-01')
  const originalId = ui.control('Garment ').props['aria-label']
  ui.button('Duplicate job').props.onClick()
  const garments = ui.render().filter(n => n.props?.['aria-label']?.startsWith('Garment ') && !n.props['aria-label'].startsWith('Garment quantity'))
  assert.equal(garments.length, 2)
  assert.notEqual(garments[1].props['aria-label'], originalId)
  assert.equal(garments[1].props.value, 'Kurta')
  const chestFields = ui.render().filter(n => n.props?.['aria-label']?.startsWith('Chest '))
  assert.equal(chestFields.length, 2)
  assert.equal(chestFields[1].props.value, '38')
  chestFields[1].props.onChange({ target: { value: '40' } })
  assert.equal(ui.control('Chest ').props.value, '38')
  assert.ok(ui.render().some(n => n.type === 'summary' && String(n.props.children).includes('Body & upper garment')))
})

test('mobile stock browsing starts at twelve, expands without losing selection, and resets when searching', async () => {
  const ui = fixture()
  await ui.ready()
  ui.props.stock = Array.from({ length: 25 }, (_, index) => ({
    id: `fabric-${index}`, name: `Synthetic fabric ${index}`, itemType: 'Fabric', sellingPrice: 100, stockMeters: 10,
  }))
  const cards = () => ui.render().filter(node => node.type === 'article' && ('data-stock-product-card' in node.props || 'data-selected-stock-card' in node.props))
  assert.equal(cards().length, 12)
  ui.button('Add fabric').props.onClick()
  assert.equal(cards().length, 13, 'twelve product cards plus one selected line')
  ui.button('Show more products').props.onClick()
  assert.equal(cards().length, 25, 'twenty-four products plus retained line')
  ui.change('Search billing stock', 'Synthetic fabric 24')
  assert.equal(cards().length, 2, 'one matching product plus retained line')
  ui.change('Search billing stock', '')
  assert.equal(cards().length, 13)
  assert.ok(ui.button('View selected stock (1)'))
})

test('product bill progress follows the three navigable steps', () => {
  const ui = fixture()
  ui.props.billKind = 'product'
  const progress = () => ui.render().find(node => node.props?.role === 'progressbar')
  assert.equal(progress().props['aria-valuenow'], 1)
  ui.button('Next: Stock').props.onClick({ detail: 0 })
  assert.equal(progress().props['aria-valuenow'], 2)
  ui.button('Next: Payment').props.onClick({ detail: 0 })
  assert.equal(progress().props['aria-valuenow'], 3)
  assert.equal(ui.button('Pay & complete').props.disabled, true)
  ui.button('1. Customer').props.onClick()
  assert.equal(progress().props['aria-valuenow'], 1)
})

test('checkout sliders require a completed drag and retain accessible alternatives', context => {
  const previousNode = global.Node
  const previousStyle = global.getComputedStyle
  class TestNode {}
  global.Node = TestNode
  global.getComputedStyle = () => ({ paddingRight: '8px' })
  context.after(() => { global.Node = previousNode; global.getComputedStyle = previousStyle })
  for (const [kind, label] of [['product', 'Next: Stock']]) {
    const ui = fixture()
    ui.props.billKind = kind
    const progress = () => ui.render().find(node => node.props?.role === 'progressbar').props['aria-valuenow']
    const target = new TestNode()
    const arrow = { contains: node => node === target, getBoundingClientRect: () => ({ right: 48 }) }
    let offset = '', captured = 0
    const track = {
      querySelector: () => arrow,
      getBoundingClientRect: () => ({ right: 256 }),
      setPointerCapture: id => { captured = id },
      classList: { add() {}, remove() {} },
      style: { setProperty: (_, value) => { offset = value }, removeProperty: () => { offset = '' } },
    }
    const event = x => ({ currentTarget: track, target, pointerId: 7, isPrimary: true, button: 0, clientX: x })
    let button = ui.button(label)
    button.props.onClick({ detail: 1 })
    assert.equal(progress(), 1, `${kind}: clicking is not a slide`)
    button.props.onPointerDown(event(10))
    assert.equal(captured, 7)
    button.props.onPointerMove(event(110))
    assert.equal(offset, '100px')
    button.props.onPointerUp(event(110))
    assert.equal(progress(), 1, `${kind}: partial slide resets`)
    assert.equal(offset, '')
    button.props.onPointerDown(event(10))
    button.props.onPointerMove(event(200))
    button.props.onPointerCancel(event(200))
    button.props.onPointerUp(event(200))
    assert.equal(progress(), 1, `${kind}: cancelled slide does not advance`)
    button.props.onPointerDown(event(10))
    button.props.onPointerUp(event(180))
    assert.equal(progress(), 2, `${kind}: completed slide advances once`)
    button = ui.button('Next: Payment')
    button.props.onClick({ detail: 0 })
    assert.equal(progress(), 3, `${kind}: keyboard activates`)
    assert.equal(ui.button('Pay & complete').props.disabled, true)
  }
  const ui = fixture()
  ui.props.billKind = 'product'
  ui.button('Use button instead: Next: Stock').props.onClick()
  assert.equal(ui.render().find(node => node.props?.role === 'progressbar').props['aria-valuenow'], 2)
})

test('product stock carousel retains filtering, selection and payment mode controls', async () => {
  const ui = fixture()
  ui.props.billKind = 'product'
  await ui.ready()
  ui.button('Next: Stock').props.onClick({ detail: 0 })
  const carousel = ui.render().find(node => node.props?.['aria-label'] === 'Browse products')
  assert.equal(carousel.props.tabIndex, 0)
  assert.equal(ui.render().filter(node => node.props?.['data-stock-product-card']).length, 2)
  assert.ok(ui.control('Next products'))
  assert.ok(ui.control('Previous products'))
  ui.change('Search billing stock', 'Black')
  assert.equal(ui.render().filter(node => node.props?.['data-stock-product-card']).length, 1)
  ui.button('Add fabric').props.onClick()
  assert.equal(ui.render().filter(node => node.props?.['data-selected-stock-card']).length, 1)
  ui.button('Next: Payment').props.onClick({ detail: 0 })
  const radio = mode => ui.render().find(node => node.type === 'input' && node.props.type === 'radio' && node.props.value === mode)
  assert.equal(radio('Cash').props.checked, true)
  radio('UPI').props.onChange()
  assert.equal(radio('UPI').props.checked, true)
  assert.equal(radio('Cash').props.checked, false)
  radio('Mixed').props.onChange()
  ui.change('Split Cash', '5000')
  ui.change('Split UPI', '3000')
  ui.change('Split Card', '2000')
  assert.equal(ui.control('Split Cash').props.value, '5000')
  assert.equal(ui.control('Split UPI').props.value, '3000')
  assert.equal(ui.control('Split Card').props.value, '2000')
})

test('final product checkout submits the exact split and blocks mismatched amounts', async () => {
  const ui = fixture()
  ui.props.billKind = 'product'
  ui.props.stock = [{ id: 'set', name: 'Suit set', itemType: 'Suit Set', sellingPrice: 10000, quantity: 3 }]
  await ui.ready()
  ui.render().find(n => n.type === ui.CustomerFields).props.onChange({ name: 'Test customer', phone: '', address: '', id: 'customer' })
  ui.button('Next: Stock').props.onClick({ detail: 0 })
  ui.button('Add item').props.onClick()
  ui.button('Next: Payment').props.onClick({ detail: 0 })
  ui.render().find(n => n.type === 'input' && n.props.type === 'radio' && n.props.value === 'Mixed').props.onChange()
  ui.change('Split Cash', '5000')
  ui.change('Split UPI', '3000')
  ui.change('Split Card', '1000')
  const original = global.fetch
  let payload
  global.fetch = async (_url, options) => {
    payload = JSON.parse(options.body)
    return Response.json({ order: { id: payload.orderId } })
  }
  try {
    ui.button('Pay & complete').props.onClick({ detail: 0 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(payload, undefined)
    assert.match(String(ui.render().find(n => n.props?.role === 'alert').props.children), /must equal/)
    ui.change('Split Card', '2000')
    ui.button('Pay & complete').props.onClick({ detail: 0 })
    await new Promise(resolve => setImmediate(resolve))
    assert.equal(payload.advancePaid, 10000)
    assert.equal(payload.paymentMode, 'Mixed')
    assert.deepEqual(payload.paymentParts, [{ paymentMode: 'Cash', amount: 5000 }, { paymentMode: 'UPI', amount: 3000 }, { paymentMode: 'Card', amount: 2000 }])
  } finally { global.fetch = original }
})

test('tailoring checkout keeps garment details and uses the shared review and payment controls', () => {
  const ui = fixture()
  ui.props.billKind = 'tailoring'
  assert.ok(ui.render().some(node => node.props?.className?.includes('checkout-compact')))
  assert.ok(ui.button('Save progress'))
  ui.button('Next: Garment').props.onClick({ detail: 0 })
  ui.button('+ Add garment').props.onClick()
  ui.change('Garment ', 'Kurta')
  ui.change('Customer fabric quantity ', '2.5 m')
  ui.change('Delivery ', '2026-12-01')
  ui.change('Stitching charge ', '500')
  ui.change('Chest ', '38')
  assert.ok(ui.render().some(node => node.props?.title === 'Material'))
  assert.ok(ui.render().some(node => node.props?.title === 'Measurements'))
  ui.button('Next: Design').props.onClick({ detail: 0 })
  ui.button('Next: Details').props.onClick({ detail: 0 })
  ui.button('Next: Review').props.onClick({ detail: 0 })
  assert.ok(ui.render().some(node => node.props?.className?.includes('checkout-review-item') && JSON.stringify(node.props.children).includes('Kurta')))
  ui.button('Next: Payment').props.onClick({ detail: 0 })
  const radio = mode => ui.render().find(node => node.type === 'input' && node.props.type === 'radio' && node.props.value === mode)
  assert.deepEqual(['Cash', 'UPI', 'Card', 'Bank Transfer'].map(mode => radio(mode).props.value), ['Cash', 'UPI', 'Card', 'Bank Transfer'])
  assert.equal(radio('Cash').props.checked, true)
  radio('Bank Transfer').props.onChange()
  assert.equal(radio('Bank Transfer').props.checked, true)
  ui.button('Back').props.onClick()
  assert.equal(ui.control('Customer fabric quantity ').props.value, '2.5 m')
  assert.equal(ui.control('Chest ').props.value, '38')
  assert.equal(ui.control('Delivery ').props.value, '2026-12-01')
})

test('tailoring uses six steps and keeps each garment’s details while navigating', () => {
  const ui = fixture()
  ui.props.billKind = 'tailoring'
  ui.button('Next: Garment').props.onClick({ detail: 0 })
  ui.button('+ Add garment').props.onClick()
  assert.equal(ui.render().some(node => node.props?.['aria-label']?.startsWith('Quick garment choices')), false)
  const cards = () => ui.render().filter(node => node.props?.id?.startsWith('job-') && node.props?.nextLabel)
  const renderedCards = () => cards().map(card => card.type(card.props))
  const navigate = label => ui.button(label).props.onClick({ detail: 0 })
  const setupNav = ui.render().find(node => node.type === 'nav' && node.props?.['aria-label'] === 'Tailoring order steps')
  assert.equal(setupNav.props.children.length, 6)
  assert.deepEqual(renderedCards().map(card => card.props.hidden), [false, false, true, true, true])
  ui.change('Garment ', 'Kurta')
  navigate('03 Design')
  navigate('Write notes')
  ui.change('Instructions ', 'Round neck')
  navigate('02 Garment')
  ui.change('Customer fabric quantity ', '2.5 m')
  navigate('04 Details')
  assert.deepEqual(renderedCards().map(card => card.props.hidden), [true, true, false, true, false])
  ui.change('Delivery ', '2026-12-01')
  navigate('03 Design')
  assert.equal(ui.control('Instructions ').props.value, 'Round neck')
  navigate('04 Details')
  ui.change('Chest ', '38')
  navigate('03 Design')
  navigate('04 Details')
  navigate('02 Garment')
  assert.equal(ui.control('Customer fabric quantity ').props.value, '2.5 m')
  assert.equal(ui.control('Delivery ').props.value, '2026-12-01')
  assert.equal(ui.control('Chest ').props.value, '38')
  assert.deepEqual(renderedCards().map(card => card.props.hidden), [false, false, true, true, true])
})

test('tailoring design remains visible and extra materials share each garment’s notes without changing its charge', () => {
  const ui = fixture()
  ui.props.billKind = 'tailoring'
  ui.button('Next: Garment').props.onClick({ detail: 0 })
  ui.button('+ Add garment').props.onClick()
  ui.change('Garment ', 'Kurta')
  ui.button('03 Design').props.onClick()
  const group = () => ui.render().find(node => node.props?.role === 'group' && node.props['aria-label'] === 'Stitching Kurta')
  assert.equal(group().props.hidden, false)
  assert.notEqual(group().type, 'details')
  ui.button('Extra materials').props.onClick()
  ui.change('Extra materials notes ', 'Source cotton lining and beads')
  assert.equal(ui.control('Instructions ').props.value, 'Source cotton lining and beads')
  assert.equal(ui.control('Stitching charge ').props.value, 500)
  assert.equal(ui.control('Design charge ').props.value, 0)
  ui.button('+ Add garment').props.onClick()
  ui.render().filter(node => node.props?.['aria-label']?.startsWith('Garment ') && !node.props['aria-label'].startsWith('Garment quantity'))[1].props.onChange({ target: { value: 'Blouse' } })
  ui.button('03 Design').props.onClick()
  ui.button('Extra materials', 1).props.onClick()
  assert.equal(ui.render().filter(node => node.props?.['aria-label']?.startsWith('Extra materials notes '))[1].props.value, '')
  ui.button('02 Garment').props.onClick()
  ui.button('Remove service', 1).props.onClick()
  ui.button('03 Design').props.onClick()
  assert.equal(group().props.hidden, false)
  assert.equal(ui.control('Instructions ').props.value, 'Source cotton lining and beads')
})

test('additional measurement fields stay in their group while editing', () => {
  const ui = fixture()
  ui.props.billKind = 'tailoring'
  ui.button('Next: Garment').props.onClick({ detail: 0 })
  ui.button('+ Add garment').props.onClick()
  ui.change('Garment ', 'Kurta')
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const groupFor = label => {
    const card = ui.render().find(node => node.props?.title === 'Measurements')
    return nodes(card).filter(node => node.type === 'details' && nodes(node).some(child => child.props?.['aria-label']?.startsWith(label)))
  }
  assert.equal(groupFor('Fork ').length, 1)
  ui.change('Fork ', '3')
  assert.equal(groupFor('Fork ').length, 1)
  assert.equal(ui.control('Fork ').props.value, '3')
  assert.equal(ui.render().filter(node => node.props?.['aria-label']?.startsWith('Fork ')).length, 1)
})

test('measurement Enter navigation skips closed groups', () => {
  let focused = ''
  const current = { getClientRects: () => [1], focus: () => { focused = 'current' } }
  const hidden = { getClientRects: () => [], focus: () => { focused = 'hidden' } }
  const next = { getClientRects: () => [1], focus: () => { focused = 'next' } }
  current.closest = () => ({ querySelectorAll: () => [current, hidden, next] })
  measurements.nextMeasurementInput(current)
  assert.equal(focused, 'next')
})

test('tailoring design owns the drawing book and saved measurement photos remain available without OCR', () => {
  const ui = fixture()
  ui.props.billKind = 'tailoring'
  const book = { version: 1, background: 'lined', strokes: [], images: [] }
  ui.props.repeatJobs = [{ id: 'old', type: 'Kurta', quantity: 1, serviceCharge: 500, addonCharges: 0, addons: [], instructions: '', dueDate: '',
    designPhotos: [], measurementPhotos: ['data:image/jpeg;base64,c2hlZXQ='], measurements: { Chest: '38' }, measurementUnit: 'in', measurementBook: book, measurementsConfirmed: false }]
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const cards = ui.render().filter(node => node.props?.id?.startsWith('job-') && node.props?.nextLabel)
  const design = nodes(cards.find(card => card.props.title === 'Design'))
  const measurements = nodes(cards.find(card => card.props.title === 'Measurements'))
  const drawing = design.find(node => node.type?.name === 'MeasurementDrawing')
  assert.deepEqual(drawing.props.value, book)
  assert.equal(drawing.props.triggerClassName, 'tailoring-design-choice')
  assert.ok(nodes(drawing.props.trigger).some(node => node.type === 'strong' && node.props.children === 'Draw design'))
  assert.ok(!design.some(node => node.props?.id?.endsWith('-design-drawing')))
  assert.ok(drawing.props.references.some(reference => reference.label === 'measurement sheet 1'))
  assert.ok(measurements.some(node => node.type === 'img' && node.props.alt === 'Measurement 1'))
  assert.ok(!measurements.some(node => node.type?.name === 'MeasurementDrawing' || node.type?.name === 'MeasurementImageReader'))
  assert.ok(!measurements.some(node => node.type === 'input' && node.props?.['aria-label']?.startsWith('measurementPhotos ')))
  assert.equal(measurements.filter(node => node.type === 'input' && node.props?.['aria-label']?.startsWith('Chest ')).length, 1)
  assert.deepEqual(drawing.props.details.measurements, { Chest: '38' })
})

test('every checkout step compartmentalizes customer, scanning, review and payment into visual cards', () => {
  const ui = fixture()
  const choices = ui.render().find(node => node.props?.['aria-label'] === 'Choose material source')
  assert.ok(choices.props.className.includes('flex-col'))
  assert.equal(choices.props.children.length, 2)
  assert.ok(choices.props.children.every(node => node.props.className.includes('w-full')))
  const cards = () => ui.render().filter(node => typeof node.type === 'function' && node.props.icon && node.props.description).map(node => node.props.title)
  assert.deepEqual(cards(), ['Customer details', 'Order date', 'Scan stock', 'Review your order', 'Discounts & loyalty', 'Collect payment'])
  ui.button('Stitching only — customer').props.onClick()
  assert.ok(cards().includes('Take an advance'))
  ui.change('Garment ', 'Kurta')
  ui.change('Delivery ', '2026-12-01')
  ui.button('4. Payment').props.onClick()
  assert.equal(ui.control('Delivery ').props.value, '2026-12-01')
  assert.equal(ui.control('Billing payment mode').props.value, 'Cash')
})

test('numbered stitching cards guide setup one section at a time and retain values across navigation', () => {
  const ui = fixture()
  ui.button('Stitching only — customer').props.onClick()
  const cards = () => ui.render().filter(node => node.props?.id?.startsWith('job-') && node.props?.nextLabel)
  assert.deepEqual(cards().map(card => card.props.title), ['Garment', 'Material', 'Delivery & charges', 'Design', 'Measurements'])
  assert.deepEqual(cards().map(card => card.props.expanded), [true, false, false, false, false])
  ui.change('Garment ', 'Kurta')
  cards()[0].props.onNext()
  assert.deepEqual(cards().map(card => card.props.expanded), [false, true, false, false, false])
  ui.change('Customer fabric quantity ', '2.5 m')
  cards()[1].props.onNext()
  ui.change('Delivery ', '2026-12-01')
  ui.change('Stitching charge ', '500')
  cards()[2].props.onNext()
  assert.equal(cards()[3].props.optional, true)
  ui.change('Instructions ', 'Round neck')
  cards()[3].props.onNext()
  ui.change('Chest ', '38')
  assert.equal(cards()[4].props.complete, false, 'entering a value never auto-confirms it')
  cards()[4].props.onNext()
  assert.equal(cards().filter(card => card.props.expanded).length, 0)
  cards()[0].props.onToggle()
  assert.equal(ui.control('Chest ').props.value, '38')
  assert.equal(ui.control('Customer fabric quantity ').props.value, '2.5 m')
  assert.equal(ui.control('Instructions ').props.value, 'Round neck')
  assert.equal(cards()[0].props.complete, true)
  assert.equal(cards()[2].props.complete, true)
})

test('setup card exposes accessible expansion and keeps hidden fields mounted', () => {
  const Card = load('src/components/fc/StitchingSetupCard.tsx').default
  const props = { id: 'setup-test', number: 1, title: 'Garment', summary: 'Choose garment', hint: 'Start here',
    expanded: false, onToggle() {}, onNext() {}, nextLabel: 'Next: Material', children: 'Retained fields' }
  const tree = Card(props)
  const header = tree.props.children[0].props.children
  const panel = tree.props.children[1]
  assert.equal(header.props['aria-expanded'], false)
  assert.equal(header.props['aria-controls'], 'setup-test')
  assert.equal(panel.props.id, 'setup-test')
  assert.equal(panel.props.hidden, true)
  assert.ok(panel.props.children.includes('Retained fields'))
})

test('customer confirmed values prefill with original units and garment-specific profiles without replacing manual edits', () => {
  const profile = { measurements: { Chest: '96' }, measurementUnit: 'cm', garmentType: 'Kurta', orderId: 'saved', jobId: 'old', confirmedAt: '2026-10-29' }
  const blouse = { ...profile, garmentType: 'Blouse', measurements: { Chest: '38', 'Front Length': '15' }, measurementUnit: 'in' }
  const ui = fixture([{ id: 'customer', name: 'Test', latestMeasurementProfile: profile, measurementProfilesByGarment: { Kurta: profile, Blouse: blouse } }])
  ui.render().find(n => n.type === ui.CustomerFields).props.onChange({ id: 'customer', name: 'Test', phone: '', address: '' })
  ui.button("Stitching only — customer's material").props.onClick()
  assert.equal(ui.control('Chest ').props.value, '96')
  assert.equal(ui.control('Measurement units ').props.value, 'cm')
  ui.change('Garment ', 'Blouse')
  assert.equal(ui.control('Chest ').props.value, '38')
  assert.equal(ui.control('Measurement units ').props.value, 'in')
  ui.change('Chest ', '39')
  ui.change('Garment ', 'Kurta')
  assert.equal(ui.control('Chest ').props.value, '39')
  assert.equal(ui.control('Measurement units ').props.value, 'in')
  const originalConfirm = global.confirm
  global.confirm = () => true
  try {
    ui.render().find(n => n.type === ui.CustomerFields).props.onChange({ id: '', name: 'New customer', phone: '', address: '' })
    assert.equal(ui.control('Chest ').props.value, '')
  } finally { if (originalConfirm === undefined) delete global.confirm; else global.confirm = originalConfirm }
})

test('missing customer measurements show a dismissible notice beside the fields', () => {
  const ui = fixture([{ id: 'customer', name: 'Test' }])
  ui.render().find(n => n.type === ui.CustomerFields).props.onChange({ id: 'customer', name: 'Test', phone: '', address: '' })
  ui.button("Stitching only — customer's material").props.onClick()
  ui.button('Use saved customer measurements').props.onClick()
  const notice = ui.render().find(n => n.props?.role === 'status' && n.props.className === 'checkout-measurement-notice')
  assert.ok(notice)
  assert.ok(JSON.stringify(notice.props.children).includes('photos and unconfirmed values'))
  assert.ok(!ui.render().some(n => n.props?.role === 'alert'))
  ui.control('Dismiss measurement notice').props.onClick()
  assert.equal(ui.render().find(n => n.props?.className === 'checkout-measurement-notice'), undefined)
})

test('batch scans merge labels safely, reject duplicate aliases and overstock, and preserve earlier successes', async () => {
  const ui = fixture()
  ui.button('Batch scan stock').props.onClick()
  const original = global.fetch
  global.fetch = async url => {
    const barcode = new URL(url, 'http://fixture.invalid').searchParams.get('barcode')
    return Response.json({ kind: 'physical_unit', unit: { barcode: barcode === 'ALIAS' ? 'FIRST' : barcode,
      location_type: 'fc', status: barcode === 'HELD' ? 'reserved' : 'available', unit_type: 'outfit',
      product_id: 'set', size: 'quantity', current_quantity: 1 } })
  }
  const scan = code => ui.render().find(n => n.type === ui.BatchScanner).props.onScan(code)
  try {
    await scan('FIRST')
    await scan('SECOND')
    await assert.rejects(scan('ALIAS'), /already in this bill/)
    await assert.rejects(scan('HELD'), /not available/)
    await scan('THIRD')
    await assert.rejects(scan('FOURTH'), /exceed available stock/)
    assert.equal(ui.control('Quantity 3pc suit set').props.value, 3)
    assert.equal(ui.render().filter(n => n.type === 'button' && n.props.children === 'Remove item').length, 1)
  } finally { global.fetch = original }
})

test('batch scanner queues rapid input, ignores duplicates and retries failures without losing accepted labels', async () => {
  const states = [], refs = []
  let cursor = 0, refCursor = 0, release
  const Capture = () => null, Listener = () => null
  const { default: Component } = load('src/components/fc/CheckoutBatchScanner.tsx', {
    react: {
      useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
      useRef(initial) { const i = refCursor++; return refs[i] ||= { current: initial } },
    },
    '../ScanCapture': { __esModule: true, default: Capture },
    '../BarcodeScanListener': { __esModule: true, default: Listener },
  })
  const calls = []
  let fail = true, closed = false
  const props = { onScan: async code => {
    calls.push(code)
    if (code === 'A') await new Promise(resolve => { release = resolve })
    if (code === 'B' && fail) throw new Error('Unavailable label')
  }, onClose: () => { closed = true } }
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const render = () => { cursor = 0; refCursor = 0; return nodes(Component(props)) }
  const enqueue = render().find(n => n.type === Capture).props.onScanned
  enqueue('A'); enqueue('B'); enqueue('A'); enqueue('C')
  assert.deepEqual(calls, ['A'])
  assert.equal(render().find(n => n.type === 'button' && n.props.children === 'Done scanning').props.disabled, true)
  release()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['A', 'B', 'C'])
  assert.equal(render().filter(n => n.type === 'li').length, 3)
  assert.ok(JSON.stringify(render()).includes('Unavailable label'))
  fail = false
  render().find(n => n.type === 'button' && Array.isArray(n.props.children) && n.props.children[0] === 'Retry ').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(calls, ['A', 'B', 'C', 'B'])
  const done = render().find(n => n.type === 'button' && n.props.children === 'Done scanning')
  assert.equal(done.props.disabled, false)
  done.props.onClick()
  assert.equal(closed, true)
})

test('batch hardware listener leaves focused scanner input to its form and still accepts unfocused scans', () => {
  const original = global.window
  let handler
  const effects = []
  global.window = { addEventListener(_, callback) { handler = callback }, removeEventListener() {} }
  try {
    const { default: Component } = load('src/components/BarcodeScanListener.tsx', {
      react: { useRef: value => ({ current: value }), useState: value => [value, () => {}],
        useCallback: callback => callback, useEffect: effect => effects.push(effect) },
    })
    const scans = []
    Component({ ignoreInputs: true, onScan: code => scans.push(code) })
    const cleanup = effects[0]()
    const event = (key, tagName) => ({ key, target: { tagName }, preventDefault() {}, stopPropagation() {} })
    for (const key of ['A', 'B', 'C', 'D', 'Enter']) handler(event(key, 'INPUT'))
    assert.deepEqual(scans, [])
    for (const key of ['A', 'B', 'C', 'D', 'Enter']) handler(event(key, 'BUTTON'))
    assert.deepEqual(scans, ['ABCD'])
    cleanup()
  } finally { if (original === undefined) delete global.window; else global.window = original }
})
