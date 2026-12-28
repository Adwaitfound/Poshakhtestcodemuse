import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { reset, sql } from './tailor-db.mjs'

const rpc = (body, role = 'owner') => JSON.parse(sql(`select set_inventory_price_guidance('${JSON.stringify(body).replaceAll("'", "''")}'::jsonb,'Fixture','${role}')`))

test('only an administrator can save expiring, audited advice with revision and retry protection', () => {
  reset()
  const id = randomUUID()
  sql(`insert into inventory_units(id,barcode,unit_type,item_name,location_type,current_quantity) values('${id}','TEST-GUIDANCE','outfit','Fixture','fc',1)`)
  const body = { action: 'set', requestId: randomUUID(), unitId: id, expectedRevision: 0, price: 250.5,
    expiresAt: new Date(Date.now() + 30 * 86400000).toISOString() }
  assert.throws(() => rpc(body, 'fc'), /Administrator access required/)
  assert.equal(rpc(body).revision, 1)
  assert.deepEqual(rpc(body), rpc(body))
  assert.throws(() => rpc({ ...body, requestId: randomUUID(), price: 200 }), /changed/)
  assert.throws(() => rpc({ ...body, price: 200 }), /another action/)
  assert.throws(() => rpc({ ...body, requestId: randomUUID(), expectedRevision: 1, expiresAt: '2020-01-01T00:00:00Z' }), /expiry/)
  const cleared = rpc({ action: 'clear', requestId: randomUUID(), unitId: id, expectedRevision: 1 })
  assert.equal(cleared.active, false)
  assert.equal(cleared.revision, 2)
  assert.equal(rpc({ ...body, requestId: randomUUID(), expectedRevision: 2 }).revision, 3)
  sql(`update inventory_units set status='sold', current_quantity=0 where id='${id}'`)
  assert.throws(() => rpc({ ...body, requestId: randomUUID(), expectedRevision: 3 }), /not currently in stock/)
  assert.equal(Number(sql('select count(*) from inventory_price_guidance_audit')), 3)
  assert.equal(Number(sql(`select current_quantity from inventory_units where id='${id}'`)), 0)
  assert.equal(sql(`select has_function_privilege('authenticated','public.set_inventory_price_guidance(jsonb,text,text)','execute')`), 'f')
})
