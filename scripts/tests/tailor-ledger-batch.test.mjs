import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const compiled = ts.transpileModule(readFileSync('src/lib/tailor-ledger-batch.ts', 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } }).outputText
const module = { exports: {} }
new Function('module', 'exports', compiled)(module, module.exports)
const { approveEach, parseBatchApprovalIds } = module.exports

test('one failed approval does not stop the others and results keep their order', async () => {
  let running = 0
  let peak = 0
  const results = await approveEach(['a', 'b', 'c', 'd', 'e'], async id => {
    running++
    peak = Math.max(peak, running)
    await new Promise(resolve => setTimeout(resolve, id === 'a' ? 20 : 5))
    running--
    if (id === 'c') throw new Error('Valid QC photo required: chest')
    return { id, qcStatus: 'approved', imageUrls: { chest: 'data:image/jpeg;base64,AAAA' } }
  }, 2)
  assert.equal(peak, 2)
  assert.deepEqual(results.map(item => [item.id, item.ok]), [['a', true], ['b', true], ['c', false], ['d', true], ['e', true]])
  assert.equal(results[2].error, 'Valid QC photo required: chest')
  assert.equal(results[0].document.imageUrls, undefined)
})

test('batch IDs are de-duplicated and limited', () => {
  assert.deepEqual(parseBatchApprovalIds(['x', ' x ', 'y']), ['x', 'y'])
  assert.equal(typeof parseBatchApprovalIds([]), 'string')
  assert.equal(typeof parseBatchApprovalIds(['x', 5]), 'string')
  assert.equal(typeof parseBatchApprovalIds(Array.from({ length: 51 }, (_, i) => `id-${i}`)), 'string')
})
