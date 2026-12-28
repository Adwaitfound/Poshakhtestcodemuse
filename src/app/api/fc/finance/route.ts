import { NextRequest, NextResponse } from 'next/server'
import { canUseTeamStore, offlineAccess } from '@/lib/team-access'
import { isOfflineAdmin, teamFail, teamRequestContext } from '@/lib/team-server'
import { PAYMENT_MODES } from '@/lib/offline-payment-finance'
import { indiaDate, validateOrderDate } from '@/lib/offline-order-dates'

export const dynamic = 'force-dynamic'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context
  if (!offlineAccess(session!).canViewStoreFinance) return teamFail('Finance access required', 403)
  const store = request.nextUrl.searchParams.get('storeId') || ''
  if (!['fc', 'br'].includes(store) || !canUseTeamStore(session!, store)) return teamFail('Choose an accessible store', 403)
  let start: string, end: string
  try {
    start = validateOrderDate(request.nextUrl.searchParams.get('start') || '')
    end = validateOrderDate(request.nextUrl.searchParams.get('end') || '')
    if (start > end) return teamFail('Start date must be on or before end date')
  } catch { return teamFail('Choose a valid collection date range') }
  const { data, error } = await admin!.rpc('offline_payment_finance_report', { p_store: store, p_start: start, p_end: end })
  if (error) return teamFail(['PGRST202', '42883'].includes(error.code) ? 'Install the payment finance migration before using this report' : error.message, 503)
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context
  if (!isOfflineAdmin(session!)) return teamFail('Only administrators can record finance confirmations', 403)
  let body
  try { body = await request.json() } catch { return teamFail('Invalid JSON') }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !uuid.test(body.requestId || '')) return teamFail('Valid request ID required')
  if (!['fc', 'br'].includes(body.storeId) || !canUseTeamStore(session!, body.storeId)) return teamFail('Choose an accessible store', 403)
  if (body.action === 'classify') {
    if (!PAYMENT_MODES.includes(body.paymentMode) || typeof body.orderId !== 'string' || !body.orderId || body.orderId.length > 200
      || !Number.isInteger(body.receiptIndex) || body.receiptIndex < 0 || typeof body.amount !== 'number' || !Number.isFinite(body.amount)
      || !(body.receivedAt === null || typeof body.receivedAt === 'string')) return teamFail('Valid receipt and verified payment mode required')
  } else if (body.action === 'settle') {
    if (!['UPI', 'Card', 'Bank Transfer'].includes(body.paymentMode) || typeof body.grossAmount !== 'number' || typeof body.bankAmount !== 'number'
      || !Number.isFinite(body.grossAmount) || !Number.isFinite(body.bankAmount) || body.grossAmount <= 0
      || body.bankAmount <= 0 || body.bankAmount > body.grossAmount || body.grossAmount >= 100000000
      || typeof body.reference !== 'string' || !body.reference.trim() || body.reference.length > 200
      || typeof body.notes !== 'string' || body.notes.length > 500) return teamFail('Valid settlement amounts and bank reference required')
    try { if (validateOrderDate(body.settledDate) > indiaDate()) return teamFail('Settlement date cannot be in the future') }
    catch { return teamFail('Valid settlement date required') }
  } else if (body.action === 'void') {
    if (!uuid.test(body.settlementId || '') || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 500) return teamFail('Settlement and reason required')
  } else return teamFail('Unknown finance action')
  const { data, error } = await admin!.rpc('manage_offline_payment_finance', { p_request: body, p_actor: session!.name, p_role: session!.role.toLowerCase() })
  if (error) return teamFail(['PGRST202', '42883'].includes(error.code) ? 'Install the payment finance migration before saving' : error.message, 409)
  return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
}
