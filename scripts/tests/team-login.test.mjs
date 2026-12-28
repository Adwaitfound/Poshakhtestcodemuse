import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { createHmac } from 'node:crypto'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)

test('deployment includes the session API while excluding root-local session exports', () => {
  const excluded = require('ignore')().add(readFileSync('.vercelignore', 'utf8'))
  assert.equal(excluded.ignores('src/app/api/auth/session/route.ts'), false)
  assert.equal(excluded.ignores('session/export.json'), true)
  assert.equal(excluded.ignores('session files/export.json'), true)
})

function load(path, overrides) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  new Function('require', 'module', 'exports', code)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  return module.exports
}
const json = (body, options = {}) => ({ body, status: options.status || 200 })
const manager = { id: 'manager-id', username: 'manager.br', display_name: 'Manager', role: 'manager', store_id: 'br', password_hash: 'test-hash', active: true }

function loginFixture({ linked = true, active = true } = {}) {
  const cookies = [], reads = []
  const db = { from(table) {
    let field, value
    const query = {
      select(columns) { reads.push([table, columns]); return query },
      eq(key, match) { field = key; value = match; return query },
      async maybeSingle() {
        if (table === 'app_users') return { data: value === 'Legacy staff' ? { name: 'Legacy staff', role: 'staff', pin: 'old-pin', team_member_id: linked ? manager.id : null } : null }
        return { data: (field === 'id' && value === manager.id || field === 'username' && value === manager.username) ? { ...manager, active } : null }
      },
      update() { return query },
      then(resolve) { return Promise.resolve({ error: null }).then(resolve) },
    }
    return query
  } }
  const route = load('src/app/api/auth/login/route.ts', {
    '@supabase/supabase-js': { createClient: () => db },
    'next/server': { NextResponse: { json } },
    '@/lib/server-auth': { setSessionCookie: (_, user) => cookies.push(user) },
    '@/lib/team-auth': { normalizeUsername: value => value.toLowerCase(), verifyPassword: async (password, hash) => password === 'team-password' && hash === 'test-hash', logTeamActivity: async () => {} },
  })

  return { route, cookies, reads, signIn: (name, pin) => route.POST({ json: async () => ({ name, pin }) }) }
}

test('Papori middleware allows the store broker but blocks Online and Tailor Floor', async context => {
  const before = process.env.POSHAKH_SESSION_SECRET
  process.env.POSHAKH_SESSION_SECRET = 'test-secret'
  context.after(() => before === undefined ? delete process.env.POSHAKH_SESSION_SECRET : process.env.POSHAKH_SESSION_SECRET = before)
  const { middleware } = load('src/middleware.ts', {
    'next/server': { NextResponse: { json, next: () => ({ allowed: true }) } },
    '@/lib/offline-maintenance': { offlineRequestPaused: () => false },
  })

  const payload = Buffer.from(JSON.stringify({ role: 'fc', teamRole: 'staff', storeId: 'both', teamMemberId: '7cfe271b-386f-4b45-bcc7-87ea567d7010', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')
  const signature = createHmac('sha256', 'test-secret').update(payload).digest('base64url')
  const request = (path, method = 'GET') => ({ method, cookies: { get: () => ({ value: `${payload}.${signature}` }) }, nextUrl: new URL(`https://test.invalid${path}`) })
  for (const path of ['/api/operations/data', '/api/fc/checkout', '/api/fc/order-media/01234567-89ab-cdef-0123-456789abcdef', '/api/inventory/operations', '/api/fc/finance', '/api/fc/profit']) assert.equal((await middleware(request(path))).allowed, true)
  for (const path of ['/api/fc/finance', '/api/fc/profit']) assert.equal((await middleware(request(path, 'POST'))).status, 403)
  for (const path of ['/api/online-sku-master', '/api/online-sku-master/catalogue', '/api/readymade/tailor/tasks', '/readymade/tailor']) assert.equal((await middleware(request(path))).status, 403)
})

test('BR employees reach billing and the scoped broker but not finance; Sayali cannot reach Tailor Floor', async context => {
  const before = process.env.POSHAKH_SESSION_SECRET
  process.env.POSHAKH_SESSION_SECRET = 'test-secret'
  context.after(() => before === undefined ? delete process.env.POSHAKH_SESSION_SECRET : process.env.POSHAKH_SESSION_SECRET = before)
  const { middleware } = load('src/middleware.ts', {
    'next/server': { NextResponse: { json, next: () => ({ allowed: true }) } },
    '@/lib/offline-maintenance': { offlineRequestPaused: () => false },
  })
  for (const teamMemberId of ['414fba42-63f8-4e75-a430-8e2d560459db', '7e00f447-4a98-49fd-a0d0-da8519068584']) {
    const payload = Buffer.from(JSON.stringify({ role: 'fc', teamRole: 'staff', storeId: 'br', teamMemberId, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')
    const signature = createHmac('sha256', 'test-secret').update(payload).digest('base64url')
    const request = path => ({ method: 'GET', cookies: { get: () => ({ value: `${payload}.${signature}` }) }, nextUrl: new URL(`https://test.invalid${path}`) })
    for (const path of ['/api/operations/data', '/api/fc/checkout', '/api/fc/customers', '/api/fc/tailors', '/api/fc/order-media/01234567-89ab-cdef-0123-456789abcdef']) assert.equal((await middleware(request(path))).allowed, true)
    for (const path of ['/api/fc/finance', '/api/fc/profit', '/api/online-sku-master']) assert.equal((await middleware(request(path))).status, 403)
    if (teamMemberId === '7e00f447-4a98-49fd-a0d0-da8519068584') assert.equal((await middleware(request('/api/readymade/tailor/tasks'))).status, 403)
  }
})

test('linked legacy name and canonical team username use the same password and manager identity', async () => {
  const fixture = loginFixture()
  const byName = await fixture.signIn('Legacy staff', 'team-password')
  const byUsername = await fixture.signIn(manager.username, 'team-password')
  assert.equal(byName.status, 200)
  assert.deepEqual(byName.body.user, byUsername.body.user)
  assert.equal(byName.body.user.role, 'fc')
  assert.equal(byName.body.user.teamRole, 'manager')
  assert.equal(byName.body.user.teamMemberId, manager.id)
  assert.equal(byName.body.user.storeId, 'br')
  assert.deepEqual(fixture.cookies, [byName.body.user, byName.body.user])
  assert.ok(!JSON.stringify(byName.body).includes('test-hash'))
})

test('linked accounts reject the old PIN and never fall back to legacy staff permissions', async () => {
  const fixture = loginFixture()
  assert.equal((await fixture.signIn('Legacy staff', 'old-pin')).status, 401)
  assert.equal((await fixture.signIn('Legacy staff', '')).status, 401)
  assert.equal((await loginFixture({ active: false }).signIn('Legacy staff', 'team-password')).status, 401)
  assert.equal(fixture.cookies.length, 0)
  const legacy = await loginFixture({ linked: false }).signIn('Legacy staff', 'old-pin')
  assert.equal(legacy.status, 200)
  assert.deepEqual(legacy.body.user, { name: 'Legacy staff', role: 'staff' })
})

test('team middleware admits staff workflows but still blocks finance and admin endpoints', async context => {
  const before = process.env.POSHAKH_SESSION_SECRET
  process.env.POSHAKH_SESSION_SECRET = 'test-secret'
  context.after(() => before === undefined ? delete process.env.POSHAKH_SESSION_SECRET : process.env.POSHAKH_SESSION_SECRET = before)
  const { middleware } = load('src/middleware.ts', {
    'next/server': { NextResponse: { json, next: () => ({ allowed: true }) } },
    '@/lib/offline-maintenance': { offlineRequestPaused: () => false },
  })

  test('verified manager middleware permits operational routes but denies unreviewed and financial endpoints', async context => {
    const previous = process.env.POSHAKH_SESSION_SECRET
    process.env.POSHAKH_SESSION_SECRET = 'test-secret'
    context.after(() => previous === undefined ? delete process.env.POSHAKH_SESSION_SECRET : process.env.POSHAKH_SESSION_SECRET = previous)
    const { middleware } = load('src/middleware.ts', {
      'next/server': { NextResponse: { json, next: () => ({ allowed: true }) } },
      '@/lib/offline-maintenance': { offlineRequestPaused: () => false },
    })
    const payload = Buffer.from(JSON.stringify({ role: 'fc', teamRole: 'manager', storeId: 'br', teamMemberId: 'm1', exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')
    const signature = createHmac('sha256', 'test-secret').update(payload).digest('base64url')
    const request = path => ({ method: 'GET', cookies: { get: () => ({ value: `${payload}.${signature}` }) }, nextUrl: new URL(`https://test.invalid${path}`) })
    for (const path of ['/api/operations/data', '/api/online-sku-master', '/api/fc/checkout']) assert.equal((await middleware(request(path))).allowed, true)
    for (const path of ['/api/finance', '/api/fc/profit', '/api/team', '/api/inventory/overview']) assert.equal((await middleware(request(path))).status, 403)
  })
  const paths = ['/api/fc/customers', '/api/fc/drafts', '/api/fc/tailoring', '/api/fc/tailors', '/api/fc/tailoring-stock', '/api/fc/measurement-book', '/api/fc/stock-groups', '/api/fc/discounts/sarees', '/api/inventory/product-types', '/api/inventory/fabric-selling']
  for (const profile of [{ teamRole: 'manager', storeId: 'br' }, { teamRole: 'staff', storeId: 'both' }, { teamRole: 'staff', storeId: 'br' }]) {
    const payload = Buffer.from(JSON.stringify({ role: 'fc', ...profile, exp: Math.floor(Date.now() / 1000) + 3600 })).toString('base64url')
    const signature = createHmac('sha256', 'test-secret').update(payload).digest('base64url')
    const request = path => ({ method: 'GET', cookies: { get: () => ({ value: `${payload}.${signature}` }) }, nextUrl: new URL(`https://test.invalid${path}`) })
    for (const path of paths) assert.equal((await middleware(request(path))).allowed, true, `${profile.teamRole}: ${path}`)
    for (const path of ['/api/fc/finance', '/api/fc/profit', '/api/team', '/api/ads/campaigns']) assert.equal((await middleware(request(path))).status, 403, path)
    const catalogue = await middleware(request('/api/online-sku-master/catalogue'))
    assert.equal(catalogue.allowed === true, profile.teamRole === 'manager')
  }
})

function sessionFixture(appUser) {
  Object.assign(process.env, { POSHAKH_SESSION_SECRET: 'test-session-secret', NEXT_PUBLIC_SUPABASE_URL: 'https://test.supabase.co', SUPABASE_SERVICE_ROLE_KEY: 'service-key' })
  const json = (body, options = {}) => {
    const cookies = []
    return { body, status: options.status || 200, cookies: { set: (...args) => cookies.push(args) }, setCookies: cookies }
  }
  const serverAuth = load('src/lib/server-auth.ts', {})
  const db = { from: () => { const q = { select: () => q, eq: () => q, maybeSingle: async () => ({ data: appUser, error: null }) }; return q } }
  const route = load('src/app/api/auth/session/route.ts', {
    '@supabase/supabase-js': { createClient: () => db },
    'next/server': { NextResponse: { json } },
    '@/lib/server-auth': serverAuth,
    '@/lib/team-auth': { activeTeamSession: async (_, session) => ({ session }) },
  })
  const cookieFor = (user, ageSeconds) => {
    const now = Math.floor(Date.now() / 1000) - ageSeconds
    const payload = Buffer.from(JSON.stringify({ ...user, iat: now, exp: now + serverAuth.SESSION_TTL_SECONDS })).toString('base64url')
    return `${payload}.${createHmac('sha256', 'test-session-secret').update(payload).digest('base64url')}`
  }
  const request = value => ({ cookies: { get: () => ({ value }) } })
  return { route, cookieFor, request }
}

test('remembered admin login lasts 30 days and is renewed on use after 12 hours', async () => {
  const { route, cookieFor, request } = sessionFixture({ name: 'Adwait', role: 'admin', team_member_id: null })
  const fresh = await route.GET(request(cookieFor({ name: 'Adwait', role: 'admin' }, 60)))
  assert.equal(fresh.status, 200)
  assert.equal(fresh.setCookies.length, 0)
  const old = await route.GET(request(cookieFor({ name: 'Adwait', role: 'admin' }, 20 * 24 * 60 * 60)))
  assert.equal(old.status, 200)
  assert.equal(old.setCookies.length, 1)
  assert.equal(old.setCookies[0][2].maxAge, 30 * 24 * 60 * 60)
  assert.equal(old.setCookies[0][2].httpOnly, true)
})

test('remembered admin login is not renewed once the account is removed', async () => {
  const { route, cookieFor, request } = sessionFixture(null)
  const response = await route.GET(request(cookieFor({ name: 'Adwait', role: 'admin' }, 20 * 24 * 60 * 60)))
  assert.equal(response.status, 401)
  assert.equal(response.setCookies[0][1], '')
})
