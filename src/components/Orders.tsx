'use client'
/* eslint-disable @typescript-eslint/no-unused-vars */

import { useState, useMemo, useEffect } from 'react'
import { Scissors, Clipboard, X, Trash2, Truck, Package, AlertCircle, ChevronDown, ChevronUp, Download, DollarSign, TrendingUp, Clock, Camera, QrCode, Upload, FileText } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { PLATFORMS, PLATFORM_COLORS, normalizePlatform, parsePrice, formatCurrency, DEFAULT_ORDER_COSTS } from '@/lib/utils'
import { useNotification } from '@/context/NotificationProvider'
import { logOrderCreated, logOrderStatusChanged, logStockAdjusted, logLowStockAlert } from '@/lib/notificationLogger'
import { parseBarcodeData } from '@/lib/barcodeParser'
import { detectPlatform } from '@/lib/utils'
import ImageSelect from '@/components/ImageSelect'
import BarcodeScanner from '@/components/BarcodeScanner'
import BatchScanPanel, { type BatchScanEntry } from '@/components/BatchScanPanel'
import { useImageMap } from '@/lib/useImageMap'
import { logStockChange } from '@/lib/stockHistory'
import PhysicalLabelsModal, { type PhysicalLabel } from '@/components/PhysicalLabelsModal'
import { physicalBarcode } from '@/lib/barcode-identity'
import { generateSKU } from '@/lib/skuBarcode'
import { isOperationsManager } from '@/lib/team-access'

// ─── Types ───────────────────────────────────────────────────────────────────

interface StockBreakdown {
    [size: string]: number | string
}

interface InventoryItem {
    id: string
    type?: string
    name?: string
    selling_price?: number | string
    sellingPrice?: number | string
    stock_breakdown?: StockBreakdown
    stockBreakdown?: StockBreakdown
    current_length?: number | string
    currentLength?: number | string
    cost_per_meter?: number | string
    costPerMeter?: number | string
    length_required_per_outfit?: number | string
    lengthRequiredPerOutfit?: number | string
    parent_fabric_id?: string
    parentFabricId?: string
    stitching_cost?: number | string
    stitchingCost?: number | string
    reorder_point?: number | string
    reorderPoint?: number | string
    image_url?: string
    imageUrl?: string
    sku_id?: string
    skuId?: string
    production_cost_per_piece?: number | string
    productionCostPerPiece?: number | string
    created_at?: string | number | Date | { toDate?: () => Date }
    createdAt?: string | number | Date | { toDate?: () => Date }
}

interface Order {
    id: string
    status?: string
    platform?: string
    source?: string
    order_number?: string
    orderNumber?: string
    invoice_number?: string
    invoiceNumber?: string
    customer_name?: string
    customerName?: string
    phone?: string
    address?: string
    city?: string
    state?: string
    outfit_name?: string
    outfitName?: string
    outfit_id?: string
    outfitId?: string
    product_name?: string
    productName?: string
    fabric_name?: string
    fabricName?: string
    fabric_id?: string
    fabricId?: string
    image_url?: string
    imageUrl?: string
    size?: string
    sku?: string
    quantity?: number | string
    order_type?: string
    orderType?: string
    final_selling_price?: number | string
    finalSellingPrice?: number | string
    order_total?: number | string
    orderTotal?: number | string
    selling_price?: number | string
    sellingPrice?: number | string
    discount?: number | string
    fabric_cost?: number | string | null
    fabricCost?: number | string | null
    stitching_cost?: number | string
    stitchingCost?: number | string
    acquisition_cost?: number | string
    acquisitionCost?: number | string
    cod_charge?: number | string
    codCharge?: number | string
    shipping_cost?: number | string
    shippingCost?: number | string
    delivery_cost?: number | string
    deliveryCost?: number | string
    other_expenses?: number | string
    otherExpenses?: number | string
    production_cost_per_piece?: number | string
    productionCostPerPiece?: number | string
    fabric_cost_per_piece?: number | string
    fabricCostPerPiece?: number | string
    stitching_cost_per_piece?: number | string
    stitchingCostPerPiece?: number | string
    profit_per_piece?: number | string
    profitPerPiece?: number | string
    payment_method?: string
    paymentMethod?: string
    payment_mode?: string
    paymentMode?: string
    cut_amount?: number | string
    cutAmount?: number | string
    date_string?: string
    dateString?: string
    awb_number?: string
    awbNumber?: string
    courier_name?: string
    courierName?: string
    notes?: string
    cod_remittance_date?: string | Date | { toDate?: () => Date }
    codRemittanceDate?: string | Date | { toDate?: () => Date }
    order_date?: string | Date | { toDate?: () => Date }
    orderDate?: string | Date | { toDate?: () => Date }
    created_at?: string | number | Date | { toDate?: () => Date; toMillis?: () => number }
    createdAt?: string | number | Date | { toDate?: () => Date; toMillis?: () => number }
    used_by_email?: string
    usedByEmail?: string
    items?: Array<{ outfitId?: string; outfitName?: string; size?: string; qty?: number }>
}

interface ProductionBatch {
    id: string
    outfit_id?: string
    outfitId?: string
    status?: string
    received_date?: string | Date | { toDate?: () => Date }
    receivedDate?: string | Date | { toDate?: () => Date }
    stitching_cost_per_piece?: number
    stitchingCostPerPiece?: number
    fabric_cost_per_piece?: number
    fabricCostPerPiece?: number
    accessories_cost_per_piece?: number
    accessoriesCostPerPiece?: number
    packaging_cost_per_piece?: number
    packagingCostPerPiece?: number
    other_cost_per_piece?: number
    otherCostPerPiece?: number
    total_cost_per_piece?: number
    totalCostPerPiece?: number
    vendor_name?: string
    vendorName?: string
}

interface UserProfile {
    name?: string
    displayName?: string
    email?: string
    role?: 'admin' | 'staff' | 'fc'
    teamRole?: string
    teamMemberId?: string
}

interface OrdersProps {
    allOrders?: Order[]
    inventoryItems?: InventoryItem[]
    productionBatches?: ProductionBatch[]
    userProfile?: UserProfile | null
    onViewOrder?: (order: Order) => void
    onShowLegacyModal?: () => void
    onCancelOrder?: (order: Order) => void
    onDeleteOrder?: (orderId: string) => void
    onOpenShipping?: (orderId: string) => void
    onDataChanged?: () => Promise<void>
    // Global batch scan (from page.tsx)
    globalBatchMode?: boolean
    globalBatchScannedOrders?: BatchScanEntry[]
    globalBatchScanPlatform?: string
    onGlobalToggleBatchMode?: (active: boolean) => void
    onGlobalBatchEntryAdded?: (entry: BatchScanEntry) => void
    onGlobalBatchClear?: () => void
    onGlobalBatchRemove?: (idx: number) => void
    onGlobalBatchPlatformChange?: (platform: string) => void
}

interface StockOrderForm {
    orderNumber: string
    invoiceNumber: string
    outfitId: string
    size: string
    quantity: string
    customerName: string
    phone: string
    address: string
    sellingPrice: string
    stitchingCost: string
    fabricCost: string
    productionCost: string
    platform: string
}

interface CustomerSuggestion {
    name: string
    address: string
    city: string
    state: string
    orderCount: number
}

interface CodCountdown {
    text: string
    color: string
    type: 'pending' | 'today' | 'overdue'
}

interface OutfitWithStock extends InventoryItem {
    totalStock: number
}

// ─── Helpers ─────────────────────────────────────────────────────────────────

function parseDate(value: unknown): Date | null {
    if (!value) return null
    if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
        return (value as { toDate: () => Date }).toDate()
    }
    const d = new Date(value as string | number)
    return Number.isNaN(d.getTime()) ? null : d
}

function toMillis(val: unknown): number {
    if (!val) return 0
    if (typeof val === 'object' && val !== null && 'toMillis' in val && typeof (val as { toMillis: () => number }).toMillis === 'function') {
        return (val as { toMillis: () => number }).toMillis()
    }
    const d = new Date(val as string | number)
    return isNaN(d.getTime()) ? 0 : d.getTime()
}

function getStockTotal(breakdown: StockBreakdown | undefined | null): number {
    if (!breakdown) return 0
    return Object.values(breakdown).reduce((sum: number, val) => sum + (parseInt(String(val)) || 0), 0)
}

// ─── OrderDetailModal ────────────────────────────────────────────────────────
function OrderDetailModal({ order, onClose, onEdit, onShip, onReturn, onReorder, userProfile, onDataChanged }: {
    order: Order | null
    onClose: () => void
    onEdit: (o: Order) => void
    onShip: (id: string) => void
    onReturn: (id: string) => void
    onReorder: (o: Order) => void
    userProfile?: UserProfile | null
    onDataChanged?: () => Promise<void>
}) {
    const [isUpdating, setIsUpdating] = useState(false)
    const [noteText, setNoteText] = useState('')
    const [editingNote, setEditingNote] = useState(false)
    const [savingNote, setSavingNote] = useState(false)
    const [itemImages, setItemImages] = useState<Record<string, string>>({})
    const sharedMap = useImageMap(true)

    // Build itemImages from the shared cache (keyed by outfit/fabric id), and
    // fall back to a stripped-SKU fetch only for items missing outfitId.
    useEffect(() => {
        const items = (order as unknown as { items?: Array<Record<string, unknown>> } | null)?.items
        if (!Array.isArray(items) || items.length === 0) return
        // Seed from the shared cache by outfitId
        const seeded: Record<string, string> = {}
        for (const it of items) {
            const oid = String(it.outfitId || '')
            if (oid && sharedMap[oid]) seeded[oid] = sharedMap[oid]
        }
        const orphanItems = items.filter(it => !it.outfitId)
        const skus = Array.from(new Set(orphanItems
            .map(it => String(it.sku || it.SellerSKU || '').trim())
            .filter(Boolean)
            .map(s => s.replace(/[_\-.\s](XXS|XS|S|M|L|XL|XXL|XXXL|FREE|FREESIZE)$/i, ''))
        ))
        const orphanNames = orphanItems
            .map(it => String(it.outfitName || it.Title || it.name || '').trim())
            .filter(Boolean)
        if (skus.length === 0 && orphanNames.length === 0) {
            setItemImages(seeded)
            return
        }
        let cancelled = false
        ;(async () => {
            const out: Record<string, string> = { ...seeded }
            if (skus.length > 0) {
                const { data } = await supabase
                    .from('fabrics')
                    .select('sku, imageUrl, type')
                    .in('sku', skus)
                    .neq('type', 'fabric')
                for (const row of (data || []) as Array<{ sku?: string; imageUrl?: string }>) {
                    if (row.sku && row.imageUrl) out[row.sku] = row.imageUrl
                }
            }
            // Name-based fuzzy fallback: pick the most distinctive 2 words from
            // each orphan title (skip generic ones) and search by name ilike.
            const STOPWORDS = new Set(['poshakh','women','for','with','sleeveless','casual','comfortable','stylish','fashion','printed','cotton','party','wear','vacation','summer','ethnic','fusion','trendy','dress','top','kurti','pockets','party','&','|','in','alpha','m','regular','brown'])
            for (const t of orphanNames) {
                const words = t.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/).filter(w => w.length > 3 && !STOPWORDS.has(w))
                if (words.length === 0) continue
                // Try each distinctive word in turn
                for (const w of words.slice(0, 3)) {
                    const { data } = await supabase
                        .from('fabrics')
                        .select('id, name, imageUrl, type')
                        .ilike('name', `%${w}%`)
                        .neq('type', 'fabric')
                        .limit(5)
                    const hit = (data || []).find((r: { imageUrl?: string }) => r.imageUrl)
                    if (hit) {
                        out[`name:${t.toLowerCase()}`] = (hit as { imageUrl: string }).imageUrl
                        break
                    }
                }
            }
            if (!cancelled) setItemImages(out)
        })()
        return () => { cancelled = true }
    }, [order, sharedMap])

    if (!order) return null

    const handleSaveNote = async () => {
        setSavingNote(true)
        try {
            const { error } = await supabase.from('production_orders').update({ notes: noteText, updatedAt: new Date().toISOString() }).eq('id', order.id)
            if (error) throw error
            if (onDataChanged) await onDataChanged()
            setEditingNote(false)
        } catch (e) { console.error(e); alert('Failed to save note') }
        setSavingNote(false)
    }

    const parseTs = (val: unknown): Date | null => {
        if (!val) return null
        if (typeof val === 'object' && val !== null && 'toDate' in val) return (val as { toDate: () => Date }).toDate()
        const d = new Date(val as string)
        return isNaN(d.getTime()) ? null : d
    }

    const getTimeline = () => {
        const events: { label: string; date: Date; icon: string }[] = []
        const createdAt = parseTs(order.created_at || order.createdAt)
        if (createdAt) events.push({ label: 'Order Created', date: createdAt, icon: '📋' })
        if (order.status) {
            const statusIcons: Record<string, string> = {
                'Sent to Tailor': '✂️', 'Received from Tailor': '📥', 'Ready to Ship': '📦',
                'Order Shipped (Completed)': '🚀', 'In Transit': '🚚', 'Delivered': '✅',
                'Cancelled': '❌', 'Returned': '↩️', 'Exchanged': '🔄'
            }
            const updatedAt = parseTs(
                (order as unknown as Record<string, unknown>).updated_at ||
                (order as unknown as Record<string, unknown>).updatedAt
            )
            if (updatedAt && updatedAt.getTime() !== createdAt?.getTime()) {
                events.push({ label: order.status, date: updatedAt, icon: statusIcons[order.status] || '📌' })
            }
        }
        events.sort((a, b) => a.date.getTime() - b.date.getTime())
        return events
    }

    const isShipped = order.status === 'Order Shipped (Completed)' || order.status === 'In Transit' || order.status === 'Delivered'

    const handleStatusUpdate = async (newStatus: string) => {
        setIsUpdating(true)
        try {
            const { error } = await supabase.from('production_orders').update({ status: newStatus, updatedAt: new Date().toISOString() }).eq('id', order.id)
            if (error) throw error
            await logOrderStatusChanged(order.order_number || order.orderNumber || order.id, newStatus, userProfile?.name || userProfile?.displayName || 'Unknown')
            if (onDataChanged) await onDataChanged()
            onClose()
        } catch (e) { console.error(e); alert('Failed to update status') }
        setIsUpdating(false)
    }

    const awbNumber = order.awb_number || order.awbNumber
    const courierName = order.courier_name || order.courierName
    const timeline = getTimeline()

    return (
        <div className="fixed inset-0 bg-black/70 z-[60] flex items-end sm:items-center justify-center backdrop-blur-sm p-0 sm:p-4">
            <div className="bg-black w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl h-[85vh] sm:h-auto sm:max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border-2 border-lime-glow/40">
                <div className="bg-emerald-pine p-6 border-b border-lime-glow/40 flex justify-between items-center flex-shrink-0">
                    <h3 className="font-bold text-lg text-white">Order #{order.order_number || order.orderNumber}</h3>
                    <button onClick={onClose} className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"><X className="w-5 h-5" /></button>
                </div>
                <div className="p-6 overflow-y-auto flex-1 bg-gray-950">
                    {(() => {
                        const items = (order as unknown as { items?: Array<Record<string, unknown>> }).items
                        const hasItems = Array.isArray(items) && items.length > 0
                        const isMulti = hasItems && (items as unknown[]).length > 1
                        // Hide the single-outfit top header when we have a multi-item list
                        // (the items panel below covers it). For 0/1-item orders keep the
                        // existing top header for back-compat.
                        if (isMulti) return (
                            <div className="mb-4">
                                <h4 className="font-bold text-base text-white">{order.customer_name || order.customerName}</h4>
                                <p className="text-xs text-white/60 mt-0.5">{(items as unknown[]).length} items</p>
                            </div>
                        )
                        const stripped = String(order.sku || '').replace(/[_\-.\s](XXS|XS|S|M|L|XL|XXL|XXXL|FREE|FREESIZE)$/i, '')
                        const oid = String((order as unknown as { outfitId?: string; outfit_id?: string }).outfitId || (order as unknown as { outfit_id?: string }).outfit_id || '')
                        const img = order.image_url || order.imageUrl || itemImages[oid] || itemImages[stripped] || ''
                        return (
                            <div className="flex gap-4 mb-6">
                                <div className="w-20 h-20 rounded-xl overflow-hidden bg-gray-800 flex-shrink-0">
                                    {img && <img loading="lazy" src={img} className="w-full h-full object-cover" alt={order.outfit_name || order.outfitName || ''} />}
                                </div>
                                <div className="flex-1">
                                    <h4 className="font-bold text-base text-white">{order.customer_name || order.customerName}</h4>
                                    <p className="text-sm text-lime-glow">{order.outfit_name || order.outfitName}</p>
                                    {order.sku && <p className="text-xs text-lime-glow/70 mt-0.5 font-mono">SKU: {order.sku}</p>}
                                    <p className="text-xs text-white/70 mt-1">Size: {order.size || '—'}</p>
                                </div>
                            </div>
                        )
                    })()}

                    {(() => {
                        const items = (order as unknown as { items?: Array<Record<string, unknown>> }).items
                        if (!Array.isArray(items) || items.length < 1) return null
                        return (
                            <div className="bg-emerald-pine/30 border border-lime-glow/30 rounded-xl p-3 mb-4">
                                <p className="text-xs text-lime-glow/70 uppercase font-bold mb-2">Items ({items.length})</p>
                                <ul className="space-y-2">
                                    {items.map((it, idx) => {
                                        const name = String(it.outfitName || it.Title || it.name || 'Item')
                                        const sku = String(it.sku || it.SellerSKU || '')
                                        const stripped = sku.replace(/[_\-.\s](XXS|XS|S|M|L|XL|XXL|XXXL|FREE|FREESIZE)$/i, '')
                                        const oid = String(it.outfitId || '')
                                        const img = itemImages[oid] || itemImages[stripped] || itemImages[`name:${name.toLowerCase()}`] || ''
                                        const sz = String(it.size || '—')
                                        const q = Number(it.qty ?? it.QuantityOrdered ?? 1)
                                        return (
                                            <li key={idx} className="text-xs text-white/80 flex gap-2 items-start">
                                                <div className="w-12 h-12 rounded-lg overflow-hidden bg-gray-800 flex-shrink-0">
                                                    {img && <img loading="lazy" src={img} className="w-full h-full object-cover" alt={name} />}
                                                </div>
                                                <span className="px-1.5 py-0.5 bg-lime-glow/20 text-lime-glow rounded font-mono shrink-0 self-start">{q}× {sz}</span>
                                                <span className="flex-1 break-words">
                                                    {name}
                                                    {sku && <span className="text-white/40 font-mono"> · {sku}</span>}
                                                </span>
                                            </li>
                                        )
                                    })}
                                </ul>
                            </div>
                        )
                    })()}

                    {!isShipped && (
                        <div className="grid grid-cols-3 gap-3 mb-4">
                            <button onClick={() => onEdit(order)} className="py-3 px-4 bg-lime-glow text-emerald-pine rounded-xl font-semibold text-sm hover:bg-lime-glow/90 active:scale-95 transition">Edit Order</button>
                            <button onClick={() => onShip(order.id)} className="py-3 px-4 bg-transparent border-2 border-lime-glow text-lime-glow rounded-xl font-semibold text-sm hover:bg-lime-glow/10 active:scale-95 transition">Ship / Complete</button>
                            <button onClick={() => onReturn(order.id)} className="py-3 px-4 bg-amber-900/40 border-2 border-amber-500 text-amber-200 rounded-xl font-semibold text-sm hover:bg-amber-900/60 active:scale-95 transition">Return</button>
                        </div>
                    )}

                    <button onClick={() => onReorder(order)} className="w-full mb-4 py-2.5 px-4 bg-cyan-900/40 border-2 border-cyan-500/50 text-cyan-200 rounded-xl font-semibold text-sm hover:bg-cyan-900/60 active:scale-95 transition flex items-center justify-center gap-2">🔄 Reorder Same Outfit</button>

                    {isShipped && (
                        <div className="mb-4 space-y-2">
                            <p className="text-xs text-lime-glow/70 uppercase font-bold mb-2">Update Order Status</p>
                            <div className="grid grid-cols-3 gap-2">
                                {(['Order Shipped (Completed)', 'In Transit', 'Delivered'] as const).map((s, i) => (
                                    <button key={s} onClick={() => handleStatusUpdate(s)} disabled={isUpdating || order.status === s} className={`py-2 px-3 rounded-xl font-semibold text-xs transition disabled:opacity-50 ${order.status === s ? (i === 0 ? 'bg-lime-glow text-emerald-pine' : i === 1 ? 'bg-blue-500 text-white' : 'bg-green-500 text-white') : (i === 0 ? 'bg-emerald-pine/40 border-2 border-lime-glow/40 text-lime-glow hover:bg-lime-glow/10' : i === 1 ? 'bg-emerald-pine/40 border-2 border-blue-400/40 text-blue-300 hover:bg-blue-500/10' : 'bg-emerald-pine/40 border-2 border-green-400/40 text-green-300 hover:bg-green-500/10')}`}>
                                        {i === 0 ? '📦 Shipped' : i === 1 ? '🚚 In Transit' : '✅ Delivered'}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="bg-emerald-pine/40 border border-lime-glow/30 p-4 rounded-xl space-y-2 mb-4">
                        <div className="flex justify-between text-sm">
                            <span className="text-white/60">Amount:</span>
                            <span className="text-lime-glow font-semibold">₹{order.final_selling_price || order.finalSellingPrice || order.order_total || order.orderTotal || order.selling_price || order.sellingPrice || 0}</span>
                        </div>
                        <div className="flex justify-between text-sm">
                            <span className="text-white/60">Status:</span>
                            <span className={`font-semibold ${order.status === 'Delivered' ? 'text-green-400' : order.status === 'In Transit' ? 'text-blue-400' : 'text-white'}`}>{order.status}</span>
                        </div>
                        {awbNumber && <div className="flex justify-between text-sm"><span className="text-white/60">AWB:</span><span className="text-cyan-300 font-mono font-semibold">{awbNumber}</span></div>}
                        {courierName && <div className="flex justify-between text-sm"><span className="text-white/60">Courier:</span><span className="text-white font-semibold">{courierName}</span></div>}
                        {awbNumber && courierName && (
                            <button onClick={() => {
                                const urls: Record<string, string> = {
                                    'Delhivery': `https://www.delhivery.com/track/package/${awbNumber}`,
                                    'Shiprocket': `https://www.shiprocket.in/shipment-tracking/?order_id=${awbNumber}`,
                                    'BlueDart': `https://www.bluedart.com/tracking/${awbNumber}`,
                                }
                                window.open(urls[courierName] || `https://www.google.com/search?q=track+${courierName}+${awbNumber}`, '_blank')
                            }} className="w-full mt-1 text-xs font-bold text-cyan-300 bg-cyan-900/30 border border-cyan-500/40 rounded-lg px-3 py-2 hover:bg-cyan-900/50 transition flex items-center justify-center gap-1.5">🔍 Track Shipment</button>
                        )}
                    </div>

                    {timeline.length > 0 && (
                        <div className="mb-4 bg-emerald-pine/30 border border-lime-glow/20 p-4 rounded-xl">
                            <h4 className="text-xs font-bold text-lime-glow/80 uppercase mb-3">Order Timeline</h4>
                            <div className="relative pl-4">
                                <div className="absolute left-1.5 top-1 bottom-1 w-0.5 bg-lime-glow/30"></div>
                                {timeline.map((event, idx) => (
                                    <div key={idx} className="relative flex items-start gap-3 mb-3 last:mb-0">
                                        <div className="absolute -left-2.5 w-4 h-4 rounded-full bg-emerald-pine border-2 border-lime-glow/60 flex items-center justify-center text-[8px] z-10">{event.icon}</div>
                                        <div className="ml-3">
                                            <p className="text-xs font-semibold text-white">{event.label}</p>
                                            <p className="text-[10px] text-white/50">{event.date.toLocaleString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })}</p>
                                        </div>
                                    </div>
                                ))}
                            </div>
                        </div>
                    )}

                    <div className="bg-emerald-pine/30 border border-lime-glow/20 p-4 rounded-xl">
                        <div className="flex items-center justify-between mb-2">
                            <h4 className="text-xs font-bold text-lime-glow/80 uppercase">Notes</h4>
                            {!editingNote && <button onClick={() => { setNoteText(order.notes || ''); setEditingNote(true) }} className="text-[10px] font-bold text-cyan-300 hover:text-cyan-200">✏️ {order.notes ? 'Edit' : 'Add Note'}</button>}
                        </div>
                        {editingNote ? (
                            <div className="space-y-2">
                                <textarea value={noteText} onChange={e => setNoteText(e.target.value)} className="w-full p-2 bg-gray-800 text-white rounded-lg border border-lime-glow/30 text-sm resize-none" rows={3} placeholder="Add a note..." autoFocus />
                                <div className="flex gap-2">
                                    <button onClick={handleSaveNote} disabled={savingNote} className="flex-1 py-1.5 bg-lime-glow text-emerald-pine rounded-lg text-xs font-bold disabled:opacity-50">{savingNote ? 'Saving...' : 'Save'}</button>
                                    <button onClick={() => setEditingNote(false)} className="flex-1 py-1.5 bg-gray-800 text-white/60 rounded-lg text-xs font-bold">Cancel</button>
                                </div>
                            </div>
                        ) : order.notes ? <p className="text-sm text-white/80 whitespace-pre-wrap">{order.notes}</p> : <p className="text-xs text-white/40 italic">No notes</p>}
                    </div>
                </div>
            </div>
        </div>
    )
}

// ─── ShippingModal ────────────────────────────────────────────────────────────
const SHIP_COURIERS = ['Delhivery', 'Shiprocket', 'BlueDart', 'DTDC', 'Ecom Express', 'Xpressbees', 'India Post', 'Shadowfax', 'Other']

function ShippingModal({ visible, orderId, order, userProfile, onClose, onDataChanged }: {
    visible: boolean
    orderId: string | null
    order?: Order | null
    userProfile?: UserProfile | null
    onClose: () => void
    onDataChanged?: () => Promise<void>
}) {
    const hideCosts = isOperationsManager(userProfile)
    const [form, setForm] = useState({ sellingPrice: '', shippingCost: '', otherExpenses: '', awbNumber: '', courierName: '' })
    const [error, setError] = useState('')
    const [isSubmitting, setIsSubmitting] = useState(false)

    useEffect(() => {
        if (visible && order) {
            setForm({
                sellingPrice: String(order.final_selling_price || order.finalSellingPrice || order.selling_price || order.sellingPrice || ''),
                shippingCost: String(order.shipping_cost || order.shippingCost || ''),
                otherExpenses: String(order.other_expenses || order.otherExpenses || ''),
                awbNumber: order.awb_number || order.awbNumber || '',
                courierName: order.courier_name || order.courierName || '',
            })
        }
    }, [visible, order])

    if (!visible || !orderId) return null

    const hasExistingPrice = !!(order?.final_selling_price || order?.finalSellingPrice || order?.selling_price || order?.sellingPrice)

    const handleSubmit = async () => {
        const selling = parseFloat(form.sellingPrice)
        if (!hasExistingPrice && (isNaN(selling) || selling <= 0)) { setError('Valid selling price required.'); return }
        setIsSubmitting(true); setError('')
        try {
            const finalPrice = !isNaN(selling) && selling > 0
                ? selling
                : parseFloat(String(order?.final_selling_price || order?.finalSellingPrice || order?.selling_price || order?.sellingPrice || 0))
            const { error: err } = await supabase.from('production_orders').update({
                status: 'Order Shipped (Completed)',
                finalSellingPrice: finalPrice,
                shippingCost: parseFloat(form.shippingCost) || 0,
                otherExpenses: parseFloat(form.otherExpenses) || 0,
                awbNumber: form.awbNumber.trim() || '',
                courierName: form.courierName || '',
                updatedAt: new Date().toISOString(),
            }).eq('id', orderId)
            if (err) throw err
            await logOrderStatusChanged(
                order?.order_number || order?.orderNumber || orderId,
                'Order Shipped (Completed)',
                userProfile?.name || userProfile?.displayName || 'Unknown'
            )
            setForm({ sellingPrice: '', shippingCost: '', otherExpenses: '', awbNumber: '', courierName: '' })
            if (onDataChanged) await onDataChanged()
            onClose()
        } catch (e) { console.error(e); setError('Failed to ship order') }
        setIsSubmitting(false)
    }

    return (
        <div className="fixed inset-0 bg-black/60 z-[60] flex items-end sm:items-center justify-center backdrop-blur-sm">
            <div className="bg-gray-950 w-full sm:max-w-sm sm:rounded-2xl rounded-t-3xl p-6 pb-8 shadow-2xl border-2 border-lime-glow/40">
                <h3 className="text-lg font-bold text-white mb-4">Complete Shipping</h3>
                {hasExistingPrice && (
                    <div className="mb-4 p-3 bg-green-900/30 border border-green-700 text-green-300 text-sm rounded-lg">✓ Order pricing already set. You can edit below or just confirm.</div>
                )}
                {error && <div className="mb-3 p-2 bg-red-900/50 text-red-300 text-sm rounded">{error}</div>}
                <div className="space-y-3 mb-4">
                    <div>
                        <label className="text-xs font-bold text-lime-glow/70 uppercase">AWB / Tracking Number</label>
                        <input type="text" className="w-full p-2 bg-gray-800 text-white border border-lime-glow/30 rounded-xl mt-1" value={form.awbNumber} onChange={e => setForm({ ...form, awbNumber: e.target.value })} placeholder="e.g., 1234567890" />
                    </div>
                    <div>
                        <label className="text-xs font-bold text-lime-glow/70 uppercase">Courier</label>
                        <select className="w-full p-2 bg-gray-800 text-white border border-lime-glow/30 rounded-xl mt-1" value={form.courierName} onChange={e => setForm({ ...form, courierName: e.target.value })}>
                            <option value="">Select Courier</option>
                            {SHIP_COURIERS.map(c => <option key={c} value={c}>{c}</option>)}
                        </select>
                    </div>
                    <div>
                        <label className="text-xs font-bold text-lime-glow/70 uppercase">Selling Price (₹)</label>
                        <input type="number" className="w-full p-2 bg-gray-800 text-white border border-lime-glow/30 rounded-xl mt-1" value={form.sellingPrice} onChange={e => setForm({ ...form, sellingPrice: e.target.value })} placeholder={hasExistingPrice ? '(Pre-filled)' : 'Required'} />
                    </div>
                    {!hideCosts && <div>
                        <label className="text-xs font-bold text-lime-glow/70 uppercase">Shipping Cost (₹)</label>
                        <input type="number" className="w-full p-2 bg-gray-800 text-white border border-lime-glow/30 rounded-xl mt-1" value={form.shippingCost} onChange={e => setForm({ ...form, shippingCost: e.target.value })} placeholder="Optional" />
                    </div>}
                    {!hideCosts && <div>
                        <label className="text-xs font-bold text-lime-glow/70 uppercase">Additional Expenses (₹)</label>
                        <input type="number" className="w-full p-2 bg-gray-800 text-white border border-lime-glow/30 rounded-xl mt-1" value={form.otherExpenses} onChange={e => setForm({ ...form, otherExpenses: e.target.value })} placeholder="Optional" />
                    </div>}
                </div>
                <div className="flex gap-3">
                    <button onClick={handleSubmit} disabled={isSubmitting} className="flex-1 bg-lime-glow text-emerald-pine py-3 rounded-xl font-bold hover:bg-lime-glow/90 disabled:opacity-50">{hasExistingPrice ? 'Confirm & Ship' : 'Confirm Ship'}</button>
                    <button onClick={onClose} disabled={isSubmitting} className="flex-1 bg-gray-800 text-white/70 py-3 rounded-xl font-bold">Cancel</button>
                </div>
            </div>
        </div>
    )
}

// ─── LegacyOrderModal ─────────────────────────────────────────────────────────
const LEGACY_DEFAULT_FORM = {
    orderNumber: '', customerName: '', outfitName: '', size: 'M', fabricId: '',
    status: 'Sent to Tailor', sellingPrice: '', deductStock: false, cutAmount: '',
    notes: '', phone: '', address: '', discount: '', source: '', acquisitionCost: String(DEFAULT_ORDER_COSTS.acquisitionCost),
    paymentMethod: 'Prepaid', city: '', state: '', codCharge: '', shippingCost: '',
    codRemittanceDate: '', stitchingCost: String(DEFAULT_ORDER_COSTS.stitchingCost), fabricCost: String(DEFAULT_ORDER_COSTS.fabricCost), deliveryCost: String(DEFAULT_ORDER_COSTS.deliveryCost),
    platform: 'Shopify',
}

function LegacyOrderModal({ visible, inventoryItems = [], allOrders = [], userProfile, onClose, onDataChanged, editOrder = null, initialForm = null }: {
    visible: boolean
    inventoryItems?: InventoryItem[]
    allOrders?: Order[]
    userProfile?: UserProfile | null
    onClose: () => void
    onDataChanged?: () => Promise<void>
    editOrder?: Order | null
    initialForm?: Record<string, unknown> | null
}) {
    const [form, setForm] = useState<Record<string, unknown>>(LEGACY_DEFAULT_FORM)
    const hideCosts = isOperationsManager(userProfile)
    const [isUploading, setIsUploading] = useState(false)
    const [submissionId, setSubmissionId] = useState(() => crypto.randomUUID())
    const [error, setError] = useState('')
    const [customerSuggestion, setCustomerSuggestion] = useState<{ name: string; address: string; city: string; state: string; paymentMethod: string; orderCount: number } | null>(null)
    const imageMap = useImageMap(visible)

    useEffect(() => {
        if (!visible) return
        setSubmissionId(crypto.randomUUID())
        if (editOrder) {
            const custName = editOrder.customer_name || editOrder.customerName || ''
            // Auto-lookup phone/address/city/state from previous orders for this customer
            const prevOrderWithContact = allOrders
                .filter(o => {
                    const n = (o.customer_name || o.customerName || '').toLowerCase()
                    return n === custName.toLowerCase() && (o.phone || o.address)
                })
                .sort((a, b) => new Date(String(b.created_at || b.createdAt || 0)).getTime() - new Date(String(a.created_at || a.createdAt || 0)).getTime())[0]
            setForm({
                orderNumber: editOrder.order_number || editOrder.orderNumber || '',
                customerName: custName,
                outfitName: editOrder.outfit_name || editOrder.outfitName || '',
                size: editOrder.size || 'M',
                fabricId: editOrder.fabric_id || editOrder.fabricId || '',
                status: editOrder.status || 'Ready to Ship',
                sellingPrice: String(editOrder.final_selling_price ?? editOrder.finalSellingPrice ?? editOrder.selling_price ?? editOrder.sellingPrice ?? ''),
                deductStock: false,
                cutAmount: String(editOrder.cut_amount || editOrder.cutAmount || ''),
                notes: editOrder.notes || '',
                phone: editOrder.phone || prevOrderWithContact?.phone || '',
                address: editOrder.address || prevOrderWithContact?.address || '',
                discount: String(editOrder.discount || ''),
                source: editOrder.source || '',
                acquisitionCost: String(editOrder.acquisition_cost || editOrder.acquisitionCost || ''),
                paymentMethod: editOrder.payment_method || editOrder.paymentMethod || 'Prepaid',
                city: editOrder.city || prevOrderWithContact?.city || '',
                state: editOrder.state || prevOrderWithContact?.state || '',
                codCharge: String(editOrder.cod_charge || editOrder.codCharge || ''),
                shippingCost: String(editOrder.shipping_cost || editOrder.shippingCost || ''),
                codRemittanceDate: String(editOrder.cod_remittance_date || editOrder.codRemittanceDate || ''),
                stitchingCost: String(editOrder.stitching_cost || editOrder.stitchingCost || ''),
                fabricCost: String(editOrder.fabric_cost || editOrder.fabricCost || ''),
                deliveryCost: String(editOrder.delivery_cost || editOrder.deliveryCost || ''),
                platform: normalizePlatform(editOrder.platform),
            })
        } else if (initialForm && Object.keys(initialForm).length > 0) {
            setForm({ ...LEGACY_DEFAULT_FORM, ...initialForm })
        } else {
            setForm(LEGACY_DEFAULT_FORM)
        }
        setError('')
        setCustomerSuggestion(null)
    }, [visible, editOrder, initialForm])

    const handlePhoneChange = (phone: string) => {
        setForm(prev => ({ ...prev, phone }))
        setCustomerSuggestion(null)
        if (phone.length >= 10) {
            const cleanPhone = phone.replace(/\D/g, '').slice(-10)
            const matchingOrder = allOrders
                .filter(o => {
                    const op = (o.phone || '').replace(/\D/g, '').slice(-10)
                    return op === cleanPhone && (o.customer_name || o.customerName)
                })
                .sort((a, b) => new Date(String(b.created_at || b.createdAt || 0)).getTime() - new Date(String(a.created_at || a.createdAt || 0)).getTime())[0]
            if (matchingOrder && !form.customerName) {
                setCustomerSuggestion({
                    name: matchingOrder.customer_name || matchingOrder.customerName || '',
                    address: matchingOrder.address || '',
                    city: matchingOrder.city || '',
                    state: matchingOrder.state || '',
                    paymentMethod: matchingOrder.payment_method || matchingOrder.paymentMethod || 'Prepaid',
                    orderCount: allOrders.filter(o => (o.phone || '').replace(/\D/g, '').slice(-10) === cleanPhone).length,
                })
            }
        }
    }

    const applyCustomerSuggestion = () => {
        if (!customerSuggestion) return
        setForm(prev => ({
            ...prev,
            customerName: customerSuggestion.name,
            address: customerSuggestion.address,
            city: customerSuggestion.city,
            state: customerSuggestion.state,
            paymentMethod: customerSuggestion.paymentMethod,
        }))
        setCustomerSuggestion(null)
    }

    if (!visible) return null

    const handleSubmit = async (keepOpen = false) => {
        setIsUploading(true); setError('')
        try {
            const { orderNumber, customerName, outfitName, size, fabricId, status, sellingPrice, notes, phone, address, discount, source, acquisitionCost, paymentMethod, city, state, codCharge, shippingCost, codRemittanceDate, stitchingCost, fabricCost, deliveryCost, platform } = form
            if (!orderNumber || !customerName) throw new Error('Order # and Customer Name are required')
            if (!editOrder && (!phone || String(phone).trim() === '')) throw new Error('Phone number is required')
            if (!outfitName || String(outfitName).trim() === '') throw new Error('Outfit is required')
            if (!editOrder) {
                const existing = allOrders.find(o => o.id !== submissionId && normalizePlatform(o.platform) === normalizePlatform(String(platform || 'Shopify')) && (o.order_number || o.orderNumber || '').toString().trim().toLowerCase() === String(orderNumber).trim().toLowerCase())
                if (existing) throw new Error(`Order #${orderNumber} already exists on this platform. Edit the existing order instead.`)
            }
            const linkedOutfit = inventoryItems.find(i => (i.name || '').toLowerCase() === String(outfitName).toLowerCase() && i.type === 'outfit')
            if (!linkedOutfit) throw new Error(`Outfit '${outfitName}' must be an existing outfit in Inventory.`)

            const orderData: Record<string, unknown> = {
                id: editOrder?.id || submissionId,
                orderNumber: orderNumber,
                customerName: customerName,
                outfitName: linkedOutfit.name,
                outfitId: linkedOutfit.id,
                quantity: editOrder?.quantity || 1,
                size,
                status,
                notes,
                phone,
                address,
                discount: parseFloat(String(discount)) || 0,
                source,
                platform: platform || 'Shopify',
                acquisitionCost: parseFloat(String(acquisitionCost)) || 0,
                paymentMethod: paymentMethod || 'Prepaid',
                city: city || '',
                state: state || '',
                codCharge: parseFloat(String(codCharge)) || 0,
                shippingCost: parseFloat(String(shippingCost)) || 0,
                codRemittanceDate: codRemittanceDate || '',
                stitchingCost: parseFloat(String(stitchingCost)) || 0,
                fabricCost: parseFloat(String(fabricCost)) || 0,
                deliveryCost: parseFloat(String(deliveryCost)) || 0,
                usedByEmail: userProfile?.name || userProfile?.email || 'Unknown',
            }

            if (fabricId) {
                const fabric = inventoryItems.find(f => f.id === fabricId)
                if (fabric) {
                    orderData.fabricId = fabricId
                    orderData.fabricName = fabric.name
                }
            }

            // Always recompute finalSellingPrice authoritatively from selling price − discount
            const spNum = parseFloat(String(sellingPrice)) || 0
            const discNum = parseFloat(String(discount)) || 0
            if (spNum > 0) orderData.finalSellingPrice = Math.max(0, spNum - discNum)

            if (editOrder && editOrder.id) {
                const { error: err } = await supabase.from('production_orders').update({ ...orderData, updatedAt: new Date().toISOString() }).eq('id', editOrder.id)
                if (err) throw err
                if (editOrder.status !== String(status)) {
                    await logOrderStatusChanged(String(orderNumber), String(status), userProfile?.name || userProfile?.displayName || 'Unknown')
                }
            } else {
                const { error: err } = await supabase.from('production_orders').upsert({ ...orderData, createdAt: new Date().toISOString() }, { onConflict: 'id' })
                if (err) throw err
                await logOrderCreated(String(orderNumber), String(customerName), userProfile?.name || userProfile?.displayName || 'Unknown')
            }

            setSubmissionId(crypto.randomUUID())

            if (keepOpen) {
                setForm({
                    ...LEGACY_DEFAULT_FORM,
                    customerName: String(form.customerName),
                    phone: String(form.phone),
                    address: String(form.address),
                    city: String(form.city),
                    state: String(form.state),
                    paymentMethod: String(form.paymentMethod),
                    platform: String(form.platform),
                })
            } else {
                setForm(LEGACY_DEFAULT_FORM)
            }
            if (onDataChanged) await onDataChanged()
            if (!keepOpen) onClose()
        } catch (e) { console.error(e); setError((e as Error).message || 'Failed to save order') }
        finally { setIsUploading(false) }
    }

    const fabricsList = inventoryItems.filter(i => i.type === 'fabric')
    const outfitsList = inventoryItems.filter(i => i.type === 'outfit')

    return (
        <div className="fixed inset-0 bg-black/70 z-[60] flex items-end sm:items-center justify-center backdrop-blur-sm">
            <div className="bg-gray-950 w-full sm:max-w-lg sm:rounded-3xl rounded-t-3xl shadow-2xl h-[92vh] sm:h-auto sm:max-h-[90vh] flex flex-col border-2 border-lime-glow/40">
                <div className="p-6 border-b border-lime-glow/40 bg-emerald-pine flex items-center justify-between flex-shrink-0">
                    <h3 className="text-xl font-bold text-white">{editOrder ? 'Edit Order' : 'Past Order'}</h3>
                    <button onClick={onClose} className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"><X className="w-5 h-5" /></button>
                </div>
                <div className="flex-1 overflow-y-auto">
                    {error && <div className="m-4 mb-0 p-3 bg-red-900/50 border border-red-500/50 text-red-200 text-sm rounded-xl">{error}</div>}
                    <div className="space-y-4 p-6 pt-4">
                        {/* Customer Details */}
                        <div className="bg-gray-900/80 p-3 rounded-xl border border-emerald-pine/60">
                            <h4 className="text-xs font-bold text-lime-glow uppercase mb-2">Customer Details</h4>
                            <div className="grid grid-cols-2 gap-3 mb-2">
                                <input className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Order # (Required)" value={String(form.orderNumber || '')} onChange={e => setForm({ ...form, orderNumber: e.target.value })} />
                                <input className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Customer Name (Required)" value={String(form.customerName || '')} onChange={e => setForm({ ...form, customerName: e.target.value })} />
                            </div>
                            <div className="grid grid-cols-2 gap-3 mb-2">
                                <div>
                                    <input className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Phone (Required)" value={String(form.phone || '')} onChange={e => handlePhoneChange(e.target.value)} />
                                    {customerSuggestion && (
                                        <button type="button" onClick={applyCustomerSuggestion} className="w-full mt-1 px-2 py-1.5 rounded-lg bg-cyan-900/50 border border-cyan-400/50 text-left hover:bg-cyan-900/70">
                                            <p className="text-[10px] font-bold text-cyan-200">🔍 {customerSuggestion.name}</p>
                                            <p className="text-[8px] text-cyan-300/60">{customerSuggestion.orderCount} past order{customerSuggestion.orderCount !== 1 ? 's' : ''} · Tap to fill</p>
                                        </button>
                                    )}
                                </div>
                                <input className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Address" value={String(form.address || '')} onChange={e => setForm({ ...form, address: e.target.value })} />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <input className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="City" value={String(form.city || '')} onChange={e => setForm({ ...form, city: e.target.value })} />
                                <input className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="State" value={String(form.state || '')} onChange={e => setForm({ ...form, state: e.target.value })} />
                            </div>
                        </div>

                        {/* Product Info */}
                        <div className="bg-gray-900/80 p-3 rounded-xl border border-emerald-pine/60">
                            <h4 className="text-xs font-bold text-lime-glow uppercase mb-2">Product Info</h4>
                            <div className="space-y-2 mb-2">
                                <ImageSelect
                                    options={outfitsList.map(o => ({ id: o.id, name: o.name || '', imageUrl: imageMap[o.id] || o.image_url || o.imageUrl || '', subtitle: `₹${o.selling_price || o.sellingPrice || 0}` }))}
                                    value={String(form.outfitName || '')}
                                    onChange={v => setForm({ ...form, outfitName: v })}
                                    placeholder="— Select Outfit —"
                                    valueKey="name"
                                    dark={true}
                                />
                                <select className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" value={String(form.size || 'M')} onChange={e => setForm({ ...form, size: e.target.value })}>
                                    {['XS', 'S', 'M', 'L', 'XL', 'XXL'].map(s => <option key={s}>{s}</option>)}
                                </select>
                            </div>
                            <ImageSelect
                                options={fabricsList.map(f => ({ id: f.id, name: f.name || '', imageUrl: imageMap[f.id] || f.image_url || f.imageUrl || '', subtitle: `${parseFloat(String(f.current_length || f.currentLength || 0)).toFixed(1)} ${(f as unknown as Record<string, unknown>).unit || 'm'}` }))}
                                value={String(form.fabricId || '')}
                                onChange={v => setForm({ ...form, fabricId: v })}
                                placeholder="— Select Fabric (Optional) —"
                                dark={true}
                            />
                            <textarea className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm mt-2" rows={2} placeholder="Notes" value={String(form.notes || '')} onChange={e => setForm({ ...form, notes: e.target.value })} />
                        </div>

                        {/* Status & Pricing */}
                        <div className="bg-gray-900/80 p-3 rounded-xl border border-emerald-pine/60">
                            <h4 className="text-xs font-bold text-lime-glow uppercase mb-2">Status &amp; Pricing</h4>
                            <select className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm mb-2" value={String(form.status || 'Ready to Ship')} onChange={e => setForm({ ...form, status: e.target.value })}>
                                {['Ready to Ship', 'Sent to Tailor', 'Received from Tailor', 'Order Shipped (Completed)', 'In Transit', 'Delivered', 'Cancelled'].map(s => <option key={s}>{s}</option>)}
                            </select>
                            <div className="grid grid-cols-2 gap-3 mb-2">
                                <select className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" value={String(form.paymentMethod || 'Prepaid')} onChange={e => setForm({ ...form, paymentMethod: e.target.value })}>
                                    <option value="Prepaid">Prepaid</option><option value="COD">COD</option>
                                </select>
                                <select className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" value={String(form.platform || 'Shopify')} onChange={e => setForm({ ...form, platform: e.target.value })}>
                                    {PLATFORMS.map(p => <option key={p} value={p}>{PLATFORM_COLORS[p].emoji} {p}</option>)}
                                </select>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <input type="number" className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Selling Price (₹)" value={String(form.sellingPrice || '')} onChange={e => setForm({ ...form, sellingPrice: e.target.value })} />
                                <input type="number" className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Discount (₹)" value={String(form.discount || '')} onChange={e => setForm({ ...form, discount: e.target.value })} />
                            </div>
                        </div>

                        {/* Costs */}
                        {!hideCosts && <div className="bg-gray-900/80 p-3 rounded-xl border border-emerald-pine/60">
                            <h4 className="text-xs font-bold text-lime-glow uppercase mb-2">Costs</h4>
                            <div className="grid grid-cols-2 gap-3 mb-2">
                                <input type="number" className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Stitching Cost (₹)" value={String(form.stitchingCost || '')} onChange={e => setForm({ ...form, stitchingCost: e.target.value })} />
                                <input type="number" className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Fabric Cost (₹)" value={String(form.fabricCost || '')} onChange={e => setForm({ ...form, fabricCost: e.target.value })} />
                            </div>
                            <div className="grid grid-cols-2 gap-3 mb-2">
                                <input type="number" className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Delivery Cost (₹)" value={String(form.deliveryCost || '')} onChange={e => setForm({ ...form, deliveryCost: e.target.value })} />
                                <input type="number" className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Acquisition Cost (₹)" value={String(form.acquisitionCost || '')} onChange={e => setForm({ ...form, acquisitionCost: e.target.value })} />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <input type="number" className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="COD Charge (₹)" value={String(form.codCharge || '')} onChange={e => setForm({ ...form, codCharge: e.target.value })} />
                                <input type="number" className="w-full p-2 bg-gray-800 text-white rounded-lg border-2 border-lime-glow/40 text-sm" placeholder="Shipping Cost (₹)" value={String(form.shippingCost || '')} onChange={e => setForm({ ...form, shippingCost: e.target.value })} />
                            </div>
                        </div>}
                    </div>
                </div>
                <div className="p-6 pt-4 border-t border-lime-glow/40 flex gap-3 flex-shrink-0 bg-gray-950 sm:rounded-b-3xl">
                    <button onClick={() => handleSubmit(false)} disabled={isUploading} className="flex-1 bg-lime-glow text-emerald-pine py-3 rounded-xl font-bold shadow-lg hover:bg-lime-glow/90 active:scale-95 transition-all disabled:opacity-50">
                        {isUploading ? 'Saving...' : (editOrder ? 'Update Order' : 'Add Record')}
                    </button>
                    {!editOrder && (
                        <button onClick={() => handleSubmit(true)} disabled={isUploading} className="flex-1 bg-white/10 text-white py-3 rounded-xl font-bold shadow-lg hover:bg-white/20 active:scale-95 border border-lime-glow/40 disabled:opacity-50">
                            Add Another
                        </button>
                    )}
                </div>
            </div>
        </div>
    )
}

// ─── ReturnModal ──────────────────────────────────────────────────────────────
function ReturnModal({ visible, orderId, orderNumber, userProfile, onClose, onDataChanged, inventoryItems = [], allOrders = [] }: {
    visible: boolean
    orderId: string | null
    orderNumber?: string
    userProfile?: UserProfile | null
    onClose: () => void
    onDataChanged?: () => Promise<void>
    inventoryItems?: InventoryItem[]
    allOrders?: Order[]
}) {
    const [transactionType, setTransactionType] = useState<'return' | 'exchange'>('return')
    const hideCosts = isOperationsManager(userProfile)
    const [form, setForm] = useState({ returnCost: '', returnReason: '', exchangeOutfitId: '', exchangeSize: 'M', exchangeQuantity: '1', additionalCost: '0' })
    const [isSaving, setIsSaving] = useState(false)
    const [error, setError] = useState('')

    if (!visible || !orderId) return null

    const currentOrder = allOrders.find(o => o.id === orderId)

    const outfitsWithStock = inventoryItems
        .filter(item => {
            if (item.type !== 'outfit') return false
            const bd = item.stock_breakdown || item.stockBreakdown
            return bd && Object.values(bd).reduce((s: number, v) => s + (parseInt(String(v)) || 0), 0) > 0
        })
        .map(item => ({
            ...item,
            totalStock: Object.values(item.stock_breakdown || item.stockBreakdown || {}).reduce((s: number, v) => s + (parseInt(String(v)) || 0), 0),
        }))

    const selectedEx = outfitsWithStock.find(o => o.id === form.exchangeOutfitId)

    const submitReturn = async () => {
        setIsSaving(true); setError('')
        try {
            if (transactionType === 'return') {
                const { error: err } = await supabase.from('production_orders').update({
                    status: 'Returned',
                    returnCost: parseFloat(form.returnCost) || 0,
                    returnReason: form.returnReason || '',
                    returnedAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                }).eq('id', orderId)
                if (err) throw err
                // Restore inventory for stock orders
                const orderType = currentOrder?.order_type || currentOrder?.orderType
                const outfitId = String(currentOrder?.outfit_id || currentOrder?.outfitId || '')
                if (orderType === 'stock' && outfitId) {
                    const size = String(currentOrder?.size || '')
                    const qty = parseInt(String(currentOrder?.quantity || 1))
                    if (size && qty > 0) {
                        const { data } = await supabase.from('fabrics').select('stockBreakdown').eq('id', outfitId).single()
                        if (data) {
                            const bd = { ...((data.stockBreakdown || {}) as Record<string, number>) }
                            bd[size] = (parseInt(String(bd[size])) || 0) + qty
                            await supabase.from('fabrics').update({ stockBreakdown: bd, updatedAt: new Date().toISOString() }).eq('id', outfitId)
                            const newTotal = Object.values(bd).reduce((s: number, v) => s + (parseInt(String(v)) || 0), 0)
                            await logStockChange(supabase, {
                                fabricId: outfitId,
                                type: 'ORDER_RESTORE',
                                size,
                                qtyChange: qty,
                                newTotal,
                                orderId: orderId,
                                orderNumber: orderNumber || null,
                                source: 'Return',
                                userEmail: userProfile?.name || userProfile?.displayName || null,
                                notes: form.returnReason || 'Order returned',
                            })
                        }
                    }
                }
                await logOrderStatusChanged(orderNumber || orderId, 'Returned', userProfile?.name || userProfile?.displayName || 'Unknown')
            } else {
                if (!form.exchangeOutfitId || !form.exchangeSize || !form.exchangeQuantity) {
                    setError('Please select exchange outfit, size, and quantity'); setIsSaving(false); return
                }
                const exchangeQty = parseInt(form.exchangeQuantity)
                const exBd = (selectedEx?.stock_breakdown || selectedEx?.stockBreakdown || {}) as Record<string, unknown>
                const available = parseInt(String(exBd[form.exchangeSize])) || 0
                if (exchangeQty > available) {
                    setError(`Not enough stock! Only ${available} in size ${form.exchangeSize}`); setIsSaving(false); return
                }
                // Mark original order as exchanged
                const { error: e1 } = await supabase.from('production_orders').update({
                    status: 'Exchanged',
                    returnReason: form.returnReason || 'Exchange',
                    updatedAt: new Date().toISOString(),
                }).eq('id', orderId)
                if (e1) throw e1
                // Restore original outfit stock
                const origOutfitId = String(currentOrder?.outfit_id || currentOrder?.outfitId || '')
                if (origOutfitId) {
                    const origSize = String(currentOrder?.size || '')
                    const origQty = parseInt(String(currentOrder?.quantity || 1))
                    if (origSize && origQty > 0) {
                        const { data } = await supabase.from('fabrics').select('stockBreakdown').eq('id', origOutfitId).single()
                        if (data) {
                            const bd = { ...((data.stockBreakdown || {}) as Record<string, number>) }
                            bd[origSize] = (parseInt(String(bd[origSize])) || 0) + origQty
                            await supabase.from('fabrics').update({ stockBreakdown: bd, updatedAt: new Date().toISOString() }).eq('id', origOutfitId)
                            const newTotal = Object.values(bd).reduce((s: number, v) => s + (parseInt(String(v)) || 0), 0)
                            await logStockChange(supabase, {
                                fabricId: origOutfitId,
                                type: 'EXCHANGE_OUT',
                                size: origSize,
                                qtyChange: origQty,
                                newTotal,
                                orderId: orderId,
                                orderNumber: orderNumber || null,
                                source: 'Exchange',
                                userEmail: userProfile?.name || userProfile?.displayName || null,
                                notes: 'Original outfit restored on exchange',
                            })
                        }
                    }
                }
                // Deduct exchange outfit stock
                const { data: exData } = await supabase.from('fabrics').select('stockBreakdown').eq('id', form.exchangeOutfitId).single()
                if (exData) {
                    const bd = { ...((exData.stockBreakdown || {}) as Record<string, number>) }
                    bd[form.exchangeSize] = (parseInt(String(bd[form.exchangeSize])) || 0) - exchangeQty
                    await supabase.from('fabrics').update({ stockBreakdown: bd, updatedAt: new Date().toISOString() }).eq('id', form.exchangeOutfitId)
                    const newTotal = Object.values(bd).reduce((s: number, v) => s + (parseInt(String(v)) || 0), 0)
                    await logStockChange(supabase, {
                        fabricId: form.exchangeOutfitId,
                        type: 'EXCHANGE_IN',
                        size: form.exchangeSize,
                        qtyChange: -exchangeQty,
                        newTotal,
                        orderId: orderId,
                        orderNumber: orderNumber || null,
                        source: 'Exchange',
                        userEmail: userProfile?.name || userProfile?.displayName || null,
                        notes: 'Replacement outfit deducted on exchange',
                    })
                }
                await logOrderStatusChanged(orderNumber || orderId, 'Exchanged', userProfile?.name || userProfile?.displayName || 'Unknown')
            }
            if (onDataChanged) await onDataChanged()
            onClose()
        } catch (e) { console.error(e); setError((e as Error).message || 'Failed to process transaction') }
        finally { setIsSaving(false) }
    }

    return (
        <div className="fixed inset-0 bg-black/70 z-[60] flex items-end sm:items-center justify-center backdrop-blur-sm">
            <div className="bg-gray-950 w-full sm:max-w-md rounded-t-3xl sm:rounded-3xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border-2 border-lime-glow/40">
                <div className="bg-emerald-pine p-6 border-b border-lime-glow/40 flex justify-between items-center flex-shrink-0">
                    <h3 className="font-bold text-lg text-white">{transactionType === 'return' ? 'Return Order' : 'Exchange Order'}</h3>
                    <button onClick={onClose} className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"><X className="w-5 h-5" /></button>
                </div>
                <div className="px-6 pt-4 flex-shrink-0">
                    <div className="bg-emerald-pine rounded-2xl p-1 flex gap-1 border-2 border-lime-glow/40">
                        {(['return', 'exchange'] as const).map(t => (
                            <button key={t} onClick={() => setTransactionType(t)} className={`flex-1 py-2 rounded-xl text-sm font-bold transition-all ${transactionType === t ? 'bg-lime-glow text-emerald-pine shadow' : 'text-lime-glow/60'}`}>
                                {t === 'return' ? 'Return Only' : 'Exchange'}
                            </button>
                        ))}
                    </div>
                </div>
                <div className="p-6 overflow-y-auto flex-1">
                    {error && <div className="mb-3 p-3 bg-red-900/50 border border-red-500/50 text-red-200 text-sm rounded-xl">{error}</div>}
                    {currentOrder && (
                        <div className="mb-4 p-3 bg-emerald-900/40 border border-lime-glow/30 rounded-xl">
                            <p className="text-xs text-lime-glow/70 mb-1">Original Order</p>
                            <p className="text-sm font-bold text-white">{currentOrder.outfit_name || currentOrder.outfitName}</p>
                            <p className="text-xs text-lime-glow">Size: {currentOrder.size} | Qty: {currentOrder.quantity || 1}</p>
                        </div>
                    )}
                    {transactionType === 'return' ? (
                        <div className="space-y-3">
                            <div>
                                {!hideCosts && <><label className="text-xs font-bold text-lime-glow/80 uppercase mb-1 block">Return Cost (₹)</label>
                                <input type="number" step="0.01" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 text-sm" placeholder="Optional" value={form.returnCost} onChange={e => setForm({ ...form, returnCost: e.target.value })} /></>}
                            </div>
                            <div>
                                <label className="text-xs font-bold text-lime-glow/80 uppercase mb-1 block">Reason for Return</label>
                                <textarea rows={3} className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 text-sm" placeholder="Why is this being returned?" value={form.returnReason} onChange={e => setForm({ ...form, returnReason: e.target.value })} />
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <div>
                                <label className="text-xs font-bold text-lime-glow/80 uppercase mb-1 block">Reason for Exchange</label>
                                <textarea rows={2} className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 text-sm" placeholder="Why exchange?" value={form.returnReason} onChange={e => setForm({ ...form, returnReason: e.target.value })} />
                            </div>
                            <div className="border-t border-lime-glow/20 pt-3">
                                <p className="text-xs font-bold text-lime-glow mb-2">EXCHANGE WITH:</p>
                                <select className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 text-sm mb-2" value={form.exchangeOutfitId} onChange={e => setForm({ ...form, exchangeOutfitId: e.target.value })}>
                                    <option value="">Choose outfit...</option>
                                    {outfitsWithStock.map(o => <option key={o.id} value={o.id}>{o.name} ({o.totalStock} pcs)</option>)}
                                </select>
                                {selectedEx && (
                                    <div className="mb-2 p-2 bg-emerald-900/40 border border-lime-glow/30 rounded-lg">
                                        <p className="text-xs text-lime-glow/70 mb-1">Available:</p>
                                        <div className="flex gap-1 flex-wrap">
                                            {['XS', 'S', 'M', 'L', 'XL', 'XXL'].map(size => {
                                                const bd = selectedEx.stock_breakdown || selectedEx.stockBreakdown || {}
                                                const stock = parseInt(String((bd as Record<string, unknown>)[size])) || 0
                                                if (!stock) return null
                                                return <div key={size} className="px-2 py-1 rounded-full text-xs font-bold bg-lime-400/80 text-emerald-900">{size}: {stock}</div>
                                            })}
                                        </div>
                                    </div>
                                )}
                                <div className="grid grid-cols-2 gap-2">
                                    <select className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 text-sm" value={form.exchangeSize} onChange={e => setForm({ ...form, exchangeSize: e.target.value })}>
                                        {['XS', 'S', 'M', 'L', 'XL', 'XXL'].map(s => <option key={s} value={s}>{s}</option>)}
                                    </select>
                                    <input type="number" min="1" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 text-sm" value={form.exchangeQuantity} onChange={e => setForm({ ...form, exchangeQuantity: e.target.value })} />
                                </div>
                            </div>
                        </div>
                    )}
                </div>
                <div className="p-6 border-t border-lime-glow/40 bg-gray-950 flex gap-3 flex-shrink-0">
                    <button onClick={submitReturn} disabled={isSaving} className="flex-1 bg-lime-glow text-emerald-pine py-3 rounded-xl font-bold shadow-lg hover:bg-lime-glow/90 active:scale-95 disabled:opacity-50">
                        {isSaving ? 'Processing...' : (transactionType === 'return' ? 'Confirm Return' : 'Confirm Exchange')}
                    </button>
                    <button onClick={onClose} className="flex-1 bg-white/10 text-white py-3 rounded-xl font-bold shadow-lg hover:bg-white/20 active:scale-95 border border-lime-glow/40">Cancel</button>
                </div>
            </div>
        </div>
    )
}

// ─── Component ───────────────────────────────────────────────────────────────

export default function Orders({
    allOrders = [],
    inventoryItems = [],
    productionBatches = [],
    userProfile,
    onViewOrder,
    onShowLegacyModal,
    onCancelOrder,
    onDeleteOrder,
    onOpenShipping,
    onDataChanged,
    globalBatchMode,
    globalBatchScannedOrders,
    globalBatchScanPlatform,
    onGlobalToggleBatchMode,
    onGlobalBatchEntryAdded,
    onGlobalBatchClear,
    onGlobalBatchRemove,
    onGlobalBatchPlatformChange,
}: OrdersProps) {
    const hideCosts = isOperationsManager(userProfile)
    const [stockOrderForm, setStockOrderForm] = useState<StockOrderForm>({
        orderNumber: '', invoiceNumber: '', outfitId: '', size: 'M', quantity: '1',
        customerName: '', phone: '', address: '', sellingPrice: '', stitchingCost: '',
        fabricCost: '', productionCost: '', platform: 'Shopify',
    })
    const [orderFilterStatus, setOrderFilterStatus] = useState('active')
    const [visibleOrderCount, setVisibleOrderCount] = useState(50)
    const [orderSort, setOrderSort] = useState('date_desc')
    const [orderSearch, setOrderSearch] = useState('')
    const [orderDateRange, setOrderDateRange] = useState('30d')
    const [quickStatusFilter, setQuickStatusFilter] = useState('')
    const [platformFilter, setPlatformFilter] = useState('')
    const [isUploading, setIsUploading] = useState(false)
    const [physicalLabels, setPhysicalLabels] = useState<PhysicalLabel[]>([])
    const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({ stock: false })
    const [selectedOrders, setSelectedOrders] = useState<Set<string>>(new Set())
    const ordersImageMap = useImageMap(true)
    const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)
    const [bulkStatusTarget, setBulkStatusTarget] = useState<string | null>(null)
    const [showBarcodeScanner, setShowBarcodeScanner] = useState(false)
    const [showBarcodeReview, setShowBarcodeReview] = useState(false)
    const [barcodeReviewData, setBarcodeReviewData] = useState<Record<string, unknown> | null>(null)
    // Batch state: use global (from page.tsx) if provided, otherwise local
    const [localBatchMode, setLocalBatchMode] = useState(false)
    const [localBatchScannedOrders, setLocalBatchScannedOrders] = useState<BatchScanEntry[]>([])
    const [localBatchScanPlatform, setLocalBatchScanPlatform] = useState('auto')
    const isGlobalBatch = onGlobalToggleBatchMode !== undefined
    const batchMode = isGlobalBatch ? (globalBatchMode ?? false) : localBatchMode
    const batchScannedOrders = isGlobalBatch ? (globalBatchScannedOrders ?? []) : localBatchScannedOrders
    const batchScanPlatform = isGlobalBatch ? (globalBatchScanPlatform ?? 'auto') : localBatchScanPlatform
    const batchSetMode = (v: boolean) => { if (isGlobalBatch) onGlobalToggleBatchMode(v); else setLocalBatchMode(v) }
    const batchAddEntry = (entry: BatchScanEntry) => { if (isGlobalBatch) onGlobalBatchEntryAdded?.(entry); else setLocalBatchScannedOrders(prev => [...prev, entry]) }
    const batchClear = () => { if (isGlobalBatch) onGlobalBatchClear?.(); else setLocalBatchScannedOrders([]) }
    const batchRemove = (idx: number) => { if (isGlobalBatch) onGlobalBatchRemove?.(idx); else setLocalBatchScannedOrders(prev => prev.filter((_, i) => i !== idx)) }
    const batchSetPlatform = (v: string) => { if (isGlobalBatch) onGlobalBatchPlatformChange?.(v); else setLocalBatchScanPlatform(v) }
    const [scanQueue, setScanQueue] = useState<Record<string, unknown>[]>([])
    const [currentQueueIndex, setCurrentQueueIndex] = useState(0)
    const [isProcessingQueue, setIsProcessingQueue] = useState(false)
    const [showQRGenerator, setShowQRGenerator] = useState(false)
    const [selectedOrderForQR, setSelectedOrderForQR] = useState<Record<string, unknown> | null>(null)
    const [showSlipUploader, setShowSlipUploader] = useState(false)
    const [pdfParsing, setPdfParsing] = useState(false)
    const [customerSuggestion, setCustomerSuggestion] = useState<CustomerSuggestion | null>(null)
    const [showMigrationModal, setShowMigrationModal] = useState(false)
    const [migrationStats, setMigrationStats] = useState<Record<string, number> | null>(null)
    const [isMigrating, setIsMigrating] = useState(false)
    const [migrationMode, setMigrationMode] = useState('renumber')
    const { notify } = useNotification()

    // ─── Modal state ─────────────────────────────────────────────────────────
    const [viewOrder, setViewOrder] = useState<Order | null>(null)
    const [shippingOrderId, setShippingOrderId] = useState<string | null>(null)
    const [returnOrderId, setReturnOrderId] = useState<string | null>(null)
    const [showLegacyModal, setShowLegacyModal] = useState(false)
    const [editOrderData, setEditOrderData] = useState<Order | null>(null)
    const [legacyInitialForm, setLegacyInitialForm] = useState<Record<string, unknown> | null>(null)
    const [singleDeleteId, setSingleDeleteId] = useState<string | null>(null)

    // ─── Multi-select helpers ────────────────────────────────────────────────

    const toggleSelectOrder = (orderId: string) => {
        const newSet = new Set(selectedOrders)
        if (newSet.has(orderId)) newSet.delete(orderId)
        else newSet.add(orderId)
        setSelectedOrders(newSet)
    }

    const toggleSelectAll = (visibleOrderIds: string[]) => {
        if (selectedOrders.size === visibleOrderIds.length) {
            setSelectedOrders(new Set())
        } else {
            setSelectedOrders(new Set(visibleOrderIds))
        }
    }

    const handleBulkDelete = () => {
        if (selectedOrders.size === 0) return
        setDeleteConfirm('bulk')
    }

    const confirmBulkDelete = async () => {
        for (const orderId of Array.from(selectedOrders)) {
            await supabase.from('production_orders').delete().eq('id', orderId)
        }
        setSelectedOrders(new Set())
        setDeleteConfirm(null)
        if (onDataChanged) await onDataChanged()
    }

    const handleOrdersPDFUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0]
        e.target.value = ''
        if (!file) return
        setPdfParsing(true)
        try {
            const { parseOrderPDF } = await import('@/lib/parsePDF')
            const parsed = await parseOrderPDF(file)
            // Build a full address line: street + city + state (if available)
            const addressParts = [parsed.address, parsed.city, parsed.state].filter(Boolean)
            const fullAddress = addressParts.join(', ')

            // Try to match SKU → outfitId
            // SKU format: KURT-HLTR-RED_S (base part before last _SIZE)
            let matchedOutfitId = ''
            if (parsed.sku && outfitsWithStock.length > 0) {
                const skuBase = parsed.sku.replace(/_[A-Z0-9]+$/, '').toLowerCase()
                // 1. Exact sku_id / skuId match
                let match = outfitsWithStock.find(o =>
                    (o.sku_id || o.skuId || '').toString().toLowerCase() === parsed.sku.toLowerCase() ||
                    (o.sku_id || o.skuId || '').toString().toLowerCase() === skuBase
                )
                // 2. Outfit name contains the base SKU tokens
                if (!match) {
                    const tokens = skuBase.split('-').filter(t => t.length > 1)
                    match = outfitsWithStock.find(o =>
                        tokens.every(t => (o.name || '').toLowerCase().includes(t))
                    )
                }
                if (match) matchedOutfitId = match.id
            }

            setStockOrderForm(prev => ({
                ...prev,
                orderNumber: parsed.orderNumber || prev.orderNumber,
                customerName: parsed.customerName || prev.customerName,
                platform: parsed.platform || prev.platform,
                sellingPrice: parsed.sellingPrice || prev.sellingPrice,
                invoiceNumber: parsed.invoiceNumber || parsed.awb || prev.invoiceNumber || '',
                address: fullAddress || prev.address,
                ...(matchedOutfitId ? { outfitId: matchedOutfitId } : {}),
            }))
            setExpandedSections(prev => ({ ...prev, stock: true }))
        } catch (err) {
            console.error('PDF parse error', err)
        } finally {
            setPdfParsing(false)
        }
    }

    const handleCancelOrder = async (order: Order) => {
        if (!confirm('Cancel this order? Any deducted fabric stock will be restored.')) return
        try {
            // Restore deducted fabric stock if this order cut fabric
            const fabId = (order.fabric_id || order.fabricId) as string | undefined
            const cutAmt = parseFloat(String(order.cut_amount || order.cutAmount || 0)) || 0
            const alreadyCancelled = order.status === 'Cancelled'
            if (fabId && cutAmt > 0 && !alreadyCancelled) {
                const { data: curFabric } = await supabase.from('fabrics').select('currentLength').eq('id', fabId).single()
                const available = parseFloat(String(curFabric?.currentLength || 0)) || 0
                await supabase.from('fabrics').update({
                    currentLength: available + cutAmt,
                    updatedAt: new Date().toISOString(),
                }).eq('id', fabId)
            }
            const { error } = await supabase
                .from('production_orders')
                .update({ status: 'Cancelled', updatedAt: new Date().toISOString() })
                .eq('id', order.id)
            if (error) throw error
            if (onDataChanged) await onDataChanged()
        } catch (e) { console.error(e) }
    }

    const handleSingleDelete = async (orderId: string) => {
        await supabase.from('production_orders').delete().eq('id', orderId)
        setSingleDeleteId(null)
        setViewOrder(null)
        if (onDataChanged) await onDataChanged()
    }

    // Bulk status update
    const handleBulkStatusUpdate = async (newStatus: string) => {
        if (selectedOrders.size === 0) return
        try {
            for (const orderId of Array.from(selectedOrders)) {
                const order = allOrders.find(o => o.id === orderId)
                const { error } = await supabase
                    .from('production_orders')
                    .update({ status: newStatus, updatedAt: new Date().toISOString() })
                    .eq('id', orderId)
                if (error) throw error
                if (order) {
                    await logOrderStatusChanged(
                        order.order_number || order.orderNumber || orderId,
                        newStatus,
                        userProfile?.name || 'Unknown'
                    )
                }
            }
            notify.success(`✓ ${selectedOrders.size} orders → ${newStatus}`)
            setSelectedOrders(new Set())
            setBulkStatusTarget(null)
            if (onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Bulk status update failed:', error)
            notify.error('Failed to update some orders')
        }
    }

    // ─── COD helpers ─────────────────────────────────────────────────────────

    const getCodRemittanceDate = (order: Order): Date => {
        const explicitDate = parseDate(order.cod_remittance_date || order.codRemittanceDate)
        if (explicitDate) return explicitDate
        const orderDate = parseDate(order.order_date || order.orderDate) || parseDate(order.created_at || order.createdAt) || new Date()
        const expected = new Date(orderDate)
        expected.setDate(expected.getDate() + 4)
        return expected
    }

    const getCodCountdown = (order: Order): CodCountdown | null => {
        const paymentMethod = order.payment_method || order.paymentMethod || order.payment_mode || order.paymentMode || 'Prepaid'
        const isShipped = order.status === 'Order Shipped (Completed)'
        if (paymentMethod !== 'COD' || !isShipped) return null

        const remittanceDate = getCodRemittanceDate(order)
        const now = new Date()
        const daysLeft = Math.ceil((remittanceDate.getTime() - now.getTime()) / (1000 * 60 * 60 * 24))

        if (daysLeft > 0) {
            return { text: `COD in ${daysLeft} day${daysLeft > 1 ? 's' : ''}`, color: 'bg-green-600/80 border-green-500', type: 'pending' }
        } else if (daysLeft === 0) {
            return { text: 'COD due today', color: 'bg-orange-600/80 border-orange-500', type: 'today' }
        } else {
            return { text: `COD overdue by ${Math.abs(daysLeft)} day${Math.abs(daysLeft) > 1 ? 's' : ''}`, color: 'bg-red-600/80 border-red-500', type: 'overdue' }
        }
    }

    // ─── Outfit helpers ──────────────────────────────────────────────────────

    const outfitsWithStock = useMemo<OutfitWithStock[]>(() => {
        return inventoryItems
            .filter(item => {
                if (item.type !== 'outfit') return false
                const bd = item.stock_breakdown || item.stockBreakdown
                return getStockTotal(bd as StockBreakdown) > 0
            })
            .map(item => ({
                ...item,
                totalStock: getStockTotal((item.stock_breakdown || item.stockBreakdown) as StockBreakdown),
            }))
    }, [inventoryItems])

    const selectedOutfit = outfitsWithStock.find(o => o.id === stockOrderForm.outfitId)

    // Phone auto-fill
    const handlePhoneChange = (phone: string) => {
        setStockOrderForm(prev => ({ ...prev, phone }))
        setCustomerSuggestion(null)

        if (phone.length >= 10) {
            const cleanPhone = phone.replace(/\D/g, '').slice(-10)
            const matchingOrder = allOrders
                .filter(o => {
                    const orderPhone = (o.phone || '').replace(/\D/g, '').slice(-10)
                    return orderPhone === cleanPhone && (o.customer_name || o.customerName)
                })
                .sort((a, b) => toMillis(b.created_at || b.createdAt) - toMillis(a.created_at || a.createdAt))[0]

            if (matchingOrder) {
                setCustomerSuggestion({
                    name: matchingOrder.customer_name || matchingOrder.customerName || '',
                    address: matchingOrder.address || '',
                    city: matchingOrder.city || '',
                    state: matchingOrder.state || '',
                    orderCount: allOrders.filter(o => {
                        const op = (o.phone || '').replace(/\D/g, '').slice(-10)
                        return op === cleanPhone
                    }).length,
                })
            }
        }
    }

    const applyCustomerSuggestion = () => {
        if (!customerSuggestion) return
        setStockOrderForm(prev => ({
            ...prev,
            customerName: customerSuggestion.name,
            address: customerSuggestion.address,
        }))
        notify.success(`✅ Auto-filled: ${customerSuggestion.name}`)
        setCustomerSuggestion(null)
    }

    // Production cost data from batch
    const outfitCostData = useMemo(() => {
        if (!selectedOutfit) return null
        const outfitId = selectedOutfit.id
        const batch = productionBatches
            .filter(b => (b.outfit_id || b.outfitId) === outfitId && b.status === 'Completed')
            .sort((a, b) => {
                const dateA = parseDate(a.received_date || a.receivedDate)
                const dateB = parseDate(b.received_date || b.receivedDate)
                return (dateB?.getTime() || 0) - (dateA?.getTime() || 0)
            })[0]
        if (!batch) return null
        return {
            stitchingCostPerPiece: batch.stitching_cost_per_piece || batch.stitchingCostPerPiece || 0,
            fabricCostPerPiece: batch.fabric_cost_per_piece || batch.fabricCostPerPiece || 0,
            accessoriesCostPerPiece: batch.accessories_cost_per_piece || batch.accessoriesCostPerPiece || 0,
            packagingCostPerPiece: batch.packaging_cost_per_piece || batch.packagingCostPerPiece || 0,
            otherCostPerPiece: batch.other_cost_per_piece || batch.otherCostPerPiece || 0,
            totalCostPerPiece: batch.total_cost_per_piece || batch.totalCostPerPiece || 0,
            vendorName: batch.vendor_name || batch.vendorName || 'N/A',
            batchId: batch.id,
        }
    }, [selectedOutfit, productionBatches])

    // Auto-fill costs when outfit changes
    useEffect(() => {
        if (outfitCostData || (hideCosts && selectedOutfit)) {
            const sp = selectedOutfit?.selling_price || selectedOutfit?.sellingPrice
            setStockOrderForm(prev => ({
                ...prev,
                stitchingCost: String(outfitCostData?.stitchingCostPerPiece || ''),
                fabricCost: String(outfitCostData?.fabricCostPerPiece || ''),
                productionCost: String(outfitCostData?.totalCostPerPiece || ''),
                sellingPrice: sp ? String(sp) : '',
            }))
        }
    }, [outfitCostData, hideCosts, selectedOutfit, selectedOutfit?.selling_price, selectedOutfit?.sellingPrice])

    // Auto-generate Shopdeck order number
    useEffect(() => {
        if (stockOrderForm.platform === 'Shopdeck' && !stockOrderForm.orderNumber) {
            setStockOrderForm(prev => ({ ...prev, orderNumber: 'Shpdck18' }))
        }
    }, [stockOrderForm.platform, stockOrderForm.orderNumber])

    // ─── Order metrics ───────────────────────────────────────────────────────

    const orderMetrics = useMemo(() => {
        const activeOrders = allOrders.filter(o =>
            o.status !== 'Imported' && o.status !== 'Cancelled' &&
            o.status !== 'Order Shipped (Completed)' && o.status !== 'In Transit' && o.status !== 'Delivered'
        )
        const completedOrders = allOrders.filter(o =>
            o.status === 'Order Shipped (Completed)' || o.status === 'In Transit' || o.status === 'Delivered'
        )

        const platformCounts: Record<string, number> = {}
        PLATFORMS.forEach(p => { platformCounts[p] = 0 })
        allOrders.filter(o => o.status !== 'Imported').forEach(o => {
            const np = normalizePlatform(o.platform)
            platformCounts[np] = (platformCounts[np] || 0) + 1
        })

        const pendingShipments = allOrders.filter(o =>
            o.status === 'Ready to Ship' || o.status === 'Received from Tailor'
        ).length

        const codPending = allOrders.filter(o => {
            const paymentMethod = o.payment_method || o.paymentMethod || o.payment_mode || o.paymentMode || 'Prepaid'
            const isShipped = o.status === 'Order Shipped (Completed)' || o.status === 'In Transit' || o.status === 'Delivered'
            if (paymentMethod !== 'COD' || !isShipped) return false
            const remittanceDate = getCodRemittanceDate(o)
            return remittanceDate > new Date()
        }).length

        return {
            totalActive: activeOrders.length,
            totalCompleted: completedOrders.length,
            shopifyOrders: platformCounts['Shopify'],
            shopdeckOrders: platformCounts['Shopdeck'],
            myntraOrders: platformCounts['Myntra'],
            amazonOrders: platformCounts['Amazon'],
            platformCounts,
            pendingShipments,
            codPending,
        }
    }, [allOrders])

    // ─── Filtered orders ─────────────────────────────────────────────────────

    const filteredOrders = useMemo(() => {
        let list = [...allOrders].filter(o => o.status !== 'Imported')

        // Quick status filter
        if (quickStatusFilter === 'pending') {
            list = list.filter(o => o.status === 'Sent to Tailor')
        } else if (quickStatusFilter === 'ready') {
            list = list.filter(o => o.status === 'Ready to Ship' || o.status === 'Received from Tailor')
        } else if (quickStatusFilter === 'shipped') {
            list = list.filter(o => o.status === 'Order Shipped (Completed)' || o.status === 'In Transit' || o.status === 'Delivered')
        } else if (quickStatusFilter === 'cod') {
            list = list.filter(o => {
                const pm = o.payment_method || o.paymentMethod || o.payment_mode || o.paymentMode || 'Prepaid'
                const isShipped = o.status === 'Order Shipped (Completed)' || o.status === 'In Transit' || o.status === 'Delivered'
                return pm === 'COD' && isShipped
            })
        }

        // Date range filter
        if (orderDateRange !== 'all') {
            const now = Date.now()
            const windowMs = orderDateRange === '7d' ? 7 * 24 * 60 * 60 * 1000 : 30 * 24 * 60 * 60 * 1000
            list = list.filter(o => {
                const ts = toMillis(o.created_at || o.createdAt)
                return ts >= now - windowMs
            })
        }

        // Status filter
        if (orderFilterStatus === 'active') {
            list = list.filter(o =>
                o.status !== 'Cancelled' && o.status !== 'Order Shipped (Completed)' &&
                o.status !== 'In Transit' && o.status !== 'Delivered'
            )
        } else if (orderFilterStatus === 'completed') {
            list = list.filter(o =>
                o.status === 'Order Shipped (Completed)' || o.status === 'In Transit' ||
                o.status === 'Delivered' || o.status === 'Cancelled'
            )
        }

        // Platform filter
        if (platformFilter) {
            list = list.filter(o => normalizePlatform(o.platform).toLowerCase() === platformFilter)
        }

        // Text search
        if (orderSearch.trim()) {
            const q = orderSearch.trim().toLowerCase()
            list = list.filter(o =>
                String(o.order_number || o.orderNumber || '').toLowerCase().includes(q) ||
                String(o.customer_name || o.customerName || '').toLowerCase().includes(q) ||
                String(o.phone || '').toLowerCase().includes(q) ||
                String(o.outfit_name || o.outfitName || '').toLowerCase().includes(q)
            )
        }

        // Sort
        list.sort((a, b) => {
            const dateA = toMillis(a.created_at || a.createdAt)
            const dateB = toMillis(b.created_at || b.createdAt)
            if (orderSort === 'date_desc') return dateB - dateA
            if (orderSort === 'date_asc') return dateA - dateB
            return 0
        })

        return list
    }, [allOrders, orderFilterStatus, orderSort, orderSearch, orderDateRange, quickStatusFilter, platformFilter])

    // ─── Export CSV ──────────────────────────────────────────────────────────

    const exportOrders = () => {
        if (filteredOrders.length === 0) {
            notify.error('No orders to export')
            return
        }

        const headers = ['Order No', 'Date', 'Customer', 'Phone', 'Outfit', 'Size', 'Qty', 'Status', 'Platform', 'Selling Price', 'Production Cost', 'Profit', 'Payment Method']
        const rows = filteredOrders.map(o => [
            o.order_number || o.orderNumber || '',
            parseDate(o.created_at || o.createdAt)?.toLocaleDateString('en-IN') || '',
            o.customer_name || o.customerName || '',
            o.phone || '',
            o.outfit_name || o.outfitName || '',
            o.size || '',
            o.quantity || 1,
            o.status || '',
            o.platform || '',
            parseFloat(String(o.final_selling_price || o.finalSellingPrice || o.selling_price || o.sellingPrice || 0)),
            parseFloat(String(o.production_cost_per_piece || o.productionCostPerPiece || 0)) * (Number(o.quantity) || 1),
            (parseFloat(String(o.final_selling_price || o.finalSellingPrice || o.selling_price || o.sellingPrice || 0)) -
                parseFloat(String(o.production_cost_per_piece || o.productionCostPerPiece || 0)) * (Number(o.quantity) || 1)),
            o.payment_method || o.paymentMethod || o.payment_mode || o.paymentMode || 'Prepaid',
        ])

        const csv = [headers, ...rows].map(row => row.filter((_, index) => !hideCosts || ![10, 11].includes(index)).map(cell => `"${cell}"`).join(',')).join('\n')
        const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' })
        const url = URL.createObjectURL(blob)
        const a = document.createElement('a')
        a.href = url
        a.download = `orders_${new Date().toISOString().split('T')[0]}.csv`
        document.body.appendChild(a)
        a.click()
        document.body.removeChild(a)
        URL.revokeObjectURL(url)
        notify.success(`Exported ${filteredOrders.length} orders`)
    }

    // ─── Quick Receive ───────────────────────────────────────────────────────

    const handleQuickReceive = async (orderId: string) => {
        const order = allOrders.find(o => o.id === orderId)
        const orderType = order?.order_type || order?.orderType
        if (order?.status === 'Received from Tailor') {
            alert('This order has already been received.')
            return
        }
        if (!order || orderType !== 'stock') {
            const { error } = await supabase
                .from('production_orders')
                .update({ status: 'Received from Tailor', updatedAt: new Date().toISOString() })
                .eq('id', orderId)
            if (error) console.error(error)
            if (onDataChanged) await onDataChanged()
            return
        }

        // For stock orders: partial receive with per-size quantities
        const sizes = ['S', 'M', 'L', 'XL', 'XXL']
        const receivedBreakdown: Record<string, number> = {}
        let totalReceived = 0

        for (const size of sizes) {
            const qtyStr = prompt(`Please enter the quantity for size ${size} (or 0 to skip):`, '0')
            if (qtyStr === null) return
            const qty = parseInt(qtyStr) || 0
            if (qty > 0) {
                receivedBreakdown[size] = qty
                totalReceived += qty
            }
        }

        if (totalReceived === 0) {
            alert('No quantities entered. Receipt cancelled.')
            return
        }

        setIsUploading(true)
        try {
            // Update order
            const { error } = await supabase
                .from('production_orders')
                .update({
                    status: 'Received from Tailor',
                    receivedBreakdown: receivedBreakdown,
                    updatedAt: new Date().toISOString(),
                })
                .eq('id', orderId)
            if (error) throw error

            // Find matching outfit and increment stock per size
            const outfitName = order.outfit_name || order.outfitName
            const outfit = inventoryItems.find(i => i.name === outfitName && i.type === 'outfit')
            if (outfit) {
                // Fetch current stock
                const { data: currentOutfit } = await supabase
                    .from('fabrics')
                    .select('stockBreakdown')
                    .eq('id', outfit.id)
                    .single()

                if (currentOutfit) {
                    const currentBreakdown = (currentOutfit.stockBreakdown || {}) as StockBreakdown
                    const newBreakdown = { ...currentBreakdown }
                    for (const [size, qty] of Object.entries(receivedBreakdown)) {
                        newBreakdown[size] = (parseInt(String(newBreakdown[size])) || 0) + qty
                    }
                    await supabase
                        .from('fabrics')
                        .update({ stockBreakdown: newBreakdown, updatedAt: new Date().toISOString() })
                        .eq('id', outfit.id)
                }

                // Create one durable physical identity per received outfit. The
                // deterministic barcode makes a repeated request idempotent.
                const physicalLabels: PhysicalLabel[] = []
                const physicalErrors: string[] = []
                for (const [size, qty] of Object.entries(receivedBreakdown)) {
                    for (let index = 1; index <= qty; index++) {
                        const barcode = physicalBarcode()
                        const payload = {
                            barcode,
                            unitType: 'outfit',
                            itemName: outfit.name || outfitName,
                            productId: outfit.id,
                            sku: generateSKU({ name: outfit.name || outfitName || 'Outfit', type: 'outfit' }, size),
                            size,
                            originalQuantity: 1,
                            unitOfMeasure: 'piece',
                            locationType: 'fc',
                            locationName: 'Poshakh FC',
                            performedBy: userProfile?.name || 'FC',
                            metadata: { receiveOrderId: orderId, receiveSize: size, receiveIndex: index },
                        }
                        try {
                            const response = await fetch('/api/inventory/units', {
                                method: 'POST',
                                headers: { 'Content-Type': 'application/json' },
                                body: JSON.stringify(payload),
                            })
                            if (!response.ok && response.status !== 409) {
                                throw new Error((await response.text()).slice(0, 180))
                            }
                            physicalLabels.push({ barcode, itemName: outfit.name || outfitName || 'Outfit', size, sku: payload.sku })
                        } catch (unitError) {
                            physicalErrors.push(`${size} #${index}: ${(unitError as Error).message}`)
                        }
                    }
                }
                if (physicalLabels.length) setPhysicalLabels(physicalLabels)
                if (physicalErrors.length) {
                    alert(`Stock received, but ${physicalErrors.length} physical barcode(s) could not be registered. Apply the inventory migration and retry labeling.\n\n${physicalErrors.slice(0, 3).join('\n')}`)
                }
            }

            if (onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Error receiving order:', error)
            alert('Failed to receive order: ' + (error as Error).message)
        } finally {
            setIsUploading(false)
        }
    }

    // ─── Barcode handlers ────────────────────────────────────────────────────

    const handleBarcodeScanned = async (rawBarcodeData: string) => {
        try {
            const parsed = parseBarcodeData(rawBarcodeData)

            if (batchMode) {
                // ── BATCH MODE: auto-create orders ──────────────────────────
                const rawOrderNum = parsed.orderNumber || ''
                const cleanOrderNum = rawOrderNum.replace(/^#/, '')
                const detectedPlatform =
                    batchScanPlatform === 'auto'
                        ? (detectPlatform(rawOrderNum) || 'Shopify')
                        : batchScanPlatform

                // Check DB + session for duplicates
                const { data: existing } = await supabase
                    .from('production_orders')
                    .select('id')
                    .ilike('orderNumber', cleanOrderNum)
                    .limit(1)

                const alreadyInBatch = batchScannedOrders.find(
                    b => b.orderNumber.replace(/^#/, '') === cleanOrderNum
                )

                if ((existing && existing.length > 0) || alreadyInBatch) {
                    batchAddEntry({
                        orderNumber: rawOrderNum,
                        customerName: parsed.customerName || '',
                        platform: detectedPlatform,
                        sellingPrice: parsed.totalPrice,
                        status: 'duplicate',
                    })
                    notify.warning(`Duplicate: ${rawOrderNum}`)
                    return
                }

                // Auto-create in Supabase
                const { error: insertError } = await supabase.from('production_orders').insert({
                    id: crypto.randomUUID(),
                    orderNumber: rawOrderNum,
                    customerName: parsed.customerName || '',
                    phone: parsed.phone || '',
                    address: parsed.address || '',
                    outfitName: '',
                    status: 'Ready to Ship',
                    sellingPrice: parseFloat(String(parsed.totalPrice || '0')) || 0,
                    finalSellingPrice: parseFloat(String(parsed.totalPrice || '0')) || 0,
                    paymentMethod: 'Prepaid',
                    platform: detectedPlatform,
                    notes: 'Batch scanned',
                    usedByEmail: userProfile?.name || '',
                    createdAt: new Date().toISOString(),
                    updatedAt: new Date().toISOString(),
                })

                if (insertError) {
                    batchAddEntry({
                        orderNumber: rawOrderNum,
                        customerName: parsed.customerName || '',
                        platform: detectedPlatform,
                        sellingPrice: parsed.totalPrice,
                        status: 'error',
                        error: insertError.message,
                    })
                    notify.error(`Error: ${rawOrderNum}`)
                } else {
                    batchAddEntry({
                        orderNumber: rawOrderNum,
                        customerName: parsed.customerName || '',
                        platform: detectedPlatform,
                        sellingPrice: parsed.totalPrice,
                        status: 'created',
                    })
                    notify.success(`✓ Created: ${rawOrderNum}`)
                    if (onDataChanged) await onDataChanged()
                }
                return
            }

            // ── SINGLE SCAN MODE: pre-fill the order form ────────────────────
            const platform = detectPlatform(parsed.orderNumber) || parsed.platform || 'Shopify'
            setStockOrderForm(prev => ({
                ...prev,
                orderNumber: parsed.orderNumber || '',
                invoiceNumber: parsed.invoiceNumber || '',
                customerName: parsed.customerName || '',
                phone: parsed.phone || '',
                address: parsed.address || '',
                sellingPrice: parsed.totalPrice || '',
                platform,
            }))
            setShowBarcodeScanner(false)
            // Expand the form section so user can see the pre-filled data
            setExpandedSections(prev => ({ ...prev, stock: true }))
            notify.success(`Scanned: ${parsed.orderNumber || 'order'} — review & submit below`)
        } catch (error) {
            console.error('Barcode parsing error:', error)
            notify.error('Failed to parse barcode: ' + (error as Error).message)
        }
    }

    const handleExitBatchMode = () => {
        setScanQueue([])
        setCurrentQueueIndex(0)
        batchSetMode(false)
        batchClear()
        batchSetPlatform('auto')
        setShowBarcodeScanner(false)
        notify.info('Exited batch scan mode')
    }

    // ─── Stock Order Submit ──────────────────────────────────────────────────

    const handleStockOrderSubmit = async (e: React.FormEvent | { preventDefault: () => void }, keepCustomerInfo = false) => {
        e.preventDefault()
        const { orderNumber, outfitId, size, quantity, customerName, phone, address, fabricCost, stitchingCost, sellingPrice, productionCost, platform } = stockOrderForm

        if (!orderNumber || !outfitId || !size || !quantity) {
            const errorMsg = 'Please fill all required fields'
            if (!batchMode) alert(errorMsg)
            throw new Error(errorMsg)
        }

        // Duplicate detection
        const existingOrder = allOrders.find(o => {
            const on = o.order_number || o.orderNumber
            return on && on.toString().trim().toLowerCase() === orderNumber.toString().trim().toLowerCase()
        })
        if (existingOrder) {
            const goAhead = batchMode || window.confirm(`⚠️ Order #${orderNumber} already exists. Create anyway?`)
            if (!goAhead) throw new Error('Duplicate order cancelled')
        }

        const outfit = inventoryItems.find(o => o.id === outfitId)
        if (!outfit) {
            const errorMsg = 'Outfit not found - Please select an outfit'
            if (!batchMode) alert(errorMsg)
            throw new Error(errorMsg)
        }

        const qty = parseInt(quantity)
        const bd = outfit.stock_breakdown || outfit.stockBreakdown
        const availableStock = parseInt(String((bd as StockBreakdown)?.[size])) || 0

        if (qty > availableStock) {
            const errorMsg = `Not enough stock! Only ${availableStock} pieces available in size ${size}`
            if (!batchMode) alert(errorMsg)
            throw new Error(errorMsg)
        }

        setIsUploading(true)
        try {
            const sellingPriceNum = parseFloat(sellingPrice) || 0
            const productionCostNum = parseFloat(productionCost) || parseFloat(String(outfit.production_cost_per_piece || outfit.productionCostPerPiece)) || 0
            const fabricCostNum = parseFloat(fabricCost) || 0
            const stitchingCostNum = parseFloat(stitchingCost) || 0

            // Create/update customer
            if (customerName && phone) {
                try {
                    const { data: existing } = await supabase
                        .from('customers')
                        .select('id')
                        .eq('phone', phone)
                        .limit(1)

                    const customerData = {
                        name: customerName,
                        phone,
                        address: address || '',
                        last_order_date: new Date().toISOString(),
                        updated_at: new Date().toISOString(),
                    }

                    if (existing && existing.length > 0) {
                        await supabase.from('customers').update(customerData).eq('id', existing[0].id)
                    } else {
                        await supabase.from('customers').insert({ ...customerData, created_at: new Date().toISOString() })
                    }
                } catch (err) {
                    console.error('Error creating/updating customer:', err)
                }
            }

            // Create order
            const { error: orderError } = await supabase.from('production_orders').insert({
                id: crypto.randomUUID(),
                orderNumber: orderNumber,
                outfitId: outfitId,
                outfitName: outfit.name,
                size,
                quantity: qty,
                customerName: customerName,
                phone,
                address,
                platform,
                productionCostPerPiece: productionCostNum,
                fabricCostPerPiece: fabricCostNum,
                stitchingCostPerPiece: stitchingCostNum,
                sellingPrice: sellingPriceNum,
                profitPerPiece: sellingPriceNum - productionCostNum,
                finalSellingPrice: sellingPriceNum * qty,
                orderTotal: sellingPriceNum * qty,
                stitchingCost: stitchingCostNum * qty,
                fabricCost: fabricCostNum * qty,
                status: 'Ready to Ship',
                orderType: 'stock',
                usedByEmail: userProfile?.name,
                createdAt: new Date().toISOString(),
            })
            if (orderError) throw orderError

            // Deduct stock
            const currentBd = { ...((bd || {}) as StockBreakdown) }
            currentBd[size] = (parseInt(String(currentBd[size])) || 0) - qty
            const { error: stockError } = await supabase
                .from('fabrics')
                .update({ stockBreakdown: currentBd, updatedAt: new Date().toISOString() })
                .eq('id', outfitId)
            if (stockError) throw stockError

            await logStockAdjusted(outfit.name || '', size, -qty, `Order #${orderNumber}`)

            // Check reorder point
            const reorderPoint = parseInt(String(outfit.reorder_point || outfit.reorderPoint)) || 0
            if (reorderPoint > 0) {
                const newStock = availableStock - qty
                if (newStock <= reorderPoint) {
                    await logLowStockAlert(outfit.name || '', newStock)
                }
            }

            // Reset form
            if (keepCustomerInfo) {
                setStockOrderForm({
                    orderNumber: '', invoiceNumber: '', outfitId: '', size: 'M', quantity: '1',
                    customerName, phone, address, sellingPrice: '', stitchingCost: '',
                    fabricCost: '', productionCost: '', platform,
                })
                notify.success(`✅ Order #${orderNumber} created! ${qty}x ${outfit.name} (${size}) - Ready for next order`)
            } else {
                setStockOrderForm({
                    orderNumber: '', invoiceNumber: '', outfitId: '', size: 'M', quantity: '1',
                    customerName: '', phone: '', address: '', sellingPrice: '', stitchingCost: '',
                    fabricCost: '', productionCost: '', platform: 'Shopify',
                })
                notify.success(`✅ Order #${orderNumber} created! ${qty}x ${outfit.name} (${size})`)
            }

            if (onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Stock order error:', error)
            notify.error('Error creating order: ' + (error as Error).message)
            setIsProcessingQueue(false)
        } finally {
            setIsUploading(false)
        }
    }

    // ─── Formatters ──────────────────────────────────────────────────────────

    const formatDate = (date: unknown) => {
        if (!date) return 'N/A'
        const d = parseDate(date)
        return d ? d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' }) : 'N/A'
    }

    // ─── Render ──────────────────────────────────────────────────────────────

    return (
        <div className="space-y-6 fade-in">
            {/* Order Metrics Dashboard */}
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
                <div className="bg-gradient-to-br from-emerald-700 to-emerald-900 p-4 rounded-2xl border border-lime-glow/40 shadow-lg">
                    <div className="flex items-center justify-between mb-2">
                        <Package className="w-5 h-5 text-lime-glow" />
                        <span className="text-xs font-bold text-lime-glow/70">ACTIVE</span>
                    </div>
                    <p className="text-3xl font-black text-white">{orderMetrics.totalActive}</p>
                    <p className="text-xs text-lime-glow/80 mt-1">Orders in progress</p>
                </div>

                <div className="bg-gradient-to-br from-green-600 to-green-800 p-4 rounded-2xl border border-green-400/40 shadow-lg">
                    <div className="flex items-center justify-between mb-2">
                        <Package className="w-5 h-5 text-green-100" />
                        <span className="text-xs font-bold text-green-100/70">SHOPIFY</span>
                    </div>
                    <p className="text-3xl font-black text-white">{orderMetrics.shopifyOrders}</p>
                    <p className="text-xs text-green-100/80 mt-1">🛍️ Shopify orders</p>
                </div>

                <div className="bg-gradient-to-br from-purple-600 to-purple-800 p-4 rounded-2xl border border-purple-400/40 shadow-lg">
                    <div className="flex items-center justify-between mb-2">
                        <Package className="w-5 h-5 text-purple-100" />
                        <span className="text-xs font-bold text-purple-100/70">SHOPDECK</span>
                    </div>
                    <p className="text-3xl font-black text-white">{orderMetrics.shopdeckOrders}</p>
                    <p className="text-xs text-purple-100/80 mt-1">🏪 Shopdeck orders</p>
                </div>

                <div className="bg-gradient-to-br from-amber-700 to-amber-900 p-4 rounded-2xl border border-amber-400/40 shadow-lg">
                    <div className="flex items-center justify-between mb-2">
                        <Clock className="w-5 h-5 text-amber-200" />
                        <span className="text-xs font-bold text-amber-200/70">PENDING</span>
                    </div>
                    <p className="text-3xl font-black text-white">{orderMetrics.pendingShipments}</p>
                    <p className="text-xs text-amber-200/80 mt-1">{orderMetrics.codPending} COD due</p>
                </div>
            </div>

            {/* Admin Tools: Shopdeck Order Management */}
            <div className="bg-gradient-to-r from-orange-900 to-amber-900 border border-orange-600/60 rounded-lg p-4 mt-6 space-y-3">
                <div className="flex items-center justify-between">
                    <div>
                        <p className="text-sm font-bold text-orange-100">Shopdeck Order Management</p>
                        <p className="text-xs text-orange-200/70 mt-1">Renumber orders sequentially (Shpdck1001, 1002, ...)</p>
                    </div>
                    <button
                        onClick={() => {
                            setShowMigrationModal(true)
                            setMigrationStats(null)
                            setMigrationMode('renumber')
                        }}
                        className="px-4 py-2 bg-gradient-to-r from-amber-500 to-orange-500 hover:from-amber-600 hover:to-orange-600 text-white font-bold rounded-lg shadow-lg transition-all text-sm whitespace-nowrap"
                        title="Renumber Shopdeck orders sequentially"
                    >
                        🔄 Renumber Orders
                    </button>
                </div>
            </div>

            {/* Ready Stock Orders (collapsible) */}
            <div className="bg-gradient-to-b from-emerald-900 via-emerald-950 to-emerald-900 p-5 rounded-3xl shadow-card text-white border border-emerald-700/60">
                <div
                    className="cursor-pointer mb-4 flex items-start justify-between gap-3"
                    onClick={() => setExpandedSections(prev => ({ ...prev, stock: !prev.stock }))}
                >
                    <div>
                        <h3 className="text-xl font-extrabold flex items-center gap-2">
                            <Package className="w-5 h-5" />
                            Ready Stock Orders
                        </h3>
                        <p className="text-sm text-emerald-100/80 mt-1">Fulfill customer orders from produced inventory</p>
                    </div>
                    <div className="flex items-center gap-2">
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation()
                                if (batchMode) {
                                    handleExitBatchMode()
                                } else {
                                    batchSetMode(true)
                                    setShowBarcodeScanner(true)
                                }
                            }}
                            className={`p-2 rounded-lg transition text-sm font-semibold flex items-center gap-1 ${
                                batchMode
                                    ? 'bg-amber-600 hover:bg-amber-700 text-white'
                                    : 'hover:bg-emerald-800/50 text-lime-glow hover:text-lime-300'
                            }`}
                            title={batchMode ? 'Exit batch mode' : 'Enable batch scanning'}
                        >
                            <Camera className="w-4 h-4" />
                            <span className="hidden sm:inline text-xs">
                                {batchMode ? `Batch (${batchScannedOrders.length})` : 'Batch Scan'}
                            </span>
                        </button>
                        <button
                            type="button"
                            onClick={(e) => {
                                e.stopPropagation()
                                setShowBarcodeScanner(true)
                            }}
                            className="p-2 hover:bg-emerald-800/50 rounded-lg transition text-lime-glow hover:text-lime-300 flex items-center gap-1 text-sm font-semibold"
                            title="Scan QR code from packing slip"
                        >
                            <Camera className="w-4 h-4" />
                            <span className="hidden sm:inline">Scan</span>
                        </button>
                        <label
                            title="Upload Amazon / Shopify PDF invoice to auto-fill order details"
                            className={`p-2 hover:bg-emerald-800/50 rounded-lg transition flex items-center gap-1 text-sm font-semibold cursor-pointer ${
                                pdfParsing ? 'text-gray-500 pointer-events-none' : 'text-lime-glow hover:text-lime-300'
                            }`}
                            onClick={e => e.stopPropagation()}
                        >
                            {pdfParsing
                                ? <div className="w-4 h-4 border-2 border-lime-glow border-t-transparent rounded-full animate-spin" />
                                : <FileText className="w-4 h-4" />
                            }
                            <span className="hidden sm:inline">{pdfParsing ? 'Reading…' : 'PDF'}</span>
                            <input type="file" accept="application/pdf" className="hidden" onChange={handleOrdersPDFUpload} />
                        </label>
                        {expandedSections.stock ? <ChevronUp className="w-5 h-5 text-emerald-200" /> : <ChevronDown className="w-5 h-5 text-emerald-200" />}
                    </div>
                </div>

                {expandedSections.stock && (
                    <>
                        {/* Main Order Form */}
                        <form onSubmit={(e) => handleStockOrderSubmit(e)} className="space-y-3" data-stock-order-form>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-emerald-100/80 uppercase">Order Number *</label>
                                    <input
                                        className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold placeholder-emerald-200/60 focus:outline-none focus:border-lime-200"
                                        value={stockOrderForm.orderNumber}
                                        onChange={e => setStockOrderForm({ ...stockOrderForm, orderNumber: e.target.value })}
                                        placeholder="e.g., 1001"
                                        required
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-emerald-100/80 uppercase">Invoice Number</label>
                                    <input
                                        className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold placeholder-emerald-200/60 focus:outline-none focus:border-lime-200"
                                        value={stockOrderForm.invoiceNumber || ''}
                                        onChange={e => setStockOrderForm({ ...stockOrderForm, invoiceNumber: e.target.value })}
                                        placeholder="e.g., 9096725484"
                                    />
                                </div>
                            </div>

                            <div>
                                <label className="text-xs font-bold text-emerald-100/80 uppercase">Platform *</label>
                                <select
                                    className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold focus:outline-none focus:border-lime-200"
                                    value={stockOrderForm.platform}
                                    onChange={e => setStockOrderForm({ ...stockOrderForm, platform: e.target.value })}
                                    required
                                >
                                    <option value="Shopify">Shopify</option>
                                    <option value="Shopdeck">Shopdeck</option>
                                    <option value="Myntra">Myntra</option>
                                    <option value="Amazon">Amazon</option>
                                </select>
                            </div>

                            <div>
                                <label className="text-xs font-bold text-emerald-100/80 uppercase flex items-center justify-between">
                                    <span>Select Outfit *</span>
                                    {selectedOutfit && <span className="text-[10px] text-lime-300 font-normal">{selectedOutfit.totalStock} pcs available</span>}
                                </label>
                                <select
                                    className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold focus:outline-none focus:border-lime-200"
                                    value={stockOrderForm.outfitId}
                                    onChange={e => setStockOrderForm({ ...stockOrderForm, outfitId: e.target.value })}
                                    required
                                >
                                    <option value="">Choose outfit...</option>
                                    {outfitsWithStock.map(o => (
                                        <option key={o.id} value={o.id}>
                                            {o.name} ({o.totalStock} pcs)
                                        </option>
                                    ))}
                                </select>
                                {outfitsWithStock.length === 0 && (
                                    <p className="text-[10px] text-amber-300 mt-1">⚠️ No outfits in stock. Create production batches first.</p>
                                )}
                            </div>

                            {selectedOutfit && (
                                <div className="bg-emerald-900/70 border border-emerald-700/60 p-3 rounded-xl">
                                    <p className="text-xs font-bold text-emerald-100 mb-2 uppercase">Available Stock</p>
                                    <div className="flex gap-2 flex-wrap">
                                        {['XS', 'S', 'M', 'L', 'XL', 'XXL'].map(size => {
                                            const bd = selectedOutfit.stock_breakdown || selectedOutfit.stockBreakdown
                                            const stock = parseInt(String((bd as StockBreakdown)?.[size])) || 0
                                            if (stock === 0) return null
                                            return (
                                                <div key={size} className="px-3 py-1 rounded-full text-xs font-bold bg-gradient-to-r from-lime-400/80 to-emerald-300/80 text-emerald-900 shadow">
                                                    {size}: {stock}
                                                </div>
                                            )
                                        })}
                                    </div>
                                </div>
                            )}

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-emerald-100/80 uppercase flex items-center justify-between">
                                        <span>Size *</span>
                                        {selectedOutfit && stockOrderForm.size && (
                                            <span className={`text-[10px] font-normal ${(parseInt(String((selectedOutfit.stock_breakdown || selectedOutfit.stockBreakdown as StockBreakdown)?.[stockOrderForm.size])) || 0) < parseInt(stockOrderForm.quantity || '1') ? 'text-red-400' : 'text-lime-300'}`}>
                                                {parseInt(String((selectedOutfit.stock_breakdown || selectedOutfit.stockBreakdown as StockBreakdown)?.[stockOrderForm.size])) || 0} available
                                            </span>
                                        )}
                                    </label>
                                    <select
                                        className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold focus:outline-none focus:border-lime-200"
                                        value={stockOrderForm.size}
                                        onChange={e => setStockOrderForm({ ...stockOrderForm, size: e.target.value })}
                                        required
                                    >
                                        {['XS', 'S', 'M', 'L', 'XL', 'XXL'].map(size => (
                                            <option key={size} value={size}>
                                                {size} {selectedOutfit && `(${parseInt(String((selectedOutfit.stock_breakdown || selectedOutfit.stockBreakdown as StockBreakdown)?.[size])) || 0} available)`}
                                            </option>
                                        ))}
                                    </select>
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-emerald-100/80 uppercase flex items-center justify-between">
                                        <span>Quantity *</span>
                                        {selectedOutfit && stockOrderForm.size && parseInt(stockOrderForm.quantity || '0') > 0 && (
                                            <span className={`text-[10px] font-normal ${parseInt(stockOrderForm.quantity) > (parseInt(String((selectedOutfit.stock_breakdown || selectedOutfit.stockBreakdown as StockBreakdown)?.[stockOrderForm.size])) || 0) ? 'text-red-400' : 'text-lime-300'}`}>
                                                {parseInt(stockOrderForm.quantity) <= (parseInt(String((selectedOutfit.stock_breakdown || selectedOutfit.stockBreakdown as StockBreakdown)?.[stockOrderForm.size])) || 0) ? '✓ In stock' : '⚠️ Insufficient stock'}
                                            </span>
                                        )}
                                    </label>
                                    <input
                                        type="number"
                                        min="1"
                                        max={selectedOutfit ? (parseInt(String((selectedOutfit.stock_breakdown || selectedOutfit.stockBreakdown as StockBreakdown)?.[stockOrderForm.size])) || 999) : 999}
                                        className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold placeholder-emerald-200/60 focus:outline-none focus:border-lime-200"
                                        value={stockOrderForm.quantity}
                                        onChange={e => setStockOrderForm({ ...stockOrderForm, quantity: e.target.value })}
                                        placeholder="1"
                                        required
                                    />
                                </div>
                            </div>

                            {/* Production Cost Breakdown */}
                            {hideCosts && selectedOutfit && <label className="block text-sm font-bold">Selling price per piece
                              <input aria-label="Order selling price" type="number" min="0.01" step="0.01" required className="mt-1 min-h-11 w-full rounded-xl bg-emerald-900 px-3" value={stockOrderForm.sellingPrice} onChange={event => setStockOrderForm({ ...stockOrderForm, sellingPrice: event.target.value })} />
                            </label>}
                            {!hideCosts && selectedOutfit && outfitCostData && (
                                <div className="bg-emerald-900/70 border border-lime-400/40 p-4 rounded-xl space-y-3">
                                    <div className="flex justify-between items-center mb-2">
                                        <p className="text-xs font-bold text-emerald-100/80 uppercase">💰 Production Costs</p>
                                        {outfitCostData.batchId && <p className="text-[10px] text-emerald-100/60">From batch</p>}
                                    </div>

                                    <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                                        <div>
                                            <label className="block text-emerald-100/70 mb-1">Fabric</label>
                                            <input
                                                type="number"
                                                step="0.01"
                                                className="w-full px-2 py-2 rounded-lg bg-emerald-950 text-lime-50 border border-emerald-700/60 text-[11px] font-semibold"
                                                value={stockOrderForm.fabricCost}
                                                onChange={e => setStockOrderForm({ ...stockOrderForm, fabricCost: e.target.value })}
                                            />
                                            <p className="text-[9px] text-emerald-100/50 mt-1">{formatCurrency(parseFloat(stockOrderForm.fabricCost) || 0)}</p>
                                        </div>
                                        <div>
                                            <label className="block text-emerald-100/70 mb-1">Stitching</label>
                                            <input
                                                type="number"
                                                step="0.01"
                                                className="w-full px-2 py-2 rounded-lg bg-emerald-950 text-lime-50 border border-emerald-700/60 text-[11px] font-semibold"
                                                value={stockOrderForm.stitchingCost}
                                                onChange={e => setStockOrderForm({ ...stockOrderForm, stitchingCost: e.target.value })}
                                            />
                                            <p className="text-[9px] text-emerald-100/50 mt-1">{formatCurrency(parseFloat(stockOrderForm.stitchingCost) || 0)}</p>
                                        </div>
                                        <div>
                                            <label className="block text-emerald-100/70 mb-1">Selling Price</label>
                                            <input
                                                type="number"
                                                step="0.01"
                                                className="w-full px-2 py-2 rounded-lg bg-emerald-950 text-lime-50 border border-emerald-700/60 text-[11px] font-semibold"
                                                value={stockOrderForm.sellingPrice}
                                                onChange={e => setStockOrderForm({ ...stockOrderForm, sellingPrice: e.target.value })}
                                            />
                                            <p className="text-[9px] text-emerald-100/50 mt-1">{formatCurrency(parseFloat(stockOrderForm.sellingPrice) || 0)}</p>
                                        </div>
                                    </div>

                                    {/* Cost Breakdown Summary */}
                                    <div className="bg-emerald-950/80 p-2 rounded-lg border border-emerald-700/60 space-y-1">
                                        <div className="flex justify-between text-[10px] text-emerald-100/80">
                                            <span>Total Production Cost/piece:</span>
                                            <span className="font-bold">{formatCurrency(parseFloat(stockOrderForm.productionCost) || 0)}</span>
                                        </div>
                                        <div className="flex justify-between text-[10px] text-emerald-100/80">
                                            <span>Selling Price:</span>
                                            <span className="font-bold">{formatCurrency(parseFloat(stockOrderForm.sellingPrice) || 0)}</span>
                                        </div>
                                        <div className="flex justify-between text-[10px] font-bold pt-1 border-t border-emerald-700/60">
                                            <span className={parsePrice(stockOrderForm.sellingPrice) - parsePrice(stockOrderForm.productionCost) >= 0 ? 'text-lime-300' : 'text-red-300'}>
                                                Profit/piece:
                                            </span>
                                            <span className={parsePrice(stockOrderForm.sellingPrice) - parsePrice(stockOrderForm.productionCost) >= 0 ? 'text-lime-300' : 'text-red-300'}>
                                                {formatCurrency(parsePrice(stockOrderForm.sellingPrice) - parsePrice(stockOrderForm.productionCost))}
                                            </span>
                                        </div>
                                    </div>
                                </div>
                            )}

                            <div>
                                <label className="text-xs font-bold text-emerald-100/80 uppercase">Customer Name</label>
                                <input
                                    className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold placeholder-emerald-200/60 focus:outline-none focus:border-lime-200"
                                    value={stockOrderForm.customerName}
                                    onChange={e => setStockOrderForm({ ...stockOrderForm, customerName: e.target.value })}
                                    placeholder="Customer name"
                                />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-emerald-100/80 uppercase">Phone</label>
                                    <input
                                        className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold placeholder-emerald-200/60 focus:outline-none focus:border-lime-200"
                                        value={stockOrderForm.phone}
                                        onChange={e => handlePhoneChange(e.target.value)}
                                        placeholder="Phone number"
                                    />
                                    {customerSuggestion && (
                                        <button
                                            type="button"
                                            onClick={applyCustomerSuggestion}
                                            className="w-full mt-1.5 px-3 py-2 rounded-lg bg-cyan-900/50 border border-cyan-400/50 text-left hover:bg-cyan-900/70 transition animate-fadeIn"
                                        >
                                            <div className="flex items-center justify-between">
                                                <div>
                                                    <p className="text-xs font-bold text-cyan-200">🔍 {customerSuggestion.name}</p>
                                                    {customerSuggestion.address && <p className="text-[9px] text-cyan-300/70 truncate">{customerSuggestion.address}</p>}
                                                </div>
                                                <div className="text-right flex-shrink-0">
                                                    <p className="text-[9px] text-cyan-400 font-bold">{customerSuggestion.orderCount} order{customerSuggestion.orderCount !== 1 ? 's' : ''}</p>
                                                    <p className="text-[8px] text-cyan-300/60">Tap to fill</p>
                                                </div>
                                            </div>
                                        </button>
                                    )}
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-emerald-100/80 uppercase">Address</label>
                                    <input
                                        className="w-full px-4 py-3 rounded-xl mt-1 bg-emerald-900/70 text-lime-50 text-sm border border-lime-400/60 font-semibold placeholder-emerald-200/60 focus:outline-none focus:border-lime-200"
                                        value={stockOrderForm.address}
                                        onChange={e => setStockOrderForm({ ...stockOrderForm, address: e.target.value })}
                                        placeholder="Delivery address"
                                    />
                                </div>
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <button
                                    type="submit"
                                    disabled={isUploading || !stockOrderForm.outfitId}
                                    className="w-full bg-gradient-to-r from-lime-400 to-emerald-300 text-emerald-900 font-black py-3 rounded-xl shadow-lg hover:shadow-emerald-700/40 disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isUploading ? 'Creating...' : 'Create Order'}
                                </button>
                                <button
                                    type="button"
                                    onClick={(e) => handleStockOrderSubmit(e, true)}
                                    disabled={isUploading || !stockOrderForm.outfitId}
                                    className="w-full bg-emerald-900/70 text-lime-50 border border-lime-400/60 font-semibold py-3 rounded-xl hover:border-lime-200 hover:shadow-lg disabled:opacity-50 disabled:cursor-not-allowed"
                                >
                                    {isUploading ? 'Saving...' : 'Create & Add Another'}
                                </button>
                            </div>

                            {stockOrderForm.platform === 'Shopdeck' && (
                                <div className="space-y-3">
                                    <button
                                        type="button"
                                        onClick={() => setShowSlipUploader(true)}
                                        className="w-full bg-gradient-to-r from-blue-500 to-blue-600 text-white font-semibold py-3 rounded-xl shadow-lg hover:shadow-blue-700/40 flex items-center justify-center gap-2"
                                    >
                                        <Upload size={18} />
                                        Upload Packing Slip (OCR)
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            const qrOrder = {
                                                orderId: stockOrderForm.orderNumber,
                                                customerName: stockOrderForm.customerName,
                                                phone: stockOrderForm.phone,
                                                shippingAddress: stockOrderForm.address,
                                                productName: selectedOutfit?.name || '',
                                                skuId: selectedOutfit?.sku_id || selectedOutfit?.skuId || '',
                                                quantity: parseInt(stockOrderForm.quantity) || 1,
                                                totalPrice: `Rs. ${stockOrderForm.sellingPrice || '0'}`,
                                            }
                                            setSelectedOrderForQR(qrOrder)
                                            setShowQRGenerator(true)
                                        }}
                                        disabled={!stockOrderForm.orderNumber || !stockOrderForm.customerName}
                                        className="w-full bg-gradient-to-r from-purple-500 to-purple-600 text-white font-semibold py-3 rounded-xl shadow-lg hover:shadow-purple-700/40 disabled:opacity-50 disabled:cursor-not-allowed flex items-center justify-center gap-2"
                                    >
                                        <QrCode size={18} />
                                        Generate QR Code for Shopdeck
                                    </button>
                                </div>
                            )}

                            {outfitsWithStock.length === 0 && (
                                <div className="text-center py-4 bg-emerald-900/60 border border-emerald-700/60 rounded-xl">
                                    <p className="text-xs text-emerald-100/80">No outfits in stock. Create production batches first!</p>
                                </div>
                            )}
                        </form>
                    </>
                )}
            </div>

            {/* Order List */}
            <div>
                <div className="mb-3 space-y-2">
                    <div className="flex justify-between items-end">
                        <h3 className="text-lg font-bold text-white flex items-center gap-2">
                            <Clipboard className="w-5 h-5 text-lime-glow" /> Order History
                        </h3>
                        <div className="hidden sm:flex gap-2">
                            <button
                                onClick={exportOrders}
                                className="text-xs bg-white border-2 border-lime-glow rounded-xl px-3 py-2 text-emerald-pine font-semibold shadow-md hover:shadow-lg flex items-center gap-1"
                                title="Export to CSV"
                            >
                                <Download className="w-3 h-3" />
                                Export
                            </button>
                            <select className="text-xs bg-white border-2 border-lime-glow rounded-xl px-3 py-2 text-emerald-pine font-semibold shadow-md hover:shadow-lg" value={orderSort} onChange={e => setOrderSort(e.target.value)}>
                                <option value="date_desc">Newest</option>
                                <option value="date_asc">Oldest</option>
                            </select>
                            <select className="text-xs bg-white border-2 border-lime-glow rounded-xl px-3 py-2 text-emerald-pine font-semibold shadow-md hover:shadow-lg" value={orderFilterStatus} onChange={e => setOrderFilterStatus(e.target.value)}>
                                <option value="active">Active Only</option>
                                <option value="completed">Completed/Cancelled</option>
                            </select>
                        </div>
                    </div>

                    {/* Quick Status Filter Chips */}
                    <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                        <button
                            onClick={() => setQuickStatusFilter('')}
                            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all ${quickStatusFilter === '' ? 'bg-lime-glow text-emerald-pine shadow-md' : 'bg-emerald-pine/40 text-lime-glow border border-lime-glow/30'}`}
                        >
                            All
                        </button>
                        <button
                            onClick={() => setQuickStatusFilter('pending')}
                            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all ${quickStatusFilter === 'pending' ? 'bg-amber-500 text-white shadow-md' : 'bg-emerald-pine/40 text-amber-300 border border-amber-400/30'}`}
                        >
                            🔨 Pending
                        </button>
                        <button
                            onClick={() => setQuickStatusFilter('ready')}
                            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all ${quickStatusFilter === 'ready' ? 'bg-emerald-600 text-white shadow-md' : 'bg-emerald-pine/40 text-emerald-300 border border-emerald-400/30'}`}
                        >
                            📦 Ready to Ship
                        </button>
                        <button
                            onClick={() => setQuickStatusFilter('shipped')}
                            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all ${quickStatusFilter === 'shipped' ? 'bg-lime-glow text-emerald-pine shadow-md' : 'bg-emerald-pine/40 text-lime-glow border border-lime-glow/30'}`}
                        >
                            ✅ Shipped
                        </button>
                        <button
                            onClick={() => setQuickStatusFilter('cod')}
                            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all ${quickStatusFilter === 'cod' ? 'bg-orange-500 text-white shadow-md' : 'bg-emerald-pine/40 text-orange-300 border border-orange-400/30'}`}
                        >
                            💰 COD Pending
                        </button>
                    </div>

                    {/* Platform Filter Chips */}
                    <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                        <button
                            onClick={() => setPlatformFilter('')}
                            className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all ${platformFilter === '' ? 'bg-white text-emerald-pine shadow-md' : 'bg-emerald-pine/40 text-white border border-white/30'}`}
                        >
                            All Platforms
                        </button>
                        {PLATFORMS.map(p => {
                            const c = PLATFORM_COLORS[p]
                            const key = p.toLowerCase()
                            return (
                                <button
                                    key={p}
                                    onClick={() => setPlatformFilter(key)}
                                    className={`px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all ${platformFilter === key ? `${c.chip} ${c.chipText} shadow-md` : 'bg-emerald-pine/40 text-gray-300 border border-gray-400/30'}`}
                                >
                                    {c.emoji} {p}
                                </button>
                            )
                        })}
                    </div>

                    <div className="flex flex-col sm:flex-row gap-2">
                        <input
                            className="flex-1 px-3 py-2 rounded-xl bg-white text-emerald-pine text-sm border-2 border-lime-glow placeholder-emerald-700/50"
                            placeholder="Search by order no, customer, phone, outfit"
                            value={orderSearch}
                            onChange={(e) => setOrderSearch(e.target.value)}
                        />
                        <div className="flex gap-2">
                            <select className="text-xs bg-white border-2 border-lime-glow rounded-xl px-3 py-2 text-emerald-pine font-semibold shadow-md hover:shadow-lg sm:hidden" value={orderFilterStatus} onChange={e => setOrderFilterStatus(e.target.value)}>
                                <option value="active">Active Only</option>
                                <option value="completed">Completed/Cancelled</option>
                            </select>
                            <select className="text-xs bg-white border-2 border-lime-glow rounded-xl px-3 py-2 text-emerald-pine font-semibold shadow-md hover:shadow-lg" value={orderDateRange} onChange={e => setOrderDateRange(e.target.value)}>
                                <option value="7d">Last 7 days</option>
                                <option value="30d">Last 30 days</option>
                                <option value="all">All time</option>
                            </select>
                            <select className="text-xs bg-white border-2 border-lime-glow rounded-xl px-3 py-2 text-emerald-pine font-semibold shadow-md hover:shadow-lg sm:hidden" value={orderSort} onChange={e => setOrderSort(e.target.value)}>
                                <option value="date_desc">Newest</option>
                                <option value="date_asc">Oldest</option>
                            </select>
                            <button
                                onClick={exportOrders}
                                className="sm:hidden text-xs bg-white border-2 border-lime-glow rounded-xl px-3 py-2 text-emerald-pine font-semibold shadow-md hover:shadow-lg flex items-center gap-1"
                                title="Export to CSV"
                            >
                                <Download className="w-3 h-3" />
                            </button>
                        </div>
                    </div>
                    <div className="text-[11px] text-emerald-200/80">{filteredOrders.length} orders</div>
                </div>

                <div className="space-y-3">
                    {filteredOrders.length > 0 && (
                        <div className="bg-emerald-pine/20 p-2 md:p-3 rounded-xl border border-lime-glow/60 flex items-center gap-2 md:gap-3 flex-wrap">
                            <input
                                type="checkbox"
                                checked={selectedOrders.size === filteredOrders.length}
                                onChange={() => toggleSelectAll(filteredOrders.map(o => o.id))}
                                className="w-4 h-4 md:w-5 md:h-5 rounded border-2 border-lime-glow cursor-pointer flex-shrink-0"
                            />
                            <span className="text-xs md:text-sm font-bold text-emerald-pine">
                                {selectedOrders.size === filteredOrders.length ? 'Deselect All' : 'Select All'}
                            </span>
                            {selectedOrders.size > 0 && (
                                <div className="ml-auto flex items-center gap-1 md:gap-2 flex-wrap">
                                    <span className="text-xs md:text-sm font-bold text-lime-glow">{selectedOrders.size}</span>
                                    <button
                                        onClick={() => setBulkStatusTarget(bulkStatusTarget ? null : 'show')}
                                        className="px-2 md:px-3 py-1 bg-blue-600 text-white rounded-lg text-xs font-bold hover:bg-blue-700 transition flex items-center gap-1 flex-shrink-0"
                                    >
                                        <Truck className="w-3 h-3" />
                                        <span className="hidden md:inline">Status</span>
                                    </button>
                                    <button
                                        onClick={handleBulkDelete}
                                        className="px-2 md:px-3 py-1 bg-red-600 text-white rounded-lg text-xs font-bold hover:bg-red-700 transition flex items-center gap-1 flex-shrink-0"
                                    >
                                        <Trash2 className="w-3 h-3" />
                                        <span className="hidden md:inline">Delete</span>
                                    </button>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Bulk Status Update Panel */}
                    {bulkStatusTarget && selectedOrders.size > 0 && (
                        <div className="bg-blue-900/30 border-2 border-blue-500/40 p-3 rounded-xl">
                            <p className="text-xs font-bold text-blue-200 mb-2">Change {selectedOrders.size} order{selectedOrders.size !== 1 ? 's' : ''} to:</p>
                            <div className="flex flex-wrap gap-2">
                                {['Sent to Tailor', 'Received from Tailor', 'Ready to Ship', 'Order Shipped (Completed)', 'In Transit', 'Delivered'].map(s => (
                                    <button
                                        key={s}
                                        onClick={() => handleBulkStatusUpdate(s)}
                                        className="px-3 py-1.5 rounded-lg text-[10px] md:text-xs font-bold bg-blue-800/60 border border-blue-400/30 text-blue-100 hover:bg-blue-700/60 transition"
                                    >
                                        {s === 'Sent to Tailor' ? '✂️' : s === 'Received from Tailor' ? '📥' : s === 'Ready to Ship' ? '📦' : s.includes('Shipped') ? '🚀' : s === 'In Transit' ? '🚚' : '✅'} {s}
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Order cards */}
                    {filteredOrders.slice(0, visibleOrderCount).map(order => {
                        const isSelected = selectedOrders.has(order.id)
                        const orderNum = order.order_number || order.orderNumber
                        const custName = order.customer_name || order.customerName
                        const outfitName = order.outfit_name || order.outfitName
                        const imageUrl = order.image_url || order.imageUrl
                        const orderType = order.order_type || order.orderType
                        const productionCost = parseFloat(String(order.production_cost_per_piece || order.productionCostPerPiece || 0))
                        const finalSP = parseFloat(String(order.final_selling_price || order.finalSellingPrice || order.selling_price || order.sellingPrice || 0))
                        const profit = finalSP - productionCost * (Number(order.quantity) || 1)
                        const profitPerPiece = finalSP - productionCost
                        const awbNumber = order.awb_number || order.awbNumber
                        const courierName = order.courier_name || order.courierName
                        const paymentMethod = order.payment_method || order.paymentMethod || order.payment_mode || order.paymentMode

                        return (
                            <div
                                key={order.id}
                                onClick={() => setViewOrder(order)}
                                className={`bg-emerald-pine/20 border-2 p-2 md:p-4 rounded-2xl shadow-card relative cursor-pointer transition-all ${isSelected ? 'border-blue-500 bg-blue-50/10' : 'border-lime-glow/40 hover:border-lime-glow/60'} ${order.status === 'Cancelled' ? 'opacity-60 grayscale' : ''}`}
                            >
                                {/* Checkbox */}
                                <input
                                    type="checkbox"
                                    checked={isSelected}
                                    onChange={(e) => {
                                        e.stopPropagation()
                                        toggleSelectOrder(order.id)
                                    }}
                                    className="absolute top-2 left-2 md:top-3 md:left-3 w-4 h-4 md:w-5 md:h-5 rounded border-2 border-lime-glow cursor-pointer flex-shrink-0 z-10"
                                />
                                {order.status !== 'Cancelled' && order.status !== 'Order Shipped (Completed)' && order.status !== 'In Transit' && order.status !== 'Delivered' && (
                                    <button onClick={(e) => { e.stopPropagation(); handleCancelOrder(order) }} className="absolute top-2 right-2 md:top-3 md:right-3 text-white/40 hover:text-red-500 z-20">
                                        <X className="w-4 h-4 md:w-5 md:h-5" />
                                    </button>
                                )}
                                {(order.status === 'Cancelled' || order.status === 'Order Shipped (Completed)' || order.status === 'In Transit' || order.status === 'Delivered') && (
                                    <button onClick={(e) => {
                                        e.stopPropagation()
                                        setSingleDeleteId(order.id)
                                    }} className="absolute bottom-2 right-2 md:bottom-3 md:right-3 text-white/40 hover:text-red-500 z-10 p-1">
                                        <Trash2 className="w-4 h-4 md:w-5 md:h-5" />
                                    </button>
                                )}
                                {/* Profit badge */}
                                {!hideCosts && order.status === 'Order Shipped (Completed)' && profitPerPiece !== 0 && (
                                    <div className={`absolute top-2 right-2 md:top-3 md:right-3 px-2 py-1 rounded-lg text-[9px] md:text-[10px] font-bold ${profitPerPiece > 0 ? 'bg-green-600/90 text-white' : 'bg-red-600/90 text-white'}`}>
                                        {profitPerPiece > 0 ? '+' : ''}{formatCurrency(profit)}
                                    </div>
                                )}

                                {/* Main content */}
                                <div className="flex gap-2 md:gap-3 mt-1">
                                    {/* eslint-disable-next-line @next/next/no-img-element */}
                                    <img loading="lazy" src={imageUrl || ordersImageMap[String(order.outfit_id || order.outfitId || '')] || (Array.isArray((order as unknown as { items?: Array<{ outfitId?: string }> }).items) ? (((order as unknown as { items?: Array<{ outfitId?: string }> }).items || []).map(it => ordersImageMap[String(it.outfitId || '')]).find(Boolean) || '') : '')} alt="" className="w-12 h-12 md:w-14 md:h-14 rounded-xl bg-gray-800 object-cover flex-shrink-0" />
                                    <div className="flex-1 min-w-0">
                                        <div className="flex items-center gap-1 md:gap-2 flex-wrap mb-0.5 md:mb-1">
                                            <span className="font-mono text-lime-glow font-bold text-xs md:text-sm">#{orderNum}</span>
                                            {(() => {
                                                const np = normalizePlatform(order.platform)
                                                const c = PLATFORM_COLORS[np]
                                                return (
                                                    <span className={`text-[8px] md:text-[10px] font-bold px-1.5 md:px-2 py-0.5 rounded border whitespace-nowrap ${c.bg} ${c.text} ${c.border}`}>
                                                        {c.emoji} {np.toUpperCase()}
                                                    </span>
                                                )
                                            })()}
                                            {order.source && (order.source.includes('Shopify') || order.source.includes('Shiprocket')) && (
                                                <span className="text-[8px] md:text-[10px] font-bold px-1.5 md:px-2 py-0.5 rounded bg-purple-600/80 text-white border border-purple-500 whitespace-nowrap">
                                                    {order.source.includes('Shopify') ? '🛍️ SHOPIFY' : '📦 SHIPROCKET'}
                                                </span>
                                            )}
                                        </div>
                                        {/* Status + date + COD badge */}
                                        <div className="mb-0.5 md:mb-1 flex items-center gap-1 md:gap-2 flex-wrap">
                                            <span className={`text-[8px] md:text-[10px] font-bold px-1.5 md:px-2 py-0.5 rounded border inline-block ${order.status === 'Sent to Tailor' ? 'bg-amber-600/80 text-white border-amber-500' : order.status === 'Ready to Ship' ? 'bg-emerald-700/80 text-white border-emerald-600' : order.status === 'In Transit' ? 'bg-blue-600/80 text-white border-blue-500' : order.status === 'Delivered' ? 'bg-green-600/80 text-white border-green-500' : (order.status || '').includes('Shipped') ? 'bg-lime-glow/20 text-lime-glow border-lime-glow/50' : order.status === 'Cancelled' ? 'bg-red-700/70 text-white border-red-600' : 'bg-gray-700 text-white border-gray-600'}`}>
                                                {order.status}
                                            </span>
                                            {(() => {
                                                const created = parseDate(order.created_at || order.createdAt)
                                                return created ? (
                                                    <span className="text-[8px] md:text-[10px] px-1.5 py-0.5 rounded border border-emerald-700/60 bg-emerald-900/50 text-emerald-100 whitespace-nowrap">
                                                        {created.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                                                    </span>
                                                ) : null
                                            })()}
                                            {(() => {
                                                const cod = getCodCountdown(order)
                                                return cod ? (
                                                    <span className={`text-[8px] md:text-[10px] font-bold px-1.5 md:px-2 py-0.5 rounded border ${cod.color}`}>
                                                        {cod.text}
                                                    </span>
                                                ) : null
                                            })()}
                                        </div>
                                        <h4 className="font-bold text-white text-xs md:text-sm leading-tight">
                                            {outfitName || 'Unspecified'}
                                        </h4>
                                        {(() => {
                                            const multiItems = Array.isArray(order.items) && order.items.length > 1 ? order.items : null
                                            if (!multiItems) return (
                                                <div className="flex items-center gap-1 text-[10px] md:text-xs text-lime-glow">
                                                    <span className="bg-emerald-pine/60 border border-lime-glow/40 px-1 rounded">
                                                        {order.quantity ? `${order.quantity}x ` : ''}Size {order.size}
                                                    </span>
                                                    {!hideCosts && (orderType === 'stock' ? (
                                                        <span>₹{(productionCost || 0).toFixed(0)}/pc</span>
                                                    ) : (
                                                        <span>₹{order.stitching_cost || order.stitchingCost || 0}</span>
                                                    ))}
                                                </div>
                                            )
                                            return (
                                                <div className="flex flex-col gap-0.5 mt-0.5">
                                                    {multiItems.map((it: {outfitName?: string; title?: string; Title?: string; name?: string; size?: string; variant_title?: string; qty?: number; quantity?: number}, idx: number) => (
                                                        <div key={idx} className="flex items-center gap-1 text-[10px] md:text-xs text-lime-glow">
                                                            <span className="bg-emerald-pine/60 border border-lime-glow/40 px-1 rounded">{it.qty || it.quantity || 1}x {it.size || it.variant_title || 'One size'}</span>
                                                            <span className="text-white/80 truncate">{it.outfitName || it.title || it.Title || it.name || 'Unspecified'}</span>
                                                        </div>
                                                    ))}
                                                </div>
                                            )
                                        })()}
                                    </div>
                                </div>

                                {/* Action button */}
                                {order.status !== 'Cancelled' && (
                                    <div className="mt-1.5 md:mt-2">
                                        {order.status === 'Sent to Tailor' ? (
                                            <button onClick={(e) => { e.stopPropagation(); handleQuickReceive(order.id) }} className="w-full text-[10px] md:text-xs font-bold text-lime-glow bg-emerald-pine/40 border border-lime-glow/30 rounded px-2 py-1 hover:bg-emerald-pine/60 transition">
                                                Mark Received
                                            </button>
                                        ) : order.status === 'Received from Tailor' || order.status === 'Ready to Ship' ? (
                                            <button onClick={(e) => { e.stopPropagation(); setShippingOrderId(order.id) }} className="w-full text-[10px] md:text-xs font-bold text-lime-glow bg-emerald-pine/40 border border-lime-glow/30 rounded px-2 py-1 hover:bg-emerald-pine/60 transition flex items-center justify-center gap-1">
                                                <Truck className="w-3 h-3" /> Ship It
                                            </button>
                                        ) : (
                                            <span className="text-[10px] md:text-xs text-lime-glow font-bold block text-center">Done</span>
                                        )}
                                    </div>
                                )}

                                {/* Customer info */}
                                {(custName || order.phone) && (
                                    <div className="text-[8px] md:text-[10px] text-white/70 mt-1 pt-1 border-t border-lime-glow/30">
                                        <div className="truncate">{custName}</div>
                                        {order.phone && <div className="truncate text-white/60">{order.phone}</div>}
                                        {awbNumber && (
                                            <div className="flex items-center gap-1 mt-0.5">
                                                <span className="text-cyan-300 font-mono">📦 {awbNumber}</span>
                                                {courierName && <span className="text-white/50">({courierName})</span>}
                                            </div>
                                        )}
                                        {order.notes && (
                                            <div className="mt-0.5 text-amber-300/80 truncate">📝 {order.notes}</div>
                                        )}
                                    </div>
                                )}
                            </div>
                        )
                    })}
                    {filteredOrders.length > visibleOrderCount && <button type="button" onClick={() => setVisibleOrderCount(count => count + 50)} className="px-load-more">Load more orders · showing {visibleOrderCount} of {filteredOrders.length}</button>}
                </div>

                {/* Bulk Delete Confirmation Modal */}
                {deleteConfirm === 'bulk' && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50" onClick={() => setDeleteConfirm(null)}>
                        <div className="bg-white rounded-2xl p-6 max-w-sm mx-4 shadow-xl" onClick={e => e.stopPropagation()}>
                            <h3 className="text-lg font-bold text-gray-900 mb-2">Delete {selectedOrders.size} Orders?</h3>
                            <p className="text-sm text-gray-600 mb-4">
                                This will permanently delete <strong>{selectedOrders.size} orders</strong>. This action cannot be undone.
                            </p>
                            <div className="flex gap-2">
                                <button
                                    onClick={() => setDeleteConfirm(null)}
                                    className="flex-1 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg font-semibold hover:bg-gray-200 transition"
                                >
                                    Cancel
                                </button>
                                <button
                                    onClick={confirmBulkDelete}
                                    className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg font-semibold hover:bg-red-700 transition"
                                >
                                    Delete All
                                </button>
                            </div>
                        </div>
                    </div>
                )}

                {/* Migration Modal */}
                {showMigrationModal && (
                    <div className="fixed inset-0 bg-black/50 flex items-center justify-center z-50 p-4">
                        <div className="bg-white rounded-lg shadow-xl max-w-md w-full p-6 space-y-4">
                            <h2 className="text-xl font-bold text-gray-800">Shopdeck Order Management</h2>

                            {!migrationStats ? (
                                <>
                                    <p className="text-gray-600">Analyze Shopdeck orders and choose an action.</p>
                                    <button
                                        onClick={() => {
                                            // Placeholder — migration stats would come from Supabase queries
                                            notify.info('Migration check not yet connected to Supabase')
                                        }}
                                        disabled={isMigrating}
                                        className="w-full bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white font-semibold py-2 rounded-lg transition-colors"
                                    >
                                        {isMigrating ? 'Analyzing...' : 'Check Status'}
                                    </button>
                                </>
                            ) : (
                                <>
                                    <div className="bg-gray-50 rounded-lg p-4 space-y-2 text-sm">
                                        <p className="font-semibold text-gray-700 mb-3">Shopdeck Order Stats:</p>
                                        <div className="flex justify-between">
                                            <span className="text-gray-700">Total Shopdeck Orders:</span>
                                            <span className="font-bold">{migrationStats.shopdeckTotal}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-gray-700">Need Sequential Numbering:</span>
                                            <span className="font-bold text-orange-600">{migrationStats.needsRenumbering}</span>
                                        </div>
                                        <div className="flex justify-between">
                                            <span className="text-gray-700">Already Correct Format:</span>
                                            <span className="font-bold text-green-600">{migrationStats.alreadyCorrect}</span>
                                        </div>
                                    </div>
                                    <button
                                        onClick={() => {
                                            setShowMigrationModal(false)
                                            setMigrationStats(null)
                                        }}
                                        className="w-full bg-gray-300 hover:bg-gray-400 text-gray-800 font-semibold py-2 rounded-lg transition-colors"
                                    >
                                        Close
                                    </button>
                                </>
                            )}
                        </div>
                    </div>
                )}

                {/* NOTE: BarcodeScanner, BarcodeDataReviewModal, ShopdeckQRGenerator,
                   ShopdeckSlipUploader, BatchScanQueue will be ported in later steps.
                   Their modals are controlled by showBarcodeScanner, showBarcodeReview,
                   showQRGenerator, showSlipUploader, batchMode state variables above. */}

                {/* ── BarcodeScanner ── */}
                <BarcodeScanner
                    visible={showBarcodeScanner}
                    onScanned={handleBarcodeScanned}
                    onClose={() => setShowBarcodeScanner(false)}
                    batchMode={batchMode}
                    scannedCount={batchScannedOrders.length}
                />

                <PhysicalLabelsModal labels={physicalLabels} onClose={() => setPhysicalLabels([])} />

                {/* ── Batch Scan Panel (floating — shown here only if no global parent; global one is in page.tsx) ── */}
                {!isGlobalBatch && (
                <BatchScanPanel
                    active={batchMode}
                    scannedOrders={batchScannedOrders}
                    onToggle={() => {
                        if (batchMode) {
                            handleExitBatchMode()
                        } else {
                            batchSetMode(true)
                            setShowBarcodeScanner(true)
                        }
                    }}
                    onClear={batchClear}
                    onRemove={batchRemove}
                    selectedPlatform={batchScanPlatform}
                    onPlatformChange={batchSetPlatform}
                />
                )}

                {/* ── Order Detail Modal ── */}
                {viewOrder && (
                    <OrderDetailModal
                        order={viewOrder}
                        onClose={() => setViewOrder(null)}
                        onEdit={(o) => { setViewOrder(null); setEditOrderData(o); setShowLegacyModal(true) }}
                        onShip={(id) => { setViewOrder(null); setShippingOrderId(id) }}
                        onReturn={(id) => { setViewOrder(null); setReturnOrderId(id) }}
                        onReorder={(o) => {
                            setViewOrder(null)
                            setLegacyInitialForm({
                                outfitName: o.outfit_name || o.outfitName || '',
                                size: o.size || 'M',
                                status: 'Sent to Tailor',
                                sellingPrice: String(o.final_selling_price || o.finalSellingPrice || ''),
                                stitchingCost: String(o.stitching_cost || (o as unknown as Record<string,unknown>).stitchingCost || 250),
                                fabricCost: String(o.fabric_cost || (o as unknown as Record<string,unknown>).fabricCost || 200),
                                deliveryCost: String(o.delivery_cost || (o as unknown as Record<string,unknown>).deliveryCost || 150),
                                acquisitionCost: String(o.acquisition_cost || (o as unknown as Record<string,unknown>).acquisitionCost || 500),
                                platform: o.platform || 'Shopify',
                                paymentMethod: o.payment_method || o.paymentMethod || 'Prepaid',
                            })
                            setShowLegacyModal(true)
                        }}
                        userProfile={userProfile}
                        onDataChanged={onDataChanged}
                    />
                )}

                {/* ── Shipping Modal ── */}
                <ShippingModal
                    visible={!!shippingOrderId}
                    orderId={shippingOrderId}
                    order={allOrders.find(o => o.id === shippingOrderId)}
                    userProfile={userProfile}
                    onClose={() => setShippingOrderId(null)}
                    onDataChanged={onDataChanged}
                />

                {/* ── Return Modal ── */}
                <ReturnModal
                    visible={!!returnOrderId}
                    orderId={returnOrderId}
                    orderNumber={allOrders.find(o => o.id === returnOrderId)?.order_number || allOrders.find(o => o.id === returnOrderId)?.orderNumber || ''}
                    userProfile={userProfile}
                    onClose={() => setReturnOrderId(null)}
                    onDataChanged={onDataChanged}
                    inventoryItems={inventoryItems}
                    allOrders={allOrders}
                />

                {/* ── Legacy/Edit Order Modal ── */}
                <LegacyOrderModal
                    visible={showLegacyModal}
                    inventoryItems={inventoryItems}
                    allOrders={allOrders}
                    userProfile={userProfile}
                    onClose={() => { setShowLegacyModal(false); setEditOrderData(null); setLegacyInitialForm(null) }}
                    onDataChanged={onDataChanged}
                    editOrder={editOrderData}
                    initialForm={legacyInitialForm}
                />

                {/* ── Single Delete Confirm ── */}
                {singleDeleteId && (
                    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm">
                        <div className="bg-white rounded-2xl p-6 max-w-sm mx-4 shadow-2xl">
                            <h3 className="text-lg font-bold mb-2 text-gray-900">Delete Order?</h3>
                            <p className="text-sm text-gray-600 mb-4">This cannot be undone.</p>
                            <div className="flex gap-2">
                                <button onClick={() => setSingleDeleteId(null)} className="flex-1 px-4 py-2 bg-gray-100 rounded-lg font-semibold text-gray-700 hover:bg-gray-200">Cancel</button>
                                <button onClick={() => handleSingleDelete(singleDeleteId)} className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg font-semibold hover:bg-red-700">Delete</button>
                            </div>
                        </div>
                    </div>
                )}
            </div>
        </div>
    )
}
