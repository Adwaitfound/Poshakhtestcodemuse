import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { teamStockStores } from '@/lib/team-access'
import { labelInventoryTypeMatches, labelPrice } from '@/lib/label-pricing'
import { branchCatalogueAtUnit, loadBranchCatalogue } from '@/lib/branch-catalogue'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

export async function POST(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin','owner','staff','fc'].includes(session.role)) return NextResponse.json({ error: 'Inventory access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Label price service unavailable' }, { status: 503 })
  const body = await request.json().catch(() => null)
  if (!Array.isArray(body?.barcodes) || !body.barcodes.length || body.barcodes.length > 200
    || body.barcodes.some((barcode: unknown) => typeof barcode !== 'string' || !barcode.trim() || barcode.length > 2048)) {
    return NextResponse.json({ error: 'Select 1 to 200 registered barcodes' }, { status: 400 })
  }
  try {
    const barcodes: string[] = Array.from(new Set<string>(body.barcodes.map((barcode: string) => barcode.trim())))
    const { data: units, error } = await admin.from('inventory_units').select('barcode,product_id,unit_type,location_type,location_id,current_quantity,metadata').in('barcode', barcodes)
    if (error) throw error
    const visible = (units || []).filter(unit => ['admin','owner'].includes(session.role)
      || teamStockStores(session)?.includes(unit.location_type)
      || session.role === 'fc' && !session.teamRole && ['fc','br'].includes(unit.location_type)
      || session.role === 'staff' && unit.location_type === 'online')
    const productIds = Array.from(new Set<string>(visible.map(unit => String(unit.product_id || '')).filter(Boolean)))
    const prices = new Map<string, unknown>()
    const itemTypes = new Map<string, string>()
    if (productIds.length) {
      const { data: products, error: productError } = await admin.from('fabrics').select('id,type,sellingPrice').in('id', productIds)
      if (productError) throw productError
      for (const product of products || []) { prices.set(product.id, product.sellingPrice); itemTypes.set(product.id, String(product.type || '')) }
    }
    const branches = await loadBranchCatalogue(admin, visible.filter(unit => !prices.has(unit.product_id) || ['fc','br'].includes(unit.location_type)))
    return NextResponse.json({ prices: visible.map(unit => {
      const { local, source, error } = branchCatalogueAtUnit(unit, branches)
      if (error) return { barcode: unit.barcode, category: '', price: null, error }
      const category = local ? String(local.itemType || '') : itemTypes.get(unit.product_id) ?? String(source?.itemType || '')
      const sellingPrice = local ? local.sellingPrice : prices.has(unit.product_id) ? prices.get(unit.product_id) : source?.sellingPrice
      const compatible = labelInventoryTypeMatches(category, unit.unit_type)
      if (!compatible) return { barcode: unit.barcode, category, price: null, error: 'Barcode type does not match the item category. Reconcile this stock before printing a price label.' }
      try {
        return { barcode: unit.barcode, category, price: labelPrice(sellingPrice, unit.unit_type, unit.location_type, unit) }
      } catch (failure) {
        return { barcode: unit.barcode, category, price: null, error: failure instanceof Error ? failure.message : 'Review this fabric label before printing.' }
      }
    }) }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({ error: 'Could not load saved selling prices. Try again.' }, { status: 503 })
  }
}