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
