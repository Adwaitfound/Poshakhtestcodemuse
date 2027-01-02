import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canManageOperations } from '@/lib/team-access'
import { activeTeamSession } from '@/lib/team-auth'
import { locationName } from '@/lib/inventory-location'
import { resolveEventReferences } from '@/lib/inventory-event-reference'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

const EVENT_TYPES = ['created', 'received', 'transfer_out', 'transfer_in', 'location_move', 'rack_in', 'rack_out', 'reserve', 'release', 'packed', 'dispatched', 'sold', 'return_received', 'inspection_passed', 'inspection_failed', 'quantity_adjustment', 'damaged', 'lost', 'found', 'finished', 'label_reprinted']
const LOCATIONS = ['online', 'fc', 'br', 'fba', 'franchise']
const UNIT_FIELDS = 'id,barcode,item_name,size,status,location_type,location_id,location_name,product_id'

function place(type?: string | null, id?: string | null, name?: string | null) {
  return type ? locationName({ location_type: type, location_id: id, location_name: name }) : null
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!canManageOperations(session)) return NextResponse.json({ error: 'Manager access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const live = await activeTeamSession(admin, session)
  if (!live.session) return NextResponse.json({ error: live.error }, { status: 401 })
  const params = request.nextUrl.searchParams
  const search = (params.get('q') || '').trim().slice(0, 80)
  const eventType = params.get('event') || ''
  const location = params.get('location') || ''
  const from = params.get('from') || ''
  const to = params.get('to') || ''
  const offset = Math.min(100000, Math.max(0, Math.floor(Number(params.get('offset')) || 0)))
  const limit = Math.min(200, Math.max(1, Number(params.get('limit')) || 100))
  if (eventType && !EVENT_TYPES.includes(eventType)) return NextResponse.json({ error: 'Unknown event type' }, { status: 400 })
  if (location && !LOCATIONS.includes(location)) return NextResponse.json({ error: 'Unknown location' }, { status: 400 })
  for (const value of [from, to]) if (value && Number.isNaN(Date.parse(value))) return NextResponse.json({ error: 'Invalid date' }, { status: 400 })

  try {
    let unitIds: string[] | null = null
    if (search) {
      const pattern = `%${search.replace(/[\\%_]/g, character => `\\${character}`)}%`
      const [byBarcode, byName] = await Promise.all([
        admin.from('inventory_units').select('id').ilike('barcode', pattern).limit(500),
        admin.from('inventory_units').select('id').ilike('item_name', pattern).limit(500),
      ])
      if (byBarcode.error || byName.error) throw byBarcode.error || byName.error
      unitIds = Array.from(new Set([...(byBarcode.data || []), ...(byName.data || [])].map(unit => unit.id)))
      if (!unitIds.length) return NextResponse.json({ events: [], inTransit: [], hasMore: false })
    }

    let query = admin.from('inventory_events')
      .select('id,inventory_unit_id,event_type,from_location_type,from_location_id,from_location_name,to_location_type,to_location_id,to_location_name,quantity_delta,reference_type,reference_id,performed_by,reason,occurred_at,metadata')
      .order('occurred_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + limit)
    if (unitIds) query = query.in('inventory_unit_id', unitIds)
    if (eventType) query = query.eq('event_type', eventType)
    if (location) query = query.or(`from_location_type.eq.${location},to_location_type.eq.${location}`)
    if (from) query = query.gte('occurred_at', new Date(from).toISOString())
    if (to) query = query.lte('occurred_at', new Date(to).toISOString())
    const [{ data: rows, error }, transit] = await Promise.all([
      query,
      admin.from('inventory_units').select(UNIT_FIELDS).eq('status', 'in_transit').order('updated_at', { ascending: false }).limit(200),
    ])
    if (error || transit.error) throw error || transit.error

    const hasMore = (rows || []).length > limit
    const page = (rows || []).slice(0, limit)
    const ids = Array.from(new Set(page.map(event => event.inventory_unit_id)))
    const { data: units, error: unitsError } = ids.length ? await admin.from('inventory_units').select(UNIT_FIELDS).in('id', ids) : { data: [], error: null }
    if (unitsError) throw unitsError
    const unitsById = new Map((units || []).map(unit => [unit.id, unit]))
    const resolvedPage = await resolveEventReferences(admin, page)
    const events = resolvedPage.map(event => {
      const unit = unitsById.get(event.inventory_unit_id)
      return {
        id: event.id, eventType: event.event_type, occurredAt: event.occurred_at,
        barcode: unit?.barcode || null, itemName: unit?.item_name || 'Unknown item', size: unit?.size || null,
        currentStatus: unit?.status || null, currentLocation: unit ? place(unit.location_type, unit.location_id, unit.location_name) : null,
        from: place(event.from_location_type, event.from_location_id, event.from_location_name),
        to: place(event.to_location_type, event.to_location_id, event.to_location_name),
        quantityDelta: event.quantity_delta, reference: event.reference_label,
        orderNumber: event.order_number, customerName: event.customer_name,
        performedBy: event.performed_by, reason: event.reason,
      }
    })
    const inTransit = (transit.data || []).map(unit => ({ barcode: unit.barcode, itemName: unit.item_name, size: unit.size, destination: place(unit.location_type, unit.location_id, unit.location_name) }))
    return NextResponse.json({ events, inTransit, hasMore }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (failure) {
    return NextResponse.json({ error: (failure as Error).message || 'History unavailable' }, { status: 503 })
  }
}
