import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(file, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true,
  } }).outputText
  new Function('require', 'module', 'exports', code)(name => overrides[name] || require(name), module, module.exports)
  return module.exports
}
const helper = load('src/lib/scanner-camera.ts')
const nodes = n => !n || typeof n !== 'object' ? [] : Array.isArray(n) ? n.flatMap(nodes) : [n, ...nodes(n.props?.children)]
const text = n => n == null || typeof n === 'boolean' ? '' : typeof n !== 'object' ? String(n) : Array.isArray(n) ? n.map(text).join('') : text(n.props?.children)
const tick = () => new Promise(resolve => setImmediate(resolve))

test('permission guidance preserves library string errors and distinguishes blocked, busy and insecure cameras', () => {
  assert.match(helper.scannerCameraError('NotAllowedError : Permission denied'), /Android Chrome.*Permissions.*Android Settings/)
  assert.match(helper.scannerCameraError(new DOMException('Denied', 'NotAllowedError')), /Retry camera/)
  assert.match(helper.scannerCameraError('NotReadableError: Could not start video source'), /Close other camera/)
  assert.match(helper.scannerCameraError(new DOMException('No device', 'NotFoundError')), /No usable camera/)
  assert.match(helper.scannerCameraError(new Error('HTTPS required')), /https:\/\/app.poshakhfabrics.com/)
  assert.match(helper.scannerCameraError('Unexpected device failure'), /Unexpected device failure/)
})

function fixture(context, { failure, secure = true, media = true, pending = false, granted = false, photoFailure } = {}) {
  const windowBefore = Object.getOwnPropertyDescriptor(globalThis, 'window')
  const navigatorBefore = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { isSecureContext: secure } })
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { mediaDevices: media ? { getUserMedia() {} } : undefined, permissions: { query: async () => ({ state: granted ? 'granted' : 'prompt' }) } } })
  context.after(() => {
    for (const [name, descriptor] of [['window', windowBefore], ['navigator', navigatorBefore]]) {
      if (descriptor) Object.defineProperty(globalThis, name, descriptor)
      else delete globalThis[name]
    }
  })
  const states = [], refs = [], effects = [], calls = []
  let stateIndex = 0, refIndex = 0, effectIndex = 0, resolveStart, reject = failure
  const react = {
    useState(initial) { const i = stateIndex++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }] },
    useRef(initial) { return refs[refIndex++] ||= { current: initial } },
    useId() { return ':scanner:' },
    useEffect(fn, deps) {
      const i = effectIndex++, previous = effects[i]
      if (!previous || deps.some((value, j) => value !== previous.deps[j])) effects[i] = { fn, deps, cleanup: previous?.cleanup, changed: true }
    },
  }
  class Scanner {
    isScanning = false
    async start(constraints) {
      calls.push(['start', constraints])
      if (pending) await new Promise(resolve => { resolveStart = resolve })
      if (reject) { const failure = reject; reject = null; throw failure }
      this.isScanning = true
    }
    async stop() { calls.push(['stop']); this.isScanning = false }
    async scanFile(file, showImage) {
      calls.push(['photo', file, showImage])
      if (photoFailure) throw photoFailure
      return 'PHOTO-BARCODE'
    }
    clear() { calls.push(['clear']) }
  }
  const Component = load('src/components/ScanCapture.tsx', { react, '@/lib/scanner-camera': helper,
    'html5-qrcode': { Html5Qrcode: Scanner, Html5QrcodeSupportedFormats: {} } }).default
  const props = { onScanned: value => calls.push(['scan', value]) }
  const render = () => {
    stateIndex = 0; refIndex = 0; effectIndex = 0
    const tree = nodes(Component(props))
    for (const effect of effects) if (effect.changed) {
      effect.changed = false; effect.cleanup?.(); effect.cleanup = effect.fn()
    }
    return tree
  }
  return { calls, render, button: label => render().find(node => node.type === 'button' && text(node) === label),
    resolve: () => resolveStart(), unmount: () => effects.forEach(effect => effect.cleanup?.()) }
}

test('camera starts only on tap; denied permission has one-tap retry while typed input still works', async context => {
  const ui = fixture(context, { failure: 'NotAllowedError: Permission denied' })
  ui.render(); await tick()
  assert.equal(ui.calls.length, 0)
  ui.button('Start camera').props.onClick(); ui.render(); await tick(); ui.render(); await tick()
  assert.ok(ui.button('Retry camera'))
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('Android Chrome')))
  ui.button('Retry camera').props.onClick(); ui.render(); await tick()
  assert.deepEqual(ui.calls.filter(call => call[0] === 'start').at(-1)[1], { facingMode: 'environment' })
  assert.ok(ui.button('Stop camera'))
  ui.render().find(node => node.props?.['aria-label'] === 'Barcode or scanner input').props.onChange({ target: { value: 'TEST-CODE' } })
  ui.render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {} })
  await tick()
  assert.ok(ui.calls.some(call => call[0] === 'scan' && call[1] === 'TEST-CODE'))
  ui.button('Stop camera').props.onClick(); ui.render(); await tick()
  assert.equal(ui.calls.filter(call => call[0] === 'stop').length, 1)
  assert.equal(ui.render().find(node => node.props?.id === 'scan-scanner').props.hidden, true)
  ui.unmount()
})

test('closing during a pending permission request releases camera when it eventually starts', async context => {
  const ui = fixture(context, { pending: true })
  ui.button('Start camera').props.onClick(); ui.render(); await tick()
  ui.unmount()
  ui.resolve(); await tick()
  assert.deepEqual(ui.calls.map(call => call[0]), ['start', 'stop', 'clear'])
})

test('insecure pages never request a camera and show the secure production address', async context => {
  const ui = fixture(context, { secure: false })
  ui.button('Start camera').props.onClick(); ui.render(); await tick(); ui.render(); await tick()
  assert.equal(ui.calls.some(call => call[0] === 'start'), false)
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('https://app.poshakhfabrics.com')))
  ui.unmount()
})

test('browsers without capture support show an actionable error instead of crashing', async context => {
  const ui = fixture(context, { media: false })
  ui.button('Start camera').props.onClick(); ui.render(); await tick(); ui.render(); await tick()
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('not supported')))
  assert.equal(ui.calls.some(call => call[0] === 'start'), false)
  ui.unmount()
})

test('permission already granted reports Android-level blocking instead of asking for the same site permission', async context => {
  const ui = fixture(context, { failure: 'NotAllowedError: Permission denied', granted: true })
  ui.button('Start camera').props.onClick(); ui.render(); await tick(); ui.render(); await tick()
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('already has camera permission')))
  ui.unmount()
})

test('native phone camera photos decode locally and enter the same stock lookup flow after live permission denial', async context => {
  const ui = fixture(context, { failure: 'NotAllowedError: Permission denied' })
  ui.button('Start camera').props.onClick(); ui.render(); await tick(); ui.render(); await tick()
  const camera = ui.render().find(node => node.props?.['aria-label'] === 'Barcode camera photo')
  assert.equal(camera.props.capture, 'environment')
  camera.props.onChange({ currentTarget: { files: [{ name: 'barcode.jpg' }], value: 'barcode.jpg' } })
  ui.render(); await tick()
  assert.ok(ui.calls.some(call => call[0] === 'photo' && call[2] === false))
  assert.ok(ui.calls.some(call => call[0] === 'scan' && call[1] === 'PHOTO-BARCODE'))
  assert.equal(ui.calls.filter(call => call[0] === 'start').length, 1)
  ui.unmount()
})

test('unreadable phone-camera photo surfaces an error without adding a stock scan', async context => {
  const ui = fixture(context, { photoFailure: new Error('No barcode detected') })
  ui.render().find(node => node.props?.['aria-label'] === 'Barcode camera photo').props.onChange({ currentTarget: { files: [{}], value: 'photo.jpg' } })
  ui.render(); await tick()
  assert.ok(ui.render().some(node => node.props?.role === 'alert' && text(node).includes('No barcode detected')))
  assert.equal(ui.calls.some(call => call[0] === 'scan'), false)
  ui.unmount()
})
