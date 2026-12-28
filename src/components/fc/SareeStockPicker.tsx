'use client'

import { useEffect, useState } from 'react'
import { createPortal } from 'react-dom'

interface Saree { id: string; name: string; price: number; barcode: string; size?: string; imageUrl: string }

export default function SareeStockPicker({ storeId, selectedBarcodes, onPick }: {
  storeId: string; selectedBarcodes: string[]; onPick: (barcode: string) => Promise<boolean>
}) {
  const [open, setOpen] = useState(false)
  const [items, setItems] = useState<Saree[]>([])
  const [search, setSearch] = useState('')
  const [loading, setLoading] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  useEffect(() => {
    if (!open) return
    const controller = new AbortController()
    setLoading(true); setError('')
    fetch(`/api/fc/discounts/sarees?storeId=${encodeURIComponent(storeId)}`, { credentials: 'include', cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load saree stock')
        if (!controller.signal.aborted) setItems(result.sarees)
      })
      .catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load saree stock') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [open, storeId])
  const available = items.filter(item => !selectedBarcodes.includes(item.barcode) && `${item.name} ${item.barcode} ${item.size || ''}`.toLowerCase().includes(search.toLowerCase()))
  return <>
    <button type="button" className="min-h-11 w-full rounded-lg border border-emerald-600 p-2 text-sm font-bold text-lime-200" onClick={() => { setOpen(true); setSearch('') }}>Choose saree from stock</button>
    {open && createPortal(<div role="dialog" aria-modal="true" aria-label="Choose sarees from stock" className="fixed inset-0 z-[100] overflow-y-auto bg-black/90 p-4">
      <div className="mx-auto max-w-lg space-y-3 rounded-xl border border-emerald-700 bg-gray-900 p-4 text-white">
        <div className="flex items-center justify-between gap-2"><h3 className="font-bold">Sarees at {storeId.toUpperCase()}</h3><button type="button" disabled={busy} className="min-h-11 px-3 text-lime-200" onClick={() => setOpen(false)}>Done</button></div>
        <p className="text-xs text-emerald-200">Choose the physical sarees the customer wants. Added pieces go straight into this bill. Apply the saree offer after adding a pair: the cheaper is free; four sarees give the two cheapest free. To replace a saree, remove it from the bill and select another.</p>
        <label className="block text-xs text-emerald-200">Find saree<input value={search} onChange={event => setSearch(event.target.value)} className="mt-1 min-h-11 w-full rounded-lg border border-emerald-700 bg-emerald-950 p-2 text-white" /></label>
        {loading && <p role="status">Loading available sarees...</p>}
        {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        {!loading && !error && !available.length && <p className="text-sm text-emerald-200">No matching unselected sarees with available physical labels and a selling price at this store.</p>}
        {!loading && available.map(item => <button key={item.barcode} type="button" disabled={busy} aria-label={`Add saree ${item.name} ${item.barcode}`} className="flex min-h-16 w-full items-center gap-3 rounded-lg border border-emerald-700 p-3 text-left disabled:opacity-50" onClick={async () => {
          setBusy(true); setError('')
          try { if (!await onPick(item.barcode)) throw new Error('This saree could not be added. Check availability and its product link, or scan another saree.') }
          catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not add saree') }
          finally { setBusy(false) }
        }}>
          <img src={item.imageUrl} alt="" className="h-14 w-14 rounded-lg object-cover" />
          <span className="min-w-0 flex-1"><span className="block break-words font-bold">{item.name}</span><span className="block text-xs text-emerald-300">{item.size || 'One size'} · {item.barcode}</span></span>
          <span className="font-bold text-lime-200">₹{item.price.toLocaleString('en-IN')}</span>
        </button>)}
      </div>
    </div>, document.body)}
  </>
}
