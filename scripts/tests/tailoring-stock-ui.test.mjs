import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function hooks() {
  const states = [], dependencies = [], cleanups = []
  let index = 0
  const pending = []
  return {
    reset() { index = 0 },
    flush() { pending.splice(0).forEach(effect => effect()) },
    cleanup() { cleanups.forEach(cleanup => cleanup?.()) },
    react: {
      useState(initial) {
        const position = index++
        if (!(position in states)) states[position] = typeof initial === 'function' ? initial() : initial
        return [states[position], value => { states[position] = typeof value === 'function' ? value(states[position]) : value }]
      },
      useRef(initial) { const position = index++; return states[position] ||= { current: initial } },
      useMemo(callback) { return callback() },
      useEffect(callback, deps) {
        const position = index++
        if (!dependencies[position] || deps.some((value, i) => dependencies[position][i] !== value)) {
          dependencies[position] = deps
          pending.push(() => { cleanups[position]?.(); cleanups[position] = callback() })
        }
      },
    },
  }
}
function load(path, overrides, globals = {}) {
  const module = { exports: {} }
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  }).outputText
  new Function('require', 'module', 'exports', ...Object.keys(globals), compiled)(
    name => overrides[name] || require(name), module, module.exports, ...Object.values(globals),
  )
  return module.exports
}
function elements(node) {
  if (Array.isArray(node)) return node.flatMap(elements)
  if (!node || typeof node !== 'object') return []
  return [node, ...elements(node.props?.children)]
}
const text = node => typeof node === 'string' || typeof node === 'number' ? String(node)
  : Array.isArray(node) ? node.map(text).join('') : node?.props ? text(node.props.children) : ''
const settle = () => new Promise(resolve => setImmediate(resolve))

test('Tailoring stock category mounts only the reference view, never stock actions or scanners', () => {
  const state = hooks()
  const Reference = () => null
  const componentSource = readFileSync('src/components/fc/FCFabrics.tsx', 'utf8')
  const imports = ts.createSourceFile('stock.tsx', componentSource, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    .statements.filter(ts.isImportDeclaration).map(node => node.moduleSpecifier.text)
  const overrides = Object.fromEntries(imports.filter(name => name !== 'react' && name !== 'lucide-react')
    .map(name => [name, { __esModule: true, default: () => null }]))
  overrides.react = state.react
  overrides['@/lib/product-categories'] = load('src/lib/product-categories.ts', {})
  overrides['../ProductCategorySelect'] = { __esModule: true, default: () => null, useProductCategories: () => ({ names: [], error: '' }) }
  overrides['../InvoicePicker'] = { __esModule: true, default: () => null, InvoicePickerProvider: ({ children }) => children }
  overrides['./TailoringStock'] = { __esModule: true, default: Reference }
  overrides['@/lib/offline-colour-stock'] = load('src/lib/offline-colour-stock.ts', {})
  const Inventory = load('src/components/fc/FCFabrics.tsx', overrides).default
  const fabrics = [{ id: 'sellable', name: 'Existing fabric', itemType: 'Fabric', stockMeters: 3, sellingPrice: 100 }]
  let hideMoney = false
  const render = () => {
    state.reset()
    const wrapper = Inventory({ fabrics, storeId: 'br', isAdmin: true, hideMoney })
    return wrapper.props.children.type(wrapper.props.children.props)
  }
  const original = render()
  assert.match(text(original), /Selling Value/)
  hideMoney = true
  assert.doesNotMatch(text(render()), /Selling Value|Total Purchase Cost|capital invested in stock/)
  assert.match(text(render()), /Existing fabric/)
  hideMoney = false
  assert.equal(elements(original).filter(node => node.type === Reference).length, 0)
  const category = elements(original).find(node => node.type === 'button' && text(node).includes('Tailoring stock'))
  assert.ok(category)
  category.props.onClick()
  const reference = render()
  assert.equal(elements(reference).find(node => node.type === Reference).props.storeId, 'br')
  assert.ok(elements(reference).filter(node => typeof node.type === 'string').every(node => node.type !== 'input' && node.type !== 'select'))
  assert.doesNotMatch(text(reference), /Print All|Add Item|Group existing|Select \(send|Selling Value|Out of Stock/)
  assert.equal(elements(reference).filter(node => typeof node.type === 'function').length, 1)
  elements(reference).find(node => node.type === 'button' && text(node).endsWith('All1')).props.onClick()
  assert.match(text(render()), /Print All/)
  assert.equal(fabrics.length, 1)
})

test('reference receipts load lazily on mount, render received details and handle empty stores', async () => {
  const state = hooks(), requests = []
  const Stock = load('src/components/fc/TailoringStock.tsx', { react: state.react }, {
    fetch: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })),
  }).default
  let storeId = 'fc'
  const render = () => { state.reset(); return Stock({ storeId }) }
  assert.match(text(render()), /Loading tailoring stock/)
  assert.equal(requests.length, 0)
  state.flush()
  assert.equal(requests[0].url, '/api/fc/tailoring-stock?storeId=fc')
  assert.equal(requests[0].options.credentials, 'include')
  assert.equal(requests[0].options.cache, 'no-store')
  requests[0].resolve({ ok: true, json: async () => ({ receipts: [{
    id: 'reference', productName: 'Setup kurta', sizes: { S: 2, M: 1 }, quantity: 3,
    createdAt: '2026-10-31T08:00:00Z',
  }] }) })
  await settle()
  const loaded = render()
  assert.match(text(loaded), /Setup kurta/)
  assert.match(text(loaded), /Received quantity: 3/)
  assert.match(text(loaded), /S: 2 · M: 1/)
  assert.equal(elements(loaded).find(node => node.type === 'time').props.dateTime, '2026-10-31T08:00:00Z')
  assert.equal(elements(loaded).filter(node => node.type === 'button').length, 0)
  storeId = 'br'
  render()
  state.flush()
  assert.equal(requests[0].options.signal.aborted, true)
  assert.doesNotMatch(text(render()), /Setup kurta/)
  requests[1].resolve({ ok: true, json: async () => ({ receipts: [] }) })
  await settle()
  assert.match(text(render()), /No tailoring stock received at BR yet/)
  state.cleanup()
})

test('reference fetch errors offer retry and stale/unmounted requests cannot replace current data', async () => {
  const state = hooks(), requests = []
  const Stock = load('src/components/fc/TailoringStock.tsx', { react: state.react }, {
    fetch: (url, options) => new Promise(resolve => requests.push({ url, options, resolve })),
  }).default
  let storeId = 'fc'
  const render = () => { state.reset(); return Stock({ storeId }) }
  render()
  state.flush()
  requests[0].resolve({ ok: false, json: async () => ({ error: 'Service unavailable' }) })
  await settle()
  const failed = render()
  assert.match(text(failed), /Service unavailable/)
  elements(failed).find(node => node.type === 'button' && text(node) === 'Retry').props.onClick()
  render()
  state.flush()
  assert.match(text(render()), /Loading tailoring stock/)
  storeId = 'br'
  render()
  state.flush()
  requests[2].resolve({ ok: true, json: async () => ({ receipts: [] }) })
  await settle()
  requests[1].resolve({ ok: true, json: async () => ({ receipts: [{ id: 'stale', productName: 'Wrong store' }] }) })
  await settle()
  assert.match(text(render()), /No tailoring stock received at BR yet/)
  assert.doesNotMatch(text(render()), /Wrong store/)
  state.cleanup()
  assert.equal(requests[2].options.signal.aborted, true)
})
