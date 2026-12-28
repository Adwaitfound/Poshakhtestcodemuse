import { NextRequest, NextResponse } from 'next/server'
import type { SupabaseClient } from '@supabase/supabase-js'
import { isOfflineAdmin, teamFail, teamRequestContext } from '@/lib/team-server'
import { canUseTeamStore } from '@/lib/team-access'
import { PRODUCT_CATEGORIES } from '@/lib/product-categories'
import {
  DEFAULT_STOCK_RULES, analyseStock, boughtTogether, checkoutHints, oldStockDiscountUsage, scanInsight, stockItemFromRow, stockOrderFromRow,
  transferSuggestions, validateStockRules, weeklySummary, type InsightItem, type InsightOrder, type InsightStore, type StockRules,
} from '@/lib/stock-insights'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
// Settings live as extra rows in offline_prices (the price loader only reads id 'config').
const RULES_ID = 'stock-insights'
const STATS_ID = 'stock-insights-stats'
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const stockFields = 'id,store_id,created_at,name:data->>name,itemType:data->>itemType,stockMeters:data->>stockMeters,quantity:data->>quantity,costPerMeter:data->>costPerMeter,costPrice:data->>costPrice,sellingPrice:data->>sellingPrice,invoiceId:data->>invoiceId,invoiceCode:data->>invoiceCode,vendorName:data->>vendorName,stockBreakdown:data->stockBreakdown,sizeBreakdown:data->sizeBreakdown,stockGroupId:data->>stockGroupId,stockGroupName:data->>stockGroupName,ungroupedName:data->>ungroupedName,colourName:data->>colourName,createdAt:data->>createdAt,receivedAt:data->>receivedAt,reorderPoint:data->>reorderPoint,sourceFabricId:data->>sourceFabricId'
const orderFields = 'id,created_at,storeId:list_data->>storeId,status:list_data->>status,appIntakeKind:list_data->>appIntakeKind,customerId:list_data->>customerId,phone:list_data->>phone,customerPhone:list_data->>customerPhone,createdAt:list_data->>createdAt,orderDate:list_data->>orderDate,relatedProductOrderId:data->>relatedProductOrderId,purchaseId:list_data->>purchaseId,items:list_data->items,garments:list_data->garments,discount:data->discount'

async function pages<T>(load: (from: number, to: number) => PromiseLike<{ data: unknown; error: { message: string } | null }>) {
  const rows: T[] = []
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await load(offset, offset + 999)
    if (error || !Array.isArray(data)) throw new Error(error?.message || 'Could not load stock data')
    rows.push(...data as T[])
    if (data.length < 1000) return rows
  }
}

async function loadRules(admin: SupabaseClient): Promise<StockRules> {
  const { data, error } = await admin.from('offline_prices').select('data').eq('id', RULES_ID).maybeSingle()
  if (error) throw new Error(error.message)
  try { return data?.data?.rules ? validateStockRules(data.data.rules) : DEFAULT_STOCK_RULES } catch { return DEFAULT_STOCK_RULES }
}

async function loadEverything(admin: SupabaseClient) {
  const [stockRows, orderRows, invoices, rules] = await Promise.all([
    pages<Record<string, unknown>>((from, to) => admin.from('fc_fabrics').select(stockFields).order('id').range(from, to)),
    pages<Record<string, unknown>>((from, to) => admin.from('offline_orders').select(orderFields).order('id').range(from, to)),
    pages<{ id: string; invoice_date: string }>((from, to) => admin.from('purchase_invoices').select('id,invoice_date').order('id').range(from, to)),
    loadRules(admin),
  ])
  const invoiceDates = Object.fromEntries(invoices.map(invoice => [invoice.id, invoice.invoice_date]))
  const items = stockRows.map(row => stockItemFromRow(row, invoiceDates)).filter((item): item is InsightItem => !!item)
  const categories = Object.fromEntries(items.map(item => [item.id, item.itemType]))
  const orders = orderRows.filter(row => row.appIntakeKind !== 'quote').map(row => stockOrderFromRow(row, categories)).filter((order): order is InsightOrder => !!order)
  const insights = analyseStock(items, orders, rules)
  return { orders, rules, insights, together: boughtTogether(orders, items, rules) }
}

async function readStats(admin: SupabaseClient) {
  const { data } = await admin.from('offline_prices').select('data').eq('id', STATS_ID).maybeSingle()
  return (data?.data?.suggestions || {}) as Record<string, { shown: number; added: number; label: string }>
}

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  const store = request.nextUrl.searchParams.get('storeId')
  const hints = request.nextUrl.searchParams.get('hints') === '1'
  const scan = request.nextUrl.searchParams.get('scan')
  if (scan !== null) {
    if (!['admin', 'owner', 'fc', 'staff', 'employee'].includes(String(session.role).toLowerCase())) return teamFail('Offline access required', 403)
    if (!/^[\w-]{1,80}$/.test(scan)) return teamFail('Invalid stock item')
    if (store && store !== 'fc' && store !== 'br') return teamFail('Choose FC or BR')
    try {
      const data = await loadEverything(admin)
      const preferred = store && canUseTeamStore(session, store) ? store as InsightStore : null
      const result = scanInsight(data.insights, data.together, scan, preferred, { size: request.nextUrl.searchParams.get('size') || '', admin: isOfflineAdmin(session) })
      // Staff see their own store's item in full; matching stock at the other store is only listed as "available elsewhere".
      if (!result || !isOfflineAdmin(session) && !canUseTeamStore(session, result.item.storeId)) return NextResponse.json({ insight: null }, { headers })
      return NextResponse.json({ insight: result }, { headers })
    } catch (error) {
      return teamFail(error instanceof Error ? error.message : 'Could not load stock insight', 503)
    }
  }
  if (hints) {
    if (!['admin', 'owner', 'fc', 'staff', 'employee'].includes(String(session.role).toLowerCase())) return teamFail('Offline access required', 403)
    if ((store !== 'fc' && store !== 'br') || !canUseTeamStore(session, store)) return teamFail('Choose an accessible store', 403)
  } else if (!isOfflineAdmin(session)) return teamFail('Administrator access required', 403)
  try {
    const data = await loadEverything(admin)
    if (hints) return NextResponse.json(checkoutHints(data.insights, data.together, store as InsightStore), { headers })
    const scope: InsightStore | 'all' = store === 'fc' || store === 'br' ? store : 'all'
    const transfers = transferSuggestions(data.insights)
    return NextResponse.json({
      rules: data.rules,
      items: data.insights.filter(item => scope === 'all' || item.storeId === scope),
      transfers: transfers.filter(move => scope === 'all' || move.from === scope || move.to === scope),
      together: { baskets: data.together.baskets, categories: data.together.categories.slice(0, 60), products: data.together.products.slice(0, 60) },
      discountUsage: oldStockDiscountUsage(data.orders, scope === 'all' ? undefined : scope),
      suggestionStats: await readStats(admin),
      summary: weeklySummary(data.insights, transfers, scope),
      ordersAnalysed: data.orders.filter(order => scope === 'all' || order.storeId === scope).length,
      generatedAt: new Date().toISOString(),
    }, { headers })
  } catch (error) {
    return teamFail(error instanceof Error ? error.message : 'Could not build stock insights', 503)
  }
}

export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  let body
  try { body = await request.json() } catch { return teamFail('Invalid JSON') }
  if (body?.event === 'shown' || body?.event === 'added') {
    const entries = Array.isArray(body.suggestions) ? body.suggestions.slice(0, 20) : []
    if (!entries.length || entries.some((entry: { key?: unknown; label?: unknown }) => typeof entry?.key !== 'string' || entry.key.length > 200 || typeof entry.label !== 'string' || entry.label.length > 200)) return teamFail('Invalid suggestion event')
    const stats = await readStats(admin)
    for (const entry of entries as { key: string; label: string }[]) {
      const current = stats[entry.key] || { shown: 0, added: 0, label: entry.label }
      current[body.event as 'shown' | 'added']++
      current.label = entry.label
      stats[entry.key] = current
    }
    const { error } = await admin.from('offline_prices').upsert({ id: STATS_ID, data: { suggestions: stats } })
    if (error) return teamFail('Could not record suggestion', 503)
    return NextResponse.json({ ok: true }, { headers })
  }
  if (!isOfflineAdmin(session)) return teamFail('Administrator access required', 403)
  let rules
  try { rules = validateStockRules(body?.rules) } catch (error) { return teamFail(error instanceof Error ? error.message : 'Invalid rules') }
  const { error } = await admin.from('offline_prices').upsert({ id: RULES_ID, data: { rules, updatedBy: session.name, updatedAt: new Date().toISOString() } })
  if (error) return teamFail(`Could not save rules: ${error.message}`, 503)
  return NextResponse.json({ rules }, { headers })
}

type StockFix = { id: string; receivedAt?: string | null; unitCost?: number | null; reorderPoint?: number | null; itemType?: string }
const guardedFields = ['itemType', 'stockGroupId', 'stockGroupVersion', 'stockMeters', 'quantity', 'stockBreakdown', 'sizeBreakdown']
const FIX_REFUSED = {
  fabric: 'Fabric (counted in metres) and piece items cannot be switched between each other. Create a separate item instead.',
  grouped: 'This item belongs to a product group. Change the category on the group in Stock so all its colours stay together.',
}

async function applyFix(admin: SupabaseClient, update: StockFix): Promise<true | false | keyof typeof FIX_REFUSED> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const { data: row, error } = await admin.from('fc_fabrics').select('id,data').eq('id', update.id).maybeSingle()
    if (error || !row) return false
    const current = (row.data || {}) as Record<string, unknown>
    const data = { ...current }
    const fabric = String(data.itemType || '').trim().toLowerCase() === 'fabric'
    if (update.itemType !== undefined && update.itemType !== String(current.itemType || '').trim()) {
      if (fabric) return 'fabric'
      if (current.stockGroupId) return 'grouped'
      data.itemType = update.itemType
    }
    if (update.receivedAt !== undefined) { if (update.receivedAt) data.receivedAt = `${update.receivedAt}T12:00:00+05:30`; else delete data.receivedAt }
    if (update.unitCost !== undefined) { const key = fabric ? 'costPerMeter' : 'costPrice'; if (update.unitCost === null) delete data[key]; else data[key] = update.unitCost }
    if (update.reorderPoint !== undefined) { if (update.reorderPoint === null) delete data.reorderPoint; else data.reorderPoint = update.reorderPoint }
    // Same optimistic guard as the Stock tab: never overwrite quantities that changed after this read.
    let write = admin.from('fc_fabrics').update({ data }).eq('id', update.id)
    const expected: Record<string, unknown> = {}
    for (const field of guardedFields) {
      if (current[field] == null) write = write.is(`data->>${field}`, null)
      else expected[field] = current[field]
    }
    const { data: saved, error: writeError } = await write.contains('data', expected).select('id')
    if (writeError) return false
    if (saved?.length) return true
  }
  return false
}

export async function PATCH(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  if (!isOfflineAdmin(session)) return teamFail('Administrator access required', 403)
  let body
  try { body = await request.json() } catch { return teamFail('Invalid JSON') }
  const updates: StockFix[] = Array.isArray(body?.updates) ? body.updates : []
  if (!updates.length || updates.length > 500) return teamFail('Send 1–500 stock updates')
  const today = new Date().toISOString().slice(0, 10)
  for (const update of updates) {
    if (!update || typeof update.id !== 'string' || !uuid.test(update.id)) return teamFail('Invalid stock item')
    if (update.receivedAt !== undefined && update.receivedAt !== null && (typeof update.receivedAt !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(update.receivedAt) || update.receivedAt > today || update.receivedAt < '2015-01-01')) return teamFail('Received dates must be real dates, not in the future')
    for (const key of ['unitCost', 'reorderPoint'] as const) {
      const value = update[key]
      if (value !== undefined && value !== null && (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 10_000_000)) return teamFail(`${key === 'unitCost' ? 'Cost' : 'Reorder level'} must be zero or more`)
    }
    if (update.itemType !== undefined) {
      if (typeof update.itemType !== 'string' || !update.itemType.trim() || update.itemType.trim().length > 60) return teamFail('Choose a category')
      update.itemType = update.itemType.trim()
    }
  }
  if (updates.some(update => update.itemType !== undefined)) {
    // Only categories from the shared product-type list (falls back to the built-in list before that table exists).
    const { data: types, error } = await admin.from('product_types').select('name')
    if (error && error.code !== 'PGRST205' && error.code !== '42P01') return teamFail('Could not check categories', 503)
    const known = new Set((error ? PRODUCT_CATEGORIES : (types || []).map(type => String(type.name).trim())).map(name => name.toLowerCase()))
    for (const update of updates) {
      if (update.itemType === undefined) continue
      if (update.itemType.toLowerCase() === 'fabric') return teamFail(FIX_REFUSED.fabric)
      if (!known.has(update.itemType.toLowerCase())) return teamFail(`Unknown category: ${update.itemType}`)
    }
  }
  let saved = 0
  const failed: string[] = []
  const refused = new Set<string>()
  for (const update of updates) {
    const result = await applyFix(admin, update)
    if (result === true) saved++
    else { failed.push(update.id); if (result) refused.add(FIX_REFUSED[result]) }
  }
  if (!saved && refused.size) return teamFail(Array.from(refused).join(' '), 409)
  return NextResponse.json({ saved, failed, ...(refused.size ? { refused: Array.from(refused) } : {}) }, { status: failed.length && !saved ? 503 : 200, headers })
}
