export type InsightStore = 'fc' | 'br'
export interface AgeTier { minDays: number; maxPercent: number }
export interface StockRules {
  tiers: AgeTier[]
  categoryTiers: Record<string, AgeTier[]>
  minMarginPercent: number
  deadDays: number
  coverWeeks: number
  safetyWeeks: number
  leadDays: number
  minPairCount: number
}

export const DEFAULT_STOCK_RULES: StockRules = {
  tiers: [{ minDays: 91, maxPercent: 10 }, { minDays: 181, maxPercent: 20 }, { minDays: 365, maxPercent: 30 }],
  categoryTiers: {},
  minMarginPercent: 15,
  deadDays: 90,
  coverWeeks: 6,
  safetyWeeks: 2,
  leadDays: 14,
  minPairCount: 3,
}

export const OLD_STOCK_REASON = 'Old stock'
export const AGE_BUCKETS = ['0–30 days', '31–60 days', '61–90 days', '91–180 days', '180+ days'] as const
export type AgeBucket = typeof AGE_BUCKETS[number]
export type StockStatus = 'out' | 'new' | 'dead' | 'slow' | 'healthy' | 'fast'

export interface InsightItem {
  id: string
  storeId: InsightStore
  name: string
  groupKey: string
  groupName: string
  colourName: string
  itemType: string
  unit: 'm' | 'pcs'
  onHand: number
  unitCost: number | null
  unitPrice: number | null
  receivedAt: string
  receivedSource: 'set' | 'invoice' | 'added'
  vendorName: string
  invoiceCode: string
  reorderPoint: number | null
  /** Pieces per size, when the item tracks sizes. */
  sizes?: Record<string, number>
  /** Online catalogue product this branch row was copied from; scanned labels may carry this id. */
  sourceId?: string
}

export interface InsightOrderLine { productId: string; name: string; category: string; qty: number; value: number }
export interface InsightOrder {
  id: string
  storeId: InsightStore
  createdAt: string
  customerKey: string
  linkedIds: string[]
  lines: InsightOrderLine[]
  services: string[]
  discount: { amount: number; reason: string; by: string } | null
}

export interface ItemInsight extends InsightItem {
  family: string
  style: string
  craft: string
  soldValue90: number
  ageDays: number
  bucket: AgeBucket
  sold30: number
  sold90: number
  lastSoldAt: string | null
  perDay: number
  daysCover: number | null
  status: StockStatus
  reorderQty: number
  tiedValue: number | null
  maxDiscountPercent: number
  discountBlocked: '' | 'no-cost' | 'no-price' | 'margin'
}

export interface TransferSuggestion { from: InsightStore; to: InsightStore; fromId: string; toId: string; name: string; qty: number; unit: 'm' | 'pcs'; fromStatus: StockStatus; toPerMonth: number }
export interface PairRule { from: string; to: string; fromLabel: string; toLabel: string; count: number; confidence: number; lift: number }
export interface DiscountUsage { orders: number; amount: number; byPerson: { name: string; orders: number; amount: number }[] }

const DAY = 86_400_000
const round = (value: number, places = 2) => Math.round(value * 10 ** places) / 10 ** places
const finite = (value: unknown) => { const number = Number(value); return value !== null && value !== '' && value !== undefined && Number.isFinite(number) ? number : null }
const label = (value: string) => value.trim().replace(/\s+/g, ' ').toLowerCase().replace(/\b\w/g, letter => letter.toUpperCase())
export const normaliseName = (value: string) => value.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()

function validTiers(value: unknown, field: string): AgeTier[] {
  if (!Array.isArray(value) || value.length > 8) throw new Error(`${field}: use up to 8 age steps`)
  const tiers = value.map(tier => {
    const minDays = Number(tier?.minDays), maxPercent = Number(tier?.maxPercent)
    if (!Number.isInteger(minDays) || minDays < 1 || minDays > 3650) throw new Error(`${field}: days must be whole numbers from 1 to 3650`)
    if (!Number.isFinite(maxPercent) || maxPercent < 0 || maxPercent > 90) throw new Error(`${field}: discount must be 0–90%`)
    return { minDays, maxPercent: round(maxPercent) }
  }).sort((a, b) => a.minDays - b.minDays)
  if (new Set(tiers.map(tier => tier.minDays)).size !== tiers.length) throw new Error(`${field}: each age step needs different days`)
  return tiers
}

export function validateStockRules(input: unknown): StockRules {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Invalid stock rules')
  const value = input as Record<string, unknown>
  const whole = (key: keyof StockRules, min: number, max: number) => {
    const number = value[key] === undefined ? Number(DEFAULT_STOCK_RULES[key]) : Number(value[key])
    if (!Number.isInteger(number) || number < min || number > max) throw new Error(`${key} must be a whole number from ${min} to ${max}`)
    return number
  }
  const categoryTiers: Record<string, AgeTier[]> = {}
  const rawCategories = value.categoryTiers ?? {}
  if (!rawCategories || typeof rawCategories !== 'object' || Array.isArray(rawCategories)) throw new Error('Invalid category rules')
  for (const [category, tiers] of Object.entries(rawCategories)) {
    const name = label(category)
    if (!name || name.length > 60) throw new Error('Category names must be 1–60 characters')
    categoryTiers[name] = validTiers(tiers, name)
  }
  const margin = value.minMarginPercent === undefined ? DEFAULT_STOCK_RULES.minMarginPercent : Number(value.minMarginPercent)
  if (!Number.isFinite(margin) || margin < 0 || margin > 300) throw new Error('Minimum margin must be 0–300%')
  return {
    tiers: validTiers(value.tiers ?? DEFAULT_STOCK_RULES.tiers, 'Age discounts'),
    categoryTiers,
    minMarginPercent: round(margin),
    deadDays: whole('deadDays', 14, 730),
    coverWeeks: whole('coverWeeks', 1, 52),
    safetyWeeks: whole('safetyWeeks', 0, 26),
    leadDays: whole('leadDays', 0, 180),
    minPairCount: whole('minPairCount', 2, 50),
  }
}

export function ageBucket(days: number): AgeBucket {
  return days <= 30 ? AGE_BUCKETS[0] : days <= 60 ? AGE_BUCKETS[1] : days <= 90 ? AGE_BUCKETS[2] : days <= 180 ? AGE_BUCKETS[3] : AGE_BUCKETS[4]
}

export function ageTier(item: Pick<InsightItem, 'itemType'>, ageDays: number, rules: StockRules): AgeTier | null {
  const tiers = rules.categoryTiers[label(item.itemType)] || rules.tiers
  return [...tiers].reverse().find(tier => ageDays >= tier.minDays) || null
}

/** Largest discount staff may give: the age step, but never below cost plus the minimum margin. */
export function ageDiscount(item: Pick<InsightItem, 'itemType' | 'unitCost' | 'unitPrice'>, ageDays: number, rules: StockRules): { maxPercent: number; blocked: ItemInsight['discountBlocked'] } {
  const tier = ageTier(item, ageDays, rules)
  if (!tier || tier.maxPercent <= 0) return { maxPercent: 0, blocked: '' }
  if (!(item.unitPrice && item.unitPrice > 0)) return { maxPercent: 0, blocked: 'no-price' }
  if (item.unitCost === null || !(item.unitCost > 0)) return { maxPercent: 0, blocked: 'no-cost' }
  const floor = item.unitCost * (1 + rules.minMarginPercent / 100)
  const room = Math.floor((1 - floor / item.unitPrice) * 100 + 1e-9)
  const maxPercent = Math.max(0, Math.min(tier.maxPercent, room))
  return { maxPercent, blocked: maxPercent < tier.maxPercent ? 'margin' : '' }
}

export function stockItemFromRow(row: Record<string, unknown>, invoiceDates: Record<string, string> = {}): InsightItem | null {
  const store = row.store_id
  if (store !== 'fc' && store !== 'br' || typeof row.id !== 'string') return null
  const itemType = String(row.itemType || 'Other').trim() || 'Other'
  const fabric = itemType.toLowerCase() === 'fabric'
  const breakdown = [row.stockBreakdown, row.sizeBreakdown].find(value => value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length) as Record<string, unknown> | undefined
  const pieces = breakdown ? Object.values(breakdown).reduce<number>((sum, qty) => sum + Math.max(0, Number(qty) || 0), 0) : Math.max(0, Number(row.quantity) || 0)
  const onHand = fabric ? Math.max(0, Number(row.stockMeters) || 0) : pieces
  const set = typeof row.receivedAt === 'string' && Number.isFinite(Date.parse(row.receivedAt)) ? row.receivedAt : ''
  const invoice = typeof row.invoiceId === 'string' ? invoiceDates[row.invoiceId] : ''
  const added = [row.createdAt, row.created_at].find(value => typeof value === 'string' && Number.isFinite(Date.parse(value))) as string | undefined
  const name = String(row.name || 'Unnamed stock').trim() || 'Unnamed stock'
  const groupId = typeof row.stockGroupId === 'string' && row.stockGroupId ? row.stockGroupId : ''
  const sizeEntries = !fabric && breakdown ? Object.entries(breakdown).map(([size, qty]) => [size, Math.max(0, Number(qty) || 0)] as const).filter(([size, qty]) => qty > 0 && size !== 'quantity') : []
  const sizes = sizeEntries.length ? Object.fromEntries(sizeEntries) : undefined
  return {
    ...(sizes ? { sizes } : {}),
    ...(typeof row.sourceFabricId === 'string' && row.sourceFabricId ? { sourceId: row.sourceFabricId } : {}),
    id: row.id, storeId: store, name, itemType, unit: fabric ? 'm' : 'pcs', onHand: round(onHand, 3),
    groupKey: groupId ? `group:${groupId}` : `item:${row.id}`,
    groupName: String(row.stockGroupName || row.ungroupedName || name).trim() || name,
    colourName: String(row.colourName || '').trim(),
    unitCost: finite(fabric ? row.costPerMeter ?? row.costPrice : row.costPrice ?? row.costPerMeter),
    unitPrice: finite(row.sellingPrice),
    receivedAt: set || invoice || added || new Date(0).toISOString(),
    receivedSource: set ? 'set' : invoice ? 'invoice' : 'added',
    vendorName: String(row.vendorName || '').trim(),
    invoiceCode: String(row.invoiceCode || '').trim(),
    reorderPoint: finite(row.reorderPoint),
  }
}

export function stockOrderFromRow(row: Record<string, unknown>, categories: Record<string, string> = {}): InsightOrder | null {
  if (typeof row.id !== 'string' || row.status === 'Cancelled') return null
  const store = row.storeId || 'fc'
  if (store !== 'fc' && store !== 'br') return null
  const createdAt = [row.orderDate, row.createdAt, row.created_at].find(value => typeof value === 'string' && Number.isFinite(Date.parse(value))) as string | undefined
  if (!createdAt) return null
  const lines = (Array.isArray(row.items) ? row.items : []).flatMap((item: Record<string, unknown>) => {
    const qty = Number(item?.qty)
    if (!item || !(qty > 0) || item.status === 'Returned') return []
    const productId = String(item.productId || String(item.stockId || '').replace(/^fc_fab:/, '') || '')
    const category = label(String(categories[productId] || item.category || (item.unitType === 'fabric_roll' ? 'Fabric' : '') || 'Other'))
    return [{ productId, name: String(item.itemName || 'Item'), category, qty, value: qty * (Number(item.price) || 0) }]
  })
  const services = (Array.isArray(row.garments) ? row.garments : []).flatMap((garment: Record<string, unknown>) =>
    garment && typeof garment.type === 'string' && garment.type.trim() && garment.status !== 'Cancelled' ? [`Stitching · ${label(garment.type)}`] : [])
  const discount = row.discount && typeof row.discount === 'object' ? row.discount as Record<string, unknown> : null
  const manual = discount?.manual && typeof discount.manual === 'object' ? discount.manual as Record<string, unknown> : null
  return {
    id: row.id, storeId: store, createdAt,
    customerKey: String(row.customerId || String(row.phone || row.customerPhone || '').replace(/\D/g, '').slice(-10) || row.id),
    linkedIds: [row.relatedProductOrderId, row.purchaseId].filter((value): value is string => typeof value === 'string' && !!value && value !== row.id),
    lines, services,
    discount: manual ? { amount: Number(discount?.manualAmount) || 0, reason: String(manual.reason || ''), by: String(discount?.appliedBy || '') } : null,
  }
}

function velocityWindow(ageDays: number) { return Math.max(7, Math.min(90, ageDays)) }

export const READY_MADE = 'Ready-made'
export const UNNAMED = 'Not in name'
const FAMILY_BY_TYPE: Record<string, string> = {
  fabric: 'Fabric', 'suit set': 'Suit & kurta sets', 'kurta set': 'Suit & kurta sets', 'kurta piece': 'Kurta pieces', saree: 'Sarees', dupatta: 'Dupattas',
  accessories: 'Jewellery & accessories', jewellery: 'Jewellery & accessories',
  outfit: READY_MADE, top: READY_MADE, shirt: READY_MADE, dress: READY_MADE, kurti: READY_MADE, kaftan: READY_MADE, "men's shirt": READY_MADE, "men's kurta": READY_MADE,
}
// Ready-made pieces are often saved as "Other"; their names still say what they are.
const GARMENT = /\b(tops?|shirts?|halter|dress|kurti|kaftaa?n|cami|racer ?back|tunic|kurta|jacket|blouse|co-?ord|mirae classic)\b/
// First match wins, so the more specific cut comes before the general one (a racerback halter dress is a racerback).
const STYLES: [string, RegExp][] = [
  ["Men's wear", /\bmen\W?s?\b/], ['Racerback', /racer ?back/], ['Halter', /halter/], ['Cami / strap top', /\bcami\b|strap/], ['Keyhole top', /keyhole/],
  ['Tie top', /tie[- ]?(top|neck|back)|side[- ]tie/], ['Wrap', /wrap/], ['Kaftan', /kaftaa?n/], ['Dress', /dress|midi/], ['Kurti & tunic', /kurti|tunic|kurta|mirae classic/],
  ['Shirt', /shirt/], ['Top', /\btops?\b/],
]
// Prints and techniques before base fabrics, so "Ajrakh cotton" counts as Ajrakh.
const CRAFTS: [string, RegExp][] = [
  ['Ajrakh', /ajrakh/], ['Kalamkari', /kalamkari/], ['Dabu', /dabu/], ['Pichwai', /pichwai/], ['Bagru', /bagru/], ['Sanganeri', /sanganer/], ['Ikat', /ikat/],
  ['Sambalpuri', /sambalpuri/], ['Jamdani', /jamdani/], ['Kantha', /kantha/], ['Warli', /warli/], ['Hand painted', /hand ?paint/], ['Patchwork', /patch ?work/],
  ['Mirror work', /mirror/], ['Embroidery', /embroid|chikan|cross st/], ['Block print', /block ?print/], ['Indigo', /indigo/], ['Banarasi', /banaras/],
  ['Chanderi', /chanderi/], ['Maheshwari', /maheshwari/], ['Mangalgiri', /mangalgiri/], ['Kota', /\bkota\b/], ['Tussar', /tussar|tussore/], ['Tissue', /tissue/],
  ['Mul mul', /mul ?mul/], ['Malai cotton', /malai/], ['Slub cotton', /slub/], ['Khadi', /khadi/], ['Modal', /modal/], ['Linen', /linen/],
  ['Georgette', /georgette/], ['Organza', /organza/], ['Silk', /silk/], ['Cotton', /cotton/],
]

/** Product family (what kind of thing it is), style (cut for ready-mades, otherwise craft) and craft/fabric, from the stock type and name. */
export function classifyProduct(itemType: string, ...names: string[]): { family: string; style: string; craft: string } {
  const type = itemType.trim().toLowerCase()
  const text = ` ${[itemType, ...names].join(' ').toLowerCase().replace(/[^a-z0-9']+/g, ' ')} `
  const family = FAMILY_BY_TYPE[type] || (/^jewel/.test(text.trim()) ? 'Jewellery & accessories' : GARMENT.test(text) ? READY_MADE : 'Other')
  const craft = CRAFTS.find(([, pattern]) => pattern.test(text))?.[0] || UNNAMED
  const style = family === READY_MADE ? STYLES.find(([, pattern]) => pattern.test(text))?.[0] || 'Other ready-made' : craft
  return { family, style, craft }
}

export type KindVerdict = 'fast' | 'steady' | 'slow' | 'stuck' | 'new'
export interface KindRow {
  key: string; label: string; unit: 'm' | 'pcs'; items: number; inStock: number; onHand: number; sold30: number; sold90: number; soldValue90: number
  stockAtCost: number; sellThrough: number; fast: number; dead: number; fresh: number; verdict: KindVerdict
}

function kindRow(key: string, label: string, list: ItemInsight[]): KindRow {
  const sum = (pick: (item: ItemInsight) => number) => list.reduce((total, item) => total + pick(item), 0)
  const stocked = list.filter(item => item.onHand > 0)
  const onHand = round(sum(item => item.onHand), 3), sold90 = round(sum(item => item.sold90), 3)
  const sellThrough = sold90 + onHand > 0 ? round(sold90 / (sold90 + onHand), 3) : 0
  const fresh = stocked.filter(item => item.status === 'new').length
  const verdict: KindVerdict = sold90 <= 0 ? (stocked.length && fresh === stocked.length ? 'new' : 'stuck') : sellThrough >= 0.5 ? 'fast' : sellThrough >= 0.2 ? 'steady' : 'slow'
  return {
    key, label, unit: list.some(item => item.unit === 'pcs') ? 'pcs' : 'm', items: list.length, inStock: stocked.length, onHand, sold30: round(sum(item => item.sold30), 3), sold90,
    soldValue90: round(sum(item => item.soldValue90)), stockAtCost: round(sum(item => item.tiedValue || 0)), sellThrough,
    fast: stocked.filter(item => item.status === 'fast').length, dead: stocked.filter(item => item.status === 'dead').length, fresh, verdict,
  }
}

/** Sales and stock per product family, and per style/craft inside each family. Sell-through = share of the last 90 days' stock that sold. */
export function kindReport(insights: ItemInsight[], by: 'style' | 'craft' = 'style') {
  const order = <T extends KindRow>(rows: T[]) => rows.sort((a, b) => b.soldValue90 - a.soldValue90 || b.sellThrough - a.sellThrough || b.stockAtCost - a.stockAtCost)
  const families = new Map<string, ItemInsight[]>()
  for (const item of insights) families.set(item.family, [...(families.get(item.family) || []), item])
  return order(Array.from(families, ([family, list]) => {
    const groups = new Map<string, ItemInsight[]>()
    for (const item of list) groups.set(item[by], [...(groups.get(item[by]) || []), item])
    return { ...kindRow(family, family, list), groups: order(Array.from(groups, ([label, members]) => kindRow(`${family}|${label}`, label, members))) }
  }))
}

/** Best-selling named style/craft in a family (items whose name has no print or fabric are skipped). */
export const bestGroup = (kind: { groups: KindRow[] }) => kind.groups.find(group => group.sold90 > 0 && group.label !== UNNAMED)

export function analyseStock(items: InsightItem[], orders: InsightOrder[], rules: StockRules, now = new Date()): ItemInsight[] {
  const sales = new Map<string, { at: number; qty: number; value: number }[]>()
  for (const order of orders) for (const line of order.lines) {
    if (!line.productId) continue
    const list = sales.get(`${order.storeId}:${line.productId}`) || []
    list.push({ at: Date.parse(order.createdAt), qty: line.qty, value: line.value })
    sales.set(`${order.storeId}:${line.productId}`, list)
  }
  const nowMs = now.getTime()
  const base = items.map(item => {
    const ageDays = Math.max(0, Math.floor((nowMs - Date.parse(item.receivedAt)) / DAY))
    const history = sales.get(`${item.storeId}:${item.id}`) || []
    const since = (days: number) => history.filter(sale => sale.at >= nowMs - days * DAY).reduce((sum, sale) => sum + sale.qty, 0)
    const window = velocityWindow(ageDays)
    const perDay = since(window) / window
    const last = history.reduce((latest, sale) => Math.max(latest, sale.at), 0)
    const soldValue90 = round(history.filter(sale => sale.at >= nowMs - 90 * DAY).reduce((sum, sale) => sum + sale.value, 0))
    return { item, ageDays, sold30: round(since(30), 3), sold90: round(since(90), 3), soldValue90, perDay, lastSoldAt: last ? new Date(last).toISOString() : null }
  })
  // Rank only stock still on the shelf, otherwise sold-out lines set the bar too high for what is left.
  const selling = base.filter(entry => entry.perDay > 0 && entry.item.onHand > 0).map(entry => entry.perDay).sort((a, b) => b - a)
  const fastLine = selling.length >= 5 ? selling[Math.max(0, Math.ceil(selling.length * 0.2) - 1)] : Infinity
  return base.map(({ item, ageDays, sold30, sold90, soldValue90, perDay, lastSoldAt }) => {
    const daysCover = perDay > 0 ? round(item.onHand / perDay, 1) : null
    const quietDays = Math.floor((nowMs - (lastSoldAt ? Date.parse(lastSoldAt) : Date.parse(item.receivedAt))) / DAY)
    const status: StockStatus = item.onHand <= 0 ? 'out'
      // Never-sold stock stays 'new' until it is old enough to count as slow, so 'healthy' always means it actually sold.
      : !lastSoldAt && ageDays < Math.ceil(rules.deadDays / 2) ? 'new'
      : quietDays >= rules.deadDays ? 'dead'
      : perDay >= fastLine ? 'fast'
      : quietDays >= Math.ceil(rules.deadDays / 2) ? 'slow' : 'healthy'
    const trigger = rules.leadDays + rules.safetyWeeks * 7
    // One-off pieces that sold once are not reorder candidates unless the admin set a reorder level.
    const repeatSeller = sold90 >= (item.unit === 'm' ? 5 : 2)
    const atLevel = item.reorderPoint !== null && item.onHand <= item.reorderPoint
    const needs = perDay > 0 && (atLevel || repeatSeller && (daysCover === null || daysCover <= trigger))
    const target = perDay * (rules.coverWeeks * 7 + rules.leadDays) - item.onHand
    const reorderQty = needs ? item.unit === 'm' ? Math.max(2.5, Math.ceil(target / 2.5) * 2.5) : Math.max(1, Math.ceil(target)) : 0
    const discount = item.onHand > 0 ? ageDiscount(item, ageDays, rules) : { maxPercent: 0, blocked: '' as const }
    return {
      ...item, ...classifyProduct(item.itemType, item.groupName, item.name), soldValue90, ageDays, bucket: ageBucket(ageDays), sold30, sold90, lastSoldAt, perDay: round(perDay, 4), daysCover, status, reorderQty,
      tiedValue: item.unitCost === null ? null : round(item.onHand * item.unitCost), maxDiscountPercent: discount.maxPercent, discountBlocked: discount.blocked,
    }
  })
}

export function transferSuggestions(insights: ItemInsight[]): TransferSuggestion[] {
  const key = (item: ItemInsight) => `${normaliseName(item.groupName)}|${normaliseName(item.colourName)}|${normaliseName(item.name)}`
  const byKey = new Map<string, ItemInsight[]>()
  for (const item of insights) byKey.set(key(item), [...(byKey.get(key(item)) || []), item])
  // Several unsold rows can match one selling item; share that item's monthly need between them and list it once.
  const remaining = new Map<string, number>()
  const merged = new Map<string, TransferSuggestion>()
  for (const item of insights) {
    if (item.onHand <= 0 || !['dead', 'slow'].includes(item.status)) continue
    const target = (byKey.get(key(item)) || []).filter(other => other.storeId !== item.storeId && other.perDay > 0).sort((a, b) => b.perDay - a.perDay)[0]
    if (!target) continue
    const want = target.unit === 'm' ? Math.ceil(target.perDay * 30 / 2.5) * 2.5 : Math.ceil(target.perDay * 30)
    const left = remaining.get(target.id) ?? Math.max(item.unit === 'm' ? 2.5 : 1, want)
    const qty = Math.min(item.onHand, left)
    if (qty <= 0) continue
    remaining.set(target.id, left - qty)
    const name = item.colourName ? `${item.groupName} · ${item.colourName}` : item.name
    const id = `${item.storeId}|${target.id}|${name}`
    const existing = merged.get(id)
    if (existing) existing.qty = round(existing.qty + qty, 3)
    else merged.set(id, { from: item.storeId, to: target.storeId, fromId: item.id, toId: target.id, name, qty: round(qty, 3), unit: item.unit, fromStatus: item.status, toPerMonth: round(target.perDay * 30, 1) })
  }
  return Array.from(merged.values()).sort((a, b) => b.toPerMonth - a.toPerMonth)
}

/** Merge linked bills (stitching bills point at their product bill) and same-day bills of one customer. */
export function orderBaskets(orders: InsightOrder[]): InsightOrder[][] {
  const parent = new Map(orders.map(order => [order.id, order.id]))
  const find = (id: string): string => { let root = id; while (parent.get(root) !== root) root = parent.get(root)!; parent.set(id, root); return root }
  const join = (a: string, b: string) => { if (parent.has(a) && parent.has(b)) parent.set(find(a), find(b)) }
  const sameDay = new Map<string, string>()
  for (const order of orders) {
    for (const linked of order.linkedIds) join(order.id, linked)
    const day = `${order.storeId}|${order.customerKey}|${new Date(Date.parse(order.createdAt) + 5.5 * 3_600_000).toISOString().slice(0, 10)}`
    const first = sameDay.get(day)
    if (first) join(order.id, first); else sameDay.set(day, order.id)
  }
  const groups = new Map<string, InsightOrder[]>()
  for (const order of orders) groups.set(find(order.id), [...(groups.get(find(order.id)) || []), order])
  return Array.from(groups.values())
}

export function pairRules(baskets: string[][], labels: Record<string, string>, minCount: number): PairRule[] {
  const single = new Map<string, number>(), pairs = new Map<string, number>()
  const sets = baskets.map(basket => Array.from(new Set(basket.filter(Boolean)))).filter(basket => basket.length)
  for (const basket of sets) {
    for (const key of basket) single.set(key, (single.get(key) || 0) + 1)
    for (let i = 0; i < basket.length; i++) for (let j = i + 1; j < basket.length; j++) {
      const pair = [basket[i], basket[j]].sort().join('\u0000')
      pairs.set(pair, (pairs.get(pair) || 0) + 1)
    }
  }
  const total = sets.length
  const rules: PairRule[] = []
  pairs.forEach((count, pair) => {
    if (count < minCount) return
    const [a, b] = pair.split('\u0000')
    for (const [from, to] of [[a, b], [b, a]]) {
      const confidence = count / single.get(from)!
      const lift = confidence / (single.get(to)! / total)
      if (lift >= 1) rules.push({ from, to, fromLabel: labels[from] || from, toLabel: labels[to] || to, count, confidence: round(confidence, 3), lift: round(lift, 2) })
    }
  })
  return rules.sort((x, y) => y.confidence - x.confidence || y.count - x.count)
}

export function boughtTogether(orders: InsightOrder[], items: InsightItem[], rules: StockRules) {
  const byId = new Map(items.map(item => [item.id, item]))
  const baskets = orderBaskets(orders)
  const labels: Record<string, string> = {}
  const categoryBaskets = baskets.map(group => group.flatMap(order => [
    ...order.lines.map(line => { labels[`cat:${line.category}`] = line.category; return `cat:${line.category}` }),
    ...order.services.map(service => { labels[`svc:${service}`] = service; return `svc:${service}` }),
  ]))
  const productBaskets = baskets.map(group => group.flatMap(order => order.lines.map(line => {
    const item = byId.get(line.productId)
    if (!item) return ''
    labels[item.groupKey] = item.groupName
    return item.groupKey
  })))
  return {
    baskets: baskets.length,
    categories: pairRules(categoryBaskets, labels, rules.minPairCount),
    products: pairRules(productBaskets, labels, rules.minPairCount),
  }
}

export interface CheckoutSuggestion { label: string; confidence: number; count: number; kind: 'product' | 'category' | 'service'; itemIds: string[] }
export interface CheckoutHints {
  ageing: Record<string, { ageDays: number; maxPercent: number; blocked: ItemInsight['discountBlocked'] }>
  together: Record<string, CheckoutSuggestion[]>
}

/** Checkout-safe hints for one store: no costs, only allowed discount percentages and in-stock suggestions. */
export function checkoutHints(insights: ItemInsight[], together: ReturnType<typeof boughtTogether>, storeId: InsightStore): CheckoutHints {
  const local = insights.filter(item => item.storeId === storeId)
  const ageing: CheckoutHints['ageing'] = {}
  for (const item of local) if (item.onHand > 0 && (item.maxDiscountPercent > 0 || item.discountBlocked === 'no-cost' || item.discountBlocked === 'no-price')) {
    ageing[item.id] = { ageDays: item.ageDays, maxPercent: item.maxDiscountPercent, blocked: item.discountBlocked }
  }
  const inStock = local.filter(item => item.onHand > 0).sort((a, b) => b.ageDays - a.ageDays)
  const pick = (match: (item: ItemInsight) => boolean, exclude: string) => inStock.filter(item => match(item) && item.groupKey !== exclude).slice(0, 3).map(item => item.id)
  const result: CheckoutHints['together'] = {}
  for (const item of inStock) {
    const list: CheckoutSuggestion[] = []
    for (const rule of together.products.filter(rule => rule.from === item.groupKey)) {
      const itemIds = pick(other => other.groupKey === rule.to, item.groupKey)
      if (itemIds.length) list.push({ label: rule.toLabel, confidence: rule.confidence, count: rule.count, kind: 'product', itemIds })
    }
    for (const rule of together.categories.filter(rule => rule.from === `cat:${label(item.itemType)}`)) {
      if (list.length >= 3) break
      if (rule.to.startsWith('svc:')) list.push({ label: rule.toLabel, confidence: rule.confidence, count: rule.count, kind: 'service', itemIds: [] })
      else {
        const itemIds = pick(other => `cat:${label(other.itemType)}` === rule.to, item.groupKey)
        if (itemIds.length) list.push({ label: rule.toLabel, confidence: rule.confidence, count: rule.count, kind: 'category', itemIds })
      }
    }
    if (list.length) result[item.id] = list.slice(0, 3)
  }
  return { ageing, together: result }
}

export interface ScanItemRef {
  id: string; storeId: InsightStore; name: string; price: number | null; onHand: number; unit: 'm' | 'pcs'
  sizes?: Record<string, number>; status: StockStatus; sameGroup: boolean; hasSize?: boolean
}
export interface ScanInsight {
  item: Pick<ItemInsight, 'id' | 'storeId' | 'name' | 'unit' | 'onHand' | 'sizes' | 'unitPrice' | 'ageDays' | 'receivedAt' | 'status' | 'sold30' | 'sold90' | 'lastSoldAt' | 'family' | 'style' | 'craft' | 'maxDiscountPercent' | 'discountBlocked'> & { perMonth: number; discountPerUnit: number }
  together: (CheckoutSuggestion & { items: ScanItemRef[] })[]
  similar: ScanItemRef[]
  elsewhere: ScanItemRef[]
  /** Only for administrators: cost, margin and buying advice. */
  admin?: {
    unitCost: number | null; marginPercent: number | null; marginAfterDiscountPercent: number | null; tiedValue: number | null
    reorderQty: number; reorderPoint: number | null; daysCover: number | null; vendorName: string; invoiceCode: string
    receivedSource: InsightItem['receivedSource']; transfers: TransferSuggestion[]
    itemType: string; grouped: boolean
  }
}

const STATUS_RANK: Record<StockStatus, number> = { fast: 0, healthy: 1, new: 2, slow: 3, dead: 4, out: 5 }
const sameProductKey = (item: InsightItem) => `${normaliseName(item.groupName)}|${normaliseName(item.colourName)}|${normaliseName(item.name)}`

/** Everything worth knowing at the rack for one scanned item. Costs are included only when `admin` is set. */
export function scanInsight(insights: ItemInsight[], together: ReturnType<typeof boughtTogether>, productId: string, storeId: InsightStore | null, options: { size?: string; admin?: boolean } = {}): ScanInsight | null {
  const matches = insights.filter(item => item.id === productId || item.sourceId === productId)
  if (!matches.length) return null
  const item = (storeId && matches.find(match => match.storeId === storeId)) || [...matches].sort((a, b) => b.onHand - a.onHand)[0]
  const size = options.size && !['quantity', 'one size'].includes(options.size.toLowerCase()) ? options.size : ''
  const ref = (other: ItemInsight): ScanItemRef => ({
    id: other.id, storeId: other.storeId, price: other.unitPrice, onHand: other.onHand, unit: other.unit, status: other.status, sameGroup: other.groupKey === item.groupKey,
    name: other.colourName && !other.name.toLowerCase().includes(other.colourName.toLowerCase()) ? `${other.name} · ${other.colourName}` : other.name,
    ...(other.sizes ? { sizes: other.sizes } : {}),
    ...(size && other.sizes ? { hasSize: (other.sizes[size] || 0) > 0 } : {}),
  })
  const byId = new Map(insights.map(other => [other.id, other]))
  const suggestions = checkoutHints(insights, together, item.storeId).together[item.id] || []
  const genericStyle = (style: string) => style === UNNAMED || style.startsWith('Other')
  const key = sameProductKey(item)
  const similar = insights.filter(other => other.storeId === item.storeId && other.id !== item.id && other.onHand > 0 && sameProductKey(other) !== key
    && (other.groupKey === item.groupKey || other.family === item.family && other.style === item.style && !genericStyle(item.style)))
    .map(ref)
    .sort((a, b) => Number(b.sameGroup) - Number(a.sameGroup) || Number(b.hasSize ?? false) - Number(a.hasSize ?? false) || STATUS_RANK[a.status] - STATUS_RANK[b.status] || (byId.get(b.id)!.sold90 - byId.get(a.id)!.sold90))
    .slice(0, 6)
  const elsewhere = insights.filter(other => other.storeId !== item.storeId && other.onHand > 0
    && (item.sourceId && other.sourceId === item.sourceId || other.id === productId || sameProductKey(other) === key)).map(ref)
  const discountPerUnit = item.unitPrice && item.maxDiscountPercent > 0 ? Math.floor(item.unitPrice * item.maxDiscountPercent / 100) : 0
  const result: ScanInsight = {
    item: {
      id: item.id, storeId: item.storeId, name: item.name, unit: item.unit, onHand: item.onHand, ...(item.sizes ? { sizes: item.sizes } : {}), unitPrice: item.unitPrice,
      ageDays: item.ageDays, receivedAt: item.receivedAt, status: item.status, sold30: item.sold30, sold90: item.sold90, lastSoldAt: item.lastSoldAt,
      family: item.family, style: item.style, craft: item.craft, maxDiscountPercent: item.maxDiscountPercent, discountBlocked: item.discountBlocked,
      perMonth: round(item.perDay * 30, 1), discountPerUnit,
    },
    together: suggestions.map(suggestion => ({ ...suggestion, items: suggestion.itemIds.map(id => byId.get(id)).filter((other): other is ItemInsight => !!other).map(ref) })),
    similar,
    elsewhere,
  }
  if (options.admin) {
    const price = item.unitPrice, cost = item.unitCost
    const margin = (sell: number) => price && cost !== null && sell > 0 ? round((sell - cost) / sell * 100, 1) : null
    result.admin = {
      unitCost: cost, marginPercent: price ? margin(price) : null, marginAfterDiscountPercent: price && discountPerUnit ? margin(price - discountPerUnit) : null,
      tiedValue: item.tiedValue, reorderQty: item.reorderQty, reorderPoint: item.reorderPoint, daysCover: item.daysCover,
      vendorName: item.vendorName, invoiceCode: item.invoiceCode, receivedSource: item.receivedSource,
      transfers: transferSuggestions(insights).filter(move => move.fromId === item.id || move.toId === item.id),
      itemType: item.itemType, grouped: item.groupKey.startsWith('group:'),
    }
  }
  return result
}

export function oldStockDiscountUsage(orders: InsightOrder[], storeId?: InsightStore): DiscountUsage {
  const used = orders.filter(order => (!storeId || order.storeId === storeId) && order.discount?.reason.startsWith(OLD_STOCK_REASON))
  const people = new Map<string, { name: string; orders: number; amount: number }>()
  for (const order of used) {
    const name = order.discount!.by || 'Unknown'
    const entry = people.get(name) || { name, orders: 0, amount: 0 }
    entry.orders++; entry.amount = round(entry.amount + order.discount!.amount)
    people.set(name, entry)
  }
  return { orders: used.length, amount: round(used.reduce((sum, order) => sum + order.discount!.amount, 0)), byPerson: Array.from(people.values()).sort((a, b) => b.amount - a.amount) }
}

/** Old-stock discount for a bill: each aged line may get its own allowed percentage, capped by any staff limit. */
export function oldStockBillDiscount(lines: { stockId: string; name: string; qty: number; price: number }[], ageing: CheckoutHints['ageing'], billTotal: number, limit: { percent: number; amount: number } | null) {
  const parts = lines.flatMap(line => {
    const hint = ageing[line.stockId.replace(/^fc_fab:/, '')]
    if (!hint || hint.maxPercent <= 0) return []
    return [{ name: line.name, ageDays: hint.ageDays, percent: hint.maxPercent, amount: Math.floor(line.qty * line.price * hint.maxPercent / 100) }]
  })
  const raw = parts.reduce((sum, part) => sum + part.amount, 0)
  const capped = limit ? Math.min(raw, limit.amount, Math.floor(billTotal * limit.percent / 100)) : Math.min(raw, billTotal)
  const reason = `${OLD_STOCK_REASON}: ${parts.map(part => `${part.name} ${part.ageDays}d up to ${part.percent}%`).join('; ')}`.slice(0, 240)
  return { parts, amount: Math.max(0, capped), capped: capped < raw, reason }
}

const inr = (value: number) => `₹${Math.round(value).toLocaleString('en-IN')}`
const qtyText = (qty: number, unit: 'm' | 'pcs') => unit === 'm' ? `${round(qty, 1)} m` : `${qty} pcs`

export function weeklySummary(insights: ItemInsight[], transfers: TransferSuggestion[], storeId: InsightStore | 'all', now = new Date()): string {
  const scoped = insights.filter(item => storeId === 'all' || item.storeId === storeId)
  const store = storeId === 'all' ? 'FC + BR' : storeId.toUpperCase()
  const top = scoped.filter(item => item.sold30 > 0).sort((a, b) => b.sold30 - a.sold30).slice(0, 5)
  const reorder = scoped.filter(item => item.reorderQty > 0).sort((a, b) => (a.daysCover ?? 0) - (b.daysCover ?? 0)).slice(0, 8)
  const dead = scoped.filter(item => item.status === 'dead')
  const deadValue = dead.reduce((sum, item) => sum + (item.tiedValue || 0), 0)
  const aged = scoped.filter(item => item.onHand > 0 && item.ageDays > 90)
  const lines = [
    `*Poshakh ${store} stock summary* · ${now.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' })}`,
    '',
    '*Top sellers (30 days)*', ...(top.length ? top.map(item => `• ${item.name} — ${qtyText(item.sold30, item.unit)}`) : ['• No sales recorded']),
    '',
    '*Order now*', ...(reorder.length ? reorder.map(item => `• ${item.name} — order ${qtyText(item.reorderQty, item.unit)}${item.vendorName ? ` from ${item.vendorName}` : ''} (${item.onHand <= 0 || item.daysCover === null ? 'sold out' : `${Math.floor(item.daysCover)} days left`})`) : ['• Nothing urgent']),
    '',
    `*Not selling* — ${dead.length} items${deadValue ? `, ${inr(deadValue)} at cost` : ''}`,
    `*Older than 90 days* — ${aged.length} items in stock`,
  ]
  const kinds = kindReport(scoped).filter(kind => kind.sold90 > 0).slice(0, 4)
  if (kinds.length) lines.push('', '*Selling by type (90 days)*', ...kinds.map(kind => `• ${kind.label} — ${Math.round(kind.sellThrough * 100)}% sold, ${inr(kind.soldValue90)}${bestGroup(kind) ? ` · best: ${bestGroup(kind)!.label}` : ''}`))
  const moves = transfers.filter(move => storeId === 'all' || move.from === storeId || move.to === storeId).slice(0, 5)
  if (moves.length) lines.push('', '*Move between stores*', ...moves.map(move => `• ${move.name}: ${qtyText(move.qty, move.unit)} ${move.from.toUpperCase()} → ${move.to.toUpperCase()}`))
  return lines.join('\n')
}
