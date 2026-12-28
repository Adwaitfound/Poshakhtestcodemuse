import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { createHash } from 'node:crypto'
import { sql } from './tailor-db.mjs'
const q = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const action = (body, role = 'owner') => JSON.parse(sql(`select manage_offline_profit_cost(${q({ requestId: randomUUID(), ...body })},'Owner','${role}');`))
test('cost privacy, rates, revisions, audited retries and public customer charges preserve existing bills/addons/measurements', () => {
  for (const table of ['offline_service_cost_rates', 'offline_job_costs', 'offline_profit_cost_audit']) {
    for (const role of ['anon', 'authenticated']) assert.equal(sql(`select has_table_privilege('${role}','${table}','select');`), 'f')
  }
  assert.equal(sql(`select has_function_privilege('authenticated','manage_offline_profit_cost(jsonb,text,text)','execute');`), 'f')
  sql(`insert into offline_prices(id,data) values('config',${q({ Shirt: { basePrice: 200, addons: { Pocket: 50 }, measurements: ['Chest'] } })})
    on conflict(id) do update set data=excluded.data;`)
  const before = sql(`select coalesce(jsonb_agg(data order by id),'[]') from offline_orders;`)
  const body = { action: 'rate', service: 'Shirt', customerCharge: 250, tailorCost: null, expectedRevision: 0, requestId: randomUUID() }
  assert.throws(() => action(body, 'staff'), /Administrator/)
  assert.throws(() => action({ ...body, tailorCost: -1 }), /Valid tailor cost/)
  assert.throws(() => action({ ...body, tailorCost: 1.001 }), /two decimals/)
  const saved = action(body)
  assert.deepEqual(action(body), saved)
  assert.throws(() => action({ ...body, tailorCost: 20 }), /another cost action/)
  assert.throws(() => action({ ...body, requestId: randomUUID() }), /changed/)
  const prices = JSON.parse(sql(`select data from offline_prices where id='config';`))
  assert.deepEqual(prices.Shirt, { basePrice: 250, addons: { Pocket: 50 }, measurements: ['Chest'] })
  assert.ok(!JSON.stringify(prices).includes('tailor'))
  assert.equal(sql(`select tailor_cost is null from offline_service_cost_rates where service='Shirt';`), 't')
  action({ ...body, requestId: randomUUID(), expectedRevision: 1, tailorCost: 0 })
  assert.equal(sql(`select tailor_cost from offline_service_cost_rates where service='Shirt';`), '0.00')
  assert.equal(sql(`select coalesce(jsonb_agg(data order by id),'[]') from offline_orders;`), before)
  assert.equal(sql(`select count(*) from offline_profit_cost_audit;`), '2')
})
test('per-job override validates store/job, retains audit, rejects stale revisions and supports synthetic historical jobs', () => {
  const jobId = randomUUID()
  const bill = { storeId: 'fc', orderNumber: 'PROFIT-1', status: 'Taken', totalBill: 400, garments: [{ id: jobId, type: 'Shirt', quantity: 2, serviceCharge: 400 }] }
  sql(`insert into offline_orders(id,data) values('profit-job',${q(bill)}),('profit-legacy',${q({ ...bill, garments: [], garmentType: 'Shirt', serviceCharge: 400 })});`)
  const before = sql(`select data from offline_orders where id='profit-job';`)
  const body = { action: 'job', storeId: 'fc', orderId: 'profit-job', jobId, tailorCost: 80, expectedRevision: 0 }
  assert.throws(() => action({ ...body, storeId: 'br' }), /this store/)
  assert.throws(() => action({ ...body, jobId: randomUUID() }), /not found/)
  action(body)
  assert.throws(() => action(body), /changed/)
  const updated = action({ ...body, expectedRevision: 1, tailorCost: 100 })
  assert.equal(updated.before.unit_cost, 80)
  assert.equal(updated.after.unitCost, 100)
  assert.equal(sql(`select data from offline_orders where id='profit-job';`), before)
  const hash = createHash('md5').update('profit-legacy:legacy-job:1').digest('hex')
  const legacyJobId = `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`
  action({ ...body, orderId: 'profit-legacy', jobId: legacyJobId })
  assert.equal(sql(`select unit_cost from offline_job_costs where order_id='profit-legacy';`), '80.00')
})
