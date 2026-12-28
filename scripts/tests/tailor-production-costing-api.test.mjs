import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
function load(path, dependencies = {}) {
  const module = { exports: {} }
  new Function('require', 'module', 'exports', ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText)(name => name in dependencies ? dependencies[name] : appModule(name) || require(name), module, module.exports)
  return module.exports
}
const domain = load('src/lib/tailor-production.ts')
const create = { action: 'create', requestId: '31000000-0000-4000-8000-000000000001', expectedRevision: 0,
  productId: 'exact-product', sizes: { M: 10 }, workType: 'Both', plannedMetres: 5, cuttingRate: 0,
  stitchingRate: 250, accessoriesCost: 0, packagingCost: 0, otherCost: 0, tailor: 'A', date: '2026-10-31' }
const workspace = { ready: true, workflowVersion: 2, products: [], fabrics: [], batches: [], receipts: [], warnings: [] }
function route({ user = { name: 'Admin', role: 'admin' }, error, thrown, data = workspace, active = true, access } = {}) {
  const calls = []
  return { ...load('src/app/api/readymade/tailor/production/route.ts', {
    '@/lib/tailor-production': domain,
    '@/lib/team-auth': { activeTeamSession: async (_, session) => {
      assert.equal(session.role, 'fc')
      return active ? { session } : { session: null, error: 'Sign in again' }
    } },
    '../access': access || { getTailorFloorUser: () => user, requireSameOrigin: request => {
      if ((request.headers.get('origin') && request.headers.get('origin') !== request.nextUrl.origin) || request.headers.get('sec-fetch-site') === 'cross-site') return Response.json({ error: 'Cross-site requests are not allowed' }, { status: 403 })
      return null
    } },
    '@supabase/supabase-js': { createClient: () => ({ rpc: async (...args) => {
      calls.push(args)
      if (thrown) throw thrown
      return { data, error }
    } }) },
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
  }), calls }
}
function request(body, headers = {}) {
  const req = new Request('https://poshakh.example/api/readymade/tailor/production', body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  req.nextUrl = new URL(req.url)
  return req
}
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'

test('existing Tailor Floor auth protects reads and writes; admin commit uses trusted session actor', async () => {
  for (const [user, status] of [[null, 401], [{ name: 'FC', role: 'fc' }, 403]]) {
    const api = route({ user })
    assert.equal((await api.GET(request())).status, status)
    assert.equal((await api.POST(request(create))).status, status)
    assert.equal(api.calls.length, 0)
  }
  const api = route()
  assert.deepEqual(await (await api.GET(request())).json(), workspace)
  const response = await api.POST(request(create))
  assert.equal(response.status, 200)
  assert.equal(response.headers.get('cache-control'), 'private, no-store')
  assert.deepEqual(await response.json(), workspace)
  assert.equal(api.calls[2][1].p_actor, 'Admin')
  assert.equal(api.calls[2][1].p_role, 'admin')
})
test('second fabric cannot be silently ignored by an unupgraded DB and is sent after migration', async () => {
  const twoFabrics = { ...create, fabricId: 'body', secondFabric: { fabricId: 'trim', plannedMetres: 1.5 } }
  const blocked = route()
  assert.equal((await blocked.POST(request(twoFabrics))).status, 409)
  assert.equal(blocked.calls.length, 1)
  const ready = route({ data: { ...workspace, supportsSecondFabric: true } })
  assert.equal((await ready.POST(request({ ...twoFabrics, fabricId: 'trim' }))).status, 400)
  assert.equal(ready.calls.length, 0)
  assert.equal((await ready.POST(request(twoFabrics))).status, 200)
  assert.deepEqual(ready.calls[1][1].p_request, twoFabrics)
  const unsigned = route({ user: null })
  assert.equal((await unsigned.POST(request(twoFabrics))).status, 401)
  assert.equal(unsigned.calls.length, 0)
})
test('staff may read and submit assigned start for DB verification, never create/receive/cancel', async () => {
  const api = route({ user: { name: 'A', role: 'staff' } })
  assert.equal((await api.GET(request())).status, 200)
  assert.equal((await api.POST(request(create))).status, 403)
  const start = { action: 'start', requestId: create.requestId, batchId: create.requestId, expectedRevision: 0 }
  assert.equal((await api.POST(request(start))).status, 200)
  assert.equal(api.calls[2][1].p_role, 'staff')
  assert.equal((await api.POST(request({ ...start, action: 'cancel' }))).status, 403)
})
test('active manager has Tailor Floor production planning and cost access without changing the session role', async () => {
  const user = { name: 'Manager', role: 'fc', teamRole: 'manager', storeId: 'br', teamMemberId: 'manager-id' }
  const access = load('src/app/api/readymade/tailor/access.ts', {
    '@/lib/server-auth': { getSessionUser: () => user },
    '@/lib/team-access': load('src/lib/team-access.ts'),
    '@/lib/team-server': { teamAdminClient: () => ({}) },
    '@/lib/team-auth': { activeTeamSession: async (_, session) => ({ session }) },
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
  })
  const data = { ...workspace, fabrics: [{ id: 'fabric', name: 'Cotton', metres: 20, costPerMetre: 900 }],
    batches: [{ id: create.requestId, revision: 3, productName: 'Outfit', sizes: { M: 2 }, fabricCostPerMetre: 900, stitchingRate: 250 }],
    receipts: [{ accepted: { M: 2 }, actualFabricMetres: 5, actualTotalCost: 5000, earnedAmount: 500 }],
    warnings: ['A private cost notice'] }
  const api = route({ access, data })
  const read = await api.GET(request())
  assert.equal(read.status, 200)
  const visible = await read.json()
  assert.equal(visible.fabrics[0].metres, 20)
  assert.deepEqual(visible.batches[0].sizes, { M: 2 })
  assert.equal(visible.fabrics[0].costPerMetre, 900)
  assert.equal(visible.receipts[0].actualTotalCost, 5000)
  assert.deepEqual(visible.warnings, ['A private cost notice'])
  assert.equal((await api.POST(request(create))).status, 200)
  assert.equal(user.role, 'fc')
  const receipt = { action: 'receive', requestId: create.requestId, expectedRevision: 3, batchId: create.requestId,
    date: '2026-11-17', actualFabricMetres: 5, accepted: { M: 2 }, rejected: {}, rework: {}, imageUrls: {}, confirmed: true }
  const response = await api.POST(request(receipt))
  assert.equal(response.status, 200)
  const commit = api.calls.findLast(([name]) => name === 'tailor_production_costing_commit')
  assert.equal(commit[1].p_actor, user.name)
  assert.equal(commit[1].p_role, 'admin')
  assert.deepEqual(commit[1].p_request, receipt)
  assert.equal((await response.json()).receipts[0].actualTotalCost, 5000)
  const inactiveAccess = load('src/app/api/readymade/tailor/access.ts', {
    '@/lib/server-auth': { getSessionUser: () => user },
    '@/lib/team-access': load('src/lib/team-access.ts'),
    '@/lib/team-server': { teamAdminClient: () => ({}) },
    '@/lib/team-auth': { activeTeamSession: async () => ({ session: null, error: 'Sign in again' }) },
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
  })
  const inactive = route({ access: inactiveAccess })
  assert.equal((await inactive.GET(request())).status, 401)
  assert.equal((await inactive.POST(request(receipt))).status, 401)
  assert.equal(inactive.calls.length, 0)
})
test('Tailor Floor elevation is limited to verified managers and accepts only same-origin writes', async () => {
  let user = { name: 'Manager', role: 'fc', teamRole: 'manager', storeId: 'br', teamMemberId: 'manager-id' }
  let session = user
  const access = load('src/app/api/readymade/tailor/access.ts', {
    '@/lib/server-auth': { getSessionUser: () => user },
    '@/lib/team-access': load('src/lib/team-access.ts'),
    '@/lib/team-server': { teamAdminClient: () => ({}) },
    '@/lib/team-auth': { activeTeamSession: async () => ({ session }) },
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
  })
  assert.equal((await access.getTailorFloorUser(request())).role, 'admin')
  assert.equal(user.role, 'fc')
  session = null
  assert.equal(await access.getTailorFloorUser(request()), null)
  user = { ...user, teamRole: 'staff' }
  assert.equal((await access.getTailorFloorUser(request())).role, 'staff')
  user = null
  assert.equal(await access.getTailorFloorUser(request()), null)
  const local = request(create, { origin: 'http://127.0.0.1:3100', host: '127.0.0.1:3100', 'x-forwarded-proto': 'http' })
  assert.equal(access.requireSameOrigin(local), null)
  assert.equal(access.requireSameOrigin(request(create, { origin: 'https://evil.example' })).status, 403)
  assert.equal(access.requireSameOrigin(request(create, { 'sec-fetch-site': 'cross-site' })).status, 403)
})
test('same-origin controls, strict JSON parsing and bounded chunked payloads reject before RPC', async () => {
  const api = route()
  for (const [body, headers, status] of [
    [create, { origin: 'https://evil.example' }, 403], [create, { 'sec-fetch-site': 'cross-site' }, 403],
    ['{', {}, 400], [{ ...create, actor: 'spoof' }, {}, 400], [create, { 'content-type': 'text/plain' }, 415],
    [create, { 'content-length': String(domain.TAILOR_PRODUCTION_MAX_BYTES + 1) }, 413],
  ]) assert.equal((await api.POST(request(body, headers))).status, status)
  const stream = request()
  Object.defineProperties(stream, { headers: { value: new Headers({ 'content-type': 'application/json' }) },
    body: { value: new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(domain.TAILOR_PRODUCTION_MAX_BYTES + 1)); controller.close() } }) } })
  assert.equal((await api.POST(stream)).status, 413)
  assert.equal(api.calls.length, 0)
})
test('missing SQL schema is explicit 503 MIGRATION_REQUIRED for GET and POST, never a local fallback', async () => {
  for (const code of ['PGRST202', '42P01', '42883']) {
    const api = route({ error: { code } })
    for (const response of [await api.GET(request()), await api.POST(request(create))]) {
      assert.equal(response.status, 503)
      assert.equal((await response.json()).code, 'MIGRATION_REQUIRED')
    }
  }
  const saved = process.env.SUPABASE_SERVICE_ROLE_KEY
  delete process.env.SUPABASE_SERVICE_ROLE_KEY
  try {
    const api = route()
    assert.equal((await api.GET(request())).status, 503)
    assert.equal(api.calls.length, 0)
  } finally { process.env.SUPABASE_SERVICE_ROLE_KEY = saved }
})
test('stale revisions surface 409 and unexpected service failures redact internals', async () => {
  const response = await route({ error: { message: 'REVISION_CONFLICT' } }).POST(request(create))
  assert.equal(response.status, 409)
  assert.equal((await response.json()).code, 'REVISION_CONFLICT')
  const unavailable = await route({ thrown: new Error('sensitive backend credentials') }).GET(request())
  assert.equal(unavailable.status, 503)
  assert.equal(JSON.stringify(await unavailable.json()).includes('credentials'), false)
})
test('proof detail is authenticated, validates receipt UUID and uses a separate RPC', async () => {
  const api = route()
  const req = request()
  req.nextUrl.searchParams.set('receiptId', create.requestId)
  assert.equal((await api.GET(req)).status, 200)
  assert.deepEqual(api.calls[0], ['tailor_production_costing_receipt', { p_id: create.requestId }])
  req.nextUrl.searchParams.set('receiptId', 'unsafe')
  assert.equal((await api.GET(req)).status, 400)
  assert.equal(api.calls.length, 1)
})
