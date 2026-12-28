// Helpers used by Shopify + Amazon sync to auto-link orders to an inventory
// outfit and deduct stock on the matching size. Idempotent: sets
// `stockDeductedAt` on the order row the first time stock is decremented so
// subsequent syncs don't double-count.

import { logStockChange, type StockHistoryType } from './stockHistory'
import { resolveOnlineSku, onlineProductIsMapped } from './online-sku-store'
import { resolveListingTitle } from './listing-combinations-store'

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

export interface OutfitRow {
  id: string
  name: string | null
  sku?: string | null
  canonicalSize?: string
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  stockBreakdown?: Record<string, any> | null
}

function clean(s?: string | null): string {
  return (s || '').trim()
}

function normalizeSize(s?: string | null): string | null {
  const v = clean(s).toUpperCase()
  if (!v) return null
  // Strip "Size: XL" → "XL"
  const m = v.match(/\b(XXS|XS|S|M|L|XL|XXL|XXXL|FREE|FREESIZE)\b/)
  return m ? m[1].replace('FREESIZE', 'FREE') : v
}

/**
 * Extract size from a SKU string with trailing size tokens like
 * KURT-HLTR-RED_S, TOP-CAMI-XL, OUTFIT.L. Returns null if none found.
 */
export function sizeFromSku(sku?: string | null): string | null {
  let v = clean(sku).toUpperCase()
  if (!v) return null
  // Strip Amazon channel suffixes (e.g. KURT-HLTR-RED_S_FBA → KURT-HLTR-RED_S)
  v = v.replace(/[_\-](FBA|MFN|AFN|FBM)$/i, '')
  // Find size token at end or after a separator
  const m = v.match(/[_\-.\s](XXS|XS|S|M|L|XL|XXL|XXXL|FREE|FREESIZE)$/)
  if (m) return m[1].replace('FREESIZE', 'FREE')
  return null
}

/**
 * Pull a size hint from a title like "...| Size: XL" or "... XL".
 */
export function sizeFromTitle(title?: string | null): string | null {
  const v = clean(title).toUpperCase()
  if (!v) return null
  const m = v.match(/\b(?:SIZE[:\s]+)?(XXS|XS|S|M|L|XL|XXL|XXXL|FREE\s?SIZE)\b(?!\w)/)
  if (m) return m[1].replace(/\s/g, '').replace('FREESIZE', 'FREE')
  return null
}

/**
 * Try exact, partial, and SKU-based lookup against `fabrics` outfit rows.
 * Returns null if nothing confidently matches.
 */
export async function findOutfitByTitle(
  supabaseAdmin: Any,
  titleOrSku: string | null | undefined,
  sku?: string | null,
  platform?: string | null,
): Promise<OutfitRow | null> {
  const title = clean(titleOrSku)
  const skuClean = clean(sku)
  const platformClean = clean(platform)
  if (!title && !skuClean) return null
  const standard = await resolveOnlineSku(supabaseAdmin, skuClean, platformClean)
  if (standard) {
    const { data, error } = await supabaseAdmin.from('fabrics').select('id,name,sku,stockBreakdown,type')
      .eq('id', standard.product_id).maybeSingle()
    if (error) throw new Error(`Could not load mapped online product: ${error.message}`)
    if (!data || String(data.type).toLowerCase() === 'fabric') throw new Error(`Mapped online product no longer exists: ${standard.sku}`)
    return { ...data, sku: standard.sku, canonicalSize: standard.size }
  }
  const legacyMatch = async (outfit: OutfitRow | null): Promise<OutfitRow | null> => {
    if (outfit && await onlineProductIsMapped(supabaseAdmin, outfit.id)) return null
    return outfit
  }

  if (!platformClean || /^shopify/i.test(platformClean)) {
    const linkedId = await resolveListingTitle(supabaseAdmin, title)
    if (linkedId) {
      const { data, error } = await supabaseAdmin.from('fabrics').select('id,name,sku,stockBreakdown,type').eq('id', linkedId).maybeSingle()
      if (error || !data || data.type !== 'outfit') throw new Error('The reviewed Shopify listing has no available Online outfit. Review its combination before processing stock.')
      return data
    }
  }

  // 0) Check manual alias table first (strongest user-confirmed signal)
  //    Looks up by (platform, sku) then (platform, title); falls back to
  //    cross-platform (sku) then (title).
  {
    const tryAlias = async (filters: Array<[string, string]>): Promise<OutfitRow | null> => {
      let q = supabaseAdmin.from('outfit_aliases').select('outfitId').limit(1)
      for (const [col, val] of filters) q = q.eq(col, val)
      const { data } = await q
      const outfitId = data?.[0]?.outfitId
      if (!outfitId) return null
      const { data: o } = await supabaseAdmin
        .from('fabrics')
        .select('id, name, sku, stockBreakdown')
        .eq('id', outfitId)
        .limit(1)
      return legacyMatch((o && o[0]) || null)
    }
    if (platformClean && skuClean) {
      const hit = await tryAlias([['platform', platformClean], ['sku', skuClean]])
      if (hit) return hit
    }
    if (platformClean && title) {
      const hit = await tryAlias([['platform', platformClean], ['title', title]])
      if (hit) return hit
    }
    if (skuClean) {
      const hit = await tryAlias([['sku', skuClean]])
      if (hit) return hit
    }
    if (title) {
      const hit = await tryAlias([['title', title]])
      if (hit) return hit
    }
  }

  // 1) SKU exact match (strongest signal) — any inventory row except raw fabric
  if (skuClean) {
    const { data } = await supabaseAdmin
      .from('fabrics')
      .select('id, name, sku, stockBreakdown')
      .or('type.neq.fabric,type.is.null')
      .ilike('sku', skuClean)
      .limit(1)
    if (data && data.length) return legacyMatch(data[0] as OutfitRow)
  }

  if (!title) return null

  // 2) Exact name match (case-insensitive)
  {
    const { data } = await supabaseAdmin
      .from('fabrics')
      .select('id, name, sku, stockBreakdown')
      .or('type.neq.fabric,type.is.null')
      .ilike('name', title)
      .limit(1)
    if (data && data.length) return legacyMatch(data[0] as OutfitRow)
  }

  // 3) Contains match — strip size/variant tokens first
  const stripped = title.replace(/\s*[-/|]\s*(XXS|XS|S|M|L|XL|XXL|XXXL|FREE\s?SIZE)\b/i, '').trim()
  if (stripped && stripped !== title) {
    const { data } = await supabaseAdmin
      .from('fabrics')
      .select('id, name, sku, stockBreakdown')
      .or('type.neq.fabric,type.is.null')
      .ilike('name', stripped)
      .limit(1)
    if (data && data.length) return legacyMatch(data[0] as OutfitRow)
  }

  // 4) Broad fuzzy — first 5 words wildcard
  const head = stripped.split(/\s+/).slice(0, 5).join(' ')
  if (head) {
    const { data } = await supabaseAdmin
      .from('fabrics')
      .select('id, name, sku, stockBreakdown')
      .or('type.neq.fabric,type.is.null')
      .ilike('name', `%${head}%`)
      .limit(1)
    if (data && data.length) return legacyMatch(data[0] as OutfitRow)
  }

  return null
}

/**
 * Deduct `qty` pieces of the matched outfit's `size` stock, but only once per
 * order (guarded by `production_orders.stockDeductedAt`). Safe to call on every
 * sync — subsequent calls are no-ops.
 *
 * Returns `true` if stock was decremented this call.
 */
export async function deductStockOnce(
  supabaseAdmin: Any,
  params: {
    orderId: string
    alreadyDeductedAt: string | null | undefined
    outfit: OutfitRow
    size?: string | null
    qty: number
    orderNumber?: string | null
    source?: string | null
  },
): Promise<boolean> {
  const { orderId, alreadyDeductedAt, outfit, qty } = params
  if (alreadyDeductedAt) return false
  if (!outfit?.id || !qty || qty <= 0) return false

  const deducted = await deductOutfitSize(supabaseAdmin, outfit, params.size, qty, {
    type: 'ORDER_DEDUCT',
    orderId,
    orderNumber: params.orderNumber ?? null,
    source: params.source ?? 'Shopify',
  })

  await supabaseAdmin
    .from('production_orders')
    .update({ stockDeductedAt: new Date().toISOString() })
    .eq('id', orderId)

  return deducted > 0
}

/**
 * Decrement a specific size of an outfit by qty. Returns the number of pieces
 * actually deducted. NO idempotency guard — callers are responsible for
 * tracking which line items have already been deducted (see per-item
 * `_deductedAt` markers on production_orders.items).
 *
 * Size-resolution fallback: if the requested size has zero stock but exactly
 * one size in stockBreakdown is populated, deduct from that single size
 * (handles single-size listings whose SKU lacks a size suffix).
 */
export async function deductOutfitSize(
  supabaseAdmin: Any,
  outfit: OutfitRow,
  size: string | null | undefined,
  qty: number,
  context?: {
    type?: StockHistoryType
    source?: string | null
    orderId?: string | null
    orderNumber?: string | null
    notes?: string | null
  },
): Promise<number> {
  if (!outfit?.id || !qty || qty <= 0) return 0
  const bd: Record<string, number> = { ...((outfit.stockBreakdown as Record<string, number>) || {}) }
  let target = normalizeSize(size) || 'FREE'
  const cur = (k: string) => parseInt(String(bd[k] ?? 0)) || 0
  if (cur(target) <= 0) {
    const populated = Object.keys(bd).filter(k => cur(k) > 0)
    if (populated.length === 1) target = populated[0]
  }
  const current = cur(target)
  const deduct = Math.min(qty, Math.max(0, current))
  if (deduct <= 0) return 0
  bd[target] = current - deduct
  const { error } = await supabaseAdmin
    .from('fabrics')
    .update({ stockBreakdown: bd, updatedAt: new Date().toISOString() })
    .eq('id', outfit.id)
  if (error) {
    console.error('[match-inventory] deductOutfitSize failed', error)
    return 0
  }
  const newTotal = Object.values(bd).reduce((s: number, v) => s + (parseInt(String(v)) || 0), 0)
  await logStockChange(supabaseAdmin, {
    fabricId: outfit.id,
    type: context?.type || 'ORDER_DEDUCT',
    size: target,
    qtyChange: -deduct,
    newTotal,
    orderId: context?.orderId ?? null,
    orderNumber: context?.orderNumber ?? null,
    source: context?.source ?? null,
    notes: context?.notes ?? null,
  })
  return deduct
}

/**
 * Deduct stock from the `fba_inventory` table (mirror of fc_fabrics) for an
 * Amazon AFN order. Falls back to size 'FREE' / 'quantity' if the FBA row
 * doesn't carry a per-size breakdown. Idempotent via the order's
 * `stockDeductedAt` timestamp, same as deductStockOnce.
 *
 * Match priority: SKU exact → name (lowercase). Returns true if a row was
 * decremented this call.
 */
export async function deductFbaStockOnce(
  supabaseAdmin: Any,
  params: {
    orderId: string
    alreadyDeductedAt: string | null | undefined
    sku?: string | null
    name?: string | null
    size?: string | null
    qty: number
  },
): Promise<boolean> {
  const { orderId, alreadyDeductedAt, sku, name, qty } = params
  if (alreadyDeductedAt) return false
  if (!qty || qty <= 0) return false

  const skuClean = clean(sku)
  const nameClean = clean(name).toLowerCase()
  if (!skuClean && !nameClean) return false

  const { data: rows, error: rowsErr } = await supabaseAdmin
    .from('fba_inventory')
    .select('id, data')
  if (rowsErr || !rows) return false

  type FbaData = Record<string, unknown> & {
    name?: string
    sku?: string
    quantity?: number | string
    stockBreakdown?: Record<string, number | string>
  }

  let match: { id: string; data: FbaData } | null = null
  if (skuClean) {
    const r = (rows as Array<{ id: string; data: FbaData }>).find(r =>
      String((r.data?.sku || '')).toLowerCase() === skuClean.toLowerCase()
    )
    if (r) match = r
  }
  if (!match && nameClean) {
    const r = (rows as Array<{ id: string; data: FbaData }>).find(r =>
      String((r.data?.name || '')).toLowerCase().trim() === nameClean
    )
    if (r) match = r
  }
  if (!match) {
    // Mark deducted so we don't retry forever on missing FBA inventory
    await supabaseAdmin
      .from('production_orders')
      .update({ stockDeductedAt: new Date().toISOString() })
      .eq('id', orderId)
    return false
  }

  const sizeKey = normalizeSize(params.size) || 'FREE'
  const data = match.data || {}
  const bd: Record<string, number> = { ...((data.stockBreakdown as Record<string, number>) || {}) }

  let nextData: FbaData
  if (Object.keys(bd).length > 0) {
    const current = parseInt(String(bd[sizeKey] ?? 0)) || 0
    const deduct = Math.min(qty, Math.max(0, current))
    bd[sizeKey] = Math.max(0, current - deduct)
    nextData = { ...data, stockBreakdown: bd }
  } else {
    const current = parseInt(String(data.quantity ?? 0)) || 0
    const deduct = Math.min(qty, Math.max(0, current))
    nextData = { ...data, quantity: Math.max(0, current - deduct) }
  }

  const { error: updErr } = await supabaseAdmin
    .from('fba_inventory')
    .update({ data: nextData, updated_at: new Date().toISOString() })
    .eq('id', match.id)
  if (updErr) {
    console.error('[match-inventory] FBA update failed', updErr)
    return false
  }

  await supabaseAdmin
    .from('production_orders')
    .update({ stockDeductedAt: new Date().toISOString() })
    .eq('id', orderId)

  return true
}

/**
 * Per-item FBA deduction — no idempotency guard. Caller tracks per-line markers.
 * Returns the number of pieces actually deducted (0 if no match / no stock).
 */
export async function deductFbaItemSize(
  supabaseAdmin: Any,
  params: { sku?: string | null; name?: string | null; size?: string | null; qty: number; outfitId?: string | null },
  context?: {
    type?: StockHistoryType
    source?: string | null
    orderId?: string | null
    orderNumber?: string | null
    notes?: string | null
  },
): Promise<number> {
  const { sku, name, qty } = params
  if (!qty || qty <= 0) return 0
  const skuClean = clean(sku)
  const nameClean = clean(name).toLowerCase()
  if (!skuClean && !nameClean && !params.outfitId) return 0
  const standard = await resolveOnlineSku(supabaseAdmin, skuClean, 'Amazon FBA')
  if (standard && params.outfitId && standard.product_id !== params.outfitId) throw new Error(`FBA SKU ${skuClean} conflicts with its saved product. Review before dispatch.`)
  if (!standard && params.outfitId && await onlineProductIsMapped(supabaseAdmin, params.outfitId)) throw new Error(`FBA SKU ${skuClean || '(missing)'} is not mapped to this standardised product.`)

  const { data: rows, error: stockError } = await supabaseAdmin.from('fba_inventory').select('id, data')
  if (stockError) throw new Error(`Could not read FBA stock: ${stockError.message}`)
  if (!rows) return 0

  type FbaData = Record<string, unknown> & {
    name?: string; sku?: string;
    quantity?: number | string;
    stockBreakdown?: Record<string, number | string>
  }
  let match: { id: string; data: FbaData } | null = null
  if (standard) {
    const exact = (rows as Array<{ id: string; data: FbaData }>).filter(row => clean(row.data?.sku).toUpperCase() === skuClean.toUpperCase())
    const canonical = (rows as Array<{ id: string; data: FbaData }>).filter(row => clean(row.data?.sku).toUpperCase() === standard.sku.toUpperCase())
    const linked = (rows as Array<{ id: string; data: FbaData }>).filter(row => row.data?.productId === standard.product_id)
    const candidates = exact.length ? exact : canonical.length ? canonical : linked
    if (candidates.length !== 1) throw new Error(`FBA SKU ${skuClean}: expected one inventory row; found ${candidates.length}. Review the FBA stock mapping.`)
    match = candidates[0]
  }

  // 0) outfitId → look up fabric SKU → match fba_inventory by that SKU (most reliable)
  if (!match && params.outfitId) {
    const { data: fabric } = await supabaseAdmin
      .from('fabrics')
      .select('sku')
      .eq('id', params.outfitId)
      .maybeSingle()
    const fabricSku = clean(fabric?.sku).toUpperCase()
    if (fabricSku) {
      const r = (rows as Array<{ id: string; data: FbaData }>).find(r =>
        String(r.data?.sku || '').toUpperCase() === fabricSku)
      if (r) match = r
    }
  }
  // 1) Amazon SKU exact match (useful when fba_inventory stores Amazon SKU)
  if (!match && skuClean) {
    const r = (rows as Array<{ id: string; data: FbaData }>).find(r =>
      String(r.data?.sku || '').toLowerCase() === skuClean.toLowerCase())
    if (r) match = r
  }
  // 2) Name exact match
  if (!match && nameClean) {
    const r = (rows as Array<{ id: string; data: FbaData }>).find(r =>
      String(r.data?.name || '').toLowerCase().trim() === nameClean)
    if (r) match = r
  }
  if (!match) return 0

  if (!standard && typeof match.data.productId === 'string' && await onlineProductIsMapped(supabaseAdmin, match.data.productId)) {
    throw new Error(`FBA SKU ${skuClean || '(missing)'} needs an explicit SKU Master mapping before dispatch.`)
  }
  const data = match.data || {}
  const bd: Record<string, number> = { ...((data.stockBreakdown as Record<string, number>) || {}) }
  let deducted = 0
  let nextData: FbaData
  let logSize: string | null = null
  let logTotal: number | null = null
  if (Object.keys(bd).length > 0) {
    let target = standard?.size || normalizeSize(params.size) || 'FREE'
    const cur = (k: string) => parseInt(String(bd[k] ?? 0)) || 0
    if (!standard && cur(target) <= 0) {
      const populated = Object.keys(bd).filter(k => cur(k) > 0)
      if (populated.length === 1) target = populated[0]
    }
    const current = cur(target)
    if (standard && current < qty) throw new Error(`FBA SKU ${skuClean}: insufficient stock in size ${target}. No other size was deducted.`)
    deducted = Math.min(qty, Math.max(0, current))
    if (deducted > 0) bd[target] = current - deducted
    nextData = { ...data, stockBreakdown: bd }
    logSize = target
    logTotal = Object.values(bd).reduce((s: number, v) => s + (parseInt(String(v)) || 0), 0)
  } else {
    const current = parseInt(String(data.quantity ?? 0)) || 0
    if (standard && current < qty) throw new Error(`FBA SKU ${skuClean}: insufficient stock. Nothing was deducted.`)
    deducted = Math.min(qty, Math.max(0, current))
    nextData = { ...data, quantity: Math.max(0, current - deducted) }
    logTotal = Math.max(0, current - deducted)
  }
  if (deducted <= 0) return 0
  const { error } = await supabaseAdmin
    .from('fba_inventory')
    .update({ data: nextData, updated_at: new Date().toISOString() })
    .eq('id', match.id)
  if (error) {
    console.error('[match-inventory] deductFbaItemSize failed', error)
    return 0
  }
  await logStockChange(supabaseAdmin, {
    fabricId: match.id,
    type: context?.type || 'ORDER_DEDUCT',
    size: logSize,
    qtyChange: -deducted,
    newTotal: logTotal,
    orderId: context?.orderId ?? null,
    orderNumber: context?.orderNumber ?? null,
    source: context?.source ?? 'Amazon FBA',
    notes: context?.notes ?? `FBA item ${data.sku || data.name || ''}`,
  })
  return deducted
}
