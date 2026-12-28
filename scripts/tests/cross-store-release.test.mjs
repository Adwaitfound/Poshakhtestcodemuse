import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const { NextRequest } = require('next/server')
const load = (file, overrides = {}) => {
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', code)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}
const shared = load('src/lib/shared-customer-identity.ts')
const users = [
  { role: 'fc', teamRole: 'staff', storeId: 'br', teamMemberId: '7e00f447-4a98-49fd-a0d0-da8519068584', name: 'BR' },
  { role: 'fc', teamRole: 'staff', storeId: 'fc', teamMemberId: 'fc-staff', name: 'FC' },
]
const rows = [
  { id: 'foreign', data: { name: 'Customer', phone: '123', address: 'Address', storeTags: ['fc'],
    latestMeasurementProfile: { orderId: 'fc-order', measurements: { secret: 'private' } }, secret: 'private' } },
  { id: 'both', data: { name: 'Shared', storeTags: ['fc', 'br'], measurements: { secret: 'private' },
    measurementHistory: [{ orderId: 'fc-order' }, { orderId: 'br-order' }, { measurements: { secret: 'private' } }],
    latestMeasurementProfile: { orderId: 'fc-order', measurements: { secret: 'private' } } } },
  { id: 'legacy', data: { name: 'Legacy', createdFromStore: 'fc', storeTags: ['br'],
    measurements: { secret: 'private' }, measurementHistory: [{ measurements: { secret: 'private' } }] } },
  { id: 'incomplete', data: { name: 'Incomplete tags', createdFromStore: 'fc', storeTags: ['fc'],
    measurements: { secret: 'private' } } },
]
const orders = [
  { id: 'fc-order', data: { customerId: 'both', storeId: 'fc', garments: [{ id: 'fc-job', type: 'Kurta', measurementUnit: 'in', measurementsConfirmed: false, measurements: { Chest: '38' } }] } },
  { id: 'br-order', data: { customerId: 'both', storeId: 'br', garments: [{ id: 'br-job', type: 'Kurta', measurementUnit: 'cm', measurementsConfirmed: false, measurements: { Chest: '96' } }] } },
  { id: 'incomplete-fc', data: { customerId: 'incomplete', storeId: 'fc', garments: [] } },
  { id: 'incomplete-br', data: { customerId: 'incomplete', storeId: 'br', garments: [] } },
]
function fixture(session, failure = false) {
  const calls = []
  const admin = {
    from(table) {
      let id = ''
      const query = { select: () => query, eq: (_field, value) => { id = value; return query }, order: () => query,
        range: async () => ({ data: table === 'offline_customers' ? rows : orders.filter(order => order.data.customerId === id), error: failure ? { message: 'unavailable' } : null }),
        maybeSingle: async () => ({ data: rows.find(row => row.id === id) || null, error: failure ? { message: 'unavailable' } : null }) }
      return query
    },
    rpc: async (...args) => { calls.push(args); return { data: { customer: {} }, error: null } },
  }
  const previous = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture'
  try {
    return { calls, route: load('src/app/api/fc/customers/route.ts', {
      '@supabase/supabase-js': { createClient: () => admin },
      '@/lib/shared-customer-identity': shared,
      '@/lib/server-auth': { getSessionUser: () => session },
      '@/lib/team-auth': { activeTeamSession: async () => ({ session }), logTeamActivity: async () => {} },
    }) }
  } finally {
    for (const [index, key] of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].entries()) {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    }
  }
}
const request = path => new NextRequest(`https://app.invalid/api/fc/customers?${path}`)

test('both stores can select cross-store identities without receiving foreign profiles', async () => {
  for (const session of users) {
    const { route } = fixture(session)
    const result = await (await route.GET(request('directory=1'))).json()
    const other = result.customers.find(row => row.id === (session.storeId === 'br' ? 'foreign' : 'both'))
    assert.equal(other.data.name, session.storeId === 'br' ? 'Customer' : 'Shared')
    assert.equal(other.data.latestMeasurementProfile, undefined)
    assert.equal(other.data.measurements, undefined)
    assert.equal(JSON.stringify(other).includes('private'), false)
  }
})

test('customer details only include orders and measurements for the active store', async () => {
  for (const session of users) {
    const { route } = fixture(session)
    const response = await route.GET(request('customerId=both'))
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.deepEqual(result.orders.map(order => order.id), [`${session.storeId}-order`])
    assert.deepEqual(result.measurementHistory.map(item => item.orderId), [`${session.storeId}-order`])
    assert.deepEqual(result.measurementSources.map(source => source.orderId), [`${session.storeId}-order`])
    if (session.storeId === 'br') assert.equal(result.customer.latestMeasurementProfile, undefined)
    assert.equal(result.customer.measurements, undefined)
  }
})

test('legacy store tags cannot expose unprovenanced measurements to either store', async () => {
  for (const session of users) {
    const { route } = fixture(session)
    const response = await route.GET(request('customerId=legacy'))
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.customer.measurements, undefined)
    assert.equal(JSON.stringify(result).includes('private'), false)
  }
  const unknownOrigin = { storeTags: ['br'], measurements: { secret: 'private' } }
  assert.equal(shared.customerWithVisibleOrderHistory(unknownOrigin, 'br', new Set()).measurements, undefined)
  const incomplete = await (await fixture(users[1]).route.GET(request('customerId=incomplete'))).json()
  assert.equal(incomplete.customer.measurements, undefined)
  const own = { createdFromStore: 'fc', storeTags: ['fc'], measurements: { chest: '36' } }
  assert.equal(shared.customerWithVisibleOrderHistory(own, 'fc', new Set()).measurements, undefined)
  assert.deepEqual(shared.customerWithVisibleOrderHistory(own, 'fc', new Set(), true).measurements, { chest: '36' })
})

test('foreign customer detail is identity only and cannot be changed through the customer API', async () => {
  const { route, calls } = fixture(users[0])
  const result = await (await route.GET(request('customerId=foreign'))).json()
  assert.equal(result.customer.name, 'Customer')
  assert.equal(result.customer.latestMeasurementProfile, undefined)
  assert.deepEqual(result.measurementHistory, [])
  const response = await route.POST(new NextRequest('https://app.invalid/api/fc/customers', {
    method: 'POST', body: JSON.stringify({ action: 'update', customerId: 'foreign', requestId: randomUUID(), updates: { name: 'Changed' } }),
  }))
  assert.equal(response.status, 403)
  assert.equal(calls.length, 0)
})

test('shared directory requires the intended active account and reports load failures', async () => {
  assert.equal((await fixture(null).route.GET(request('directory=1'))).status, 401)
  assert.equal((await fixture({ ...users[0], teamMemberId: 'another' }).route.GET(request('directory=1'))).status, 403)
  assert.equal((await fixture(users[0], true).route.GET(request('directory=1'))).status, 503)
})
