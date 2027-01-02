import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { operationsView } from '@/lib/operations-data'
import { canUseTeamStore, isScopedStoreAccount } from '@/lib/team-access'
import { barcodeValue } from '@/lib/barcode-identity'
import { locationCode, locationName } from '@/lib/inventory-location'
import { branchCatalogueAtUnit, loadBranchCatalogue } from '@/lib/branch-catalogue'
import { resolveEventReferences } from '@/lib/inventory-event-reference'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const reply = (value: unknown, status = 200) => NextResponse.json(value, { status, headers: { 'Cache-Control': 'private, no-store' } })
const COST_FIELDS = ['unit_cost', 'purchase_invoice_id', 'cost_status']

async function purchaseDetails(db: NonNullable<typeof admin>, unit: any, sellingPrice: number | null, catalogueCost: number | null) {
  const invoiceCost = unit.unit_cost === null || unit.unit_cost === undefined ? null : Number(unit.unit_cost)
  // Opening stock has no invoice cost, so fall back to the cost saved on the item.
  const unitCost = invoiceCost ?? (unit.cost_status === 'pending' ? null : catalogueCost)
  const days = Math.max(0, Math.floor((Date.now() - new Date(unit.created_at).getTime()) / 86400000))
  const base = { costStatus: unit.cost_status || 'opening', costSource: invoiceCost !== null ? 'invoice' : unitCost !== null ? 'item' : null, unitCost, sellingPrice, margin: unitCost !== null && sellingPrice ? sellingPrice - unitCost : null, marginPct: unitCost !== null && sellingPrice ? Math.round(((sellingPrice - unitCost) / sellingPrice) * 1000) / 10 : null, daysInStock: days, receivedOn: unit.created_at }
  if (!unit.purchase_invoice_id) return base
  const [{ data: invoice }, { data: payments }] = await Promise.all([
    db.from('purchase_invoices').select('id,code,vendor_id,invoice_date,due_date,total,payment_type,status').eq('id', unit.purchase_invoice_id).maybeSingle(),
    db.from('purchase_invoice_payments').select('amount').eq('invoice_id', unit.purchase_invoice_id),
  ])
  if (!invoice) return base
  const { data: vendor } = await db.from('vendors').select('name').eq('id', invoice.vendor_id).maybeSingle()
  const paid = (payments || []).reduce((sum: number, row: any) => sum + Number(row.amount), 0)
  const balance = Math.max(0, Number(invoice.total) - paid)
  const today = new Date().toISOString().slice(0, 10)
  return { ...base, invoiceId: invoice.id, invoiceCode: invoice.code, vendorName: vendor?.name || '', purchaseDate: invoice.invoice_date, dueDate: invoice.due_date, invoiceStatus: invoice.status, balance, paymentStatus: balance <= 0 ? 'paid' : invoice.due_date < today && invoice.payment_type !== 'advance' ? 'overdue' : paid > 0 ? 'part_paid' : 'unpaid' }
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return reply({ error: 'Authentication required' }, 401)
  if (!['admin', 'owner', 'staff', 'fc'].includes(session.role)) return reply({ error: 'Inventory access required' }, 403)
  if (!admin) return reply({ error: 'Inventory service is not configured' }, 503)
  let barcode: string
  try { barcode = barcodeValue(request.nextUrl.searchParams.get('barcode') || '') } catch (error) {
    return reply({ error: (error as Error).message }, 400)
  }
  const selectedStore = request.nextUrl.searchParams.get('storeId')
  if (selectedStore && !['fc', 'br', 'online', 'fba'].includes(selectedStore)) return reply({ error: 'Invalid store' }, 400)
  if (selectedStore && isScopedStoreAccount(session) && !canUseTeamStore(session, selectedStore)) return reply({ error: 'This store is not available to this account' }, 403)
  try {
    const { data: unit, error: unitError } = await admin.from('inventory_units').select('*').eq('barcode', barcode).maybeSingle()
    if (unitError) throw unitError
    if (unit) {
      if (isScopedStoreAccount(session) && unit.location_type !== 'online' && !canUseTeamStore(session, unit.location_type)) return reply({ error: 'This stock location is not available to this account' }, 403)
      const [{ data: events, error: eventError }, { data: rackPeriods, error: rackError }, { data: product, error: productError }] = await Promise.all([
        admin.from('inventory_events').select('*').eq('inventory_unit_id', unit.id).order('occurred_at', { ascending: false }).limit(100),
        admin.from('inventory_rack_periods').select('*').eq('inventory_unit_id', unit.id).order('started_at', { ascending: false }).limit(100),
        unit.product_id ? admin.from('fabrics').select('id,type,imageUrl,sellingPrice,costPerMeter,actualCostPerMeter,productionCostPerPiece').eq('id', unit.product_id).maybeSingle() : Promise.resolve({ data: null, error: null }),
      ])
      if (eventError || rackError || productError) throw eventError || rackError || productError
      let sellingPrice: number | null = product ? Number(product.sellingPrice) || null : null
      let catalogueCost: number | null = product ? Number(product.actualCostPerMeter || product.costPerMeter || product.productionCostPerPiece) || null : null
      let branchImage: string | null = null
      let branchStockId: string | null = null
      if (!product || ['fc', 'br'].includes(unit.location_type)) {
        const branches = await loadBranchCatalogue(admin, [unit])
        const { local, source, error } = branchCatalogueAtUnit(unit, branches)
        if (error) return reply({ error }, 409)
        if (local) {
          const rate = Number(local.sellingPrice)
          sellingPrice = Number.isFinite(rate) && rate > 0 ? rate : null
          branchStockId = `fc_fab:${local.id}`
          branchImage = `/api/fc/readymade?image=${encodeURIComponent(local.id)}&storeId=${local.store_id}`
        } else if (!product) {
          const rate = Number(source?.sellingPrice)
          sellingPrice = Number.isFinite(rate) && rate > 0 ? rate : null
        }
      }
      if (!product && unit.product_id) {
        const { data: branch, error } = await admin.from('fc_fabrics').select('store_id,costPerMeter:data->>costPerMeter,costPrice:data->>costPrice,imageUrl:data->>imageUrl').eq('id', unit.product_id).maybeSingle()
        if (error) throw error
        catalogueCost = Number(branch?.costPerMeter || branch?.costPrice) || null
        if (!branchImage && branch?.imageUrl && !String(branch.imageUrl).startsWith('/api/')) branchImage = `/api/fc/readymade?image=${encodeURIComponent(String(unit.product_id))}&storeId=${branch.store_id}`
      }
      const canSeeCost = ['admin', 'owner'].includes(session.role)
      const visibleUnit = canSeeCost ? unit : Object.fromEntries(Object.entries(unit).filter(([field]) => !COST_FIELDS.includes(field)))
      const canonicalReadymade = Boolean(product && String(product.type).toLowerCase() !== 'fabric')
      const sharedReadymade = canonicalReadymade && unit.location_type === 'online'
      if (isScopedStoreAccount(session) && unit.location_type === 'online' && !sharedReadymade) return reply({ error: 'This stock location is not available to this account' }, 403)
      // Readymade images may be stored as data URIs, so serve them through the image endpoint instead of the raw value.
      const imageUrl = branchImage || (!product?.imageUrl ? null
        : sharedReadymade ? `/api/fc/readymade?image=${encodeURIComponent(String(unit.product_id))}`
        : /^https?:\/\//.test(String(product.imageUrl)) ? String(product.imageUrl)
        : `/api/fc/readymade?image=${encodeURIComponent(String(unit.product_id))}${canonicalReadymade ? '' : '&kind=fabric'}`)
      return reply(operationsView({
        kind: 'physical_unit',
        unit: { ...visibleUnit, imageUrl, sellingPrice, stockId: branchStockId, location_name: locationName(unit), location_code: locationCode(unit), metadata: { ...unit.metadata, sharedReadymade, canonicalReadymade } },
        stockId: branchStockId,
        ...(canSeeCost ? { purchase: await purchaseDetails(admin, unit, sellingPrice, catalogueCost) } : {}),
        stockSource: unit.location_type,
        events: await resolveEventReferences(admin, events || []), rackPeriods: rackPeriods || [],
      }, session))
    }
    if (barcode.startsWith('POSH-U-')) return reply({ error: 'Physical barcode is not registered' }, 404)
    const storeId = selectedStore || (isScopedStoreAccount(session) && session.storeId !== 'both' ? session.storeId : null)
    const storeContext = storeId && ['fc', 'br'].includes(storeId) ? storeId : null
    let branchSku = admin.from('fc_fabrics').select('id,store_id,name:data->>name,itemType:data->>itemType,sku:data->>sku,sellingPrice:data->>sellingPrice,sourceFabricId:data->>sourceFabricId,quantity:data->quantity,stockMeters:data->stockMeters,stockBreakdown:data->stockBreakdown').eq('data->>sku', barcode)
    if (storeContext) branchSku = branchSku.eq('store_id', storeContext)
    const [{ data: bySku, error: skuError }, { data: byId, error: idError }, { data: branchRows, error: branchError }, { data: orders, error: orderError }] = await Promise.all([
      admin.from('fabrics').select('id,name,type,sku,sellingPrice,stockBreakdown,currentLength,unit').eq('sku', barcode).limit(2),
      admin.from('fabrics').select('id,name,type,sku,sellingPrice,stockBreakdown,currentLength,unit').eq('id', barcode).limit(1),
      branchSku.limit(3),
      admin.from('production_orders').select('id,orderNumber,customerName,platform,status').eq('orderNumber', barcode).limit(2),
    ])
    if (skuError || idError || branchError || orderError) throw skuError || idError || branchError || orderError
    const products = Array.from(new Map([...(bySku || []), ...(byId || [])].map(item => [item.id, item])).values())
    const branchOnly = (branchRows || []).filter(item => !products.some(product => product.id === item.sourceFabricId))
    if (products.length + branchOnly.length + (orders || []).length > 1) return reply({ error: 'Barcode is ambiguous. Select the product and register a unique physical label.' }, 409)
    if (products.length === 1) {
      const item = products[0]
      const branch = storeContext ? branchCatalogueAtUnit({ product_id: item.id, location_type: storeContext },
        await loadBranchCatalogue(admin, [{ product_id: item.id, location_type: storeContext }])) : null
      if (branch?.error) return reply({ error: branch.error }, 409)
      const { data: units, error } = await admin.from('inventory_units').select('id,barcode,product_id,item_name,size,sku,unit_type,current_quantity,unit_of_measure,status,location_type,location_id,location_name').eq('product_id', item.id).order('created_at', { ascending: true }).limit(1000)
      if (error) throw error
      const visibleItem = isScopedStoreAccount(session)
        ? { id: item.id, name: item.name, type: item.type, sku: item.sku, sellingPrice: item.sellingPrice, unit: item.unit }
        : item
      return reply({ kind: 'product', stockId: branch?.local ? `fc_fab:${branch.local.id}` : null,
        item: { ...visibleItem, ...(branch?.local ? { sellingPrice: branch.local.sellingPrice } : {}), imageUrl: `/api/fc/readymade?image=${encodeURIComponent(item.id)}${String(item.type).toLowerCase() === 'fabric' ? '&kind=fabric' : ''}` },
        units: isScopedStoreAccount(session) ? (units || []).filter(unit => canUseTeamStore(session, unit.location_type)) : units || [] })
    }
    if (branchOnly.length === 1) return reply({ kind: 'location_item', stockId: `fc_fab:${branchOnly[0].id}`, location: branchOnly[0].store_id, item: { ...branchOnly[0], imageUrl: `/api/fc/readymade?image=${encodeURIComponent(branchOnly[0].id)}&storeId=${branchOnly[0].store_id}` } })
    if (orders?.length === 1 && !isScopedStoreAccount(session)) return reply({ kind: 'order', order: orders[0] })
    return reply({ error: 'Barcode not registered. Search the product and create or reprint its physical label.' }, 404)
  } catch (error) {
    return reply({ error: (error as Error).message || 'Barcode lookup unavailable' }, 503)
  }
}