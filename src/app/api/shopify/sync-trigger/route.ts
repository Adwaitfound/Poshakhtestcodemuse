import { NextResponse } from 'next/server'
import { GET as syncOrders } from '../sync-orders/route'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

/**
 * Thin server-side wrapper that lets the authenticated app UI trigger a Shopify
 * sync without exposing CRON_SECRET to the browser.
 *
 * Same-origin check blocks external callers. The underlying /api/shopify/sync-orders
 * route is still protected by CRON_SECRET for direct calls.
 */
export async function POST(req: Request) {
  try {
    // Same-origin guard
    const origin = req.headers.get('origin') || ''
    const host = req.headers.get('host') || ''
    if (origin && host && !origin.includes(host)) {
      return NextResponse.json({ ok: false, message: 'Forbidden' }, { status: 403 })
    }

    const secret = process.env.CRON_SECRET?.trim()
    if (!secret) {
      return NextResponse.json({ ok: false, message: 'CRON_SECRET not configured' }, { status: 500 })
    }

    // Pass-through query params (pages, limit, since)
    const incoming = new URL(req.url)
    const forwardUrl = new URL(incoming.toString())
    forwardUrl.pathname = '/api/shopify/sync-orders'

    const forgedReq = new Request(forwardUrl.toString(), {
      method: 'GET',
      headers: { 'x-cron-secret': secret },
    })

    const res = await syncOrders(forgedReq)
    const body = await res.json()
    return NextResponse.json(body, { status: res.status })
  } catch (err) {
    return NextResponse.json(
      { ok: false, message: err instanceof Error ? err.message : 'Sync trigger failed' },
      { status: 500 }
    )
  }
}
