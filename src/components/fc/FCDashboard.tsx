'use client'

import React, { useMemo, useState } from 'react'
import { orderStitchingStatus } from '@/lib/stitching-quality'
import { monthRevenueDivision } from '@/lib/offline-order-dates'

const g = (o:any, ...keys:string[]) => { for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k]; return undefined }

const STATUS_PIPELINE = ['Taken', 'Cutting', 'Stitching', 'Trial', 'Ready', 'Delivered']

function getGarmentLabel(order: any) {
    if (order.garments?.length > 0) return order.garments.map((g: any) => g.type).join(' + ')
    return order.garmentType || 'Custom Order'
}

export default function FCDashboard({ orders, customers = [], onGoToOrders, onGoToFinance, onOpenOrder, hideMoney = false, hideRevenue = false, storeLabel = '' }: {
    orders: any[]
    customers?: any[]
    storeLabel?: string
    onGoToOrders: () => void
    onGoToFinance: () => void
    onOpenOrder: (id: string) => void
    hideMoney?: boolean
    hideRevenue?: boolean
}) {
    const [showAllBalance, setShowAllBalance] = useState(false)
    const [showDivision, setShowDivision] = useState(() => {
        try { return sessionStorage.getItem('poshakh-revenue-division-open') === '1' } catch { return false }
    })
    const toggleDivision = () => setShowDivision(open => {
        const next = !open
        try { sessionStorage.setItem('poshakh-revenue-division-open', next ? '1' : '0') } catch {}
        return next
    })
    const now = new Date()
    const today = now.toDateString()

    const stats = useMemo(() => {
        const active = orders.filter((o: any) => o.billKind !== 'product' && !['Delivered', 'Cancelled'].includes(o.status))
        const dueToday = active.filter((o: any) => o.dueDate && new Date(o.dueDate).toDateString() === today)
        const trialsToday = active.filter((o: any) => o.trialDate && new Date(o.trialDate).toDateString() === today)
        const ready = orders.filter((o: any) => o.status === 'Ready')

        // Revenue / collected / outstanding are three different scopes;
        // monthRevenueDivision keeps this-month orders, older orders and
        // cash collected during the month apart so every row reconciles.
        const division = monthRevenueDivision(orders, now)
        const monthLabel = new Date(`${division.start}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'long', year: 'numeric' })
        const monthShort = new Date(`${division.start}T12:00:00+05:30`).toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata', month: 'short' })
        const pendingPayments = orders.filter((o: any) => parseFloat(o.balanceDue) > 0 && !['Delivered', 'Cancelled'].includes(o.status))

        // Overdue: dueDate passed, not yet Delivered
        const overdue = active.filter((o: any) => o.dueDate && new Date(o.dueDate) < now && new Date(o.dueDate).toDateString() !== today)

        // Needs action
        const needsTrialPhotos = active.filter((o: any) => o.status === 'Stitching' && (o.trialImages?.length || 0) < 2)
        const needsQCPhotos = active.filter((o: any) => o.status === 'Ready' && (o.qcImages?.length || 0) < 2)
        const blockedPayment = active.filter((o: any) => o.status === 'Ready' && parseFloat(o.balanceDue) > 0)

        // Birthdays in next 7 days
        const upcomingBirthdays = customers.filter((c: any) => {
            if (!c.birthday) return false
            try {
                const bday = new Date(c.birthday)
                const thisYear = new Date(now.getFullYear(), bday.getMonth(), bday.getDate())
                const diff = (thisYear.getTime() - now.getTime()) / (1000 * 60 * 60 * 24)
                return diff >= -1 && diff <= 7
            } catch { return false }
        })

        return { division, monthLabel, monthShort, active: active.length, dueToday: dueToday.length, trialsToday: trialsToday.length, ready: ready.length, pendingPayments, overdue, needsTrialPhotos, needsQCPhotos, blockedPayment, upcomingBirthdays, trialsListToday: trialsToday, dueTodayList: dueToday }
    }, [orders, customers])

    const recentOrders = orders.filter((o: any) => o.status !== 'Cancelled').slice(0, 5)
    const alertCount = stats.overdue.length + stats.needsTrialPhotos.length + stats.needsQCPhotos.length + stats.blockedPayment.length

    return (
        <div className="space-y-5">
            {/* Stat Grid */}
            <div className="grid grid-cols-2 gap-3">
                <StatCard label="Active Orders" value={stats.active} color="sky" />
                <StatCard label="Ready to Deliver" value={stats.ready} color="green" />
                <StatCard label="Due Today" value={stats.dueToday} color={stats.dueToday > 0 ? 'orange' : 'sky'} />
                <StatCard label="Trials Today" value={stats.trialsToday} color={stats.trialsToday > 0 ? 'purple' : 'sky'} />
            </div>

            {/* Revenue Card — division: this-month orders vs older orders vs cash collected in the month */}
            {!hideMoney && !hideRevenue && (() => {
                const d = stats.division
                const money = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
                const Row = ({ label, value, strong = false, orange = false }: any) => (
                    <div className="flex items-baseline justify-between gap-3 py-1">
                        <span className={`text-xs ${strong ? 'font-bold text-white' : 'text-emerald-100'}`}>{label}</span>
                        <span className={`shrink-0 tabular-nums ${strong ? 'text-base font-bold text-white' : 'text-sm font-semibold text-white'} ${orange && value > 0 ? '!text-orange-300' : ''}`}>{money(value)}</span>
                    </div>
                )
                return (
                <div className="bg-gradient-to-br from-emerald-700 to-emerald-800 rounded-3xl p-5 shadow-xl">
                    <button type="button" onClick={toggleDivision} aria-expanded={showDivision} aria-controls="revenue-division-details" className="flex min-h-11 w-full items-start justify-between gap-3 rounded-2xl text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-white">
                        <span className="min-w-0">
                            <span className="block text-emerald-100 text-xs font-bold uppercase mb-1">{stats.monthLabel} revenue{storeLabel ? ` · ${storeLabel}` : ''}</span>
                            <span className="block text-3xl font-bold text-white">{money(d.currentRevenue)}</span>
                            <span className="block text-emerald-100 text-xs mt-1">Orders taken in {stats.monthShort} · {d.currentOrderCount} bill{d.currentOrderCount === 1 ? '' : 's'} (cancelled excluded)</span>
                        </span>
                        <span className="mt-1 flex shrink-0 items-center gap-1 rounded-full bg-white/15 px-3 py-2 text-xs font-bold text-white">
                            {showDivision ? 'Hide division' : 'Show division'}
                            <span aria-hidden="true" className={`inline-block transition-transform ${showDivision ? 'rotate-180' : ''}`}>⌄</span>
                        </span>
                    </button>
                    {showDivision && <div id="revenue-division-details" className="mt-3">

                    <div className="rounded-2xl bg-emerald-950/30 px-3 py-2">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-200">{stats.monthShort} orders — where the revenue stands</p>
                        <Row label={`Paid so far against ${stats.monthShort} orders`} value={d.paidAgainstCurrent} />
                        <Row label={`Outstanding on ${stats.monthShort} orders`} value={d.outstandingCurrent} orange />
                        {d.overpaidCurrent > 0 && <Row label="Overpaid on these orders (refund/adjust due)" value={d.overpaidCurrent} />}
                    </div>

                    <div className="mt-2 rounded-2xl bg-emerald-950/30 px-3 py-2">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-200">Collected in {stats.monthShort} — cash by receipt date</p>
                        <Row label={`From ${stats.monthShort} orders`} value={d.collectedInMonthFromCurrent} />
                        <Row label="From last month & older orders" value={d.collectedInMonthFromOlder} />
                        {d.collectedInMonthFromOther !== 0 && <Row label="Other (future-dated / cancelled refunds)" value={d.collectedInMonthFromOther} />}
                        <div className="border-t border-emerald-100/20">
                            <Row label={`Total collected in ${stats.monthShort}`} value={d.totalCollectedInMonth} strong />
                        </div>
                    </div>

                    <div className="mt-2 rounded-2xl bg-emerald-950/30 px-3 py-2">
                        <p className="text-[11px] font-bold uppercase tracking-wide text-emerald-200">Outstanding — still to collect</p>
                        <Row label={`On ${stats.monthShort} orders`} value={d.outstandingCurrent} orange />
                        <Row label="On last month & older orders" value={d.outstandingOlder} orange />
                        {d.otherOutstanding > 0 && <Row label="On future-dated / undated orders" value={d.otherOutstanding} orange />}
                        <div className="border-t border-emerald-100/20">
                            <Row label="Total outstanding (all orders)" value={d.totalOutstanding} strong orange />
                        </div>
                    </div>

                    <p className="mt-3 text-[11px] leading-relaxed text-emerald-100/90">
                        Check: {stats.monthShort} revenue = paid so far + outstanding on {stats.monthShort} orders.
                        Collected in {stats.monthShort} also includes money received for older orders, so it will not match {stats.monthShort} revenue on its own.
                        {d.unknownCollectionCount > 0 && ` ${d.unknownCollectionCount} historical bill(s) have payments without a verified receipt date (${money(d.unknownCollectionAmount)}): counted in paid so far, excluded from collected-in-${stats.monthShort}.`}
                    </p>
                    </div>}
                </div>
                )
            })()}

            {/* 🚨 Pending Actions */}
            {alertCount > 0 && (
                <DashboardSection title="🚨 Needs Attention" count={`${alertCount} alerts`} tone="bg-red-900/20 border-red-700/30 text-red-300">
                    {stats.overdue.map((o: any) => (
                        <OrderRow key={`overdue:${o.id}`} onClick={() => onOpenOrder(o.id)}
                            icon="⏰"
                            title={o.customerName}
                            sub={`${getGarmentLabel(o)} — OVERDUE (${new Date(o.dueDate).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })})`}
                        />
                    ))}
                    {stats.needsTrialPhotos.map((o: any) => (
                        <OrderRow key={`trial-photo:${o.id}`} onClick={() => onOpenOrder(o.id)}
                            icon="📸"
                            title={o.customerName}
                            sub={`${getGarmentLabel(o)} — needs ${2 - (o.trialImages?.length || 0)} more trial photo(s)`}
                        />
                    ))}
                    {stats.needsQCPhotos.map((o: any) => (
                        <OrderRow key={`qc-photo:${o.id}`} onClick={() => onOpenOrder(o.id)}
                            icon="🔍"
                            title={o.customerName}
                            sub={`${getGarmentLabel(o)} — needs ${2 - (o.qcImages?.length || 0)} more QC photo(s)`}
                        />
                    ))}
                    {stats.blockedPayment.map((o: any) => (
                        <OrderRow key={`payment:${o.id}`} onClick={() => onOpenOrder(o.id)}
                            icon="💰"
                            title={o.customerName}
                            sub={hideMoney ? `${getGarmentLabel(o)} — payment required before delivery` : `${getGarmentLabel(o)} — ₹${parseFloat(o.balanceDue).toLocaleString('en-IN')} to collect before delivery`}
                        />
                    ))}
                    <button type="button" onClick={onGoToOrders} className="min-h-11 px-2 text-sm text-red-300 underline">Open Orders →</button>
                </DashboardSection>
            )}

            {/* 🎂 Upcoming Birthdays */}
            {!hideMoney && stats.upcomingBirthdays.length > 0 && (
                <DashboardSection title="🎂 Upcoming Birthdays" count={stats.upcomingBirthdays.length} tone="bg-pink-900/20 border-pink-700/30 text-pink-300">
                    {stats.upcomingBirthdays.map((c: any) => {
                        const bday = new Date(c.birthday)
                        return (
                            <div key={c.id} className="flex justify-between items-center">
                                <p className="text-sm text-white font-medium">{c.name}</p>
                                <p className="text-xs text-pink-300">
                                    {bday.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                                </p>
                            </div>
                        )
                    })}
                </DashboardSection>
            )}

            {/* Today's Trials */}
            {stats.trialsListToday.length > 0 && (
                <DashboardSection title="🔵 Today's Trials" count={stats.trialsListToday.length} tone="bg-purple-900/20 border-purple-700/30 text-purple-300">
                    {stats.trialsListToday.map((o: any) => (
                        <div key={o.id} className="flex items-center gap-2">
                            <OrderRow title={o.customerName} sub={getGarmentLabel(o)} onClick={() => onOpenOrder(o.id)} />
                            {o.phone && (
                                <a
                                    href={`https://wa.me/91${o.phone.replace(/\D/g, '')}?text=${encodeURIComponent(`Hi ${o.customerName}, your trial for ${getGarmentLabel(o)} is today. Please visit the store. — Poshakh`)}`}
                                    target="_blank" rel="noreferrer"
                                    className="flex min-h-11 shrink-0 items-center rounded-xl border border-green-700/30 bg-green-900/30 px-2.5 text-xs font-bold text-green-300"
                                >WhatsApp</a>
                            )}
                        </div>
                    ))}
                </DashboardSection>
            )}

            {/* Today's Due Orders */}
            {stats.dueTodayList.length > 0 && (
                <DashboardSection title="📦 Due Today" count={stats.dueTodayList.length} tone="bg-orange-900/20 border-orange-700/30 text-orange-300">
                    {stats.dueTodayList.map((o: any) => (
                        <OrderRow key={o.id} title={o.customerName} sub={`${getGarmentLabel(o)} • ${o.status}`} onClick={() => onOpenOrder(o.id)}
                            aside={!hideMoney && parseFloat(o.balanceDue) > 0 && <span className="font-bold">₹{parseFloat(o.balanceDue).toLocaleString('en-IN')} due</span>}
                        />
                    ))}
                </DashboardSection>
            )}

            {/* Pending Payments */}
            {stats.pendingPayments.length > 0 && (
                <DashboardSection title="⚠️ Balance Pending" count={stats.pendingPayments.length} tone="bg-orange-900/20 border-orange-700/30 text-orange-300">
                    {(showAllBalance ? stats.pendingPayments : stats.pendingPayments.slice(0, 3)).map((o: any) => (
                        <OrderRow key={o.id} title={o.customerName} sub={`${getGarmentLabel(o)} • ${o.status}`} onClick={() => onOpenOrder(o.id)}
                            aside={!hideMoney && <span className="font-bold">₹{parseFloat(o.balanceDue).toLocaleString('en-IN')}</span>}
                        />
                    ))}
                    {stats.pendingPayments.length > 3 && (
                        <button type="button" onClick={() => setShowAllBalance(v => !v)} aria-expanded={showAllBalance} className="min-h-11 w-full rounded-xl border border-orange-700/40 px-3 text-sm font-bold text-orange-200">
                            {showAllBalance ? 'Show less ↑' : `+${stats.pendingPayments.length - 3} more — show all here ↓`}
                        </button>
                    )}
                </DashboardSection>
            )}

            {/* Recent Orders */}
            <DashboardSection title="Recent Orders" count={recentOrders.length} tone="bg-emerald-900/20 border-emerald-800/30 text-lime-300">
                {recentOrders.length === 0 ? (
                    <div className="text-center py-12 text-emerald-400 text-sm">No orders yet.</div>
                ) : (
                    recentOrders.map((order: any) => (
                        <OrderRow key={order.id} title={order.customerName} sub={`${getGarmentLabel(order)} • ${order.orderNumber}`} onClick={() => onOpenOrder(order.id)}
                            aside={<>
                                <StatusBadge status={order.unifiedCheckout ? orderStitchingStatus(order.status, order.garments) : order.status} />
                                {!hideMoney && parseFloat(order.balanceDue) > 0 && order.status !== 'Delivered' && (
                                    <span className="mt-1 block text-orange-300">₹{parseFloat(order.balanceDue).toLocaleString('en-IN')} due</span>
                                )}
                            </>}
                        />
                    ))
                )}
                <button type="button" onClick={onGoToOrders} className="min-h-11 px-2 text-sm text-lime-300 underline">View all orders →</button>
            </DashboardSection>

            {/* CTA */}
            <button
                onClick={onGoToOrders}
                className="w-full py-4 bg-lime-400 hover:bg-lime-300 text-white font-bold rounded-2xl shadow-lg transition-all active:scale-98 text-sm"
            >
                ✂️ New Custom Order
            </button>
        </div>
    )
}

function DashboardSection({ title, count, tone, children }: { title: string; count: string | number; tone: string; children: React.ReactNode }) {
    return (
        <details className={`group rounded-2xl border ${tone}`}>
            <summary className="flex min-h-12 cursor-pointer list-none items-center gap-2 rounded-2xl px-4 py-2 text-sm font-bold [&::-webkit-details-marker]:hidden">
                <span className="min-w-0 flex-1">{title}</span>
                <span className="shrink-0 rounded-full bg-white/10 px-2 py-1 text-xs tabular-nums">{count}</span>
                <span aria-hidden="true" className="transition-transform group-open:rotate-90">›</span>
            </summary>
            <div className="space-y-2 border-t border-white/10 p-3">{children}</div>
        </details>
    )
}

function OrderRow({ icon, title, sub, aside, onClick }: { icon?: string; title: string; sub: string; aside?: React.ReactNode; onClick: () => void }) {
    return (
        <button type="button" onClick={onClick} className="flex min-h-11 w-full min-w-0 items-center gap-2 rounded-xl border border-white/10 px-3 py-2 text-left hover:border-current hover:bg-white/5 focus-visible:outline focus-visible:outline-2">
            {icon && <span aria-hidden="true">{icon}</span>}
            <span className="min-w-0 flex-1 break-words">
                <span className="block text-sm font-semibold text-white">{title || 'Unnamed customer'}</span>
                <span className="block text-xs text-gray-300">{sub}</span>
            </span>
            {aside && <span className="max-w-[40%] text-right text-xs">{aside}</span>}
            <span aria-hidden="true">→</span>
        </button>
    )
}

function StatCard({ label, value, color }: any) {
    const colors = {
        sky: 'bg-emerald-900/30 border-emerald-700/40 text-lime-300 text-white',
        green: 'bg-green-900/30 border-green-700/40 text-green-400 text-green-200',
        orange: 'bg-orange-900/30 border-orange-700/40 text-orange-400 text-orange-200',
        purple: 'bg-purple-900/30 border-purple-700/40 text-purple-400 text-purple-200',
    }
    const parts = (colors[color as keyof typeof colors] || colors.sky).split(' ')
    const [bg, label_c, val_c] = parts
    return (
        <div className={`${bg} border ${label_c} rounded-2xl p-4`}>
            <p className={`text-xs font-semibold uppercase mb-1 ${label_c}`}>{label}</p>
            <p className={`text-3xl font-bold ${val_c}`}>{value}</p>
        </div>
    )
}

export function StatusBadge({ status }: any) {
    const map = {
        'Taken': 'bg-gray-500/20 text-gray-300',
        'Sent to tailor': 'bg-sky-500/20 text-sky-200',
        'Partly sent to tailor': 'bg-sky-500/20 text-sky-200',
        'Cutting': 'bg-yellow-500/20 text-yellow-300',
        'Stitching': 'bg-emerald-500/20 text-emerald-200',
        'Trial': 'bg-purple-500/20 text-purple-300',
        'Ready': 'bg-lime-400/20 text-lime-200',
        'Delivered': 'bg-green-500/20 text-green-400',
    }
    return (
        <span className={`inline-block max-w-full rounded-full px-2 py-1 text-center align-top text-xs font-bold ${map[status as keyof typeof map] || 'bg-gray-500/20 text-gray-300'}`}>
            {status}
        </span>
    )
}
