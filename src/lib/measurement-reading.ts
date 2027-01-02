export interface MeasurementSuggestion {
  source: string
  field: string
  value: string
}

const aliases: Record<string, string> = {
  bust: 'Bust', chest: 'Chest', waist: 'Waist', hip: 'Hip', hips: 'Hip',
  shoulder: 'Shoulder', shoulders: 'Shoulder', 'sleeve length': 'Sleeve Length',
  'kurta length': 'Kurta Length', 'blouse length': 'Blouse Length', 'dress length': 'Dress Length',
  inseam: 'Inseam', outseam: 'Outseam', thigh: 'Thigh', 'bottom opening': 'Bottom Opening',
  'neck depth f': 'Neck Depth (F)', 'neck depth b': 'Neck Depth (B)',
  'trouser length': 'Trouser Length', 'trouser waist': 'Trouser Waist',
  'salwar length': 'Salwar Length', 'salwar bottom': 'Salwar Bottom',
  'upper arm': 'Upper Arm', 'palazzo length': 'Palazzo Length', 'palazzo waist': 'Palazzo Waist',
  'palazzo hip': 'Palazzo Hip', 'palazzo bottom': 'Palazzo Bottom', 'anarkali length': 'Anarkali Length',
}

export function measurementSuggestions(text: string, fields: readonly string[]): MeasurementSuggestion[] {
  const normalize = (label: string) => label.toLowerCase().replace(/[().]/g, '').replace(/\s+/g, ' ').trim()
  const result: MeasurementSuggestion[] = []
  for (const source of text.split(/\r?\n/).map(line => line.trim()).filter(Boolean)) {
    if (/^(?:name|tel|phone|mobile|bill|date|total|grand|amount|price|gst|pin|timing|address|www|https?)\b/i.test(source)) continue
    const match = source.match(/^([A-Za-z][A-Za-z ().]{0,34}?)\s*(?:[:=-]\s*|\s+)(\d{1,3}(?:\.\d{1,3})?(?:\s+\d\/\d|[¼½¾]|\/\d{1,3})?)\s*(?:"|in(?:ch(?:es)?)?\.?|cm|centimet(?:er|re)s?)?$/i)
    if (!match) continue
    const normalized = normalize(match[1])
    const field = fields.find(field => normalize(field) === normalized)
      || fields.find(field => field === aliases[normalized]) || ''
    result.push({ source, field, value: match[2].trim() })
    if (result.length === 60) break
  }
  return result
}

export interface MeasurementReviewRow extends MeasurementSuggestion { selected: boolean }

export function reviewedMeasurements(rows: readonly MeasurementReviewRow[], existing: Record<string, string>, overwrite: boolean) {
  const changes: Record<string, string> = {}
  for (const row of rows.filter(row => row.selected)) {
    const field = row.field.trim(), value = row.value.trim()
    if (!field || field.length > 80 || !value || value.length > 40) throw new Error('Each selected suggestion needs a field name (up to 80 characters) and a value (up to 40 characters)')
    if (Object.hasOwn(changes, field)) throw new Error(`Select only one value for ${field}`)
    if (existing[field]?.trim() && !overwrite) throw new Error(`${field} already has a value. Enable replacement only after checking the original.`)
    changes[field] = value
  }
  return changes
}

export interface MeasurementCrop { left: number; top: number; right: number; bottom: number }
export const fullMeasurementCrop: MeasurementCrop = { left: 0, top: 0, right: 100, bottom: 100 }

export function validMeasurementCrop(crop: MeasurementCrop) {
  return Object.values(crop).every(Number.isFinite) && crop.left >= 0 && crop.top >= 0 && crop.right <= 100 && crop.bottom <= 100
    && crop.right - crop.left >= 2 && crop.bottom - crop.top >= 2
}

export async function rotatedMeasurementImage(source: string, rotation: number): Promise<HTMLCanvasElement> {
  if (!/^data:image\/(?:jpeg|png|webp);base64,/.test(source)) throw new Error('Use an attached measurement photo, not an external image link')
  const image = new Image()
  image.src = source
  await image.decode()
  const canvas = document.createElement('canvas')
  const scale = Math.min(1, 2400 / Math.max(image.naturalWidth, image.naturalHeight))
  const width = Math.round(image.naturalWidth * scale), height = Math.round(image.naturalHeight * scale)
  const quarterTurn = rotation % 180 !== 0
  canvas.width = quarterTurn ? height : width
  canvas.height = quarterTurn ? width : height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Image editing is unavailable in this browser')
  context.fillStyle = 'white'; context.fillRect(0, 0, canvas.width, canvas.height)
  context.translate(canvas.width / 2, canvas.height / 2)
  context.rotate(rotation * Math.PI / 180)
  context.drawImage(image, -width / 2, -height / 2, width, height)
  return canvas
}

export function cropMeasurementImage(source: HTMLCanvasElement, crop: MeasurementCrop): HTMLCanvasElement {
  if (!validMeasurementCrop(crop)) throw new Error('Select a crop at least 2% wide and high, within the photo')
  const canvas = document.createElement('canvas')
  canvas.width = Math.max(1, Math.round(source.width * (crop.right - crop.left) / 100))
  canvas.height = Math.max(1, Math.round(source.height * (crop.bottom - crop.top) / 100))
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Image editing is unavailable in this browser')
  context.filter = 'grayscale(1) contrast(1.25)'
  context.drawImage(source, source.width * crop.left / 100, source.height * crop.top / 100, canvas.width, canvas.height, 0, 0, canvas.width, canvas.height)
  return canvas
}

export async function readMeasurementImage(image: HTMLCanvasElement, onProgress: (progress: string) => void, signal: AbortSignal) {
  const { createWorker, OEM, PSM } = await import('tesseract.js')
  if (signal.aborted) throw new Error('Reading cancelled')
  const worker: { current: Awaited<ReturnType<typeof createWorker>> | null } = { current: null }
  let rejectAbort: (reason: Error) => void = () => {}
  let rejectEngine: (reason: Error) => void = () => {}
  const cancelled = new Promise<never>((_, reject) => { rejectAbort = reject })
  const engineFailure = new Promise<never>((_, reject) => { rejectEngine = reject })
  const abort = () => {
    rejectAbort(new Error('Reading cancelled'))
    if (worker.current) { void worker.current.terminate(); worker.current = null }
  }
  signal.addEventListener('abort', abort, { once: true })
  const task = async () => {
    const activeWorker = await createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: '/measurement-ocr/runtime/worker.min.js',
      corePath: '/measurement-ocr/runtime/core.wasm.js',
      langPath: '/measurement-ocr',
      workerBlobURL: false,
      gzip: true,
      logger: event => { if (!signal.aborted) onProgress(`${event.status} ${Math.round(event.progress * 100)}%`) },
      errorHandler: error => rejectEngine(new Error(`OCR engine: ${String(error)}`)),
    })
    worker.current = activeWorker
    try {
      if (signal.aborted) throw new Error('Reading cancelled')
      await activeWorker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT, preserve_interword_spaces: '1' })
      return await activeWorker.recognize(image)
    } finally {
      if (worker.current) { worker.current = null; await activeWorker.terminate() }
    }
  }
  try {
    return await Promise.race([task(), cancelled, engineFailure])
  } finally {
    signal.removeEventListener('abort', abort)
    if (worker.current) { const activeWorker = worker.current; worker.current = null; await activeWorker.terminate() }
  }
}
