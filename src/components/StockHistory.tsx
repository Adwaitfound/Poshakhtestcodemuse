'use client'

import { useCallback, useEffect, useState } from 'react'
import { RefreshCw, Search, Truck, X } from 'lucide-react'

type HistoryEvent = {
  id: string; eventType: string; occurredAt: string; barcode: string | null; itemName: string; size: string | null
  currentStatus: string | null; currentLocation: string | null; from: string | null; to: string | null
  quantityDelta: number | null; reference: string | null; orderNumber: string | null; customerName: string | null; performedBy: string | null; reason: string | null
}
type TransitUnit = { barcode: string; itemName: string; size: string | null; destination: string | null }

const EVENT_LABELS: Record<string, string> = {
  created: 'Added', received: 'Received', transfer_out: 'Sent', transfer_in: 'Received transfer', location_move: 'Moved',
  rack_in: 'On rack', rack_out: 'Off rack', reserve: 'Reserved', release: 'Released', packed: 'Packed', dispatched: 'Dispatched',
  sold: 'Sold', return_received: 'Returned', inspection_passed: 'Inspection passed', inspection_failed: 'Inspection failed',
  quantity_adjustment: 'Quantity changed', damaged: 'Damaged', lost: 'Removed / lost', found: 'Found', finished: 'Finished', label_reprinted: 'Label reprinted',
}
const EVENT_COLORS: Record<string, string> = {
  created: 'text-lime-300', received: 'text-lime-300', transfer_in: 'text-lime-300', transfer_out: 'text-sky-300', location_move: 'text-sky-300',
  sold: 'text-amber-300', dispatched: 'text-amber-300', lost: 'text-red-300', damaged: 'text-red-300', quantity_adjustment: 'text-orange-300',
}
const LOCATIONS: Array<[string, string]> = [['', 'All locations'], ['online', 'Online Warehouse'], ['fc', 'Poshakh FC'], ['br', 'Poshakh BR'], ['fba', 'Amazon FBA'], ['franchise', 'Archived locations (history only)']]
const FIELD = 'min-h-11 min-w-0 rounded-lg border border-gray-700 bg-gray-900 px-3 text-sm text-white'

export default function StockHistory() {
  const [search, setSearch] = useState('')
  const [appliedSearch, setAppliedSearch] = useState('')
  const [eventType, setEventType] = useState('')
  const [location, setLocation] = useState('')
  const [fromDate, setFromDate] = useState('')
  const [toDate, setToDate] = useState('')
  const [events, setEvents] = useState<HistoryEvent[]>([])
  const [inTransit, setInTransit] = useState<TransitUnit[]>([])
  const [hasMore, setHasMore] = useState(false)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')

  const load = useCallback(async (offset = 0) => {
    setLoading(true)
    setError('')
    const params = new URLSearchParams()
    if (appliedSearch) params.set('q', appliedSearch)
    if (eventType) params.set('event', eventType)
    if (location) params.set('location', location)
    if (fromDate) params.set('from', `${fromDate}T00:00:00`)
    if (toDate) params.set('to', `${toDate}T23:59:59.999`)
    if (offset) params.set('offset', String(offset))
    try {
      const response = await fetch(`/api/inventory/history?${params}`, { credentials: 'include', cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load stock history')
      setEvents(previous => offset ? [...previous, ...result.events] : result.events)
      setInTransit(result.inTransit || [])
      setHasMore(Boolean(result.hasMore))
    } catch (failure) {
      setError((failure as Error).message)
    } finally {
      setLoading(false)
    }
  }, [appliedSearch, eventType, location, fromDate, toDate])

  useEffect(() => { void load() }, [load])

  const showPiece = (barcode: string | null) => {
    if (!barcode) return
    setSearch(barcode)
    setAppliedSearch(barcode)
  }
  const clearFilters = () => { setSearch(''); setAppliedSearch(''); setEventType(''); setLocation(''); setFromDate(''); setToDate('') }
  const filtered = Boolean(appliedSearch || eventType || location || fromDate || toDate)

  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between gap-3">
        <div><h2 className="text-xl font-bold text-white">Stock History</h2><p className="text-xs text-gray-400">Every add, transfer, receipt, sale and correction across all locations.</p></div>
        <button type="button" title="Refresh" aria-label="Refresh history" disabled={loading} onClick={() => void load()} className="flex h-11 w-11 items-center justify-center text-gray-300 disabled:opacity-50"><RefreshCw className={`h-5 w-5 ${loading ? 'animate-spin' : ''}`} /></button>
      </div>

      {inTransit.length > 0 && (
        <section className="rounded-lg border border-sky-800 bg-sky-950/30 p-3">
          <h3 className="mb-2 flex items-center gap-2 text-sm font-bold text-sky-200"><Truck className="h-4 w-4" />{inTransit.length} in transit, waiting to be received</h3>
          <div className="space-y-1">{inTransit.map(unit => (
            <button key={unit.barcode} type="button" onClick={() => showPiece(unit.barcode)} className="flex w-full flex-wrap items-center justify-between gap-x-3 py-1 text-left text-xs text-sky-100 hover:text-white">
              <span className="font-semibold">{unit.itemName}{unit.size ? ` · ${unit.size}` : ''}</span><span>→ {unit.destination}</span>
            </button>
          ))}</div>
        </section>
      )}

      <form onSubmit={event => { event.preventDefault(); setAppliedSearch(search.trim()) }} className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-5">
        <div className="flex gap-2 sm:col-span-2">
          <input aria-label="Search barcode or item" value={search} onChange={event => setSearch(event.target.value)} placeholder="Barcode or item name" className={`${FIELD} flex-1`} />
          <button type="submit" title="Search" aria-label="Search" className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-lime-400 text-emerald-950"><Search className="h-4 w-4" /></button>
        </div>
        <select aria-label="Event type" value={eventType} onChange={event => setEventType(event.target.value)} className={FIELD}><option value="">All activity</option>{Object.entries(EVENT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        <select aria-label="Location" value={location} onChange={event => setLocation(event.target.value)} className={FIELD}>{LOCATIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}</select>
        <div className="flex gap-2"><input aria-label="From date" type="date" value={fromDate} onChange={event => setFromDate(event.target.value)} className={`${FIELD} flex-1`} /><input aria-label="To date" type="date" value={toDate} onChange={event => setToDate(event.target.value)} className={`${FIELD} flex-1`} /></div>
      </form>
      {filtered && <button type="button" onClick={clearFilters} className="flex min-h-11 items-center gap-1 text-sm font-bold text-lime-300"><X className="h-4 w-4" />Clear filters</button>}

      {error && <p role="alert" className="rounded-lg border border-red-800 p-3 text-sm text-red-200">{error}</p>}
      {!loading && !error && events.length === 0 && <p className="py-10 text-center text-sm text-gray-400">No stock activity matches these filters.</p>}

      <ol className="divide-y divide-gray-800 rounded-lg border border-gray-800">
        {events.map(event => (
          <li key={event.id} className="grid grid-cols-1 gap-1 p-3 sm:grid-cols-[9rem_1fr_auto] sm:gap-4">
            <time dateTime={event.occurredAt} className="text-xs text-gray-400">{new Date(event.occurredAt).toLocaleString('en-IN', { day: 'numeric', month: 'short', year: '2-digit', hour: 'numeric', minute: '2-digit' })}</time>
            <div className="min-w-0">
              <p className="text-sm"><span className={`font-bold ${EVENT_COLORS[event.eventType] || 'text-gray-200'}`}>{EVENT_LABELS[event.eventType] || event.eventType}</span> <span className="font-semibold text-white">{event.itemName}{event.size ? ` · ${event.size}` : ''}</span>{event.quantityDelta ? <span className="text-gray-400"> ({event.quantityDelta > 0 ? '+' : ''}{event.quantityDelta})</span> : null}</p>
              {(event.from || event.to) && <p className="text-xs text-gray-300">{event.from || '—'}{event.to && event.to !== event.from ? ` → ${event.to}` : ''}</p>}
              {(event.customerName || event.orderNumber) && <p className="break-words text-sm font-semibold text-white">{event.eventType === 'sold' && event.customerName ? `Sold to ${event.customerName}` : event.customerName}{event.orderNumber ? `${event.customerName ? ' · ' : ''}Order ${event.orderNumber}` : ''}</p>}
              {(event.reason || (event.reference && !event.customerName && !event.orderNumber)) && <p className="break-words text-xs text-gray-500">{[event.reason, !event.customerName && !event.orderNumber ? event.reference : null].filter(Boolean).join(' · ')}</p>}
              {event.barcode && <button type="button" onClick={() => showPiece(event.barcode)} title="Show this piece's full history" className="break-all text-left text-xs text-lime-300/80 hover:text-lime-200">{event.barcode}</button>}
            </div>
            <div className="text-xs text-gray-400 sm:text-right">
              {event.performedBy && <p>by {event.performedBy}</p>}
              {event.currentStatus && <p>Now: {event.currentStatus.replace(/_/g, ' ')}{event.currentLocation ? ` · ${event.currentLocation}` : ''}</p>}
            </div>
          </li>
        ))}
      </ol>
      {hasMore && <button type="button" disabled={loading} onClick={() => void load(events.length)} className="min-h-11 w-full rounded-lg border border-gray-700 text-sm font-bold text-gray-200 disabled:opacity-50">{loading ? 'Loading...' : 'Load older activity'}</button>}
    </div>
  )
}
