export type InventoryLocation = {
  location_type?: string | null
  location_id?: string | null
  location_name?: string | null
}

export function locationCode(location: InventoryLocation): string {
  const type = String(location.location_type || '').toLowerCase()
  if (type === 'franchise') return `FR-${String(location.location_id || 'UNKNOWN').toUpperCase()}`
  if (type === 'fc' || type === 'warehouse') return 'FC'
  if (type === 'br') return 'BR'
  if (type === 'online' || type === 'readymades' || type === 'online_readymades') return 'ONLINE'
  if (type === 'fba') return 'FBA'
  return String(location.location_id || location.location_name || type || 'UNKNOWN').toUpperCase().replace(/[^A-Z0-9]+/g, '-')
}

export function locationName(location: InventoryLocation): string {
  const type = String(location.location_type || '').toLowerCase()
  if (type === 'online' || type === 'readymades' || type === 'online_readymades') return 'Poshakh Online Warehouse - LN'
  if (type === 'fc' || type === 'warehouse') return 'PoshakhFC (Offline Store)'
  if (type === 'br') return 'Poshakh BR (Offline Store)'
  if (type === 'franchise') return location.location_name || `Franchise ${location.location_id || ''}`.trim()
  if (type === 'fba') return 'Amazon FBA'
  return location.location_name || location.location_id || 'Unknown location'
}
