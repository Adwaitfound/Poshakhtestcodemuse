import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function route(path, rows, links = {}) {
  const client = {
    from(table) {
      let filtered = [...(rows[table] || [])]
      let projection
      const field = (row, key) => key.startsWith('data->>') ? row.data?.[key.slice(7)] : row[key]
      const project = row => !row || !projection ? row : Object.fromEntries(projection.map(column => {
        const [alias, path] = column.split(':')
        return [alias, field(row, path || alias)]
      }))
      const query = {
        select(fields) { projection = fields.includes(':') ? fields.split(',') : null; return query },
        eq(key, value) { filtered = filtered.filter(row => field(row, key) === value); return query },
        neq(key, value) { filtered = filtered.filter(row => field(row, key) !== value); return query },
        in(key, values) { filtered = filtered.filter(row => values.includes(field(row, key))); return query },
        gt(key, value) { filtered = filtered.filter(row => Number(field(row, key)) > value); return query },
        is(key, value) { filtered = filtered.filter(row => (field(row, key) ?? null) === value); return query },
        order() { return query }, limit(n) { filtered = filtered.slice(0, n); return query },
        range(start, end) { filtered = filtered.slice(start, end + 1); return query },
        async maybeSingle() { return { data: project(filtered[0]) || null, error: null } },
        then(resolve) { return Promise.resolve({ data: filtered.map(project), error: null }).then(resolve) },
      }
      return query
    },
  }
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const output = { exports: {} }
  const previous = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    new Function('require', 'module', 'exports', compiled)(name => {
      if (name === '@supabase/supabase-js') return { createClient: () => client }
      if (name === '@/lib/server-auth') return { getSessionUser: () => ({ name: 'Owner', role: 'owner' }) }
      if (name === '@/lib/catalogue-photo-storage') return { cataloguePhotoLinks: async (_, scope) => links[scope] || {} }
      return appModule(name) || require(name)
    }, output, output.exports)
  } finally {
    for (const [i, key] of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].entries()) {
      if (previous[i] === undefined) delete process.env[key]
      else process.env[key] = previous[i]
    }
  }
  return output.exports
}
const product = { id: 'canonical', name: 'Source kurta', type: 'outfit', productCategory: 'Kurta Set',
  sku: 'SOURCE-SKU', sellingPrice: 500, stockBreakdown: { M: 2 }, imageUrl: 'data:image/jpeg;base64,YQ==' }
const branch = { id: 'branch-id', store_id: 'br', data: { sourceFabricId: 'canonical',
  name: product.name, itemType: 'outfit', productCategory: 'Kurta Set', sellingPrice: 500, quantity: 1, stockBreakdown: { M: 1 } } }
const unit = { id: 'unit-id', barcode: 'CANONICAL-BARCODE', product_id: 'canonical', size: 'M',
  location_type: 'br', location_id: null, unit_type: 'outfit', status: 'available', current_quantity: 1,
  created_at: '2026-10-01T00:00:00Z', metadata: {}, archived_at: null }
const catalog = (rows, links) => route('src/app/api/fc/readymade/route.ts', rows, links)
const request = path => ({ nextUrl: new URL(`http://localhost${path}`) })

test('atStore catalogue keeps Online quantity, exposes one physical alias and signed source image fallback', async () => {
  const api = catalog({ fabrics: [product], inventory_units: [unit], fc_fabrics: [branch] },
    { online: { canonical: 'private-signed-source' } })
  const response = await api.GET(request('/api/fc/readymade?atStore=br'))
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(data.items.length, 1)
  assert.deepEqual(data.items[0].stockBreakdown, { M: 2 })
  assert.deepEqual(data.items[0].atStore, { M: 1 })
  assert.equal(data.items[0].branchStockId, 'fc_fab:branch-id')
  assert.equal(data.branchImages['branch-id'], 'private-signed-source')
})

test('transferred fabric thumbnails reuse signed Online photos while preserving branch photo overrides', async () => {
  const fabric = { id: 'fabric', name: 'Cotton', type: 'fabric', currentLength: 5, imageUrl: 'original' }
  const linked = { id: 'received-fabric', store_id: 'br', data: { name: 'Cotton', itemType: 'Fabric', sourceFabricId: 'fabric' } }
  const api = catalog({ fabrics: [fabric], fc_fabrics: [linked] }, { online: { fabric: 'signed-original' } })
  const data = await (await api.GET(request('/api/fc/readymade?atStore=br&fabrics=1'))).json()
  assert.equal(data.branchImages['received-fabric'], 'signed-original')
  const custom = catalog({ fabrics: [fabric], fc_fabrics: [{ ...linked, data: { ...linked.data, imageUrl: 'custom-branch-photo' } }] },
    { online: { fabric: 'signed-original' } })
  const customData = await (await custom.GET(request('/api/fc/readymade?atStore=br&fabrics=1'))).json()
  assert.equal(customData.branchImages['received-fabric'], undefined)
})

test('atStore includes received physical products even after Online quantity reaches zero', async () => {
  const api = catalog({ fabrics: [{ ...product, stockBreakdown: { M: 0 } }], inventory_units: [unit], fc_fabrics: [branch] })
  const response = await api.GET(request('/api/fc/readymade?atStore=br'))
  const data = await response.json()
  assert.equal(data.items.length, 1)
  assert.deepEqual(data.items[0].stockBreakdown, { M: 0 })
  assert.deepEqual(data.items[0].atStore, { M: 1 })
})

test('physical catalogue excludes pending receipt, sold and archived identities and other branches', async () => {
  const api = catalog({ fabrics: [product], fc_fabrics: [branch], inventory_units: [
    unit, { ...unit, id: 'transit', status: 'in_transit' }, { ...unit, id: 'sold', status: 'sold' },
    { ...unit, id: 'archived', archived_at: '2026-10-01' }, { ...unit, id: 'fc', location_type: 'fc' },
  ] })
  const data = await (await api.GET(request('/api/fc/readymade?atStore=br'))).json()
  assert.deepEqual(data.items[0].atStore, { M: 1 })
})

test('physical catalogue rejects duplicate source aliases instead of returning duplicated quantities', async () => {
  const api = catalog({ fabrics: [product], inventory_units: [unit], fc_fabrics: [branch, { ...branch, id: 'duplicate' }] })
  const response = await api.GET(request('/api/fc/readymade?atStore=br'))
  assert.equal(response.status, 409)
  assert.match((await response.json()).error, /Ambiguous/)
})

test('canonical physical barcode lookup returns branch stock ID, unchanged canonical identity, source photo and branch price', async () => {
  const api = route('src/app/api/barcode/lookup/route.ts', {
    fabrics: [product], inventory_units: [unit], fc_fabrics: [branch],
  })
  const response = await api.GET(request('/api/barcode/lookup?barcode=CANONICAL-BARCODE&storeId=br'))
  assert.equal(response.status, 200)
  const data = await response.json()
  assert.equal(data.unit.product_id, 'canonical')
  assert.equal(data.stockSource, 'br')
  assert.equal(data.stockId, 'fc_fab:branch-id')
  assert.equal(data.unit.stockId, 'fc_fab:branch-id')
  assert.equal(data.unit.sellingPrice, 500)
  assert.equal(data.unit.metadata.sharedReadymade, false)
  assert.match(data.unit.imageUrl, /image=branch-id&storeId=br/)
})

test('canonical physical barcode lookup refuses genuine duplicate branch aliases', async () => {
  const api = route('src/app/api/barcode/lookup/route.ts', {
    fabrics: [product], inventory_units: [unit], fc_fabrics: [branch, { ...branch, id: 'duplicate' }],
  })
  const response = await api.GET(request('/api/barcode/lookup?barcode=CANONICAL-BARCODE&storeId=br'))
  assert.equal(response.status, 409)
})

  test('stocked native SKU lookup selects the requested store rather than treating FC and BR as ambiguous', async () => {
    const fc = { id: '11111111-1111-4111-8111-111111111111', store_id: 'fc', data: { name: 'Kurta', itemType: 'Kurta', sku: 'SHARED-SKU', quantity: 2, sellingPrice: 1000 } }
    const br = { id: '22222222-2222-4222-8222-222222222222', store_id: 'br', data: { ...fc.data, sellingPrice: 1150, sourceFabricId: fc.id } }
    const api = route('src/app/api/barcode/lookup/route.ts', { fc_fabrics: [fc, br] })
    const response = await api.GET(request('/api/barcode/lookup?barcode=SHARED-SKU&storeId=br'))
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.kind, 'location_item')
    assert.equal(result.location, 'br')
    assert.equal(result.stockId, `fc_fab:${br.id}`)
    assert.equal(Number(result.item.sellingPrice), 1150)
    assert.equal((await api.GET(request('/api/barcode/lookup?barcode=SHARED-SKU'))).status, 409)
  })

  test('canonical product SKU lookup includes current-store stock identity and saved price', async () => {
    const api = route('src/app/api/barcode/lookup/route.ts', {
      fabrics: [{ ...product, sku: 'ONLINE-SKU' }],
      fc_fabrics: [{ ...branch, data: { ...branch.data, sellingPrice: 1150 } }],
    })
    const response = await api.GET(request('/api/barcode/lookup?barcode=ONLINE-SKU&storeId=br'))
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.kind, 'product')
    assert.equal(result.stockId, `fc_fab:${branch.id}`)
    assert.equal(Number(result.item.sellingPrice), 1150)
  })
  test('transferred native FC barcodes scan at the BR price while retaining their purchase cost', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111'
    const destinationId = '22222222-2222-4222-8222-222222222222'
    const destination = { id: destinationId, store_id: 'br', data: { sourceFabricId: sourceId, itemType: 'Saree', sellingPrice: 1350 } }
    const api = route('src/app/api/barcode/lookup/route.ts', {
      inventory_units: [{ ...unit, product_id: sourceId, unit_type: 'accessory' }],
      fc_fabrics: [{ id: sourceId, store_id: 'fc', data: { itemType: 'Saree', sellingPrice: 1000, costPrice: 400 } }, destination],
    })
    const scan = async () => {
      const response = await api.GET(request(`/api/barcode/lookup?barcode=${unit.barcode}`))
      assert.equal(response.status, 200)
      return response.json()
    }
    const first = await scan()
    assert.equal(first.unit.sellingPrice, 1350)
    assert.equal(first.unit.stockId, `fc_fab:${destinationId}`)
    assert.equal(first.purchase.unitCost, 400)
    assert.equal(first.purchase.margin, 950)
    destination.data.sellingPrice = 1425
    assert.equal((await scan()).unit.sellingPrice, 1425)
    destination.data.sellingPrice = null
    assert.equal((await scan()).unit.sellingPrice, null, 'never fall back to the source rate when local price is unset')
  })

  test('fabric scans and older branch-ID scans resolve the current store catalogue, not the Online price', async () => {
    const sourceId = '11111111-1111-4111-8111-111111111111'
    const destinationId = '22222222-2222-4222-8222-222222222222'
    for (const productId of ['online-fabric', sourceId]) {
      const api = route('src/app/api/barcode/lookup/route.ts', {
        fabrics: [{ ...product, id: 'online-fabric', type: 'fabric', sellingPrice: 480 }],
        inventory_units: [{ ...unit, product_id: productId, unit_type: 'fabric_cut', current_quantity: 2.5 }],
        fc_fabrics: [
          { id: sourceId, store_id: 'fc', data: { sourceFabricId: 'online-fabric', itemType: 'Fabric', sellingPrice: 450 } },
          { id: destinationId, store_id: 'br', data: { sourceFabricId: 'online-fabric', itemType: 'Fabric', sellingPrice: 420 } },
        ],
      })
      const response = await api.GET(request(`/api/barcode/lookup?barcode=${unit.barcode}`))
      assert.equal(response.status, 200)
      assert.equal((await response.json()).unit.sellingPrice, 420)
    }
  })
