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
      /order|settlement|payable|commission|gross|sale|amount|style|sku|fee|gst|shipping|return/.test(cell) ? 1 : 0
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
  }
  if (c.net < 0 && c.gross < 0) throw new Error('Settlement file needs a gross/sale amount or net payable column.')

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
    const netPayable = c.net >= 0 ? settlementNumber(cells[c.net]) : grossAmount - commission - fees - gst - shipping - returns
    if (!grossAmount && !netPayable && !commission && !fees) continue
    rows.push({
      settlementDate: c.settlementDate >= 0 ? dateText(cells[c.settlementDate]) : null,
      settlementId: c.settlementId >= 0 ? text(cells[c.settlementId]) || null : null,
      orderId: c.orderId >= 0 ? text(cells[c.orderId]) || null : null,
      styleId: c.styleId >= 0 ? text(cells[c.styleId]) || null : null,
      sku: c.sku >= 0 ? text(cells[c.sku]) || null : null,
      grossAmount, commission, fees, gst, shipping, returns, netPayable, raw,
    })
  }
  if (!rows.length) throw new Error('No settlement rows were detected in this file.')
  const warnings: string[] = []
  if (c.orderId < 0) warnings.push('No order ID column detected; rows can be totalled but not matched order-by-order.')
  if (c.settlementDate < 0) warnings.push('No settlement date column detected; import date will be used for ageing.')
  if (c.net < 0) warnings.push('No net payable column detected; net was calculated from gross minus detected deductions.')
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
