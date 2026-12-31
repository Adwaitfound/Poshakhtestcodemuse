import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appModule } from './app-module.mjs'

const dates = appModule('@/lib/offline-order-dates')
test('business dates use India boundaries, remain independent of audit creation and validate calendar days', () => {
  assert.equal(dates.indiaDate(new Date('2026-10-31T20:00:00Z')), '2026-11-01')
  assert.equal(dates.orderBusinessDate({ createdAt: '2026-10-31T20:00:00Z' }), '2026-11-01')
  assert.equal(dates.orderBusinessDate({ orderDate: '2026-10-30', createdAt: '2026-11-01T20:00:00Z' }), '2026-10-30')
  assert.throws(() => dates.validateOrderDate('2026-02-30'), /valid/)
  assert.equal(dates.validateOrderDate('2028-02-29'), '2028-02-29')
  assert.deepEqual(dates.monthDateRange(new Date('2026-10-31T20:00:00Z')), { start: '2026-11-01', end: '2026-12-01' })
})
test('collection periods follow actual signed receipt dates, never the edited business date or cumulative paid', () => {
  const order = { orderDate: '2026-10-01', advancePaid: 700, paymentReceipts: [
    { amount: 500, receivedAt: '2026-10-31T20:00:00Z' },
    { amount: 300, receivedAt: '2026-10-30T12:00:00Z' },
    { amount: -100, receivedAt: '2026-11-02T12:00:00Z' },
    { amount: 200, receivedAt: null },
  ] }
  assert.equal(dates.collectionsForPeriod([order], '2026-11-01', '2026-12-01'), 400)
  assert.equal(dates.collectionsForPeriod([{ ...order, orderDate: '2026-11-01' }], '2026-11-01', '2026-12-01'), 400)
  assert.equal(dates.collectionsForPeriod([{ advancePaid: 100, createdAt: '2026-11-01' }], '2026-11-01', '2026-12-01'), 0)
})

test('month revenue division separates this-month orders, older orders and cash collected in the month', () => {
  const now = new Date('2026-12-31T12:00:00+05:30')
  const orders = [
    // December order: 10,000 bill, 6,000 paid in December, 4,000 outstanding.
    { orderDate: '2026-12-05', totalBill: 10000, advancePaid: 6000, balanceDue: 4000,
      paymentReceipts: [{ amount: 6000, receivedAt: '2026-12-05T10:00:00+05:30' }] },
    // December order paid partly with an undated historical receipt.
    { orderDate: '2026-12-10', totalBill: 2000, advancePaid: 2000, balanceDue: 0,
      paymentReceipts: [{ amount: 500, receivedAt: null }, { amount: 1500, receivedAt: '2026-12-20T10:00:00+05:30' }] },
    // November order: balance collected in December, still 1,000 outstanding.
    { orderDate: '2026-11-15', totalBill: 8000, advancePaid: 7000, balanceDue: 1000,
      paymentReceipts: [
        { amount: 3000, receivedAt: '2026-11-15T10:00:00+05:30' },
        { amount: 4000, receivedAt: '2026-12-02T10:00:00+05:30' },
      ] },
    // Older delivered-but-unpaid and product bills still count as outstanding.
    { orderDate: '2026-10-01', status: 'Delivered', totalBill: 3000, advancePaid: 2500, balanceDue: 500, paymentReceipts: [] },
    // Cancelled December order: no revenue/outstanding; December refund is cash out.
    { orderDate: '2026-12-08', status: 'Cancelled', totalBill: 9999, advancePaid: 0, balanceDue: 9999,
      paymentReceipts: [{ amount: -700, receivedAt: '2026-12-09T10:00:00+05:30' }] },
    // Overpaid December order: paid capped at bill, excess apart.
    { orderDate: '2026-12-12', totalBill: 1000, advancePaid: 1200, balanceDue: 0,
      paymentReceipts: [{ amount: 1200, receivedAt: '2026-12-12T10:00:00+05:30' }] },
  ]
  const d = dates.monthRevenueDivision(orders, now)
  assert.equal(d.start, '2026-12-01')
  assert.equal(d.currentOrderCount, 3)
  assert.equal(d.currentRevenue, 13000)
  assert.equal(d.paidAgainstCurrent, 9000)
  assert.equal(d.outstandingCurrent, 4000)
  assert.equal(d.currentRevenue, d.paidAgainstCurrent + d.outstandingCurrent)
  assert.equal(d.overpaidCurrent, 200)
  assert.equal(d.collectedInMonthFromCurrent, 8700)
  assert.equal(d.collectedInMonthFromOlder, 4000)
  assert.equal(d.collectedInMonthFromOther, -700)
  assert.equal(d.totalCollectedInMonth, 12000)
  assert.equal(d.outstandingOlder, 1500)
  assert.equal(d.totalOutstanding, 5500)
  assert.equal(d.totalOutstanding, d.outstandingCurrent + d.outstandingOlder + d.otherOutstanding)
  assert.equal(d.unknownCollectionCount, 1)
  assert.equal(d.unknownCollectionAmount, 500)
})
