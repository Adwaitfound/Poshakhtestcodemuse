export function productionEstimate(input: {
  pieces: number
  metres: number
  fabricRate: number
  secondMetres?: number
  secondFabricRate?: number
  cuttingRate: number
  stitchingRate: number
  extras: number
}) {
  for (const value of Object.values(input)) {
    if (!Number.isFinite(value) || value < 0) throw new Error('Production costs and quantities must be non-negative numbers.')
  }
  if (!Number.isInteger(input.pieces) || input.pieces < 1) throw new Error('Enter at least one whole piece.')
  const fabric = input.metres * input.fabricRate + (input.secondMetres ?? 0) * (input.secondFabricRate ?? 0)
  const labour = input.pieces * (input.cuttingRate + input.stitchingRate)
  const total = fabric + labour + input.extras
  return { fabric, labour, total, perPiece: total / input.pieces }
}

export function positiveSizeCounts(input: Record<string, string | number>): Record<string, number> {
  const result: Record<string, number> = {}
  for (const [size, raw] of Object.entries(input)) {
    const value = raw === '' ? 0 : Number(raw)
    if (!Number.isInteger(value) || value < 0) throw new Error(`${size}: enter a non-negative whole quantity.`)
    if (value) result[size] = value
  }
  return result
}

export function remainingProductionSizes(sizes: Record<string, number>, ...recorded: Record<string, number>[]) {
  return Object.fromEntries(Object.entries(sizes).map(([size, quantity]) => [
    size, Math.max(0, quantity - recorded.reduce((sum, counts) => sum + Number(counts[size] || 0), 0)),
  ]))
}
import type { TailorProductionProduct, TailorProductionBatch, TailorProductionReceipt } from './tailor-production'

export function productionCostBreakdown(batch: TailorProductionBatch, receipts: TailorProductionReceipt[]) {
  const records = receipts.filter(receipt => receipt.batchId === batch.id)
  const pieces = Object.values(batch.sizes).reduce((sum, quantity) => sum + quantity, 0)
  const accepted = records.reduce((sum, record) => sum + Object.values(record.accepted).reduce((total, quantity) => total + quantity, 0), 0)
  const rejected = records.reduce((sum, record) => sum + Object.values(record.rejected).reduce((total, quantity) => total + quantity, 0), 0)
  const sum = (getValue: (record: TailorProductionReceipt) => number | null | undefined) => {
    if (!records.length) return null
    let total = 0
    for (const record of records) {
      const value = getValue(record)
      if (value === null || value === undefined || !Number.isFinite(value)) return null
      total += value
    }
    return total
  }
  const cost = sum(record => record.actualTotalCost)
  const component = (label: string, predicted: number, actual: number | null, unit: 'money' | 'metres' = 'money') => ({
    label, predicted, actual, unit, variance: batch.status === 'completed' && actual !== null ? actual - predicted : null,
  })
  return {
    receiptCount: records.length, pieces, accepted, rejected, complete: batch.status === 'completed',
    hasEstimatedLabour: records.some(record => record.workflow === 'independent'),
    rows: [
      component('Fabric usage', batch.plannedMetres, sum(record => record.actualFabricMetres), 'metres'),
      ...(batch.fabricPlan ?? []).map(line => component(`${line.fabricName} usage`, line.plannedMetres,
        sum(record => record.fabricUsage?.find(usage => usage.fabricId === line.fabricId)?.actualMetres), 'metres')),
      component('Fabric cost', batch.plannedFabricCost ?? batch.plannedMetres * batch.fabricCostPerMetre, sum(record => record.fabricCost)),
      component('Cutting + stitching labour', pieces * ((batch.workType === 'Stitch' ? 0 : batch.cuttingRate) + (batch.workType === 'Cut' ? 0 : batch.stitchingRate)),
        sum(record => record.workflow === 'independent' ? record.estimatedLabourCost : record.earnedAmount)),
      component('Accessories', batch.accessoriesCost, sum(record => record.accessoriesCost)),
      component('Packaging', batch.packagingCost, sum(record => record.packagingCost)),
      component('Other costs', batch.otherCost, sum(record => record.otherCost)),
      component('Carried cutting cost', batch.carriedCost, sum(record => record.carriedCost)),
      component('Total cost', batch.estimatedTotalCost, cost),
    ],
    predictedPerPiece: batch.estimatedCostPerPiece,
    actualPerAcceptedPiece: accepted > 0 && cost !== null ? cost / accepted : null,
  }
}

export function resolveProductionSourceProduct(products: TailorProductionProduct[], source: { productId?: string; product?: string }) {
  if (source.productId) return products.find(product => product.id === source.productId) || null
  if (typeof source.product !== 'string' || !source.product.trim()) return null
  const matches = products.filter(product => typeof product.name === 'string' && product.name.trim() === source.product?.trim())
  return matches.length === 1 ? matches[0] : null
}
