'use client'
import { billRevenueByKind } from '@/lib/customer-tailoring'
import React, { useMemo, useState } from 'react'
import { collectionsForPeriod, indiaDate, monthDateRange, orderBusinessDate, orderCollections } from '@/lib/offline-order-dates'
import PaymentFinance from './PaymentFinance'
import { paymentMode } from '@/lib/offline-payment-finance'
import ProfitFinance from './ProfitFinance'
import DailyReport from './DailyReport'

const g = (o:any, ...keys:string[]) => { for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k]; return undefined }

const EXPENSE_CATEGORIES = ['Fabric Purchase', 'Tailor Wages', 'Salaries', 'Shop Rent', 'Utilities', 'Marketing', 'Misc']

function getGarmentLabel(order: any) {
    if (order.garments?.length > 0) return order.garments.map((g: any) => g.type).join(' + ')
    return order.garmentType || 'Custom Order'
}

export default function FCFinance({ orders, expenses = [], onAddExpense, onDeleteExpense, onOpenOrder, storeId = 'fc', canRecordSettlements = false, canViewProfit = canRecordSettlements, canManageExpenses = true, prices = {}, onPricesChanged }: any) {
    const [activeSection, setActiveSection] = useState('summary')

    const now = new Date()
    const today = now.toDateString()

    const analytics = useMemo(() => {
        // Last 6 months data
        const months = []
        for (let i = 5; i >= 0; i--) {
            const { start, end } = monthDateRange(now, -i)
            const label = new Date(`${start}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short', year: '2-digit' })
            const mOrders = orders.filter((o: any) => {
                const d = orderBusinessDate(o)
                return o.status !== 'Cancelled' && d && d >= start && d < end
            })
            const revenue = mOrders.reduce((s: any, o: any) => s + Number(o.totalBill ?? o.totalAmount ?? 0), 0)
            const collected = collectionsForPeriod(orders, start, end)
            const fabricCost = mOrders.reduce((s: any, o: any) => (s + (parseFloat(o.fabricCostPerMeter) || 0) * (parseFloat(o.fabricMeters) || 0)), 0)
            const fabricRevenue = mOrders.reduce((s: any, o: any) => s + (parseFloat(o.fabricRevenue) || 0), 0)
            months.push({ label, revenue, collected, fabricCost, fabricRevenue, count: mOrders.length, revenueByKind: billRevenueByKind(mOrders) })
        }
        const curMonth = months[months.length - 1]

        // Pending payments — ALL orders with balance > 0 (including Delivered that weren't fully paid)
        const pending = orders
            .filter((o: any) => o.status !== 'Cancelled' && parseFloat(o.balanceDue) > 0)
            .sort((a: any, b: any) => (parseFloat(b.balanceDue) || 0) - (parseFloat(a.balanceDue) || 0))
        const totalPending = pending.reduce((s: any, o: any) => s + (parseFloat(o.balanceDue) || 0), 0)

        // Trials — orders in Trial status OR with a trialDate set (not yet delivered)
        const trialOrders = orders
            .filter((o: any) => (o.status === 'Trial' || o.trialDate) && !['Delivered', 'Cancelled'].includes(o.status))
            .map((o: any) => {
                // Use trialDate if set, otherwise fall back to today as placeholder
                const d = o.trialDate ? new Date(o.trialDate) : null
                return { ...o, _trialDate: d }
            })
            .sort((a: any, b: any) => {
                if (!a._trialDate && !b._trialDate) return 0
                if (!a._trialDate) return 1
                if (!b._trialDate) return -1
                return a._trialDate - b._trialDate
            })
        const overdueTrial = trialOrders.filter((o: any) => o._trialDate && o._trialDate < now && o._trialDate.toDateString() !== today)
        const upcomingTrial = trialOrders.filter((o: any) => !o._trialDate || o._trialDate >= now || o._trialDate.toDateString() === today)

        // Popular garment types
        const garmentCounts: any = {}
        orders.forEach((o: any) => {
            if (o.status === 'Cancelled') return
            if (o.garments?.length > 0) {
                o.garments.forEach((g: any) => { garmentCounts[g.type] = (garmentCounts[g.type] || 0) + 1 })
            } else if (o.garmentType) {
                garmentCounts[o.garmentType] = (garmentCounts[o.garmentType] || 0) + 1
            }
        })
        const sortedGarments = Object.entries(garmentCounts).sort((a: any, b: any) => b[1] - a[1])

        // Today's payments collected
        const businessToday = indiaDate(now)
        const todayPayments = orders.flatMap((o: any) => orderCollections(o).filter(p => p.receivedAt && indiaDate(new Date(p.receivedAt)) === businessToday)
            .map(p => ({ ...p, customerName: o.customerName, garment: getGarmentLabel(o) })))
        const todayCash = todayPayments.reduce((s: any, p: any) => s + (parseFloat(p.amount) || 0), 0)
        const todayRevenue = orders.filter((o: any) => o.status !== 'Cancelled' && orderBusinessDate(o) === businessToday)
            .reduce((sum: number, o: any) => sum + Number(o.totalBill ?? o.totalAmount ?? 0), 0)
        const unknownCollectionOrders = orders.filter((o: any) => orderCollections(o).some(receipt => !receipt.receivedAt && receipt.amount !== 0)).length

        return { months, curMonth, pending, totalPending, overdueTrial, upcomingTrial, sortedGarments, todayPayments, todayCash, todayRevenue, unknownCollectionOrders }
    }, [orders])

    const sections = [
        { id: 'summary', label: 'Summary', icon: '📊' },
        { id: 'daily', label: 'Today', icon: '💵' },
        { id: 'report', label: 'WhatsApp report', icon: '📲' },
        { id: 'trials', label: 'Trials', icon: '📅' },
        { id: 'payments', label: 'Payments', icon: '💳' },
        { id: 'settlements', label: 'Modes & bank', icon: '🏦' },
        ...(canViewProfit ? [{ id: 'profit', label: 'Profit & costs', icon: '📈' }] : []),
        { id: 'expenses', label: 'Expenses', icon: '💸' },
    ]

    return (
        <div>
            {analytics.unknownCollectionOrders > 0 && <p role="status" className="mb-3 rounded-xl border border-amber-800 p-3 text-xs text-amber-200">{analytics.unknownCollectionOrders} historical bill(s) have payments without a verified receipt date. These amounts are not assigned to daily/monthly collection totals.</p>}
            <div className="flex justify-between items-center mb-4">
                <h2 className="text-lg font-bold text-white">Finance & Analytics</h2>
            </div>

            <section aria-label="Revenue by bill type" className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                {Object.entries(analytics.curMonth?.revenueByKind || {}).map(([kind, amount]) => <div key={kind} className="rounded-xl border border-emerald-800 bg-emerald-950/30 p-3"><p className="text-xs text-emerald-200">{kind === 'product' ? 'Product bills' : kind === 'tailoring' ? 'Tailoring bills' : 'Historical / combined bills'}</p><strong className="text-white">₹{Number(amount).toLocaleString('en-IN')}</strong></div>)}
            </section>

            {/* Sub-tabs */}
            <div className="flex flex-wrap gap-1.5 mb-5 bg-emerald-950/30 p-1 rounded-2xl border border-emerald-800/30">
                {sections.map((s: any) => (
                    <button
                        key={s.id}
                        onClick={() => setActiveSection(s.id)}
                        className={`flex-1 flex items-center justify-center gap-1.5 py-2 rounded-xl text-xs font-bold transition-all ${
                            activeSection === s.id ? 'bg-lime-400 text-white shadow' : 'text-lime-300 hover:text-emerald-100'
                        }`}
                    >
                        <span>{s.icon}</span>
                        <span>{s.label}</span>
                    </button>
                ))}
            </div>

            {activeSection === 'summary' && <SummarySection analytics={analytics} expenses={expenses} />}
            {activeSection === 'daily' && <DailyCashSection analytics={analytics} />}
            {activeSection === 'report' && <DailyReport />}
            {activeSection === 'trials' && <TrialsSection analytics={analytics} today={today} />}
            {activeSection === 'payments' && <PaymentsSection analytics={analytics} onOpenOrder={onOpenOrder} />}
            {activeSection === 'settlements' && <PaymentFinance key={storeId} storeId={storeId} canRecord={canRecordSettlements} />}
            {activeSection === 'profit' && canViewProfit && <ProfitFinance key={storeId} storeId={storeId} prices={prices} onPricesChanged={onPricesChanged} canEdit={canRecordSettlements} />}
            {activeSection === 'expenses' && <ExpensesSection expenses={expenses} onAddExpense={onAddExpense} onDeleteExpense={onDeleteExpense} canManage={canManageExpenses} />}
        </div>
    )
}

function SummarySection({ analytics, expenses = [] }: any) {
    const { months, curMonth, sortedGarments } = analytics
    const maxRevenue = Math.max(...months.map((m: any) => m.revenue), 1)
    const fabricMargin = (curMonth?.fabricRevenue || 0) - (curMonth?.fabricCost || 0)

    // Monthly expenses grouped by month label
    const expenseByMonth = useMemo(() => {
        const map: any = {}
        expenses.forEach((e: any) => {
            const d = e.createdAt ? new Date(e.createdAt) : (e.date ? new Date(e.date) : null)
            if (!d) return
            const label = d.toLocaleDateString('en-IN', { month: 'short', year: '2-digit' })
            map[label] = (map[label] || 0) + (parseFloat(e.amount) || 0)
        })
        return map
    }, [expenses])

    return (
        <div className="space-y-5">
            {/* Current month hero */}
            <div className="bg-gradient-to-br from-emerald-700 to-emerald-800 rounded-3xl p-5 shadow-xl">
                <p className="text-emerald-100 text-xs font-bold uppercase mb-1">{curMonth?.label} Revenue</p>
                <p className="text-4xl font-bold text-white mb-4">₹{(curMonth?.revenue || 0).toLocaleString('en-IN')}</p>
                <div className="flex gap-6">
                    <div>
                        <p className="text-emerald-100 text-[10px] mb-0.5">Collected in {curMonth?.label} · all orders, incl. older</p>
                        <p className="text-white font-bold text-sm">₹{(curMonth?.collected || 0).toLocaleString('en-IN')}</p>
                    </div>
                    <div>
                        <p className="text-emerald-100 text-[10px] mb-0.5">Orders</p>
                        <p className="text-white font-bold text-sm">{curMonth?.count || 0}</p>
                    </div>
                    {fabricMargin > 0 && (
                        <div>
                            <p className="text-emerald-100 text-[10px] mb-0.5">Fabric Margin</p>
                            <p className="text-green-300 font-bold text-sm">₹{fabricMargin.toLocaleString('en-IN')}</p>
                        </div>
                    )}
                </div>
            </div>

            {/* 6-month bar chart */}
            <div>
                <p className="text-xs font-bold text-lime-300 uppercase mb-3">Last 6 Months</p>
                <div className="flex items-end gap-2" style={{ height: '120px' }}>
                    {months.map((m: any, i: any) => (
                        <div key={m.label} className="flex-1 flex flex-col items-center gap-1">
                            <p className="text-[9px] text-emerald-300 font-semibold text-center">
                                {m.revenue > 0 ? `₹${(m.revenue / 1000).toFixed(0)}k` : ''}
                            </p>
                            <div className="w-full flex flex-col-reverse" style={{ height: '80px' }}>
                                <div
                                    className={`w-full rounded-t-lg transition-all ${i === months.length - 1 ? 'bg-lime-400' : 'bg-emerald-800/60'}`}
                                    style={{ height: `${Math.max((m.revenue / maxRevenue) * 80, m.revenue > 0 ? 4 : 0)}px` }}
                                />
                            </div>
                            <p className="text-[9px] text-emerald-300 text-center">{m.label}</p>
                        </div>
                    ))}
                </div>
            </div>

            {/* Monthly breakdown table with P&L */}
            <div>
                <p className="text-xs font-bold text-lime-300 uppercase mb-3">Monthly revenue less recorded expenses (excludes product costs)</p>
                <div className="space-y-1.5">
                    {[...months].reverse().map((m: any) => {
                        const exp = expenseByMonth[m.label] || 0
                        const profit = m.revenue - exp
                        return (
                            <div key={m.label} className="bg-emerald-900/20 border border-emerald-800/30 rounded-xl px-4 py-2.5">
                                <div className="flex items-center justify-between">
                                    <span className="text-sm text-lime-200 font-semibold w-14">{m.label}</span>
                                    <span className="text-xs text-lime-300">{m.count} orders</span>
                                    <span className="text-sm font-bold text-white">₹{m.revenue.toLocaleString('en-IN')}</span>
                                    {exp > 0 && <span className="text-xs text-red-400">-₹{exp.toLocaleString('en-IN')}</span>}
                                    <span className={`text-xs font-bold ${profit >= 0 ? 'text-green-400' : 'text-red-400'}`}>
                                        = ₹{profit.toLocaleString('en-IN')}
                                    </span>
                                </div>
                            </div>
                        )
                    })}
                </div>
            </div>

            {/* Popular garments */}
            {sortedGarments.length > 0 && (
                <div>
                    <p className="text-xs font-bold text-lime-300 uppercase mb-3">Popular Garments</p>
                    <div className="space-y-2">
                        {sortedGarments.slice(0, 6).map(([type, count]: any) => (
                            <div key={type} className="flex items-center justify-between bg-emerald-900/20 border border-emerald-800/30 rounded-xl px-4 py-2.5">
                                <span className="text-sm font-semibold text-white">{type}</span>
                                <span className="text-xs font-bold text-lime-300 bg-emerald-900/50 px-2.5 py-1 rounded-full">{count} orders</span>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    )
}

function TrialsSection({ analytics, today }: any) {
    const { overdueTrial, upcomingTrial } = analytics

    if (overdueTrial.length === 0 && upcomingTrial.length === 0) {
        return (
            <div className="text-center py-16 text-emerald-400">
                <p className="text-4xl mb-3">📅</p>
                <p className="text-sm font-medium">No trials in progress.</p>
                <p className="text-xs mt-1">Orders marked as Trial will appear here.</p>
            </div>
        )
    }

    return (
        <div className="space-y-5">
            {overdueTrial.length > 0 && (
                <div>
                    <p className="text-xs font-bold text-red-400 uppercase mb-2">⚠️ Overdue Trials ({overdueTrial.length})</p>
                    <div className="space-y-2">
                        {overdueTrial.map((o: any) => <TrialCard key={o.id} order={o} overdue today={today} />)}
                    </div>
                </div>
            )}
            {upcomingTrial.length > 0 && (
                <div>
                    <p className="text-xs font-bold text-lime-300 uppercase mb-2">📅 Upcoming ({upcomingTrial.length})</p>
                    <div className="space-y-2">
                        {upcomingTrial.map((o: any) => <TrialCard key={o.id} order={o} today={today} />)}
                    </div>
                </div>
            )}
        </div>
    )
}

function TrialCard({ order, overdue, today }: any) {
    const label = getGarmentLabel(order)
    const trialDate = order._trialDate
    const isToday = trialDate && trialDate.toDateString() === today
    return (
        <div className={`border rounded-2xl px-4 py-3 flex justify-between items-center ${
            overdue ? 'bg-red-900/20 border-red-700/30' : isToday ? 'bg-purple-900/25 border-purple-600/40' : 'bg-emerald-900/20 border-emerald-800/30'
        }`}>
            <div>
                <p className="font-semibold text-white text-sm">{order.customerName}</p>
                <p className="text-xs text-lime-300">{label}</p>
                <p className={`text-xs font-medium mt-0.5 ${overdue ? 'text-red-400' : isToday ? 'text-purple-300' : 'text-emerald-300'}`}>
                    {order.status}
                </p>
                {order.phone && <p className="text-xs text-emerald-400 mt-0.5">{order.phone}</p>}
                {order.trialImages?.length > 0 && (
                    <p className="text-[10px] text-emerald-300 mt-0.5">📸 {order.trialImages.length} trial photo{order.trialImages.length > 1 ? 's' : ''}</p>
                )}
            </div>
            <div className="text-right">
                <p className={`text-sm font-bold ${overdue ? 'text-red-400' : isToday ? 'text-purple-300' : 'text-lime-200'}`}>
                    {!trialDate ? 'No date set' : isToday ? 'TODAY' : trialDate.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                </p>
                {order.garments?.length > 1 && (
                    <p className="text-[10px] text-emerald-300 mt-0.5">{order.garments.length} items</p>
                )}
            </div>
        </div>
    )
}

function DailyCashSection({ analytics }: any) {
    const { todayPayments, todayCash, todayRevenue } = analytics

    return (
        <div className="space-y-4">
            <div className="rounded-3xl border border-emerald-800 bg-emerald-950 p-5"><p className="mb-1 text-xs font-bold text-emerald-200">Today&apos;s bill revenue · order date</p><p className="text-3xl font-bold text-white">₹{todayRevenue.toLocaleString('en-IN')}</p></div>
            <div className="bg-gradient-to-br from-green-700 to-emerald-800 rounded-3xl p-5 shadow-xl">
                <p className="text-green-200 text-xs font-bold uppercase mb-1">Today's Net Collection · actual receipt date</p>
                <p className="text-4xl font-bold text-white">₹{todayCash.toLocaleString('en-IN')}</p>
                <p className="text-green-300 text-xs mt-1">{todayPayments.length} payment{todayPayments.length > 1 ? 's' : ''}</p>
            </div>
            {!todayPayments.length && <p className="text-sm text-emerald-200">No dated payments or refunds recorded today.</p>}
            <div className="space-y-2">
                {todayPayments.map((p: any, i: any) => (
                    <div key={i} className="bg-emerald-900/20 border border-emerald-800/30 rounded-2xl px-4 py-3 flex justify-between items-center">
                        <div>
                            <p className="text-sm font-semibold text-white">{p.customerName}</p>
                            <p className="text-xs text-lime-300">{p.garment}</p>
                            <p className="text-xs text-emerald-200">{paymentMode(p.paymentMode)}</p>
                        </div>
                        <p className="text-base font-bold text-green-300">₹{parseFloat(p.amount).toLocaleString('en-IN')}</p>
                    </div>
                ))}
            </div>
        </div>
    )
}

function ExpensesSection({ expenses, onAddExpense, onDeleteExpense, canManage }: any) {
    const [showAdd, setShowAdd] = useState(false)
    const [form, setForm] = useState({ category: EXPENSE_CATEGORIES[0], description: '', amount: '' })
    const [saving, setSaving] = useState(false)
    const [confirmDeleteId, setConfirmDeleteId] = useState('')

    const total = expenses.reduce((s: any, e: any) => s + (parseFloat(e.amount) || 0), 0)

    const handleAdd = async () => {
        if (!form.amount || !parseFloat(form.amount)) return
        setSaving(true)
        try {
            await onAddExpense?.({
                category: form.category,
                description: form.description.trim(),
                amount: parseFloat(form.amount),
                date: new Date().toISOString(),
            })
            setForm({ category: EXPENSE_CATEGORIES[0], description: '', amount: '' })
            setShowAdd(false)
        } finally {
            setSaving(false)
        }
    }

    return (
        <div className="space-y-4">
            <div className="flex justify-between items-center">
                <div>
                    <p className="text-xs text-lime-300 font-bold uppercase">Total Expenses</p>
                    <p className="text-2xl font-bold text-red-300">₹{total.toLocaleString('en-IN')}</p>
                </div>
                {canManage && <button
                    onClick={() => setShowAdd((s:any) => !s)}
                    className="bg-lime-400 text-white text-xs font-bold px-4 py-2 rounded-xl hover:bg-lime-300 transition"
                >
                    {showAdd ? 'Cancel' : '+ Add Expense'}
                </button>}
            </div>

            {canManage && showAdd && (
                <div className="bg-emerald-900/20 border border-emerald-800/30 rounded-2xl p-4 space-y-3">
                    <select
                        value={form.category}
                        onChange={e => setForm((p:any) => ({ ...p, category: e.target.value }))}
                        className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400"
                    >
                        {EXPENSE_CATEGORIES.map((c:any) => <option key={c} value={c}>{c}</option>)}
                    </select>
                    <input
                        value={form.description}
                        onChange={e => setForm((p:any) => ({ ...p, description: e.target.value }))}
                        placeholder="Description (optional)"
                        className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400 placeholder-emerald-400"
                    />
                    <input
                        type="number"
                        value={form.amount}
                        onChange={e => setForm((p:any) => ({ ...p, amount: e.target.value }))}
                        placeholder="Amount (₹)"
                        className="w-full bg-emerald-950/60 border border-emerald-700/40 text-white rounded-xl px-3 py-2.5 text-sm focus:outline-none focus:border-lime-400 placeholder-emerald-400"
                    />
                    <button
                        onClick={handleAdd}
                        disabled={saving || !form.amount}
                        className="w-full py-3 bg-red-500/80 text-white font-bold rounded-xl text-sm disabled:opacity-50"
                    >
                        {saving ? 'Saving…' : '+ Log Expense'}
                    </button>
                </div>
            )}

            {expenses.length === 0 ? (
                <div className="text-center py-12 text-emerald-400 text-sm">No expenses logged yet.</div>
            ) : (
                <div className="space-y-2">
                    {expenses.map((e: any) => {
                        const d = e.createdAt ? new Date(e.createdAt) : (e.date ? new Date(e.date) : null)
                        return (
                            <div key={e.id} className="bg-emerald-900/20 border border-emerald-800/30 rounded-2xl px-4 py-3 flex justify-between items-center">
                                <div>
                                    <p className="text-sm font-semibold text-white">{e.category}</p>
                                    {e.description && <p className="text-xs text-lime-300">{e.description}</p>}
                                    {d && <p className="text-[10px] text-emerald-400 mt-0.5">{d.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: '2-digit' })}</p>}
                                </div>
                                <div className="flex items-center gap-3">
                                    <p className="text-base font-bold text-red-300">₹{parseFloat(e.amount).toLocaleString('en-IN')}</p>
                                    {canManage && (confirmDeleteId === e.id ? (
                                        <span className="flex items-center gap-2 text-xs">
                                            <button onClick={() => { setConfirmDeleteId(''); onDeleteExpense?.(e.id) }} className="font-bold text-red-400">Delete</button>
                                            <button onClick={() => setConfirmDeleteId('')} className="text-emerald-300">Keep</button>
                                        </span>
                                    ) : (
                                        <button
                                            aria-label={`Delete expense ₹${e.amount}`}
                                            onClick={() => setConfirmDeleteId(e.id)}
                                            className="text-red-500 text-lg hover:text-red-300"
                                        >×</button>
                                    ))}
                                </div>
                            </div>
                        )
                    })}
                </div>
            )}
        </div>
    )
}

function PaymentsSection({ analytics, onOpenOrder }: any) {
    const { pending, totalPending } = analytics
    if (pending.length === 0) {
        return (
            <div className="text-center py-16 text-emerald-400">
                <p className="text-4xl mb-3">✅</p>
                <p className="text-sm font-medium">All payments cleared!</p>
            </div>
        )
    }

    return (
        <div className="space-y-4">
            <div className="bg-orange-900/30 border border-orange-700/30 rounded-2xl p-4 flex justify-between items-center">
                <div>
                    <p className="text-xs text-orange-400 font-bold uppercase">Total Outstanding</p>
                    <p className="text-3xl font-bold text-orange-300">₹{totalPending.toLocaleString('en-IN')}</p>
                </div>
                <p className="text-orange-500 font-semibold text-sm">{pending.length} order{pending.length > 1 ? 's' : ''}</p>
            </div>

            <div className="space-y-2">
                {pending.map((o: any) => {
                    const label = getGarmentLabel(o)
                    const isReady = o.status === 'Ready'
                    const isDelivered = o.status === 'Delivered'
                    const collected = parseFloat(o.advancePaid) || 0
                    const total = parseFloat(o.totalBill) || 0
                    const proofCount = o.paymentProofs?.length || 0
                    return (
                        <button key={o.id} type="button" onClick={() => onOpenOrder(o)} className={`w-full border rounded-2xl px-4 py-3 text-left transition hover:border-lime-400 focus-visible:outline focus-visible:outline-2 focus-visible:outline-lime-400 ${
                            isDelivered ? 'bg-red-900/20 border-red-700/30'
                            : isReady ? 'bg-green-900/20 border-green-700/30'
                            : 'bg-emerald-900/20 border-emerald-800/30'
                        }`}>
                            <div className="flex justify-between items-start">
                                <div>
                                    <p className="font-semibold text-white text-sm">{o.customerName}</p>
                                    <p className="text-xs text-lime-300">{label}</p>
                                    <p className={`text-xs font-semibold mt-0.5 ${
                                        isDelivered ? 'text-red-400'
                                        : isReady ? 'text-green-400'
                                        : 'text-emerald-300'
                                    }`}>
                                        {o.status}{isReady ? ' — Ready to collect!' : isDelivered ? ' — Delivered unpaid!' : ''}
                                    </p>
                                    {o.phone && <p className="text-xs text-emerald-400">{o.phone}</p>}
                                    {proofCount > 0 && (
                                        <p className="text-[10px] text-green-500 mt-0.5">📎 {proofCount} payment receipt{proofCount > 1 ? 's' : ''}</p>
                                    )}
                                </div>
                                <div className="text-right">
                                    <p className="text-base font-bold text-orange-300">₹{parseFloat(o.balanceDue).toLocaleString('en-IN')} due</p>
                                    {total > 0 && (
                                        <p className="text-[10px] text-emerald-300 mt-0.5">₹{collected.toLocaleString('en-IN')} / ₹{total.toLocaleString('en-IN')}</p>
                                    )}
                                    {o.dueDate && (
                                        <p className="text-[10px] text-emerald-300 mt-0.5">
                                            Due {new Date(o.dueDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                                        </p>
                                    )}
                                    <p className="mt-1 text-xs font-semibold text-lime-300">Open order →</p>
                                </div>
                            </div>
                        </button>
                    )
                })}
            </div>
        </div>
    )
}
