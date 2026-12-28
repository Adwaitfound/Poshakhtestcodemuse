'use client'

import { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'

type Guidance = { price: number; expiresAt: string; active?: boolean; revision?: number }
const dateInIndia = (date: Date) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' }).format(date)
const field = 'min-h-11 rounded-lg border border-gray-600 bg-gray-950 px-3 text-sm text-white'
const button = 'min-h-11 rounded-lg border border-emerald-700 px-3 text-xs font-bold text-lime-200 disabled:opacity-50'

export default function StockPriceGuidance({ unitId, barcode, storeId, unit, canEdit = false }: {
  unitId?: string; barcode?: string; storeId: string; unit: 'pieces' | 'metres'; canEdit?: boolean
}) {
  const [guidance, setGuidance] = useState<Guidance | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadFailed, setLoadFailed] = useState(false)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [price, setPrice] = useState('')
  const [expiry, setExpiry] = useState(() => dateInIndia(new Date(Date.now() + 30 * 86400000)))
  const retry = useRef<{ signature: string; requestId: string } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setLoadFailed(false); setError(''); setGuidance(null)
    const query = new URLSearchParams({ storeId, ...(unitId ? { unitId } : { barcode: barcode || '' }) })
    void fetch(`/api/inventory/price-guidance?${query}`, { cache: 'no-store', credentials: 'include', signal: controller.signal }).then(async response => {
      if (!response.ok && !response.headers.get('content-type')?.includes('application/json')) throw new Error('Could not load price guidance. Standard checkout prices still apply.')
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load price guidance')
      if (!controller.signal.aborted) {
        setGuidance(result.guidance)
        if (result.guidance) { setPrice(String(result.guidance.price)); setExpiry(dateInIndia(new Date(result.guidance.expiresAt))) }
      }
    }).catch(failure => { if (!controller.signal.aborted) { setLoadFailed(true); setError(failure instanceof Error ? failure.message : 'Could not load price guidance') } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [unitId, barcode, storeId])

  async function save(action: 'set' | 'clear') {
    if (!unitId) return
    const amount = Number(price)
    if (action === 'set' && (!price.trim() || !Number.isFinite(amount) || amount < 0 || !/^\d{4}-\d{2}-\d{2}$/.test(expiry))) {
      setError('Enter a valid price and expiry date')
      return
    }
    const end = action === 'set' ? new Date(`${expiry}T23:59:59.999+05:30`) : null
    if (end && !Number.isFinite(end.getTime())) { setError('Enter a valid expiry date'); return }
    const payload = { action, unitId, expectedRevision: guidance?.revision || 0,
      ...(action === 'set' ? { price: amount, expiresAt: end!.toISOString() } : {}) }
    const signature = JSON.stringify(payload)
    if (!retry.current || retry.current.signature !== signature) retry.current = { signature, requestId: createUuid() }
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/inventory/price-guidance', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, requestId: retry.current.requestId }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Price guidance was not saved')
      setGuidance(result.guidance); retry.current = null
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save price guidance') }
    finally { setBusy(false) }
  }
  const visible = guidance?.active !== false && !!guidance && Date.parse(guidance.expiresAt) > Date.now()
  if (!canEdit && !loading && !error && !visible) return null
  return <div className="mt-2 rounded-lg border border-amber-700 bg-amber-950/30 p-3 text-xs text-amber-100">
    {loading && <p role="status">Checking staff price guidance…</p>}
    {error && <p role="alert">{error}</p>}
    {visible && <p role="status" className="font-bold">Owner&apos;s optional price: {Number(guidance!.price).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })}{unit === 'metres' ? ' per metre' : ' per piece'} · expires {dateInIndia(new Date(guidance!.expiresAt))}</p>}
    {(visible || canEdit) && <p className="mt-1">Advice only; the checkout price does not change automatically. Discounts remain subject to normal limits and approval.</p>}
    {canEdit && !loading && !loadFailed && <div className="mt-3 flex flex-wrap items-end gap-2">
      <label>Optional price {unit === 'metres' ? 'per metre' : 'per piece'}<input aria-label="Staff guidance price" className={`${field} block w-36`} type="number" min="0" step="0.01" value={price} onChange={event => setPrice(event.target.value)} /></label>
      <label>Expires on<input aria-label="Staff guidance expiry" className={`${field} block`} type="date" min={dateInIndia(new Date())} value={expiry} onChange={event => setExpiry(event.target.value)} /></label>
      <button type="button" className={button} disabled={busy} onClick={() => void save('set')}>Save guidance</button>
      {guidance?.active && <button type="button" className={button} disabled={busy} onClick={() => void save('clear')}>Clear guidance</button>}
    </div>}
  </div>
}
