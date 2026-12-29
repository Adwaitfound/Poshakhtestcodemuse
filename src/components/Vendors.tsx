'use client'
/* eslint-disable @typescript-eslint/no-unused-vars */

import { useState, useMemo, useEffect } from 'react'
import { Plus, X } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { generatePlaceholderImage, parsePrice, calculateActualCost, STOCK_BREAKDOWN_TEMPLATE, FABRICS_TABLE } from '@/lib/utils'
import { useNotification } from '@/context/NotificationProvider'
import ImageSelect from './ImageSelect'
import { useImageMap } from '@/lib/useImageMap'

// ─── Types ────────────────────────────────────────────────────────────────────

interface InventoryItem {
    id: string
    type?: string
    name?: string
    image_url?: string
    imageUrl?: string
    current_length?: number | string
    currentLength?: number | string
    cost_per_meter?: number | string
    costPerMeter?: number | string
    location?: string
    linked_vendors?: string[]
    linkedVendors?: string[]
    vendor_id?: string
    vendorId?: string
    vendor_name?: string
    vendorName?: string
    [key: string]: unknown
}

interface Vendor {
    id: string
    name?: string
    contact_person?: string
    contactPerson?: string
    phone?: string
    email?: string
    address?: string
    payment_terms?: string
    paymentTerms?: string
    lead_time_days?: number | string
    leadTimeDays?: number | string
    notes?: string
    [key: string]: unknown
}

interface VendorOrder {
    id: string
    vendor_id?: string
    vendorId?: string
    vendor_name?: string
    vendorName?: string
    fabric_name?: string
    fabricName?: string
    fabric_id?: string | null
    fabricId?: string | null
    quantity_meters?: number | string
    quantityMeters?: number | string
    cost_per_meter?: number | string
    costPerMeter?: number | string
    total_cost?: number | string
    totalCost?: number | string
    status?: string
    eta_date?: string
    etaDate?: string
    eta_days?: number | string
    etaDays?: number | string
    reminder_date?: string
    reminderDate?: string
    notes?: string
    stock_updated?: boolean
    stockUpdated?: boolean
    placed_at?: string | { toDate?: () => Date }
    placedAt?: string | { toDate?: () => Date }
    received_at?: string
    receivedAt?: string
    cancelled_at?: string
    cancelledAt?: string
}

interface VendorWithStats extends Vendor {
    totalFabrics: number
    totalValue: number
    totalMeters: number
    lowStockFabrics: InventoryItem[]
    primaryFabric: InventoryItem | undefined
    avgCostPerMeter: number
}

interface UserProfile {
    name?: string
    email?: string
    role?: string
}

interface VendorsProps {
    vendors?: Vendor[]
    inventoryItems?: InventoryItem[]
    onDataChanged?: () => Promise<void>
    userProfile?: UserProfile | null
}

interface VendorForm {
    name: string
    contactPerson: string
    phone: string
    email: string
    address: string
    paymentTerms: string
    leadTimeDays: string
    notes: string
}

interface FabricForm {
    name: string
    totalLength: string
    costPerMeter: string
    lengthRequiredPerOutfit: string
    transportCost: string
    otherCosts: string
    location: string
    invoiceNumber: string
    purchaseDate: string
}

interface OrderForm {
    fabricName: string
    fabricId: string
    quantityMeters: string
    costPerMeter: string
    status: string
    etaDate: string
    etaDays: string
    notes: string
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

function parseDateValue(value: unknown): Date | null {
    if (!value) return null
    if (typeof value === 'object' && value !== null && 'toDate' in value && typeof (value as { toDate: () => Date }).toDate === 'function') {
        return (value as { toDate: () => Date }).toDate()
    }
    const d = new Date(value as string)
    return Number.isNaN(d.getTime()) ? null : d
}

function getLinkedVendors(item: InventoryItem): string[] {
    const lv = item.linked_vendors || item.linkedVendors
    return Array.isArray(lv) ? lv : []
}

function isMissingColumnError(error: unknown): boolean {
    const msg = (error as { message?: string })?.message?.toLowerCase() || ''
    return msg.includes('column') || msg.includes('schema cache') || msg.includes('could not find')
}

function getMissingColumnFromError(error: unknown): string | null {
    const message = (error as { message?: string })?.message || ''
    const quoted = message.match(/'([^']+)'\s+column/i)
    if (quoted?.[1]) return quoted[1]
    const pgStyle = message.match(/column\s+"([^"]+)"/i)
    if (pgStyle?.[1]) return pgStyle[1]
    return null
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function Vendors({
    vendors = [],
    inventoryItems = [],
    onDataChanged,
    userProfile,
}: VendorsProps) {
    const [showAddVendor, setShowAddVendor] = useState(false)
    const [selectedVendor, setSelectedVendor] = useState<Vendor | null>(null)
    const [editingVendor, setEditingVendor] = useState<Vendor | null>(null)
    const [searchTerm, setSearchTerm] = useState('')
    const [showAddFabric, setShowAddFabric] = useState(false)
    const [fabricForm, setFabricForm] = useState<FabricForm>({
        name: '', totalLength: '', costPerMeter: '', lengthRequiredPerOutfit: '',
        transportCost: '', otherCosts: '', location: '', invoiceNumber: '', purchaseDate: ''
    })
    const [existingFabricId, setExistingFabricId] = useState('')
    const [vendorOrders, setVendorOrders] = useState<Record<string, VendorOrder[]>>({})
    const [orderForm, setOrderForm] = useState<OrderForm>({
        fabricName: '', fabricId: '', quantityMeters: '', costPerMeter: '', status: 'Placed', etaDate: '', etaDays: '', notes: ''
    })
    const [editingPoId, setEditingPoId] = useState<string | null>(null)
    const { notify } = useNotification()
    const imageMap = useImageMap()

    const [vendorForm, setVendorForm] = useState<VendorForm>({
        name: '',
        contactPerson: '',
        phone: '',
        email: '',
        address: '',
        paymentTerms: 'Cash',
        leadTimeDays: '',
        notes: ''
    })

    const vendorStats = useMemo<VendorWithStats[]>(() => {
        return vendors.map(vendor => {
            const vendorFabricList = inventoryItems.filter(item =>
                item?.type === 'fabric' && getLinkedVendors(item).includes(vendor.id)
            )
            const totalFabrics = vendorFabricList.length
            const totalValue = vendorFabricList.reduce((sum: number, fabric) => {
                const currentLength = parsePrice(fabric.current_length ?? fabric.currentLength)
                const costPerMeter = parsePrice(fabric.cost_per_meter ?? fabric.costPerMeter)
                return sum + (currentLength * costPerMeter)
            }, 0)
            const totalMeters = vendorFabricList.reduce((sum: number, fabric) =>
                sum + parsePrice(fabric.current_length ?? fabric.currentLength), 0)
            const lowStockFabrics = vendorFabricList.filter(f =>
                (parseFloat(String(f.current_length ?? f.currentLength)) || 0) <= 10
            )
            const primaryFabric = vendorFabricList
                .sort((a, b) =>
                    (parseFloat(String(a.current_length ?? a.currentLength)) || 0) -
                    (parseFloat(String(b.current_length ?? b.currentLength)) || 0)
                )[0]

            return {
                ...vendor,
                totalFabrics,
                totalValue,
                totalMeters,
                lowStockFabrics,
                primaryFabric,
                avgCostPerMeter: totalMeters > 0 ? totalValue / totalMeters : 0,
            }
        })
    }, [vendors, inventoryItems])

    const vendorFabrics = useMemo(() => {
        const items = Array.isArray(inventoryItems) ? inventoryItems : []
        if (!selectedVendor) return []
        return items.filter(item =>
            item?.type === 'fabric' && getLinkedVendors(item).includes(selectedVendor.id)
        )
    }, [inventoryItems, selectedVendor])

    const allFabrics = useMemo(() => {
        const items = Array.isArray(inventoryItems) ? inventoryItems : []
        return items.filter(item => item?.type === 'fabric')
    }, [inventoryItems])

    const vendorPriceStats = useMemo(() => {
        if (!selectedVendor) return null
        const list = vendorOrders[selectedVendor.id] || []
        if (!list.length) return null
        const prices = list
            .map(po => parsePrice(po.cost_per_meter ?? po.costPerMeter))
            .filter(v => v > 0)
        if (!prices.length) return null
        const lastPrice = prices[0]
        const avg = prices.reduce((s: number, v) => s + v, 0) / prices.length
        const best = Math.min(...prices)
        const worst = Math.max(...prices)
        const deltaPercent = avg ? ((lastPrice - avg) / avg) * 100 : 0
        return { lastPrice, avg, best, worst, deltaPercent }
    }, [vendorOrders, selectedVendor])

    const etaPreview = useMemo(() => {
        if (orderForm.etaDate) return orderForm.etaDate
        const days = parseInt(orderForm.etaDays || String(selectedVendor?.lead_time_days ?? selectedVendor?.leadTimeDays ?? 0), 10)
        if (!days) return ''
        const d = new Date()
        d.setDate(d.getDate() + days)
        return d.toISOString().slice(0, 10)
    }, [orderForm.etaDate, orderForm.etaDays, selectedVendor])

    const filteredVendors = useMemo(() => {
        if (!searchTerm) return vendorStats
        const term = searchTerm.toLowerCase()
        return vendorStats.filter(v =>
            v.name?.toLowerCase().includes(term) ||
            (v.contact_person ?? v.contactPerson)?.toLowerCase().includes(term) ||
            v.phone?.includes(term)
        )
    }, [vendorStats, searchTerm])

    // Summarise a list of POs for a single vendor: spend, meters, status counts.
    const summarisePOs = (list: VendorOrder[]) => {
        const summary = {
            total: list.length,
            pending: 0,
            received: 0,
            cancelled: 0,
            pendingSpend: 0,
            receivedSpend: 0,
            totalSpend: 0,
            metersIncoming: 0,
            metersReceived: 0,
            lastOrderAt: null as Date | null,
        }
        for (const po of list) {
            const qty = parsePrice(po.quantity_meters ?? po.quantityMeters)
            const cpm = parsePrice(po.cost_per_meter ?? po.costPerMeter)
            const value = parsePrice(po.total_cost ?? po.totalCost) || (qty * cpm)
            const placedRaw = po.placed_at ?? po.placedAt
            const placed = typeof placedRaw === 'string'
                ? new Date(placedRaw)
                : (placedRaw && typeof placedRaw === 'object' && 'toDate' in placedRaw && placedRaw.toDate)
                    ? placedRaw.toDate()
                    : null
            if (placed && !isNaN(placed.getTime())) {
                if (!summary.lastOrderAt || placed > summary.lastOrderAt) summary.lastOrderAt = placed
            }
            if (po.status === 'Cancelled') {
                summary.cancelled += 1
            } else if (po.status === 'Received') {
                summary.received += 1
                summary.receivedSpend += value
                summary.metersReceived += qty
                summary.totalSpend += value
            } else {
                summary.pending += 1
                summary.pendingSpend += value
                summary.metersIncoming += qty
                summary.totalSpend += value
            }
        }
        return summary
    }

    const dashboardSummary = useMemo(() => {
        const totalVendors = vendorStats.length
        const totalFabrics = vendorStats.reduce((sum: number, v) => sum + (v.totalFabrics || 0), 0)
        const lowStock = vendorStats.reduce((sum: number, v) => sum + (v.lowStockFabrics?.length || 0), 0)
        const allOrders = Object.values(vendorOrders || {}).reduce((arr: VendorOrder[], list) => arr.concat(list || []), [])
        const s = summarisePOs(allOrders)
        return {
            totalVendors,
            totalFabrics,
            lowStock,
            pendingOrders: s.pending,
            pendingSpend: s.pendingSpend,
            metersIncoming: s.metersIncoming,
            totalSpend: s.totalSpend,
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [vendorStats, vendorOrders])

    const unlinkedFabrics = useMemo(() => {
        const list = Array.isArray(inventoryItems) ? inventoryItems : []
        return list.filter(item => item?.type === 'fabric')
    }, [inventoryItems])

    // ─── DB helpers ───────────────────────────────────────────────────────────

    const applyInventoryReceipt = async (fabricId: string, qty: number) => {
        if (!fabricId || !qty || qty <= 0) return
        const { data: current } = await supabase
            .from(FABRICS_TABLE)
            .select('currentLength')
            .eq('id', fabricId)
            .single()
        const newLength = (parseFloat(String((current as { currentLength?: string | number } | null)?.currentLength || 0)) + qty)
        await supabase
            .from(FABRICS_TABLE)
            .update({ currentLength: newLength, totalLength: newLength, updatedAt: new Date().toISOString() })
            .eq('id', fabricId)
    }

    const loadVendorOrders = async (vendorId: string) => {
        try {
            const { data, error } = await supabase
                .from('vendor_orders')
                .select('*')
                .eq('vendorId', vendorId)
                .order('placedAt', { ascending: false })
            if (error) throw error
            setVendorOrders(prev => ({ ...prev, [vendorId]: (data as VendorOrder[]) || [] }))
        } catch (error) {
            console.error('Error loading vendor orders:', error)
            notify.error('Failed to load vendor orders')
        }
    }

    // Load ALL vendor POs on mount so the dashboard KPIs and per-tile badges
    // (spend, incoming meters, pending count) are accurate before any tile is clicked.
    const loadAllVendorOrders = async () => {
        try {
            const { data, error } = await supabase
                .from('vendor_orders')
                .select('*')
                .order('placedAt', { ascending: false })
            if (error) throw error
            const byVendor: Record<string, VendorOrder[]> = {}
            for (const row of (data || []) as VendorOrder[]) {
                const vid = (row.vendor_id ?? row.vendorId) as string | undefined
                if (!vid) continue
                if (!byVendor[vid]) byVendor[vid] = []
                byVendor[vid].push(row)
            }
            setVendorOrders(byVendor)
        } catch (error) {
            console.error('Error loading all vendor orders:', error)
        }
    }

    useEffect(() => {
        loadAllVendorOrders()
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [])

    const resetVendorForm = () => setVendorForm({
        name: '', contactPerson: '', phone: '', email: '',
        address: '', paymentTerms: 'Cash', leadTimeDays: '', notes: ''
    })

    const startAddVendor = () => {
        setEditingVendor(null)
        resetVendorForm()
        setShowAddVendor(true)
    }

    // ─── Handlers ─────────────────────────────────────────────────────────────

    const handleSaveVendor = async (e: React.FormEvent) => {
        e.preventDefault()
        try {
            const adaptiveVendorWrite = async (
                mode: 'insert' | 'update',
                payload: Record<string, unknown>,
                vendorId?: string,
            ) => {
                const workingPayload: Record<string, unknown> = { ...payload }
                const maxRetries = Object.keys(workingPayload).length + 2

                for (let i = 0; i < maxRetries; i++) {
                    const op = mode === 'insert'
                        ? supabase.from('vendors').insert(workingPayload)
                        : supabase.from('vendors').update(workingPayload).eq('id', vendorId as string)
                    const { error } = await op
                    if (!error) return

                    if (!isMissingColumnError(error)) throw error
                    const missingColumn = getMissingColumnFromError(error)
                    if (!missingColumn || !(missingColumn in workingPayload)) throw error

                    delete workingPayload[missingColumn]
                    if (!Object.keys(workingPayload).length) throw error
                }

                throw new Error('Unable to save vendor after schema compatibility retries')
            }

            const nowIso = new Date().toISOString()
            const payload: Record<string, unknown> = {
                name: vendorForm.name.trim(),
                phone: vendorForm.phone,
                email: vendorForm.email,
                address: vendorForm.address,
                notes: vendorForm.notes,
                contactPerson: vendorForm.contactPerson,
                contact_person: vendorForm.contactPerson,
                paymentTerms: vendorForm.paymentTerms,
                payment_terms: vendorForm.paymentTerms,
                leadTimeDays: vendorForm.leadTimeDays ? parseInt(vendorForm.leadTimeDays) : null,
                lead_time_days: vendorForm.leadTimeDays ? parseInt(vendorForm.leadTimeDays) : null,
            }

            if (editingVendor) {
                await adaptiveVendorWrite('update', {
                    ...payload,
                    updatedAt: nowIso,
                    updated_at: nowIso,
                }, editingVendor.id)
                notify.success(`✅ Vendor "${vendorForm.name}" updated`)
            } else {
                await adaptiveVendorWrite('insert', {
                    id: crypto.randomUUID(),
                    ...payload,
                    createdAt: nowIso,
                    created_at: nowIso,
                    createdBy: userProfile?.email || 'Unknown',
                    created_by: userProfile?.email || 'Unknown',
                })
                notify.success(`✅ Vendor "${vendorForm.name}" added successfully!`)
            }
            resetVendorForm()
            setEditingVendor(null)
            setShowAddVendor(false)
            if (onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Error saving vendor:', error)
            notify.error('Failed to save vendor: ' + (error as Error).message)
        }
    }

    const handleAddFabricFromVendor = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!fabricForm.name.trim()) { notify.error('Fabric name is required'); return }
        if (!fabricForm.totalLength || parseFloat(fabricForm.totalLength) <= 0) { notify.error('Total length must be greater than 0'); return }
        if (!fabricForm.costPerMeter || parseFloat(fabricForm.costPerMeter) <= 0) { notify.error('Cost per meter must be greater than 0'); return }

        try {
            const imgUrl = generatePlaceholderImage(fabricForm.name, ['2e7d32', '1565c0', 'f57c00', 'c2185b'][Math.floor(Math.random() * 4)])
            const baseCost = parseFloat(fabricForm.costPerMeter) || 0
            const transport = parseFloat(fabricForm.transportCost) || 0
            const other = parseFloat(fabricForm.otherCosts) || 0
            const totalLength = parseFloat(fabricForm.totalLength) || 1

            const { error } = await supabase
                .from(FABRICS_TABLE)
                .insert({
                    name: fabricForm.name.trim(),
                    type: 'fabric',
                    vendorId: selectedVendor!.id,
                    vendorName: selectedVendor!.name,
                    linkedVendors: [selectedVendor!.id],
                    totalLength: parsePrice(fabricForm.totalLength),
                    currentLength: parsePrice(fabricForm.totalLength),
                    unit: 'meters',
                    costPerMeter: baseCost,
                    lengthRequiredPerOutfit: parsePrice(fabricForm.lengthRequiredPerOutfit),
                    transportCost: transport,
                    otherCosts: other,
                    actualCostPerMeter: calculateActualCost(fabricForm.costPerMeter, fabricForm.transportCost, fabricForm.otherCosts, fabricForm.totalLength),
                    location: fabricForm.location || '',
                    invoiceNumber: fabricForm.invoiceNumber || '',
                    purchaseDate: fabricForm.purchaseDate || null,
                    currentOrderStatus: 'None',
                    imageUrl: imgUrl,
                    stockBreakdown: { ...STOCK_BREAKDOWN_TEMPLATE },
                    createdAt: new Date().toISOString(),
                    createdBy: userProfile?.email || 'Unknown',
                })
            if (error) throw error

            notify.success(`✅ Fabric "${fabricForm.name}" added for ${selectedVendor!.name}!`)
            setFabricForm({
                name: '', totalLength: '', costPerMeter: '', lengthRequiredPerOutfit: '',
                transportCost: '', otherCosts: '', location: '', invoiceNumber: '', purchaseDate: ''
            })
            setShowAddFabric(false)
            if (onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Error adding fabric:', error)
            notify.error('Failed to add fabric: ' + (error as Error).message)
        }
    }

    const handleLinkFabric = async (fabricId: string, vendorId: string) => {
        if (!fabricId || !vendorId) return
        try {
            const fabricDoc = inventoryItems.find(f => f.id === fabricId)
            const currentVendors = [...getLinkedVendors(fabricDoc || {} as InventoryItem)]
            if (!currentVendors.includes(vendorId)) currentVendors.push(vendorId)
            const { error } = await supabase
                .from(FABRICS_TABLE)
                .update({ linkedVendors: currentVendors, updatedAt: new Date().toISOString() })
                .eq('id', fabricId)
            if (error) {
                if (!isMissingColumnError(error)) throw error
                const { error: retryError } = await supabase
                    .from(FABRICS_TABLE)
                    .update({ linked_vendors: currentVendors, updated_at: new Date().toISOString() })
                    .eq('id', fabricId)
                if (retryError) throw retryError
            }
            notify.success('✅ Fabric linked to vendor')
            setExistingFabricId('')
            if (onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Error linking fabric:', error)
            notify.error('Failed to link fabric: ' + (error as Error).message)
        }
    }

    const handleAddVendorOrder = async (e: React.FormEvent) => {
        e.preventDefault()
        if (!selectedVendor) { notify.error('Select a vendor first'); return }
        if (orderForm.fabricId && !orderForm.fabricName.trim()) {
            const linked = vendorFabrics.find(f => f.id === orderForm.fabricId)
            if (linked) orderForm.fabricName = linked.name || ''
        }
        if (!orderForm.fabricName.trim()) { notify.error('Fabric name is required'); return }
        if (!orderForm.quantityMeters || parseFloat(orderForm.quantityMeters) <= 0) { notify.error('Quantity must be greater than 0'); return }
        if (!orderForm.costPerMeter || parseFloat(orderForm.costPerMeter) <= 0) { notify.error('Cost per meter must be greater than 0'); return }

        try {
            const quantity = parseFloat(orderForm.quantityMeters)
            const costPerMeter = parseFloat(orderForm.costPerMeter)
            const fallbackLead = parseInt(String(selectedVendor?.lead_time_days ?? selectedVendor?.leadTimeDays ?? 0), 10)
            const etaDays = parseInt(orderForm.etaDays || String(fallbackLead) || '0', 10)
            const autoEta = orderForm.etaDate || (etaDays > 0 ? (() => {
                const d = new Date()
                d.setDate(d.getDate() + etaDays)
                return d.toISOString().slice(0, 10)
            })() : '')
            let needsRefresh = false

            if (editingPoId) {
                const existingList = vendorOrders[selectedVendor.id] || []
                const existing = existingList.find(po => po.id === editingPoId)
                const wasStocked = existing?.stock_updated ?? existing?.stockUpdated

                const payload: Record<string, unknown> = {
                    fabricName: orderForm.fabricName.trim(),
                    fabricId: orderForm.fabricId || null,
                    quantityMeters: quantity,
                    costPerMeter: costPerMeter,
                    totalCost: quantity * costPerMeter,
                    status: orderForm.status,
                    etaDate: autoEta || null,
                    etaDays: etaDays || null,
                    reminderDate: autoEta || null,
                    notes: orderForm.notes || null,
                    updatedAt: new Date().toISOString(),
                }

                if (orderForm.status === 'Received' && orderForm.fabricId && !wasStocked) {
                    await applyInventoryReceipt(orderForm.fabricId, quantity)
                    payload.stockUpdated = true
                    payload.receivedAt = new Date().toISOString()
                    needsRefresh = true
                } else {
                    payload.stockUpdated = wasStocked || false
                }

                const { error } = await supabase
                    .from('vendor_orders')
                    .update(payload)
                    .eq('id', editingPoId)
                if (error) throw error
                notify.success('✅ Purchase order updated')
            } else {
                const payload: Record<string, unknown> = {
                    vendorId: selectedVendor.id,
                    vendorName: selectedVendor.name,
                    fabricName: orderForm.fabricName.trim(),
                    fabricId: orderForm.fabricId || null,
                    quantityMeters: quantity,
                    costPerMeter: costPerMeter,
                    totalCost: quantity * costPerMeter,
                    status: orderForm.status,
                    etaDate: autoEta || null,
                    etaDays: etaDays || null,
                    reminderDate: autoEta || null,
                    notes: orderForm.notes || null,
                    placedAt: new Date().toISOString(),
                    createdBy: userProfile?.email || 'Unknown',
                    stockUpdated: false,
                }

                if (orderForm.status === 'Received' && orderForm.fabricId) {
                    await applyInventoryReceipt(orderForm.fabricId, quantity)
                    payload.stockUpdated = true
                    payload.receivedAt = new Date().toISOString()
                    needsRefresh = true
                }

                const { error } = await supabase.from('vendor_orders').insert(payload)
                if (error) throw error
                notify.success('✅ Purchase order recorded')
            }

            setOrderForm({ fabricName: '', fabricId: '', quantityMeters: '', costPerMeter: '', status: 'Placed', etaDate: '', etaDays: '', notes: '' })
            setEditingPoId(null)
            await loadVendorOrders(selectedVendor.id)
            if (needsRefresh && onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Error adding vendor order:', error)
            notify.error('Failed to add purchase order: ' + (error as Error).message)
        }
    }

    const handleMarkOrderReceived = async (po: VendorOrder) => {
        const fabricId = po.fabric_id ?? po.fabricId
        if (!fabricId) { notify.error('Link this PO to an existing fabric to update stock'); return }
        const qty = parseFloat(String(po.quantity_meters ?? po.quantityMeters))
        if (!qty || qty <= 0) { notify.error('Invalid quantity for this PO'); return }
        if (po.stock_updated ?? po.stockUpdated) { notify.error('Inventory already updated for this PO'); return }

        try {
            await applyInventoryReceipt(fabricId, qty)
            const { error } = await supabase
                .from('vendor_orders')
                .update({ status: 'Received', receivedAt: new Date().toISOString(), stockUpdated: true })
                .eq('id', po.id)
            if (error) throw error
            notify.success('Inventory updated and PO marked received')
            const reloadId = (po.vendor_id ?? po.vendorId) || selectedVendor?.id
            if (reloadId) await loadVendorOrders(reloadId)
            if (onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Error marking PO received:', error)
            notify.error('Failed to update inventory for this PO')
        }
    }

    const handleCancelVendorOrder = async (po: VendorOrder) => {
        try {
            const fabricId = po.fabric_id ?? po.fabricId
            const qty = parseFloat(String(po.quantity_meters ?? po.quantityMeters)) || 0
            const wasStocked = po.stock_updated ?? po.stockUpdated
            const shouldRollback = wasStocked && fabricId && qty > 0

            if (shouldRollback && fabricId) {
                const { data: current } = await supabase
                    .from(FABRICS_TABLE)
                    .select('currentLength, totalLength')
                    .eq('id', fabricId)
                    .single()
                const curr = current as { currentLength?: number; totalLength?: number } | null
                await supabase
                    .from(FABRICS_TABLE)
                    .update({
                        currentLength: (parseFloat(String(curr?.currentLength || 0)) - qty),
                        totalLength: (parseFloat(String(curr?.totalLength || 0)) - qty),
                        updatedAt: new Date().toISOString(),
                    })
                    .eq('id', fabricId)
            }

            const { error } = await supabase
                .from('vendor_orders')
                .update({
                    status: 'Cancelled',
                    stockUpdated: shouldRollback ? false : wasStocked,
                    cancelledAt: new Date().toISOString(),
                })
                .eq('id', po.id)
            if (error) throw error

            notify.success(shouldRollback ? 'PO cancelled and inventory rolled back' : 'PO cancelled')
            const reloadId = (po.vendor_id ?? po.vendorId) || selectedVendor?.id
            if (reloadId) await loadVendorOrders(reloadId)
            if (shouldRollback && onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Error cancelling PO:', error)
            notify.error('Failed to cancel PO')
        }
    }

    const handleDeleteVendor = async (vendorId: string) => {
        const vendor = vendors.find(v => v.id === vendorId)
        const linkedFabrics = inventoryItems.filter(item =>
            item?.type === 'fabric' && (
                getLinkedVendors(item).includes(vendorId) ||
                item.vendorId === vendorId ||
                item.vendor_id === vendorId
            )
        )

        if (linkedFabrics.length > 0) {
            if (!confirm(`This vendor has ${linkedFabrics.length} linked fabric(s). Deleting will remove the vendor link. Continue?`)) return
        } else {
            if (!confirm(`Delete vendor "${vendor?.name}"?`)) return
        }

        try {
            for (const fabric of linkedFabrics) {
                const updated = getLinkedVendors(fabric).filter(v => v !== vendorId)
                const patch: Record<string, unknown> = { linkedVendors: updated, updatedAt: new Date().toISOString() }
                // Also clear the denormalized primary vendor fields if they pointed at this vendor
                if (fabric.vendorId === vendorId || fabric.vendor_id === vendorId) {
                    patch.vendorId = null
                    patch.vendorName = null
                }
                await supabase
                    .from(FABRICS_TABLE)
                    .update(patch)
                    .eq('id', fabric.id)
            }
            const { error } = await supabase.from('vendors').delete().eq('id', vendorId)
            if (error) throw error
            notify.success('Vendor deleted successfully')
            if (onDataChanged) await onDataChanged()
        } catch (error) {
            console.error('Error deleting vendor:', error)
            notify.error('Failed to delete vendor: ' + (error as Error).message)
        }
    }

    // ─── Render ───────────────────────────────────────────────────────────────

    return (
        <div className="space-y-6 fade-in pb-36">
            {/* Header */}
            <div className="flex justify-between items-center">
                <div>
                    <h2 className="px-dup-title">Vendor Management</h2>
                    <p className="text-sm text-lime-glow/70 mt-1">Track suppliers and fabric sources</p>
                </div>
                <button
                    onClick={startAddVendor}
                    className="bg-lime-glow text-emerald-pine px-4 py-2 rounded-xl font-bold text-sm flex items-center gap-2 shadow-lg hover:shadow-xl active:scale-95 transition-all"
                >
                    <Plus className="w-4 h-4" /> Add Vendor
                </button>
            </div>

            {/* Search */}
            <div className="relative">
                <input
                    className="w-full p-3 pl-10 bg-white rounded-xl border-2 border-lime-glow shadow-sm text-sm text-gray-900 placeholder-gray-400"
                    placeholder="Search vendors..."
                    value={searchTerm}
                    onChange={e => setSearchTerm(e.target.value)}
                />
                <span className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400">🔍</span>
            </div>

            {/* At-a-glance summary */}
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
                <div className="p-4 rounded-2xl bg-emerald-900/50 border border-lime-glow/30 shadow-sm">
                    <p className="text-[11px] uppercase text-lime-glow/70 font-bold">Vendors</p>
                    <p className="text-2xl font-extrabold text-white">{dashboardSummary.totalVendors}</p>
                </div>
                <div className="p-4 rounded-2xl bg-emerald-900/50 border border-lime-glow/30 shadow-sm">
                    <p className="text-[11px] uppercase text-lime-glow/70 font-bold">Linked Fabrics</p>
                    <p className="text-2xl font-extrabold text-white">{dashboardSummary.totalFabrics}</p>
                </div>
                <div className="p-4 rounded-2xl bg-amber-900/50 border border-amber-400/40 shadow-sm">
                    <p className="text-[11px] uppercase text-amber-200/80 font-bold">Low Stock (≤10m)</p>
                    <p className="text-2xl font-extrabold text-amber-100">{dashboardSummary.lowStock}</p>
                </div>
                <div className="p-4 rounded-2xl bg-indigo-900/40 border border-indigo-400/30 shadow-sm">
                    <p className="text-[11px] uppercase text-indigo-200/80 font-bold">Pending POs</p>
                    <p className="text-2xl font-extrabold text-white">{dashboardSummary.pendingOrders}</p>
                </div>
                <div className="p-4 rounded-2xl bg-orange-900/40 border border-orange-400/30 shadow-sm">
                    <p className="text-[11px] uppercase text-orange-200/80 font-bold">Incoming Fabric</p>
                    <p className="text-2xl font-extrabold text-orange-100">{dashboardSummary.metersIncoming.toFixed(0)}m</p>
                </div>
                <div className="p-4 rounded-2xl bg-rose-900/40 border border-rose-400/30 shadow-sm">
                    <p className="text-[11px] uppercase text-rose-200/80 font-bold">Pending Spend</p>
                    <p className="text-2xl font-extrabold text-rose-100">₹{(dashboardSummary.pendingSpend / 1000).toFixed(1)}k</p>
                </div>
            </div>

            {/* Vendor Square Grid — Instagram-style full-bleed carousel */}
            <div className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                {filteredVendors.map(vendor => {
                    const poList = vendorOrders[vendor.id] || []
                    const poSummary = summarisePOs(poList)
                    const pendingCount = poSummary.pending
                    const fabricCount = vendor.totalFabrics || 0
                    const vendorFabricList = inventoryItems.filter(item =>
                        item?.type === 'fabric' && getLinkedVendors(item).includes(vendor.id)
                    )
                    // Slides: all fabrics if any, otherwise a blank placeholder
                    const slides = vendorFabricList.length > 0 ? vendorFabricList : []

                    const openVendor = async () => {
                        const isSame = selectedVendor?.id === vendor.id
                        setSelectedVendor(isSame ? null : vendor)
                        if (!isSame) await loadVendorOrders(vendor.id)
                    }

                    return (
                        <div
                            key={vendor.id}
                            className="relative aspect-square rounded-2xl overflow-hidden shadow-md border-2 border-lime-glow/30 hover:border-lime-glow/60 transition-all cursor-pointer active:scale-[0.98] bg-emerald-950"
                            onClick={openVendor}
                        >
                            {/* Full-bleed horizontal snap carousel */}
                            <div
                                className="absolute inset-0 flex overflow-x-auto snap-x snap-mandatory"
                                style={{ scrollbarWidth: 'none' }}
                                onClick={e => e.stopPropagation()}
                                onClickCapture={openVendor}
                            >
                                {slides.length > 0 ? slides.map(f => {
                                    const imgSrc = imageMap[f.id] || (f.image_url || f.imageUrl) as string | undefined
                                    const meters = parseFloat(String(f.current_length ?? f.currentLength)) || 0
                                    const isLow = meters > 0 && meters <= 10
                                    return (
                                        <div key={f.id} className="relative flex-shrink-0 w-full h-full snap-center snap-always">
                                            {imgSrc ? (
                                                <img loading="lazy" src={imgSrc} alt={f.name} className="w-full h-full object-cover" />
                                            ) : (
                                                <div className="w-full h-full bg-gradient-to-br from-emerald-900 to-emerald-950 flex items-center justify-center">
                                                    <span className="text-4xl font-black text-white/20 select-none">
                                                        {(f.name || '?').slice(0, 2).toUpperCase()}
                                                    </span>
                                                </div>
                                            )}
                                            {/* Per-fabric label at bottom */}
                                            <div className="absolute bottom-0 inset-x-0 h-24 bg-gradient-to-t from-black/80 to-transparent pointer-events-none" />
                                            <div className="px-on-image absolute bottom-14 left-2 right-2 pointer-events-none">
                                                <p className="text-[11px] text-white font-semibold truncate drop-shadow">{f.name}</p>
                                                <p className={`text-[10px] font-bold drop-shadow ${isLow ? 'text-amber-300' : 'text-white/60'}`}>{meters.toFixed(1)}m</p>
                                            </div>
                                        </div>
                                    )
                                }) : (
                                    <div className="flex-shrink-0 w-full h-full flex items-center justify-center bg-gradient-to-br from-emerald-900 to-emerald-950">
                                        <p className="text-xs text-white/25 italic">No fabrics linked</p>
                                    </div>
                                )}
                            </div>

                            {/* Dot indicators */}
                            {slides.length > 1 && (
                                <div className="absolute bottom-[38px] inset-x-0 flex justify-center gap-1 pointer-events-none z-10">
                                    {slides.map((_, i) => (
                                        <div key={i} className="w-1 h-1 rounded-full bg-white/60" />
                                    ))}
                                </div>
                            )}

                            {/* Vendor name overlay at bottom */}
                            <div className="px-on-image absolute bottom-0 inset-x-0 px-2 pb-1.5 pt-3 bg-gradient-to-t from-black/70 to-transparent pointer-events-none z-10">
                                <p className="text-[12px] font-bold text-lime-glow truncate leading-tight">{vendor.name}</p>
                                <div className="flex items-center gap-1.5 text-[9px] text-white/60 mt-0.5 flex-wrap">
                                    <span className="text-lime-glow/80 font-semibold">{fabricCount}fab</span>
                                    {pendingCount > 0 && (
                                        <span className="text-amber-300 font-semibold">
                                            {pendingCount}PO · {poSummary.metersIncoming.toFixed(0)}m
                                        </span>
                                    )}
                                    {poSummary.pendingSpend > 0 && (
                                        <span className="text-rose-200 font-semibold">₹{(poSummary.pendingSpend / 1000).toFixed(1)}k</span>
                                    )}
                                    {vendor.lowStockFabrics && vendor.lowStockFabrics.length > 0 && (
                                        <span className="text-red-300">⚠{vendor.lowStockFabrics.length}</span>
                                    )}
                                </div>
                            </div>

                            {/* Edit / Delete — top right */}
                            <div className="absolute top-2 right-2 flex gap-1 z-20">
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation()
                                        setEditingVendor(vendor)
                                        setVendorForm({
                                            name: vendor.name || '',
                                            contactPerson: (vendor.contact_person ?? vendor.contactPerson) as string || '',
                                            phone: vendor.phone || '',
                                            email: vendor.email || '',
                                            address: vendor.address || '',
                                            paymentTerms: (vendor.payment_terms ?? vendor.paymentTerms) as string || 'Cash',
                                            leadTimeDays: String(vendor.lead_time_days ?? vendor.leadTimeDays ?? ''),
                                            notes: vendor.notes || ''
                                        })
                                        setShowAddVendor(true)
                                    }}
                                    className="p-1.5 rounded-lg bg-black/50 hover:bg-black/70 text-white active:scale-95 transition-all text-[11px] backdrop-blur-sm"
                                >
                                    ✏️
                                </button>
                                <button
                                    onClick={(e) => {
                                        e.stopPropagation()
                                        handleDeleteVendor(vendor.id)
                                    }}
                                    className="p-1.5 rounded-lg bg-black/50 hover:bg-red-900/70 text-red-300 active:scale-95 transition-all backdrop-blur-sm"
                                >
                                    <X className="w-3 h-3" />
                                </button>
                            </div>
                        </div>
                    )
                })}
            </div>

            {filteredVendors.length === 0 && (
                <div className="text-center py-12 text-gray-500">
                    {searchTerm ? `No vendors match "${searchTerm}"` : 'No vendors yet. Add one to get started!'}
                </div>
            )}

            {/* Vendor Detail Modal */}
            {selectedVendor && (
                <div className="fixed inset-0 bg-black/70 z-[50] flex items-end sm:items-center justify-center backdrop-blur-sm">
                    <div className="bg-gray-950 w-full sm:max-w-2xl sm:rounded-3xl rounded-t-3xl shadow-2xl max-h-[90vh] overflow-y-auto flex flex-col border-2 border-lime-glow/40">
                        <div className="p-6 border-b border-lime-glow/40 bg-emerald-pine flex items-center justify-between flex-shrink-0 sticky top-0">
                            <h3 className="text-xl font-bold text-white">{selectedVendor.name}</h3>
                            <button
                                onClick={() => { setSelectedVendor(null); setExistingFabricId('') }}
                                className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>

                        <div className="p-6 space-y-6">
                            {/* Contact Information */}
                            <div>
                                <h4 className="text-lg font-bold text-lime-glow mb-3">Contact Information</h4>
                                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                    {selectedVendor.phone && (
                                        <a href={`tel:${selectedVendor.phone}`}
                                            className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20 hover:bg-emerald-900/60 transition-all">
                                            <p className="text-xs text-white/70 font-semibold uppercase mb-1">📱 Phone</p>
                                            <p className="text-sm font-bold text-lime-glow">{selectedVendor.phone}</p>
                                        </a>
                                    )}
                                    {selectedVendor.email && (
                                        <a href={`mailto:${selectedVendor.email}`}
                                            className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20 hover:bg-emerald-900/60 transition-all">
                                            <p className="text-xs text-white/70 font-semibold uppercase mb-1">📧 Email</p>
                                            <p className="text-sm font-bold text-lime-glow truncate">{selectedVendor.email}</p>
                                        </a>
                                    )}
                                    {selectedVendor.address && (
                                        <div className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20">
                                            <p className="text-xs text-white/70 font-semibold uppercase mb-1">📍 Address</p>
                                            <p className="text-sm text-white font-semibold">{selectedVendor.address}</p>
                                        </div>
                                    )}
                                    {(selectedVendor.payment_terms ?? selectedVendor.paymentTerms) && (
                                        <div className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20">
                                            <p className="text-xs text-white/70 font-semibold uppercase mb-1">💳 Payment Terms</p>
                                            <p className="text-sm font-bold text-lime-glow">{(selectedVendor.payment_terms ?? selectedVendor.paymentTerms) as string}</p>
                                        </div>
                                    )}
                                    {(selectedVendor.lead_time_days ?? selectedVendor.leadTimeDays) && (
                                        <div className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20">
                                            <p className="text-xs text-white/70 font-semibold uppercase mb-1">⏱️ Lead Time</p>
                                            <p className="text-sm font-bold text-lime-glow">{selectedVendor.lead_time_days ?? selectedVendor.leadTimeDays} days</p>
                                        </div>
                                    )}
                                </div>
                            </div>

                            {/* Price history stats */}
                            {vendorPriceStats && (
                                <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
                                    <div className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20">
                                        <p className="text-[11px] uppercase text-lime-glow/70 font-bold">Last price</p>
                                        <p className="text-lg font-extrabold text-white">₹{vendorPriceStats.lastPrice.toFixed(0)}/m</p>
                                    </div>
                                    <div className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20">
                                        <p className="text-[11px] uppercase text-lime-glow/70 font-bold">Average</p>
                                        <p className="text-lg font-extrabold text-white">₹{vendorPriceStats.avg.toFixed(0)}/m</p>
                                    </div>
                                    <div className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20">
                                        <p className="text-[11px] uppercase text-lime-glow/70 font-bold">Best rate</p>
                                        <p className="text-lg font-extrabold text-emerald-200">₹{vendorPriceStats.best.toFixed(0)}/m</p>
                                    </div>
                                    <div className="p-4 rounded-xl bg-emerald-900/40 border border-lime-glow/20">
                                        <p className="text-[11px] uppercase text-lime-glow/70 font-bold">Price vs avg</p>
                                        <p className={`text-lg font-extrabold ${vendorPriceStats.deltaPercent > 8 ? 'text-red-300' : vendorPriceStats.deltaPercent < -5 ? 'text-emerald-200' : 'text-white'}`}>
                                            {vendorPriceStats.deltaPercent >= 0 ? '+' : ''}{vendorPriceStats.deltaPercent.toFixed(1)}%
                                        </p>
                                    </div>
                                </div>
                            )}

                            {/* New / Edit purchase order */}
                            <div className="p-5 rounded-xl bg-emerald-900/40 border-2 border-lime-glow/30 space-y-3">
                                <div className="flex items-center justify-between">
                                    <div className="flex items-center gap-2">
                                        <h4 className="text-lg font-bold text-lime-glow">{editingPoId ? 'Edit Purchase Order' : 'New Purchase Order'}</h4>
                                        {editingPoId && (
                                            <span className="px-2 py-1 text-[11px] rounded-lg bg-amber-900/50 border border-amber-500/40 text-amber-100">Editing</span>
                                        )}
                                    </div>
                                    <div className="flex items-center gap-2 text-[11px] text-white/70">
                                        <span>Auto-saves to history</span>
                                        {editingPoId && (
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    setEditingPoId(null)
                                                    setOrderForm({ fabricName: '', fabricId: '', quantityMeters: '', costPerMeter: '', status: 'Placed', etaDate: '', etaDays: '', notes: '' })
                                                }}
                                                className="px-2 py-1 rounded-lg bg-white/10 border border-white/20 text-white hover:bg-white/20"
                                            >
                                                Cancel edit
                                            </button>
                                        )}
                                    </div>
                                </div>
                                <form onSubmit={handleAddVendorOrder} className="space-y-3">
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <div className="space-y-1">
                                            <label className="text-xs font-bold text-lime-glow uppercase">Fabric name *</label>
                                            <input
                                                required
                                                className="w-full p-3 bg-emerald-950/60 text-white rounded-xl border-2 border-lime-glow/30 font-semibold"
                                                placeholder="e.g. Cotton poplin"
                                                value={orderForm.fabricName}
                                                onChange={e => setOrderForm({ ...orderForm, fabricName: e.target.value })}
                                            />
                                        </div>
                                        <div className="space-y-1">
                                            <label className="text-xs font-bold text-lime-glow uppercase">Link to existing fabric</label>
                                            <ImageSelect
                                                options={vendorFabrics.map(f => ({
                                                    id: f.id,
                                                    name: f.name || '',
                                                    imageUrl: (f.image_url || f.imageUrl) as string || '',
                                                    subtitle: `${(parseFloat(String(f.current_length ?? f.currentLength)) || 0).toFixed(1)}m @ ₹${(parseFloat(String(f.cost_per_meter ?? f.costPerMeter)) || 0).toFixed(0)}/m`
                                                }))}
                                                value={orderForm.fabricId}
                                                onChange={v => {
                                                    const linked = vendorFabrics.find(f => f.id === v)
                                                    setOrderForm({ ...orderForm, fabricId: v, fabricName: linked?.name || orderForm.fabricName })
                                                }}
                                                placeholder={vendorFabrics.length ? '(Optional) Choose linked fabric' : 'No linked fabrics yet'}
                                                dark={true}
                                            />
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                                        <div className="space-y-1">
                                            <label className="text-xs font-bold text-lime-glow uppercase">Qty (m) *</label>
                                            <input
                                                type="number" min="0" step="0.1"
                                                className="w-full p-3 bg-emerald-950/60 text-white rounded-xl border-2 border-lime-glow/30 font-semibold"
                                                placeholder="e.g. 50"
                                                value={orderForm.quantityMeters}
                                                onChange={e => setOrderForm({ ...orderForm, quantityMeters: e.target.value })}
                                            />
                                        </div>
                                        <div className="space-y-1">
                                            <label className="text-xs font-bold text-lime-glow uppercase">Cost per meter *</label>
                                            <input
                                                type="number" min="0" step="1"
                                                className="w-full p-3 bg-emerald-950/60 text-white rounded-xl border-2 border-lime-glow/30 font-semibold"
                                                placeholder="e.g. 180"
                                                value={orderForm.costPerMeter}
                                                onChange={e => setOrderForm({ ...orderForm, costPerMeter: e.target.value })}
                                            />
                                        </div>
                                        <div className="space-y-1">
                                            <label className="text-xs font-bold text-lime-glow uppercase">ETA (days)</label>
                                            <input
                                                type="number" min="0"
                                                className="w-full p-3 bg-emerald-950/60 text-white rounded-xl border-2 border-lime-glow/30 font-semibold"
                                                placeholder={`Default ${selectedVendor.lead_time_days ?? selectedVendor.leadTimeDays ?? 0}`}
                                                value={orderForm.etaDays}
                                                onChange={e => setOrderForm({ ...orderForm, etaDays: e.target.value })}
                                            />
                                        </div>
                                    </div>
                                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                        <div className="space-y-1">
                                            <label className="text-xs font-bold text-lime-glow uppercase">Status</label>
                                            <select
                                                className="w-full p-3 bg-emerald-950/60 text-white rounded-xl border-2 border-lime-glow/30 font-semibold"
                                                value={orderForm.status}
                                                onChange={e => setOrderForm({ ...orderForm, status: e.target.value })}
                                            >
                                                <option value="Placed">Placed</option>
                                                <option value="Received">Received</option>
                                                <option value="Cancelled">Cancelled</option>
                                            </select>
                                        </div>
                                        <div className="space-y-1">
                                            <label className="text-xs font-bold text-lime-glow uppercase">Notes</label>
                                            <textarea
                                                className="w-full p-3 bg-emerald-950/60 text-white rounded-xl border-2 border-lime-glow/30 font-semibold min-h-[72px]"
                                                placeholder="Payment terms, delivery details, etc."
                                                value={orderForm.notes}
                                                onChange={e => setOrderForm({ ...orderForm, notes: e.target.value })}
                                            />
                                        </div>
                                    </div>
                                    <div className="flex items-center justify-between text-white/70 text-sm">
                                        <span>ETA preview: {etaPreview || 'Not set'}</span>
                                        <span>Total: ₹{((parseFloat(orderForm.quantityMeters) || 0) * (parseFloat(orderForm.costPerMeter) || 0)).toFixed(0)}</span>
                                    </div>
                                    <button
                                        type="submit"
                                        className="w-full py-3 bg-lime-glow text-emerald-pine rounded-xl font-bold hover:shadow-lg active:scale-95 transition-all"
                                    >
                                        {editingPoId ? 'Update Purchase Order' : 'Save Purchase Order'}
                                    </button>
                                </form>
                            </div>

                            {/* Purchase Orders */}
                            <div>
                                <h4 className="text-lg font-bold text-lime-glow mb-3">Purchase Orders ({(vendorOrders[selectedVendor.id] || []).length})</h4>
                                {(() => {
                                    const s = summarisePOs(vendorOrders[selectedVendor.id] || [])
                                    if (s.total === 0) return null
                                    return (
                                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
                                            <div className="p-3 rounded-xl bg-amber-900/30 border border-amber-400/30">
                                                <p className="text-[10px] uppercase text-amber-200/80 font-bold">Pending</p>
                                                <p className="text-lg font-extrabold text-amber-100">{s.pending}</p>
                                            </div>
                                            <div className="p-3 rounded-xl bg-orange-900/30 border border-orange-400/30">
                                                <p className="text-[10px] uppercase text-orange-200/80 font-bold">Incoming</p>
                                                <p className="text-lg font-extrabold text-orange-100">{s.metersIncoming.toFixed(0)}m</p>
                                            </div>
                                            <div className="p-3 rounded-xl bg-rose-900/30 border border-rose-400/30">
                                                <p className="text-[10px] uppercase text-rose-200/80 font-bold">Pending Spend</p>
                                                <p className="text-lg font-extrabold text-rose-100">₹{(s.pendingSpend / 1000).toFixed(1)}k</p>
                                            </div>
                                            <div className="p-3 rounded-xl bg-emerald-900/40 border border-emerald-400/30">
                                                <p className="text-[10px] uppercase text-emerald-200/80 font-bold">Total Spend</p>
                                                <p className="text-lg font-extrabold text-emerald-100">₹{(s.totalSpend / 1000).toFixed(1)}k</p>
                                            </div>
                                        </div>
                                    )
                                })()}
                                {(vendorOrders[selectedVendor.id] || []).length === 0 ? (
                                    <p className="text-white/70">No purchase orders yet.</p>
                                ) : (
                                    <div className="space-y-2">
                                        {(vendorOrders[selectedVendor.id] || []).map(po => (
                                            <div key={po.id} className="p-4 rounded-xl bg-emerald-900/30 border border-lime-glow/20">
                                                <div className="flex justify-between items-start mb-2">
                                                    <div>
                                                        <p className="font-bold text-white text-sm">{po.fabric_name ?? po.fabricName}</p>
                                                        <p className="text-xs text-white/70">{po.quantity_meters ?? po.quantityMeters}m @ ₹{po.cost_per_meter ?? po.costPerMeter}/m</p>
                                                    </div>
                                                    <span className={`px-3 py-1 rounded-full text-xs font-semibold ${po.status === 'Received' ? 'bg-emerald-600/30 text-emerald-100' : 'bg-amber-600/30 text-amber-100'}`}>
                                                        {po.status}
                                                    </span>
                                                </div>
                                                {(po.eta_date ?? po.etaDate) && (
                                                    <p className="text-xs text-white/60">ETA: {new Date((po.eta_date ?? po.etaDate) as string).toLocaleDateString('en-IN')}</p>
                                                )}
                                                <div className="flex gap-2 mt-3 text-[11px]">
                                                    {po.status !== 'Received' && po.status !== 'Cancelled' && (
                                                        <button
                                                            onClick={() => handleMarkOrderReceived(po)}
                                                            className="px-3 py-1 rounded-lg bg-emerald-700/60 border border-emerald-500/60 text-emerald-100 font-semibold hover:bg-emerald-700/80"
                                                        >
                                                            ✓ Mark Received
                                                        </button>
                                                    )}
                                                    <button
                                                        onClick={() => {
                                                            setEditingPoId(po.id)
                                                            setOrderForm({
                                                                fabricName: (po.fabric_name ?? po.fabricName) || '',
                                                                fabricId: (po.fabric_id ?? po.fabricId) || '',
                                                                quantityMeters: String(po.quantity_meters ?? po.quantityMeters ?? ''),
                                                                costPerMeter: String(po.cost_per_meter ?? po.costPerMeter ?? ''),
                                                                status: po.status || 'Placed',
                                                                etaDate: (po.eta_date ?? po.etaDate) || '',
                                                                etaDays: String(po.eta_days ?? po.etaDays ?? ''),
                                                                notes: po.notes || ''
                                                            })
                                                        }}
                                                        className="px-3 py-1 rounded-lg bg-emerald-900/50 border border-lime-glow/30 text-lime-glow font-semibold hover:bg-emerald-800/70"
                                                    >
                                                        Edit
                                                    </button>
                                                    <button
                                                        onClick={() => handleCancelVendorOrder(po)}
                                                        className="px-3 py-1 rounded-lg bg-red-900/40 border border-red-500/40 text-red-200 font-semibold hover:bg-red-900/60"
                                                    >
                                                        Cancel
                                                    </button>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>

                            {/* Linked Fabrics */}
                            <div>
                                <h4 className="text-lg font-bold text-lime-glow mb-3">Linked Fabrics ({vendorFabrics.length})</h4>
                                {vendorFabrics.length === 0 ? (
                                    <p className="text-white/70">No fabrics linked yet. Link existing fabrics below.</p>
                                ) : (
                                    <div className="grid grid-cols-1 gap-3">
                                        {vendorFabrics.map(fabric => (
                                            <div key={fabric.id} className="p-4 rounded-xl bg-emerald-900/30 border border-lime-glow/20 flex justify-between items-start gap-3">
                                                {(imageMap[fabric.id] || fabric.image_url || fabric.imageUrl) && (
                                                    <img loading="lazy" src={imageMap[fabric.id] || (fabric.image_url || fabric.imageUrl) as string} alt={fabric.name} className="w-14 h-14 rounded-xl object-cover flex-shrink-0" />
                                                )}
                                                <div className="flex-1 min-w-0">
                                                    <h5 className="font-bold text-white mb-2">{fabric.name}</h5>
                                                    <div className="text-xs text-white/80 space-y-1">
                                                        <p>📏 <span className="font-semibold">{(parseFloat(String(fabric.current_length ?? fabric.currentLength)) || 0).toFixed(1)}m</span> available</p>
                                                        <p>💰 <span className="font-semibold">₹{(parseFloat(String(fabric.cost_per_meter ?? fabric.costPerMeter)) || 0).toFixed(0)}/m</span></p>
                                                        <p>📍 <span className="font-semibold">{fabric.location || 'N/A'}</span></p>
                                                    </div>
                                                </div>
                                                <button
                                                    onClick={async () => {
                                                        if (confirm(`Unlink "${fabric.name}" from this vendor?`)) {
                                                            const linkedVendors = getLinkedVendors(fabric)
                                                            const updated = linkedVendors.filter(v => v !== selectedVendor.id)
                                                            const { error } = await supabase
                                                                .from(FABRICS_TABLE)
                                                                .update({ linkedVendors: updated, updatedAt: new Date().toISOString() })
                                                                .eq('id', fabric.id)
                                                            if (error && isMissingColumnError(error)) {
                                                                const { error: retryError } = await supabase
                                                                    .from(FABRICS_TABLE)
                                                                    .update({ linked_vendors: updated, updated_at: new Date().toISOString() })
                                                                    .eq('id', fabric.id)
                                                                if (retryError) throw retryError
                                                            } else if (error) {
                                                                throw error
                                                            }
                                                            await loadVendorOrders(selectedVendor.id)
                                                            if (onDataChanged) await onDataChanged()
                                                        }
                                                    }}
                                                    className="p-2 rounded-lg bg-red-900/50 hover:bg-red-900/70 text-red-400 active:scale-95 transition-all flex-shrink-0"
                                                >
                                                    <X className="w-4 h-4" />
                                                </button>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>

                            {/* Link existing fabric */}
                            <div className="p-5 rounded-xl bg-emerald-pine/20 border-2 border-lime-glow/30 space-y-3">
                                <p className="text-sm font-bold text-lime-glow uppercase">Link Fabric to {selectedVendor.name}</p>
                                {unlinkedFabrics.length === 0 ? (
                                    <p className="text-white/70">No fabrics available.</p>
                                ) : (
                                    <div className="flex flex-col gap-3">
                                        <ImageSelect
                                            options={unlinkedFabrics.map(f => ({
                                                id: f.id,
                                                name: f.name || '',
                                                imageUrl: (f.image_url || f.imageUrl) as string || '',
                                                subtitle: `${(parseFloat(String(f.current_length ?? f.currentLength)) || 0).toFixed(1)}m @ ₹${(parseFloat(String(f.cost_per_meter ?? f.costPerMeter)) || 0).toFixed(0)}/m`
                                            }))}
                                            value={existingFabricId}
                                            onChange={v => setExistingFabricId(v)}
                                            placeholder="Select a fabric..."
                                            dark={true}
                                        />
                                        <button
                                            onClick={() => handleLinkFabric(existingFabricId, selectedVendor.id)}
                                            disabled={!existingFabricId}
                                            className="px-6 py-3 bg-lime-glow text-emerald-pine rounded-xl font-bold disabled:opacity-50 hover:shadow-lg active:scale-95 transition-all text-sm"
                                        >
                                            Link Fabric
                                        </button>
                                    </div>
                                )}
                            </div>
                        </div>
                    </div>
                </div>
            )}

            {/* Add/Edit Vendor Modal */}
            {showAddVendor && (
                <div className="fixed inset-0 bg-black/70 z-[60] flex items-end sm:items-center justify-center backdrop-blur-sm">
                    <div className="bg-gray-950 w-full sm:max-w-lg sm:rounded-3xl rounded-t-3xl shadow-2xl max-h-[90vh] flex flex-col border-2 border-lime-glow/40">
                        <div className="p-6 border-b border-lime-glow/40 bg-emerald-pine flex items-center justify-between flex-shrink-0">
                            <h3 className="text-xl font-bold text-white">{editingVendor ? 'Edit Vendor' : 'Add New Vendor'}</h3>
                            <button
                                onClick={() => { setShowAddVendor(false); setEditingVendor(null) }}
                                className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white"
                            >
                                <X className="w-5 h-5" />
                            </button>
                        </div>
                        <form onSubmit={handleSaveVendor} className="flex-1 overflow-y-auto p-6 space-y-4">
                            <div>
                                <label className="text-xs font-bold text-lime-glow uppercase">Vendor Name *</label>
                                <input
                                    required
                                    className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                    placeholder="e.g. Mumbai Fabrics Ltd"
                                    value={vendorForm.name}
                                    onChange={e => setVendorForm({ ...vendorForm, name: e.target.value })}
                                />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-lime-glow uppercase">Contact Person</label>
                                <input
                                    className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                    placeholder="e.g. Rajesh Kumar"
                                    value={vendorForm.contactPerson}
                                    onChange={e => setVendorForm({ ...vendorForm, contactPerson: e.target.value })}
                                />
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Phone</label>
                                    <input
                                        type="tel"
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="+91 98765 43210"
                                        value={vendorForm.phone}
                                        onChange={e => setVendorForm({ ...vendorForm, phone: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Email</label>
                                    <input
                                        type="email"
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="vendor@example.com"
                                        value={vendorForm.email}
                                        onChange={e => setVendorForm({ ...vendorForm, email: e.target.value })}
                                    />
                                </div>
                            </div>
                            <div>
                                <label className="text-xs font-bold text-lime-glow uppercase">Address</label>
                                <textarea
                                    className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                    placeholder="Full address..."
                                    rows={2}
                                    value={vendorForm.address}
                                    onChange={e => setVendorForm({ ...vendorForm, address: e.target.value })}
                                />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-lime-glow uppercase">Payment Terms</label>
                                <select
                                    className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                    value={vendorForm.paymentTerms}
                                    onChange={e => setVendorForm({ ...vendorForm, paymentTerms: e.target.value })}
                                >
                                    <option value="Cash">Cash on Delivery</option>
                                    <option value="Net 7">Net 7 Days</option>
                                    <option value="Net 15">Net 15 Days</option>
                                    <option value="Net 30">Net 30 Days</option>
                                    <option value="Advance">Advance Payment</option>
                                    <option value="Credit">On Credit</option>
                                </select>
                            </div>
                            <div>
                                <label className="text-xs font-bold text-lime-glow uppercase">Lead Time (days)</label>
                                <input
                                    type="number" min="0"
                                    className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                    placeholder="e.g. 7"
                                    value={vendorForm.leadTimeDays}
                                    onChange={e => setVendorForm({ ...vendorForm, leadTimeDays: e.target.value })}
                                />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-lime-glow uppercase">Notes</label>
                                <textarea
                                    className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                    placeholder="Additional notes about vendor..."
                                    rows={3}
                                    value={vendorForm.notes}
                                    onChange={e => setVendorForm({ ...vendorForm, notes: e.target.value })}
                                />
                            </div>
                            <button
                                type="submit"
                                className="w-full bg-lime-glow text-emerald-pine py-3 rounded-xl font-bold shadow-lg hover:bg-lime-glow/90 active:scale-95 transition-all"
                            >
                                {editingVendor ? 'Save Changes' : 'Add Vendor'}
                            </button>
                        </form>
                    </div>
                </div>
            )}

            {/* Add Fabric Modal */}
            {showAddFabric && selectedVendor && (
                <div className="fixed inset-0 bg-black/70 z-[60] flex items-end sm:items-center justify-center backdrop-blur-sm">
                    <div className="bg-gray-950 w-full sm:max-w-lg sm:rounded-3xl rounded-t-3xl shadow-2xl max-h-[90vh] flex flex-col border-2 border-lime-glow/40">
                        <div className="p-6 border-b border-lime-glow/40 bg-emerald-pine flex items-center justify-between flex-shrink-0">
                            <div>
                                <p className="text-xs uppercase tracking-wide text-emerald-100/80 font-semibold">Add Fabric for Vendor</p>
                                <h3 className="text-xl font-extrabold text-white leading-tight">{selectedVendor.name}</h3>
                            </div>
                            <button
                                onClick={() => setShowAddFabric(false)}
                                className="w-10 h-10 rounded-full bg-emerald-900/50 border border-emerald-700/50 flex items-center justify-center text-emerald-100 hover:bg-emerald-800/80"
                            >
                                <span className="text-2xl leading-none">×</span>
                            </button>
                        </div>
                        <form onSubmit={handleAddFabricFromVendor} className="p-6 space-y-4 overflow-y-auto">
                            <div>
                                <label className="text-xs font-bold text-lime-glow uppercase">Fabric Name</label>
                                <input
                                    required
                                    className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                    placeholder="e.g. Green Silk"
                                    value={fabricForm.name}
                                    onChange={e => setFabricForm({ ...fabricForm, name: e.target.value })}
                                />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Total Length (m)</label>
                                    <input
                                        type="number" step="0.1" required
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="10.5"
                                        value={fabricForm.totalLength}
                                        onChange={e => setFabricForm({ ...fabricForm, totalLength: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Cost per Meter (₹)</label>
                                    <input
                                        type="number" step="0.01" required
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="450"
                                        value={fabricForm.costPerMeter}
                                        onChange={e => setFabricForm({ ...fabricForm, costPerMeter: e.target.value })}
                                    />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Length / Outfit (m)</label>
                                    <input
                                        type="number" step="0.1"
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="2.5"
                                        value={fabricForm.lengthRequiredPerOutfit}
                                        onChange={e => setFabricForm({ ...fabricForm, lengthRequiredPerOutfit: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Location</label>
                                    <input
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="Shelf A3"
                                        value={fabricForm.location}
                                        onChange={e => setFabricForm({ ...fabricForm, location: e.target.value })}
                                    />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Transport Cost (₹)</label>
                                    <input
                                        type="number" step="0.01"
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="0.00"
                                        value={fabricForm.transportCost}
                                        onChange={e => setFabricForm({ ...fabricForm, transportCost: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Other Costs (₹)</label>
                                    <input
                                        type="number" step="0.01"
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="0.00"
                                        value={fabricForm.otherCosts}
                                        onChange={e => setFabricForm({ ...fabricForm, otherCosts: e.target.value })}
                                    />
                                </div>
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Invoice #</label>
                                    <input
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        placeholder="INV-001"
                                        value={fabricForm.invoiceNumber}
                                        onChange={e => setFabricForm({ ...fabricForm, invoiceNumber: e.target.value })}
                                    />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-lime-glow uppercase">Purchase Date</label>
                                    <input
                                        type="date"
                                        className="w-full p-3 bg-gray-800 text-white rounded-xl border-2 border-lime-glow/40 font-semibold mt-1"
                                        value={fabricForm.purchaseDate}
                                        onChange={e => setFabricForm({ ...fabricForm, purchaseDate: e.target.value })}
                                    />
                                </div>
                            </div>
                            {(fabricForm.costPerMeter && fabricForm.totalLength && (fabricForm.transportCost || fabricForm.otherCosts)) && (
                                <div className="bg-emerald-pine/30 border border-lime-glow/30 p-3 rounded-xl">
                                    <p className="text-[11px] text-lime-200/80 uppercase font-bold mb-1">Actual Cost/Meter</p>
                                    <p className="text-xl font-bold text-lime-200">
                                        ₹{(
                                            (parseFloat(fabricForm.costPerMeter || '0')) +
                                            ((parseFloat(fabricForm.transportCost || '0') + parseFloat(fabricForm.otherCosts || '0')) / (parseFloat(fabricForm.totalLength || '1')))
                                        ).toFixed(2)}
                                    </p>
                                    <p className="text-[11px] text-white/60 mt-1">
                                        Base: ₹{parseFloat(fabricForm.costPerMeter || '0').toFixed(2)} + Added: ₹{((parseFloat(fabricForm.transportCost || '0') + parseFloat(fabricForm.otherCosts || '0')) / (parseFloat(fabricForm.totalLength || '1'))).toFixed(2)}
                                    </p>
                                </div>
                            )}
                            <div className="flex gap-3">
                                <button
                                    type="button"
                                    onClick={() => setShowAddFabric(false)}
                                    className="flex-1 py-3 rounded-xl border border-emerald-700/60 bg-emerald-900/40 text-emerald-100 font-semibold hover:border-emerald-400/80 transition"
                                >
                                    Cancel
                                </button>
                                <button
                                    type="submit"
                                    className="flex-1 py-3 rounded-xl bg-gradient-to-r from-lime-400 to-emerald-300 text-emerald-900 font-black shadow-lg hover:shadow-xl active:scale-95 transition"
                                >
                                    Save Fabric
                                </button>
                            </div>
                        </form>
                    </div>
                </div>
            )}
        </div>
    )
}
