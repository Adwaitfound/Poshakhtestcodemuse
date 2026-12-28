import { onlineSkuSize, skuKey } from './online-sku'
import { tailorProductKey } from './tailor-product'

type Row = Record<string, unknown>
export type ShortageSnapshot = {
  orders: Row[]
  products: Row[]
  variants: Row[]
  listings: Row[]
  titles: Row[]
  work: Row[]
}
export type OrderShortage = {
  key: string
  productId: string
  product: string
  size: string
  demand: number
  ready: number
  queued: number
  shortage: number
  orders: { id: string; number: string; platform: string; quantity: number }[]
}
export type ShortageReport = {
  revision: string
  checkedAt: string
  groups: OrderShortage[]
  issues: { source: string; message: string }[]
  canApprove: boolean
  eligibleOrders: number
}

function text(value: unknown) { return typeof value === 'string' ? value.trim() : '' }
function record(value: unknown): Row {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid shortage source data')
  return value as Row
}
function quantity(value: unknown): number {
  if (value === null || value === undefined || value === '') throw new Error('Missing quantity')
  const result = Number(value)
  if (!Number.isSafeInteger(result) || result < 0) throw new Error('Invalid quantity')
  return result
}
function sizeKey(value: unknown) {
  return onlineSkuSize(text(value)) || (text(value).toLowerCase() === 'custom size' ? 'Custom size' : null)
}
function terminal(order: Row) {
  return Boolean(order.stockDeductedAt) || /cancel|shipped|delivered|in transit|returned|refund|closed/i.test(text(order.status))
    || ['FULFILLED', 'SHIPPED', 'CANCELLED', 'CANCELED'].includes(text(order.fulfillmentStatus).toUpperCase())
}

export function orderShortageReport(snapshot: ShortageSnapshot, revision: string): ShortageReport {
  for (const key of ['orders', 'products', 'variants', 'listings', 'titles', 'work'] as const) {
    if (!Array.isArray(snapshot[key])) throw new Error(`Missing shortage source: ${key}`)
  }
  const issues: ShortageReport['issues'] = []
  const products = new Map(snapshot.products.map(product => [text(product.id), product]))
  const groups = new Map<string, OrderShortage>()
  const supply = new Map<string, number>()
  const addIssue = (source: string, error: unknown) => issues.push({ source, message: error instanceof Error ? error.message : String(error) })
  const keyFor = (id: string, size: string) => JSON.stringify([id, size])
  const productForWork = (row: Row) => {
    const id = text(row.productId) || text(row.product_id)
    if (id) {
      if (!products.has(id)) throw new Error('Queued work refers to a missing inventory outfit')
      return id
    }
    const name = text(row.product) || text(row.product_name)
    const matches = new Set([
      ...snapshot.products.filter(product => tailorProductKey(text(product.name)) === tailorProductKey(name)).map(product => text(product.id)),
      ...snapshot.titles.filter(link => tailorProductKey(text(link.title)) === tailorProductKey(name)).map(link => text(link.product_id)),
    ])
    if (!name || matches.size !== 1) throw new Error('Match queued work to one inventory outfit before approving more production')
    const matched = [...matches][0]
    if (!products.has(matched)) throw new Error('Reviewed listing refers to a missing inventory outfit')
    return matched
  }
  for (const row of snapshot.work) {
    if (row.deletedAt || row.voidedAt || row.costingBatchId || text(row.workType || row.work_type) === 'Cut') continue
    if (!['Shopify / Website', 'Amazon', 'Myntra'].includes(text(row.platform))) continue
    const isLedger = row.collection === 'ledger'
    if (isLedger ? row.type !== 'production' || row.qcStatus !== 'pending' : !['pending', 'rejected', 'in_progress', 'awaiting_approval'].includes(text(row.status))) continue
    try {
      const id = productForWork(row)
      const sizes = isLedger ? record(row.sizes) : { [text(row.size)]: row.quantity }
      for (const [rawSize, amount] of Object.entries(sizes)) {
        const size = sizeKey(rawSize)
        if (!size) throw new Error('Queued work has an unmapped size')
        const qty = quantity(amount)
        const key = keyFor(id, size)
        supply.set(key, (supply.get(key) || 0) + qty)
      }
    } catch (error) { addIssue(`Work: ${text(row.product) || text(row.product_name) || text(row.id)} ${text(row.size)}`, error) }
  }
  let eligibleOrders = 0
  const seen = new Set<string>()
  for (const order of snapshot.orders) {
    if (!['Shopify', 'Amazon'].includes(text(order.platform)) || terminal(order)) continue
    const source = `${text(order.platform)} ${text(order.orderNumber) || text(order.id)}`
    if (order.platform === 'Amazon' && text(order.fulfillmentChannel).toUpperCase() === 'AFN') continue
    try {
      if (!text(order.id) || seen.has(text(order.id))) throw new Error('Missing or duplicated order ID')
      seen.add(text(order.id))
      if (order.platform === 'Amazon' && text(order.fulfillmentChannel).toUpperCase() !== 'MFN') throw new Error('Confirm merchant fulfilment (MFN); unknown channels are not suggested')
      const fulfillment = text(order.fulfillmentStatus).toUpperCase()
      if (!(order.platform === 'Shopify' ? ['UNFULFILLED', 'ON_HOLD', 'SCHEDULED'] : ['UNSHIPPED']).includes(fulfillment)) {
        throw new Error('Review partial or unknown fulfilment; remaining line quantities are not reliably imported')
      }
      if (!['Order Placed', 'In Production', 'Sent to Tailor', 'Ready to Ship'].includes(text(order.status))) {
        throw new Error('Review order status before including it in stitching demand')
      }
      const rawItems = Array.isArray(order.items) && order.items.length ? order.items : [order]
      // Resolve the complete order first so one bad line cannot create a partial suggestion.
      const resolved = rawItems.map(value => {
        const item = record(value)
        const sku = text(item.sku)
        if (!sku) throw new Error('Map the missing SKU in Online SKU Master')
        const canonical = snapshot.variants.filter(variant => skuKey(text(variant.sku)) === skuKey(sku))
        const matches = canonical.length ? canonical : order.platform === 'Shopify'
          ? snapshot.listings.filter(variant => skuKey(text(variant.sku)) === skuKey(sku)) : []
        const identities = new Set(matches.map(match => keyFor(text(match.product_id), text(match.size))))
        if (identities.size !== 1) throw new Error(`Map SKU ${sku} to one outfit and size in Online SKU Master`)
        const match = matches[0]
        const id = text(match.product_id)
        const size = sizeKey(match.size)
        if (!products.has(id) || !size) throw new Error(`SKU ${sku} has an invalid outfit or size mapping`)
        const savedId = text(item.outfitId) || (rawItems.length === 1 ? text(order.outfitId) : '')
        if (savedId && savedId !== id) throw new Error(`SKU ${sku} conflicts with the saved outfit; review its mapping`)
        const qty = quantity(item.currentQuantity ?? item.qty ?? item.quantity)
        return { id, size, qty }
      })
      eligibleOrders++
      for (const { id, size, qty } of resolved) {
        if (!qty) continue
        const key = keyFor(id, size)
        let group = groups.get(key)
        if (!group) {
          group = { key, productId: id, product: text(products.get(id)?.name), size, demand: 0, ready: 0, queued: supply.get(key) || 0, shortage: 0, orders: [] }
          groups.set(key, group)
        }
        group.demand += qty
        const existing = group.orders.find(row => row.id === text(order.id))
        if (existing) existing.quantity += qty
        else group.orders.push({ id: text(order.id), number: text(order.orderNumber), platform: text(order.platform), quantity: qty })
      }
    } catch (error) { addIssue(source, error) }
  }
  for (const group of groups.values()) {
    try {
      const stock = products.get(group.productId)?.stockBreakdown
      const breakdown = stock === null || stock === undefined ? {} : record(stock)
      // Aliased size keys must not make available stock disappear.
      group.ready = Object.entries(breakdown).filter(([size]) => sizeKey(size) === group.size)
        .reduce((sum, [, value]) => sum + quantity(value), 0)
      group.shortage = Math.max(0, group.demand - group.ready - group.queued)
    } catch (error) { addIssue(`${group.product} ${group.size}`, error) }
  }
  return {
    revision, checkedAt: new Date().toISOString(), eligibleOrders,
    groups: [...groups.values()].sort((a, b) => b.shortage - a.shortage || a.product.localeCompare(b.product) || a.size.localeCompare(b.size)),
    issues, canApprove: issues.length === 0,
  }
}

export function shortageTask(group: OrderShortage, actor: string) {
  if (!Number.isSafeInteger(group.shortage) || group.shortage <= 0) throw new Error('No shortage remains')
  const channels = new Set(group.orders.map(order => order.platform))
  return {
    productId: group.productId, product: group.product, size: group.size, quantity: group.shortage,
    platform: channels.size === 1 && channels.has('Amazon') ? 'Amazon' : 'Shopify / Website',
    workType: 'Both', status: 'pending', assignee: 'Any', priority: '3',
    createdBy: 'Order shortage review', approvedBy: actor,
    orderNumber: '', demandOrders: group.orders,
    note: 'Approved against pooled online order shortages. Review rate and work type before starting. Order cancellations do not automatically cancel this task.',
    demandReview: { demand: group.demand, ready: group.ready, queued: group.queued },
  }
}
