import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function route({ user = { role: 'fc', name: 'Cashier' }, rows = {}, rpc } = {}) {
  const calls = []
  const client = {
    from(table) {
      const query = { then(resolve) { calls.push(table); return Promise.resolve(rows[table] || { data: [], error: null }).then(resolve) } }
      for (const method of ['select', 'eq', 'in', 'gt', 'neq', 'order', 'range', 'maybeSingle']) query[method] = () => query
      return query
    },
    async rpc(name, args) { calls.push({ name, args }); return rpc || { data: { orderNumber: 'BR-R-000001' }, error: null } },
  }
  const compiled = ts.transpileModule(readFileSync('src/app/api/fc/readymade/route.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => {
    if (name === '@supabase/supabase-js') return { createClient: () => client }
    if (name === '@/lib/server-auth') return { getSessionUser: () => user }
    return (appModule(name) || require(name))
  }, module, module.exports)
  return { ...module.exports, calls }
}
const request = (query = '', body) => ({
  nextUrl: new URL(`http://localhost/api/fc/readymade${query}`),
  json: async () => body,
})
test('bill read requires authentication and does not query data on failure', async () => {
  const api = route({ user: null })
  assert.equal((await api.GET(request('?orderId=test'))).status, 401)
  assert.equal((await api.POST(request('', {}))).status, 401)
  assert.deepEqual(api.calls, [])
})
test('legacy bill recovery uses matching labels and never writes original data', async () => {
  const saved = { orderNumber: 'BR-R-000003', orderType: 'readymade', storeId: 'br',
    items: [{ productId: 'item', itemName: null, qty: 1, price: 2200, barcodes: ['LABEL'] }] }
  const api = route({ rows: {
    offline_orders: { data: { id: 'test', data: saved }, error: null },
    inventory_units: { data: [{ barcode: 'LABEL', product_id: 'item', item_name: 'Blue kurta' }], error: null },
  } })
  const response = await api.GET(request('?orderId=test'))
  assert.equal(response.status, 200)
  const { order } = await response.json()
  assert.equal(order.items[0].itemName, 'Blue kurta')
  assert.equal(order.items[0].nameRecovered, true)
  assert.equal(order.items[0].price, 2200)
  assert.equal(saved.items[0].itemName, null)
  assert.deepEqual(api.calls, ['offline_orders', 'inventory_units'])
})
test('failed transaction is reported as failure, while saved bill retains stable ID', async () => {
  const body = { orderId: '00000000-0000-4000-8000-000000000091', storeId: 'br',
    items: [{ qty: 1, barcodes: ['LABEL'] }] }
  const failed = route({ rpc: { data: null, error: { message: 'Barcode unavailable' } } })
  const error = await failed.POST(request('', body))
  assert.equal(error.status, 409)
  assert.equal((await error.json()).error, 'Barcode unavailable')
  const success = route()
  const response = await success.POST(request('', body))
  assert.equal(response.status, 200)
  assert.equal((await response.json()).order.id, body.orderId)
  assert.equal(success.calls[0].args.p_order_id, body.orderId)
})
test('selected-store stock displays zero physical pieces rather than shared global quantities', async () => {
  const api = route({ rows: {
    fabrics: { data: [{ id: 'item', name: 'Kurta', stockBreakdown: { M: 9 } }], error: null },
    inventory_units: { data: [], error: null },
  } })
  const response = await api.GET(request('?atStore=br'))
  const result = await response.json()
  assert.deepEqual(result.items[0].stockBreakdown, {})
  assert.deepEqual(result.items[0].atStore, {})
})

test('discounted sale uses transactional discount RPC and authenticated role', async () => {
  const api = route()
  const selection = { code: 'SAVE' }
  const response = await api.POST(request('', { orderId: '00000000-0000-4000-8000-000000000091', storeId: 'br', items: [], discountSelection: selection, role: 'owner' }))
  assert.equal(response.status, 200)
  assert.equal(api.calls[0].name, 'sell_offline_discounted')
  assert.equal(api.calls[0].args.p_role, 'fc')
  assert.deepEqual(api.calls[0].args.p_selection, selection)
})
