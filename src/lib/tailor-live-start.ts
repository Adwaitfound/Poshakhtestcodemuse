export type LiveStartTask = {
  id: string
  productId?: string
  product_id?: string
  product?: string
  product_name?: string
  size?: string
  quantity?: number | string
  platform?: string
  orderNumber?: string
  order_number?: string
  workType?: string
  work_type?: string
  pieceRate?: number | string
  productionBatchId?: string
  assignee?: string
  selectedQuantity: number
}

export type LiveStartGroup = {
  key: string
  productId: string
  product: string
  platform: string
  orderNumber: string
  workType: 'Cut' | 'Stitch' | 'Both'
  pieceRate: number
  productionBatchId?: string
  selections: Array<{ taskId: string; quantity: number; size: string }>
}

// Pre-cutover tasks without an outfit link or cutting batch start the old way; fabric is recorded at QC.
export function isLegacyStartTask(task: { legacyStart?: unknown; productId?: string; product_id?: string; workType?: string; work_type?: string; productionBatchId?: string }) {
  if (!task.legacyStart) return false
  const stitch = (task.workType || task.work_type || 'Both') === 'Stitch'
  return !(task.productId || task.product_id) || (stitch && !task.productionBatchId)
}

export async function startLegacyTasks(requestId: string, tailor: string, selections: Array<{ taskId: string; quantity: number }>) {
  return startTaskWork(requestId, tailor, selections)
}

export async function startTaskWork(requestId: string, tailor: string, selections: Array<{ taskId: string; quantity: number }>) {
  const response = await fetch('/api/readymade/tailor/inventory', {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ action: 'start-task-work', requestId, tailor, selections }),
  })
  const result = await response.json()
  if (!response.ok) throw new Error(result.error || 'Could not start selected work')
  return result.result
}

export function groupLiveStartTasks(tasks: LiveStartTask[]): LiveStartGroup[] {
  const groups = new Map<string, LiveStartGroup>()
  for (const task of tasks) {
    const productId = task.productId || task.product_id || ''
    if (!productId || !Number.isInteger(task.selectedQuantity) || task.selectedQuantity <= 0) {
      throw new Error('Match each selected task to an inventory outfit before starting it.')
    }
    const product = task.product || task.product_name || ''
    const platform = task.platform || 'Shopify / Website'
    const orderNumber = task.orderNumber || task.order_number || ''
    const workType = (task.workType || task.work_type || 'Both') as LiveStartGroup['workType']
    if (!['Cut', 'Stitch', 'Both'].includes(workType)) throw new Error('A selected task has an unsupported work type.')
    const productionBatchId = task.productionBatchId || ''
    const pieceRate = Number(task.pieceRate ?? (workType === 'Both' ? 250 : 120))
    if (!Number.isFinite(pieceRate) || pieceRate < 0) throw new Error('A selected task has an invalid labour rate.')
    const key = JSON.stringify([productId, platform, orderNumber, workType, productionBatchId, pieceRate])
    let group = groups.get(key)
    if (!group) {
      group = {
        key,
        productId,
        product,
        platform,
        orderNumber,
        workType,
        pieceRate,
        ...(productionBatchId ? { productionBatchId } : {}),
        selections: [],
      }
      groups.set(key, group)
    }
    const existing = group.selections.find(selection => selection.taskId === task.id)
    if (existing) existing.quantity += task.selectedQuantity
    else group.selections.push({ taskId: task.id, quantity: task.selectedQuantity, size: task.size || '' })
  }
  return Array.from(groups.values())
}