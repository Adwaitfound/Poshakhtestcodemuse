import { NextRequest, NextResponse } from 'next/server'
import { shopifyGraphQL } from '@/lib/shopify'
import { spApiGet, getMarketplaceId, assertAmazonEnv } from '@/lib/amazon-client'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()

async function rest(path: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    cache: 'no-store',
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`PostgREST ${res.status}: ${text}`)
  return text ? JSON.parse(text) : []
}

// ------------------------- Shopify -------------------------
const SHOPIFY_ORDERS_COUNT_QUERY = `
  query OrdersCount($first: Int!, $after: String, $query: String) {
    orders(first: $first, after: $after, query: $query, sortKey: CREATED_AT) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        createdAt
        displayFinancialStatus
        currentTotalPriceSet { shopMoney { amount } }
        totalPriceSet { shopMoney { amount } }
      }
    }
  }
`

async function shopifyTotals(from: string, to: string) {
  const filter = `created_at:>=${from} AND created_at:<=${to}T23:59:59Z`
  let cursor: string | null = null
  let orders = 0
  let gross = 0
  let paid = 0
  for (let page = 0; page < 20; page++) {
    const data: any = await shopifyGraphQL(SHOPIFY_ORDERS_COUNT_QUERY, { first: 200, after: cursor, query: filter })
    const nodes = data?.orders?.nodes || []
    for (const n of nodes) {
      orders += 1
      const g = parseFloat(n.totalPriceSet?.shopMoney?.amount || n.currentTotalPriceSet?.shopMoney?.amount || '0')
      gross += g
      if ((n.displayFinancialStatus || '').toUpperCase() === 'PAID') paid += g
    }
    if (!data?.orders?.pageInfo?.hasNextPage) break
    cursor = data.orders.pageInfo.endCursor
    if (!cursor) break
  }
  return { orders, gross, paid }
}

// ------------------------- Amazon -------------------------
async function amazonTotals(from: string, to: string) {
  const envErr = assertAmazonEnv()
  if (envErr) throw new Error(envErr.message)
  const marketplace = getMarketplaceId()
  const createdAfter = `${from}T00:00:00Z`
  // SP-API requires CreatedBefore to be ≥2 minutes before "now". Clamp if caller asked for today/future.
  const requestedBefore = new Date(`${to}T23:59:59Z`)
  const maxAllowed = new Date(Date.now() - 3 * 60 * 1000)
  const createdBefore = (requestedBefore > maxAllowed ? maxAllowed : requestedBefore).toISOString()

  let nextToken: string | undefined
  let orders = 0
  let gross = 0
  let shipped = 0

  for (let page = 0; page < 20; page++) {
    const params = new URLSearchParams({
      MarketplaceIds: marketplace,
      CreatedAfter: createdAfter,
      CreatedBefore: createdBefore,
      MaxResultsPerPage: '100',
    })
    if (nextToken) params.set('NextToken', nextToken)
    const data = await spApiGet<any>(`/orders/v0/orders?${params.toString()}`)
    const payload = data?.payload || data
    const list: any[] = payload?.Orders || []
    for (const o of list) {
      orders += 1
      const amount = parseFloat(o?.OrderTotal?.Amount || '0')
      gross += amount
      if ((o.OrderStatus || '').toLowerCase() === 'shipped') shipped += amount
    }
    nextToken = payload?.NextToken
    if (!nextToken) break
  }
  return { orders, gross, shipped }
}

// ------------------------- GET -------------------------
export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url)
    const today = new Date().toISOString().slice(0, 10)
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400_000).toISOString().slice(0, 10)
    const from = url.searchParams.get('from') || thirtyDaysAgo
    const to = url.searchParams.get('to') || today
    const skip = (url.searchParams.get('skip') || '').toLowerCase()

    const shopifyP = skip.includes('shopify')
      ? Promise.resolve({ skipped: true })
      : shopifyTotals(from, to).catch(e => ({ error: e?.message || String(e) }))
    const amazonP = skip.includes('amazon')
      ? Promise.resolve({ skipped: true })
      : amazonTotals(from, to).catch(e => ({ error: e?.message || String(e) }))

    // Local DB totals for comparison
    const localP = (async () => {
      const orders: any[] = await rest(
        `production_orders?select=platform,source,finalSellingPrice,sellingPrice,orderTotal,orderDate,createdAt,status&createdAt=gte.${from}&createdAt=lte.${to}T23:59:59&limit=20000`
      )
      const bank: any[] = await rest(
        `bank_transactions?select=credit,is_revenue,subcategory&is_revenue=eq.true&txn_date=gte.${from}&txn_date=lte.${to}&limit=20000`
      )
      const local = { shopify: { orders: 0, gross: 0 }, amazon: { orders: 0, gross: 0 } }
      for (const o of orders) {
        if ((o.status || '').toLowerCase().includes('cancel')) continue
        const src = `${o.platform || ''} ${o.source || ''}`.toLowerCase()
        const amt = Number(o.finalSellingPrice) || Number(o.sellingPrice) || Number(o.orderTotal) || 0
        if (src.includes('shopify')) { local.shopify.orders += 1; local.shopify.gross += amt }
        else if (src.includes('amazon')) { local.amazon.orders += 1; local.amazon.gross += amt }
      }
      const bankTotals = { shopify: 0, amazon: 0 }
      for (const b of bank) {
        const s = (b.subcategory || '').toLowerCase()
        const c = Number(b.credit) || 0
        if (/easebuzz|razorpay|shiprocket|gokwik|ecom refund/.test(s)) bankTotals.shopify += c
        else if (/amazon/.test(s)) bankTotals.amazon += c
      }
      return { local, bankTotals }
    })().catch(e => ({ error: e?.message || String(e) }))

    const [shopify, amazon, localRes] = await Promise.all([shopifyP, amazonP, localP])

    return NextResponse.json({
      ok: true,
      range: { from, to },
      shopify,
      amazon,
      local: 'local' in (localRes as any) ? (localRes as any).local : null,
      bankTotals: 'bankTotals' in (localRes as any) ? (localRes as any).bankTotals : null,
      localError: (localRes as any)?.error,
    })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}
