/* eslint-disable @typescript-eslint/no-unused-vars */
'use client'

import React, { useMemo, useState } from 'react'
import { TrendingUp, AlertTriangle, Package, ArrowUp, ArrowDown, Calendar } from 'lucide-react'

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

interface Order {
  id?: string
  status?: string
  createdAt?: string | { toDate?: () => Date; seconds?: number }
  dateString?: string
  finalSellingPrice?: string | number
  orderTotal?: string | number
  outfitName?: string
  outfitId?: string
  quantity?: string | number
  _date?: Date
}

interface InventoryItem {
  id?: string
  name?: string
  type?: string
  imageUrl?: string
  parentFabricId?: string
  currentLength?: string | number
  unit?: string
  costPerMeter?: string | number
  lengthRequiredPerOutfit?: string | number
  vendorName?: string
}

interface ProductionBatch {
  status?: string
  sentDate?: string | { toDate?: () => Date; seconds?: number }
  receivedDate?: string | { toDate?: () => Date; seconds?: number }
  outfitName?: string
  totalPieces?: number
  daysTaken?: number
}

interface SalesTrendsProps {
  allOrders?: Order[]
  inventoryItems?: InventoryItem[]
  productionBatches?: ProductionBatch[]
}

interface MonthData {
  key: string
  orders: number
  revenue: number
  outfits: Record<string, { name: string; count: number }>
}

interface OutfitSales {
  name: string
  id: string
  count: number
  revenue: number
}

interface FabricForecast {
  id: string | undefined
  name: string | undefined
  imageUrl: string | undefined
  currentStock: number
  unit: string
  costPerMeter: number
  linkedOutfitCount: number
  totalSold: number
  avgMonthlySales: number
  avgMonthlyFabricUsed: number
  monthsOfStock: number
  reorderPoint: number
  needsReorder: boolean
  velocityTrend: number
  vendorName: string
}

interface ProductionTiming extends ProductionBatch {
  daysTaken: number
}

export default function SalesTrends({ allOrders = [], inventoryItems = [], productionBatches = [] }: SalesTrendsProps) {
  const [timeRange, setTimeRange] = useState('all') // 3m, 6m, 12m, all

  const getDate = (ts: Order['createdAt'] | ProductionBatch['sentDate']): Date | null => {
    if (!ts) return null
    if (typeof ts === 'object' && 'toDate' in ts && ts.toDate) return ts.toDate()
    if (typeof ts === 'object' && 'seconds' in ts && ts.seconds) return new Date(ts.seconds * 1000)
    const d = new Date(ts as string)
    return isNaN(d.getTime()) ? null : d
  }

  // Sold orders with valid dates. A sale counts the moment it's placed and not cancelled/returned,
  // so this matches the "Sold" tally shown in Outfits and the detail modal.
  const completedOrders = useMemo(() => {
    return allOrders.filter(o => {
      if (o.status === 'Cancelled' || o.status === 'Returned') return false
      const d = getDate(o.createdAt) || (o.dateString ? new Date(o.dateString) : null)
      return d && !isNaN(d.getTime())
    }).map(o => ({
      ...o,
      _date: getDate(o.createdAt) || new Date(o.dateString!)
    })) as (Order & { _date: Date })[]
  }, [allOrders])

  // Filter by time range
  const filteredOrders = useMemo(() => {
    if (timeRange === 'all') return completedOrders
    const now = new Date()
    const months = timeRange === '3m' ? 3 : timeRange === '6m' ? 6 : 12
    const cutoff = new Date(now.getFullYear(), now.getMonth() - months, 1)
    return completedOrders.filter(o => o._date >= cutoff)
  }, [completedOrders, timeRange])

  // Monthly sales data
  const monthlySales = useMemo(() => {
    const map: Record<string, MonthData> = {}
    filteredOrders.forEach(o => {
      const key = `${o._date.getFullYear()}-${String(o._date.getMonth() + 1).padStart(2, '0')}`
      if (!map[key]) map[key] = { key, orders: 0, revenue: 0, outfits: {} }
      map[key].orders++
      map[key].revenue += parseFloat(o.finalSellingPrice as string) || parseFloat(o.orderTotal as string) || 0

      const outfitName = o.outfitName || 'Unknown'
      const outfitId = o.outfitId || outfitName
      if (!map[key].outfits[outfitId]) map[key].outfits[outfitId] = { name: outfitName, count: 0 }
      map[key].outfits[outfitId].count += parseInt(o.quantity as string) || 1
    })
    return Object.values(map).sort((a, b) => a.key.localeCompare(b.key))
  }, [filteredOrders])

  // Top selling outfits
  const topOutfits = useMemo(() => {
    const map: Record<string, OutfitSales> = {}
    filteredOrders.forEach(o => {
      const name = o.outfitName || 'Unknown'
      const id = o.outfitId || name
      if (!map[id]) map[id] = { name, id, count: 0, revenue: 0 }
      map[id].count += parseInt(o.quantity as string) || 1
      map[id].revenue += parseFloat(o.finalSellingPrice as string) || parseFloat(o.orderTotal as string) || 0
    })
    return Object.values(map).sort((a, b) => b.count - a.count).slice(0, 10)
  }, [filteredOrders])

  // Fabric consumption analysis
  const fabricAnalysis = useMemo((): FabricForecast[] => {
    const fabrics = inventoryItems.filter(i => i.type === 'fabric')
    const outfits = inventoryItems.filter(i => i.type === 'outfit')

    return fabrics.map(fabric => {
      const linkedOutfits = outfits.filter(o => o.parentFabricId === fabric.id)
      let totalSold = 0
      const monthlySoldMap: Record<string, number> = {}
      linkedOutfits.forEach(outfit => {
        filteredOrders.forEach(o => {
          if (o.outfitId === outfit.id || o.outfitName === outfit.name) {
            const qty = parseInt(o.quantity as string) || 1
            totalSold += qty
            const monthKey = `${o._date.getFullYear()}-${String(o._date.getMonth() + 1).padStart(2, '0')}`
            monthlySoldMap[monthKey] = (monthlySoldMap[monthKey] || 0) + qty
          }
        })
      })

      const monthKeys = Object.keys(monthlySoldMap).sort()
      const monthCount = monthKeys.length || 1
      const avgMonthlySales = totalSold / monthCount
      const fabricPerOutfit = parseFloat(fabric.lengthRequiredPerOutfit as string) || 2.5
      const avgMonthlyFabricUsed = avgMonthlySales * fabricPerOutfit
      const currentStock = parseFloat(fabric.currentLength as string) || 0
      const monthsOfStock = avgMonthlyFabricUsed > 0 ? currentStock / avgMonthlyFabricUsed : Infinity
      const reorderPoint = avgMonthlyFabricUsed * 2

      const recentMonths = monthKeys.slice(-2)
      const olderMonths = monthKeys.slice(0, -2)
      const recentAvg = recentMonths.length > 0 ? recentMonths.reduce((s: number, k) => s + monthlySoldMap[k], 0) / recentMonths.length : 0
      const olderAvg = olderMonths.length > 0 ? olderMonths.reduce((s: number, k) => s + monthlySoldMap[k], 0) / olderMonths.length : 0
      const velocityTrend = olderAvg > 0 ? ((recentAvg - olderAvg) / olderAvg) * 100 : 0

      return {
        id: fabric.id,
        name: fabric.name,
        imageUrl: fabric.imageUrl,
        currentStock,
        unit: fabric.unit || 'meters',
        costPerMeter: parseFloat(fabric.costPerMeter as string) || 0,
        linkedOutfitCount: linkedOutfits.length,
        totalSold,
        avgMonthlySales: Math.round(avgMonthlySales * 10) / 10,
        avgMonthlyFabricUsed: Math.round(avgMonthlyFabricUsed * 10) / 10,
        monthsOfStock: Math.round(monthsOfStock * 10) / 10,
        reorderPoint: Math.round(reorderPoint * 10) / 10,
        needsReorder: currentStock <= reorderPoint && avgMonthlyFabricUsed > 0,
        velocityTrend: Math.round(velocityTrend),
        vendorName: fabric.vendorName || '',
      }
    }).filter(f => f.totalSold > 0 || f.linkedOutfitCount > 0)
      .sort((a, b) => a.monthsOfStock - b.monthsOfStock)
  }, [inventoryItems, filteredOrders])

  // Fabrics that need reordering
  const reorderAlerts = fabricAnalysis.filter(f => f.needsReorder)

  // Production batch timing analysis
  const productionTimings = useMemo((): ProductionTiming[] => {
    return productionBatches
      .filter(b => b.status === 'Completed' && b.sentDate && b.receivedDate)
      .map(b => {
        const sent = getDate(b.sentDate)
        const received = getDate(b.receivedDate)
        if (!sent || !received) return null
        const days = Math.round((received.getTime() - sent.getTime()) / (1000 * 60 * 60 * 24))
        return { ...b, daysTaken: days }
      })
      .filter(Boolean) as ProductionTiming[]
  }, [productionBatches])

  const avgProductionDays = productionTimings.length > 0
    ? Math.round(productionTimings.reduce((s: number, t) => s + t.daysTaken, 0) / productionTimings.length)
    : 0

  const maxRevenue = monthlySales.length > 0 ? Math.max(...monthlySales.map(m => m.revenue)) : 1
  const maxOrders = monthlySales.length > 0 ? Math.max(...monthlySales.map(m => m.orders)) : 1

  return (
    <div className="space-y-6 fade-in">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div>
          <h2 className="text-xl font-bold text-white flex items-center gap-2">
            <TrendingUp className="w-6 h-6 text-lime-glow" />
            Sales Trends
          </h2>
          <p className="text-xs text-gray-400 mt-1">Analyze sales patterns &amp; fabric reorder timing</p>
        </div>
        <div className="flex bg-gray-800 rounded-xl p-1 text-xs">
          {[{ v: '3m', l: '3M' }, { v: '6m', l: '6M' }, { v: '12m', l: '12M' }, { v: 'all', l: 'All' }].map(opt => (
            <button
              key={opt.v}
              onClick={() => setTimeRange(opt.v)}
              className={`px-3 py-1.5 rounded-lg font-bold transition-all ${timeRange === opt.v ? 'bg-lime-glow text-emerald-pine' : 'text-gray-400 hover:text-white'}`}
            >
              {opt.l}
            </button>
          ))}
        </div>
      </div>

      {/* Reorder Alerts */}
      {reorderAlerts.length > 0 && (
        <div className="bg-gradient-to-r from-red-900/60 to-orange-900/40 border border-red-500/40 p-4 rounded-2xl">
          <h3 className="text-sm font-bold text-red-300 flex items-center gap-2 mb-3">
            <AlertTriangle className="w-4 h-4" />
            Fabric Reorder Alerts ({reorderAlerts.length})
          </h3>
          <div className="space-y-2">
            {reorderAlerts.map(f => (
              <div key={f.id} className="flex items-center gap-3 bg-black/30 rounded-xl p-3">
                {f.imageUrl && <img loading="lazy" src={f.imageUrl} className="w-10 h-10 rounded-lg object-cover flex-shrink-0" alt={f.name} />}
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-bold text-white truncate">{f.name}</p>
                  <p className="text-[10px] text-gray-400">{f.linkedOutfitCount} outfits · {f.avgMonthlySales}/mo sold · {f.avgMonthlyFabricUsed}m/mo used</p>
                </div>
                <div className="text-right flex-shrink-0">
                  <p className="text-sm font-bold text-red-400">{f.currentStock.toFixed(1)}{f.unit === 'meters' ? 'm' : f.unit} left</p>
                  <p className="text-[10px] text-orange-300">~{f.monthsOfStock === Infinity ? '∞' : f.monthsOfStock} mo remaining</p>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Monthly Revenue Chart */}
      {monthlySales.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-white mb-4 flex items-center gap-2">
            <Calendar className="w-4 h-4 text-lime-glow" />
            Monthly Sales
          </h3>
          <div className="space-y-2">
            {monthlySales.map(m => {
              const [y, mo] = m.key.split('-')
              const label = `${MONTHS[parseInt(mo) - 1]} ${y.slice(2)}`
              return (
                <div key={m.key} className="flex items-center gap-3">
                  <span className="text-[10px] text-gray-400 w-12 text-right font-mono">{label}</span>
                  <div className="flex-1 flex items-center gap-2">
                    <div className="flex-1 bg-gray-800 rounded-full h-6 overflow-hidden relative">
                      <div
                        className="h-full bg-gradient-to-r from-emerald-600 to-lime-glow rounded-full transition-all"
                        style={{ width: `${(m.revenue / maxRevenue) * 100}%` }}
                      />
                      <span className="absolute inset-0 flex items-center justify-center text-[10px] font-bold text-white drop-shadow">
                        ₹{(m.revenue / 1000).toFixed(1)}k
                      </span>
                    </div>
                    <span className="text-[10px] text-gray-400 w-10 text-right">{m.orders} ord</span>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Top Selling Outfits */}
      {topOutfits.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-white mb-4 flex items-center gap-2">
            <Package className="w-4 h-4 text-lime-glow" />
            Top Selling Outfits
          </h3>
          <div className="space-y-2">
            {topOutfits.map((o, idx) => {
              const inv = inventoryItems.find(i => i.id === o.id || i.name === o.name)
              return (
                <div key={o.id} className="flex items-center gap-3 bg-gray-800/60 rounded-xl p-2.5">
                  <span className="text-xs font-bold text-gray-500 w-5 text-center">#{idx + 1}</span>
                  {inv?.imageUrl ? (
                    <img loading="lazy" src={inv.imageUrl} className="w-9 h-9 rounded-lg object-cover flex-shrink-0" alt={inv.name} />
                  ) : (
                    <div className="w-9 h-9 rounded-lg bg-gray-700 flex items-center justify-center text-xs text-gray-400 flex-shrink-0">👗</div>
                  )}
                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-white truncate">{o.name}</p>
                    <p className="text-[10px] text-gray-400">₹{(o.revenue / 1000).toFixed(1)}k revenue</p>
                  </div>
                  <div className="text-right flex-shrink-0">
                    <p className="text-sm font-bold text-lime-glow">{o.count}</p>
                    <p className="text-[9px] text-gray-500">sold</p>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Fabric Stock Forecast */}
      {fabricAnalysis.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-white mb-1">🧵 Fabric Reorder Forecast</h3>
          <p className="text-[10px] text-gray-400 mb-4">Based on sales velocity — when to reorder each fabric</p>
          <div className="space-y-3">
            {fabricAnalysis.map(f => {
              const urgency = f.monthsOfStock <= 1 ? 'bg-red-500' : f.monthsOfStock <= 2 ? 'bg-orange-500' : f.monthsOfStock <= 4 ? 'bg-yellow-500' : 'bg-emerald-500'
              const urgencyText = f.monthsOfStock <= 1 ? 'Order Now!' : f.monthsOfStock <= 2 ? 'Order Soon' : f.monthsOfStock <= 4 ? 'Monitor' : 'Healthy'
              return (
                <div key={f.id} className="bg-gray-800/60 rounded-xl p-3">
                  <div className="flex items-center gap-3 mb-2">
                    {f.imageUrl && <img loading="lazy" src={f.imageUrl} className="w-10 h-10 rounded-lg object-cover flex-shrink-0" alt={f.name} />}
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2">
                        <p className="text-sm font-bold text-white truncate">{f.name}</p>
                        <span className={`${urgency} text-white text-[9px] font-bold px-2 py-0.5 rounded-full flex-shrink-0`}>{urgencyText}</span>
                      </div>
                      {f.vendorName && <p className="text-[9px] text-gray-400">📦 {f.vendorName}</p>}
                    </div>
                    <div className="flex items-center gap-1 flex-shrink-0">
                      {f.velocityTrend > 10 ? (
                        <ArrowUp className="w-3 h-3 text-green-400" />
                      ) : f.velocityTrend < -10 ? (
                        <ArrowDown className="w-3 h-3 text-red-400" />
                      ) : null}
                      {f.velocityTrend !== 0 && (
                        <span className={`text-[10px] font-bold ${f.velocityTrend > 0 ? 'text-green-400' : 'text-red-400'}`}>
                          {f.velocityTrend > 0 ? '+' : ''}{f.velocityTrend}%
                        </span>
                      )}
                    </div>
                  </div>
                  <div className="grid grid-cols-4 gap-2 text-center">
                    <div>
                      <p className="text-[9px] text-gray-500 uppercase">Stock</p>
                      <p className="text-xs font-bold text-white">{f.currentStock.toFixed(1)}m</p>
                    </div>
                    <div>
                      <p className="text-[9px] text-gray-500 uppercase">Use/Mo</p>
                      <p className="text-xs font-bold text-white">{f.avgMonthlyFabricUsed}m</p>
                    </div>
                    <div>
                      <p className="text-[9px] text-gray-500 uppercase">Lasts</p>
                      <p className={`text-xs font-bold ${f.monthsOfStock <= 2 ? 'text-red-400' : 'text-white'}`}>
                        {f.monthsOfStock === Infinity ? '∞' : `${f.monthsOfStock}mo`}
                      </p>
                    </div>
                    <div>
                      <p className="text-[9px] text-gray-500 uppercase">Reorder At</p>
                      <p className="text-xs font-bold text-amber-400">{f.reorderPoint}m</p>
                    </div>
                  </div>
                </div>
              )
            })}
          </div>
        </div>
      )}

      {/* Production Timing Stats */}
      {productionTimings.length > 0 && (
        <div className="bg-gray-900 border border-gray-800 p-5 rounded-2xl">
          <h3 className="text-sm font-bold text-white mb-4">⏱️ Production Timing</h3>
          <div className="grid grid-cols-3 gap-3 mb-4">
            <div className="bg-gray-800 p-3 rounded-xl text-center">
              <p className="text-2xl font-bold text-lime-glow">{avgProductionDays}</p>
              <p className="text-[9px] text-gray-400 uppercase mt-1">Avg Days</p>
            </div>
            <div className="bg-gray-800 p-3 rounded-xl text-center">
              <p className="text-2xl font-bold text-green-400">
                {Math.min(...productionTimings.map(t => t.daysTaken))}
              </p>
              <p className="text-[9px] text-gray-400 uppercase mt-1">Fastest</p>
            </div>
            <div className="bg-gray-800 p-3 rounded-xl text-center">
              <p className="text-2xl font-bold text-red-400">
                {Math.max(...productionTimings.map(t => t.daysTaken))}
              </p>
              <p className="text-[9px] text-gray-400 uppercase mt-1">Slowest</p>
            </div>
          </div>
          <div className="space-y-1.5">
            {productionTimings.slice(-5).reverse().map((t, idx) => (
              <div key={idx} className="flex items-center justify-between bg-gray-800/60 rounded-lg p-2 text-xs">
                <span className="text-white font-semibold truncate flex-1">{t.outfitName}</span>
                <span className="text-gray-400 mx-2">{t.totalPieces} pcs</span>
                <span className={`font-bold ${t.daysTaken <= avgProductionDays ? 'text-green-400' : 'text-orange-400'}`}>
                  {t.daysTaken}d
                </span>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* Empty state */}
      {filteredOrders.length === 0 && (
        <div className="text-center py-16">
          <TrendingUp className="w-16 h-16 mx-auto mb-4 text-gray-600" />
          <p className="text-gray-400 font-semibold">No sales data available</p>
          <p className="text-xs text-gray-600 mt-2">Complete some orders to see trends &amp; forecasts</p>
        </div>
      )}
    </div>
  )
}
