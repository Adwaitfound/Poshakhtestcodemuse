'use client'
import React, { useState, useRef, useMemo, useEffect } from 'react'
import FCNewOrder from './FCNewOrder'
import UnifiedCheckout from './UnifiedCheckout'
import NewBillSheet, { type NewBillKind } from './NewBillSheet'
import type { CheckoutCustomer } from '@/lib/unified-checkout'
import UnifiedOrderDetail, { type UnifiedSavedOrder } from './UnifiedOrderDetail'
import TailorOrderFinance from './TailorOrderFinance'
import ReadymadeBill from './ReadymadeBill'
import DiscountCheckout from './DiscountCheckout'
import SareeStockPicker from './SareeStockPicker'
import { hasDiscount, type CheckoutDiscount, type DiscountCart } from '@/lib/offline-discounts'
import { billItemLabel, orderReceipt, type OfflineBill } from '@/lib/offline-bill'
import { StatusBadge } from './FCDashboard'
import BarcodeScanner from '../BarcodeScanner'
import { createUuid } from '@/lib/create-uuid'
import { orderBusinessDate, validateOrderDate } from '@/lib/offline-order-dates'
import { readSaleHandoff, SALE_HANDOFF_KEY } from '@/lib/scan-sale-handoff'
import { supabase } from '@/lib/supabase'
import { offlineAccess } from '@/lib/team-access'
import { orderStitchingStatus } from '@/lib/stitching-quality'
import { withCurrentCustomerName } from '@/lib/offline-customer-names'
import StitchingOrderProgress from './StitchingOrderProgress'
import TailoringQueue from './TailoringQueue'
import TailoringJobProgress from './TailoringJobProgress'
import CustomerAppSource from './CustomerAppSource'
import { appOrderTone, billMoney } from '@/lib/order-currency'
import { groupBillsByCustomer, isTailoringOrder, TAILORING_STAGES, type BillKind, type CustomerOrder } from '@/lib/customer-tailoring'
import { loadTailorList, type TailorList } from '@/lib/tailor-list'
import OrderGlance from './OrderGlance'
import { orderTakenBy } from '@/lib/drawing-copy-print'
import { Ban, ChevronDown, ImageIcon, Pencil, Plus, Scissors, ShoppingBag, X } from 'lucide-react'

const STATUS_PIPELINE = ['Taken', 'Cutting', 'Stitching', 'Trial', 'Ready', 'Delivered']
const STATUSES = ['All', 'Sold', 'Quote requested', 'Sent to tailor', ...STATUS_PIPELINE, 'Paid', 'Cancelled']
type BillListOrder = CustomerOrder & { billKindForDisplay?: BillKind | null }

function tailoringDelivered(order: { status: string; billKind?: string; garments?: { status?: string; tailoringStage?: string }[] }) {
  return order.status !== 'Cancelled' && order.billKind !== 'product' && !!order.garments?.length
    && order.garments.every(job => (job.tailoringStage || job.status) === 'Delivered')
}

function undeliveredStockLines(order: { items?: { id?: string; status?: string }[]; fulfillment?: { lineId: string; status: string }[] }) {
  return (order.items || []).filter(item => (order.fulfillment?.find(line => line.lineId === item.id)?.status || item.status) !== 'Delivered').length
}

function matchesOrderStatus(order: { status: string; billKind?: string; garments?: { status: string; tailoringStage?: string; sentToTailor?: unknown }[] }, status: string) {
  if (status === 'All') return true
  if (order.billKind === 'product' && !['Cancelled', 'Quote requested'].includes(order.status)) return status === 'Sold'
  if (status === 'Delivered' && tailoringDelivered(order)) return true
  if (status === 'Sent to tailor') return !['Cancelled', 'Delivered'].includes(order.status) && (order.garments || []).some((job: { status: string; sentToTailor?: unknown }) => job.sentToTailor && job.status === 'In progress')
  return order.status === status
}

// Dual-shape getter helper
const g = (o: any, ...keys: string[]) => {
  for (const k of keys) {
    if (o?.[k] !== undefined && o?.[k] !== null) return o[k]
  }
  return undefined
}

function isReadymadeBill(order: any) {
  return !order.unifiedCheckout && order.orderType === 'readymade'
}

function getGarmentLabel(order: any) {
  if (order.garments?.length > 0) return order.garments.map((g: any) => g.type).join(' + ')
  if (order.unifiedCheckout || isReadymadeBill(order)) return (order.items || []).map((item: OfflineBill['items'][number]) => billItemLabel(item)).join(' + ') || 'Stock bill'
  return order.garmentType || 'Custom Order'
}

function isOverdue(order: any) {
  if (!order.dueDate || ['Delivered','Cancelled'].includes(order.status)) return false
  if (tailoringDelivered(order) && Array.isArray(order.items) && undeliveredStockLines(order) === 0) return false
  return new Date(order.dueDate) < new Date() && new Date(order.dueDate).toDateString() !== new Date().toDateString()
}

function CustomerBillCarousel({ customerName, kind, orderIds, children }: { customerName: string; kind: BillKind; orderIds: string[]; children: React.ReactNode }) {
  const rail = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ first: 1, last: 1, previous: false, next: false })
  const orderKey = orderIds.join('\u0000')
  const updatePosition = () => {
    const element = rail.current
    if (!element) return
    const bounds = element.getBoundingClientRect()
    const visible = Array.from(element.children).map((child, index) => ({ index, bounds: child.getBoundingClientRect() }))
      .filter(child => child.bounds.left >= bounds.left - 1 && child.bounds.right <= bounds.right + 1)
    if (!visible.length) return
    setPosition({ first: visible[0].index + 1, last: visible[visible.length - 1].index + 1,
      previous: element.scrollLeft > 1, next: element.scrollLeft < element.scrollWidth - element.clientWidth - 1 })
  }
  useEffect(() => {
    if (rail.current) rail.current.scrollLeft = 0
    updatePosition()
    const observer = new ResizeObserver(updatePosition)
    if (rail.current) observer.observe(rail.current)
    return () => observer.disconnect()
  }, [orderKey])
  const move = (direction: number) => {
    const element = rail.current
    const first = element?.firstElementChild
    if (element && first) element.scrollBy({ left: direction * (first.getBoundingClientRect().width + 12), behavior: 'smooth' })
  }
  const label = kind === 'product' ? 'Product bills' : 'Tailoring bills'
  return <section aria-label={`${label} for ${customerName}`} className="min-w-0">
    <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
      <div className="min-w-0"><h4 className="text-sm font-bold text-lime-200">{label}</h4>
        <p className="text-xs text-emerald-200">{orderIds.length ? `${position.first} of ${orderIds.length}` : 'None in this view'}</p></div>
      {orderIds.length > 0 &&
      <div className="flex shrink-0 gap-2">
        <button type="button" aria-label={`Previous ${kind} bill for ${customerName}`} disabled={!position.previous} onClick={() => move(-1)} className="min-h-11 min-w-11 rounded-xl border border-emerald-700 text-lime-200 disabled:opacity-40">←</button>
        <button type="button" aria-label={`Next ${kind} bill for ${customerName}`} disabled={!position.next} onClick={() => move(1)} className="min-h-11 min-w-11 rounded-xl border border-emerald-700 text-lime-200 disabled:opacity-40">→</button>
      </div>}
    </div>
    {orderIds.length > 0 ? <div ref={rail} role="region" aria-label={`${customerName} ${kind} bill carousel`} tabIndex={0} onScroll={updatePosition} className="flex min-w-0 snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain pb-2">{children}</div>
      : <p className="rounded-xl border border-dashed border-emerald-800/50 p-3 text-xs text-emerald-300">No {kind} bills match the current filters.</p>}
  </section>
}

export default function FCOrders({ orders, customers, prices, fcFabrics, onlineOutfits = [], onAddOrder, onUpdateOrder, onCancelOrder, userProfile, onRefresh, offlineStoreId = 'fc', initialOrder, onInitialOrderOpened, orderOnly = false }: any) {
  const [statusFilter, setStatusFilter] = useState('All')
  const [orderSearch, setOrderSearch] = useState('')
  const [showNewOrder, setShowNewOrder] = useState(false)
  const [showUnifiedCheckout, setShowUnifiedCheckout] = useState(false)
  const [showNewBillSheet, setShowNewBillSheet] = useState(false)
  const [consolidatedBill, setConsolidatedBill] = useState(false)
  const [sheetCustomer, setSheetCustomer] = useState<CheckoutCustomer | undefined>()
  const [billKind, setBillKind] = useState<BillKind>('product')
  const [relatedProductOrder, setRelatedProductOrder] = useState<CustomerOrder | undefined>()
  const [workspace, setWorkspace] = useState<'bills' | 'tailoring'>('bills')
  const [editUnifiedOrder, setEditUnifiedOrder] = useState<UnifiedSavedOrder | null>(null)
  const [repeatTemplate, setRepeatTemplate] = useState<any>(null)
  const [storedViewOrder, setViewOrder] = useState<any>(null)
  const viewOrder = useMemo(() => storedViewOrder ? withCurrentCustomerName(storedViewOrder, customers) : null, [storedViewOrder, customers])
  const [editOrder, setEditOrder] = useState<any>(null)
  const [editError, setEditError] = useState('')
  const access = offlineAccess(userProfile)
  const canEdit = access.canEditOrders
  const canRescheduleDueDate = ['admin', 'owner', 'fc', 'staff', 'employee'].includes(String(userProfile?.role || '').toLowerCase())
  const [openingOrder, setOpeningOrder] = useState(false)
  const [orderLoadError, setOrderLoadError] = useState('')
  const [tailoringRefreshError, setTailoringRefreshError] = useState('')
  const orderRequestRef = useRef(0)
  const [saving, setSaving] = useState(false)
  useEffect(() => {
    if (!orderOnly && readSaleHandoff(localStorage)?.storeId===offlineStoreId) {
      setShowUnifiedCheckout(true)
    }
  }, [offlineStoreId, orderOnly])

  const filtered = useMemo(() => {
    const search = orderSearch.trim().toLowerCase()
    return orders
      .filter((order: any) => statusFilter !== 'All' || order.status !== 'Cancelled')
      .filter((order: any) => matchesOrderStatus(order, statusFilter))
      .filter((order: any) => !search || [order.customerName, order.orderNumber, order.phone, order.customerPhone, order.source === 'customer-app' ? 'Customer App' : '', order.appOrderRef, order.shopifyOrderName, getGarmentLabel(order)].some(value => String(value || '').toLowerCase().includes(search)))
  }, [orders, statusFilter, orderSearch])
  const customerGroups = useMemo(() => groupBillsByCustomer<BillListOrder>(filtered), [filtered])
  const cancelledCount = orders.filter((order: any) => order.status === 'Cancelled').length

  const openOrder = async (order: any) => {
    const requestId = ++orderRequestRef.current
    setOpeningOrder(true)
    setOrderLoadError('')
    setTailoringRefreshError('')
    setViewOrder(null)
    try {
      const response = await fetch(`/api/fc/tailoring?orderId=${encodeURIComponent(order.id)}`, { cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Full order details could not be loaded')
      if (requestId === orderRequestRef.current) setViewOrder(result.order)
    } catch (error) {
      if (requestId === orderRequestRef.current) setOrderLoadError((error as Error).message || 'Could not load order photos')
    } finally {
      if (requestId === orderRequestRef.current) setOpeningOrder(false)
    }
  }
  useEffect(() => {
    if (!initialOrder) return
    void openOrder(initialOrder)
    onInitialOrderOpened?.()
  }, [initialOrder?.id])

  const handleNewOrder = async (orderData: any) => {
    setSaving(true)
    try {
      await onAddOrder(orderData)
      setShowNewOrder(false)
      setRepeatTemplate(null)
    } catch (e: any) {
      console.error('Order creation failed:', e)
      alert('Failed to save order: ' + (e?.message || 'Unknown error. Check Supabase connection.'))
    } finally {
      setSaving(false)
    }
  }

  return (
    <div>
      {orderLoadError && (orderOnly
        ? <div role="dialog" aria-modal="true" aria-label="Order could not be opened" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
            <div className="rounded-lg border border-red-800 bg-gray-900 p-5">
              <p role="alert" className="text-sm text-red-200">{orderLoadError}. Select the order again to retry.</p>
              <button type="button" onClick={() => setOrderLoadError('')} className="mt-3 min-h-11 px-4 text-sm font-bold text-lime-300">Close</button>
            </div>
          </div>
        : <p role="alert" className="mb-3 rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">{orderLoadError}. Reopen the order to try again.</p>)}
      {openingOrder && (
        <div role="dialog" aria-modal="true" aria-label="Loading order" className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4">
          <div className="rounded-lg border border-emerald-800 bg-gray-900 p-5 text-center">
            <p role="status" className="text-base text-emerald-200">Loading order and saved photos…</p>
            <button type="button" onClick={() => { orderRequestRef.current += 1; setOpeningOrder(false) }} className="mt-3 min-h-11 px-4 text-sm font-bold text-lime-300">Cancel</button>
          </div>
        </div>
      )}
      {!orderOnly && <><button type="button" onClick={() => setShowNewBillSheet(true)} className="d-new-bill-cta"><Plus className="h-5 w-5 shrink-0" aria-hidden="true" />New bill</button>
      <div role="group" aria-label="Bills and tailoring views" className="d-seg">{(['bills','tailoring'] as const).map(value => <button key={value} type="button" aria-pressed={workspace === value} className={workspace === value ? 'd-seg-on' : ''} onClick={() => setWorkspace(value)}>{value === 'bills' ? 'All bills' : 'Tailoring queue'}</button>)}</div>
      {showNewBillSheet && <NewBillSheet customers={customers || []} storeId={offlineStoreId} onClose={() => setShowNewBillSheet(false)} onStart={(kind: NewBillKind, customer) => { setConsolidatedBill(kind === 'consolidated'); setBillKind(kind === 'tailoring' ? 'tailoring' : 'product'); setRelatedProductOrder(undefined); setSheetCustomer(customer); setShowNewBillSheet(false); setShowUnifiedCheckout(true) }} />}
      {workspace === 'tailoring' && <TailoringQueue orders={orders} storeId={offlineStoreId} onOpen={order => void openOrder(order)} />}</>}
      {showUnifiedCheckout && <UnifiedCheckout key={`${offlineStoreId}:${billKind}:${relatedProductOrder?.id || repeatTemplate?.id || sheetCustomer?.id || ''}`} billKind={billKind} consolidated={consolidatedBill} relatedProductOrder={relatedProductOrder} repeatJobs={repeatTemplate?.garments || []} initialCustomer={sheetCustomer || (relatedProductOrder || repeatTemplate ? { id: (relatedProductOrder || repeatTemplate).customerId || '', name: (relatedProductOrder || repeatTemplate).customerName, phone: (relatedProductOrder || repeatTemplate).phone || (relatedProductOrder || repeatTemplate).customerPhone, address: (relatedProductOrder || repeatTemplate).address } : undefined)} productOrders={orders} stock={fcFabrics || []} customers={customers || []} prices={prices} storeId={offlineStoreId} canManualDiscount={access.canManualDiscount} manualDiscountLimit={access.manualDiscountLimit}
        onAddTailoring={order => { setRelatedProductOrder(order); setBillKind('tailoring') }}
        onClose={() => { setShowUnifiedCheckout(false); setRepeatTemplate(null); setConsolidatedBill(false); setSheetCustomer(undefined) }} onSaved={async () => { await onRefresh?.(true) }} />}
      {canEdit && editUnifiedOrder && <UnifiedCheckout key={`edit-${editUnifiedOrder.id}`} editOrder={editUnifiedOrder} stock={fcFabrics || []} customers={customers || []} prices={prices} storeId={editUnifiedOrder.storeId || offlineStoreId} canManualDiscount={access.canManualDiscount} manualDiscountLimit={access.manualDiscountLimit}
        onClose={() => setEditUnifiedOrder(null)} onSaved={async () => { await onRefresh?.(true) }} />}
      <>
        {!orderOnly && <div hidden={workspace !== 'bills'}>
        {/* Header */}
        <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
          <p className="text-sm text-emerald-200">Orders · {orders.length} bills · {cancelledCount} cancelled{statusFilter === 'All' && ' hidden'}</p>
          {cancelledCount > 0 && <button type="button" onClick={() => setStatusFilter(statusFilter === 'Cancelled' ? 'All' : 'Cancelled')} className="min-h-11 rounded-xl border border-emerald-700 px-3 text-xs font-bold text-lime-200">
            {statusFilter === 'Cancelled' ? 'Hide cancelled' : `View cancelled (${cancelledCount})`}
          </button>}
        </div>

        <label className="mb-3 flex min-h-11 items-center gap-2 rounded-xl border border-emerald-800/40 bg-emerald-950/40 px-3 focus-within:border-lime-400">
          <span aria-hidden="true" className="text-emerald-300">⌕</span>
          <input
            aria-label="Search orders"
            value={orderSearch}
            onChange={event => setOrderSearch(event.target.value)}
            placeholder="Find by customer, phone, outfit, or order number"
            className="min-w-0 flex-1 bg-transparent text-sm text-white outline-none placeholder:text-emerald-500"
          />
          {orderSearch && <button type="button" onClick={() => setOrderSearch('')} aria-label="Clear search" className="px-2 text-emerald-300">×</button>}
        </label>

        {/* Status Filter */}
        <div className="flex gap-1.5 overflow-x-auto pb-2 mb-4" style={{ scrollbarWidth: 'none' }}>
          {STATUSES.map((s: any) => (
            <button
              key={s}
              onClick={() => setStatusFilter(s)}
              aria-pressed={statusFilter === s}
              className={`min-h-11 flex-shrink-0 px-3 py-2 rounded-xl text-xs font-bold transition-all ${
                statusFilter === s
                  ? 'bg-lime-400 text-emerald-950'
                  : 'bg-emerald-900/30 text-lime-300 border border-emerald-800/30 hover:text-emerald-100'
              }`}
            >
              {s}
              {s !== 'All' && (
                <span className="ml-1 opacity-60">({orders.filter((o: any) => matchesOrderStatus(o, s)).length})</span>
              )}
            </button>
          ))}
        </div>

        {/* Order List */}
        {filtered.length === 0 ? (
          <div className="rounded-2xl border border-emerald-800/30 bg-emerald-950/20 px-4 py-10 text-center">
            <p className="text-sm font-semibold text-white">
              {orders.length === 0 ? 'No orders yet' : orderSearch ? `No matches for “${orderSearch}”` : statusFilter === 'All' ? 'No non-cancelled bills' : `No ${statusFilter.toLowerCase()} orders`}
            </p>
            {orders.length > 0 && (orderSearch || statusFilter !== 'All') && (
              <button onClick={() => { setOrderSearch(''); setStatusFilter('All') }} className="mt-3 min-h-10 px-4 text-xs font-bold text-lime-300">Clear search and filters</button>
            )}
          </div>
        ) : (
          <div className="space-y-3">
            {customerGroups.map(group => {
              const customerName = group.orders[0].customerName || 'Customer'
              const isTailoringBill = (order: BillListOrder) => isTailoringOrder({ ...order, billKind: order.billKindForDisplay || order.billKind })
              const productOrders = group.orders.filter(order => !isTailoringBill(order))
              const tailoringOrders = group.orders.filter(isTailoringBill)
              const card = (order: any) => {
                const deliveredTailoring = tailoringDelivered(order)
                const pendingStock = undeliveredStockLines(order)
                const deliveredBill = deliveredTailoring && Array.isArray(order.items) && pendingStock === 0
                const cardMoney = billMoney(order)
                return (
              <div
                key={order.id}
                onClick={() => void openOrder(order)}
                className={`w-full shrink-0 snap-start border rounded-2xl p-3 sm:p-4 cursor-pointer transition ${
                  isOverdue(order)
                    ? 'bg-red-950/30 border-red-700/50 hover:border-red-500/70'
                    : appOrderTone(order) || 'bg-emerald-900/20 border-emerald-800/30 hover:border-emerald-600/50'
                }`}
              >
                <div className="flex justify-between items-start gap-3 mb-3">
                  <div className="min-w-0 flex-1 break-words">
                    <p className="font-bold text-white">{order.customerName}</p>
                    <p className="mt-1 break-words text-xs text-emerald-200">{order.appMarket === 'GB' && '🇬🇧 '}{order.orderNumber}</p>
                    <CustomerAppSource order={order} />
                    {orderBusinessDate(order) && <p className="mt-1 text-xs text-emerald-300">Order date: {orderBusinessDate(order)}</p>}
                    <p className="mt-1 line-clamp-2 text-sm text-lime-200">{getGarmentLabel(order)}</p>
                    {(order.phone || order.customerPhone) && <p className="text-xs text-emerald-300 mt-0.5">{order.phone || order.customerPhone}</p>}
                    {order.tailorName && <p className="text-xs text-emerald-300 mt-0.5">✂️ {order.tailorName}</p>}
                    {order.dueDate && (
                      <p className={`text-xs mt-0.5 ${isOverdue(order) ? 'text-red-400 font-bold' : 'text-lime-300'}`}>
                        {isOverdue(order) ? deliveredTailoring && pendingStock ? '⚠️ STOCK DELIVERY OVERDUE — ' : '⚠️ OVERDUE — ' : 'Due: '}
                        {new Date(order.dueDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                      </p>
                    )}
                  </div>
                  <div className="max-w-[45%] shrink-0 text-right">
                    <StatusBadge status={order.status === 'Quote requested' ? order.status : order.billKind === 'product' && order.status !== 'Cancelled' ? 'Sold' : deliveredBill ? 'Delivered' : order.unifiedCheckout ? orderStitchingStatus(order.status, order.garments) : order.status} />
                    {access.canSeeMoney && Number(order.balanceDue ?? order.balanceAmount) > 0 && !['Delivered','Cancelled'].includes(order.status) && (
                      <p className="text-xs text-orange-400 mt-1">
                        {cardMoney(Number(order.balanceDue ?? order.balanceAmount))} due
                      </p>
                    )}
                  </div>
                </div>

                {/* Progress bar */}
                {order.unifiedCheckout ? <div className="mb-3 space-y-3"><p className="text-xs text-emerald-200">{(order.items || []).length} stock lines · {(order.garments || []).length} stitching jobs{access.canSeeMoney && <> · {cardMoney(Number(order.advancePaid || 0))} paid</>}</p>
                  {deliveredTailoring && <p className="text-xs font-bold text-lime-200">Tailoring delivered{pendingStock > 0 ? ` · ${pendingStock} stock line${pendingStock === 1 ? '' : 's'} not marked delivered` : ''}</p>}
                  {order.billKind !== 'product' && <StitchingOrderProgress jobs={order.garments || []} checks={order.qualityChecks} compact />}
                </div> : isReadymadeBill(order) ? <p className="mb-3 text-xs text-emerald-200">{(order.items || []).length} stock lines{access.canSeeMoney && <> · {cardMoney(Number(order.totalBill ?? order.totalAmount ?? 0))} total · {cardMoney(Number(order.advancePaid ?? order.paidAmount ?? 0))} paid</>}</p> : <><div className="flex gap-0.5 mb-1">
                  {STATUS_PIPELINE.map((s, i) => {
                    const cur = STATUS_PIPELINE.indexOf(order.status)
                    return (
                      <div
                        key={s}
                        className={`h-1.5 flex-1 rounded-full ${i <= cur ? 'bg-lime-400' : 'bg-emerald-950/60'}`}
                      />
                    )
                  })}
                </div>
                <div className="flex justify-between text-[9px] text-emerald-400 mb-3">
                  <span>Taken</span><span>Delivered</span>
                </div></>}

                <button type="button" onClick={event => { event.stopPropagation(); void openOrder(order) }} className="min-h-11 w-full rounded-xl border border-emerald-700/30 bg-lime-400/20 py-2 text-sm font-bold text-lime-200">{order.billKindForDisplay === 'product' || order.billKind === 'product' || isReadymadeBill(order) ? 'Open bill →' : 'Open request →'}</button>
              </div>
              )}
              return <section key={group.key} aria-label={`Bills for ${customerName}`} className="min-w-0 rounded-2xl border border-emerald-800/40 bg-emerald-950/20 p-2 sm:p-3">
                <h3 className="mb-3 break-words text-sm font-bold text-white">{customerName}</h3>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <CustomerBillCarousel customerName={customerName} kind="product" orderIds={productOrders.map(order => order.id)}>{productOrders.map(card)}</CustomerBillCarousel>
                  <CustomerBillCarousel customerName={customerName} kind="tailoring" orderIds={tailoringOrders.map(order => order.id)}>{tailoringOrders.map(card)}</CustomerBillCarousel>
                </div>
              </section>
            })}
          </div>
        )}

        </div>}
        {showNewOrder && (
          <FCNewOrder
            customers={customers}
            prices={prices}
            fcFabrics={fcFabrics}
            storeId={offlineStoreId}
            canManualDiscount={access.canManualDiscount}
            manualDiscountLimit={access.manualDiscountLimit}
            onSave={handleNewOrder}
            onClose={() => { setShowNewOrder(false); setRepeatTemplate(null) }}
            saving={saving}
            template={repeatTemplate}
          />
        )}

        {viewOrder?.unifiedCheckout && <UnifiedOrderDetail key={viewOrder.id} order={viewOrder} canCancel={access.canCancel} canRescheduleDueDate={canRescheduleDueDate} hideMoney={!access.canSeeMoney} showTailorFinance={access.isAdmin} onClose={() => setViewOrder(null)} onSaved={async () => { await onRefresh?.(true) }} onEdit={canEdit ? order => { setViewOrder(null); setEditUnifiedOrder(order) } : undefined} />}
        {viewOrder && isReadymadeBill(viewOrder) && <ReadymadeOrderDetail order={viewOrder} canEdit={canEdit} hideMoney={!access.canSeeMoney} onClose={() => setViewOrder(null)} onEdit={() => { setEditOrder(viewOrder); setViewOrder(null) }} onCancelOrder={access.canCancel && onCancelOrder ? async (cancellation: any) => {
          const result = await onCancelOrder(viewOrder.id, cancellation, viewOrder.updatedAt || viewOrder.createdAt || null)
          setViewOrder(result)
        } : undefined} />}
        {viewOrder && !viewOrder.unifiedCheckout && !isReadymadeBill(viewOrder) && (
          <OrderDetailModal
            key={viewOrder.id}
            order={viewOrder}
            onReload={() => openOrder(viewOrder)}
            onTailoringSaved={async (updated: CustomerOrder) => {
              setViewOrder(updated); setTailoringRefreshError('')
              void Promise.resolve().then(() => onRefresh?.(true)).catch((failure: unknown) => setTailoringRefreshError(`Tailoring stage saved, but list refresh failed: ${failure instanceof Error ? failure.message : 'Reload the order.'}`))
            }}
            tailoringRefreshError={tailoringRefreshError}
            showTailorFinance={access.isAdmin}
            canEdit={canEdit}
            hideMoney={!access.canSeeMoney}
            onCancelOrder={access.canCancel ? async (cancellation:any) => { const result=await onCancelOrder(viewOrder.id,cancellation,viewOrder.updatedAt || viewOrder.createdAt || null); setViewOrder(result) } : undefined}
            onEdit={() => { setEditError(''); setEditOrder(viewOrder); setViewOrder(null) }}
            onClose={() => setViewOrder(null)}
            onRepeatOrder={(o: any) => {
              setViewOrder(null)
              setRepeatTemplate(o)
              setRelatedProductOrder(undefined)
              setBillKind('tailoring')
              setConsolidatedBill(false); setSheetCustomer(undefined)
              setShowUnifiedCheckout(true)
            }}
            onUpdateOrder={async (updates: any) => {
              const savedOrder = await onUpdateOrder(viewOrder.id, updates, viewOrder.updatedAt || viewOrder.createdAt || null)
              setViewOrder(savedOrder || { ...viewOrder, ...updates })
            }}
          />
        )}
        {canEdit && editOrder && (isReadymadeBill(editOrder) || Number(editOrder.discountTotal) > 0) && <ReadymadeBillEditor order={editOrder} onClose={() => { setViewOrder(editOrder); setEditOrder(null) }} onSave={async (draft: any) => {
          const fields = ['customerName','customerId','phone','email','address','notes','paymentMode','advancePaid','dueDate','trialDate','orderDate']
          const updates = isReadymadeBill(editOrder) ? draft : Object.fromEntries(fields.filter(field => draft[field] !== undefined).map(field => [field, draft[field]]))
          const result = await onUpdateOrder(editOrder.id, updates, editOrder.updatedAt || editOrder.createdAt || null)
          setViewOrder(result); setEditOrder(null)
        }} />}
        {canEdit && editOrder && !isReadymadeBill(editOrder) && !(Number(editOrder.discountTotal) > 0) && <FCNewOrder editing template={editOrder} customers={customers} prices={prices} fcFabrics={fcFabrics} storeId={offlineStoreId} saving={saving} error={editError} onClose={() => { if (!saving) { setViewOrder(editOrder); setEditOrder(null) } }} onSave={async (draft: any) => {
          setSaving(true); setEditError('')
          const fields = ['customerName','customerId','phone','email','address','garments','garmentType','addons','serviceCharge','addonCharges','totalServiceCharge','totalAddonCharges','fabricId','fabricName','fabricMeters','fabricCostPerMeter','fabricSellPerMeter','fabricRevenue','customerFabricSaleId','measurements','measurementsByGarment','customerMeasurementsByGarment','dueDate','trialDate','notes','tailorName','status','paymentMode','totalBill','advancePaid','balanceDue','orderDate']
          const updates = Object.fromEntries(fields.filter(field => draft[field] !== undefined).map(field => [field, draft[field]]))
          try { const result = await onUpdateOrder(editOrder.id, updates, editOrder.updatedAt || editOrder.createdAt || null); setViewOrder(result); setEditOrder(null) }
          catch (error) { setEditError((error as Error).message || 'Could not save order') }
          finally { setSaving(false) }
        }} />}
      </>

    </div>
  )
}

function ReadymadeOrderDetail({ order, onClose, onEdit, canEdit, onCancelOrder, hideMoney = false }: {
  order: OfflineBill & { id: string }
  onClose: () => void
  onEdit: () => void
  canEdit: boolean
  hideMoney?: boolean
  onCancelOrder?: (cancellation: unknown) => Promise<void>
}) {
  const [printing, setPrinting] = useState(false)
  const [cancelling, setCancelling] = useState(false)
  const money = billMoney(order)
  const action = 'min-h-11 rounded-xl border border-emerald-700 px-3 py-2 text-sm font-bold text-lime-200'
  return <div role="dialog" aria-modal="true" aria-label="Readymade order details" className="fixed inset-0 z-50 flex justify-center bg-black/90 sm:p-4">
    <div className="order-detail-reference flex h-[100dvh] w-full max-w-xl flex-col overflow-hidden border border-emerald-800 bg-gray-900 text-white sm:h-[calc(100dvh-2rem)] sm:rounded-2xl">
      <header className="flex shrink-0 items-start justify-between gap-3 border-b border-emerald-800 p-4"><div className="min-w-0"><h2 className="break-words text-lg font-bold">{order.customerName}</h2><p className="break-words text-xs text-emerald-200">{order.orderNumber} · {order.status || 'Stock bill'}</p><p className="text-xs text-emerald-200">{order.phone || order.customerPhone}</p></div><button type="button" className={action} onClick={onClose}>Close</button></header>
      <div className="historical-readymade-content min-h-0 flex-1 space-y-3 overflow-y-auto p-4">
        {order.items.map((item, index) => <article key={index} className="rounded-xl border border-emerald-800 p-3"><p className="break-words text-sm font-bold">{billItemLabel(item)}</p><p className="mt-1 text-xs text-emerald-200">{item.size && item.size !== 'quantity' ? `${item.size} · ` : ''}{item.qty} {item.unitType === 'fabric_roll' ? 'm' : 'pieces / sets'}{!hideMoney && <> · {money(Number(item.price * item.qty))}</>}</p></article>)}
        <CustomerAppSource order={order} />
        {!hideMoney && <dl className="grid grid-cols-3 gap-2 rounded-xl bg-emerald-950 p-3 text-xs">{[
          ['Total', order.totalBill ?? order.totalAmount ?? 0],
          ['Paid', order.advancePaid ?? order.paidAmount ?? 0],
          ['Balance', order.balanceDue ?? order.balanceAmount ?? 0],
        ].map(([label, value]) => <div key={label}><dt className="text-emerald-200">{label}</dt><dd className="mt-1 break-words font-bold">{money(Number(value))}</dd></div>)}</dl>}
        {order.notes && <p className="break-words text-sm text-emerald-200">{order.notes}</p>}
        {order.status === 'Cancelled' && <p className="text-sm text-red-200">Cancelled{!hideMoney && <> · {money(Number(order.refundedAmount || 0))} refunded</>}</p>}
      </div>
      <footer className="flex shrink-0 flex-wrap gap-2 border-t border-emerald-800 p-3 pb-[calc(.75rem+env(safe-area-inset-bottom))]">
        {!hideMoney && <button type="button" className={`${action} flex-1 bg-emerald-800`} onClick={() => setPrinting(true)}>Print / view bill</button>}
        {canEdit && order.status !== 'Cancelled' && <button type="button" className={action} onClick={onEdit}>Edit bill</button>}
        {canEdit && order.status !== 'Cancelled' && onCancelOrder && <button type="button" className={`${action} text-red-300`} onClick={() => setCancelling(true)}>Cancel bill</button>}
      </footer>
      {printing && !hideMoney && <ReadymadeBill order={orderReceipt(order)} onClose={() => setPrinting(false)} />}
      {cancelling && onCancelOrder && <CancelOrderDialog order={order} onClose={() => setCancelling(false)} onConfirm={async (cancellation: unknown) => { await onCancelOrder(cancellation); setCancelling(false) }} />}
    </div>
  </div>
}

function CancelOrderDialog({ order, onClose, onConfirm }: any) {
    const [reason,setReason] = useState('')
    const [stockReturned,setStockReturned] = useState(false)
    const [refundConfirmed,setRefundConfirmed] = useState(false)
    const [busy,setBusy] = useState(false)
    const [error,setError] = useState('')
    const requestId = useRef(createUuid())
    const paid = Number(order.advancePaid ?? order.paidAmount) || 0
    return <div role="dialog" aria-modal="true" aria-label="Cancel entire order" className="fixed inset-0 z-[90] overflow-y-auto bg-black/90 p-4"><form className="mx-auto my-8 w-full max-w-md space-y-4 rounded-lg border border-red-900 bg-gray-900 p-5" onSubmit={async event=>{
      event.preventDefault();setBusy(true);setError('')
      try { await onConfirm({requestId:requestId.current,reason:reason.trim(),stockReturned,refundConfirmed:paid===0 || refundConfirmed}) }
      catch(failure) {setError((failure as Error).message || 'Cancellation failed')}
      finally {setBusy(false)}
    }}>
      <h3 className="text-lg font-bold text-white">Cancel entire order</h3>
      <p className="break-words text-sm text-emerald-200">{order.orderNumber} · {order.customerName}</p>
      <p className="text-sm text-red-200">Bill ₹{Number(order.totalBill ?? order.totalAmount ?? 0).toLocaleString('en-IN')} · Refund ₹{paid.toLocaleString('en-IN')}</p>
      <label className="block text-sm text-emerald-200">Cancellation reason<textarea aria-label="Cancellation reason" required maxLength={1000} value={reason} onChange={event=>setReason(event.target.value)} className="mt-2 min-h-24 w-full rounded-lg border border-emerald-700 bg-gray-950 p-3 text-white" /></label>
      <label className="flex items-start gap-3 text-sm text-emerald-100"><input type="checkbox" checked={stockReturned} onChange={event=>setStockReturned(event.target.checked)} className="mt-1 h-5 w-5 shrink-0" />All items and fabric are back in sellable stock</label>
      {paid>0 && <label className="flex items-start gap-3 text-sm text-emerald-100"><input type="checkbox" checked={refundConfirmed} onChange={event=>setRefundConfirmed(event.target.checked)} className="mt-1 h-5 w-5 shrink-0" />₹{paid.toLocaleString('en-IN')} has been returned to the customer</label>}
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <div className="grid grid-cols-2 gap-2"><button type="button" disabled={busy} onClick={onClose} className="min-h-12 rounded-lg border border-emerald-700 text-sm font-bold text-emerald-100">Keep order</button><button type="submit" disabled={busy || !reason.trim() || !stockReturned || paid>0 && !refundConfirmed} className="flex min-h-12 items-center justify-center gap-2 rounded-lg bg-red-700 px-3 text-sm font-bold text-white disabled:opacity-40"><Ban className="h-4 w-4" />{busy?'Cancelling...':'Cancel order'}</button></div>
    </form></div>
  }

function OrderDetailModal({ order, onClose, onUpdateOrder, onRepeatOrder, canEdit = false, hideMoney = false, onEdit, onCancelOrder, onReload, onTailoringSaved, tailoringRefreshError, showTailorFinance = false }: any) {
  const [detailStep, setDetailStep] = useState<'order' | 'tailoring' | 'payment'>('order')
  const [showBill, setShowBill] = useState(false)
  const [cancelling,setCancelling] = useState(false)
  const [collectingPayment, setCollectingPayment] = useState(false)
  const [payAmt, setPayAmt] = useState('')
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState('')
  const updateInFlight = useRef(false)
  const tryUpdateOrder = async (updates: Record<string, unknown>): Promise<boolean> => {
    if (updateInFlight.current) {
      setSaveError('Another order update is still saving. Wait before trying again.')
      return false
    }
    updateInFlight.current = true
    setSaving(true)
    setSaveError('')
    try {
      await onUpdateOrder(updates)
      return true
    } catch (failure) {
      setSaveError((failure as Error).message || 'Could not save order')
      return false
    } finally {
      updateInFlight.current = false
      setSaving(false)
    }
  }
  const [editingDetails, setEditingDetails] = useState(false)
  const [editDetails, setEditDetails] = useState({
    dueDate: order.dueDate || '',
    trialDate: order.trialDate || '',
    measurements: { ...(order.measurements || {}) },
  })
  const openEditDetails = () => {
    setEditDetails({
      dueDate: order.dueDate || '',
      trialDate: order.trialDate || '',
      measurements: { ...(order.measurements || {}) },
    })
    setEditingDetails(true)
  }
  const [editingNotes, setEditingNotes] = useState(false)
  const [notesText, setNotesText] = useState(order.notes || '')

  const [editingTailor, setEditingTailor] = useState(false)
  const [tailorText, setTailorText] = useState(order.tailorName || '')
  const [tailorList, setTailorList] = useState<TailorList | null>(null)
  useEffect(() => {
    if (!editingTailor || tailorList) return
    let active = true
    loadTailorList().then(list => { if (active) setTailorList(list) }).catch(() => undefined)
    return () => { active = false }
  }, [editingTailor, tailorList])

  const [qcImages, setQcImages] = useState(order.qcImages || [])
  const [qcUploading, setQcUploading] = useState(false)
  const qcInputRef = useRef<HTMLInputElement>(null)

  const [trialImages, setTrialImages] = useState(order.trialImages || [])
  const [trialUploading, setTrialUploading] = useState(false)
  const trialInputRef = useRef<HTMLInputElement>(null)

  const [showTrialDatePicker, setShowTrialDatePicker] = useState(false)
  const [trialDateInput, setTrialDateInput] = useState(order.trialDate || new Date().toISOString().split('T')[0])

  // TODO: Firebase Storage - replace with Supabase storage or base64 encoding
  const [payProof, setPayProof] = useState<any>(null)
  const [payProofUploading, setPayProofUploading] = useState(false)
  const payProofRef = useRef<HTMLInputElement>(null)

  const REQUIRED_PHOTOS = 2
  const STATUS_PIPELINE = ['Taken', 'Cutting', 'Stitching', 'Trial', 'Ready', 'Delivered']

  const collectPayment = async () => {
    const amt = parseFloat(payAmt)
    if (!amt || amt <= 0) return
    if (!payProof) return
    setSaving(true)
    try {
      const newAdvance = (parseFloat(order.advancePaid) || 0) + amt
      const newBalance = Math.max(0, (parseFloat(order.totalBill) || 0) - newAdvance)
      const proofEntry = { amount: amt, proof: payProof, date: new Date().toISOString() }
      const updatedProofs = [...(order.paymentProofs || []), proofEntry]
      if (!await tryUpdateOrder({ advancePaid: newAdvance, balanceDue: newBalance, paymentProofs: updatedProofs })) return
      setCollectingPayment(false)
      setPayAmt('')
      setPayProof(null)
    } finally {
      setSaving(false)
    }
  }

  const pickPayProof = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    setPayProofUploading(true)
    try {
      const reader = new FileReader()
      reader.onload = () => {
        setPayProof(reader.result as any)
        setPayProofUploading(false)
      }
      reader.readAsDataURL(file)
    } finally {
      e.target.value = ''
    }
  }

  const addQcImage = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    setQcUploading(true)
    try {
      const reader = new FileReader()
      reader.onload = async () => {
        const base64 = reader.result as string
        const updated = [...qcImages, base64]
        if (await tryUpdateOrder({ qcImages: updated })) setQcImages(updated)
        setQcUploading(false)
      }
      reader.readAsDataURL(file)
    } finally {
      e.target.value = ''
    }
  }

  const removeQcImage = async (idx: number) => {
    const updated = qcImages.filter((_, i) => i !== idx)
    if (await tryUpdateOrder({ qcImages: updated })) setQcImages(updated)
  }

  const addTrialImage = async (e: any) => {
    const file = e.target.files?.[0]
    if (!file) return
    setTrialUploading(true)
    try {
      const reader = new FileReader()
      reader.onload = async () => {
        const base64 = reader.result as string
        const updated = [...trialImages, base64]
        if (await tryUpdateOrder({ trialImages: updated })) setTrialImages(updated)
        setTrialUploading(false)
      }
      reader.readAsDataURL(file)
    } finally {
      e.target.value = ''
    }
  }

  const removeTrialImage = async (idx: number) => {
    const updated = trialImages.filter((_, i) => i !== idx)
    if (await tryUpdateOrder({ trialImages: updated })) setTrialImages(updated)
  }

  const advanceStatus = async (trialDate?: string) => {
    const idx = STATUS_PIPELINE.indexOf(order.status)
    if (idx < STATUS_PIPELINE.length - 1) {
      const nextStatus = STATUS_PIPELINE[idx + 1]
      if (nextStatus === 'Trial' && trialImages.length < REQUIRED_PHOTOS) return
      if (nextStatus === 'Delivered' && qcImages.length < REQUIRED_PHOTOS) return
      if (nextStatus === 'Trial' && !trialDate) {
        setShowTrialDatePicker(true)
        return
      }
      setSaving(true)
      try {
        const updates: any = { status: nextStatus }
        if (nextStatus === 'Trial' && trialDate) updates.trialDate = trialDate
        await tryUpdateOrder(updates)
      } finally {
        setSaving(false)
      }
    }
  }

  const confirmTrialDate = async () => {
    setShowTrialDatePicker(false)
    await advanceStatus(trialDateInput)
  }

  const perJobWorkflow = (order.garments || []).some((job: { tailoringStage?: string }) => job.tailoringStage)
  const nextStatus = STATUS_PIPELINE[STATUS_PIPELINE.indexOf(order.status) + 1]
  const blockTrial = nextStatus === 'Trial' && trialImages.length < REQUIRED_PHOTOS
  const blockDelivery = nextStatus === 'Delivered' && (
    qcImages.length < REQUIRED_PHOTOS || parseFloat(order.balanceDue) > 0
  )
  const blocked = blockTrial || blockDelivery

  if (order.status==='Cancelled') return <div role="dialog" aria-modal="true" aria-label="Cancelled order" className="fixed inset-0 z-50 overflow-y-auto bg-black/90 p-4"><div className="mx-auto my-8 max-w-lg space-y-4 rounded-lg border border-emerald-800 bg-gray-900 p-5">
    {showBill && !hideMoney && <ReadymadeBill order={orderReceipt(order)} onClose={() => setShowBill(false)} />}
    {!hideMoney && <button type="button" onClick={() => setShowBill(true)} className="min-h-11 rounded-lg bg-lime-400 px-4 text-sm font-bold text-emerald-950">Print bill</button>}
    <h3 className="text-lg font-bold text-white">{order.orderNumber}</h3><StatusBadge status="Cancelled" /><p className="text-sm text-white">{order.customerName}</p><p className="break-words text-sm text-emerald-200">{order.cancellationReason || 'Cancelled'}</p>
    <p className="text-sm text-emerald-300">{order.cancelledBy}{order.cancelledAt ? ` · ${new Date(order.cancelledAt).toLocaleString('en-IN')}` : ''}</p>
    {(order.items || []).map((item:any,index:number)=><p key={index} className="text-sm text-emerald-200">{item.itemName} × {item.qty}</p>)}
    <p className="text-sm text-emerald-200">{getGarmentLabel(order)}</p>{!hideMoney && <><BillRow label="Original bill" value={Number(order.totalBill || 0)} /><BillRow label="Refunded" value={Number(order.refundedAmount || 0)} /><BillRow label="Balance due" value={0} /></>}
    <button type="button" onClick={onClose} className="min-h-12 w-full rounded-lg border border-emerald-700 font-bold text-white">Close</button>
  </div></div>

  const money = billMoney(order)
  const total = Number(order.totalBill ?? order.totalAmount ?? 0) || 0
  const paid = Number(order.advancePaid ?? order.paidAmount ?? 0) || 0
  const legacyStage = (stage: string) => STATUS_PIPELINE.includes(stage) ? stage : 'Taken'
  const glanceJobs = (order.garments?.length ? order.garments : [{ id: 'order', type: order.garmentType || 'Custom order', quantity: 1 }]).map((job: any, index: number) => {
    const perJob = TAILORING_STAGES.includes(job.tailoringStage)
    return {
      id: String(job.id || index), type: job.type || 'Garment', quantity: Number(job.quantity) || 1,
      stage: perJob ? job.tailoringStage : legacyStage(job.status || order.status),
      steps: perJob ? TAILORING_STAGES.filter(stage => stage !== 'Rework') : STATUS_PIPELINE,
      dueDate: job.dueDate || order.dueDate, thumb: job.designPhotos?.[0] || job.fabricPhotoUrl || order.fabricPhotoUrl,
    }
  })
  const steps = [['order', 'Order', getGarmentLabel(order)], ['tailoring', 'Tailoring', order.status || 'Taken'], ['payment', 'Payment', hideMoney ? 'Record payments' : `${money(Math.max(0, total - paid))} due`]] as const
  const stepIndex = steps.findIndex(([value]) => value === detailStep)
  const action = 'min-h-11 rounded-xl border px-3 py-2 text-sm font-bold'

  return (
    <div role="dialog" aria-modal="true" aria-label="Historical order details" className="fixed inset-0 z-50 flex justify-center bg-black/90 sm:p-4">
      {showBill && !hideMoney && <ReadymadeBill order={orderReceipt(order)} onClose={() => setShowBill(false)} />}
      <div className="order-detail-reference flex h-[100dvh] w-full max-w-3xl flex-col overflow-hidden border border-emerald-800 bg-gray-900 text-white sm:h-[calc(100dvh-2rem)] sm:rounded-[2rem]">
        <header className="flex shrink-0 items-start justify-between gap-3 border-b border-emerald-800/60 px-4 py-3">
          <div className="min-w-0">
            <p className="order-detail-kicker">{(order.storeId || '').toUpperCase()} Tailoring order · {order.orderNumber}</p>
            <h2 className="break-words text-lg font-bold">{order.customerName}</h2>
            <p className="break-words text-xs text-emerald-200">{getGarmentLabel(order)}{order.phone ? ` · ${order.phone}` : ''}</p>
            {order.address && <p className="mt-1 whitespace-pre-wrap break-words text-xs text-emerald-200">{order.address}</p>}
          </div>
          <button type="button" onClick={onClose} className={action}>Close</button>
        </header>
        <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4">
          {saveError && <div role="alert" className="space-y-2 rounded-lg bg-red-950 p-3 text-sm text-red-200">
            <p>{saveError}</p>
            <p>No changes were saved. Reload the latest order before trying again.</p>
            {onReload && <button type="button" disabled={saving || qcUploading || trialUploading} onClick={() => void onReload()} className="min-h-11 rounded-lg border border-red-400 px-3 font-bold">Reload latest order</button>}
          </div>}
          <div className="order-detail-actions">
            {!hideMoney && <button type="button" className={action} onClick={() => setShowBill(true)}>Print / view bill</button>}
            {canEdit && <button type="button" className={action} onClick={onEdit || openEditDetails}>Edit order</button>}
            <button type="button" className={action} onClick={() => onRepeatOrder?.(order)}>Repeat order</button>
            {order.phone && <a className={`${action} inline-flex items-center border-[#d3e2d0] bg-white text-[#31573a]`} href={`https://wa.me/91${order.phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${order.customerName}, your order (${getGarmentLabel(order)}) is ${order.status}. — Poshakh`)}`} target="_blank" rel="noreferrer">WhatsApp</a>}
            {canEdit && onCancelOrder && <button type="button" onClick={() => setCancelling(true)} className={`${action} flex items-center gap-2 text-red-700`}><Ban className="h-4 w-4" />Cancel order</button>}
          </div>
          {cancelling && <CancelOrderDialog order={order} onClose={()=>setCancelling(false)} onConfirm={async (cancellation:any)=>{await onCancelOrder(cancellation);setCancelling(false)}} />}
          <OrderGlance status={orderStitchingStatus(order.status || 'Taken', order.garments)} statusTone={order.status === 'Delivered' ? 'done' : isOverdue(order) ? 'late' : 'ok'} orderedOn={orderBusinessDate(order)} takenBy={orderTakenBy(order)} money={hideMoney ? undefined : money} total={total} paid={paid} jobs={glanceJobs} onJob={() => setDetailStep('tailoring')} />
          {showTailorFinance && !!order.garments?.length && <TailorOrderFinance storeId={order.storeId === 'br' ? 'br' : 'fc'} orderId={order.id} revision={order.checkoutRevision} />}
          <nav aria-label="Historical order steps" className="order-detail-tabs grid-cols-3">
            {steps.map(([value, label, hint], position) =>
              <button key={value} type="button" aria-current={detailStep === value ? 'step' : undefined} data-completed={stepIndex > position || undefined} onClick={() => setDetailStep(value)}>{String(position + 1).padStart(2, '0')} {label}<span className="block truncate text-xs font-normal">{hint}</span></button>)}
          </nav>
          <div className="historical-order-content space-y-5 p-4">
            {/* Status + advance */}
            <div className="flex items-center justify-between">
              <StatusBadge status={order.status} />
              {!perJobWorkflow && order.status !== 'Delivered' && nextStatus !== 'Trial' && (
                <button
                  onClick={() => advanceStatus()}
                  disabled={saving || qcUploading || trialUploading || blocked}
                  className={`text-xs font-bold px-3 py-1.5 rounded-xl border transition disabled:opacity-50 ${
                    blocked
                      ? 'bg-red-500/20 text-red-400 border-red-700/30 cursor-not-allowed'
                      : 'text-lime-200 bg-lime-400/20 hover:bg-lime-400/30 border-emerald-700/30'
                  }`}
                >
                  {blockTrial
                    ? `📸 ${trialImages.length}/${REQUIRED_PHOTOS} trial photos needed`
                    : blockDelivery && qcImages.length < REQUIRED_PHOTOS
                      ? `📸 ${qcImages.length}/${REQUIRED_PHOTOS} QC photos needed`
                      : blockDelivery
                        ? `💰 Collect full payment before delivery`
                        : `→ ${nextStatus}`}
                </button>
              )}
            </div>
            <section hidden={detailStep !== 'order'} aria-label="Historical order information" className="space-y-5">
            {/* Details */}
            {canEdit && editingDetails ? (
              <div className="space-y-3 bg-emerald-900/20 rounded-2xl p-4 border border-emerald-800/30">
                <p className="text-xs text-lime-300 font-semibold uppercase">Edit Details</p>
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <p className="text-[10px] text-lime-300 mb-0.5">Due Date</p>
                    <input type="date" value={editDetails.dueDate}
                      onChange={e => setEditDetails(f => ({ ...f, dueDate: e.target.value }))}
                      className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400"
                    />
                  </div>
                  <div>
                    <p className="text-[10px] text-lime-300 mb-0.5">Trial Date</p>
                    <input type="date" value={editDetails.trialDate}
                      onChange={e => setEditDetails(f => ({ ...f, trialDate: e.target.value }))}
                      className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400"
                    />
                  </div>
                </div>
                {Object.keys(editDetails.measurements).length > 0 && (
                  <div>
                    <p className="text-[10px] text-lime-300 mb-1.5">Measurements (inches)</p>
                    <div className="grid grid-cols-2 gap-2">
                      {Object.keys(editDetails.measurements).map(field => (
                        <div key={field}>
                          <p className="text-[9px] text-emerald-300 mb-0.5">{field}</p>
                          <input type="number"
                            value={editDetails.measurements[field] || ''}
                            onChange={e => setEditDetails(f => ({ ...f, measurements: { ...f.measurements, [field]: e.target.value } }))}
                            placeholder="—"
                            className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-1.5 text-sm focus:outline-none focus:border-lime-400"
                          />
                        </div>
                      ))}
                    </div>
                  </div>
                )}
                <div className="flex gap-2">
                  <button
                    onClick={async () => {
                      setSaving(true)
                      try {
                        if (await tryUpdateOrder({ dueDate: editDetails.dueDate, trialDate: editDetails.trialDate, measurements: editDetails.measurements })) setEditingDetails(false)
                      } finally {
                        setSaving(false)
                      }
                    }}
                    disabled={saving}
                    className="flex-1 bg-lime-400 text-white py-2.5 rounded-xl text-sm font-bold disabled:opacity-50"
                  >{saving ? 'Saving…' : '✓ Save'}</button>
                  <button onClick={() => setEditingDetails(false)} className="bg-gray-700 text-gray-300 px-4 rounded-xl text-sm">Cancel</button>
                </div>
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                {order.phone && <Detail label="Phone" value={order.phone} />}
                {order.dueDate && <Detail label="Due Date" value={new Date(order.dueDate).toLocaleDateString('en-IN')} />}
                {order.trialDate && <Detail label="Trial Date" value={new Date(order.trialDate).toLocaleDateString('en-IN')} />}
                {order.fabricName && <Detail label="Fabric" value={`${order.fabricName}${order.fabricMeters ? ` (${order.fabricMeters}m)` : ''}`} />}
              </div>
            )}

            {/* Garments with add-ons */}
            {order.garments?.length > 0 ? (
              <div>
                <p className="text-xs text-lime-300 font-semibold uppercase mb-2">Garments</p>
                <div className="space-y-1.5">
                  {order.garments.map((g: any) => (
                    <div key={g.type} className="space-y-2">
                      <div className="flex justify-between items-center bg-emerald-900/20 rounded-xl px-3 py-2">
                        <div>
                          <p className="text-sm text-white font-medium">{g.type}</p>
                          {g.addons?.length > 0 && <p className="text-xs text-lime-300">{g.addons.join(', ')}</p>}
                        </div>
                        {!hideMoney && <p className="text-sm font-bold text-emerald-100">₹{((parseFloat(g.serviceCharge) || 0) + (parseFloat(g.addonCharges) || 0)).toLocaleString('en-IN')}</p>}
                      </div>
                    {g.fabricName && (
                      <div className="mt-2 rounded-xl border border-emerald-800/30 bg-black/20 p-3">
                        <div className="flex items-center gap-3">
                          {g.fabricPhotoUrl && <a href={g.fabricPhotoUrl} target="_blank" rel="noreferrer"><img src={g.fabricPhotoUrl} alt={`${g.type} fabric`} className="h-14 w-14 rounded-lg object-cover" /></a>}
                          <div className="min-w-0">
                            <p className="text-xs font-bold text-lime-200">Fabric: {g.fabricName}</p>
                            {Number(g.fabricMeters) > 0 && <p className="text-[11px] text-emerald-200">{g.fabricMeters} m recorded</p>}
                            {g.fabricStockStatus === 'quantity_pending' && <p className="text-[11px] text-amber-300">Stock deduction pending; enter meters when verified.</p>}
                            {g.fabricStockStatus === 'deduction_failed' && <p className="text-[11px] text-red-300">Stock deduction failed; adjust FC stock manually.</p>}
                          </div>
                        </div>
                      </div>
                    )}
                    {g.measurements && Object.entries(g.measurements).some(([, value]:any) => value) && (
                      <div className="mt-2 rounded-xl border border-emerald-800/30 bg-black/20 p-3">
                        <p className="mb-2 text-[10px] font-bold uppercase text-emerald-200">{g.type} measurements</p>
                        <div className="grid grid-cols-3 gap-2">
                          {Object.entries(g.measurements).filter(([, value]:any) => value).map(([field, value]:any) => (
                            <div key={field} className="rounded-lg bg-emerald-950/50 p-2 text-center">
                              <p className="truncate text-[9px] text-lime-300">{field}</p>
                              <p className="text-xs font-bold text-white">{value}"</p>
                            </div>
                          ))}
                        </div>
                      </div>
                    )}
                    </div>
                  ))}
                </div>
              </div>
            ) : order.addons?.length > 0 && (
              <div>
                <p className="text-xs text-lime-300 font-semibold uppercase mb-1">Add-ons</p>
                <p className="text-sm text-white">{order.addons.join(', ')}</p>
              </div>
            )}

            {/* Measurements */}
            {(!order.garments?.some((garment: any) => Object.values(garment.measurements || {}).some(Boolean))) && order.measurements && Object.values(order.measurements).some((v: any) => v) && (
              <div>
                <p className="text-xs text-lime-300 font-semibold uppercase mb-2">Measurements</p>
                <div className="grid grid-cols-3 gap-2">
                  {Object.entries(order.measurements).filter(([, v]: any) => v).map(([k, v]: any) => (
                    <div key={k} className="bg-emerald-900/20 rounded-xl p-2 text-center border border-emerald-800/20">
                      <p className="text-[9px] text-lime-300 mb-0.5">{k}</p>
                      <p className="text-sm font-bold text-white">{v}"</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            </section>
            <section hidden={detailStep !== 'payment'} aria-label="Historical payment details" className="space-y-5">
            {/* Payment Breakdown */}
            {!hideMoney && <div className="bg-emerald-900/20 rounded-2xl p-4 border border-emerald-800/30 space-y-2">
              <p className="text-xs text-lime-300 font-semibold uppercase mb-2">Payment</p>
              {Number(order.discountTotal) > 0 && <><BillRow label="Subtotal before discounts" value={Number(order.subtotal)} /><BillRow label={`Discounts${order.discount?.offer?.code ? ` (${order.discount.offer.code})` : ''}`} value={-Number(order.discountTotal)} /></>}
              {order.garments?.length > 0 ? (
                order.garments.map((g: any) => (
                  <div key={g.type}>
                    <BillRow label={g.type} value={parseFloat(g.serviceCharge) || 0} />
                    {parseFloat(g.addonCharges) > 0 && <BillRow label={`  + ${g.addons?.join(', ')}`} value={parseFloat(g.addonCharges)} />}
                  </div>
                ))
              ) : (
                <>
                  <BillRow label="Service Charge" value={parseFloat(order.serviceCharge || 0)} />
                  {parseFloat(order.addonCharges) > 0 && <BillRow label="Add-ons" value={parseFloat(order.addonCharges)} />}
                </>
              )}
              {parseFloat(order.fabricRevenue) > 0 && <BillRow label={`Fabric (${order.fabricMeters}m)`} value={parseFloat(order.fabricRevenue)} />}
              {(order.items || []).map((item:any,index:number) => <BillRow key={`readymade-${index}`} label={`${item.itemName}${item.size ? ` (${item.size})` : ''} × ${item.qty}`} value={Number(item.price)*Number(item.qty)} />)}
              <div className="border-t border-emerald-800/30 pt-2">
                <BillRow label="Total Bill" value={parseFloat(order.totalBill || 0)} bold />
              </div>
              <BillRow label="Advance Paid" value={parseFloat(order.advancePaid || 0)} />
              <BillRow label="Balance Due" value={parseFloat(order.balanceDue || 0)} highlight={parseFloat(order.balanceDue) > 0} />
            </div>}

            {/* Collect payment */}
            {parseFloat(order.balanceDue) > 0 && order.status !== 'Delivered' && (
              <div>
                {!collectingPayment ? (
                  <button
                    onClick={() => setCollectingPayment(true)}
                    className="w-full py-3 bg-green-500/20 hover:bg-green-500/30 text-green-400 text-sm font-bold rounded-xl border border-green-700/30 transition"
                  >
                    💰 Collect Payment
                  </button>
                ) : (
                  <div className="space-y-3 bg-emerald-900/20 rounded-2xl p-4 border border-emerald-800/30">
                    <p className="text-xs text-lime-300 font-semibold uppercase">Collect Payment</p>
                    <input
                      type="number"
                      value={payAmt}
                      onChange={e => setPayAmt(e.target.value)}
                      placeholder="Amount received (₹)"
                      className="w-full bg-emerald-900/30 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400"
                      autoFocus
                    />
                    <div>
                      <p className="text-xs text-lime-300 mb-1.5">
                        Payment Screenshot
                        <span className={`ml-1 font-bold ${payProof ? 'text-green-400' : 'text-orange-400'}`}>
                          {payProof ? '✓ Uploaded' : '* Required'}
                        </span>
                      </p>
                      {payProof ? (
                        <div className="relative w-full h-32 rounded-xl overflow-hidden border border-emerald-700/30">
                          <img src={payProof as any} className="w-full h-full object-cover" alt="Payment proof" />
                          <button
                            onClick={() => setPayProof(null)}
                            className="absolute top-1.5 right-1.5 w-6 h-6 bg-black/70 rounded-full text-white text-xs flex items-center justify-center"
                          >×</button>
                        </div>
                      ) : (
                        <button
                          onClick={() => payProofRef.current?.click()}
                          disabled={payProofUploading}
                          className="w-full py-4 border-2 border-dashed border-emerald-700/50 rounded-xl text-lime-300 text-xs flex items-center justify-center gap-2 hover:border-lime-400 transition"
                        >
                          {payProofUploading ? '⏳ Uploading…' : '📱 Tap to upload UPI / payment screenshot'}
                        </button>
                      )}
                      <input
                        ref={payProofRef}
                        type="file"
                        accept="image/*"
                        className="hidden"
                        onChange={pickPayProof}
                      />
                    </div>
                    <div className="flex gap-2">
                      <button
                        onClick={collectPayment}
                        disabled={saving || !payProof || !parseFloat(payAmt)}
                        className="flex-1 bg-green-500 text-white py-2.5 rounded-xl text-sm font-bold disabled:opacity-40 transition"
                      >
                        {saving ? 'Saving…' : '✓ Confirm Payment'}
                      </button>
                      <button
                        onClick={() => { setCollectingPayment(false); setPayAmt(''); setPayProof(null) }}
                        className="bg-gray-700 text-gray-300 px-4 rounded-xl text-sm"
                      >✕</button>
                    </div>
                  </div>
                )}
              </div>
            )}

            {/* Payment proofs history */}
            {!hideMoney && order.paymentProofs?.length > 0 && (
              <div>
                <p className="text-xs text-lime-300 font-semibold uppercase mb-2">Payment Receipts</p>
                <div className="grid grid-cols-3 gap-2">
                  {order.paymentProofs.map((p: any, i: number) => (
                    <div key={i} className="relative">
                      <div className="aspect-square rounded-xl overflow-hidden border border-emerald-700/30">
                        <img src={p.proof} className="w-full h-full object-cover" alt={`Receipt ${i+1}`} />
                      </div>
                      <p className="text-[10px] text-lime-300 text-center mt-0.5">₹{p.amount?.toLocaleString('en-IN')}</p>
                    </div>
                  ))}
                </div>
              </div>
            )}

            </section>
            <section hidden={detailStep !== 'tailoring'} aria-label="Historical tailoring details" className="space-y-5">
            {tailoringRefreshError && <p role="alert" className="text-sm text-red-200">{tailoringRefreshError}</p>}
            {perJobWorkflow && <section className="space-y-3" aria-label="Historical tailoring jobs">{order.garments.map((job: import('@/lib/unified-checkout').CheckoutJob) => <div key={job.id}><h3 className="mb-2 font-bold text-violet-100">{job.type} × {job.quantity}</h3><TailoringJobProgress order={order} job={job} disabled={saving} onSaved={onTailoringSaved} /></div>)}</section>}
            {/* Trial Photos */}
            {(order.status !== 'Taken' || trialImages.length > 0) && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs text-lime-300 font-semibold uppercase">
                    Trial Photos
                    <span className={`ml-2 font-bold ${trialImages.length >= REQUIRED_PHOTOS ? 'text-green-400' : 'text-orange-400'}`}>
                      {trialImages.length}/{REQUIRED_PHOTOS}
                    </span>
                  </p>
                  {!['Trial', 'Ready', 'Delivered'].includes(order.status) && (
                    <button
                      onClick={() => trialInputRef.current?.click()}
                      disabled={saving || trialUploading || qcUploading}
                      className="text-xs text-lime-200 bg-lime-400/20 hover:bg-lime-400/30 px-3 py-1 rounded-xl border border-emerald-700/30 transition disabled:opacity-50 flex items-center gap-1"
                    >
                      {trialUploading ? '⏳' : '📸'} Add Photo
                    </button>
                  )}
                  <input ref={trialInputRef} type="file" accept="image/*" capture="environment" className="hidden" onChange={addTrialImage} />
                </div>
                {trialImages.length === 0 ? (
                  <button
                    onClick={() => trialInputRef.current?.click()}
                    disabled={saving || trialUploading || qcUploading || ['Trial', 'Ready', 'Delivered'].includes(order.status)}
                    className="w-full py-5 border-2 border-dashed border-emerald-700/50 rounded-2xl text-lime-300 text-sm flex flex-col items-center gap-2 hover:border-lime-400 transition disabled:opacity-40"
                  >
                    <span className="text-3xl">📸</span>
                    <span>Upload {REQUIRED_PHOTOS} trial fit photos — required before Trial</span>
                  </button>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {trialImages.map((img, i) => (
                      <div key={i} className="relative aspect-square rounded-xl overflow-hidden border border-emerald-700/30">
                        <img src={img} className="w-full h-full object-cover" alt={`Trial ${i + 1}`} />
                        {!['Trial', 'Ready', 'Delivered'].includes(order.status) && (
                          <button disabled={saving || trialUploading || qcUploading} onClick={() => removeTrialImage(i)} className="absolute top-1 right-1 w-5 h-5 bg-black/70 rounded-full text-white text-xs flex items-center justify-center leading-none">×</button>
                        )}
                      </div>
                    ))}
                    {!['Trial', 'Ready', 'Delivered'].includes(order.status) && trialImages.length < 5 && (
                      <button onClick={() => trialInputRef.current?.click()} className="aspect-square rounded-xl border-2 border-dashed border-emerald-700/40 text-emerald-300 flex items-center justify-center text-2xl hover:border-lime-400 transition">+</button>
                    )}
                  </div>
                )}
                {trialImages.length > 0 && trialImages.length < REQUIRED_PHOTOS && !['Trial', 'Ready', 'Delivered'].includes(order.status) && (
                  <p className="text-xs text-orange-400 mt-2">⚠️ Need {REQUIRED_PHOTOS - trialImages.length} more photo{REQUIRED_PHOTOS - trialImages.length > 1 ? 's' : ''} to mark as Trial</p>
                )}
                {trialImages.length >= REQUIRED_PHOTOS && !['Trial', 'Ready', 'Delivered'].includes(order.status) && (
                  <p className="text-xs text-green-400 mt-2">✓ Trial photos ready — you can mark as Trial</p>
                )}
                {nextStatus === 'Trial' && (
                  <div className="mt-3 flex justify-end">
                    <button
                      type="button"
                      onClick={() => void advanceStatus()}
                      disabled={perJobWorkflow || saving || trialUploading || trialImages.length < REQUIRED_PHOTOS}
                      className="min-h-12 rounded-lg bg-lime-400 px-5 text-base font-bold text-emerald-950 disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      {saving ? 'Saving…' : 'Ready for trial'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {/* Quality Check Photos */}
            {(order.status === 'Ready' || order.status === 'Delivered' || qcImages.length > 0) && (
              <div>
                <div className="flex items-center justify-between mb-2">
                  <p className="text-xs text-lime-300 font-semibold uppercase">
                    Quality Check Photos
                    <span className={`ml-2 font-bold ${qcImages.length >= REQUIRED_PHOTOS ? 'text-green-400' : 'text-orange-400'}`}>
                      {qcImages.length}/{REQUIRED_PHOTOS}
                    </span>
                  </p>
                  {order.status !== 'Delivered' && (
                    <button
                      onClick={() => qcInputRef.current?.click()}
                      disabled={saving || qcUploading || trialUploading}
                      className="text-xs text-lime-200 bg-lime-400/20 hover:bg-lime-400/30 px-3 py-1 rounded-xl border border-emerald-700/30 transition disabled:opacity-50 flex items-center gap-1"
                    >
                      {qcUploading ? '⏳' : '📸'} Add Photo
                    </button>
                  )}
                  <input
                    ref={qcInputRef}
                    type="file"
                    accept="image/*"
                    capture="environment"
                    className="hidden"
                    onChange={addQcImage}
                  />
                </div>
                {qcImages.length === 0 ? (
                  <button
                    onClick={() => qcInputRef.current?.click()}
                    disabled={saving || qcUploading || trialUploading}
                    className="w-full py-6 border-2 border-dashed border-emerald-700/50 rounded-2xl text-lime-300 text-sm flex flex-col items-center gap-2 hover:border-lime-400 transition"
                  >
                    <span className="text-3xl">📸</span>
                    <span>Upload {REQUIRED_PHOTOS} quality check photos to enable delivery</span>
                  </button>
                ) : (
                  <div className="grid grid-cols-3 gap-2">
                    {qcImages.map((img, i) => (
                      <div key={i} className="relative aspect-square rounded-xl overflow-hidden border border-emerald-700/30">
                        <img src={img} className="w-full h-full object-cover" alt={`QC ${i + 1}`} />
                        {order.status !== 'Delivered' && (
                          <button
                            onClick={() => removeQcImage(i)}
                            disabled={saving || qcUploading || trialUploading}
                            className="absolute top-1 right-1 w-5 h-5 bg-black/70 rounded-full text-white text-xs flex items-center justify-center leading-none"
                          >×</button>
                        )}
                      </div>
                    ))}
                    {order.status !== 'Delivered' && qcImages.length < 5 && (
                      <button
                        onClick={() => qcInputRef.current?.click()}
                        className="aspect-square rounded-xl border-2 border-dashed border-emerald-700/40 text-emerald-300 flex items-center justify-center text-2xl hover:border-lime-400 transition"
                      >+</button>
                    )}
                  </div>
                )}
                {qcImages.length > 0 && qcImages.length < REQUIRED_PHOTOS && order.status !== 'Delivered' && (
                  <p className="text-xs text-orange-400 mt-2">⚠️ Need {REQUIRED_PHOTOS - qcImages.length} more photo{REQUIRED_PHOTOS - qcImages.length > 1 ? 's' : ''} to mark as Delivered</p>
                )}
                {qcImages.length >= REQUIRED_PHOTOS && order.status !== 'Delivered' && (
                  <p className="text-xs text-green-400 mt-2">✓ Quality check complete — ready to deliver</p>
                )}
              </div>
            )}

            {/* Tailor Assignment */}
            <div className="bg-emerald-900/20 rounded-2xl p-4 border border-emerald-800/30">
              <div className="flex justify-between items-center mb-1">
                <p className="text-xs text-lime-300 font-semibold uppercase">✂️ Tailor</p>
                <button
                  onClick={() => { if (canEdit) setEditingTailor(e => !e) }}
                  hidden={!canEdit || perJobWorkflow}
                  className="text-xs text-lime-300 hover:text-emerald-100"
                >{editingTailor ? 'Cancel' : order.tailorName ? '✏️ Edit' : '+ Assign'}</button>
              </div>
              {editingTailor ? (
                <div className="flex gap-2 mt-2">
                  <select
                    aria-label="Order tailor"
                    value={tailorList?.tailors.includes(tailorText) ? tailorText : ''}
                    onChange={e => setTailorText(e.target.value)}
                    className="flex-1 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400"
                    autoFocus
                  >
                    <option value="" disabled>{tailorList ? 'Choose tailor' : 'Loading tailors…'}</option>
                    {tailorList?.tailors.map(name => <option key={name} value={name}>{name}</option>)}
                  </select>
                  <button
                    onClick={async () => {
                      setSaving(true)
                      try { if (await tryUpdateOrder({ tailorName: tailorText.trim() })) setEditingTailor(false) }
                      finally { setSaving(false) }
                    }}
                    disabled={saving || !tailorList?.tailors.includes(tailorText)}
                    className="bg-lime-400 text-white px-3 py-2 rounded-xl text-sm font-bold disabled:opacity-50"
                  >Save</button>
                </div>
              ) : (
                <p className="text-sm text-white">{order.tailorName || <span className="text-emerald-400 italic">Not assigned</span>}</p>
              )}
            </div>

            {/* Notes / Alterations Log */}
            <div className="bg-emerald-900/20 rounded-2xl p-4 border border-emerald-800/30">
              <div className="flex justify-between items-center mb-1">
                <p className="text-xs text-lime-300 font-semibold uppercase">📝 Notes & Alterations</p>
                <button
                  onClick={() => { if (canEdit) setEditingNotes(e => !e) }}
                  hidden={!canEdit}
                  className="text-xs text-lime-300 hover:text-emerald-100"
                >{editingNotes ? 'Cancel' : notesText ? '✏️ Edit' : '+ Add'}</button>
              </div>
              {editingNotes ? (
                <div className="mt-2 space-y-2">
                  <textarea
                    value={notesText}
                    onChange={e => setNotesText(e.target.value)}
                    placeholder="Alterations, special instructions, customer requests..."
                    rows={3}
                    className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2 text-sm focus:outline-none focus:border-lime-400 resize-none"
                    autoFocus
                  />
                  <button
                    onClick={async () => {
                      setSaving(true)
                      try { if (await tryUpdateOrder({ notes: notesText.trim() })) setEditingNotes(false) }
                      finally { setSaving(false) }
                    }}
                    disabled={saving}
                    className="bg-lime-400 text-white px-4 py-2 rounded-xl text-sm font-bold disabled:opacity-50 w-full"
                  >Save Notes</button>
                </div>
              ) : (
                <p className="text-sm text-emerald-100 whitespace-pre-wrap">
                  {notesText || <span className="text-emerald-400 italic">No notes yet</span>}
                </p>
              )}
            </div>

            {/* Created */}
            {order.createdAt && (
              <p className="text-xs text-emerald-400 text-center">
                Created by {order.createdBy} • {new Date(order.createdAt).toLocaleDateString('en-IN')}
              </p>
            )}
            </section>
          </div>
        </div>
        {!hideMoney && <footer className="shrink-0 border-t px-4 pt-2 pb-[calc(.5rem+env(safe-area-inset-bottom))]">
          <p className="text-sm">Total <strong>{money(total)}</strong> · Balance <strong>{money(Math.max(0, total - paid))}</strong></p>
        </footer>}
      </div>

      {/* Trial date picker overlay */}
      {showTrialDatePicker && (
        <div className="fixed inset-0 z-60 bg-black/70 flex items-center justify-center px-6">
          <div className="bg-gray-900 border border-emerald-700/50 rounded-3xl p-6 w-full max-w-sm">
            <p className="text-white font-bold text-base mb-1">Set Trial Date</p>
            <p className="text-lime-300 text-xs mb-4">When is the trial for this order?</p>
            <input
              type="date"
              value={trialDateInput}
              onChange={e => setTrialDateInput(e.target.value)}
              className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400 mb-4"
            />
            <div className="flex gap-2">
              <button
                onClick={confirmTrialDate}
                disabled={saving || !trialDateInput}
                className="flex-1 bg-lime-400 text-white py-2.5 rounded-xl text-sm font-bold disabled:opacity-40"
              >
                {saving ? 'Saving…' : '✓ Confirm — Mark as Trial'}
              </button>
              <button
                onClick={() => setShowTrialDatePicker(false)}
                className="bg-gray-700 text-gray-300 px-4 py-2.5 rounded-xl text-sm"
              >✕</button>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

function Detail({ label, value }: any) {
  return (
    <div>
      <p className="text-xs text-lime-300">{label}</p>
      <p className="text-sm text-white font-medium">{value}</p>
    </div>
  )
}

function BillRow({ label, value, bold, highlight }: any) {
  return (
    <div className="flex justify-between items-center">
      <span className={`text-xs ${bold ? 'text-white font-bold' : 'text-lime-300'}`}>{label}</span>
      <span className={`text-sm font-bold ${highlight ? 'text-orange-400' : bold ? 'text-white' : 'text-emerald-100'}`}>
        ₹{value.toLocaleString('en-IN')}
      </span>
    </div>
  )
}

const ITEM_CATEGORIES = ['Saree', 'Suit', 'Lehenga', 'Kurti', 'Dress', 'Jacket', 'Other']

function ProductThumbnail({ item, size = 'h-12 w-12' }: any) {
  const [failedSrc, setFailedSrc] = useState('')
  return (
    <span className={`flex ${size} shrink-0 items-center justify-center overflow-hidden rounded-lg border border-emerald-800 bg-black/30 text-emerald-400`}>
      {item?.imageUrl && failedSrc !== item.imageUrl
        ? <img src={item.imageUrl} alt={item.name || item.itemName || 'Product'} loading="lazy" className="h-full w-full object-contain" onError={() => setFailedSrc(item.imageUrl)} />
        : <ImageIcon className="h-5 w-5" />}
    </span>
  )
}

function SaleProductPicker({ items, value, onChange }: any) {
  const [open, setOpen] = useState(false)
  const [search, setSearch] = useState('')
  const containerRef = useRef<HTMLDivElement>(null)
  const selected = items.find((item: any) => item.stockId === value)
  const matches = items.filter((item: any) => `${item.name} ${item.sku || ''}`.toLowerCase().includes(search.toLowerCase()))
  useEffect(() => {
    const outside = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) setOpen(false)
    }
    document.addEventListener('pointerdown', outside)
    return () => document.removeEventListener('pointerdown', outside)
  }, [])
  return (
    <div ref={containerRef} className="relative min-w-0 flex-1">
      <button type="button" aria-label="Choose sale product" aria-expanded={open} onClick={() => setOpen(previous => !previous)} className="flex min-h-24 w-full items-center gap-3 rounded-lg border border-emerald-700 bg-emerald-950/60 p-3 text-left">
        <ProductThumbnail item={selected} size="h-20 w-20" />
        <span className="min-w-0 flex-1"><span className="block break-words text-base font-semibold text-white">{selected?.name || 'Choose product'}</span>{selected && <span className="mt-1 block text-base font-bold text-lime-300">₹{Number(selected.sellingPrice || 0).toLocaleString('en-IN')}</span>}</span>
        <ChevronDown className="h-5 w-5 shrink-0 text-emerald-200" />
      </button>
      {open && (
        <div role="dialog" aria-modal="true" aria-label="Choose product" className="fixed inset-0 z-[70] flex flex-col bg-gray-900 p-3 pt-[max(0.75rem,env(safe-area-inset-top))] shadow-xl sm:absolute sm:inset-auto sm:left-0 sm:right-0 sm:mt-1 sm:max-h-[70vh] sm:rounded-lg sm:border sm:border-emerald-700">
          <div className="mb-3 flex items-center justify-between gap-3">
            <h3 className="text-lg font-bold text-white">Choose product</h3>
            <button type="button" aria-label="Close product picker" onClick={() => setOpen(false)} className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-emerald-950 text-emerald-200"><X className="h-6 w-6" /></button>
          </div>
          <input aria-label="Search sale products" value={search} onChange={event => setSearch(event.target.value)} onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }} placeholder="Search product or SKU" className="mb-3 min-h-12 w-full shrink-0 rounded-lg border border-emerald-800 bg-black px-3 text-base text-white" />
          <div className="grid min-h-0 flex-1 grid-cols-2 content-start gap-3 overflow-y-auto pb-[max(1rem,env(safe-area-inset-bottom))] sm:max-h-80 sm:grid-cols-1" role="group" aria-label="Product choices">
            {matches.map((item: any) => (
              <button key={item.stockId} type="button" style={{ transform: 'none' }} onClick={() => { onChange(item.stockId); setOpen(false); setSearch('') }} className="flex w-full min-w-0 flex-col items-start gap-2 rounded-lg border border-emerald-800 bg-emerald-950/30 p-2 text-left hover:bg-emerald-900/40 sm:flex-row sm:items-center">
                <ProductThumbnail item={item} size="aspect-[4/5] w-full sm:aspect-square sm:h-20 sm:w-20" />
                <span className="min-w-0 w-full flex-1"><span className="block break-words text-sm font-semibold leading-5 text-white sm:text-base">{item.name}</span><span className="mt-1 block break-all text-xs text-emerald-200">{item.sku || ''}</span><span className="mt-2 block text-base font-bold text-lime-300">₹{Number(item.sellingPrice || 0).toLocaleString('en-IN')}</span>{item.stockLabel && <span className="mt-0.5 block text-xs font-semibold text-emerald-200">{item.stockLabel}</span>}</span>
              </button>
            ))}
            {!matches.length && <p className="col-span-2 p-3 text-base text-emerald-300 sm:col-span-1">No matching products</p>}
          </div>
        </div>
      )}
    </div>
  )
}

function ReadymadeBillEditor({ order, onClose, onSave }: any) {
  const [draft, setDraft] = useState({ orderDate: orderBusinessDate(order), customerName: order.customerName || '', customerId: order.customerId || null, phone: order.phone || order.customerPhone || '', email: order.email || '', address: order.address || '', notes: order.notes || '', paymentMode: order.paymentMode || 'Cash', totalBill: order.totalBill ?? order.totalAmount ?? 0, advancePaid: order.advancePaid ?? order.paidAmount ?? 0, items: order.items || [] })
  const [step, setStep] = useState<'customer' | 'products' | 'payment'>('customer')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fieldClass = 'mt-1 w-full min-w-0 rounded-lg border border-emerald-700 bg-gray-950 p-3 text-sm text-white'
  return <div role="dialog" aria-modal="true" aria-label="Edit readymade bill" className="fixed inset-0 z-[60] overflow-y-auto bg-black/85 p-2 sm:p-4"><form noValidate className="historical-readymade-editor mx-auto max-w-lg rounded-2xl p-3 sm:p-5" onSubmit={async event => {
    event.preventDefault()
    const invalid = Array.from(event.currentTarget.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')).find(input => !input.checkValidity())
    if (invalid) {
      const section = invalid.closest<HTMLElement>('[data-edit-step]')?.dataset.editStep
      if (section === 'customer' || section === 'products' || section === 'payment') setStep(section)
      requestAnimationFrame(() => invalid.reportValidity())
      return
    }
    setBusy(true); setError(''); try { validateOrderDate(draft.orderDate); await onSave(draft) } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) }
  }}>
    <div className="flex items-center justify-between gap-2"><h2 className="text-lg font-bold">Edit {order.orderNumber}</h2><button aria-label="Close bill editor" title="Close" type="button" disabled={busy} onClick={onClose} className="min-h-11 min-w-11 rounded-xl border border-emerald-200 bg-white p-2"><X className="mx-auto h-5 w-5" /></button></div>
    <nav aria-label="Edit bill sections" className="historical-order-nav my-3 grid grid-cols-3 gap-2">{(['customer', 'products', 'payment'] as const).map(item => <button key={item} type="button" aria-current={step === item ? 'step' : undefined} onClick={() => setStep(item)}>{item === 'customer' ? 'Customer' : item === 'products' ? 'Products' : 'Payment'}</button>)}</nav>
    <fieldset disabled={busy} className="historical-readymade-editor-content space-y-3">
      {Number(order.discountTotal) > 0 && <p className="text-xs text-amber-200">Discounted prices/items are locked. Cancel and recreate to reprice; customer details, notes and payments remain editable.</p>}
      <div data-edit-step="customer" hidden={step !== 'customer'} className="space-y-3">
      <label className="block text-xs text-emerald-200">Business / order date<input aria-label="Bill order date" type="date" required value={draft.orderDate} onChange={event => setDraft(previous => ({ ...previous, orderDate: event.target.value }))} className={fieldClass} /></label>
      {(['customerName','phone','email','address'] as const).map(field => <label key={field} className="block text-xs text-emerald-200">{({ customerName: 'Customer', phone: 'Phone', email: 'Email', address: 'Address' })[field]}<input aria-label={`Bill ${field}`} value={String(draft[field] || '')} onChange={event => setDraft(previous => ({ ...previous, [field]: event.target.value, ...(field === 'customerName' ? { customerId: null } : {}) }))} required={field === 'customerName'} className={fieldClass} /></label>)}
      </div>
      <div data-edit-step="products" hidden={step !== 'products'} className="space-y-3">
      {draft.items.map((item: any, index: number) => <div key={index} className="grid grid-cols-[1fr_7rem] gap-2 border-t border-gray-700 pt-3">
        <label className="min-w-0 text-xs text-emerald-200">Item<input disabled={Number(order.discountTotal) > 0} aria-label={`Bill item ${index + 1}`} value={item.itemName} required onChange={event => setDraft(previous => ({ ...previous, items: previous.items.map((entry: any, itemIndex: number) => itemIndex === index ? { ...entry, itemName: event.target.value } : entry) }))} className={fieldClass} /></label>
        <label className="text-xs text-emerald-200">Price<input disabled={Number(order.discountTotal) > 0} aria-label={`Bill price ${index + 1}`} type="number" min="0" step="0.01" value={item.price} onChange={event => setDraft(previous => { const items = previous.items.map((entry: any, itemIndex: number) => itemIndex === index ? { ...entry, price: Number(event.target.value) } : entry); return { ...previous, items, totalBill: items.reduce((sum: number, entry: any) => sum + Number(entry.price) * Number(entry.qty), 0) } })} className={fieldClass} /></label>
        <p className="col-span-2 break-all text-xs text-gray-400">{item.size || 'One size'} · {item.qty} · {(item.barcodes || []).join(', ')}</p>
      </div>)}
      </div>
      <div data-edit-step="payment" hidden={step !== 'payment'} className="space-y-3">
      <div className="grid grid-cols-2 gap-3">{(['totalBill','advancePaid'] as const).map(field => <label key={field} className="text-xs text-emerald-200">{field === 'totalBill' ? 'Total bill' : 'Amount paid'}<input disabled={field === 'totalBill' && Number(order.discountTotal) > 0} aria-label={`Bill ${field}`} type="number" min="0" step="0.01" value={draft[field]} onChange={event => setDraft(previous => ({ ...previous, [field]: Number(event.target.value) }))} className={fieldClass} /></label>)}</div>
      <label className="block text-xs text-emerald-200">Payment method<select aria-label="Bill payment method" value={draft.paymentMode} onChange={event => setDraft(previous => ({ ...previous, paymentMode: event.target.value }))} className={fieldClass}>{Array.from(new Set([draft.paymentMode,'Cash','UPI','Card','Bank Transfer','Mixed'])).map(mode => <option key={mode}>{mode}</option>)}</select></label>
      <label className="block text-xs text-emerald-200">Notes<textarea aria-label="Bill notes" value={draft.notes} onChange={event => setDraft(previous => ({ ...previous, notes: event.target.value }))} className={fieldClass} /></label>
      </div>
    </fieldset>
    {error && <p role="alert" className="mt-3 text-sm text-red-800">{error}</p>}
    <button type="submit" disabled={busy} className="mt-3 w-full rounded-lg bg-lime-400 p-3 font-bold text-emerald-950 disabled:opacity-50">{busy ? 'Saving...' : 'Save bill changes'}</button>
  </form></div>
}

function ReadymadeView({ stock, fcFabrics = [], onlineOutfits = [], customers = [], orders, onAddStockItem, onUpdateStockItem, onAddOrder, showSaleForm, setShowSaleForm, storeId = 'fc', canEdit = false, canManualDiscount = false, manualDiscountLimit = null, onEditOrder, onCombine, onCancelOrder }: any) {
  const [viewBill, setViewBill] = useState<OfflineBill | null>(null)
  const [billLoading, setBillLoading] = useState(false)
  const [billError, setBillError] = useState('')
  const openBill = async (id: string) => {
    setBillLoading(true)
    setBillError('')
    try {
      const response = await fetch(`/api/fc/readymade?orderId=${encodeURIComponent(id)}`, { credentials: 'include', cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load bill')
      setViewBill(result.order)
    } catch (failure) {
      setBillError((failure as Error).message || 'Could not load bill')
    } finally {
      setBillLoading(false)
    }
  }
  const [cancellingBill,setCancellingBill] = useState<any>(null)
  const [editingBill, setEditingBill] = useState<any>(null)
  const [tab, setTab] = useState('stock')
  const [stockSearch, setStockSearch] = useState('')
  const saleLineLabel = (item: any) => {
    if (item.itemName && !['null', 'undefined'].includes(item.itemName)) return billItemLabel(item)
    const product = item.stockId?.startsWith('online_outfit:')
      ? onlineOutfits.find((entry: any) => entry.id === item.stockId.slice(14))
      : fcFabrics.find((entry: any) => entry.id === item.stockId?.slice(7) || entry.sourceFabricId === item.productId)
    return billItemLabel({ ...item, itemName: product?.name })
  }
  const visibleOnlineOutfits = onlineOutfits.filter((item: any) => `${item.name} ${item.sku || ''}`.toLowerCase().includes(stockSearch.trim().toLowerCase()))
  const [showAddStock, setShowAddStock] = useState(false)
  const [stockForm, setStockForm] = useState({ itemName: '', category: 'Saree', quantity: '', sellingPrice: '', costPrice: '' })
  const [stockSaving, setStockSaving] = useState(false)
  const [editingStock, setEditingStock] = useState<any>(null)

  const [saleSaving, setSaleSaving] = useState(false)
  const [saleCustomer, setSaleCustomer] = useState({ name: '', phone: '', customerId: '' })
  const [custSuggestions, setCustSuggestions] = useState<any[]>([])
  const [salePayment, setSalePayment] = useState({ paymentMode: 'Cash', advance: '' })
  const [saleDiscount, setSaleDiscount] = useState<CheckoutDiscount>({ selection: {}, quote: null, context: '' })
  const [saleItems, setSaleItems] = useState<any[]>([{ stockId: '', qty: '1', size: '', barcodes: [] }])
  // Scans run back to back, faster than re-renders; this ref is the live set of barcodes already in the bill.
  const billBarcodesRef = useRef(new Set<string>())
  const lastScanErrorRef = useRef('')
  billBarcodesRef.current = new Set(saleItems.flatMap((line: any) => line.barcodes || []))

  const [showSaleScanner, setShowSaleScanner] = useState(false)
  const [scanFeedback, setScanFeedback] = useState<any>(null)
  const saleIdRef = useRef<string | null>(null)
  const [saleError, setSaleError] = useState('')

  const handleSaleScan = async (scannedText: string) => {
    try {
      const response = await fetch(`/api/barcode/lookup?barcode=${encodeURIComponent(scannedText)}&storeId=${storeId}`, { credentials: 'include', cache: 'no-store' })
      const result = await response.json()
      const unit = result.kind === 'physical_unit' ? result.unit : null
      const sharedReadymade = result.stockSource === 'shared_readymade'
      const sharedItem = onlineOutfits.find((outfit: any) => outfit.id === unit?.product_id)
      const branchItem = fcFabrics.find((stockItem: any) => stockItem.id === unit?.product_id || stockItem.sourceFabricId === unit?.product_id)
      const item = sharedReadymade ? sharedItem : branchItem
      const isFabricRoll = unit?.unit_type === 'fabric_roll' || unit?.unit_type === 'fabric_cut'
      const stockSize = unit?.size || (sharedReadymade && Number(item?.stockBreakdown?.quantity) > 0 ? 'quantity' : '')
      const hasQuantityStock = !sharedReadymade && Number(item?.quantity) > 0
      const atThisStore = unit?.location_type === storeId
      if (!response.ok || !unit || !item || !['outfit', 'accessory', 'other', 'fabric_roll', 'fabric_cut'].includes(unit.unit_type)
        || !atThisStore || (!isFabricRoll && !stockSize && !hasQuantityStock)
        || !['available', 'back_room', 'on_rack'].includes(unit.status)) {
        const message = !response.ok ? result.error : !unit ? 'Product code found. Scan a physical piece label.' : !atThisStore ? `Wrong location: ${unit.location_name || unit.location_type}. Transfer and receive it at ${storeId.toUpperCase()} first.` : !['available', 'back_room', 'on_rack'].includes(unit.status) ? `Cannot sell: ${unit.status}` : 'Product link or size is missing. Reconcile this label.'
        lastScanErrorRef.current = `${unit?.item_name || scannedText}: ${message}`
        setScanFeedback({ status: 'not_found', text: message })
        setSaleError(message)
        setTimeout(() => setScanFeedback(null), 4000)
        return false
      }
      if (billBarcodesRef.current.has(unit.barcode)) {
        setScanFeedback({ status: 'not_found', text: 'Already in this bill' })
        setTimeout(() => setScanFeedback(null), 2000)
        return false
      }
      if (!(parseFloat(item.sellingPrice || item.price) > 0)) {
        const message = `${item.name} has no selling price. Add it in Stock (Edit item), then scan again.`
        lastScanErrorRef.current = message
        setScanFeedback({ status: 'not_found', text: message })
        setSaleError(message)
        setTimeout(() => setScanFeedback(null), 4000)
        return false
      }
      billBarcodesRef.current.add(unit.barcode)
      setSaleError('')
      const stockId = sharedReadymade ? `online_outfit:${item.id}` : `fc_fab:${item.id}`
      if (isFabricRoll) {
        setSaleItems(previous => {
          if (previous.some(line => line.barcodes?.includes(unit.barcode))) return previous
          const draft=previous.find(line=>line.stockId===stockId && !line.barcodes?.length)
          const quantity=Math.min(Number(draft?.qty || 2.5),Number(unit.current_quantity))
          return [...previous.filter(line=>line.stockId && line!==draft),{stockId,qty:String(quantity),size:'',unitType:'fabric_roll',barcodes:[unit.barcode]}]
        })
        setScanFeedback({ status: 'found', itemName: item.name, location: unit.location_name })
        setTimeout(() => setScanFeedback(null), 1500)
        return true
      }
      setSaleItems((previous: any[]) => {
        if (previous.some(line => line.barcodes?.includes(unit.barcode))) return previous
        const index = previous.findIndex(line => line.stockId === stockId && (line.size === stockSize || !line.size && !line.barcodes?.length))
        if (index < 0) return [...previous.filter(line => line.stockId), { stockId, qty: '1', size: stockSize, unitType: unit.unit_type, barcodes: [unit.barcode] }]
        return previous.map((line, lineIndex) => {
          if (lineIndex !== index) return line
          const barcodes = [...(line.barcodes || []), unit.barcode]
          return { ...line, size: stockSize, qty: String(barcodes.length), unitType: unit.unit_type, barcodes }
        })
      })
      setScanFeedback({ status: 'found', itemName: item.name, location: unit.location_name })
      setTimeout(() => setScanFeedback(null), 1500)
      return true
    } catch (failure) {
      const message = (failure as Error).message || 'Barcode lookup failed'
      lastScanErrorRef.current = message
      setSaleError(message)
      setScanFeedback({ status: 'not_found', text: message })
      setTimeout(() => setScanFeedback(null), 2000)
      return false
    }
  }

  const handoffLoaded = useRef(false)
  useEffect(() => {
    const handoff = readSaleHandoff(localStorage)
    // Shared readymades load after the store's own items; wait for them so shared pieces in the cart are recognised.
    if (!handoff || handoffLoaded.current || handoff.storeId!==storeId || !onlineOutfits.length) return
    handoffLoaded.current = true
    void (async () => {
      const failed: string[] = []
      for (const barcode of handoff.barcodes) {
        lastScanErrorRef.current = ''
        if (!billBarcodesRef.current.has(barcode) && !await handleSaleScan(barcode)) failed.push(lastScanErrorRef.current || barcode)
      }
      localStorage.removeItem(SALE_HANDOFF_KEY)
      if (failed.length) setSaleError(`Not added (${failed.length}): ${failed.join(' · ')}`)
    })()
  }, [storeId,onlineOutfits,fcFabrics])

  const pricedSaleItems = useMemo(() => saleItems.map((si: any) => {
    let item, price
    if (si.stockId?.startsWith('online_outfit:')) {
      item = onlineOutfits.find((f: any) => f.id === si.stockId.replace('online_outfit:', ''))
      price = parseFloat(item?.sellingPrice || item?.price) || 0
    } else if (si.stockId?.startsWith('fc_fab:')) {
      item = fcFabrics.find((f: any) => f.id === si.stockId.replace('fc_fab:', ''))
      price = parseFloat(item?.sellingPrice) || 0
    } else {
      item = stock.find((i: any) => i.id === si.stockId)
      price = parseFloat(item?.sellingPrice) || 0
    }
    return { ...si, itemName: item?.itemName || item?.name || '', qty: Number(si.qty) || 0, price }
  }), [saleItems, stock, fcFabrics, onlineOutfits])
  const saleTotal = pricedSaleItems.reduce((sum, item) => sum + item.price * item.qty, 0)
  const discountCart: DiscountCart = {
    storeId, phone: saleCustomer.phone, totalBill: saleTotal,
    items: pricedSaleItems.filter(item => item.stockId && item.qty > 0).map(item => ({ qty: item.qty, price: item.price, unitType: item.unitType, stockId: item.stockId })),
  }
  const discountReady = saleDiscount.context === JSON.stringify(discountCart) && saleDiscount.quote !== null
  const netSaleTotal = discountReady ? saleDiscount.quote!.total : saleTotal

  const handleSaveStock = async () => {
    if (!stockForm.itemName.trim() || !stockForm.quantity) return
    setStockSaving(true)
    try {
      await onAddStockItem({
        itemName: stockForm.itemName.trim(),
        category: stockForm.category,
        quantity: parseInt(stockForm.quantity) || 0,
        sellingPrice: parseFloat(stockForm.sellingPrice) || 0,
        costPrice: parseFloat(stockForm.costPrice) || 0,
      })
      setStockForm({ itemName: '', category: 'Saree', quantity: '', sellingPrice: '', costPrice: '' })
      setShowAddStock(false)
    } finally { setStockSaving(false) }
  }

  const handleSale = async () => {
    if (hasDiscount(saleDiscount.selection) && !discountReady) { setSaleError('Wait for a valid discount quote or remove the discount before checkout.'); return }
    if (!saleCustomer.name.trim()) return alert('Enter customer name')
    const validItems = saleItems.filter((si: any) => si.stockId && Number(si.qty) > 0)
    if (validItems.length === 0) return alert('Select at least one item')
    const incompleteItems = validItems.filter((item: any) => item.unitType === 'fabric_roll' ? item.barcodes?.length !== 1 : item.barcodes?.length !== Number(item.qty))
    if (incompleteItems.length > 0) {
      const details = incompleteItems.map((item: any) => {
        const scanned = item.barcodes?.length || 0
        const required = item.unitType === 'fabric_roll' ? 1 : Number(item.qty)
        const itemName = item.stockId.startsWith('online_outfit:')
          ? onlineOutfits.find((outfit: any) => outfit.id === item.stockId.replace('online_outfit:', ''))?.name
          : item.stockId.startsWith('fc_fab:')
            ? fcFabrics.find((fabric: any) => fabric.id === item.stockId.replace('fc_fab:', ''))?.name
            : stock.find((stockItem: any) => stockItem.id === item.stockId)?.itemName
        return `${itemName || 'Item'}: ${scanned} of ${required} barcode${required === 1 ? '' : 's'}`
      }).join('; ')
      setSaleError(`Sale not recorded. Scan one registered barcode per piece, or one barcode per fabric roll. ${details}. Select “Batch Scan” and scan stock registered at ${storeId === 'br' ? 'Poshakh BR' : 'Poshakh FC'}.`)
      return
    }
    const missingSizes = validItems.filter((si: any) => {
      if (!si.stockId?.startsWith('online_outfit:')) return false
      const outfit = onlineOutfits.find((f: any) => f.id === si.stockId.replace('online_outfit:', ''))
      const hasSizes = Object.values(outfit?.atStore || {}).some((v: any) => parseInt(v) > 0)
      return hasSizes && !si.size
    })
    if (missingSizes.length > 0) return alert('Please select a size for each outfit')
    const unpriced = validItems.filter((si: any) => {
      const item = si.stockId?.startsWith('online_outfit:')
        ? onlineOutfits.find((f: any) => f.id === si.stockId.replace('online_outfit:', ''))
        : si.stockId?.startsWith('fc_fab:')
          ? fcFabrics.find((f: any) => f.id === si.stockId.replace('fc_fab:', ''))
          : stock.find((i: any) => i.id === si.stockId)
      return !(parseFloat(item?.sellingPrice || item?.price) > 0)
    })
    if (unpriced.length > 0) {
      setSaleError('Sale not recorded. Some items have no selling price. Ask an admin to set the selling price in Stock first.')
      return
    }
    setSaleSaving(true)
    setSaleError('')
    try {
      const advance = salePayment.advance.trim() === '' ? netSaleTotal : Number(salePayment.advance)
      if (!Number.isFinite(advance) || advance < 0 || advance > netSaleTotal) throw new Error('Payment must be between zero and the discounted total')
      const paidAmt = advance
      const items = pricedSaleItems.filter(item => item.stockId && item.qty > 0)
      if (!saleIdRef.current) saleIdRef.current = createUuid()
      const savedBill = await onAddOrder({
        orderId: saleIdRef.current,
        storeId,
        customerName: saleCustomer.name.trim(),
        phone: saleCustomer.phone.trim(),
        ...(saleCustomer.customerId ? { customerId: saleCustomer.customerId } : {}),
        items,
        ...(hasDiscount(saleDiscount.selection) ? { discountSelection: { ...saleDiscount.selection, expectedTotal: netSaleTotal } } : {}),
        totalAmount: netSaleTotal,
        paidAmount: paidAmt,
        balanceAmount: Math.max(0, netSaleTotal - paidAmt),
        paymentMode: salePayment.paymentMode,
        status: netSaleTotal - paidAmt <= 0 ? 'Paid' : 'Partial',
      })
      setViewBill(savedBill)
      setTab('sales')
      setShowSaleForm(false)
      setSaleCustomer({ name: '', phone: '', customerId: '' })
      setCustSuggestions([])
      setSaleItems([{ stockId: '', qty: '1', size: '', barcodes: [] }])
      setSalePayment({ paymentMode: 'Cash', advance: '' })
      setSaleDiscount({ selection: {}, quote: null, context: '' })
      saleIdRef.current = null
    } catch (error) {
      setSaleError((error as Error).message || 'Could not record sale')
    } finally { setSaleSaving(false) }
  }

  return (
    <div className="space-y-3">
      {viewBill && <ReadymadeBill order={viewBill} onClose={() => setViewBill(null)} />}
      {billError && <p role="alert" className="text-sm text-red-300">{billError}</p>}
      {billLoading && <p role="status" className="text-sm text-emerald-200">Loading bill...</p>}
      <div className="flex gap-2">
        <div className="flex gap-1 flex-1 bg-emerald-950/30 p-1 rounded-xl border border-emerald-800/30">
          {['stock', 'sales'].map((t: any) => (
            <button key={t} onClick={() => setTab(t)}
              className={`flex-1 py-1.5 rounded-lg text-xs font-bold transition ${tab === t ? 'bg-lime-400 text-white' : 'text-lime-300 hover:text-emerald-100'}`}>
              {t === 'stock' ? `📦 Stock (${stock.length + onlineOutfits.length} products)` : `🧾 Sales (${orders.length})`}
            </button>
          ))}
        </div>
        {onAddStockItem && tab === 'stock' && <button onClick={() => setShowAddStock(true)} className="rounded-lg border border-emerald-700 px-3 text-xs font-bold text-lime-300">Add Stock</button>}
      </div>
      {saleError && <p role="alert" className="rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">{saleError}</p>}
      {tab === 'stock' && <input aria-label="Search shared stock" value={stockSearch} onChange={event => setStockSearch(event.target.value)} placeholder="Search Online outfit or SKU" className="min-h-11 w-full rounded-lg border border-emerald-800 bg-emerald-950/40 px-3 text-sm text-white" />}

      {tab === 'stock' && (
        stock.length === 0 && onlineOutfits.length === 0 ? (
          <div className="text-center py-12 text-emerald-400 text-sm">No readymade stock yet.<br />Add items to start selling.</div>
        ) : (
          <div className="space-y-2">
            {stock.map((item: any) => (
              <div key={item.id} className="bg-emerald-900/20 border border-emerald-800/30 rounded-2xl px-4 py-3 flex justify-between items-center">
                <div>
                  <p className="text-white font-semibold text-sm">{item.itemName}</p>
                  <p className="text-lime-300 text-xs">{item.category}</p>
                </div>
                <div className="text-right flex items-center gap-3">
                  <div>
                    <p className="text-white font-bold text-sm">₹{parseFloat(item.sellingPrice || 0).toLocaleString('en-IN')}</p>
                    <p className={`text-xs font-bold ${item.quantity > 0 ? 'text-green-400' : 'text-red-400'}`}>{item.quantity} in stock</p>
                  </div>
                  {editingStock?.id === item.id ? (
                    <div className="flex gap-1.5 items-center">
                      <input type="number" value={editingStock.qty}
                        onChange={e => setEditingStock((s: any) => ({ ...s, qty: e.target.value }))}
                        className="w-14 bg-emerald-950/60 border border-lime-400 text-white rounded-lg px-2 py-1 text-xs text-center focus:outline-none"
                        autoFocus
                      />
                      <button onClick={async () => {
                        await onUpdateStockItem(item.id, { quantity: parseInt(editingStock.qty) || 0 })
                        setEditingStock(null)
                      }} className="text-green-400 text-xs font-bold hover:text-green-200">✓</button>
                      <button onClick={() => setEditingStock(null)} className="text-emerald-400 text-xs">✕</button>
                    </div>
                  ) : (
                    <button onClick={() => setEditingStock({ id: item.id, qty: String(item.quantity) })}
                      className="text-emerald-300 text-xs hover:text-lime-200 underline">Edit qty</button>
                  )}
                </div>
              </div>
            ))}
            {visibleOnlineOutfits.map((item: any) => {
              const totalQty = item._computedQty ?? (item.stockBreakdown != null ? Object.values(item.stockBreakdown).reduce((s: number, v: any) => s + (Number(v) || 0), 0) : Number(item.quantity) || 0)
              const price = parseFloat(item.sellingPrice || item.price) || 0
              const sizes = item.stockBreakdown ? Object.entries(item.stockBreakdown).filter(([, v]: any) => parseInt(v) > 0) : []
              return (
                <div key={item.id} className="bg-emerald-900/20 border border-emerald-800/30 rounded-2xl px-4 py-3">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-white font-semibold text-sm">{item.name}</p>
                      <p className="text-lime-300 text-xs">Shared product at {storeId.toUpperCase()}</p>
                    </div>
                    <div className="text-right">
                      <p className="text-white font-bold text-sm">₹{price.toLocaleString('en-IN')}</p>
                      <p className="text-green-400 text-xs font-bold">{totalQty} in stock</p>
                    </div>
                  </div>
                  {sizes.length > 0 && (
                    <div className="flex flex-wrap gap-1 mt-2">
                      {sizes.map(([size, qty]: any) => (
                        <span key={size} className="px-2 py-0.5 rounded-lg bg-emerald-900/40 border border-emerald-700/30 text-lime-200 text-xs">{size}: {qty}</span>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
          </div>
        )
      )}

      {tab === 'sales' && (
        orders.length === 0 ? (
          <div className="text-center py-12 text-emerald-400 text-sm">No readymade sales yet.</div>
        ) : (
          <div className="space-y-2">
            {orders.map((o: any) => {
              const d = o.createdAt ? new Date(o.createdAt) : null
              return (
                <div key={o.id} className="bg-emerald-900/20 border border-emerald-800/30 rounded-2xl px-4 py-3">
                  <div className="flex justify-between items-start">
                    <div>
                      <p className="text-white font-semibold text-sm">{o.customerName}</p>
                      <p className="text-lime-300 text-xs">{o.orderNumber}{d && !Number.isNaN(d.getTime()) ? ` · ${d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}` : ''}</p>
                      <p className="break-words text-emerald-300 text-xs">{(o.items || []).map((i: any) => `${saleLineLabel(i)} ×${i.qty}`).join(', ')}</p>
                      <button type="button" disabled={billLoading} onClick={() => openBill(o.id)} className="mt-2 min-h-11 rounded-lg border border-emerald-700 px-3 text-sm font-bold text-lime-300">View bill</button>
                    </div>
                    <div className="text-right ml-3 shrink-0">
                      <p className="text-white font-bold text-sm">₹{parseFloat(o.totalAmount || 0).toLocaleString('en-IN')}</p>
                      {o.status==='Cancelled' ? <p className="text-red-300 text-xs">Cancelled · ₹{Number(o.refundedAmount || 0).toLocaleString('en-IN')} refunded</p> : parseFloat(o.balanceAmount) > 0
                        ? <p className="text-orange-400 text-xs">₹{parseFloat(o.balanceAmount).toLocaleString('en-IN')} due</p>
                        : <p className="text-green-400 text-xs">Paid ✓</p>}
                      {canEdit && o.status!=='Cancelled' && <button type="button" title="Edit bill" aria-label={`Edit bill ${o.orderNumber}`} onClick={() => setEditingBill(o)} className="mt-2 rounded-lg p-2 text-lime-300 hover:bg-emerald-800"><Pencil className="h-4 w-4" /></button>}
                      {canEdit && o.status!=='Cancelled' && onCancelOrder && <button type="button" title="Cancel entire bill" aria-label={`Cancel bill ${o.orderNumber}`} onClick={()=>setCancellingBill(o)} className="mt-2 rounded-lg p-2 text-red-300"><Ban className="h-4 w-4" /></button>}
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        )
      )}

      {cancellingBill && <CancelOrderDialog order={cancellingBill} onClose={()=>setCancellingBill(null)} onConfirm={async(cancellation:any)=>{await onCancelOrder(cancellingBill.id,cancellation,cancellingBill.updatedAt || cancellingBill.createdAt || null);setCancellingBill(null)}} />}
      {canEdit && editingBill && <ReadymadeBillEditor order={editingBill} onClose={() => setEditingBill(null)} onSave={async (updates: any) => { await onEditOrder(editingBill.id, updates, editingBill.updatedAt || editingBill.createdAt || null); setEditingBill(null) }} />}
      {showAddStock && (
        <div className="fixed inset-0 z-50 bg-black/90 flex items-center justify-center p-4">
          <div className="bg-gray-900 border border-emerald-800/40 rounded-3xl w-full max-w-md">
            <div className="flex justify-between items-center px-5 py-4 border-b border-emerald-900/40">
              <p className="text-white font-bold">Add Stock Item</p>
              <button onClick={() => setShowAddStock(false)} className="w-8 h-8 bg-emerald-900/50 rounded-xl text-lime-200 text-xl flex items-center justify-center">×</button>
            </div>
            <div className="p-5 space-y-3">
              <input value={stockForm.itemName} onChange={e => setStockForm(f => ({ ...f, itemName: e.target.value }))}
                placeholder="Item name (e.g. Silk Saree, Banarasi Lehenga…)"
                className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400"
                autoFocus
              />
              <div className="flex flex-wrap gap-1.5">
                {ITEM_CATEGORIES.map((c: any) => (
                  <button key={c} onClick={() => setStockForm(f => ({ ...f, category: c }))}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold border transition ${stockForm.category === c ? 'bg-lime-400 text-white border-lime-300' : 'bg-emerald-900/20 text-lime-300 border-emerald-800/30'}`}>{c}</button>
                ))}
              </div>
              <div className="grid grid-cols-3 gap-2">
                <input type="number" value={stockForm.quantity} onChange={e => setStockForm(f => ({ ...f, quantity: e.target.value }))}
                  placeholder="Qty"
                  className="bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400"
                />
                <input type="number" value={stockForm.sellingPrice} onChange={e => setStockForm(f => ({ ...f, sellingPrice: e.target.value }))}
                  placeholder="Sell ₹"
                  className="bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400"
                />
                <input type="number" value={stockForm.costPrice} onChange={e => setStockForm(f => ({ ...f, costPrice: e.target.value }))}
                  placeholder="Cost ₹"
                  className="bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400"
                />
              </div>
              <button onClick={handleSaveStock} disabled={stockSaving || !stockForm.itemName.trim() || !stockForm.quantity}
                className="w-full bg-lime-400 text-white py-3 rounded-xl text-sm font-bold disabled:opacity-50">
                {stockSaving ? 'Saving…' : '+ Add Item'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showSaleForm && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/90 sm:p-4" role="dialog" aria-modal="true" aria-label="Readymade order">
          <div className="h-[100dvh] w-full overflow-y-auto bg-gray-900 pb-[env(safe-area-inset-bottom)] sm:h-auto sm:max-h-[90dvh] sm:max-w-lg sm:rounded-lg sm:border sm:border-emerald-800/40">
            <div className="flex items-center justify-between border-b border-emerald-900/40 px-4 py-3">
              <p className="text-lg font-bold text-white">{storeId === 'fc' ? 'Poshakh FC' : 'Poshakh BR'} · Readymade Bill</p>
              <button aria-label="Close readymade order" onClick={() => setShowSaleForm(false)} className="flex h-12 w-12 items-center justify-center rounded-lg bg-emerald-900/50 text-lime-200"><X className="h-6 w-6" /></button>
            </div>
            <div className="space-y-5 p-4 sm:p-5">
              {saleError && <p role="alert" className="rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">{saleError}</p>}
              <div className="space-y-2">
                <div className="relative">
                  <input value={saleCustomer.name}
                    onChange={e => {
                      const val = e.target.value
                      setSaleCustomer(f => ({ ...f, name: val, customerId: '' }))
                      if (val.trim().length >= 1) {
                        const q = val.toLowerCase()
                        setCustSuggestions(customers.filter((c: any) => c.name?.toLowerCase().includes(q) || c.phone?.includes(q)).slice(0, 6))
                      } else {
                        setCustSuggestions([])
                      }
                    }}
                    placeholder="Customer name *"
                    className="min-h-12 w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-base focus:outline-none focus:border-lime-400"
                  />
                  {custSuggestions.length > 0 && (
                    <div className="absolute z-10 left-0 right-0 mt-1 bg-gray-800 border border-emerald-700/40 rounded-xl overflow-hidden shadow-xl">
                      {custSuggestions.map((c: any) => (
                        <button key={c.id} type="button"
                          onMouseDown={() => {
                            setSaleCustomer({ name: c.name || '', phone: c.phone || '', customerId: c.id })
                            setCustSuggestions([])
                          }}
                          className="w-full flex justify-between items-center px-3 py-2.5 text-sm hover:bg-emerald-900/40 text-left">
                          <span className="text-left"><span className="block text-white">{c.name}</span><span className="block text-xs font-bold text-sky-200">{c.createdFromStore === 'br' ? 'BR' : 'FC'}</span></span>
                          <span className="text-lime-300 text-xs">{c.phone}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <input value={saleCustomer.phone} onChange={e => setSaleCustomer(f => ({ ...f, phone: e.target.value }))}
                  type="tel"
                  placeholder="Phone number"
                  className="min-h-12 w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-base focus:outline-none focus:border-lime-400"
                />
              </div>
              <div className="space-y-2">
                <div className="flex items-center justify-between">
                  <p className="text-xs text-lime-300 font-bold uppercase">Items</p>
                  <button
                    type="button"
                    onClick={() => setShowSaleScanner(true)}
                    className="flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-900/40 border border-emerald-600/40 text-lime-200 text-xs font-bold hover:bg-emerald-800/60 transition"
                    title="Scan product barcodes to add items"
                  >
                    <svg className="w-3.5 h-3.5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
                    </svg>
                    Batch Scan
                  </button>
                </div>
                {saleItems.map((si, idx) => (
                  <div key={idx} className="space-y-1.5 min-w-0 w-full">
                    <div className="flex min-w-0 flex-col gap-3">
                      <SaleProductPicker
                        value={si.stockId}
                        items={[
                          ...stock.filter((item: any) => Number(item.quantity) > 0).map((item: any) => ({ ...item, stockId: item.id, name: item.itemName, stockLabel: `${Number(item.quantity)} in store` })),
                          ...fcFabrics.map((item: any) => {
                            const isFabric = item.itemType === 'Fabric'
                            const qty = isFabric ? Number(item.stockMeters) || 0 : Object.values(item.stockBreakdown || item.sizeBreakdown || {}).reduce((sum: number, value: any) => sum + (Number(value) > 0 ? Number(value) : 0), 0) || Number(item.quantity) || 0
                            return { ...item, name: item.name, sellingPrice: Number(item.sellingPrice) || 0, stockId: `fc_fab:${item.id}`, stockQty: qty, stockLabel: isFabric ? `${qty.toFixed(1)} m in store` : `${qty} in store` }
                          }).filter((item: any) => item.stockQty > 0),
                          ...onlineOutfits.map((item: any) => {
                            const qty = Object.values(item.atStore || {}).reduce((sum: number, value: any) => sum + (Number(value) || 0), 0)
                            return { ...item, stockId: `online_outfit:${item.id}`, stockQty: qty, stockLabel: `${qty} in store` }
                          }).filter((item: any) => item.stockQty > 0),
                        ]}
                        onChange={(stockId: string) => {
                          const fabric = fcFabrics.find((item: any) => stockId === `fc_fab:${item.id}` && item.itemType === 'Fabric')
                          setSaleItems(items => items.map((item, index) => index === idx ? { ...item, stockId, size: '', qty: fabric ? '2.5' : '1', unitType: fabric ? 'fabric_roll' : undefined, barcodes: [] } : item))
                        }}
                      />
                      <label className="flex items-center justify-between gap-3 text-base text-emerald-200">{si.unitType==='fabric_roll' ? 'Metres' : 'Quantity'}
                        <input aria-label={`Quantity for item ${idx + 1}`} type="number" inputMode={si.unitType==='fabric_roll' ? 'decimal' : 'numeric'} step={si.unitType==='fabric_roll' ? '0.001' : '1'} value={si.qty} min={si.unitType==='fabric_roll' ? '0.001' : '1'}
                          onChange={e => setSaleItems(items => items.map((it, i) => i === idx ? { ...it, qty: e.target.value } : it))}
                          className="min-h-12 w-24 rounded-lg border border-emerald-700/40 bg-emerald-950/60 px-3 text-center text-base text-white"
                        />
                      </label>
                      {si.stockId && <p className="text-xs text-emerald-300">{si.unitType === 'fabric_roll' ? `${si.barcodes?.length || 0} of 1 roll barcode scanned` : `${si.barcodes?.length || 0} of ${Number(si.qty) || 0} piece barcodes scanned`}</p>}
                      {saleItems.length > 1 && (
                        <button onClick={() => setSaleItems(items => items.filter((_, i) => i !== idx))}
                          className="min-h-11 self-end px-3 text-sm font-bold text-red-300">Remove item</button>
                      )}
                    </div>
                    {si.stockId.startsWith('online_outfit:') && (
                      <div className="flex flex-wrap gap-2" role="group" aria-label={`Size for item ${idx + 1}`}>
                        {Object.entries(onlineOutfits.find((item: any) => `online_outfit:${item.id}` === si.stockId)?.atStore || {}).filter(([, count]) => Number(count) > 0).map(([size, count]) => (
                          <button key={size} type="button" aria-pressed={si.size === size} onClick={() => setSaleItems(items => items.map((item, index) => index === idx ? { ...item, size } : item))} className={`min-h-12 rounded-lg border px-4 text-base font-bold ${si.size === size ? 'border-lime-400 bg-lime-400 text-emerald-950' : 'border-emerald-800 text-emerald-200'}`}>{size} · {String(count)} left</button>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
                <button onClick={() => setSaleItems(items => [...items, { stockId: '', qty: '1', size: '' }])}
                  className="min-h-12 w-full rounded-lg border border-emerald-700 text-base font-bold text-lime-300 hover:text-emerald-100">+ Add another item</button>
              </div>
              <div className="flex justify-between font-bold text-sm border-t border-emerald-800/30 pt-2">
                <span className="text-lime-300">Subtotal</span>
                <span className="text-white">₹{saleTotal.toLocaleString('en-IN')}</span>
              </div>
              <DiscountCheckout order={discountCart} canManual={canManualDiscount} manualLimit={manualDiscountLimit} value={saleDiscount} onChange={setSaleDiscount} />
              <SareeStockPicker storeId={storeId} selectedBarcodes={saleItems.flatMap(item => item.barcodes || [])} onPick={handleSaleScan} />
              <div className="space-y-2">
                <input type="number" value={salePayment.advance}
                  onChange={e => setSalePayment(f => ({ ...f, advance: e.target.value }))}
                  placeholder={`Advance paid (leave blank = full ₹${netSaleTotal.toLocaleString('en-IN')})`}
                  className="min-h-12 w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-base focus:outline-none focus:border-lime-400"
                />
                <div className="flex gap-1.5">
                  {['Cash', 'UPI', 'Card'].map((m: any) => (
                    <button key={m} onClick={() => setSalePayment(f => ({ ...f, paymentMode: m }))}
                      className={`min-h-12 flex-1 rounded-lg border text-base font-bold transition ${salePayment.paymentMode === m ? 'bg-lime-400 text-emerald-950 border-lime-300' : 'bg-emerald-900/20 text-lime-300 border-emerald-800/30'}`}>{m}</button>
                  ))}
                </div>
              </div>
              {onCombine && <button type="button" onClick={() => {
                const items = pricedSaleItems.filter(item => item.stockId && item.qty > 0)
                if (items.some((item:any)=>!item.barcodes?.length || !(item.price>0))) { setSaleError('Scan the selected items and set their selling prices before adding customisations'); return }
                onCombine({customerName:saleCustomer.name,phone:saleCustomer.phone,customerId:saleCustomer.customerId,items,advancePaid:salePayment.advance,paymentMode:salePayment.paymentMode,discountSelection:saleDiscount.selection})
              }} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-emerald-700 text-sm font-bold text-lime-200"><Scissors className="h-5 w-5" />Add customisations</button>}
              <button onClick={handleSale} disabled={saleSaving || !saleCustomer.name.trim() || saleTotal === 0 || (hasDiscount(saleDiscount.selection) && !discountReady)}
                className="min-h-14 w-full rounded-lg bg-lime-400 px-4 text-base font-bold text-emerald-950 disabled:opacity-50">
                {saleSaving ? 'Saving…' : '✓ Confirm Sale'}
              </button>
            </div>
          </div>
        </div>
      )}

      {showSaleScanner && (
        <div className="fixed inset-0 z-[60]">
          <BarcodeScanner
            visible={true}
            onScanned={handleSaleScan}
            onClose={() => setShowSaleScanner(false)}
            batchMode={true}
            scannedCount={saleItems.reduce((total: number, item: any) => total + (item.barcodes?.length || 0), 0)}
          />
          <div className="absolute top-4 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
            <div className="bg-emerald-900/90 border border-lime-400 text-emerald-100 text-xs font-bold px-3 py-1.5 rounded-full">
              {saleItems.reduce((total: number, item: any) => total + (item.barcodes?.length || 0), 0)} barcode{saleItems.reduce((total: number, item: any) => total + (item.barcodes?.length || 0), 0) !== 1 ? 's' : ''} accepted — point camera at registered stock for {storeId === 'br' ? 'Poshakh BR' : 'Poshakh FC'}
            </div>
          </div>
          {scanFeedback && (
            <div className="absolute bottom-32 left-1/2 -translate-x-1/2 z-10 pointer-events-none">
              <div className={`text-sm font-bold px-4 py-2 rounded-xl shadow-2xl ${
                scanFeedback.status === 'found'
                  ? 'bg-green-700 border border-green-400 text-white'
                  : 'bg-red-800 border border-red-400 text-white'
              }`}>
                {scanFeedback.status === 'found'
                  ? `✓ Added: ${scanFeedback.itemName}`
                  : `⚠️ ${scanFeedback.text}`}
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  )
}
