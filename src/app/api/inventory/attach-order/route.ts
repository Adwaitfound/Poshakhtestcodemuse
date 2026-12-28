import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null

const clean = (value: unknown) => {
  const result = String(value ?? '').trim()
  return result || null
}

export async function POST(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!admin) return NextResponse.json({ error: 'Inventory service is not configured' }, { status: 503 })

  let body: Record<string, unknown>
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const barcode = clean(body.barcode)
  const orderNumber = clean(body.orderNumber)?.replace(/^#/, '')
  const platform = clean(body.platform) || 'Other'
  if (!barcode || !orderNumber) return NextResponse.json({ error: 'barcode and orderNumber are required' }, { status: 400 })

  const { data: orders, error: orderError } = await admin
    .from('production_orders')
    .select('id, orderNumber, platform, status, customerName')
    .ilike('orderNumber', orderNumber)
    .limit(1)
  if (orderError) return NextResponse.json({ error: orderError.message }, { status: 500 })
  const order = orders?.[0]
  if (!order) return NextResponse.json({ error: `Order ${orderNumber} was not found` }, { status: 404 })

  const { data: unit, error: eventError } = await admin.rpc('record_inventory_event', {
    p_barcode: barcode,
    p_event_type: 'reserve',
    p_reference_type: 'platform_order',
    p_reference_id: order.id,
    p_performed_by: session.name,
    p_reason: `Attached to ${platform} order ${order.orderNumber}`,
    p_metadata: { platform, orderNumber: order.orderNumber, customerName: order.customerName || null },
  })
  if (eventError) return NextResponse.json({ error: eventError.message }, { status: 409 })

  return NextResponse.json({ order, unit })
}
