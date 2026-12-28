import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { canManageOfflineOperations, canManageOperations, canUseTeamStore, isBrOnlyStaff, isOfflineOperationsLead, isScopedStoreAccount, isOperationsManager, operationsRpcRole, teamOfflineStores, teamStoreLabel } from '@/lib/team-access'
import { operationsView } from '@/lib/operations-data'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, logTeamActivity } from '@/lib/team-auth'
import { executeStockReceipt, parseStockReceipt, stockReceiptSummary } from '@/lib/stock-receipt'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin','owner','fc'].includes(session.role)) return NextResponse.json({ error: 'Stock entry access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  if(request.nextUrl.searchParams.get('history')==='true') {
    if (isBrOnlyStaff(session)) return NextResponse.json({ error: 'Cross-store operation history is not available to this account' }, { status: 403 })
    let query=admin.from('inventory_operations').select('id,request,result,performed_by,created_at').order('created_at',{ascending:false}).limit(100)
    if(session.role==='fc' && !isOperationsManager(session)) {
      query=query.or('result.cs.[{"location_type":"fc"}],result.cs.[{"location_type":"br"}]')
    }
    const {data,error}=await query
    if(error)return NextResponse.json({error:error.message},{status:503})
    return NextResponse.json(operationsView({operations:data || []}, session),{headers:{'Cache-Control':'private, no-store'}})
  }
  const { error } = await admin.from('inventory_operations').select('id').limit(0)
  if (error) return NextResponse.json({ ready: false, error: 'Universal stock migrations are pending. No stock entry was started.' }, { status: 503 })
  return NextResponse.json({ ready: true }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const rawSession = getSessionUser(request)
  if (!rawSession) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'staff', 'fc'].includes(rawSession.role)) return NextResponse.json({ error: 'Inventory access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const { session, error: sessionError } = await activeTeamSession(admin, rawSession)
  if (!session) return NextResponse.json({ error: sessionError }, { status: 401 })
  let body
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  if (body.locationType === 'franchise') return NextResponse.json({ error: 'Franchise operations have been retired. No stock was changed.' }, { status: 410 })
  if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body.operationId || '')) return NextResponse.json({ error: 'An operation ID is required' }, { status: 400 })
  if (body.action === 'set_fabric_stock') {
    if (!canManageOfflineOperations(session)) return NextResponse.json({ error: 'Manager access required' }, { status: 403 })
    if (!body.productId || !['fc', 'br'].includes(body.locationType) || typeof body.metres !== 'number' || !Number.isFinite(body.metres) || body.metres < 0 || typeof body.expectedMetres !== 'number' || !Number.isFinite(body.expectedMetres) || body.expectedMetres < 0) return NextResponse.json({ error: 'Product, store and valid metre quantities required' }, { status: 400 })
    if (!canUseTeamStore(session, body.locationType)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
    const { data, error } = await admin.rpc('set_branch_fabric_metres', { p_id: body.operationId, p_product_id: body.productId, p_location: body.locationType, p_expected: body.expectedMetres, p_metres: body.metres, p_actor: session.name, p_role: operationsRpcRole(session) })
    if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Fabric stock editing setup is pending. No stock was changed.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
    return NextResponse.json(operationsView(data, session))
  }
  if (body.action === 'remove_variation_stock') {
    if (!canManageOfflineOperations(session)) return NextResponse.json({ error: 'Manager access required' }, { status: 403 })
    if (typeof body.productId !== 'string' || !body.productId || !['fc', 'br'].includes(body.locationType)
      || typeof body.size !== 'string' || !body.size.trim()
      || !Number.isSafeInteger(body.quantity) || body.quantity <= 0
      || !Number.isSafeInteger(body.expectedQuantity) || body.expectedQuantity < 0) {
      return NextResponse.json({ error: 'Choose a variation, store, size and positive whole-piece quantity' }, { status: 400 })
    }
    if (!canUseTeamStore(session, body.locationType)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
    const { data, error } = await admin.rpc('remove_offline_variation_stock', { p_id: body.operationId, p_product_id: body.productId,
      p_location: body.locationType, p_size: body.size, p_expected: body.expectedQuantity, p_quantity: body.quantity, p_actor: session.name, p_role: operationsRpcRole(session) })
    if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Product variation setup is pending. No stock was changed.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
    return NextResponse.json(operationsView(data, session))
  }
  if (body.action === 'manual_adjust') {
    if (!canManageOperations(session)) return NextResponse.json({ error: 'Manager access required' }, { status: 403 })
    const quantity = Number(body.quantity)
    if (!body.productId || !Number.isFinite(quantity) || quantity === 0) return NextResponse.json({ error: 'Product and a non-zero quantity required' }, { status: 400 })
    const { data, error } = await admin.rpc('manual_inventory_adjustment', { p_id: body.operationId, p_product_id: body.productId, p_size: body.size || null, p_quantity: quantity, p_actor: session.name, p_role: operationsRpcRole(session) })
    if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Manual stock adjustment setup is pending. No stock was changed.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
    return NextResponse.json(operationsView({ operationId: body.operationId, units: data }, session))
  }
  if (body.action === 'add') {
    const parsed = parseStockReceipt(body, ['admin', 'owner'].includes(session.role))
    if (!parsed.receipt) return NextResponse.json({ error: parsed.error }, { status: parsed.status })
    const receipt = parsed.receipt
    if (isOfflineOperationsLead(session) && !receipt.reference?.trim()) {
      receipt.reference = 'Manager stock entry; no supplier or production reference provided'
    }
    if (isScopedStoreAccount(session) && !canUseTeamStore(session, receipt.locationType)) {
      return NextResponse.json({ error: 'This stock location is not available to this account' }, { status: 403 })
    }
    if (session.teamRole && !isOfflineOperationsLead(session)) {
      const managerReadymade = session.teamRole === 'manager' && receipt.locationType === 'online'
      if (!managerReadymade && !canUseTeamStore(session, receipt.locationType)) return NextResponse.json({ error: `This account can only add stock at ${teamStoreLabel(session.storeId)}` }, { status: 403 })
      // Team members cannot make their own stock additions saleable.
      if (session.teamRole === 'staff' || session.teamRole === 'manager') {
        const summary = await stockReceiptSummary(admin, receipt)
        const { error: pendingError } = await admin.from('offline_approval_requests').upsert({
          id: receipt.operationId, kind: 'stock_receipt', store_id: receipt.locationType, payload: receipt, summary,
          requested_by: session.name, requested_member_id: session.teamMemberId || null, requested_team_role: session.teamRole,
        }, { onConflict: 'id', ignoreDuplicates: true })
        if (pendingError) return NextResponse.json({ error: pendingError.message }, { status: 503 })
        const { data: pending } = await admin.from('offline_approval_requests').select('id,status,summary').eq('id', receipt.operationId).maybeSingle()
        await logTeamActivity(admin, session, 'stock_receipt_requested', { requestId: receipt.operationId, summary })
        return NextResponse.json({ operationId: receipt.operationId, pending: true, approval: pending || { id: receipt.operationId, status: 'pending', summary },
          message: `Sent for approval: ${summary}. Stock is added and labels print once ${receipt.locationType === 'br' && session.teamRole === 'staff' ? 'the manager or admin' : 'the admin'} approves.` })
      }
    }
    const result = await executeStockReceipt(admin, receipt, session.name, operationsRpcRole(session))
    if (result.error) return NextResponse.json({ error: result.error }, { status: result.status })
    if (session.teamRole) await logTeamActivity(admin, session, 'stock_receipt', { operationId: receipt.operationId, productId: receipt.productId })
    return NextResponse.json(operationsView({ operationId: receipt.operationId, units: result.units }, session))
  }
  if (!Array.isArray(body.barcodes) || !body.barcodes.length || body.barcodes.length > 500 || body.barcodes.some((barcode: unknown) => typeof barcode !== 'string' || !barcode.trim())) return NextResponse.json({ error: 'Provide 1 to 500 registered barcodes' }, { status: 400 })
  if (!['send', 'receive', 'return', 'inspect', 'deduct', 'rack_in', 'rack_out','correct_size'].includes(body.action)) return NextResponse.json({ error: 'Choose a supported stock operation. Sales require a bill.' }, { status: 400 })
  const { data: archivedUnits, error: archivedError } = await admin.from('inventory_units').select('barcode').in('barcode', body.barcodes).eq('location_type', 'franchise')
  if (archivedError) return NextResponse.json({ error: archivedError.message }, { status: 503 })
  if (archivedUnits?.length) return NextResponse.json({ error: 'Franchise stock is archived and cannot be changed.' }, { status: 410 })
  if (session.teamRole && !isOperationsManager(session)) {
    const { data: units, error: unitError } = await admin.from('inventory_units').select('barcode,location_type').in('barcode', body.barcodes)
    if (unitError) return NextResponse.json({ error: unitError.message }, { status: 503 })
    if ((units || []).some(unit => !canUseTeamStore(session, unit.location_type))) return NextResponse.json({ error: `This account can only move ${teamStoreLabel(session.storeId)} stock` }, { status: 403 })
    const destinations = isScopedStoreAccount(session) ? teamOfflineStores(session) || [] : ['fc', 'br', 'online']
    if (body.action === 'send' && !destinations.includes(body.locationType)) return NextResponse.json({ error: 'This destination is not available to this account' }, { status: 403 })
  }
  const { data, error } = await admin.rpc('universal_inventory_operation', {
    p_id: body.operationId, p_action: body.action, p_barcodes: body.barcodes,
    p_actor: session.name, p_role: operationsRpcRole(session), p_location: body.locationType || null,
    p_location_id: body.locationId || null, p_reason: body.reason || null,
    p_quantity: body.quantity ?? null, p_reference: body.reference || null,
    p_franchise_id: null,
    p_quantities: body.quantities || {},
  })
  if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Universal stock migration is not installed. No stock was changed.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
  return NextResponse.json(operationsView({ operationId: body.operationId, units: data }, session))
}