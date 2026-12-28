import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isOfflineAdmin, teamFail, teamRequestContext } from '@/lib/team-server'
import { stockSalesInsights, type InsightEvent, type InsightInvoice, type InsightPayment, type InsightRack, type InsightUnit, type InsightVendor } from '@/lib/stock-sales-insights'

export const dynamic = 'force-dynamic'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

async function pages<T>(fetchPage: (offset: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>): Promise<T[]> {
  const rows: T[] = []
  for (let offset = 0; ; offset += 500) {
    const result = await fetchPage(offset)
    if (result.error) throw new Error(result.error.message)
    rows.push(...result.data || [])
    if (!result.data || result.data.length < 500) return rows
  }
}

async function categoriesAndOrders(db: SupabaseClient, units: InsightUnit[], events: InsightEvent[]) {
  const categories: Record<string, string> = {}
  const orderStatuses: Record<string, string> = {}
  const productIds = Array.from(new Set(units.map(unit => unit.product_id).filter((id): id is string => !!id)))
  for (let offset = 0; offset < productIds.length; offset += 200) {
    const ids = productIds.slice(offset, offset + 200)
    const branchIds = ids.filter(id => uuid.test(id))
    const [online, branch] = await Promise.all([
      db.from('fabrics').select('id,type,productCategory').in('id', ids),
      branchIds.length ? db.from('fc_fabrics').select('id,itemType:data->>itemType').in('id', branchIds) : Promise.resolve({ data: [], error: null }),
    ])
    if (online.error || branch.error) throw new Error((online.error || branch.error)!.message)
    for (const product of online.data || []) categories[product.id] = String(product.productCategory || product.type || 'Unknown type')
    for (const product of branch.data || []) categories[product.id] = String(product.itemType || 'Unknown type')
  }
  const orderIds = Array.from(new Set(events.map(event => event.reference_id).filter((id): id is string => !!id)))
  for (let offset = 0; offset < orderIds.length; offset += 200) {
    const result = await db.from('offline_orders').select('id,status:data->>status').in('id', orderIds.slice(offset, offset + 200))
    if (result.error) throw new Error(result.error.message)
    for (const order of result.data || []) orderStatuses[order.id] = String(order.status || '')
  }
  return { categories, orderStatuses }
}

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  if (!isOfflineAdmin(context.session!)) return teamFail('Only owners and administrators can view stock and vendor insights', 403)
  const db = context.admin!
  const now = new Date()
  const cutoff = new Date(now.getTime() - 90 * 86400000).toISOString()
  try {
    const [units, events, invoiceRows, payments, vendors, rack] = await Promise.all([
      pages<InsightUnit>(offset => db.from('inventory_units').select('id,barcode,item_name,product_id,unit_type,current_quantity,status,location_type,purchase_invoice_id,created_at').order('id').range(offset, offset + 499)),
      pages<InsightEvent>(offset => db.from('inventory_events').select('inventory_unit_id,event_type,quantity_delta,reference_id,occurred_at').in('event_type', ['sold', 'quantity_adjustment', 'return_received']).in('reference_type', ['offline_bill', 'offline_order_edit']).gte('occurred_at', cutoff).order('id').range(offset, offset + 499)),
      pages<InsightInvoice>(offset => db.from('purchase_invoices').select('id,code,vendor_id,total,due_date,payment_type,status').order('id').range(offset, offset + 499)),
      pages<InsightPayment>(offset => db.from('purchase_invoice_payments').select('invoice_id,amount').order('id').range(offset, offset + 499)),
      pages<InsightVendor>(offset => db.from('vendors').select('id,name,is_internal').order('id').range(offset, offset + 499)),
      pages<InsightRack>(offset => db.from('inventory_rack_periods').select('inventory_unit_id,location_type,started_at').is('ended_at', null).order('id').range(offset, offset + 499)),
    ])
    const details = await categoriesAndOrders(db, units, events)
    return NextResponse.json(stockSalesInsights({ units, events, invoiceRows, payments, vendors, rack, now, ...details }), {
      headers: { 'Cache-Control': 'private, no-store' },
    })
  } catch (failure) {
    return teamFail(failure instanceof Error ? `Could not load stock insights: ${failure.message}` : 'Could not load stock insights', 503)
  }
}
