import { NextRequest, NextResponse } from 'next/server'
import { teamFail, teamRequestContext, isOfflineAdmin } from '@/lib/team-server'
import { canUseTeamStore, isOfflineStoreLead } from '@/lib/team-access'
import { orderBusinessDate, validateOrderDate } from '@/lib/offline-order-dates'
import { allocateNetRevenue, knownCost, inventoryCost, onlineProductCost, profitSummary, type ProfitLine } from '@/lib/offline-profit'
import { normalizeTailoringOrder } from '../_server/tailoring-order'
import { rateFor, type TailorRates } from '@/lib/tailor-payouts'

export const dynamic = 'force-dynamic'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const tailoringOnly = request.nextUrl.searchParams.get('tailoring') === '1'
  const orderId = tailoringOnly ? request.nextUrl.searchParams.get('orderId') : null
  if (tailoringOnly && !isOfflineAdmin(context.session!)) return teamFail('Administrator access required', 403)
  if (!isOfflineAdmin(context.session!) && !isOfflineStoreLead(context.session)) return teamFail('Store finance access required', 403)
  const store = request.nextUrl.searchParams.get('storeId') || ''
  if (!['fc', 'br'].includes(store) || !canUseTeamStore(context.session!, store)) return teamFail('Choose an accessible store', 403)
  let start = '', end = ''
  if (!tailoringOnly) try {
    start = validateOrderDate(request.nextUrl.searchParams.get('start') || '')
    end = validateOrderDate(request.nextUrl.searchParams.get('end') || '')
    if (start > end) return teamFail('Choose a valid date range')
  } catch { return teamFail('Choose a valid date range') }
  const admin = context.admin!
  try {
    const allOverrides = async () => {
      const rows: { order_id: string; job_id: string; unit_cost: number; revision: number }[] = []
      for (let offset = 0; ; offset += 500) {
        const result = await admin.from('offline_job_costs').select('order_id,job_id,unit_cost,revision').order('order_id').order('job_id').range(offset, offset + 499)
        if (result.error) throw new Error(result.error.message)
        rows.push(...result.data || [])
        if (!result.data || result.data.length < 500) return rows
      }
    }
    const [rateResult, overrideResult, priceResult, tailorRateResult] = await Promise.all([
      admin.from('offline_service_cost_rates').select('*'),
      allOverrides(),
      admin.from('offline_prices').select('*').eq('id', 'config').maybeSingle(),
      admin.from('offline_tailor_rates').select('tailor_name,service,cost'),
    ])
    for (const result of [rateResult, priceResult]) if (result.error) throw new Error(result.error.message)
    const overrides = new Map(overrideResult.map(value => [`${value.order_id}:${value.job_id}`, value]))
    const tailorRates: TailorRates = {}
    for (const row of tailorRateResult.error ? [] : tailorRateResult.data || []) (tailorRates[row.tailor_name] ||= {})[row.service] = Number(row.cost)
    const prices = priceResult.data?.data || {}
    const services = new Map<string, { service: string; customerCharge: number | null; tailorCost: number | null; revision: number }>()
    for (const [service, config] of Object.entries(prices)) services.set(service, { service, customerCharge: knownCost(typeof config === 'object' && config ? (config as { basePrice?: number }).basePrice : config), tailorCost: null, revision: 0 })
    for (const rate of rateResult.data || []) services.set(rate.service, { service: rate.service, customerCharge: knownCost(prices[rate.service]?.basePrice ?? rate.customer_charge), tailorCost: knownCost(rate.tailor_cost), revision: rate.revision })
    const costCache = new Map<string, number | null>()
    const productCost = async (item: { stockId?: string; unitType?: string; costPrice?: number; costPerMeter?: number }) => {
      const fabric = ['fabric_roll', 'fabric_cut'].includes(item.unitType || '')
      const snapshot = knownCost(fabric ? item.costPerMeter : item.costPrice)
      if (snapshot !== null) return { cost: snapshot, source: 'Saved line cost' }
      if (!item.stockId) return { cost: null, source: 'Cost missing' }
      const key = `${item.stockId}:${fabric}`
      if (costCache.has(key)) return { cost: costCache.get(key)!, source: 'Current inventory cost' }
      const [prefix, ...rest] = item.stockId.split(':')
      const id = rest.join(':')
      let cost: number | null = null
      if (prefix === 'fc_fab') {
        const result = await admin.from('fc_fabrics').select('data').eq('id', id).maybeSingle()
        if (result.error) throw new Error(result.error.message)
        cost = inventoryCost(fabric ? result.data?.data?.costPerMeter : result.data?.data?.costPrice)
        if (cost === null && result.data?.data?.sourceFabricId) {
          const source = await admin.from('fabrics').select('type,costPerMeter,actualCostPerMeter,productionCostPerPiece').eq('id', result.data.data.sourceFabricId).maybeSingle()
          if (source.error) throw new Error(source.error.message)
          cost = onlineProductCost(source.data, fabric)
        }
      } else if (['online_outfit', 'online_fabric'].includes(prefix)) {
        const result = await admin.from('fabrics').select('type,costPerMeter,actualCostPerMeter,productionCostPerPiece').eq('id', id).maybeSingle()
        if (result.error) throw new Error(result.error.message)
        cost = onlineProductCost(result.data, fabric)
      }
      costCache.set(key, cost)
      return { cost, source: cost === null ? 'Cost missing' : 'Current inventory cost' }
    }
    const lines: (ProfitLine & { costRevision?: number })[] = []
    let excludedBills = 0
    let excludedRevenue = 0
    for (let offset = 0; ; offset += 500) {
      let query = admin.from('offline_orders').select('id,list_data,created_at')
      if (tailoringOnly) query = store === 'fc' ? query.or('list_data->>storeId.eq.fc,list_data->>storeId.is.null') : query.eq('list_data->>storeId', store)
      if (orderId) query = query.eq('id', orderId)
      const result = await query.order('id').range(offset, offset + 499)
      if (result.error) throw new Error(result.error.message)
      for (const row of result.data || []) {
        // list_data is the photo-free copy; reading full bills (100+ MB) timed this report out.
        const order = normalizeTailoringOrder({ id: row.id, data: row.list_data, created_at: row.created_at })
        if (tailoringOnly && (!order.garments.length || order.billKind === 'product' || order.appIntakeKind === 'quote')) continue
        for (const job of order.garments) if (typeof job.type === 'string' && job.type && !services.has(job.type)) services.set(job.type, { service: job.type, customerCharge: null, tailorCost: null, revision: 0 })
        if (order.storeId !== store) continue
        if (order.status === 'Cancelled') continue
        const day = tailoringOnly ? '' : orderBusinessDate(order)
        if (!tailoringOnly && (!day || day < start || day > end)) continue
        const billLines: (ProfitLine & { costRevision?: number })[] = []
        let itemIndex = 0
        for (const item of order.items || []) {
          const cost = tailoringOnly ? { cost: null, source: '' } : await productCost(item)
          billLines.push({ orderId: order.id, orderNumber: order.orderNumber, customerName: order.customerName,
            id: item.id || `legacy-item-${itemIndex++}`, type: 'product', name: item.itemName || 'Product', quantity: Number(item.qty), grossRevenue: Number(item.qty) * Number(item.price),
            unit: ['fabric_roll', 'fabric_cut'].includes(item.unitType) ? 'metres' : 'pieces',
            netRevenue: 0, unitCost: cost.cost, costSource: cost.source })
        }
        for (const job of order.garments) {
          const override = overrides.get(`${order.id}:${job.id}`)
          const rate = services.get(job.type)
          const tailorCost = knownCost(typeof job.tailorCost === 'number' ? job.tailorCost : job.tailorName ? rateFor(tailorRates, job.tailorName, job.type) : null)
          billLines.push({ orderId: order.id, orderNumber: order.orderNumber, customerName: order.customerName,
            id: job.id, type: 'tailoring', name: job.type, quantity: Number(job.quantity || 1),
            grossRevenue: Number(job.serviceCharge || 0) + Number(job.addonCharges || 0), netRevenue: 0,
            unitCost: knownCost(override?.unit_cost ?? tailorCost ?? rate?.tailorCost),
            costSource: override ? 'Order/job override' : tailorCost !== null ? `${job.tailorName} rate` : rate?.tailorCost != null ? 'Current service rate' : 'Cost missing',
            ...(tailoringOnly ? { tailorName: job.tailorName, tailoringStage: job.tailoringStage } : {}),
            costRevision: override?.revision || 0 })
        }
        const total = Number(order.totalBill ?? order.totalAmount ?? 0)
        const gross = billLines.reduce((sum, line) => sum + Math.round(line.grossRevenue * 100), 0)
        const expectedGross = Number(order.subtotal ?? order.discount?.subtotal ?? (total + Number(order.discountTotal ?? order.discount?.discountTotal ?? 0)))
        if (!billLines.length || gross !== Math.round(expectedGross * 100) || gross < Math.round(total * 100) || billLines.some(line => !line.name || !Number.isFinite(line.grossRevenue) || !Number.isFinite(line.quantity) || line.quantity <= 0)) { excludedBills++; excludedRevenue += total; continue }
        const allocated = allocateNetRevenue(billLines, total)
        if (tailoringOnly) lines.push(...allocated.filter(line => line.type === 'tailoring'))
        else lines.push(...allocated.map((line, index) => ({ ...line, costRevision: billLines[index].costRevision })))
      }
      if (!result.data || result.data.length < 500) break
    }
    return NextResponse.json({ lines, rates: Array.from(services.values()).sort((a, b) => a.service.localeCompare(b.service)), summaries: profitSummary(lines), excludedBills, excludedRevenue },
      { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (failure) { return teamFail(failure instanceof Error ? failure.message : 'Could not load profit report', 503) }
}
export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  if (!isOfflineAdmin(context.session!)) return teamFail('Only administrators can edit costs', 403)
  let body
  try { body = await request.json() } catch { return teamFail('Invalid JSON') }
  if (!body || !uuid.test(body.requestId || '') || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0) return teamFail('Request ID and current revision required')
  const validAmount = (value: unknown) => typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 100000000
  if (body.action === 'rate') {
    if (typeof body.service !== 'string' || !body.service.trim() || body.service.length > 120 || !validAmount(body.customerCharge)
      || !(body.tailorCost === null || validAmount(body.tailorCost))) return teamFail('Service, customer charge and valid optional tailor cost required')
  } else if (body.action === 'job') {
    if (!['fc', 'br'].includes(body.storeId) || !canUseTeamStore(context.session!, body.storeId)
      || typeof body.orderId !== 'string' || !body.orderId || !uuid.test(body.jobId || '') || !validAmount(body.tailorCost)) return teamFail('Order/job and valid tailor cost required')
  } else return teamFail('Unknown cost action')
  const result = await context.admin!.rpc('manage_offline_profit_cost', { p_request: body, p_actor: context.session!.name, p_role: context.session!.role.toLowerCase() })
  if (result.error) return teamFail(result.error.message, 409)
  return NextResponse.json(result.data, { headers: { 'Cache-Control': 'private, no-store' } })
}
