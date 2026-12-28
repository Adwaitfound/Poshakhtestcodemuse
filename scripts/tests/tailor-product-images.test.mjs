import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const compiled = new Map()
function load(path, mocks = {}) {
  const output = compiled.get(path) || ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText
  compiled.set(path, output)
  const module = { exports: {} }
  new Function('require', 'module', 'exports', output)(name => {
    if (name in mocks) return mocks[name]
    if (name.startsWith('./')) return load(`src/lib/${name.slice(2)}.ts`)
    return require(name)
  }, module, module.exports)
  return module.exports
}

const helpers = load('src/lib/tailor-product-image-data.ts')
const server = load('src/lib/tailor-product-images-server.ts')
const blank = () => ({ images: {}, variantImages: {}, variantIds: {}, warnings: [] })
const gid = id => `gid://shopify/ProductVariant/${id}`
const productGid = id => `gid://shopify/Product/${id}`
const mapping = (sku = 'STYLE-M', id = '1', productId = 'internal-1') => ({
  sku, product_id: productId, shopify_variant_id: gid(id), shopify_product_id: productGid('10'),
})
const node = (sku = 'STYLE-M', id = '1', variant = 'https://cdn.shopify.com/variant.jpg') => ({
  id: gid(id), sku, image: variant ? { url: variant } : null,
  product: { id: productGid('10'), featuredImage: { url: 'https://cdn.shopify.com/featured.jpg' } },
})
function client(rows) {
  const calls = []
  return {
    calls,
    from(table) {
      calls.push(table)
      const query = { then: resolve => Promise.resolve(rows[table] || { data: [], error: null }).then(resolve) }
      for (const method of ['select', 'eq', 'order', 'range', 'limit', 'in']) query[method] = () => query
      return query
    },
  }
}

test('verified variant image wins over featured/inventory and exact SKU and ID resolve', () => {
  const data = blank()
  data.images['internal-1'] = 'https://inventory.example/image.jpg'
  server.applyShopifyProductImages(data, [mapping()], [node()])
  assert.equal(data.images['internal-1'], 'https://cdn.shopify.com/variant.jpg')
  assert.equal(helpers.resolveTailorProductImage(data, { sku: ' style-m ' }), 'https://cdn.shopify.com/variant.jpg')
  assert.equal(helpers.resolveTailorProductImage(data, { shopifyVariantId: gid('1') }), 'https://cdn.shopify.com/variant.jpg')
  assert.equal(helpers.resolveTailorProductImage(data, { sku: 'STYLE', setupImageUrl: 'https://setup.example/style.jpg' }), 'https://setup.example/style.jpg')
  assert.equal(helpers.resolveTailorProductImage(data, { sku: 'STYLE-L' }), null)
})

test('featured image fallback is used only with verified variant SKU and product IDs', () => {
  const data = blank()
  server.applyShopifyProductImages(data, [mapping()], [node('STYLE-M', '1', null)])
  assert.equal(data.variantImages['STYLE-M'], 'https://cdn.shopify.com/featured.jpg')
  for (const wrong of [node('OTHER-M'), { ...node(), product: { id: productGid('99') } }, node('STYLE-M', '9')]) {
    const rejected = blank()
    server.applyShopifyProductImages(rejected, [mapping()], [wrong])
    assert.deepEqual(rejected.images, {})
    assert.match(rejected.warnings[0], /identity could not be verified/)
  }
})

test('duplicate canonical SKU ambiguity is reported rather than guessed', () => {
  const data = blank()
  server.applyShopifyProductImages(data, [mapping(), mapping('style-m', '2', 'internal-2')], [node(), node('STYLE-M', '2')])
  assert.deepEqual(data.variantImages, {})
  assert.deepEqual(data.images, {})
  assert.match(data.warnings[0], /Ambiguous canonical SKU/)
})

test('no Shopify image keeps inventory before Setup, and Shopify relative image URLs are ignored', () => {
  const data = blank()
  data.images['internal-1'] = 'https://inventory.example/image.jpg'
  server.applyShopifyProductImages(data, [mapping()], [{
    ...node('STYLE-M', '1', '/not-a-shopify-image'),
    product: { id: productGid('10'), featuredImage: null },
  }])
  assert.equal(helpers.resolveTailorProductImage(data, { productId: 'internal-1', setupImageUrl: 'https://setup.example/image.jpg' }),
    'https://inventory.example/image.jpg')
  assert.equal(helpers.resolveTailorProductImage(blank(), { productId: 'unknown', setupImageUrl: 'https://setup.example/image.jpg' }),
    'https://setup.example/image.jpg')
})

test('product variant fallback is deterministic and prefers any variant image over featured', () => {
  const data = blank()
  server.applyShopifyProductImages(data, [mapping('STYLE-L', '2'), mapping()], [node('STYLE-L', '2', null), node()])
  assert.equal(data.images['internal-1'], 'https://cdn.shopify.com/variant.jpg')
})

test('safe images reject credentials, insecure URLs, scripts and tokens; base64 is never bulk payload', () => {
  for (const unsafe of ['http://example.com/a.jpg', '//example.com/a.jpg', 'javascript:alert(1)',
    'https://user:secret@example.com/a.jpg', 'https://example.com/a.jpg?access_token=secret', '/\\evil.com/a.jpg']) {
    assert.equal(helpers.safeTailorImageUrl(unsafe), null)
  }
  assert.equal(helpers.inventoryProductImage('id &x', 'data:image/png;base64,YWJj'), '/api/readymade/tailor/inventory/image?productId=id%20%26x')
  assert.equal(helpers.inventoryProductImage('id', 'data:image/svg+xml;base64,YWJj'), null)
  assert.equal(helpers.resolveTailorProductImage(blank(), { productId: 'id', imageUrl: 'data:image/png;base64,YWJj',
    setupImageUrl: 'https://setup.example/a.jpg' }), '/api/readymade/tailor/inventory/image?productId=id')
})

test('Shopify cache dedupes overlapping requests, expires and remains bounded', async () => {
  let clock = 0
  const batches = []
  const lookup = server.createShopifyImageLookup(async ids => {
    batches.push(ids)
    return ids.map(id => node('STYLE-M', id.split('/').at(-1)))
  }, { ttlMs: 10, maxEntries: 2, now: () => clock })
  await Promise.all([lookup([gid('1'), gid('2')]), lookup([gid('2'), gid('3')])])
  assert.deepEqual(batches, [[gid('1'), gid('2')], [gid('3')]])
  await lookup([gid('2')])
  assert.equal(batches.length, 2)
  await lookup([gid('1')])
  assert.equal(batches.length, 3)
  clock = 11
  await lookup([gid('1')])
  assert.equal(batches.length, 4)
})

test('Shopify lookup batches only requested identifiers and retries after a failure', async () => {
  const batches = []
  let fail = true
  const lookup = server.createShopifyImageLookup(async ids => {
    batches.push(ids)
    if (fail) throw new Error('unavailable')
    return ids.map(id => node('STYLE-M', id.split('/').at(-1)))
  })
  await assert.rejects(lookup([gid('1')]), /unavailable/)
  fail = false
  await lookup(Array.from({ length: 205 }, (_, i) => gid(String(i + 1))))
  assert.deepEqual(batches.map(batch => batch.length), [1, 100, 100, 5])
})

test('shared client loader dedupes, caches, explicitly refreshes and preserves errors', async () => {
  let calls = 0
  let fail = false
  const shared = helpers.createSharedImageLoader(async () => {
    calls++
    if (fail) throw new Error('permission denied')
    return blank()
  })
  await Promise.all([shared.load(), shared.load()])
  await shared.load()
  assert.equal(calls, 1)
  await shared.load(true)
  assert.equal(calls, 2)
  fail = true
  await assert.rejects(shared.load(true), /permission denied/)
  fail = false
  await shared.load(true)
  assert.equal(calls, 4)
})

test('missing SKU migration or mapping read permission preserves inventory and reports warning', async () => {
  for (const code of ['42P01', 'PGRST205', '42501']) {
    const db = client({
      fabrics: { data: [{ id: 'id', imageUrl: 'data:image/png;base64,YWJj' }], error: null },
      online_sku_variants: { data: null, error: { code, message: 'secret backend detail' } },
    })
    const data = await server.readTailorProductImages(db, () => assert.fail('Shopify must not be queried'))
    assert.equal(data.images.id, '/api/readymade/tailor/inventory/image?productId=id')
    assert.match(data.warnings[0], code === '42501' ? /permissions/ : /migration/)
    assert.ok(!JSON.stringify(data).includes('secret backend detail'))
  }
})

test('empty SKU master explicitly reports inventory-only images and makes no Shopify request', async () => {
  const db = client({
    fabrics: { data: [{ id: 'internal-1', imageUrl: 'https://inventory.example/a.jpg' }], error: null },
    online_sku_variants: { data: [], error: null },
  })
  const data = await server.readTailorProductImages(db, () => assert.fail('No verified Shopify identifiers to query'))
  assert.equal(data.images['internal-1'], 'https://inventory.example/a.jpg')
  assert.deepEqual(data.variantImages, {})
  assert.match(data.warnings[0], /No online SKU Master mappings/)
  assert.match(data.warnings[0], /catalog-wide Shopify image enrichment was not requested/)
})

function legacyRows(items, task = {}) {
  return {
    fabrics: { data: [{ id: 'internal-1', imageUrl: 'https://inventory.example/a.jpg' }], error: null },
    online_sku_variants: { data: [], error: null },
    tailor_floor_documents_list: { data: [{ document_id: 'approval-1', data: {
      productId: 'internal-1', linkedOrderId: 'order-1', size: 'M', platform: 'Shopify / Website', ...task,
    } }], error: null },
    production_orders: { data: [{ id: 'order-1', items }], error: null },
  }
}

test('legacy active approval enriches a uniquely linked exact order SKU without SKU master or title matching', async () => {
  const db = client(legacyRows([{ sku: 'STYLE-M', variantTitle: 'M', title: 'Completely different title' }]))
  const data = await server.readTailorProductImages(db, () => assert.fail('SKU-only line has no stored variant ID'), async skus => {
    assert.deepEqual(skus, ['STYLE-M'])
    return [node()]
  })
  assert.equal(data.images['internal-1'], 'https://cdn.shopify.com/variant.jpg')
  assert.equal(data.variantImages['STYLE-M'], 'https://cdn.shopify.com/variant.jpg')
  assert.equal(data.variantIds[gid('1')], 'https://cdn.shopify.com/variant.jpg')
})

test('legacy stored variant ID is preferred and stored Shopify product identity is verified', async () => {
  for (const [storedProduct, succeeds] of [['10', true], ['99', false]]) {
    const db = client(legacyRows([{ sku: 'STYLE-M', variant_title: 'M', variant_id: 1, product_id: storedProduct }]))
    const data = await server.readTailorProductImages(db, async ids => {
      assert.deepEqual(ids, [gid('1')])
      return [node()]
    }, () => assert.fail('Stored variant ID must bypass SKU search'))
    assert.equal(data.images['internal-1'], succeeds ? 'https://cdn.shopify.com/variant.jpg' : 'https://inventory.example/a.jpg')
    if (!succeeds) assert.ok(data.warnings.some(warning => /unverified Shopify identity/.test(warning)))
  }
})

test('legacy absent SKU, multiple same-size lines and wrong internal identity never query Shopify', async () => {
  for (const items of [
    [{ title: 'STYLE-M', variantTitle: 'M' }],
    [{ sku: 'STYLE-M', variantTitle: 'M' }, { sku: 'OTHER-M', variantTitle: 'M' }],
    [{ sku: 'STYLE-M', variantTitle: 'M', outfitId: 'different-product' }],
    [{ sku: 'STYLE-L', variantTitle: 'L' }],
  ]) {
    const data = await server.readTailorProductImages(client(legacyRows(items)),
      () => assert.fail('No authoritative stored variant'), () => assert.fail('No authoritative SKU/size link'))
    assert.equal(data.images['internal-1'], 'https://inventory.example/a.jpg')
    assert.ok(data.warnings.some(warning => /no unique exact order SKU\/size/.test(warning)))
  }
})

test('legacy exact Shopify SKU ambiguity is reported and does not overwrite inventory', async () => {
  const data = await server.readTailorProductImages(client(legacyRows([{ sku: 'STYLE-M', variantTitle: 'M' }])),
    () => assert.fail('No stored variant'), async () => [node(), node('STYLE-M', '2')])
  assert.equal(data.images['internal-1'], 'https://inventory.example/a.jpg')
  assert.deepEqual(data.variantImages, {})
  assert.ok(data.warnings.some(warning => /ambiguous or unverified/.test(warning)))
})

test('legacy multi-line orders can disambiguate via exact task SKU and support exact SKU size suffix', () => {
  const order = { items: [{ sku: 'STYLE-M' }, { sku: 'OTHER-M' }, { sku: 'STYLE-L' }] }
  const task = { productId: 'internal-1', size: 'M', sku: 'STYLE-M' }
  assert.equal(server.legacyTaskImageIdentity(task, order).sku, 'STYLE-M')
  assert.equal(server.legacyTaskImageIdentity({ ...task, sku: '' }, order), null)
})

test('Shopify unavailable warns and preserves fallbacks without leaking exchange responses', async () => {
  const db = client({
    fabrics: { data: [{ id: 'internal-1', imageUrl: 'https://inventory.example/a.jpg' }], error: null },
    online_sku_variants: { data: [mapping()], error: null },
  })
  const data = await server.readTailorProductImages(db, async ids => {
    assert.deepEqual(ids, [gid('1')])
    throw new Error('token exchange secret')
  })
  assert.equal(data.images['internal-1'], 'https://inventory.example/a.jpg')
  assert.match(data.warnings[0], /Shopify images are unavailable/)
  assert.ok(!JSON.stringify(data).includes('token exchange secret'))
})

test('invalid duplicate mapping cannot accidentally make a canonical SKU unambiguous', async () => {
  const db = client({
    fabrics: { data: [], error: null },
    online_sku_variants: { data: [mapping(), { ...mapping('style-m', '2', 'internal-2'), shopify_variant_id: 'invalid' }], error: null },
  })
  const data = await server.readTailorProductImages(db, async ids => {
    assert.deepEqual(ids, [gid('1')])
    return [node()]
  })
  assert.deepEqual(data.images, {})
  assert.ok(data.warnings.some(warning => warning.includes('Ambiguous canonical SKU')))
})

test('endpoint authenticates before querying and only allows floor admin/staff reads', async () => {
  for (const [user, status] of [[null, 401], [{ role: 'tailor' }, 403], [{ role: 'fc' }, 403]]) {
    const route = load('src/app/api/readymade/tailor/product-images/route.ts', {
      '../access': { getTailorFloorUser: () => user },
      '@supabase/supabase-js': { createClient: () => assert.fail('No database query before authorization') },
      '@/lib/tailor-product-images-server': { readTailorProductImages: () => assert.fail('No metadata before authorization') },
    })
    assert.equal((await route.GET({})).status, status)
    assert.equal(route.POST, undefined)
  }
  const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://database.example'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
    for (const role of ['admin', 'staff']) {
      const route = load('src/app/api/readymade/tailor/product-images/route.ts', {
        '../access': { getTailorFloorUser: () => ({ role }) },
        '@supabase/supabase-js': { createClient: () => ({}) },
        '@/lib/tailor-product-images-server': { readTailorProductImages: async () => blank() },
      })
      const response = await route.GET({})
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(await response.json(), blank())
    }
  } finally {
    if (saved.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = saved.url
    if (saved.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = saved.key
  }
})

test('future Shopify imports preserve image and variant/product identity while old lines remain unchanged', () => {
  const mapper = load('src/lib/shopify-mappers.ts')
  const line = { id: 'line-1', title: 'Style', quantity: 2, sku: 'STYLE-M', image: { url: 'https://cdn.shopify.com/line.jpg' },
    variant: node(), product: { id: productGid('10') } }
  const order = { id: 'gid://shopify/Order/1', name: '#1', createdAt: '2026-10-31', updatedAt: '2026-10-31', lineItems: { nodes: [line] } }
  assert.deepEqual(mapper.mapOrder(order).items, [line])
  const oldLine = { id: 'line-2', title: 'Old', quantity: 1 }
  assert.deepEqual(mapper.mapOrder({ ...order, lineItems: { nodes: [oldLine] } }).items, [oldLine])
  assert.match(readFileSync('src/lib/shopify-mappers.ts', 'utf8'), /variant \{ id image \{ url \} product \{ id featuredImage \{ url \} \} \}/)
})
