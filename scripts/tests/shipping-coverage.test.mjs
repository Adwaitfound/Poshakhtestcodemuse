import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
const require = createRequire(import.meta.url)
function fixture() {
  const state = { role: null, calls: 0, scopes: [], repeat: false, fail: false }
  const m = { exports: {} }
  const source = readFileSync('src/app/api/shipping-stats/coverage/route.ts', 'utf8')
  const overrides = {
    '@/lib/server-auth': { getSessionUser: () => state.role ? { role: state.role } : null },
    '@/lib/shopify': { shopifyGraphQL: async (query, { after }) => {
      state.calls++
      if (state.fail) throw new Error('Shopify unavailable')
      return { currentAppInstallation: { accessScopes: state.scopes }, orders: {
        nodes: [{ id: `gid://shopify/Order/${after ? 'new' : 'saved'}` }],
        pageInfo: { hasNextPage: !after || state.repeat, endCursor: 'cursor' },
      } }
    } },
    '@supabase/supabase-js': { createClient: () => ({ from() {
      const b = { select() { return this }, eq() { return this }, order() { return this }, range: async offset => ({
        data: offset === 0 ? Array.from({ length: 500 }, (_, i) => ({ shopifyOrderId: i === 0 ? 'saved' : `old-${i}` })) : [{ shopifyOrderId: null }, { shopifyOrderId: 'saved' }],
        error: null,
      }) }; return b
    } }) },
  }
  new Function('require', 'module', 'exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(
    name => name in overrides ? overrides[name] : require(name), m, m.exports)
  return { state, route: m.exports, source }
}
test('shipping coverage authenticates, pages both sources and distinguishes historical access from missing imports', async t => {
  const env = { ...process.env }
  t.after(() => { process.env = env })
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic'
  const { state, route, source } = fixture()
  const request = new (require('next/server').NextRequest)('https://test.invalid/api/shipping-stats/coverage')
  assert.equal((await route.GET(request)).status, 401)
  state.role = 'staff'
  assert.equal((await route.GET(request)).status, 403)
  assert.equal(state.calls, 0)
  state.role = 'admin'
  const response = await route.GET(request), d = await response.json()
  assert.equal(response.status, 200)
  assert.equal(d.savedRows, 502)
  assert.equal(d.savedUniqueIds, 500)
  assert.equal(d.missingIdentityRows, 1)
  assert.equal(d.duplicateIdentityRows, 1)
  assert.equal(d.accessibleShopifyOrders, 2)
  assert.equal(d.accessibleMissingLocally, 1)
  assert.equal(d.savedNotCurrentlyAccessible, 499)
  assert.equal(d.allHistoryAccess, false)
  state.scopes = [{ handle: 'read_all_orders' }]
  assert.equal((await (await route.GET(request)).json()).allHistoryAccess, true)
  assert.match(response.headers.get('cache-control'), /no-store/)
  assert.doesNotMatch(source, /\.insert\(|\.upsert\(|\.update\(|\.rpc\(|\.delete\(/)
  state.repeat = true
  assert.equal((await route.GET(request)).status, 503)
  state.repeat = false; state.fail = true
  assert.equal((await route.GET(request)).status, 503)
})
