import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession } from '@/lib/team-auth'
import { canUseTeamStore } from '@/lib/team-access'

export const dynamic = 'force-dynamic'
const admin = createClient((process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim(), (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(), { auth: { persistSession: false } })

interface SareeProduct { id: string; name: string; price: number; imageUrl: string }
const isSaree = (category: string) => ['saree', 'sarees', 'sari', 'saris'].includes(category.trim().toLowerCase())

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Sign in to continue' }, { status: 401 })
  if (!['admin', 'owner', 'fc'].includes(session.role.toLowerCase())) return NextResponse.json({ error: 'Offline sale access required' }, { status: 403 })
  const store = request.nextUrl.searchParams.get('storeId')
  if (store !== 'fc' && store !== 'br') return NextResponse.json({ error: 'Select FC or BR' }, { status: 400 })
  const live = await activeTeamSession(admin, session)
  if (!live.session) return NextResponse.json({ error: live.error || 'Sign in again' }, { status: 401 })
  if (!canUseTeamStore(live.session, store)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  const products = new Map<string, SareeProduct>()
  // Match catalogue categories, never the item name or client-provided eligibility.
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('fc_fabrics')
      .select('id,name:data->>name,itemType:data->>itemType,sellingPrice:data->>sellingPrice,sourceFabricId:data->>sourceFabricId')
      .eq('store_id', store).order('id').range(offset, offset + 499)
    if (error) return NextResponse.json({ error: error.message }, { status: 503 })
    for (const row of data || []) {
      if (!isSaree(row.itemType || '') || !(Number(row.sellingPrice) > 0)) continue
      const product = { id: row.id, name: row.name || 'Saree', price: Number(row.sellingPrice), imageUrl: `/api/fc/readymade?image=${encodeURIComponent(row.id)}&storeId=${store}` }
      products.set(row.id, product)
      if (row.sourceFabricId) products.set(row.sourceFabricId, product)
    }
    if (!data || data.length < 500) break
  }
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('fabrics').select('id,name,type,sellingPrice').order('id').range(offset, offset + 499)
    if (error) return NextResponse.json({ error: error.message }, { status: 503 })
    for (const row of data || []) {
      // A shared product's authoritative category overrides its branch alias.
      products.delete(row.id)
      if (isSaree(row.type || '') && Number(row.sellingPrice) > 0) {
        products.set(row.id, { id: row.id, name: row.name, price: Number(row.sellingPrice), imageUrl: `/api/fc/readymade?image=${encodeURIComponent(row.id)}` })
      }
    }
    if (!data || data.length < 500) break
  }
  const sarees = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('inventory_units')
      .select('barcode,product_id,size').eq('location_type', store)
      .in('status', ['available', 'back_room', 'on_rack']).in('unit_type', ['outfit', 'accessory', 'other'])
      .gte('current_quantity', 1).order('id').range(offset, offset + 499)
    if (error) return NextResponse.json({ error: error.message }, { status: 503 })
    for (const unit of data || []) {
      const product = products.get(unit.product_id)
      if (product) sarees.push({ ...product, barcode: unit.barcode, size: unit.size })
    }
    if (!data || data.length < 500) break
  }
  sarees.sort((a, b) => a.price - b.price || a.barcode.localeCompare(b.barcode))
  return NextResponse.json({ sarees }, { headers: { 'Cache-Control': 'private, no-store' } })
}
