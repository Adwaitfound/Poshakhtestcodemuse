import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { buildStoreSaleEvents, sendStoreSaleEvents, storeSalesWindow } from '../../src/lib/meta-store-sales.ts'
import { prepareStoreSales } from '../../src/lib/meta-store-sales-server.ts'
import { indiaDate } from '../../src/lib/offline-order-dates.ts'

const sha = value => createHash('sha256').update(value).digest('hex')
const now = new Date('2026-12-18T10:00:00Z')
const bill = (id, data) => ({ id, created_at: '2026-12-15T08:00:00Z', data: { orderDate: '2026-12-15', status: 'Taken', storeId: 'fc', totalBill: 4000, customerName: 'Asha Rao Kulkarni', ...data } })

test('builds hashed physical-store purchases only for consented, unsent, active bills', () => {
  const rows = [
    bill('a', { phone: '98765 43210', orderNumber: 'FC-1', customerId: 'c1', discount: { offer: { code: 'store500' } }, refundedAmount: 500 }),
    bill('b', { phone: '9876500000' }),
    bill('c', { phone: '9876543210', status: 'Cancelled' }),
    bill('d', { phone: '123' }),
    bill('e', { phone: '9876543210' }),
    bill('f', { phone: '9876543210', storeId: 'br', orderDate: '2026-12-01' }),
    bill('g', { phone: '9876543210', appOrderRef: 'UK-1' }),
  ]
  const result = buildStoreSaleEvents(rows, {
    since: '2026-12-10', until: '2026-12-18', storeIds: ['fc', 'br'], now,
    consentedPhones: new Set(['+919876543210']), sentOrderIds: new Set(['e']),
  })
  assert.deepEqual(result.orderIds, ['a'])
  const [event] = result.events
  assert.equal(event.event_id, 'offline_order_a')
  assert.equal(event.action_source, 'physical_store')
  assert.equal(event.event_time, Math.floor(Date.parse('2026-12-15T08:00:00Z') / 1000))
  assert.deepEqual(event.user_data.ph, [sha('919876543210')])
  assert.deepEqual(event.user_data.fn, [sha('asha')])
  assert.deepEqual(event.user_data.ln, [sha('kulkarni')])
  assert.deepEqual(event.custom_data, { currency: 'INR', value: 3500, order_id: 'FC-1', store: 'FC Road', offer_code: 'STORE500' })
  const [fc, br] = result.summaries
  assert.deepEqual({ ...fc }, { storeId: 'fc', label: 'FC Road', bills: 5, ready: 1, readyValue: 3500, walkinOffer: 1, alreadySent: 1, cancelled: 1, noPhone: 1, noConsent: 1 })
  assert.equal(br.bills, 0)
})

test('rejects windows outside the Meta 61-day limit or in the future', () => {
  assert.deepEqual(storeSalesWindow('2026-12-01', '2026-12-18', now), { since: '2026-12-01', until: '2026-12-18' })
  assert.throws(() => storeSalesWindow('2026-09-01', '2026-12-18', now), /last 61 days/)
  assert.throws(() => storeSalesWindow('2026-12-10', '2026-12-19', now), /future/)
  assert.throws(() => storeSalesWindow('2026-12-12', '2026-12-10', now), /before/)
})

test('matches consent when stored and billed phone formats differ', async () => {
  const today = indiaDate()
  const tableData = {
    marketing_contacts: [{ phone: '98765 43210' }],
    offline_team_activity: [],
    offline_orders: [{
      id: 'formatted-phone',
      created_at: `${today}T08:00:00Z`,
      list_data: { orderDate: today, status: 'Taken', storeId: 'fc', totalBill: 4000, phone: '+91 98765-43210' },
    }],
  }
  const admin = {
    from(table) {
      const query = {
        select() { return this },
        eq() { return this },
        is() { return this },
        not() { return this },
        gte() { return this },
        order() { return this },
        range: async () => ({ data: tableData[table], error: null }),
      }
      return query
    },
  }
  const result = await prepareStoreSales(admin, today, today, ['fc'])
  assert.equal(result.events.length, 1)
  assert.equal(result.summaries[0].noConsent, 0)
})

test('sends in batches with test code and surfaces Meta errors', async () => {
  const calls = []
  const fetcher = async (url, init) => {
    calls.push({ url, body: JSON.parse(init.body), auth: init.headers.Authorization })
    return new Response(JSON.stringify({ events_received: JSON.parse(init.body).data.length }), { status: 200 })
  }
  const events = Array.from({ length: 501 }, (_, index) => ({ event_id: String(index) }))
  const result = await sendStoreSaleEvents(events, { pixelId: 'px', accessToken: 'tok', apiVersion: 'v27.0', testEventCode: 'TEST1', fetcher })
  assert.equal(result.received, 501)
  assert.equal(calls.length, 2)
  assert.equal(calls[0].url, 'https://graph.facebook.com/v27.0/px/events')
  assert.equal(calls[0].body.test_event_code, 'TEST1')
  assert.equal(calls[0].auth, 'Bearer tok')
  const failing = async () => new Response(JSON.stringify({ error: { message: 'Invalid parameter' } }), { status: 400 })
  await assert.rejects(sendStoreSaleEvents(events.slice(0, 1), { pixelId: 'px', accessToken: 'tok', apiVersion: 'v27.0', fetcher: failing }), /Invalid parameter/)
})
