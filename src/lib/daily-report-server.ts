import { createHmac, timingSafeEqual } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'
import { normalizeTailoringOrder } from '@/app/api/fc/_server/tailoring-order'
import { isReportKind, type ReportKind, type ReportOrder, type ReportSlot } from './daily-report'

export const REPORT_STORES = [{ id: 'fc', label: 'FC store' }, { id: 'br', label: 'BR store' }]
// Long enough to forward to the team and open the next day; short enough that old links stop exposing customer details.
const LINK_TTL_SECONDS = 3 * 24 * 60 * 60

type LinkPayload = { stores: string[]; slot: ReportSlot; kind: ReportKind; exp: number }

function secret() {
  const value = (process.env.POSHAKH_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\\n/g, '').trim()
  if (!value) throw new Error('Report links are not configured')
  return value
}

const sign = (payload: string) => createHmac('sha256', `daily-report:${secret()}`).update(payload).digest('base64url')

export function reportLinkToken(stores: string[], slot: ReportSlot, kind: ReportKind, now = Date.now()) {
  const payload = Buffer.from(JSON.stringify({ stores, slot, kind, exp: Math.floor(now / 1000) + LINK_TTL_SECONDS })).toString('base64url')
  return `${payload}.${sign(payload)}`
}

export function readReportLinkToken(token: string, now = Date.now()): LinkPayload | null {
  const [payload, signature] = String(token || '').split('.')
  if (!payload || !signature) return null
  const expected = Buffer.from(sign(payload))
  const given = Buffer.from(signature)
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return null
  try {
    const data = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Omit<LinkPayload, 'kind'> & { kind?: unknown }
    const kind = data.kind === undefined ? 'overview' : data.kind
    if (!Array.isArray(data.stores) || !data.stores.length || !['morning', 'evening'].includes(data.slot)) return null
    if (!isReportKind(kind) || !Number.isFinite(data.exp) || data.exp * 1000 < now) return null
    return { stores: data.stores.filter(id => REPORT_STORES.some(store => store.id === id)), slot: data.slot, kind, exp: data.exp }
  } catch { return null }
}

export async function loadReportStores(admin: SupabaseClient, storeIds: string[]) {
  const stores = REPORT_STORES.filter(store => storeIds.includes(store.id))
  const byStore = new Map<string, ReportOrder[]>(stores.map(store => [store.id, []]))
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await admin.from('offline_orders').select('id,list_data,created_at')
      .order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + 999)
    if (error) throw new Error('Could not load orders for the report')
    for (const row of data || []) {
      const order = normalizeTailoringOrder({ id: row.id, data: row.list_data, created_at: row.created_at })
      byStore.get(order.storeId)?.push(order)
    }
    if (!data || data.length < 1000) break
  }
  return stores.map(store => ({ ...store, orders: byStore.get(store.id) || [] }))
}
