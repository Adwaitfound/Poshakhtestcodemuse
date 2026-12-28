import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function editor(file, props, internal) {
  const states = [], effects = []
  let cursor = 0, mounted = false
  const React = {
    useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    useEffect(fn) { if (!mounted) effects.push(fn) }, useMemo: fn => fn(), useRef: value => ({ current: value }),
  }
  const compiled = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true } }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled + (internal ? `\nexports.testEditor=${internal};` : ''))(name => {
    if (name === 'react') return React
    if (name === '@/lib/supabase') return {}
    if (name === '@/lib/utils' || name === '@/lib/scan-sale-handoff') return {}
    if (name.startsWith('.')) return { __esModule: true, default: () => null }
    if (name.startsWith('@/lib/') && !appModule(name)) {
      const dependency = { exports: {} }
      const output = ts.transpileModule(readFileSync(`src/${name.slice(2)}.ts`, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, esModuleInterop: true } }).outputText
      new Function('require', 'module', 'exports', output)(require, dependency, dependency.exports)
      return dependency.exports
    }
    return appModule(name) || require(name)
  }, module, module.exports)
  const Component = internal ? module.exports.testEditor : module.exports.default
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const render = () => { cursor = 0; return nodes(Component(props)) }
  render()
  mounted = true
  effects.forEach(fn => fn())
  return { render, change(label, value) { render().find(node => node.props?.['aria-label'] === label).props.onChange({ target: { value } }) } }
}

test('historical stitching editor saves changed date instead of spreading the old template date over it', () => {
  const saved = []
  const template = { id: 'legacy', customerName: 'Customer', orderDate: '2026-10-31', createdAt: '2026-11-01T00:00:00Z',
    status: 'Taken', garments: [{ type: 'Kurta', serviceCharge: 500 }], totalBill: 500, advancePaid: 0 }
  const ui = editor('src/components/fc/FCNewOrder.tsx', { editing: true, template, customers: [], prices: {}, fcFabrics: [], onSave: draft => saved.push(draft) })
  ui.change('Order business date', '2026-10-29')
  ui.render().find(node => node.type === 'button' && node.props.onClick && node.props.children === 'Save order changes').props.onClick()
  assert.equal(saved[0].orderDate, '2026-10-29')
  assert.equal(saved[0].createdAt, template.createdAt)
})

test('historical readymade date changes validate real days and preserve financial values', async () => {
  const saved = []
  const order = { orderDate: '2026-10-31', customerName: 'Customer', items: [], totalAmount: 500, paidAmount: 300 }
  const ui = editor('src/components/fc/FCOrders.tsx', { order, onSave: draft => saved.push(draft) }, 'ReadymadeBillEditor')
  ui.change('Bill order date', '2026-02-30')
  await ui.render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } })
  assert.equal(saved.length, 0)
  assert.ok(ui.render().some(node => node.props?.role === 'alert'))
  ui.change('Bill order date', '2026-10-29')
  await ui.render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [] } })
  assert.equal(saved[0].orderDate, '2026-10-29')
  assert.equal(saved[0].totalBill, 500)
  assert.equal(saved[0].advancePaid, 300)
})

test('historical editors switch sections without losing unsaved customer or payment changes', () => {
  const stitching = editor('src/components/fc/FCNewOrder.tsx', { editing: true, template: {
    customerName: 'Customer', status: 'Taken', garments: [{ type: 'Kurta', serviceCharge: 500 }], totalBill: 500, advancePaid: 0,
  }, customers: [], prices: {}, fcFabrics: [], onSave() {} })
  const ready = editor('src/components/fc/FCOrders.tsx', { order: {
    customerName: 'Customer', items: [{ itemName: 'Cloth', price: 500, qty: 1 }], totalBill: 500, advancePaid: 0,
  }, onSave() {} }, 'ReadymadeBillEditor')
  const click = (ui, label) => ui.render().find(node => node.type === 'button' && node.props.children === label).props.onClick()
  stitching.change('Order email', 'test@example.com')
  click(stitching, '03 Payment')
  assert.equal(stitching.render().find(node => node.props?.['aria-label'] === 'Order email').props.value, 'test@example.com')
  assert.equal(stitching.render().find(node => node.props?.['aria-label'] === 'Order payment method').props.value, 'Cash')
  ready.change('Bill customerName', 'Corrected customer')
  click(ready, 'Products')
  assert.equal(ready.render().find(node => node.props?.['data-edit-step'] === 'products').props.hidden, false)
  click(ready, 'Payment')
  assert.equal(ready.render().find(node => node.props?.['aria-label'] === 'Bill customerName').props.value, 'Corrected customer')
  assert.equal(ready.render().find(node => node.props?.['aria-label'] === 'Bill totalBill').props.value, 500)
})

test('historical readymade validation returns to the section containing the invalid field', async context => {
  const saved = []
  const ui = editor('src/components/fc/FCOrders.tsx', { order: {
    customerName: 'Customer', items: [{ itemName: 'Cloth', price: 500, qty: 1 }],
  }, onSave: value => saved.push(value) }, 'ReadymadeBillEditor')
  const previous = global.requestAnimationFrame
  global.requestAnimationFrame = callback => callback()
  context.after(() => { global.requestAnimationFrame = previous })
  let reported = false
  const invalid = { checkValidity: () => false, closest: () => ({ dataset: { editStep: 'customer' } }), reportValidity: () => { reported = true } }
  ui.render().find(node => node.type === 'button' && node.props.children === 'Payment').props.onClick()
  await ui.render().find(node => node.type === 'form').props.onSubmit({ preventDefault() {}, currentTarget: { querySelectorAll: () => [invalid] } })
  assert.equal(ui.render().find(node => node.props?.['data-edit-step'] === 'customer').props.hidden, false)
  assert.equal(reported, true)
  assert.deepEqual(saved, [])
})
