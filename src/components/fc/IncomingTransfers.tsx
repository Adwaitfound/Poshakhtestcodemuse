'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { createUuid } from '@/lib/create-uuid'
import { createReadPollingPolicy } from '@/lib/read-polling'

type Incoming = { barcode: string; itemName: string; size: string | null; quantity: number; unit: string | null; from: string | null; sentBy: string | null; sentAt: string }

export default function IncomingTransfers({ storeId, onReceived }: { storeId: 'fc' | 'br'; onReceived: () => void }) {
  const [items, setItems] = useState<Incoming[]>([])
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [loading, setLoading] = useState(true)
  const requestVersion = useRef(0)
  const receiving = useRef(false)
  const refresh = useRef<(force?: boolean) => void>(() => {})
  const storeName = storeId === 'fc' ? 'Poshakh FC' : 'Poshakh BR'

  const load = useCallback(async () => {
    const response = await fetch(`/api/inventory/incoming?store=${storeId}`, { credentials: 'include', cache: 'no-store' })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(result.error || 'Could not load incoming stock')
    return (result.incoming || []) as Incoming[]
  }, [storeId])

  useEffect(() => {
    let active = true
    let pending = false
    const polling = createReadPollingPolicy(30000)
    setItems([]); setError(''); setMessage(''); setBusy(''); setLoading(true)
    receiving.current = false
    const reload = async (force = false) => {
      if (!active || pending || receiving.current) return
      if (!force && !polling.start(document.visibilityState === 'visible')) return
      pending = true
      const version = ++requestVersion.current
      setLoading(true)
      try {
        const rows = await load()
        polling.success()
        if (active && version === requestVersion.current) {
          setItems(rows)
          setError('')
        }
      } catch (failure) {
        polling.failure()
        if (active && version === requestVersion.current) setError((failure as Error).message)
      } finally {
        pending = false
        if (active) setLoading(false)
      }
    }
    refresh.current = force => { void reload(force) }
    void reload(true)
    const check = () => { void reload() }
    const timer = window.setInterval(check, 5000)
    window.addEventListener('focus', check)
    document.addEventListener('visibilitychange', check)
    return () => {
      active = false
      requestVersion.current += 1
      window.clearInterval(timer)
      window.removeEventListener('focus', check)
      document.removeEventListener('visibilitychange', check)
    }
  }, [load])

  const receive = async (barcodes: string[]) => {
    if (receiving.current) return
    receiving.current = true
    const version = ++requestVersion.current
    setBusy(barcodes.length === 1 ? barcodes[0] : 'all')
    setError(''); setMessage('')
    try {
      const response = await fetch('/api/inventory/operations', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'receive', operationId: createUuid(), barcodes, locationType: storeId, locationId: null, reason: '', reference: '', quantity: null }),
      })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Could not receive stock')
      if (version !== requestVersion.current) return
      const receivedBarcodes = new Set(barcodes)
      setItems(current => current.filter(item => !receivedBarcodes.has(item.barcode)))
      setMessage(`${barcodes.length} item${barcodes.length === 1 ? '' : 's'} received at ${storeName} and added to sellable physical inventory.`)
      onReceived()
    } catch (failure) {
      if (version === requestVersion.current) setError((failure as Error).message)
    } finally {
      if (version === requestVersion.current) {
        receiving.current = false
        setBusy('')
      }
    }
  }

  return (
    <section aria-label={`Incoming stock for ${storeName}`} className="mb-4 rounded-xl border border-amber-700/60 bg-amber-950/20 p-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-bold text-amber-200">Receive stock · {storeName} · {items.length}</h3>
        <button type="button" aria-label="Refresh incoming stock" title="Refresh incoming stock" disabled={loading || Boolean(busy)} onClick={() => refresh.current(true)} className="flex h-10 w-10 items-center justify-center rounded-lg border border-amber-700 text-amber-200 disabled:opacity-50"><RefreshCw size={18} className={loading ? 'animate-spin' : ''} /></button>
        {items.length > 1 && <button type="button" disabled={Boolean(busy)} onClick={() => void receive(items.map(item => item.barcode))} className="min-h-10 rounded-lg bg-lime-400 px-3 text-xs font-bold text-emerald-950 disabled:opacity-50">{busy === 'all' ? 'Receiving…' : 'Receive all'}</button>}
      </div>
      <p className="mt-2 text-xs text-amber-100/80">Sent stock has left its source inventory. Confirm physical receipt here to add it to this store's sellable stock.</p>
      {loading && <p role="status" className="mt-2 text-xs text-amber-100/80">Checking incoming stock...</p>}
      {!loading && !items.length && !error && <p className="mt-2 text-xs text-amber-100/80">No stock awaiting receipt at {storeName}.</p>}
      {error && <p role="alert" className="mt-2 text-xs text-red-300">{error}</p>}
      {message && <p role="status" className="mt-2 text-xs text-lime-300">{message}</p>}
      <ul className="mt-2 divide-y divide-amber-900/40">
        {items.map(item => (
          <li key={item.barcode} className="flex flex-wrap items-center justify-between gap-2 py-2">
            <div className="min-w-0">
              <p className="break-words text-sm font-semibold text-white">{item.itemName}</p>
              <p className="text-[11px] text-amber-100/80">{item.size && item.size !== 'quantity' ? `${item.size} · ` : ''}{item.quantity} {['metre', 'meter', 'm'].includes(String(item.unit)) ? 'm' : 'pc'} · from {item.from || 'another location'}{item.sentBy ? ` by ${item.sentBy}` : ''} · {new Date(item.sentAt).toLocaleDateString()}</p>
              <p className="break-all font-mono text-[10px] text-amber-100/60">{item.barcode}</p>
            </div>
            <button type="button" disabled={Boolean(busy)} onClick={() => void receive([item.barcode])} className="min-h-10 rounded-lg border border-lime-400 px-3 text-xs font-bold text-lime-300 disabled:opacity-50">{busy === item.barcode ? 'Receiving…' : 'Receive'}</button>
          </li>
        ))}
      </ul>
    </section>
  )
}
