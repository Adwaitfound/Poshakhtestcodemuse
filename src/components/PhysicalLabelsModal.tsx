'use client'

import { useEffect, useMemo, useState } from 'react'
import JsBarcode from 'jsbarcode'
import QRCode from 'qrcode'
import { X, Printer, Smartphone, RefreshCw, Download } from 'lucide-react'
import { labelPriceText, type LabelPrice } from '@/lib/label-pricing'
import type { TagBackChoice } from '@/lib/price-tag-pdf'
import { openDocumentPrintView } from '@/lib/browser-document-output'

export interface PhysicalLabel {
  barcode: string
  itemName: string
  size?: string
  sku?: string
  locationName?:string
}

type Preset = { id: string; label: string; w: number; h: number; sheet?: { cols: number; rows: number } }

const SHEET_W = 101.6
const SHEET_H = 152.4
const SHEET_MARGIN = 3
// Several piece labels per 4×6 in shipping label, cut apart along the dashed lines.
const sheet = (cols: number, rows: number): Preset => ({
  id: `4x6-${cols * rows}`,
  label: cols * rows === 1 ? '4 × 6 in · 1 large label' : `4 × 6 in · ${cols * rows} per sheet (${cols}×${rows})`,
  w: (SHEET_W - SHEET_MARGIN * 2) / cols, h: (SHEET_H - SHEET_MARGIN * 2) / rows, sheet: { cols, rows },
})

const SIZES: Preset[] = [
  sheet(2, 5), sheet(2, 6), sheet(2, 3), sheet(2, 2), sheet(1, 2), sheet(1, 3), sheet(1, 1),
  { id: '50x25', label: '50 × 25 mm', w: 50, h: 25 },
  { id: '38x25', label: '38 × 25 mm', w: 38, h: 25 },
  { id: '50x30', label: '50 × 30 mm', w: 50, h: 30 },
  { id: '2x1in', label: '2 × 1 in', w: 50.8, h: 25.4 },
  { id: '75x50', label: '75 × 50 mm', w: 75, h: 50 },
  { id: '4x2in', label: '4 × 2 in', w: 101.6, h: 50.8 },
  { id: '100x50', label: '100 × 50 mm', w: 100, h: 50 },
]
const GAP_MM = 2
const PAD_MM = 1.5
const SETTINGS_KEY = 'poshakh-label-settings'

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, char => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[char]!))

function barcodeSvg(value: string) {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg')
  JsBarcode(svg, value, { format: 'CODE128', displayValue: false, margin: 0, height: 40, width: 2, background: '#fff', lineColor: '#000' })
  svg.setAttribute('preserveAspectRatio', 'none')
  return svg.outerHTML
}

// The 39-character POSH-U code needs ~90 mm for a scannable linear barcode on a 203 dpi printer; smaller labels rely on the QR.
function layout(w: number, h: number) {
  const linear = w - PAD_MM * 2 >= 88 && h >= 40
  const portrait = h > w * 1.1
  const qr = portrait ? Math.min(w - PAD_MM * 2, h * 0.5) * 0.85 : Math.min(h - PAD_MM * 2 - (linear ? 13 : 0), w * 0.45)
  const font = portrait ? Math.max(8, Math.min(18, w / 5.5)) : Math.max(6, Math.min(11, (h / 25) * 7))
  return { linear, qr, font, portrait }
}

function pageOf(preset: Preset, across: number) {
  if (preset.sheet) return { ...preset.sheet, pageW: SHEET_W, pageH: SHEET_H, margin: SHEET_MARGIN, gap: 0, cut: preset.sheet.cols * preset.sheet.rows > 1 }
  return { cols: across, rows: 1, pageW: preset.w * across + GAP_MM * (across - 1), pageH: preset.h, margin: 0, gap: GAP_MM, cut: false }
}

function styles(preset: Preset, across: number) {
  const { w, h } = preset
  const { qr, font, portrait } = layout(w, h)
  const page = pageOf(preset, across)
  return `
    @page { size: ${page.pageW}mm ${page.pageH}mm; margin: 0; }
    * { box-sizing: border-box; }
    html, body { margin: 0; padding: 0; background: #fff; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
    .page { display: grid; grid-template-columns: repeat(${page.cols}, ${w}mm); grid-auto-rows: ${h}mm; gap: ${page.gap}mm; padding: ${page.margin}mm; width: ${page.pageW}mm; height: ${page.pageH}mm; overflow: hidden; break-after: page; page-break-after: always; }
    .page:last-child { break-after: auto; page-break-after: auto; }
    .label { width: ${w}mm; height: ${h}mm; padding: ${PAD_MM}mm; display: flex; flex-direction: column; overflow: hidden; ${page.cut ? 'outline: .2mm dashed #888; outline-offset: -.1mm;' : ''} }
    .top { display: flex; gap: 1.5mm; flex: 1; min-height: 0; ${portrait ? 'flex-direction: column; align-items: center; justify-content: center; text-align: center;' : ''} }
    .qr { width: ${qr}mm; height: ${qr}mm; flex: none; image-rendering: pixelated; }
    .info { ${portrait ? 'flex: none; width: 100%;' : 'flex: 1;'} min-width: 0; display: flex; flex-direction: column; justify-content: center; }
    .name { font-size: ${font}pt; font-weight: 700; line-height: 1.15; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; word-break: break-word; }
    .meta { font-size: ${Math.max(6, font - 1)}pt; font-weight: 700; margin-top: .6mm; }
    .price { font-size: ${Math.max(8, font + 1)}pt; font-weight: 800; line-height: 1.15; margin-top: .8mm; overflow-wrap: anywhere; }
    .code { font-family: 'Courier New', monospace; font-size: ${Math.max(5, font - 2.5)}pt; margin-top: .6mm; word-break: break-all; line-height: 1.1; }
    .linear { height: ${portrait ? 18 : 10}mm; margin-top: 1mm; flex: none; }
    .linear svg { width: 100%; height: 100%; display: block; }
  `
}

function labelHtml(label: PhysicalLabel & { price?: LabelPrice | null }, qr: string, w: number, h: number) {
  const meta = label.size ? `Size ${label.size}` : ''
  const { linear } = layout(w, h)
  return `<div class="label"><div class="top">${qr ? `<img class="qr" src="${qr}" alt="">` : ''}<div class="info"><div class="name">${escapeHtml(label.itemName || 'Item')}</div>${meta ? `<div class="meta">${escapeHtml(meta)}</div>` : ''}<div class="price">${escapeHtml(label.price ? labelPriceText(label.price) : 'Price not set')}</div><div class="code">${escapeHtml(label.barcode)}</div></div></div>${linear ? `<div class="linear">${barcodeSvg(label.barcode)}</div>` : ''}</div>`
}

export default function PhysicalLabelsModal({ labels, onClose }: { labels: PhysicalLabel[]; onClose: () => void }) {
  const [jobLabels] = useState(() => labels.map(label => ({ ...label })))
  const [selectedSizes, setSelectedSizes] = useState(() => Array.from(new Set(jobLabels.map(label => label.size?.trim() || ''))))
  const [prices, setPrices] = useState<Record<string, LabelPrice | null>>({})
  const [categories, setCategories] = useState<Record<string, string>>({})
  const [priceIssues, setPriceIssues] = useState<Record<string, string>>({})
  const [loadingPrices, setLoadingPrices] = useState(true)
  const [priceError, setPriceError] = useState('')
  const [priceAttempt, setPriceAttempt] = useState(0)
  const [qrCodes, setQrCodes] = useState<Record<string, string>>({})
  const [sizeId, setSizeId] = useState('4x6-10')
  const [across, setAcross] = useState(1)
  const [copies, setCopies] = useState(1)
  const [printing, setPrinting] = useState(false)
  const [labelPdfBusy, setLabelPdfBusy] = useState(false)
  const [labelOutputError, setLabelOutputError] = useState('')
  const [labelOutputStatus, setLabelOutputStatus] = useState('')
  const [tagBack, setTagBack] = useState<TagBackChoice>('mixed')
  const [downloading, setDownloading] = useState(false)
  const [downloadError, setDownloadError] = useState('')
  const [downloaded, setDownloaded] = useState(false)

  useEffect(() => {
    const controller = new AbortController()
    setLoadingPrices(true)
    setPriceError('')
    void (async () => {
      const captured: Record<string, LabelPrice | null> = {}
      const types: Record<string, string> = {}
      const issues: Record<string, string> = {}
      const barcodes = Array.from(new Set(jobLabels.map(label => label.barcode)))
      for (let index = 0; index < barcodes.length; index += 800) {
        const batches = Array.from({ length: Math.min(4, Math.ceil((barcodes.length - index) / 200)) }, (_, batch) => barcodes.slice(index + batch * 200, index + (batch + 1) * 200))
        const results = await Promise.all(batches.map(async batch => {
          const response = await fetch('/api/barcode/label-prices', { method: 'POST', credentials: 'include', cache: 'no-store', signal: controller.signal, headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ barcodes: batch }) })
          const result = await response.json()
          if (!response.ok) throw new Error(result.error || 'Could not load selling prices')
          return result
        }))
        for (const result of results) {
          for (const entry of result.prices || []) {
            captured[entry.barcode] = entry.price
            types[entry.barcode] = typeof entry.category === 'string' ? entry.category : ''
            if (entry.error) issues[entry.barcode] = entry.error
          }
        }
      }
      if (!controller.signal.aborted) { setPrices(captured); setPriceIssues(issues); setCategories(types) }
    })().catch(error => { if (!controller.signal.aborted) setPriceError(error.message || 'Could not load selling prices') })
      .finally(() => { if (!controller.signal.aborted) setLoadingPrices(false) })
    return () => controller.abort()
  }, [jobLabels, priceAttempt])

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}')
      if (SIZES.some(size => size.id === saved.sizeId)) setSizeId(saved.sizeId)
      if ([1, 2, 3].includes(saved.across)) setAcross(saved.across)
    } catch { /* ignore bad saved settings */ }
  }, [])
  useEffect(() => { localStorage.setItem(SETTINGS_KEY, JSON.stringify({ sizeId, across })) }, [sizeId, across])

  useEffect(() => {
    let active = true
    void Promise.all(jobLabels.map(async label => [label.barcode, await QRCode.toDataURL(label.barcode, { width: 300, margin: 1, errorCorrectionLevel: 'M' })] as const))
      .then(entries => { if (active) setQrCodes(Object.fromEntries(entries)) })
    return () => { active = false }
  }, [jobLabels])

  const size = SIZES.find(entry => entry.id === sizeId) || SIZES[0]
  const sizeGroups = useMemo(() => {
    const groups = new Map<string, number>()
    for (const label of jobLabels) {
      const size = label.size?.trim() || ''
      groups.set(size, (groups.get(size) || 0) + 1)
    }
    return Array.from(groups, ([size, count]) => ({ size, count }))
  }, [jobLabels])
  const selectedLabels = jobLabels.filter(label => selectedSizes.includes(label.size?.trim() || ''))
  const ready = !loadingPrices && !priceError && selectedLabels.every(label => qrCodes[label.barcode])
  const missingPrices = selectedLabels.filter(label => !prices[label.barcode])
  const printableLabels = selectedLabels.filter(label => prices[label.barcode])
  const canPrint = ready && printableLabels.length > 0
  const queue = useMemo(() => printableLabels.flatMap(label => Array.from({ length: copies }, () => ({ ...label, price: prices[label.barcode] }))), [printableLabels, copies, prices])
  const page = pageOf(size, across)
  const perPage = page.cols * page.rows
  const sheets = Math.ceil(queue.length / perPage)
  const previewScale = Math.min(2.5, (size.sheet ? 60 : 75) / page.pageW)
  const previewHtml = useMemo(() => ready && queue.length ? `<div class="page">${queue.slice(0, perPage).map(label => labelHtml(label, qrCodes[label.barcode], size.w, size.h)).join('')}</div>` : '', [ready, queue, perPage, qrCodes, size])
  const missingCategories = printableLabels.filter(label => !categories[label.barcode]?.trim())
  const tagCount = printableLabels.length * copies
  const canDownloadTags = !loadingPrices && !priceError && tagCount > 0 && !missingCategories.length && tagCount <= 500
  const downloadTags = async () => {
    if (!canDownloadTags || downloading) return
    setDownloading(true); setDownloadError(''); setDownloaded(false)
    try {
      const { downloadPriceTagPdf } = await import('@/lib/price-tag-pdf')
      await downloadPriceTagPdf(printableLabels.flatMap(label => Array.from({ length: copies }, () => ({
        barcode: label.barcode, name: label.itemName, size: label.size,
        category: categories[label.barcode], price: prices[label.barcode]!,
      }))), tagBack)
      setDownloaded(true)
    } catch (failure) { setDownloadError(failure instanceof Error ? failure.message : 'Could not download price tags. Try again.') }
    finally { setDownloading(false) }
  }
  const chooseSizes = (sizes: string[]) => {
    setSelectedSizes(sizes)
    setDownloaded(false); setDownloadError(''); setLabelOutputError(''); setLabelOutputStatus('')
  }

  if (!labels.length) return null

  const pageHtml = () => {
    const rows: string[] = []
    for (let index = 0; index < queue.length; index += perPage) {
      rows.push(`<div class="page">${queue.slice(index, index + perPage).map(label => labelHtml(label, qrCodes[label.barcode], size.w, size.h)).join('')}</div>`)
    }
    return rows.join('')
  }
  const print = () => {
    if (!canPrint || printing || labelPdfBusy) return
    setPrinting(true); setLabelOutputError(''); setLabelOutputStatus('')
    try {
      openDocumentPrintView('Poshakh labels', styles(size, across), pageHtml())
      setLabelOutputStatus('Print view opened. Tap Print there, or use Download barcode PDF if your mobile browser does not support printing.')
    } catch (error) { setLabelOutputError(error instanceof Error ? error.message : 'Could not open barcode printing.') }
    finally { setPrinting(false) }
  }
  const downloadLabels = async () => {
    if (!canPrint || labelPdfBusy) return
    setLabelPdfBusy(true); setLabelOutputError(''); setLabelOutputStatus('')
    try {
      const { downloadLabelSheetPdf } = await import('@/lib/label-sheet-output')
      const page = pageOf(size, across)
      await downloadLabelSheetPdf(pageHtml(), styles(size, across), page.pageW, page.pageH)
      setLabelOutputStatus('Barcode PDF download started. Print at Actual size / 100% using the selected paper size.')
    } catch (error) { setLabelOutputError(error instanceof Error ? error.message : 'Could not download barcode PDF.') }
    finally { setLabelPdfBusy(false) }
  }

  const field = 'min-h-11 w-full rounded-lg border border-gray-600 bg-gray-800 px-3 text-sm text-white'
  return (
    <div role="dialog" aria-modal="true" aria-label="Physical stock labels" className="fixed inset-0 z-[220] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/75" onClick={() => { if (!downloading && !labelPdfBusy) onClose() }} />
      <div className="relative w-full max-w-2xl max-h-[90vh] overflow-y-auto bg-gray-900 rounded-3xl p-5 shadow-2xl">
        <div className="flex items-center justify-between mb-4">
          <div><h2 className="text-white font-bold text-lg">Print physical labels</h2><p className="text-gray-400 text-xs mt-1">{selectedLabels.length} of {jobLabels.length} unique piece labels selected · {queue.length} to print · {sheets} {size.sheet ? `4×6 sheet${sheets === 1 ? '' : 's'}` : `row${sheets === 1 ? '' : 's'}`}</p></div>
          <button aria-label="Close labels" disabled={downloading || labelPdfBusy} onClick={onClose} className="p-2 rounded-full bg-gray-800 text-white disabled:opacity-50"><X className="w-5 h-5" /></button>
        </div>

        {sizeGroups.some(group => group.size) && <fieldset disabled={downloading || labelPdfBusy} className="mb-4 space-y-2 rounded-xl border border-gray-700 p-3">
          <legend className="px-1 text-sm font-bold text-white">Sizes to print</legend>
          <p className="text-xs text-gray-400">Choose one or more sizes. Applies to printing, barcode PDFs and A3 price tags; stock and barcodes are unchanged.</p>
          <div className="flex flex-wrap gap-2">{sizeGroups.map(group => <label key={group.size} className="flex min-h-11 cursor-pointer items-center gap-2 rounded-lg border border-gray-600 px-3 text-sm text-white">
            <input type="checkbox" aria-label={group.size ? `Print size ${group.size}` : 'Print labels without a size'} checked={selectedSizes.includes(group.size)} onChange={event => chooseSizes(event.target.checked ? [...selectedSizes, group.size] : selectedSizes.filter(size => size !== group.size))} />
            {group.size || 'No size'} <span className="text-xs text-gray-400">({group.count})</span>
          </label>)}</div>
          <div className="flex flex-wrap gap-3"><button type="button" onClick={() => chooseSizes(sizeGroups.map(group => group.size))} className="min-h-11 text-xs font-bold text-lime-300">Select all sizes</button><button type="button" onClick={() => chooseSizes([])} className="min-h-11 text-xs font-bold text-gray-300">Clear sizes</button></div>
          {!selectedLabels.length && <p role="status" className="text-xs text-amber-200">Select at least one size to print labels.</p>}
        </fieldset>}

        <div className="grid grid-cols-3 gap-2">
          <label className="text-xs text-gray-300">Label size<select aria-label="Label size" disabled={labelPdfBusy} value={sizeId} onChange={event => setSizeId(event.target.value)} className={field}>{SIZES.map(entry => <option key={entry.id} value={entry.id}>{entry.label}</option>)}</select></label>
          <label className="text-xs text-gray-300">Labels across<select aria-label="Labels across" disabled={!!size.sheet || labelPdfBusy} value={size.sheet ? size.sheet.cols : across} onChange={event => setAcross(Number(event.target.value))} className={`${field} disabled:opacity-50`}><option value={1}>1 (single roll)</option><option value={2}>2 across</option><option value={3}>3 across</option></select></label>
          <label className="text-xs text-gray-300">Copies each<input aria-label="Copies of each label" type="number" min={1} max={20} disabled={downloading || labelPdfBusy} value={copies} onChange={event => { setCopies(Math.max(1, Math.min(20, Number(event.target.value) || 1))); setDownloaded(false) }} className={field} /></label>
        </div>
        <p className="mt-2 text-[11px] text-gray-400">{size.sheet
          ? 'Citizen CL-E321 / 4×6 roll: in the print dialog choose the Citizen printer, paper size 4 × 6 in (101.6 × 152.4 mm), margins None, scale 100%. Cut along the dashed lines.'
          : `In the print dialog choose your label printer, set margins to None and scale to 100%. The paper size is set to ${across > 1 ? `${across} labels wide` : 'one label'} automatically.`}</p>

        <section aria-label="Designed A3 price tags" className="mt-4 space-y-3 rounded-xl border border-amber-700/60 bg-amber-950/20 p-3">
          <h3 className="font-bold text-amber-100">Designed price tags · A3 PDF</h3>
          <p className="text-xs text-amber-100/80">Your cream front with product name, type, size and saved INR price. 2 × 3 inch tags · up to 25 per sheet · front/back pairs with cutting marks and 3 mm bleed. Separate from inventory barcode labels.</p>
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-40 flex-1 text-xs text-gray-300">Back design<select aria-label="Price tag back design" className={field} disabled={downloading} value={tagBack} onChange={event => { setTagBack(event.target.value as TagBackChoice); setDownloaded(false) }}>
              <option value="mixed">Mixed orange, red and green</option>
              <option value="orange">Orange</option><option value="red">Red</option><option value="green">Green</option>
            </select></label>
            <button type="button" disabled={!canDownloadTags || downloading} onClick={() => void downloadTags()} className="flex min-h-11 items-center justify-center gap-2 rounded-lg bg-amber-200 px-4 py-2 text-sm font-bold text-emerald-950 disabled:opacity-50"><Download className="h-4 w-4" />{downloading ? 'Preparing PDF...' : 'Download A3 price tags'}</button>
          </div>
          <p className="text-xs text-gray-300">{tagCount} priced tag(s) · {Math.ceil(tagCount / 25)} sheet(s) · {Math.ceil(tagCount / 25) * 2} PDF pages. Uses Copies each above; barcode label size does not affect the A3 PDF. Unused positions remain blank.</p>
          <p className="text-xs text-gray-400">Print A3 portrait at 100% / Actual size, duplex long-edge. Mixed backs stay the same on reprints. Colour artwork is RGB; ask the printer for a colour and alignment proof first.</p>
          {tagCount > 500 && <p role="alert" className="text-xs text-amber-200">Use up to 500 tags per download. Reduce copies or split the selection.</p>}
          {!loadingPrices && missingCategories.length > 0 && <p role="alert" className="text-xs text-amber-200">Set the product type for {missingCategories.map(label => label.itemName).join(', ')} before downloading designed tags.</p>}
          {downloadError && <p role="alert" className="text-sm text-red-200">{downloadError}</p>}
          {downloaded && <p role="status" className="text-sm text-lime-200">PDF download started. Check your browser downloads; no stock was added or changed.</p>}
        </section>

        {(priceError || ready && missingPrices.length > 0) && <div role={priceError ? 'alert' : 'status'} className="mt-3 space-y-2 rounded-lg border border-amber-700 bg-amber-950/30 p-3 text-sm text-amber-200"><p>{priceError || `${missingPrices.length} label${missingPrices.length === 1 ? '' : 's'} held back; ${printableLabels.length} with saved prices can print. Set missing prices or reconcile mismatched stock, then reload.`}</p>{missingPrices.length > 0 && <details className="text-xs"><summary className="min-h-10 cursor-pointer font-bold">Review {missingPrices.length} labels not included</summary><div className="max-h-36 space-y-1 overflow-y-auto">{missingPrices.map(label=><p key={label.barcode} className="break-words">{label.itemName} · …{label.barcode.slice(-6)}: {priceIssues[label.barcode] || 'Selling price not set'}</p>)}</div></details>}<button type="button" onClick={() => setPriceAttempt(attempt => attempt + 1)} className="flex min-h-11 items-center gap-2 font-bold"><RefreshCw className="h-4 w-4" />Reload prices</button></div>}
        <div className="mt-3 flex items-center justify-center rounded-xl bg-white/5 p-4">
          {previewHtml
            ? <div className="overflow-hidden bg-white shadow" style={{ width: `${page.pageW * previewScale}mm`, height: `${page.pageH * previewScale}mm` }}>
                <iframe title="Label preview" srcDoc={`<!doctype html><html><head><style>${styles(size, across)}</style></head><body>${previewHtml}</body></html>`}
                  style={{ width: `${page.pageW}mm`, height: `${page.pageH}mm`, border: 0, transform: `scale(${previewScale})`, transformOrigin: 'top left' }} />
              </div>
            : <p className="text-sm text-gray-400">{!selectedLabels.length ? 'Select sizes to preview labels.' : ready ? 'No selected labels have a saved selling price.' : 'Preparing labels…'}</p>}
        </div>

        <div className="mt-3 max-h-40 overflow-y-auto rounded-lg border border-gray-700 text-xs text-gray-300">
          {selectedLabels.map(label => <div key={label.barcode} className="flex flex-wrap justify-between gap-2 border-b border-gray-800 px-3 py-1.5 last:border-0"><span className="min-w-0 break-words">{label.itemName}{label.size ? ` · ${label.size}` : ''}</span><span className={`font-bold ${priceIssues[label.barcode] ? 'text-amber-300' : 'text-white'}`}>{prices[label.barcode] ? labelPriceText(prices[label.barcode]!) : loadingPrices ? 'Loading price...' : priceIssues[label.barcode] ? 'Reconcile barcode' : 'Price not set'}</span><span className="shrink-0 font-mono text-gray-500">…{label.barcode.slice(-6)}</span></div>)}
        </div>

        <div className="sticky bottom-[-1.25rem] z-20 -mx-5 -mb-5 mt-4 flex flex-wrap gap-2 border-t border-gray-700 bg-gray-900/95 px-5 pt-3 pb-[calc(1.25rem+env(safe-area-inset-bottom))] backdrop-blur">
          {labelOutputError && <p role="alert" className="w-full text-sm text-red-200">{labelOutputError}</p>}
          {labelOutputStatus && <p role="status" className="w-full text-sm text-lime-200">{labelOutputStatus}</p>}
          <button type="button" onClick={() => void downloadLabels()} disabled={!canPrint || labelPdfBusy} className="min-h-11 rounded-xl bg-white px-4 py-3 text-sm font-bold text-emerald-950 disabled:opacity-50">{labelPdfBusy ? 'Preparing barcode PDF…' : 'Download barcode PDF'}</button>
          <button onClick={onClose} disabled={downloading || labelPdfBusy} className="flex-1 py-3 rounded-xl bg-gray-700 text-gray-200 font-bold text-sm disabled:opacity-50">Done</button>
          {/* A plain anchor is used instead of window.open(): mobile Safari and installed PWAs silently block it. */}
          <a href="/scan" target="_blank" rel="noopener noreferrer" className="flex-1 min-w-[11rem] py-3 rounded-xl bg-sky-500 text-white font-bold text-sm flex items-center justify-center gap-2"><Smartphone className="w-4 h-4" /> Open phone scanner</a>
          <button onClick={print} disabled={!canPrint || printing || labelPdfBusy} className="flex-1 min-w-[11rem] py-3 rounded-xl bg-lime-400 text-emerald-950 font-bold text-sm flex items-center justify-center gap-2 disabled:opacity-50"><Printer className="w-4 h-4" /> {printing ? 'Opening print…' : `Print ${queue.length} priced label${queue.length === 1 ? '' : 's'}`}</button>
        </div>
      </div>
    </div>
  )
}
