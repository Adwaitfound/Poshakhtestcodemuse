import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
const { NextRequest, NextResponse } = require('next/server')
const fail = (error, status = 400) => NextResponse.json({ error }, { status })
const request = body => new NextRequest('http://localhost/api/inventory/fabric-selling?storeId=fc', body ? { method: 'POST', body: JSON.stringify(body) } : undefined)

function labelPriceApi(rows) {
  const selections = []
  const admin = { from(table) {
    let filtered = [...(rows[table] || [])], columns = []
    const field = (row, key) => key.startsWith('data->>') ? row.data?.[key.slice(7)] : row[key]
    const query = {
      select(fields) { selections.push({ table, fields }); columns = fields.split(','); return query },
      in(key, values) { filtered = filtered.filter(row => values.includes(field(row, key))); return query },
      order(key) { filtered.sort((a, b) => String(field(a, key)).localeCompare(String(field(b, key)))); return query },
      range(start, end) { filtered = filtered.slice(start, end + 1); return query },
      then(resolve) { return Promise.resolve({ data: filtered.map(row => Object.fromEntries(columns.map(column => {
        const [alias, path] = column.split(':')
        return [alias, field(row, path || alias)]
      }))), error: null }).then(resolve) },
    }
    return query
  } }
  const keys = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'], previous = keys.map(key => process.env[key])
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture'
  try {
    const compiled = ts.transpileModule(readFileSync('src/app/api/barcode/label-prices/route.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
    const module = { exports: {} }
    new Function('require', 'module', 'exports', compiled)(name => ({
      '@supabase/supabase-js': { createClient: () => admin }, '@/lib/server-auth': { getSessionUser: () => ({ role: 'owner' }) },
    }[name] || appModule(name) || require(name)), module, module.exports)
    return { selections, prices: async barcodes => {
      const response = await module.exports.POST(new NextRequest('http://localhost/api/barcode/label-prices', { method: 'POST', body: JSON.stringify({ barcodes }) }))
      assert.equal(response.status, 200)
      return (await response.json()).prices
    } }
  } finally { keys.forEach((key, index) => previous[index] === undefined ? delete process.env[key] : process.env[key] = previous[index]) }
}

test('fast label stock reads skip movement queries but retain store filtering and default history', async () => {
  const queried = []
  const units = [
    { id: 'one', product_id: 'fabric', barcode: 'BR', location_type: 'br' },
    { id: 'two', product_id: 'fabric', barcode: 'FC', location_type: 'fc' },
  ]
  const client = { from(table) {
    queried.push(table)
    const query = {
      select: () => query, eq: () => query, not: () => query, order: () => query, in: () => query, limit: () => query,
      then: resolve => Promise.resolve({ data: table === 'inventory_units' ? units : [{ id: 'event', inventory_unit_id: 'one' }], error: null }).then(resolve),
    }
    return query
  } }
  const keys = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'], previous = keys.map(key => process.env[key])
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.invalid'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'fixture'
  try {
    const compiled = ts.transpileModule(readFileSync('src/app/api/inventory/units/route.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
    const module = { exports: {} }
    new Function('require', 'module', 'exports', compiled)(name => ({
      '@supabase/supabase-js': { createClient: () => client },
      '@/lib/server-auth': { getSessionUser: () => ({ role: 'fc' }) },
      '@/lib/team-access': { isScopedStoreAccount: () => true, canUseTeamStore: (_session, store) => store === 'br' },
      '@/lib/operations-data': { operationsView: value => value },
      '@/lib/inventory-location': { locationCode: unit => unit.location_type },
      './bulk-register/route': {}, '../operations/route': {},
    }[name] || appModule(name) || require(name)), module, module.exports)
    const read = query => module.exports.GET(new NextRequest(`http://localhost/api/inventory/units?productId=fabric${query}`))
    const normal = await (await read('')).json()
    assert.deepEqual(normal.units.map(unit => unit.barcode), ['BR'])
    assert.equal(normal.movementEvents.length, 1)
    assert.ok(queried.includes('inventory_events'))
    queried.length = 0
    const fast = await (await read('&includeEvents=0')).json()
    assert.deepEqual(fast.units, normal.units)
    assert.deepEqual(fast.movementEvents, [])
    assert.deepEqual(queried, ['inventory_units'])
  } finally { keys.forEach((key, index) => previous[index] === undefined ? delete process.env[key] : process.env[key] = previous[index]) }
})

test('fabric API validates lengths and derives store access from the active session', async () => {
  let session = { role: 'fc', teamRole: 'staff', storeId: 'fc', name: 'Test' }
  const calls = []
  const query = { select: () => query, eq: () => query, order: () => query, range: async () => ({ data: [], error: null }) }
  const admin = { from: () => query, rpc: async (name, body) => { calls.push([name, body]); return { data: { profile: body.p_request }, error: null } } }
  const module = { exports: {} }
  const compiled = ts.transpileModule(readFileSync('src/app/api/inventory/fabric-selling/route.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  new Function('require', 'module', 'exports', compiled)(name => name === '@/lib/team-server'
    ? { teamRequestContext: async () => session ? { admin, session } : { response: fail('Sign in', 401) }, teamFail: fail } : appModule(name) || require(name), module, module.exports)
  const api = module.exports
  assert.equal((await api.GET(request())).status, 200)
  const body = { action: 'default', storeId: 'fc', productId: 'fabric', mode: 'fixed', length: 3, expectedRevision: 0, requestId: randomUUID() }
  assert.equal((await api.POST(request({ ...body, length: 0.0001 }))).status, 400)
  assert.equal((await api.POST(request({ ...body, storeId: 'br' }))).status, 403)
  assert.equal((await api.POST(request(body))).status, 200)
  assert.deepEqual(calls[0][1].p_allowed_stores, ['fc'])
  assert.equal((await api.POST(request({ ...body, mode: 'metre', length: 3 }))).status, 400)
  session = { role: 'fc', teamRole: 'staff', storeId: 'both', teamMemberId: '7cfe271b-386f-4b45-bcc7-87ea567d7010', name: 'Papori' }
  assert.equal((await api.POST(request({ ...body, storeId: 'br' }))).status, 200)
  assert.deepEqual(calls.at(-1)[1].p_allowed_stores, ['fc', 'br'])
  assert.equal((await api.POST(request({ ...body, storeId: 'online' }))).status, 403)
  session = null
  assert.equal((await api.GET(request())).status, 401)
  assert.equal((await api.POST(request(body))).status, 401)
  assert.equal(calls.length, 2)
})
test('label-price API reads actual barcode lengths and reports invalid pieces individually', async () => {
  const units = [1, 2.5, 3].map(length => ({ barcode: `CUT-${length}`, product_id: 'fabric', unit_type: 'fabric_cut', current_quantity: length, location_type: 'fc' }))
  units.push({ barcode: 'ROLL', product_id: 'fabric', unit_type: 'fabric_roll', current_quantity: 10, location_type: 'fc' },
    { barcode: 'INVALID', product_id: 'fabric', unit_type: 'fabric_cut', current_quantity: 1, metadata: { fabricSellingMode: 'fixed', fabricSellingLength: 3 }, location_type: 'fc' })
  const api = labelPriceApi({ inventory_units: units, fabrics: [{ id: 'fabric', type: 'fabric', sellingPrice: 400 }] })
  const prices = await api.prices(units.map(unit => unit.barcode))
  const columns = api.selections.find(selection => selection.table === 'inventory_units').fields
  assert.ok(columns.includes('current_quantity') && columns.includes('metadata'))
  assert.deepEqual(prices.slice(0, 3).map(row => row.price.amount), [400, 1000, 1200])
  assert.equal(prices[3].price.basis, 'metre')
  assert.equal(prices[4].price, null)
  assert.match(prices[4].error, /no longer matches/)
})

const fcId = '11111111-1111-4111-8111-111111111111'
const brId = '22222222-2222-4222-8222-222222222222'
const stockUnit = (barcode, productId, location, type = 'accessory', quantity = 1) => ({
  barcode, product_id: productId, location_type: location, unit_type: type, current_quantity: quantity,
})

test('FC-to-BR labels use the destination price, retain FC prices and reread price edits', async () => {
  const destination = { id: brId, store_id: 'br', data: { sourceFabricId: fcId, itemType: 'Saree', sellingPrice: 1350 } }
  const api = labelPriceApi({ fc_fabrics: [
    { id: fcId, store_id: 'fc', data: { itemType: 'Saree', sellingPrice: 1000 } }, destination,
  ], inventory_units: [stockUnit('FC', fcId, 'fc'), stockUnit('BR', fcId, 'br')] })
  assert.deepEqual((await api.prices(['FC', 'BR'])).map(row => row.price.amount), [1000, 1350])
  destination.data.sellingPrice = 1425
  assert.equal((await api.prices(['BR']))[0].price.amount, 1425)
})

test('source-linked Online and legacy branch barcodes use local rates and actual fabric cut lengths', async () => {
  const api = labelPriceApi({ fabrics: [{ id: 'online-fabric', type: 'fabric', sellingPrice: 480 }],
    fc_fabrics: [
      { id: fcId, store_id: 'fc', data: { sourceFabricId: 'online-fabric', itemType: 'Fabric', sellingPrice: 450 } },
      { id: brId, store_id: 'br', data: { sourceFabricId: 'online-fabric', itemType: 'Fabric', sellingPrice: 420 } },
    ], inventory_units: [
      stockUnit('ONLINE', 'online-fabric', 'online', 'fabric_roll', 10),
      stockUnit('FC', 'online-fabric', 'fc', 'fabric_cut', 2.5),
      stockUnit('BR', 'online-fabric', 'br', 'fabric_cut', 3),
      stockUnit('LEGACY', fcId, 'br', 'fabric_cut', 2.5),
    ] })
  assert.deepEqual((await api.prices(['ONLINE', 'FC', 'BR', 'LEGACY'])).map(row => row.price.amount), [480, 1125, 1260, 1050])
})

test('an unset destination price or ambiguous destination catalogue cannot print the source price', async () => {
  const destination = { id: brId, store_id: 'br', data: { sourceFabricId: fcId, itemType: 'Saree', sellingPrice: null } }
  const rows = { fc_fabrics: [{ id: fcId, store_id: 'fc', data: { itemType: 'Saree', sellingPrice: 1000 } }, destination],
    inventory_units: [stockUnit('BR', fcId, 'br')] }
  const api = labelPriceApi(rows)
  for (const price of [null, 0, -5, 'invalid']) {
    destination.data.sellingPrice = price
    assert.equal((await api.prices(['BR']))[0].price, null)
  }
  rows.fc_fabrics.push({ ...destination, id: '33333333-3333-4333-8333-333333333333', data: { ...destination.data, sellingPrice: 1500 } })
  const ambiguous = (await api.prices(['BR']))[0]
  assert.equal(ambiguous.price, null)
  assert.match(ambiguous.error, /Ambiguous/)
})

test('destination aliases beyond the first query page still override the original price', async () => {
  const api = labelPriceApi({ fabrics: [{ id: 'other', type: 'outfit', sellingPrice: 100 }],
    fc_fabrics: [
      { id: fcId, store_id: 'fc', data: { itemType: 'Saree', sellingPrice: 1000 } },
      ...Array.from({ length: 500 }, (_, index) => ({
        id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
        store_id: 'br', data: { sourceFabricId: 'other', itemType: 'Outfit', sellingPrice: 100 },
      })),
      { id: brId, store_id: 'br', data: { sourceFabricId: fcId, itemType: 'Saree', sellingPrice: 1350 } },
    ], inventory_units: [stockUnit('BR', fcId, 'br'), stockUnit('OTHER', 'other', 'br', 'outfit')] })
  const prices = await api.prices(['BR', 'OTHER'])
  assert.equal(prices[0].price.amount, 1350)
  assert.match(prices[1].error, /Ambiguous/)
})
