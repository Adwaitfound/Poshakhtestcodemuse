'use client'

import { useMemo, useState, useEffect } from 'react'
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

    return (
        <div className="home-polish d-home">
            {userRole === 'admin' && (
                <div className="flex justify-end mb-6">
                    <div className="bg-white/10 p-1 rounded-full flex text-xs font-semibold border border-white/10 backdrop-blur">
                        <button onClick={() => setFinancialViewMode('all')} className={`px-5 py-2 rounded-full transition-all font-semibold ${financialViewMode === 'all' ? 'bg-white text-emerald-pine shadow-sm' : 'text-white/60 hover:text-white'}`}>All Time</button>
                        <button onClick={() => setFinancialViewMode('month')} className={`px-5 py-2 rounded-full transition-all font-semibold ${financialViewMode === 'month' ? 'bg-white text-emerald-pine shadow-sm' : 'text-white/60 hover:text-white'}`}>This Month</button>
                    </div>
                </div>
            )}

            {/* Main Balance Card */}
            <div className="mb-6 d-stack">
                <div className="d-hero bg-gradient-to-br from-[#E4F9A8] via-lime-glow to-[#B9E86B] p-4 md:p-8 rounded-[28px] shadow-[0_20px_50px_-12px_rgba(206,241,123,0.35)] ring-1 ring-white/40 relative overflow-hidden w-full">
                    <div className="grid grid-cols-2 md:grid-cols-2 gap-2 md:gap-8">
                        <div>
                            <p className="text-[9px] md:text-xs text-emerald-pine mb-1 md:mb-3 font-medium uppercase tracking-wider">Your Total Revenue</p>
                            {userRole === 'admin' ? (
                                <h3 className="text-xl md:text-5xl font-bold mb-0.5 md:mb-4 text-emerald-pine line-clamp-2 leading-tight">₹{parseInt(financialMetrics.totalRevenue).toLocaleString()}</h3>
                            ) : (
                                <h3 className="text-xl md:text-5xl font-bold mb-0.5 md:mb-4 text-emerald-pine leading-tight">{financialMetrics.totalSold}</h3>
                            )}
                            <p className="text-[9px] md:text-base text-emerald-pine/80">{financialMetrics.totalSold} Orders</p>
                        </div>
                        <div className="flex flex-col justify-end text-right">
                            {userRole === 'admin' && (
                                <>
                                    <p className="text-xl md:text-4xl font-bold text-emerald-pine mb-0 md:mb-2 leading-tight">₹{financialMetrics.netProfit.toLocaleString()}</p>
                                    <p className="text-[9px] md:text-sm text-emerald-pine/80">Net Profit ({financialMetrics.profitMargin}%) · after ads</p>
                                    <p className="text-[9px] md:text-[10px] text-emerald-pine/60 mt-0.5">Ads deducted: ₹{Math.round(financialViewMode === 'month' ? monthAdSpend : allTimeAdSpend).toLocaleString()}</p>
                                </>
                            )}
                        </div>
                    </div>
                </div>
            </div>

            {/* Ads + ROAS + Top Today strip */}
            {userRole === 'admin' && (
                <div className="mb-6 grid grid-cols-1 md:grid-cols-3 gap-3">
                    <div className="bg-gradient-to-br from-fuchsia-50 to-pink-50 p-4 rounded-[20px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] ring-1 ring-fuchsia-200/60">
                        <div className="flex items-center gap-2 mb-1">
                            <Zap className="w-4 h-4 text-fuchsia-600" />
                            <span className="text-[10px] font-bold text-fuchsia-700 uppercase">Ad Spend ({financialViewMode === 'month' ? 'Month' : 'All Time'})</span>
                        </div>
                        <p className="text-2xl font-black text-fuchsia-900">₹{Math.round(adsRoas.spend).toLocaleString()}</p>
                        <p className="text-[10px] text-fuchsia-600 mt-0.5">Meta blended</p>
                    </div>
                    <div className="bg-gradient-to-br from-emerald-50 to-teal-50 p-4 rounded-[20px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] ring-1 ring-emerald-300/60">
                        <div className="flex items-center gap-2 mb-1">
                            <CheckCircle className="w-4 h-4 text-emerald-600" />
                            <span className="text-[10px] font-bold text-emerald-700 uppercase">Blended ROAS</span>
                        </div>
                        <p className={`text-2xl font-black ${adsRoas.roas >= 3 ? 'text-emerald-800' : adsRoas.roas >= 2 ? 'text-amber-700' : 'text-rose-700'}`}>
                            {adsRoas.roas > 0 ? `${adsRoas.roas.toFixed(2)}x` : '—'}
                        </p>
                        <p className="text-[10px] text-emerald-600 mt-0.5">Revenue ÷ Ad spend</p>
                    </div>
                    <div className="bg-gradient-to-br from-amber-50 to-yellow-50 p-4 rounded-[20px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] ring-1 ring-amber-300/60">
                        <div className="flex items-center gap-2 mb-1">
                            <Package className="w-4 h-4 text-amber-700" />
                            <span className="text-[10px] font-bold text-amber-800 uppercase">Top Seller Today</span>
                        </div>
                        {todayTopProduct ? (
                            <>
                                <p className="text-base font-black text-amber-900 truncate" title={todayTopProduct.name}>{todayTopProduct.name}</p>
                                <p className="text-[10px] text-amber-700 mt-0.5">{todayTopProduct.qty} qty · ₹{Math.round(todayTopProduct.revenue).toLocaleString()} · {todayTopProduct.platforms.join(', ')}</p>
                            </>
                        ) : (
                            <>
                                <p className="text-base font-bold text-amber-900">No sales yet today</p>
                                <p className="text-[10px] text-amber-700 mt-0.5">across all platforms</p>
                            </>
                        )}
                    </div>
                </div>
            )}

            {/* Sync Status Card */}
            {lastSyncLog && (
                <div className="mb-6">
                    <div className={`p-4 rounded-[24px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] ring-1 ring-black/[0.04] flex items-center gap-4 ${
                        lastSyncLog.status === 'success'
                            ? 'bg-green-50 border-green-200'
                            : 'bg-red-50 border-red-200'
                    }`}>
                        <div>
                            {lastSyncLog.status === 'success' ? (
                                <CheckCircle className="w-6 h-6 text-green-600" />
                            ) : (
                                <AlertCircle className="w-6 h-6 text-red-600" />
                            )}
                        </div>
                        <div className="flex-1">
                            <p className={`font-semibold ${lastSyncLog.status === 'success' ? 'text-green-900' : 'text-red-900'}`}>
                                {lastSyncLog.type === 'daily_sync' && lastSyncLog.status === 'success'
                                    ? `✓ Sync successful: ${lastSyncLog.shopify_orders_sync || lastSyncLog.shopifyOrdersSync || 0} orders, ${lastSyncLog.shiprocket_shipments_sync || lastSyncLog.shiprocketShipmentsSync || 0} shipments`
                                    : lastSyncLog.status === 'success'
                                    ? `✓ ${lastSyncLog.type?.replace('_', ' ')}`
                                    : `✗ Sync failed: ${lastSyncLog.error || 'Unknown error'}`
                                }
                            </p>
                            <p className={`text-xs ${lastSyncLog.status === 'success' ? 'text-green-700' : 'text-red-700'}`}>
                                {lastSyncLog.timestamp ? `Last sync: ${new Date(lastSyncLog.timestamp).toLocaleString()}` : 'Just now'}
                            </p>
                        </div>
                        <Zap className={`w-5 h-5 ${lastSyncLog.status === 'success' ? 'text-green-600' : 'text-red-600'}`} />
                    </div>
                </div>
            )}

            {/* Action Items */}
            {(actionItems.readyToShip.length > 0 || actionItems.codOverdue.length > 0 || actionItems.lowStock.length > 0 || actionItems.atTailor.length > 0) && (
                <div className="mb-6">
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45 mb-3 pl-1">⚡ Action Items</h3>
                    <div className="grid grid-cols-2 gap-3">
                        {actionItems.readyToShip.length > 0 && (
                            <div className="bg-gradient-to-br from-emerald-50 to-lime-50 p-4 rounded-[20px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] ring-1 ring-emerald-300/60">
                                <div className="flex items-center gap-2 mb-1">
                                    <Package className="w-4 h-4 text-emerald-600" />
                                    <span className="text-[10px] font-bold text-emerald-700 uppercase">Ready to Ship</span>
                                </div>
                                <p className="text-2xl font-black text-emerald-800">{actionItems.readyToShip.length}</p>
                                <p className="text-[10px] text-emerald-600 mt-0.5">orders awaiting shipment</p>
                            </div>
                        )}
                        {actionItems.codOverdue.length > 0 && (
                            <div className="bg-gradient-to-br from-red-50 to-orange-50 p-4 rounded-[20px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] ring-1 ring-red-300/60">
                                <div className="flex items-center gap-2 mb-1">
                                    <Clock className="w-4 h-4 text-red-600" />
                                    <span className="text-[10px] font-bold text-red-700 uppercase">COD Overdue</span>
                                </div>
                                <p className="text-2xl font-black text-red-800">{actionItems.codOverdue.length}</p>
                                <p className="text-[10px] text-red-600 mt-0.5">remittances past 4 days</p>
                            </div>
                        )}
                        {actionItems.lowStock.length > 0 && (
                            <div className="bg-gradient-to-br from-amber-50 to-yellow-50 p-4 rounded-[20px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] ring-1 ring-amber-300/60">
                                <div className="flex items-center gap-2 mb-1">
                                    <AlertTriangle className="w-4 h-4 text-amber-600" />
                                    <span className="text-[10px] font-bold text-amber-700 uppercase">Low Stock</span>
                                </div>
                                <p className="text-2xl font-black text-amber-800">{actionItems.lowStock.length}</p>
                                <p className="text-[10px] text-amber-600 mt-0.5">items below reorder point</p>
                            </div>
                        )}
                        {actionItems.atTailor.length > 0 && (
                            <div className="bg-gradient-to-br from-blue-50 to-indigo-50 p-4 rounded-[20px] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] ring-1 ring-blue-300/60">
                                <div className="flex items-center gap-2 mb-1">
                                    <Truck className="w-4 h-4 text-blue-600" />
                                    <span className="text-[10px] font-bold text-blue-700 uppercase">At Tailor</span>
                                </div>
                                <p className="text-2xl font-black text-blue-800">{actionItems.atTailor.length}</p>
                                <p className="text-[10px] text-blue-600 mt-0.5">orders in production</p>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {/* Revenue Section */}
            <div className="mb-6">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45 mb-3 pl-1">Revenue Metrics</h3>
                <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04] mb-3">
                    <div className="flex justify-between items-start mb-4">
                        <div>
                            <p className="text-xs text-emerald-pine/70 font-semibold uppercase mb-1">Avg Profit per Order</p>
                            <p className="text-3xl font-bold text-emerald-pine">₹{parseInt(financialMetrics.dailyProfit).toLocaleString()}</p>
                        </div>
                        <p className="text-xs font-semibold text-emerald-pine bg-emerald-pine/10 px-2 py-1 rounded-full">{financialMetrics.totalSold} orders</p>
                    </div>
                </div>

                <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04] mb-3">
                    <p className="text-xs text-emerald-pine/70 font-semibold uppercase mb-3">Profit Margin</p>
                    <div className="flex items-center gap-3">
                        <div className="flex-1">
                            <div className="w-full bg-black/[0.07] rounded-full h-2 overflow-hidden">
                                <div
                                    className="bg-emerald-pine h-full rounded-full transition-all duration-700 ease-out"
                                    style={{ width: `${Math.min(parseFloat(financialMetrics.profitMargin), 100)}%` }}
                                ></div>
                            </div>
                        </div>
                        <p className="text-2xl font-bold text-emerald-pine min-w-fit">{parseFloat(financialMetrics.profitMargin).toFixed(1)}%</p>
                    </div>
                </div>

                <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                    <p className="text-xs text-emerald-pine/70 font-semibold uppercase mb-1">Revenue per Meter</p>
                    <p className="text-3xl font-bold text-emerald-pine mt-2">₹{parseInt(financialMetrics.revPerMeter).toLocaleString()}/m</p>
                </div>
            </div>

            {/* Production Section */}
            <div className="mb-6">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45 mb-3 pl-1">Production Metrics</h3>
                <div className="grid grid-cols-2 gap-3 mb-3">
                    <div className="bg-white p-4 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                        <p className="text-xs text-emerald-pine/70 font-semibold uppercase mb-2">Metres Sold</p>
                        <p className="text-3xl font-bold text-emerald-pine">{parseInt(financialMetrics.totalFabricUsed)}<span className="text-lg">m</span></p>
                    </div>
                    <div className="bg-white p-4 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                        <p className="text-xs text-emerald-pine/70 font-semibold uppercase mb-2">Outfits Sold</p>
                        <p className="text-3xl font-bold text-emerald-pine">{financialMetrics.totalSold}</p>
                    </div>
                </div>
                <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                    <p className="text-xs text-emerald-pine/70 font-semibold uppercase mb-3">Avg Fabric per Outfit</p>
                    <div className="flex items-center gap-3">
                        <div className="flex-1">
                            <p className="text-2xl font-bold text-emerald-pine">{parseFloat(financialMetrics.avgFabricPerOutfit).toFixed(1)}m</p>
                        </div>
                        <div className="text-right text-xs text-emerald-pine/60">
                            <p>Typical range</p>
                            <p className="text-emerald-pine font-semibold">2-3m</p>
                        </div>
                    </div>
                </div>
            </div>

            {/* Stock Health Section */}
            <div className="mb-6">
                <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45 mb-3 pl-1">Stock Health</h3>
                <div className="bg-white p-6 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                    {/* Circular Gauge */}
                    <div className="flex flex-col items-center justify-center mb-6">
                        <div className="relative w-32 h-32 flex items-center justify-center">
                            <svg width="140" height="140" viewBox="0 0 140 140" className="transform -rotate-90">
                                <circle cx="70" cy="70" r="60" fill="none" stroke="#10b981" strokeWidth="8" opacity="0.15" />
                                <circle
                                    cx="70" cy="70" r="60" fill="none"
                                    stroke="url(#gaugeGradient)" strokeWidth="8"
                                    strokeDasharray={`${2 * Math.PI * 60 * (Math.min(Math.max(inventoryStats.percentageIncrease, 0), 100) / 100)} ${2 * Math.PI * 60}`}
                                    strokeLinecap="round"
                                />
                                <defs>
                                    <linearGradient id="gaugeGradient" x1="0%" y1="0%" x2="100%" y2="0%">
                                        <stop offset="0%" stopColor="#dcfce7" />
                                        <stop offset="100%" stopColor="#10b981" />
                                    </linearGradient>
                                </defs>
                            </svg>
                            <div className="absolute flex flex-col items-center justify-center">
                                <p className="text-3xl font-bold text-emerald-pine">{Math.min(Math.max(inventoryStats.percentageIncrease, 0), 100).toFixed(0)}%</p>
                                <p className="text-xs text-emerald-pine/60 mt-1">Health Score</p>
                            </div>
                        </div>
                    </div>

                    <div className="grid grid-cols-3 gap-3 pt-4 border-t border-emerald-pine/20">
                        <div className="text-center">
                            <p className="text-emerald-pine/70 text-[10px] font-semibold uppercase mb-1">Stock Value</p>
                            <p className="text-lg font-bold text-emerald-pine">₹{(inventoryStats.totalStockValue / 1000).toFixed(0)}k</p>
                        </div>
                        <div className="text-center border-l border-r border-emerald-pine/20">
                            <p className="text-emerald-pine/70 text-[10px] font-semibold uppercase mb-1">Potential</p>
                            <p className="text-lg font-bold text-emerald-pine">₹{(inventoryStats.totalPotentialRevenue / 1000).toFixed(0)}k</p>
                        </div>
                        <div className="text-center">
                            <p className="text-emerald-pine/70 text-[10px] font-semibold uppercase mb-1">Items</p>
                            <p className="text-lg font-bold text-emerald-pine">{inventoryStats.totalStockCount}</p>
                        </div>
                    </div>
                </div>
            </div>

            {/* Monthly Goals Section */}
            <div className="mb-6">
                <div className="flex justify-between items-center mb-3 pl-1">
                    <h3 className="text-[11px] font-semibold uppercase tracking-[0.14em] text-white/45">Monthly Goals <span className="text-[9px] text-white/35 normal-case tracking-normal">· synced with Finance plan</span></h3>
                    {userRole === 'admin' && (
                        <button
                            onClick={() => setShowGoalsEdit(!showGoalsEdit)}
                            className="text-white/60 hover:bg-white/10 hover:text-white p-1.5 rounded-full transition"
                        >
                            <Edit2 size={16} />
                        </button>
                    )}
                </div>

                {showGoalsEdit ? (
                    <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04] mb-3">
                        <div className="space-y-4">
                            <div>
                                <label className="text-xs text-emerald-pine/70 font-semibold uppercase block mb-2">Sales Goal (₹)</label>
                                <input
                                    type="number"
                                    value={editingGoals.salesGoal}
                                    onChange={(e) => setEditingGoals({ ...editingGoals, salesGoal: parseInt(e.target.value) || 0 })}
                                    className="w-full px-3 py-2 bg-black/[0.04] border border-black/[0.08] rounded-xl focus:bg-white outline-none text-emerald-pine font-semibold"
                                />
                            </div>
                            <div>
                                <label className="text-xs text-emerald-pine/70 font-semibold uppercase block mb-2">Designs Goal (Outfits)</label>
                                <input
                                    type="number"
                                    value={editingGoals.designsGoal}
                                    onChange={(e) => setEditingGoals({ ...editingGoals, designsGoal: parseInt(e.target.value) || 0 })}
                                    className="w-full px-3 py-2 bg-black/[0.04] border border-black/[0.08] rounded-xl focus:bg-white outline-none text-emerald-pine font-semibold"
                                />
                            </div>
                            <div className="flex gap-2 pt-2">
                                <button
                                    onClick={saveGoals}
                                    className="flex-1 bg-emerald-pine text-white py-2 rounded-xl font-semibold text-sm hover:bg-emerald-pine/90"
                                >
                                    Save
                                </button>
                                <button
                                    onClick={() => setShowGoalsEdit(false)}
                                    className="flex-1 bg-emerald-pine/10 text-emerald-pine py-2 rounded-xl font-semibold text-sm hover:bg-emerald-pine/20"
                                >
                                    Cancel
                                </button>
                            </div>
                        </div>
                    </div>
                ) : (
                    <>
                        {/* Sales Goal */}
                        <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04] mb-3">
                            <div className="flex justify-between items-start mb-3">
                                <div>
                                    <p className="text-xs text-emerald-pine/70 font-semibold uppercase">Sales Goal</p>
                                    <p className="text-2xl font-bold text-emerald-pine mt-1">₹{(goalProgress.currentMonthRevenue / 1000).toFixed(1)}k</p>
                                    <p className="text-xs text-emerald-pine/60 mt-1">of ₹{(goalProgress.salesGoal / 1000).toFixed(0)}k</p>
                                </div>
                                <div className="text-right">
                                    <p className={`text-2xl font-bold ${goalProgress.salesProgress >= 100 ? 'text-emerald-600' : goalProgress.salesProgress >= 75 ? 'text-emerald-pine' : 'text-orange-600'}`}>
                                        {goalProgress.salesProgress.toFixed(0)}%
                                    </p>
                                    <p className="text-xs text-emerald-pine/60 mt-1">
                                        {goalProgress.salesProgress >= 100 ? '✓ Complete' : `${goalProgress.salesProgress >= 75 ? 'On track' : 'In progress'}`}
                                    </p>
                                </div>
                            </div>
                            <div className="w-full bg-black/[0.07] rounded-full h-2 overflow-hidden">
                                <div
                                    className={`h-full rounded-full transition-all ${goalProgress.salesProgress >= 100 ? 'bg-emerald-600' : 'bg-emerald-pine'}`}
                                    style={{ width: `${Math.min(goalProgress.salesProgress, 100)}%` }}
                                ></div>
                            </div>
                        </div>

                        {/* Designs Goal */}
                        <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                            <div className="flex justify-between items-start mb-3">
                                <div>
                                    <p className="text-xs text-emerald-pine/70 font-semibold uppercase">Designs Goal</p>
                                    <p className="text-2xl font-bold text-emerald-pine mt-1">{goalProgress.currentMonthDesigns}</p>
                                    <p className="text-xs text-emerald-pine/60 mt-1">of {goalProgress.designsGoal} outfits</p>
                                </div>
                                <div className="text-right">
                                    <p className={`text-2xl font-bold ${goalProgress.designsProgress >= 100 ? 'text-emerald-600' : goalProgress.designsProgress >= 75 ? 'text-emerald-pine' : 'text-orange-600'}`}>
                                        {goalProgress.designsProgress.toFixed(0)}%
                                    </p>
                                    <p className="text-xs text-emerald-pine/60 mt-1">
                                        {goalProgress.designsProgress >= 100 ? '✓ Complete' : `${goalProgress.designsProgress >= 75 ? 'On track' : 'In progress'}`}
                                    </p>
                                </div>
                            </div>
                            <div className="w-full bg-black/[0.07] rounded-full h-2 overflow-hidden">
                                <div
                                    className={`h-full rounded-full transition-all ${goalProgress.designsProgress >= 100 ? 'bg-emerald-600' : 'bg-emerald-pine'}`}
                                    style={{ width: `${Math.min(goalProgress.designsProgress, 100)}%` }}
                                ></div>
                            </div>
                        </div>
                    </>
                )}
            </div>

            {/* Expense and Payment Info */}
            <div className="grid grid-cols-2 gap-4 mb-6">
                <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                    <p className="text-xs text-emerald-pine font-semibold uppercase mb-3">Expenses Breakdown</p>
                    <div className="text-sm space-y-2">
                        <div className="flex justify-between"><span className="text-emerald-pine/80">Fabric</span> <span className="font-bold text-emerald-pine">₹{(financialMetrics.breakdown.fabric / 1000).toFixed(1)}k</span></div>
                        <div className="flex justify-between"><span className="text-emerald-pine/80">Stitch</span> <span className="font-bold text-emerald-pine">₹{(financialMetrics.breakdown.stitch / 1000).toFixed(1)}k</span></div>
                        <div className="flex justify-between"><span className="text-emerald-pine/80">Logistics</span> <span className="font-bold text-emerald-pine">₹{(financialMetrics.breakdown.logistics / 1000).toFixed(1)}k</span></div>
                        <div className="flex justify-between"><span className="text-emerald-pine/80">Other Fees</span> <span className="font-bold text-emerald-pine">₹{(financialMetrics.breakdown.other / 1000).toFixed(1)}k</span></div>
                        <div className="border-t border-emerald-pine/30 pt-2 flex justify-between"><span className="text-emerald-pine font-semibold">COD/Acq</span> <span className="font-bold text-emerald-pine">₹{(financialMetrics.breakdown.cod / 1000).toFixed(1)}k</span></div>
                        <div className="flex justify-between"><span className="text-emerald-pine/80">Discounts</span> <span className="font-bold text-emerald-pine">-₹{(financialMetrics.breakdown.discount / 1000).toFixed(1)}k</span></div>
                        <div className="border-t border-emerald-pine/20 pt-2 flex justify-between text-emerald-pine font-bold"><span>Total Cost Impact</span> <span>₹{(financialMetrics.breakdown.total / 1000).toFixed(1)}k</span></div>
                    </div>
                </div>
                <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                    <p className="text-xs text-emerald-pine font-semibold uppercase mb-3">Payment Split</p>
                    <div className="flex items-center justify-around h-24">
                        <div className="text-center">
                            <p className="text-3xl font-bold text-emerald-pine">{financialMetrics.paymentSplit.cod}</p>
                            <p className="text-xs text-emerald-pine/70 mt-1">COD</p>
                        </div>
                        <div className="w-px h-12 bg-emerald-pine/30"></div>
                        <div className="text-center">
                            <p className="text-3xl font-bold text-emerald-pine">{financialMetrics.paymentSplit.prepaid}</p>
                            <p className="text-xs text-emerald-pine/70 mt-1">Prepaid</p>
                        </div>
                    </div>
                </div>
            </div>

            {/* Customer Metrics */}
            <div className="grid grid-cols-2 gap-4">
                <div className="bg-white p-5 rounded-[24px] shadow-[0_1px_2px_rgba(0,0,0,0.20),0_12px_32px_-12px_rgba(0,0,0,0.45)] ring-1 ring-black/[0.04]">
                    <p className="text-xs text-emerald-pine font-semibold uppercase mb-3">Customer Metrics</p>
                    <div className="flex items-end justify-between">
                        <div>
                            <p className="text-3xl font-bold text-emerald-pine">{financialMetrics.customerMetrics.totalCustomers}</p>
                            <p className="text-[10px] text-emerald-pine/70 mt-1">Total Customers</p>
                        </div>
                        <div className="text-right">
                            <p className="text-2xl font-bold text-emerald-pine">₹{(financialMetrics.customerMetrics.avgRevenue / 1000).toFixed(1)}k</p>
                            <p className="text-[10px] text-emerald-pine/70 mt-1">Avg Revenue</p>
                        </div>
                    </div>
                </div>
                <div className="bg-gradient-to-br from-emerald-pine to-[#06382A] p-5 rounded-[24px] shadow-[0_12px_32px_-12px_rgba(8,71,52,0.8)] ring-1 ring-white/10">
                    <p className="text-xs text-lime-glow font-semibold uppercase mb-1">⭐ Top Customer</p>
                    {financialMetrics.customerMetrics.topCustomers.length > 0 ? (
                        <div>
                            <p className="text-lg font-bold text-lime-glow mt-2">{financialMetrics.customerMetrics.topCustomers[0].name}</p>
                            <p className="text-2xl font-bold text-lime-glow mt-1">₹{(financialMetrics.customerMetrics.topCustomers[0].revenue / 1000).toFixed(1)}k</p>
                            <p className="text-xs text-lime-glow/80 mt-2">{financialMetrics.customerMetrics.topCustomers[0].orders} orders</p>
                        </div>
                    ) : (
                        <p className="text-xs text-lime-glow/50 mt-2">No customers yet</p>
                    )}
                </div>
            </div>

            {/* Platform Analytics */}
            <PlatformAnalytics allOrders={allOrders} />
        </div>
    )
}
