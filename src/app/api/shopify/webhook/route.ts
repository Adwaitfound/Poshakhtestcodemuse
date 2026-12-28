import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import crypto from 'crypto'
import {
  upsertShopifyRow,
  normalizeOrderNumber,
  mapShopifyStatus,
  DEFAULT_FABRIC_COST,
  DEFAULT_STITCHING_COST,
  DEFAULT_PRODUCTION_COST,
  ShopifyOrder,
} from '@/lib/shopify-mappers'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL!
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY!
const CLIENT_SECRET = process.env.SHOPIFY_CLIENT_SECRET?.trim() || ''

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_KEY, {
  auth: { persistSession: false },
})

function verifyHmac(rawBody: string, hmacHeader: string | null): boolean {
  if (!hmacHeader || !CLIENT_SECRET) return false
  const digest = crypto
    .createHmac('sha256', CLIENT_SECRET)
    .update(rawBody, 'utf8')
    .digest('base64')
  try {
    return crypto.timingSafeEqual(Buffer.from(digest), Buffer.from(hmacHeader))
  } catch {
    return false
  }
}

function num(v: unknown): number {
  const n = parseFloat(String(v ?? '0'))
  return Number.isFinite(n) ? n : 0
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function mapRestOrder(order: any): Record<string, unknown> {
  const numericId = String(order.id)
  const sa = order.shipping_address || order.billing_address || null
  const lineItems = Array.isArray(order.line_items) ? order.line_items : []
  const firstItem = lineItems[0]
  const qty = lineItems.reduce((s: number, li: { quantity?: number }) => s + (li.quantity || 0), 0)
  const itemsSummary = lineItems
    .map((li: { title: string; variant_title?: string; quantity: number }) =>
      `${li.title}${li.variant_title ? ` (${li.variant_title})` : ''} ×${li.quantity}`)
    .join(' | ')

  const sellingPrice = num(order.current_total_price || order.total_price)
  const profitPerPiece = sellingPrice && qty > 0
    ? (sellingPrice / qty) - DEFAULT_PRODUCTION_COST
    : 0

  // Synthesize a lightweight ShopifyOrder just for status mapping
  const synthetic: ShopifyOrder = {
    id: `gid://shopify/Order/${numericId}`,
    name: order.name,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    displayFinancialStatus: order.financial_status?.toUpperCase() || null,
    displayFulfillmentStatus: order.fulfillment_status
      ? order.fulfillment_status.toUpperCase()
      : 'UNFULFILLED',
    cancelledAt: order.cancelled_at || null,
    lineItems: { nodes: [] },
  }
  const { appStatus, shopifyFulfillment } = mapShopifyStatus(synthetic)

  const customerDisplayName = order.customer
    ? [order.customer.first_name, order.customer.last_name].filter(Boolean).join(' ').trim() ||
      order.customer.email ||
      ''
    : [sa?.first_name, sa?.last_name].filter(Boolean).join(' ').trim()

  return {
    id: `shopify-${numericId}`,
    orderNumber: normalizeOrderNumber(order.name || ''),
    shopifyOrderId: numericId,
    platform: 'Shopify',
    source: 'Shopify Webhook',
    status: appStatus || 'Order Placed',
    fulfillmentStatus: shopifyFulfillment,
    paymentMethod: order.financial_status || null,
    paid: (order.financial_status || '').toLowerCase() === 'paid',

    customerName: customerDisplayName,
    customerEmail: order.customer?.email || order.email || null,
    customerPhone: order.customer?.phone || order.phone || sa?.phone || null,
    email: order.email || null,
    phone: order.phone || sa?.phone || null,

    address: [sa?.address1, sa?.address2].filter(Boolean).join(', '),
    city: sa?.city || null,
    state: sa?.province || null,
    customerCity: sa?.city || null,
    customerState: sa?.province || null,

    outfitName: firstItem?.title || '',
    size: firstItem?.variant_title || null,
    quantity: qty,

    subtotal: num(order.subtotal_price),
    // currentTotalPrice is already post-discount; dashboard subtracts discount again.
    discount: 0,
    shipping: num(order.total_shipping_price_set?.shop_money?.amount ?? order.shipping_lines?.[0]?.price),
    tax: num(order.total_tax),
    orderTotal: sellingPrice,
    sellingPrice,
    finalSellingPrice: sellingPrice,

    productionCostPerPiece: DEFAULT_PRODUCTION_COST,
    profitPerPiece,

    items: lineItems,
    notes: [order.note, itemsSummary].filter(Boolean).join(' | '),

    orderDate: order.created_at,
    createdAt: order.created_at,
    updatedAt: order.updated_at,
    importedAt: new Date().toISOString(),
  }
}

export async function POST(req: Request) {
  try {
    const rawBody = await req.text()
    const hmac = req.headers.get('x-shopify-hmac-sha256')
    const topic = req.headers.get('x-shopify-topic') || 'unknown'
    const shop = req.headers.get('x-shopify-shop-domain') || 'unknown'

    if (!verifyHmac(rawBody, hmac)) {
      console.warn('Shopify webhook rejected: HMAC mismatch', { topic, shop })
      return NextResponse.json({ ok: false, message: 'Unauthorized' }, { status: 401 })
    }

    const order = JSON.parse(rawBody)
    if (!order?.id) {
      return NextResponse.json({ ok: false, message: 'Missing order id' }, { status: 400 })
    }

    const row = mapRestOrder(order)
    const result = await upsertShopifyRow(supabaseAdmin, row)

    // Best-effort log
    try {
      await supabaseAdmin.from('sync_logs').insert({
        type: `shopify_webhook_${topic.replace('/', '_')}`,
        status: 'success',
        timestamp: new Date().toISOString(),
        shopifyOrdersSync: 1,
        shopifyOrdersImported: result === 'skipped' ? 0 : 1,
      })
    } catch { /* ignore */ }

    return NextResponse.json({ ok: true, topic, result })
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e)
    console.error('Shopify webhook failed:', msg)
    return NextResponse.json({ ok: false, message: msg }, { status: 500 })
  }
}
