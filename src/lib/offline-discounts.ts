export interface DiscountOffer {
  id: string
  name: string
  code: string
  kind: 'percent' | 'fixed' | 'buy2get1' | 'saree1get1' | 'buy3get1'
  value: number
  audience: 'all' | 'first' | 'repeat' | 'vip' | 'winback'
  minOrders: number
  minSpend: number
  inactiveDays: number
  minSubtotal: number
  maxDiscount: number | null
  startsAt: string | null
  endsAt: string | null
  active: boolean
  storeIds: ('fc' | 'br')[]
}

export interface DiscountSelection {
  code?: string
  expectedTotal?: number
  manual?: { kind: 'percent' | 'fixed'; value: number; reason: string }
}

export interface DiscountQuote {
  subtotal: number
  offerAmount: number
  manualAmount: number
  discountTotal: number
  total: number
  offer: DiscountOffer | null
  manual: DiscountSelection['manual'] | null
  suggestions: { offer: DiscountOffer; amount: number }[]
  loyalty: { orders: number; spend: number; lastPurchase: string | null }
}

export interface DiscountCart {
  storeId: string
  phone: string
  totalBill: number
  items: { qty: number; price: number; unitType?: string; stockId?: string; productId?: string }[]
  garments?: { fabricMeters: number; fabricRevenue: number }[]
}

export interface CheckoutDiscount {
  selection: DiscountSelection
  quote: DiscountQuote | null
  context: string
}

export function hasDiscount(selection?: DiscountSelection): boolean {
  return Boolean(selection?.code?.trim() || selection?.manual)
}

export async function requestDiscountQuote(order: DiscountCart, selection: DiscountSelection, signal: AbortSignal): Promise<DiscountQuote> {
  const response = await fetch('/api/fc/discounts/quote', {
    method: 'POST', credentials: 'include', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ order, selection }),
  })
  if (!response.headers.get('content-type')?.includes('application/json')) {
    throw new Error(response.status === 404
      ? 'Discount service was not found. Refresh the app; if this is local dev, restart the dev server and retry.'
      : 'Discount service returned an unexpected response. Refresh the app and retry.')
  }
  const result = await response.json()
  if (!response.ok) throw new Error(typeof result?.error === 'string' ? result.error : 'Could not check discounts')
  const quote = result?.quote
  if (!quote || !['subtotal', 'offerAmount', 'manualAmount', 'discountTotal', 'total'].every(field => typeof quote[field] === 'number' && Number.isFinite(quote[field]) && quote[field] >= 0)
    || !quote.loyalty || !Number.isFinite(quote.loyalty.orders) || !Number.isFinite(quote.loyalty.spend) || !Array.isArray(quote.suggestions)
    || quote.suggestions.some((suggestion: { offer?: { id?: string; name?: string; code?: string }; amount?: number } | null) => !suggestion?.offer || typeof suggestion.offer.id !== 'string' || typeof suggestion.offer.name !== 'string' || typeof suggestion.offer.code !== 'string' || typeof suggestion.amount !== 'number' || !Number.isFinite(suggestion.amount))) {
    throw new Error('Discount service returned an invalid quote. Retry before applying a discount.')
  }
  return quote as DiscountQuote
}

export function validateOffer(input: unknown): Omit<DiscountOffer, 'id'> & { id?: string } {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid discount offer')
  const value = input as Record<string, unknown>
  const number = (key: string, fallback = 0) => {
    const n = value[key] === undefined ? fallback : Number(value[key])
    if (!Number.isFinite(n) || n < 0) throw new Error(`${key} must be a non-negative number`)
    return n
  }
  const kind = value.kind
  const audience = value.audience
  if (kind !== 'percent' && kind !== 'fixed' && kind !== 'buy2get1' && kind !== 'saree1get1' && kind !== 'buy3get1') throw new Error('Choose a valid offer type')
  if (audience !== 'all' && audience !== 'first' && audience !== 'repeat' && audience !== 'vip' && audience !== 'winback') throw new Error('Choose a valid audience')
  const name = String(value.name || '').trim()
  const code = String(value.code || '').trim().toUpperCase()
  if (!name || name.length > 100 || !/^[A-Z0-9_-]{2,40}$/.test(code)) throw new Error('A name and 2–40 character code (letters, numbers, _ or -) are required')
  const amount = number('value')
  if ((kind === 'percent' || kind === 'fixed') && (!(amount > 0) || (kind === 'percent' && amount > 100))) throw new Error('Offer amount must be positive; percentage cannot exceed 100')
  const minOrders = number('minOrders')
  const inactiveDays = number('inactiveDays', 90)
  if (!Number.isInteger(minOrders) || !Number.isInteger(inactiveDays) || inactiveDays < 1) throw new Error('Purchase count and inactive days must be whole numbers; days must be positive')
  const date = (key: string) => {
    if (!value[key]) return null
    if (typeof value[key] !== 'string' || !Number.isFinite(Date.parse(value[key]))) throw new Error(`Invalid ${key}`)
    return new Date(value[key] as string).toISOString()
  }
  const startsAt = date('startsAt'), endsAt = date('endsAt')
  if (startsAt && endsAt && startsAt >= endsAt) throw new Error('End date must be after start date')
  const storeIds = value.storeIds
  if (!Array.isArray(storeIds) || !storeIds.length || storeIds.some(id => id !== 'fc' && id !== 'br')) throw new Error('Select at least one offline store')
  if (typeof value.active !== 'boolean') throw new Error('Choose whether the offer is active')
  if (value.id !== undefined && (typeof value.id !== 'string' || !/^[0-9a-f-]{36}$/i.test(value.id))) throw new Error('Invalid offer ID')
  return {
    ...(typeof value.id === 'string' ? { id: value.id } : {}), name, code, kind, audience,
    value: amount, minOrders, minSpend: number('minSpend'), inactiveDays,
    minSubtotal: number('minSubtotal'), maxDiscount: value.maxDiscount == null || value.maxDiscount === '' ? null : number('maxDiscount'),
    startsAt, endsAt, active: value.active, storeIds: (['fc', 'br'] as const).filter(id => storeIds.includes(id)),
  }
}
