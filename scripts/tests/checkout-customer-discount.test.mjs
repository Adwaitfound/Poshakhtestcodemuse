import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createHmac, webcrypto } from 'node:crypto'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(file, overrides = {}) {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', 'crypto', outputText)(name => overrides[name] || appModule(name) || require(name), module, module.exports, webcrypto)
  return module.exports
}
const { requestDiscountQuote } = load('src/lib/offline-discounts.ts')
const cart = { storeId: 'fc', phone: '', items: [{ stockId: 'fc_fab:test', qty: 1, price: 100 }], totalBill: 100 }

test('customer name edits reach linked order and bill views without rewriting saved financial history', () => {
  const { withCurrentCustomerNames } = load('src/lib/offline-customer-names.ts')
  const { orderReceipt } = load('src/lib/offline-bill.ts')
  const original = { id: 'bill', customerId: 'customer-a', customerName: 'Old name', totalBill: 1000, advancePaid: 400,
    items: [{ itemName: 'Kurta', qty: 1, price: 1000, barcodes: ['LABEL'] }], discount: { manualAmount: 50 } }
  const snapshot = structuredClone(original)
  const [updated] = withCurrentCustomerNames([original], [{ id: 'customer-a', name: 'Corrected name', profileRevision: 2 }])
  assert.equal(updated.customerName, 'Corrected name')
  assert.equal(orderReceipt(updated).customerName, 'Corrected name')
  assert.equal(updated.totalBill, 1000)
  assert.equal(updated.advancePaid, 400)
  assert.deepEqual(updated.items, original.items)
  assert.deepEqual(updated.discount, original.discount)
  assert.deepEqual(original, snapshot)
})

test('customer name identity and revision guards preserve unrelated and newer names', () => {
  const { withCurrentCustomerName } = load('src/lib/offline-customer-names.ts')
  const profiles = [{ id: 'customer-a', name: 'Renamed A', phone: 'shared', profileRevision: 2 }, { id: 'customer-b', name: 'Other person', phone: 'shared', profileRevision: 1 }]
  const unrelated = { customerId: 'missing', customerName: 'Original', phone: 'shared' }
  assert.equal(withCurrentCustomerName(unrelated, profiles), unrelated)
  const unlinked = { customerName: 'Original', phone: 'shared' }
  assert.equal(withCurrentCustomerName(unlinked, profiles), unlinked)
  const newer = { customerId: 'customer-a', customerName: 'Newest name', customerNameProfile: { id: 'customer-a', revision: 3 } }
  assert.equal(withCurrentCustomerName(newer, profiles), newer)
  assert.equal(withCurrentCustomerName({ ...newer, customerId: 'customer-b' }, profiles).customerName, 'Other person')
  assert.equal(withCurrentCustomerName({ customer_id: 'customer-b', customerName: 'Old B' }, profiles).customerName, 'Other person')
})

test('customer name reads are batched and failures block stale bill rendering', async () => {
  const { loadCurrentCustomerNames } = load('src/lib/offline-customer-names.ts')
  const reads = []
  const client = { from(table) {
    assert.equal(table, 'offline_customers')
    return { select: () => ({ in: async (_, ids) => {
      reads.push(ids)
      return { data: ids.map(id => ({ id, name: 'Current name', profileRevision: 2 })), error: null }
    } }) }
  } }
  const orders = Array.from({ length: 201 }, (_, i) => ({ customerId: `customer-${i}` }))
  assert.equal((await loadCurrentCustomerNames(client, orders)).length, 201)
  assert.deepEqual(reads.map(ids => ids.length), [200, 1])
  const failing = { from: () => ({ select: () => ({ in: async () => ({ data: null, error: { message: 'Unavailable' } }) }) }) }
  await assert.rejects(loadCurrentCustomerNames(failing, orders), /Retry before printing/)
})

test('discount client handles HTML404 explicitly and accepts a valid discounted quote on retry', async () => {
  const original = global.fetch
  const signal = new AbortController().signal
  let calls = 0
  global.fetch = async (_, options) => {
    assert.equal(options.credentials, 'include')
    assert.equal(options.signal, signal)
    calls++
    if (calls === 1) return new Response('<!DOCTYPE html>', { status: 404, headers: { 'Content-Type': 'text/html' } })
    return Response.json({ quote: { subtotal: 100, offerAmount: 10, manualAmount: 0, discountTotal: 10, total: 90, suggestions: [], loyalty: { orders: 2, spend: 500 } } })
  }
  try {
    await assert.rejects(requestDiscountQuote(cart, { code: 'TEN' }, signal), /Discount service was not found/)
    assert.equal((await requestDiscountQuote(cart, { code: 'TEN' }, signal)).total, 90)
    assert.equal(calls, 2)
    global.fetch = async () => Response.json({ error: 'Offer is not eligible for this basket' }, { status: 409 })
    await assert.rejects(requestDiscountQuote(cart, { code: 'TEN' }, signal), /not eligible/)
    global.fetch = async () => Response.json({ quote: { total: 90 } })
    await assert.rejects(requestDiscountQuote(cart, {}, signal), /invalid quote/)
  } finally { global.fetch = original }
})

test('customer typeahead searches names and phones and explicitly changes selected customer identity', () => {
  const states = []
  let cursor = 0, changed
  const React = {
    useId: () => 'customers',
    useRef: () => ({ current: null }),
    useEffect() {},
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
  }
  const { default: Component } = load('src/components/fc/CheckoutCustomerFields.tsx', { react: React })
  let props = { customers: [{ id: 's1', name: 'Sheetal', phone: '9876543210', address: 'Pune\n411001' }, { id: 'm1', name: 'Meena', phone: '9988776655' }], name: '', phone: '', address: '', customerId: '', onChange: value => { changed = value; props = { ...props, name: value.name, phone: value.phone, address: value.address, customerId: value.id } } }
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const render = () => { cursor = 0; return nodes(Component(props)) }
  const name = () => render().find(n => n.props?.['aria-label'] === 'Billing customer name')
  name().props.onChange({ target: { value: 'she' } })
  const matches = render().filter(n => n.props?.role === 'option')
  assert.equal(matches.length, 1)
  const container = render().find(n => n.props?.onBlur)
  container.props.onBlur({ relatedTarget: null, currentTarget: { contains: () => false } })
  assert.equal(name().props['aria-expanded'], true, 'touch blur must not unmount the option before its click')
  matches[0].props.onClick()
  assert.deepEqual(changed, { id: 's1', name: 'Sheetal', phone: '9876543210', address: 'Pune\n411001' })
  const address = () => render().find(n => n.props?.['aria-label'] === 'Billing customer address')
  assert.equal(address().props.value, 'Pune\n411001')
  address().props.onChange({ target: { value: 'Mumbai 400001' } })
  assert.equal(changed.id, 's1', 'address corrections must not replace the selected customer identity')
  assert.equal(changed.address, 'Mumbai 400001')
  assert.equal(name().props['aria-expanded'], false)
  assert.equal(name().props.readOnly, true)
  render().find(n => n.type === 'button' && n.props.children === 'Choose / create another customer').props.onClick()
  name().props.onChange({ target: { value: '9988' } })
  assert.equal(changed.id, '')
  assert.equal(render().filter(n => n.props?.role === 'option').length, 1)
  name().props.onKeyDown({ key: 'ArrowDown', preventDefault() {} })
  name().props.onKeyDown({ key: 'Enter', preventDefault() {} })
  assert.equal(changed.id, 'm1')
  assert.equal(address().props.value, '', 'selecting a customer without an address clears the previous customer address')
  name().props.onFocus()
  container.props.onBlur({ relatedTarget: {}, currentTarget: { contains: () => false } })
  assert.equal(name().props['aria-expanded'], false, 'keyboard focus moving outside dismisses the list')
  render().find(n => n.type === 'button' && n.props.children === 'Choose / create another customer').props.onClick()
  name().props.onChange({ target: { value: 'Brand new customer' } })
  assert.equal(changed.id, '')
  assert.equal(render().filter(n => n.props?.role === 'option').length, 0)
})

test('customer suggestions allow touch scrolling and dismiss only on outside pointer interactions', context => {
  const states = [], effects = [], listeners = new Map()
  let cursor = 0, changed
  const inside = new EventTarget()
  const outside = new EventTarget()
  const previousNode = Object.getOwnPropertyDescriptor(globalThis, 'Node')
  const previousDocument = Object.getOwnPropertyDescriptor(globalThis, 'document')
  context.after(() => {
    if (previousNode) Object.defineProperty(globalThis, 'Node', previousNode)
    else delete globalThis.Node
    if (previousDocument) Object.defineProperty(globalThis, 'document', previousDocument)
    else delete globalThis.document
  })
  Object.defineProperty(globalThis, 'Node', { configurable: true, value: EventTarget })
  Object.defineProperty(globalThis, 'document', { configurable: true, value: {
    addEventListener(type, handler) { listeners.set(type, handler) },
    removeEventListener(type, handler) { assert.equal(listeners.get(type), handler); listeners.delete(type) },
  } })
  const React = {
    useId: () => 'customers',
    useRef: () => ({ current: { contains: target => target === inside } }),
    useEffect(effect) { effects.push(effect) },
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
  }
  const Component = load('src/components/fc/CheckoutCustomerFields.tsx', { react: React }).default
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const render = () => { cursor = 0; effects.length = 0; return nodes(Component({ customers: [{ id: 'one', name: 'Customer', phone: '123' }], name: '', phone: '', address: '', customerId: '', onChange: value => { changed = value } })) }
  render().find(n => n.props?.role === 'combobox').props.onFocus()
  const options = render()
  const cleanup = effects[0]()
  listeners.get('pointerdown')({ target: inside })
  assert.equal(states[0], true, 'touching or scrolling inside keeps suggestions mounted')
  assert.equal(changed, undefined, 'pointerdown must not select while scrolling')
  options.find(n => n.props?.role === 'option').props.onClick()
  assert.equal(changed.id, 'one')
  render().find(n => n.props?.role === 'combobox').props.onFocus()
  listeners.get('pointerdown')({ target: outside })
  assert.equal(states[0], false)
  cleanup()
  assert.equal(listeners.size, 0)
})

test('empty baskets do not request discounts and failed requests expose explicit retry', () => {
  const states = [], effects = []
  let cursor = 0
  const React = {
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    useEffect(effect) { effects.push(effect) },
  }
  const { default: Component } = load('src/components/fc/DiscountCheckout.tsx', { react: React, '@/lib/offline-discounts': { requestDiscountQuote: () => { throw new Error('Empty basket must not fetch') } } })
  const result = Component({ order: { ...cart, totalBill: 0 }, canManual: false, value: { selection: {}, quote: null, context: '' }, onChange: () => { throw new Error('No empty quote update') } })
  assert.equal(effects.length, 2)
  assert.equal(effects[1](), undefined)
  assert.ok(result)
})

test('FC middleware allows checkout quote and order APIs to enforce their own permissions', async () => {
  const original = process.env.POSHAKH_SESSION_SECRET
  process.env.POSHAKH_SESSION_SECRET = 'fixture-local-only'
  try {
    const { middleware } = load('src/middleware.ts')
    const { NextRequest } = require('next/server')
    const payload = Buffer.from(JSON.stringify({ role: 'fc', exp: Math.floor(Date.now() / 1000) + 60 })).toString('base64url')
    const cookie = `${payload}.${createHmac('sha256', process.env.POSHAKH_SESSION_SECRET).update(payload).digest('base64url')}`
    for (const path of ['/api/fc/checkout', '/api/fc/orders', '/api/fc/discounts', '/api/fc/discounts/quote']) {
      const response = await middleware(new NextRequest(`http://local.invalid${path}`, { headers: { cookie: `poshakh-session=${cookie}` } }))
      assert.equal(response.headers.get('x-middleware-next'), '1', path)
    }
    assert.equal((await middleware(new NextRequest('http://local.invalid/api/finance/transactions', { headers: { cookie: `poshakh-session=${cookie}` } }))).status, 403)
  } finally {
    if (original === undefined) delete process.env.POSHAKH_SESSION_SECRET
    else process.env.POSHAKH_SESSION_SECRET = original
  }
})
