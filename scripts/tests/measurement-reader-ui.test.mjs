import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function compile(file, dependency, append = '') {
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + append, { compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2020, esModuleInterop: true } })
  const module = { exports: {} }
  new Function('require', 'module', 'exports', outputText)(dependency, module, module.exports)
  return module.exports
}
const helper = compile('src/lib/measurement-reading.ts', require)
function fixture(initial = {}) {
  const states = []
  let cursor = 0, applied, closed = false
  const React = {
    useState(initial) { const index = cursor++; if (!(index in states)) states[index] = initial; return [states[index], next => { states[index] = typeof next === 'function' ? next(states[index]) : next }] },
    useRef(value) { return { current: value } },
    useEffect() {},
  }
  const { Reader } = compile('src/components/fc/MeasurementImageReader.tsx', name => {
    if (name === 'react') return React
    if (name === '@/lib/measurement-reading') return helper
    return require(name)
  }, '\nexport { Reader }')
  const props = { photos: ['data:image/jpeg;base64,fixture'], fields: ['Bust', 'Waist'], measurements: { Bust: '34', Waist: '30' }, measurementUnit: 'in', instructions: 'Original design',
    onApply: (measurements, unit, instructions) => { applied = { measurements, unit, instructions } }, onClose: () => { closed = true }, ...initial }
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const render = () => { cursor = 0; return nodes(Reader(props)) }
  const label = name => render().find(node => node.props?.['aria-label'] === name)
  const button = name => render().find(node => node.type === 'button' && node.props.children === name)
  const change = (name, value) => label(name).props.onChange({ target: { value, checked: value } })
  return { render, label, button, change, result: () => ({ applied, closed }), alert: () => render().find(node => node.props?.role === 'alert')?.props.children }
}

test('local reader requires selection, explicit units and overwrite permission; apply leaves confirmation to parent', () => {
  const ui = fixture()
  ui.change('Raw measurement OCR text', 'Bust: 36')
  ui.button('Build suggestions from corrected text').props.onClick()
  assert.equal(ui.label('Use OCR suggestion 1').props.checked, false)
  ui.change('Use OCR suggestion 1', true)
  ui.button('Apply selected values as unconfirmed').props.onClick()
  assert.match(ui.alert(), /already has a value/)
  const overwrite = ui.render().find(node => node.type === 'input' && node.props.type === 'checkbox' && !node.props['aria-label'])
  overwrite.props.onChange({ target: { checked: true } })
  ui.button('Apply selected values as unconfirmed').props.onClick()
  assert.match(ui.alert(), /choose inches/)
  ui.change('Reviewed OCR measurement units', 'cm')
  ui.button('Apply selected values as unconfirmed').props.onClick()
  assert.match(ui.alert(), /without conversion/)
  ui.change('Reviewed OCR measurement units', 'in')
  ui.change('Reviewed OCR design instructions', 'Pockets on both sides')
  ui.button('Apply selected values as unconfirmed').props.onClick()
  assert.deepEqual(ui.result().applied, { measurements: { Bust: '36', Waist: '30' }, unit: 'in', instructions: 'Original design\nPockets on both sides' })
  assert.equal(ui.result().closed, true)
})

test('unknown shorthand must be explicitly mapped; notes-only import does not change units', () => {
  const ui = fixture({ measurements: {} })
  ui.change('Raw measurement OCR text', 'L-42')
  ui.button('Build suggestions from corrected text').props.onClick()
  assert.equal(ui.label('OCR field 1').props.value, '')
  ui.change('Use OCR suggestion 1', true)
  ui.button('Apply selected values as unconfirmed').props.onClick()
  assert.match(ui.alert(), /needs a field/)
  ui.change('Use OCR suggestion 1', false)
  ui.change('Reviewed OCR measurement units', 'cm')
  ui.change('Reviewed OCR design instructions', 'Side slit')
  ui.button('Apply selected values as unconfirmed').props.onClick()
  assert.deepEqual(ui.result().applied, { measurements: {}, unit: null, instructions: 'Original design\nSide slit' })
})
