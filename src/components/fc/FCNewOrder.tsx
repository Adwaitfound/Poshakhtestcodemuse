'use client'
import React, { useState, useMemo, useRef, useEffect } from 'react'
import { indiaDate, orderBusinessDate, validateOrderDate } from '@/lib/offline-order-dates'
import { ChevronLeft, ChevronRight, ScanLine, Trash2 } from 'lucide-react'
import BarcodeScanner from '../BarcodeScanner'
import { createUuid } from '@/lib/create-uuid'
import GarmentSketch from './GarmentSketch'
import { supabase } from '@/lib/supabase'
import { uploadImage } from '@/lib/utils'
import DiscountCheckout from './DiscountCheckout'
import SareeStockPicker from './SareeStockPicker'
import { hasDiscount, type CheckoutDiscount, type DiscountCart } from '@/lib/offline-discounts'
import { colourStockEntries } from '@/lib/offline-colour-stock'
import { GARMENT_MEASUREMENTS, getGarmentMeasurementFields } from '@/lib/garment-measurements'
export { GARMENT_MEASUREMENTS } from '@/lib/garment-measurements'

const g = (o:any, ...keys:string[]) => { for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k]; return undefined }

const F = 'w-full min-h-12 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-base focus:outline-none focus:border-lime-400 placeholder-emerald-400'

function emptyGarment(type: string, serviceCharge: number, measurements: Record<string, string> = {}) {
    return {
        type,
        addons: [],
        serviceCharge,
        addonCharges: 0,
        measurements: { ...measurements },
        fabricId: null,
        fabricName: '',
        fabricMeters: '',
        fabricCostPerMeter: 0,
        fabricSellPerMeter: '',
        fabricRevenue: 0,
        customerFabricSaleId: null,
        fabricPhotoUrl: '',
    }
}

/* ── Custom fabric picker with thumbnail ── */
function FabricPicker({ fabrics, value, onChange }: any) {
    const [open, setOpen] = useState(false)
    const [colourGroup, setColourGroup] = useState<string | null>(null)
    const ref = useRef(null)
    const selected = fabrics.find((f:any) => f.id === value) || null

    useEffect(() => {
        const handler = (e:any) => { if ((ref.current as any) && !(ref.current as any).contains(e.target)) setOpen(false) }
        document.addEventListener('mousedown', handler)
        return () => document.removeEventListener('mousedown', handler)
    }, [])

    return (
        <div ref={ref} className="relative">
            {/* Trigger button */}
            <button
                type="button"
                onClick={() => setOpen(o => !o)}
                className="w-full flex items-center gap-2 bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400 text-left"
            >
                {selected?.imageUrl ? (
                    <img src={selected.imageUrl} className="w-8 h-8 rounded-lg object-cover shrink-0 border border-emerald-700/40" alt="" />
                ) : (
                    <span className="w-8 h-8 rounded-lg bg-emerald-900/60 flex items-center justify-center text-base shrink-0">🧵</span>
                )}
                <span className="flex-1 truncate">
                    {selected
                        ? `${selected.name}${selected.notes ? ` — ${selected.notes}` : ''} (${(selected.stockMeters || 0).toFixed(1)}m, ${Number(selected.sellingPrice) > 0 ? `₹${selected.sellingPrice}/m` : 'Selling price not set'})`
                        : 'No fabric / customer brings own'}
                </span>
                <span className="text-lime-300 text-xs">{open ? '▲' : '▼'}</span>
            </button>

            {/* Dropdown list */}
            {open && (
                <div className="absolute z-50 left-0 right-0 mt-1 bg-emerald-950 border border-emerald-700/50 rounded-xl shadow-xl overflow-hidden max-h-64 overflow-y-auto">
                    {colourGroup && <button type="button" onClick={() => setColourGroup(null)} className="w-full px-3 py-2 text-left text-sm font-bold text-lime-200">Back to fabrics</button>}
                    {!colourGroup && colourStockEntries(fabrics).filter(entry => entry.kind === 'group').map(entry => entry.kind === 'group' && <button key={entry.id} type="button" onClick={() => setColourGroup(entry.id)} className="w-full border-b border-emerald-800 px-3 py-3 text-left text-sm text-white"><span className="font-bold">{entry.name}</span><span className="ml-2 text-xs text-lime-200">{entry.items.length} variations - choose variation</span></button>)}
                    {/* No fabric option */}
                    <button
                        type="button"
                        onClick={() => { onChange(''); setOpen(false) }}
                        className={`w-full flex items-center gap-2 px-3 py-2.5 text-sm hover:bg-emerald-800/60 transition-colors ${!value ? 'bg-emerald-700/30' : ''}`}
                    >
                        <span className="w-8 h-8 rounded-lg bg-emerald-900/60 flex items-center justify-center text-base shrink-0">✂️</span>
                        <span className="text-white">No fabric / customer brings own</span>
                    </button>
                    {fabrics.filter((fab: { stockGroupId?: string }) => colourGroup ? fab.stockGroupId === colourGroup : !fab.stockGroupId).map((fab:any) => (
                        <button
                            key={fab.id}
                            type="button"
                            onClick={() => { onChange(fab.id); setOpen(false) }}
                            className={`w-full flex items-center gap-2 px-3 py-2.5 text-sm hover:bg-emerald-800/60 transition-colors border-t border-emerald-800/40 ${value === fab.id ? 'bg-emerald-700/30' : ''}`}
                        >
                            {fab.imageUrl ? (
                                <img src={fab.imageUrl} className="w-10 h-10 rounded-lg object-cover shrink-0 border border-emerald-700/40" alt="" />
                            ) : (
                                <span className="w-10 h-10 rounded-lg bg-emerald-900/60 flex items-center justify-center text-xl shrink-0">🧵</span>
                            )}
                            <div className="flex-1 text-left min-w-0">
                                <p className="text-white font-medium truncate">{fab.name}{fab.notes ? ` — ${fab.notes}` : ''}</p>
                                <p className="text-lime-300 text-xs">{(fab.stockMeters || 0).toFixed(1)}m · {Number(fab.sellingPrice) > 0 ? `₹${fab.sellingPrice}/m` : 'Selling price not set'}</p>
                            </div>
                        </button>
                    ))}
                </div>
            )}
        </div>
    )
}

const empty: any = {
    customerName: '', phone: '', customerId: null,
    items: [],
    garments: [],           // [{ type, addons:[], serviceCharge, addonCharges }]
    measurements: {},
    customerMeasurementsByGarment: {},
    fabricId: null, fabricName: '', fabricMeters: '',
    fabricCostPerMeter: 0, fabricSellPerMeter: '',
    fabricRevenue: 0,
    customerFabricSaleId: null,
    totalServiceCharge: 0, totalAddonCharges: 0,
    totalBill: '', advancePaid: '', balanceDue: '', paymentMode: 'Cash',
    dueDate: '', trialDate: '', notes: '',
}

export default function FCNewOrder({ customers, prices, fcFabrics, onSave, onClose, saving, template, editing = false, error = '', storeId = 'fc', canManualDiscount = false, manualDiscountLimit = null }: any) {
    const [editStep, setEditStep] = useState<'customer' | 'tailoring' | 'payment'>('customer')
    const [orderDate, setOrderDate] = useState(editing && template ? orderBusinessDate(template) : indiaDate())
    const [form, setForm] = useState(empty)
    const [discount, setDiscount] = useState<CheckoutDiscount>({ selection: template?.checkoutDraft ? template.discountSelection || {} : {}, quote: null, context: '' })
    const discountCart: DiscountCart = {
        storeId, phone: form.phone, totalBill: Number(form.totalBill) || 0,
        items: form.items.map((item: { qty: number; price: number; unitType?: string; stockId?: string }) => ({ qty: Number(item.qty), price: Number(item.price), unitType: item.unitType, stockId: item.stockId })),
        garments: form.garments.map((garment: { fabricMeters?: number; fabricRevenue?: number }) => ({ fabricMeters: Number(garment.fabricMeters) || 0, fabricRevenue: Number(garment.fabricRevenue) || 0 })),
    }
    const discountReady = discount.context === JSON.stringify(discountCart) && discount.quote !== null
    const netTotal = !editing && discountReady ? discount.quote!.total : Number(form.totalBill) || 0
    const netBalance = Math.max(0, netTotal - Number(form.advancePaid || 0))
    const [custSearch, setCustSearch] = useState('')
    const [showCustDrop, setShowCustDrop] = useState(false)
    const [photoUploading, setPhotoUploading] = useState<Record<string, boolean>>({})
    const [photoErrors, setPhotoErrors] = useState<Record<string, string>>({})
    const [garmentIndex, setGarmentIndex] = useState(0)
    const garmentSliderRef = useRef<HTMLDivElement>(null)
    const checkoutIds = useRef({ orderId: createUuid(), requestId: createUuid() })
    const [scanningReadymades, setScanningReadymades] = useState(false)
    const [readymadeError, setReadymadeError] = useState('')
    const scanningBusy = useRef(false)

    const scanReadymade = async (barcode: string) => {
        if (scanningBusy.current) return false
        scanningBusy.current = true
        try {
            const response = await fetch(`/api/barcode/lookup?barcode=${encodeURIComponent(barcode)}&storeId=${storeId}`, { credentials: 'include', cache: 'no-store' })
            const result = await response.json()
            const unit = result.kind === 'physical_unit' ? result.unit : null
            if (!response.ok || !unit) throw new Error(result.error || 'Scan a registered physical piece label')
            if (unit.location_type !== storeId) throw new Error(`Transfer and receive this piece at ${storeId.toUpperCase()} before selling`)
            if (!['available', 'back_room', 'on_rack'].includes(unit.status)) throw new Error(`Cannot sell: ${unit.status}`)
            if (!['outfit', 'accessory', 'other'].includes(unit.unit_type)) throw new Error('Select fabric under the custom garment; scan readymade piece labels here')
            if (!(Number(unit.sellingPrice) > 0)) throw new Error('Set this item\'s selling price in Stock before billing')
            if (form.items.some((item: any) => item.barcodes.includes(unit.barcode))) throw new Error('Already in this bill')
            const shared = result.stockSource === 'shared_readymade'
            setForm((previous: any) => {
                if (previous.items.some((item: any) => item.barcodes.includes(unit.barcode))) return previous
                const items = [...previous.items, { stockId: `${shared ? 'online_outfit' : 'fc_fab'}:${unit.product_id}`, itemName: unit.item_name, size: unit.size || (shared ? 'quantity' : ''), qty: 1, price: Number(unit.sellingPrice), barcodes: [unit.barcode] }]
                return { ...previous, items, ...recalc(previous.garments, previous.advancePaid, items) }
            })
            setReadymadeError('')
            return true
        } catch (error) {
            setReadymadeError((error as Error).message || 'Barcode lookup failed')
            throw error
        } finally { scanningBusy.current = false }
    }

    useEffect(() => {
        if (!template) return
        setOrderDate(editing ? orderBusinessDate(template) : indiaDate())
        const legacyMeasurements = template.measurements || {}
        const sourceGarments = Array.isArray(template.garments) && template.garments.length ? template.garments : editing && template.garmentType ? [{ type: template.garmentType, serviceCharge: template.serviceCharge || template.totalServiceCharge || template.totalBill || 0, addonCharges: template.addonCharges || 0, addons: template.addons || [] }] : []
        const garments = sourceGarments.map((g:any) => ({
            ...emptyGarment(g.type, g.serviceCharge || 0, { ...legacyMeasurements, ...(g.measurements || {}) }),
            ...g,
            addons: Array.isArray(g.addons) ? g.addons : [],
            measurements: { ...legacyMeasurements, ...(template.customerMeasurementsByGarment?.[g.type] || {}), ...(template.measurementsByGarment?.[g.type] || {}), ...(g.measurements || {}) },
        }))
        if (garments.length > 0 && (template.fabricId || template.fabricName) && !garments[0].fabricName) {
            garments[0] = {
                ...garments[0],
                fabricId: template.fabricId || null,
                fabricName: template.fabricName || '',
                fabricMeters: template.fabricMeters || '',
                fabricCostPerMeter: template.fabricCostPerMeter || 0,
                fabricSellPerMeter: template.fabricSellPerMeter || '',
                fabricRevenue: template.fabricRevenue || 0,
                customerFabricSaleId: template.customerFabricSaleId || null,
            }
        }
        const totalService = garments.reduce((s:any, g:any) => s + (parseFloat(g.serviceCharge) || 0), 0)
        const totalAddons = garments.reduce((s:any, g:any) => s + (parseFloat(g.addonCharges) || 0), 0)
        const garmentFabricRevenue = garments.reduce((sum:any, g:any) => sum + (parseFloat(g.fabricRevenue) || 0), 0)
        const items = (editing || template.checkoutDraft) && Array.isArray(template.items) ? template.items : []
        const total = totalService + totalAddons + garmentFabricRevenue + items.reduce((sum:number,item:any)=>sum+Number(item.price)*Number(item.qty),0)
        setForm({
            ...empty,
            customerName: template.customerName || '',
            phone: template.phone || '',
            customerId: template.customerId || null,
            garments,
            items,
            measurements: { ...legacyMeasurements },
            customerMeasurementsByGarment: { ...(template.customerMeasurementsByGarment || {}) },
            fabricId: null,
            fabricName: '',
            fabricMeters: '',
            fabricCostPerMeter: 0,
            fabricSellPerMeter: '',
            fabricRevenue: garmentFabricRevenue,
            totalServiceCharge: totalService,
            totalAddonCharges: totalAddons,
            totalBill: total,
            advancePaid: '',
            balanceDue: total,
            notes: template.checkoutDraft ? '' : `Repeat of ${template.orderNumber || 'previous order'}. `,
            ...(template.checkoutDraft ? { advancePaid: template.advancePaid || '', balanceDue: total - Number(template.advancePaid || 0), paymentMode: template.paymentMode || 'Cash' } : {}),
            ...(editing ? { ...template, garments, items, phone: template.phone || template.customerPhone || '', totalBill: template.totalBill ?? template.totalAmount ?? total, advancePaid: template.advancePaid ?? template.paidAmount ?? 0, balanceDue: template.balanceDue ?? template.balanceAmount ?? total } : {}),
        })
        setCustSearch(template.customerName || '')
    }, [template, editing])

    const set = (field:any, val:any) => setForm((p:any) => ({ ...p, [field]: val }))
    const garmentTypes = Object.keys(prices)
    const activeGarmentIndex = Math.min(garmentIndex, Math.max(0, garmentTypes.length - 1))
    const activeGarmentType = garmentTypes[activeGarmentIndex]
    const goToGarment = (index:number) => {
        const nextIndex = Math.max(0, Math.min(garmentTypes.length - 1, index))
        setGarmentIndex(nextIndex)
        const slide = garmentSliderRef.current?.children.item(nextIndex) as HTMLElement | null
        const container = garmentSliderRef.current
        if (slide && container) container.scrollTo({ left: slide.offsetLeft - container.offsetLeft, behavior: 'smooth' })
    }

    const syncGarmentIndex = () => {
        const container = garmentSliderRef.current
        if (!container) return
        const slides = Array.from(container.children) as HTMLElement[]
        if (!slides.length) return
        const center = container.scrollLeft + container.clientWidth / 2
        const index = slides.reduce((closest, slide, current) => {
            const currentDistance = Math.abs(slide.offsetLeft + slide.offsetWidth / 2 - center)
            const closestSlide = slides[closest]
            const closestDistance = Math.abs(closestSlide.offsetLeft + closestSlide.offsetWidth / 2 - center)
            return currentDistance < closestDistance ? current : closest
        }, 0)
        setGarmentIndex(index)
    }

    const filteredCusts = custSearch
        ? customers.filter((c:any) =>
            c.name.toLowerCase().includes(custSearch.toLowerCase()) || c.phone?.includes(custSearch)
          )
        : customers.slice(0, 5)

    const recalc = (garments:any, advance:any, items:any[] = []) => {
        const totalService = garments.reduce((s:any, g:any) => s + (parseFloat(g.serviceCharge) || 0), 0)
        const totalAddons = garments.reduce((s:any, g:any) => s + (parseFloat(g.addonCharges) || 0), 0)
        const fabricRevenue = garments.reduce((s:any, g:any) => s + (parseFloat(g.fabricRevenue) || 0), 0)
        const total = totalService + totalAddons + fabricRevenue + items.reduce((sum:number, item:any) => sum + Number(item.price) * Number(item.qty), 0)
        const bal = Math.max(0, total - (parseFloat(advance) || 0))
        return { fabricRevenue, totalServiceCharge: totalService, totalAddonCharges: totalAddons, totalBill: total, balanceDue: bal }
    }

    const updateGarment = (type:string, updates:Record<string, any>) => {
        setForm((p:any) => {
            const garments = p.garments.map((garment:any) => garment.type === type ? { ...garment, ...updates } : garment)
            return { ...p, garments, ...recalc(garments, p.advancePaid, p.items) }
        })
    }

    const updateGarmentMeasurement = (type:string, field:string, value:string) => {
        setForm((previous:any) => ({
            ...previous,
            garments: previous.garments.map((garment:any) => garment.type === type
                ? { ...garment, measurements: { ...(garment.measurements || {}), [field]: value } }
                : garment),
        }))
    }

    const captureFabricPhoto = async (type:string, event:React.ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0]
        event.target.value = ''
        if (!file) return
        if (!file.type.startsWith('image/')) {
            setPhotoErrors(previous => ({ ...previous, [type]: 'Choose an image file.' }))
            return
        }
        if (file.size > 15 * 1024 * 1024) {
            setPhotoErrors(previous => ({ ...previous, [type]: 'Photo must be smaller than 15 MB.' }))
            return
        }
        setPhotoErrors(previous => ({ ...previous, [type]: '' }))
        setPhotoUploading(previous => ({ ...previous, [type]: true }))
        try {
            const imageUrl = await uploadImage(supabase, file, `fc-order-fabrics/${crypto.randomUUID()}_`)
            if (!imageUrl) throw new Error('Photo upload failed. Check the connection and try again.')
            updateGarment(type, { fabricPhotoUrl: imageUrl })
        } catch (error) {
            setPhotoErrors(previous => ({ ...previous, [type]: (error as Error).message }))
        } finally {
            setPhotoUploading(previous => ({ ...previous, [type]: false }))
        }
    }

    const selectCustomer = (c:any) => {
        setForm((p:any) => {
            const customerMeasurements = c.measurements && Object.keys(c.measurements).length > 0 ? c.measurements : p.measurements
            const customerMeasurementsByGarment = c.measurementsByGarment && typeof c.measurementsByGarment === 'object'
                ? c.measurementsByGarment
                : p.customerMeasurementsByGarment || {}
            const garments = p.garments.map((garment:any) => ({
                ...garment,
                measurements: { ...customerMeasurements, ...(customerMeasurementsByGarment[garment.type] || {}), ...(garment.measurements || {}) },
            }))
            return {
                ...p,
                customerName: c.name,
                phone: c.phone || '',
                customerId: c.id,
                measurements: { ...customerMeasurements },
                customerMeasurementsByGarment: { ...customerMeasurementsByGarment },
                garments,
            }
        })
        setCustSearch(c.name)
        setShowCustDrop(false)
    }

    // Toggle a garment type — add with defaults or remove
    const toggleGarment = (type:any) => {
        setForm((p:any) => {
            const exists = p.garments.find((g:any) => g.type === type)
            const newGarments = exists
                ? p.garments.filter((g:any) => g.type !== type)
                : [...p.garments, emptyGarment(
                    type,
                    prices[type]?.basePrice || 0,
                    {
                        ...p.measurements,
                        ...(p.customerMeasurementsByGarment?.[type] || {}),
                    }
                )]
            return { ...p, garments: newGarments, ...recalc(newGarments, p.advancePaid, p.items) }
        })
    }

    const toggleAddon = (garmentType:any, addonName:any) => {
        setForm((p:any) => {
            const newGarments = p.garments.map((g:any) => {
                if (g.type !== garmentType) return g
                const config = prices[g.type]
                const newAddons = g.addons.includes(addonName)
                    ? g.addons.filter((a:any) => a !== addonName)
                    : [...g.addons, addonName]
                const newAddonAmt = newAddons.reduce((s:any, a:any) => s + (config?.addons?.[a] || 0), 0)
                return { ...g, addons: newAddons, addonCharges: newAddonAmt }
            })
            return { ...p, garments: newGarments, ...recalc(newGarments, p.advancePaid, p.items) }
        })
    }

    const updateServiceCharge = (garmentType:any, val:any) => {
        setForm((p:any) => {
            const newGarments = p.garments.map((g:any) => g.type === garmentType ? { ...g, serviceCharge: val } : g)
            return { ...p, garments: newGarments, ...recalc(newGarments, p.advancePaid, p.items) }
        })
    }

    const handleFabricSelect = (garmentType:string, id:any) => {
        if (!id) {
            updateGarment(garmentType, {
                fabricId: null,
                fabricName: '',
                fabricCostPerMeter: 0,
                fabricSellPerMeter: '',
                fabricRevenue: 0,
                fabricMeters: '',
                customerFabricSaleId: null,
                fabricSource: '',
            })
            return
        }
        const item = (fcFabrics || []).find((i:any) => i.id === id)
        if (!item) return
        const sellingPrice = parseFloat(item.sellingPrice) || 0
        updateGarment(garmentType, {
            fabricId: item.id,
            fabricName: item.name,
            fabricCostPerMeter: item.costPerMeter || 0,
            fabricSellPerMeter: sellingPrice > 0 ? String(sellingPrice) : '',
            fabricMeters: '2.5',
            fabricRevenue: 2.5 * sellingPrice,
            customerFabricSaleId: null,
            fabricSource: 'fc_stock',
        })
    }

    const handleGarmentFabricMeters = (garmentType:string, value:string) => {
        const garment = form.garments.find((item:any) => item.type === garmentType)
        const revenue = (parseFloat(value) || 0) * (parseFloat(garment?.fabricSellPerMeter) || 0)
        updateGarment(garmentType, { fabricMeters: value, fabricRevenue: revenue })
    }

    const handleGarmentFabricSell = (garmentType:string, value:string) => {
        const garment = form.garments.find((item:any) => item.type === garmentType)
        const revenue = (parseFloat(garment?.fabricMeters) || 0) * (parseFloat(value) || 0)
        updateGarment(garmentType, { fabricSellPerMeter: value, fabricRevenue: revenue })
    }

    const handleAdvance = (val:any) => {
        setForm((p:any) => ({
            ...p,
            advancePaid: val,
            balanceDue: Math.max(0, (parseFloat(p.totalBill) || 0) - (parseFloat(val) || 0)),
        }))
    }

    const handleSubmit = () => {
        try { validateOrderDate(orderDate) } catch (error) { alert((error as Error).message); return }
        if (!editing && hasDiscount(discount.selection) && !discountReady) { alert('Wait for a valid discount quote or remove the discount before saving.'); return }
        if (Number(form.advancePaid || 0) < 0 || Number(form.advancePaid || 0) > netTotal) { alert('Payment must be between zero and the discounted total.'); return }
        if (!form.customerName.trim()) { alert('Please enter customer name'); return }
        if (form.garments.length === 0) { alert('Please select at least one garment type'); return }
        if (!form.dueDate && !editing) { alert('Please set a due date'); return }
        if (Object.values(photoUploading).some(Boolean)) { alert('Wait for fabric photos to finish uploading.'); return }
        const untrackedFabricWithoutPhoto = form.garments.find((garment:any) =>
            garment.fabricName && !garment.fabricId && !garment.customerFabricSaleId && !garment.fabricPhotoUrl
        )
        if (untrackedFabricWithoutPhoto && !editing) {
            alert(`Add a photo for ${untrackedFabricWithoutPhoto.type}'s fabric so it can be identified even before stock is recorded.`)
            return
        }
        const pendingFabricWithoutPhoto = form.garments.find((garment:any) =>
            garment.fabricId && !(parseFloat(garment.fabricMeters) > 0) && !garment.fabricPhotoUrl
        )
        if (pendingFabricWithoutPhoto && !editing) {
            alert(`Add a photo for ${pendingFabricWithoutPhoto.type}'s fabric, or enter meters so FC stock can be deducted.`)
            return
        }
        const garments = form.garments.map((garment:any) => ({
            ...garment,
            serviceCharge: parseFloat(garment.serviceCharge) || 0,
            addonCharges: parseFloat(garment.addonCharges) || 0,
            fabricMeters: parseFloat(garment.fabricMeters) || 0,
            fabricRevenue: parseFloat(garment.fabricRevenue) || 0,
            fabricStockStatus: garment.fabricId
                ? (parseFloat(garment.fabricMeters) > 0 ? 'deduction_pending' : 'quantity_pending')
                : garment.customerFabricSaleId ? 'customer_owned' : garment.fabricName ? 'unstocked' : 'none',
        }))
        const uniqueStockFabrics = [...new Map(garments.filter((garment:any) => garment.fabricId).map((garment:any) => [garment.fabricId, garment])).values()]
        const measurementsByGarment = Object.fromEntries(garments.map((garment:any) => [
            garment.type,
            Object.fromEntries(Object.entries(garment.measurements || {}).filter(([, value]) => String(value ?? '').trim() !== '')),
        ]))
        const measurements = Object.assign({}, ...Object.values(measurementsByGarment))
        const compatibilityFabric = uniqueStockFabrics.length === 1 ? uniqueStockFabrics[0] as any : null
        onSave({
            ...form,
            orderDate,
            ...(!editing && hasDiscount(discount.selection) ? { discountSelection: { ...discount.selection, expectedTotal: netTotal } } : {}),
            ...checkoutIds.current,
            items: form.items.length ? form.items : undefined,
            orderType: form.items.length ? 'combined' : 'custom',
            garments,
            measurements,
            measurementsByGarment,
            customerMeasurementsByGarment: measurementsByGarment,
            fabricId: compatibilityFabric?.fabricId || null,
            fabricName: [...new Set(garments.map((garment:any) => garment.fabricName).filter(Boolean))].join(', '),
            fabricMeters: garments.reduce((sum:number, garment:any) => sum + (parseFloat(garment.fabricMeters) || 0), 0),
            fabricCostPerMeter: compatibilityFabric?.fabricCostPerMeter || 0,
            fabricSellPerMeter: compatibilityFabric?.fabricSellPerMeter || '',
            customerFabricSaleId: garments.find((garment:any) => garment.customerFabricSaleId)?.customerFabricSaleId || null,
            status: editing ? form.status : 'Taken',
            totalServiceCharge: parseFloat(form.totalServiceCharge) || 0,
            totalAddonCharges: parseFloat(form.totalAddonCharges) || 0,
            fabricRevenue: parseFloat(form.fabricRevenue) || 0,
            totalBill: parseFloat(form.totalBill) || 0,
            advancePaid: parseFloat(form.advancePaid) || 0,
            balanceDue: parseFloat(form.balanceDue) || 0,
        })
    }

    const editSteps = [['customer', 'Customer', 'Customer details', 'Review the customer, dates and order status.'], ['tailoring', 'Tailoring', 'Garments & measurements', 'Update garments, fabric and measurements.'], ['payment', 'Payment', 'Review payment', 'Check charges and the amount paid.']] as const
    const editIndex = editSteps.findIndex(([value]) => value === editStep)
    const editTotal = Number(form.totalBill) || 0
    const editPaid = Number(form.advancePaid) || 0
    const body = (
                    <div className="space-y-5 p-3 sm:space-y-6 sm:p-5">
                        {error && <p role="alert" className="rounded-lg bg-red-950 p-3 text-sm text-red-200">{error}</p>}
                        <div hidden={editing && editStep !== 'customer'} className="space-y-5">
                        <Section title="Order date"><label className="text-xs text-lime-300">Business / order date<input aria-label="Order business date" type="date" required value={orderDate} onChange={event => setOrderDate(event.target.value)} className={F} /></label><p className="mt-2 text-xs text-emerald-200">Bill revenue date only. Actual creation and payment receipt dates remain unchanged.</p></Section>
                        {editing && <Section title="Order details">
                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                                <label className="text-xs text-lime-300">Status<select aria-label="Order status" value={form.status || 'Taken'} onChange={event => set('status', event.target.value)} className={F}>{['Taken','Cutting','Stitching','Trial','Ready','Delivered'].map(status => <option key={status}>{status}</option>)}</select></label>
                                <label className="text-xs text-lime-300">Tailor<input aria-label="Order tailor" value={form.tailorName || ''} onChange={event => set('tailorName', event.target.value)} className={F} /></label>
                                <label className="text-xs text-lime-300">Email<input aria-label="Order email" type="email" value={form.email || ''} onChange={event => set('email', event.target.value)} className={F} /></label>
                                <label className="text-xs text-lime-300">Address<input aria-label="Order address" value={typeof form.address === 'string' ? form.address : ''} onChange={event => set('address', event.target.value)} className={F} /></label>
                            </div>
                        </Section>}

                        {/* ── Customer ── */}
                        <Section title="Customer">
                            <div className="relative">
                                <input
                                    value={custSearch || form.customerName}
                                    onChange={e => {
                                        setCustSearch(e.target.value)
                                        set('customerName', e.target.value)
                                        set('customerId', null)
                                        setShowCustDrop(true)
                                    }}
                                    onFocus={() => setShowCustDrop(true)}
                                    onBlur={() => setTimeout(() => setShowCustDrop(false), 180)}
                                    placeholder="Name or search existing customer..."
                                    className={F}
                                />
                                {showCustDrop && filteredCusts.length > 0 && (
                                    <div className="absolute top-full left-0 right-0 z-20 bg-gray-800 border border-emerald-800/40 rounded-xl mt-1 overflow-hidden shadow-2xl">
                                        {filteredCusts.map((c:any) => (
                                            <button
                                                key={c.id}
                                                onMouseDown={() => selectCustomer(c)}
                                                className="w-full px-4 py-2.5 text-left hover:bg-emerald-900/40 flex justify-between items-center"
                                            >
                                                <span className="text-white text-sm font-medium">{c.name}</span>
                                                {c.phone && <span className="text-lime-300 text-xs">{c.phone}</span>}
                                            </button>
                                        ))}
                                    </div>
                                )}
                            </div>
                            <input
                                value={form.phone}
                                onChange={e => set('phone', e.target.value)}
                                placeholder="Phone number"
                                className={`${F} mt-2`}
                                type="tel"
                            />
                        </Section>
                        </div>

                        {/* ── Outfit slider ── */}
                        <div hidden={editing && editStep !== 'tailoring'} className="space-y-5">
                        <Section title="Readymades">
                            {readymadeError && <p role="alert" className="mb-2 text-sm text-red-300">{readymadeError}</p>}
                            <div className="space-y-2">
                                {form.items.map((item:any, index:number) => <div key={item.barcodes?.[0] || index} className="flex min-w-0 items-center gap-3 border-b border-emerald-900 py-2">
                                    <div className="min-w-0 flex-1"><p className="break-words text-sm text-white">{item.itemName}{item.size ? ` · ${item.size}` : ''}</p><p className="text-xs text-emerald-300">{item.qty} × ₹{Number(item.price).toLocaleString('en-IN')}</p></div>
                                    <span className="shrink-0 text-sm font-bold text-lime-200">₹{(Number(item.price)*Number(item.qty)).toLocaleString('en-IN')}</span>
                                    {!editing && <button type="button" aria-label={`Remove readymade ${index+1}`} title="Remove readymade" onClick={() => setForm((previous:any) => { const items=previous.items.filter((_:any, itemIndex:number)=>itemIndex!==index); return {...previous,items,...recalc(previous.garments,previous.advancePaid,items)} })} className="flex h-11 w-11 shrink-0 items-center justify-center text-red-300"><Trash2 className="h-4 w-4" /></button>}
                                </div>)}
                                {!editing && <button type="button" onClick={() => setScanningReadymades(true)} className="flex min-h-12 w-full items-center justify-center gap-2 rounded-lg border border-emerald-700 text-sm font-bold text-lime-200"><ScanLine className="h-5 w-5" />Scan readymades</button>}
                            </div>
                        </Section>
                        <Section title="Choose outfits">
                            {activeGarmentType ? (
                                <div className="-mx-3 space-y-3 sm:mx-0">
                                    <div className="flex items-center justify-between px-3 sm:px-0">
                                        <p className="text-xs text-emerald-300">Swipe to browse · {activeGarmentIndex + 1} / {garmentTypes.length}</p>
                                        <div className="flex gap-2">
                                            <button type="button" onClick={() => goToGarment(activeGarmentIndex - 1)} disabled={activeGarmentIndex === 0} aria-label="Previous outfit" className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-700/50 text-lime-200 disabled:opacity-30"><ChevronLeft className="h-5 w-5" /></button>
                                            <button type="button" onClick={() => goToGarment(activeGarmentIndex + 1)} disabled={activeGarmentIndex >= garmentTypes.length - 1} aria-label="Next outfit" className="flex h-10 w-10 items-center justify-center rounded-xl border border-emerald-700/50 text-lime-200 disabled:opacity-30"><ChevronRight className="h-5 w-5" /></button>
                                        </div>
                                    </div>
                                    <div
                                        ref={garmentSliderRef}
                                        onScroll={syncGarmentIndex}
                                        aria-label="Outfit carousel"
                                        className="flex snap-x snap-mandatory gap-3 overflow-x-auto overscroll-x-contain px-4 pb-2"
                                        style={{ scrollbarWidth: 'none', paddingInline: 'max(1rem, calc(50% - 140px))' }}
                                    >
                                        {garmentTypes.map((type:string, index:number) => {
                                            const selected = form.garments.some((garment:any) => garment.type === type)
                                            return (
                                                <button
                                                    key={type}
                                                    type="button"
                                                    data-garment-slide
                                                    onClick={() => toggleGarment(type)}
                                                    aria-pressed={selected}
                                                    className={`relative flex aspect-[4/5] w-[74vw] max-w-[280px] shrink-0 snap-center flex-col justify-between overflow-hidden rounded-3xl border p-4 text-center shadow-lg transition ${selected ? 'border-lime-300 bg-gradient-to-br from-emerald-800 to-emerald-950 ring-2 ring-lime-400/40' : 'border-emerald-800/50 bg-gradient-to-br from-emerald-950 to-black hover:border-emerald-600'}`}
                                                >
                                                    <div className="flex items-center justify-between text-[10px] font-semibold uppercase text-emerald-300">
                                                        <span>{String(index + 1).padStart(2, '0')} / {String(garmentTypes.length).padStart(2, '0')}</span>
                                                        {selected && <span className="rounded-full bg-lime-400/15 px-2 py-1 text-lime-200">Added</span>}
                                                    </div>
                                                    <div className="flex flex-1 flex-col items-center justify-center">
                                                        <span className={`mb-4 grid aspect-square w-[58%] max-w-[132px] place-items-center rounded-full border ${selected ? 'border-lime-300/40 bg-lime-400/10 text-lime-300' : 'border-emerald-700/40 bg-emerald-900/40 text-emerald-300'}`}>
                                                            <GarmentSketch type={type} />
                                                        </span>
                                                        <span className="max-w-full truncate text-lg font-extrabold text-white">{type}</span>
                                                        <span className="mt-1 text-sm text-lime-300">Base ₹{Number(prices[type]?.basePrice || 0).toLocaleString('en-IN')}</span>
                                                    </div>
                                                    <span className={`flex min-h-11 items-center justify-center rounded-xl px-3 text-sm font-bold ${selected ? 'border border-emerald-700/50 bg-black/20 text-lime-200' : 'bg-lime-400 text-emerald-950'}`}>
                                                        {selected ? '✓ Added · tap to remove' : '+ Add outfit'}
                                                    </span>
                                                </button>
                                            )
                                        })}
                                    </div>
                                    {form.garments.length > 0 && (
                                        <div className="flex flex-wrap gap-1.5 px-3 sm:px-0" aria-label="Selected outfits">
                                            {form.garments.map((garment:any) => (
                                                <button key={garment.type} type="button" onClick={() => goToGarment(garmentTypes.indexOf(garment.type))} className="rounded-full border border-emerald-700/40 bg-emerald-950/40 px-2.5 py-1 text-[11px] font-semibold text-lime-200">
                                                    {garment.type} · ₹{Number(garment.serviceCharge || 0).toLocaleString('en-IN')}
                                                </button>
                                            ))}
                                        </div>
                                    )}
                                </div>
                            ) : <p className="text-xs text-emerald-300">No outfits configured yet. Add garment prices in the Prices tab first.</p>}

                            {/* Per-garment add-ons + service charge override */}
                            {form.garments.length > 0 && (
                                <div className="mt-4 space-y-3">
                                    {form.garments.map((garment:any) => {
                                        const config = prices[garment.type]
                                        const hasAddons = config?.addons && Object.keys(config.addons).length > 0
                                        const measurementFields = getGarmentMeasurementFields(garment.type)
                                        return (
                                            <div key={garment.type} className="bg-emerald-950/50 border border-emerald-800/30 rounded-2xl p-3 space-y-3">
                                                <p className="text-xs font-bold text-lime-200">✂️ {garment.type}</p>
                                                <details>
                                                    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-2 rounded-xl border border-emerald-800/40 bg-black/20 px-3 py-2 text-base font-bold text-lime-200">
                                                        <span>Customize {garment.type} <span className="block text-sm font-normal text-emerald-300">Sizes, fabric, extras</span></span>
                                                        <span className="text-emerald-300">＋</span>
                                                    </summary>
                                                    <div className="mt-3 space-y-3">
                                                {hasAddons && (
                                                    <div>
                                                        <p className="text-[10px] text-emerald-300 mb-1.5">Add-ons</p>
                                                        <div className="flex flex-wrap gap-2">
                                                            {Object.entries(config.addons).map(([name, price]:any) => (
                                                                <button
                                                                    key={name}
                                                                    onClick={() => toggleAddon(garment.type, name)}
                                                                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                                                                        garment.addons.includes(name)
                                                                            ? 'bg-lime-400 text-white'
                                                                            : 'bg-emerald-900/20 text-lime-300 border border-emerald-800/30 hover:border-emerald-600/50'
                                                                    }`}
                                                                >
                                                                    {name} +₹{price}
                                                                </button>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}
                                                <div>
                                                    <label className="mb-1 block text-sm text-emerald-200">Service Charge (₹)</label>
                                                    <input
                                                        type="number"
                                                        value={garment.serviceCharge}
                                                        onChange={e => updateServiceCharge(garment.type, e.target.value)}
                                                        className={F}
                                                    />
                                                </div>
                                                {measurementFields.length > 0 && (
                                                    <div className="border-t border-emerald-800/40 pt-3">
                                                        <div className="mb-2 flex items-center justify-between gap-2">
                                                            <p className="text-sm font-bold text-lime-300">{garment.type} measurements</p>
                                                            {form.customerId && measurementFields.some((field:string) => garment.measurements?.[field]) && (
                                                                <span className="text-[10px] text-emerald-300">Customer sizes prefilled</span>
                                                            )}
                                                        </div>
                                                        <div className="grid grid-cols-2 gap-2">
                                                            {measurementFields.map((field:string) => (
                                                                <label key={field} className="min-w-0">
                                                                    <span className="mb-1 block text-sm text-emerald-200">{field} (in)</span>
                                                                    <input
                                                                        type="number"
                                                                        step="0.5"
                                                                        value={garment.measurements?.[field] || ''}
                                                                        onChange={event => updateGarmentMeasurement(garment.type, field, event.target.value)}
                                                                        className={F}
                                                                        placeholder="—"
                                                                    />
                                                                </label>
                                                            ))}
                                                        </div>
                                                    </div>
                                                )}

                                                <div className="space-y-2 border-t border-emerald-800/40 pt-3">
                                                    <p className="text-sm font-bold text-lime-300">Fabric for {garment.type}</p>
                                                    {garment.customerFabricSaleId ? (
                                                        <div className="flex min-h-11 items-center justify-between gap-2 rounded-xl border border-emerald-700/40 bg-emerald-950/60 px-3 py-2">
                                                            <span className="min-w-0 truncate text-sm text-white">Customer fabric: {garment.fabricName || 'Previously recorded fabric'}</span>
                                                            <button type="button" onClick={() => updateGarment(garment.type, { customerFabricSaleId: null, fabricName: '', fabricMeters: '', fabricRevenue: 0, fabricSource: '' })} className="shrink-0 text-xs font-bold text-red-300">Clear</button>
                                                        </div>
                                                    ) : (
                                                        <FabricPicker
                                                            fabrics={fcFabrics || []}
                                                            value={garment.fabricId || ''}
                                                            onChange={(id:any) => handleFabricSelect(garment.type, id)}
                                                        />
                                                    )}
                                                    {!garment.fabricId && !garment.customerFabricSaleId && (
                                                        <input
                                                            value={garment.fabricName || ''}
                                                            onChange={event => updateGarment(garment.type, { fabricName: event.target.value, fabricSource: 'unstocked' })}
                                                            placeholder="Fabric name if it is not in FC stock"
                                                            className={F}
                                                        />
                                                    )}
                                                    {garment.fabricName && (
                                                        <div className="grid grid-cols-2 gap-2">
                                                            <label className="min-w-0">
                                                                <span className="mb-1 block text-sm text-lime-300">Meters used</span>
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    step="0.25"
                                                                    value={garment.fabricMeters || ''}
                                                                    onChange={event => handleGarmentFabricMeters(garment.type, event.target.value)}
                                                                    placeholder="Not measured yet"
                                                                    className={F}
                                                                />
                                                            </label>
                                                            <label className="min-w-0">
                                                                <span className="mb-1 block text-sm text-emerald-200">Sell / meter (₹)</span>
                                                                <input
                                                                    type="number"
                                                                    min="0"
                                                                    value={garment.fabricSellPerMeter || ''}
                                                                    readOnly={Number((fcFabrics || []).find((item:any) => item.id === garment.fabricId)?.sellingPrice) > 0}
                                                                    onChange={event => handleGarmentFabricSell(garment.type, event.target.value)}
                                                                    placeholder="0"
                                                                    className={F}
                                                                />
                                                            </label>
                                                        </div>
                                                    )}
                                                    <div className="rounded-xl border border-dashed border-emerald-700/60 bg-black/20 p-3">
                                                        {garment.fabricPhotoUrl ? (
                                                            <div className="flex items-center gap-3">
                                                                <img src={garment.fabricPhotoUrl} alt={`${garment.type} fabric`} className="h-16 w-16 rounded-lg object-cover" />
                                                                <div className="min-w-0 flex-1">
                                                                    <p className="text-xs font-semibold text-emerald-100">Fabric photo attached</p>
                                                                    <button type="button" onClick={() => updateGarment(garment.type, { fabricPhotoUrl: '' })} className="mt-1 text-xs font-bold text-red-300">Remove photo</button>
                                                                </div>
                                                            </div>
                                                        ) : (
                                                            <label className="flex min-h-12 cursor-pointer items-center justify-center gap-2 rounded-lg px-2 text-center text-base font-bold text-lime-200 hover:bg-emerald-950/70">
                                                                <span>{photoUploading[garment.type] ? 'Uploading photo…' : '📷 Take fabric photo'}</span>
                                                                <input type="file" accept="image/*" capture="environment" className="sr-only" disabled={photoUploading[garment.type]} onChange={event => void captureFabricPhoto(garment.type, event)} />
                                                            </label>
                                                        )}
                                                        {photoErrors[garment.type] && <p className="mt-2 text-xs text-red-300">{photoErrors[garment.type]}</p>}
                                                        {!garment.fabricId && !garment.customerFabricSaleId && <p className="mt-2 text-[10px] text-emerald-300">For fabric not yet stocked, add its name and photo. It will stay attached to this garment.</p>}
                                                        {garment.fabricId && !parseFloat(garment.fabricMeters) && <p className="mt-2 text-[10px] text-amber-300">Stock deduction is pending until meters are entered. The photo and fabric choice are still saved.</p>}
                                                    </div>
                                                </div>
                                                    </div>
                                                </details>
                                            </div>
                                        )
                                    })}
                                </div>
                            )}
                        </Section>

                        {/* ── Schedule ── */}
                        <Section title="Due date">
                            <input type="date" value={form.dueDate} onChange={e => set('dueDate', e.target.value)} className={F} />
                            <details className="mt-2">
                                <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between rounded-xl px-2 text-xs font-semibold text-emerald-200">
                                    <span>Set a trial date <span className="font-normal text-emerald-400">(optional)</span></span>
                                    <span>＋</span>
                                </summary>
                                <input type="date" value={form.trialDate} onChange={e => set('trialDate', e.target.value)} className={`${F} mt-2`} />
                            </details>
                        </Section>
                        </div>

                        {/* ── Payment ── */}
                        <div hidden={editing && editStep !== 'payment'}>
                        <details open={editing ? true : undefined} className="rounded-xl border border-emerald-800/40 bg-emerald-950/20 p-3">
                            <summary className="flex min-h-10 cursor-pointer list-none items-center justify-between text-sm font-bold text-lime-200">
                                <span>Payment & notes <span className="font-normal text-emerald-300">· Total ₹{netTotal.toLocaleString('en-IN')}</span></span>
                                <span>＋</span>
                            </summary>
                            <div className="mt-4 space-y-5">
                        <Section title="Payment summary">
                            {!editing && <div role="group" aria-label="Payment mode" className="mb-3 grid grid-cols-3 gap-2">
                                {['Cash','UPI','Card'].map(mode=><button key={mode} type="button" aria-pressed={form.paymentMode===mode} onClick={()=>set('paymentMode',mode)} className={`min-h-11 rounded-lg border px-3 text-sm font-bold ${form.paymentMode===mode ? 'border-lime-400 bg-lime-400 text-emerald-950' : 'border-emerald-700 text-emerald-200'}`}>{mode}</button>)}
                            </div>}
                            <div className="bg-emerald-950/50 rounded-2xl p-4 space-y-2 mb-3 border border-emerald-800/30">
                                {form.garments.map((g:any) => (
                                    <div key={g.type}>
                                        <BillRow label={g.type} value={parseFloat(g.serviceCharge) || 0} />
                                        {parseFloat(g.addonCharges) > 0 && (
                                            <BillRow label={`  + ${g.addons.join(', ')}`} value={parseFloat(g.addonCharges)} small />
                                        )}
                                    </div>
                                ))}
                                {parseFloat(form.fabricRevenue) > 0 && (
                                    <BillRow label="Fabric charges across garments" value={parseFloat(form.fabricRevenue)} />
                                )}
                                {form.items.map((item:any,index:number) => <BillRow key={`readymade-${index}`} label={`${item.itemName} × ${item.qty}`} value={Number(item.price)*Number(item.qty)} />)}
                                <div className="border-t border-emerald-800/30 pt-2">
                                    <BillRow label={hasDiscount(discount.selection) ? 'Subtotal' : 'Total Bill'} value={parseFloat(form.totalBill || 0)} bold />
                                </div>
                                {!editing && <DiscountCheckout order={discountCart} canManual={canManualDiscount} manualLimit={manualDiscountLimit} value={discount} onChange={setDiscount} />}
                                {!editing && <SareeStockPicker storeId={storeId} selectedBarcodes={form.items.flatMap((item: { barcodes?: string[] }) => item.barcodes || [])} onPick={scanReadymade} />}
                                {editing && Number(template?.discountTotal) > 0 && <p className="text-xs text-amber-200">This bill includes a saved discount. Charges are locked; cancel and recreate the order to reprice it. Payments and workflow can still be updated.</p>}
                            </div>
                            <label className="text-[10px] text-lime-300 mb-1 block">Advance Collected (₹)</label>
                            <input aria-label="Amount paid" type="number" min="0" value={form.advancePaid} onChange={e => handleAdvance(e.target.value)} className={F} placeholder="0" />
                            {editing && <div className="mt-3 space-y-3">
                                <label className="block text-xs text-lime-300">Total bill<input aria-label="Order total bill" type="number" min="0" step="0.01" value={form.totalBill} onChange={event => setForm((previous: any) => ({ ...previous, totalBill: event.target.value, balanceDue: Math.max(0, Number(event.target.value) - Number(previous.advancePaid || 0)) }))} className={F} /></label>
                                <label className="block text-xs text-lime-300">Payment method<select aria-label="Order payment method" value={form.paymentMode || 'Cash'} onChange={event => set('paymentMode', event.target.value)} className={F}>{['Cash','UPI','Card','Bank Transfer','Mixed'].map(mode => <option key={mode}>{mode}</option>)}</select></label>
                                {form.garments.map((garment: any, index: number) => <div key={index} className="grid grid-cols-2 gap-2">
                                    <label className="text-xs text-lime-300">{garment.type} stitching<input aria-label={`Stitching charge ${index + 1}`} type="number" min="0" value={garment.serviceCharge} onChange={event => updateGarment(garment.type, { serviceCharge: event.target.value })} className={F} /></label>
                                    <label className="text-xs text-lime-300">Add-on charges<input aria-label={`Add-on charge ${index + 1}`} type="number" min="0" value={garment.addonCharges} onChange={event => updateGarment(garment.type, { addonCharges: event.target.value })} className={F} /></label>
                                </div>)}
                            </div>}
                            {netBalance > 0 && (
                                <p className="text-sm text-orange-400 font-bold mt-2">
                                    Balance due at pickup: ₹{netBalance.toLocaleString('en-IN')}
                                </p>
                            )}
                        </Section>

                        {/* ── Notes ── */}
                        <Section title="Notes / Design Details">
                            <textarea
                                value={form.notes}
                                onChange={e => set('notes', e.target.value)}
                                className={F}
                                rows={3}
                                placeholder="Design details, special instructions, neck style, embroidery notes..."
                            />
                        </Section>
                            </div>
                        </details>
                        </div>
                    </div>
    )

    if (editing) return (
        <div role="dialog" aria-modal="true" aria-label={`Edit ${template?.orderNumber || 'order'}`} className="fixed inset-0 z-50 flex justify-center bg-black/90 sm:p-4">
            <div className="checkout-reference checkout-compact tailoring-checkout legacy-order-edit flex h-[100dvh] w-full max-w-3xl flex-col overflow-hidden border sm:h-[calc(100dvh-2rem)] sm:rounded-[2rem]">
                <header className="m-2 mb-0 flex shrink-0 items-center justify-between gap-3 rounded-[2rem] px-4 py-3 sm:m-3 sm:mb-0">
                    <div className="checkout-heading min-w-0"><p className="text-xs">{storeId.toUpperCase()} offline</p><h2 className="text-lg font-bold">Edit {template?.orderNumber || 'order'}</h2><span className="mt-1 block truncate text-sm" style={{ color: '#526e59' }}>{form.customerName || 'Customer'}{form.phone ? ` · ${form.phone}` : ''}</span></div>
                    <button type="button" aria-label="Close order editor" disabled={saving} onClick={onClose} className="min-h-11 rounded-xl border px-3 text-sm font-bold">Close</button>
                </header>
                <div className="product-progress">
                    <div className="product-progress-caption"><span>Edit progress</span><span>Step {editIndex + 1} of {editSteps.length}</span></div>
                    <div role="progressbar" aria-label="Edit progress" aria-valuemin={1} aria-valuemax={editSteps.length} aria-valuenow={editIndex + 1} className="product-progress-track"><span style={{ width: `${(editIndex + 1) / editSteps.length * 100}%` }} /></div>
                </div>
                <nav aria-label="Edit order sections" className="tailoring-flow-nav" style={{ gridTemplateColumns: 'repeat(3, minmax(0, 1fr))' }}>
                    {editSteps.map(([value, label], index) => <button key={value} type="button" aria-current={editStep === value ? 'step' : undefined} data-completed={index < editIndex || undefined} onClick={() => setEditStep(value)}>{`${String(index + 1).padStart(2, '0')} ${label}`}</button>)}
                </nav>
                <div className="checkout-content min-h-0 flex-1 overflow-y-auto overscroll-contain">
                    <div className="product-step-heading">
                        <span className="product-step-kicker">{String(editIndex + 1).padStart(2, '0')} / {editSteps[editIndex][1]}</span>
                        <div className="checkout-step-title"><h3>{editSteps[editIndex][2]}</h3></div>
                        <p>{editSteps[editIndex][3]}</p>
                    </div>
                    {body}
                </div>
                <footer className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-t">
                    <div className="min-w-0 text-sm" style={{ color: '#31573a' }}><strong className="block text-base" style={{ color: '#173e2c' }}>Total ₹{editTotal.toLocaleString('en-IN')}</strong><span className="block text-xs">Paid ₹{editPaid.toLocaleString('en-IN')} · Balance ₹{Math.max(0, editTotal - editPaid).toLocaleString('en-IN')}</span></div>
                    <div className="flex gap-2">
                        {editIndex > 0 && <button type="button" disabled={saving} onClick={() => setEditStep(editSteps[editIndex - 1][0])} className="min-h-11 rounded-xl border px-4 text-sm font-bold">Back</button>}
                        {editIndex < editSteps.length - 1 && <button type="button" disabled={saving} onClick={() => setEditStep(editSteps[editIndex + 1][0])} className="min-h-11 rounded-xl border px-4 text-sm font-bold">Next</button>}
                        <button type="button" onClick={handleSubmit} disabled={saving || form.garments.length === 0} className="checkout-primary-action min-h-11 rounded-xl border px-4 text-sm font-bold disabled:opacity-50">{saving ? 'Saving...' : 'Save order changes'}</button>
                    </div>
                </footer>
            </div>
            {scanningReadymades && <BarcodeScanner visible batchMode scannedCount={form.items.length} onScanned={scanReadymade} onClose={() => setScanningReadymades(false)} />}
        </div>
    )

    return (
        <div className="fixed inset-0 z-50 overflow-y-auto overscroll-contain bg-black/90">
            <div className="min-h-[100dvh] px-2 py-2 sm:min-h-screen sm:px-4 sm:py-6">
                <div className={`mx-auto min-h-[calc(100dvh-1rem)] max-w-2xl rounded-2xl border border-emerald-800/40 bg-gray-900 sm:min-h-0 sm:rounded-3xl`}>
                    {/* Header */}
                    <div className="flex justify-between items-center px-5 py-4 border-b border-emerald-900/40">
                        <h2 className="text-lg font-bold text-white">New Bill</h2>
                        <button aria-label="Close order editor" onClick={onClose} className="w-8 h-8 bg-emerald-900/50 rounded-xl text-lime-200 text-xl flex items-center justify-center hover:bg-emerald-800/50">×</button>
                    </div>

                    {body}
                    {/* Footer */}
                    <div className="sticky bottom-0 z-20 grid grid-cols-[auto_1fr] gap-2 border-t border-emerald-900/50 bg-gray-900/95 px-3 pt-3 pb-[calc(1rem+env(safe-area-inset-bottom))] backdrop-blur sm:px-5 sm:pb-5">
                        <button onClick={onClose} disabled={saving} className="min-h-11 rounded-xl bg-emerald-900/40 px-4 text-sm font-bold text-lime-300 transition hover:bg-emerald-900/70">Cancel</button>
                        <button
                            onClick={handleSubmit}
                            disabled={saving || form.garments.length === 0}
                            className="min-h-11 rounded-xl bg-lime-400 px-3 text-sm font-bold text-white shadow-lg transition-all hover:bg-lime-300 disabled:opacity-50"
                        >
                            {saving ? 'Saving...' : 'Save bill'}
                        </button>
                    </div>
                </div>
            </div>
            {scanningReadymades && <BarcodeScanner visible batchMode scannedCount={form.items.length} onScanned={scanReadymade} onClose={() => setScanningReadymades(false)} />}
        </div>
    )
}

function Section({ title, children }: any) {
    return (
        <div>
            <p className="text-xs font-bold text-lime-300 uppercase tracking-wide mb-3">{title}</p>
            {children}
        </div>
    )
}

function BillRow({ label, value, bold, small }: any) {
    return (
        <div className="flex justify-between items-center">
            <span className={`${small ? 'text-[10px] text-emerald-300' : bold ? 'text-sm text-white font-bold' : 'text-xs text-lime-300'}`}>{label}</span>
            <span className={`font-bold ${small ? 'text-[10px] text-lime-300' : bold ? 'text-sm text-white' : 'text-xs text-emerald-100'}`}>
                ₹{value.toLocaleString('en-IN')}
            </span>
        </div>
    )
}
