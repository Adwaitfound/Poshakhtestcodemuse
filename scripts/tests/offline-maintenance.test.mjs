import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(file, overrides = {}, source = readFileSync(file, 'utf8')) {
  const module = { exports: {} }
  const code = ts.transpileModule(source, { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText
  new Function('require', 'module', 'exports', code)(name => {
    if (name in overrides) return overrides[name]
    return appModule(name) || require(name)
  }, module, module.exports)
  return module.exports
}
const maintenanceFile = 'src/lib/offline-maintenance.ts'
const maintenanceSource = readFileSync(maintenanceFile, 'utf8')
const pausedHelper = load(maintenanceFile, {}, maintenanceSource.replace('MASTER_OFFLINE_PAUSED: boolean = false', 'MASTER_OFFLINE_PAUSED: boolean = true'))
const { NextRequest, NextResponse } = require('next/server')
const paths = [
  '/api/fc/readymade', '/api/fc/readymade?atStore=fc&fabrics=1',
  '/api/fc/readymade?image=x&storeId=br', '/api/fc/readymade?orderId=bill',
  '/api/fc/checkout', '/api/fc/orders', '/api/fc/profit', '/api/fc/checkout-drafts',
  '/api/team/approvals', '/api/team/cash-counts', '/api/team/members',
  '/api/inventory/incoming?store=br', '/api/inventory/fabric-selling?storeId=fc',
]
test('dedicated offline requests stop before handler access, with an explicit uncached maintenance response', async () => {
  const middleware = load('src/middleware.ts', { '@/lib/offline-maintenance': pausedHelper }).middleware
  for (const path of paths) {
    const response = await middleware(new NextRequest(`https://test.invalid${path}`))
    assert.equal(response.status, 503, path)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const value = await response.json()
    assert.equal(value.code, 'MASTER_OFFLINE_PAUSED')
    assert.match(value.error, /Saved data is preserved/)
  }
  const response = await middleware(new NextRequest('https://test.invalid/api/fc/readymade?image=x', { method: 'POST' }))
  assert.equal(response.status, 503)
})

test('online catalogue photos, SKU tools, inventory, FBA and Shopify are not paused', async () => {
  const middleware = load('src/middleware.ts', { '@/lib/offline-maintenance': pausedHelper }).middleware
  for (const path of [
    '/', '/scan', '/api/auth/login', '/api/auth/logout', '/api/auth/session',
    '/api/fc/readymade?image=online-product', '/api/fc/readymade?image=fabric&kind=fabric',
    '/api/online-sku-master/catalogue', '/api/inventory/operations',
    '/api/inventory/fabric-selling?storeId=online', '/api/barcode/lookup?barcode=x',
    '/api/shopify/webhook', '/api/fba/orders',
  ]) {
    const response = await middleware(new NextRequest(`https://test.invalid${path}`))
    assert.equal(response.headers.get('x-middleware-next'), '1', path)
  }
})

test('signed offline-only sessions cannot bypass the lock through shared APIs; auth stays available', async context => {
  const old = process.env.POSHAKH_SESSION_SECRET
  process.env.POSHAKH_SESSION_SECRET = 'maintenance-test-only'
  context.after(() => old === undefined ? delete process.env.POSHAKH_SESSION_SECRET : process.env.POSHAKH_SESSION_SECRET = old)
  const auth = load('src/lib/server-auth.ts')
  const middleware = load('src/middleware.ts', { '@/lib/offline-maintenance': pausedHelper }).middleware
  for (const role of ['fc', 'admin', 'owner', 'staff']) {
    const cookieResponse = NextResponse.json({})
    auth.setSessionCookie(cookieResponse, { name: 'Test', role })
    const headers = { cookie: `poshakh-session=${cookieResponse.cookies.get('poshakh-session').value}` }
    for (const path of ['/api/inventory/operations', '/api/fc/readymade?image=x', '/api/barcode/lookup?barcode=x']) {
      const response = await middleware(new NextRequest(`https://test.invalid${path}`, { headers }))
      assert.equal(response.status, role === 'fc' ? 503 : 200, `${role}: ${path}`)
    }
    const response = await middleware(new NextRequest('https://test.invalid/api/auth/logout', { headers }))
    assert.equal(response.headers.get('x-middleware-next'), '1')
  }
})

test('one switch restores the original request routing', async () => {
  const file = 'src/lib/offline-maintenance.ts'
  const enabled = load(file)
  assert.equal(enabled.MASTER_OFFLINE_PAUSED, false)
  for (const path of paths) {
    const url = new URL(path, 'https://test.invalid')
    assert.equal(enabled.offlineRequestPaused(url.pathname, 'GET', url.searchParams, 'fc'), false)
  }
  const middleware = load('src/middleware.ts', { '@/lib/offline-maintenance': enabled }).middleware
  assert.equal((await middleware(new NextRequest('https://test.invalid/api/fc/readymade'))).headers.get('x-middleware-next'), '1')
})

function uiFixture(context, profile, savedMode = 'poshakhfc') {
  const localStorage = { getItem: key => key === 'poshakh-store-mode' ? savedMode : null, setItem: (key, value) => writes.push([key, value]) }
  const writes = [], effects = []
  for (const [name, value] of Object.entries({ window: { location: { search: '' } }, localStorage })) {
    const before = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    context.after(() => before ? Object.defineProperty(globalThis, name, before) : delete globalThis[name])
  }
  const react = require('react')
  const hooks = { ...react, useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}],
    useRef: current => ({ current }), useMemo: fn => fn(), useCallback: fn => fn,
    useEffect: fn => { effects.push(fn) } }
  const auth = { useAuth: () => ({ userProfile: profile, logout() {}, isTransitioning: false, loading: false }) }
  const unexpected = () => { throw new Error('Paused workspace attempted database or network work') }
  const overrides = {
    '@/lib/offline-maintenance': pausedHelper,
    react: hooks, '@/context/AuthProvider': auth, '@/lib/supabase': { supabase: { from: unexpected, channel: unexpected } },
    '@/context/NotificationProvider': { useNotification: () => ({ notify: {} }) },
    '@/lib/utils': { FABRICS_TABLE: 'fabrics', ORDERS_TABLE: 'production_orders', isOwner: () => false, SIZE_ORDER: [] },
    '@/lib/barcodeParser': {}, '@/lib/scan-sale-handoff': {}, '@/lib/offline-stock-export': {},
  }
  const source = readFileSync('src/app/page.tsx', 'utf8')
  for (const [, name] of source.matchAll(/from '(@\/components\/[^']+)'/g)) {
    if (name !== '@/components/OfflineMaintenance') overrides[name] = { default: () => null }
  }
  return { effects, writes, overrides }
}

test('saved admin offline preference and offline staff/managers show maintenance without database loads or subscriptions', context => {
  for (const profile of [{ role: 'admin' }, { role: 'fc' }, { role: 'fc', teamRole: 'manager', storeId: 'br' }]) {
    const fixture = uiFixture(context, profile)
    const Page = load('src/app/page.tsx', fixture.overrides).default
    const tree = Page()
    assert.equal(tree.type, appModule('@/components/OfflineMaintenance').default)
    for (const effect of fixture.effects) effect()
    if (profile.role === 'admin') {
      assert.equal(typeof tree.props.onExit, 'function')
      tree.props.onExit()
      assert.deepEqual(fixture.writes, [['poshakh-store-mode', 'readymade']])
    } else assert.equal(tree.props.onExit, undefined)
  }
})

test('defensive OfflineStore wrapper never invokes active hooks, loads or subscriptions while paused', context => {
  const fixture = uiFixture(context, { role: 'fc' })
  const source = readFileSync('src/components/OfflineStore.tsx', 'utf8')
  for (const [, name] of source.matchAll(/from '(\.\/[^']+)'/g)) {
    if (name !== './OfflineMaintenance') fixture.overrides[name] = { default: () => { throw new Error('Offline child rendered') } }
  }
  const Component = load('src/components/OfflineStore.tsx', fixture.overrides).default
  const tree = Component({ userProfile: { role: 'fc' } })
  assert.equal(tree.type, appModule('./OfflineMaintenance').default)
  assert.equal(fixture.effects.length, 0)
  const enabled = load('src/components/OfflineStore.tsx', {
    ...fixture.overrides, '@/lib/offline-maintenance': { MASTER_OFFLINE_PAUSED: false },
  }).default({})
  assert.equal(enabled.type.name, 'ActiveOfflineStore')
})

test('maintenance notice preserves data and both scanner entry points gate offline sale handoffs', () => {
  const react = require('react')
  const html = require('react-dom/server').renderToStaticMarkup(react.createElement(appModule('@/components/OfflineMaintenance').default, { onExit() {}, onLogout() {} }))
  assert.match(html, /Saved data is preserved/)
  assert.match(html, /Go to Readymade/)
  assert.match(html, /Sign out/)
  for (const file of ['src/app/scan/page.tsx', 'src/components/StockScanResult.tsx']) {
    const source = readFileSync(file, 'utf8')
    assert.match(source, /if \(MASTER_OFFLINE_PAUSED\) \{ setError\(OFFLINE_MAINTENANCE_MESSAGE\); return \}/)
    assert.match(source, /!MASTER_OFFLINE_PAUSED/)
  }
})
