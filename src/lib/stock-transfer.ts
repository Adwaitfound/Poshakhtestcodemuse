import { fabricSelling, validFabricLength } from './label-pricing'

type FabricTransferUnit = {
  barcode: string
  unit_type: string
  current_quantity: number | string
  metadata?: Record<string, unknown>
  location_type?: string
  location_id?: string | null
}

export function fabricTransferQuantities(units: FabricTransferUnit[], metres: number): { quantities: Record<string, number> } | { error: string } {
  if (!validFabricLength(metres)) return { error: 'Enter positive metres with up to 3 decimal places.' }
  if (!units.length) return { error: `Scan fabric labels totalling at least ${metres} m.` }
  const quantities: Record<string, number> = {}
  let remaining = Math.round(metres * 1000)
  const rolls: FabricTransferUnit[] = []
  for (const unit of units) {
    if (!['fabric_roll', 'fabric_cut'].includes(unit.unit_type) || !Number.isFinite(Number(unit.current_quantity)) || Number(unit.current_quantity) <= 0) {
      return { error: 'Scan an available fabric roll or piece.' }
    }
    if (unit.location_type !== units[0].location_type || (unit.location_id ?? null) !== (units[0].location_id ?? null)) {
      return { error: 'Scan fabric from one source location at a time.' }
    }
    let selling
    try { selling = fabricSelling(unit) }
    catch (error) { return { error: error instanceof Error ? error.message : 'Could not verify this fabric label.' } }
    if (selling.mode === 'fixed') {
      quantities[unit.barcode] = selling.length
      remaining -= Math.round(selling.length * 1000)
      if (remaining < 0) return { error: 'Fixed fabric pieces must transfer whole. Remove extra pieces, or change a piece to By metre using Print Label before cutting it.' }
    } else rolls.push(unit)
  }
  for (const unit of rolls) {
    if (remaining <= 0) return { error: 'Extra fabric labels scanned. Remove unused rolls before sending.' }
    const amount = Math.min(remaining, Math.round(Number(unit.current_quantity) * 1000))
    quantities[unit.barcode] = amount / 1000
    remaining -= amount
  }
  if (remaining > 0) return { error: `Scan another fabric label: ${(Math.round(metres * 1000) - remaining) / 1000} m scanned; ${remaining / 1000} m more needed.` }
  return { quantities }
}
