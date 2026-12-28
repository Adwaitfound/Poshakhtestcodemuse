import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { retryCourierEvent } from '@/lib/courier-stock'

export const dynamic = 'force-dynamic'

function access(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user || !['admin', 'owner'].includes(user.role)) return { response: NextResponse.json({ error: 'Admin access required' }, { status: user ? 403 : 401 }) }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(), key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return { response: NextResponse.json({ error: 'Courier stock service is not configured' }, { status: 503 }) }
  return { user, admin: createClient(url, key, { auth: { persistSession: false } }) }
}

export async function GET(request: NextRequest) {
  const { admin, response } = access(request)
  if (response) return response
  if (!admin) return NextResponse.json({ error: 'Courier stock service unavailable' }, { status: 503 })
  try {
    const settings = await admin.from('courier_stock_settings').select('*').eq('id', true).single()
    const events = await admin.from('courier_tracking_events').select('id,payload,error,received_at')
      .eq('state', 'pending').order('received_at', { ascending: false }).limit(50)
    const latest = await admin.from('courier_tracking_events').select('payload,state,received_at')
      .order('received_at', { ascending: false }).limit(1)
    if (settings.error || events.error || latest.error) throw new Error(settings.error?.message || events.error?.message || latest.error?.message)
    return NextResponse.json({ settings: settings.data, events: events.data, latest: latest.data?.[0] || null, tokenConfigured: !!process.env.SHIPROCKET_WEBHOOK_TOKEN?.trim() }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Courier stock read failed:', error)
    return NextResponse.json({ error: 'Courier stock setup could not be loaded. Install the courier pickup migration and retry.' }, { status: 503 })
  }
}

export async function POST(request: NextRequest) {
  const { user, admin, response } = access(request)
  if (response) return response
  if (!admin || !user) return NextResponse.json({ error: 'Courier stock service unavailable' }, { status: 503 })
  if (request.headers.get('origin') && request.headers.get('origin') !== request.nextUrl.origin) return NextResponse.json({ error: 'Same-origin request required' }, { status: 403 })
  let body: { action?: string; enabled?: boolean; id?: string }
  try {
    body = await request.json()
    if (!body || (body.action !== 'configure' && body.action !== 'retry')
      || (body.action === 'configure' && typeof body.enabled !== 'boolean')
      || (body.action === 'retry' && !/^[a-f0-9-]{36}$/i.test(body.id || ''))) throw new Error('Invalid courier stock request')
  } catch {
    return NextResponse.json({ error: 'Invalid courier stock request' }, { status: 400 })
  }
  if (body.action === 'configure' && body.enabled && !process.env.SHIPROCKET_WEBHOOK_TOKEN?.trim()) return NextResponse.json({ error: 'Configure SHIPROCKET_WEBHOOK_TOKEN on the server before enabling' }, { status: 409 })
  try {
    if (body.action === 'retry') return NextResponse.json(await retryCourierEvent(admin, body.id!))
    const { data, error } = await admin.rpc('configure_courier_stock', { p_enabled: body.enabled, p_actor: user.name })
    if (error) throw new Error(error.message)
    return NextResponse.json(data)
  } catch (error) {
    console.error('Courier stock action failed:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Courier stock action failed' }, { status: 409 })
  }
}
