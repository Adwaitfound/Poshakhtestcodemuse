import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canUseTeamStore } from '@/lib/team-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

// Labelled units that can be sent from a store right now, for the selected products.
export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'fc'].includes(session.role)) return NextResponse.json({ error: 'Store access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const store = request.nextUrl.searchParams.get('store')
  if (store !== 'fc' && store !== 'br') return NextResponse.json({ error: 'Choose Poshakh FC or Poshakh BR' }, { status: 400 })
  if (!canUseTeamStore(session, store)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  const products = (request.nextUrl.searchParams.get('products') || '').split(',').map(id => id.trim()).filter(Boolean)
  if (!products.length || products.length > 400) return NextResponse.json({ error: 'Select 1 to 200 items' }, { status: 400 })
  const units: any[] = []
  for (let index = 0; index < products.length; index += 100) {
    const { data, error } = await admin.from('inventory_units')
      .select('barcode,product_id,size,unit_type,current_quantity,status')
      .eq('location_type', store).in('status', ['available', 'back_room', 'on_rack']).gt('current_quantity', 0)
      .in('product_id', products.slice(index, index + 100)).order('created_at').limit(5000)
    if (error) return NextResponse.json({ error: error.message }, { status: 503 })
    units.push(...(data || []))
  }
  return NextResponse.json({ units: units.map(unit => ({ ...unit, current_quantity: Number(unit.current_quantity) })) }, { headers: { 'Cache-Control': 'private, no-store' } })
}
