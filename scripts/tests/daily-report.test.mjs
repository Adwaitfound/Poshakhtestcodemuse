import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHmac, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

function load(path, overrides = {}) {
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => overrides[name], module, module.exports)
  return module.exports
}
const dates = load('src/lib/offline-order-dates.ts')
const reportLib = load('src/lib/daily-report.ts', { './offline-order-dates': dates })
const { storeReport, dailyReport, reportSummary } = reportLib
const now = new Date('2026-12-15T04:00:00Z')

test('daily report lists every open order, including old overdue and unpaid ones', () => {
  const orders = [
    { orderNumber: 'A', customerName: 'Due', customerPhone: '9800000001', orderDate: '2026-12-10', status: 'In Progress', garments: [{ tailoringStage: 'Sent to tailor', dueDate: '2026-12-15' }], totalBill: 1000, advancePaid: 400 },
    { orderNumber: 'B', customerName: 'Late', orderDate: '2026-12-01', status: 'In Progress', garments: [{ tailoringStage: 'Taken', dueDate: '2026-12-12' }], totalBill: 500, advancePaid: 500 },
    { orderNumber: 'C', customerName: 'Old', phone: '9800000003', orderDate: '2026-02-01', status: 'In Progress', garments: [{ tailoringStage: 'Taken', dueDate: '2026-02-10' }], totalBill: 900, advancePaid: 0 },
    { orderNumber: 'D', customerName: 'Ready', orderDate: '2026-12-05', status: 'In Progress', garments: [{ tailoringStage: 'Ready' }], totalBill: 300, advancePaid: 100 },
    { orderNumber: 'E', customerName: 'Trial', orderDate: '2026-12-14', status: 'In Progress', trialDate: '2026-12-15', garments: [{ tailoringStage: 'QC', dueDate: '2026-12-20' }] },
    { orderNumber: 'X', customerName: 'Cancelled', orderDate: '2026-12-15', status: 'Cancelled', garments: [{ tailoringStage: 'Taken', dueDate: '2026-12-15' }], totalBill: 999 },
  ]
  const { counts, text } = storeReport(orders, 'morning', now)
  assert.deepEqual({ ...counts, pendingAmount: undefined }, { dueToday: 1, overdue: 1, olderOverdue: 1, trials: 1, notSent: 2, ready: 1, paymentsPending: 2, olderPaymentsPending: 1, pendingAmount: undefined })
  assert.equal(counts.pendingAmount, 1700)
  assert.match(text, /Due today \(1\)\*\n• A · Due · 9800000001 · ₹600 due/)
  assert.match(text, /Overdue more than 45 days – deliver or mark delivered \(1\)\*\n• C · Old · 9800000003 · due 10 Feb 26 \(308d late\) · ₹900 due/)
  assert.match(text, /billed more than 45 days ago · ₹900 \(1\)\*\n• C · Old · 9800000003 · ₹900 of ₹900 · billed 1 Feb 26/)
  assert.match(text, /Total pending: ₹1,700 on 3 orders/)
  assert.doesNotMatch(text, /Cancelled|more\b(?! than)/)
})

test('long reports are split into WhatsApp-sized parts without dropping any order', () => {
  const orders = Array.from({ length: 300 }, (_, index) => ({ orderNumber: `FC-${index}`, customerName: `Customer ${index}`, orderDate: '2026-01-05',
    status: 'In Progress', garments: [{ tailoringStage: 'Sent to tailor', dueDate: '2026-01-20' }], totalBill: 1000, advancePaid: 0 }))
  const { parts, text } = dailyReport([{ id: 'fc', label: 'FC store', orders }, { id: 'br', label: 'BR store', orders: [] }], 'morning', now)
  assert.ok(parts.length > 1)
  assert.ok(parts.every(part => part.length <= 3200))
  assert.match(parts[1], /^\*Poshakh morning update – .+\* \(2\/\d+\)\n\n━━ \*FC store\* ━━ _\(contd\.\)_/)
  const joined = parts.join('\n')
  for (let index = 0; index < 300; index++) assert.equal(joined.split(`FC-${index} ·`).length - 1, 2, `FC-${index} listed as overdue and unpaid`)
  assert.match(parts.at(-1), /BR store/)
  assert.match(text, /FC-299 ·/)
})

test('evening summary adds orders taken and money collected today', () => {
  const orders = [{ orderNumber: 'N', customerName: 'New', orderDate: '2026-12-15', status: 'Delivered', totalBill: 1200, advancePaid: 1200,
    paymentReceipts: [{ amount: 1200, receivedAt: '2026-12-15T06:00:00Z' }, { amount: 50, receivedAt: '2026-12-14T06:00:00Z' }] },
    { orderNumber: 'OLDER', orderDate: '2026-12-14', status: 'In Progress', totalBill: 200, advancePaid: 100,
      paymentReceipts: [{ amount: 100, receivedAt: '2026-12-15T06:00:00Z' }] }]
  const stores = [{ id: 'fc', label: 'FC store', orders }]
  const link = 'https://app.example/report/today'
  const evening = dailyReport(stores, 'evening', now)
  assert.match(evening.text, /\*Today\*: 1 order · sales ₹1,200 · collected ₹1,300/)
  assert.match(reportSummary(evening, link), /Today: 1 order · sales ₹1,200 · collected ₹1,300/)
  assert.doesNotMatch(storeReport(orders, 'morning', now).text, /\*Today\*/)

  const today = dailyReport(stores, 'morning', now, 'orders-today')
  assert.match(today.text, /Orders taken today[\s\S]*• N · New · ₹1,200/)
  assert.doesNotMatch(today.text, /OLDER|Payments pending/)
  const summary = reportSummary(today, link)
  assert.match(summary, /Today: 1 order · sales ₹1,200 · collected ₹1,300/)
  assert.doesNotMatch(summary, /Ready to collect|Payments pending/)
})

test('a payments-only report keeps older unpaid bills and excludes other lists across stores', () => {
  const stores = [
    { id: 'br', label: 'BR store', orders: [
      { orderNumber: 'BR-UNPAID', customerName: 'Recent', orderDate: '2026-12-14', status: 'In Progress', totalBill: 500, advancePaid: 100, trialDate: '2026-12-15' },
      { orderNumber: 'BR-PAID', customerName: 'Pickup', orderDate: '2026-12-14', status: 'Ready', totalBill: 250, advancePaid: 250 },
    ] },
    { id: 'fc', label: 'FC store', orders: [
      { orderNumber: 'FC-OLD', customerName: 'Old', orderDate: '2026-02-01', status: 'Delivered', totalBill: 900, advancePaid: 0 },
    ] },
  ]
  const report = dailyReport(stores, 'evening', now, 'payments')
  assert.match(report.text, /BR store[\s\S]*BR-UNPAID · Recent · ₹400/)
  assert.match(report.text, /FC store[\s\S]*billed more than 45 days ago[\s\S]*FC-OLD · Old · ₹900/)
  assert.doesNotMatch(report.parts.join('\n'), /BR-PAID|Trials today|Ready – not collected|\*Today\*/)
  const summary = reportSummary(report, 'https://app.example/report/payments')
  assert.match(summary, /BR store[\s\S]*Payments pending: ₹400 on 1 order/)
  assert.match(summary, /FC store[\s\S]*Payments pending: ₹900 on 1 order[\s\S]*\/report\/payments$/)
  assert.doesNotMatch(summary, /Trials today|BR-UNPAID|FC-OLD/)
})

test('report links retain their category and older links still open the overview', () => {
  const previous = process.env.POSHAKH_SESSION_SECRET
  process.env.POSHAKH_SESSION_SECRET = 'daily-report-test'
  try {
    const { reportLinkToken, readReportLinkToken } = load('src/lib/daily-report-server.ts', {
      'node:crypto': { createHmac, timingSafeEqual },
      './daily-report': reportLib,
    })
    const payload = { stores: ['br'], slot: 'morning', exp: now.getTime() / 1000 + 60 }
    const encoded = Buffer.from(JSON.stringify(payload)).toString('base64url')
    const signature = createHmac('sha256', 'daily-report:daily-report-test').update(encoded).digest('base64url')
    assert.deepEqual(readReportLinkToken(`${encoded}.${signature}`, now.getTime()), { ...payload, kind: 'overview' })

    const link = readReportLinkToken(reportLinkToken(['br'], 'morning', 'payments', now.getTime()), now.getTime())
    assert.deepEqual({ stores: link.stores, slot: link.slot, kind: link.kind }, { stores: ['br'], slot: 'morning', kind: 'payments' })
  } finally {
    if (previous === undefined) delete process.env.POSHAKH_SESSION_SECRET
    else process.env.POSHAKH_SESSION_SECRET = previous
  }
})

test('summary is one short message with headline numbers, today\'s names and the full-list link', () => {
  const orders = Array.from({ length: 300 }, (_, index) => ({ orderNumber: `FC-${index}`, customerName: `Customer ${index}`, orderDate: '2026-01-05',
    status: 'In Progress', garments: [{ tailoringStage: 'Sent to tailor', dueDate: index < 10 ? '2026-12-15' : '2026-01-20' }], totalBill: 1000, advancePaid: 0 }))
  const report = dailyReport([{ id: 'fc', label: 'FC store', orders }], 'morning', now)
  const summary = reportSummary(report, 'https://app.example/report/abc')
  assert.ok(summary.length < 1500)
  assert.match(summary, /Due today: 10 · Trials today: 0/)
  assert.match(summary, /Overdue: 0 \(\+290 older than 45 days\)/)
  assert.match(summary, /Payments pending: ₹3,00,000 on 300 orders/)
  assert.match(summary, /• FC-0 · Customer 0 · ₹1,000 due[\s\S]*…and 2 more in the full list/)
  assert.match(summary, /https:\/\/app\.example\/report\/abc$/)
})
