import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

function load(file) {
  const code = ts.transpileModule(readFileSync(new URL(file, import.meta.url), 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  new Function('module', 'exports', code)(module, module.exports)
  return module.exports
}
const quotes = load('../../src/lib/customer-app-quote.ts')
const { sendWhatsAppTemplate } = load('../../src/lib/whatsapp-message.ts')
const rate = async () => Response.json({ base: 'INR', amount: 1, date: new Date().toISOString().slice(0, 10), rates: { GBP: 0.0082806 } })

test('UK staff enter base INR, revisions never compound markup, and customer messages use GBP', async () => {
  const input = { fabric: 0, tailoring: 1200, callRequested: true }
  const first = await quotes.ukCustomerAppQuote(input, 'Designer', undefined, rate)
  assert.equal(first.quote.tailoring, 3600)
  assert.equal(first.quote.uk.tailoring, 29.81)
  assert.equal(first.quote.uk.dueNow, 5.96)
  const second = await quotes.ukCustomerAppQuote(input, 'Designer', first.quote, rate)
  assert.equal(second.quote.tailoring, 3600)
  assert.equal(second.quote.uk.base.tailoring, 1200)
  assert.equal(second.quote.revision, 2)
  const message = quotes.customerAppQuoteMessage('UK-1', 'Test customer', second.quote)
  assert.match(message, /£29\.81/)
  assert.match(message, /Shipping included/)
  assert.ok(!message.includes('₹'))
  await assert.rejects(quotes.ukCustomerAppQuote(input, 'Designer', undefined, async () => Response.json({
    base: 'INR', amount: 1, date: '2020-01-01', rates: { GBP: 0.008 },
  })), /out of date/)
})

test('WhatsApp preserves explicit international numbers and existing Indian formatting', async () => {
  for (const [phone, recipient] of [['+447700900000', '447700900000'], ['(98765) 43210', '919876543210'], ['+91 98765 43210', '919876543210']]) {
    let payload
    await sendWhatsAppTemplate({ apiVersion: 'v23.0', phoneNumberId: '12345', token: 'test', template: 'quote', language: 'en' },
      phone, ['Customer', 'Custom design', '£5.96'], async (_url, init) => {
        payload = JSON.parse(init.body)
        return Response.json({ messages: [{ id: 'test-message' }] })
      })
    assert.equal(payload.to, recipient)
  }
})

test('UK bills display in GBP at the order rate while India bills stay in rupees', () => {
  const { billMoney, quoteEstimateLedger } = load('../../src/lib/order-currency.ts')
  const uk = { appMarket: 'GB', appExchangeRate: { gbpPerInr: 0.0082806 } }
  assert.equal(billMoney(uk)(quoteEstimateLedger(uk, 1200)), '£29.81')
  assert.equal(billMoney({ ...uk, appPaymentRate: { gbpPerInr: 0.01 } })(3600), '£36.00')
  assert.equal(billMoney({})(1200), '₹1,200')
  assert.equal(quoteEstimateLedger({}, 1200), 1200)
})

test('new order alerts skip the first load and old rows, include staff orders, one alert per app purchase', () => {
  const { detectNewOrders } = load('../../src/lib/new-order-alerts.ts')
  const now = Date.parse('2026-12-02T10:00:00Z')
  const at = '2026-12-02T09:59:00Z'
  const rows = [
    { id: 'p', created_at: at, appOrderRef: 'PoshakhUKAPPCSM1005', billKindForDisplay: 'product' },
    { id: 't', created_at: at, appOrderRef: 'PoshakhUKAPPCSM1005', billKindForDisplay: 'tailoring' },
    { id: 'mine', created_at: at, createdBy: 'Papori' },
    { id: 'old', created_at: '2026-12-01T09:00:00Z' },
    { id: 'seen', created_at: at },
  ]
  assert.deepEqual(detectNewOrders(null, rows, now), [])
  assert.deepEqual(detectNewOrders(new Set(['seen']), rows, now).map(row => row.id), ['t', 'mine'])
})

test('alert tracker catches new UK requests and avoids a second alert for their paired bill', () => {
  const { createOrderAlertTracker } = load('../../src/lib/new-order-alerts.ts')
  const tracker = createOrderAlertTracker()
  const now = Date.parse('2026-12-02T10:00:00Z')
  const base = { created_at: new Date(now).toISOString(), appOrderRef: 'PoshakhUKAPPCSM1005' }
  const existing = { id: 'existing', created_at: base.created_at }
  const product = { ...base, id: 'product', billKindForDisplay: 'product' }
  const tailoring = { ...base, id: 'tailoring', billKindForDisplay: 'tailoring' }
  assert.deepEqual(tracker.update([existing], now), [])
  assert.deepEqual(tracker.update([existing, product], now + 20_000).map(row => row.id), ['product'])
  assert.deepEqual(tracker.update([existing, product, tailoring], now + 40_000), [])
})

test('alert tracker catches orders missed during a longer connectivity interruption', () => {
  const { createOrderAlertTracker } = load('../../src/lib/new-order-alerts.ts')
  const tracker = createOrderAlertTracker()
  const now = Date.parse('2026-12-02T10:00:00Z')
  tracker.update([], now)
  const missed = { id: 'missed', created_at: new Date(now + 60_000).toISOString() }
  assert.deepEqual(tracker.update([missed], now + 60 * 60_000, 61 * 60_000).map(row => row.id), ['missed'])
})

test('order monitor retries failed reads and announces the missed purchase once', async () => {
  const { createOrderAlertMonitor } = load('../../src/lib/new-order-alerts.ts')
  const start = Date.parse('2026-12-02T10:00:00Z')
  let time = start, fail = false, rows = [], failures = 0, recovered = 0
  const cutoffs = [], alerts = []
  const monitor = createOrderAlertMonitor(async oldest => {
    cutoffs.push(oldest)
    if (fail) throw new Error('offline')
    return rows
  }, orders => alerts.push(orders), () => failures++, () => recovered++, () => time)
  await monitor.check()
  time += 20_000
  fail = true
  await monitor.check()
  assert.equal(failures, 1)
  time = start + 60 * 60_000
  fail = false
  rows = [{ id: 'uk', appOrderRef: 'UK-1', created_at: new Date(start + 60_000).toISOString() }]
  await monitor.check()
  assert.equal(cutoffs[2], start - 2000)
  assert.deepEqual(alerts.map(group => group.map(row => row.id)), [['uk']])
  assert.equal(recovered, 2)
  await monitor.check()
  assert.equal(alerts.length, 1)
  monitor.stop()
  await monitor.check()
  assert.equal(cutoffs.length, 4)
})

test('sound is unlocked by a user gesture and the authorized sale recording plays', async () => {
  const { unlockOrderSound, playCashSound } = load('../../src/lib/new-order-alerts.ts')
  const previous = globalThis.window
  const previousFetch = globalThis.fetch
  const sources = []
  let requestedUrl
  class AudioContext {
    state = 'suspended'
    destination = {}
    async resume() { this.state = 'running' }
    async decodeAudioData(data) { return { decodedFrom: data } }
    createBufferSource() {
      const source = { buffer: null, connect() {}, start() {} }
      sources.push(source)
      return source
    }
  }
  globalThis.window = { AudioContext }
  globalThis.fetch = async url => {
    requestedUrl = url
    return { ok: true, arrayBuffer: async () => new ArrayBuffer(16) }
  }
  try {
    assert.equal(playCashSound(), false)
    assert.equal(await unlockOrderSound(), true)
    assert.equal(playCashSound(), true)
    assert.equal(requestedUrl, '/shopify-sale-sound.mp3')
    assert.equal(sources.length, 1)
    assert.equal(sources[0].buffer.decodedFrom.byteLength, 16)
  } finally {
    if (previous === undefined) delete globalThis.window
    else globalThis.window = previous
    globalThis.fetch = previousFetch
  }
})

test('UK alert opens the exact order when clicked and can be dismissed', () => {
  const source = readFileSync(new URL('../../src/components/fc/NewOrderToasts.tsx', import.meta.url), 'utf8')
  const code = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  const module = { exports: {} }
  const require = createRequire(import.meta.url)
  new Function('require', 'module', 'exports', code)(name => {
    if (name === 'react') return { useEffect() {}, useState: initial => [initial, () => {}] }
    if (name === '@/lib/order-currency') return load('../../src/lib/order-currency.ts')
    if (name === '@/lib/new-order-alerts') return load('../../src/lib/new-order-alerts.ts')
    return require(name)
  }, module, module.exports)
  const order = { id: 'uk-order', appMarket: 'GB', source: 'customer-app', appIntakeKind: 'quote', orderNumber: 'PoshakhUKAPPCSM1005' }
  let opened, dismissed
  const tree = module.exports.default({ alerts: [order], showMoney: true, onOpen: value => { opened = value }, onDismiss: value => { dismissed = value } })
  const nodes = node => !node || typeof node !== 'object' ? [] : Array.isArray(node) ? node.flatMap(nodes) : [node, ...nodes(node.props?.children)]
  const buttons = nodes(tree).filter(node => node.type === 'button')
  buttons[0].props.onClick()
  buttons[1].props.onClick()
  assert.equal(opened, order)
  assert.equal(dismissed, order.id)
})
