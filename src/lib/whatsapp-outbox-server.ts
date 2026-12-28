import type { SupabaseClient } from '@supabase/supabase-js'
import { bitespeedConfig, sendBitespeedTemplate, whatsAppNumber, whatsAppTemplateParams, type WhatsAppKind } from './bitespeed'

const STALE_MS = 48 * 3600_000
const MAX_ATTEMPTS = 3

interface OutboxRow { id: number; order_id: string; kind: WhatsAppKind; status: string; attempts: number; created_at: string; updated_at: string }

export interface DrainResult { configured: boolean; sent: number; failed: number; skipped: number }

async function finish(db: SupabaseClient, row: OutboxRow, status: 'sent' | 'failed' | 'skipped', detail: string | null) {
  await db.from('whatsapp_outbox').update({
    status, detail, attempts: row.attempts + 1, updated_at: new Date().toISOString(), ...(status === 'sent' ? { sent_at: new Date().toISOString() } : {}),
  }).eq('id', row.id)
}

/** Sends queued order updates. Rows older than 48 hours are skipped so switching Bitespeed on never sends stale updates. */
export async function drainWhatsAppOutbox(db: SupabaseClient, env: Record<string, string | undefined> = process.env, fetcher: typeof fetch = fetch, now = Date.now()): Promise<DrainResult> {
  const config = bitespeedConfig(env)
  const result: DrainResult = { configured: Boolean(config), sent: 0, failed: 0, skipped: 0 }
  if (!config) return result

  // A row stuck in "sending" for 10 minutes was interrupted mid-send; retry it.
  const stuckBefore = new Date(now - 10 * 60_000).toISOString()
  const { data, error } = await db.from('whatsapp_outbox').select('id,order_id,kind,status,attempts,created_at,updated_at')
    .or(`status.eq.pending,and(status.eq.failed,attempts.lt.${MAX_ATTEMPTS}),and(status.eq.sending,updated_at.lt."${stuckBefore}")`)
    .order('id').limit(50)
  if (error) throw new Error('Could not load the WhatsApp queue')

  for (const row of (data || []) as OutboxRow[]) {
    const { data: claimed } = await db.from('whatsapp_outbox').update({ status: 'sending', updated_at: new Date(now).toISOString() })
      .eq('id', row.id).eq('status', row.status).select('id')
    if (!claimed?.length) continue

    if (now - new Date(row.created_at).getTime() > STALE_MS) { await finish(db, row, 'skipped', 'Too old to send'); result.skipped++; continue }
    const template = config.templates[row.kind]
    if (!template) { await finish(db, row, 'skipped', 'No Bitespeed template set for this message'); result.skipped++; continue }

    const { data: order } = await db.from('offline_orders').select('data').eq('id', row.order_id).maybeSingle()
    const bill = (order?.data || null) as Record<string, unknown> | null
    const phone = whatsAppNumber(bill?.phone)
    if (!bill || bill.status === 'Cancelled' || !phone) { await finish(db, row, 'skipped', !bill ? 'Order not found' : !phone ? 'No valid phone number' : 'Order cancelled'); result.skipped++; continue }

    const { data: optedOut } = await db.from('marketing_contacts').select('id').eq('phone', `+${phone}`).not('opted_out_at', 'is', null).limit(1)
    if (optedOut?.length) { await finish(db, row, 'skipped', 'Customer opted out of messages'); result.skipped++; continue }

    try {
      await sendBitespeedTemplate(config, template, phone, whatsAppTemplateParams(row.kind, bill), fetcher)
      await finish(db, row, 'sent', null); result.sent++
    } catch (failure) {
      await finish(db, row, 'failed', failure instanceof Error ? failure.message.slice(0, 300) : 'Send failed'); result.failed++
    }
  }
  return result
}
