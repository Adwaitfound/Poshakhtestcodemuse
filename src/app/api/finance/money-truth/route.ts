import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { summariseMyntraCAMethod } from '@/lib/myntra-settlement'
import { getSessionUser } from '@/lib/server-auth'
import { indiaDate } from '@/lib/offline-order-dates'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const db = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

const n = (v: unknown) => {
  const x = Number(String(v ?? '').replace(/[^0-9.\-]/g, ''))
  return Number.isFinite(x) ? x : 0
}
const r2 = (v: number) => Math.round(v * 100) / 100
const dayMs = 86400_000

function channelOf(platform: unknown, source: unknown): string {
  const s = `${platform || ''} ${source || ''}`.toLowerCase()
  if (s.includes('myntra')) return 'Myntra'
  if (s.includes('amazon')) return 'Amazon'
  if (s.includes('flipkart')) return 'Flipkart'
  if (s.includes('ajio')) return 'AJIO'
  if (s.includes('nykaa')) return 'Nykaa'
  if (s.includes('row') || s.includes('ukposhakh') || s.includes('international')) return 'ROW / International'
  if (s.includes('shopify') || s.includes('shopdeck') || s.includes('shiprocket') || s.includes('d2c')) return 'D2C Website'
  if (s.includes('fc') || s.includes('baner') || s.includes('store') || s.includes('offline')) return 'Offline / Other'
  return 'Other Online'
}

function predictedMargin(name: unknown): number {
  const s = String(name || '').toLowerCase()
  if (/custom|tailor|bespoke|stitch/.test(s)) return 0.70
  if (/saree|dress|midi|maxi|gown|set|co-?ord|kurti|kurta|top|blouse|shirt|tunic|kaftan/.test(s)) return 0.65
  if (/fabric|meter|metre|cotton|silk|linen|chanderi|mulmul/.test(s)) return 0.60
  return 0.65
}
function predictCost(name: unknown, revenue: number) {
  const margin = predictedMargin(name)
  return { margin, cost: Math.max(0, revenue * (1 - margin)), low: Math.max(0, revenue * 0.30), high: Math.max(0, revenue * 0.40) }
}

type Agg = {
  channel: string; orders: number; units: number; revenue: number; knownCost: number
  costedOrders: number; missingCostOrders: number; returns: number; returnRevenue: number
  discounts: number; shipping: number; adsAllocated: number
  settlementGross: number; settlementNet: number; settlementFees: number; settlementRows: number
  predictedCost: number; predictedOrders: number
}
const newAgg = (channel: string): Agg => ({
  channel, orders: 0, units: 0, revenue: 0, knownCost: 0, costedOrders: 0,
  missingCostOrders: 0, returns: 0, returnRevenue: 0, discounts: 0, shipping: 0, adsAllocated: 0,
  settlementGross: 0, settlementNet: 0, settlementFees: 0, settlementRows: 0,
  predictedCost: 0, predictedOrders: 0,
})

async function pageAll<T>(build: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>, cap = 10000): Promise<T[]> {
  const out: T[] = []
  for (let from = 0; from < cap; from += 1000) {
    const { data, error } = await build(from, Math.min(from + 999, cap - 1))
    if (error) throw new Error(error.message)
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return out
}

const cache = new Map<string, { at: number; body: string }>()

// Myntra PnL from the CA folder (Jrt Jain - Poshakh Data), seller 78409,
// orders received Aug–Nov 2026. Filled in 29 Dec 2026 from the four
// PnLReport_78409 workbooks. Replace with imported settlement rows once the
// marketplace_settlements migration is run and files are imported.
const MYNTRA_PNL_CA = [
  { month: '2026-08', label: 'Aug 2026', gross: 114539.00, returns: -40009.00, netSales: 74530.00, expenses: -13720.81, projected: 60809.19, settled: 22419.85, unsettled: 38389.34 },
  { month: '2026-09', label: 'Sep 2026', gross: 114539.00, returns: -59881.00, netSales: 54658.00, expenses: -17772.65, projected: 36885.35, settled: 30353.53, unsettled: 6531.81 },
  { month: '2026-10', label: 'Oct 2026', gross: 194308.35, returns: -99752.45, netSales: 94555.90, expenses: -28768.74, projected: 65787.16, settled: 0, unsettled: 65787.16 },
  { month: '2026-11', label: 'Nov 2026', gross: 201014.40, returns: -91082.35, netSales: 109932.05, expenses: -28401.51, projected: 81530.54, settled: 89288.50, unsettled: -7757.95 },
]
// Actual MYNTRA DESIGNS NEFT credits in the IDFC POSHAKH CLOTHING statement
// (account ending 7263), verified 29 Dec 2026 from statements to 30 Nov and
// 25 Dec 2026. Bank month is credit date, PnL month is order month, so
// month rows will not match one-to-one; totals are the reconciliation.
const MYNTRA_BANK_IDFC = [
  { month: '2026-08', label: 'Aug 2026', credits: 0, count: 0 },
  { month: '2026-09', label: 'Sep 2026', credits: 16275.90, count: 5 },
  { month: '2026-10', label: 'Oct 2026', credits: 0, count: 0 },
  { month: '2026-11', label: 'Nov 2026', credits: 14101.01, count: 7 },
  { month: '2026-12', label: 'Dec 2026 (to 24th)', credits: 23286.78, count: 11 },
]

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner'].includes(session.role)) return NextResponse.json({ error: 'Administrator access required' }, { status: 403 })
  if (!db) return NextResponse.json({ error: 'Money Truth service unavailable' }, { status: 503 })

  const daysParam = Number(request.nextUrl.searchParams.get('days') || 30)
  const days = [7, 30, 90].includes(daysParam) ? daysParam : 30
  const fresh = request.nextUrl.searchParams.get('fresh') === '1'
  const cacheKey = `days=${days}`
  const hit = cache.get(cacheKey)
  if (!fresh && hit && Date.now() - hit.at < 5 * 60_000) {
    return new NextResponse(hit.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60', 'X-Poshakh-Cache': 'hit' } })
  }

  const today = indiaDate()
  const fromDate = indiaDate(new Date(Date.now() - (days - 1) * dayMs))
  const fromTs = `${fromDate}T00:00:00+05:30`
  const warnings: string[] = []

  // ── Online orders ──────────────────────────────────────────────────────────
  const orderCols = 'id,orderNumber,createdAt,orderDate,platform,source,status,quantity,outfitName,size,finalSellingPrice,orderTotal,discount,fabricCost,stitchingCost,productionCostPerPiece,acquisitionCost,codCharge,shippingCost,deliveryCost,otherExpenses,paymentMethod,codRemittanceDate,returnedAt,items,customerName'
  let orders: any[] = []
  try {
    orders = await pageAll((f, t) => db.from('production_orders').select(orderCols)
      .or(`and(createdAt.gte.${fromTs}),and(createdAt.is.null,orderDate.gte.${fromDate})`)
      .order('created_at', { ascending: false, nullsFirst: false }).range(f, t))
  } catch (e) {
    warnings.push(`Online orders could not be loaded: ${e instanceof Error ? e.message : 'unknown error'}`)
  }

  // ── Offline bills + barcode cost ───────────────────────────────────────────
  let bills: any[] = []
  const billCost = new Map<string, { cost: number; pieces: number; uncosted: number }>()
  try {
    bills = await pageAll((f, t) => db.from('offline_orders').select('id,data,list_data,created_at')
      .gte('created_at', fromTs).order('created_at', { ascending: false }).range(f, t), 5000)
    const billIds = bills.map(b => b.id)
    const events: any[] = []
    for (let i = 0; i < billIds.length; i += 200) {
      const { data, error } = await db.from('inventory_events')
        .select('reference_id,inventory_unit_id,quantity_delta')
        .eq('reference_type', 'offline_bill').in('reference_id', billIds.slice(i, i + 200))
        .in('event_type', ['sold', 'quantity_adjustment'])
      if (error) throw new Error(error.message)
      events.push(...(data || []))
    }
    const unitIds = Array.from(new Set(events.map(e => e.inventory_unit_id).filter(Boolean)))
    const units = new Map<string, any>()
    for (let i = 0; i < unitIds.length; i += 200) {
      const { data, error } = await db.from('inventory_units').select('id,unit_cost,cost_status').in('id', unitIds.slice(i, i + 200))
      if (error) throw new Error(error.message)
      for (const u of data || []) units.set(u.id, u)
    }
    for (const e of events) {
      const cur = billCost.get(e.reference_id) || { cost: 0, pieces: 0, uncosted: 0 }
      const qty = Math.abs(n(e.quantity_delta)) || 1
      const unit = units.get(e.inventory_unit_id)
      cur.pieces += qty
      if (unit?.cost_status === 'set' && unit.unit_cost !== null) cur.cost += n(unit.unit_cost) * qty
      else cur.uncosted += qty
      billCost.set(e.reference_id, cur)
    }
  } catch (e) {
    warnings.push(`Offline bills/costs could not be fully loaded: ${e instanceof Error ? e.message : 'unknown error'}`)
  }

  // ── Meta ad spend for the period (allocated to D2C) ───────────────────────
  let metaSpend = 0
  let metaSpendKnown = false
  try {
    const token = (process.env.META_ACCESS_TOKEN || '').trim()
    const accounts = Array.from(new Set((process.env.META_AD_ACCOUNT_IDS || process.env.META_AD_ACCOUNT_ID || '').split(',').map(s => s.trim()).filter(Boolean)))
    const version = (process.env.META_API_VERSION || 'v20.0').trim()
    if (token && accounts.length) {
      const range = encodeURIComponent(JSON.stringify({ since: fromDate, until: today }))
      const totals = await Promise.all(accounts.map(async account => {
        const res = await fetch(`https://graph.facebook.com/${version}/${account}/insights?fields=spend&time_range=${range}&level=account&limit=1&access_token=${encodeURIComponent(token)}`, { signal: AbortSignal.timeout(15000) })
        const json: any = await res.json()
        if (!res.ok || json.error) throw new Error('Meta spend unavailable')
        return (json.data || []).reduce((s: number, row: any) => s + n(row.spend), 0)
      }))
      metaSpend = totals.reduce((s, v) => s + v, 0)
      metaSpendKnown = true
    } else {
      warnings.push('Meta ad spend is not configured in this environment, so D2C contribution excludes ads.')
    }
  } catch {
    warnings.push('Meta ad spend could not be fetched, so D2C contribution excludes ads for this view.')
  }

  // ── Channel P&L + SKU contribution + settlement ageing ────────────────────
  const channels = new Map<string, Agg>()
  const skus = new Map<string, { name: string; channel: string; units: number; revenue: number; knownCost: number; predictedCost: number; missingCostUnits: number; returns: number }>()
  const customerMap = new Map<string, { name: string; channel: string; orders: number; revenue: number; last: string }>()
  const staffMap = new Map<string, { name: string; store: string; bills: number; revenue: number; balancePending: number; discounts: number }>()
  const contentMap = new Map<string, { source: string; orders: number; revenue: number }>()
  const ageing = [
    { bucket: '0–7 days', orders: 0, amount: 0 },
    { bucket: '8–15 days', orders: 0, amount: 0 },
    { bucket: '16–30 days', orders: 0, amount: 0 },
    { bucket: '30+ days', orders: 0, amount: 0 },
  ]
  const ageBucket = (dateStr: string) => {
    const age = Math.floor((Date.parse(today) - Date.parse(dateStr.slice(0, 10))) / dayMs)
    return age <= 7 ? 0 : age <= 15 ? 1 : age <= 30 ? 2 : 3
  }
  let settlementProxyOrders = 0

  for (const o of orders) {
    const status = String(o.status || '').toLowerCase()
    if (status.includes('cancel')) continue
    const channel = channelOf(o.platform, o.source)
    const agg = channels.get(channel) || newAgg(channel)
    channels.set(channel, agg)
    const revenue = (n(o.finalSellingPrice) || n(o.orderTotal)) - n(o.discount)
    const qty = Math.max(1, Math.round(n(o.quantity) || 1))
    const fabric = n(o.fabricCost); const stitch = n(o.stitchingCost)
    const production = fabric === 0 && stitch === 0 ? n(o.productionCostPerPiece) * qty : 0
    const productCost = fabric + stitch + production
    const fulfilCost = n(o.acquisitionCost) + n(o.codCharge) + n(o.shippingCost) + n(o.deliveryCost) + n(o.otherExpenses)
    const isReturn = status.includes('return') || !!o.returnedAt
    if (isReturn) {
      agg.returns += 1; agg.returnRevenue += revenue
    } else if (revenue > 0) {
      agg.orders += 1; agg.units += qty; agg.revenue += revenue
      agg.discounts += n(o.discount); agg.shipping += n(o.shippingCost) + n(o.deliveryCost)
      agg.knownCost += productCost + fulfilCost
      if (productCost > 0) agg.costedOrders += 1
      else { agg.missingCostOrders += 1; const pc = predictCost(o.outfitName || o.items, revenue); agg.predictedCost += pc.cost; agg.predictedOrders += 1 }
      const custKey = `${channel}|${String(o.customerName || 'Unknown customer').trim().toLowerCase()}`
      const cust = customerMap.get(custKey) || { name: String(o.customerName || 'Unknown customer'), channel, orders: 0, revenue: 0, last: '' }
      cust.orders += 1; cust.revenue += revenue; cust.last = String(o.createdAt || o.orderDate || cust.last); customerMap.set(custKey, cust)
      const srcKey = String(o.source || o.platform || channel)
      const cont = contentMap.get(srcKey) || { source: srcKey, orders: 0, revenue: 0 }
      cont.orders += 1; cont.revenue += revenue; contentMap.set(srcKey, cont)

      const skuName = String(o.outfitName || o.items || 'Unnamed product').slice(0, 90)
      const skuKey = `${channel}|${skuName}`
      const sku = skus.get(skuKey) || { name: skuName, channel, units: 0, revenue: 0, knownCost: 0, predictedCost: 0, missingCostUnits: 0, returns: 0 }
      sku.units += qty; sku.revenue += revenue; sku.knownCost += productCost + fulfilCost
      if (productCost <= 0) { sku.missingCostUnits += qty; sku.predictedCost += predictCost(skuName, revenue).cost }
      skus.set(skuKey, sku)

      // Settlement proxy: COD not remitted, or marketplace order with no remittance marker.
      const isCod = /cod|cash on delivery/i.test(String(o.paymentMethod || ''))
      const isMarketplace = ['Myntra', 'Amazon', 'Flipkart', 'AJIO', 'Nykaa'].includes(channel)
      if (!o.codRemittanceDate && (isCod || isMarketplace)) {
        const dateStr = String(o.createdAt || o.orderDate || today)
        const bucket = ageing[ageBucket(dateStr)]
        bucket.orders += 1; bucket.amount += revenue
        settlementProxyOrders += 1
      }
    }
  }

  let offlineUncostedBills = 0
  for (const bill of bills) {
    const data = bill.data || bill.list_data || {}
    if (String(data.status || '').toLowerCase().includes('cancel')) continue
    const store = String(data.storeId || '').toLowerCase()
    const channel = store === 'br' ? 'Store — Baner (BR)' : store === 'fc' ? 'Store — FC Road' : 'Store — Offline'
    const agg = channels.get(channel) || newAgg(channel)
    channels.set(channel, agg)
    const revenue = n(data.totalBill ?? data.totalAmount)
    if (revenue <= 0) continue
    const costInfo = billCost.get(bill.id)
    const itemsQty = Array.isArray(data.items) ? data.items.reduce((s: number, i: any) => s + (n(i.qty) || 1), 0) : 0
    agg.orders += 1
    agg.units += costInfo?.pieces || itemsQty || 1
    agg.revenue += revenue
    agg.discounts += n(data.discountTotal)
    if (costInfo && costInfo.pieces > 0 && costInfo.uncosted === 0) {
      agg.knownCost += costInfo.cost; agg.costedOrders += 1
    } else {
      agg.missingCostOrders += 1; offlineUncostedBills += 1
      if (costInfo) agg.knownCost += costInfo.cost
      const itemNames = Array.isArray(data.items) ? data.items.map((i: any) => i.itemName || i.name).join(' ') : channel
      agg.predictedCost += predictCost(itemNames, revenue).cost; agg.predictedOrders += 1
    }
    const staffName = String(data.createdBy || data.salesperson || data.staffName || 'Unassigned')
    const staffKey = `${channel}|${staffName}`
    const staff = staffMap.get(staffKey) || { name: staffName, store: channel.replace('Store — ', ''), bills: 0, revenue: 0, balancePending: 0, discounts: 0 }
    staff.bills += 1; staff.revenue += revenue; staff.balancePending += n(data.balanceAmount ?? data.balanceDue ?? data.balancePending); staff.discounts += n(data.discountTotal); staffMap.set(staffKey, staff)
    const phone = String(data.customerPhone || data.phone || '').replace(/\D/g, '').slice(-10)
    const custKey2 = `${channel}|${phone || String(data.customerName || 'Unknown customer').toLowerCase()}`
    const cust2 = customerMap.get(custKey2) || { name: String(data.customerName || 'Unknown customer'), channel, orders: 0, revenue: 0, last: '' }
    cust2.orders += 1; cust2.revenue += revenue; cust2.last = String(bill.created_at || cust2.last); customerMap.set(custKey2, cust2)
    if (Array.isArray(data.items)) {
      for (const item of data.items) {
        const name = String(item.itemName || item.name || 'Store item').slice(0, 90)
        const skuKey = `${channel}|${name}`
        const sku = skus.get(skuKey) || { name, channel, units: 0, revenue: 0, knownCost: 0, predictedCost: 0, missingCostUnits: 0, returns: 0 }
        const qty = Math.max(1, Math.round(n(item.qty) || 1))
        sku.units += qty; sku.revenue += n(item.price) * qty
        if (!costInfo || costInfo.uncosted > 0) { sku.missingCostUnits += qty; sku.predictedCost += predictCost(name, n(item.price) * qty).cost }
        skus.set(skuKey, sku)
      }
    }
  }

  if (metaSpendKnown && metaSpend > 0) {
    const d2c = channels.get('D2C Website') || newAgg('D2C Website')
    d2c.adsAllocated = metaSpend
    channels.set('D2C Website', d2c)
  }

  // ── Imported Myntra settlements (if migration has been run) ─────────────
  let myntraSettlements: any = null
  try {
    const { data, error } = await db.from('marketplace_settlements')
      .select('gross_amount,commission,fees,gst,shipping,returns,net_payable,order_id,raw')
      .eq('channel', 'Myntra').gte('settlement_date', fromDate).lte('settlement_date', today).limit(10000)
    if (error) throw error
    const rows = data || []
    const sum = (key: string) => r2(rows.reduce((total: number, row: any) => total + n(row[key]), 0))
    myntraSettlements = {
      ready: true, rows: rows.length,
      orders: new Set(rows.map((row: any) => row.order_id).filter(Boolean)).size,
      grossAmount: sum('gross_amount'), commission: sum('commission'), fees: sum('fees'),
      gst: sum('gst'), shipping: sum('shipping'), returns: sum('returns'), netPayable: sum('net_payable'),
      caMethod: summariseMyntraCAMethod(rows.map((row: any) => {
        const ca = (row.raw && typeof row.raw === 'object' && row.raw.__ca) || {}
        return {
          settlementDate: null, settlementId: null, orderId: row.order_id, styleId: null, sku: null,
          grossAmount: n(row.gross_amount), commission: n(row.commission), fees: n(row.fees),
          gst: n(row.gst), shipping: n(row.shipping), returns: n(row.returns), netPayable: n(row.net_payable),
          paymentType: ['postpaid', 'prepaid'].includes(ca.paymentType) ? ca.paymentType : 'unknown',
          expectedAmount: n(ca.expectedAmount), settledAmount: n(ca.settledAmount),
          forwardSettlement: n(ca.forwardSettlement), reverseSettlement: n(ca.reverseSettlement), raw: {},
        }
      })),
    }
    if (rows.length) {
      const existing = channels.get('Myntra')
      const agg = existing || newAgg('Myntra')
      agg.settlementGross = myntraSettlements.grossAmount
      agg.settlementNet = myntraSettlements.netPayable
      agg.settlementFees = r2(myntraSettlements.grossAmount - myntraSettlements.netPayable)
      agg.settlementRows = rows.length
      if (!existing && myntraSettlements.grossAmount > 0) {
        // Settlement file is the only Myntra source in the app: show gross as
        // revenue and marketplace deductions as known cost. Product cost is
        // still missing, so the channel stays unverified.
        agg.orders = myntraSettlements.orders || rows.length
        agg.units = agg.orders
        agg.revenue = myntraSettlements.grossAmount
        agg.knownCost = Math.max(0, agg.settlementFees)
        agg.missingCostOrders = agg.orders
      }
      channels.set('Myntra', agg)
    }
  } catch (e: any) {
    const missing = ['42P01', 'PGRST205'].includes(e?.code) || /marketplace_settlements/.test(e?.message || '')
    myntraSettlements = { ready: false, rows: 0, grossAmount: 0, netPayable: 0 }
    warnings.push(missing
      ? 'Myntra settlements are not saved yet: run the marketplace settlements migration, then import the Myntra settlement file in Money Truth → Myntra.'
      : 'Imported Myntra settlements could not be loaded for this view.')
  }

  // ── Myntra PnL (CA folder) vs actual bank credits ────────────────────────
  let myntraBankApp: { credits: number; count: number; latestTxnDate: string | null } = { credits: 0, count: 0, latestTxnDate: null }
  try {
    const rows = await pageAll((f, t) => db.from('bank_transactions')
      .select('txn_date,credit,particulars')
      .gte('txn_date', '2026-08-01').lte('txn_date', '2026-11-30')
      .ilike('particulars', '%myntra%').gt('credit', 0)
      .order('txn_date', { ascending: true }).range(f, t), 5000)
    myntraBankApp = {
      credits: r2(rows.reduce((s: number, row: any) => s + n(row.credit), 0)),
      count: rows.length,
      latestTxnDate: rows.length ? String(rows[rows.length - 1].txn_date) : null,
    }
  } catch {
    warnings.push('App bank transactions could not be checked for Myntra credits; statement-verified IDFC credits are shown instead.')
  }
  const pnlTotal = (key: 'gross' | 'returns' | 'netSales' | 'expenses' | 'projected' | 'settled' | 'unsettled') =>
    r2(MYNTRA_PNL_CA.reduce((s, row) => s + row[key], 0))
  const bankAugNov = r2(MYNTRA_BANK_IDFC.filter(row => row.month <= '2026-11').reduce((s, row) => s + row.credits, 0))
  const bankAugDec = r2(MYNTRA_BANK_IDFC.reduce((s, row) => s + row.credits, 0))
  const myntraReconciliation = {
    source: 'CA folder PnL Aug–Nov 2026 (seller 78409) vs IDFC POSHAKH CLOTHING statement credits',
    pnl: MYNTRA_PNL_CA,
    bankByMonth: MYNTRA_BANK_IDFC,
    totals: {
      gross: pnlTotal('gross'), returns: pnlTotal('returns'), netSales: pnlTotal('netSales'),
      expenses: pnlTotal('expenses'), projected: pnlTotal('projected'),
      settled: pnlTotal('settled'), unsettled: pnlTotal('unsettled'),
      bankAugNov, bankAugDec24: bankAugDec,
      settledMinusBankAugNov: r2(pnlTotal('settled') - bankAugNov),
      projectedMinusBankAugNov: r2(pnlTotal('projected') - bankAugNov),
      settledMinusBankAugDec24: r2(pnlTotal('settled') - bankAugDec),
      projectedMinusBankAugDec24: r2(pnlTotal('projected') - bankAugDec),
    },
    appBankAugNov: myntraBankApp,
    notes: [
      'PnL month is order month; bank month is credit date, so compare totals, not single months.',
      'October PnL shows ₹0 settled and November settled is higher than projected, so Myntra settlement timing/hold needs checking in the Partner Portal.',
      'Sep gross and units exactly equal Aug in the CA files — verify the September PnL file is not a copy of August.',
      'If Myntra payouts also go to another bank account, upload that statement in Bank so the gap can be closed.',
    ],
  }

  const channelRows = Array.from(channels.values()).map(a => ({
    ...a,
    revenue: r2(a.revenue), knownCost: r2(a.knownCost), discounts: r2(a.discounts),
    shipping: r2(a.shipping), adsAllocated: r2(a.adsAllocated), returnRevenue: r2(a.returnRevenue),
    predictedCost: r2(a.predictedCost), contribution: r2(a.revenue - a.knownCost - a.adsAllocated),
    predictedContribution: r2(a.revenue - a.knownCost - a.predictedCost - a.adsAllocated),
    predictedMarginPct: a.revenue > 0 ? r2(((a.revenue - a.knownCost - a.predictedCost - a.adsAllocated) / a.revenue) * 100) : 0,
    predictedCoveragePct: a.orders > 0 ? r2(((a.costedOrders + a.predictedOrders) / a.orders) * 100) : 0,
    contributionPct: a.revenue > 0 ? r2(((a.revenue - a.knownCost - a.adsAllocated) / a.revenue) * 100) : 0,
    costCoveragePct: a.orders > 0 ? r2((a.costedOrders / a.orders) * 100) : 0,
    verified: a.orders > 0 && a.costedOrders / a.orders >= 0.95,
  })).sort((a, b) => b.revenue - a.revenue)

  const skuRows = Array.from(skus.values()).map(s => ({
    ...s, revenue: r2(s.revenue), knownCost: r2(s.knownCost),
    predictedCost: r2(s.predictedCost),
    contribution: r2(s.revenue - s.knownCost - s.predictedCost),
    contributionPerUnit: s.units > 0 ? r2((s.revenue - s.knownCost - s.predictedCost) / s.units) : 0,
    costBasis: s.missingCostUnits > 0 ? 'predicted 60–70% margin' : 'actual',
  }))
  const topSkus = [...skuRows].sort((a, b) => b.contribution - a.contribution).slice(0, 15)
  const bottomSkus = [...skuRows].sort((a, b) => a.contribution - b.contribution).slice(0, 10)

  // ── Cost-completeness queue ────────────────────────────────────────────────
  let pendingUnits: any[] = []
  let totalUnits = 0
  try {
    const { count } = await db.from('inventory_units').select('id', { count: 'exact', head: true })
    totalUnits = count || 0
    pendingUnits = await pageAll((f, t) => db.from('inventory_units')
      .select('id,product_id,unit_type,location_type,status,created_at,metadata')
      .eq('cost_status', 'pending').order('created_at', { ascending: true }).range(f, t), 5000)
  } catch (e) {
    warnings.push(`Cost queue could not be loaded: ${e instanceof Error ? e.message : 'unknown error'}`)
  }
  const pendingByProduct = new Map<string, { productId: string; units: number; oldest: string; locations: Set<string> }>()
  for (const u of pendingUnits) {
    const pid = String(u.product_id || 'unknown')
    const cur = pendingByProduct.get(pid) || { productId: pid, units: 0, oldest: String(u.created_at || ''), locations: new Set<string>() }
    cur.units += 1
    if (u.location_type) cur.locations.add(String(u.location_type))
    pendingByProduct.set(pid, cur)
  }
  // Resolve product names where possible.
  const productIds = Array.from(pendingByProduct.keys()).filter(id => id !== 'unknown').slice(0, 200)
  const productNames = new Map<string, string>()
  if (productIds.length) {
    try {
      const { data } = await db.from('fabrics').select('id,name,sku').in('id', productIds)
      for (const row of data || []) productNames.set(row.id, row.sku ? `${row.name} (${row.sku})` : row.name)
    } catch { /* names are optional */ }
  }
  const costQueue = Array.from(pendingByProduct.values())
    .map(row => ({
      product: productNames.get(row.productId) || 'Unnamed product',
      units: row.units,
      oldest: row.oldest ? row.oldest.slice(0, 10) : '',
      ageDays: row.oldest ? Math.max(0, Math.floor((Date.now() - Date.parse(row.oldest)) / dayMs)) : null,
      locations: Array.from(row.locations),
    }))
    .sort((a, b) => b.units - a.units).slice(0, 25)

  const totalOrders = channelRows.reduce((s, c) => s + c.orders, 0)
  const costedOrders = channelRows.reduce((s, c) => s + c.costedOrders, 0)
  const costCoveragePct = totalOrders > 0 ? r2((costedOrders / totalOrders) * 100) : 0

  // ── Payables + bank + 13-week cashflow ────────────────────────────────────
  let payables: { code: string; total: number; paid: number; balance: number; dueDate: string }[] = []
  try {
    const [{ data: invoices }, { data: payments }] = await Promise.all([
      db.from('purchase_invoices').select('id,code,total,due_date,payment_type'),
      db.from('purchase_invoice_payments').select('invoice_id,amount'),
    ])
    const paidBy = new Map<string, number>()
    for (const p of payments || []) paidBy.set(p.invoice_id, (paidBy.get(p.invoice_id) || 0) + n(p.amount))
    payables = (invoices || []).map((inv: any) => ({
      code: inv.code || inv.id, total: n(inv.total), paid: paidBy.get(inv.id) || 0,
      balance: r2(n(inv.total) - (paidBy.get(inv.id) || 0)), dueDate: String(inv.due_date || ''),
    })).filter(p => p.balance > 0)
  } catch (e) {
    warnings.push(`Vendor payables could not be loaded: ${e instanceof Error ? e.message : 'unknown error'}`)
  }

  let openingBalance: number | null = null
  let weeklyInflowRunRate = 0
  let weeklyOutflowRunRate = 0
  let bankAccounts: { account: string; balance: number; asOf: string }[] = []
  try {
    const since = indiaDate(new Date(Date.now() - 56 * dayMs))
    const txns = await pageAll((f, t) => db.from('bank_transactions')
      .select('txn_date,debit,credit,balance,account,is_revenue,is_owner_capital,is_internal_transfer,category')
      .gte('txn_date', since).order('txn_date', { ascending: false }).range(f, t), 20000)
    const latest = new Map<string, { balance: number; asOf: string }>()
    let inflow = 0; let outflow = 0
    for (const t of txns) {
      const account = String(t.account || 'Bank')
      if (t.balance !== null && t.balance !== undefined && !latest.has(account)) {
        latest.set(account, { balance: n(t.balance), asOf: String(t.txn_date) })
      }
      if (t.is_internal_transfer || t.is_owner_capital) continue
      if (t.is_revenue) inflow += n(t.credit)
      else outflow += n(t.debit)
    }
    bankAccounts = Array.from(latest.entries()).map(([account, v]) => ({ account, balance: r2(v.balance), asOf: v.asOf }))
    if (bankAccounts.length) openingBalance = r2(bankAccounts.reduce((s, a) => s + a.balance, 0))
    weeklyInflowRunRate = r2(inflow / 8)
    weeklyOutflowRunRate = r2(outflow / 8)
  } catch (e) {
    warnings.push(`Bank transactions could not be loaded for cashflow: ${e instanceof Error ? e.message : 'unknown error'}`)
  }

  const overduePayables = payables.filter(p => p.dueDate && p.dueDate < today)
  const cashflow: { week: number; starts: string; expectedInflow: number; runRateOutflow: number; knownPayablesDue: number; projectedBalance: number | null }[] = []
  let running = openingBalance
  for (let week = 1; week <= 13; week++) {
    const start = new Date(Date.parse(today) + (week - 1) * 7 * dayMs)
    const end = new Date(Date.parse(today) + week * 7 * dayMs)
    const due = payables.filter(p => {
      if (!p.dueDate) return week === 1
      const dueMs = Date.parse(p.dueDate)
      return week === 1 ? dueMs < end.getTime() : dueMs >= start.getTime() && dueMs < end.getTime()
    }).reduce((s, p) => s + p.balance, 0)
    // Known payables are shown separately; projection uses run-rate outflow plus
    // overdue payables in week 1 only, to avoid double-counting future vendor spend.
    const extra = week === 1 ? overduePayables.reduce((s, p) => s + p.balance, 0) : 0
    if (running !== null) running = r2(running + weeklyInflowRunRate - weeklyOutflowRunRate - extra)
    cashflow.push({
      week, starts: start.toISOString().slice(0, 10),
      expectedInflow: weeklyInflowRunRate, runRateOutflow: weeklyOutflowRunRate,
      knownPayablesDue: r2(due), projectedBalance: running,
    })
  }


  // ── Inventory capital, dead stock, replenishment ─────────────────────────
  let inventoryCapital: any = { units: 0, knownCostValue: 0, predictedCostValue: 0, deadUnits: 0, deadValue: 0, byLocation: [], dead: [], lowStockHeroes: [] }
  try {
    const units = await pageAll((f, t) => db.from('inventory_units')
      .select('id,product_id,item_name,unit_cost,cost_status,current_quantity,status,location_type,created_at,metadata')
      .gt('current_quantity', 0).not('status', 'in', '(sold,lost,finished)')
      .order('created_at', { ascending: true }).range(f, t), 20000)
    const loc = new Map<string, { location: string; units: number; value: number }>()
    const byProduct = new Map<string, { name: string; units: number; value: number; oldestDays: number }>()
    let known = 0, predicted = 0, deadUnits = 0, deadValue = 0, totalQty = 0
    for (const u of units) {
      const qty = Math.max(0, n(u.current_quantity) || 1); totalQty += qty
      const name = String(u.item_name || u.metadata?.name || 'Unnamed product')
      const actual = u.cost_status === 'set' && u.unit_cost !== null ? n(u.unit_cost) * qty : 0
      const priceGuess = n(u.metadata?.sellingPrice || u.metadata?.price) || 1800
      const pred = actual > 0 ? 0 : predictCost(name, priceGuess * qty).cost
      known += actual; predicted += pred
      const location = String(u.location_type || 'unknown')
      const l = loc.get(location) || { location, units: 0, value: 0 }; l.units += qty; l.value += actual + pred; loc.set(location, l)
      const age = u.created_at ? Math.floor((Date.now() - Date.parse(u.created_at)) / dayMs) : 0
      const prod = byProduct.get(name) || { name, units: 0, value: 0, oldestDays: 0 }
      prod.units += qty; prod.value += actual + pred; prod.oldestDays = Math.max(prod.oldestDays, age); byProduct.set(name, prod)
      if (age > 90) { deadUnits += qty; deadValue += actual + pred }
    }
    const soldByName = new Map(skuRows.map(r => [r.name.toLowerCase(), r.units]))
    inventoryCapital = {
      units: totalQty, knownCostValue: r2(known), predictedCostValue: r2(predicted), totalValue: r2(known + predicted),
      deadUnits, deadValue: r2(deadValue),
      byLocation: Array.from(loc.values()).map(x => ({ ...x, value: r2(x.value) })).sort((a,b)=>b.value-a.value),
      dead: Array.from(byProduct.values()).filter(x=>x.oldestDays>90).sort((a,b)=>b.value-a.value).slice(0,10).map(x=>({...x,value:r2(x.value)})),
      lowStockHeroes: topSkus.filter(r=>r.units>=3).map(r=>({ name:r.name, sold:r.units, stock: byProduct.get(r.name)?.units || 0, action: (byProduct.get(r.name)?.units || 0) <= 5 ? 'Replenish / produce' : 'OK' })).filter(x=>x.stock<=5).slice(0,10),
      note: 'Predicted stock value uses naming + 60–70% margin where unit cost is missing; selling price fallback ₹1,800 where metadata has no price.',
    }
  } catch (e) { warnings.push('Inventory capital could not be loaded.') }

  const customers = Array.from(customerMap.values()).map(c=>({...c,revenue:r2(c.revenue),avgBill:c.orders?r2(c.revenue/c.orders):0})).sort((a,b)=>b.revenue-a.revenue)
  const customerRepeat = {
    customers: customers.length,
    repeatCustomers: customers.filter(c=>c.orders>1).length,
    repeatRevenue: r2(customers.filter(c=>c.orders>1).reduce((s,c)=>s+c.revenue,0)),
    top: customers.slice(0,10),
    note: 'Repeat is matched by name online and phone/name in stores for this period only. WhatsApp only to consented contacts.',
  }
  const staffScorecard = Array.from(staffMap.values()).map(x=>({...x,revenue:r2(x.revenue),avgBill:x.bills?r2(x.revenue/x.bills):0,balancePending:r2(x.balancePending),discounts:r2(x.discounts)})).sort((a,b)=>b.revenue-a.revenue).slice(0,20)
  const contentToSales = Array.from(contentMap.values()).map(x=>({...x,revenue:r2(x.revenue)})).sort((a,b)=>b.revenue-a.revenue).slice(0,15)
  const marketplaceHub = channelRows.filter(c=>['Myntra','Amazon','Flipkart','AJIO','Nykaa'].includes(c.channel)).map(c=>({
    channel:c.channel, orders:c.orders, revenue:c.revenue, returns:c.returns, returnRevenue:c.returnRevenue,
    predictedContribution:c.predictedContribution, settlementNet:c.settlementNet, settlementRows:c.settlementRows,
    status: c.orders===0 ? 'No orders in app for period' : c.settlementRows>0 ? 'Settlement imported' : 'Orders present, settlement not imported',
  }))
  const rowChannel = channelRows.find(c=>c.channel==='ROW / International')
  const rowProfit = rowChannel ? { ...rowChannel, note:'ROW organic only. ShipGlobal/duties/returns must be imported to verify.' } : { channel:'ROW / International', orders:0, revenue:0, predictedContribution:0, note:'No ROW orders in app for this period. Organic only; add ShipGlobal costs when first orders land.' }
  const d2c = channelRows.find(c=>c.channel==='D2C Website')
  const adsToProfit = {
    metaSpend: r2(metaSpendKnown ? metaSpend : 0), d2cRevenue: d2c?.revenue || 0,
    roas: metaSpend>0 && d2c ? r2(d2c.revenue/metaSpend) : null,
    breakEvenRoas: 2.0,
    predictedContributionAfterAds: d2c?.predictedContribution || 0,
    verdict: !metaSpendKnown ? 'Meta spend unavailable' : (d2c && d2c.revenue/metaSpend >= 2 ? 'Above 2.00 break-even on revenue' : 'Below 2.00 break-even — do not scale without approval'),
  }
  const leakage: { title: string; amount: number; detail: string; severity: string }[] = []
  for (const c of channelRows) {
    if (c.returnRevenue > 0) leakage.push({ title:`${c.channel} returns`, amount:r2(c.returnRevenue), detail:`${c.returns} returns in period`, severity: c.revenue>0 && c.returnRevenue/c.revenue>0.25?'high':'medium' })
    if (c.discounts > 0) leakage.push({ title:`${c.channel} discounts`, amount:r2(c.discounts), detail:'Check double-discount / offer stacking', severity:'medium' })
    if (c.shipping > 0) leakage.push({ title:`${c.channel} shipping cost`, amount:r2(c.shipping), detail:'Shipping charged to Poshakh in order data', severity:'low' })
    if (c.missingCostOrders > 0) leakage.push({ title:`${c.channel} missing actual cost`, amount:r2(c.predictedCost), detail:`${c.missingCostOrders} orders using predicted cost`, severity:'high' })
  }
  if (myntraReconciliation.totals.settledMinusBankAugNov > 0) leakage.push({ title:'Myntra settled not in IDFC', amount:myntraReconciliation.totals.settledMinusBankAugNov, detail:'Trace payout bank / hold. CA postpaid method is in Money Truth → Myntra; prepaid does not count as payout.', severity:'high' })
  if (inventoryCapital.deadValue > 0) leakage.push({ title:'Dead stock >90 days', amount:inventoryCapital.deadValue, detail:`${inventoryCapital.deadUnits} units locked in old stock`, severity:'medium' })
  leakage.sort((a,b)=>b.amount-a.amount)

  const totals = {
    revenue: r2(channelRows.reduce((s, c) => s + c.revenue, 0)),
    knownCost: r2(channelRows.reduce((s, c) => s + c.knownCost, 0)),
    predictedCost: r2(channelRows.reduce((s, c) => s + c.predictedCost, 0)),
    predictedContribution: r2(channelRows.reduce((s, c) => s + c.predictedContribution, 0)),
    adsAllocated: r2(metaSpendKnown ? metaSpend : 0),
    contribution: r2(channelRows.reduce((s, c) => s + c.contribution, 0)),
    orders: totalOrders,
    units: channelRows.reduce((s, c) => s + c.units, 0),
    costCoveragePct,
    verified: costCoveragePct >= 95,
    settlementPending: r2(ageing.reduce((s, b) => s + b.amount, 0)),
    settlementOrders: settlementProxyOrders,
    payablesDue: r2(payables.reduce((s, p) => s + p.balance, 0)),
    overduePayables: r2(overduePayables.reduce((s, p) => s + p.balance, 0)),
    openingBalance,
    myntraSettlementNet: myntraSettlements?.netPayable || 0,
    myntraSettlementRows: myntraSettlements?.rows || 0,
  }

  const body = JSON.stringify({
    ok: true, days, from: fromDate, to: today, generatedAt: new Date().toISOString(),
    totals, channels: channelRows, topSkus, bottomSkus,
    costQueue: {
      pendingUnits: pendingUnits.length, totalUnits,
      pendingPct: totalUnits > 0 ? r2((pendingUnits.length / totalUnits) * 100) : 0,
      offlineUncostedBills, rows: costQueue,
    },
    settlementAgeing: ageing.map(b => ({ ...b, amount: r2(b.amount) })),
    myntraSettlements, myntraReconciliation,
    cashflow, bankAccounts, inventoryCapital, customerRepeat, staffScorecard, contentToSales, marketplaceHub, rowProfit, adsToProfit, leakage,
    payables: payables.sort((a, b) => a.dueDate.localeCompare(b.dueDate)).slice(0, 25),
    assumptions: [
      'Contribution = revenue − known product/fulfilment cost − Meta ads allocated to D2C. Predicted contribution also deducts predicted cost at 60–70% margin by product naming where actual cost is missing; verified only at 95% actual cost coverage.',
      'Cost prediction: custom/tailor 70% margin, dresses/kurtis/tops/sarees/sets 65%, fabrics 60%, default 65%. Predicted is an estimate, never shown as actual.',
      'Myntra payout (CA method): order-by-order pending = expected − settled, settled = forward − reverse; Myntra pays postpaid only, so prepaid settled is never counted as bank payout.',
      'Imported Myntra settlements show actual marketplace deductions and net payable. If Myntra orders are already in the app, settlement gross is not added again to revenue.',
      'Settlement ageing is a proxy: COD orders without a remittance date plus marketplace orders without a settlement marker. Match payouts before treating it as receivable.',
      'Cashflow inflow/outflow run-rates are the last 8 weeks of categorised bank revenue and debits, excluding owner capital and internal transfers.',
      'Known vendor payables are shown by due week. Only overdue payables are deducted in week 1 of the projection to avoid double-counting future vendor spend already inside the run-rate.',
      openingBalance === null ? 'Opening bank balance is unavailable because no bank balance rows were found.' : 'Opening balance is the latest imported balance per bank account; it may be stale if statements are not current.',
    ],
    warnings,
  })
  cache.set(cacheKey, { at: Date.now(), body })
  return new NextResponse(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60', 'X-Poshakh-Cache': 'miss' } })
}
