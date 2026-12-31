'use client'

import { createPortal } from 'react-dom'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { billItemLabel, billWhatsAppMessage, combineBills, billWhatsAppRecipient, orderReceipt, type AddonPriceList, type OfflineBill } from '@/lib/offline-bill'
import { createNativeBillPdf, createOfflineBillJpeg, createOfflineBillPdf, mergePdfFiles, printOfflineBill, saveOfflineBillImage, saveOfflineBillJpeg, saveOfflineBillPdf } from '@/lib/offline-bill-output'
import { DrawingDialog, type DrawingCopy } from './MeasurementDrawing'
import { createDrawingCopyPdf, orderTakenBy, tailoringFabricLabel, type DrawingReference } from '@/lib/drawing-copy-print'
import { tailorSlipCode } from '@/lib/tailor-slip'
import { billMoney, ukRate } from '@/lib/order-currency'
import { jobPaymentSummary } from '@/lib/job-payment-allocation'

export default function ReadymadeBill({ order: savedBill, onClose }: { order: OfflineBill; onClose: () => void }) {
  const [linkedBills, setLinkedBills] = useState<OfflineBill[]>([])
  const [candidateBills, setCandidateBills] = useState<OfflineBill[]>([])
  const [pickedIds, setPickedIds] = useState<string[]>([])
  const [combined, setCombined] = useState(false)
  const [linkedState, setLinkedState] = useState<'idle' | 'loading' | 'done' | 'error'>('idle')
  const [linkedRetry, setLinkedRetry] = useState(0)
  const [addonPrices, setAddonPrices] = useState<AddonPriceList | undefined>(undefined)
  useEffect(() => {
    // Keep touch scrolling inside the bill overlay on mobile instead of
    // scrolling (or rubber-banding) the page behind it.
    const previous = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    return () => { document.body.style.overflow = previous }
  }, [])
  useEffect(() => {
    if (!savedBill.id || savedBill.status === 'Cancelled') return
    let active = true
    setLinkedState('loading')
    fetch(`/api/fc/tailoring?linkedTo=${encodeURIComponent(savedBill.id)}`, { cache: 'no-store' })
      .then(async response => {
        if (!response.ok) throw new Error('linked bills unavailable')
        return response.json()
      })
      .then(data => {
        if (!active) return
        const orders = Array.isArray(data.orders) ? data.orders : []
        // Tailoring bills store charges on garments, not receipt items: convert
        // them to service lines so the consolidated bill shows every charge.
        const prices = data.addonPrices && typeof data.addonPrices === 'object' ? data.addonPrices as AddonPriceList : undefined
        setAddonPrices(prices)
        const toReceipt = (bill: OfflineBill) => bill.garments?.length || (bill as { garmentType?: string }).garmentType
          ? orderReceipt({ ...bill, items: (bill.items || []).filter(item => !item.lineType) }, prices) : bill
        setLinkedBills(orders.map(toReceipt))
        setCandidateBills((Array.isArray(data.candidates) ? data.candidates : []).map(toReceipt))
        setPickedIds([])
        if (orders.length) setCombined(true)
        setLinkedState('done')
      })
      .catch(() => { if (active) setLinkedState('error') })
    return () => { active = false }
  }, [savedBill.id, savedBill.status, linkedRetry])
  const pickedBills = candidateBills.filter(bill => bill.id && pickedIds.includes(bill.id))
  const extraBills = [...linkedBills, ...pickedBills]
  const combinedBill = useMemo(() => {
    if (!extraBills.length) return null
    try { return combineBills([savedBill.garments?.length ? orderReceipt({ ...savedBill, items: (savedBill.items || []).filter(item => !item.lineType) }, addonPrices) : savedBill, ...extraBills]) } catch { return null }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [savedBill, linkedBills, candidateBills, pickedIds, addonPrices])
  // Re-derive the opened bill once the price list arrives so unnamed
  // add-on charges print with the actual add-on name.
  const ownBill = useMemo(() => addonPrices && savedBill.garments?.some(garment => Number(garment.addonCharges) > 0 && !garment.addons?.length)
    ? orderReceipt({ ...savedBill, items: (savedBill.items || []).filter(item => !item.lineType) }, addonPrices) : savedBill,
  [savedBill, addonPrices])
  const order = combined && combinedBill ? combinedBill : ownBill
  const pounds = ukRate(order) ? billMoney(order) : null
  const money = (value: number) => pounds ? pounds(Number(value)) : Number(value).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })
  const paper = useRef<HTMLElement | null>(null)
  const styles = useRef<HTMLStyleElement | null>(null)
  const outputLocked = useRef(false)
  const [output, setOutput] = useState<'print' | 'image' | 'jpeg' | 'pdf' | 'share' | 'packet' | null>(null)
  const [packetFile, setPacketFile] = useState<{ file: File; signature: string; kind: string } | null>(null)
  const [shareFile, setShareFile] = useState<{ file: File; signature: string; format: 'JPEG' | 'PDF' } | null>(null)
  const [shareFormat, setShareFormat] = useState<'JPEG' | 'PDF'>('JPEG')
  const [outputError, setOutputError] = useState('')
  const [outputMessage, setOutputMessage] = useState('')
  const [drawingIndex, setDrawingIndex] = useState(0)
  const [drawingCopy, setDrawingCopy] = useState<DrawingCopy | null>(null)
  const [copyChoice, setCopyChoice] = useState<'customer'|'poshakh'|'tailor'|'all'>('customer')
  const [jobChoice, setJobChoice] = useState<'all'|number>('all')
  const signature = JSON.stringify(order)
  async function shareBill() {
    if (outputLocked.current) return
    setOutputError(''); setOutputMessage('')
    if (!paper.current) { setOutputError('The bill is not ready. Reopen it and try again.'); return }
    outputLocked.current = true; setOutput('share')
    try {
      if (!shareFile || shareFile.signature !== signature || shareFile.format !== shareFormat) {
        const file = await (shareFormat === 'JPEG' ? createOfflineBillJpeg : createOfflineBillPdf)(paper.current, order.orderNumber)
        if (!navigator.share || !navigator.canShare?.({ files: [file] })) throw new Error(`This browser cannot share ${shareFormat} files. Download ${shareFormat}, open customer WhatsApp and attach it manually.`)
        setShareFile({ file, signature, format: shareFormat })
        setOutputMessage(`Bill ${shareFormat} ready. Tap Share bill ${shareFormat}, select WhatsApp, then choose the customer. The share sheet cannot preselect a recipient.`)
      } else {
        await navigator.share({ files: [shareFile.file], title: `Poshakh bill ${order.orderNumber}`, text: billWhatsAppMessage(order) })
        setOutputMessage('Share sheet completed. Confirm sending in WhatsApp; this app cannot verify delivery.')
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') setOutputMessage('Sharing cancelled. No send was confirmed.')
      else setOutputError(error instanceof Error ? error.message : 'Could not share bill. Download it and attach it manually.')
    } finally { outputLocked.current = false; setOutput(null) }
  }
  function openWhatsApp() {
    setOutputError(''); setOutputMessage('')
    try {
      const recipient = billWhatsAppRecipient(order)
      const message = billWhatsAppMessage(order)
      const opened = window.open('about:blank', '_blank')
      if (!opened) throw new Error('WhatsApp could not open. Allow pop-ups and retry.')
      opened.opener = null
      opened.location.href = `https://wa.me/${recipient}?text=${encodeURIComponent(message)}`
      setOutputMessage(`WhatsApp chat requested for +${recipient}. If it did not open, allow pop-ups. Attach the downloaded bill manually; this chat button sends text only.`)
    } catch (error) { setOutputError(error instanceof Error ? error.message : 'Could not open WhatsApp.') }
  }
  const exportBill = async (kind: 'print' | 'image' | 'jpeg' | 'pdf') => {
    if (outputLocked.current) return
    if (!paper.current || !styles.current) { setOutputError('The bill is not ready. Reopen it and try again.'); return }
    outputLocked.current = true
    setOutput(kind)
    setOutputError('')
    setOutputMessage('')
    try {
      if (kind === 'print') printOfflineBill(paper.current, styles.current.textContent || '', `Poshakh bill ${order.orderNumber}`)
      else if (kind === 'pdf') await saveOfflineBillPdf(paper.current, order.orderNumber)
      else if (kind === 'jpeg') await saveOfflineBillJpeg(paper.current, order.orderNumber)
      else await saveOfflineBillImage(paper.current, order.orderNumber)
      setOutputMessage(kind === 'image' ? 'PNG download started.' : kind === 'jpeg' ? 'JPEG download started. Attach the image in WhatsApp.' : kind === 'pdf' ? 'PDF download started. Open the file to print, save or share.' : 'Print view opened. Tap Print in that view. If your browser does not support printing, use Download PDF here.')
    } catch (error) {
      setOutputError(error instanceof Error ? error.message : 'Could not export the bill. Please try again.')
    } finally {
      outputLocked.current = false
      setOutput(null)
    }
  }
  const date = order.createdAt ? new Date(order.createdAt) : null
  const total = order.totalBill ?? order.totalAmount ?? 0
  const paid = order.advancePaid ?? order.paidAmount ?? 0
  const balance = order.status === 'Cancelled' ? 0 : Math.max(0, Math.round((Number(total) - Number(paid)) * 100) / 100)
  const status = order.status === 'Cancelled' ? 'Cancelled' : balance > 0 ? 'Part payment' : 'Paid in full'
  const drawings = (order.garments || []).filter(garment => garment.measurementBook || garment.instructions?.trim() || Object.values(garment.measurements || {}).some(value => String(value).trim()) || garment.designPhotos?.length || garment.customerFabricPhotos?.length || garment.measurementPhotos?.length || garment.samplePhotos?.length)
  const drawing = drawings[drawingIndex]
  const material = order.items.find(item => drawing?.materialLineId && item.id === drawing.materialLineId)
  const fabricImage = drawing?.fabricPhotoUrl || material?.imageUrl
  const drawingReferences = drawing ? [
    ...(drawing.samplePhotos || []).map((src, index) => ({ src, label: `customer sample ${index + 1}`, kind: 'sample' as const })),
    ...(drawing.designPhotos || []).map((src, index) => ({ src, label: `design reference ${index + 1}`, kind: 'design' as const })),
    ...(drawing.customerFabricPhotos || []).map((src, index) => ({ src, label: `customer fabric ${index + 1}`, kind: 'fabric' as const })),
    ...(drawing.measurementPhotos || []).map((src, index) => ({ src, label: `measurement sheet ${index + 1}`, kind: 'measurement' as const })),
    ...(drawing.materials || []).filter(reference => reference.sourceImageUrl).map(reference => ({ src: reference.sourceImageUrl!, label: reference.sourceItemName || 'purchased fabric', kind: 'fabric' as const })),
    ...(drawing.sourceImageUrl && !drawing.materials?.length ? [{ src: drawing.sourceImageUrl, label: drawing.sourceItemName || 'purchased fabric', kind: 'fabric' as const }] : []),
    ...(fabricImage ? [{ src: fabricImage, label: drawing.fabricName || material?.itemName || 'fabric', kind: 'fabric' as const }] : []),
  ] : []

  const referencesFor = (garment: NonNullable<OfflineBill['garments']>[number]): DrawingReference[] => {
    const linkedMaterial = order.items.find(item => garment.materialLineId && item.id === garment.materialLineId)
    const linkedFabricImage = garment.fabricPhotoUrl || linkedMaterial?.imageUrl
    return [
      ...(garment.samplePhotos || []).map((src, index) => ({ src, label: `customer sample ${index + 1}`, kind: 'sample' as const })),
      ...(garment.designPhotos || []).map((src, index) => ({ src, label: `design reference ${index + 1}`, kind: 'design' as const })),
      ...(garment.customerFabricPhotos || []).map((src, index) => ({ src, label: `customer fabric ${index + 1}`, kind: 'fabric' as const })),
      ...(garment.measurementPhotos || []).map((src, index) => ({ src, label: `measurement sheet ${index + 1}`, kind: 'measurement' as const })),
      ...(garment.materials || []).filter(reference => reference.sourceImageUrl).map(reference => ({ src: reference.sourceImageUrl!, label: reference.sourceItemName || 'purchased fabric', kind: 'fabric' as const })),
      ...(garment.sourceImageUrl && !garment.materials?.length ? [{ src: garment.sourceImageUrl, label: garment.sourceItemName || 'purchased fabric', kind: 'fabric' as const }] : []),
      ...(linkedFabricImage ? [{ src: linkedFabricImage, label: garment.fabricName || linkedMaterial?.itemName || 'fabric', kind: 'fabric' as const }] : []),
    ]
  }
  const buildPacket = async (kind: 'customer' | 'poshakh' | 'tailor' | 'all'): Promise<File> => {
    const copies: DrawingCopy[] = kind === 'all' ? ['customer', 'poshakh', 'tailor'] : [kind]
    const parts: File[] = kind === 'tailor' ? [] : [await createNativeBillPdf(order, money)]
    for (const copy of copies) {
      for (const garment of drawings) {
        parts.push(await createDrawingCopyPdf({
          copy, format: 'landscape',
          book: garment.measurementBook || { version: 1, layout: 'landscape', background: 'lined', strokes: [], images: [] },
          references: referencesFor(garment),
          logoUrl: new URL('/drawing-copy-logo.png', window.location.origin).href,
          details: {
            type: garment.type || 'Garment', measurements: garment.measurements || {}, unit: garment.measurementUnit || 'in', confirmed: !!garment.measurementsConfirmed,
            instructions: garment.instructions || '', customerName: order.customerName, orderNumber: order.orderNumber,
            slipCode: copy === 'tailor' && order.id && garment.id ? tailorSlipCode(order.id, garment.id) : undefined,
            orderDate: order.orderDate, takenBy: orderTakenBy(order), dueDate: garment.dueDate, quantity: garment.quantity,
            fabric: tailoringFabricLabel(garment), addons: garment.addons,
            ...(garment.serviceCharge !== undefined || garment.addonCharges !== undefined ? { garmentCharge: Number(garment.serviceCharge || 0) + Number(garment.addonCharges || 0) } : {}),
            billTotal: Number(total), paid: Number(paid), ...(order.status === 'Cancelled' ? { balanceDue: 0 } : {}),
          },
        }))
      }
    }
    const label = kind === 'all' ? 'All copies' : kind === 'customer' ? 'Customer packet' : kind === 'tailor' ? 'Tailor packet' : 'Poshakh packet'
    return mergePdfFiles(parts, `${label} - ${order.customerName || 'Customer'} - ${order.orderNumber}.pdf`.replace(/[\\/:*?"<>|]+/g, ' '))
  }
  const downloadPacket = async (kind: 'customer' | 'poshakh' | 'tailor' | 'all') => {
    if (outputLocked.current) return
    outputLocked.current = true; setOutput('packet'); setOutputError(''); setOutputMessage('')
    try {
      const file = await buildPacket(kind)
      const url = URL.createObjectURL(file)
      const link = document.createElement('a'); link.href = url; link.download = file.name
      document.body.appendChild(link); link.click(); link.remove()
      setTimeout(() => URL.revokeObjectURL(url), 60_000)
      setPacketFile({ file, signature, kind })
      setOutputMessage(`${file.name} downloaded: bill first, then every tailoring copy in one PDF. Tap Share packet to send it, or open it in Files/Canon PRINT to print all pages.`)
    } catch (error) {
      setOutputError(error instanceof Error ? error.message : 'Could not prepare the combined packet.')
    } finally { outputLocked.current = false; setOutput(null) }
  }
  const sharePacket = async (kind: 'customer' | 'poshakh' | 'tailor' | 'all') => {
    if (outputLocked.current) return
    outputLocked.current = true; setOutput('packet'); setOutputError(''); setOutputMessage('')
    try {
      if (!packetFile || packetFile.signature !== signature || packetFile.kind !== kind) {
        const file = await buildPacket(kind)
        if (!navigator.share || !navigator.canShare?.({ files: [file] })) throw new Error('This browser cannot share PDF files. Download the packet and attach it manually.')
        setPacketFile({ file, signature, kind })
        setOutputMessage('Combined packet ready. Tap Share packet again to choose WhatsApp/Canon PRINT.')
      } else {
        await navigator.share({ files: [packetFile.file], title: packetFile.file.name })
        setOutputMessage('Share sheet completed.')
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') setOutputMessage('Sharing cancelled.')
      else setOutputError(error instanceof Error ? error.message : 'Could not share the combined packet.')
    } finally { outputLocked.current = false; setOutput(null) }
  }

  const buildJobPacket = async (garment: NonNullable<OfflineBill['garments']>[number], index: number, copy: DrawingCopy): Promise<File> => {
    const garmentCharge = Number(garment.serviceCharge || 0) + Number(garment.addonCharges || 0)
    // Partial delivery: this receipt is only for this job, with the advance
    // applied and money collected for this job, not the whole combined bill.
    const allocation = jobPaymentSummary(order.jobPaymentAllocations?.length ? order : savedBill)
    const bucket = garment.id ? allocation.buckets.find(entry => entry.jobId === garment.id) : undefined
    const jobTotal = bucket ? bucket.charge : garmentCharge
    const jobPaid = bucket ? bucket.allocatedPaid : 0
    const otherBalance = allocation.buckets.filter(entry => entry.jobId !== garment.id)
      .reduce((sum, entry) => sum + entry.balance, 0)
    const jobBill: OfflineBill = {
      ...order,
      billKind: 'tailoring',
      combinedFrom: undefined,
      items: [
        { itemName: `${garment.type || 'Garment'} tailoring${Number(garment.quantity) > 1 ? ` x ${garment.quantity}` : ''}`, price: Number(garment.serviceCharge || 0), qty: 1, lineType: 'service' },
        ...(Number(garment.addonCharges) > 0 ? [{ itemName: garment.addons?.length ? garment.addons.join(', ') : `${garment.type || 'Garment'} add-ons`, price: Number(garment.addonCharges), qty: 1, lineType: 'service' as const }] : []),
      ],
      discountTotal: bucket?.discountShare || 0,
      totalBill: jobTotal, totalAmount: jobTotal, advancePaid: jobPaid, paidAmount: jobPaid,
      balanceDue: Math.max(0, jobTotal - jobPaid), balanceAmount: Math.max(0, jobTotal - jobPaid),
    }
    const parts: File[] = []
    if (copy !== 'tailor') parts.push(await createNativeBillPdf(jobBill, money, {
      totalLabel: 'Total for this tailoring job only',
      noteLines: [
        'This bill is for this tailoring job only.',
        ...(otherBalance > 0 ? [`Other jobs on bill ${order.orderNumber} (${money(otherBalance)}) are payable separately when taken.`] : []),
      ],
    }))
    parts.push(await createDrawingCopyPdf({
      copy, format: 'landscape',
      book: garment.measurementBook || { version: 1, layout: 'landscape', background: 'lined', strokes: [], images: [] },
      references: referencesFor(garment),
      logoUrl: new URL('/drawing-copy-logo.png', window.location.origin).href,
      details: {
        type: garment.type || 'Garment', measurements: garment.measurements || {}, unit: garment.measurementUnit || 'in', confirmed: !!garment.measurementsConfirmed,
        instructions: garment.instructions || '', customerName: order.customerName, orderNumber: order.orderNumber,
        slipCode: copy === 'tailor' && order.id && garment.id ? tailorSlipCode(order.id, garment.id) : undefined,
        orderDate: order.orderDate, takenBy: orderTakenBy(order), dueDate: garment.dueDate, quantity: garment.quantity,
        fabric: tailoringFabricLabel(garment), addons: garment.addons, garmentCharge,
        billTotal: Number(total), paid: Number(paid), ...(order.status === 'Cancelled' ? { balanceDue: 0 } : {}),
      },
    }))
    const label = copy === 'tailor' ? 'Tailor' : copy === 'customer' ? 'Customer' : 'Poshakh'
    return mergePdfFiles(parts, `${label} - ${garment.type || 'Garment'} job ${index + 1} - ${order.customerName || 'Customer'} - ${order.orderNumber}.pdf`.replace(/[\\/:*?"<>|]+/g, ' '))
  }
  const runPacket = async (kind: string, build: () => Promise<File>, mode: 'download' | 'share' | 'canon') => {
    if (outputLocked.current) return
    outputLocked.current = true; setOutput('packet'); setOutputError(''); setOutputMessage('')
    try {
      if (mode === 'share' && packetFile?.signature === signature && packetFile.kind === kind) {
        await navigator.share({ files: [packetFile.file], title: packetFile.file.name })
        setOutputMessage('Share sheet completed.')
        return
      }
      const file = await build()
      setPacketFile({ file, signature, kind })
      if (mode === 'share') {
        if (!navigator.share || !navigator.canShare?.({ files: [file] })) throw new Error('This browser cannot share PDF files. Download the PDF and attach it manually.')
        setOutputMessage(`${file.name} ready. Tap Share PDF again to choose WhatsApp/Canon PRINT.`)
      } else if (mode === 'canon') {
        const url = URL.createObjectURL(file)
        const opened = window.open(url, '_blank')
        if (!opened) throw new Error('PDF could not open. Allow pop-ups, or use Download PDF then Canon PRINT > Document Print.')
        setTimeout(() => URL.revokeObjectURL(url), 300_000)
        setOutputMessage('PDF opened. In Safari tap Share and choose PRINT (More/Edit Actions to enable PRINT if hidden). If PRINT does not appear, Save to Files, then Canon PRINT > Document Print. A4 landscape, Fit entire page, print all pages.')
      } else {
        const url = URL.createObjectURL(file)
        const link = document.createElement('a'); link.href = url; link.download = file.name
        document.body.appendChild(link); link.click(); link.remove()
        setTimeout(() => URL.revokeObjectURL(url), 60_000)
        setOutputMessage(`${file.name} downloaded. Open it in Files/Canon PRINT to print all pages, or tap Share PDF to send it.`)
      }
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') setOutputMessage('Sharing cancelled.')
      else setOutputError(error instanceof Error ? error.message : 'Could not prepare the PDF.')
    } finally { outputLocked.current = false; setOutput(null) }
  }

  const jobSummary = jobPaymentSummary(order.jobPaymentAllocations?.length ? order : savedBill)
  const selectedGarment = jobChoice === 'all' ? null : drawings[jobChoice]
  const copyLabel = copyChoice === 'all' ? 'All copies' : copyChoice === 'customer' ? 'Customer' : copyChoice === 'poshakh' ? 'Poshakh' : 'Tailor'
  const buildSelected = async (): Promise<File> => {
    if (jobChoice === 'all' || !selectedGarment) return buildPacket(copyChoice)
    if (copyChoice !== 'all') return buildJobPacket(selectedGarment, jobChoice, copyChoice)
    const parts = [await buildJobPacket(selectedGarment, jobChoice, 'customer'), await buildJobPacket(selectedGarment, jobChoice, 'poshakh'), await buildJobPacket(selectedGarment, jobChoice, 'tailor')]
    return mergePdfFiles(parts, `All copies - ${selectedGarment.type || 'Garment'} job ${jobChoice + 1} - ${order.customerName || 'Customer'} - ${order.orderNumber}.pdf`.replace(/[\\/:*?"<>|]+/g, ' '))
  }
  const selectedKind = `${copyChoice}-${jobChoice === 'all' ? 'all-jobs' : `job-${jobChoice}`}`
  const openPreview = () => {
    const index = jobChoice === 'all' ? 0 : jobChoice
    setDrawingIndex(index)
    setDrawingCopy(copyChoice === 'all' ? 'customer' : copyChoice)
  }
  return createPortal(
    <div className="offline-bill-overlay" role="dialog" aria-modal="true" aria-label={`Bill ${order.orderNumber}`}>
      <style ref={styles}>{`
        .offline-bill-overlay { position: fixed; inset: 0; z-index: 200; height: 100dvh; overflow-y: auto; -webkit-overflow-scrolling: touch; overscroll-behavior: contain; touch-action: pan-y; background: rgba(3,20,15,.94); padding: 24px 12px calc(24px + env(safe-area-inset-bottom)); color: #183c30; font-family: Arial, sans-serif; }
        .offline-bill-overlay * { box-sizing: border-box; }
        .offline-bill-actions { position: sticky; top: 0; z-index: 1; max-width: 640px; margin: 0 auto 16px; padding: 8px; background: #0a241b; border-radius: 8px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; }
        .offline-bill-actions button { min-height: 44px; padding: 10px 16px; border: 1px solid #719083; border-radius: 8px; color: #faf7ef; background: transparent; cursor: pointer; font-size: 13px; }
        .offline-bill-actions button:first-child { background: #d5e7a0; border-color: #d5e7a0; color: #163d2d; font-weight: 700; }
        .offline-bill-actions button:focus-visible { outline: 3px solid #d5e7a0; outline-offset: 3px; }
        .offline-bill-actions button:disabled { opacity: .6; cursor: wait; }
        .offline-bill-output-message { width: 100%; margin: 0; color: #faf7ef; font-size: 13px; }
        .offline-bill-output-error { color: #ffb7b7; }
        .offline-bill-drawings { width: 100%; padding: 12px; border: 1px solid #416b55; border-radius: 12px; color: #faf7ef; }
        .offline-bill-drawings p { margin: 0 0 8px; font-size: 13px; }
        .offline-bill-drawings label { display: block; margin-bottom: 8px; font-size: 13px; }
        .offline-bill-drawings select { min-height: 44px; margin-left: 8px; padding: 8px; max-width: 100%; background: #0a241b; border: 1px solid #719083; border-radius: 8px; color: #faf7ef; }
        .offline-bill-drawings-buttons { display: flex; flex-wrap: wrap; gap: 8px; }
        .offline-bill-actions .offline-bill-drawings button:first-child { background: transparent; border-color: #719083; color: #faf7ef; }

        .offline-bill-drawings h3 { margin: 16px 0 8px; font-size: 15px; }
        .offline-bill-drawings h3:first-of-type { margin-top: 4px; }
        .choice-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 8px; }
        .choice-grid button, .job-card { min-height: 52px; text-align: left; border-radius: 12px !important; font-size: 15px !important; }
        .choice-grid button[aria-pressed="true"], .job-card[aria-pressed="true"] { background: #d5e7a0 !important; color: #163d2d !important; font-weight: 700; border-color: #d5e7a0 !important; }
        .job-card { width: 100%; margin-bottom: 8px; line-height: 1.45; }
        .job-card small { display: block; opacity: .8; font-size: 12px; }
        .action-grid { display: grid; grid-template-columns: repeat(2, minmax(0,1fr)); gap: 8px; }
        .action-grid button { min-height: 52px; font-size: 15px !important; border-radius: 12px !important; }
        .action-grid .primary { background: #d5e7a0 !important; color: #163d2d !important; font-weight: 700; }
        .sticky-summary { position: sticky; bottom: 0; margin: 14px -12px -12px; padding: 12px; background: #d5e7a0; color: #163d2d; font-weight: 700; border-radius: 0 0 12px 12px; font-size: 14px; }
        @media (max-width: 420px) { .choice-grid, .action-grid { grid-template-columns: 1fr 1fr; } }
        .offline-bill-paper { max-width: 640px; margin: 0 auto; background: #faf8f1; padding: 36px; border-top: 5px solid #18553d; box-shadow: 0 20px 70px #0005; }
        .offline-bill-paper p, .offline-bill-paper h2, .offline-bill-paper dl, .offline-bill-paper dd { margin: 0; }
        .offline-bill-brand { text-align: center; padding-bottom: 24px; border-bottom: 1px solid #becbbd; }
        .offline-bill-logo { width: 56px; height: 56px; object-fit: contain; margin: 0 auto 8px; display: block; mix-blend-mode: multiply; }
        .offline-bill-wordmark { font-family: Georgia, serif; font-size: 36px; font-weight: 400; letter-spacing: .2em; padding-left: .2em; line-height: 1.2; }
        .offline-bill-eyebrow { font-size: 10px; font-weight: 700; letter-spacing: .17em; text-transform: uppercase; color: #536c5d; }
        .offline-bill-brand .offline-bill-eyebrow { margin-top: 10px; }
        .offline-bill-meta { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; padding: 22px 0; border-bottom: 1px dashed #aebdad; }
        .offline-bill-reference { font-size: 16px; font-weight: 700; margin-top: 6px !important; overflow-wrap: anywhere; }
        .offline-bill-date { color: #536c5d; font-size: 12px; margin-top: 7px !important; line-height: 1.5; }
        .offline-bill-status { font-size: 11px; font-weight: 700; border: 1px solid #adbca4; border-radius: 30px; padding: 7px 11px; white-space: nowrap; }
        .offline-bill-customer { padding: 22px 0; }
        .offline-bill-customer strong { display: block; font-family: Georgia, serif; font-size: 22px; font-weight: 400; margin: 7px 0; overflow-wrap: anywhere; }
        .offline-bill-phone { font-size: 13px; color: #536c5d; }
        .offline-bill-columns, .offline-bill-item-heading { display: flex; justify-content: space-between; gap: 16px; }
        .offline-bill-columns { border-top: 1px solid #becbbd; border-bottom: 1px solid #becbbd; padding: 11px 0; }
        .offline-bill-item { padding: 17px 0; border-bottom: 1px solid #dce1d4; break-inside: avoid; }
        .offline-bill-item-name { font-size: 15px; line-height: 1.5; overflow-wrap: anywhere; min-width: 0; }
        .offline-bill-item-amount { flex-shrink: 0; font-size: 18px; font-weight: 700; font-variant-numeric: tabular-nums; line-height: 1.5; }
        .offline-bill-item-detail { color: #536c5d; font-size: 12px; line-height: 1.6; margin-top: 5px !important; }
        .offline-bill-barcode { font-family: monospace; font-size: 10px; line-height: 1.6; color: #536c5d; overflow-wrap: anywhere; margin-top: 5px !important; }
        .offline-bill-recovery { font-size: 11px; color: #795b22; line-height: 1.5; margin-top: 6px !important; }
        .offline-bill-totals { margin-top: 24px !important; display: grid; grid-template-columns: minmax(0,1fr) auto; align-items: baseline; gap: 13px 16px; font-size: 13px; font-variant-numeric: tabular-nums; }
        .offline-bill-totals dd { text-align: right; font-size: 18px; }
        .offline-bill-total-label, .offline-bill-totals .offline-bill-total-value { font-family: Georgia, serif; font-size: 30px; padding-bottom: 12px; border-bottom: 1px solid #becbbd; }
        .offline-bill-balance { font-weight: 700; }
        .offline-bill-payment { margin-top: 18px !important; padding-top: 14px; border-top: 1px dashed #aebdad; font-size: 12px; color: #536c5d; }
        .offline-bill-notes { margin-top: 20px; font-size: 12px; line-height: 1.6; white-space: pre-wrap; overflow-wrap: anywhere; }
        .offline-bill-footer { margin-top: 30px; border-top: 1px solid #becbbd; padding-top: 24px; text-align: center; break-inside: avoid; }
        .offline-bill-footer-title { font-family: Georgia, serif; font-size: 21px; }
        .offline-bill-footer-copy { font-size: 12px; line-height: 1.7; color: #536c5d; margin-top: 8px !important; }
        .offline-bill-contact { margin-top: 14px; display: grid; gap: 6px; font-size: 12px; line-height: 1.6; }
        .offline-bill-contact a { color: inherit; text-decoration: none; overflow-wrap: anywhere; }
        .offline-bill-contact a:hover { text-decoration: underline; }
        .offline-bill-website-qr { display: block; width: 112px; height: 112px; margin: 16px auto 6px; background: white; }
        @media (max-width: 700px) {
          /* The actions panel is taller than half the phone screen; keeping it
             sticky pinned it over the bill so scrolling never revealed the
             receipt. Let it scroll away with the page on mobile. */
          .offline-bill-overlay { padding: 12px 8px calc(16px + env(safe-area-inset-bottom)); }
          .offline-bill-actions { position: static; }
        }
        @media (max-width: 420px) {
          .offline-bill-paper { padding: 24px 18px; }
          .offline-bill-wordmark { font-size: 30px; }
          .offline-bill-total-label, .offline-bill-totals .offline-bill-total-value { font-size: 26px; }
        }
        @media print {
          body > *:not(.offline-bill-overlay) { display: none !important; }
          .offline-bill-overlay { position: static !important; overflow: visible !important; background: white !important; padding: 0 !important; color: black; }
          .offline-bill-paper { width: 100%; max-width: 170mm !important; border: 0 !important; padding: 0 !important; box-shadow: none; background: white; }
          .offline-bill-actions { display: none !important; }
          .offline-bill-paper * { color: black !important; }
          .offline-bill-logo { mix-blend-mode: normal; }
        }
      `}</style>
      <div className="offline-bill-actions">
        <button type="button" disabled={output !== null} onClick={() => void exportBill('print')}>{output === 'print' ? 'Preparing print…' : 'Print / Save PDF'}</button>
        <button type="button" disabled={output !== null} onClick={() => void exportBill('pdf')}>{output === 'pdf' ? 'Preparing PDF…' : 'Download PDF'}</button>
        <button type="button" disabled={output !== null} onClick={() => void exportBill('image')}>{output === 'image' ? 'Saving image…' : 'Save as image (PNG)'}</button>
        <button type="button" disabled={output !== null} onClick={() => void exportBill('jpeg')}>{output === 'jpeg' ? 'Preparing JPEG…' : 'Download JPEG'}</button>
        <button type="button" disabled={output !== null} onClick={openWhatsApp}>Send to WhatsApp</button>
        <label style={{ color: '#faf7ef', fontSize: 13 }}>Attachment <select aria-label="Bill attachment format" value={shareFormat} disabled={output !== null} onChange={event => { setShareFormat(event.target.value === 'PDF' ? 'PDF' : 'JPEG'); setOutputMessage(''); setOutputError('') }} style={{ minHeight: 44, background: '#0a241b', color: '#faf7ef', border: '1px solid #719083', borderRadius: 8, padding: 8 }}><option>JPEG</option><option>PDF</option></select></label>
        <button type="button" disabled={output !== null} onClick={() => void shareBill()}>{output === 'share' ? 'Preparing / sharing…' : shareFile?.signature === signature && shareFile.format === shareFormat ? `Share bill ${shareFormat}` : 'Prepare bill to share'}</button>
        <button type="button" disabled={output !== null} onClick={onClose}>Close bill</button>
        {combinedBill ? <label style={{ width: '100%', color: '#163d2d', background: combined ? '#d5e7a0' : '#faf7ef', fontSize: 15, fontWeight: 700, display: 'flex', alignItems: 'center', gap: 10, minHeight: 56, padding: '10px 14px', borderRadius: 10, cursor: 'pointer' }}>
          <input type="checkbox" checked={combined} disabled={output !== null} onChange={event => { setCombined(event.target.checked); setShareFile(null); setOutputMessage(''); setOutputError('') }} style={{ width: 24, height: 24, flexShrink: 0 }} />
          <span>Consolidated bill (products + tailoring)<br /><span style={{ fontSize: 13, fontWeight: 400 }}>Includes {savedBill.orderNumber} + {extraBills.map(bill => bill.orderNumber).join(', ')} · untick for this bill only</span></span>
        </label> : savedBill.id && savedBill.status !== 'Cancelled' && <p className="offline-bill-output-message" role="status">
          {linkedState === 'loading' ? 'Checking for linked product / tailoring bills to consolidate…'
            : linkedState === 'error' ? <>Could not check for linked bills. <button type="button" onClick={() => setLinkedRetry(value => value + 1)}>Retry</button></>
            : linkedState === 'done' ? (candidateBills.length ? 'No linked bill yet — tick a bill below to consolidate.' : 'No linked product / tailoring bill found to consolidate with this bill.') : ''}
        </p>}
        {candidateBills.length > 0 && <section style={{ width: '100%', padding: 12, border: '1px solid #416b55', borderRadius: 12, color: '#faf7ef' }} aria-label="Add another bill to consolidate">
          <p style={{ margin: '0 0 4px', fontSize: 15, fontWeight: 700 }}>Add another bill of this customer</p>
          <p style={{ margin: '0 0 10px', fontSize: 13 }}>Same phone number, not linked yet. Tick the bill(s) to include in one consolidated bill.</p>
          {candidateBills.map(bill => <label key={bill.id || bill.orderNumber} style={{ display: 'flex', alignItems: 'center', gap: 10, minHeight: 52, padding: '8px 10px', marginBottom: 8, borderRadius: 10, cursor: 'pointer', fontSize: 14, background: bill.id && pickedIds.includes(bill.id) ? '#d5e7a0' : 'rgba(250,247,239,.08)', color: bill.id && pickedIds.includes(bill.id) ? '#163d2d' : '#faf7ef' }}>
            <input type="checkbox" checked={!!bill.id && pickedIds.includes(bill.id)} disabled={output !== null || !bill.id} onChange={event => { setPickedIds(ids => event.target.checked ? [...ids, bill.id!] : ids.filter(id => id !== bill.id)); if (event.target.checked) setCombined(true); setShareFile(null); setOutputMessage(''); setOutputError('') }} style={{ width: 24, height: 24, flexShrink: 0 }} />
            <span><strong>{bill.orderNumber}</strong> · {bill.billKind === 'tailoring' ? 'Tailoring' : 'Products'}{bill.orderDate ? ` · ${bill.orderDate}` : ''} · {money(Number(bill.totalBill ?? bill.totalAmount ?? 0))}<br /><span style={{ fontSize: 12 }}>{bill.customerName}</span></span>
          </label>)}
        </section>}
        {(drawings.length > 0 || order.billKind === 'tailoring') && <section className="offline-bill-drawings" aria-label="Print or share copies">
          <p style={{ fontSize: 17 }}><strong>Print / share copies</strong></p>
          {drawings.length ? <>
            <h3>1 · Who is this copy for?</h3>
            <div className="choice-grid">
              {([['customer','Customer'],['poshakh','Poshakh'],['tailor','Tailor'],['all','All copies']] as const).map(([value,label]) =>
                <button key={value} type="button" aria-pressed={copyChoice === value} disabled={output !== null} onClick={() => setCopyChoice(value)}>{label}</button>)}
            </div>
            <h3>2 · Which jobs?</h3>
            <button type="button" className="job-card" aria-pressed={jobChoice === 'all'} disabled={output !== null} onClick={() => setJobChoice('all')}>
              All jobs — one combined packet<small>Bill first, then every tailoring job · {order.orderNumber}</small>
            </button>
            {drawings.map((garment, index) => {
              const bucket = garment.id ? jobSummary.buckets.find(entry => entry.jobId === garment.id) : undefined
              const jobBalance = bucket ? bucket.balance : Math.max(0, Number(garment.serviceCharge || 0) + Number(garment.addonCharges || 0))
              return <button key={garment.id || index} type="button" className="job-card" aria-pressed={jobChoice === index} disabled={output !== null} onClick={() => setJobChoice(index)}>
                {index + 1}. {garment.type || 'Garment'}<small>{order.orderNumber} · {(garment as { tailoringStage?: string }).tailoringStage || garment.status || 'Pending'} · Balance {money(jobBalance)}</small>
              </button>
            })}
            <h3>3 · What do you want to do?</h3>
            <div className="action-grid">
              <button type="button" className="primary" disabled={output !== null} onClick={() => void runPacket(selectedKind, buildSelected, 'download')}>{output === 'packet' ? 'Preparing PDF…' : 'Download PDF'}</button>
              <button type="button" disabled={output !== null} onClick={() => void runPacket(selectedKind, buildSelected, 'share')}>Share PDF</button>
              <button type="button" disabled={output !== null} onClick={() => void runPacket(selectedKind, buildSelected, 'canon')}>Open PDF for Canon PRINT</button>
              <button type="button" disabled={output !== null} onClick={openPreview}>Print preview</button>
            </div>
            <p style={{ margin: '10px 0 0', opacity: .85 }}>Internal notes never print. Tailor copies omit prices. One job = only that job’s bill and balance.</p>
            <div className="sticky-summary">Selected: {copyLabel} copy · {jobChoice === 'all' ? 'All jobs combined' : `${jobChoice + 1}. ${selectedGarment?.type || 'Garment'} only`}</div>
          </> : <p>No saved drawing or garment instructions for this order yet.</p>}
        </section>}
        <p className="offline-bill-output-message" style={{ textAlign: 'center', opacity: .85 }}>Scroll down to see the full bill ↓</p>
        {outputError && <p role="alert" className="offline-bill-output-message offline-bill-output-error">{outputError}</p>}
        {outputMessage && <p role="status" className="offline-bill-output-message">{outputMessage}</p>}
      </div>
      <section ref={paper} className="offline-bill-paper">
        <header className="offline-bill-brand">
          <img src="/poshakh-logo.png" alt="" className="offline-bill-logo" width={56} height={56} />
          <h2 className="offline-bill-wordmark">POSHAKH</h2>
          <p className="offline-bill-eyebrow">{order.storeName || `Poshakh ${(order.storeId || 'fc').toUpperCase()} Offline`}</p>
        </header>
        <div className="offline-bill-meta">
          <div>
            <p className="offline-bill-eyebrow">{order.combinedFrom ? 'Combined receipt · products + tailoring' : order.billKind === 'tailoring' ? 'Tailoring receipt' : 'Sales receipt'}</p>
            <p className="offline-bill-reference">{order.orderNumber}</p>
            {order.relatedProductOrderNumber && <p className="offline-bill-small">Material from product bill {order.relatedProductOrderNumber}</p>}
            {order.orderDate && <p className="offline-bill-date">Order date: {new Date(`${order.orderDate}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', dateStyle: 'medium' })}</p>}
            {date && !Number.isNaN(date.getTime()) && <p className="offline-bill-date">{date.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })}</p>}
          </div>
          <span className="offline-bill-status">{status}</span>
        </div>
        <div className="offline-bill-customer">
          <p className="offline-bill-eyebrow">Prepared for</p>
          <strong>{order.customerName}</strong>
          {(order.phone || order.customerPhone) && <p className="offline-bill-phone">{order.phone || order.customerPhone}</p>}
          {order.address && <p className="offline-bill-phone" style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{order.address}</p>}
        </div>
        <div className="offline-bill-columns offline-bill-eyebrow"><span>Your selection</span><span>Amount</span></div>
        <div>
          {order.items.map((item, index) => <div key={index} className="offline-bill-item">
            {item.group && <p className="offline-bill-eyebrow" style={{ marginBottom: 10 }}>{item.group}</p>}
            <div className="offline-bill-item-heading">
              <p className="offline-bill-item-name">{billItemLabel(item)}{item.size && item.size !== 'quantity' ? ` (${item.size})` : ''}</p>
              <p className="offline-bill-item-amount">{money(Number(item.price) * Number(item.qty))}</p>
            </div>
            <p className="offline-bill-item-detail">{item.qty}{item.unitType === 'fabric_roll' ? ' m' : item.lineType === 'service' ? ' service' : item.lineType === 'fabric' ? ' charge' : ' pcs'} x {money(item.price)}</p>
            {(!item.lineType || item.barcodes?.length) && <p className="offline-bill-barcode">Barcode: {item.barcodes?.join(', ') || 'Not recorded'}</p>}
            {item.nameRecovered && <p className="offline-bill-recovery">Name recovered from linked stock; original bill name was missing.</p>}
          </div>)}
        </div>
        <dl className="offline-bill-totals">
          {Number(order.discountTotal) > 0 && <>
            <dt>Subtotal</dt><dd>{money(order.subtotal ?? Number(total) + Number(order.discountTotal))}</dd>
            {Number(order.discount?.offerAmount) > 0 && <><dt>Offer {order.discount?.offer?.code}</dt><dd>−{money(order.discount!.offerAmount)}</dd></>}
            {Number(order.discount?.manualAmount) > 0 && <><dt>Manual discount</dt><dd>−{money(order.discount!.manualAmount)}</dd></>}
            {!order.discount && <><dt>Discount</dt><dd>−{money(order.discountTotal!)}</dd></>}
          </>}
          {order.combinedFrom?.map(part => <Fragment key={part.orderNumber}><dt>{part.billKind === 'tailoring' ? 'Tailoring' : 'Products'} · {part.orderNumber}</dt><dd>{money(part.total)}</dd></Fragment>)}
          <dt className="offline-bill-total-label">Total bill</dt><dd className="offline-bill-total-value">{money(total)}</dd>
          <dt>Amount paid</dt><dd>{money(paid)}</dd>
          <dt className="offline-bill-balance">Balance due</dt><dd className="offline-bill-balance">{money(balance)}</dd>
          {order.status === 'Cancelled' && <><dt>Refunded</dt><dd>{money(order.refundedAmount ?? 0)}</dd></>}
        </dl>
        <p className="offline-bill-payment">Payment method: {order.paymentMode || 'Not recorded'}</p>
        {(order.paymentReceipts || []).filter(receipt => receipt.amount > 0).length > 1 && (order.paymentReceipts || []).filter(receipt => receipt.amount > 0).map((receipt, index) =>
          <p className="offline-bill-payment" key={index}>{receipt.paymentMode || 'Unclassified'}: {money(receipt.amount)}</p>)}
        {/* Order/bill notes are internal staff notes. They must not print or share on customer, tailor or Poshakh copies; garment instructions print on the drawing copies. */}
        <footer className="offline-bill-footer">
          <p className="offline-bill-footer-title">Thank you for choosing Poshakh.</p>
          <p className="offline-bill-footer-copy">Keep this receipt for your records.</p>
          <div className="offline-bill-contact" aria-label="Poshakh contact details">
            <a href="tel:+918484820051">Phone: 8484820051</a>
            <a href="mailto:contact@poshakhfabrics.com">contact@poshakhfabrics.com</a>
            <a href="https://www.poshakhfabrics.com" target="_blank" rel="noopener noreferrer">www.poshakhfabrics.com</a>
          </div>
          <a href="https://www.poshakhfabrics.com" target="_blank" rel="noopener noreferrer" aria-label="Visit the Poshakh website">
            <img src="/poshakh-website-qr.svg" alt="QR code for https://www.poshakhfabrics.com" className="offline-bill-website-qr" width={112} height={112} />
          </a>
          <p className="offline-bill-footer-copy">Scan to explore Poshakh</p>
          <p className="offline-bill-eyebrow" style={{ marginTop: 16 }}>Poshakh - A Legacy of Fabric</p>
        </footer>
      </section>
      {drawing && drawingCopy && <DrawingDialog key={`${drawingIndex}-${drawingCopy}`} value={drawing.measurementBook} references={drawingReferences} readOnly initialCopy={drawingCopy} initialPreview onClose={() => setDrawingCopy(null)} details={{
        type: drawing.type || 'Garment', measurements: drawing.measurements || {}, unit: drawing.measurementUnit || 'in', confirmed: !!drawing.measurementsConfirmed,
        instructions: drawing.instructions || '', customerName: order.customerName, orderNumber: order.orderNumber, slipCode: order.id && drawing.id ? tailorSlipCode(order.id, drawing.id) : undefined, orderDate: order.orderDate, takenBy: orderTakenBy(order),
        dueDate: drawing.dueDate, quantity: drawing.quantity, fabric: tailoringFabricLabel(drawing), addons: drawing.addons,
        ...(drawing.serviceCharge !== undefined || drawing.addonCharges !== undefined ? { garmentCharge: Number(drawing.serviceCharge || 0) + Number(drawing.addonCharges || 0) } : {}),
        ...(order.totalBill !== undefined || order.totalAmount !== undefined ? { billTotal: Number(total) } : {}),
        ...(order.advancePaid !== undefined || order.paidAmount !== undefined ? { paid: Number(paid) } : {}),
        ...(order.status === 'Cancelled' ? { balanceDue: 0 } : {}),
      }} />}
    </div>, document.body,
  )
}
