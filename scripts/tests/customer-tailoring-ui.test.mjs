import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
function load(file, overrides = {}) {
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', code)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}
function fixture(file, props, mocks = {}) {
  const states = [], refs = [], effects = []
  let index = 0, refIndex = 0
  const React = { useEffect(effect) { effects.push(effect) }, useMemo(factory) { return factory() }, useRef(initial) { return refs[refIndex++] ||= { current: initial } },
    useState(initial) { const i = index++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] } }
  const Component = load(file, { react: React, '../StockPriceGuidance': { __esModule: true, default: () => null }, ...mocks }).default
  const render = () => { index = 0; refIndex = 0; effects.length = 0; return nodes(Component(props)) }
  const find = label => render().find(node => node.props?.['aria-label'] === label)
  const click = async label => { const button = render().find(node => node.type === 'button' && text(node) === label); assert.ok(button, label); await button.props.onClick({ detail: 0 }); await new Promise(resolve => setImmediate(resolve)) }
  return { render, find, click, effects, props }
}
const helpers = appModule('@/lib/customer-tailoring')
const job = { id: 'job', type: 'Kurta', quantity: 1, dueDate: '2026-11-10', serviceCharge: 500, addonCharges: 0, addons: [], measurements: { Chest: '38', 'Cross Back': '14', 'Fork': '11' }, measurementPhotos: ['sheet'], measurementUnit: 'cm', measurementsConfirmed: true, instructions: '', designPhotos: [] }
const order = { storeId: 'br', id: 'request', orderNumber: 'BR-T-1', customerId: 'person-a', customerName: 'Same Name', phone: '9876543210', totalBill: 500, advancePaid: 100, billKind: 'tailoring', checkoutRevision: 1, items: [], garments: [job], status: 'Taken', unifiedCheckout: true }

test('customer app details preserve design references but cannot duplicate online payments or use store repricing and refunds', () => {
  const noop = { __esModule: true, default: () => null }
  const ui = fixture('src/components/fc/UnifiedOrderDetail.tsx', {
    order: { ...order, source: 'customer-app', appOrderRef: 'PSK-APP', shopifyOrderName: '#1000', fulfillment: [] },
    onClose() {}, onSaved: async () => {}, canCancel: true, onEdit() {},
  }, {
    '@/lib/utils': {}, './ReadymadeBill': noop, './MeasurementImageReader': noop, './MeasurementDrawing': noop,
    './TailoringJobProgress': noop, './MaterialPhoto': noop, '../readymade/QCPhotoCapture': noop,
  })
  assert.equal(ui.find('Receive additional payment'), undefined)
  assert.ok(!ui.render().some(node => node.type === 'button' && /Cancel entire bill|Remove incorrect entry/.test(text(node))))
  assert.match(text(ui.render()), /Online order.*tailoring deposit/s)
  assert.match(text(ui.render()), /Shopify \/ Razorpay/)
  const marker = ui.render().find(node => node.props?.order?.appOrderRef === 'PSK-APP' && !node.props.job)
  assert.ok(marker)
  assert.equal(ui.find('Saved Chest job').props.value, '38')
})

test('customer app quotes are visibly unbilled and cannot start production', () => {
  const noop = { __esModule: true, default: () => null }
  const progress = { __esModule: true, default: () => null }
  const ui = fixture('src/components/fc/UnifiedOrderDetail.tsx', {
    order: { ...order, source: 'customer-app', appIntakeKind: 'quote', quoteEstimate: 1500, totalBill: 0, advancePaid: 0, fulfillment: [] },
    onClose() {}, onSaved: async () => {}, canCancel: true,
  }, {
    '@/lib/utils': {}, './ReadymadeBill': noop, './MeasurementImageReader': noop, './MeasurementDrawing': noop,
    './TailoringJobProgress': progress, './MaterialPhoto': noop, '../readymade/QCPhotoCapture': noop,
  })
  assert.match(text(ui.render()), /Quote request only: no sale, payment or stock deduction/)
  assert.match(text(ui.render()), /Working estimate:.*1,500.*not billed/)
  assert.equal(ui.render().find(node => node.type === progress.default).props.disabled, true)
})

test('quick delivery-date editing is passed for users allowed to manage tailoring', () => {
  const progress = { __esModule: true, default: () => null }
  const mocks = {
    '@/lib/utils': {}, './ReadymadeBill': progress, './MeasurementImageReader': progress, './MeasurementDrawing': progress,
    './TailoringJobProgress': progress, './MaterialPhoto': progress, '../readymade/QCPhotoCapture': progress,
  }
  const props = { order: { ...order, fulfillment: [] }, onClose() {}, onSaved: async () => {}, canCancel: false }
  const staff = fixture('src/components/fc/UnifiedOrderDetail.tsx', { ...props, canRescheduleDueDate: true }, mocks)
  const staffJob = staff.render().find(node => node.type === progress.default && node.props.job)
  assert.equal(staffJob.props.canRescheduleDueDate, true)

  const unauthorized = fixture('src/components/fc/UnifiedOrderDetail.tsx', props, mocks)
  const unauthorizedJob = unauthorized.render().find(node => node.type === progress.default && node.props.job)
  assert.equal(unauthorizedJob.props.canRescheduleDueDate, false)
})

test('quick delivery-date save sends the selected garment and date through the tailoring API', async context => {
  const updated = { ...order, checkoutRevision: 2, garments: [{ ...job, dueDate: '2026-12-20' }] }
  let request
  context.mock.method(global, 'fetch', async (_, options) => {
    request = JSON.parse(options.body)
    return Response.json({ order: updated })
  })
  let saved
  const ui = fixture('src/components/fc/TailoringJobProgress.tsx', {
    order, job, canRescheduleDueDate: true, onSaved: async value => { saved = value },
  }, {
    '@/lib/create-uuid': { createUuid: () => 'request-id' },
    '@/lib/utils': {},
    '@/lib/tailor-list': { loadTailorList: async () => ({ tailors: [] }) },
  })
  ui.find(`New delivery date ${job.id}`).props.onChange({ target: { value: '2026-12-20' } })
  await ui.click('Save delivery date')
  assert.equal(request.action, 'reschedule_due_date')
  assert.equal(request.orderId, order.id)
  assert.equal(request.jobId, job.id)
  assert.equal(request.dueDate, '2026-12-20')
  assert.equal(request.requestId, 'request-id')
  assert.equal(saved.garments[0].dueDate, '2026-12-20')
})

test('customer name refresh updates an open bill without resetting pending measurements or payments', async () => {
  const noop = { __esModule: true, default: () => null }
  const bill = { __esModule: true, default: () => null }
  const ui = fixture('src/components/fc/UnifiedOrderDetail.tsx', {
    order: { ...order, fulfillment: [], customerNameProfile: { id: 'person-a', revision: 1 } },
    onClose() {}, onSaved: async () => {}, canCancel: false,
  }, {
    '@/lib/utils': {}, './ReadymadeBill': bill, './MeasurementImageReader': noop, './MeasurementDrawing': noop,
    './TailoringJobProgress': noop, './MaterialPhoto': noop, '../readymade/QCPhotoCapture': noop,
  })
  ui.find('Saved Chest job').props.onChange({ target: { value: '40' } })
  ui.find('Receive additional payment').props.onChange({ target: { value: '150' } })
  ui.props.order = { ...ui.props.order, customerName: 'Corrected name', customerNameProfile: { id: 'person-a', revision: 2 } }
  assert.match(text(ui.render()), /Corrected name/)
  assert.equal(ui.find('Saved Chest job').props.value, '40')
  assert.equal(ui.find('Receive additional payment').props.value, '150')
  await ui.click('Print / view bill')
  const receipt = ui.render().find(node => node.type === bill.default).props.order
  assert.equal(receipt.customerName, 'Corrected name')
  assert.equal(receipt.totalBill, 500)
  assert.equal(receipt.advancePaid, 100)
  assert.equal(ui.props.order.checkoutRevision, 1)
})

test('customer name polling refreshes the same bill revision and survives later financial saves', async context => {
  const noop = { __esModule: true, default: () => null }
  const previousWindow = global.window, previousDocument = global.document
  let refresh, cleanup
  global.window = { setInterval(callback) { refresh = callback; return 1 }, clearInterval() {}, addEventListener() {}, removeEventListener() {} }
  global.document = { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} }
  context.after(() => {
    cleanup?.()
    if (previousWindow === undefined) delete global.window; else global.window = previousWindow
    if (previousDocument === undefined) delete global.document; else global.document = previousDocument
  })
  context.mock.method(global, 'fetch', async (_, options) => Response.json({
    order: options?.method === 'PATCH' ? { ...order, checkoutRevision: 2, advancePaid: 150, fulfillment: [] }
      : { ...order, fulfillment: [], customerName: 'Latest name', customerNameProfile: { id: 'person-a', revision: 2 } },
  }))
  const ui = fixture('src/components/fc/UnifiedOrderDetail.tsx', {
    order: { ...order, fulfillment: [], customerNameProfile: { id: 'person-a', revision: 1 } },
    onClose() {}, onSaved: async () => {}, canCancel: false,
  }, {
    '@/lib/utils': {}, './ReadymadeBill': noop, './MeasurementImageReader': noop, './MeasurementDrawing': noop,
    './TailoringJobProgress': noop, './MaterialPhoto': noop, '../readymade/QCPhotoCapture': noop,
    '@/lib/read-polling': { createReadPollingPolicy: () => ({ start: () => true, success() {}, failure() {} }) },
  })
  ui.render(); cleanup = ui.effects[1]()
  await refresh()
  assert.match(text(ui.render()), /Latest name/)
  ui.find('Receive additional payment').props.onChange({ target: { value: '50' } })
  await ui.click('Record payment')
  assert.match(text(ui.render()), /Latest name/)
  await ui.click('Print / view bill')
  const receipt = ui.render().find(node => node.type === noop.default && node.props.order).props.order
  assert.equal(receipt.customerName, 'Latest name')
  assert.equal(receipt.advancePaid, 150)
})

function checkoutFixture(props) {
  const noop = { __esModule: true, default: () => null }
  return fixture('src/components/fc/UnifiedCheckout.tsx', {
    stock: [], customers: [], prices: {}, storeId: 'br', canManualDiscount: false, onSaved: async () => {}, onClose() {},
    initialCustomer: { id: 'person-a', name: 'Same Name', phone: '9876543210' }, ...props,
  }, {
    '@/lib/unified-checkout': load('src/lib/unified-checkout.ts'), '@/lib/utils': {},
    '@/lib/offline-discounts': load('src/lib/offline-discounts.ts'), '@/lib/offline-bill': load('src/lib/offline-bill.ts'),
    '@/lib/garment-measurements': load('src/lib/garment-measurements.ts'), '@/lib/scan-sale-handoff': {},
    './DiscountCheckout': noop, './CheckoutCustomerFields': noop, '../BarcodeScanListener': noop,
    '../BarcodeScanner': noop, './ReadymadeBill': noop, './MeasurementImageReader': noop,
    './CheckoutBatchScanner': noop, './StitchingSetupCard': noop,
  })
}

test('product checkout submits only sold items under the stable customer ID', async context => {
  const calls = [], oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async (url, options) => {
    if (url.startsWith('/api/inventory/fabric-selling')) return Response.json({ profiles: [] })
    calls.push(JSON.parse(options.body))
    return Response.json({ order: { ...order, billKind: 'product', garments: [], totalBill: 100, advancePaid: 100 } })
  }
  const ui = checkoutFixture({ billKind: 'product', stock: [{ id: 'fabric', name: 'Fabric', stockMeters: 10, sellingPrice: 100, itemType: 'Fabric' }] })
  ui.render(); ui.effects[1](); await new Promise(resolve => setImmediate(resolve))
  await ui.click('Add fabric · 10 m')
  ui.find('Quantity Fabric').props.onChange({ target: { value: '1' } })
  await ui.click('Next: Products'); await ui.click('Next: Review'); await ui.click('Next: Payment'); await ui.click('Pay & complete')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].billKind, 'product')
  assert.equal(calls[0].customerId, 'person-a')
  assert.equal(calls[0].items.length, 1)
  assert.deepEqual(calls[0].items[0].jobs, [])
  assert.deepEqual(calls[0].customerJobs, [])
})

test('new product customer is saved by explicit UUID before billing and duplicate-phone warning never merges profiles', async context => {
  const calls = [], oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async (url, options) => {
    if (url.startsWith('/api/inventory/fabric-selling')) return Response.json({ profiles: [] })
    const body = JSON.parse(options.body); calls.push({ url, body })
    if (url === '/api/fc/customers') {
      if (!body.acknowledgeDuplicatePhone) return Response.json({ code: 'duplicate_phone', error: 'Phone belongs to another customer' }, { status: 409 })
      return Response.json({ customer: { id: body.customerId, name: body.name, phone: body.phone } })
    }
    return Response.json({ order: { ...order, billKind: 'product', garments: [], totalBill: 100 } })
  }
  const ui = checkoutFixture({ billKind: 'product', initialCustomer: { name: 'Same Name', phone: '9876543210', id: '' }, stock: [{ id: 'fabric', name: 'Fabric', stockMeters: 10, sellingPrice: 100, itemType: 'Fabric' }] })
  ui.render(); ui.effects[1](); await new Promise(resolve => setImmediate(resolve))
  await ui.click('Add fabric · 10 m'); ui.find('Quantity Fabric').props.onChange({ target: { value: '1' } })
  await ui.click('Next: Products'); await ui.click('Next: Review'); await ui.click('Next: Payment'); await ui.click('Pay & complete')
  assert.equal(calls.length, 1)
  assert.ok(ui.find('Keep separate customer with shared phone'))
  ui.find('Keep separate customer with shared phone').props.onChange({ target: { checked: true } })
  await ui.click('Next: Products'); await ui.click('Next: Review'); await ui.click('Next: Payment'); await ui.click('Pay & complete')
  assert.equal(calls.length, 3)
  assert.equal(calls[0].body.customerId, calls[1].body.customerId)
  assert.equal(calls[1].body.customerId, calls[2].body.customerId)
  assert.equal(calls[1].body.acknowledgeDuplicatePhone, true)
  assert.equal(calls[2].body.billKind, 'product')
})

test('separate tailoring references purchased material without sale lines or enabled stock scanning', async context => {
  const calls = [], oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async (_, options) => {
    calls.push(JSON.parse(options.body)); return Response.json({ order })
  }
  const product = { ...order, id: 'product', billKind: 'product', purchaseId: 'visit', items: [{ id: 'material', itemName: 'Fabric', qty: 2.5, unitType: 'fabric_roll' }], garments: [] }
  const ui = checkoutFixture({ billKind: 'tailoring', relatedProductOrder: product, repeatJobs: [{ ...job, tailoringStage: 'Delivered', tailorName: 'Old tailor', tailoringHistory: [{ stage: 'Delivered' }] }] })
  const input = ui.render().find(node => node.props?.onSelect && node.props.jobId)
  const id = input.props.jobId
  assert.notEqual(id, job.id)
  input.props.onSelect('product', 'material')
  ui.find(`Delivery ${id}`).props.onChange({ target: { value: '2026-11-10' } })
  const listener = ui.render().find(node => node.props?.onScan && 'enabled' in node.props)
  assert.equal(listener.props.enabled, false)
  await ui.click('Next: Garment'); await ui.click('Next: Design'); await ui.click('Next: Details'); await ui.click('Next: Review'); await ui.click('Next: Payment'); await ui.click('Take advance & save order')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].expectedTotal, 500)
  assert.equal(calls[0].billKind, 'tailoring')
  assert.equal(calls[0].purchaseId, 'visit')
  assert.equal(calls[0].relatedProductOrderId, 'product')
  assert.deepEqual(calls[0].items, [])
  assert.equal(calls[0].customerJobs[0].sourceOrderId, 'product')
  assert.equal(calls[0].customerJobs[0].sourceLineId, 'material')
  assert.equal(calls[0].customerJobs[0].measurementsConfirmed, false)
  assert.equal(calls[0].customerJobs[0].tailoringStage, undefined)
  assert.equal(calls[0].customerJobs[0].tailorName, undefined)
  assert.equal(job.measurementsConfirmed, true)
})

test('same-name customers remain isolated by ID across bills and full measurement histories', () => {
  const second = { ...order, id: 'request-2', customerId: 'person-b', phone: '9988776655' }
  assert.deepEqual(helpers.linkedCustomerOrders([order, second], 'person-a'), [order])
  const history = helpers.orderMeasurementHistory([order])
  assert.equal(history[0].measurements.Fork, '11')
  assert.equal(history[0].measurementUnit, 'cm')
  assert.deepEqual(history[0].measurementPhotos, ['sheet'])
  assert.equal(helpers.customerPending(order), 400)
  assert.equal(helpers.customerPending({ ...order, status: 'Cancelled' }), 0)
})

test('all-bills groups only matching customer IDs without combining anonymous or same-name customers', () => {
  const product = { id: 'product', customerId: 'person-a', customerName: 'Adwait' }
  const tailoring = { id: 'tailoring', customerId: 'person-a', customerName: 'ADWAIT' }
  const other = { id: 'other', customerId: 'person-b', customerName: 'Adwait' }
  const anonymous = [{ id: 'old-1', customerName: 'Adwait' }, { id: 'old-2', customerName: 'Adwait' }]
  const groups = helpers.groupBillsByCustomer([product, other, ...anonymous, tailoring])
  assert.deepEqual(groups.map(group => group.orders.map(bill => bill.id)), [
    ['product', 'tailoring'], ['other'], ['old-1'], ['old-2'],
  ])
})

test('merge requires verified distinct profiles and sends their IDs and revisions', async context => {
  const calls = []
  context.mock.method(global, 'fetch', async (_url, options) => {
    calls.push(JSON.parse(options.body))
    return Response.json({ ordersMoved: 1 })
  })

  let refreshed = 0, closed = 0
  const ui = fixture('src/components/fc/CustomerMergeDialog.tsx', {
    customers: [{ id: 'a', name: 'Adwait', phone: '111', profileRevision: 2, updatedAt: 'one' },
      { id: 'b', name: 'ADWAIT', phone: '222', profileRevision: 3, updatedAt: 'two' }],
    onClose: () => { closed++ }, onMerged: async () => { refreshed++ },
  })
  ui.find('Profile to keep').props.onChange({ target: { value: 'a' } })
  ui.find('Duplicate to combine').props.onChange({ target: { value: 'b' } })
  const button = () => ui.render().find(node => node.type === 'button' && text(node) === 'Merge verified customers')
  assert.equal(button().props.disabled, true)
  await button().props.onClick()
  assert.equal(calls.length, 0)
  ui.find('I verified these are the same person').props.onChange({ target: { checked: true } })
  await button().props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls.length, 1)
  assert.deepEqual({ targetId: calls[0].targetId, sourceId: calls[0].sourceId, targetRevision: calls[0].targetRevision,
    sourceRevision: calls[0].sourceRevision, targetUpdatedAt: calls[0].targetUpdatedAt, sourceUpdatedAt: calls[0].sourceUpdatedAt, confirmed: calls[0].confirmed },
  { targetId: 'a', sourceId: 'b', targetRevision: 2, sourceRevision: 3, targetUpdatedAt: 'one', sourceUpdatedAt: 'two', confirmed: true })
  assert.equal(refreshed, 1)
  assert.equal(closed, 1)
})

test('a successful merge with a failed list refresh stays visible and cannot be repeated', async context => {
  const noop = { __esModule: true, default: () => null }
  const mergeComponent = { __esModule: true, default: () => null }
  const customers = [{ id: 'a', name: 'Keep' }, { id: 'b', name: 'Duplicate' }]
  let silent
  const list = fixture('src/components/fc/FCCustomers.tsx', {
    customers, orders: [], canMerge: true, onRefresh: async value => { silent = value; return false },
  }, { './CustomerWorkspace': noop, './CustomerMergeDialog': mergeComponent })
  await list.click('Merge customers')
  const onMerged = list.render().find(node => node.type === mergeComponent.default).props.onMerged
  context.mock.method(global, 'fetch', async () => Response.json({ ordersMoved: 1 }))
  let closed = false
  const dialog = fixture('src/components/fc/CustomerMergeDialog.tsx', {
    customers, onMerged, onClose: () => { closed = true },
  })
  dialog.find('Profile to keep').props.onChange({ target: { value: 'a' } })
  dialog.find('Duplicate to combine').props.onChange({ target: { value: 'b' } })
  dialog.find('I verified these are the same person').props.onChange({ target: { checked: true } })
  await dialog.click('Merge verified customers')
  assert.equal(silent, true)
  assert.equal(closed, false)
  assert.ok(dialog.render().some(node => node.props?.role === 'alert' && text(node).includes('Customers were merged, but the list could not refresh')))
  assert.equal(dialog.render().find(node => node.type === 'button' && text(node) === 'Merged').props.disabled, true)
})

test('new customer form warns on matching names regardless of capitalization', async () => {
  const noop = { __esModule: true, default: () => null }
  const ui = fixture('src/components/fc/FCCustomers.tsx', {
    customers: [{ id: 'existing', name: 'ADWAIT', phone: '111' }],
    orders: [], onAddCustomer: async () => {},
  }, { './CustomerWorkspace': noop, './CustomerMergeDialog': noop })
  await ui.click('+ Add Customer')
  ui.find('New customer name').props.onChange({ target: { value: 'adwait' } })
  assert.ok(ui.render().some(node => text(node).includes('ignoring capital letters')))
})

test('new customer form requires explicit confirmation after a duplicate-phone response', async () => {
  const noop = { __esModule: true, default: () => null }
  const calls = []
  const ui = fixture('src/components/fc/FCCustomers.tsx', {
    customers: [], orders: [], onAddCustomer: async value => {
      calls.push(value)
      if (!value.acknowledgeDuplicatePhone) throw Object.assign(new Error('Phone already in use'), { code: 'duplicate_phone' })
    },
  }, { './CustomerWorkspace': noop, './CustomerMergeDialog': noop })
  await ui.click('+ Add Customer')
  ui.find('New customer name').props.onChange({ target: { value: 'Another person' } })
  ui.render().find(node => node.props?.placeholder === 'Phone number').props.onChange({ target: { value: '9123456789' } })
  await ui.click('Add Customer')
  assert.equal(calls[0].acknowledgeDuplicatePhone, false)
  const checkbox = ui.render().find(node => node.type === 'input' && node.props.type === 'checkbox')
  assert.ok(checkbox)
  checkbox.props.onChange({ target: { checked: true } })
  await ui.click('Add Customer')
  assert.equal(calls[1].acknowledgeDuplicatePhone, true)
  assert.ok(!ui.render().some(node => text(node) === 'New Customer'))
})

test('tailoring queue tracks individual jobs and filters assigned tailor/stage without product sale tasks', async () => {
  const props = { orders: [order, { ...order, id: 'other-request', orderNumber: 'BR-T-2', garments: [{ ...job, id: 'second', tailorName: 'Tailor B', tailoringStage: 'Sent to tailor' }] }, { ...order, id: 'product', billKind: 'product', garments: [] }], onOpen() {} }
  const ui = fixture('src/components/fc/TailoringQueue.tsx', props)
  assert.ok(ui.render().some(node => text(node) === '2 garment job(s)'))
  ui.find('Tailoring tailor filter').props.onChange({ target: { value: 'Tailor B' } })
  assert.ok(ui.render().some(node => text(node) === '1 garment job(s)'))
  ui.find('Tailoring stage filter').props.onChange({ target: { value: 'Received from tailor' } })
  assert.ok(ui.render().some(node => text(node).includes('No tailoring jobs match')))
})

test('store floor loads BR history including delivered jobs and only admins see payout controls', async context => {
  const requests = []
  context.mock.method(global, 'fetch', async url => {
    requests.push(url)
    if (url.startsWith('/api/fc/profit')) return Response.json({ lines: [{ orderId: order.id, id: job.id, quantity: 1, netRevenue: 8050, unitCost: 2000, tailorName: 'Tailor A', tailoringStage: 'Delivered' }] })
    if (url.startsWith('/api/fc/tailor-payments')) return Response.json({ payments: [] })
    if (url.startsWith('/api/fc/order-expenses')) return Response.json({ expenses: [] })
    return Response.json({ orders: [{ ...order, garments: [{ ...job, tailorName: 'Tailor A', tailoringStage: 'Delivered' }] }] })
  })

  for (const isAdmin of [false, true]) {
    let opened
    const ui = fixture('src/components/fc/TailoringQueue.tsx', {
      orders: [], storeId: 'br', floor: { isAdmin, revision: 0 }, onOpen(value) { opened = value },
    })
    ui.render()
    ui.effects.forEach(effect => effect())
    await new Promise(resolve => setImmediate(resolve))
    assert.match(text(ui.render()), /BR Tailor Floor/)
    assert.match(text(ui.render()), /Delivered/)
    assert.equal(text(ui.render()).includes('Payments & margin'), isAdmin)
    const finance = ui.render().find(node => typeof node.type === 'function' && 'hasTailor' in node.props)
    assert.equal(!!finance, isAdmin)
    if (isAdmin) {
      const render = props => { const expand = node => node == null || typeof node !== 'object' ? node : Array.isArray(node) ? node.map(expand)
        : typeof node.type === 'function' && node.type.name === 'Figures' ? expand(node.type(node.props)) : { ...node, props: { ...node.props, children: expand(node.props?.children) } }
      return text(expand(finance.type(props))) }
      const shown = render(finance.props)
      for (const value of ['8,050', '2,000', '6,050', '75.2%', 'Tailor not paid', 'Mark tailor paid']) assert.ok(shown.includes(value), value)
      const extra = render({ ...finance.props, extras: [{ id: 'e1', order_id: order.id, description: 'Embroidery', amount: 500, created_at: '2026-12-19T10:00:00Z' }] })
      for (const value of ['Embroidery', '5,550', '68.9%']) assert.ok(extra.includes(value), value)
      const second = { ...finance.props.line, id: 'job-2', netRevenue: 1000, unitCost: null }
      const multi = render({ ...finance.props, orderLines: [finance.props.line, second] })
      assert.match(multi, /Whole order \(2 outfits\)/); assert.match(multi, /some costs not set/)
      const paid = render({ ...finance.props, payment: { order_id: order.id, job_id: job.id, amount: 2000, reference: 'UPI 991', paid_at: '2026-12-19T10:00:00Z' } })
      assert.match(paid, /Tailor paid/); assert.match(paid, /UPI 991/); assert.doesNotMatch(paid, /Mark tailor paid/)
    }
    const jobCard = ui.render().find(node => node.type === 'button' && text(node).includes('BR-T-1'))
    jobCard.props.onClick()
    assert.equal(opened.id, order.id)
    if (isAdmin) {
      ui.find('Search tailoring jobs').props.onChange({ target: { value: 'BR-T-1' } })
      await ui.click('Weekly tally')
      assert.match(text(ui.render()), /Sent this week/)
      assert.ok(!ui.render().some(node => node.props?.['aria-label'] === 'Search tailoring jobs'))
      await ui.click('Payments & margin')
      assert.ok(ui.render().some(node => typeof node.type === 'function' && node.props?.storeId === 'br'))
      await ui.click('Tailor cost per outfit')
      const ratesPanel = () => ui.render().find(node => node.type === 'section' && node.props['aria-label'] === 'Tailor cost per outfit')
      assert.equal(ratesPanel().props.hidden, false)
      await ui.click('Jobs')
      assert.equal(ratesPanel().props.hidden, true)
      assert.equal(ui.find('Search tailoring jobs').props.value, 'BR-T-1')
    }
  }
  assert.deepEqual(requests, ['/api/fc/tailoring?storeId=br', '/api/fc/tailoring?storeId=br', '/api/fc/profit?storeId=br&tailoring=1', '/api/fc/tailors', '/api/fc/order-expenses?storeId=br', '/api/fc/tailor-payments?storeId=br'])
})

test('tailoring finance marks only the selected returned outfit paid and uses weighted margin', async context => {
  const purchases = [
    { orderId: 'br-1', orderNumber: 'BR-1', id: 'outfit-1', name: 'Kurta', type: 'tailoring', quantity: 1, netRevenue: 900, unitCost: 300, tailorName: 'Tailor A', tailoringStage: 'Ready' },
    { orderId: 'br-1', orderNumber: 'BR-1', id: 'outfit-2', name: 'Blouse', type: 'tailoring', quantity: 1, netRevenue: 100, unitCost: 50, tailorName: 'Tailor A', tailoringStage: 'Sent to tailor' },
  ]
  const writes = []
  context.mock.method(global, 'fetch', async (url, options) => {
    if (url.startsWith('/api/fc/profit')) return Response.json({ lines: purchases, excludedBills: 0 })
    if (options?.method !== 'POST') return Response.json({ payments: [] })
    writes.push(JSON.parse(options.body))
    return Response.json({ payment: { order_id: 'br-1', job_id: 'outfit-1', amount: 300, reference: 'Cash slip 21', paid_at: '2026-12-19T10:00:00Z' } })
  })
  const ui = fixture('src/components/fc/TailorOrderFinance.tsx', { storeId: 'br', orderId: 'br-1' })
  ui.render(); ui.effects.forEach(effect => effect()); await new Promise(resolve => setImmediate(resolve))
  const totals = ui.render().find(node => typeof node.type === 'function' && node.props.lines)
  assert.match(text(totals.type(totals.props)), /65\.0%/)
  assert.equal(ui.render().filter(node => node.type === 'button' && text(node).startsWith('Pay Tailor A')).length, 1)
  await ui.click(text(ui.render().find(node => node.type === 'button' && text(node).startsWith('Pay Tailor A'))))
  ui.find('Payment reference').props.onChange({ target: { value: 'Cash slip 21' } })
  await ui.render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(writes, [{ orderId: 'br-1', jobId: 'outfit-1', amount: 300, reference: 'Cash slip 21' }])
  assert.ok(ui.render().some(node => text(node) === '✓ Tailor paid'))
  assert.ok(ui.render().some(node => text(node) === 'Still with tailor · pay after it comes back'))
})

test('assigning a tailor only offers the saved tailor list and does not show tailor pay', async context => {
  const oldFetch = global.fetch, calls = []
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async (url, options) => {
    if (String(url) === '/api/fc/tailors') return Response.json({ tailors: ['Allaudin', 'Azim'], rates: { Azim: { kurta: 350 } } })
    calls.push(JSON.parse(options.body)); return Response.json({ order })
  }
  appModule('@/lib/tailor-list').loadTailorList(true)
  const ui = fixture('src/components/fc/TailoringJobProgress.tsx', { order, job: { ...job, type: 'Kurta', tailorName: 'Azim Bhai', tailoringStage: 'Assigned' }, onSaved: async () => {} }, { '@/lib/utils': {} })
  ui.render(); ui.effects.forEach(effect => effect()); await new Promise(resolve => setImmediate(resolve))
  const select = ui.find(`Assigned tailor ${job.id}`)
  assert.equal(select.type, 'select')
  assert.deepEqual(nodes(select.props.children).filter(node => node.type === 'option' && node.props.value).map(node => node.props.value), ['Allaudin', 'Azim'])
  assert.equal(select.props.value, '')
  assert.ok(text(ui.render()).includes('“Azim Bhai” is not on the tailor list'))
  assert.equal(ui.render().find(node => node.type === 'button' && text(node) === 'Update assigned tailor').props.disabled, true)
  select.props.onChange({ target: { value: 'Azim' } })
  assert.ok(!text(ui.render()).includes('₹350'))
  await ui.click('Update assigned tailor')
  assert.equal(calls[0].action, 'assign')
  assert.equal(calls[0].tailorName, 'Azim')
})

test('tailoring action preserves one request ID on retry and marks received separately from QC', async context => {
  const calls = []
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  let fail = true, saved
  global.fetch = async (_, options) => { calls.push(JSON.parse(options.body)); return fail ? Response.json({ error: 'Connection failed' }, { status: 503 }) : Response.json({ order: { ...order, checkoutRevision: 2, garments: [{ ...job, tailoringStage: 'Received from tailor' }] } }) }
  const ui = fixture('src/components/fc/TailoringJobProgress.tsx', { order, job: { ...job, tailorName: 'Tailor A', tailoringStage: 'Sent to tailor' }, onSaved: async updated => { saved = updated } }, { '@/lib/utils': {} })
  const oldConfirm = global.confirm; global.confirm = () => true; context.after(() => { global.confirm = oldConfirm })
  await ui.click('Received from tailor')
  assert.ok(ui.render().some(node => node.props?.role === 'alert'))
  fail = false
  await ui.click('Received from tailor')
  assert.equal(calls[0].requestId, calls[1].requestId)
  assert.equal(calls[1].action, 'receive')
  assert.equal(saved.garments[0].tailoringStage, 'Received from tailor')
})

test('QC submits an explicit outcome with evidence and delivery uses a separate handover action', async context => {
  const oldFetch = global.fetch, oldConfirm = global.confirm, calls = []
  context.after(() => { global.fetch = oldFetch; global.confirm = oldConfirm })
  global.confirm = () => true
  global.fetch = async (_, options) => { calls.push(JSON.parse(options.body)); return Response.json({ order }) }
  const mockUtils = { '@/lib/utils': { compressImage: async () => 'data:image/jpeg;base64,aA==' } }
  const qc = fixture('src/components/fc/TailoringJobProgress.tsx', { order, job: { ...job, tailoringStage: 'Received from tailor' }, onSaved: async () => {} }, mockUtils)
  await qc.find('QC photos job').props.onChange({ target: { files: [{}], value: '' } })
  await new Promise(resolve => setImmediate(resolve))
  await qc.click('Pass QC')
  assert.equal(calls[0].action, 'qc')
  assert.equal(calls[0].passed, true)
  assert.equal(calls[0].photos.length, 1)
  const delivery = fixture('src/components/fc/TailoringJobProgress.tsx', { order: { ...order, advancePaid: 500 }, job: { ...job, tailoringStage: 'Ready' }, onSaved: async () => {} }, mockUtils)
  await delivery.find('Delivery photos job').props.onChange({ target: { files: [{}], value: '' } })
  await new Promise(resolve => setImmediate(resolve))
  await delivery.click('Deliver this garment')
  assert.equal(calls[1].action, 'deliver')
  assert.equal(calls[1].photos.length, 1)
})

test('customer workspace loads full linked jobs, preserves duplicate names and submits identity-safe profile correction', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const calls = []
  const customer = { id: 'person-a', name: 'Same Name', phone: '9876543210', customerRevision: 1 }
  global.fetch = async (_, options) => {
    if (options?.method === 'POST') { calls.push(JSON.parse(options.body)); return Response.json({ customer: { ...customer, name: 'Corrected Name', phone: '9898989898', customerRevision: 2 } }) }
    return Response.json({ customer, orders: [order, { ...order, id: 'wrong', customerId: 'person-b' }], measurementHistory: [] })
  }
  const ui = fixture('src/components/fc/CustomerWorkspace.tsx', { customer, orders: [], canEdit: true, onClose() {} }, {
    '@/lib/garment-measurements': load('src/lib/garment-measurements.ts'), '@/lib/utils': {},
    '@/lib/offline-bill': {}, './ReadymadeBill': { __esModule: true, default: () => null }, './TailoringJobProgress': { __esModule: true, default: () => null },
  })
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  ui.find('Customer profile name').props.onChange({ target: { value: 'Corrected Name' } })
  ui.find('Customer profile phone').props.onChange({ target: { value: '9898989898' } })
  await ui.click('Save customer details')
  assert.equal(calls[0].customerId, 'person-a')
  assert.equal(calls[0].updates.name, 'Corrected Name')
  assert.equal(calls[0].updates.phone, '9898989898')
  await ui.click('Measurements')
  const rendered = ui.render().map(text).join(' ')
  assert.ok(rendered.includes('Cross back (CB)'))
  assert.ok(rendered.includes('Fork'))
  assert.ok(rendered.includes('38 cm'))
  assert.equal(ui.render().filter(node => node.type === 'img' && node.props.alt === 'Measurement sheet 1').length, 1)
})

test('product checkout excludes stitching step while tailoring checkout exposes previous purchased material without reselling it', () => {
  const noop = { default: () => null }
  const shared = load('src/lib/unified-checkout.ts')
  const mocks = {
    '@/lib/unified-checkout': shared, '@/lib/utils': {}, '@/lib/offline-discounts': load('src/lib/offline-discounts.ts'),
    '@/lib/offline-bill': {}, '@/lib/garment-measurements': load('src/lib/garment-measurements.ts'),
    '@/lib/scan-sale-handoff': {}, './DiscountCheckout': noop, './CheckoutCustomerFields': noop, '../BarcodeScanListener': noop,
    '../BarcodeScanner': noop, './ReadymadeBill': noop, './MeasurementImageReader': noop, './CheckoutBatchScanner': noop, './StitchingSetupCard': noop,
  }
  const props = { stock: [], customers: [], prices: {}, storeId: 'br', canManualDiscount: false, onSaved: async () => {}, onClose() {} }
  const product = fixture('src/components/fc/UnifiedCheckout.tsx', { ...props, billKind: 'product' }, mocks)
  assert.deepEqual(product.render().find(node => node.props?.['aria-label'] === 'Product bill steps').props.children.map(text), ['01 Customer', '02 Products', '03 Review', '04 Payment'])
  const tailoring = fixture('src/components/fc/UnifiedCheckout.tsx', { ...props, billKind: 'tailoring' }, mocks)
  assert.ok(!tailoring.render().find(node => node.props?.['aria-label'] === 'Tailoring order steps').props.children.map(text).join(' ').includes('Stock'))
})

test('editing a product bill uses the new steps without hiding correction safeguards or recorded payments', async () => {
  const saved = { ...order, billKind: 'product', garments: [], paymentMode: 'Mixed',
    items: [{ id: 'item', stockId: 'item', itemName: 'Saved item', qty: 1, price: 500, unitType: 'piece' }] }
  const ui = checkoutFixture({ editOrder: saved })
  assert.ok(ui.find('Product bill steps'))
  await ui.click('03 Review')
  assert.equal(ui.find('Order correction confirmations').props.hidden, true)
  await ui.click('04 Payment')
  assert.equal(ui.find('Order correction confirmations').props.hidden, false)
  assert.equal(ui.find('Billing payment mode').props.value, 'Cash')
  assert.ok(ui.find('Billing payment mode').props.children.some(option => option.props.value === 'Mixed'))
  assert.equal(ui.find('Billing advance').props.value, '')
  assert.match(text(ui.render()), /Already paid/)
  assert.ok(ui.find('Order correction reason'))
})

test('editing a combined historical bill keeps stock and tailoring with correction confirmations', async () => {
  const saved = { ...order, billKind: undefined, paymentMode: 'Cash',
    items: [{ id: 'item', stockId: 'item', itemName: 'Saved item', qty: 1, price: 500, unitType: 'piece' }] }
  const ui = checkoutFixture({ editOrder: saved })
  assert.ok(ui.render().some(node => node.props.className?.includes('tailoring-checkout')))
  assert.ok(ui.find('Billing steps'))
  await ui.click('4. Payment')
  assert.equal(ui.find('Billing payment mode').props.value, 'Cash')
  assert.ok(ui.find('Order correction reason'))
  assert.match(text(ui.render()), /Already paid/)
  assert.ok(ui.find('Stitching step'))
})

test('editing a saved tailoring order records a validated split without changing earlier payments', async context => {
  let payload
  context.mock.method(global, 'fetch', async (_url, options) => {
    payload = JSON.parse(options.body)
    return Response.json({ order: { ...order, advancePaid: 300, balanceDue: 200 } })
  })
  const ui = checkoutFixture({ editOrder: { ...order, orderDate: '2026-11-20' } })
  await ui.click('06 Payment')
  assert.ok(ui.find('Billing payment mode').props.children.some(option => option.props.value === 'Mixed'))
  ui.find('Billing payment mode').props.onChange({ target: { value: 'Mixed' } })
  ui.find('Billing advance').props.onChange({ target: { value: '200' } })
  ui.find('Split Cash').props.onChange({ target: { value: '100' } })
  ui.find('Split UPI').props.onChange({ target: { value: '50' } })
  ui.find('Order correction reason').props.onChange({ target: { value: 'Add payment' } })
  await ui.click('Apply order changes')
  assert.equal(payload, undefined)
  assert.match(text(ui.render()), /must equal/)
  ui.find('Split UPI').props.onChange({ target: { value: '100' } })
  await ui.click('Apply order changes')
  assert.equal(payload.paymentNow, 200)
  assert.equal(payload.paymentMode, 'Mixed')
  assert.deepEqual(payload.paymentParts, [{ paymentMode: 'Cash', amount: 100 }, { paymentMode: 'UPI', amount: 100 }])
})

test('tailoring stage unlocks after saving without waiting for the list refresh', async () => {
  const noop = { __esModule: true, default: () => null }
  let rejectRefresh
  const refresh = new Promise((_, reject) => { rejectRefresh = reject })
  const ui = fixture('src/components/fc/UnifiedOrderDetail.tsx', { order: { ...order, fulfillment: [] }, onClose() {}, onSaved: () => refresh, canCancel: false }, {
    '@/lib/utils': {}, './ReadymadeBill': noop, './MeasurementImageReader': noop, './MeasurementDrawing': noop,
    './TailoringJobProgress': noop, './MaterialPhoto': noop, '../readymade/QCPhotoCapture': noop,
  })
  const progress = ui.render().find(node => node.type === noop.default && node.props.onSaved && node.props.job)
  let unlocked = false
  await progress.props.onSaved({ ...order, garments: [{ ...job, tailoringStage: 'Assigned', tailorName: 'Tailor A' }], fulfillment: [] }).then(() => { unlocked = true })
  assert.equal(unlocked, true)
  assert.match(text(ui.render()), /Assigned/)
  rejectRefresh(new Error('Network failed'))
  await new Promise(resolve => setImmediate(resolve))
  assert.match(text(ui.render()), /stage saved, but list refresh failed/)
})

test('administrator confirms the exact incorrect payment entry before correcting it', async context => {
  const noop = { __esModule: true, default: () => null }
  let payload
  context.mock.method(global, 'fetch', async (_url, options) => {
    payload = JSON.parse(options.body)
    return Response.json({ order: { ...order, fulfillment: [], advancePaid: 0, paymentReceipts: [
      { amount: 100, paymentMode: 'Cash' }, { amount: -100, paymentMode: 'Cash', correctionOf: 0, reason: 'Wrong amount' },
    ] } })
  })
  const ui = fixture('src/components/fc/UnifiedOrderDetail.tsx', {
    order: { ...order, fulfillment: [], paymentReceipts: [{ amount: 100, paymentMode: 'Cash' }] }, onClose() {}, onSaved: async () => {}, canCancel: true,
  }, { '@/lib/utils': {}, './ReadymadeBill': noop, './MeasurementImageReader': noop, './MeasurementDrawing': noop,
    './TailoringJobProgress': noop, './MaterialPhoto': noop, '../readymade/QCPhotoCapture': noop })
  await ui.click('Remove incorrect entry')
  await ui.click('Confirm payment correction')
  assert.equal(payload, undefined)
  ui.find('Payment correction reason').props.onChange({ target: { value: 'Wrong amount' } })
  ui.find('Confirm incorrect payment entry').props.onChange({ target: { checked: true } })
  await ui.click('Confirm payment correction')
  assert.equal(payload.action, 'correct_payment')
  assert.equal(payload.receiptIndex, 0)
  assert.equal(payload.mistakeConfirmed, true)
  assert.match(text(ui.render()), /Corrected: Wrong amount/)
  assert.equal(ui.render().some(node => node.type === 'button' && text(node) === 'Remove incorrect entry'), false)
})

test('saved order payment screen can collect a split later', async context => {
  const noop = { __esModule: true, default: () => null }
  let payload
  context.mock.method(global, 'fetch', async (_url, options) => {
    payload = JSON.parse(options.body)
    return Response.json({ order: { ...order, fulfillment: [], advancePaid: 300 } })
  })
  const ui = fixture('src/components/fc/UnifiedOrderDetail.tsx', { order: { ...order, fulfillment: [] }, onClose() {}, onSaved: async () => {}, canCancel: false }, {
    '@/lib/utils': {}, './ReadymadeBill': noop, './MeasurementImageReader': noop, './MeasurementDrawing': noop,
    './TailoringJobProgress': noop, './MaterialPhoto': noop, '../readymade/QCPhotoCapture': noop,
  })
  ui.find('Receive additional payment').props.onChange({ target: { value: '200' } })
  ui.find('Payment receipt mode').props.onChange({ target: { value: 'Mixed' } })
  ui.find('Split Card').props.onChange({ target: { value: '150' } })
  ui.find('Split UPI').props.onChange({ target: { value: '50' } })
  await ui.click('Record payment')
  assert.equal(payload.advancePaid, 300)
  assert.deepEqual(payload.paymentParts, [{ paymentMode: 'UPI', amount: 50 }, { paymentMode: 'Card', amount: 150 }])
})

function workspaceFixture(customer, orders, extra = {}) {
  const noop = { __esModule: true, default: () => null }
  return fixture('src/components/fc/CustomerWorkspace.tsx', { customer, orders, canEdit: true, onClose() {}, ...extra }, {
    '@/lib/garment-measurements': load('src/lib/garment-measurements.ts'), '@/lib/utils': { compressImage: async () => 'data:image/jpeg;base64,sheet' },
    '@/lib/offline-bill': load('src/lib/offline-bill.ts'), './ReadymadeBill': noop, './TailoringJobProgress': noop,
  })
}

test('customer fetch refreshes profile fields without overwriting unsaved corrections', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const customer = { id: 'person-a', name: 'Cached name', phone: '9876543210' }
  global.fetch = async () => Response.json({ customer: { ...customer, name: 'Server name', address: 'Server address' }, orders: [] })
  const ui = workspaceFixture(customer, [])
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  assert.equal(ui.find('Customer profile name').props.value, 'Server name')
  assert.equal(ui.find('Customer profile address').props.value, 'Server address')
  ui.find('Customer profile name').props.onChange({ target: { value: 'Unsaved correction' } })
  ui.render().find(node => node.type === 'fieldset' && node.props.onChange).props.onChange()
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  assert.equal(ui.find('Customer profile name').props.value, 'Unsaved correction')
})

test('customer allocation validates exact received sum and clears a committed payment even if list refresh fails', async context => {
  const oldFetch = global.fetch, calls = []
  context.after(() => { global.fetch = oldFetch })
  const customer = { id: 'person-a', name: 'Customer', customerRevision: 1 }
  const second = { ...order, id: 'second', orderNumber: 'BR-P-2', totalBill: 200, advancePaid: 0, billKind: 'product', garments: [] }
  let current = [order, second]
  global.fetch = async (_, options) => {
    if (options?.method === 'POST') {
      calls.push(JSON.parse(options.body))
      current = [{ ...order, advancePaid: 200, checkoutRevision: 2 }, { ...second, advancePaid: 200, checkoutRevision: 2 }]
      return Response.json({ customer })
    }
    return Response.json({ customer, orders: current })
  }
  const ui = workspaceFixture(customer, current, { onRefresh: async () => { throw new Error('Refresh unavailable') } })
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  await ui.click('Bills')
  ui.find('Customer total received').props.onChange({ target: { value: '300' } })
  ui.find('Payment allocation BR-T-1').props.onChange({ target: { value: '100' } })
  await ui.click('Record allocated payment')
  assert.equal(calls.length, 0)
  ui.find('Payment allocation BR-P-2').props.onChange({ target: { value: '200' } })
  await ui.click('Record allocated payment')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].amount, 300)
  assert.equal(calls[0].allocations.reduce((sum, entry) => sum + entry.amount, 0), 300)
  assert.equal(calls[0].allocations[0].expectedRevision, 1)
  assert.equal(ui.find('Customer total received').props.value, '')
  assert.ok(ui.render().some(node => node.props.role === 'alert' && text(node).includes('Changes saved, but')))
})

test('confirmed measurement revision includes all values, original units and sheet photos without mutating saved jobs', async context => {
  const oldFetch = global.fetch, calls = []
  context.after(() => { global.fetch = oldFetch })
  const customer = { id: 'person-a', name: 'Customer', customerRevision: 1 }
  global.fetch = async (_, options) => {
    if (options?.method === 'POST') { calls.push(JSON.parse(options.body)); return Response.json({ customer }) }
    return Response.json({ customer, orders: [order], measurementHistory: [] })
  }
  const ui = workspaceFixture(customer, [order])
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  await ui.click('Measurements'); await ui.click('Add measurement profile')
  ui.find('Customer measurement Chest').props.onChange({ target: { value: '40' } })
  ui.find('Customer measurement units').props.onChange({ target: { value: 'cm' } })
  await ui.find('Customer measurement photos').props.onChange({ target: { files: [{}], value: '' } })
  ui.find('Confirm customer measurement profile').props.onChange({ target: { checked: true } })
  await ui.click('Save confirmed profile')
  assert.equal(calls[0].action, 'measurement')
  assert.equal(calls[0].customerId, 'person-a')
  assert.equal(calls[0].measurements.Chest, '40')
  assert.equal(calls[0].measurementUnit, 'cm')
  assert.deepEqual(calls[0].measurementPhotos, ['data:image/jpeg;base64,sheet'])
  assert.equal(order.garments[0].measurements.Chest, '38')
})

test('revenue retains historical combined bills in their own bucket without duplicating product material', () => {
  assert.deepEqual(helpers.billRevenueByKind([
    { totalBill: 1000, billKind: 'product', status: 'Paid' },
    { totalBill: 500, billKind: 'tailoring', status: 'Taken' },
    { totalBill: 1500, status: 'Delivered' },
    { totalBill: 700, billKind: 'product', status: 'Cancelled' },
  ]), { product: 1000, tailoring: 500, historical: 1500 })
})

test('visual material picker groups purchases, searches names/bills and independently selects an exact line', async () => {
  const selections = []
  const product = { ...order, id: 'purchase', orderNumber: 'BR-P-46', billKind: 'product', garments: [], items: [
    { id: 'maroon', itemName: 'Maroon cotton', qty: 2.5, unitType: 'fabric_roll', imageUrl: 'saved-maroon.jpg' },
    { id: 'silk', itemName: 'Modal silk', qty: 2.5, unitType: 'fabric_roll' },
  ] }
  const ui = fixture('src/components/fc/PurchasedMaterialPicker.tsx', {
    orders: [product, { ...product, id: 'purchase2', orderNumber: 'BR-P-47', items: [{ id: 'shirt', itemName: 'Blue shirt', qty: 1, size: 'L' }] }],
    jobId: 'one', onSelect: (...args) => selections.push(args),
  }, { './MaterialPhoto': { __esModule: true, default: () => null } })
  assert.equal(ui.render().filter(node => node.type === 'button' && node.props['aria-label']?.startsWith('Select ')).length, 3)
  assert.ok(ui.find('Material from BR-P-46'))
  assert.ok(ui.render().some(node => node.props.src === 'saved-maroon.jpg'))
  ui.find('Select Maroon cotton from BR-P-46').props.onClick()
  assert.deepEqual(selections[0], ['purchase', 'maroon'])
  ui.props.sourceOrderId = 'purchase'; ui.props.sourceLineId = 'maroon'
  assert.equal(ui.find('Select Maroon cotton from BR-P-46').props['aria-pressed'], true)
  ui.find('Search purchased material one').props.onChange({ target: { value: 'silk' } })
  assert.equal(ui.render().filter(node => node.type === 'button' && node.props['aria-label']?.startsWith('Select ')).length, 1)
  assert.ok(ui.find('Select Modal silk from BR-P-46'))
  ui.find('Search purchased material one').props.onChange({ target: { value: 'BR-P-47' } })
  assert.ok(ui.find('Select Blue shirt from BR-P-47'))
  ui.find("Use customer's own material one").props.onClick()
  assert.deepEqual(selections[1], [])
})

test('material photos enlarge saved images and explicitly handle missing/broken photos', () => {
  const ui = fixture('src/components/fc/MaterialPhoto.tsx', { src: 'saved.jpg', name: 'Cotton', enlarge: true })
  assert.equal(ui.find('Enlarge Cotton photo').props.href, 'saved.jpg')
  ui.render().find(node => node.type === 'img').props.onError()
  assert.ok(ui.render().map(text).join(' ').includes('Photo unavailable'))
  ui.props.src = 'replacement.jpg'
  assert.equal(ui.find('Enlarge Cotton photo').props.href, 'replacement.jpg')
  ui.props.src = undefined
  assert.ok(ui.render().map(text).join(' ').includes('Photo unavailable'))
})

test('choosing a service uses configured prices and leaves stock untouched', async () => {
  const ui = checkoutFixture({ billKind: 'tailoring', prices: { Blouse: { basePrice: 700 } } })
  await ui.click('Next: Garment')
  await ui.click('+ Add garment')
  const picker = ui.render().find(node => node.props.onSelect && node.props.jobId)
  assert.ok(picker)
  ui.find(`Garment ${picker.props.jobId}`).props.onChange({ target: { value: 'Blouse' } })
  assert.equal(ui.find(`Garment ${picker.props.jobId}`).props.value, 'Blouse')
  assert.equal(ui.find(`Stitching charge ${picker.props.jobId}`).props.value, 700)
  assert.equal(ui.render().find(node => node.props.title === 'Material' && 'expanded' in node.props).props.expanded, true)
  assert.ok(ui.render().map(text).join(' ').includes('0 items'))
  assert.equal(ui.render().find(node => node.props.onScan && 'enabled' in node.props).props.enabled, false)
})

test('saved tailoring detail photo is read from the same-customer purchased line without changing bill snapshots', async () => {
  const { enrichTailoringReferences } = load('src/app/api/fc/_server/tailoring-order.ts')
  const source = { customerId: 'person-a', storeId: 'br', orderNumber: 'BR-P-46', status: 'Paid', billKind: 'product',
    items: [{ id: 'material', itemName: 'Maroon cotton', imageUrl: 'saved-purchase.jpg', qty: 2.5, price: 100 }] }
  const before = JSON.stringify(source)
  const client = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { data: source } }) }) }) }) }
  const request = { ...order, garments: [{ ...job, sourceOrderId: 'purchase', sourceLineId: 'material' }] }
  const [result] = await enrichTailoringReferences(client, [request], { role: 'owner' })
  assert.equal(result.garments[0].sourceImageUrl, 'saved-purchase.jpg')
  assert.equal(result.garments[0].sourceItemName, 'Maroon cotton')
  assert.equal(JSON.stringify(source), before)
  assert.equal(request.garments[0].sourceImageUrl, undefined)
  const [other] = await enrichTailoringReferences(client, [{ ...request, customerId: 'person-b' }], { role: 'owner' })
  assert.equal(other.garments[0].sourceImageUrl, undefined)
})

test('full purchase history supplies saved photos and supersedes stale cancelled cached purchases', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const cached = { ...order, id: 'purchase', billKind: 'product', garments: [], items: [{ id: 'material', stockId: 'fc_fab:material', itemName: 'Cotton', qty: 2.5 }] }
  let history = [{ ...cached, items: [{ ...cached.items[0], imageUrl: 'bill-snapshot.jpg' }] }]
  global.fetch = async () => Response.json({ customer: { id: 'person-a' }, orders: history })
  const ui = checkoutFixture({ billKind: 'tailoring', productOrders: [cached], repeatJobs: [job],
    stock: [{ id: 'material', name: 'Cotton', imageUrl: 'new-catalogue.jpg' }] })
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  let picker = ui.render().find(node => node.props.onSelect && node.props.jobId)
  assert.equal(picker.props.orders[0].items[0].imageUrl, 'bill-snapshot.jpg')
  history = [{ ...cached, status: 'Cancelled' }]
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  picker = ui.render().find(node => node.props.onSelect && node.props.jobId)
  assert.equal(picker.props.orders.length, 0)
})

test('circled help is a labelled native disclosure, collapsed initially and separate from card toggle', () => {
  const Help = load('src/components/fc/CheckoutHelp.tsx').default
  const help = Help({ label: 'Material', children: 'Reference only; no stock deduction.' })
  assert.equal(help.type, 'details')
  assert.equal(help.props.open, undefined)
  const summary = nodes(help).find(node => node.type === 'summary')
  assert.equal(summary.props['aria-label'], 'Help: Material')
  assert.ok(text(help).includes('Reference only; no stock deduction.'))
  const Card = load('src/components/fc/StitchingSetupCard.tsx').default
  const base = { id: 'material-card', number: 2, title: 'Material', summary: 'Customer fabric',
    hint: 'Pick a purchase or use own fabric.', expanded: true, onToggle() {}, onNext() {}, nextLabel: 'Next', children: 'Fields' }
  const friendly = nodes(Card({ ...base, friendly: true }))
  assert.equal(friendly.filter(node => node.type === 'p' && text(node) === base.hint).length, 0)
  const helpNode = friendly.find(node => node.props?.label === 'Material')
  assert.equal(helpNode.props.children, base.hint)
  assert.ok(!friendly.some(node => node.type === 'button' && node.props['aria-controls']))
  assert.ok(nodes(Card(base)).some(node => node.type === 'p' && text(node) === base.hint))
})

test('material choices use a keyboard-focusable swipe row and keep empty/search states concise', () => {
  const ui = fixture('src/components/fc/PurchasedMaterialPicker.tsx', { jobId: 'compact', orders: [
    { ...order, orderNumber: 'BR-P-1', items: [{ id: 'cotton', itemName: 'Cotton', qty: 2.5, unitType: 'fabric_roll' }] },
  ], onSelect() {} })
  const carousel = ui.find('Swipe materials from BR-P-1')
  assert.equal(carousel.props.tabIndex, 0)
  assert.ok(carousel.props.className.includes('overflow-x-auto'))
  assert.ok(carousel.props.className.includes('snap-mandatory'))
  ui.find('Search purchased material compact').props.onChange({ target: { value: 'unmatched' } })
  assert.ok(ui.render().some(node => node.type === 'p' && text(node).includes('No purchases match')))
  ui.props.orders = []
  assert.ok(ui.render().some(node => node.type === 'p' && text(node) === 'No purchases found'))
  assert.equal(ui.render().filter(node => node.type === 'p' && text(node).includes('stock deduction')).length, 0)
})

test('split checkout shares the reference theme and compact help across customer and payment cards', () => {
  for (const billKind of ['product', 'tailoring']) {
    const ui = checkoutFixture({ billKind, repeatJobs: billKind === 'tailoring' ? [job] : [] })
    assert.ok(ui.render().some(node => node.props.className?.includes('checkout-reference')))
    for (const title of ['Customer details', 'Order date', 'Discounts & loyalty', billKind === 'tailoring' ? 'Take an advance' : 'Collect payment']) {
      const card = ui.render().find(node => node.props.title === title && 'description' in node.props)
      assert.equal(card.props.compact, true, title)
      const rendered = nodes(card.type(card.props))
      const help = rendered.find(node => node.props.label === title)
      assert.equal(help.props.children, card.props.description)
      assert.ok(!rendered.some(node => node.type === 'p' && text(node) === card.props.description))
    }
    assert.equal(ui.find('Billing advance').props.type, 'number')
    const mode = ui.find('Billing payment mode')
    assert.equal(mode.type, 'select')
    assert.deepEqual(nodes(mode).filter(node => node.type === 'option').map(node => node.props.value), ['Cash', 'UPI', 'Card', 'Bank Transfer', 'Mixed'])
    mode.props.onChange({ target: { value: 'Mixed' } })
    assert.ok(ui.find('Split Cash') && ui.find('Split UPI'))
    ui.render().find(node => node.type === 'button' && text(node) === (billKind === 'product' ? '04 Payment' : '06 Payment')).props.onClick()
    const summary = nodes(ui.render().find(node => node.type === 'footer')).find(node => node.type === 'dl' && node.props.className?.includes('checkout-payment-summary'))
    assert.ok(text(summary).includes('Bill total') && text(summary).includes('Balance'))
  }
  const legacy = checkoutFixture({})
  assert.ok(!legacy.render().some(node => node.props.className?.includes('checkout-reference')))
  assert.equal(legacy.render().find(node => node.props.title === 'Customer details').props.compact, false)
})

test('compact customer identity help keeps explicit edit/switch controls and profile warning visible', () => {
  const ui = fixture('src/components/fc/CheckoutCustomerFields.tsx', {
    compact: true, customers: [], name: 'Same Name', phone: '9876543210', address: '',
    customerId: 'customer-12345678', onChange() {},
  }, { react: { useId: () => 'compact-customer', useRef: () => ({ current: null }), useEffect() {},
    useState: initial => [initial, () => {}] } })
  const tree = ui.render()
  assert.ok(tree.some(node => node.props.label === 'Linked customer'))
  assert.ok(tree.some(node => node.type === 'button' && text(node) === 'Edit selected customer'))
  assert.ok(tree.some(node => node.type === 'button' && text(node) === 'Choose / create another customer'))
  assert.equal(ui.find('Billing customer name').props.readOnly, true)
})

test('compact discount rules use help while error and quote surfaces remain wired', () => {
  const ui = fixture('src/components/fc/DiscountCheckout.tsx', {
    compact: true, order: { totalBill: 500 }, canManual: false,
    value: { selection: {}, quote: null, context: '' }, onChange() {},
  }, { '@/lib/offline-discounts': { requestDiscountQuote() {} } })
  assert.ok(ui.render().some(node => node.props.label === 'Discount rules' && text(node).includes('Stitching never counts')))
  assert.ok(!ui.render().some(node => node.type === 'p' && text(node).includes('One offer per bill')))
  ui.props.compact = false
  assert.ok(ui.render().some(node => node.type === 'p' && text(node).includes('One offer per bill')))
})

test('compact checkout exposes discount entry directly and retains manual limits and selected values', () => {
  const checkout = checkoutFixture({ billKind: 'tailoring' })
  const card = checkout.render().find(node => node.props.title === 'Discounts & loyalty')
  assert.ok(nodes(card).some(node => typeof node.type === 'function' && node.props.order))
  assert.ok(!nodes(card).some(node => node.type === 'details'))

  const ui = fixture('src/components/fc/DiscountCheckout.tsx', {
    compact: true, order: { totalBill: 500 }, canManual: true, manualLimit: { percent: 10, amount: 100 },
    value: { selection: {}, quote: null, context: '' }, onChange(value) { ui.props.value = value },
  }, { '@/lib/offline-discounts': { requestDiscountQuote() {} } })
  const field = label => nodes(ui.render().find(node => node.type === 'label' && text(node).startsWith(label))).find(node => node.type === 'input' || node.type === 'select')
  field('Discount code').props.onChange({ target: { value: 'save10' } })
  ui.render().find(node => node.type === 'button' && text(node) === 'Apply code').props.onClick()
  assert.equal(ui.props.value.selection.code, 'SAVE10')
  ui.render(); ui.effects[0]()
  assert.equal(field('Discount code').props.value, 'SAVE10')
  field('Value').props.onChange({ target: { value: '101' } })
  field('Reason').props.onChange({ target: { value: 'Adjustment' } })
  ui.render().find(node => node.type === 'button' && text(node) === 'Apply manual discount after offer').props.onClick()
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('limited')))
  assert.equal(ui.props.value.selection.manual, undefined)
  field('Value').props.onChange({ target: { value: '50' } })
  ui.render().find(node => node.type === 'button' && text(node) === 'Apply manual discount after offer').props.onClick()
  assert.deepEqual(ui.props.value.selection.manual, { kind: 'fixed', value: 50, reason: 'Adjustment' })
  ui.props.value = { selection: { code: 'RESUMED', manual: { kind: 'percent', value: 5, reason: 'Saved' } }, quote: null, context: '' }
  ui.render(); ui.effects[0]()
  assert.equal(field('Discount code').props.value, 'RESUMED')
  assert.equal(field('Value').props.value, '5')
  assert.equal(field('Reason').props.value, 'Saved')
})

test('product discount entry keeps its accessible label while omitting the empty-basket message', () => {
  const ui = fixture('src/components/fc/DiscountCheckout.tsx', {
    compact: true, simplified: true, order: { totalBill: 0 }, canManual: true,
    value: { selection: {}, quote: null, context: '' }, onChange() {},
  }, { '@/lib/offline-discounts': { requestDiscountQuote() {} } })
  const label = ui.render().find(node => node.type === 'label' && text(node).includes('Discount code'))
  assert.ok(nodes(label).some(node => node.type === 'span' && node.props.className === 'sr-only'))
  assert.ok(nodes(label).some(node => node.type === 'input'))
  assert.ok(!ui.render().some(node => node.type === 'p' && text(node).includes('Add stock or service charges')))
  assert.equal(ui.render().find(node => node.type === 'button' && text(node) === 'Apply code').props.disabled, true)
  ui.props.simplified = false
  assert.ok(ui.render().some(node => node.type === 'p' && text(node).includes('Add stock or service charges')))
})

test('scanning returned tailor copies marks sent outfits received and only admins get batch payment', async () => {
  const { tailorSlipCode } = appModule('@/lib/tailor-slip')
  const sent = { ...order, garments: [{ ...job, tailorName: 'Tailor A', tailoringStage: 'Sent to tailor' }, { ...job, id: 'job-2', tailorName: 'Tailor A', tailoringStage: 'Assigned' }] }
  const calls = []
  globalThis.fetch = async (url, init) => {
    calls.push(JSON.parse(init.body))
    return Response.json({ order: { ...sent, checkoutRevision: 2, garments: [{ ...sent.garments[0], tailoringStage: 'Received from tailor' }, sent.garments[1]] } })
  }
  for (const isAdmin of [false, true]) {
    calls.length = 0
    const received = [], paid = []
    const line = { orderId: order.id, id: job.id, unitCost: 700, quantity: 1 }
    const ui = fixture('src/components/fc/TailorSlipScanner.tsx', {
      orders: [sent], isAdmin, lines: new Map([[`${order.id}:${job.id}`, line]]), payments: new Map(),
      onReceived: saved => received.push(saved), onPay: async (...args) => { paid.push(args); return null },
    })
    const scan = async value => { ui.render().find(node => node.props?.onScanned).props.onScanned(value); for (let i = 0; i < 5; i++) await new Promise(resolve => setImmediate(resolve)) }
    await scan(tailorSlipCode(order.id, job.id))
    await scan(tailorSlipCode(order.id, job.id))
    await scan(tailorSlipCode(order.id, 'job-2'))
    await scan('random')
    assert.equal(calls.length, 1)
    assert.deepEqual([calls[0].action, calls[0].jobId, calls[0].expectedRevision], ['receive', job.id, 1])
    assert.equal(received.length, 1)
    const shown = text(ui.render())
    assert.match(shown, /Marked received from Tailor A/)
    assert.match(shown, /Not marked sent to tailor yet/)
    assert.match(shown, /Not a tailor copy QR code/)
    assert.equal(/700|Pay Tailor A/.test(shown), isAdmin)
    if (isAdmin) {
      await ui.click(text(ui.render().find(node => node.type === 'button' && /^Pay Tailor A/.test(text(node)))))
      assert.deepEqual(paid.map(([entry, amount]) => [entry.id, amount]), [[job.id, 700]])
    }
  }
})
