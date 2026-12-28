import test from 'node:test'
import assert from 'node:assert/strict'
import { broadcastTags, incomingWhatsAppReply, isStopReply, storeSpendByPhone } from '../../src/lib/bitespeed.ts'
import { drainWhatsAppOutbox } from '../../src/lib/whatsapp-outbox-server.ts'

const env = {
  BITESPEED_API_URL: 'https://api.example.test/send', BITESPEED_API_KEY: 'key', BITESPEED_CHANNEL_ID: 'ch1',
  BITESPEED_TEMPLATE_READY: 'order_ready', BITESPEED_TEMPLATE_BILL_RECEIPT: 'thank_you',
}
const now = Date.parse('2026-12-18T10:00:00Z')

function mockDb({ outbox, orders, optedOut = [] }) {
  const updates = []
  const query = (table) => {
    const state = { table, filters: {}, patch: null }
    const chain = {
      select: () => chain, or: () => chain, order: () => chain, not: () => chain,
      update: patch => { state.patch = patch; return chain },
      eq: (column, value) => { state.filters[column] = value; return chain },
      limit: () => chain,
      maybeSingle: async () => ({ data: orders[state.filters.id] ? { data: orders[state.filters.id] } : null }),
      then: (resolve) => {
        if (state.patch) {
          const row = outbox.find(item => item.id === state.filters.id)
          if (state.filters.status && row.status !== state.filters.status) return resolve({ data: [] })
          Object.assign(row, state.patch); updates.push({ id: row.id, ...state.patch })
          return resolve({ data: [{ id: row.id }] })
        }
        if (table === 'marketing_contacts') return resolve({ data: optedOut.includes(state.filters.phone) ? [{ id: 'x' }] : [] })
        return resolve({ data: outbox.filter(row => row.status === 'pending').map(row => ({ ...row })), error: null })
      },
    }
    return chain
  }
  return { db: { from: query }, updates }
}

test('sends queued order updates through Bitespeed and skips stale, template-less and opted-out ones', async () => {
  const row = (id, order_id, kind, created_at = '2026-12-18T09:59:00Z') => ({ id, order_id, kind, status: 'pending', attempts: 0, created_at, updated_at: created_at })
  const outbox = [row(1, 'o1', 'ready'), row(2, 'o1', 'delivered'), row(3, 'o2', 'ready', '2026-12-10T09:00:00Z'), row(4, 'o3', 'bill_receipt')]
  const orders = {
    o1: { phone: '98765 43210', customerName: 'Asha Rao', orderNumber: 'FC-R-000100', storeId: 'fc', status: 'Ready' },
    o2: { phone: '9876500000', customerName: 'Old', storeId: 'br' },
    o3: { phone: '9822000000', customerName: 'Opted Out', storeId: 'br', totalBill: 3200 },
  }
  const { db } = mockDb({ outbox, orders, optedOut: ['+919822000000'] })
  const calls = []
  const fetcher = async (url, init) => { calls.push({ url, body: JSON.parse(init.body), headers: init.headers }); return new Response('{}', { status: 200 }) }

  const result = await drainWhatsAppOutbox(db, env, fetcher, now)

  assert.deepEqual(result, { configured: true, sent: 1, failed: 0, skipped: 3 })
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://api.example.test/send')
  assert.deepEqual(calls[0].body, {
    channelId: 'ch1', phoneNumber: '919876543210', templateId: 'order_ready',
    templateParams: [{ name: 'customer_name', value: 'Asha' }, { name: 'order_number', value: 'FC-R-000100' }, { name: 'store_name', value: 'Poshakh FC Road' }],
  })
  assert.deepEqual(outbox.map(item => [item.id, item.status, item.detail]), [
    [1, 'sent', null], [2, 'skipped', 'No Bitespeed template set for this message'],
    [3, 'skipped', 'Too old to send'], [4, 'skipped', 'Customer opted out of messages'],
  ])
})

test('leaves the queue untouched and sends nothing until Bitespeed is configured', async () => {
  const outbox = [{ id: 1, order_id: 'o1', kind: 'ready', status: 'pending', attempts: 0, created_at: '2026-12-18T09:59:00Z' }]
  const { db, updates } = mockDb({ outbox, orders: {} })
  const result = await drainWhatsAppOutbox(db, { BITESPEED_API_KEY: 'key' }, async () => { throw new Error('should not send') }, now)
  assert.deepEqual(result, { configured: false, sent: 0, failed: 0, skipped: 0 })
  assert.equal(updates.length, 0)
})

test('marks a rejected send as failed so it is retried later', async () => {
  const outbox = [{ id: 1, order_id: 'o1', kind: 'ready', status: 'pending', attempts: 0, created_at: '2026-12-18T09:59:00Z' }]
  const { db } = mockDb({ outbox, orders: { o1: { phone: '9876543210', storeId: 'fc' } } })
  const result = await drainWhatsAppOutbox(db, env, async () => new Response('template not approved', { status: 400 }), now)
  assert.equal(result.failed, 1)
  assert.equal(outbox[0].status, 'failed')
  assert.equal(outbox[0].attempts, 1)
  assert.match(outbox[0].detail, /HTTP 400\): template not approved/)
})

test('recognises a customer STOP reply from the inbox webhook and ignores our own messages', () => {
  const incoming = { event: 'message_created', message_type: 'incoming', content: ' Stop ', sender: { phone_number: '+919876543210' } }
  assert.deepEqual(incomingWhatsAppReply(incoming), { phone: '+919876543210', message: ' Stop ' })
  assert.equal(isStopReply(' Stop '), true)
  assert.equal(isStopReply('please stop by tomorrow'), false)
  assert.equal(incomingWhatsAppReply({ ...incoming, message_type: 'outgoing' }), null)
  assert.deepEqual(incomingWhatsAppReply({ text: 'UNSUBSCRIBE', from: '919876543210' }), { phone: '+919876543210', message: 'UNSUBSCRIBE' })
})

test('tags broadcast contacts by store, spend and last visit from store bills', () => {
  const history = storeSpendByPhone([
    { phone: '98765 43210', store: 'fc', total: '8000', date: '2026-11-02' },
    { phone: '+919876543210', store: 'br', total: 4000, date: '2026-12-11' },
    { phone: '9876543210', store: 'br', total: 50000, date: '2026-12-15', status: 'Cancelled' },
  ])
  assert.deepEqual(broadcastTags(['store', 'shopify'], history.get('+919876543210')).sort(),
    ['last-visit-2026-12', 'online-buyer', 'spend-10k-plus', 'store-baner', 'store-fc-road'])
  assert.deepEqual(broadcastTags(['store'], undefined), [])
})
