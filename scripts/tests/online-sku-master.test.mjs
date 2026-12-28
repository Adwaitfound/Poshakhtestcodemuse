import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const { NextRequest } = require('next/server')
function load(path, overrides = {}) {
  const module = { exports: {} }
  const source = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  new Function('require', 'module', 'exports', source)(name => {
    if (name in overrides) return overrides[name]
    if (name.startsWith('@/')) return load(`src/${name.slice(2)}.ts`, overrides)
    if (name.startsWith('.')) {
      const file = resolve(dirname(path), `${name}.ts`)
      return load(existsSync(file) ? file : `${file}x`, overrides)
    }
    return require(name)
  }, module, module.exports)
  return module.exports
}
const sku = load('src/lib/online-sku.ts')
const variant = {
  id: 'gid://shopify/ProductVariant/101', sku: 'OG-BLCK-S', title: 'S',
  selectedOptions: [{ name: 'Size', value: 'S' }],
  product: { id: 'gid://shopify/Product/10', title: 'Original Black', status: 'ACTIVE' },
}
const mapping = { productId: 'local', shopifyVariantId: variant.id, size: 'S', fbaSkus: ['AMZ-OG-S'] }
const canonical = {
  sku: variant.sku, product_id: 'local', size: 'S', shopify_variant_id: variant.id,
  shopify_product_id: variant.product.id, product_title: variant.product.title, variant_title: 'S',
}
const request = body => new NextRequest('http://localhost/api/online-sku-master', {
  method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
})

test('Shopify size SKUs and FBA aliases are preserved without inventing codes or colour variants', () => {
  assert.equal(sku.shopifyVariantSize(variant), 'S')
  assert.equal(sku.shopifyVariantSize({ ...variant, sku: 'OG-BLCK-XXL', selectedOptions: [] }), 'XXL')
  assert.equal(sku.shopifyVariantSize({ ...variant, sku: 'ARBITRARY', selectedOptions: [{ name: 'Size', value: '2XL' }] }), 'XXL')
  assert.equal(sku.shopifyVariantSize({ ...variant, sku: 'ARBITRARY', selectedOptions: [] }), '')
  assert.deepEqual(sku.parseOnlineSkuMappings([mapping]), [mapping])
  assert.throws(() => sku.parseOnlineSkuMappings([]), /1 and 500/)
  assert.throws(() => sku.parseOnlineSkuMappings(Array(501).fill(mapping)), /1 and 500/)
  assert.throws(() => sku.parseOnlineSkuMappings([{ ...mapping, size: 'invalid' }]), /supported size/)
  assert.throws(() => sku.parseOnlineSkuMappings([{ ...mapping, fbaSkus: ['bad\nsku'] }]), /valid FBA/)
  assert.equal(sku.onlineVariantSku({ onlineSkus: [canonical] }, 'S'), 'OG-BLCK-S')
  assert.equal(sku.onlineVariantSku({}, 'S'), null)
  assert.deepEqual(sku.fbaStandardVariants({ sku: 'amz-og-s' }, [canonical], [{ channel: 'fba', channel_sku: 'AMZ-OG-S', canonical_sku: 'OG-BLCK-S' }]), [canonical])
})

test('duplicate catalogue records are flagged, never merged', () => {
  const products = [
    { id: 'one', name: 'Same product', sku: 'OLD' },
    { id: 'two', name: 'same product', sku: 'old' },
  ]
  const original = JSON.stringify(products)
  const warnings = sku.duplicateOnlineProducts(products)
  assert.equal(warnings.length, 2)
  assert.match(warnings[0], /Records will not be merged/)
  assert.equal(JSON.stringify(products), original)
})

function routeFixture(context) {
  for (const [key, value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test' })) {
    const old = process.env[key]; process.env[key] = value
    context.after(() => old === undefined ? delete process.env[key] : process.env[key] = old)
  }
  const state = { role: 'admin', variant, duplicate: false, searchId: variant.id, calls: [], rpcError: null, queries: [] }
  const overrides = {
    '@/lib/server-auth': { getSessionUser: () => state.role ? { role: state.role, name: 'Trusted admin' } : null },
    '@supabase/supabase-js': { createClient: () => ({
      rpc: async (name, args) => {
        state.calls.push({ name, args })
        return { data: { applied: args.p_apply, revision: 'a'.repeat(32), conflicts: [], count: args.p_mappings.length }, error: state.rpcError }
      },
    }) },
    '@/lib/shopify': { shopifyGraphQL: async (query, variables) => {
      state.queries.push({ query, variables })
      if (query.includes('VerifyOnlineSkus')) return { nodes: [state.variant] }
      return { productVariants: {
        nodes: state.duplicate ? [state.variant, { ...state.variant, id: 'gid://shopify/ProductVariant/999' }] : [{ ...state.variant, id: state.searchId }],
        pageInfo: { hasNextPage: false, endCursor: null },
      } }
    } },
  }
  return { state, route: load('src/app/api/online-sku-master/route.ts', overrides), shopifyRoute: load('src/app/api/online-sku-master/shopify/route.ts', overrides) }
}

test('only admin/owner may load or change the SKU Master; offline sessions and staff cannot', async context => {
  const { state, route, shopifyRoute } = routeFixture(context)
  for (const role of [null, 'fc', 'staff', 'franchise']) {
    state.role = role
    const expected = role ? 403 : 401
    assert.equal((await route.GET(new NextRequest('http://localhost/api/online-sku-master'))).status, expected)
    assert.equal((await route.POST(request({ action: 'preview', mappings: [mapping] }))).status, expected)
    assert.equal((await shopifyRoute.GET(new NextRequest('http://localhost/api/online-sku-master/shopify'))).status, expected)
  }
  assert.equal(state.calls.length, 0)
  assert.equal(state.queries.length, 0)
})

test('preview and apply reverify Shopify SKUs; browser SKU/title/actor are never trusted', async context => {
  const { state, route } = routeFixture(context)
  const body = { action: 'preview', mappings: [{ ...mapping, sku: 'FORGED', productTitle: 'Forged', actor: 'Forged' }] }
  const preview = await route.POST(request(body))
  assert.equal(preview.status, 200)
  const result = await preview.json()
  assert.equal(result.rows[0].sku, variant.sku)
  assert.equal(result.rows[0].productTitle, variant.product.title)
  assert.equal(state.calls[0].args.p_apply, false)
  assert.equal(state.calls[0].args.p_actor, 'Trusted admin')
  assert.equal((await route.POST(request({ ...body, action: 'apply' }))).status, 400)
  assert.equal(state.calls.length, 1)
  state.role = 'owner'
  assert.equal((await route.POST(request({ ...body, action: 'apply', revision: result.revision }))).status, 200)
  assert.equal(state.calls[1].args.p_apply, true)
  assert.equal(state.queries.filter(row => row.query.includes('VerifyOnlineSkus')).length, 2)
  assert.equal(state.queries.some(row => /\bmutation\b/.test(row.query)), false)
})

test('missing, duplicate or wrong-size Shopify variants and stale previews explicitly block apply', async context => {
  const { state, route } = routeFixture(context)
  state.duplicate = true
  assert.equal((await route.POST(request({ action: 'preview', mappings: [mapping] }))).status, 502)
  state.duplicate = false
  state.searchId = 'gid://shopify/ProductVariant/999'
  assert.equal((await route.POST(request({ action: 'preview', mappings: [mapping] }))).status, 502)
  state.searchId = variant.id
  assert.equal((await route.POST(request({ action: 'preview', mappings: [{ ...mapping, size: 'L' }] }))).status, 502)
  state.variant = { ...variant, sku: '' }
  assert.equal((await route.POST(request({ action: 'preview', mappings: [mapping] }))).status, 502)
  assert.equal(state.calls.length, 0)
  state.variant = variant
  state.rpcError = { code: 'P0001', message: 'Mappings changed since preview. Preview again before applying.' }
  assert.equal((await route.POST(request({ action: 'apply', mappings: [mapping], revision: 'a'.repeat(32) }))).status, 409)
})

test('Shopify catalogue paging is read-only and forwards the cursor without loading order data', async context => {
  const { state, shopifyRoute } = routeFixture(context)
  const response = await shopifyRoute.GET(new NextRequest('http://localhost/api/online-sku-master/shopify?after=cursor-two'))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.equal(state.queries[0].variables.after, 'cursor-two')
  assert.match(state.queries[0].query, /first: 100/)
  assert.doesNotMatch(state.queries[0].query, /mutation|orders/)
  assert.equal(state.calls.length, 0)
})

test('canonical mappings outrank aliases and name guesses, with mapped size retained', async () => {
  let aliases = 0
  const matching = load('src/lib/match-inventory.ts', {
    './online-sku-store': { resolveOnlineSku: async () => canonical, onlineProductIsMapped: async () => true },
    './stockHistory': { logStockChange: async () => {} },
  })
  const admin = { from: table => {
    if (table === 'outfit_aliases') aliases++
    assert.equal(table, 'fabrics')
    return { select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { id: 'local', name: 'Old name', type: 'outfit' }, error: null }) }) }) }
  } }
  const result = await matching.findOutfitByTitle(admin, 'Wrong title', 'OG-BLCK-S', 'Shopify')
  assert.equal(result.id, 'local'); assert.equal(result.canonicalSize, 'S'); assert.equal(result.sku, 'OG-BLCK-S')
  assert.equal(aliases, 0)
})

test('online dispatch uses canonical size, refuses stale product links and does not backfill orders', async () => {
  let calls = []
  const { syncTailorOrderStock } = load('src/lib/tailor-order-stock.ts', {
    './online-sku-store': { resolveOnlineSku: async () => canonical, onlineProductIsMapped: async () => true },
    './match-inventory': { findOutfitByTitle: async () => { throw new Error('Must not guess') }, sizeFromSku: () => 'L', sizeFromTitle: () => 'M' },
  })
  const admin = {
    from: table => { assert.equal(table, 'tailor_inventory_settings'); return { select: () => ({ limit: async () => ({ error: null }) }) } },
    rpc: async (name, args) => { calls.push({ name, args }); return { data: {}, error: null } },
  }
  const row = { id: 'order', fulfillmentStatus: 'FULFILLED', sku: 'OG-BLCK-S', size: 'L', quantity: 1, outfitId: 'local' }
  await syncTailorOrderStock(admin, row)
  assert.deepEqual(calls[0].args.p_lines, [{ productId: 'local', size: 'S', quantity: 1 }])
  await assert.rejects(() => syncTailorOrderStock(admin, { ...row, outfitId: 'wrong' }), /conflicts with standard SKU/)
  assert.equal(calls.length, 1)
})

test('SKU Master catalogue reads every local product and FBA suggestion page without writes', async context => {
  for (const [key, value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test' })) {
    const old = process.env[key]; process.env[key] = value
    context.after(() => old === undefined ? delete process.env[key] : process.env[key] = old)
  }
  const products = Array.from({ length: 501 }, (_, i) => ({ id: `local-${i}`, name: `Product ${i}`, sku: null, type: 'outfit', stockBreakdown: {} }))
  const stock = Array.from({ length: 501 }, (_, i) => ({ id: `fba-${i}`, data: { sku: `FBA-${i}` } }))
  const calls = []
  const route = load('src/app/api/online-sku-master/route.ts', {
    '@/lib/server-auth': { getSessionUser: () => ({ role: 'admin', name: 'Admin' }) },
    '@/lib/shopify': { shopifyGraphQL: async () => { throw new Error('GET must not call Shopify') } },
    '@/lib/online-sku-store': { readOnlineSkus: async () => ({ variants: [canonical], channels: [] }) },
    '@supabase/supabase-js': { createClient: () => ({ from: table => {
      const query = {
        select: () => query, or: () => query, order: () => query,
        range: async (start, end) => { calls.push([table, start, end]); return { data: (table === 'fabrics' ? products : stock).slice(start, end + 1), error: null } },
      }
      return query
    } }) },
  })
  const response = await route.GET(new NextRequest('http://localhost/api/online-sku-master'))
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(data.products.length, 501)
  assert.equal(data.fbaSkus.length, 501)
  assert.equal(data.variants[0].sku, canonical.sku)
  assert.deepEqual(calls, [['fabrics', 0, 499], ['fabrics', 500, 999], ['fba_inventory', 0, 499], ['fba_inventory', 500, 999]])
})

test('legacy alias backfills cannot override standardised products or claim canonical SKUs', async context => {
  for (const [key, value] of Object.entries({ NEXT_PUBLIC_SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test' })) {
    const old = process.env[key]; process.env[key] = value
    context.after(() => old === undefined ? delete process.env[key] : process.env[key] = old)
  }
  let mapped = true
  const route = load('src/app/api/inventory/alias/route.ts', {
    '@/lib/match-inventory': {},
    '@/lib/online-sku-store': { onlineProductIsMapped: async () => mapped, resolveOnlineSku: async () => canonical },
    '@supabase/supabase-js': { createClient: () => ({ from: table => {
      assert.equal(table, 'fabrics')
      const query = { select: () => query, eq: () => query, limit: () => query, maybeSingle: async () => ({ data: { id: 'local', type: 'outfit' }, error: null }) }
      return query
    } }) },
  })
  const body = { platform: 'Shopify', outfitId: 'local', sku: 'OG-BLCK-S', backfill: true, deductStock: true }
  assert.equal((await route.POST(request(body))).status, 409)
  mapped = false
  assert.equal((await route.POST(request(body))).status, 409)
})

test('mapped FBA dispatch uses its exact size and refuses size substitution, ambiguous rows and unknown aliases', async () => {
  let stock = [{ id: 'fba', data: { sku: 'AMZ-OG-S', productId: 'local', stockBreakdown: { S: 0, L: 5 } } }]
  let updates = []
  let resolved = canonical
  const { deductFbaItemSize } = load('src/lib/match-inventory.ts', {
    './online-sku-store': { resolveOnlineSku: async () => resolved, onlineProductIsMapped: async () => true },
    './stockHistory': { logStockChange: async () => {} },
  })
  const admin = { from: table => {
    assert.equal(table, 'fba_inventory')
    return {
      select: async () => ({ data: stock, error: null }),
      update: data => ({ eq: async () => { updates.push(data); return { error: null } } }),
    }
  } }
  await assert.rejects(() => deductFbaItemSize(admin, { sku: 'AMZ-OG-S', size: 'L', qty: 1, outfitId: 'local' }), /insufficient stock in size S/)
  assert.equal(updates.length, 0)
  stock[0].data.stockBreakdown.S = 3
  assert.equal(await deductFbaItemSize(admin, { sku: 'AMZ-OG-S', size: 'L', qty: 1, outfitId: 'local' }), 1)
  assert.deepEqual(updates[0].data.stockBreakdown, { S: 2, L: 5 })
  stock.push({ ...stock[0], id: 'duplicate' })
  await assert.rejects(() => deductFbaItemSize(admin, { sku: 'AMZ-OG-S', qty: 1 }), /expected one inventory row/)
  resolved = null
  await assert.rejects(() => deductFbaItemSize(admin, { sku: 'UNKNOWN', outfitId: 'local', qty: 1 }), /not mapped/)
  assert.equal(updates.length, 1)
})

test('database resolution failures are explicit; only a genuinely missing rollout schema retains legacy matching', async () => {
  const store = load('src/lib/online-sku-store.ts')
  let error = { code: 'XX000', message: 'Database unavailable' }
  const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: null, error }) }
  await assert.rejects(() => store.resolveOnlineSku({ from: () => query }, 'OG-BLCK-S'), /Database unavailable/)
  error = { code: 'PGRST205', message: 'Table missing' }
  assert.equal(await store.resolveOnlineSku({ from: () => query }, 'OG-BLCK-S'), null)
})

test('SKU Master replaces Outfits, keeps offline components unmodified, and renders review-only controls first', () => {
  const page = readFileSync('src/app/page.tsx', 'utf8')
  assert.equal(existsSync('src/components/Outfits.tsx'), false)
  assert.match(page, /label: 'SKU Master'/)
  assert.doesNotMatch(page, /<Outfits|id: 'outfits'/)
  const react = require('react')
  const Component = load('src/components/OnlineSkuMaster.tsx').default
  const html = require('react-dom/server').renderToStaticMarkup(react.createElement(Component))
  assert.match(html, /Shopify SKUs are the standard/)
  assert.match(html, /Read SKUs from Shopify/)
  assert.match(html, /Reviewed listings can share one existing stock item/)
  assert.match(html, /No physical inventory merging/)
  assert.doesNotMatch(html, /Apply reviewed mappings/)
  for (const file of ['OfflineStore.tsx', 'fc/FCNewOrder.tsx', 'fc/FCFabrics.tsx']) {
    assert.doesNotMatch(readFileSync(`src/components/${file}`, 'utf8'), /online-sku|onlineSkus/)
  }
})
