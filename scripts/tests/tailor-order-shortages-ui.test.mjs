import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const React = require('react')
const { renderToStaticMarkup } = require('react-dom/server')
function render(report, error = '', loading = false, saving = false) {
  const states = [report, error, '', loading, saving]
  const hooks = { ...React, useState: () => [states.shift(), () => {}], useCallback: fn => fn,
    useEffect: () => {}, useRef: value => ({ current: value }) }
  const code = ts.transpileModule(readFileSync('src/components/readymade/TailorOrderShortages.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', code)(
    name => name === 'react' ? hooks : name === '@/lib/create-uuid' ? { createUuid: () => 'synthetic' } : require(name),
    module, module.exports,
  )
  return renderToStaticMarkup(React.createElement(module.exports.default, { onCreated: () => {} }))
}
const report = () => ({ revision:'a'.repeat(32), checkedAt:'2026-11-16T00:00:00Z', eligibleOrders:2,canApprove:true,issues:[],
  groups:[{key:'one',productId:'blue',product:'Blue dress',size:'M',demand:12,ready:3,queued:4,shortage:5,
    orders:[{id:'one',number:'S-1',platform:'Shopify',quantity:7},{id:'two',number:'A-1',platform:'Amazon',quantity:5}]}] })

test('shortage panel remains visible during loading, errors, empty demand and covered demand', () => {
  assert.match(render(null, '', true), /Checking orders, stock and queued work/)
  const error = render(null, 'Migration required')
  assert.match(error, /Order-based stitching suggestions/)
  assert.match(error, /role="alert"[^>]*>Migration required/)
  assert.match(render({ ...report(), groups:[],eligibleOrders:0 }), /No eligible unfulfilled order demand/)
  const covered = report(); covered.groups[0].shortage = 0
  assert.match(render(covered), /No extra stitching is suggested/)
  assert.match(render(covered), /disabled=""[^>]*>Approve &amp; create task/)
})
test('shortage panel displays actual output quantities, source orders and safe workflow caveats', () => {
  const html = render(report())
  for (const text of ['Ordered 12', 'Ready 3', 'Queued / live / QC 4', 'Suggested to make: 5', 'S-1', 'A-1',
    'Imported data, not a live Shopify/Amazon fetch', 'does not reserve stock or start production']) assert.ok(html.includes(text), text)
  assert.match(html, /<button[^>]*(?<!disabled="">)>Approve &amp; create task/)
})
test('mapping issues suppress numeric suggestions and disable creation; saving disables approval', () => {
  const blocked = { ...report(),canApprove:false,issues:[{source:'Shopify S-1',message:'Map SKU'}] }
  const html = render(blocked)
  assert.match(html, /Suggested to make: Review required/)
  assert.doesNotMatch(html, /Suggested to make: 5/)
  assert.match(html, /Shopify S-1: Map SKU/)
  assert.match(html, /disabled=""[^>]*>Approve &amp; create task/)
  assert.match(render(report(), '', false, true), /disabled=""[^>]*>Approve &amp; create task/)
})
