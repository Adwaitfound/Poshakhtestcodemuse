import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import { PDFArray, PDFDocument, decodePDFRawStream } from 'pdf-lib'
import { appModule } from './app-module.mjs'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || appModule(name) || (name === './label-pricing' ? appModule('@/lib/label-pricing') : require(name)), module, module.exports)
  return module.exports
}
const tags = load('src/lib/price-tag-pdf.ts')
const png = readFileSync('public/price-tags/front.png')
const backs = Object.fromEntries(['orange', 'red', 'green'].map(colour => [colour, readFileSync(`public/price-tags/${colour}.png`)]))
const sample = { barcode: 'POSH-U-TEST', name: 'Malai Cotton', category: 'Fabric', price: { amount: 1500, basis: 'cut_2_5m' } }
const contents = (pdf, page) => {
  const references = page.node.Contents()
  const streams = references instanceof PDFArray ? references.asArray() : [references]
  return streams.map(stream => Buffer.from(decodePDFRawStream(pdf.context.lookup(stream)).decode()).toString()).join('\n')
}

test('A3 layout has 25 true 2 x 3 inch tags, 3mm bleed and long-edge mirrored backs', () => {
  const l = tags.PRICE_TAG_LAYOUT
  assert.equal(l.width, 2 * 72); assert.equal(l.height, 3 * 72)
  assert.ok(Math.abs(l.pageWidth / 72 * 25.4 - 297) < 0.00001)
  assert.ok(Math.abs(l.pageHeight / 72 * 25.4 - 420) < 0.00001)
  assert.equal(l.perSheet, 25); assert.equal(l.bleed / 72 * 25.4, 3)
  for (let index = 0; index < 25; index++) {
    const front = tags.priceTagPosition(index), back = tags.priceTagPosition(index, true)
    assert.ok(Math.abs(front.x + back.x + l.width - l.pageWidth) < 0.00001)
    assert.equal(front.y, back.y)
    assert.ok(front.x - l.bleed > 0 && front.y - l.bleed > 0)
    assert.ok(front.x + l.width + l.bleed < l.pageWidth && front.y + l.height + l.bleed < l.pageHeight)
  }
  assert.throws(() => tags.priceTagPosition(25), /Invalid tag position/)
})

test('mixed backs are stable on copies/reprints and use all three designs', () => {
  const colours = new Set()
  for (let i = 0; i < 100; i++) {
    const barcode = `POSH-U-${i}`
    assert.equal(tags.priceTagBack(barcode, 'mixed'), tags.priceTagBack(barcode, 'mixed'))
    colours.add(tags.priceTagBack(barcode, 'mixed'))
  }
  assert.equal(colours.size, 3)
  for (const colour of Object.keys(backs)) assert.equal(tags.priceTagBack('anything', colour), colour)
  assert.throws(() => tags.priceTagBack('anything', 'blue'), /Choose/)
})

test('saved INR prices retain two decimals and reject missing data and excessive batches', () => {
  assert.equal(tags.priceTagAmount(sample.price), '₹1,500')
  assert.equal(tags.priceTagAmount({ amount: 1498.75, basis: 'cut_2_5m' }), '₹1,498.75')
  assert.doesNotThrow(() => tags.validatePriceTags([sample]))
  for (const patch of [{ name: '' }, { category: '' }, { barcode: '' }, { price: null }, { price: { amount: 0, basis: 'piece' } }]) {
    assert.throws(() => tags.validatePriceTags([{ ...sample, ...patch }]))
  }
  assert.throws(() => tags.validatePriceTags([]), /Select 1/)
  assert.throws(() => tags.validatePriceTags(Array(501).fill(sample)), /500/)
})

test('front renderer includes real name, category, size, rupee and price basis at 300dpi', () => {
  const before = globalThis.document
  const drawn = []
  const context = {
    drawImage() {}, fillRect() {},
    measureText(text) { return { width: text.length * 22 } },
    fillText(text, x, y) { drawn.push({ text, x, y }) },
  }
  const canvas = { width: 0, height: 0, getContext: () => context, toDataURL: () => `data:image/png;base64,${png.toString('base64')}` }
  globalThis.document = { createElement: () => canvas }
  try {
    assert.deepEqual(Buffer.from(tags.renderPriceTagFront({ ...sample, size: 'M' }, {})), png)
    assert.equal(canvas.width, 600); assert.equal(canvas.height, 900)
    for (const text of ['Malai Cotton', 'Fabric', 'Size M', '₹1,500', 'per 2.5 m']) assert.ok(drawn.some(entry => entry.text === text))
    drawn.length = 0
    tags.renderPriceTagFront({ ...sample, size: 'quantity', price: { amount: 600, basis: 'metre' } }, {})
    assert.ok(drawn.some(entry => entry.text === 'per metre'))
    assert.ok(!drawn.some(entry => entry.text.startsWith('Size ')))
    assert.throws(() => tags.renderPriceTagFront({ ...sample, name: 'x'.repeat(1000) }, {}), /too long/)
  } finally { globalThis.document = before }
})

test('PDF generation emits paired A3 pages, leaves unused slots blank and does not add stock', async () => {
  for (const count of [1, 25, 26]) {
    const entries = Array.from({ length: count }, (_, i) => ({ barcode: `POSH-U-${i}`, front: png }))
    const pdf = await PDFDocument.load(await tags.createPriceTagPdf(entries, backs, 'mixed'))
    assert.equal(pdf.getPageCount(), Math.ceil(count / 25) * 2)
    for (let index = 0; index < pdf.getPageCount(); index++) {
      const page = pdf.getPage(index)
      assert.equal(page.getWidth(), tags.PRICE_TAG_LAYOUT.pageWidth)
      assert.equal(page.getHeight(), tags.PRICE_TAG_LAYOUT.pageHeight)
      const expected = Math.min(25, count - Math.floor(index / 2) * 25)
      // Each image has the centre and eight clipped edge strips for bleed.
      assert.equal((contents(pdf, page).match(/ Do\b/g) || []).length, expected * 9)
      const position = tags.priceTagPosition(0, index % 2 === 1)
      assert.ok(contents(pdf, page).includes(`${position.x} ${position.y} 144 216 re`))
    }
  }
  await assert.rejects(tags.createPriceTagPdf([], backs, 'mixed'), /Select 1/)
})

test('label-price endpoint supplies saved product categories and preserves store visibility', async () => {
  let session = { role: 'fc', teamRole: 'staff', storeId: 'br' }
  const access = load('src/lib/team-access.ts')
  const pricing = load('src/lib/label-pricing.ts')
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL, previousKey = process.env.SUPABASE_SERVICE_ROLE_KEY
  process.env.NEXT_PUBLIC_SUPABASE_URL = 'https://test.invalid'
  process.env.SUPABASE_SERVICE_ROLE_KEY = 'test-only'
  let route
  try { route = load('src/app/api/barcode/label-prices/route.ts', {
    'next/server': { NextResponse: { json: (body, options) => Response.json(body, options) } },
    '@/lib/server-auth': { getSessionUser: () => session },
    '@/lib/team-access': access,
    '@/lib/label-pricing': pricing,
    '@supabase/supabase-js': { createClient: () => ({
      from(table) { return { select() { return this }, in() { return this }, order() { return this },
        async range() { return { data: [], error: null } },
        then(resolve) { return Promise.resolve({ data: table === 'inventory_units' ? [
          { barcode: 'br-label', product_id: 'p1', unit_type: 'outfit', location_type: 'br' },
          { barcode: 'online-label', product_id: 'p2', unit_type: 'outfit', location_type: 'online' },
        ] : [{ id: 'p1', type: 'Suit Set', sellingPrice: 2400 }, { id: 'p2', type: 'Outfit', sellingPrice: 1200 }], error: null }).then(resolve)
      } } },
    }) },
  }) } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl
    if (previousKey === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY
    else process.env.SUPABASE_SERVICE_ROLE_KEY = previousKey
  }
  const request = () => ({ json: async () => ({ barcodes: ['br-label', 'online-label'] }) })
  const response = await route.POST(request())
  assert.equal(response.status, 200)
  const result = await response.json()
  assert.deepEqual(result.prices, [{ barcode: 'br-label', category: 'Suit Set', price: { amount: 2400, basis: 'piece' } }])
  session = null
  assert.equal((await route.POST(request())).status, 401)
})

test('shared label flow exposes PDF download and mounts fresh receipt jobs only after labels arrive', () => {
  const modal = readFileSync('src/components/PhysicalLabelsModal.tsx', 'utf8')
  assert.match(modal, /Download A3 price tags/)
  assert.match(modal, /import\('@\/lib\/price-tag-pdf'\)/)
  for (const file of ['src/components/AddItem.tsx', 'src/components/Inventory.tsx']) {
    assert.match(readFileSync(file, 'utf8'), /physicalLabels\.length > 0 && <PhysicalLabelsModal/)
  }
  assert.match(readFileSync('src/components/AddItem.tsx', 'utf8'), /if \(!hasReceiptLabels && onSuccess\) onSuccess\(\)/)
})

const labelNodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(labelNodes) : [node, ...labelNodes(node.props?.children)]
const labelText = node => node == null || typeof node === 'boolean' ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(labelText).join('') : labelText(node.props?.children)
async function labelFixture(context, labels, invalid = new Set(), fetchPrices) {
  const states = [], effects = [], outputs = {}
  let cursor = 0
  const react = {
    useState(initial) { const i = cursor++; if (!(i in states)) states[i] = typeof initial === 'function' ? initial() : initial; return [states[i], next => { states[i] = typeof next === 'function' ? next(states[i]) : next }] },
    useMemo: create => create(), useEffect: effect => effects.push(effect),
  }
  context.mock.method(global, 'fetch', fetchPrices || (async (_, options) => Response.json({
    prices: JSON.parse(options.body).barcodes.map(barcode => ({
      barcode, category: invalid.has(barcode) ? '' : 'Kurta', price: invalid.has(barcode) ? null : { amount: 1250, basis: 'piece' },
      ...(invalid.has(barcode) ? { error: 'Selling price not set' } : {}),
    })),
  })))
  const source = ts.transpileModule(readFileSync('src/components/PhysicalLabelsModal.tsx', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', source)(name => ({
    react,
    qrcode: { default: { toDataURL: async barcode => `data:image/png;base64,${Buffer.from(barcode).toString('base64')}` } },
    '@/lib/label-pricing': appModule('@/lib/label-pricing'),
    '@/lib/browser-document-output': { openDocumentPrintView: (_, __, html) => { outputs.print = html } },
    '@/lib/label-sheet-output': { downloadLabelSheetPdf: async html => { outputs.barcodePdf = html } },
    '@/lib/price-tag-pdf': { downloadPriceTagPdf: async entries => { outputs.tags = entries } },
  }[name] || require(name)), module, module.exports)
  const render = () => { cursor = 0; effects.length = 0; return labelNodes(module.exports.default({ labels, onClose() {} })) }
  const button = name => render().find(node => node.type === 'button' && labelText(node).trim() === name)
  const control = name => render().find(node => node.props?.['aria-label'] === name)
  const click = async name => {
    const node = button(name); assert.ok(node, name); assert.equal(!!node.props.disabled, false, name)
    await node.props.onClick(); await new Promise(resolve => setImmediate(resolve))
  }
  render(); effects[0](); effects[3]()
  await new Promise(resolve => setImmediate(resolve))
  return { render, button, control, click, outputs }
}

test('large label jobs fetch prices in bounded parallel batches before enabling one combined print', async context => {
  const pending = []
  const labels = Array.from({ length: 801 }, (_, index) => ({ barcode: `CODE-${index}`, itemName: `Fabric ${index}` }))
  const ui = await labelFixture(context, labels, new Set(), async (_, options) =>
    new Promise(resolve => pending.push({ barcodes: JSON.parse(options.body).barcodes, resolve })))
  assert.equal(pending.length, 4)
  assert.ok(pending.every(batch => batch.barcodes.length === 200))
  assert.ok(ui.button('Download barcode PDF').props.disabled)
  const finish = batches => batches.forEach(batch => batch.resolve(Response.json({
    prices: batch.barcodes.map(barcode => ({ barcode, category: 'Fabric', price: { amount: 400, basis: 'metre' } })),
  })))
  finish(pending.splice(0))
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(pending.length, 1)
  assert.deepEqual(pending[0].barcodes, ['CODE-800'])
  finish(pending.splice(0))
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(ui.button('Print 801 priced labels'))
  await ui.click('Download barcode PDF')
  assert.equal((ui.outputs.barcodePdf.match(/class="label"/g) || []).length, 801)
  assert.ok(ui.outputs.barcodePdf.includes('CODE-0') && ui.outputs.barcodePdf.includes('CODE-800'))
})

test('a failed price batch prevents printing a partial label job', async context => {
  const pending = []
  const labels = Array.from({ length: 401 }, (_, index) => ({ barcode: `CODE-${index}`, itemName: 'Fabric' }))
  const ui = await labelFixture(context, labels, new Set(), async (_, options) =>
    new Promise(resolve => pending.push({ barcodes: JSON.parse(options.body).barcodes, resolve })))
  assert.equal(pending.length, 3)
  pending[0].resolve(Response.json({ error: 'Price service unavailable' }, { status: 503 }))
  pending.slice(1).forEach(batch => batch.resolve(Response.json({
    prices: batch.barcodes.map(barcode => ({ barcode, category: 'Fabric', price: { amount: 400, basis: 'metre' } })),
  })))
  await new Promise(resolve => setImmediate(resolve))
  assert.ok(labelText(ui.render()).includes('Price service unavailable'))
  assert.ok(ui.button('Download barcode PDF').props.disabled)
  assert.ok(ui.button('Print 0 priced labels').props.disabled)
})

test('label size selection filters print, barcode PDF and A3 tags without changing original barcodes', async context => {
  const labels = [
    { barcode: 'SIZE-M-1', itemName: 'Kurta', size: 'M' }, { barcode: 'SIZE-L-1', itemName: 'Kurta', size: 'L' },
    { barcode: 'SIZE-M-2', itemName: 'Kurta', size: 'M' }, { barcode: 'SIZE-XL-1', itemName: 'Kurta', size: 'XL' },
  ]
  const original = structuredClone(labels)
  const ui = await labelFixture(context, labels)
  assert.ok(ui.button('Print 4 priced labels'))
  await ui.click('Clear sizes')
  assert.ok(ui.button('Print 0 priced labels').props.disabled)
  assert.ok(ui.button('Download barcode PDF').props.disabled)
  assert.ok(ui.button('Download A3 price tags').props.disabled)
  ui.control('Print size M').props.onChange({ target: { checked: true } })
  ui.control('Copies of each label').props.onChange({ target: { value: '2' } })
  await ui.click('Print 4 priced labels')
  await ui.click('Download barcode PDF')
  await ui.click('Download A3 price tags')
  for (const html of [ui.outputs.print, ui.outputs.barcodePdf]) {
    assert.equal((html.match(/class="label"/g) || []).length, 4)
    assert.ok(html.includes('SIZE-M-1') && html.includes('SIZE-M-2'))
    assert.ok(!html.includes('SIZE-L-1') && !html.includes('SIZE-XL-1'))
  }
  assert.deepEqual(ui.outputs.tags.map(entry => entry.barcode), ['SIZE-M-1', 'SIZE-M-1', 'SIZE-M-2', 'SIZE-M-2'])
  assert.deepEqual(labels, original)
  ui.control('Print size L').props.onChange({ target: { checked: true } })
  await ui.click('Print 6 priced labels')
  assert.ok(ui.outputs.print.includes('SIZE-L-1') && !ui.outputs.print.includes('SIZE-XL-1'))
  await ui.click('Select all sizes')
  assert.ok(ui.button('Print 8 priced labels'))
})

test('size selection includes unsized labels explicitly and preserves missing-price exclusions', async context => {
  const ui = await labelFixture(context, [
    { barcode: 'GOOD-M', itemName: 'Kurta', size: 'M' }, { barcode: 'BAD-L', itemName: 'Kurta', size: 'L' },
    { barcode: 'FABRIC', itemName: 'Fabric' },
  ], new Set(['BAD-L']))
  assert.ok(labelText(ui.render()).includes('1 label held back'))
  ui.control('Print size L').props.onChange({ target: { checked: false } })
  assert.ok(!labelText(ui.render()).includes('label held back'))
  await ui.click('Clear sizes')
  ui.control('Print size L').props.onChange({ target: { checked: true } })
  assert.ok(ui.button('Print 0 priced labels').props.disabled)
  assert.ok(ui.button('Download barcode PDF').props.disabled)
  assert.ok(ui.button('Download A3 price tags').props.disabled)
  await ui.click('Clear sizes')
  ui.control('Print labels without a size').props.onChange({ target: { checked: true } })
  await ui.click('Print 1 priced label')
  assert.ok(ui.outputs.print.includes('FABRIC'))
  assert.ok(!ui.outputs.print.includes('GOOD-M') && !ui.outputs.print.includes('BAD-L'))
})
