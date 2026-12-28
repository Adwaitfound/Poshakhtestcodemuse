import { NextRequest, NextResponse } from 'next/server'
import { canUseTeamStore } from '@/lib/team-access'
import { isOfflineAdmin, missingTeamSetup, teamFail, teamRequestContext } from '@/lib/team-server'
import { knownCost } from '@/lib/offline-profit'
import { normalizeTailoringOrder } from '../_server/tailoring-order'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const readyStages = ['Received from tailor', 'QC', 'Ready', 'Delivered']
const fields = 'order_id,job_id,amount,paid_at,reference'

async function authorize(request: NextRequest) {
  const context = await teamRequestContext(request)
  const store = request.nextUrl.searchParams.get('storeId')
  if (context.response) return { error: context.response }
  if (!isOfflineAdmin(context.session!)) return { error: teamFail('Administrator access required', 403) }
  if ((store !== 'fc' && store !== 'br') || !canUseTeamStore(context.session, store)) return { error: teamFail('Choose an accessible store', 403) }
  return { admin: context.admin!, session: context.session!, store }
}

export async function GET(request: NextRequest) {
  const auth = await authorize(request)
  if (auth.error) return auth.error
  const orderId = request.nextUrl.searchParams.get('orderId')
  const payments = []
  for (let offset = 0; ; offset += 500) {
    let query = auth.admin.from('offline_tailor_job_payments').select(fields).eq('store_id', auth.store)
    if (orderId) query = query.eq('order_id', orderId)
    const { data, error } = await query.order('order_id').order('job_id').range(offset, offset + 499)
    if (error) return teamFail(missingTeamSetup(error) ? 'Payment tracking setup is pending. No payment status can be confirmed yet.' : 'Could not load paid status.', 503)
    payments.push(...data)
    if (data.length < 500) return NextResponse.json({ payments }, { headers })
  }
}

export async function POST(request: NextRequest) {
  const auth = await authorize(request)
  if (auth.error) return auth.error
  let body
  try { body = await request.json() } catch { return teamFail('Invalid JSON') }
  const { orderId, jobId, reference, amount } = body || {}
  if (typeof orderId !== 'string' || !orderId || orderId.length > 200 || typeof jobId !== 'string' || !uuid.test(jobId)
    || typeof reference !== 'string' || !reference.trim() || reference.trim().length > 120 || typeof amount !== 'number' || knownCost(amount) === null) {
    return teamFail('Choose an outfit and enter a payment reference.')
  }
  const { data: row, error: orderError } = await auth.admin.from('offline_orders').select('id,list_data,created_at').eq('id', orderId).maybeSingle()
  if (orderError) return teamFail('Could not verify the tailoring order.', 503)
  if (!row) return teamFail('Order not found.', 404)
  const order = normalizeTailoringOrder({ id: row.id, data: row.list_data, created_at: row.created_at })
  if (order.storeId !== auth.store) return teamFail('Order belongs to another store.', 403)
  const job = order.garments.find((entry: { id: string }) => entry.id === jobId)
  const quantity = Number(job?.quantity ?? 1)
  if (order.status === 'Cancelled' || order.appIntakeKind === 'quote' || order.billKind === 'product'
    || !job?.tailorName?.trim() || !readyStages.includes(job.tailoringStage) || !Number.isSafeInteger(quantity) || quantity <= 0) {
    return teamFail('Only outfits received back from an assigned tailor can be marked paid.', 409)
  }
  const [override, rates, service] = await Promise.all([
    auth.admin.from('offline_job_costs').select('unit_cost').eq('order_id', orderId).eq('job_id', jobId).maybeSingle(),
    auth.admin.from('offline_tailor_rates').select('service,cost').eq('tailor_name', job.tailorName),
    auth.admin.from('offline_service_cost_rates').select('tailor_cost').eq('service', job.type).maybeSingle(),
  ])
  if (override.error || rates.error || service.error) return teamFail('Could not verify the tailor cost.', 503)
  const rate = rates.data.find(row => row.service.toLowerCase() === String(job.type).toLowerCase())
  const cost = knownCost(override.data?.unit_cost) ?? knownCost(typeof job.tailorCost === 'number' ? job.tailorCost : rate?.cost) ?? knownCost(service.data?.tailor_cost)
  if (cost === null || Math.round(cost * quantity * 100) !== Math.round(amount * 100)) return teamFail('The tailor cost is missing or changed. Refresh the order and review it.', 409)
  const { data: payment, error } = await auth.admin.from('offline_tailor_job_payments').insert({
    store_id: auth.store, order_id: orderId, job_id: jobId, tailor_name: job.tailorName,
    quantity, amount: Math.round(cost * quantity * 100) / 100, reference: reference.trim(), recorded_by: auth.session.name,
  }).select(fields).single()
  if (error) return teamFail(error.code === '23505' ? 'This outfit is already marked paid. Refresh the order.' : missingTeamSetup(error) ? 'Payment tracking setup is pending.' : 'Payment could not be recorded.', error.code === '23505' ? 409 : 503)
  return NextResponse.json({ payment }, { headers })
}
