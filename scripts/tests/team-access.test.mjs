import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => {
    if (name in overrides) return overrides[name]
    const shared = appModule(name)
    if (shared) return shared
    if (name.startsWith('@/')) throw new Error(`Unmocked import ${name}`)
    return require(name)
  }, module, module.exports)
  return module.exports
}

const access = load('src/lib/team-access.ts')
const auth = load('src/lib/team-auth.ts', { '@/lib/team-access': access })
const admin = { role: 'admin', name: 'Owner' }
const manager = { role: 'fc', teamRole: 'manager', storeId: 'br', teamMemberId: 'm1', name: 'Mona' }
const brStaff = { role: 'fc', teamRole: 'staff', storeId: 'br', teamMemberId: 's1', name: 'Sita' }
const fcStaff = { role: 'fc', teamRole: 'staff', storeId: 'fc', teamMemberId: 's2', name: 'Fia' }
const papori = { role: 'fc', teamRole: 'staff', storeId: 'both', teamMemberId: '7cfe271b-386f-4b45-bcc7-87ea567d7010', name: 'Papori' }
const naina = { ...brStaff, teamMemberId: '414fba42-63f8-4e75-a430-8e2d560459db', name: 'Naina' }
const sayali = { ...brStaff, teamMemberId: access.SAYALI_TEAM_MEMBER_ID, name: 'Sayali' }

test('Naina can bill BR customers; Sayali has BR operations without finance or cancellation', () => {
  const billing = access.offlineAccess(naina), lead = access.offlineAccess(sayali)
  for (const key of ['canSeeMoney', 'canBrowseCustomers', 'canManualDiscount']) assert.equal(billing[key], true, key)
  for (const key of ['canSeeRevenue', 'canViewStoreFinance', 'canSeeCosts', 'canCancel', 'canEditOrders']) assert.equal(billing[key], false, key)
  for (const key of ['canSeeMoney', 'canBrowseCustomers', 'canEditOrders']) assert.equal(lead[key], true, key)
  for (const key of ['canSeeRevenue', 'canViewStoreFinance', 'canSeeCosts', 'canCancel', 'canApprove', 'canManagePrices', 'canManageDiscounts']) assert.equal(lead[key], false, key)
  for (const profile of [naina, sayali]) {
    assert.equal(access.offlineAccess(profile).lockedStore, 'br')
    assert.deepEqual(access.teamStockStores(profile), ['br'])
    assert.equal(access.canUseTeamStore(profile, 'fc'), false)
    assert.equal(access.usesOfflineDataBroker(profile), true)
  }
  assert.equal(access.isBrStoreLead({ ...sayali, storeId: 'both' }), false)
  assert.equal(access.isBrBillingStaff({ ...naina, teamMemberId: 'other' }), false)
})

test('Papori has FC/BR operations access without broader manager privileges', async () => {
  const permissions = access.offlineAccess(papori)
  for (const key of ['canSeeMoney', 'canBrowseCustomers', 'canManagePrices', 'canEditOrders', 'canManualDiscount']) assert.equal(permissions[key], true, key)
  for (const key of ['canSeeRevenue', 'canViewStoreFinance']) assert.equal(permissions[key], true, key)
  for (const key of ['canSeeCosts', 'canCancel', 'canApprove', 'canRecordCash', 'canManageDiscounts', 'canManageTeam', 'canUseReadymades', 'stockReceiptNeedsApproval']) assert.equal(permissions[key], false, key)
  assert.equal(permissions.manualDiscountLimit, null)
  assert.equal(access.isOperationsManager(papori), false)
  assert.equal(access.canManageOperations(papori), false)
  assert.equal(access.canManageOfflineOperations(papori), true)
  assert.deepEqual(access.teamStockStores(papori), ['fc', 'br'])
  for (const store of ['online', 'fba']) assert.equal(access.canUseTeamStore(papori, store), false)
  assert.equal(access.isOfflineStoreLead({ ...papori, name: 'Renamed' }), true)
  for (const changed of [{ teamMemberId: 'other' }, { storeId: 'br' }, { teamRole: 'manager' }, { role: 'staff' }]) {
    assert.equal(access.isOfflineStoreLead({ ...papori, ...changed }), false)
  }
  const member = { id: papori.teamMemberId, role: 'staff', store_id: 'both', active: true }
  const db = row => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) })
  assert.ok((await auth.activeTeamSession(db(member), papori)).session)
  assert.equal((await auth.activeTeamSession(db({ ...member, active: false }), papori)).session, null)
  assert.equal((await auth.activeTeamSession(db({ ...member, store_id: 'br' }), papori)).session, null)
})

test('roles map to the agreed Master Offline capabilities', () => {
  const a = access.offlineAccess(admin), m = access.offlineAccess(manager), s = access.offlineAccess(brStaff)
  assert.equal(a.canSeeMoney, true); assert.equal(a.canCancel, true); assert.equal(a.canManageTeam, true); assert.equal(a.lockedStore, null)
  assert.equal(m.canSeeMoney, true); assert.equal(m.canSeeRevenue, false); assert.equal(m.canSeeCosts, false); assert.equal(m.canCancel, false); assert.equal(m.canEditOrders, true); assert.equal(m.canManageTeam, false)
  assert.equal(m.canApprove, false); assert.equal(m.canRecordCash, false); assert.equal(m.canManageDiscounts, false); assert.equal(m.canManualDiscount, true); assert.equal(m.canUseReadymades, true); assert.equal(m.lockedStore, null)
  assert.equal(m.stockReceiptNeedsApproval, false)
  assert.equal(m.manualDiscountLimit, null)
  assert.equal(access.isOperationsManager({ ...manager, name: 'Renamed' }), true)
  assert.equal(access.isOperationsManager({ ...manager, teamMemberId: undefined }), false)
  assert.equal(access.isOperationsManager({ ...manager, storeId: 'both' }), false)
  assert.equal(s.canApprove, false); assert.equal(s.canManualDiscount, true); assert.equal(s.stockReceiptNeedsApproval, true); assert.equal(s.canRecordCash, true)
  assert.deepEqual(s.manualDiscountLimit, access.MANAGER_DISCOUNT_LIMIT)
  assert.equal(access.offlineAccess(fcStaff).lockedStore, 'fc')
  // A legacy shared FC login is not a team account and keeps its old behaviour.
  assert.equal(access.offlineAccess({ role: 'fc' }).lockedStore, null)
  assert.equal(access.offlineAccess({ role: 'fc', teamRole: 'staff', storeId: 'online' }).teamRole, null)
})

test('staff and manager navigation excludes customer browsing and extra financial tabs, including forced customer views', () => {
  const React = require('react')
  const source = readFileSync('src/components/OfflineStore.tsx', 'utf8')
  const ast = ts.createSourceFile('store.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const states = []
  const collect = node => {
    if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.initializer
      && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(ast) === 'useState') states.push(node.name.elements[0].getText(ast))
    ts.forEachChild(node, collect)
  }
  collect(ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'ActiveOfflineStore'))
  let index = 0, selectedTab = 'dashboard'
  const imports = ast.statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
  const panel = () => React.createElement('p', null, 'Customer directory mounted')
  const overrides = Object.fromEntries(imports.filter(name => !['react', 'lucide-react'].includes(name))
    .map(name => [name, { default: () => null }]))
  Object.assign(overrides, {
    react: { ...React, useEffect() {}, useRef: current => ({ current }), useMemo: create => create(),
      useState(initial) { const key = states[index++]; return [key === 'activeTab' ? selectedTab : key === 'loading' ? false : typeof initial === 'function' ? initial() : initial, () => {}] } },
    '@/lib/team-access': access, '@/context/AuthProvider': { useAuth: () => ({}) },
    '@/lib/offline-customer-names': load('src/lib/offline-customer-names.ts'),
    '@/lib/offline-maintenance': { MASTER_OFFLINE_PAUSED: false },
    './fc/FCCustomers': { default: panel },
  })
  const Store = load('src/components/OfflineStore.tsx', overrides).default
  const render = (profile, tab = 'dashboard') => {
    index = 0; selectedTab = tab
    const wrapper = Store({ userProfile: profile })
    return require('react-dom/server').renderToStaticMarkup(wrapper.type(wrapper.props))
  }
  for (const profile of [brStaff, fcStaff, { role: 'staff' }, { ...brStaff, storeId: 'both' }]) {
    const html = render(profile)
    assert.doesNotMatch(html, />Customers<|>Discounts<|>Finance<|>Prices</)
    assert.match(html, />Orders</)
    assert.match(html, />Stock</)
    assert.doesNotMatch(render(profile, 'customers'), /Customer directory mounted/)
    assert.equal(access.offlineAccess(profile).canSeeMoney, false)
  }
  assert.match(render(admin), />Customers</)
  assert.match(render(admin, 'customers'), /Customer directory mounted/)
  assert.match(render(manager), />Customers</)
  assert.match(render(manager), />Prices</)
  assert.doesNotMatch(render(manager), />Finance<|>Discounts<|>Approvals<|>My requests<|>Cash count</)
  assert.match(render(manager, 'customers'), /Customer directory mounted/)
  assert.doesNotMatch(render(manager, 'discounts'), /Discounts/)
  assert.match(render(papori), />Customers</)
  assert.match(render(papori), />Prices</)
  assert.match(render(papori), />Finance</)
  assert.doesNotMatch(render(papori), />Discounts<|>Approvals<|>My requests<|>Cash count</)
  assert.match(render(papori, 'customers'), /Customer directory mounted/)
  for (const profile of [naina, sayali]) {
    assert.match(render(profile), />Customers</)
    assert.doesNotMatch(render(profile), />Finance<|>Prices<|>Discounts</)
    assert.match(render(profile, 'customers'), /Customer directory mounted/)
  }
})

test('store dashboard hides aggregate revenue while retaining operational bill details', () => {
  const React = require('react')
  const Dashboard = load('src/components/fc/FCDashboard.tsx').default
  const order = { id: 'one', status: 'Taken', billKind: 'tailoring', customerName: 'Test customer', totalBill: 1000, balanceDue: 200, orderDate: new Date().toISOString().slice(0, 10) }
  const render = hideRevenue => require('react-dom/server').renderToStaticMarkup(React.createElement(Dashboard, { orders: [order], customers: [], hideRevenue }))
  assert.match(render(false), /This Month Revenue/)
  assert.doesNotMatch(render(true), /This Month Revenue|historical bill\(s\) have unverified payment dates/)
  assert.match(render(true), /Test customer/)
})

test('manager discount cap is the lower of 25% and Rs 2,000', () => {
  assert.equal(access.managerDiscountError(4000, { kind: 'percent', value: 25 }), '')
  assert.match(access.managerDiscountError(4000, { kind: 'percent', value: 26 }), /25%/)
  assert.equal(access.managerDiscountError(20000, { kind: 'fixed', value: 2000 }), '')
  assert.match(access.managerDiscountError(20000, { kind: 'fixed', value: 2001 }), /2,000/)
  assert.match(access.managerDiscountError(20000, { kind: 'percent', value: 11 }), /limited/)
  assert.equal(access.manualDiscountAmount(999.99, { kind: 'percent', value: 10 }), 100)
})

test('approval rights exclude the operations manager and staff', () => {
  const brReq = { store_id: 'br', requested_team_role: 'staff', requested_member_id: 's1' }
  assert.equal(access.canApproveRequest(manager, brReq), false)
  assert.equal(access.canApproveRequest(admin, brReq), true)
  assert.equal(access.canApproveRequest(brStaff, brReq), false)
  assert.equal(access.canApproveRequest(manager, { store_id: 'fc', requested_team_role: 'staff', requested_member_id: 's2' }), false)
  assert.equal(access.canApproveRequest(manager, { store_id: 'online', requested_team_role: 'manager', requested_member_id: 'm1' }), false)
  assert.equal(access.canApproveRequest(manager, { store_id: 'br', requested_team_role: 'staff', requested_member_id: 'm1' }), false)
  assert.equal(access.canApproveRequest(admin, { store_id: 'online', requested_team_role: 'manager', requested_member_id: 'm1' }), true)
})

test('operations manager can work across FC, BR, Online and FBA without changing staff scope', () => {
  assert.deepEqual(access.teamStockStores(manager), ['fc', 'br', 'online', 'fba'])
  for (const store of ['fc', 'br', 'online', 'fba']) assert.equal(access.canUseTeamStore(manager, store), true)
  assert.deepEqual(access.teamStockStores(fcStaff), ['fc'])
  assert.equal(access.teamStockStores(admin), null)
})
test('a staff account set to FC + BR can switch stores but stays staff', () => {
  const floater = { role: 'fc', teamRole: 'staff', storeId: 'both', teamMemberId: 's3', name: 'Ria' }
  const a = access.offlineAccess(floater)
  assert.equal(a.teamRole, 'staff'); assert.equal(a.lockedStore, null); assert.deepEqual(a.allowedStores, ['fc', 'br'])
  assert.equal(a.canSeeMoney, false); assert.equal(a.canManualDiscount, true); assert.equal(a.canApprove, false)
  assert.equal(access.canUseTeamStore(floater, 'fc'), true)
  assert.equal(access.canUseTeamStore(floater, 'br'), true)
  assert.equal(access.canUseTeamStore(floater, 'online'), false)
  assert.equal(access.canUseTeamStore(fcStaff, 'br'), false)
  assert.equal(access.canUseTeamStore(admin, 'br'), true)
  assert.deepEqual(access.teamStockStores(floater), ['fc', 'br'])
  assert.deepEqual(access.offlineAccess(fcStaff).allowedStores, ['fc'])
  assert.equal(access.teamStoreLabel('both'), 'FC or BR')
  // Only staff may span both stores; a manager with 'both' is not a valid team session.
  assert.equal(access.offlineAccess({ role: 'fc', teamRole: 'manager', storeId: 'both' }).teamRole, null)
  assert.equal(access.canApproveRequest(manager, { store_id: 'br', requested_team_role: 'staff', requested_member_id: 's3' }), false)
  assert.equal(access.canApproveRequest(manager, { store_id: 'fc', requested_team_role: 'staff', requested_member_id: 's3' }), false)
})

test('passwords are salted scrypt hashes and validated', async () => {
  const hash = await auth.hashPassword('tailor123')
  assert.match(hash, /^scrypt\$16384\$/)
  assert.notEqual(hash, await auth.hashPassword('tailor123'))
  assert.equal(await auth.verifyPassword('tailor123', hash), true)
  assert.equal(await auth.verifyPassword('tailor124', hash), false)
  assert.equal(await auth.verifyPassword('tailor123', '1234'), false)
  assert.match(auth.passwordProblem('12345'), /at least 6/)
  assert.match(auth.passwordProblem(' secret1'), /space/)
  assert.equal(auth.passwordProblem('secret1'), '')
  assert.equal(auth.normalizeUsername('  Priya.BR '), 'priya.br')
})

test('only the server adds bounded employee approval to manual discounts', () => {
  const forged = { code: 'SAVE', managerApproval: { by: 'x' }, manual: { kind: 'fixed', value: 100, reason: 'x' } }
  assert.deepEqual(auth.teamDiscountSelection(forged, brStaff).managerApproval, { by: 'Sita' })
  assert.deepEqual(auth.teamDiscountSelection(forged, fcStaff).managerApproval, { by: 'Fia' })
  assert.equal('managerApproval' in auth.teamDiscountSelection({ managerApproval: {}, code: 'SAVE' }, manager), false)
  assert.equal('managerApproval' in auth.teamDiscountSelection(forged, manager), false)
  assert.equal('managerApproval' in auth.teamDiscountSelection(forged, admin), false)
  assert.equal(auth.teamDiscountSelection(null, manager), null)
  for (const role of ['staff', 'employee', 'fc']) {
    const profile = { role, name: 'Employee' }
    assert.equal(access.offlineAccess(profile).canManualDiscount, true)
    assert.deepEqual(access.offlineAccess(profile).manualDiscountLimit, access.MANAGER_DISCOUNT_LIMIT)
    assert.deepEqual(auth.teamDiscountSelection(forged, profile).managerApproval, { by: 'Employee' })
  }
  assert.equal('managerApproval' in auth.teamDiscountSelection(forged, null), false)
  assert.equal('managerApproval' in auth.teamDiscountSelection(forged, { role: 'guest', name: 'Guest' }), false)
})

test('deactivated, moved or password-reset team sessions stop working', async () => {
  const member = { id: 's1', role: 'staff', store_id: 'br', active: true, password_changed_at: '2026-01-01T00:00:00Z' }
  const client = row => ({ from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: row, error: null }) }) }) }) })
  const iat = Math.floor(Date.parse('2026-01-02T00:00:00Z') / 1000)
  assert.ok((await auth.activeTeamSession(client(member), { ...brStaff, iat })).session)
  assert.equal((await auth.activeTeamSession(client({ ...member, active: false }), { ...brStaff, iat })).session, null)
  assert.equal((await auth.activeTeamSession(client({ ...member, store_id: 'fc' }), { ...brStaff, iat })).session, null)
  assert.equal((await auth.activeTeamSession(client({ ...member, password_changed_at: '2026-01-03T00:00:00Z' }), { ...brStaff, iat })).session, null)
  assert.equal((await auth.activeTeamSession(client(null), { ...brStaff, iat })).session, null)
  assert.equal((await auth.activeTeamSession(client(null), admin)).session, admin)
})

const json = (body, init = {}) => ({ body, status: init.status || 200 })
function approvalsRoute(session, rows, execute, products = []) {
  const log = []
  const db = {
    from(table) {
      const source = table === 'offline_approval_requests' ? rows : products
      const filters = []
      let patch = null
      let selection = ''
      const q = {
        select(fields) { selection = fields; return q }, order() { return q }, limit() { return q }, or() { return q }, range() { return q },
        eq(field, value) { filters.push([field, value]); return q },
        update(values) { patch = values; return q },
        match: () => source.filter(row => filters.every(([field, value]) => row[field] === value)),
        maybeSingle: async () => ({ data: q.match()[0] ? { ...q.match()[0] } : null, error: null }),
        then(resolve) {
          const hit = q.match()
          if (patch) hit.forEach(row => Object.assign(row, patch))
          return Promise.resolve({ data: hit.map(row => {
            if (selection?.includes('product_id:payload->>productId')) {
              const { payload, ...fields } = row
              return { ...fields, product_id: payload?.productId }
            }
            return { ...row }
          }), error: null }).then(resolve)
        },
      }
      return q
    },
  }
  const fail = (error, status = 400) => json({ error }, { status })
  return load('src/app/api/team/approvals/route.ts', {
    'next/server': { NextResponse: { json } },
    '@/lib/team-access': access,
    '@/lib/team-auth': { logTeamActivity: async (_, __, action) => log.push(action) },
    '@/lib/stock-receipt': { ...load('src/lib/stock-receipt.ts'), executeStockReceipt: execute, stockReceiptSummary: async (_, receipt) => `${receipt.productId}: ${receipt.quantity}` },
    '@/lib/team-server': {
      teamRequestContext: async () => ({ admin: db, session }), teamFail: fail,
      missingTeamSetup: () => false, isOfflineAdmin: s => ['admin', 'owner'].includes(s.role),
    },
  })
}
const request = body => ({ json: async () => body })

test('admin approval photos use authenticated store-specific links without exposing receipt costs in list data', async () => {
  const rows = ['fc', 'br', 'online'].map(store_id => ({ id: store_id, store_id, status: 'pending', requested_team_role: 'staff', requested_member_id: 's1',
    payload: { productId: 'photo & outfit', unitCost: 12345 } }))
  const never = async () => { throw new Error('Viewing photos must not post stock') }
  const read = search => ({ nextUrl: new URL(`https://poshakh.test/api/team/approvals${search}`) })
  const list = await approvalsRoute(admin, rows, never).GET(read(''))
  assert.equal(list.status, 200)
  for (const item of list.body.requests) {
    const url = new URL(item.imageUrl, 'https://poshakh.test')
    assert.equal(url.pathname, '/api/fc/readymade')
    assert.equal(url.searchParams.get('image'), 'photo & outfit')
    assert.equal(url.searchParams.get('storeId'), item.store_id === 'online' ? null : item.store_id)
    if (item.store_id === 'online') assert.equal(url.searchParams.get('kind'), 'fabric')
    assert.equal('payload' in item, false)
    assert.equal('product_id' in item, false)
  }
  const products = [{ id: 'photo & outfit', name: 'Submitted outfit', store_id: 'br' }, { id: 'replacement', name: 'Replacement', store_id: 'br' }]
  const editor = await approvalsRoute(admin, rows, never, products).GET(read('?id=br'))
  assert.equal(editor.status, 200)
  assert.deepEqual(editor.body.products.map(product => new URL(product.imageUrl, 'https://poshakh.test').searchParams.get('image')), ['photo & outfit', 'replacement'])
  const managerList = await approvalsRoute(manager, rows, never).GET(read(''))
  assert.equal(managerList.status, 403)
  assert.equal((await approvalsRoute(manager, rows, never, products).GET(read('?id=br'))).status, 403)
})

test('admin can enlarge approval photos and the editor preview follows the selected product without approving stock', async context => {
  const React = require('react')
  const source = readFileSync('src/components/fc/TeamPanels.tsx', 'utf8')
  const ast = ts.createSourceFile('panels.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const imports = ast.statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
  const Photo = () => null
  const panelState = [], editorState = []
  let state = panelState, cursor = 0
  const overrides = Object.fromEntries(imports.filter(name => !['react', 'lucide-react'].includes(name))
    .map(name => [name, { default: () => null }]))
  Object.assign(overrides, {
    react: { ...React, useEffect() {}, useCallback: fn => fn, useRef: current => ({ current }),
      useState(initial) { const i = cursor++, current = state; if (!(i in current)) current[i] = typeof initial === 'function' ? initial() : initial; return [current[i], value => { current[i] = typeof value === 'function' ? value(current[i]) : value }] } },
    './MaterialPhoto': { default: Photo },
  })
  const Panels = load('src/components/fc/TeamPanels.tsx', overrides)
  const requests = [{ id: 'approval', summary: 'Submitted outfit: add 1', store_id: 'br', requested_by: 'Staff', status: 'pending',
    canDecide: true, canEdit: true, imageUrl: '/api/fc/readymade?image=original&storeId=br' }]
  panelState[0] = requests; panelState[3] = false
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const render = () => { state = panelState; cursor = 0; return nodes(Panels.ApprovalsPanel({ canApprove: true })) }
  const original = global.fetch, calls = []
  context.after(() => { global.fetch = original })
  global.fetch = async (url, options) => {
    calls.push({ url, options })
    assert.equal(options?.method, undefined)
    return Response.json({ receipt: { productId: 'original', quantity: 1, locationType: 'br' },
      products: [{ id: 'original', name: 'Original outfit', imageUrl: requests[0].imageUrl },
        { id: 'replacement', name: 'Replacement outfit', imageUrl: '/api/fc/readymade?image=replacement&storeId=br' }] })
  }
  assert.equal(render().find(n => n.type === Photo).props.enlarge, true)
  render().find(n => n.type === 'button' && n.props.children === 'Edit & approve').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  const editor = render().find(n => n.type?.name === 'StockApprovalEditor')
  assert.ok(editor)
  const renderEditor = () => { state = editorState; cursor = 0; return nodes(editor.type(editor.props)) }
  assert.equal(renderEditor().find(n => n.type === Photo).props.src, requests[0].imageUrl)
  renderEditor().find(n => n.props?.['aria-label'] === 'Approval product').props.onChange({ target: { value: 'replacement' } })
  const changed = renderEditor().find(n => n.type === Photo)
  assert.equal(changed.props.src, '/api/fc/readymade?image=replacement&storeId=br')
  assert.equal(changed.props.name, 'Replacement outfit')
  assert.equal(changed.props.enlarge, true)
  assert.equal(calls.length, 1)
})

test('stock decisions keep the remaining list mounted during background refresh and ignore older reads', async context => {
  const React = require('react')
  const state = [], effects = [], refs = []
  let cursor = 0, refCursor = 0, changed = 0
  const overrides = {
    react: { ...React, useEffect: effect => effects.push(effect), useCallback: fn => fn,
      useRef(initial) { return refs[refCursor++] ||= { current: initial } },
      useState(initial) { const i = cursor++; if (!(i in state)) state[i] = typeof initial === 'function' ? initial() : initial; return [state[i], value => { state[i] = typeof value === 'function' ? value(state[i]) : value }] } },
    '../PhysicalLabelsModal': { default: () => null }, '../InvoicePicker': { default: () => null },
    './MaterialPhoto': { default: () => null }, '@/lib/read-polling': { createReadPollingPolicy() {} },
  }
  const { ApprovalsPanel } = load('src/components/fc/TeamPanels.tsx', overrides)
  const rows = ['one', 'two'].map(id => ({ id, summary: id, store_id: 'br', status: 'pending', canDecide: true }))
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const render = () => { cursor = 0; refCursor = 0; effects.length = 0; return nodes(ApprovalsPanel({ canApprove: true, onChanged: () => changed++ })) }
  const original = global.fetch
  context.after(() => { global.fetch = original })
  const pending = []
  global.fetch = (url, options) => new Promise(resolve => pending.push({ resolve, options }))
  render(); effects[0]()
  pending.shift().resolve(Response.json({ requests: rows }))
  await new Promise(resolve => setImmediate(resolve))
  render().find(n => n.props?.['aria-label'] === 'Refresh approvals').props.onClick()
  const stale = pending.shift()
  render().find(n => n.type === 'button' && n.props.children === 'Approve').props.onClick()
  const decision = pending.shift()
  assert.equal(decision.options.method, 'POST')
  assert.equal(render().filter(n => n.type === 'li').length, 2, 'pending save must not blank the list')
  decision.resolve(Response.json({ status: 'approved', units: [] }))
  await new Promise(resolve => setImmediate(resolve))
  const afterSave = render()
  assert.equal(afterSave.filter(n => n.type === 'li').length, 1, 'confirmed row disappears without waiting for GET')
  assert.equal(afterSave.find(n => n.type === 'button' && n.props.children === 'Approve').props.disabled, false)
  stale.resolve(Response.json({ requests: rows }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(render().filter(n => n.type === 'li').length, 1, 'old GET cannot restore approved row')
  pending.shift().resolve(Response.json({ error: 'Background read failed' }, { status: 502 }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(render().filter(n => n.type === 'li').length, 1)
  assert.ok(render().some(n => n.props?.role === 'alert' && n.props.children === 'Background read failed'))
  render().find(n => n.type === 'button' && n.props.children === 'Approve').props.onClick()
  pending.shift().resolve(Response.json({ error: 'Decision refused' }, { status: 409 }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(render().filter(n => n.type === 'li').length, 1, 'failed approval keeps pending request')
  assert.equal(changed, 1, 'only confirmed decisions refresh parent stock')
  render().find(n => n.type === 'button' && n.props.children === 'Reject').props.onClick()
  render().find(n => n.props?.['aria-label'] === 'Reason for rejecting').props.onChange({ target: { value: 'Wrong item' } })
  render().find(n => n.type === 'button' && n.props.children === 'Confirm reject').props.onClick()
  pending.shift().resolve(Response.json({ status: 'rejected' }))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(changed, 2, 'rejection must also refresh parent stock visibility')
  assert.equal(render().filter(n => n.type === 'li').length, 0)
  pending.shift().resolve(Response.json({ requests: [] }))
  await new Promise(resolve => setImmediate(resolve))
})

function visibilityClient({ products = [], approvals = [], units = [], failTable } = {}) {
  const calls = []
  return {
    calls,
    from(table) {
      const filters = []
      let first = 0, last = Infinity, selection = ''
      const q = {
        select(fields) { selection = fields; return q }, order() { return q },
        eq(field, value) { filters.push(row => row[field] === value); return q },
        in(field, values) { filters.push(row => values.includes(row[field])); return q },
        range(start, end) { first = start; last = end; return q },
        then(resolve) {
          calls.push({ table, first, last, selection })
          const source = table === 'fc_fabrics' ? products : table === 'offline_approval_requests' ? approvals : units
          return Promise.resolve({ data: source.filter(row => filters.every(filter => filter(row))).slice(first, last + 1),
            error: table === failTable ? { message: 'Database unavailable' } : null }).then(resolve)
        },
      }
      return q
    },
  }
}

test('only rejected empty team drafts disappear; approved, previously received and ordinary sold-out items remain', async () => {
  const { hiddenRejectedStockDrafts, stockDraftHasQuantity } = load('src/lib/stock-receipt.ts')
  const products = ['rejected', 'pending', 'approved', 'received', 'positive', 'metres', 'sizes', 'ordinary', 'other-store']
    .map(id => ({ id, store_id: id === 'other-store' ? 'fc' : 'br', 'data->>stockApprovalDraft': id === 'ordinary' ? undefined : 'true',
      quantity: id === 'positive' ? 1 : 0, stockMeters: id === 'metres' ? 2.5 : 0, sizeBreakdown: id === 'sizes' ? { M: 1 } : {} }))
  const approvals = products.map(item => ({ product_id: item.id, 'payload->>productId': item.id,
    store_id: item.store_id, status: item.id === 'pending' ? 'pending' : 'rejected' }))
  approvals.push({ product_id: 'approved', 'payload->>productId': 'approved', store_id: 'br', status: 'approved' })
  const client = visibilityClient({ products, approvals, units: [{ id: 'archived-unit', product_id: 'received', status: 'sold', current_quantity: 0 }] })
  assert.deepEqual(await hiddenRejectedStockDrafts(client, 'br'), ['rejected'])
  assert.ok(client.calls.every(call => !/image|cost|payload,/.test(call.selection)), 'visibility reads must not load photos or receipt costs')
  assert.equal(stockDraftHasQuantity({ quantity: '0', stockBreakdown: { M: 2 } }), true, 'freshly received stock overrides an older hide hint')
  const read = suffix => ({ nextUrl: new URL(`https://poshakh.test/api/team/approvals${suffix}`) })
  assert.equal((await approvalsRoute(fcStaff, [], async () => {}).GET(read('?hiddenStock=br'))).status, 403)
  assert.equal((await approvalsRoute(admin, [], async () => {}).GET(read('?hiddenStock=online'))).status, 400)
  assert.deepEqual((await approvalsRoute(manager, [], async () => {}).GET(read('?hiddenStock=br'))).body, { hiddenProductIds: [] })
  await assert.rejects(hiddenRejectedStockDrafts(visibilityClient({ products, approvals, failTable: 'inventory_units' }), 'br'), /Could not verify stock history/)
})

test('draft visibility paginates old approval decisions and processes more than one product batch', async () => {
  const { hiddenRejectedStockDrafts } = load('src/lib/stock-receipt.ts')
  const products = Array.from({ length: 101 }, (_, index) => ({ id: `draft-${index}`, store_id: 'br', 'data->>stockApprovalDraft': 'true', quantity: 0 }))
  const approvals = Array.from({ length: 500 }, () => ({ product_id: 'draft-0', 'payload->>productId': 'draft-0', store_id: 'br', status: 'rejected' }))
  approvals.push({ product_id: 'draft-0', 'payload->>productId': 'draft-0', store_id: 'br', status: 'approved' },
    { product_id: 'draft-100', 'payload->>productId': 'draft-100', store_id: 'br', status: 'rejected' })
  const client = visibilityClient({ products, approvals })
  assert.deepEqual(await hiddenRejectedStockDrafts(client, 'br'), ['draft-100'])
  assert.ok(client.calls.some(call => call.table === 'offline_approval_requests' && call.first === 500))
})

test('new catalogue items retain photos; only staff require approval drafts', async () => {
  const source = readFileSync('src/components/OfflineStore.tsx', 'utf8')
  const tree = ts.createSourceFile('store.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let initializer
  const visit = node => { if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'addFcFabric') initializer = node.initializer.getText(tree); ts.forEachChild(node, visit) }
  visit(tree)
  const compiled = ts.transpileModule(`export const run = ${initializer}`, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  for (const profile of [brStaff, manager, admin]) {
    let saved
    const module = { exports: {} }
    new Function('module', 'exports', 'createUuid', 'supabase', 'offlineStoreId', 'access', 'setFcFabrics', 'stockCache', compiled)(
      module, module.exports, () => 'draft', { from: () => ({ insert: async value => { saved = value; return { error: null } } }) },
      'br', access.offlineAccess(profile), () => {}, { current: new Map() },
    )
    assert.equal(await module.exports.run({ name: 'New outfit', quantity: 0, imageUrl: 'saved-photo' }), 'draft')
    assert.equal(saved.data.imageUrl, 'saved-photo')
    assert.equal(saved.data.stockApprovalDraft, profile === brStaff ? true : undefined)
  }
})

test('approving staff stock posts it once with the approver recorded; a second approval is refused', async () => {
  const rows = [{ id: 'r1', store_id: 'br', requested_team_role: 'staff', requested_member_id: 's1', requested_by: 'Sita', status: 'pending', summary: '3 x Kurta', payload: { productId: 'p1', invoiceId: 'old-invoice' } }]
  const calls = []
  const route = approvalsRoute(admin, rows, async (_, receipt, actor, role) => { calls.push({ receipt, actor, role }); return { units: [{ barcode: 'B1' }] } })
  const first = await route.POST(request({ id: 'r1', decision: 'approve' }))
  assert.equal(first.status, 200)
  assert.deepEqual(first.body, { status: 'approved', units: [{ barcode: 'B1' }] })
  assert.deepEqual(calls, [{ receipt: { productId: 'p1', invoiceId: 'old-invoice' }, actor: 'Sita (approved by Owner)', role: 'admin' }])
  assert.equal(rows[0].status, 'approved')
  const second = await route.POST(request({ id: 'r1', decision: 'approve' }))
  assert.equal(second.status, 409)
  assert.equal(calls.length, 1)
})

test('staff and manager cannot approve; admin rejections need a reason', async () => {
  const rows = [
    { id: 'r1', store_id: 'br', requested_team_role: 'staff', requested_member_id: 's1', requested_by: 'Sita', status: 'pending', payload: {} },
    { id: 'r2', store_id: 'fc', requested_team_role: 'staff', requested_member_id: 's2', requested_by: 'Fia', status: 'pending', payload: {} },
    { id: 'r3', store_id: 'online', requested_team_role: 'manager', requested_member_id: 'm1', requested_by: 'Mona', status: 'pending', payload: {} },
  ]
  const never = async () => { throw new Error('must not post stock') }
  assert.equal((await approvalsRoute(brStaff, rows, never).POST(request({ id: 'r1', decision: 'approve' }))).status, 403)
  assert.equal((await approvalsRoute(manager, rows, never).POST(request({ id: 'r2', decision: 'approve' }))).status, 403)
  assert.equal((await approvalsRoute(manager, rows, never).POST(request({ id: 'r3', decision: 'approve' }))).status, 403)
  assert.equal((await approvalsRoute(admin, rows, never).POST(request({ id: 'r1', decision: 'reject' }))).status, 400)
  const rejected = await approvalsRoute(admin, rows, never).POST(request({ id: 'r1', decision: 'reject', note: 'Wrong count' }))
  assert.deepEqual(rejected.body, { status: 'rejected' })
  assert.equal(rows[0].decision_note, 'Wrong count')
})

test('admin approval of Readymade stock posts with admin rights; failures return the request to pending', async () => {
  const rows = [{ id: 'r3', store_id: 'online', requested_team_role: 'manager', requested_member_id: 'm1', requested_by: 'Mona', status: 'pending', payload: {} }]
  const roles = []
  const failed = await approvalsRoute(admin, rows, async (_, __, ___, role) => { roles.push(role); return { error: 'Invoice closed', status: 409 } }).POST(request({ id: 'r3', decision: 'approve' }))
  assert.equal(failed.status, 409)
  assert.equal(rows[0].status, 'pending')
  assert.match(rows[0].decision_note, /Invoice closed/)
  const ok = await approvalsRoute(admin, rows, async (_, __, ___, role) => { roles.push(role); return { units: [] } }).POST(request({ id: 'r3', decision: 'approve' }))
  assert.equal(ok.status, 200)
  assert.deepEqual(roles, ['admin', 'admin'])
})

test('admin can approve invoice-free BR staff stock using the receipt RPC without an invoice', async () => {
  const receipt = { productId: 'p1', locationType: 'br', quantity: 2, invoiceId: null, unitCost: null }
  const rows = [{ id: 'r1', store_id: 'br', requested_team_role: 'staff', requested_member_id: 's1', requested_by: 'Sita', status: 'pending', payload: receipt }]
  const calls = []
  const result = await approvalsRoute(admin, rows, async (_, saved, actor, role) => {
    calls.push({ saved, actor, role })
    return { units: [{ barcode: 'B1' }] }
  }).POST(request({ id: 'r1', decision: 'approve' }))
  assert.equal(result.status, 200)
  assert.deepEqual(calls, [{ saved: receipt, actor: 'Sita (approved by Owner)', role: 'admin' }])
})

test('staff receipt parsing needs no invoice and rejects invoice linking and costs; admin keeps both', () => {
  const { parseStockReceipt } = load('src/lib/stock-receipt.ts')
  const receipt = { operationId: '00000000-0000-4000-8000-000000000001', productId: 'p1', locationType: 'fc', quantity: 2 }
  assert.equal(parseStockReceipt(receipt, false).receipt.invoiceId, null)
  assert.equal(parseStockReceipt(receipt, false).receipt.unitCost, null)
  const invoiceId = '00000000-0000-4000-8000-000000000002'
  assert.equal(parseStockReceipt({ ...receipt, invoiceId }, false).status, 403)
  assert.equal(parseStockReceipt({ ...receipt, unitCost: 0 }, false).status, 403)
  assert.equal(parseStockReceipt({ ...receipt, invoiceId, unitCost: 100 }, true).receipt.unitCost, 100)
})

test('stock dialog expands both-store permissions and keeps selected FC/BR destination', () => {
  const source = readFileSync('src/components/StockScanResult.tsx', 'utf8')
  const tree = ts.createSourceFile('stock.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const expressions = {}
  const visit = node => {
    if (ts.isVariableDeclaration(node) && ['addStores', 'addDestination', 'purchase'].includes(node.name.getText(tree)) && node.initializer) {
      expressions[node.name.getText(tree)] = node.initializer.getText(tree)
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  for (const store of ['fc', 'br', 'both']) {
    const teamStores = access.teamOfflineStores({ role: 'fc', teamRole: 'staff', storeId: store })
    const stores = new Function('teamStores', 'fabricAdd', 'role', `return ${expressions.addStores}`)(teamStores, false, 'fc')
    assert.ok(!stores.includes('both'))
    for (const destination of teamStores) {
      assert.equal(new Function('addStores', 'destination', `return ${expressions.addDestination}`)(stores, destination), destination)
    }
  }
  const payload = (isAdmin) => new Function('action', 'isAdmin', 'invoicePayload', 'invoiceId', 'unitCost', `return ${expressions.purchase}`)(
    'add', isAdmin, (invoiceId, unitCost) => ({ payload: { invoiceId, unitCost } }), 'stale-invoice', '200',
  )
  assert.deepEqual(payload(false), { payload: {} })
  assert.deepEqual(payload(true), { payload: { invoiceId: 'stale-invoice', unitCost: '200' } })
  assert.match(source, /action === 'add' && isAdmin && <InvoicePicker/)
  const form = readFileSync('src/components/fc/FCFabrics.tsx', 'utf8')
  assert.match(form, /!editId && isAdmin && <InvoicePicker/)
})

test('invoice-free FC/BR staff receipts queue approval and never post stock directly', async () => {
  const { parseStockReceipt } = load('src/lib/stock-receipt.ts')
  const pending = []
  let executions = 0
  const received = []
  let session = { ...fcStaff, storeId: 'both' }
  const db = {
    from(table) {
      assert.equal(table, 'offline_approval_requests')
      return {
        async upsert(row) { pending.push(row); return { error: null } },
        select() { return { eq: () => ({ maybeSingle: async () => ({ data: { id: pending.at(-1).id, status: 'pending' } }) }) } },
      }
    },
  }
  const previous = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.SUPABASE_SERVICE_ROLE_KEY }
  let route
  try {
    process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
    route = load('src/app/api/inventory/operations/route.ts', {
      'next/server': { NextResponse: { json } },
      '@supabase/supabase-js': { createClient: () => db },
      '@/lib/team-access': access,
      '@/lib/server-auth': { getSessionUser: () => session },
      '@/lib/team-auth': { activeTeamSession: async (_, user) => ({ session: user }), logTeamActivity: async () => {} },
      '@/lib/stock-receipt': {
        parseStockReceipt, stockReceiptSummary: async (_, receipt) => `2 at ${receipt.locationType}`,
        executeStockReceipt: async (_, receipt, actor, role) => {
          executions++
          received.push({ receipt, actor, role })
          if (!receipt.reference?.trim()) return { error: 'Supplier receipt or production reference is required', status: 409 }
          return role === 'fc' && !receipt.invoiceId
            ? { error: 'Select the purchase invoice for this stock', status: 409 }
            : { units: [] }
        },
      },
    })
  } finally {
    if (previous.url === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previous.url
    if (previous.key === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previous.key
  }
  const body = { action: 'add', operationId: '00000000-0000-4000-8000-000000000001', productId: 'p1', quantity: 2, reference: 'Received stock' }
  for (const locationType of ['fc', 'br']) {
    const result = await route.POST(request({ ...body, locationType }))
    assert.equal(result.status, 200)
    assert.equal(result.body.pending, true)
    assert.equal(pending.at(-1).store_id, locationType)
    assert.equal(pending.at(-1).payload.invoiceId, null)
  }
  assert.equal((await route.POST(request({ ...body, locationType: 'both' }))).status, 400)
  assert.equal((await route.POST(request({ ...body, locationType: 'fc', invoiceId: '00000000-0000-4000-8000-000000000002' }))).status, 403)
  session = { ...manager }
  assert.equal((await route.POST(request({ ...body, locationType: 'fc' }))).status, 200)
  assert.equal(executions, 1)
  assert.equal(pending.length, 2)
  for (const extra of [{ quantity: 2, variants: { M: 2 } }, { quantity: 2.5 }]) {
    const result = await route.POST(request({ ...body, locationType: 'br', ...extra }))
    assert.equal(result.status, 200, 'BR manager can request stock without an invoice')
    assert.equal(result.body.pending, undefined)
    assert.equal(received.at(-1).role, 'admin')
    assert.equal(received.at(-1).receipt.invoiceId, null)
    assert.equal(received.at(-1).receipt.unitCost, null)
  }
  assert.equal((await route.POST(request({ ...body, locationType: 'br', unitCost: 100 }))).status, 403)
  assert.equal((await route.POST(request({ ...body, locationType: 'br', invoiceId: '00000000-0000-4000-8000-000000000002' }))).status, 403)
  const online = await route.POST(request({ ...body, locationType: 'online' }))
  assert.equal(online.body.pending, undefined, 'operations managers receive Readymade stock directly')
  assert.equal(received.at(-1).receipt.reference, 'Received stock', 'supplied references are preserved')
  const noReference = await route.POST(request({ ...body, reference: undefined, locationType: 'online', variants: { XXS: 2 } }))
  assert.equal(noReference.status, 200)
  assert.equal(noReference.body.pending, undefined)
  assert.equal(received.at(-1).receipt.reference, 'Manager stock entry; no supplier or production reference provided')
  assert.deepEqual(received.at(-1).receipt.variants, { XXS: 2 })
  assert.equal(received.at(-1).receipt.invoiceId, null)
  assert.equal(received.at(-1).receipt.unitCost, null)
  assert.equal(executions, 5)
  assert.equal(pending.length, 2)
  session = papori
  for (const locationType of ['fc', 'br']) {
    const result = await route.POST(request({ ...body, locationType }))
    assert.equal(result.status, 200)
    assert.equal(result.body.pending, undefined)
    assert.equal(received.at(-1).role, 'admin')
  }
  for (const locationType of ['online', 'fba']) assert.equal((await route.POST(request({ ...body, locationType }))).status, 403)
  assert.equal((await route.POST(request({ ...body, locationType: 'fc', unitCost: 100 }))).status, 403)
  session = sayali
  assert.equal((await route.POST(request({ ...body, locationType: 'br' }))).status, 200)
  for (const locationType of ['fc', 'online', 'fba']) assert.equal((await route.POST(request({ ...body, locationType }))).status, 403)
  for (const action of ['set_fabric_stock', 'remove_variation_stock']) {
    const change = { ...body, action, locationType: 'fc', metres: 2, expectedMetres: 3, size: 'M', expectedQuantity: 3 }
    assert.equal((await route.POST(request(change))).status, 403)
  }
  assert.equal(pending.length, 2)
  session = { role: 'fc', name: 'Legacy FC' }
  assert.equal((await route.POST(request({ ...body, locationType: 'br' }))).status, 409, 'shared legacy FC invoice policy is unchanged')
})

test('Papori transfers only FC/BR units between FC and BR', async () => {
  let source = 'fc'
  const calls = []
  const db = {
    from() {
      let location
      const query = { select: () => query, in: () => query, eq: (_field, value) => { location = value; return query },
        then: resolve => Promise.resolve({ data: location === 'franchise' ? [] : [{ barcode: 'LABEL', location_type: source }], error: null }).then(resolve) }
      return query
    },
    rpc: async (name, args) => { calls.push({ name, args }); return { data: [], error: null } },
  }
  const previous = [process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY]
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'; process.env.SUPABASE_SERVICE_ROLE_KEY = 'test'
  let route
  try {
    route = load('src/app/api/inventory/operations/route.ts', {
      'next/server': { NextResponse: { json } }, '@supabase/supabase-js': { createClient: () => db },
      '@/lib/team-access': access, '@/lib/server-auth': { getSessionUser: () => papori },
      '@/lib/team-auth': { activeTeamSession: async () => ({ session: papori }), logTeamActivity: async () => {} },
    })
  } finally {
    for (const [index, key] of ['NEXT_PUBLIC_SUPABASE_URL', 'SUPABASE_SERVICE_ROLE_KEY'].entries()) {
      if (previous[index] === undefined) delete process.env[key]; else process.env[key] = previous[index]
    }
  }
  const body = { action: 'send', operationId: '00000000-0000-4000-8000-000000000001', barcodes: ['LABEL'], reason: 'Transfer', locationType: 'br' }
  assert.equal((await route.POST(request(body))).status, 200)
  assert.equal(calls[0].args.p_role, 'admin')
  for (const destination of ['online', 'fba']) assert.equal((await route.POST(request({ ...body, locationType: destination }))).status, 403)
  source = 'online'
  assert.equal((await route.POST(request(body))).status, 403)
  source = 'fba'
  assert.equal((await route.POST(request({ ...body, action: 'receive' }))).status, 403)
  assert.equal(calls.length, 1)
})

test('rendered stock receipt offers FC/BR and no invoice to staff, but preserves admin invoice entry', async context => {
  let user
  context.mock.method(globalThis, 'fetch', async url => Response.json(
    url === '/api/auth/session' ? { user }
      : String(url).startsWith('/api/barcode/stock') ? { product: { type: 'fabric', name: 'Test fabric' }, units: [] }
        : { franchises: [] },
  ))
  const react = require('react')
  const walk = (element, predicate) => {
    if (!element || typeof element !== 'object') return []
    if (Array.isArray(element)) return element.flatMap(child => walk(child, predicate))
    return [...(predicate(element) ? [element] : []), ...walk(element.props?.children, predicate)]
  }
  const picker = () => null
  for (const profile of [
    { role: 'fc', teamRole: 'staff', storeId: 'both' },
    { role: 'fc', teamRole: 'staff', storeId: 'fc' },
    { role: 'fc', teamRole: 'staff', storeId: 'br' },
    { role: 'fc', teamRole: 'manager', storeId: 'br' },
    { role: 'admin' },
  ]) {
    user = profile
    const state = [], effects = []
    let index = 0
    const Component = load('src/components/StockScanResult.tsx', {
      react: {
        ...react,
        useState(initial) {
          const slot = index++
          if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial
          return [state[slot], value => { state[slot] = typeof value === 'function' ? value(state[slot]) : value }]
        },
        useRef: initial => ({ current: initial }),
        useEffect: callback => { effects.push(callback) },
      },
      '@/lib/create-uuid': { createUuid: () => 'test-operation' },
      '@/lib/team-access': access,
      '@/lib/stock-transfer': load('src/lib/stock-transfer.ts', { './label-pricing': load('src/lib/label-pricing.ts') }),
      '@/lib/offline-maintenance': load('src/lib/offline-maintenance.ts'),
      '@/lib/scan-sale-handoff': {},
      '@/lib/utils': { SIZE_ORDER: [] },
      './PhysicalLabelsModal': { default: () => null },
      './ScanThumb': { default: () => null },
      './InvoicePicker': { default: picker, invoicePayload: () => ({ payload: {} }) },
    }).default
    for (const destination of access.teamOfflineStores(profile) || ['fc', 'br']) {
      state.length = 0
      effects.length = 0
      index = 0
      Component({ productId: 'p1', fabric: true, initialAction: 'add', defaultDestination: destination, initialQuantity: '2', onClose() {} })
      effects.splice(0).forEach(effect => effect())
      await new Promise(resolve => setImmediate(resolve))
      index = 0
      const element = Component({ productId: 'p1', fabric: true, initialAction: 'add', defaultDestination: destination, initialQuantity: '2', onClose() {} })
      const select = walk(element, e => e.props?.['aria-label'] === 'Stock destination')[0]
      assert.equal(select.props.value, destination)
      const options = walk(select, e => e.type === 'option').map(option => option.props.value)
      assert.ok(!options.includes('both'))
      assert.ok(options.includes(destination))
      assert.equal(walk(element, e => e.type === picker).length, profile.role === 'admin' ? 1 : 0)
    }
  }
})

test('only finance-enabled accounts load expenses and purchase costs in Master Offline', async () => {
  const source = readFileSync('src/components/OfflineStore.tsx', 'utf8')
  assert.match(source, /!access\.canViewStoreFinance \? \{ data: \[\] \} : storeOnly \? \{ data: allExpensesRaw\.current \} : safe\(supabase\.from\('fc_expenses'\)/)
  const tree = ts.createSourceFile('store.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let callback
  const visit = node => {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'safeFCFabrics') callback = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const compiled = ts.transpileModule(`return ${callback}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  const projection = async (canSeeMoney, rows = [], hiddenProductIds = []) => {
    let fields
    const query = { select(value) { fields = value; return query }, eq() { return query }, order: async () => ({ data: rows, error: null }) }
    const result = await new Function('supabase', 'selectedStoreId', 'setTimeout', 'access', 'branchPhotoLinks', 'fetch', 'stockDraftHasQuantity', compiled)(
      { from: () => query }, 'br', () => 0, { canViewStoreFinance: canSeeMoney }, { current: new Map() },
      async () => Response.json({ hiddenProductIds }), load('src/lib/stock-receipt.ts').stockDraftHasQuantity,
    )()
    return { fields, result }
  }
  assert.match((await projection(true)).fields, /costPerMeter:data->>costPerMeter, costPrice:data->>costPrice/)
  const team = (await projection(false)).fields
  assert.ok(!/cost/i.test(team))
  assert.match(team, /sellingPrice:data->>sellingPrice/)
  const visible = await projection(false, [{ id: 'rejected', quantity: 0 }, { id: 'ordinary', quantity: 0 },
    { id: 'raced', stockBreakdown: { M: 1 } }], ['rejected', 'raced'])
  assert.deepEqual(visible.result.data.map(item => item.id), ['ordinary', 'raced'])
})

test('admin edits a receipt before adding stock; retries cannot add it a second time', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const rows = [{ id, status: 'pending', store_id: 'br', requested_by: 'Staff', payload: {
    operationId: id, productId: 'original', locationType: 'br', quantity: 2, reference: 'Original'
  } }]
  const submittedReceipt = structuredClone(rows[0].payload)
  const calls = []
  const route = approvalsRoute(admin, rows, async (_, receipt) => { calls.push(receipt); return { units: [{ barcode: 'APPROVED' }] } }, [{ id: 'corrected', store_id: 'br' }])
  const body = { id, decision: 'approve', receipt: { productId: 'corrected', quantity: 3, variants: { M: 2, L: 1 }, reference: 'Corrected count', unitCost: 150 } }
  assert.equal((await route.POST(request(body))).status, 200)
  assert.equal(calls.length, 1)
  assert.equal(calls[0].operationId, id)
  assert.equal(calls[0].locationType, 'br')
  assert.equal(calls[0].productId, 'corrected')
  assert.deepEqual(calls[0].variants, { M: 2, L: 1 })
  assert.equal(rows[0].payload.unitCost, 150)
  assert.equal(rows[0].summary, 'corrected: 3')
  assert.deepEqual(rows[0].result, { submittedReceipt, unitCount: 1 })
  assert.equal((await route.POST(request(body))).status, 409)
  assert.equal(calls.length, 1)
})

test('receipt corrections reject unauthorized edits, destination changes, wrong-store products and invalid counts before claiming', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const rows = [{ id, status: 'pending', store_id: 'br', requested_team_role: 'staff', requested_member_id: 's1',
    payload: { operationId: id, productId: 'original', locationType: 'br', quantity: 2 } }]
  const never = async () => { throw new Error('must not add stock') }
  const body = { id, decision: 'approve', receipt: { quantity: 3 } }
  assert.equal((await approvalsRoute(manager, rows, never).POST(request(body))).status, 403)
  for (const receipt of [{ locationType: 'fc' }, { quantity: -1 }, { quantity: 3, variants: { M: 2 } }, { quantity: 1, variants: { M: 1.5 } }, { productId: 'fc-product' }]) {
    const result = await approvalsRoute(admin, rows, never, [{ id: 'fc-product', store_id: 'fc' }]).POST(request({ ...body, receipt }))
    assert.equal(result.status, 400)
    assert.equal(rows[0].status, 'pending')
  }
})

test('failed edited approval retains corrections for retry without changing the operation ID', async () => {
  const id = '00000000-0000-4000-8000-000000000001'
  const rows = [{ id, status: 'pending', store_id: 'br', payload: { operationId: id, productId: 'p1', locationType: 'br', quantity: 2 } }]
  const submittedReceipt = structuredClone(rows[0].payload)
  const route = approvalsRoute(admin, rows, async () => ({ error: 'Receipt failed', status: 409 }), [{ id: 'p1', store_id: 'br' }])
  const result = await route.POST(request({ id, decision: 'approve', receipt: { quantity: 4 } }))
  assert.equal(result.status, 409)
  assert.equal(rows[0].status, 'pending')
  assert.equal(rows[0].payload.quantity, 4)
  assert.equal(rows[0].payload.operationId, id)
  assert.deepEqual(rows[0].result.submittedReceipt, submittedReceipt)
  const retry = approvalsRoute(admin, rows, async (_, receipt) => {
    assert.equal(receipt.quantity, 5)
    return { units: [] }
  }, [{ id: 'p1', store_id: 'br' }])
  assert.equal((await retry.POST(request({ id, decision: 'approve', receipt: { quantity: 5 } }))).status, 200)
  assert.deepEqual(rows[0].result, { submittedReceipt, unitCount: 0 })
})
