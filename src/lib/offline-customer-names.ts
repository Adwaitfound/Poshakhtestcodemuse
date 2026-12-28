import type { SupabaseClient } from '@supabase/supabase-js'

interface NamedOrder {
  customerId?: string | null
  customer_id?: string | null
  customerName?: string | null
  customerNameProfile?: { id: string; revision: number }
}
interface NamedCustomer {
  id: string
  name?: string | null
  profileRevision?: number | string | null
  customerRevision?: number | string | null
  revision?: number | string | null
}

export function withCurrentCustomerNames<T extends NamedOrder>(orders: readonly T[], customers: readonly NamedCustomer[]): T[] {
  const profiles = new Map(customers.map(customer => [customer.id, customer]))
  return orders.map(order => {
    const profile = profiles.get(order.customerId || order.customer_id || '')
    if (!profile?.name?.trim()) return order
    const value = Number(profile.profileRevision ?? profile.customerRevision ?? profile.revision ?? 0)
    const revision = Number.isFinite(value) ? value : 0
    if (order.customerNameProfile?.id === profile.id && order.customerNameProfile.revision > revision) return order
    return { ...order, customerName: profile.name.trim(), customerNameProfile: { id: profile.id, revision } }
  })
}

export function withCurrentCustomerName<T extends NamedOrder>(order: T, customers: readonly NamedCustomer[]): T {
  return withCurrentCustomerNames([order], customers)[0]
}

export async function loadCurrentCustomerNames(client: SupabaseClient, orders: readonly NamedOrder[]) {
  const ids = Array.from(new Set(orders.map(order => order.customerId || order.customer_id || '').filter(Boolean)))
  const customers: NamedCustomer[] = []
  for (let start = 0; start < ids.length; start += 200) {
    const { data, error } = await client.from('offline_customers')
      .select('id,name:data->>name,profileRevision:data->>profileRevision,customerRevision:data->>customerRevision,revision:data->>revision')
      .in('id', ids.slice(start, start + 200))
    if (error) throw new Error('Could not refresh linked customer names. Retry before printing the bill.')
    customers.push(...(data || []))
  }
  return customers
}
