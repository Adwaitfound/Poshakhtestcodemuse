import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canUseTeamStore, isBrOnlyStaff, isScopedStoreAccount, isOperationsManager } from '@/lib/team-access'
import { operationsView } from '@/lib/operations-data'
import { activeTeamSession } from '@/lib/team-auth'
import { locationCode } from '@/lib/inventory-location'
import { POST as registerLabels } from './bulk-register/route'
import { POST as stockOperation } from '../operations/route'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && serviceKey ? createClient(url, serviceKey, {
  auth: { persistSession: false },
  global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
}) : null

function clean(value: unknown): string | null {
  const result = String(value ?? '').trim()
  return result || null
}

function errorResponse(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status })
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return errorResponse('Authentication required', 401)
  if (!admin) return errorResponse('Inventory service is not configured', 503)
  const barcode = clean(request.nextUrl.searchParams.get('barcode'))
  const productId = clean(request.nextUrl.searchParams.get('productId'))
  if (!barcode && !productId) return errorResponse('barcode or productId is required')

  if (productId) {
    const { data: units, error: unitsError } = await admin
      .from('inventory_units')
      .select('id, product_id, barcode, item_name, size, sku, unit_type, current_quantity, unit_of_measure, status, location_type, location_id, location_name, metadata, updated_at')
      .eq('product_id', productId)
      .not('status', 'eq', 'sold')
      .order('created_at', { ascending: true })
    if (unitsError) return errorResponse(unitsError.message, 500)
    const visibleUnits = isScopedStoreAccount(session) ? (units || []).filter(unit => canUseTeamStore(session, unit.location_type)) : units || []
    const unitIds = visibleUnits.map(unit => unit.id)
    const { data: movementEvents, error: eventsError } = unitIds.length && request.nextUrl.searchParams.get('includeEvents') !== '0'
      ? await admin
          .from('inventory_events')
          .select('id, inventory_unit_id, event_type, from_location_type, from_location_id, from_location_name, to_location_type, to_location_id, to_location_name, performed_by, reason, occurred_at')
          .in('inventory_unit_id', unitIds)
          .in('event_type', ['location_move', 'transfer_out', 'transfer_in'])
          .order('occurred_at', { ascending: false })
          .limit(100)
      : { data: [], error: null }
    if (eventsError) return errorResponse(eventsError.message, 500)
    const unitsById = new Map(visibleUnits.map(unit => [unit.id, unit]))
    return NextResponse.json(operationsView({
      units: visibleUnits.map(unit => ({ ...unit, location_code: locationCode(unit) })),
      movementEvents: (movementEvents || []).map(event => {
        const unit = unitsById.get(event.inventory_unit_id)
        return { ...event, barcode: unit?.barcode, size: unit?.size }
      }),
    }, session))
  }

  const { data: unit, error } = await admin
    .from('inventory_units')
    .select('*')
    .eq('barcode', barcode)
    .maybeSingle()
  if (error) return errorResponse(error.message, 500)
  if (!unit) return errorResponse('Inventory unit not found', 404)
  if (isScopedStoreAccount(session) && !canUseTeamStore(session, unit.location_type)) return errorResponse('This stock location is not available to this account', 403)

  const { data: events, error: eventsError } = await admin
    .from('inventory_events')
    .select('*')
    .eq('inventory_unit_id', unit.id)
    .order('occurred_at', { ascending: false })
    .limit(200)
  if (eventsError) return errorResponse(eventsError.message, 500)

  const { data: rackPeriods, error: rackError } = await admin
    .from('inventory_rack_periods')
    .select('*')
    .eq('inventory_unit_id', unit.id)
    .order('started_at', { ascending: false })
    .limit(200)
  if (rackError) return errorResponse(rackError.message, 500)

  return NextResponse.json(operationsView({ unit: { ...unit, location_code: locationCode(unit) }, locationCode: locationCode(unit), events: events || [], rackPeriods: rackPeriods || [] }, session))
}

export async function POST(request: NextRequest) {
  let body
  try {
    body = await request.json()
  } catch {
    return errorResponse('Invalid JSON')
  }
  const response = await registerLabels(new NextRequest(request.url, {
    method: 'POST', headers: request.headers, body: JSON.stringify({ labels: [body] }),
  }))
  const result = await response.json()
  if (!response.ok) return NextResponse.json(result, { status: response.status })
  return NextResponse.json({ unit: result.registered[0] }, { status: 201 })
}

export async function PATCH(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return errorResponse('Authentication required', 401)
  if (!['admin', 'owner', 'fc'].includes(session.role.toLowerCase())) return errorResponse('Inventory access required', 403)
  if (!admin) return errorResponse('Inventory service is not configured', 503)
  const live = await activeTeamSession(admin, session)
  if (!live.session) return errorResponse(live.error || 'Sign in again', 401)

  let body: Record<string, unknown>
  try {
    body = await request.json()
  } catch {
    return errorResponse('Invalid JSON')
  }

  if (body.action === 'sync_product_name') {
    const productId = clean(body.productId)
    const itemName = clean(body.itemName)
    const requestedLocation = clean(body.locationType)
    if (isBrOnlyStaff(live.session) && requestedLocation && requestedLocation !== 'br') return errorResponse('This stock location is not available to this account', 403)
    const locationType = isBrOnlyStaff(live.session) ? 'br' : requestedLocation
    const requestedBarcodes = Array.isArray(body.barcodes)
      ? Array.from(new Set(body.barcodes.map((value: unknown) => clean(value)).filter((value): value is string => value !== null)))
      : null
    if (!productId || !itemName || itemName.length > 160 || (locationType && !['online', 'fc', 'br'].includes(locationType))) {
      return errorResponse('Product, current name and valid location are required')
    }
    if (requestedBarcodes && (!requestedBarcodes.length || requestedBarcodes.length > 500 || requestedBarcodes.length !== body.barcodes?.length)) {
      return errorResponse('Provide 1 to 500 unique barcodes')
    }
    let unitQuery = admin.from('inventory_units').select('id,barcode,product_id,location_type,location_id').eq('product_id', productId).limit(5001)
    if (requestedBarcodes) unitQuery = unitQuery.in('barcode', requestedBarcodes)
    if (locationType) unitQuery = unitQuery.eq('location_type', locationType)
    unitQuery = unitQuery.neq('location_type', 'franchise')
    const { data: units, error: unitsError } = await unitQuery
    if (unitsError) return errorResponse(unitsError.message, 500)
    if (requestedBarcodes && (units || []).length !== requestedBarcodes.length) return errorResponse('Some labels no longer belong to this product; refresh and try again', 409)
    if ((units || []).length > 5000) return errorResponse('Too many labels to sync in one product rename; ask an administrator for help', 409)
    if (session.role.toLowerCase() === 'fc' && !isOperationsManager(session) && (units || []).some(unit => !['fc', 'br'].includes(unit.location_type) || !canUseTeamStore(session, unit.location_type))) {
      return errorResponse('Master Offline can only update FC or BR label names', 403)
    }
    if (!units?.length) return NextResponse.json({ updated: 0 })
    let updateQuery = admin.from('inventory_units').update({ item_name: itemName, ...(typeof body.sku === 'string' ? { sku: clean(body.sku) } : {}) }).eq('product_id', productId)
    if (requestedBarcodes) updateQuery = updateQuery.in('barcode', requestedBarcodes)
    if (locationType) updateQuery = updateQuery.eq('location_type', locationType)
    updateQuery = updateQuery.neq('location_type', 'franchise')
    const { data, error } = await updateQuery.select('barcode,item_name,sku')
    if (error) return errorResponse(error.message, 409)
    if ((data || []).length !== units.length) return errorResponse('Some label names could not be updated; refresh and retry', 409)
    return NextResponse.json({ updated: data.length })
  }

  if (!['admin', 'owner'].includes(session.role.toLowerCase())) return errorResponse('Admin access required', 403)

  const unitId = clean(body.unitId)
  const size = clean(body.size)
  if (!unitId) return errorResponse('unitId is required')
  if (size && size.length > 30) return errorResponse('size must be 30 characters or fewer')

  const { data: unit, error } = await admin
    .from('inventory_units')
    .select('id,barcode')
    .eq('id', unitId)
    .in('status', ['available', 'back_room'])
    .maybeSingle()
  if (error) return errorResponse(error.message, 500)
  if (!unit) return errorResponse('Movable inventory unit not found', 404)

  const response=await stockOperation(new NextRequest(request.url,{method:'POST',headers:request.headers,body:JSON.stringify({operationId:body.operationId || crypto.randomUUID(),action:'correct_size',barcodes:[unit.barcode],reference:size || 'quantity',reason:'Administrator size correction'})}))
  const result=await response.json()
  if (!response.ok) return NextResponse.json(result,{status:response.status})
  return NextResponse.json({unit:result.units[0]})
}
