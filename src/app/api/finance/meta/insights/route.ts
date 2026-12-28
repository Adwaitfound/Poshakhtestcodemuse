import { NextRequest, NextResponse } from 'next/server'
import { indiaDate } from '@/lib/offline-order-dates'
import { financeDateRange, metaFinanceDays, storeFinanceDays, type FinanceOrder, type MetaInsightRow } from '@/lib/meta-finance'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const TOKEN = (process.env.META_ACCESS_TOKEN || '').trim()
// Support comma-separated list: META_AD_ACCOUNT_IDS="act_111,act_222"
// or the legacy single-account META_AD_ACCOUNT_ID
const ACCOUNTS = Array.from(new Set((process.env.META_AD_ACCOUNT_IDS || process.env.META_AD_ACCOUNT_ID || '')
  .split(',')
  .map(s => s.trim())
  .filter(Boolean)))
// Optional friendly names: META_AD_ACCOUNT_NAMES="act_111=Brand A,act_222=Brand B"
const ACCOUNT_NAMES: Record<string, string> = Object.fromEntries(
  (process.env.META_AD_ACCOUNT_NAMES || '')
    .split(',')
    .map(s => s.trim())
    .filter(s => s.includes('='))
    .map(s => { const [id, ...rest] = s.split('='); return [id.trim(), rest.join('=').trim()] })
)
const API_VERSION = (process.env.META_API_VERSION || 'v20.0').trim()

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()

async function fetchOrders(from: string, to: string): Promise<FinanceOrder[]> {
  if (!SUPABASE_URL || !SERVICE_KEY) throw new Error('Stored-order reporting is not configured.')
  const { start, end } = financeDateRange(from, to)
  const query = new URLSearchParams({
    select: 'id,createdAt,orderDate,platform,source,quantity,finalSellingPrice,orderTotal,discount,fabricCost,stitchingCost,productionCostPerPiece,acquisitionCost,codCharge,shippingCost,deliveryCost,otherExpenses,status',
    or: `(and(createdAt.gte.${start},createdAt.lt.${end}),and(createdAt.is.null,orderDate.gte.${start},orderDate.lt.${end}))`,
    order: 'id.asc',
  })
  const orders: FinanceOrder[] = []
  while (true) {
    const res = await fetch(`${SUPABASE_URL}/rest/v1/production_orders?${query}`, {
      headers: {
        apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}`, Prefer: 'count=exact',
        'Range-Unit': 'items', Range: `${orders.length}-${orders.length + 499}`,
      },
      cache: 'no-store',
      signal: AbortSignal.timeout(20000),
    })
    if (!res.ok) throw new Error(`Stored-order reporting failed (HTTP ${res.status}).`)
    const page: FinanceOrder[] = await res.json()
    const total = Number(res.headers.get('content-range')?.match(/\/(\d+)$/)?.[1] ?? NaN)
    if (!Array.isArray(page) || !Number.isSafeInteger(total) || total < 0) throw new Error('Stored-order reporting returned an incomplete response.')
    orders.push(...page)
    if (orders.length === total) return orders
    if (page.length === 0 || orders.length > total) throw new Error('Stored orders changed during reporting. Refresh the report.')
  }
}

interface MetaResp {
  data?: MetaInsightRow[]
  paging?: { next?: string; cursors?: { after?: string } }
  error?: { message: string; code: number }
}

// Fetch all pages of insights for a single account
async function fetchAccountRows(
  account: string,
  fields: string,
  timeRange: string,
  level: string,
): Promise<MetaInsightRow[]> {
  const rows: MetaInsightRow[] = []
  let next: string | null =
    `https://graph.facebook.com/${API_VERSION}/${account}/insights?fields=${fields}&time_range=${timeRange}&time_increment=1&level=${level}&limit=500&access_token=${TOKEN}`
  let pages = 0
  while (next && pages < 10) {
    const res = await fetch(next, { cache: 'no-store' })
    const json = (await res.json()) as MetaResp
    if (!res.ok || json.error || !Array.isArray(json.data)) throw new Error(`Meta reporting failed for ${account} (HTTP ${res.status}, code ${json.error?.code || 'unknown'}).`)
    for (const r of json.data || []) rows.push(r)
    next = json.paging?.next || null
    pages++
  }
  if (next) throw new Error(`Meta reporting exceeded the page limit for ${account}. Choose a shorter range.`)
  return rows
}

async function computeInsights(req: NextRequest) {
  if (!TOKEN || ACCOUNTS.length === 0) {
    return NextResponse.json({ ok: false, error: 'META_ACCESS_TOKEN or META_AD_ACCOUNT_IDS (or META_AD_ACCOUNT_ID) missing' }, { status: 500 })
  }
  try {
    const url = new URL(req.url)
    const today = indiaDate()
    const thirty = indiaDate(new Date(Date.now() - 30 * 86400_000))
    const from = url.searchParams.get('from') || thirty
    const to = url.searchParams.get('to') || today
    let dates: string[]
    try { dates = financeDateRange(from, to).dates }
    catch (error) {
      return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Invalid report dates.' }, { status: 400 })
    }
    const level = url.searchParams.get('level') || 'account' // account | campaign
    // ?account=act_xxx to filter to one account; omit or 'all' for combined
    const accountFilter = url.searchParams.get('account')
    const activeAccounts = (accountFilter && accountFilter !== 'all')
      ? ACCOUNTS.filter(a => a === accountFilter)
      : ACCOUNTS
    if (activeAccounts.length === 0) {
      return NextResponse.json({ ok: false, error: `Account ${accountFilter} not found in META_AD_ACCOUNT_IDS` }, { status: 400 })
    }

    const fields = [
      'date_start',
      'date_stop',
      'spend',
      'impressions',
      'clicks',
      'actions',
      'action_values',
    ].join(',')

    const timeRange = encodeURIComponent(JSON.stringify({ since: from, until: to }))

    // Fetch all accounts in parallel and merge rows by date
    const allAccountRows = await Promise.all(
      activeAccounts.map(acct => fetchAccountRows(acct, fields, timeRange, level))
    )
    const daily = metaFinanceDays(allAccountRows.flat(), dates)
    const trueByDay = storeFinanceDays(await fetchOrders(from, to), dates)

    // Stitch true revenue onto each daily row and compute blended ROAS
    const enrichedDaily = daily.map(d => {
      const t = trueByDay.get(d.date)!
      const netProfitDay = t.revenue - t.nonAdCost - d.spend
      return {
        ...d,
        trueRevenue: t.revenue,
        trueOrders: t.orders,
        shopifyRevenue: t.shopify,
        amazonRevenue: t.amazon,
        otherRevenue: t.other,
        nonAdCost: t.nonAdCost,
        netProfit: netProfitDay,
        netMargin: t.revenue > 0 ? (netProfitDay / t.revenue) * 100 : 0,
        blendedRoas: d.spend > 0 ? t.revenue / d.spend : 0,
        attributionGap: t.revenue - d.purchaseValue,
      }
    })

    const totals = enrichedDaily.reduce(
      (acc, d) => {
        acc.spend += d.spend
        acc.impressions += d.impressions
        acc.clicks += d.clicks
        acc.purchases += d.purchases
        acc.purchaseValue += d.purchaseValue
        acc.addToCart += d.addToCart
        acc.initiateCheckout += d.initiateCheckout
        acc.landingPageViews += d.landingPageViews
        acc.trueRevenue += d.trueRevenue
        acc.trueOrders += d.trueOrders
        acc.shopifyRevenue += d.shopifyRevenue
        acc.amazonRevenue += d.amazonRevenue
        acc.otherRevenue += d.otherRevenue
        acc.nonAdCost += d.nonAdCost
        return acc
      },
      { spend: 0, impressions: 0, clicks: 0, purchases: 0, purchaseValue: 0, addToCart: 0, initiateCheckout: 0, landingPageViews: 0, trueRevenue: 0, trueOrders: 0, shopifyRevenue: 0, amazonRevenue: 0, otherRevenue: 0, nonAdCost: 0 }
    )
    const netProfit = totals.trueRevenue - totals.nonAdCost - totals.spend
    const netMarginPct = totals.trueRevenue > 0 ? (netProfit / totals.trueRevenue) * 100 : 0
    const nonAdCostRatio = totals.trueRevenue > 0 ? totals.nonAdCost / totals.trueRevenue : 0
    const derived = {
      roas: totals.spend > 0 ? totals.purchaseValue / totals.spend : 0,
      blendedRoas: totals.spend > 0 ? totals.trueRevenue / totals.spend : 0,
      attributionGap: totals.trueRevenue - totals.purchaseValue,
      attributionGapPct: totals.trueRevenue > 0 ? ((totals.trueRevenue - totals.purchaseValue) / totals.trueRevenue) * 100 : 0,
      cac: totals.purchases > 0 ? totals.spend / totals.purchases : 0,
      blendedCac: totals.trueOrders > 0 ? totals.spend / totals.trueOrders : 0,
      cpc: totals.clicks > 0 ? totals.spend / totals.clicks : 0,
      cpm: totals.impressions > 0 ? (totals.spend / totals.impressions) * 1000 : 0,
      ctr: totals.impressions > 0 ? (totals.clicks / totals.impressions) * 100 : 0,
      cvr: totals.clicks > 0 ? (totals.purchases / totals.clicks) * 100 : 0,
      netProfit,
      netMarginPct,
      nonAdCostRatio,
    }

    // Trailing 7-day vs prior 7-day — now supports both pixel and blended
    const last7 = enrichedDaily.slice(-7)
    const prev7 = enrichedDaily.slice(-14, -7)
    const sum = (arr: typeof enrichedDaily, k: keyof (typeof enrichedDaily)[number]) => arr.reduce((s, r) => s + (r[k] as number), 0)
    const l7Spend = sum(last7, 'spend')
    const l7Rev = sum(last7, 'purchaseValue')
    const l7TrueRev = sum(last7, 'trueRevenue')
    const p7Spend = sum(prev7, 'spend')
    const p7Rev = sum(prev7, 'purchaseValue')
    const p7TrueRev = sum(prev7, 'trueRevenue')
    const l7Roas = l7Spend > 0 ? l7Rev / l7Spend : 0
    const l7BlendedRoas = l7Spend > 0 ? l7TrueRev / l7Spend : 0
    const p7Roas = p7Spend > 0 ? p7Rev / p7Spend : 0
    const p7BlendedRoas = p7Spend > 0 ? p7TrueRev / p7Spend : 0

    // Store revenue is blended, not attributed to the selected ad account.
    const useBlended = l7TrueRev > 0
    const driverRoas = useBlended ? l7BlendedRoas : l7Roas
    const driverLabel = useBlended ? 'blended' : 'Meta-attributed'

    // Target ROAS is now driven by a profit goal (default 50% net margin).
    // Math: netMargin = 1 − nonAdCostRatio − adSpendRatio
    //       adSpendRatio = revenue / spend = 1 / roas
    //       => targetRoas = 1 / max(ε, 1 − targetProfitPct − nonAdCostRatio)
    // If we have no production data yet, fall back to the legacy 3.5x default.
    const targetProfitPct = Number(url.searchParams.get('targetProfit') || 0.5)
    const targetOverride = url.searchParams.get('target')
    let target: number
    let targetSource: string
    if (targetOverride) {
      target = Number(targetOverride)
      targetSource = 'override'
    } else if (totals.trueRevenue > 0) {
      const slack = 1 - targetProfitPct - nonAdCostRatio
      if (slack > 0.02) {
        target = 1 / slack
        targetSource = `profit-goal ${(targetProfitPct * 100).toFixed(0)}% (non-ad costs ${(nonAdCostRatio * 100).toFixed(1)}% of rev)`
      } else {
        // non-ad costs alone already eat the margin — can't hit target via ROAS, flag it
        target = 99
        targetSource = `non-ad costs ${(nonAdCostRatio * 100).toFixed(1)}% > ${((1 - targetProfitPct) * 100).toFixed(0)}% cost budget — cut costs before scaling ads`
      }
    } else {
      target = 3.5
      targetSource = 'default (no production data in range)'
    }

    const recommendation = (() => {
      if (accountFilter && accountFilter !== 'all') return { action: 'none', reason: 'Store revenue is not attributed to this account. Select all accounts for a blended budget suggestion.', delta: 0, driver: driverLabel, driverRoas }
      if (l7Spend === 0) return { action: 'none', reason: 'No spend in last 7 days', delta: 0, driver: driverLabel, driverRoas }
      if (driverRoas > target * 1.15) return { action: 'increase', reason: `7-day ${driverLabel} ROAS ${driverRoas.toFixed(2)}x > ${target.toFixed(2)}x target (scale winners)`, delta: +20, driver: driverLabel, driverRoas }
      if (driverRoas < target * 0.85) return { action: 'decrease', reason: `7-day ${driverLabel} ROAS ${driverRoas.toFixed(2)}x < ${target.toFixed(2)}x target (cool off)`, delta: -20, driver: driverLabel, driverRoas }
      return { action: 'hold', reason: `7-day ${driverLabel} ROAS ${driverRoas.toFixed(2)}x within ±15% of target`, delta: 0, driver: driverLabel, driverRoas }
    })()

    return NextResponse.json({
      ok: true,
      range: { from, to },
      timezone: 'Asia/Kolkata',
      currency: 'INR',
      orderSource: 'production_orders',
      orderScope: 'All stored qualifying orders; not ad-attributed or verified Meta deliveries.',
      accounts: ACCOUNTS,
      accountNames: ACCOUNT_NAMES,
      activeAccount: accountFilter && accountFilter !== 'all' ? accountFilter : 'all',
      totals: { ...totals, ...derived },
      daily: enrichedDaily,
      trend: {
        last7: { spend: l7Spend, revenue: l7Rev, trueRevenue: l7TrueRev, roas: l7Roas, blendedRoas: l7BlendedRoas },
        prev7: { spend: p7Spend, revenue: p7Rev, trueRevenue: p7TrueRev, roas: p7Roas, blendedRoas: p7BlendedRoas },
      },
      recommendation,
      target,
      targetProfitPct,
      targetSource,
      profit: { revenue: totals.trueRevenue, nonAdCost: totals.nonAdCost, adSpend: totals.spend, netProfit, netMarginPct, nonAdCostRatio },
    })
  } catch (error) {
    console.error('Meta finance report failed:', error instanceof Error ? error.message : 'Unknown reporting error')
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Finance reporting failed.' }, { status: 500 })
  }
}

// Meta + stored-order reporting changes slowly. Cache successful responses in
// the warm function instance for 10 minutes; ?fresh=1 bypasses for checks.
const insightsCache = new Map<string, { at: number; body: string }>()
export async function GET(req: NextRequest) {
  const url = new URL(req.url)
  const fresh = url.searchParams.get('fresh') === '1'
  url.searchParams.delete('fresh')
  const key = url.search
  const hit = insightsCache.get(key)
  if (!fresh && hit && Date.now() - hit.at < 10 * 60_000) {
    return new NextResponse(hit.body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60', 'X-Poshakh-Cache': 'hit' } })
  }
  const res = await computeInsights(req)
  if (res.ok) {
    const body = await res.clone().text()
    if (insightsCache.size > 50) insightsCache.clear()
    insightsCache.set(key, { at: Date.now(), body })
    return new NextResponse(body, { headers: { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=60', 'X-Poshakh-Cache': 'miss' } })
  }
  return res
}
