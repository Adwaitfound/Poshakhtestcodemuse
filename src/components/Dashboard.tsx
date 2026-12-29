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
        <div className="ph-home -mx-4 -my-4 min-h-[calc(100vh-8rem)] bg-white px-4 py-6 text-[#0a0a0a] sm:-mx-6 sm:-my-6 sm:px-6 sm:py-8">
            <style>{`
                .ph-home{font-family:-apple-system,BlinkMacSystemFont,"SF Pro Display","Helvetica Neue",Helvetica,Arial,sans-serif;-webkit-font-smoothing:antialiased}
                .ph-rise{animation:ph-rise .55s cubic-bezier(.22,1,.36,1) both}
                @keyframes ph-rise{from{opacity:0;transform:translateY(14px)}to{opacity:1;transform:none}}
                .ph-bar{transition:width .9s cubic-bezier(.22,1,.36,1)}
                .ph-press{transition:transform .15s ease}
                .ph-press:active{transform:scale(.98)}
                @media (prefers-reduced-motion:reduce){.ph-rise{animation:none}.ph-bar{transition:none}}
            `}</style>
            <div className="mx-auto w-full max-w-5xl">
                {/* Header + view toggle */}
                <div className="ph-rise mb-7 flex flex-wrap items-end justify-between gap-4">
                    <div>
                        <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-[#084734]">Poshakh · Online</p>
                        <h2 className="mt-1 text-4xl font-bold tracking-tight sm:text-5xl">Dashboard</h2>
                    </div>
                    {userRole === 'admin' && (
                        <div className="flex rounded-full bg-black/[0.06] p-1 text-[13px] font-semibold" role="tablist" aria-label="Financial view">
                            <button onClick={() => setFinancialViewMode('all')} className={`ph-press rounded-full px-5 py-2 transition ${financialViewMode === 'all' ? 'bg-black text-white shadow' : 'text-black/50'}`}>All Time</button>
                            <button onClick={() => setFinancialViewMode('month')} className={`ph-press rounded-full px-5 py-2 transition ${financialViewMode === 'month' ? 'bg-black text-white shadow' : 'text-black/50'}`}>This Month</button>
                        </div>
                    )}
                </div>

                {/* Hero: revenue + net profit (same figures as before) */}
                <section className="ph-rise mb-8" style={{ animationDelay: '40ms' }}>
                    <p className="text-[11px] font-bold uppercase tracking-[0.22em] text-black/40">Your Total Revenue{userRole === 'admin' ? (financialViewMode === 'month' ? ' · This Month' : ' · All Time') : ''}</p>
                    {userRole === 'admin' ? (
                        <h3 className="mt-2 text-[52px] font-bold leading-none tracking-tight tabular-nums sm:text-7xl">₹{parseInt(financialMetrics.totalRevenue).toLocaleString('en-IN')}</h3>
                    ) : (
                        <h3 className="mt-2 text-[52px] font-bold leading-none tracking-tight tabular-nums sm:text-7xl">{financialMetrics.totalSold}</h3>
                    )}
                    <div className="mt-4 flex flex-wrap items-center gap-2">
                        <span className="rounded-full bg-[#cef17b] px-3 py-1 text-[13px] font-bold text-[#084734]">{financialMetrics.totalSold} Orders</span>
                        {userRole === 'admin' && (
                            <span className="rounded-full bg-black/[0.06] px-3 py-1 text-[13px] font-semibold text-black/70">
                                Net Profit <span className={`font-bold tabular-nums ${financialMetrics.netProfit >= 0 ? 'text-[#084734]' : 'text-black'}`}>₹{financialMetrics.netProfit.toLocaleString('en-IN')}</span> ({financialMetrics.profitMargin}%) · after ads
                            </span>
                        )}
                    </div>
                    {userRole === 'admin' && (
                        <p className="mt-3 text-[13px] text-black/45">Ads deducted: ₹{Math.round(financialViewMode === 'month' ? monthAdSpend : allTimeAdSpend).toLocaleString('en-IN')}</p>
                    )}
                </section>

                {/* Ads + ROAS + Top seller today */}
                {userRole === 'admin' && (
                    <section className="ph-rise mb-8 grid grid-cols-2 gap-3 md:grid-cols-3" style={{ animationDelay: '90ms' }}>
                        <div className="rounded-[24px] border border-black/10 bg-white p-5">
                            <div className="flex items-center gap-2 text-black/45"><Zap className="h-4 w-4 text-[#084734]" /><span className="text-[11px] font-bold uppercase tracking-[0.14em]">Ad Spend · {financialViewMode === 'month' ? 'Month' : 'All Time'}</span></div>
                            <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">₹{Math.round(adsRoas.spend).toLocaleString('en-IN')}</p>
                            <p className="mt-1 text-[13px] text-black/45">Meta blended</p>
                        </div>
                        <div className="rounded-[24px] border border-black/10 bg-white p-5">
                            <div className="flex items-center gap-2 text-black/45"><CheckCircle className="h-4 w-4 text-[#084734]" /><span className="text-[11px] font-bold uppercase tracking-[0.14em]">Blended ROAS</span></div>
                            <p className={`mt-3 text-3xl font-bold tracking-tight tabular-nums ${adsRoas.roas >= 2 ? 'text-[#084734]' : 'text-black'}`}>{adsRoas.roas > 0 ? `${adsRoas.roas.toFixed(2)}x` : '—'}</p>
                            <p className="mt-1 text-[13px] text-black/45">Revenue ÷ Ad spend{adsRoas.roas > 0 && adsRoas.roas < 2 ? ' · below 2.00 break-even' : ''}</p>
                        </div>
                        <div className="col-span-2 rounded-[24px] bg-[#084734] p-5 text-white md:col-span-1">
                            <div className="flex items-center gap-2 text-white/60"><Package className="h-4 w-4 text-[#cef17b]" /><span className="text-[11px] font-bold uppercase tracking-[0.14em]">Top Seller Today</span></div>
                            {todayTopProduct ? (
                                <>
                                    <p className="mt-3 truncate text-xl font-bold tracking-tight" title={todayTopProduct.name}>{todayTopProduct.name}</p>
                                    <p className="mt-1 text-[13px] text-white/70">{todayTopProduct.qty} qty · ₹{Math.round(todayTopProduct.revenue).toLocaleString('en-IN')} · {todayTopProduct.platforms.join(', ')}</p>
                                </>
                            ) : (
                                <>
                                    <p className="mt-3 text-xl font-bold tracking-tight">No sales yet today</p>
                                    <p className="mt-1 text-[13px] text-white/70">across all platforms</p>
                                </>
                            )}
                        </div>
                    </section>
                )}

                {/* Sync status */}
                {lastSyncLog && (
                    <section className="ph-rise mb-8 flex items-center gap-3 border-y border-black/10 py-4" style={{ animationDelay: '130ms' }}>
                        {lastSyncLog.status === 'success' ? <CheckCircle className="h-5 w-5 shrink-0 text-[#084734]" /> : <AlertCircle className="h-5 w-5 shrink-0 text-black" />}
                        <div className="min-w-0 flex-1">
                            <p className="truncate text-[15px] font-semibold">
                                {lastSyncLog.type === 'daily_sync' && lastSyncLog.status === 'success'
                                    ? `Sync successful: ${lastSyncLog.shopify_orders_sync || lastSyncLog.shopifyOrdersSync || 0} orders, ${lastSyncLog.shiprocket_shipments_sync || lastSyncLog.shiprocketShipmentsSync || 0} shipments`
                                    : lastSyncLog.status === 'success'
                                    ? `${lastSyncLog.type?.replace('_', ' ')}`
                                    : `Sync failed: ${lastSyncLog.error || 'Unknown error'}`}
                            </p>
                            <p className="text-[13px] text-black/45">{lastSyncLog.timestamp ? `Last sync: ${new Date(lastSyncLog.timestamp).toLocaleString()}` : 'Just now'}</p>
                        </div>
                        <Zap className="h-4 w-4 shrink-0 text-black/30" />
                    </section>
                )}

                {/* Action items */}
                {(actionItems.readyToShip.length > 0 || actionItems.codOverdue.length > 0 || actionItems.lowStock.length > 0 || actionItems.atTailor.length > 0) && (
                    <section className="ph-rise mb-10" style={{ animationDelay: '170ms' }}>
                        <h3 className="mb-2 text-[11px] font-bold uppercase tracking-[0.22em] text-black/40">⚡ Action Items</h3>
                        <div className="divide-y divide-black/[0.07]">
                            {actionItems.readyToShip.length > 0 && (
                                <div className="flex items-center gap-4 py-4">
                                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#cef17b] text-[#084734]"><Package className="h-5 w-5" /></span>
                                    <div className="flex-1"><p className="font-semibold">Ready to Ship</p><p className="text-[13px] text-black/45">orders awaiting shipment</p></div>
                                    <p className="text-3xl font-bold tabular-nums">{actionItems.readyToShip.length}</p>
                                </div>
                            )}
                            {actionItems.codOverdue.length > 0 && (
                                <div className="flex items-center gap-4 py-4">
                                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-black text-white"><Clock className="h-5 w-5" /></span>
                                    <div className="flex-1"><p className="font-semibold">COD Overdue</p><p className="text-[13px] text-black/45">remittances past 4 days</p></div>
                                    <p className="text-3xl font-bold tabular-nums">{actionItems.codOverdue.length}</p>
                                </div>
                            )}
                            {actionItems.lowStock.length > 0 && (
                                <div className="flex items-center gap-4 py-4">
                                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-black/[0.06] text-black"><AlertTriangle className="h-5 w-5" /></span>
                                    <div className="flex-1"><p className="font-semibold">Low Stock</p><p className="text-[13px] text-black/45">items below reorder point</p></div>
                                    <p className="text-3xl font-bold tabular-nums">{actionItems.lowStock.length}</p>
                                </div>
                            )}
                            {actionItems.atTailor.length > 0 && (
                                <div className="flex items-center gap-4 py-4">
                                    <span className="flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-[#084734] text-[#cef17b]"><Truck className="h-5 w-5" /></span>
                                    <div className="flex-1"><p className="font-semibold">At Tailor</p><p className="text-[13px] text-black/45">orders in production</p></div>
                                    <p className="text-3xl font-bold tabular-nums">{actionItems.atTailor.length}</p>
                                </div>
                            )}
                        </div>
                    </section>
                )}

                {/* Revenue metrics */}
                <section className="ph-rise mb-10" style={{ animationDelay: '210ms' }}>
                    <h3 className="mb-3 text-[11px] font-bold uppercase tracking-[0.22em] text-black/40">Revenue Metrics</h3>
                    <div className="grid gap-3 sm:grid-cols-3">
                        <div className="rounded-[24px] border border-black/10 p-5">
                            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Avg Profit per Order</p>
                            <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">₹{parseInt(financialMetrics.dailyProfit).toLocaleString('en-IN')}</p>
                            <p className="mt-1 text-[13px] text-black/45">{financialMetrics.totalSold} orders</p>
                        </div>
                        <div className="rounded-[24px] border border-black/10 p-5">
                            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Profit Margin</p>
                            <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">{parseFloat(financialMetrics.profitMargin).toFixed(1)}%</p>
                            <div className="mt-3 h-1.5 overflow-hidden rounded-full bg-black/[0.08]">
                                <div className="ph-bar h-full rounded-full bg-[#084734]" style={{ width: `${Math.max(0, Math.min(parseFloat(financialMetrics.profitMargin), 100))}%` }} />
                            </div>
                        </div>
                        <div className="rounded-[24px] border border-black/10 p-5">
                            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Revenue per Meter</p>
                            <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">₹{parseInt(financialMetrics.revPerMeter).toLocaleString('en-IN')}<span className="text-lg text-black/40">/m</span></p>
                        </div>
                    </div>
                </section>

                {/* Production metrics */}
                <section className="ph-rise mb-10" style={{ animationDelay: '250ms' }}>
                    <h3 className="mb-3 text-[11px] font-bold uppercase tracking-[0.22em] text-black/40">Production Metrics</h3>
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                        <div className="rounded-[24px] border border-black/10 p-5">
                            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Metres Sold</p>
                            <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">{parseInt(financialMetrics.totalFabricUsed)}<span className="text-lg text-black/40">m</span></p>
                        </div>
                        <div className="rounded-[24px] border border-black/10 p-5">
                            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Outfits Sold</p>
                            <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">{financialMetrics.totalSold}</p>
                        </div>
                        <div className="col-span-2 rounded-[24px] border border-black/10 p-5 sm:col-span-1">
                            <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Avg Fabric per Outfit</p>
                            <p className="mt-3 text-3xl font-bold tracking-tight tabular-nums">{parseFloat(financialMetrics.avgFabricPerOutfit).toFixed(1)}<span className="text-lg text-black/40">m</span></p>
                            <p className="mt-1 text-[13px] text-black/45">Typical range 2–3m</p>
                        </div>
                    </div>
                </section>

                {/* Stock health — the one black card */}
                <section className="ph-rise mb-10 rounded-[28px] bg-black p-6 text-white sm:p-8" style={{ animationDelay: '290ms' }}>
                    <div className="flex flex-wrap items-center gap-8">
                        <div className="relative flex h-36 w-36 shrink-0 items-center justify-center">
                            <svg width="144" height="144" viewBox="0 0 140 140" className="-rotate-90">
                                <circle cx="70" cy="70" r="60" fill="none" stroke="#ffffff" strokeWidth="8" opacity="0.14" />
                                <circle cx="70" cy="70" r="60" fill="none" stroke="#cef17b" strokeWidth="8" strokeLinecap="round"
                                    strokeDasharray={`${2 * Math.PI * 60 * (Math.min(Math.max(inventoryStats.percentageIncrease, 0), 100) / 100)} ${2 * Math.PI * 60}`} />
                            </svg>
                            <div className="absolute text-center">
                                <p className="text-4xl font-bold tracking-tight tabular-nums">{Math.min(Math.max(inventoryStats.percentageIncrease, 0), 100).toFixed(0)}%</p>
                                <p className="mt-0.5 text-[11px] font-semibold uppercase tracking-[0.14em] text-white/50">Health Score</p>
                            </div>
                        </div>
                        <div className="min-w-[220px] flex-1">
                            <h3 className="text-[11px] font-bold uppercase tracking-[0.22em] text-white/50">Stock Health</h3>
                            <div className="mt-5 grid grid-cols-3 gap-4">
                                <div><p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/50">Stock Value</p><p className="mt-1 text-2xl font-bold tabular-nums">₹{(inventoryStats.totalStockValue / 1000).toFixed(0)}k</p></div>
                                <div><p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/50">Potential</p><p className="mt-1 text-2xl font-bold tabular-nums text-[#cef17b]">₹{(inventoryStats.totalPotentialRevenue / 1000).toFixed(0)}k</p></div>
                                <div><p className="text-[11px] font-semibold uppercase tracking-[0.12em] text-white/50">Items</p><p className="mt-1 text-2xl font-bold tabular-nums">{inventoryStats.totalStockCount}</p></div>
                            </div>
                        </div>
                    </div>
                </section>

                {/* Monthly goals */}
                <section className="ph-rise mb-10" style={{ animationDelay: '330ms' }}>
                    <div className="mb-3 flex items-center justify-between">
                        <h3 className="text-[11px] font-bold uppercase tracking-[0.22em] text-black/40">Monthly Goals <span className="normal-case tracking-normal text-black/35">· synced with Finance plan</span></h3>
                        {userRole === 'admin' && (
                            <button onClick={() => setShowGoalsEdit(!showGoalsEdit)} aria-label="Edit goals" className="ph-press rounded-full bg-black/[0.06] p-2 text-black/70"><Edit2 size={15} /></button>
                        )}
                    </div>
                    {showGoalsEdit ? (
                        <div className="rounded-[24px] border border-black/10 p-5">
                            <div className="space-y-4">
                                <div>
                                    <label className="mb-2 block text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Sales Goal (₹)</label>
                                    <input type="number" value={editingGoals.salesGoal} onChange={(e) => setEditingGoals({ ...editingGoals, salesGoal: parseInt(e.target.value) || 0 })}
                                        className="w-full rounded-2xl border border-black/15 bg-white px-4 py-3 text-base font-semibold outline-none focus:border-[#084734]" />
                                </div>
                                <div>
                                    <label className="mb-2 block text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Designs Goal (Outfits)</label>
                                    <input type="number" value={editingGoals.designsGoal} onChange={(e) => setEditingGoals({ ...editingGoals, designsGoal: parseInt(e.target.value) || 0 })}
                                        className="w-full rounded-2xl border border-black/15 bg-white px-4 py-3 text-base font-semibold outline-none focus:border-[#084734]" />
                                </div>
                                <div className="flex gap-2 pt-1">
                                    <button onClick={saveGoals} className="ph-press flex-1 rounded-full bg-[#084734] py-3 text-sm font-bold text-white">Save</button>
                                    <button onClick={() => setShowGoalsEdit(false)} className="ph-press flex-1 rounded-full bg-black/[0.06] py-3 text-sm font-bold text-black">Cancel</button>
                                </div>
                            </div>
                        </div>
                    ) : (
                        <div className="grid gap-3 sm:grid-cols-2">
                            <div className="rounded-[24px] border border-black/10 p-5">
                                <div className="flex items-start justify-between gap-3">
                                    <div>
                                        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Sales Goal</p>
                                        <p className="mt-2 text-3xl font-bold tracking-tight tabular-nums">₹{(goalProgress.currentMonthRevenue / 1000).toFixed(1)}k</p>
                                        <p className="mt-1 text-[13px] text-black/45">of ₹{(goalProgress.salesGoal / 1000).toFixed(0)}k</p>
                                    </div>
                                    <div className="text-right">
                                        <p className={`text-2xl font-bold tabular-nums ${goalProgress.salesProgress >= 75 ? 'text-[#084734]' : 'text-black'}`}>{goalProgress.salesProgress.toFixed(0)}%</p>
                                        <p className="mt-1 text-[13px] text-black/45">{goalProgress.salesProgress >= 100 ? '✓ Complete' : goalProgress.salesProgress >= 75 ? 'On track' : 'In progress'}</p>
                                    </div>
                                </div>
                                <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-black/[0.08]">
                                    <div className="ph-bar h-full rounded-full bg-[#084734]" style={{ width: `${Math.min(goalProgress.salesProgress, 100)}%` }} />
                                </div>
                            </div>
                            <div className="rounded-[24px] border border-black/10 p-5">
                                <div className="flex items-start justify-between gap-3">
                                    <div>
                                        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Designs Goal</p>
                                        <p className="mt-2 text-3xl font-bold tracking-tight tabular-nums">{goalProgress.currentMonthDesigns}</p>
                                        <p className="mt-1 text-[13px] text-black/45">of {goalProgress.designsGoal} outfits</p>
                                    </div>
                                    <div className="text-right">
                                        <p className={`text-2xl font-bold tabular-nums ${goalProgress.designsProgress >= 75 ? 'text-[#084734]' : 'text-black'}`}>{goalProgress.designsProgress.toFixed(0)}%</p>
                                        <p className="mt-1 text-[13px] text-black/45">{goalProgress.designsProgress >= 100 ? '✓ Complete' : goalProgress.designsProgress >= 75 ? 'On track' : 'In progress'}</p>
                                    </div>
                                </div>
                                <div className="mt-4 h-1.5 overflow-hidden rounded-full bg-black/[0.08]">
                                    <div className="ph-bar h-full rounded-full bg-[#084734]" style={{ width: `${Math.min(goalProgress.designsProgress, 100)}%` }} />
                                </div>
                            </div>
                        </div>
                    )}
                </section>

                {/* Expenses + payment split */}
                <section className="ph-rise mb-10 grid gap-3 md:grid-cols-2" style={{ animationDelay: '370ms' }}>
                    <div className="rounded-[24px] border border-black/10 p-5">
                        <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Expenses Breakdown</p>
                        <div className="divide-y divide-black/[0.06] text-[15px]">
                            <div className="flex justify-between py-2"><span className="text-black/60">Fabric</span><span className="font-bold tabular-nums">₹{(financialMetrics.breakdown.fabric / 1000).toFixed(1)}k</span></div>
                            <div className="flex justify-between py-2"><span className="text-black/60">Stitch</span><span className="font-bold tabular-nums">₹{(financialMetrics.breakdown.stitch / 1000).toFixed(1)}k</span></div>
                            <div className="flex justify-between py-2"><span className="text-black/60">Logistics</span><span className="font-bold tabular-nums">₹{(financialMetrics.breakdown.logistics / 1000).toFixed(1)}k</span></div>
                            <div className="flex justify-between py-2"><span className="text-black/60">Other Fees</span><span className="font-bold tabular-nums">₹{(financialMetrics.breakdown.other / 1000).toFixed(1)}k</span></div>
                            <div className="flex justify-between py-2"><span className="font-semibold">COD/Acq</span><span className="font-bold tabular-nums">₹{(financialMetrics.breakdown.cod / 1000).toFixed(1)}k</span></div>
                            <div className="flex justify-between py-2"><span className="text-black/60">Discounts</span><span className="font-bold tabular-nums text-[#084734]">-₹{(financialMetrics.breakdown.discount / 1000).toFixed(1)}k</span></div>
                            <div className="flex justify-between py-3 font-bold"><span>Total Cost Impact</span><span className="tabular-nums">₹{(financialMetrics.breakdown.total / 1000).toFixed(1)}k</span></div>
                        </div>
                    </div>
                    <div className="rounded-[24px] border border-black/10 p-5">
                        <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Payment Split</p>
                        <div className="flex items-center justify-around py-6">
                            <div className="text-center">
                                <p className="text-5xl font-bold tracking-tight tabular-nums">{financialMetrics.paymentSplit.cod}</p>
                                <p className="mt-2 text-[13px] font-semibold text-black/45">COD</p>
                            </div>
                            <div className="h-16 w-px bg-black/10" />
                            <div className="text-center">
                                <p className="text-5xl font-bold tracking-tight tabular-nums text-[#084734]">{financialMetrics.paymentSplit.prepaid}</p>
                                <p className="mt-2 text-[13px] font-semibold text-black/45">Prepaid</p>
                            </div>
                        </div>
                    </div>
                </section>

                {/* Customers */}
                <section className="ph-rise mb-4 grid gap-3 md:grid-cols-2" style={{ animationDelay: '410ms' }}>
                    <div className="rounded-[24px] border border-black/10 p-5">
                        <p className="mb-4 text-[11px] font-bold uppercase tracking-[0.14em] text-black/45">Customer Metrics</p>
                        <div className="flex items-end justify-between gap-4">
                            <div>
                                <p className="text-4xl font-bold tracking-tight tabular-nums">{financialMetrics.customerMetrics.totalCustomers}</p>
                                <p className="mt-1 text-[13px] text-black/45">Total Customers</p>
                            </div>
                            <div className="text-right">
                                <p className="text-3xl font-bold tracking-tight tabular-nums">₹{(financialMetrics.customerMetrics.avgRevenue / 1000).toFixed(1)}k</p>
                                <p className="mt-1 text-[13px] text-black/45">Avg Revenue</p>
                            </div>
                        </div>
                    </div>
                    <div className="rounded-[24px] bg-[#084734] p-5 text-white">
                        <p className="text-[11px] font-bold uppercase tracking-[0.14em] text-[#cef17b]">⭐ Top Customer</p>
                        {financialMetrics.customerMetrics.topCustomers.length > 0 ? (
                            <div>
                                <p className="mt-3 truncate text-xl font-bold tracking-tight">{financialMetrics.customerMetrics.topCustomers[0].name}</p>
                                <p className="mt-1 text-3xl font-bold tracking-tight tabular-nums">₹{(financialMetrics.customerMetrics.topCustomers[0].revenue / 1000).toFixed(1)}k</p>
                                <p className="mt-1 text-[13px] text-white/70">{financialMetrics.customerMetrics.topCustomers[0].orders} orders</p>
                            </div>
                        ) : (
                            <p className="mt-3 text-[13px] text-white/60">No customers yet</p>
                        )}
                    </div>
                </section>

                {/* Platform analytics — unchanged component, same data */}
                <div className="ph-rise" style={{ animationDelay: '450ms' }}>
                    <PlatformAnalytics allOrders={allOrders} />
                </div>
            </div>
        </div>
    )
}
