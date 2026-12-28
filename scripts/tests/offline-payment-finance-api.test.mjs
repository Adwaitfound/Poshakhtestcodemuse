import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createRequire } from 'node:module'
import { readFileSync } from 'node:fs'
import { randomUUID } from 'node:crypto'
import ts from 'typescript'
import { appModule } from './app-module.mjs'
const require = createRequire(import.meta.url)
const { NextRequest, NextResponse } = require('next/server')
const fail = (error, status = 400) => NextResponse.json({ error }, { status })
function route(session, rpc) {
  const compiled = ts.transpileModule(readFileSync('src/app/api/fc/finance/route.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => name === '@/lib/team-server'
    ? { teamRequestContext: async () => session ? { session, admin: { rpc } } : { response: fail('Sign in', 401) },
      isOfflineAdmin: session => ['owner', 'admin'].includes(session.role), teamFail: fail }
    : appModule(name) || require(name), module, module.exports)
  return module.exports
}
const req = (body, query = '?storeId=fc&start=2026-11-01&end=2026-11-04') => new NextRequest(`http://localhost/api/fc/finance${query}`,
  body === undefined ? undefined : { method: 'POST', body: JSON.stringify(body) })
test('finance report and writes enforce active session, money permissions and store access before RPC', async () => {
  let calls = 0
  const rpc = async () => { calls++; return { data: { receipts: [] }, error: null } }
  assert.equal((await route(null, rpc).GET(req())).status, 401)
  assert.equal((await route({ role: 'fc', teamRole: 'staff', teamMemberId: 'staff', storeId: 'fc' }, rpc).GET(req())).status, 403)
  assert.equal((await route({ role: 'staff' }, rpc).POST(req({}))).status, 403)
  assert.equal(calls, 0)
  const owner = route({ role: 'owner', name: 'Owner' }, rpc)
  assert.equal((await owner.GET(req())).status, 200)
  assert.equal((await owner.GET(req(undefined, '?storeId=online&start=2026-11-01&end=2026-11-04'))).status, 403)
  assert.equal((await owner.GET(req(undefined, '?storeId=fc&start=bad&end=2026-11-04'))).status, 400)
  const papori = route({ role: 'fc', teamRole: 'staff', teamMemberId: '7cfe271b-386f-4b45-bcc7-87ea567d7010', storeId: 'both' }, rpc)
  for (const store of ['fc', 'br']) assert.equal((await papori.GET(req(undefined, `?storeId=${store}&start=2026-11-01&end=2026-11-04`))).status, 200)
  assert.equal((await papori.GET(req(undefined, '?storeId=online&start=2026-11-01&end=2026-11-04'))).status, 403)
  assert.equal((await papori.POST(req({}))).status, 403)
  for (const teamMemberId of ['414fba42-63f8-4e75-a430-8e2d560459db', '7e00f447-4a98-49fd-a0d0-da8519068584']) {
    assert.equal((await route({ role: 'fc', teamRole: 'staff', teamMemberId, storeId: 'br' }, rpc).GET(req(undefined, '?storeId=br&start=2026-11-01&end=2026-11-04'))).status, 403)
  }
})
test('finance writes reject malformed settlement inputs and propagate RPC conflict/setup failures explicitly', async () => {
  const calls = []
  const api = route({ role: 'owner', name: 'Owner' }, async (name, body) => { calls.push({ name, body }); return { data: { ok: true }, error: null } })
  const body = { action: 'settle', requestId: randomUUID(), storeId: 'fc', paymentMode: 'UPI', grossAmount: 100, bankAmount: 98,
    settledDate: '2026-01-01', reference: 'BANK-1', notes: '' }
  for (const patch of [{ paymentMode: 'Cash' }, { bankAmount: 101 }, { grossAmount: '100' }, { settledDate: 'bad' }, { reference: '' }]) {
    assert.equal((await api.POST(req({ ...body, ...patch }))).status, 400)
  }
  assert.equal(calls.length, 0)
  assert.equal((await api.POST(req(body))).status, 200)
  assert.equal(calls[0].name, 'manage_offline_payment_finance')
  const broken = route({ role: 'owner', name: 'Owner' }, async () => ({ data: null, error: { code: 'PGRST202', message: 'Missing' } }))
  const response = await broken.GET(req())
  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /migration/)
})
