export type LabelPrice = {
  amount: number
  basis: 'piece' | 'metre' | 'cut' | 'cut_2_5m'
  length?: number
}

export type FabricSelling = { mode: 'metre' } | { mode: 'fixed'; length: number }

export function validFabricLength(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0 && value <= 10000
    && Math.round(value * 1000) / 1000 === value
}

export function fabricSelling(unit: { unit_type: string; current_quantity: number | string; metadata?: Record<string, unknown> }): FabricSelling {
  const mode = unit.metadata?.fabricSellingMode
  if (mode === 'metre' || (!mode && unit.unit_type !== 'fabric_cut')) return { mode: 'metre' }
  const length = mode === 'fixed' ? Number(unit.metadata?.fabricSellingLength) : Number(unit.current_quantity)
  if ((mode && mode !== 'fixed') || !validFabricLength(length)
    || Math.round(Number(unit.current_quantity) * 1000) !== Math.round(length * 1000)) {
    throw new Error('Fabric label length no longer matches this piece. Review its selling length before printing or selling.')
  }
  return { mode: 'fixed', length }
}

export function labelInventoryTypeMatches(itemType: unknown, unitType: string): boolean {
  const isFabricItem = String(itemType || '').trim().toLowerCase() === 'fabric'
  const isFabricUnit = unitType === 'fabric_roll' || unitType === 'fabric_cut'
  const isPieceUnit = unitType === 'outfit' || unitType === 'accessory' || unitType === 'other'
  return isFabricItem ? isFabricUnit : isPieceUnit
}

export function labelPrice(sellingPrice: unknown, unitType: string, _locationType: string, unit?: { current_quantity: number | string; metadata?: Record<string, unknown> }): LabelPrice | null {
  const rate = Number(sellingPrice)
  if (!Number.isFinite(rate) || rate <= 0) return null
  const fabric = unitType === 'fabric_roll' || unitType === 'fabric_cut'
  const selling = fabric ? fabricSelling({ unit_type: unitType, current_quantity: unit?.current_quantity ?? 0, metadata: unit?.metadata }) : null
  const amount = Math.round(rate * (selling?.mode === 'fixed' ? selling.length : 1) * 100) / 100
  if (!Number.isFinite(amount)) return null
  return { amount, basis: fabric ? selling?.mode === 'fixed' ? 'cut' : 'metre' : 'piece',
    ...(selling?.mode === 'fixed' ? { length: selling.length } : {}) }
}

export function labelPriceBasis(price: LabelPrice): string {
  return price.basis === 'cut' ? `${price.length} m` : price.basis === 'cut_2_5m' ? '2.5 m' : price.basis === 'metre' ? 'm' : ''
}

export function labelPriceText(price: LabelPrice): string {
  const amount = price.amount.toLocaleString('en-IN', { minimumFractionDigits: 0, maximumFractionDigits: 2 })
  const basis = labelPriceBasis(price)
  const suffix = basis ? ` / ${basis}` : ''
  return `Rs ${amount}${suffix}`
}