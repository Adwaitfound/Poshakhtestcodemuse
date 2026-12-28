import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
const descendants = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(descendants) : [node, ...descendants(node.props?.children)]
const text = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)

test('scanned guidance is advisory, never writes checkout prices, and a failed lookup remains nonblocking', async context => {
  const previous = global.fetch
  context.after(() => { global.fetch = previous })
  const states = [], refs = [], effects = []
  let stateIndex = 0, refIndex = 0
  const react = {
    useState(initial) { const i = stateIndex++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], value => { states[i] = typeof value === 'function' ? value(states[i]) : value }] },
    useRef(initial) { return refs[refIndex++] ||= { current: initial } },
    useEffect(effect) { effects.push(effect) },
  }
  const source = ts.transpileModule(readFileSync('src/components/StockPriceGuidance.tsx', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', source)(name => name === 'react' ? react : appModule(name) || require(name), module, module.exports)
  const render = () => { stateIndex = 0; refIndex = 0; effects.length = 0; return descendants(module.exports.default({ barcode: 'LABEL', storeId: 'fc', unit: 'metres' })) }
  const calls = []
  global.fetch = async (url, options) => { calls.push({ url, options }); return Response.json({ guidance: { price: 250, expiresAt: '2099-01-01T00:00:00Z' } }) }
  render(); effects[0](); await new Promise(resolve => setImmediate(resolve))
  const nodes = render()
  assert.ok(nodes.some(node => text(node).includes('per metre')))
  assert.ok(nodes.some(node => text(node).includes('checkout price does not change automatically')))
  assert.equal(calls.length, 1)
  assert.equal(calls[0].options.method, undefined)
  assert.ok(!nodes.some(node => node.type === 'button'))
  global.fetch = async () => Response.json({ error: 'Price guidance setup is unavailable. Standard checkout prices still apply.' }, { status: 503 })
  render(); effects[0](); await new Promise(resolve => setImmediate(resolve))
  assert.ok(render().some(node => node.props?.role === 'alert' && text(node).includes('Standard checkout prices still apply')))
})
