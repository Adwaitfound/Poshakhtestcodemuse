'use client'

import React, { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { getStitchingMeasurementFields, groupStitchingMeasurements, nextMeasurementInput, stitchingMeasurementLabel } from '@/lib/garment-measurements'
import { orderReceipt, type OfflineBill, type OfflineBillItem } from '@/lib/offline-bill'
import type { CheckoutJob } from '@/lib/unified-checkout'
import { compressImage } from '@/lib/utils'
import ReadymadeBill from './ReadymadeBill'
import MeasurementImageReader from './MeasurementImageReader'
import MeasurementDrawing from './MeasurementDrawing'
import { orderTakenBy, tailoringFabricLabel } from '@/lib/drawing-copy-print'
import { tailorSlipCode } from '@/lib/tailor-slip'
import TailoringJobProgress from './TailoringJobProgress'
import MaterialPhoto from './MaterialPhoto'
import QCPhotoCapture from '../readymade/QCPhotoCapture'
import { TAILORING_STAGES, tailoringStage, type CustomerOrder, type BillKind } from '@/lib/customer-tailoring'
import { orderBusinessDate } from '@/lib/offline-order-dates'
import { orderStitchingStatus, type TailorDispatch, type JobQualityChecks } from '@/lib/stitching-quality'
import { createReadPollingPolicy } from '@/lib/read-polling'
import { withCurrentCustomerName } from '@/lib/offline-customer-names'
import { emptySplitPayment, PAYMENT_MODES, splitPaymentParts } from '@/lib/split-payment'
import { jobPaymentSummary, planJobCollection } from '@/lib/job-payment-allocation'
import CustomerAppSource from './CustomerAppSource'
import { billMoney, quoteEstimateLedger } from '@/lib/order-currency'
import CustomerAppQuotePanel from './CustomerAppQuotePanel'
import OrderGlance, { dueStatus, prettyDate } from './OrderGlance'
import TailorOrderFinance from './TailorOrderFinance'

interface SavedJob extends CheckoutJob {
  materialLineId?: string | null
  fabricName?: string
  fabricPhotoUrl?: string
  sentToTailor?: TailorDispatch
}
const materialName = (job: SavedJob) => tailoringFabricLabel(job)
const PROGRESS_STAGES = TAILORING_STAGES.filter(stage => stage !== 'Rework')
const jobThumb = (job: SavedJob) => job.designPhotos?.[0] || job.materials?.find(material => material.sourceImageUrl)?.sourceImageUrl || job.sourceImageUrl || job.fabricPhotoUrl || job.customerFabricPhotos?.[0]
interface Fulfillment { lineId: string; status: 'Pending' | 'In progress' | 'Ready' | 'Delivered' }
export interface UnifiedSavedOrder extends OfflineBill {
  id: string
  checkoutRevision: number
  items: (OfflineBillItem & { id: string; imageUrl?: string })[]
  garments: SavedJob[]
  fulfillment: Fulfillment[]
  qualityChecks?: Record<string, JobQualityChecks>
  cancellationReason?: string
  customerId?: string
  customerNameProfile?: { id: string; revision: number }
  billKind?: BillKind
  purchaseId?: string
  relatedProductOrderId?: string
}
const input = 'min-h-11 w-full min-w-0 rounded-lg border border-emerald-700 bg-gray-950 px-3 py-2 text-base text-white sm:text-sm'
const button = 'min-h-11 rounded-lg border border-emerald-700 px-3 py-2 text-sm font-bold text-lime-200 disabled:opacity-40'

export default function UnifiedOrderDetail({ order: initial, onClose, onSaved, canCancel, onEdit, canRescheduleDueDate = false, hideMoney = false, showTailorFinance = false }: { order: UnifiedSavedOrder; onClose: () => void; onSaved: () => Promise<void>; canCancel: boolean; onEdit?: (order: UnifiedSavedOrder) => void; canRescheduleDueDate?: boolean; hideMoney?: boolean; showTailorFinance?: boolean }) {
  const [storedOrder, setOrder] = useState(initial)
  const money = billMoney(storedOrder)
  const order = withCurrentCustomerName(storedOrder, initial.customerNameProfile
    ? [{ id: initial.customerNameProfile.id, name: initial.customerName, profileRevision: initial.customerNameProfile.revision }] : [])
  const retainCustomerName = (next: UnifiedSavedOrder) => withCurrentCustomerName(next, order.customerNameProfile
    ? [{ id: order.customerNameProfile.id, name: order.customerName, profileRevision: order.customerNameProfile.revision }] : [])
  const [jobDrafts, setJobDrafts] = useState(initial.garments || [])
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [printing, setPrinting] = useState(false)
  const [payment, setPayment] = useState('')
  const [paymentMode, setPaymentMode] = useState(PAYMENT_MODES.some(mode => mode === order.paymentMode) ? order.paymentMode! : 'Cash')
  const [splitPayment, setSplitPayment] = useState(emptySplitPayment)
  const [jobCollect, setJobCollect] = useState<{ jobId: string; amount: string; mode: string; split: ReturnType<typeof emptySplitPayment>; markDelivered: boolean; customerTook: boolean } | null>(null)
  const [correctionIndex, setCorrectionIndex] = useState<number | null>(null)
  const [correctionReason, setCorrectionReason] = useState('')
  const [mistakeConfirmed, setMistakeConfirmed] = useState(false)
  const [cancel, setCancel] = useState(false)
  const [reason, setReason] = useState('')
  const [stockReturned, setStockReturned] = useState(false)
  const [refundConfirmed, setRefundConfirmed] = useState(false)
  const [step, setStep] = useState(initial.billKind === 'tailoring' ? 1 : 0)
  const dialogRef = useRef<HTMLDivElement>(null)
  useEffect(() => { if (error) dialogRef.current?.scrollTo({ top: 0, behavior: 'smooth' }) }, [error])
  const retry = useRef<{ signature: string; requestId: string } | null>(null)
  const cancelled = order.status === 'Cancelled'
  const appOrder = order.source === 'customer-app'
  const paid = Number(order.advancePaid ?? order.paidAmount ?? 0)
  const total = Number(order.totalBill ?? order.totalAmount ?? 0)
  const unsaved = JSON.stringify(jobDrafts) !== JSON.stringify(order.garments || [])
  const [refreshError, setRefreshError] = useState('')
  const [remoteOrder, setRemoteOrder] = useState<UnifiedSavedOrder | null>(null)
  const current = useRef({ order, unsaved, busy, payment, cancel, correctionIndex })
  current.current = { order, unsaved, busy, payment, cancel, correctionIndex }
  useEffect(() => {
    let active = true
    const policy = createReadPollingPolicy()
    policy.success()
    const refresh = async () => {
      if (current.current.busy || !policy.start(document.visibilityState === 'visible')) return
      const revision = current.current.order.checkoutRevision
      try {
        const response = await fetch(`/api/fc/tailoring?orderId=${encodeURIComponent(initial.id)}`, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(15000) })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not refresh this order')
        if (!active) return
        policy.success()
        setRefreshError('')
        // Never replace edits or a newer local save with an older in-flight read.
        if (current.current.busy || current.current.order.checkoutRevision !== revision) return
        if (result.order.checkoutRevision === revision) {
          if (result.order.customerNameProfile) {
            const refreshed = withCurrentCustomerName(current.current.order, [{
              id: result.order.customerNameProfile.id, name: result.order.customerName, profileRevision: result.order.customerNameProfile.revision,
            }])
            if (refreshed.customerName !== current.current.order.customerName || refreshed.customerNameProfile?.revision !== current.current.order.customerNameProfile?.revision) {
              setOrder(previous => ({ ...previous, customerName: refreshed.customerName, customerNameProfile: refreshed.customerNameProfile }))
            }
          }
          return
        }
        if (current.current.unsaved || current.current.payment || current.current.cancel || current.current.correctionIndex !== null) setRemoteOrder(result.order)
        else { setOrder(result.order); setJobDrafts(result.order.garments || []); setRemoteOrder(null) }
      } catch (failure) {
        policy.failure()
        if (active) setRefreshError(failure instanceof Error ? failure.message : 'Could not refresh this order')
      }
    }
    const timer = window.setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      active = false
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [initial.id])
  const steps = ['Products', 'Garments', 'Payment']
  const visibleSteps = order.billKind === 'tailoring' ? [1, 2] : order.billKind === 'product' ? [0, 2] : [0, 1, 2]
  function goStep(next: number) {
    setStep(next)
    dialogRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }

  async function update(payload: Record<string, unknown>) {
    if (busy) return false
    setError(''); setBusy(true)
    try {
      if (unsaved && !payload.jobUpdates) throw new Error('Save your job references / measurements before changing payment or fulfillment')
      const signature = JSON.stringify({ ...payload, expectedRevision: order.checkoutRevision })
      if (!retry.current || retry.current.signature !== signature) retry.current = { signature, requestId: createUuid() }
      const response = await fetch('/api/fc/checkout', { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, orderId: order.id, requestId: retry.current.requestId, expectedRevision: order.checkoutRevision }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Order was not updated')
      setOrder(retainCustomerName(result.order)); setJobDrafts(result.order.garments || []); setRemoteOrder(null); retry.current = null
      if (!payload.jobUpdates) { setPayment(''); setSplitPayment(emptySplitPayment()); setJobCollect(null); setCancel(false); setCorrectionIndex(null); setCorrectionReason(''); setMistakeConfirmed(false) }
      // The PATCH response already holds the saved order; refresh the list without blocking the modal.
      void onSaved().catch(failure => setError(`Order saved; list refresh failed: ${failure instanceof Error ? failure.message : 'refresh the page'}`))
      return true
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Order was not updated'); return false }
    finally { setBusy(false) }
  }
  function patchJob(id: string, patch: Partial<CheckoutJob>) {
    setJobDrafts(previous => previous.map(job => job.id === id ? { ...job, ...patch } : job))
  }
  function saveJobChanges() {
    if (busy || cancelled || !unsaved) return
    const changes = jobDrafts.filter(draft => JSON.stringify(draft) !== JSON.stringify(order.garments.find(saved => saved.id === draft.id)))
    if (changes.some(draft => draft.measurementsConfirmed && !Object.values(draft.measurements || {}).some(value => value.trim()))) {
      setError('Enter measurements for each confirmed job')
      return
    }
    return update({ action: 'fulfillment', jobUpdates: changes.map(draft => ({ id: draft.id, measurements: draft.measurements, measurementUnit: draft.measurementUnit, measurementsConfirmed: draft.measurementsConfirmed, instructions: draft.instructions, designPhotos: draft.designPhotos, measurementPhotos: draft.measurementPhotos, ...(draft.samplePhotos ? { samplePhotos: draft.samplePhotos } : {}), ...(draft.measurementBook ? { measurementBook: draft.measurementBook } : {}) })) })
  }
  async function addPhotos(job: SavedJob, kind: 'designPhotos' | 'measurementPhotos' | 'samplePhotos', files: FileList | readonly string[] | null) {
    if (!files?.length) return
    setBusy(true); setError('')
    try {
      if ((job[kind]?.length || 0) + files.length > 4) throw new Error('Use up to four photos in each section')
      const images = await Promise.all(Array.from<File | string>(files).map(file => typeof file === 'string' ? file : compressImage(file, kind === 'measurementPhotos' ? 1600 : 1000, kind === 'measurementPhotos' ? 1600 : 1000, 0.8)))
      if (images.some(image => image.length > 2000000)) throw new Error('Photo is too large; crop the reference and retry')
      patchJob(job.id, { [kind]: [...(job[kind] || []), ...images], ...(kind === 'measurementPhotos' ? { measurementsConfirmed: false } : {}) })
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load photos') }
    finally { setBusy(false) }
  }
  const fulfillment = order.fulfillment || []
  function delivery(lineId: string, status: Fulfillment['status']) {
    return update({ action: 'fulfillment', fulfillment: [{ lineId, status }] })
  }
  const statusControl = (lineId: string) => {
    const status = fulfillment.find(line => line.lineId === lineId)?.status || 'Pending'
    return <label className="block text-xs">Fulfillment<select aria-label={`Fulfillment ${lineId}`} disabled={busy || cancelled || status === 'Delivered'} value={status} className={input} onChange={event => void delivery(lineId, event.target.value as Fulfillment['status'])}>
      {(['Pending', 'In progress', 'Ready', 'Delivered'] as const).map(value => <option key={value}>{value}</option>)}
    </select></label>
  }
  return <div role="dialog" aria-modal="true" aria-label="Unified order details" className="fixed inset-0 z-50 flex justify-center bg-black/90 sm:p-4">
    <div className="order-detail-reference flex h-[100dvh] w-full max-w-3xl flex-col overflow-hidden border border-emerald-800 bg-gray-900 text-white sm:h-[calc(100dvh-2rem)] sm:rounded-[2rem]">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-emerald-800/60 px-4 py-3"><div className="min-w-0"><p className="order-detail-kicker">{(order.storeId || '').toUpperCase()} {order.billKind === 'tailoring' ? 'Tailoring order' : order.billKind === 'product' ? 'Product bill' : 'Order'} · {order.orderNumber}</p><h2 className="break-words text-lg font-bold">{order.appMarket === 'GB' && '🇬🇧 '}{order.customerName}</h2><p className="break-words text-xs text-emerald-200">{orderStitchingStatus(order.status || 'Taken', order.garments)}{(order.phone || order.customerPhone) ? ` · ${order.phone || order.customerPhone}` : ''}</p>{order.address && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-emerald-200">{order.address}</p>}</div><button type="button" className={button} disabled={busy} onClick={() => { if (!unsaved || confirm('Discard unsaved job reference changes?')) onClose() }}>Close</button></header>
      <div ref={dialogRef} className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
      {error && <p role="alert" className="rounded-lg bg-red-950 p-3 text-red-200">{error}</p>}
      <div className="order-detail-actions">{!hideMoney && <button type="button" className={button} onClick={() => setPrinting(true)}>Print / view bill</button>}
      {!cancelled && !appOrder && onEdit && <button type="button" disabled={busy} className={`${button} bg-emerald-800`} onClick={() => {
        if (!unsaved || confirm('Discard unsaved job changes and open full order editing?')) onEdit(order)
      }}>Edit order</button>}</div>
      {cancelled && <p className="text-red-200">Cancelled: {order.cancellationReason}.{!hideMoney && <> Refunded {money(Number(order.refundedAmount || 0))}.</>}</p>}
      {showTailorFinance && !cancelled && order.appIntakeKind !== 'quote' && order.billKind !== 'product' && !!order.garments.length &&
        <TailorOrderFinance storeId={order.storeId === 'br' ? 'br' : 'fc'} orderId={order.id} revision={order.checkoutRevision} />}
      {unsaved && <p role="status" className="rounded-lg border border-amber-700 p-2 text-sm text-amber-200">Unsaved job changes retained. Use Save changes below before updating payment or fulfillment.</p>}
      <OrderGlance status={cancelled ? 'Cancelled' : orderStitchingStatus(order.status || 'Taken', order.garments)} statusTone={cancelled ? 'late' : order.status === 'Delivered' ? 'done' : 'ok'} orderedOn={orderBusinessDate(order)} takenBy={orderTakenBy(order)} money={hideMoney ? undefined : money} total={total} paid={paid} cancelled={cancelled}
        jobs={jobDrafts.map(job => ({ id: job.id, type: job.type, quantity: job.quantity, stage: tailoringStage(job, order), steps: PROGRESS_STAGES, dueDate: job.dueDate, thumb: jobThumb(job) }))}
        onJob={job => { goStep(1); window.setTimeout(() => document.getElementById(`order-job-${job.id}`)?.setAttribute('open', ''), 0) }} />
      {refreshError && <p role="status" className="rounded-xl border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900"><strong>Couldn&apos;t refresh this order just now.</strong> Showing the last loaded details; it will retry automatically. <span className="text-amber-800/80">({refreshError})</span></p>}
      {remoteOrder && <div role="status" className="space-y-2 rounded-lg border border-amber-700 p-3 text-sm text-amber-200">
        <p>This order was updated on another device. Your unsaved entries have been kept. Load the latest order before continuing.</p>
        <button type="button" className={button} disabled={busy} onClick={() => {
          if (!confirm('Discard unsaved entries and load the updated order?')) return
          setOrder(remoteOrder); setJobDrafts(remoteOrder.garments || []); setPayment(''); setCancel(false); setCorrectionIndex(null); setCorrectionReason(''); setMistakeConfirmed(false); setRemoteOrder(null); retry.current = null
        }}>Load latest order</button>
      </div>}
      <nav aria-label="Order detail steps" className="order-detail-tabs" style={{ gridTemplateColumns: `repeat(${visibleSteps.length}, minmax(0, 1fr))` }}>
        {visibleSteps.map((index, position) => <button key={index} type="button" disabled={busy} aria-current={step === index ? 'step' : undefined} data-completed={visibleSteps.indexOf(step) > position || undefined} aria-controls={`order-detail-step-${index}`} onClick={() => goStep(index)}>{String(position + 1).padStart(2, '0')} {steps[index]}<span className="block text-xs font-normal">{index === 0 ? `${order.items.length} item(s)` : index === 1 ? `${jobDrafts.length} job(s)` : hideMoney ? 'Record payments' : `${money(Math.max(0, total - paid))} due`}</span></button>)}
      </nav>
      <CustomerAppSource order={order} />
      {appOrder && <div className={`space-y-2 rounded-xl border p-3 text-sm ${order.appMarket === 'GB' ? 'border-fuchsia-400 bg-fuchsia-950/40 text-fuchsia-100' : 'border-sky-400/60 bg-sky-950/30 text-sky-100'}`}>
        <p>{order.appIntakeKind === 'quote' ? 'Quote request only: no sale, payment or stock deduction. Contact the customer to confirm the final design and quote before starting.' : 'Online order: goods and the tailoring deposit are split between linked bills. Confirm the design, customer approval and balance payment before cutting or stitching.'}</p>
        <p>Online payment corrections, refunds and stock changes must be reconciled with Shopify / Razorpay, not entered again as a store sale.</p>
        {!hideMoney && order.appIntakeKind === 'quote' && <p>Working estimate: {money(quoteEstimateLedger(order, Number(order.quoteEstimate || 0)))} (not billed{order.appMarket === 'GB' ? `; Indian price ₹${Number(order.quoteEstimate || 0).toLocaleString('en-IN')} × 3` : ''}).</p>}
      </div>}
      {appOrder && !cancelled && <CustomerAppQuotePanel order={order} hideMoney={hideMoney} onSent={quote => {
        setOrder(retainCustomerName({ ...order, quote, status: 'Quote sent', checkoutRevision: order.checkoutRevision + 1 }))
        void onSaved().catch(() => undefined)
      }} onCancelled={reason => {
        setOrder(retainCustomerName({ ...order, status: 'Cancelled', cancellationReason: reason, checkoutRevision: order.checkoutRevision + 1 }))
        void onSaved().catch(() => undefined)
      }} />}
      <div className="product-step-heading"><span className="product-step-kicker">Order details</span><h3>{step === 0 ? 'Products' : step === 1 ? 'Your garments' : 'Payment'}</h3><p>{step === 0 ? appOrder ? 'Online intake; store inventory has not been deducted again.' : 'Stock was deducted when this bill was saved.' : step === 1 ? 'Review garment details and production progress.' : 'Review the balance and record payments.'}</p></div>
      <section id="order-detail-step-0" hidden={step !== 0} aria-label="Saved stock step" className="order-detail-panel space-y-3"><h3 className="font-bold">Sold stock</h3>
      {!order.items.length && <p className="text-sm text-emerald-200">Customer-material services only. No stock was deducted.</p>}
      {order.items.map(line => <details key={line.id} className="space-y-2 rounded-lg border border-emerald-800 p-3">
        <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">{line.itemName} · {line.qty} {line.unitType === 'fabric_roll' ? 'm' : 'pieces / sets'}         · {order.billKind === 'product' ? 'Sold' : fulfillment.find(entry => entry.lineId === line.id)?.status || 'Pending'}</summary>
        <div className="flex gap-3">{line.imageUrl && <a href={line.imageUrl} target="_blank" rel="noreferrer"><img src={line.imageUrl} alt={line.itemName || 'Material'} className="h-20 w-20 rounded-lg object-cover" /></a>}<div><p className="font-bold">{line.itemName} {line.size && line.size !== 'quantity' ? `· ${line.size}` : ''}</p><p className="text-sm text-emerald-200">{line.qty} {line.unitType === 'fabric_roll' ? 'm' : 'pieces / sets'}{!hideMoney && <> · {money(line.qty * line.price)}</>}</p></div></div>
        {order.billKind === 'product' ? <p className="text-xs font-bold text-lime-200">Sold · no tailoring workflow</p> : statusControl(line.id)}
      </details>)}</section>
      <section id="order-detail-step-1" hidden={step !== 1} aria-label="Saved stitching step" className="order-detail-panel space-y-4"><h3 className="font-bold">Stitching / design jobs</h3>
      {!jobDrafts.length && <p className="text-sm text-emerald-200">No stitching jobs on this bill.</p>}
      {jobDrafts.map(job => {
        const jobStatus = fulfillment.find(line => line.lineId === job.id)?.status || 'Pending'
        const displayStatus = tailoringStage(job, order)
        // Older orders became "In progress" on tailor assignment; references stay editable until handover.
        const beforeHandover = jobStatus === 'In progress' && ['Taken', 'Assigned'].includes(String(job.tailoringStage)) && !job.sentToTailor
        const locked = cancelled || (jobStatus !== 'Pending' && !beforeHandover) || !['Taken', 'Assigned'].includes(displayStatus)
        const due = dueStatus(job.dueDate, displayStatus)
        const thumb = jobThumb(job)
        return <details key={job.id} id={`order-job-${job.id}`} className="space-y-3 rounded-xl border border-violet-800 p-3">
          <summary className="order-job-summary min-h-11 cursor-pointer py-2 text-sm font-bold text-violet-100"><span className="order-glance-thumb">{thumb ? <img src={thumb} alt="" /> : (job.type || '?').slice(0, 1)}</span><span className="min-w-0 flex-1">{job.type} × {job.quantity}<span className="ml-2 inline-block rounded-full bg-emerald-900 px-2 py-1 text-xs text-lime-200">{displayStatus}</span><span className="mt-1 block text-xs font-normal text-emerald-200">{materialName(job)} · Due {prettyDate(job.dueDate)}</span></span><span className="order-glance-due" data-tone={due.tone}>{due.label}</span></summary>
          <TailoringJobProgress order={{ ...order, items: order.items, garments: order.garments }} job={job} disabled={busy || cancelled || unsaved || order.appIntakeKind === 'quote'}
            disabledReason={unsaved ? 'You have unsaved measurement or reference changes. Press “Save changes” first, then continue here.' : order.appIntakeKind === 'quote' ? 'This is still a quote. Convert it to an order first.' : ''} canRescheduleDueDate={canRescheduleDueDate} onSaved={async (result: CustomerOrder) => {
            setOrder(retainCustomerName({ ...order, ...result, fulfillment: result.fulfillment || [] }))
            setJobDrafts(result.garments || [])
            setRemoteOrder(null)
            void onSaved().catch(failure => setError(`Tailoring stage saved, but list refresh failed: ${failure instanceof Error ? failure.message : 'Reload the order.'}`))
          }} />
          {job.materials?.length ? <div aria-label="Purchased fabrics for this job" className="space-y-2">{job.materials.map(material => <div key={`${material.sourceOrderId}:${material.sourceLineId}`} className="flex items-center gap-3 rounded-xl border border-violet-700 p-3"><div className="h-20 w-20 shrink-0"><MaterialPhoto src={material.sourceImageUrl} name={material.sourceItemName || 'Purchased fabric'} enlarge /></div><div className="text-xs"><strong>{material.usage}: {material.sourceItemName}</strong><p>{material.quantity} · {material.sourceOrderNumber} · Already billed</p></div></div>)}</div>
            : job.sourceOrderId && <div className="flex items-center gap-3 rounded-2xl border border-violet-700 bg-emerald-950 p-3"><div className="h-24 w-24 shrink-0"><MaterialPhoto key={job.sourceImageUrl} src={job.sourceImageUrl} name={job.sourceItemName || 'Purchased material'} enlarge /></div><div className="min-w-0"><p className="break-words text-sm font-bold text-violet-100">{materialName(job)}</p><p className="mt-1 text-xs text-emerald-200">Already billed · tap photo to enlarge</p></div></div>}
          {!job.materialLineId && !!job.customerFabricPhotos?.length && <div className="flex flex-wrap gap-2" aria-label="Customer fabric photos">{job.customerFabricPhotos.map((image, index) => <a key={index} href={image} target="_blank" rel="noreferrer"><img src={image} alt={`Customer fabric ${index + 1}`} className="h-20 w-20 rounded-lg object-cover" /></a>)}</div>}
          <div className="flex gap-3">{job.materialLineId && job.fabricPhotoUrl && <a href={job.fabricPhotoUrl} target="_blank" rel="noreferrer"><img src={job.fabricPhotoUrl} alt={job.fabricName || 'Selected material'} className="h-20 w-20 rounded-lg object-cover" /></a>}<div><h4 className="font-bold">{job.type} × {job.quantity}</h4><p className="text-sm">Tailor material: {materialName(job)}{job.materialLineId && (() => {
            const material = order.items.find(line => line.id === job.materialLineId)
            return material ? ` · ${material.qty} ${material.unitType === 'fabric_roll' ? 'm purchased' : 'pieces / sets purchased'}${material.size && material.size !== 'quantity' ? ` · ${material.size}` : ''}` : ''
          })()} · Due {job.dueDate}</p>{!hideMoney && <p className="text-sm">Stitching/design {money(job.serviceCharge + job.addonCharges)}</p>}</div></div>
          {(!locked || job.measurementBook) && <MeasurementDrawing value={job.measurementBook} details={{ type: job.type, measurements: job.measurements || {}, unit: job.measurementUnit, confirmed: job.measurementsConfirmed, instructions: job.instructions || '', dueDate: job.dueDate, quantity: job.quantity, fabric: materialName(job), addons: job.addons, customerName: order.customerName, orderNumber: order.orderNumber, slipCode: job.id ? tailorSlipCode(order.id, job.id) : undefined, orderDate: order.orderDate, takenBy: orderTakenBy(order), ...(!hideMoney ? { garmentCharge: job.serviceCharge + job.addonCharges, billTotal: total, paid, balanceDue: cancelled ? 0 : Math.max(0, total - paid) } : {}) }} readOnly={locked} references={[
            ...(job.samplePhotos || []).map((src, index) => ({ src, label: `customer sample ${index + 1}`, kind: 'sample' as const })),
            ...(job.designPhotos || []).map((src, index) => ({ src, label: `design reference ${index + 1}`, kind: 'design' as const })),
            ...(job.customerFabricPhotos || []).map((src, index) => ({ src, label: `customer fabric ${index + 1}`, kind: 'fabric' as const })),
            ...(job.measurementPhotos || []).map((src, index) => ({ src, label: `measurement sheet ${index + 1}`, kind: 'measurement' as const })),
            ...(job.materials || []).filter(material => material.sourceImageUrl).map(material => ({ src: material.sourceImageUrl!, label: material.sourceItemName || 'purchased fabric', kind: 'fabric' as const })),
            ...(job.sourceImageUrl && !job.materials?.length ? [{ src: job.sourceImageUrl, label: job.sourceItemName || 'purchased fabric', kind: 'fabric' as const }] : []),
            ...(job.fabricPhotoUrl ? [{ src: job.fabricPhotoUrl, label: 'fabric', kind: 'fabric' as const }] : []),
          ]} onSave={measurementBook => { setError(''); patchJob(job.id, { measurementBook }) }} />}
          <fieldset disabled={busy || locked} className="space-y-3">
            <label className="block text-xs">Garment instructions (prints on copies)<textarea className={input} aria-label={`Saved instructions ${job.id}`} maxLength={2000} value={job.instructions || ''} onChange={event => patchJob(job.id, { instructions: event.target.value })} /></label>
            {(['designPhotos', 'samplePhotos', 'measurementPhotos'] as const).map(kind => <details key={kind} className="space-y-2 rounded-lg border border-violet-800 p-2">
              <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">{kind === 'designPhotos' ? 'Design photos' : kind === 'samplePhotos' ? 'Customer sample photos (tailor matches this)' : 'Measurement sheet photos'} · {job[kind]?.length || 0} attached</summary>
              <div className="flex flex-wrap gap-2">{(job[kind] || []).map((image, index) => <div key={index}><a href={image} target="_blank" rel="noreferrer"><img className="h-24 w-24 rounded-lg object-cover" src={image} alt={`${kind} ${index + 1}`} /></a>{!locked && <button type="button" className="block text-xs text-red-200" onClick={() => patchJob(job.id, { [kind]: (job[kind] || []).filter((_, position) => position !== index), ...(kind === 'measurementPhotos' ? { measurementsConfirmed: false } : {}) })}>Remove photo</button>}</div>)}</div>
              {!locked && <div className="flex flex-wrap items-start gap-2">
                <QCPhotoCapture compact disabled={step !== 1} label={`saved ${kind === 'designPhotos' ? 'design reference' : kind === 'samplePhotos' ? 'customer sample' : 'measurement sheet'} ${job.id}`} maxDimension={kind === 'measurementPhotos' ? 1600 : 1000} onCapture={photo => void addPhotos(job, kind, [photo])} />
                <label className={button}>Gallery<input aria-label={`Saved ${kind} Gallery ${job.id}`} className="sr-only" type="file" accept="image/*" multiple onChange={event => { void addPhotos(job, kind, event.target.files); event.target.value = '' }} /></label>
              </div>}
            </details>)}
            <details className="space-y-3 rounded-lg border border-emerald-800 p-2">
            <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">Measurements · {Object.values(job.measurements || {}).filter(value => value.trim()).length} entered · {job.measurementsConfirmed ? 'staff confirmed' : 'pending confirmation'}</summary>
            <p className="text-xs text-emerald-200">All measurement fields are available regardless of garment. Fill only what is needed and leave the rest blank.</p>
            {!locked && <MeasurementImageReader photos={job.measurementPhotos || []} fields={getStitchingMeasurementFields(job.type)} measurements={job.measurements || {}} measurementUnit={job.measurementUnit} instructions={job.instructions || ''} onApply={(measurements, unit, instructions) => patchJob(job.id, {
              measurements, ...(unit ? { measurementUnit: unit } : {}), instructions, measurementsConfirmed: false,
            })} />}
            <label className="block text-xs">Units<select aria-label={`Saved units ${job.id}`} className={input} value={job.measurementUnit} onChange={event => patchJob(job.id, { measurementUnit: event.target.value === 'cm' ? 'cm' : 'in', measurementsConfirmed: false })}><option value="in">Inches</option><option value="cm">Centimetres</option></select></label>
            <p className="text-xs text-emerald-200">All values are in {job.measurementUnit === 'cm' ? 'centimetres' : 'inches'}. Changing units does not convert entered numbers; review before confirming.</p>
            <p className="text-xs text-lime-200">Tab or Enter moves to the next measurement. Leave unused values blank.</p>
            <div data-measurement-grid className="space-y-3">{groupStitchingMeasurements([...getStitchingMeasurementFields(job.type), ...Object.keys(job.measurements || {})]).map(group => <fieldset key={group.name} className="rounded-xl border border-emerald-800 p-3"><legend className="px-2 text-sm font-bold text-lime-200">{group.name} · {group.fields.filter(name => job.measurements?.[name]?.trim()).length}/{group.fields.length}</legend><div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{group.fields.map(name => <label key={name} className="text-xs">{stitchingMeasurementLabel(name)} · {job.measurementUnit}<input data-measurement-value aria-label={`Saved ${name} ${job.id}`} className={input} maxLength={40} placeholder="—" value={job.measurements?.[name] || ''} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); nextMeasurementInput(event.currentTarget) } }} onChange={event => patchJob(job.id, { measurements: { ...job.measurements, [name]: event.target.value }, measurementsConfirmed: false })} /></label>)}</div></fieldset>)}</div>
            <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={job.measurementsConfirmed} onChange={event => patchJob(job.id, { measurementsConfirmed: event.target.checked })} />Staff verified values and units against the reference/customer</label>
            </details>
            {!locked && <button type="button" className={button} disabled={!unsaved} onClick={() => void saveJobChanges()}>Save all job references / measurements</button>}
          </fieldset>
          {locked && !cancelled && <p className="text-xs text-amber-200">Production references are locked after work starts. Pending jobs can still be completed and delivered separately.</p>}
        </details>
      })}</section>
      <div id="order-detail-step-2" hidden={step !== 2} aria-label="Saved payment step" className="order-detail-panel space-y-3">
      <section className="space-y-3 rounded-xl border border-lime-800 p-3"><h3 className="font-bold">Payment · independent from production</h3>{!hideMoney && <p>Total {money(total)} · Paid {money(paid)} · Balance {money(Math.max(0, total - paid))}</p>}
        {!hideMoney && !cancelled && !appOrder && jobDrafts.length > 1 && (() => {
          const summary = jobPaymentSummary(order)
          return <div className="space-y-2 rounded-xl border border-violet-700 p-3">
            <h4 className="font-bold">Charge per tailoring job · partial delivery</h4>
            <p className="text-xs text-emerald-200">Customer taking only one job? Collect only that job. Advance already on the bill ({money(summary.unallocatedAdvance)} unallocated) is applied to that job first; the other jobs stay payable separately when taken.</p>
            {summary.overAllocated > 0 && <p role="alert" className="text-xs text-red-200">Allocations exceed recorded paid by {money(summary.overAllocated)}; reconcile before collecting.</p>}
            {summary.buckets.map(bucket => {
              const garment = jobDrafts.find(job => job.id === bucket.jobId)
              const delivered = garment ? (fulfillment.find(line => line.lineId === garment.id)?.status === 'Delivered' || garment.status === 'Delivered') : false
              const open = jobCollect?.jobId === bucket.jobId
              let plan: ReturnType<typeof planJobCollection> | null = null
              try { plan = garment ? planJobCollection(order, bucket.jobId, open && jobCollect.amount !== '' ? Number(jobCollect.amount) : undefined) : null } catch { plan = null }
              return <div key={bucket.jobId} className="space-y-2 rounded-lg border border-emerald-800 p-2 text-sm">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p><strong>{bucket.label}</strong>{delivered ? ' · Delivered' : ''}<span className="block text-xs text-emerald-200">Charge {money(bucket.charge)}{bucket.discountShare > 0 ? ` (after ${money(bucket.discountShare)} discount share)` : ''} · Paid for this job {money(bucket.allocatedPaid)} · Balance {money(bucket.balance)} · {bucket.status}</span></p>
                  {garment && bucket.balance > 0 && <button type="button" className={button} disabled={busy} onClick={() => {
                    const suggested = planJobCollection(order, bucket.jobId)
                    setJobCollect(open ? null : { jobId: bucket.jobId, amount: String(suggested.collectNow), mode: 'UPI', split: emptySplitPayment(), markDelivered: false, customerTook: false })
                  }}>{open ? 'Close' : `Collect for this ${bucket.label} only`}</button>}
                  {garment && bucket.balance <= 0 && <span className="text-xs font-bold text-lime-200">Paid in full for this job</span>}
                </div>
                {open && garment && <fieldset disabled={busy} className="space-y-2">
                  {plan ? <p className="text-xs text-emerald-200">Advance applied to this job: {money(plan.applyAdvance)} · Collect now: {money(plan.collectNow)} · This job balance after: {money(plan.balanceAfter)} · Other jobs still payable later: {money(plan.otherBalance)}</p>
                    : <p role="alert" className="text-xs text-red-200">Collect amount is more than this job&apos;s remaining balance. Charge only this job; the rest is collected when the other jobs are taken.</p>}
                  <label className="block text-xs">Collect now for this job only<input aria-label={`Collect for ${bucket.label}`} type="number" step="0.01" min="0" className={input} value={jobCollect.amount} onChange={event => setJobCollect({ ...jobCollect, amount: event.target.value })} /></label>
                  <select aria-label="Job payment mode" className={input} value={jobCollect.mode} onChange={event => setJobCollect({ ...jobCollect, mode: event.target.value })}>{[...PAYMENT_MODES, 'Mixed'].map(mode => <option key={mode} value={mode}>{mode === 'Mixed' ? 'Split payment' : mode}</option>)}</select>
                  {jobCollect.mode === 'Mixed' && <div className="grid grid-cols-2 gap-3">{PAYMENT_MODES.map(mode => <label key={mode} className="text-xs">{mode}<input aria-label={`Job split ${mode}`} type="number" min="0" step="0.01" className={input} value={jobCollect.split[mode]} onChange={event => setJobCollect({ ...jobCollect, split: { ...jobCollect.split, [mode]: event.target.value } })} /></label>)}</div>}
                  {!delivered && <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={jobCollect.markDelivered} onChange={event => setJobCollect({ ...jobCollect, markDelivered: event.target.checked, customerTook: event.target.checked ? jobCollect.customerTook : false })} />Mark this job delivered (only this garment)</label>}
                  {jobCollect.markDelivered && <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={jobCollect.customerTook} onChange={event => setJobCollect({ ...jobCollect, customerTook: event.target.checked })} />Customer has taken this garment</label>}
                  <button type="button" className={`${button} bg-emerald-800`} disabled={!plan} onClick={() => {
                    if (!plan) return
                    if (jobCollect.markDelivered && plan.balanceAfter > 0) { setError('This job must be paid in full before delivery; collect the full balance for this job or untick delivered'); return }
                    if (jobCollect.markDelivered && !jobCollect.customerTook) { setError('Confirm the customer has taken this garment'); return }
                    try {
                      const paymentParts = jobCollect.mode === 'Mixed' ? splitPaymentParts(jobCollect.split, plan.collectNow) : undefined
                      void update({ action: 'job_payment', jobId: bucket.jobId, collectAmount: plan.collectNow, paymentMode: jobCollect.mode, ...(paymentParts ? { paymentParts } : {}), markDelivered: jobCollect.markDelivered, customerTook: jobCollect.customerTook })
                    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Invalid split payment') }
                  }}>Record payment for this job only</button>
                </fieldset>}
              </div>
            })}
            {!!order.jobPaymentAllocations?.length && <details className="text-xs text-emerald-200"><summary className="min-h-11 cursor-pointer py-2 font-bold">Allocation history</summary>
              {order.jobPaymentAllocations.map(entry => <p key={entry.id}>{summary.buckets.find(bucket => bucket.jobId === entry.jobId)?.label || entry.jobId} · {money(entry.amount)} · {entry.source === 'advance' ? 'advance applied' : entry.source === 'collection' ? `collected${entry.paymentMode ? ` (${entry.paymentMode})` : ''}` : 'correction reversal'}{entry.by ? ` · ${entry.by}` : ''}{entry.at ? ` · ${new Date(entry.at).toLocaleString('en-IN')}` : ''}</p>)}
            </details>}
          </div>
        })()}
        {!hideMoney && (order.paymentReceipts || []).map((receipt, index) => {
          if (receipt.amount <= 0) return null
          const correction = order.paymentReceipts?.find(entry => entry.correctionOf === index)
          return <div key={index} className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <p>{receipt.paymentMode || 'Unclassified'} · {money(receipt.amount)}{correction ? ` · Corrected: ${correction.reason || 'Incorrect entry'}` : ''}</p>
            {canCancel && !cancelled && !appOrder && !correction && <button type="button" className={button} disabled={busy} onClick={() => { setCorrectionIndex(index); setCorrectionReason(''); setMistakeConfirmed(false) }}>Remove incorrect entry</button>}
          </div>
        })}
        {!hideMoney && correctionIndex !== null && <fieldset disabled={busy} className="space-y-2 rounded-xl border border-amber-700 p-3">
          <p className="text-sm">Correct {money(Number(order.paymentReceipts?.[correctionIndex]?.amount || 0))}. This reduces paid and increases the balance; the original entry and correction remain in the history.</p>
          <label className="block text-xs">Reason for correction<textarea aria-label="Payment correction reason" className={input} value={correctionReason} maxLength={1000} onChange={event => setCorrectionReason(event.target.value)} /></label>
          <label className="flex items-start gap-2 text-sm"><input aria-label="Confirm incorrect payment entry" type="checkbox" checked={mistakeConfirmed} onChange={event => setMistakeConfirmed(event.target.checked)} />This payment was entered incorrectly; this is not a customer refund.</label>
          <div className="flex gap-2"><button type="button" className={button} onClick={() => {
            if (correctionReason.trim().length < 3 || !mistakeConfirmed) { setError('Enter a reason and confirm this was an incorrect entry, not a refund'); return }
            void update({ action: 'correct_payment', receiptIndex: correctionIndex, reason: correctionReason.trim(), mistakeConfirmed: true })
          }}>Confirm payment correction</button><button type="button" className={button} onClick={() => { setCorrectionIndex(null); setCorrectionReason(''); setMistakeConfirmed(false) }}>Keep payment</button></div>
        </fieldset>}
        {!cancelled && !appOrder && total > paid && <fieldset disabled={busy} className="space-y-3"><label className="block text-xs">Receive additional payment<input aria-label="Receive additional payment" type="number" step="0.01" min="0.01" max={total - paid} className={input} value={payment} onChange={event => setPayment(event.target.value)} /></label><select aria-label="Payment receipt mode" className={input} value={paymentMode} onChange={event => setPaymentMode(event.target.value)}>{[...PAYMENT_MODES, 'Mixed'].map(mode => <option key={mode} value={mode}>{mode === 'Mixed' ? 'Split payment' : mode}</option>)}</select>
          {paymentMode === 'Mixed' && <fieldset className="space-y-2"><legend className="text-sm font-bold">Amounts by payment method</legend><div className="grid grid-cols-2 gap-3">{PAYMENT_MODES.map(mode => <label key={mode} className="text-xs">{mode}<input aria-label={`Split ${mode}`} type="number" min="0" step="0.01" className={input} value={splitPayment[mode]} onChange={event => setSplitPayment(previous => ({ ...previous, [mode]: event.target.value }))} /></label>)}</div></fieldset>}
          <button type="button" className={button} onClick={() => {
            const amount = Number(payment)
            if (!Number.isFinite(amount) || amount <= 0 || amount > total - paid || Math.abs(amount * 100 - Math.round(amount * 100)) > 0.000001) { setError('Enter a payment within the balance due, with at most two decimal places'); return }
            try {
              const paymentParts = paymentMode === 'Mixed' ? splitPaymentParts(splitPayment, amount) : undefined
              void update({ action: 'payment', advancePaid: Math.round((paid + amount) * 100) / 100, paymentMode, ...(paymentParts ? { paymentParts } : {}) })
            } catch (failure) { setError(failure instanceof Error ? failure.message : 'Invalid split payment') }
          }}>Record payment</button></fieldset>}
      </section>
      {canCancel && !cancelled && !appOrder && <section><button type="button" className={`${button} text-red-200`} disabled={busy} onClick={() => setCancel(!cancel)}>Cancel entire bill</button>{cancel && <fieldset disabled={busy} className="mt-3 space-y-3 rounded-lg border border-red-800 p-3"><p className="text-sm text-red-200">Do not return cut or used material to saleable stock. This is a whole-bill cancellation, not a partial return.</p><label className="block text-xs">Reason<textarea aria-label="Unified cancellation reason" className={input} value={reason} maxLength={1000} onChange={event => setReason(event.target.value)} /></label><label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={stockReturned} onChange={event => setStockReturned(event.target.checked)} />All sold stock physically returned, unused and saleable (otherwise no restock)</label><label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={refundConfirmed} onChange={event => setRefundConfirmed(event.target.checked)} />{paid > 0 ? `I have refunded ${money(paid)} to the customer` : 'No payment was collected; no refund is required'}</label><button type="button" className={`${button} text-red-200`} onClick={() => { if (!reason.trim() || !refundConfirmed) { setError('Enter a cancellation reason and confirm the refund decision'); return } void update({ action: 'cancel', reason: reason.trim(), stockReturned, refundConfirmed }) }}>Confirm cancellation{stockReturned ? ' & return stock' : ' — no stock return'}</button></fieldset>}</section>}
      </div>
      </div>
      <footer className="z-10 shrink-0 space-y-2 border-t border-emerald-700 bg-gray-950 px-4 pt-3 pb-[calc(.75rem+env(safe-area-inset-bottom))]">
        {!hideMoney && <p className="text-xs text-emerald-200">Total <strong className="text-white">{money(total)}</strong> · Due <strong className="text-lime-200">{money(Math.max(0, total - paid))}</strong></p>}
        {!cancelled && unsaved && <button type="button" disabled={busy} className={`${button} w-full bg-emerald-800`} onClick={() => void saveJobChanges()}>{busy ? 'Saving...' : 'Save changes'}</button>}
        <div className="flex gap-2">{visibleSteps.indexOf(step) > 0 && <button type="button" disabled={busy} className={button} onClick={() => goStep(visibleSteps[visibleSteps.indexOf(step) - 1])}>Back</button>}{step < 2 && <button type="button" disabled={busy} className={`${button} flex-1 bg-emerald-800`} onClick={() => goStep(visibleSteps[visibleSteps.indexOf(step) + 1])}>Next: {steps[visibleSteps[visibleSteps.indexOf(step) + 1]]}</button>}{step === 2 && !hideMoney && <button type="button" disabled={busy} className={`${button} flex-1`} onClick={() => setPrinting(true)}>View bill</button>}</div>
      </footer>
      {printing && !hideMoney && <ReadymadeBill order={orderReceipt(order)} onClose={() => setPrinting(false)} />}
    </div>
  </div>
}
