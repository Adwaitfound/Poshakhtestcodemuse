import type { CheckoutCustomer, CheckoutJob, EditableCheckoutOrder } from './unified-checkout'
import type { OfflineBill } from './offline-bill'
import { indiaDate } from './offline-order-dates'

export type BillKind = 'product' | 'tailoring'
export const TAILORING_STAGES = ['Taken', 'Assigned', 'Sent to tailor', 'Received from tailor', 'QC', 'Rework', 'Ready', 'Delivered'] as const
export type TailoringStage = typeof TAILORING_STAGES[number]

export interface TailoringEvent {
  stage: string
  action?: string
  at?: string
  performedAt?: string
  by?: string
  performedBy?: string
  actor?: string
  tailorName?: string
  reason?: string
  photos?: string[]
}

export interface CustomerOrder extends EditableCheckoutOrder {
  source?: string
  appOrderRef?: string
  appIntakeKind?: 'payment' | 'quote'
  appMarket?: 'GB'
  shopifyOrderName?: string
  items: (EditableCheckoutOrder['items'][number] & { imageUrl?: string; fabricPhotoUrl?: string })[]
  storeId?: string
  discount?: NonNullable<OfflineBill['discount']> & NonNullable<EditableCheckoutOrder['discount']>
  billKind?: BillKind
  purchaseId?: string
  relatedProductOrderId?: string
  totalBill?: number
  totalAmount?: number
  balanceDue?: number
  refundedAmount?: number
  updatedAt?: string
  unifiedCheckout?: boolean
  orderType?: string
  garmentType?: string
  measurements?: Record<string, string>
  measurementPhotos?: string[]
  measurementUnit?: 'in' | 'cm'
  dueDate?: string
  fulfillment?: { lineId: string; status: 'Pending' | 'In progress' | 'Ready' | 'Delivered' }[]
  qualityChecks?: Record<string, import('./stitching-quality').JobQualityChecks & { ready?: unknown }>
}

export interface CustomerProfile extends CheckoutCustomer {
  measurementUnit?: 'in' | 'cm'
  customerRevision?: number
  revision?: number
  updatedAt?: string
  createdFromStore?: string
  birthday?: string
  isVIP?: boolean
  email?: string
  measurementHistory?: MeasurementRecord[]
  /** Self-taken measurements the customer entered in the Customer App, per garment; never staff-confirmed. */
  appMeasurementsByGarment?: Record<string, { garmentType: string; measurements: Record<string, string>; measurementUnit: 'in' | 'cm'; savedAt: string; appOrderRef?: string | null }>
}

export interface MeasurementRecord {
  id?: string
  garmentType: string
  measurements: Record<string, string>
  measurementUnit: 'in' | 'cm'
  measurementPhotos?: string[]
  orderId?: string
  orderNumber?: string
  jobId?: string
  confirmedAt?: string
  takenAt?: string
  measurementsConfirmed?: boolean
}

export function tailoringStage(job: CheckoutJob & { status?: string }, order?: Pick<CustomerOrder, 'fulfillment' | 'qualityChecks'>): TailoringStage {
  if (TAILORING_STAGES.includes(job.tailoringStage as TailoringStage)) return job.tailoringStage as TailoringStage
  const status = order?.fulfillment?.find(line => line.lineId === job.id)?.status || job.status
  if (status === 'Delivered' || order?.qualityChecks?.[job.id]?.delivered) return 'Delivered'
  if (status === 'Ready' || order?.qualityChecks?.[job.id]?.ready) return 'Ready'
  if (order?.qualityChecks?.[job.id]?.trial) return 'QC'
  if (order?.qualityChecks?.[job.id]?.received) return 'Received from tailor'
  if (job.sentToTailor) return 'Sent to tailor'
  if (job.tailorName) return 'Assigned'
  return 'Taken'
}

export function isTailoringOrder(order: Pick<CustomerOrder, 'billKind' | 'garments' | 'garmentType' | 'orderType'>) {
  if (order.billKind === 'product') return false
  return order.billKind === 'tailoring' || !!order.garments?.length || (!!order.garmentType && order.orderType !== 'readymade')
}

export function tailorHandoverTally(orders: CustomerOrder[], start: string, end: string) {
  const rows = new Map<string, { tailor: string; sent: number; received: number; outstanding: number }>()
  const rowFor = (tailor: string) => {
    let row = rows.get(tailor)
    if (!row) {
      row = { tailor, sent: 0, received: 0, outstanding: 0 }
      rows.set(tailor, row)
    }
    return row
  }
  for (const order of orders) {
    if (order.status === 'Cancelled' || order.appIntakeKind === 'quote' || !isTailoringOrder(order)) continue
    for (const job of order.garments ?? []) {
      const quantity = Math.max(1, Number(job.quantity) || 1)
      const tailor = canonicalTailorName(job.tailorName) || 'Not assigned'
      if (tailoringStage(job, order) === 'Sent to tailor') rowFor(tailor).outstanding += quantity
      for (const event of job.tailoringHistory ?? []) {
        const date = new Date(event.at || event.performedAt || '')
        if (!Number.isFinite(date.getTime())) continue
        const day = indiaDate(date)
        if (day < start || day > end) continue
        if (event.action === 'send' || event.stage === 'Sent to tailor') rowFor(canonicalTailorName(event.tailorName) || tailor).sent += quantity
        else if (event.action === 'receive' || event.stage === 'Received from tailor') rowFor(canonicalTailorName(event.tailorName) || tailor).received += quantity
      }
    }
  }
  return Array.from(rows.values()).sort((a, b) => a.tailor.localeCompare(b.tailor))
}

/** The three tailoring masters. Historical spellings stay in the data;
 * this mapping layer only groups them for counting and payout. */
export const TAILOR_MASTERS = ['Azeem', 'Yonis', 'Allauddin'] as const

export function canonicalTailorName(name?: string | null): string {
  const key = String(name || '').toLowerCase().replace(/[^a-z]/g, ' ')
    .split(/\s+/).filter(word => word && !['bhai', 'master', 'ji', 'ustad'].includes(word)).join('')
  if (!key) return ''
  if (['azi', 'azim', 'azeem', 'azem', 'azeembhai'].includes(key) || key.startsWith('azeem') || key.startsWith('azim')) return 'Azeem'
  if (['yonis', 'yunus', 'younis', 'yoonis', 'yonus', 'yunis'].includes(key)) return 'Yonis'
  if (['allauddin', 'alauddin', 'alladdin', 'aladdin', 'allaudin', 'alaudin'].includes(key)) return 'Allauddin'
  return String(name || '').trim()
}

export interface TailorSentJob {
  orderId: string
  orderNumber: string
  customerName: string
  jobId: string
  garment: string
  quantity: number
  tailor: string
  recordedNames: string[]
  sentDates: string[]
  trips: number
  receivedDate: string
  stage: string
  dueDate: string
}

/**
 * Jobs sent to a tailor inside an inclusive India-date range.
 * Date basis is the recorded "sent to tailor" handover (tailoringHistory
 * send events, falling back to sentToTailor.sentAt), not the bill date.
 * A job sent again for rework inside the range is listed once, with every
 * sent date and the trip count. Pass tailor='' for all tailors.
 */
export function tailorJobsSentInRange(orders: CustomerOrder[], tailor: string, start: string, end: string): TailorSentJob[] {
  if (!start || !end || start > end) return []
  const rows: TailorSentJob[] = []
  for (const order of orders) {
    if (order.status === 'Cancelled' || order.appIntakeKind === 'quote' || !isTailoringOrder(order)) continue
    for (const job of order.garments ?? []) {
      const sends: { day: string; tailor: string }[] = []
      let receivedDate = ''
      for (const event of job.tailoringHistory ?? []) {
        const at = new Date(event.at || event.performedAt || '')
        if (!Number.isFinite(at.getTime())) continue
        const day = indiaDate(at)
        if (event.action === 'send' || event.stage === 'Sent to tailor') {
          sends.push({ day, tailor: event.tailorName || job.tailorName || 'Not assigned' })
        } else if (event.action === 'receive' || event.stage === 'Received from tailor') {
          if (day > receivedDate) receivedDate = day
        }
      }
      if (!sends.length && job.sentToTailor?.sentAt) {
        const at = new Date(job.sentToTailor.sentAt)
        if (Number.isFinite(at.getTime())) sends.push({ day: indiaDate(at), tailor: job.tailorName || 'Not assigned' })
      }
      const wanted = tailor === '__other' ? null : canonicalTailorName(tailor)
      const inRange = sends.filter(send => send.day >= start && send.day <= end && (!tailor || (wanted === null ? !TAILOR_MASTERS.includes(canonicalTailorName(send.tailor) as typeof TAILOR_MASTERS[number]) : canonicalTailorName(send.tailor) === wanted)))
      if (!inRange.length) continue
      const sentDates = Array.from(new Set(inRange.map(send => send.day))).sort()
      rows.push({
        orderId: order.id,
        orderNumber: order.orderNumber || '',
        customerName: order.customerName || '',
        jobId: job.id,
        garment: job.type || 'Garment',
        quantity: Math.max(1, Number(job.quantity) || 1),
        tailor: canonicalTailorName(inRange[inRange.length - 1].tailor) || inRange[inRange.length - 1].tailor,
        recordedNames: Array.from(new Set(inRange.map(send => send.tailor))),
        sentDates,
        trips: inRange.length,
        receivedDate,
        stage: tailoringStage(job, order),
        dueDate: job.dueDate || '',
      })
    }
  }
  return rows.sort((a, b) => a.sentDates[0].localeCompare(b.sentDates[0]) || a.orderNumber.localeCompare(b.orderNumber) || a.garment.localeCompare(b.garment))
}

export function customerPending(order: Pick<CustomerOrder, 'status' | 'totalBill' | 'totalAmount' | 'advancePaid' | 'paidAmount'>) {
  return order.status === 'Cancelled' ? 0 : Math.max(0, Math.round((Number(order.totalBill ?? order.totalAmount ?? 0) - Number(order.advancePaid ?? order.paidAmount ?? 0)) * 100) / 100)
}

export function orderMeasurementHistory(orders: readonly CustomerOrder[]): MeasurementRecord[] {
  return orders.flatMap(order => {
    const jobs = order.garments?.length ? order.garments : [{
      id: '', type: order.garmentType || 'General', measurements: order.measurements || {},
      measurementPhotos: order.measurementPhotos || [], measurementUnit: order.measurementUnit || 'in',
      measurementsConfirmed: false,
    }]
    return jobs.filter(job => Object.values(job.measurements || {}).some(value => String(value).trim()) || job.measurementPhotos?.length)
      .map(job => ({
        id: `${order.id}:${job.id}`, orderId: order.id, orderNumber: order.orderNumber, jobId: job.id,
        garmentType: job.type, measurements: job.measurements || {}, measurementUnit: job.measurementUnit || 'in',
        measurementPhotos: job.measurementPhotos || [], measurementsConfirmed: job.measurementsConfirmed,
        takenAt: order.orderDate || order.createdAt,
      }))
  })
}

export function linkedCustomerOrders(orders: readonly CustomerOrder[], customerId: string) {
  return orders.filter(order => order.customerId === customerId)
}

export function groupBillsByCustomer<T extends { id: string; customerId?: string | null }>(orders: readonly T[]) {
  const groups: { key: string; orders: T[] }[] = []
  const byCustomer = new Map<string, { key: string; orders: T[] }>()
  for (const order of orders) {
    const customerId = typeof order.customerId === 'string' && order.customerId.trim() ? order.customerId : ''
    let group = customerId ? byCustomer.get(customerId) : undefined
    if (!group) {
      group = { key: customerId ? `customer:${customerId}` : `order:${order.id}`, orders: [] }
      groups.push(group)
      if (customerId) byCustomer.set(customerId, group)
    }
    group.orders.push(order)
  }
  return groups
}

export function billRevenueByKind(orders: readonly Pick<CustomerOrder, 'billKind' | 'status' | 'totalBill' | 'totalAmount'>[]) {
  return orders.reduce((totals, order) => {
    if (order.status !== 'Cancelled') totals[order.billKind || 'historical'] += Number(order.totalBill ?? order.totalAmount ?? 0)
    return totals
  }, { product: 0, tailoring: 0, historical: 0 })
}
