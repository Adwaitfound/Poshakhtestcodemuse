import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
function fixture(file, props, component = 'default') {
  const states = [], effects = [], refs = []
  let i = 0, r = 0
  const react = { useState(initial) { const index = i++; if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    useRef(initial) { return refs[r++] ||= { current: initial } }, useMemo: fn => fn(), useEffect: fn => effects.push(fn) }
  const componentSource = readFileSync(file, 'utf8') + (component === 'default' ? '' : `\nexport { ${component} }`)
  const source = ts.transpileModule(componentSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', source)(name => name === 'react' ? react : appModule(name) || require(name), module, module.exports)
  const render = () => { i = 0; r = 0; effects.length = 0; return nodes(module.exports[component](props)) }
  const find = label => render().find(n => n.props?.['aria-label'] === label)
  const button = label => render().find(n => n.type === 'button' && text(n) === label)
  return { render, effects, find, button }
}
const sample = () => ({
  lines: [{ orderId: 'order', orderNumber: 'FC-TEST', customerName: 'Test', id: 'job', type: 'tailoring', name: 'Shirt', quantity: 2, grossRevenue: 400, netRevenue: 400, unitCost: 100, costSource: 'Current service rate', costRevision: 0 }],
  rates: [{ service: 'Shirt', customerCharge: 200, tailorCost: 100, revision: 1 }],
  summaries: appModule('@/lib/offline-profit').profitSummary([{ type: 'product', netRevenue: 100, unitCost: null, quantity: 2, unit: 'pieces' }, { type: 'product', netRevenue: 100, unitCost: null, quantity: 2.5, unit: 'metres' }]),
  excludedBills: 1, excludedRevenue: 90,
})
test('finance navigation exposes profit/cost workspace only to admins', () => {
  for (const isAdmin of [false, true]) {
    const ui = fixture('src/components/fc/FCFinance.tsx', { orders: [], expenses: [], canRecordSettlements: isAdmin })
    assert.equal(ui.render().some(n => n.type === 'button' && text(n).includes('Profit & costs')), isAdmin)
  }
  const papori = fixture('src/components/fc/FCFinance.tsx', { orders: [], expenses: [], canRecordSettlements: false, canViewProfit: true, canManageExpenses: false })
  assert.ok(papori.render().some(n => n.type === 'button' && text(n).includes('Profit & costs')))
})
test('salary expenses can be selected and submitted', async () => {
  const saved = []
  const ui = fixture('src/components/fc/FCFinance.tsx', { expenses: [], canManage: true, onAddExpense: async expense => saved.push(expense) }, 'ExpensesSection')
  ui.button('+ Add Expense').props.onClick()
  assert.ok(ui.render().some(n => n.type === 'option' && n.props.value === 'Salaries'))
  ui.render().find(n => n.type === 'select').props.onChange({ target: { value: 'Salaries' } })
  ui.render().find(n => n.props?.placeholder === 'Amount (₹)').props.onChange({ target: { value: '25000' } })
  await ui.button('+ Log Expense').props.onClick()
  assert.equal(saved[0].category, 'Salaries')
  assert.equal(saved[0].amount, 25000)
})
test('outstanding payment cards open the selected order', () => {
  const opened = []
  const orders = [
    { id: 'a', customerName: 'First', status: 'In Progress', balanceDue: 500, totalBill: 1000, advancePaid: 500 },
    { id: 'b', customerName: 'Second', status: 'Delivered', balanceDue: 200, totalBill: 200, advancePaid: 0 },
  ]
  const ui = fixture('src/components/fc/FCFinance.tsx', { analytics: { pending: orders, totalPending: 700 }, onOpenOrder: order => opened.push(order.id) }, 'PaymentsSection')
  const cards = ui.render().filter(n => n.type === 'button')
  assert.equal(cards.length, 2)
  assert.match(text(cards[1]), /Second.*Open order/s)
  cards[1].props.onClick()
  assert.deepEqual(opened, ['b'])
})
test('finance passes its order-opening handler to the payments list', () => {
  const open = () => {}
  const ui = fixture('src/components/fc/FCFinance.tsx', { orders: [], onOpenOrder: open })
  ui.button('💳Payments').props.onClick()
  assert.equal(ui.render().find(n => n.type?.name === 'PaymentsSection').props.onOpenOrder, open)
})
test('read-only profit report displays costs without editing controls', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async () => Response.json(sample())
  const ui = fixture('src/components/fc/ProfitFinance.tsx', { storeId: 'fc', prices: { Shirt: { basePrice: 200 } }, canEdit: false })
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  assert.ok(ui.render().some(n => text(n).includes('View only')))
  assert.equal(ui.button('Edit rate'), undefined)
  assert.equal(ui.button('Edit job tailor cost'), undefined)
})
test('order finance shows three totals before expanding and leaves outfit details and other costs inside', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async url => {
    if (url.startsWith('/api/fc/tailor-payments?')) return Response.json({ payments: [{ order_id: 'order', job_id: 'job', amount: 220, paid_at: '2026-12-19T10:00:00Z', reference: 'Cash' }] })
    if (url.startsWith('/api/fc/order-expenses?')) return Response.json({ expenses: [{ order_id: 'order', amount: 30 }] })
    return Response.json({ ...sample(), excludedBills: 0 })
  }
  const ui = fixture('src/components/fc/TailorOrderFinance.tsx', { storeId: 'fc', orderId: 'order' })
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  const disclosure = ui.render().find(node => node.type === 'details')
  assert.ok(!disclosure.props.open)
  const [summary, body] = disclosure.props.children
  assert.equal(summary.type, 'summary')
  assert.match(text(summary), /Client charged₹400Tailor charge₹220Profit₹150/)
  assert.doesNotMatch(text(summary), /Other costs|Margin|Shirt|Refresh/)
  assert.match(text(body), /Refresh.*Other costs ₹30.*Margin 37.5%.*Shirt/s)
})
test('order finance does not show profit as final when other costs fail to load', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async url => {
    if (url.startsWith('/api/fc/tailor-payments?')) return Response.json({ payments: [] })
    if (url.startsWith('/api/fc/order-expenses?')) return Response.json({ error: 'Could not load other costs' }, { status: 503 })
    return Response.json({ ...sample(), excludedBills: 0 })
  }
  const ui = fixture('src/components/fc/TailorOrderFinance.tsx', { storeId: 'fc', orderId: 'order' })
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  const summary = ui.render().find(node => node.type === 'summary')
  assert.match(text(summary), /Client charged₹400Tailor charge₹200ProfitUnavailable/)
  assert.ok(ui.render().some(node => node.props.role === 'alert' && text(node) === 'Could not load other costs'))
})
test('cost UI reports missing units separately, preserves retry form/request ID and propagates saved charges', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const bodies = [], changed = []
  global.fetch = async (_, options) => {
    if (options?.method === 'POST') {
      bodies.push(JSON.parse(options.body))
      return bodies.length === 1 ? Response.json({ error: 'Save not confirmed' }, { status: 503 }) : Response.json({ saved: true })
    }
    return Response.json(sample())
  }
  const ui = fixture('src/components/fc/ProfitFinance.tsx', { storeId: 'fc', prices: { Shirt: { basePrice: 200 }, Kurta: { basePrice: 300 } }, onPricesChanged: (...args) => changed.push(args) })
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  assert.ok(ui.render().some(n => text(n).includes('2 pieces / 2.5 metres')))
  assert.ok(ui.render().some(n => text(n).includes('Awaiting costs')))
  assert.ok(ui.render().some(n => text(n).includes('historical bill(s)')))
  assert.equal(ui.render().filter(n => n.type === 'button' && text(n) === 'Edit charge').length, 2)
  ui.render().filter(n => n.type === 'button' && text(n) === 'Edit charge')[1].props.onClick()
  ui.find('Admin service customer charge').props.onChange({ target: { value: '250' } })
  assert.equal(ui.find('Admin tailor cost per garment'), undefined)
  ui.button('Save charge').props.onClick(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(ui.find('Admin service customer charge').props.value, '250')
  assert.ok(ui.render().some(n => n.props.role === 'alert' && text(n).includes('not confirmed')))
  ui.button('Save charge').props.onClick(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(bodies[0].requestId, bodies[1].requestId)
  assert.equal(bodies[1].tailorCost, 100)
  assert.deepEqual(changed, [['Shirt', 250]])
  assert.equal(ui.find('Admin service customer charge'), undefined)
  assert.equal(ui.button('Edit job tailor cost'), undefined)
})
