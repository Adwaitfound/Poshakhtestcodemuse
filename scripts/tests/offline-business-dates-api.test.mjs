import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function api(kind = 'checkout', user = { name: 'Owner', role: 'owner' }) {
  const calls = []
  const client = {
    rpc: async (name, args) => { calls.push({ name, args }); return { data: { orderDate: '2024-02-29', paymentReceipts: [] }, error: null } },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { storeId: 'fc', unifiedCheckout: false }, error: null }) }) }) }),
  }
  const compiled = ts.transpileModule(readFileSync(`src/app/api/fc/${kind}/route.ts`, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  const keys = ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY']
  const previous = keys.map(key => process.env[key])
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  try {
    new Function('require', 'module', 'exports', compiled)(name => {
      if (name === '@supabase/supabase-js') return { createClient: () => client }
      if (name === '@/lib/server-auth') return { getSessionUser: () => user }
      if (name === '@/lib/team-auth') return {
        activeTeamSession: async () => ({ session: user, error: null }),
        teamDiscountSelection: value => value, logTeamActivity: async () => {},
      }
      return appModule(name) || require(name)
    }, module, module.exports)
  } finally {
    keys.forEach((key, index) => { if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index] })
  }
  return { ...module.exports, calls }
}
const request = body => ({ text: async () => JSON.stringify(body), json: async () => body, headers: { get: () => null } })
const checkoutBody = extra => ({ requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc', customerName: 'Test',
  phone: '', paymentMode: 'Cash', advancePaid: 0, items: [], customerJobs: [], ...extra })
const correctionBody = extra => ({ action: 'edit', requestId: randomUUID(), orderId: randomUUID(), expectedRevision: 1,
  reason: 'Correct date', customerName: 'Test', phone: '', items: [], garments: [], physicallyReturnedLineIds: [],
  refundConfirmed: false, ...extra })
const invalidDates = ['2026-02-29', '2026-04-31', '0000-01-01', '2026-13-01', '2026-01-00', '2026-1-01', 'NaN', '', null, 123, {}]

test('checkout API validates real business dates and forwards them unchanged for creation and owner correction', async () => {
  const route = api()
  assert.equal((await route.POST(request(checkoutBody({ orderDate: '2024-02-29' })))).status, 200)
  assert.equal(route.calls[0].name, 'unified_offline_checkout')
  assert.equal(route.calls[0].args.p_request.orderDate, '2024-02-29')
  assert.equal((await route.PATCH(request(correctionBody({ orderDate: '2024-02-29' })))).status, 200)
  assert.equal(route.calls[1].name, 'edit_unified_offline_order')
  assert.equal(route.calls[1].args.p_request.orderDate, '2024-02-29')
  for (const orderDate of invalidDates) {
    assert.equal((await route.POST(request(checkoutBody({ orderDate })))).status, 400)
    assert.equal((await route.PATCH(request(correctionBody({ orderDate })))).status, 400)
  }
  assert.equal(route.calls.length, 2)
  assert.equal((await api('checkout', null).POST(request(checkoutBody({ orderDate: '2024-02-29' })))).status, 401)
  assert.equal((await api('checkout', { name: 'Staff', role: 'staff' }).PATCH(request(correctionBody({ orderDate: '2024-02-29' })))).status, 403)
  assert.equal((await route.PATCH(request({ ...correctionBody({ orderDate: '2024-02-29' }), action: 'payment', advancePaid: 100, paymentMode: 'Cash' }))).status, 403)
})

test('legacy API admits orderDate only for creation or administrator editing, not collection workflow', async () => {
  const route = api('orders')
  const body = { action: 'edit', requestId: randomUUID(), orderId: randomUUID(), expectedRevision: 'revision', updates: { orderDate: '2024-02-29' } }
  assert.equal((await route.POST(request(body))).status, 200)
  assert.equal(route.calls[0].name, 'save_offline_order')
  assert.equal(route.calls[0].args.p_updates.orderDate, '2024-02-29')
  for (const orderDate of invalidDates) assert.equal((await route.POST(request({ ...body, updates: { orderDate } }))).status, 400)
  assert.equal((await route.POST(request({ ...body, action: 'workflow' }))).status, 403)
  assert.equal((await api('orders', { name: 'Staff', role: 'staff' }).POST(request(body))).status, 403)
  assert.equal((await api('orders', null).POST(request(body))).status, 401)
  assert.equal(route.calls.length, 1)
})

test('only administrators can cancel legacy and unified bills, while the manager can still edit', async () => {
  const profiles = [
    { name: 'Manager', role: 'fc', teamRole: 'manager', storeId: 'br', teamMemberId: 'm1' },
    { name: 'Store employee', role: 'fc', teamRole: 'staff', storeId: 'fc', teamMemberId: 's1' },
    { name: 'Papori', role: 'fc', teamRole: 'staff', storeId: 'both', teamMemberId: '7cfe271b-386f-4b45-bcc7-87ea567d7010' },
    { name: 'Staff', role: 'staff' }, { name: 'Employee', role: 'employee' },
  ]
  const legacy = { action: 'cancel', requestId: randomUUID(), orderId: randomUUID(), updates: { reason: 'Test', stockReturned: true, refundConfirmed: true } }
  const unified = { action: 'cancel', requestId: randomUUID(), orderId: randomUUID(), expectedRevision: 1, reason: 'Test', stockReturned: false, refundConfirmed: true }
  for (const profile of profiles) {
    const orders = api('orders', profile), checkout = api('checkout', profile)
    assert.equal((await orders.POST(request(legacy))).status, 403)
    assert.equal((await checkout.PATCH(request(unified))).status, 403)
    assert.equal(orders.calls.length, 0)
    assert.equal(checkout.calls.length, 0)
  }
  const orders = api('orders'), checkout = api('checkout')
  assert.equal((await orders.POST(request(legacy))).status, 200)
  assert.equal((await checkout.PATCH(request(unified))).status, 200)
  assert.equal(orders.calls[0].name, 'cancel_offline_order')
  assert.equal(checkout.calls[0].name, 'update_unified_offline_order_quality')
  const managerOrders = api('orders', profiles[0])
  const edit = { action: 'edit', requestId: randomUUID(), orderId: randomUUID(), updates: { notes: 'Updated' } }
  assert.equal((await managerOrders.POST(request(edit))).status, 200)
  assert.equal(managerOrders.calls[0].name, 'save_offline_order')
  const paporiOrders = api('orders', profiles[2])
  assert.equal((await paporiOrders.POST(request(edit))).status, 200)
  assert.equal(paporiOrders.calls[0].args.p_role, 'admin')
  const paporiCheckout = api('checkout', profiles[2])
  assert.equal((await paporiCheckout.PATCH(request(correctionBody({})))).status, 200)
  assert.equal(paporiCheckout.calls[0].args.p_role, 'admin')
})
