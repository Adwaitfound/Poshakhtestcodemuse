import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { shopifyGraphQL } from '@/lib/shopify'
import {
  ORDERS_QUERY,
  mapOrder,
  upsertShopifyRow,
  ShopifyOrder,
} from '@/lib/shopify-mappers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false },
})

async function upsertOrders(rows: Record<string, unknown>[]): Promise<{ inserted: number; updated: number; skipped: number }> {
  let inserted = 0, updated = 0, skipped = 0
  for (const row of rows) {
    const res = await upsertShopifyRow(supabaseAdmin, row)
    if (res === 'inserted') inserted++
    else if (res === 'updated') updated++
    else skipped++
  }
  return { inserted, updated, skipped }
}

// Query params:
//   since=ISO timestamp  -> only pull orders updated_at >= since (defaults to 72h ago)
//   limit=N              -> max orders per page (default 50, max 250)
//   pages=N              -> max pages to fetch (default 5, max 20)
export async function GET(req: Request) {
  try {
    const secret = process.env.CRON_SECRET?.trim()
    const provided = req.headers.get('x-cron-secret')?.trim() ||
                     req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
    if (secret && provided !== secret) {
      return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 })
    }

    const url = new URL(req.url)
    const sinceParam = url.searchParams.get('since')
    const since = sinceParam
      ? new Date(sinceParam)
      : new Date(Date.now() - 72 * 60 * 60 * 1000)
    const pageSize = Math.min(250, Math.max(10, parseInt(url.searchParams.get('limit') || '50', 10)))
    const maxPages = Math.min(20, Math.max(1, parseInt(url.searchParams.get('pages') || '5', 10)))

    const queryFilter = `updated_at:>=${since.toISOString()}`
    let cursor: string | null = null
    let totalFetched = 0
    const totals = { inserted: 0, updated: 0, skipped: 0 }

    for (let page = 0; page < maxPages; page++) {
      const data: {
        orders: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: ShopifyOrder[] }
      } = await shopifyGraphQL(ORDERS_QUERY, { first: pageSize, after: cursor, query: queryFilter })

      const nodes = data.orders.nodes || []
      totalFetched += nodes.length

      if (nodes.length > 0) {
        const rows = nodes.map(mapOrder)
        const res = await upsertOrders(rows)
        totals.inserted += res.inserted
        totals.updated += res.updated
        totals.skipped += res.skipped
      }

      if (!data.orders.pageInfo.hasNextPage) break
      cursor = data.orders.pageInfo.endCursor
      if (!cursor) break
    }

    try {
      await supabaseAdmin.from('sync_logs').insert({
        type: 'shopify_api_sync',
        status: 'success',
        timestamp: new Date().toISOString(),
        shopifyOrdersSync: totalFetched,
        shopifyOrdersImported: totals.inserted + totals.updated,
      })
    } catch { /* non-critical */ }

    return NextResponse.json({
      ok: true,
      since: since.toISOString(),
      fetched: totalFetched,
      ...totals,
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('Shopify sync failed:', msg)
    try {
      await supabaseAdmin.from('sync_logs').insert({
        type: 'shopify_api_sync',
        status: 'error',
        timestamp: new Date().toISOString(),
        error: msg.slice(0, 500),
      })
    } catch { /* non-critical */ }
    return NextResponse.json({ ok: false, message: msg }, { status: 500 })
  }
}
