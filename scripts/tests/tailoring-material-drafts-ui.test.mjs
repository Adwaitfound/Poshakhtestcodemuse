import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
const load = (file, overrides = {}) => {
  const source = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', source)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
const noop = () => null
const guidanceMarker = () => null
const batchScannerMarker = () => null
function fixture(file, props) {
  const states = [], effects = [], refs = []
  let i = 0, r = 0
  const react = { useState(initial) { const index = i++; if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    useRef(initial) { return refs[r++] ||= { current: initial } }, useEffect: fn => effects.push(fn) }
  const module = load(file, { react, '@/lib/utils': {}, '@/lib/scan-sale-handoff': {},
    './CheckoutCustomerFields': { __esModule: true, default: noop }, './DiscountCheckout': { __esModule: true, default: noop },
    '../BarcodeScanListener': { __esModule: true, default: noop }, '../BarcodeScanner': { __esModule: true, default: noop },
    '../StockPriceGuidance': { __esModule: true, default: guidanceMarker },
    './ReadymadeBill': { __esModule: true, default: noop }, './MeasurementImageReader': { __esModule: true, default: noop },
    './TailoringJobProgress': { __esModule: true, default: noop }, './StitchingQualityChecks': { __esModule: true, default: noop },
    './CheckoutBatchScanner': { __esModule: true, default: batchScannerMarker }, './StitchingSetupCard': { __esModule: true, default: noop }, '@/lib/offline-bill': {},
  })
  const render = () => { i = 0; r = 0; effects.length = 0; return nodes(module.default(props)) }
  return { render, effects, button: label => render().find(n => n.type === 'button' && text(n) === label),
    find: label => render().find(n => n.props?.['aria-label'] === label) }
}
test('new product bills navigate review and payment separately and restore new and older drafts', async context => {
  const previous = global.fetch
  context.after(() => { global.fetch = previous })
  let saved
  global.fetch = async (url, options) => {
    if (url === '/api/fc/drafts' && options?.method === 'POST') {
      saved = JSON.parse(options.body)
      return Response.json({ id: saved.id, revision: 1 })
    }
    if (url.startsWith('/api/fc/drafts') && url.includes('&id=')) return Response.json({ draft: { id: saved.id, revision: 1, data: saved.data } })
    if (url.startsWith('/api/fc/drafts')) return Response.json({ drafts: saved ? [{ id: saved.id, revision: 1, updated_at: '2026-11-25', customerName: 'Fixture', jobCount: 0 }] : [] })
    return Response.json({ orders: [], profiles: [] })
  }
  const props = { stock: [{ id: 'p', name: 'Test shirt', itemType: 'Shirt', quantity: 2, sellingPrice: 500 }],
    customers: [], prices: {}, storeId: 'fc', billKind: 'product', canManualDiscount: true, onSaved: noop, onClose: noop }
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', props)
  const card = (view, title) => view.render().find(node => node.props?.title === title && 'hidden' in node.props)
  assert.equal(ui.render().find(node => node.props?.title === 'Scan stock').props.compact, true)
  assert.equal(ui.find('Billing barcode'), undefined)
  assert.equal(ui.button('Add scan'), undefined)
  assert.equal(ui.button('Camera'), undefined)
  assert.ok(ui.button('Batch scan stock'))
  assert.equal(ui.render().find(node => node.type === 'details' && node.props.className?.includes('checkout-stock-browser')).props.open, undefined)
  const guidance = ui.render().find(node => node.props?.label === 'Step guidance')
  assert.match(text(guidance), /existing customer/)
  ui.button('Next: Products').props.onClick({ detail: 1 })
  ui.button('Add item · 2').props.onClick()
  ui.button('Next: Review').props.onClick({ detail: 1 })
  assert.equal(card(ui, 'Review your order').props.hidden, false)
  assert.equal(card(ui, 'Collect payment').props.hidden, true)
  assert.ok(text(card(ui, 'Review your order')).includes('Test shirt'))
  ui.button('Save progress').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(saved.data.productView, 'review')
  assert.equal(saved.data.step, 3)
  assert.equal(saved.data.lines[0].price, 500)
  ui.button('Next: Payment').props.onClick({ detail: 1 })
  assert.equal(card(ui, 'Review your order').props.hidden, true)
  assert.equal(card(ui, 'Collect payment').props.hidden, false)
  assert.equal(card(ui, 'Discounts & loyalty').props.hidden, false)
  assert.ok(ui.render().some(node => node.props?.className?.includes('bill-payment-step')))
  ui.button('Back').props.onClick()
  assert.equal(card(ui, 'Review your order').props.hidden, false)
  assert.equal(ui.render().some(node => node.props?.className?.includes('bill-payment-step')), false)
  const reopen = async () => {
    const restored = fixture('src/components/fc/UnifiedCheckout.tsx', props)
    restored.render(); for (const effect of [...restored.effects]) effect()
    await new Promise(resolve => setImmediate(resolve))
    restored.render().find(node => node.type === 'button' && text(node).startsWith('Saved drafts')).props.onClick()
    restored.render().find(node => node.type === 'button' && text(node).includes(' · Resume')).props.onClick()
    await new Promise(resolve => setImmediate(resolve))
    return restored
  }
  const restored = await reopen()
  assert.equal(card(restored, 'Review your order').props.hidden, false)
  assert.equal(restored.render().some(node => node.props?.role === 'status' && text(node).includes('Changes since the last draft save')), false)
  delete saved.data.productView
  const legacy = await reopen()
  assert.equal(card(legacy, 'Collect payment').props.hidden, false)
  assert.equal(legacy.render().some(node => node.props?.role === 'status' && text(node).includes('Changes since the last draft save')), false)
})
test('batch scanned labels retain their individual guidance and original prices after saving and resuming a draft', async context => {
  const previous = global.fetch
  context.after(() => { global.fetch = previous })
  let saved
  global.fetch = async (url, options) => {
    if (url.startsWith('/api/barcode/lookup')) {
      const barcode = new URL(url, 'http://localhost').searchParams.get('barcode')
      return Response.json({ kind: 'physical_unit', unit: { barcode, product_id: 'p', stockId: 'fc_fab:p',
        location_type: 'fc', status: 'available', current_quantity: 1, unit_type: 'outfit', size: 'quantity', sellingPrice: 500 } })
    }
    if (url === '/api/fc/drafts' && options?.method === 'POST') {
      saved = JSON.parse(options.body)
      return Response.json({ id: saved.id, revision: 1 })
    }
    if (url.startsWith('/api/fc/drafts') && url.includes('&id=')) return Response.json({ draft: { id: saved.id, revision: 1, data: saved.data } })
    if (url.startsWith('/api/fc/drafts')) return Response.json({ drafts: saved ? [{ id: saved.id, revision: 1, updated_at: '2026-11-25', customerName: 'Fixture', jobCount: 0 }] : [] })
    return Response.json({ orders: [], profiles: [] })
  }
  const props = { stock: [{ id: 'p', name: 'Test shirt', itemType: 'Shirt', quantity: 2, sellingPrice: 500 }],
    customers: [], prices: {}, storeId: 'fc', billKind: 'product', canManualDiscount: true, onSaved: noop, onClose: noop }
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', props)
  ui.button('Batch scan stock').props.onClick()
  await ui.render().find(node => node.type === batchScannerMarker).props.onScan('LABEL-1')
  await ui.render().find(node => node.type === batchScannerMarker).props.onScan('LABEL-2')
  assert.deepEqual(ui.render().filter(node => node.type === guidanceMarker).map(node => node.props.barcode).sort(), ['LABEL-1', 'LABEL-2', 'LABEL-2'])
  ui.button('Save progress').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(saved.data.lines[0].price, 500)
  assert.deepEqual(saved.data.lines[0].barcodes, ['LABEL-1', 'LABEL-2'])
  const reopened = fixture('src/components/fc/UnifiedCheckout.tsx', props)
  reopened.render(); for (const effect of [...reopened.effects]) effect()
  await new Promise(resolve => setImmediate(resolve))
  reopened.render().find(node => node.type === 'button' && text(node).startsWith('Saved drafts')).props.onClick()
  reopened.render().find(node => node.type === 'button' && text(node).includes(' · Resume')).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(reopened.render().filter(node => node.type === guidanceMarker).map(node => node.props.barcode).sort(), ['LABEL-1', 'LABEL-2'])
})
test('saved job changes can be saved from Payment, retain failed edits and do not record a payment', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const order = { id: 'order', orderNumber: 'BR-test', customerName: 'Test', checkoutRevision: 7, totalBill: 1000, advancePaid: 400,
    status: 'Taken', items: [], garments: [{ id: 'job', type: 'Kurta', quantity: 1, status: 'Pending', serviceCharge: 1000,
      addonCharges: 0, instructions: '', measurements: {}, measurementUnit: 'in', measurementsConfirmed: false,
      designPhotos: [], measurementPhotos: [] }], fulfillment: [] }
  const ui = fixture('src/components/fc/UnifiedOrderDetail.tsx', { order, canCancel: false, onClose: noop, onSaved: async () => {} })
  assert.equal(ui.button('Save changes'), undefined)
  ui.render().find(n => n.type === 'button' && n.props['aria-controls'] === 'order-detail-step-1').props.onClick()
  const camera = ui.render().find(n => n.props?.label === 'saved design reference job')
  assert.equal(camera.props.disabled, false)
  camera.props.onCapture('data:image/jpeg;base64,camera')
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(ui.find('Saved designPhotos Gallery job').props.capture, undefined)
  ui.find('Saved instructions job').props.onChange({ target: { value: 'Keep sleeve reference' } })
  assert.ok(ui.button('Save changes'))
  ui.render().find(n => n.type === 'button' && n.props['aria-controls'] === 'order-detail-step-2').props.onClick()
  ui.find('Receive additional payment').props.onChange({ target: { value: '100' } })
  ui.find('Saved instructions job').props.onChange({ target: { value: 'Keep sleeve reference and lining' } })
  let fail = true
  const requests = []
  global.fetch = async (url, options) => {
    assert.equal(url, '/api/fc/checkout')
    const body = JSON.parse(options.body)
    requests.push(body)
    if (fail) return Response.json({ error: 'Temporary save failure' }, { status: 503 })
    return Response.json({ order: { ...order, checkoutRevision: 8, garments: order.garments.map(job => ({ ...job, ...body.jobUpdates[0] })) } })
  }
  ui.button('Save changes').props.onClick()
  assert.equal(ui.render().find(n => n.type === 'button' && text(n) === 'Saving...').props.disabled, true)
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(ui.button('Save changes'), 'Failed saves retain the changed jobs')
  assert.ok(ui.render().some(n => n.props?.role === 'alert' && text(n).includes('Temporary save failure')))
  assert.equal(ui.find('Saved instructions job').props.value, 'Keep sleeve reference and lining')
  fail = false
  ui.button('Save changes').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(requests.length, 2)
  assert.equal(requests[0].requestId, requests[1].requestId, 'Retry retains the same request identity')
  assert.equal(requests[1].action, 'fulfillment')
  assert.equal(requests[1].advancePaid, undefined)
  assert.equal(requests[1].paymentMode, undefined)
  assert.equal(requests[1].jobUpdates[0].instructions, 'Keep sleeve reference and lining')
  assert.deepEqual(requests[1].jobUpdates[0].designPhotos, ['data:image/jpeg;base64,camera'])
  assert.equal(ui.button('Save changes'), undefined, 'Successful save clears the unsaved state')
  assert.equal(ui.find('Receive additional payment').props.value, '100', 'Saving references retains the unsubmitted payment input')
})

test('multiple fabrics toggle independently, label garment parts and retain photo/quantity references on duplicate jobs', () => {
  let materials = []
  const order = { id: 'purchase', orderNumber: 'FC-1', items: [{ id: 'kurta', itemName: 'Green', qty: 3, imageUrl: '/green.jpg' }, { id: 'trouser', itemName: 'White', qty: 2, imageUrl: '/white.jpg' }] }
  const props = { orders: [order], jobId: 'job', materials, onSelect: noop, onMaterialsChange: next => { materials = next; props.materials = materials } }
  const ui = fixture('src/components/fc/PurchasedMaterialPicker.tsx', props)
  assert.ok(!ui.render().some(n => n.props?.className?.includes('overflow-y-auto')))
  ui.find('Select Green from FC-1').props.onClick()
  ui.find('Select White from FC-1').props.onClick()
  assert.equal(materials.length, 2)
  ui.find('Fabric usage job 1').props.onChange({ target: { value: 'Kurta' } })
  ui.find('Fabric usage job 2').props.onChange({ target: { value: 'Trouser' } })
  ui.find('Fabric part quantity job 2').props.onChange({ target: { value: '2 m' } })
  assert.deepEqual(materials.map(m => m.usage), ['Kurta', 'Trouser'])
  assert.equal(materials[1].sourceImageUrl, '/white.jpg')
  const copy = appModule('@/lib/unified-checkout').duplicateCheckoutJob({ materials, id: 'job', addons: [], designPhotos: [], measurementPhotos: [], measurements: {} }, 'copy')
  copy.materials[0].usage = 'Trim'
  assert.equal(materials[0].usage, 'Kurta')
  ui.find('Select Green from FC-1').props.onClick()
  assert.equal(materials.length, 1)
  assert.equal(materials[0].usage, 'Trouser')
})
test('historical confirmed measurement profiles require explicitly saved units and retain current profiles', () => {
  const { customerWithOrderMeasurementProfiles, customerMeasurementProfile } = appModule('@/lib/unified-checkout')
  const current = { garmentType: 'Blouse', measurements: { chest: '38' }, measurementUnit: 'in', orderId: 'current', jobId: 'current', confirmedAt: '2026-11-10' }
  const customer = { id: 'customer', name: 'Test', measurementProfilesByGarment: { Blouse: current }, latestMeasurementProfile: current }
  const result = customerWithOrderMeasurementProfiles(customer, [
    { id: 'cancelled', data: { status: 'Cancelled', garments: [{ id: 'bad', type: 'Kurta', measurementsConfirmed: true, measurementUnit: 'cm', measurements: { chest: '999' } }] } },
    { id: 'order', data: { garments: [
      { id: 'one', type: 'Kurta', measurementsConfirmed: true, measurementUnit: 'cm', measurements: { chest: '96', waist: '' } },
      { id: 'two', type: 'blouse', measurementsConfirmed: true, measurementUnit: 'cm', measurements: { chest: '80' } },
      { id: 'three', type: 'Suit', measurementsConfirmed: true, measurements: { chest: '40' } },
      { id: 'four', type: 'Pants', measurementsConfirmed: false, measurementUnit: 'in', measurements: { waist: '32' } },
      { id: 'five', type: 'Dress', measurementsConfirmed: true, measurementUnit: 'in', measurements: {} },
    ] } },
  ])
  assert.deepEqual(result.measurementProfilesByGarment.Kurta.measurements, { chest: '96' })
  assert.equal(customerMeasurementProfile(result, 'Kurta').measurementUnit, 'cm')
  assert.equal(customerMeasurementProfile(result, 'Blouse').measurements.chest, '38')
  assert.equal(result.latestMeasurementProfile, current)
  assert.equal(result.measurementProfilesByGarment.Suit, undefined)
  assert.equal(result.measurementProfilesByGarment.Pants, undefined)
  assert.equal(result.measurementProfilesByGarment.Dress, undefined)
})
test('measurement sources include unconfirmed values only when the saved units are known', () => {
  const { orderMeasurementSources } = appModule('@/lib/unified-checkout')
  const sources = orderMeasurementSources([
    { id: 'one', data: { orderNumber: 'BR-1', garments: [
      { type: 'Kurta', measurementUnit: 'in', measurementsConfirmed: false, measurements: { Chest: '38', Waist: 30, Empty: '' } },
      { type: 'Suit', measurements: { Chest: '40' } },
    ] } },
    { id: 'cancelled', data: { status: 'Cancelled', garments: [{ measurementUnit: 'cm', measurements: { Chest: '99' } }] } },
  ])
  assert.equal(sources.length, 1)
  assert.deepEqual(sources[0].measurements, { Chest: '38', Waist: '30' })
  assert.equal(sources[0].measurementUnit, 'in')
  assert.equal(sources[0].confirmed, false)
  assert.match(sources[0].label, /Not confirmed/)
})
test('checkout copies another garment or saved order only on request and requires reconfirmation', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async url => url.startsWith('/api/fc/customers?')
    ? Response.json({ customer: { id: 'customer', name: 'Test' }, orders: [], measurementSources: [
      { id: 'old:0', orderId: 'old', garmentType: 'Kurta', label: 'BR-1 · Kurta · Not confirmed', measurements: { Chest: '96' }, measurementUnit: 'cm', confirmed: false },
    ] }) : Response.json({ drafts: [] })
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', {
    stock: [], customers: [{ id: 'customer', name: 'Test' }], prices: {}, storeId: 'br', billKind: 'tailoring',
    canManualDiscount: false, initialCustomer: { id: 'customer', name: 'Test' },
    repeatJobs: [
      { type: 'Kurta', quantity: 1, measurements: { Chest: '38' }, measurementUnit: 'in', designPhotos: [], measurementPhotos: [] },
      { type: 'Kurta', quantity: 1, measurements: {}, measurementUnit: 'in', designPhotos: [], measurementPhotos: [] },
    ], onSaved: noop, onClose: noop,
  })
  ui.render(); for (const effect of [...ui.effects]) effect()
  await new Promise(resolve => setImmediate(resolve))
  const groups = () => ui.render().filter(n => n.props?.role === 'group' && n.props['aria-label'] === 'Stitching Kurta')
  let second = groups()[1]
  const source = nodes(second).find(n => n.props?.['aria-label']?.startsWith('Measurement source '))
  assert.match(text(nodes(source).find(n => n.type === 'option')), /Not confirmed/)
  nodes(second).find(n => n.type === 'button' && text(n) === 'Copy measurements').props.onClick()
  second = groups()[1]
  assert.equal(nodes(second).find(n => n.props?.['aria-label']?.startsWith('Chest ')).props.value, '38')
  assert.equal(nodes(second).find(n => n.type === 'input' && n.props.type === 'checkbox').props.checked, false)
  nodes(second).find(n => n.props?.['aria-label']?.startsWith('Measurement source ')).props.onChange({ target: { value: 'old:0' } })
  const oldConfirm = global.confirm
  global.confirm = () => true
  context.after(() => { global.confirm = oldConfirm })
  nodes(groups()[1]).find(n => n.type === 'button' && text(n) === 'Copy measurements').props.onClick()
  second = groups()[1]
  assert.equal(nodes(second).find(n => n.props?.['aria-label']?.startsWith('Chest ')).props.value, '96')
  assert.equal(nodes(second).find(n => n.props?.['aria-label']?.startsWith('Measurement units ')).props.value, 'cm')
})
test('new garments preload the current bill and the saved measurements button also uses it', async context => {
  const oldFetch = global.fetch, oldConfirm = global.confirm
  context.after(() => { global.fetch = oldFetch; global.confirm = oldConfirm })
  global.confirm = () => true
  global.fetch = async url => url.startsWith('/api/fc/customers?')
    ? Response.json({ customer: { id: 'customer', name: 'Test' }, orders: [], measurementSources: [] })
    : Response.json({ drafts: [] })
  const first = { id: 'first', type: 'Kurta', quantity: 1, serviceCharge: 0, addonCharges: 0, addons: [], dueDate: '',
    instructions: '', measurements: { Chest: '38' }, measurementUnit: 'in', measurementsConfirmed: true, designPhotos: [], measurementPhotos: [] }
  const second = { ...first, id: 'second', measurements: {}, measurementsConfirmed: false }
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', {
    stock: [], customers: [{ id: 'customer', name: 'Test' }], prices: {}, storeId: 'br', canManualDiscount: false,
    editOrder: { id: 'order', orderNumber: 'BR-1', customerId: 'customer', customerName: 'Test',
      checkoutRevision: 1, billKind: 'tailoring', items: [], garments: [first, second] },
    onSaved: noop, onClose: noop,
  })
  ui.render(); for (const effect of [...ui.effects]) effect()
  await new Promise(resolve => setImmediate(resolve))
  const garment = id => ui.render().find(node => node.props?.id === `stitching-job-${id}`)
  nodes(garment('second')).find(node => node.type === 'button' && text(node) === 'Use saved customer measurements (review units)').props.onClick()
  assert.equal(nodes(garment('second')).find(node => node.props?.['aria-label'] === 'Chest second').props.value, '38')
  assert.equal(nodes(garment('second')).find(node => node.type === 'input' && node.props.type === 'checkbox').props.checked, false)
  assert.equal(ui.render().some(node => node.props?.className === 'checkout-measurement-notice'), false)
  ui.button('02 Garment').props.onClick()
  ui.button('+ Add garment').props.onClick()
  const added = ui.render().find(node => node.props?.role === 'group' && node.props['aria-label'] === 'Stitching new service')
  const addedId = added.props.id.replace('stitching-job-', '')
  assert.equal(ui.find(`Chest ${addedId}`).props.value, '38')
  assert.equal(nodes(added).find(node => node.type === 'input' && node.props.type === 'checkbox').props.checked, false)
  ui.find(`Chest ${addedId}`).props.onChange({ target: { value: '40' } })
  ui.find(`Garment ${addedId}`).props.onChange({ target: { value: 'Blouse' } })
  assert.equal(ui.find(`Chest ${addedId}`).props.value, '40')
})
test('new garments preload saved order measurements, including when customer details arrive later', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  let release
  global.fetch = url => url.startsWith('/api/fc/customers?')
    ? new Promise(resolve => { release = resolve })
    : Promise.resolve(Response.json({ drafts: [] }))
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', {
    stock: [], customers: [{ id: 'customer', name: 'Test' }], prices: {}, storeId: 'br', billKind: 'tailoring',
    initialCustomer: { id: 'customer', name: 'Test' }, canManualDiscount: false, onSaved: noop, onClose: noop,
  })
  ui.render(); for (const effect of [...ui.effects]) effect()
  ui.button('02 Garment').props.onClick()
  ui.button('+ Add garment').props.onClick()
  let added = ui.render().find(node => node.props?.role === 'group' && node.props['aria-label'] === 'Stitching new service')
  const id = added.props.id.replace('stitching-job-', '')
  assert.equal(ui.find(`Chest ${id}`).props.value, '')
  release(Response.json({ customer: { id: 'customer', name: 'Test' }, orders: [], measurementSources: [
    { id: 'old:0', orderId: 'old', garmentType: 'Kurta', label: 'BR-1 · Kurta · Not confirmed',
      measurements: { Chest: '96' }, measurementUnit: 'cm', confirmed: false },
  ] }))
  await new Promise(resolve => setImmediate(resolve))
  ui.render(); ui.effects.at(-1)()
  assert.equal(ui.find(`Chest ${id}`).props.value, '96')
  assert.equal(ui.find(`Measurement units ${id}`).props.value, 'cm')
  added = ui.render().find(node => node.props?.id === `stitching-job-${id}`)
  assert.equal(nodes(added).find(node => node.type === 'input' && node.props.type === 'checkbox').props.checked, false)
})
test('late customer measurements do not overwrite values entered while loading', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  let release
  global.fetch = url => url.startsWith('/api/fc/customers?')
    ? new Promise(resolve => { release = resolve })
    : Promise.resolve(Response.json({ drafts: [] }))
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', {
    stock: [], customers: [{ id: 'customer', name: 'Test' }], prices: {}, storeId: 'br', billKind: 'tailoring',
    initialCustomer: { id: 'customer', name: 'Test' }, canManualDiscount: false, onSaved: noop, onClose: noop,
  })
  ui.render(); for (const effect of [...ui.effects]) effect()
  ui.button('02 Garment').props.onClick(); ui.button('+ Add garment').props.onClick()
  const added = ui.render().find(node => node.props?.role === 'group' && node.props['aria-label'] === 'Stitching new service')
  const id = added.props.id.replace('stitching-job-', '')
  ui.find(`Chest ${id}`).props.onChange({ target: { value: '40' } })
  release(Response.json({ customer: { id: 'customer', name: 'Test' }, orders: [], measurementSources: [
    { id: 'old:0', orderId: 'old', garmentType: 'Kurta', label: 'BR-1', measurements: { Chest: '96' }, measurementUnit: 'cm', confirmed: false },
  ] }))
  await new Promise(resolve => setImmediate(resolve))
  ui.render(); ui.effects.at(-1)()
  assert.equal(ui.find(`Chest ${id}`).props.value, '40')
  assert.equal(ui.find(`Measurement units ${id}`).props.value, 'in')
})
test('choosing a garment prefers matching measurements while keeping their units', () => {
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', {
    stock: [], customers: [], prices: {}, storeId: 'br', billKind: 'tailoring', canManualDiscount: false,
    repeatJobs: [
      { type: 'Kurta', quantity: 1, measurements: { Chest: '38' }, measurementUnit: 'in', designPhotos: [], measurementPhotos: [] },
      { type: 'Blouse', quantity: 1, measurements: { Chest: '96' }, measurementUnit: 'cm', designPhotos: [], measurementPhotos: [] },
    ], onSaved: noop, onClose: noop,
  })
  ui.button('02 Garment').props.onClick(); ui.button('+ Add garment').props.onClick()
  const added = ui.render().find(node => node.props?.role === 'group' && node.props['aria-label'] === 'Stitching new service')
  const id = added.props.id.replace('stitching-job-', '')
  assert.equal(ui.find(`Chest ${id}`).props.value, '96')
  ui.find(`Garment ${id}`).props.onChange({ target: { value: 'Kurta' } })
  assert.equal(ui.find(`Chest ${id}`).props.value, '38')
  assert.equal(ui.find(`Measurement units ${id}`).props.value, 'in')
})
test('checkout uses freshly loaded customer measurements instead of a stale customer list', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const profile = { garmentType: 'Kurta', measurements: { Chest: '96' }, measurementUnit: 'cm', orderId: 'old', jobId: 'old', confirmedAt: '2026-11-10' }
  global.fetch = async url => url.startsWith('/api/fc/customers?')
    ? Response.json({ customer: { id: 'customer', name: 'Test', latestMeasurementProfile: profile }, orders: [] })
    : Response.json({ drafts: [] })
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', {
    stock: [], customers: [{ id: 'customer', name: 'Test' }], prices: {}, storeId: 'fc', billKind: 'tailoring',
    canManualDiscount: false, initialCustomer: { id: 'customer', name: 'Test' },
    repeatJobs: [{ type: 'Kurta', quantity: 1, serviceCharge: 0, addons: [], measurements: {}, designPhotos: [], measurementPhotos: [] }],
    onSaved: async () => {}, onClose: noop,
  })
  ui.render(); for (const effect of [...ui.effects]) effect()
  await new Promise(resolve => setImmediate(resolve))
  ui.button('Use saved customer measurements (review units)').props.onClick()
  const chest = ui.render().find(n => n.props?.['aria-label']?.startsWith('Chest '))
  const units = ui.render().find(n => n.props?.['aria-label']?.startsWith('Measurement units '))
  assert.equal(chest.props.value, '96')
  assert.equal(units.props.value, 'cm')
})
test('incomplete checkout can save progress, retain retry ID, close safely and resume all fields in a new checkout', async context => {
  const oldFetch = global.fetch, oldConfirm = global.confirm
  context.after(() => { global.fetch = oldFetch; global.confirm = oldConfirm })
  let stored, failures = 1, closed = 0, confirmations = 0
  global.confirm = () => { confirmations++; return true }
  const writes = []
  global.fetch = async (url, options) => {
    if (options?.method === 'POST') {
      writes.push(JSON.parse(options.body))
      if (failures--) return Response.json({ error: 'Draft save unavailable' }, { status: 503 })
      stored = writes.at(-1)
      return Response.json({ id: stored.id, revision: 1 })
    }
    if (url.includes('&id=')) return Response.json({ draft: { id: stored.id, revision: 1, data: stored.data } })
    if (url.startsWith('/api/fc/drafts')) return Response.json({ drafts: stored ? [{ id: stored.id, revision: 1, updated_at: '2026-11-04', customerName: stored.data.customerName, jobCount: '1' }] : [] })
    return Response.json({ orders: [] })
  }
  const props = { stock: [], customers: [], prices: {}, storeId: 'fc', billKind: 'tailoring', canManualDiscount: true,
    initialCustomer: { id: 'legacy-customer', name: 'Fixture', phone: '123' }, repeatJobs: [{ type: 'Kurta with Trousers', quantity: 1, serviceCharge: 400, addons: [], measurements: { chest: '36' }, designPhotos: ['/design.jpg'] }],
    onSaved: async () => {}, onClose: () => closed++ }
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', props)
  ui.button('03 Design').props.onClick()
  ui.button('Save progress').props.onClick(); await new Promise(resolve => setImmediate(resolve))
  assert.ok(ui.render().some(n => n.props.role === 'alert' && text(n).includes('unavailable')))
  ui.button('Save progress').props.onClick(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes[0].requestId, writes[1].requestId)
  assert.equal(stored.data.customerJobs[0].dueDate, '')
  assert.equal(stored.data.customerJobs[0].designPhotos[0], '/design.jpg')
  assert.equal(stored.data.customerId, 'legacy-customer')
  assert.equal(stored.data.tailoringView, 'design')
  assert.ok(ui.render().some(n => text(n).includes('No bill, payment or stock movement')))
  ui.button('Close').props.onClick()
  assert.equal(closed, 1)
  const reopened = fixture('src/components/fc/UnifiedCheckout.tsx', { ...props, initialCustomer: undefined, repeatJobs: [] })
  reopened.render(); for (const effect of [...reopened.effects]) effect(); await new Promise(resolve => setImmediate(resolve))
  reopened.render().find(n => n.type === 'button' && text(n).startsWith('Saved drafts')).props.onClick()
  reopened.render().find(n => n.type === 'button' && text(n).includes(' · Resume')).props.onClick(); await new Promise(resolve => setImmediate(resolve))
  const job = reopened.render().find(n => n.props.role === 'group' && n.props['aria-label'] === 'Stitching Kurta with Trousers')
  assert.ok(job)
  assert.equal(reopened.button('03 Design').props['aria-current'], 'step')
  assert.ok(reopened.render().some(n => text(n).includes('Draft reopened')))
  assert.ok(!reopened.render().some(n => n.props.role === 'status' && text(n).includes('Changes since the last draft save')))
  const guidance = reopened.render().find(n => n.props?.label === 'Step guidance')
  assert.match(text(guidance), /show the tailor/)
  reopened.button('Next: Details').props.onClick({ detail: 1 })
  assert.ok(reopened.render().some(n => n.props.role === 'status' && text(n).includes('Unsaved changes')))
  assert.match(text(reopened.render().find(n => n.props?.label === 'Draft status')), /Review dates, prices and stock/)
  reopened.button('03 Design').props.onClick()
  reopened.button('Close').props.onClick()
  assert.equal(confirmations, 0)

  delete stored.data.tailoringView
  stored.data.expandedJob = ''
  const legacy = fixture('src/components/fc/UnifiedCheckout.tsx', { ...props, initialCustomer: undefined, repeatJobs: [] })
  legacy.render(); for (const effect of [...legacy.effects]) effect(); await new Promise(resolve => setImmediate(resolve))
  legacy.render().find(n => n.type === 'button' && text(n).startsWith('Saved drafts')).props.onClick()
  legacy.render().find(n => n.type === 'button' && text(n).includes(' · Resume')).props.onClick(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(legacy.button('02 Garment').props['aria-current'], 'step')
  assert.equal(legacy.render().find(n => n.props.role === 'group' && n.props['aria-label'] === 'Stitching Kurta with Trousers').props.hidden, false)
  assert.ok(!legacy.render().some(n => n.props.role === 'status' && text(n).includes('Changes since the last draft save')))
  legacy.button('Close').props.onClick()
  assert.equal(confirmations, 0, 'Reopening an unchanged older draft must not trigger a discard warning')
})
test('Save order persists incomplete edit progress, retries safely and restores it after the form is destroyed', async context => {
  const oldFetch = global.fetch, oldConfirm = global.confirm
  context.after(() => { global.fetch = oldFetch; global.confirm = oldConfirm })
  let stored, failures = 1, closed = 0, confirmations = 0
  const writes = [], checkoutWrites = []
  global.confirm = () => { confirmations++; return true }
  global.fetch = async (url, options) => {
    if (url === '/api/fc/checkout') { checkoutWrites.push(options); throw new Error('Progress must not finalise an order') }
    if (url === '/api/fc/drafts' && options?.method === 'POST') {
      writes.push(JSON.parse(options.body))
      if (failures-- > 0) return Response.json({ error: 'Progress could not be saved' }, { status: 503 })
      stored = { ...writes.at(-1), revision: (stored?.revision || 0) + 1 }
      return Response.json({ id: stored.id, revision: stored.revision })
    }
    if (url.startsWith('/api/fc/drafts')) {
      assert.ok(url.includes(`editOrderId=${order.id}`), 'Edit drafts must be scoped to the original order')
      return Response.json(url.includes('&id=') ? { draft: stored } : { drafts: stored ? [{ id: stored.id, revision: stored.revision, updated_at: '2026-11-23', customerName: 'Test', jobCount: '1' }] : [] })
    }
    return Response.json({ orders: [], profiles: [] })
  }
  const jobId = randomUUID()
  const book = { version: 1, layout: 'landscape', background: 'blank', strokes: [], images: [] }
  const order = { id: randomUUID(), orderNumber: 'BR-progress', checkoutRevision: 7, customerName: 'Test', customerId: 'legacy',
    orderDate: '2026-11-01', discountTotal: 50, advancePaid: 150, totalBill: 150, status: 'Paid', notes: '',
    items: [{ id: randomUUID(), stockId: 'br_fab:sold', itemName: 'Sold fabric', unitType: 'fabric_roll', qty: 2, price: 100 }],
    garments: [{ id: jobId, type: '', quantity: 1, serviceCharge: 0, addonCharges: 0, dueDate: '', instructions: '',
      measurements: {}, measurementUnit: 'cm', measurementsConfirmed: false, designPhotos: ['/design.jpg'], measurementPhotos: [],
      measurementBook: book, addons: [] }] }
  const original = JSON.stringify(order)
  const props = { stock: [], customers: [], prices: {}, storeId: 'br', canManualDiscount: true, editOrder: order,
    onSaved: async () => { throw new Error('Saving progress must not update the order list') }, onClose: () => closed++ }
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', props)
  ui.button('3. Stitching').props.onClick()
  ui.find(`Sleeve Round ${jobId}`).props.onChange({ target: { value: '31.5' } })
  ui.find('Saved bill notes').props.onChange({ target: { value: 'Work in progress; confirm neckline later' } })
  ui.button('Save order').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(ui.render().some(n => n.props?.role === 'alert' && text(n).includes('could not be saved')))
  ui.button('Save order').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes[0].requestId, writes[1].requestId)
  assert.equal(ui.find('Stitching step').props.hidden, false, 'Saving progress stays on the current step')
  assert.equal(stored.data.editing.orderId, order.id)
  assert.equal(stored.data.editing.expectedRevision, 7)
  assert.equal(stored.data.editing.reason, '')
  assert.equal(stored.data.customerJobs[0].type, '')
  assert.equal(stored.data.customerJobs[0].dueDate, '')
  assert.deepEqual(stored.data.customerJobs[0].measurementBook, book)
  assert.deepEqual(stored.data.customerJobs[0].designPhotos, ['/design.jpg'])
  assert.equal(checkoutWrites.length, 0)
  assert.equal(JSON.stringify(order), original, 'The saved bill is untouched')
  ui.button('Close').props.onClick()
  assert.equal(closed, 1)
  assert.equal(confirmations, 0, 'Confirmed saved progress can close safely')
  const reopened = fixture('src/components/fc/UnifiedCheckout.tsx', props)
  reopened.render(); for (const effect of [...reopened.effects]) effect()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(reopened.render().some(n => n.props?.role === 'status' && text(n).includes('Saved progress is available')))
  reopened.render().find(n => n.type === 'button' && text(n).startsWith('Saved progress')).props.onClick()
  reopened.render().find(n => n.type === 'button' && text(n).includes(' · Resume')).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(reopened.find(`Sleeve Round ${jobId}`).props.value, '31.5')
  assert.equal(reopened.find('Saved bill notes').props.value, 'Work in progress; confirm neckline later')
  assert.equal(reopened.find('Stitching step').props.hidden, false)
  reopened.button('Save order').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes.at(-1).id, stored.id)
  assert.equal(writes.at(-1).expectedRevision, 1)
  assert.equal(checkoutWrites.length, 0)
})

test('restoring older edit progress preserves its base revision and blocks overwriting a newer bill', async context => {
  const oldFetch = global.fetch, oldConfirm = global.confirm
  context.after(() => { global.fetch = oldFetch; global.confirm = oldConfirm })
  global.confirm = () => true
  const order = { id: randomUUID(), checkoutRevision: 8, orderNumber: 'BR-updated', customerName: 'Test', orderDate: '2026-11-01', notes: '',
    items: [], garments: [] }
  const data = { orderId: order.id, customerId: '', customerName: 'Test', phone: '', address: '', orderDate: '2026-11-01', advance: '', paymentMode: 'Cash',
    notes: 'Older unfinished work', expandedJob: '', jobSections: {}, discountSelection: {}, lines: [], step: 3,
    customerJobs: [{ id: randomUUID(), type: 'Kurta', quantity: 1, serviceCharge: 500, addonCharges: 0, dueDate: '2026-12-01',
      measurements: {}, measurementUnit: 'in', measurementsConfirmed: false, instructions: '', addons: [], designPhotos: [], measurementPhotos: [] }],
    editing: { orderId: order.id, expectedRevision: 7, reason: 'Add service', preserveDiscount: false } }
  const id = randomUUID(), writes = []
  global.fetch = async (url, options) => {
    if (options?.method) {
      writes.push([url, JSON.parse(options.body)])
      return url === '/api/fc/checkout' ? Response.json({ error: 'Stop after validating the correction request' }, { status: 409 }) : Response.json({ id, revision: 2 })
    }
    return Response.json(url.includes('&id=') ? { draft: { id, revision: 1, data } }
      : { drafts: [{ id, revision: 1, updated_at: '2026-11-23', customerName: 'Test', jobCount: '1' }], orders: [], profiles: [] })
  }
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', { stock: [], customers: [], prices: {}, storeId: 'br', canManualDiscount: true,
    editOrder: order, onSaved: async () => {}, onClose: noop })
  ui.render(); for (const effect of [...ui.effects]) effect()
  await new Promise(resolve => setImmediate(resolve))
  ui.render().find(n => n.type === 'button' && text(n).startsWith('Saved progress')).props.onClick()
  ui.render().find(n => n.type === 'button' && text(n).includes(' · Resume')).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(ui.find('Saved bill notes').props.value, 'Older unfinished work')
  assert.ok(ui.render().some(n => n.props?.role === 'status' && text(n).includes('original order changed')))
  ui.button('Apply order changes').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes.length, 0)
  assert.ok(ui.render().some(n => n.props?.role === 'alert' && text(n).includes('older version')))
  ui.button('Save order').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes[0][0], '/api/fc/drafts')
  assert.equal(writes[0][1].data.editing.expectedRevision, 7, 'Saving must not silently rebase stale edits')
  data.editing.expectedRevision = 0
  const historical = fixture('src/components/fc/UnifiedCheckout.tsx', { stock: [], customers: [], prices: {}, storeId: 'br', canManualDiscount: true,
    editOrder: { ...order, checkoutRevision: undefined }, onSaved: async () => {}, onClose: noop })
  historical.render(); for (const effect of [...historical.effects]) effect()
  await new Promise(resolve => setImmediate(resolve))
  historical.render().find(n => n.type === 'button' && text(n).startsWith('Saved progress')).props.onClick()
  historical.render().find(n => n.type === 'button' && text(n).includes(' · Resume')).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  historical.button('Apply order changes').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes.at(-1)[0], '/api/fc/checkout')
  assert.equal(writes.at(-1)[1].expectedRevision, 0, 'Historical bills without a stored revision use the existing zero-revision contract')
})

test('notes-only edits warn before replacement and a malformed save acknowledgement never permits a safe close', async context => {
  const oldFetch = global.fetch, oldConfirm = global.confirm
  context.after(() => { global.fetch = oldFetch; global.confirm = oldConfirm })
  let confirmations = 0, closed = 0, detailReads = 0, acknowledge = false
  const id = randomUUID(), writes = []
  global.confirm = () => { confirmations++; return false }
  global.fetch = async (url, options) => {
    if (options?.method === 'POST') {
      assert.equal(url, '/api/fc/drafts')
      writes.push(JSON.parse(options.body))
      return Response.json(acknowledge ? { id: writes.at(-1).id, revision: 1 } : {})
    }
    if (url.includes('&id=')) detailReads++
    return Response.json({ drafts: [{ id, revision: 1, updated_at: '2026-11-23', customerName: '', jobCount: '0' }], orders: [], profiles: [] })
  }
  const ui = fixture('src/components/fc/UnifiedCheckout.tsx', { stock: [], customers: [], prices: {}, storeId: 'br', canManualDiscount: true,
    editOrder: { id: randomUUID(), checkoutRevision: 7, orderNumber: 'BR-notes', customerName: '', notes: '', items: [], garments: [] },
    onSaved: async () => {}, onClose: () => closed++ })
  ui.render(); for (const effect of [...ui.effects]) effect()
  await new Promise(resolve => setImmediate(resolve))
  ui.find('Saved bill notes').props.onChange({ target: { value: 'Only unsaved notes so far' } })
  ui.render().find(n => n.type === 'button' && text(n).startsWith('Saved progress')).props.onClick()
  ui.render().find(n => n.type === 'button' && text(n).includes(' · Resume')).props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(confirmations, 1)
  assert.equal(detailReads, 0)
  assert.equal(ui.find('Saved bill notes').props.value, 'Only unsaved notes so far')
  ui.button('Save order').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(ui.render().some(n => n.props?.role === 'alert' && text(n).includes('did not confirm saved progress')))
  ui.button('Close').props.onClick()
  assert.equal(closed, 0)
  assert.equal(confirmations, 2)
  acknowledge = true
  ui.button('Save order').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(writes[0].requestId, writes[1].requestId)
  ui.button('Close').props.onClick()
  assert.equal(closed, 1)
  assert.equal(confirmations, 2)
})

test('customer ID validation preserves text identities but rejects missing, whitespace and control characters', () => {
  const { validOfflineCustomerId } = appModule('@/lib/offline-customer-id')
  assert.equal(validOfflineCustomerId('legacyFirestoreCustomerId'), true)
  assert.equal(validOfflineCustomerId(randomUUID()), true)
  for (const id of ['', ' ', ' padded ', null, 123, 'x\n', 'x'.repeat(201)]) assert.equal(validOfflineCustomerId(id), false)
})
