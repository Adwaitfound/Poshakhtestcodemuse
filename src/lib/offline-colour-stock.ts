export interface ColourStockItem {
  productCategory?: string | null
  type?: string | null
  id: string
  name?: string
  itemType?: string
  stockGroupId?: string
  stockGroupName?: string
  colourName?: string
  colourPriceOverride?: number | null
  stockMeters?: number
  quantity?: number
  stockBreakdown?: Record<string, number>
  sizeBreakdown?: Record<string, number>
  sellingPrice?: number
  imageUrl?: string
  createdAt?: string
  invoiceId?: string
  costPerMeter?: number | null
  costPrice?: number | null
}

export interface OfflineStockGroup {
  id: string
  store_id: 'fc' | 'br'
  name: string
  selling_price: number
  notes: string
  image_url: string
  version: number
  item_type: string
  purchase_invoice_id?: string | null
  purchase_unit_cost?: number | null
}

export interface VariationDraft {
  productName: string
  itemType: string
  sellingPrice: string
  variationName: string
  imageUrl?: string
  receipt: { quantity: string; invoiceId: string; unitCost: string }
}

export function variationReceiptDefaults(item: ColourStockItem, group?: OfflineStockGroup) {
  const invoiceId = item.invoiceId || group?.purchase_invoice_id || ''
  const itemCost = (item.itemType || 'Fabric') === 'Fabric' ? item.costPerMeter : item.costPrice
  const cost = item.invoiceId
    ? itemCost ?? (invoiceId === group?.purchase_invoice_id ? group?.purchase_unit_cost : null)
    : group?.purchase_invoice_id ? group.purchase_unit_cost : itemCost
  return { invoiceId, unitCost: cost == null ? '' : String(cost) }
}

export function validVariationPhoto(value: unknown): value is string {
  return typeof value === 'string' && value.length <= 2000000
    && (value === '' || /^data:image\/(?:jpeg|png|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(value))
}

export function stockNameSuggestions(query: string, itemType: string, items: readonly ColourStockItem[], groups: readonly OfflineStockGroup[]) {
  const normalized = (name: string) => words(name).join(' ')
  const baseName = (name: string) => name.trim().replace(/[\s_-]+\d+$/, '').trim()
  const term = normalized(baseName(query))
  const matches = (name: string) => normalized(name).includes(term) || normalized(query).includes(normalized(name))
  if (term.length < 2) return { groups: [], items: [], groupNames: [] }
  const matchedGroups = groups.filter(group => group.item_type === itemType && matches(group.name))
    .sort((a, b) => a.name.localeCompare(b.name)).slice(0, 5)
  const categoryItems = items.filter(item => (item.itemType || 'Fabric') === itemType)
  const matchedItems = categoryItems.filter(item => !!item.name && matches(item.name))
    .sort((a, b) => (a.name || '').localeCompare(b.name || '')).slice(0, 5)
  const candidates = [...commonProductNames(categoryItems, itemType),
    ...categoryItems.filter(item => !item.stockGroupId && item.name).map(item => baseName(item.name || ''))]
  const names = new Map<string, string>()
  for (const name of candidates) {
    const key = normalized(name)
    if (key && matches(name) && !groups.some(group => group.item_type === itemType && normalized(group.name) === key)) names.set(key, name)
  }
  const groupNames = Array.from(names.values()).sort((a, b) => a.length - b.length || a.localeCompare(b)).slice(0, 4)
  return { groups: matchedGroups, items: matchedItems, groupNames }
}

export function colourStockTotals(items: readonly ColourStockItem[]) {
  const fabric = items.length === 0 || (items[0].itemType || 'Fabric') === 'Fabric'
  let millimetres = 0
  let pieces = 0
  let leftover = 0
  const prices = new Set<number>()
  for (const item of items) {
    const metres = fabric ? Math.max(0, Math.round(Number(item.stockMeters || 0) * 1000)) : 0
    millimetres += metres
    pieces += fabric ? Math.floor(metres / 2500) : variationQuantity(item)
    leftover += metres % 2500
    prices.add(Number(item.sellingPrice || 0))
  }
  return { colours: items.length, metres: millimetres / 1000, pieces, leftoverMetres: leftover / 1000,
    price: prices.size === 1 ? Math.round(Array.from(prices)[0] * (fabric ? 250 : 100)) / 100 : null }
}

export function variationQuantity(item: ColourStockItem): number {
  const breakdown = stockBreakdownOf(item)
  return Object.keys(breakdown).length
    ? Object.values(breakdown).reduce((sum, quantity) => sum + Number(quantity || 0), 0)
    : Number(item.quantity || 0)
}

export function stockBreakdownOf(item: { stockBreakdown?: Record<string, number>; sizeBreakdown?: Record<string, number> }): Record<string, number> {
  return [item.stockBreakdown, item.sizeBreakdown].find(value =>
    value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0
  ) || {}
}

function words(name: string): string[] {
  return name.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)
}

export function matchesProductName(itemName: string, groupName: string): boolean {
  const source = ` ${words(itemName).join(' ')} `
  const target = words(groupName).join(' ')
  return !!target && source.includes(` ${target} `)
}

export function suggestedVariationName(itemName: string, groupName: string): string {
  const original = itemName.trim().split(/[\s_-]+/)
  const groupWords = words(groupName)
  const start = original.findIndex((_, index) => groupWords.length > 0
    && words(original.slice(index, index + groupWords.length).join(' ')).join(' ') === groupWords.join(' '))
  if (start < 0) return itemName.trim()
  return [...original.slice(0, start), ...original.slice(start + groupWords.length)].join(' ').replace(/^[\s-]+|[\s-]+$/g, '')
}

export function commonProductNames(items: readonly ColourStockItem[], itemType: string): string[] {
  const candidates = new Map<string, { label: string; ids: Set<string> }>()
  for (const item of items.filter(row => !row.stockGroupId && (row.itemType || 'Fabric') === itemType)) {
    const tokens = (item.name || '').trim().split(/\s+/)
    for (let length = 2; length <= Math.min(tokens.length, 5); length++) {
      for (let start = 0; start + length <= tokens.length; start++) {
        const label = tokens.slice(start, start + length).join(' ')
        const key = words(label).join(' ')
        if (!key) continue
        let candidate = candidates.get(key)
        if (!candidate) { candidate = { label, ids: new Set() }; candidates.set(key, candidate) }
        candidate.ids.add(item.id)
      }
    }
  }
  return Array.from(candidates.values()).filter(candidate => candidate.ids.size >= 2)
    .sort((a, b) => b.ids.size - a.ids.size || b.label.length - a.label.length || a.label.localeCompare(b.label))
    .slice(0, 20).map(candidate => candidate.label)
}

export function colourStockEntries<T extends ColourStockItem>(items: readonly T[]): ({ kind: 'item'; item: T } | { kind: 'group'; id: string; name: string; items: T[] })[] {
  const entries: ReturnType<typeof colourStockEntries<T>> = []
  const groups = new Map<string, { kind: 'group'; id: string; name: string; items: T[] }>()
  for (const item of items) {
    if (!item.stockGroupId) { entries.push({ kind: 'item', item }); continue }
    let group = groups.get(item.stockGroupId)
    if (!group) {
      group = { kind: 'group', id: item.stockGroupId, name: item.stockGroupName || item.name || '', items: [] }
      groups.set(item.stockGroupId, group)
      entries.push(group)
    }
    group.items.push(item)
  }
  return entries
}
