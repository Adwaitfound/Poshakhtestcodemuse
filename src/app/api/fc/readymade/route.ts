import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { activeTeamSession, teamDiscountSelection } from '@/lib/team-auth'
import { canUseTeamStore, isBrOnlyStaff, operationsRpcRole, teamStoreLabel } from '@/lib/team-access'
import { getSessionUser } from '@/lib/server-auth'
import { operationsView } from '@/lib/operations-data'
import type { OfflineBill, OfflineBillItem } from '@/lib/offline-bill'
import { cacheCataloguePhoto, cataloguePhotoLinks, cataloguePhotoStorageEnabled, type CataloguePhotoScope } from '@/lib/catalogue-photo-storage'

export const dynamic = 'force-dynamic'

const admin = createClient(
  (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim(),
  (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(),
  { auth: { persistSession: false } },
)

function authorize(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return { error: NextResponse.json({ error: 'Sign in to continue' }, { status: 401 }) }
  if (!['fc', 'admin', 'owner'].includes(session.role.toLowerCase())) {
    return { error: NextResponse.json({ error: 'PoshakhFC access required' }, { status: 403 }) }
  }
  return { session }
}

export async function GET(request: NextRequest) {
  const imageId = request.nextUrl.searchParams.get('image')
  if (imageId) {
    // Every role that can scan stock may load product photos; the item list itself stays FC/admin only.
    const session = getSessionUser(request)
    if (!session) return NextResponse.json({ error: 'Sign in to continue' }, { status: 401 })
    if (!['fc', 'admin', 'owner', 'staff'].includes(session.role.toLowerCase())) return NextResponse.json({ error: 'Inventory access required' }, { status: 403 })
    const imageStore = request.nextUrl.searchParams.get('storeId')
    if (imageStore && isBrOnlyStaff(session) && imageStore !== 'br') return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
    const scope: CataloguePhotoScope = imageStore === 'fc' || imageStore === 'br' ? imageStore : 'online'
    if (scope === 'online' && request.nextUrl.searchParams.get('kind') !== 'fabric' && cataloguePhotoStorageEnabled()) {
      const { data: item, error } = await admin.from('fabrics').select('type').eq('id', imageId).maybeSingle()
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      if (!item || String(item.type).toLowerCase() === 'fabric') return new NextResponse(null, { status: 404 })
    }
    try {
      const links = await cataloguePhotoLinks(admin, scope, [imageId])
      if (typeof links[imageId] === 'string') return NextResponse.redirect(links[imageId], { headers: { 'Cache-Control': 'private, max-age=3000' } })
    } catch (error) {
      console.error('Catalogue photo storage failed:', error)
      return NextResponse.json({ error: 'Could not load product photo' }, { status: 503 })
    }
    const { data, error } = imageStore === 'fc' || imageStore === 'br'
      ? await admin.from('fc_fabrics').select('type:data->>itemType,imageUrl:data->>imageUrl,sourceFabricId:data->>sourceFabricId').eq('id', imageId).eq('store_id', imageStore).maybeSingle()
      : await admin.from('fabrics').select('type,imageUrl').eq('id', imageId).maybeSingle()
    const allowFabric = imageStore === 'fc' || imageStore === 'br' || request.nextUrl.searchParams.get('kind') === 'fabric'
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!data || (!allowFabric && String(data.type).toLowerCase() === 'fabric')) return new NextResponse(null, { status: 404 })
    let imageUrl = data.imageUrl
    let photoScope = scope
    let photoId = imageId
    const sourceId = 'sourceFabricId' in data ? data.sourceFabricId : null
    if (!imageUrl && scope !== 'online' && typeof sourceId === 'string' && sourceId) {
      photoScope = 'online'
      photoId = sourceId
      try {
        const sourceLinks = await cataloguePhotoLinks(admin, 'online', [sourceId])
        if (typeof sourceLinks[sourceId] === 'string') return NextResponse.redirect(sourceLinks[sourceId], { headers: { 'Cache-Control': 'private, max-age=3000' } })
      } catch (error) {
        console.error('Transferred catalogue photo storage failed:', error)
        return NextResponse.json({ error: 'Could not load transferred product photo' }, { status: 503 })
      }
      const { data: source, error: sourceError } = await admin.from('fabrics').select('imageUrl').eq('id', sourceId).maybeSingle()
      if (sourceError) return NextResponse.json({ error: sourceError.message }, { status: 500 })
      imageUrl = source?.imageUrl
    }
    if (!imageUrl) return new NextResponse(null, { status: 404 })
    const image = String(imageUrl).trim()
    try {
      const link = await cacheCataloguePhoto(admin, photoScope, photoId, image)
      if (link) return NextResponse.redirect(link, { headers: { 'Cache-Control': 'private, max-age=3000' } })
    } catch (error) {
      console.error('Catalogue photo storage failed:', error)
      return NextResponse.json({ error: 'Could not load product photo' }, { status: 503 })
    }
    const encoded = image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s)
    if (encoded) return new NextResponse(Buffer.from(encoded[2], 'base64'), {
      headers: { 'Content-Type': encoded[1], 'Cache-Control': 'private, max-age=3600' },
    })
    try {
      const url = new URL(image)
      if (!['https:', 'http:'].includes(url.protocol)) return new NextResponse(null, { status: 404 })
      return NextResponse.redirect(url)
    } catch { return new NextResponse(null, { status: 404 }) }
  }
  const auth = authorize(request)
  if (auth.error) return auth.error
  const orderId = request.nextUrl.searchParams.get('orderId')
  if (orderId) {
    const { data: row, error } = await admin.from('offline_orders').select('id,data').eq('id', orderId).maybeSingle()
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    if (!row || !['readymade', 'combined'].includes(row.data?.orderType)
      || !['fc', 'br'].includes(row.data?.storeId)) {
      return NextResponse.json({ error: 'Offline bill not found' }, { status: 404 })
    }
    if (!canUseTeamStore(auth.session, row.data.storeId)) return NextResponse.json({ error: 'This bill belongs to another store' }, { status: 403 })
    const order: OfflineBill = { ...row.data, id: row.id }
    const missing = (order.items || []).filter(item => !item.itemName?.trim() || ['null', 'undefined'].includes(item.itemName.trim()))
    if (missing.length) {
      const barcodes = Array.from(new Set(missing.flatMap(item => item.barcodes || [])))
      const { data: units, error: unitError } = barcodes.length
        ? await admin.from('inventory_units').select('barcode,item_name,product_id').in('barcode', barcodes)
        : { data: [], error: null }
      if (unitError) return NextResponse.json({ error: unitError.message }, { status: 500 })
      order.items = order.items.map((item: OfflineBillItem) => {
        if (!missing.includes(item)) return item
        const linked = (units || []).filter(unit => item.barcodes?.includes(unit.barcode)
          && unit.product_id === (item.productId || item.stockId?.replace(/^(fc_fab:|online_outfit:)/, '')))
        const names = Array.from(new Set(linked.map(unit => unit.item_name?.trim()).filter(Boolean)))
        return names.length === 1 ? { ...item, itemName: names[0], nameRecovered: true } : item
      })
    }
    return NextResponse.json(operationsView({ order }, auth.session), { headers: { 'Cache-Control': 'private, no-store' } })
  }
  const atStoreId = request.nextUrl.searchParams.get('atStore')
  if (isBrOnlyStaff(auth.session) && atStoreId !== 'br') return NextResponse.json({ error: 'Choose BR stock' }, { status: 403 })
  const items: Record<string, any>[] = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('fabrics')
      .select('id,name,type,productCategory,sku,sellingPrice,stockBreakdown,barcodeData')
      .neq('type', 'fabric')
      .order('id')
      .range(offset, offset + 499)
    if (error) return NextResponse.json({ error: error.message }, { status: 500 })
    items.push(...(data || []))
    if (!data || data.length < 500) break
  }
  const atStore = new Map<string, Record<string, number>>()
  const branchIds = new Map<string, string>()
  const branchPhotoSources = new Map<string, string>()
  if (atStoreId === 'fc' || atStoreId === 'br') {
    for (let offset = 0; ; offset += 500) {
      const { data: units, error } = await admin.from('inventory_units')
        .select('id,product_id,size,current_quantity')
        .eq('location_type', atStoreId)
        .in('status', ['available', 'back_room', 'on_rack'])
        .in('unit_type', ['outfit', 'accessory', 'other'])
        .gt('current_quantity', 0)
        .is('archived_at', null)
        .order('id')
        .range(offset, offset + 499)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      for (const unit of units || []) {
        if (!unit.product_id) continue
        const sizes = atStore.get(unit.product_id) || {}
        const size = unit.size || 'quantity'
        sizes[size] = (sizes[size] || 0) + Number(unit.current_quantity)
        atStore.set(unit.product_id, sizes)
      }
      if (!units || units.length < 500) break
    }
    for (let offset = 0; ; offset += 500) {
      const { data: branches, error } = await admin.from('fc_fabrics').select('id,data')
        .eq('store_id', atStoreId).order('id').range(offset, offset + 499)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      for (const branch of branches || []) {
        const source = branch.data?.sourceFabricId
        if (typeof source === 'string' && source && !branch.data?.imageUrl) branchPhotoSources.set(branch.id, source)
        if (!source || !items.some(item => String(item.id) === source)) continue
        if (branchIds.has(source)) return NextResponse.json({ error: 'Ambiguous source-linked branch catalogue; reconcile before checkout' }, { status: 409 })
        branchIds.set(source, branch.id)
        const aliasSizes = atStore.get(branch.id)
        if (aliasSizes) {
          const sizes = atStore.get(source) || {}
          for (const [size, quantity] of Object.entries(aliasSizes)) sizes[size] = (sizes[size] || 0) + quantity
          atStore.set(source, sizes)
          atStore.delete(branch.id)
        }
      }
      if (!branches || branches.length < 500) break
    }
  }
  const fabrics: Record<string, any>[] = []
  if (request.nextUrl.searchParams.get('fabrics') === '1') {
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await admin.from('fabrics')
        .select(['admin', 'owner'].includes(auth.session!.role.toLowerCase()) ? 'id,name,sku,currentLength,unit,sellingPrice,costPerMeter,vendorName' : 'id,name,sku,currentLength,unit,sellingPrice')
        .eq('type', 'fabric')
        .gt('currentLength', 0)
        .order('id')
        .range(offset, offset + 499)
      if (error) return NextResponse.json({ error: error.message }, { status: 500 })
      fabrics.push(...(data || []))
      if (!data || data.length < 500) break
    }
  }
  let photoLinks: Record<string, string> = {}
  let branchImages: Record<string, string> = {}
  try {
    // One batch of expiring links replaces one function invocation per stored photo.
    photoLinks = await cataloguePhotoLinks(admin, 'online')
    if (atStoreId === 'fc' || atStoreId === 'br') branchImages = await cataloguePhotoLinks(admin, atStoreId)
    for (const [branchId, source] of Array.from(branchPhotoSources)) {
      if (!branchImages[branchId] && photoLinks[source]) branchImages[branchId] = photoLinks[source]
    }
  } catch (error) {
    console.error('Catalogue photo links failed:', error)
    return NextResponse.json({ error: 'Could not load catalogue photo links' }, { status: 503 })
  }
  return NextResponse.json({
    branchImages,
    fabrics: isBrOnlyStaff(auth.session) ? [] : fabrics.map(fabric => ({ ...fabric, signedImageUrl: photoLinks[fabric.id], imageUrl: `/api/fc/readymade?image=${encodeURIComponent(fabric.id)}&kind=fabric` })),
    items: items.filter(item =>
    (!isBrOnlyStaff(auth.session) && (Object.values(item.stockBreakdown || {}).some(value => Number(value) > 0)
      || Number(item.stockBreakdown?.quantity) > 0
    ))
      || Object.values(atStore.get(String(item.id)) || {}).some(value => value > 0)
  ).map(item => ({
    ...item,
    ...(isBrOnlyStaff(auth.session) ? { stockBreakdown: atStore.get(String(item.id)) || {} } : {}),
    atStore: atStore.get(String(item.id)) || {},
    branchStockId: branchIds.has(String(item.id)) ? `fc_fab:${branchIds.get(String(item.id))}` : null,
    signedImageUrl: photoLinks[item.id],
    imageUrl: `/api/fc/readymade?image=${encodeURIComponent(item.id)}`,
  })) }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const auth = authorize(request)
  if (auth.error) return auth.error
  let body
  try { body = await request.json() } catch {
    return NextResponse.json({ error: 'Invalid sale request' }, { status: 400 })
  }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return NextResponse.json({ error: 'Invalid sale request' }, { status: 400 })
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(body.orderId || '')) {
    return NextResponse.json({ error: 'A sale ID is required' }, { status: 400 })
  }
  if (body.storeId !== undefined && !['fc', 'br'].includes(body.storeId)) {
    return NextResponse.json({ error: 'Select Poshakh FC or Poshakh BR' }, { status: 400 })
  }
  if (!body.storeId) return NextResponse.json({ error: 'Refresh Master Offline, select FC or BR, then scan registered stock barcodes' }, { status: 409 })
  if (auth.session?.teamMemberId) {
    const { session: live, error: teamError } = await activeTeamSession(admin, auth.session)
    if (!live) return NextResponse.json({ error: teamError }, { status: 401 })
  }
  if (auth.session?.teamRole && !canUseTeamStore(auth.session, body.storeId)) return NextResponse.json({ error: `This account can only bill at ${teamStoreLabel(auth.session.storeId)}` }, { status: 403 })
  const validBarcodes = Array.isArray(body.items) && body.items.every((item: Record<string, unknown>) => {
    const barcodes = item.barcodes
    return Array.isArray(barcodes) && barcodes.length > 0
      && (item.unitType === 'fabric_roll' ? barcodes.length === 1 : barcodes.length === Number(item.qty))
  })
  if (!validBarcodes) {
    return NextResponse.json({ error: 'Scan one registered barcode per piece, or one roll barcode for its billed metres' }, { status: 400 })
  }
  const { data, error } = await admin.rpc(body.discountSelection ? 'sell_offline_discounted' : 'master_offline_sell_readymades', {
    p_order_id: body.orderId,
    p_store_id: body.storeId,
    p_customer_name: String(body.customerName || ''),
    p_phone: String(body.phone || ''),
    p_items: body.items,
    p_paid: body.paidAmount ?? null,
    p_payment_mode: String(body.paymentMode || 'Cash'),
    p_performed_by: auth.session!.name,
    p_customer_id: body.customerId ? String(body.customerId) : null,
    ...(body.discountSelection ? { p_selection: teamDiscountSelection(body.discountSelection, auth.session), p_role: operationsRpcRole(auth.session!).toLowerCase() } : {}),
  })
  if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Discount setup is pending. No sale was recorded.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
  return NextResponse.json({ order: { ...data, id: body.orderId } })
}