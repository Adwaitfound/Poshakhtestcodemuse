import { indiaDate, validateOrderDate } from './offline-order-dates'

export interface MetaInsightRow {
  date_start: string
  date_stop: string
  spend?: string
  impressions?: string
  clicks?: string
  actions?: { action_type: string; value: string }[]
  action_values?: { action_type: string; value: string }[]
}

export function financeDateRange(from: string, to: string) {
  validateOrderDate(from)
  validateOrderDate(to)
  const count = (Date.parse(to) - Date.parse(from)) / 86400_000 + 1
  if (count < 1 || count > 3660) throw new Error('Choose an ordered date range of at most 3660 days.')
  const dates = Array.from({ length: count }, (_, i) => new Date(Date.parse(from) + i * 86400_000).toISOString().slice(0, 10))
  const nextDay = new Date(Date.parse(to) + 86400_000).toISOString().slice(0, 10)
  return { dates, start: `${from}T00:00:00+05:30`, end: `${nextDay}T00:00:00+05:30` }
}

function action(row: MetaInsightRow, types: string[]) {
  // Aliases overlap. Select one family per source row, before combining accounts.
  const type = types.find(type => row.actions?.some(a => a.action_type === type) || row.action_values?.some(a => a.action_type === type))
  return {
    count: Number(row.actions?.find(a => a.action_type === type)?.value || 0),
    value: Number(row.action_values?.find(a => a.action_type === type)?.value || 0),
  }
}

export function metaFinanceDays(rows: MetaInsightRow[], dates: string[]) {
  const byDay = new Map(dates.map(date => [date, {
    date, spend: 0, impressions: 0, clicks: 0, purchases: 0, purchaseValue: 0,
    addToCart: 0, initiateCheckout: 0, landingPageViews: 0,
  }]))
  for (const row of rows) {
    const day = byDay.get(row.date_start)
    if (!day) throw new Error('Meta returned a date outside the requested report.')
    const purchase = action(row, ['offsite_conversion.fb_pixel_purchase', 'purchase', 'omni_purchase'])
    day.purchases += purchase.count
    day.purchaseValue += purchase.value
    day.addToCart += action(row, ['offsite_conversion.fb_pixel_add_to_cart', 'add_to_cart', 'omni_add_to_cart']).count
    day.initiateCheckout += action(row, ['offsite_conversion.fb_pixel_initiate_checkout', 'initiate_checkout', 'omni_initiated_checkout']).count
    day.landingPageViews += action(row, ['landing_page_view']).count
    day.spend += Number(row.spend || 0)
    day.impressions += Number(row.impressions || 0)
    day.clicks += Number(row.clicks || 0)
  }
  return Array.from(byDay.values()).map(day => {
    if (Object.values(day).some(value => typeof value === 'number' && !Number.isFinite(value))) {
      throw new Error('Meta returned an invalid report metric.')
    }
    return {
      ...day,
      cpc: day.clicks > 0 ? day.spend / day.clicks : 0,
      cpm: day.impressions > 0 ? day.spend / day.impressions * 1000 : 0,
      ctr: day.impressions > 0 ? day.clicks / day.impressions * 100 : 0,
      roas: day.spend > 0 ? day.purchaseValue / day.spend : 0,
      cac: day.purchases > 0 ? day.spend / day.purchases : 0,
    }
  })
}

export interface FinanceOrder {
  id: string
  createdAt: string | null
  orderDate: string | null
  platform: string | null
  source: string | null
  status: string | null
  quantity: number | string | null
  finalSellingPrice: number | string | null
  orderTotal: number | string | null
  discount: number | string | null
  fabricCost: number | string | null
  stitchingCost: number | string | null
  productionCostPerPiece: number | string | null
  acquisitionCost: number | string | null
  codCharge: number | string | null
  shippingCost: number | string | null
  deliveryCost: number | string | null
  otherExpenses: number | string | null
}

function number(value: number | string | null) {
  if (value === null) return 0
  const parsed = Number(String(value).replace(/[^0-9.\-]/g, ''))
  if (!Number.isFinite(parsed)) throw new Error('A stored order has an invalid financial amount.')
  return parsed
}

export function storeFinanceDays(orders: FinanceOrder[], dates: string[]) {
  const byDay = new Map(dates.map(date => [date, { revenue: 0, orders: 0, shopify: 0, amazon: 0, other: 0, nonAdCost: 0 }]))
  const seen = new Set<string>()
  for (const order of orders) {
    if (!order.id || seen.has(order.id)) throw new Error('Stored order report contains missing or repeated row IDs.')
    seen.add(order.id)
    if ((order.status || '').toLowerCase().includes('cancel')) continue
    const timestamp = order.createdAt || order.orderDate
    if (!timestamp) throw new Error('A stored order has no reporting date.')
    const date = /^\d{4}-\d{2}-\d{2}$/.test(timestamp) ? validateOrderDate(timestamp) : indiaDate(new Date(timestamp))
    const day = byDay.get(date)
    if (!day) throw new Error('A stored order falls outside the requested India date range.')
    const revenue = (number(order.finalSellingPrice) || number(order.orderTotal)) - number(order.discount)
    if (revenue <= 0 && !(order.status || '').toLowerCase().includes('shipped')) continue
    const fabric = number(order.fabricCost)
    const stitch = number(order.stitchingCost)
    const production = fabric === 0 && stitch === 0 ? number(order.productionCostPerPiece) * (number(order.quantity) || 1) : 0
    day.revenue += revenue
    day.orders += 1
    day.nonAdCost += fabric + stitch + production + number(order.acquisitionCost) + number(order.codCharge) +
      number(order.shippingCost) + number(order.deliveryCost) + number(order.otherExpenses)
    const source = `${order.platform || ''} ${order.source || ''}`.toLowerCase()
    if (source.includes('shopify')) day.shopify += revenue
    else if (source.includes('amazon')) day.amazon += revenue
    else day.other += revenue
  }
  return byDay
}
