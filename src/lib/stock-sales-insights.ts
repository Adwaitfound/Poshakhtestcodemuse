export type InsightUnit = {
  id: string
  barcode: string
  item_name: string
  product_id: string | null
  unit_type: string
  current_quantity: number | string
  status: string
  location_type: string
  purchase_invoice_id: string | null
  created_at: string
}
export type InsightEvent = {
  inventory_unit_id: string
  event_type: string
  quantity_delta: number | string
  reference_id: string | null
  occurred_at: string
}
export type InsightInvoice = {
  id: string
  code: string
  vendor_id: string
  total: number | string
  due_date: string | null
  payment_type: string
  status: string
}
export type InsightPayment = { invoice_id: string; amount: number | string }
export type InsightVendor = { id: string; name: string; is_internal: boolean | null }
export type InsightRack = { inventory_unit_id: string; location_type: string; started_at: string }

type Movement = { pieces: number; metres: number }
type Category = Movement & { type: string; stockPieces: number; stockMetres: number }
type Vendor = Movement & { id: string; name: string; outstanding: number; dueDate: string | null; invoices: number }

const fabric = (unit: InsightUnit) => unit.unit_type === 'fabric_roll' || unit.unit_type === 'fabric_cut'
const rounded = (value: number) => Math.round(value * 1000) / 1000
const available = new Set(['available', 'on_rack', 'back_room', 'fitting_room', 'reserved', 'inspection', 'returned'])

export function stockSalesInsights(input: {
  units: InsightUnit[]
  events: InsightEvent[]
  invoiceRows: InsightInvoice[]
  payments: InsightPayment[]
  vendors: InsightVendor[]
  rack: InsightRack[]
  categories: Record<string, string>
  orderStatuses: Record<string, string>
  now: Date
}) {
  const { units, events, invoiceRows, payments, vendors, rack, categories, orderStatuses, now } = input
  const cutoff = now.getTime() - 90 * 86400000
  const unitById = new Map(units.map(unit => [unit.id, unit]))
  const invoiceById = new Map(invoiceRows.map(invoice => [invoice.id, invoice]))
  const vendorById = new Map(vendors.filter(vendor => !vendor.is_internal).map(vendor => [vendor.id, vendor]))
  const paid = new Map<string, number>()
  for (const payment of payments) {
    const amount = Number(payment.amount)
    if (Number.isFinite(amount) && amount >= 0) paid.set(payment.invoice_id, (paid.get(payment.invoice_id) || 0) + amount)
  }
  const groupByType = new Map<string, Category>()
  const groupByVendor = new Map<string, Vendor>()
  const combinations = new Map<string, Movement & { type: string; vendor: string; vendorId: string }>()
  const vendorForUnit = (unit: InsightUnit) => {
    const invoice = unit.purchase_invoice_id && invoiceById.get(unit.purchase_invoice_id)
    return invoice ? vendorById.get(invoice.vendor_id) : undefined
  }
  const categoryFor = (unit: InsightUnit) => unit.product_id && categories[unit.product_id] || 'Unknown type'
  const typeRow = (type: string) => {
    let row = groupByType.get(type)
    if (!row) { row = { type, pieces: 0, metres: 0, stockPieces: 0, stockMetres: 0 }; groupByType.set(type, row) }
    return row
  }
  const vendorRow = (vendor: InsightVendor) => {
    let row = groupByVendor.get(vendor.id)
    if (!row) { row = { id: vendor.id, name: vendor.name, pieces: 0, metres: 0, outstanding: 0, dueDate: null, invoices: 0 }; groupByVendor.set(vendor.id, row) }
    return row
  }
  let stockLabels = 0, unlinkedStockLabels = 0, unknownTypeLabels = 0, missingOrders = 0
  let trackedSalesMovements = 0, unlinkedSalesMovements = 0, unknownTypeSalesMovements = 0
  const current = units.filter(unit => {
    const amount = Number(unit.current_quantity)
    return available.has(unit.status) && Number.isFinite(amount) && amount > 0
  })
  for (const unit of current) {
    const quantity = Number(unit.current_quantity)
    const category = categoryFor(unit)
    const group = typeRow(category)
    if (fabric(unit)) group.stockMetres += quantity
    else group.stockPieces += quantity
    stockLabels++
    if (!vendorForUnit(unit)) unlinkedStockLabels++
    if (category === 'Unknown type') unknownTypeLabels++
  }
  for (const event of events) {
    const time = Date.parse(event.occurred_at)
    const quantity = Number(event.quantity_delta)
    if (!Number.isFinite(time) || time < cutoff || time > now.getTime() || !Number.isFinite(quantity)) continue
    if (!event.reference_id || !(event.reference_id in orderStatuses)) { missingOrders++; continue }
    if (['cancelled', 'canceled'].includes(orderStatuses[event.reference_id].toLowerCase())) continue
    const unit = unitById.get(event.inventory_unit_id)
    if (!unit) continue
    const movement = event.event_type === 'return_received' && quantity > 0 ? -quantity
      : ['sold', 'quantity_adjustment'].includes(event.event_type) && quantity < 0 ? -quantity : 0
    if (!movement) continue
    const key = fabric(unit) ? 'metres' : 'pieces'
    const type = categoryFor(unit)
    typeRow(type)[key] += movement
    trackedSalesMovements++
    if (type === 'Unknown type') unknownTypeSalesMovements++
    const vendor = vendorForUnit(unit)
    if (vendor) {
      vendorRow(vendor)[key] += movement
      if (type !== 'Unknown type') {
        const combinationKey = JSON.stringify([vendor.id, type])
        let combination = combinations.get(combinationKey)
        if (!combination) {
          combination = { vendorId: vendor.id, vendor: vendor.name, type, pieces: 0, metres: 0 }
          combinations.set(combinationKey, combination)
        }
        combination[key] += movement
      }
    } else unlinkedSalesMovements++
  }
  for (const invoice of invoiceRows) {
    const vendor = vendorById.get(invoice.vendor_id)
    const total = Number(invoice.total)
    if (!vendor || invoice.status !== 'live' || invoice.payment_type === 'advance' || !Number.isFinite(total)) continue
    const balance = Math.max(0, Math.round((total - (paid.get(invoice.id) || 0)) * 100) / 100)
    if (!balance) continue
    const row = vendorRow(vendor)
    row.outstanding = Math.round((row.outstanding + balance) * 100) / 100
    row.invoices++
    if (invoice.due_date && (!row.dueDate || invoice.due_date < row.dueDate)) row.dueDate = invoice.due_date
  }
  const openRack = new Map(rack.map(period => [period.inventory_unit_id, period]))
  const aged = current.map(unit => {
    const rackPeriod = openRack.get(unit.id)
    const start = rackPeriod?.location_type === unit.location_type ? Date.parse(rackPeriod.started_at) : NaN
    const created = Date.parse(unit.created_at)
    const age = (value: number) => Number.isFinite(value) && value <= now.getTime() ? Math.floor((now.getTime() - value) / 86400000) : null
    return { id: unit.id, barcode: unit.barcode, name: unit.item_name, type: categoryFor(unit), location: unit.location_type,
      vendor: vendorForUnit(unit)?.name || null, stockDays: age(created), rackDays: age(start), quantity: Number(unit.current_quantity), unit: fabric(unit) ? 'metres' as const : 'pieces' as const }
  }).sort((a, b) => (b.stockDays ?? -1) - (a.stockDays ?? -1))
  const roundMovement = <T extends Movement>(row: T): T => ({ ...row, pieces: rounded(row.pieces), metres: rounded(row.metres) })
  return {
    days: 90,
    types: Array.from(groupByType.values(), row => ({ ...roundMovement(row), stockPieces: rounded(row.stockPieces), stockMetres: rounded(row.stockMetres) }))
      .sort((a, b) => a.type.localeCompare(b.type)),
    vendors: Array.from(groupByVendor.values(), roundMovement).sort((a, b) => a.name.localeCompare(b.name)),
    combinations: Array.from(combinations.values(), roundMovement),
    aged,
    coverage: { stockLabels, unlinkedStockLabels, unknownTypeLabels, openRackLabels: aged.filter(row => row.rackDays !== null).length,
      missingOrderEvents: missingOrders, trackedSalesMovements, unlinkedSalesMovements, unknownTypeSalesMovements },
  }
}
