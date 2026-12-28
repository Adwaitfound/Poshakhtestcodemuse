import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync(new URL('../../src/lib/measurement-reading.ts', import.meta.url), 'utf8')
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 } })
const loaded = { exports: {} }
const workers = []
let deferCreate = false
let releaseCreate
const engine = {
  OEM: { LSTM_ONLY: 1 }, PSM: { SPARSE_TEXT: '11' },
  async createWorker(language, mode, options) {
    const worker = { options, terminated: 0, setParameters: async () => {},
      recognize: async () => ({ data: { text: 'Bust: 36' } }), terminate: async () => { worker.terminated++ } }
    workers.push(worker)
    if (deferCreate) await new Promise(resolve => { releaseCreate = resolve })
    return worker
  },
}
new Function('require', 'module', 'exports', outputText)(name => { if (name === 'tesseract.js') return engine; throw new Error(name) }, loaded, loaded.exports)
const { measurementSuggestions, reviewedMeasurements, validMeasurementCrop, readMeasurementImage } = loaded.exports

test('measurement OCR suggests only labelled values, preserves ambiguous shorthand and ignores billing/customer identifiers', () => {
  const rows = measurementSuggestions('Bust: 36\nWaist 30.5\nSleeve Length - 17 1/2\nL-42\nCF-14\nBN-9\nA-13/2\nName Sheetal\nPhone 9004563718\nBill No 005\nTotal 1200\n28/10/26', ['Bust', 'Waist', 'Sleeve Length', 'Dress Length'])
  assert.deepEqual(rows.slice(0, 3).map(row => [row.field, row.value]), [['Bust', '36'], ['Waist', '30.5'], ['Sleeve Length', '17 1/2']])
  assert.equal(rows.find(row => row.source === 'L-42').field, '')
  assert.equal(rows.find(row => row.source === 'A-13/2').value, '13/2')
  assert.equal(rows.length, 7)
})

test('poor handwriting or unlabelled numbers produce no invented measurements', () => {
  assert.deepEqual(measurementSuggestions('36 30 42\n????\nPoch 5s\nDress\n9004563718', ['Bust']), [])
  assert.equal(measurementSuggestions('Chest: 36', ['Bust'])[0].field, '')
})

test('review does not overwrite existing fields or choose unknown mappings implicitly', () => {
  const row = { source: 'Bust: 36', field: 'Bust', value: '36', selected: false }
  assert.deepEqual(reviewedMeasurements([row], { Waist: '30' }, false), {})
  assert.throws(() => reviewedMeasurements([{ ...row, selected: true }], { Bust: '34' }, false), /already has a value/)
  assert.deepEqual(reviewedMeasurements([{ ...row, selected: true }], { Bust: '34' }, true), { Bust: '36' })
  assert.throws(() => reviewedMeasurements([{ ...row, field: '', selected: true }], {}, true), /needs a field/)
  assert.throws(() => reviewedMeasurements([{ ...row, selected: true }, { ...row, selected: true }], {}, true), /only one value/)
})

test('crop must be bounded and nonempty', () => {
  assert.equal(validMeasurementCrop({ left: 10, top: 50, right: 90, bottom: 98 }), true)
  for (const crop of [{ left: -1, top: 0, right: 100, bottom: 100 }, { left: 70, top: 0, right: 60, bottom: 100 }, { left: 0, top: 0, right: 1, bottom: 100 }, { left: 0, top: NaN, right: 100, bottom: 100 }]) assert.equal(validMeasurementCrop(crop), false)
})

test('OCR uses same-origin engine/model and terminates its worker after reading', async () => {
  const result = await readMeasurementImage({}, () => {}, new AbortController().signal)
  assert.equal(result.data.text, 'Bust: 36')
  const worker = workers.at(-1)
  assert.equal(worker.options.workerPath, '/measurement-ocr/runtime/worker.min.js')
  assert.equal(worker.options.corePath, '/measurement-ocr/runtime/core.wasm.js')
  assert.equal(worker.options.langPath, '/measurement-ocr')
  assert.equal(worker.options.workerBlobURL, false)
  assert.equal(worker.terminated, 1)
})

test('cancel during model initialization rejects promptly and cleans up late worker', async () => {
  deferCreate = true
  const controller = new AbortController()
  const promise = readMeasurementImage({}, () => {}, controller.signal)
  await new Promise(resolve => setImmediate(resolve))
  controller.abort()
  await assert.rejects(promise, /cancelled/)
  releaseCreate()
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(workers.at(-1).terminated, 1)
  deferCreate = false
})
