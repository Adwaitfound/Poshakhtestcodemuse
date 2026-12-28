import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
const { NextRequest, NextResponse } = require('next/server')
const { knownCost, onlineProductCost, allocateNetRevenue, profitSummary } = appModule('@/lib/offline-profit')
const line = (type, grossRevenue, unitCost = null, quantity = 1) => ({ type, grossRevenue, netRevenue: 0, unitCost, quantity })
test('exact penny discount allocation preserves mixed-bill revenue and excludes uncosted lines only from profit', () => {
  const lines = allocateNetRevenue([line('product', 100, 20, 2), line('tailoring', 100, null), line('tailoring', 100, 110)], 250)
  assert.deepEqual(lines.map(line => line.netRevenue), [83.34, 83.33, 83.33])
  const summary = profitSummary(lines)
  assert.equal(summary[0].profit, 43.34)
  assert.equal(summary[1].revenue, 166.66)
  assert.equal(summary[1].profit, -26.67)
  assert.equal(summary[1].missingRevenue, 83.33)
  assert.equal(summary[1].missingLines, 1)
  assert.equal(profitSummary(allocateNetRevenue([line('product', 40)], 40))[0].profit, null)
  assert.equal(knownCost(0), 0)
  for (const input of [null, undefined, '', -1, 'bad', Infinity]) assert.equal(knownCost(input), null)
  assert.throws(() => allocateNetRevenue([line('product', 10)], 11), /does not match/)
  assert.equal(onlineProductCost({ actualCostPerMeter: 0, costPerMeter: 20 }, true), 20)
  assert.equal(onlineProductCost({ type: 'jewellery', costPerMeter: 30 }, false), 30)
  assert.equal(onlineProductCost({ type: 'outfit', costPerMeter: 30 }, false), null)
})
const fail = (error, status = 400) => NextResponse.json({ error }, { status })
function route(session, data = {}, calls = []) {
  const admin = {
    rpc: async (...args) => { calls.push(args); return { data: { saved: true }, error: null } },
    from(table) {
      const filters = []; let range = null
      const builder = {
        select: () => builder, order: () => builder,
        eq: (key, value) => { filters.push([key, value]); return builder },
        or: () => { filters.push(['fc', true]); return builder },
        range: (start, end) => { range = [start, end]; return builder },
        maybeSingle: () => { builder.single = true; return builder },
        then(resolve, reject) {
          calls.push(table)
          let rows = (data[table] || []).map(row => table === 'offline_orders' ? { ...row, list_data: row.list_data ?? row.data } : row)
          for (const [key, value] of filters) rows = rows.filter(row => key === 'fc' ? !row.data.storeId || row.data.storeId === 'fc' : key === 'list_data->>storeId' ? row.list_data.storeId === value : row[key] === value)
          if (range) rows = rows.slice(range[0], range[1] + 1)
          return Promise.resolve({ data: builder.single ? rows[0] || null : rows, error: null }).then(resolve, reject)
        },
      }
      return builder
    },
  }
  const compiled = ts.transpileModule(readFileSync('src/app/api/fc/profit/route.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => name === '@/lib/team-server' ? {
    teamRequestContext: async () => session ? { session, admin } : { response: fail('Sign in', 401) },
    isOfflineAdmin: session => ['owner', 'admin'].includes(session.role), teamFail: fail,
  } : appModule(name) || require(name), module, module.exports)
  return module.exports
}
const req = (body, query = '?storeId=fc&start=2026-11-01&end=2026-11-30') => new NextRequest(`http://localhost/api/fc/profit${query}`,
  body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
test('tailor-floor finance is admin-only and uses only the requested order tailoring share of the bill', async () => {
  const query = '?storeId=br&tailoring=1&orderId=order-1'
  assert.equal((await route({ role: 'fc', name: 'Papori' }).GET(req(undefined, query))).status, 403)
  const bill = { storeId: 'br', totalBill: 900, subtotal: 1000, items: [{ id: 'item', itemName: 'Fabric', qty: 1, price: 600, stockId: 'fc_fab:fabric' }],
    garments: [{ id: 'job', type: 'Blouse', quantity: 1, serviceCharge: 400, tailorCost: 150, tailorName: 'Tailor A', tailoringStage: 'Ready' }] }
  const calls = []
  const api = route({ role: 'admin' }, { offline_orders: [{ id: 'order-1', data: bill }, { id: 'order-2', data: bill }] }, calls)
  const response = await api.GET(req(undefined, query))
  assert.equal(response.status, 200)
  const { lines } = await response.json()
  assert.deepEqual(lines.map(({ orderId, id, type, netRevenue, unitCost, tailoringStage }) => ({ orderId, id, type, netRevenue, unitCost, tailoringStage })), [
    { orderId: 'order-1', id: 'job', type: 'tailoring', netRevenue: 360, unitCost: 150, tailoringStage: 'Ready' },
  ])
  assert.equal(calls.includes('fc_fabrics'), false)
})
test('cost API blocks other non-admin roles before querying private tables or writing', async () => {
  const calls = []
  assert.equal((await route(null, {}, calls).GET(req())).status, 401)
  for (const session of [{ role: 'staff' }, { role: 'fc' }, { role: 'fc', teamRole: 'manager', storeId: 'fc' }, { role: 'fc', teamRole: 'staff', storeId: 'both' }]) {
    const api = route(session, {}, calls)
    assert.equal((await api.GET(req())).status, 403)
    assert.equal((await api.POST(req({}))).status, 403)
  }
  assert.equal(calls.length, 0)
  const api = route({ role: 'owner', name: 'Owner' }, {}, calls)
  assert.equal((await api.GET(req(undefined, '?storeId=online'))).status, 403)
  assert.equal((await api.GET(req(undefined, '?storeId=fc&start=bad&end=bad'))).status, 400)
  assert.equal((await api.POST(req({ action: 'rate', requestId: randomUUID(), service: 'Shirt', expectedRevision: 0, customerCharge: 100, tailorCost: -1 }))).status, 400)
  assert.equal(calls.length, 0)
  assert.equal((await api.POST(req({ action: 'rate', requestId: randomUUID(), service: 'Shirt', expectedRevision: 0, customerCharge: 100, tailorCost: null }))).status, 200)
  assert.equal(calls[0][0], 'manage_offline_profit_cost')
})
test('Papori can read both store reports but cannot change costs', async () => {
  const calls = []
  const api = route({ role: 'fc', teamRole: 'staff', storeId: 'both', teamMemberId: '7cfe271b-386f-4b45-bcc7-87ea567d7010' }, {}, calls)
  for (const store of ['fc', 'br']) assert.equal((await api.GET(req(undefined, `?storeId=${store}&start=2026-11-01&end=2026-11-30`))).status, 200)
  assert.equal((await api.GET(req(undefined, '?storeId=online'))).status, 403)
  const before = calls.length
  assert.equal((await api.POST(req({ action: 'rate' }))).status, 403)
  assert.equal(calls.length, before)
})
test('report handles fabric metres, quantity, missing/zero catalogue cost, deleted stock, job overrides, dates and store isolation', async () => {
  const jobId = randomUUID()
  const order = (id, patch) => ({ id, data: { storeId: 'fc', orderNumber: id, customerName: 'Customer', orderDate: '2026-11-02', status: 'Taken', items: [], garments: [], ...patch } })
  const data = {
    offline_prices: [{ id: 'config', data: { Shirt: { basePrice: 200, addons: { Pocket: 50 }, measurements: ['Chest'] } } }],
    offline_service_cost_rates: [{ service: 'Shirt', customer_charge: 200, tailor_cost: 80, revision: 1 }],
    offline_job_costs: [{ order_id: 'mixed', job_id: jobId, unit_cost: 70, revision: 2 }],
    fc_fabrics: [{ id: 'fabric', data: { costPerMeter: 25 } }, { id: 'zero', data: { costPrice: 0 } }, { id: 'piece', data: { costPrice: 50 } }],
    fabrics: [],
    offline_orders: [
      order('mixed', { totalBill: 500, discountTotal: 100, items: [{ id: 'material', stockId: 'fc_fab:fabric', itemName: 'Fabric', unitType: 'fabric_roll', qty: 2.5, price: 80 }],
        garments: [{ id: jobId, type: 'Shirt', quantity: 2, serviceCharge: 400, addonCharges: 0 }] }),
      order('missing', { totalBill: 100, items: [{ id: 'zero', stockId: 'fc_fab:zero', qty: 1, price: 50 }, { id: 'deleted', stockId: 'fc_fab:deleted', qty: 1, price: 50 }] }),
      order('tailor', { totalBill: 100, garments: [{ type: 'Shirt', quantity: 1, serviceCharge: 100 }] }),
      order('legacy-fc', { storeId: undefined, totalBill: 70, items: [{ id: 'piece', stockId: 'fc_fab:piece', qty: 1, price: 70 }] }),
      order('other-store', { storeId: 'br', totalBill: 900, garments: [{ type: 'BR custom service', serviceCharge: 0 }] }),
      order('cancelled', { status: 'Cancelled', totalBill: 900 }),
      order('backdated', { orderDate: '2026-10-31', totalBill: 900 }),
      order('historical-unresolved', { totalBill: 90, garmentType: 'Shirt', serviceCharge: 50 }),
    ],
  }
  const api = route({ role: 'owner', name: 'Owner' }, data)
  const response = await api.GET(req())
  assert.equal(response.status, 200)
  const report = await response.json()
  assert.equal(report.excludedBills, 1)
  assert.equal(report.excludedRevenue, 90)
  assert.equal(report.lines.length, 6)
  const job = report.lines.find(line => line.id === jobId)
  assert.equal(job.unitCost, 70)
  assert.equal(job.quantity, 2)
  assert.equal(job.costRevision, 2)
  assert.equal(report.lines.find(line => line.id === 'material').unitCost, 25)
  assert.equal(report.lines.find(line => line.id === 'zero').unitCost, null)
  assert.equal(report.lines.find(line => line.id === 'deleted').unitCost, null)
  assert.equal(report.lines.find(line => line.orderId === 'tailor').unitCost, 80)
  assert.equal(report.summaries[0].missingLines, 2)
  assert.ok(report.rates.some(rate => rate.service === 'BR custom service'))
  assert.equal(report.lines.reduce((sum, line) => sum + Math.round(line.netRevenue * 100), 0), 77000)
  const br = await (await api.GET(req(undefined, '?storeId=br&start=2026-11-01&end=2026-11-30'))).json()
  assert.equal(br.lines.length, 0)
  assert.equal(br.excludedRevenue, 900)
})
test('report paginates orders and private overrides, and never guesses a historical discount or missing material component', async () => {
  const jobId = randomUUID()
  const rows = Array.from({ length: 501 }, (_, index) => ({ id: `order-${index}`, data: { storeId: 'fc', orderDate: '2026-11-02', totalBill: 100,
    garments: [{ id: jobId, type: 'Shirt', serviceCharge: 100, quantity: 1 }] } }))
  const overrides = rows.map(row => ({ order_id: row.id, job_id: jobId, unit_cost: 80, revision: 1 }))
  rows.push({ id: 'missing-material', data: { storeId: 'fc', orderDate: '2026-11-02', totalBill: 90, discountTotal: 60, garments: [{ id: jobId, type: 'Shirt', serviceCharge: 100 }] } },
    { id: 'unverified-discount', data: { storeId: 'fc', orderDate: '2026-11-02', totalBill: 90, garments: [{ id: jobId, type: 'Shirt', serviceCharge: 100 }] } })
  const report = await (await route({ role: 'owner' }, { offline_orders: rows, offline_job_costs: overrides }).GET(req())).json()
  assert.equal(report.lines.length, 501)
  assert.equal(report.lines.at(-1).unitCost, 80)
  assert.equal(report.excludedBills, 2)
  assert.equal(report.excludedRevenue, 180)
  assert.equal(report.summaries[1].missingLines, 0)
})
test('tailoring cost uses the rate saved at assignment, then the assigned tailor rate, before the service default', async () => {
  const row = (id, job) => ({ id, data: { storeId: 'fc', orderNumber: id, orderDate: '2026-11-02', totalBill: 1000, garments: [{ id: randomUUID(), type: 'Kurta', quantity: 1, serviceCharge: 1000, ...job }] } })
  const report = await (await route({ role: 'owner' }, {
    offline_service_cost_rates: [{ service: 'Kurta', customer_charge: 1000, tailor_cost: 500, revision: 1 }],
    offline_tailor_rates: [{ tailor_name: 'Azim', service: 'kurta', cost: 350 }],
    offline_orders: [row('saved', { tailorName: 'Azim', tailorCost: 300 }), row('current', { tailorName: 'Azim' }), row('other', { tailorName: 'Allaudin' }), row('none', {})],
  }).GET(req())).json()
  const cost = id => report.lines.find(line => line.orderId === id)
  assert.equal(cost('saved').unitCost, 300)
  assert.equal(cost('current').unitCost, 350)
  assert.equal(cost('current').costSource, 'Azim rate')
  assert.equal(cost('other').unitCost, 500)
  assert.equal(cost('none').unitCost, 500)
})
