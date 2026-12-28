import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(file, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('require', 'module', 'exports', code)(name => name in overrides ? overrides[name] : require(name), module, module.exports)
  return module.exports
}
const helper = load('src/lib/bank-statement.ts', { '@/lib/october-reconciliation': load('src/lib/october-reconciliation.ts') })
const grid = [
  ['ACCOUNT NUMBER', '12345678901'],
  ['Transaction Date', 'Value Date', 'Particulars', 'Cheque No.', 'Debit', 'Credit', 'Balance'],
  ['01-Oct-2026', '01-Oct-2026', 'Test credit', null, null, 200, 300],
  ['02-Oct-2026', '02-Oct-2026', 'Test debit', null, 25.1, null, 274.9],
  [null, 'Total', null, null, 25.1, 200],
]
// Minimal archive directory; Excel decoding is mocked independently of archive validation.
function archive() {
  const bytes = Buffer.alloc(98)
  bytes.writeUInt32LE(0x04034b50, 0)
  bytes.writeUInt32LE(0x02014b50, 30)
  bytes.writeUInt32LE(0x06054b50, 76)
  bytes.writeUInt16LE(1, 84); bytes.writeUInt16LE(1, 86)
  bytes.writeUInt32LE(46, 88); bytes.writeUInt32LE(30, 92)
  return bytes
}
function fixture() {
  const rows = Array.from({ length: 500 }, (_, i) => ({ txn_date: '2026-10-01', particulars: `Unrelated-${i}`, debit: 0, credit: 1, balance: null }))
  rows.push({ ...helper.parseBankStatement(grid).rows[0], category: 'Owner Capital', is_owner_capital: true })
  const state = { user: { name: 'Test Admin', role: 'admin' }, reads: 0, writes: 0, rows, failRead: false, failWrite: false }
  const route = load('src/app/api/finance/import-xlsx/route.ts', {
    '@/lib/server-auth': { getSessionUser: () => state.user }, '@/lib/bank-statement': helper,
    'read-excel-file/node': { readSheet: async () => grid },
    '@supabase/supabase-js': { createClient: () => ({ from: table => {
      assert.equal(table, 'bank_transactions')
      const builder = {
        select() { return this }, eq() { return this }, gte() { return this }, lte() { return this }, order() { return this },
        async range(start, end) { state.reads++; return { data: rows.slice(start, end + 1), error: state.failRead ? { code: 'TEST' } : null } },
        async upsert(payload, options) {
          assert.equal(options.ignoreDuplicates, true)
          assert.equal(options.count, 'exact')
          state.writes++
          if (state.failWrite) return { count: null, error: { code: 'TEST' } }
          for (const row of payload) {
            assert.equal(row.is_revenue, false); assert.equal(row.category, null)
            assert.equal(row.is_owner_capital, false); assert.equal(row.source, 'idfc-xlsx')
            rows.push(row)
          }
          return { count: payload.length, error: null }
        },
      }
      return builder
    } }) },
  })
  return { state, route }
}
async function request(route, mode = 'preview', token, bytes = archive(), extraHeaders = {}) {
  const form = new FormData()
  form.append('file', new Blob([bytes]), 'statement.xlsx'); form.append('mode', mode)
  if (token) form.append('previewToken', token)
  const env = { ...process.env }
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'synthetic-test-secret'
  try {
    return await route.POST(new (require('next/server').NextRequest)('https://test.invalid/api/finance/import-xlsx', { method: 'POST', body: form, headers: extraHeaders }))
  } finally { process.env = env }
}
test('anonymous/staff and cross-origin requests cannot read or import bank statements', async () => {
  const { state, route } = fixture()
  state.user = null
  assert.equal((await request(route)).status, 401)
  state.user = { name: 'Staff', role: 'staff' }
  assert.equal((await request(route)).status, 403)
  state.user = { name: 'Admin', role: 'admin' }
  assert.equal((await request(route, 'preview', undefined, archive(), { origin: 'https://other.invalid' })).status, 403)
  assert.equal(state.reads, 0); assert.equal(state.writes, 0)
})
test('preview pages all existing rows, confirms one atomic insert and repeated preview shows no new rows', async () => {
  const { state, route } = fixture()
  const first = await request(route)
  assert.equal(first.status, 200)
  const preview = await first.json()
  assert.equal(preview.newCount, 1); assert.equal(preview.duplicates, 1)
  assert.equal(state.reads, 2); assert.equal(state.writes, 0)
  const commit = await request(route, 'import', preview.previewToken)
  assert.equal(commit.status, 200)
  assert.deepEqual({ ...await commit.json(), account: undefined, message: undefined }, { imported: 1, skipped: 1, total: 2, account: undefined, message: undefined })
  assert.equal(state.writes, 1)
  assert.equal(state.rows[500].category, 'Owner Capital')
  assert.equal((await (await request(route)).json()).newCount, 0)
  const retry = await (await request(route, 'import', preview.previewToken)).json()
  assert.equal(retry.imported, 0); assert.equal(retry.skipped, 2); assert.equal(state.writes, 1)
})
test('missing/tampered/expired preview and changed files cannot confirm an import', async () => {
  const { state, route } = fixture()
  assert.equal((await request(route, 'import')).status, 400)
  const preview = await (await request(route)).json()
  assert.equal((await request(route, 'import', preview.previewToken + 'x')).status, 400)
  const altered = archive(); altered[4] = 1
  assert.equal((await request(route, 'import', preview.previewToken, altered)).status, 400)
  const now = Date.now
  Date.now = () => now() + 16 * 60 * 1000
  try { assert.equal((await request(route, 'import', preview.previewToken)).status, 400) }
  finally { Date.now = now }
  assert.equal(state.writes, 0)
})
test('duplicate read failures and atomic insert errors are explicit failures, not successful imports', async () => {
  const { state, route } = fixture()
  state.failRead = true
  assert.equal((await request(route)).status, 503)
  assert.equal(state.writes, 0)
  state.failRead = false
  const preview = await (await request(route)).json()
  state.failWrite = true
  assert.equal((await request(route, 'import', preview.previewToken)).status, 503)
  assert.equal(state.rows.length, 501)
})
test('malformed archives and oversized expansion are rejected before Excel parsing/database reads', async () => {
  const { state, route } = fixture()
  assert.equal((await request(route, 'preview', undefined, Buffer.from('not excel'))).status, 400)
  const oversized = archive(); oversized.writeUInt32LE(13 * 1024 * 1024, 54)
  assert.equal((await request(route, 'preview', undefined, oversized)).status, 400)
  assert.equal(state.reads, 0)
})
test('planned spending excludes unreviewed Excel cash movements instead of treating them as expenses', async () => {
  const originalFetch = global.fetch
  const meta = process.env.META_ACCESS_TOKEN
  process.env.META_ACCESS_TOKEN = ''
  try {
    const route = load('src/app/api/finance/planned-vs-actual/route.ts', { '@/lib/bank-statement': helper })
    global.fetch = async url => {
      if (String(url).includes('finance_plans?')) return new Response('[]')
      if (String(url).includes('production_batches?')) return new Response('[]')
      assert.match(String(url), /bank_transactions\?/)
      assert.match(String(url), /particulars,source/)
      return Response.json([
        { source: 'idfc-xlsx', category: null, debit: 1000, credit: 0 },
        { source: 'idfc-xlsx', category: 'Marketing', debit: 50, credit: 0 },
      ])
    }
    const response = await route.GET(new (require('next/server').NextRequest)('https://test.invalid/api/finance/planned-vs-actual?month=2026-10-01'))
    assert.equal(response.status, 200)
    const result = await response.json()
    assert.equal(result.totalSpend, 50)
    assert.equal(result.unreviewedBankRows, 1)
  } finally {
    global.fetch = originalFetch
    if (meta === undefined) delete process.env.META_ACCESS_TOKEN
    else process.env.META_ACCESS_TOKEN = meta
  }
})
