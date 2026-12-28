import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node)
  ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]

function fixture(context, { denied = false, pending = false, unsupported = false, compact = false } = {}) {
  const calls = [], photos = [], states = [], refs = [], effects = []
  let stateIndex = 0, refIndex = 0, effectIndex = 0, disabled = false, resolveStream
  const stream = { getTracks: () => [{ stop: () => calls.push('stop') }] }
  const video = { videoWidth: 1600, videoHeight: 1200, srcObject: null, play: async () => calls.push('play') }
  const file = { click: () => calls.push('file-picker') }
  for (const [name, value] of Object.entries({
    navigator: { mediaDevices: unsupported ? undefined : { getUserMedia: async constraints => {
      calls.push(['getUserMedia', constraints])
      if (denied) throw new DOMException('Denied', 'NotAllowedError')
      if (pending) await new Promise(resolve => { resolveStream = resolve })
      return stream
    } } },
    document: { createElement: () => ({ getContext: () => ({ drawImage: () => calls.push('draw') }), toDataURL: () => 'data:image/jpeg;base64,camera' }) },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name)
    Object.defineProperty(globalThis, name, { configurable: true, value })
    context.after(() => previous ? Object.defineProperty(globalThis, name, previous) : delete globalThis[name])
  }
  const react = {
    useCallback: fn => fn,
    useState(initial) { const i = stateIndex++; if (!(i in states)) states[i] = initial; return [states[i], value => { states[i] = value }] },
    useRef(initial) { const i = refIndex++; return refs[i] ||= { current: i === 0 ? video : i === 2 ? file : initial } },
    useEffect(fn) { effects[effectIndex++] = fn },
  }
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync('src/components/readymade/QCPhotoCapture.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  new Function('require', 'module', 'exports', code)(name => name === 'react' ? react : require(name), module, module.exports)
  const render = () => { stateIndex = 0; refIndex = 0; effectIndex = 0; return nodes(module.exports.default({ label: 'chest', compact, disabled, onCapture: photo => photos.push(photo) })) }
  render()
  const cleanup = effects[0]()
  return { calls, photos, video, render, cleanup, resolve: () => resolveStream(),
    disable() { disabled = true; render(); effects[1]() },
    button: label => render().find(node => node.props?.['aria-label'] === label) }
}

test('Take photo opens a rear-camera preview, never gallery, and Capture returns the replacement photo and releases camera', async context => {
  const camera = fixture(context, { compact: true })
  assert.equal(camera.calls.length, 0)
  await camera.button('Take chest photo').props.onClick()
  assert.equal(camera.calls[0][0], 'getUserMedia')
  assert.equal(camera.calls[0][1].video.facingMode.ideal, 'environment')
  assert.equal(camera.video.srcObject !== null, true)
  assert.equal(camera.calls.includes('file-picker'), false)
  camera.render().find(node => node.type === 'video').props.onLoadedData()
  assert.equal(camera.button('Capture chest photo').props.disabled, false)
  camera.button('Capture chest photo').props.onClick()
  assert.deepEqual(camera.photos, ['data:image/jpeg;base64,camera'])
  assert.equal(camera.video.srcObject, null)
  assert.ok(camera.calls.includes('stop'))
  camera.cleanup()
})

test('denied permission shows actionable recovery rather than silently opening the gallery', async context => {
  const camera = fixture(context, { denied: true })
  await camera.button('Take chest photo').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  const tree = camera.render()
  assert.ok(tree.find(node => node.props?.role === 'alert'))
  assert.equal(camera.calls.includes('file-picker'), false)
  assert.deepEqual(camera.photos, [])
  camera.cleanup()
})

test('compact reference Camera uses live capture, while unsupported browsers report an error without opening a file picker', async context => {
  const camera = fixture(context, { compact: true, unsupported: true })
  assert.ok(camera.render().find(node => node.type === 'button' && node.props.children[1]?.props.children === 'Camera'))
  await camera.button('Take chest photo').props.onClick()
  assert.ok(camera.render().find(node => node.props?.role === 'alert'))
  assert.equal(camera.calls.includes('file-picker'), false)
  assert.deepEqual(camera.photos, [])
  camera.cleanup()
})

test('leaving the active photo section stops its live camera and disables capture', async context => {
  const camera = fixture(context, { compact: true })
  await camera.button('Take chest photo').props.onClick()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(camera.video.srcObject)
  camera.disable()
  assert.equal(camera.video.srcObject, null)
  assert.ok(camera.calls.includes('stop'))
  assert.equal(camera.button('Take chest photo').props.disabled, true)
  assert.deepEqual(camera.photos, [])
  camera.cleanup()
})

test('closing a ledger photo field during pending camera permission releases the eventual stream', async context => {
  const camera = fixture(context, { pending: true })
  camera.button('Take chest photo').props.onClick()
  camera.cleanup()
  camera.resolve()
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(camera.calls.includes('stop'))
  assert.equal(camera.calls.includes('play'), false)
  assert.deepEqual(camera.photos, [])
})
