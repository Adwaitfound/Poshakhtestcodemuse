export interface DatedOfflineOrder {
  orderDate?: string
  createdAt?: string | { toDate: () => Date }
  status?: string
  totalBill?: number | string
  totalAmount?: number | string
  advancePaid?: number | string
  paidAmount?: number | string
  balanceDue?: number | string
  balanceAmount?: number | string
  paymentReceipts?: { amount: number; receivedAt: string | null; paymentMode?: string | null }[]
}

export function indiaDate(value: Date = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(value)
}

export function validateOrderDate(value: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString().slice(0, 10) !== value) {
    throw new Error('Choose a valid order date.')
  }
  return value
}

export function orderBusinessDate(order: DatedOfflineOrder) {
  if (order.orderDate) return validateOrderDate(order.orderDate)
  const created = typeof order.createdAt === 'object' ? order.createdAt.toDate() : new Date(order.createdAt || '')
  return Number.isFinite(created.getTime()) ? indiaDate(created) : ''
}

export function orderCollections(order: DatedOfflineOrder) {
  // Without audited receipt dates, do not assign cumulative payments to an invented day.
  return order.paymentReceipts || [{ amount: order.status === 'Cancelled' ? 0 : Number(order.advancePaid ?? order.paidAmount ?? 0), receivedAt: null }]
}

export function collectionsForPeriod(orders: DatedOfflineOrder[], start: string, end: string) {
  return orders.flatMap(orderCollections).reduce((sum, receipt) => {
    if (!receipt.receivedAt) return sum
    const date = new Date(receipt.receivedAt)
    if (!Number.isFinite(date.getTime())) throw new Error('A recorded collection date is invalid.')
    const day = indiaDate(date)
    return day >= start && day < end ? sum + receipt.amount : sum
  }, 0)
}

export function monthDateRange(now = new Date(), offset = 0) {
  const [year, month] = indiaDate(now).split('-').map(Number)
  const start = new Date(Date.UTC(year, month - 1 + offset, 1))
  const end = new Date(Date.UTC(year, month + offset, 1))
  return { start: start.toISOString().slice(0, 10), end: end.toISOString().slice(0, 10) }
}

const roundPaise = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100
const amountOrNull = (value: number | string | undefined) => {
  if (value === undefined || value === null || value === '') return null
  const amount = Number(value)
  return Number.isFinite(amount) ? amount : null
}

/**
 * Revenue division for one calendar month (India dates).
 *
 * Two different questions were previously mixed on one card:
 *  1. Orders taken in the month: revenue = paid so far against those
 *     orders + still outstanding on those orders.
 *  2. Cash collected during the month (by actual receipt date): split by
 *     whether the order was taken in the month or in an earlier month.
 * Outstanding is also split the same way, so total outstanding is the sum
 * of the parts. Cancelled orders never count as revenue or outstanding;
 * a dated refund receipt on one still counts in cash collected (as a
 * negative) under "other" so the cash total matches the receipt ledger.
 * Payments with no verified receipt date count in "paid so far" (they
 * reduce outstanding) but are never assigned to a month's collections.
 */
export function monthRevenueDivision(orders: DatedOfflineOrder[], now = new Date()) {
  const { start, end } = monthDateRange(now)
  const division = {
    start,
    end,
    currentOrderCount: 0,
    currentRevenue: 0,
    paidAgainstCurrent: 0,
    outstandingCurrent: 0,
    overpaidCurrent: 0,
    olderOrderCount: 0,
    outstandingOlder: 0,
    otherOutstanding: 0,
    totalOutstanding: 0,
    collectedInMonthFromCurrent: 0,
    collectedInMonthFromOlder: 0,
    collectedInMonthFromOther: 0,
    totalCollectedInMonth: 0,
    unknownCollectionCount: 0,
    unknownCollectionAmount: 0,
  }

  for (const order of orders) {
    let businessDate = ''
    try { businessDate = orderBusinessDate(order) } catch { businessDate = '' }
    const bucket = businessDate >= start && businessDate < end
      ? 'current'
      : businessDate && businessDate < start
        ? 'older'
        : 'other'

    // Cash collected during the month, by actual receipt date.
    for (const receipt of orderCollections(order)) {
      if (!receipt.receivedAt) {
        if (order.status !== 'Cancelled' && receipt.amount !== 0) {
          division.unknownCollectionCount += 1
          division.unknownCollectionAmount += receipt.amount
        }
        continue
      }
      const received = new Date(receipt.receivedAt)
      if (!Number.isFinite(received.getTime())) throw new Error('A recorded collection date is invalid.')
      const day = indiaDate(received)
      if (day < start || day >= end) continue
      if (order.status === 'Cancelled' || bucket === 'other') division.collectedInMonthFromOther += receipt.amount
      else if (bucket === 'current') division.collectedInMonthFromCurrent += receipt.amount
      else division.collectedInMonthFromOlder += receipt.amount
    }

    if (order.status === 'Cancelled') continue

    const paidRaw = amountOrNull(order.advancePaid) ?? amountOrNull(order.paidAmount)
    const balanceRaw = amountOrNull(order.balanceDue) ?? amountOrNull(order.balanceAmount)
    const totalRaw = amountOrNull(order.totalBill) ?? amountOrNull(order.totalAmount)
    const total = totalRaw ?? (paidRaw !== null && balanceRaw !== null ? paidRaw + balanceRaw : 0)
    const paid = paidRaw ?? (balanceRaw !== null
      ? total - balanceRaw
      : orderCollections(order).reduce((sum, receipt) => sum + receipt.amount, 0))
    // Cap paid-at-total so revenue = paid so far + outstanding always
    // reconciles; any excess is an overpayment/refund due, shown apart.
    const paidAgainst = Math.min(Math.max(paid, 0), Math.max(total, 0))
    const outstanding = Math.max(0, total - paid)
    const overpaid = Math.max(0, paid - total)

    if (bucket === 'current') {
      division.currentOrderCount += 1
      division.currentRevenue += total
      division.paidAgainstCurrent += paidAgainst
      division.outstandingCurrent += outstanding
      division.overpaidCurrent += overpaid
    } else if (bucket === 'older') {
      division.olderOrderCount += 1
      division.outstandingOlder += outstanding
    } else {
      division.otherOutstanding += outstanding
    }
  }

  division.totalCollectedInMonth = division.collectedInMonthFromCurrent
    + division.collectedInMonthFromOlder + division.collectedInMonthFromOther
  division.totalOutstanding = division.outstandingCurrent
    + division.outstandingOlder + division.otherOutstanding

  for (const key of Object.keys(division) as (keyof typeof division)[]) {
    if (typeof division[key] === 'number' && !key.endsWith('Count')) {
      division[key] = roundPaise(division[key] as number) as never
    }
  }
  return division
}
