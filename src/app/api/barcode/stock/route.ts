import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canManageOperations, isScopedStoreAccount, teamStockStores } from '@/lib/team-access'
import { operationsView } from '@/lib/operations-data'
import { locationName } from '@/lib/inventory-location'
import { labelInventoryTypeMatches } from '@/lib/label-pricing'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'staff', 'fc'].includes(session.role)) return NextResponse.json({ error: 'Inventory access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const productId = request.nextUrl.searchParams.get('productId')
  if (!productId) return NextResponse.json({ error: 'Product ID required' }, { status: 400 })
  try {
    const [{ data: product, error: productError }, { data: unitRows, error: unitError }, { data: commitments, error: commitmentError }] = await Promise.all([
      admin.from('fabrics').select('id,name,type,sku,stockBreakdown,currentLength,sellingPrice').eq('id', productId).maybeSingle(),
      admin.from('inventory_units').select(['admin', 'owner'].includes(session.role) ? 'id,barcode,product_id,item_name,size,unit_type,unit_of_measure,current_quantity,status,location_type,location_id,location_name,metadata,purchase_invoice_id,cost_status' : 'id,barcode,product_id,item_name,size,unit_type,unit_of_measure,current_quantity,status,location_type,location_id,location_name,metadata').eq('product_id', productId).order('created_at').limit(5000),
      admin.from('tailor_stock_commitments').select('size,quantity').eq('product_id', productId),
    ])
    if (productError || unitError || commitmentError) throw productError || unitError || commitmentError
    const units = (unitRows || []) as any[]
    let storeItem: any = null
    if (!product) {
      const { data, error } = await admin.from('fc_fabrics').select('id,name:data->>name,itemType:data->>itemType,sellingPrice:data->>sellingPrice').eq('id', productId).maybeSingle()
      if (error) throw error
      if (data) storeItem = { id: data.id, name: data.name, type: String(data.itemType).toLowerCase() === 'fabric' ? 'fabric' : 'store_item', itemType: data.itemType, sellingPrice: Number(data.sellingPrice) || null }
    }
    const productType = product ? product.type : storeItem?.itemType
    const activeUnits = units.filter(unit => Number(unit.current_quantity) > 0 && !['sold','lost','finished'].includes(unit.status))
    const mismatchedUnits = productType ? activeUnits.filter(unit => !labelInventoryTypeMatches(productType, unit.unit_type)) : activeUnits
    const classificationMismatch = !productType || mismatchedUnits.length > 0
    const mismatchGroups = new Map<string, { unitType: string; locationType: string; count: number; quantity: number; unit: string }>()
    for (const unit of mismatchedUnits) {
      const unitType = String(unit.unit_type || 'unknown')
      const key = `${unitType}:${unit.location_type}`
      const group = mismatchGroups.get(key) || { unitType, locationType: String(unit.location_type || 'unknown'), count: 0, quantity: 0, unit: unit.unit_of_measure || 'unit' }
      group.count += 1
      group.quantity += Number(unit.current_quantity) || 0
      mismatchGroups.set(key, group)
    }
    const classifiedProduct = { ...(product || storeItem || {}), classificationMismatch, mismatchSummary: Array.from(mismatchGroups.values()) }
    const rows = new Map<string, { location: string; type: string; size: string; physical: number; available: number; reserved: number; incoming: number; inspection: number }>()
    for (const unit of units || []) {
      if (Number(unit.current_quantity) <= 0 || ['sold', 'lost', 'finished'].includes(unit.status)) continue
      const size = unit.size || 'quantity'
      const rowKey = `${unit.location_type}:${unit.location_id || ''}:${size}`
      const row = rows.get(rowKey) || { location: locationName(unit), type: unit.location_type, size, physical: 0, available: 0, reserved: 0, incoming: 0, inspection: 0 }
      const amount = Number(unit.current_quantity)
      if (unit.status === 'in_transit') row.incoming += amount
      else {
        row.physical += amount
        if (['available', 'back_room', 'on_rack'].includes(unit.status)) row.available += amount
        if (unit.status === 'reserved') row.reserved += amount
        if (['inspection', 'damaged', 'returned'].includes(unit.status)) row.inspection += amount
      }
      rows.set(rowKey, row)
    }
    const shared = product && product.type !== 'fabric'
    const fullView = canManageOperations(session)
    const ownStores = teamStockStores(session) || (session.role === 'fc' ? ['fc', 'br'] : ['online'])
    const ownUnit = (unit: any) => ownStores.includes(unit.location_type)
    const pooled = shared ? Object.entries(product.stockBreakdown || {}).map(([size, quantity]) => {
      const physical = Number(quantity) || 0
      const reserved = (commitments || []).filter(commitment => commitment.size === size).reduce((total, commitment) => total + Number(commitment.quantity), 0)
      const inspectionExcluded = (units || []).filter(unit => ['online','fc','br'].includes(unit.location_type) && (unit.size || 'quantity') === size && unit.metadata?.stockExcludedUntilInspection === true).reduce((total, unit) => total + Number(unit.current_quantity), 0)
      const tracked = Array.from(rows.values()).filter(row => ['online', 'fc', 'br'].includes(row.type) && row.size === size).reduce((total, row) => total + row.physical + row.incoming, 0) - inspectionExcluded
      const held = Array.from(rows.values()).filter(row => ['online', 'fc', 'br'].includes(row.type) && row.size === size).reduce((total, row) => total + row.inspection + row.incoming, 0) - inspectionExcluded
      return { size, physical, reserved, available: tracked > physical ? 0 : Math.max(0, physical - Math.max(reserved, Array.from(rows.values()).filter(row => ['online', 'fc', 'br'].includes(row.type) && row.size === size).reduce((total, row) => total + row.reserved, 0)) - held), unlocated: Math.max(0, physical - tracked), conflict: tracked > physical }
    }) : []
    if (!fullView) {
      const visibleUnits = (units || []).filter(ownUnit)
      const visibleRows = Array.from(rows.values()).filter(row => ownStores.includes(row.type))
      const visibleProduct = isScopedStoreAccount(session)
        ? { id: classifiedProduct.id, name: classifiedProduct.name, type: classifiedProduct.type, sku: classifiedProduct.sku,
          sellingPrice: classifiedProduct.sellingPrice, classificationMismatch,
          mismatchSummary: Array.from(mismatchGroups.values()).filter(group => ownStores.includes(group.locationType)) }
        : classifiedProduct
      return NextResponse.json(operationsView({ product: visibleProduct, locations: classificationMismatch ? [] : visibleRows, pooled: [], shared: !!shared, trackedOnly: false, units: visibleUnits }, session), { headers: { 'Cache-Control': 'private, no-store' } })
    }
    return NextResponse.json(operationsView({ product: classifiedProduct, locations: classificationMismatch ? [] : Array.from(rows.values()), pooled: classificationMismatch ? [] : pooled, shared: !!shared, trackedOnly: !shared, units: units || [] }, session), { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message || 'Stock lookup unavailable' }, { status: 503 })
  }
}