import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
const finance = appModule('@/lib/offline-payment-finance')
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
function fixture(report) {
  const states = [], effects = [], refs = []
  let i = 0, r = 0
  const react = { useState(initial) { const index = i++; if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    useRef(initial) { return refs[r++] ||= { current: initial } }, useCallback: fn => fn, useEffect: fn => effects.push(fn) }
  const source = ts.transpileModule(readFileSync('src/components/fc/PaymentFinance.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', source)(name => name === 'react' ? react : name === './TeamPanels' ? { ShiftCashPanel: () => null } : appModule(name) || require(name), module, module.exports)
  const render = () => { i = 0; r = 0; effects.length = 0; return nodes(module.exports.default({ storeId: 'fc', canRecord: true })) }
  const find = label => render().find(n => n.props?.['aria-label'] === label)
  return { render, effects, find, report }
}
test('payment breakdown handles mixed modes, signed refunds and exact decimal totals without guessing unknown modes', () => {
  const result = finance.paymentBreakdown([{ amount: 0.1, paymentMode: 'Cash' }, { amount: 0.2, paymentMode: 'Cash' },
    { amount: -0.1, paymentMode: 'Cash' }, { amount: 50, paymentMode: 'UPI' }, { amount: -10, paymentMode: 'Unclassified' }])
  assert.deepEqual(result.find(r => r.paymentMode === 'Cash'), { paymentMode: 'Cash', collected: 0.3, refunds: 0.1, net: 0.2, count: 3 })
  assert.equal(result.find(r => r.paymentMode === 'UPI').net, 50)
  assert.equal(result.find(r => r.paymentMode === 'Unclassified').refunds, 10)
  assert.equal(finance.paymentMode(''), 'Unclassified')
})
test('finance UI loads receipts and keeps totals, provisional balances and settlement controls explicit', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  global.fetch = async () => Response.json({ receipts: [{ orderId: 'bill', receiptIndex: 0, orderNumber: 'FC-1', customerName: 'Customer',
    amount: 100, receivedAt: '2026-11-04T01:00:00Z', paymentMode: 'UPI' }],
    balances: [{ paymentMode: 'UPI', netCollected: 100, settled: 80, outstanding: 20 }], settlements: [], unknownDatedAmount: 50, undatedAmount: 25 })
  const ui = fixture()
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  assert.ok(ui.find('Collections by payment mode'))
  assert.ok(ui.find('Digital outstanding balances'))
  assert.ok(ui.render().some(n => n.props.role === 'status' && text(n).includes('may be incomplete')))
  assert.ok(ui.find('Gross settlement amount'))
  assert.ok(ui.find('Bank credited amount'))
  assert.ok(ui.find('Bank settlement history'))
})

test('failed settlement retry retains form values and request ID; a committed save clears inputs', async context => {
  const oldFetch = global.fetch
  context.after(() => { global.fetch = oldFetch })
  const bodies = []
  global.fetch = async (_, options) => {
    if (options?.method === 'POST') {
      bodies.push(JSON.parse(options.body))
      return bodies.length === 1 ? Response.json({ error: 'Bank confirmation unavailable' }, { status: 503 }) : Response.json({ settlementId: 'saved' })
    }
    return Response.json({ receipts: [], balances: [{ paymentMode: 'UPI', netCollected: 100, settled: 0, outstanding: 100 }], settlements: [], unknownDatedAmount: 0, undatedAmount: 0 })
  }
  const ui = fixture()
  ui.render(); ui.effects[0](); await new Promise(resolve => setImmediate(resolve))
  const change = (label, value) => ui.find(label).props.onChange({ target: { value } })
  change('Gross settlement amount', '100'); change('Bank credited amount', '98'); change('Bank settlement reference', 'BANK-RETRY')
  const save = () => ui.render().find(n => n.type === 'button' && text(n) === 'Confirm bank settlement').props.onClick()
  save(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(ui.find('Bank settlement reference').props.value, 'BANK-RETRY')
  assert.ok(ui.render().some(n => n.props.role === 'alert' && text(n).includes('unavailable')))
  save(); await new Promise(resolve => setImmediate(resolve))
  assert.equal(bodies[0].requestId, bodies[1].requestId)
  assert.equal(ui.find('Gross settlement amount').props.value, '')
  assert.equal(ui.find('Bank settlement reference').props.value, '')
})
