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
type LocationType = 'online' | 'fc' | 'br' | 'fba'
type Unit = {
  id: string
  barcode: string
  product_id: string | null
  item_name: string
  size: string | null
  sku: string | null
  unit_type: string
  current_quantity: number
  unit_of_measure: string
  status: string
  created_at: string
  locationSince?: string
}

type Item = {
  productId: string
  aggregateId: string
  name: string
  sku: string
  itemType: string
  pieces: number
  meters: number
  sizes: Record<string, number>
  costValue: number
  retailValue: number
  units: Unit[]
  createdAt: string | null
  imageUrl: string
  untrackedPieces: number
  untrackedMeters: number
  untrackedBySize: Record<string, number>
  averageDaysAtLocation: number | null
  oldestDaysAtLocation: number | null
  ageIsEstimate: boolean
  sold30Days: number
  sold90Days: number
  movementSpeed: 'fast' | 'steady' | 'slow'
}

const number = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0
const text = (value: unknown) => String(value ?? '').trim()
const identity = (value: unknown) => text(value).toLowerCase()
const object = (value: unknown): Row => value && typeof value === 'object' && !Array.isArray(value) ? value as Row : {}
const DAY_MS = 24 * 60 * 60 * 1000

function breakdown(value: unknown): Record<string, number> {
  return Object.fromEntries(Object.entries(object(value))
    .map(([size, quantity]) => [size, Math.max(0, number(quantity))])
    .filter(([, quantity]) => quantity > 0))
}

function breakdownTotal(value: Record<string, number>) {
  return Object.values(value).reduce((sum, quantity) => sum + quantity, 0)
}

async function allRows(client: SupabaseClient, table: string, columns: string): Promise<Row[]> {
  const rows: Row[] = []
  const pageSize = 1000
  for (let from = 0; from < 20000; from += pageSize) {
    const { data, error } = await client.from(table).select(columns).range(from, from + pageSize - 1)
    if (error) throw new Error(`${table}: ${error.message}`)
    rows.push(...((data || []) as Row[]))
    if (!data || data.length < pageSize) break
  }
  return rows
}

function itemFromRow(row: Row, type: LocationType): Item {
  const itemType = text(row.itemType || row.item_type || row.type) || 'Other'
  const isFabric = itemType.toLowerCase() === 'fabric'
  const sizes = breakdown(row.stockBreakdown || row.stock_breakdown || row.sizeBreakdown || row.size_breakdown)
  const pieces = isFabric ? 0 : breakdownTotal(sizes) || Math.max(0, number(row.quantity))
  const meters = isFabric ? Math.max(0, number(row.currentLength ?? row.current_length ?? row.stockMeters ?? row.meters)) : 0
  const cost = number(row.actualCostPerMeter ?? row.costPerMeter ?? row.cost_price ?? row.costPrice)
  const sellingPrice = number(row.sellingPrice ?? row.selling_price)
  const aggregateId = text(row.id)
  const productId = type === 'fc' || type === 'br' || type === 'fba' ? text(row.sourceFabricId) || aggregateId : aggregateId
  return {
    productId,
    aggregateId,
    name: text(row.name || row.websiteProductName || row.item_name) || 'Unnamed item',
    sku: text(row.sku || row.sourceSku),
    itemType,
    pieces,
    meters,
    sizes,
    costValue: (isFabric ? meters : pieces) * cost,
    retailValue: pieces * sellingPrice,
    units: [],
    createdAt: text(row.created_at || row.createdAt) || null,
    imageUrl: `/api/inventory/overview/image?type=${type}&id=${encodeURIComponent(aggregateId)}&productId=${encodeURIComponent(productId)}`,
    untrackedPieces: 0,
    untrackedMeters: 0,
    untrackedBySize: {},
    averageDaysAtLocation: null,
    oldestDaysAtLocation: null,
    ageIsEstimate: true,
    sold30Days: 0,
    sold90Days: 0,
    movementSpeed: 'slow',
  }
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner'].includes(session.role.toLowerCase())) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service is not configured' }, { status: 503 })

  const type = text(request.nextUrl.searchParams.get('type')).toLowerCase() as LocationType
  if (!['online', 'fc', 'br', 'fba'].includes(type)) {
    return NextResponse.json({ error: 'Invalid location type' }, { status: 400 })
  }

  try {
    let rows: Row[]
    if (type === 'online') {
      rows = await allRows(admin, 'fabrics', 'id,name,websiteProductName,type,sku,currentLength,stockBreakdown,costPerMeter,actualCostPerMeter,sellingPrice,created_at')
    } else if (type === 'fc' || type === 'br') {
      const [fcRows, onlineRows, historyRows] = await Promise.all([
        allRows(admin, 'fc_fabrics', 'id,store_id,created_at,name:data->>name,itemType:data->>itemType,sku:data->>sku,sourceFabricId:data->>sourceFabricId,sourceSku:data->>sourceSku,stockMeters:data->>stockMeters,quantity:data->>quantity,costPerMeter:data->>costPerMeter,costPrice:data->>costPrice,sellingPrice:data->>sellingPrice,stockBreakdown:data->stockBreakdown,sizeBreakdown:data->sizeBreakdown').then(rows => rows.filter(row => (row.store_id || 'fc') === type)),
        allRows(admin, 'fabrics', 'id,name,websiteProductName,sku,stockBreakdown'),
        allRows(admin, 'stock_history', 'fabric_id,type,notes'),
      ])
      rows = recoverFCStockBreakdowns(fcRows, onlineRows, historyRows.filter(row => row.type === 'SEND_TO_FC'))
    } else {
      rows = await allRows(admin, 'fba_inventory', 'id,created_at,name:data->>name,itemType:data->>itemType,sku:data->>sku,sourceFabricId:data->>sourceFabricId,sourceSku:data->>sourceSku,stockMeters:data->>stockMeters,quantity:data->>quantity,costPerMeter:data->>costPerMeter,costPrice:data->>costPrice,sellingPrice:data->>sellingPrice,stockBreakdown:data->stockBreakdown,sizeBreakdown:data->sizeBreakdown')
    }

    const items = rows.map(row => itemFromRow(row, type))
    let unitsQuery = admin.from('inventory_units')
      .select('id,barcode,product_id,item_name,size,sku,unit_type,current_quantity,unit_of_measure,status,created_at')
      .eq('location_type', type)
      .in('status', ['available', 'back_room'])
    const { data: units, error: unitsError } = await unitsQuery.order('created_at', { ascending: true })
    if (unitsError) throw new Error(`inventory_units: ${unitsError.message}`)

    const unitIds = (units || []).map(unit => unit.id)
    const [{ data: movementEvents, error: movementError }, historyRows] = await Promise.all([
      unitIds.length
        ? admin.from('inventory_events')
            .select('inventory_unit_id,event_type,to_location_type,to_location_id,occurred_at')
            .in('inventory_unit_id', unitIds)
            .in('event_type', ['received', 'location_move', 'transfer_in'])
            .order('occurred_at', { ascending: false })
        : Promise.resolve({ data: [], error: null }),
      allRows(admin, 'stock_history', 'fabric_id,type,qty_change,created_at'),
    ])
    if (movementError) throw new Error(`inventory_events: ${movementError.message}`)
    const locationSince = new Map<string, string>()
    for (const event of movementEvents || []) {
      const matchesLocation = event.to_location_type === type
      if (matchesLocation && !locationSince.has(event.inventory_unit_id)) locationSince.set(event.inventory_unit_id, event.occurred_at)
    }

    const itemsByProduct = new Map<string, Item>()
    const itemsBySku = new Map<string, Item | null>()
    const itemsByName = new Map<string, Item | null>()
    const addUniqueMatch = (matches: Map<string, Item | null>, key: string, item: Item) => {
      if (!key) return
      matches.set(key, matches.has(key) ? null : item)
    }
    for (const item of items) {
      if (item.productId) itemsByProduct.set(item.productId, item)
      if (item.aggregateId) itemsByProduct.set(item.aggregateId, item)
      addUniqueMatch(itemsBySku, identity(item.sku), item)
      addUniqueMatch(itemsByName, identity(item.name), item)
    }
    for (const unit of (units || []) as Unit[]) {
      const item = (unit.product_id ? itemsByProduct.get(unit.product_id) : undefined)
        || itemsBySku.get(identity(unit.sku))
        || itemsByName.get(identity(unit.item_name))
        || undefined
      if (item) item.units.push({ ...unit, locationSince: locationSince.get(unit.id) || unit.created_at })
    }

    const now = Date.now()
    const salesTypes = new Set(['ORDER_DEDUCT', 'ORDER_RESTORE', 'EXCHANGE_IN', 'EXCHANGE_OUT'])
    for (const item of items) {
      const trackedBySize = item.units.reduce<Record<string, number>>((counts, unit) => {
        if (unit.unit_type === 'fabric_roll' || unit.unit_type === 'fabric_cut') return counts
        const size = unit.size || 'FREE'
        counts[size] = (counts[size] || 0) + 1
        return counts
      }, {})
      item.untrackedBySize = Object.fromEntries(Object.entries(item.sizes)
        .map(([size, count]) => [size, Math.max(0, count - (trackedBySize[size] || 0))])
        .filter(([, count]) => count > 0))
      const trackedSized = Object.values(trackedBySize).reduce((sum, count) => sum + count, 0)
      item.untrackedPieces = Object.keys(item.sizes).length
        ? breakdownTotal(item.untrackedBySize)
        : Math.max(0, item.pieces - trackedSized)
      const trackedMeters = item.units
        .filter(unit => unit.unit_type === 'fabric_roll' || unit.unit_type === 'fabric_cut')
        .reduce((sum, unit) => sum + number(unit.current_quantity), 0)
      item.untrackedMeters = Math.max(0, item.meters - trackedMeters)

      const unitDays = item.units.map(unit => Math.max(0, Math.floor((now - new Date(unit.locationSince || unit.created_at).getTime()) / DAY_MS))).filter(Number.isFinite)
      if (unitDays.length) {
        item.averageDaysAtLocation = Math.round(unitDays.reduce((sum, days) => sum + days, 0) / unitDays.length)
        item.oldestDaysAtLocation = Math.max(...unitDays)
        item.ageIsEstimate = false
      } else if (item.createdAt) {
        const estimatedDays = Math.max(0, Math.floor((now - new Date(item.createdAt).getTime()) / DAY_MS))
        if (Number.isFinite(estimatedDays)) {
          item.averageDaysAtLocation = estimatedDays
          item.oldestDaysAtLocation = estimatedDays
        }
      }

      const productHistory = historyRows.filter(row => text(row.fabric_id) === item.productId && salesTypes.has(text(row.type)))
      const netSold = (days: number) => Math.max(0, -productHistory
        .filter(row => now - new Date(row.created_at).getTime() <= days * DAY_MS)
        .reduce((sum, row) => sum + number(row.qty_change), 0))
      item.sold30Days = netSold(30)
      item.sold90Days = netSold(90)
      item.movementSpeed = item.sold30Days >= 5 || item.sold90Days >= 12
        ? 'fast'
        : item.sold30Days >= 1 || item.sold90Days >= 3 ? 'steady' : 'slow'
    }

    return NextResponse.json({
      location: { type, id: null },
      items: items.sort((left, right) => left.name.localeCompare(right.name)),
      movementSupported: true,
    }, { headers: { 'Cache-Control': 'private, no-store, max-age=0' } })
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message }, { status: 500 })
  }
}