import { fabricSelling } from './label-pricing'

export interface FabricLabelUnit {
  barcode: string
  product_id: string
  item_name: string
  unit_type: string
  location_type: string
  location_id?: string | null
  archived_at?: string | null
  current_quantity: number
  status: string
  metadata?: Record<string, unknown>
  updated_at: string
}

export interface FabricLabelResult {
  units?: FabricLabelUnit[]
  remaining?: number
}

export async function prepareFabricLabelUnits(
  units: FabricLabelUnit[],
  mode: 'metre' | 'fixed',
  request: (change: Record<string, unknown>) => Promise<FabricLabelResult>,
): Promise<FabricLabelUnit[]> {
  for (const unit of units) {
    fabricSelling(unit)
    if (mode === 'fixed' && Math.floor(Math.round(Number(unit.current_quantity) * 1000) / 2500) > 500) {
      throw new Error('This roll exceeds 500 piece labels. Prepare a smaller roll before printing 2.5 m pieces.')
    }
  }
  const labels: FabricLabelUnit[] = []
  for (const original of units) {
    let unit = original
    const quantity = Number(unit.current_quantity)
    const params = () => ({ barcode: unit.barcode, expectedUpdatedAt: unit.updated_at, expectedQuantity: Number(unit.current_quantity) })
    const changeMode = async (sellingMode: 'metre' | 'fixed') => {
      const result = await request({ ...params(), action: 'unit', mode: sellingMode, length: sellingMode === 'fixed' ? quantity : null })
      if (!result.units?.[0]) throw new Error('The updated fabric label was not returned. Retry preparing labels.')
      unit = result.units[0]
    }
    if (mode === 'metre') {
      if (fabricSelling(unit).mode !== 'metre' || unit.unit_type !== 'fabric_roll') await changeMode('metre')
      labels.push(unit)
    } else if (Math.round(quantity * 1000) === 2500) {
      if (fabricSelling(unit).mode !== 'fixed') await changeMode('fixed')
      labels.push(unit)
    } else if (quantity < 2.5) {
      labels.push(unit)
    } else {
      if (fabricSelling(unit).mode !== 'metre' || unit.unit_type !== 'fabric_roll') await changeMode('metre')
      const result = await request({ ...params(), action: 'split', length: 2.5, copies: Math.floor(Math.round(quantity * 1000) / 2500) })
      if (!result.units?.length || !Number.isFinite(result.remaining)) throw new Error('The prepared fabric pieces were not returned. Retry preparing labels.')
      labels.push(...result.units)
      if (Number(result.remaining) > 0) labels.push({ ...unit, current_quantity: Number(result.remaining) })
    }
  }
  return labels
}
