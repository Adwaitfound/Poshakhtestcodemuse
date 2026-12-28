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
const unitId = randomUUID()
const request = (store = 'fc', body) => new NextRequest(`http://localhost/api/inventory/price-guidance?storeId=${store}&unitId=${unitId}`,
  body ? { method: 'POST', body: JSON.stringify(body) } : undefined)

test('guidance requires authentication, respects store access and exposes only active advice to staff', async () => {
  let session = { role: 'fc', teamRole: 'staff', storeId: 'fc', name: 'Fixture' }
  let guidance = { price: 250, expires_at: '2099-01-01T00:00:00Z', active: true, revision: 1, updated_at: '2026-01-01' }
  let setupMissing = false
  let unit = { id: unitId, location_type: 'fc', status: 'available', current_quantity: 1 }
  let writes = 0
  const admin = {
    from(table) {
      const query = { select: () => query, eq: () => query, maybeSingle: async () => table === 'inventory_units'
        ? { data: unit, error: null } : { data: guidance, error: setupMissing ? { message: 'missing' } : null } }
      return query
    },
    rpc: async () => { writes++; return { data: guidance, error: null } },
  }
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync('src/app/api/inventory/price-guidance/route.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  new Function('require', 'module', 'exports', code)(name => name === '@/lib/team-server'
    ? { teamRequestContext: async () => session ? { session, admin } : { response: fail('Sign in', 401) },
      isOfflineAdmin: value => ['owner', 'admin'].includes(value.role), teamFail: fail } : appModule(name) || require(name), module, module.exports)
  const api = module.exports
  assert.deepEqual((await (await api.GET(request())).json()).guidance, { price: 250, expiresAt: guidance.expires_at })
  assert.equal((await api.GET(request('br'))).status, 403)
  assert.equal((await api.POST(request('fc', {}))).status, 403)
  guidance = { ...guidance, expires_at: '2020-01-01T00:00:00Z' }
  assert.equal((await (await api.GET(request())).json()).guidance, null)
  unit = { ...unit, location_type: 'br' }
  assert.equal((await api.GET(request())).status, 404)
  unit = { ...unit, location_type: 'fc' }
  setupMissing = true
  assert.equal((await api.GET(request())).status, 503)
  session = null
  assert.equal((await api.GET(request())).status, 401)
  session = { role: 'owner', name: 'Fixture' }
  assert.equal((await api.POST(request('fc', { action: 'set', requestId: randomUUID(), unitId, expectedRevision: 0, price: -1, expiresAt: '2099-01-01' }))).status, 400)
  assert.equal(writes, 0)
  const valid = { action: 'set', requestId: randomUUID(), unitId, expectedRevision: 0, price: 250, expiresAt: '2027-01-01' }
  assert.equal((await api.POST(request('fc', valid))).status, 200)
  assert.equal(writes, 1)
})
