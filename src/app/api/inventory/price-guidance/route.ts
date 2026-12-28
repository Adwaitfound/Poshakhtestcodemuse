import { NextRequest, NextResponse } from 'next/server'
import { canUseTeamStore } from '@/lib/team-access'
import { isOfflineAdmin, teamFail, teamRequestContext } from '@/lib/team-server'
import { barcodeValue } from '@/lib/barcode-identity'

export const dynamic = 'force-dynamic'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const noStore = { headers: { 'Cache-Control': 'private, no-store' } }
const visibleStatuses = ['available', 'on_rack', 'back_room', 'fitting_room', 'reserved', 'inspection', 'returned']

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const session = context.session!
  const unitId = request.nextUrl.searchParams.get('unitId') || ''
  const rawBarcode = request.nextUrl.searchParams.get('barcode') || ''
  const storeId = request.nextUrl.searchParams.get('storeId') || ''
  if ((unitId && !uuid.test(unitId)) || (!!unitId === !!rawBarcode) || !['fc', 'br', 'online', 'fba'].includes(storeId)) return teamFail('Choose a valid stock label and location')
  let barcode = ''
  if (rawBarcode) {
    try { barcode = barcodeValue(rawBarcode) } catch { return teamFail('Invalid stock barcode') }
  }
  if (!['admin', 'owner', 'fc', 'staff', 'employee'].includes(session.role.toLowerCase())
    || !isOfflineAdmin(session) && (!['fc', 'br'].includes(storeId) || !canUseTeamStore(session, storeId))) return teamFail('This location is not available to this account', 403)
  const unit = await context.admin!.from('inventory_units').select('id,location_type,status,current_quantity')
    .eq(unitId ? 'id' : 'barcode', unitId || barcode).maybeSingle()
  if (unit.error) return teamFail('Could not verify the stock label', 503)
  if (!unit.data || unit.data.location_type !== storeId || !visibleStatuses.includes(unit.data.status) || !(Number(unit.data.current_quantity) > 0)) return teamFail('Stock label is not available at this location', 404)
  const result = await context.admin!.from('inventory_price_guidance').select('price,expires_at,active,revision,updated_at').eq('inventory_unit_id', unit.data.id).maybeSingle()
  if (result.error) return teamFail('Price guidance setup is unavailable. Standard checkout prices still apply.', 503)
  const guidance = result.data
  if (!isOfflineAdmin(session)) {
    return NextResponse.json({ guidance: guidance?.active && Date.parse(guidance.expires_at) > Date.now()
      ? { price: Number(guidance.price), expiresAt: guidance.expires_at } : null }, noStore)
  }
  return NextResponse.json({ guidance: guidance ? { price: Number(guidance.price), expiresAt: guidance.expires_at,
    active: guidance.active, revision: guidance.revision, updatedAt: guidance.updated_at } : null }, noStore)
}

export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  if (!isOfflineAdmin(context.session!)) return teamFail('Only owners and administrators can set staff price guidance', 403)
  let body: unknown
  try { body = await request.json() } catch { return teamFail('Invalid JSON') }
  if (!body || typeof body !== 'object' || Array.isArray(body)) return teamFail('Invalid price guidance')
  const input = body as Record<string, unknown>
  if (typeof input.requestId !== 'string' || !uuid.test(input.requestId) || typeof input.unitId !== 'string' || !uuid.test(input.unitId)
    || !Number.isSafeInteger(input.expectedRevision) || Number(input.expectedRevision) < 0 || !['set', 'clear'].includes(String(input.action))) return teamFail('Invalid price guidance identity')
  if (input.action === 'set' && (typeof input.price !== 'number' || !Number.isFinite(input.price) || input.price < 0 || input.price > 99999999
    || Math.abs(Math.round(input.price * 100) - input.price * 100) > 1e-7 || typeof input.expiresAt !== 'string' || !Number.isFinite(Date.parse(input.expiresAt)))) return teamFail('Enter a valid price and expiry')
  const result = await context.admin!.rpc('set_inventory_price_guidance', {
    p_request: input, p_actor: context.session!.name, p_role: context.session!.role.toLowerCase(),
  })
  if (result.error) return teamFail(result.error.code === 'PGRST202' ? 'Price guidance setup is not installed. No changes were made.' : result.error.message, result.error.code === 'PGRST202' ? 503 : 409)
  return NextResponse.json({ guidance: result.data }, noStore)
}
