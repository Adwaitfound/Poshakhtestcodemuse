export type BookPoint = [number, number]
export interface BookStroke { color: string; width: number; points: BookPoint[]; layerId?: string; opacity?: number }
export interface BookImage { src: string; label: string; x: number; y: number; width: number; height: number; layerId?: string; rotation?: number }
export interface BookLayer { id: string; name: string; visible: boolean }
export interface BookText { text: string; x: number; y: number; size: number; color: string; rotation: number; layerId: string }
export interface MeasurementBook { version: 1 | 2; layout?: 'landscape'; background: 'blank' | 'lined' | 'garment'; strokes: BookStroke[]; images: BookImage[]; layers?: BookLayer[]; texts?: BookText[] }

export function newMeasurementBook(): MeasurementBook {
  return { version: 1, layout: 'landscape', background: 'lined', strokes: [], images: [] }
}

export const A4_RATIO = 297 / 210

export function garmentOutline(type: string): { label: string; strokes: BookStroke[] } {
  const name = type.trim().toLowerCase().replace(/[_-]+/g, ' ')
  const top: BookPoint[][] = [
    [[280,170],[410,110],[455,145],[500,155],[545,145],[590,110],[720,170],[810,300],[745,350],[680,265],[690,840],[310,840],[320,265],[255,350],[190,300],[280,170]],
    [[410,110],[430,150],[465,175],[500,180],[535,175],[570,150],[590,110]],
  ]
  const blouse: BookPoint[][] = [
    [[280,200],[410,135],[450,175],[500,185],[550,175],[590,135],[720,200],[785,300],[720,345],[665,265],[685,650],[315,650],[335,265],[280,345],[215,300],[280,200]],
    [[410,135],[430,175],[465,200],[500,205],[535,200],[570,175],[590,135]],
  ]
  const dress: BookPoint[][] = [
    [[300,160],[410,110],[450,150],[500,160],[550,150],[590,110],[700,160],[775,270],[710,320],[650,245],[630,455],[740,860],[260,860],[370,455],[350,245],[290,320],[225,270],[300,160]],
    [[370,455],[630,455]],
    [[410,110],[435,155],[465,180],[500,185],[535,180],[565,155],[590,110]],
  ]
  const trousers: BookPoint[][] = [
    [[320,110],[680,110],[670,440],[720,885],[535,885],[500,470],[465,885],[280,885],[330,440],[320,110]],
    [[320,150],[680,150]],
  ]
  const chudidar: BookPoint[][] = [
    [[335,110],[665,110],[660,400],[605,885],[525,885],[500,470],[475,885],[395,885],[340,400],[335,110]],
    [[335,150],[665,150]],
  ]
  const salwar: BookPoint[][] = [
    [[330,110],[670,110],[710,300],[760,530],[650,850],[545,850],[500,495],[455,850],[350,850],[240,530],[290,300],[330,110]],
    [[350,850],[455,850]], [[545,850],[650,850]],
  ]
  const palazzo: BookPoint[][] = [
    [[330,110],[670,110],[700,430],[770,885],[545,885],[500,470],[455,885],[230,885],[300,430],[330,110]],
    [[330,150],[670,150]], [[230,885],[455,885]], [[545,885],[770,885]],
  ]
  const skirt: BookPoint[][] = [
    [[380,150],[620,150],[635,260],[760,850],[240,850],[365,260],[380,150]],
    [[365,260],[635,260]],
  ]
  const isSet = /(?:\bset\b|kurta with|\bsuit\b)/.test(name)
  let label: string, paths: BookPoint[][]
  if (isSet) {
    const bottom = /palazzo/.test(name) ? palazzo : /salwar/.test(name) ? salwar : /chudidar|churidar/.test(name) ? chudidar : trousers
    const fit = (path: BookPoint[], offset: number): BookPoint[] => path.map(([x, y]) => [Math.round(x * 0.45 + offset), y])
    paths = [...top.map(path => fit(path, 30)), ...bottom.map(path => fit(path, 510))]
    label = /palazzo/.test(name) ? 'Kurta and palazzo' : /salwar/.test(name) ? 'Kurta and salwar' : /chudidar|churidar/.test(name) ? 'Kurta and chudidar' : 'Top and trousers'
  } else if (/blouse/.test(name)) { label = 'Blouse'; paths = blouse }
  else if (/skirt|lehenga/.test(name)) { label = 'Skirt'; paths = skirt }
  else if (/palazzo/.test(name)) { label = 'Palazzo bottoms'; paths = palazzo }
  else if (/anarkali/.test(name)) { label = 'Anarkali'; paths = dress }
  else if (/salwar/.test(name)) { label = 'Salwar'; paths = salwar }
  else if (/chudidar|churidar/.test(name)) { label = 'Chudidar'; paths = chudidar }
  else if (/trouser|pants?|pajama/.test(name)) { label = 'Trousers'; paths = trousers }
  else if (/dress|gown/.test(name)) { label = 'Dress'; paths = dress }
  else if (/kurta|kurti|angarkha|shirt|top|tunic|sherwani|jacket|blazer/.test(name)) { label = 'Top'; paths = top }
  else { label = 'Generic garment'; paths = top }
  return { label, strokes: paths.map(points => ({ color: '#64748b', width: 3, points })) }
}

export function layeredMeasurementBook(value: MeasurementBook): MeasurementBook {
  const book = landscapeMeasurementBook(value)
  if (book.version === 2) return book
  const layerId = 'layer-1'
  return { ...book, version: 2, layers: [{ id: layerId, name: 'Layer 1', visible: true }],
    texts: [], strokes: book.strokes.map(stroke => ({ ...stroke, layerId })), images: book.images.map(image => ({ ...image, layerId })) }
}

export function landscapeMeasurementBook(book: MeasurementBook): MeasurementBook {
  if (book.layout === 'landscape') return structuredClone(book)
  const left = (A4_RATIO - 1) / 2
  const x = (n: number) => Math.round((left * 1000 + n) / A4_RATIO)
  return { ...book, layout: 'landscape',
    strokes: book.strokes.map(stroke => ({ ...stroke, points: stroke.points.map(([px, py]) => [x(px), py]) })),
    images: book.images.map(image => ({ ...image, x: x(image.x), width: Math.max(1, x(image.x + image.width) - x(image.x)) })),
  }
}

export function snapMeasurementStroke(stroke: BookStroke): BookStroke {
  const points = stroke.points
  if (points.length < 3) return stroke
  const scaled = points.map(([x, y]) => [x * A4_RATIO, y] as BookPoint)
  const first = scaled[0], last = scaled[scaled.length - 1]
  const length = Math.hypot(last[0] - first[0], last[1] - first[1])
  if (length >= 30 && scaled.every(([x, y]) => Math.abs((x - first[0]) * (last[1] - first[1]) - (y - first[1]) * (last[0] - first[0])) / length <= Math.max(8, length * 0.05))) {
    return { ...stroke, points: [points[0], points[points.length - 1]] }
  }
  const xs = points.map(p => p[0]), ys = points.map(p => p[1])
  const minX = Math.min(...xs), maxX = Math.max(...xs), minY = Math.min(...ys), maxY = Math.max(...ys)
  const rx = (maxX - minX) / 2, ry = (maxY - minY) / 2, cx = minX + rx, cy = minY + ry
  if (points.length < 8 || rx < 15 || ry < 15 || length > Math.max(25, Math.hypot(rx * A4_RATIO, ry) * 0.4)) return stroke
  const normalized = points.map(([x, y]) => [Math.abs((x - cx) / rx), Math.abs((y - cy) / ry)])
  const rectError = normalized.reduce((sum, [x, y]) => sum + Math.min(Math.abs(1 - x), Math.abs(1 - y)), 0) / points.length
  const ellipseError = normalized.reduce((sum, [x, y]) => sum + Math.abs(1 - Math.hypot(x, y)), 0) / points.length
  if (rectError < 0.12 && rectError < ellipseError) {
    return { ...stroke, points: [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY], [minX, minY]] }
  }
  if (ellipseError < 0.14) {
    return { ...stroke, points: Array.from({ length: 49 }, (_, i) => [Math.round(cx + rx * Math.cos(i * Math.PI / 24)), Math.round(cy + ry * Math.sin(i * Math.PI / 24))]) }
  }
  return stroke
}

export type BookSelection = { kind: 'stroke' | 'image' | 'text'; index: number }

export function transformMeasurementSelection(book: MeasurementBook, selection: BookSelection, scale: number, degrees: number): MeasurementBook | null {
  if (!Number.isFinite(scale) || scale <= 0 || !Number.isFinite(degrees)) return null
  if (selection.kind === 'stroke') {
    const stroke = book.strokes[selection.index]
    if (!stroke) return null
    const xs = stroke.points.map(p => p[0] * A4_RATIO), ys = stroke.points.map(p => p[1])
    const cx = (Math.min(...xs) + Math.max(...xs)) / 2, cy = (Math.min(...ys) + Math.max(...ys)) / 2
    const angle = degrees * Math.PI / 180, cos = Math.cos(angle), sin = Math.sin(angle)
    const points: BookPoint[] = stroke.points.map(([x, y]) => {
      const dx = (x * A4_RATIO - cx) * scale, dy = (y - cy) * scale
      return [Math.round((cx + dx * cos - dy * sin) / A4_RATIO), Math.round(cy + dx * sin + dy * cos)]
    })
    const next = { ...book, strokes: book.strokes.map((item, index) => index === selection.index ? { ...item, points } : item) }
    return validateMeasurementBook(next) ? next : null
  }
  if (book.version !== 2) return null
  if (selection.kind === 'image') {
    const image = book.images[selection.index]
    if (!image) return null
    const width = Math.round(image.width * scale), height = Math.round(image.height * scale)
    const rotation = (((image.rotation || 0) + degrees + 180) % 360 + 360) % 360 - 180
    const next = { ...book, images: book.images.map((item, index) => index === selection.index ? { ...item, x: Math.round(item.x + (item.width - width) / 2), y: Math.round(item.y + (item.height - height) / 2), width, height, rotation } : item) }
    return validateMeasurementBook(next) ? next : null
  }
  const text = book.texts?.[selection.index]
  if (!text || !book.texts) return null
  const rotation = ((text.rotation + degrees + 180) % 360 + 360) % 360 - 180
  const next = { ...book, texts: book.texts.map((item, index) => index === selection.index ? { ...item, size: Math.round(item.size * scale), rotation } : item) }
  return validateMeasurementBook(next) ? next : null
}

export function eraseMeasurementStrokes(strokes: BookStroke[], from: BookPoint, to: BookPoint, radius: number, xScale = 1): BookStroke[] {
  const result: BookStroke[] = []
  const scaledFrom: BookPoint = [from[0] * xScale, from[1]], scaledTo: BookPoint = [to[0] * xScale, to[1]]
  for (const original of strokes) {
    const stroke = { ...original, points: original.points.map(([x, y]): BookPoint => [x * xScale, y]) }
    const r = radius + stroke.width / 2
    from = scaledFrom; to = scaledTo
    const dx = to[0] - from[0], dy = to[1] - from[1]
    const length2 = dx * dx + dy * dy
    const inside = (p: BookPoint) => {
      const t = length2 ? Math.max(0, Math.min(1, ((p[0] - from[0]) * dx + (p[1] - from[1]) * dy) / length2)) : 0
      return Math.hypot(p[0] - from[0] - t * dx, p[1] - from[1] - t * dy) <= r
    }
    if (stroke.points.length === 1) {
      if (!inside(stroke.points[0])) result.push(original)
      continue
    }
    let path: BookPoint[] = []
    const flush = () => { if (path.length) result.push({ ...stroke, points: path }); path = [] }
    const add = (point: BookPoint) => {
      const rounded: BookPoint = [Math.round(point[0] / xScale), Math.round(point[1])]
      if (!path.length || path[path.length - 1][0] !== rounded[0] || path[path.length - 1][1] !== rounded[1]) path.push(rounded)
    }
    for (let i = 1; i < stroke.points.length; i++) {
      const a = stroke.points[i - 1], b = stroke.points[i]
      const vx = b[0] - a[0], vy = b[1] - a[1]
      const breaks = [0, 1]
      const circle = (center: BookPoint) => {
        const x = a[0] - center[0], y = a[1] - center[1]
        const A = vx * vx + vy * vy, B = 2 * (x * vx + y * vy), C = x * x + y * y - r * r
        const disc = B * B - 4 * A * C
        if (A && disc >= 0) for (const t of [(-B - Math.sqrt(disc)) / (2 * A), (-B + Math.sqrt(disc)) / (2 * A)]) if (t > 0 && t < 1) breaks.push(t)
      }
      circle(from); circle(to)
      if (length2) {
        const len = Math.sqrt(length2), cross0 = (a[0] - from[0]) * dy - (a[1] - from[1]) * dx
        const crossV = vx * dy - vy * dx
        if (crossV) for (const side of [-r * len, r * len]) {
          const t = (side - cross0) / crossV
          const projection = ((a[0] + t * vx - from[0]) * dx + (a[1] + t * vy - from[1]) * dy) / length2
          if (t > 0 && t < 1 && projection >= 0 && projection <= 1) breaks.push(t)
        }
      }
      breaks.sort((x, y) => x - y)
      for (let j = 1; j < breaks.length; j++) {
        const start = breaks[j - 1], end = breaks[j]
        if (end - start < 1e-10) continue
        const at = (t: number): BookPoint => [a[0] + t * vx, a[1] + t * vy]
        if (inside(at((start + end) / 2))) flush()
        else { add(at(start)); add(at(end)) }
      }
    }
    flush()
  }
  return result
}

export function validateMeasurementBook(value: unknown): value is MeasurementBook {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const book = value as MeasurementBook
  if ((book.version !== 1 && book.version !== 2) || (book.layout !== undefined && book.layout !== 'landscape') || !['blank', 'lined', 'garment'].includes(book.background)
    || !Array.isArray(book.strokes) || book.strokes.length > 500
    || !Array.isArray(book.images) || book.images.length > 4 || JSON.stringify(book).length > 4000000) return false
  const number = (n: unknown, min: number, max: number) => typeof n === 'number' && Number.isFinite(n) && n >= min && n <= max
  const layers = new Set<string>()
  if (book.version === 2) {
    if (book.layout !== 'landscape' || !Array.isArray(book.layers) || book.layers.length < 1 || book.layers.length > 8 || !Array.isArray(book.texts) || book.texts.length > 100) return false
    for (const layer of book.layers) {
      if (!layer || typeof layer.id !== 'string' || !/^[a-z0-9-]{1,32}$/.test(layer.id) || layers.has(layer.id)
        || typeof layer.name !== 'string' || !layer.name.trim() || layer.name.length > 50 || typeof layer.visible !== 'boolean') return false
      layers.add(layer.id)
    }
    for (const text of book.texts) {
      if (!text || typeof text.text !== 'string' || !text.text.trim() || text.text.length > 200 || /[\r\n]/.test(text.text)
        || typeof text.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(text.color) || !layers.has(text.layerId)
        || !number(text.x, 0, 1000) || !number(text.y, 0, 1000) || !number(text.size, 8, 150) || !number(text.rotation, -180, 180)) return false
    }
  } else if (book.layers !== undefined || book.texts !== undefined) return false
  let count = 0
  for (const stroke of book.strokes) {
    if (!stroke || typeof stroke.color !== 'string' || !/^#[0-9a-f]{6}$/i.test(stroke.color)
      || !number(stroke.width, 1, 30) || (stroke.opacity !== undefined && !number(stroke.opacity, 0.05, 1)) || !Array.isArray(stroke.points) || !stroke.points.length) return false
    if (book.version === 2 ? !stroke.layerId || !layers.has(stroke.layerId) : stroke.layerId !== undefined) return false
    count += stroke.points.length
    if (count > 20000 || stroke.points.some(p => !Array.isArray(p) || p.length !== 2 || !number(p[0], 0, 1000) || !number(p[1], 0, 1000))) return false
  }
  for (const image of book.images) {
    if (!image || typeof image.src !== 'string' || image.src.length > 1000000
      || !/^(data:image\/(?:jpeg|png|webp);base64,[a-z0-9+/=]+|https:\/\/[^\s\\]+|\/(?!\/)[^\s\\]+)$/i.test(image.src)
      || typeof image.label !== 'string' || image.label.length > 100
      || !number(image.x, 0, 999) || !number(image.y, 0, 999)
      || !number(image.width, 1, 1000) || !number(image.height, 1, 1000)
      || image.x + image.width > 1000 || image.y + image.height > 1000) return false
    if (book.version === 2 ? !image.layerId || !layers.has(image.layerId) || (image.rotation !== undefined && !number(image.rotation, -180, 180)) : image.layerId !== undefined || image.rotation !== undefined) return false
  }
  return true
}
