import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appModule } from './app-module.mjs'

const { openDrawingPrintView } = appModule('@/lib/drawing-copy-print')

function fixture(copy, format, overrides = {}) {
  class Element {
    async decode() {}
    constructor(tag) { this.tag = tag; this.children = []; this.className = ''; this.textContent = ''; this.complete = true; this.naturalWidth = 100; this.style = { values: {}, setProperty(name, value) { this.values[name] = value } } }
    append(...items) { for (const item of items) { item.parent = this; this.children.push(item) } }
    appendChild(item) { this.append(item) }
    remove() { this.parent.children = this.parent.children.filter(item => item !== this) }
    get clientHeight() {
      if (this.className.startsWith('measurements')) return this.parent.className.includes('continuation') ? 30 : 20
      return 100
    }
    get scrollHeight() {
      if (this.className.startsWith('measurements')) return 10 + this.children.flatMap(walk).filter(item => item.tag === 'tbody').reduce((n, body) => n + body.children.length * (this.className.includes('tight') ? 2 : this.className.includes('compact') ? 3 : 5), 0)
      return (this.className === 'panel details' && overrides.detailsOverflow) || (this.className === 'instruction-band' && overrides.instructionsOverflow) ? 103 : 100
    }
    get clientWidth() { return 100 }
    get scrollWidth() { return 100 }
  }
  const walk = item => [item, ...item.children.flatMap(walk)]
  const doc = { createElement: tag => new Element(tag), head: new Element('head'), body: new Element('body') }
  Object.defineProperty(doc, 'images', { get: () => walk(doc.body).filter(item => item.tag === 'img') })
  let printCalls = 0
  const opener = { closed: false, document: { title: 'Agents' } }
  let titleDuringPrint = ''
  const view = { document: doc, opener, addEventListener() {}, clearTimeout, setTimeout(run, delay) { return delay === 1000 ? run() : setTimeout(run, overrides.timeout ?? delay) }, print() { printCalls++; titleDuringPrint = opener.document.title } }
  const selection = { removed: false, remove() { this.removed = true } }
  const page = { cloneNode: () => Object.assign(new Element('svg'), { removed: [], removeAttribute(name) { this.removed.push(name) }, querySelectorAll(selector) { return selector === '[data-editor-selection]' ? [selection] : [] } }) }
  const details = { type: 'Kurta', customerName: 'Customer', orderNumber: 'BR-1', orderDate: '2026-11-13',
    measurements: Object.fromEntries(Array.from({ length: 19 }, (_, i) => [`Field ${i + 1}`, String(i + 1)])),
    unit: 'in', confirmed: true, instructions: 'No special instructions', billTotal: 900, paid: 200, garmentCharge: 300, ...overrides.details }
  openDrawingPrintView({ view, page, book: overrides.book || { version: 1, background: 'blank', images: [], strokes: [] }, references: overrides.references || [], details, copy, format, logoUrl: 'https://app.poshakhfabrics.com/drawing-copy-logo.png', renderSheet: overrides.renderSheet ?? (async sheet => `data:image/jpeg;base64,${sheet.className}`) })
  const elements = () => walk(doc.body)
  return { elements, doc, details, selection, print: () => elements().find(item => item.tag === 'button' && item.textContent === 'Print').onclick(), get printCalls() { return printCalls }, opener, get titleDuringPrint() { return titleDuringPrint } }
}

test('print is native (no rendered-image pages) so iOS AirPrint cannot split sheets', async () => {
  const ui = fixture('tailor', 'landscape')
  const css = ui.doc.head.children[0].textContent
  assert.match(css, /height: 96vh/)
  assert.doesNotMatch(css, /print-pages/)
  await ui.print()
  assert.equal(ui.printCalls, 1)
  assert.equal(ui.elements().filter(item => item.className === 'print-pages').length, 0)
})

test('print removes the canvas view transform so rotated drawings print upright', () => {
  const ui = fixture('tailor', 'landscape')
  assert.ok(ui.elements().find(item => item.tag === 'svg').removed.includes('style'))
  assert.equal(ui.selection.removed, true)
})

test('measurement rows continue across sheets without dropping or duplicating entries', async () => {
  const ui = fixture('customer', 'landscape')
  const sheets = ui.elements().filter(item => item.className.startsWith('sheet'))
  assert.ok(sheets.length > 1)
  const values = ui.elements().filter(item => item.tag === 'td' && item.textContent.startsWith('Field ')).map(item => item.textContent)
  assert.deepEqual(values, Object.keys(ui.details.measurements))
  assert.ok(ui.elements().some(item => item.textContent === '₹900'))
  assert.ok(ui.elements().some(item => item.textContent === '₹200'))
  assert.ok(ui.elements().some(item => item.textContent === '₹700'))
  assert.ok(ui.elements().some(item => item.textContent === '₹300'))
  await ui.print()
  assert.equal(ui.printCalls, 1)
})

test('tailor copy uses the requested measurement order and keeps remaining fields after tuck point', () => {
  const measurements = {
    'Tuck Point': '12',
    'Sleeve Round': '11',
    Waist: '4',
    Shoulder: '8',
    'Neck Depth (B)': '7',
    'Neck Depth (F)': '6',
    Hip: '5',
    Armhole: '9',
    'Upper Chest': '3',
    Chest: '2',
    'Kurta Length': '1',
    'Sleeve Length': '10',
    'Low Waist': '13',
    Slit: '14',
  }
  const tailor = fixture('tailor', 'landscape', { details: { measurements } })
  const customer = fixture('customer', 'landscape', { details: { measurements } })
  const measuredNames = ui => ui.elements().filter(item => item.tag === 'td' && item.className !== 'value' && item.textContent).map(item => item.textContent)
  // Column-major: left column 1-7 top-to-bottom, right column 8-14.
  const rows = tailor.elements().filter(item => item.tag === 'tr' && item.children.some(cell => cell.textContent === 'Kurta Length') || item.tag === 'tr' && item.children[0]?.textContent && measurements[item.children[0].textContent])
  const left = rows.map(row => row.children[0].textContent).filter(Boolean)
  const right = rows.map(row => row.children[2]?.textContent).filter(Boolean)
  assert.deepEqual(left, ['Kurta Length', 'Chest', 'Upper Chest', 'Waist', 'Hip', 'Neck Depth (F)', 'Neck Depth (B)'])
  assert.deepEqual(right, ['Shoulder', 'Armhole', 'Sleeve Length', 'Sleeve Round', 'Tuck Point', 'Low Waist', 'Slit'])
  assert.deepEqual(measuredNames(customer), Object.keys(measurements))
})

test('tailor paper sizes omit generated charges and payments from all pages', () => {
  for (const format of ['landscape', 'portrait', 'thermal']) {
    const ui = fixture('tailor', format)
    assert.ok(!ui.elements().some(item => item.textContent.includes('₹')))
    assert.ok(!ui.elements().some(item => item.textContent === 'Garment charges'))
    assert.ok(ui.doc.head.children[0].textContent.includes(format === 'thermal' ? '4in 6in' : `A4 ${format}`))
    assert.ok(ui.elements().some(item => item.textContent.includes('handwritten prices')))
  }
})

test('broken images become labelled placeholders and overflowing details continue on extra pages', async () => {
  const missing = fixture('tailor', 'portrait', { references: [{ src: '/gone.jpg', label: 'design reference 1', kind: 'design' }] })
  missing.elements().find(item => item.tag === 'img' && item.src === 'https://app.poshakhfabrics.com/gone.jpg').naturalWidth = 0
  await missing.print()
  assert.equal(missing.printCalls, 1)
  assert.ok(missing.elements().some(item => item.className === 'missing-image' && item.textContent.includes('design reference 1')))
  const overflow = fixture('tailor', 'thermal', { detailsOverflow: true, details: { instructions: 'Line the sleeves. '.repeat(80) }, references: [{ src: '/design.jpg', label: 'design reference 1', kind: 'design' }, { src: '/sheet.jpg', label: 'measurement sheet 1', kind: 'measurement' }] })
  const sheets = overflow.elements().filter(item => item.className.startsWith('sheet'))
  assert.ok(sheets.some(sheet => sheet.className.includes('detail-continuation')))
  const texts = overflow.elements().map(item => item.textContent)
  assert.ok(texts.some(text => text.includes('Line the sleeves.')))
  assert.ok(texts.includes('Design reference') && texts.includes('Measurement sheet'))
  await overflow.print()
  assert.equal(overflow.printCalls, 1)
})

test('unconfirmed and pending-quote information is explicit', () => {
  const ui = fixture('customer', 'landscape', { details: { confirmed: false, billTotalPending: true } })
  assert.ok(ui.elements().some(item => item.textContent.includes('Not confirmed')))
  assert.equal(ui.elements().filter(item => item.textContent === 'Quote pending').length, 2)
})

test('tailor copy keeps design and work details on page 1 and every measurement together from page 2', () => {
  const ui = fixture('tailor', 'landscape', { details: { dueDate: '2026-12-08', quantity: 2, fabric: 'Customer fabric · 2.5 m', addons: ['Lining', 'Piping'] } })
  const walk = item => [item, ...item.children.flatMap(walk)]
  const sheets = ui.elements().filter(item => item.className.startsWith('sheet'))
  const first = walk(sheets[0]).map(item => item.textContent)
  for (const value of ['Kurta × 2', '8 Dec 2026', 'Customer fabric · 2.5 m', 'Lining, Piping', 'Garment instructions']) assert.ok(first.includes(value), value)
  assert.ok(!first.some(value => value.startsWith('Field ')))
  const measured = sheets.slice(1).flatMap(walk).filter(item => item.tag === 'td' && item.textContent.startsWith('Field ')).map(item => item.textContent)
  assert.deepEqual([...measured].sort((a, b) => Number(a.slice(6)) - Number(b.slice(6))), Object.keys(ui.details.measurements))
  assert.ok(sheets[1].className.includes('measurement-page'))
  assert.equal(sheets.length, 2)
  assert.doesNotMatch(walk(sheets[1]).find(item => item.className.startsWith('measurements')).className, /pairs-3/)
})

test('every copy prints natively, one sheet per page, with numbered footers', async () => {
  for (const copy of ['tailor', 'customer', 'poshakh']) {
    const ui = fixture(copy, 'landscape')
    assert.deepEqual(ui.elements().filter(item => item.tag === 'button').map(item => item.textContent), ['✕ Close / Back', 'Print', 'Download PDF', 'Open PDF for Canon PRINT'])
    await ui.print()
    assert.equal(ui.printCalls, 1)
    const sheets = ui.elements().filter(item => item.className.startsWith('sheet'))
    const footers = ui.elements().filter(item => item.tag === 'footer').map(footer => footer.children[0].textContent)
    assert.equal(footers.length, sheets.length)
    footers.forEach((footer, index) => assert.match(footer, new RegExp(`PAGE ${index + 1} OF ${sheets.length}$`)))
  }
})

test('tailor measurements paginate instead of blocking when they do not fit one page', async () => {
  const measurements = Object.fromEntries(Array.from({ length: 40 }, (_, i) => [`Field ${i + 1}`, String(i + 1)]))
  const ui = fixture('tailor', 'thermal', { details: { measurements } })
  assert.ok(ui.elements().filter(item => item.className.startsWith('sheet')).length > 2)
  const measured = ui.elements().filter(item => item.tag === 'td' && item.textContent.startsWith('Field ')).map(item => item.textContent)
  assert.equal(new Set(measured).size, 40)
  await ui.print()
  assert.equal(ui.printCalls, 1)
})

test('saved PDF is named after the customer, order and outfit', () => {
  const ui = fixture('tailor', 'landscape', { details: { customerName: 'Ruchi / Dixit', orderNumber: 'BR-R-000143', type: 'Kurta' } })
  assert.equal(ui.doc.title, 'Tailor copy - Ruchi Dixit - BR-R-000143 - Kurta')
})

test('tailor copy shows who took the order', () => {
  const { orderTakenBy } = appModule('@/lib/drawing-copy-print')
  const ui = fixture('tailor', 'landscape', { details: { takenBy: orderTakenBy({ createdBy: 'Papori' }) } })
  const walk = item => [item, ...item.children.flatMap(walk)]
  const first = walk(ui.elements().find(item => item.className.startsWith('sheet'))).map(item => item.textContent)
  assert.ok(first.includes('Order taken by') && first.includes('Papori'))
  assert.equal(orderTakenBy({ source: 'customer-app' }), 'Online shop')
  assert.equal(orderTakenBy({}), undefined)
})

test('customer and Poshakh copies use the large-photo work layout in every print format', async () => {
  for (const copy of ['customer', 'poshakh']) {
    for (const format of ['landscape', 'portrait', 'thermal']) {
      const ui = fixture(copy, format, { references: [{ src: '/fabric.jpg', label: 'Blue fabric', kind: 'fabric' }] })
      const work = ui.elements().find(item => item.className === 'work')
      assert.ok(work, `${copy} ${format} work layout`)
      const text = work.children.find(item => item.className === 'work-text')
      const photo = work.children.find(item => item.className === 'work-photo')
      const fabrics = photo.children.find(item => item.className === 'fabrics')
      assert.ok(ui.elements().some(item => item.className === 'instruction-band' && item.children.some(child => child.textContent === 'Garment instructions')))
      assert.ok(text.children.some(item => item.textContent === 'Garment charges'))
      assert.ok(text.children.some(item => item.textContent === '₹300'))
      assert.ok(photo.children.some(item => item.textContent === 'Fabric reference'))
      assert.ok(fabrics.style.values['--fabric-h'])
      assert.ok(Number.parseFloat(fabrics.style.values['--fabric-h']) > 18)
      await ui.print()
      assert.equal(ui.printCalls, 1)
    }
  }
})

test('tailor copy shows the customer sample photo above the fabric reference', () => {
  const ui = fixture('tailor', 'landscape', { references: [{ src: '/fabric.jpg', label: 'Blue fabric', kind: 'fabric' }, { src: '/sample.jpg', label: 'customer sample 1', kind: 'sample' }] })
  const photo = ui.elements().find(item => item.className === 'work-photo')
  const headings = photo.children.filter(item => item.tag === 'h2').map(item => item.textContent)
  assert.deepEqual(headings, ['Customer sample · match this', 'Fabric reference'])
  assert.ok(ui.elements().some(item => item.tag === 'img' && item.src === 'https://app.poshakhfabrics.com/sample.jpg'))
})

test('tailor copy prints a scannable slip QR only when the outfit is saved', () => {
  const { tailorSlipCode, parseTailorSlipCode } = appModule('@/lib/tailor-slip')
  const code = tailorSlipCode('order:1', 'job-2')
  assert.deepEqual(parseTailorSlipCode(` ${code} `), { orderId: 'order:1', jobId: 'job-2' })
  assert.equal(parseTailorSlipCode('8901234567890'), null)
  const qr = copy => fixture(copy, 'landscape', { details: { slipCode: code } }).elements().filter(item => item.className === 'slip-qr')
  assert.ok(qr('tailor').length >= 1)
  assert.match(qr('tailor')[0].src, /^data:image\/svg\+xml/)
  assert.equal(qr('customer').length, 0)
  assert.equal(fixture('tailor', 'landscape').elements().filter(item => item.className === 'slip-qr').length, 0)
})


test('long garment instructions continue cleanly instead of clipping on page 1', async () => {
  const overflow = fixture('tailor', 'landscape', { instructionsOverflow: true, details: { instructions: Array.from({length: 40}, (_, i) => `Instruction line ${i + 1}: keep the neckline exactly as discussed.`).join('\n') } })
  const sheets = overflow.elements().filter(item => item.className.startsWith('sheet'))
  const walk = item => [item, ...item.children.flatMap(walk)]
  const first = walk(sheets[0]).map(item => item.textContent)
  assert.ok(first.includes('See Garment instructions on the next page.'))
  assert.ok(!first.some(text => text.includes('Instruction line 40')))
  const all = overflow.elements().map(item => item.textContent).join('\n')
  assert.ok(all.includes('Instruction line 1:') && all.includes('Instruction line 40:'))
  await overflow.print()
  assert.equal(overflow.printCalls, 1)
})


test('tailor instructions sit in a full-width page-1 band for Canon PDF rendering', () => {
  const ui = fixture('tailor', 'landscape', { details: { instructions: 'Keep sleeves elbow length.\nAdd lining.' } })
  const band = ui.elements().find(item => item.className === 'instruction-band')
  assert.ok(band)
  assert.deepEqual(band.children.map(item => item.textContent), ['Garment instructions', 'Keep sleeves elbow length.\nAdd lining.'])
  assert.ok(ui.elements().some(item => item.className === 'notice' && item.textContent.includes('Canon PRINT') && item.textContent.includes('A4 landscape') && item.textContent.includes('Fit entire page')))
})


test('handwritten drawing notes are called out when typed instructions are empty', () => {
  const ui = fixture('tailor', 'landscape', { details: { instructions: '' }, book: { version: 1, background: 'blank', images: [], strokes: [{ points: [[1,1]], width: 2, color: '#111111', opacity: 1 }] }, references: [{ src: '/api/fc/order-media/123', label: 'customer fabric 1', kind: 'fabric' }] })
  const band = ui.elements().find(item => item.className === 'instruction-band')
  assert.ok(band.children.some(item => item.textContent === 'See handwritten instructions on the drawing above.'))
  assert.ok(ui.elements().some(item => item.tag === 'img' && item.src === 'https://app.poshakhfabrics.com/api/fc/order-media/123'))
})

test('download/share PDF draws native text so iOS cannot drop instructions', async () => {
  const fs = await import('node:fs')
  const source = fs.readFileSync(new URL('../../src/lib/drawing-copy-print.ts', import.meta.url), 'utf8')
  assert.match(source, /buildNativePdf/)
  assert.match(source, /Garment instructions/)
  assert.match(source, /Open PDF for Canon PRINT/)
  assert.match(source, /Document Print/)
  // Native path must not rasterise whole sheets through html-to-image.
  const native = source.slice(source.indexOf('async function buildNativeCopyPdf'), source.indexOf('export async function createDrawingCopyPdf'))
  assert.doesNotMatch(native, /toSvg|html-to-image/)
  assert.match(native, /drawText|text\(first, 'Garment instructions'/)
})
