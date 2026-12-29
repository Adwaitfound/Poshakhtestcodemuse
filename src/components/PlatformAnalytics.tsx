'use client'

import { useMemo, useState } from 'react'
import { PLATFORMS, PLATFORM_COLORS, normalizePlatform } from '@/lib/utils'

interface Order {
    status?: string
    platform?: string
    finalSellingPrice?: string | number
    orderTotal?: string | number
    sellingPrice?: string | number
    discount?: string | number
    fabricCost?: string | number | null
    stitchingCost?: string | number
    shippingCost?: string | number
    deliveryCost?: string | number
    acquisitionCost?: string | number
    codCharge?: string | number
    otherExpenses?: string | number
    productionCostPerPiece?: string | number
    quantity?: string | number
    outfitName?: string
    productName?: string
    fabricName?: string
    createdAt?: { toMillis?: () => number } | string | number | Date
}

interface ProductInfo {
    count: number
    revenue: number
}

interface TopProduct {
    name: string
    count: number
    revenue: number
}

interface MonthlyInfo {
    orders: number
    revenue: number
}

interface PlatformMetrics {
    orders: number
    revenue: number
    totalCost: number
    profit: number
    products: Record<string, ProductInfo>
    monthly: Record<string, MonthlyInfo>
    avgOrderValue: number
    margin: number
    topProducts: TopProduct[]
}

interface MonthlyRow {
    month: string
    label: string
    total: number
    [key: string]: string | number
}

interface PlatformAnalyticsProps {
    allOrders?: Order[]
}

export default function PlatformAnalytics({ allOrders = [] }: PlatformAnalyticsProps) {
    const [timeRange, setTimeRange] = useState<'all' | '30d' | '7d'>('all')

    const filteredOrders = useMemo(() => {
        let list = allOrders.filter(o => o.status !== 'Imported' && o.status !== 'Cancelled')
        if (timeRange !== 'all') {
            const now = Date.now()
            const windowMs = timeRange === '7d' ? 7 * 24 * 60 * 60 * 1000 : 30 * 24 * 60 * 60 * 1000
            list = list.filter(o => {
                const ca = o.createdAt
                let ts = 0
                if (ca && typeof ca === 'object' && 'toMillis' in ca && typeof ca.toMillis === 'function') {
                    ts = ca.toMillis()
                } else if (ca) {
                    ts = new Date(ca as string | number).getTime()
                }
                return ts >= now - windowMs
            })
        }
        return list
    }, [allOrders, timeRange])

    const platformData = useMemo(() => {
        const data: Record<string, PlatformMetrics> = {}
        PLATFORMS.forEach(p => {
            data[p] = {
                orders: 0,
                revenue: 0,
                totalCost: 0,
                profit: 0,
                products: {},
                monthly: {},
                avgOrderValue: 0,
                margin: 0,
                topProducts: [],
            }
        })

        filteredOrders.forEach(o => {
            const platform = normalizePlatform(o.platform)
            const d = data[platform]
            d.orders++

            const revenue = parseFloat(String(o.finalSellingPrice || o.orderTotal || o.sellingPrice || 0)) - parseFloat(String(o.discount || 0))
            d.revenue += revenue

            const qty = parseInt(String(o.quantity)) || 1
            const prodPP = parseFloat(String(o.productionCostPerPiece || 0))
            // Production cost: prefer the aggregate per-piece value. Fall back to the
            // granular fabric + stitching fields only when no aggregate is set,
            // otherwise the three fields double-count (fabric + stitching are baked
            // into productionCostPerPiece).
            const productionCost = prodPP > 0
                ? prodPP * qty
                : parseFloat(String(o.fabricCost || 0)) + parseFloat(String(o.stitchingCost || 0))

            const extras =
                parseFloat(String(o.shippingCost || 0)) +
                parseFloat(String(o.deliveryCost || 0)) +
                parseFloat(String(o.acquisitionCost || 0)) +
                parseFloat(String(o.codCharge || 0)) +
                parseFloat(String(o.otherExpenses || 0))

            const costs = productionCost + extras
            d.totalCost += costs
            d.profit += (revenue - costs)

            const productName = o.outfitName || o.productName || o.fabricName || 'Unknown'
            if (!d.products[productName]) {
                d.products[productName] = { count: 0, revenue: 0 }
            }
            d.products[productName].count += (parseInt(String(o.quantity)) || 1)
            d.products[productName].revenue += revenue

            const ca = o.createdAt
            let ts: number | null = null
            if (ca && typeof ca === 'object' && 'toMillis' in ca && typeof ca.toMillis === 'function') {
                ts = ca.toMillis()
            } else if (ca) {
                ts = new Date(ca as string | number).getTime()
            }
            if (ts) {
                const date = new Date(ts)
                const monthKey = `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}`
                if (!d.monthly[monthKey]) d.monthly[monthKey] = { orders: 0, revenue: 0 }
                d.monthly[monthKey].orders++
                d.monthly[monthKey].revenue += revenue
            }
        })

        PLATFORMS.forEach(p => {
            const d = data[p]
            d.avgOrderValue = d.orders > 0 ? d.revenue / d.orders : 0
            d.margin = d.revenue > 0 ? (d.profit / d.revenue * 100) : 0
            d.topProducts = Object.entries(d.products)
                .map(([name, info]) => ({ name, ...info }))
                .sort((a, b) => b.count - a.count)
                .slice(0, 5)
        })

        return data
    }, [filteredOrders])

    const totals = useMemo(() => {
        let orders = 0, revenue = 0, profit = 0
        PLATFORMS.forEach(p => {
            orders += platformData[p].orders
            revenue += platformData[p].revenue
            profit += platformData[p].profit
        })
        return { orders, revenue, profit, margin: revenue > 0 ? (profit / revenue * 100) : 0 }
    }, [platformData])

    const monthlyTrend = useMemo(() => {
        const allMonths = new Set<string>()
        PLATFORMS.forEach(p => {
            Object.keys(platformData[p].monthly).forEach(m => allMonths.add(m))
        })
        const months = Array.from(allMonths).sort().slice(-6)
        return months.map(m => {
            const row: MonthlyRow = { month: m, label: new Date(m + '-01').toLocaleString('en-IN', { month: 'short', year: '2-digit' }), total: 0 }
            PLATFORMS.forEach(p => {
                row[p] = platformData[p].monthly[m]?.revenue || 0
                row[p + '_orders'] = platformData[p].monthly[m]?.orders || 0
            })
            row.total = PLATFORMS.reduce((s, p) => s + (Number(row[p]) || 0), 0)
            return row
        })
    }, [platformData])

    const activePlatforms = PLATFORMS.filter(p => platformData[p].orders > 0)

    return (
        <div className="space-y-4">
            {/* Header with time range */}
            <div className="flex items-center justify-between">
                <h3 className="text-lg font-bold tracking-tight text-white">📊 Platform Performance</h3>
                <div className="flex gap-1 bg-white/10 rounded-full p-1 border border-white/10">
                    {([{ key: '7d' as const, label: '7D' }, { key: '30d' as const, label: '30D' }, { key: 'all' as const, label: 'All' }]).map(t => (
                        <button
                            key={t.key}
                            onClick={() => setTimeRange(t.key)}
                            className={`px-3 py-1 rounded-full text-xs font-semibold transition-all ${timeRange === t.key ? 'bg-white text-emerald-pine shadow-sm' : 'text-white/60 hover:text-white'}`}
                        >
                            {t.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Platform cards - overview */}
            <div className="grid grid-cols-2 gap-3">
                {PLATFORMS.map(p => {
                    const d = platformData[p]
                    const c = PLATFORM_COLORS[p]
                    const sharePercent = totals.orders > 0 ? (d.orders / totals.orders * 100) : 0
                    return (
                        <div key={p} className={`${c.light} p-4 rounded-[20px] ring-1 ring-black/[0.04] shadow-[0_8px_24px_-12px_rgba(0,0,0,0.5)] relative overflow-hidden`}>
                            <div className="absolute bottom-0 left-0 right-0 h-1 bg-gray-200">
                                <div className={`h-full ${c.chip}`} style={{ width: `${sharePercent}%` }} />
                            </div>
                            <div className="flex items-center gap-2 mb-2">
                                <span className="text-lg">{c.emoji}</span>
                                <span className={`font-bold text-sm ${c.accent}`}>{p}</span>
                                {d.orders > 0 && (
                                    <span className="text-[10px] bg-black/10 px-1.5 py-0.5 rounded-full font-bold">
                                        {sharePercent.toFixed(0)}%
                                    </span>
                                )}
                            </div>
                            <div className="space-y-1">
                                <div className="flex justify-between items-baseline">
                                    <span className="text-xs text-gray-500">Orders</span>
                                    <span className="text-xl font-black text-gray-800">{d.orders}</span>
                                </div>
                                <div className="flex justify-between items-baseline">
                                    <span className="text-xs text-gray-500">Revenue</span>
                                    <span className="text-sm font-bold text-gray-700">₹{(d.revenue / 1000).toFixed(1)}k</span>
                                </div>
                                <div className="flex justify-between items-baseline">
                                    <span className="text-xs text-gray-500">Profit</span>
                                    <span className={`text-sm font-bold ${d.profit >= 0 ? 'text-green-600' : 'text-red-600'}`}>
                                        ₹{(d.profit / 1000).toFixed(1)}k
                                    </span>
                                </div>
                                <div className="flex justify-between items-baseline">
                                    <span className="text-xs text-gray-500">Margin</span>
                                    <span className={`text-xs font-bold px-1.5 py-0.5 rounded ${d.margin >= 30 ? 'bg-green-100 text-green-700' : d.margin >= 15 ? 'bg-yellow-100 text-yellow-700' : 'bg-red-100 text-red-700'}`}>
                                        {d.margin.toFixed(1)}%
                                    </span>
                                </div>
                                {d.orders > 0 && (
                                    <div className="flex justify-between items-baseline pt-1 border-t border-gray-200">
                                        <span className="text-xs text-gray-500">Avg Order</span>
                                        <span className="text-xs font-bold text-gray-600">₹{d.avgOrderValue.toFixed(0)}</span>
                                    </div>
                                )}
                            </div>
                        </div>
                    )
                })}
            </div>

            {/* Monthly Revenue Trend */}
            {monthlyTrend.length > 0 && (
                <div className="bg-white p-4 rounded-[24px] ring-1 ring-black/[0.04] shadow-[0_12px_32px_-12px_rgba(0,0,0,0.45)]">
                    <h4 className="text-sm font-bold text-emerald-pine mb-3">📈 Monthly Revenue by Platform</h4>
                    <div className="space-y-2">
                        {monthlyTrend.map(m => (
                            <div key={m.month}>
                                <div className="flex items-center justify-between mb-1">
                                    <span className="text-xs font-bold text-emerald-pine/80">{m.label}</span>
                                    <span className="text-xs text-emerald-pine/60">₹{(m.total / 1000).toFixed(1)}k</span>
                                </div>
                                <div className="flex h-5 rounded-full overflow-hidden bg-gray-200">
                                    {PLATFORMS.map(p => {
                                        const pct = m.total > 0 ? (Number(m[p]) / m.total * 100) : 0
                                        if (pct < 1) return null
                                        const c = PLATFORM_COLORS[p]
                                        return (
                                            <div
                                                key={p}
                                                className={`${c.chip} flex items-center justify-center`}
                                                style={{ width: `${pct}%` }}
                                                title={`${p}: ₹${(Number(m[p]) / 1000).toFixed(1)}k (${m[p + '_orders']} orders)`}
                                            >
                                                {pct > 15 && <span className="text-[9px] text-white font-bold">{p.charAt(0)}</span>}
                                            </div>
                                        )
                                    })}
                                </div>
                            </div>
                        ))}
                    </div>
                    {/* Legend */}
                    <div className="flex gap-3 mt-3 flex-wrap">
                        {PLATFORMS.map(p => (
                            <div key={p} className="flex items-center gap-1">
                                <div className={`w-3 h-3 rounded-full ${PLATFORM_COLORS[p].chip}`} />
                                <span className="text-[10px] text-emerald-pine/70 font-bold">{p}</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}

            {/* Top Products per Platform */}
            {activePlatforms.length > 0 && (
                <div className="bg-gradient-to-br from-emerald-pine to-[#06382A] p-4 rounded-[24px] ring-1 ring-white/10 shadow-[0_12px_32px_-12px_rgba(8,71,52,0.8)]">
                    <h4 className="text-sm font-bold text-lime-glow mb-3">🏆 Top Sellers by Platform</h4>
                    <div className="space-y-3">
                        {activePlatforms.map(p => {
                            const d = platformData[p]
                            const c = PLATFORM_COLORS[p]
                            if (d.topProducts.length === 0) return null
                            return (
                                <div key={p}>
                                    <div className="flex items-center gap-2 mb-1.5">
                                        <span className="text-sm">{c.emoji}</span>
                                        <span className={`text-xs font-bold ${c.chipText} ${c.chip} px-2 py-0.5 rounded-full`}>{p}</span>
                                    </div>
                                    <div className="space-y-1">
                                        {d.topProducts.slice(0, 3).map((prod, i) => (
                                            <div key={prod.name} className="flex items-center justify-between bg-white/5 rounded-lg px-2 py-1.5">
                                                <div className="flex items-center gap-2 min-w-0">
                                                    <span className="text-[10px] font-bold text-lime-glow/50 w-4">#{i + 1}</span>
                                                    <span className="text-xs text-white truncate">{prod.name}</span>
                                                </div>
                                                <div className="flex items-center gap-3 flex-shrink-0">
                                                    <span className="text-[10px] text-gray-400">{prod.count} sold</span>
                                                    <span className="text-xs font-bold text-lime-glow">₹{(prod.revenue / 1000).toFixed(1)}k</span>
                                                </div>
                                            </div>
                                        ))}
                                    </div>
                                </div>
                            )
                        })}
                    </div>
                </div>
            )}

            {/* Pricing Viability */}
            {activePlatforms.length > 1 && (
                <div className="bg-white p-4 rounded-[24px] ring-1 ring-black/[0.04] shadow-[0_12px_32px_-12px_rgba(0,0,0,0.45)]">
                    <h4 className="text-sm font-bold text-emerald-pine mb-3">💰 Pricing & Margin Comparison</h4>
                    <div className="overflow-x-auto">
                        <table className="w-full text-xs">
                            <thead>
                                <tr className="border-b border-gray-200">
                                    <th className="text-left py-2 text-gray-500 font-bold">Platform</th>
                                    <th className="text-right py-2 text-gray-500 font-bold">Orders</th>
                                    <th className="text-right py-2 text-gray-500 font-bold">Avg Price</th>
                                    <th className="text-right py-2 text-gray-500 font-bold">Avg Cost</th>
                                    <th className="text-right py-2 text-gray-500 font-bold">Margin</th>
                                </tr>
                            </thead>
                            <tbody>
                                {activePlatforms.map(p => {
                                    const d = platformData[p]
                                    const c = PLATFORM_COLORS[p]
                                    const avgCost = d.orders > 0 ? d.totalCost / d.orders : 0
                                    return (
                                        <tr key={p} className="border-b border-gray-100">
                                            <td className="py-2">
                                                <span className="flex items-center gap-1.5">
                                                    <span>{c.emoji}</span>
                                                    <span className={`font-bold ${c.accent}`}>{p}</span>
                                                </span>
                                            </td>
                                            <td className="text-right py-2 font-mono font-bold">{d.orders}</td>
                                            <td className="text-right py-2 font-mono">₹{d.avgOrderValue.toFixed(0)}</td>
                                            <td className="text-right py-2 font-mono">₹{avgCost.toFixed(0)}</td>
                                            <td className="text-right py-2">
                                                <span className={`px-1.5 py-0.5 rounded font-bold ${d.margin >= 30 ? 'bg-green-100 text-green-700' : d.margin >= 15 ? 'bg-yellow-100 text-yellow-700' : 'bg-red-100 text-red-700'}`}>
                                                    {d.margin.toFixed(1)}%
                                                </span>
                                            </td>
                                        </tr>
                                    )
                                })}
                            </tbody>
                        </table>
                    </div>
                </div>
            )}
        </div>
    )
}
