import type { SupabaseClient } from '@supabase/supabase-js'

// Movement-history events store the order's internal id (a UUID) as
// reference_id. Staff need the customer and the normal order/bill number,
// so resolve those ids against the order tables before showing history.
const OFFLINE_REFERENCE_TYPES = new Set(['offline_bill', 'offline_order', 'offline_order_edit', 'offline_cancellation'])
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i

export type EventReference = {
  orderNumber: string | null
  customerName: string | null
  label: string | null
}

type EventLike = {
  reference_type?: string | null
  reference_id?: string | null
  metadata?: Record<string, unknown> | null
}

const clean = (value: unknown) => {
  const text = String(value ?? '').trim()
  return text || null
}

function labelFor(orderNumber: string | null, customerName: string | null) {
  if (orderNumber && customerName) return `Order ${orderNumber} · ${customerName}`
  if (orderNumber) return `Order ${orderNumber}`
  if (customerName) return customerName
  return null
}

export async function resolveEventReferences<T extends EventLike>(
  db: SupabaseClient,
  events: T[],
): Promise<Array<T & { order_number: string | null; customer_name: string | null; reference_label: string | null }>> {
  const offlineIds = Array.from(new Set(events
    .filter(event => event.reference_id && OFFLINE_REFERENCE_TYPES.has(String(event.reference_type || '')))
    .map(event => String(event.reference_id))))
  const platformIds = Array.from(new Set(events
    .filter(event => event.reference_id && event.reference_type === 'platform_order')
    .map(event => String(event.reference_id))))

  const byId = new Map<string, EventReference>()
  const lookups: Array<PromiseLike<unknown>> = []
  if (offlineIds.length) {
    lookups.push(db.from('offline_orders')
      .select('id,order_number:list_data->>orderNumber,customer_name:list_data->>customerName,data_order_number:data->>orderNumber,data_customer_name:data->>customerName')
      .in('id', offlineIds)
      .then(({ data }) => {
        for (const row of data || []) {
          const orderNumber = clean((row as any).order_number) || clean((row as any).data_order_number)
          const customerName = clean((row as any).customer_name) || clean((row as any).data_customer_name)
          byId.set(String((row as any).id), { orderNumber, customerName, label: labelFor(orderNumber, customerName) })
        }
      }))
  }
  if (platformIds.length) {
    lookups.push(db.from('production_orders')
      .select('id,orderNumber,customerName')
      .in('id', platformIds)
      .then(({ data }) => {
        for (const row of data || []) {
          const orderNumber = clean((row as any).orderNumber)
          const customerName = clean((row as any).customerName)
          byId.set(String((row as any).id), { orderNumber, customerName, label: labelFor(orderNumber, customerName) })
        }
      }))
  }
  // A failed lookup must not break stock history; unresolved sales simply
  // show without a customer/order line instead of a raw UUID.
  await Promise.allSettled(lookups)

  return events.map(event => {
    const resolved = event.reference_id ? byId.get(String(event.reference_id)) : undefined
    const orderNumber = resolved?.orderNumber || clean(event.metadata?.orderNumber)
    const customerName = resolved?.customerName || clean(event.metadata?.customerName)
    const reference = clean(event.reference_id)
    const label = labelFor(orderNumber, customerName)
      || (reference && !UUID.test(reference) ? reference : null)
    return { ...event, order_number: orderNumber, customer_name: customerName, reference_label: label }
  })
}
