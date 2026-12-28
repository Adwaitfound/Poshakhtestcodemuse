import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { timingSafeEqual } from 'crypto'
import { incomingWhatsAppReply, isStopReply } from '@/lib/bitespeed'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

function tokenMatches(provided: string | null) {
  const expected = process.env.BITESPEED_WEBHOOK_TOKEN?.trim()
  if (!expected || !provided) return false
  const a = Buffer.from(provided)
  const b = Buffer.from(expected)
  return a.length === b.length && timingSafeEqual(a, b)
}

// Bitespeed → Integrations → Webhooks posts every message here. A customer replying STOP is taken off WhatsApp marketing.
export async function POST(request: NextRequest) {
  if (!tokenMatches(request.nextUrl.searchParams.get('token'))) return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  if (!admin) return NextResponse.json({ error: 'Database unavailable' }, { status: 503 })
  const payload = await request.json().catch(() => null)
  const reply = incomingWhatsAppReply(payload)
  if (!reply || !isStopReply(reply.message)) return NextResponse.json({ ok: true, action: 'ignored' })
  const { data, error } = await admin.rpc('record_whatsapp_stop', { p_phone: reply.phone, p_source: 'whatsapp_stop_reply' })
  if (error) {
    console.error('WhatsApp STOP not recorded', { message: error.message })
    return NextResponse.json({ error: 'Could not record opt-out' }, { status: 500 })
  }
  return NextResponse.json({ ok: true, action: data ? 'opted_out' : 'not_subscribed' })
}
