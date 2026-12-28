import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { locationName } from '@/lib/inventory-location'
import { canUseTeamStore } from '@/lib/team-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, {
  auth: { persistSession: false },
  global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
}) : null

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'fc', 'staff'].includes(session.role)) return NextResponse.json({ error: 'Store access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const store = request.nextUrl.searchParams.get('store')
  if (store !== 'fc' && store !== 'br') return NextResponse.json({ error: 'Choose Poshakh FC or Poshakh BR' }, { status: 400 })
  if (!canUseTeamStore(session, store)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  if (request.nextUrl.searchParams.get('received') === '1') {
    const other = store === 'fc' ? 'br' : 'fc'
    const { data: sent, error: sentError } = await admin.from('inventory_events').select('inventory_unit_id')
      .eq('event_type', 'transfer_out').eq('from_location_type', other).eq('to_location_type', store).limit(5000)
    if (sentError) return NextResponse.json({ error: sentError.message }, { status: 503 })
    const sentIds = Array.from(new Set((sent || []).map(event => event.inventory_unit_id)))
    const productIds = new Set<string>()
    // Chunked so long ID lists stay within request URL limits.
    for (let index = 0; index < sentIds.length; index += 200) {
      const chunk = sentIds.slice(index, index + 200)
      const { data: received, error: receivedError } = await admin.from('inventory_events').select('inventory_unit_id').eq('event_type', 'transfer_in').eq('to_location_type', store).in('inventory_unit_id', chunk)
      if (receivedError) return NextResponse.json({ error: receivedError.message }, { status: 503 })
      const receivedIds = Array.from(new Set((received || []).map(event => event.inventory_unit_id)))
      if (!receivedIds.length) continue
      const { data: units, error: unitError } = await admin.from('inventory_units').select('product_id').in('id', receivedIds)
      if (unitError) return NextResponse.json({ error: unitError.message }, { status: 503 })
      for (const unit of units || []) if (unit.product_id) productIds.add(unit.product_id)
    }
    return NextResponse.json({ productIds: Array.from(productIds) }, { headers: { 'Cache-Control': 'private, no-store' } })
  }
  const { data: units, error } = await admin.from('inventory_units')
    .select('id,barcode,item_name,size,unit_type,unit_of_measure,current_quantity,product_id,updated_at')
    .eq('status', 'in_transit').eq('location_type', store).order('updated_at', { ascending: false }).limit(500)
  if (error) return NextResponse.json({ error: error.message }, { status: 503 })
  const ids = (units || []).map(unit => unit.id)
  const { data: events, error: eventError } = ids.length
    ? await admin.from('inventory_events').select('inventory_unit_id,from_location_type,from_location_id,from_location_name,performed_by,occurred_at')
      .eq('event_type', 'transfer_out').in('inventory_unit_id', ids).order('occurred_at', { ascending: false })
    : { data: [], error: null }
  if (eventError) return NextResponse.json({ error: eventError.message }, { status: 503 })
  const latest = new Map<string, any>()
  for (const event of events || []) if (!latest.has(event.inventory_unit_id)) latest.set(event.inventory_unit_id, event)
  const incoming = (units || []).map(unit => {
    const sent = latest.get(unit.id)
    return {
      barcode: unit.barcode, itemName: unit.item_name, size: unit.size, unitType: unit.unit_type,
      quantity: Number(unit.current_quantity), unit: unit.unit_of_measure, productId: unit.product_id,
      from: sent?.from_location_type ? locationName({ location_type: sent.from_location_type, location_id: sent.from_location_id, location_name: sent.from_location_name }) : null,
      sentBy: sent?.performed_by || null, sentAt: sent?.occurred_at || unit.updated_at,
    }
  })
  return NextResponse.json({ incoming }, { headers: { 'Cache-Control': 'private, no-store' } })
}
