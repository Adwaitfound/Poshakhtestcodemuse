import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const request = store => ({ nextUrl: new URL(`http://localhost/api/fc/tailoring-stock${store == null ? '' : `?storeId=${store}`}`) })

function route({ user = { role: 'admin', name: 'Admin' }, pages = [[]], error = null, throws = false, configured = true, live = true } = {}) {
  const calls = []
  let page = 0
  const client = {
    from(table) {
      calls.push(['from', table])
      const query = {
        then(resolve, reject) {
          const current = page++
          return (throws ? Promise.reject(new Error('connection failed'))
            : Promise.resolve({ data: pages[current] || [], error: Array.isArray(error) ? error[current] : error })).then(resolve, reject)
        },
      }
      for (const method of ['select', 'eq', 'order', 'range']) query[method] = (...args) => {
        calls.push([method, ...args])
        return query
      }
      return query
    },
  }
  const module = { exports: {} }
  const compiled = ts.transpileModule(readFileSync('src/app/api/fc/tailoring-stock/route.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  new Function('require', 'module', 'exports', 'process', compiled)(name => {
    if (name === '@supabase/supabase-js') return { createClient: (url, key, options) => {
      assert.equal(url, 'http://localhost')
      assert.equal(key, 'test-key')
      assert.equal(options.auth.persistSession, false)
      return client
    } }
    if (name === '@/lib/server-auth') return { getSessionUser: () => user }
    if (name === '@/lib/team-auth') return { activeTeamSession: async () => ({ session: live ? user : null, error: 'Team access unavailable' }) }
    return appModule(name) || require(name)
  }, module, module.exports, { env: configured ? { NEXT_PUBLIC_SUPABASE_URL: ' http://localhost ', SUPABASE_SERVICE_ROLE_KEY: ' test-key ' } : {} })
  return { ...module.exports, calls }
}

test('tailoring receipts require offline authentication and a valid store before reading', async () => {
  for (const [user, store, status] of [
    [null, 'fc', 401], [{ role: 'staff', name: 'Online' }, 'br', 403],
    [{ role: 'fc', name: 'Cashier' }, null, 400], [{ role: 'owner', name: 'Owner' }, 'online', 400],
    [{ role: 'fc', name: 'Cashier', teamRole: 'staff', storeId: 'br' }, 'fc', 403],
    [{ role: 'fc', name: 'Manager', teamRole: 'manager', storeId: 'fc' }, 'br', 403],
  ]) {
    const api = route({ user })
    assert.equal((await api.GET(request(store))).status, status)
    assert.deepEqual(api.calls, [])
  }
})

test('both-store staff, own-store team members and owners can read reference receipts', async () => {
  for (const user of [
    { role: 'fc', name: 'Staff', teamRole: 'staff', storeId: 'both' },
    { role: 'fc', name: 'Manager', teamRole: 'manager', storeId: 'br' },
    { role: 'owner', name: 'Owner' }, { role: 'fc', name: 'Legacy' },
  ]) {
    const api = route({ user })
    const response = await api.GET(request('br'))
    assert.equal(response.status, 200)
    assert.deepEqual(await response.json(), { receipts: [] })
    assert.ok(api.calls.some(call => call[0] === 'eq' && call[1] === 'store_id' && call[2] === 'br'))
  }
  const inactive = route({ live: false })
  assert.equal((await inactive.GET(request('fc'))).status, 403)
  assert.deepEqual(inactive.calls, [])
})

test('receipt API pages through all immutable rows and returns only the reference contract', async () => {
  const row = {
    id: 'receipt-1', ledger_id: 'ledger-1', store_id: 'fc', product_id: 'Setup-kurta',
    product_name: 'Tailored kurta', sizes: { S: 2, M: 1 }, quantity: 3,
    data: { imageUrl: 'image', tailor: 'Tailor' }, created_at: '2026-10-31T08:00:00Z',
  }
  const first = Array.from({ length: 1000 }, (_, index) => ({ ...row, id: `receipt-${index}` }))
  const older = { ...row, id: 'older', product_id: null, sizes: null, data: null }
  const api = route({ pages: [first, [older]] })
  const response = await api.GET(request('fc'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  const { receipts } = await response.json()
  assert.equal(receipts.length, 1001)
  assert.deepEqual(receipts[0], {
    id: 'receipt-0', ledgerId: 'ledger-1', storeId: 'fc', productId: 'Setup-kurta',
    productName: 'Tailored kurta', sizes: { S: 2, M: 1 }, quantity: 3,
    data: row.data, createdAt: row.created_at,
  })
  assert.equal(receipts[1000].productId, null)
  assert.deepEqual(receipts[1000].sizes, {})
  assert.deepEqual(api.calls.filter(call => call[0] === 'range'), [['range', 0, 999], ['range', 1000, 1999]])
  assert.deepEqual(api.calls.filter(call => call[0] === 'order').slice(0, 2), [
    ['order', 'created_at', { ascending: false }], ['order', 'id', { ascending: false }],
  ])
  assert.ok(api.calls.filter(call => call[0] === 'from').every(call => call[1] === 'tailor_store_stock_receipts'))
  assert.deepEqual(Object.keys(api).sort(), ['GET', 'calls', 'dynamic', 'runtime'])
})

test('missing configuration, query errors and failed later pages do not return partial receipts', async () => {
  for (const options of [
    { configured: false }, { error: { message: 'database details' } }, { throws: true },
    { pages: [Array.from({ length: 1000 }, () => ({ id: 'row' }))], error: [null, { code: 'PGRST205' }] },
  ]) {
    const response = await route(options).GET(request('fc'))
    assert.equal(response.status, 503)
    const body = await response.json()
    assert.equal(body.receipts, undefined)
    assert.doesNotMatch(body.error, /database details|connection failed/)
  }
})
