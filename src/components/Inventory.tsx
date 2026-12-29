/* eslint-disable @typescript-eslint/no-unused-vars */
'use client'

import { useMemo, useState, useRef, useEffect } from 'react'
import { Search, Plus, Tags, Printer, AlertTriangle, X, Check, Pencil, Save, Trash2, Package, Download, History, Camera } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { createUuid } from '@/lib/create-uuid'
import { STOCK_BREAKDOWN_TEMPLATE, SIZE_ORDER, uploadImage, imgUrl, thumbUrl } from '@/lib/utils'

import { sharedImageCache, useImageMap } from '@/lib/useImageMap'
import { logStockChange } from '@/lib/stockHistory'
import { generateSKU, getOutfitSizeSKUs } from '@/lib/skuBarcode'
import type { OnlineSkuIdentity } from '@/lib/online-sku'
import ImageSelect from './ImageSelect'
import PhysicalLabelsModal, { type PhysicalLabel } from './PhysicalLabelsModal'
import StockLabelsModal from './PrintLabelsModal'
import StockTransferDialog from './StockTransferDialog'
import InvoicePicker, { invoicePayload } from './InvoicePicker'
import ProductCategorySelect, { useProductCategories } from './ProductCategorySelect'
import { productCategory, productCategoryOptions } from '@/lib/product-categories'
import { validFabricLength } from '@/lib/label-pricing'
import { LegacyInventoryCard, legacyItemMatches, useLegacyInventory } from './LegacyInventoryReview'

// Module-level cache: avoids re-fetching the same image when items re-mount (scroll, filter, etc.)
const lazyImageCache = sharedImageCache  // alias — both LazyImage and useImageMap share the same Map

function LazyImage({ itemId, table = 'fabrics', alt = '' }: { itemId: string, table?: string, alt?: string }) {
    const [imgSrc, setImgSrc] = useState<string | null>(() => lazyImageCache.get(itemId) || null)
    const [loaded, setLoaded] = useState(() => lazyImageCache.has(itemId))
    const ref = useRef<HTMLDivElement>(null)

    useEffect(() => {
        if (lazyImageCache.has(itemId)) return  // already cached, skip fetch
        const el = ref.current
        if (!el) return
        let cancelled = false
        const obs = new IntersectionObserver(async ([entry]) => {
            if (!entry.isIntersecting) return
            obs.disconnect()
            const { data } = await supabase.from(table).select('imageUrl').eq('id', itemId).single()
            if (cancelled) return
            const url = data?.imageUrl
            if (url) {
                // Never cache base64 data URIs: they are full-size bitmaps and
                // an unbounded cache of them crashes Safari on iPhone.
                if (!url.startsWith('data:')) lazyImageCache.set(itemId, thumbUrl(url, 320))
                setImgSrc(thumbUrl(url, 320))
            }
        }, { rootMargin: '120px' })
        obs.observe(el)
        return () => { cancelled = true; obs.disconnect() }
    }, [itemId, table])

    return (
        <div ref={ref} className="absolute inset-0 bg-gray-200">
            {imgSrc && (
                <img loading="lazy"
                    src={imgSrc}
                    alt={alt}
                    decoding="async" className={`w-full h-full object-cover transition-opacity duration-300 ${loaded ? 'opacity-100' : 'opacity-0'}`}
                    onLoad={() => setLoaded(true)}
                    onError={e => { const el = e.currentTarget; if (!el.src.startsWith('data:') && el.dataset.fallback !== '1') { el.dataset.fallback = '1'; el.src = el.src.replace('/storage/v1/render/image/public/', '/storage/v1/object/public/').split('?')[0] } }}
                />
            )}
        </div>
    )
}


interface StockBreakdown {
    [size: string]: number | string
}

interface InventoryItem extends OnlineSkuIdentity {
    productCategory?: string | null
    id: string
    name?: string
    type?: string
    image_url?: string
    imageUrl?: string
    current_length?: number | string
    currentLength?: number | string
    unit?: string
    selling_price?: number | string
    sellingPrice?: number | string
    cost_per_meter?: number | string
    costPerMeter?: number | string
    reorder_point?: number | string
    reorderPoint?: number | string
    stock_breakdown?: StockBreakdown
    stockBreakdown?: StockBreakdown
    parent_fabric_id?: string
    parentFabricId?: string
    from_sample?: boolean
    fromSample?: boolean
    vendor_name?: string
    vendorName?: string
    vendorId?: string
    location?: string
    sku?: string
    website_product_name?: string
    websiteProductName?: string
    potential_outfits?: number
    potentialOutfits?: number
    manual_sold_count?: number | string
    manualSoldCount?: number | string
    stitching_cost?: number | string
    stitchingCost?: number | string
    length_required_per_outfit?: number | string
    lengthRequiredPerOutfit?: number | string
    actual_cost_per_meter?: number | string
    actualCostPerMeter?: number | string
    notes?: string
}

interface Order {
    id: string
    items?: Array<{ name?: string; qty?: number; price?: number }>
    status?: string
    created_at?: string
}

interface InventoryProps {
    inventoryItems?: InventoryItem[]
    soldCounts?: Record<string, number>
    allOrders?: Order[]
    vendors?: any[]
    onAddClick?: () => void
    onBulkGenerateSKUs?: (items: InventoryItem[]) => void
    onDataChanged?: () => Promise<void>
    hideCosts?: boolean
    canCreateProductTypes?: boolean
    showLegacyReview?: boolean
}

function getOutfitTotal(breakdown: StockBreakdown | undefined | null): number {
    if (!breakdown) return 0
    return Object.values(breakdown).reduce((a: number, b) => a + (parseInt(String(b)) || 0), 0)
}


// ─── ImageModal ────────────────────────────────────────────────────────────────
function ImageModal({ url, onClose }: { url: string; onClose: () => void }) {
    if (!url) return null
    const handleDownload = async () => {
        try {
            const res = await fetch(url); const blob = await res.blob()
            const link = document.createElement('a'); link.href = URL.createObjectURL(blob)
            link.download = 'item-image.jpg'; link.click(); URL.revokeObjectURL(link.href)
        } catch { const link = document.createElement('a'); link.href = url; link.download = 'item-image.jpg'; link.click() }
    }
    return (
        <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/90" onClick={onClose}>
            <div className="relative max-w-[95vw] max-h-[92vh]" onClick={e => e.stopPropagation()}>
                <img loading="lazy" src={url} alt="Item image" className="max-w-full max-h-[75vh] object-contain rounded-xl" />
                <div className="mt-3 flex gap-3 justify-center">
                    <button onClick={handleDownload} className="px-4 py-2 bg-lime-glow text-emerald-pine rounded-full text-sm font-bold flex items-center gap-2"><Download className="w-4 h-4" /> Download</button>
                    <button onClick={onClose} className="px-4 py-2 bg-gray-700 text-gray-200 rounded-full text-sm font-bold flex items-center gap-2"><X className="w-4 h-4" /> Close</button>
                </div>
            </div>
        </div>
    )
}

// ─── HistoryModal ──────────────────────────────────────────────────────────────
interface StockHistoryRow {
    id: string
    type: string
    size: string | null
    qty_change: number | string
    new_total: number | string | null
    order_id: string | null
    order_number: string | null
    source: string | null
    user_email: string | null
    notes: string | null
    created_at: string
}

const HISTORY_TYPE_META: Record<string, { label: string; emoji: string; color: string }> = {
    ORDER_DEDUCT:  { label: 'Order Shipped',     emoji: '📦', color: 'text-rose-300' },
    ORDER_RESTORE: { label: 'Order Returned',    emoji: '↩️', color: 'text-emerald-300' },
    EXCHANGE_OUT:  { label: 'Exchange (Restored)', emoji: '🔄', color: 'text-emerald-300' },
    EXCHANGE_IN:   { label: 'Exchange (Sent)',   emoji: '🔄', color: 'text-rose-300' },
    QUICK_ADD:     { label: 'Manual Stock In',   emoji: '➕', color: 'text-emerald-300' },
    QUICK_REMOVE:  { label: 'Manual Stock Out',  emoji: '➖', color: 'text-rose-300' },
    SEND_TO_FC:    { label: 'Sent to FC',        emoji: '🏬', color: 'text-amber-300' },
    SEND_TO_FBA:   { label: 'Sent to FBA',       emoji: '🚚', color: 'text-amber-300' },
    PRODUCTION_IN: { label: 'Production Received', emoji: '🧵', color: 'text-emerald-300' },
}

function HistoryModal({ itemId, onClose }: { itemId: string | null; onClose: () => void }) {
    const [rows, setRows] = useState<StockHistoryRow[]>([])
    const [loading, setLoading] = useState(false)
    const [error, setError] = useState('')
    const [tick, setTick] = useState(0)

    useEffect(() => {
        if (!itemId) return
        let cancelled = false
        setLoading(true); setError(''); setRows([])
        supabase
            .from('stock_history')
            .select('*')
            .eq('fabric_id', itemId)
            .order('created_at', { ascending: false })
            .limit(200)
            .then(({ data, error: err }) => {
                if (cancelled) return
                if (err) {
                    // PGRST205 = relation not found — surface a friendly message
                    if (err.code === 'PGRST205' || /stock_history/.test(err.message || '')) {
                        setError('History table not yet created. Run sql/stock_history.sql in Supabase.')
                    } else {
                        setError(err.message || 'Failed to load history')
                    }
                } else {
                    setRows((data || []) as StockHistoryRow[])
                }
                setLoading(false)
            })
        return () => { cancelled = true }
    }, [itemId, tick])

    if (!itemId) return null

    const fmtDate = (iso: string) => {
        try {
            const d = new Date(iso)
            return d.toLocaleString('en-IN', { day: '2-digit', month: 'short', year: '2-digit', hour: '2-digit', minute: '2-digit' })
        } catch { return iso }
    }

    return (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center">
            <div className="absolute inset-0 bg-black/70" onClick={onClose} />
            <div className="relative w-full sm:max-w-lg max-h-[85vh] bg-gray-900 rounded-t-3xl sm:rounded-3xl shadow-2xl flex flex-col">
                <div className="flex items-center justify-between p-5 border-b border-gray-800 sticky top-0 bg-gray-900 rounded-t-3xl z-10">
                    <h3 className="text-lg font-bold text-white flex items-center gap-2"><History className="w-5 h-5 text-lime-glow" /> Stock History</h3>
                    <div className="flex items-center gap-2">
                        <button onClick={() => setTick(t => t + 1)} disabled={loading} className="p-2 rounded-full bg-gray-800 text-gray-400 hover:text-lime-glow disabled:opacity-40 transition" title="Refresh">
                            <svg className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
                        </button>
                        <button onClick={onClose} className="p-2 rounded-full bg-gray-800 text-gray-400 hover:text-white"><X className="w-5 h-5" /></button>
                    </div>
                </div>
                <div className="overflow-y-auto p-4 flex-1">
                    {loading && (
                        <div className="text-center py-10 text-gray-400 text-sm">Loading history…</div>
                    )}
                    {!loading && error && (
                        <div className="p-3 bg-red-900/40 border border-red-700/40 text-red-200 rounded-xl text-sm">{error}</div>
                    )}
                    {!loading && !error && rows.length === 0 && (
                        <div className="text-center py-10">
                            <div className="text-4xl mb-2">📋</div>
                            <p className="text-gray-400 font-semibold text-sm">No stock changes recorded yet</p>
                            <p className="text-gray-500 text-xs mt-1">Future stock movements will appear here</p>
                        </div>
                    )}
                    {!loading && !error && rows.length > 0 && (
                        <ul className="space-y-2">
                            {rows.map(r => {
                                const meta = HISTORY_TYPE_META[r.type] || { label: r.type, emoji: '•', color: 'text-gray-300' }
                                const qty = parseFloat(String(r.qty_change)) || 0
                                const sign = qty > 0 ? '+' : ''
                                return (
                                    <li key={r.id} className="p-3 rounded-xl bg-gray-800/70 border border-gray-700/50">
                                        <div className="flex items-start justify-between gap-3">
                                            <div className="flex-1 min-w-0">
                                                <div className="flex items-center gap-2 flex-wrap">
                                                    <span className="text-base">{meta.emoji}</span>
                                                    <span className={`text-sm font-bold ${meta.color}`}>{meta.label}</span>
                                                    {r.size && (
                                                        <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-gray-700 text-gray-200">{r.size}</span>
                                                    )}
                                                    {r.source && (
                                                        <span className="text-[10px] uppercase font-bold px-2 py-0.5 rounded-full bg-emerald-900/60 text-emerald-200">{r.source}</span>
                                                    )}
                                                </div>
                                                {r.order_number && (
                                                    <p className="text-[11px] text-gray-400 mt-1 font-mono truncate">Order: {r.order_number}</p>
                                                )}
                                                {r.notes && (
                                                    <p className="text-[11px] text-gray-400 mt-1 truncate">{r.notes}</p>
                                                )}
                                                <p className="text-[10px] text-gray-500 mt-1">{fmtDate(r.created_at)}{r.user_email ? ` · ${r.user_email}` : ''}</p>
                                            </div>
                                            <div className="text-right shrink-0">
                                                <p className={`text-base font-black ${qty > 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{sign}{qty}</p>
                                                {r.new_total != null && (
                                                    <p className="text-[10px] text-gray-500">→ {r.new_total}</p>
                                                )}
                                            </div>
                                        </div>
                                    </li>
                                )
                            })}
                        </ul>
                    )}
                </div>
            </div>
        </div>
    )
}

// ─── EditItemModal ─────────────────────────────────────────────────────────────
function EditItemModal({ item, inventoryItems, vendors = [], onClose, onDataChanged, hideCosts = false, canCreateProductTypes = false }: {
    item: InventoryItem | null; inventoryItems: InventoryItem[]; vendors?: any[]; onClose: () => void; onDataChanged: () => Promise<void>; hideCosts?: boolean; canCreateProductTypes?: boolean
}) {
    const [form, setForm] = useState<Record<string, unknown>>({})
    const [editImageFile, setEditImageFile] = useState<File | null>(null)
    const [isSaving, setIsSaving] = useState(false)
    const [error, setError] = useState('')
    const editImageRef = useRef<HTMLInputElement>(null)
    const imageMap = useImageMap(!!item)
    useEffect(() => {
        if (!item) return
        const bd = (item.stock_breakdown || item.stockBreakdown) as StockBreakdown | undefined
        const existingQty = (bd as StockBreakdown & { quantity?: number })?.quantity
        setForm({
            name: item.name || '', websiteProductName: item.website_product_name || item.websiteProductName || '',
            location: item.location || '', sku: item.sku || '',
            type: item.type || 'outfit',
            productCategory: productCategory(item),
            parentFabricId: item.parent_fabric_id || item.parentFabricId || '',
            currentLength: item.current_length || item.currentLength || '',
            lengthRequiredPerOutfit: item.length_required_per_outfit || item.lengthRequiredPerOutfit || '',
            stitchingCost: item.stitching_cost || item.stitchingCost || '',
            sellingPrice: item.selling_price || item.sellingPrice || '',
            costPerMeter: item.costPerMeter || item.cost_per_meter || '',
            notes: item.notes || '',
            jewelleryQty: existingQty ?? '',
            manualSoldCount: item.manual_sold_count || item.manualSoldCount || 0,
            stockBreakdown: { ...(bd || STOCK_BREAKDOWN_TEMPLATE) },
            vendorId: item.vendorId || '',
            vendorName: item.vendor_name || item.vendorName || '',
        })
        setEditImageFile(null); setError('')
    }, [item])
    if (!item) return null
    const currentType = String(form.type || item.type || 'outfit')
    const isFabric = currentType === 'fabric'
    const isJewellery = currentType === 'jewellery'
    const isSaree = currentType === 'saree'
    const fabricItems = inventoryItems.filter(i => i.type === 'fabric' && i.id !== item.id)
    const handleSave = async (e: React.FormEvent) => {
        e.preventDefault(); if (!form.name) { setError('Name is required'); return }
        if (!(parseFloat(String(form.sellingPrice)) > 0)) { setError(isFabric ? 'Selling price per metre is required' : 'Selling price is required'); return }
        setIsSaving(true); setError('')
        try {
                        const storedBreakdown=(item.stock_breakdown || item.stockBreakdown || {}) as Record<string,unknown>
                        const draftBreakdown=(form.stockBreakdown || {}) as Record<string,unknown>
                        const changedSizes=Object.keys({...storedBreakdown,...draftBreakdown}).some(size=>Number(storedBreakdown[size] || 0)!==Number(draftBreakdown[size] || 0))
                        if ((isFabric || isSaree) && Number(form.currentLength || 0)!==Number(item.current_length || item.currentLength || 0)
                            || isJewellery && Number(form.jewelleryQty || 0)!==Number(storedBreakdown.quantity || 0)
                            || !isFabric && !isJewellery && !isSaree && changedSizes) throw new Error('Use the stock action panel for quantity changes. Catalogue edits do not change physical stock.')
            const selectedVendor = vendors.find((v: any) => v.id === form.vendorId)
            const updates: Record<string, unknown> = {
                name: form.name, websiteProductName: form.websiteProductName || null,
                location: form.location || null, sku: form.sku || null,
                type: currentType,
                productCategory: form.productCategory,
                updatedAt: new Date().toISOString(),
                vendorId: form.vendorId || null,
                vendorName: selectedVendor?.name || form.vendorName || null,
            }
            if (editImageFile) updates.imageUrl = await uploadImage(supabase, editImageFile)
            if (isJewellery) {
                if (!hideCosts) updates.costPerMeter = parseFloat(String(form.costPerMeter)) || null
                updates.notes = form.notes || null
                updates.sellingPrice = parseFloat(String(form.sellingPrice)) || null
            } else if (isSaree) {
                updates.sellingPrice = parseFloat(String(form.sellingPrice)) || null
            } else if (isFabric) {
                updates.sellingPrice = parseFloat(String(form.sellingPrice)) || null
            } else {
                updates.parentFabricId = form.parentFabricId || null
                updates.lengthRequiredPerOutfit = parseFloat(String(form.lengthRequiredPerOutfit)) || null
                if (!hideCosts) updates.stitchingCost = parseFloat(String(form.stitchingCost)) || null
                updates.sellingPrice = parseFloat(String(form.sellingPrice)) || null
                updates.manualSoldCount = parseInt(String(form.manualSoldCount)) || 0
            }
            const { error: upErr } = await supabase.from('fabrics').update(updates).eq('id', item.id)
            if (upErr) throw upErr
            await onDataChanged(); onClose()
        } catch (err: unknown) { setError(err instanceof Error ? err.message : 'Failed to save') }
        setIsSaving(false)
    }
    const bd = form.stockBreakdown as StockBreakdown | undefined
    return (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center">
            <div className="absolute inset-0 bg-black/70" onClick={onClose} />
            <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-gray-900 rounded-t-3xl sm:rounded-3xl shadow-2xl">
                <div className="sticky top-0 bg-gray-900 border-b border-gray-700 px-6 py-4 flex items-center justify-between z-10">
                    <h3 className="text-lg font-bold text-white">Edit {productCategory(item)}</h3>
                    <button onClick={onClose} className="p-2 rounded-full bg-gray-800 text-gray-400 hover:text-white"><X className="w-5 h-5" /></button>
                </div>
                <form onSubmit={handleSave} className="p-6 space-y-4">
                    {error && <div className="p-3 bg-red-900/50 text-red-300 rounded-xl text-sm">{error}</div>}
                    <div className="flex gap-3 items-center">
                        <div className="w-20 h-20 bg-gray-800 rounded-xl overflow-hidden border-2 border-gray-700 relative">
                            {editImageFile ? <img loading="lazy" src={URL.createObjectURL(editImageFile)} alt="" className="w-full h-full object-cover" />
                                : (item.image_url || item.imageUrl) ? <img loading="lazy" decoding="async" src={thumbUrl(item.image_url || item.imageUrl, 200)} onError={e => { const el = e.currentTarget; const original = imgUrl(item.image_url || item.imageUrl); if (el.src !== original) el.src = original }} alt="" className="w-full h-full object-cover" />
                                    : <div className="flex items-center justify-center h-full text-gray-500 text-2xl">{isFabric ? '🧵' : isJewellery ? '💍' : isSaree ? '🥻' : '👗'}</div>}
                            <button type="button" onClick={() => editImageRef.current?.click()}
                                className="absolute inset-0 bg-black/40 flex items-center justify-center opacity-0 hover:opacity-100 transition-opacity">
                                <Camera className="w-5 h-5 text-white" />
                            </button>
                            <input type="file" accept="image/*" ref={editImageRef} className="hidden" onChange={e => { if (e.target.files?.[0]) setEditImageFile(e.target.files[0]) }} />
                        </div>
                        <button type="button" onClick={() => editImageRef.current?.click()}
                            className="px-3 py-2 bg-gray-800 text-gray-300 rounded-xl text-xs font-bold hover:bg-gray-700 flex items-center gap-1">
                            <Camera className="w-3 h-3" /> Change Photo
                        </button>
                    </div>
                    {/* Category Selector */}
                    <div>
                        <label className="text-xs font-bold text-lime-glow uppercase mb-2 block">Stock kind</label>
                        <div className="flex flex-wrap gap-2">
                            {(['outfit','jewellery','saree','shirt','fabric'] as const).map(t => (
                                <button key={t} type="button"
                                    onClick={() => setForm({ ...form, type: t, productCategory: t === 'fabric' ? 'Fabric' : currentType === 'fabric' ? 'Outfit' : form.productCategory || productCategory(item) })}
                                    className={`px-3 py-1.5 rounded-full text-xs font-bold transition-all border-2 ${
                                        currentType === t
                                            ? 'bg-lime-400 text-emerald-900 border-lime-400'
                                            : 'bg-gray-800 text-gray-400 border-gray-700 hover:border-gray-500'
                                    }`}>
                                    {t === 'outfit' ? '👗' : t === 'jewellery' ? '💍' : t === 'saree' ? '🥻' : t === 'shirt' ? '👕' : '🧵'} {t.charAt(0).toUpperCase() + t.slice(1)}
                                </button>
                            ))}
                        </div>
                        {currentType !== item.type && (
                            <p className="text-[11px] text-amber-400 font-semibold mt-1.5">⚠️ Changing from <b>{item.type}</b> → <b>{currentType}</b></p>
                        )}
                    </div>

                    {!isFabric && <p className="text-xs text-gray-400">Outfit is the general stock kind for clothing pieces. Choose the exact product type below; the same types are used in Online, BR and FC.</p>}
                    <ProductCategorySelect value={String(form.productCategory || productCategory(item))} onChange={value => setForm(previous => ({ ...previous, productCategory: value }))} canCreate={canCreateProductTypes} pieceOnly={!isFabric} disabled={isFabric} />
                    <div><label className="text-xs font-bold text-lime-glow uppercase">Name *</label>
                        <input required className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                            value={String(form.name || '')} onChange={e => setForm({ ...form, name: e.target.value })} /></div>
                    <div><label className="text-xs font-bold text-lime-glow uppercase">Website Product Name</label>
                        <input className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                            value={String(form.websiteProductName || '')} onChange={e => setForm({ ...form, websiteProductName: e.target.value })} /></div>
                    <div><label className="text-xs font-bold text-lime-glow uppercase">{item.onlineSkus?.length ? 'Legacy SKU (standard variants are managed in SKU Master)' : 'SKU'}</label>
                        <input className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                            value={String(form.sku || '')} onChange={e => setForm({ ...form, sku: e.target.value })} /></div>
                    <div><label className="text-xs font-bold text-lime-glow uppercase">Location</label>
                        <input className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                            value={String(form.location || '')} onChange={e => setForm({ ...form, location: e.target.value })} /></div>
                    {vendors.length > 0 && (
                        <div>
                            <label className="text-xs font-bold text-lime-glow uppercase">Vendor</label>
                            <select
                                className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                value={String(form.vendorId || '')}
                                onChange={e => {
                                    const v = vendors.find((vnd: any) => vnd.id === e.target.value)
                                    setForm({ ...form, vendorId: e.target.value, vendorName: v?.name || '' })
                                }}
                            >
                                <option value="">-- No Vendor --</option>
                                {vendors.map((v: any) => (
                                    <option key={v.id} value={v.id}>{v.name}</option>
                                ))}
                            </select>
                        </div>
                    )}
                    {isFabric ? (
                        <div className="grid grid-cols-2 gap-3">
                            <div><label className="text-xs font-bold text-lime-glow uppercase">Current Length (read-only)</label>
                                <div className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-700 font-semibold mt-1">{String(form.currentLength || '0')} m</div>
                                <p className="text-[11px] text-gray-400 mt-1">Change length with the stock action panel.</p></div>
                            <div><label className="text-xs font-bold text-lime-glow uppercase">Selling Price / m ₹ *</label>
                                <input type="number" min="0" step="0.01" required className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                    value={String(form.sellingPrice || '')} onChange={e => setForm({ ...form, sellingPrice: e.target.value })} placeholder="0" /></div>
                        </div>
                    ) : isJewellery ? (
                        <div className="space-y-3">
                            <div className="grid grid-cols-2 gap-3">
                                <div><label className="text-xs font-bold text-lime-glow uppercase">Quantity (pcs, read-only)</label>
                                    <div className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-700 font-semibold mt-1">{String(form.jewelleryQty ?? '') || '0'}</div>
                                    <p className="text-[11px] text-gray-400 mt-1">Change with the stock action panel.</p></div>
                                {!hideCosts && <div><label className="text-xs font-bold text-lime-glow uppercase">Cost/Piece ₹</label>
                                    <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                        value={String(form.costPerMeter || '')} onChange={e => setForm({ ...form, costPerMeter: e.target.value })} placeholder="0" /></div>}
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div><label className="text-xs font-bold text-lime-glow uppercase">Sell Price ₹</label>
                                    <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                        value={String(form.sellingPrice || '')} onChange={e => setForm({ ...form, sellingPrice: e.target.value })} placeholder="0" /></div>
                                <div><label className="text-xs font-bold text-lime-glow uppercase">Color</label>
                                    <input type="text" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                        value={String(form.notes || '')} onChange={e => setForm({ ...form, notes: e.target.value })} placeholder="e.g. Gold" /></div>
                            </div>
                        </div>
                    ) : isSaree ? (
                        <div className="grid grid-cols-2 gap-3">
                            <div><label className="text-xs font-bold text-lime-glow uppercase">Saree Length (m, read-only)</label>
                                <div className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-700 font-semibold mt-1">{String(form.currentLength || '0')} m</div>
                                <p className="text-[11px] text-gray-400 mt-1">Change length with the stock action panel.</p></div>
                            <div><label className="text-xs font-bold text-lime-glow uppercase">Sell Price ₹</label>
                                <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                    value={String(form.sellingPrice || '')} onChange={e => setForm({ ...form, sellingPrice: e.target.value })} placeholder="0" /></div>
                        </div>
                    ) : (
                        <>
                            <div><label className="text-xs font-bold text-lime-glow uppercase">Linked Fabric</label>
                                <div className="mt-1">
                                    <ImageSelect
                                        options={fabricItems.map(f => ({ id: f.id, name: f.name || '', imageUrl: imageMap[f.id] || lazyImageCache.get(f.id) || f.image_url || f.imageUrl || '', subtitle: `${parseFloat(String(f.current_length || f.currentLength || 0)).toFixed(1)} ${f.unit || 'm'}` }))}
                                        value={String(form.parentFabricId || '')}
                                        onChange={v => setForm({ ...form, parentFabricId: v })}
                                        placeholder="-- No Linked Fabric --"
                                        dark={true}
                                    />
                                </div></div>
                            <div className="grid grid-cols-2 gap-3">
                                <div><label className="text-xs font-bold text-lime-glow uppercase">Selling Price (₹)</label>
                                    <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                        value={String(form.sellingPrice || '')} onChange={e => setForm({ ...form, sellingPrice: e.target.value })} /></div>
                                {!hideCosts && <div><label className="text-xs font-bold text-lime-glow uppercase">Stitching Cost (₹)</label>
                                    <input type="number" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                        value={String(form.stitchingCost || '')} onChange={e => setForm({ ...form, stitchingCost: e.target.value })} /></div>}
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div><label className="text-xs font-bold text-lime-glow uppercase">Fabric Length / Outfit</label>
                                    <input type="number" step="0.1" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                        value={String(form.lengthRequiredPerOutfit || '')} onChange={e => setForm({ ...form, lengthRequiredPerOutfit: e.target.value })} /></div>
                                <div><label className="text-xs font-bold text-lime-glow uppercase">Manual Sold Count</label>
                                    <input type="number" min="0" className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-gray-600 focus:border-lime-glow font-semibold mt-1 outline-none"
                                        value={String(form.manualSoldCount || 0)} onChange={e => setForm({ ...form, manualSoldCount: e.target.value })} /></div>
                            </div>
                            <div>
                                <label className="text-xs font-bold text-lime-glow uppercase mb-2 block">Stock by Size</label>
                                <div className="grid grid-cols-3 gap-2">
                                    {SIZE_ORDER.map(size => {
                                        const val = parseInt(String((bd || {})[size])) || 0
                                        return (
                                            <div key={size} className="bg-gray-800 rounded-2xl border border-gray-700 text-center py-2">
                                                <span className="text-xs font-bold text-lime-glow">{size}</span>
                                                <p className="text-2xl font-black text-white leading-none mt-0.5">{val}</p>
                                            </div>
                                        )
                                    })}
                                </div>
                                <p className="text-[11px] text-gray-400 mt-2">Change stock with the stock action panel. Catalogue edits do not change physical stock.</p>
                            </div>
                        </>
                    )}
                    <button type="submit" disabled={isSaving}
                        className="w-full py-4 rounded-xl font-bold text-emerald-pine bg-gradient-to-r from-lime-400 to-emerald-300 hover:shadow-xl disabled:opacity-50 transition-all flex items-center justify-center gap-2">
                        <Save className="w-4 h-4" /> {isSaving ? 'Saving...' : 'Save Changes'}
                    </button>
                </form>
            </div>
        </div>
    )
}

// ─── PrintLabelsModal ──────────────────────────────────────────────────────────

function PrintLabelsModal({ items, onClose, onDataChanged }: {
    items: InventoryItem[] | null; onClose: () => void; onDataChanged: () => Promise<void>
}) {
    if (!items) return null
    return <StockLabelsModal items={items} onClose={onClose} onDataChanged={onDataChanged} />
}

// ─── InventoryDetailModal ──────────────────────────────────────────────────────
function InventoryDetailModal({ item, soldCounts, allOrders = [], vendors = [], onClose, onOpenEdit, onOpenHistory, onDelete, onMoveToSamples, onPrintLabels, onReprintPhysicalLabels, onPieceRegistered, onViewImage, onDataChanged, hideCosts = false }: {
    item: InventoryItem | null; soldCounts: Record<string, number>; allOrders?: Order[]; vendors?: any[]; hideCosts?: boolean
    onClose: () => void; onOpenEdit: () => void
    onOpenHistory: () => void; onDelete: () => Promise<void>; onMoveToSamples: () => Promise<void>
    onPrintLabels: () => void; onReprintPhysicalLabels: () => void; onPieceRegistered: (label: PhysicalLabel) => void; onViewImage: (url: string) => void; onDataChanged: () => Promise<void>
}) {
    const [reorderInput, setReorderInput] = useState('')
    const [isEditingReorder, setIsEditingReorder] = useState(false)
    const [costInput, setCostInput] = useState('')
    const [isEditingCost, setIsEditingCost] = useState(false)
    const [costError, setCostError] = useState('')
    const [stockAction, setStockAction] = useState<{ type: 'ADD' | 'DEDUCT'; size?: string } | null>(null)
    const [stockQuantity, setStockQuantity] = useState('1')
    const [stockInvoice, setStockInvoice] = useState('')
    const [stockCost, setStockCost] = useState('')
    const [stockBusy, setStockBusy] = useState(false)
    const [stockError, setStockError] = useState('')
    const [stockMessage, setStockMessage] = useState('')
    const stockOperation = useRef<{ signature: string; id: string } | null>(null)
    const [showDeleteConfirm, setShowDeleteConfirm] = useState(false)
    const [showMoveConfirm, setShowMoveConfirm] = useState(false)
    const [isSaving, setIsSaving] = useState(false)
    const [showSendToFC, setShowSendToFC] = useState(false)
    const [sendFCAmount, setSendFCAmount] = useState('')
    const [sendFCSizes, setSendFCSizes] = useState<Record<string, number>>({})
    const [isSendingToFC, setIsSendingToFC] = useState(false)
    const [sendFCError, setSendFCError] = useState('')
    const [sendFCDest, setSendFCDest] = useState<'fc' | 'br' | 'fba'>('fc')
    const [transferDialog,setTransferDialog] = useState<any>(null)
    const [modalImgUrl, setModalImgUrl] = useState<string | null>(null)
    useEffect(() => {
        if (!item) return
        const cached = lazyImageCache.get(item.id)
        if (cached) { setModalImgUrl(cached); return }
        if (item.image_url || item.imageUrl) { setModalImgUrl(item.image_url || item.imageUrl || null); return }
        supabase.from('fabrics').select('imageUrl').eq('id', item.id).single().then(({ data }) => {
            if (data?.imageUrl) { lazyImageCache.set(item.id, data.imageUrl); setModalImgUrl(data.imageUrl) }
        })
    }, [item?.id])
    if (!item) return null
    const isFabric = item.type === 'fabric'
    const isJewellery = item.type === 'jewellery'
    const isSaree = item.type === 'saree'
    const bd = item.stock_breakdown || item.stockBreakdown
    const stockSizes = Array.from(new Set([...SIZE_ORDER, ...Object.keys(bd || {})]))
    const totalStock = isFabric ? (parseFloat(String(item.current_length || item.currentLength)) || 0) : getOutfitTotal(bd)
    const soldFromOrders = soldCounts[item.id] ?? 0
    const manualSold = parseInt(String(item.manual_sold_count || item.manualSoldCount)) || 0
    const totalSold = soldFromOrders + manualSold
    const sellingPrice = parseFloat(String(item.selling_price || item.sellingPrice)) || 0
    const itemImgUrl = modalImgUrl
    const reorderPoint = parseInt(String(item.reorder_point || item.reorderPoint)) || 0
    const barcodeLabels = isFabric || isJewellery || isSaree
        ? [{ size: '', sku: item.sku || generateSKU({ name: item.name || 'Item', type: item.type || 'other' }) }]
        : item.onlineSkus?.length ? item.onlineSkus.map(variant => ({ size: variant.size, sku: variant.sku, qty: Number(bd?.[variant.size] || 0) })).filter(label => label.qty > 0)
        : getOutfitSizeSKUs({
            id: item.id,
            name: item.name || 'Item',
            type: item.type || 'outfit',
            sku: item.sku,
            stock_breakdown: bd,
        }).filter(label => label.qty > 0)
    const visibleBarcodeLabels = barcodeLabels.length > 0
        ? barcodeLabels
        : [{ size: '', sku: item.sku || generateSKU({ name: item.name || 'Item', type: item.type || 'other' }) }]
    const handleSaveReorder = async () => {
        const val = parseInt(reorderInput); if (isNaN(val) || val < 0) return
        setIsSaving(true)
        await supabase.from('fabrics').update({ reorderPoint: val }).eq('id', item.id)
        await onDataChanged(); setIsEditingReorder(false); setIsSaving(false)
    }
    const handleSaveCost = async () => {
        const value = Number(costInput)
        if (!costInput.trim() || !Number.isFinite(value) || value < 0) { setCostError('Enter a valid cost of zero or more'); return }
        setIsSaving(true); setCostError('')
        try {
            const { error } = await supabase.from('fabrics').update({ costPerMeter: value }).eq('id', item.id)
            if (error) throw error
            await onDataChanged(); setIsEditingCost(false)
        } catch (error) { setCostError(error instanceof Error ? error.message : 'Could not save cost') }
        finally { setIsSaving(false) }
    }
    const openStock = (type: 'ADD' | 'DEDUCT', size?: string) => {
        setStockAction({ type, size }); setStockQuantity('1'); setStockError(''); setStockMessage(''); setStockInvoice(hideCosts ? '' : 'none'); setStockCost('')
    }
    const handleAdjustStock = async () => {
        if (!stockAction || stockBusy) return
        const quantity = Number(stockQuantity)
        if (!stockQuantity.trim() || !Number.isFinite(quantity) || quantity <= 0 || (isFabric ? Math.round(quantity * 1000) / 1000 !== quantity : !Number.isSafeInteger(quantity))) {
            setStockError(isFabric ? 'Enter positive metres with up to 3 decimal places' : 'Enter a positive whole number'); return
        }
        const purchase = stockAction.type === 'ADD' && !hideCosts ? invoicePayload(stockInvoice, stockCost.trim() || (isFabric ? String(item.costPerMeter || item.cost_per_meter || '') : '')) : { payload: {} }
        if (purchase.error) { setStockError(purchase.error); return }
        // Invoice-linked purchases retain labelled receipts; manual corrections use saved quantities.
        const payload = stockAction.type === 'ADD' && (hideCosts || stockInvoice !== 'none')
            ? { action: 'add', productId: item.id, locationType: 'online', quantity, ...(isFabric ? {} : { variants: { [stockAction.size || 'quantity']: quantity } }), ...purchase.payload }
            : { action: 'manual_adjust', productId: item.id, size: stockAction.size, quantity: stockAction.type === 'ADD' ? quantity : -quantity }
        const signature = JSON.stringify(payload)
        if (stockOperation.current?.signature !== signature) stockOperation.current = { signature, id: createUuid() }
        setStockBusy(true); setStockError(''); setStockMessage('')
        try {
            const response = await fetch('/api/inventory/operations', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, operationId: stockOperation.current.id }) })
            const result = await response.json()
            if (!response.ok) throw new Error(result.error || 'Could not update stock')
            stockOperation.current = null
            setStockAction(null)
            if (result.pending) { setStockMessage(result.message || 'Sent to the admin for approval.'); return }
            await onDataChanged()
            setStockMessage(`${quantity} ${isFabric ? 'metres' : 'pieces'} ${stockAction.type === 'ADD' ? 'added' : 'removed'}`)
        } catch (error) { setStockError(error instanceof Error ? error.message : 'Could not update stock') }
        finally { setStockBusy(false) }
    }
    const handleSendToFC = async () => {
        setSendFCError('')
        if (isFabric && !validFabricLength(Number(sendFCAmount))) {setSendFCError('Enter positive metres with up to 3 decimal places.');return}
        const expectedItems = isFabric ? [{productId:item.id,quantity:Number(sendFCAmount),fabric:true,locationType:'online'}] : Object.entries(sendFCSizes).filter(([,quantity])=>quantity>0).map(([size,quantity])=>({productId:item.id,size,quantity,fabric:false,locationType:'online'}))
        if (!expectedItems.length || expectedItems.some(entry=>!Number.isFinite(entry.quantity) || entry.quantity<=0)) {setSendFCError('Enter a positive transfer quantity');return}
        setTransferDialog({destination:{type:sendFCDest,name:sendFCDest==='fba' ? 'Amazon FBA' : sendFCDest==='br' ? 'Poshakh BR' : 'Poshakh FC'},expectedItems,reason:`Transfer from Online Warehouse to ${sendFCDest.toUpperCase()}`})
    }
    if (transferDialog) return <StockTransferDialog {...transferDialog} onClose={()=>setTransferDialog(null)} onComplete={async()=>{setShowSendToFC(false);setSendFCAmount('');setSendFCSizes({});await onDataChanged()}} />
    return (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center">
            <div className="absolute inset-0 bg-black/70" onClick={() => { if (!stockBusy && !isSaving) onClose() }} />
            <div className="relative w-full max-w-lg max-h-[90vh] overflow-y-auto bg-gray-900 rounded-t-3xl sm:rounded-3xl shadow-2xl">
                <div className="relative">
                    {itemImgUrl ? (
                        <div onClick={() => onViewImage(itemImgUrl)} className="cursor-pointer">
                            <img loading="lazy" src={imgUrl(item.image_url || item.imageUrl)} alt={item.name} className="w-full h-64 object-cover rounded-t-3xl" />
                        </div>
                    ) : (
                        <div className="w-full h-32 bg-gradient-to-br from-emerald-pine to-gray-900 rounded-t-3xl flex items-center justify-center">
                            <span className="text-6xl">{isFabric ? '🧵' : '👗'}</span>
                        </div>
                    )}
                    <button aria-label="Close item details" disabled={stockBusy || isSaving} onClick={onClose} className="absolute top-4 right-4 p-2 rounded-full bg-black/60 text-white hover:bg-black/80 transition disabled:opacity-50"><X className="w-5 h-5" /></button>
                </div>
                <div className="p-6 space-y-4">
                    <div>
                        <p className="text-[10px] uppercase font-bold text-lime-glow tracking-wider">{productCategory(item)}</p>
                        <h3 className="text-2xl font-black text-white">{item.onlineSkus?.[0]?.product_title || item.name}</h3>
                        {(item.website_product_name || item.websiteProductName) && (
                            <p className="text-sm text-gray-400 mt-0.5">{item.website_product_name || item.websiteProductName}</p>
                        )}
                        {item.onlineSkus?.length ? <div className="mt-1 text-xs text-lime-glow/80"><p>Legacy name: {item.name}</p>{item.onlineSkus.map(variant => <p key={variant.sku} className="font-mono">{variant.size}: {variant.sku}</p>)}</div>
                          : item.sku && <p className="text-xs text-lime-glow/60 mt-1 font-mono">{item.sku}</p>}
                    </div>
                    <div className="grid grid-cols-2 gap-3">
                        <div className="bg-emerald-pine rounded-2xl p-4">
                            <p className="text-[10px] uppercase font-bold text-lime-glow/60">Physical Stock</p>
                            <p className="text-3xl font-black text-lime-glow">{isFabric ? totalStock.toFixed(1) : totalStock}</p>
                            <p className="text-xs text-lime-glow/50">{isFabric ? (item.unit || 'meters') : 'pieces'}</p>
                        </div>
                        <div className="bg-gray-800 rounded-2xl p-4">
                            <p className="text-[10px] uppercase font-bold text-gray-400">Total Sold</p>
                            <p className="text-3xl font-black text-white">{totalSold}</p>
                            <p className="text-xs text-gray-400">{isFabric ? (item.unit || 'meters') : 'pieces'}</p>
                        </div>
                    </div>
                    {!isFabric && !isJewellery && !isSaree && (
                        <div className="bg-gray-800 rounded-2xl p-4">
                            <div className="flex items-center justify-between mb-3">
                                <p className="text-[10px] uppercase font-bold text-gray-400">Stock by Size</p>
                                <p className="text-xs text-gray-500 font-bold">Total {getOutfitTotal(bd)}</p>
                            </div>
                            <div className="grid grid-cols-3 gap-2">
                                {stockSizes.map(size => {
                                    const n = parseInt(String(bd?.[size])) || 0
                                    return (
                                        <div key={size} className="bg-gray-900 rounded-2xl overflow-hidden border border-gray-700">
                                            <div className="text-center py-2 border-b border-gray-700">
                                                <p className="text-[10px] font-bold text-lime-glow">{size}</p>
                                                <p className={`text-2xl font-black leading-none mt-0.5 ${n > 5 ? 'text-lime-glow' : n > 0 ? 'text-amber-300' : 'text-gray-500'}`}>{n}</p>
                                            </div>
                                            <div className="flex">
                                                <button
                                                    disabled={stockBusy || n <= 0}
                                                    className="flex-1 py-2 text-red-400 text-lg font-bold hover:bg-gray-800 active:bg-gray-700 transition disabled:opacity-30"
                                                    aria-label={`Remove stock ${size}`} onClick={() => openStock('DEDUCT', size)}>−</button>
                                                <div className="w-px bg-gray-700" />
                                                <button
                                                    disabled={stockBusy}
                                                    className="flex-1 py-2 text-lime-glow text-lg font-bold hover:bg-gray-800 active:bg-gray-700 transition"
                                                    aria-label={`Add stock ${size}`} onClick={() => openStock('ADD', size)}>+</button>
                                            </div>
                                        </div>
                                    )
                                })}
                            </div>
                        </div>
                    )}
                    {(isJewellery || isSaree) && <div className="flex gap-2">
                        <button disabled={stockBusy} onClick={() => openStock('ADD', 'quantity')} className="flex-1 rounded-xl bg-green-700 py-2.5 text-sm font-bold text-white disabled:opacity-30">+ Add Stock</button>
                        <button disabled={stockBusy || totalStock <= 0} onClick={() => openStock('DEDUCT', 'quantity')} className="flex-1 rounded-xl bg-red-700 py-2.5 text-sm font-bold text-white disabled:opacity-30">- Remove Stock</button>
                    </div>}
                    {isFabric && (
                        <div className="flex gap-2">
                            <button disabled={stockBusy} onClick={() => openStock('ADD')} className="flex-1 py-2.5 bg-green-700 text-white rounded-xl text-sm font-bold hover:bg-green-600 transition">+ Add Length</button>
                            <button disabled={stockBusy || totalStock <= 0} onClick={() => openStock('DEDUCT')} className="flex-1 py-2.5 bg-red-700 text-white rounded-xl text-sm font-bold hover:bg-red-600 transition disabled:opacity-30">- Deduct Length</button>
                        </div>
                    )}
                    {stockAction && <form aria-label="Adjust stock" onSubmit={event => { event.preventDefault(); void handleAdjustStock() }} className="space-y-2 border-y border-gray-700 py-3">
                        <label className="block text-xs font-bold text-gray-300" htmlFor="manual-stock-quantity">{stockAction.type === 'ADD' ? 'Add' : 'Remove'} {stockAction.size || (isFabric ? 'length (metres)' : 'pieces')}</label>
                        {hideCosts && stockAction.type === 'ADD' ? <p className="text-xs text-gray-400">No vendor needed. Stock is added immediately without a purchase invoice or cost.</p>
                            : <p className="text-xs text-gray-400">Manual quantity changes do not require an invoice, barcode scans or labels. Invoice-linked purchases still create labels.</p>}
                        <div className="flex items-center gap-2">
                            <input id="manual-stock-quantity" aria-label="Stock quantity" type="number" min={isFabric ? '0.001' : '1'} step={isFabric ? '0.001' : '1'} value={stockQuantity} onChange={event => setStockQuantity(event.target.value)} disabled={stockBusy} autoFocus className="min-w-0 flex-1 rounded-lg border border-gray-600 bg-gray-800 p-3 text-white" />
                            <button type="submit" disabled={stockBusy} className={`shrink-0 rounded-lg px-4 py-3 text-sm font-bold text-white disabled:opacity-50 ${stockAction.type === 'ADD' ? 'bg-green-700' : 'bg-red-700'}`}>{stockBusy ? 'Saving...' : stockAction.type === 'ADD' ? 'Add' : 'Remove'}</button>
                            <button type="button" title="Cancel stock change" aria-label="Cancel stock change" disabled={stockBusy} onClick={() => { setStockAction(null); setStockError('') }} className="shrink-0 p-3 text-gray-300"><X className="h-4 w-4" /></button>
                        </div>
                        {stockAction.type === 'ADD' && !hideCosts && <details><summary className="cursor-pointer text-xs text-gray-400">Link purchase invoice (optional)</summary><InvoicePicker invoiceId={stockInvoice} onInvoiceChange={setStockInvoice} unitCost={stockCost} onUnitCostChange={setStockCost} costUnit={isFabric ? 'metre' : 'piece'} /></details>}
                    </form>}
                    {stockError && <p role="alert" className="text-sm text-red-300">{stockError}</p>}
                    {stockMessage && <p role="status" className="text-sm text-lime-glow">{stockMessage}</p>}
                    <div className="space-y-2">
                        {(item.vendorId || item.vendor_name || item.vendorName) && (() => {
                                        const liveVendor = vendors.find((v: any) => v.id === item.vendorId)
                                        const displayName = liveVendor?.name || item.vendor_name || item.vendorName
                                        return displayName ? (
                                            <div className="flex justify-between items-center bg-gray-800 rounded-xl p-3">
                                                <span className="text-xs text-gray-400 font-bold">Vendor</span>
                                                <span className="text-sm text-white font-semibold">{displayName}</span>
                                            </div>
                                        ) : null
                                    })()}
                        {item.location && (
                            <div className="flex justify-between items-center bg-gray-800 rounded-xl p-3">
                                <span className="text-xs text-gray-400 font-bold">Location</span>
                                <span className="text-sm text-white font-semibold">{item.location}</span>
                            </div>
                        )}
                        {sellingPrice > 0 && (
                            <div className="flex justify-between items-center bg-gray-800 rounded-xl p-3">
                                <span className="text-xs text-gray-400 font-bold">Selling Price</span>
                                <span className="text-sm text-lime-glow font-bold">₹{sellingPrice.toFixed(0)}</span>
                            </div>
                        )}
                        {isFabric && !hideCosts && (
                            <div className="bg-gray-800 rounded-xl p-3">
                                <div className="flex flex-wrap justify-between items-center gap-2">
                                    <span className="text-xs text-gray-400 font-bold">Cost/Meter</span>
                                    {isEditingCost ? <div className="flex items-center gap-2">
                                        <input aria-label="Cost per metre" type="number" min="0" step="0.01" value={costInput} onChange={event => setCostInput(event.target.value)} disabled={isSaving} autoFocus className="w-28 p-1.5 bg-gray-700 text-white rounded-lg text-sm border border-gray-500 outline-none focus:border-lime-glow" />
                                        <button type="button" aria-label="Save cost" title="Save cost" disabled={isSaving} onClick={() => void handleSaveCost()} className="p-2 bg-lime-glow text-emerald-pine rounded-lg disabled:opacity-50"><Check className="w-4 h-4" /></button>
                                        <button type="button" aria-label="Cancel cost edit" title="Cancel" disabled={isSaving} onClick={() => { setIsEditingCost(false); setCostError('') }} className="p-2 bg-gray-600 text-white rounded-lg"><X className="w-4 h-4" /></button>
                                    </div> : <button type="button" aria-label="Edit cost per metre" title="Edit cost per metre" onClick={() => { setCostInput(String(item.cost_per_meter ?? item.costPerMeter ?? 0)); setCostError(''); setIsEditingCost(true) }} className="flex items-center gap-2 text-sm text-white font-semibold hover:text-lime-glow">
                                        ₹{Number(item.cost_per_meter ?? item.costPerMeter ?? 0).toFixed(2)} <Pencil className="w-3 h-3" />
                                    </button>}
                                </div>
                                {costError && <p role="alert" className="mt-2 text-xs text-red-300">{costError}</p>}
                            </div>
                        )}
                        {isJewellery && (item.cost_per_meter || item.costPerMeter) && (
                            <div className="flex justify-between items-center bg-gray-800 rounded-xl p-3">
                                <span className="text-xs text-gray-400 font-bold">Cost/Piece</span>
                                <span className="text-sm text-white font-semibold">₹{parseFloat(String(item.cost_per_meter || item.costPerMeter)).toFixed(2)}</span>
                            </div>
                        )}
                        {isJewellery && item.notes && (
                            <div className="flex justify-between items-center bg-gray-800 rounded-xl p-3">
                                <span className="text-xs text-gray-400 font-bold">Color</span>
                                <span className="text-sm text-white font-semibold">{item.notes}</span>
                            </div>
                        )}
                        <div className="bg-gray-800 rounded-xl p-3">
                            <div className="flex items-center justify-between">
                                <span className="text-xs text-gray-400 font-bold">Reorder Point</span>
                                {!isEditingReorder ? (
                                    <button onClick={() => { setReorderInput(String(reorderPoint)); setIsEditingReorder(true) }}
                                        className="flex items-center gap-1 text-sm text-white font-semibold hover:text-lime-glow transition">
                                        {reorderPoint} <Pencil className="w-3 h-3" />
                                    </button>
                                ) : (
                                    <div className="flex items-center gap-2">
                                        <input type="number" min="0" className="w-16 p-1.5 bg-gray-700 text-white rounded-lg text-sm border border-gray-500 outline-none focus:border-lime-glow"
                                            value={reorderInput} onChange={e => setReorderInput(e.target.value)} autoFocus />
                                        <button onClick={handleSaveReorder} disabled={isSaving} className="p-1.5 bg-lime-glow text-emerald-pine rounded-lg disabled:opacity-50"><Check className="w-4 h-4" /></button>
                                        <button onClick={() => setIsEditingReorder(false)} className="p-1.5 bg-gray-600 text-white rounded-lg"><X className="w-4 h-4" /></button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                    <div className="rounded-2xl border border-lime-400/40 bg-white p-3">
                        <div className="flex items-center justify-between mb-2">
                            <div>
                                <p className="text-[10px] uppercase text-emerald-900/60 font-bold">Scan barcode</p>
                                <p className="text-xs text-emerald-950/70">Scan this item or its available size</p>
                            </div>
                            <span className="text-[10px] font-bold text-emerald-800 bg-lime-200 rounded-full px-2 py-1">CODE128</span>
                        </div>
                        <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                            {visibleBarcodeLabels.map(label => (
                                <div key={label.sku} className="rounded-xl border border-gray-200 p-2 text-center">
                                    {label.size && <p className="text-[10px] font-bold text-gray-700 mb-1">Size {label.size}</p>}
                                    <p className="break-all font-mono text-xs text-gray-600">SKU: {label.sku}</p>
                                    <p className="text-[10px] font-mono text-gray-600 mt-1 break-all">{label.sku}</p>
                                </div>
                            ))}
                        </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                        <button onClick={onOpenEdit} className="py-3 bg-gray-800 border border-gray-600 text-white rounded-xl text-sm font-bold hover:bg-gray-700 transition flex items-center justify-center gap-2"><Pencil className="w-4 h-4" /> Edit</button>
                        <button onClick={onPrintLabels} className="py-3 bg-gray-800 border border-gray-600 text-white rounded-xl text-sm font-bold hover:bg-gray-700 transition flex items-center justify-center gap-2"><Printer className="w-4 h-4" /> Print Label</button>
                        <button onClick={onReprintPhysicalLabels} className="col-span-2 py-3 bg-sky-950 border border-sky-500/50 text-sky-200 rounded-xl text-sm font-bold hover:bg-sky-900 transition flex items-center justify-center gap-2"><Tags className="w-4 h-4" /> View / Reprint Physical Labels</button>
                        <button onClick={onOpenHistory} className="py-3 bg-gray-800 border border-gray-600 text-gray-300 rounded-xl text-sm font-bold hover:bg-gray-700 transition flex items-center justify-center gap-2"><History className="w-4 h-4" /> History</button>
                        <button onClick={() => setShowMoveConfirm(true)} className="py-3 bg-gray-800 border border-amber-600/40 text-amber-400 rounded-xl text-sm font-bold hover:bg-gray-700 transition flex items-center justify-center gap-2"><Package className="w-4 h-4" /> To Samples</button>
                    </div>
                    <button
                        onClick={() => {
                            setSendFCDest('fc')
                            setShowSendToFC(true)
                            setSendFCError('')
                            setSendFCAmount('')
                            setSendFCSizes(isJewellery
                                ? { quantity: 0 }
                                : Object.fromEntries(SIZE_ORDER.filter(s => s in (bd || {})).map(s => [s, 0]))
                            )
                        }}
                        className="w-full py-3 bg-indigo-800 border border-indigo-500/40 text-indigo-200 rounded-xl text-sm font-bold hover:bg-indigo-700 transition flex items-center justify-center gap-2"
                    >
                        📦 Send to PoshakhFC →
                    </button>
                    <button
                        onClick={() => {
                            setSendFCDest('br')
                            setShowSendToFC(true)
                            setSendFCError('')
                            setSendFCAmount('')
                            setSendFCSizes(isJewellery
                                ? { quantity: 0 }
                                : Object.fromEntries(SIZE_ORDER.filter(s => s in (bd || {})).map(s => [s, 0]))
                            )
                        }}
                        className="w-full py-3 bg-indigo-800 border border-indigo-500/40 text-indigo-200 rounded-xl text-sm font-bold hover:bg-indigo-700 transition flex items-center justify-center gap-2"
                    >
                        📦 Send to Poshakh BR →
                    </button>
                    <button
                        onClick={() => {
                            setSendFCDest('fba')
                            setShowSendToFC(true)
                            setSendFCError('')
                            setSendFCAmount('')
                            setSendFCSizes(isJewellery
                                ? { quantity: 0 }
                                : Object.fromEntries(SIZE_ORDER.filter(s => s in (bd || {})).map(s => [s, 0]))
                            )
                        }}
                        className="w-full py-3 bg-orange-800 border border-orange-500/40 text-orange-200 rounded-xl text-sm font-bold hover:bg-orange-700 transition flex items-center justify-center gap-2"
                    >
                        🚚 Send to Amazon FBA →
                    </button>
                    {!showDeleteConfirm ? (
                        <button onClick={() => setShowDeleteConfirm(true)} className="w-full py-2.5 text-red-400 text-sm font-bold bg-gray-800 rounded-xl hover:bg-gray-700 transition flex items-center justify-center gap-1">
                            <Trash2 className="w-4 h-4" /> Delete Item
                        </button>
                    ) : (
                        <div className="bg-red-900/20 border border-red-700/50 rounded-xl p-4">
                            <p className="text-sm text-red-300 font-bold mb-3">Delete &ldquo;{item.name}&rdquo;? This cannot be undone.</p>
                            <div className="flex gap-2">
                                <button onClick={onDelete} className="flex-1 py-2.5 bg-red-600 text-white rounded-lg text-sm font-bold hover:bg-red-500 transition">Yes, Delete</button>
                                <button onClick={() => setShowDeleteConfirm(false)} className="px-5 py-2.5 bg-gray-700 text-gray-300 rounded-lg text-sm font-bold hover:bg-gray-600 transition">Cancel</button>
                            </div>
                        </div>
                    )}
                    {showMoveConfirm && (
                        <div className="bg-amber-900/20 border border-amber-700/50 rounded-xl p-4">
                            <p className="text-sm text-amber-300 font-bold mb-3">Move &ldquo;{item.name}&rdquo; back to samples? It will be removed from inventory.</p>
                            <div className="flex gap-2">
                                <button onClick={onMoveToSamples} className="flex-1 py-2.5 bg-amber-600 text-white rounded-lg text-sm font-bold hover:bg-amber-500 transition">Yes, Move</button>
                                <button onClick={() => setShowMoveConfirm(false)} className="px-5 py-2.5 bg-gray-700 text-gray-300 rounded-lg text-sm font-bold hover:bg-gray-600 transition">Cancel</button>
                            </div>
                        </div>
                    )}
                    {showSendToFC && (
                        <div className={`${sendFCDest === 'fba' ? 'bg-orange-900/20 border-orange-600/50' : 'bg-indigo-900/20 border-indigo-600/50'} border rounded-xl p-4 space-y-3`}>
                            <p className={`text-sm font-bold ${sendFCDest === 'fba' ? 'text-orange-200' : 'text-indigo-200'}`}>Send &ldquo;{item.name}&rdquo; to {sendFCDest === 'fba' ? 'Amazon FBA' : sendFCDest === 'br' ? 'Poshakh BR' : 'PoshakhFC'} stock</p>
                            {isFabric ? (
                                <div className="flex items-center gap-3">
                                    <label className="text-xs text-indigo-300 font-bold whitespace-nowrap">Meters to send</label>
                                    <input
                                        type="number" min="0.001" step="0.001" aria-label="Fabric metres to send"
                                        placeholder={`Max ${(parseFloat(String(item.current_length || item.currentLength)) || 0).toFixed(1)}m`}
                                        className="flex-1 p-2 bg-gray-800 text-white rounded-lg text-sm border border-indigo-500/50 outline-none focus:border-indigo-400"
                                        value={sendFCAmount}
                                        onChange={e => setSendFCAmount(e.target.value)}
                                        autoFocus
                                    />
                                </div>
                            ) : (
                                <div className="space-y-2">
                                    <p className="text-xs text-indigo-300 font-bold">Pieces to send per size</p>
                                    <div className="flex gap-2 flex-wrap">
                                        {SIZE_ORDER.filter(s => s in (bd || {})).map(size => {
                                            const available = (bd || {})[size]
                                            const avail = parseInt(String(available)) || 0
                                            return (
                                                <div key={size} className="flex flex-col items-center gap-1 min-w-[52px]">
                                                    <span className="text-[10px] font-bold text-indigo-300">{size}</span>
                                                    <span className="text-[10px] text-gray-400">/{avail}</span>
                                                    <input
                                                        type="number" min="0" max={avail}
                                                        className="w-14 p-1.5 bg-gray-800 text-white rounded-lg text-sm border border-indigo-500/50 outline-none focus:border-indigo-400 text-center"
                                                        value={sendFCSizes[size] || ''}
                                                        onChange={e => setSendFCSizes(prev => ({ ...prev, [size]: parseInt(e.target.value) || 0 }))}
                                                    />
                                                </div>
                                            )
                                        })}
                                    </div>
                                </div>
                            )}
                            {sendFCError && <p className="text-xs text-red-400 font-semibold">{sendFCError}</p>}
                            <div className="flex gap-2">
                                <button onClick={handleSendToFC} disabled={isSendingToFC} className={`flex-1 py-2.5 ${sendFCDest === 'fba' ? 'bg-orange-600 hover:bg-orange-500' : 'bg-indigo-600 hover:bg-indigo-500'} text-white rounded-lg text-sm font-bold transition disabled:opacity-50`}>
                                    {isSendingToFC ? 'Sending...' : 'Confirm Send →'}
                                </button>
                                <button onClick={() => { setShowSendToFC(false); setSendFCError('') }} className="px-5 py-2.5 bg-gray-700 text-gray-300 rounded-lg text-sm font-bold hover:bg-gray-600 transition">Cancel</button>
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}

export default function Inventory({
    inventoryItems = [],
    soldCounts = {},
    allOrders = [],
    vendors = [],
    onAddClick,
    onBulkGenerateSKUs,
    onDataChanged,
    hideCosts = false,
    canCreateProductTypes = false,
    showLegacyReview = false,
}: InventoryProps) {
    const categoryRegistry = useProductCategories()
    const categories = productCategoryOptions(inventoryItems.filter(item => item.type !== 'fabric').map(productCategory), categoryRegistry.names).filter(category => category !== 'Fabric')
    const [searchTerm, setSearchTerm] = useState('')
    const [inventoryFilter, setInventoryFilter] = useState('all')
    const [sortKey, setSortKey] = useState('name')
    const legacy = useLegacyInventory(showLegacyReview)
    const visibleLegacyItems = (legacy.items || []).filter(item => legacyItemMatches(item, searchTerm, inventoryFilter))
    const [showHeatmap, setShowHeatmap] = useState(false)
    const [viewItemId, setViewItemId] = useState<string | null>(null)
    const viewItem = viewItemId ? (inventoryItems.find(i => i.id === viewItemId) ?? null) : null

    const openItemDetail = (id: string) => {
        setViewItemId(id)
        // Refresh inventory data so modal always shows latest stock
        if (onDataChanged) onDataChanged()
    }
    const [editItem, setEditItem] = useState<InventoryItem | null>(null)
    const [historyItemId, setHistoryItemId] = useState<string | null>(null)
    const [printLabelItems, setPrintLabelItems] = useState<InventoryItem[] | null>(null)
    const [physicalLabels, setPhysicalLabels] = useState<PhysicalLabel[]>([])
    const [imageModalUrl, setImageModalUrl] = useState<string | null>(null)
    const [isBackfilling, setIsBackfilling] = useState(false)
    const [visibleCount, setVisibleCount] = useState(24)
    useEffect(() => { setVisibleCount(24) }, [searchTerm, inventoryFilter, sortKey])

    const loadPhysicalLabels = async (item: InventoryItem) => {
        try {
            const response = await fetch(`/api/inventory/units?productId=${encodeURIComponent(item.id)}`, { cache: 'no-store' })
            const result = await response.json()
            if (!response.ok) throw new Error(result.error || 'Could not load physical labels')
            const labels = (result.units || []).map((unit: { barcode: string; item_name?: string; size?: string | null; sku?: string | null }) => ({
                barcode: unit.barcode,
                itemName: unit.item_name || item.name || 'Inventory item',
                size: unit.size || undefined,
                sku: unit.sku || undefined,
            })) as PhysicalLabel[]
            if (!labels.length) {
                window.alert('No physical labels have been created for this item yet.')
                return
            }
            setViewItemId(null)
            setPhysicalLabels(labels)
        } catch (error) {
            window.alert((error as Error).message)
        }
    }

    const handleDataChanged = async () => { if (onDataChanged) await onDataChanged() }

    const handleBackfillPhysicalUnits = async () => {
        setPrintLabelItems(inventoryItems)
    }

    const handleDeleteViewItem = async () => {
        if (!viewItem) return
        await supabase.from('fabrics').delete().eq('id', viewItem.id)
        setViewItemId(null)
        await handleDataChanged()
    }

    const handleMoveToSamples = async () => {
        if (!viewItem) return
        await supabase.from('samples').insert([{
            name: viewItem.name, type: viewItem.type,
            imageUrl: viewItem.imageUrl || null,
            sampleStatus: 'pending', addedBy: 'Moved from inventory',
            location: viewItem.location || null,
            vendorName: viewItem.vendorName || null,
            movedFromInventory: true, createdAt: new Date().toISOString(),
            ...(viewItem.type === 'fabric' && { totalLength: viewItem.currentLength, unit: viewItem.unit, costPerMeter: viewItem.costPerMeter }),
            ...(viewItem.type === 'outfit' && { sellingPrice: viewItem.sellingPrice, stockBreakdown: viewItem.stockBreakdown }),
        }])
        await supabase.from('fabrics').delete().eq('id', viewItem.id)
        setViewItemId(null)
        await handleDataChanged()
    }

    const getSoldCount = (item: InventoryItem): number => {
        const fromCounts = soldCounts[item.id] ?? soldCounts[(item.name || '').toLowerCase().trim()] ?? 0
        const manualCount = parseInt(String(item.manual_sold_count || item.manualSoldCount)) || 0
        return fromCounts + manualCount
    }

    const inventoryList = useMemo(() => {
        let list = [...inventoryItems]

        if (searchTerm) {
            const term = searchTerm.toLowerCase()
            list = list.filter(f =>
                (f.name && f.name.toLowerCase().includes(term)) ||
                ((f.website_product_name || f.websiteProductName) && (f.website_product_name || f.websiteProductName || '').toLowerCase().includes(term)) ||
                (f.location && f.location.toLowerCase().includes(term)) ||
                (f.sku && f.sku.toLowerCase().includes(term)) ||
                f.onlineSkus?.some(variant => `${variant.sku} ${variant.product_title}`.toLowerCase().includes(term))
            )
        }

        if (inventoryFilter === 'fabrics') list = list.filter(i => i.type === 'fabric')
        if (inventoryFilter === 'outfits') list = list.filter(i => i.type === 'outfit')
        if (inventoryFilter === 'jewellery') list = list.filter(i => i.type === 'jewellery')
        if (inventoryFilter === 'saree') list = list.filter(i => i.type === 'saree')
        if (inventoryFilter === 'shirt') list = list.filter(i => productCategory(i) === 'Shirt')
        if (inventoryFilter.startsWith('category:')) list = list.filter(item => productCategory(item) === inventoryFilter.slice(9))
        if (inventoryFilter === 'unpriced') list = list.filter(i => !(parseFloat(String(i.selling_price || i.sellingPrice)) > 0))
        if (inventoryFilter === 'low') list = list.filter(f => {
            if (f.type === 'fabric') {
                const threshold = parseInt(String(f.reorder_point || f.reorderPoint)) || 5
                return (parseFloat(String(f.current_length || f.currentLength)) || 0) <= threshold
            } else if (f.type === 'jewellery' || f.type === 'saree') {
                const qty = getOutfitTotal((f.stock_breakdown || f.stockBreakdown) as StockBreakdown)
                return qty <= 2
            } else {
                const total = getOutfitTotal((f.stock_breakdown || f.stockBreakdown) as StockBreakdown)
                const threshold = parseInt(String(f.reorder_point || f.reorderPoint)) || 0
                return threshold > 0 ? total <= threshold : total <= 0
            }
        })
        if (inventoryFilter === 'from_samples') list = list.filter(i => i.from_sample === true || i.fromSample === true)
        if (inventoryFilter === 'finalized') list = list.filter(i => i.type === 'outfit' && !i.from_sample && !i.fromSample)
        if (inventoryFilter === 'linked') list = list.filter(i => i.type === 'outfit' && (i.parent_fabric_id || i.parentFabricId))

        list.sort((a, b) => {
            if (sortKey === 'name') return (a.name || '').localeCompare(b.name || '')
            if (sortKey === 'stock') {
                const stockA = a.type === 'fabric' ? (parseFloat(String(a.current_length || a.currentLength)) || 0) : getOutfitTotal((a.stock_breakdown || a.stockBreakdown) as StockBreakdown)
                const stockB = b.type === 'fabric' ? (parseFloat(String(b.current_length || b.currentLength)) || 0) : getOutfitTotal((b.stock_breakdown || b.stockBreakdown) as StockBreakdown)
                return stockB - stockA
            }
            if (sortKey === 'potential') {
                const potA = a.type === 'fabric' ? (a.potential_outfits || a.potentialOutfits || 0) : 0
                const potB = b.type === 'fabric' ? (b.potential_outfits || b.potentialOutfits || 0) : 0
                return (potB as number) - (potA as number)
            }
            return 0
        })

        return list
    }, [inventoryItems, searchTerm, inventoryFilter, sortKey])

    const lowStockItems = useMemo(() => {
        return inventoryItems.filter(item => {
            if (item.type === 'fabric') {
                const len = parseFloat(String(item.current_length || item.currentLength)) || 0
                const threshold = parseInt(String(item.reorder_point || item.reorderPoint)) || 5
                return len <= threshold && len >= 0
            } else {
                const total = getOutfitTotal((item.stock_breakdown || item.stockBreakdown) as StockBreakdown)
                const threshold = parseInt(String(item.reorder_point || item.reorderPoint)) || 0
                return threshold > 0 && total <= threshold
            }
        })
    }, [inventoryItems])

    const heatmapData = useMemo(() => {
        const sizes = ['XS', 'S', 'M', 'L', 'XL', 'XXL', '2XL', '3XL']
        const outfits = inventoryItems.filter(i => i.type === 'outfit' && (i.stock_breakdown || i.stockBreakdown))
        const rows = outfits.map(outfit => {
            const bd = (outfit.stock_breakdown || outfit.stockBreakdown) as StockBreakdown
            const sizeData: Record<string, number> = {}
            let total = 0
            sizes.forEach(s => {
                const val = parseInt(String(bd?.[s])) || 0
                sizeData[s] = val
                total += val
            })
            return { name: outfit.name || '', id: outfit.id, sizes: sizeData, total }
        }).filter(r => r.total > 0)

        const totals: Record<string, number> = {}
        sizes.forEach(s => {
            totals[s] = rows.reduce((sum, r) => sum + r.sizes[s], 0)
        })

        const activeSizes = sizes.filter(s => totals[s] > 0)

        return { rows, totals, activeSizes }
    }, [inventoryItems])

    return (
        <div className="space-y-4 fade-in">
            {categoryRegistry.error && <p role="alert" className="text-xs text-red-300">{categoryRegistry.error}</p>}
            {/* Low Stock Alert Banner */}
            {lowStockItems.length > 0 && (
                <div className="bg-gradient-to-r from-red-900/80 to-amber-900/60 border-2 border-red-500/60 rounded-2xl p-3 sm:p-4 shadow-lg">
                    <div className="flex items-center gap-2 mb-2">
                        <AlertTriangle className="w-5 h-5 text-red-300  flex-shrink-0" />
                        <h3 className="text-sm font-bold text-red-200">{lowStockItems.length} item{lowStockItems.length !== 1 ? 's' : ''} below reorder point</h3>
                        <button
                            onClick={() => setInventoryFilter('low')}
                            className="ml-auto text-[10px] font-bold px-3 py-1 rounded-full bg-red-500/30 text-red-200 border border-red-400/40 hover:bg-red-500/50 transition"
                        >
                            View All
                        </button>
                    </div>
                    <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                        {lowStockItems.slice(0, 6).map(item => {
                            const stock = item.type === 'fabric' ? (parseFloat(String(item.current_length || item.currentLength)) || 0) : getOutfitTotal((item.stock_breakdown || item.stockBreakdown) as StockBreakdown)
                            const isOut = stock <= 0
                            return (
                                <div
                                    key={item.id}
                                    onClick={() => openItemDetail(item.id)}
                                    className={`flex-shrink-0 px-3 py-2 rounded-xl border cursor-pointer hover:scale-105 transition-transform ${isOut ? 'bg-red-950/80 border-red-500/60' : 'bg-amber-950/60 border-amber-500/40'}`}
                                >
                                    <p className="text-[10px] font-bold text-white truncate max-w-[100px]">{item.name}</p>
                                    <p className={`text-xs font-black ${isOut ? 'text-red-300' : 'text-amber-300'}`}>
                                        {isOut ? 'OUT' : stock} {item.type === 'fabric' ? (item.unit || 'm') : 'pcs'}
                                    </p>
                                </div>
                            )
                        })}
                        {lowStockItems.length > 6 && (
                            <div className="flex-shrink-0 px-3 py-2 rounded-xl bg-gray-800/50 border border-gray-600/40 flex items-center">
                                <p className="text-[10px] font-bold text-gray-300">+{lowStockItems.length - 6} more</p>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Stock Heatmap by Size */}
            {heatmapData.rows.length > 0 && (
                <div className="bg-gray-900/60 border-2 border-lime-glow/30 rounded-2xl overflow-hidden shadow-lg">
                    <button
                        onClick={() => setShowHeatmap(!showHeatmap)}
                        className="w-full p-3 flex items-center justify-between text-left hover:bg-emerald-pine/20 transition"
                    >
                        <div className="flex items-center gap-2">
                            <span className="text-base">🗺️</span>
                            <span className="text-sm font-bold text-white">Stock Heatmap by Size</span>
                            <span className="text-[10px] font-bold text-lime-glow/60 bg-emerald-pine/30 px-2 py-0.5 rounded-full">{heatmapData.rows.length} outfits</span>
                        </div>
                        <span className={`text-lime-glow transition-transform ${showHeatmap ? 'rotate-180' : ''}`}>▼</span>
                    </button>
                    {showHeatmap && (
                        <div className="p-3 pt-0 overflow-x-auto">
                            <table className="w-full text-center border-collapse min-w-[400px]">
                                <thead>
                                    <tr>
                                        <th className="text-[10px] font-bold text-white/60 text-left px-2 py-1.5 sticky left-0 bg-gray-900/90 z-10">Outfit</th>
                                        {heatmapData.activeSizes.map(s => (
                                            <th key={s} className="text-[10px] font-bold text-white/60 px-2 py-1.5">{s}</th>
                                        ))}
                                        <th className="text-[10px] font-bold text-lime-glow px-2 py-1.5">Total</th>
                                    </tr>
                                </thead>
                                <tbody>
                                    {heatmapData.rows.map((row) => (
                                        <tr key={row.id} className="border-t border-gray-800/50 hover:bg-emerald-pine/10">
                                            <td className="text-[10px] font-semibold text-white/80 text-left px-2 py-1.5 truncate max-w-[120px] sticky left-0 bg-gray-900/90 z-10">{row.name}</td>
                                            {heatmapData.activeSizes.map(s => {
                                                const val = row.sizes[s]
                                                const bgColor = val === 0 ? 'bg-gray-800/40 text-gray-600' : val <= 2 ? 'bg-red-900/60 text-red-300' : val <= 5 ? 'bg-amber-900/50 text-amber-300' : val <= 10 ? 'bg-emerald-900/50 text-emerald-300' : 'bg-green-800/60 text-green-300'
                                                return (
                                                    <td key={s} className="px-1 py-1">
                                                        <span className={`inline-block min-w-[28px] px-1.5 py-0.5 rounded text-[10px] font-bold ${bgColor}`}>
                                                            {val}
                                                        </span>
                                                    </td>
                                                )
                                            })}
                                            <td className="text-[10px] font-black text-lime-glow px-2 py-1.5">{row.total}</td>
                                        </tr>
                                    ))}
                                </tbody>
                                <tfoot>
                                    <tr className="border-t-2 border-lime-glow/30">
                                        <td className="text-[10px] font-bold text-lime-glow text-left px-2 py-1.5 sticky left-0 bg-gray-900/90 z-10">Total</td>
                                        {heatmapData.activeSizes.map(s => (
                                            <td key={s} className="text-[10px] font-black text-lime-glow px-2 py-1.5">{heatmapData.totals[s]}</td>
                                        ))}
                                        <td className="text-[10px] font-black text-lime-glow px-2 py-1.5">{heatmapData.rows.reduce((s, r) => s + r.total, 0)}</td>
                                    </tr>
                                </tfoot>
                            </table>
                            <div className="flex items-center gap-3 mt-2 pt-2 border-t border-gray-800/50">
                                <span className="text-[9px] text-white/40">Legend:</span>
                                <span className="text-[9px] px-1.5 py-0.5 rounded bg-gray-800/40 text-gray-500">0</span>
                                <span className="text-[9px] px-1.5 py-0.5 rounded bg-red-900/60 text-red-300">1-2</span>
                                <span className="text-[9px] px-1.5 py-0.5 rounded bg-amber-900/50 text-amber-300">3-5</span>
                                <span className="text-[9px] px-1.5 py-0.5 rounded bg-emerald-900/50 text-emerald-300">6-10</span>
                                <span className="text-[9px] px-1.5 py-0.5 rounded bg-green-800/60 text-green-300">10+</span>
                            </div>
                        </div>
                    )}
                </div>
            )}

            <div className="flex justify-between items-center mb-2">
                <h2 className="text-2xl font-bold text-white">Inventory</h2>
                <div className="flex items-center gap-2">
                    {onBulkGenerateSKUs && (
                        <button
                            onClick={() => onBulkGenerateSKUs(inventoryList)}
                            className="text-xs bg-gray-800 text-lime-400 border border-lime-400/30 px-3 py-2 rounded-full font-bold hover:bg-gray-700 flex items-center gap-1"
                            title="Generate SKUs for all items without one"
                        >
                            <Tags className="w-3.5 h-3.5" /> Gen SKUs
                        </button>
                    )}
                    <button
                        onClick={handleBackfillPhysicalUnits}
                        disabled={isBackfilling}
                        className="text-xs bg-amber-950 text-amber-300 border border-amber-400/30 px-3 py-2 rounded-full font-bold hover:bg-amber-900 disabled:opacity-50 flex items-center gap-1"
                        title="Create missing physical labels for existing readymade stock"
                    >
                        <Tags className="w-3.5 h-3.5" /> {isBackfilling ? 'Backfilling...' : 'Backfill Labels'}
                    </button>
                    <button
                        onClick={() => setPrintLabelItems(inventoryList)}
                        className="text-xs bg-gray-800 text-emerald-400 border border-emerald-400/30 px-3 py-2 rounded-full font-bold hover:bg-gray-700 flex items-center gap-1"
                        title="Print barcode labels for all visible items"
                    >
                        <Printer className="w-3.5 h-3.5" /> Print All
                    </button>
                    {onAddClick && (
                        <button
                            onClick={onAddClick}
                            className="text-sm bg-lime-glow text-emerald-pine px-4 py-2 rounded-full font-bold shadow-lg hover:shadow-xl flex items-center gap-1"
                        >
                            <Plus className="w-4 h-4" /> Add Item
                        </button>
                    )}
                </div>
            </div>

            <div className="flex gap-2">
                <div className="relative flex-1">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-gray-400">
                        <Search className="w-5 h-5" />
                    </span>
                    <input
                        className="px-inv-search w-full pl-10 p-3 bg-white rounded-xl border-2 border-lime-glow shadow-sm text-sm text-gray-900 placeholder-gray-400"
                        placeholder="Search..."
                        value={searchTerm}
                        onChange={e => setSearchTerm(e.target.value)}
                    />
                </div>
                <select
                    className="text-xs bg-white border-2 border-lime-glow rounded-lg p-2 text-emerald-pine font-semibold outline-none shadow-sm"
                    value={sortKey}
                    onChange={e => setSortKey(e.target.value)}
                >
                    <option value="name">Name (A-Z)</option>
                    <option value="stock">Stock Level (High)</option>
                    <option value="potential">Potential (High)</option>
                </select>
            </div>

            <div className="flex space-x-2 overflow-x-auto no-scrollbar pb-2">
                {[
                    { key: 'all', label: 'All' },
                    { key: 'fabrics', label: 'Fabrics' },
                    { key: 'outfits', label: 'Outfits' },
                    { key: 'jewellery', label: '💍 Jewellery' },
                    { key: 'saree', label: '🥻 Saree' },
                    ...categories.filter(category => !['Outfit', 'Saree', 'Accessories'].includes(category)).map(category => ({ key: `category:${category}`, label: category })),
                    { key: 'finalized', label: '✅ Finalized' },
                    { key: 'linked', label: '🧵 Linked' },
                    { key: 'from_samples', label: '🧪 From Samples' },
                    { key: 'low', label: 'Low Stock' },
                    { key: 'unpriced', label: '🏷️ Missing selling price' },
                ].map(f => {
                    const count = f.key === 'low' ? lowStockItems.length : f.key === 'unpriced' ? inventoryItems.filter(i => !(parseFloat(String(i.selling_price || i.sellingPrice)) > 0)).length : 0
                    return (
                        <button
                            key={f.key}
                            onClick={() => setInventoryFilter(f.key)}
                            className={`px-chip-btn px-4 py-2 rounded-full text-xs font-bold whitespace-nowrap transition-all ${inventoryFilter === f.key ? 'px-chip-on' : 'px-chip'}`}
                        >
                            {f.label}{count > 0 ? ` (${count})` : ''}
                        </button>
                    )
                })}
            </div>

            {showLegacyReview && legacy.error && <p role="alert" className="text-sm text-red-300">{legacy.error} <button type="button" className="underline" onClick={legacy.retry}>Retry</button></p>}
            {inventoryItems.length === 0 && <div className="px-loading" role="status"><span className="px-spinner" />Loading inventory…</div>}
            {showLegacyReview && !legacy.items && !legacy.error && <p className="text-sm text-gray-300">Loading recovered products...</p>}
            {visibleLegacyItems.length > 0 && <p className="rounded-xl border border-amber-600/70 bg-amber-950/30 p-3 text-sm text-amber-100">Recovered products appear below with a Historical badge. Their saved quantities are not current stock counts; check physical inventory and possible duplicates before making changes.</p>}
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 gap-3 p-2">
                {visibleLegacyItems.slice(0, visibleCount).map(item => <LegacyInventoryCard key={`legacy-${item.id}`} item={item} />)}
                {inventoryList.slice(0, Math.max(0, visibleCount - Math.min(visibleLegacyItems.length, visibleCount))).map(item => {
                    const isFabric = item.type === 'fabric'

                    if (isFabric) {
                        const fabricLen = parseFloat(String(item.current_length || item.currentLength)) || 0
                        const isZero = fabricLen <= 0
                        const isLow = fabricLen > 0 && fabricLen <= (parseInt(String(item.reorder_point || item.reorderPoint)) || 5)
                        const needsOrder = fabricLen > 0 && fabricLen <= (parseInt(String(item.reorder_point || item.reorderPoint)) || 10)
                        const linkedOutfits = inventoryItems.filter(o => o.type === 'outfit' && (o.parent_fabric_id || o.parentFabricId) === item.id)
                        return (
                            <div
                                key={item.id}
                                className={`px-product-card relative aspect-[3/4] rounded-2xl overflow-hidden shadow-md bg-gray-200 cursor-pointer ${isZero ? 'ring-2 ring-orange-500' : needsOrder ? 'ring-2 ring-red-500' : linkedOutfits.length > 0 ? 'ring-2 ring-amber-400/60' : ''}`}
                                onClick={() => openItemDetail(item.id)}
                            >
                                <LazyImage itemId={item.id} alt={item.name ?? ''} />
                                <div className="px-on-image absolute bottom-0 w-full bg-gradient-to-t from-black/90 via-black/55 to-transparent p-2.5 pt-8">
                                    <h4 className="text-white font-bold text-xs lg:text-sm truncate">{item.name}</h4>
                                    <p className="text-[11px] text-gray-200 font-semibold">{(parseFloat(String(item.current_length || item.currentLength)) || 0).toFixed(1)} {item.unit}</p>
                                    {(item.vendorId || item.vendor_name || item.vendorName) && (() => {
                                        const liveVendor = (vendors as any[]).find((v: any) => v.id === item.vendorId)
                                        const displayName = liveVendor?.name || item.vendor_name || item.vendorName
                                        return displayName ? <p className="text-[9px] text-lime-300 mt-0.5 truncate">📦 {displayName}</p> : null
                                    })()}
                                    {linkedOutfits.length > 0 && (
                                        <div className="flex items-center gap-1 mt-1">
                                            {linkedOutfits.slice(0, 3).map(o => {
                                                const oImg = o.image_url || o.imageUrl
                                                return oImg ? (
                                                    <img loading="lazy" decoding="async" key={o.id} src={thumbUrl(oImg, 80)} onError={e => { const el = e.currentTarget; const original = imgUrl(oImg); if (el.src !== original) el.src = original }} className="w-5 h-5 rounded object-cover border border-white/30 flex-shrink-0" alt={o.name} />
                                                ) : (
                                                    <div key={o.id} className="w-5 h-5 rounded bg-amber-800 flex-shrink-0 flex items-center justify-center text-[8px] text-white font-bold">👗</div>
                                                )
                                            })}
                                            <span className="text-[9px] text-amber-200 truncate font-semibold">
                                                {linkedOutfits.length === 1 ? linkedOutfits[0].name : `${linkedOutfits.length} outfits`}
                                            </span>
                                        </div>
                                    )}
                                </div>
                                {isZero && (
                                    <div className="absolute top-2 right-2 bg-orange-500 text-white text-[9px] font-bold px-2 py-0.5 rounded-full ">
                                        Out of Stock
                                    </div>
                                )}
                                {!isZero && isLow && (
                                    <div className="absolute top-2 right-2 bg-red-500 text-white text-[9px] font-bold px-2 py-0.5 rounded-full ">
                                        Order Now
                                    </div>
                                )}
                                {!isZero && !isLow && needsOrder && (
                                    <div className="absolute top-2 right-2 bg-orange-500 text-white text-[9px] font-bold px-2 py-0.5 rounded-full">
                                        Order Soon
                                    </div>
                                )}
                                {linkedOutfits.length > 0 && !isZero && !isLow && !needsOrder && (
                                    <div className="absolute top-2 right-2 bg-amber-600/90 text-white text-[9px] font-bold px-2 py-0.5 rounded-full">
                                        👗 {linkedOutfits.length}
                                    </div>
                                )}
                            </div>
                        )
                    } else {
                        const bd = (item.stock_breakdown || item.stockBreakdown) as StockBreakdown
                        const totalReady = getOutfitTotal(bd)
                        const sold = getSoldCount(item)
                        const isZeroOutfit = totalReady <= 0
                        const reorderPt = parseInt(String(item.reorder_point || item.reorderPoint)) || 0
                        const needsProduction = reorderPt > 0 ? (totalReady > 0 && totalReady <= reorderPt) : (totalReady > 0 && totalReady < 30)
                        const parentId = item.parent_fabric_id || item.parentFabricId
                        const linkedFabric = parentId ? inventoryItems.find(f => f.id === parentId) : null
                        return (
                            <div
                                key={item.id}
                                className={`px-product-card relative aspect-[3/4] rounded-2xl overflow-hidden shadow-md bg-gray-200 cursor-pointer ${isZeroOutfit ? 'ring-2 ring-orange-500' : needsProduction ? 'ring-2 ring-amber-500' : linkedFabric ? 'ring-2 ring-indigo-400/60' : ''}`}
                                onClick={() => openItemDetail(item.id)}
                            >
                                <LazyImage itemId={item.id} alt={item.name ?? ''} />
                                <div className="px-on-image absolute bottom-0 w-full bg-gradient-to-t from-black/90 via-black/55 to-transparent p-2.5 pt-8">
                                    <h4 className="text-white font-bold text-xs lg:text-sm truncate">{item.onlineSkus?.[0]?.product_title || item.name}</h4>
                                    <p className="text-[10px] text-lime-200">{productCategory(item)}</p>
                                    {!!item.onlineSkus?.length && <p className="truncate font-mono text-[9px] text-lime-300" title={item.onlineSkus.map(variant => variant.sku).join(', ')}>{item.onlineSkus.map(variant => variant.sku).join(', ')}</p>}
                                    <p className="text-[11px] text-gray-300 font-bold">
                                        {totalReady} in stock <span className="opacity-60 font-normal">· {sold} sold</span>
                                    </p>
                                    {linkedFabric && (
                                        <div className="flex items-center gap-1.5 mt-1">
                                            {(linkedFabric.image_url || linkedFabric.imageUrl) ? (
                                                <img loading="lazy" decoding="async" src={thumbUrl(linkedFabric.image_url || linkedFabric.imageUrl, 80)} onError={e => { const el = e.currentTarget; const original = imgUrl(linkedFabric.image_url || linkedFabric.imageUrl); if (el.src !== original) el.src = original }} className="w-5 h-5 rounded object-cover border border-white/30 flex-shrink-0" alt={linkedFabric.name} />
                                            ) : (
                                                <div className="w-5 h-5 rounded bg-indigo-800 flex-shrink-0 flex items-center justify-center text-[8px] text-white font-bold">🧵</div>
                                            )}
                                            <span className="text-[9px] text-indigo-200 truncate font-semibold">{linkedFabric.name}</span>
                                        </div>
                                    )}
                                </div>
                                {(item.from_sample || item.fromSample) && (
                                    <div className="absolute top-2 left-2 bg-purple-600 text-white text-[9px] font-bold px-2 py-0.5 rounded-full">
                                        🧪 Sample
                                    </div>
                                )}
                                {isZeroOutfit && (
                                    <div className="absolute top-2 right-2 bg-orange-500 text-white text-[9px] font-bold px-2 py-0.5 rounded-full ">
                                        {totalReady > 0 ? 'Reserved' : 'Out of Stock'}
                                    </div>
                                )}
                                {!isZeroOutfit && needsProduction && (
                                    <div className={`absolute top-2 right-2 ${totalReady < 10 ? 'bg-red-500 ' : 'bg-amber-500'} text-white text-[9px] font-bold px-2 py-0.5 rounded-full`}>
                                        Send to Tailor
                                    </div>
                                )}
                                {!isZeroOutfit && !needsProduction && linkedFabric && (
                                    <div className="absolute top-2 right-2 bg-indigo-600/90 text-white text-[9px] font-bold px-2 py-0.5 rounded-full">
                                        🧵 Linked
                                    </div>
                                )}
                            </div>
                        )
                    }
                })}
            </div>

            {(visibleLegacyItems.length + inventoryList.length) > visibleCount && (
                <button type="button" onClick={() => setVisibleCount(count => count + 24)} className="px-load-more">
                    Load more products · showing {Math.min(visibleCount, visibleLegacyItems.length + inventoryList.length)} of {visibleLegacyItems.length + inventoryList.length}
                </button>
            )}

            {inventoryList.length === 0 && visibleLegacyItems.length === 0 && (
                <div className="text-center py-8 text-gray-500">
                    {searchTerm ? `No items match "${searchTerm}"` : 'No items in this category'}
                </div>
            )}

            {/* Inline Modals */}
            {viewItem && (
                <InventoryDetailModal
                    hideCosts={hideCosts}
                    item={viewItem}
                    soldCounts={soldCounts}
                    allOrders={allOrders}
                    vendors={vendors}
                    onClose={() => setViewItemId(null)}
                    onOpenEdit={() => { setEditItem(viewItem); setViewItemId(null) }}
                    onOpenHistory={() => setHistoryItemId(viewItem!.id)}
                    onDelete={handleDeleteViewItem}
                    onMoveToSamples={handleMoveToSamples}
                    onPrintLabels={() => { setPrintLabelItems([viewItem!]); setViewItemId(null) }}
                    onReprintPhysicalLabels={() => loadPhysicalLabels(viewItem!)}
                    onPieceRegistered={(label) => setPhysicalLabels([label])}
                    onViewImage={(url) => setImageModalUrl(url)}
                    onDataChanged={handleDataChanged}
                />
            )}
            <EditItemModal hideCosts={hideCosts} canCreateProductTypes={canCreateProductTypes} item={editItem} inventoryItems={inventoryItems} vendors={vendors} onClose={() => setEditItem(null)} onDataChanged={handleDataChanged} />
            <HistoryModal itemId={historyItemId} onClose={() => setHistoryItemId(null)} />
            <PrintLabelsModal items={printLabelItems} onClose={() => setPrintLabelItems(null)} onDataChanged={handleDataChanged} />
            {physicalLabels.length > 0 && <PhysicalLabelsModal labels={physicalLabels} onClose={() => setPhysicalLabels([])} />}
            {imageModalUrl && <ImageModal url={imageModalUrl} onClose={() => setImageModalUrl(null)} />}
        </div>
    )
}
