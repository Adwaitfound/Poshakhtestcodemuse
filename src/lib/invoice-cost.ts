import { labelInventoryTypeMatches } from './label-pricing'

export function invoiceUnitCost(unit: { unit_type: string; unit_cost?: number | null; cost_status: string; original_quantity?: number | null; metadata?: { source?: string } }, itemType: unknown) {
  // Split pieces retain their invoice/cost provenance; the original roll already accounts for the received cost.
  const extended = unit.cost_status === 'set' && unit.metadata?.source !== 'fabric_split'
    ? (Number(unit.unit_cost) || 0) * (Number(unit.original_quantity) || 1)
    : 0
  const classificationMismatch = !labelInventoryTypeMatches(itemType, unit.unit_type)
  return {
    classificationMismatch,
    verifiedCost: classificationMismatch ? 0 : extended,
    mismatchedCost: classificationMismatch ? extended : 0,
  }
}