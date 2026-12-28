'use client'
import React, { createContext, useContext, useEffect, useState } from 'react'

type Option = { id: string; code: string; vendorId: string; vendorName: string }
type Vendor = { id: string; name: string; short_code?: string | null }

const today = () => new Date().toISOString().slice(0, 10)

export function createInvoicePickerSource() {
  let cached: any = null
  let expiresAt = 0
  let pending: Promise<any> | null = null
  let revision = 0
  return {
    invalidate() { revision++; cached = null; expiresAt = 0; pending = null },
    load(): Promise<any> {
      if (cached && Date.now() < expiresAt) return Promise.resolve(cached)
      if (pending) return pending
      const currentRevision = revision
      const request = Promise.resolve().then(async () => {
        const controller = new AbortController()
        const timeout = setTimeout(() => controller.abort(), 15000)
        try {
          const response = await fetch('/api/purchase-invoices?picker=1', { credentials: 'include', cache: 'no-store', signal: controller.signal })
          const result = await response.json().catch(() => ({}))
          if (response.status === 401) throw new Error('Your session expired. Sign in again on this phone.')
          if (!response.ok) throw new Error(result.error || 'Could not load vendors')
          if (revision === currentRevision) { cached = result; expiresAt = Date.now() + 60000 }
          return result
        } catch (failure) {
          if (controller.signal.aborted) throw new Error('Loading vendors timed out. Please retry.')
          throw failure
        } finally { clearTimeout(timeout) }
      }).finally(() => { if (pending === request) pending = null })
      pending = request
      return request
    },
  }
}

const PickerSource = createContext<ReturnType<typeof createInvoicePickerSource> | null>(null)

export function InvoicePickerProvider({ children }: { children: React.ReactNode }) {
  const [source] = useState(createInvoicePickerSource)
  useEffect(() => { void source.load().catch(() => {}) }, [source])
  return <PickerSource.Provider value={source}>{children}</PickerSource.Provider>
}

// Vendor first, then that vendor's live invoices. Admins can record a new invoice here and enter the purchase cost.
export default function InvoicePicker({ invoiceId, onInvoiceChange, unitCost, onUnitCostChange, costUnit = 'piece', dark = true, allowNone = true, showCost = true, required = true, onInvoiceSelected }: {
  invoiceId: string
  onInvoiceChange: (id: string) => void
  unitCost: string
  onUnitCostChange: (value: string) => void
  costUnit?: 'piece' | 'metre'
  dark?: boolean
  allowNone?: boolean
  showCost?: boolean
  required?: boolean
  onInvoiceSelected?: (invoice: Option | null) => void
}) {
  const [options, setOptions] = useState<Option[]>([])
  const [vendors, setVendors] = useState<Vendor[]>([])
  const [vendorId, setVendorId] = useState('')
  const [role, setRole] = useState('')
  const [error, setError] = useState('')
  const [creating, setCreating] = useState(false)
  const [draft, setDraft] = useState({ shortCode: '', invoiceNo: '', invoiceDate: today(), amountExGst: '', gstEnabled: true, gstRate: 5, paymentType: 'credit', creditDays: 90 })
  const [busy, setBusy] = useState(false)
  const sharedSource = useContext(PickerSource)
  const [localSource] = useState(createInvoicePickerSource)
  const source = sharedSource || localSource
  const [loading, setLoading] = useState(true)
  const [retry, setRetry] = useState(0)

  useEffect(() => {
    let active = true
    setLoading(true)
    setError('')
    void source.load().then(result => {
      if (!active) return
      const live: Option[] = (result.invoices || []).filter((invoice: any) => !invoice.isInternalTransfer && !invoice.internal_transfer_id && (!invoice.status || invoice.status === 'live')).map((invoice: any) => ({ id: invoice.id, code: invoice.code, vendorId: invoice.vendorId || invoice.vendor_id, vendorName: invoice.vendorName || '' }))
      setOptions(live)
      const fromInvoices = Array.from(new Map(live.map(option => [option.vendorId, { id: option.vendorId, name: option.vendorName }])).values())
      setVendors((((result.vendors as (Vendor & { is_internal?: boolean })[] | undefined) || fromInvoices).filter(vendor => !(vendor as any).is_internal)).slice().sort((a, b) => a.name.localeCompare(b.name)))
      setRole(result.role || '')
      const preset = live.find(option => option.id === invoiceId)
      if (preset) setVendorId(preset.vendorId)
    }).catch(failure => { if (active) setError((failure as Error).message) })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [source, retry])

  useEffect(() => {
    if (!error) return
    const reload = () => { if (document.visibilityState === 'visible') setRetry(previous => previous + 1) }
    const timer = window.setTimeout(reload, 30000)
    window.addEventListener('online', reload)
    window.addEventListener('focus', reload)
    document.addEventListener('visibilitychange', reload)
    return () => {
      window.clearTimeout(timer)
      window.removeEventListener('online', reload)
      window.removeEventListener('focus', reload)
      document.removeEventListener('visibilitychange', reload)
    }
  }, [error])

  const admin = ['admin', 'owner'].includes(role)
  const box = dark ? 'border-emerald-700 bg-gray-950 text-white' : 'border-lime-glow bg-white text-emerald-pine'
  const field = `min-h-11 w-full rounded-lg border px-3 text-sm ${box}`
  const vendorInvoices = options.filter(option => option.vendorId === vendorId)
  const vendor = vendors.find(row => row.id === vendorId)
  const liveCount = (id: string) => options.filter(option => option.vendorId === id).length
  const pick = (id: string) => { onInvoiceChange(id); onInvoiceSelected?.(options.find(option => option.id === id) || null) }

  const createInvoice = async () => {
    setBusy(true); setError('')
    try {
      const send = async (body: Record<string, unknown>) => {
        const response = await fetch('/api/purchase-invoices', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not save')
        source.invalidate()
        return result
      }
      let code = vendor?.short_code || ''
      if (!code) {
        await send({ action: 'vendor_code', vendorId, shortCode: draft.shortCode })
        code = draft.shortCode.trim().toUpperCase()
        setVendors(previous => previous.map(row => row.id === vendorId ? { ...row, short_code: code } : row))
      }
      const { invoice } = await send({ action: 'create', vendorId, invoiceNo: draft.invoiceNo, invoiceDate: draft.invoiceDate, amountExGst: draft.amountExGst, gstEnabled: draft.gstEnabled, gstRate: draft.gstRate, paymentType: draft.paymentType, creditDays: draft.creditDays })
      const option = { id: invoice.id, code: invoice.code, vendorId, vendorName: vendor?.name || '' }
      setOptions(previous => [option, ...previous])
      setCreating(false)
      onInvoiceChange(option.id); onInvoiceSelected?.(option)
    } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) }
  }

  return (
    <div className="space-y-2 rounded-lg border border-emerald-800 p-3">
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs font-bold uppercase text-lime-300">Vendor and purchase invoice{required ? ' *' : ' (optional)'}</p>
        {admin && allowNone && (invoiceId === 'none'
          ? <button type="button" onClick={() => pick('')} className="text-xs font-bold text-lime-300 underline">Use an invoice instead</button>
          : <button type="button" onClick={() => { setVendorId(''); setCreating(false); pick('none') }} className="rounded-lg border border-amber-400/60 px-2 py-1 text-xs font-bold text-amber-200">Manual adjustment (no invoice)</button>)}
      </div>
      {invoiceId === 'none' && <p className="text-xs text-amber-200">Manual adjustment: stock changes without a purchase invoice.</p>}
      {invoiceId !== 'none' && <select aria-label="Vendor" disabled={loading} value={invoiceId === 'none' ? 'none' : vendorId} onChange={event => {
        const value = event.target.value
        setCreating(false)
        if (value === 'none') { setVendorId(''); pick('none'); return }
        setVendorId(value)
        const only = options.filter(option => option.vendorId === value)
        pick(only.length === 1 ? only[0].id : '')
      }} className={`min-h-12 w-full rounded-lg border px-3 text-sm ${box}`}>
        <option value="">{loading ? 'Loading vendors...' : 'Choose vendor'}</option>
        {vendors.map(row => <option key={row.id} value={row.id}>{row.name}{row.short_code ? ` (${row.short_code})` : ''} · {liveCount(row.id)} live invoice{liveCount(row.id) === 1 ? '' : 's'}</option>)}
        {admin && allowNone && <option value="none">No invoice: opening stock, production or correction (admin)</option>}
      </select>}
      {!loading && !error && invoiceId && invoiceId !== 'none' && !options.some(option => option.id === invoiceId) && <p className="text-xs text-amber-300">
        The saved invoice is closed or unavailable. Choose a live invoice before receiving stock.{' '}
        <button type="button" onClick={() => pick('')} className="underline">Clear invoice</button>
      </p>}

      {vendorId && invoiceId !== 'none' && (vendorInvoices.length > 0 ? (
        <select aria-label="Purchase invoice" value={invoiceId} onChange={event => pick(event.target.value)} className={`min-h-12 w-full rounded-lg border px-3 text-sm ${box}`}>
          <option value="">Choose the invoice</option>
          {vendorInvoices.map(option => <option key={option.id} value={option.id}>{option.code}</option>)}
        </select>
      ) : <p className="text-xs text-amber-300">{vendor?.name} has no live invoice.{admin ? '' : ' Ask an admin to record it.'}</p>)}

      {admin && vendorId && invoiceId !== 'none' && !creating && <button type="button" onClick={() => setCreating(true)} className="text-xs font-bold text-lime-300 underline">+ Record a new invoice for {vendor?.name}</button>}
      {admin && creating && (
        <div className="space-y-2 rounded-lg border border-lime-400/40 p-2">
          <div className="grid grid-cols-2 gap-2">
            {!vendor?.short_code && <label className="text-[11px] text-emerald-200">Vendor short code<input aria-label="Vendor short code" value={draft.shortCode} maxLength={6} onChange={event => setDraft({ ...draft, shortCode: event.target.value.toUpperCase() })} placeholder="SB" className={field} /></label>}
            <label className="text-[11px] text-emerald-200">Invoice number<input aria-label="Invoice number" value={draft.invoiceNo} onChange={event => setDraft({ ...draft, invoiceNo: event.target.value })} placeholder="1214" className={field} /></label>
            <label className="text-[11px] text-emerald-200">Invoice date<input aria-label="Invoice date" type="date" value={draft.invoiceDate} onChange={event => setDraft({ ...draft, invoiceDate: event.target.value })} className={field} /></label>
            <label className="text-[11px] text-emerald-200">Amount before GST ₹<input aria-label="Invoice amount" type="number" min="0" value={draft.amountExGst} onChange={event => setDraft({ ...draft, amountExGst: event.target.value })} className={field} /></label>
            <label className="text-[11px] text-emerald-200">GST<select aria-label="GST rate" value={draft.gstEnabled ? draft.gstRate : 'off'} onChange={event => setDraft({ ...draft, gstEnabled: event.target.value !== 'off', gstRate: event.target.value === 'off' ? draft.gstRate : Number(event.target.value) })} className={field}><option value="off">GST off</option><option value={5}>5%</option><option value={18}>18%</option><option value={3}>3%</option><option value={12}>12%</option></select></label>
            <label className="text-[11px] text-emerald-200">Payment<select aria-label="Payment type" value={draft.paymentType} onChange={event => setDraft({ ...draft, paymentType: event.target.value })} className={field}><option value="credit">Credit</option><option value="advance">Advance</option><option value="paid_on_delivery">Paid on delivery</option><option value="partial">Partial</option></select></label>
            {(draft.paymentType === 'credit' || draft.paymentType === 'partial') && <label className="text-[11px] text-emerald-200">Credit days<input aria-label="Credit days" type="number" min="0" max="365" value={draft.creditDays} onChange={event => setDraft({ ...draft, creditDays: Number(event.target.value) })} className={field} /></label>}
          </div>
          <div className="flex gap-2">
            <button type="button" disabled={busy || !draft.invoiceNo.trim() || draft.amountExGst === '' || (!vendor?.short_code && !draft.shortCode.trim())} onClick={() => void createInvoice()} className="rounded-lg bg-lime-400 px-3 py-2 text-xs font-bold text-emerald-950 disabled:opacity-40">{busy ? 'Saving…' : 'Save invoice and use it'}</button>
            <button type="button" onClick={() => setCreating(false)} className="text-xs text-gray-300">Cancel</button>
          </div>
        </div>
      )}

      {showCost && admin && invoiceId && invoiceId !== 'none' && (
        <label className="block text-xs text-emerald-200">Purchase cost before GST, per {costUnit} (₹)
          <input aria-label="Purchase cost" type="number" min="0" step="0.01" value={unitCost} onChange={event => onUnitCostChange(event.target.value)} placeholder="Leave blank to fill later" className={`mt-1 ${field}`} />
        </label>
      )}
      {!admin && invoiceId && <p className="text-xs text-emerald-300">Cost will be added by an admin.</p>}
      {error && <div role="alert" className="text-xs text-red-300">{error}<button type="button" onClick={() => setRetry(previous => previous + 1)} className="ml-2 underline">Retry loading vendors</button></div>}
    </div>
  )
}

export function invoicePayload(invoiceId: string, unitCost: string) {
  if (!invoiceId) return { error: 'Choose the vendor and purchase invoice for this stock' }
  if (invoiceId === 'none') return { payload: {} }
  return { payload: { invoiceId, ...(unitCost.trim() !== '' ? { unitCost: Number(unitCost) } : {}) } }
}
