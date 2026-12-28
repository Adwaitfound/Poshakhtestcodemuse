/* eslint-disable @typescript-eslint/no-unused-vars */
'use client'

import React, { useMemo, useState } from 'react'
import {
  TrendingUp, TrendingDown, DollarSign, Package, Users,
  Calendar, Crown, Lightbulb, Target, AlertTriangle, ArrowRight
} from 'lucide-react'

// ── Types ────────────────────────────────────────────────
interface Order {
  id?: string
  status?: string
  orderDate?: string | { toDate?: () => Date; seconds?: number }
  createdAt?: string | { toDate?: () => Date; seconds?: number }
  updatedAt?: string | { toDate?: () => Date; seconds?: number }
  finalSellingPrice?: string | number
  orderTotal?: string | number
  discount?: string | number
  fabricCost?: string | number
  stitchingCost?: string | number
  shippingCost?: string | number
  deliveryCost?: string | number
  acquisitionCost?: string | number
  codCharge?: string | number
  otherExpenses?: string | number
  paymentMethod?: string
  paymentMode?: string
  codRemittanceDate?: string | { toDate?: () => Date; seconds?: number }
  customerName?: string
  outfitName?: string
  productName?: string
  fabricName?: string
  outfitId?: string
  type?: string
  orderNumber?: string | number
}

interface InventoryItem {
  id?: string
  name?: string
  type?: string
  imageUrl?: string
  currentLength?: string | number
  unit?: string
  costPerMeter?: string | number
  sellingPrice?: string | number
  stockBreakdown?: Record<string, string | number>
}

interface CostSuggestion {
  priority: 'high' | 'medium' | 'low'
  category: string
  title: string
  detail: string
  saving: number
  icon: string
}

interface CostCategory {
  name: string
  amount: number
  key: string
  pctOfRevenue: number
  pctOfCost: number
}

interface DailyDataPoint {
  day: number
  revenue: number
  orders: number
  isActual: boolean
  isPredicted: boolean
  predicted?: boolean
}

interface PredictedMonth {
  month: string
  monthFull: string
  revenue: number
  costs: number
  profit: number
  margin: number
  orders: number
  bestCase: number
  worstCase: number
  isPrediction: boolean
  isCurrentMonth: boolean
  actualEarned: number
}

interface MonthlyDataPoint {
  month: string
  monthFull: string
  revenue: number
  costs: number
  profit: number
  orderCount: number
  date: Date
}

interface CustomerRevenueItem {
  name: string
  revenue: number
  orderCount: number
  avgOrderValue: number
  percentage: number
}

interface TopProductItem {
  name: string
  revenue: number
}

interface TopMarginProduct {
  name: string
  marginValue: number
  marginPct: number
}

interface Metrics {
  totalRevenue: number
  monthlyRevenue: number
  avgOrderValue: number
  fabricRevenue: number
  outfitRevenue: number
  grossProfit: number
  profitMargin: number
  codPending: number
  prepaidRevenue: number
  codRevenue: number
  totalInventoryValue: number
  retailInventoryValue: number
  lowStockValue: number
  unsoldSkus: number
  fabricCosts: number
  stitchingCosts: number
  logisticsCosts: number
  discountGiven: number
  codCharges: number
  acquisitionCosts: number
  otherCosts: number
  totalCosts: number
  uniqueCustomers: number
  totalCustomers: number
  avgCustomerValue: number
  topCustomers: [string, number][]
  topProducts: TopProductItem[]
  topMarginProducts: TopMarginProduct[]
  monthlyData: MonthlyDataPoint[]
  growthRate: number
  customerRevenueData: CustomerRevenueItem[]
  predictedMonths: PredictedMonth[]
  totalPredictedRevenue3Mo: number
  totalPredictedProfit3Mo: number
  totalPredictedOrders3Mo: number
  avgPredictedMargin3Mo: number
  avgMonthlyGrowthPct: number
  trendDirection: 'growing' | 'declining' | 'stable'
  confidencePct: number
  bestCase3Mo: number
  worstCase3Mo: number
  dataMonthCount: number
  costSuggestions: CostSuggestion[]
  costCategories: CostCategory[]
  totalPossibleSavings: number
  improvedMargin: number
  lowMarginProducts: { name: string; margin: number; revenue: number; cost: number }[]
  dailyPrediction: DailyDataPoint[]
  predictedMonthTotal: number
  avgDailyRevenue: number
  dailyTrend: 'growing' | 'declining' | 'stable'
  dailyConfidencePct: number
  daysInMonth: number
  today: number
  remainingDays: number
  currentMonthName: string
  predictedDailyAmounts: { day: number; revenue: number }[]
  predictedRemainingTotal: number
}

interface FinancialInsightsProps {
  inventoryItems?: InventoryItem[]
  allOrders?: Order[]
}

// ── Component ────────────────────────────────────────────
export default function FinancialInsights({ inventoryItems = [], allOrders = [] }: FinancialInsightsProps) {
  const cleanNumber = (val: string | number | undefined | null): number => {
    if (typeof val === 'number') return val
    if (!val) return 0
    const s = String(val).replace(/[^0-9.-]/g, '')
    return parseFloat(s) || 0
  }

  const metrics = useMemo((): Metrics => {
    const now = new Date()
    const currentMonth = now.getMonth()
    const currentYear = now.getFullYear()

    type TsInput = Order['createdAt'] | Order['orderDate']
    const parseDate = (value: TsInput): Date | null => {
      if (!value) return null
      if (typeof value === 'object' && 'toDate' in value && value.toDate) return value.toDate()
      if (typeof value === 'object' && 'seconds' in value && value.seconds) return new Date(value.seconds * 1000)
      const parsed = new Date(value as string)
      return Number.isNaN(parsed.getTime()) ? null : parsed
    }

    const getOrderDate = (order: Order): Date => {
      return parseDate(order.orderDate) || parseDate(order.createdAt) || parseDate(order.updatedAt) || new Date()
    }

    const getPaymentMethod = (order: Order): string => (order.paymentMethod || order.paymentMode || 'Prepaid')

    const getCodRemittanceDate = (order: Order): Date => {
      const explicitDate = parseDate(order.codRemittanceDate)
      if (explicitDate) return explicitDate
      const base = getOrderDate(order)
      const expected = new Date(base)
      expected.setDate(expected.getDate() + 4)
      return expected
    }

    const completedOrders = allOrders.filter(o => o.status !== 'Cancelled')

    const totalRevenue = completedOrders.reduce((sum, o) => {
      const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
      const discount = cleanNumber(o.discount) || 0
      return sum + (baseRevenue - discount)
    }, 0)

    const monthlyRevenue = completedOrders
      .filter(o => {
        const orderDate = getOrderDate(o)
        return orderDate.getMonth() === currentMonth && orderDate.getFullYear() === currentYear
      })
      .reduce((sum, o) => {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        const discount = cleanNumber(o.discount) || 0
        return sum + (baseRevenue - discount)
      }, 0)

    const avgOrderValue = completedOrders.length > 0 ? totalRevenue / completedOrders.length : 0

    const fabricRevenue = completedOrders
      .filter(o => o.type === 'fabric')
      .reduce((sum, o) => {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        return sum + (baseRevenue - (cleanNumber(o.discount) || 0))
      }, 0)

    const outfitRevenue = completedOrders
      .filter(o => o.type === 'outfit' || o.outfitName)
      .reduce((sum, o) => {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        return sum + (baseRevenue - (cleanNumber(o.discount) || 0))
      }, 0)

    const totalCosts = completedOrders.reduce((sum, o) => {
      const fabric = cleanNumber(o.fabricCost) || 0
      const stitch = cleanNumber(o.stitchingCost) || 0
      const qty = parseInt(String(o.quantity || 1)) || 1
      const prodPerPiece = cleanNumber(o.productionCostPerPiece) || 0
      // Online-sync orders (Shopify/Amazon) store only productionCostPerPiece;
      // fold that in when the split costs are absent so the margin isn't inflated.
      const production = (fabric === 0 && stitch === 0 && prodPerPiece > 0)
        ? prodPerPiece * qty
        : 0
      return sum +
        fabric +
        stitch +
        production +
        (cleanNumber(o.shippingCost) || 0) +
        (cleanNumber(o.deliveryCost) || 0) +
        (cleanNumber(o.acquisitionCost) || 0) +
        (cleanNumber(o.codCharge) || 0) +
        (cleanNumber(o.otherExpenses) || 0)
    }, 0)

    const grossProfit = totalRevenue - totalCosts
    const profitMargin = totalRevenue > 0 ? (grossProfit / totalRevenue) * 100 : 0

    const codOrders = completedOrders.filter(o => getPaymentMethod(o) === 'COD')
    const sevenDaysAgo = new Date(now)
    sevenDaysAgo.setDate(sevenDaysAgo.getDate() - 7)

    const codPending = codOrders
      .filter(o => {
        const isShipped = o.status === 'Order Shipped (Completed)'
        if (!isShipped) return false
        const orderDate = getOrderDate(o)
        if (orderDate < sevenDaysAgo) return false
        return getCodRemittanceDate(o) > now
      })
      .reduce((sum, o) => {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        return sum + (baseRevenue - (cleanNumber(o.discount) || 0))
      }, 0)

    const prepaidRevenue = completedOrders
      .filter(o => getPaymentMethod(o) === 'Prepaid')
      .reduce((sum, o) => {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        return sum + (baseRevenue - (cleanNumber(o.discount) || 0))
      }, 0)

    const codRevenue = codOrders
      .filter(o => {
        const isShipped = o.status === 'Order Shipped (Completed)'
        if (!isShipped) return false
        const orderDate = getOrderDate(o)
        if (orderDate < sevenDaysAgo) return true
        return getCodRemittanceDate(o) <= now
      })
      .reduce((sum, o) => {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        return sum + (baseRevenue - (cleanNumber(o.discount) || 0))
      }, 0)

    const totalInventoryValue = inventoryItems.reduce((sum, item) => {
      if (item.type === 'fabric') {
        const length = parseFloat(String(item.currentLength)) || 0
        return sum + length * (cleanNumber(item.costPerMeter) || 0)
      }
      const stock = Object.values(item.stockBreakdown || {}).reduce((s: number, v) => s + (parseFloat(String(v)) || 0), 0)
      return sum + stock * (cleanNumber(item.costPerMeter) || 0)
    }, 0)

    const retailInventoryValue = inventoryItems.reduce((sum, item) => {
      if (item.type === 'fabric') {
        const length = parseFloat(String(item.currentLength)) || 0
        const price = cleanNumber(item.sellingPrice) || cleanNumber(item.costPerMeter) || 0
        return sum + length * price
      }
      const stock = Object.values(item.stockBreakdown || {}).reduce((s: number, v) => s + (parseFloat(String(v)) || 0), 0)
      return sum + stock * (cleanNumber(item.sellingPrice) || 0)
    }, 0)

    const lowStockValue = inventoryItems.reduce((sum, item) => {
      if (item.type === 'fabric') {
        const length = parseFloat(String(item.currentLength)) || 0
        if (length <= 10) return sum + length * (cleanNumber(item.costPerMeter) || 0)
        return sum
      }
      const stock = Object.values(item.stockBreakdown || {}).reduce((s: number, v) => s + (parseFloat(String(v)) || 0), 0)
      if (stock <= 2) return sum + stock * (cleanNumber(item.costPerMeter) || 0)
      return sum
    }, 0)

    const soldNameSet = new Set(
      completedOrders.map(o => (o.outfitName || o.productName || o.fabricName || '').toLowerCase())
    )
    const unsoldSkus = inventoryItems.filter(i => i.name && !soldNameSet.has(i.name.toLowerCase())).length

    const fabricCosts = completedOrders.reduce((sum, o) => sum + (cleanNumber(o.fabricCost) || 0), 0)
    const stitchingCosts = completedOrders.reduce((sum, o) => sum + (cleanNumber(o.stitchingCost) || 0), 0)
    const shippingCosts = completedOrders.reduce((sum, o) => sum + (cleanNumber(o.shippingCost) || 0), 0)
    const deliveryCosts = completedOrders.reduce((sum, o) => sum + (cleanNumber(o.deliveryCost) || 0), 0)
    const acquisitionCosts = completedOrders.reduce((sum, o) => sum + (cleanNumber(o.acquisitionCost) || 0), 0)
    const codCharges = completedOrders.reduce((sum, o) => sum + (cleanNumber(o.codCharge) || 0), 0)
    const otherCosts = completedOrders.reduce((sum, o) => sum + (cleanNumber(o.otherExpenses) || 0), 0)
    const discountGiven = completedOrders.reduce((sum, o) => sum + (cleanNumber(o.discount) || 0), 0)
    const logisticsCosts = shippingCosts + deliveryCosts

    const uniqueCustomers = new Set(
      completedOrders.map(o => o.customerName?.toLowerCase().trim()).filter(Boolean)
    )
    const avgCustomerValue = uniqueCustomers.size > 0 ? totalRevenue / uniqueCustomers.size : 0

    const customerSpending: Record<string, number> = {}
    completedOrders.forEach(o => {
      if (o.customerName) {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        const revenue = baseRevenue - (cleanNumber(o.discount) || 0)
        customerSpending[o.customerName] = (customerSpending[o.customerName] || 0) + revenue
      }
    })
    const topCustomers = Object.entries(customerSpending)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 10) as [string, number][]

    const productAggregates: Record<string, { revenue: number; cost: number }> = {}
    completedOrders.forEach(o => {
      const name = o.outfitName || o.productName || o.fabricName || 'Unknown'
      const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
      const revenue = baseRevenue - (cleanNumber(o.discount) || 0)
      const cost =
        (cleanNumber(o.fabricCost) || 0) +
        (cleanNumber(o.stitchingCost) || 0) +
        (cleanNumber(o.shippingCost) || 0) +
        (cleanNumber(o.deliveryCost) || 0) +
        (cleanNumber(o.acquisitionCost) || 0) +
        (cleanNumber(o.codCharge) || 0) +
        (cleanNumber(o.otherExpenses) || 0)
      if (!productAggregates[name]) productAggregates[name] = { revenue: 0, cost: 0 }
      productAggregates[name].revenue += revenue
      productAggregates[name].cost += cost
    })

    const topProducts: TopProductItem[] = Object.entries(productAggregates)
      .map(([name, agg]) => ({ name, revenue: agg.revenue }))
      .sort((a, b) => b.revenue - a.revenue)
      .slice(0, 10)

    const topMarginProducts: TopMarginProduct[] = Object.entries(productAggregates)
      .map(([name, agg]) => {
        const marginValue = agg.revenue - agg.cost
        const marginPct = agg.revenue > 0 ? (marginValue / agg.revenue) * 100 : 0
        return { name, marginValue, marginPct }
      })
      .sort((a, b) => b.marginValue - a.marginValue)
      .slice(0, 5)

    const monthlyData: MonthlyDataPoint[] = []
    for (let i = 11; i >= 0; i--) {
      const date = new Date(currentYear, currentMonth - i, 1)
      const monthOrders = completedOrders.filter(o => {
        const orderDate = getOrderDate(o)
        return orderDate.getMonth() === date.getMonth() && orderDate.getFullYear() === date.getFullYear()
      })
      const monthRevenue = monthOrders.reduce((sum, o) => {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        return sum + (baseRevenue - (cleanNumber(o.discount) || 0))
      }, 0)
      const monthCosts = monthOrders.reduce((sum, o) =>
        sum +
        (cleanNumber(o.fabricCost) || 0) +
        (cleanNumber(o.stitchingCost) || 0) +
        (cleanNumber(o.shippingCost) || 0) +
        (cleanNumber(o.deliveryCost) || 0) +
        (cleanNumber(o.acquisitionCost) || 0) +
        (cleanNumber(o.codCharge) || 0) +
        (cleanNumber(o.otherExpenses) || 0)
      , 0)
      monthlyData.push({
        month: date.toLocaleDateString('en-US', { month: 'short' }),
        monthFull: date.toLocaleDateString('en-US', { month: 'short', year: '2-digit' }),
        revenue: monthRevenue,
        costs: monthCosts,
        profit: monthRevenue - monthCosts,
        orderCount: monthOrders.length,
        date
      })
    }
    const chartData = monthlyData.slice(-6)
    const lastMonthRevenue = chartData[4]?.revenue || 0
    const currentMonthRevenue = chartData[5]?.revenue || 0
    const growthRate = lastMonthRevenue > 0 ? ((currentMonthRevenue - lastMonthRevenue) / lastMonthRevenue) * 100 : 0

    // Revenue prediction (linear regression)
    const monthsWithData = monthlyData.filter(m => m.revenue > 0)
    const predictedMonths: PredictedMonth[] = []
    let avgMonthlyGrowthPct = 0
    let trendDirection: 'growing' | 'declining' | 'stable' = 'stable'
    let confidencePct = 0
    let bestCase3Mo = 0
    let worstCase3Mo = 0

    if (monthsWithData.length >= 2) {
      const n = monthsWithData.length
      const xs = monthsWithData.map((_, i) => i)
      const ys = monthsWithData.map(m => m.revenue)
      const sumX = xs.reduce((a: number, b) => a + b, 0)
      const sumY = ys.reduce((a: number, b) => a + b, 0)
      const sumXY = xs.reduce((a: number, x, i) => a + x * ys[i], 0)
      const sumX2 = xs.reduce((a: number, x) => a + x * x, 0)
      const slope = (n * sumXY - sumX * sumY) / (n * sumX2 - sumX * sumX)
      const intercept = (sumY - slope * sumX) / n

      const costYs = monthsWithData.map(m => m.costs)
      const costSumY = costYs.reduce((a: number, b) => a + b, 0)
      const costSumXY = xs.reduce((a: number, x, i) => a + x * costYs[i], 0)
      const costSlope = (n * costSumXY - sumX * costSumY) / (n * sumX2 - sumX * sumX)
      const costIntercept = (costSumY - costSlope * sumX) / n

      const orderYs = monthsWithData.map(m => m.orderCount)
      const orderSumY = orderYs.reduce((a: number, b) => a + b, 0)
      const orderSumXY = xs.reduce((a: number, x, i) => a + x * orderYs[i], 0)
      const orderSlope = (n * orderSumXY - sumX * orderSumY) / (n * sumX2 - sumX * sumX)
      const orderIntercept = (orderSumY - orderSlope * sumX) / n

      const residuals = ys.map((y, i) => y - (intercept + slope * i))
      const residualStdDev = Math.sqrt(residuals.reduce((s: number, r) => s + r * r, 0) / Math.max(n - 2, 1))

      const yMean = sumY / n
      const ssTot = ys.reduce((s: number, y) => s + (y - yMean) ** 2, 0)
      const ssRes = residuals.reduce((s: number, r) => s + r * r, 0)
      const rSquared = ssTot > 0 ? 1 - (ssRes / ssTot) : 0
      confidencePct = Math.max(0, Math.min(100, Math.round(rSquared * 100)))

      for (let i = 0; i < 3; i++) {
        const futureDate = new Date(currentYear, currentMonth + i, 1)
        const futureX = i === 0 ? n - 1 : n - 1 + i
        const predictedRev = Math.max(0, intercept + slope * futureX)
        const predictedCost = Math.max(0, costIntercept + costSlope * futureX)
        const predictedOrders = Math.max(0, Math.round(orderIntercept + orderSlope * futureX))
        const predictedProfit = predictedRev - predictedCost
        const predictedMargin = predictedRev > 0 ? (predictedProfit / predictedRev) * 100 : 0
        const uncertaintyMultiplier = 1 + (i * 0.3)
        const bestRev = Math.max(0, predictedRev + residualStdDev * uncertaintyMultiplier)
        const worstRev = Math.max(0, predictedRev - residualStdDev * uncertaintyMultiplier)

        const isCurrentMonth = i === 0
        const predictedRemaining = isCurrentMonth ? Math.max(0, predictedRev - monthlyRevenue) : 0
        const finalRevenue = isCurrentMonth ? monthlyRevenue + predictedRemaining : predictedRev

        predictedMonths.push({
          month: futureDate.toLocaleDateString('en-US', { month: 'short' }),
          monthFull: futureDate.toLocaleDateString('en-US', { month: 'long', year: 'numeric' }),
          revenue: Math.round(finalRevenue),
          costs: Math.round(predictedCost),
          profit: Math.round(finalRevenue - predictedCost),
          margin: finalRevenue > 0 ? ((finalRevenue - predictedCost) / finalRevenue) * 100 : 0,
          orders: predictedOrders,
          bestCase: Math.round(isCurrentMonth ? Math.max(bestRev, monthlyRevenue) : bestRev),
          worstCase: Math.round(isCurrentMonth ? Math.max(worstRev, monthlyRevenue) : worstRev),
          isPrediction: true,
          isCurrentMonth,
          actualEarned: isCurrentMonth ? monthlyRevenue : 0
        })
      }

      bestCase3Mo = predictedMonths.reduce((s: number, m) => s + m.bestCase, 0)
      worstCase3Mo = predictedMonths.reduce((s: number, m) => s + m.worstCase, 0)

      const growths: number[] = []
      for (let i = 1; i < monthsWithData.length; i++) {
        if (monthsWithData[i - 1].revenue > 0) {
          growths.push(((monthsWithData[i].revenue - monthsWithData[i - 1].revenue) / monthsWithData[i - 1].revenue) * 100)
        }
      }
      avgMonthlyGrowthPct = growths.length > 0 ? growths.reduce((a: number, b) => a + b, 0) / growths.length : 0
      if (slope > 0 && avgMonthlyGrowthPct > 5) trendDirection = 'growing'
      else if (slope < 0 && avgMonthlyGrowthPct < -5) trendDirection = 'declining'
      else trendDirection = 'stable'
    }

    const totalPredictedRevenue3Mo = predictedMonths.reduce((a: number, b) => a + b.revenue, 0)
    const totalPredictedProfit3Mo = predictedMonths.reduce((s: number, m) => s + (m.profit || 0), 0)
    const totalPredictedOrders3Mo = predictedMonths.reduce((s: number, m) => s + (m.orders || 0), 0)
    const avgPredictedMargin3Mo = predictedMonths.length > 0
      ? predictedMonths.reduce((s: number, m) => s + (m.margin || 0), 0) / predictedMonths.length : 0
    const dataMonthCount = monthsWithData.length

    // Cost reduction suggestions
    const fmtCurr = (amount: number): string => {
      if (!amount || isNaN(amount)) return '₹0k'
      return `₹${(amount / 1000).toFixed(1)}k`
    }
    const costSuggestions: CostSuggestion[] = []
    const totalCostForSuggestions = fabricCosts + stitchingCosts + logisticsCosts + codCharges + acquisitionCosts + otherCosts + discountGiven

    const costCategoriesRaw: CostCategory[] = [
      { name: 'Fabric', amount: fabricCosts, key: 'fabric', pctOfRevenue: 0, pctOfCost: 0 },
      { name: 'Stitching', amount: stitchingCosts, key: 'stitching', pctOfRevenue: 0, pctOfCost: 0 },
      { name: 'Logistics (Ship+Delivery)', amount: logisticsCosts, key: 'logistics', pctOfRevenue: 0, pctOfCost: 0 },
      { name: 'COD Charges', amount: codCharges, key: 'cod', pctOfRevenue: 0, pctOfCost: 0 },
      { name: 'Acquisition/Marketing', amount: acquisitionCosts, key: 'acquisition', pctOfRevenue: 0, pctOfCost: 0 },
      { name: 'Other Expenses', amount: otherCosts, key: 'other', pctOfRevenue: 0, pctOfCost: 0 },
      { name: 'Discounts Given', amount: discountGiven, key: 'discount', pctOfRevenue: 0, pctOfCost: 0 },
    ].map(c => ({
      ...c,
      pctOfRevenue: totalRevenue > 0 ? (c.amount / totalRevenue) * 100 : 0,
      pctOfCost: totalCostForSuggestions > 0 ? (c.amount / totalCostForSuggestions) * 100 : 0
    })).sort((a, b) => b.amount - a.amount)

    if (fabricCosts > 0 && totalRevenue > 0) {
      const fabricPct = (fabricCosts / totalRevenue) * 100
      if (fabricPct > 20) {
        costSuggestions.push({ priority: 'high', category: 'Fabric', title: 'Fabric costs are high', detail: `Fabric is ${fabricPct.toFixed(1)}% of revenue. Negotiate bulk rates with vendors or source cheaper alternatives for low-margin outfits.`, saving: Math.round(fabricCosts * 0.1), icon: '🧵' })
      }
    }
    if (stitchingCosts > 0 && totalRevenue > 0) {
      const stitchPct = (stitchingCosts / totalRevenue) * 100
      if (stitchPct > 15) {
        costSuggestions.push({ priority: 'high', category: 'Stitching', title: 'Stitching costs eating into margins', detail: `Stitching is ${stitchPct.toFixed(1)}% of revenue. Consider batch production or negotiate volume pricing with tailors.`, saving: Math.round(stitchingCosts * 0.15), icon: '✂️' })
      }
    }
    if (logisticsCosts > 0 && totalRevenue > 0) {
      const logPct = (logisticsCosts / totalRevenue) * 100
      if (logPct > 10) {
        costSuggestions.push({ priority: 'medium', category: 'Logistics', title: 'High shipping & delivery costs', detail: `Logistics is ${logPct.toFixed(1)}% of revenue. Consolidate shipments, negotiate courier rates, or set minimum order for free delivery.`, saving: Math.round(logisticsCosts * 0.2), icon: '📦' })
      }
    }
    if (codCharges > 0) {
      const codOrderCount = completedOrders.filter(o => getPaymentMethod(o) === 'COD').length
      const codPct = completedOrders.length > 0 ? (codOrderCount / completedOrders.length) * 100 : 0
      if (codPct > 30) {
        costSuggestions.push({ priority: 'medium', category: 'COD', title: `${codPct.toFixed(0)}% orders are COD`, detail: `High COD rate. Offer prepaid discounts (₹50-100 off) to shift customers to prepaid. Can save ₹${Math.round(codCharges * 0.3).toLocaleString('en-IN')}/year.`, saving: Math.round(codCharges * 0.3), icon: '💳' })
      }
    }
    if (acquisitionCosts > 0 && totalRevenue > 0) {
      const acqPct = (acquisitionCosts / totalRevenue) * 100
      if (acqPct > 10) {
        costSuggestions.push({ priority: 'medium', category: 'Acquisition', title: 'Customer acquisition costs are high', detail: `Acquisition is ${acqPct.toFixed(1)}% of revenue. Focus on repeat customers and referrals. Top customers spend ${fmtCurr(topCustomers[0]?.[1] || 0)} — nurture them with loyalty perks.`, saving: Math.round(acquisitionCosts * 0.2), icon: '📢' })
      }
    }
    if (discountGiven > 0 && totalRevenue > 0) {
      const discPct = (discountGiven / totalRevenue) * 100
      if (discPct > 5) {
        costSuggestions.push({ priority: 'low', category: 'Discounts', title: 'Heavy discounting hurting margins', detail: `Discounts are ${discPct.toFixed(1)}% of revenue. Limit flat discounts to slow-moving stock only. Use bundle deals instead.`, saving: Math.round(discountGiven * 0.3), icon: '🏷️' })
      }
    }

    const lowMarginProducts = Object.entries(productAggregates)
      .map(([name, agg]) => {
        const margin = agg.revenue > 0 ? ((agg.revenue - agg.cost) / agg.revenue) * 100 : 0
        return { name, margin, revenue: agg.revenue, cost: agg.cost }
      })
      .filter(p => p.margin < 15 && p.revenue > 0)
      .sort((a, b) => a.margin - b.margin)
      .slice(0, 3)

    if (lowMarginProducts.length > 0) {
      costSuggestions.push({ priority: 'high', category: 'Products', title: `${lowMarginProducts.length} products with <15% margin`, detail: `${lowMarginProducts.map(p => `${p.name} (${p.margin.toFixed(1)}%)`).join(', ')}. Raise prices or cut costs on these items.`, saving: Math.round(lowMarginProducts.reduce((s: number, p) => s + (p.revenue * 0.05), 0)), icon: '⚠️' })
    }
    if (profitMargin < 30 && totalRevenue > 0) {
      costSuggestions.push({ priority: 'high', category: 'Overall', title: `Profit margin is only ${profitMargin.toFixed(1)}%`, detail: `Target 35-45% margin for a healthy fashion business. Focus on cutting the biggest cost category first: ${costCategoriesRaw[0]?.name} (₹${((costCategoriesRaw[0]?.amount || 0) / 1000).toFixed(1)}k).`, saving: Math.round(totalRevenue * 0.05), icon: '📊' })
    }

    const totalPossibleSavings = costSuggestions.reduce((s: number, c) => s + (c.saving || 0), 0)
    const improvedMargin = totalRevenue > 0 ? ((grossProfit + totalPossibleSavings) / totalRevenue) * 100 : 0

    // Daily prediction for current month
    const daysInMonth = new Date(currentYear, currentMonth + 1, 0).getDate()
    const today = now.getDate()

    const dailyActual: DailyDataPoint[] = []
    for (let d = 1; d <= daysInMonth; d++) {
      const dayOrders = completedOrders.filter(o => {
        const orderDate = getOrderDate(o)
        return orderDate.getDate() === d && orderDate.getMonth() === currentMonth && orderDate.getFullYear() === currentYear
      })
      const dayRevenue = dayOrders.reduce((sum, o) => {
        const baseRevenue = cleanNumber(o.finalSellingPrice) || cleanNumber(o.orderTotal) || 0
        return sum + (baseRevenue - (cleanNumber(o.discount) || 0))
      }, 0)
      dailyActual.push({ day: d, revenue: dayRevenue, orders: dayOrders.length, isActual: d <= today, isPredicted: false })
    }

    const elapsedDays = dailyActual.filter(d => d.isActual)
    const daysWithRevenue = elapsedDays.filter(d => d.revenue > 0)
    let dailyPrediction: DailyDataPoint[] = []
    let predictedMonthTotal = monthlyRevenue
    let avgDailyRevenue = 0
    let dailyTrend: 'growing' | 'declining' | 'stable' = 'stable'
    let dailyR2 = 0

    if (elapsedDays.length >= 3 && daysWithRevenue.length >= 2) {
      const n_d = elapsedDays.length
      const xs_d = elapsedDays.map(d => d.day)
      const ys_d = elapsedDays.map(d => d.revenue)
      const sumX_d = xs_d.reduce((a: number, b) => a + b, 0)
      const sumY_d = ys_d.reduce((a: number, b) => a + b, 0)
      const sumXY_d = xs_d.reduce((a: number, x, i) => a + x * ys_d[i], 0)
      const sumX2_d = xs_d.reduce((a: number, x) => a + x * x, 0)
      const denom_d = (n_d * sumX2_d - sumX_d * sumX_d)
      const slope_d = denom_d !== 0 ? (n_d * sumXY_d - sumX_d * sumY_d) / denom_d : 0
      const intercept_d = (sumY_d - slope_d * sumX_d) / n_d

      const yMean_d = sumY_d / n_d
      const ssTot_d = ys_d.reduce((s: number, y) => s + (y - yMean_d) ** 2, 0)
      const ssRes_d = elapsedDays.reduce((s: number, d) => {
        const pred = intercept_d + slope_d * d.day
        return s + (d.revenue - pred) ** 2
      }, 0)
      dailyR2 = ssTot_d > 0 ? Math.max(0, Math.min(100, Math.round((1 - ssRes_d / ssTot_d) * 100))) : 0
      avgDailyRevenue = monthlyRevenue / n_d
      if (slope_d > avgDailyRevenue * 0.03) dailyTrend = 'growing'
      else if (slope_d < -avgDailyRevenue * 0.03) dailyTrend = 'declining'

      let predictedSum = 0
      dailyPrediction = dailyActual.map(d => {
        if (d.isActual) return { ...d, predicted: false }
        const predictedRev = Math.max(0, intercept_d + slope_d * d.day)
        predictedSum += predictedRev
        return { ...d, revenue: Math.round(predictedRev), predicted: true, isPredicted: true }
      })
      predictedMonthTotal = monthlyRevenue + predictedSum
    } else if (daysWithRevenue.length >= 1) {
      avgDailyRevenue = monthlyRevenue / Math.max(elapsedDays.length, 1)
      let predictedSum = 0
      dailyPrediction = dailyActual.map(d => {
        if (d.isActual) return { ...d, predicted: false }
        predictedSum += avgDailyRevenue
        return { ...d, revenue: Math.round(avgDailyRevenue), predicted: true, isPredicted: true }
      })
      predictedMonthTotal = monthlyRevenue + predictedSum
    } else {
      const lastMonthData = monthlyData.length >= 2 ? monthlyData[monthlyData.length - 2] : null
      if (lastMonthData && lastMonthData.revenue > 0) {
        const lastMonthDays = new Date(lastMonthData.date.getFullYear(), lastMonthData.date.getMonth() + 1, 0).getDate()
        avgDailyRevenue = lastMonthData.revenue / lastMonthDays
      }
      dailyPrediction = dailyActual.map(d => {
        if (d.isActual) return { ...d, predicted: false }
        return { ...d, revenue: Math.round(avgDailyRevenue), predicted: true, isPredicted: true }
      })
      predictedMonthTotal = monthlyRevenue + avgDailyRevenue * (daysInMonth - today)
    }

    const remainingDays = daysInMonth - today
    const monthName = now.toLocaleDateString('en-US', { month: 'long', year: 'numeric' })
    const predictedDailyAmounts = dailyPrediction.filter(d => d.isPredicted).map(d => ({ day: d.day, revenue: d.revenue }))
    const predictedRemainingTotal = predictedDailyAmounts.reduce((s: number, d) => s + d.revenue, 0)

    const customerRevenueData: CustomerRevenueItem[] = Object.entries(customerSpending)
      .sort((a, b) => b[1] - a[1])
      .map(([name, revenue]) => {
        const orders = completedOrders.filter(o => o.customerName === name)
        return { name, revenue, orderCount: orders.length, avgOrderValue: orders.length > 0 ? revenue / orders.length : 0, percentage: 0 }
      })
    const totalCustomerRevenue = customerRevenueData.reduce((sum: number, c) => sum + c.revenue, 0)
    const customerRevenuePercentages = customerRevenueData.map(c => ({
      ...c,
      percentage: totalCustomerRevenue > 0 ? (c.revenue / totalCustomerRevenue) * 100 : 0
    }))

    return {
      totalRevenue, monthlyRevenue, avgOrderValue, fabricRevenue, outfitRevenue,
      grossProfit, profitMargin, codPending, prepaidRevenue, codRevenue,
      totalInventoryValue, retailInventoryValue, lowStockValue, unsoldSkus,
      fabricCosts, stitchingCosts, logisticsCosts, discountGiven, codCharges,
      acquisitionCosts, otherCosts, totalCosts,
      uniqueCustomers: uniqueCustomers.size,
      totalCustomers: uniqueCustomers.size,
      avgCustomerValue, topCustomers, topProducts, topMarginProducts,
      monthlyData: chartData, growthRate,
      customerRevenueData: customerRevenuePercentages,
      predictedMonths, totalPredictedRevenue3Mo, totalPredictedProfit3Mo,
      totalPredictedOrders3Mo, avgPredictedMargin3Mo, avgMonthlyGrowthPct,
      trendDirection, confidencePct, bestCase3Mo, worstCase3Mo, dataMonthCount,
      costSuggestions, costCategories: costCategoriesRaw, totalPossibleSavings, improvedMargin, lowMarginProducts,
      dailyPrediction, predictedMonthTotal, avgDailyRevenue, dailyTrend,
      dailyConfidencePct: dailyR2, daysInMonth, today, remainingDays,
      currentMonthName: monthName, predictedDailyAmounts, predictedRemainingTotal
    }
  }, [inventoryItems, allOrders])

  const formatCurrency = (amount: number | undefined): string => {
    if (!amount || isNaN(amount)) return '₹0k'
    return `₹${(amount / 1000).toFixed(1)}k`
  }
  const formatCurrencyFull = (amount: number | undefined): string => {
    if (!amount || isNaN(amount)) return '₹0'
    return `₹${amount.toLocaleString('en-IN')}`
  }

  const [showAllCustomers, setShowAllCustomers] = useState(false)

  return (
    <div className="space-y-6 fade-in pb-20">
      <div className="flex justify-between items-center mb-4 flex-wrap gap-3">
        <h2 className="text-2xl font-bold text-lime-glow">Financial Insights</h2>
      </div>

      {/* Key Metrics Overview */}
      <div className="grid grid-cols-2 gap-3">
        <div className="bg-emerald-pine p-4 rounded-2xl shadow-card text-lime-glow border-2 border-lime-glow/60">
          <div className="flex items-center gap-2 mb-2">
            <DollarSign className="w-5 h-5 text-lime-glow" />
            <p className="text-xs opacity-90">Total Revenue</p>
          </div>
          <p className="text-2xl font-bold">{formatCurrency(metrics.totalRevenue)}</p>
          <p className="text-xs opacity-80 mt-1">All time</p>
        </div>
        <div className="bg-green-tea p-4 rounded-2xl shadow-card text-emerald-pine border-2 border-lime-glow">
          <div className="flex items-center gap-2 mb-2">
            <Calendar className="w-5 h-5 text-emerald-pine" />
            <p className="text-xs font-semibold">This Month</p>
          </div>
          <p className="text-2xl font-bold">{formatCurrency(metrics.monthlyRevenue)}</p>
          <div className="flex items-center gap-1 mt-1 text-emerald-pine/80">
            {metrics.growthRate >= 0 ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
            <p className="text-xs">{Math.abs(metrics.growthRate).toFixed(1)}% vs last month</p>
          </div>
        </div>
        <div className="bg-green-tea p-4 rounded-2xl shadow-card text-emerald-pine border-2 border-lime-glow">
          <div className="flex items-center gap-2 mb-2">
            <TrendingUp className="w-5 h-5 text-emerald-pine" />
            <p className="text-xs font-semibold">Gross Profit</p>
          </div>
          <p className="text-2xl font-bold">{formatCurrency(metrics.grossProfit)}</p>
          <p className="text-xs text-emerald-pine/80 mt-1">Margin: {metrics.profitMargin.toFixed(1)}%</p>
        </div>
        <div className="bg-green-tea p-4 rounded-2xl shadow-card text-emerald-pine border-2 border-lime-glow">
          <div className="flex items-center gap-2 mb-2">
            <Package className="w-5 h-5 text-emerald-pine" />
            <p className="text-xs font-semibold">Avg Order Value</p>
          </div>
          <p className="text-2xl font-bold">{formatCurrency(metrics.avgOrderValue)}</p>
          <p className="text-xs text-emerald-pine/80 mt-1">Per transaction</p>
        </div>
      </div>

      {/* Monthly Revenue Trend + Prediction */}
      <div className="bg-green-tea p-5 rounded-2xl shadow-card border-2 border-lime-glow">
        <h3 className="font-bold text-emerald-pine mb-4">Revenue Trend &amp; Forecast</h3>
        <div className="flex items-end justify-between gap-1 h-52">
          {metrics.monthlyData.map((data, idx) => {
            const allBars = [...metrics.monthlyData, ...metrics.predictedMonths]
            const maxRev = Math.max(...allBars.map(d => d.revenue))
            const height = maxRev > 0 ? (data.revenue / maxRev) * 100 : 0
            return (
              <div key={`actual-${idx}`} className="flex-1 flex flex-col items-center gap-1 h-full">
                <span className="text-[10px] font-bold text-emerald-pine">{formatCurrency(data.revenue)}</span>
                <div className="flex-1 w-full bg-emerald-pine/20 rounded-t-lg flex items-end" style={{ minHeight: '4px' }}>
                  <div className="w-full rounded-t-lg" style={{ height: `${height}%`, backgroundColor: '#9ade4b' }} />
                </div>
                <span className="text-[10px] text-emerald-pine/70">{data.month}</span>
              </div>
            )
          })}
          {metrics.predictedMonths.map((data, idx) => {
            const allBars = [...metrics.monthlyData, ...metrics.predictedMonths]
            const maxRev = Math.max(...allBars.map(d => d.revenue))
            const height = maxRev > 0 ? (data.revenue / maxRev) * 100 : 0
            return (
              <div key={`pred-${idx}`} className="flex-1 flex flex-col items-center gap-1 h-full">
                <span className="text-[10px] font-bold text-cyan-600">{formatCurrency(data.revenue)}</span>
                <div className="flex-1 w-full bg-cyan-200/20 rounded-t-lg flex items-end border border-dashed border-cyan-400/40" style={{ minHeight: '4px' }}>
                  <div className="w-full rounded-t-lg" style={{ height: `${height}%`, background: 'linear-gradient(180deg, rgba(6,182,212,0.6) 0%, rgba(6,182,212,0.2) 100%)' }} />
                </div>
                <span className="text-[10px] text-cyan-600 font-bold">{data.month}</span>
              </div>
            )
          })}
        </div>
        <div className="flex items-center gap-4 mt-3 text-[11px] text-emerald-pine/70">
          <div className="flex items-center gap-1"><div className="w-3 h-3 rounded-sm" style={{ backgroundColor: '#9ade4b' }} /> Actual</div>
          <div className="flex items-center gap-1"><div className="w-3 h-3 rounded-sm border border-dashed border-cyan-400" style={{ background: 'linear-gradient(180deg, rgba(6,182,212,0.6), rgba(6,182,212,0.2))' }} /> Forecast</div>
        </div>
      </div>

      {/* Revenue Prediction Summary — Futuristic */}
      {metrics.predictedMonths.length > 0 && (
        <div className="relative overflow-hidden bg-gradient-to-br from-[#0a1628] via-[#0d2137] to-[#0a1628] p-5 rounded-2xl shadow-card border border-cyan-500/30">
          <div className="absolute inset-0 opacity-10" style={{ backgroundImage: 'linear-gradient(rgba(0,220,255,0.15) 1px, transparent 1px), linear-gradient(90deg, rgba(0,220,255,0.15) 1px, transparent 1px)', backgroundSize: '20px 20px' }} />
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-48 h-1 bg-gradient-to-r from-transparent via-cyan-400 to-transparent rounded-full" />
          <div className="relative z-10">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-cyan-300 flex items-center gap-2">
                <Target className="w-5 h-5 text-cyan-400" />
                3-Month Revenue Forecast
              </h3>
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-cyan-500/10 border border-cyan-500/30">
                <div className={`w-2 h-2 rounded-full ${metrics.confidencePct >= 60 ? 'bg-cyan-400' : metrics.confidencePct >= 30 ? 'bg-amber-400' : 'bg-red-400'}`} style={{ animation: 'pulse 2s ease-in-out infinite' }} />
                <span className="text-[10px] font-mono text-cyan-300">{metrics.confidencePct}% confidence</span>
              </div>
            </div>

            {/* 3 Month Prediction Cards */}
            <div className="grid grid-cols-3 gap-2 mb-4">
              {metrics.predictedMonths.map((m, idx) => (
                <div key={idx} className="relative bg-black/40 border border-cyan-500/20 rounded-xl p-3 hover:border-cyan-400/50 transition-all group">
                  <div className="absolute top-0 left-0 right-0 h-0.5 bg-gradient-to-r from-cyan-500/0 via-cyan-400/60 to-cyan-500/0 rounded-t-xl" />
                  <p className="text-[10px] text-cyan-400/70 font-mono uppercase tracking-wider mb-1">{m.monthFull}</p>
                  <p className="text-lg font-bold text-white font-mono">{formatCurrency(m.revenue)}</p>
                  <div className="mt-2 space-y-1">
                    <div className="flex justify-between text-[10px]">
                      <span className="text-cyan-400/50">Profit</span>
                      <span className={`font-mono font-bold ${m.profit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{formatCurrency(m.profit)}</span>
                    </div>
                    <div className="flex justify-between text-[10px]">
                      <span className="text-cyan-400/50">Orders</span>
                      <span className="font-mono text-white/80">~{m.orders}</span>
                    </div>
                    <div className="flex justify-between text-[10px]">
                      <span className="text-cyan-400/50">Margin</span>
                      <span className={`font-mono font-bold ${m.margin >= 30 ? 'text-emerald-400' : m.margin >= 15 ? 'text-amber-400' : 'text-red-400'}`}>{m.margin.toFixed(1)}%</span>
                    </div>
                  </div>
                  <div className="mt-2 pt-2 border-t border-cyan-500/10">
                    <div className="flex justify-between text-[9px] text-cyan-400/40 font-mono">
                      <span>Low: {formatCurrency(m.worstCase)}</span>
                      <span>High: {formatCurrency(m.bestCase)}</span>
                    </div>
                    <div className="h-1 bg-black/60 rounded-full mt-1 overflow-hidden">
                      <div className="h-full rounded-full" style={{ marginLeft: `${m.bestCase > 0 ? (m.worstCase / m.bestCase) * 30 : 0}%`, width: `${m.bestCase > 0 ? Math.min(((m.revenue - m.worstCase) / (m.bestCase - m.worstCase + 1)) * 100, 100) : 50}%`, background: 'linear-gradient(90deg, #06b6d4, #22d3ee, #67e8f9)' }} />
                    </div>
                  </div>
                </div>
              ))}
            </div>

            {/* Summary Stats Row */}
            <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 mb-4">
              <div className="bg-black/30 border border-cyan-500/15 rounded-lg p-2.5 text-center">
                <p className="text-[9px] text-cyan-400/50 font-mono uppercase tracking-wider">3Mo Revenue</p>
                <p className="text-base font-bold text-white font-mono mt-0.5">{formatCurrency(metrics.totalPredictedRevenue3Mo)}</p>
              </div>
              <div className="bg-black/30 border border-cyan-500/15 rounded-lg p-2.5 text-center">
                <p className="text-[9px] text-cyan-400/50 font-mono uppercase tracking-wider">3Mo Profit</p>
                <p className={`text-base font-bold font-mono mt-0.5 ${metrics.totalPredictedProfit3Mo >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{formatCurrency(metrics.totalPredictedProfit3Mo)}</p>
              </div>
              <div className="bg-black/30 border border-cyan-500/15 rounded-lg p-2.5 text-center">
                <p className="text-[9px] text-cyan-400/50 font-mono uppercase tracking-wider">Est. Orders</p>
                <p className="text-base font-bold text-white font-mono mt-0.5">~{metrics.totalPredictedOrders3Mo}</p>
              </div>
              <div className="bg-black/30 border border-cyan-500/15 rounded-lg p-2.5 text-center">
                <p className="text-[9px] text-cyan-400/50 font-mono uppercase tracking-wider">Avg Margin</p>
                <p className={`text-base font-bold font-mono mt-0.5 ${metrics.avgPredictedMargin3Mo >= 30 ? 'text-emerald-400' : metrics.avgPredictedMargin3Mo >= 15 ? 'text-amber-400' : 'text-red-400'}`}>{metrics.avgPredictedMargin3Mo.toFixed(1)}%</p>
              </div>
            </div>

            {/* Best / Worst Case */}
            <div className="bg-black/20 border border-cyan-500/10 rounded-xl p-3 mb-3">
              <p className="text-[10px] font-mono text-cyan-400/60 uppercase tracking-wider mb-2">3-Month Scenario Range</p>
              <div className="relative h-8 bg-black/40 rounded-lg overflow-hidden">
                <div className="absolute left-0 top-0 bottom-0 bg-red-500/10 border-r border-red-500/30" style={{ width: `${metrics.bestCase3Mo > 0 ? (metrics.worstCase3Mo / metrics.bestCase3Mo) * 100 : 30}%` }}>
                  <span className="absolute bottom-0.5 left-1 text-[8px] font-mono text-red-400/70">WORST</span>
                </div>
                <div className="absolute top-0 bottom-0 w-0.5 bg-cyan-400 z-10" style={{ left: `${metrics.bestCase3Mo > 0 ? (metrics.totalPredictedRevenue3Mo / metrics.bestCase3Mo) * 100 : 60}%` }}>
                  <div className="absolute -top-0 left-1 text-[8px] font-mono text-cyan-300 whitespace-nowrap">{formatCurrency(metrics.totalPredictedRevenue3Mo)}</div>
                </div>
                <div className="absolute right-0 top-0 bottom-0 bg-emerald-500/10 border-l border-emerald-500/30" style={{ width: `${metrics.bestCase3Mo > 0 ? ((metrics.bestCase3Mo - metrics.totalPredictedRevenue3Mo) / metrics.bestCase3Mo) * 100 : 30}%` }}>
                  <span className="absolute bottom-0.5 right-1 text-[8px] font-mono text-emerald-400/70">BEST</span>
                </div>
              </div>
              <div className="flex justify-between text-[9px] font-mono mt-1">
                <span className="text-red-400/80">{formatCurrency(metrics.worstCase3Mo)}</span>
                <span className="text-emerald-400/80">{formatCurrency(metrics.bestCase3Mo)}</span>
              </div>
            </div>

            {/* Growth Trend */}
            <div className="grid grid-cols-2 gap-2 mb-3">
              <div className="bg-black/30 border border-cyan-500/15 rounded-lg p-3">
                <p className="text-[9px] text-cyan-400/50 font-mono uppercase tracking-wider mb-1">Monthly Growth Rate</p>
                <div className="flex items-center gap-1.5">
                  {metrics.avgMonthlyGrowthPct >= 0 ? <TrendingUp className="w-4 h-4 text-emerald-400" /> : <TrendingDown className="w-4 h-4 text-red-400" />}
                  <p className={`text-lg font-bold font-mono ${metrics.avgMonthlyGrowthPct >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>
                    {metrics.avgMonthlyGrowthPct >= 0 ? '+' : ''}{metrics.avgMonthlyGrowthPct.toFixed(1)}%
                  </p>
                </div>
              </div>
              <div className="bg-black/30 border border-cyan-500/15 rounded-lg p-3">
                <p className="text-[9px] text-cyan-400/50 font-mono uppercase tracking-wider mb-1">Momentum</p>
                <div className="flex items-center gap-2">
                  <span className="text-lg">{metrics.trendDirection === 'growing' ? '🚀' : metrics.trendDirection === 'declining' ? '📉' : '⚡'}</span>
                  <span className={`text-sm font-bold uppercase font-mono ${metrics.trendDirection === 'growing' ? 'text-emerald-400' : metrics.trendDirection === 'declining' ? 'text-red-400' : 'text-cyan-300'}`}>{metrics.trendDirection}</span>
                </div>
              </div>
            </div>

            {/* AI Insight */}
            <div className={`px-4 py-3 rounded-xl text-xs border ${metrics.trendDirection === 'growing' ? 'bg-emerald-500/5 text-emerald-300 border-emerald-500/20' : metrics.trendDirection === 'declining' ? 'bg-red-500/5 text-red-300 border-red-500/20' : 'bg-cyan-500/5 text-cyan-300 border-cyan-500/20'}`}>
              <div className="flex items-start gap-2">
                <Lightbulb className="w-4 h-4 mt-0.5 flex-shrink-0" />
                <div>
                  {metrics.trendDirection === 'growing' && (
                    <p>Revenue is <span className="font-bold">accelerating</span>. At current trajectory, you&apos;ll earn <span className="font-bold text-white">{formatCurrency(metrics.totalPredictedRevenue3Mo)}</span> in the next quarter. Double down on {metrics.topProducts?.[0]?.name || 'top products'} and scale your marketing.</p>
                  )}
                  {metrics.trendDirection === 'declining' && (
                    <p>Revenue is <span className="font-bold">slowing down</span>. Expected <span className="font-bold text-white">{formatCurrency(metrics.totalPredictedRevenue3Mo)}</span> next quarter — worst case as low as <span className="font-bold text-red-200">{formatCurrency(metrics.worstCase3Mo)}</span>. Prioritize retention, review pricing, and cut underperforming SKUs.</p>
                  )}
                  {metrics.trendDirection === 'stable' && (
                    <p>Revenue is <span className="font-bold">holding steady</span>. Predicted <span className="font-bold text-white">{formatCurrency(metrics.totalPredictedRevenue3Mo)}</span> next quarter. Look to break the plateau by adding new products, expanding to new platforms, or increasing average order value.</p>
                  )}
                </div>
              </div>
            </div>
            <p className="text-[9px] text-cyan-400/30 font-mono mt-3 text-center">PREDICTIVE MODEL • LINEAR REGRESSION • {metrics.confidencePct}% R² SCORE • BASED ON {metrics.dataMonthCount} MONTHS OF DATA</p>
          </div>
        </div>
      )}

      {/* Daily Prediction for Current Month */}
      {metrics.dailyPrediction && metrics.dailyPrediction.length > 0 && (
        <div className="relative overflow-hidden bg-gradient-to-br from-[#0f1a2e] via-[#111d33] to-[#0d1829] p-5 rounded-2xl shadow-card border border-violet-500/30">
          <div className="absolute inset-0 opacity-5" style={{ backgroundImage: 'radial-gradient(circle at 20% 50%, rgba(139,92,246,0.3), transparent 50%), radial-gradient(circle at 80% 50%, rgba(6,182,212,0.3), transparent 50%)' }} />
          <div className="absolute top-0 left-1/2 -translate-x-1/2 w-48 h-1 bg-gradient-to-r from-transparent via-violet-400 to-transparent rounded-full" />
          <div className="relative z-10">
            <div className="flex items-center justify-between mb-4">
              <h3 className="font-bold text-violet-300 flex items-center gap-2">
                <Calendar className="w-5 h-5 text-violet-400" />
                Daily Forecast — {metrics.currentMonthName}
              </h3>
              <div className="flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-violet-500/10 border border-violet-500/30">
                <span className="text-[10px] font-mono text-violet-300">Day {metrics.today}/{metrics.daysInMonth}</span>
              </div>
            </div>

            <div className="grid grid-cols-3 gap-2 mb-4">
              <div className="bg-black/30 border border-violet-500/15 rounded-lg p-2.5 text-center">
                <p className="text-[9px] text-violet-400/50 font-mono uppercase tracking-wider">Earned So Far</p>
                <p className="text-base font-bold text-white font-mono mt-0.5">{formatCurrency(metrics.monthlyRevenue)}</p>
              </div>
              <div className="bg-black/30 border border-cyan-500/15 rounded-lg p-2.5 text-center">
                <p className="text-[9px] text-cyan-400/50 font-mono uppercase tracking-wider">Month-End Pred.</p>
                <p className="text-base font-bold text-cyan-300 font-mono mt-0.5">{formatCurrency(metrics.predictedMonthTotal)}</p>
              </div>
              <div className="bg-black/30 border border-violet-500/15 rounded-lg p-2.5 text-center">
                <p className="text-[9px] text-violet-400/50 font-mono uppercase tracking-wider">Avg/Day</p>
                <p className="text-base font-bold text-white font-mono mt-0.5">{formatCurrency(metrics.avgDailyRevenue)}</p>
              </div>
            </div>

            {/* Daily bar chart */}
            <div className="bg-black/20 border border-violet-500/10 rounded-xl p-3 mb-3">
              <div className="flex items-end gap-[2px] h-32 overflow-x-auto">
                {metrics.dailyPrediction.map((d, idx) => {
                  const maxRev = Math.max(...metrics.dailyPrediction.map(x => x.revenue))
                  const height = maxRev > 0 ? (d.revenue / maxRev) * 100 : 0
                  const isToday = d.day === metrics.today
                  return (
                    <div key={idx} className="flex flex-col items-center flex-1 h-full min-w-[8px] group relative">
                      <div className="hidden group-hover:block absolute -top-8 left-1/2 -translate-x-1/2 bg-black/90 border border-violet-500/40 rounded-md px-2 py-1 z-20 whitespace-nowrap">
                        <p className="text-[9px] font-mono text-white">Day {d.day}: ₹{d.revenue.toLocaleString('en-IN')}</p>
                      </div>
                      <div className="flex-1 w-full flex items-end">
                        <div className={`w-full rounded-t-sm transition-all ${isToday ? 'ring-1 ring-yellow-400 ring-offset-1 ring-offset-transparent' : ''}`}
                          style={{
                            height: `${Math.max(height, 2)}%`,
                            background: d.isPredicted ? 'linear-gradient(180deg, rgba(139,92,246,0.5) 0%, rgba(139,92,246,0.15) 100%)' : d.revenue > 0 ? 'linear-gradient(180deg, #9ade4b, #4ade80)' : 'rgba(255,255,255,0.05)',
                            borderLeft: d.isPredicted ? '1px dashed rgba(139,92,246,0.3)' : 'none'
                          }} />
                      </div>
                      {(d.day === 1 || d.day % 5 === 0 || d.day === metrics.daysInMonth) && (
                        <span className={`text-[8px] mt-0.5 font-mono ${isToday ? 'text-yellow-400 font-bold' : d.isPredicted ? 'text-violet-400/60' : 'text-white/50'}`}>{d.day}</span>
                      )}
                    </div>
                  )
                })}
              </div>
              <div className="flex items-center gap-4 mt-2 text-[10px]">
                <div className="flex items-center gap-1"><div className="w-3 h-2 rounded-sm" style={{ background: 'linear-gradient(180deg, #9ade4b, #4ade80)' }} /><span className="text-white/60">Actual</span></div>
                <div className="flex items-center gap-1"><div className="w-3 h-2 rounded-sm border border-dashed border-violet-400/50" style={{ background: 'linear-gradient(180deg, rgba(139,92,246,0.5), rgba(139,92,246,0.15))' }} /><span className="text-white/60">Predicted</span></div>
                <div className="flex items-center gap-1"><div className="w-2 h-2 rounded-full bg-yellow-400" /><span className="text-white/60">Today</span></div>
              </div>
            </div>

            {/* Daily data table */}
            <div className="bg-black/30 border border-violet-500/15 rounded-lg p-3 mb-3">
              <div className="flex items-center justify-between mb-2">
                <p className="text-xs font-semibold text-violet-300 uppercase">Daily revenue table</p>
                <p className="text-xs font-mono text-violet-300">Model R²: {metrics.dailyConfidencePct}%</p>
              </div>
              <div className="overflow-x-auto max-h-40">
                <table className="min-w-full text-[10px] border-collapse">
                  <thead>
                    <tr className="text-left text-violet-200 uppercase">
                      <th className="px-2 py-1">Day</th>
                      <th className="px-2 py-1">Revenue</th>
                      <th className="px-2 py-1">Type</th>
                    </tr>
                  </thead>
                  <tbody>
                    {metrics.dailyPrediction.slice(0, 31).map((d, idx) => (
                      <tr key={idx} className={d.isPredicted ? 'bg-violet-950/40' : 'bg-transparent'}>
                        <td className="px-2 py-1">{d.day}</td>
                        <td className="px-2 py-1">₹{d.revenue.toLocaleString('en-IN')}</td>
                        <td className="px-2 py-1">{d.isPredicted ? 'Predicted' : 'Actual'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2">
              <div className="bg-black/30 border border-violet-500/15 rounded-lg p-3">
                <p className="text-[9px] text-violet-400/50 font-mono uppercase tracking-wider mb-1">Daily Trend</p>
                <div className="flex items-center gap-2">
                  <span className="text-lg">{metrics.dailyTrend === 'growing' ? '📈' : metrics.dailyTrend === 'declining' ? '📉' : '➡️'}</span>
                  <span className={`text-sm font-bold uppercase font-mono ${metrics.dailyTrend === 'growing' ? 'text-emerald-400' : metrics.dailyTrend === 'declining' ? 'text-red-400' : 'text-violet-300'}`}>{metrics.dailyTrend}</span>
                </div>
              </div>
              <div className="bg-black/30 border border-violet-500/15 rounded-lg p-3">
                <p className="text-[9px] text-violet-400/50 font-mono uppercase tracking-wider mb-1">Remaining</p>
                <p className="text-lg font-bold text-white font-mono">{metrics.remainingDays} days</p>
                <p className="text-[9px] text-violet-400/40 font-mono">~{formatCurrency(metrics.avgDailyRevenue * metrics.remainingDays)} expected</p>
              </div>
            </div>
            <p className="text-[9px] text-violet-400/30 font-mono mt-3 text-center">DAILY MODEL • {metrics.today} DAYS ELAPSED • {metrics.remainingDays} DAYS REMAINING</p>
          </div>
        </div>
      )}

      {/* Cost Reduction Suggestions */}
      {metrics.costSuggestions.length > 0 && (
        <div className="bg-gradient-to-br from-amber-950 to-emerald-950 p-5 rounded-2xl shadow-card border-2 border-amber-500/40">
          <h3 className="font-bold text-amber-300 mb-2 flex items-center gap-2">
            <Lightbulb className="w-5 h-5" />
            Cost Reduction Suggestions
          </h3>
          <p className="text-xs text-amber-200/60 mb-4">
            Potential savings: <span className="font-bold text-amber-300">{formatCurrency(metrics.totalPossibleSavings)}</span> —
            could improve margin from {metrics.profitMargin.toFixed(1)}% to <span className="font-bold text-lime-glow">{metrics.improvedMargin.toFixed(1)}%</span>
          </p>
          <div className="bg-black/30 border border-amber-500/20 rounded-xl p-4 mb-4">
            <h4 className="text-xs font-bold text-amber-200/80 mb-3">Where Your Money Goes (% of Revenue)</h4>
            <div className="space-y-2">
              {metrics.costCategories.filter(c => c.amount > 0).map((cat, idx) => (
                <div key={idx}>
                  <div className="flex justify-between items-center mb-1">
                    <span className="text-xs text-white/80">{cat.name}</span>
                    <span className="text-xs font-bold text-white">{formatCurrency(cat.amount)} ({cat.pctOfRevenue.toFixed(1)}%)</span>
                  </div>
                  <div className="h-2 bg-black/40 rounded-full overflow-hidden">
                    <div className="h-full rounded-full transition-all" style={{ width: `${Math.min(cat.pctOfRevenue * 2, 100)}%`, backgroundColor: cat.pctOfRevenue > 20 ? '#ef4444' : cat.pctOfRevenue > 10 ? '#f59e0b' : '#9ade4b' }} />
                  </div>
                </div>
              ))}
            </div>
          </div>
          <div className="space-y-3">
            {metrics.costSuggestions
              .sort((a, b) => {
                const o: Record<string, number> = { high: 0, medium: 1, low: 2 }
                return (o[a.priority] || 2) - (o[b.priority] || 2)
              })
              .map((suggestion, idx) => (
                <div key={idx} className={`border rounded-xl p-4 ${suggestion.priority === 'high' ? 'bg-red-950/40 border-red-500/40' : suggestion.priority === 'medium' ? 'bg-amber-950/40 border-amber-500/30' : 'bg-emerald-950/40 border-emerald-500/30'}`}>
                  <div className="flex items-start gap-3">
                    <span className="text-xl mt-0.5">{suggestion.icon}</span>
                    <div className="flex-1 min-w-0">
                      <div className="flex items-center gap-2 mb-1">
                        <span className={`text-[10px] px-1.5 py-0.5 rounded-full font-bold uppercase ${suggestion.priority === 'high' ? 'bg-red-500/30 text-red-300' : suggestion.priority === 'medium' ? 'bg-amber-500/30 text-amber-300' : 'bg-green-500/30 text-green-300'}`}>{suggestion.priority}</span>
                        <span className="text-xs text-white/50">{suggestion.category}</span>
                      </div>
                      <p className="text-sm font-bold text-white mb-1">{suggestion.title}</p>
                      <p className="text-xs text-white/70 leading-relaxed">{suggestion.detail}</p>
                      {suggestion.saving > 0 && (
                        <div className="flex items-center gap-1 mt-2 text-lime-glow">
                          <ArrowRight className="w-3 h-3" />
                          <span className="text-xs font-bold">Potential savings: {formatCurrencyFull(suggestion.saving)}</span>
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              ))}
          </div>
        </div>
      )}

      {/* Expense Breakdown */}
      <div className="bg-green-tea p-5 rounded-2xl shadow-card border-2 border-lime-glow">
        <h3 className="font-bold text-emerald-pine mb-4">Expense Breakdown</h3>
        <div className="space-y-3 text-emerald-pine">
          <div className="flex justify-between items-center"><span className="text-sm text-emerald-pine/80">Fabric</span><span className="text-sm font-bold">{formatCurrency(metrics.fabricCosts)}</span></div>
          <div className="flex justify-between items-center"><span className="text-sm text-emerald-pine/80">Stitch</span><span className="text-sm font-bold">{formatCurrency(metrics.stitchingCosts)}</span></div>
          <div className="flex justify-between items-center"><span className="text-sm text-emerald-pine/80">Logistics</span><span className="text-sm font-bold">{formatCurrency(metrics.logisticsCosts)}</span></div>
          <div className="flex justify-between items-center"><span className="text-sm text-emerald-pine/80">Other Fees</span><span className="text-sm font-bold">{formatCurrency(metrics.otherCosts)}</span></div>
          <div className="border-t border-emerald-pine/30 pt-2 flex justify-between items-center"><span className="text-sm text-emerald-pine font-semibold">COD/Acq</span><span className="text-sm font-bold">{formatCurrency(metrics.codCharges + metrics.acquisitionCosts)}</span></div>
          <div className="flex justify-between items-center"><span className="text-sm text-emerald-pine/80">Discounts</span><span className="text-sm font-bold text-amber-600">-{formatCurrency(metrics.discountGiven)}</span></div>
          <div className="border-t border-emerald-pine/30 pt-2 flex justify-between items-center"><span className="text-sm font-bold">Total Cost Impact</span><span className="text-sm font-bold text-emerald-pine">{formatCurrency(metrics.totalCosts + metrics.discountGiven)}</span></div>
        </div>
      </div>

      {/* Cash Flow */}
      <div className="bg-green-tea p-5 rounded-2xl shadow-card border-2 border-lime-glow">
        <h3 className="font-bold text-emerald-pine mb-4">Cash Flow Overview</h3>
        <div className="space-y-3">
          <div className="flex justify-between items-center p-3 bg-emerald-pine/10 border border-lime-glow rounded-xl text-emerald-pine"><span className="text-sm">Prepaid Revenue</span><span className="text-sm font-bold">{formatCurrency(metrics.prepaidRevenue)}</span></div>
          <div className="flex justify-between items-center p-3 bg-emerald-pine/10 border border-lime-glow rounded-xl text-emerald-pine"><span className="text-sm">COD Revenue</span><span className="text-sm font-bold">{formatCurrency(metrics.codRevenue)}</span></div>
          <div className="flex justify-between items-center p-3 bg-emerald-pine/10 border border-lime-glow rounded-xl text-emerald-pine"><span className="text-sm">Pending COD Collections</span><span className="text-sm font-bold">{formatCurrency(metrics.codPending)}</span></div>
        </div>
      </div>

      {/* Inventory Value */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-gradient-to-br from-emerald-pine to-lime-glow p-5 rounded-2xl shadow-card text-emerald-pine">
          <h3 className="font-bold mb-2 flex items-center gap-2 text-emerald-pine"><Package className="w-5 h-5" />Stock @ Cost</h3>
          <p className="text-3xl font-bold text-emerald-pine">{formatCurrency(metrics.totalInventoryValue)}</p>
          <p className="text-xs text-emerald-pine/80 mt-1">Current valuation (cost)</p>
        </div>
        <div className="bg-emerald-pine p-5 rounded-2xl shadow-card border-2 border-lime-glow/50 text-lime-glow">
          <h3 className="font-bold mb-2 flex items-center gap-2"><DollarSign className="w-5 h-5" />Stock @ Retail</h3>
          <p className="text-3xl font-bold">{formatCurrency(metrics.retailInventoryValue)}</p>
          <p className="text-xs opacity-80 mt-1">Potential sales value</p>
        </div>
        <div className="bg-amber-900/30 p-5 rounded-2xl shadow-card border-2 border-amber-400/50 text-amber-100">
          <h3 className="font-bold mb-2 flex items-center gap-2"><TrendingDown className="w-5 h-5" />Low-Stock at Risk</h3>
          <p className="text-3xl font-bold">{formatCurrency(metrics.lowStockValue)}</p>
          <p className="text-xs opacity-80 mt-1">Value of items below threshold</p>
        </div>
      </div>

      {/* Product Margin Leaders */}
      <div className="bg-emerald-pine p-5 rounded-2xl shadow-card border-2 border-lime-glow">
        <h3 className="font-bold text-lime-glow mb-3 flex items-center gap-2"><Crown className="w-5 h-5" />Top Margin Products</h3>
        <div className="space-y-2 text-white text-sm">
          {metrics.topMarginProducts.length === 0 && <p className="text-white/70 text-xs">No data yet</p>}
          {metrics.topMarginProducts.map((p, idx) => (
            <div key={p.name} className="flex items-center justify-between bg-emerald-900/50 border border-emerald-700/50 rounded-xl px-3 py-2">
              <div className="flex items-center gap-2">
                <span className="text-[11px] px-2 py-1 rounded-full bg-emerald-800/70 border border-lime-glow/40 text-lime-200 font-bold">#{idx + 1}</span>
                <span className="font-semibold text-lime-glow">{p.name}</span>
              </div>
              <div className="text-right text-[12px]">
                <p className="font-bold text-white">{formatCurrencyFull(Math.round(p.marginValue))}</p>
                <p className="text-lime-glow/80">{p.marginPct.toFixed(1)}% margin</p>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Customer Metrics */}
      <div className="bg-green-tea p-5 rounded-2xl shadow-card border-2 border-lime-glow">
        <h3 className="font-bold text-emerald-pine mb-4 flex items-center gap-2"><Users className="w-5 h-5 text-emerald-pine" />Customer Insights</h3>
        <div className="grid grid-cols-2 gap-4 text-emerald-pine">
          <div>
            <p className="text-xs text-emerald-pine/70 mb-1">Total Customers</p>
            <p className="text-2xl font-bold">{metrics.totalCustomers}</p>
          </div>
          <div>
            <p className="text-xs text-emerald-pine/70 mb-1">Avg Customer Value</p>
            <p className="text-2xl font-bold">{formatCurrency(metrics.avgCustomerValue)}</p>
          </div>
        </div>
      </div>

      {/* Customer Revenue Breakdown */}
      <div className="bg-green-tea p-5 rounded-2xl shadow-card border-2 border-lime-glow">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-bold text-emerald-pine flex items-center gap-2"><Crown className="w-5 h-5 text-lime-glow" />Customer Revenue Breakdown</h3>
          {metrics.customerRevenueData.length > 10 && (
            <button onClick={() => setShowAllCustomers(!showAllCustomers)} className="text-xs text-emerald-pine underline-offset-2 hover:underline">
              {showAllCustomers ? 'Show Top 10' : `Show All ${metrics.customerRevenueData.length}`}
            </button>
          )}
        </div>
        <div className="space-y-2">
          {(showAllCustomers ? metrics.customerRevenueData : metrics.customerRevenueData.slice(0, 10)).map((customer, idx) => (
            <div key={idx} className="p-3 hover:bg-emerald-pine/5 rounded-lg transition-colors">
              <div className="flex items-center justify-between mb-2">
                <div className="flex items-center gap-3 flex-1 min-w-0">
                  <div className={`w-7 h-7 rounded-full flex items-center justify-center text-xs font-bold ${idx === 0 ? 'bg-lime-glow text-emerald-pine' : idx === 1 ? 'bg-emerald-pine/20 text-emerald-pine' : idx === 2 ? 'bg-green-tea text-emerald-pine' : 'bg-emerald-pine/10 text-emerald-pine'}`}>{idx + 1}</div>
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-bold text-emerald-pine truncate">{customer.name}</p>
                    <p className="text-xs text-emerald-pine/70">{customer.orderCount || 0} orders • Avg: ₹{(customer.avgOrderValue / 1000).toFixed(1)}k</p>
                  </div>
                </div>
                <div className="text-right ml-3">
                  <p className="text-sm font-bold text-emerald-pine">{formatCurrency(customer.revenue)}</p>
                  <p className="text-xs text-emerald-pine/70">{((customer.revenue / metrics.totalRevenue) * 100).toFixed(1)}%</p>
                </div>
              </div>
              <div className="h-1.5 bg-emerald-pine/10 rounded-full overflow-hidden">
                <div className="h-full bg-gradient-to-r from-emerald-pine to-lime-glow rounded-full transition-all" style={{ width: `${customer.percentage}%` }} />
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Top 10 Products */}
      <div className="bg-green-tea p-5 rounded-2xl shadow-card border-2 border-lime-glow">
        <h3 className="font-bold text-emerald-pine mb-4">Top 10 Products by Revenue</h3>
        <div className="space-y-2">
          {metrics.topProducts.map((p, idx) => (
            <div key={p.name || idx} className="flex items-center justify-between p-2 hover:bg-emerald-pine/5 rounded-lg">
              <div className="flex items-center gap-3">
                <div className="w-6 h-6 rounded-full bg-lime-glow text-emerald-pine text-xs font-bold flex items-center justify-center border border-emerald-pine/30">{idx + 1}</div>
                <span className="text-sm text-emerald-pine truncate">{p.name}</span>
              </div>
              <span className="text-sm font-bold text-emerald-pine">{formatCurrency(p.revenue)}</span>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
