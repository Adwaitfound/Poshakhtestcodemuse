import { A4_RATIO, type MeasurementBook } from './measurement-book'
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
  'upper arm',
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
    .toolbar { position: sticky; top: 0; z-index: 1000; background: #102e23; color: #fff; padding: 12px; color: #173c2c; max-width: 900px; margin: auto }
    button { padding: 10px 16px; margin-right: 8px; font-weight: 700 } .close-view { float: right; background: #fff; color: #102e23; border: 0; border-radius: 8px; font-size: 15px }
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
  const notice = make('p', 'notice', `Review every page and image.${copy === 'tailor' ? ' Check the drawing and instructions for handwritten prices before sharing.' : ''} Print, download or share uses the same pages. For Canon PRINT, tap Open PDF for Canon PRINT, then in Safari tap Share and choose PRINT (tap More/Edit Actions to enable PRINT if it is hidden); if PRINT still does not appear, Save to Files and open it from Canon PRINT > Document Print. Choose ${format === 'thermal' ? '4 × 6' : `A4 ${format}`}, Fit entire page, and print all pages.`)
  const action = make('button', '', 'Print')
  action.type = 'button'
  const download = make('button', '', 'Download PDF')
  download.type = 'button'
  const share = make('button', '', 'Share PDF')
  share.type = 'button'
  const openPdf = make('button', '', 'Open PDF for Canon PRINT')
  openPdf.type = 'button'
  const closeView = make('button', 'close-view', '✕ Close / Back')
  closeView.type = 'button'
  closeView.setAttribute?.('aria-label', 'Close print preview and return to the app')
  closeView.onclick = () => { try { view.close() } catch { /* ignore */ } if (!view.closed) notice.textContent = 'Use the browser back button or close this tab to return to the app. Your bill and drafts are unchanged.' }
  toolbar.append(closeView, notice, action, download, openPdf)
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
  // Native-text PDF: the previous raster path drew each sheet through an SVG
  // foreignObject (html-to-image toSvg, fonts skipped). On iOS Safari that
  // renders embedded images but drops the HTML text, so Canon received
  // photos with no instructions. Drawing text with pdf-lib guarantees the
  // instructions/work details/measurements are visible and selectable.
  const buildNativePdf = () => buildNativeCopyPdf({ copy, format, details, book, references, logoUrl, title: doc.title, printedPage, doc, view })
  const buildPdf = () => pdfFile ||= prepare((async () => {
    if (options.renderSheet) {
      const [pages, { PDFDocument }] = await Promise.all([renderPages(), import('pdf-lib')])
      const pdf = await PDFDocument.create()
      pdf.setTitle(doc.title)
      for (const src of pages) {
        const image = await pdf.embedJpg(src)
        pdf.addPage([pageWidth, pageHeight]).drawImage(image, { x: 0, y: 0, width: pageWidth, height: pageHeight })
      }
      return new File([new Uint8Array(await pdf.save())], `${doc.title}.pdf`, { type: 'application/pdf' })
    }
    return buildNativePdf()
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
  openPdf.onclick = () => busy(openPdf, 'Preparing PDF…', async () => {
    const file = await buildPdf()
    const url = URL.createObjectURL(file)
    const opened = view.open(url, '_blank')
    if (!opened) { view.location.href = url }
    notice.textContent = 'PDF opened in Safari. Tap Share, then PRINT for Canon PRINT (More/Edit Actions to enable PRINT if hidden). If PRINT does not appear, Save to Files, then Canon PRINT > Document Print > browse to the PDF. Choose A4 landscape, Fit entire page, print all pages.'
    view.setTimeout(() => URL.revokeObjectURL(url), 300_000)
  })
  share.onclick = () => busy(share, 'Preparing PDF…', async () => {
    if (!readyFile) {
      await buildPdf()
      notice.textContent = 'PDF is ready. Tap Share PDF again, or Open PDF for Canon PRINT. In Safari tap Share and choose PRINT (More/Edit Actions to enable PRINT if hidden). If PRINT still does not appear, Save to Files, then Canon PRINT > Document Print > browse to the PDF.'
      return
    }
    try { await view.navigator.share({ files: [readyFile], title: doc.title }) }
    catch (failure) {
      if (failure instanceof (doc.defaultView ?? window).DOMException && failure.name === 'AbortError') return
      throw failure
    }
  })
}

type NativeCopyContext = {
  copy: DrawingCopy; format: DrawingPrintFormat; details?: DrawingSheetDetails; book: MeasurementBook
  references: DrawingReference[]; logoUrl: string; title: string
  printedPage?: SVGSVGElement | null; doc: Document; view: Window
}
async function buildNativeCopyPdf(ctx: NativeCopyContext): Promise<File> {
    const { copy, format, details, book, references, logoUrl, title, printedPage, doc, view } = ctx
    const make = <K extends keyof HTMLElementTagNameMap>(tag: K, className = '', text?: string) => {
      const node = doc.createElement(tag)
      if (className) node.className = className
      if (text !== undefined) node.textContent = text
      return node
    }
    const absoluteUrl = (src: string) => {
      if (/^(data:|blob:|https?:)/i.test(src)) return src
      for (const base of [logoUrl, view.opener?.location?.href, view.location?.href]) {
        try { if (base) return new URL(src, base).href } catch { /* try next base */ }
      }
      return src
    }
    const inlineAssets = new Map<string, Promise<string>>()
    function inlineImageForPdf(src: string): Promise<string> {
      if (src.startsWith('data:')) return Promise.resolve(src)
      const url = new URL(src, doc.baseURI || view.location.href).href
      let asset = inlineAssets.get(url)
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
        inlineAssets.set(url, asset)
      }
      return asset
    }
    const money = (amount?: number) => amount === undefined || !Number.isFinite(amount) ? 'Unavailable' : `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
    const copyLabel = copy === 'tailor' ? 'TAILOR COPY' : copy === 'customer' ? 'CUSTOMER COPY' : 'POSHAKH COPY'
    const orderDate = details?.orderDate ? new Date(`${details.orderDate}T12:00:00+05:30`) : null
    const dateLabel = orderDate && !Number.isNaN(orderDate.getTime()) ? orderDate.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' }) : 'Not saved'
    let slipQr = ''
    try { slipQr = copy === 'tailor' && details?.slipCode ? tailorSlipQrSvg(details.slipCode) : '' } catch { slipQr = '' }
    const dueDate = details?.dueDate ? new Date(`${details.dueDate}T12:00:00+05:30`) : null
    const facts: [string, string][] = [
      ['Garment', `${details?.type || 'Garment'}${details?.quantity && details.quantity > 1 ? ` × ${details.quantity}` : ''}`],
      ...(dueDate && !Number.isNaN(dueDate.getTime()) ? [['Due', dueDate.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })] as [string, string]] : []),
      ...(details?.fabric?.trim() ? [['Fabric', details.fabric.trim()] as [string, string]] : []),
      ...(details?.addons?.length ? [['Add-ons', details.addons.join(', ')] as [string, string]] : []),
      ...(details?.takenBy?.trim() ? [['Order taken by', details.takenBy.trim()] as [string, string]] : []),
    ]
    const referenceGroups: { heading: string; list: DrawingReference[] }[] = [
      { heading: 'Customer sample · match this', list: references.filter(reference => reference.kind === 'sample') },
      { heading: 'Design reference', list: references.filter(reference => reference.kind === 'design') },
      { heading: 'Measurement sheet', list: references.filter(reference => reference.kind === 'measurement') },
      { heading: 'Fabric reference', list: references.filter(reference => !reference.kind || reference.kind === 'fabric') },
    ].filter(group => group.list.length)
    const handwritten = Boolean(book.strokes.length || book.texts?.length)
    const typedInstructions = details?.instructions?.trim()
    const instructionText = typedInstructions
      ? handwritten ? `${typedInstructions}\nAlso follow the handwritten notes on the drawing above.` : typedInstructions
      : handwritten ? 'See handwritten instructions on the drawing above.' : 'None'
    const measurementEntries = Object.entries(details?.measurements || {}).filter(([, value]) => value.trim())
    const entries = copy === 'tailor' ? orderedTailorMeasurements(Object.fromEntries(measurementEntries)) : measurementEntries
    const [pageWidth, pageHeight] = format === 'thermal' ? [288, 432] : format === 'portrait' ? [595.28, 841.89] : [841.89, 595.28]

    const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib')
    const pdf = await PDFDocument.create()
    pdf.setTitle(title)
    const font = await pdf.embedFont(StandardFonts.Helvetica)
    const bold = await pdf.embedFont(StandardFonts.HelveticaBold)
    const ink = rgb(0.09, 0.24, 0.17), muted = rgb(0.41, 0.51, 0.45), line = rgb(0.19, 0.37, 0.27), pale = rgb(0.93, 0.96, 0.91)
    const clean = (value: string) => value.replace(/₹/g, 'Rs. ').replace(/[‘’]/g, "'").replace(/[“”]/g, '"').replace(/[–—]/g, '-').replace(/…/g, '...').split('').map(ch => ch === '\n' || ch.charCodeAt(0) <= 255 ? ch : '?').join('')
    const wrap = (value: string, f: typeof font, size: number, maxWidth: number): string[] => {
      const out: string[] = []
      for (const raw of clean(value).split('\n')) {
        let current = ''
        for (const word of raw.split(/\s+/).filter(Boolean)) {
          let piece = word
          while (f.widthOfTextAtSize(piece, size) > maxWidth && piece.length > 1) {
            let cut = piece.length - 1
            while (cut > 1 && f.widthOfTextAtSize(piece.slice(0, cut), size) > maxWidth) cut--
            if (current) { out.push(current); current = '' }
            out.push(piece.slice(0, cut)); piece = piece.slice(cut)
          }
          const next = current ? `${current} ${piece}` : piece
          if (f.widthOfTextAtSize(next, size) <= maxWidth) current = next
          else { if (current) out.push(current); current = piece }
        }
        out.push(current)
      }
      return out
    }
    type Page = ReturnType<typeof pdf.addPage>
    const footerLabelsPdf: string[] = []
    const margin = format === 'thermal' ? 14 : 36
    const contentW = pageWidth - margin * 2
    const text = (page: Page, value: string, x: number, yTop: number, size: number, f: typeof font = font, color = ink) => {
      page.drawText(clean(value), { x, y: pageHeight - yTop - size, size, font: f, color })
    }
    const centered = (page: Page, value: string, yTop: number, size: number, f: typeof font = bold) => {
      const valueClean = clean(value)
      text(page, valueClean, Math.max(margin, (pageWidth - f.widthOfTextAtSize(valueClean, size)) / 2), yTop, size, f)
    }
    const embedCache = new Map<string, Promise<unknown>>()
    const dataUrlBytes = (dataUrl: string) => {
      const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1)
      const binary = (doc.defaultView ?? window).atob(base64)
      const bytes = new Uint8Array(binary.length)
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i)
      return bytes
    }
    const toJpegDataUrl = async (src: string): Promise<string> => {
      const image = make('img')
      image.src = src
      await image.decode()
      const scale = Math.min(1, 1600 / Math.max(image.naturalWidth, image.naturalHeight, 1))
      const canvas = make('canvas')
      canvas.width = Math.max(1, Math.round(image.naturalWidth * scale))
      canvas.height = Math.max(1, Math.round(image.naturalHeight * scale))
      const context = canvas.getContext('2d')
      if (!context) throw new Error('Cannot draw image')
      context.fillStyle = '#ffffff'; context.fillRect(0, 0, canvas.width, canvas.height)
      context.drawImage(image, 0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/jpeg', 0.9)
    }
    const embedSrc = (src: string) => {
      let cached = embedCache.get(src)
      if (!cached) {
        cached = (async () => {
          const dataUrl = src.startsWith('data:') ? src : await inlineImageForPdf(absoluteUrl(src))
          if (/^data:image\/jpe?g/i.test(dataUrl)) return pdf.embedJpg(dataUrlBytes(dataUrl))
          if (/^data:image\/png/i.test(dataUrl)) return pdf.embedPng(dataUrlBytes(dataUrl))
          return pdf.embedJpg(dataUrlBytes(await toJpegDataUrl(dataUrl)))
        })().catch(() => null)
        embedCache.set(src, cached)
      }
      return cached as Promise<{ width: number; height: number } | null>
    }
    const drawImageFit = async (page: Page, src: string, x: number, yTop: number, w: number, h: number, label: string) => {
      const embedded = await embedSrc(src) as { width: number; height: number } | null
      page.drawRectangle({ x, y: pageHeight - yTop - h, width: w, height: h, borderColor: line, borderWidth: 0.7, color: rgb(1, 1, 1) })
      if (!embedded) { wrap(`Image could not load: ${label}`, font, 8, w - 8).slice(0, 3).forEach((row, i) => text(page, row, x + 4, yTop + 6 + i * 10, 8, font, muted)); return }
      const scale = Math.min(w / embedded.width, h / embedded.height)
      const dw = embedded.width * scale, dh = embedded.height * scale
      page.drawImage(embedded as never, { x: x + (w - dw) / 2, y: pageHeight - yTop - h + (h - dh) / 2, width: dw, height: dh })
    }
    const header = async (page: Page, footerLabel: string) => {
      footerLabelsPdf.push(footerLabel)
      text(page, 'ORDER DATE', margin, margin, 7, bold, muted)
      text(page, dateLabel, margin, margin + 10, 10, bold)
      await drawImageFit(page, logoUrl, pageWidth - margin - 105, margin - 6, 105, 40, 'Poshakh logo')
      if (copy === 'tailor' && slipQr) {
        await drawImageFit(page, slipQr, pageWidth - margin - 170, margin - 6, 42, 42, 'Tailor slip QR')
        text(page, 'SCAN WHEN', pageWidth - margin - 124, margin + 4, 6.5, bold, muted)
        text(page, 'RETURNED', pageWidth - margin - 124, margin + 13, 6.5, bold, muted)
      }
      page.drawLine({ start: { x: margin, y: pageHeight - margin - 38 }, end: { x: pageWidth - margin, y: pageHeight - margin - 38 }, thickness: 1.1, color: line })
      centered(page, copyLabel, margin + 46, format === 'thermal' ? 17 : 24)
      centered(page, `${details?.customerName?.trim() || 'Customer not specified'} - ${details?.orderNumber || 'Order not saved'}`, margin + (format === 'thermal' ? 70 : 78), format === 'thermal' ? 10 : 14)
      return margin + (format === 'thermal' ? 88 : 102)
    }
    // Page 1: drawing + work details + references + instruction band.
    const first = pdf.addPage([pageWidth, pageHeight])
    let y = await header(first, copy === 'tailor' ? 'DESIGN & WORK DETAILS' : 'DESIGN & MEASUREMENT SHEET')
    if (copy !== 'tailor') {
      const pending = details?.billTotalPending ? 'Quote pending' : details?.balanceDue !== undefined ? money(details.balanceDue) : details?.billTotal !== undefined && details.paid !== undefined ? money(Math.max(0, Math.round((details.billTotal - details.paid) * 100) / 100)) : 'Unavailable'
      centered(first, `Bill total ${details?.billTotalPending ? 'Quote pending' : money(details?.billTotal)}   Paid ${money(details?.paid)}   Pending ${pending}   Garment charges ${money(details?.garmentCharge)}`, y, 10, bold)
      y += 18
    }
    const landscape = format === 'landscape'
    const instructionReserve = landscape ? 118 : 132
    const mainH = Math.max(120, pageHeight - y - instructionReserve - margin - 16)
    const drawingW = landscape ? contentW * 0.58 : contentW
    const sideX = landscape ? margin + drawingW + 14 : margin
    const sideW = landscape ? contentW - drawingW - 14 : contentW
    text(first, `DESIGN & DRAWING - ${details?.type || 'Garment'}`, margin, y, 8, bold, muted)
    const drawingTop = y + 14
    const drawingH = landscape ? mainH - 14 : Math.min(mainH * 0.52, 250)
    // Rasterise only the drawing SVG (strokes/placed photos); all page text is native.
    let drawingSrc = ''
    try {
      let svgText = ''
      if (printedPage) {
        const clone = printedPage.cloneNode(true) as SVGSVGElement
        const svgImages = Array.from(clone.querySelectorAll<SVGImageElement>('image'))
        const sources = await Promise.all(svgImages.map(image => inlineImageForPdf(absoluteUrl(image.href.baseVal)).catch(() => image.href.baseVal)))
        svgImages.forEach((image, index) => image.setAttribute('href', sources[index]))
        clone.setAttribute('width', '1414'); clone.setAttribute('height', '1000')
        svgText = new (doc.defaultView ?? window).XMLSerializer().serializeToString(clone)
      } else {
        const esc = (value: string) => value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
        const placed = await Promise.all((book.images || []).map(async item => ({ item, src: await inlineImageForPdf(absoluteUrl(item.src)).catch(() => '') })))
        svgText = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${1000 * A4_RATIO} 1000" width="1414" height="1000"><rect width="${1000 * A4_RATIO}" height="1000" fill="#ffffff"/>`
          + (book.background === 'lined' ? Array.from({ length: 19 }, (_, i) => `<line x1="0" x2="${1000 * A4_RATIO}" y1="${(i + 1) * 50}" y2="${(i + 1) * 50}" stroke="#cbd5e1"/>`).join('') : '')
          + placed.filter(({ src }) => src).map(({ item, src }) => `<image href="${src}" x="${item.x * A4_RATIO}" y="${item.y}" width="${item.width * A4_RATIO}" height="${item.height}" preserveAspectRatio="xMidYMid meet"/>`).join('')
          + (book.strokes || []).map(stroke => stroke.points.length === 1
            ? `<circle cx="${stroke.points[0][0] * A4_RATIO}" cy="${stroke.points[0][1]}" r="${stroke.width / 2}" fill="${esc(stroke.color)}"/>`
            : `<polyline points="${stroke.points.map(([x, y]) => `${x * A4_RATIO},${y}`).join(' ')}" fill="none" stroke="${esc(stroke.color)}" stroke-width="${stroke.width}" stroke-linecap="round" stroke-linejoin="round"/>`).join('')
          + (book.texts || []).map(item => `<text x="${item.x * A4_RATIO}" y="${item.y}" font-size="${item.size}" font-family="sans-serif" fill="${esc(item.color)}">${esc(item.text)}</text>`).join('')
          + '</svg>'
      }
      drawingSrc = await toJpegDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgText)}`)
    } catch { drawingSrc = '' }
    if (drawingSrc) await drawImageFit(first, drawingSrc, margin, drawingTop, drawingW, drawingH, 'Design drawing')
    else { first.drawRectangle({ x: margin, y: pageHeight - drawingTop - drawingH, width: drawingW, height: drawingH, borderColor: line, borderWidth: 0.7 }); text(first, 'Drawing could not be rendered - see app drawing.', margin + 8, drawingTop + 10, 10, bold) }
    let sideY = landscape ? y : drawingTop + drawingH + 12
    text(first, copy === 'tailor' ? 'WORK DETAILS' : 'GARMENT DETAILS', sideX, sideY, 8, bold, muted); sideY += 14
    for (const [label, value] of facts) {
      const rows = wrap(value, bold, 9.5, sideW - 92)
      text(first, label, sideX, sideY, 9, bold, muted)
      rows.forEach((row, i) => text(first, row, sideX + 92, sideY + i * 12, 9.5, bold))
      sideY += Math.max(14, rows.length * 12 + 2)
    }
    const refs = referenceGroups.flatMap(group => group.list.map(reference => ({ ...reference, heading: group.heading })))
    const sideBottom = y + mainH
    if (refs.length) {
      sideY += 4
      text(first, refs[0].heading.toUpperCase(), sideX, sideY, 8, bold, muted); sideY += 12
      const cols = landscape ? 2 : 3
      const thumbW = (sideW - (cols - 1) * 8) / cols
      const rowsFit = Math.max(1, Math.floor((sideBottom - sideY) / (thumbW * 0.78 + 16)))
      const shown = refs.slice(0, cols * rowsFit)
      for (let i = 0; i < shown.length; i++) {
        const col = i % cols, row = Math.floor(i / cols)
        const x = sideX + col * (thumbW + 8), top = sideY + row * (thumbW * 0.78 + 16)
        await drawImageFit(first, shown[i].src, x, top, thumbW, thumbW * 0.78, shown[i].label)
        text(first, wrap(shown[i].label, font, 7, thumbW)[0] || '', x, top + thumbW * 0.78 + 3, 7, font, muted)
      }
      if (shown.length < refs.length) text(first, `+ ${refs.length - shown.length} more reference photo(s) on the next page`, sideX, sideBottom - 10, 8, bold)
      ;(first as unknown as { __extraRefs?: typeof refs }).__extraRefs = refs.slice(shown.length)
    }
    const bandTop = y + mainH + 10
    const bandH = pageHeight - margin - 16 - bandTop
    first.drawRectangle({ x: margin, y: pageHeight - bandTop - bandH, width: contentW, height: bandH, borderColor: line, borderWidth: 1, color: rgb(1, 1, 1) })
    text(first, 'Garment instructions', margin + 10, bandTop + 8, 12, bold)
    const instructionRows = wrap(instructionText, bold, 11.5, contentW - 20)
    const rowsThatFit = Math.max(1, Math.floor((bandH - 34) / 15))
    const overflowInstructions = instructionRows.length > rowsThatFit
    ;(overflowInstructions ? ['See Garment instructions on the next page.'] : instructionRows)
      .forEach((row, i) => text(first, row, margin + 10, bandTop + 28 + i * 15, 11.5, bold))
    // Continuation: full instructions and/or extra reference photos.
    const extraRefs = ((first as unknown as { __extraRefs?: typeof refs }).__extraRefs || [])
    if (overflowInstructions || extraRefs.length) {
      let page = pdf.addPage([pageWidth, pageHeight])
      let cy = await header(page, 'WORK DETAILS - CONTINUED')
      if (overflowInstructions) {
        text(page, 'Garment instructions', margin, cy, 13, bold); cy += 22
        for (const row of instructionRows) {
          if (cy > pageHeight - margin - 34) { page = pdf.addPage([pageWidth, pageHeight]); cy = await header(page, 'WORK DETAILS - CONTINUED'); text(page, 'Garment instructions - continued', margin, cy, 13, bold); cy += 22 }
          text(page, row, margin, cy, 12, bold); cy += 16
        }
        cy += 10
      }
      if (extraRefs.length) {
        if (cy > pageHeight - margin - 180) { page = pdf.addPage([pageWidth, pageHeight]); cy = await header(page, 'WORK DETAILS - CONTINUED') }
        text(page, 'Reference photos - continued', margin, cy, 12, bold); cy += 20
        const cols = landscape ? 3 : 2
        const thumbW = (contentW - (cols - 1) * 10) / cols
        for (let i = 0; i < extraRefs.length; i++) {
          const col = i % cols
          if (col === 0 && i > 0) cy += thumbW * 0.78 + 22
          if (cy + thumbW * 0.78 + 18 > pageHeight - margin - 16) { page = pdf.addPage([pageWidth, pageHeight]); cy = await header(page, 'WORK DETAILS - CONTINUED') }
          const x = margin + col * (thumbW + 10)
          await drawImageFit(page, extraRefs[i].src, x, cy, thumbW, thumbW * 0.78, extraRefs[i].label)
          text(page, wrap(extraRefs[i].label, font, 8, thumbW)[0] || '', x, cy + thumbW * 0.78 + 4, 8, font, muted)
        }
      }
    }
    // Measurements (tailor: from page 2; others: following pages).
    if (copy === 'tailor' || entries.length) {
      let index = 0
      do {
        const page = pdf.addPage([pageWidth, pageHeight])
        let cy = await header(page, index ? 'MEASUREMENTS - CONTINUED' : 'MEASUREMENTS')
        text(page, index ? 'Measurements - continued' : 'Measurements', margin, cy, 13, bold)
        const unitLabel = `${details?.unit || 'Units not recorded'} - ${details?.confirmed ? 'Staff confirmed' : 'Not confirmed'}`
        text(page, unitLabel, pageWidth - margin - font.widthOfTextAtSize(clean(unitLabel), 9), cy + 2, 9, font, muted)
        cy += 24
        const pairs = 2
        const colW = contentW / (pairs * 2)
        const rowH = format === 'thermal' ? 18 : 24
        const rowsFit = Math.max(1, Math.floor((pageHeight - margin - 20 - cy) / rowH) - 1)
        const chunk = entries.slice(index, index + rowsFit * pairs)
        const rows = Math.max(1, Math.ceil(chunk.length / pairs))
        for (let c = 0; c < pairs; c++) {
          page.drawRectangle({ x: margin + c * colW * 2, y: pageHeight - cy - rowH, width: colW * 2, height: rowH, color: pale, borderColor: line, borderWidth: 0.5 })
          text(page, 'MEASUREMENT', margin + c * colW * 2 + 6, cy + 6, 8, bold, muted)
          text(page, 'VALUE', margin + c * colW * 2 + colW + 6, cy + 6, 8, bold, muted)
        }
        cy += rowH
        if (!chunk.length) text(page, 'No measurements entered', margin + 6, cy + 6, 11, bold)
        for (let r = 0; r < rows; r++) {
          for (let c = 0; c < pairs; c++) {
            const entry = chunk[c * rows + r]
            const x = margin + c * colW * 2
            page.drawRectangle({ x, y: pageHeight - cy - rowH, width: colW * 2, height: rowH, borderColor: line, borderWidth: 0.5 })
            if (entry) {
              text(page, wrap(entry[0], font, 10.5, colW - 12)[0] || '', x + 6, cy + 6, 10.5)
              text(page, wrap(entry[1], bold, 11, colW - 12)[0] || '', x + colW + 6, cy + 6, 11, bold)
            }
          }
          cy += rowH
        }
        index += chunk.length || entries.length || 1
      } while (index < entries.length)
    }
    pdf.getPages().forEach((page, i) => {
      text(page, `${footerLabelsPdf[i] || ''} - PAGE ${i + 1} OF ${footerLabelsPdf.length}`, margin, pageHeight - margin - 2, 7.5, font, muted)
      text(page, 'POSHAKH', pageWidth - margin - bold.widthOfTextAtSize('POSHAKH', 7.5), pageHeight - margin - 2, 7.5, bold, muted)
    })
    return new File([new Uint8Array(await pdf.save())], `${title}.pdf`, { type: 'application/pdf' })
  }

export async function createDrawingCopyPdf(options: {
  copy: DrawingCopy; format?: DrawingPrintFormat; book: MeasurementBook
  references: DrawingReference[]; details?: DrawingSheetDetails; logoUrl: string
}): Promise<File> {
  const format = options.format || 'landscape'
  return buildNativeCopyPdf({
    copy: options.copy, format, details: options.details, book: options.book,
    references: options.references, logoUrl: options.logoUrl,
    title: drawingCopyFileName(options.copy, options.details),
    printedPage: null, doc: document, view: window,
  })
}
