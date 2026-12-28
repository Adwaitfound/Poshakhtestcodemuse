import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, logTeamActivity } from '@/lib/team-auth'
import { bitespeedConfig, WHATSAPP_KINDS } from '@/lib/bitespeed'
import { drainWhatsAppOutbox } from '@/lib/whatsapp-outbox-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const noStore = { 'Cache-Control': 'private, no-store' }

function isCron(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim()
  const provided = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
  return Boolean(secret && provided === secret)
}

async function authorize(request: NextRequest) {
  const raw = getSessionUser(request)
  if (!raw) return { response: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) }
  if (!['owner', 'admin'].includes(raw.role.toLowerCase())) return { response: NextResponse.json({ error: 'Owner or admin access required' }, { status: 403 }) }
  if (!admin) return { response: NextResponse.json({ error: 'WhatsApp service unavailable' }, { status: 503 }) }
  const live = await activeTeamSession(admin, raw)
  if (!live.session) return { response: NextResponse.json({ error: live.error || 'Authentication required' }, { status: 401 }) }
  return { session: live.session }
}

async function drain() {
  try {
    return { ok: true as const, ...await drainWhatsAppOutbox(admin!) }
  } catch (error) {
    console.error('WhatsApp outbox failed', { message: error instanceof Error ? error.message : 'Unknown' })
    return null
  }
}

// Cron/database kick (Bearer CRON_SECRET) sends queued messages; an owner session gets the dashboard status instead.
export async function GET(request: NextRequest) {
  if (isCron(request)) {
    if (!admin) return NextResponse.json({ ok: false, error: 'Database unavailable' }, { status: 503 })
    const result = await drain()
    return result ? NextResponse.json(result, { headers: noStore }) : NextResponse.json({ ok: false, error: 'Could not send WhatsApp updates' }, { status: 500, headers: noStore })
  }
  const access = await authorize(request)
  if (access.response) return access.response
  const config = bitespeedConfig(process.env)
  const { data, error } = await admin!.from('whatsapp_outbox').select('id,order_id,kind,status,detail,created_at,sent_at').order('id', { ascending: false }).limit(30)
  if (error) return NextResponse.json({ error: 'WhatsApp queue not installed yet' }, { status: 503, headers: noStore })
  const orderIds = Array.from(new Set((data || []).map(row => String(row.order_id))))
  const { data: orders } = orderIds.length
    ? await admin!.from('offline_orders').select('id,order_number:list_data->>orderNumber,customer_name:list_data->>customerName').in('id', orderIds)
    : { data: [] }
  const byId = new Map((orders || []).map(order => [String(order.id), order as { order_number?: string | null; customer_name?: string | null }]))
  return NextResponse.json({
    configured: Boolean(config),
    templates: Object.fromEntries(WHATSAPP_KINDS.map(kind => [kind, Boolean(config?.templates[kind])])),
    webhookReady: Boolean(process.env.BITESPEED_WEBHOOK_TOKEN?.trim()),
    recent: (data || []).map(row => ({ ...row, orderNumber: byId.get(row.order_id)?.order_number || null, customerName: byId.get(row.order_id)?.customer_name || null })),
  }, { headers: noStore })
}

export async function POST(request: NextRequest) {
  const access = await authorize(request)
  if (access.response) return access.response
  const result = await drain()
  if (!result) return NextResponse.json({ error: 'Could not send WhatsApp updates' }, { status: 500, headers: noStore })
  await logTeamActivity(admin!, access.session!, 'whatsapp_outbox_sent', { sent: result.sent, failed: result.failed, skipped: result.skipped })
  return NextResponse.json(result, { headers: noStore })
}
