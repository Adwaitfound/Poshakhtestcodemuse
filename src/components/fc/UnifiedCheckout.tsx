'use client'

import React, { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { indiaDate, orderBusinessDate, validateOrderDate } from '@/lib/offline-order-dates'
import { fabricSelling } from '@/lib/label-pricing'
import type { FabricSellingProfile } from '../FabricSellingSettings'
import { compressImage } from '@/lib/utils'
import { checkoutMaterials, checkoutOrderDraft, checkoutStockReductions, checkoutSizes, checkoutTotals, customerMeasurementProfile, duplicateCheckoutJob, mergeCheckoutLine, moveCheckoutJob, validateCheckoutJobs, type EditableCheckoutOrder, type CheckoutCustomer, type CheckoutJob, type CheckoutLine, type CheckoutMeasurementSource, type CheckoutStock, type CustomerMeasurementProfile } from '@/lib/unified-checkout'
import { hasDiscount, type CheckoutDiscount, type DiscountCart } from '@/lib/offline-discounts'
import DiscountCheckout from './DiscountCheckout'
import { BoughtTogether, OldStockDiscount, useCheckoutHints } from './CheckoutStockHints'
import BarcodeScanListener from '../BarcodeScanListener'
import BarcodeScanner from '../BarcodeScanner'
import ReadymadeBill from './ReadymadeBill'
import { orderReceipt, type OfflineBill } from '@/lib/offline-bill'
import { STITCHING_MEASUREMENTS, getStitchingMeasurementFields, getStitchingPresetFields, groupStitchingMeasurements, nextMeasurementInput, stitchingMeasurementLabel } from '@/lib/garment-measurements'
import { readSaleHandoff, SALE_HANDOFF_KEY } from '@/lib/scan-sale-handoff'
import MeasurementImageReader from './MeasurementImageReader'
import MeasurementDrawing from './MeasurementDrawing'
import { orderTakenBy, tailoringFabricLabel } from '@/lib/drawing-copy-print'
import { tailorSlipCode } from '@/lib/tailor-slip'
import { useStaffName } from '@/context/AuthProvider'
import CheckoutCustomerFields from './CheckoutCustomerFields'
import CheckoutBatchScanner from './CheckoutBatchScanner'
import StitchingSetupCard from './StitchingSetupCard'
import PurchasedMaterialPicker from './PurchasedMaterialPicker'
import MaterialPhoto from './MaterialPhoto'
import QCPhotoCapture from '../readymade/QCPhotoCapture'
import CheckoutHelp from './CheckoutHelp'
import StockPriceGuidance from '../StockPriceGuidance'
import type { BillKind, CustomerOrder } from '@/lib/customer-tailoring'
import type { CheckoutDraftData, CheckoutDraftSummary, ProductView, TailoringView } from '@/lib/offline-checkout-draft'
import { emptySplitPayment, PAYMENT_MODES, splitPaymentParts } from '@/lib/split-payment'
import { Plus, Layers, Scissors, UserRound, ShoppingBag, Wallet, ScanLine, ReceiptText, BadgePercent, Check, ArrowRight, ChevronLeft, ChevronRight, ImagePlus, Pencil, PenTool, type LucideIcon } from 'lucide-react'

const field = 'min-h-11 w-full min-w-0 rounded-lg border border-emerald-700 bg-emerald-950 px-3 py-2 text-base text-white sm:text-sm'
const button = 'min-h-11 rounded-lg border border-emerald-700 px-3 py-2 text-sm font-bold text-lime-200 disabled:opacity-40'
const money = (amount: number) => `₹${amount.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const stepIcons = [UserRound, ShoppingBag, Scissors, Wallet]
const tailoringViews: TailoringView[] = ['customer', 'garment', 'design', 'details', 'review', 'payment']
const tailoringViewLabels = ['Customer', 'Garment', 'Design', 'Details', 'Review', 'Payment']
const productViews: ProductView[] = ['customer', 'products', 'review', 'payment']
const productViewLabels = ['Customer', 'Products', 'Review', 'Payment']

function CheckoutCard({ title, description, icon: Icon, children, compact = false, className = '', hidden = false }: { title: string; description: string; icon: LucideIcon; children: React.ReactNode; compact?: boolean; className?: string; hidden?: boolean }) {
  return <section hidden={hidden} aria-label={`${title} card`} className={`checkout-card min-w-0 space-y-4 rounded-2xl border border-emerald-800 bg-emerald-950/25 p-3 sm:p-4 ${className}`}>
    <header className="flex items-start gap-3">
      <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-emerald-900 text-lime-200"><Icon className="h-5 w-5" aria-hidden="true" /></span>
      <div className="min-w-0 flex-1"><h3 className="text-sm font-bold text-white">{title}</h3>{!compact && <p className="mt-1 text-xs text-emerald-200">{description}</p>}</div>
      {compact && <CheckoutHelp label={title}>{description}</CheckoutHelp>}
    </header>
    {children}
  </section>
}

interface Props {
  stock: CheckoutStock[]
  customers: CheckoutCustomer[]
  prices: Record<string, { basePrice?: number; addons?: Record<string, number>; measurements?: string[] }>
  storeId: string
  canManualDiscount: boolean
  manualDiscountLimit?: { percent: number; amount: number } | null
  onSaved: (order: CustomerOrder) => Promise<void>
  onClose: () => void
  editOrder?: EditableCheckoutOrder
  billKind?: BillKind
  initialCustomer?: CheckoutCustomer
  repeatJobs?: CheckoutJob[]
  relatedProductOrder?: CustomerOrder
  productOrders?: CustomerOrder[]
  onAddTailoring?: (order: CustomerOrder) => void
}

export default function UnifiedCheckout({ stock, customers, prices, storeId, canManualDiscount, manualDiscountLimit = null, onSaved, onClose, editOrder, billKind: requestedKind, initialCustomer, repeatJobs = [], relatedProductOrder, productOrders = [], onAddTailoring }: Props) {
  const billKind = editOrder?.billKind || requestedKind
  const tailoringOnly = billKind === 'tailoring'
  const productOnly = billKind === 'product'
  const productFlow = productOnly
  const newBillFlow = !editOrder && (productFlow || tailoringOnly)
  const legacyEdit = !!editOrder && !billKind
  const compactCheckout = tailoringOnly || productOnly || !!editOrder
  const draftBillKind = billKind || (editOrder ? 'product' : undefined)
  const editOrderId = editOrder?.id
  const staffName = useStaffName()
  const draft = checkoutOrderDraft(editOrder)
  const [lines, setLines] = useState<CheckoutLine[]>(draft.lines)
  const [customerJobs, setCustomerJobs] = useState<CheckoutJob[]>(() => editOrder ? draft.customerJobs : repeatJobs.map(job => ({
    id: createUuid(), type: job.type, quantity: job.quantity || 1, serviceCharge: job.serviceCharge || 0,
    addonCharges: job.addonCharges || 0, addons: [...(job.addons || [])], instructions: job.instructions || '', dueDate: '',
    designPhotos: [...(job.designPhotos || [])], measurementPhotos: [...(job.measurementPhotos || [])],
    ...(job.measurementBook ? { measurementBook: structuredClone(job.measurementBook) } : {}),
    measurements: { ...(job.measurements || {}) }, measurementUnit: job.measurementUnit || 'in', measurementsConfirmed: false,
  })))
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState('All')
  const [stockLimit, setStockLimit] = useState(12)
  const [customerName, setCustomerName] = useState(editOrder?.customerName || initialCustomer?.name || '')
  const [phone, setPhone] = useState(editOrder?.phone || editOrder?.customerPhone || initialCustomer?.phone || '')
  const [address, setAddress] = useState(editOrder?.address ?? initialCustomer?.address ?? customers.find(customer => customer.id === editOrder?.customerId)?.address ?? '')
  const [customerId, setCustomerId] = useState(editOrder?.customerId || initialCustomer?.id || '')
  const [marketingConsent, setMarketingConsent] = useState(true)
  const [marketingConsentTouched, setMarketingConsentTouched] = useState(false)
  const [marketingEmail, setMarketingEmail] = useState('')
  const [measurementNotice, setMeasurementNotice] = useState<{ jobId: string; customerId: string } | null>(null)
  const [profileEditing, setProfileEditing] = useState(false)
  const [duplicatePhone, setDuplicatePhone] = useState(false)
  const [acknowledgeDuplicatePhone, setAcknowledgeDuplicatePhone] = useState(false)
  const [purchaseHistory, setPurchaseHistory] = useState<CustomerOrder[]>([])
  const [savedMeasurementSources, setSavedMeasurementSources] = useState<CheckoutMeasurementSource[]>([])
  const [measurementSourcesByJob, setMeasurementSourcesByJob] = useState<Record<string, string>>({})
  const [loadedCustomer, setLoadedCustomer] = useState<CheckoutCustomer | null>(null)
  const [purchaseHistoryLoading, setPurchaseHistoryLoading] = useState(false)
  const [purchaseHistoryError, setPurchaseHistoryError] = useState('')
  const [purchaseHistoryRetry, setPurchaseHistoryRetry] = useState(0)
  useEffect(() => {
    let active = true
    setPurchaseHistory([]); setSavedMeasurementSources([]); setLoadedCustomer(null); setPurchaseHistoryError('')
    if (!customerId) { setPurchaseHistoryLoading(false); return }
    setPurchaseHistoryLoading(true)
    async function load() {
      try {
        const response = await fetch(`/api/fc/customers?customerId=${encodeURIComponent(customerId)}`, { cache: 'no-store' })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load customer details')
        if (active) { setPurchaseHistory(result.orders || []); setSavedMeasurementSources(result.measurementSources || []); setLoadedCustomer(result.customer) }
      } catch (failure) { if (active) setPurchaseHistoryError(failure instanceof Error ? failure.message : 'Could not load customer details') }
      finally { if (active) setPurchaseHistoryLoading(false) }
    }
    void load()
    return () => { active = false }
  }, [customerId, purchaseHistoryRetry])
  const [orderDate, setOrderDate] = useState(editOrder ? orderBusinessDate(editOrder) : indiaDate())
  const [advance, setAdvance] = useState('')
  const [paymentMode, setPaymentMode] = useState(editOrder?.paymentMode === 'Mixed' ? 'Cash' : editOrder?.paymentMode || 'Cash')
  const [splitPayment, setSplitPayment] = useState(emptySplitPayment)
  const [editReason, setEditReason] = useState('')
  const [notes, setNotes] = useState(editOrder?.notes || '')
  const [returnedLineIds, setReturnedLineIds] = useState<string[]>([])
  const [refundConfirmed, setRefundConfirmed] = useState(false)
  const [preserveDiscount, setPreserveDiscount] = useState(Number(editOrder?.discountTotal || 0) > 0)
  const [editBaseRevision, setEditBaseRevision] = useState(editOrder?.checkoutRevision ?? 0)
  const [error, setError] = useState('')
  const [highlightedLineId, setHighlightedLineId] = useState('')
  const [fabricProfiles, setFabricProfiles] = useState<FabricSellingProfile[] | null>(null)
  const [fabricProfileError, setFabricProfileError] = useState('')
  const [fabricProfileAttempt, setFabricProfileAttempt] = useState(0)
  useEffect(() => {
    let active = true
    setFabricProfiles(null); setFabricProfileError('')
    if (tailoringOnly) return
    void (async () => {
      try {
        const response = await fetch(`/api/inventory/fabric-selling?storeId=${storeId}`, { credentials: 'include', cache: 'no-store' })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load fabric selling lengths')
        if (active) setFabricProfiles(result.profiles)
      } catch (failure) { if (active) setFabricProfileError(failure instanceof Error ? failure.message : 'Could not load fabric selling lengths') }
    })()
    return () => { active = false }
  }, [storeId, tailoringOnly, fabricProfileAttempt])
  const [busy, setBusy] = useState(false)
  const [photoBusy, setPhotoBusy] = useState(false)
  const [camera, setCamera] = useState(false)
  const [batchScanning, setBatchScanning] = useState(false)
  const [scanning, setScanning] = useState(false)
  const [scanned, setScanned] = useState('')
  const [lastScanned, setLastScanned] = useState<{ barcode: string; unit: 'pieces' | 'metres' } | null>(null)
  const [pendingSkuPrice, setPendingSkuPrice] = useState<{ id: string; price: number; sourcePrice: CheckoutStock['sellingPrice'] } | null>(null)
  const [bill, setBill] = useState<OfflineBill | null>(null)
  const [savedOrder, setSavedOrder] = useState<CustomerOrder | null>(null)
  const [saved, setSaved] = useState(false)
  const [handoffDone, setHandoffDone] = useState(false)
  const [step, setStep] = useState(0)
  const [tailoringView, setTailoringView] = useState<TailoringView>('customer')
  const [productView, setProductView] = useState<ProductView>('customer')
  const [expandedJob, setExpandedJob] = useState(() => tailoringOnly ? lines.flatMap(line => line.jobs)[0]?.id || customerJobs[0]?.id || '' : '')
  const [jobSections, setJobSections] = useState<Record<string, number>>({})
  const [designPanels, setDesignPanels] = useState<Record<string, string[]>>({})
  const dialogRef = useRef<HTMLDivElement>(null)
  const stockCarouselRef = useRef<HTMLDivElement>(null)
  const slideRef = useRef<{ pointerId: number; startX: number; distance: number; progress: number } | null>(null)
  useEffect(() => { if (error) dialogRef.current?.scrollTo({ top: 0, behavior: 'smooth' }) }, [error])
  const handoff = !editOrder && !tailoringOnly && typeof window !== 'undefined' && !handoffDone ? readSaleHandoff(localStorage) : null
  const [discount, setDiscount] = useState<CheckoutDiscount>({ selection: {
    ...(editOrder?.discount?.offer?.code ? { code: editOrder.discount.offer.code } : {}),
    ...(editOrder?.discount?.manual ? { manual: { kind: editOrder.discount.manual.kind || 'fixed',
      value: editOrder.discount.manual.value ?? editOrder.discount.manualAmount ?? 0, reason: editOrder.discount.manual.reason || 'Original bill discount' } } : {}),
  }, quote: null, context: '' })
  const stockHints = useCheckoutHints(storeId, !tailoringOnly && !editOrder)
  const checkoutRef = useRef<{ signature: string; requestId: string; orderId: string } | null>(null)
  const customerCreateRef = useRef<{ signature: string; requestId: string; customerId: string } | null>(null)
  const orderIdRef = useRef(createUuid())
  const [drafts, setDrafts] = useState<CheckoutDraftSummary[]>([])
  const [draftsOpen, setDraftsOpen] = useState(false)
  const [draftMessage, setDraftMessage] = useState('')
  const [draftId, setDraftId] = useState('')
  const [, setDraftRevision] = useState(0)
  const [draftListRefresh, setDraftListRefresh] = useState(0)
  const [draftListError, setDraftListError] = useState('')
  const draftIdRef = useRef(createUuid())
  const draftStateRef = useRef({ id: '', revision: 0 })
  const autosaveRunning = useRef<Promise<void> | null>(null)
  const checkoutRunning = useRef(false)
  const [autosaveStatus, setAutosaveStatus] = useState('')
  const [autosaveFailures, setAutosaveFailures] = useState(0)
  const draftRetry = useRef<{ signature: string; requestId: string } | null>(null)
  const draftSavedSignature = useRef('')
  const [draftRelatedId, setDraftRelatedId] = useState('')
  useEffect(() => {
    if (!draftBillKind) return
    const controller = new AbortController()
    setDraftListError('')
    async function load() {
      try {
        const response = await fetch(`/api/fc/drafts?storeId=${storeId}&billKind=${draftBillKind}${editOrderId ? `&editOrderId=${encodeURIComponent(editOrderId)}` : ''}`, { cache: 'no-store', signal: controller.signal })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load saved drafts')
        if (!controller.signal.aborted) setDrafts(result.drafts || [])
      } catch (failure) { if (!controller.signal.aborted) setDraftListError(failure instanceof Error ? failure.message : 'Could not load drafts') }
    }
    void load()
    return () => controller.abort()
  }, [storeId, draftBillKind, editOrderId, draftListRefresh])
  const scanBusy = useRef(false)
  const linesRef = useRef(lines)
  const prefilledMeasurements = useRef(new Map<string, string>())
  const newMeasurementJobs = useRef(new Set<string>())
  linesRef.current = lines
  const catalog = stock.map(item => ({ ...item, stockId: `fc_fab:${item.id}`,
    sellingPrice: pendingSkuPrice?.id === item.id && pendingSkuPrice.sourcePrice === item.sellingPrice ? pendingSkuPrice.price : item.sellingPrice }))
  const categories = Array.from(new Set(catalog.map(item => item.itemType || 'Fabric'))).sort()
  const found = catalog.filter(item => (category === 'All' || (item.itemType || 'Fabric') === category)
    && [item.name, item.stockGroupName, item.colourName, item.sku].some(value => value?.toLowerCase().includes(query.trim().toLowerCase())))
  const jobs = [...lines.flatMap(line => line.jobs), ...customerJobs]
  const currentMeasurementSources: CheckoutMeasurementSource[] = jobs.flatMap((job, index) =>
    Object.values(job.measurements).some(value => value.trim()) ? [{
      id: `current:${job.id}`, garmentType: job.type, label: `This bill · ${index + 1}. ${job.type || 'Garment'} · ${job.measurementsConfirmed ? 'Confirmed' : 'Not confirmed'}`,
      measurements: job.measurements, measurementUnit: job.measurementUnit, confirmed: job.measurementsConfirmed,
    }] : [])
  const totals = checkoutTotals(lines, customerJobs)
  const discountOrder: DiscountCart = {
    storeId, phone, totalBill: totals.total,
    items: lines.map(line => ({ stockId: line.stockId, qty: line.qty, price: line.price, unitType: line.category === 'Fabric' ? 'fabric_roll' : 'outfit' })),
  }
  const discountContext = JSON.stringify(discountOrder)
  const quoteReady = discount.context === discountContext && !!discount.quote
  const total = editOrder && preserveDiscount ? Math.round((totals.total - Number(editOrder.discountTotal || 0)) * 100) / 100
    : hasDiscount(discount.selection) && quoteReady ? discount.quote!.total : totals.total
  const paid = editOrder ? Number(editOrder.advancePaid ?? editOrder.paidAmount ?? 0) : advance === '' ? (jobs.length ? 0 : total) : Number(advance)
  const paymentNow = editOrder && advance.trim() ? Number(advance) : 0
  const reductions = editOrder ? checkoutStockReductions(editOrder, lines) : []
  const refund = editOrder ? Math.max(0, Math.round((paid - total) * 100) / 100) : 0
  useEffect(() => { setRefundConfirmed(false) }, [total, paid])
  const reductionSignature = JSON.stringify(reductions.map(line => [line.id, line.removed]))
  useEffect(() => { setReturnedLineIds([]) }, [reductionSignature])
  const selectedCustomer = (loadedCustomer?.id === customerId ? loadedCustomer : undefined)
    || customers.find(customer => customer.id === customerId) || (initialCustomer?.id === customerId ? initialCustomer : undefined)
  function measurementForJob(type = '', excludeId = '') {
    const normalize = (value: string) => value.trim().toLowerCase()
    const current = currentMeasurementSources.filter(source => source.id !== `current:${excludeId}`).reverse()
    const saved = loadedCustomer?.id === customerId ? savedMeasurementSources.filter(source => source.orderId !== editOrderId) : []
    const validProfile = (profile: CustomerMeasurementProfile | undefined) =>
      profile && (profile.measurementUnit === 'in' || profile.measurementUnit === 'cm')
      && Object.values(profile.measurements || {}).some(value => typeof value === 'string' && value.trim()) ? profile : undefined
    const matchingProfile = Object.entries(selectedCustomer?.measurementProfilesByGarment || {})
      .find(([name]) => type && normalize(name) === normalize(type))?.[1]
    return current.find(source => type && normalize(source.garmentType) === normalize(type))
      || validProfile(matchingProfile) || saved.find(source => type && typeof source.garmentType === 'string' && normalize(source.garmentType) === normalize(type))
      || current[0] || validProfile(selectedCustomer?.latestMeasurementProfile) || saved[0]
  }
  useEffect(() => {
    if (!customerId || loadedCustomer?.id !== customerId) return
    const updates = new Map<string, { before: string; measurements: Record<string, string>; measurementUnit: 'in' | 'cm' }>()
    for (const job of jobs) {
      const before = JSON.stringify([job.measurements, job.measurementUnit])
      if (!newMeasurementJobs.current.has(job.id) || job.measurementsConfirmed || prefilledMeasurements.current.get(job.id) !== before) continue
      const source = measurementForJob(job.type, job.id)
      if (!source) continue
      updates.set(job.id, { before, measurements: { ...source.measurements }, measurementUnit: source.measurementUnit })
      prefilledMeasurements.current.set(job.id, JSON.stringify([source.measurements, source.measurementUnit]))
    }
    if (!updates.size) return
    const prefill = (job: CheckoutJob): CheckoutJob => {
      const update = updates.get(job.id)
      return update && !job.measurementsConfirmed && JSON.stringify([job.measurements, job.measurementUnit]) === update.before
        ? { ...job, measurements: update.measurements, measurementUnit: update.measurementUnit, measurementsConfirmed: false } : job
    }
    setLines(previous => previous.map(line => ({ ...line, jobs: line.jobs.map(prefill) })))
    setCustomerJobs(previous => previous.map(prefill))
  }, [customerId, loadedCustomer, savedMeasurementSources])
  const availableProductOrders = [...purchaseHistory, relatedProductOrder, ...productOrders].filter((order): order is CustomerOrder => !!order)
    .filter((order, index, values) => values.findIndex(other => other.id === order.id) === index)
    .filter(order => (order.billKind === 'product' || !order.billKind && (!!order.unifiedCheckout || ['readymade', 'combined'].includes(order.orderType || ''))) && !!order.items?.length && order.customerId === customerId && (order.storeId || 'fc') === storeId && order.status !== 'Cancelled')
    .map(order => ({ ...order, items: order.items.map(line => ({ ...line,
      imageUrl: line.imageUrl || line.fabricPhotoUrl || catalog.find(item => item.stockId === line.stockId)?.imageUrl,
    })) }))
  const steps = ['Customer', 'Stock', 'Stitching', 'Payment']
  const visibleSteps = tailoringOnly ? [0, 2, 3] : productOnly ? [0, 1, 3] : [0, 1, 2, 3]
  const stepSummaries = [customerName || 'Choose customer', `${lines.length} item(s) · ${money(totals.material)}`,
    `${jobs.length} job(s) · ${money(totals.services)}`, `${money(total)} total`]
  function goStep(next: number) {
    setStep(visibleSteps.includes(next) ? next : tailoringOnly && next === 1 ? 2 : productOnly && next === 2 ? 3 : 0)
    if (tailoringOnly) setTailoringView(next === 0 ? 'customer' : next === 3 ? 'payment' : 'garment')
    if (productFlow) setProductView(next === 0 ? 'customer' : next === 1 ? 'products' : 'payment')
    dialogRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  function goTailoringView(view: TailoringView) {
    setTailoringView(view)
    setStep(view === 'customer' ? 0 : view === 'review' || view === 'payment' ? 3 : 2)
    dialogRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  function showCheckoutLine(lineId: string) {
    setHighlightedLineId(lineId)
    goStep(1)
    window.setTimeout(() => document.getElementById(`checkout-line-${lineId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 350)
  }
  function goProductView(view: ProductView) {
    setProductView(view)
    setStep(view === 'customer' ? 0 : view === 'products' ? 1 : 3)
    dialogRef.current?.scrollTo({ top: 0, behavior: 'smooth' })
  }
  function currentDraft(): CheckoutDraftData {
    return { lines, customerJobs, customerName, customerId, phone, address, orderDate, advance, paymentMode, splitPayment, notes, step, expandedJob, jobSections,
      ...(tailoringOnly ? { tailoringView } : {}),
      ...(productFlow ? { productView } : {}),
      discountSelection: discount.selection, orderId: editOrder?.id || orderIdRef.current, relatedProductOrderId: draftRelatedId || relatedProductOrder?.id,
      ...(editOrder ? { editing: { orderId: editOrder.id, expectedRevision: editBaseRevision, reason: editReason, preserveDiscount } } : {}) }
  }
  async function saveProgress(auto = false) {
    if (!draftBillKind || saved || busy || photoBusy || scanning || checkoutRunning.current) return
    if (auto && (editOrder || profileEditing || autosaveRunning.current)) return
    if (profileEditing) { goStep(0); setError('Save the selected customer profile edits before saving progress'); return }
    if (autosaveRunning.current) await autosaveRunning.current
    const data = currentDraft()
    if (auto && draftSavedSignature.current === JSON.stringify(data)) return
    const run = (async () => {
      const send = async () => {
        const signature = JSON.stringify({ id: draftStateRef.current.id || draftIdRef.current, expectedRevision: draftStateRef.current.revision, storeId, billKind: draftBillKind, data })
        if (!draftRetry.current || draftRetry.current.signature !== signature) draftRetry.current = { signature, requestId: createUuid() }
        if (new Blob([signature]).size > 8_000_000) throw new Error('Draft photos are too large. Remove extra references.')
        const response = await fetch('/api/fc/drafts', { method: 'POST', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(20000), body: JSON.stringify({ ...JSON.parse(signature), requestId: draftRetry.current.requestId }) })
        return { response, result: await response.json() }
      }
      let { response, result } = await send()
      // The saved draft was deleted from Saved drafts while this bill stayed open: keep the work as a new draft.
      if (response.status === 404 && !editOrder && draftStateRef.current.revision > 0) {
        draftStateRef.current = { id: '', revision: 0 }; draftIdRef.current = createUuid(); draftRetry.current = null
        ;({ response, result } = await send())
      }
      if (!response.ok) throw new Error(result.error || 'Draft save was not confirmed')
      if (result.id !== (draftStateRef.current.id || draftIdRef.current) || !Number.isSafeInteger(result.revision) || result.revision < 1) throw new Error('The server did not confirm saved progress. Keep this form open and retry.')
      draftStateRef.current = { id: result.id, revision: result.revision }
      setDraftId(result.id); setDraftRevision(result.revision); draftSavedSignature.current = JSON.stringify(data)
      draftRetry.current = null
    })()
    if (auto) {
      const tracked = run.then(() => { setAutosaveFailures(0); setAutosaveStatus(`Autosaved ${new Date().toLocaleTimeString('en-IN', { hour: 'numeric', minute: '2-digit' })}`) },
        failure => { setAutosaveFailures(value => value + 1); setAutosaveStatus(`Autosave failed${failure instanceof Error ? `: ${failure.message}` : ''}. Tap Save progress.`) })
        .finally(() => { autosaveRunning.current = null })
      autosaveRunning.current = tracked
      return tracked
    }
    setBusy(true); setError('')
    try {
      await run
      setAutosaveFailures(0); setAutosaveStatus('')
      setDraftMessage(editOrder
        ? 'Order progress saved. Reopen this order and choose Saved progress to continue with this account. The original bill, payments and stock are unchanged.'
        : 'Progress saved online. Authorized staff at this store can reopen it from Saved drafts. No bill, payment or stock movement recorded.')
      setDraftListRefresh(value => value + 1)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save progress') }
    finally { setBusy(false) }
  }
  async function deleteDraft(id: string, label: string) {
    if (!confirm(`Delete the saved draft for ${label}? This cannot be undone. No bill, payment or stock is affected.`)) return
    setDraftListError('')
    try {
      const response = await fetch(`/api/fc/drafts?storeId=${storeId}&billKind=${draftBillKind}&id=${id}`, { method: 'DELETE' })
      const result = await response.json().catch(() => ({}))
      if (!response.ok && response.status !== 404) throw new Error(result.error || 'Could not delete draft')
      setDrafts(list => list.filter(draft => draft.id !== id))
      if (draftStateRef.current.id === id) {
        draftStateRef.current = { id: '', revision: 0 }; draftIdRef.current = createUuid(); draftRetry.current = null
        draftSavedSignature.current = ''; setDraftId(''); setDraftRevision(0); setDraftMessage('')
      }
    } catch (failure) { setDraftListError(failure instanceof Error ? failure.message : 'Could not delete draft') }
  }
  async function resumeDraft(id: string) {
    if ((lines.length || customerJobs.length || customerName.trim() || notes.trim()) && draftSavedSignature.current !== JSON.stringify(currentDraft())
      && !confirm('Replace this unsaved checkout with the saved draft? Save progress first to keep this work.')) return
    setBusy(true); setError('')
    try {
      const response = await fetch(`/api/fc/drafts?storeId=${storeId}&billKind=${draftBillKind}&id=${id}${editOrder ? `&editOrderId=${encodeURIComponent(editOrder.id)}` : ''}`, { cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not reopen draft')
      const data: CheckoutDraftData & { jobCount?: number } = { ...result.draft.data }
      delete data.jobCount
      if (editOrder ? data.editing?.orderId !== editOrder.id : !!data.editing) throw new Error('This saved progress belongs to a different checkout. No fields were replaced.')
      if (data.editing && (!Number.isSafeInteger(data.editing.expectedRevision) || data.editing.expectedRevision < 0)) throw new Error('Saved progress has no valid original order revision. No fields were replaced.')
      setLines(data.lines); setCustomerJobs(data.customerJobs); setCustomerName(data.customerName); setCustomerId(data.customerId)
      setPhone(data.phone); setAddress(data.address); setOrderDate(data.orderDate); setAdvance(data.advance); setPaymentMode(data.paymentMode)
      setSplitPayment(data.splitPayment || emptySplitPayment())
      const restoredJobs = [...data.lines.flatMap(line => line.jobs), ...data.customerJobs]
      const restoredExpandedJob = tailoringOnly && !restoredJobs.some(job => job.id === data.expandedJob) ? restoredJobs[0]?.id || '' : data.expandedJob
      setNotes(data.notes); setStep(data.step); setExpandedJob(restoredExpandedJob); setJobSections(data.jobSections)
      const restoredView = data.tailoringView && tailoringViews.includes(data.tailoringView) ? data.tailoringView : data.step === 0 ? 'customer' : data.step === 3 ? 'payment' : data.jobSections[data.expandedJob] === 4 ? 'design' : data.jobSections[data.expandedJob] === 3 || data.jobSections[data.expandedJob] === 5 ? 'details' : 'garment'
      if (tailoringOnly) setTailoringView(restoredView)
      const restoredProductView = data.productView && productViews.includes(data.productView) ? data.productView : data.step === 0 ? 'customer' : data.step === 1 ? 'products' : 'payment'
      if (productFlow) {
        setProductView(restoredProductView)
        setStep(restoredProductView === 'customer' ? 0 : restoredProductView === 'products' ? 1 : 3)
      }
      setDiscount({ selection: data.discountSelection, quote: null, context: '' })
      if (data.editing) {
        setEditBaseRevision(data.editing.expectedRevision); setEditReason(data.editing.reason); setPreserveDiscount(data.editing.preserveDiscount)
        setRefundConfirmed(false); setReturnedLineIds([])
      }
      orderIdRef.current = data.orderId; checkoutRef.current = null; customerCreateRef.current = null
      setDraftRelatedId(data.relatedProductOrderId || ''); setDraftId(result.draft.id); setDraftRevision(result.draft.revision)
      draftStateRef.current = { id: result.draft.id, revision: result.draft.revision }; setAutosaveStatus(''); setAutosaveFailures(0)
      setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false); setProfileEditing(false)
      draftIdRef.current = result.draft.id; draftRetry.current = null
      draftSavedSignature.current = JSON.stringify({ lines: data.lines, customerJobs: data.customerJobs, customerName: data.customerName, customerId: data.customerId,
        phone: data.phone, address: data.address, orderDate: data.orderDate, advance: data.advance, paymentMode: data.paymentMode,
        splitPayment: data.splitPayment || emptySplitPayment(), notes: data.notes, step: productFlow ? restoredProductView === 'customer' ? 0 : restoredProductView === 'products' ? 1 : 3 : data.step, expandedJob: restoredExpandedJob, jobSections: data.jobSections,
        ...(tailoringOnly ? { tailoringView: restoredView } : {}), ...(productFlow ? { productView: restoredProductView } : {}), discountSelection: data.discountSelection, orderId: data.orderId,
        relatedProductOrderId: data.relatedProductOrderId || relatedProductOrder?.id, ...(data.editing ? { editing: data.editing } : {}) })
      setDraftsOpen(false); setDraftMessage(data.editing
        ? data.editing.expectedRevision !== (editOrder?.checkoutRevision ?? 0)
          ? 'Progress restored, but the original order changed after this draft. Your work is retained; reconcile it with the latest order before applying changes.'
          : 'Order progress restored. Continue editing; applying changes still requires a review, correction reason and fresh refund/stock-return confirmations.'
        : 'Draft reopened. Review dates, prices and stock before completing the bill.')
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not reopen draft') }
    finally { setBusy(false) }
  }
  function closeCheckout() {
    if (saved || !profileEditing && (draftSavedSignature.current === JSON.stringify(currentDraft()) || (!editOrder && !lines.length && !customerJobs.length && !customerName.trim() && !notes.trim()))) { onClose(); return }
    if (confirm(draftId ? 'Discard changes since the last progress save? Your saved progress will remain available.' : editOrder ? 'Close without saving this progress? Use Save order to keep your unfinished work.' : 'Close this bill? Recent changes may not be autosaved yet. Use Save progress first to keep everything. If billing was interrupted, check Orders before starting another bill.')) onClose()
  }

  function patchLine(id: string, patch: Partial<CheckoutLine>) {
    setLines(previous => previous.map(line => line.id === id ? { ...line, ...patch } : line))
  }
  function lineSizes(line: CheckoutLine) {
    const item = catalog.find(entry => entry.stockId === line.stockId)
    return Array.from(new Set([line.size, ...(item ? Object.keys(checkoutSizes(item)) : [])]))
  }
  function patchJob(id: string, patch: Partial<CheckoutJob>) {
    setLines(previous => previous.map(line => ({ ...line, jobs: line.jobs.map(job => job.id === id ? { ...job, ...patch } : job) })))
    setCustomerJobs(previous => previous.map(job => job.id === id ? { ...job, ...patch } : job))
  }
  function newJob(): CheckoutJob {
    const profile = measurementForJob()
    const job: CheckoutJob = { id: createUuid(), type: '', quantity: 1, serviceCharge: 0, addonCharges: 0, addons: [], instructions: '', dueDate: '',
      designPhotos: [], measurementPhotos: [], measurements: { ...profile?.measurements }, measurementUnit: profile?.measurementUnit || 'in', measurementsConfirmed: false }
    newMeasurementJobs.current.add(job.id)
    prefilledMeasurements.current.set(job.id, JSON.stringify([job.measurements, job.measurementUnit]))
    return job
  }
  function addJob(material?: CheckoutLine) {
    const job = newJob()
    if (material) patchLine(material.id, { jobs: [...material.jobs, job] })
    else setCustomerJobs(previous => [...previous, job])
    setExpandedJob(job.id)
    return job
  }
  function chooseGarment(job: CheckoutJob, type: string) {
    const profile = measurementForJob(type, job.id)
    const unchangedPrefill = prefilledMeasurements.current.get(job.id) === JSON.stringify([job.measurements, job.measurementUnit])
    const reuse = profile && (unchangedPrefill || !Object.values(job.measurements).some(value => value.trim()))
    const patch: Partial<CheckoutJob> = { type, serviceCharge: Number(prices[type]?.basePrice || 0), addons: [], addonCharges: 0, measurementsConfirmed: false,
      ...(reuse ? { measurements: { ...profile.measurements }, measurementUnit: profile.measurementUnit } : {}) }
    if (reuse) prefilledMeasurements.current.set(job.id, JSON.stringify([patch.measurements, patch.measurementUnit]))
    else prefilledMeasurements.current.delete(job.id)
    patchJob(job.id, patch)
  }
  function chooseCustomer(customer: { id: string; name: string; phone: string; address: string }) {
    if (customer.id !== customerId && (customer.id || customerId)) {
      const profile = customerMeasurementProfile(customers.find(item => item.id === customer.id))
      const hasValues = jobs.some(job => Object.values(job.measurements).some(value => value.trim()))
      if ((hasValues || jobs.some(job => job.sourceOrderId)) && !confirm('Changing customer will clear purchased-material links and replace job measurements with this customer’s latest confirmed values (or clear them if none). Continue?')) return
      setMarketingConsent(true); setMarketingConsentTouched(false); setMarketingEmail('')
      const apply = (job: CheckoutJob): CheckoutJob => {
        const matched = customerMeasurementProfile(customers.find(item => item.id === customer.id), job.type) || profile
        const updated = { ...job, materials: [], sourceOrderId: undefined, sourceLineId: undefined, sourceOrderNumber: undefined, sourceItemName: undefined, sourceImageUrl: undefined,
          measurements: { ...matched?.measurements }, measurementUnit: matched?.measurementUnit || 'in' as const, measurementsConfirmed: false }
        prefilledMeasurements.current.set(job.id, JSON.stringify([updated.measurements, updated.measurementUnit]))
        return updated
      }
      setLines(previous => previous.map(line => ({ ...line, jobs: line.jobs.map(apply) })))
      setCustomerJobs(previous => previous.map(apply))
      setDraftRelatedId('')
    }
    if (customer.name !== customerName || customer.phone !== phone || customer.id !== customerId) { setDuplicatePhone(false); setAcknowledgeDuplicatePhone(false) }
    setCustomerName(customer.name); setPhone(customer.phone); setAddress(customer.address); setCustomerId(customer.id)
  }
  function addItem(item: typeof catalog[number], size: string) {
    const fabric = (item.itemType || 'Fabric') === 'Fabric'
    const available = fabric ? Number(item.stockMeters || 0) : Number(checkoutSizes(item)[size] || 0)
    const fail = (message: string) => { setError(message); return message }
    if (fabric && !fabricProfiles) return fail(fabricProfileError || 'Wait for fabric selling lengths to load')
    const selling = fabricProfiles?.find(profile => profile.product_id === item.id)
    const qty = fabric ? selling?.mode === 'fixed' ? Number(selling.length) : 0 : 1
    if (!(available > 0) || qty > available) return fail('This variation is out of stock for the selected selling length')
    const price = Number(item.sellingPrice)
    if (!Number.isFinite(price) || !(price > 0)) return fail('Set the selling price in Stock before billing this item')
    const lineSize = fabric ? '' : size
    const existing = linesRef.current.filter(line => line.stockId === item.stockId && line.size === lineSize)
    if (Math.round((existing.reduce((sum, line) => sum + line.qty, 0) + qty) * 1000) > Math.round(available * 1000))
      return fail('This item would exceed available stock. Review the quantities already in the bill.')
    if (existing.some(line => line.price !== price)) return fail('The selling price changed. Remove this item and scan it again before billing.')
    const next = mergeCheckoutLine(linesRef.current, { id: createUuid(), stockId: item.stockId, name: item.name || 'Unnamed stock', category: item.itemType || 'Fabric',
      qty, size: lineSize, price, imageUrl: item.imageUrl, barcodes: [], jobs: [] })
    linesRef.current = next
    setLines(next)
    if (pendingSkuPrice?.id === item.id) setPendingSkuPrice(null)
    setError('')
  }
  function addSuggested(itemId: string) {
    const item = catalog.find(entry => entry.id === itemId)
    if (!item) return 'This item is no longer in stock'
    const size = (item.itemType || 'Fabric') === 'Fabric' ? '' : Object.entries(checkoutSizes(item)).find(([, count]) => Number(count) > 0)?.[0]
    if (size === undefined) return 'This item is out of stock'
    return addItem(item, size)
  }
  async function scanStock(barcode: string) {
    if (tailoringOnly) throw new Error('Tailoring requests cannot sell stock. Use a separate product bill.')
    if (scanBusy.current) throw new Error('Another label is being checked. Retry this label.')
    if (!barcode.trim()) throw new Error('Enter a stock barcode')
    scanBusy.current = true; setScanning(true); setError('')
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), 20000)
    try {
      if (linesRef.current.some(line => line.barcodes.includes(barcode.trim()))) throw new Error('That barcode is already in this bill')
      const response = await fetch(`/api/barcode/lookup?barcode=${encodeURIComponent(barcode.trim())}&storeId=${storeId}`, { credentials: 'include', cache: 'no-store', signal: controller.signal })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Barcode lookup failed')
      const unit = result.kind === 'physical_unit' ? result.unit : null
      const sku = ['product', 'location_item'].includes(result.kind) ? result.item : null
      setLastScanned(null)
      if (!unit && !sku) throw new Error('Scan a physical stock label or product SKU')
      if (unit && (unit.location_type !== storeId || !['available', 'back_room', 'on_rack'].includes(unit.status))
        || sku && result.kind === 'location_item' && result.location !== storeId) throw new Error('This label is not available in the selected store')
      const stockId = unit?.stockId || result.stockId
      const productId = unit?.product_id || sku?.id
      const matches = catalog.filter(item => stockId ? item.stockId === stockId : item.id === productId || item.sourceFabricId === productId)
      if (matches.length > 1) throw new Error('This barcode matches more than one stock item. Reconcile the catalogue before billing.')
      const item = matches[0]
      if (!item) throw new Error('This barcode is not linked to loaded inventory; refresh stock and retry')
      const fabric = (item.itemType || 'Fabric') === 'Fabric'
      if (sku) {
        const price = Number('sellingPrice' in sku ? sku.sellingPrice : item.sellingPrice)
        const pending = { id: item.id, price, sourcePrice: stock.find(entry => entry.id === item.id)?.sellingPrice }
        if (!Number.isFinite(price) || !(price > 0)) {
          setPendingSkuPrice({ ...pending, price: 0 })
          throw new Error('Set the selling price in Stock before billing this item')
        }
        const sizes = Object.entries(checkoutSizes(item)).filter(([, quantity]) => Number(quantity) > 0).map(([size]) => size)
        if (!fabric && sizes.length !== 1) {
          if (!sizes.length) throw new Error('This product has no available stock in the selected store')
          setPendingSkuPrice(pending); setQuery(item.name || ''); goStep(1)
          throw new Error(`Choose a size for ${item.name || 'this product'} from stock. This SKU identifies the product, not an individual size.`)
        }
        if (fabric && fabricProfiles?.find(profile => profile.product_id === item.id)?.mode !== 'fixed') {
          setPendingSkuPrice(pending); setQuery(item.name || ''); goStep(1)
          throw new Error('Choose the metre quantity from stock, or scan a physical fabric piece label.')
        }
        const failure = addItem({ ...item, sellingPrice: price }, fabric ? '' : sizes[0])
        if (failure) throw new Error(failure)
        setScanned('')
        return
      }
      if (!['outfit', 'accessory', 'other', 'fabric_roll', 'fabric_cut'].includes(unit.unit_type)) throw new Error('Scan a physical stock piece or fabric label')
      const canonicalBarcode = String(unit.barcode || barcode.trim())
      if (linesRef.current.some(line => line.barcodes.includes(canonicalBarcode))) throw new Error('That barcode is already in this bill')
      const size = fabric ? '' : unit.size || 'quantity'
      if (!fabric && !(Number(checkoutSizes(item)[size]) > 0)) throw new Error('This label has no available size quantity. Refresh or reconcile the stock label.')
      const selling = fabric ? fabricSelling(unit) : null
      const qty = fabric ? selling?.mode === 'fixed' ? selling.length : 0 : 1
      const price = Number('sellingPrice' in unit ? unit.sellingPrice : item.sellingPrice)
      if (!(Number(unit.current_quantity) > 0) || !Number.isFinite(price) || !(price > 0)) throw new Error('This item has no available stock or selling price')
      if (linesRef.current.some(line => line.stockId === item.stockId && line.size === size && line.price !== price))
        throw new Error('The selling price changed. Remove this item and scan it again before billing.')
      const alreadyAdded = linesRef.current.filter(line => line.stockId === item.stockId && line.size === size).reduce((sum, line) => sum + line.qty, 0)
      const available = fabric ? Number(item.stockMeters || 0) : Number(checkoutSizes(item)[size] || 0)
      if (Math.round((alreadyAdded + qty) * 1000) > Math.round(available * 1000)) throw new Error('This label would exceed available stock. Review the quantities already in the bill.')
      const next = mergeCheckoutLine(linesRef.current, { id: createUuid(), stockId: item.stockId, name: item.name || unit.item_name, category: item.itemType || 'Fabric',
        qty, size, price, imageUrl: item.imageUrl, barcodes: [canonicalBarcode], jobs: [],
        ...(selling?.mode === 'fixed' ? { fabricFixedLength: selling.length } : {}) })
      linesRef.current = next
      setLines(next)
      setLastScanned({ barcode: canonicalBarcode, unit: fabric ? 'metres' : 'pieces' })
      setScanned('')
    } finally { clearTimeout(timeout); scanBusy.current = false; setScanning(false) }
  }
  async function scan(barcode: string) {
    if (tailoringOnly) { setError('Sell stock on a product bill first, then link its material to this tailoring request.'); return false }
    if (!barcode.trim()) return false
    try { await scanStock(barcode); return true }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not scan stock'); return false }
  }
  async function save() {
    if (checkoutRunning.current) return
    checkoutRunning.current = true
    setError('')
    try {
      if (autosaveRunning.current) await autosaveRunning.current
      if (!customerName.trim()) { goStep(0); throw new Error('Enter the customer name') }
      if (profileEditing) { goStep(0); throw new Error('Save the selected customer profile changes before billing') }
      if (address.length > 1000) { goStep(0); throw new Error('Customer address must be 1000 characters or fewer') }
      validateOrderDate(orderDate)
      if (!lines.length && !customerJobs.length) { goStep(1); throw new Error('Add stock or a customer-material stitching service') }
      if (tailoringOnly && lines.length) throw new Error('Tailoring bills cannot sell stock. Link material from a saved product bill instead.')
      if (productOnly && jobs.length) throw new Error('Issue a separate tailoring bill for stitching jobs.')
      try { validateCheckoutJobs(jobs) } catch (failure) {
        goStep(2)
        const incomplete = jobs.find(job => !job.type.trim() || !job.dueDate) || jobs[0]
        if (incomplete) { setExpandedJob(incomplete.id); setJobSections(previous => ({ ...previous, [incomplete.id]: !incomplete.type.trim() ? 1 : 3 })); if (tailoringOnly) setTailoringView(!incomplete.type.trim() ? 'garment' : 'details') }
        throw failure
      }
      if (lines.length > 100 || jobs.length > 50) throw new Error('Use up to 100 stock lines and 50 stitching cards per bill')
      if (!Number.isFinite(paid) || paid < 0 || (!editOrder && paid > total)) throw new Error('Payment must be between zero and the bill total')
      if (editOrder && (!Number.isFinite(paymentNow) || paymentNow < 0 || paymentNow > Math.max(0, total - paid)
        || Math.abs(paymentNow * 100 - Math.round(paymentNow * 100)) > 0.000001)) throw new Error('Payment must be within the balance, with at most two decimal places')
      if (editOrder && paymentMode === 'Mixed' && !paymentNow && Object.values(splitPayment).some(value => value.trim())) throw new Error('Enter the amount received now before splitting it')
      const paymentParts = paymentMode === 'Mixed' && (!editOrder || paymentNow > 0) ? splitPaymentParts(splitPayment, editOrder ? paymentNow : paid) : undefined
      if (editOrder?.status === 'Cancelled') throw new Error('Cancelled orders cannot be edited')
      if (editOrder && editBaseRevision !== (editOrder.checkoutRevision ?? 0)) throw new Error('This saved progress is based on an older version of the order. Your draft is retained; reconcile it with the latest order before applying changes.')
      if (editOrder && !editReason.trim()) throw new Error('Enter a reason for this order correction')
      if (total < 0) throw new Error('The original discount exceeds the corrected subtotal. Change the discount before saving.')
      if (refund > 0 && !refundConfirmed) throw new Error(`Confirm the ${money(refund)} refund before saving`)
      if (refund > 0 && paymentNow > 0) throw new Error('A refund and a new payment cannot be recorded in the same correction')
      if (!(editOrder && preserveDiscount) && hasDiscount(discount.selection) && !quoteReady) throw new Error('Wait for a valid discount quote or remove the discount')
      const requested = new Map<string, number>()
      for (const line of lines) {
        const key = `${line.stockId}:${line.size}`
        const sum = (requested.get(key) || 0) + line.qty
        requested.set(key, sum)
        const item = catalog.find(item => item.stockId === line.stockId)
        const original = editOrder?.items.filter(savedLine => savedLine.stockId === line.stockId && (savedLine.size || '') === line.size) || []
        if (!item && !original.length) throw new Error('A selected item is no longer loaded')
        const fabric = line.category === 'Fabric'
        if (!Number.isFinite(line.qty) || line.qty <= 0 || (fabric ? Math.round(line.qty * 1000) / 1000 !== line.qty : !Number.isSafeInteger(line.qty))) throw new Error('Enter positive metres (up to 3 decimals) or whole-piece quantities')
        if (line.fabricFixedLength && line.qty !== line.fabricFixedLength) throw new Error('Sell the full labelled fabric piece. Use a by-metre roll for a different length.')
        if (!Number.isFinite(line.price) || line.price < 0) throw new Error('Unit prices must be zero or more')
        const available = (item ? fabric ? Number(item.stockMeters || 0) : Number(checkoutSizes(item)[line.size] || 0) : 0)
          + original.reduce((sum, savedLine) => sum + savedLine.qty, 0)
        if (sum > available) throw new Error(`Not enough ${line.name}${line.size ? ` (${line.size})` : ''} in stock`)
      }
      let billingCustomerId = customerId
      if (billKind && !billingCustomerId && !editOrder) {
        const details = { action: 'create', storeId, name: customerName.trim(), phone: phone.trim(), address: address.trim(), acknowledgeDuplicatePhone }
        const identity = JSON.stringify([storeId, details.name, details.phone, details.address])
        if (!customerCreateRef.current || customerCreateRef.current.signature !== identity) customerCreateRef.current = { signature: identity, requestId: createUuid(), customerId: createUuid() }
        setBusy(true)
        const response = await fetch('/api/fc/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
          ...details, customerId: customerCreateRef.current.customerId, requestId: customerCreateRef.current.requestId,
        }) })
        const result = await response.json()
        if (!response.ok) {
          if (result.code === 'duplicate_phone') { setDuplicatePhone(true); goStep(0) }
          throw new Error(result.error || 'Could not save customer. No bill was created.')
        }
        billingCustomerId = result.customer.id
        setCustomerId(billingCustomerId); setDuplicatePhone(false)
      }
      const related = (draftRelatedId ? availableProductOrders.find(order => order.id === draftRelatedId) : relatedProductOrder)?.customerId === billingCustomerId
        ? (draftRelatedId ? availableProductOrders.find(order => order.id === draftRelatedId) : relatedProductOrder) : undefined
      if (draftRelatedId && !related) throw new Error('The draft’s linked product bill is not available yet. Wait for purchase history or review the linked bill before saving.')
      const payload = editOrder ? {
        action: 'edit', orderDate, expectedRevision: editBaseRevision, reason: editReason.trim(), customerId,
        customerName: customerName.trim(), phone: phone.trim(), address: address.trim(), notes: notes.trim(), expectedTotal: total,
        ...(paymentNow > 0 ? { paymentNow, paymentMode, ...(paymentParts ? { paymentParts } : {}) } : {}),
        preserveDiscount, ...(preserveDiscount ? {} : { discountSelection: { ...discount.selection, expectedTotal: total } }),
        items: lines.map(line => ({ id: line.id, stockId: line.stockId, qty: line.qty, size: line.size, price: line.price, barcodes: line.barcodes })),
        garments: [...lines.flatMap(line => line.jobs.map(job => ({ ...job, materialLineId: line.id }))), ...customerJobs.map(job => ({ ...job, materialLineId: null }))],
        physicallyReturnedLineIds: reductions.filter(line => returnedLineIds.includes(line.id)).map(line => line.id), refundConfirmed,
      } : { storeId, orderDate, customerId: billingCustomerId, customerName: customerName.trim(), phone: phone.trim(), address: address.trim(), paymentMode, advancePaid: paid, expectedTotal: total,
        ...(paymentParts ? { paymentParts } : {}),
        ...(draftStateRef.current.id ? { draftId: draftStateRef.current.id, draftRevision: draftStateRef.current.revision } : {}),
        ...(billKind ? { billKind, purchaseId: related?.purchaseId || related?.id || orderIdRef.current,
          ...(related ? { relatedProductOrderId: related.id } : {}) } : {}),
        ...(hasDiscount(discount.selection) ? { discountSelection: { ...discount.selection, expectedTotal: total } } : {}),
        items: lines.map(line => ({ id: line.id, stockId: line.stockId, qty: line.qty, size: line.size, barcodes: line.barcodes, jobs: line.jobs })), customerJobs }
      const signature = JSON.stringify(payload)
      if (new Blob([signature]).size > 8_000_000) throw new Error('Photo references make this bill too large. Remove extra photos or use smaller cropped references before saving.')
      if (!checkoutRef.current || checkoutRef.current.signature !== signature) checkoutRef.current = { signature, requestId: createUuid(), orderId: editOrder?.id || orderIdRef.current }
      setBusy(true)
      const response = await fetch('/api/fc/checkout', { method: editOrder ? 'PATCH' : 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, requestId: checkoutRef.current.requestId, orderId: checkoutRef.current.orderId }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not save bill. No completion confirmed.')
      setSaved(true); setSavedOrder(result.order); setBill(orderReceipt(result.order))
      if (!editOrder && marketingConsent && (phone.trim() || marketingEmail.trim())) {
        void fetch('/api/marketing/contacts', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ phone: phone.trim(), email: marketingEmail.trim(), name: customerName.trim(), offlineCustomerId: billingCustomerId,
            origin: 'store', source: 'store_billing', respectOptOut: !marketingConsentTouched, whatsapp: true, emailOptIn: !!marketingEmail.trim(), ads: true }) })
          .then(response => { if (!response.ok) setError('Bill saved, but marketing consent was not recorded. Add it again from the customer later.') })
          .catch(() => setError('Bill saved, but marketing consent was not recorded. Add it again from the customer later.'))
      }
      try { await onSaved(result.order) } catch (failure) { setError(`Bill saved, but stock refresh failed: ${failure instanceof Error ? failure.message : 'refresh the page'}`) }
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save bill') }
    finally { setBusy(false); checkoutRunning.current = false }
  }

  async function photos(job: CheckoutJob, kind: 'designPhotos' | 'measurementPhotos' | 'customerFabricPhotos' | 'samplePhotos', files: FileList | readonly string[] | null) {
    if (!files?.length) return
    setPhotoBusy(true); setError('')
    const existing = job[kind] || []
    try {
      if (existing.length + files.length > 4) throw new Error('Use up to four photos in each section')
      const compressed = await Promise.all(Array.from<File | string>(files).map(file => typeof file === 'string' ? file : compressImage(file, kind === 'measurementPhotos' ? 1400 : 900, kind === 'measurementPhotos' ? 1400 : 900, 0.72)))
      if (compressed.some(image => image.length > 2000000)) throw new Error('Photo is too large; crop the reference and try again')
      // Store photos in Storage immediately; the draft then carries only small
      // references, so autosave never resends base64 images (Disk-IO outage fix).
      // If upload fails, keep the compressed image inline — the draft API
      // externalizes it server-side before saving.
      let images = compressed
      const inline = compressed.filter(image => image.startsWith('data:image/'))
      if (inline.length) {
        try {
          const response = await fetch('/api/fc/draft-media', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, signal: AbortSignal.timeout(30000),
            body: JSON.stringify({ orderId: editOrder?.id || orderIdRef.current, storeId, images: inline }) })
          const result = await response.json().catch(() => ({}))
          if (response.ok && Array.isArray(result.images) && result.images.length === inline.length) {
            let next = 0
            images = compressed.map(image => image.startsWith('data:image/') ? result.images[next++] : image)
          }
        } catch { /* inline fallback; server externalizes on draft save */ }
      }
      patchJob(job.id, { [kind]: [...existing, ...images], ...(kind === 'measurementPhotos' ? { measurementsConfirmed: false } : {}) })
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not load photos') }
    finally { setPhotoBusy(false) }
  }

  const renderJob = (job: CheckoutJob, material?: CheckoutLine) => {
    const measurementSources = [
      ...currentMeasurementSources.filter(source => source.id !== `current:${job.id}`),
      ...(loadedCustomer?.id === customerId ? savedMeasurementSources.filter(source => source.orderId !== editOrderId) : []),
    ]
    const measurementSource = measurementSources.find(source => source.id === measurementSourcesByJob[job.id]) || measurementSources[0]
    const materials = checkoutMaterials(job)
    const sourceOrder = availableProductOrders.find(order => order.id === job.sourceOrderId)
    const sourceLine = sourceOrder?.items.find(line => line.id === job.sourceLineId)
    const materialImage = sourceLine?.imageUrl || job.sourceImageUrl || material?.imageUrl
    const materialLabel = materials.length > 1 ? `${materials.length} fabrics · ${materials.map(value => value.usage).join(' + ')}` : sourceLine?.itemName || job.sourceItemName || material?.name || (job.sourceOrderId ? 'Linked purchased material' : 'Customer fabric')
    const presetNames = Array.from(new Set([...Object.keys(prices), ...Object.keys(STITCHING_MEASUREMENTS), 'Pants', 'Alteration', ...(job.type ? [job.type] : [])]))
    const fields = Array.from(new Set([...getStitchingMeasurementFields(job.type), ...(prices[job.type]?.measurements || [])]))
    const activeSection = jobSections[job.id] ?? 1
    const openSection = (number: number) => setJobSections(previous => ({ ...previous, [job.id]: number }))
    const designOpen = designPanels[job.id] || []
    const toggleDesign = (name: string) => setDesignPanels(previous => {
      const current = previous[job.id] || []
      return { ...previous, [job.id]: current.includes(name) ? current.filter(value => value !== name) : [...current, name] }
    })
    const primaryFields = tailoringOnly ? Array.from(new Set([...getStitchingPresetFields(job.type), ...(prices[job.type]?.measurements || []), ...Object.keys(job.measurements).filter(name => !fields.includes(name))])) : []
    const remainingFields = [...fields, ...Object.keys(job.measurements)].filter(name => !primaryFields.includes(name))
    const measurementInputs = (names: string[]) => <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4">{names.map(name => <label key={name} className="text-xs text-emerald-100">{stitchingMeasurementLabel(name)} · {job.measurementUnit}<input data-measurement-value aria-label={`${name} ${job.id}`} className={field} value={job.measurements[name] || ''} maxLength={40} placeholder="—" onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); nextMeasurementInput(event.currentTarget) } }} onChange={event => patchJob(job.id, { measurements: { ...job.measurements, [name]: event.target.value }, measurementsConfirmed: false })} /></label>)}</div>
    const drawingBook = <MeasurementDrawing key="drawing" value={job.measurementBook} triggerClassName={tailoringOnly ? 'tailoring-design-choice' : undefined} trigger={tailoringOnly ? <><span className="tailoring-design-icon"><PenTool size={20} aria-hidden="true" /></span><strong>Draw design</strong></> : undefined} details={{ type: job.type, measurements: job.measurements, unit: job.measurementUnit, confirmed: job.measurementsConfirmed, instructions: job.instructions, dueDate: job.dueDate, quantity: job.quantity, fabric: tailoringFabricLabel({ ...job, materials: checkoutMaterials(job) }), addons: job.addons, customerName, orderNumber: editOrder?.orderNumber, slipCode: editOrder?.id && job.id ? tailorSlipCode(editOrder.id, job.id) : undefined, orderDate, takenBy: editOrder ? orderTakenBy(editOrder) : staffName, garmentCharge: job.serviceCharge + job.addonCharges, billTotal: total, paid, billTotalPending: !(editOrder && preserveDiscount) && hasDiscount(discount.selection) && !quoteReady }} references={[
      ...(job.samplePhotos || []).map((src, index) => ({ src, label: `customer sample ${index + 1}`, kind: 'sample' as const })),
      ...(job.designPhotos || []).map((src, index) => ({ src, label: `design reference ${index + 1}`, kind: 'design' as const })),
      ...(job.customerFabricPhotos || []).map((src, index) => ({ src, label: `customer fabric ${index + 1}`, kind: 'fabric' as const })),
      ...job.measurementPhotos.map((src, index) => ({ src, label: `measurement sheet ${index + 1}`, kind: 'measurement' as const })),
      ...checkoutMaterials(job).flatMap(reference => {
        const item = availableProductOrders.find(order => order.id === reference.sourceOrderId)?.items.find(line => line.id === reference.sourceLineId)
        const src = reference.sourceImageUrl || item?.imageUrl
        return src ? [{ src, label: reference.sourceItemName || item?.itemName || 'purchased fabric', kind: 'fabric' as const }] : []
      }),
      ...(materialImage ? [{ src: materialImage, label: materialLabel, kind: 'fabric' as const }] : []),
    ]} onSave={measurementBook => { setError(''); patchJob(job.id, { measurementBook }) }} />
    const cardProps = (number: number) => ({
      id: `job-${job.id}-section-${number}`, number,
      friendly: tailoringOnly,
      hideNext: tailoringOnly,
      expanded: tailoringOnly ? tailoringView === 'garment' ? number === 1 || number === 2 : tailoringView === 'design' ? number === 4 : tailoringView === 'details' && (number === 3 || number === 5) : activeSection === number,
      onToggle: () => openSection(activeSection === number ? 0 : number),
      onNext: () => {
        if (tailoringOnly && number === 1 && !job.type.trim()) { setError('Choose the garment before continuing.'); return }
        if (tailoringOnly && number === 3 && !job.dueDate) { setError('Add the promised delivery date before continuing.'); return }
        setError(''); openSection(number === 5 ? 0 : number + 1)
      },
      nextLabel: number === 5 ? 'Finish job setup' : `Next: ${['', '', 'Material', 'Delivery & charges', 'Design', 'Measurements'][number + 1]}`,
    })
    const jobContent = <div className={`space-y-3 ${tailoringOnly ? 'tailoring-job-content' : 'mt-3'}`}>
      {!tailoringOnly && <p className="text-xs text-emerald-200">Open a card below. Start with the garment, then work down.</p>}
      {!tailoringOnly && activeSection === 0 && <p role="status" className="rounded-xl bg-emerald-950 p-3 text-xs text-lime-200">{!job.type.trim() || !job.dueDate ? 'Choose a garment and delivery date before saving.' : 'Job details retained. Add another job or continue to Payment to save the order.'}</p>}
      <StitchingSetupCard {...cardProps(1)} title="Garment" summary={job.type ? `${job.type} · ${job.quantity} garment(s)` : 'Choose garment'} hint="Choose a garment or service from the list." complete={Boolean(job.type.trim())}>
      {!tailoringOnly && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" aria-label={`Quick garment choices ${job.id}`}>{['Kurta', 'Blouse', 'Trousers', '3-piece Suit Set', 'Alteration'].map(type => <button key={type} type="button" aria-pressed={job.type === type} className={`${button} flex min-h-16 items-center justify-center gap-2 ${job.type === type ? 'border-lime-300 bg-emerald-800' : 'bg-gray-950'}`} onClick={() => job.type !== type && chooseGarment(job, type)}><Scissors className="h-4 w-4 shrink-0" aria-hidden="true" />{type}</button>)}</div>}
      <label className="block text-xs">Garment / service<select aria-label={`Garment ${job.id}`} className={field} value={job.type} onChange={event => chooseGarment(job, event.target.value)}><option value="">Choose service...</option>{presetNames.map(name => <option key={name}>{name}</option>)}</select></label>
      <label className="block text-xs">Number of garments<input aria-label={`Garment quantity ${job.id}`} type="number" min="1" step="1" className={field} value={job.quantity} onChange={event => patchJob(job.id, { quantity: Number(event.target.value) })} /></label>
      </StitchingSetupCard>
      <StitchingSetupCard {...cardProps(2)} title="Material" summary={materialLabel} hint={tailoringOnly ? 'Tap a purchased fabric photo, or use the customer’s own material.' : 'Use an item already on this bill, or the customer’s own fabric.'}>
      {tailoringOnly && <>
        {purchaseHistoryLoading && <p role="status" className="text-xs text-emerald-200">Loading purchase photos...</p>}
        {purchaseHistoryError && <div role="alert" className="rounded-xl bg-red-950 p-3 text-xs text-red-200">{purchaseHistoryError}. Some purchases may be missing.<button type="button" className={button} onClick={() => setPurchaseHistoryRetry(previous => previous + 1)}>Retry purchases</button></div>}
        <PurchasedMaterialPicker orders={availableProductOrders} jobId={job.id} sourceOrderId={job.sourceOrderId} sourceLineId={job.sourceLineId} materials={materials}
          onMaterialsChange={selected => patchJob(job.id, { materials: selected, sourceOrderId: selected[0]?.sourceOrderId, sourceLineId: selected[0]?.sourceLineId,
            sourceImageUrl: selected[0]?.sourceImageUrl, sourceItemName: selected[0]?.sourceItemName, sourceOrderNumber: selected[0]?.sourceOrderNumber })}
          onSelect={(orderId, lineId) => patchJob(job.id, { sourceOrderId: orderId, sourceLineId: lineId, sourceImageUrl: undefined, sourceItemName: undefined, sourceOrderNumber: undefined })} />
      </>}
      {!tailoringOnly && <label className="block text-xs">Material for the tailor<select aria-label={`Stitching material ${job.id}`} className={field} value={material?.id || ''} onChange={event => {
        try {
          const moved = moveCheckoutJob(lines, customerJobs, job.id, event.target.value)
          setLines(moved.lines); setCustomerJobs(moved.customerJobs); setError('')
        } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not change stitching material') }
      }}><option value="">Customer&apos;s own material — no stock used</option>{lines.map(line => <option key={line.id} value={line.id}>{line.name}{line.size && line.size !== 'quantity' ? ` · ${line.size}` : ''} · {line.qty} {line.category === 'Fabric' ? 'm' : 'pieces / sets'}</option>)}</select></label>}
      {!tailoringOnly && job.sourceOrderId ? <div className="material-preview flex items-center gap-3 rounded-2xl border border-violet-400 p-3"><div className="h-16 w-16 shrink-0"><MaterialPhoto key={materialImage} src={materialImage} name={materialLabel} enlarge /></div><div className="min-w-0"><p className="break-words text-sm font-bold text-violet-100">{materialLabel}</p><p className="mt-1 text-xs text-emerald-100">{sourceOrder?.orderNumber || job.sourceOrderNumber || 'Original product bill'}{sourceLine ? ` · ${sourceLine.qty} ${sourceLine.unitType === 'fabric_roll' ? 'm' : 'pieces'}` : ''}</p></div></div> : material ? <div className="flex items-center gap-3 rounded-lg bg-violet-950/40 p-2">
        {material.imageUrl && <img src={material.imageUrl} alt={`Stitching material ${material.name}`} className="h-16 w-16 rounded object-cover" />}
        <p className="text-sm">Tailor material: <strong>{material.name}</strong>{material.size && material.size !== 'quantity' ? ` · ${material.size}` : ''} · {material.qty} {material.category === 'Fabric' ? 'm purchased' : 'pieces / sets purchased'}. Link only; stock is not deducted again.</p>
      </div> : <div className={`space-y-2 rounded-xl p-3 ${tailoringOnly ? 'own-fabric-fields' : 'border border-amber-700/60 bg-amber-950/20'}`}>
        {!tailoringOnly && <p className="text-sm font-bold text-amber-100">Customer&apos;s own fabric · no stock or barcode needed</p>}
        {tailoringOnly && !!materials.length && <p className="text-xs text-emerald-200">Additional customer-owned fabric (optional)</p>}
        <div className="flex flex-wrap items-end gap-2">
          <label className="min-w-40 flex-1 text-xs">Fabric length / quantity<input aria-label={`Customer fabric quantity ${job.id}`} className={field} maxLength={60} value={job.customerFabricQty || ''} onChange={event => patchJob(job.id, { customerFabricQty: event.target.value })} placeholder="e.g. 2.5 m, or 3 pc suit" /></label>
          <QCPhotoCapture compact disabled={step !== 2 || expandedJob !== job.id || (tailoringOnly ? tailoringView !== 'garment' : activeSection !== 2)} label={`customer fabric ${job.id}`} maxDimension={1000} onCapture={photo => void photos(job, 'customerFabricPhotos', [photo])} />
          <label className={button}>Gallery<input aria-label={`customerFabricPhotos Gallery ${job.id}`} className="sr-only" type="file" accept="image/*" multiple onChange={event => { void photos(job, 'customerFabricPhotos', event.target.files); event.target.value = '' }} /></label>
        </div>
        {!!job.customerFabricPhotos?.length && <div className="flex flex-wrap gap-2">{job.customerFabricPhotos.map((image, index) => <div key={index}><a href={image} target="_blank" rel="noreferrer"><img src={image} alt={`Customer fabric ${index + 1}`} className="h-20 w-20 rounded-lg object-cover" /></a><button type="button" className="block text-xs text-red-200" aria-label={`Remove customer fabric photo ${index + 1} ${job.id}`} onClick={() => patchJob(job.id, { customerFabricPhotos: job.customerFabricPhotos!.filter((_, position) => position !== index) })}>Remove</button></div>)}</div>}
        {!tailoringOnly && <p className="text-xs text-emerald-200">Shop fabric or a suit set instead? Add it under Choose stock, then select it above.</p>}
      </div>}
      </StitchingSetupCard>
      <StitchingSetupCard {...cardProps(3)} title="Delivery & charges" summary={`${job.dueDate ? `Due ${job.dueDate}` : 'Set delivery date'} · ${money(job.serviceCharge + job.addonCharges)}`} hint="Set the promised date and the total charges for this job." complete={Boolean(job.dueDate)}>
      <div className="grid grid-cols-2 gap-3">
        <label className="text-xs">Promised delivery<input aria-label={`Delivery ${job.id}`} type="date" className={field} value={job.dueDate} onChange={event => patchJob(job.id, { dueDate: event.target.value })} /></label>
        <div className="rounded-xl bg-gray-950 p-3 text-xs text-emerald-200">Job total<strong className="mt-1 block text-lg text-lime-200">{money(job.serviceCharge + job.addonCharges)}</strong></div>
        <label className="text-xs">Stitching charge (total)<input aria-label={`Stitching charge ${job.id}`} type="number" min="0" step="0.01" className={field} value={job.serviceCharge} onChange={event => patchJob(job.id, { serviceCharge: Number(event.target.value) })} /></label>
        <label className="text-xs">Design / add-ons charge (total)<input aria-label={`Design charge ${job.id}`} type="number" min="0" step="0.01" className={field} value={job.addonCharges} onChange={event => patchJob(job.id, { addonCharges: Number(event.target.value) })} /></label>
      </div>
      {!tailoringOnly && <p className="text-xs font-bold text-lime-200">This card: {job.quantity} garment(s) · {money(job.serviceCharge + job.addonCharges)} total service charge</p>}
      {Object.keys(prices[job.type]?.addons || {}).length > 0 && <div className="flex flex-wrap gap-2">{Object.entries(prices[job.type].addons || {}).map(([name, charge]) => <label key={name} className="flex min-h-11 items-center gap-2 rounded-lg border border-violet-800 px-3 text-xs"><input type="checkbox" checked={job.addons.includes(name)} onChange={event => patchJob(job.id, {
        addons: event.target.checked ? [...job.addons, name] : job.addons.filter(addon => addon !== name),
        addonCharges: Math.max(0, job.addonCharges + (event.target.checked ? Number(charge) : -Number(charge))),
      })} />{name} · {money(Number(charge))}</label>)}</div>}
      </StitchingSetupCard>
      <StitchingSetupCard {...cardProps(4)} title="Design" summary={`${job.designPhotos.length} photos${job.instructions.trim() ? ' · Instructions added' : ''}`} hint="Use photos, garment instructions, a drawing or extra-material details in any combination, or skip this step. Garment instructions print on tailor, customer and Poshakh copies." optional complete={Boolean(job.designPhotos.length || job.instructions.trim() || job.measurementBook)}>
      {tailoringOnly && <><div className="tailoring-design-options">{[
        { name: 'photo', title: 'Add photo', Icon: ImagePlus },
        { name: 'notes', title: 'Garment instructions', Icon: Pencil },
        { name: 'drawing', title: 'Draw design', Icon: PenTool },
        { name: 'extras', title: 'Extra materials', Icon: Plus },
      ].map(({ name, title, Icon }) => name === 'drawing' ? drawingBook : <button key={name} type="button" className="tailoring-design-choice" aria-expanded={designOpen.includes(name)} aria-controls={`job-${job.id}-design-${name}`} onClick={() => toggleDesign(name)}><span className="tailoring-design-icon"><Icon size={20} aria-hidden="true" /></span><strong>{title}</strong></button>)}</div></>}
      <div id={tailoringOnly ? `job-${job.id}-design-notes` : undefined} hidden={tailoringOnly && !designOpen.includes('notes')} className={tailoringOnly ? 'tailoring-design-tool' : ''}>
        <label className="block text-xs">{tailoringOnly ? 'Garment instructions (prints on copies)' : 'Design / alteration instructions (prints on copies)'}<textarea aria-label={`Instructions ${job.id}`} className={field} maxLength={2000} value={job.instructions} onChange={event => patchJob(job.id, { instructions: event.target.value })} placeholder="Neckline, sleeves, lining, beads, extra fabric..." /></label></div>
      {tailoringOnly && <div id={`job-${job.id}-design-extras`} hidden={!designOpen.includes('extras')} className="tailoring-design-tool"><strong>Extra materials to source</strong><p>List materials in the garment instructions. This does not add a charge.</p><label className="block text-xs">Garment instructions (prints on copies)<textarea aria-label={`Extra materials notes ${job.id}`} className={field} maxLength={2000} value={job.instructions} onChange={event => patchJob(job.id, { instructions: event.target.value })} placeholder="For example: lining, beads, extra fabric..." /></label></div>}
      {(['designPhotos'] as const).map(kind => <details open hidden={tailoringOnly && !designOpen.includes('photo')} id={tailoringOnly ? `job-${job.id}-design-photo` : undefined} key={kind} className={`space-y-2 rounded-xl p-2 ${tailoringOnly ? 'design-photo-card' : 'border border-violet-800'}`}>
        <summary className="min-h-11 cursor-pointer py-2 text-xs font-bold">{tailoringOnly ? `Reference photos · ${job[kind].length}` : `Design reference photos · ${job[kind].length} attached`}</summary>
        <div className="flex flex-wrap items-start gap-2"><QCPhotoCapture compact disabled={step !== 2 || expandedJob !== job.id || (tailoringOnly ? tailoringView !== 'design' || !designOpen.includes('photo') : activeSection !== 4)} label={`design reference ${job.id}`} maxDimension={1000} onCapture={photo => void photos(job, kind, [photo])} /><label className={button}>Gallery<input aria-label={`${kind} Gallery ${job.id}`} className="sr-only" type="file" accept="image/*" multiple onChange={event => { void photos(job, kind, event.target.files); event.target.value = '' }} /></label></div>
        <div className="flex flex-wrap gap-2">{job[kind].map((image, index) => <div key={index}><a href={image} target="_blank" rel="noreferrer"><img src={image} alt={`Design ${index + 1}`} className="h-24 w-24 rounded-lg object-cover" /></a><button type="button" className="min-h-11 text-xs text-red-200" aria-label={`Remove ${kind} ${index + 1} ${job.id}`} onClick={() => patchJob(job.id, { designPhotos: job.designPhotos.filter((_, position) => position !== index) })}>Remove photo</button></div>)}</div>
      </details>)}
      </StitchingSetupCard>
      <StitchingSetupCard {...cardProps(5)} title="Measurements" summary={`${Object.values(job.measurements).filter(value => value.trim()).length} values · ${job.measurementsConfirmed ? 'Confirmed' : 'Pending'}${job.samplePhotos?.length ? ` · ${job.samplePhotos.length} sample photo(s)` : ''}`} hint="Enter only the measurements you need. Tab or Enter moves to the next value. Verify values and units before confirming; measurements can be completed before cutting." complete={job.measurementsConfirmed}>
      {!tailoringOnly && drawingBook}
      {!tailoringOnly && <div className="flex flex-wrap items-start gap-2"><QCPhotoCapture compact disabled={step !== 2 || expandedJob !== job.id || activeSection !== 5} label={`measurement sheet ${job.id}`} maxDimension={1600} onCapture={photo => void photos(job, 'measurementPhotos', [photo])} /><label className={button}>Gallery<input aria-label={`measurementPhotos Gallery ${job.id}`} className="sr-only" type="file" accept="image/*" multiple onChange={event => { void photos(job, 'measurementPhotos', event.target.files); event.target.value = '' }} /></label></div>}
      <div className="flex flex-wrap gap-2">{job.measurementPhotos.map((image, index) => <div key={index}><a href={image} target="_blank" rel="noreferrer"><img src={image} alt={`Measurement ${index + 1}`} className="h-20 w-20 rounded-lg object-cover" /></a><button type="button" className="min-h-11 text-xs text-red-200" aria-label={`Remove measurementPhotos ${index + 1} ${job.id}`} onClick={() => patchJob(job.id, { measurementPhotos: job.measurementPhotos.filter((_, position) => position !== index), measurementsConfirmed: false })}>Remove photo</button></div>)}</div>
      {!tailoringOnly && <MeasurementImageReader photos={job.measurementPhotos} fields={fields} measurements={job.measurements} measurementUnit={job.measurementUnit} instructions={job.instructions} onApply={(measurements, unit, instructions) => patchJob(job.id, {
          measurements, ...(unit ? { measurementUnit: unit } : {}), instructions, measurementsConfirmed: false,
        })} />}
      <div className="space-y-2 rounded-xl border border-sky-800 bg-sky-950/20 p-2">
        <p className="text-xs font-bold text-sky-100">Customer sample photo · optional</p>
        <p className="text-xs text-emerald-200">Customer gave a sample garment to match? Photograph it here. It prints on the tailor copy as &quot;Customer sample · match this&quot;.</p>
        <div className="flex flex-wrap items-start gap-2"><QCPhotoCapture compact disabled={step !== 2 || expandedJob !== job.id || (tailoringOnly ? tailoringView !== 'details' : activeSection !== 5)} label={`customer sample ${job.id}`} maxDimension={1000} onCapture={photo => void photos(job, 'samplePhotos', [photo])} /><label className={button}>Gallery<input aria-label={`samplePhotos Gallery ${job.id}`} className="sr-only" type="file" accept="image/*" multiple onChange={event => { void photos(job, 'samplePhotos', event.target.files); event.target.value = '' }} /></label></div>
        {!!job.samplePhotos?.length && <div className="flex flex-wrap gap-2">{job.samplePhotos.map((image, index) => <div key={index}><a href={image} target="_blank" rel="noreferrer"><img src={image} alt={`Customer sample ${index + 1}`} className="h-20 w-20 rounded-lg object-cover" /></a><button type="button" className="min-h-11 text-xs text-red-200" aria-label={`Remove sample photo ${index + 1} ${job.id}`} onClick={() => patchJob(job.id, { samplePhotos: job.samplePhotos!.filter((_, position) => position !== index) })}>Remove photo</button></div>)}</div>}
      </div>
      <div className="rounded-lg border border-emerald-800 p-2">
        <label className="block text-xs">Units<select aria-label={`Measurement units ${job.id}`} className={field} value={job.measurementUnit} onChange={event => patchJob(job.id, { measurementUnit: event.target.value === 'cm' ? 'cm' : 'in', measurementsConfirmed: false })}><option value="in">Inches</option><option value="cm">Centimetres</option></select></label>
        {tailoringOnly ? <div className="flex items-center justify-between text-xs"><span>Check units before confirming</span><CheckoutHelp label={`Measurement units ${job.id}`}>All values are in {job.measurementUnit === 'in' ? 'inches' : 'centimetres'}. Changing units does not convert entered numbers. Saved customer values include their saved units; review every value for this order.</CheckoutHelp></div> : <><p className="my-2 text-xs text-emerald-200">All values on this card are in {job.measurementUnit === 'in' ? 'inches' : 'centimetres'}. Changing units does not convert entered numbers; review them before confirming.</p>{selectedCustomer && <p className="text-xs text-emerald-200">Confirmed customer measurements prefill new jobs with their saved units. Review every value for this order.</p>}</>}
        {selectedCustomer && <button type="button" className={button} disabled={purchaseHistoryLoading && !measurementForJob(job.type, job.id)} onClick={() => {
          setMeasurementNotice(null)
          const profile = measurementForJob(job.type, job.id)
          if (!profile && purchaseHistoryError) { setError(`Could not load saved measurements: ${purchaseHistoryError}. Retry loading customer details.`); return }
          if (!profile) { setMeasurementNotice({ jobId: job.id, customerId: selectedCustomer.id }); return }
          if (Object.values(job.measurements).some(value => value.trim()) && !confirm('Replace this job’s measurements and units with the saved customer values?')) return
          patchJob(job.id, { measurements: { ...profile.measurements }, measurementUnit: profile.measurementUnit, measurementsConfirmed: false })
        }}>{purchaseHistoryLoading && !measurementForJob(job.type, job.id) ? 'Loading customer measurements…' : 'Use saved customer measurements (review units)'}</button>}
        {selectedCustomer && measurementNotice?.jobId === job.id && measurementNotice.customerId === selectedCustomer.id && <p role="status" className="checkout-measurement-notice">No measurements with known units found. Enter them below and confirm them for this garment. <button type="button" onClick={() => setMeasurementNotice(null)} aria-label="Dismiss measurement notice">Dismiss</button></p>}
        {measurementSource && <div className="mt-2 space-y-2">
          <label className="block text-xs">Copy measurements from
            <select aria-label={`Measurement source ${job.id}`} className={field} value={measurementSource.id}
              onChange={event => setMeasurementSourcesByJob(previous => ({ ...previous, [job.id]: event.target.value }))}>
              {measurementSources.map(source => <option key={source.id} value={source.id}>{source.label} · {source.measurementUnit}</option>)}
            </select>
          </label>
          <button type="button" className={button} onClick={() => {
            if (Object.values(job.measurements).some(value => value.trim()) && !confirm('Replace this garment’s measurements and units?')) return
            patchJob(job.id, { measurements: { ...measurementSource.measurements }, measurementUnit: measurementSource.measurementUnit, measurementsConfirmed: false })
            setMeasurementNotice(null)
          }}>Copy measurements</button>
          <p className="text-xs">Review the values and units, then confirm for this garment. Photos are not copied.</p>
        </div>}
        {purchaseHistoryError && <p className="text-xs text-red-200">{purchaseHistoryError} <button type="button" className={button} onClick={() => setPurchaseHistoryRetry(value => value + 1)}>Retry customer details</button></p>}
        {!tailoringOnly && <p className="my-2 text-xs text-lime-200">Tab or Enter moves to the next value. All groups are optional; fill only what is needed.</p>}
        <div data-measurement-grid className="space-y-3">{tailoringOnly && !!primaryFields.length && <div>{measurementInputs(primaryFields)}</div>}{groupStitchingMeasurements(remainingFields).map(group => <details key={group.name} className="rounded-xl border border-emerald-800 p-3"><summary className="min-h-11 cursor-pointer py-2 text-sm font-bold text-lime-200">{group.name} · {group.fields.filter(name => job.measurements[name]?.trim()).length}/{group.fields.length}</summary>
          {measurementInputs(group.fields)}
        </details>)}</div>
        <label className="mt-3 flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={job.measurementsConfirmed} onChange={event => patchJob(job.id, { measurementsConfirmed: event.target.checked })} />Staff checked values and units against the customer/reference</label>
      </div>
      {!job.measurementsConfirmed && <p className="text-xs text-amber-200">{tailoringOnly ? 'Pending · confirm before cutting' : 'This job will be marked measurements pending. Confirm them before cutting.'}</p>}
      </StitchingSetupCard>
      <details hidden={tailoringOnly && tailoringView !== 'garment'} className="rounded-xl border border-gray-700 p-3"><summary className="min-h-11 cursor-pointer py-2 text-xs text-emerald-200">More job actions</summary>
      <div className="flex flex-wrap gap-2"><button type="button" className={button} onClick={() => {
        const copy = duplicateCheckoutJob(job, createUuid())
        if (material) patchLine(material.id, { jobs: [...material.jobs, copy] })
        else setCustomerJobs(previous => [...previous, copy])
        setExpandedJob(copy.id)
      }}>Duplicate job</button><button type="button" className={`${button} text-red-200`} onClick={() => {
        setLines(previous => previous.map(line => ({ ...line, jobs: line.jobs.filter(item => item.id !== job.id) })))
        setCustomerJobs(previous => previous.filter(item => item.id !== job.id))
        if (tailoringOnly && expandedJob === job.id) setExpandedJob(jobs.find(item => item.id !== job.id)?.id || '')
      }}>Remove service</button></div>
      {tailoringOnly ? <CheckoutHelp label={`Duplicate job ${job.id}`}>Duplicate copies the job, not its material. Check measurements again.</CheckoutHelp> : <p className="mt-2 text-xs text-emerald-200">Duplicate copies the job, not its material. Check measurements again.</p>}</details>
      </div>
    if (tailoringOnly) return <div key={job.id} id={`stitching-job-${job.id}`} hidden={expandedJob !== job.id} role="group" aria-label={`Stitching ${job.type || 'new service'}`} className="tailoring-job">{jobContent}</div>
    return <details key={job.id} id={`stitching-job-${job.id}`} open={expandedJob === job.id} onToggle={event => {
      const open = event.currentTarget.open
      setExpandedJob(previous => open ? job.id : previous === job.id ? '' : previous)
    }} aria-label={`Stitching ${job.type || 'new service'}`} className="rounded-2xl border border-violet-800/70 bg-violet-950/10 p-3 sm:p-4">
      <summary className="min-h-11 cursor-pointer text-sm font-bold text-violet-100">
        {job.type || 'New stitching job'} × {job.quantity}<span className="ml-2 inline-block text-lime-200">{money(job.serviceCharge + job.addonCharges)}</span>
        <span className="mt-1 block text-xs font-normal text-emerald-200">{materialLabel} · {job.dueDate ? `Due ${job.dueDate}` : 'Set delivery date'} · {job.measurementsConfirmed ? 'Measurements checked' : 'Measurements pending'}</span>
      </summary>
      {jobContent}
    </details>
  }

  const slideAction = compactCheckout && !editOrder && !tailoringOnly && !productFlow
  const tailoringIndex = tailoringViews.indexOf(tailoringView)
  const productIndex = productViews.indexOf(productView)
  const billPaymentLayout = (tailoringOnly && tailoringView === 'payment') || (productFlow && productView === 'payment') || (legacyEdit && step === 3)
  const stepGuidance = tailoringOnly ? ['Find an existing customer or add their details.', 'Choose the garment and the fabric it belongs to.', 'How would you like to show the tailor what the customer wants?', 'Enter the measurements, delivery date and charges for this garment.', 'Review each garment before payment.', 'Review charges and collect an advance or full payment.'][tailoringIndex]
    : productFlow ? ['Find an existing customer or add their details.', 'Scan a label or browse stock, then check the selected items below.', 'Review the customer and products before taking payment.', 'Choose a discount and record how the customer pays.'][productIndex] : ''
  const currentDraftJson = JSON.stringify(currentDraft())
  const draftDirty = !!draftId && draftSavedSignature.current !== currentDraftJson
  const autosaveReady = !!draftBillKind && !saved && !editOrder && !profileEditing && !busy && !photoBusy && !scanning && autosaveFailures < 3
    && !!(customerName.trim() || lines.length || customerJobs.length) && draftSavedSignature.current !== currentDraftJson
  useEffect(() => {
    if (!autosaveReady) return
    // Debounced so typing measurements does not upload photos on every keystroke.
    const timer = setTimeout(() => void saveProgress(true), autosaveFailures ? 45000 : 15000)
    return () => clearTimeout(timer)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [autosaveReady, currentDraftJson, autosaveFailures])
  const actionLabel = tailoringOnly && tailoringView !== 'payment' ? `Next: ${tailoringViewLabels[tailoringIndex + 1]}`
    : productFlow && productView !== 'payment' ? `Next: ${productViewLabels[productIndex + 1]}`
    : step < 3 ? `Next: ${steps[visibleSteps[visibleSteps.indexOf(step) + 1]]}` : busy ? 'Saving...' : photoBusy ? 'Loading photos...' : editOrder ? 'Apply order changes' : jobs.length ? 'Take advance & save order' : 'Pay & complete'
  const actionDisabled = busy || photoBusy || scanning || (step === 3 && (!tailoringOnly || tailoringView === 'payment') && (!productFlow || productView === 'payment') && !lines.length && !customerJobs.length)
  const runAction = () => {
    if (actionDisabled) return
    if (tailoringOnly && tailoringView !== 'payment') goTailoringView(tailoringViews[tailoringIndex + 1])
    else if (productFlow && productView !== 'payment') goProductView(productViews[productIndex + 1])
    else if (step < 3) goStep(visibleSteps[visibleSteps.indexOf(step) + 1])
    else void save()
  }
  const updateSlide = (event: React.PointerEvent<HTMLButtonElement>) => {
    const slide = slideRef.current
    if (!slide || slide.pointerId !== event.pointerId) return
    slide.progress = Math.max(0, Math.min(1, (event.clientX - slide.startX) / slide.distance))
    event.currentTarget.style.setProperty('--slide-offset', `${slide.progress * slide.distance}px`)
  }
  const resetSlide = (buttonElement: HTMLButtonElement) => {
    slideRef.current = null
    buttonElement.classList.remove('is-sliding')
    buttonElement.style.removeProperty('--slide-offset')
  }

  const draftActions = !saved && draftBillKind && <div className="checkout-draft-actions flex shrink-0 gap-2 px-3 pb-2">{!editOrder && <button type="button" disabled={busy || photoBusy || scanning} className={`${button} flex-1`} onClick={() => void saveProgress()}>Save progress</button>}<button type="button" disabled={busy || photoBusy || scanning} aria-expanded={draftsOpen} aria-controls="checkout-saved-drafts" className={`${button} flex-1`} onClick={() => setDraftsOpen(value => !value)}>{editOrder ? 'Saved progress' : 'Saved drafts'}{drafts.length ? ` (${drafts.length})` : ''}</button></div>
  const discountControls = <>
    {editOrder && Number(editOrder.discountTotal || 0) > 0 && <label className="flex min-h-11 items-center gap-3 text-sm"><input type="checkbox" checked={preserveDiscount} onChange={event => { setPreserveDiscount(event.target.checked); setDiscount({ selection: {}, quote: null, context: '' }) }} />Keep the original {money(Number(editOrder.discountTotal))} discount unchanged.</label>}
    {!editOrder && <OldStockDiscount hints={stockHints} lines={lines} billTotal={totals.total} canManual={canManualDiscount} limit={manualDiscountLimit} selection={discount.selection} onApply={manual => setDiscount({ selection: { ...discount.selection, manual }, quote: null, context: '' })} />}
    {!(editOrder && preserveDiscount) && <DiscountCheckout compact={compactCheckout} simplified={tailoringOnly || productFlow || legacyEdit} order={discountOrder} canManual={canManualDiscount} manualLimit={manualDiscountLimit} value={discount} onChange={setDiscount} />}
  </>
  const paymentSummary = <dl className="checkout-payment-summary grid grid-cols-3 gap-2 text-xs"><div className="min-w-0 rounded-xl border border-lime-700 bg-lime-950/30 p-2 sm:p-3"><dt className="text-emerald-200">Bill total</dt><dd className="mt-1 break-words text-sm font-bold sm:text-base">{money(total)}</dd></div><div className="min-w-0 rounded-xl border border-emerald-800 bg-gray-950 p-2 sm:p-3"><dt className="text-emerald-200">{editOrder ? 'Already paid' : 'Paid now'}</dt><dd className="mt-1 break-words text-sm font-bold sm:text-base">{money(paid)}</dd></div><div className="min-w-0 rounded-xl border border-emerald-800 bg-gray-950 p-2 sm:p-3"><dt className="text-emerald-200">Balance after payment</dt><dd className="mt-1 break-words text-sm font-bold text-lime-200 sm:text-base">{money(Math.max(0, total - paid - (Number.isFinite(paymentNow) && paymentNow > 0 ? paymentNow : 0)))}</dd></div></dl>
  return <div role="dialog" aria-modal="true" aria-label={editOrder ? 'Edit saved order' : 'New bill or stitching order'} className="fixed inset-0 z-50 flex justify-center bg-black/90 sm:p-4">
    <div className={`flex h-[100dvh] w-full max-w-5xl flex-col overflow-hidden border text-white sm:h-[calc(100dvh-2rem)] ${compactCheckout ? `checkout-reference checkout-compact ${tailoringOnly || legacyEdit ? 'tailoring-checkout' : productFlow ? `product-flow${step === 0 ? ' product-customer-step' : step === 1 ? ' product-products-step' : ''}` : ''}${billPaymentLayout ? ' bill-payment-step' : ''} border-emerald-800 bg-black sm:rounded-[2rem]` : 'border-emerald-800 bg-gray-900 sm:rounded-2xl'}`}>
      <header className={`flex shrink-0 items-center justify-between gap-3 px-4 py-3 ${tailoringOnly ? 'm-2 mb-0 rounded-[2rem] bg-emerald-950 sm:m-3 sm:mb-0' : 'border-b border-emerald-800/60'}`}><div className="checkout-heading"><p className="text-xs text-emerald-300">{storeId.toUpperCase()} offline</p><h2 className="text-lg font-bold">{editOrder ? `Edit ${editOrder.orderNumber}` : tailoringOnly ? 'New tailoring request' : productOnly ? 'New product bill' : 'New bill / order'}</h2>{tailoringOnly && <p className="mt-1 text-xs text-violet-200">{customerName || 'Choose your customer'}{phone ? ` · ${phone}` : ''}</p>}</div>{compactCheckout && draftActions}<button type="button" disabled={busy || photoBusy || scanning} className={button} onClick={closeCheckout}>Close</button></header>
      {!compactCheckout && draftActions}
      {saved ? <section className={`space-y-3 overflow-y-auto p-4 ${tailoringOnly ? 'm-3 rounded-[2rem] bg-emerald-950' : ''}`}><p role="status" className="font-bold text-lime-200">{editOrder ? 'Order correction saved. Stock differences, payment balance and any confirmed refund have been recorded.' : `Bill saved. ${lines.length ? 'Stock deducted once.' : 'No stock deducted.'} ${tailoringOnly ? 'Manage each garment in the Tailoring queue.' : 'Products are sold; tailoring uses a separate bill.'}`}</p>{error && <p role="alert" className="text-red-200">{error}</p>}{productOnly && savedOrder && onAddTailoring && <button type="button" className={`${button} w-full bg-violet-950`} onClick={() => onAddTailoring(savedOrder)}>Add tailoring for this customer · separate bill</button>}<button type="button" className={button} onClick={onClose}>Done</button></section> : <fieldset disabled={busy || photoBusy || scanning} className="flex min-h-0 min-w-0 flex-1 flex-col">
        {compactCheckout && !tailoringOnly && !productFlow && <div className="product-progress">
          <div className="product-progress-caption"><span>{editOrder ? 'Edit progress' : 'Bill progress'}</span><span>Step {visibleSteps.indexOf(step) + 1} of {visibleSteps.length}</span></div>
          <div role="progressbar" aria-label={editOrder ? 'Edit progress' : 'Bill progress'} aria-valuemin={1} aria-valuemax={visibleSteps.length} aria-valuenow={visibleSteps.indexOf(step) + 1} className="product-progress-track">
            <span style={{ width: `${(visibleSteps.indexOf(step) + 1) / visibleSteps.length * 100}%` }} />
          </div>
        </div>}
        {tailoringOnly ? <nav aria-label="Tailoring order steps" className="tailoring-flow-nav">
          {tailoringViews.map((view, index) => <button key={view} type="button" aria-current={tailoringView === view ? 'step' : undefined} data-completed={index < tailoringIndex || undefined} onClick={() => goTailoringView(view)}><span>{String(index + 1).padStart(2, '0')} {tailoringViewLabels[index]}</span></button>)}
        </nav> : productFlow ? <nav aria-label="Product bill steps" className="product-flow-nav">
          {productViews.map((view, index) => <button key={view} type="button" aria-current={productView === view ? 'step' : undefined} data-completed={index < productIndex || undefined} onClick={() => goProductView(view)}>{String(index + 1).padStart(2, '0')} {productViewLabels[index]}</button>)}
        </nav> : <nav aria-label="Billing steps" className={`grid shrink-0 ${visibleSteps.length === 3 ? 'grid-cols-3' : 'grid-cols-4'} gap-1 p-2 sm:gap-2 sm:p-3 border-b border-emerald-800/60`}>
          {visibleSteps.map((index, position) => { const name = steps[index]
            const Icon = stepIcons[index]
            return <button key={name} type="button" aria-current={step === index ? 'step' : undefined} aria-controls={`checkout-step-${index}`} className={`flex min-h-16 min-w-0 flex-col items-center justify-center gap-1 rounded-xl border px-1 py-2 text-center ${tailoringOnly ? step === index ? 'border-violet-300 bg-violet-300 text-emerald-950' : 'border-emerald-950 bg-emerald-950 text-emerald-100' : step === index ? 'border-lime-300 bg-lime-300 text-emerald-950' : 'border-emerald-800 bg-emerald-950/40 text-emerald-200 hover:bg-emerald-900'}`} onClick={() => goStep(index)}>
            {!compactCheckout && <Icon className="h-4 w-4" aria-hidden="true" />}
            <span className="block text-xs font-bold sm:text-sm">{position + 1}. {name}</span>{!compactCheckout && <span className="hidden truncate text-xs sm:block">{stepSummaries[index]}</span>}
          </button>})}
        </nav>}
        {tailoringOnly && tailoringView !== 'customer' && <nav aria-label="Garments in this order" className="tailoring-garment-tabs">
          {jobs.map((job, index) => <button type="button" key={job.id} aria-pressed={expandedJob === job.id} onClick={() => setExpandedJob(job.id)}>{index + 1}. {job.type || 'New garment'}</button>)}
          <button type="button" onClick={() => { addJob(); goTailoringView('garment') }}>+ Add garment</button>
        </nav>}
        <div ref={dialogRef} className={`checkout-content min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-3 sm:p-5 ${compactCheckout && step === 3 ? 'checkout-payment-content' : ''}`}>
        {compactCheckout && <div className="product-step-heading">
          {tailoringOnly && tailoringView === 'design' && <span className="tailoring-optional">Optional</span>}
          <span className="product-step-kicker">{tailoringOnly ? `${String(tailoringIndex + 1).padStart(2, '0')} / ${tailoringView === 'design' ? 'Design details' : tailoringViewLabels[tailoringIndex]}` : productFlow ? `${String(productIndex + 1).padStart(2, '0')} / ${productViewLabels[productIndex]}` : `${storeId.toUpperCase()} · ${editOrder ? 'Edit order' : 'Product bill'}`}</span>
          <div className="checkout-step-title"><h3>{tailoringOnly ? ['Who is this for?', 'What are we making?', 'Bring the design to life.', 'Get the details right.', 'Ready to review.', 'Complete the order.'][tailoringIndex] : productFlow ? ['Who is this for?', 'What are we billing?', 'Everything look right?', 'Complete the bill.'][productIndex] : step === 0 ? editOrder ? 'Customer details' : 'Let’s get started' : step === 1 ? 'Choose your products' : step === 2 ? 'Set up your garments' : editOrder ? 'Review changes' : 'Review and complete'}</h3>
          {(tailoringOnly || productFlow) && <CheckoutHelp label="Step guidance">{stepGuidance}</CheckoutHelp>}</div>
          {!tailoringOnly && !productFlow && <p>{step === 0 ? editOrder ? 'Review the customer and order details.' : 'Add customer details to begin this bill.' : step === 1 ? 'Scan or browse stock to add items to the bill.' : step === 2 ? 'Add garments, fabric references and measurements.' : editOrder ? 'Review the correction and confirm any stock returns or refund.' : 'Review the bill and record the payment.'}</p>}
        </div>}
        {error && <div role="alert" className="space-y-2 rounded-lg bg-red-950 p-3 text-red-200"><p>{error}</p>{/physical identities|reconcile before checkout|not enough eligible stock|selected barcode is not available/i.test(error) && lines.length > 0 && <div className="space-y-2"><p className="text-xs font-bold">Stock check is blocking this bill at {storeId.toUpperCase()}. Tap the named item to jump to it in Products{lines.some(line => error.toLowerCase().includes(line.name.toLowerCase())) ? '' : ' — if no item is named above, check these lines one by one'}:</p><div className="flex flex-wrap gap-2">{lines.filter(line => !lines.some(candidate => error.toLowerCase().includes(candidate.name.toLowerCase())) || error.toLowerCase().includes(line.name.toLowerCase())).map(line => <button key={line.id} type="button" className={button} onClick={() => showCheckoutLine(line.id)}>{line.name}{line.size && line.size !== 'quantity' ? ` · ${line.size}` : ''} · {line.qty} {line.category === 'Fabric' ? 'm' : 'pc'}{line.barcodes.length ? ` · ${line.barcodes.join(', ')}` : ''} → Products</button>)}</div></div>}</div>}
        {!editOrder && draftMessage && <div className="checkout-draft-status"><p role="status">{draftDirty ? autosaveFailures >= 3 ? 'Unsaved changes · Save progress' : 'Changes will autosave…' : draftMessage.startsWith('Draft reopened') ? 'Draft reopened' : 'Progress saved online'}</p><CheckoutHelp label="Draft status">{draftMessage}{draftDirty && ' Changes since the last draft save have not been saved yet.'}</CheckoutHelp></div>}
        {!editOrder && autosaveStatus && <p role="status" className={`text-xs ${autosaveFailures ? 'text-amber-200' : 'text-emerald-300'}`}>{autosaveStatus}{!autosaveFailures && ' · if the app closes, reopen it from Saved drafts. Removed automatically once the bill is saved.'}</p>}
        {editOrder && draftMessage && <p role="status" className="rounded-xl bg-emerald-950 p-3 text-xs text-lime-200">{draftMessage}</p>}
        {editOrder && draftDirty && <p role="status" className="text-xs text-amber-200">Changes since the last draft save. Tap Save order to keep them.</p>}
        {editOrder && drafts.length > 0 && !draftId && <p role="status" className="text-xs text-amber-200">Saved progress is available for this order. Open Saved progress to resume it.</p>}
        {draftsOpen && <section id="checkout-saved-drafts" aria-label="Saved checkout drafts" className="space-y-3 rounded-xl border border-emerald-700 p-3">
          <h3 className="text-sm font-bold">{editOrder ? `Saved progress for ${editOrder.orderNumber}` : `Shared ${billKind} drafts`} · {storeId.toUpperCase()}</h3>
          {draftListError && <p role="alert" className="text-xs text-red-200">{draftListError}<button type="button" className={button} onClick={() => setDraftListRefresh(value => value + 1)}>Retry drafts</button></p>}
          {!drafts.length && !draftListError && <p className="text-xs text-emerald-200">No saved drafts. {editOrder ? 'Save order' : 'Save progress'} keeps progress at any step.</p>}
          {drafts.map(draft => <div key={draft.id} className="flex gap-2"><button type="button" className={`${button} min-w-0 flex-1 text-left`} onClick={() => void resumeDraft(draft.id)}>{draft.customerName || 'Unnamed customer'} · {draft.jobCount || '0'} jobs · {new Date(draft.updated_at).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} · Resume</button><button type="button" aria-label={`Delete draft for ${draft.customerName || 'unnamed customer'}`} className={`${button} shrink-0 text-red-200`} onClick={() => void deleteDraft(draft.id, draft.customerName || 'unnamed customer')}>Delete</button></div>)}
        </section>}
        {duplicatePhone && <label className="flex min-h-11 items-center gap-2 rounded-lg border border-amber-700 p-3 text-xs text-amber-200"><input aria-label="Keep separate customer with shared phone" type="checkbox" checked={acknowledgeDuplicatePhone} onChange={event => setAcknowledgeDuplicatePhone(event.target.checked)} />I verified this is a different customer sharing this phone. Keep separate profiles; do not merge. Otherwise choose the existing customer.</label>}
        {editOrder && <details className="checkout-edit-help"><summary>About editing this order</summary><p>Handover and QC history are retained. To replace an item, move its stitching jobs, remove it, then add the correct stock. Only enter a new payment if it has been received.</p></details>}
        <section id="checkout-step-0" hidden={step !== 0} aria-label="Customer step" className="space-y-3">
        <CheckoutCard compact={compactCheckout} title="Customer details" description={compactCheckout ? 'Search by name or phone, choose the correct customer, or enter a new name. Same names can belong to different people; verify the phone. Profile edits do not change issued receipts.' : 'Who is this order for? Search an existing customer or enter a new name.'} icon={UserRound}>
        <CheckoutCustomerFields compact={compactCheckout} customers={customers} name={customerName} phone={phone} address={address} customerId={customerId} onChange={chooseCustomer} onProfileEditingChange={setProfileEditing} />
        {!editOrder && <div className="space-y-2 rounded-xl border border-emerald-800 p-3">
          <label className="flex min-h-11 items-start gap-2 text-xs text-emerald-100"><input aria-label="Customer agreed to marketing" type="checkbox" className="mt-1" checked={marketingConsent} onChange={event => { setMarketingConsent(event.target.checked); setMarketingConsentTouched(true) }} />
            <span>Customer agreed to get Poshakh new arrivals and offers on WhatsApp and email, and to see Poshakh ads. Ticked by default — untick if the customer says no. They can opt out anytime.</span></label>
          {marketingConsent && <label className="block text-xs">Email for offers (optional)<input aria-label="Marketing email" type="email" autoComplete="email" className={field} value={marketingEmail} maxLength={254} onChange={event => setMarketingEmail(event.target.value)} /></label>}
          {marketingConsent && !phone.trim() && !marketingEmail.trim() && <p className="text-xs text-amber-200">Add a phone or email to save consent.</p>}
        </div>}
        {customerName.trim() && <p className="flex items-center gap-2 rounded-xl bg-emerald-900/40 p-3 text-xs text-lime-200"><Check className="h-4 w-4 shrink-0" aria-hidden="true" />{customerName}{phone ? ` · ${phone}` : ' · Phone optional'}</p>}
        </CheckoutCard>
        <CheckoutCard compact={compactCheckout} title="Order date" description="Bill revenue is counted on this date. Payment collections keep their actual receipt dates." icon={ReceiptText} className="checkout-order-date-card">
          <label className="block text-xs">Business / order date<input aria-label="Billing order date" type="date" className={field} value={orderDate} onChange={event => setOrderDate(event.target.value)} /></label>
          {editOrder?.createdAt && <p className="text-xs text-emerald-200">Original creation: {new Date(editOrder.createdAt).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })} (audit timestamp unchanged)</p>}
        </CheckoutCard>
        {editOrder && <CheckoutCard compact={compactCheckout} title="Internal bill notes" description="For staff only. These notes do not print on customer, tailor or Poshakh copies." icon={ReceiptText}><label className="block text-xs">Internal notes (not printed)<textarea aria-label="Saved internal bill notes" className={field} maxLength={2000} value={notes} onChange={event => setNotes(event.target.value)} /></label></CheckoutCard>}
        {!compactCheckout && <button type="button" className="flex min-h-20 w-full items-center gap-3 rounded-2xl border border-emerald-700 bg-gray-950 p-4 text-left" onClick={() => goStep(visibleSteps[1])}><ShoppingBag className="h-6 w-6 shrink-0 text-lime-200" aria-hidden="true" /><span><span className="block text-sm font-bold">Next: choose stock</span><span className="block text-xs text-emerald-200">Product sale only. Add tailoring after saving this bill.</span></span></button>}
        </section>
        <section id="checkout-step-1" hidden={step !== 1 || tailoringOnly} aria-label="Stock step" className="space-y-3">
        {!productOnly && <button type="button" className={`${button} w-full border-amber-600 text-amber-100`} onClick={() => {
          if (!jobs.length) addJob()
          goStep(2)
        }}>✂️ Stitching only · customer&apos;s own fabric (skip stock)</button>}
        <CheckoutCard compact={productFlow} title="Scan stock" description={productFlow ? 'Scan labels, use the camera, or enter barcodes in batch scanning.' : 'Scan a label, use the camera, or scan several items together.'} icon={ScanLine} className={productFlow && !lastScanned && handoff?.storeId !== storeId ? 'product-scan-card' : ''}>
          {handoff?.storeId === storeId && <button type="button" className={button} disabled={scanning} onClick={async () => {
            const existing = new Set(lines.flatMap(line => line.barcodes))
            let complete = true
            for (const barcode of handoff.barcodes) if (!existing.has(barcode) && !await scan(barcode)) complete = false
            if (complete) { localStorage.removeItem(SALE_HANDOFF_KEY); setHandoffDone(true) }
            else setError(previous => `${previous ? `${previous}. ` : ''}Some scanned labels were not added. The scanned cart is retained; check stock and retry.`)
          }}>Add scanned cart ({handoff.barcodes.length} labels)</button>}
          <div className="checkout-scan-controls flex flex-wrap gap-2">{!productFlow && <><input aria-label="Billing barcode" className={`${field} flex-1`} value={scanned} onChange={event => setScanned(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') { event.preventDefault(); void scan(scanned) } }} placeholder="Scan or enter barcode" /><button type="button" disabled={scanning} className={button} onClick={() => void scan(scanned)}>Add scan</button><button type="button" className={button} onClick={() => setCamera(true)}>Camera</button></>}<button type="button" className={`${button} bg-emerald-800`} onClick={() => setBatchScanning(true)}>Batch scan stock</button></div>
          {!editOrder && lastScanned && <StockPriceGuidance key={lastScanned.barcode} barcode={lastScanned.barcode} storeId={storeId} unit={lastScanned.unit} />}
        </CheckoutCard>
        <details open={productFlow ? undefined : true} className="checkout-stock-browser rounded-2xl border border-emerald-800 bg-emerald-950/25 p-3 sm:p-4">
          <summary className="min-h-11 cursor-pointer py-2 text-sm font-bold">Browse stock · {lines.length} item(s) in bill</summary>
          <div className="space-y-3">
          {fabricProfileError && <p role="alert" className="text-sm text-amber-200">{fabricProfileError} <button type="button" className={button} onClick={() => setFabricProfileAttempt(value => value + 1)}>Reload fabric lengths</button></p>}
          <div className="grid grid-cols-[minmax(0,1fr)_6rem] gap-2 sm:grid-cols-[minmax(0,1fr)_10rem]"><input aria-label="Search billing stock" className={field} value={query} onChange={event => { setQuery(event.target.value); setStockLimit(12); stockCarouselRef.current?.scrollTo({ left: 0 }) }} placeholder="Name, variation or SKU" /><select aria-label="Billing stock category" className={field} value={category} onChange={event => { setCategory(event.target.value); setStockLimit(12); stockCarouselRef.current?.scrollTo({ left: 0 }) }}><option>All</option>{categories.map(name => <option key={name}>{name}</option>)}</select></div>
          {!!lines.length && <button type="button" className={`${button} w-full`} onClick={() => dialogRef.current?.querySelector('#checkout-selected-stock')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>View selected stock ({lines.length}) ↓</button>}
          {productOnly && found.length > 0 && <div className="stock-carousel-controls">
            <p>Swipe to explore · {Math.min(stockLimit, found.length)} of {found.length} shown</p>
            <div><button type="button" className={button} aria-label="Previous products" aria-controls="checkout-stock-carousel" onClick={() => stockCarouselRef.current?.scrollBy({ left: -stockCarouselRef.current.clientWidth * 0.8, behavior: 'smooth' })}><ChevronLeft size={18} aria-hidden="true" /></button><button type="button" className={button} aria-label="Next products" aria-controls="checkout-stock-carousel" onClick={() => stockCarouselRef.current?.scrollBy({ left: stockCarouselRef.current.clientWidth * 0.8, behavior: 'smooth' })}><ChevronRight size={18} aria-hidden="true" /></button></div>
          </div>}
          <div ref={productOnly ? stockCarouselRef : undefined} id={productOnly ? 'checkout-stock-carousel' : undefined} role={productOnly ? 'region' : undefined} aria-label={productOnly ? 'Browse products' : undefined} tabIndex={productOnly ? 0 : undefined} className={productOnly ? 'stock-carousel' : 'grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4'}>{found.slice(0, stockLimit).map(item => {
            const fabric = (item.itemType || 'Fabric') === 'Fabric'
            return <article key={item.stockId} data-stock-product-card className="space-y-2 rounded-lg border border-emerald-800 p-2">
              {productOnly ? <div className="stock-carousel-photo"><MaterialPhoto src={item.imageUrl} name={item.name || 'Product'} /></div> : item.imageUrl ? <img src={item.imageUrl} alt={item.name} loading="lazy" className="aspect-square w-full rounded-lg object-cover" /> : <div className="flex aspect-square items-center justify-center rounded-lg bg-emerald-950 text-xs text-emerald-300">No photo</div>}
              <p className="break-words text-sm font-bold">{item.name}</p><p className="text-xs text-emerald-200">{money(Number(item.sellingPrice || 0))} / {fabric ? 'm' : 'piece or set'}</p>
              {fabric ? <button type="button" className={`${button} w-full bg-emerald-900`} disabled={!(Number(item.stockMeters) > 0)} onClick={() => addItem(item, '')}>Add fabric · {item.stockMeters || 0} m</button>
                : <div className="flex flex-wrap gap-1">{Object.entries(checkoutSizes(item)).map(([size, quantity]) => <button key={size} type="button" className={button} disabled={quantity <= 0} onClick={() => addItem(item, size)}>{size === 'quantity' ? 'Add item' : size} · {quantity}</button>)}</div>}
            </article>
          })}</div>
          {found.length > stockLimit && stockLimit < 60 && <button type="button" className={`${button} w-full`} onClick={() => setStockLimit(previous => Math.min(60, previous + 12))}>Show more products · {stockLimit} of {found.length}</button>}
          {found.length > 60 && stockLimit === 60 && <p className="text-xs">Showing 60 matches. Refine the name/category to find another item.</p>}
          {!found.length && <p className="text-sm text-amber-200">No matching stock. Try another category or name.</p>}
          </div>
        </details>
        {!editOrder && <BoughtTogether hints={stockHints} lines={lines} onAdd={addSuggested} onBrowse={name => { setQuery(''); setCategory(categories.find(entry => entry.toLowerCase() === name.toLowerCase()) || 'All'); setStockLimit(12); dialogRef.current?.querySelector('.checkout-stock-browser')?.scrollIntoView({ behavior: 'smooth', block: 'start' }) }} />}
        <section id="checkout-selected-stock" className="space-y-3"><div className="flex items-center justify-between gap-3 rounded-2xl border border-emerald-700 bg-emerald-900/30 p-3"><h3 className="text-sm font-bold">Your selected stock · {lines.length} item(s)</h3><span className="text-sm font-bold text-lime-200">{money(totals.material)}</span></div>
          {!lines.length && <p className="text-sm text-emerald-200">{productOnly ? 'No products selected yet. Add items above to start your bill.' : 'No stock selected. Add products above, or continue to Stitching for customer material.'}</p>}
          {lines.map(line => <article key={line.id} id={`checkout-line-${line.id}`} data-selected-stock-card className={`space-y-3 rounded-xl border p-3 ${highlightedLineId === line.id || error.toLowerCase().includes(line.name.toLowerCase()) ? 'border-red-400 bg-red-950/40 ring-2 ring-red-400' : 'border-emerald-700'}`}>
            <div className="flex flex-wrap gap-3">{line.imageUrl && <img src={line.imageUrl} alt={line.name} className="h-16 w-16 rounded object-cover" />}<div className="min-w-0 flex-1"><h4 className="break-words font-bold">{line.name}{line.size && line.size !== 'quantity' ? ` · ${line.size}` : ''}</h4><p className="text-sm">{money(line.price)} / {line.category === 'Fabric' ? 'm' : 'piece or set'} · {money(line.price * line.qty)}</p></div><button type="button" className={button} onClick={() => {
              if (line.jobs.length) { setError('Move the attached stitching jobs to another material, or remove those services, before removing this item.'); return }
              setLines(previous => previous.filter(item => item.id !== line.id)); setError('')
            }}>Remove item</button></div>
            <div className="flex flex-wrap items-end gap-2"><label className="text-xs">Quantity {line.category === 'Fabric' ? '(metres)' : '(pieces / sets)'}<input aria-label={`Quantity ${line.name}`} type="number" min={line.category === 'Fabric' ? '0.001' : '1'} step={line.category === 'Fabric' ? '0.001' : '1'} className={`${field} max-w-36`} disabled={!!line.fabricFixedLength} value={line.qty || ''} placeholder={line.category === 'Fabric' ? 'Enter metres' : ''} onChange={event => patchLine(line.id, { qty: Number(event.target.value) })} /></label>{editOrder && <><label className="text-xs">Unit price<input aria-label={`Unit price ${line.name}`} type="number" min="0" step="0.01" className={`${field} max-w-36`} value={line.price} onChange={event => patchLine(line.id, { price: Number(event.target.value) })} /></label>{line.category !== 'Fabric' && <label className="text-xs">Size<select aria-label={`Size ${line.name}`} className={field} value={line.size} onChange={event => patchLine(line.id, { size: event.target.value, barcodes: [] })}>{lineSizes(line).map(size => <option key={size} value={size}>{size || 'quantity'}</option>)}</select></label>}</>}{line.category === 'Fabric' && !line.fabricFixedLength && [1, 2.5, 3].map(length => <button key={length} type="button" className={button} onClick={() => patchLine(line.id, { qty: length })}>{length} m</button>)}{line.fabricFixedLength && <span className="text-xs text-lime-200">Whole labelled piece · {line.fabricFixedLength} m</span>}{!productOnly && <button type="button" className={button} onClick={() => { addJob(line); goStep(2) }}>Add stitching / alteration</button>}</div>
            {!editOrder && line.barcodes.map(barcode => <StockPriceGuidance key={barcode} barcode={barcode} storeId={storeId} unit={line.category === 'Fabric' ? 'metres' : 'pieces'} />)}
            {line.category === 'Fabric' && !line.qty && <p className="text-xs text-amber-200">Enter the actual metres being sold before billing.</p>}
            {line.jobs.length > 0 && <p className="text-xs text-violet-200">{line.jobs.length} stitching job(s) linked in the Stitching step.</p>}
          </article>)}
        </section>
        </section>
        <section id="checkout-step-2" hidden={step !== 2 || productOnly} aria-label="Stitching step" className={`space-y-3 ${tailoringOnly ? `tailoring-workspace tailoring-workspace-${tailoringView}` : ''}`}>
          {!tailoringOnly && <div><h4 className="text-lg font-bold text-white">What needs stitching?</h4><p className="mt-1 text-xs text-emerald-200">One job card per garment or service. {editOrder ? 'Use Save order at any step to keep progress. Apply order changes at Payment when finished.' : 'Complete the bill at Payment when you’re done.'}</p></div>}
          {!tailoringOnly && <div aria-label="Choose material source" className="flex flex-col gap-3">
            <button type="button" className={`flex w-full items-center gap-3 rounded-2xl border border-emerald-700 p-3 text-left ${tailoringOnly ? 'other-garment min-h-11' : 'min-h-24 bg-emerald-950/40'}`} onClick={() => addJob(lines.length === 1 ? lines[0] : undefined)}>{!tailoringOnly && <span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-emerald-900"><Layers className="h-6 w-6 text-lime-300" aria-hidden="true" /></span>}<span className="min-w-0 flex-1"><span className="block text-sm font-bold text-white">{tailoringOnly ? 'Add garment / service' : 'Add stitching job · choose material'}</span>{!tailoringOnly && <span className="mt-1 block text-xs text-emerald-200">Use stock on this bill</span>}</span><Plus className="h-5 w-5 shrink-0 text-lime-300" aria-hidden="true" /></button>
            {!tailoringOnly && <button type="button" className="flex min-h-24 w-full items-center gap-3 rounded-2xl border border-sky-800 bg-sky-950/30 p-4 text-left" onClick={() => addJob()}><span className="flex h-12 w-12 shrink-0 items-center justify-center rounded-xl bg-sky-900"><Scissors className="h-6 w-6 text-sky-200" aria-hidden="true" /></span><span className="min-w-0 flex-1"><span className="block text-sm font-bold text-white">Stitching only — customer&apos;s material</span><span className="mt-1 block text-xs text-sky-200">No stock or barcode needed</span></span><Plus className="h-5 w-5 shrink-0 text-sky-200" aria-hidden="true" /></button>}
          </div>}
          {!jobs.length && <div className="flex items-start gap-3 rounded-2xl border border-dashed border-emerald-800 p-4"><Scissors className="h-5 w-5 shrink-0 text-emerald-300" aria-hidden="true" /><div><p className="text-sm font-bold">No stitching jobs yet</p><p className="mt-1 text-xs text-emerald-200">{tailoringOnly ? 'Choose + Add garment above to begin.' : 'Choose a card above to start. Selling stock only? Continue to Payment.'}</p></div></div>}
          {lines.flatMap(line => line.jobs.map(job => renderJob(job, line)))}
          {customerJobs.map(job => renderJob(job))}
        </section>
        <section id="checkout-step-3" hidden={step !== 3} aria-label="Payment step" className="space-y-3">
          <CheckoutCard hidden={tailoringOnly && tailoringView !== 'review' || productFlow && productView !== 'review'} title="Review your order" description={`${customerName || 'Customer name needed'} · ${phone || 'No phone entered'}`} icon={ReceiptText} compact={compactCheckout} className={compactCheckout ? 'checkout-review-card' : ''}>
            {compactCheckout && <button type="button" className="checkout-customer-summary" onClick={() => goStep(0)}><span><strong>{customerName || 'Customer name needed'}</strong><small>{[phone, address].filter(Boolean).join(' · ') || 'Add customer details'}</small></span><span>Edit</span></button>}
            {productFlow && <p className="text-sm">Order date: <strong>{orderDate}</strong></p>}
            <div className={`checkout-review-items grid gap-2 ${compactCheckout ? '' : 'sm:grid-cols-2'}`}>
            {lines.map(line => <article key={line.id} className="checkout-review-item flex items-start gap-3 rounded-xl border border-emerald-800 bg-gray-950 p-3">
              {productOnly ? <div className="checkout-review-photo"><MaterialPhoto src={line.imageUrl} name={line.name} /></div> : line.imageUrl ? <img src={line.imageUrl} alt={line.name} className="h-12 w-12 shrink-0 rounded-lg object-cover" /> : <ShoppingBag className="h-6 w-6 shrink-0 text-emerald-300" aria-hidden="true" />}
              <div className="min-w-0 flex-1"><p className="break-words text-sm font-bold">{line.name}</p><p className="mt-1 text-xs text-emerald-200">{line.size && line.size !== 'quantity' ? `${line.size} · ` : ''}{line.qty} {line.category === 'Fabric' ? 'm' : 'pieces / sets'}</p><p className="mt-1 text-sm font-bold text-lime-200">{money(line.qty * line.price)}</p></div>
            </article>)}
            {jobs.map(job => <article key={job.id} className="checkout-review-item flex items-start gap-3 rounded-xl border border-violet-800 bg-violet-950/20 p-3">{compactCheckout ? <div className="checkout-review-photo"><MaterialPhoto src={job.designPhotos?.[0] || job.customerFabricPhotos?.[0] || checkoutMaterials(job)[0]?.sourceImageUrl} name={job.type || 'Garment'} /></div> : <Scissors className="h-6 w-6 shrink-0 text-violet-200" aria-hidden="true" />}<div className="min-w-0"><p className="break-words text-sm font-bold">{job.type || 'Garment needed'} × {job.quantity}</p><p className="mt-1 text-xs text-emerald-200">{job.dueDate ? `Due ${job.dueDate}` : 'Delivery date needed'}</p><p className="mt-1 text-xs text-emerald-200">{job.measurementsConfirmed ? 'Measurements confirmed' : 'Measurements pending'}</p><p className="mt-1 text-sm font-bold text-lime-200">{money(job.serviceCharge + job.addonCharges)}</p>
              {tailoringOnly && <div className="tailoring-review-details">
                <p><strong>Material:</strong> {checkoutMaterials(job).map(item => [item.sourceItemName || 'Purchased fabric', item.usage, item.quantity].filter(Boolean).join(' · ')).join('; ') || 'Customer’s own fabric'}{job.customerFabricQty ? ` · ${job.customerFabricQty}` : ''}</p>
                <p><strong>Garment instructions:</strong> {job.instructions.trim() || 'None'}{job.designPhotos.length ? ` · ${job.designPhotos.length} photo(s)` : ''}{job.samplePhotos?.length ? ` · ${job.samplePhotos.length} sample photo(s)` : ''}{job.measurementBook ? ' · Drawing' : ''}</p>
                <p><strong>Measurements:</strong> {Object.entries(job.measurements).filter(([, value]) => value.trim()).map(([name, value]) => `${stitchingMeasurementLabel(name)}: ${value}`).join(' · ') || 'Not entered'} · {job.measurementUnit}</p>
                <p><strong>Charges:</strong> Stitching {money(job.serviceCharge)} · Design {money(job.addonCharges)}</p>
              </div>}
            </div></article>)}
            </div>
            {!lines.length && !jobs.length && <p className="text-xs text-amber-200">Your order is empty. Add stock or a stitching job before saving.</p>}
            {productFlow && <div className="flex items-center justify-between gap-2 text-sm"><span>Subtotal before discounts: <strong>{money(totals.material)}</strong></span><button type="button" className={button} onClick={() => goProductView('products')}>Edit products</button></div>}
            {!compactCheckout && <div className="grid grid-cols-2 gap-2 text-xs"><p className="rounded-xl bg-gray-950 p-3 text-emerald-200">Stock<span className="mt-1 block font-bold text-white">{money(totals.material)}</span></p><p className="rounded-xl bg-gray-950 p-3 text-emerald-200">Stitching & design<span className="mt-1 block font-bold text-white">{money(totals.services)}</span></p></div>}
          </CheckoutCard>
          <CheckoutCard hidden={tailoringOnly && tailoringView !== 'payment' || productFlow && productView !== 'payment'} compact={compactCheckout} className={compactCheckout ? 'checkout-discount-card' : ''} title="Discounts & loyalty" description={`Enter a code, choose an eligible offer, or add an authorised manual discount.${newBillFlow ? tailoringOnly ? ' Add service charges before applying a code.' : ' Add stock before applying a code.' : ''}`} icon={BadgePercent}>
          {compactCheckout ? discountControls : <details><summary className="min-h-11 cursor-pointer rounded-xl bg-gray-950 p-3 text-sm font-bold">Discounts & loyalty · {quoteReady && discount.quote ? money(discount.quote.discountTotal) + ' savings' : hasDiscount(discount.selection) ? 'Check selected discount' : 'Optional'}</summary>{discountControls}</details>}
          </CheckoutCard>
          <CheckoutCard hidden={tailoringOnly && tailoringView !== 'payment' || productFlow && productView !== 'payment'} compact={compactCheckout} className={compactCheckout ? 'checkout-payment-card' : ''} title={editOrder ? 'Payment record' : jobs.length ? 'Take an advance' : 'Collect payment'} description={editOrder ? 'Enter only a newly received payment. Earlier payments remain unchanged except for an explicitly confirmed refund.' : compactCheckout ? `Enter the amount received and choose how the customer paid. ${tailoringOnly ? 'Saving records the service bill only. Previously purchased or customer-owned material is not charged or deducted again.' : 'Saving confirms the product sale and deducts sold stock once. Stitching needs a separate tailoring request.'}` : 'Enter the amount received and choose how the customer paid.'} icon={Wallet}>
          {!billPaymentLayout && paymentSummary}
          <div className={`checkout-payment-controls ${compactCheckout ? 'space-y-4' : 'grid grid-cols-2 gap-3'}`}><label className="block text-xs">{editOrder ? 'New payment received now (optional)' : 'Paid now / advance'}<input aria-label="Billing advance" className={field} type="number" min="0" step="0.01" max={editOrder ? Math.max(0, total - paid) : total} value={advance} onChange={event => setAdvance(event.target.value)} placeholder={editOrder ? '0' : String(jobs.length ? 0 : total)} /></label>{compactCheckout && !tailoringOnly && !productFlow && !legacyEdit ? <fieldset className="checkout-payment-modes"><legend>Payment mode</legend>{[...PAYMENT_MODES, 'Mixed'].map(mode => <label key={mode} className="checkout-payment-option"><input type="radio" name="checkout-payment-mode" value={mode} checked={paymentMode === mode} onChange={() => setPaymentMode(mode)} /><span>{mode === 'Mixed' ? 'Split payment' : mode}</span><Check className="checkout-payment-check" size={16} aria-hidden="true" /></label>)}</fieldset> : <label className="block text-xs">Payment mode<select aria-label="Billing payment mode" className={field} value={paymentMode} onChange={event => setPaymentMode(event.target.value)}>{[...PAYMENT_MODES, 'Mixed'].map(mode => <option key={mode} value={mode}>{mode === 'Mixed' ? 'Split payment' : mode}</option>)}</select></label>}
          {paymentMode === 'Mixed' && <fieldset className="space-y-2"><legend className="text-sm font-bold">Amounts by payment method</legend><p className="text-xs">Amounts must add up to the paid now / advance amount ({money(editOrder ? paymentNow : paid)}).</p><div className="grid grid-cols-2 gap-3">{PAYMENT_MODES.map(mode => <label className="text-xs" key={mode}>{mode}<input aria-label={`Split ${mode}`} className={field} type="number" min="0" step="0.01" value={splitPayment[mode]} onChange={event => setSplitPayment(previous => ({ ...previous, [mode]: event.target.value }))} /></label>)}</div></fieldset>}</div>
          {!editOrder && !compactCheckout && <p className="rounded-xl bg-gray-950 p-3 text-xs text-emerald-200">Saving confirms this bill and deducts stock once. Stitching uses the same material without deducting it again.</p>}
          </CheckoutCard>
          {editOrder ? <section hidden={tailoringOnly && tailoringView !== 'payment' || productFlow && productView !== 'payment'} aria-label="Order correction confirmations" className="space-y-3 rounded-xl border border-amber-700 p-3">
            <label className="block text-xs">Reason for correction<textarea aria-label="Order correction reason" className={field} maxLength={1000} value={editReason} onChange={event => setEditReason(event.target.value)} placeholder="What changed and why?" /></label>
            {reductions.map(line => <label key={line.id} className="flex min-h-11 items-start gap-3 text-sm"><input type="checkbox" className="mt-1" checked={returnedLineIds.includes(line.id)} onChange={event => setReturnedLineIds(previous => event.target.checked ? [...previous, line.id] : previous.filter(id => id !== line.id))} />{line.itemName}: {line.removed} {line.unitType === 'fabric_roll' ? 'm' : 'pieces / sets'} physically returned, unused and saleable. Restock this quantity.</label>)}
            {!!reductions.length && <p className="text-xs text-amber-200">Unchecked quantities are removed from this bill WITHOUT returning stock. Never restock cut or used material.</p>}
            {refund > 0 && <label className="flex min-h-11 items-start gap-3 text-sm text-amber-100"><input type="checkbox" className="mt-1" checked={refundConfirmed} onChange={event => setRefundConfirmed(event.target.checked)} />I have refunded {money(refund)} to the customer. Record this refund with the correction.</label>}
          </section> : null}
        </section>
        </div>
        <footer className="z-10 shrink-0 space-y-2 border-t border-emerald-700 bg-gray-950 px-3 pt-3 pb-[calc(.75rem+env(safe-area-inset-bottom))] sm:px-5">
          {billPaymentLayout ? paymentSummary : <div className="flex flex-wrap items-center justify-between gap-1 text-xs"><p className="font-bold text-lime-200">Total {money(total)}</p><p className="text-emerald-200">{lines.length} items{!productOnly && ` · ${jobs.length} jobs`} · {money(Math.max(0, total - paid))} due</p></div>}
          {editOrder && <p className="text-xs text-emerald-200">Products {money(totals.material)} · Stitching/design {money(totals.services)} · Discount {money(totals.total - total)} · Already paid {money(paid)}. Save order keeps unfinished progress; Apply order changes updates the bill after review.</p>}
          <div className="checkout-actions-wrap">
            <div className="flex gap-2">{(tailoringOnly ? tailoringIndex > 0 : productFlow ? productIndex > 0 : step > 0) && <button type="button" className={button} onClick={() => tailoringOnly ? goTailoringView(tailoringViews[tailoringIndex - 1]) : productFlow ? goProductView(productViews[productIndex - 1]) : goStep(visibleSteps[Math.max(0, visibleSteps.indexOf(step) - 1)])}>Back</button>}
              <button type="button" disabled={actionDisabled} className={`checkout-primary-action ${slideAction ? 'checkout-slide-action' : ''} min-h-12 flex-1 rounded-lg bg-lime-400 px-4 py-2 font-bold text-emerald-950 disabled:opacity-40`}
                aria-describedby={slideAction ? 'checkout-slide-instructions' : undefined}
                onClick={event => { if (!slideAction || event.detail === 0) runAction() }}
                onPointerDown={event => {
                  if (!slideAction || actionDisabled || !event.isPrimary || event.button !== 0 || slideRef.current) return
                  const arrow = event.currentTarget.querySelector<HTMLElement>('.product-action-arrow')
                  if (!arrow || !(event.target instanceof Node) || !arrow.contains(event.target)) return
                  const distance = event.currentTarget.getBoundingClientRect().right - arrow.getBoundingClientRect().right - parseFloat(getComputedStyle(event.currentTarget).paddingRight)
                  if (distance <= 0) return
                  slideRef.current = { pointerId: event.pointerId, startX: event.clientX, distance, progress: 0 }
                  event.currentTarget.classList.add('is-sliding')
                  event.currentTarget.setPointerCapture(event.pointerId)
                }}
                onPointerMove={updateSlide}
                onPointerUp={event => {
                  if (slideRef.current?.pointerId !== event.pointerId) return
                  updateSlide(event)
                  const completed = (slideRef.current?.progress || 0) >= 0.85
                  resetSlide(event.currentTarget)
                  if (completed) runAction()
                }}
                onPointerCancel={event => { if (slideRef.current?.pointerId === event.pointerId) resetSlide(event.currentTarget) }}
                onLostPointerCapture={event => { if (slideRef.current?.pointerId === event.pointerId) resetSlide(event.currentTarget) }}
              >{actionLabel}{slideAction && <span className="product-action-arrow"><ArrowRight aria-hidden="true" size={18} /></span>}</button>
              {editOrder && <button type="button" disabled={busy || photoBusy || scanning} className={`${button} bg-emerald-800`} onClick={() => void saveProgress()}>Save order</button>}
            </div>
            {slideAction && <><span id="checkout-slide-instructions" className="sr-only">Drag the arrow to the right, or use the button below. Press Enter or Space to activate with a keyboard.</span><button type="button" disabled={actionDisabled} className="checkout-slide-alternative" onClick={runAction}>Use button instead: {actionLabel}</button></>}
          </div>
        </footer>
      </fieldset>}
      {!tailoringOnly && camera && <BarcodeScanner visible onScanned={code => { setCamera(false); void scan(code) }} onClose={() => setCamera(false)} />}
      {!tailoringOnly && batchScanning && <CheckoutBatchScanner onScan={scanStock} onClose={() => setBatchScanning(false)} />}
      <BarcodeScanListener enabled={!tailoringOnly && !busy && !photoBusy && !camera && !batchScanning && !saved} onScan={code => void scan(code)} />
      {bill && <ReadymadeBill order={bill} onClose={() => setBill(null)} />}
    </div>
  </div>
}
