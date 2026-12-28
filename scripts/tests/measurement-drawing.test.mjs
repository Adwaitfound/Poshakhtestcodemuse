import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
const text = node => node == null ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
async function fixture(value, options = {}) {
  const states = [], refs = [], layouts = []
  let resizeCallback
  const ResizeObserver = options.observeResize ? class {
    constructor(callback) { resizeCallback = callback }
    observe() {}
    disconnect() {}
  } : undefined
  let stateIndex = 0, refIndex = 0
  const react = {
    useState(initial) { const i = stateIndex++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    useRef(initial) { const i = refIndex++; return refs[i] ||= { current: initial } },
    useEffect() {},
    useLayoutEffect(fn) { layouts.push(fn) },
  }
  const source = ts.transpileModule(readFileSync('src/components/fc/MeasurementDrawing.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  const printed = []
  const printWindow = { close() {} }
  let frameId = 0
  const frames = new Map()
  const browser = { open: () => printWindow, location: { origin: 'http://localhost:3001' }, requestAnimationFrame(callback) { frames.set(++frameId, callback); return frameId }, cancelAnimationFrame(id) { frames.delete(id) } }
  new Function('require', 'module', 'exports', 'fetch', 'window', 'confirm', 'ResizeObserver', source)(name => name === 'react' ? react : name === '@/lib/drawing-copy-print' ? { openDrawingPrintView: options => printed.push(options) } : name === '@/lib/utils' ? { compressImage: options.compressImage || (async () => 'data:image/png;base64,YQ==') } : appModule(name) || require(name), module, module.exports, async () => ({ ok: !options.setupFails, json: async () => ({ advancedReady: true }) }), browser, () => true, ResizeObserver)
  let saved = [], closed = 0
  const references = [{ src: 'data:image/png;base64,YQ==', label: 'fabric', kind: 'fabric' }]
  const props = { value, references, details: { type: '<img onerror=alert(1)>', measurements: { Chest: '38' }, unit: 'in', confirmed: false, instructions: 'Test', garmentCharge: 500, billTotal: 900 },
    onSave: book => saved.push(book), onClose: () => { closed++ }, readOnly: false, advancedReady: true, ...options }
  const outer = module.exports.default(props)
  outer.props.children[0].props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  stateIndex = 0
  const opened = module.exports.default(props)
  if (options.setupFails) return { opened }
  const Dialog = opened.props.children[2].type
  states.length = 0
  const viewport = { scrollLeft: 0, scrollTop: 0, clientWidth: options.viewportWidth || 0, clientHeight: options.viewportHeight || 0,
    getBoundingClientRect() { return { left: 0, top: 0, right: this.clientWidth, bottom: this.clientHeight } } }
  const stage = { clientWidth: options.stageWidth || 0, clientHeight: options.stageHeight || 0 }
  let scale = 1, rotation = 0
  const screenMatrix = () => {
    const cos = Math.cos(rotation), sin = Math.sin(rotation), ratio = 297 / 210
    const unit = scale * 500 / (1000 * ratio)
    const a = cos * unit, b = sin * unit, c = -sin * unit, d = cos * unit
    const e = 250 * scale - viewport.scrollLeft - a * 500 * ratio - c * 500
    const f = 250 * scale / ratio - viewport.scrollTop - b * 500 * ratio - d * 500
    return { a, b, c, d, e, f }
  }
  const screenPoint = (x, y) => {
    const m = screenMatrix()
    return { clientX: m.a * x * 297 / 210 + m.c * y + m.e, clientY: m.b * x * 297 / 210 + m.d * y + m.f }
  }
  const canvas = {
    getBoundingClientRect() {
      if (options.observeResize) return { left: viewport.clientWidth / 2 - viewport.scrollLeft, top: viewport.clientWidth / 2 - viewport.scrollTop,
          right: viewport.clientWidth / 2 - viewport.scrollLeft + viewport.clientWidth * scale, bottom: viewport.clientWidth / 2 - viewport.scrollTop + viewport.clientWidth * scale * 210 / 297 }
      const corners = [[0, 0], [1000, 0], [0, 1000], [1000, 1000]].map(([x, y]) => screenPoint(x, y))
      const xs = corners.map(p => p.clientX), ys = corners.map(p => p.clientY)
      const left = Math.min(...xs), top = Math.min(...ys), right = Math.max(...xs), bottom = Math.max(...ys)
      return { left, top, right, bottom, width: right - left, height: bottom - top }
    },
    getScreenCTM() {
      const { a, b, c, d, e: actualE, f: actualF } = screenMatrix()
      const e = actualE + (options.screenMatrixOffset?.x || 0), f = actualF + (options.screenMatrixOffset?.y || 0)
      return { a, b, c, d, e, f, inverse() { const det = a * d - b * c; return { a: d / det, b: -b / det, c: -c / det, d: a / det, e: (c * f - d * e) / det, f: (b * e - a * f) / det } } }
    },
    setPointerCapture() {}, hasPointerCapture: () => true, cloneNode: () => ({ tag: 'svg', removeAttribute() {} }),
  }
  const render = () => {
    stateIndex = 0; refIndex = 0; layouts.length = 0
    const result = nodes(Dialog(props)), svg = result.find(node => node.type === 'svg' && node.props['aria-label'] === 'Drawing canvas')
    const wrapper = result.find(node => node.props?.children === svg)
    const padded = result.find(node => node.props?.children === wrapper)
    scale = parseFloat(padded.props.style.width) * parseFloat(svg.props.style.width) / 10000
    rotation = Number(svg.props.style.transform.match(/rotate\(([-.\d]+)deg\)/)[1]) * Math.PI / 180
    svg.ref.current = canvas
    result.find(node => node.props?.['aria-label'] === 'Drawing page viewport').ref.current = viewport
    result.find(node => node.props?.['aria-label'] === 'Drawing workspace').ref.current = stage
    layouts.forEach(fn => fn())
    return result
  }
  const button = label => render().find(n => n.type === 'button' && text(n) === label)
  const control = label => render().find(n => n.props?.['aria-label'] === label)
  const pointer = (kind, x, y, attributes = {}, overrides = {}) => control('Drawing page viewport').props[kind]({
    currentTarget: canvas, target: { getAttribute: name => attributes[name] ?? null }, button: 0, pointerId: 1, clientX: x, clientY: y, timeStamp: performance.now(), type: kind === 'onPointerUp' ? 'pointerup' : kind === 'onPointerCancel' ? 'pointercancel' : kind, preventDefault() {},
    ...overrides,
  })
  const canvasScale = () => { const result = render(), svg = result.find(node => node.type === 'svg' && node.props['aria-label'] === 'Drawing canvas'), wrapper = result.find(node => node.props?.children === svg), padded = result.find(node => node.props?.children === wrapper); return parseFloat(padded.props.style.width) * parseFloat(svg.props.style.width) / 100 }
  return { render, button, control, pointer, printed, viewport, canvasScale, screenPoint, frames, resize: (width, height) => { viewport.clientWidth = width; viewport.clientHeight = height; resizeCallback() }, launch: outer.props.children[0], get saved() { return saved }, get closed() { return closed } }
}

test('the design choice opens the editable board without an extra add-drawing button', async () => {
  const ui = await fixture(undefined, { trigger: 'Draw design', triggerClassName: 'design-choice' })
  assert.equal(text(ui.launch), 'Draw design')
  assert.equal(ui.launch.props.className, 'design-choice')
  assert.ok(ui.control('Drawing canvas'))
})

test('drawing setup errors are visible and do not open the editor', async () => {
  const ui = await fixture(undefined, { trigger: 'Draw design', setupFails: true })
  assert.ok(nodes(ui.opened).some(node => node.props?.role === 'alert' && text(node).includes('setup is not ready')))
  assert.ok(!ui.opened.props.children[2])
})

test('drawing saves editable strokes and can reopen and edit them', async () => {
  const ui = await fixture()
  ui.pointer('onPointerDown', 20, 30); ui.pointer('onPointerMove', 80, 90); ui.pointer('onPointerUp', 80, 90)
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes[0].points, [[40, 85], [160, 255]])
  const reopened = await fixture(ui.saved[0])
  reopened.pointer('onPointerDown', 10, 10); reopened.pointer('onPointerUp', 10, 10)
  reopened.control('Save drawing to job').props.onClick()
  assert.equal(reopened.saved[0].strokes.length, 2)
})

test('stroke previews are batched per frame without losing samples when a stroke ends', async () => {
  const ui = await fixture()
  ui.pointer('onPointerDown', 20, 30)
  ui.pointer('onPointerMove', 40, 50)
  ui.pointer('onPointerMove', 60, 70)
  assert.equal(ui.frames.size, 1)
  ui.pointer('onPointerUp', 60, 70)
  assert.equal(ui.frames.size, 0)
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes[0].points, [[40, 85], [80, 141], [120, 198]])
})

test('garment guides match the job, save as editable strokes and undo together', async () => {
  const { garmentOutline, validateMeasurementBook } = appModule('@/lib/measurement-book')
  assert.equal(garmentOutline('Kurta Set (Salwar)').label, 'Kurta and salwar')
  assert.equal(garmentOutline('Trousers').label, 'Trousers')
  assert.equal(garmentOutline('Skirt').label, 'Skirt')
  assert.equal(garmentOutline('Dress').label, 'Dress')
  assert.equal(garmentOutline('Custom alteration').label, 'Generic garment')
  const ui = await fixture(undefined, { details: { type: 'Skirt', measurements: {}, unit: 'in', confirmed: false, instructions: '' } })
  ui.button('Add skirt outline').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes, garmentOutline('Skirt').strokes)
  assert.equal(ui.saved[0].version, 1)
  assert.equal(validateMeasurementBook(ui.saved[0]), true)
  ui.button('Undo').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[1].strokes, [])
})

test('garment guides use the active visible layer and preserve existing drawing content', async () => {
  const original = { version: 1, layout: 'landscape', background: 'garment', images: [], strokes: [{ color: '#000000', width: 4, points: [[100, 100]] }] }
  const ui = await fixture(original, { details: { type: 'Blouse', measurements: {}, unit: 'in', confirmed: false, instructions: '' } })
  ui.button('Enable layers').props.onClick()
  ui.button('Add layer').props.onClick()
  ui.button('Hide layer').props.onClick()
  ui.button('Add blouse outline').props.onClick()
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('visible layer')))
  ui.button('Show layer').props.onClick()
  ui.button('Add blouse outline').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].background, 'garment')
  assert.deepEqual(ui.saved[0].strokes[0].points, original.strokes[0].points)
  assert.ok(ui.saved[0].strokes.slice(1).every(stroke => stroke.layerId === 'layer-2'))
})

test('zoom changes only the display and leaves saved drawing coordinates intact', async () => {
  const ui = await fixture()
  assert.equal(ui.canvasScale(), 100)
  ui.button('Zoom in').props.onClick()
  ui.button('Zoom in').props.onClick()
  assert.equal(ui.canvasScale(), 150)
  ui.pointer('onPointerDown', 30, 45); ui.pointer('onPointerUp', 30, 45)
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes[0].points, [[40, 85]])
  assert.equal('zoom' in ui.saved[0], false)
  const reopened = await fixture(ui.saved[0])
  assert.equal(reopened.canvasScale(), 100)
})

test('undo, redo and eraser modify strokes without affecting measurements', async () => {
  const ui = await fixture()
  ui.pointer('onPointerDown', 10, 10); ui.pointer('onPointerUp', 10, 10)
  ui.button('Undo').props.onClick(); ui.button('Redo').props.onClick()
  ui.button('Eraser').props.onClick()
  ui.pointer('onPointerDown', 10, 10, { 'data-stroke': '0' })
  ui.pointer('onPointerUp', 10, 10)
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes, [])
})

test('eraser removes only touched sections and undo restores the entire gesture', async () => {
  const value = { version: 1, layout: 'landscape', background: 'lined', images: [], strokes: [{ color: '#000000', width: 4, points: [[100, 500], [900, 500]] }] }
  const ui = await fixture(value)
  ui.button('Eraser').props.onClick()
  const start = ui.screenPoint(500, 400), end = ui.screenPoint(500, 600)
  ui.pointer('onPointerDown', start.clientX, start.clientY)
  ui.pointer('onPointerMove', end.clientX, end.clientY)
  ui.pointer('onPointerUp', end.clientX, end.clientY)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 2)
  assert.deepEqual(ui.saved[0].strokes[0].points[0], [100, 500])
  assert.deepEqual(ui.saved[0].strokes[1].points.at(-1), [900, 500])
  ui.button('Undo').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[1].strokes, value.strokes)
})

test('eraser clips long segments and preserves untouched strokes and images', () => {
  const { eraseMeasurementStrokes, validateMeasurementBook } = appModule('@/lib/measurement-book')
  const crossing = { color: '#000000', width: 4, points: [[100, 500], [900, 500]] }
  const untouched = { color: '#ff0000', width: 3, points: [[100, 100], [900, 100]] }
  const result = eraseMeasurementStrokes([crossing, untouched], [500, 300], [500, 700], 12)
  assert.equal(result.length, 3)
  assert.ok(result[0].points.at(-1)[0] < 500)
  assert.ok(result[1].points[0][0] > 500)
  assert.deepEqual(result[2], untouched)
  assert.deepEqual(eraseMeasurementStrokes([untouched], [500, 500], [500, 500], 12), [untouched])
  assert.equal(validateMeasurementBook({ version: 1, background: 'blank', strokes: result, images: [{ src: '/fabric.jpg', label: 'fabric', x: 10, y: 10, width: 100, height: 100 }] }), true)
})

test('legacy square drawings retain proportions on a landscape page', () => {
  const { A4_RATIO, landscapeMeasurementBook, validateMeasurementBook } = appModule('@/lib/measurement-book')
  const old = { version: 1, background: 'blank', strokes: [{ color: '#000000', width: 4, points: [[0, 0], [1000, 1000]] }], images: [{ src: '/fabric.jpg', label: 'fabric', x: 100, y: 200, width: 300, height: 300 }] }
  const converted = landscapeMeasurementBook(old)
  assert.equal(converted.layout, 'landscape')
  assert.ok(Math.abs((converted.strokes[0].points[1][0] - converted.strokes[0].points[0][0]) * A4_RATIO - 1000) < 2)
  assert.ok(Math.abs(converted.images[0].width * A4_RATIO - 300) < 2)
  assert.equal(validateMeasurementBook(converted), true)
  assert.equal(old.layout, undefined)
  assert.deepEqual(landscapeMeasurementBook(converted), converted)
})

test('move page mode does not draw and returns to pen mode', async () => {
  const ui = await fixture()
  assert.equal(ui.control('Drawing canvas').props.style.aspectRatio, '297 / 210')
  ui.button('Move page').props.onClick()
  ui.pointer('onPointerDown', 20, 30)
  ui.pointer('onPointerMove', 80, 90)
  ui.pointer('onPointerUp', 80, 90)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 0)
  ui.button('Moving page · tap to draw').props.onClick()
  ui.pointer('onPointerDown', 20, 30)
  ui.pointer('onPointerUp', 20, 30)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[1].strokes.length, 1)
})

test('the workspace fills the screen, centres the page and recentres or turns it on request', async () => {
  const ui = await fixture(undefined, { stageWidth: 360, stageHeight: 640 })
  ui.render(); ui.render()
  const padded = () => { const result = ui.render(), svg = result.find(node => node.type === 'svg' && node.props['aria-label'] === 'Drawing canvas'), wrapper = result.find(node => node.props?.children === svg); return result.find(node => node.props?.children === wrapper) }
  assert.equal(ui.control('Drawing page viewport').props.className.includes('inset-0'), true)
  assert.equal(padded().props.style.width, '344px', 'Page spans the phone width apart from a small margin')
  assert.equal(padded().props.style.padding, '320px 180px')
  assert.equal(ui.viewport.scrollLeft, 172)
  assert.ok(Math.abs(ui.viewport.scrollTop - 344 / (297 / 210) / 2) < 0.01)
  ui.viewport.scrollLeft = 0; ui.viewport.scrollTop = 0
  ui.button('Recentre').props.onClick()
  ui.render()
  assert.equal(ui.viewport.scrollLeft, 172)
  ui.render().find(node => node.props?.title === 'Turn page sideways').props.onClick()
  ui.render()
  const svg = ui.control('Drawing canvas')
  assert.match(svg.props.style.transform, /rotate\(90deg\)/)
  assert.ok(parseFloat(padded().props.style.width) > 340, 'A sideways page fills the portrait screen')
  ui.render().find(node => node.props?.title === 'Turn page sideways').props.onClick()
  assert.match(ui.control('Drawing canvas').props.style.transform, /rotate\(0deg\)/)
})

test('pen strokes keep the chosen brush opacity and invalid opacity is rejected', async () => {
  const ui = await fixture()
  ui.control('Brush opacity').props.onChange({ target: { value: '40' } })
  ui.pointer('onPointerDown', 20, 30); ui.pointer('onPointerMove', 60, 40); ui.pointer('onPointerUp', 60, 40)
  ui.control('Brush opacity').props.onChange({ target: { value: '100' } })
  ui.pointer('onPointerDown', 20, 80); ui.pointer('onPointerMove', 60, 90); ui.pointer('onPointerUp', 60, 90)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes[0].opacity, 0.4)
  assert.equal('opacity' in ui.saved[0].strokes[1], false)
  const { validateMeasurementBook } = appModule('@/lib/measurement-book')
  for (const opacity of [0, 1.5, '0.5']) assert.equal(validateMeasurementBook({ ...ui.saved[0], strokes: [{ ...ui.saved[0].strokes[0], opacity }] }), false)
})

test('touches outside the page do not draw', async () => {
  const ui = await fixture()
  ui.pointer('onPointerDown', 900, 900); ui.pointer('onPointerMove', 950, 950); ui.pointer('onPointerUp', 950, 950)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 0)
})

test('full-screen workspace fits the page and keeps extra tools in a dismissible panel', async () => {
  const ui = await fixture(undefined, { stageWidth: 800, stageHeight: 400 })
  ui.render()
  const result = ui.render(), svg = result.find(node => node.type === 'svg' && node.props['aria-label'] === 'Drawing canvas'), wrapper = result.find(node => node.props?.children === svg)
  assert.ok(Math.abs(parseFloat(result.find(node => node.props?.children === wrapper).props.style.width) - 384 * 297 / 210) < 0.01)
  assert.equal(ui.control('Drawing options').props.hidden, true)
  ui.button('More tools').props.onClick()
  assert.equal(ui.control('Drawing options').props.hidden, false)
  ui.button('Close tools').props.onClick()
  assert.equal(ui.control('Drawing options').props.hidden, true)
  ui.button('Colours').props.onClick()
  assert.equal(ui.control('Drawing colours').props.hidden, false)
  ui.pointer('onPointerDown', 100, 100)
  ui.pointer('onPointerMove', 140, 120)
  ui.pointer('onPointerUp', 140, 120)
  assert.equal(ui.control('Drawing colours').props.hidden, true)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved.at(-1).strokes.length, 0, 'Tapping the page to dismiss a panel does not draw')
})

test('zoomed pages can move without scrolling completely out of view', async () => {
  const ui = await fixture(undefined, { observeResize: true, viewportWidth: 360, viewportHeight: 255 })
  ui.button('Zoom in').props.onClick()
  const viewport = ui.control('Drawing page viewport')
  ui.viewport.scrollLeft = 220
  viewport.props.onScroll()
  assert.equal(ui.viewport.scrollLeft, 220)
  ui.viewport.scrollLeft = 600
  viewport.props.onScroll()
  assert.equal(ui.viewport.scrollLeft, 270)
})

test('two fingers zoom around their midpoint without leaving marks, then drawing resumes', async () => {
  const ui = await fixture()
  const touch = id => ({ pointerType: 'touch', pointerId: id })
  ui.pointer('onPointerDown', 100, 150, {}, touch(1))
  ui.pointer('onPointerDown', 200, 150, {}, touch(2))
  ui.pointer('onPointerMove', 300, 150, {}, touch(2))
  assert.equal(ui.canvasScale(), 200)
  assert.ok(Math.abs(ui.viewport.scrollLeft - 100) < 0.001)
  assert.ok(Math.abs(ui.viewport.scrollTop - 150) < 0.001)
  ui.pointer('onPointerUp', 300, 150, {}, touch(2))
  ui.pointer('onPointerMove', 120, 150, {}, touch(1))
  ui.pointer('onPointerUp', 120, 150, {}, touch(1))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 0)
  ui.pointer('onPointerDown', 200, 150, {}, touch(3))
  ui.pointer('onPointerUp', 200, 150, {}, touch(3))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[1].strokes.length, 1)
})

test('starting a pinch restores an unfinished erase and does not interrupt a stylus stroke', async () => {
  const original = { version: 1, layout: 'landscape', background: 'lined', images: [], strokes: [{ color: '#000000', width: 4, points: [[100, 500], [900, 500]] }] }
  const ui = await fixture(original)
  const touch = id => ({ pointerType: 'touch', pointerId: id })
  ui.button('Eraser').props.onClick()
  ui.pointer('onPointerDown', 250, 250, {}, touch(1))
  ui.pointer('onPointerDown', 350, 250, {}, touch(2))
  ui.pointer('onPointerUp', 350, 250, {}, touch(2))
  ui.pointer('onPointerUp', 250, 250, {}, touch(1))
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes, original.strokes)
  ui.button('Pen').props.onClick()
  ui.pointer('onPointerDown', 50, 50, {}, { pointerType: 'pen', pointerId: 7 })
  ui.pointer('onPointerDown', 100, 100, {}, touch(8))
  ui.pointer('onPointerUp', 100, 100, {}, touch(8))
  ui.pointer('onPointerMove', 75, 75, {}, { pointerType: 'pen', pointerId: 7 })
  ui.pointer('onPointerUp', 75, 75, {}, { pointerType: 'pen', pointerId: 7 })
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[1].strokes.length, 2)
  assert.equal(ui.saved[1].strokes[1].points.length, 2)
})

test('a resting palm cannot select, draw or block the pencil', async () => {
  const ui = await fixture()
  const touch = id => ({ pointerType: 'touch', pointerId: id })
  const pen = { pointerType: 'pen', pointerId: 7 }
  const root = ui.render().find(node => node.props?.role === 'dialog')
  assert.match(root.props.className, /select-none/)
  assert.equal(root.props.style.WebkitTouchCallout, 'none')
  ui.pointer('onPointerDown', 100, 100, {}, touch(1))
  ui.pointer('onPointerMove', 120, 120, {}, touch(1))
  ui.pointer('onPointerDown', 50, 50, {}, pen)
  let capturedPalm = false, stoppedPalm = false
  root.props.onPointerDownCapture({ pointerType: 'touch', preventDefault() { capturedPalm = true }, stopPropagation() { stoppedPalm = true } })
  assert.ok(capturedPalm && stoppedPalm)
  let prevented = false
  ui.pointer('onPointerDown', 150, 150, {}, { ...touch(2), preventDefault() { prevented = true } })
  assert.ok(prevented)
  ui.pointer('onPointerMove', 75, 75, {}, pen)
  ui.pointer('onPointerUp', 75, 75, {}, pen)
  ui.pointer('onPointerUp', 150, 150, {}, touch(2))
  ui.pointer('onPointerUp', 120, 120, {}, touch(1))
  ui.pointer('onPointerDown', 200, 150, {}, touch(3))
  ui.pointer('onPointerMove', 220, 150, {}, touch(3))
  ui.pointer('onPointerUp', 220, 150, {}, touch(3))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 1)
  assert.equal(ui.saved[0].strokes[0].points.length, 2)
})

test('palm contacts between pencil strokes cannot zoom, rotate, undo, or block the next stroke', async () => {
  const ui = await fixture()
  const pen = { pointerType: 'pen', pointerId: 7 }
  const touch = (pointerId, timeStamp) => ({ pointerType: 'touch', pointerId, timeStamp })
  ui.pointer('onPointerDown', 100, 100, {}, pen)
  ui.pointer('onPointerUp', 100, 100, {}, pen)
  assert.equal(ui.button('Pencil only · On').props['aria-pressed'], true)
  const before = ui.control('Drawing canvas').props.style.transform
  for (const move of [false, true]) {
    ui.pointer('onPointerDown', 100, 100, {}, touch(1, 100))
    ui.pointer('onPointerDown', 200, 100, {}, touch(2, 110))
    if (move) ui.pointer('onPointerMove', 100, 250, {}, touch(2, 120))
    ui.pointer('onPointerUp', 100, 250, {}, touch(2, 130))
    ui.pointer('onPointerUp', 100, 100, {}, touch(1, 140))
  }
  assert.equal(ui.canvasScale(), 100)
  assert.equal(ui.control('Drawing canvas').props.style.transform, before)
  ui.pointer('onPointerDown', 150, 100, {}, pen)
  ui.pointer('onPointerMove', 160, 110, {}, pen)
  ui.pointer('onPointerUp', 160, 110, {}, pen)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 2)
})

test('pencil mode cancels an earlier touch gesture and finger navigation can be explicitly re-enabled', async () => {
  const ui = await fixture()
  const touch = pointerId => ({ pointerType: 'touch', pointerId })
  ui.pointer('onPointerDown', 100, 100, {}, touch(1))
  ui.pointer('onPointerDown', 200, 100, {}, touch(2))
  const pen = { pointerType: 'pen', pointerId: 7 }
  ui.pointer('onPointerDown', 100, 120, {}, pen)
  ui.pointer('onPointerUp', 100, 120, {}, pen)
  ui.pointer('onPointerMove', 300, 100, {}, touch(2))
  assert.equal(ui.canvasScale(), 100)
  ui.pointer('onPointerUp', 300, 100, {}, touch(2))
  ui.pointer('onPointerUp', 100, 100, {}, touch(1))
  ui.button('Pencil only · On').props.onClick()
  ui.pointer('onPointerDown', 100, 150, {}, touch(3))
  ui.pointer('onPointerDown', 200, 150, {}, touch(4))
  ui.pointer('onPointerMove', 300, 150, {}, touch(4))
  assert.equal(ui.canvasScale(), 200)
  ui.pointer('onPointerUp', 300, 150, {}, touch(4))
  ui.pointer('onPointerUp', 100, 150, {}, touch(3))
  ui.pointer('onPointerDown', 150, 150, {}, touch(5))
  ui.pointer('onPointerMove', 160, 160, {}, touch(5))
  ui.pointer('onPointerUp', 160, 160, {}, touch(5))
  ui.pointer('onPointerDown', 200, 150, {}, pen)
  ui.pointer('onPointerUp', 200, 150, {}, pen)
  assert.equal(ui.button('Pencil only · On').props['aria-pressed'], true)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 3)
})

test('a pencil dismissing tools enables palm rejection and mouse drawing still works', async () => {
  const ui = await fixture()
  ui.button('More tools').props.onClick()
  const pen = { pointerType: 'pen', pointerId: 7 }
  ui.pointer('onPointerDown', 100, 100, {}, pen)
  ui.pointer('onPointerUp', 100, 100, {}, pen)
  assert.equal(ui.button('Pencil only · On').props['aria-pressed'], true)
  ui.pointer('onPointerDown', 100, 150, {}, { pointerType: 'mouse', pointerId: 1 })
  ui.pointer('onPointerUp', 100, 150, {}, { pointerType: 'mouse', pointerId: 1 })
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 1)
})

test('read-only pages keep finger navigation after a pencil contact', async () => {
  const ui = await fixture(undefined, { readOnly: true })
  ui.pointer('onPointerDown', 100, 100, {}, { pointerType: 'pen', pointerId: 7 })
  ui.pointer('onPointerUp', 100, 100, {}, { pointerType: 'pen', pointerId: 7 })
  const touch = pointerId => ({ pointerType: 'touch', pointerId })
  ui.pointer('onPointerDown', 100, 150, {}, touch(1))
  ui.pointer('onPointerDown', 200, 150, {}, touch(2))
  ui.pointer('onPointerMove', 300, 150, {}, touch(2))
  assert.equal(ui.canvasScale(), 200)
})

test('two- and three-finger taps undo and redo without treating a pinch as a tap', async () => {
  const ui = await fixture()
  ui.pointer('onPointerDown', 20, 20); ui.pointer('onPointerUp', 20, 20)
  const touch = (id, timeStamp) => ({ pointerType: 'touch', pointerId: id, timeStamp })
  ui.pointer('onPointerDown', 100, 100, {}, touch(1, 100))
  ui.pointer('onPointerDown', 180, 100, {}, touch(2, 120))
  ui.pointer('onPointerUp', 180, 100, {}, touch(2, 150))
  ui.pointer('onPointerUp', 100, 100, {}, touch(1, 160))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 0)
  ui.pointer('onPointerDown', 100, 100, {}, touch(3, 300))
  ui.pointer('onPointerDown', 150, 100, {}, touch(4, 310))
  ui.pointer('onPointerDown', 200, 100, {}, touch(5, 320))
  ui.pointer('onPointerUp', 200, 100, {}, touch(5, 330))
  ui.pointer('onPointerUp', 150, 100, {}, touch(4, 340))
  ui.pointer('onPointerUp', 100, 100, {}, touch(3, 350))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[1].strokes.length, 1)
  ui.pointer('onPointerDown', 100, 100, {}, touch(6, 500))
  ui.pointer('onPointerDown', 180, 100, {}, touch(7, 510))
  ui.pointer('onPointerMove', 240, 100, {}, touch(7, 520))
  ui.pointer('onPointerUp', 240, 100, {}, touch(7, 530))
  ui.pointer('onPointerUp', 100, 100, {}, touch(6, 540))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[2].strokes.length, 1)
})

test('pinch zoom stays within bounds and moves the page without altering the drawing', async () => {
  const ui = await fixture()
  const touch = id => ({ pointerType: 'touch', pointerId: id })
  ui.pointer('onPointerDown', 100, 150, {}, touch(1))
  ui.pointer('onPointerDown', 200, 150, {}, touch(2))
  ui.pointer('onPointerMove', 500, 150, {}, touch(2))
  assert.equal(ui.canvasScale(), 300)
  const before = ui.viewport.scrollLeft
  ui.pointer('onPointerMove', 120, 150, {}, touch(1))
  ui.pointer('onPointerMove', 520, 150, {}, touch(2))
  assert.equal(ui.canvasScale(), 300)
  assert.equal(ui.viewport.scrollLeft, before - 20)
  ui.pointer('onPointerMove', 130, 150, {}, touch(2))
  assert.equal(ui.canvasScale(), 100)
  ui.pointer('onPointerUp', 130, 150, {}, touch(2))
  ui.pointer('onPointerUp', 120, 150, {}, touch(1))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 0)
})

test('twisting two fingers rotates the view and drawing uses the rotated page coordinates', async () => {
  const ui = await fixture()
  const touch = id => ({ pointerType: 'touch', pointerId: id })
  ui.pointer('onPointerDown', 200, 200, {}, touch(1))
  ui.pointer('onPointerDown', 300, 200, {}, touch(2))
  ui.pointer('onPointerMove', 200, 300, {}, touch(2))
  assert.match(ui.control('Drawing canvas').props.style.transform, /rotate\(90deg\)/)
  ui.pointer('onPointerUp', 200, 300, {}, touch(2))
  ui.pointer('onPointerUp', 200, 200, {}, touch(1))
  const matrix = ui.control('Drawing canvas').ref.current.getScreenCTM()
  const x = matrix.a * (0.25 * 1000 * 297 / 210) + matrix.c * 500 + matrix.e
  const y = matrix.b * (0.25 * 1000 * 297 / 210) + matrix.d * 500 + matrix.f
  ui.pointer('onPointerDown', x, y, {}, { pointerType: 'pen', pointerId: 7 })
  ui.pointer('onPointerUp', x, y, {}, { pointerType: 'pen', pointerId: 7 })
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes[0].points, [[250, 500]])
  assert.equal('rotation' in ui.saved[0], false)
  ui.button('Fit page').props.onClick()
  assert.match(ui.control('Drawing canvas').props.style.transform, /rotate\(0deg\)/)
  assert.equal(ui.canvasScale(), 100)
})

test('pencil coordinates follow the rendered page, not an offset SVG matrix, after zoom, rotation and scrolling', async () => {
  const ui = await fixture(undefined, { screenMatrixOffset: { x: 90, y: -70 } })
  const pen = { pointerType: 'pen', pointerId: 7 }
  const expected = [[150, 200], [820, 750]]
  const draw = () => {
    ui.render()
    for (const [x, y] of expected) {
      const position = ui.screenPoint(x, y)
      ui.pointer('onPointerDown', position.clientX, position.clientY, {}, pen)
      ui.pointer('onPointerUp', position.clientX, position.clientY, {}, pen)
    }
  }
  draw()
  ui.button('Zoom in').props.onClick()
  ui.viewport.scrollLeft = 35; ui.viewport.scrollTop = 45
  draw()
  ui.render().find(node => node.props?.title === 'Turn page sideways').props.onClick()
  draw()
  ui.button('Pencil only · On').props.onClick()
  const touch = pointerId => ({ pointerType: 'touch', pointerId })
  ui.pointer('onPointerDown', 200, 200, {}, touch(1))
  ui.pointer('onPointerDown', 300, 200, {}, touch(2))
  ui.pointer('onPointerMove', 280, 250, {}, touch(2))
  ui.pointer('onPointerUp', 280, 250, {}, touch(2))
  ui.pointer('onPointerUp', 200, 200, {}, touch(1))
  draw()
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes.map(stroke => stroke.points[0]), [...expected, ...expected, ...expected, ...expected])
})

test('device images are added without losing edits made while the image loads', async () => {
  let resolve
  const ui = await fixture(undefined, { compressImage: () => new Promise(done => { resolve = done }) })
  ui.control('Add image from device').props.onChange({ target: { files: [{ type: 'image/png' }], value: 'photo' } })
  ui.pointer('onPointerDown', 20, 30); ui.pointer('onPointerUp', 20, 30)
  resolve('data:image/png;base64,YQ==')
  await new Promise(done => setImmediate(done))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 1)
  assert.equal(ui.saved[0].images[0].src, 'data:image/png;base64,YQ==')
  const reopened = await fixture(ui.saved[0])
  reopened.control('Save drawing to job').props.onClick()
  assert.equal(reopened.saved[0].images.length, 1)
})

test('an image finishing during a stroke waits for the stroke before being added', async () => {
  let resolve
  const ui = await fixture(undefined, { compressImage: () => new Promise(done => { resolve = done }) })
  ui.control('Add image from device').props.onChange({ target: { files: [{ type: 'image/png' }], value: 'photo' } })
  ui.pointer('onPointerDown', 20, 30)
  resolve('data:image/png;base64,YQ==')
  await new Promise(done => setImmediate(done))
  ui.pointer('onPointerMove', 80, 90)
  ui.pointer('onPointerUp', 80, 90)
  await new Promise(done => setImmediate(done))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes.length, 1)
  assert.equal(ui.saved[0].images.length, 1)
})

test('image load errors are displayed and do not add an image', async () => {
  const ui = await fixture(undefined, { compressImage: async () => { throw new Error('Unsupported file') } })
  ui.control('Add image from device').props.onChange({ target: { files: [{ type: 'image/png' }], value: 'photo' } })
  await new Promise(done => setImmediate(done))
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('Unsupported file')))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].images.length, 0)
})

test('fabric images are placed and moved within the page', async () => {
  const ui = await fixture()
  ui.button('Add fabric').props.onClick()
  await new Promise(done => setImmediate(done))
  assert.ok(ui.control('Selected drawing item'), 'A new photo is selected straight away')
  ui.pointer('onPointerDown', 25, 25, { 'data-image': '0' })
  ui.pointer('onPointerMove', 75, 100); ui.pointer('onPointerUp', 75, 100)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].images[0].x, 400)
  assert.equal(ui.saved[0].images[0].y, 512)
})

test('layers preserve older drawings and allow drawing and erasing independently', async () => {
  const original = { version: 1, layout: 'landscape', background: 'lined', images: [], strokes: [{ color: '#000000', width: 4, points: [[100, 500], [900, 500]] }] }
  const ui = await fixture(original)
  ui.button('Enable layers').props.onClick()
  ui.button('Add layer').props.onClick()
  ui.pointer('onPointerDown', 250, 50); ui.pointer('onPointerUp', 250, 50)
  ui.button('Eraser').props.onClick()
  ui.pointer('onPointerDown', 250, 250); ui.pointer('onPointerUp', 250, 250)
  ui.button('Hide layer').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  const book = ui.saved[0]
  assert.equal(book.version, 2)
  assert.deepEqual(book.strokes[0].points, original.strokes[0].points)
  assert.equal(book.strokes[0].layerId, 'layer-1')
  assert.equal(book.strokes[1].layerId, 'layer-2')
  assert.equal(book.layers[1].visible, false)
  const reopened = await fixture(book)
  assert.equal(reopened.render().filter(node => node.props?.['data-stroke'] === 1).length, 0)
  reopened.control('Active drawing layer').props.onChange({ target: { value: 'layer-2' } })
  reopened.button('Show layer').props.onClick()
  reopened.control('Save drawing to job').props.onClick()
  assert.equal(reopened.saved[0].layers[1].visible, true)
})

test('layer order and deletion are undoable without losing other layers', async () => {
  const ui = await fixture()
  ui.button('Enable layers').props.onClick()
  ui.pointer('onPointerDown', 50, 50); ui.pointer('onPointerUp', 50, 50)
  ui.button('Add layer').props.onClick()
  ui.pointer('onPointerDown', 100, 100); ui.pointer('onPointerUp', 100, 100)
  ui.button('Move layer backward').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].layers.map(layer => layer.id), ['layer-2', 'layer-1'])
  ui.button('Delete layer').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[1].strokes.map(stroke => stroke.layerId), ['layer-1'])
  ui.button('Undo').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[2].strokes.map(stroke => stroke.layerId), ['layer-1', 'layer-2'])
})

test('selecting and transforming an image upgrades it and removing it clears the selection', async () => {
  const ui = await fixture()
  ui.button('Add fabric').props.onClick()
  await new Promise(done => setImmediate(done))
  ui.button('Select item').props.onClick()
  ui.pointer('onPointerDown', 25, 25, { 'data-image': '0' })
  ui.pointer('onPointerUp', 25, 25)
  ui.button('Rotate right').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].version, 2)
  assert.equal(ui.saved[0].images[0].rotation, 15)
  ui.button('Remove placed image').props.onClick()
  assert.equal(ui.control('Selected drawing item'), undefined)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[1].images.length, 0)
})

test('text can be added, moved, edited and resized and persists on reopening', async () => {
  const ui = await fixture()
  ui.control('Drawing text').props.onChange({ target: { value: 'Front neckline' } })
  ui.button('Add text').props.onClick()
  ui.pointer('onPointerDown', 50, 60, { 'data-text': '0' })
  ui.pointer('onPointerMove', 100, 110); ui.pointer('onPointerUp', 100, 110)
  ui.control('Edit selected text').props.onChange({ target: { value: 'Back neckline' } })
  ui.button('Update text').props.onClick()
  ui.button('Larger').props.onClick()
  ui.button('Rotate right').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].texts[0], { text: 'Back neckline', x: 200, y: 261, size: 44, color: '#111827', rotation: 15, layerId: 'layer-1' })
  const reopened = await fixture(ui.saved[0])
  assert.ok(reopened.render().some(node => node.type === 'text' && text(node) === 'Back neckline'))
})

test('selection moves and transforms a stroke without changing another stroke', async () => {
  const original = { version: 1, layout: 'landscape', background: 'blank', images: [], strokes: [
    { color: '#000000', width: 4, points: [[100, 100], [200, 200]] },
    { color: '#ff0000', width: 4, points: [[500, 500], [600, 600]] },
  ] }
  const ui = await fixture(original)
  ui.button('Select item').props.onClick()
  ui.pointer('onPointerDown', 50, 50, { 'data-stroke': '0' })
  ui.pointer('onPointerMove', 100, 50); ui.pointer('onPointerUp', 100, 50)
  ui.button('Larger').props.onClick()
  ui.button('Rotate right').props.onClick()
  ui.control('Save drawing to job').props.onClick()
  assert.notDeepEqual(ui.saved[0].strokes[0].points, original.strokes[0].points)
  assert.deepEqual(ui.saved[0].strokes[1], original.strokes[1])
})

test('holding a roughly straight line refines it without changing unrelated marks', async () => {
  const ui = await fixture()
  ui.pointer('onPointerDown', 50, 50)
  ui.pointer('onPointerMove', 100, 101)
  ui.pointer('onPointerMove', 150, 150)
  await new Promise(resolve => setTimeout(resolve, 750))
  ui.pointer('onPointerUp', 150, 150)
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes[0].points, [[100, 141], [300, 424]])
})

test('shape assistance recognises closed rectangles and ovals but leaves irregular strokes alone', () => {
  const { snapMeasurementStroke } = appModule('@/lib/measurement-book')
  const stroke = points => ({ color: '#000000', width: 4, points })
  const rectangle = stroke([[100,100],[200,100],[300,100],[300,200],[300,300],[200,300],[100,300],[100,200],[100,100]])
  assert.equal(snapMeasurementStroke(rectangle).points.length, 5)
  const oval = stroke(Array.from({ length: 33 }, (_, i) => [Math.round(300 + 100 * Math.cos(i * Math.PI / 16)), Math.round(300 + 80 * Math.sin(i * Math.PI / 16))]))
  assert.equal(snapMeasurementStroke(oval).points.length, 49)
  const irregular = stroke([[10,10],[100,80],[30,150],[120,180],[80,220]])
  assert.deepEqual(snapMeasurementStroke(irregular), irregular)
})

test('advanced tools remain unavailable before the database upgrade', async () => {
  const ui = await fixture(undefined, { advancedReady: false })
  ui.button('Enable layers').props.onClick()
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('Advanced drawing setup is not ready')))
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].version, 1)
})

test('quick colours and adjustable pen width are saved as editable strokes', async () => {
  const ui = await fixture()
  ui.control('Pen colour #dc2626').props.onClick()
  ui.control('Drawing pen width').props.onChange({ target: { value: '17' } })
  ui.pointer('onPointerDown', 20, 30)
  ui.pointer('onPointerUp', 20, 30)
  ui.control('Save drawing to job').props.onClick()
  assert.equal(ui.saved[0].strokes[0].color, '#dc2626')
  assert.equal(ui.saved[0].strokes[0].width, 17)
  const reopened = await fixture(ui.saved[0])
  reopened.control('Save drawing to job').props.onClick()
  assert.deepEqual(reopened.saved[0], ui.saved[0])
})

test('coalesced stylus samples are retained and a second pointer cannot end the stroke', async () => {
  const ui = await fixture()
  ui.pointer('onPointerDown', 20, 30, {}, { pointerId: 7 })
  ui.pointer('onPointerMove', 80, 90, {}, { pointerId: 7, nativeEvent: { getCoalescedEvents: () => [{ clientX: 40, clientY: 50 }, { clientX: 60, clientY: 70 }] } })
  ui.pointer('onPointerUp', 80, 90, {}, { pointerId: 8 })
  ui.pointer('onPointerMove', 100, 110, {}, { pointerId: 7 })
  ui.pointer('onPointerUp', 100, 110, {}, { pointerId: 7 })
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes[0].points, [[40, 85], [80, 141], [120, 198], [160, 255], [200, 311]])
})

test('losing pointer capture finishes the active stroke and allows saving', async () => {
  const ui = await fixture()
  ui.pointer('onPointerDown', 20, 30)
  ui.pointer('onLostPointerCapture', 20, 30)
  ui.control('Save drawing to job').props.onClick()
  assert.deepEqual(ui.saved[0].strokes[0].points, [[40, 85]])
})

test('book schema rejects invalid or oversized pages and unsupported image URLs', () => {
  const { validateMeasurementBook } = appModule('@/lib/measurement-book')
  const image = { src: '/fabric.jpg', label: 'fabric', x: 0, y: 0, width: 100, height: 100 }
  const valid = { version: 1, background: 'lined', strokes: [], images: [image] }
  assert.equal(validateMeasurementBook(valid), true)
  assert.equal(validateMeasurementBook({ ...valid, images: [{ ...image, src: '//other.example/a' }] }), false)
  assert.equal(validateMeasurementBook({ ...valid, images: [{ ...image, src: 'javascript:alert(1)' }] }), false)
  assert.equal(validateMeasurementBook({ ...valid, images: Array(5).fill(image) }), false)
  assert.equal(validateMeasurementBook({ ...valid, strokes: [{ color: '#000000', width: 4, points: [[-1, 0]] }] }), false)
  assert.equal(validateMeasurementBook({ ...valid, images: [{ ...image, src: `data:image/png;base64,${'a'.repeat(1000001)}` }] }), false)
})

test('print preview receives the chosen copy, measurements and references', async () => {
  const ui = await fixture()
  ui.button('Print / Save PDF').props.onClick()
  assert.equal(ui.printed.at(-1).copy, 'tailor')
  assert.equal(ui.printed.at(-1).details.confirmed, false)
  assert.equal(ui.printed.at(-1).details.measurements.Chest, '38')
  assert.equal(ui.printed.at(-1).references[0].kind, 'fabric')
  ui.control('Drawing print format').props.onChange({ target: { value: 'thermal' } })
  ui.button('Print / Save PDF').props.onClick()
  assert.equal(ui.printed.at(-1).format, 'thermal')
  ui.control('Drawing print copy').props.onChange({ target: { value: 'customer' } })
  ui.button('Print / Save PDF').props.onClick()
  assert.equal(ui.printed.at(-1).copy, 'customer')
  assert.equal(ui.printed.at(-1).format, 'landscape')
  ui.control('Drawing print copy').props.onChange({ target: { value: 'poshakh' } })
  ui.button('Print / Save PDF').props.onClick()
  assert.equal(ui.printed.at(-1).copy, 'poshakh')
  assert.equal(ui.printed.at(-1).format, 'landscape')
})

test('receipt preview starts with the requested copy', async () => {
  for (const copy of ['tailor', 'customer', 'poshakh']) {
    const ui = await fixture(undefined, { readOnly: true, initialCopy: copy })
    assert.equal(ui.control('Drawing print copy').props.value, copy)
    ui.button('Print / Save PDF').props.onClick()
    assert.equal(ui.printed.at(-1).copy, copy)
  }
})

test('bill drawing copies open straight into the full copy preview', async () => {
  const ui = await fixture(undefined, { readOnly: true, initialCopy: 'tailor', initialPreview: true })
  const nodes = ui.render()
  assert.ok(nodes.some(node => node.props?.['aria-label'] === 'Drawing copy preview'))
  assert.ok(nodes.some(node => node.type === 'iframe'))
  assert.equal(ui.control('Preview print copy').props.value, 'tailor')
  ui.button('View drawing').props.onClick()
  assert.ok(!ui.render().some(node => node.props?.['aria-label'] === 'Drawing copy preview'))
})
