import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(source, dependencies) {
  const module = { exports: {} }
  new Function('require', 'module', 'exports', ts.transpileModule(readFileSync(source, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText)(name => name in dependencies ? dependencies[name] : require(name), module, module.exports)
  return module.exports
}
const domain = load('src/lib/tailor-replica.ts', {})
function route({ user = { name: 'Admin', role: 'admin' }, rpcError, rpcThrow } = {}) {
  const calls = []
  const snapshot = { revision: 1, ledger: [], tasks: [], setup: { tailors: [], products: [] } }
  const module = load('src/app/api/tailor-replica/route.ts', {
    '@/lib/tailor-replica': domain,
    '@/lib/server-auth': { getSessionUser: () => user },
    '@supabase/supabase-js': { createClient: () => ({ rpc: async (...args) => {
      calls.push(args)
      if (rpcThrow) throw rpcThrow
      return { data: snapshot, error: rpcError }
    } }) },
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
  })
  return { ...module, calls, snapshot }
}
function request(body, options = {}) {
  const result = new Request('https://poshakh.example/api/tailor-replica', body === undefined ? options : {
    method: 'POST', headers: { 'content-type': 'application/json', ...options.headers },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  })
  result.nextUrl = new URL(result.url)
  return result
}
const commit = { action: 'commit', requestId: '31000000-0000-4000-8000-000000000001', expectedRevision: 0,
  operations: [{ collection: 'config', id: 'setup', kind: 'set', data: { tailors: ['A'], products: [] } }] }
process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://example.supabase.co'
process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-service-role'

test('snapshot and commits require the existing signed-in admin or owner session', async () => {
  for (const [user, status] of [[null, 401], [{ name: 'Staff', role: 'staff' }, 403], [{ name: 'Franchise', role: 'fc' }, 403]]) {
    const api = route({ user })
    for (const response of [await api.GET(request()), await api.POST(request(commit))]) {
      assert.equal(response.status, status)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
    }
    assert.equal(api.calls.length, 0)
  }
  assert.equal((await route({ user: { name: 'Owner', role: 'owner' } }).GET(request())).status, 200)
})
test('GET and POST return full direct snapshots, not Firebase or wrapped responses', async () => {
  const api = route()
  assert.deepEqual(await (await api.GET(request())).json(), api.snapshot)
  const response = await api.POST(request(commit))
  assert.equal(response.status, 200)
  assert.deepEqual(await response.json(), api.snapshot)
  assert.equal(api.calls[1][0], 'tailor_replica_commit')
  assert.deepEqual(api.calls[1][1], { p_request: commit, p_actor: 'Admin' })
})
test('invalid JSON, missing revision and unknown fields do not reach the database', async () => {
  const api = route()
  for (const body of ['{', { ...commit, expectedRevision: undefined }, { ...commit, actor: 'Spoofed admin' }]) {
    assert.equal((await api.POST(request(body))).status, 400)
  }
  assert.equal(api.calls.length, 0)
})
test('same-origin policy blocks cross-site authenticated writes', async () => {
  const api = route()
  assert.equal((await api.POST(request(commit, { headers: { origin: 'https://evil.example' } }))).status, 403)
  assert.equal((await api.POST(request(commit, { headers: { 'sec-fetch-site': 'cross-site' } }))).status, 403)
  assert.equal((await api.POST(request(commit, { headers: { origin: 'https://poshakh.example' } }))).status, 200)
})
test('payload bounds cover both content length and chunked request streams', async () => {
  const api = route()
  assert.equal((await api.POST(request(commit, { headers: { 'content-length': String(domain.TAILOR_REPLICA_MAX_BYTES + 1) } }))).status, 413)
  const chunked = request()
  const stream = new ReadableStream({ start(controller) { controller.enqueue(new Uint8Array(domain.TAILOR_REPLICA_MAX_BYTES + 1)); controller.close() } })
  Object.defineProperties(chunked, { headers: { value: new Headers({ 'content-type': 'application/json' }) }, body: { value: stream } })
  assert.equal((await api.POST(chunked)).status, 413)
  assert.equal(api.calls.length, 0)
})
test('non-JSON requests are rejected', async () => {
  const api = route()
  assert.equal((await api.POST(request(commit, { headers: { 'content-type': 'text/plain' } }))).status, 415)
})
test('revision conflicts return actionable 409 errors', async () => {
  const api = route({ rpcError: { message: 'TAILOR_REPLICA_CONFLICT' } })
  const response = await api.POST(request(commit))
  assert.equal(response.status, 409)
  assert.deepEqual(await response.json(), { code: 'REVISION_CONFLICT', error: 'This workspace changed. Refresh before saving again.' })
})
test('GET and POST missing-schema failures give the exact migration instruction', async () => {
  for (const code of ['PGRST202', '42883', '42P01']) {
    const api = route({ rpcError: { code, message: 'Missing schema object' } })
    for (const response of [await api.GET(request()), await api.POST(request(commit))]) {
      assert.equal(response.status, 503)
      assert.equal(response.headers.get('cache-control'), 'private, no-store')
      assert.deepEqual(await response.json(), {
        code: 'MIGRATION_REQUIRED',
        error: 'Apply 20261031010000_tailor_replica.sql before using Tailor Floor',
      })
    }
  }
})
test('unconfigured service never falls back to local persistence', async () => {
  const saved = process.env.SUPABASE_SERVICE_ROLE_KEY
  delete process.env.SUPABASE_SERVICE_ROLE_KEY
  try {
    const api = route()
    assert.equal((await api.GET(request())).status, 503)
    assert.equal(api.calls.length, 0)
  } finally { process.env.SUPABASE_SERVICE_ROLE_KEY = saved }
})
test('unexpected exceptions are logged and exposed only as service-unavailable errors', async () => {
  const original = console.error
  const errors = []
  console.error = (...args) => errors.push(args)
  try {
    const response = await route({ rpcThrow: new Error('secret connection information') }).POST(request(commit))
    assert.equal(response.status, 503)
    assert.equal((await response.json()).code, 'SERVICE_UNAVAILABLE')
    assert.equal(errors.length, 1)
  } finally { console.error = original }
})
