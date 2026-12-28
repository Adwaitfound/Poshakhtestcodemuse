import type { SupabaseClient } from '@supabase/supabase-js'
import {
  buildStoreSaleEvents, DEFAULT_STORE_SALES_PIXEL, sendStoreSaleEvents, STORE_SALES_ACTION, STORE_SALES_MAX_AGE_DAYS,
  STORE_SALES_STORES, storeSalesWindow, type StoreSalesStoreId,
} from './meta-store-sales'
import { normalizeMarketingPhone } from './marketing-consent'

const clean = (value: string | undefined) => (value || '').replace(/\\n/g, '').replace(/^"|"$/g, '').trim()

export function metaSettings() {
  const accessToken = clean(process.env.POSHAKH_ADS_META_ACCESS_TOKEN) || clean(process.env.META_ACCESS_TOKEN)
  const version = clean(process.env.POSHAKH_ADS_META_API_VERSION) || clean(process.env.META_API_VERSION) || 'v21.0'
  const pixelId = clean(process.env.META_STORE_SALES_PIXEL_ID) || DEFAULT_STORE_SALES_PIXEL
  return { accessToken, pixelId, apiVersion: version.startsWith('v') ? version : `v${version}` }
}

function stores(value: unknown): StoreSalesStoreId[] {
  const list = Array.isArray(value) ? value : typeof value === 'string' && value ? value.split(',') : Object.keys(STORE_SALES_STORES)
  const picked = (Object.keys(STORE_SALES_STORES) as StoreSalesStoreId[]).filter(id => list.includes(id))
  if (!picked.length) throw new Error('Select at least one store.')
  return picked
}

export async function prepareStoreSales(admin: SupabaseClient, since: unknown, until: unknown, storeIds: unknown) {
  const window = storeSalesWindow(since, until)
  const picked = stores(storeIds)
  const consentedPhones = new Set<string>()
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await admin.from('marketing_contacts').select('phone')
      .eq('ads_opt_in', true).is('opted_out_at', null).not('phone', 'is', null).order('created_at').order('id').range(offset, offset + 999)
    if (error) throw new Error('Could not load ads consent.')
    for (const row of data || []) {
      const phone = normalizeMarketingPhone(row.phone)
      if (phone) consentedPhones.add(phone)
    }
    if (!data || data.length < 1000) break
  }
  const sentOrderIds = new Set<string>()
  const sentSince = new Date(Date.now() - (STORE_SALES_MAX_AGE_DAYS + 10) * 86400000).toISOString()
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await admin.from('offline_team_activity').select('details')
      .eq('action', STORE_SALES_ACTION).gte('created_at', sentSince).order('created_at').order('id').range(offset, offset + 999)
    if (error) throw new Error('Could not load upload history.')
    for (const row of data || []) {
      const ids = (row.details as { orderIds?: unknown } | null)?.orderIds
      if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') sentOrderIds.add(id)
    }
    if (!data || data.length < 1000) break
  }
  const rows = []
  // Bills can carry a back-dated business date, so read a little before the window and filter by orderDate.
  const createdSince = new Date(new Date(`${window.since}T00:00:00+05:30`).getTime() - 7 * 86400000).toISOString()
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await admin.from('offline_orders').select('id,list_data,created_at')
      .gte('created_at', createdSince).order('created_at').order('id').range(offset, offset + 999)
    if (error) throw new Error('Could not load store bills.')
    rows.push(...(data || []).map(row => ({ id: row.id as string, created_at: row.created_at as string, data: row.list_data })))
    if (!data || data.length < 1000) break
  }
  return { window, ...buildStoreSaleEvents(rows, { ...window, storeIds: picked, consentedPhones, sentOrderIds }) }
}

export async function lastStoreSalesUpload(admin: SupabaseClient) {
  const { data } = await admin.from('offline_team_activity').select('actor,created_at,details')
    .eq('action', STORE_SALES_ACTION).order('created_at', { ascending: false }).limit(1)
  const row = data?.[0]
  return row ? { at: row.created_at as string, by: row.actor as string, count: Number((row.details as { count?: number } | null)?.count || 0) } : null
}

export async function uploadStoreSales(admin: SupabaseClient, input: { since: unknown; until: unknown; stores?: unknown; testEventCode?: string; actor: { name: string; role: string; storeId?: string | null } }) {
  const settings = metaSettings()
  if (!settings.accessToken) throw new Error('Meta access token is not configured on the server.')
  const prepared = await prepareStoreSales(admin, input.since, input.until, input.stores)
  if (!prepared.events.length) return { sent: 0, received: 0, messages: [] as string[], summaries: prepared.summaries, test: Boolean(input.testEventCode) }
  const result = await sendStoreSaleEvents(prepared.events, { ...settings, testEventCode: input.testEventCode })
  // Test events are not recorded, so the same bills can still be sent for real afterwards.
  if (!input.testEventCode) {
    const { error } = await admin.from('offline_team_activity').insert({
      actor: input.actor.name, team_role: input.actor.role, store_id: input.actor.storeId || null, action: STORE_SALES_ACTION,
      details: {
        orderIds: prepared.orderIds, count: prepared.events.length, received: result.received, ...prepared.window,
        value: prepared.summaries.reduce((sum, item) => sum + item.readyValue, 0), pixelId: settings.pixelId,
      },
    })
    if (error) console.error('Store sales upload log failed:', error.message)
  }
  return { sent: prepared.events.length, received: result.received, messages: result.messages, summaries: prepared.summaries, test: Boolean(input.testEventCode) }
}
