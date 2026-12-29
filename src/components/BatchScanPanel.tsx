'use client'
import { useState, useRef, useEffect } from 'react'
import { PLATFORMS, PLATFORM_COLORS } from '@/lib/utils'

export interface BatchScanEntry {
    orderNumber: string
    customerName: string
    status: 'created' | 'duplicate' | 'error'
    platform?: string
    sellingPrice?: string | number
    error?: string
}

interface BatchScanPanelProps {
    active: boolean
    scannedOrders: BatchScanEntry[]
    onToggle: () => void
    onClear: () => void
    onRemove: (idx: number) => void
    selectedPlatform: string
    onPlatformChange: (p: string) => void
}

export default function BatchScanPanel({
    active,
    scannedOrders,
    onToggle,
    onClear,
    onRemove,
    selectedPlatform,
    onPlatformChange,
}: BatchScanPanelProps) {
    const [expanded, setExpanded] = useState(true)
    const listRef = useRef<HTMLDivElement>(null)

    // Auto-scroll to bottom
    useEffect(() => {
        if (listRef.current && scannedOrders.length > 0) {
            listRef.current.scrollTop = listRef.current.scrollHeight
        }
    }, [scannedOrders.length])

    const created = scannedOrders.filter(o => o.status === 'created').length
    const duplicates = scannedOrders.filter(o => o.status === 'duplicate').length
    const errors = scannedOrders.filter(o => o.status === 'error').length

    if (!active) {
        return (
            <button
                onClick={onToggle}
                className="fixed bottom-24 right-4 z-40 hidden lg:flex bg-[#141414] border border-white/15 hover:bg-black text-white px-4 py-3 rounded-full shadow-2xl items-center gap-2 transition-all active:scale-95"
            >
                <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
                    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 4v1m6 11h2m-6 0h-2v4m0-11v3m0 0h.01M12 12h4.01M16 20h4M4 12h4m12 0h.01M5 8h2a1 1 0 001-1V5a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1zm12 0h2a1 1 0 001-1V5a1 1 0 00-1-1h-2a1 1 0 00-1 1v2a1 1 0 001 1zM5 20h2a1 1 0 001-1v-2a1 1 0 00-1-1H5a1 1 0 00-1 1v2a1 1 0 001 1z" />
                </svg>
                <span className="font-bold text-sm">Batch Scan</span>
            </button>
        )
    }

    return (
        <div className="fixed bottom-28 right-3 left-3 sm:left-auto sm:right-4 sm:w-96 z-[55]">
            {/* Header */}
            <div className="bg-[#141414] text-white rounded-t-[28px] border border-white/15 border-b-0 px-4 py-3 flex items-center justify-between shadow-2xl">
                <div className="flex items-center gap-2">
                    <div className="w-3 h-3 bg-green-400 rounded-full animate-pulse" />
                    <span className="font-bold text-sm">Batch Scan Mode</span>
                    <span className="bg-white/10 text-xs px-2 py-0.5 rounded-full font-mono">
                        {scannedOrders.length} scanned
                    </span>
                </div>
                <div className="flex items-center gap-2">
                    <button onClick={() => setExpanded(!expanded)} className="text-white/70 hover:text-white p-1">
                        <svg className={`w-5 h-5 transition-transform ${expanded ? '' : 'rotate-180'}`} fill="none" stroke="currentColor" viewBox="0 0 24 24">
                            <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
                        </svg>
                    </button>
                    <button
                        onClick={onToggle}
                        className="bg-red-500 hover:bg-red-600 text-white text-xs px-3 py-1 rounded-lg font-bold"
                    >
                        Stop
                    </button>
                </div>
            </div>

            {expanded && (
                <div className="bg-[#141414] border border-white/15 border-t-0 rounded-b-[28px] shadow-2xl">
                    {/* Platform selector */}
                    <div className="px-4 py-2.5 border-b border-gray-700">
                        <p className="text-[10px] text-gray-500 uppercase font-bold mb-1.5">Platform (auto-detect or pick)</p>
                        <div className="flex gap-1.5 flex-wrap">
                            <button
                                onClick={() => onPlatformChange('auto')}
                                className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${selectedPlatform === 'auto' ? 'bg-purple-500 text-white' : 'bg-gray-800 text-gray-400 hover:text-white'}`}
                            >
                                🤖 Auto
                            </button>
                            {PLATFORMS.map(p => {
                                const c = PLATFORM_COLORS[p]
                                return (
                                    <button
                                        key={p}
                                        onClick={() => onPlatformChange(p)}
                                        className={`px-2.5 py-1 rounded-lg text-[11px] font-bold transition-all ${selectedPlatform === p ? `${c.chip} ${c.chipText}` : 'bg-gray-800 text-gray-400 hover:text-white'}`}
                                    >
                                        {c.emoji} {p}
                                    </button>
                                )
                            })}
                        </div>
                    </div>

                    {/* Status bar */}
                    <div className="px-4 py-2 flex items-center gap-3 text-xs border-b border-gray-700">
                        {created > 0 && (
                            <span className="flex items-center gap-1 text-green-400">
                                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                                {created} created
                            </span>
                        )}
                        {duplicates > 0 && (
                            <span className="flex items-center gap-1 text-yellow-400">
                                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M8.257 3.099c.765-1.36 2.722-1.36 3.486 0l5.58 9.92c.75 1.334-.213 2.98-1.742 2.98H4.42c-1.53 0-2.493-1.646-1.743-2.98l5.58-9.92zM11 13a1 1 0 11-2 0 1 1 0 012 0zm-1-8a1 1 0 00-1 1v3a1 1 0 002 0V6a1 1 0 00-1-1z" clipRule="evenodd" /></svg>
                                {duplicates} dup{duplicates > 1 ? 's' : ''}
                            </span>
                        )}
                        {errors > 0 && (
                            <span className="flex items-center gap-1 text-red-400">
                                <svg className="w-3.5 h-3.5" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                                {errors} error{errors > 1 ? 's' : ''}
                            </span>
                        )}
                        {scannedOrders.length === 0 && (
                            <span className="text-gray-400 italic">Scan QR codes on packing slips…</span>
                        )}
                        {scannedOrders.length > 0 && (
                            <button
                                onClick={onClear}
                                className="ml-auto text-gray-500 hover:text-red-400 text-xs underline"
                            >
                                Clear all
                            </button>
                        )}
                    </div>

                    {/* Scanned orders list */}
                    <div ref={listRef} className="max-h-60 overflow-y-auto divide-y divide-gray-800">
                        {scannedOrders.map((order, idx) => (
                            <div
                                key={idx}
                                className={`px-4 py-2.5 flex items-center gap-3 ${
                                    order.status === 'created' ? 'bg-green-900/20' :
                                    order.status === 'duplicate' ? 'bg-yellow-900/20' :
                                    'bg-red-900/20'
                                }`}
                            >
                                <div className={`w-7 h-7 rounded-full flex items-center justify-center flex-shrink-0 ${
                                    order.status === 'created' ? 'bg-green-500' :
                                    order.status === 'duplicate' ? 'bg-yellow-500' :
                                    'bg-red-500'
                                }`}>
                                    {order.status === 'created' && (
                                        <svg className="w-4 h-4 text-white" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M16.707 5.293a1 1 0 010 1.414l-8 8a1 1 0 01-1.414 0l-4-4a1 1 0 011.414-1.414L8 12.586l7.293-7.293a1 1 0 011.414 0z" clipRule="evenodd" /></svg>
                                    )}
                                    {order.status === 'duplicate' && <span className="text-white font-bold text-xs">!</span>}
                                    {order.status === 'error' && (
                                        <svg className="w-4 h-4 text-white" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                                    )}
                                </div>
                                <div className="flex-1 min-w-0">
                                    <div className="flex items-center gap-2">
                                        <span className="text-white font-mono font-bold text-sm">{order.orderNumber || '—'}</span>
                                        <span className={`text-[10px] px-1.5 py-0.5 rounded font-bold uppercase ${
                                            order.status === 'created' ? 'bg-green-800 text-green-300' :
                                            order.status === 'duplicate' ? 'bg-yellow-800 text-yellow-300' :
                                            'bg-red-800 text-red-300'
                                        }`}>{order.status}</span>
                                    </div>
                                    <p className="text-gray-400 text-xs truncate">
                                        {order.customerName || 'Unknown'}
                                        {order.platform && (
                                            <span className={`ml-1 text-[9px] px-1 py-0.5 rounded font-bold ${PLATFORM_COLORS[order.platform as keyof typeof PLATFORM_COLORS]?.bg || 'bg-gray-700'} ${PLATFORM_COLORS[order.platform as keyof typeof PLATFORM_COLORS]?.text || 'text-white'}`}>
                                                {order.platform}
                                            </span>
                                        )}
                                    </p>
                                </div>
                                {order.sellingPrice && (
                                    <span className="text-green-400 text-sm font-mono flex-shrink-0">₹{order.sellingPrice}</span>
                                )}
                                <button
                                    onClick={() => onRemove(idx)}
                                    className="text-gray-600 hover:text-red-400 p-1 flex-shrink-0"
                                >
                                    <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 20 20"><path fillRule="evenodd" d="M4.293 4.293a1 1 0 011.414 0L10 8.586l4.293-4.293a1 1 0 111.414 1.414L11.414 10l4.293 4.293a1 1 0 01-1.414 1.414L10 11.414l-4.293 4.293a1 1 0 01-1.414-1.414L8.586 10 4.293 5.707a1 1 0 010-1.414z" clipRule="evenodd" /></svg>
                                </button>
                            </div>
                        ))}
                    </div>
                </div>
            )}
        </div>
    )
}


