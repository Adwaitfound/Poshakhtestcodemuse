import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { canManageOfflineOperations, canUseTeamStore, isOfflineOperationsLead, operationsRpcRole, teamStoreLabel } from '@/lib/team-access'
import { containsPrivateFinancials } from '@/lib/operations-data'
import { protectOfflineCosts } from '../_server/tailoring-order'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, logTeamActivity, teamDiscountSelection } from '@/lib/team-auth'
import { validOfflineCustomerId } from '@/lib/offline-customer-id'
import { resolveCheckoutDraftOwner } from '../_server/checkout-draft'
import { validateMeasurementBook } from '@/lib/measurement-book'
import { storeCatalogueMediaForOrder, storeOfflineOrderMedia } from '@/lib/offline-order-media'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const validOrderDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(value) || value.startsWith('0000')) return false
  const date = new Date(`${value}T00:00:00.000Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}

async function submit(request: NextRequest, fulfillment: boolean) {
  const rawSession = getSessionUser(request)
  if (!rawSession) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'fc', 'staff', 'employee'].includes(rawSession.role)) {
    return NextResponse.json({ error: 'Offline checkout access required' }, { status: 403 })
  }
  if (!admin) return NextResponse.json({ error: 'Checkout service unavailable' }, { status: 503 })
  const { session, error: sessionError } = await activeTeamSession(admin, rawSession)
  if (!session) return NextResponse.json({ error: sessionError }, { status: 401 })
  if (Number(request.headers?.get('content-length') || 0) > 16 * 1024 * 1024) return NextResponse.json({ error: 'Checkout exceeds 16MB' }, { status: 413 })
  let body
  try {
    let raw: string
    if (request.body) {
      const reader = request.body.getReader()
      const chunks: Uint8Array[] = []
      let bytes = 0
      while (true) {
        const { done, value } = await reader.read()
        if (done) break
        bytes += value.byteLength
        if (bytes > 16 * 1024 * 1024) {
          await reader.cancel()
          return NextResponse.json({ error: 'Checkout exceeds 16MB' }, { status: 413 })
        }
        chunks.push(value)
      }
      raw = Buffer.concat(chunks).toString('utf8')
    } else {
      raw = await request.text()
      if (Buffer.byteLength(raw, 'utf8') > 16 * 1024 * 1024) return NextResponse.json({ error: 'Checkout exceeds 16MB' }, { status: 413 })
    }
    body = JSON.parse(raw)
  } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !uuid.test(body.requestId || '') || !uuid.test(body.orderId || '')) {
    return NextResponse.json({ error: 'Valid request and order UUIDs required' }, { status: 400 })
  }
  if (isOfflineOperationsLead(session) && containsPrivateFinancials(body)) return NextResponse.json({ error: 'Only administrators may change private accounting fields' }, { status: 403 })
  if (fulfillment && body.action === 'cancel' && !['admin', 'owner'].includes(session.role)) {
    return NextResponse.json({ error: 'Only administrators can cancel bills' }, { status: 403 })
  }
  if (!fulfillment && body.billKind !== undefined) {
    if (!['product', 'tailoring'].includes(body.billKind) || !validOfflineCustomerId(body.customerId)) {
      return NextResponse.json({ error: 'Separate bills require a bill kind and saved customer ID' }, { status: 400 })
    }
    const hasTailoringJobs = (Array.isArray(body.customerJobs) && body.customerJobs.length > 0)
      || (Array.isArray(body.items) && body.items.some((line: any) => line && Array.isArray(line.jobs) && line.jobs.length > 0))
    if (body.billKind === 'product' && hasTailoringJobs) {
      return NextResponse.json({ error: 'Product bills accept stock items only' }, { status: 400 })
    }
    if (body.billKind === 'tailoring' && body.items?.length) {
      return NextResponse.json({ error: 'Tailoring bills cannot contain stock items' }, { status: 400 })
    }
    if (body.relatedProductOrderId !== undefined && !uuid.test(body.relatedProductOrderId)) {
      return NextResponse.json({ error: 'Invalid related product order ID' }, { status: 400 })
    }
  }
  if (body.action === 'edit' && !canManageOfflineOperations(session) || body.action === 'correct_payment' && !['admin', 'owner'].includes(session.role)) {
    return NextResponse.json({ error: 'Only administrators can correct saved orders' }, { status: 403 })
  }
  if ('orderDate' in body && !validOrderDate(body.orderDate)) return NextResponse.json({ error: 'Order date must be a real YYYY-MM-DD date' }, { status: 400 })
  if ('address' in body && (typeof body.address !== 'string' || body.address.length > 1000)) return NextResponse.json({ error: 'Address must be a string of at most 1000 characters' }, { status: 400 })
  if (fulfillment && 'address' in body && body.action !== 'edit') return NextResponse.json({ error: 'Use administrator correction to change the customer address' }, { status: 403 })
  if (fulfillment && 'orderDate' in body && body.action !== 'edit') return NextResponse.json({ error: 'Use administrator correction to change the order date' }, { status: 403 })
  if (fulfillment ? !['string', 'number'].includes(typeof body.expectedRevision) || !['fulfillment', 'payment', 'job_payment', 'correct_payment', 'cancel', 'send_to_tailor', 'edit'].includes(body.action || 'fulfillment')
    : !['fc', 'br'].includes(body.storeId) || !Array.isArray(body.items) || !Array.isArray(body.customerJobs)
      || typeof body.advancePaid !== 'number' || !Number.isFinite(body.advancePaid)) {
    return NextResponse.json({ error: 'Invalid checkout fields' }, { status: 400 })
  }
  if (fulfillment && body.action === 'send_to_tailor' && !uuid.test(body.jobId || '')) return NextResponse.json({ error: 'Valid stitching job UUID required' }, { status: 400 })
  if (fulfillment && body.action === 'correct_payment' && (!Number.isSafeInteger(body.receiptIndex) || body.receiptIndex < 0
    || typeof body.reason !== 'string' || body.reason.trim().length < 3 || body.reason.length > 1000 || body.mistakeConfirmed !== true)) {
    return NextResponse.json({ error: 'Select a payment, enter a reason and confirm it was an incorrect entry, not a refund' }, { status: 400 })
  }
  if (fulfillment && body.action === 'edit' && body.customerId == null) body.customerId = ''
  if (fulfillment && body.action === 'edit' && (
    typeof body.reason !== 'string' || !body.reason.trim()
    || typeof body.customerName !== 'string' || !body.customerName.trim()
    || typeof body.phone !== 'string' || typeof body.customerId !== 'string'
    || ('notes' in body && (typeof body.notes !== 'string' || body.notes.length > 2000))
    || !Array.isArray(body.items) || !Array.isArray(body.garments)
    || !Array.isArray(body.physicallyReturnedLineIds) || typeof body.refundConfirmed !== 'boolean'
  )) return NextResponse.json({ error: 'Order correction requires customer, complete lines, reason and explicit return/refund decisions' }, { status: 400 })
  if (session.teamRole) {
    if (fulfillment) {
      const { data: saved, error: storeError } = await admin.from('offline_orders').select('storeId:data->>storeId').eq('id', body.orderId).maybeSingle()
      if (storeError) return NextResponse.json({ error: storeError.message }, { status: 503 })
      if (saved && !canUseTeamStore(session, saved.storeId)) return NextResponse.json({ error: 'This bill belongs to another store' }, { status: 403 })
    } else if (!canUseTeamStore(session, body.storeId)) {
      return NextResponse.json({ error: `This account can only bill at ${teamStoreLabel(session.storeId)}` }, { status: 403 })
    }
    if (fulfillment && ['edit', 'payment', 'job_payment', 'correct_payment', 'cancel', 'send_to_tailor'].includes(body.action)) {
      const { data: saved, error } = await admin.from('offline_orders').select('source:data->>source,kind:data->>appIntakeKind').eq('id', body.orderId).maybeSingle()
      if (error) return NextResponse.json({ error: 'Could not verify order source' }, { status: 503 })
      if (saved?.source === 'customer-app' && (body.action !== 'send_to_tailor' || saved.kind === 'quote')) {
        return NextResponse.json({ error: 'Manage customer app pricing, payments, refunds and quote approval through the online order. No store sale or payment was changed.' }, { status: 409 })
      }
    }
  }
  const jobs: unknown[] = [
    ...(Array.isArray(body.customerJobs) ? body.customerJobs : []),
    ...(Array.isArray(body.garments) ? body.garments : []),
    ...(Array.isArray(body.jobUpdates) ? body.jobUpdates : []),
    ...(Array.isArray(body.items) ? body.items.flatMap((line: { jobs?: unknown }) => Array.isArray(line?.jobs) ? line.jobs : []) : []),
  ]
  const books = jobs.filter((job): job is { measurementBook: unknown } =>
    !!job && typeof job === 'object' && 'measurementBook' in job).map(job => job.measurementBook)
  if (books.length) {
    if (books.some(book => !validateMeasurementBook(book))) return NextResponse.json({ error: 'Invalid or oversized measurement drawing' }, { status: 400 })
    const readiness = await admin.rpc('measurement_book_ready')
    if (readiness.error || readiness.data !== true) return NextResponse.json({ error: 'Editable drawing setup is not ready. No order was changed.' }, { status: 503 })
    if (books.some(book => typeof book === 'object' && book !== null && 'version' in book && book.version === 2)) {
      const advanced = await admin.rpc('measurement_book_v2_ready')
      if (advanced.error || advanced.data !== true) return NextResponse.json({ error: 'Advanced drawing setup is not ready. No order was changed.' }, { status: 503 })
    }
  }
  if ('discountSelection' in body) body.discountSelection = teamDiscountSelection(body.discountSelection, session)
  if (!fulfillment && (body.paymentMode === 'Mixed' || 'paymentParts' in body)) {
    const readiness = await admin.rpc('checkout_split_payment_ready')
    if (readiness.error || readiness.data !== true) return NextResponse.json({ error: 'Split payment setup is not ready. No bill was created.' }, { status: 503 })
  }
  if (fulfillment && body.action === 'job_payment') {
    if (!uuid.test(body.jobId || '') || typeof body.collectAmount !== 'number' || !Number.isFinite(body.collectAmount)
      || body.collectAmount < 0 || !['Cash', 'UPI', 'Card', 'Bank Transfer', 'Mixed'].includes(body.paymentMode)
      || (body.markDelivered !== undefined && typeof body.markDelivered !== 'boolean')
      || (body.customerTook !== undefined && typeof body.customerTook !== 'boolean')) {
      return NextResponse.json({ error: 'Select one tailoring job, a collect amount and a payment method' }, { status: 400 })
    }
    const readiness = await admin.rpc('job_payment_ready')
    if (readiness.error || readiness.data !== true) return NextResponse.json({ error: 'Per-job payment setup is pending. No order was changed.' }, { status: 503 })
  }
  if (fulfillment && ('paymentNow' in body || 'paymentParts' in body)) {
    const readiness = await admin.rpc('saved_order_split_payment_ready')
    if (readiness.error || readiness.data !== true) return NextResponse.json({ error: 'Saved-order payment setup is not ready. No order was changed.' }, { status: 503 })
  }
  delete body.draftOwner
  if (body.draftId !== undefined) {
    if (fulfillment || !uuid.test(body.draftId) || !Number.isInteger(body.draftRevision) || body.draftRevision < 1) return NextResponse.json({ error: 'Invalid saved draft' }, { status: 400 })
    if (!canUseTeamStore(session, body.storeId)) return NextResponse.json({ error: 'This draft belongs to another store' }, { status: 403 })
    const access = await resolveCheckoutDraftOwner(admin, session, body.draftId, body.storeId, body.billKind, body.orderId, false, false)
    // A draft deleted from Saved drafts while this bill was open must not block billing it.
    if ('error' in access && access.status === 404 && access.error === 'Draft not found or already billed') { delete body.draftId; delete body.draftRevision }
    else if ('error' in access) return NextResponse.json({ error: access.error }, { status: access.status })
    else body.draftOwner = access.owner
  }
  // The database validates the complete payload and snapshots authoritative stock in one transaction.
  const rpc = fulfillment ? body.action === 'edit' ? 'edit_unified_offline_order' : body.action === 'correct_payment' ? 'correct_unified_payment_entry' : body.action === 'send_to_tailor' ? 'update_unified_offline_order_dispatch' : 'update_unified_offline_order_quality' : 'unified_offline_checkout'
  try {
    const mediaPrepared = await storeOfflineOrderMedia(admin, body.orderId, body)
    if (!mediaPrepared || typeof mediaPrepared !== 'object' || Array.isArray(mediaPrepared)) {
      return NextResponse.json({ error: 'Could not prepare order photos' }, { status: 503 })
    }
    Object.assign(body, mediaPrepared)
    await storeCatalogueMediaForOrder(admin, body.orderId, body.items)
  } catch (error) {
    console.error('Could not store offline order photos:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not store order photos' }, { status: 503 })
  }
  const { data, error } = await admin.rpc(rpc, {
    p_request: body, p_actor: session.name, p_role: operationsRpcRole(session),
  })
  if (error) return NextResponse.json({
    error: error.code === 'PGRST202'
      ? body.action === 'edit' || body.action === 'correct_payment' ? 'Saved-order correction setup is pending. No order was changed.' : 'Unified checkout / tailor handover setup is pending. No order was changed.'
      : error.message,
  }, { status: error.code === 'PGRST202' ? 503 : 409 })
  if (!data || typeof data !== 'object') return NextResponse.json({ error: 'Checkout did not return a persisted order' }, { status: 503 })
  if (session.teamRole) await logTeamActivity(admin, session, fulfillment ? `bill_${body.action || 'fulfillment'}` : 'bill_created', { orderId: body.orderId, manualDiscount: !!(body.discountSelection as any)?.manual })
  return NextResponse.json(protectOfflineCosts({ order: { ...data, id: body.orderId } }, session), { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) { return submit(request, false) }
export async function PATCH(request: NextRequest) { return submit(request, true) }
