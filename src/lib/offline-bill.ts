import type { MeasurementBook } from './measurement-book'
import { billMoney, ukRate } from './order-currency'

export interface OfflineBillItem {
  id?: string
  imageUrl?: string
  stockId?: string
  productId?: string
  itemName?: string | null
  size?: string | null
  qty: number
  price: number
  barcodes?: string[]
  unitType?: string
  nameRecovered?: boolean
  lineType?: 'service' | 'fabric'
  /** Heading shown above this line on a combined receipt. */
  group?: string
}

export interface BillGarment {
  id?: string
  type?: string
  quantity?: number
  serviceCharge?: number | string
  addonCharges?: number | string
  fabricRevenue?: number | string
  fabricMeters?: number | string
  fabricName?: string
  fabricPhotoUrl?: string
  addons?: string[]
  measurementBook?: MeasurementBook
  measurements?: Record<string, string>
  measurementUnit?: 'in' | 'cm'
  measurementsConfirmed?: boolean
  instructions?: string
  customerFabricPhotos?: string[]
  samplePhotos?: string[]
  measurementPhotos?: string[]
  materialLineId?: string | null
  sourceItemName?: string
  sourceImageUrl?: string
  materials?: { sourceItemName?: string; sourceImageUrl?: string; usage?: string; quantity?: string }[]
  dueDate?: string
  sourceOrderId?: string
  sourceOrderNumber?: string
  customerFabricQty?: string
}

/** Price staff sent for a Customer App custom design request; dueNow = fabric + 20% tailoring deposit. */
export interface CustomerAppQuote {
  fabric: number; tailoring: number; deposit: number; balance: number; dueNow: number; dueNowPaise: number
  message?: string; readyBy?: string; sentAt: string; sentBy?: string; paidAt?: string
  /** 1 for the first quote; each staff update adds one. */
  revision?: number; previousDueNow?: number; callRequested?: boolean
  uk?: { fabric: number; tailoring: number; deposit: number; balance: number; dueNow: number; total: number; currency: 'GBP'; rate: { gbpPerInr: number; date: string }; base: { fabric: number; tailoring: number } }
}

export interface OfflineBill {
  source?: string
  appOrderRef?: string
  appIntakeKind?: 'payment' | 'quote'
  appMarket?: 'GB'
  appExchangeRate?: { gbpPerInr: number; date?: string }
  appPaymentRate?: { gbpPerInr: number; date?: string }
  appCustomerEmail?: string
  appCommunicationPhone?: string
  shopifyOrderName?: string
  shopifyDraftId?: string
  shopifyOrderId?: string
  quoteEstimate?: number
  quote?: CustomerAppQuote
  id?: string
  customerId?: string
  billKind?: 'product' | 'tailoring'
  purchaseId?: string
  relatedProductOrderId?: string
  relatedProductOrderNumber?: string
  orderNumber: string
  customerName: string
  phone?: string
  customerPhone?: string
  address?: string
  storeId?: string
  storeName?: string
  createdAt?: string
  createdBy?: string
  orderDate?: string
  items: OfflineBillItem[]
  garments?: BillGarment[]
  totalBill?: number
  totalAmount?: number
  advancePaid?: number
  paidAmount?: number
  balanceDue?: number
  balanceAmount?: number
  paymentMode?: string
  paymentReceipts?: { amount: number; receivedAt: string | null; paymentMode?: string | null; correctionOf?: number; reason?: string; correctedBy?: string }[]
  /** Rupees assigned to a specific tailoring job (partial delivery); see job-payment-allocation. */
  jobPaymentAllocations?: { id: string; jobId: string; amount: number; source: 'advance' | 'collection' | 'correction-reversal'; paymentMode?: string; at?: string; by?: string; note?: string }[]
  status?: string
  refundedAmount?: number
  notes?: string
  subtotal?: number
  discountTotal?: number
  discount?: {
    offer?: { code: string; name: string } | null
    offerAmount: number
    manualAmount: number
    manual?: { reason: string } | null
  }
  /** Set when this receipt merges several saved bills. */
  combinedFrom?: { orderNumber: string; billKind?: 'product' | 'tailoring'; total: number; paid: number }[]

}

/** Merges a product bill and its linked tailoring bills into one customer receipt. */
export function combineBills(bills: OfflineBill[]): OfflineBill {
  const seen = new Set<string>()
  const live = bills.filter(bill => {
    if (bill.status === 'Cancelled') return false
    const key = bill.id || bill.orderNumber
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
  if (live.length < 2) return bills[0]
  if (live.some(bill => ukRate(bill))) throw new Error('UK bills cannot be combined.')
  const ordered = [...live].sort((a, b) => (a.billKind === 'product' ? 0 : 1) - (b.billKind === 'product' ? 0 : 1)
    || String(a.createdAt || '').localeCompare(String(b.createdAt || '')))
  const parts = ordered.map(bill => ({ bill, ...billPaymentSummary(bill) }))
  const sum = (values: number[]) => Math.round(values.reduce((total, value) => total + value, 0) * 100) / 100
  const total = sum(parts.map(part => part.total))
  const paid = sum(parts.map(part => part.paid))
  const discountTotal = sum(ordered.map(bill => Number(bill.discountTotal || 0)))
  const modes = Array.from(new Set(ordered.map(bill => bill.paymentMode).filter((mode): mode is string => !!mode)))
  const first = ordered[0]
  return {
    ...first,
    billKind: undefined,
    relatedProductOrderNumber: undefined,
    orderNumber: ordered.map(bill => bill.orderNumber).join(' + '),
    createdAt: ordered.map(bill => bill.createdAt).filter(Boolean).sort()[0] || first.createdAt,
    items: ordered.flatMap(bill => bill.items.map((item, index) => index === 0
      ? { ...item, group: `${bill.billKind === 'tailoring' ? 'Tailoring' : 'Products'} · ${bill.orderNumber}` } : item)),
    garments: ordered.flatMap(bill => bill.garments || []),
    totalBill: total, totalAmount: total, advancePaid: paid, paidAmount: paid,
    balanceDue: Math.max(0, sum([total, -paid])), balanceAmount: Math.max(0, sum([total, -paid])),
    paymentMode: modes.join(', ') || undefined,
    paymentReceipts: ordered.flatMap(bill => bill.paymentReceipts || []),
    jobPaymentAllocations: ordered.flatMap(bill => bill.jobPaymentAllocations || []),
    discountTotal, subtotal: discountTotal > 0 ? sum([total, discountTotal]) : undefined, discount: undefined,
    notes: ordered.map(bill => bill.notes?.trim()).filter(Boolean).join('\n\n') || undefined,
    status: parts.every(part => part.pending === 0) ? 'Paid' : first.status,
    combinedFrom: parts.map(part => ({ orderNumber: part.bill.orderNumber, billKind: part.bill.billKind, total: part.total, paid: part.paid })),
  }
}

export function billPaymentSummary(order: OfflineBill) {
  const total = Number(order.totalBill ?? order.totalAmount ?? 0)
  const paid = Number(order.advancePaid ?? order.paidAmount ?? 0)
  if (![total, paid].every(value => Number.isFinite(value) && value >= 0)) throw new Error('Bill payment amounts are invalid. Reopen the saved bill before sharing.')
  return { total, paid, pending: order.status === 'Cancelled' ? 0 : Math.max(0, Math.round((total - paid) * 100) / 100) }
}

export function billWhatsAppMessage(order: OfflineBill) {
  const { total, paid, pending } = billPaymentSummary(order)
  const money = ukRate(order) ? billMoney(order) : (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })
  return [
    `Hi ${order.customerName || 'there'},`,
    order.status === 'Cancelled' ? 'Your bill has been cancelled.' : "Thank you for shopping with us! Here's your bill.",
    `Bill: ${order.orderNumber}`,
    ...(order.combinedFrom ? ['Combined product + tailoring bill'] : order.billKind ? [`${order.billKind === 'tailoring' ? 'Tailoring services' : 'Product purchase'} bill`] : []),
    `Total: ${money(total)}`,
    `Paid: ${money(paid)}`,
    `Pending: ${money(pending)}`,
    ...(order.status === 'Cancelled' ? [`Refunded: ${money(Number(order.refundedAmount || 0))}`] : []),
    '— Poshakh',
  ].join('\n')
}

export function billWhatsAppRecipient(order: OfflineBill) {
  const raw = order.phone?.trim() || order.customerPhone?.trim() || '8484820051'
  let digits = raw.replace(/[\s()+-]/g, '')
  if (!/^\d+$/.test(digits)) throw new Error('Customer phone is invalid. Correct it before opening WhatsApp.')
  if (digits.startsWith('00')) digits = digits.slice(2)
  if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1)
  if (digits.length === 10) digits = `91${digits}`
  if (digits.length < 11 || digits.length > 15 || digits.startsWith('0')) throw new Error('Use a valid customer phone with country code.')
  return digits
}

export function billItemLabel(item: OfflineBillItem) {
  const name = item.itemName?.trim()
  return name && name !== 'null' && name !== 'undefined'
    ? name
    : `Unresolved item (${item.barcodes?.join(', ') || item.productId || item.stockId || 'missing reference'})`
}


export type AddonPriceList = Record<string, { addons?: Record<string, number> } | undefined>

/**
 * Names for a tailoring add-on charge when staff typed the amount without
 * ticking the named add-on(s), so the saved garment has charges but no names
 * (e.g. BR-R-000201: "Kurta with Trousers add-ons ₹450"). Look the amount up
 * in the saved price list for that garment type: an exact, unambiguous
 * combination of priced add-ons names the line. Design instructions naming
 * priced add-ons break ties. Returns [] when nothing matches exactly, so a
 * name is never invented.
 */
export function resolveAddonNames(type: string | undefined, charge: number, instructions: string | undefined, prices?: AddonPriceList): string[] {
  if (!(charge > 0)) return []
  const config = type && prices ? prices[type] || prices[Object.keys(prices).find(name => name.trim().toLowerCase() === type.trim().toLowerCase()) || ''] : undefined
  const entries = Object.entries(config?.addons || {}).filter(([, price]) => Number(price) > 0)
  const notes = ` ${String(instructions || '').toLowerCase()} `
  const mentioned = (name: string) => notes.includes(name.toLowerCase())
  if (entries.length) {
    const exact: string[][] = []
    for (let mask = 1; mask < (1 << entries.length); mask++) {
      const picked = entries.filter((_, index) => mask & (1 << index))
      if (Math.abs(picked.reduce((sum, [, price]) => sum + Number(price), 0) - charge) < 0.01) exact.push(picked.map(([name]) => name))
    }
    if (exact.length === 1) return exact[0]
    const fromNotes = exact.filter(names => names.every(mentioned))
    if (fromNotes.length === 1) return fromNotes[0]
    const named = entries.filter(([name]) => mentioned(name))
    if (named.length && Math.abs(named.reduce((sum, [, price]) => sum + Number(price), 0) - charge) < 0.01) return named.map(([name]) => name)
  }
  // No price match: use add-on words staff wrote in the design notes.
  const known = ['Lining', 'Piping', 'Padding', 'Pockets', 'Buttons', 'Beads', 'Embroidery', 'Lace', 'Tassels', 'Zip', 'Hooks', 'Fall', 'Pico', 'Collar', 'Cuffs', 'Slits', 'Gathering', 'Pleats']
  return known.filter(mentioned)
}

/** Fill in missing garment add-on names from the price list / design notes. */
export function withResolvedAddonNames<T extends { garments?: BillGarment[]; addons?: string[]; addonCharges?: number | string; garmentType?: string; instructions?: string }>(order: T, prices?: AddonPriceList): T {
  const garments = (order.garments || []).map(garment => garment.addons?.length || !(Number(garment.addonCharges) > 0) ? garment
    : { ...garment, addons: resolveAddonNames(garment.type, Number(garment.addonCharges), garment.instructions, prices) })
  const addons = order.addons?.length || !(Number(order.addonCharges) > 0) ? order.addons
    : resolveAddonNames(order.garmentType, Number(order.addonCharges), order.instructions, prices)
  return { ...order, garments, ...(addons ? { addons } : {}) }
}

interface OrderCharges {
  serviceCharge?: number | string
  addonCharges?: number | string
  addons?: string[]
  fabricRevenue?: number | string
  fabricMeters?: number | string
  fabricName?: string
}

export function orderReceipt(order: Omit<OfflineBill, 'items'> & OrderCharges & {
  items?: OfflineBillItem[]
  garmentType?: string
  unifiedCheckout?: boolean
  garments?: BillGarment[]
  instructions?: string
}, prices?: AddonPriceList): OfflineBill {
  const resolved = withResolvedAddonNames(order, prices)
  order = { ...order, garments: resolved.garments, addons: resolved.addons }
  const garments = order.garments || []
  // Older saved bills stored lines like "Blouse add-ons: Lining" or "Add-ons";
  // show the actual add-on name instead when the bill is reopened/printed.
  const knownAddons = [...garments.flatMap(garment => garment.addons || []), ...(order.addons || [])]
  const items = (order.items || []).map(item => {
    const name = item.itemName?.trim() || ''
    const named = name.match(/^(.*?)\s*add-?ons?:\s*(.+)$/i)
    if (named) return { ...item, itemName: named[1] ? `${named[2]} (${named[1]})` : named[2] }
    if (/^add-?ons?$/i.test(name) && knownAddons.length) return { ...item, itemName: Array.from(new Set(knownAddons)).join(', ') }
    return item
  })
  const service = (name: string, amount: number) => {
    if (amount > 0) items.push({ itemName: name, qty: 1, price: amount, lineType: 'service' })
  }
  const fabric = (name: string, metres: number, revenue: number) => {
    if (revenue > 0) items.push({
      itemName: name, qty: metres > 0 ? metres : 1,
      price: metres > 0 ? revenue / metres : revenue,
      lineType: 'fabric', ...(metres > 0 ? { unitType: 'fabric_roll' } : {}),
    })
  }
  if (garments.length) {
    for (const garment of garments) {
      service(`${garment.type || 'Stitching'}${order.unifiedCheckout && Number(garment.quantity) > 1 ? ` × ${garment.quantity} (total)` : ''}`, Number(garment.serviceCharge || 0))
      // Show the actual add-on name(s) on the bill, not a generic "Add-ons".
      service(garment.addons?.length ? `${garment.addons.join(', ')}${garment.type ? ` (${garment.type})` : ''}` : `${garment.type || 'Garment'} add-ons`, Number(garment.addonCharges || 0))
      fabric(`Fabric: ${garment.fabricName || garment.type || 'Fabric'}`, Number(garment.fabricMeters || 0), Number(garment.fabricRevenue || 0))
    }
  } else {
    service(order.garmentType || 'Stitching', Number(order.serviceCharge || 0))
    service(order.addons?.length ? `${order.addons.join(', ')}${order.garmentType ? ` (${order.garmentType})` : ''}` : 'Add-ons', Number(order.addonCharges || 0))
  }
  if (!garments.some(garment => Number(garment.fabricRevenue || 0) > 0)) {
    fabric(`Fabric: ${order.fabricName || 'Fabric'}`, Number(order.fabricMeters || 0), Number(order.fabricRevenue || 0))
  }
  return { ...order, items }
}
