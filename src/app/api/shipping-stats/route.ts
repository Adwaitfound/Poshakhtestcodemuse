import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canManageOperations } from '@/lib/team-access'
import { activeTeamSession } from '@/lib/team-auth'
import { buildShippingStats, type ShippingOrder, type ShippingEvent } from '@/lib/shipping-stats'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user || !canManageOperations(user)) return NextResponse.json({ error: 'Manager access required' }, { status: user ? 403 : 401 })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(), key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return NextResponse.json({ error: 'Shipping stats service is not configured' }, { status: 503 })
  const admin = createClient(url, key, { auth: { persistSession: false } })
  const live = await activeTeamSession(admin, user)
  if (!live.session) return NextResponse.json({ error: live.error }, { status: 401 })
  try {
    const [orders, events] = await Promise.all([
      (async () => {
        const rows: ShippingOrder[] = []
        for (let offset = 0; ; offset += 500) {
          const { data, error } = await admin.from('production_orders')
            .select('id,orderNumber,customerName,outfitName,platform,status,fulfillmentStatus,awbNumber,courierName,createdAt,orderDate,stockDeductedAt')
            .order('id').range(offset, offset + 499)
          if (error) throw new Error(`Could not load shipping orders: ${error.message}`)
          rows.push(...(data || []))
          if (!data || data.length < 500) return rows
        }
      })(),
      (async () => {
        const rows: ShippingEvent[] = []
        for (let offset = 0; ; offset += 500) {
          const { data, error } = await admin.from('courier_tracking_events')
            .select('id,payload,state,error,received_at').order('received_at', { ascending: false }).order('id').range(offset, offset + 499)
          if (error) throw new Error(`Could not load courier tracking: ${error.message}`)
          rows.push(...(data || []))
          if (!data || data.length < 500) return rows
        }
      })(),
    ])
    const result = buildShippingStats(orders, events)
    return NextResponse.json({ ...result, refreshedAt: new Date().toISOString() }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Shipping stats failed:', error)
    return NextResponse.json({ error: 'Shipping stats could not be loaded. Retry refresh; no order or stock was changed.' }, { status: 503 })
  }
}
