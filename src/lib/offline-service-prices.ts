export const DEFAULT_PRICES: Record<string, { basePrice: number; addons: Record<string, number>; measurements?: string[] }> = {
  'Blouse': { basePrice: 1700, addons: { 'Padding': 100 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Blouse Length', 'Neck Depth F', 'Neck Depth B'] },
  'Kurta': { basePrice: 1200, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Kurta Length', 'Neck Depth F', 'Neck Depth B'] },
  'Kurta Set': { basePrice: 1500, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Kurta Length', 'Salwar Length', 'Neck Depth F', 'Neck Depth B'] },
  'Kurta with Trousers': { basePrice: 1800, addons: { 'Lining': 100 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Kurta Length', 'Trouser Length', 'Neck Depth F', 'Neck Depth B'] },
  'Kurta with Palazzo': { basePrice: 1500, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Kurta Length', 'Palazzo Length', 'Neck Depth F', 'Neck Depth B'] },
  'Kurta with Salwar': { basePrice: 1500, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Kurta Length', 'Salwar Length', 'Neck Depth F', 'Neck Depth B'] },
  'Kurta with Chudidar': { basePrice: 1500, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Kurta Length', 'Chudidar Length', 'Neck Depth F', 'Neck Depth B'] },
  'Kurta with Farsi': { basePrice: 1500, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Kurta Length', 'Farsi Length', 'Neck Depth F', 'Neck Depth B'] },
  'Kurta with Patiala': { basePrice: 1500, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Kurta Length', 'Patiala Length', 'Neck Depth F', 'Neck Depth B'] },
  'Anarkali': { basePrice: 1200, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Anarkali Length', 'Neck Depth F', 'Neck Depth B'] },
  'Anarkali with Bottom': { basePrice: 1500, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Anarkali Length', 'Bottom Length', 'Neck Depth F', 'Neck Depth B'] },
  'Angarkha': { basePrice: 1200, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Angarkha Length', 'Neck Depth F', 'Neck Depth B'] },
  'Angarkha with Bottom': { basePrice: 1500, addons: { 'Lining': 350 }, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Angarkha Length', 'Bottom Length', 'Neck Depth F', 'Neck Depth B'] },
  'Palazzo Bottoms': { basePrice: 700, addons: { 'Lining': 350 }, measurements: ['Palazzo Length', 'Palazzo Waist', 'Palazzo Hip', 'Palazzo Bottom'] },
  'Dress': { basePrice: 1500, addons: {}, measurements: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Upper Arm', 'Dress Length', 'Neck Depth F', 'Neck Depth B'] },
}

// Defaults only fill in for the legacy column format; a saved list is used as-is so removed garments stay removed.
export function normalizePrices(source: Record<string, unknown>, base: typeof DEFAULT_PRICES = DEFAULT_PRICES): typeof DEFAULT_PRICES {
  const normalized = { ...base }
  for (const [storedName, value] of Object.entries(source || {})) {
    if (['id', 'created_at', 'updated_at'].includes(storedName)) continue
    const name = Object.keys(normalized).find(name => name.trim().toLowerCase() === storedName.trim().toLowerCase()) || storedName
    const existing = normalized[name] || { basePrice: 0, addons: {} }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const config = value as { basePrice?: number; addons?: Record<string, number>; measurements?: string[] }
      normalized[name] = { ...existing, ...config, basePrice: Number(config.basePrice ?? existing.basePrice) || 0,
        addons: config.addons && typeof config.addons === 'object' ? config.addons : existing.addons }
    } else if (Number.isFinite(Number(value))) {
      normalized[name] = { ...existing, basePrice: Number(value), addons: existing.addons || {} }
    }
  }
  return normalized
}
