import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getTailorFloorUser, requireSameOrigin } from '../access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
}

export async function GET(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'staff'].includes(user.role)) return NextResponse.json({ error: 'Tailor Floor access required' }, { status: 403 })
  const admin = client()
  if (!admin) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 503 })
  const [catalog, setup, batches] = await Promise.all([
    admin.from('fabrics').select('id,name,type,imageUrl,parentFabricId,lengthRequiredPerOutfit,costPerMeter,actualCostPerMeter,stitchingCost,productionCostPerPiece,currentLength,stockBreakdown').in('type', ['outfit', 'fabric']).order('name').limit(1000),
    admin.from('tailor_inventory_settings').select('enabled_at').limit(1),
    admin.from('tailor_production_batches').select('*').eq('work_type', 'Cut').order('created_at', { ascending: false }).limit(200),
  ])
  if (catalog.error) return NextResponse.json({ error: catalog.error.message }, { status: 502 })
  if (setup.error && !['PGRST205', '42P01'].includes(setup.error.code)) return NextResponse.json({ error: setup.error.message }, { status: 502 })
  const workflowReady = !setup.error && Boolean(setup.data?.length)
  const result: Record<string, unknown> = { catalog: catalog.data, batches: batches.data || [], workflowReady }
  if (workflowReady && batches.error) return NextResponse.json({ error: batches.error.message }, { status: 502 })
  if (user.role === 'admin' && workflowReady && request.nextUrl.searchParams.get('operations') === 'true') {
    const [orders, events, reservations, myntraTasks] = await Promise.all([
      admin.from('tailor_order_links').select('*').eq('state', 'reserved').order('created_at', { ascending: true }).limit(100),
      admin.from('tailor_stock_events').select('*').order('created_at', { ascending: false }).limit(100),
      admin.from('tailor_order_reservations').select('*').limit(1000),
      admin.from('tailor_myntra_dispatch_queue').select('*').order('created_at', { ascending: false }).limit(1000),
    ])
    const queueMissing = myntraTasks.error && ['PGRST205', '42P01'].includes(myntraTasks.error.code)
    const error = orders.error || events.error || reservations.error || (!queueMissing && myntraTasks.error)
    if (error) return NextResponse.json({ error: error.message }, { status: 502 })
    result.orders = orders.data
    result.events = events.data
    result.reservations = reservations.data
    result.myntraTasks = myntraTasks.data || []
    result.myntraQueueReady = !myntraTasks.error
  }
  return NextResponse.json(result, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  const originDenied = requireSameOrigin(request)
  if (originDenied) return originDenied
  const body = await request.json().catch(() => null)
  if (user.role !== 'admin' && !(user.role === 'staff' && ['start-live', 'start-legacy', 'start-task-work'].includes(body?.action))) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  const admin = client()
  if (!admin) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 503 })
  if (!body || typeof body !== 'object') return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  if (body.action === 'recipe') {
    if (typeof body.productId !== 'string' || typeof body.fabricId !== 'string' || !Number.isFinite(body.metresPerPiece) || body.metresPerPiece <= 0 || !Number.isFinite(body.tailoringCost) || body.tailoringCost < 0) {
      return NextResponse.json({ error: 'Select an outfit, fabric, positive metres per outfit and valid tailoring cost' }, { status: 400 })
    }
    const { data: fabric, error: fabricError } = await admin.from('fabrics').select('id,costPerMeter,actualCostPerMeter').eq('id', body.fabricId).eq('type', 'fabric').maybeSingle()
    if (fabricError || !fabric) return NextResponse.json({ error: 'Fabric not found' }, { status: 400 })
    const productionCostPerPiece = body.metresPerPiece * Number(fabric.actualCostPerMeter || fabric.costPerMeter || 0) + body.tailoringCost
    const { data, error } = await admin.from('fabrics').update({ parentFabricId: body.fabricId, lengthRequiredPerOutfit: body.metresPerPiece, stitchingCost: body.tailoringCost, productionCostPerPiece, updatedAt: new Date().toISOString() }).eq('id', body.productId).eq('type', 'outfit').select('id').maybeSingle()
    if (error || !data) return NextResponse.json({ error: error?.message || 'Outfit not found' }, { status: 409 })
    return NextResponse.json({ ok: true })
  }
  let result
  if (body.action === 'dispatch') {
    if (typeof body.orderId !== 'string' || typeof body.requestId !== 'string' || !Array.isArray(body.lines) || !body.lines.length || body.lines.some((line: Record<string, unknown>) => !line || typeof line.productId !== 'string' || typeof line.size !== 'string' || !Number.isInteger(line.quantity) || Number(line.quantity) <= 0)) {
      return NextResponse.json({ error: 'Order ID, request ID and dispatch quantities are required' }, { status: 400 })
    }
    result = await admin.rpc('tailor_dispatch_order', { p_order_id: body.orderId, p_request_id: body.requestId, p_lines: body.lines, p_actor: user.name })
  } else if (body.action === 'approve-shopify-task') {
    if (typeof body.taskId !== 'string' || !body.taskId.trim() || !Number.isInteger(body.quantity) || body.quantity <= 0) return NextResponse.json({ error: 'Task ID and reviewed shortage quantity are required' }, { status: 400 })
    result = await admin.rpc('tailor_approve_order_task', { p_task_id: body.taskId, p_expected_quantity: body.quantity, p_actor: user.name })
  } else if (body.action === 'start-live') {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    if (typeof body.requestId !== 'string' || !uuid.test(body.requestId) || typeof body.tailor !== 'string' || !body.tailor.trim() || !Array.isArray(body.groups) || !body.groups.length || body.groups.length > 20) {
      return NextResponse.json({ error: 'Request ID, tailor, and production groups are required' }, { status: 400 })
    }
    const valid = body.groups.every((candidate: unknown) => {
      if (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)) return false
      const group = candidate as Record<string, unknown>
      if (typeof group.productId !== 'string' || !group.productId.trim()
        || typeof group.platform !== 'string' || !group.platform.trim()
        || typeof group.workType !== 'string' || !['Cut', 'Stitch', 'Both'].includes(group.workType)
        || !Array.isArray(group.selections) || !group.selections.length || group.selections.length > 100) return false
      if (group.workType !== 'Stitch' && (typeof group.actualFabricUsed !== 'number' || !Number.isFinite(group.actualFabricUsed) || group.actualFabricUsed <= 0)) return false
      if (group.pieceRate !== undefined && (typeof group.pieceRate !== 'number' || !Number.isFinite(group.pieceRate) || group.pieceRate < 0)) return false
      if (group.fabricId !== undefined && (typeof group.fabricId !== 'string' || !group.fabricId.trim())) return false
      const ids = new Set<string>()
      return group.selections.every((item: unknown) => {
        if (!item || typeof item !== 'object' || Array.isArray(item)) return false
        const selection = item as Record<string, unknown>
        if (typeof selection.taskId !== 'string' || !selection.taskId.trim() || ids.has(selection.taskId)
          || typeof selection.quantity !== 'number' || !Number.isInteger(selection.quantity) || selection.quantity <= 0) return false
        ids.add(selection.taskId)
        return true
      })
    })
    if (!valid) return NextResponse.json({ error: 'Each group needs valid tasks and measured metres for Cut or Both work' }, { status: 400 })
    result = await admin.rpc('tailor_start_live_manual_stock', { p_request_id: body.requestId, p_groups: body.groups, p_tailor: body.tailor.trim(), p_actor: user.name, p_role: user.role })
  } else if (body.action === 'start-task-work' || body.action === 'start-legacy') {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    const ids = new Set<string>()
    const valid = typeof body.requestId === 'string' && uuid.test(body.requestId) && typeof body.tailor === 'string' && body.tailor.trim()
      && Array.isArray(body.selections) && body.selections.length > 0 && body.selections.length <= 100
      && body.selections.every((selection: Record<string, unknown>) => {
        if (!selection || typeof selection.taskId !== 'string' || !selection.taskId.trim() || ids.has(selection.taskId) || !Number.isInteger(selection.quantity) || Number(selection.quantity) <= 0) return false
        ids.add(selection.taskId)
        return true
      })
    if (!valid) return NextResponse.json({ error: 'Request ID, tailor and selected tasks are required' }, { status: 400 })
    result = await admin.rpc('tailor_start_task_work', { p_request_id: body.requestId, p_selections: body.selections.map(({ taskId, quantity }: { taskId: string; quantity: number }) => ({ taskId, quantity })), p_tailor: body.tailor.trim(), p_actor: user.name, p_role: user.role })
  } else if (body.action === 'undo-live-start') {
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i
    if (typeof body.requestId !== 'string' || !uuid.test(body.requestId) || typeof body.taskId !== 'string' || !body.taskId.trim()
      || !Number.isFinite(body.returnedMetres) || body.returnedMetres < 0 || typeof body.reason !== 'string' || body.reason.trim().length < 3) {
      return NextResponse.json({ error: 'Request ID, Live task, returned metres and a reason are required' }, { status: 400 })
    }
    result = await admin.rpc('tailor_undo_live_start_manual_stock', { p_request_id: body.requestId, p_task_id: body.taskId, p_returned_metres: body.returnedMetres, p_reason: body.reason.trim(), p_actor: user.name })
  } else if (body.action === 'correct-shopify-task-product') {
    if (typeof body.taskId !== 'string' || !body.taskId.trim() || typeof body.productId !== 'string' || !body.productId.trim() || !Number.isInteger(body.quantity) || body.quantity <= 0) {
      return NextResponse.json({ error: 'Task ID, inventory outfit and reviewed shortage quantity are required' }, { status: 400 })
    }
    result = await admin.rpc('tailor_correct_order_task_product', { p_task_id: body.taskId, p_product_id: body.productId, p_expected_quantity: body.quantity, p_actor: user.name })
  } else if (body.action === 'myntra-task') {
    if (typeof body.taskId !== 'string' || !body.taskId.trim()) return NextResponse.json({ error: 'Myntra task ID is required' }, { status: 400 })
    result = await admin.rpc('tailor_dispatch_myntra_task', { p_task_id: body.taskId, p_actor: user.name })
  } else if (body.action === 'manage-task') {
    if (typeof body.taskId !== 'string' || !body.taskId.trim() || !['edit', 'delete'].includes(body.taskAction) || (body.taskAction === 'edit' && (!body.updates || typeof body.updates !== 'object' || Array.isArray(body.updates)))) {
      return NextResponse.json({ error: 'Task ID, valid task action and edits are required' }, { status: 400 })
    }
    result = await admin.rpc('tailor_manage_task', { p_task_id: body.taskId, p_action: body.taskAction, p_updates: body.taskAction === 'edit' ? body.updates : {}, p_actor: user.name })
  } else if (body.action === 'myntra-stock') {
    if (typeof body.requestId !== 'string' || typeof body.orderNumber !== 'string' || typeof body.productId !== 'string' || typeof body.size !== 'string' || !Number.isInteger(body.quantity) || body.quantity <= 0) {
      return NextResponse.json({ error: 'Myntra order number, product, size and quantity are required' }, { status: 400 })
    }
    result = await admin.rpc('tailor_manual_dispatch', { p_request_id: body.requestId, p_order_number: body.orderNumber, p_product_id: body.productId, p_size: body.size, p_quantity: body.quantity, p_actor: user.name })
  } else if (body.action === 'reverse') {
    if (typeof body.eventKey !== 'string' || typeof body.reason !== 'string' || !body.reason.trim()) return NextResponse.json({ error: 'Dispatch event and reason are required' }, { status: 400 })
    result = await admin.rpc('tailor_reverse_dispatch', { p_event_key: body.eventKey, p_actor: user.name, p_reason: body.reason })
  } else return NextResponse.json({ error: 'Unknown inventory action' }, { status: 400 })
  if (result.error) {
    const message = result.error.message || ''
    const needsRestore = ['PGRST202', '42501', '55000'].includes(result.error.code || '')
      || /readymade tailor floor has been retired|permission denied for (function|table)/i.test(message)
    return NextResponse.json({
      error: needsRestore
        ? 'Tailor Floor restore migration 20261031020000_restore_readymade_tailor_floor.sql must be applied before saving. No stock was changed.'
        : message,
    }, { status: needsRestore ? 503 : 409 })
  }
  return NextResponse.json({ ok: true, result: result.data })
}