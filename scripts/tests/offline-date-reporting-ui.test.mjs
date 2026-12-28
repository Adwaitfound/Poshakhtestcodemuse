import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const dates = appModule('@/lib/offline-order-dates')
function render(file, props) {
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => appModule(name) || require(name), module, module.exports)
  return require('react-dom/server').renderToStaticMarkup(require('react').createElement(module.exports.default, props))
}

test('dashboard and finance count backdated bills separately from actual collections and cancellation refunds', () => {
  const now = new Date()
  const previous = dates.monthDateRange(now, -1).start
  const orders = [
    { id: 'backdated', customerName: 'Backdated', status: 'Taken', createdAt: now.toISOString(), orderDate: previous, totalBill: 1000,
      advancePaid: 400, paymentReceipts: [{ amount: 400, receivedAt: now.toISOString() }] },
    { id: 'today', customerName: 'Today', status: 'Paid', orderDate: dates.indiaDate(now), totalAmount: 200, paymentReceipts: [] },
    { id: 'refund', customerName: 'Cancelled', status: 'Cancelled', orderDate: dates.indiaDate(now), totalBill: 500,
      paymentReceipts: [{ amount: -50, receivedAt: now.toISOString() }] },
    { id: 'unknown', customerName: 'Undated', status: 'Taken', totalBill: 0, advancePaid: 100 },
  ]
  for (const file of ['src/components/fc/FCDashboard.tsx', 'src/components/fc/FCFinance.tsx']) {
    const html = render(file, { orders, expenses: [], customers: [] })
    assert.match(html, /₹200/)
    assert.match(html, /₹350/)
    assert.match(html, /historical bill\(s\).*excluded|historical bill\(s\).*not assigned/)
  }
})

test('staff dashboard retains operational order reminders without revealing monetary balances', () => {
  const dueDate = dates.indiaDate(new Date())
  const orders = [{ id: 'due', customerName: 'Operational customer', orderNumber: 'BR-1', status: 'Ready', garmentType: 'Kurta',
    dueDate, totalBill: 98765, advancePaid: 100, balanceDue: 98665, qcImages: [] }]
  const html = render('src/components/fc/FCDashboard.tsx', { orders, customers: [], hideMoney: true })
  assert.match(html, /Operational customer/)
  assert.doesNotMatch(html, /₹|98,765|98,665/)
  assert.match(render('src/components/fc/FCDashboard.tsx', { orders, customers: [], hideMoney: false }), /₹/)
})
