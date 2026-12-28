import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, existsSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const React = require('react')
const source = readFileSync('src/components/TailorReplica.jsx', 'utf8')
const tree = ts.createSourceFile('replica.jsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.JSX)
const stateNames = []
function visit(node) {
  if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(tree) === 'useState') stateNames.push(node.name.elements[0].getText(tree))
  ts.forEachChild(node, visit)
}
visit(tree)

function renderReplica(seed = {}, fail = false) {
  const states = new Map()
  const commits = []
  let stateIndex = 0
  const module = { exports: {} }
  const mocks = {
    react: {
      ...React, useEffect() {}, useMemo: fn => fn(), useCallback: fn => fn,
      useRef: current => ({ current }),
      useState(initial) {
        const key = stateNames[stateIndex++]
        if (!states.has(key)) states.set(key, key in seed ? seed[key] : typeof initial === 'function' ? initial() : initial)
        return [states.get(key), update => states.set(key, typeof update === 'function' ? update(states.get(key)) : update)]
      },
    },
    '@/context/AuthProvider': { useAuth: () => ({ userProfile: { name: 'Admin', role: 'admin' } }) },
    '@/lib/tailor-replica-client': { useTailorReplicaStorage: () => ({
      loading: false, loaded: true, saving: false, error: '', hasPendingSave: false, refresh() {}, retry() {},
      async commit(operations, saved) { commits.push(operations); if (!fail) saved(); return !fail },
    }) },
    './tailor-replica.css': {},
  }
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText
  new Function('require', 'module', 'exports', code)(name => mocks[name] || require(name), module, module.exports)
  return { element: module.exports.default(), states, commits }
}
function find(element, predicate) {
  if (!element || typeof element !== 'object') return null
  if (predicate(element)) return element
  for (const child of React.Children.toArray(element.props?.children)) {
    const result = find(child, predicate)
    if (result) return result
  }
  return null
}
function text(element) {
  if (typeof element === 'string' || typeof element === 'number') return String(element)
  return React.Children.toArray(element?.props?.children).map(text).join('')
}
const event = { preventDefault() {}, stopPropagation() {} }
const product = { name: 'Black outfit', image: 'https://cdn.shopify.com/black.jpg' }

test('all supplied views render with real task and ledger shapes, including platform expansion', () => {
  const task = { id: 'one', product: product.name, size: 'S', quantity: 2, pieceRate: 250, workType: 'Both', status: 'pending', assignee: 'Any', priority: '1', platform: 'Shopify / Website', createdAt: new Date().toISOString() }
  const entry = { id: 'log', product: product.name, tailor: 'Tailor A', date: new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }), sizes: { S: 2 }, type: 'production', totalPieces: 2, pieceRate: 250, amount: 500, qcStatus: 'pending', imageUrls: { chest: product.image, waist: product.image, hip: product.image } }
  for (const activeTab of ['tasks', 'live', 'add-batch', 'stats', 'ledger', 'pay', 'sign-off', 'setup']) {
    const { element } = renderReplica({ activeTab, tasks: [activeTab === 'live' ? { ...task, status: 'in_progress', startedBy: 'Tailor A' } : task], entries: [entry], tailors: ['Tailor A'], products: [product] })
    assert.ok(require('react-dom/server').renderToStaticMarkup(element).length > 1000, activeTab)
  }
})

test('replica keeps original eight views, black/lime palette, cover-flow and setup controls without cancelled workflow or Firebase', () => {
  const { element } = renderReplica()
  const html = require('react-dom/server').renderToStaticMarkup(element)
  for (const label of ['Tasks', 'Live', 'Add Batch', 'Stats', 'Ledger', 'Pay', 'Sign-Off', 'Setup']) assert.ok(html.includes(label), label)
  assert.match(html, /bg-\[#0a0a0a\]/)
  assert.match(source, /translateZ\(\$\{translateZ\}\).*rotateY/s)
  assert.match(source, /Product Catalog/)
  assert.match(source, /Tailor Roster/)
  assert.doesNotMatch(source, /firebase|ADMIN_PIN|localStorage|Needs approval|Fabric-use evidence/)
  assert.equal(existsSync('src/components/ProductionTasks.tsx'), false)
  const page = readFileSync('src/app/page.tsx', 'utf8')
  assert.doesNotMatch(page, /TailorReplicaLazy|tailor_replica/)
  assert.match(page, /TailorFloorDashboardLazy/)
})

test('main app menu remains available with the restored original floor', () => {
  const page = readFileSync('src/app/page.tsx', 'utf8')
  assert.match(page, /storeMode === 'readymade' && <nav aria-label="Main app navigation"/)
  assert.doesNotMatch(page, /activeTab !== 'tailor_floor' && <nav/)
  const { element } = renderReplica()
  const nav = find(element, node => node.type === 'nav' && node.props['aria-label'] === 'Tailor Floor navigation')
  assert.ok(nav)
  assert.match(nav.props.className, /bottom-0 lg:bottom-24/)
  assert.match(source, /pb-28 lg:pb-52/)
})

test('Friday pay-cycle boundaries use India days rather than the previous UTC date', () => {
  let initializer
  function visit(node) {
    if (ts.isVariableDeclaration(node) && node.name.getText(tree) === 'getPayCycleDates') initializer = node.initializer.getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const cycle = new Function('localDay', `return (${initializer})`)(() => '2026-10-31')
  assert.deepEqual(cycle(), { start: '2026-10-30', end: '2026-11-05' })
  assert.deepEqual(cycle(1), { start: '2026-10-23', end: '2026-10-29' })
  const { states } = renderReplica()
  assert.equal(states.get('ledgerStartDate').slice(0, 7), new Date().toLocaleDateString('en-CA', { timeZone: 'Asia/Kolkata' }).slice(0, 7))
})

test('Setup preserves product names and Shopify image URLs through one atomic server save', async () => {
  const result = renderReplica({ activeTab: 'setup', setupForm: { tailorsText: 'Tailor A\nTailor B', productsText: 'Black outfit\thttps://cdn.shopify.com/black.jpg\nWhite outfit, https://cdn.shopify.com/white.jpg' } })
  await find(result.element, node => node.type === 'button' && text(node).includes('Save Configuration')).props.onClick()
  assert.equal(result.commits.length, 1)
  assert.deepEqual(result.commits[0][0].data.products, [product, { name: 'White outfit', image: 'https://cdn.shopify.com/white.jpg' }])
})

test('cut batch atomically logs fabric proof and creates per-size Stitch tasks at the original rate', async () => {
  const result = renderReplica({
    activeTab: 'add-batch', products: [product], tailors: ['Tailor A'],
    prodForm: { date: '2026-10-31', tailor: 'Tailor A', product: product.name, sizes: { S: 2, M: 1 }, pieceRate: 80, workType: 'Cut', platform: 'Shopify / Website', orderNumber: '1001' },
    imagePreviews: { chest: 'data:image/jpeg;base64,photo', waist: null, hip: null },
    imageFiles: { chest: 'WEBCAM', waist: null, hip: null },
  })
  await find(result.element, node => node.type === 'form').props.onSubmit(event)
  const changes = result.commits[0]
  assert.equal(changes.length, 3)
  assert.equal(changes[0].collection, 'ledger')
  assert.equal(changes[0].data.amount, 240)
  assert.equal(changes[0].data.qcStatus, 'pending')
  assert.deepEqual(changes.slice(1).map(change => [change.data.size, change.data.quantity, change.data.workType, change.data.pieceRate]), [['S', 2, 'Stitch', 120], ['M', 1, 'Stitch', 120]])
  assert.equal(result.states.get('activeTab'), 'ledger')
})

test('stitching requires all three QC slots and unconfirmed saves retain the batch draft', async () => {
  const draft = { date: '2026-10-31', tailor: 'Tailor A', product: product.name, sizes: { S: 1 }, pieceRate: 250, workType: 'Both' }
  const seed = { activeTab: 'add-batch', products: [product], tailors: ['Tailor A'], prodForm: draft, imagePreviews: { chest: 'data:image/jpeg;base64,photo', waist: null, hip: null }, imageFiles: { chest: 'WEBCAM' } }
  const missing = renderReplica(seed)
  await find(missing.element, node => node.type === 'form').props.onSubmit(event)
  assert.equal(missing.commits.length, 0)
  assert.match(missing.states.get('toast').msg, /all 3/)
  const failed = renderReplica({ ...seed, imagePreviews: { chest: 'data:image/jpeg;base64,a', waist: 'data:image/jpeg;base64,b', hip: 'data:image/jpeg;base64,c' }, imageFiles: { chest: 'WEBCAM', waist: 'WEBCAM', hip: 'WEBCAM' } }, true)
  await find(failed.element, node => node.type === 'form').props.onSubmit(event)
  assert.equal(failed.commits.length, 1)
  assert.deepEqual(failed.states.get('prodForm'), draft)
  assert.equal(failed.states.get('activeTab'), 'add-batch')
})

test('payout uses the original ledger fields and does not issue inventory movements', async () => {
  const result = renderReplica({ activeTab: 'pay', tailors: ['Tailor A'], payForm: { date: '2026-10-31', tailor: 'Tailor A', amount: '500', note: 'Weekly', periodStart: '2026-10-23', periodEnd: '2026-10-29' } })
  await find(result.element, node => node.type === 'form').props.onSubmit(event)
  assert.equal(result.commits[0].length, 1)
  assert.equal(result.commits[0][0].data.amount, 500)
  assert.equal(result.commits[0][0].data.type, 'payment')
  assert.equal(result.commits[0][0].collection, 'ledger')
})

test('client retries the exact unconfirmed transaction and only resets UI after confirmed persistence', async () => {
  const effects = []
  const callbacks = []
  const requests = []
  let fail = true
  const originalFetch = globalThis.fetch
  const snapshot = { revision: 1, ledger: [], tasks: [], setup: { tailors: [], products: [] } }
  globalThis.fetch = async (_url, init) => {
    if (init?.method === 'POST') {
      requests.push(JSON.parse(init.body))
      if (fail) throw new Error('Connection interrupted')
    }
    return { ok: true, json: async () => snapshot }
  }
  try {
    const module = { exports: {} }
    const code = ts.transpileModule(readFileSync('src/lib/tailor-replica-client.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
    const react = { useState: initial => [initial, () => {}], useRef: current => ({ current }), useCallback: fn => fn, useEffect: fn => effects.push(fn) }
    new Function('require', 'module', 'exports', code)(() => react, module, module.exports)
    const storage = module.exports.useTailorReplicaStorage(() => {})
    effects[0]()
    await new Promise(resolve => setImmediate(resolve))
    const operation = { collection: 'ledger', id: crypto.randomUUID(), kind: 'set', data: { type: 'payment', amount: 500 } }
    assert.equal(await storage.commit([operation], () => callbacks.push('saved')), false)
    assert.deepEqual(callbacks, [])
    assert.equal(await storage.commit([operation]), false)
    assert.equal(requests.length, 1)
    fail = false
    await storage.retry()
    assert.equal(requests.length, 2)
    assert.deepEqual(requests[0], requests[1])
    assert.deepEqual(callbacks, ['saved'])
  } finally { globalThis.fetch = originalFetch }
})
