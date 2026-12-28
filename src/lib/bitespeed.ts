// Customer WhatsApp through Bitespeed (our WhatsApp provider). Off until the Bitespeed API settings are added in Vercel.
// Bitespeed shares its send-API details privately, so the request shape lives only in bitespeedRequest().
import { normalizeMarketingPhone } from './marketing-consent'
import { WHATSAPP_KINDS, type WhatsAppKind } from './whatsapp-kinds'

export { WHATSAPP_KINDS, type WhatsAppKind }
const templateEnv: Record<WhatsAppKind, string> = {
  bill_receipt: 'BITESPEED_TEMPLATE_BILL_RECEIPT',
  trial: 'BITESPEED_TEMPLATE_TRIAL',
  ready: 'BITESPEED_TEMPLATE_READY',
  delivered: 'BITESPEED_TEMPLATE_DELIVERED',
}

export interface BitespeedConfig {
  apiUrl: string
  apiKey: string
  channelId: string
  templates: Partial<Record<WhatsAppKind, string>>
}

export function bitespeedConfig(env: Record<string, string | undefined>): BitespeedConfig | null {
  const apiUrl = env.BITESPEED_API_URL?.trim() ?? ''
  const apiKey = env.BITESPEED_API_KEY?.trim() ?? ''
  const channelId = env.BITESPEED_CHANNEL_ID?.trim() ?? ''
  if (!/^https:\/\/[^\s]+$/.test(apiUrl) || !apiKey || !channelId) return null
  const templates: Partial<Record<WhatsAppKind, string>> = {}
  for (const kind of WHATSAPP_KINDS) {
    const name = env[templateEnv[kind]]?.trim()
    if (name) templates[kind] = name
  }
  return { apiUrl, apiKey, channelId, templates }
}

const STORE_NAMES: Record<string, string> = { fc: 'Poshakh FC Road', br: 'Poshakh Baner' }

type Order = Record<string, unknown>

const text = (value: unknown, max = 60) => (typeof value === 'string' ? value.trim() : typeof value === 'number' ? String(value) : '').slice(0, max)

function firstName(order: Order) {
  return text(order.customerName).split(/\s+/)[0] || 'there'
}

function readableDate(value: unknown) {
  const raw = text(value, 30)
  const date = /^\d{4}-\d{2}-\d{2}/.test(raw) ? new Date(`${raw.slice(0, 10)}T12:00:00+05:30`) : null
  return date && !Number.isNaN(date.getTime())
    ? date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', timeZone: 'Asia/Kolkata' })
    : 'soon'
}

/** Named template variables. Template bodies in Bitespeed must use these exact names. */
export function whatsAppTemplateParams(kind: WhatsAppKind, order: Order): Record<string, string> {
  const base = {
    customer_name: firstName(order),
    order_number: text(order.orderNumber) || 'your order',
    store_name: STORE_NAMES[text(order.storeId)] || 'Poshakh',
  }
  if (kind === 'bill_receipt') {
    const amount = Number(order.totalBill ?? order.totalAmount) || 0
    return { ...base, amount: `₹${Math.round(amount).toLocaleString('en-IN')}` }
  }
  if (kind === 'trial') return { ...base, trial_date: readableDate(order.trialDate) }
  return base
}

/** Bitespeed wants the number with country code and no "+". */
export function whatsAppNumber(phone: unknown): string | null {
  return normalizeMarketingPhone(typeof phone === 'string' ? phone : '')?.slice(1) ?? null
}

export function bitespeedRequest(config: BitespeedConfig, template: string, phone: string, params: Record<string, string>) {
  return {
    url: config.apiUrl,
    init: {
      method: 'POST',
      headers: { Authorization: `Bearer ${config.apiKey}`, 'x-api-key': config.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        channelId: config.channelId,
        phoneNumber: phone,
        templateId: template,
        templateParams: Object.entries(params).map(([name, value]) => ({ name, value })),
      }),
    } satisfies RequestInit,
  }
}

export async function sendBitespeedTemplate(config: BitespeedConfig, template: string, phone: string, params: Record<string, string>, fetcher: typeof fetch = fetch) {
  const { url, init } = bitespeedRequest(config, template, phone, params)
  const response = await fetcher(url, { ...init, cache: 'no-store', signal: AbortSignal.timeout(10_000) })
  if (!response.ok) {
    const detail = await response.text().catch(() => '')
    throw new Error(`Bitespeed rejected the message (HTTP ${response.status})${detail ? `: ${detail.slice(0, 160)}` : ''}`)
  }
}

export interface StoreSpend { stores: Set<string>; total: number; lastDate: string }

/** Per-customer store history (phone → stores visited, lifetime spend, last bill date) from offline bills. */
export function storeSpendByPhone(bills: { phone?: string | null; store?: string | null; total?: string | number | null; date?: string | null; status?: string | null }[]) {
  const byPhone = new Map<string, StoreSpend>()
  for (const bill of bills) {
    const phone = normalizeMarketingPhone(bill.phone ?? '')
    if (!phone || bill.status === 'Cancelled') continue
    const entry = byPhone.get(phone) || { stores: new Set<string>(), total: 0, lastDate: '' }
    if (bill.store) entry.stores.add(bill.store)
    entry.total += Math.max(0, Number(bill.total) || 0)
    const date = String(bill.date || '').slice(0, 10)
    if (date > entry.lastDate) entry.lastDate = date
    byPhone.set(phone, entry)
  }
  return byPhone
}

/** Tags for Bitespeed broadcast segments, e.g. "store-fc-road;spend-10k-plus;last-visit-2026-12". */
export function broadcastTags(sources: string[], history: StoreSpend | undefined) {
  const tags = new Set<string>()
  if (history?.stores.has('fc')) tags.add('store-fc-road')
  if (history?.stores.has('br')) tags.add('store-baner')
  if (sources.some(source => ['shopify', 'website'].includes(source))) tags.add('online-buyer')
  if (history) {
    tags.add(history.total >= 25000 ? 'spend-25k-plus' : history.total >= 10000 ? 'spend-10k-plus' : history.total >= 3000 ? 'spend-3k-plus' : 'spend-under-3k')
    if (history.lastDate) tags.add(`last-visit-${history.lastDate.slice(0, 7)}`)
  }
  return Array.from(tags)
}

const STOP_WORDS = new Set(['stop', 'stop all', 'unsubscribe', 'opt out', 'optout', 'cancel', 'no more messages', 'stop messages', 'band karo', 'bandh karo'])

export function isStopReply(message: string) {
  return STOP_WORDS.has(message.trim().toLowerCase().replace(/[^a-z ]/g, '').replace(/\s+/g, ' ').trim())
}

/** Pulls the customer's number and text out of an incoming-message webhook. Ignores our own outgoing messages. */
export function incomingWhatsAppReply(payload: unknown): { phone: string; message: string } | null {
  if (!payload || typeof payload !== 'object') return null
  // Webhook shapes vary by provider, so read optional fields loosely.
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  const body = payload as Record<string, any>
  const outgoing = body.message_type === 'outgoing' || body.message_type === 1 || body.direction === 'outbound' || body.private === true
  if (outgoing) return null
  const message = [body.content, body.message?.content, body.message?.text, body.text, body.body].find(value => typeof value === 'string')
  const phone = [
    body.sender?.phone_number, body.contact?.phone_number, body.conversation?.meta?.sender?.phone_number,
    body.customer?.phone, body.phone, body.from, body.phoneNumber,
  ].map(value => typeof value === 'string' || typeof value === 'number' ? normalizeMarketingPhone(String(value).startsWith('+') || String(value).length <= 10 ? String(value) : `+${value}`) : null)
    .find(Boolean)
  return typeof message === 'string' && phone ? { phone, message } : null
}
