import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compiled = ts.transpileModule(readFileSync('src/lib/style-search.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
const module = { exports: {} }
new Function('module', 'exports', compiled)(module, module.exports)
const { rankStyleMatches, uniqueStyleChoices } = module.exports
const names = list => list.map(item => item.name)

const products = ['Wrap Around Top', 'Dual Green Kurti', 'Sage Green Dual-Tone Top', 'Green Dual Block Print Midi Dress'].map(name => ({ name }))

test('phrase matches rank above word-only matches and unrelated styles are excluded', () => {
  assert.deepEqual(names(rankStyleMatches(products, 'green dual')), ['Green Dual Block Print Midi Dress', 'Sage Green Dual-Tone Top', 'Dual Green Kurti'])
})

test('words match in any order and punctuation is ignored', () => {
  assert.deepEqual(names(rankStyleMatches(products, 'midi  GREEN')), ['Green Dual Block Print Midi Dress'])
  assert.equal(rankStyleMatches(products, '').length, 4)
})

test('duplicate catalogue rows have one key per selectable value without hiding aliases', () => {
  const catalogue = [
    { id: 'green', name: 'Green Dual Midi Dress' },
    { id: 'green', name: 'Green Dual Midi Dress' },
    { id: 'green', name: 'Green Wrap Dress' },
    { id: 'black', name: 'Black Dual Midi Dress' },
  ]
  const byName = (query) => uniqueStyleChoices(rankStyleMatches(catalogue, query), item => item.name).map(([key]) => key)
  assert.deepEqual(byName('green'), ['Green Dual Midi Dress', 'Green Wrap Dress'])
  assert.deepEqual(byName('dual dress'), ['Green Dual Midi Dress', 'Black Dual Midi Dress'])
  assert.deepEqual(uniqueStyleChoices(rankStyleMatches(catalogue, 'wrap'), item => item.id), [['green', catalogue[2]]])
})
