import { test, before, after } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const manager = { role: 'fc', teamRole: 'manager', storeId: 'br', teamMemberId: 'manager-id', name: 'Operations' }
const papori = { role: 'fc', teamRole: 'staff', storeId: 'both', teamMemberId: '7cfe271b-386f-4b45-bcc7-87ea567d7010', name: 'Papori' }
const sayali = { role: 'fc', teamRole: 'staff', storeId: 'br', teamMemberId: '7e00f447-4a98-49fd-a0d0-da8519068584', name: 'Sayali' }
const naina = { ...sayali, teamMemberId: '414fba42-63f8-4e75-a430-8e2d560459db', name: 'Naina' }
const privacy = appModule('@/lib/operations-data')
const originalEnvironment = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }
before(() => {
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://database.test'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'unit-test-key'
})
after(() => {
  for (const [key, value] of [['NEXT_PUBLIC_SUPABASE_URL', originalEnvironment.url], ['SUPABASE_SERVICE_ROLE_KEY', originalEnvironment.key]]) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
})
function load(path, overrides) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  new Function('require', 'module', 'exports', code)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}

test('redaction removes nested purchase costs and profits but keeps selling and payment amounts', () => {
  const data = { sellingPrice: 1500, totalBill: 3000, advancePaid: 500, metadata: { purchasePrice: 600, buy_price: 650, vendorPrice: 700 },
    items: [{ id: 'one', price: 1500, fabricCost: 100, margin: 500, unitRate: 30, cuttingRate: 45, stitchingRate: 60 }], profitPerPiece: 400 }
  assert.deepEqual(privacy.withoutPrivateFinancials(data), { sellingPrice: 1500, totalBill: 3000, advancePaid: 500, metadata: {}, items: [{ id: 'one', price: 1500 }] })
  assert.equal(privacy.operationsView(data, { role: 'admin' }), data)
  assert.equal(privacy.containsPrivateFinancials(privacy.operationsView(data, manager)), false)
  assert.deepEqual(privacy.withoutTailorFinancials({ quantity: 3, task: { pieceRate: 20, amount: 60, earnedAmount: 60, totalCost: 20 } }), { quantity: 3, task: {} })
})

test('JSON order edits preserve private costs after item reordering, and refuse ambiguous items', () => {
  const old = { items: [{ id: 'a', price: 100, fabricCost: 40 }, { id: 'b', price: 200, fabricCost: 80 }], profit: 180 }
  assert.deepEqual(privacy.retainPrivateFinancials(old, { items: [{ id: 'b', price: 250 }, { id: 'a', price: 120 }] }),
    { items: [{ id: 'b', price: 250, fabricCost: 80 }, { id: 'a', price: 120, fabricCost: 40 }], profit: 180 })
  const sizes = [{ productId: 'p', size: 'M', cost: 40 }, { productId: 'p', size: 'L', cost: 60 }]
  assert.deepEqual(privacy.retainPrivateFinancials(sizes, [{ productId: 'p', size: 'L', qty: 2 }]), [{ productId: 'p', size: 'L', qty: 2, cost: 60 }])
  assert.throws(() => privacy.retainPrivateFinancials([{ cost: 40 }], [{}]), /stable identity/)
})

function broker(context, { session = manager, existing = null, product = null, batch = null, responseRows = null } = {}) {
  const writes = []
  const oldFetch = globalThis.fetch
  globalThis.fetch = async (url, init) => {
    writes.push({ url, init, body: init.body ? JSON.parse(init.body) : undefined })
    return new Response(JSON.stringify(init.body ? JSON.parse(init.body) : responseRows || [{ id: 'p', sellingPrice: 1500, costPerMeter: 90, metadata: { purchasePrice: 500 } }]), { status: 200 })
  }
  context.after(() => { globalThis.fetch = oldFetch })
  const admin = { from(table) {
    const query = { select() { return query }, eq() { return query }, order() { return query }, limit() { return query },
      maybeSingle: async () => ({ data: table === 'fabrics' && product ? product : existing, error: null }),
      then: resolve => Promise.resolve({ data: batch ? [batch] : [], error: null }).then(resolve) }
    return query
  } }
  const route = load('src/app/api/operations/data/route.ts', {
    'next/server': { NextResponse: { json: (body, options = {}) => ({ body, status: options.status || 200 }) } },
    '@/lib/team-server': {
      teamRequestContext: async () => ({ admin, session }),
      teamFail: (error, status = 400) => ({ body: { error }, status }),
    },
  })
  const request = (table, query = '', body, headers = {}) => ({
    method: body === undefined ? 'GET' : 'PATCH',
    nextUrl: new URL(`https://local.test/api/operations/data?${new URLSearchParams({ path: table, query })}`),
    headers: new Headers(headers), json: async () => body,
  })
  return { route, request, writes }
}

test('broker denies staff, financial filters, JSON-to-text casts, arbitrary tables and cost injection', async context => {
  const fixture = broker(context)
  for (const query of ['select=data::text', 'select=data->>items', 'costPerMeter=gte.1', 'or=(profit.eq.100)']) {
    assert.equal((await fixture.route.GET(fixture.request('fabrics', query))).status, 403)
  }
  assert.equal((await fixture.route.GET(fixture.request('bank_accounts'))).status, 403)
  assert.equal((await fixture.route.GET(fixture.request('offline_orders', 'select=alias:list_data->>profit'))).status, 403)
  assert.equal((await fixture.route.GET(fixture.request('offline_orders', 'select=alias:list_data->>unreviewedField'))).status, 403)
  assert.equal((await fixture.route.PATCH(fixture.request('fabrics', 'id=eq.p', { costPerMeter: 10 }))).status, 403)
  assert.equal((await fixture.route.PATCH(fixture.request('fabrics', 'id=eq.p', { cuttingRate: 10 }))).status, 403)
  assert.equal((await fixture.route.PATCH(fixture.request('fabrics', 'id=eq.p', { sellingPrice: 20 }, { origin: 'https://foreign.test' }))).status, 403)
  assert.equal((await fixture.route.PATCH(fixture.request('offline_orders', 'id=eq.p', { data: { status: 'Cancelled' } }))).status, 403)
  assert.equal(fixture.writes.length, 0)
  const staff = broker(context, { session: { ...manager, teamRole: 'staff' } })
  assert.equal((await staff.route.GET(staff.request('fabrics'))).status, 403)
})

test('store staff can read the new-order alert projection without private costs', async context => {
  const source = readFileSync('src/components/OfflineStore.tsx', 'utf8')
  const projection = source.match(/supabase\.from\('offline_orders'\)\.select\(`([^`]+)`\)/)?.[1]
  assert.ok(projection)
  for (const session of [papori, sayali]) {
    const fixture = broker(context, { session })
    const query = new URLSearchParams({ select: projection, created_at: 'gte.2026-12-01T00:00:00Z' })
    const response = await fixture.route.GET(fixture.request('offline_orders', query.toString()))
    assert.equal(response.status, 200)
    if (session === sayali) assert.equal(new URL(fixture.writes[0].url).searchParams.get('list_data->>storeId'), 'eq.br')
    assert.equal(privacy.containsPrivateFinancials(response.body), false)
  }
})

test('store lead broker exposes only offline tables and enforces stock location and financial restrictions', async context => {
  const fixture = broker(context, { session: papori, existing: { id: 'p', store_id: 'fc', data: { costPrice: 10 } } })
  for (const table of ['fabrics', 'orders', 'fba_inventory', 'vendors']) assert.equal((await fixture.route.GET(fixture.request(table))).status, 403)
  const response = await fixture.route.GET(fixture.request('fc_fabrics'))
  assert.equal(response.status, 200)
  assert.equal(new URL(fixture.writes[0].url).searchParams.get('store_id'), 'in.(fc,br)')
  assert.equal(response.body[0].costPerMeter, 90)
  const expenses = await fixture.route.GET(fixture.request('fc_expenses', 'select=id,data,created_at'))
  assert.equal(expenses.status, 200)
  assert.equal(new URL(fixture.writes[1].url).searchParams.get('or'), '(data->>storeId.in.(fc,br),data->>storeId.is.null)')
  assert.equal((await fixture.route.PATCH(fixture.request('fc_expenses', 'id=eq.p', { data: { amount: 10 } }))).status, 403)
  assert.equal((await fixture.route.PATCH(fixture.request('fc_fabrics', 'id=eq.p', { store_id: 'online' }))).status, 403)
  assert.equal((await fixture.route.PATCH(fixture.request('fc_fabrics', 'id=eq.p', { store_id: 'br' }))).status, 403)
  assert.equal((await fixture.route.PATCH(fixture.request('fc_fabrics', 'id=eq.p', { data: { costPrice: 20 } }))).status, 403)
  assert.equal((await fixture.route.PATCH(fixture.request('offline_orders', 'id=eq.p', { data: { status: 'Cancelled' } }))).status, 403)
  const create = fixture.request('fc_fabrics', '', { id: 'new', store_id: 'online', data: { name: 'Test' } })
  create.method = 'POST'
  assert.equal((await fixture.route.POST(create)).status, 403)
  assert.equal(fixture.writes.length, 2)
})

test('BR employees read only BR stock and bills with costs redacted', async context => {
  for (const session of [naina, sayali]) {
    const fixture = broker(context, { session, existing: { id: 'p', store_id: 'fc', data: { costPrice: 10 } } })
    const stock = await fixture.route.GET(fixture.request('fc_fabrics'))
    assert.equal(stock.status, 200)
    assert.equal(new URL(fixture.writes[0].url).searchParams.get('store_id'), 'eq.br')
    assert.equal(privacy.containsPrivateFinancials(stock.body), false)
    assert.equal((await fixture.route.GET(fixture.request('offline_orders'))).status, 200)
    assert.equal(new URL(fixture.writes[1].url).searchParams.get('list_data->>storeId'), 'eq.br')
    if (session === naina) {
      assert.equal((await fixture.route.GET(fixture.request('offline_customers'))).status, 200)
      assert.match(new URL(fixture.writes[2].url).searchParams.get('or'), /storeTags.*br/)
    }
    for (const table of ['fc_expenses', 'orders', 'fba_inventory']) assert.equal((await fixture.route.GET(fixture.request(table))).status, 403)
    assert.equal((await fixture.route.PATCH(fixture.request('offline_prices', 'id=eq.config', { data: {} }))).status, 403)
    assert.equal((await fixture.route.PATCH(fixture.request('fc_fabrics', 'id=eq.p', { data: { name: 'test' } }))).status, 403)
    assert.equal((await fixture.route.PATCH(fixture.request('fc_fabrics', 'id=eq.p', { data: { costPrice: 5 } }))).status, 403)
  }
})

test('Sayali can select FC customer identities without reading FC-only histories or FC orders', async context => {
  const rows = [
    { id: 'fc-customer', created_at: '2026-01-01', data: { name: 'Customer', phone: '123', address: 'Address', storeTags: ['fc'],
      measurementHistory: [{ orderId: 'fc-order' }], secret: 'private' } },
    { id: 'br-customer', data: { name: 'BR customer', storeTags: ['br'], measurementHistory: [{ orderId: 'br-order' }] } },
  ]
  const fixture = broker(context, { session: sayali, responseRows: rows })
  assert.equal((await fixture.route.GET(fixture.request('offline_customers', 'select=*'))).status, 403)
  const response = await fixture.route.GET(fixture.request('offline_customers', 'select=id,data,created_at'))
  assert.equal(response.status, 200)
  assert.equal(new URL(fixture.writes[0].url).searchParams.get('or'), null)
  assert.deepEqual(response.body[0].data, { name: 'Customer', phone: '123', address: 'Address', storeTags: ['fc'] })
  assert.deepEqual(response.body[1].data.measurementHistory, [])
  await fixture.route.GET(fixture.request('offline_orders'))
  assert.equal(new URL(fixture.writes[1].url).searchParams.get('list_data->>storeId'), 'eq.br')
})

test('manager can load the exact offline order list projection without revealing nested costs', async context => {
  const fixture = broker(context)
  const source = readFileSync('src/components/OfflineStore.tsx', 'utf8')
  const selection = source.match(/\.from\('offline_orders'\)\s*\.select\(`([\s\S]*?)`\)/)?.[1]
  assert.ok(selection, 'offline order list query exists')
  const query = new URLSearchParams({ select: selection, order: 'created_at.desc' })
  const response = await fixture.route.GET(fixture.request('offline_orders', query.toString()))
  assert.equal(response.status, 200)
  assert.equal(privacy.containsPrivateFinancials(response.body), false)
  const forwarded = new URL(fixture.writes[0].url).searchParams.get('select')
  assert.match(forwarded, /orderNumber:list_data->>orderNumber/)
  assert.match(forwarded, /customerName:list_data->>customerName/)
})

test('broker hides response costs and only restores private fields inside replaced PATCH JSON', async context => {
  const fixture = broker(context, { existing: { id: 'p', costPerMeter: 88, data: { sellingPrice: 100, fabricCost: 40 } } })
  const read = await fixture.route.GET(fixture.request('fabrics', 'select=*'))
  assert.deepEqual(read.body, [{ id: 'p', sellingPrice: 1500, metadata: {} }])
  const saved = await fixture.route.PATCH(fixture.request('samples', 'id=eq.p', { data: { sellingPrice: 120 } }))
  assert.deepEqual(fixture.writes[1].body, { data: { sellingPrice: 120, fabricCost: 40 } })
  assert.deepEqual(saved.body, { data: { sellingPrice: 120 } })
  await fixture.route.PATCH(fixture.request('fabrics', 'id=eq.p', { sellingPrice: 130 }))
  assert.deepEqual(fixture.writes[2].body, { sellingPrice: 130 })
})

test('broker accepts browser origin matching the external host and rejects foreign origins', async context => {
  const fixture = broker(context)
  const same = fixture.request('fc_fabrics', '', { id: 'new', data: { name: 'Test' } }, { origin: 'https://shop.test', host: 'shop.test', 'x-forwarded-proto': 'https' })
  same.method = 'POST'
  assert.equal((await fixture.route.POST(same)).status, 200)
  const foreign = fixture.request('fc_fabrics', '', { id: 'new', data: { name: 'Test' } }, { origin: 'https://foreign.test', host: 'shop.test', 'x-forwarded-proto': 'https' })
  foreign.method = 'POST'
  assert.equal((await fixture.route.POST(foreign)).status, 403)
  assert.equal(fixture.writes.length, 1)
})

test('new stock orders use authoritative production accounting without sending costs to the manager', async context => {
  const fixture = broker(context, { product: { id: 'p', productionCostPerPiece: 600, stitchingCost: 300 },
    batch: { totalCostPerPiece: 750, fabricCostPerPiece: 250, stitchingCostPerPiece: 350 } })
  const request = fixture.request('production_orders', '', { id: 'new', outfitId: 'p', orderType: 'stock', quantity: 2, sellingPrice: 1000 })
  request.method = 'POST'
  const result = await fixture.route.POST(request)
  assert.equal(result.status, 200)
  assert.equal(fixture.writes[0].body.productionCostPerPiece, 750)
  assert.equal(fixture.writes[0].body.fabricCost, 500)
  assert.equal(fixture.writes[0].body.stitchingCost, 700)
  assert.equal(fixture.writes[0].body.profitPerPiece, 250)
  assert.equal(privacy.containsPrivateFinancials(result.body), false)
})

test('active team sessions reflect an admin rename without changing username, identity or access', async () => {
  const access = appModule('@/lib/team-access')
  const auth = load('src/lib/team-auth.ts', { '@/lib/team-access': access })
  const row = { id: manager.teamMemberId, username: 'operations.br', display_name: 'Updated name', role: 'manager', store_id: 'br', active: true }
  const db = { from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) }
  const result = await auth.activeTeamSession(db, manager)
  assert.equal(result.session.name, 'Updated name')
  assert.equal(result.session.username, 'operations.br')
  assert.equal(result.session.teamMemberId, manager.teamMemberId)
  assert.equal(access.isOperationsManager(result.session), true)
})

test('only an admin can rename a team member, without changing credentials or permissions', async () => {
  const member = { id: 'manager-id', username: 'operations.br', display_name: 'Old name', role: 'manager', store_id: 'br', active: true }
  let actor = { role: 'admin', name: 'Admin' }, changes
  const db = { from: () => {
    const query = {
      select: () => query, eq: () => query, maybeSingle: async () => ({ data: member, error: null }),
      update: value => { changes = value; return query },
      single: async () => ({ data: { ...member, ...changes }, error: null }),
    }
    return query
  } }
  const route = load('src/app/api/team/route.ts', {
    'next/server': { NextResponse: { json: (body, options = {}) => ({ body, status: options.status || 200 }) } },
    '@/lib/team-auth': { logTeamActivity: async () => {} },
    '@/lib/team-server': {
      teamRequestContext: async () => ({ admin: db, session: actor }),
      teamFail: (error, status = 400) => ({ body: { error }, status }),
      missingTeamSetup: () => false,
    },
  })
  const request = { json: async () => ({ action: 'update', id: member.id, displayName: '  New   name  ' }) }
  const renamed = await route.POST(request)
  assert.equal(renamed.status, 200)
  assert.deepEqual(changes, { display_name: 'New name' })
  assert.equal(renamed.body.member.username, member.username)
  assert.equal(renamed.body.member.role, member.role)
  actor = manager
  changes = undefined
  assert.equal((await route.POST(request)).status, 403)
  assert.equal(changes, undefined)
})

test('admin can create the reserved Sayali account only as BR staff', async () => {
  let inserted
  const db = { from: () => {
    const query = {
      select: () => query, ilike: () => query, eq: () => query,
      limit: async () => ({ data: [], error: null }),
      insert: row => { inserted = row; return query },
      single: async () => ({ data: inserted, error: null }),
    }
    return query
  } }
  const route = load('src/app/api/team/route.ts', {
    'next/server': { NextResponse: { json: (body, options = {}) => ({ body, status: options.status || 200 }) } },
    '@/lib/team-auth': { normalizeUsername: value => value.trim().toLowerCase(), passwordProblem: () => '', hashPassword: async () => 'hash', logTeamActivity: async () => {} },
    '@/lib/team-server': { teamRequestContext: async () => ({ admin: db, session: { role: 'admin' } }), teamFail: (error, status = 400) => ({ body: { error }, status }), missingTeamSetup: () => false },
  })
  const req = storeId => ({ json: async () => ({ action: 'create', username: 'sayali', displayName: 'Sayali', role: 'staff', storeId, password: 'testing' }) })
  assert.equal((await route.POST(req('fc'))).status, 400)
  assert.equal(inserted, undefined)
  assert.equal((await route.POST(req('br'))).status, 200)
  assert.equal(inserted.id, sayali.teamMemberId)
  assert.equal(inserted.store_id, 'br')
})
