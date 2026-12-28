import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const db = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const DATE = /^\d{4}-\d{2}-\d{2}$/

// Profit per FC/BR readymade bill: revenue from the bill, cost from the purchase cost of the barcodes it sold.
export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner'].includes(session.role)) return NextResponse.json({ error: 'Administrator access required' }, { status: 403 })
  if (!db) return NextResponse.json({ error: 'Profit service unavailable' }, { status: 503 })
  const params = request.nextUrl.searchParams
  const from = params.get('from') || new Date(Date.now() - 30 * 86400000).toISOString().slice(0, 10)
  const to = params.get('to') || new Date().toISOString().slice(0, 10)
  const store = params.get('store') || 'all'
  if (!DATE.test(from) || !DATE.test(to) || !['all', 'fc', 'br'].includes(store)) return NextResponse.json({ error: 'Invalid filters' }, { status: 400 })

  let query = db.from('offline_orders').select('id,data,created_at').in('list_data->>orderType', ['readymade', 'combined']).gte('created_at', `${from}T00:00:00+05:30`).lte('created_at', `${to}T23:59:59+05:30`).order('created_at', { ascending: false }).limit(1000)
  query = query.neq('list_data->>status', 'Cancelled')
  if (store !== 'all') query = query.eq('list_data->>storeId', store)
  const { data: bills, error } = await query
  if (error) return NextResponse.json({ error: error.message }, { status: 503 })
  const billIds = (bills || []).map(bill => bill.id)

  const events: any[] = []
  for (let index = 0; index < billIds.length; index += 200) {
    const { data, error: eventError } = await db.from('inventory_events').select('reference_id,inventory_unit_id,quantity_delta,event_type').eq('reference_type', 'offline_bill').in('reference_id', billIds.slice(index, index + 200)).in('event_type', ['sold', 'quantity_adjustment'])
    if (eventError) return NextResponse.json({ error: eventError.message }, { status: 503 })
    events.push(...(data || []))
  }
  const unitIds = Array.from(new Set(events.map(event => event.inventory_unit_id).filter(Boolean)))
  const units = new Map<string, any>()
  for (let index = 0; index < unitIds.length; index += 200) {
    const { data, error: unitError } = await db.from('inventory_units').select('id,unit_cost,cost_status').in('id', unitIds.slice(index, index + 200))
    if (unitError) return NextResponse.json({ error: unitError.code === '42703' ? 'Vendor invoice setup is pending' : unitError.message }, { status: 503 })
    for (const unit of data || []) units.set(unit.id, unit)
  }

  const rows = (bills || []).map(bill => {
    const revenue = Number(bill.data?.totalBill ?? bill.data?.totalAmount ?? 0)
    let cost = 0
    let pieces = 0
    let uncosted = bill.data?.orderType === 'combined' ? (bill.data?.garments?.length || 1) : 0
    for (const event of events.filter(item => item.reference_id === bill.id)) {
      const unit = units.get(event.inventory_unit_id)
      const quantity = Math.abs(Number(event.quantity_delta || 0)) || 1
      pieces += 1
      if (unit?.cost_status === 'set' && unit.unit_cost !== null) cost += Number(unit.unit_cost) * quantity
      else uncosted += 1
    }
    const complete = pieces > 0 && uncosted === 0
    return {
      id: bill.id, orderNumber: bill.data?.orderNumber || bill.id, storeId: bill.data?.storeId || 'fc', customerName: bill.data?.customerName || '', createdAt: bill.created_at,
      revenue, cost: Math.round(cost * 100) / 100, pieces, uncosted, complete,
      profit: complete ? Math.round((revenue - cost) * 100) / 100 : null,
      marginPct: complete && revenue > 0 ? Math.round(((revenue - cost) / revenue) * 1000) / 10 : null,
    }
  })
  const complete = rows.filter(row => row.complete)
  const totals = {
    bills: rows.length, revenue: rows.reduce((sum, row) => sum + row.revenue, 0),
    costedBills: complete.length, costedRevenue: complete.reduce((sum, row) => sum + row.revenue, 0),
    cost: complete.reduce((sum, row) => sum + row.cost, 0), profit: complete.reduce((sum, row) => sum + (row.profit || 0), 0),
  }
  return NextResponse.json({ from, to, store, totals, bills: rows }, { headers: { 'Cache-Control': 'private, no-store' } })
}
