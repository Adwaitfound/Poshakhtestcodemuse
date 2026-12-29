'use client'
import React, { useMemo, useRef, useState, useEffect } from 'react'
import { Search, Plus, AlertTriangle, Printer, Camera } from 'lucide-react'
import { compressImage, SIZE_ORDER } from '@/lib/utils'
import { createUuid } from '@/lib/create-uuid'
import PrintLabelsModal from '../PrintLabelsModal'
import StockScanResult from '../StockScanResult'
import { supabase } from '@/lib/supabase'
import BarcodeScanner from '../BarcodeScanner'
import BarcodeScanListener from '../BarcodeScanListener'
import InvoicePicker, { InvoicePickerProvider } from '../InvoicePicker'
import ReadymadeBill from './ReadymadeBill'
import type { OfflineBill } from '@/lib/offline-bill'
import { colourStockEntries, colourStockTotals, matchesProductName, stockNameSuggestions, suggestedVariationName, stockBreakdownOf, variationQuantity, variationReceiptDefaults, type OfflineStockGroup, type VariationDraft } from '@/lib/offline-colour-stock'
import ColourGroupEditor from './ColourGroupEditor'
import CatalogueImage from './CatalogueImage'
import TailoringStock from './TailoringStock'
import ProductCategorySelect, { useProductCategories } from '../ProductCategorySelect'
import { categoryUsesSizes, productCategory, productCategoryOptions, stockReceiptSizes } from '@/lib/product-categories'
import PhysicalLabelsModal from '../PhysicalLabelsModal'
import { OldStockDiscount, useCheckoutHints } from './CheckoutStockHints'
import { oldStockBillDiscount } from '@/lib/stock-insights'

const F = 'w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400 placeholder-emerald-400'
const emptyFab: any = { name: '', notes: '', costPerMeter: '', stockMeters: '', itemType: 'Fabric', quantity: '', costPrice: '', sellingPrice: '', openingSizes: {}, customSize: '' }

const CATEGORY_ICONS: any = { Fabric: '🧵', Saree: '🥻', 'Blouse Piece': '👚', 'Kurta Set': '👗', Lehenga: '👘', Dupatta: '🧣', 'Suit Set': '👔', Accessories: '💍', Other: '📦' }
const getStockBreakdown = (f: any) => {
    const flat = stockBreakdownOf(f || {})
    const raw = Object.keys(flat).length ? flat : stockBreakdownOf(f?.data || {})
    if (raw && typeof raw === 'object') {
        const keys = Object.keys(raw)
        if (f?.itemType && f.itemType !== 'Fabric' && f.quantity != null && keys.length === 0) {
            return { quantity: Number(f.quantity) || 0 }
        }
        return raw
    }
    return {}
}
const getStockVal = (f: any) => {
    const breakdown = getStockBreakdown(f)
    if (breakdown && Object.keys(breakdown).length > 0) {
        return Object.values(breakdown).reduce((sum: number, val: any) => sum + (parseFloat(String(val)) || 0), 0)
    }
    return (f.itemType && f.itemType !== 'Fabric') ? (f.quantity || 0) : (f.stockMeters || 0)
}

const sellingPriceOf = (f: any) => parseFloat(f?.sellingPrice) || 0

export function latestStockFirst(a: { createdAt?: string; created_at?: string; name?: string; id?: string }, b: { createdAt?: string; created_at?: string; name?: string; id?: string }) {
    const addedAt = (item: typeof a) => {
        const timestamp = Date.parse(item.createdAt || item.created_at || '')
        return Number.isFinite(timestamp) ? timestamp : -Infinity
    }
    const first = addedAt(a)
    const second = addedAt(b)
    return (first === second ? 0 : first > second ? -1 : 1)
        || (a.name || '').localeCompare(b.name || '')
        || (a.id || '').localeCompare(b.id || '')
}

const g = (o: any, ...keys: string[]) => { for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k]; return undefined }

/** Generate a simple SKU for FC fabrics: FCF-{name code} */
function genFCFabricSKU(name: string) {
    const words = (name || '').toUpperCase().replace(/[^A-Z0-9\s]/g, '').split(/\s+/).filter(Boolean)
    const code = words.map((w: string) => w.slice(0, 3)).join('').slice(0, 8) || 'FAB'
    return `FCF-${code}`
}


// Fabric background gradients — cycle through to give visual variety
const FABRIC_GRADIENTS = [
    'from-emerald-900 to-indigo-950',
    'from-violet-900 to-emerald-950',
    'from-cyan-900 to-emerald-950',
    'from-emerald-900 to-emerald-950',
    'from-teal-900 to-emerald-950',
    'from-indigo-900 to-violet-950',
]

export default function FCFabrics(props: any) {
    return <InvoicePickerProvider><FCFabricsContent {...props} /></InvoicePickerProvider>
}

function FCFabricsContent({ fabrics, onlineOutfits = [], onlineFabrics = [], customers = [], onAdd, onUpdate, onDelete, onRefresh, storeId = 'fc', isAdmin = false, canManageStock = false, canViewCosts = isAdmin, hideMoney = false, showOnlineCatalogue = true, canManualDiscount = false, manualDiscountLimit = null }: any) {
    const canManage = isAdmin || canManageStock
    const categoryRegistry = useProductCategories()
    const itemCategories = productCategoryOptions([...fabrics.map((item: any) => item.itemType || 'Fabric'), ...onlineOutfits.map(productCategory)], categoryRegistry.names)
    const [viewBill, setViewBill] = useState<OfflineBill | null>(null)
    const [colourEditor, setColourEditor] = useState<{ groupId?: string; initialDraft?: VariationDraft } | null>(null)
    const [groupParents, setGroupParents] = useState<Record<string, OfflineStockGroup>>({})
    const [addChoice, setAddChoice] = useState(false)
    const [addGroupId, setAddGroupId] = useState('')
    const [groupError, setGroupError] = useState('')
    useEffect(() => {
        let active = true
        fetch(`/api/fc/stock-groups?storeId=${storeId}`, { credentials: 'include', cache: 'no-store' }).then(async response => {
            const result = await response.json()
            if (!response.ok) throw new Error(result.error || 'Could not load product groups')
            if (active) { setGroupParents(Object.fromEntries(result.groups.map((group: OfflineStockGroup) => [group.id, group]))); setGroupError('') }
        }).catch(error => { if (active) setGroupError(error instanceof Error ? error.message : 'Could not load product groups') })
        return () => { active = false }
    }, [storeId, fabrics])
    const saleIdRef = useRef<string | null>(null)
    const saleSizesRef = useRef<Record<string, string | null>>({})
    const [search, setSearch] = useState('')
    const [filter, setFilter] = useState('all')
    const [sharedKind, setSharedKind] = useState<'both' | 'outfits' | 'fabrics'>('both')
    const [sharedSort, setSharedSort] = useState<'name' | 'stock_low' | 'stock_high'>('name')
    const [categoryFilter, setCategoryFilter] = useState('all')
    const [sortKey, setSortKey] = useState('name')
    const [visibleCount, setVisibleCount] = useState(24)
    useEffect(() => { setVisibleCount(24) }, [search, filter, categoryFilter, sortKey, sharedKind, storeId])
    const [showForm, setShowForm] = useState(false)
    const [form, setForm] = useState(emptyFab)
    const [editId, setEditId] = useState<any>(null)
    const stockEditRef = useRef<{ expectedMetres: number; operationId: string; target?: number } | null>(null)
    const [viewFab, setViewFab] = useState<any>(null)
    const [zoomImage, setZoomImage] = useState<string | null>(null)
    const [adjustAmt, setAdjustAmt] = useState('')
    const [adjustSize, setAdjustSize] = useState('')
    const [adjustError, setAdjustError] = useState('')
    useEffect(() => { setAdjustSize('') }, [viewFab?.id])
    const colourAdjustmentRef = useRef<{ signature: string; id: string } | null>(null)
    const [missingImages, setMissingImages] = useState<Set<string>>(() => new Set())
    const imageMissing = (id: string) => setMissingImages(previous => previous.has(id) ? previous : new Set(previous).add(id))
    const [saving, setSaving] = useState(false)
    const [confirmDeleteId, setConfirmDeleteId] = useState('')
    const [printItem, setPrintItem] = useState<any>(null)
    const [printAll, setPrintAll] = useState(false)
    const [imgFile, setImgFile] = useState<any>(null)
    const [imgPreview, setImgPreview] = useState<any>(null)
    const [uploading, setUploading] = useState(false)
    const [draftError, setDraftError] = useState('')
    const fileInputRef = useRef(null)
    const galleryInputRef = useRef(null)
    const [scanCameraOpen, setScanCameraOpen] = useState(false)
    const [sellScanning, setSellScanning] = useState(false)
    const [scanUnit,setScanUnit] = useState<any>(null)
    const [sellFab, setSellFab] = useState<any>(null)
    // Refs let rapid consecutive scans see the bill they just updated before React re-renders.
    const sellFabRef = useRef<any>(null)
    const sellBarcodesRef = useRef<string[]>([])
    const [receiveFab, setReceiveFab] = useState<any>(null)
    const [openingLabels, setOpeningLabels] = useState<{ barcode: string; itemName: string; size?: string }[]>([])
    const [linkFab, setLinkFab] = useState<any>(null)
    const [selectMode, setSelectMode] = useState(false)
    const [selectedIds, setSelectedIds] = useState<string[]>([])
    const [selectedPrintOpen, setSelectedPrintOpen] = useState(false)
    const [bulkLinkOpen, setBulkLinkOpen] = useState(false)
    const [bulkTransferOpen, setBulkTransferOpen] = useState(false)
    const [formInvoice, setFormInvoice] = useState<{ id: string; code: string; vendorName: string } | null>(null)
    const [sellBarcodes, setSellBarcodes] = useState<string[]>([])
    useEffect(() => { sellFabRef.current = sellFab }, [sellFab])
    useEffect(() => { sellBarcodesRef.current = sellBarcodes }, [sellBarcodes])
    const [sellForm, setSellForm] = useState({ amount: '', price: '', customerName: '', paymentMode: 'Cash' })
    const [sellOldStock, setSellOldStock] = useState(false)
    const sellHints = useCheckoutHints(storeId, !!sellFab)
    // Recomputed from the current quantity so the discount never goes stale when metres or pieces change.
    const sellOffer = (fab: any, amount: number) => {
        const price = sellingPriceOf(fab)
        if (!sellHints || !fab || !(amount > 0) || !(price > 0)) return null
        const offer = oldStockBillDiscount([{ stockId: `fc_fab:${fab.id}`, name: fab.name, qty: amount, price }], sellHints.ageing, amount * price, manualDiscountLimit)
        return offer.amount > 0 ? offer : null
    }
    const [sellSaving, setSellSaving] = useState(false)
    const [sellError, setSellError] = useState('')
    const [sellSuccess, setSellSuccess] = useState(false)
    const [scanNotFound, setScanNotFound] = useState('')
    const [custSuggestions, setCustSuggestions] = useState<any[]>([])
    const [sellCustomerId, setSellCustomerId] = useState<any>(null)

    const set = (k: string, v: any) => setForm((p: any) => ({ ...p, [k]: v }))
    const nameSuggestions = stockNameSuggestions(form.name, form.itemType || 'Fabric', fabrics, Object.values(groupParents))
    const suggestGroup = async (productName: string, groupId?: string) => {
        setDraftError('')
        setUploading(true)
        try {
            const fabric = (form.itemType || 'Fabric') === 'Fabric'
            const rawAmount = String((fabric ? form.stockMeters : form.quantity) ?? '')
            const amount = Number(rawAmount)
            if (!Number.isFinite(amount) || amount < 0 || (fabric ? Math.round(amount * 1000) / 1000 !== amount : !Number.isSafeInteger(amount))) {
                throw new Error(fabric ? 'Enter valid opening metres with up to 3 decimal places' : 'Enter a whole number of opening pieces')
            }
            const photo = imgFile ? await compressImage(imgFile) : form.imageUrl
            const existing = fabrics.find((item: { name?: string; itemType?: string }) => (item.itemType || 'Fabric') === (form.itemType || 'Fabric') && matchesProductName(item.name || '', productName))
            setColourEditor({ groupId, initialDraft: {
                productName, itemType: form.itemType || 'Fabric',
                sellingPrice: form.sellingPrice || (!groupId && existing?.sellingPrice ? String(existing.sellingPrice) : ''),
                variationName: matchesProductName(form.name, productName) ? suggestedVariationName(form.name, productName) : '',
                ...(photo ? { imageUrl: photo } : {}),
                receipt: { quantity: rawAmount.trim() ? String(amount) : '',
                    invoiceId: formInvoice?.id || '', unitCost: isAdmin ? String((fabric ? form.costPerMeter : form.costPrice) || '') : '' },
            } })
            setShowForm(false)
        } catch (error) {
            setDraftError(error instanceof Error ? error.message : 'Could not prepare product variation')
        } finally { setUploading(false) }
    }

    const pickImage = (e: any) => {
        const file = e.target.files[0]
        if (!file) return
        setImgFile(file)
        setImgPreview(URL.createObjectURL(file))
    }

    const outOfStockItems = useMemo(() =>
        fabrics.filter((f: any) => getStockVal(f) <= 0), [fabrics])
    const [receivedIds, setReceivedIds] = useState<Set<string>>(new Set())
    useEffect(() => {
        let active = true
        setReceivedIds(new Set())
        fetch(`/api/inventory/incoming?store=${storeId}&received=1`, { credentials: 'include', cache: 'no-store' })
            .then(response => response.ok ? response.json() : { productIds: [] })
            .then(result => { if (active) setReceivedIds(new Set(result.productIds || [])) })
            .catch(() => {})
        return () => { active = false }
    }, [storeId, fabrics.length])
    const otherStoreName = storeId === 'br' ? 'FC' : 'BR'
    const isReceived = (f: any) => receivedIds.has(f.id) || (f.sourceFabricId && receivedIds.has(f.sourceFabricId))
    const hasInvoice = (f: any) => Boolean(f.invoiceId || f.invoiceCode)

    const fabricList = useMemo(() => {
        let list = [...fabrics]
        if (search) {
            const term = search.toLowerCase()
            list = list.filter((f: any) =>
                f.name?.toLowerCase().includes(term) ||
                f.notes?.toLowerCase().includes(term)
            )
        }
        if (categoryFilter !== 'all') list = list.filter((f: any) => (f.itemType || 'Fabric') === categoryFilter)
        if (filter === 'out') list = list.filter((f: any) => getStockVal(f) <= 0)
        if (filter === 'unpriced') list = list.filter((f: any) => sellingPriceOf(f) <= 0)
        if (filter === 'received') list = list.filter(isReceived)
        if (filter === 'noinvoice') list = list.filter((f: any) => !hasInvoice(f))
        list.sort((a: any, b: any) => {
            if (sortKey === 'latest') return latestStockFirst(a, b)
            if (sortKey === 'name') return (a.name || '').localeCompare(b.name || '')
            if (sortKey === 'stock') return (b.stockMeters || 0) - (a.stockMeters || 0)
            if (sortKey === 'value') return ((b.stockMeters || 0) * (b.costPerMeter || 0)) - ((a.stockMeters || 0) * (a.costPerMeter || 0))
            if (sortKey === 'type') {
                const ta = (a.itemType || 'Fabric').localeCompare(b.itemType || 'Fabric')
                return ta !== 0 ? ta : (a.name || '').localeCompare(b.name || '')
            }
            return 0
        })
        return list
    }, [fabrics, search, filter, categoryFilter, sortKey, receivedIds])

    const atStoreTotal = (item: any) => Object.values(item.atStore || {}).reduce((sum: number, value: any) => sum + (Number(value) || 0), 0)

    const handleSave = async () => {
        if (!form.name.trim()) { alert('Enter fabric name'); return }
        if (!(parseFloat(form.sellingPrice) > 0)) { alert((form.itemType || 'Fabric') === 'Fabric' ? 'Enter the selling price per metre' : 'Enter the selling price'); return }
        const sizedOpening = !editId && categoryUsesSizes(form.itemType || 'Fabric')
        const openingVariants: Record<string, number> = Object.fromEntries(Object.entries(form.openingSizes || {}).map(([size, count]) => [size, Number(count)]))
        if (sizedOpening && Object.values(openingVariants).some(count => !Number.isSafeInteger(count) || count < 0)) {
            alert('Enter a whole number of pieces, zero or more, for each size')
            return
        }
        const stockAmount = Number((form.itemType || 'Fabric') === 'Fabric' ? form.stockMeters : sizedOpening ? Object.values(openingVariants).reduce((sum, count) => sum + count, 0) : form.quantity)
        if (!Number.isFinite(stockAmount) || stockAmount < 0 || ((form.itemType || 'Fabric') === 'Fabric' ? Number(stockAmount.toFixed(3)) !== stockAmount : !Number.isInteger(stockAmount))) {
            alert((form.itemType || 'Fabric') === 'Fabric' ? 'Enter metres, zero or more, with up to 3 decimal places' : 'Enter a whole number of pieces, zero or more')
            return
        }
        setSaving(true)
        try {
            let imageUrl = form.imageUrl || null

            // Compress to base64 (same as online inventory — no Firebase Storage needed)
            if (imgFile) {
                setUploading(true)
                imageUrl = await compressImage(imgFile)
                setUploading(false)
            }

            const sku = form.sku || genFCFabricSKU(form.name)

            const isFabricType = (form.itemType || 'Fabric') === 'Fabric'
            const data: any = {
                name: form.name.trim(),
                notes: form.notes.trim(),
                itemType: form.itemType || 'Fabric',
                sku,
                ...(imageUrl ? { imageUrl } : {}),
                ...(!editId && isAdmin && formInvoice ? { invoiceId: formInvoice.id, invoiceCode: formInvoice.code, vendorName: formInvoice.vendorName } : {}),
                ...(isFabricType
                    ? { ...(isAdmin ? { costPerMeter: parseFloat(form.costPerMeter) || 0 } : {}), stockMeters: parseFloat(form.stockMeters) || 0, sellingPrice: parseFloat(form.sellingPrice) || 0 }
                    : { quantity: stockAmount, ...(sizedOpening ? {
                        stockBreakdown: Object.fromEntries(Object.keys(openingVariants).map(size => [size, 0])),
                        sizeBreakdown: Object.fromEntries(Object.keys(openingVariants).map(size => [size, 0])),
                    } : {}), ...(isAdmin ? { costPrice: parseFloat(form.costPrice) || 0 } : {}), sellingPrice: parseFloat(form.sellingPrice) || 0 }
                ),
            }
            if (editId) {
                const existing = fabrics.find((fabric: any) => fabric.id === editId)
                if (existing && String(existing.itemType || 'Fabric') !== String(data.itemType)) {
                    if (!canManage) throw new Error('Manager access required to change product type')
                    if (((existing.itemType || 'Fabric') === 'Fabric') !== isFabricType) {
                        throw new Error('Fabric metres and ready-made pieces cannot be interchanged. Choose another piece type, or create a separate item for a different stock unit.')
                    }
                }
                delete data.stockMeters
                delete data.quantity
                if (isFabricType && stockEditRef.current && stockAmount !== stockEditRef.current.expectedMetres) {
                    if (!canManage) throw new Error('Manager access required to correct stock')
                    const stockEdit = stockEditRef.current
                    if (stockEdit.target !== undefined && stockEdit.target !== stockAmount) stockEdit.operationId = createUuid()
                    stockEdit.target = stockAmount
                    const response = await fetch('/api/inventory/operations', {
                        method: 'POST', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'set_fabric_stock', operationId: stockEdit.operationId, productId: editId, locationType: storeId, expectedMetres: stockEdit.expectedMetres, metres: stockAmount }),
                    })
                    const result = await response.json()
                    if (!response.ok) throw new Error(result.error || 'Unable to update fabric metres')
                    stockEditRef.current = { expectedMetres: stockAmount, operationId: createUuid() }
                    onRefresh?.(true)
                }
                await onUpdate(editId, data)
                setViewFab(null)
                setEditId(null)
            } else {
                // Opening stock goes through the receipt flow so it gets a barcode/label and an invoice.
                const openingAmount = stockAmount
                const newId = await onAdd(openingAmount > 0 ? { ...data, ...(isFabricType ? { stockMeters: 0 } : { quantity: 0 }) } : data)
                if (openingAmount > 0) {
                    if (!newId) throw new Error('Item created but no id was returned')
                    setReceiveFab({ id: newId, name: data.name, itemType: data.itemType, quantity: String(openingAmount), fabric: isFabricType, variants: sizedOpening ? openingVariants : undefined, invoiceId: formInvoice?.id || '', unitCost: isAdmin ? String((isFabricType ? data.costPerMeter : data.costPrice) || '') : '' })
                }
            }
            setFormInvoice(null)
            setForm(emptyFab)
            setImgFile(null)
            setImgPreview(null)
            setShowForm(false)
        } catch (e: any) {
            console.error('Save failed:', e)
            alert('Failed to save: ' + (e?.message || e?.error || 'Unknown error'))
        } finally {
            setSaving(false)
            setUploading(false)
        }
    }

    const handleAdjust = async (fab: any, direction: string) => {
        const amt = parseFloat(adjustAmt)
        setAdjustError('')
        const isFabricType = (fab.itemType || 'Fabric') === 'Fabric'
        if ((fab.stockGroupId || !isFabricType) && (!Number.isFinite(amt) || amt <= 0 || (isFabricType ? Math.round(amt * 1000) / 1000 !== amt : !Number.isSafeInteger(amt)))) {
            setAdjustError(isFabricType ? 'Enter positive metres with up to 3 decimal places' : 'Enter a positive whole-piece quantity')
            return
        }
        if (!amt || amt <= 0) return
        if (direction === 'add') {
            // Stock in goes through the receipt flow so it gets a barcode/label and an invoice.
            const purchase = variationReceiptDefaults(fab, fab.stockGroupId ? groupParents[fab.stockGroupId] : undefined)
            setReceiveFab({ id: fab.id, name: fab.name, quantity: String(isFabricType ? amt : Math.round(amt)), fabric: isFabricType, sizes: Object.keys(getStockBreakdown(fab)), invoiceId: purchase.invoiceId, unitCost: isAdmin ? purchase.unitCost : '' })
            setAdjustAmt('')
            return
        }
        setSaving(true)
        try {
            if (isFabricType) {
                const currentStock = Number(fab.stockMeters) || 0
                const newStock = Math.max(0, currentStock + (direction === 'add' ? amt : -amt))
                if (fab.stockGroupId) {
                    if (amt > currentStock) throw new Error('Cannot remove more metres than this variation has in stock')
                    const payload = { action: 'set_fabric_stock', productId: fab.id, locationType: storeId, expectedMetres: currentStock, metres: Math.round(newStock * 1000) / 1000 }
                    const signature = JSON.stringify(payload)
                    if (colourAdjustmentRef.current?.signature !== signature) colourAdjustmentRef.current = { signature, id: createUuid() }
                    const response = await fetch('/api/inventory/operations', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ ...payload, operationId: colourAdjustmentRef.current.id }) })
                    const result = await response.json()
                    if (!response.ok) throw new Error(result.error || 'Could not adjust variation stock')
                    colourAdjustmentRef.current = null
                    await onRefresh?.(true)
                } else await onUpdate(fab.id, { stockMeters: newStock })
                setViewFab((prev: any) => prev ? { ...prev, stockMeters: newStock } : null)
            } else if (fab.stockGroupId || categoryUsesSizes(fab.itemType || '') || Object.keys(getStockBreakdown(fab)).some(size => size !== 'quantity')) {
                const breakdown = getStockBreakdown(fab)
                const sizes = Object.keys(breakdown).filter(size => Number(breakdown[size]) > 0)
                const size = adjustSize || (sizes.length === 1 ? sizes[0] : '')
                if (!size || !sizes.includes(size)) throw new Error('Choose the size to remove')
                const current = Number(breakdown[size])
                if (amt > current) throw new Error('Cannot remove more pieces than this size has in stock')
                const payload = { action: 'remove_variation_stock', productId: fab.id, locationType: storeId, size, expectedQuantity: current, quantity: amt }
                const signature = JSON.stringify(payload)
                if (colourAdjustmentRef.current?.signature !== signature) colourAdjustmentRef.current = { signature, id: createUuid() }
                const response = await fetch('/api/inventory/operations', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ ...payload, operationId: colourAdjustmentRef.current.id }) })
                const result = await response.json()
                if (!response.ok) throw new Error(result.error || 'Could not remove size stock')
                colourAdjustmentRef.current = null
                if (Number(result.stockBreakdown?.[size] ?? result.sizeBreakdown?.[size]) === 0) setAdjustSize('')
                setViewFab((previous: any) => previous ? { ...previous, ...result } : null)
                await onRefresh?.(true)
            } else {
                const newStock = Math.max(0, (parseInt(fab.quantity) || 0) + (direction === 'add' ? Math.round(amt) : -Math.round(amt)))
                await onUpdate(fab.id, { quantity: newStock })
                setViewFab((prev: any) => prev ? { ...prev, quantity: newStock } : null)
            }
            setAdjustAmt('')
        } catch (error) {
            setAdjustError(error instanceof Error ? error.message : 'Could not adjust stock')
        } finally {
            setSaving(false)
        }
    }

    const startEdit = (fab: any) => {
        stockEditRef.current = { expectedMetres: Number(fab.stockMeters) || 0, operationId: createUuid() }
        setForm({ name: fab.name, notes: fab.notes || '', itemType: fab.itemType || 'Fabric', costPerMeter: String(fab.costPerMeter || ''), stockMeters: String(fab.stockMeters || ''), quantity: String(fab.quantity || ''), costPrice: String(fab.costPrice || ''), sellingPrice: String(fab.sellingPrice || ''), imageUrl: fab.imageUrl || null, sku: fab.sku || '' })
        setImgFile(null)
        setImgPreview(fab.imageUrl && !missingImages.has(fab.id) ? fab.imageUrl : null)
        setEditId(fab.id)
        setShowForm(true)
    }

    const handleDelete = async (fab: any) => {
        if (confirmDeleteId !== fab.id) { setConfirmDeleteId(fab.id); return }
        setConfirmDeleteId('')
        setSaving(true)
        try {
            await onDelete(fab.id)
            setViewFab(null)
        } finally {
            setSaving(false)
        }
    }

    const openAdd = () => { setForm(emptyFab); setFormInvoice(null); setEditId(null); setImgFile(null); setImgPreview(null); setDraftError(''); setShowForm(true) }

    const openSellFor = (fab: any, barcode = '', unit?: any) => {
        const isFab = (fab.itemType || 'Fabric') === 'Fabric'
        const defaultPrice = sellingPriceOf(fab)
        setSellFab(fab)
        sellFabRef.current = fab
        sellBarcodesRef.current = barcode ? [barcode] : []
        saleSizesRef.current = barcode ? { [barcode]: unit?.size || null } : {}
        saleIdRef.current = null
        setSellBarcodes(barcode ? [barcode] : [])
        setSellForm({ amount: isFab ? String(Math.min(2.5, Number(unit?.current_quantity ?? fab.stockMeters) || 0)) : '1', price: defaultPrice > 0 ? String(defaultPrice) : '', customerName: '', paymentMode: 'Cash' })
        setSellError('')
        setSellSuccess(false)
        setSellOldStock(false)
        setSellCustomerId(null)
        setCustSuggestions([])
    }

    const handleScan = async (scannedText: string) => {
        const selling = sellScanning || !!sellFabRef.current
        const inCamera = scanCameraOpen
        if (!selling) setScanCameraOpen(false)
        try {
            const response = await fetch(`/api/barcode/lookup?barcode=${encodeURIComponent(scannedText)}&storeId=${storeId}`, { credentials: 'include', cache: 'no-store' })
            const result = await response.json()
            const unit = result.kind === 'physical_unit' ? result.unit : null
            if (selling) {
                if (!response.ok || !unit) throw new Error(result.error || 'Scan a registered physical label')
                if (unit.location_type !== storeId || !['available', 'back_room', 'on_rack'].includes(unit.status)) throw new Error(`${unit.item_name || 'This piece'} is not available for sale at this store`)
                const bill = sellFabRef.current
                if (!bill) {
                    const target = fabrics.find((f: any) => f.id === unit.product_id || f.sourceFabricId === unit.product_id)
                    if (!target) throw new Error('This label does not belong to a stock item at this store')
                    const expectsFabric = String(target.itemType || 'Fabric').toLowerCase() === 'fabric'
                    const isFabricUnit = ['fabric_roll', 'fabric_cut'].includes(unit.unit_type)
                    const isPieceUnit = ['outfit', 'accessory', 'other'].includes(unit.unit_type)
                    if (expectsFabric ? !isFabricUnit : !isPieceUnit) throw new Error(`${target.name} is categorized as ${target.itemType}, but this barcode is ${unit.unit_type}. Ask an administrator to reconcile the stock before selling.`)
                    openSellFor(target, unit.barcode, unit)
                    return
                }
                const sameItem = bill.id === unit.product_id || bill.sourceFabricId === unit.product_id
                const expectedUnitType = (bill.itemType || 'Fabric') === 'Fabric' ? ['fabric_roll', 'fabric_cut'] : ['outfit', 'accessory', 'other']
                if (!sameItem || !expectedUnitType.includes(unit.unit_type)) throw new Error(`${unit.item_name || 'This piece'} is a different item. Finish this bill first.`)
                if (sellBarcodesRef.current.includes(unit.barcode)) throw new Error('That piece is already in this bill')
                if (['fabric_roll', 'fabric_cut'].includes(unit.unit_type)) throw new Error('Finish the current fabric roll bill before scanning another roll')
                saleSizesRef.current[unit.barcode] = unit.size || null
                const next = [...sellBarcodesRef.current, unit.barcode]
                sellBarcodesRef.current = next
                setSellBarcodes(next)
                setSellError('')
                if (unit.unit_type !== 'fabric_roll' && unit.unit_type !== 'fabric_cut') setSellForm(previous => ({ ...previous, amount: String(next.length) }))
                return
            }
            if (!response.ok || !unit) throw new Error(result.error || 'Scan a registered physical unit')
            setScanUnit({unit,events:result.events || []})
        } catch (failure) {
            const message=(failure as Error).message || 'Barcode lookup failed'
            if (sellFabRef.current) setSellError(message)
            // The camera scanner shows thrown errors inline and keeps scanning.
            if (selling && inCamera) throw failure
            setScanNotFound(message)
            setTimeout(() => setScanNotFound(''), 3000)
        }
    }

    const handleFabricSale = async () => {
        if (!sellFab) return
        const isFab = (sellFab.itemType || 'Fabric') === 'Fabric'
        const amount = isFab ? parseFloat(sellForm.amount) : parseInt(sellForm.amount)
        const price = sellingPriceOf(sellFab)
        if (!(price > 0)) { setSellError('Set the selling price in Stock before selling this item'); return }
        const currentStock = getStockVal(sellFab)
        if (!sellBarcodes.length) { setSellError('Scan a registered stock barcode before billing'); return }
        if (!isFab && sellBarcodes.length !== amount) { setSellError('Scan one barcode for every piece in the bill'); return }
        if (!amount || amount <= 0) { setSellError(isFab ? 'Enter metres to sell' : 'Enter quantity to sell'); return }
        if (amount > currentStock) { setSellError(`Only ${isFab ? currentStock.toLocaleString('en-IN', { maximumFractionDigits: 3 }) + 'm' : currentStock + ' units'} in stock`); return }
        setSellSaving(true)
        setSellError('')
        try {
            if (!saleIdRef.current) saleIdRef.current = createUuid()
            const items = isFab
                ? [{ stockId: `fc_fab:${sellFab.id}`, qty: amount, barcodes: sellBarcodes, unitType: 'fabric_roll' }]
                : sellBarcodes.map(barcode => ({
                    stockId: `fc_fab:${sellFab.id}`, qty: 1, barcodes: [barcode], size: saleSizesRef.current[barcode] ?? null,
                }))
            const offer = sellOldStock && canManualDiscount ? sellOffer(sellFab, amount) : null
            const net = amount * price - (offer?.amount || 0)
            const response = await fetch('/api/fc/readymade', {
                method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    orderId: saleIdRef.current, storeId,
                    customerName: sellForm.customerName.trim() || 'Walk-in', phone: '',
                    items,
                    ...(offer ? { discountSelection: { manual: { kind: 'fixed', value: offer.amount, reason: offer.reason }, expectedTotal: net } } : {}),
                    totalAmount: net, paidAmount: net, paymentMode: sellForm.paymentMode,
                }),
            })
            const result = await response.json()
            if (!response.ok) throw new Error(result.error || 'Could not create store bill')
            await onRefresh?.(true)
            setViewBill(result.order)
            setSellFab(null)
            setSellBarcodes([])
            saleIdRef.current = null
            setSellForm({ amount: '', price: '', customerName: '', paymentMode: 'Cash' })
        } catch (e: any) {
            setSellError('Sale failed: ' + (e?.message || 'Unknown error'))
        } finally {
            setSellSaving(false)
        }
    }

    const categoryPills = (
        <div className="flex space-x-2 overflow-x-auto no-scrollbar pb-1">
            {[{ key: 'all', label: 'All', icon: '🏷️' }, ...itemCategories.map((c: string) => ({ key: c, label: c, icon: CATEGORY_ICONS[c] || '📦' })), { key: 'tailoring-stock', label: 'Tailoring stock', icon: '🪡' }].map((c: any) => {
                const localCount = c.key === 'all' ? fabrics.length : fabrics.filter((f: any) => (f.itemType || 'Fabric') === c.key).length
                const count = c.key === 'tailoring-stock' ? 0 : localCount
                return (
                    <button
                        key={c.key}
                        type="button"
                        aria-pressed={categoryFilter === c.key}
                        onClick={() => setCategoryFilter(c.key)}
                        className={`flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-bold whitespace-nowrap transition-all ${
                            categoryFilter === c.key
                                ? 'bg-violet-600 text-white shadow-lg ring-2 ring-violet-400/50'
                                : 'bg-emerald-900/40 text-lime-300 border border-emerald-700/40 hover:text-emerald-100'
                        }`}
                    >
                        <span>{c.icon}</span>
                        <span>{c.label}</span>
                        {count > 0 && <span className={`ml-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-black ${
                            categoryFilter === c.key ? 'bg-white/20 text-white' : 'bg-emerald-800/60 text-lime-200'
                        }`}>{count}</span>}
                    </button>
                )
            })}
        </div>
    )

    // A separate view never mounts stock actions or scanners for reference receipts.
    if (categoryFilter === 'tailoring-stock') return (
        <div className="space-y-4 fade-in">
            <h2 className="text-xl font-bold text-white sm:text-2xl">{storeId === 'fc' ? 'Poshakh FC Inventory' : 'Poshakh BR Inventory'}</h2>
            {categoryPills}
            <TailoringStock key={storeId} storeId={storeId} />
        </div>
    )

    return (
        <div className="space-y-4 fade-in">
            {categoryRegistry.error && <p role="alert" className="text-xs text-red-300">{categoryRegistry.error}</p>}
            {viewBill && <ReadymadeBill order={viewBill} onClose={() => setViewBill(null)} />}

            {outOfStockItems.length > 0 && (
                <div className="bg-gradient-to-r from-red-900/80 to-amber-900/60 border-2 border-red-500/60 rounded-2xl p-3 sm:p-4 shadow-lg">
                    <div className="flex items-center gap-2 mb-2">
                        <AlertTriangle className="w-5 h-5 text-red-300 animate-pulse flex-shrink-0" />
                        <h3 className="text-sm font-bold text-red-200">
                            {outOfStockItems.length} out of stock
                        </h3>
                        <button
                            onClick={() => setFilter('out')}
                            className="ml-auto text-[10px] font-bold px-3 py-1 rounded-full bg-red-500/30 text-red-200 border border-red-400/40 hover:bg-red-500/50 transition"
                        >
                            View All
                        </button>
                    </div>
                    <div className="flex gap-2 overflow-x-auto no-scrollbar pb-1">
                        {outOfStockItems.slice(0, 6).map((fab: any) => {
                            return (
                                <div
                                    key={fab.id}
                                    onClick={() => { setViewFab(fab); setAdjustAmt('') }}
                                    className="flex-shrink-0 px-3 py-2 rounded-xl border cursor-pointer hover:scale-105 transition-transform bg-red-950/80 border-red-500/60"
                                >
                                    <p className="text-[10px] font-bold text-white truncate max-w-[100px]">{fab.name}</p>
                                    <p className="text-xs font-black text-red-300">
                                        OUT
                                    </p>
                                </div>
                            )
                        })}
                        {outOfStockItems.length > 6 && (
                            <div className="flex-shrink-0 px-3 py-2 rounded-xl bg-gray-800/50 border border-gray-600/40 flex items-center">
                                <p className="text-[10px] font-bold text-gray-300">+{outOfStockItems.length - 6} more</p>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* ── Header ── */}
                <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                    <h2 className="text-xl font-bold text-white sm:text-2xl">{storeId === 'fc' ? 'Poshakh FC Inventory' : 'Poshakh BR Inventory'}</h2>
                <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                    {canManage && <button type="button" onClick={() => setColourEditor({})} className="min-h-11 rounded-lg bg-violet-700 px-3 py-2 text-sm font-bold text-white">Group existing items</button>}
                    <button
                        type="button"
                        aria-pressed={selectMode}
                        onClick={() => { setSelectMode(!selectMode); setSelectedIds([]) }}
                        className={`min-h-11 text-sm px-3 py-2 rounded-lg font-bold transition ${selectMode ? 'bg-amber-400 text-black' : 'bg-amber-900/60 text-amber-100 hover:bg-amber-800'}`}
                    >
                        {selectMode ? 'Cancel select' : `☑️ Select (print / send${isAdmin ? ' / link invoice' : ''})`}
                    </button>
                    <button
                        onClick={() => setPrintAll(true)}
                        className="min-h-11 text-sm bg-purple-700 text-white px-3 py-2 rounded-lg font-bold hover:bg-purple-600 flex items-center justify-center gap-2 transition"
                    >
                        <Printer className="w-4 h-4" /> Print All
                    </button>
                    <button
                        onClick={() => { setSellScanning(true); setScanCameraOpen(true) }}
                        className="min-h-11 text-sm bg-emerald-600 text-white px-3 py-2 rounded-lg font-bold hover:bg-emerald-500 flex items-center justify-center gap-2 transition"
                    >
                        <Camera className="w-4 h-4" /> Sell
                    </button>
                    <button
                        onClick={() => canManage ? setAddChoice(true) : openAdd()}
                        className="min-h-11 text-sm bg-lime-400 text-emerald-950 px-3 py-2 rounded-lg font-bold hover:bg-lime-300 flex items-center justify-center gap-2 transition"
                    >
                        <Plus className="w-4 h-4" /> Add Item
                    </button>
                </div>
                {groupError && <p role="alert" className="text-sm text-red-200">{groupError}</p>}
                {addChoice && <div className="fixed inset-0 z-[60] flex items-center justify-center bg-black/80 p-3"><section role="dialog" aria-modal="true" aria-label="Add inventory item" className="w-full max-w-lg space-y-3 rounded-2xl border border-emerald-700 bg-emerald-950 p-4">
                    <h3 className="text-lg font-bold">Add Item</h3>
                    <button type="button" onClick={() => { setAddChoice(false); openAdd() }} className="block w-full rounded-lg bg-emerald-700 p-3 text-left">Standalone item - without variations</button>
                    <button type="button" onClick={() => { setAddChoice(false); setColourEditor({}) }} className="block w-full rounded-lg bg-violet-700 p-3 text-left">New product group - add variations</button>
                    <label className="block text-sm">Variation in existing group<select aria-label="Existing product group" value={addGroupId} onChange={event => setAddGroupId(event.target.value)} className={F}><option value="">Choose product group...</option>{Object.values(groupParents).sort((a, b) => a.name.localeCompare(b.name)).map(group => <option key={group.id} value={group.id}>{group.name} ({group.item_type || 'Fabric'})</option>)}</select></label>
                    {groupError && <p role="alert" className="text-sm text-red-200">{groupError}</p>}
                    <button type="button" disabled={!addGroupId || !!groupError} onClick={() => { setAddChoice(false); setColourEditor({ groupId: addGroupId }) }} className="rounded-lg bg-violet-700 px-3 py-2 disabled:opacity-40">Add variation to selected group</button>
                    <button type="button" onClick={() => setAddChoice(false)} className="ml-2 rounded-lg border border-emerald-700 px-3 py-2">Cancel</button>
                </section></div>}
                {colourEditor && <ColourGroupEditor canCreateTypes={canManage} canManagePurchase={isAdmin} storeId={storeId} groupId={colourEditor.groupId} initialDraft={colourEditor.initialDraft} fabrics={fabrics} onClose={saved => {
                    if (colourEditor.initialDraft) {
                        if (saved) { setForm(emptyFab); setImgFile(null); setImgPreview(null); setFormInvoice(null) }
                        else setShowForm(true)
                    }
                    setColourEditor(null)
                }} onSaved={async labels => {
                    if (labels?.length) setOpeningLabels(labels.map(label => ({ barcode: label.barcode, itemName: label.item_name, size: label.size || undefined })))
                    try { await onRefresh?.(true) } catch { setGroupError('Group saved, but stock could not be refreshed. Refresh the page to see the latest quantities.') }
                }} onReceive={(item, receipt) => {
                    const existing = fabrics.find((row: { id: string }) => row.id === item.id)
                    setReceiveFab({ id: item.id, name: item.name, fabric: item.itemType === 'Fabric', quantity: receipt?.quantity || (item.itemType === 'Fabric' ? '2.5' : '1'),
                        sizes: Object.keys(getStockBreakdown(existing || item)), invoiceId: receipt?.invoiceId || existing?.invoiceId || '', unitCost: receipt?.unitCost || '' })
                }} />}
            </div>

            {/* ── Search + Sort ── */}
            <div className="flex min-w-0 flex-col gap-2 sm:flex-row">
                <div className="relative min-w-0 flex-1">
                    <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-emerald-300 pointer-events-none">
                        <Search className="w-5 h-5" />
                    </span>
                    <input
                        className="w-full pl-10 p-3 bg-emerald-950/60 rounded-xl border-2 border-emerald-700/50 shadow-sm text-sm text-white placeholder-emerald-400 focus:outline-none focus:border-lime-400 transition"
                        placeholder="Search stock..."
                        value={search}
                        onChange={e => setSearch(e.target.value)}
                    />
                </div>
                <select
                    aria-label="Sort stock"
                    className="min-w-0 min-h-11 text-xs bg-emerald-950/60 border-2 border-emerald-700/50 rounded-xl p-2 text-lime-200 font-semibold outline-none shadow-sm focus:border-lime-400"
                    value={sortKey}
                    onChange={e => setSortKey(e.target.value)}
                >
                    <option value="name">Name (A–Z)</option>
                    <option value="latest">Latest added</option>
                    <option value="type">Item Type</option>
                    <option value="stock">Stock (High)</option>
                    <option value="value">Value (High)</option>
                </select>
            </div>

            {/* ── Category Pills ── */}
            {categoryPills}
            {/* ── Stock Filter Pills ── */}
            <div className="flex space-x-2 overflow-x-auto no-scrollbar pb-2">
                {[
                    { key: 'all', label: 'All Stock' },
                    { key: 'out', label: '❌ Out of Stock', count: outOfStockItems.length },
                    { key: 'unpriced', label: '🏷️ Missing selling price', count: fabrics.filter((f: any) => sellingPriceOf(f) <= 0).length },
                    { key: 'received', label: `📦 Received from ${otherStoreName}`, count: fabrics.filter(isReceived).length },
                    ...(isAdmin ? [{ key: 'noinvoice', label: '🧾 No invoice', count: fabrics.filter((f: any) => !hasInvoice(f)).length }] : []),
                    ...(showOnlineCatalogue ? [{ key: 'shared', label: '🌐 Online catalogue', count: onlineOutfits.length + onlineFabrics.length }] : []),
                ].map((f: any) => (
                    <button
                        key={f.key}
                        onClick={() => setFilter(f.key)}
                        className={`px-3 py-1 rounded-full text-xs font-semibold whitespace-nowrap transition-all ${
                            filter === f.key
                                ? 'bg-lime-400 text-white shadow-lg'
                                : 'bg-emerald-900/40 text-lime-300 border border-emerald-700/40 hover:text-emerald-100'
                        }`}
                    >
                        {f.label}{f.count > 0 ? ` (${f.count})` : ''}
                    </button>
                ))}
            </div>

            {/* ── Inventory Value Summary ── */}
            {!hideMoney && fabrics.length > 0 && (() => {
                const totalPurchase = fabrics.reduce((sum: number, f: any) => {
                    const isFab = (f.itemType || 'Fabric') === 'Fabric'
                    return sum + (isFab
                        ? (parseFloat(f.stockMeters) || 0) * (parseFloat(f.costPerMeter) || 0)
                        : (parseInt(f.quantity) || 0) * (parseFloat(f.costPrice) || 0))
                }, 0)
                const totalSelling = fabrics.reduce((sum: number, f: any) => sum + Math.max(0, getStockVal(f)) * sellingPriceOf(f), 0)
                const unpricedCount = fabrics.filter((f: any) => sellingPriceOf(f) <= 0 && getStockVal(f) > 0).length
                const fmt = (n: number) => n >= 100000 ? `₹${(n / 100000).toFixed(2)}L` : n >= 1000 ? `₹${(n / 1000).toFixed(1)}k` : `₹${Math.round(n)}`
                return (
                    <div className={`grid gap-3 ${canViewCosts ? 'grid-cols-2' : 'grid-cols-1'}`}>
                        {canViewCosts && <div className="bg-emerald-950/60 border border-emerald-700/40 rounded-2xl p-4">
                            <p className="text-[10px] uppercase font-bold text-lime-300 tracking-wider mb-1">Total Purchase Cost</p>
                            <p className="text-2xl font-extrabold text-white">{fmt(totalPurchase)}</p>
                            <p className="text-[10px] text-emerald-300 mt-1">capital invested in stock</p>
                        </div>}
                        <div className="bg-emerald-950/60 border border-emerald-600/40 rounded-2xl p-4">
                            <p className="text-[10px] uppercase font-bold text-emerald-400 tracking-wider mb-1">Selling Value</p>
                            <p className="text-2xl font-extrabold text-emerald-300">{fmt(totalSelling)}</p>
                            <p className="text-[10px] text-emerald-300 mt-1">{unpricedCount > 0 ? `${unpricedCount} in-stock items have no selling price` : 'at selling prices'}</p>
                        </div>
                    </div>
                )
            })()}

            {/* ── Grid ── */}
            {showOnlineCatalogue && filter === 'shared' ? (() => {
                const term = search.trim().toLowerCase()
                const matches = (item: any) => !term || String(item.name || '').toLowerCase().includes(term) || String(item.sku || '').toLowerCase().includes(term)
                const outfitQty = (item: any) => Object.values(item.stockBreakdown || {}).reduce((sum: number, value: any) => sum + (Number(value) > 0 ? Number(value) : 0), 0)
                const bySort = (qty: (item: any) => number) => (a: any, b: any) =>
                    sharedSort === 'stock_low' ? qty(a) - qty(b) || String(a.name || '').localeCompare(String(b.name || ''))
                    : sharedSort === 'stock_high' ? qty(b) - qty(a) || String(a.name || '').localeCompare(String(b.name || ''))
                    : String(a.name || '').localeCompare(String(b.name || ''))
                const sharedList = sharedKind === 'fabrics' ? [] : onlineOutfits.filter(matches).sort(bySort(outfitQty))
                const fabricShared = sharedKind === 'outfits' ? [] : onlineFabrics.filter(matches).sort(bySort((item: any) => Number(item.currentLength) || 0))
                const kindPills = (
                    <div role="group" aria-label="Shared stock type" className="flex flex-wrap items-center gap-2 px-2">
                        <select aria-label="Sort shared stock" value={sharedSort} onChange={event => setSharedSort(event.target.value as 'name' | 'stock_low' | 'stock_high')} className="order-last rounded-full border border-sky-700/50 bg-sky-950/40 px-3 py-1 text-xs font-semibold text-sky-200">
                            <option value="name">Sort: Name A–Z</option>
                            <option value="stock_low">Sort: Stock low → high</option>
                            <option value="stock_high">Sort: Stock high → low</option>
                        </select>
                        {([['both', `Both (${onlineOutfits.length + onlineFabrics.length})`], ['outfits', `👗 Outfits (${onlineOutfits.length})`], ['fabrics', `🧵 Fabrics (${onlineFabrics.length})`]] as const).map(([kind, label]) => (
                            <button key={kind} type="button" aria-pressed={sharedKind === kind} onClick={() => setSharedKind(kind)} className={`rounded-full px-3 py-1 text-xs font-semibold whitespace-nowrap ${sharedKind === kind ? 'bg-sky-500 text-white' : 'border border-sky-700/50 bg-sky-950/40 text-sky-200'}`}>{label}</button>
                        ))}
                    </div>
                )
                if (sharedList.length === 0 && fabricShared.length === 0) return (
                    <div className="space-y-2">{kindPills}
                    <div className="text-center py-16 text-emerald-400">
                        <p className="text-sm font-medium">{search ? `No shared items match "${search}"` : 'No shared Online inventory'}</p>
                    </div></div>
                )
                return (
                    <div className="space-y-2">
                        {kindPills}
                        <p className="px-2 text-[11px] text-emerald-300">Read-only Online stock. Send to this store, then confirm receipt in Receive stock before selling from physical inventory.</p>
                        {fabricShared.length > 0 && (
                            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 p-2">
                                {fabricShared.slice(0, visibleCount).map((fabric: any) => (
                                    <div key={fabric.id} className="px-stock-card overflow-hidden rounded-2xl border shadow-md">
                                        <div className="relative aspect-[3/4] bg-emerald-900/40">
                                            <CatalogueImage loading="lazy" decoding="async" src={fabric.imageUrl} signedSrc={fabric.signedImageUrl} className="absolute inset-0 h-full w-full object-cover" alt={fabric.name} onError={event => { event.currentTarget.style.display = 'none' }} />
                                            <span className="absolute left-2 top-2 rounded-full bg-emerald-700 px-2 py-0.5 text-[9px] font-bold text-white">Fabric</span>
                                        </div>
                                        <div className="p-2.5">
                                            <h4 className="truncate text-xs font-bold text-white lg:text-sm">{fabric.name}</h4>
                                            <p className="mt-0.5 text-[11px] font-bold text-lime-200">{Number(fabric.currentLength || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 })} {fabric.unit || 'm'}</p>
                                            {(fabric.sellingPrice || (isAdmin && (fabric.costPerMeter || fabric.vendorName))) && <p className="mt-0.5 truncate text-[9px] text-emerald-300">{[fabric.sellingPrice ? `₹${Number(fabric.sellingPrice).toLocaleString('en-IN')}/m` : '', isAdmin && fabric.costPerMeter ? `cost ₹${Number(fabric.costPerMeter).toLocaleString('en-IN')}/m` : '', isAdmin ? fabric.vendorName : ''].filter(Boolean).join(' · ')}</p>}
                                        </div>
                                    </div>
                                ))}
                            </div>
                        )}
                        <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 p-2">
                            {sharedList.slice(0, Math.max(0, visibleCount - Math.min(fabricShared.length, visibleCount))).map((item: any) => {
                                const sizes = Object.entries(item.stockBreakdown || {}).filter(([, value]) => Number(value) > 0)
                                const total = sizes.reduce((sum: number, [, value]) => sum + (Number(value) || 0), 0)
                                return (
                                    <div key={item.id} className="px-stock-card overflow-hidden rounded-2xl border shadow-md">
                                        <div className="relative aspect-[3/4] bg-emerald-900/40">
                                            {item.imageUrl ? (
                                                <CatalogueImage loading="lazy" decoding="async" src={item.imageUrl} signedSrc={item.signedImageUrl} className="absolute inset-0 h-full w-full object-cover" alt={item.name} />
                                            ) : (
                                                <span className="absolute inset-0 flex items-center justify-center text-5xl opacity-20 select-none">👗</span>
                                            )}
                                        </div>
                                        <div className="p-2.5">
                                            <h4 className="truncate text-xs font-bold text-white lg:text-sm">{item.name}</h4>
                                            <p className="text-[10px] text-emerald-200">{productCategory(item)}</p>
                                            <p className="mt-0.5 text-[11px] font-bold text-lime-200">Qty: {total}{atStoreTotal(item) > 0 ? ` · ${atStoreTotal(item)} here` : ''}</p>
                                            {sizes.length > 0 && (
                                                <p className="mt-0.5 truncate text-[9px] text-emerald-300">{sizes.map(([size, value]) => `${size}: ${value}`).join(' · ')}</p>
                                            )}
                                        </div>
                                    </div>
                                )
                            })}
                        </div>
                    </div>
                )
            })() : fabricList.length === 0 ? (
                <div className="text-center py-16 text-emerald-400">
                    <p className="text-4xl mb-3">🧵</p>
                    <p className="text-sm font-medium">
                        {search ? `No fabrics match "${search}"` : 'No fabrics in this category'}
                    </p>
                    {!search && filter === 'all' && (
                        <p className="text-xs mt-1">Add fabrics you keep in stock for custom orders.</p>
                    )}
                </div>
            ) : (
                <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 gap-3 p-2">
                    {colourStockEntries(fabricList).slice(0, visibleCount).map((entry, idx: number) => {
                        if (entry.kind === 'group') {
                            const allColours = fabrics.filter((item: { stockGroupId?: string }) => item.stockGroupId === entry.id)
                            const totals = colourStockTotals(allColours)
                            const fabricGroup = (allColours[0]?.itemType || 'Fabric') === 'Fabric'
                            const parent = groupParents[entry.id]
                            return <div key={entry.id} className="col-span-2 sm:col-span-3 md:col-span-4 lg:col-span-5">
                                {selectMode && <button type="button" aria-pressed={entry.items.every(item => selectedIds.includes(item.id))} onClick={() => {
                                    const ids = entry.items.map(item => item.id)
                                    setSelectedIds(previous => ids.every(id => previous.includes(id)) ? previous.filter(id => !ids.includes(id)) : Array.from(new Set([...previous, ...ids])))
                                }} className="mb-2 min-h-11 rounded-lg border border-amber-400 px-3 py-2 text-sm font-bold text-amber-200">{entry.items.every(item => selectedIds.includes(item.id)) ? 'Deselect' : 'Select'} {entry.name} ({entry.items.length} shown)</button>}
                                <details className="rounded-2xl border border-emerald-600 bg-emerald-950/70 p-3">
                                <summary className="flex cursor-pointer items-center gap-3">
                                    {(parent?.image_url || entry.items[0]?.imageUrl) && <CatalogueImage loading="lazy" decoding="async" src={parent?.image_url || entry.items[0]?.imageUrl} signedSrc={!parent?.image_url ? entry.items[0]?.signedImageUrl : undefined} alt={entry.name} className="h-16 w-16 rounded-xl object-cover" />}
                                    <div className="min-w-0 flex-1"><h3 className="font-bold text-white">{entry.name}</h3><p className="text-xs text-lime-200">{totals.colours} variations · {fabricGroup ? `${totals.metres} m · ${totals.pieces} full 2.5-metre pieces` : `${totals.pieces} pieces / sets`}</p><p className="text-xs text-emerald-200">{totals.price === null ? 'Prices vary by variation' : `₹${totals.price.toLocaleString('en-IN')} / ${fabricGroup ? '2.5 m' : 'piece or set'}`}{entry.items.length !== allColours.length ? ` · ${entry.items.length} matching variations` : ''}</p></div><span className="text-xs text-lime-200">View variations</span>
                                </summary>
                                {parent?.notes && <p className="mt-2 text-sm text-emerald-200">{parent.notes}</p>}
                                {!selectMode && <button type="button" onClick={() => { setSelectMode(true); setSelectedIds([]) }} className="my-3 mr-2 min-h-11 rounded-lg border border-amber-400 px-3 py-2 text-sm font-bold text-amber-200">Select products to print</button>}
                                {!selectMode && canManage && <button type="button" onClick={() => setColourEditor({ groupId: entry.id })} className="my-3 rounded-lg bg-violet-700 px-3 py-2 text-sm font-bold">Manage variations / add variation</button>}
                                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">{entry.items.map(item => <button key={item.id} type="button" aria-pressed={selectMode ? selectedIds.includes(item.id) : undefined} onClick={() => {
                                    if (selectMode) { setSelectedIds(previous => previous.includes(item.id) ? previous.filter(id => id !== item.id) : [...previous, item.id]); return }
                                    setViewFab(item); setAdjustAmt(''); setAdjustError('')
                                }} className={`rounded-xl border bg-emerald-900/50 p-3 text-left ${selectMode && selectedIds.includes(item.id) ? 'border-amber-400 ring-2 ring-amber-400' : 'border-emerald-700'}`}>
                                    {item.imageUrl && <CatalogueImage loading="lazy" decoding="async" src={item.imageUrl} signedSrc={item.signedImageUrl} alt={item.colourName || item.name} className="mb-2 h-24 w-full rounded-lg object-cover" />}
                                    <p className="font-bold">{selectMode && selectedIds.includes(item.id) ? '✓ ' : ''}{item.colourName}</p><p className="text-xs text-lime-200">{fabricGroup ? `${Number(item.stockMeters || 0)} m · ${Math.floor(Math.round(Number(item.stockMeters || 0) * 1000) / 2500)} full pieces` : `${variationQuantity(item)} pieces / sets`}</p>
                                    {!fabricGroup && Object.keys(getStockBreakdown(item)).length > 0 && <p className="text-xs text-emerald-200">{Object.entries(getStockBreakdown(item)).map(([size, quantity]) => `${size === 'quantity' ? 'One size' : size}: ${quantity}`).join(' · ')}</p>}
                                    <p className="text-xs text-emerald-200">₹{(Number(item.sellingPrice || 0) * (fabricGroup ? 2.5 : 1)).toLocaleString('en-IN', { maximumFractionDigits: 2 })} / {fabricGroup ? '2.5 m' : 'piece or set'}</p>
                                </button>)}</div>
                            </details></div>
                        }
                        const fab: any = entry.item
                        const isFabricType = (fab.itemType || 'Fabric') === 'Fabric'
                        const stockTypeWarning = isFabricType ? Number(fab.quantity) > 0 : Number(fab.stockMeters) > 0
                        const stockVal = getStockVal(fab)
                        const isOut = stockVal <= 0
                        const grad = FABRIC_GRADIENTS[idx % FABRIC_GRADIENTS.length]
                        return (
                            <div
                                key={fab.id}
                                onClick={() => {
                                    if (selectMode) { setSelectedIds(previous => previous.includes(fab.id) ? previous.filter(id => id !== fab.id) : [...previous, fab.id]); return }
                                    setViewFab(fab); setAdjustAmt(''); setAdjustError('')
                                }}
                                role={selectMode ? 'checkbox' : undefined}
                                aria-checked={selectMode ? selectedIds.includes(fab.id) : undefined}
                                className={`px-product-card relative aspect-[3/4] rounded-2xl overflow-hidden shadow-md cursor-pointer ${
                                    selectMode && selectedIds.includes(fab.id) ? 'ring-4 ring-amber-400'
                                    : isOut ? 'ring-2 ring-orange-500'
                                    : ''
                                }`}
                            >
                                {selectMode && <button type="button" aria-label={`Select ${fab.name} for transfer`} aria-pressed={selectedIds.includes(fab.id)} title="Tick to select this item" onClick={event => { event.stopPropagation(); setSelectedIds(previous => previous.includes(fab.id) ? previous.filter(id => id !== fab.id) : [...previous, fab.id]) }} className={`absolute right-2 top-2 z-20 flex h-10 w-10 items-center justify-center rounded-lg border-2 text-lg font-black shadow-lg ${selectedIds.includes(fab.id) ? 'border-amber-300 bg-amber-400 text-black' : 'border-white bg-black/75 text-white'}`}>{selectedIds.includes(fab.id) ? '✓' : ''}</button>}
                                {/* Background: real photo if available, else gradient */}
                                {fab.imageUrl && !missingImages.has(fab.id) ? (
                                    <CatalogueImage loading="lazy" decoding="async" src={fab.imageUrl} signedSrc={fab.signedImageUrl} className="absolute inset-0 w-full h-full object-cover" alt={fab.name} onError={() => imageMissing(fab.id)} />
                                ) : (
                                    <>
                                        <div className={`absolute inset-0 bg-gradient-to-br ${grad}`} />
                                        <div className="absolute inset-0 opacity-10"
                                            style={{ backgroundImage: 'repeating-linear-gradient(45deg, currentColor 0, currentColor 1px, transparent 0, transparent 50%)', backgroundSize: '8px 8px' }}
                                        />
                                        <div className="absolute inset-0 flex items-center justify-center">
                                            <span className="text-6xl opacity-20 select-none">{CATEGORY_ICONS[fab.itemType] || '🧵'}</span>
                                        </div>
                                    </>
                                )}
                                {/* Bottom overlay */}
                                <div className="px-on-image absolute bottom-0 w-full bg-gradient-to-t from-black/90 via-black/60 to-transparent p-2.5 pt-8">
                                    {fab.itemType && fab.itemType !== 'Fabric' && (
                                        <span className="inline-block text-[9px] font-bold px-1.5 py-0.5 rounded-md bg-purple-900/60 text-purple-300 border border-purple-700/40 mb-1">{fab.itemType}</span>
                                    )}
                                    <h4 className="text-white font-bold text-xs lg:text-sm truncate">{fab.name}</h4>
                                    <p className={`text-[11px] font-bold mt-0.5 ${isOut ? 'text-orange-300' : 'text-lime-200'}`}>
                                        {isOut ? 'Out of stock' : isFabricType ? `${stockVal.toLocaleString('en-IN', { maximumFractionDigits: 3 })} m` : `Qty: ${stockVal}`}
                                    </p>
                                    {!isFabricType && Object.entries(getStockBreakdown(fab)).some(([size, count]) => size !== 'quantity' && Number(count) > 0) && <p className="mt-0.5 text-[10px] text-emerald-200">{Object.entries(getStockBreakdown(fab)).filter(([, count]) => Number(count) > 0).map(([size, count]) => `${size === 'quantity' ? 'Unspecified' : size}: ${count}`).join(' · ')}</p>}
                                    {isFabricType && (sellingPriceOf(fab) > 0 || (canViewCosts && fab.costPerMeter > 0)) && (
                                        <p className="text-[9px] text-lime-300 mt-0.5">{[sellingPriceOf(fab) > 0 ? `₹${sellingPriceOf(fab).toLocaleString('en-IN')}/m` : '', canViewCosts && fab.costPerMeter > 0 ? `cost ₹${Number(fab.costPerMeter).toLocaleString('en-IN')}/m` : ''].filter(Boolean).join(' · ')}</p>
                                    )}
                                    {stockTypeWarning && <p className="mt-1 break-words text-[10px] font-bold text-amber-300">Stock type mismatch · reconcile metres/pieces</p>}
                                    {!isFabricType && canViewCosts && Number(fab.costPrice) > 0 && (
                                        <p className="text-[9px] text-emerald-200 mt-0.5">cost ₹{Number(fab.costPrice).toLocaleString('en-IN')}</p>
                                    )}
                                    {!isFabricType && fab.sellingPrice > 0 && (
                                        <p className="text-[9px] text-lime-300 mt-0.5">₹{fab.sellingPrice.toLocaleString('en-IN')}</p>
                                    )}
                                    {fab.invoiceCode && (
                                        <p className="mt-0.5 truncate text-[9px] font-semibold text-amber-200" title={`Invoice ${fab.invoiceCode}`}>Invoice · {fab.invoiceCode}</p>
                                    )}
                                    {fab.notes && (
                                        <p className="text-[9px] text-emerald-300 truncate mt-0.5">{fab.notes}</p>
                                    )}
                                </div>
                                {/* Badge */}
                                {isOut && (
                                    <div className="absolute top-2 right-2 bg-orange-500 text-white text-[9px] font-bold px-2 py-0.5 rounded-full">
                                        Out of Stock
                                    </div>
                                )}
                            </div>
                        )
                    })}
                </div>
            )}

            {((showOnlineCatalogue && filter === 'shared') ? (onlineOutfits.length + onlineFabrics.length) : colourStockEntries(fabricList).length) > visibleCount && (
                <button type="button" onClick={() => setVisibleCount(count => count + 24)} className="px-load-more">Load more stock · showing {visibleCount}</button>
            )}

            {/* ── Fabric Detail / Adjust Modal ── */}
            {viewFab && (() => {
                const fab = fabrics.find((f: any) => f.id === viewFab.id) || viewFab
                const isFabricType = (fab.itemType || 'Fabric') === 'Fabric'
                const stockTypeWarning = isFabricType ? Number(fab.quantity) > 0 : Number(fab.stockMeters) > 0
                const stockBreakdown = getStockBreakdown(fab)
                const stockVal = getStockVal(fab)
                const isOut = stockVal <= 0
                const totalValue = isFabricType
                    ? (fab.stockMeters || 0) * (fab.costPerMeter || 0)
                    : (fab.quantity || 0) * (fab.costPrice || 0)
                const sizeEntries = Object.entries(stockBreakdown).filter(([_, qty]) => (parseInt(String(qty)) || 0) > 0)
                return (
                    <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center">
                        <div className="bg-gray-900 border border-emerald-800/40 rounded-t-3xl sm:rounded-3xl w-full sm:max-w-sm p-5 space-y-4 max-h-[95vh] overflow-y-auto">
                            {/* Header */}
                            <div className="flex justify-between items-start">
                                <div className="flex-1 min-w-0 pr-3">
                                    <h3 className="break-words text-lg font-bold text-white">{fab.name}</h3>
                                    {fab.notes && <p className="text-xs text-lime-300 mt-0.5">{fab.notes}</p>}
                                    {isAdmin && fab.invoiceCode && <p className="text-xs text-amber-200 mt-0.5">🧾 {fab.invoiceCode}{fab.vendorName ? ` · ${fab.vendorName}` : ''}</p>}
                                </div>
                                <button
                                    onClick={() => { setViewFab(null); setAdjustAmt(''); setZoomImage(null) }}
                                    className="px-product-close px-product-close-inline" aria-label="Close product" title="Close"
                                >×</button>
                            </div>

                            {/* Fabric image */}
                            {fab.imageUrl && !missingImages.has(fab.id) && (
                                <div className="px-product-image-wrap">
                                    <button type="button" aria-label="Open larger image" onClick={() => setZoomImage(fab.imageUrl)} className="block w-full h-40 rounded-2xl overflow-hidden cursor-zoom-in">
                                        <img src={fab.imageUrl} className="w-full h-full object-cover" alt={fab.name} onError={() => imageMissing(fab.id)} />
                                    </button>
                                    <button type="button" aria-label="Close product" title="Close" onClick={() => { setViewFab(null); setAdjustAmt(''); setZoomImage(null) }} className="px-product-close">×</button>
                                </div>
                            )}
                            {zoomImage && (
                                <div role="dialog" aria-modal="true" aria-label="Product image" onClick={() => setZoomImage(null)} className="fixed inset-0 z-[100] flex cursor-zoom-out items-center justify-center bg-black/95 p-2">
                                    <img src={zoomImage} alt={fab.name} className="max-h-full max-w-full object-contain" />
                                    <button type="button" aria-label="Close image" onClick={() => setZoomImage(null)} className="absolute right-3 top-3 flex h-11 w-11 items-center justify-center rounded-full bg-gray-900/80 text-2xl text-white">×</button>
                                </div>
                            )}

                            {/* Stats */}
                            {stockTypeWarning && <p role="alert" className="rounded-lg border border-amber-700 bg-amber-950/40 p-3 text-sm font-semibold text-amber-200">Stock type mismatch: this {isFabricType ? 'fabric' : 'piece item'} also has {isFabricType ? `${Number(fab.quantity).toLocaleString('en-IN')} pieces` : `${Number(fab.stockMeters).toLocaleString('en-IN')} metres`} recorded. Barcode stock is locked from sale until an administrator reconciles it.</p>}
                            <div className={`grid gap-2 ${canViewCosts ? 'grid-cols-2 sm:grid-cols-3' : 'grid-cols-2'}`}>
                                <div className="bg-emerald-950/60 border border-emerald-800/30 rounded-2xl p-3 text-center">
                                    <p className="text-[10px] text-emerald-300 mb-1">In Stock</p>
                                    <p className={`text-xl font-black ${isOut ? 'text-orange-400' : 'text-lime-200'}`}>
                                        {isOut ? '0' : isFabricType ? Number(fab.stockMeters || 0).toLocaleString('en-IN', { maximumFractionDigits: 3 }) : getStockVal(fab)}
                                    </p>
                                    <p className="text-[9px] text-emerald-400">{isFabricType ? 'meters' : 'units'}</p>
                                </div>
                                {canViewCosts && <div className="bg-emerald-950/60 border border-emerald-800/30 rounded-2xl p-3 text-center">
                                    <p className="text-[10px] text-emerald-300 mb-1">{isFabricType ? 'Cost / m' : 'Cost ₹'}</p>
                                    <p className="break-words text-sm font-bold text-lime-200">₹{isFabricType ? (fab.costPerMeter || 0).toLocaleString('en-IN') : (fab.costPrice || 0).toLocaleString('en-IN')}</p>
                                </div>}
                                <div className="bg-emerald-950/60 border border-emerald-800/30 rounded-2xl p-3 text-center">
                                    <p className="text-[10px] text-emerald-300 mb-1">{isFabricType ? 'Selling / m' : 'Selling ₹'}</p>
                                    <p className={`text-sm font-bold ${sellingPriceOf(fab) > 0 ? 'text-lime-300' : 'text-orange-300'}`}>{sellingPriceOf(fab) > 0 ? `₹${sellingPriceOf(fab).toLocaleString('en-IN')}` : 'Not set'}</p>
                                </div>
                            </div>

                            {/* SKU + Barcode */}
                            <div className="bg-emerald-950/60 border border-emerald-800/30 rounded-2xl p-3">
                                <div className="flex justify-between items-center mb-2">
                                    <p className="text-[10px] text-emerald-300 uppercase tracking-wide">SKU / Barcode</p>
                                    <span className="min-w-0 break-all text-right text-xs font-mono font-bold text-lime-300">{fab.sku || genFCFabricSKU(fab.name)}</span>
                                </div>
                                <div className="bg-white rounded-xl p-2 flex justify-center">
                                    <p className="break-all font-mono text-xs text-gray-600">SKU: {fab.sku || genFCFabricSKU(fab.name)}</p>
                                </div>
                            </div>

                            {/* Stock bar */}
                            {!isFabricType && sizeEntries.length > 0 ? (
                                <div className="space-y-2">
                                    <p className="text-[10px] text-emerald-300 uppercase tracking-wide">Available by size</p>
                                    <div className="flex flex-wrap gap-2">
                                        {sizeEntries.map(([size, qty]) => (
                                            <span key={size} className="px-2.5 py-1 rounded-full bg-emerald-900/70 border border-emerald-700/50 text-[11px] font-bold text-emerald-100">
                                                {size === 'quantity' ? (categoryUsesSizes(fab.itemType || '') ? 'Unspecified' : 'One size') : size}: {String(qty)}
                                            </span>
                                        ))}
                                    </div>
                                </div>
                            ) : !isFabricType ? (
                                <div className="rounded-xl border border-amber-700/40 bg-amber-950/30 px-3 py-2">
                                    <p className="text-[10px] font-bold uppercase tracking-wide text-amber-400">Size stock not recorded</p>
                                    <p className="text-[11px] text-amber-200/70 mt-1">Aggregate quantity is available, but the size breakdown was not saved for this item.</p>
                                </div>
                            ) : null}

                            {/* Adjust Stock */}
                            <div>
                                <p className="text-xs font-bold text-lime-300 mb-2">Adjust Stock</p>
                                {adjustError && <p role="alert" className="mb-2 text-sm text-red-200">{adjustError}</p>}
                                {!isFabricType && (categoryUsesSizes(fab.itemType || '') || Object.keys(stockBreakdown).some(size => size !== 'quantity')) && <div className="mb-2">
                                    <label htmlFor="stock-adjustment-size" className="mb-1 block text-xs text-emerald-200">Size to reduce</label>
                                    <select id="stock-adjustment-size" aria-label="Stock adjustment size" disabled={saving}
                                        value={adjustSize || (sizeEntries.length === 1 ? sizeEntries[0][0] : '')}
                                        onChange={event => setAdjustSize(event.target.value)} className={F}>
                                        <option value="">Choose size to remove...</option>
                                        {sizeEntries.map(([size, qty]) => <option key={size} value={size}>{size === 'quantity' ? 'Unspecified' : size}: {String(qty)} in stock</option>)}
                                    </select>
                                    <p className="mt-1 text-[11px] text-emerald-300">Reduce only this size with −. Use + to add stock by size through a receipt.</p>
                                </div>}
                                <div className="flex gap-2">
                                    <input
                                        aria-label="Adjustment quantity" type="number" step={isFabricType ? '0.5' : '1'}
                                        value={adjustAmt}
                                        onChange={e => setAdjustAmt(e.target.value)}
                                        placeholder={isFabricType ? 'Meters...' : 'Units...'}
                                        className={F + ' min-w-0 flex-1'}
                                    />
                                    <button
                                        onClick={() => handleAdjust(fab, 'add')}
                                        disabled={saving}
                                        className="px-4 py-2.5 bg-green-500/30 text-green-300 text-sm font-bold rounded-xl hover:bg-green-500/50 transition disabled:opacity-50"
                                    >+</button>
                                    <button
                                        onClick={() => handleAdjust(fab, 'sub')}
                                        disabled={saving}
                                        className="px-4 py-2.5 bg-red-500/30 text-red-300 text-sm font-bold rounded-xl hover:bg-red-500/50 transition disabled:opacity-50"
                                    >−</button>
                                </div>
                            </div>

                            {/* Actions */}
                            {isAdmin && <button
                                onClick={() => { setLinkFab({ id: fab.id, fabric: isFabricType }); setViewFab(null) }}
                                className="w-full py-2.5 bg-amber-900/40 text-amber-200 text-sm font-bold rounded-xl hover:bg-amber-900/60 transition"
                            >
                                🔗 Link existing stock to purchase invoice
                            </button>}
                            <div className="grid grid-cols-2 gap-2 pt-1 sm:flex">
                                <button
                                    onClick={() => { openSellFor(fab); setViewFab(null) }}
                                    className="flex-1 py-2.5 bg-emerald-900/50 text-emerald-300 text-sm font-bold rounded-xl hover:bg-emerald-900/80 transition"
                                >
                                    🛒 Sell
                                </button>
                                <button
                                    onClick={() => { startEdit(fab); setViewFab(null) }}
                                    className="flex-1 py-2.5 bg-emerald-900/50 text-lime-200 text-sm font-bold rounded-xl hover:bg-emerald-900/80 transition"
                                >
                                    ✏️ Edit
                                </button>
                                <button
                                    onClick={() => { setPrintItem(fab); setViewFab(null) }}
                                    className="px-4 py-2.5 bg-indigo-900/40 text-indigo-300 text-sm font-bold rounded-xl hover:bg-indigo-900/60 transition flex items-center gap-1.5"
                                >
                                    <Printer className="w-4 h-4" /> Print
                                </button>
                                <button
                                    onClick={() => handleDelete(fab)}
                                    onBlur={() => setConfirmDeleteId('')}
                                    disabled={saving}
                                    className={`px-4 py-2.5 text-sm font-bold rounded-xl transition disabled:opacity-50 ${confirmDeleteId === fab.id ? 'bg-red-600 text-white' : 'bg-red-900/30 text-red-400 hover:bg-red-900/50'}`}
                                >
                                    {confirmDeleteId === fab.id ? 'Confirm delete' : 'Del'}
                                </button>
                            </div>
                        </div>
                    </div>
                )
            })()}

            {/* ── Add / Edit Form Modal ── */}
            {showForm && (
                <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center">
                    <fieldset disabled={saving || uploading} className="min-w-0 bg-gray-900 border border-emerald-800/40 rounded-t-3xl sm:rounded-3xl w-full sm:max-w-sm p-5 space-y-4 max-h-[95vh] overflow-y-auto">
                        <div className="flex justify-between items-center">
                            <h3 className="text-lg font-bold text-white">{editId ? '✏️ Edit Item' : '📦 New Inventory Item'}</h3>
                            <button
                                onClick={() => { setShowForm(false); setEditId(null) }}
                                className="w-8 h-8 bg-emerald-900/50 rounded-xl text-lime-200 text-xl flex items-center justify-center hover:bg-emerald-800/50"
                            >×</button>
                        </div>

                        {/* Category picker */}
                        <div>
                            <ProductCategorySelect value={form.itemType || 'Fabric'} onChange={value => set('itemType', value)} canCreate={canManage} options={itemCategories} disabled={Boolean(editId) && !canManage} className={F} />
                            {editId && <p className="mt-2 text-xs text-amber-300">{canManage ? 'You can change between piece product types without changing stock or sizes. Fabric metres cannot become pieces. For grouped items, the type changes for every colour in the group.' : 'Only an administrator or operations manager can change the product type.'}</p>}
                        </div>

                        {/* Image upload */}
                        <div>
                            <label className="text-[10px] text-emerald-300 mb-1.5 block uppercase tracking-wide">Photo</label>
                            <div
                                className="relative w-full h-36 rounded-2xl overflow-hidden border-2 border-dashed border-emerald-700/50 bg-emerald-950/40 flex items-center justify-center transition"
                                onClick={imgPreview ? undefined : undefined}
                            >
                                {imgPreview ? (
                                    <>
                                        <img src={imgPreview} className="w-full h-full object-cover" alt="" />
                                        <div
                                            className="absolute inset-0 bg-black/50 flex flex-col items-center justify-center gap-2"
                                        >
                                            <div className="flex gap-2">
                                                <button type="button" onClick={() => fileInputRef.current?.click()}
                                                    className="bg-black/60 text-white text-xs px-3 py-1.5 rounded-xl font-semibold">
                                                    📷 Camera
                                                </button>
                                                <button type="button" onClick={() => galleryInputRef.current?.click()}
                                                    className="bg-black/60 text-white text-xs px-3 py-1.5 rounded-xl font-semibold">
                                                    🖼 Gallery
                                                </button>
                                            </div>
                                        </div>
                                    </>
                                ) : (
                                    <div className="text-center space-y-2 px-4">
                                        <p className="text-3xl">📷</p>
                                        <div className="flex gap-2 justify-center">
                                            <button type="button" onClick={() => fileInputRef.current?.click()}
                                                className="bg-emerald-900/60 border border-emerald-700/40 text-lime-200 text-xs px-3 py-1.5 rounded-xl font-semibold hover:bg-emerald-800/60 transition">
                                                Camera
                                            </button>
                                            <button type="button" onClick={() => galleryInputRef.current?.click()}
                                                className="bg-emerald-900/60 border border-emerald-700/40 text-lime-200 text-xs px-3 py-1.5 rounded-xl font-semibold hover:bg-emerald-800/60 transition">
                                                Gallery
                                            </button>
                                        </div>
                                    </div>
                                )}
                            </div>
                            <input
                                ref={fileInputRef}
                                type="file"
                                accept="image/*"
                                capture="environment"
                                className="hidden"
                                onChange={pickImage}
                            />
                            <input
                                ref={galleryInputRef}
                                type="file"
                                accept="image/*"
                                className="hidden"
                                onChange={pickImage}
                            />
                            {imgPreview && (
                                <button
                                    type="button"
                                    onClick={() => { setImgFile(null); setImgPreview(null); set('imageUrl', null) }}
                                    className="mt-1.5 text-[10px] text-red-400 hover:text-red-300"
                                >Remove photo</button>
                            )}
                        </div>

                        {editId && fabrics.find((item: any) => item.id === editId)?.stockGroupId && <p className="text-xs text-lime-200">This is a product variation. Change its name or selling price through Manage variations on the parent product. Stock, costs and variation photos can be edited here.</p>}
                        <input aria-label="Inventory item name" disabled={!!(editId && fabrics.find((item: any) => item.id === editId)?.stockGroupId)} value={form.name} onChange={e => set('name', e.target.value)} placeholder={`${form.itemType || 'Item'} name *`} className={F} />
                        {!editId && (nameSuggestions.groups.length > 0 || nameSuggestions.items.length > 0 || nameSuggestions.groupNames.length > 0) && <section aria-label="Existing product suggestions" className="space-y-2 rounded-xl border border-emerald-700 p-3">
                            <p className="text-xs font-bold text-lime-200">Use an existing name or add a new variation</p>
                            <p className="text-xs text-emerald-200">Prefill copies only the name and selling price, not stock, photos, costs or invoices. Grouping is always your choice.</p>
                            {nameSuggestions.items.map(item => <button key={item.id} type="button" disabled={uploading} onClick={() => {
                                setForm((previous: typeof emptyFab) => ({ ...previous, name: item.name || '', sellingPrice: item.sellingPrice == null ? previous.sellingPrice : String(item.sellingPrice) }))
                            }} className="block w-full rounded-lg border border-emerald-800 px-2 py-2 text-left text-xs">Use name &amp; price: {item.name}{item.sellingPrice ? ` - ₹${item.sellingPrice} / ${(item.itemType || 'Fabric') === 'Fabric' ? 'metre' : 'piece or set'}` : ''}</button>)}
                            {isAdmin && <>
                                {groupError && <p className="text-xs text-red-200">{groupError}</p>}
                                {nameSuggestions.groups.map(group => <button key={group.id} type="button" disabled={uploading || !!groupError} onClick={() => void suggestGroup(group.name, group.id)} className="block w-full rounded-lg bg-violet-700 px-2 py-2 text-left text-xs disabled:opacity-40">Add variation to {group.name}</button>)}
                                {nameSuggestions.groupNames.map(name => <button key={name} type="button" disabled={uploading || !!groupError} onClick={() => void suggestGroup(name)} className="block w-full rounded-lg bg-violet-700 px-2 py-2 text-left text-xs disabled:opacity-40">Create group: {name}</button>)}
                                <p className="text-xs text-emerald-200">Your current photo, selling price and receipt details carry forward. Review the colour/design name and select any existing items to include. Closing returns to this draft.</p>
                            </>}
                        </section>}
                        {draftError && <p role="alert" className="text-sm text-red-200">{draftError}</p>}
                        <input value={form.notes} onChange={e => set('notes', e.target.value)} placeholder="Colour / notes" className={F} />
                        {!editId && isAdmin && <InvoicePicker allowNone={isAdmin} showCost={false} invoiceId={formInvoice?.id || ''} onInvoiceChange={id => { if (!id || id === 'none') setFormInvoice(null) }} onInvoiceSelected={option => setFormInvoice(option)} unitCost="" onUnitCostChange={() => {}} />}
                        {(form.itemType || 'Fabric') === 'Fabric' ? (
                            <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 sm:grid-cols-3">
                                {isAdmin && <div>
                                    <label className="text-[10px] text-emerald-300 mb-1.5 block uppercase tracking-wide">Cost / meter (₹)</label>
                                    <input type="number" value={form.costPerMeter} onChange={e => set('costPerMeter', e.target.value)} className={F} placeholder="0" />
                                </div>}
                                <div>
                                    <label className="text-[10px] text-emerald-300 mb-1.5 block uppercase tracking-wide">Selling / meter ₹ *</label>
                                    <input disabled={!!(editId && fabrics.find((item: any) => item.id === editId)?.stockGroupId)} type="number" min="0" value={form.sellingPrice} onChange={e => set('sellingPrice', e.target.value)} className={F} placeholder="0" />
                                </div>
                                {(!editId || canManage) && <div>
                                    <label htmlFor="fabric-stock-metres" className="text-[10px] text-emerald-300 mb-1.5 block uppercase tracking-wide">{editId ? 'Stock (mtrs)' : 'Opening stock (mtrs)'}</label>
                                    <input id="fabric-stock-metres" type="number" inputMode="decimal" min="0" step="0.001" value={form.stockMeters} onChange={e => set('stockMeters', e.target.value)} className={F} placeholder="2.5" />
                                </div>}
                            </div>
                        ) : (
                            <div className={`grid grid-cols-1 gap-3 min-[360px]:grid-cols-2 ${editId ? 'sm:grid-cols-2' : 'sm:grid-cols-3'}`}>
                                {!editId && !categoryUsesSizes(form.itemType || '') && <div>
                                    <label className="text-[10px] text-emerald-300 mb-1.5 block uppercase tracking-wide">Opening qty</label>
                                    <input type="number" value={form.quantity} onChange={e => set('quantity', e.target.value)} className={F} placeholder="0" />
                                </div>}
                                {isAdmin && <div>
                                    <label className="text-[10px] text-emerald-300 mb-1.5 block uppercase tracking-wide">Cost ₹</label>
                                    <input type="number" value={form.costPrice} onChange={e => set('costPrice', e.target.value)} className={F} placeholder="0" />
                                </div>}
                                <div>
                                    <label className="text-[10px] text-emerald-300 mb-1.5 block uppercase tracking-wide">Selling ₹ *</label>
                                    <input type="number" min="0" value={form.sellingPrice} onChange={e => set('sellingPrice', e.target.value)} className={F} placeholder="0" />
                                </div>
                            </div>
                        )}
                        {!editId && categoryUsesSizes(form.itemType || '') && <div className="space-y-2">
                            <p className="text-xs font-bold text-lime-200">Opening stock by size</p>
                            <div className="grid grid-cols-3 gap-2">
                                {stockReceiptSizes(form.itemType, Object.keys(form.openingSizes || {}), SIZE_ORDER).map(size => <label key={size} className="text-xs text-emerald-200">{size}<input aria-label={`Opening quantity ${size}`} type="number" inputMode="numeric" min="0" step="1" value={form.openingSizes?.[size] ?? ''} onChange={event => set('openingSizes', { ...form.openingSizes, [size]: event.target.value })} className={F} placeholder="0" /></label>)}
                            </div>
                            <div className="flex gap-2"><input aria-label="Custom opening size" value={form.customSize || ''} maxLength={40} onChange={event => set('customSize', event.target.value)} placeholder="Other size, e.g. 38" className={F} /><button type="button" className="shrink-0 text-xs font-bold text-lime-300" onClick={() => {
                                const size = String(form.customSize || '').trim()
                                if (!size || ['quantity', '__proto__', 'constructor', 'prototype'].includes(size)) { alert('Enter a valid clothing size'); return }
                                setForm((previous: any) => ({ ...previous, openingSizes: { ...previous.openingSizes, [size]: previous.openingSizes?.[size] || '' }, customSize: '' }))
                            }}>Add size</button></div>
                        </div>}

                        {/* SKU preview */}
                        {form.name.trim() && (
                            <div className="bg-emerald-950/60 border border-emerald-800/30 rounded-xl p-3">
                                <p className="text-[10px] text-emerald-300 mb-1 uppercase tracking-wide">Auto-generated SKU</p>
                                <p className="text-sm font-mono font-bold text-lime-200">{form.sku || genFCFabricSKU(form.name)}</p>
                            </div>
                        )}

                        <div className="flex gap-2 pt-1">
                            <button
                                onClick={handleSave}
                                disabled={saving}
                                className="flex-1 py-3 bg-lime-400 hover:bg-lime-300 text-white text-sm font-bold rounded-2xl disabled:opacity-50 transition"
                            >
                                {uploading ? '⬆️ Uploading...' : saving ? 'Saving...' : editId ? 'Update Item' : 'Add Item'}
                            </button>
                            <button
                                onClick={() => { setShowForm(false); setEditId(null) }}
                                disabled={saving}
                                className="px-5 py-3 bg-emerald-900/40 text-lime-300 text-sm font-bold rounded-2xl hover:bg-emerald-900/70 transition"
                            >Cancel</button>
                        </div>
                    </fieldset>
                </div>
            )}

            {/* ── Print Labels Modal ── */}
            {printItem && (
                <PrintLabelsModal
                    item={{ ...printItem, type: printItem.itemType === 'Fabric' ? 'fabric' : Object.keys(printItem.stockBreakdown || printItem.sizeBreakdown || {}).length ? 'outfit' : 'accessory', stockBreakdown: printItem.stockBreakdown || printItem.sizeBreakdown, sku: printItem.sku || genFCFabricSKU(printItem.name), currentLength: printItem.stockMeters, unit: printItem.itemType === 'Fabric' ? 'm' : 'units' }}
                    defaultLocationType={storeId}
                    onClose={() => setPrintItem(null)}
                />
            )}
            {printAll && (
                <PrintLabelsModal
                    items={fabricList.map((f: any) => ({ ...f, type: f.itemType === 'Fabric' ? 'fabric' : Object.keys(f.stockBreakdown || f.sizeBreakdown || {}).length ? 'outfit' : 'accessory', stockBreakdown: f.stockBreakdown || f.sizeBreakdown, sku: f.sku || genFCFabricSKU(f.name), currentLength: f.stockMeters, unit: f.itemType === 'Fabric' ? 'm' : 'units' }))}
                    defaultLocationType={storeId}
                    onClose={() => setPrintAll(false)}
                />
            )}

            {receiveFab && (
                <StockScanResult
                    productId={receiveFab.id}
                    fabric={receiveFab.fabric !== false}
                    {...(receiveFab.fabric === false ? (() => {
                        const category = receiveFab.itemType || fabrics.find((item: any) => item.id === receiveFab.id)?.itemType || ''
                        const sizes = stockReceiptSizes(category, [...(receiveFab.sizes || []), ...Object.keys(receiveFab.variants || {})], SIZE_ORDER)
                        return { sizes, ...(sizes.length === 1 && sizes[0] === 'quantity' ? { initialSize: 'quantity' } : {}) }
                    })() : {})}
                    initialVariants={receiveFab.variants}
                    initialAction="add"
                    initialInvoiceId={receiveFab.invoiceId || ''}
                    initialUnitCost={receiveFab.unitCost || ''}
                    defaultDestination={storeId}
                    initialQuantity={receiveFab.quantity}
                    onClose={() => {
                        const doneId = receiveFab.id
                        setReceiveFab(null)
                        setViewFab((prev: any) => prev && prev.id === doneId ? null : prev)
                        onRefresh?.(true)
                    }}
                />
            )}
            {openingLabels.length > 0 && <PhysicalLabelsModal labels={openingLabels} onClose={() => setOpeningLabels([])} />}

            {selectMode && (
                <div className="fixed inset-x-0 bottom-0 z-50 flex flex-wrap items-center gap-3 border-t border-amber-500/50 bg-black/95 p-3 safe-area-inset-bottom">
                    <span className="text-sm font-bold text-amber-200">{selectedIds.length} selected</span>
                    <button type="button" onClick={() => setSelectedIds(fabricList.map((fab: any) => fab.id))} className="text-xs text-amber-200 underline">Select all shown</button>
                    {selectedIds.length > 0 && <button type="button" onClick={() => setSelectedIds([])} className="text-xs text-amber-200 underline">Clear</button>}
                    <button type="button" disabled={!selectedIds.length} onClick={() => setSelectedPrintOpen(true)} className="flex min-h-10 items-center gap-1 rounded-xl border border-emerald-500 px-3 py-2 text-sm font-bold text-emerald-100 disabled:opacity-40"><Printer className="h-4 w-4" />Print selected</button>
                    <button type="button" disabled={!selectedIds.length} onClick={() => setBulkTransferOpen(true)} className="ml-auto rounded-xl bg-lime-400 px-4 py-2 text-sm font-bold text-emerald-950 disabled:opacity-40">Send to {storeId === 'br' ? 'FC' : 'BR'}</button>
                    {isAdmin && <button type="button" disabled={!selectedIds.length} onClick={() => setBulkLinkOpen(true)} className="rounded-xl bg-amber-400 px-4 py-2 text-sm font-bold text-black disabled:opacity-40">Link to invoice</button>}
                </div>
            )}
            {bulkTransferOpen && <BulkTransfer storeId={storeId} items={fabrics.filter((fab: any) => selectedIds.includes(fab.id))} onClose={(done: boolean) => { setBulkTransferOpen(false); if (done) { setSelectMode(false); setSelectedIds([]); onRefresh?.(true) } }} />}
            {bulkLinkOpen && <BulkInvoiceLink storeId={storeId} items={fabrics.filter((fab: any) => selectedIds.includes(fab.id))} onClose={(done: boolean) => { setBulkLinkOpen(false); if (done) { setSelectMode(false); setSelectedIds([]); onRefresh?.(true) } }} />}
            {selectedPrintOpen && <PrintLabelsModal
                items={fabrics.filter((fab: any) => selectedIds.includes(fab.id)).map((fab: any) => ({ ...fab, type: (fab.itemType || 'Fabric') === 'Fabric' ? 'fabric' : Object.keys(fab.stockBreakdown || fab.sizeBreakdown || {}).length ? 'outfit' : 'accessory', stockBreakdown: fab.stockBreakdown || fab.sizeBreakdown, sku: fab.sku || genFCFabricSKU(fab.name), currentLength: fab.stockMeters, unit: (fab.itemType || 'Fabric') === 'Fabric' ? 'm' : 'units' }))}
                defaultLocationType={storeId}
                onClose={() => setSelectedPrintOpen(false)}
                onDataChanged={() => onRefresh?.(true)}
            />}

            {linkFab && <StockScanResult productId={linkFab.id} fabric={linkFab.fabric} initialAction="link_invoice" defaultDestination={storeId} onClose={() => { setLinkFab(null); onRefresh?.(true) }} />}

            {/* ── Barcode Gun Listener (always active) ── */}
            {scanUnit && <StockScanResult unit={scanUnit.unit} productId={scanUnit.unit.product_id || ''} events={scanUnit.events} onClose={()=>setScanUnit(null)} />}
            <BarcodeScanListener onScan={handleScan} enabled={!showForm && !scanCameraOpen && !scanUnit && !receiveFab && !linkFab && !colourEditor && !addChoice} />


            {/* ── Camera Barcode Scanner ── */}
            <BarcodeScanner
                visible={scanCameraOpen}
                onScanned={handleScan}
                onClose={() => { setScanCameraOpen(false); setSellScanning(false) }}
                batchMode={sellScanning || !!sellFab}
                scannedCount={sellBarcodes.length}
            />

            {/* ── Scan Not Found Toast ── */}
            {scanNotFound && (
                <div className="fixed top-4 left-1/2 -translate-x-1/2 z-[200]">
                    <div className="bg-red-900 border-2 border-red-400 text-white px-4 py-2 rounded-xl shadow-2xl flex items-center gap-2">
                        <span className="text-lg">⚠️</span>
                        <div>
                            <p className="text-xs text-red-300 font-bold">Barcode Not Found</p>
                            <p className="text-sm font-mono">{scanNotFound}</p>
                        </div>
                    </div>
                </div>
            )}

            {/* ── Sell Modal ── */}
            {sellFab && (() => {
                const isFab = (sellFab.itemType || 'Fabric') === 'Fabric'
                const currentStock = isFab ? (parseFloat(sellFab.stockMeters) || 0) : (parseInt(sellFab.quantity) || 0)
                const sellQty = parseFloat(sellForm.amount) || 0
                const gross = sellQty * (parseFloat(sellForm.price) || 0)
                const oldStockOffer = sellOldStock && canManualDiscount ? sellOffer(sellFab, sellQty) : null
                const total = gross - (oldStockOffer?.amount || 0)
                return (
                    <div className="fixed inset-0 z-50 bg-black/80 flex items-end sm:items-center justify-center">
                        <div className="bg-gray-900 border border-emerald-800/40 rounded-t-3xl sm:rounded-3xl w-full sm:max-w-sm p-5 space-y-4 max-h-[95vh] overflow-y-auto">
                            {sellSuccess ? (
                                <div className="flex flex-col items-center justify-center py-12 gap-3">
                                    <span className="text-6xl">✅</span>
                                    <p className="text-xl font-bold text-emerald-300">Sale Recorded!</p>
                                    <p className="text-sm text-emerald-600">Stock updated automatically</p>
                                </div>
                            ) : (
                                <>
                                    {/* Header */}
                                    <div className="flex justify-between items-start">
                                        <div>
                                            <p className="text-[10px] text-emerald-500 uppercase font-bold tracking-wide mb-0.5">🛒 Selling</p>
                                            <h3 className="text-lg font-bold text-white">{sellFab.name}</h3>
                                            <p className="text-xs text-lime-300 mt-0.5">
                                                {CATEGORY_ICONS[sellFab.itemType] || '🧵'} {sellFab.itemType || 'Fabric'}
                                                <span className="mx-1.5 text-emerald-400">·</span>
                                                <span className={currentStock <= 0 ? 'text-red-400' : currentStock <= 3 ? 'text-amber-400' : 'text-emerald-400'}>
                                                    {isFab ? `${currentStock.toLocaleString('en-IN', { maximumFractionDigits: 3 })} m available` : `${currentStock} units available`}
                                                </span>
                                            </p>
                                            <p className="mt-1 break-all font-mono text-[10px] text-sky-300">{sellBarcodes.length} scanned piece{sellBarcodes.length === 1 ? '' : 's'}</p>
                                        </div>
                                        <button
                                            onClick={() => { setSellFab(null); setSellError('') }}
                                            className="px-product-close px-product-close-inline" aria-label="Close product" title="Close"
                                        >×</button>
                                    </div>

                                    {/* Amount */}
                                    <div>
                                        <label className="text-[10px] text-emerald-500 uppercase tracking-wide mb-1.5 block font-bold">
                                            {isFab ? 'Metres to Sell' : 'Quantity'}
                                        </label>
                                        <input
                                            type="number"
                                            step={isFab ? '0.25' : '1'}
                                            min="0"
                                            max={currentStock}
                                            value={sellForm.amount}
                                            onChange={e => setSellForm((p: any) => ({ ...p, amount: e.target.value }))}
                                            placeholder={isFab ? 'e.g. 2.5' : '1'}
                                            className={F}
                                            autoFocus
                                        />
                                    </div>

                                    <button type="button" onClick={() => { setSellScanning(true); setScanCameraOpen(true) }} className="flex min-h-11 w-full items-center justify-center gap-2 rounded-lg border border-sky-700 text-sm font-bold text-sky-200"><Camera className="h-4 w-4" />{sellBarcodes.length ? 'Scan more pieces' : 'Scan stock barcodes'}</button>

                                    {/* Price */}
                                    <div>
                                        <label className="text-[10px] text-emerald-500 uppercase tracking-wide mb-1.5 block font-bold">
                                            {isFab ? 'Price per Metre (₹)' : 'Selling Price (₹)'}
                                        </label>
                                        <input
                                            type="number"
                                            value={sellingPriceOf(sellFab)}
                                            readOnly
                                            placeholder="0"
                                            className={F}
                                        />
                                    </div>

                                    {sellQty > 0 && <OldStockDiscount hints={sellHints} lines={[{ stockId: `fc_fab:${sellFab.id}`, name: sellFab.name, qty: sellQty, price: sellingPriceOf(sellFab) }]} billTotal={gross} canManual={canManualDiscount} limit={manualDiscountLimit}
                                        selection={oldStockOffer ? { manual: { kind: 'fixed', value: oldStockOffer.amount, reason: oldStockOffer.reason } } : {}} onApply={() => setSellOldStock(true)} />}
                                    {oldStockOffer && <button type="button" onClick={() => setSellOldStock(false)} className="min-h-11 text-xs font-bold text-amber-200 underline">Remove old-stock discount</button>}

                                    {/* Running total */}
                                    {total > 0 && (
                                        <div className="bg-emerald-950/60 border border-emerald-700/40 rounded-2xl p-3 flex justify-between items-center">
                                            <span className="text-xs text-emerald-400 font-semibold">{oldStockOffer ? `Total after ₹${oldStockOffer.amount.toLocaleString('en-IN')} old-stock discount` : 'Total'}</span>
                                            <span className="text-2xl font-black text-emerald-300">₹{total.toLocaleString('en-IN', { maximumFractionDigits: 0 })}</span>
                                        </div>
                                    )}

                                    {/* Customer autocomplete */}
                                    <div className="relative">
                                        <input
                                            value={sellForm.customerName}
                                            onChange={e => {
                                                const val = e.target.value
                                                setSellForm((p: any) => ({ ...p, customerName: val }))
                                                setSellCustomerId(null)
                                                if (val.trim().length >= 1) {
                                                    const q = val.toLowerCase()
                                                    setCustSuggestions(customers.filter((c: any) => c.name?.toLowerCase().includes(q)).slice(0, 6))
                                                } else {
                                                    setCustSuggestions([])
                                                }
                                            }}
                                            onBlur={() => setTimeout(() => setCustSuggestions([]), 200)}
                                            placeholder="Customer name (optional)"
                                            className={F}
                                            autoComplete="off"
                                        />
                                        {custSuggestions.length > 0 && (
                                            <div className="absolute left-0 right-0 top-full mt-1 z-10 bg-gray-900 border border-emerald-700/50 rounded-xl shadow-2xl overflow-hidden">
                                                {custSuggestions.map((c: any) => (
                                                    <button
                                                        key={c.id}
                                                        type="button"
                                                        onMouseDown={() => {
                                                            setSellForm((p: any) => ({ ...p, customerName: c.name }))
                                                            setSellCustomerId(c.id)
                                                            setCustSuggestions([])
                                                        }}
                                                        className="w-full text-left px-4 py-2.5 text-sm text-white hover:bg-emerald-900/60 transition flex items-center gap-2 border-b border-emerald-900/40 last:border-0"
                                                    >
                                                        <span className="w-7 h-7 rounded-full bg-emerald-800/60 flex items-center justify-center text-xs font-bold text-lime-200 flex-shrink-0">
                                                            {c.name?.[0]?.toUpperCase()}
                                                        </span>
                                                        <div className="min-w-0">
                                                            <p className="font-semibold truncate">{c.name}</p>
                                                            {c.phone && <p className="text-[10px] text-lime-300 truncate">{c.phone}</p>}
                                                        </div>
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>

                                    {/* Payment mode */}
                                    <div>
                                        <label className="text-[10px] text-emerald-500 uppercase tracking-wide mb-2 block font-bold">Payment</label>
                                        <div className="flex gap-2">
                                            {['Cash', 'UPI', 'Card'].map((mode: string) => (
                                                <button
                                                    key={mode}
                                                    onClick={() => setSellForm((p: any) => ({ ...p, paymentMode: mode }))}
                                                    className={`flex-1 py-2 rounded-xl text-sm font-bold transition ${
                                                        sellForm.paymentMode === mode
                                                            ? 'bg-emerald-600 text-white shadow-md'
                                                            : 'bg-emerald-900/40 text-lime-300 border border-emerald-700/30 hover:text-emerald-100'
                                                    }`}
                                                >{mode}</button>
                                            ))}
                                        </div>
                                    </div>

                                    {sellError && <p className="text-xs text-red-400 text-center font-semibold bg-red-950/40 border border-red-700/30 rounded-xl py-2">{sellError}</p>}

                                    <div className="flex gap-2 pt-1">
                                        <button
                                            onClick={handleFabricSale}
                                            disabled={sellSaving || currentStock <= 0}
                                            className="flex-1 py-3 bg-emerald-600 hover:bg-emerald-500 text-white text-sm font-bold rounded-2xl disabled:opacity-50 transition"
                                        >{sellSaving ? 'Recording...' : '🛒 Confirm Sale'}</button>
                                        <button
                                            onClick={() => { setSellFab(null); setSellError('') }}
                                            className="px-5 py-3 bg-emerald-900/40 text-lime-300 text-sm font-bold rounded-2xl hover:bg-emerald-900/70 transition"
                                        >Cancel</button>
                                    </div>
                                </>
                            )}
                        </div>
                    </div>
                )
            })()}

        </div>
    )
}

function BulkTransfer({ storeId, items, onClose }: { storeId: string; items: any[]; onClose: (done: boolean) => void }) {
    const target = storeId === 'br' ? 'fc' : 'br'
    const targetName = target === 'br' ? 'Poshakh BR' : 'Poshakh FC'
    const [units, setUnits] = useState<any[] | null>(null)
    const [amounts, setAmounts] = useState<Record<string, string>>({})
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [sent, setSent] = useState(0)
    const idsFor = (item: any) => [item.id, item.sourceFabricId].filter(Boolean)
    const isFabric = (item: any) => (item.itemType || 'Fabric') === 'Fabric'
    useEffect(() => {
        const ids = Array.from(new Set(items.flatMap(idsFor)))
        fetch(`/api/inventory/store-units?store=${storeId}&products=${encodeURIComponent(ids.join(','))}`, { credentials: 'include', cache: 'no-store' })
            .then(async response => { const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(body.error || 'Could not load labelled stock'); setUnits(body.units || []) })
            .catch(failure => { setError((failure as Error).message); setUnits([]) })
    }, [])
    // One row per item (fabric) or per item+size (pieces), with the labels that can be sent.
    const rows = items.flatMap(item => {
        const own = (units || []).filter(unit => idsFor(item).includes(unit.product_id))
        if (isFabric(item)) return [{ key: item.id, item, size: '', units: own.filter(unit => ['fabric_roll', 'fabric_cut'].includes(unit.unit_type)).sort((a, b) => b.current_quantity - a.current_quantity) }]
        const pieces = own.filter(unit => !['fabric_roll', 'fabric_cut'].includes(unit.unit_type))
        const sizes = Array.from(new Set(pieces.map(unit => unit.size || 'quantity')))
        return sizes.length ? sizes.map(size => ({ key: `${item.id}:${size}`, item, size, units: pieces.filter(unit => (unit.size || 'quantity') === size) })) : [{ key: item.id, item, size: '', units: [] as any[] }]
    })
    const maxFor = (row: any) => isFabric(row.item) ? row.units.reduce((sum: number, unit: any) => sum + unit.current_quantity, 0) : row.units.length
    const plan = () => {
        const barcodes: string[] = []
        const quantities: Record<string, number> = {}
        for (const row of rows) {
            let wanted = Number(amounts[row.key] || 0)
            if (!wanted) continue
            if (wanted < 0 || wanted > maxFor(row)) throw new Error(`${row.item.name}${row.size && row.size !== 'quantity' ? ` (${row.size})` : ''}: enter up to ${maxFor(row)}`)
            if (!isFabric(row.item) && !Number.isInteger(wanted)) throw new Error(`${row.item.name}: send whole pieces`)
            for (const unit of row.units) {
                if (wanted <= 0) break
                const take = isFabric(row.item) ? Math.min(wanted, unit.current_quantity) : 1
                barcodes.push(unit.barcode)
                if (isFabric(row.item)) quantities[unit.barcode] = Math.round(take * 1000) / 1000
                wanted -= take
            }
        }
        if (!barcodes.length) throw new Error('Enter how much to send')
        if (barcodes.length > 500) throw new Error('Send at most 500 labels at once')
        return { barcodes, quantities }
    }
    const send = async () => {
        setBusy(true); setError('')
        try {
            const { barcodes, quantities } = plan()
            const response = await fetch('/api/inventory/operations', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'send', operationId: createUuid(), barcodes, quantities, locationType: target, locationId: null, reason: `Transfer to ${targetName}`, reference: '', quantity: null }) })
            const body = await response.json().catch(() => ({}))
            if (!response.ok) throw new Error(body.error || 'Could not send stock')
            setSent(barcodes.length)
        } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) }
    }
    return (
        <div role="dialog" aria-modal="true" aria-label={`Send stock to ${targetName}`} className="fixed inset-0 z-[95] overflow-y-auto bg-black/90 p-4">
            <div className="mx-auto max-w-lg space-y-4 rounded-2xl bg-gray-900 p-4">
                <div className="flex items-center justify-between"><h3 className="text-lg font-bold text-white">Send to {targetName}</h3><button type="button" onClick={() => onClose(sent > 0)} className="text-sm text-gray-300">Close</button></div>
                {sent > 0 ? (
                    <div className="space-y-2 text-sm text-emerald-100">
                        <p className="font-bold text-lime-300">{sent} label{sent === 1 ? '' : 's'} sent. {targetName} will see them under &ldquo;Incoming&rdquo; on its Stock tab to receive.</p>
                        <button type="button" onClick={() => onClose(true)} className="w-full rounded-xl bg-lime-400 py-2.5 font-bold text-emerald-950">Done</button>
                    </div>
                ) : units === null ? <p className="text-sm text-emerald-200">Loading labelled stock…</p> : (
                    <>
                        <p className="text-xs text-emerald-200">Enter how many pieces (or metres for fabric) to send. Only labelled stock can be transferred.</p>
                        <div className="space-y-2">
                            {rows.map(row => {
                                const max = maxFor(row)
                                return (
                                    <label key={row.key} className="flex items-center justify-between gap-3 text-sm text-white">
                                        <span className="min-w-0"><span className="block truncate">{row.item.name}{row.size && row.size !== 'quantity' ? ` · ${row.size}` : ''}</span><span className="text-[11px] text-emerald-300">{max > 0 ? `${max}${isFabric(row.item) ? ' m' : ' pcs'} labelled here` : 'No labelled stock here'}</span></span>
                                        <span className="flex items-center gap-1">
                                            <input aria-label={`Amount of ${row.item.name}${row.size ? ` ${row.size}` : ''} to send`} type="number" min="0" max={max} step={isFabric(row.item) ? '0.1' : '1'} disabled={!max} value={amounts[row.key] || ''} onChange={event => setAmounts(previous => ({ ...previous, [row.key]: event.target.value }))} className="w-20 rounded-lg border border-emerald-700 bg-gray-950 px-2 py-1.5 text-right text-sm text-white disabled:opacity-40" />
                                            <button type="button" disabled={!max} onClick={() => setAmounts(previous => ({ ...previous, [row.key]: String(max) }))} className="text-xs text-lime-300 underline disabled:opacity-40">All</button>
                                        </span>
                                    </label>
                                )
                            })}
                        </div>
                        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
                        <button type="button" disabled={busy} onClick={() => void send()} className="w-full rounded-xl bg-lime-400 py-2.5 font-bold text-emerald-950 disabled:opacity-50">{busy ? 'Sending…' : `Send to ${targetName}`}</button>
                    </>
                )}
            </div>
        </div>
    )
}

function BulkInvoiceLink({ storeId, items, onClose }: { storeId: string; items: any[]; onClose: (done: boolean) => void }) {
    const [invoiceId, setInvoiceId] = useState('')
    const [costs, setCosts] = useState<Record<string, string>>(() => Object.fromEntries(items.map(item => {
        const saved = (item.itemType || 'Fabric') === 'Fabric' ? item.costPerMeter : item.costPrice
        return [item.id, Number(saved) > 0 ? String(saved) : '']
    })))
    const [busy, setBusy] = useState(false)
    const [error, setError] = useState('')
    const [result, setResult] = useState<{ linked: number; skipped: string[]; mismatched?: string[] } | null>(null)
    const save = async () => {
        if (!invoiceId || invoiceId === 'none') { setError('Choose the purchase invoice'); return }
        setBusy(true); setError('')
        try {
            const response = await fetch('/api/purchase-invoices', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ action: 'link_products', invoiceId, location: storeId, items: items.map(item => ({ productId: item.id, sourceProductId: item.sourceFabricId || undefined, name: item.name, unitCost: costs[item.id] === '' ? null : Number(costs[item.id]) })) }) })
            const body = await response.json()
            if (!response.ok) throw new Error(body.error || 'Could not link stock')
            setResult(body)
        } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) }
    }
    return (
        <div role="dialog" aria-modal="true" aria-label="Link stock to invoice" className="fixed inset-0 z-[95] overflow-y-auto bg-black/90 p-4">
            <div className="mx-auto max-w-lg space-y-4 rounded-2xl bg-gray-900 p-4">
                <div className="flex items-center justify-between"><h3 className="text-lg font-bold text-white">Link {items.length} item{items.length === 1 ? '' : 's'} to an invoice</h3><button type="button" onClick={() => onClose(!!result)} className="text-sm text-gray-300">Close</button></div>
                {result ? (
                    <div className="space-y-2 text-sm text-emerald-100">
                        <p className="font-bold text-lime-300">Invoice saved on {items.length} item{items.length === 1 ? '' : 's'} · {result.linked} label{result.linked === 1 ? '' : 's'} linked.</p>
                        {result.skipped.length > 0 && <p className="text-emerald-200">No unlinked labels at {storeId.toUpperCase()} for: {result.skipped.join(', ')}. The invoice is saved on the item; print labels later and they can be linked then.</p>}
                        {(result.mismatched || []).length > 0 && <p className="text-amber-300">Some labels were skipped because their piece/fabric type doesn&apos;t match the item: {(result.mismatched || []).join(', ')}. Ask an administrator to reconcile those labels.</p>}
                        <button type="button" onClick={() => onClose(true)} className="w-full rounded-xl bg-lime-400 py-2.5 font-bold text-emerald-950">Done</button>
                    </div>
                ) : (
                    <>
                        <p className="text-xs text-emerald-200">Links every in-stock label at {storeId === 'br' ? 'Poshakh BR' : 'Poshakh FC'} that has no invoice yet. Stock already on an invoice is not changed.</p>
                        <InvoicePicker allowNone={false} showCost={false} invoiceId={invoiceId} onInvoiceChange={setInvoiceId} unitCost="" onUnitCostChange={() => {}} />
                        <div className="space-y-2">
                            <p className="text-xs font-bold uppercase text-lime-300">Purchase cost before GST (blank = cost pending)</p>
                            {items.map(item => (
                                <label key={item.id} className="flex items-center justify-between gap-3 text-sm text-white">
                                    <span className="min-w-0 truncate">{item.name}</span>
                                    <span className="flex items-center gap-1 text-xs text-emerald-300">₹<input aria-label={`Cost for ${item.name}`} type="number" min="0" step="0.01" value={costs[item.id]} onChange={event => setCosts(previous => ({ ...previous, [item.id]: event.target.value }))} className="w-24 rounded-lg border border-emerald-700 bg-gray-950 px-2 py-1.5 text-right text-sm text-white" />/{(item.itemType || 'Fabric') === 'Fabric' ? 'm' : 'pc'}</span>
                                </label>
                            ))}
                        </div>
                        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
                        <button type="button" disabled={busy} onClick={() => void save()} className="w-full rounded-xl bg-amber-400 py-2.5 font-bold text-black disabled:opacity-50">{busy ? 'Linking…' : `Link ${items.length} item${items.length === 1 ? '' : 's'}`}</button>
                    </>
                )}
            </div>
        </div>
    )
}
