import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX,
  } }).outputText
  new Function('require', 'module', 'exports', code)(name => {
    if (name in overrides) return overrides[name]
    if (name.startsWith('@/')) return load(`src/${name.slice(2)}.ts`, overrides)
    if (name.startsWith('.')) { const file = resolve(dirname(path), `${name}.ts`); return load(existsSync(file) ? file : `${file}x`, overrides) }
    return require(name)
  }, module, module.exports)
  return module.exports
}
const helper = load('src/lib/listing-combinations.ts')
const variant = (n, title, sku = 'TOP-HALT-S-VNSPTI') => ({
  id: `gid://shopify/ProductVariant/${n}`, sku, title: 'S/36 / Green',
  selectedOptions: [{ name: 'Size', value: 'S/36' }],
  product: { id: `gid://shopify/Product/${n}`, title, status: 'ACTIVE' },
})
const variants = [
  variant(1, 'Sacred-Grove Vanaspati Halter Top'),
  variant(2, 'Sage Green Cotton Halter Neck Top - Sacred Grove Indo Western Tunic', 'TOP-HALT-S-VNSPTIV3'),
  variant(3, 'Vanaspati Wrap Dress', 'KURT-WRAP-S-VNSPTI'),
]
test('listing suggestions recognize confirmed-example SKU families but do not merge stock or unrelated styles', () => {
  const before = JSON.stringify(variants)
  const groups = helper.listingSuggestions(variants, [])
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].ids, variants.slice(0, 2).map(row => row.product.id))
  assert.deepEqual(helper.listingSuggestions(variants, [groups[0].ids]), [])
  assert.equal(JSON.stringify(variants), before)
  assert.equal(helper.listingSize(variants[0]), 'S')
  assert.equal(helper.listingSize({ ...variants[0], selectedOptions: [{ name: 'Size', value: 'XXS/32' }] }), 'XXS')
  assert.equal(helper.listingSize({ ...variants[0], selectedOptions: [], title: 'invalid' }), '')
})

test('reviewed SKU aliases resolve many listings to one size, reject ambiguity, and report lookup failures', async () => {
  const store = load('src/lib/listing-combinations-store.ts')
  let rows = [{ variant_id: 'one', listing_id: 'listing1', sku: 'SHARED', size: 'S', product_id: 'stock' },
    { variant_id: 'two', listing_id: 'listing2', sku: 'SHARED', size: 'S', product_id: 'stock' }]
  let error = null
  const admin = { from: () => { const query = { select: () => query, eq: () => query, limit: async () => ({ data: rows, error }) }; return query } }
  assert.equal((await store.resolveListingSku(admin, 'shared')).product_id, 'stock')
  assert.equal(await store.resolveListingTitle(admin, 'Title'), 'stock')
  rows = [...rows, { ...rows[0], product_id: 'different' }]
  await assert.rejects(store.resolveListingSku(admin, 'SHARED'), /different inventory/)
  await assert.rejects(store.resolveListingTitle(admin, 'Title'), /different inventory/)
  error = { code: 'XX000', message: 'connection failed' }
  await assert.rejects(store.resolveListingSku(admin, 'SHARED'), /connection failed/)
})

test('Shopify title alias is used before fuzzy matching and loads the canonical stock item', async () => {
  const canonical = { id: 'stock', name: 'Main inventory name', type: 'outfit', stockBreakdown: { S: 4 } }
  const matcher = load('src/lib/match-inventory.ts', {
    './online-sku-store': { resolveOnlineSku: async () => null, onlineProductIsMapped: async () => false },
    './listing-combinations-store': { resolveListingTitle: async () => 'stock' }, './stockHistory': {},
  })
  const admin = { from: table => {
    assert.equal(table, 'fabrics')
    const query = { select: () => query, eq: (field, value) => { assert.equal(field, 'id'); assert.equal(value, 'stock'); return query }, maybeSingle: async () => ({ data: canonical, error: null }) }
    return query
  } }
  assert.deepEqual(await matcher.findOutfitByTitle(admin, 'Different Shopify name', '', 'Shopify'), canonical)
})

function routeFixture(context) {
  for (const [key, value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-only' })) {
    const before = process.env[key]; process.env[key] = value
    context.after(() => before === undefined ? delete process.env[key] : process.env[key] = before)
  }
  const state = { role: 'admin', calls: [], nodes: variants.slice(0, 2).map(row => ({
    id: row.product.id, title: row.product.title, variants: { nodes: [row], pageInfo: { hasNextPage: false } },
  })) }
  const route = load('src/app/api/online-sku-master/combinations/route.ts', {
    '@/lib/server-auth': { getSessionUser: () => state.role ? { role: state.role, name: 'Trusted admin' } : null },
    '@/lib/shopify': { shopifyGraphQL: async () => ({ nodes: state.nodes }) },
    '@supabase/supabase-js': { createClient: () => ({ rpc: async (name, args) => { state.calls.push({ name, args }); return { data: { revision: 'a'.repeat(32) }, error: null } } }) },
  })
  const request = body => new (require('next/server').NextRequest)('https://test.invalid/api/online-sku-master/combinations', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  })
  const body = { action: 'preview', decision: 'combine', listingIds: variants.slice(0, 2).map(row => row.product.id), productId: 'stock' }
  return { state, route, request, body }
}
test('listing preview verifies Shopify names and sizes server-side and trusts only session actor', async context => {
  const { state, route, request, body } = routeFixture(context)
  assert.equal((await route.POST(request({ ...body, actor: 'forged', stock: { S: 999 } }))).status, 200)
  assert.equal(state.calls.length, 1)
  const args = state.calls[0].args
  assert.equal(args.p_actor, 'Trusted admin')
  assert.equal(args.p_apply, false)
  assert.equal(args.p_request.listings[0].title, variants[0].product.title)
  assert.equal(args.p_request.listings[0].variants[0].size, 'S')
  assert.equal('stock' in args.p_request, false)
  assert.equal((await route.POST(request({ ...body, action: 'apply' }))).status, 400)
  state.role = 'staff'
  assert.equal((await route.POST(request(body))).status, 403)
  state.role = null
  assert.equal((await route.POST(request(body))).status, 401)
  assert.equal(state.calls.length, 1)
})

test('missing Shopify listings and unsupported variant sizes never reach the mutation RPC', async context => {
  const { state, route, request, body } = routeFixture(context)
  state.nodes[0].variants.nodes[0] = { ...variants[0], title: 'Unknown', selectedOptions: [] }
  assert.equal((await route.POST(request(body))).status, 502)
  assert.equal(state.calls.length, 0)
  state.nodes = [null, state.nodes[1]]
  assert.equal((await route.POST(request(body))).status, 502)
  assert.equal(state.calls.length, 0)
})

test('combination review UI offers suggestions, manual selection, separate decision and unchanged quantity confirmation', () => {
  const React = require('react')
  const source = readFileSync('src/components/ListingCombinations.tsx', 'utf8')
  const Component = load('src/components/ListingCombinations.tsx', { react: {
    ...React, useEffect() {}, useMemo: fn => fn(), useState: initial => [initial, () => {}],
  } }).default
  const html = require('react-dom/server').renderToStaticMarkup(React.createElement(Component, {
    variants, products: [{ id: 'stock', name: 'Main stock', type: 'outfit', stockBreakdown: { S: 4 } }], onChanged: async () => {},
  }))
  for (const text of ['Possible combinations', 'manual selection', 'Main stock', 'Preview combine', 'Keep separate', 'This does not merge physical inventory records']) assert.ok(html.includes(text), text)
  assert.match(source, /Combination preview/)
  assert.match(source, /Confirm.*combination — stock unchanged/)
})
