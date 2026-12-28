import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function fixture(userProfile = { role: 'owner' }, suppliedOrders, extraProps = {}) {
  const orders = suppliedOrders || [
    { id: 'stitching', customerName: 'Stitching customer', orderNumber: 'FC-1', status: 'Taken', garmentType: 'Kurta' },
    { id: 'readymade', customerName: 'Stock customer', orderNumber: 'FC-2', orderType: 'readymade', status: 'Paid',
      customerPhone: '9876543210', items: [{ itemName: 'Blue shirt', qty: 1, price: 500 }], totalAmount: 500, paidAmount: 500 },
    { id: 'unified', customerName: 'Unified customer', orderNumber: 'FC-3', unifiedCheckout: true, status: 'Taken',
      garments: [], items: [{ id: 'line', itemName: 'Cotton', qty: 2, price: 100 }], checkoutRevision: 1 },
    { id: 'cancelled', customerName: 'Cancelled customer', orderNumber: 'FC-4', orderType: 'readymade', status: 'Cancelled',
      items: [{ itemName: 'Red shirt', qty: 1, price: 500 }] },
  ]
  const states = [], effects = []
  let cursor = 0
  const React = {
    useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    useRef: value => ({ current: value }), useEffect(effect) { effects.push(effect) }, useMemo: fn => fn(),
  }
  const source = readFileSync('src/components/fc/FCOrders.tsx', 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  const overrides = {
    react: React,
    '@/lib/supabase': { supabase: { from: () => ({ select: () => ({ eq: (_field, id) => ({
      single: async () => ({ data: { id, data: orders.find(order => order.id === id) } }),
    }) }) }) } },
    '@/lib/scan-sale-handoff': {}, '@/lib/create-uuid': { createUuid: () => 'request-id' },
    '@/lib/offline-bill': { billItemLabel: item => item.itemName || 'Unresolved item', orderReceipt: order => order },
    '@/lib/offline-discounts': {},
  }
  new Function('require', 'module', 'exports', compiled)(name => {
    if (overrides[name]) return overrides[name]
    if (appModule(name)) return appModule(name)
    if (name.startsWith('./') || name.startsWith('../')) return { __esModule: true, default: () => null, StatusBadge: () => null }
    return require(name)
  }, module, module.exports)
  const updates = []
  const props = { orders, customers: [], prices: {}, userProfile, onUpdateOrder: async (id, draft) => { updates.push({ id, draft }); return { ...orders.find(order => order.id === id), ...draft } }, ...extraProps }
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const render = () => { cursor = 0; return nodes(module.exports.default(props)) }
  const text = node => node == null ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
  const button = label => render().find(node => node.type === 'button' && text(node) === label)
  const cards = () => render().filter(node => node.props?.onClick && orders.some(order => order.id === node.key))
  const detailMarkup = element => {
    const saved = states.slice()
    cursor = 0; states.length = 0
    try { return require('react-dom/server').renderToStaticMarkup(element.type(element.props)) }
    finally { states.splice(0, states.length, ...saved) }
  }
  const detailFixture = element => {
    const saved = states.slice()
    states.length = 0
    return {
      render: () => { cursor = 0; return nodes(element.type(element.props)) },
      cleanup: () => { states.splice(0, states.length, ...saved) },
    }
  }
  return { render, button, cards, text, updates, detailMarkup, detailFixture, effects }
}

test('order-only view loads the selected order over finance and preserves edit permissions', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  for (const [profile, canEdit] of [[{ role: 'owner' }, true], [{ role: 'staff' }, false]]) {
    let consumed = 0
    global.fetch = async url => {
      assert.equal(url, '/api/fc/tailoring?orderId=stitching')
      return Response.json({ order: { id: 'stitching', customerName: 'Customer', status: 'Taken', garments: [] } })
    }
    const ui = fixture(profile, undefined, { orderOnly: true, initialOrder: { id: 'stitching' }, onInitialOrderOpened: () => { consumed++ } })
    ui.render()
    assert.equal(ui.button('Product bill'), undefined)
    ui.effects[1]()
    await new Promise(resolve => setImmediate(resolve))
    const detail = ui.render().find(node => node.type?.name === 'OrderDetailModal')
    assert.equal(consumed, 1)
    assert.equal(detail.props.order.id, 'stitching')
    assert.equal(detail.props.canEdit, canEdit)
  }
})

test('order-only view shows a dismissible error when loading fails', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async () => Response.json({ error: 'Order not found' }, { status: 404 })
  const ui = fixture({ role: 'owner' }, undefined, { orderOnly: true, initialOrder: { id: 'missing' } })
  ui.render(); ui.effects[1]()
  await new Promise(resolve => setImmediate(resolve))
  assert.match(ui.text(ui.render().find(node => node.props?.role === 'alert')), /Order not found.*Select the order again/)
  ui.button('Close').props.onClick()
  assert.equal(ui.render().find(node => node.props?.role === 'alert'), undefined)
})

test('order-only view opens unified and historical product bills with their existing controls', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  for (const order of [
    { id: 'unified', unifiedCheckout: true, items: [], garments: [] },
    { id: 'readymade', orderType: 'readymade', items: [] },
  ]) {
    global.fetch = async () => Response.json({ order })
    const ui = fixture({ role: 'owner' }, undefined, { orderOnly: true, initialOrder: { id: order.id } })
    ui.render(); ui.effects[1]()
    await new Promise(resolve => setImmediate(resolve))
    const detail = ui.render().find(node => node.props?.order?.id === order.id && typeof node.props.onEdit === 'function')
    assert.ok(detail, order.id)
  }
})

test('historical stitching details keep information and tailoring actions available across tabs', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const ui = fixture()
  global.fetch = async () => Response.json({ order: { id: 'stitching', customerName: 'Customer', orderNumber: 'FC-1',
    status: 'Ready', garments: [{ id: 'job', type: 'Kurta', quantity: 1, tailoringStage: 'Ready' }],
    items: [], totalBill: 500, advancePaid: 200, balanceDue: 300, notes: 'Keep this note' } })
  await ui.cards().find(node => node.key === 'stitching').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  const detail = ui.detailFixture(ui.render().find(node => node.type?.name === 'OrderDetailModal'))
  context.after(detail.cleanup)
  const find = label => detail.render().find(node => node.props?.['aria-label'] === label)
  const select = label => detail.render().find(node => node.type === 'button' && ui.text(node).startsWith(label)).props.onClick()
  assert.equal(find('Historical order information').props.hidden, false)
  assert.equal(find('Historical tailoring details').props.hidden, true)
  select('02 Tailoring')
  assert.equal(find('Historical order information').props.hidden, true)
  assert.equal(find('Historical tailoring details').props.hidden, false)
  assert.ok(find('Historical tailoring jobs'))
  assert.match(ui.text(find('Historical tailoring details')), /Keep this note/)
  select('03 Payment')
  assert.equal(find('Historical payment details').props.hidden, false)
  assert.ok(detail.render().some(node => node.type === 'button' && ui.text(node).includes('Collect Payment')))
})

test('staff and managers keep order operations but cannot see card or saved-detail values for historical bills', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  for (const userProfile of [{ role: 'fc', teamRole: 'manager', storeId: 'br' }, { role: 'fc', teamRole: 'staff', storeId: 'both' }, { role: 'staff' }]) {
    const ui = fixture(userProfile)
    assert.doesNotMatch(ui.text(ui.cards()), /₹/)
    assert.ok(ui.button('Product bill'))
    assert.ok(ui.button('New tailoring'))
    for (const [id, name] of [['readymade', 'ReadymadeOrderDetail'], ['stitching', 'OrderDetailModal']]) {
      global.fetch = async () => Response.json({ order: { id, customerName: 'Restricted test', orderNumber: 'BR-1', orderType: id === 'readymade' ? 'readymade' : 'custom',
        status: 'Taken', garments: [], items: [{ itemName: 'Blue fabric', qty: 1, price: 98765 }], totalBill: 98765, advancePaid: 400, balanceDue: 98365 } })
      await ui.cards().find(node => node.key === id).props.onClick()
      await new Promise(resolve => setImmediate(resolve))
      const detail = ui.render().find(node => node.type?.name === name)
      assert.equal(detail.props.hideMoney, true)
      const html = ui.detailMarkup(detail)
      assert.doesNotMatch(html, /₹|98,765|98,365|Print bill|Print \/ view bill/)
      assert.match(html, /Restricted test/)
    }
  }
  assert.match(fixture().text(fixture().cards()), /₹500/)
})

test('all bills hides cancelled orders while retaining search, counts and access to cancelled bills', () => {
  const ui = fixture()
  assert.deepEqual(ui.cards().map(node => node.key), ['stitching', 'readymade', 'unified'])
  assert.ok(ui.render().some(node => ui.text(node) === 'Orders · 4 bills · 1 cancelled hidden'))
  assert.equal(ui.button('Previous order forms'), undefined)
  assert.ok(!ui.render().some(node => node.type === 'button' && ui.text(node).startsWith('Bills & stitching')))
  assert.equal(ui.text(ui.button('Paid(1)')), 'Paid(1)')
  ui.render().find(node => node.props?.['aria-label'] === 'Search orders').props.onChange({ target: { value: 'blue shirt' } })
  assert.deepEqual(ui.cards().map(node => node.key), ['readymade'])
  ui.render().find(node => node.props?.['aria-label'] === 'Search orders').props.onChange({ target: { value: '9876543210' } })
  assert.deepEqual(ui.cards().map(node => node.key), ['readymade'])
  ui.render().find(node => node.props?.['aria-label'] === 'Search orders').props.onChange({ target: { value: 'red shirt' } })
  assert.deepEqual(ui.cards(), [])
  ui.button('View cancelled (1)').props.onClick()
  assert.deepEqual(ui.cards().map(node => node.key), ['cancelled'])
  ui.button('Hide cancelled').props.onClick()
  assert.deepEqual(ui.cards(), [])
  ui.render().find(node => node.props?.['aria-label'] === 'Clear search').props.onClick()
  ui.button('Cancelled(1)').props.onClick()
  assert.deepEqual(ui.cards().map(node => node.key), ['cancelled'])
})

test('each customer has separate product and tailoring rails without duplicating combined or legacy bills', () => {
  const orders = [
    { id: 'tailor', customerId: 'customer', customerName: 'Customer', status: 'Taken', billKind: 'tailoring', garments: [] },
    { id: 'product', customerId: 'customer', customerName: 'Customer', status: 'Paid', billKind: 'product', garments: [], unifiedCheckout: true },
    { id: 'old-product', customerId: 'customer', customerName: 'Customer', status: 'Paid', orderType: 'readymade' },
    { id: 'combined', customerId: 'customer', customerName: 'Customer', status: 'Taken', garments: [{ type: 'Kurta' }], items: [{ itemName: 'Cloth' }] },
    { id: 'saved-tailor', customerId: 'customer', customerName: 'Customer', status: 'Taken', billKindForDisplay: 'tailoring', garments: [] },
    { id: 'other', customerId: 'different', customerName: 'Customer', status: 'Paid', billKind: 'product', garments: [] },
  ]
  const ui = fixture({ role: 'owner' }, orders)
  const rails = () => ui.render().filter(node => node.type?.name === 'CustomerBillCarousel')
  assert.deepEqual(rails().map(node => [node.props.kind, node.props.orderIds]), [
    ['product', ['product', 'old-product']], ['tailoring', ['tailor', 'combined', 'saved-tailor']],
    ['product', ['other']], ['tailoring', []],
  ])
  assert.deepEqual(ui.cards().map(node => node.key), ['product', 'old-product', 'tailor', 'combined', 'saved-tailor', 'other'])
  ui.button('Paid(1)').props.onClick()
  assert.deepEqual(rails().map(node => [node.props.kind, node.props.orderIds]), [
    ['product', ['old-product']], ['tailoring', []],
  ])
})

test('customers with only cancelled bills can still see their records', () => {
  const cancelled = { id: 'cancelled-only', customerName: 'Customer', orderNumber: 'FC-5', status: 'Cancelled' }
  const ui = fixture({ role: 'owner' }, [cancelled])
  assert.deepEqual(ui.cards(), [])
  assert.ok(ui.render().some(node => ui.text(node) === 'No non-cancelled bills'))
  ui.button('View cancelled (1)').props.onClick()
  assert.deepEqual(ui.cards().map(node => node.key), ['cancelled-only'])
})

test('delivered tailoring is visible and filterable without falsely delivering an outstanding stock line', () => {
  const jobs = [{ id: 'job', status: 'Delivered', tailoringStage: 'Delivered' }]
  const orders = [
    { id: 'mixed', customerName: 'Customer', orderNumber: 'BR-1', unifiedCheckout: true, status: 'Ready',
      dueDate: '2020-01-01', garments: jobs, items: [{ id: 'stock', status: 'Ready' }] },
    { id: 'done', customerName: 'Customer', orderNumber: 'BR-2', unifiedCheckout: true, status: 'Ready',
      dueDate: '2020-01-01', garments: jobs, items: [] },
    { id: 'partial', customerName: 'Customer', orderNumber: 'BR-3', unifiedCheckout: true, status: 'Ready',
      garments: [...jobs, { id: 'other', status: 'Ready', tailoringStage: 'Ready' }], items: [] },
    { id: 'cancelled', customerName: 'Customer', status: 'Cancelled', garments: jobs, items: [] },
  ]
  const ui = fixture({ role: 'owner' }, orders)
  assert.match(ui.text(ui.cards().find(card => card.key === 'mixed')), /Tailoring delivered · 1 stock line not marked delivered/)
  assert.match(ui.text(ui.cards().find(card => card.key === 'mixed')), /STOCK DELIVERY OVERDUE/)
  assert.doesNotMatch(ui.text(ui.cards().find(card => card.key === 'done')), /OVERDUE/)
  assert.doesNotMatch(ui.text(ui.cards().find(card => card.key === 'partial')), /Tailoring delivered/)
  ui.button('Delivered(2)').props.onClick()
  assert.deepEqual(ui.cards().map(card => card.key), ['mixed', 'done'])
})

test('bill creation actions open the correct checkout', () => {
  for (const [label, kind] of [['Product bill', 'product'], ['New tailoring', 'tailoring']]) {
    const ui = fixture()
    assert.ok(!ui.render().some(node => node.type === 'h2' && ui.text(node) === 'Bills & tailoring'))
    ui.button(label).props.onClick()
    const checkout = ui.render().find(node => node.props?.billKind === kind && node.props?.onClose)
    assert.ok(checkout, `${label} opens ${kind} checkout`)
  }
})

test('readymade bills open their historical detail and editor, never the stitching advancement flow', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async url => {
    assert.equal(url, '/api/fc/tailoring?orderId=readymade')
    return Response.json({ order: { id: 'readymade', customerName: 'Stock customer', orderNumber: 'FC-2', orderType: 'readymade', status: 'Paid',
      customerPhone: '9876543210', items: [{ itemName: 'Blue shirt', qty: 1, price: 500 }], totalAmount: 500, paidAmount: 500 } })
  }
  const ui = fixture()
  const card = ui.cards().find(node => node.key === 'readymade')
  assert.ok(ui.text(card).includes('Open bill'))
  assert.ok(!ui.text(card).includes('Mark as'))
  await card.props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  const detail = ui.render().find(node => node.type?.name === 'ReadymadeOrderDetail')
  assert.equal(detail.props.order.id, 'readymade')
  assert.equal(detail.props.canEdit, true)
  detail.props.onEdit()
  const editor = ui.render().find(node => node.type?.name === 'ReadymadeBillEditor')
  const draft = { customerName: 'Corrected', items: [{ itemName: 'Blue shirt', qty: 1, price: 550 }], totalBill: 550 }
  await editor.props.onSave(draft)
  assert.deepEqual(ui.updates, [{ id: 'readymade', draft }])
})
