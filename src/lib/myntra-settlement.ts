export type MyntraSettlementRow = {
  settlementDate: string | null
  settlementId: string | null
  orderId: string | null
  styleId: string | null
  sku: string | null
  grossAmount: number
  commission: number
  fees: number
  gst: number
  shipping: number
  returns: number
  netPayable: number
  // CA method (order-by-order expected vs actually settled)
  paymentType: 'postpaid' | 'prepaid' | 'unknown'
  expectedAmount: number
  settledAmount: number
  forwardSettlement: number
  reverseSettlement: number
  raw: Record<string, string>
}

const norm = (v: unknown) => String(v ?? '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '')
const text = (v: unknown) => {
  if (v instanceof Date) return v.toISOString().slice(0, 10)
  return String(v ?? '').trim()
}
export const settlementNumber = (v: unknown) => {
  if (typeof v === 'number') return Number.isFinite(v) ? v : 0
  const raw = String(v ?? '').trim()
  if (!raw) return 0
  const negative = /^\(.*\)$/.test(raw) || raw.startsWith('-')
  const value = Number(raw.replace(/[^0-9.]/g, ''))
  return Number.isFinite(value) ? (negative ? -value : value) : 0
}
const dateText = (v: unknown) => {
  const s = text(v)
  if (!s) return null
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return s.slice(0, 10)
  const m = s.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{2,4})/)
  if (m) return `${m[3].length === 2 ? `20${m[3]}` : m[3]}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
  const parsed = new Date(s)
  return Number.isNaN(parsed.getTime()) ? null : parsed.toISOString().slice(0, 10)
}

function findHeader(grid: unknown[][]) {
  let best = -1
  let bestScore = 0
  grid.slice(0, 30).forEach((row, index) => {
    const cells = row.map(norm)
    const score = cells.reduce((sum, cell) => sum + (
      /order|settlement|payable|commission|gross|sale|amount|style|sku|fee|gst|shipping|return|postpaid|prepaid|projected|settled|expected|forward|reverse|paymenttype/.test(cell) ? 1 : 0
    ), 0)
    if (score > bestScore) { best = index; bestScore = score }
  })
  return bestScore >= 2 ? best : -1
}

export function parseMyntraSettlementGrid(grid: unknown[][]): { rows: MyntraSettlementRow[]; headers: string[]; warnings: string[] } {
  const headerIndex = findHeader(grid)
  if (headerIndex < 0) throw new Error('Could not find Myntra settlement headers. Upload the original settlement CSV/XLSX.')
  const headers = grid[headerIndex].map(v => text(v))
  const keys = headers.map(norm)
  const col = (...patterns: RegExp[]) => keys.findIndex(key => patterns.some(pattern => pattern.test(key)))
  const c = {
    settlementDate: col(/settlementdate|payoutdate|paymentdate|transactiondate|^date$/),
    settlementId: col(/settlementid|payoutid|paymentid|utr|referenceno/),
    orderId: col(/orderid|orderno|ordernumber|myntraorder/),
    styleId: col(/styleid|styleno|stylecode/),
    sku: col(/sellersku|^sku$|skuid|itemsku/),
    gross: col(/grossamount|grosssale|saleamount|salesamount|mrpamount|orderamount|gross/),
    commission: col(/commission/),
    fees: col(/platformfee|marketplacefee|servicefee|fixedfee|closingfee|^fee$|fees/),
    gst: col(/gst|taxamount|tds|tcs/),
    shipping: col(/shipping|logistic|deliverycharge|forwardcharge|reversecharge/),
    returns: col(/returnamount|refund|returncharge|rto/),
    net: col(/netpayable|payableamount|settlementamount|netamount|payoutamount|amountpayable/),
    paymentType: col(/paymenttype|paymentmode|paytype|collectiontype|^cod$|prepaidpostpaid/),
    expected: col(/banksettlementprojected|expectedsettlement|expectedamount|projectedsettlement|expectedpayable|totalexpected/),
    settled: col(/banksettlementsettled|settledamount|actualsettlement|amountsettled|settledpayable/),
    forward: col(/forwardsettlement|fwdsettlement|forwardamount|forwardpayable/),
    reverse: col(/reversesettlement|rvsamount|reversesettlementamount|reverseamount|reversepayable/),
  }
  if (c.net < 0 && c.gross < 0 && c.expected < 0 && c.settled < 0 && c.forward < 0) throw new Error('Settlement file needs a gross/sale, net payable, or expected/settled settlement column.')

  const rows: MyntraSettlementRow[] = []
  for (const cells of grid.slice(headerIndex + 1)) {
    if (!cells.some(v => text(v))) continue
    const raw: Record<string, string> = {}
    headers.forEach((header, i) => { if (header) raw[header] = text(cells[i]) })
    const grossAmount = c.gross >= 0 ? settlementNumber(cells[c.gross]) : 0
    const commission = Math.abs(c.commission >= 0 ? settlementNumber(cells[c.commission]) : 0)
    const fees = Math.abs(c.fees >= 0 ? settlementNumber(cells[c.fees]) : 0)
    const gst = Math.abs(c.gst >= 0 ? settlementNumber(cells[c.gst]) : 0)
    const shipping = Math.abs(c.shipping >= 0 ? settlementNumber(cells[c.shipping]) : 0)
    const returns = Math.abs(c.returns >= 0 ? settlementNumber(cells[c.returns]) : 0)
    const forwardSettlement = c.forward >= 0 ? settlementNumber(cells[c.forward]) : 0
    const reverseSettlement = c.reverse >= 0 ? Math.abs(settlementNumber(cells[c.reverse])) : 0
    const settledAmount = c.settled >= 0 ? settlementNumber(cells[c.settled])
      : (c.forward >= 0 || c.reverse >= 0) ? forwardSettlement - reverseSettlement : 0
    const expectedAmount = c.expected >= 0 ? settlementNumber(cells[c.expected]) : 0
    const payRaw = c.paymentType >= 0 ? text(cells[c.paymentType]).toLowerCase() : ''
    const paymentType: MyntraSettlementRow['paymentType'] =
      /post|cod|cash/.test(payRaw) ? 'postpaid' : /pre|online|upi|card/.test(payRaw) ? 'prepaid' : 'unknown'
    const netPayable = c.net >= 0 ? settlementNumber(cells[c.net])
      : (c.settled >= 0 || c.forward >= 0 || c.reverse >= 0) ? settledAmount
      : grossAmount - commission - fees - gst - shipping - returns
    if (!grossAmount && !netPayable && !commission && !fees && !expectedAmount && !settledAmount) continue
    rows.push({
      settlementDate: c.settlementDate >= 0 ? dateText(cells[c.settlementDate]) : null,
      settlementId: c.settlementId >= 0 ? text(cells[c.settlementId]) || null : null,
      orderId: c.orderId >= 0 ? text(cells[c.orderId]) || null : null,
      styleId: c.styleId >= 0 ? text(cells[c.styleId]) || null : null,
      sku: c.sku >= 0 ? text(cells[c.sku]) || null : null,
      grossAmount, commission, fees, gst, shipping, returns, netPayable, paymentType, expectedAmount, settledAmount, forwardSettlement, reverseSettlement, raw,
    })
  }
  if (!rows.length) throw new Error('No settlement rows were detected in this file.')
  const warnings: string[] = []
  if (c.orderId < 0) warnings.push('No order ID column detected; rows can be totalled but not matched order-by-order.')
  if (c.settlementDate < 0) warnings.push('No settlement date column detected; import date will be used for ageing.')
  if (c.net < 0 && c.settled < 0 && c.forward < 0) warnings.push('No net payable column detected; net was calculated from gross minus detected deductions.')
  if (c.paymentType < 0) warnings.push('No prepaid/postpaid column detected; CA postpaid-only payout cannot be split for this file — upload the order-flow / settlement file with payment type.')
  if (c.expected < 0) warnings.push('No expected/projected settlement column detected; pending shortfall cannot be calculated order-by-order for this file.')
  return { rows, headers, warnings }
}

export function parseDelimitedSettlement(raw: string): unknown[][] {
  const lines = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(line => line.trim())
  const delimiter = lines[0]?.includes('\t') ? '\t' : ','
  return lines.map(line => {
    const out: string[] = []
    let current = ''
    let quoted = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') {
        if (quoted && line[i + 1] === '"') { current += '"'; i++ } else quoted = !quoted
      } else if (ch === delimiter && !quoted) { out.push(current.trim()); current = '' }
      else current += ch
    }
    out.push(current.trim())
    return out
  })
}

export function summariseMyntraSettlements(rows: MyntraSettlementRow[]) {
  const sum = (key: keyof MyntraSettlementRow) => Math.round(rows.reduce((s, r) => s + Number(r[key] || 0), 0) * 100) / 100
  const grossAmount = sum('grossAmount')
  const netPayable = sum('netPayable')
  return {
    rows: rows.length,
    orders: new Set(rows.map(r => r.orderId).filter(Boolean)).size,
    grossAmount,
    commission: sum('commission'),
    fees: sum('fees'),
    gst: sum('gst'),
    shipping: sum('shipping'),
    returns: sum('returns'),
    deductions: Math.round((grossAmount - netPayable) * 100) / 100,
    netPayable,
    firstDate: rows.map(r => r.settlementDate).filter(Boolean).sort()[0] || null,
    lastDate: rows.map(r => r.settlementDate).filter(Boolean).sort().at(-1) || null,
  }
}

const r2 = (v: number) => Math.round(v * 100) / 100

export type MyntraCAOrder = {
  orderId: string
  paymentType: 'postpaid' | 'prepaid' | 'unknown'
  expected: number
  settled: number
  forward: number
  reverse: number
  pending: number
  status: 'fully-settled' | 'partly-settled' | 'unsettled' | 'over-settled'
}

/**
 * CA method from the 23 Sep 2026 meeting: order-by-order expected vs
 * actually settled. Settled for an order = forward settlement − reverse
 * settlement (some orders are only partly settled, so totals are summed
 * per order, never assumed). Pending = expected − settled (the shortfall).
 * Myntra pays out postpaid only, so only postpaid settled counts as bank
 * payout; prepaid is shown separately and never added to payout truth.
 */
export function summariseMyntraCAMethod(rows: MyntraSettlementRow[]) {
  const byOrder = new Map<string, MyntraCAOrder & { rows: number }>()
  rows.forEach((row, i) => {
    const key = row.orderId || `row-${i + 1}`
    const cur = byOrder.get(key) || {
      orderId: row.orderId || '(no order id)', paymentType: row.paymentType,
      expected: 0, settled: 0, forward: 0, reverse: 0, pending: 0,
      status: 'unsettled' as const, rows: 0,
    }
    cur.expected += row.expectedAmount || 0
    cur.settled += row.settledAmount || 0
    cur.forward += row.forwardSettlement || 0
    cur.reverse += row.reverseSettlement || 0
    if (cur.paymentType === 'unknown' && row.paymentType !== 'unknown') cur.paymentType = row.paymentType
    cur.rows += 1
    byOrder.set(key, cur)
  })
  const orders: MyntraCAOrder[] = Array.from(byOrder.values()).map(o => {
    const expected = r2(o.expected), settled = r2(o.settled)
    const pending = r2(expected - settled)
    const status: MyntraCAOrder['status'] =
      expected > 0 && pending < -0.5 ? 'over-settled'
      : expected > 0 && Math.abs(pending) <= 0.5 ? 'fully-settled'
      : settled > 0.5 ? 'partly-settled' : 'unsettled'
    return { orderId: o.orderId, paymentType: o.paymentType, expected, settled, forward: r2(o.forward), reverse: r2(o.reverse), pending, status }
  })
  const bucket = (type: MyntraCAOrder['paymentType']) => {
    const list = orders.filter(o => o.paymentType === type)
    return {
      orders: list.length,
      expected: r2(list.reduce((s, o) => s + o.expected, 0)),
      settled: r2(list.reduce((s, o) => s + o.settled, 0)),
      pending: r2(list.reduce((s, o) => s + o.pending, 0)),
      fullySettled: list.filter(o => o.status === 'fully-settled').length,
      partlySettled: list.filter(o => o.status === 'partly-settled').length,
      unsettled: list.filter(o => o.status === 'unsettled').length,
      overSettled: list.filter(o => o.status === 'over-settled').length,
    }
  }
  const postpaid = bucket('postpaid'), prepaid = bucket('prepaid'), unknown = bucket('unknown')
  const hasExpected = orders.some(o => o.expected !== 0)
  const hasPaymentType = postpaid.orders + prepaid.orders > 0
  return {
    method: 'CA order-by-order: pending = expected − settled; settled = forward − reverse; Myntra pays postpaid only',
    ready: hasExpected,
    hasPaymentType,
    orders: orders.length,
    postpaid, prepaid, unknown,
    // Bank payout truth: postpaid settled only. Prepaid never counts.
    bankPayoutExpected: postpaid.expected,
    bankPayoutSettled: postpaid.settled,
    bankPayoutPending: postpaid.pending,
    totalExpected: r2(postpaid.expected + prepaid.expected + unknown.expected),
    totalSettled: r2(postpaid.settled + prepaid.settled + unknown.settled),
    totalPending: r2(postpaid.pending + prepaid.pending + unknown.pending),
    topPending: orders.filter(o => o.pending > 0.5).sort((a, b) => b.pending - a.pending).slice(0, 15),
    partlySettledOrders: orders.filter(o => o.status === 'partly-settled').sort((a, b) => b.pending - a.pending).slice(0, 15),
  }
}

const MONTH_NAMES: Record<string, string> = {
  january: '01', february: '02', march: '03', april: '04', may: '05', june: '06',
  july: '07', august: '08', september: '09', october: '10', november: '11', december: '12',
  jan: '01', feb: '02', mar: '03', apr: '04', jun: '06', jul: '07', aug: '08',
  sep: '09', sept: '09', oct: '10', nov: '11', dec: '12',
}

/**
 * Settlement period ('YYYY-MM') for a Myntra file. PnL workbooks carry no
 * date column on SKU_Detail — the period lives on PnL_Summary as
 * "Orders Received During: September 2026" — so scan every sheet's cells,
 * then fall back to a YYYY-MM in the file name. Without the period in the
 * dedupe fingerprint, identical SKU rows in two months (Aug/Sep 2026 share
 * gross/units) hash identically and the later month is wrongly skipped.
 */
export function detectSettlementPeriod(cellTexts: string[], fileName?: string): string | null {
  for (const value of cellTexts) {
    const m = String(value).match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(20\d{2})\b/i)
    if (m) return `${m[2]}-${MONTH_NAMES[m[1].toLowerCase()]}`
  }
  return periodFromFileName(fileName)
}

export function periodFromFileName(fileName?: string | null): string | null {
  if (!fileName) return null
  const iso = fileName.match(/(20\d{2})[-_](0[1-9]|1[0-2])(?!\d)/)
  if (iso) return `${iso[1]}-${iso[2]}`
  const named = fileName.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December|Jan|Feb|Mar|Apr|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[-_ ]?(20\d{2})\b/i)
  if (named) return `${named[2]}-${MONTH_NAMES[named[1].toLowerCase()]}`
  return null
}
