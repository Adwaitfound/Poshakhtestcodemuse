import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const { NextRequest, NextResponse } = require('next/server')
function load(path, overrides = {}) {
  const module = { exports: {} }
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}
const request = (path, body) => new NextRequest(`http://localhost${path}`, {
  ...(body ? { method: 'POST', body: JSON.stringify(body), headers: { 'Content-Type': 'application/json' } } : {}),
})
function environment(context) {
  for (const [key, value] of Object.entries({
    NEXT_PUBLIC_SUPABASE_URL: 'https://test.invalid', SUPABASE_SERVICE_ROLE_KEY: 'test-service', POSHAKH_SESSION_SECRET: 'retirement-test-only',
  })) {
    const old = process.env[key]
    process.env[key] = value
    context.after(() => old === undefined ? delete process.env[key] : process.env[key] = old)
  }
}
test('signed legacy franchise sessions are invalid and middleware clears their cookie', async context => {
  environment(context)
  const auth = load('src/lib/server-auth.ts')
  const middleware = load('src/middleware.ts').middleware
  for (const role of ['franchise', 'Franchise', 'admin', 'fc', 'staff']) {
    const response = NextResponse.json({})
    auth.setSessionCookie(response, { name: 'Test', role })
    const cookie = response.cookies.get('poshakh-session').value
    const req = new NextRequest('http://localhost/api/auth/session', { headers: { cookie: `poshakh-session=${cookie}` } })
    if (role.toLowerCase() === 'franchise') {
      assert.equal(auth.getSessionUser(req), null)
      const denied = await middleware(req)
      assert.equal(denied.status, 403)
      assert.equal(denied.cookies.get('poshakh-session').value, '')
      const page = await middleware(new NextRequest('http://localhost/', { headers: { cookie: `poshakh-session=${cookie}` } }))
      assert.equal(page.status, 307)
    } else assert.equal(auth.getSessionUser(req).role, role)
  }
})
test('login never looks up franchise keys, requires a PIN and rejects retired app-user roles', async context => {
  environment(context)
  const tables = [], cookies = []
  let user = { name: 'Test', role: 'admin', pin: '1234' }
  const route = load('src/app/api/auth/login/route.ts', {
    '@supabase/supabase-js': { createClient: () => ({ from(table) {
      tables.push(table)
      const query = { select: () => query, eq: () => query, maybeSingle: async () => ({ data: user, error: null }) }
      return query
    } }) },
    '@/lib/server-auth': { setSessionCookie: (_, value) => cookies.push(value) },
  })
  assert.equal((await route.POST(request('/api/auth/login', { name: 'Franchise_Test' }))).status, 401)
  assert.deepEqual(tables, [])
  assert.equal((await route.POST(request('/api/auth/login', { name: 'Test', pin: '1234' }))).status, 200)
  user = { ...user, role: 'franchise' }
  assert.equal((await route.POST(request('/api/auth/login', { name: 'Test', pin: '1234' }))).status, 403)
  assert.deepEqual(tables, ['app_users', 'app_users'])
  assert.equal(cookies.length, 1)
})
test('stock APIs reject franchise destinations, legacy users and archived source units without RPC writes', async context => {
  environment(context)
  let role = 'admin', archived = false, lookupFailed = false, writes = 0
  const admin = {
    from: () => {
      const query = { select: () => query, in: () => query, eq: async () => ({ data: archived ? [{ barcode: 'legacy' }] : [], error: lookupFailed ? { message: 'unavailable' } : null }) }
      return query
    },
    rpc: async () => { writes++; return { data: [], error: null } },
  }
  const overrides = {
    '@supabase/supabase-js': { createClient: () => admin },
    '@/lib/server-auth': { getSessionUser: () => ({ name: 'Test', role }) },
  }
  const operations = load('src/app/api/inventory/operations/route.ts', overrides)
  const labels = load('src/app/api/inventory/units/bulk-register/route.ts', overrides)
  const body = { operationId: '00000000-0000-4000-8000-000000008800', action: 'send', barcodes: ['legacy'], locationType: 'franchise' }
  assert.equal((await operations.POST(request('/api/inventory/operations', body))).status, 410)
  assert.equal((await labels.POST(request('/api/inventory/units/bulk-register', { labels: [{ barcode: 'legacy', productId: 'p', itemName: 'Product', locationType: 'franchise' }] }))).status, 410)
  archived = true
  for (const action of ['send', 'receive', 'return', 'inspect', 'deduct', 'rack_in', 'rack_out', 'correct_size']) {
    assert.equal((await operations.POST(request('/api/inventory/operations', { ...body, action, locationType: 'fc' }))).status, 410)
  }
  archived = false
  lookupFailed = true
  assert.equal((await operations.POST(request('/api/inventory/operations', { ...body, locationType: 'fc' }))).status, 503)
  assert.equal(writes, 0)
  lookupFailed = false
  assert.equal((await operations.POST(request('/api/inventory/operations', { ...body, locationType: 'fc' }))).status, 200)
  assert.equal(writes, 1)
  role = 'franchise'
  assert.equal((await operations.POST(request('/api/inventory/operations', body))).status, 403)
  assert.equal(writes, 1)
})
test('franchise navigation, forms and dedicated components/routes are absent', () => {
  for (const file of ['src/app/page.tsx', 'src/components/LoginScreen.tsx', 'src/app/scan/page.tsx']) {
    assert.doesNotMatch(readFileSync(file, 'utf8'), /franchise/i)
  }
  for (const file of ['src/components/franchise/FranchiseStore.tsx', 'src/components/fc/FCFranchiseHub.tsx', 'src/app/api/inventory/franchise-bill/route.ts', 'src/app/api/inventory/franchises/route.ts']) assert.equal(existsSync(file), false)
  const login = load('src/components/LoginScreen.tsx', { '@/context/AuthProvider': { useAuth: () => ({ login() {} }) } }).default
  const html = require('react-dom/server').renderToStaticMarkup(require('react').createElement(login))
  assert.match(html, /Name or Username/)
  assert.match(html, /type="password"[^>]*required/)
})
test('archived stock displays history without offering stock actions or invoice links', () => {
  const react = require('react')
  const Component = load('src/components/StockScanResult.tsx', {
    react: { ...react, useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect: () => {}, useRef: current => ({ current }) },
    '@/lib/utils': { SIZE_ORDER: [] },
    '@/lib/create-uuid': { createUuid: () => 'unused' },
    '@/lib/scan-sale-handoff': {},
    './PhysicalLabelsModal': { default: () => null }, './ScanThumb': { default: () => null },
    './InvoicePicker': { default: () => null },
  }).default
  const html = require('react-dom/server').renderToStaticMarkup(react.createElement(Component, {
    productId: 'old', unit: { barcode: 'HISTORICAL', location_type: 'franchise', status: 'available', item_name: 'Historical item', unit_type: 'outfit' }, onClose() {},
  }))
  assert.match(html, /Archived stock: historical details only/)
  assert.doesNotMatch(html, /aria-label="Stock action"|Sell at|Confirm stock action/)
})
