// Map SP-API Order → production_orders row. Mirrors shopify-mappers.ts.

import { DEFAULT_PRODUCTION_COST, STATUS } from './shopify-mappers'
import { sizeFromSku, sizeFromTitle } from './match-inventory'
import { syncTailorOrderStock } from './tailor-order-stock'

// Normalised line-item shape stored in production_orders.items so the Orders UI
// (and stock deduction) can iterate per item correctly.
export interface AmazonLineItem {
  // UI-friendly fields
  outfitName: string
  sku: string
  size: string | null
  qty: number
  // Bookkeeping
  outfitId?: string | null
  asin?: string | null
  orderItemId?: string
  price?: number
  tax?: number
  // Per-item idempotency marker. Set after stock deduction has been attempted
  // for this specific line, so subsequent syncs don't double-deduct.
  _deductedAt?: string | null
  // Original SP-API payload kept for debugging / audit
  _raw?: AmazonOrderItem
}

export interface AmazonOrderItem {
  ASIN?: string
  SellerSKU?: string
  OrderItemId: string
  Title?: string
  QuantityOrdered: number
  ItemPrice?: { CurrencyCode: string; Amount: string }
  ItemTax?: { CurrencyCode: string; Amount: string }
  PromotionDiscount?: { CurrencyCode: string; Amount: string }
  ShippingPrice?: { CurrencyCode: string; Amount: string }
}

export interface AmazonShippingAddress {
  Name?: string
  AddressLine1?: string
  AddressLine2?: string
  City?: string
  StateOrRegion?: string
  PostalCode?: string
  CountryCode?: string
  Phone?: string
}

export interface AmazonOrder {
  AmazonOrderId: string
  SellerOrderId?: string
  PurchaseDate: string
  LastUpdateDate: string
  OrderStatus: string // Pending | Unshipped | PartiallyShipped | Shipped | Canceled | Unfulfillable | InvoiceUnconfirmed | PendingAvailability
  FulfillmentChannel?: string // AFN | MFN
  SalesChannel?: string
  OrderTotal?: { CurrencyCode: string; Amount: string }
  NumberOfItemsShipped?: number
  NumberOfItemsUnshipped?: number
  PaymentMethod?: string
  IsPrime?: boolean
  IsBusinessOrder?: boolean
  MarketplaceId?: string
  BuyerInfo?: { BuyerEmail?: string; BuyerName?: string; BuyerPhone?: string }
  ShippingAddress?: AmazonShippingAddress
}

/**
 * Translate SP-API OrderStatus → our app status. Never downgrades terminal states.
 */
export function mapAmazonStatus(
  o: AmazonOrder,
  existingStatus?: string | null,
): string | null {
  const s = (o.OrderStatus || '').toUpperCase()
  let next: string | null = null
  if (s === 'CANCELED' || s === 'UNFULFILLABLE') next = STATUS.cancelled
  else if (s === 'SHIPPED') next = STATUS.shipped
  else if (s === 'PARTIALLYSHIPPED') next = STATUS.readyToShip
  else if (s === 'UNSHIPPED' || s === 'PENDING') next = STATUS.orderPlaced

  const cur = (existingStatus || '').trim()
  const terminal = [STATUS.shipped, STATUS.delivered, 'In Transit', STATUS.cancelled]
  if (terminal.includes(cur) && next !== STATUS.cancelled && next !== STATUS.delivered) {
    next = null
  }
  return next
}

function num(v?: string | null): number {
  const n = parseFloat(String(v ?? '0'))
  return Number.isFinite(n) ? n : 0
}

function joinAddress(a?: AmazonShippingAddress | null): string {
  if (!a) return ''
  return [a.AddressLine1, a.AddressLine2].filter(Boolean).join(', ')
}

function buyerName(o: AmazonOrder): string {
  return o.BuyerInfo?.BuyerName || o.ShippingAddress?.Name || ''
}

function itemsSummary(items: AmazonOrderItem[]): string {
  return items.map(i => `${i.Title || i.SellerSKU || 'Item'} ×${i.QuantityOrdered}`).join(' | ')
}

/**
 * Hard-coded size overrides for Amazon SKUs that don't include a size suffix.
 * Add an entry here when a SKU is fixed to one specific size on Amazon but the
 * SKU string itself doesn't carry the size (so sizeFromSku returns null).
 * Keys are matched case-insensitively against SellerSKU.
 */
const SKU_SIZE_OVERRIDES: Record<string, string> = {
  'KURT-HLTR-RED': 'L',
}

function overrideSize(sku: string): string | null {
  const k = (sku || '').trim().toUpperCase()
  return SKU_SIZE_OVERRIDES[k] || null
}

/**
 * Normalise a raw SP-API order item into the shape the Orders UI + stock
 * deduction code expects. Size is detected from SKU suffix first, then title.
 */
export function normalizeAmazonItem(i: AmazonOrderItem): AmazonLineItem {
  const sku = i.SellerSKU || ''
  const title = i.Title || ''
  return {
    outfitName: title,
    sku,
    size: sizeFromSku(sku) || sizeFromTitle(title) || overrideSize(sku) || null,
    qty: Number(i.QuantityOrdered) || 1,
    asin: i.ASIN || null,
    orderItemId: i.OrderItemId,
    price: num(i.ItemPrice?.Amount),
    tax: num(i.ItemTax?.Amount),
    _raw: i,
  }
}

export function mapAmazonOrder(
  o: AmazonOrder,
  items: AmazonOrderItem[],
): Record<string, unknown> {
  const sa = o.ShippingAddress || null
  const total = num(o.OrderTotal?.Amount)
  const lineItems: AmazonLineItem[] = (items || []).map(normalizeAmazonItem)
  const qty = lineItems.reduce((s, i) => s + (i.qty || 0), 0)
  const firstItem = lineItems[0]
  const profitPerPiece = total && qty > 0 ? total / qty - DEFAULT_PRODUCTION_COST : 0
  const appStatus = mapAmazonStatus(o)
  const isShipped = ['SHIPPED'].includes((o.OrderStatus || '').toUpperCase())

  return {
    id: `amazon-${o.AmazonOrderId}`,
    orderNumber: o.AmazonOrderId,
    amazonOrderId: o.AmazonOrderId,
    platform: 'Amazon',
    source: 'Amazon API Sync',
    status: appStatus || STATUS.orderPlaced,
    fulfillmentStatus: o.OrderStatus || null,
    paymentMethod: o.PaymentMethod || null,
    fulfillmentChannel: o.FulfillmentChannel || null,
    paid: (o.PaymentMethod || '').toUpperCase() !== 'COD' || isShipped,

    customerName: buyerName(o),
    customerEmail: o.BuyerInfo?.BuyerEmail || null,
    customerPhone: o.BuyerInfo?.BuyerPhone || sa?.Phone || null,
    email: o.BuyerInfo?.BuyerEmail || null,
    phone: o.BuyerInfo?.BuyerPhone || sa?.Phone || null,

    address: joinAddress(sa),
    city: sa?.City || null,
    state: sa?.StateOrRegion || null,
    customerCity: sa?.City || null,
    customerState: sa?.StateOrRegion || null,

    // Top-level fields kept for backwards compat with single-item UI paths;
    // Orders.tsx renders a per-item list when items.length > 1.
    outfitName: firstItem?.outfitName || '',
    sku: firstItem?.sku || null,
    size: firstItem?.size || null,
    quantity: qty,

    subtotal: total,
    discount: 0,
    shipping: items.reduce((s, i) => s + num(i.ShippingPrice?.Amount), 0),
    tax: items.reduce((s, i) => s + num(i.ItemTax?.Amount), 0),
    orderTotal: total,
    sellingPrice: total,
    finalSellingPrice: total,

    productionCostPerPiece: DEFAULT_PRODUCTION_COST,
    profitPerPiece,

    items: lineItems,
    notes: itemsSummary(items),

    orderDate: o.PurchaseDate,
    createdAt: o.PurchaseDate,
    updatedAt: o.LastUpdateDate,
    importedAt: new Date().toISOString(),
  }
}

import { findOutfitByTitle, deductOutfitSize, deductFbaItemSize, OutfitRow } from './match-inventory'

// Merge prior per-item `_deductedAt` markers from the existing row into the
// freshly-mapped lineItems so we don't redo deductions that already ran.
// Backwards compat: if the existing row used the legacy raw SP-API shape with
// stockDeductedAt set, mark only the FIRST normalised item as deducted (that
// was the only one the old code ever decremented), leaving items 2+ free to be
// deducted on this sync — which is the desired backfill behaviour.
function mergeDeductedMarkers(
  fresh: AmazonLineItem[],
  existingItemsRaw: unknown,
  existingStockDeductedAt: string | null | undefined,
): AmazonLineItem[] {
  const existing = Array.isArray(existingItemsRaw) ? existingItemsRaw as Array<Record<string, unknown>> : []
  if (existing.length === 0) return fresh
  const looksNormalized = existing.some(e => 'orderItemId' in e || 'qty' in e || '_deductedAt' in e)
  if (looksNormalized) {
    const byId = new Map<string, string | null>()
    for (const e of existing) {
      const id = String((e as { orderItemId?: string }).orderItemId || '')
      const ts = (e as { _deductedAt?: string | null })._deductedAt || null
      if (id) byId.set(id, ts)
    }
    return fresh.map(li => {
      if (!li.orderItemId) return li
      const ts = byId.get(li.orderItemId)
      return ts ? { ...li, _deductedAt: ts } : li
    })
  }
  // Legacy raw shape — lock first item only
  if (existingStockDeductedAt && fresh.length > 0) {
    return fresh.map((li, idx) => idx === 0 ? { ...li, _deductedAt: existingStockDeductedAt } : li)
  }
  return fresh
}

// Per-item stock deduction. Returns the updated lineItems array (with new
// `_deductedAt` markers) and a boolean indicating whether any deduction ran.
async function deductLineItems(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  lineItems: AmazonLineItem[],
  channel: string | null | undefined,
  orderCtx?: { orderId?: string | null; orderNumber?: string | null },
): Promise<{ items: AmazonLineItem[]; anyDeducted: boolean }> {
  const isFba = String(channel || '').toUpperCase() === 'AFN'
  let anyDeducted = false
  const out: AmazonLineItem[] = []
  for (const li of lineItems) {
    if (li._deductedAt) { out.push(li); continue }
    const qty = Number(li.qty) || 0
    if (qty <= 0) { out.push(li); continue }
    let deducted = 0
    let outfitId: string | null | undefined = li.outfitId
    const histCtx = {
      type: 'ORDER_DEDUCT' as const,
      source: isFba ? 'Amazon FBA' : 'Amazon',
      orderId: orderCtx?.orderId ?? null,
      orderNumber: orderCtx?.orderNumber ?? null,
      notes: li.outfitName ? `${li.outfitName}${li.sku ? ` (${li.sku})` : ''}` : (li.sku || null),
    }
    if (isFba) {
      deducted = await deductFbaItemSize(supabaseAdmin, {
        sku: li.sku, name: li.outfitName, size: li.size, qty, outfitId,
      }, histCtx)
    } else {
      let outfit: OutfitRow | null = null
      if (outfitId) {
        const r = await supabaseAdmin
          .from('fabrics')
          .select('id, name, sku, stockBreakdown')
          .eq('id', outfitId)
          .maybeSingle()
        outfit = (r.data as OutfitRow | null) || null
      }
      if (!outfit) {
        outfit = await findOutfitByTitle(supabaseAdmin, li.outfitName, li.sku, 'Amazon')
        if (outfit) outfitId = outfit.id
      }
      if (outfit) {
        deducted = await deductOutfitSize(supabaseAdmin, outfit, li.size, qty, histCtx)
      } else {
        console.warn('[amazon-mappers] no outfit match for line item', {
          sku: li.sku, name: li.outfitName, orderNumber: orderCtx?.orderNumber,
        })
      }
    }
    // Mark deducted regardless (even on 0 deduction) to avoid retrying forever
    // on un-matched items / out-of-stock sizes. Cleared manually if user wants
    // to retry after fixing inventory.
    if (deducted > 0) anyDeducted = true
    out.push({ ...li, outfitId: outfitId ?? null, _deductedAt: new Date().toISOString() })
  }
  return { items: out, anyDeducted }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
export async function upsertAmazonRow(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  supabaseAdmin: any,
  row: Record<string, unknown>,
): Promise<'inserted' | 'updated' | 'skipped'> {
  const amazonOrderId = row.amazonOrderId as string
  if (!amazonOrderId) return 'skipped'

  // Auto-match the FIRST line item's inventory outfit so the order's top-level
  // outfitId field stays populated (used by legacy single-item UI paths).
  const lineItems = (row.items as AmazonLineItem[] | undefined) || []
  const firstItem = lineItems[0]
  if (!row.outfitId && firstItem) {
    const outfit = await findOutfitByTitle(supabaseAdmin, firstItem.outfitName, firstItem.sku, String(row.fulfillmentChannel).toUpperCase() === 'AFN' ? 'Amazon FBA' : 'Amazon')
    if (outfit) {
      row.outfitId = outfit.id
      firstItem.outfitId = outfit.id
    }
  }

  // Look up an existing row using sequential simple eq queries
  // (more reliable than .or() with hyphenated IDs which can break PostgREST parsing).
  const SELECT_COLS = 'id, amazonOrderId, orderNumber, source, status, outfitName, outfitId, sku, size, quantity, stockDeductedAt, customerName, customerPhone, address, sellingPrice, finalSellingPrice, productionCostPerPiece, fabricCost, stitchingCost, subtotal, discount, shipping, tax, orderTotal, fulfillmentChannel, items'
  let existing: Record<string, unknown> | null = null
  {
    const r = await supabaseAdmin
      .from('production_orders')
      .select(SELECT_COLS)
      .eq('amazonOrderId', amazonOrderId)
      .limit(1)
      .maybeSingle()
    if (r.data) existing = r.data as Record<string, unknown>
  }
  if (!existing) {
    const r = await supabaseAdmin
      .from('production_orders')
      .select(SELECT_COLS)
      .eq('id', row.id as string)
      .limit(1)
      .maybeSingle()
    if (r.data) existing = r.data as Record<string, unknown>
  }
  if (!existing) {
    const r = await supabaseAdmin
      .from('production_orders')
      .select(SELECT_COLS)
      .eq('orderNumber', amazonOrderId)
      .limit(1)
      .maybeSingle()
    if (r.data) existing = r.data as Record<string, unknown>
  }

  if (existing) {
    const existingRow = existing as Record<string, unknown>
    const nextStatus = mapAmazonStatus(
      { OrderStatus: row.fulfillmentStatus as string } as AmazonOrder,
      existingRow.status as string | null,
    )

    // Carry forward per-item deduction markers (and lock the first item if
    // legacy raw items + stockDeductedAt is present, so we don't double-deduct
    // it while still allowing items 2+ to deduct).
    const mergedItems = mergeDeductedMarkers(
      lineItems,
      existingRow.items,
      existingRow.stockDeductedAt as string | null | undefined,
    )

    const patch: Record<string, unknown> = {
      orderNumber: row.orderNumber,
      amazonOrderId,
      platform: 'Amazon',
      fulfillmentStatus: row.fulfillmentStatus,
      fulfillmentChannel: row.fulfillmentChannel,
      paymentMethod: row.paymentMethod,
      paid: row.paid,
      items: mergedItems,
      notes: row.notes,
      updatedAt: row.updatedAt,
      importedAt: row.importedAt,
    }
    if (nextStatus) patch.status = nextStatus

    // Money fields: only update when the new payload has a non-zero number,
    // so a Pending re-sync (which omits ItemPrice) never zeroes a known total.
    const moneyKeys = ['subtotal', 'discount', 'shipping', 'tax', 'orderTotal'] as const
    for (const k of moneyKeys) {
      const v = Number(row[k])
      if (Number.isFinite(v) && v > 0) patch[k] = v
      else if (existingRow[k] === null || existingRow[k] === undefined) patch[k] = row[k] // first time
    }

    const backfill = (key: string) => {
      const cur = existingRow[key]
      if (cur === null || cur === undefined || cur === '' || cur === 0) {
        patch[key] = row[key]
      }
    }
    backfill('source')
    backfill('outfitName')
    backfill('sku')
    backfill('customerName')
    backfill('customerEmail')
    backfill('customerPhone')
    backfill('email')
    backfill('phone')
    backfill('address')
    backfill('city')
    backfill('state')
    backfill('customerCity')
    backfill('customerState')
    // Don't overwrite a known qty/price with 0
    const numKeys = ['quantity', 'sellingPrice', 'finalSellingPrice'] as const
    for (const k of numKeys) {
      const cur = Number(existingRow[k] ?? 0)
      const nxt = Number(row[k] ?? 0)
      if (cur === 0 && nxt > 0) patch[k] = nxt
    }

    backfill('productionCostPerPiece')
    backfill('profitPerPiece')
    backfill('orderDate')
    backfill('createdAt')

    const { error } = await supabaseAdmin
      .from('production_orders')
      .update(patch)
      .eq('id', existingRow.id as string)
    if (error) throw new Error(error.message)

    // Per-item stock deduction on first order creation (idempotency via _deductedAt markers).
    const shouldDeduct = !existingRow.stockDeductedAt && row.fulfillmentStatus === 'Shipped' && String(row.fulfillmentChannel || existingRow.fulfillmentChannel).toUpperCase() === 'AFN'
    if (shouldDeduct) {
      const channel = (patch.fulfillmentChannel as string)
        || (existingRow.fulfillmentChannel as string)
        || (row.fulfillmentChannel as string) || ''
      const { items: deductedItems } = await deductLineItems(supabaseAdmin, mergedItems, channel, {
        orderId: existingRow.id as string,
        orderNumber: (patch.orderNumber as string) || (existingRow.orderNumber as string) || (row.orderNumber as string) || null,
      })
      await supabaseAdmin
        .from('production_orders')
        .update({
          items: deductedItems,
          stockDeductedAt: new Date().toISOString(),
        })
        .eq('id', existingRow.id as string)
    }
    if (String(row.fulfillmentChannel || existingRow.fulfillmentChannel).toUpperCase() !== 'AFN') {
      await syncTailorOrderStock(supabaseAdmin, { ...existingRow, ...row, ...patch, id: existingRow.id, stockDeductedAt: existingRow.stockDeductedAt })
    }
    return 'updated'
  }

  const { error } = await supabaseAdmin.from('production_orders').insert(row)
  if (error) throw new Error(error.message)

  // Deduct immediately on any new order insert (idempotency via _deductedAt markers).
  if (lineItems.length > 0 && row.fulfillmentStatus === 'Shipped' && String(row.fulfillmentChannel).toUpperCase() === 'AFN') {
    const channel = String(row.fulfillmentChannel || '')
    const { items: deductedItems } = await deductLineItems(supabaseAdmin, lineItems, channel, {
      orderId: row.id as string,
      orderNumber: (row.orderNumber as string) || null,
    })
    await supabaseAdmin
      .from('production_orders')
      .update({
        items: deductedItems,
        stockDeductedAt: new Date().toISOString(),
      })
      .eq('id', row.id as string)
  }
  if (String(row.fulfillmentChannel).toUpperCase() !== 'AFN') await syncTailorOrderStock(supabaseAdmin, row, true)
  return 'inserted'
}
