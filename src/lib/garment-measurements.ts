export const GARMENT_MEASUREMENTS: Record<string, string[]> = {
  Blouse: ['Bust', 'Waist', 'Shoulder', 'Sleeve Length', 'Blouse Length', 'Neck Depth (F)', 'Neck Depth (B)'],
  Kurta: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Kurta Length'],
  'Kurta Set (Salwar)': ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Kurta Length', 'Salwar Length', 'Salwar Bottom'],
  'Kurta with Trousers': ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Kurta Length', 'Trouser Length', 'Trouser Waist'],
  Dress: ['Bust', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Dress Length'],
}

export function getGarmentMeasurementFields(type: string): string[] {
  const normalized = type.trim().toLowerCase().replace(/[_-]+/g, ' ')
  const exactKey = Object.keys(GARMENT_MEASUREMENTS).find(key => key.toLowerCase() === normalized)
  if (exactKey) return GARMENT_MEASUREMENTS[exactKey]
  if (normalized.includes('blouse')) return GARMENT_MEASUREMENTS.Blouse
  if (normalized.includes('pant') || normalized.includes('trouser') || normalized.includes('salwar') || normalized.includes('pajama')) {
    return ['Waist', 'Hip', 'Thigh', 'Inseam', 'Outseam', 'Bottom Opening']
  }
  if (normalized.includes('sherwani')) return ['Chest', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Sherwani Length']
  if (normalized.includes('suit') || normalized.includes('blazer') || normalized.includes('jacket') || normalized.includes('waistcoat')) {
    return ['Chest', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Jacket Length']
  }
  if (normalized.includes('kurta') || normalized.includes('anarkali') || normalized.includes('angarkha')) return GARMENT_MEASUREMENTS.Kurta
  if (normalized.includes('shirt')) return ['Chest', 'Waist', 'Shoulder', 'Sleeve Length', 'Shirt Length', 'Neck']
  return ['Chest', 'Waist', 'Hip', 'Shoulder', 'Sleeve Length', 'Garment Length']
}

const topMeasurements = (length: string) => [
  'Tuck Point', 'Waist Length', length, 'Upper Chest', 'Chest', 'Waist', 'Low Waist', 'Hip',
  'Cross Front', 'Cross Back', 'Shoulder', 'Armhole', 'Sleeve Length', 'Sleeve Round', 'Slit', 'Flare',
]
const trouserMeasurements = ['Waist', 'Trouser Length', 'Knee Length', 'Upper Thigh', 'Thigh', 'Knee Round', 'Calf', 'Bottom', 'Fork']
const salwarMeasurements = ['Salwar Length', 'Waist', 'Hip', 'Bottom']
const chudidarMeasurements = ['Chudidar Length', 'Waist', 'Hip', 'Upper Thigh', 'Thigh', 'Knee Round', 'Calf', 'Bottom']
const bottomWithTop = (fields: string[], prefix: string) => [
  ...topMeasurements('Kurta Length'),
  ...(prefix === 'Salwar' ? ['Upper Arm', 'Neck Depth (F)', 'Neck Depth (B)'] : []),
  ...fields.map(field => field.startsWith(`${prefix} `) ? field : `${prefix} ${field}`),
]

// Keep historical presets unchanged; new stitching jobs use the complete tailor worksheet.
export const STITCHING_MEASUREMENTS: Record<string, string[]> = {
  Kurta: topMeasurements('Kurta Length'),
  Top: topMeasurements('Top Length'),
  Shirt: topMeasurements('Shirt Length'),
  Dress: topMeasurements('Dress Length'),
  Trousers: trouserMeasurements,
  Blouse: ['Tuck Point', 'Front Length', 'Back Length', 'Upper Chest', 'Chest', 'Waist', 'Cross Front', 'Cross Back', 'Sleeve Length', 'Sleeve Round'],
  Skirt: ['Skirt Length', 'Waist', 'Hip'],
  Salwar: salwarMeasurements,
  Chudidar: chudidarMeasurements,
  'Kurta Set (Salwar)': bottomWithTop(salwarMeasurements, 'Salwar'),
  'Kurta with Trousers': bottomWithTop(trouserMeasurements, 'Trouser'),
  'Kurta Set (Chudidar)': bottomWithTop(chudidarMeasurements, 'Chudidar'),
  'Kurta with Palazzo': bottomWithTop(['Palazzo Length', 'Waist', 'Hip', 'Bottom'], 'Palazzo'),
  'Kurta with Salwar': bottomWithTop(salwarMeasurements, 'Salwar'),
  'Kurta with Chudidar': bottomWithTop(chudidarMeasurements, 'Chudidar'),
  'Kurta with Farsi': bottomWithTop(['Farsi Length', 'Waist', 'Hip', 'Bottom'], 'Farsi'),
  'Kurta with Patiala': bottomWithTop(['Patiala Length', 'Waist', 'Hip', 'Bottom'], 'Patiala'),
  Anarkali: topMeasurements('Anarkali Length'),
  'Anarkali with Bottom': [...topMeasurements('Anarkali Length'), ...trouserMeasurements.map(field => `Bottom ${field}`)],
  Angarkha: topMeasurements('Angarkha Length'),
  'Angarkha with Bottom': [...topMeasurements('Angarkha Length'), ...trouserMeasurements.map(field => `Bottom ${field}`)],
  '3-piece Suit Set': bottomWithTop(trouserMeasurements, 'Trouser'),
}

export function getStitchingPresetFields(type: string): string[] {
  const normalized = type.trim().toLowerCase().replace(/[_-]+/g, ' ')
  const exact = Object.keys(STITCHING_MEASUREMENTS).find(key => key.toLowerCase().replace(/[_-]+/g, ' ') === normalized)
  if (exact) return STITCHING_MEASUREMENTS[exact]
  if (normalized.includes('blouse')) return STITCHING_MEASUREMENTS.Blouse
  if (normalized.includes('skirt')) return STITCHING_MEASUREMENTS.Skirt
  const bottom = normalized.includes('chudidar') || normalized.includes('churidar') ? 'Chudidar'
    : normalized.includes('salwar') ? 'Salwar'
      : /pant|trouser|pajama/.test(normalized) ? 'Trouser' : null
  const set = /set|suit|kurta with/.test(normalized) && !/blazer|jacket|waistcoat/.test(normalized)
  if (set) return bottomWithTop(bottom === 'Chudidar' ? chudidarMeasurements : bottom === 'Salwar' ? salwarMeasurements : trouserMeasurements, bottom || 'Trouser')
  if (bottom) return bottom === 'Chudidar' ? chudidarMeasurements : bottom === 'Salwar' ? salwarMeasurements : trouserMeasurements
  if (normalized.includes('kurta') || normalized.includes('kurti')) return STITCHING_MEASUREMENTS.Kurta
  if (normalized.includes('shirt')) return STITCHING_MEASUREMENTS.Shirt
  if (normalized.includes('dress')) return STITCHING_MEASUREMENTS.Dress
  if (normalized.includes('top')) return STITCHING_MEASUREMENTS.Top
  return getGarmentMeasurementFields(type)
}

export function getStitchingMeasurementFields(type: string): string[] {
  return Array.from(new Set([
    ...Object.values(STITCHING_MEASUREMENTS).flat(),
    ...getStitchingPresetFields(type),
  ]))
}

export function stitchingMeasurementLabel(field: string): string {
  const labels: Record<string, string> = {
    'Upper Chest': 'Upper chest (UC)', Chest: 'Chest (C)', Waist: 'Waist (W)', 'Low Waist': 'Low waist (LW)',
    Hip: 'Hips (H)', 'Cross Front': 'Cross front (CF)', 'Cross Back': 'Cross back (CB)', Shoulder: 'Shoulder (S)',
    Armhole: 'Armhole (@)', 'Sleeve Length': 'Sleeve length (Sl)', 'Sleeve Round': 'Sleeve round (SR)', 'Knee Length': 'Knee length (KL)',
    'Upper Thigh': 'Upper thigh (UT)', Thigh: 'Thigh (T)', 'Knee Round': 'Knee round (KR / KN)', Bottom: 'Bottom (B)',
    'Front Length': 'Front length (FL)', 'Back Length': 'Back length (BL)',
    'Upper Arm': 'Upper arm', 'Neck Depth (F)': 'Front neck depth', 'Neck Depth (B)': 'Back neck depth',
  }

  const prefix = ['Trouser', 'Salwar', 'Chudidar'].find(prefix => field.startsWith(`${prefix} `))
  if (prefix && field !== `${prefix} Length`) return `${prefix} ${stitchingMeasurementLabel(field.slice(prefix.length + 1))}`
  return labels[field] || (field.endsWith('Length') ? `${field} (L)` : field)
}

export function groupStitchingMeasurements(fields: readonly string[]): { name: string; fields: string[] }[] {
  const groups = [
    { name: 'Body & upper garment', fields: [] as string[] },
    { name: 'Trouser & bottom', fields: [] as string[] },
    { name: 'Salwar', fields: [] as string[] },
    { name: 'Chudidar', fields: [] as string[] },
    { name: 'Blouse & skirt lengths', fields: [] as string[] },
  ]
  for (const field of Array.from(new Set(fields))) {
    const index = field.startsWith('Salwar ') ? 2 : field.startsWith('Chudidar ') ? 3
      : /^(Trouser |Knee |Upper Thigh$|Thigh$|Calf$|Bottom$|Fork$|Inseam$|Outseam$|Bottom Opening$)/.test(field) ? 1
        : /^(Front Length|Back Length|Blouse Length|Skirt Length)$/.test(field) ? 4 : 0
    groups[index].fields.push(field)
  }
  return groups.filter(group => group.fields.length)
}

export function nextMeasurementInput(input: HTMLInputElement): void {
  const inputs = Array.from(input.closest('[data-measurement-grid]')?.querySelectorAll<HTMLInputElement>('input[data-measurement-value]') || [])
    .filter(candidate => candidate.getClientRects().length > 0)
  const index = inputs.indexOf(input)
  if (index >= 0) inputs[index + 1]?.focus()
}
