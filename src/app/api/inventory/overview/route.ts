import { NextRequest, NextResponse } from 'next/server'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { recoverFCStockBreakdowns } from '@/lib/fc-inventory-normalization'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null

type Row = Record<string, any>
type LocationSummary = {
  key: string
  name: string
  type: 'online' | 'fc' | 'br' | 'fba'
  pieces: number
  meters: number
  skus: number
  costValue: number
  retailValue: number
}

const number = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0
const object = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
const text = (value: unknown) => String(value ?? '').trim()

function breakdownQuantity(value: unknown): number {
  return Object.values(object(value)).reduce((sum, quantity) => sum + Math.max(0, number(quantity)), 0)
}

function inventoryNumbers(row: Row): { pieces: number; meters: number; costValue: number; retailValue: number } {
  const data = { ...object(row.data), ...row }
  const type = text(data.item_type || data.itemType || data.type).toLowerCase()
  const isFabric = type === 'fabric' || type === 'fabric_roll' || type === 'fabric cut'
  const breakdown = data.stockBreakdown || data.stock_breakdown || data.sizeBreakdown || data.size_breakdown
  const pieces = isFabric ? 0 : breakdownQuantity(breakdown) || Math.max(0, number(data.quantity))
  const meters = isFabric ? Math.max(0, number(data.currentLength ?? data.current_length ?? data.stockMeters ?? data.stock_meters ?? data.meters)) : 0
  const unitCost = number(data.actualCostPerMeter ?? data.actual_cost_per_meter ?? data.costPerMeter ?? data.cost_per_meter ?? data.costPrice ?? data.cost_price)
  const sellingPrice = number(data.sellingPrice ?? data.selling_price)
  const stockAmount = isFabric ? meters : pieces
  return { pieces, meters, costValue: stockAmount * unitCost, retailValue: pieces * sellingPrice }
}

async function allRows(client: SupabaseClient, table: string, columns: string): Promise<Row[]> {
  const rows: Row[] = []
  const pageSize = 1000
  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await client.from(table).select(columns).range(from, from + pageSize - 1)
    if (error) {
      if (error.code === '42P01') return []
      throw new Error(`${table}: ${error.message}`)
    }
    rows.push(...((data || []) as Row[]))
    if (!data || data.length < pageSize) break
  }
  return rows
}

function summarize(key: string, name: string, type: LocationSummary['type'], rows: Row[]): LocationSummary {
  const totals = rows.reduce<{ pieces: number; meters: number; costValue: number; retailValue: number }>((sum, row) => {
    const values = inventoryNumbers(row)
    sum.pieces += values.pieces
    sum.meters += values.meters
    sum.costValue += values.costValue
    sum.retailValue += values.retailValue
    return sum
  }, { pieces: 0, meters: 0, costValue: 0, retailValue: 0 })
  return { key, name, type, skus: rows.length, ...totals }
}

function orderRevenue(order: Row): number {
  return Math.max(0, number(order.finalSellingPrice ?? order.final_selling_price ?? order.orderTotal ?? order.order_total ?? order.sellingPrice ?? order.selling_price ?? order.amount))
}

function orderDate(order: Row): Date | null {
  const raw = order.orderDate ?? order.order_date ?? order.createdAt ?? order.created_at ?? order.importedAt ?? order.imported_at
  if (!raw) return null
  const date = new Date(raw)
  return Number.isNaN(date.getTime()) ? null : date
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner'].includes(session.role.toLowerCase())) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service is not configured' }, { status: 503 })

  try {
    const [onlineRows, rawFCRows, fbaRows, unitRows, orderRows, stockHistoryRows] = await Promise.all([
      allRows(admin, 'fabrics', 'id,name,websiteProductName,type,sku,sellingPrice,stockBreakdown,currentLength,costPerMeter,actualCostPerMeter'),
      allRows(admin, 'fc_fabrics', 'id,store_id,name:data->>name,itemType:data->>itemType,sku:data->>sku,sourceFabricId:data->>sourceFabricId,stockMeters:data->>stockMeters,quantity:data->>quantity,costPerMeter:data->>costPerMeter,costPrice:data->>costPrice,sellingPrice:data->>sellingPrice,stockBreakdown:data->stockBreakdown,sizeBreakdown:data->sizeBreakdown'),
      allRows(admin, 'fba_inventory', 'id,data'),
      allRows(admin, 'inventory_units', 'id,unit_type,current_quantity,status,location_type,location_id'),
      allRows(admin, 'production_orders', 'id,status,finalSellingPrice,orderTotal,sellingPrice,amount,orderDate,createdAt,created_at,importedAt'),
      allRows(admin, 'stock_history', 'fabric_id,type,notes').then(rows => rows.filter(row => row.type === 'SEND_TO_FC')),
    ])
    const fcRows = recoverFCStockBreakdowns(rawFCRows.filter(row => (row.store_id || 'fc') === 'fc'), onlineRows, stockHistoryRows)
    const brRows = rawFCRows.filter(row => row.store_id === 'br')

    const locations: LocationSummary[] = [
      summarize('online', 'Online Warehouse', 'online', onlineRows),
      summarize('fc', 'PoshakhFC Offline Store', 'fc', fcRows),
      summarize('br', 'Poshakh BR Offline Store', 'br', brRows),
      summarize('fba', 'Amazon FBA', 'fba', fbaRows),
    ]

    const company = locations.reduce((sum, location) => ({
      pieces: sum.pieces + location.pieces,
      meters: sum.meters + location.meters,
      skus: sum.skus + location.skus,
      costValue: sum.costValue + location.costValue,
      retailValue: sum.retailValue + location.retailValue,
    }), { pieces: 0, meters: 0, skus: 0, costValue: 0, retailValue: 0 })

    const activeStatuses = new Set(['available', 'reserved', 'in_transit', 'on_rack', 'back_room', 'fitting_room', 'returned', 'inspection'])
    const activeUnits = unitRows.filter(unit => ['online', 'fc', 'br', 'fba'].includes(text(unit.location_type)) && activeStatuses.has(text(unit.status)))
    const trackedPieces = activeUnits.filter(unit => unit.unit_type !== 'fabric_roll' && unit.unit_type !== 'fabric_cut').length
    const trackedMeters = activeUnits.filter(unit => unit.unit_type === 'fabric_roll' || unit.unit_type === 'fabric_cut').reduce((sum, unit) => sum + number(unit.current_quantity), 0)
    const trackedByLocation = activeUnits.reduce<Record<string, number>>((counts, unit) => {
      const key = text(unit.location_type) || 'unknown'
      counts[key] = (counts[key] || 0) + (unit.unit_type === 'fabric_roll' || unit.unit_type === 'fabric_cut' ? number(unit.current_quantity) : 1)
      return counts
    }, {})

    const nonCancelledOrders = orderRows.filter(order => !['cancelled', 'canceled'].includes(text(order.status).toLowerCase()))
    const now = new Date()
    const monthStart = new Date(now.getFullYear(), now.getMonth(), 1)
    const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate())
    const sales = {
      allTimeOrders: nonCancelledOrders.length,
      allTimeRevenue: nonCancelledOrders.reduce((sum, order) => sum + orderRevenue(order), 0),
      monthOrders: nonCancelledOrders.filter(order => (orderDate(order)?.getTime() || 0) >= monthStart.getTime()).length,
      monthRevenue: nonCancelledOrders.filter(order => (orderDate(order)?.getTime() || 0) >= monthStart.getTime()).reduce((sum, order) => sum + orderRevenue(order), 0),
      todayOrders: nonCancelledOrders.filter(order => (orderDate(order)?.getTime() || 0) >= todayStart.getTime()).length,
      todayRevenue: nonCancelledOrders.filter(order => (orderDate(order)?.getTime() || 0) >= todayStart.getTime()).reduce((sum, order) => sum + orderRevenue(order), 0),
    }

    return NextResponse.json({
      generatedAt: new Date().toISOString(),
      company,
      locations: locations.map(location => ({ ...location, tracked: trackedByLocation[location.key] || 0 })),
      physicalTracking: { trackedPieces, trackedMeters },
      sales,
    })
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 })
  }
}
