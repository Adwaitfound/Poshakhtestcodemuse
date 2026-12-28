import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
const require = createRequire(import.meta.url)
function load(file, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('require', 'module', 'exports', code)(name => name in overrides ? overrides[name] : require(name), module, module.exports)
  return module.exports
}
const helper = load('src/lib/october-reconciliation.ts')
const money = amount => ({ shopMoney: { amount, currencyCode: 'INR' } })
const order = (extra = {}) => ({
  id: 'gid://shopify/Order/123', name: '#100', createdAt: '2026-10-01T04:30:00Z', cancelledAt: null,
  displayFinancialStatus: 'PAID', displayFulfillmentStatus: 'FULFILLED', paymentGatewayNames: ['Razorpay'],
  totalPriceSet: money('1200.50'), currentTotalPriceSet: money('1200.50'), currentTotalTaxSet: money('100.00'), totalRefundedSet: money('100.00'),
  transactions: [
    { kind: 'AUTHORIZATION', status: 'SUCCESS', amountSet: money('1200.50'), processedAt: '2026-10-01T04:30:00Z' },
    { kind: 'CAPTURE', status: 'SUCCESS', amountSet: money('1200.50'), processedAt: '2026-10-01T04:31:00Z' },
    { kind: 'REFUND', status: 'SUCCESS', amountSet: money('100.00'), processedAt: '2026-11-02T04:30:00Z' },
    { kind: 'CAPTURE', status: 'FAILURE', amountSet: money('500.00'), processedAt: '2026-10-01T04:30:00Z' },
  ],
  lineItems: { nodes: [{ title: 'Kurta', sku: 'K-M', variantTitle: 'M', quantity: 1, discountedTotalSet: money('1100.50') }], pageInfo: { hasNextPage: false } },
  fulfillments: [{ status: 'SUCCESS', trackingInfo: [{ number: 'AWB123' }] }], ...extra,
})
test('October boundaries use India time and exact paise without assuming missing values are zero', () => {
  assert.equal(helper.octoberDate('2026-09-30T18:29:59Z'), false)
  assert.equal(helper.octoberDate('2026-09-30T18:30:00Z'), true)
  assert.equal(helper.octoberDate('2026-10-31T18:29:59Z'), true)
  assert.equal(helper.octoberDate('2026-10-31T18:30:00Z'), false)
  assert.equal(helper.octoberDate('2026-10-01'), true)
  assert.equal(helper.paise('12.34'), 1234)
  assert.equal(helper.paise(null), null)
  assert.equal(helper.paise('1.234'), null)
  assert.equal(helper.paise('0'), 0)
})
test('actual gateways distinguish payment type; paid is never used to infer prepaid', () => {
  assert.equal(helper.paymentType(['Cash on Delivery (COD)']), 'COD')
  assert.equal(helper.paymentType(['manual']), 'Unknown / manual')
  assert.equal(helper.paymentType(['Razorpay']), 'Prepaid')
  assert.equal(helper.paymentType(['COD', 'Razorpay']), 'Mixed / review')
  assert.equal(helper.paymentType([]), 'Unknown / manual')
  assert.equal(helper.paymentType(['Gokwik PPCOD']), 'Mixed / review')
  assert.equal(helper.paymentType(['GoKwik Payments']), 'Unknown / manual')
  assert.equal(helper.paymentType(['Gokwik UPI']), 'Prepaid')
  assert.equal(helper.paymentType(['manual', 'Razorpay']), 'Mixed / review')
})
test('successful captures do not double count authorization; later refunds stay outside October cash cohort totals', () => {
  const result = helper.reconcileOctober([order()], [], [], [])
  assert.equal(result.totals.bookedIncludingTax, 120050)
  assert.equal(result.totals.successfulCollectionsLifetime, 120050)
  assert.equal(result.totals.octoberCollections, 120050)
  assert.equal(result.totals.successfulRefundsLifetime, 10000)
  assert.equal(result.totals.octoberRefunds, 0)
  assert.equal(result.verifiedProfit, null)
  assert.equal(result.bankMatchedOrders, 0)
  assert.equal(result.rows[0].products[0].total, 110050)
  assert.ok(result.warnings.some(value => /No October bank/.test(value)))
  assert.equal(result.rows[0].recordedCost, null)
})
test('cancelled bookings remain separate; default imported costs are unverified and receipt costs never become sold COGS', () => {
  const result = helper.reconcileOctober([order({ cancelledAt: '2026-10-05T00:00:00Z' })], [{
    id: 'local', shopifyOrderId: '123', platform: 'Shopify', quantity: 2, productionCostPerPiece: 600, status: 'Order Placed',
  }], [], [{ id: 'receipt', data: { date: '2026-10-03', earnedAmount: 250, actualTotalCost: 700 } }])
  assert.equal(result.totals.cancelled, 1)
  assert.equal(result.totals.cancelledBookedIncludingTax, 120050)
  assert.equal(result.rows[0].recordedCost, 120000)
  assert.ok(result.rows[0].issues.some(value => /unverified/.test(value)))
  assert.ok(result.rows[0].issues.some(value => /cancellation/.test(value)))
  assert.equal(result.actualCostAllocatedOrders, 0)
  assert.equal(result.totals.recordedTailorEarned, 25000)
  assert.equal(result.totals.unallocatedReceiptCost, 70000)
})
test('bank descriptions flag candidates but cannot prove order matches or create revenue twice', () => {
  const bank = (id, extra) => ({ id, txn_date: '2026-10-02', credit: '100.00', debit: '0.00', particulars: 'Razorpay', ...extra })
  const result = helper.reconcileOctober([order()], [], [bank('one'), bank('capital', { is_owner_capital: true }), bank('transfer', { is_internal_transfer: true }),
    bank('nov', { txn_date: '2026-11-01' })], [])
  assert.equal(result.totals.bankCredits, 30000)
  assert.equal(result.totals.settlementCandidateCredits, 10000)
  assert.equal(result.totals.bankRows, 3)
  assert.equal(result.bankMatchedOrders, 0)
  assert.ok(result.bankRows.every(row => /Unmatched/.test(row.matchStatus)))
})
test('approved October labour stays separate from receipt costs and never proves payment or sold COGS', () => {
  const entry = (id, fields = {}) => ({ document_id: id, data: { date: '2026-10-12', type: 'production', qcStatus: 'approved', amount: 250, ...fields } })
  const result = helper.reconcileOctober([order()], [], [], [
    { id: 'receipt', data: { date: '2026-10-12', earnedAmount: 250, actualTotalCost: 700 } },
  ], true, [entry('approved'), entry('pending', { qcStatus: 'pending' }), entry('deleted', { deletedAt: '2026-10-14' }),
    entry('voided', { voidedAt: '2026-10-14' }), entry('november', { date: '2026-11-01' }), entry('undated', { date: undefined }),
    entry('payment', { type: 'payment' })])
  assert.equal(result.labour.length, 1)
  assert.equal(result.totals.approvedLedgerAmount, 25000)
  assert.equal(result.totals.recordedTailorEarned, 25000)
  assert.equal(result.totals.unallocatedReceiptCost, 70000)
  assert.equal(result.verifiedProfit, null)
  assert.equal(result.actualCostAllocatedOrders, 0)
})
test('transaction truncation cannot publish incomplete collection totals', () => {
  assert.throws(() => helper.reconcileOctober([order({ transactions: Array(100).fill(order().transactions[0]) })], [], [], []), /incomplete collection totals/)
})
test('October payments use payout date, retain work periods/notes, exclude voids and never double count work or bank debits', () => {
  const payment = (id, fields = {}) => ({ document_id: id, data: { type: 'payment', date: '2026-10-12', amount: 1000, tailor: 'Test tailor',
    periodStart: '2026-09-20', periodEnd: '2026-09-30', note: 'Recorded payout note', ...fields } })
  const result = helper.reconcileOctober([], [], [{ id: 'bank', txn_date: '2026-10-12', debit: 1000, credit: 0 }], [], true, [
    payment('paid'), payment('void', { voidedAt: '2026-10-13' }), payment('deleted', { deletedAt: '2026-10-13' }),
    payment('november', { date: '2026-11-01' }), payment('undated', { date: undefined }),
    { document_id: 'work', data: { type: 'production', date: '2026-10-12', qcStatus: 'approved', amount: 250 } },
  ])
  assert.equal(result.totals.recordedTailorPaid, 100000)
  assert.equal(result.totals.tailorPaymentRows, 1)
  assert.equal(result.totals.bankDebits, 100000)
  assert.equal(result.totals.approvedLedgerAmount, 25000)
  assert.equal(result.tailorPayments[0].periodStart, '2026-09-20')
  assert.equal(result.tailorPayments[0].note, 'Recorded payout note')
  assert.match(result.tailorPayments[0].bankMatch, /Not matched/)
  assert.equal(result.verifiedProfit, null)
  assert.ok(result.warnings.some(w => /no October closing tailor balance/.test(w)))
  const missing = helper.reconcileOctober([], [], [], [], true, [payment('invalid', { amount: null }), payment('negative', { amount: -1 })])
  assert.equal(missing.totals.tailorPaymentRows, 2)
  assert.ok(missing.tailorPayments.every(row => row.amount === null))
  assert.ok(missing.warnings.some(w => /payment sum is incomplete/.test(w)))
})
test('invalid currencies, duplicate live identities and outside-month results fail explicitly', () => {
  assert.throws(() => helper.reconcileOctober([order(), order()], [], [], []), /Duplicate Shopify/)
  assert.throws(() => helper.reconcileOctober([order({ createdAt: '2026-11-01T10:00:00Z' })], [], [], []), /outside October/)
  assert.throws(() => helper.reconcileOctober([order({ totalPriceSet: { shopMoney: { amount: '100', currencyCode: 'USD' } } })], [], [], []), /non-INR/)
})
test('October API is read-only and authenticates before invoking external or database reads', async () => {
  const route = load('src/app/api/finance/october-review/route.ts', {
    '@/lib/server-auth': { getSessionUser: () => null }, '@/lib/shopify': { shopifyGraphQL() { throw new Error('Must not run') } },
    '@/lib/october-reconciliation': helper, '@/lib/shipping-stats': {},
    '@supabase/supabase-js': { createClient() { throw new Error('Must not run') } },
  })
  assert.equal((await route.GET(new (require('next/server').NextRequest)('https://test.invalid/api/finance/october-review'))).status, 401)
  const source = readFileSync('src/app/api/finance/october-review/route.ts', 'utf8')
  assert.doesNotMatch(source, /\.insert\(|\.update\(|\.upsert\(|\.delete\(|\.rpc\(/)
  assert.match(source, /no incomplete totals were published/)
  assert.match(source, /no-store/)
})
test('October UI exposes evidence load, read-only scope and never claims verified profit', () => {
  const React = require('react')
  const Component = load('src/components/OctoberReconciliation.tsx', {
    react: React, './BankStatementImport': load('src/components/BankStatementImport.tsx', { react: React }),
  }).default
  const html = require('react-dom/server').renderToStaticMarkup(React.createElement(Component))
  assert.match(html, /October 2026/)
  assert.match(html, /Load October evidence/)
  assert.match(html, /not an audited profit statement/)
  assert.doesNotMatch(readFileSync('src/app/page.tsx','utf8'), /october_review|OctoberReconciliationLazy/)
})
