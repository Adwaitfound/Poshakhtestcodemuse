import { test } from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import ts from 'typescript'
import { createRequire } from 'node:module'
import { appModule } from './app-module.mjs'

function load(file) {
  const source = fs.readFileSync(new URL(`../../src/lib/${file}.ts`, import.meta.url), 'utf8')
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
  const exports = {}
  vm.runInNewContext(outputText, { exports, require, Object, Map, Number, Math, Error, structuredClone })
  return exports
}
const require = name => {
  const dependency = appModule(name)
  if (!dependency) throw new Error(`Unexpected runtime dependency: ${name}`)
  return dependency
}
const { checkoutSizes, checkoutTotals, duplicateCheckoutJob, mergeCheckoutLine, moveCheckoutJob, validateCheckoutJobs } = load('unified-checkout')
const { getGarmentMeasurementFields, getStitchingMeasurementFields, getStitchingPresetFields, groupStitchingMeasurements, stitchingMeasurementLabel, STITCHING_MEASUREMENTS } = load('garment-measurements')
const { orderReceipt } = load('offline-bill')
const quality = load('stitching-quality')
const job = patch => ({ id: 'job', type: 'Kurta', quantity: 1, serviceCharge: 500, addonCharges: 50, dueDate: '2026-12-01',
  addons: [], designPhotos: [], measurementPhotos: [], instructions: '', measurements: {}, measurementUnit: 'in', measurementsConfirmed: false, ...patch })

test('restricted saved unified orders omit values and bill printing but keep payment and garment operations', () => {
  const actualRequire = createRequire(import.meta.url)
  const React = actualRequire('react')
  const source = fs.readFileSync('src/components/fc/UnifiedOrderDetail.tsx', 'utf8')
  const ast = ts.createSourceFile('detail.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const imports = ast.statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
  const child = () => null
  const overrides = Object.fromEntries(imports.filter(name => name.startsWith('./') || name.startsWith('../'))
    .map(name => [name, { __esModule: true, default: child }]))
  overrides['./OrderGlance'] = { ...appModule('./OrderGlance'), __esModule: true, default: child }
  overrides['@/lib/offline-bill'] = { orderReceipt }
  overrides['@/lib/utils'] = { compressImage: async () => 'test-photo' }
  overrides.react = { ...React, useEffect() {}, useMemo: fn => fn(), useCallback: fn => fn,
    useRef: current => ({ current }), useState: initial => [typeof initial === 'function' ? initial() : initial, () => {}] }
  const module = { exports: {} }
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || appModule(name) || actualRequire(name), module, module.exports)
  const order = { id: 'saved', unifiedCheckout: true, billKind: 'tailoring', checkoutRevision: 1, customerName: 'Restricted test', orderNumber: 'BR-1', status: 'Taken',
    items: [{ id: 'line', itemName: 'Blue fabric', unitType: 'fabric_roll', qty: 2, price: 49382.5 }],
    garments: [job({ status: 'Pending' })], totalBill: 99315, advancePaid: 400, fulfillment: [] }
  const props = { order, canCancel: false, onClose() {}, async onSaved() {} }
  const element = module.exports.default({ ...props, hideMoney: true })
  const html = actualRequire('react-dom/server').renderToStaticMarkup(element)
  assert.doesNotMatch(html, /₹|99,315|98,915|Print \/ view bill|>View bill</)
  assert.match(html, /Blue fabric/)
  assert.match(html, /Receive additional payment/)
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const drawing = nodes(element).find(node => node.props?.details?.type === 'Kurta')
  assert.ok(drawing)
  for (const key of ['billTotal', 'garmentCharge', 'paid', 'balanceDue']) assert.equal(key in drawing.props.details, false)
  const admin = actualRequire('react-dom/server').renderToStaticMarkup(module.exports.default({ ...props, hideMoney: false }))
  assert.match(admin, /₹99,315/)
  assert.match(admin, /Print \/ view bill/)
})

test('open order refreshes keep drafts and payments, and ignore reads overtaken by a local save', async () => {
  const source = fs.readFileSync('src/components/fc/UnifiedOrderDetail.tsx', 'utf8')
  const tree = ts.createSourceFile('detail.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  let effect
  const visit = node => {
    if (ts.isCallExpression(node) && node.expression.getText(tree) === 'useEffect'
      && node.arguments[0]?.getText(tree).includes('current.current.busy')) effect = node.arguments[0].getText(tree)
    ts.forEachChild(node, visit)
  }
  visit(tree)
  assert.ok(effect, 'order refresh effect is present')
  const compiled = ts.transpileModule(`const effect = ${effect}; effect()`, {
    compilerOptions: { target: ts.ScriptTarget.ES2020 },
  }).outputText.replace(/effect\(\);?\s*$/, 'return effect();')
  for (const scenario of ['clean', 'draft', 'payment', 'cancel', 'busy', 'saved-during-read', 'closed', 'failure']) {
    const current = { current: { order: { checkoutRevision: 1 }, unsaved: scenario === 'draft',
      payment: scenario === 'payment' ? '100' : '', cancel: scenario === 'cancel', busy: scenario === 'busy', correctionIndex: null } }
    const latest = { id: 'order', checkoutRevision: 2, garments: [] }
    const events = {}, applied = [], deferred = [], errors = []
    let reads = 0, release
    const response = new Promise(resolve => { release = resolve })
    const cleanup = new Function('current', 'initial', 'createReadPollingPolicy', 'window', 'document', 'fetch',
      'setOrder', 'setJobDrafts', 'setRemoteOrder', 'setRefreshError', 'AbortSignal', compiled)(
      current, { id: 'order' }, () => ({ success() {}, failure() {}, start: visible => visible }),
      { setInterval() { return 1 }, clearInterval() {}, addEventListener(name, callback) { events[name] = callback }, removeEventListener() {} },
      { visibilityState: 'visible', addEventListener() {}, removeEventListener() {} },
      async () => { reads++; return response }, order => applied.push(order), () => {},
      order => deferred.push(order), error => errors.push(error), AbortSignal,
    )
    const refresh = events.focus()
    if (scenario === 'saved-during-read') current.current.order = { checkoutRevision: 3 }
    if (scenario === 'closed') cleanup()
    release({ ok: scenario !== 'failure', json: async () => scenario === 'failure' ? { error: 'Offline' } : { order: latest } })
    await refresh
    if (scenario === 'clean') assert.deepEqual(applied, [latest])
    else assert.deepEqual(applied, [], scenario)
    if (['draft', 'payment', 'cancel'].includes(scenario)) assert.deepEqual(deferred, [latest], scenario)
    else assert.equal(deferred.filter(Boolean).length, 0, scenario)
    assert.equal(reads, scenario === 'busy' ? 0 : 1)
    if (scenario === 'failure') assert.ok(errors.includes('Offline'))
    cleanup()
  }
})

test('sent status is explicit per job and never invented for historical completed work', () => {
  const dispatch = { sentAt: '2026-11-01T12:00:00Z', sentBy: 'Test' }
  assert.equal(quality.stitchingJobStatus('Pending'), 'Not sent')
  assert.equal(quality.stitchingJobStatus('In progress'), 'Stitching')
  assert.equal(quality.stitchingJobStatus('In progress', dispatch), 'Sent to tailor')
  assert.equal(quality.stitchingJobStatus('Ready', dispatch, { received: {} }), 'Received from tailor')
  assert.equal(quality.stitchingJobStatus('Ready', dispatch, { received: {}, trial: {} }), 'Trial')
  assert.equal(quality.stitchingJobStatus('Delivered', dispatch), 'Delivered')
  assert.equal(quality.tailorDispatchProgress([{ status: 'Ready' }, { status: 'Delivered' }]).sent, 0)
  assert.equal(quality.orderStitchingStatus('Taken', [{ status: 'In progress', sentToTailor: dispatch }, { status: 'Pending' }]), 'Partly sent to tailor')
  assert.equal(quality.orderStitchingStatus('Taken', [{ status: 'In progress', sentToTailor: dispatch }]), 'Sent to tailor')
  assert.equal(quality.orderStitchingStatus('Cancelled', [{ status: 'In progress', sentToTailor: dispatch }]), 'Cancelled')
  assert.equal(quality.orderStitchingStatus('Taken', [{ status: 'Ready', sentToTailor: dispatch }]), 'Taken')
})

test('stage tracker preserves historical progress but does not grandfather new received jobs as trial-complete', () => {
  assert.equal(quality.qualityProgress('Pending').filter(stage => stage.complete).length, 0)
  assert.equal(quality.qualityProgress('Ready').filter(stage => stage.complete).length, 2)
  assert.equal(quality.qualityProgress('Delivered').filter(stage => stage.complete).length, 3)
  const stages = quality.qualityProgress('Ready', { received: { photos: ['photo'], completedAt: '2026-10-30', completedBy: 'Staff' } })
  assert.equal(stages[0].complete, true)
  assert.equal(stages[1].complete, false)
  assert.equal(stages[2].complete, false)
})

test('stage QC UI requires photos or a trial reason and retains failed evidence for retry', async () => {
  const states = [], refs = []
  let cursor = 0, calls = 0, accept = false
  const actualRequire = createRequire(import.meta.url)
  const React = {
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
  }
  const source = fs.readFileSync('src/components/fc/StitchingQualityChecks.tsx', 'utf8')
  const compiled = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => ({
    react: React, '@/lib/stitching-quality': quality,
    '@/lib/utils': { compressImage: async () => 'data:image/jpeg;base64,YQ==' },
  }[name] || actualRequire(name)), module, module.exports)
  const props = { jobId: 'job', status: 'In progress', disabled: false, balanceDue: 0,
    onComplete: async (...args) => { calls++; refs.push(args); return accept } }
  const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
  const render = () => { cursor = 0; return nodes(module.exports.default(props)) }
  const button = () => render().find(n => n.type === 'button' && n.props.children === 'Confirm Received from tailor')
  assert.equal(button().props.disabled, true)
  render().find(n => n.props?.['aria-label'] === 'Received from tailor QC Camera job').props.onChange({ target: { files: [{ name: 'qc.jpg' }], value: 'qc.jpg' } })
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(button().props.disabled, false)
  button().props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(calls, 1)
  assert.equal(button().props.disabled, false, 'failed saves retain photo')
  accept = true
  button().props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(refs[1][0], 'received')
  assert.equal(refs[1][1].length, 1)
  props.status = 'Ready'
  props.checks = { received: { photos: ['image'], completedAt: '2026-10-30', completedBy: 'Staff' } }
  const skip = () => render().find(n => n.type === 'button' && n.props.children === 'Skip trial with reason')
  assert.equal(skip().props.disabled, true)
  render().find(n => n.props?.['aria-label'] === 'Trial skip reason job').props.onChange({ target: { value: 'Customer requested no trial' } })
  assert.equal(skip().props.disabled, false)
  skip().props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(refs[2][0], 'trial')
  assert.equal(refs[2][1].length, 0)
  assert.equal(refs[2][2], 'Customer requested no trial')
})

test('search and scanner add to one stock/size line without losing existing stitching cards', () => {
  const line = { id: 'line', stockId: 'fc_fab:malai', name: 'Malai Cotton Blue', size: 'quantity', qty: 1, barcodes: [], jobs: [job({})] }
  const result = mergeCheckoutLine([line], { ...line, id: 'new', barcodes: ['PIECE-2'], jobs: [] })
  assert.equal(result.length, 1)
  assert.equal(result[0].id, 'line')
  assert.equal(result[0].qty, 2)
  assert.equal(result[0].barcodes[0], 'PIECE-2')
  assert.equal(result[0].jobs[0].id, 'job')
  const nextSize = mergeCheckoutLine(result, { ...line, id: 'medium', size: 'M', jobs: [] })
  assert.equal(nextSize.length, 2)
})

test('one bill sums piece stock, measured fabric and customer-material services once', () => {
  const totals = checkoutTotals([
    { qty: 1, price: 1800, jobs: [job({ quantity: 2, serviceCharge: 1000 })] },
    { qty: 2.5, price: 200, jobs: [] },
    { qty: 2, price: 350, jobs: [] },
  ], [job({ serviceCharge: 250, addonCharges: 0 })])
  assert.equal(totals.material, 3000)
  assert.equal(totals.services, 1300)
  assert.equal(totals.total, 4300)
})

test('piece availability keeps size identity and prioritises physical at-store stock', () => {
  assert.deepEqual(checkoutSizes({ atStore: { M: 2 }, stockBreakdown: { M: 100 } }), { M: 2 })
  assert.deepEqual(checkoutSizes({ sizeBreakdown: { S: 1, XL: 3 } }), { S: 1, XL: 3 })
  assert.equal(checkoutSizes({ quantity: 5 }).quantity, 5)
  assert.equal(Object.keys(checkoutSizes({ atStore: {}, stockBreakdown: { M: 100 } })).join(), 'quantity')
})

test('unconfirmed references are allowed but empty measurements cannot be falsely confirmed', () => {
  assert.doesNotThrow(() => validateCheckoutJobs([job({})]))
  assert.throws(() => validateCheckoutJobs([job({ measurementsConfirmed: true })]), /Enter measurements/)
  assert.doesNotThrow(() => validateCheckoutJobs([job({ measurementsConfirmed: true, measurements: { Bust: '36' } })]))
})

test('stitching validates positive whole quantities, prices and dates', () => {
  for (const patch of [{ quantity: 1.5 }, { quantity: 0 }, { serviceCharge: -1 }, { addonCharges: Infinity }, { dueDate: '' }, { dueDate: '2026-02-31' }, { type: ' ' }]) {
    assert.throws(() => validateCheckoutJobs([job(patch)]))
  }
})

test('new and historical garment forms share exact Kurta, salwar and trouser field names', () => {
  assert.ok(getGarmentMeasurementFields('Kurta Set (Salwar)').includes('Salwar Bottom'))
  assert.ok(getGarmentMeasurementFields('Kurta with Trousers').includes('Kurta Length'))
  assert.ok(getGarmentMeasurementFields('Pants').includes('Inseam'))
  assert.ok(getGarmentMeasurementFields('Sherwani').includes('Sherwani Length'))
})

test('complete tailor worksheets cover top, trouser, blouse, skirt, salwar and chudidar without changing historical presets', () => {
  assert.deepEqual(Array.from(STITCHING_MEASUREMENTS.Kurta), [
    'Tuck Point', 'Waist Length', 'Kurta Length', 'Upper Chest', 'Chest', 'Waist', 'Low Waist', 'Hip',
    'Cross Front', 'Cross Back', 'Shoulder', 'Armhole', 'Sleeve Length', 'Sleeve Round', 'Slit', 'Flare',
  ])
  assert.deepEqual(Array.from(STITCHING_MEASUREMENTS.Trousers), ['Waist', 'Trouser Length', 'Knee Length', 'Upper Thigh', 'Thigh', 'Knee Round', 'Calf', 'Bottom', 'Fork'])
  assert.deepEqual(Array.from(STITCHING_MEASUREMENTS.Blouse), ['Tuck Point', 'Front Length', 'Back Length', 'Upper Chest', 'Chest', 'Waist', 'Cross Front', 'Cross Back', 'Sleeve Length', 'Sleeve Round'])
  assert.deepEqual(Array.from(STITCHING_MEASUREMENTS.Skirt), ['Skirt Length', 'Waist', 'Hip'])
  assert.deepEqual(Array.from(STITCHING_MEASUREMENTS.Salwar), ['Salwar Length', 'Waist', 'Hip', 'Bottom'])
  assert.deepEqual(Array.from(STITCHING_MEASUREMENTS.Chudidar), ['Chudidar Length', 'Waist', 'Hip', 'Upper Thigh', 'Thigh', 'Knee Round', 'Calf', 'Bottom'])
  for (const [type, field] of [['Dress', 'Dress Length'], ['Top', 'Top Length'], ['Shirt', 'Shirt Length'],
    ['3-piece Suit Set', 'Trouser Fork'], ['3-piece Suit Set', 'Trouser Waist'], ['Kurta Set (Salwar)', 'Salwar Bottom'],
    ['Kurta Set (Chudidar)', 'Chudidar Knee Round'], ['Maheshwari Suit Set', 'Trouser Length']]) {
    const fields = getStitchingMeasurementFields(type)
    assert.ok(fields.includes(field), `${type}: ${field}`)
    assert.equal(new Set(fields).size, fields.length)
  }
  assert.ok(getGarmentMeasurementFields('Kurta').includes('Bust'))
  assert.equal(stitchingMeasurementLabel('Trouser Knee Length'), 'Trouser Knee length (KL)')
})

test('kurta salwar sets include upper arm and front and back neck depths', () => {
  for (const type of ['Kurta Set (Salwar)', 'Kurta Salwar Set']) {
    const fields = getStitchingPresetFields(type)
    for (const name of ['Upper Arm', 'Neck Depth (F)', 'Neck Depth (B)']) assert.ok(fields.includes(name), `${type}: ${name}`)
  }
})

test('every stitching service exposes the entire measurement list in a consistent order', () => {
  const all = Array.from(new Set(Object.values(STITCHING_MEASUREMENTS).flat()))
  for (const type of ['', 'Alteration', 'Kurta', 'Blouse', 'Salwar', 'Skirt', 'Chudidar', 'Pants', 'Custom service']) {
    const fields = getStitchingMeasurementFields(type)
    assert.deepEqual(Array.from(fields.slice(0, all.length)), all, type)
    assert.equal(new Set(fields).size, fields.length)
  }
})

test('measurement groups retain every field exactly once including custom and historical values', () => {
  const fields = [...getStitchingMeasurementFields('Kurta'), 'Bust', 'Custom Length', 'Chest']
  const groups = groupStitchingMeasurements(fields)
  const upper = groups.find(group => group.name === 'Body & upper garment').fields
  assert.equal(upper[upper.indexOf('Sleeve Length') + 1], 'Sleeve Round')
  const result = groups.flatMap(group => group.fields)
  assert.equal(result.length, new Set(fields).size)
  assert.equal(new Set(result).size, result.length)
  for (const field of fields) assert.ok(result.includes(field))
  assert.ok(groups.find(group => group.name === 'Trouser & bottom').fields.includes('Trouser Knee Length'))
  assert.ok(groups.find(group => group.name === 'Blouse & skirt lengths').fields.includes('Front Length'))
})

test('duplicating a stitching job does not share mutable references or carry measurement confirmation', () => {
  const original = job({ measurements: { Chest: '38' }, measurementsConfirmed: true, designPhotos: ['design'], measurementPhotos: ['sheet'], addons: ['Lining'] })
  const copy = duplicateCheckoutJob(original, 'copy')
  assert.equal(copy.id, 'copy')
  assert.equal(copy.quantity, original.quantity)
  assert.equal(copy.serviceCharge, original.serviceCharge)
  assert.equal(copy.measurementsConfirmed, false)
  copy.measurements.Chest = '40'
  copy.addons.push('Pockets')
  copy.designPhotos.push('new')
  assert.equal(original.measurements.Chest, '38')
  assert.equal(original.addons.length, 1)
  assert.equal(original.designPhotos.length, 1)
})
test('changing stitching material preserves references, measurements and totals without copying or charging stock twice', () => {
  const service = job({ measurements: { Chest: '38' }, measurementUnit: 'cm', designPhotos: ['design'], measurementPhotos: ['measurements'] })
  const lines = [
    { id: 'black', stockId: 'fc_fab:black', name: 'Black Malai', qty: 2.5, price: 100, jobs: [service] },
    { id: 'set', stockId: 'fc_fab:set', name: '3pc suit set', qty: 1, price: 1000, jobs: [] },
  ]
  const total = checkoutTotals(lines, []).total
  const moved = moveCheckoutJob(lines, [], 'job', 'set')
  assert.equal(moved.lines[0].jobs.length, 0)
  assert.equal(moved.lines[1].jobs[0], service)
  assert.equal(checkoutTotals(moved.lines, moved.customerJobs).total, total)
  const own = moveCheckoutJob(moved.lines, moved.customerJobs, 'job', '')
  assert.equal(own.customerJobs[0], service)
  assert.equal(own.lines.flatMap(line => line.jobs).length, 0)
  const linked = moveCheckoutJob(own.lines, own.customerJobs, 'job', 'black')
  assert.equal(linked.customerJobs.length, 0)
  assert.equal(linked.lines[0].jobs[0], service)
  assert.equal(lines[0].jobs.length, 1)
  assert.throws(() => moveCheckoutJob(lines, [], 'job', 'missing'), /already added/)
  assert.throws(() => moveCheckoutJob(lines, [], 'missing', ''), /not found/)
  const ownFabric = { ...service, id: 'own', customerFabricPhotos: ['fabric'], customerFabricQty: '2 m' }
  const kept = moveCheckoutJob(lines, [ownFabric], 'own', '')
  assert.deepEqual(kept.customerJobs[0].customerFabricPhotos, ['fabric'])
  const toStock = moveCheckoutJob(lines, [ownFabric], 'own', 'set')
  assert.equal(toStock.lines[1].jobs[0].customerFabricPhotos, undefined)
  assert.equal(toStock.lines[1].jobs[0].customerFabricQty, undefined)
  assert.deepEqual(ownFabric.customerFabricPhotos, ['fabric'])
  assert.throws(() => validateCheckoutJobs([{ ...ownFabric, customerFabricPhotos: Array(5).fill('x') }]), /four customer fabric/)
})

test('unified receipt includes each sold item plus total service charge without double-counting material', () => {
  const receipt = orderReceipt({ orderNumber: 'U-1', customerName: 'Test', unifiedCheckout: true,
    items: [{ qty: 1, price: 1800, itemName: 'Malai Cotton Blue' }], garments: [job({ quantity: 2, serviceCharge: 1000 })], totalBill: 2850 })
  assert.equal(receipt.items.length, 3)
  assert.equal(receipt.items[1].itemName, 'Kurta × 2 (total)')
  assert.equal(receipt.items.reduce((sum, line) => sum + line.qty * line.price, 0), 2850)
  const legacy = orderReceipt({ orderNumber: 'L-1', customerName: 'Test', garments: [job({ quantity: 2 })] })
  assert.equal(legacy.items[0].itemName, 'Kurta')
})

test('historical order endpoint refuses unified edits, status changes and cancellation', async () => {
  const actualRequire = createRequire(import.meta.url)
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL
  const previousKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://fixture.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-fixture'
  try {
    let calls = 0
    const source = fs.readFileSync(new URL('../../src/app/api/fc/orders/route.ts', import.meta.url), 'utf8')
    const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } })
    const exports = {}
    new Function('require', 'exports', outputText)(name => {
      if (name === '@/lib/server-auth') return { getSessionUser: () => ({ role: 'admin', name: 'Test' }) }
      if (name === '@supabase/supabase-js') return { createClient: () => ({
        from: () => ({ select() { return this }, eq() { return this }, maybeSingle: async () => ({ data: { unifiedCheckout: true }, error: null }) }),
        rpc: async () => { calls++; throw new Error('Legacy stock RPC must not run') },
      }) }
      return (appModule(name) || actualRequire(name))
    }, exports)
    for (const action of ['edit', 'workflow', 'cancel']) {
      const response = await exports.POST({ json: async () => ({ action, orderId: '00000000-0000-4000-8000-000000000001', requestId: '00000000-0000-4000-8000-000000000002', updates: { status: 'Cutting' } }) })
      assert.equal(response.status, 409)
      assert.match((await response.json()).error, /Bills & stitching/)
    }
    assert.equal(calls, 0)
  } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl
    if (previousKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previousKey
  }
})
