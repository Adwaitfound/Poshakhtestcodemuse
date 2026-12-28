export interface OfflineExportItem {
  id?: string
  name?: string
  itemType?: string
  sellingPrice?: number | string | null
  stockMeters?: number | string | null
  quantity?: number | string | null
  stockBreakdown?: Record<string, number | string> | null
  sizeBreakdown?: Record<string, number | string> | null
  stockGroupId?: string
  stockGroupName?: string
  colourName?: string
}

// Prefix formula-like cells so spreadsheets do not execute catalogue text.
export function csvCell(value: unknown): string {
  let text = String(value ?? '')
  if (/^[=+\-@\t\r]/.test(text)) text = `'${text}`
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function stockNumber(value: unknown, field: string, item: OfflineExportItem): number {
  if (value === undefined || value === null || value === '') return 0
  const number = Number(value)
  if (!Number.isFinite(number) || number < 0) throw new Error(`Invalid ${field} for ${item.name || 'unnamed product'}. Correct it before exporting.`)
  return number
}

export function offlineStockCsv(items: OfflineExportItem[], withQuantities = false, groupSummary = false): string {
  const headers = ['Name of Product', 'Selling Price', 'Price Unit', 'Category']
  if (withQuantities) headers.push('Quantity', 'Quantity Unit', 'Available Metres', 'Leftover Metres')
  if (groupSummary) headers.push('Variation Count')
  const grouped = new Map<string, OfflineExportItem[]>()
  const exported = items.filter(item => {
    if (!groupSummary || !item.stockGroupId) return true
    const members = grouped.get(item.stockGroupId)
    if (members) { members.push(item); return false }
    grouped.set(item.stockGroupId, [item])
    return true
  })
  const exportName = (item: OfflineExportItem) => groupSummary && item.stockGroupId ? item.stockGroupName || item.name || '' : item.name || ''
  const rows = [...exported].sort((a, b) =>
    exportName(a).trim().localeCompare(exportName(b).trim(), 'en', { sensitivity: 'base', numeric: true })
      || (a.id || '').localeCompare(b.id || '')
  ).map(item => {
    const members = item.stockGroupId ? grouped.get(item.stockGroupId) : undefined
    if (members) {
      const fabric = (item.itemType || 'Fabric') === 'Fabric'
      const prices = members.map(member => member.sellingPrice == null || member.sellingPrice === '' ? '' : Math.round(stockNumber(member.sellingPrice, 'selling price', member) * (fabric ? 250 : 100)) / 100)
      const price = prices.every(value => value === prices[0]) ? prices[0] : 'Varies'
      const metres = fabric ? members.map(member => Math.round(stockNumber(member.stockMeters, 'stock metres', member) * 1000)) : []
      const row = [exportName(item), price, fabric ? '2.5 metres' : 'piece', item.itemType || 'Fabric']
      if (withQuantities && fabric) row.push(metres.reduce((sum, value) => sum + Math.floor(value / 2500), 0),
        '2.5-metre pieces', metres.reduce((sum, value) => sum + value, 0) / 1000,
        metres.reduce((sum, value) => sum + value % 2500, 0) / 1000)
      if (withQuantities && !fabric) row.push(members.reduce((sum, member) => sum + exportPieceQuantity(member), 0), 'pieces', '', '')
      row.push(members.length)
      return row.map(csvCell).join(',')
    }
    const fabric = item.itemType?.trim().toLowerCase() === 'fabric'
    const price = item.sellingPrice === undefined || item.sellingPrice === null || item.sellingPrice === ''
      ? '' : Math.round(stockNumber(item.sellingPrice, 'selling price', item) * (fabric ? 2.5 : 1) * 100) / 100
    const row: (string | number)[] = [item.name || '', price, fabric ? '2.5 metres' : 'piece', item.itemType || 'Other']
    if (withQuantities) {
      if (fabric) {
        const metres = stockNumber(item.stockMeters, 'stock metres', item)
        const millimetres = Math.round(metres * 1000)
        row.push(Math.floor(millimetres / 2500), '2.5-metre pieces', millimetres / 1000, (millimetres % 2500) / 1000)
      } else {
        const quantity = exportPieceQuantity(item)
        row.push(quantity, 'pieces', '', '')
      }
    }
    if (groupSummary) row.push('')
    return row.map(csvCell).join(',')
  })
  return `\uFEFF${[headers.join(','), ...rows].join('\r\n')}`
}

function exportPieceQuantity(item: OfflineExportItem): number {
  const breakdown = item.stockBreakdown || item.sizeBreakdown
  return breakdown && Object.keys(breakdown).length
    ? Object.values(breakdown).reduce<number>((sum, value) => sum + stockNumber(value, 'size quantity', item), 0)
    : stockNumber(item.quantity, 'quantity', item)
}
