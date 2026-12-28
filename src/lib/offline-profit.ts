export interface ProfitLine {
  orderId: string
  orderNumber: string
  customerName: string
  id: string
  unit?: 'pieces' | 'metres'
  type: 'product' | 'tailoring'
  name: string
  quantity: number
  grossRevenue: number
  netRevenue: number
  unitCost: number | null
  costSource: string
  costRevision?: number
  tailorName?: string
  tailoringStage?: string
}
export interface ServiceCostRate {
  service: string
  customerCharge: number | null
  tailorCost: number | null
  revision: number
}
export interface ProfitReport {
  lines: ProfitLine[]
  rates: ServiceCostRate[]
  summaries: ReturnType<typeof profitSummary>
  excludedBills: number
  excludedRevenue: number
}
export function knownCost(value: unknown): number | null {
  if ((typeof value !== 'number' && typeof value !== 'string') || (typeof value === 'string' && !value.trim())) return null
  const cost = Number(value)
  return Number.isFinite(cost) && cost >= 0 ? cost : null
}
export function inventoryCost(value: unknown) {
  const cost = knownCost(value)
  // Older inventory forms saved blank costs as zero, so catalogue zero is not proof of a known cost.
  return cost !== null && cost > 0 ? cost : null
}
export function onlineProductCost(data: { type?: string; actualCostPerMeter?: unknown; costPerMeter?: unknown; productionCostPerPiece?: unknown } | null | undefined, fabric: boolean) {
  if (fabric) return inventoryCost(data?.actualCostPerMeter) ?? inventoryCost(data?.costPerMeter)
  return inventoryCost(data?.productionCostPerPiece) ?? (data?.type === 'jewellery' ? inventoryCost(data.costPerMeter) : null)
}
export function allocateNetRevenue(lines: ProfitLine[], netTotal: number) {
  const weights = lines.map(line => Math.round(line.grossRevenue * 100))
  const gross = weights.reduce((sum, amount) => sum + amount, 0)
  const net = Math.round(netTotal * 100)
  if (!Number.isFinite(net) || net < 0 || net > gross || weights.some(amount => amount < 0)) throw new Error('Bill revenue does not match its product/service lines.')
  const shares = weights.map(amount => gross ? net * amount / gross : 0)
  const pennies = shares.map(Math.floor)
  const remaining = net - pennies.reduce((sum, amount) => sum + amount, 0)
  const ranked = shares.map((value, index) => ({ index, remainder: value - pennies[index] })).sort((a, b) => b.remainder - a.remainder || a.index - b.index)
  for (let i = 0; i < remaining; i++) pennies[ranked[i].index]++
  return lines.map((line, index) => ({ ...line, netRevenue: pennies[index] / 100 }))
}
export function profitSummary(lines: ProfitLine[]) {
  return (['product', 'tailoring'] as const).map(type => {
    const selected = lines.filter(line => line.type === type)
    const covered = selected.filter(line => line.unitCost !== null)
    const revenue = selected.reduce((sum, line) => sum + Math.round(line.netRevenue * 100), 0)
    const coveredRevenue = covered.reduce((sum, line) => sum + Math.round(line.netRevenue * 100), 0)
    const cost = covered.reduce((sum, line) => sum + Math.round(line.quantity * line.unitCost! * 100), 0)
    return { type, revenue: revenue / 100, coveredRevenue: coveredRevenue / 100, cost: cost / 100,
      profit: covered.length ? (coveredRevenue - cost) / 100 : null,
      missingLines: selected.length - covered.length,
      missingQuantity: selected.filter(line => line.unitCost === null).reduce((sum, line) => sum + line.quantity, 0),
      missingPieces: selected.filter(line => line.unitCost === null && line.unit !== 'metres').reduce((sum, line) => sum + line.quantity, 0),
      missingMetres: selected.filter(line => line.unitCost === null && line.unit === 'metres').reduce((sum, line) => sum + line.quantity, 0),
      missingRevenue: (revenue - coveredRevenue) / 100 }
  })
}
