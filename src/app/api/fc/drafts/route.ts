import { NextRequest, NextResponse } from 'next/server'
import { teamRequestContext, teamFail, isOfflineAdmin } from '@/lib/team-server'
import { canUseTeamStore } from '@/lib/team-access'
import { canReadSharedDraft, checkoutDraftOwner, resolveCheckoutDraftOwner } from '../_server/checkout-draft'
import { validateMeasurementBook } from '@/lib/measurement-book'
import { storeOfflineOrderMedia } from '@/lib/offline-order-media'

export const dynamic = 'force-dynamic'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const storeId = request.nextUrl.searchParams.get('storeId') || ''
  const billKind = request.nextUrl.searchParams.get('billKind') || ''
  if (!['fc', 'br'].includes(storeId) || !['product', 'tailoring'].includes(billKind) || !canUseTeamStore(context.session!, storeId)) return teamFail('Choose an accessible store and bill type', 403)
  const id = request.nextUrl.searchParams.get('id')
  if (id && !uuid.test(id)) return teamFail('Invalid draft ID')
  const editOrderId = request.nextUrl.searchParams.get('editOrderId')
  if (editOrderId && (!uuid.test(editOrderId) || !isOfflineAdmin(context.session!))) return teamFail('Only administrators can reopen order-edit progress', 403)
  const query = context.admin!.from('offline_checkout_drafts')
    .select(id ? 'id,data,revision,updated_at,owner_key' : 'id,revision,updated_at,customerName:data->>customerName,jobCount:data->>jobCount')
    .eq('store_id', storeId).eq('bill_kind', billKind).is('completed_order_id', null)
  if (editOrderId) query.eq('owner_key', checkoutDraftOwner(context.session!)).eq('data->editing->>orderId', editOrderId)
  else query.is('data->editing', null)
  if (id) {
    const result = await query.eq('id', id).maybeSingle()
    if (result.error) return teamFail('Could not load draft. Please retry.', 503)
    if (!result.data) return teamFail('Draft not found or already billed', 404)
    if (!('owner_key' in result.data) || typeof result.data.owner_key !== 'string' || !('data' in result.data)) return teamFail('Saved draft is incomplete. Please retry.', 503)
    if (!canReadSharedDraft(context.session!, result.data.owner_key, result.data.data)) return teamFail('This draft contains private accounting fields. Ask an administrator to continue it.', 403)
    const { owner_key, ...draft } = result.data
    return NextResponse.json({ draft }, { headers: { 'Cache-Control': 'private, no-store' } })
  }
  const drafts: unknown[] = []
  for (let offset = 0; ; offset += 500) {
    const result = await query.order('updated_at', { ascending: false }).order('id').range(offset, offset + 499)
    if (result.error) return teamFail('Could not load saved drafts. Please retry.', 503)
    drafts.push(...result.data || [])
    if (!result.data || result.data.length < 500) break
  }
  return NextResponse.json({ drafts }, { headers: { 'Cache-Control': 'private, no-store' } })
}
export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  let body
  try {
    const raw = await request.text()
    if (Buffer.byteLength(raw) > 12 * 1024 * 1024) return teamFail('Draft exceeds 12MB. Remove extra photos.', 413)
    body = JSON.parse(raw)
  } catch { return teamFail('Invalid JSON') }
  if (!body || !uuid.test(body.id || '') || !uuid.test(body.requestId || '') || !Number.isInteger(body.expectedRevision)
    || body.expectedRevision < 0 || !['fc', 'br'].includes(body.storeId) || !['product', 'tailoring'].includes(body.billKind)
    || !canUseTeamStore(context.session!, body.storeId)) return teamFail('Invalid draft identity or store')
  const data = body.data
  if (data?.editing !== undefined) {
    if (!isOfflineAdmin(context.session!)) return teamFail('Only administrators can save order-edit progress', 403)
    const editing = data.editing
    if (!editing || !uuid.test(editing.orderId || '') || editing.orderId !== data.orderId
      || !Number.isSafeInteger(editing.expectedRevision) || editing.expectedRevision < 0
      || typeof editing.reason !== 'string' || editing.reason.length > 2000
      || typeof editing.preserveDiscount !== 'boolean') return teamFail('Invalid order-edit draft identity')
    const order = await context.admin!.from('offline_orders').select('data').eq('id', editing.orderId).maybeSingle()
    if (order.error) return teamFail('Could not verify the original order. Progress was not saved; please retry.', 503)
    if (!order.data || order.data.data.unifiedCheckout !== true || (order.data.data.storeId || 'fc') !== body.storeId
      || (order.data.data.billKind || 'product') !== body.billKind) return teamFail('Original order not found at this store', 404)
  }
  const textFields = ['customerName', 'customerId', 'phone', 'address', 'orderDate', 'advance', 'paymentMode', 'notes', 'expandedJob']
  const validJob = (job: { id?: unknown; type?: unknown; quantity?: unknown; serviceCharge?: unknown; addonCharges?: unknown; measurements?: unknown; addons?: unknown; designPhotos?: unknown; measurementPhotos?: unknown; measurementBook?: unknown }) =>
    job && uuid.test(String(job.id || '')) && typeof job.type === 'string'
    && typeof job.quantity === 'number' && Number.isFinite(job.quantity)
    && typeof job.serviceCharge === 'number' && Number.isFinite(job.serviceCharge)
    && typeof job.addonCharges === 'number' && Number.isFinite(job.addonCharges)
    && !!job.measurements && typeof job.measurements === 'object' && !Array.isArray(job.measurements)
    && Array.isArray(job.addons) && Array.isArray(job.designPhotos) && Array.isArray(job.measurementPhotos)
    && (job.measurementBook === undefined || validateMeasurementBook(job.measurementBook))
  if (!data || !Array.isArray(data.lines) || !Array.isArray(data.customerJobs) || data.lines.length > 100 || data.customerJobs.length > 50
    || !uuid.test(data.orderId || '') || textFields.some(field => typeof data[field] !== 'string')
    || !data.jobSections || typeof data.jobSections !== 'object' || Array.isArray(data.jobSections)
    || !data.discountSelection || typeof data.discountSelection !== 'object' || Array.isArray(data.discountSelection)
    || data.customerJobs.some((job: Parameters<typeof validJob>[0]) => !validJob(job))
    || data.lines.some((line: { id?: unknown; jobs?: unknown; barcodes?: unknown }) => !line || !uuid.test(String(line.id || '')) || !Array.isArray(line.jobs) || !Array.isArray(line.barcodes) || line.jobs.some(job => !validJob(job)))
    || ![0, 1, 2, 3].includes(data.step)
    || (data.productView !== undefined && (body.billKind !== 'product'
      || !['customer', 'products', 'review', 'payment'].includes(data.productView)
      || data.step !== (data.productView === 'customer' ? 0 : data.productView === 'products' ? 1 : 3)))
    || (body.billKind === 'tailoring' && data.lines.length)) return teamFail('Invalid draft details')
  const jobs = [...data.customerJobs, ...data.lines.flatMap((line: { jobs: Array<Parameters<typeof validJob>[0]> }) => line.jobs)]
  if (jobs.some(job => validateMeasurementBook(job.measurementBook) && job.measurementBook.version === 2)) {
    const advanced = await context.admin!.rpc('measurement_book_v2_ready')
    if (advanced.error || advanced.data !== true) return teamFail('Advanced drawing setup is not ready. Progress was not saved.', 503)
  }
  const access = await resolveCheckoutDraftOwner(context.admin!, context.session!, body.id, body.storeId, body.billKind, data.orderId, !!data.editing, body.expectedRevision === 0)
  if ('error' in access) return teamFail(access.error, access.status)
  // Photos/drawings must never be stored inline in the draft JSONB row: repeated
  // autosaves rewriting multi-MB rows saturated Supabase Disk-IO (30 Dec outage).
  // Externalize to Storage and keep only /api/fc/order-media/<id> references.
  let storedData: typeof data
  try { storedData = await storeOfflineOrderMedia(context.admin!, data.orderId, data) as typeof data }
  catch (error) { return teamFail(error instanceof Error ? error.message : 'Could not store draft photos', 503) }
  if (Buffer.byteLength(JSON.stringify(storedData)) > 1500 * 1024) return teamFail('Draft details are too large after photo storage. Remove extra drawing images.', 413)
  const result = await context.admin!.rpc('save_offline_checkout_draft', { p_request: { ...body, data: { ...storedData, jobCount: data.customerJobs.length + data.lines.reduce((sum: number, line: { jobs?: unknown[] }) => sum + (line.jobs?.length || 0), 0) } }, p_owner: access.owner })
  if (result.error) return teamFail(result.error.message, 409)
  return NextResponse.json(result.data, { headers: { 'Cache-Control': 'private, no-store' } })
}
export async function DELETE(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const params = request.nextUrl.searchParams
  const storeId = params.get('storeId') || '', billKind = params.get('billKind') || '', id = params.get('id') || ''
  if (!['fc', 'br'].includes(storeId) || !['product', 'tailoring'].includes(billKind) || !uuid.test(id)
    || !canUseTeamStore(context.session!, storeId)) return teamFail('Choose an accessible draft', 403)
  const found = await context.admin!.from('offline_checkout_drafts').select('owner_key,data')
    .eq('id', id).eq('store_id', storeId).eq('bill_kind', billKind).is('completed_order_id', null).maybeSingle()
  if (found.error) return teamFail('Could not check the draft. Please retry.', 503)
  if (!found.data) return teamFail('Draft not found or already billed', 404)
  const session = context.session!
  const mine = found.data.owner_key === checkoutDraftOwner(session)
  if (found.data.data?.editing ? !mine : !(mine || isOfflineAdmin(session) || session.teamRole === 'manager')) {
    return teamFail('Only the person who saved this draft, a manager or an administrator can delete it', 403)
  }
  const removed = await context.admin!.from('offline_checkout_drafts').delete()
    .eq('id', id).is('completed_order_id', null).select('id')
  if (removed.error) return teamFail('Could not delete the draft. Please retry.', 503)
  if (!removed.data?.length) return teamFail('Draft was billed or removed already', 409)
  return NextResponse.json({ ok: true }, { headers: { 'Cache-Control': 'private, no-store' } })
}
