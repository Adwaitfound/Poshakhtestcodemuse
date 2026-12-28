import { NextRequest, NextResponse } from 'next/server'
import { canApproveRequest, canUseTeamStore, isOfflineOperationsLead } from '@/lib/team-access'
import { logTeamActivity } from '@/lib/team-auth'
import { executeStockReceipt, hiddenRejectedStockDrafts, parseStockReceipt, stockReceiptSummary, type StockReceiptRequest } from '@/lib/stock-receipt'
import { isOfflineAdmin, missingTeamSetup, teamFail, teamRequestContext } from '@/lib/team-server'

export const dynamic = 'force-dynamic'

const FIELDS = 'id,kind,store_id,summary,requested_by,requested_member_id,requested_team_role,status,decided_by,decided_at,decision_note,created_at'

function productPhoto(productId: unknown, storeId: string): string | null {
  if (typeof productId !== 'string' || !productId.trim() || !['online', 'fc', 'br'].includes(storeId)) return null
  const query = new URLSearchParams({ image: productId })
  if (storeId === 'online') query.set('kind', 'fabric')
  else query.set('storeId', storeId)
  return `/api/fc/readymade?${query}`
}

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  const hiddenStock = request.nextUrl.searchParams.get('hiddenStock')
  if (hiddenStock !== null) {
    if (!['fc', 'br'].includes(hiddenStock)) return teamFail('Choose FC or BR')
    if (!canUseTeamStore(session, hiddenStock)) return teamFail('This store is not available to this account', 403)
    try {
      return NextResponse.json({ hiddenProductIds: await hiddenRejectedStockDrafts(admin, hiddenStock) },
        { headers: { 'Cache-Control': 'private, no-store' } })
    } catch (error) { return teamFail((error as Error).message, 503) }
  }
  if (isOfflineOperationsLead(session)) return teamFail('Approvals are not available to this account', 403)
  const editId = request.nextUrl.searchParams.get('id')
  if (editId) {
    if (!isOfflineAdmin(session)) return teamFail('Only the admin can edit a stock request', 403)
    const { data: item, error } = await admin.from('offline_approval_requests').select(`${FIELDS},payload`).eq('id', editId).maybeSingle()
    if (error) return teamFail(error.message, 502)
    if (!item) return teamFail('Request not found', 404)
    if (item.status !== 'pending') return teamFail('This request has already been decided. Refresh.', 409)
    const products: { id: string; name: string; imageUrl: string | null }[] = []
    for (let offset = 0; ; offset += 1000) {
      const query = item.store_id === 'online'
        ? admin.from('fabrics').select('id,name')
        : admin.from('fc_fabrics').select('id,name:data->>name').eq('store_id', item.store_id)
      const { data, error: productError } = await query.order('id').range(offset, offset + 999)
      if (productError) return teamFail('Could not load products for approval. Retry.', 502)
      products.push(...(data || []).map(product => ({ ...product, imageUrl: productPhoto(product.id, item.store_id) })))
      if (!data || data.length < 1000) break
    }
    return NextResponse.json({ receipt: item.payload, products }, { headers: { 'Cache-Control': 'no-store' } })
  }
  const status = request.nextUrl.searchParams.get('status') === 'all' ? null : 'pending'
  let query = admin.from('offline_approval_requests').select(`${FIELDS},product_id:payload->>productId`).order('created_at', { ascending: false }).limit(100)
  if (status) query = query.eq('status', status)
  if (!isOfflineAdmin(session) && !isOfflineOperationsLead(session)) {
    if (!session.teamMemberId) return teamFail('Approvals are for the admin and team accounts', 403)
    // The manager sees BR staff requests plus their own; staff only see their own requests.
    query = session.teamRole === 'manager'
      ? query.or(`and(store_id.eq.br,requested_team_role.eq.staff),requested_member_id.eq.${session.teamMemberId}`)
      : query.eq('requested_member_id', session.teamMemberId)
  }
  const { data, error } = await query
  if (missingTeamSetup(error)) return NextResponse.json({ ready: false, requests: [] })
  if (error) return teamFail(error.message, 502)
  const requests = (data || []).map(({ product_id, ...item }) => ({ ...item,
    ...(isOfflineAdmin(session) ? { imageUrl: productPhoto(product_id, item.store_id) } : {}),
    canDecide: item.status === 'pending' && canApproveRequest(session, item), canEdit: item.status === 'pending' && isOfflineAdmin(session) }))
  return NextResponse.json({ ready: true, requests }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  if (isOfflineOperationsLead(session)) return teamFail('Approvals are not available to this account', 403)
  const body = await request.json().catch(() => null)
  const id = typeof body?.id === 'string' ? body.id : ''
  const decision = body?.decision === 'approve' ? 'approved' : body?.decision === 'reject' ? 'rejected' : ''
  if (!id || !decision) return teamFail('Choose a request and approve or reject it')
  const note = typeof body.note === 'string' ? body.note.trim().slice(0, 300) : ''
  if (decision === 'rejected' && !note) return teamFail('Add a short reason for rejecting')

  const { data: item, error: loadError } = await admin.from('offline_approval_requests').select(`${FIELDS},payload,result`).eq('id', id).maybeSingle()
  if (loadError) return teamFail(loadError.message, 502)
  if (!item) return teamFail('Request not found', 404)
  if (!canApproveRequest(session, item)) return teamFail(item.store_id === 'br' && item.requested_team_role === 'staff' ? 'Only the BR manager or admin can decide this request' : 'Only the admin can decide this request', 403)
  if (item.status !== 'pending') return teamFail(`This request was already ${item.status} by ${item.decided_by || 'someone else'}`, 409)
  let receipt = item.payload as StockReceiptRequest
  let summary = item.summary
  const approvalResult = { ...(item.result || {}), ...(body.receipt !== undefined ? { submittedReceipt: item.result?.submittedReceipt || item.payload } : {}) }
  if (body.receipt !== undefined) {
    if (!isOfflineAdmin(session)) return teamFail('Only the admin can edit a stock request', 403)
    if (decision !== 'approved' || !body.receipt || typeof body.receipt !== 'object' || Array.isArray(body.receipt)) return teamFail('Provide corrected receipt details with approval')
    if (Object.keys(body.receipt).some(field => !['productId', 'quantity', 'size', 'variants', 'reference', 'invoiceId', 'unitCost'].includes(field))) return teamFail('The request identity and destination cannot be changed')
    const parsed = parseStockReceipt({ ...receipt, ...body.receipt, operationId: item.id, locationType: item.store_id }, true)
    if (!parsed.receipt) return teamFail(parsed.error || 'Invalid receipt', parsed.status)
    receipt = parsed.receipt
    // Product choices must belong to the request's original destination.
    const productQuery = item.store_id === 'online'
      ? admin.from('fabrics').select('id').eq('id', receipt.productId)
      : admin.from('fc_fabrics').select('id').eq('id', receipt.productId).eq('store_id', item.store_id)
    const { data: product, error: productError } = await productQuery.maybeSingle()
    if (productError) return teamFail('Could not verify the selected product', 502)
    if (!product) return teamFail('Choose a product at this stock location')
    summary = await stockReceiptSummary(admin, receipt)
  }

  // Claim the request first so two approvers can never add the same stock twice.
  const decidedAt = new Date().toISOString()
  const { data: claimed, error: claimError } = await admin.from('offline_approval_requests')
    .update({ status: decision, decided_by: session.name, decided_at: decidedAt, decision_note: note || null,
      ...(body.receipt !== undefined ? { payload: receipt, summary, result: approvalResult } : {}) })
    .eq('id', id).eq('status', 'pending').select('id')
  if (claimError) return teamFail(claimError.message, 502)
  if (!claimed?.length) return teamFail('Someone else decided this request first. Refresh.', 409)

  if (decision === 'rejected') {
    await logTeamActivity(admin, session, 'stock_receipt_rejected', { requestId: id, summary: item.summary, note })
    return NextResponse.json({ status: 'rejected' })
  }

  // The RPC requires admin rights for invoice-free receipts. The decision above
  // already limits the manager to approving BR staff requests.
  const role = isOfflineAdmin(session) || !receipt.invoiceId ? 'admin' : 'fc'
  const result = await executeStockReceipt(admin, receipt, `${item.requested_by} (approved by ${session.name})`, role)
  if (result.error) {
    const { error: resetError } = await admin.from('offline_approval_requests').update({ status: 'pending', decided_by: null, decided_at: null, decision_note: `Approval failed: ${result.error}`.slice(0, 300) }).eq('id', id)
    if (resetError) {
      console.error('Stock approval could not be returned to pending:', resetError.message)
      return teamFail(`${result.error}. Approval recovery failed; ask admin to reconcile request ${id} before retrying.`, 502)
    }
    return teamFail(result.error, result.status || 409)
  }
  const units = Array.isArray(result.units) ? result.units : []
  const { error: resultError } = await admin.from('offline_approval_requests').update({ result: { ...approvalResult, unitCount: units.length } }).eq('id', id)
  if (resultError) console.error('Stock approval result log failed:', resultError.message)
  await logTeamActivity(admin, session, 'stock_receipt_approved', { requestId: id, summary,
    ...(body.receipt !== undefined ? { submittedReceipt: item.payload, approvedReceipt: receipt } : {}) })
  return NextResponse.json({ status: 'approved', units })
}
