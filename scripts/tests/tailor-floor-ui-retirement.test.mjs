import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const read = path => readFileSync(path, 'utf8')

test('original Readymade floor is restored without reviving duplicate order reservation calls', () => {
  const page = read('src/app/page.tsx')
  assert.match(page, /TailorFloorDashboardLazy/)
  assert.match(page, /id: 'tailor_floor', label: 'Tailor Floor'/)
  assert.doesNotMatch(page, /TailorReplicaLazy|tailor_replica/)
  assert.match(page, /OfflineStore/)
  assert.match(page, /managerReadymades/)
  const orders = read('src/components/Orders.tsx')
  assert.doesNotMatch(orders, /\/api\/readymade\/tailor\/|reserve-order/)
  assert.match(orders, /from\('production_orders'\)\.upsert/)
  assert.match(orders, /from\('production_orders'\)\.update/)
  assert.equal(existsSync('scripts/import-tailor-firebase.mjs'), false)
  assert.doesNotMatch(read('package.json'), /firebase-admin|import:tailor-firebase/)
})

test('original floor reads its historical documents and exposes the app-level menu', () => {
  const dashboard = read('src/components/readymade/TailorFloorDashboard.tsx')
  assert.match(dashboard, /\/api\/readymade\/tailor\/floor-data/)
  assert.doesNotMatch(dashboard, /\/api\/tailor-replica|TailorInventoryPanel/)
  assert.match(dashboard, /createReadPollingPolicy/)
  assert.match(dashboard, /document\.visibilityState === "visible"/)
  assert.match(dashboard, /60000/)
  for (const label of ['Tasks', 'Live', 'Add Batch', 'Stats', 'Ledger', 'Pay', 'Sign-Off', 'Setup']) assert.ok(dashboard.includes(`label: "${label}"`), label)
  assert.match(read('src/app/page.tsx'), /storeMode === 'readymade' && <nav aria-label="Main app navigation"/)
  assert.match(read('src/app/readymade/tailor-production/page.tsx'), /redirect\('\/\?tab=tailor_floor'\)/)
})

test('restored legacy start submits the original task selection and surfaces rejected saves', async () => {
  const code = ts.transpileModule(read('src/lib/tailor-live-start.ts'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  const requests = []
  let accepted = true
  new Function('module', 'exports', 'fetch', code)(module, module.exports, async (url, options) => {
    requests.push({ url, ...options, payload: JSON.parse(options.body) })
    return { ok: accepted, json: async () => accepted ? { result: { started: 1 } } : { error: 'Apply the restoration migration' } }
  })
  assert.deepEqual(await module.exports.startLegacyTasks('request', 'Tailor', [{ taskId: 'old-task', quantity: 1 }]), { started: 1 })
  assert.equal(requests[0].url, '/api/readymade/tailor/inventory')
  assert.equal(requests[0].credentials, 'include')
  assert.deepEqual(requests[0].payload, { action: 'start-task-work', requestId: 'request', tailor: 'Tailor', selections: [{ taskId: 'old-task', quantity: 1 }] })
  accepted = false
  await assert.rejects(module.exports.startLegacyTasks('request', 'Tailor', []), /Apply the restoration migration/)
})

test('production mirrors have no editable production screen after Prod Line retirement', () => {
  assert.equal(existsSync('src/components/ProductionLine.tsx'), false)
  assert.doesNotMatch(read('src/app/page.tsx'), /production_line|ProductionLine|Prod Line/)
})

test('online barcode stock does not offer a dead floor dispatch link or offline sale', () => {
  const react = require('react')
  const module = { exports: {} }
  const code = ts.transpileModule(read('src/components/StockScanResult.tsx'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const overrides = {
    react: { ...react, useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}], useEffect: () => {}, useRef: current => ({ current }) },
    '@/lib/utils': { SIZE_ORDER: [] }, '@/lib/create-uuid': { createUuid: () => 'unused' },
    '@/lib/scan-sale-handoff': {},
    './PhysicalLabelsModal': { default: () => null }, './ScanThumb': { default: () => null },
    './InvoicePicker': { default: () => null },
  }
  new Function('require', 'module', 'exports', code)(name => overrides[name] || appModule(name) || require(name), module, module.exports)
  const html = require('react-dom/server').renderToStaticMarkup(react.createElement(module.exports.default, {
    productId: 'online', unit: { barcode: 'ONLINE', location_type: 'online', status: 'available', item_name: 'Online outfit', unit_type: 'outfit' }, onClose() {},
  }))
  assert.doesNotMatch(html, /tailor_floor|tailor-production|Online order dispatch|Sell at FC|Sell at BR/)
})

test('manager shares admin Tasks and Live layouts while staff routing and restricted controls stay unchanged', () => {
  const React = require('react')
  const source = read('src/components/readymade/TailorFloorDashboard.tsx')
  const ast = ts.createSourceFile('floor.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const states = []
  const collect = node => {
    if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.initializer
      && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(ast) === 'useState') states.push(node.name.elements[0].getText(ast))
    ts.forEachChild(node, collect)
  }
  const component = ast.statements.find(node => ts.isFunctionDeclaration(node) && node.name?.text === 'TailorFloorAdminDashboard')
  assert.ok(component)
  collect(component)
  let index = 0, seed = {}
  const staff = () => null
  const production = () => null
  const noop = () => null
  const mocks = {
    react: { ...React, useEffect() {}, useMemo: fn => fn(), useCallback: fn => fn, useRef: current => ({ current }),
      useState(initial) { const key = states[index++]; return [key in seed ? seed[key] : typeof initial === 'function' ? initial() : initial, () => {}] } },
    './TailorFloorStaff': { default: staff }, './TailorProductionCosting': { default: production },
    './TailorMaterialFields': { useTailorCatalog: () => [] },
    '@/lib/tailor-product-images': { useTailorProductImages: () => ({ images: {}, variantImages: {}, warnings: [], error: null }), resolveTailorProductImage: () => null },
    '@/lib/tailor-live': { elapsedProductionTime: () => '00:01', firstProductionStart: () => null, moveLiveTask: value => value },
    '@/lib/tailor-product': { cleanTailorProductName: value => value || '', tailorProductKey: value => value || '', findTailorProduct: () => null },
    '@/lib/tailor-submission': { liveSubmissionId: noop }, '@/lib/tailor-live-start': { startTaskWork: noop },
    '@/lib/tailor-floor-sync': { subscribeTailorFloorChanges: () => noop, notifyTailorFloorChanged: noop },
  }
  for (const name of ['./StylePicker', './QCSubmissionDialog', './QCPhotoCapture', './TailorOrderShortages', './TailorProductImage']) mocks[name] = { default: noop }
  for (const mock of Object.values(mocks)) if ('default' in mock) mock.__esModule = true
  const module = { exports: {} }
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } }).outputText
  new Function('require', 'module', 'exports', compiled)(name => mocks[name] || appModule(name) || require(name), module, module.exports)
  const manager = { name: 'Manager', role: 'staff', teamRole: 'manager', storeId: 'br' }
  const entry = profile => module.exports.default({ userProfile: profile })
  assert.equal(entry(manager).type, entry({ role: 'admin' }).type)
  assert.equal(entry({ role: 'staff', teamRole: 'staff', storeId: 'br' }).type, staff)
  const render = (activeTab, profile = manager, extra = {}) => {
    index = 0
    seed = { loading: false, activeTab, tasks: [{ id: 'task', product: 'Blue outfit', quantity: 1, size: 'M', status: activeTab === 'live' ? 'in_progress' : 'pending', startedBy: 'Sajid', platform: 'BR', pieceRate: 98765 }], ...extra }
    const element = entry(profile)
    return element.type(element.props)
  }
  const html = element => require('react-dom/server').renderToStaticMarkup(element)
  const tasks = html(render('tasks'))
  assert.match(tasks, /Tasks/)
  assert.match(tasks, /Blue outfit/)
  assert.doesNotMatch(tasks, /Task tailor rate|Assign urgent task|Edit task task|Delete task task|98,765|Ledger|Sign-Off|Setup/)
  const live = html(render('live'))
  assert.match(live, /Grid view/)
  assert.match(live, /Carousel view/)
  assert.match(live, /data-live-task="task"/)
  assert.doesNotMatch(live, /Reorder priority|Undo Live start|98,765/)
  const find = (element, predicate) => {
    if (!element || typeof element !== 'object') return null
    if (predicate(element)) return element
    return React.Children.toArray(element.props?.children).map(child => find(child, predicate)).find(Boolean)
  }
  const managerProduction = find(render('production'), element => element.type === production)
  assert.equal(managerProduction.props.canReceive, true)
  assert.equal(managerProduction.props.canManage, false)
  assert.equal(managerProduction.props.canSeeCosts, false)
  const adminProduction = find(render('production', { role: 'admin' }), element => element.type === production)
  assert.equal(adminProduction.props.canManage, true)
  assert.equal(adminProduction.props.canSeeCosts, true)
  assert.equal(find(render('add-batch'), element => element.type === staff).props.initialTab, 'add-batch')
  const refreshingLedger = html(render('ledger', { role: 'admin' }, { ledgerLoaded: true, ledgerLoading: true, ledgerSearch: 'unfinished filter' }))
  assert.match(refreshingLedger, /Financial Ledger/)
  assert.match(refreshingLedger, /unfinished filter/)
  assert.doesNotMatch(refreshingLedger, /Loading ledger history/)
})

test('floor change hints reach every subscriber, debounce bursts and reconnects, and clean up without broadcasting data', async context => {
  const callbacks = {}, sends = [], warnings = []
  let timer, removed = 0
  const channel = {
    on(kind, filter, callback) { assert.equal(kind, 'broadcast'); callbacks[filter.event] = callback; return this },
    subscribe(callback) { callbacks.status = callback; return this },
    send(message) { sends.push(message); return Promise.resolve('ok') },
  }
  const source = ts.transpileModule(read('src/lib/tailor-floor-sync.ts'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
  const module = { exports: {} }, document = { visibilityState: 'visible' }
  new Function('require', 'module', 'exports', 'document', 'setTimeout', 'clearTimeout', 'console', source)(
    name => { assert.equal(name, './supabase'); return { supabase: {
      channel(name) { assert.equal(name, 'tailor-floor-changes'); return channel },
      removeChannel(value) { assert.equal(value, channel); removed++; return Promise.resolve('ok') },
    } } }, module, module.exports, document, callback => { timer = callback; return 1 }, () => { timer = null }, { warn: (...args) => warnings.push(args) },
  )
  let admin = 0, staff = 0
  const fire = () => { const callback = timer; timer = null; callback() }
  const stopAdmin = module.exports.subscribeTailorFloorChanges(() => admin++)
  const stopStaff = module.exports.subscribeTailorFloorChanges(() => staff++)
  callbacks.status('SUBSCRIBED')
  assert.equal(timer, undefined, 'initial subscription must not duplicate initial reads')
  callbacks.changed(); callbacks.changed(); fire()
  assert.deepEqual([admin, staff], [1, 1])
  document.visibilityState = 'hidden'
  callbacks.changed(); fire()
  assert.deepEqual([admin, staff], [1, 1], 'hidden devices defer reads until resume')
  document.visibilityState = 'visible'
  callbacks.status('CHANNEL_ERROR')
  callbacks.status('SUBSCRIBED'); fire()
  assert.deepEqual([admin, staff], [2, 2])
  assert.equal(warnings.length, 1)
  module.exports.notifyTailorFloorChanged(); fire()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(sends, [{ type: 'broadcast', event: 'changed', payload: {} }])
  assert.deepEqual([admin, staff], [3, 3])
  stopAdmin()
  assert.equal(removed, 0)
  stopStaff()
  assert.equal(removed, 1)
  assert.equal(timer, null)
})
