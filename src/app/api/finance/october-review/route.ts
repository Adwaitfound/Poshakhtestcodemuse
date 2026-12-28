import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { shopifyGraphQL } from '@/lib/shopify'
import { OCTOBER_QUERY, reconcileOctober, type OctoberShopifyOrder, type OctoberLocalOrder, type OctoberBankRow, type OctoberReceipt, type OctoberLedger } from '@/lib/october-reconciliation'
import type { ShippingEvent } from '@/lib/shipping-stats'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

export async function GET(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user || !['admin', 'owner'].includes(user.role)) return NextResponse.json({ error: 'Admin access required' }, { status: user ? 403 : 401 })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(), key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return NextResponse.json({ error: 'Review service is not configured' }, { status: 503 })
  const admin = createClient(url, key, { auth: { persistSession: false } })
  async function read<T>(table: string, columns: string) {
    const rows: T[] = []
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await admin.from(table).select(columns).order('id').range(offset, offset + 499)
      if (error) throw new Error(`Could not read ${table}: ${error.message}`)
      rows.push(...(data as T[] || []))
      if (!data || data.length < 500) return rows
    }
  }
  async function shopify() {
    const orders: OctoberShopifyOrder[] = []
    let after: string | null = null
    const cursors = new Set<string>()
    for (let page = 0; page < 50; page++) {
      const result: { orders: { nodes: OctoberShopifyOrder[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } = await shopifyGraphQL(OCTOBER_QUERY, { after })
      orders.push(...result.orders.nodes)
      if (!result.orders.pageInfo.hasNextPage) return orders
      after = result.orders.pageInfo.endCursor
      if (!after || cursors.has(after)) throw new Error('October Shopify pagination did not advance')
      cursors.add(after)
    }
    throw new Error('October exceeds 5000 Shopify orders; no incomplete totals were published')
  }
  try {
    const [live, locals, bank, receipts, events, ledger] = await Promise.all([
      shopify(),
      read<OctoberLocalOrder>('production_orders', 'id,shopifyOrderId,orderNumber,platform,orderDate,createdAt,status,quantity,productionCostPerPiece,stitchingCost,fabricCost,finalSellingPrice,items'),
      read<OctoberBankRow>('bank_transactions', 'id,txn_date,reference,particulars,account,credit,debit,subcategory,is_owner_capital,is_internal_transfer'),
      read<OctoberReceipt>('tailor_production_costing_receipts', 'id,data'),
      read<ShippingEvent>('courier_tracking_events', 'id,payload,state,error,received_at'),
      (async () => {
        const rows: OctoberLedger[] = []
        for (let offset = 0; ; offset += 500) {
          const { data, error } = await admin.from('tailor_floor_documents')
            .select('document_id,date:data->>date,qcStatus:data->>qcStatus,type:data->>type,product:data->>product,tailor:data->>tailor,amount:data->amount,note:data->>note,periodStart:data->>periodStart,periodEnd:data->>periodEnd,deletedAt:data->>deletedAt,voidedAt:data->>voidedAt')
            .eq('collection_name', 'ledger').gte('data->>date', '2026-10-01').lt('data->>date', '2026-11-01')
            .or('and(data->>type.eq.production,data->>qcStatus.eq.approved),data->>type.eq.payment')
            .order('document_id').range(offset, offset + 499)
          if (error) throw new Error(`Could not read tailor ledger: ${error.message}`)
          rows.push(...(data || []).map(({ document_id, ...fields }) => {
            const amount = fields.amount
            if (amount !== null && typeof amount !== 'number' && typeof amount !== 'string') throw new Error('Invalid tailor ledger amount')
            return { document_id, data: { ...fields, amount } }
          }))
          if (!data || data.length < 500) return rows
        }
      })(),
    ])
    const review = reconcileOctober(live, locals, bank, receipts, true, ledger)
    const rows = review.rows.map(row => {
      const number = row.number.replace(/^#/, '')
      const related = events.filter(event => event.payload.order_id.replace(/^#/, '') === number || row.awbs.includes(event.payload.awb))
      const latest = new Map<string, ShippingEvent>()
      for (const event of related) {
        const previous = latest.get(event.payload.awb)
        if (!previous || event.received_at > previous.received_at) latest.set(event.payload.awb, event)
      }
      const tracking = Array.from(latest.values()).map(event => ({
        awb: event.payload.awb, status: event.payload.current_status, receivedAt: event.received_at,
        identityMatched: row.awbs.includes(event.payload.awb) && event.payload.order_id.replace(/^#/, '') === number,
        processingState: event.state,
      }))
      const issues = [...row.issues]
      if (!tracking.length) issues.push('No courier tracking callback evidence')
      if (tracking.some(event => !event.identityMatched)) issues.push('Shopify and courier AWB/order identity need review')
      if (tracking.some(event => /DELIVERED/.test(event.status) && !/RTO|RETURN/.test(event.status)) && row.fulfillmentStatus === 'UNFULFILLED') issues.push('Courier delivery conflicts with Shopify unfulfilled status')
      return { ...row, issues, tracking }
    })
    return NextResponse.json({ ...review, rows, refreshedAt: new Date().toISOString(), readOnly: true }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('October reconciliation failed:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'October review could not be completed. A source failed or returned incomplete data; no financial totals were assumed. Retry or check source access.' }, { status: 503 })
  }
}
