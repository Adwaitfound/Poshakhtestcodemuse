'use client'

import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { flushSync } from 'react-dom'
import { supabase } from '@/lib/supabase'
import { FABRICS_TABLE, ORDERS_TABLE, DEFAULT_ORDER_COSTS, isOwner } from '@/lib/utils'
import { useAuth } from '@/context/AuthProvider'
import LoginScreen from '@/components/LoginScreen'
import TabBoundary from '@/components/TabBoundary'
import {
  HomeIcon, BoxIcon, ClipboardIcon, TableIcon, LogOutIcon,
  ShoppingBagIcon, UsersIcon, TruckIcon, TrendingUpIcon, ShieldIcon,
  MenuIcon, RefreshIcon, ClockIcon,
  type TabConfig,
} from '@/components/Icons'
const Dashboard = React.lazy(() => import('@/components/Dashboard'))
const Inventory = React.lazy(() => import('@/components/Inventory'))
const Orders = React.lazy(() => import('@/components/Orders'))
const Customers = React.lazy(() => import('@/components/Customers'))
const Vendors = React.lazy(() => import('@/components/Vendors'))
const PurchaseInvoices = React.lazy(() => import('@/components/PurchaseInvoices'))
const SalesTrends = React.lazy(() => import('@/components/SalesTrends'))
const MoneyTruth = React.lazy(() => import('@/components/MoneyTruth'))
const StockHistory = React.lazy(() => import('@/components/StockHistory'))
const IntegrationsSettings = React.lazy(() => import('@/components/IntegrationsSettings'))
const OnlineSkuMaster = React.lazy(() => import('@/components/OnlineSkuMaster'))
const Samples = React.lazy(() => import('@/components/Samples'))
const AddItem = React.lazy(() => import('@/components/AddItem'))
import BarcodeScanListener from '@/components/BarcodeScanListener'
import InventoryUnitScanModal from '@/components/InventoryUnitScanModal'
import BatchScanPanel, { type BatchScanEntry } from '@/components/BatchScanPanel'
import { parseBarcodeData } from '@/lib/barcodeParser'
import { detectPlatform } from '@/lib/utils'
import { useNotification } from '@/context/NotificationProvider'
import QRCode from 'qrcode'
import type { OnlineSkuVariant, OnlineSkuChannel } from '@/lib/online-sku'
import { MASTER_OFFLINE_PAUSED } from '@/lib/offline-maintenance'
import OfflineMaintenance from '@/components/OfflineMaintenance'
const OperationsWorkspace = React.lazy(() => import('@/components/OperationsWorkspace'))
import { isOperationsManager } from '@/lib/team-access'

const OfflineStoreLazy = React.lazy(() => import('@/components/OfflineStore'))
const FBADashboardLazy = React.lazy(() => import('@/components/FBADashboard'))
const TailorFloorDashboardLazy = React.lazy(() => import('@/components/readymade/TailorFloorDashboard'))
const ShippingStatsLazy = React.lazy(() => import('@/components/ShippingStats'))

// ──── Supabase snake_case → camelCase normalizers ────
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function PurchaseAlerts({ onOpen }: { onOpen: () => void }) {
  const [summary, setSummary] = useState<{ pendingCosts: number; overdueCount: number; overdueAmount: number } | null>(null)
  useEffect(() => {
    void fetch('/api/purchase-invoices?summary=1', { credentials: 'include', cache: 'no-store' }).then(response => response.ok ? response.json() : null).then(setSummary).catch(() => {})
  }, [])
  if (!summary || (!summary.pendingCosts && !summary.overdueCount)) return null
  const total = summary.pendingCosts + summary.overdueCount
  return (
    <button type="button" onClick={onOpen} role="status" className="px-alerts" style={{display:'block',width:'100%',textAlign:'left',border:0,cursor:'pointer',font:'inherit'}}>
      <span className="px-alert-num">{total}</span>
      <b>Purchase Alerts</b>
      <small>Vendor bills needing action{summary.pendingCosts > 0 ? ` · ${summary.pendingCosts} piece${summary.pendingCosts === 1 ? '' : 's'} need a purchase cost` : ''}{summary.overdueCount > 0 ? ` · ${summary.overdueCount} overdue (₹${Math.round(summary.overdueAmount).toLocaleString('en-IN')})` : ''}</small>
    </button>
  )
}

function VendorsTab({ isAdmin, children }: { isAdmin: boolean; children: React.ReactNode }) {
  const [view, setView] = useState<'invoices' | 'vendors'>(isAdmin ? 'invoices' : 'vendors')
  if (!isAdmin) return <>{children}</>
  return (
    <div className="space-y-4">
      <div role="tablist" aria-label="Vendors view" className="px-seg">
        {([['invoices', 'Invoices & payables'], ['vendors', 'Vendors & fabric orders']] as const).map(([key, text]) => (
          <button key={key} role="tab" aria-selected={view === key} type="button" onClick={() => setView(key)} className={view === key ? 'on' : ''}>{text}</button>
        ))}
      </div>
      {view === 'invoices' ? <React.Suspense fallback={<p className="text-lime-300">Loading invoices…</p>}><PurchaseInvoices /></React.Suspense> : children}
    </div>
  )
}

function normalizeOrder(o: any): any {
  if (!o) return o
  return {
    ...o,
    orderNumber:           o.orderNumber           ?? o.order_number,
    customerName:          o.customerName          ?? o.customer_name,
    outfitName:            o.outfitName            ?? o.outfit_name,
    outfitId:              o.outfitId              ?? o.outfit_id,
    fabricId:              o.fabricId              ?? o.fabric_id,
    fabricName:            o.fabricName            ?? o.fabric_name,
    imageUrl:              o.imageUrl              ?? o.image_url,
    finalSellingPrice:     o.finalSellingPrice      ?? o.final_selling_price,
    sellingPrice:          o.sellingPrice          ?? o.selling_price,
    orderTotal:            o.orderTotal            ?? o.order_total,
    paymentMethod:         o.paymentMethod         ?? o.payment_method,
    acquisitionCost:       o.acquisitionCost       ?? o.acquisition_cost,
    codCharge:             o.codCharge             ?? o.cod_charge,
    shippingCost:          o.shippingCost          ?? o.shipping_cost,
    deliveryCost:          o.deliveryCost          ?? o.delivery_cost,
    stitchingCost:         o.stitchingCost         ?? o.stitching_cost,
    fabricCost:            o.fabricCost            ?? o.fabric_cost,
    otherExpenses:         o.otherExpenses         ?? o.other_expenses,
    productionCostPerPiece:o.productionCostPerPiece?? o.production_cost_per_piece,
    codRemittanceDate:     o.codRemittanceDate      ?? o.cod_remittance_date,
    cutAmount:             o.cutAmount             ?? o.cut_amount,
    usedByEmail:           o.usedByEmail           ?? o.used_by_email,
    dateString:            o.dateString            ?? o.date_string,
    createdAt:             o.createdAt             ?? o.created_at,
    // Platform: use existing, or infer from source
    platform: o.platform || o.source
      ? (() => {
          const p = (o.platform || '').trim()
          const src = (o.source || '').toLowerCase()
          if (p === 'Shopify' || p === 'Shopdeck' || p === 'Myntra' || p === 'Amazon') return p
          if (p.toLowerCase().includes('shopdeck') || src.includes('shopdeck')) return 'Shopdeck'
          if (p.toLowerCase().includes('myntra') || src.includes('myntra')) return 'Myntra'
          if (p.toLowerCase().includes('amazon') || src.includes('amazon')) return 'Amazon'
          if (p.toLowerCase().includes('shopify') || src.includes('shopify')) return 'Shopify'
          if (src.includes('shiprocket')) return 'Shopdeck'
          if (p) return p
          return 'Other'
        })()
      : 'Other',
  }
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function normalizeInventoryItem(d: any): any {
  if (!d) return d
  return {
    ...d,
    sellingPrice:              d.sellingPrice              ?? d.selling_price,
    currentLength:             d.currentLength             ?? d.current_length,
    costPerMeter:              d.costPerMeter              ?? d.cost_per_meter,
    lengthRequiredPerOutfit:   d.lengthRequiredPerOutfit   ?? d.length_required_per_outfit,
    parentFabricId:            d.parentFabricId            ?? d.parent_fabric_id,
    stitchingCost:             d.stitchingCost             ?? d.stitching_cost,
    reorderPoint:              d.reorderPoint              ?? d.reorder_point,
    stockBreakdown:            d.stockBreakdown            ?? d.stock_breakdown,
    imageUrl:                  d.imageUrl                  ?? d.image_url,
    createdAt:                 d.createdAt                 ?? d.created_at,
    fabricId:                  d.fabricId                  ?? d.fabric_id,
    vendorId:                  d.vendorId                  ?? d.vendor_id,
    vendorName:                d.vendorName                ?? d.vendor_name,
    manualSoldCount:           d.manualSoldCount            ?? d.manual_sold_count,
    barcodeData:               d.barcodeData               ?? d.barcode_data,
    outfitId:                  d.outfitId                  ?? d.outfit_id,
  }
}

export default function HomePage() {
  const { userProfile: authProfile, logout, isTransitioning, loading: authLoading } = useAuth()
  // The single Master Offline manager also works Readymades, using the Readymade staff screens with costs hidden.
  const isTeamManager = authProfile?.role === 'fc' && authProfile?.teamRole === 'manager'
  const [managerReadymades, setManagerReadymades] = useState(false)
  useEffect(() => { if (!isTeamManager) setManagerReadymades(false) }, [isTeamManager])
  const userProfile = useMemo(
    () => (!MASTER_OFFLINE_PAUSED && isTeamManager && managerReadymades && authProfile ? { ...authProfile, role: 'staff' as const } : authProfile),
    [authProfile, isTeamManager, managerReadymades],
  )
  const { notify } = useNotification()
  const [activeTab, setActiveTab] = useState('home')
  const [showMobileMenu, setShowMobileMenu] = useState(false)
  // ──── Add Item modal (from Inventory tab) ────
  const [showAddItem, setShowAddItem] = useState(false)
  // ──── Global batch scan state ────
  const [batchMode, setBatchMode] = useState(false)
  const [batchScannedOrders, setBatchScannedOrders] = useState<BatchScanEntry[]>([])
  // Keep a ref in sync so the physical scanner handler (which fires rapidly in
  // quick bursts) always sees the latest list, avoiding stale-closure duplicates
  const batchScannedOrdersRef = useRef<BatchScanEntry[]>([])
  useEffect(() => { batchScannedOrdersRef.current = batchScannedOrders }, [batchScannedOrders])
  const [batchScanPlatform, setBatchScanPlatform] = useState('auto')
  const [showScanQR, setShowScanQR] = useState(false)
  const [tailorSavePending, setTailorSavePending] = useState(false)
  const [scanQRDataUrl, setScanQRDataUrl] = useState('')
  const [scannedInventoryUnit, setScannedInventoryUnit] = useState<{ barcode: string; unit: any | null; events: any[] }>({ barcode: '', unit: null, events: [] })
  const [storeMode, setStoreMode] = useState<'readymade' | 'poshakhfc' | 'fba'>(() => {
    if (typeof window !== 'undefined') {
      const saved = localStorage.getItem('poshakh-store-mode')
      return saved === 'poshakhfc' || saved === 'fba' ? saved : 'readymade'
    }
    return 'readymade'
  })
  const workspacePaused = MASTER_OFFLINE_PAUSED && (userProfile?.role === 'fc' || (userProfile?.role === 'admin' && storeMode === 'poshakhfc'))

  // Preload the Stores chunk so Readymade ⇄ Stores slides with no loading flash.
  useEffect(() => {
    if (userProfile?.role !== 'admin') return
    const idle = (window as any).requestIdleCallback as ((cb: () => void) => number) | undefined
    const preload = () => { void import('@/components/OfflineStore') }
    if (idle) idle.call(window, preload); else { const t = setTimeout(preload, 1200); return () => clearTimeout(t) }
  }, [userProfile?.role])

  const switchStoreMode = (mode: 'readymade' | 'poshakhfc' | 'fba') => {
    if (tailorSavePending) { notify.error('Retry the pending Tailor production save before switching stores.'); return }
    const apply = () => {
      setStoreMode(mode)
      if (typeof window !== 'undefined') localStorage.setItem('poshakh-store-mode', mode)
    }
    // Safari requires startViewTransition to be called on the Document
    // instance itself — extracting it into a variable loses the receiver
    // and throws "Can only call Document.startViewTransition on instances
    // of Document", crashing the whole app. Always call it as a method of
    // document, and fall back to a plain switch if anything goes wrong.
    const doc = document as any
    if (typeof doc.startViewTransition === 'function' && !window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      try {
        const transition = doc.startViewTransition(() => flushSync(apply))
        // Swallow skipped/aborted transitions so they never surface as errors.
        transition?.ready?.catch?.(() => {})
        transition?.finished?.catch?.(() => {})
        transition?.updateCallbackDone?.catch?.(() => {})
      } catch {
        apply()
      }
    } else apply()
  }

  // Track last successful data load timestamp to avoid redundant re-fetches
  const lastLoadRef = useRef<number>(0)

  // ──── Data state ────
  /* eslint-disable @typescript-eslint/no-explicit-any */
  const [inventoryItems, setInventoryItems] = useState<any[]>([])
  const [allOrders, setAllOrders] = useState<any[]>([])
  const [ordersHasMore, setOrdersHasMore] = useState(false)
  const [ordersLoadingMore, setOrdersLoadingMore] = useState(false)
  const [vendors, setVendors] = useState<any[]>([])
  const [productionBatches, setProductionBatches] = useState<any[]>([])
  const [onlineSkuVariants, setOnlineSkuVariants] = useState<OnlineSkuVariant[]>([])
  const [onlineSkuChannels, setOnlineSkuChannels] = useState<OnlineSkuChannel[]>([])
  const [onlineSkuError, setOnlineSkuError] = useState('')
  const onlineInventoryItems = useMemo(() => inventoryItems.map(item => ({
    ...item, onlineSkus: onlineSkuVariants.filter(variant => variant.product_id === item.id),
  })), [inventoryItems, onlineSkuVariants])
  /* eslint-enable @typescript-eslint/no-explicit-any */

  // Exclude base64 image columns from bulk selects — they cause statement timeouts
  const FABRICS_META = 'id, name, type, productCategory, sellingPrice, stockBreakdown, currentLength, costPerMeter, lengthRequiredPerOutfit, parentFabricId, stitchingCost, reorderPoint, vendorId, vendorName, fabricId, barcodeData, manualSoldCount, outfitId, source, notes, createdAt, location, sku, unit, websiteProductName, actualCostPerMeter, fromSample, sampleId, otherCosts, purchaseDate, transportCost, updatedAt, currentOrderStatus, totalLength, invoiceNumber, linkedVendors, productionCostPerPiece, createdBy'
  const ORDERS_META = 'id, orderNumber, customerName, outfitName, outfitId, fabricId, fabricName, size, status, platform, source, notes, phone, address, city, state, discount, sellingPrice, finalSellingPrice, orderTotal, paymentMethod, acquisitionCost, codCharge, shippingCost, deliveryCost, stitchingCost, fabricCost, otherExpenses, productionCostPerPiece, cutAmount, quantity, codRemittanceDate, usedByEmail, returnedAt, createdAt, created_at, deductStock, updatedAt, orderType, fabricCostPerPiece, stitchingCostPerPiece, profitPerPiece, returnCost, returnReason, orderDate, shippedDate, awbNumber, courierName, email, sequenceNumber, returnedQuantity, amount, fulfillmentStatus, importedAt, subtotal, orderId, tax, items, paid, shopifyOrderId, customerEmail, paymentMode, shipping, customerCity, customerPhone, customerState'
  const BATCHES_META = 'id, name, status, notes, createdAt, created_at, outfitId, outfitName, fabricId, fabricName, fabricUsed, fabricCostPerMeter, fabricPerPiece, estimatedPieces, actualFabricPerPiece, variance, sizeBreakdown, totalPieces, receivedBreakdown, totalReceivedPieces, stitchingCostTotal, stitchingCostPerPiece, accessoriesCostTotal, accessoriesCostPerPiece, packagingCostTotal, packagingCostPerPiece, otherProductionCostsTotal, otherCostPerPiece, fabricCostPerPiece, totalCostPerPiece, tailorName, sentDate, receivedDate, vendorId, vendorName, updatedAt, fabricActualCostPerMeter, variancePercent'

  // ──── Global physical barcode scanner handler ────
  const handleGlobalBarcodeScanned = useCallback(async (rawBarcodeData: string) => {
    const barcode = rawBarcodeData.trim()
    if (!barcode) return
    let orderBarcode = barcode

    try {
      const response = await fetch(`/api/barcode/lookup?barcode=${encodeURIComponent(barcode)}`)
      if (response.ok) {
        const result = await response.json()
        if (result.kind === 'physical_unit') {
          setScannedInventoryUnit({ barcode: result.unit.barcode, unit: result.unit, events: result.events || [] })
          return
        }
        if (!batchMode) {
          window.location.href = '/scan'
          return
        }
        if (result.kind !== 'order') {
          notify.error('This is a stock code. Open the Universal scanner to inspect or change stock.')
          return
        }
        orderBarcode = result.order.orderNumber || barcode
      }
      if (!response.ok && response.status !== 404) {
        notify.error('Could not look up this physical barcode')
        return
      }
    } catch {
      notify.error('Could not connect to the inventory barcode service')
      return
    }

    if (!batchMode) {
      setScannedInventoryUnit({ barcode, unit: null, events: [] })
      return
    }

    try {
      const parsed = parseBarcodeData(orderBarcode)
      const rawOrderNum = parsed.orderNumber || ''
      const cleanOrderNum = rawOrderNum.replace(/^#/, '')
      const detectedPlatform = batchScanPlatform === 'auto'
        ? (detectPlatform(rawOrderNum) || 'Shopify')
        : batchScanPlatform

      const { data: existing } = await supabase
        .from('production_orders')
        .select('id')
        .ilike('orderNumber', cleanOrderNum)
        .limit(1)

      const alreadyInBatch = batchScannedOrdersRef.current.find(
        b => b.orderNumber.replace(/^#/, '') === cleanOrderNum
      )

      if ((existing && existing.length > 0) || alreadyInBatch) {
        setBatchScannedOrders(prev => [...prev, {
          orderNumber: rawOrderNum,
          customerName: parsed.customerName || '',
          platform: detectedPlatform,
          sellingPrice: parsed.totalPrice,
          status: 'duplicate',
        }])
        notify.warning(`Duplicate: ${rawOrderNum}`)
        return
      }

      const parsedPrice = parseFloat(String(parsed.totalPrice || '0').replace(/[^\d.]/g, '')) || 0
      const firstItem = parsed.items?.[0]
      const { error: insertError } = await supabase.from('production_orders').insert({
        id: crypto.randomUUID(),
        orderNumber: rawOrderNum,
        customerName: parsed.customerName || '',
        phone: parsed.phone || '',
        address: parsed.address || '',
        outfitName: firstItem?.name || '',
        size: firstItem?.size || 'M',
        quantity: parsed.quantity || 1,
        items: parsed.items?.length ? parsed.items.map(i => `${i.name}${i.size ? ` (${i.size})` : ''}${i.quantity > 1 ? ` x${i.quantity}` : ''}`).join(', ') : '',
        status: 'Ready to Ship',
        sellingPrice: parsedPrice,
        finalSellingPrice: parsedPrice,
        paymentMethod: 'Prepaid',
        platform: detectedPlatform,
        // Default cost fields (shared constant so scan/manual/FC flows stay consistent)
        acquisitionCost: DEFAULT_ORDER_COSTS.acquisitionCost,
        stitchingCost: DEFAULT_ORDER_COSTS.stitchingCost,
        fabricCost: DEFAULT_ORDER_COSTS.fabricCost,
        deliveryCost: DEFAULT_ORDER_COSTS.deliveryCost,
        shippingCost: DEFAULT_ORDER_COSTS.shippingCost,
        codCharge: DEFAULT_ORDER_COSTS.codCharge,
        notes: 'Batch scanned',
        usedByEmail: userProfile?.name || '',
        createdAt: new Date().toISOString(),
        updatedAt: new Date().toISOString(),
      })

      if (insertError) {
        setBatchScannedOrders(prev => [...prev, {
          orderNumber: rawOrderNum,
          customerName: parsed.customerName || '',
          platform: detectedPlatform,
          sellingPrice: parsed.totalPrice,
          status: 'error',
          error: insertError.message,
        }])
        notify.error(`Error: ${rawOrderNum}`)
      } else {
        setBatchScannedOrders(prev => [...prev, {
          orderNumber: rawOrderNum,
          customerName: parsed.customerName || '',
          platform: detectedPlatform,
          sellingPrice: parsed.totalPrice,
          status: 'created',
        }])
        notify.success(`\u2713 Created: ${rawOrderNum}`)
        await loadAllData()
      }
    } catch (err) {
      console.error('Global barcode scan error:', err)
      notify.error('Failed to parse barcode')
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [batchMode, batchScanPlatform, batchScannedOrders, userProfile])

  const loadAllData = useCallback(async () => {
    try {
      const [inv, ord, vend, batches, skuResponse] = await Promise.all([
        supabase.from(FABRICS_TABLE).select(FABRICS_META),
        supabase.from(ORDERS_TABLE).select(ORDERS_META).order('created_at', { ascending: false, nullsFirst: false }).range(0, 499),
        supabase.from('vendors').select('*'),
        supabase.from('production_batches').select(BATCHES_META),
        fetch('/api/online-sku-master/catalogue').catch(() => null),
      ])
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      setInventoryItems((inv.data || []).filter((d: any) => d && d.name).map(normalizeInventoryItem))
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      setAllOrders((ord.data || []).filter((d: any) => d && (d.orderNumber || d.order_number || d.customerName || d.customer_name)).map(normalizeOrder))
      setOrdersHasMore((ord.data || []).length >= 500)
      setVendors(vend.data || [])
      setProductionBatches(batches.data || [])
      const skuData = skuResponse ? await skuResponse.json().catch(() => ({})) : {}
      if (!skuResponse?.ok) {
        setOnlineSkuVariants([])
        setOnlineSkuChannels([])
        setOnlineSkuError(skuData.error || 'Could not load online standard SKUs. Legacy identifiers are still shown.')
      } else {
        setOnlineSkuVariants(skuData.variants)
        setOnlineSkuChannels(skuData.channels)
        setOnlineSkuError('')
      }
      lastLoadRef.current = Date.now()
    } catch (e) {
      console.error('Error loading data:', e)
      setOnlineSkuError('Could not refresh online catalogue identifiers. Retry Refresh before relying on SKU mappings.')
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  const loadMoreOrders = useCallback(async () => {
    if (ordersLoadingMore || !ordersHasMore) return
    setOrdersLoadingMore(true)
    try {
      const from = allOrders.length
      const { data } = await supabase.from(ORDERS_TABLE).select(ORDERS_META)
        .order('created_at', { ascending: false, nullsFirst: false }).range(from, from + 499)
      const rows = (data || []).filter((d: any) => d && (d.orderNumber || d.order_number || d.customerName || d.customer_name)).map(normalizeOrder)
      setAllOrders(prev => {
        const seen = new Set(prev.map((o: any) => o.id))
        return [...prev, ...rows.filter((o: any) => !seen.has(o.id))]
      })
      setOrdersHasMore((data || []).length >= 500)
    } finally {
      setOrdersLoadingMore(false)
    }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [allOrders.length, ordersHasMore, ordersLoadingMore])

  useEffect(() => {
    if (userProfile && userProfile.role !== 'fc' && !workspacePaused) loadAllData()
  }, [userProfile, loadAllData, workspacePaused])

  // ──── Supabase Realtime: refresh only inventory when phone scanner commits ────
  useEffect(() => {
    if (!userProfile || userProfile.role === 'fc' || workspacePaused) return
    const channel = supabase
      .channel('fabrics-realtime')
      .on('postgres_changes', { event: '*', schema: 'public', table: FABRICS_TABLE }, () => {
        // Targeted refresh: only reload fabrics (avoids re-fetching orders/batches/etc)
        supabase.from(FABRICS_TABLE).select(FABRICS_META).then(({ data }) => {
          if (data) setInventoryItems(data.filter((d: any) => d && d.name).map(normalizeInventoryItem))
        })
      })
      .subscribe()
    return () => { supabase.removeChannel(channel) }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [userProfile, workspacePaused])

  // ──── Refresh when tab becomes visible — debounced to once per 60s ────
  useEffect(() => {
    if (!userProfile || userProfile.role === 'fc' || workspacePaused) return
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      // Skip the reload if data is fresher than 60 seconds
      if (Date.now() - lastLoadRef.current < 60_000) return
      loadAllData()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [userProfile, loadAllData, workspacePaused])

  // Compute sold counts from completed orders
  const soldCounts = useMemo(() => {
    const counts: Record<string, number> = {}
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    allOrders.forEach((order: any) => {
      const status = String(order.status ?? '')
      if (status === 'Cancelled' || status === 'Returned') return
      const source = order.source as string | undefined
      if (source === 'Shopify CSV Import' || source === 'Shiprocket CSV Import') return
      const isCompleted = status === 'Order Shipped (Completed)' || status === 'In Transit' || status === 'Delivered'
      if (!isCompleted) return
      const qty = parseInt(String(order.quantity || order.qty || 1)) || 1
      const outfitId = order.outfitId || order.outfit_id
      const outfitName = order.outfitName || order.outfit_name
      if (outfitId) counts[outfitId as string] = (counts[outfitId as string] || 0) + qty
      else if (outfitName) {
        const key = String(outfitName).toLowerCase().trim()
        counts[key] = (counts[key] || 0) + qty
      }
    })
    return counts
  }, [allOrders])

  // Keep active tab consistent with role / logout
  useEffect(() => {
    if (!userProfile) { setActiveTab('home'); return }
    if (new URLSearchParams(window.location.search).get('tab') === 'tailor_floor' && ['admin', 'owner', 'staff'].includes(userProfile.role)) {
      setActiveTab('tailor_floor')
      return
    }
    if (userProfile.role === 'staff') {
      setActiveTab('inventory')
    } else {
      setActiveTab('home')
    }
  }, [userProfile])

  // ──── Transitioning spinner ────
  if (authLoading || isTransitioning) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-gradient-to-br from-emerald-pine via-emerald-800 to-emerald-900">
        <div className="text-center">
          <div className="w-16 h-16 border-4 border-lime-glow border-t-emerald-pine rounded-full animate-spin mx-auto mb-4" />
          <p className="text-lime-glow font-semibold">Loading...</p>
        </div>
      </div>
    )
  }

  // ──── Not logged in → show login ────
  if (!userProfile) {
    return <LoginScreen />
  }
  if (isOperationsManager(authProfile) && authProfile) return <React.Suspense fallback={<div className="flex min-h-screen items-center justify-center text-lime-300">Loading operations…</div>}><OperationsWorkspace profile={authProfile} /></React.Suspense>

  // ──── Role-based routing ────
  if (userProfile.role === 'fc') {
    if (MASTER_OFFLINE_PAUSED) return <OfflineMaintenance onLogout={() => { void logout() }} />
    const OfflineStore = React.lazy(() => import('@/components/OfflineStore'))
    return (
      <React.Suspense fallback={<div className="flex items-center justify-center min-h-screen text-sky-400">Loading FC Store...</div>}>
        <OfflineStore userProfile={userProfile as any} onOpenReadymades={isTeamManager ? () => setManagerReadymades(true) : undefined} />
      </React.Suspense>
    )
  }
  if (userProfile.role === 'admin' && storeMode === 'poshakhfc') {
    if (MASTER_OFFLINE_PAUSED) return <OfflineMaintenance onExit={() => { switchStoreMode('readymade'); setActiveTab('home') }} onLogout={() => { void logout() }} />
    return (
      <React.Suspense fallback={<div className="d-mode-enter flex min-h-screen items-center justify-center bg-[#0a0a0a] text-lime-300">Loading Stores…</div>}>
        <OfflineStoreLazy userProfile={userProfile as any} onExit={() => { switchStoreMode('readymade'); setActiveTab('home') }} />
      </React.Suspense>
    )
  }
  const isStaffOnly = userProfile.role === 'staff'

  const tabs: TabConfig[] = isStaffOnly
    ? [
        { id: 'inventory', label: 'Inventory', icon: BoxIcon },
        { id: 'tailor_floor', label: 'Tailor Floor', icon: ClipboardIcon },
      ]
    : [
        { id: 'home', label: 'Home', icon: HomeIcon },
        ...(userProfile.role === 'admin'
          ? [{ id: 'stock_history', label: 'Stock History', icon: ClipboardIcon }]
          : []),
        { id: 'inventory', label: 'Inventory', icon: BoxIcon },
        { id: 'vendors', label: 'Vendors', icon: TruckIcon },
        { id: 'orders', label: 'Orders', icon: ClipboardIcon },
        ...(['admin', 'owner'].includes(userProfile.role)
          ? [{ id: 'sku_master', label: 'SKU Master', icon: ShoppingBagIcon },
            { id: 'shipping_stats', label: 'Shipping Stats', icon: TruckIcon },
            { id: 'tailor_floor', label: 'Tailor Floor', icon: ClipboardIcon }]
          : []),
        { id: 'samples', label: 'Samples', icon: ShieldIcon },
        { id: 'customers', label: 'Customers', icon: UsersIcon },
        ...(userProfile.role === 'admin'
          ? [
              { id: 'trends', label: 'Trends', icon: TrendingUpIcon },
              { id: 'money_truth', label: 'Money Truth', icon: TrendingUpIcon },
            ]
          : []),
      ]

  // All sections menu: exact approved prototype order, glyphs and labels
  const menuOrder = ['home', 'inventory', 'orders', 'money_truth', 'stock_history', 'vendors', 'sku_master', 'shipping_stats', 'tailor_floor', 'samples', 'customers', 'trends']
  const menuGlyphs: Record<string, string> = { home: '●', inventory: '▦', orders: '↗', money_truth: '₹', stock_history: '≡', vendors: '◐', sku_master: '#', shipping_stats: '◎', tailor_floor: '✂', samples: '▧', customers: '♡', trends: '∿' }
  const menuLabels: Record<string, string> = { money_truth: 'Money', shipping_stats: 'Shipping' }
  const menuTabs = [...tabs].sort((a, b) => menuOrder.indexOf(a.id) - menuOrder.indexOf(b.id))

  const handleLogout = async () => {
    try {
      await logout()
      setActiveTab('home')
    } catch (e) {
      console.error('Logout error:', e)
    }
  }

  const modeChips = userProfile.role === 'admin' ? (
    <div className="d-mode-chips" role="group" aria-label="Store mode">
      <button type="button" aria-pressed={storeMode === 'readymade'} onClick={() => switchStoreMode('readymade')}>Readymade</button>
      <button type="button" aria-pressed={storeMode === 'poshakhfc'} title={MASTER_OFFLINE_PAUSED ? 'Master Offline is temporarily paused' : 'PoshakhFC Offline Store'} onPointerEnter={() => { void import('@/components/OfflineStore') }} onClick={() => switchStoreMode('poshakhfc')}>PoshakhFC</button>
      <button type="button" aria-pressed={storeMode === 'fba'} onClick={() => switchStoreMode('fba')}>FBA</button>
      <a href="/ads" aria-disabled={tailorSavePending} onClick={event => { if (tailorSavePending) event.preventDefault() }}>Ads Command</a>
    </div>
  ) : null

  return (
    <>
    <div className="d-shell d-mode-enter min-h-screen pb-28" data-store-mode={storeMode} data-tab={activeTab}>
      {/* Header */}
      <header className="d-topbar">
        <div className="d-topbar-row">

          {/* Brand: Poshakh logo */}
          <div className="flex items-center gap-2 shrink-0">
            <span className="d-brand">Poshakh</span>
            <span className="d-live-badge">LIVE · REAL DATA</span>
          </div>
          {/* Right: Action buttons + user info + logout */}
          <div className="d-topbar-actions">
            <button
              onClick={async () => {
                try {
                  // Unregister service workers (PWA caches)
                  if ('serviceWorker' in navigator) {
                    const regs = await navigator.serviceWorker.getRegistrations()
                    await Promise.all(regs.map(r => r.unregister()))
                  }
                  // Clear Cache Storage
                  if ('caches' in window) {
                    const keys = await caches.keys()
                    await Promise.all(keys.map(k => caches.delete(k)))
                  }
                } catch (e) { console.error('Hard refresh cleanup error', e) }
                // Force a cache-busting reload
                const url = new URL(window.location.href)
                url.searchParams.set('_', String(Date.now()))
                window.location.href = url.toString()
              }}
              className="h-9 w-9 sm:h-10 sm:w-10 bg-amber-600 text-white rounded-2xl flex items-center justify-center hover:bg-amber-500 active:scale-95 transition-all shadow-lg"
              title="Hard Refresh (clear cache & reload)"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" />
              </svg>
            </button>
            <button
              onClick={async () => {
                const url = `${window.location.origin}/scan`
                const dataUrl = await QRCode.toDataURL(url, { width: 280, margin: 2 })
                setScanQRDataUrl(dataUrl)
                setShowScanQR(true)
              }}
              className="h-9 w-9 sm:h-10 sm:w-10 bg-emerald-700 text-lime-400 rounded-2xl flex items-center justify-center hover:bg-emerald-600 active:scale-95 transition-all shadow-lg"
              title="Open Scanner on Phone"
            >
              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 18h.01M8 21h8a2 2 0 002-2V5a2 2 0 00-2-2H8a2 2 0 00-2 2v14a2 2 0 002 2z" />
              </svg>
            </button>
            {!isStaffOnly && isOwner(userProfile) && (
              <button
                onClick={() => { /* open change history — will be wired later */ }}
                className="h-9 w-9 sm:h-10 sm:w-10 bg-emerald-600 text-lime-glow rounded-2xl flex items-center justify-center hover:bg-emerald-500 active:scale-95 transition-all shadow-lg"
                title="View Change History"
              >
                <ClockIcon />
              </button>
            )}
            {!isStaffOnly && userProfile.role === 'admin' && storeMode === 'readymade' && (
              <button
                onClick={() => setActiveTab('import')}
                className="h-9 w-9 sm:h-10 sm:w-10 bg-emerald-600 text-lime-glow rounded-2xl flex items-center justify-center hover:bg-emerald-500 active:scale-95 transition-all shadow-lg"
                title="Import"
              >
                <TableIcon />
              </button>
            )}
            {isTeamManager && (
              <button
                onClick={() => setManagerReadymades(false)}
                className="h-9 sm:h-10 rounded-2xl border border-lime-400/50 px-3 text-xs font-bold text-lime-200 hover:bg-emerald-950/40"
                title="Back to Master Offline"
              >
                🏬 Master Offline
              </button>
            )}
            <div className="text-right hidden sm:block">
              <p className="text-sm font-semibold text-white">{userProfile.name}</p>
              <p className="text-xs text-emerald-200 capitalize">{isTeamManager ? 'manager' : userProfile.role}</p>
            </div>
            <button
              onClick={handleLogout}
              disabled={tailorSavePending}
              className="h-9 w-9 sm:h-10 sm:w-10 rounded-xl sm:rounded-2xl flex items-center justify-center hover:bg-red-900/40 active:bg-red-900/60 text-red-400 transition"
              title="Logout"
            >
              <LogOutIcon />
            </button>
          </div>
        </div>
      </header>

      {/* Main Content */}
      <main className="d-main px-4 sm:px-6 py-4 sm:py-6 max-w-7xl mx-auto pb-28" data-tab={activeTab}>
        {onlineSkuError && !(userProfile.role === 'admin' && storeMode === 'poshakhfc') && <p role="alert" className="mb-3 rounded-xl border border-amber-600 bg-amber-950 p-3 text-sm text-amber-100">{onlineSkuError} Existing stock and billing remain available.</p>}
        {/* Store mode overrides for admin */}
        {userProfile.role === 'admin' && storeMode === 'poshakhfc' ? (
          <React.Suspense fallback={<div className="flex items-center justify-center min-h-[60vh] text-sky-400">Loading PoshakhFC...</div>}>
            {MASTER_OFFLINE_PAUSED ? <OfflineMaintenance onExit={() => switchStoreMode('readymade')} /> : <OfflineStoreLazy userProfile={userProfile as any} />}
          </React.Suspense>
        ) : userProfile.role === 'admin' && storeMode === 'fba' ? (
          <><section className="d-tab-hero"><h1>FBA</h1>{modeChips}</section>
          <React.Suspense fallback={<div className="flex items-center justify-center min-h-[60vh] text-orange-400">Loading FBA Dashboard...</div>}>
            <FBADashboardLazy userProfile={userProfile as any} skuVariants={onlineSkuVariants} skuChannels={onlineSkuChannels} />
          </React.Suspense></>
        ) : (
          <>
        {storeMode === 'readymade' && (() => { const hero: Record<string,[string,string]> = { home:['Today','Online homepage — same information, stacked-card layout.'], inventory:['Inventory','Low-stock carousel on top, product cards below — keep scrolling, it loads more.'], orders:['Orders','Tap an order card to advance its timeline.'], vendors:['Vendors','Swipe left to reveal Pay.'], customers:['Customers','Segments first, then people.'], money_truth:['Money Truth','Last 30 days · profit unverified until costs complete.'], stock_history:['Stock History','Ledger timeline.'], sku_master:['SKU Master','Dense table, live search.'], shipping_stats:['Shipping Stats','Donut + courier bars.'], tailor_floor:['Tailor Floor','Drag a job across stages.'], samples:['Samples','Masonry gallery.'], trends:['Trends','Chart first, ranked styles below.'], add:['Add Item','Add a product to inventory.'], import:['Integrations','Tap toggles.'] }; const h = hero[activeTab] || ['Poshakh','']; return (<section className="d-tab-hero"><h1>{h[0]}</h1><p className="d-sub">{h[1]}</p>{modeChips}</section>) })()}
        {['admin', 'owner'].includes(userProfile.role) && !['vendors', 'tailor_floor'].includes(activeTab) && <PurchaseAlerts onOpen={() => setActiveTab('vendors')} />}
        <React.Suspense fallback={<p className="py-10 text-center text-lime-300">Loading…</p>}>
        {activeTab === 'home' && (
          <TabBoundary label="Home"><Dashboard allOrders={allOrders} inventoryItems={inventoryItems} userRole={userProfile.role} /></TabBoundary>
        )}
        {activeTab === 'stock_history' && userProfile.role === 'admin' && (
          <TabBoundary label="Stock History"><StockHistory /></TabBoundary>
        )}
        {activeTab === 'tailor_floor' && ['admin', 'owner', 'staff'].includes(userProfile.role) && (
          <TabBoundary label="Tailor Floor">
            <React.Suspense fallback={<p className="text-lime-300">Loading Tailor Floor...</p>}>
              <TailorFloorDashboardLazy inventoryItems={onlineInventoryItems} allOrders={allOrders} userProfile={userProfile} onPendingSaveChange={setTailorSavePending} />
            </React.Suspense>
          </TabBoundary>
        )}
        {activeTab === 'inventory' && (
          <TabBoundary label="Inventory"><Inventory inventoryItems={onlineInventoryItems} soldCounts={soldCounts} allOrders={allOrders} vendors={vendors} onDataChanged={loadAllData} onAddClick={isTeamManager ? undefined : () => setShowAddItem(true)} hideCosts={isTeamManager} canCreateProductTypes={['admin', 'owner'].includes(userProfile.role)} showLegacyReview={['admin', 'owner'].includes(userProfile.role)} /></TabBoundary>
        )}
        {activeTab === 'vendors' && (
          <TabBoundary label="Vendors">
            <VendorsTab isAdmin={['admin', 'owner'].includes(userProfile.role)}>
              <Vendors
                vendors={vendors}
                inventoryItems={inventoryItems}
                onDataChanged={loadAllData}
                userProfile={userProfile}
              />
            </VendorsTab>
          </TabBoundary>
        )}
        {activeTab === 'orders' && (
          <TabBoundary label="Orders">
            {(() => { const today = new Date().toDateString(); const todays = allOrders.filter((o:any)=>{ const d=o.createdAt||o.created_at||o.dateString||o.date_string; const t=d?new Date(d):null; return t && !isNaN(t.getTime()) && t.toDateString()===today }); const toPack = allOrders.filter((o:any)=>/new|pending|processing|unfulfilled/i.test(String(o.status||o.fulfillment_status||''))).length; return (<>
              <div className="px-seg" aria-hidden="true"><button type="button" className="on">New</button><button type="button">Packed</button><button type="button">Shipped</button><button type="button">Delivered</button></div>
              <div className="px-card px-hero"><div className="px-label">Orders Today</div><div className="px-big">{todays.length}</div><span className="px-pill">{toPack} to pack now · latest {allOrders.length} shown</span>
              {ordersHasMore && <button type="button" disabled={ordersLoadingMore} onClick={() => void loadMoreOrders()} className="px-cta" style={{marginTop:14}}>{ordersLoadingMore ? 'Loading…' : 'Load 500 older orders'}</button>}
              </div></>) })()}
            <Orders
              allOrders={allOrders}
              inventoryItems={inventoryItems}
              productionBatches={productionBatches}
              userProfile={userProfile as any}
              onViewOrder={() => {}}
              onCancelOrder={() => {}}
              onDeleteOrder={() => {}}
              onOpenShipping={() => {}}
              onDataChanged={loadAllData}
              globalBatchMode={batchMode}
              globalBatchScannedOrders={batchScannedOrders}
              globalBatchScanPlatform={batchScanPlatform}
              onGlobalToggleBatchMode={(active) => {
                setBatchMode(active)
                if (!active) { setBatchScannedOrders([]); setBatchScanPlatform('auto') }
              }}
              onGlobalBatchEntryAdded={(entry) => setBatchScannedOrders(prev => [...prev, entry])}
              onGlobalBatchClear={() => setBatchScannedOrders([])}
              onGlobalBatchRemove={(idx) => setBatchScannedOrders(prev => prev.filter((_, i) => i !== idx))}
              onGlobalBatchPlatformChange={setBatchScanPlatform}
            />
          </TabBoundary>
        )}
        {activeTab === 'sku_master' && ['admin', 'owner'].includes(userProfile.role) && (
          <TabBoundary label="SKU Master"><OnlineSkuMaster onDataChanged={loadAllData} /></TabBoundary>
        )}
        {activeTab === 'shipping_stats' && ['admin', 'owner'].includes(userProfile.role) && (
          <TabBoundary label="Shipping Stats">
            <React.Suspense fallback={<p className="text-lime-300">Loading shipping stats...</p>}>
              <ShippingStatsLazy />
            </React.Suspense>
          </TabBoundary>
        )}
        {activeTab === 'samples' && (
          <TabBoundary label="Samples"><Samples userProfile={userProfile} vendors={vendors} /></TabBoundary>
        )}
        {activeTab === 'customers' && (
          <TabBoundary label="Customers">
            <Customers
              allOrders={allOrders}
              inventoryItems={inventoryItems}
              onDataChanged={loadAllData}
            />
          </TabBoundary>
        )}
        {activeTab === 'trends' && (
          <TabBoundary label="Trends">
            <SalesTrends
              allOrders={allOrders}
              inventoryItems={inventoryItems}
              productionBatches={productionBatches}
            />
          </TabBoundary>
        )}
        {activeTab === 'add' && (
          <TabBoundary label="Add Item">
            <AddItem
              onSuccess={() => { setActiveTab('inventory'); loadAllData() }}
              onDataChanged={loadAllData}
              userProfile={userProfile}
              vendors={vendors}
            />
          </TabBoundary>
        )}
        {activeTab === 'import' && userProfile.role === 'admin' && (
          <TabBoundary label="Import">
            <IntegrationsSettings onImportSuccess={() => {}} />
          </TabBoundary>
        )}
        {activeTab === 'money_truth' && userProfile.role === 'admin' && (
          <TabBoundary label="Money Truth"><MoneyTruth inventoryItems={inventoryItems} allOrders={allOrders} /></TabBoundary>
        )}
        </React.Suspense>
          </>
        )}
      </main>

      {/* Mobile Menu Drawer */}
      {showMobileMenu && storeMode === 'readymade' && (
        <div className="fixed inset-0 z-[60] lg:hidden">
          <div
            className="absolute inset-0 bg-black/70"
            onClick={() => setShowMobileMenu(false)}
          />
          <div className="px-more-sheet absolute bottom-0 left-0 right-0 mx-auto w-full max-w-[430px] overflow-y-auto bg-white px-[22px] pb-[34px] pt-[14px] shadow-2xl" style={{borderRadius:"32px 32px 0 0",maxHeight:"92dvh"}}><div className="px-grab" /><h3 style={{color:"#111",fontFamily:"var(--font-cormorant),Georgia,serif",fontSize:40,lineHeight:1.05,margin:"0 0 10px",fontWeight:600}}>All sections</h3><p style={{color:"rgba(0,0,0,.55)",fontSize:17,lineHeight:1.45,margin:"0 0 18px"}}>Online app + offline stores + scanner — everything in the real app.</p>
            <div>
              {menuTabs.slice(0, 1).map(tab => (
                <button key={tab.id} disabled={tailorSavePending} onClick={() => { setActiveTab(tab.id); setShowMobileMenu(false) }} className={`px-morelink ${activeTab === tab.id ? 'px-morelink-on' : ''}`}>
                  <span>{menuGlyphs[tab.id]}&nbsp; {menuLabels[tab.id] || tab.label}</span><span aria-hidden="true">→</span>
                </button>
              ))}
              {userProfile.role === 'admin' && <button type="button" className="px-morelink" onClick={() => { setShowMobileMenu(false); switchStoreMode('poshakhfc') }}><span>⌂&nbsp; Stores</span><span aria-hidden="true">→</span></button>}
              {menuTabs.slice(1).map(tab => (
                <button
                  key={tab.id}
                  disabled={tailorSavePending}
                  onClick={() => { setActiveTab(tab.id); setShowMobileMenu(false) }}
                  className={`px-morelink ${activeTab === tab.id ? 'px-morelink-on' : ''}`}
                >
                  <span>{menuGlyphs[tab.id]}&nbsp; {menuLabels[tab.id] || tab.label}</span><span aria-hidden="true">→</span>
                </button>
              ))}
              <a href="/scan" className="px-morelink" style={{textDecoration:'none'}}><span>#&nbsp; Universal Scanner</span><span aria-hidden="true">→</span></a>
              {userProfile.role === 'admin' && <button type="button" className="px-morelink" onClick={() => { setShowMobileMenu(false); switchStoreMode('fba') }}><span>▦&nbsp; Amazon FBA</span><span aria-hidden="true">→</span></button>}
              {userProfile.role === 'admin' && <a href="/ads" className="px-morelink" style={{textDecoration:'none'}}><span>↗&nbsp; Ads Command</span><span aria-hidden="true">→</span></a>}
              {!isStaffOnly && <button type="button" className="px-morelink" onClick={() => { setActiveTab('add'); setShowMobileMenu(false) }}><span>+&nbsp; Add Item</span><span aria-hidden="true">→</span></button>}
              <button type="button" onClick={() => { if (batchMode) { setBatchMode(false); setBatchScannedOrders([]); setBatchScanPlatform('auto') } else { setBatchMode(true) } setShowMobileMenu(false) }} className="px-morelink">
                <span>#&nbsp; {batchMode ? 'Stop Batch Scan' : 'Batch Scan'}</span><span aria-hidden="true">→</span>
              </button>
              {!isStaffOnly && userProfile.role === 'admin' && (
                <button
                  onClick={() => { setActiveTab('import'); setShowMobileMenu(false) }}
                  className={`px-morelink ${activeTab === 'import' ? 'px-morelink-on' : ''}`}
                >
                  <span>⚙&nbsp; Integrations</span><span aria-hidden="true">→</span>
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {storeMode === 'readymade' && !isStaffOnly && (
        <nav aria-label="Mobile app navigation" className="d-mobile-nav lg:hidden">
          <button type="button" disabled={tailorSavePending} onClick={() => setActiveTab('home')} className={activeTab === 'home' ? 'd-nav-active' : ''}><i>●</i><span>Home</span></button>
          {userProfile.role === 'admin' && <button type="button" onClick={() => switchStoreMode('poshakhfc')}><i>⌂</i><span>Stores</span></button>}
          <button type="button" disabled={tailorSavePending} onClick={() => setActiveTab('inventory')} className={activeTab === 'inventory' ? 'd-nav-active' : ''}><i>▦</i><span>Inventory</span></button>
          <button type="button" disabled={tailorSavePending} onClick={() => setActiveTab('orders')} className={activeTab === 'orders' ? 'd-nav-active' : ''}><i>↗</i><span>Orders</span></button>
          {userProfile.role === 'admin' && <button type="button" disabled={tailorSavePending} onClick={() => setActiveTab('money_truth')} className={activeTab === 'money_truth' ? 'd-nav-active' : ''}><i>₹</i><span>Money</span></button>}
          <button type="button" onClick={() => setShowMobileMenu(true)}><i>•••</i><span>More</span></button>
        </nav>
      )}
      {storeMode === 'readymade' && <a href="/scan" className="d-scan-fab lg:hidden"># Scan</a>}
      {/* Bottom Navigation — Desktop Only */}
      {storeMode === 'readymade' && <nav aria-label="Main app navigation" className="hidden lg:flex fixed bottom-0 left-0 right-0 z-40 bg-black border-t-2 border-lime-glow px-2 sm:px-4 py-2 sm:py-3 justify-around items-center shadow-2xl safe-area-inset-bottom">
        {tabs.map(tab => {
          const isActive = activeTab === tab.id
          const Icon = tab.icon
          return (
            <button
              key={tab.id}
              disabled={tailorSavePending}
              onClick={() => setActiveTab(tab.id)}
              className={`flex flex-col items-center gap-1 py-2 px-2 sm:px-3 rounded-2xl transition-all min-w-[60px] ${
                isActive
                  ? 'text-emerald-pine bg-lime-glow shadow-lg'
                  : 'text-gray-600 hover:text-lime-glow'
              }`}
            >
              <Icon />
              <span className="text-[10px] sm:text-xs font-medium">{tab.label}</span>
            </button>
          )
        })}
      </nav>}
    </div>

      {/* ── Global: Physical keyboard barcode scanner listener ── */}
      <BarcodeScanListener onScan={handleGlobalBarcodeScanned} enabled={!!userProfile} />
      {scannedInventoryUnit.barcode && (
        <InventoryUnitScanModal
          barcode={scannedInventoryUnit.barcode}
          unit={scannedInventoryUnit.unit}
          events={scannedInventoryUnit.events}
          onClose={() => setScannedInventoryUnit({ barcode: '', unit: null, events: [] })}
        />
      )}

      {/* ── Global: Batch Scan Panel (floating on all tabs) ── */}
      {activeTab !== 'tailor_floor' && activeTab !== 'money_truth' && <BatchScanPanel
        active={batchMode}
        scannedOrders={batchScannedOrders}
        onToggle={() => {
          if (batchMode) { setBatchMode(false); setBatchScannedOrders([]); setBatchScanPlatform('auto') }
          else { setBatchMode(true) }
        }}
        onClear={() => setBatchScannedOrders([])}
        onRemove={(idx) => setBatchScannedOrders(prev => prev.filter((_, i) => i !== idx))}
        selectedPlatform={batchScanPlatform}
        onPlatformChange={setBatchScanPlatform}
      />}

      {/* ── Add Item modal (triggered from Inventory tab) ── */}
      {showAddItem && (
        <div className="fixed inset-0 bg-black/70 z-50 flex items-end sm:items-center justify-center">
          <div className="px-modal-sheet w-full max-w-[430px] max-h-[92dvh] overflow-y-auto bg-white shadow-2xl">
            <div className="flex items-center justify-between p-5 pb-2">
              <h3 style={{color:"#111",fontFamily:"var(--font-cormorant),Georgia,serif",fontSize:32,margin:0,fontWeight:600}}>Add New Item</h3>
              <button
                onClick={() => setShowAddItem(false)}
                className="px-modal-close"
              >✕</button>
            </div>
            <React.Suspense fallback={<p className="p-6 text-lime-300">Loading…</p>}><AddItem
              onSuccess={() => { setShowAddItem(false); loadAllData() }}
              onDataChanged={loadAllData}
              userProfile={userProfile}
              vendors={vendors}
            /></React.Suspense>
          </div>
        </div>
      )}

      {/* ── QR Code modal for phone scanner ── */}
      {showScanQR && (
        <div className="fixed inset-0 bg-black/80 z-50 flex items-center justify-center p-6" onClick={() => setShowScanQR(false)}>
          <div className="px-modal-sheet p-6 max-w-[430px] w-full bg-white shadow-2xl" onClick={e => e.stopPropagation()}>
            <div className="flex items-center justify-between mb-4">
              <h3 style={{color:"#111",fontFamily:"var(--font-cormorant),Georgia,serif",fontSize:30,margin:0,fontWeight:600}}>Phone Scanner</h3>
              <button onClick={() => setShowScanQR(false)} className="px-modal-close">
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
              </button>
            </div>
            <p className="text-sm mb-4" style={{color:"rgba(0,0,0,.55)"}}>Scan this with your phone to open the scanner. Both devices will stay in sync automatically.</p>
            {scanQRDataUrl && (
              <img loading="lazy" src={scanQRDataUrl} alt="QR code" className="w-full rounded-2xl bg-white p-2" />
            )}
            <p className="text-center text-xs mt-3 break-all" style={{color:"rgba(0,0,0,.5)"}}>{typeof window !== 'undefined' ? `${window.location.origin}/scan` : '/scan'}</p>
            <a
              href="/scan"
              target="_blank"
              rel="noopener noreferrer"
              className="px-cta px-cta-lime flex items-center justify-center"
            >
              Open on this device
            </a>
          </div>
        </div>
      )}
    </>
  )
}
