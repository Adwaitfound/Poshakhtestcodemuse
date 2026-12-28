import { PDFDocument, clip, endPath, popGraphicsState, pushGraphicsState, rectangle, rgb, type PDFImage, type PDFPage } from 'pdf-lib'
import { labelPriceBasis, validFabricLength, type LabelPrice } from './label-pricing'

export type TagBack = 'orange' | 'red' | 'green'
export type TagBackChoice = TagBack | 'mixed'
export interface PriceTag {
  barcode: string
  name: string
  category: string
  size?: string
  price: LabelPrice
}

const MM = 72 / 25.4
export const PRICE_TAG_LAYOUT = {
  pageWidth: 297 * MM, pageHeight: 420 * MM,
  width: 144, height: 216, bleed: 3 * MM, gap: 6 * MM,
  columns: 5, rows: 5, perSheet: 25, maxTags: 500,
} as const
const L = PRICE_TAG_LAYOUT
const left = (L.pageWidth - L.columns * L.width - (L.columns - 1) * L.gap) / 2
const bottom = (L.pageHeight - L.rows * L.height - (L.rows - 1) * L.gap) / 2
const backColours: TagBack[] = ['orange', 'red', 'green']

export function priceTagBack(barcode: string, choice: TagBackChoice): TagBack {
  if (choice !== 'mixed') {
    if (!backColours.includes(choice)) throw new Error('Choose orange, red, green or mixed backs')
    return choice
  }
  // A stable shuffle keeps the same back on reprints and duplicate copies.
  let hash = 2166136261
  for (const character of barcode) hash = Math.imul(hash ^ character.charCodeAt(0), 16777619) >>> 0
  return backColours[hash % backColours.length]
}

export function priceTagPosition(index: number, back = false) {
  if (!Number.isInteger(index) || index < 0 || index >= L.perSheet) throw new Error('Invalid tag position')
  const column = index % L.columns
  const row = Math.floor(index / L.columns)
  return {
    x: left + (back ? L.columns - 1 - column : column) * (L.width + L.gap),
    y: bottom + (L.rows - 1 - row) * (L.height + L.gap),
  }
}

export function validatePriceTags(tags: readonly PriceTag[]) {
  if (!tags.length || tags.length > L.maxTags) throw new Error(`Select 1 to ${L.maxTags} priced tags per PDF; reduce copies or split the selection`)
  for (const tag of tags) {
    if (!tag.barcode?.trim() || !tag.name?.trim() || !tag.category?.trim()) throw new Error('Every tag needs a product name, type and registered label')
    if (!Number.isFinite(tag.price?.amount) || tag.price.amount <= 0
      || !['piece', 'metre', 'cut', 'cut_2_5m'].includes(tag.price.basis)
      || tag.price.basis === 'cut' && !validFabricLength(tag.price.length)) throw new Error(`Set a valid selling price for ${tag.name}`)
  }
}

export function priceTagAmount(price: LabelPrice): string {
  return `₹${price.amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
}

export function renderPriceTagFront(tag: PriceTag, template: CanvasImageSource): Uint8Array {
  const canvas = document.createElement('canvas')
  canvas.width = 600; canvas.height = 900
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot prepare price-tag artwork')
  context.drawImage(template, 0, 0, 600, 900)
  context.textAlign = 'center'
  context.textBaseline = 'middle'
  const text = (value: string, y: number, initialSize: number, minSize: number, colour: string, weight = '400') => {
    let size = initialSize
    do { context.font = `${weight} ${size}px Arial, sans-serif`; if (context.measureText(value).width <= 520) break; size-- } while (size >= minSize)
    if (size < minSize) throw new Error(`"${value}" is too long for a readable tag. Shorten the product name/type before printing.`)
    context.fillStyle = colour
    context.fillText(value, 300, y)
  }
  const name = tag.name.trim()
  context.font = '500 58px Arial, sans-serif'
  const words = name.split(/\s+/)
  let first = ''
  while (words.length && context.measureText([first, words[0]].filter(Boolean).join(' ')).width <= 520) first = [first, words.shift()].filter(Boolean).join(' ')
  const second = words.join(' ')
  if (first && second) {
    text(first, 268, 58, 30, '#7d1b1f', '500')
    text(second, 328, 58, 30, '#7d1b1f', '500')
  } else text(name, 290, 58, 30, '#7d1b1f', '500')
  text(tag.category.trim(), 378, 38, 24, '#7d1b1f')
  const size = tag.size && tag.size !== 'quantity' ? `Size ${tag.size}` : ''
  if (size) text(size, 428, 28, 22, '#7d1b1f')
  context.fillStyle = '#f4e8b4'
  context.fillRect(45, 689, 510, 100)
  text(priceTagAmount(tag.price), 735, 68, 34, '#10422e', '600')
  const suffix = labelPriceBasis(tag.price)
  const basis = suffix ? `per ${suffix === 'm' ? 'metre' : suffix}` : ''
  if (basis) text(basis, 817, 27, 22, '#10422e')
  const encoded = canvas.toDataURL('image/png').split(',')[1]
  return Uint8Array.from(atob(encoded), character => character.charCodeAt(0))
}

function drawWithBleed(page: PDFPage, image: PDFImage, x: number, y: number) {
  // Extend edge pixels into bleed without scaling or cropping the finished tag.
  const sourcesX = [0, 0, image.width - 1], sourcesY = [0, 0, image.height - 1]
  const sourcesW = [1, image.width, 1], sourcesH = [1, image.height, 1]
  const xs = [x - L.bleed, x, x + L.width], ys = [y - L.bleed, y, y + L.height]
  const widths = [L.bleed, L.width, L.bleed], heights = [L.bleed, L.height, L.bleed]
  for (let row = 0; row < 3; row++) for (let col = 0; col < 3; col++) {
    const scaleX = widths[col] / sourcesW[col], scaleY = heights[row] / sourcesH[row]
    page.pushOperators(pushGraphicsState(), rectangle(xs[col], ys[row], widths[col], heights[row]), clip(), endPath())
    page.drawImage(image, {
      x: xs[col] - sourcesX[col] * scaleX, y: ys[row] - sourcesY[row] * scaleY,
      width: image.width * scaleX, height: image.height * scaleY,
    })
    page.pushOperators(popGraphicsState())
  }
}

function cuttingMarks(page: PDFPage) {
  const line = (x1: number, y1: number, x2: number, y2: number) => page.drawLine({
    start: { x: x1, y: y1 }, end: { x: x2, y: y2 }, thickness: 0.25, color: rgb(0, 0, 0),
  })
  for (let col = 0; col < L.columns; col++) for (const x of [left + col * (L.width + L.gap), left + col * (L.width + L.gap) + L.width]) {
    line(x, bottom - L.bleed - MM, x, bottom - L.bleed - 3 * MM)
    line(x, L.pageHeight - bottom + L.bleed + MM, x, L.pageHeight - bottom + L.bleed + 3 * MM)
  }
  for (let row = 0; row < L.rows; row++) for (const y of [bottom + row * (L.height + L.gap), bottom + row * (L.height + L.gap) + L.height]) {
    line(left - L.bleed - MM, y, left - L.bleed - 3 * MM, y)
    line(L.pageWidth - left + L.bleed + MM, y, L.pageWidth - left + L.bleed + 3 * MM, y)
  }
}

export async function createPriceTagPdf(
  entries: readonly { barcode: string; front: Uint8Array }[],
  backs: Record<TagBack, Uint8Array>,
  choice: TagBackChoice,
): Promise<Uint8Array> {
  if (!entries.length || entries.length > L.maxTags) throw new Error(`Select 1 to ${L.maxTags} tags per PDF`)
  const pdf = await PDFDocument.create()
  pdf.setTitle('Poshakh price tags - A3 - 2 x 3 inches')
  pdf.setSubject('Print at actual size, A3 portrait, duplex long-edge. Front/back pairs; proof alignment before bulk printing.')
  const images = new Map<Uint8Array, PDFImage>()
  const embed = async (data: Uint8Array) => {
    let image = images.get(data)
    if (!image) { image = await pdf.embedPng(data); images.set(data, image) }
    return image
  }
  for (let start = 0; start < entries.length; start += L.perSheet) {
    const frontPage = pdf.addPage([L.pageWidth, L.pageHeight])
    const backPage = pdf.addPage([L.pageWidth, L.pageHeight])
    const entriesOnSheet = entries.slice(start, start + L.perSheet)
    for (let index = 0; index < entriesOnSheet.length; index++) {
      const entry = entriesOnSheet[index]
      const front = priceTagPosition(index), back = priceTagPosition(index, true)
      drawWithBleed(frontPage, await embed(entry.front), front.x, front.y)
      drawWithBleed(backPage, await embed(backs[priceTagBack(entry.barcode, choice)]), back.x, back.y)
    }
    cuttingMarks(frontPage); cuttingMarks(backPage)
  }
  return pdf.save()
}

export async function downloadPriceTagPdf(tags: readonly PriceTag[], choice: TagBackChoice): Promise<void> {
  validatePriceTags(tags)
  priceTagBack(tags[0].barcode, choice)
  const load = async (name: string) => {
    const response = await fetch(`/price-tags/${name}.png`)
    if (!response.ok) throw new Error(`Could not load ${name} tag artwork; retry the download`)
    return response.blob()
  }
  const [frontBlob, ...backBlobs] = await Promise.all(['front', ...backColours].map(load))
  const template = await createImageBitmap(frontBlob)
  let bytes: Uint8Array
  try {
    const fronts = new Map<string, Uint8Array>()
    const entries = tags.map(tag => {
      const signature = JSON.stringify([tag.name, tag.category, tag.size, tag.price])
      let front = fronts.get(signature)
      if (!front) { front = renderPriceTagFront(tag, template); fronts.set(signature, front) }
      return { barcode: tag.barcode, front }
    })
    const [orange, red, green] = await Promise.all(backBlobs.map(async blob => new Uint8Array(await blob.arrayBuffer())))
    bytes = await createPriceTagPdf(entries, { orange, red, green }, choice)
  } finally { template.close() }
  const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: 'application/pdf' }))
  const link = document.createElement('a')
  link.href = url; link.download = `Poshakh-Price-Tags-A3-${choice}-${tags.length}.pdf`
  document.body.appendChild(link)
  link.click(); link.remove()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}