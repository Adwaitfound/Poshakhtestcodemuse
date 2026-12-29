import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'

const require = createRequire(import.meta.url)
function load(path, overrides = {}) {
  const compiled = ts.transpileModule(readFileSync(path, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX },
  }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', compiled)(name => overrides[name] || (name === '@/lib/drawing-copy-print' ? load('src/lib/drawing-copy-print.ts', { './tailor-slip': { tailorSlipQrSvg: () => '' } }) : name === '@/lib/tailor-slip' ? { tailorSlipCode: () => 'TEST' } : require(name)), module, module.exports)
  return module.exports
}
const currency = load('src/lib/order-currency.ts')
const labels = load('src/lib/offline-bill.ts', { './order-currency': currency })
const Bill = load('src/components/fc/ReadymadeBill.tsx', {
  '@/lib/offline-bill': labels,
  '@/lib/order-currency': currency,
  '@/lib/offline-bill-output': {},
  './MeasurementDrawing': { DrawingDialog: () => null },
  'react-dom': { createPortal: children => children },
}).default

test('receipts preserve and display the optional multiline customer address safely', () => {
  const previous = globalThis.document
  globalThis.document = { body: {} }
  try {
    const order = labels.orderReceipt({ orderNumber: 'BR-ADDRESS', customerName: 'Test', address: 'Test street\nPune <411001>', items: [], totalBill: 100, advancePaid: 0 })
    assert.equal(order.address, 'Test street\nPune <411001>')
    const html = renderToStaticMarkup(React.createElement(Bill, { order, onClose() {} }))
    assert.ok(html.includes('Test street\nPune &lt;411001&gt;'))
    assert.ok(html.includes('white-space:pre-wrap'))
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('bill drawing options select saved garment and open the requested copy with saved details', () => {
  const states = [], refs = []
  let cursor = 0, refCursor = 0
  const DrawingDialog = () => null
  const Component = load('src/components/fc/ReadymadeBill.tsx', {
    react: {
      useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = next }] },
      useRef(initial) { const i = refCursor++; return refs[i] ||= { current: initial } },
      useEffect() {}, useMemo(factory) { return factory() }, Fragment: React.Fragment,
    },
    'react-dom': { createPortal: children => children },
    '@/lib/offline-bill': labels, '@/lib/order-currency': currency, '@/lib/offline-bill-output': {},
    './MeasurementDrawing': { DrawingDialog },
  }).default
  const book = { version: 1, background: 'blank', strokes: [], images: [] }
  const order = labels.orderReceipt({ orderNumber: 'BR-1', customerName: 'Buyer', billKind: 'tailoring', totalBill: 900,
    items: [{ id: 'fabric', itemName: 'Silk', imageUrl: '/silk.png', qty: 1, price: 100 }],
    garments: [
      { id: 'one', type: 'Kurta', measurementBook: book, materialLineId: 'fabric', measurements: { Chest: '38' }, measurementUnit: 'in', serviceCharge: 500, addonCharges: 50 },
      { id: 'two', type: 'Blouse', measurementBook: book, sourceImageUrl: '/blouse.png', sourceItemName: 'Cotton', serviceCharge: 300 },
      { id: 'three', type: 'No drawing' },
    ] })
  const oldDocument = globalThis.document
  globalThis.document = { body: {} }
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const text = node => node == null ? '' : typeof node !== 'object' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children)
  const render = () => { cursor = 0; refCursor = 0; return nodes(Component({ order, onClose() {} })) }
  try {
    assert.equal(order.garments[0].measurementBook, book)
    assert.equal(render().find(node => node.props?.['aria-label'] === 'Drawing garment').props.children.length, 2)
    for (const [label, copy] of [['Customer copy', 'customer'], ['Poshakh copy', 'poshakh'], ['Tailor copy', 'tailor']]) {
      render().find(node => node.type === 'button' && text(node) === label).props.onClick()
      const dialog = render().find(node => node.type === DrawingDialog)
      assert.equal(dialog.props.initialCopy, copy)
      assert.equal(dialog.props.readOnly, true)
      assert.equal(dialog.props.value, book)
      assert.equal(dialog.props.details.garmentCharge, 550)
      assert.equal(dialog.props.details.billTotal, 900)
      assert.equal(dialog.props.details.customerName, 'Buyer')
      assert.equal(dialog.props.references[0].src, '/silk.png')
      dialog.props.onClose()
    }
    render().find(node => node.props?.['aria-label'] === 'Drawing garment').props.onChange({ target: { value: '1' } })
    render().find(node => node.type === 'button' && text(node) === 'Tailor copy').props.onClick()
    const dialog = render().find(node => node.type === DrawingDialog)
    assert.equal(dialog.props.details.type, 'Blouse')
    assert.equal(dialog.props.references[0].src, '/blouse.png')
  } finally {
    if (oldDocument === undefined) delete globalThis.document
    else globalThis.document = oldDocument
  }
})

test('WhatsApp thank-you message calculates pending from total minus paid for both bill shapes', () => {
  const order = { orderNumber: 'BR-1', customerName: 'Buyer', totalBill: 1800, advancePaid: 600, balanceDue: 0 }
  const text = labels.billWhatsAppMessage(order)
  for (const expected of ["Thank you for shopping with us! Here's your bill.", 'Total: ₹1,800.00', 'Paid: ₹600.00', 'Pending: ₹1,200.00']) assert.ok(text.includes(expected), expected)
  assert.equal(labels.billPaymentSummary({ ...order, totalBill: undefined, advancePaid: undefined, totalAmount: 500, paidAmount: 500 }).pending, 0)
  assert.equal(labels.billPaymentSummary({ ...order, status: 'Cancelled' }).pending, 0)
  assert.throws(() => labels.billWhatsAppMessage({ ...order, totalBill: NaN }), /invalid/)
})

test('UK app bills are shared and printed in GBP while the ledger stays in INR', () => {
  const previous = globalThis.document
  globalThis.document = { body: {} }
  try {
    const order = labels.orderReceipt({ orderNumber: 'PoshakhUKAPPCSM1004', customerName: 'UK buyer', appMarket: 'GB', appPaymentRate: { gbpPerInr: 0.01 },
      items: [{ id: 'blouse', itemName: 'Blouse', qty: 1, price: 3600 }], totalBill: 3600, advancePaid: 720 })
    const text = labels.billWhatsAppMessage(order)
    for (const expected of ['£36.00', '£7.20', '£28.80']) assert.ok(text.includes(expected), expected)
    assert.ok(!text.includes('₹'))
    const html = renderToStaticMarkup(React.createElement(Bill, { order, onClose() {} }))
    assert.ok(html.includes('£36.00'))
    assert.ok(!html.includes('₹'))
  } finally {
    if (previous === undefined) delete globalThis.document
    else globalThis.document = previous
  }
})

test('WhatsApp uses customer number and country code, falling back only for missing numbers', () => {
  assert.equal(labels.billWhatsAppRecipient({ phone: '8551910011' }), '918551910011')
  assert.equal(labels.billWhatsAppRecipient({ phone: ' +91 85519-10011 ' }), '918551910011')
  assert.equal(labels.billWhatsAppRecipient({ customerPhone: '08551910011' }), '918551910011')
  assert.equal(labels.billWhatsAppRecipient({ phone: ' ', customerPhone: '' }), '918484820051')
  assert.throws(() => labels.billWhatsAppRecipient({ phone: 'not-a-number' }), /invalid/)
  assert.throws(() => labels.billWhatsAppRecipient({ phone: '123' }), /valid/)
})

test('bill sharing defaults to JPEG, retains PDF choice and fresh-tap sharing with payment message', async () => {
  const states = [], refs = []
  let cursor = 0, refCursor = 0, prepared = 0, shared
  const file = new File(['jpeg'], 'bill.jpg', { type: 'image/jpeg' })
  const pdf = new File(['pdf'], 'bill.pdf', { type: 'application/pdf' })
  const oldNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator')
  const oldDocument = globalThis.document
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: {
    canShare: data => [file, pdf].includes(data.files[0]),
    share: async data => { shared = data },
  } })
  globalThis.document = { body: {} }
  const Component = load('src/components/fc/ReadymadeBill.tsx', {
    react: {
      useState(initial) { const i = cursor++; if (!(i in states)) states[i] = initial; return [states[i], next => { states[i] = next }] },
      useRef(initial) { const i = refCursor++; return refs[i] ||= { current: initial } },
      useEffect() {}, useMemo(factory) { return factory() }, Fragment: React.Fragment,
    },
    'react-dom': { createPortal: children => children },
    '@/lib/offline-bill': labels, '@/lib/order-currency': currency,
    '@/lib/offline-bill-output': { createOfflineBillJpeg: async () => { prepared++; return file }, createOfflineBillPdf: async () => { prepared++; return pdf } },
    './MeasurementDrawing': { DrawingDialog: () => null },
  }).default
  const props = { order: { orderNumber: 'BR-1', customerName: 'Buyer', totalBill: 1000, advancePaid: 250, items: [] }, onClose() {} }
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const render = () => { cursor = 0; refCursor = 0; return nodes(Component(props)) }
  const click = async label => { const button = render().find(node => node.type === 'button' && node.props.children === label); await button.props.onClick(); await new Promise(resolve => setImmediate(resolve)) }
  try {
    render(); refs[0].current = {}
    await click('Prepare bill to share')
    assert.equal(prepared, 1)
    assert.equal(shared, undefined)
    await click('Share bill JPEG')
    assert.equal(shared.files[0], file)
    assert.ok(shared.text.includes('Pending: ₹750.00'))
    assert.equal(prepared, 1)
    navigator.share = async () => { throw new DOMException('Cancelled', 'AbortError') }
    await click('Share bill JPEG')
    assert.ok(render().some(node => node.props?.role === 'status' && node.props.children.includes('Sharing cancelled')))
    render().find(node => node.props?.['aria-label'] === 'Bill attachment format').props.onChange({ target: { value: 'PDF' } })
    assert.ok(render().some(node => node.type === 'button' && node.props.children === 'Prepare bill to share'))
    await click('Prepare bill to share')
    navigator.share = async data => { shared = data }
    await click('Share bill PDF')
    assert.equal(shared.files[0], pdf)
    assert.equal(prepared, 2)
    props.order = { ...props.order, totalBill: 1200 }
    assert.ok(render().some(node => node.type === 'button' && node.props.children === 'Prepare bill to share'))
  } finally {
    if (oldNavigator) Object.defineProperty(globalThis, 'navigator', oldNavigator); else delete globalThis.navigator
    if (oldDocument === undefined) delete globalThis.document; else globalThis.document = oldDocument
  }
})

test('saved stitching receipt includes service and fabric without changing payment totals', () => {
  const order = { orderNumber: 'BR-CUSTOM', customerName: 'Buyer', totalBill: 2750, advancePaid: 2750, balanceDue: 0,
    garments: [{ type: 'Kurta Set', serviceCharge: 1450, fabricName: 'Blockprint8', fabricMeters: 2.5, fabricRevenue: 1300 }],
    fabricRevenue: 1300, fabricMeters: 2.5, items: [] }
  const bill = labels.orderReceipt(order)
  assert.equal(bill.items.length, 2)
  assert.equal(bill.items.reduce((sum, item) => sum + item.qty * item.price, 0), 2750)
  assert.equal(bill.items[1].itemName, 'Fabric: Blockprint8')
  assert.equal(bill.items[1].qty, 2.5)
  assert.equal(bill.totalBill, 2750)
  assert.equal(bill.advancePaid, 2750)
  assert.equal(order.items.length, 0)
  globalThis.document = { body: {} }
  try {
    const html = renderToStaticMarkup(React.createElement(Bill, { order: bill, onClose() {} }))
    for (const expected of ['Kurta Set', 'Fabric: Blockprint8', '2.5 m', '1 service', '2,750.00', 'Paid in full']) {
      assert.ok(html.includes(expected), expected)
    }
    assert.ok(!html.includes('Barcode:'))
    assert.ok(!html.includes(' pcs'))
  } finally { delete globalThis.document }
})

test('multiple garment fabrics and add-ons are itemized once alongside cancelled payment details', () => {
  const bill = labels.orderReceipt({
    orderNumber: 'MULTI', customerName: 'Buyer', status: 'Cancelled', refundedAmount: 1200,
    totalBill: 1250, advancePaid: 1200, balanceDue: 0, fabricRevenue: 500,
    garments: [
      { type: 'Kurta', serviceCharge: 400, addonCharges: 50, addons: ['Lining'], fabricName: 'Cotton', fabricMeters: 2, fabricRevenue: 200 },
      { type: 'Blouse', serviceCharge: 300, fabricName: 'Silk', fabricMeters: 1.5, fabricRevenue: 300 },
    ],
  })
  assert.equal(bill.items.length, 5)
  assert.equal(bill.items.reduce((sum, item) => sum + item.qty * item.price, 0), 1250)
  assert.equal(bill.items.filter(item => item.lineType === 'fabric').length, 2)
  assert.equal(bill.items[1].itemName, 'Lining (Kurta)')
  assert.equal(bill.status, 'Cancelled')
  assert.equal(bill.refundedAmount, 1200)
})

test('combined and legacy order receipts preserve readymades and add charges once', () => {
  const bill = labels.orderReceipt({ orderNumber: 'COMBINED', customerName: 'Buyer',
    items: [{ itemName: 'Kurta', qty: 1, price: 1000, barcodes: ['UNIT'] }],
    garments: [{ type: 'Alteration', serviceCharge: 100, addonCharges: 50, addons: ['Lining'] }],
    fabricName: 'Cotton', fabricMeters: 2, fabricRevenue: 200 })
  assert.equal(bill.items.length, 4)
  assert.equal(bill.items.reduce((sum, item) => sum + item.qty * item.price, 0), 1350)
  assert.deepEqual(bill.items[0].barcodes, ['UNIT'])
  const legacy = labels.orderReceipt({ orderNumber: 'OLD', customerName: 'Buyer', garmentType: 'Blouse', serviceCharge: '500', addonCharges: '100', fabricRevenue: '200', fabricMeters: '2' })
  assert.equal(legacy.items.reduce((sum, item) => sum + item.qty * item.price, 0), 800)
})

test('bill renders saved items, prices, partial payment and print controls without hiding sold lines', () => {
  globalThis.document = { body: {} }
  try {
    const html = renderToStaticMarkup(React.createElement(Bill, {
      order: { orderNumber: 'BR-R-000003', storeId: 'br', customerName: 'Test Buyer',
        createdAt: '2026-10-26T10:00:00Z', paymentMode: 'UPI', totalBill: 7300, advancePaid: 5100, balanceDue: 2200,
        items: [
          { itemName: 'Kurta <blue>', qty: 1, price: 2200, size: 'M', barcodes: ['POSH-U-ONE'] },
          { itemName: 'Silk', qty: 2.5, price: 2040, unitType: 'fabric_roll', barcodes: ['POSH-U-TWO'] },
        ] },
      onClose() {},
    }))
    for (const expected of ['BR-R-000003', 'Test Buyer', 'Kurta &lt;blue&gt; (M)', 'POSH-U-ONE', 'POSH-U-TWO', '2.5', '7,300.00', '5,100.00', '2,200.00', 'Print / Save PDF', 'Save as image (PNG)', 'position: sticky', 'z-index: 200', '@media print', 'Close bill', 'POSHAKH', '/poshakh-logo.png', 'Sales receipt', 'Part payment', 'Payment method: UPI', 'Thank you for choosing Poshakh.', 'tel:+918484820051', 'Phone: 8484820051', 'mailto:contact@poshakhfabrics.com', 'https://www.poshakhfabrics.com', '/poshakh-website-qr.svg', 'Scan to explore Poshakh']) {
      assert.ok(html.includes(expected), expected)
    }
    assert.ok(!html.includes('<blue>'))
    assert.ok(html.includes('Poshakh - A Legacy of Fabric'))
    assert.ok(!html.includes('Made part of your story'))
  } finally { delete globalThis.document }
})

test('receipt uses India time, paid status and no invented tax or store contact details', () => {
  globalThis.document = { body: {} }
  try {
    const html = renderToStaticMarkup(React.createElement(Bill, {
      order: { orderNumber: 'FC-R-000010', storeId: 'fc', customerName: 'Buyer',
        createdAt: '2026-10-26T20:00:00Z', totalAmount: 100, paidAmount: 100, balanceAmount: 0,
        items: [{ itemName: 'Scarf', qty: 1, price: 100, size: 'quantity' }] },
      onClose() {},
    }))
    for (const expected of ['Paid in full', '27 Oct 2026', 'Poshakh FC Offline', 'Not recorded']) {
      assert.ok(html.includes(expected), expected)
    }
    assert.ok(!html.includes('GST'))
    assert.ok(!html.includes('Scarf (quantity)'))
  } finally { delete globalThis.document }
})

test('historical missing item names expose identifying references instead of null or invented names', () => {
  assert.equal(labels.billItemLabel({ itemName: null, barcodes: ['POSH-U-OLD'] }), 'Unresolved item (POSH-U-OLD)')
  assert.equal(labels.billItemLabel({ itemName: 'null', productId: 'product' }), 'Unresolved item (product)')
  assert.equal(labels.billItemLabel({ itemName: '  Kurta  ' }), 'Kurta')
})

test('cancelled bill shows refund and name recovery disclosure', () => {
  globalThis.document = { body: {} }
  try {
    const html = renderToStaticMarkup(React.createElement(Bill, {
      order: { orderNumber: 'FC-R-000001', customerName: 'Buyer', status: 'Cancelled', refundedAmount: 1200,
        items: [{ itemName: 'Recovered dress', nameRecovered: true, qty: 1, price: 1200 }] },
      onClose() {},
    }))
    assert.ok(html.includes('Refunded'))
    assert.ok(html.includes('1,200.00'))
    assert.ok(html.includes('original bill name was missing'))
  } finally { delete globalThis.document }
})

test('receipt shows gross item prices, offer and manual savings, and net payment totals', () => {
  globalThis.document = { body: {} }
  try {
    const html = renderToStaticMarkup(React.createElement(Bill, {
      order: { orderNumber: 'DISC', customerName: 'Buyer', subtotal: 600, totalBill: 350, discountTotal: 250,
        discount: { offer: { code: 'BUY2GET1', name: 'Buy 2 get 1' }, offerAmount: 200, manualAmount: 50 },
        advancePaid: 300, balanceDue: 50, items: [{ itemName: 'Kurta', qty: 3, price: 200 }] },
      onClose() {},
    }))
    for (const expected of ['Subtotal', '600.00', 'BUY2GET1', 'Manual discount', '350.00', '300.00', '50.00', 'Part payment']) assert.ok(html.includes(expected), expected)
  } finally { delete globalThis.document }
})

function outputModule(globals, toBlob) {
  const compiled = ts.transpileModule(readFileSync('src/lib/offline-bill-output.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  new Function('require', 'module', 'exports', ...Object.keys(globals), compiled)(
    name => name === 'html-to-image' ? { toBlob } : name === './browser-document-output' ? browserOutput(globals) : require(name),
    module, module.exports, ...Object.values(globals),
  )
  return module.exports
}

function browserOutput(globals) {
  const compiled = ts.transpileModule(readFileSync('src/lib/browser-document-output.ts', 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  new Function('module', 'exports', ...Object.keys(globals), compiled)(module, module.exports, ...Object.values(globals))
  return module.exports
}
test('PNG export captures the whole receipt, uses a safe filename and cleans temporary download resources', async () => {
  const events = []
  const timers = []
  const paper = { offsetWidth: 640, scrollHeight: 12000, querySelectorAll: () => [] }
  const link = { click: () => events.push('download'), remove: () => events.push('link removed') }
  let capture
  const output = outputModule({
    document: { createElement: () => link, body: { appendChild: element => assert.equal(element, link) } },
    URL: { createObjectURL: blob => { assert.equal(blob.type, 'image/png'); return 'blob:receipt' }, revokeObjectURL: url => events.push(url) },
    setTimeout: callback => { timers.push(callback); return 1 }, clearTimeout() {},
  }, async (node, options) => { capture = { node, options }; return new Blob(['png'], { type: 'image/png' }) })
  await output.saveOfflineBillImage(paper, 'BR/R:123')
  assert.equal(capture.node, paper)
  assert.equal(capture.options.pixelRatio, 1.25)
  assert.ok(paper.offsetWidth * paper.scrollHeight * capture.options.pixelRatio ** 2 <= 12_000_000)
  assert.ok(paper.scrollHeight * capture.options.pixelRatio <= 16000)
  assert.equal(capture.options.skipFonts, true)
  assert.equal(capture.options.backgroundColor, '#faf8f1')
  assert.equal(link.download, 'Poshakh-bill-BR-R-123.png')
  assert.deepEqual(events, ['download', 'link removed'])
  timers[0]()
  assert.deepEqual(events, ['download', 'link removed', 'blob:receipt'])
})

test('print opens a visible document during the click and prints only on its own explicit button', () => {
  const events = []
  const nodes = []
  const target = {
    open() {}, write() {}, close() {}, querySelectorAll: () => [],
    title: '',
    images: [],
    head: { appendChild: style => { if (style.tag === 'style') assert.match(style.textContent, /receipt CSS/) } },
    body: { appendChild: node => nodes.push(node) },
    createElement: tag => ({ tag, append: (...children) => nodes.push(...children) }),
  }
  const output = outputModule({
    window: { open: () => { events.push('open'); return { document: target, print: () => events.push('print') } } },
  })
  output.printOfflineBill({ outerHTML: '<section>Receipt</section>' }, 'receipt CSS', 'Poshakh bill BR-123')
  assert.equal(target.title, 'Poshakh bill BR-123')
  assert.deepEqual(events, ['open'])
  const print = nodes.find(node => node.tag === 'button')
  print.onclick()
  assert.deepEqual(events, ['open', 'print'])
  assert.equal(nodes.at(-1).innerHTML, '<section>Receipt</section>')
  assert.throws(() => browserOutput({ window: { open: () => null } }).openDocumentPrintView('Bill', '', ''), /blocked.*Download PDF/)
})

test('broken receipt images and null PNG output fail explicitly without downloading', async () => {
  let downloads = 0
  const output = outputModule({ document: { createElement: () => { downloads++; return {} } } }, async () => null)
  await assert.rejects(output.saveOfflineBillImage({
    offsetWidth: 640, scrollHeight: 1000, querySelectorAll: () => [{ complete: true, naturalWidth: 0 }],
  }, 'receipt'), /image could not load/)
  await assert.rejects(output.saveOfflineBillImage({
    offsetWidth: 640, scrollHeight: 1000, querySelectorAll: () => [],
  }, 'receipt'), /image could not be created/)
  assert.equal(downloads, 0)
})

test('combineBills merges a product bill with its linked tailoring bill into one receipt', () => {
  const product = { id: 'p1', billKind: 'product', orderNumber: 'FC-1', customerName: 'Asha', createdAt: '2026-12-01T10:00:00Z',
    items: [{ itemName: 'Silk', qty: 2, price: 500 }], totalBill: 1000, advancePaid: 1000, paymentMode: 'UPI', status: 'Paid' }
  const tailoring = { id: 't1', billKind: 'tailoring', relatedProductOrderId: 'p1', relatedProductOrderNumber: 'FC-1', orderNumber: 'FC-2',
    customerName: 'Asha', createdAt: '2026-12-01T11:00:00Z', items: [{ itemName: 'Blouse stitching', qty: 1, price: 800, lineType: 'service' }],
    totalBill: 800, advancePaid: 300, paymentMode: 'Cash', status: 'Pending' }
  const cancelled = { ...tailoring, id: 't2', orderNumber: 'FC-3', status: 'Cancelled' }
  const bill = labels.combineBills([tailoring, product, cancelled])
  assert.equal(bill.orderNumber, 'FC-1 + FC-2')
  assert.deepEqual([bill.totalBill, bill.advancePaid, bill.balanceDue], [1800, 1300, 500])
  assert.equal(bill.items.length, 2)
  assert.equal(bill.items[0].group, 'Products · FC-1')
  assert.equal(bill.items[1].group, 'Tailoring · FC-2')
  assert.equal(bill.paymentMode, 'UPI, Cash')
  assert.equal(bill.relatedProductOrderNumber, undefined)
  assert.match(labels.billWhatsAppMessage(bill), /Combined product \+ tailoring bill/)
})

test('consolidated receipt shows tailoring charges stored on garments, once', () => {
  const product = { id: 'p1', billKind: 'product', purchaseId: 'p1', orderNumber: 'FC-1', customerName: 'Asha',
    items: [{ itemName: 'Silk', qty: 2, price: 500 }], totalBill: 1000, advancePaid: 1000, status: 'Paid' }
  // Separate tailoring bill as saved: no stock items, charges live on garments.
  const tailoring = { id: 't1', billKind: 'tailoring', purchaseId: 'p1', orderNumber: 'FC-2', customerName: 'Asha',
    items: [], garments: [{ type: 'Blouse', quantity: 1, serviceCharge: 800, addonCharges: 100, addons: ['Lining'] }],
    totalBill: 900, advancePaid: 400, status: 'Pending' }
  const bill = labels.combineBills([labels.orderReceipt(product), labels.orderReceipt(tailoring), labels.orderReceipt(tailoring)])
  assert.equal(bill.orderNumber, 'FC-1 + FC-2')
  assert.deepEqual([bill.totalBill, bill.advancePaid, bill.balanceDue], [1900, 1400, 500])
  assert.deepEqual(bill.items.map(item => item.itemName), ['Silk', 'Blouse', 'Lining (Blouse)'])
  assert.equal(bill.items[1].group, 'Tailoring · FC-2')
})

test('unnamed add-on charges are named from the price list (BR-R-000201 pattern)', () => {
  const prices = { 'Kurta with Trousers': { addons: { Lining: 350, Padding: 100 } } }
  const bill = labels.orderReceipt({
    orderNumber: 'BR-R-000201', customerName: 'Buyer', totalBill: 8500, advancePaid: 0,
    garments: [
      { type: 'Kurta with Trousers', serviceCharge: 1900, addonCharges: 450, addons: [] },
      { type: 'Kurta with Trousers', serviceCharge: 1900, addonCharges: 350 },
      { type: 'Kurta with Trousers', serviceCharge: 1900, addonCharges: 999, instructions: 'piping on neckline' },
    ],
  }, prices)
  const names = bill.items.map(item => item.itemName)
  assert.ok(names.includes('Lining, Padding (Kurta with Trousers)'), names.join(' | '))
  assert.ok(names.includes('Lining (Kurta with Trousers)'), names.join(' | '))
  assert.ok(names.includes('Piping (Kurta with Trousers)'), names.join(' | '))
  assert.ok(!names.some(name => /add-ons$/.test(name)), names.join(' | '))
  assert.deepEqual(labels.resolveAddonNames('Kurta with Trousers', 450, '', prices), ['Lining', 'Padding'])
  assert.deepEqual(labels.resolveAddonNames('Kurta with Trousers', 123, '', prices), [])
})
