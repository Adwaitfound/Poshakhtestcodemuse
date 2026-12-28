import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { createHash, timingSafeEqual } from 'crypto'
import { trackingUpdate, retryCourierEvent } from '@/lib/courier-stock'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: Request) {
  const secret = process.env.SHIPROCKET_WEBHOOK_TOKEN?.trim()
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!secret || !url || !key) return NextResponse.json({ error: 'Tracking receiver is not configured' }, { status: 503 })
  const supplied = request.headers.get('x-api-key') || ''
  if (!supplied || !timingSafeEqual(createHash('sha256').update(supplied).digest(), createHash('sha256').update(secret).digest())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 })
  }
  const raw = await request.text()
  if (Buffer.byteLength(raw, 'utf8') > 65536) return NextResponse.json({ error: 'Tracking payload too large' }, { status: 413 })
  let payload: ReturnType<typeof trackingUpdate>
  try {
    payload = trackingUpdate(JSON.parse(raw))
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid tracking payload' }, { status: 400 })
  }
  const admin = createClient(url, key, { auth: { persistSession: false } })
  try {
    // Store only the fields needed for stock, not customer addresses or courier credentials.
    const eventKey = createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    const { error: insertError } = await admin.from('courier_tracking_events')
      .upsert({ event_key: eventKey, payload }, { onConflict: 'event_key', ignoreDuplicates: true })
    if (insertError) throw new Error(`Tracking inbox write failed: ${insertError.message}`)
    const { data: event, error: readError } = await admin.from('courier_tracking_events').select('id').eq('event_key', eventKey).single()
    if (readError || !event) throw new Error('Stored tracking event could not be read')
    const result = await retryCourierEvent(admin, event.id)
    // Acknowledge only after durable storage; processing failures remain visible and retryable.
    return NextResponse.json({ accepted: true, ...result })
  } catch (error) {
    console.error('Courier tracking receiver failed:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Could not safely persist tracking update; retry required' }, { status: 503 })
  }
}
