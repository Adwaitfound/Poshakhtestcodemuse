// Shared helpers: map Shopify order → production_orders row.
// Used by both the polling sync route and the real-time webhook handler.

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Any = any

interface ShopifyMoney { amount: string; currencyCode: string }
interface ShopifyAddress {
  address1?: string | null
  address2?: string | null
  city?: string | null
  province?: string | null
  country?: string | null
  zip?: string | null
  phone?: string | null
}
interface ShopifyCustomer {
  id?: string | null
  email?: string | null
  phone?: string | null
  displayName?: string | null
  firstName?: string | null
  lastName?: string | null
}
interface ShopifyLineItem {
  id: string
  title: string
  quantity: number
  variantTitle?: string | null
  sku?: string | null
  image?: { url: string } | null
  product?: { id: string; featuredImage?: { url: string } | null } | null
  variant?: { id: string; image?: { url: string } | null; product?: { id: string; featuredImage?: { url: string } | null } | null } | null
  originalUnitPriceSet?: { shopMoney: ShopifyMoney } | null
  discountedUnitPriceSet?: { shopMoney: ShopifyMoney } | null
}
export interface ShopifyOrder {
  id: string
  name: string
  createdAt: string
  updatedAt: string
  displayFinancialStatus?: string | null
  displayFulfillmentStatus?: string | null
  cancelledAt?: string | null
  email?: string | null
  phone?: string | null
  note?: string | null
  customer?: ShopifyCustomer | null
  shippingAddress?: ShopifyAddress | null
  billingAddress?: ShopifyAddress | null
  currentTotalPriceSet?: { shopMoney: ShopifyMoney } | null
  subtotalPriceSet?: { shopMoney: ShopifyMoney } | null
  totalShippingPriceSet?: { shopMoney: ShopifyMoney } | null
  totalTaxSet?: { shopMoney: ShopifyMoney } | null
  totalDiscountsSet?: { shopMoney: ShopifyMoney } | null
  lineItems: { nodes: ShopifyLineItem[] }
}

export const DEFAULT_FABRIC_COST = 200
export const DEFAULT_STITCHING_COST = 250
export const DEFAULT_PRODUCTION_COST = 600

// App-internal status values (must match what Orders.tsx already recognizes)
export const STATUS = {
  shipped: 'Order Shipped (Completed)',
  delivered: 'Delivered',
  cancelled: 'Cancelled',
  readyToShip: 'Ready to Ship',
  orderPlaced: 'Order Placed',
} as const

/**
 * Translate Shopify's fulfillment/financial status into our app's status value.
 * We only upgrade statuses forward (to Shipped / Delivered / Cancelled); we never
 * downgrade a row that the user has already moved into production.
 */
export function mapShopifyStatus(o: ShopifyOrder, existingStatus?: string | null): {
  appStatus: string | null
  shopifyFulfillment: string | null
} {
  const ff = (o.displayFulfillmentStatus || '').toUpperCase()
  const fin = (o.displayFinancialStatus || '').toUpperCase()
  const isCancelled = !!o.cancelledAt || fin === 'VOIDED' || fin === 'REFUNDED'

  let next: string | null = null
  if (isCancelled) next = STATUS.cancelled
  else if (ff === 'FULFILLED') next = STATUS.shipped
  else if (ff === 'PARTIALLY_FULFILLED') next = STATUS.readyToShip
  // else leave existing status alone (production may still be ongoing)

  // Never downgrade terminal states already set by the user/app
  const cur = (existingStatus || '').trim()
  const terminal = [STATUS.shipped, STATUS.delivered, 'In Transit', STATUS.cancelled]
  if (terminal.includes(cur) && next !== STATUS.cancelled && next !== STATUS.delivered) {
    next = null
  }

  return {
    appStatus: next,
    shopifyFulfillment: o.displayFulfillmentStatus || null,
  }
}

function num(v?: string | null): number {
  const n = parseFloat(String(v ?? '0'))
  return Number.isFinite(n) ? n : 0
}

function joinAddress(a?: ShopifyAddress | null): string {
  if (!a) return ''
  return [a.address1, a.address2].filter(Boolean).join(', ')
}

function firstTitle(o: ShopifyOrder): string {
  return o.lineItems?.nodes?.[0]?.title || ''
}

function customerName(o: ShopifyOrder): string {
  const c = o.customer
  if (!c) return ''
  if (c.displayName) return c.displayName
  return [c.firstName, c.lastName].filter(Boolean).join(' ').trim()
}

export function shopifyNumericId(gid: string): string {
  const parts = gid.split('/')
  return parts[parts.length - 1] || gid
}

export function normalizeOrderNumber(name: string): string {
  return (name || '').replace(/^#/, '').trim()
}

export function mapOrder(o: ShopifyOrder): Record<string, unknown> {
  const sa = o.shippingAddress || o.billingAddress || null
  const numericId = shopifyNumericId(o.id)
  const firstItem = o.lineItems?.nodes?.[0]
  const itemsSummary = (o.lineItems?.nodes || [])
    .map(li => `${li.title}${li.variantTitle ? ` (${li.variantTitle})` : ''} ×${li.quantity}`)
    .join(' | ')

  const qty = o.lineItems?.nodes?.reduce((s, n) => s + (n.quantity || 0), 0) ?? 0
  const sellingPrice = num(o.currentTotalPriceSet?.shopMoney.amount)
  const profitPerPiece = sellingPrice && qty > 0
    ? (sellingPrice / qty) - DEFAULT_PRODUCTION_COST
    : 0

  const { appStatus, shopifyFulfillment } = mapShopifyStatus(o)

  return {
    id: `shopify-${numericId}`,
    orderNumber: normalizeOrderNumber(o.name),
    shopifyOrderId: numericId,
    platform: 'Shopify',
    source: 'Shopify API Sync',
    status: appStatus || STATUS.orderPlaced,
    fulfillmentStatus: shopifyFulfillment,
    paymentMethod: o.displayFinancialStatus || null,
    paid: (o.displayFinancialStatus || '').toUpperCase() === 'PAID',

    customerName: customerName(o),
    customerEmail: o.customer?.email || o.email || null,
    customerPhone: o.customer?.phone || o.phone || sa?.phone || null,
    email: o.email || null,
    phone: o.phone || sa?.phone || null,

    address: joinAddress(sa),
    city: sa?.city || null,
    state: sa?.province || null,
    customerCity: sa?.city || null,
    customerState: sa?.province || null,

    outfitName: firstTitle(o),
    sku: firstItem?.sku || null,
    size: firstItem?.variantTitle || null,
    quantity: qty,

    subtotal: num(o.subtotalPriceSet?.shopMoney.amount),
    // currentTotalPrice is already post-discount, so discount must be 0 to avoid
    // double-subtraction when the dashboard does `revenue = finalSellingPrice - discount`.
    discount: 0,
    shipping: num(o.totalShippingPriceSet?.shopMoney.amount),
    tax: num(o.totalTaxSet?.shopMoney.amount),
    orderTotal: sellingPrice,
    sellingPrice,
    finalSellingPrice: sellingPrice,

    // Single aggregate per-piece cost. `fabricCost` / `stitchingCost` are kept null
    // so the dashboard doesn't triple-count them alongside productionCostPerPiece × qty.
    productionCostPerPiece: DEFAULT_PRODUCTION_COST,
    profitPerPiece,

    items: o.lineItems?.nodes || [],
    notes: [o.note, itemsSummary].filter(Boolean).join(' | '),

    orderDate: o.createdAt,
    createdAt: o.createdAt,
    updatedAt: o.updatedAt,
    importedAt: new Date().toISOString(),
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
import { findOutfitByTitle } from './match-inventory'
import { syncTailorOrderStock } from './tailor-order-stock'

export async function upsertShopifyRow(supabaseAdmin: Any, row: Record<string, unknown>, retriedAfterDuplicate = false): Promise<'inserted' | 'updated' | 'skipped'> {
  const shopifyId = row.shopifyOrderId as string
  const normalizedOrderNumber = (row.orderNumber as string) || ''
  const hashedOrderNumber = `#${normalizedOrderNumber}`
  if (!shopifyId) return 'skipped'

  // Auto-match outfit from inventory so the row carries an outfitId for stock
  // deduction + dashboard linking. Uses first line-item title + SKU.
  const items = (row.items as Array<{ title?: string; sku?: string }> | undefined) || []
  const firstItem = items[0]
  if (!row.outfitId) {
    const outfit = await findOutfitByTitle(supabaseAdmin, firstItem?.title, firstItem?.sku, 'Shopify')
    if (outfit) row.outfitId = outfit.id
  }

  const { data: existing } = await supabaseAdmin
    .from('production_orders')
    .select('id, shopifyOrderId, orderNumber, source, status, outfitName, outfitId, size, quantity, stockDeductedAt, customerName, customerPhone, address, acquisitionCost, stitchingCost, fabricCost, deliveryCost, fabricCostPerPiece, stitchingCostPerPiece, productionCostPerPiece, profitPerPiece, sellingPrice, finalSellingPrice')
    .or(`shopifyOrderId.eq.${shopifyId},id.eq.${row.id},orderNumber.eq.${normalizedOrderNumber},orderNumber.eq.${hashedOrderNumber}`)
    .limit(1)
    .maybeSingle()

  if (existing) {
    const existingRow = existing as Record<string, unknown>

    // Recompute status only if Shopify gives us a definitive upgrade
    const { appStatus } = mapShopifyStatus(
      {
        displayFulfillmentStatus: row.fulfillmentStatus as string | null,
        displayFinancialStatus: row.paymentMethod as string | null,
        cancelledAt: row.status === 'Cancelled' ? new Date().toISOString() : null,
      } as ShopifyOrder,
      existingRow.status as string | null,
    )

    const patch: Record<string, unknown> = {
      orderNumber: row.orderNumber,
      shopifyOrderId: shopifyId,
      platform: 'Shopify',
      fulfillmentStatus: row.fulfillmentStatus,
      paymentMethod: row.paymentMethod,
      paid: row.paid,
      subtotal: row.subtotal,
      discount: row.discount,
      shipping: row.shipping,
      tax: row.tax,
      orderTotal: row.orderTotal,
      items: row.items,
      notes: row.notes,
      updatedAt: row.updatedAt,
      importedAt: row.importedAt,
    }
    if (appStatus) patch.status = appStatus

    const backfill = (key: string) => {
      const cur = existingRow[key]
      if (cur === null || cur === undefined || cur === '' || cur === 0) {
        patch[key] = row[key]
      }
    }
    backfill('source')
    backfill('outfitName')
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
    backfill('size')
    backfill('quantity')
    backfill('sellingPrice')
    backfill('finalSellingPrice')
    backfill('fabricCost')
    backfill('stitchingCost')
    backfill('fabricCostPerPiece')
    backfill('stitchingCostPerPiece')
    backfill('productionCostPerPiece')
    backfill('profitPerPiece')
    backfill('orderDate')
    backfill('createdAt')

    const { error } = await supabaseAdmin
      .from('production_orders')
      .update(patch)
      .eq('id', (existingRow as { id: string }).id)
    if (error) { console.error('upsert update failed', shopifyId, error); return 'skipped' }

    await syncTailorOrderStock(supabaseAdmin, { ...existingRow, ...row, ...patch, id: existingRow.id, stockDeductedAt: existingRow.stockDeductedAt })
    return 'updated'
  } else {
    const { error } = await supabaseAdmin.from('production_orders').insert(row)
    if (error) {
      // Duplicate/concurrent webhook deliveries can both pass the existence
      // check above; one insert wins and the other hits the unique key
      // (23505). That is idempotent, not a failure: re-fetch and take the
      // normal update path once, without logging an error.
      if ((error as { code?: string }).code === '23505' && !retriedAfterDuplicate) {
        return upsertShopifyRow(supabaseAdmin, row, true)
      }
      console.error('upsert insert failed', shopifyId, error); return 'skipped'
    }

    await syncTailorOrderStock(supabaseAdmin, row, true)
    return 'inserted'
  }
}

// GraphQL fragment used by the polling route; kept here so both entry points share one source of truth.
export const ORDERS_QUERY = /* GraphQL */ `
  query SyncOrders($first: Int!, $after: String, $query: String) {
    orders(first: $first, after: $after, query: $query, sortKey: UPDATED_AT, reverse: true) {
      pageInfo { hasNextPage endCursor }
      nodes {
        id
        name
        createdAt
        updatedAt
        displayFinancialStatus
        displayFulfillmentStatus
        cancelledAt
        email
        phone
        note
        customer { id email phone displayName firstName lastName }
        shippingAddress { address1 address2 city province country zip phone }
        billingAddress { address1 address2 city province country zip phone }
        currentTotalPriceSet { shopMoney { amount currencyCode } }
        subtotalPriceSet { shopMoney { amount currencyCode } }
        totalShippingPriceSet { shopMoney { amount currencyCode } }
        totalTaxSet { shopMoney { amount currencyCode } }
        totalDiscountsSet { shopMoney { amount currencyCode } }
        lineItems(first: 50) {
          nodes {
            id
            title
            quantity
            variantTitle
            sku
            image { url }
            product { id featuredImage { url } }
            variant { id image { url } product { id featuredImage { url } } }
            originalUnitPriceSet { shopMoney { amount currencyCode } }
            discountedUnitPriceSet { shopMoney { amount currencyCode } }
          }
        }
      }
    }
  }
`
