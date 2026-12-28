import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

export async function POST(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin','owner'].includes(session.role)) return NextResponse.json({ error: 'Administrator access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  let body
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const dryRun = body.apply !== true
  if (!dryRun && (!/^[a-f0-9]{32}$/.test(body.fingerprint || '') || body.confirm !== 'REPLACE_OLD_BARCODES')) return NextResponse.json({ error: 'Preview first, then confirm the barcode replacement with its fingerprint' }, { status: 400 })
  const { data, error } = await admin.rpc('standardize_inventory_barcodes', { p_actor: session.name, p_dry_run: dryRun, p_expected_fingerprint: dryRun ? null : body.fingerprint })
  if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Barcode standardization migration is not installed. No barcodes changed.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin','owner'].includes(session.role)) return NextResponse.json({ error: 'Administrator access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const mappings: any[] = []
  for (let offset=0; ; offset+=500) {
    const { data, error } = await admin.from('inventory_barcode_replacements').select('old_barcode,new_barcode,inventory_unit_id,inventory_units(id,barcode,item_name,size,sku,status,current_quantity,location_type,location_id,location_name)').order('inventory_unit_id').range(offset,offset+499)
    if (error) return NextResponse.json({ error: error.message }, { status: 503 })
    mappings.push(...(data || []))
    if (!data || data.length<500) break
  }
  const labels = mappings.flatMap(mapping => {
    const unit = Array.isArray(mapping.inventory_units) ? mapping.inventory_units[0] : mapping.inventory_units
    return unit && Number(unit.current_quantity)>0 && !['sold','lost','finished'].includes(unit.status)
      ? [{ barcode: unit.barcode, itemName: unit.item_name, size: unit.size, sku: unit.sku, locationType: unit.location_type, locationId: unit.location_id, locationName: unit.location_name }]
      : []
  })
  return NextResponse.json({ count: mappings.length, mappings, labels }, { headers: { 'Cache-Control': 'private, no-store' } })
}