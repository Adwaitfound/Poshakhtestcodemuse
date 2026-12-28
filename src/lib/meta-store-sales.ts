import { indiaDate } from './offline-order-dates'
import { metaHash, normalizeMarketingPhone } from './marketing-consent'

export const STORE_SALES_ACTION = 'meta_store_sales_sent'
export const DEFAULT_STORE_SALES_PIXEL = '765083735570282'
// Meta rejects events older than 7 days for websites but allows 62 days for physical_store; keep a day of margin.
export const STORE_SALES_MAX_AGE_DAYS = 61
export const WALKIN_OFFER_CODE = 'STORE500'

export const STORE_SALES_STORES = {
  fc: { label: 'FC Road', zip: '411016' },
  br: { label: 'Baner', zip: '411045' },
} as const
export type StoreSalesStoreId = keyof typeof STORE_SALES_STORES

export interface StoreSaleBill {
  storeId?: string
  orderDate?: string
  createdAt?: string
  status?: string
  phone?: string
  customerPhone?: string
  customerName?: string
  customerId?: string
  orderNumber?: string
  totalBill?: number | string
  totalAmount?: number | string
  refundedAmount?: number | string
  source?: string
  appOrderRef?: string
  shopifyOrderId?: string
  discount?: { offer?: { code?: string } | null } | null
}

export interface StoreSaleOrder {
  id: string
  created_at?: string
  data: StoreSaleBill | null
}

export interface StoreSaleEvent {
  event_name: 'Purchase'
  event_time: number
  event_id: string
  action_source: 'physical_store'
  user_data: Record<string, string[]>
  custom_data: { currency: 'INR'; value: number; order_id: string; store: string; offer_code?: string }
}

export interface StoreSalesSummary {
  storeId: StoreSalesStoreId
  label: string
  bills: number
  ready: number
  readyValue: number
  walkinOffer: number
  alreadySent: number
  cancelled: number
  noPhone: number
  noConsent: number
}

export function storeSalesWindow(since: unknown, until: unknown, now = new Date()) {
  const date = (value: unknown, label: string) => {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) !== value) {
      throw new Error(`Choose a valid ${label} date.`)
    }
    return value
  }
  const start = date(since, 'start'), end = date(until, 'end')
  const today = indiaDate(now)
  const oldest = indiaDate(new Date(now.getTime() - STORE_SALES_MAX_AGE_DAYS * 86400000))
  if (start > end) throw new Error('The start date must be on or before the end date.')
  if (end > today) throw new Error('The end date cannot be in the future.')
  if (start < oldest) throw new Error(`Meta only accepts store sales from the last ${STORE_SALES_MAX_AGE_DAYS} days (from ${oldest}).`)
  return { since: start, until: end }
}

function splitName(value: unknown) {
  const parts = String(value || '').toLowerCase().replace(/[^a-z\s]/g, ' ').trim().split(/\s+/).filter(Boolean)
  return { first: parts[0] || '', last: parts.length > 1 ? parts[parts.length - 1] : '' }
}

function eventTime(order: StoreSaleBill, created: string | undefined, businessDate: string, now: Date) {
  const stamp = new Date(order.createdAt || created || '')
  // Prefer the real billing time; otherwise use midday IST on the recorded business date.
  const time = Number.isFinite(stamp.getTime()) && indiaDate(stamp) === businessDate ? stamp : new Date(`${businessDate}T12:00:00+05:30`)
  return Math.floor(Math.min(time.getTime(), now.getTime()) / 1000)
}

export function storeSaleValue(order: StoreSaleBill) {
  const total = Number(order.totalBill ?? order.totalAmount ?? 0)
  const refunded = Number(order.refundedAmount ?? 0)
  const value = (Number.isFinite(total) ? total : 0) - (Number.isFinite(refunded) ? refunded : 0)
  return Math.max(0, Math.round(value * 100) / 100)
}

export function buildStoreSaleEvents(rows: StoreSaleOrder[], options: {
  since: string
  until: string
  storeIds: StoreSalesStoreId[]
  consentedPhones: Set<string>
  sentOrderIds: Set<string>
  now?: Date
}) {
  const now = options.now || new Date()
  const summaries = new Map<StoreSalesStoreId, StoreSalesSummary>(options.storeIds.map(id => [id, {
    storeId: id, label: STORE_SALES_STORES[id].label, bills: 0, ready: 0, readyValue: 0, walkinOffer: 0, alreadySent: 0, cancelled: 0, noPhone: 0, noConsent: 0,
  }]))
  const events: StoreSaleEvent[] = []
  const orderIds: string[] = []
  for (const row of rows) {
    const order: StoreSaleBill = row.data || {}
    const storeId = (order.storeId || 'fc') as StoreSalesStoreId
    const summary = summaries.get(storeId)
    if (!summary) continue
    const created = new Date(order.createdAt || row.created_at || '')
    const businessDate = typeof order.orderDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(order.orderDate)
      ? order.orderDate : Number.isFinite(created.getTime()) ? indiaDate(created) : ''
    if (!businessDate || businessDate < options.since || businessDate > options.until) continue
    if (order.source === 'customer_app' || order.appOrderRef || order.shopifyOrderId) continue
    summary.bills++
    const offerCode = String(order.discount?.offer?.code || '').toUpperCase()
    if (offerCode === WALKIN_OFFER_CODE) summary.walkinOffer++
    if (order.status === 'Cancelled') { summary.cancelled++; continue }
    const phone = normalizeMarketingPhone(order.phone || order.customerPhone)
    if (!phone) { summary.noPhone++; continue }
    if (!options.consentedPhones.has(phone)) { summary.noConsent++; continue }
    if (options.sentOrderIds.has(row.id)) { summary.alreadySent++; continue }
    const value = storeSaleValue(order)
    if (!(value > 0)) { summary.cancelled++; continue }
    const name = splitName(order.customerName)
    const store = STORE_SALES_STORES[storeId]
    const userData: Record<string, string[]> = {
      ph: [metaHash(phone.replace(/^\+/, ''))],
      ct: [metaHash('pune')], st: [metaHash('mh')], zp: [metaHash(store.zip)], country: [metaHash('in')],
    }
    if (name.first) userData.fn = [metaHash(name.first)]
    if (name.last) userData.ln = [metaHash(name.last)]
    if (order.customerId) userData.external_id = [metaHash(String(order.customerId))]
    events.push({
      event_name: 'Purchase',
      event_time: eventTime(order, row.created_at, businessDate, now),
      event_id: `offline_order_${row.id}`,
      action_source: 'physical_store',
      user_data: userData,
      custom_data: { currency: 'INR', value, order_id: String(order.orderNumber || row.id), store: store.label, ...(offerCode ? { offer_code: offerCode } : {}) },
    })
    orderIds.push(row.id)
    summary.ready++
    summary.readyValue = Math.round((summary.readyValue + value) * 100) / 100
  }
  return { events, orderIds, summaries: Array.from(summaries.values()) }
}

export async function sendStoreSaleEvents(events: StoreSaleEvent[], config: {
  pixelId: string
  accessToken: string
  apiVersion: string
  testEventCode?: string
  fetcher?: typeof fetch
}) {
  const fetcher = config.fetcher || fetch
  let received = 0
  const messages: string[] = []
  for (let index = 0; index < events.length; index += 500) {
    const response = await fetcher(`https://graph.facebook.com/${config.apiVersion}/${config.pixelId}/events`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${config.accessToken}` },
      body: JSON.stringify({ data: events.slice(index, index + 500), ...(config.testEventCode ? { test_event_code: config.testEventCode } : {}) }),
      signal: AbortSignal.timeout(30000),
    })
    const result = await response.json().catch(() => null) as { events_received?: number; messages?: string[]; error?: { message?: string } } | null
    if (!response.ok || !result) throw new Error(`Meta rejected the upload: ${result?.error?.message || `HTTP ${response.status}`}`)
    received += Number(result.events_received || 0)
    if (Array.isArray(result.messages)) messages.push(...result.messages)
  }
  return { received, messages }
}
