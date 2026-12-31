import type { MeasurementBook } from './measurement-book'
import { tailorSlipQrSvg } from './tailor-slip'

export type DrawingCopy = 'tailor' | 'customer' | 'poshakh'
export type DrawingPrintFormat = 'landscape' | 'portrait' | 'thermal'
export type DrawingReference = { src: string; label: string; kind?: 'fabric' | 'measurement' | 'sample' | 'design' }
export type DrawingSheetDetails = {
  type: string
  measurements: Record<string, string>
  unit: string
  confirmed: boolean
  instructions: string
  customerName?: string
  orderNumber?: string
  /** Printed as a QR on the tailor copy so the returned slip can be scanned. */
  slipCode?: string
  orderDate?: string
  takenBy?: string
  garmentCharge?: number
  billTotal?: number
  paid?: number
  balanceDue?: number
  billTotalPending?: boolean
  dueDate?: string
  quantity?: number
  fabric?: string
  addons?: string[]
}

const tailorMeasurementOrder = [
  'kurta length',
  'chest',
  'upper chest',
  'waist',
  'hip',
  'neck depth f',
  'neck depth b',
  'shoulder',
  'armhole',
  'sleeve length',
  'sleeve round',
  'tuck point',
]

function orderedTailorMeasurements(measurements: Record<string, string>) {
  const priority = new Map(tailorMeasurementOrder.map((name, index) => [name, index]))
  const normalize = (name: string) => name.toLowerCase().replace(/[()]/g, '').replace(/\s+/g, ' ').trim()
  const aliases: Record<string, string> = {
    'front neck depth': 'neck depth f',
    'neck depth front': 'neck depth f',
    'back neck depth': 'neck depth b',
    'neck depth back': 'neck depth b',
    hips: 'hip',
  }
  return Object.entries(measurements)
    .map(([name, value], index) => ({ name, value, index, rank: priority.get(aliases[normalize(name)] || normalize(name)) }))
    .sort((a, b) => {
      if (a.rank === undefined && b.rank === undefined) return a.index - b.index
      if (a.rank === undefined) return 1
      if (b.rank === undefined) return -1
      return a.rank - b.rank || a.index - b.index
    })
    .map(({ name, value }) => [name, value] as [string, string])
}

type FabricSource = {
  materials?: { usage?: string; sourceItemName?: string; quantity?: string }[]
  sourceOrderId?: string; sourceOrderNumber?: string; sourceItemName?: string
  materialLineId?: string | null; fabricName?: string; customerFabricQty?: string
}

export function orderTakenBy(order?: { createdBy?: string; source?: string } | null, fallback?: string): string | undefined {
  return order?.createdBy?.trim() || (order?.source === 'customer-app' ? 'Online shop' : undefined) || fallback?.trim() || undefined
}

export function tailoringFabricLabel(job: FabricSource): string {
  if (job.materials?.length) return job.materials.map(material => `${material.usage}: ${material.sourceItemName || 'Purchased fabric'}${material.quantity ? ` · ${material.quantity}` : ''}`).join(' + ')
  if (job.sourceOrderId) return `${job.sourceItemName || 'Purchased material'} · product bill ${job.sourceOrderNumber || job.sourceOrderId.slice(-8)} (already billed)`
  if (job.materialLineId) return job.fabricName || 'Selected material'
  return `Customer fabric${job.customerFabricQty ? ` · ${job.customerFabricQty}` : ''}`
}

// Browsers use the document title as the default "Save as PDF" file name.
export function drawingCopyFileName(copy: DrawingCopy, details?: Pick<DrawingSheetDetails, 'customerName' | 'orderNumber' | 'type'>): string {
  const label = `${copy === 'poshakh' ? 'Poshakh' : copy === 'customer' ? 'Customer' : 'Tailor'} copy`
  const parts = [label, details?.customerName, details?.orderNumber, details?.type]
    .map(part => (part || '').replace(/[\\/:*?"<>|\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim())
    .filter(Boolean)
  return parts.join(' - ').slice(0, 150)
}

export function openDrawingPrintView(options: {
  view: Window
  page: SVGSVGElement
  book: MeasurementBook
  references: DrawingReference[]
  details?: DrawingSheetDetails
  copy: DrawingCopy
  format: DrawingPrintFormat
  logoUrl: string
  preview?: boolean
  renderSheet?: (sheet: HTMLElement) => Promise<string>
}) {
  const { view, page, book, references, details, copy, format, logoUrl, preview = false } = options
  const absoluteUrl = (src: string) => {
    if (/^(data:|blob:|https?:)/i.test(src)) return src
    for (const base of [logoUrl, view.opener?.location?.href, view.location?.href]) {
      try { if (base) return new URL(src, base).href } catch { /* try next base */ }
    }
    return src
  }
  const doc = view.document
  const size = format === 'thermal' ? '4in 6in' : format === 'portrait' ? 'A4 portrait' : 'A4 landscape'
  doc.title = drawingCopyFileName(copy, details)
  const style = doc.createElement('style')
  style.textContent = `
    @page { size: ${size}; margin: 0 }
    * { box-sizing: border-box }
    body { margin: 0; background: #e6eae4; color: #173c2c; font: 10pt -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif }
    .toolbar { padding: 12px; color: #173c2c; max-width: 900px; margin: auto }
    button { padding: 10px 16px; margin-right: 8px; font-weight: 700 }
    .notice { white-space: pre-wrap }
    .sheet { width: 297mm; height: 210mm; padding: 10mm 13mm 9mm; margin: 0 auto 8mm; background: #fffefa; display: flex; flex-direction: column; break-after: page; overflow: hidden }
    .sheet:last-child { break-after: auto }
    .topline { display: flex; align-items: center; justify-content: space-between; border-bottom: .4mm solid #315e46; padding-bottom: 3mm; min-height: 15mm; gap: 5mm }
    .date-label,.label { font-size: 8pt; font-weight: 700; text-transform: uppercase; letter-spacing: .1em; color: #688272 }
    .date { font-weight: 700; margin-top: 1mm }
    .logo { width: 37mm; height: 14mm; object-fit: contain }
    .slip { display: flex; align-items: center; gap: 2mm; margin-left: auto }
    .slip-qr { width: 20mm; height: 20mm; image-rendering: pixelated }
    .thermal .slip-qr { width: .75in; height: .75in }
    .header { text-align: center; padding: 3mm 0 }
    h1 { margin: 0; font-size: 25pt; line-height: 1.1 }
    .customer { margin: 2mm 0 0; font-size: 15pt; font-weight: 700; overflow-wrap: anywhere }
    .number { color: #577665; font-size: 12pt }
    .amounts { display: grid; grid-template-columns: repeat(3,1fr); align-self: center; width: 160mm; max-width: 100%; margin-bottom: 4mm; border: .3mm solid #d5e4d3; border-radius: 2mm; background: #edf4e9 }
    .amount { padding: 2mm 3mm; text-align: center }
    .amount + .amount { border-left: .3mm solid #d5e4d3 }
    .amount strong { display: block; margin-top: 1mm; font-size: 13pt }
    .workspace { display: grid; grid-template-columns: 2.3fr 1fr; gap: 4mm; flex: 1; min-height: 45mm }
    .panel { border: .3mm solid #d5e2d6; border-radius: 2mm; padding: 3mm 4mm; min-width: 0; min-height: 0 }
    .panel-heading { display: flex; justify-content: space-between; gap: 2mm }
    .drawing { display: flex; flex-direction: column }
    .canvas { flex: 1; min-height: 0; display: flex; align-items: center; justify-content: center }
    .canvas svg { width: 100%; height: 100%; object-fit: contain }
    .details { overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap }
    .details h2 { font-size: 10pt; margin: 3mm 0 1mm }
    .details p { margin: 0; font-size: 9pt }
    .details .instructions { font-size: 10.5pt; font-weight: 700; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere }
    .thermal .details .instructions { font-size: 8.5pt }
    .instruction-band { flex: none; margin-top: 4mm; max-height: 38mm; overflow: hidden; border: .35mm solid #315e46; border-radius: 2mm; padding: 3mm 4mm; background: #fff }
    .instruction-band h2 { margin: 0 0 1.5mm; font-size: 11pt }
    .instruction-band .instructions { margin: 0; font-size: 11pt; font-weight: 700; line-height: 1.45; white-space: pre-wrap; overflow-wrap: anywhere }
    .portrait .instruction-band { max-height: 52mm }
    .thermal .instruction-band { margin-top: .06in; max-height: 1.35in; padding: .06in; border-color: #111 }
    .thermal .instruction-band h2 { font-size: 9pt; margin-bottom: .02in }
    .thermal .instruction-band .instructions { font-size: 8.5pt }
    .fabrics { display: flex; flex-wrap: wrap; gap: 2mm }
    figure { margin: 0; width: 22mm; font-size: 7pt }
    figure img { width: 22mm; height: 18mm; object-fit: contain }
    .measurements { flex: none; margin-top: 4mm; max-height: 48mm; overflow: hidden }
    .measurement-heading { display: flex; justify-content: space-between; align-items: baseline; gap: 3mm; margin-bottom: 2mm }
    .measurement-heading h2 { font-size: 11pt; margin: 0 }
    .measurement-heading span { font-size: 8pt; color: #5b7766 }
    table { border-collapse: collapse; width: 100%; font-size: 9pt; table-layout: fixed }
    th,td { width: 25%; border: .25mm solid #d7e3d8; padding: 1.6mm 2.5mm; text-align: left; overflow-wrap: anywhere }
    th { background: #edf4e9; color: #53705e; font-size: 8pt; text-transform: uppercase }
    td.value { font-weight: 700 }
    .continuation .measurements { max-height: none; flex: 1; min-height: 0 }
    footer { display: flex; justify-content: space-between; gap: 3mm; font-size: 7.5pt; color: #789080; padding-top: 3mm }
    .portrait .sheet { width: 210mm; height: 297mm; padding: 10mm 12mm }
    .portrait .workspace { grid-template-columns: 1fr; grid-template-rows: minmax(0, 1.5fr) minmax(0, 1fr) }
    .portrait .measurements { max-height: 65mm }
    .portrait .continuation .measurements { max-height: none }
    .thermal { color: #111 }
    .thermal .sheet { width: 4in; height: 6in; padding: .14in .16in; color: #111; background: white }
    .thermal .topline { min-height: 0; padding-bottom: .04in; border-color: #111 }
    .thermal .logo { width: .8in; height: .38in; filter: grayscale(1) contrast(2) }
    .thermal .date,.thermal .label { font-size: 7pt; color: #111 }
    .thermal .header { padding: .05in 0 }
    .thermal h1 { font-size: 17pt }
    .thermal .customer,.thermal .number { font-size: 9pt; color: #111 }
    .thermal .workspace { grid-template-columns: 1fr; grid-template-rows: minmax(0, 1.3fr) minmax(0, 1fr); gap: .06in; min-height: .9in }
    .thermal .panel { padding: .06in; border: 1px solid #555 }
    .thermal .details h2 { font-size: 7pt; margin: .02in 0 }
    .thermal .details p,.thermal figure { font-size: 7pt }
    .thermal .fabrics img { filter: grayscale(1) }
    .thermal figure { font-size: 7pt }
    .thermal .measurements { margin-top: .06in; max-height: 1.25in }
    .thermal .continuation .measurements { max-height: none }
    .thermal .measurement-heading { margin-bottom: .03in }
    .thermal .measurement-heading h2 { font-size: 9pt }
    .thermal .measurement-heading span { font-size: 7pt; color: #111 }
    .thermal table { font-size: 8pt }
    .thermal th,.thermal td { padding: .035in .04in; border-color: #888 }
    .thermal th { font-size: 7pt; color: #111; background: #eee }
    .thermal footer { font-size: 7pt; padding-top: .04in; color: #111 }
    .facts { display: grid; grid-template-columns: auto 1fr; gap: 1mm 3mm; margin: 1.5mm 0 1mm; font-size: 9pt; white-space: normal }
    .facts dt { color: #688272; font-weight: 700 }
    .facts dd { margin: 0; font-weight: 600 }
    .tailor .workspace { grid-template-columns: 1.7fr 1fr }
    .tailor .measurement-page table { font-size: 11pt }
    .tailor .measurement-page th,.tailor .measurement-page td { padding: 2.2mm 3mm }
    .thermal .facts { font-size: 8pt; gap: .01in .06in; margin: .02in 0 }
    .thermal .facts dt { color: #111 }
    .thermal.tailor .details p { font-size: 8pt }
    .thermal.tailor .measurement-page table { font-size: 8pt }
    .thermal.tailor .measurement-page th,.thermal.tailor .measurement-page td { padding: .03in .04in }
    .tailor .measurement-page .compact table { font-size: 9.5pt }
    .tailor .measurement-page .compact th,.tailor .measurement-page .compact td { padding: 1.2mm 2mm }
    .tailor .measurement-page .tight table { font-size: 8pt }
    .tailor .measurement-page .tight th,.tailor .measurement-page .tight td { padding: .6mm 1.2mm }
    .tailor .measurement-page .pairs-3 th,.tailor .measurement-page .pairs-3 td { width: 16.66% }
    .thermal.tailor .measurement-page .compact table { font-size: 7pt }
    .thermal.tailor .measurement-page .compact th,.thermal.tailor .measurement-page .compact td { padding: .015in .03in }
    .thermal.tailor .measurement-page .tight table { font-size: 6pt }
    .thermal.tailor .measurement-page .tight th,.thermal.tailor .measurement-page .tight td { padding: .008in .02in }
    .work { display: flex; flex-direction: column }
    .work-text { min-width: 0 }
    .work-photo:empty { display: none }
    :is(.portrait, .thermal) .work { flex-direction: row; gap: 4mm }
    :is(.portrait, .thermal) .work-text { flex: 1 }
    :is(.portrait, .thermal) .work-photo { flex: none; max-width: 55% }
    .fabrics figure { width: calc(var(--fabric-h, 18mm) * 1.25); max-width: 100%; font-size: 8pt }
    .fabrics img { width: 100%; height: var(--fabric-h, 18mm); object-fit: contain }
    .thermal .fabrics img { filter: grayscale(1) }
    .detail-continuation .details { flex: 1; min-height: 0 }
    .detail-continuation .fabrics figure { width: calc(var(--fabric-h, 42mm) * 1.25) }
    .missing-image { display: flex; align-items: center; justify-content: center; min-height: 18mm; border: .3mm dashed #999; padding: 2mm; font-size: 8pt; text-align: center }
    .preview .toolbar { display: none }
    .preview .sheet { box-shadow: 0 2px 10px rgba(0,0,0,.18); margin-top: 6mm }
    /* iOS AirPrint adds its own margins and may ignore @page size/orientation.
       Exact A4-mm sheets therefore spilled each footer onto a blank page.
       Size every sheet to the actual printable page instead: one sheet, one page. */
    @media print {
      html, body { margin: 0; padding: 0; background: white; print-color-adjust: exact; -webkit-print-color-adjust: exact }
      .toolbar { display: none !important }
      .sheet, .portrait .sheet, .thermal .sheet { width: 100%; height: 96vh; max-height: 96vh; margin: 0; padding: 4mm 6mm; break-after: page; break-inside: avoid; page-break-after: always; page-break-inside: avoid; overflow: hidden }
      .sheet:last-child { break-after: auto; page-break-after: auto }
      .workspace { min-height: 0 }
      .details { overflow: hidden }
      footer { flex: none }
    }
  `
  doc.head.appendChild(style)
  doc.body.className = [format, copy === 'tailor' ? 'tailor' : '', preview ? 'preview' : ''].filter(Boolean).join(' ')
  const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) => {
    const node = doc.createElement(tag)
    if (className) node.className = className
    if (text !== undefined) node.textContent = text
    return node
  }
  const toolbar = make('div', 'toolbar')
  const notice = make('p', 'notice', `Review every page and image.${copy === 'tailor' ? ' Check the drawing and instructions for handwritten prices before sharing.' : ''} Print, download or share uses the same pages. For Canon PRINT, share/open the PDF, choose ${format === 'thermal' ? '4 × 6' : `A4 ${format}`}, Fit entire page, and print all pages.`)
  const action = make('button', '', 'Print')
  action.type = 'button'
  const download = make('button', '', 'Download PDF')
  download.type = 'button'
  const share = make('button', '', 'Share PDF (Canon app)')
  share.type = 'button'
  toolbar.append(notice, action, download)
  let canShareFiles = false
  try { canShareFiles = typeof view.navigator?.share === 'function' && typeof view.navigator.canShare === 'function' && view.navigator.canShare({ files: [new File([''], 'check.pdf', { type: 'application/pdf' })] }) } catch { canShareFiles = false }
  if (canShareFiles) toolbar.append(share)
  doc.body.append(toolbar)
  const money = (amount?: number) => amount === undefined || !Number.isFinite(amount) ? 'Unavailable' : `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
  const copyLabel = copy === 'tailor' ? 'TAILOR COPY' : copy === 'customer' ? 'CUSTOMER COPY' : 'POSHAKH COPY'
  const date = details?.orderDate ? new Date(`${details.orderDate}T12:00:00+05:30`) : null
  const dateLabel = date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' }) : 'Not saved'
  const sheets: HTMLElement[] = []
  let slipQr = ''
  try { slipQr = copy === 'tailor' && details?.slipCode ? tailorSlipQrSvg(details.slipCode) : '' } catch { slipQr = '' }
  function createSheet(continuation: boolean) {
    const sheet = make('section', `sheet${continuation ? ' continuation' : ''}`)
    const top = make('div', 'topline')
    const dateBox = make('div')
    dateBox.append(make('div', 'date-label', 'Order date'), make('div', 'date', dateLabel))
    const logo = make('img', 'logo')
    logo.src = logoUrl; logo.alt = 'Poshakh logo'
    top.append(dateBox)
    if (copy === 'tailor' && slipQr) {
      const slip = make('div', 'slip')
      const qr = make('img', 'slip-qr')
      qr.src = slipQr; qr.alt = 'Tailor slip QR code'
      slip.append(qr, make('div', 'label', 'Scan when returned'))
      top.append(slip)
    }
    top.append(logo)
    const header = make('header', 'header')
    const identity = make('p', 'customer', details?.customerName?.trim() || 'Customer not specified')
    identity.append(make('span', 'number', ` · ${details?.orderNumber || 'Order not saved'}`))
    header.append(make('h1', '', copyLabel), identity)
    sheet.append(top, header)
    doc.body.append(sheet); sheets.push(sheet)
    return sheet
  }
  const sheet = createSheet(false)
  if (copy !== 'tailor') {
    const amounts = make('div', 'amounts')
    const pending = details?.billTotalPending ? 'Quote pending' : details?.balanceDue !== undefined ? money(details.balanceDue) : details?.billTotal !== undefined && details.paid !== undefined ? money(Math.max(0, Math.round((details.billTotal - details.paid) * 100) / 100)) : 'Unavailable'
    for (const [label, value] of [['Bill total', details?.billTotalPending ? 'Quote pending' : money(details?.billTotal)], ['Paid', money(details?.paid)], ['Pending', pending]]) {
      const box = make('div', 'amount')
      box.append(make('div', 'label', label), make('strong', '', value)); amounts.append(box)
    }
    sheet.append(amounts)
  }
  const workspace = make('div', 'workspace')
  const drawing = make('div', 'panel drawing')
  const drawingHeading = make('div', 'panel-heading label')
  drawingHeading.append(make('span', '', 'Design & drawing'), make('span', '', details?.type || 'Garment'))
  const canvas = make('div', 'canvas')
  const printedPage = page.cloneNode(true) as SVGSVGElement
  printedPage.removeAttribute('style')
  printedPage.querySelectorAll('[data-editor-selection]').forEach(item => item.remove())
  printedPage.querySelectorAll('image').forEach(item => {
    const href = item.getAttribute('href') || item.getAttribute('xlink:href')
    if (href && !href.startsWith('data:')) item.setAttribute('href', absoluteUrl(href))
  })
  canvas.append(printedPage); drawing.append(drawingHeading, canvas)
  const info = make('aside', 'panel details')
  info.append(make('div', 'label', copy === 'tailor' ? 'Work details' : 'Garment details'))
  const due = details?.dueDate ? new Date(`${details.dueDate}T12:00:00+05:30`) : null
  const facts: [string, string][] = [
    ['Garment', `${details?.type || 'Garment'}${details?.quantity && details.quantity > 1 ? ` × ${details.quantity}` : ''}`],
    ...(due && !Number.isNaN(due.getTime()) ? [['Due', due.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })] as [string, string]] : []),
    ...(details?.fabric?.trim() ? [['Fabric', details.fabric.trim()] as [string, string]] : []),
    ...(details?.addons?.length ? [['Add-ons', details.addons.join(', ')] as [string, string]] : []),
    ...(details?.takenBy?.trim() ? [['Order taken by', details.takenBy.trim()] as [string, string]] : []),
  ]
  const factList = make('dl', 'facts')
  for (const [label, value] of facts) factList.append(make('dt', '', label), make('dd', '', value))
  info.append(factList)
  // Every attached photo prints: sample, design, measurement sheet and fabric.
  // (Design photos were never passed in and measurement sheets were filtered out.)
  const referenceGroups: { heading: string; list: DrawingReference[] }[] = [
    { heading: 'Customer sample · match this', list: references.filter(reference => reference.kind === 'sample') },
    { heading: 'Design reference', list: references.filter(reference => reference.kind === 'design') },
    { heading: 'Measurement sheet', list: references.filter(reference => reference.kind === 'measurement') },
    { heading: 'Fabric reference', list: references.filter(reference => !reference.kind || reference.kind === 'fabric') },
  ].filter(group => group.list.length)
  const photoContainers: HTMLElement[] = []
  const buildReferenceGroups = (photo: HTMLElement, groups = referenceGroups) => {
    for (const group of groups) {
      const container = make('div', 'fabrics')
      photoContainers.push(container)
      for (const reference of group.list) {
        const figure = make('figure'), img = make('img')
        img.alt = reference.label
        img.src = absoluteUrl(reference.src); figure.append(img, make('figcaption', '', reference.label)); container.append(figure)
      }
      photo.append(make('h2', '', group.heading), container)
    }
  }
  const photoRefs = referenceGroups.reduce((total, group) => total + group.list.length, 0)
  const handwritten = Boolean(book.strokes.length || book.texts?.length)
  const typedInstructions = details?.instructions?.trim()
  const instructionText = typedInstructions
    ? handwritten ? `${typedInstructions}\nAlso follow the handwritten notes on the drawing above.` : typedInstructions
    : handwritten ? 'See handwritten instructions on the drawing above.' : 'None'
  const instructionParagraph = make('p', 'instructions', instructionText)
  const instructions = [make('h2', '', 'Garment instructions'), instructionParagraph]
  const work = make('div', 'work'), text = make('div', 'work-text'), photo = make('div', 'work-photo')
  factList.remove(); text.append(factList)
  if (copy !== 'tailor') text.append(make('h2', '', 'Garment charges'), make('p', '', money(details?.garmentCharge)))
  buildReferenceGroups(photo)
  work.append(text, photo); info.append(work)
  for (const placed of book.images) {
    const image = make('img')
    image.src = absoluteUrl(placed.src); image.alt = ''; image.hidden = true
    info.append(image)
  }
  workspace.append(drawing, info); sheet.append(workspace)
  const instructionBand = make('section', 'instruction-band')
  instructionBand.append(...instructions)
  sheet.append(instructionBand)
  function measurements(target: HTMLElement, continued: boolean, pairs = 2, density = '') {
    const section = make('section', ['measurements', density, pairs === 3 ? 'pairs-3' : ''].filter(Boolean).join(' '))
    const heading = make('div', 'measurement-heading')
    heading.append(make('h2', '', continued ? 'Measurements · continued' : 'Measurements'), make('span', '', `${details?.unit || 'Units not recorded'} · ${details?.confirmed ? 'Staff confirmed' : 'Not confirmed'}`))
    const table = make('table'), head = make('thead'), tr = make('tr'), body = make('tbody')
    for (let column = 0; column < pairs; column++) tr.append(make('th', '', 'Measurement'), make('th', '', 'Value'))
    head.append(tr); table.append(head, body); section.append(heading, table); target.append(section)
    return { section, body }
  }
  const footerLabels: { node: HTMLElement; label: string }[] = []
  function footer(target: HTMLElement, label: string) {
    const foot = make('footer')
    const node = make('span', '', label)
    footerLabels.push({ node, label })
    foot.append(node, make('span', '', 'POSHAKH'))
    target.append(foot)
  }
  const overflows = (item: HTMLElement) => item.scrollHeight > item.clientHeight + 1 || item.scrollWidth > item.clientWidth + 1
  footer(sheet, copy === 'tailor' ? 'DESIGN & WORK DETAILS' : 'DESIGN & MEASUREMENT SHEET')
  // Reference photos are capped so facts + instructions stay visible on page 1
  // (an 80mm photo pushed them to the bottom / off the panel on iOS).
  if (photoRefs) {
    const sizes = format === 'thermal' ? [24, 20, 16, 12, 10] : format === 'portrait' ? [52, 44, 36, 28, 20] : [42, 36, 30, 24, 18, 14]
    for (const size of sizes) {
      for (const container of photoContainers) container.style.setProperty('--fabric-h', `${photoRefs > 1 ? Math.round(size * 0.75) : size}mm`)
      if (!overflows(info)) break
    }
  }
  // If work details still do not fit, repeat them in full on continuation
  // page(s) instead of clipping them or blocking printing altogether.
  let detailsContinued = false
  if (overflows(info) || overflows(instructionBand)) {
    detailsContinued = true
    instructionParagraph.textContent = 'See Garment instructions on the next page.'
    const addDetailSheet = () => {
      const detailSheet = createSheet(true)
      detailSheet.className += ' detail-continuation'
      const panel = make('aside', 'panel details')
      panel.append(make('div', 'label', copy === 'tailor' ? 'Work details · continued' : 'Garment details · continued'))
      detailSheet.append(panel)
      footer(detailSheet, 'WORK DETAILS · CONTINUED')
      return panel
    }
    const continuationText = instructionText
    const chunkSize = format === 'thermal' ? 420 : format === 'portrait' ? 1100 : 800
    const chunks: string[] = []
    for (const line of continuationText.split('\n')) {
      let rest = line
      while (rest.length > chunkSize) {
        const cut = Math.max(rest.lastIndexOf(' ', chunkSize), Math.floor(chunkSize * 0.6))
        chunks.push(rest.slice(0, cut).trim())
        rest = rest.slice(cut).trim()
      }
      if (chunks.length && chunks[chunks.length - 1].length + rest.length + 1 <= chunkSize) chunks[chunks.length - 1] += `\n${rest}`
      else chunks.push(rest)
    }
    if (!chunks.length) chunks.push('None')
    chunks.forEach((chunk, index) => {
      const panel = addDetailSheet()
      if (index === 0) {
        const list = make('dl', 'facts')
        for (const [label, value] of facts) list.append(make('dt', '', label), make('dd', '', value))
        panel.append(list)
      }
      panel.append(make('h2', '', index === 0 ? 'Garment instructions' : 'Garment instructions · continued'), make('p', 'instructions', chunk))
      if (copy !== 'tailor' && index === 0) panel.append(make('h2', '', 'Garment charges'), make('p', '', money(details?.garmentCharge)))
    })
    const perPage = format === 'thermal' ? 2 : 4
    for (const group of referenceGroups) {
      for (let index = 0; index < group.list.length; index += perPage) {
        const panel = addDetailSheet()
        const photo = make('div', 'work-photo')
        buildReferenceGroups(photo, [{ heading: group.heading, list: group.list.slice(index, index + perPage) }])
        for (const container of photoContainers) container.style.setProperty('--fabric-h', format === 'thermal' ? '28mm' : '62mm')
        panel.append(photo)
      }
    }
  }
  const measurementEntries = Object.entries(details?.measurements || {}).filter(([, value]) => value.trim())
  const entries = copy === 'tailor'
    ? orderedTailorMeasurements(Object.fromEntries(measurementEntries))
    : measurementEntries
  // Column-major: sequence runs DOWN the left column, then down the right
  // (1-6 left, 7-12 right for twelve measurements), not across rows.
  const fill = (body: HTMLElement, pairs: number, chunk: [string, string][] = entries) => {
    if (!chunk.length) {
      const row = make('tr'), cell = make('td', '', 'No measurements entered')
      cell.colSpan = pairs * 2; row.append(cell); body.append(row)
      return
    }
    const rows = Math.ceil(chunk.length / pairs)
    for (let rowIndex = 0; rowIndex < rows; rowIndex++) {
      const row = make('tr')
      for (let column = 0; column < pairs; column++) {
        const entry = chunk[column * rows + rowIndex]
        row.append(make('td', '', entry?.[0] || ''), make('td', 'value', entry?.[1] || ''))
      }
      body.append(row)
    }
  }
  if (copy === 'tailor') {
    // Tighten spacing first; if measurements still do not fit one page,
    // continue on further measurement pages instead of blocking printing.
    let start = 0
    do {
      const measurementPage = createSheet(true)
      measurementPage.className += ' measurement-page'
      const remaining = entries.slice(start)
      let taken = 0
      for (const density of ['', 'compact', 'tight']) {
        const attempt = measurements(measurementPage, start > 0, 2, density)
        fill(attempt.body, 2, remaining)
        if (!overflows(attempt.section) || density === 'tight' && remaining.length <= 2) { taken = remaining.length; break }
        attempt.section.remove()
        if (density === 'tight') {
          let count = remaining.length - (remaining.length % 2 || 2)
          while (count > 2) {
            const pageAttempt = measurements(measurementPage, start > 0, 2, 'tight')
            fill(pageAttempt.body, 2, remaining.slice(0, count))
            if (!overflows(pageAttempt.section)) { taken = count; break }
            pageAttempt.section.remove()
            count -= 2
          }
          if (!taken) {
            const last = measurements(measurementPage, start > 0, 2, 'tight')
            fill(last.body, 2, remaining.slice(0, Math.min(2, remaining.length)))
            taken = Math.min(2, remaining.length)
          }
        }
      }
      footer(measurementPage, start > 0 ? 'MEASUREMENTS · CONTINUED' : 'MEASUREMENTS')
      start += taken || remaining.length
    } while (start < entries.length)
  } else {
    let table = measurements(sheet, false)
    for (let index = 0; index < entries.length; index += 2) {
      const row = make('tr')
      for (const entry of [entries[index], entries[index + 1]]) {
        row.append(make('td', '', entry?.[0] || ''), make('td', 'value', entry?.[1] || ''))
      }
      table.body.append(row)
      if (overflows(table.section) && index > 0) {
        row.remove()
        const next = createSheet(true)
        table = measurements(next, true)
        footer(next, 'MEASUREMENTS · CONTINUED')
        table.body.append(row)
      }
    }
    if (!entries.length) fill(table.body, 2)
  }
  footerLabels.forEach(({ node, label }, index) => { node.textContent = `${label} · PAGE ${index + 1} OF ${footerLabels.length}` })
  const printable = () => {
    const images = Array.from(doc.images)
    if (images.some(img => !img.complete)) { notice.textContent = 'Wait for all images to load before printing.'; return false }
    // A broken reference image must not stop the whole copy printing:
    // show a labelled placeholder in its place and warn instead.
    let broken = 0
    for (const img of images) {
      if (img.naturalWidth !== 0) continue
      const parent = (img as unknown as { parent?: HTMLElement }).parent || img.parentNode as HTMLElement | null
      if ((img as HTMLImageElement).hidden || !parent) { img.remove(); continue }
      const placeholder = make('div', 'missing-image', `Image could not load: ${img.alt || 'reference image'}`)
      const siblings = (parent as unknown as { children?: HTMLElement[] }).children
      if (Array.isArray(siblings)) siblings.splice(siblings.indexOf(img as unknown as HTMLElement), 1, placeholder)
      else { parent.insertBefore(placeholder, img); img.remove() }
      broken++
    }
    if (broken) notice.textContent = `${broken} image(s) could not load and are shown as labelled placeholders. Everything else will print.`
    const sheetOverflow = sheets.some((item, index) => !(detailsContinued && index === 0) && overflows(item))
    if ((!detailsContinued && (overflows(info) || overflows(instructionBand))) || sheetOverflow) {
      notice.textContent = 'The drawing details do not fit. Shorten the instructions or reduce fabric references before printing.'
      return false
    }
    return true
  }
  const [pageWidth, pageHeight] = format === 'thermal' ? [288, 432] : format === 'portrait' ? [595.28, 841.89] : [841.89, 595.28]
  const backgroundColor = copy === 'tailor' && format === 'thermal' ? '#ffffff' : '#fffefa'
  // Download/share render the same sheets to PDF; Print uses native printing (see below).
  let rendered: Promise<string[]> | null = null
  let pdfFile: Promise<File> | null = null
  let readyFile: File | null = null
  async function prepare<T>(work: Promise<T>): Promise<T> {
    let timer = 0
    const timeout = new Promise<never>((_, reject) => {
      timer = view.setTimeout(() => reject(new Error('Preparation timed out. Please try again.')), 30000)
    })
    try { return await Promise.race([work, timeout]) }
    finally { view.clearTimeout(timer) }
  }
  const renderPages = () => rendered ||= prepare((async () => {
    if (options.renderSheet) return Promise.all(sheets.map(options.renderSheet))
    // toJpeg waits for an animation frame in the opener, which can be suspended behind this window.
    const { toSvg } = await import('html-to-image')
    const assets = new Map<string, Promise<string>>()
    function inlineImage(src: string): Promise<string> {
      if (src.startsWith('data:')) return Promise.resolve(src)
      const url = new URL(src, doc.baseURI).href
      let asset = assets.get(url)
      if (!asset) {
        asset = (async () => {
          const fetcher = view.opener && !view.opener.closed ? view.opener.fetch.bind(view.opener) : view.fetch.bind(view)
          const response = await fetcher(url, { credentials: 'include' })
          if (!response.ok) throw new Error(`Could not load a print image (HTTP ${response.status}).`)
          const blob = await response.blob()
          return new Promise<string>((resolve, reject) => {
            const reader = new (doc.defaultView ?? window).FileReader()
            reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Could not read a print image.'))
            reader.onerror = () => reject(new Error('Could not read a print image.'))
            reader.readAsDataURL(blob)
          })
        })()
        assets.set(url, asset)
      }
      return asset
    }
    const pages: string[] = []
    const canvas = make('canvas')
    for (const item of sheets) {
      // Avoid waiting for load events on detached HTML/SVG image clones in WebKit.
      const htmlImages = Array.from(item.querySelectorAll('img'))
      const svgImages = Array.from(item.querySelectorAll<SVGImageElement>('svg image'))
      const [htmlSources, svgSources] = await Promise.all([
        Promise.all(htmlImages.map(image => inlineImage(image.src))),
        Promise.all(svgImages.map(image => inlineImage(image.href.baseVal))),
      ])
      htmlImages.forEach((image, index) => { if (image.src !== htmlSources[index]) image.src = htmlSources[index] })
      svgImages.forEach((image, index) => { if (image.href.baseVal !== svgSources[index]) image.setAttribute('href', svgSources[index]) })
      const image = make('img')
      image.src = await toSvg(item, { skipFonts: true, style: { margin: '0', boxShadow: 'none' } })
      await image.decode()
      // Cap the render scale: oversized canvases come back blank on iOS Safari.
      const scale = Math.min(2, 2400 / Math.max(image.naturalWidth, image.naturalHeight, 1))
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Cannot draw the print page on this device.')
      context.fillStyle = backgroundColor
      context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      const jpeg = canvas.toDataURL('image/jpeg', 0.92)
      if (!jpeg.startsWith('data:image/jpeg;')) throw new Error('Could not render the print page.')
      pages.push(jpeg)
    }
    canvas.width = canvas.height = 0
    return pages
  })()).catch(failure => { rendered = null; throw failure })
  const buildPdf = () => pdfFile ||= prepare((async () => {
    const [pages, { PDFDocument }] = await Promise.all([renderPages(), import('pdf-lib')])
    const pdf = await PDFDocument.create()
    pdf.setTitle(doc.title)
    for (const src of pages) {
      const image = await pdf.embedJpg(src)
      pdf.addPage([pageWidth, pageHeight]).drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight })
    }
    return new File([new Uint8Array(await pdf.save())], `${doc.title}.pdf`, { type: 'application/pdf' })
  })()).then(file => { readyFile = file; return file }, failure => { pdfFile = null; throw failure })
  const busy = async (button: HTMLButtonElement, label: string, run: () => Promise<void>) => {
    if (button.disabled || !printable()) return
    const idle = button.textContent || ''
    button.disabled = true
    button.textContent = label
    try { await run() }
    catch (failure) { notice.textContent = failure instanceof Error ? `Could not prepare the copy: ${failure.message}` : 'Could not prepare the copy.' }
    finally { button.disabled = false; button.textContent = idle }
  }
  action.onclick = () => busy(action, 'Preparing print…', async () => {
    // Print the sheets directly. The previous rendered-image pages were
    // exact A4 size, so iOS AirPrint margins split every sheet into a
    // content page plus a near-blank footer page (4 pages for 2 sheets),
    // and the scrollable details panel printed clipped. Print CSS now
    // sizes each sheet to the actual printable page.
    let host: Window | null = null
    try { host = view.opener && !view.opener.closed ? view.opener : view.parent !== view ? view.parent : null } catch { host = null }
    let hostTitle: string | null = null
    try { if (host) { hostTitle = host.document.title; host.document.title = doc.title } } catch { hostTitle = null }
    const restore = () => { try { if (host && hostTitle !== null) host.document.title = hostTitle } catch { /* cross-origin */ } }
    view.addEventListener('afterprint', restore, { once: true })
    view.print()
    view.setTimeout(restore, 1000)
  })
  download.onclick = () => busy(download, 'Preparing PDF…', async () => {
    const file = await buildPdf()
    const link = doc.createElement('a')
    link.href = URL.createObjectURL(file)
    link.download = file.name
    doc.body.appendChild(link)
    link.click()
    link.remove()
    view.setTimeout(() => URL.revokeObjectURL(link.href), 60_000)
    notice.textContent = `Downloaded ${file.name}. Open it in Files or the Canon app to print.`
  })
  share.onclick = () => busy(share, 'Preparing PDF…', async () => {
    if (!readyFile) {
      await buildPdf()
      notice.textContent = 'PDF is ready. Tap Share PDF again. If Canon PRINT is not listed, tap Download PDF, open it in Files, then Share/Open in Canon PRINT.'
      return
    }
    try { await view.navigator.share({ files: [readyFile], title: doc.title }) }
    catch (failure) {
      if (failure instanceof (doc.defaultView ?? window).DOMException && failure.name === 'AbortError') return
      throw failure
    }
  })
}
