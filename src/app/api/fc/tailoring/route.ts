import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { canUseTeamStore, teamStoreLabel } from '@/lib/team-access'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, logTeamActivity } from '@/lib/team-auth'
import { normalizeTailoringOrder, tailoringQueueOrder, protectOfflineCosts, enrichTailoringReferences } from '../_server/tailoring-order'
import { loadCurrentCustomerNames, withCurrentCustomerNames } from '@/lib/offline-customer-names'
import { storeOfflineOrderMedia } from '@/lib/offline-order-media'
import { normalizePrices } from '@/lib/offline-service-prices'
import { withResolvedAddonNames } from '@/lib/offline-bill'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const roles = ['admin', 'owner', 'fc', 'staff', 'employee']
const validId = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200

export async function GET(request: NextRequest) {
  const raw = getSessionUser(request)
  if (!raw) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!roles.includes(raw.role.toLowerCase())) return NextResponse.json({ error: 'Tailoring management access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Tailoring service unavailable' }, { status: 503 })
  const live = await activeTeamSession(admin, raw)
  if (!live.session) return NextResponse.json({ error: live.error || 'Authentication required' }, { status: 401 })
  const orderId = request.nextUrl.searchParams.get('orderId')
  const storeId = request.nextUrl.searchParams.get('storeId')
  const linkedTo = request.nextUrl.searchParams.get('linkedTo')
  const headers = { 'Cache-Control': 'private, no-store' }
  if (linkedTo !== null) {
    if (!validId(linkedTo) || orderId !== null || storeId !== null) return NextResponse.json({ error: 'Choose one valid order ID' }, { status: 400 })
    // Bills linked to this one for a consolidated receipt: material source links,
    // the shared purchaseId (product bill + its separate tailoring bill), and the
    // shared customer-app order reference.
    const { data: base, error: baseError } = await admin.from('offline_orders').select('id,data,created_at').eq('id', linkedTo).maybeSingle()
    if (baseError) return NextResponse.json({ error: 'Could not load linked bills' }, { status: 503, headers })
    if (!base) return NextResponse.json({ error: 'Order not found' }, { status: 404, headers })
    const order = normalizeTailoringOrder(base)
    if (!canUseTeamStore(live.session, order.storeId)) return NextResponse.json({ error: 'This bill belongs to another store' }, { status: 403, headers })
    const sourceIds = [order.relatedProductOrderId, order.purchaseId,
      ...order.garments.flatMap((job: any) => [job.sourceOrderId, ...(job.materials || []).map((material: any) => material.sourceOrderId)])]
      .filter((id): id is string => typeof id === 'string' && validId(id) && id !== linkedTo)
    const purchaseIds = Array.from(new Set([linkedTo, order.purchaseId].filter((id): id is string => typeof id === 'string' && validId(id))))
    const empty = Promise.resolve({ data: [], error: null })
    const [sources, byRelated, byGarment, byPurchase, byAppRef] = await Promise.all([
      sourceIds.length ? admin.from('offline_orders').select('id,data,created_at').in('id', Array.from(new Set(sourceIds))) : empty,
      admin.from('offline_orders').select('id,data,created_at').eq('data->>relatedProductOrderId', linkedTo),
      admin.from('offline_orders').select('id,data,created_at').contains('data', { garments: [{ sourceOrderId: linkedTo }] }),
      admin.from('offline_orders').select('id,data,created_at').in('data->>purchaseId', purchaseIds),
      typeof order.appOrderRef === 'string' && validId(order.appOrderRef)
        ? admin.from('offline_orders').select('id,data,created_at').eq('data->>appOrderRef', order.appOrderRef) : empty,
    ])
    const failed = [sources, byRelated, byGarment, byPurchase, byAppRef].find(result => result.error)
    if (failed) return NextResponse.json({ error: 'Could not load linked bills' }, { status: 503, headers })
    const seen = new Set([linkedTo])
    const linked = [...(sources.data || []), ...(byRelated.data || []), ...(byGarment.data || []), ...(byPurchase.data || []), ...(byAppRef.data || [])]
      .filter(row => !seen.has(row.id) && seen.add(row.id))
      .map(row => normalizeTailoringOrder(row))
      .filter(other => other.status !== 'Cancelled' && other.appIntakeKind !== 'quote' && other.storeId === order.storeId
        && (!order.customerId || !other.customerId || other.customerId === order.customerId))
    // Manual picker candidates: bills for the same customer phone at this store
    // that were never linked (e.g. product bill one month, tailoring bill later).
    // Staff tick the ones to consolidate; nothing is merged automatically.
    const phoneDigits = String(order.phone || order.customerPhone || '').replace(/\D/g, '')
    const last10 = phoneDigits.length >= 10 ? phoneDigits.slice(-10) : ''
    let candidates: ReturnType<typeof normalizeTailoringOrder>[] = []
    if (last10) {
      const { data: samePhone, error: phoneError } = await admin.from('offline_orders')
        .select('id,data,created_at')
        .or(`data->>phone.ilike.%${last10}%,data->>customerPhone.ilike.%${last10}%`)
        .order('created_at', { ascending: false }).limit(50)
      if (phoneError) return NextResponse.json({ error: 'Could not load linked bills' }, { status: 503, headers })
      const linkedIds = new Set(linked.map(bill => bill.id))
      candidates = (samePhone || [])
        .filter(row => row.id !== linkedTo && !linkedIds.has(row.id))
        .map(row => normalizeTailoringOrder(row))
        .filter(other => other.status !== 'Cancelled' && other.appIntakeKind !== 'quote' && other.storeId === order.storeId
          && String(other.phone || other.customerPhone || '').replace(/\D/g, '').slice(-10) === last10)
    }
    // Add-on names: older bills may carry a charge with no ticked add-on
    // names. Resolve them from the saved price list so the printed bill
    // says what the add-on was, and send the list so the opened bill can
    // resolve its own lines the same way.
    const { data: priceRow } = await admin.from('offline_prices').select('data').eq('id', 'config').maybeSingle()
    const savedPrices = (priceRow?.data || {}) as Record<string, unknown>
    const addonPrices = Object.keys(savedPrices).length ? normalizePrices(savedPrices, {}) : normalizePrices({})
    return NextResponse.json(protectOfflineCosts({
      orders: linked.map(bill => withResolvedAddonNames(bill, addonPrices)),
      candidates: candidates.map(bill => withResolvedAddonNames(bill, addonPrices)),
      addonPrices,
    }, live.session), { headers })
  }
  if (orderId !== null) {
    if (!validId(orderId) || storeId !== null) return NextResponse.json({ error: 'Choose one valid order ID or store' }, { status: 400 })
    const { data, error } = await admin.from('offline_orders').select('id,data,created_at').eq('id', orderId).maybeSingle()
    if (error) return NextResponse.json({ error: 'Could not load tailoring order' }, { status: 503 })
    if (!data) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
    const order = normalizeTailoringOrder(data)
    if (!canUseTeamStore(live.session, order.storeId)) return NextResponse.json({ error: 'This bill belongs to another store' }, { status: 403 })
    const [enriched] = await enrichTailoringReferences(admin, [order], live.session)
    try {
      const customers = await loadCurrentCustomerNames(admin, [enriched])
      return NextResponse.json({ order: withCurrentCustomerNames([enriched], customers)[0] }, { headers })
    } catch (failure) {
      return NextResponse.json({ error: failure instanceof Error ? failure.message : 'Could not refresh linked customer names' }, { status: 503, headers })
    }
  }
  if (!['fc', 'br'].includes(storeId || '')) return NextResponse.json({ error: 'Choose FC or BR' }, { status: 400 })
  if (!canUseTeamStore(live.session, storeId)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  const orders = []
  for (let offset = 0; ; offset += 500) {
    let query = admin.from('offline_orders').select('id,list_data,created_at')
    query = storeId === 'fc' ? query.or('list_data->>storeId.eq.fc,list_data->>storeId.is.null') : query.eq('list_data->>storeId', storeId)
    const { data, error } = await query.order('created_at', { ascending: false }).order('id', { ascending: false }).range(offset, offset + 499)
    if (error) return NextResponse.json({ error: 'Could not load tailoring queue' }, { status: 503 })
    for (const row of data || []) {
      const order = tailoringQueueOrder({ id: row.id, data: row.list_data, created_at: row.created_at })
      if (order.billKind !== 'product' && order.garments.length && canUseTeamStore(live.session, order.storeId)) orders.push(order)
    }
    if (!data || data.length < 500) break
  }
  try {
    const customers = await loadCurrentCustomerNames(admin, orders)
    return NextResponse.json(protectOfflineCosts({ orders: withCurrentCustomerNames(orders, customers) }, live.session), { headers })
  } catch (failure) {
    return NextResponse.json({ error: failure instanceof Error ? failure.message : 'Could not refresh linked customer names' }, { status: 503, headers })
  }
}

export async function POST(request: NextRequest) {
  const raw = getSessionUser(request)
  if (!raw) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!roles.includes(raw.role.toLowerCase())) return NextResponse.json({ error: 'Tailoring management access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Tailoring service unavailable' }, { status: 503 })
  const { session, error: sessionError } = await activeTeamSession(admin, raw)
  if (!session) return NextResponse.json({ error: sessionError || 'Authentication required' }, { status: 401 })
  let body: any
  try {
    const rawBody = await request.text()
    if (Buffer.byteLength(rawBody, 'utf8') > 16 * 1024 * 1024) return NextResponse.json({ error: 'Request exceeds 16MB' }, { status: 413 })
    body = JSON.parse(rawBody)
  } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)
    || !validId(body.orderId) || !validId(body.jobId) || !uuid.test(body.requestId || '')
    || !['assign', 'send', 'receive', 'qc', 'ready', 'deliver', 'rework', 'reschedule_due_date'].includes(body.action)
    || !['string', 'number'].includes(typeof body.expectedRevision)) {
    return NextResponse.json({ error: 'Valid order, job, action, revision and request IDs required' }, { status: 400 })
  }
  if (body.action === 'reschedule_due_date') {
    const date = typeof body.dueDate === 'string' ? new Date(`${body.dueDate}T00:00:00.000Z`) : null
    if (!date || !/^\d{4}-\d{2}-\d{2}$/.test(body.dueDate)
      || Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== body.dueDate) {
      return NextResponse.json({ error: 'Enter a valid delivery date' }, { status: 400 })
    }
  }
  if ('tailorId' in body && body.tailorId != null && !uuid.test(body.tailorId)) return NextResponse.json({ error: 'Invalid tailor ID' }, { status: 400 })
  if ('tailorName' in body && (typeof body.tailorName !== 'string' || body.tailorName.length > 120)) return NextResponse.json({ error: 'Invalid tailor name' }, { status: 400 })
  if ('reason' in body && (typeof body.reason !== 'string' || body.reason.length > 1000)) return NextResponse.json({ error: 'Invalid reason' }, { status: 400 })
  if ('photos' in body && (!Array.isArray(body.photos) || body.photos.length > 4)) return NextResponse.json({ error: 'Invalid QC photo list' }, { status: 400 })
  const { data: saved, error: loadError } = await admin.from('offline_orders')
    .select('storeId:data->>storeId,appIntakeKind:data->>appIntakeKind').eq('id', body.orderId).maybeSingle()
  if (loadError) return NextResponse.json({ error: 'Could not verify order access' }, { status: 503 })
  if (!saved) return NextResponse.json({ error: 'Order not found' }, { status: 404 })
  if (saved.appIntakeKind === 'quote') return NextResponse.json({ error: 'This is an unpaid quote request. Confirm the quote and payment before starting production.' }, { status: 409 })
  if (!canUseTeamStore(session, saved.storeId || 'fc')) {
    return NextResponse.json({ error: `This bill belongs to ${teamStoreLabel(saved.storeId || 'fc')}` }, { status: 403 })
  }
  try {
    body = await storeOfflineOrderMedia(admin, body.orderId, body)
  } catch (error) {
    console.error('Could not store tailoring photos:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not store tailoring photos' }, { status: 503 })
  }
  const { data, error } = await admin.rpc('manage_offline_tailoring_job', {
    p_request: body, p_actor: session.name, p_role: session.role,
  })
  if (error) return NextResponse.json({
    error: error.code === 'PGRST202' ? 'Tailoring management setup is pending. No job was changed.' : error.message,
  }, { status: error.code === 'PGRST202' ? 503 : 409 })
  if (session.teamRole) await logTeamActivity(admin, session, `tailoring_${body.action}`, {
    orderId: body.orderId, jobId: body.jobId, requestId: body.requestId,
  })
  return NextResponse.json(protectOfflineCosts({ order: { ...data, id: body.orderId } }, session), { headers: { 'Cache-Control': 'private, no-store' } })
}
