import { NextRequest, NextResponse } from 'next/server'
import { teamRequestContext, teamFail } from '@/lib/team-server'
import { canManageOperations, operationsRpcRole, teamOfflineStores } from '@/lib/team-access'
import { validFabricLength } from '@/lib/label-pricing'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const { admin, session, response } = await teamRequestContext(request)
  if (response) return response
  if (!admin || !session) return teamFail('Sign in to continue', 401)
  const store = request.nextUrl.searchParams.get('storeId')
  const allowed = canManageOperations(session) ? ['online', 'fc', 'br']
    : session.role === 'fc' ? teamOfflineStores(session) || ['fc', 'br'] : session.role === 'staff' ? ['online'] : []
  if (!store || !allowed.includes(store)) return teamFail('Store access required', 403)
  const profiles: Record<string, unknown>[] = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('fabric_selling_defaults').select('product_id,location_type,mode,length,revision')
      .eq('location_type', store).order('product_id').range(offset, offset + 499)
    if (error) return teamFail('Could not load fabric selling lengths. Check that the selling-length migration is installed.', 503)
    profiles.push(...(data || []))
    if (!data || data.length < 500) break
  }
  return NextResponse.json({ profiles }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const { admin, session, response } = await teamRequestContext(request)
  if (response) return response
  if (!admin || !session) return teamFail('Sign in to continue', 401)
  const allowed = canManageOperations(session) ? ['online', 'fc', 'br']
    : session.role === 'fc' ? teamOfflineStores(session) || ['fc', 'br'] : []
  const body = await request.json().catch(() => null)
  if (!body || !allowed.includes(body.storeId)) return teamFail('Store access required', 403)
  if (!['default', 'unit', 'split'].includes(body.action)
    || typeof body.productId !== 'string' || !body.productId.trim() || body.productId.length > 200
    || typeof body.requestId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(body.requestId)) return teamFail('Valid action, product and request ID required')
  if (body.action !== 'split' && (!['metre', 'fixed'].includes(body.mode)
    || (body.mode === 'metre' ? body.length != null : !validFabricLength(body.length)))) return teamFail('Choose by metre or a positive fixed length (up to 3 decimals)')
  if (body.action === 'default' && (!Number.isSafeInteger(body.expectedRevision) || body.expectedRevision < 0)) return teamFail('Selling-default revision required')
  if (body.action !== 'default' && (typeof body.barcode !== 'string' || !body.barcode.trim() || body.barcode.length > 2048
    || !Number.isFinite(body.expectedQuantity) || body.expectedQuantity <= 0 || typeof body.expectedUpdatedAt !== 'string'
    || !Number.isFinite(Date.parse(body.expectedUpdatedAt)))) return teamFail('Refresh the fabric barcode before changing its length')
  if (body.action === 'split' && (!validFabricLength(body.length) || !Number.isInteger(body.copies) || body.copies < 1 || body.copies > 500)) return teamFail('Choose 1 to 500 pieces and a positive length')
  const { data, error } = await admin.rpc('manage_fabric_selling', {
    p_request: body, p_actor: session.name, p_role: operationsRpcRole(session), p_allowed_stores: allowed,
  })
  if (error) return teamFail(error.code === 'PGRST202' ? 'Fabric selling-length setup is not installed' : error.message, error.code === 'PGRST202' ? 503 : 409)
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
}
