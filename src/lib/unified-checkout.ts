import type { ColourStockItem } from './offline-colour-stock'
import { validateMeasurementBook, type MeasurementBook } from './measurement-book'

export interface CheckoutMaterial {
  sourceOrderId: string
  sourceLineId: string
  usage: string
  quantity?: string
  sourceOrderNumber?: string
  sourceItemName?: string
  sourceImageUrl?: string
}

export interface CheckoutJob {
  id: string
  type: string
  quantity: number
  serviceCharge: number
  addonCharges: number
  addons: string[]
  instructions: string
  dueDate: string
  designPhotos: string[]
  measurementPhotos: string[]
  measurementBook?: MeasurementBook
  measurements: Record<string, string>
  measurementUnit: 'in' | 'cm'
  measurementsConfirmed: boolean
  customerFabricPhotos?: string[]
  customerFabricQty?: string
  samplePhotos?: string[]
  sourceOrderId?: string
  sourceOrderNumber?: string
  sourceItemName?: string
  sourceImageUrl?: string
  sourceLineId?: string
  materials?: CheckoutMaterial[]
  tailoringStage?: string
  tailorName?: string
  tailorId?: string
  sentToTailor?: { sentAt: string; sentBy: string }
  tailoringHistory?: import('./customer-tailoring').TailoringEvent[]
}

export interface CheckoutLine {
  id: string
  stockId: string
  name: string
  category: string
  qty: number
  size: string
  price: number
  imageUrl?: string
  barcodes: string[]
  fabricFixedLength?: number
  jobs: CheckoutJob[]
}

export interface EditableCheckoutOrder {
  id: string
  orderNumber: string
  checkoutRevision: number
  createdBy?: string
  source?: string
  customerId?: string
  billKind?: 'product' | 'tailoring'
  purchaseId?: string
  relatedProductOrderId?: string
  customerName: string
  orderDate?: string
  createdAt?: string
  phone?: string
  customerPhone?: string
  address?: string
  advancePaid?: number
  paidAmount?: number
  paymentMode?: string
  paymentReceipts?: { amount: number; receivedAt: string | null; paymentMode?: string | null }[]
  notes?: string
  status?: string
  discountTotal?: number
  discount?: { offer?: { code: string } | null; manual?: { kind?: 'percent' | 'fixed'; value?: number; reason?: string } | null; manualAmount?: number }
  items: { id: string; stockId?: string; itemName?: string | null; unitType?: string; size?: string | null; qty: number; price: number; imageUrl?: string; barcodes?: string[] }[]
  garments: (CheckoutJob & { materialLineId?: string | null })[]
}

export function checkoutOrderDraft(order?: EditableCheckoutOrder): { lines: CheckoutLine[]; customerJobs: CheckoutJob[] } {
  if (!order) return { lines: [], customerJobs: [] }
  const normalize = (job: CheckoutJob): CheckoutJob => ({ ...job, addons: job.addons || [], instructions: job.instructions || '',
    designPhotos: job.designPhotos || [], measurementPhotos: job.measurementPhotos || [], measurements: job.measurements || {}, measurementUnit: job.measurementUnit || 'in' })
  return {
    lines: order.items.map(item => ({ id: item.id, stockId: item.stockId || '', name: item.itemName || 'Unresolved item',
      category: item.unitType === 'fabric_roll' || item.unitType === 'fabric_cut' ? 'Fabric' : 'Other',
      size: item.size || '', qty: item.qty, price: item.price, imageUrl: item.imageUrl, barcodes: item.barcodes || [],
      jobs: order.garments.filter(job => job.materialLineId === item.id).map(normalize) })),
    customerJobs: order.garments.filter(job => !job.materialLineId).map(normalize),
  }
}

export function checkoutStockReductions(order: EditableCheckoutOrder, lines: readonly CheckoutLine[]) {
  return order.items.flatMap(item => {
    const next = lines.find(line => line.id === item.id && line.stockId === item.stockId && (line.size || '') === (item.size || ''))
    const removed = Math.round((item.qty - (next?.qty || 0)) * 1000) / 1000
    return removed > 0 ? [{ ...item, removed }] : []
  })
}

export interface CheckoutCustomer {
  customerRevision?: number
  revision?: number
  updatedAt?: string
  id: string
  name: string
  phone?: string
  address?: string
  measurements?: Record<string, string>
  measurementsByGarment?: Record<string, Record<string, string>>
  measurementProfilesByGarment?: Record<string, CustomerMeasurementProfile>
  latestMeasurementProfile?: CustomerMeasurementProfile
}

export interface CustomerMeasurementProfile {
  measurements: Record<string, string>
  measurementUnit: 'in' | 'cm'
  garmentType: string
  orderId: string
  jobId: string
  confirmedAt: string
  measurementPhotos?: string[]
}

export interface CheckoutMeasurementSource {
  id: string
  label: string
  garmentType: string
  measurements: Record<string, string>
  measurementUnit: 'in' | 'cm'
  confirmed: boolean
  orderId?: string
}

export function orderMeasurementSources(rows: { id: string; data: Record<string, unknown> }[]): CheckoutMeasurementSource[] {
  return rows.flatMap(row => {
    if (row.data.status === 'Cancelled') return []
    const garments = Array.isArray(row.data.garments) && row.data.garments.length
      ? row.data.garments : [row.data]
    return garments.flatMap((value, index) => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return []
      const job = value as Record<string, unknown>
      if ((job.measurementUnit !== 'in' && job.measurementUnit !== 'cm')
        || !job.measurements || typeof job.measurements !== 'object' || Array.isArray(job.measurements)) return []
      const measurements = Object.fromEntries(Object.entries(job.measurements).flatMap(([name, value]) => {
        if (typeof value === 'string' && value.trim()) return [[name, value]]
        if (typeof value === 'number' && Number.isFinite(value)) return [[name, String(value)]]
        return []
      }))
      if (!Object.keys(measurements).length) return []
      const type = typeof job.type === 'string' ? job.type : typeof row.data.garmentType === 'string' ? row.data.garmentType : 'Garment'
      const number = typeof row.data.orderNumber === 'string' ? row.data.orderNumber : 'Saved order'
      const confirmed = job.measurementsConfirmed === true
      return [{ id: `${row.id}:${index}`, orderId: row.id, garmentType: type, label: `${number} · ${type} · ${confirmed ? 'Confirmed' : 'Not confirmed'}`,
        measurements, measurementUnit: job.measurementUnit, confirmed }]
    })
  })
}

export function customerMeasurementProfile(customer?: CheckoutCustomer, type = ''): CustomerMeasurementProfile | undefined {
  const normalize = (value: string) => value.trim().toLowerCase()
  const match = Object.entries(customer?.measurementProfilesByGarment || {}).find(([name]) => normalize(name) === normalize(type))?.[1]
  return match || customer?.latestMeasurementProfile
}

export function customerWithOrderMeasurementProfiles(customer: CheckoutCustomer, rows: { id: string; data: Record<string, unknown>; created_at?: string }[]): CheckoutCustomer {
  const profiles = { ...customer.measurementProfilesByGarment }
  const names = new Set(Object.keys(profiles).map(name => name.trim().toLowerCase()))
  let latest = customer.latestMeasurementProfile
  for (const row of rows) {
    if (row.data.status === 'Cancelled' || !Array.isArray(row.data.garments)) continue
    for (const value of row.data.garments) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue
      const job = value as Record<string, unknown>
      if (job.measurementsConfirmed !== true || (job.measurementUnit !== 'in' && job.measurementUnit !== 'cm')
        || typeof job.type !== 'string' || !job.type.trim() || typeof job.id !== 'string'
        || !job.measurements || typeof job.measurements !== 'object' || Array.isArray(job.measurements)) continue
      const measurements = Object.fromEntries(Object.entries(job.measurements)
        .filter((entry): entry is [string, string] => typeof entry[1] === 'string' && !!entry[1].trim()))
      if (!Object.keys(measurements).length) continue
      const name = job.type.trim()
      if (names.has(name.toLowerCase())) continue
      const profile: CustomerMeasurementProfile = { measurements, measurementUnit: job.measurementUnit,
        garmentType: name, orderId: row.id, jobId: job.id,
        confirmedAt: typeof row.data.updatedAt === 'string' ? row.data.updatedAt : row.created_at || '' }
      profiles[name] = profile
      names.add(name.toLowerCase())
      latest ||= profile
    }
  }
  return { ...customer, measurementProfilesByGarment: profiles, latestMeasurementProfile: latest }
}

export interface CheckoutStock extends ColourStockItem {
  sku?: string
  sourceFabricId?: string
  atStore?: Record<string, number>
}

export function duplicateCheckoutJob(job: CheckoutJob, id: string): CheckoutJob {
  return { ...job, id, addons: [...job.addons], designPhotos: [...job.designPhotos], measurementPhotos: [...job.measurementPhotos],
    ...(job.measurementBook ? { measurementBook: structuredClone(job.measurementBook) } : {}),
    ...(job.materials ? { materials: job.materials.map(material => ({ ...material })) } : {}),
    ...(job.customerFabricPhotos ? { customerFabricPhotos: [...job.customerFabricPhotos] } : {}),
    ...(job.samplePhotos ? { samplePhotos: [...job.samplePhotos] } : {}),
    measurements: { ...job.measurements }, measurementsConfirmed: false }
}

export function checkoutMaterials(job: CheckoutJob): CheckoutMaterial[] {
  return job.materials ?? (job.sourceOrderId && job.sourceLineId ? [{
    sourceOrderId: job.sourceOrderId, sourceLineId: job.sourceLineId, usage: 'Main fabric',
    sourceOrderNumber: job.sourceOrderNumber, sourceItemName: job.sourceItemName, sourceImageUrl: job.sourceImageUrl,
  }] : [])
}

export function mergeCheckoutLine(lines: readonly CheckoutLine[], incoming: CheckoutLine): CheckoutLine[] {
  const current = incoming.category === 'Fabric' ? undefined : lines.find(line => line.stockId === incoming.stockId && line.size === incoming.size)
  return current ? lines.map(line => line.id === current.id ? {
    ...line, qty: Math.round((line.qty + incoming.qty) * 1000) / 1000,
    barcodes: [...line.barcodes, ...incoming.barcodes],
  } : line) : [...lines, incoming]
}

export function checkoutSizes(item: CheckoutStock): Record<string, number> {
  const breakdown = item.atStore || item.stockBreakdown || item.sizeBreakdown || {}
  return Object.keys(breakdown).length ? breakdown : { quantity: Number(item.quantity || 0) }
}

export function moveCheckoutJob(lines: readonly CheckoutLine[], customerJobs: readonly CheckoutJob[], jobId: string, materialLineId: string) {
  const found = [...lines.flatMap(line => line.jobs), ...customerJobs].find(job => job.id === jobId)
  if (!found) throw new Error('Stitching job was not found. Refresh the bill before changing its material.')
  if (materialLineId && !lines.some(line => line.id === materialLineId)) throw new Error('Choose a material already added to this bill.')
  // Customer-fabric details only apply when the customer brings the material.
  const job: CheckoutJob = materialLineId && ('customerFabricPhotos' in found || 'customerFabricQty' in found) ? { ...found } : found
  if (job !== found) { delete job.customerFabricPhotos; delete job.customerFabricQty }
  return {
    lines: lines.map(line => ({
      ...line,
      jobs: [...line.jobs.filter(job => job.id !== jobId), ...(line.id === materialLineId ? [job] : [])],
    })),
    customerJobs: [...customerJobs.filter(job => job.id !== jobId), ...(!materialLineId ? [job] : [])],
  }
}

export function checkoutTotals(lines: readonly CheckoutLine[], customerJobs: readonly CheckoutJob[]) {
  const material = lines.reduce((sum, line) => sum + line.qty * line.price, 0)
  const services = [...lines.flatMap(line => line.jobs), ...customerJobs]
    .reduce((sum, job) => sum + job.serviceCharge + job.addonCharges, 0)
  return { material, services, total: Math.round((material + services) * 100) / 100 }
}

export function validateCheckoutJobs(jobs: readonly CheckoutJob[]) {
  for (const job of jobs) {
    if (job.measurementBook && !validateMeasurementBook(job.measurementBook)) throw new Error('Invalid or oversized measurement drawing')
    if (!job.type.trim() || !/^\d{4}-\d{2}-\d{2}$/.test(job.dueDate) || !Number.isFinite(Date.parse(job.dueDate)) || new Date(job.dueDate).toISOString().slice(0, 10) !== job.dueDate) throw new Error('Choose a garment/service and delivery date for every stitching card')
    if (!Number.isSafeInteger(job.quantity) || job.quantity < 1) throw new Error('Stitching quantity must be a positive whole number')
    if (![job.serviceCharge, job.addonCharges].every(value => Number.isFinite(value) && value >= 0)) throw new Error('Stitching and design charges must be zero or more')
    if (job.measurementsConfirmed && !Object.values(job.measurements).some(value => value.trim())) throw new Error('Enter measurements before confirming them')
    if ((job.customerFabricPhotos?.length || 0) > 4) throw new Error('Use up to four customer fabric photos per stitching card')
    if ((job.samplePhotos?.length || 0) > 4) throw new Error('Use up to four sample photos per stitching card')
    if ((job.customerFabricQty || '').length > 60) throw new Error('Keep the customer fabric length or quantity short (up to 60 characters)')
  }
}
