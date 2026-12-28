import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { canManageOfflineOperations, canUseTeamStore, isOfflineOperationsLead, operationsRpcRole, teamStoreLabel } from '@/lib/team-access'
import { containsPrivateFinancials, retainPrivateFinancials } from '@/lib/operations-data'
import { protectOfflineCosts } from '../_server/tailoring-order'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, teamDiscountSelection } from '@/lib/team-auth'
import { storeOfflineOrderMedia } from '@/lib/offline-order-media'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const validOrderDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

export async function POST(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'fc', 'staff', 'employee'].includes(session.role)) return NextResponse.json({ error: 'Offline order access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Order service unavailable' }, { status: 503 })
  const { session: live, error: teamError } = await activeTeamSession(admin, session)
  if (!live) return NextResponse.json({ error: teamError }, { status: 401 })
  let body
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  if (!body || !['create', 'edit', 'workflow', 'cancel'].includes(body.action) || !body.orderId || !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body.requestId || '') || !body.updates || typeof body.updates !== 'object' || Array.isArray(body.updates)) return NextResponse.json({ error: 'Valid order action, ID and fields required' }, { status: 400 })
  if (isOfflineOperationsLead(live) && containsPrivateFinancials(body.updates)) return NextResponse.json({ error: 'Only administrators may change private accounting fields' }, { status: 403 })
  if (body.action === 'cancel' && !['admin', 'owner'].includes(live.role)) return NextResponse.json({ error: 'Only administrators can cancel bills' }, { status: 403 })
  if (body.action === 'edit' && !canManageOfflineOperations(live)) return NextResponse.json({ error: 'Only administrators and operations leads can edit saved orders' }, { status: 403 })
  if ('orderDate' in body.updates && !validOrderDate(body.updates.orderDate)) return NextResponse.json({ error: 'Order date must be a real YYYY-MM-DD date' }, { status: 400 })
  if ('orderDate' in body.updates && !['create', 'edit'].includes(body.action)) return NextResponse.json({ error: 'Use administrator correction to change the order date' }, { status: 403 })
  if (session.teamRole && body.action === 'create' && !canUseTeamStore(session, body.updates.storeId)) return NextResponse.json({ error: `This account can only bill at ${teamStoreLabel(session.storeId)}` }, { status: 403 })
  if (body.updates.unifiedCheckout !== undefined) return NextResponse.json({ error: 'Use the unified checkout to create or manage stock-first bills' }, { status: 409 })
  let previous: Record<string, unknown> = {}
  if (body.action !== 'create') {
    const { data: saved, error: loadError } = await admin.from('offline_orders').select('data,unifiedCheckout:data->unifiedCheckout,storeId:data->>storeId').eq('id', body.orderId).maybeSingle()
    if (loadError) return NextResponse.json({ error: loadError.message }, { status: 503 })
    if (!saved) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    if (session.teamRole && !canUseTeamStore(session, saved.storeId || 'fc')) return NextResponse.json({ error: `This account can only manage ${teamStoreLabel(session.storeId)} orders` }, { status: 403 })
    if (saved.unifiedCheckout === true) return NextResponse.json({ error: 'Open this bill in Bills & stitching to manage measurements, fulfillment, payment or cancellation' }, { status: 409 })
    previous = saved.data || {}
  }
  if (isOfflineOperationsLead(live) && ['create', 'edit'].includes(body.action)) {
    const readCost = async (fabricId: unknown): Promise<number> => {
      if (!fabricId) return 0
      const branch = await admin.from('fc_fabrics').select('id,data').eq('id', fabricId).maybeSingle()
      if (branch.error) throw new Error('Could not verify fabric accounting')
      if (branch.data) return Number(branch.data.data?.actualCostPerMeter ?? branch.data.data?.costPerMeter ?? 0)
      const online = await admin.from('fabrics').select('id,costPerMeter,actualCostPerMeter').eq('id', fabricId).maybeSingle()
      if (online.error || !online.data) throw new Error('The selected fabric accounting could not be verified')
      return Number(online.data.actualCostPerMeter ?? online.data.costPerMeter ?? 0)
    }
    try {
      if ('garments' in body.updates) {
        body.updates.garments = retainPrivateFinancials(previous.garments, body.updates.garments)
        const old = Array.isArray(previous.garments) ? previous.garments : []
        for (const garment of body.updates.garments) {
          const saved = old.find(item => item.id && item.id === garment.id
            || !item.id && item.type === garment.type && item.fabricId === garment.fabricId)
          if (!saved || saved.fabricId !== garment.fabricId) garment.fabricCostPerMeter = await readCost(garment.fabricId)
        }
      }
      if ('fabricId' in body.updates) body.updates.fabricCostPerMeter = previous.fabricId === body.updates.fabricId
        ? previous.fabricCostPerMeter ?? 0 : await readCost(body.updates.fabricId)
    } catch (error) {
      console.error('Offline order accounting validation failed:', error)
      return NextResponse.json({ error: 'Fabric accounting could not be preserved. Ask an administrator to review this order.' }, { status: 409 })
    }
  }
  if (body.action === 'cancel') {
    if (typeof body.updates.reason !== 'string' || !body.updates.reason.trim() || body.updates.stockReturned !== true || typeof body.updates.refundConfirmed !== 'boolean') return NextResponse.json({ error: 'Reason, stock return and refund confirmation required' }, { status: 400 })
    const { data, error } = await admin.rpc('cancel_offline_order', { p_request_id: body.requestId, p_order_id: body.orderId, p_expected: body.expectedRevision || null, p_reason: body.updates.reason, p_stock_returned: body.updates.stockReturned, p_refund_confirmed: body.updates.refundConfirmed, p_actor: live.name, p_role: operationsRpcRole(live) })
    if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Cancellation setup is pending. No order was changed.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
    return NextResponse.json(protectOfflineCosts({ order: { id: body.orderId, ...data } }, live))
  }
  if ('discountSelection' in body.updates) body.updates.discountSelection = teamDiscountSelection(body.updates.discountSelection, session)
  try {
    body.updates = await storeOfflineOrderMedia(admin, body.orderId, body.updates)
  } catch (error) {
    console.error('Could not store offline order photos:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not store order photos' }, { status: 503 })
  }
  const { data, error } = await admin.rpc('save_offline_order', { p_request_id: body.requestId, p_order_id: body.orderId, p_action: body.action, p_updates: body.updates, p_expected: body.expectedRevision || null, p_actor: live.name, p_role: operationsRpcRole(live) })
  if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Order editing setup is pending. No order was changed.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
  return NextResponse.json(protectOfflineCosts({ order: { id: body.orderId, ...data } }, live))
}