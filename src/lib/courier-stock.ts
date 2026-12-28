import type { SupabaseClient } from '@supabase/supabase-js'
import { shopifyGraphQL } from './shopify'
import { findOutfitByTitle } from './match-inventory'
import { resolveOnlineSku } from './online-sku-store'
import { resolveListingTitle } from './listing-combinations-store'

export interface TrackingUpdate {
  awb: string
  order_id: string
  current_status: string
  shipment_status: string
  is_return: boolean
}
export interface StockLine { productId: string; size: string; quantity: number }
interface FulfillmentItem {
  quantity: number
  lineItem: { id: string; title: string; sku: string | null; variantTitle: string | null; quantity: number }
}
interface Shipment {
  id: string
  status: string
  trackingInfo: Array<{ number: string | null }>
  fulfillmentLineItems: { nodes: FulfillmentItem[]; pageInfo: { hasNextPage: boolean } }
}
interface CourierOrder {
  id: string
  name: string
  cancelledAt: string | null
  lineItems: { nodes: FulfillmentItem['lineItem'][]; pageInfo: { hasNextPage: boolean } }
  fulfillments: Shipment[]
}

export const COURIER_ORDER_QUERY = `query CourierStockOrder($id: ID!) {
  order(id: $id) {
    id name cancelledAt
    lineItems(first: 100) { nodes { id title sku variantTitle quantity } pageInfo { hasNextPage } }
    fulfillments { id status trackingInfo { number }
      fulfillmentLineItems(first: 100) {
        nodes { quantity lineItem { id title sku variantTitle quantity } }
        pageInfo { hasNextPage }
      }
    }
  }
}`

export function trackingUpdate(value: unknown): TrackingUpdate {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Expected a tracking object')
  const body = value as Record<string, unknown>
  const status = (value: string) => value.trim().toUpperCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
  const text = (key: string) => {
    const value = body[key]
    if (typeof value !== 'string' && typeof value !== 'number') throw new Error(`Missing ${key}`)
    const result = String(value).trim()
    if (!result || result.length > 200) throw new Error(`Invalid ${key}`)
    return result
  }
  return {
    awb: text('awb'), order_id: text('order_id'),
    current_status: status(text('current_status')),
    shipment_status: typeof body.shipment_status === 'string' ? status(body.shipment_status) : '',
    is_return: body.is_return !== undefined && ![0, '0', false, null].includes(body.is_return as string | number | boolean | null),
  }
}

export function pickupConfirmed(update: TrackingUpdate): boolean {
  if (update.is_return) return false
  // Scheduling, pickup exceptions, RTO and return transit never establish outbound pickup.
  return ['PICKED UP', 'IN TRANSIT'].includes(update.current_status) && !/RTO|RETURN|CANCEL/.test(update.shipment_status)
}

async function stockLines(admin: SupabaseClient, items: Array<{ title: string; sku: string | null; variantTitle: string | null; quantity: number }>): Promise<StockLine[]> {
  const grouped = new Map<string, StockLine>()
  for (const item of items) {
    if (!Number.isInteger(item.quantity) || item.quantity <= 0) throw new Error('Shipment has invalid item quantities')
    const mapping = await resolveOnlineSku(admin, item.sku || '', 'Shopify')
    const confirmedId = mapping?.product_id || await resolveListingTitle(admin, item.title.trim())
    if (!confirmedId) throw new Error(`Confirm a SKU or listing mapping for "${item.title}" before pickup stock deduction`)
    const product = await findOutfitByTitle(admin, item.title, item.sku, 'Shopify')
    const size = mapping?.size || item.variantTitle?.toUpperCase().match(/^(XXS|XS|XXXL|XXL|XL|S|M|L|FREE)(?=$|[\s/])/)?.[1]
    if (!product || product.id !== confirmedId || !size) throw new Error(`Match the inventory product and size for "${item.title}" before retrying`)
    const key = `${product.id}:${size}`
    grouped.set(key, { productId: product.id, size, quantity: item.quantity + (grouped.get(key)?.quantity || 0) })
  }
  return Array.from(grouped.values()).sort((a, b) => `${a.productId}:${a.size}`.localeCompare(`${b.productId}:${b.size}`))
}

export async function processCourierEvent(admin: SupabaseClient, eventId: string) {
  const { data: event, error: eventError } = await admin.from('courier_tracking_events').select('id,payload,state').eq('id', eventId).single()
  if (eventError || !event) throw new Error('Tracking update was not found')
  if (event.state === 'processed' || event.state === 'ignored') return { state: event.state }
  const update = trackingUpdate(event.payload)
  if (!pickupConfirmed(update)) {
    const { error } = await admin.from('courier_tracking_events').update({ state: 'ignored', error: null }).eq('id', eventId)
    if (error) throw new Error(error.message)
    return { state: 'ignored' }
  }
  const { data: setting, error: settingError } = await admin.from('courier_stock_settings').select('enabled').eq('id', true).single()
  if (settingError || !setting) throw new Error(`Could not read pickup-stock settings: ${settingError?.message || 'missing setup'}`)
  if (!setting.enabled) throw new Error('Pickup-based stock deduction is not enabled')
  const number = update.order_id.replace(/^#/, '')
  const { data: orders, error } = await admin.from('production_orders')
    .select('id,shopifyOrderId,orderNumber,status,outfitId').eq('platform', 'Shopify').in('orderNumber', [number, `#${number}`]).limit(2)
  if (error) throw new Error(`Could not match the tracking order: ${error.message}`)
  if (orders?.length !== 1 || !/^\d+$/.test(String(orders[0].shopifyOrderId || ''))) throw new Error('Tracking order needs one exact imported Shopify order match. Sync orders, then retry.')
  const order = orders[0]
  if (order.status === 'Cancelled') throw new Error('Cancelled order pickup requires manual reconciliation')
  const result = await shopifyGraphQL<{ order: CourierOrder | null }>(COURIER_ORDER_QUERY, { id: `gid://shopify/Order/${order.shopifyOrderId}` })
  const verified = result.order
  if (!verified || verified.id !== `gid://shopify/Order/${order.shopifyOrderId}` || verified.name.replace(/^#/, '') !== number || verified.cancelledAt) throw new Error('Shopify order identity or cancellation conflicts with this tracking update')
  if (verified.lineItems.pageInfo.hasNextPage) throw new Error('Order exceeds 100 lines; manual shipment review required')
  const shipments = verified.fulfillments.filter(shipment => shipment.status === 'SUCCESS' && shipment.trackingInfo.some(info => info.number?.trim() === update.awb))
  if (!shipments.length) throw new Error('AWB is not yet attached to a successful Shopify fulfillment. Sync shipping details, then retry.')
  // Multiple packages under one fulfillment have no reliable item-to-AWB allocation.
  if (shipments.some(shipment => shipment.trackingInfo.length !== 1 || shipment.fulfillmentLineItems.pageInfo.hasNextPage)) throw new Error('Multi-package or incomplete shipment needs manual item allocation; no stock was deducted')
  const items = shipments.flatMap(shipment => shipment.fulfillmentLineItems.nodes.map(item => {
    const original = verified.lineItems.nodes.find(line => line.id === item.lineItem.id)
    if (!original || item.quantity > original.quantity) throw new Error('Shipment quantities do not match the Shopify order')
    return { ...original, quantity: item.quantity }
  }))
  const lines = await stockLines(admin, items)
  const expected = await stockLines(admin, verified.lineItems.nodes)
  if (verified.lineItems.nodes.length === 1 && order.outfitId && expected[0]?.productId !== order.outfitId) throw new Error('Saved order product conflicts with current inventory mapping; review before pickup deduction')
  const { data, error: commitError } = await admin.rpc('apply_courier_pickup_stock', {
    p_event: eventId, p_order: order.id, p_awb: update.awb, p_lines: lines, p_expected: expected,
  })
  if (commitError) throw new Error(commitError.message)
  return data
}

export async function retryCourierEvent(admin: SupabaseClient, id: string) {
  try {
    return await processCourierEvent(admin, id)
  } catch (error) {
    console.error('Courier stock update requires review:', { eventId: id, error: error instanceof Error ? error.message : 'Unknown error' })
    const { error: saveError } = await admin.from('courier_tracking_events').update({
      state: 'pending', error: error instanceof Error ? error.message : 'Courier stock processing failed',
    }).eq('id', id).neq('state', 'processed').neq('state', 'ignored')
    if (saveError) throw new Error(`Could not persist tracking failure: ${saveError.message}`)
    return { state: 'pending' }
  }
}
