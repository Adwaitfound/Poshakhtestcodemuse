'use client'
import { orderStitchingStatus } from '@/lib/stitching-quality'
import { tailoringStage } from '@/lib/customer-tailoring'

import React, { useState, useMemo } from 'react'

const g = (o:any, ...keys:string[]) => { for (const k of keys) if (o?.[k] !== undefined && o?.[k] !== null) return o[k]; return undefined }

function getGarmentLabel(order: any) {
    if (order.garments?.length > 0) return order.garments.map((g: any) => g.type).join(' + ')
    return order.garmentType || 'Custom Order'
}

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']

export default function FCCalendar({ orders }: any) {
    const today = new Date()
    const [viewYear, setViewYear] = useState(today.getFullYear())
    const [viewMonth, setViewMonth] = useState(today.getMonth()) // 0-indexed
    const [selectedDay, setSelectedDay] = useState<any>(null) // Date object

    const prevMonth = () => {
        if (viewMonth === 0) { setViewMonth(11); setViewYear(y => y - 1) }
        else setViewMonth(m => m - 1)
        setSelectedDay(null)
    }
    const nextMonth = () => {
        if (viewMonth === 11) { setViewMonth(0); setViewYear(y => y + 1) }
        else setViewMonth(m => m + 1)
        setSelectedDay(null)
    }
    const goToday = () => {
        setViewYear(today.getFullYear())
        setViewMonth(today.getMonth())
        setSelectedDay(today)
    }

    // Build a map: 'YYYY-MM-DD' → { trials: [], dues: [] }
    const dayMap = useMemo(() => {
        const map: any = {}
        const key = (d: any) => {
            const dt = new Date(d)
            if (isNaN(dt.getTime())) return null
            return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`
        }
        orders.forEach((o: any) => {
            if (o.status === 'Cancelled' || o.billKind === 'product') return
            if (o.trialDate) {
                const k = key(o.trialDate)
                if (k) {
                    if (!map[k]) map[k] = { trials: [], dues: [] }
                    map[k].trials.push(o)
                }
            }
            if (o.garments?.length) {
                o.garments.forEach((job: any) => {
                    if (!job.dueDate || tailoringStage(job, o) === 'Delivered') return
                    const k = key(job.dueDate)
                    if (k) {
                        if (!map[k]) map[k] = { trials: [], dues: [] }
                        map[k].dues.push({ ...o, id: `${o.id}:${job.id}`, dueDate: job.dueDate, garments: [job] })
                    }
                })
            } else if (o.dueDate && o.status !== 'Delivered') {
                const k = key(o.dueDate)
                if (k) {
                    if (!map[k]) map[k] = { trials: [], dues: [] }
                    map[k].dues.push(o)
                }
            }
        })
        return map
    }, [orders])

    // Build calendar grid for the viewed month
    const calendarDays = useMemo(() => {
        const firstDay = new Date(viewYear, viewMonth, 1).getDay() // 0=Sun
        const daysInMonth = new Date(viewYear, viewMonth + 1, 0).getDate()
        // cells before month start (padding)
        const cells = Array(firstDay).fill(null)
        for (let d = 1; d <= daysInMonth; d++) cells.push(d)
        // pad end to complete last row
        while (cells.length % 7 !== 0) cells.push(null)
        return cells
    }, [viewYear, viewMonth])

    const todayKey = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`

    const getDayKey = (day: any) =>
        day ? `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}` : null

    const selectedKey = selectedDay
        ? `${selectedDay.getFullYear()}-${String(selectedDay.getMonth() + 1).padStart(2, '0')}-${String(selectedDay.getDate()).padStart(2, '0')}`
        : null

    const selectedEvents = selectedKey ? (dayMap[selectedKey] || { trials: [], dues: [] }) : null

    const handleDayClick = (day: any) => {
        if (!day) return
        const dt = new Date(viewYear, viewMonth, day)
        if (selectedDay && getDayKey(day) === selectedKey) {
            setSelectedDay(null) // toggle off
        } else {
            setSelectedDay(dt)
        }
    }

    // Summary counts for the month
    const monthStats = useMemo(() => {
        const prefix = `${viewYear}-${String(viewMonth + 1).padStart(2, '0')}-`
        let trials = 0, dues = 0
        Object.entries(dayMap).forEach(([k, v]: any) => {
            if (k.startsWith(prefix)) { trials += v.trials.length; dues += v.dues.length }
        })
        return { trials, dues }
    }, [dayMap, viewYear, viewMonth])

    return (
        <div>
            {/* Header */}
            <div className="flex items-center justify-between mb-4">
                <div>
                    <h2 className="text-lg font-bold text-white">
                        {MONTHS[viewMonth]} {viewYear}
                    </h2>
                    {(monthStats.trials > 0 || monthStats.dues > 0) && (
                        <p className="text-xs text-emerald-300 mt-0.5">
                            {monthStats.trials > 0 && <span className="text-purple-400">{monthStats.trials} trial{monthStats.trials !== 1 ? 's' : ''}</span>}
                            {monthStats.trials > 0 && monthStats.dues > 0 && <span className="text-emerald-400 mx-1">·</span>}
                            {monthStats.dues > 0 && <span className="text-orange-400">{monthStats.dues} due</span>}
                            <span className="text-emerald-400"> this month</span>
                        </p>
                    )}
                </div>
                <div className="flex gap-1.5 items-center">
                    <button
                        onClick={goToday}
                        className="text-xs font-bold text-lime-300 px-3 py-1.5 bg-emerald-900/30 rounded-xl border border-emerald-800/30 hover:border-emerald-600/50 hover:text-emerald-100 transition"
                    >
                        Today
                    </button>
                    <button onClick={prevMonth} className="w-8 h-8 flex items-center justify-center bg-emerald-900/30 rounded-xl border border-emerald-800/30 hover:border-emerald-600/50 text-lime-300 hover:text-emerald-100 transition text-sm">‹</button>
                    <button onClick={nextMonth} className="w-8 h-8 flex items-center justify-center bg-emerald-900/30 rounded-xl border border-emerald-800/30 hover:border-emerald-600/50 text-lime-300 hover:text-emerald-100 transition text-sm">›</button>
                </div>
            </div>

            {/* Legend */}
            <div className="flex gap-4 mb-3">
                <div className="flex items-center gap-1.5">
                    <div className="w-2.5 h-2.5 rounded-full bg-purple-500" />
                    <span className="text-[11px] text-lime-300">Trial</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <div className="w-2.5 h-2.5 rounded-full bg-orange-400" />
                    <span className="text-[11px] text-lime-300">Due Date</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <div className="w-2.5 h-2.5 rounded-full bg-lime-300" />
                    <span className="text-[11px] text-lime-300">Today</span>
                </div>
            </div>

            {/* Day-of-week headers */}
            <div className="grid grid-cols-7 mb-1">
                {DAYS.map(d => (
                    <div key={d} className="text-center text-[10px] font-bold text-emerald-400 py-1">{d}</div>
                ))}
            </div>

            {/* Calendar grid */}
            <div className="grid grid-cols-7 gap-0.5">
                {calendarDays.map((day, idx) => {
                    const dayKey = getDayKey(day)
                    const events = dayKey ? dayMap[dayKey] : null
                    const isToday = dayKey === todayKey
                    const isSelected = dayKey && dayKey === selectedKey
                    const hasTrials = events?.trials?.length > 0
                    const hasDues = events?.dues?.length > 0

                    return (
                        <div
                            key={idx}
                            onClick={() => handleDayClick(day)}
                            className={`relative flex flex-col items-center pt-1.5 pb-2 rounded-xl transition-all min-h-[52px] ${
                                !day ? 'opacity-0 pointer-events-none' :
                                isSelected ? 'bg-lime-400/20 border border-lime-400/60 cursor-pointer' :
                                (hasTrials || hasDues) ? 'bg-emerald-900/20 border border-emerald-800/20 cursor-pointer hover:border-emerald-700/40' :
                                'cursor-pointer hover:bg-emerald-900/10'
                            }`}
                        >
                            {/* Day number */}
                            <span className={`text-xs font-bold mb-1.5 w-6 h-6 flex items-center justify-center rounded-full transition-all ${
                                isToday ? 'bg-lime-400 text-white' :
                                isSelected ? 'text-emerald-100' :
                                (hasTrials || hasDues) ? 'text-white' : 'text-emerald-300'
                            }`}>
                                {day}
                            </span>

                            {/* Event dots */}
                            <div className="flex gap-0.5 justify-center flex-wrap px-0.5">
                                {hasTrials && Array(Math.min(events.trials.length, 3)).fill(0).map((_, i) => (
                                    <div key={`t${i}`} className="w-1.5 h-1.5 rounded-full bg-purple-500 flex-shrink-0" />
                                ))}
                                {hasDues && Array(Math.min(events.dues.length, 3)).fill(0).map((_, i) => (
                                    <div key={`d${i}`} className="w-1.5 h-1.5 rounded-full bg-orange-400 flex-shrink-0" />
                                ))}
                            </div>
                        </div>
                    )
                })}
            </div>

            {/* Day detail panel */}
            {selectedDay && selectedEvents && (selectedEvents.trials.length > 0 || selectedEvents.dues.length > 0) && (
                <div className="mt-4 bg-emerald-950/40 border border-emerald-800/40 rounded-2xl overflow-hidden">
                    <div className="flex justify-between items-center px-4 py-3 border-b border-emerald-800/30">
                        <p className="text-sm font-bold text-white">
                            {selectedDay.toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'long' })}
                        </p>
                        <button onClick={() => setSelectedDay(null)} className="text-emerald-300 hover:text-lime-300 text-xl leading-none">×</button>
                    </div>

                    <div className="p-4 space-y-4">
                        {selectedEvents.trials.length > 0 && (
                            <div>
                                <p className="text-xs font-bold text-purple-400 uppercase mb-2">
                                    📏 Trials ({selectedEvents.trials.length})
                                </p>
                                <div className="space-y-2">
                                    {selectedEvents.trials.map((o: any) => (
                                        <EventCard key={o.id} order={o} type="trial" />
                                    ))}
                                </div>
                            </div>
                        )}

                        {selectedEvents.dues.length > 0 && (
                            <div>
                                <p className="text-xs font-bold text-orange-400 uppercase mb-2">
                                    📦 Deliveries Due ({selectedEvents.dues.length})
                                </p>
                                <div className="space-y-2">
                                    {selectedEvents.dues.map((o: any) => (
                                        <EventCard key={o.id} order={o} type="due" />
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                </div>
            )}

            {selectedDay && selectedEvents && selectedEvents.trials.length === 0 && selectedEvents.dues.length === 0 && (
                <div className="mt-4 bg-emerald-950/20 border border-emerald-800/20 rounded-2xl px-4 py-6 text-center">
                    <p className="text-sm text-emerald-400">
                        No trials or deliveries on {selectedDay.toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}
                    </p>
                </div>
            )}

            {/* Upcoming events below calendar if nothing selected */}
            {!selectedDay && <UpcomingList orders={orders} dayMap={dayMap} todayKey={todayKey} />}
        </div>
    )
}

function EventCard({ order, type }: any) {
    const label = getGarmentLabel(order)
    const isPurple = type === 'trial'
    return (
        <div className={`flex justify-between items-center rounded-xl px-3 py-2.5 border ${
            isPurple ? 'bg-purple-900/20 border-purple-700/30' : 'bg-orange-900/15 border-orange-700/25'
        }`}>
            <div>
                <p className="text-sm font-semibold text-white">{order.customerName}</p>
                <p className="text-xs text-lime-300">{label}</p>
                {order.phone && <p className="text-xs text-emerald-400 mt-0.5">{order.phone}</p>}
            </div>
            <div className="text-right">
                <span className={`text-[10px] font-bold px-2 py-0.5 rounded-full ${
                    isPurple ? 'bg-purple-500/20 text-purple-300' : 'bg-orange-500/20 text-orange-300'
                }`}>
                    {order.unifiedCheckout ? orderStitchingStatus(order.status, order.garments) : order.status}
                </span>
                {parseFloat(order.balanceDue) > 0 && (
                    <p className="text-xs text-orange-400 font-semibold mt-1">₹{parseFloat(order.balanceDue).toLocaleString('en-IN')} due</p>
                )}
            </div>
        </div>
    )
}

function UpcomingList({ orders, dayMap, todayKey }: any) {
    // Next 14 days with events
    const items = useMemo(() => {
        const result: any[] = []
        const today = new Date()
        for (let i = 0; i < 30; i++) {
            const d = new Date(today)
            d.setDate(today.getDate() + i)
            const k = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
            if (dayMap[k] && (dayMap[k].trials.length > 0 || dayMap[k].dues.length > 0)) {
                result.push({ key: k, date: d, events: dayMap[k] })
            }
            if (result.length >= 8) break
        }
        return result
    }, [dayMap])

    if (items.length === 0) return (
        <div className="mt-5 text-center py-10 text-emerald-400">
            <p className="text-3xl mb-2">📅</p>
            <p className="text-sm font-medium">No upcoming trials or deliveries.</p>
            <p className="text-xs mt-1 text-emerald-200">Add trial and due dates when creating or editing orders.</p>
        </div>
    )

    return (
        <div className="mt-5">
            <p className="text-xs font-bold text-lime-300 uppercase mb-3">Upcoming — next 30 days</p>
            <div className="space-y-2">
                {items.map(({ key, date, events }) => {
                    const isToday = key === todayKey
                    return (
                        <div key={key} className={`border rounded-2xl overflow-hidden ${isToday ? 'border-lime-400/50' : 'border-emerald-800/30'}`}>
                            <div className={`flex items-center gap-3 px-4 py-2.5 ${isToday ? 'bg-lime-400/15' : 'bg-emerald-900/20'}`}>
                                <div className="text-center min-w-[36px]">
                                    <p className="text-[10px] text-emerald-300 uppercase leading-none">{date.toLocaleDateString('en-IN', { weekday: 'short' })}</p>
                                    <p className={`text-lg font-bold leading-tight ${isToday ? 'text-lime-300' : 'text-white'}`}>
                                        {date.getDate()}
                                    </p>
                                    <p className="text-[9px] text-emerald-400 uppercase leading-none">{date.toLocaleDateString('en-IN', { month: 'short' })}</p>
                                </div>
                                <div className="flex-1 min-w-0">
                                    {events.trials.length > 0 && (
                                        <p className="text-xs text-purple-300 truncate">
                                            📏 {events.trials.map((o: any) => o.customerName).join(', ')}
                                        </p>
                                    )}
                                    {events.dues.length > 0 && (
                                        <p className="text-xs text-orange-300 truncate">
                                            📦 {events.dues.map((o: any) => o.customerName).join(', ')}
                                        </p>
                                    )}
                                </div>
                                <div className="flex gap-1 flex-shrink-0">
                                    {events.trials.length > 0 && (
                                        <span className="text-[10px] font-bold bg-purple-500/20 text-purple-300 px-1.5 py-0.5 rounded-full">{events.trials.length}</span>
                                    )}
                                    {events.dues.length > 0 && (
                                        <span className="text-[10px] font-bold bg-orange-500/20 text-orange-300 px-1.5 py-0.5 rounded-full">{events.dues.length}</span>
                                    )}
                                </div>
                            </div>
                        </div>
                    )
                })}
            </div>
        </div>
    )
}
