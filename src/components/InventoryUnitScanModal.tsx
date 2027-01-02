'use client'

import { X } from 'lucide-react'
import StockScanResult from './StockScanResult'

type InventoryUnit = {
  product_id?: string | null
  barcode: string
  item_name: string
  unit_type: string
  size?: string | null
  sku?: string | null
  status: string
  location_type: string
  location_name?: string | null
  current_quantity: number
  unit_of_measure: string
}

type InventoryEvent = {
  event_type: string
  occurred_at: string
  from_location_name?: string | null
  to_location_name?: string | null
  reference_type?: string | null
  reference_id?: string | null
  order_number?: string | null
  customer_name?: string | null
  reference_label?: string | null
}

export default function InventoryUnitScanModal({
  barcode,
  unit,
  events,
  onClose,
}: {
  barcode: string
  unit: InventoryUnit | null
  events: InventoryEvent[]
  onClose: () => void
}) {
  if (unit?.product_id) return <StockScanResult unit={unit} productId={unit.product_id} events={events} onClose={onClose} />
  return (
    <div className="fixed inset-0 z-[210] flex items-center justify-center p-4">
      <div className="absolute inset-0 bg-black/75" onClick={onClose} />
      <div className="relative w-full max-w-md max-h-[90vh] overflow-y-auto rounded-2xl bg-gray-900 border border-lime-400/40 p-5 shadow-2xl">
        <button onClick={onClose} className="absolute right-3 top-3 rounded-full bg-gray-800 p-2 text-white" aria-label="Close barcode result">
          <X className="h-5 w-5" />
        </button>
        {unit ? (
          <>
            <p className="text-xs font-bold uppercase tracking-wide text-lime-300">Physical unit found</p>
            <h2 className="mt-1 pr-8 text-xl font-bold text-white">{unit.item_name}</h2>
            <p className="mt-1 break-all font-mono text-xs text-gray-400">{unit.barcode}</p>
            <div className="mt-4 grid grid-cols-2 gap-2 text-sm">
              <div className="rounded-xl bg-gray-800 p-3"><p className="text-xs text-gray-400">Status</p><p className="font-bold capitalize text-white">{unit.status.replaceAll('_', ' ')}</p></div>
              <div className="rounded-xl bg-gray-800 p-3"><p className="text-xs text-gray-400">Location</p><p className="font-bold text-white">{unit.location_name || unit.location_type}</p></div>
              <div className="rounded-xl bg-gray-800 p-3"><p className="text-xs text-gray-400">Size / SKU</p><p className="font-bold text-white">{unit.size || 'Free'}{unit.sku ? ` / ${unit.sku}` : ''}</p></div>
              <div className="rounded-xl bg-gray-800 p-3"><p className="text-xs text-gray-400">Quantity</p><p className="font-bold text-white">{unit.current_quantity} {unit.unit_of_measure}</p></div>
            </div>
            <h3 className="mt-5 text-sm font-bold text-white">Movement history</h3>
            {events.length ? (
              <div className="mt-2 space-y-2">
                {events.slice(0, 8).map((event, index) => (
                  <div key={`${event.occurred_at}-${index}`} className="rounded-xl border border-gray-800 bg-gray-950/60 p-3 text-xs">
                    <div className="flex justify-between gap-3"><span className="font-bold capitalize text-lime-300">{event.event_type.replaceAll('_', ' ')}</span><span className="text-gray-500">{new Date(event.occurred_at).toLocaleString()}</span></div>
                    <p className="mt-1 text-gray-400">{event.from_location_name || 'Created'} {event.to_location_name ? `-> ${event.to_location_name}` : ''}</p>
                    {(event.customer_name || event.order_number) ? <p className="mt-1 font-semibold text-lime-200">{event.event_type === 'sold' && event.customer_name ? `Sold to ${event.customer_name}` : event.customer_name}{event.order_number ? `${event.customer_name ? ' · ' : ''}Order ${event.order_number}` : ''}</p> : event.event_type === 'sold' ? <p className="mt-1 text-amber-300">Customer / order number not recorded for this sale</p> : event.reference_label ? <p className="mt-1 text-gray-500">{event.reference_label}</p> : null}
                  </div>
                ))}
              </div>
            ) : <p className="mt-2 text-xs text-gray-500">No movement events recorded yet.</p>}
          </>
        ) : (
          <>
            <p className="text-xs font-bold uppercase tracking-wide text-red-300">Barcode not found</p>
            <h2 className="mt-1 text-xl font-bold text-white">No physical unit matched</h2>
            <p className="mt-2 break-all rounded-xl bg-gray-950 p-3 font-mono text-xs text-gray-400">{barcode}</p>
            <p className="mt-3 text-sm text-gray-400">This barcode may be from the old SKU system, or the unit has not been created in the physical ledger yet.</p>
          </>
        )}
        <button onClick={onClose} className="mt-5 w-full rounded-xl bg-gray-700 py-3 text-sm font-bold text-white">Close</button>
      </div>
    </div>
  )
}
