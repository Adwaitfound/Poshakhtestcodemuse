import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { assertAmazonEnv, getMarketplaceId, spApiGet } from '@/lib/amazon-client'
import { AmazonOrder, AmazonOrderItem, mapAmazonOrder, upsertAmazonRow } from '@/lib/amazon-mappers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!
const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })

interface OrdersResponse {
  payload: {
    Orders: AmazonOrder[]
    NextToken?: string
    LastUpdatedBefore?: string
    CreatedBefore?: string
  }
}

interface OrderItemsResponse {
  payload: {
    OrderItems: AmazonOrderItem[]
    NextToken?: string
    AmazonOrderId: string
  }
}

interface BuyerInfoResponse {
  payload: {
    BuyerEmail?: string
    BuyerName?: string
    BuyerCounty?: string
    BuyerTaxInfo?: unknown
    PurchaseOrderNumber?: string
  }
}

interface OrderAddressResponse {
  payload: {
    AmazonOrderId: string
    ShippingAddress?: {
      Name?: string
      AddressLine1?: string
      AddressLine2?: string
      AddressLine3?: string
      City?: string
      County?: string
      District?: string
      StateOrRegion?: string
      PostalCode?: string
      CountryCode?: string
      Phone?: string
    }
  }
}

async function fetchOrderItems(orderId: string): Promise<AmazonOrderItem[]> {
  const items: AmazonOrderItem[] = []
  let nextToken: string | undefined
  for (let page = 0; page < 10; page++) {
    const res = await spApiGet<OrderItemsResponse>(`/orders/v0/orders/${orderId}/orderItems`, {
      NextToken: nextToken,
    })
    items.push(...(res.payload.OrderItems || []))
    nextToken = res.payload.NextToken
    if (!nextToken) break
    await new Promise(r => setTimeout(r, 600)) // rate limit: ~2 req/sec
  }
  return items
}

// Buyer PII (name + email). Requires PII-approved SP-API app; silently fails if not granted.
async function fetchBuyerInfo(orderId: string): Promise<BuyerInfoResponse['payload'] | null> {
  try {
    const res = await spApiGet<BuyerInfoResponse>(`/orders/v0/orders/${orderId}/buyerInfo`)
    return res.payload || null
  } catch (e) {
    console.warn(`[amazon] buyerInfo fetch failed for ${orderId}:`, e instanceof Error ? e.message : String(e))
    return null
  }
}

// Shipping address (PII). Requires PII-approved SP-API app; silently fails if not granted.
async function fetchOrderAddress(orderId: string): Promise<OrderAddressResponse['payload']['ShippingAddress'] | null> {
  try {
    const res = await spApiGet<OrderAddressResponse>(`/orders/v0/orders/${orderId}/address`)
    return res.payload?.ShippingAddress || null
  } catch (e) {
    console.warn(`[amazon] address fetch failed for ${orderId}:`, e instanceof Error ? e.message : String(e))
    return null
  }
}

// Query params:
//   since=ISO timestamp      -> LastUpdatedAfter explicit
//   sinceMinutes=N           -> LastUpdatedAfter N minutes ago (for cron)
//   days=N                   -> LastUpdatedAfter N days ago (historical backfill; max 540)
//   createdSince=ISO         -> use CreatedAfter instead of LastUpdatedAfter
//   pages=N                  -> max order pages (default 5, max 20)
//   skipPII=1                -> don't fetch buyer/address (faster; for quick re-syncs)
export async function GET(req: Request) {
  try {
    const envErr = assertAmazonEnv()
    if (envErr) {
      return NextResponse.json({ ok: false, message: envErr.message }, { status: 500 })
    }

    const secret = process.env.CRON_SECRET?.trim()
    const provided = req.headers.get('x-cron-secret')?.trim() ||
                     req.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim()
    if (secret && provided !== secret) {
      return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 })
    }

    const url = new URL(req.url)
    const sinceParam = url.searchParams.get('since')
    const sinceMinutesParam = url.searchParams.get('sinceMinutes')
    const daysParam = url.searchParams.get('days')
    const createdSinceParam = url.searchParams.get('createdSince')
    const skipPII = url.searchParams.get('skipPII') === '1'

    const since = sinceParam
      ? new Date(sinceParam)
      : sinceMinutesParam
        ? new Date(Date.now() - Math.max(1, parseInt(sinceMinutesParam, 10)) * 60 * 1000)
        : daysParam
          ? new Date(Date.now() - Math.min(540, Math.max(1, parseInt(daysParam, 10))) * 24 * 60 * 60 * 1000)
          : new Date(Date.now() - 72 * 60 * 60 * 1000)
    const useCreatedAfter = !!createdSinceParam
    const createdAfter = createdSinceParam ? new Date(createdSinceParam) : null
    const maxPages = Math.min(20, Math.max(1, parseInt(url.searchParams.get('pages') || '5', 10)))

    let nextToken: string | undefined
    let totalFetched = 0
    const totals = { inserted: 0, updated: 0, skipped: 0 }

    for (let page = 0; page < maxPages; page++) {
      const params: Record<string, string | undefined> = nextToken
        ? { NextToken: nextToken }
        : useCreatedAfter
          ? {
              MarketplaceIds: getMarketplaceId(),
              CreatedAfter: (createdAfter as Date).toISOString(),
            }
          : {
              MarketplaceIds: getMarketplaceId(),
              LastUpdatedAfter: since.toISOString(),
            }
      const res = await spApiGet<OrdersResponse>('/orders/v0/orders', params)
      const orders = res.payload.Orders || []
      totalFetched += orders.length

      for (const order of orders) {
        const items = await fetchOrderItems(order.AmazonOrderId)

        // Fetch PII unless already present on the order payload or explicitly skipped.
        if (!skipPII) {
          if (!order.BuyerInfo || (!order.BuyerInfo.BuyerName && !order.BuyerInfo.BuyerEmail)) {
            const buyer = await fetchBuyerInfo(order.AmazonOrderId)
            if (buyer) {
              order.BuyerInfo = {
                BuyerEmail: buyer.BuyerEmail,
                BuyerName: buyer.BuyerName,
              }
            }
            await new Promise(r => setTimeout(r, 300))
          }
          if (!order.ShippingAddress || !order.ShippingAddress.AddressLine1) {
            const addr = await fetchOrderAddress(order.AmazonOrderId)
            if (addr) order.ShippingAddress = addr
            await new Promise(r => setTimeout(r, 300))
          }
        }

        const row = mapAmazonOrder(order, items)
        const result = await upsertAmazonRow(supabaseAdmin, row)
        totals[result]++
        // Orders API limit: ~6 req/min steady, so space calls
        await new Promise(r => setTimeout(r, 600))
      }

      nextToken = res.payload.NextToken
      if (!nextToken) break
      await new Promise(r => setTimeout(r, 1000))
    }

    try {
      await supabaseAdmin.from('sync_logs').insert({
        type: 'amazon_api_sync',
        status: 'success',
        timestamp: new Date().toISOString(),
        amazonOrdersSync: totalFetched,
        amazonOrdersImported: totals.inserted + totals.updated,
      })
    } catch { /* non-critical */ }

    return NextResponse.json({
      ok: true,
      window: useCreatedAfter ? 'CreatedAfter' : 'LastUpdatedAfter',
      since: useCreatedAfter ? (createdAfter as Date).toISOString() : since.toISOString(),
      pages: maxPages,
      skipPII,
      fetched: totalFetched,
      ...totals,
    })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('Amazon sync failed:', msg)
    try {
      await supabaseAdmin.from('sync_logs').insert({
        type: 'amazon_api_sync',
        status: 'error',
        timestamp: new Date().toISOString(),
        error: msg.slice(0, 500),
      })
    } catch { /* non-critical */ }
    return NextResponse.json({ ok: false, message: msg }, { status: 500 })
  }
}
