import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { PDFDocument } from 'pdf-lib'

const require = createRequire(import.meta.url)
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6m0sAAAAASUVORK5CYII=', 'base64')
function load(path, globals, dependencies) {
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  new Function('module', 'exports', 'require', ...Object.keys(globals), compiled)(
    module, module.exports, name => dependencies[name] || require(name), ...Object.values(globals),
  )
  return module.exports
}

test('long bill PDF includes every vertical pixel exactly once, with safe filename and A4 pages', async () => {
  const slices = []
  let downloaded, closed = false
  const output = load('src/lib/offline-bill-output.ts', {
    Blob, Uint8Array,
    createImageBitmap: async () => ({ width: 1280, height: 6000, close: () => { closed = true } }),
    document: {
      createElement: () => ({
        getContext: () => ({ drawImage: (...args) => slices.push({ top: args[2], height: args[4] }) }),
        toDataURL: () => `data:image/png;base64,${png.toString('base64')}`,
      }),
    },
  }, {
    'html-to-image': { toBlob: async () => new Blob([png], { type: 'image/png' }) },
    './browser-document-output': { downloadDocument: (blob, filename) => { downloaded = { blob, filename } } },
  })

  test('JPEG bill contains the entire receipt with correct MIME, dimensions, quality and filename', async () => {
    let downloaded, closed = 0
    const canvas = {
      width: 0, height: 0,
      getContext: () => ({ fillRect: (x, y, width, height) => { assert.equal(width, 1280); assert.equal(height, 6000) }, drawImage: (_bitmap, x, y) => { assert.equal(x, 0); assert.equal(y, 0) } }),
      toBlob: (callback, type, quality) => { assert.equal(type, 'image/jpeg'); assert.equal(quality, 0.95); callback(new Blob(['jpeg'], { type })) },
    }
    const output = load('src/lib/offline-bill-output.ts', {
      Blob, File,
      createImageBitmap: async () => ({ width: 1280, height: 6000, close: () => { closed++ } }),
      document: { createElement: () => canvas },
    }, {
      'html-to-image': { toBlob: async () => new Blob([png], { type: 'image/png' }) },
      './browser-document-output': { downloadDocument: (blob, filename) => { downloaded = { blob, filename } } },
    })
    const paper = { offsetWidth: 640, scrollHeight: 3000, querySelectorAll: () => [] }
    await output.saveOfflineBillJpeg(paper, 'BR/123')
    assert.equal(downloaded.filename, 'Poshakh-bill-BR-123.jpg')
    assert.equal(downloaded.blob.type, 'image/jpeg')
    assert.equal(canvas.width, 1280)
    assert.equal(canvas.height, 6000)
    assert.equal(closed, 1)
    canvas.toBlob = callback => callback(null)
    await assert.rejects(output.createOfflineBillJpeg(paper, 'ERROR'), /JPEG could not be created/)
    assert.equal(closed, 2)
  })
  await output.saveOfflineBillPdf({ offsetWidth: 640, scrollHeight: 3000, querySelectorAll: () => [] }, 'BR/123')
  assert.equal(downloaded.filename, 'Poshakh-bill-BR-123.pdf')
  assert.equal(downloaded.blob.type, 'application/pdf')
  const pdf = await PDFDocument.load(await downloaded.blob.arrayBuffer())
  assert.equal(pdf.getPageCount(), 4)
  assert.deepEqual(pdf.getPages().map(page => page.getSize()), Array(4).fill({ width: 595.28, height: 841.89 }))
  let covered = 0
  for (const slice of slices) { assert.equal(slice.top, covered); covered += slice.height }
  assert.equal(covered, 6000)
  assert.equal(closed, true)
  slices.length = 0
  await output.saveOfflineBillPdf({
    offsetWidth: 640, scrollHeight: 3000,
    getBoundingClientRect: () => ({ top: 0 }),
    querySelectorAll: selector => selector === 'img' ? [] : [{ getBoundingClientRect: () => ({ top: 900, bottom: 1100 }) }],
  }, 'QR-TEST')
  assert.equal(slices[0].height, 1800)
  assert.ok(slices.some(slice => slice.top <= 1800 && slice.top + slice.height >= 2200), 'footer QR block stays on one page')
})

test('barcode PDF renders all queued sheets at the selected physical dimensions, not only preview', async () => {
  for (const [width, height] of [[101.6, 152.4], [104, 25], [38, 25]]) {
    const pages = [{ id: 1 }, { id: 2 }, { id: 3 }]
    const rendered = []
    let downloaded, removed = false
    const doc = {
      open() {}, write() {}, close() {},
      head: { appendChild() {} }, body: {}, fonts: { ready: Promise.resolve() },
      createElement: () => ({}),
      querySelectorAll: selector => { assert.equal(selector, '.page'); return pages },
    }
    const frame = { style: {}, contentDocument: doc, remove: () => { removed = true } }
    const output = load('src/lib/label-sheet-output.ts', {
      Blob, Uint8Array,
      document: { createElement: () => frame, body: { appendChild() {} } },
    }, {
      'html-to-image': { toBlob: async (element, options) => {
        rendered.push(element.id)
        assert.equal(options.pixelRatio, 3)
        return new Blob([png], { type: 'image/png' })
      } },
      './browser-document-output': { downloadDocument: (blob, filename) => { downloaded = { blob, filename } } },
    })
    await output.downloadLabelSheetPdf('<div class="page">All copies</div>', 'selected CSS', width, height)
    assert.deepEqual(rendered, [1, 2, 3])
    assert.equal(doc.body.innerHTML, '<div class="page">All copies</div>')
    assert.equal(downloaded.filename, 'Poshakh-barcode-labels.pdf')
    const pdf = await PDFDocument.load(await downloaded.blob.arrayBuffer())
    assert.equal(pdf.getPageCount(), 3)
    for (const page of pdf.getPages()) {
      assert.ok(Math.abs(page.getWidth() - width * 72 / 25.4) < 0.001)
      assert.ok(Math.abs(page.getHeight() - height * 72 / 25.4) < 0.001)
    }
    assert.equal(removed, true)
  }
})

test('failed barcode rendering cleans its temporary document and never downloads a partial PDF', async () => {
  let removed = false, downloaded = false
  const doc = {
    open() {}, write() {}, close() {}, head: { appendChild() {} }, body: {},
    fonts: { ready: Promise.resolve() }, createElement: () => ({}),
    querySelectorAll: () => [{}],
  }
  const frame = { style: {}, contentDocument: doc, remove: () => { removed = true } }
  const output = load('src/lib/label-sheet-output.ts', {
    document: { createElement: () => frame, body: { appendChild() {} } },
  }, {
    'html-to-image': { toBlob: async () => null },
    './browser-document-output': { downloadDocument: () => { downloaded = true } },
  })
  await assert.rejects(output.downloadLabelSheetPdf('content', '', 50, 25), /could not be rendered/)
  assert.equal(removed, true)
  assert.equal(downloaded, false)
})
