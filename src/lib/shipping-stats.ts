export interface ShippingOrder {
  id: string
  orderNumber: string | null
  customerName: string | null
  outfitName: string | null
  platform: string | null
  status: string | null
  fulfillmentStatus: string | null
  awbNumber: string | null
  courierName: string | null
  createdAt: string | null
  orderDate: string | null
  stockDeductedAt: string | null
}

export interface ShippingEvent {
  id: string
  payload: { awb: string; order_id: string; current_status: string; is_return: boolean; shipment_status?: string }
  state: string
  error: string | null
  received_at: string
}

export const SHIPPING_STAGES = [
  'Awaiting shipment', 'Ready to ship', 'Picked up', 'In transit',
  'Out for delivery', 'Delivered', 'Returns / RTO', 'Cancelled',
  'Partial / mixed', 'Shipped - unconfirmed', 'Other / unknown',
] as const
export type ShippingStage = typeof SHIPPING_STAGES[number]
export interface ShippingRow {
  order: ShippingOrder
  stage: ShippingStage
  source: 'Shiprocket' | 'Order record'
  shipments: ShippingEvent[]
  needsReview: boolean
  reviewErrors: string[]
}

const normal = (value: string | null | undefined) => (value || '').trim().toUpperCase().replace(/[_-]+/g, ' ').replace(/\s+/g, ' ')
const orderNumber = (value: string | null) => (value || '').trim().replace(/^#/, '')

export function shippingStage(value: string | null | undefined, isReturn = false): ShippingStage {
  const status = normal(value)
  if (isReturn || /RETURN|RTO/.test(status)) return 'Returns / RTO'
  if (/CANCEL|VOID/.test(status)) return 'Cancelled'
  if (status === 'DELIVERED') return 'Delivered'
  if (status === 'OUT FOR DELIVERY') return 'Out for delivery'
  if (status === 'IN TRANSIT') return 'In transit'
  if (status === 'PICKED UP') return 'Picked up'
  if (/PARTIAL/.test(status)) return 'Partial / mixed'
  if (/FULFILLED|^SHIPPED$|SHIPPED.*COMPLETED/.test(status)) return 'Shipped - unconfirmed'
  if (/READY TO SHIP|PACKED/.test(status)) return 'Ready to ship'
  if (!status || /ORDER PLACED|UNFULFILLED|PENDING|PROCESSING|PRODUCTION|STITCH|CUT|AWB ASSIGNED|PICKUP|LABEL|MANIFEST|NEW/.test(status)) return 'Awaiting shipment'
  return 'Other / unknown'
}

export function buildShippingStats(orders: ShippingOrder[], events: ShippingEvent[]) {
  const latest = new Map<string, ShippingEvent>()
  const pending = new Map<string, Set<string>>()
  for (const event of events) {
    const awb = event.payload.awb?.trim()
    if (!awb) continue
    if (event.state === 'pending') {
      const errors = pending.get(awb) || new Set<string>()
      errors.add(`${awb}: ${event.error || 'Awaiting stock processing'}`)
      pending.set(awb, errors)
    }
    const previous = latest.get(awb)
    if (!previous || `${event.received_at}:${event.id}` > `${previous.received_at}:${previous.id}`) latest.set(awb, event)
  }
  const byNumber = new Map<string, ShippingOrder[]>()
  const byAwb = new Map<string, ShippingOrder[]>()
  for (const order of orders) {
    const number = orderNumber(order.orderNumber)
    if (order.platform === 'Shopify' && number) byNumber.set(number, [...(byNumber.get(number) || []), order])
    if (order.awbNumber?.trim()) byAwb.set(order.awbNumber.trim(), [...(byAwb.get(order.awbNumber.trim()) || []), order])
  }
  const attached = new Map<string, ShippingEvent[]>()
  const unmatched: ShippingEvent[] = []
  for (const event of Array.from(latest.values())) {
    const exactAwb = byAwb.get(event.payload.awb.trim()) || []
    const exactNumber = byNumber.get(orderNumber(event.payload.order_id)) || []
    const candidates = exactAwb.length ? exactAwb : exactNumber
    if (candidates.length !== 1 || (exactAwb.length && exactNumber.length && !exactNumber.some(order => order.id === candidates[0].id))) {
      unmatched.push(event)
      continue
    }
    attached.set(candidates[0].id, [...(attached.get(candidates[0].id) || []), event])
  }
  const rows: ShippingRow[] = orders.map(order => {
    const shipments = (attached.get(order.id) || []).sort((a, b) => b.received_at.localeCompare(a.received_at))
    const stages = new Set(shipments.map(event => shippingStage(event.payload.current_status, event.payload.is_return || /RTO|RETURN/.test(normal(event.payload.shipment_status)))))
    const fallback = shippingStage(order.status)
    let stage = shipments.length ? stages.values().next().value! : fallback
    if (!shipments.length && !['Cancelled', 'Delivered', 'Returns / RTO'].includes(fallback)) {
      const fulfillment = shippingStage(order.fulfillmentStatus)
      if (['Shipped - unconfirmed', 'Partial / mixed'].includes(fulfillment)) stage = fulfillment
    }
    if (stages.size > 1 || (shipments.length && normal(order.fulfillmentStatus) === 'PARTIALLY FULFILLED')) stage = 'Partial / mixed'
    if (fallback === 'Cancelled') stage = 'Cancelled'
    const reviewErrors = Array.from(new Set(shipments.flatMap(event => Array.from(pending.get(event.payload.awb.trim()) || []))))
    return { order, stage, source: shipments.length ? 'Shiprocket' : 'Order record', shipments,
      reviewErrors, needsReview: reviewErrors.length > 0 || (fallback === 'Cancelled' && shipments.some(event => ['Picked up', 'In transit', 'Delivered'].includes(shippingStage(event.payload.current_status)))) }
  })
  return { rows, unmatched: unmatched.sort((a, b) => b.received_at.localeCompare(a.received_at)) }
}
