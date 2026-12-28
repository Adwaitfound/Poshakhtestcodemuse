import { createHash } from 'node:crypto'
import { offlineAccess } from '@/lib/team-access'
import { withoutPrivateFinancials } from '@/lib/operations-data'
import type { TailoringEvent } from '@/lib/customer-tailoring'

export function protectOfflineCosts(value: any, session: { role?: string; teamRole?: string; storeId?: string }): any {
  if (offlineAccess(session).isAdmin) return value
  return withoutPrivateFinancials(value)
}

export function normalizeTailoringOrder(row: { id: string; data: any; created_at?: string }) {
  const bill = row.data || {}
  const items = (Array.isArray(bill.items) ? bill.items : []).map((item: any, index: number) => ({
    ...item, id: item.id || `legacy-item-${index + 1}`,
  }))
  const source = Array.isArray(bill.garments) && bill.garments.length ? bill.garments : bill.garmentType ? [{
    type: bill.garmentType, quantity: bill.quantity || 1, serviceCharge: bill.serviceCharge || 0,
    addonCharges: bill.addonCharges || 0, addons: bill.addons || [], instructions: bill.instructions || '',
    dueDate: bill.dueDate, measurements: bill.measurements || {}, measurementUnit: bill.measurementUnit || 'in',
    measurementPhotos: bill.measurementPhotos || [], designPhotos: bill.designPhotos || [],
    measurementsConfirmed: bill.measurementsConfirmed || false, status: bill.garmentStatus || bill.status,
    tailorName: bill.tailorName, sentToTailor: bill.sentToTailor,
  }] : []
  const garments = source.map((job: any, index: number) => {
    const hash = createHash('md5').update(`${row.id}:legacy-job:${index + 1}`).digest('hex')
    const id = job?.id || `${hash.slice(0, 8)}-${hash.slice(8, 12)}-${hash.slice(12, 16)}-${hash.slice(16, 20)}-${hash.slice(20)}`
    const quality = bill.qualityChecks?.[id] || {}
    const fulfillment = bill.fulfillment?.find((line: any) => line.lineId === id)?.status
    const tailoringStage = job?.tailoringStage || (job?.status === 'Delivered' || fulfillment === 'Delivered' || quality.delivered
      || (bill.unifiedCheckout !== true && !job?.status && bill.status === 'Delivered') ? 'Delivered'
      : job?.status === 'Ready' || fulfillment === 'Ready' || quality.ready ? 'Ready'
        : quality.trial ? 'QC' : quality.received ? 'Received from tailor'
          : job?.sentToTailor || job?.status === 'Sent to tailor' ? 'Sent to tailor'
            : job?.tailorName || ['In Progress', 'in_progress'].includes(job?.status) ? 'Assigned' : 'Taken')
    return { ...job, id, tailoringStage }
  })
  return { ...bill, items, id: row.id, storeId: bill.storeId || 'fc',
    checkoutRevision: bill.checkoutRevision ?? bill.updatedAt ?? bill.createdAt ?? row.created_at, garments }
}

export function tailoringQueueOrder(row: { id: string; data: any; created_at?: string }) {
  const order = normalizeTailoringOrder(row)
  const fields = ['id', 'orderNumber', 'customerId', 'customerName', 'phone', 'storeId', 'status', 'dueDate',
    'createdAt', 'orderDate', 'updatedAt', 'checkoutRevision', 'billKind', 'purchaseId', 'relatedProductOrderId',
    'source', 'appOrderRef', 'shopifyOrderName', 'appIntakeKind', 'appMarket', 'appCustomerEmail', 'appCommunicationPhone']
  const summary: Record<string, any> = {}
  for (const field of fields) if (order[field] !== undefined) summary[field] = order[field]
  const jobFields = ['id', 'type', 'quantity', 'dueDate', 'status', 'tailoringStage', 'tailorId', 'tailorName',
    'sourceOrderId', 'sourceLineId', 'materialLineId', 'measurementsConfirmed', 'sentToTailor']
  summary.garments = order.garments.map((job: any) => {
    const item: Record<string, any> = {}
    for (const field of jobFields) if (job[field] !== undefined) item[field] = job[field]
    if (Array.isArray(job.tailoringHistory)) item.tailoringHistory = job.tailoringHistory
      .filter((event: TailoringEvent) => event?.action === 'send' || event?.action === 'receive' || ['Sent to tailor', 'Received from tailor'].includes(event?.stage))
      .map(({ action, stage, at, performedAt, tailorName }: TailoringEvent) => ({ action, stage, at, performedAt, tailorName }))
    return item
  })
  return summary
}

export async function enrichTailoringReferences(client: any, orders: any[], session: { role?: string; teamRole?: string; storeId?: string }) {
  const sources = new Map<string, any>()
  for (const order of orders) {
    const ids = [order.relatedProductOrderId, ...order.garments.flatMap((job: any) => [job.sourceOrderId, ...(job.materials || []).map((material: any) => material.sourceOrderId)])].filter(Boolean)
    for (const id of ids) {
      if (sources.has(id)) continue
      const { data, error } = await client.from('offline_orders').select('id,data').eq('id', id).maybeSingle()
      sources.set(id, error ? null : data ? normalizeTailoringOrder(data) : null)
    }
  }
  return protectOfflineCosts(orders.map(order => {
    const validSource = (id: string) => {
      const source = sources.get(id)
      return source && order.customerId && source.customerId === order.customerId
        && (source.storeId || 'fc') === order.storeId && source.status !== 'Cancelled'
        && source.billKind !== 'tailoring' && Array.isArray(source.items) && source.items.length ? source : null
    }
    const related = validSource(order.relatedProductOrderId)
    return { ...order, ...(related?.orderNumber ? { relatedProductOrderNumber: related.orderNumber } : {}),
      garments: order.garments.map((job: any) => {
        const materials = job.materials?.map((material: any) => {
          const source = validSource(material.sourceOrderId)
          const line = source?.items.find((item: any) => item.id === material.sourceLineId)
          return line ? { ...material, sourceOrderNumber: source.orderNumber, sourceItemName: line.itemName || line.name || line.fabricName,
            sourceImageUrl: line.imageUrl || line.fabricPhotoUrl } : material
        })
        const source = validSource(job.sourceOrderId)
        const line = source?.items.find((item: any) => item.id === job.sourceLineId)
        return line ? { ...job, ...(materials ? { materials } : {}), sourceOrderNumber: source.orderNumber,
          sourceItemName: line.itemName || line.name || line.fabricName,
          sourceImageUrl: line.imageUrl || line.fabricPhotoUrl } : { ...job, ...(materials ? { materials } : {}) }
      }) }
  }), session)
}
