type Row = Record<string, any>

const number = (value: unknown) => Number.isFinite(Number(value)) ? Number(value) : 0
const text = (value: unknown) => String(value ?? '').trim()

function normalizedBreakdown(value: unknown): Record<string, number> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
  return Object.fromEntries(Object.entries(value as Record<string, unknown>)
    .map(([size, quantity]) => [size, Math.max(0, number(quantity))])
    .filter(([, quantity]) => quantity > 0))
}

function transferredSizes(rows: Row[]): Map<string, Record<string, number>> {
  const byProduct = new Map<string, Record<string, number>>()
  for (const row of rows) {
    const productId = text(row.fabric_id)
    if (!productId) continue
    const sizes = byProduct.get(productId) || {}
    const sizeList = text(row.notes).match(/\(([^)]+)\)/)?.[1] || ''
    for (const part of sizeList.split(',')) {
      const parsed = part.trim().match(/^([^:]+):\s*(\d+)$/)
      if (parsed) sizes[parsed[1].trim()] = (sizes[parsed[1].trim()] || 0) + Number(parsed[2])
    }
    byProduct.set(productId, sizes)
  }
  return byProduct
}

export function recoverFCStockBreakdowns(fcRows: Row[], onlineRows: Row[], historyRows: Row[]): Row[] {
  const transfers = transferredSizes(historyRows)
  return fcRows.map(row => {
    const current = normalizedBreakdown(row.stockBreakdown || row.sizeBreakdown)
    if (Object.keys(current).length > 0) return row

    const sourceId = text(row.sourceFabricId)
    const sku = text(row.sku || row.sourceSku).toLowerCase()
    const name = text(row.name).toLowerCase()
    const canonical = onlineRows.find(source =>
      (sourceId && text(source.id) === sourceId) ||
      (sku && text(source.sku).toLowerCase() === sku) ||
      (name && [source.name, source.websiteProductName].some(value => text(value).toLowerCase() === name))
    )
    if (!canonical) return row

    const recovered = transfers.get(text(canonical.id)) || normalizedBreakdown(canonical.stockBreakdown)
    return Object.keys(recovered).length > 0
      ? { ...row, stockBreakdown: recovered, sizeBreakdown: recovered }
      : row
  })
}