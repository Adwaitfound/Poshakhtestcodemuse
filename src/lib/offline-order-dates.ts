export interface DatedOfflineOrder {
  orderDate?: string
  createdAt?: string | { toDate: () => Date }
  status?: string
  totalBill?: number | string
  totalAmount?: number | string
  advancePaid?: number | string
  paidAmount?: number | string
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
