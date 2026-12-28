import { NextRequest, NextResponse } from 'next/server'
import { teamFail, teamRequestContext, isOfflineAdmin } from '@/lib/team-server'
import { canUseTeamStore } from '@/lib/team-access'
import { validateOrderDate } from '@/lib/offline-order-dates'
import { tailorPayouts, type TailorRates } from '@/lib/tailor-payouts'
import { normalizeTailoringOrder } from '../_server/tailoring-order'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const setupPending = (code?: string) => ['PGRST205', '42P01'].includes(String(code))

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const admin = context.admin!
  const session = context.session!
  const tailorResult = await admin.from('offline_tailors').select('name').eq('active', true).order('name')
  if (tailorResult.error) return teamFail(setupPending(tailorResult.error.code) ? 'Tailor list setup is pending' : 'Could not load tailors', 503)
  const tailors = (tailorResult.data || []).map(row => row.name as string)
  if (!isOfflineAdmin(session)) return NextResponse.json({ tailors }, { headers })

  const [rateResult, priceResult] = await Promise.all([
    admin.from('offline_tailor_rates').select('tailor_name,service,cost'),
    admin.from('offline_prices').select('data').eq('id', 'config').maybeSingle(),
  ])
  if (rateResult.error || priceResult.error) return teamFail('Could not load tailor rates', 503)
  const rates: TailorRates = {}
  for (const row of rateResult.data || []) (rates[row.tailor_name] ||= {})[row.service] = Number(row.cost)
  const services = new Set(Object.keys(priceResult.data?.data || {}))
  for (const byService of Object.values(rates)) for (const service of Object.keys(byService)) services.add(service)
  const sorted = () => Array.from(services).sort((a, b) => a.localeCompare(b))

  const store = request.nextUrl.searchParams.get('storeId')
  if (!store) return NextResponse.json({ tailors, rates, services: sorted() }, { headers })
  if (!['fc', 'br'].includes(store) || !canUseTeamStore(session, store)) return teamFail('Choose an accessible store', 403)
  let start: string, end: string
  try {
    start = validateOrderDate(request.nextUrl.searchParams.get('start') || '')
    end = validateOrderDate(request.nextUrl.searchParams.get('end') || '')
    if (start > end) throw new Error('range')
  } catch { return teamFail('Choose a valid date range') }
  const overrides = new Map<string, number>()
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('offline_job_costs').select('order_id,job_id,unit_cost').order('order_id').order('job_id').range(offset, offset + 499)
    if (error) return teamFail('Could not load outfit tailor costs', 503)
    for (const row of data || []) overrides.set(`${row.order_id}:${row.job_id}`, Number(row.unit_cost))
    if (!data || data.length < 500) break
  }
  const serviceResult = await admin.from('offline_service_cost_rates').select('service,tailor_cost')
  if (serviceResult.error) return teamFail('Could not load outfit tailor costs', 503)
  const serviceRates: Record<string, number> = {}
  for (const row of serviceResult.data || []) if (row.tailor_cost !== null) serviceRates[row.service] = Number(row.tailor_cost)
  const orders = []
  for (let offset = 0; ; offset += 500) {
    let query = admin.from('offline_orders').select('id,list_data,created_at')
    query = store === 'fc' ? query.or('list_data->>storeId.eq.fc,list_data->>storeId.is.null') : query.eq('list_data->>storeId', store)
    const { data, error } = await query.order('id').range(offset, offset + 499)
    if (error) return teamFail('Could not load tailoring jobs', 503)
    for (const row of data || []) {
      const order = normalizeTailoringOrder({ id: row.id, data: row.list_data, created_at: row.created_at })
      for (const job of order.garments) if (job.type) services.add(job.type)
      orders.push(order)
    }
    if (!data || data.length < 500) break
  }
  return NextResponse.json({ tailors, rates, services: sorted(), payouts: tailorPayouts(orders, tailors, rates, start, end, { overrides, serviceRates }) }, { headers })
}

export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  if (!isOfflineAdmin(context.session!)) return teamFail('Only administrators can change tailors and rates', 403)
  let body: any
  try { body = await request.json() } catch { return teamFail('Invalid JSON') }
  const admin = context.admin!
  const actor = context.session!.name
  const name = typeof body?.tailorName === 'string' ? body.tailorName.trim() : ''
  if (!name || name.length > 120) return teamFail('Tailor name required')
  if (body.action === 'add') {
    const { error } = await admin.from('offline_tailors').upsert({ name, active: true, created_by: actor }, { onConflict: 'name' })
    if (error) return teamFail('Could not add tailor', 503)
  } else if (body.action === 'remove') {
    const { error } = await admin.from('offline_tailors').update({ active: false }).eq('name', name)
    if (error) return teamFail('Could not remove tailor', 503)
  } else if (body.action === 'rate') {
    const service = typeof body.service === 'string' ? body.service.trim() : ''
    if (!service || service.length > 120) return teamFail('Garment type required')
    if (body.cost === null) {
      const { error } = await admin.from('offline_tailor_rates').delete().eq('tailor_name', name).eq('service', service)
      if (error) return teamFail('Could not clear rate', 503)
    } else {
      if (typeof body.cost !== 'number' || !Number.isFinite(body.cost) || body.cost < 0 || body.cost >= 100000000) return teamFail('Enter a valid rate')
      const { error } = await admin.from('offline_tailor_rates')
        .upsert({ tailor_name: name, service, cost: body.cost, updated_by: actor, updated_at: new Date().toISOString() })
      if (error) return teamFail(error.code === '23503' ? 'Add this tailor first' : 'Could not save rate', error.code === '23503' ? 409 : 503)
    }
  } else return teamFail('Unknown action')
  return NextResponse.json({ ok: true }, { headers })
}
