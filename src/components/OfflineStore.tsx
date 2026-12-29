'use client'
import React, { useState, useEffect, useRef, useMemo } from 'react'
import { withCurrentCustomerNames } from '@/lib/offline-customer-names'
import { supabase } from '@/lib/supabase'
import StoresHome from './fc/StoresHome'
import FCOrders from './fc/FCOrders'
import TailoringQueue from './fc/TailoringQueue'
import FCCustomers from './fc/FCCustomers'
import FCPrices from './fc/FCPrices'
import FCDiscounts from './fc/FCDiscounts'
import MetaStoreSales from './fc/MetaStoreSales'
import StockInsights from './fc/StockInsights'
import WhatsAppUpdates from './fc/WhatsAppUpdates'
import FCFabrics from './fc/FCFabrics'
import IncomingTransfers from './fc/IncomingTransfers'
import FCFinance from './fc/FCFinance'
import FCCalendar from './fc/FCCalendar'
import PurchaseInvoices from './PurchaseInvoices'
import ProfitPerSale from './ProfitPerSale'
import { ArrowLeft, LogOut, RefreshCw, ScanLine } from 'lucide-react'
import { useAuth } from '@/context/AuthProvider'
import { createUuid } from '@/lib/create-uuid'
import { readSaleHandoff } from '@/lib/scan-sale-handoff'
import { offlineStockCsv } from '@/lib/offline-stock-export'
import { canManageOfflineOperations, isOfflineOperationsLead, isOfflineStoreLead, isScopedStoreAccount, offlineAccess } from '@/lib/team-access'
import { sharedCustomerStore } from '@/lib/shared-customer-identity'
import { operationsView } from '@/lib/operations-data'
import { ApprovalsPanel, ShiftCashPanel, TeamPanel } from './fc/TeamPanels'
import { stockDraftHasQuantity } from '@/lib/stock-receipt'
import { productCategory } from '@/lib/product-categories'
import UnifiedCheckout from './fc/UnifiedCheckout'
import type { BillKind, CustomerOrder, CustomerProfile } from '@/lib/customer-tailoring'
import { MASTER_OFFLINE_PAUSED } from '@/lib/offline-maintenance'
import OfflineMaintenance from './OfflineMaintenance'
import { createReadPollingPolicy } from '@/lib/read-polling'
import NewOrderToasts, { OrderAlertControls, alertBody, alertTitle, type OrderAlert } from './fc/NewOrderToasts'
import { createOrderAlertMonitor, playCashSound, type AlertRow } from '@/lib/new-order-alerts'

export interface UserProfile {
  name: string
  role: string
  teamRole?: string
  storeId?: string
  teamMemberId?: string
  username?: string
}

import { DEFAULT_PRICES, normalizePrices } from '@/lib/offline-service-prices'
export { DEFAULT_PRICES } from '@/lib/offline-service-prices'

const TABS = [
  { id: 'dashboard', label: 'Home', icon: '🏠' },
  { id: 'orders', label: 'Orders', icon: '✂️' },
  { id: 'tailor-floor', label: 'Tailor Floor', icon: '🪡' },
  { id: 'customers', label: 'Customers', icon: '👥' },
  { id: 'fabrics', label: 'Stock', icon: '🧵' },
  { id: 'calendar', label: 'Calendar', icon: '📅' },
  { id: 'finance', label: 'Finance', icon: '📊' },
  { id: 'prices', label: 'Prices', icon: '💰' },
  { id: 'discounts', label: 'Discounts', icon: '🏷️' },
]

type OfflineStoreProps = { userProfile?: UserProfile; onExit?: () => void; onOpenReadymades?: () => void }

function alertRate(value: unknown): { gbpPerInr: number } | undefined {
  if (!value || typeof value !== 'object' || !('gbpPerInr' in value) || typeof value.gbpPerInr !== 'number') return undefined
  return { gbpPerInr: value.gbpPerInr }
}

function alertQuote(value: unknown): OrderAlert['quote'] {
  if (!value || typeof value !== 'object' || !('uk' in value) || !value.uk || typeof value.uk !== 'object' || !('rate' in value.uk)) return undefined
  return { uk: { rate: alertRate(value.uk.rate) } }
}

export default function OfflineStore(props: OfflineStoreProps) {
  const { logout } = useAuth()
  if (MASTER_OFFLINE_PAUSED) return <OfflineMaintenance onExit={props.onExit} onLogout={() => { void logout() }} />
  return <ActiveOfflineStore {...props} />
}

function ActiveOfflineStore({ userProfile, onExit, onOpenReadymades }: OfflineStoreProps) {
  const { logout, isTransitioning } = useAuth()
  const access = offlineAccess(userProfile)
  const [activeTab, setActiveTab] = useState('dashboard')
  const [offlineStoreId, setOfflineStoreId] = useState<'fc' | 'br'>(() => {
    if (access.lockedStore) {
      if (typeof window !== 'undefined') localStorage.setItem('poshakh-offline-store', access.lockedStore)
      return access.lockedStore
    }
    if (typeof window === 'undefined') return 'fc'
    return localStorage.getItem('poshakh-offline-store') === 'br' ? 'br' : 'fc'
  })
  const [storedOrders, setOrders] = useState<any[]>([])
  const [storedAllOrders, setAllOrders] = useState<any[]>([])
  const [customers, setCustomers] = useState<any[]>([])
  const orders = useMemo(() => withCurrentCustomerNames(storedOrders, customers), [storedOrders, customers])
  const allOrders = useMemo(() => withCurrentCustomerNames(storedAllOrders, customers), [storedAllOrders, customers])
  const [customerBill, setCustomerBill] = useState<{ kind: BillKind; customer: CustomerProfile; relatedOrder?: CustomerOrder } | null>(null)
  const [customerOrder, setCustomerOrder] = useState<Pick<CustomerOrder, 'id'> | null>(null)
  const [floorOrder, setFloorOrder] = useState<Pick<CustomerOrder, 'id'> | null>(null)
  const [floorRevision, setFloorRevision] = useState(0)
  const [financeOrder, setFinanceOrder] = useState<Pick<CustomerOrder, 'id'> | null>(null)
  const [prices, setPrices] = useState<typeof DEFAULT_PRICES>(DEFAULT_PRICES)
  const [fcFabrics, setFcFabrics] = useState<any[]>([])
  const [fcFabricsError, setFcFabricsError] = useState('')
  const [stockExportError, setStockExportError] = useState('')
  const [onlineOutfits, setOnlineOutfits] = useState<any[]>([])
  const [onlineFabrics, setOnlineFabrics] = useState<any[]>([])
  const [readymadeError, setReadymadeError] = useState('')
  const [expenses, setExpenses] = useState<any[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const activeLoads = useRef(0)
  const [storeLoading, setStoreLoading] = useState(false)
  const initialLoadDone = useRef(false)
  const refreshTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const loadSeq = useRef(0)
  const allOrdersRaw = useRef<any[] | null>(null)
  const [orderAlerts, setOrderAlerts] = useState<OrderAlert[]>([])
  const [orderAlertError, setOrderAlertError] = useState('')
  const [orderAlertDeliveryError, setOrderAlertDeliveryError] = useState('')
  const announceOrdersRef = useRef<(orders: OrderAlert[]) => void>(() => undefined)
  const openAlertRef = useRef<(order: OrderAlert) => void>(() => undefined)
  const dismissAlert = useRef((id: string) => setOrderAlerts(previous => previous.filter(alert => alert.id !== id))).current
  const allExpensesRaw = useRef<any[] | null>(null)
  const stockCache = useRef(new Map<string, any[]>())
  const branchPhotoLinks = useRef(new Map<string, { expiresAt: number; links: Record<string, string> }>())
  const catalogRefreshPending = useRef(true)
  const customerCreateRetry = useRef<{ signature: string; customerId: string; requestId: string } | null>(null)
  useEffect(() => {
    if (readSaleHandoff(localStorage)?.storeId===offlineStoreId) setActiveTab('orders')
  }, [offlineStoreId])

  // storeOnly reuses already-loaded orders/customers/expenses and refetches just the selected store's stock.
  const loadAll = async (silent = false, selectedStoreId = offlineStoreId, storeOnly = false, refreshCatalog = true) => {
    activeLoads.current++
    if (refreshCatalog) catalogRefreshPending.current = true
    const seq = ++loadSeq.current
    const stale = () => seq !== loadSeq.current
    if (!silent) setLoading(true)
    if (storeOnly && (!allOrdersRaw.current || !allExpensesRaw.current)) storeOnly = false
    try {
      const safe = (promise: any): Promise<any> => Promise.race([promise, new Promise<any>(resolve => setTimeout(() => resolve({ data: null, error: 'timeout' }), 12000))])
      const allCustomers = async () => {
        if (sharedCustomerStore(userProfile)) {
          const response = await fetch('/api/fc/customers?directory=1', { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(12000) })
          const result = await response.json()
          if (!response.ok || !Array.isArray(result.customers)) throw new Error(result.error || 'Could not load customer directory. Please retry.')
          return { data: result.customers, error: null }
        }
        const rows: any[] = []
        for (let offset = 0; ; offset += 1000) {
          const result = await safe(supabase.from('offline_customers').select('id, data, created_at').order('id').range(offset, offset + 999))
          if (result.error || !result.data) return result
          rows.push(...result.data)
          if (result.data.length < 1000) return { data: rows, error: null }
        }
      }
      const safeFCFabrics = async (): Promise<any> => {
        const visibilityResponse = await fetch(`/api/team/approvals?hiddenStock=${selectedStoreId}`, { credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(15000) })
        const visibility = await visibilityResponse.json()
        if (!visibilityResponse.ok || !Array.isArray(visibility.hiddenProductIds)) {
          throw new Error(visibility.error || 'Could not verify rejected stock drafts. Retry.')
        }
        const hiddenProductIds = new Set<string>(visibility.hiddenProductIds)
        const fabricColumns: string = `id, store_id, created_at, name:data->>name, itemType:data->>itemType, sku:data->>sku, sourceFabricId:data->>sourceFabricId, notes:data->>notes, stockMeters:data->>stockMeters, quantity:data->>quantity, ${access.canViewStoreFinance ? 'costPerMeter:data->>costPerMeter, costPrice:data->>costPrice, ' : ''}sellingPrice:data->>sellingPrice, invoiceId:data->>invoiceId, invoiceCode:data->>invoiceCode, vendorName:data->>vendorName, stockBreakdown:data->stockBreakdown, sizeBreakdown:data->sizeBreakdown, stockGroupId:data->>stockGroupId, stockGroupName:data->>stockGroupName, stockGroupVersion:data->>stockGroupVersion, colourName:data->>colourName, colourPriceOverride:data->colourPriceOverride`
        let lastError = 'Could not load offline store inventory'
        for (let attempt = 0; attempt < 3; attempt++) {
          const result = await Promise.race([
            supabase.from('fc_fabrics').select(fabricColumns).eq('store_id', selectedStoreId).order('created_at', { ascending: false }),
            new Promise<any>(resolve => setTimeout(() => resolve({ data: null, error: 'timeout' }), 15000))
          ])
          if (result.data) {
            const photos = branchPhotoLinks.current.get(selectedStoreId)
            return { ...result, data: result.data.filter((row: any) => !hiddenProductIds.has(row.id) || stockDraftHasQuantity(row)).map((row: any) => ({ ...row,
              signedImageUrl: photos && photos.expiresAt > Date.now() ? photos.links[row.id] : undefined,
              imageUrl: `/api/fc/readymade?image=${encodeURIComponent(row.id)}&storeId=${selectedStoreId}${row.stockGroupVersion ? `&v=${encodeURIComponent(row.stockGroupVersion)}` : ''}` })) }
          }
          lastError = result.error?.message || result.error || lastError
          if (attempt < 2) await new Promise(resolve => setTimeout(resolve, 1500 * (attempt + 1)))
        }
        return { data: null, error: lastError }
      }
      // offline_orders may have base64 trialImages/qcImages/paymentProofs growing large
      // Exclude image arrays from list query — loaded on-demand in OrderDetailModal
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const safeOrders = async (): Promise<any> => {
        for (let attempt = 0; attempt < 3; attempt++) {
          const result = await Promise.race([
            supabase.from('offline_orders')
              .select(`id, created_at,
                orderNumber:list_data->>orderNumber,
                customerName:list_data->>customerName,
                customerPhone:list_data->>customerPhone,
                phone:list_data->>phone,
                customerId:list_data->>customerId,
                garments:list_data->garments,
                garmentType:list_data->>garmentType,
                items:list_data->items,
                trialDate:list_data->>trialDate,
                dueDate:list_data->>dueDate,
                totalAmount:list_data->totalAmount,
                totalBill:list_data->totalBill,
                advancePaid:list_data->advancePaid,
                paidAmount:list_data->paidAmount,
                refundedAmount:list_data->refundedAmount,
                cancellationReason:list_data->>cancellationReason,
                cancelledBy:list_data->>cancelledBy,
                cancelledAt:list_data->>cancelledAt,
                balanceAmount:list_data->balanceAmount,
                balanceDue:list_data->balanceDue,
                paymentMode:list_data->>paymentMode,
                tailor:list_data->>tailor,
                status:list_data->>status,
                notes:list_data->>notes,
                address:list_data->>address,
                createdAt:list_data->>createdAt,
                orderDate:list_data->>orderDate,
                paymentReceipts:list_data->paymentReceipts,
                createdBy:list_data->>createdBy,
                updatedAt:list_data->>updatedAt,
                orderType:list_data->>orderType,
                billKindForDisplay:list_data->>billKind,
                unifiedCheckout:list_data->unifiedCheckout,
                checkoutRevision:list_data->checkoutRevision,
                fulfillment:list_data->fulfillment,
                storeId:list_data->>storeId,
                source:list_data->>source,
                appOrderRef:list_data->>appOrderRef,
                shopifyOrderName:list_data->>shopifyOrderName,
                appIntakeKind:list_data->>appIntakeKind,
                appMarket:list_data->>appMarket,
                appExchangeRate:list_data->appExchangeRate,
                appPaymentRate:list_data->appPaymentRate,
                appCustomerEmail:list_data->>appCustomerEmail,
                appCommunicationPhone:list_data->>appCommunicationPhone,
                quoteEstimate:list_data->quoteEstimate,
                purchaseId:list_data->>purchaseId,
                quote:list_data->quote,
                order_type:list_data->>order_type`)
              .order('created_at', { ascending: false }),
            new Promise<any>(resolve => setTimeout(() => resolve({ data: null, error: 'timeout' }), 15000))
          ])
          if (result.data) return result
          if (attempt < 2) await new Promise(r => setTimeout(r, 1500 * (attempt + 1)))
        }
        return { data: null, error: 'max retries' }
      }
      const fcFabricsPromise = safeFCFabrics()
      const [ordRes, custRes, pricesRes, fabRes, expRes] = await Promise.all([
        storeOnly ? { data: allOrdersRaw.current } : safeOrders(),
        storeOnly ? null : allCustomers(),
        storeOnly ? null : safe(supabase.from('offline_prices').select('*').eq('id', 'config').maybeSingle()),
        fcFabricsPromise,
        !access.canViewStoreFinance ? { data: [] } : storeOnly ? { data: allExpensesRaw.current } : safe(supabase.from('fc_expenses').select('id, data, created_at').order('created_at', { ascending: false })),
      ])
      if (stale()) return
      if (!ordRes.data || (custRes && !custRes.data) || fabRes.error) {
        throw new Error(fabRes.error ? `Stock could not refresh: ${String(fabRes.error)}` : 'Orders or customers could not refresh. Saved data is unchanged; retry.')
      }
      if (isOfflineStoreLead(userProfile) && !expRes.data) throw new Error('Expenses could not refresh. Financial totals may be out of date; retry.')
      setLoadError('')
      if (ordRes.data) {
        allOrdersRaw.current = ordRes.data
      }
      if (expRes.data) allExpensesRaw.current = expRes.data
      const unwrap = (rows: any[]) => rows.map(r => ({ id: r.id, ...(r.data || {}) }))
      // orders come back as flat fields (not wrapped in data) — map directly
      // Normalize legacy Firebase field names (totalBill→totalAmount, balanceDue→balanceAmount, phone→customerPhone)
      const normalizedOrders = (ordRes.data || []).map((r: any) => ({
        ...r,
        totalAmount: r.totalAmount ?? r.totalBill,
        balanceAmount: r.balanceAmount ?? r.balanceDue,
        customerPhone: r.customerPhone || r.phone || '',
      }))
      setAllOrders(normalizedOrders)
      setOrders(normalizedOrders.filter((r: any) => (r.storeId || 'fc') === selectedStoreId))
      if (custRes) setCustomers((custRes.data || []).map((row: any) => ({ ...row.data, id: row.id, createdFromStore: row.data?.createdFromStore || 'fc' })))
      if (pricesRes?.data) {
        const { id, created_at, updated_at, data: pData, ...legacyCols } = pricesRes.data as any
        const saved = Object.keys(pData || {}).length > 0
        const next = saved ? normalizePrices(pData, {}) : normalizePrices(legacyCols)
        setPrices(previous => JSON.stringify(previous) === JSON.stringify(next) ? previous : next)
      }
      // fc_fabrics returns flat fields (not wrapped in data) — custom unwrap with type coercion
      if (fabRes.error) setFcFabricsError(String(fabRes.error))
      else setFcFabricsError('')
      if (fabRes.data) setFcFabrics(stockFor(selectedStoreId, (fabRes.data as any[]).map(r => {
        const rawBreakdown = (r.stockBreakdown && typeof r.stockBreakdown === 'object' && Object.keys(r.stockBreakdown).length > 0)
          ? r.stockBreakdown
          : ((r.sizeBreakdown && typeof r.sizeBreakdown === 'object') ? r.sizeBreakdown : {});
        const normalizedBreakdown = Object.fromEntries(
          Object.entries(rawBreakdown || {}).map(([size, qty]) => [size, Number(qty) || 0])
        );
        const resolvedBreakdown = normalizedBreakdown;
        const fallbackQty = Object.values(resolvedBreakdown).reduce((sum: number, v: any) => sum + (Number(v) || 0), 0);
        const qty = Object.keys(resolvedBreakdown).length > 0 ? fallbackQty : (r.quantity != null ? Number(r.quantity) : undefined);

        return {
          id: r.id,
          createdAt: r.created_at,
          name: r.name || '',
          stockGroupId: r.stockGroupId || undefined,
          stockGroupName: r.stockGroupName || undefined,
          colourName: r.colourName || undefined,
          colourPriceOverride: r.colourPriceOverride == null ? null : Number(r.colourPriceOverride),
          sourceFabricId: r.sourceFabricId || '',
          invoiceId: r.invoiceId || '',
          invoiceCode: r.invoiceCode || '',
          vendorName: r.vendorName || '',
          itemType: r.itemType || 'Other',
          sku: r.sku || '',
          notes: r.notes || '',
          imageUrl: r.imageUrl || '',
          signedImageUrl: r.signedImageUrl,
          stockMeters: r.stockMeters != null ? Number(r.stockMeters) : undefined,
          quantity: qty,
          costPerMeter: r.costPerMeter != null ? Number(r.costPerMeter) : undefined,
          costPrice: r.costPrice != null ? Number(r.costPrice) : undefined,
          sellingPrice: r.sellingPrice != null ? Number(r.sellingPrice) : undefined,
          stockBreakdown: resolvedBreakdown,
          sizeBreakdown: resolvedBreakdown,
        };
      })))
      setStoreLoading(false)
      // Expenses saved before store tagging belong to FC.
      setExpenses(unwrap(expRes.data || []).filter(expense => (expense.storeId || 'fc') === selectedStoreId))
      setLoading(false)
      if (!catalogRefreshPending.current) return true
      let catalogResponse = await fetch(`/api/fc/readymade?atStore=${selectedStoreId}&fabrics=1`, { credentials: 'include', cache: 'no-store' })
      for (let attempt = 1; !catalogResponse.ok && catalogResponse.status >= 500 && attempt < 3 && !stale(); attempt++) {
        await new Promise(resolve => setTimeout(resolve, 1500 * attempt))
        catalogResponse = await fetch(`/api/fc/readymade?atStore=${selectedStoreId}&fabrics=1`, { credentials: 'include', cache: 'no-store' })
      }
      const catalog = await catalogResponse.json().catch(() => ({}))
      if (stale()) return
      if (catalogResponse.ok) {
        catalogRefreshPending.current = false
        const links: Record<string, string> = catalog.branchImages || {}
        branchPhotoLinks.current.set(selectedStoreId, { links, expiresAt: Date.now() + 50 * 60 * 1000 })
        setFcFabrics(previous => stockFor(selectedStoreId, previous.map(row => {
          const source = (catalog.items || []).find((item: { id: string }) => item.id === row.sourceFabricId)
          return { ...row, signedImageUrl: links[row.id], ...(source && (!row.itemType || ['Other', 'Outfit'].includes(row.itemType)) ? { itemType: productCategory(source) } : {}) }
        })))
        setOnlineOutfits(catalog.items || [])
        setOnlineFabrics(catalog.fabrics || [])
        setReadymadeError('')
      } else {
        setReadymadeError(catalog.error || 'Could not load shared Online inventory')
        return false
      }
      return true
    } catch (e) {
      console.error('OfflineStore loadAll error:', e)
      if (!stale()) setLoadError(e instanceof Error ? e.message : 'Could not refresh store data. Retry.')
      return false
    } finally {
      activeLoads.current--
      initialLoadDone.current = true
      if (!stale()) {
        setStoreLoading(false)
        if (!silent) setLoading(false)
      }
    }
  }
  const refreshCurrentStore = useRef((refreshCatalog = true) => loadAll(true, offlineStoreId, false, refreshCatalog))
  refreshCurrentStore.current = (refreshCatalog = true) => loadAll(true, offlineStoreId, false, refreshCatalog)

  const stockFor = (storeId: string, rows: any[]) => {
    stockCache.current.set(storeId, rows)
    return rows
  }

  const exportStockCsv = (withQuantities = false, groupSummary = false) => {
    setStockExportError('')
    let csv: string
    try { csv = offlineStockCsv(fcFabrics, withQuantities, groupSummary) }
    catch (error) {
      setStockExportError(error instanceof Error ? error.message : 'Could not export stock')
      return
    }
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8' })
    const link = document.createElement('a')
    link.href = URL.createObjectURL(blob)
    link.download = `poshakh-${offlineStoreId}-stock${groupSummary ? '-product-summary' : withQuantities ? '-quantities' : ''}-${new Date().toISOString().slice(0, 10)}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }

  announceOrdersRef.current = (fresh: OrderAlert[]) => {
    setOrderAlerts(previous => [...fresh, ...previous.filter(alert => !fresh.some(order => order.id === alert.id))].slice(0, 4))
    const problems: string[] = []
    try {
      if (!playCashSound()) problems.push('Order sound could not play. Tap Test alerts to enable sound.')
    } catch (error) {
      console.error('Could not play order sound:', error)
      problems.push('Order sound could not play. Tap Test alerts to check sound settings.')
    }
    if (typeof window !== 'undefined') {
      if (!('Notification' in window)) problems.push('Browser notifications are unavailable on this device.')
      else if (Notification.permission !== 'granted') problems.push('Browser notifications are not enabled. Tap Test alerts and allow notifications.')
      else if (document.visibilityState !== 'visible') {
        for (const order of fresh) {
          try {
            const notice = new Notification(`Poshakh · ${alertTitle(order)}`, { body: alertBody(order, access.canSeeMoney), tag: `order-${order.id}`, icon: '/poshakh-logo.png' })
            notice.onclick = () => { window.focus(); openAlertRef.current(order); notice.close() }
          } catch (error) {
            console.error('Could not show order notification:', error)
            problems.push('Browser notification could not be shown. Check browser notification settings.')
            break
          }
        }
      }
    }
    setOrderAlertDeliveryError(problems.join(' '))
  }
  openAlertRef.current = order => {
    dismissAlert(order.id)
    const store = order.storeId === 'br' ? 'br' : 'fc'
    if (store !== offlineStoreId && !access.lockedStore) switchStore(store)
    setCustomerOrder({ id: order.id })
    setActiveTab('orders')
  }

  const switchStore = (next: 'fc' | 'br') => {
    if (next === offlineStoreId || access.lockedStore) return
    setFloorOrder(null)
    localStorage.setItem('poshakh-offline-store', next)
    setFcFabrics(stockCache.current.get(next) || [])
    setFcFabricsError('')
    setStockExportError('')
    if (allOrdersRaw.current) setOrders(allOrdersRaw.current.filter((r: any) => (r.storeId || 'fc') === next).map((r: any) => ({ ...r, totalAmount: r.totalAmount ?? r.totalBill, balanceAmount: r.balanceAmount ?? r.balanceDue, customerPhone: r.customerPhone || r.phone || '' })))
    if (allExpensesRaw.current) setExpenses(allExpensesRaw.current.map(r => ({ id: r.id, ...(r.data || {}) })).filter((expense: any) => (expense.storeId || 'fc') === next))
    setStoreLoading(true)
    setOfflineStoreId(next)
  }

  const loadedStore = useRef(offlineStoreId)
  useEffect(() => {
    if (loadedStore.current === offlineStoreId) return
    loadedStore.current = offlineStoreId
    void loadAll(initialLoadDone.current, offlineStoreId, initialLoadDone.current)
  }, [offlineStoreId])

  // ── Realtime subscriptions ───────────────────────────────────────────────────
  useEffect(() => {
    loadAll()

    let catalogDirty = false
    const silentRefresh = (refreshCatalog = false) => {
      catalogDirty ||= refreshCatalog
      // Debounce rapid-fire realtime events into one refresh
      if (refreshTimer.current) clearTimeout(refreshTimer.current)
      refreshTimer.current = setTimeout(() => {
        const refreshCatalog = catalogDirty
        catalogDirty = false
        void refreshCurrentStore.current(refreshCatalog)
      }, 500)
    }

    const channel = supabase.channel('offline-store-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: 'offline_orders' }, () => silentRefresh())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'offline_customers' }, () => silentRefresh())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'offline_prices' }, () => silentRefresh())
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fc_fabrics' }, () => silentRefresh(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fabrics' }, () => silentRefresh(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_units' }, () => silentRefresh(true))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'fc_expenses' }, () => silentRefresh())
      .subscribe()

    // Refresh on custom event dispatched by Inventory.tsx after sending to FC
    const onFCChanged = () => silentRefresh(true)
    window.addEventListener('poshakhfc-data-changed', onFCChanged)

    return () => {
      supabase.removeChannel(channel)
      window.removeEventListener('poshakhfc-data-changed', onFCChanged)
      if (refreshTimer.current) clearTimeout(refreshTimer.current)
    }
  }, [])

  useEffect(() => {
    const policy = createReadPollingPolicy()
    const refresh = async () => {
      if (activeLoads.current || !policy.start(document.visibilityState === 'visible')) return
      const loaded = await refreshCurrentStore.current()
      if (loaded) policy.success()
      else policy.failure()
    }
    const timer = window.setInterval(refresh, 60000)
    window.addEventListener('focus', refresh)
    window.addEventListener('online', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => {
      window.clearInterval(timer)
      window.removeEventListener('focus', refresh)
      window.removeEventListener('online', refresh)
      document.removeEventListener('visibilitychange', refresh)
    }
  }, [])

  useEffect(() => {
    const monitor = createOrderAlertMonitor<OrderAlert & AlertRow>(
      async oldest => {
        const rows: (OrderAlert & AlertRow)[] = []
        for (let offset = 0; ; offset += 1000) {
          const result = await supabase.from('offline_orders').select(`id, created_at,
            orderNumber:list_data->>orderNumber, customerName:list_data->>customerName,
            status:list_data->>status, storeId:list_data->>storeId, source:list_data->>source,
            appOrderRef:list_data->>appOrderRef, purchaseId:list_data->>purchaseId,
            billKindForDisplay:list_data->>billKind, appIntakeKind:list_data->>appIntakeKind,
            appMarket:list_data->>appMarket, appExchangeRate:list_data->appExchangeRate,
            appPaymentRate:list_data->appPaymentRate, quote:list_data->quote,
            quoteEstimate:list_data->quoteEstimate, totalBill:list_data->totalBill, totalAmount:list_data->totalAmount`)
            .gte('created_at', new Date(oldest).toISOString()).order('created_at', { ascending: false }).order('id')
            .range(offset, offset + 999).abortSignal(AbortSignal.timeout(15000))
          if (result.error || !result.data) throw new Error(result.error?.message || 'No order data returned')
          rows.push(...result.data.map((row): OrderAlert & AlertRow => ({
            ...row,
            appMarket: row.appMarket === 'GB' ? 'GB' : undefined,
            appExchangeRate: alertRate(row.appExchangeRate),
            appPaymentRate: alertRate(row.appPaymentRate),
            quote: alertQuote(row.quote),
            quoteEstimate: typeof row.quoteEstimate === 'number' ? row.quoteEstimate : undefined,
            totalBill: typeof row.totalBill === 'number' ? row.totalBill : undefined,
            totalAmount: typeof row.totalAmount === 'number' ? row.totalAmount : undefined,
          })))
          if (result.data.length < 1000) break
        }
        return access.lockedStore ? rows.filter(row => (row.storeId || 'fc') === access.lockedStore) : rows
      },
      fresh => announceOrdersRef.current(fresh),
      error => {
        console.error('Could not check new orders:', error)
        setOrderAlertError('New-order alerts cannot refresh. Check your connection; alerts will retry automatically.')
      },
      () => setOrderAlertError(''),
    )
    const check = () => {
      void monitor.check()
    }
    check()
    const timer = window.setInterval(check, 20_000)
    window.addEventListener('focus', check)
    window.addEventListener('online', check)
    return () => {
      monitor.stop()
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      window.removeEventListener('online', check)
    }
  }, [access.lockedStore])

  // ── Expense CRUD ─────────────────────────────────────────────────────────────
  const addExpense = async (data: any) => {
    const { error } = await supabase.from('fc_expenses').insert({ id: crypto.randomUUID(), data: { ...data, storeId: offlineStoreId }, created_at: new Date().toISOString() })
    if (error) throw error
    await loadAll(true)
  }

  const deleteExpense = async (id: string) => {
    await supabase.from('fc_expenses').delete().eq('id', id)
    setExpenses(prev => prev.filter(e => e.id !== id))
  }

  const ensureCustomerForStore = async (requestedId: string | undefined, nameValue: string, phoneValue: string) => {
    const name = nameValue.trim()
    const phone = phoneValue.trim()
    if (requestedId) {
      const customer = customers.find(item => item.id === requestedId)
      if (!customer) throw new Error('Selected customer is not loaded. Refresh and select the correct customer.')
      return customer.id
    }
    return addCustomer({ name, phone })
  }

  // ── Order CRUD ───────────────────────────────────────────────────────────────
  const addReadymadeOrder = async (orderData: any) => {
    const customerId = await ensureCustomerForStore(orderData.customerId, orderData.customerName || '', orderData.phone || '')
    const response = await fetch('/api/fc/readymade', {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...orderData, customerId, storeId: offlineStoreId }),
    })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Could not record the store sale')
    await loadAll(true)
    return result.order
  }

  const addOrder = async (orderData: any) => {
    const { requestId = createUuid(), orderId = createUuid(), ...fields } = orderData
    const customerName = (orderData.customerName || '').trim()
    const customerPhone = (orderData.phone || orderData.customerPhone || '').trim()
    const customerId = customerName ? await ensureCustomerForStore(orderData.customerId, customerName, customerPhone) : orderData.customerId || ''
    const response = await fetch('/api/fc/orders', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'create', requestId, orderId, updates: operationsView({ ...fields, customerId, storeId: offlineStoreId }, userProfile) }) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Could not create order')
    await loadAll(true)
  }

  const cancelOrder = async (id: string, cancellation: any, expectedRevision: string | null) => {
    const { requestId, ...updates } = cancellation
    const response = await fetch('/api/fc/orders', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'cancel', orderId: id, requestId, expectedRevision, updates }) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Could not cancel order')
    await loadAll(true)
    setOrders(previous=>previous.map(order=>order.id===id ? result.order : order))
    return result.order
  }

  const updateOrder = async (id: string, updates: any, expectedRevision?: string | null) => {
    const { data: storedOrder, error: readError } = await supabase.from('offline_orders').select('data').eq('id', id).single()
    if (readError) throw readError
    const current = storedOrder.data || {}
    const workflowFields = ['status', 'trialDate', 'advancePaid', 'balanceDue', 'paymentProofs', 'qcImages', 'trialImages']
    const action = Object.keys(updates).every(field => workflowFields.includes(field)) ? 'workflow' : 'edit'
    const response = await fetch('/api/fc/orders', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action, requestId: createUuid(), orderId: id, updates: operationsView(updates, userProfile), expectedRevision: expectedRevision === undefined ? current.updatedAt || current.createdAt || null : expectedRevision }) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Could not save order')
    setOrders(prev => prev.map(order => order.id === id ? result.order : order))
    return result.order
  }

  // ── Customer CRUD ────────────────────────────────────────────────────────────
  const addCustomer = async (customerData: any): Promise<string> => {
    const signature = JSON.stringify({ storeId: offlineStoreId, ...customerData })
    if (!customerCreateRetry.current || customerCreateRetry.current.signature !== signature) {
      customerCreateRetry.current = { signature, customerId: createUuid(), requestId: createUuid() }
    }
    const response = await fetch('/api/fc/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'create', customerId: customerCreateRetry.current.customerId, requestId: customerCreateRetry.current.requestId, storeId: offlineStoreId, ...customerData }) })
    const result = await response.json()
    if (!response.ok) throw Object.assign(new Error(result.error || 'Customer was not created'), { code: result.code })
    customerCreateRetry.current = null
    await loadAll(true)
    return result.customer.id
  }

  const updateCustomer = async (id: string, updates: any) => {
    const current = customers.find(c => c.id === id) || {}
    const response = await fetch('/api/fc/customers', { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ action: 'update', customerId: id, updates, expectedRevision: current.customerRevision ?? current.revision ?? current.updatedAt, requestId: createUuid() }) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Customer changes were not saved')
    setCustomers(prev => prev.map(c => c.id === id ? result.customer : c))
  }

  // ── Price config ─────────────────────────────────────────────────────────────
  const savePrices = async (newPrices: typeof DEFAULT_PRICES) => {
    const legacyColumns = ['shirt', 'pant', 'suit', 'sherwani', 'kurta', 'kurta_pajama', 'jacket', 'blazer', 'waistcoat', 'other']
    const legacyValues = Object.fromEntries(legacyColumns.map(name => [name, Number(newPrices[name]?.basePrice) || 0]))
    const { error } = await supabase.from('offline_prices').upsert({
      id: 'config',
      data: newPrices,
      updated_at: new Date().toISOString(),
      ...legacyValues,
    })
    if (error) throw error
    setPrices(normalizePrices(newPrices, {}))
  }

  // ── FC Fabric CRUD ───────────────────────────────────────────────────────────
  const addFcFabric = async (data: any): Promise<string> => {
    const id = createUuid()
    const createdAt = new Date().toISOString()
    const draft = { ...data, ...(access.stockReceiptNeedsApproval ? { stockApprovalDraft: true } : {}), createdAt }
    const { error } = await supabase.from('fc_fabrics').insert({ id, store_id: offlineStoreId, data: draft, created_at: createdAt })
    if (error) throw error
    const item = { ...draft, id }
    setFcFabrics(previous => [item, ...previous.filter(row => row.id !== id)])
    stockCache.current.set(offlineStoreId, [item, ...(stockCache.current.get(offlineStoreId) || []).filter(row => row.id !== id)])
    return id
  }

  const updateFcFabric = async (id: string, updates: any) => {
    // Fetch full data (including imageUrl) before merging — list-state doesn't include imageUrl
    const { data: row, error: readError } = await supabase.from('fc_fabrics').select('data').eq('store_id', offlineStoreId).eq('id', id).maybeSingle()
    if (readError) throw readError
    if (!row) throw new Error('Item not found; refresh and try again')
    let current = (row as any).data || {}
    if (updates.itemType && updates.itemType !== (current.itemType || 'Fabric')) {
      const response = await fetch('/api/inventory/product-types', {
        method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ productId: id, storeId: offlineStoreId, name: updates.itemType,
          expectedType: current.itemType || 'Fabric', expectedVersion: current.stockGroupVersion ?? null }),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not change product type')
      if (!result.item || result.item.itemType !== updates.itemType) throw new Error('Product type change was not confirmed; refresh before retrying')
      current = result.item
      setFcFabrics(previous => previous.map(item => item.id === id || (current.stockGroupId && item.stockGroupId === current.stockGroupId)
        ? { ...item, itemType: current.itemType } : item))
    }
    // Never overwrite with an empty image or with the list's display link (/api/fc/readymade?image=...), which points back at this record.
    const safeUpdates = { ...updates }
    if (current.stockGroupId) {
      delete safeUpdates.name
      delete safeUpdates.itemType
      delete safeUpdates.sellingPrice
    }
    if ('imageUrl' in safeUpdates && (!safeUpdates.imageUrl || String(safeUpdates.imageUrl).startsWith('/api/'))) delete safeUpdates.imageUrl
    if (safeUpdates.quantity !== undefined && (current.itemType || 'Fabric') !== 'Fabric') {
      const breakdown = current.stockBreakdown || current.sizeBreakdown || {}
      const sizes = Object.keys(breakdown).filter(size => size !== 'quantity')
      if (!sizes.length) {
        const quantity = Math.max(0, Number(safeUpdates.quantity) || 0)
        safeUpdates.stockBreakdown = { quantity }
        safeUpdates.sizeBreakdown = { quantity }
      }
    }
    const { id: _id, ...merged } = { ...current, ...safeUpdates }
    let update = supabase.from('fc_fabrics').update({ data: merged }).eq('store_id', offlineStoreId).eq('id', id)
    // JSONB numeric equality treats 5 and 5.000 alike, unlike ->> text comparisons.
    const stockFields = ['itemType', 'stockGroupId', 'stockGroupVersion', 'stockMeters', 'quantity', 'stockBreakdown', 'sizeBreakdown']
    const expected: Record<string, unknown> = {}
    for (const field of stockFields) {
      if (current[field] == null) update = update.is(`data->>${field}`, null)
      else expected[field] = current[field]
    }
    update = update.contains('data', expected)
    const { data: saved, error: updateError } = await update.select('id')
    if (updateError) throw updateError
    if (!saved?.length) throw new Error('Stock or colour group changed while saving item details; refresh and try again')
    const renamed = String(merged.name || '').trim() !== String(current.name || '').trim()
    const skuChanged = String(merged.sku || '') !== String(current.sku || '')
    if (renamed || skuChanged) {
      const response = await fetch('/api/inventory/units', {
        method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_product_name', productId: id, itemName: String(merged.name || '').trim(), sku: String(merged.sku || ''), locationType: offlineStoreId }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Product saved, but barcode label names could not be synchronized. Reprint the existing labels after fixing access.')
    }
    setFcFabrics(prev => prev.map(f => f.id === id ? { ...f, ...safeUpdates } : f))
  }

  const deleteFcFabric = async (id: string) => {
    await supabase.from('fc_fabrics').delete().eq('store_id', offlineStoreId).eq('id', id)
    setFcFabrics(prev => prev.filter(f => f.id !== id))
  }


  const visibleTabs = [
    ...TABS.filter(tab => (access.isAdmin || tab.id !== 'tailor-floor') && (access.canSeeMoney || !['finance', 'prices', 'discounts'].includes(tab.id))
      && (access.canViewStoreFinance || tab.id !== 'finance')
      && (access.canManagePrices || tab.id !== 'prices')
      && (access.canManageDiscounts || tab.id !== 'discounts')
      && (access.canBrowseCustomers || tab.id !== 'customers')),
    ...(!isOfflineOperationsLead(userProfile) ? [{ id: 'approvals', label: access.canApprove ? 'Approvals' : 'My requests', icon: '✅' }] : []),
    ...(access.canRecordCash ? [{ id: 'cash', label: 'Cash count', icon: '💵' }] : []),
    ...(access.isAdmin ? [{ id: 'vendors', label: 'Vendors', icon: '🧾' }, { id: 'stock-insights', label: 'Stock insights', icon: '📈' }, { id: 'meta-sales', label: 'Meta sales', icon: '📣' }, { id: 'whatsapp', label: 'WhatsApp', icon: '💬' }] : []),
    ...(access.canManageTeam ? [{ id: 'team', label: 'Team', icon: '🧑‍🤝‍🧑' }] : []),
  ]

  // ── Render ───────────────────────────────────────────────────────────────────
  return (
    <div className="d-offline d-mode-enter min-h-screen pb-28" data-tab={activeTab} data-store={offlineStoreId}>
      <header className="d-topbar">
        <div className="d-topbar-row">
          <div className="d-brand-wrap">
            <p className="d-brand truncate">Poshakh</p><span className="d-live-badge">LIVE · REAL DATA</span>
                <p className="text-[11px] text-emerald-100">{offlineStoreId === 'fc' ? 'Poshakh FC' : 'Poshakh BR'} · {storeLoading ? 'Loading stock…' : `${fcFabrics.length} stock items`}</p>
          </div>
          {access.teamRole && access.allowedStores.length < 2 && <span className="rounded-full border border-lime-500/50 bg-emerald-950 px-3 py-1.5 text-xs font-bold text-lime-200">{userProfile?.name} · {access.teamRole === 'manager' ? 'Manager' : 'Staff'}</span>}
          {onOpenReadymades && <button type="button" onClick={onOpenReadymades} aria-label="Readymades" title="Readymades" className="px-readymades-btn flex h-10 shrink-0 items-center justify-center rounded-xl border border-lime-500/50 px-3 text-xs font-bold text-lime-200 hover:bg-emerald-950/40"><span aria-hidden="true">👗</span><span className="px-readymades-label">Readymades</span></button>}
          <OrderAlertControls onSoundReady={() => setOrderAlertDeliveryError('')} />
          <a href="/scan" title="Universal scanner" aria-label="Universal scanner" className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-700 text-emerald-100"><ScanLine className="h-5 w-5" /></a>
          <button type="button" aria-label="Refresh store data" title="Refresh store data" onClick={() => void refreshCurrentStore.current()} className="flex h-10 w-10 shrink-0 items-center justify-center rounded-lg border border-emerald-700 text-emerald-100"><RefreshCw className="h-5 w-5" /></button>
          {onExit ? <button type="button" onClick={onExit} aria-label="Back to main app" title="Back to main app" className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-emerald-600/50 px-3 text-emerald-100 transition hover:bg-emerald-950/40"><ArrowLeft className="h-4 w-4" /><span className="hidden text-xs font-bold sm:inline">Main app</span></button> : <button type="button" onClick={() => void logout()} disabled={isTransitioning} aria-label="Log out" title="Log out" className="flex h-10 shrink-0 items-center justify-center gap-2 rounded-xl border border-red-400/30 px-3 text-red-200 transition hover:bg-red-950/40 disabled:opacity-50"><LogOut className="h-4 w-4" /><span className="hidden text-xs font-bold sm:inline">Logout</span></button>}
        </div>
        {loadError && <p role="alert" className="mx-auto max-w-7xl px-3 py-2 text-sm text-red-200">{loadError} Previously loaded data may be out of date. Use Refresh store data.</p>}
        {(orderAlertError || orderAlertDeliveryError) && <p role="alert" className="mx-auto max-w-7xl px-3 py-2 text-sm text-amber-200">{orderAlertError || orderAlertDeliveryError}</p>}
      </header>

      {activeTab !== 'dashboard' && <nav aria-label="PoshakhFC sections" className="d-offline-tabs px-2 py-2">
        <div className="mx-auto flex max-w-7xl gap-1.5 overflow-x-auto p-1 sm:flex-wrap">
        {visibleTabs.map(tab => (
          <button
            key={tab.id}
            type="button"
            aria-current={activeTab === tab.id ? 'page' : undefined}
            onClick={() => setActiveTab(tab.id)}
            className={`inline-flex min-h-11 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-bold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-lime-400 ${
              activeTab === tab.id
                ? 'bg-lime-400 text-emerald-950 shadow-lg'
                : 'text-emerald-200 hover:bg-emerald-950 hover:text-white'
            }`}
          >
            <span aria-hidden="true" className="px-tab-icon">{tab.icon}</span>
            <span>{tab.label}</span>
          </button>
        ))}
        </div>
      </nav>}

      <main className="d-main mx-auto w-full max-w-7xl px-3 py-4 sm:px-6 sm:py-6" data-tab={activeTab}>
      {activeTab !== 'dashboard' && <section className="d-store-hero">
        <div>
          <h1>{{orders:'Store Orders','tailor-floor':'Tailor Floor',customers:'Customers',fabrics:'Store Stock',calendar:'Calendar',finance:'Store Finance',prices:'Service Prices',discounts:'Discounts & Offers',vendors:'Vendors','stock-insights':'Stock Insights','meta-sales':'Meta Store Sales',whatsapp:'WhatsApp',team:'Team',approvals:'Approvals',cash:'Cash Count'}[activeTab] || (offlineStoreId === 'fc' ? 'FC Road' : 'Baner')}</h1>
          <p className="d-sub">{{orders:'Product bills + tailoring orders, taken to delivered.','tailor-floor':'Drag a job across stages.',customers:'Segments first, then people.',fabrics:'FC/Baner fabrics, readymades, sarees, variations and incoming transfers.',calendar:'Trials and due dates.',finance:'Collected, outstanding, margin, settlements.',prices:'Tailoring products and add-ons, named.',discounts:'Offers, applied at billing.',vendors:'Swipe left to reveal Pay.','stock-insights':'What is moving, what is stuck.','meta-sales':'Store sales sent to Meta.',whatsapp:'Customer updates.',team:'Approvals, cash, payouts.',approvals:'Approve or reject requests.',cash:'Count the drawer.'}[activeTab] || 'Same store data, new layout.'} · {offlineStoreId === 'fc' ? 'FC Road' : 'Baner'}</p>
        </div>
        <div className="d-store-actions">
          {!(access.teamRole && access.allowedStores.length < 2) && (
            <div className="px-seg" role="tablist" aria-label="Choose store">
              <button type="button" role="tab" aria-selected={offlineStoreId === 'fc'} className={offlineStoreId === 'fc' ? 'on' : ''} onClick={() => switchStore('fc')}>FC Road</button>
              <button type="button" role="tab" aria-selected={offlineStoreId === 'br'} className={offlineStoreId === 'br' ? 'on' : ''} onClick={() => switchStore('br')}>Baner</button>
            </div>
          )}
          <div className="d-hero-buttons">
            {activeTab !== 'orders' && <button type="button" className="d-cta" onClick={() => setActiveTab('orders')}>+ New bill</button>}
            <button type="button" onClick={() => setActiveTab('fabrics')}>Stock</button>
            <a href="/scan">Scan</a>
          </div>
        </div>
      </section>}
      {activeTab === 'fabrics' && <IncomingTransfers storeId={offlineStoreId} onReceived={() => void loadAll(true, offlineStoreId, true)} />}
      {activeTab === 'tailor-floor' && access.isAdmin && <>
        <TailoringQueue key={`floor-${offlineStoreId}`} storeId={offlineStoreId} orders={orders} floor={{ isAdmin: access.isAdmin, revision: floorRevision }} onOpen={order => setFloorOrder({ id: order.id })} />
        <FCOrders key={`floor-orders-${offlineStoreId}`} orderOnly orders={orders} customers={customers} prices={prices} fcFabrics={fcFabrics}
          onCancelOrder={cancelOrder} onAddOrder={addOrder} onUpdateOrder={updateOrder}
          userProfile={userProfile ?? { name: 'FC', role: 'fc' }} offlineStoreId={offlineStoreId} onlineOutfits={onlineOutfits}
          initialOrder={floorOrder} onInitialOrderOpened={() => setFloorOrder(null)}
          onRefresh={async () => { setFloorRevision(value => value + 1); await loadAll(true, offlineStoreId) }} />
      </>}
      {loading ? (
        <div className="flex flex-col items-center justify-center py-20 gap-3">
          <div className="w-8 h-8 border-4 border-lime-400 border-t-transparent rounded-full animate-spin" />
          <p className="text-xs text-emerald-300">Loading PoshakhFC data...</p>
        </div>
      ) : (
        <>
          {activeTab === 'dashboard' && (
            <StoresHome
              allOrders={allOrders}
              customers={customers}
              prices={prices}
              stockItems={fcFabrics}
              currentStore={offlineStoreId}
              lockedStore={access.lockedStore}
              hideMoney={!access.canSeeMoney}
              hideRevenue={!access.canSeeRevenue}
              subnav={visibleTabs}
              onSelectStore={switchStore}
              onGoTab={setActiveTab}
              onOpenOrder={(id, store) => { if (store !== offlineStoreId && !access.lockedStore) switchStore(store); setCustomerOrder({ id }); setActiveTab('orders') }}
              onNewBill={() => setActiveTab('orders')}
            />
          )}
          {activeTab === 'orders' && (
            <>
            {readymadeError && <p role="alert" className="mb-3 text-sm text-red-300">{readymadeError}</p>}
            <FCOrders
              onCancelOrder={cancelOrder}
              orders={orders}
              customers={customers}
              prices={prices as any}
              fcFabrics={fcFabrics}
              onAddOrder={addOrder}
              onUpdateOrder={updateOrder}
              userProfile={userProfile ?? { name: 'FC', role: 'fc' }}
              onRefresh={loadAll}
              initialOrder={customerOrder}
              onInitialOrderOpened={() => setCustomerOrder(null)}
              onlineOutfits={onlineOutfits}
              onAddReadymadeOrder={addReadymadeOrder}
              offlineStoreId={offlineStoreId}
            />
            </>
          )}
          {activeTab === 'customers' && access.canBrowseCustomers && (
            <FCCustomers
              customers={customers}
              orders={orders}
              prices={prices as any}
              onAddCustomer={addCustomer}
              onUpdateCustomer={updateCustomer}
              onRefresh={loadAll}
              canEdit={['owner','admin','fc'].includes(userProfile?.role || 'fc')}
              canLink={canManageOfflineOperations(userProfile)}
              canMerge={access.isAdmin}
              canSeeRevenue={access.canSeeRevenue}
              onStartBill={(kind: BillKind, customer: CustomerProfile, relatedOrder?: CustomerOrder) => setCustomerBill({ kind, customer, relatedOrder })}
              onOpenOrder={(order: CustomerOrder) => { setCustomerOrder(order); setActiveTab('orders') }}
            />
          )}
          {activeTab === 'fabrics' && (
            <>
            {fcFabricsError && <p role="alert" className="mb-3 rounded-lg border border-red-800 bg-red-950/40 p-3 text-sm text-red-200">Could not load {offlineStoreId === 'fc' ? 'Poshakh FC' : 'Poshakh BR'} stock: {String(fcFabricsError)}</p>}
            <div className="mb-3 flex items-center justify-between gap-2">
              <p className="text-xs text-emerald-300">{storeLoading ? `Loading ${offlineStoreId === 'fc' ? 'Poshakh FC' : 'Poshakh BR'} stock…` : ''}</p>
              <div className="flex flex-wrap justify-end gap-2">
                <button type="button" disabled={storeLoading || !!fcFabricsError || !fcFabrics.length} onClick={() => exportStockCsv()} className="min-h-10 rounded-lg border border-emerald-700 bg-emerald-950 px-3 text-xs font-bold text-emerald-100 disabled:opacity-40">Export CSV</button>
                <button type="button" disabled={storeLoading || !!fcFabricsError || !fcFabrics.length} onClick={() => exportStockCsv(true)} className="min-h-10 rounded-lg border border-emerald-700 bg-emerald-950 px-3 text-xs font-bold text-emerald-100 disabled:opacity-40">Export with quantities</button>
                <button type="button" disabled={storeLoading || !!fcFabricsError || !fcFabrics.length} onClick={() => exportStockCsv(true, true)} className="min-h-10 rounded-lg border border-emerald-700 bg-emerald-950 px-3 text-xs font-bold text-emerald-100 disabled:opacity-40">Export product summary</button>
              </div>
            </div>
            <p className="mb-3 text-xs text-emerald-300">Exports are sorted A-Z. Fabric prices are per 2.5 metres; suit sets and other piece items use piece prices. Quantity exports list each variation; summaries combine variation totals without joining different fabric leftovers into one piece.</p>
            {stockExportError && <p role="alert" className="mb-3 text-sm text-red-200">{stockExportError}</p>}
            <FCFabrics
              key={offlineStoreId}
              fabrics={fcFabrics}
              onlineOutfits={onlineOutfits}
              onlineFabrics={onlineFabrics}
              showOnlineCatalogue={!isScopedStoreAccount(userProfile)}
              storeId={offlineStoreId}
              isAdmin={['admin', 'owner'].includes(userProfile?.role || '')}
              canManageStock={canManageOfflineOperations(userProfile)}
              canViewCosts={access.canViewStoreFinance}
              hideMoney={!access.canViewStoreFinance}
              canManualDiscount={access.canManualDiscount}
              manualDiscountLimit={access.manualDiscountLimit}
              onRefresh={loadAll}
              onAdd={addFcFabric}
              onUpdate={updateFcFabric}
              onDelete={deleteFcFabric}
            />
            </>
          )}
          {activeTab === 'calendar' && (
            <FCCalendar orders={orders.filter(order=>order.status!=='Cancelled')} />
          )}
          {activeTab === 'finance' && access.canViewStoreFinance && (
            <>
            {['admin', 'owner'].includes(userProfile?.role || '') && <div className="mb-4"><ProfitPerSale store={offlineStoreId} /></div>}
            <FCFinance
              orders={orders}
              storeId={offlineStoreId}
              canRecordSettlements={access.isAdmin}
              canViewProfit={access.canViewStoreFinance}
              canManageExpenses={!isOfflineStoreLead(userProfile)}
              prices={prices}
              onPricesChanged={(service: string, charge: number) => setPrices(previous => ({
                ...previous, [service]: { ...previous[service], basePrice: charge, addons: previous[service]?.addons || {} },
              }))}
              expenses={expenses}
              onAddExpense={addExpense}
              onDeleteExpense={deleteExpense}
              onOpenOrder={(order: CustomerOrder) => setFinanceOrder({ id: order.id })}
            />
            <FCOrders
              key={offlineStoreId}
              orderOnly
              onCancelOrder={cancelOrder}
              orders={orders}
              customers={customers}
              prices={prices}
              fcFabrics={fcFabrics}
              onAddOrder={addOrder}
              onUpdateOrder={updateOrder}
              userProfile={userProfile ?? { name: 'FC', role: 'fc' }}
              onRefresh={loadAll}
              initialOrder={financeOrder}
              onInitialOrderOpened={() => setFinanceOrder(null)}
              onlineOutfits={onlineOutfits}
              onAddReadymadeOrder={addReadymadeOrder}
              offlineStoreId={offlineStoreId}
            />
            </>
          )}
          {activeTab === 'prices' && access.canManagePrices && (
            <FCPrices prices={prices} onSave={savePrices} />
          )}
          {activeTab === 'discounts' && access.canManageDiscounts && <FCDiscounts canManage={access.canManageDiscounts} />}
          {activeTab === 'vendors' && access.isAdmin && <PurchaseInvoices />}
          {activeTab === 'stock-insights' && access.isAdmin && <StockInsights storeId={offlineStoreId} />}
          {activeTab === 'meta-sales' && access.isAdmin && <MetaStoreSales />}
          {activeTab === 'whatsapp' && access.isAdmin && <WhatsAppUpdates />}
          {activeTab === 'approvals' && !isOfflineOperationsLead(userProfile) && <ApprovalsPanel canApprove={access.canApprove} onChanged={() => void loadAll(true, offlineStoreId, true)} />}
          {activeTab === 'cash' && access.canRecordCash && <ShiftCashPanel storeId={offlineStoreId} isAdmin={canManageOfflineOperations(userProfile)} />}
          {activeTab === 'team' && access.canManageTeam && <TeamPanel />}
        </>
      )}
      </main>
      <nav aria-label="Store navigation" className="d-mobile-nav lg:hidden">
        {([['dashboard','Home'],['orders','Orders'],['tailor-floor','Tailor'],['customers','Customers'],['fabrics','Stock']] as const).filter(([id]) => id !== 'tailor-floor' || access.isAdmin).filter(([id]) => id !== 'customers' || access.canBrowseCustomers).map(([id,label]) => (
          <button key={id} type="button" onClick={() => setActiveTab(id)} className={activeTab === id ? 'd-nav-active' : ''}><span>{label}</span></button>
        ))}
        <button type="button" onClick={() => window.scrollTo({ top: 0, behavior: 'smooth' })}><span>More</span></button>
      </nav>
      <NewOrderToasts alerts={orderAlerts} showMoney={access.canSeeMoney} onOpen={order => openAlertRef.current(order)} onDismiss={dismissAlert} />
      {customerBill && access.canBrowseCustomers && <UnifiedCheckout key={`customer-${customerBill.customer.id}-${customerBill.kind}-${customerBill.relatedOrder?.id || ''}`} billKind={customerBill.kind} initialCustomer={customerBill.customer} relatedProductOrder={customerBill.relatedOrder} productOrders={orders} stock={fcFabrics} customers={customers} prices={prices} storeId={offlineStoreId} canManualDiscount={access.canManualDiscount} manualDiscountLimit={access.manualDiscountLimit} onClose={() => setCustomerBill(null)} onSaved={async () => { await loadAll(true, offlineStoreId, true) }} onAddTailoring={order => setCustomerBill({ kind: 'tailoring', customer: { ...customerBill.customer, id: order.customerId || customerBill.customer.id }, relatedOrder: order })} />}
    </div>
  )
}
