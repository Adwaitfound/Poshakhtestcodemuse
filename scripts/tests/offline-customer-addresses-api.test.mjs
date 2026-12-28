import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function api(user = { name: 'Owner', role: 'owner' }, splitReady = true) {
  const calls = []
  const client = {
    rpc: async (name, args) => { calls.push({ name, args }); return ['checkout_split_payment_ready', 'saved_order_split_payment_ready'].includes(name)
      ? { data: splitReady, error: splitReady ? null : { code: 'PGRST202' } }
      : { data: { address: args.p_request.address }, error: null } },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { storeId: 'br' }, error: null }) }) }) }),
  }
  const compiled = ts.transpileModule(readFileSync('src/app/api/fc/checkout/route.ts', 'utf8'), {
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
const request = body => ({ text: async () => JSON.stringify(body), headers: { get: () => null } })
const createBody = extra => ({ requestId: randomUUID(), orderId: randomUUID(), storeId: 'fc',
  customerName: 'Test', phone: '', paymentMode: 'Cash', advancePaid: 0, items: [], customerJobs: [], ...extra })
const editBody = extra => ({ action: 'edit', requestId: randomUUID(), orderId: randomUUID(), expectedRevision: 1,
  reason: 'Correct address', customerName: 'Test', customerId: '', phone: '', items: [], garments: [],
  physicallyReturnedLineIds: [], refundConfirmed: false, ...extra })

test('API create/edit forwards exact optional/empty/Unicode addresses without inventing an omitted field', async () => {
  const route = api()
  for (const extra of [{}, { address: '' }, { address: "O'Brien\nपुणे" }, { address: 'a'.repeat(1000) }, { address: '😀'.repeat(500) }]) {
    for (const [method, body, rpc] of [['POST', createBody(extra), 'unified_offline_checkout'], ['PATCH', editBody(extra), 'edit_unified_offline_order']]) {
      const response = await route[method](request(body))
      assert.equal(response.status, 200)
      assert.equal(response.headers.get('Cache-Control'), 'private, no-store')
      const call = route.calls.at(-1)
      assert.equal(call.name, rpc)
      assert.deepEqual(call.args.p_request, body)
      assert.equal(Object.hasOwn(call.args.p_request, 'address'), Object.hasOwn(extra, 'address'))
      assert.equal((await response.json()).order.address, extra.address)
    }
  }
})

test('API rejects invalid addresses before RPC for both create and edit', async () => {
  const route = api()
  for (const address of [null, 42, true, {}, [], 'a'.repeat(1001), '😀'.repeat(501)]) {
    for (const [method, body] of [['POST', createBody({ address })], ['PATCH', editBody({ address })]]) {
      const response = await route[method](request(body))
      assert.equal(response.status, 400)
      assert.match((await response.json()).error, /Address must be a string of at most 1000 characters/)
    }
  }
  assert.equal(route.calls.length, 0)
})

test('API retains authentication, owner edit and store authorization; other mutations cannot change address', async () => {
  assert.equal((await api(null).POST(request(createBody({ address: 'Test' })))).status, 401)
  const staff = api({ name: 'Staff', role: 'staff' })
  assert.equal((await staff.PATCH(request(editBody({ address: 'Test' })))).status, 403)
  assert.equal(staff.calls.length, 0)
  const storeStaff = api({ name: 'Staff', role: 'fc', teamRole: 'staff', storeId: 'fc' })
  assert.equal((await storeStaff.POST(request(createBody({ storeId: 'br', address: 'Test' })))).status, 403)
  assert.equal(storeStaff.calls.length, 0)
  const route = api()
  for (const action of ['payment', 'fulfillment', 'cancel', 'send_to_tailor']) {
    assert.equal((await route.PATCH(request(editBody({ action, address: 'Test' })))).status, 403)
  }
  assert.equal(route.calls.length, 0)
})

test('Naina and Sayali can create BR bills but not FC bills or cancel orders', async () => {
  for (const teamMemberId of ['414fba42-63f8-4e75-a430-8e2d560459db', '7e00f447-4a98-49fd-a0d0-da8519068584']) {
    const route = api({ name: 'BR staff', role: 'fc', teamRole: 'staff', storeId: 'br', teamMemberId })
    assert.equal((await route.POST(request(createBody({ storeId: 'br' })))).status, 200)
    assert.equal((await route.POST(request(createBody({ storeId: 'fc' })))).status, 403)
    assert.equal((await route.PATCH(request(editBody({ action: 'cancel' })))).status, 403)
    assert.equal(route.calls.length, 1)
  }
})

test('split checkout fails closed before creating a bill until database support is installed', async () => {
  const body = createBody({ paymentMode: 'Mixed', advancePaid: 10,
    paymentParts: [{ paymentMode: 'Cash', amount: 5 }, { paymentMode: 'UPI', amount: 5 }] })
  const pending = api(undefined, false)
  const response = await pending.POST(request(body))
  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /Split payment setup is not ready/)
  assert.deepEqual(pending.calls.map(call => call.name), ['checkout_split_payment_ready'])
  const ready = api()
  assert.equal((await ready.POST(request(body))).status, 200)
  assert.deepEqual(ready.calls.map(call => call.name), ['checkout_split_payment_ready', 'unified_offline_checkout'])
  assert.deepEqual(ready.calls[1].args.p_request.paymentParts, body.paymentParts)
})

test('saved order payment fails closed until database support is installed', async () => {
  const body = editBody({ paymentMode: 'Mixed', paymentNow: 10,
    paymentParts: [{ paymentMode: 'Cash', amount: 5 }, { paymentMode: 'UPI', amount: 5 }] })
  const pending = api(undefined, false)
  const response = await pending.PATCH(request(body))
  assert.equal(response.status, 503)
  assert.match((await response.json()).error, /No order was changed/)
  assert.deepEqual(pending.calls.map(call => call.name), ['saved_order_split_payment_ready'])
  const ready = api()
  assert.equal((await ready.PATCH(request(body))).status, 200)
  assert.deepEqual(ready.calls.map(call => call.name), ['saved_order_split_payment_ready', 'edit_unified_offline_order'])
  assert.deepEqual(ready.calls[1].args.p_request, body)
})

test('payment correction requires administrator confirmation and forwards the selected receipt', async () => {
  const body = { action: 'correct_payment', requestId: randomUUID(), orderId: randomUUID(), expectedRevision: 1,
    receiptIndex: 0, reason: 'Wrong amount', mistakeConfirmed: true }
  const staff = api({ name: 'Staff', role: 'staff' })
  assert.equal((await staff.PATCH(request(body))).status, 403)
  assert.equal(staff.calls.length, 0)
  const owner = api()
  assert.equal((await owner.PATCH(request({ ...body, mistakeConfirmed: false }))).status, 400)
  assert.equal(owner.calls.length, 0)
  assert.equal((await owner.PATCH(request(body))).status, 200)
  assert.equal(owner.calls[0].name, 'correct_unified_payment_entry')
  assert.deepEqual(owner.calls[0].args.p_request, body)
})
