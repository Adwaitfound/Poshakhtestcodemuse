import { usesOfflineDataBroker, type AccessProfile } from './team-access'

export function isPrivateFinancialField(key: string): boolean {
  const normalized = key.replace(/[^a-z0-9]/gi, '').toLowerCase()
  return /cost|profit|margin|expense|valuation|wage|earning|piecerate|payrate|commission|remittance|cutamount|codcharge/.test(normalized)
    || ['unitrate', 'cuttingrate', 'stitchingrate', 'rateperpiece', 'ratepermeter', 'bankbalance', 'salary', 'purchaseprice', 'buyprice', 'vendorprice', 'stockvalue'].includes(normalized)
}

export function withoutPrivateFinancials<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutPrivateFinancials) as T
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).filter(([key]) => !isPrivateFinancialField(key))
    .map(([key, item]) => [key, withoutPrivateFinancials(item)])) as T
}

export function containsPrivateFinancials(value: unknown): boolean {
  if (Array.isArray(value)) return value.some(containsPrivateFinancials)
  if (!value || typeof value !== 'object') return false
  return Object.entries(value).some(([key, item]) => isPrivateFinancialField(key) || containsPrivateFinancials(item))
}

export function withoutTailorFinancials(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(withoutTailorFinancials)
  if (!value || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value)
    .filter(([key]) => !isPrivateFinancialField(key) && !/rate|amount|earn|salary|pay/i.test(key))
    .map(([key, item]) => [key, withoutTailorFinancials(item)]))
}

export function retainPrivateFinancials(current: unknown, proposed: unknown): unknown {
  if (Array.isArray(current) && Array.isArray(proposed)) {
    return proposed.map(item => {
      const identity = (entry: unknown) => entry && typeof entry === 'object'
        ? (() => {
          const row = entry as Record<string, unknown>
          if (row.id || row.barcode) return String(row.id || row.barcode)
          const product = row.productId || row.fabricId || row.outfitId || row.name || row.type || row.garmentType
          return product ? `${product}:${row.size || ''}:${row.type || row.garmentType || ''}` : undefined
        })() : undefined
      const id = identity(item)
      if (id) {
        const matches = current.filter(previous => identity(previous) === id)
        if (matches.length > 1 && matches.some(containsPrivateFinancials)) throw new Error('Accounting items require unique identities')
        return retainPrivateFinancials(matches[0], item)
      }
      if (current.some(containsPrivateFinancials)) throw new Error('This item needs a stable identity before its private accounting fields can be preserved')
      return item
    })
  }
  if (!current || !proposed || typeof current !== 'object' || typeof proposed !== 'object') return proposed
  const result: Record<string, unknown> = { ...proposed }
  for (const [key, value] of Object.entries(current)) {
    if (isPrivateFinancialField(key)) result[key] = value
    else if (key in result) result[key] = retainPrivateFinancials(value, result[key])
  }
  return result
}
export function operationsView<T>(value: T, profile?: AccessProfile | null): T {
  return usesOfflineDataBroker(profile) ? withoutPrivateFinancials(value) : value
}

