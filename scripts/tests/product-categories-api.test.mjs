import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)

function productTypeRoute({ user = { name: 'Owner', role: 'owner' }, types = [], rpcError = null } = {}) {
  const rows = [...types]
  const calls = []
  const client = {
    async rpc(name, args) {
      calls.push({ rpc: name, args })
      return { data: name === 'remove_product_type' ? { removed: args.p_name, replacement: args.p_replacement }
        : { item: { itemType: args.p_category }, affectedIds: [args.p_id] }, error: rpcError }
    },
    from(table) {
      let action = 'select'
      let inserted
      const query = {
        select() { return query },
        order() { return query },
        insert(row) { action = 'insert'; inserted = row; return query },
        async single() {
          calls.push({ table, action, inserted })
          if (action !== 'insert') throw new Error('Unexpected single')
          const created = { id: `id-${rows.length + 1}`, ...inserted }
          rows.push(created)
          return { data: created, error: null }
        },
        then(resolve) {
          calls.push({ table, action })
          return Promise.resolve({ data: rows, error: null }).then(resolve)
        },
      }
      return query
    },
  }
  const source = readFileSync('src/app/api/inventory/product-types/route.ts', 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const routeModule = { exports: {} }
  const env = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
  const previous = env.map(key => process.env[key])
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    new Function('require', 'module', 'exports', compiled)(name => {
      if (name === '@supabase/supabase-js') return { createClient: () => client }
      if (name === '@/lib/server-auth') return { getSessionUser: () => user }
      return appModule(name) || require(name)
    }, routeModule, routeModule.exports)
  } finally {
    env.forEach((key, index) => {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    })
  }
  return { ...routeModule.exports, rows, calls }
}

const request = body => ({ json: async () => body })

test('product type removal is admin-only, validates names and reports in-use or missing-migration errors', async () => {
  const body = { name: 'Shirt', replacement: "Men's Shirt" }
  for (const user of [null, { name: 'Staff', role: 'fc' }, { name: 'Manager', role: 'manager' }]) {
    const route = productTypeRoute({ user })
    assert.equal((await route.DELETE(request(body))).status, user ? 403 : 401)
    assert.equal(route.calls.length, 0)
  }
  const route = productTypeRoute()
  assert.equal((await route.DELETE(request(body))).status, 200)
  assert.deepEqual(route.calls[0], { rpc: 'remove_product_type', args: {
    p_name: 'Shirt', p_replacement: "Men's Shirt", p_actor: 'Owner', p_role: 'owner',
  } })
  for (const invalid of [null, [], {}, { name: '' }, { name: 'Shirt\n' }, { name: 'x'.repeat(61) }, { name: 'Shirt', replacement: 4 }]) {
    assert.equal((await route.DELETE(request(invalid))).status, 400)
  }
  assert.equal((await route.DELETE({ json: async () => { throw new Error('Invalid JSON') } })).status, 400)
  assert.equal(route.calls.length, 1)
  const used = productTypeRoute({ rpcError: { code: 'P0001', message: 'Choose a replacement to merge it.' } })
  const failure = await used.DELETE(request({ name: 'Shirt' }))
  assert.equal(failure.status, 409)
  assert.match((await failure.json()).error, /replacement/)
  const uninstalled = productTypeRoute({ rpcError: { code: 'PGRST202' } })
  assert.equal((await uninstalled.DELETE(request(body))).status, 503)
})

test('shared product type API authenticates reads and limits creation to administrators', async () => {
  const unauthenticated = productTypeRoute({ user: null })
  assert.equal((await unauthenticated.GET(request())).status, 401)
  assert.equal((await unauthenticated.POST(request({ name: 'Trousers' }))).status, 401)
  assert.deepEqual(unauthenticated.calls, [])

  const staff = productTypeRoute({ user: { name: 'Staff', role: 'staff' } })
  assert.equal((await staff.POST(request({ name: 'Trousers' }))).status, 403)
  assert.deepEqual(staff.calls, [])

  const route = productTypeRoute({ types: [{ id: 'shirt', name: 'Shirt' }] })
  const response = await route.GET(request())
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
  assert.deepEqual(await response.json(), { types: [{ id: 'shirt', name: 'Shirt' }] })
  const created = await route.POST(request({ name: '  Trousers  ' }))
  assert.equal(created.status, 201)
  assert.deepEqual((await created.json()).type, { id: 'id-2', name: 'Trousers' })
  const duplicate = await route.POST(request({ name: ' trousers ' }))
  assert.equal(duplicate.status, 200)
  assert.deepEqual((await duplicate.json()).type, { id: 'id-2', name: 'Trousers' })
  assert.equal(route.rows.filter(row => row.name.toLowerCase() === 'trousers').length, 1)
})

test('shared product type API rejects blank, oversized and control-character names', async () => {
  const route = productTypeRoute()
  for (const name of ['', '   ', 'x'.repeat(61), 'Top\nwear', '\u0000']) {
    const response = await route.POST(request({ name }))
    assert.equal(response.status, 400)
    assert.match((await response.json()).error, /1 to 60 characters/)
  }
  assert.equal(route.calls.length, 0)
  assert.equal((await route.POST({ json: async () => { throw new Error('bad json') } })).status, 400)
})

test('only administrators can recategorize stock, using expected type and group version', async () => {
  const body = { productId: '00000000-0000-4000-8000-000000000123', storeId: 'br', name: 'Kurti', expectedType: 'Other', expectedVersion: null }
  for (const user of [null, { name: 'Staff', role: 'fc' }, { name: 'Manager', role: 'manager' }]) {
    const route = productTypeRoute({ user })
    assert.equal((await route.PATCH(request(body))).status, user ? 403 : 401)
    assert.equal(route.calls.length, 0)
  }
  const route = productTypeRoute()
  const result = await route.PATCH(request({ ...body, expectedVersion: 3 }))
  assert.equal(result.status, 200)
  assert.equal((await result.json()).item.itemType, 'Kurti')
  assert.deepEqual(route.calls[0], { rpc: 'set_offline_product_category', args: {
    p_id: body.productId, p_store: 'br', p_category: 'Kurti', p_expected_type: 'Other', p_expected_version: 3,
    p_actor: 'Owner', p_role: 'owner',
  } })
  for (const invalid of [{ productId: 'wrong' }, { storeId: 'online' }, { name: '' }, { expectedType: null }, { expectedVersion: -1 }, { expectedVersion: '1' }]) {
    assert.equal((await route.PATCH(request({ ...body, ...invalid }))).status, 400)
  }
  assert.equal(route.calls.length, 1)
})

test('colour group API validates selected categories against the shared registry', async () => {
  const calls = []
  let user = { name: 'Owner', role: 'owner' }
  const routeSource = readFileSync('src/app/api/fc/stock-groups/route.ts', 'utf8')
  const compiled = ts.transpileModule(routeSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const routeModule = { exports: {} }
  const previous = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    new Function('require', 'module', 'exports', compiled)(name => {
      if (name === '@supabase/supabase-js') return { createClient: () => ({
        from() {
          const query = { select: () => query, order: () => query, then: resolve => Promise.resolve({
            data: [{ name: 'Fabric' }, { name: 'Trousers' }], error: null,
          }).then(resolve) }
          return query
        },
        rpc: async (rpc, args) => { calls.push({ rpc, args }); return { data: { id: args.p_id }, error: null } },
      }) }
      if (name === '@/lib/server-auth') return { getSessionUser: () => user }
      if (name === '@/lib/offline-colour-stock') return { validVariationPhoto: value => typeof value === 'string' }
      return appModule(name) || require(name)
    }, routeModule, routeModule.exports)
  } finally {
    for (const [index, key] of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].entries()) {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    }
  }
  const body = { id: '00000000-0000-4000-8000-000000008201', storeId: 'br', name: 'Formal trousers',
    itemType: ' trousers ', sellingPrice: 1500, version: null,
    members: [{ id: '00000000-0000-4000-8000-000000008202', colourName: 'Black' }] }
  const request = value => ({ json: async () => value })
  const created = await routeModule.exports.POST(request(body))
  assert.equal(created.status, 200)
  assert.equal(calls[0].args.p_item_type, 'Trousers')
  assert.equal((await routeModule.exports.POST(request({ ...body, itemType: 'Unregistered' }))).status, 400)
  user = { name: 'Store', role: 'fc' }
  assert.equal((await routeModule.exports.POST(request(body))).status, 403)
  assert.equal(calls.length, 1)
})

test('FC readymade catalogue selects and returns semantic categories with physical product types intact', async () => {
  const reads = []
  const query = (table, response) => {
    const builder = {
      select(columns) { if (table === 'fabrics') reads.push(columns); return builder },
      neq() { return builder }, in() { return builder }, eq() { return builder },
      gt() { return builder }, is() { return builder }, order() { return builder }, range() { return builder },
      then(resolve) { return Promise.resolve(response).then(resolve) },
    }
    return builder
  }
  const product = { id: 'online-shirt', name: 'Cotton shirt', type: 'outfit', productCategory: 'Shirt',
    stockBreakdown: { M: 2 }, sku: 'SHIRT-1', sellingPrice: 1200 }
  const client = { from(table) {
    if (table === 'fabrics') return query(table, { data: [product], error: null })
    if (table === 'inventory_units') return query(table, { data: [], error: null })
    if (table === 'fc_fabrics') return query(table, { data: [], error: null })
    throw new Error(`Unexpected table ${table}`)
  } }
  const source = readFileSync('src/app/api/fc/readymade/route.ts', 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const routeModule = { exports: {} }
  const previous = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    new Function('require', 'module', 'exports', compiled)(name => {
      if (name === '@supabase/supabase-js') return { createClient: () => client }
      if (name === '@/lib/server-auth') return { getSessionUser: () => ({ name: 'Owner', role: 'owner' }) }
      if (name === '@/lib/catalogue-photo-storage') return { cataloguePhotoLinks: async () => ({}) }
      return appModule(name) || require(name)
    }, routeModule, routeModule.exports)
  } finally {
    for (const [index, key] of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].entries()) {
      if (previous[index] === undefined) delete process.env[key]
      else process.env[key] = previous[index]
    }
  }
  const response = await routeModule.exports.GET({
    nextUrl: new URL('http://localhost/api/fc/readymade?atStore=br'),
  })
  assert.equal(response.status, 200)
  assert.match(reads[0], /productCategory/)
  const result = await response.json()
  assert.equal(result.items[0].productCategory, 'Shirt')
  assert.equal(result.items[0].type, 'outfit')
})
