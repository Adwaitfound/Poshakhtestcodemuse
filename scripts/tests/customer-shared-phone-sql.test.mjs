import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { reset, sql } from './tailor-db.mjs'

const rpc = body => JSON.parse(sql(`select manage_offline_customer('${JSON.stringify(body).replaceAll("'", "''")}'::jsonb,'Fixture','owner')`))

test('creating a distinct customer with a shared phone requires explicit confirmation and is audited', () => {
  reset()
  const base = { action: 'create', storeId: 'fc', phone: '+91 9123456789' }
  const first = { ...base, requestId: randomUUID(), customerId: randomUUID(), name: 'First' }
  rpc(first)
  const second = { ...base, requestId: randomUUID(), customerId: randomUUID(), name: 'Second', phone: '9123456789' }
  assert.throws(() => rpc(second), /duplicate_phone/)
  assert.throws(() => rpc({ ...second, acknowledgeDuplicatePhone: 'true' }), /duplicate_phone/)
  assert.equal(Number(sql('select count(*) from offline_customers')), 1)
  const confirmed = { ...second, acknowledgeDuplicatePhone: true }
  assert.equal(rpc(confirmed).customerId, second.customerId)
  assert.equal(rpc(confirmed).customerId, second.customerId)
  assert.equal(Number(sql('select count(*) from offline_customers')), 2)
  assert.equal(Number(sql(`select count(*) from offline_customer_audit where request->'acknowledgeDuplicatePhone'='true'::jsonb`)), 1)
})
