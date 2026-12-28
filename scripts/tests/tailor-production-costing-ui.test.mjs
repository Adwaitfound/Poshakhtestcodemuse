import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'
import { createRequire } from 'node:module'

const module = { exports: {} }
const source = readFileSync('src/lib/tailor-production-ui.ts', 'utf8')
new Function('module', 'exports', ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(module, module.exports)
const { productionEstimate, positiveSizeCounts, remainingProductionSizes, resolveProductionSourceProduct } = module.exports
const csvModule = { exports: {} }
new Function('module', 'exports', ts.transpileModule(readFileSync('src/lib/offline-stock-export.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText)(csvModule, csvModule.exports)

test('planned production cost includes metres, labour and batch extras without double counting', () => {
  assert.deepEqual(productionEstimate({ pieces: 10, metres: 5, fabricRate: 200, cuttingRate: 0, stitchingRate: 250, extras: 0 }), { fabric: 1000, labour: 2500, total: 3500, perPiece: 350 })
  assert.equal(productionEstimate({ pieces: 10, metres: 4.6, fabricRate: 200, cuttingRate: 0, stitchingRate: 250, extras: 0 }).perPiece, 342)
  assert.equal(productionEstimate({ pieces: 10, metres: 5, fabricRate: 200, cuttingRate: 20, stitchingRate: 230, extras: 100 }).perPiece, 360)
  assert.throws(() => productionEstimate({ pieces: 0, metres: 5, fabricRate: 200, cuttingRate: 0, stitchingRate: 250, extras: 0 }), /whole piece/)
  assert.throws(() => productionEstimate({ pieces: 10, metres: 5, fabricRate: NaN, cuttingRate: 0, stitchingRate: 250, extras: 0 }), /non-negative/)
})

test('size input preserves integer quantities and partial receipt remainder', () => {
  assert.deepEqual(positiveSizeCounts({ S: '3', M: '', L: 0 }), { S: 3 })
  assert.throws(() => positiveSizeCounts({ S: '0.5' }), /whole quantity/)
  assert.throws(() => positiveSizeCounts({ S: '-1' }), /whole quantity/)
  assert.deepEqual(remainingProductionSizes({ S: 5, M: 4 }, { S: 2, M: 1 }, { S: 1 }), { S: 2, M: 3 })
})

test('Firebase task product lookup uses unique exact names or authoritative IDs, never fuzzy or ambiguous matching', () => {
  const products = [{ id: 'outfit', name: 'Blue dress' }]
  assert.equal(resolveProductionSourceProduct(products, { product: ' Blue dress ' })?.id, 'outfit')
  assert.equal(resolveProductionSourceProduct(products, { productId: 'outfit', product: 'Old name' })?.id, 'outfit')
  assert.equal(resolveProductionSourceProduct(products, { productId: 'missing', product: 'Blue dress' }), null)
  assert.equal(resolveProductionSourceProduct(products, { product: 'Blue' }), null)
  assert.equal(resolveProductionSourceProduct([...products, { id: 'duplicate', name: 'Blue dress' }], { product: 'Blue dress' }), null)
})

const require = createRequire(import.meta.url)
const React = require('react')
const breakdownModule = { exports: {} }
new Function('require', 'module', 'exports', ts.transpileModule(readFileSync('src/components/readymade/ProductionCostBreakdown.tsx', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
}).outputText)(name => name === '@/lib/tailor-production-ui' ? module.exports : require(name), breakdownModule, breakdownModule.exports)
const uiSource = readFileSync('src/components/readymade/TailorProductionCosting.tsx', 'utf8')
const uiTree = ts.createSourceFile('costing.tsx', uiSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
const stateNames = []
function visit(node) {
  if (ts.isVariableDeclaration(node) && ts.isArrayBindingPattern(node.name) && node.initializer && ts.isCallExpression(node.initializer) && node.initializer.expression.getText(uiTree) === 'useState') stateNames.push(node.name.elements[0].getText(uiTree))
  ts.forEachChild(node, visit)
}
visit(uiTree)
const workspace = {
  products: [{ id: 'outfit', name: 'Test outfit', variants: [{ sku: 'TEST-M', size: 'M' }] }],
  fabrics: [{ id: 'fabric', name: 'Cotton', metres: 50, costPerMetre: 200 }],
  batches: [], receipts: [], warnings: [],
}
function render(seed = {}, responseOk = true, props = {}) {
  const states = new Map()
  const requests = []
  let index = 0
  const code = ts.transpileModule(uiSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText
  const mocks = {
    react: { ...React, useEffect() {}, useCallback: fn => fn, useRef: current => ({ current }), useState(initial) {
      const name = stateNames[index++]
      states.set(name, name in seed ? seed[name] : typeof initial === 'function' ? initial() : initial)
      return [states.get(name), value => states.set(name, typeof value === 'function' ? value(states.get(name)) : value)]
    } },
    '@/lib/create-uuid': { createUuid: () => '00000000-0000-4000-8000-000000000001' },
    '@/lib/offline-stock-export': csvModule.exports,
    '@/lib/tailor-production-ui': module.exports,
    '@/lib/tailor-product-images': { useTailorProductImages: () => ({ images: {}, variantImages: {}, variantIds: {}, warnings: [], loading: false, error: null, refresh() {} }), resolveTailorProductImage: () => null },
    './TailorProductImage': { default: () => null },
    './StylePicker': { default: () => null },
    './ProductionCostBreakdown': breakdownModule.exports,
  }
  const uiModule = { exports: {} }
  new Function('require', 'module', 'exports', 'fetch', code)(name => mocks[name] || require(name), uiModule, uiModule.exports, async (url, options) => {
    requests.push({ url, payload: options?.body ? JSON.parse(options.body) : null })
    return { ok: responseOk, status: responseOk ? 200 : 503, json: async () => responseOk ? workspace : { error: 'Database save was not confirmed' } }
  })
  const element = uiModule.exports.default({ tailors: ['Tailor'], onChanged() {}, ...props })
  return { element, states, requests }
}
function find(element, predicate) {
  if (!element || typeof element !== 'object') return null
  if (predicate(element)) return element
  for (const child of React.Children.toArray(element.props?.children)) {
    const found = find(child, predicate)
    if (found) return found
  }
  return null
}
const validForm = { productId: 'outfit', fabricId: 'fabric', plannedMetres: '5', workType: 'Both', cuttingRate: '0', stitchingRate: '250', accessoriesCost: '0', packagingCost: '0', otherCost: '0', tailor: 'Tailor', date: '2026-10-31', sizes: { M: '10' } }
test('planning and receiving a two-fabric batch submit two distinct quantities', async () => {
  const enabled = { ...workspace, supportsSecondFabric: true, fabrics: [...workspace.fabrics, { id: 'trim', name: 'Trim', metres: 12, costPerMetre: 80 }] }
  const plain = render({ workspace: enabled, form: validForm, view: 'plan' })
  find(plain.element, node => node.type === 'button' && node.props.children === 'Add second fabric').props.onClick()
  assert.deepEqual(plain.states.get('secondFabric'), { fabricId: '', plannedMetres: '' })
  const added = render({ workspace: enabled, form: validForm, view: 'plan', secondFabric: { fabricId: 'trim', plannedMetres: '1.5' } })
  await find(added.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(added.requests[0].payload.plannedMetres, 5)
  assert.deepEqual(added.requests[0].payload.secondFabric, { fabricId: 'trim', plannedMetres: 1.5 })
  assert.equal(productionEstimate({ pieces: 10, metres: 5, fabricRate: 200, secondMetres: 1.5, secondFabricRate: 80, cuttingRate: 0, stitchingRate: 250, extras: 0 }).fabric, 1120)
  const batch = { id: 'batch', revision: 1, productName: 'Test outfit', sizes: { M: 10 }, acceptedSizes: {}, rejectedSizes: {},
    fabricId: 'fabric', fabricPlan: [{ fabricId: 'fabric', fabricName: 'Cotton' }, { fabricId: 'trim', fabricName: 'Trim' }] }
  const receiving = render({ workspace: enabled, receiving: batch, actualSecondMetres: '1.25',
    receipt: { date: '2026-10-31', confirmed: true, actualFabricMetres: '4.5', accepted: { M: '10' }, rejected: {}, rework: {}, notes: '' } })
  assert.match(require('react-dom/server').renderToStaticMarkup(receiving.element), /Trim used this receipt/)
  await find(receiving.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(receiving.requests[0].payload.actualFabricMetres, 4.5)
  assert.equal(receiving.requests[0].payload.actualSecondFabricMetres, 1.25)
})

test('manager sees Mark Received without planning, cancellation or costs and submits the existing receipt command', async () => {
  const batch = { id: 'batch', revision: 2, status: 'in_production', productId: 'outfit', productName: 'Test outfit',
    workType: 'Both', sizes: { M: 10 }, acceptedSizes: {}, rejectedSizes: {}, estimatedTotalCost: 98765, estimatedCostPerPiece: 9876 }
  const props = { canManage: false, canReceive: true, canSeeCosts: false }
  const result = render({ workspace: { ...workspace, batches: [batch] }, loading: false }, true, props)
  const html = require('react-dom/server').renderToStaticMarkup(result.element)
  assert.match(html, /Mark Received/)
  assert.doesNotMatch(html, /98,765|9,876|Cost reports|Plan new batch|Cancel batch|Return to queue|Estimate/)
  const ordinary = render({ workspace: { ...workspace, batches: [batch] }, loading: false }, true, { ...props, canReceive: false })
  assert.doesNotMatch(require('react-dom/server').renderToStaticMarkup(ordinary.element), /Mark Received<\/button>/)
  const receipt = { date: '2026-11-17', actualFabricMetres: '5', notes: 'Received', confirmed: true, accepted: { M: '2' }, rejected: {}, rework: {} }
  const receiving = render({ workspace, loading: false, receiving: batch, receipt }, true, props)
  await find(receiving.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(receiving.requests[0].payload.action, 'receive')
  assert.equal(receiving.requests[0].payload.expectedRevision, 2)
  assert.deepEqual(receiving.requests[0].payload.accepted, { M: 2 })
  assert.equal(receiving.requests[0].payload.actualFabricMetres, 5)
  assert.equal(receiving.states.get('receiving'), null)
  const reports = render({ workspace, loading: false, view: 'reports' }, true, props)
  assert.doesNotMatch(require('react-dom/server').renderToStaticMarkup(reports.element), /Export receipt costs CSV/)
})

test('planning form shows exact cost and submits a non-stock batch with stable request identity', async () => {
  const result = render({ workspace, loading: false, view: 'plan', form: validForm })
  const html = require('react-dom/server').renderToStaticMarkup(result.element)
  assert.match(html, /3,500/)
  assert.match(html, /350/)
  assert.match(html, /no stock deduction/)
  await find(result.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(result.requests[0].payload.action, 'create')
  assert.equal(result.requests[0].payload.plannedMetres, 5)
  assert.deepEqual(result.requests[0].payload.sizes, { M: 10 })
  assert.equal(result.requests[0].payload.requestId, '00000000-0000-4000-8000-000000000001')
  assert.deepEqual(result.states.get('form').sizes, {})
})

test('unconfirmed production save keeps drafts and blocks new writes for exact retry', async () => {
  const result = render({ workspace, loading: false, view: 'plan', form: validForm }, false)
  await find(result.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(result.states.get('pending'), true)
  assert.deepEqual(result.states.get('form'), validForm)
  assert.match(result.states.get('error'), /not confirmed/)
  assert.equal(result.requests.filter(request => request.payload?.action === 'create').length, 1)
  assert.match(uiSource, /requestId: createUuid\(\)/)
  assert.match(uiSource, /JSON\.stringify\(request\.payload\)/)
  assert.match(uiSource, /Retry exact save/)
})

test('material receipt requires explicit confirmation and never promises outfit stock or wages', async () => {
  const batch = { id: 'batch', revision: 1, productId: 'outfit', productName: 'Test outfit', workType: 'Both', sizes: { M: 10 }, acceptedSizes: {}, rejectedSizes: {} }
  const result = render({ workspace, loading: false, receiving: batch, receipt: { date: '2026-10-31', actualFabricMetres: '5', notes: '', confirmed: false, accepted: { M: '10' }, rejected: {}, rework: {} } })
  await find(result.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(result.requests.length, 0)
  assert.match(result.states.get('error'), /Confirm/)
  assert.match(uiSource, /deducts only actual fabric/)
  assert.match(uiSource, /without changing tasks or finished stock/)
})

test('partial receipt cannot re-add previously accepted pieces', async () => {
  const batch = { id: 'batch', revision: 2, productId: 'outfit', productName: 'Test outfit', workType: 'Both', sizes: { M: 10 }, acceptedSizes: { M: 7 }, rejectedSizes: {} }
  const result = render({ workspace, loading: false, receiving: batch, photos: { chest: 'proof', waist: 'proof', hip: 'proof' }, receipt: { date: '2026-10-31', actualFabricMetres: '2', notes: '', confirmed: true, accepted: { M: '4' }, rejected: {}, rework: {} } })
  await find(result.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(result.requests.length, 0)
  assert.match(result.states.get('error'), /3 remaining/)
})

test('new production never includes a source task and offers Custom size', async () => {
  const result = render({ workspace, loading: false, view: 'plan', form: { ...validForm, sizes: { 'Custom size': '2' } } })
  await find(result.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(result.requests.filter(request => request.payload?.action === 'create').length, 1)
  assert.equal('sourceTaskId' in result.requests[0].payload, false)
  assert.deepEqual(result.requests[0].payload.sizes, { 'Custom size': 2 })
  assert.match(uiSource, /Custom size/)
  assert.doesNotMatch(uiSource, /linkedSourceTask|sourceTaskId/)
})

test('missing fabric rates are explicit and never previewed or posted as free material', async () => {
  const result = render({ workspace: { ...workspace, fabrics: [{ ...workspace.fabrics[0], costPerMetre: null }] }, loading: false, view: 'plan', form: validForm })
  const html = require('react-dom/server').renderToStaticMarkup(result.element)
  assert.match(html, /cost per metre is missing/)
  assert.doesNotMatch(html, /3,500/)
  await find(result.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  assert.equal(result.requests.length, 0)
})

test('cost reports render canonical receipt snapshots, per-size outcomes, carry and proof controls', () => {
  const receipt = { id: 'receipt', batchId: 'batch', productName: 'Test outfit', date: '2026-10-31', actualFabricMetres: 3, accepted: { M: 6 }, rejected: { M: 1 }, rework: { M: 1 }, actualTotalCost: 2100, actualCostPerAcceptedPiece: 350, fabricCost: 600, earnedAmount: 1500, carriedCost: 0, accessoriesCost: 0, packagingCost: 0, otherCost: 0, hasImages: true }
  const batch = { id: 'batch', productName: 'Test outfit', fabricName: 'Cotton', workType: 'Both', status: 'in_production', plannedMetres: 5, estimatedTotalCost: 3500,
    sizes: { M: 10 }, fabricCostPerMetre: 200, cuttingRate: 0, stitchingRate: 250, accessoriesCost: 0, packagingCost: 0, otherCost: 0, carriedCost: 0, estimatedCostPerPiece: 350 }
  const result = render({ workspace: { ...workspace, batches: [batch], receipts: [receipt] }, view: 'reports' })
  const html = require('react-dom/server').renderToStaticMarkup(result.element)
  assert.match(html, /2,100/)
  assert.match(html, /350\/accepted piece/)
  assert.match(html, /accepted: M × 6/)
  assert.match(html, /partial/)
  assert.match(html, /View QC proof/)
  assert.match(html, /do not sum parent and child totals/)
  const noAccepted = render({ workspace: { ...workspace, receipts: [{ ...receipt, accepted: {}, actualCostPerAcceptedPiece: null }] }, view: 'reports' })
  assert.match(require('react-dom/server').renderToStaticMarkup(noAccepted.element), /No accepted pieces/)
})

test('receipt export reuses spreadsheet-safe quoting for outfit names', () => {
  assert.equal(csvModule.exports.csvCell('=SUM(A1:A5)'), "'=SUM(A1:A5)")
  assert.equal(csvModule.exports.csvCell('Outfit "cotton", M'), '"Outfit ""cotton"", M"')
})

test('independent planning uses selectable ID-based image pickers for outfit and fabric', () => {
  const result = render({ workspace, loading: false, view: 'plan', form: validForm })
  const outfit = find(result.element, node => node.props?.label === 'Select production outfit')
  const fabric = find(result.element, node => node.props?.label === 'Select production fabric')
  assert.equal(outfit.props.value, 'outfit')
  assert.equal(outfit.props.valueMode, 'id')
  assert.equal(outfit.props.disabled, undefined)
  assert.equal(outfit.props.products[0].id, 'outfit')
  assert.equal(fabric.props.products[0].id, 'fabric')
  assert.equal(fabric.props.valueMode, 'id')
  assert.match(fabric.props.products[0].name, /200\/m/)
  fabric.props.onChange('other-fabric')
  assert.equal(result.states.get('form').fabricId, 'other-fabric')
})

test('shared image picker preserves legacy names and supports distinct IDs, thumbnail options and locked selection', () => {
  const pickerSource = readFileSync('src/components/readymade/StylePicker.tsx', 'utf8')
  const pickerModule = { exports: {} }
  let selections = []
  const renderPicker = (props, open) => {
    let index = 0
    const react = { ...React, useState(initial) { index++; return [index === 1 ? open : typeof initial === 'function' ? initial() : initial, () => {}] } }
    new Function('require', 'module', 'exports', ts.transpileModule(pickerSource, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 } }).outputText)(name => name === 'react' ? react : require(name), pickerModule, pickerModule.exports)
    return pickerModule.exports.default({ ...props, onChange: id => selections.push(id) })
  }
  const props = { products: [{ id: 'first', name: 'Cotton', image: 'https://example.com/first.jpg' }, { id: 'second', name: 'Cotton', image: 'https://example.com/second.jpg' }], value: 'second', valueMode: 'id', label: 'Select production fabric' }
  const expanded = renderPicker(props, true)
  const html = require('react-dom/server').renderToStaticMarkup(expanded)
  assert.match(html, /first\.jpg/)
  assert.match(html, /second\.jpg/)
  assert.doesNotMatch(html, />second</)
  find(expanded, node => node.type === 'button' && node.props['aria-pressed'] === false).props.onClick()
  assert.deepEqual(selections, ['first'])
  const locked = renderPicker({ ...props, disabled: true }, true)
  assert.equal(find(locked, node => node.type === 'button').props.disabled, true)
  assert.equal(find(locked, node => node.props?.['aria-pressed'] !== undefined), null)
  selections = []
  const legacy = renderPicker({ products: [{ id: 'legacy-id', name: 'Legacy cotton', image: 'https://example.com/legacy.jpg' }], value: '' }, true)
  find(legacy, node => node.type === 'button' && node.props['aria-pressed'] === false).props.onClick()
  assert.deepEqual(selections, ['Legacy cotton'])
  const selectedLegacy = renderPicker({ products: [{ id: 'legacy-id', name: 'Legacy cotton', image: 'https://example.com/legacy.jpg' }], value: 'Legacy cotton' }, false)
  const selectedHtml = require('react-dom/server').renderToStaticMarkup(selectedLegacy)
  assert.match(selectedHtml, /legacy\.jpg/)
  assert.match(selectedHtml, />Legacy cotton</)
  assert.doesNotMatch(selectedHtml, /legacy-id/)
})

test('Both and Cut production receipts have no proof uploads and submit empty image metadata', async () => {
  for (const workType of ['Both', 'Cut']) {
    const batch = { id: 'batch', revision: 1, productId: 'outfit', productName: 'Test outfit', workType, sizes: { M: 2 }, acceptedSizes: {}, rejectedSizes: {} }
    const result = render({ workspace, loading: false, receiving: batch, receipt: { date: '2026-10-31', actualFabricMetres: '2', notes: 'Fabric received', confirmed: true, accepted: { M: '2' }, rejected: {}, rework: {} } })
    const html = require('react-dom/server').renderToStaticMarkup(result.element)
    assert.doesNotMatch(html, /type="file"|chest QC proof|waist QC proof|hip QC proof|Fabric proof/)
    assert.match(html, /QC photos are collected in Tasks/)
    await find(result.element, node => node.type === 'form').props.onSubmit({ preventDefault() {} })
    assert.deepEqual(result.requests[0].payload.imageUrls, {})
    assert.equal(result.requests[0].payload.actualFabricMetres, 2)
    assert.deepEqual(result.requests[0].payload.accepted, { M: 2 })
  }
})

const costedBatch = { id: 'batch', productName: 'Test outfit', fabricName: 'Cotton', status: 'in_production', sizes: { M: 10 },
  workType: 'Both', plannedMetres: 5, fabricCostPerMetre: 200, cuttingRate: 20, stitchingRate: 230,
  accessoriesCost: 50, packagingCost: 30, otherCost: 20, carriedCost: 0, estimatedTotalCost: 3600, estimatedCostPerPiece: 360,
  acceptedSizes: {}, rejectedSizes: {}, reworkSizes: {} }
const costedReceipt = { batchId: 'batch', accepted: { M: 8 }, rejected: { M: 2 }, rework: {}, actualFabricMetres: 4.5,
  fabricCost: 900, workflow: 'independent', estimatedLabourCost: 2000, earnedAmount: 0,
  accessoriesCost: 50, packagingCost: 30, otherCost: 20, carriedCost: 0, actualTotalCost: 3000 }
test('outfit breakdown keeps exact batch identity, component costs, acceptance yield and completion variance', () => {
  const completed = module.exports.productionCostBreakdown({ ...costedBatch, status: 'completed' }, [costedReceipt, { ...costedReceipt, batchId: 'different-batch' }])
  assert.equal(completed.receiptCount, 1)
  assert.equal(completed.actualPerAcceptedPiece, 375)
  assert.equal(completed.predictedPerPiece, 360)
  assert.equal(completed.rows.find(row => row.label === 'Total cost').variance, -600)
  assert.equal(completed.rows.find(row => row.label === 'Fabric usage').variance, -0.5)
  assert.equal(completed.rows.find(row => row.label === 'Cutting + stitching labour').actual, 2000)
  const partial = module.exports.productionCostBreakdown(costedBatch, [costedReceipt])
  assert.ok(partial.rows.every(row => row.variance === null))
  const empty = module.exports.productionCostBreakdown(costedBatch, [])
  assert.ok(empty.rows.every(row => row.actual === null))
  const missing = module.exports.productionCostBreakdown(costedBatch, [{ ...costedReceipt, estimatedLabourCost: undefined }])
  assert.equal(missing.rows.find(row => row.label === 'Cutting + stitching labour').actual, null)
  const rejected = module.exports.productionCostBreakdown(costedBatch, [{ ...costedReceipt, accepted: {} }])
  assert.equal(rejected.actualPerAcceptedPiece, null)
})
test('per-outfit information explains partial receipts, estimated labour and never implies verified paid costs', () => {
  const html = require('react-dom/server').renderToStaticMarkup(React.createElement(breakdownModule.exports.default, {
    batch: costedBatch, receipts: [costedReceipt],
  }))
  assert.match(html, /Predicted vs actual cost breakdown/)
  assert.match(html, /Partial \/ not completed/)
  assert.match(html, /not actual ledger earnings/)
  assert.match(html, /Accessories/)
  assert.match(html, /Packaging/)
  assert.match(html, /3,600/)
  assert.match(html, /3,000/)
  assert.match(html, /375/)
  const rendered = render({ workspace: { ...workspace, batches: [costedBatch], receipts: [costedReceipt] }, loading: false })
  assert.ok(find(rendered.element, node => node.type === breakdownModule.exports.default))
})
