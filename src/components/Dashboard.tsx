'use client'

import React, { useMemo, useState, useEffect } from 'react'
import { Zap, AlertCircle, CheckCircle, Edit2, Package, Clock, AlertTriangle, Truck } from 'lucide-react'
import { supabase } from '@/lib/supabase'
import PlatformAnalytics from './PlatformAnalytics'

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
    created_at?: string | number | Date | { toDate?: () => Date }
    createdAt?: string | number | Date | { toDate?: () => Date }
}

interface Order {
    id: string
    status?: string
    platform?: string
    final_selling_price?: number | string
    finalSellingPrice?: number | string
    order_total?: number | string
    orderTotal?: number | string
    selling_price?: number | string
    sellingPrice?: number | string
    discount?: number | string
    fabric_id?: string
    fabricId?: string
    outfit_name?: string
    outfitName?: string
    outfit_id?: string
    outfitId?: string
    product_name?: string
    productName?: string
    fabric_name?: string
    fabricName?: string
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
    quantity?: number | string
    payment_method?: string
    paymentMethod?: string
    customer_name?: string
    customerName?: string
    cut_amount?: number | string
    cutAmount?: number | string
    date_string?: string
    dateString?: string
    created_at?: string | number | Date | { toDate?: () => Date; toMillis?: () => number }
    createdAt?: string | number | Date | { toDate?: () => Date; toMillis?: () => number }
}

interface SyncLog {
    status: string
    type?: string
    error?: string
    timestamp?: string | Date
    shopify_orders_sync?: number
    shopifyOrdersSync?: number
    shiprocket_shipments_sync?: number
    shiprocketShipmentsSync?: number
}

interface DashboardProps {
    allOrders?: Order[]
    inventoryItems?: InventoryItem[]
    userRole?: 'admin' | 'staff'
}

function cleanNumber(val: unknown): number {
    const n = parseFloat(String(val))
    return isNaN(n) ? 0 : n
}

function getOutfitTotal(breakdown: StockBreakdown | undefined | null): number {
    if (!breakdown) return 0
    return Object.values(breakdown).reduce((a: number, b) => a + (parseInt(String(b)) || 0), 0)
}

function calculateOutfitMakingCost(outfit: InventoryItem, inventory: InventoryItem[]): number {
    const parentId = outfit.parent_fabric_id || outfit.parentFabricId
    if (!parentId) return 0
    const parent = inventory.find(i => i.id === parentId)
    if (!parent) return 0
    const costPerMeter = parseFloat(String(parent.cost_per_meter || parent.costPerMeter)) || 0
    const lengthReq = parseFloat(String(outfit.length_required_per_outfit || outfit.lengthRequiredPerOutfit)) || 0
    const fabricCost = costPerMeter * lengthReq
    const stitching = parseFloat(String(outfit.stitching_cost || outfit.stitchingCost)) || 0
    return fabricCost + stitching
}

function toDateObj(val: unknown): Date | null {
    if (!val) return null
    if (val instanceof Date) return val
    if (typeof val === 'object' && val !== null && 'toDate' in val && typeof (val as { toDate: () => Date }).toDate === 'function') {
        return (val as { toDate: () => Date }).toDate()
    }
    const d = new Date(val as string | number)
    return isNaN(d.getTime()) ? null : d
}

export default function Dashboard({ allOrders = [], inventoryItems = [], userRole = 'admin' }: DashboardProps) {
    const [financialViewMode, setFinancialViewMode] = useState<'all' | 'month'>('all')
    const [lastSyncLog, setLastSyncLog] = useState<SyncLog | null>(null)
    const [showGoalsEdit, setShowGoalsEdit] = useState(false)
    const [editingGoals, setEditingGoals] = useState({ salesGoal: 200000, designsGoal: 10 })
    // Month-to-date Meta ad spend (rupees). Folded into net profit so the card stops overstating margin.
    const [monthAdSpend, setMonthAdSpend] = useState(0)
    const [allTimeAdSpend, setAllTimeAdSpend] = useState(0)

    // Load latest sync status from Supabase
    useEffect(() => {
        const loadSyncStatus = async () => {
            try {
                const { data } = await supabase
                    .from('sync_logs')
                    .select('*')
                    .order('timestamp', { ascending: false })
                    .limit(1)
                if (data && data.length > 0) {
                    setLastSyncLog(data[0] as SyncLog)
                }
            } catch (error) {
                console.error('Error loading sync status:', error)
            }
        }
        loadSyncStatus()
    }, [])

    // Load goals from finance_plans (single source of truth for expected_revenue).
    // designsGoal stays in localStorage since finance_plans has no designs column.
    useEffect(() => {
        if (typeof window === 'undefined') return
        const now = new Date()
        const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
        const currentMonthLabel = now.toLocaleString('default', { month: 'long', year: 'numeric' })
        const localSaved = localStorage.getItem(`poshakh_goals_${currentMonthLabel}`)
        const localDesigns = localSaved ? (JSON.parse(localSaved).designsGoal || 10) : 10

        fetch(`/api/finance/plan?month=${month}`)
            .then(r => r.json())
            .then(j => {
                const expected = Number(j?.plan?.expected_revenue) || 200000
                setEditingGoals({ salesGoal: expected, designsGoal: localDesigns })
            })
            .catch(() => {
                // fallback: legacy localStorage
                if (localSaved) setEditingGoals(JSON.parse(localSaved))
                else setEditingGoals({ salesGoal: 200000, designsGoal: localDesigns })
            })
    }, [])

    // Pull month-to-date Meta ad spend so net profit isn't a fantasy.
    useEffect(() => {
        const now = new Date()
        const y = now.getFullYear()
        const m = String(now.getMonth() + 1).padStart(2, '0')
        const d = String(now.getDate()).padStart(2, '0')
        const firstOfMonth = `${y}-${m}-01`
        const today = `${y}-${m}-${d}`
        // Month window
        fetch(`/api/finance/meta/insights?from=${firstOfMonth}&to=${today}`)
            .then(r => r.json())
            .then(j => { if (j?.totals?.spend != null) setMonthAdSpend(Number(j.totals.spend) || 0) })
            .catch(() => {})
        // All-time window (Meta limits historical range; 37 months is Graph API cap).
        const past = new Date(now); past.setMonth(past.getMonth() - 36)
        const pastStr = `${past.getFullYear()}-${String(past.getMonth() + 1).padStart(2, '0')}-01`
        fetch(`/api/finance/meta/insights?from=${pastStr}&to=${today}`)
            .then(r => r.json())
            .then(j => { if (j?.totals?.spend != null) setAllTimeAdSpend(Number(j.totals.spend) || 0) })
            .catch(() => {})
    }, [])

    const saveGoals = async () => {
        const now = new Date()
        const month = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
        const currentMonthLabel = now.toLocaleString('default', { month: 'long', year: 'numeric' })
        // designsGoal stays local
        localStorage.setItem(`poshakh_goals_${currentMonthLabel}`, JSON.stringify(editingGoals))
        // salesGoal → finance_plans.expected_revenue (single source of truth)
        try {
            const existing = await fetch(`/api/finance/plan?month=${month}`, { cache: 'no-store' }).then(r => r.json())
            const plan = existing?.plan || {}
            await fetch('/api/finance/plan', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...plan, month, expected_revenue: editingGoals.salesGoal }),
            })
        } catch (e) {
            console.error('Failed to persist sales goal to finance_plans', e)
        }
        setShowGoalsEdit(false)
    }

    // Inventory stats
    const inventoryStats = useMemo(() => {
        let potentialRevenue = 0
        let totalStockCount = 0
        let totalFabricCostValuation = 0
        let totalOutfitCostValuation = 0

        inventoryItems.forEach(item => {
            if (item.type === 'outfit') {
                const bd = item.stock_breakdown || item.stockBreakdown
                const qty = getOutfitTotal(bd as StockBreakdown)
                totalStockCount += qty
                const sp = parseFloat(String(item.selling_price || item.sellingPrice)) || 0
                potentialRevenue += qty * sp
                const unitCost = calculateOutfitMakingCost(item, inventoryItems)
                totalOutfitCostValuation += qty * unitCost
            } else if (item.type === 'fabric') {
                const currentLength = parseFloat(String(item.current_length || item.currentLength)) || 0
                const costPerMeter = parseFloat(String(item.cost_per_meter || item.costPerMeter)) || 0
                const lengthPerOutfit = parseFloat(String(item.length_required_per_outfit || item.lengthRequiredPerOutfit)) || 1
                const sellPrice = parseFloat(String(item.selling_price || item.sellingPrice)) > 0 ? parseFloat(String(item.selling_price || item.sellingPrice)) : 1500

                totalFabricCostValuation += currentLength * costPerMeter
                const potentialOutfits = Math.floor(currentLength / (lengthPerOutfit > 0 ? lengthPerOutfit : 1))
                potentialRevenue += potentialOutfits * sellPrice
            }
        })

        const totalStockValuation = totalFabricCostValuation + totalOutfitCostValuation
        const potentialProfit = potentialRevenue - totalStockValuation
        const percentageIncrease = totalStockValuation > 0 ? (potentialProfit / totalStockValuation) * 100 : 0

        return {
            potentialRevenue,
            totalStockCount,
            totalFabricCostValuation,
            totalOutfitCostValuation,
            totalStockValuation,
            percentageIncrease,
            totalPotentialRevenue: potentialRevenue,
            totalStockValue: totalStockValuation,
        }
    }, [inventoryItems])

    // Financial metrics
    const financialMetrics = useMemo(() => {
        const currentMonth = new Date().getMonth()
        const currentYear = new Date().getFullYear()

        const relevantOrders = allOrders.filter(o => {
            if (o.status === 'Cancelled') return false
            if (financialViewMode === 'month') {
                const dateObj = toDateObj(o.created_at || o.createdAt) || (o.date_string || o.dateString ? new Date(String(o.date_string || o.dateString)) : null)
                if (!dateObj || isNaN(dateObj.getTime())) return false
                return dateObj.getMonth() === currentMonth && dateObj.getFullYear() === currentYear
            }
            return true
        })

        let totalRevenue = 0
        let totalSold = 0
        let totalProfit = 0
        let totalFabricUsed = 0
        let expenseFabric = 0
        let expenseStitching = 0
        let expenseLogistics = 0
        let expenseOther = 0
        let expenseCOD = 0
        let totalDiscount = 0
        let countCOD = 0
        let countPrepaid = 0
        const customerRevenue: Record<string, { name: string; revenue: number; orders: number }> = {}

        const todayStart = new Date()
        todayStart.setHours(0, 0, 0, 0)

        relevantOrders.forEach(order => {
            if (order.status === 'Cancelled') return

            const fabricId = order.fabric_id || order.fabricId
            const fabric = inventoryItems.find(i => i.id === fabricId) || { cost_per_meter: 0, costPerMeter: 0, length_required_per_outfit: 0, lengthRequiredPerOutfit: 0 } as InventoryItem
            const outfitName = order.outfit_name || order.outfitName
            const outfitId = order.outfit_id || order.outfitId
            const outfit = inventoryItems.find(i => i.name === outfitName || i.id === outfitId)
            const fabricPerOutfit = parseFloat(String(outfit?.length_required_per_outfit || outfit?.lengthRequiredPerOutfit || fabric?.length_required_per_outfit || fabric?.lengthRequiredPerOutfit)) || 2.5
            const qty = parseInt(String(order.quantity)) || 1
            const cutAmt = parseFloat(String(order.cut_amount || order.cutAmount)) || fabricPerOutfit

            const fabricExpenseVal = (order.fabric_cost ?? order.fabricCost) !== undefined && (order.fabric_cost ?? order.fabricCost) !== null
                ? cleanNumber(order.fabric_cost ?? order.fabricCost)
                : 0
            const stitch = cleanNumber(order.stitching_cost || order.stitchingCost)
            // Shopify/Amazon mappers store a single aggregate `productionCostPerPiece`
            // instead of fabricCost + stitchingCost. Fold it in when the split costs
            // are absent so margin math isn't wildly inflated for online orders.
            const prodPerPiece = cleanNumber(order.production_cost_per_piece || order.productionCostPerPiece)
            const productionAggregate = (fabricExpenseVal === 0 && stitch === 0 && prodPerPiece > 0)
                ? prodPerPiece * qty
                : 0
            const acqCost = cleanNumber(order.acquisition_cost || order.acquisitionCost)
            const codFee = cleanNumber(order.cod_charge || order.codCharge)
            const ship = cleanNumber(order.shipping_cost || order.shippingCost)
            const delivery = cleanNumber(order.delivery_cost || order.deliveryCost)
            const other = cleanNumber(order.other_expenses || order.otherExpenses)
            const discount = cleanNumber(order.discount)
            const baseRevenue = cleanNumber(order.final_selling_price || order.finalSellingPrice) || cleanNumber(order.order_total || order.orderTotal)
            const revenue = baseRevenue - discount

            if (revenue > 0 || order.status === 'Order Shipped (Completed)') {
                totalRevenue += revenue
                totalSold++
                totalFabricUsed += cutAmt * qty

                expenseFabric += fabricExpenseVal + productionAggregate
                expenseStitching += stitch
                expenseLogistics += (ship + delivery)
                expenseOther += other
                expenseCOD += (acqCost + codFee)
                totalDiscount += discount

                const profit = (revenue - fabricExpenseVal - productionAggregate - stitch - acqCost - codFee - ship - delivery - other)
                totalProfit += profit

                const method = (order.payment_method || order.paymentMethod || '').toLowerCase()
                if (method.includes('cod') || method.includes('cash')) countCOD++
                else countPrepaid++

                const custName = order.customer_name || order.customerName
                if (custName) {
                    const customerKey = custName.toLowerCase().trim()
                    if (!customerRevenue[customerKey]) {
                        customerRevenue[customerKey] = { name: custName, revenue: 0, orders: 0 }
                    }
                    customerRevenue[customerKey].revenue += revenue
                    customerRevenue[customerKey].orders++
                }
            }
        })

        // Fold ad spend into net profit — biggest cost the per-order rollup was ignoring.
        const adSpendApplied = financialViewMode === 'month' ? monthAdSpend : allTimeAdSpend
        const profitBeforeAds = totalProfit
        totalProfit = totalProfit - adSpendApplied
        const profitMargin = totalRevenue > 0 ? (totalProfit / totalRevenue) * 100 : 0
        const profitMarginBeforeAds = totalRevenue > 0 ? (profitBeforeAds / totalRevenue) * 100 : 0
        const revPerMeter = totalFabricUsed > 0 ? totalRevenue / totalFabricUsed : 0
        const avgDailyProfit = totalSold > 0 ? totalProfit / totalSold : 0
        const avgFabricPerOutfit = totalSold > 0 ? totalFabricUsed / totalSold : 0

        const topCustomers = Object.values(customerRevenue)
            .sort((a, b) => b.revenue - a.revenue)
            .slice(0, 5)

        const uniqueCustomerCount = Object.keys(customerRevenue).length
        const avgCustomerRevenue = uniqueCustomerCount > 0 ? totalRevenue / uniqueCustomerCount : 0
        const uniqueCustomersAllTime = new Set(
            allOrders.filter(o => o.customer_name || o.customerName).map(o => (o.customer_name || o.customerName || '').toLowerCase().trim())
        ).size

        return {
            totalRevenue: totalRevenue.toFixed(0),
            totalProfit: totalProfit.toFixed(0),
            netProfit: parseInt(String(totalProfit)),
            totalSold,
            totalFabricUsed: totalFabricUsed.toFixed(1),
            avgFabricPerOutfit: avgFabricPerOutfit.toFixed(2),
            dailyProfit: avgDailyProfit.toFixed(0),
            revPerMeter: revPerMeter.toFixed(0),
            profitMargin: profitMargin.toFixed(1),
            profitMarginBeforeAds: profitMarginBeforeAds.toFixed(1),
            adSpend: Math.round(adSpendApplied),
            breakdown: {
                fabric: expenseFabric,
                stitch: expenseStitching,
                logistics: expenseLogistics,
                other: expenseOther,
                cod: expenseCOD,
                ads: Math.round(adSpendApplied),
                discount: totalDiscount,
                total: expenseFabric + expenseStitching + expenseLogistics + expenseOther + expenseCOD + adSpendApplied,
            },
            paymentSplit: { cod: countCOD, prepaid: countPrepaid },
            customerMetrics: {
                totalCustomers: uniqueCustomersAllTime || uniqueCustomerCount,
                avgRevenue: avgCustomerRevenue,
                topCustomers,
            },
        }
    }, [inventoryItems, allOrders, financialViewMode, monthAdSpend, allTimeAdSpend])

    // Goal progress
    const goalProgress = useMemo(() => {
        const currentMonth = new Date().getMonth()
        const currentYear = new Date().getFullYear()

        const currentMonthRevenue = allOrders
            .filter(o => {
                if (o.status !== 'Order Shipped (Completed)') return false
                const dateObj = toDateObj(o.created_at || o.createdAt) || (o.date_string || o.dateString ? new Date(String(o.date_string || o.dateString)) : null)
                if (!dateObj || isNaN(dateObj.getTime())) return false
                return dateObj.getMonth() === currentMonth && dateObj.getFullYear() === currentYear
            })
            .reduce((sum, o) => sum + (cleanNumber(o.final_selling_price || o.finalSellingPrice) || cleanNumber(o.order_total || o.orderTotal) || 0), 0)

        const currentMonthDesigns = inventoryItems
            .filter(item => item.type === 'outfit' && (item.created_at || item.createdAt))
            .filter(item => {
                const dateObj = toDateObj(item.created_at || item.createdAt)
                if (!dateObj || isNaN(dateObj.getTime())) return false
                return dateObj.getMonth() === currentMonth && dateObj.getFullYear() === currentYear
            }).length

        const salesGoal = editingGoals.salesGoal || 200000
        const designsGoal = editingGoals.designsGoal || 10
        const salesProgress = Math.min((currentMonthRevenue / salesGoal) * 100, 100)
        const designsProgress = Math.min((currentMonthDesigns / designsGoal) * 100, 100)

        return { currentMonthRevenue, salesProgress, salesGoal, currentMonthDesigns, designsProgress, designsGoal }
    }, [allOrders, inventoryItems, editingGoals])

    // Action items
    const actionItems = useMemo(() => {
        const readyToShip = allOrders.filter(o => o.status === 'Ready to Ship' || o.status === 'Received from Tailor')

        const now = new Date()
        const codOverdue = allOrders.filter(o => {
            if (o.status !== 'Order Shipped (Completed)') return false
            const method = (o.payment_method || o.paymentMethod || '').toLowerCase()
            if (!method.includes('cod') && !method.includes('cash')) return false
            const orderDate = toDateObj(o.created_at || o.createdAt) || (o.date_string || o.dateString ? new Date(String(o.date_string || o.dateString)) : null)
            if (!orderDate) return false
            const daysSince = Math.floor((now.getTime() - orderDate.getTime()) / (1000 * 60 * 60 * 24))
            return daysSince > 4
        })

        const lowStock = inventoryItems.filter(item => {
            if (item.type === 'fabric') {
                const len = parseFloat(String(item.current_length || item.currentLength)) || 0
                const threshold = parseInt(String(item.reorder_point || item.reorderPoint)) || 5
                return len <= threshold && len >= 0
            } else {
                const bd = item.stock_breakdown || item.stockBreakdown
                const total = getOutfitTotal(bd as StockBreakdown)
                const threshold = parseInt(String(item.reorder_point || item.reorderPoint)) || 0
                return threshold > 0 && total <= threshold
            }
        })

        const atTailor = allOrders.filter(o => o.status === 'Sent to Tailor')

        return { readyToShip, codOverdue, lowStock, atTailor }
    }, [allOrders, inventoryItems])

    // Top-selling product TODAY across all platforms (Shopify, Amazon, Manual, etc.)
    const todayTopProduct = useMemo(() => {
        const start = new Date(); start.setHours(0, 0, 0, 0)
        const end = new Date(); end.setHours(23, 59, 59, 999)
        const tally: Record<string, { name: string; qty: number; revenue: number; orders: number; platforms: Set<string> }> = {}
        allOrders.forEach(o => {
            if (o.status === 'Cancelled') return
            const d = toDateObj(o.created_at || o.createdAt) || (o.date_string || o.dateString ? new Date(String(o.date_string || o.dateString)) : null)
            if (!d || isNaN(d.getTime()) || d < start || d > end) return
            const name = String(o.product_name || o.productName || o.outfit_name || o.outfitName || o.fabric_name || o.fabricName || '').trim()
            if (!name) return
            const qty = parseInt(String(o.quantity)) || 1
            const baseRev = cleanNumber(o.final_selling_price || o.finalSellingPrice) || cleanNumber(o.order_total || o.orderTotal)
            const rev = baseRev - cleanNumber(o.discount)
            const plat = String(o.platform || 'Manual')
            if (!tally[name]) tally[name] = { name, qty: 0, revenue: 0, orders: 0, platforms: new Set() }
            tally[name].qty += qty
            tally[name].revenue += rev > 0 ? rev : 0
            tally[name].orders += 1
            tally[name].platforms.add(plat)
        })
        const ranked = Object.values(tally).sort((a, b) => b.qty - a.qty || b.revenue - a.revenue)
        const top = ranked[0]
        const totalToday = ranked.reduce((s, r) => s + r.orders, 0)
        return top ? { name: top.name, qty: top.qty, revenue: top.revenue, orders: top.orders, platforms: Array.from(top.platforms), totalToday } : null
    }, [allOrders])

    // Ad spend + blended ROAS for the active view window
    const adsRoas = useMemo(() => {
        const spend = financialViewMode === 'month' ? monthAdSpend : allTimeAdSpend
        const rev = parseFloat(financialMetrics.totalRevenue) || 0
        const roas = spend > 0 ? rev / spend : 0
        return { spend, roas }
    }, [financialViewMode, monthAdSpend, allTimeAdSpend, financialMetrics.totalRevenue])

    const pxRow = (title: string, sub: string, value: React.ReactNode, tone = '') => (
        <div className="px-row"><div><b>{title}</b>{sub ? <small>{sub}</small> : null}</div><span className={`px-num ${tone}`}>{value}</span></div>
    )

    return (
        <div className="px-home">
            {userRole === 'admin' && (
                <div className="px-seg">
                    <button onClick={() => setFinancialViewMode('all')} className={financialViewMode === 'all' ? 'on' : ''}>All Time</button>
                    <button onClick={() => setFinancialViewMode('month')} className={financialViewMode === 'month' ? 'on' : ''}>This Month</button>
                </div>
            )}

            <div className="px-card px-hero">
                <div className="px-label">Your Total Revenue</div>
                {userRole === 'admin' ? (
                    <div className="px-big">₹{parseInt(financialMetrics.totalRevenue).toLocaleString('en-IN')}</div>
                ) : (
                    <div className="px-big">{financialMetrics.totalSold}</div>
                )}
                <span className="px-pill">{financialMetrics.totalSold} Orders</span>
                {userRole === 'admin' && (
                    <div className="px-stats">
                        <div><b>{financialMetrics.netProfit < 0 ? '−' : ''}₹{Math.abs(Math.round(financialMetrics.netProfit)).toLocaleString('en-IN')}</b><span>Net Profit after ads ({financialMetrics.profitMargin}%)</span></div>
                        <div><b>₹{Math.round(financialViewMode === 'month' ? monthAdSpend : allTimeAdSpend).toLocaleString('en-IN')}</b><span>Ads deducted</span></div>
                    </div>
                )}
            </div>

            {userRole === 'admin' && (
                <div className="px-card">
                    {pxRow('Ad Spend', `Meta · ${financialViewMode === 'month' ? 'this month' : 'all time'}`, `₹${Math.round(adsRoas.spend).toLocaleString('en-IN')}`)}
                    {pxRow('Blended ROAS', 'Break-even 2.00', adsRoas.roas > 0 ? adsRoas.roas.toFixed(2) : '—', adsRoas.roas >= 2 ? 'px-green' : 'px-red')}
                    {todayTopProduct
                        ? pxRow('Top Seller Today', todayTopProduct.name, `${todayTopProduct.qty} pcs`, 'px-green')
                        : pxRow('Top Seller Today', 'No sales yet today', '—')}
                    {lastSyncLog && pxRow('Sync status', lastSyncLog.status === 'success'
                        ? `${lastSyncLog.shopify_orders_sync || lastSyncLog.shopifyOrdersSync || 0} orders · ${lastSyncLog.shiprocket_shipments_sync || lastSyncLog.shiprocketShipmentsSync || 0} shipments${lastSyncLog.timestamp ? ` · ${new Date(lastSyncLog.timestamp).toLocaleString('en-IN')}` : ''}`
                        : `Sync failed: ${lastSyncLog.error || 'Unknown error'}`,
                        lastSyncLog.status === 'success' ? 'Live' : 'Failed',
                        lastSyncLog.status === 'success' ? 'px-green' : 'px-red')}
                </div>
            )}

            {(actionItems.readyToShip.length > 0 || actionItems.codOverdue.length > 0 || actionItems.lowStock.length > 0 || actionItems.atTailor.length > 0) && (
                <>
                    <h3 className="px-h3">⚡ Action Items</h3>
                    <div className="px-card">
                        {[
                            ['Ready to Ship', `${actionItems.readyToShip.length}`],
                            ['COD Overdue', `${actionItems.codOverdue.length}`],
                            ['Low Stock', `${actionItems.lowStock.length} styles`],
                            ['At Tailor', `${actionItems.atTailor.length} jobs`],
                        ].map(([label, value], i) => (
                            <div key={label} className={`px-step ${i === 0 && actionItems.readyToShip.length > 0 ? 'done' : ''}`}>
                                <span className="px-dot" />
                                <div><b>{label}</b><span>{value}</span></div>
                            </div>
                        ))}
                    </div>
                </>
            )}

            <h3 className="px-h3">Revenue &amp; Production</h3>
            <div className="px-card">
                {pxRow('Avg profit / order', financialViewMode === 'month' ? 'This month' : 'All time', `₹${parseInt(financialMetrics.dailyProfit).toLocaleString('en-IN')}`)}
                {pxRow('Profit margin', `${financialMetrics.totalSold} orders`, `${parseFloat(financialMetrics.profitMargin).toFixed(1)}%`, parseFloat(financialMetrics.profitMargin) >= 0 ? 'px-green' : 'px-red')}
                {pxRow('Revenue per metre', 'Fabric sold', `₹${parseInt(financialMetrics.revPerMeter).toLocaleString('en-IN')}`)}
                {pxRow('Metres sold', 'Production', `${parseInt(financialMetrics.totalFabricUsed).toLocaleString('en-IN')} m`)}
                {pxRow('Outfits sold', `Avg fabric / outfit ${parseFloat(financialMetrics.avgFabricPerOutfit).toFixed(1)} m`, `${financialMetrics.totalSold}`)}
            </div>

            <div className="px-card px-black">
                <div className="px-label px-lime">Stock Health</div>
                <div className="px-big">{Math.min(Math.max(inventoryStats.percentageIncrease, 0), 100).toFixed(0)}%</div>
                <div className="px-bar"><i style={{ width: `${Math.min(Math.max(inventoryStats.percentageIncrease, 0), 100)}%` }} /></div>
                {pxRow('Stock value', `${inventoryStats.totalStockCount} items at cost`, `₹${Math.round(inventoryStats.totalStockValue).toLocaleString('en-IN')}`)}
                {pxRow('Potential', 'At selling price', `₹${Math.round(inventoryStats.totalPotentialRevenue).toLocaleString('en-IN')}`)}
            </div>

            <h3 className="px-h3">Monthly Goals
                {userRole === 'admin' && (
                    <button onClick={() => setShowGoalsEdit(!showGoalsEdit)} className="px-edit" aria-label="Edit goals"><Edit2 size={16} /></button>
                )}
            </h3>
            <div className="px-card">
                {showGoalsEdit ? (
                    <div className="px-goals-edit">
                        <label>Sales Goal (₹)
                            <input type="number" value={editingGoals.salesGoal} onChange={(e) => setEditingGoals({ ...editingGoals, salesGoal: parseInt(e.target.value) || 0 })} />
                        </label>
                        <label>Designs Goal (Outfits)
                            <input type="number" value={editingGoals.designsGoal} onChange={(e) => setEditingGoals({ ...editingGoals, designsGoal: parseInt(e.target.value) || 0 })} />
                        </label>
                        <div className="px-goals-actions">
                            <button onClick={saveGoals} className="px-cta px-cta-lime">Save</button>
                            <button onClick={() => setShowGoalsEdit(false)} className="px-cta">Cancel</button>
                        </div>
                    </div>
                ) : (
                    <>
                        <b>Sales goal</b>
                        <div className="px-bar"><i style={{ width: `${Math.min(goalProgress.salesProgress, 100)}%` }} /></div>
                        <small>₹{(goalProgress.currentMonthRevenue / 1000).toFixed(1)}k of ₹{(goalProgress.salesGoal / 1000).toFixed(0)}k · {goalProgress.salesProgress.toFixed(0)}%{goalProgress.salesProgress >= 100 ? ' · ✓ Complete' : goalProgress.salesProgress >= 75 ? ' · On track' : ' · In progress'}</small>
                        <div style={{ height: 14 }} />
                        <b>Designs goal</b>
                        <div className="px-bar"><i style={{ width: `${Math.min(goalProgress.designsProgress, 100)}%` }} /></div>
                        <small>{goalProgress.currentMonthDesigns} of {goalProgress.designsGoal} outfits · {goalProgress.designsProgress.toFixed(0)}%{goalProgress.designsProgress >= 100 ? ' · ✓ Complete' : goalProgress.designsProgress >= 75 ? ' · On track' : ' · In progress'}</small>
                    </>
                )}
            </div>

            <h3 className="px-h3">Expenses &amp; Payment Split</h3>
            <div className="px-card">
                {pxRow('Fabric', 'Expenses', `₹${Math.round(financialMetrics.breakdown.fabric).toLocaleString('en-IN')}`)}
                {pxRow('Stitching', '', `₹${Math.round(financialMetrics.breakdown.stitch).toLocaleString('en-IN')}`)}
                {pxRow('Logistics', '', `₹${Math.round(financialMetrics.breakdown.logistics).toLocaleString('en-IN')}`)}
                {pxRow('Other Fees', '', `₹${Math.round(financialMetrics.breakdown.other).toLocaleString('en-IN')}`)}
                {pxRow('COD / Acquisition', '', `₹${Math.round(financialMetrics.breakdown.cod).toLocaleString('en-IN')}`)}
                {pxRow('Discounts', '', `−₹${Math.round(financialMetrics.breakdown.discount).toLocaleString('en-IN')}`)}
                {pxRow('Total Cost Impact', '', `₹${Math.round(financialMetrics.breakdown.total).toLocaleString('en-IN')}`)}
                {pxRow('COD vs Prepaid', 'Payment split', `${financialMetrics.paymentSplit.cod} · ${financialMetrics.paymentSplit.prepaid}`)}
            </div>

            <h3 className="px-h3">Customers &amp; Platforms</h3>
            <div className="px-card">
                {financialMetrics.customerMetrics.topCustomers.length > 0
                    ? pxRow('⭐ Top Customer', `${financialMetrics.customerMetrics.topCustomers[0].name} · ${financialMetrics.customerMetrics.topCustomers[0].orders} orders`, `₹${Math.round(financialMetrics.customerMetrics.topCustomers[0].revenue).toLocaleString('en-IN')}`)
                    : pxRow('⭐ Top Customer', 'No customers yet', '—')}
                {pxRow('Total Customers', `Avg revenue ₹${Math.round(financialMetrics.customerMetrics.avgRevenue).toLocaleString('en-IN')}`, `${financialMetrics.customerMetrics.totalCustomers}`)}
            </div>

            <PlatformAnalytics allOrders={allOrders} />
        </div>
    )
}
