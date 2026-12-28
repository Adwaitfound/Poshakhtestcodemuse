/* eslint-disable @typescript-eslint/no-unused-vars */
'use client'

import React, { useMemo, useState } from 'react'
import { Search, Users, Trash2, Plus, Edit2, Save, X, AlertTriangle, Package } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import { formatCurrency } from '@/lib/utils'
import { useAuth } from '@/context/AuthProvider'
import { isOperationsManager } from '@/lib/team-access'

// ─── Types ────────────────────────────────────────────────────────────────────

interface Order {
    id?: string
    // Support both camelCase (legacy) and snake_case (Supabase)
    customerName?: string
    customer_name?: string
    phone?: string
    address?: string
    city?: string
    state?: string
    email?: string
    source?: string
    status?: string
    platform?: string
    orderNumber?: string
    order_number?: string
    outfitName?: string
    outfit_name?: string
    productName?: string
    product_name?: string
    imageUrl?: string
    image_url?: string
    size?: string
    sku?: string
    quantity?: string | number
    orderTotal?: string | number
    order_total?: string | number
    finalSellingPrice?: string | number
    final_selling_price?: string | number
    stitchingCost?: string | number
    stitching_cost?: string | number
    stitchingCostPerPiece?: string | number
    stitching_cost_per_piece?: string | number
    fabricCost?: string | number
    fabric_cost?: string | number
    fabricCostPerPiece?: string | number
    fabric_cost_per_piece?: string | number
    deliveryCost?: string | number
    delivery_cost?: string | number
    acquisitionCost?: string | number
    acquisition_cost?: string | number
    codCharge?: string | number
    cod_charge?: string | number
    paymentMethod?: string
    payment_method?: string
    importedData?: Record<string, string>
    imported_data?: Record<string, string>
    createdAt?: { toMillis?: () => number; toDate?: () => Date } | string | null
    created_at?: string | null
}

interface Customer {
    name: string
    phone: string
    address: string
    email: string
    city: string
    state: string
    source: string
    customFields: Record<string, string>
}

interface NewCustomer {
    name: string
    phone: string
    email: string
    address: string
    city: string
    state: string
    source: string
}

interface InventoryItem {
    id: string
    type?: string
    name?: string
    image_url?: string
    imageUrl?: string
    selling_price?: number | string
    sellingPrice?: number | string
}

interface CustomersProps {
    allOrders?: Order[]
    inventoryItems?: InventoryItem[]
    onDataChanged?: () => Promise<void>
    searchTerm?: string
    setSearchTerm?: (v: string) => void
    // Legacy stub props (kept for backwards-compat with page.tsx)
    onViewCustomer?: (customer: Customer) => void
    onDeleteCustomer?: (name: string) => void
    onAddCustomer?: (customer: NewCustomer) => void
}

type SortBy = 'name' | 'orderValue' | 'orderDate' | 'orderCount' | 'orderNumber' | 'platform'
type PlatformFilter = string // 'all' or any platform key lowercased

const normalizePlatform = (raw?: string | null): string => {
    const v = (raw || '').toString().trim().toLowerCase()
    if (!v) return 'manual'
    if (v === 'shopodeck') return 'shopdeck'
    return v
}

const platformLabel = (key: string): string => {
    if (key === 'all') return 'All'
    const map: Record<string, string> = {
        shopify: '🛍️ Shopify',
        shopdeck: '🏪 Shopdeck',
        amazon: '📦 Amazon',
        myntra: '👗 Myntra',
        manual: '✍️ Manual',
        flipkart: '🛒 Flipkart',
        meesho: '🎁 Meesho',
    }
    return map[key] || (key.charAt(0).toUpperCase() + key.slice(1))
}

// Extract trailing digits from alphanumeric order numbers like "PoshakhFC1298", "Shpdck1013", "#1234", "408-1234567-1234567"
const extractOrderNumeric = (orderNum: string): number => {
    if (!orderNum) return 0
    const digitsOnly = String(orderNum).replace(/\D/g, '')
    if (!digitsOnly) return 0
    // take the last up-to-10 digits to avoid overflow on long Amazon IDs
    return parseInt(digitsOnly.slice(-10), 10) || 0
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

const cleanNumber = (val: string | number | undefined | null): number => {
    if (typeof val === 'number') return val
    if (!val) return 0
    return parseFloat(String(val).replace(/[^0-9.-]/g, '')) || 0
}

const getOrderCost = (order: Order): number => {
    const imp = order.importedData || order.imported_data
    if (imp?.['Order Total']) {
        const p = parseFloat(String(imp['Order Total']).replace(/[^0-9.-]/g, ''))
        if (!isNaN(p) && p > 0) return p
    }
    const tot = cleanNumber(order.order_total) || cleanNumber(order.orderTotal)
    if (tot > 0) return tot
    const fsp = cleanNumber(order.final_selling_price) || cleanNumber(order.finalSellingPrice)
    if (fsp > 0) return fsp
    if (imp?.['Product Price']) return parseFloat(String(imp['Product Price']).replace(/[^0-9.-]/g, '')) || 0
    if (imp?.['Total']) return parseFloat(String(imp['Total']).replace(/[^0-9.-]/g, '')) || 0
    return 0
}

const getOrderCreatedMs = (order: Order): number => {
    const ca = order.createdAt
    if (ca && typeof ca === 'object' && 'toMillis' in ca && ca.toMillis) return ca.toMillis()
    if (ca) return new Date(ca as string).getTime() || 0
    if (order.created_at) return new Date(order.created_at).getTime() || 0
    return 0
}

const getOrderCustomerName = (o: Order) => o.customer_name || o.customerName || ''
const getOrderOutfitName = (o: Order) => o.outfit_name || o.outfitName || o.product_name || o.productName || ''
const getOrderNumber = (o: Order) => o.order_number || o.orderNumber || ''

const BLANK_CUSTOMER: NewCustomer = { name: '', phone: '', email: '', address: '', city: '', state: '', source: 'Manual' }

// ─── OrderRow ─────────────────────────────────────────────────────────────────

interface ExtendedOrder extends Order { matchesInventory?: boolean }

function OrderRow({ order, outfitOptions, onUpdateOutfit, onDeleteOrder, onDataChanged }: {
    order: ExtendedOrder
    outfitOptions: InventoryItem[]
    onUpdateOutfit: (orderId: string, newOutfitName: string, newSize: string) => Promise<void>
    onDeleteOrder: (orderId: string, orderNumber: string) => Promise<void>
    onDataChanged?: () => Promise<void>
}) {
    const hideCosts = isOperationsManager(useAuth().userProfile)
    const getCostWithFallback = (key1: keyof Order, key2: keyof Order): number => {
        const qty = parseInt(String(order.quantity)) || 1
        const total = parseFloat(String(order[key1] || 0))
        if (!isNaN(total) && total > 0) return total
        const perPiece = parseFloat(String(order[key2] || 0))
        if (!isNaN(perPiece) && perPiece > 0) return perPiece * qty
        return 0
    }

    const [editing, setEditing] = useState(false)
    const [selectedOutfit, setSelectedOutfit] = useState(getOrderOutfitName(order))
    const [selectedSize, setSelectedSize] = useState(order.size || 'M')
    const [editingCosts, setEditingCosts] = useState(false)
    const [costs, setCosts] = useState({
        stitchingCost: String(getCostWithFallback('stitching_cost', 'stitching_cost_per_piece') || getCostWithFallback('stitchingCost', 'stitchingCostPerPiece') || 250),
        fabricCost: String(getCostWithFallback('fabric_cost', 'fabric_cost_per_piece') || getCostWithFallback('fabricCost', 'fabricCostPerPiece') || 200),
        deliveryCost: String(cleanNumber(order.delivery_cost) || cleanNumber(order.deliveryCost) || 150),
        acquisitionCost: String(cleanNumber(order.acquisition_cost) || cleanNumber(order.acquisitionCost) || 500),
        codCharge: String(cleanNumber(order.cod_charge) || cleanNumber(order.codCharge) || 0),
    })
    const [savingCosts, setSavingCosts] = useState(false)
    const [editingPrice, setEditingPrice] = useState(false)
    const [editedPrice, setEditedPrice] = useState(String(getOrderCost(order)))
    const [savingPrice, setSavingPrice] = useState(false)
    const [editingPaymentMethod, setEditingPaymentMethod] = useState(false)
    const [paymentMethod, setPaymentMethod] = useState(order.payment_method || order.paymentMethod || 'Prepaid')
    const [savingPaymentMethod, setSavingPaymentMethod] = useState(false)

    const handleSaveCosts = async () => {
        if (!order.id) { alert('Error: Order ID not found'); return }
        setSavingCosts(true)
        try {
            const { error } = await supabase.from('production_orders').update({
                stitchingCost: parseFloat(costs.stitchingCost) || 0,
                fabricCost: parseFloat(costs.fabricCost) || 0,
                deliveryCost: parseFloat(costs.deliveryCost) || 0,
                acquisitionCost: parseFloat(costs.acquisitionCost) || 0,
                codCharge: parseFloat(costs.codCharge) || 0,
                updatedAt: new Date().toISOString(),
            }).eq('id', order.id)
            if (error) throw error
            setEditingCosts(false)
            if (onDataChanged) await onDataChanged()
        } catch (err) { console.error(err); alert('Error updating costs') }
        finally { setSavingCosts(false) }
    }

    const handleSavePrice = async () => {
        if (!order.id) { alert('Error: Order ID not found'); return }
        const newPrice = parseFloat(editedPrice)
        if (isNaN(newPrice) || newPrice <= 0) { alert('Please enter a valid price'); return }
        setSavingPrice(true)
        try {
            const { error } = await supabase.from('production_orders').update({
                finalSellingPrice: newPrice,
                orderTotal: newPrice,
                updatedAt: new Date().toISOString(),
            }).eq('id', order.id)
            if (error) throw error
            setEditingPrice(false)
            if (onDataChanged) await onDataChanged()
        } catch (err) { console.error(err); alert('Error updating price') }
        finally { setSavingPrice(false) }
    }

    const handleSavePaymentMethod = async () => {
        if (!order.id) { alert('Error: Order ID not found'); return }
        setSavingPaymentMethod(true)
        try {
            const { error } = await supabase.from('production_orders').update({
                paymentMethod: paymentMethod,
                updatedAt: new Date().toISOString(),
            }).eq('id', order.id)
            if (error) throw error
            setEditingPaymentMethod(false)
            if (onDataChanged) await onDataChanged()
        } catch (err) { console.error(err); alert('Error updating payment method') }
        finally { setSavingPaymentMethod(false) }
    }

    const orderCost = getOrderCost(order)
    const orderNum = getOrderNumber(order)
    const outfitName = getOrderOutfitName(order)
    const importedData = order.importedData || order.imported_data
    const dateMs = getOrderCreatedMs(order)
    const dateStr = dateMs ? new Date(dateMs).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'N/A'

    return (
        <div className={`${order.matchesInventory ? 'bg-gray-900/80 border-emerald-pine/60' : 'bg-gray-900/80 border-amber-500/60'} border-2 p-4 rounded-xl shadow-sm hover:shadow-md transition-shadow`}>
            <div className="flex justify-between items-start gap-4">
                <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 mb-2 flex-wrap">
                        <span className="font-mono text-sm font-bold text-lime-glow">#{orderNum}</span>
                        <span className={`text-xs px-2 py-1 rounded-full font-semibold ${order.status === 'Order Shipped (Completed)' ? 'bg-emerald-700 text-white' : order.status === 'Received from Tailor' ? 'bg-emerald-800 text-lime-glow' : order.status === 'Sent to Tailor' ? 'bg-amber-600 text-white' : 'bg-gray-700 text-white'}`}>
                            {order.status}
                        </span>
                        {!order.matchesInventory && outfitName && (
                            <span className="text-xs bg-red-700 text-white px-2 py-1 rounded-full font-bold animate-pulse">⚠️ NEEDS FIX</span>
                        )}
                        <button
                            onClick={() => onDeleteOrder(order.id!, orderNum).catch(e => console.error(e))}
                            className="ml-auto text-red-500 p-1.5 hover:bg-red-50/40 rounded-lg transition-colors"
                            title="Delete order"
                        >
                            <Trash2 className="w-4 h-4" />
                        </button>
                    </div>

                    {editing ? (
                        <div className="space-y-2 mt-2">
                            <div className="flex items-center gap-2">
                                <select value={selectedOutfit} onChange={e => setSelectedOutfit(e.target.value)} className="flex-1 p-2 border-2 border-lime-glow/50 rounded-lg text-sm font-medium bg-black/20 text-white focus:ring-2 focus:ring-lime-glow/30">
                                    <option value={outfitName}>{outfitName} (current)</option>
                                    {outfitOptions.map(o => <option key={o.id} value={o.name || ''}>{o.name}</option>)}
                                </select>
                                <select value={selectedSize} onChange={e => setSelectedSize(e.target.value)} className="p-2 border-2 border-lime-glow/50 rounded-lg text-sm font-medium bg-black/20 text-white w-20">
                                    {['XS', 'S', 'M', 'L', 'XL', 'XXL'].map(s => <option key={s} value={s}>{s}</option>)}
                                </select>
                            </div>
                            <div className="flex items-center gap-2">
                                <button onClick={() => { onUpdateOutfit(order.id!, selectedOutfit, selectedSize).catch(e => console.error(e)); setEditing(false) }} className="bg-lime-glow text-emerald-pine px-4 py-2 rounded-lg text-xs font-bold hover:bg-lime-glow/90 flex-1">✓ Save</button>
                                <button onClick={() => { setSelectedOutfit(outfitName); setSelectedSize(order.size || 'M'); setEditing(false) }} className="text-white/70 px-4 py-2 hover:bg-white/10 rounded-lg"><X className="w-4 h-4" /></button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex items-center gap-2 mb-2">
                            <p className="text-base font-bold text-white">{outfitName || 'Unknown'}</p>
                            {outfitName && (
                                <button onClick={() => setEditing(true)} className="text-lime-glow p-1.5 hover:bg-lime-glow/20 rounded-lg transition-colors" title="Edit outfit name">
                                    <Edit2 className="w-3.5 h-3.5" />
                                </button>
                            )}
                        </div>
                    )}

                    <div className="flex items-center gap-3 text-xs text-white/70 flex-wrap">
                        <span>📅 {dateStr}</span>
                        {order.sku && <span className="font-mono text-lime-glow/70">SKU {order.sku}</span>}
                        {order.size && <span className="bg-black/20 border border-lime-glow/30 px-2 py-0.5 rounded font-semibold text-white">Size {order.size}</span>}
                        {editingPaymentMethod ? (
                            <div className="flex items-center gap-1">
                                <select value={paymentMethod} onChange={e => setPaymentMethod(e.target.value)} className="p-1 bg-black/50 border border-lime-glow/50 rounded text-xs text-white">
                                    <option value="Prepaid">Prepaid</option>
                                    <option value="COD">COD</option>
                                </select>
                                <button onClick={() => handleSavePaymentMethod().catch(e => console.error(e))} disabled={savingPaymentMethod} className="bg-lime-glow text-emerald-pine px-1.5 py-0.5 rounded text-xs font-bold disabled:opacity-50">{savingPaymentMethod ? '…' : '✓'}</button>
                                <button onClick={() => { setPaymentMethod(order.payment_method || order.paymentMethod || 'Prepaid'); setEditingPaymentMethod(false) }} className="border border-lime-glow text-lime-glow px-1.5 py-0.5 rounded text-xs font-bold">✕</button>
                            </div>
                        ) : (
                            <span
                                className={`px-2 py-0.5 rounded font-semibold cursor-pointer hover:opacity-80 ${(order.payment_method || order.paymentMethod || 'Prepaid') === 'COD' ? 'bg-amber-600/20 border border-amber-600/60 text-amber-300' : 'bg-emerald-700/20 border border-emerald-700/60 text-emerald-300'}`}
                                onClick={() => setEditingPaymentMethod(true)}
                                title="Click to edit"
                            >
                                {order.payment_method || order.paymentMethod || 'Prepaid'}
                            </span>
                        )}
                    </div>
                </div>

                <div className="text-right flex-shrink-0">
                    {editingPrice ? (
                        <div className="flex flex-col gap-2 items-end">
                            <input type="number" value={editedPrice} onChange={e => setEditedPrice(e.target.value)} className="w-24 p-1 bg-black/50 border border-lime-glow/50 rounded text-xs text-white font-bold text-right" placeholder="₹" />
                            <div className="flex gap-1">
                                <button onClick={() => handleSavePrice().catch(e => console.error(e))} disabled={savingPrice} className="bg-lime-glow text-emerald-pine px-2 py-1 rounded text-xs font-bold disabled:opacity-50">{savingPrice ? '…' : '✓'}</button>
                                <button onClick={() => { setEditedPrice(String(getOrderCost(order))); setEditingPrice(false) }} className="border border-lime-glow text-lime-glow px-2 py-1 rounded text-xs font-bold">✕</button>
                            </div>
                        </div>
                    ) : (
                        <div className="flex flex-col items-end gap-1">
                            <p className="text-2xl font-bold text-lime-glow">₹{orderCost}</p>
                            <button onClick={() => setEditingPrice(true)} className="text-lime-glow p-1 hover:bg-lime-glow/20 rounded-lg text-xs" title="Edit price">✏️</button>
                        </div>
                    )}
                </div>
            </div>

            {importedData && Object.keys(importedData).length > 0 && (
                <div className="mt-3 pt-3 border-t border-emerald-pine/60">
                    <p className="text-xs font-bold text-lime-glow uppercase mb-2">📦 Order Details</p>
                    <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                        {Object.entries(importedData).slice(0, 6).map(([key, value]) => (
                            <div key={key} className="bg-black/50 border border-emerald-pine/60 px-2 py-1 rounded">
                                <p className="text-xs text-lime-glow/80">{key}</p>
                                <p className="text-sm font-semibold text-white truncate">{value}</p>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {!hideCosts && <div className="mt-3 pt-3 border-t border-emerald-pine/60">
                <div className="flex justify-between items-center mb-2">
                    <p className="text-xs font-bold text-lime-glow uppercase">💰 Costs</p>
                    {!editingCosts && <button onClick={() => setEditingCosts(true)} className="text-lime-glow p-1 hover:bg-lime-glow/20 rounded-lg text-xs" title="Edit costs">✏️ Edit</button>}
                </div>
                {editingCosts ? (
                    <div className="space-y-2 mb-2">
                        <div className="grid grid-cols-2 gap-2">
                            {(['stitchingCost', 'fabricCost', 'deliveryCost', 'codCharge', 'acquisitionCost'] as const).map((key, i) => (
                                <div key={key}>
                                    <label className="text-xs text-lime-glow/70">{['Stitching', 'Fabric', 'Delivery', 'COD Charge', 'Acq/Other'][i]}</label>
                                    <input type="number" value={costs[key]} onChange={e => setCosts({ ...costs, [key]: e.target.value })} className={`w-full p-1 border rounded text-xs text-white ${key === 'codCharge' ? 'bg-amber-900/30 border-amber-500/50' : 'bg-black/50 border-lime-glow/50'}`} placeholder="₹" />
                                </div>
                            ))}
                        </div>
                        <div className="flex gap-2">
                            <button onClick={() => handleSaveCosts().catch(e => console.error(e))} disabled={savingCosts} className="flex-1 bg-lime-glow text-emerald-pine px-2 py-1 rounded text-xs font-bold disabled:opacity-50">{savingCosts ? 'Saving…' : 'Save'}</button>
                            <button onClick={() => setEditingCosts(false)} className="flex-1 border border-lime-glow text-lime-glow px-2 py-1 rounded text-xs font-bold">Cancel</button>
                        </div>
                    </div>
                ) : (
                    <div className="grid grid-cols-3 gap-2 text-xs">
                        <div className="bg-black/50 border border-emerald-pine/60 px-2 py-1 rounded"><p className="text-lime-glow/70">Stitching</p><p className="font-bold text-white">{formatCurrency(parseFloat(costs.stitchingCost))}</p></div>
                        <div className="bg-black/50 border border-emerald-pine/60 px-2 py-1 rounded"><p className="text-lime-glow/70">Fabric</p><p className="font-bold text-white">{formatCurrency(parseFloat(costs.fabricCost))}</p></div>
                        <div className="bg-black/50 border border-emerald-pine/60 px-2 py-1 rounded"><p className="text-lime-glow/70">Delivery</p><p className="font-bold text-white">{formatCurrency(parseFloat(costs.deliveryCost))}</p></div>
                        <div className="bg-amber-900/20 border border-amber-500/60 px-2 py-1 rounded"><p className="text-amber-300/70">COD Charge</p><p className="font-bold text-amber-300">{formatCurrency(parseFloat(costs.codCharge))}</p></div>
                        <div className="bg-black/50 border border-emerald-pine/60 px-2 py-1 rounded"><p className="text-lime-glow/70">Acq/Other</p><p className="font-bold text-white">{formatCurrency(parseFloat(costs.acquisitionCost))}</p></div>
                    </div>
                )}
            </div>}
        </div>
    )
}

// ─── CustomerDetailModal ──────────────────────────────────────────────────────

function CustomerDetailModal({ customer, onClose, allOrders = [], inventoryItems = [], onDataChanged }: {
    customer: Customer | null
    onClose: () => void
    allOrders?: Order[]
    inventoryItems?: InventoryItem[]
    onDataChanged?: () => Promise<void>
}) {
    const hideCosts = isOperationsManager(useAuth().userProfile)
    const [isEditing, setIsEditing] = useState(false)
    const [editForm, setEditForm] = useState({
        name: customer?.name || '',
        phone: customer?.phone || '',
        address: customer?.address || '',
        email: customer?.email || '',
        city: customer?.city || '',
        state: customer?.state || '',
    })
    const [saving, setSaving] = useState(false)

    // Multi-product per order (add additional line items to an existing order #)
    const [showAddItem, setShowAddItem] = useState(false)
    const [addingItem, setAddingItem] = useState(false)
    const [newItem, setNewItem] = useState({
        orderNumber: '',
        outfitName: '',
        size: 'M',
        quantity: '1',
        sellingPrice: '',
    })

    const outfitOptions = useMemo(() => inventoryItems.filter(item => item.type === 'outfit'), [inventoryItems])

    const customerOrders = useMemo((): ExtendedOrder[] => {
        if (!customer) return []
        const name = customer.name.toLowerCase().trim()
        return allOrders
            .filter(o => getOrderCustomerName(o).toLowerCase().trim() === name)
            .map(order => {
                const outfitName = getOrderOutfitName(order)
                const matchesInventory = !outfitName || outfitOptions.some(o => (o.name || '').toLowerCase() === outfitName.toLowerCase())
                return { ...order, matchesInventory }
            })
            .sort((a, b) => getOrderCreatedMs(b) - getOrderCreatedMs(a))
    }, [customer, allOrders, outfitOptions])

    const unmatchedOrders = customerOrders.filter(o => !o.matchesInventory && getOrderOutfitName(o))

    const customerStats = useMemo(() => {
        const totalSpent = customerOrders.reduce((sum, o) => sum + getOrderCost(o), 0)
        const totalOrders = customerOrders.length
        const avgOrderValue = totalOrders > 0 ? totalSpent / totalOrders : 0
        return { totalSpent, totalOrders, avgOrderValue }
    }, [customerOrders])

    const outfitProfitStats = useMemo(() => {
        const profitByOutfit: Record<string, { orders: ExtendedOrder[]; totalProfit: number; totalSelling: number }> = {}
        customerOrders.forEach(order => {
            const name = getOrderOutfitName(order) || 'Unknown'
            const selling = getOrderCost(order)
            const qty = parseInt(String(order.quantity)) || 1
            const stitch = cleanNumber(order.stitching_cost) || cleanNumber(order.stitchingCost)
            const stitchPer = cleanNumber(order.stitching_cost_per_piece) || cleanNumber(order.stitchingCostPerPiece)
            const fab = cleanNumber(order.fabric_cost) || cleanNumber(order.fabricCost)
            const fabPer = cleanNumber(order.fabric_cost_per_piece) || cleanNumber(order.fabricCostPerPiece)
            const stitchTotal = stitch > 0 ? stitch : (stitchPer > 0 ? stitchPer * qty : 250)
            const fabTotal = fab > 0 ? fab : (fabPer > 0 ? fabPer * qty : 200)
            const delivery = cleanNumber(order.delivery_cost) || cleanNumber(order.deliveryCost) || 150
            const acquisition = cleanNumber(order.acquisition_cost) || cleanNumber(order.acquisitionCost) || 500
            const cod = cleanNumber(order.cod_charge) || cleanNumber(order.codCharge) || 0
            const profit = selling - (stitchTotal + fabTotal + delivery + acquisition + cod)
            if (!profitByOutfit[name]) profitByOutfit[name] = { orders: [], totalProfit: 0, totalSelling: 0 }
            profitByOutfit[name].orders.push(order)
            profitByOutfit[name].totalProfit += profit
            profitByOutfit[name].totalSelling += selling
        })
        return Object.fromEntries(
            Object.entries(profitByOutfit).map(([outfit, data]) => [outfit, {
                count: data.orders.length,
                avgProfitPercent: data.totalSelling > 0 ? (data.totalProfit / data.totalSelling) * 100 : 0,
                totalProfit: data.totalProfit,
            }])
        )
    }, [customerOrders])

    const handleSaveCustomer = async () => {
        if (!editForm.name.trim()) { alert('Customer name is required'); return }
        setSaving(true)
        try {
            await Promise.all(customerOrders.map(order =>
                supabase.from('production_orders').update({
                    customerName: editForm.name,
                    phone: editForm.phone || order.phone,
                    address: editForm.address || order.address,
                    email: editForm.email || order.email,
                    city: editForm.city || order.city,
                    state: editForm.state || order.state,
                    updatedAt: new Date().toISOString(),
                }).eq('id', order.id!)
            ))
            if (onDataChanged) await onDataChanged()
            setIsEditing(false)
        } catch (err) { console.error(err); alert('Error updating customer') }
        finally { setSaving(false) }
    }

    const handleUpdateOutfitName = async (orderId: string, newOutfitName: string, newSize: string) => {
        if (!newOutfitName) return
        const outfit = inventoryItems.find(item => item.type === 'outfit' && (item.name || '').toLowerCase() === newOutfitName.toLowerCase())
        try {
            const { error } = await supabase.from('production_orders').update({
                outfitName: newOutfitName,
                imageUrl: outfit?.image_url || outfit?.imageUrl || '',
                ...(newSize ? { size: newSize } : {}),
                updatedAt: new Date().toISOString(),
            }).eq('id', orderId)
            if (error) throw error
            alert(`Order updated!\nOutfit: ${newOutfitName}${newSize ? `\nSize: ${newSize}` : ''}`)
            if (onDataChanged) await onDataChanged()
        } catch (err) { console.error(err); alert('Error updating order') }
    }

    const handleDeleteOrder = async (orderId: string, orderNumber: string) => {
        if (!window.confirm(`Delete order #${orderNumber}? This cannot be undone.`)) return
        try {
            const { error } = await supabase.from('production_orders').delete().eq('id', orderId)
            if (error) throw error
            if (onDataChanged) await onDataChanged()
        } catch (err) { console.error(err); alert('Error deleting order') }
    }

    // Distinct order numbers for this customer (for the "add line item" picker)
    const customerOrderNumbers = useMemo(() => {
        const seen = new Set<string>()
        const out: string[] = []
        for (const o of customerOrders) {
            const n = (o.orderNumber || o.order_number || '').toString()
            if (n && !seen.has(n)) { seen.add(n); out.push(n) }
        }
        return out
    }, [customerOrders])

    const handleAddLineItem = async () => {
        const orderNum = newItem.orderNumber.trim()
        if (!orderNum) { alert('Pick an order number'); return }
        if (!newItem.outfitName.trim()) { alert('Pick an outfit'); return }
        const price = parseFloat(newItem.sellingPrice) || 0
        const qty = parseInt(newItem.quantity) || 1
        // Find the parent order (any sibling with same orderNumber) to inherit shared fields
        const parent = customerOrders.find(o => (o.orderNumber || o.order_number) === orderNum)
        if (!parent) { alert('Parent order not found'); return }
        const outfit = outfitOptions.find(item => (item.name || '').toLowerCase() === newItem.outfitName.toLowerCase())
        setAddingItem(true)
        try {
            const { error } = await supabase.from('production_orders').insert({
                id: crypto.randomUUID(),
                orderNumber: orderNum,
                customerName: customer?.name || (parent.customerName || parent.customer_name || ''),
                phone: parent.phone || '',
                address: parent.address || '',
                city: parent.city || '',
                state: parent.state || '',
                email: parent.email || '',
                platform: parent.platform || '',
                source: parent.source || '',
                status: parent.status || 'Ready to Ship',
                paymentMethod: (parent as ExtendedOrder).paymentMethod || (parent as ExtendedOrder).payment_method || 'Prepaid',
                outfitName: newItem.outfitName,
                imageUrl: outfit?.image_url || outfit?.imageUrl || '',
                size: newItem.size,
                quantity: qty,
                sellingPrice: price,
                finalSellingPrice: price,
                orderTotal: price,
                createdAt: new Date().toISOString(),
                updatedAt: new Date().toISOString(),
            })
            if (error) throw error
            setNewItem({ orderNumber: '', outfitName: '', size: 'M', quantity: '1', sellingPrice: '' })
            setShowAddItem(false)
            if (onDataChanged) await onDataChanged()
        } catch (err: unknown) {
            console.error(err)
            alert(`Error adding line item: ${err instanceof Error ? err.message : 'Unknown error'}`)
        } finally { setAddingItem(false) }
    }

    if (!customer) return null

    return (
        <div className="fixed inset-0 bg-black/70 z-[60] flex items-end sm:items-center justify-center modal-enter backdrop-blur-sm">
            <div className="w-full sm:max-w-2xl rounded-t-3xl sm:rounded-3xl max-h-[90vh] overflow-hidden flex flex-col shadow-2xl border border-lime-glow/30 bg-black">
                <div className="bg-emerald-pine p-6 border-b border-lime-glow/40 flex justify-between items-center flex-shrink-0 text-white">
                    <h3 className="font-bold text-lg">{isEditing ? 'Edit Customer' : customer.name}</h3>
                    <div className="flex items-center gap-2">
                        {!isEditing && (
                            <button onClick={() => setIsEditing(true)} className="p-2 rounded-full bg-white/10 hover:bg-white/20 text-white">
                                <Edit2 className="w-5 h-5" />
                            </button>
                        )}
                        <button onClick={onClose} className="p-2 rounded-full bg-white/5 hover:bg-white/15 text-white/80">
                            <X className="w-5 h-5" />
                        </button>
                    </div>
                </div>

                <div className="p-6 overflow-y-auto flex-1 text-white">
                    {isEditing ? (
                        <div className="space-y-4 mb-6">
                            <div>
                                <label className="text-xs font-bold text-lime-glow">Name *</label>
                                <input value={editForm.name} onChange={e => setEditForm({ ...editForm, name: e.target.value })} className="w-full p-3 border-2 border-lime-glow/70 rounded-xl mt-1 bg-gray-900/80 text-white" placeholder="Customer name" />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-lime-glow">Phone</label>
                                    <input value={editForm.phone} onChange={e => setEditForm({ ...editForm, phone: e.target.value })} className="w-full p-3 border-2 border-lime-glow/70 rounded-xl mt-1 bg-gray-900/80 text-white" placeholder="Phone number" />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-lime-glow">Email</label>
                                    <input value={editForm.email} onChange={e => setEditForm({ ...editForm, email: e.target.value })} className="w-full p-3 border-2 border-lime-glow/70 rounded-xl mt-1 bg-gray-900/80 text-white" placeholder="Email" />
                                </div>
                            </div>
                            <div>
                                <label className="text-xs font-bold text-lime-glow">Address</label>
                                <input value={editForm.address} onChange={e => setEditForm({ ...editForm, address: e.target.value })} className="w-full p-3 border-2 border-lime-glow/70 rounded-xl mt-1 bg-gray-900/80 text-white" placeholder="Street address" />
                            </div>
                            <div className="grid grid-cols-2 gap-3">
                                <div>
                                    <label className="text-xs font-bold text-lime-glow">City</label>
                                    <input value={editForm.city} onChange={e => setEditForm({ ...editForm, city: e.target.value })} className="w-full p-3 border-2 border-lime-glow/70 rounded-xl mt-1 bg-gray-900/80 text-white" placeholder="City" />
                                </div>
                                <div>
                                    <label className="text-xs font-bold text-lime-glow">State</label>
                                    <input value={editForm.state} onChange={e => setEditForm({ ...editForm, state: e.target.value })} className="w-full p-3 border-2 border-lime-glow/70 rounded-xl mt-1 bg-gray-900/80 text-white" placeholder="State" />
                                </div>
                            </div>
                            <div className="flex gap-2 pt-2">
                                <button onClick={() => handleSaveCustomer().catch(e => console.error(e))} disabled={saving} className="flex-1 bg-lime-glow text-emerald-pine py-3 rounded-xl font-bold flex items-center justify-center gap-2 disabled:opacity-50">
                                    <Save className="w-4 h-4" />
                                    {saving ? 'Saving…' : 'Save Changes'}
                                </button>
                                <button onClick={() => { setIsEditing(false); setEditForm({ name: customer.name, phone: customer.phone || '', address: customer.address || '', email: customer.email || '', city: customer.city || '', state: customer.state || '' }) }} className="px-6 py-3 border-2 border-lime-glow rounded-xl font-bold text-lime-glow hover:bg-lime-glow/10">
                                    Cancel
                                </button>
                            </div>
                        </div>
                    ) : (
                        <>
                            {/* Customer Summary */}
                            <div className="bg-emerald-pine p-5 rounded-2xl text-white mb-4 shadow-lg border border-lime-glow/40">
                                <div className="flex items-center gap-4 mb-4">
                                    <div className="w-16 h-16 rounded-full bg-white flex items-center justify-center font-bold text-xl border-2 border-white/30 text-emerald-pine">
                                        {customer.name.substring(0, 2).toUpperCase()}
                                    </div>
                                    <div className="flex-1">
                                        <p className="font-bold text-lg text-white">{customer.name}</p>
                                        <div className="flex flex-wrap gap-2 mt-1">
                                            {customer.phone && <span className="text-xs bg-white text-emerald-pine px-2 py-0.5 rounded-full">📞 {customer.phone}</span>}
                                            {customer.email && <span className="text-xs bg-white text-emerald-pine px-2 py-0.5 rounded-full">✉️ {customer.email}</span>}
                                        </div>
                                    </div>
                                </div>
                                <div className="grid grid-cols-3 gap-3">
                                    <div className="bg-emerald-900/80 rounded-xl p-3 text-center border border-lime-glow/30">
                                        <p className="text-2xl font-bold text-white">₹{(customerStats.totalSpent / 1000).toFixed(1)}k</p>
                                        <p className="text-xs text-lime-glow mt-1">Total Spent</p>
                                    </div>
                                    <div className="bg-emerald-900/80 rounded-xl p-3 text-center border border-lime-glow/30">
                                        <p className="text-2xl font-bold text-white">{customerStats.totalOrders}</p>
                                        <p className="text-xs text-lime-glow mt-1">Total Orders</p>
                                    </div>
                                    <div className="bg-emerald-900/80 rounded-xl p-3 text-center border border-lime-glow/30">
                                        <p className="text-2xl font-bold text-white">₹{customerStats.avgOrderValue.toFixed(0)}</p>
                                        <p className="text-xs text-lime-glow mt-1">Avg Order</p>
                                    </div>
                                </div>
                            </div>

                            {customer.address && (
                                <div className="bg-gray-900/80 border border-emerald-pine/60 p-4 rounded-xl mb-4">
                                    <p className="text-xs font-bold text-lime-glow uppercase mb-1">Address</p>
                                    <p className="text-sm text-white">
                                        {customer.address}{customer.city ? `, ${customer.city}` : ''}{customer.state ? `, ${customer.state}` : ''}
                                    </p>
                                </div>
                            )}

                            {customer.customFields && Object.keys(customer.customFields).length > 0 && (
                                <div className="mb-4">
                                    <h4 className="text-xs font-bold text-lime-glow uppercase tracking-wide mb-2 flex items-center gap-2">
                                        <span className="w-1 h-4 bg-lime-glow rounded"></span>
                                        Imported Data
                                    </h4>
                                    <div className="bg-gray-900/80 border border-emerald-pine/60 p-4 rounded-xl">
                                        <div className="grid grid-cols-2 gap-x-4 gap-y-2">
                                            {Object.entries(customer.customFields).map(([key, value]) => (
                                                <div key={key}>
                                                    <p className="text-xs text-lime-glow font-semibold">{key}</p>
                                                    <p className="text-sm text-white">{value}</p>
                                                </div>
                                            ))}
                                        </div>
                                    </div>
                                </div>
                            )}
                        </>
                    )}

                    {/* Unmatched Orders Warning */}
                    {!isEditing && unmatchedOrders.length > 0 && (
                        <div className="bg-amber-100 border-l-4 border-lime-glow p-4 rounded-xl mb-4 text-emerald-pine">
                            <div className="flex items-start gap-2">
                                <AlertTriangle className="w-5 h-5 text-emerald-pine flex-shrink-0 mt-0.5" />
                                <div className="flex-1">
                                    <h4 className="font-bold text-emerald-pine text-sm mb-1">{unmatchedOrders.length} Order{unmatchedOrders.length > 1 ? 's' : ''} Need Outfit Matching</h4>
                                    <p className="text-xs text-emerald-pine/80">Update outfit names below to match your inventory</p>
                                </div>
                            </div>
                        </div>
                    )}

                    {/* Order History */}
                    {!isEditing && (
                        <div>
                            <div className="flex items-center justify-between mb-3">
                                <h4 className="text-sm font-bold text-lime-glow flex items-center gap-2">
                                    <Package className="w-4 h-4" />
                                    Order History ({customerOrders.length})
                                </h4>
                                {customerOrderNumbers.length > 0 && (
                                    <button
                                        onClick={() => setShowAddItem(v => !v)}
                                        className="text-xs font-bold px-3 py-1.5 rounded-lg bg-lime-glow/20 border border-lime-glow text-lime-glow hover:bg-lime-glow/30 flex items-center gap-1"
                                    >
                                        <Plus className="w-3.5 h-3.5" />{showAddItem ? 'Cancel' : 'Add Line Item'}
                                    </button>
                                )}
                            </div>

                            {showAddItem && (
                                <div className="mb-4 p-3 rounded-xl bg-black/60 border border-lime-glow/40 space-y-2">
                                    <p className="text-xs text-lime-glow/80 font-semibold">Add another product to an existing order #</p>
                                    <div className="grid grid-cols-2 gap-2">
                                        <div>
                                            <label className="text-[10px] text-lime-glow/70">Order #</label>
                                            <select
                                                value={newItem.orderNumber}
                                                onChange={e => setNewItem({ ...newItem, orderNumber: e.target.value })}
                                                className="w-full p-2 text-xs rounded bg-gray-900 border border-lime-glow/50 text-white"
                                            >
                                                <option value="">Select…</option>
                                                {customerOrderNumbers.map(n => (
                                                    <option key={n} value={n}>{n}</option>
                                                ))}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="text-[10px] text-lime-glow/70">Outfit</label>
                                            <select
                                                value={newItem.outfitName}
                                                onChange={e => setNewItem({ ...newItem, outfitName: e.target.value })}
                                                className="w-full p-2 text-xs rounded bg-gray-900 border border-lime-glow/50 text-white"
                                            >
                                                <option value="">Select…</option>
                                                {outfitOptions.map(o => (
                                                    <option key={o.id || o.name} value={o.name || ''}>{o.name}</option>
                                                ))}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="text-[10px] text-lime-glow/70">Size</label>
                                            <select
                                                value={newItem.size}
                                                onChange={e => setNewItem({ ...newItem, size: e.target.value })}
                                                className="w-full p-2 text-xs rounded bg-gray-900 border border-lime-glow/50 text-white"
                                            >
                                                {['XS','S','M','L','XL','XXL','3XL','Free'].map(s => <option key={s} value={s}>{s}</option>)}
                                            </select>
                                        </div>
                                        <div>
                                            <label className="text-[10px] text-lime-glow/70">Qty</label>
                                            <input
                                                type="number"
                                                min={1}
                                                value={newItem.quantity}
                                                onChange={e => setNewItem({ ...newItem, quantity: e.target.value })}
                                                className="w-full p-2 text-xs rounded bg-gray-900 border border-lime-glow/50 text-white"
                                            />
                                        </div>
                                        <div className="col-span-2">
                                            <label className="text-[10px] text-lime-glow/70">Selling Price (₹)</label>
                                            <input
                                                type="number"
                                                value={newItem.sellingPrice}
                                                onChange={e => setNewItem({ ...newItem, sellingPrice: e.target.value })}
                                                className="w-full p-2 text-xs rounded bg-gray-900 border border-lime-glow/50 text-white"
                                                placeholder="0"
                                            />
                                        </div>
                                    </div>
                                    <button
                                        onClick={() => handleAddLineItem().catch(e => console.error(e))}
                                        disabled={addingItem}
                                        className="w-full bg-lime-glow text-emerald-pine font-bold py-2 rounded-lg text-xs disabled:opacity-50"
                                    >
                                        {addingItem ? 'Adding…' : 'Add Line Item'}
                                    </button>
                                </div>
                            )}

                            {Object.keys(outfitProfitStats).length > 0 && (
                                <div className="mb-4 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-4">
                                    {Object.entries(outfitProfitStats).map(([outfit, stats]) => (
                                        <div key={outfit} className="bg-black/50 border border-emerald-pine/60 rounded-lg p-2">
                                            <p className="text-xs text-lime-glow/70 font-semibold truncate">{outfit}</p>
                                            <p className="text-xs text-white/70">Orders: {stats.count}</p>
                                            {!hideCosts && <><p className={`text-sm font-bold ${stats.avgProfitPercent >= 0 ? 'text-lime-glow' : 'text-red-400'}`}>{stats.avgProfitPercent.toFixed(1)}% profit</p>
                                            <p className={`text-xs font-semibold ${stats.totalProfit >= 0 ? 'text-lime-glow' : 'text-red-400'}`}>₹{Math.round(stats.totalProfit)}</p></>}
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="space-y-3">
                                {customerOrders.map((order, idx) => (
                                    <OrderRow key={idx} order={order} outfitOptions={outfitOptions} onUpdateOutfit={handleUpdateOutfitName} onDeleteOrder={handleDeleteOrder} onDataChanged={onDataChanged} />
                                ))}
                                {customerOrders.length === 0 && (
                                    <div className="text-center py-6 text-gray-400 text-sm">No orders yet</div>
                                )}
                            </div>
                        </div>
                    )}
                </div>
            </div>
        </div>
    )
}

// ─── Component ────────────────────────────────────────────────────────────────

export default function Customers({
    allOrders = [],
    inventoryItems = [],
    onDataChanged,
    searchTerm = '',
    setSearchTerm = () => {},
    onViewCustomer,
    onDeleteCustomer,
    onAddCustomer,
}: CustomersProps) {
    const [deleteConfirm, setDeleteConfirm] = useState<string | null>(null)
    const [showAddModal, setShowAddModal] = useState(false)
    const [sortBy, setSortBy] = useState<SortBy>('name')
    const [platformFilter, setPlatformFilter] = useState<PlatformFilter>('all')
    const [selectedCustomers, setSelectedCustomers] = useState<Set<string>>(new Set())
    const [newCustomer, setNewCustomer] = useState<NewCustomer>({ ...BLANK_CUSTOMER })
    const [viewCustomer, setViewCustomer] = useState<Customer | null>(null)
    // Local search state — parent often doesn't wire setSearchTerm, so self-manage.
    const [localSearch, setLocalSearch] = useState(searchTerm || '')
    const effectiveSearch = localSearch
    const updateSearch = (v: string) => {
        setLocalSearch(v)
        if (setSearchTerm) setSearchTerm(v)
    }

    const resetNewCustomer = () => setNewCustomer({ ...BLANK_CUSTOMER })

    const toggleSelectCustomer = (customerName: string) => {
        const newSet = new Set(selectedCustomers)
        if (newSet.has(customerName)) newSet.delete(customerName)
        else newSet.add(customerName)
        setSelectedCustomers(newSet)
    }

    const toggleSelectAll = () => {
        if (selectedCustomers.size === customerList.length) setSelectedCustomers(new Set())
        else setSelectedCustomers(new Set(customerList.map(c => c.name)))
    }

    const handleBulkDelete = () => {
        if (selectedCustomers.size === 0) return
        setDeleteConfirm('bulk')
    }

    const confirmBulkDelete = async () => {
        const names = Array.from(selectedCustomers)
        try {
            for (const name of names) {
                const ordersToDelete = allOrders.filter(o => getOrderCustomerName(o).toLowerCase() === name.toLowerCase())
                await Promise.all(ordersToDelete.map(o => supabase.from('production_orders').delete().eq('id', o.id!)))
            }
            if (onDataChanged) await onDataChanged()
        } catch (err) { console.error(err); alert('Error deleting customers') }
        setSelectedCustomers(new Set())
        setDeleteConfirm(null)
    }

    const handleDeleteSingleCustomer = async (name: string) => {
        try {
            const ordersToDelete = allOrders.filter(o => getOrderCustomerName(o).toLowerCase() === name.toLowerCase())
            await Promise.all(ordersToDelete.map(o => supabase.from('production_orders').delete().eq('id', o.id!)))
            if (onDataChanged) await onDataChanged()
        } catch (err) { console.error(err); alert('Error deleting customer') }
        setDeleteConfirm(null)
    }

    const handleAddCustomer = async () => {
        if (!newCustomer.name.trim()) { alert('Name is required'); return }
        try {
            await supabase.from('customers').insert({
                name: newCustomer.name.trim(),
                phone: newCustomer.phone || '',
                email: newCustomer.email || '',
                address: newCustomer.address || '',
                city: newCustomer.city || '',
                state: newCustomer.state || '',
                source: newCustomer.source || 'Manual',
                created_at: new Date().toISOString(),
            })
            if (onDataChanged) await onDataChanged()
        } catch (err) { console.error(err) }
        resetNewCustomer()
        setShowAddModal(false)
    }

    const getCustomerStats = (customerName: string) => {
        if (!customerName) return null
        const name = customerName.toLowerCase().trim()
        // sort history newest-first so history[0] is the latest order
        const history = allOrders
            .filter(o => getOrderCustomerName(o).toLowerCase().trim() === name)
            .slice()
            .sort((a, b) => getOrderCreatedMs(b) - getOrderCreatedMs(a))
        const totalSpent = history.reduce((acc, o) => acc + (getOrderCost(o) || 0), 0)
        const totalItems = history.length
        const orderNumbers = history
            .map(o => getOrderNumber(o))
            .filter(Boolean)
        // numeric list sorted ascending by extracted trailing digits
        const orderNumbersNumeric = orderNumbers
            .map(extractOrderNumeric)
            .filter(n => n > 0)
            .sort((a, b) => a - b)
        const latestOrderMs = history.length ? getOrderCreatedMs(history[0]) : 0
        const platformsInHistory = Array.from(new Set(history.map(o => normalizePlatform(o.platform)).filter(Boolean)))
        const primaryPlatform = platformsInHistory[0] || 'manual'
        return { history, totalSpent, totalItems, orderNumbers, orderNumbersNumeric, latestOrderMs, platformsInHistory, primaryPlatform }
    }

    // All distinct platforms that appear in current orders, for the filter bar
    const availablePlatforms = useMemo(() => {
        const set = new Set<string>()
        allOrders.forEach(o => {
            const p = normalizePlatform(o.platform)
            if (p) set.add(p)
        })
        return Array.from(set).sort()
    }, [allOrders])

    const customerList = useMemo(() => {
        const uniqueCustomers = new Map<string, Customer>()
        allOrders.forEach(o => {
            const cname = getOrderCustomerName(o)
            if (cname) {
                const key = cname.toLowerCase().trim()
                const existing: Customer = uniqueCustomers.get(key) || {
                    name: cname,
                    phone: o.phone || '',
                    address: o.address || '',
                    email: o.email || '',
                    city: o.city || '',
                    state: o.state || '',
                    source: 'Order History',
                    customFields: (o.importedData || o.imported_data) || {},
                }
                if (o.phone) existing.phone = o.phone
                if (o.address) existing.address = o.address
                if (o.city) existing.city = o.city
                if (o.state) existing.state = o.state
                const imp = o.importedData || o.imported_data
                if (imp?.['Customer Email']) existing.email = imp['Customer Email']
                uniqueCustomers.set(key, existing)
            }
        })

        let list = Array.from(uniqueCustomers.values())

        if (effectiveSearch) {
            const term = effectiveSearch.toLowerCase().trim()
            list = list.filter(c => {
                if (c.name.toLowerCase().includes(term)) return true
                if (c.phone && c.phone.toLowerCase().includes(term)) return true
                if (c.email && c.email.toLowerCase().includes(term)) return true
                if (c.city && c.city.toLowerCase().includes(term)) return true
                // also match against order numbers belonging to this customer
                const stats = getCustomerStats(c.name)
                if (stats?.orderNumbers?.some(n => n.toLowerCase().includes(term))) return true
                return false
            })
        }

        if (platformFilter !== 'all') {
            list = list.filter(c => {
                const stats = getCustomerStats(c.name)
                if (!stats?.platformsInHistory?.length) return platformFilter === 'manual'
                return stats.platformsInHistory.includes(platformFilter)
            })
        }

        list.sort((a, b) => {
            const statsA = getCustomerStats(a.name)
            const statsB = getCustomerStats(b.name)
            switch (sortBy) {
                case 'name': return a.name.localeCompare(b.name)
                case 'orderNumber': {
                    // latest (largest) numeric order number first
                    const getNum = (s: ReturnType<typeof getCustomerStats>) => {
                        if (!s?.orderNumbersNumeric?.length) return 0
                        return s.orderNumbersNumeric[s.orderNumbersNumeric.length - 1]
                    }
                    return getNum(statsB) - getNum(statsA)
                }
                case 'orderValue': return (statsB?.totalSpent || 0) - (statsA?.totalSpent || 0)
                case 'orderDate': {
                    return (statsB?.latestOrderMs || 0) - (statsA?.latestOrderMs || 0)
                }
                case 'orderCount': return (statsB?.totalItems || 0) - (statsA?.totalItems || 0)
                case 'platform': {
                    const pA = statsA?.primaryPlatform || 'zzz'
                    const pB = statsB?.primaryPlatform || 'zzz'
                    return pA.localeCompare(pB)
                }
                default: return a.name.localeCompare(b.name)
            }
        })

        return list
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [allOrders, effectiveSearch, sortBy, platformFilter])

    const sortBtn = (value: SortBy, label: string) => (
        <button
            onClick={() => setSortBy(value)}
            className={`px-3 py-1 rounded-lg text-xs font-bold transition ${sortBy === value ? 'bg-lime-glow text-emerald-pine border-2 border-emerald-pine' : 'bg-emerald-pine/20 text-lime-glow border-2 border-lime-glow/40 hover:bg-emerald-pine/40'}`}
        >
            {label}
        </button>
    )

    return (
        <div className="space-y-6 fade-in">
            {/* Header */}
            <div className="flex justify-between items-center gap-3 mb-2">
                <h2 className="text-2xl font-bold text-lime-glow">Customers</h2>
                <div className="flex items-center gap-3">
                    {selectedCustomers.size > 0 && (
                        <div className="flex items-center gap-2 px-3 py-2 bg-red-500/20 border border-red-500 rounded-lg">
                            <span className="text-sm font-bold text-red-500">{selectedCustomers.size} selected</span>
                            <button onClick={handleBulkDelete} className="ml-2 px-3 py-1 bg-red-600 text-white rounded-lg text-xs font-bold hover:bg-red-700 transition flex items-center gap-1">
                                <Trash2 className="w-3 h-3" /> Delete
                            </button>
                        </div>
                    )}
                    <div className="text-xs text-emerald-pine font-bold bg-lime-glow px-3 py-1 rounded-full shadow-sm border border-emerald-pine/30">
                        {customerList.length} Total
                    </div>
                    <button onClick={() => setShowAddModal(true)} className="flex items-center gap-2 px-4 py-2 bg-emerald-pine text-lime-glow rounded-xl text-sm font-bold shadow-sm hover:shadow-md border border-lime-glow">
                        <Plus className="w-4 h-4" /> Add Customer
                    </button>
                </div>
            </div>

            {/* Search */}
            <div className="relative mb-4">
                <span className="absolute inset-y-0 left-0 pl-3 flex items-center text-emerald-pine">
                    <Search className="w-5 h-5" />
                </span>
                <input
                    className="w-full pl-10 p-3 bg-white text-black rounded-xl border-2 border-lime-glow shadow-sm text-sm placeholder-gray-400"
                    placeholder="Search by name, phone, email, city or order #..."
                    value={effectiveSearch}
                    onChange={e => updateSearch(e.target.value)}
                />
            </div>

            {/* Sort Options */}
            <div className="flex gap-2 flex-wrap mb-4">
                {sortBtn('name', 'A-Z')}
                {sortBtn('orderValue', '💰 Order Value')}
                {sortBtn('orderDate', '📅 Order Date')}
                {sortBtn('orderCount', '#️⃣ Order Count')}
                {sortBtn('orderNumber', '🔢 Latest Order #')}
                {sortBtn('platform', '🏪 Platform')}
            </div>

            {/* Platform Filter */}
            <div className="flex gap-2 flex-wrap mb-4 items-center">
                <span className="text-xs font-bold text-lime-glow self-center">Filter by Platform:</span>
                {(['all', ...availablePlatforms] as PlatformFilter[]).map(p => {
                    const active = platformFilter === p
                    const colorClass = active
                        ? p === 'shopify' ? 'bg-green-600 text-white border-2 border-green-500'
                            : p === 'shopdeck' ? 'bg-blue-600 text-white border-2 border-blue-500'
                            : p === 'amazon' ? 'bg-orange-500 text-white border-2 border-orange-400'
                            : p === 'myntra' ? 'bg-pink-600 text-white border-2 border-pink-500'
                            : p === 'flipkart' ? 'bg-yellow-500 text-black border-2 border-yellow-400'
                            : p === 'meesho' ? 'bg-fuchsia-600 text-white border-2 border-fuchsia-500'
                            : 'bg-lime-glow text-emerald-pine border-2 border-emerald-pine'
                        : 'bg-emerald-pine/20 text-lime-glow border-2 border-lime-glow/40 hover:bg-emerald-pine/40'
                    return (
                        <button
                            key={p}
                            onClick={() => setPlatformFilter(p)}
                            className={`px-3 py-1 rounded-lg text-xs font-bold transition ${colorClass}`}
                        >
                            {platformLabel(p)}
                        </button>
                    )
                })}
            </div>

            {/* Customer List */}
            <div className="grid grid-cols-1 gap-3">
                {customerList.length > 0 && (
                    <div className="bg-emerald-pine/20 p-3 rounded-xl border border-lime-glow/60 flex items-center gap-3">
                        <input type="checkbox" checked={selectedCustomers.size === customerList.length} onChange={toggleSelectAll} className="w-5 h-5 rounded border-2 border-lime-glow cursor-pointer" />
                        <span className="text-sm font-bold text-emerald-pine">{selectedCustomers.size === customerList.length ? 'Deselect All' : 'Select All'}</span>
                    </div>
                )}

                {customerList.map((customer, idx) => {
                    const stats = getCustomerStats(customer.name)
                    const isSelected = selectedCustomers.has(customer.name)
                    return (
                        <div key={idx} className={`bg-green-tea p-4 rounded-2xl shadow-card flex items-center justify-between border-2 transition ${isSelected ? 'border-blue-500 bg-blue-50/10' : 'border-lime-glow/60'}`}>
                            <div className="flex items-center gap-3 flex-1">
                                <input type="checkbox" checked={isSelected} onChange={() => toggleSelectCustomer(customer.name)} className="w-5 h-5 rounded border-2 border-lime-glow cursor-pointer" />
                                <div onClick={() => setViewCustomer(customer)} className="flex items-center gap-3 flex-1 cursor-pointer hover:opacity-80">
                                    <div className="h-10 w-10 rounded-full bg-emerald-pine/10 border border-lime-glow flex items-center justify-center text-emerald-pine font-bold text-sm">
                                        {customer.name.substring(0, 2).toUpperCase()}
                                    </div>
                                    <div>
                                        <h4 className="font-bold text-emerald-pine text-sm">{customer.name}</h4>
                                        <div className="flex items-center gap-2 text-[10px] text-emerald-pine/70">
                                            {customer.phone && <span>📞 {customer.phone}</span>}
                                            {stats?.orderNumbers && stats.orderNumbers.length > 0 && (
                                                <span className="font-mono">Orders: {stats.orderNumbers.join(', ')}</span>
                                            )}
                                            {customer.source === 'Saved' && (
                                                <span className="bg-lime-glow text-emerald-pine px-1 rounded border border-emerald-pine/40">Imported</span>
                                            )}
                                            {stats?.history && stats.history.length > 0 && (() => {
                                                const key = normalizePlatform(stats.history[0].platform)
                                                const style =
                                                    key === 'shopify' ? 'bg-green-600/80 text-white border-green-500'
                                                    : key === 'shopdeck' ? 'bg-blue-600/80 text-white border-blue-500'
                                                    : key === 'amazon' ? 'bg-orange-500/80 text-white border-orange-400'
                                                    : key === 'myntra' ? 'bg-pink-600/80 text-white border-pink-500'
                                                    : key === 'flipkart' ? 'bg-yellow-500/90 text-black border-yellow-400'
                                                    : key === 'meesho' ? 'bg-fuchsia-600/80 text-white border-fuchsia-500'
                                                    : 'bg-gray-600/80 text-white border-gray-500'
                                                return (
                                                    <span className={`font-bold px-1.5 py-0.5 rounded border ${style}`} title={platformLabel(key)}>
                                                        {platformLabel(key)}
                                                    </span>
                                                )
                                            })()}
                                        </div>
                                    </div>
                                </div>
                            </div>
                            <div className="text-right flex items-center gap-3">
                                <div>
                                    <p className="text-lg font-bold text-emerald-pine">{stats?.totalItems ?? 0}</p>
                                    <p className="text-[10px] text-emerald-pine/60 uppercase">Orders</p>
                                </div>
                                {!isSelected && (
                                    <button onClick={e => { e.stopPropagation(); setDeleteConfirm(customer.name) }} className="p-2 text-red-500 hover:bg-red-50 rounded-lg transition" title="Delete customer and all orders">
                                        <Trash2 className="w-4 h-4" />
                                    </button>
                                )}
                            </div>
                        </div>
                    )
                })}

                {customerList.length === 0 && (
                    <div className="text-center py-10 text-emerald-pine/70">
                        <Users className="w-12 h-12 mx-auto mb-2 opacity-20 text-emerald-pine" />
                        <p>No customers found.</p>
                    </div>
                )}
            </div>

            {/* Delete Confirmation */}
            {deleteConfirm && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black bg-opacity-50" onClick={() => setDeleteConfirm(null)}>
                    <div className="bg-white rounded-2xl p-6 max-w-sm mx-4 shadow-xl" onClick={e => e.stopPropagation()}>
                        <h3 className="text-lg font-bold text-gray-900 mb-2">
                            {deleteConfirm === 'bulk' ? `Delete ${selectedCustomers.size} Customers?` : 'Delete Customer?'}
                        </h3>
                        <p className="text-sm text-gray-600 mb-4">
                            {deleteConfirm === 'bulk'
                                ? <><strong>{selectedCustomers.size} customers</strong> and all their orders will be permanently deleted.</>
                                : <>All orders for <strong>{deleteConfirm}</strong> will be permanently deleted.</>}
                        </p>
                        <div className="flex gap-2">
                            <button onClick={() => setDeleteConfirm(null)} className="flex-1 px-4 py-2 bg-gray-100 text-gray-700 rounded-lg font-semibold hover:bg-gray-200">Cancel</button>
                            <button
                                onClick={() => {
                                    if (deleteConfirm === 'bulk') confirmBulkDelete().catch(e => console.error(e))
                                    else handleDeleteSingleCustomer(deleteConfirm).catch(e => console.error(e))
                                }}
                                className="flex-1 px-4 py-2 bg-red-600 text-white rounded-lg font-semibold hover:bg-red-700"
                            >
                                Delete
                            </button>
                        </div>
                    </div>
                </div>
            )}

            {/* Add Customer Modal */}
            {showAddModal && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60" onClick={() => setShowAddModal(false)}>
                    <div className="bg-green-tea rounded-2xl p-6 w-full max-w-lg mx-4 shadow-2xl border-2 border-lime-glow" onClick={e => e.stopPropagation()}>
                        <div className="flex justify-between items-center mb-4">
                            <h3 className="text-xl font-bold text-emerald-pine">Add Customer</h3>
                            <button onClick={() => setShowAddModal(false)} className="text-emerald-pine/60 hover:text-emerald-pine font-bold">✕</button>
                        </div>
                        <div className="grid grid-cols-2 gap-3">
                            <div className="col-span-2">
                                <label className="text-xs font-bold text-emerald-pine uppercase">Name *</label>
                                <input className="w-full p-3 bg-white text-black rounded-xl mt-1 border-2 border-lime-glow font-semibold text-sm" value={newCustomer.name} onChange={e => setNewCustomer({ ...newCustomer, name: e.target.value })} placeholder="Customer name" />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-emerald-pine uppercase">Phone</label>
                                <input className="w-full p-3 bg-white text-black rounded-xl mt-1 border-2 border-lime-glow font-semibond text-sm" value={newCustomer.phone} onChange={e => setNewCustomer({ ...newCustomer, phone: e.target.value })} placeholder="Phone" />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-emerald-pine uppercase">Email</label>
                                <input className="w-full p-3 bg-white text-black rounded-xl mt-1 border-2 border-lime-glow font-semibold text-sm" value={newCustomer.email} onChange={e => setNewCustomer({ ...newCustomer, email: e.target.value })} placeholder="Email" />
                            </div>
                            <div className="col-span-2">
                                <label className="text-xs font-bold text-emerald-pine uppercase">Address</label>
                                <input className="w-full p-3 bg-white text-black rounded-xl mt-1 border-2 border-lime-glow font-semibold text-sm" value={newCustomer.address} onChange={e => setNewCustomer({ ...newCustomer, address: e.target.value })} placeholder="Street address" />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-emerald-pine uppercase">City</label>
                                <input className="w-full p-3 bg-white text-black rounded-xl mt-1 border-2 border-lime-glow font-semibold text-sm" value={newCustomer.city} onChange={e => setNewCustomer({ ...newCustomer, city: e.target.value })} placeholder="City" />
                            </div>
                            <div>
                                <label className="text-xs font-bold text-emerald-pine uppercase">State</label>
                                <input className="w-full p-3 bg-white text-black rounded-xl mt-1 border-2 border-lime-glow font-semibold text-sm" value={newCustomer.state} onChange={e => setNewCustomer({ ...newCustomer, state: e.target.value })} placeholder="State" />
                            </div>
                        </div>
                        <div className="flex gap-3 mt-5">
                            <button onClick={() => { resetNewCustomer(); setShowAddModal(false) }} className="flex-1 px-4 py-3 border-2 border-lime-glow text-emerald-pine font-bold rounded-xl">Cancel</button>
                            <button onClick={() => handleAddCustomer().catch(e => console.error(e))} className="flex-1 px-4 py-3 bg-emerald-pine text-lime-glow font-bold rounded-xl shadow-sm hover:shadow-md">Save Customer</button>
                        </div>
                    </div>
                </div>
            )}

            {/* Customer Detail Modal */}
            {viewCustomer && (
                <CustomerDetailModal
                    customer={viewCustomer}
                    onClose={() => setViewCustomer(null)}
                    allOrders={allOrders}
                    inventoryItems={inventoryItems}
                    onDataChanged={onDataChanged}
                />
            )}
        </div>
    )
}
