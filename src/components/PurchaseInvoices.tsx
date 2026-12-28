'use client'
import React, { useCallback, useEffect, useMemo, useState } from 'react'
import ProfitPerSale from './ProfitPerSale'
import StockSalesInsights from './StockSalesInsights'
import { Pencil, X } from 'lucide-react'

type Payment = { id: string; paid_on: string; amount: number; mode: string; reference?: string; note?: string; created_by?: string; bank_transaction_id?: string | null }
type Unit = { barcode: string; unit_cost: number | null; cost_status: string; original_quantity: number; current_quantity: number; status: string; item_name: string; product_id: string; size: string | null; location_type: string; unit_of_measure: string; classificationMismatch?: boolean; verifiedCost?: number; mismatchedCost?: number }
type Invoice = {
  id: string; vendor_id: string; invoice_no: string; code: string; invoice_date: string; received_at: string | null
  amount_ex_gst: number; gst_enabled: boolean; gst_rate: number; gst_amount: number; total: number
  payment_type: string; credit_days: number; due_date: string; status: string; notes: string | null
  vendorName: string; payments: Payment[]; paidTotal: number; balance: number; paymentStatus: string
  units: Unit[]; linkedCost: number; mismatchedLinkedCost: number; classificationMismatchCount: number; pendingCostCount: number
  isInternalTransfer?: boolean; internalTransferFrom?: string | null; internalTransferTo?: string | null
}
type VendorRow = { id: string; name: string; short_code: string | null; gstin: string | null; phone?: string; is_internal?: boolean; internal_store?: string | null }

const field = 'min-w-0 w-full rounded-lg border border-gray-600 bg-gray-800 p-2.5 text-sm text-white outline-none focus:border-lime-400'
const label = 'mb-1 block text-[11px] font-bold uppercase text-lime-300'
const PAYMENT_LABEL: Record<string, string> = { credit: 'Credit', advance: 'Advance', paid_on_delivery: 'Paid on delivery', partial: 'Partial' }
const STATUS_STYLE: Record<string, string> = { paid: 'bg-emerald-700 text-white', part_paid: 'bg-amber-500 text-black', unpaid: 'bg-gray-600 text-white', overdue: 'bg-red-600 text-white' }
const STATUS_LABEL: Record<string, string> = { paid: 'Paid', part_paid: 'Part-paid', unpaid: 'Unpaid', overdue: 'Overdue' }
const PLACE: Record<string, string> = { online: 'Online', fc: 'Poshakh FC', br: 'Poshakh BR', fba: 'FBA', franchise: 'Archived location' }
const inr = (n: number) => `₹${Math.round(Number(n) || 0).toLocaleString('en-IN')}`
const today = () => new Date().toISOString().slice(0, 10)
const addDays = (date: string, days: number) => { const d = new Date(`${date}T00:00:00`); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10) }
const emptyInvoice = { vendorId: '', invoiceNo: '', invoiceDate: today(), receivedAt: '', amountExGst: '', gstEnabled: true, gstRate: 5, paymentType: 'credit', creditDays: 90, notes: '' }

async function post(body: Record<string, unknown>) {
  const response = await fetch('/api/purchase-invoices', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
  const result = await response.json().catch(() => ({}))
  if (!response.ok) throw new Error(result.error || 'Request failed')
  return result
}

export default function PurchaseInvoices() {
  const [invoices, setInvoices] = useState<Invoice[]>([])
  const [vendors, setVendors] = useState<VendorRow[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [statusFilter, setStatusFilter] = useState<'live' | 'closed' | 'all'>('live')
  const [vendorFilter, setVendorFilter] = useState('')
  const [search, setSearch] = useState('')
  const [form, setForm] = useState<any>(null)
  const [openId, setOpenId] = useState('')
  const [showCodes, setShowCodes] = useState(false)
  const [showReports, setShowReports] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    try {
      const response = await fetch('/api/purchase-invoices', { credentials: 'include', cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load invoices')
      setInvoices(result.invoices || [])
      setVendors((result.vendors || []).sort((a: VendorRow, b: VendorRow) => a.name.localeCompare(b.name)))
      setError('')
    } catch (failure) { setError((failure as Error).message) } finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])

  const totals = useMemo(() => {
    const week = addDays(today(), 7)
    const open = invoices.filter(invoice => invoice.balance > 0)
    return {
      outstanding: open.reduce((sum, invoice) => sum + invoice.balance, 0),
      brOwesFc: open.filter(invoice => invoice.isInternalTransfer && invoice.internalTransferTo === 'br').reduce((sum, invoice) => sum + invoice.balance, 0),
      fcOwesBr: open.filter(invoice => invoice.isInternalTransfer && invoice.internalTransferTo === 'fc').reduce((sum, invoice) => sum + invoice.balance, 0),
      overdue: open.filter(invoice => invoice.paymentStatus === 'overdue').reduce((sum, invoice) => sum + invoice.balance, 0),
      dueWeek: open.filter(invoice => invoice.due_date >= today() && invoice.due_date <= week).reduce((sum, invoice) => sum + invoice.balance, 0),
      pendingCosts: invoices.reduce((sum, invoice) => sum + invoice.pendingCostCount, 0),
      classificationMismatches: invoices.reduce((sum, invoice) => sum + invoice.classificationMismatchCount, 0),
    }
  }, [invoices])

  const visible = invoices.filter(invoice =>
    (statusFilter === 'all' || invoice.status === statusFilter)
    && (!vendorFilter || invoice.vendor_id === vendorFilter)
    && (!search.trim() || `${invoice.code} ${invoice.vendorName}`.toLowerCase().includes(search.trim().toLowerCase())))

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-3 md:grid-cols-7">
        {[['Outstanding', inr(totals.outstanding), 'text-white'], ['BR owes FC', inr(totals.brOwesFc), 'text-amber-300'], ['FC owes BR', inr(totals.fcOwesBr), 'text-amber-300'], ['Overdue', inr(totals.overdue), totals.overdue > 0 ? 'text-red-400' : 'text-white'], ['Due in 7 days', inr(totals.dueWeek), 'text-amber-300'], ['Cost pending', `${totals.pendingCosts} labels`, totals.pendingCosts > 0 ? 'text-amber-300' : 'text-white'], ['Type mismatch', `${totals.classificationMismatches} labels`, totals.classificationMismatches > 0 ? 'text-red-300' : 'text-white']].map(([title, value, tone]) => (
          <div key={title} className="rounded-xl border border-gray-700 bg-gray-900 p-3">
            <p className="text-[11px] font-bold uppercase text-gray-400">{title}</p>
            <p className={`mt-1 text-xl font-extrabold ${tone}`}>{value}</p>
          </div>
        ))}
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <button type="button" onClick={() => setForm({ ...emptyInvoice })} className="rounded-lg bg-lime-400 px-4 py-2 text-sm font-bold text-emerald-950">+ Record invoice</button>
        <button type="button" onClick={() => setShowCodes(previous => !previous)} className="rounded-lg border border-gray-600 px-4 py-2 text-sm font-bold text-gray-200">Vendor codes{vendors.some(vendor => !vendor.short_code) ? ` (${vendors.filter(vendor => !vendor.short_code).length} missing)` : ''}</button>
        <button type="button" aria-pressed={showReports} onClick={() => setShowReports(previous => !previous)} className="rounded-lg border border-gray-600 px-4 py-2 text-sm font-bold text-gray-200">📊 Reports</button>
        <input aria-label="Search invoices" value={search} onChange={event => setSearch(event.target.value)} placeholder="Search SB 1214 or vendor" className={`${field} max-w-xs`} />
        <select aria-label="Filter by vendor" value={vendorFilter} onChange={event => setVendorFilter(event.target.value)} className={`${field} max-w-[12rem]`}>
          <option value="">All vendors</option>
          {vendors.map(vendor => <option key={vendor.id} value={vendor.id}>{vendor.short_code ? `${vendor.short_code} · ` : ''}{vendor.name}</option>)}
        </select>
        <div role="group" aria-label="Invoice status" className="flex gap-1">
          {(['live', 'closed', 'all'] as const).map(status => (
            <button key={status} type="button" aria-pressed={statusFilter === status} onClick={() => setStatusFilter(status)} className={`rounded-full px-3 py-1 text-xs font-bold ${statusFilter === status ? 'bg-lime-400 text-emerald-950' : 'border border-gray-600 text-gray-300'}`}>{status === 'live' ? 'Live' : status === 'closed' ? 'Closed' : 'All'}</button>
          ))}
        </div>
      </div>

      {error && <p role="alert" className="rounded-lg bg-red-900/50 p-3 text-sm text-red-200">{error}</p>}
      {showCodes && <VendorCodes vendors={vendors.filter(vendor => !vendor.is_internal)} onSaved={load} />}
      {showReports && <><StockSalesInsights /><Reports /><ProfitPerSale /></>}
      {form && <InvoiceForm initial={form} vendors={vendors.filter(vendor => !vendor.is_internal)} onClose={() => setForm(null)} onSaved={async () => { setForm(null); await load() }} onNeedCodes={() => setShowCodes(true)} />}

      {loading ? <p className="text-sm text-gray-400">Loading invoices…</p> : visible.length === 0 ? (
        <p className="rounded-xl border border-dashed border-gray-700 p-6 text-center text-sm text-gray-400">No invoices here yet. Record the vendor's bill (for example SB 1214) and then pick it while adding stock.</p>
      ) : (
        <div className="space-y-2">
          {visible.map(invoice => (
            <InvoiceCard key={invoice.id} invoice={invoice} open={openId === invoice.id} onToggle={() => setOpenId(openId === invoice.id ? '' : invoice.id)}
              onEdit={() => setForm({ id: invoice.id, vendorId: invoice.vendor_id, invoiceNo: invoice.invoice_no, invoiceDate: invoice.invoice_date, receivedAt: invoice.received_at || '', amountExGst: String(invoice.amount_ex_gst), gstEnabled: invoice.gst_enabled, gstRate: Number(invoice.gst_rate) || 5, paymentType: invoice.payment_type, creditDays: invoice.credit_days, notes: invoice.notes || '' })}
              onChanged={load} />
          ))}
        </div>
      )}
    </div>
  )
}

function Reports() {
  const [report, setReport] = useState<any>(null)
  const [error, setError] = useState('')
  useEffect(() => {
    void fetch('/api/purchase-invoices?report=1', { credentials: 'include', cache: 'no-store' }).then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load reports')
      setReport(result)
    }).catch(failure => setError((failure as Error).message))
  }, [])
  if (error) return <p role="alert" className="text-sm text-red-300">{error}</p>
  if (!report) return <p className="text-sm text-gray-400">Loading reports…</p>
  const places = Object.entries(report.stockValue as Record<string, { cost: number; pieces: number; uncosted: number }>)
  const total = places.reduce((sum, [, row]) => sum + row.cost, 0)
  const cell = 'p-2 text-left'
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <section className="rounded-xl border border-gray-700 bg-gray-900 p-3">
        <h4 className="mb-2 text-xs font-bold uppercase text-lime-300">Stock value at cost · {inr(total)}</h4>
        <table className="w-full text-xs text-gray-300"><thead><tr><th className={cell}>Location</th><th className={cell}>Labels</th><th className={cell}>Value</th></tr></thead><tbody>
          {places.map(([place, row]) => <tr key={place} className="border-t border-gray-800"><td className={cell}>{PLACE[place] || place}</td><td className={cell}>{row.pieces}{row.uncosted ? <span className="text-amber-300"> ({row.uncosted} no cost)</span> : ''}</td><td className={cell}>{inr(row.cost)}</td></tr>)}
        </tbody></table>
        <p className="mt-2 text-[11px] text-gray-500">Opening stock has no purchase cost, so it is counted but not valued.</p>
      </section>
      <section className="rounded-xl border border-gray-700 bg-gray-900 p-3">
        <h4 className="mb-2 text-xs font-bold uppercase text-lime-300">Aging (labels in stock)</h4>
        <table className="w-full text-xs text-gray-300"><thead><tr><th className={cell}>Vendor</th><th className={cell}>&lt;60d</th><th className={cell}>60–90</th><th className={cell}>90–180</th><th className={cell}>180+</th></tr></thead><tbody>
          {report.aging.map((row: any) => <tr key={row.vendor} className="border-t border-gray-800"><td className={cell}>{row.vendor}</td>{row.buckets.map((count: number, index: number) => <td key={index} className={`${cell} ${index >= 2 && count ? 'font-bold text-amber-300' : ''}`}>{count}</td>)}</tr>)}
        </tbody></table>
      </section>
      <section className="rounded-xl border border-gray-700 bg-gray-900 p-3">
        <h4 className="mb-2 text-xs font-bold uppercase text-lime-300">Vendor scorecard</h4>
        {report.scorecard.length === 0 ? <p className="text-xs text-gray-400">Appears once stock is added against invoices.</p> : (
          <table className="w-full text-xs text-gray-300"><thead><tr><th className={cell}>Vendor</th><th className={cell}>Labels</th><th className={cell}>Sold</th><th className={cell}>Cost</th><th className={cell}>Days to sell</th></tr></thead><tbody>
            {report.scorecard.map((row: any) => <tr key={row.vendor} className="border-t border-gray-800"><td className={cell}>{row.vendor}</td><td className={cell}>{row.received}</td><td className={cell}>{row.sold} ({row.soldPct}%)</td><td className={cell}>{inr(row.cost)}</td><td className={cell}>{row.avgDaysToSell ?? '—'}</td></tr>)}
          </tbody></table>
        )}
      </section>
    </div>
  )
}

function VendorCodes({ vendors, onSaved }: { vendors: VendorRow[]; onSaved: () => Promise<void> }) {
  const [drafts, setDrafts] = useState<Record<string, { code: string; gstin: string }>>({})
  const [busy, setBusy] = useState('')
  const [message, setMessage] = useState('')
  return (
    <div className="space-y-2 rounded-xl border border-gray-700 bg-gray-900 p-3">
      <p className="text-xs text-gray-300">Each vendor needs a short code. Invoices are named code + number, for example <b>SB 1214</b>.</p>
      {message && <p role="status" className="text-xs text-amber-300">{message}</p>}
      {vendors.map(vendor => {
        const draft = drafts[vendor.id] || { code: vendor.short_code || '', gstin: vendor.gstin || '' }
        return (
          <div key={vendor.id} className="grid grid-cols-[1fr_5rem_9rem_auto] items-center gap-2">
            <span className="truncate text-sm text-white">{vendor.name}</span>
            <input aria-label={`Short code for ${vendor.name}`} value={draft.code} maxLength={6} onChange={event => setDrafts(previous => ({ ...previous, [vendor.id]: { ...draft, code: event.target.value.toUpperCase() } }))} placeholder="SB" className={field} />
            <input aria-label={`GSTIN for ${vendor.name}`} value={draft.gstin} maxLength={15} onChange={event => setDrafts(previous => ({ ...previous, [vendor.id]: { ...draft, gstin: event.target.value.toUpperCase() } }))} placeholder="GSTIN (optional)" className={field} />
            <button type="button" disabled={busy === vendor.id || !draft.code.trim()} onClick={async () => {
              setBusy(vendor.id); setMessage('')
              try { await post({ action: 'vendor_code', vendorId: vendor.id, shortCode: draft.code, gstin: draft.gstin }); await onSaved() } catch (failure) { setMessage((failure as Error).message) } finally { setBusy('') }
            }} className="rounded-lg bg-gray-700 px-3 py-2 text-xs font-bold text-lime-300 disabled:opacity-40">Save</button>
          </div>
        )
      })}
    </div>
  )
}

function InvoiceForm({ initial, vendors, onClose, onSaved, onNeedCodes }: { initial: any; vendors: VendorRow[]; onClose: () => void; onSaved: () => Promise<void>; onNeedCodes: () => void }) {
  const [form, setForm] = useState(initial)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const set = (key: string, value: unknown) => setForm((previous: any) => ({ ...previous, [key]: value }))
  const amount = Number(form.amountExGst) || 0
  const gst = form.gstEnabled ? Math.round(amount * Number(form.gstRate)) / 100 : 0
  const credit = form.paymentType === 'credit' || form.paymentType === 'partial'
  const vendor = vendors.find(row => row.id === form.vendorId)
  return (
    <form className="space-y-3 rounded-xl border border-lime-400/40 bg-gray-900 p-4" onSubmit={async event => {
      event.preventDefault(); setBusy(true); setError('')
      try { await post({ ...form, action: form.id ? 'update' : 'create', invoiceId: form.id }); await onSaved() } catch (failure) { setError((failure as Error).message) } finally { setBusy(false) }
    }}>
      <div className="flex items-center justify-between"><h3 className="text-base font-bold text-white">{form.id ? 'Edit invoice' : 'Record vendor invoice'}</h3><button type="button" onClick={onClose} className="text-sm text-gray-400">Cancel</button></div>
      <div className="grid gap-3 md:grid-cols-3">
        <label className="block"><span className={label}>Vendor *</span>
          <select required disabled={!!form.id} value={form.vendorId} onChange={event => set('vendorId', event.target.value)} className={field}>
            <option value="">Choose vendor</option>
            {vendors.filter(row => !row.is_internal).map(row => <option key={row.id} value={row.id}>{row.short_code ? `${row.short_code} · ` : '(no code) '}{row.name}</option>)}
          </select>
          {vendor && !vendor.short_code && <button type="button" onClick={onNeedCodes} className="mt-1 text-xs text-amber-300 underline">Add a short code for {vendor.name} first</button>}
        </label>
        <label className="block"><span className={label}>Invoice number *</span><input required value={form.invoiceNo} onChange={event => set('invoiceNo', event.target.value)} placeholder="1214" className={field} />
          {vendor?.short_code && form.invoiceNo && <span className="mt-1 block text-xs text-lime-300">Saved as {vendor.short_code} {form.invoiceNo.trim()}</span>}</label>
        <label className="block"><span className={label}>Invoice date (purchase date) *</span><input required type="date" value={form.invoiceDate} onChange={event => set('invoiceDate', event.target.value)} className={field} /></label>
        <label className="block"><span className={label}>Amount before GST ₹ *</span><input required type="number" min="0" step="0.01" value={form.amountExGst} onChange={event => set('amountExGst', event.target.value)} placeholder="150000" className={field} /></label>
        <div><span className={label}>GST</span>
          <div className="flex gap-2">
            <button type="button" aria-pressed={form.gstEnabled} onClick={() => set('gstEnabled', !form.gstEnabled)} className={`rounded-lg px-3 py-2 text-xs font-bold ${form.gstEnabled ? 'bg-lime-400 text-emerald-950' : 'bg-gray-700 text-gray-300'}`}>{form.gstEnabled ? 'GST on' : 'GST off'}</button>
            {form.gstEnabled && <select aria-label="GST rate" value={form.gstRate} onChange={event => set('gstRate', Number(event.target.value))} className={field}>
              <option value={5}>5% · fabrics, apparel ≤ ₹2,500</option>
              <option value={18}>18% · apparel &gt; ₹2,500, services</option>
              <option value={3}>3% · jewellery</option>
              <option value={12}>12%</option>
              <option value={0}>0%</option>
            </select>}
          </div>
        </div>
        <div className="rounded-lg bg-gray-800 p-2.5 text-sm text-gray-200">GST {inr(gst)} · <b className="text-white">Total {inr(amount + gst)}</b></div>
        <label className="block"><span className={label}>Payment type *</span>
          <select value={form.paymentType} onChange={event => set('paymentType', event.target.value)} className={field}>
            {Object.entries(PAYMENT_LABEL).map(([value, text]) => <option key={value} value={value}>{text}</option>)}
          </select></label>
        {credit && <label className="block"><span className={label}>Credit days</span><input type="number" min="0" max="365" value={form.creditDays} onChange={event => set('creditDays', Number(event.target.value))} className={field} />
          <span className="mt-1 block text-xs text-gray-400">Due {form.invoiceDate ? addDays(form.invoiceDate, Number(form.creditDays) || 0) : '—'}</span></label>}
        <label className="block"><span className={label}>Goods received at</span>
          <select value={form.receivedAt} onChange={event => set('receivedAt', event.target.value)} className={field}>
            <option value="">Not set</option><option value="online">Online</option><option value="fc">Poshakh FC</option><option value="br">Poshakh BR</option>
          </select></label>
      </div>
      <label className="block"><span className={label}>Notes</span><input value={form.notes} onChange={event => set('notes', event.target.value)} className={field} /></label>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      <button type="submit" disabled={busy} className="w-full rounded-lg bg-lime-400 p-2.5 text-sm font-bold text-emerald-950 disabled:opacity-50">{busy ? 'Saving…' : form.id ? 'Save invoice' : 'Save invoice as live'}</button>
    </form>
  )
}

function InvoiceCard({ invoice, open, onToggle, onEdit, onChanged }: { invoice: Invoice; open: boolean; onToggle: () => void; onEdit: () => void; onChanged: () => Promise<void> }) {
  const [payment, setPayment] = useState({ amount: '', paidOn: today(), mode: 'bank', reference: '' })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [costs, setCosts] = useState<Record<string, string>>({})
  const [editingCosts, setEditingCosts] = useState<Record<string, boolean>>({})
  const [matching, setMatching] = useState<{ paymentId: string; rows: any[] } | null>(null)
  const findBankRows = async (paymentId: string) => {
    setError('')
    try {
      const response = await fetch(`/api/purchase-invoices?bankCandidates=${paymentId}`, { credentials: 'include', cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load bank rows')
      setMatching({ paymentId, rows: result.candidates || [] })
    } catch (failure) { setError((failure as Error).message) }
  }
  const run = async (body: Record<string, unknown>) => {
    setBusy(true); setError('')
    try { await post({ invoiceId: invoice.id, ...body }); await onChanged(); return true } catch (failure) { setError((failure as Error).message); return false } finally { setBusy(false) }
  }
  const groups = useMemo(() => {
    const map = new Map<string, { key: string; name: string; size: string | null; unit: string; units: Unit[] }>()
    for (const unit of invoice.units) {
      const key = `${unit.product_id}|${unit.size || ''}|${unit.unit_of_measure}`
      if (!map.has(key)) map.set(key, { key, name: unit.item_name, size: unit.size, unit: unit.unit_of_measure, units: [] })
      map.get(key)!.units.push(unit)
    }
    return Array.from(map.values())
  }, [invoice.units])
  const difference = Number(invoice.amount_ex_gst) - invoice.linkedCost
  return (
    <div className="rounded-xl border border-gray-700 bg-gray-900">
      <button type="button" aria-expanded={open} onClick={onToggle} className="flex w-full flex-wrap items-center gap-x-4 gap-y-1 p-3 text-left">
        <span className="font-mono text-base font-bold text-lime-300">{invoice.code}</span>
        <span className="text-sm text-white">{invoice.vendorName}</span>
        {invoice.isInternalTransfer && <span className="rounded-full bg-sky-900 px-2 py-0.5 text-[11px] font-bold text-sky-200">Inter-store transfer</span>}
        <span className="text-xs text-gray-400">{invoice.invoice_date}</span>
        <span className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${STATUS_STYLE[invoice.paymentStatus]}`}>{STATUS_LABEL[invoice.paymentStatus]}</span>
        {invoice.status === 'closed' && <span className="rounded-full bg-gray-700 px-2 py-0.5 text-[11px] font-bold text-gray-300">Closed</span>}
        {invoice.pendingCostCount > 0 && <span className="rounded-full bg-amber-500 px-2 py-0.5 text-[11px] font-bold text-black">{invoice.pendingCostCount} cost pending</span>}
        <span className="ml-auto text-sm text-gray-300">{inr(invoice.total)} · <b className={invoice.balance > 0 ? 'text-white' : 'text-emerald-400'}>Balance {inr(invoice.balance)}</b></span>
      </button>
      {open && (
        <div className="space-y-4 border-t border-gray-700 p-3 text-sm">
          <div className="grid gap-2 text-gray-300 md:grid-cols-4">
            <p>Before GST <b className="text-white">{inr(invoice.amount_ex_gst)}</b></p>
            <p>GST {invoice.gst_enabled ? `${invoice.gst_rate}%` : 'off'} <b className="text-white">{inr(invoice.gst_amount)}</b></p>
            <p>{PAYMENT_LABEL[invoice.payment_type]}{invoice.credit_days ? ` · ${invoice.credit_days} days` : ''}</p>
            <p>Due <b className={invoice.paymentStatus === 'overdue' ? 'text-red-400' : 'text-white'}>{invoice.due_date}</b></p>
          </div>
          {invoice.notes && <p className="text-gray-400">{invoice.notes}</p>}
          {invoice.isInternalTransfer ? <p className="rounded-lg border border-sky-900 bg-sky-950/40 p-2 text-xs text-sky-200">Automatic internal balance. Costs follow the received labels; entering a missing label cost updates this balance.</p> : (
            <div className="flex flex-wrap gap-2">
              <button type="button" onClick={onEdit} className="rounded-lg border border-gray-600 px-3 py-1.5 text-xs font-bold text-gray-200">Edit</button>
              <button type="button" disabled={busy} onClick={() => run({ action: invoice.status === 'live' ? 'close' : 'reopen' })} className="rounded-lg border border-gray-600 px-3 py-1.5 text-xs font-bold text-gray-200">{invoice.status === 'live' ? 'Close (all goods received)' : 'Reopen'}</button>
            </div>
          )}

          <section>
            <h4 className="mb-2 text-xs font-bold uppercase text-lime-300">Payments · paid {inr(invoice.paidTotal)}</h4>
            <p className="mb-2 text-[11px] text-gray-400">{invoice.isInternalTransfer ? 'Record a settlement here when one store pays the other. It updates the inter-store balance but is excluded from consolidated business expenses.' : 'Cash payments go into Finance automatically. Bank and UPI payments already arrive with your bank statement, so match them instead; they are then tagged Stock Purchase and not counted twice.'}</p>
            {invoice.payments.length === 0 && <p className="text-xs text-gray-400">No payments recorded.</p>}
            {invoice.payments.map(row => (
              <div key={row.id} className="border-b border-gray-800 py-1.5 text-xs text-gray-300">
                <div className="flex flex-wrap items-center gap-3">
                  <span>{row.paid_on}</span><b className="text-white">{inr(row.amount)}</b><span className="uppercase">{row.mode}</span><span className="truncate">{row.reference}</span>
                  {row.bank_transaction_id
                    ? <span className="rounded bg-emerald-800 px-1.5 py-0.5 text-[10px] font-bold text-white">{row.mode === 'cash' ? 'In Finance (cash)' : 'Matched to bank statement'}</span>
                    : invoice.isInternalTransfer && row.mode === 'cash'
                      ? <span className="rounded bg-sky-900 px-1.5 py-0.5 text-[10px] font-bold text-sky-200">Internal settlement · not an expense</span>
                      : <button type="button" disabled={busy} onClick={() => void findBankRows(row.id)} className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-bold text-black">Not in Finance yet · match bank row</button>}
                  {row.bank_transaction_id && row.mode !== 'cash' && <button type="button" disabled={busy} onClick={() => run({ action: 'unlink_bank', paymentId: row.id })} className="text-gray-400 underline">Unmatch</button>}
                  <button type="button" disabled={busy} onClick={() => run({ action: 'delete_payment', paymentId: row.id })} className="ml-auto text-red-300">Remove</button>
                </div>
                {matching?.paymentId === row.id && (
                  <div className="mt-2 space-y-1 rounded-lg bg-gray-800 p-2">
                    {matching.rows.length === 0 ? <p>No bank debit of {inr(row.amount)} within 10 days. Import the bank statement in Finance, then try again.</p> : matching.rows.map(txn => (
                      <button key={txn.id} type="button" disabled={busy} onClick={async () => { await run({ action: 'link_bank', paymentId: row.id, bankTransactionId: txn.id }); setMatching(null) }} className="block w-full rounded border border-gray-600 p-1.5 text-left hover:border-lime-400">
                        {txn.txn_date} · {inr(txn.debit)} · {txn.particulars} <span className="text-gray-500">({txn.category || 'Uncategorized'})</span>
                      </button>
                    ))}
                    <button type="button" onClick={() => setMatching(null)} className="text-gray-400 underline">Cancel</button>
                  </div>
                )}
              </div>
            ))}
            {invoice.balance > 0 && (
              <form className="mt-2 grid grid-cols-2 gap-2 md:grid-cols-5" onSubmit={async event => { event.preventDefault(); await run({ action: 'add_payment', ...payment }); setPayment({ amount: '', paidOn: today(), mode: 'bank', reference: '' }) }}>
                <input aria-label="Payment amount" required type="number" min="1" step="0.01" value={payment.amount} onChange={event => setPayment({ ...payment, amount: event.target.value })} placeholder={`Amount (max ${inr(invoice.balance)})`} className={field} />
                <input aria-label="Payment date" required type="date" value={payment.paidOn} onChange={event => setPayment({ ...payment, paidOn: event.target.value })} className={field} />
                <select aria-label="Payment mode" value={payment.mode} onChange={event => setPayment({ ...payment, mode: event.target.value })} className={field}>
                  {['bank', 'upi', 'cash', 'cheque', 'card', 'other'].map(mode => <option key={mode} value={mode}>{mode.toUpperCase()}</option>)}
                </select>
                <input aria-label="Payment reference" value={payment.reference} onChange={event => setPayment({ ...payment, reference: event.target.value })} placeholder="UTR / cheque no." className={field} />
                <button type="submit" disabled={busy} className="rounded-lg bg-lime-400 px-3 py-2 text-xs font-bold text-emerald-950 disabled:opacity-50">Record payment</button>
              </form>
            )}
          </section>

          <section>
            <h4 className="mb-1 text-xs font-bold uppercase text-lime-300">Stock linked · {invoice.units.length} labels</h4>
            <p className={`mb-2 text-xs ${Math.abs(difference) > 1 ? 'text-amber-300' : 'text-gray-400'}`}>Verified linked cost {inr(invoice.linkedCost)} of {inr(invoice.amount_ex_gst)} before GST{Math.abs(difference) > 1 ? ` · ${difference > 0 ? `${inr(difference)} not yet linked` : `${inr(-difference)} more than the invoice`}` : ' · matches'}</p>
            {invoice.classificationMismatchCount > 0 && <div role="alert" className="mb-2 space-y-1 rounded-lg border border-red-700 bg-red-950/40 p-3 text-xs text-red-200"><p className="font-semibold">{invoice.classificationMismatchCount} linked label(s) have a fabric/piece category mismatch. Their {inr(invoice.mismatchedLinkedCost)} cost is excluded from verified linked cost.</p><p>Reconcile the barcode type, then use Edit / Link to correct the invoice association and unit cost.</p></div>}
            {groups.length === 0 && <p className="text-xs text-gray-400">No stock added against this invoice yet.</p>}
            {groups.map(group => {
              const pending = group.units.filter(unit => unit.cost_status === 'pending' && !unit.classificationMismatch)
              const mismatched = group.units.filter(unit => unit.classificationMismatch)
              const eligible = group.units.filter(unit => ['pending', 'set'].includes(unit.cost_status) && !unit.classificationMismatch)
              const editing = Boolean(editingCosts[group.key])
              const targets = editing ? eligible : pending
              const enteredCost = Number(costs[group.key])
              const validCost = costs[group.key]?.trim() !== '' && costs[group.key] !== undefined && Number.isFinite(enteredCost) && enteredCost >= 0
              const quantity = group.units.reduce((sum, unit) => sum + Number(unit.original_quantity || 1), 0)
              const inStock = group.units.filter(unit => !['sold', 'lost', 'finished'].includes(unit.status)).length
              const where = Array.from(new Set(group.units.filter(unit => !['sold', 'lost', 'finished'].includes(unit.status)).map(unit => PLACE[unit.location_type] || unit.location_type))).join(', ')
              const cost = group.units.find(unit => unit.cost_status === 'set')?.unit_cost
              return (
                <div key={group.key} className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2 border-b border-gray-800 py-3 text-xs text-gray-300">
                  <b className="max-w-full break-words text-white">{group.name}</b>{group.size && <span>Size {group.size}</span>}
                  <span>{group.unit === 'm' ? `${quantity} m` : `${quantity} pcs`}</span>
                  <span>{inStock} in stock{where ? ` · ${where}` : ''}</span>
                  {mismatched.length > 0 && <span role="alert" className="font-bold text-red-300">{mismatched.length} label type mismatch · {inr(mismatched.reduce((sum,unit)=>sum+(Number(unit.mismatchedCost)||0),0))} excluded</span>}
                  {cost !== undefined && cost !== null && !mismatched.length && <span>Receipt cost {inr(cost)}/{group.unit === 'm' ? 'm' : 'pc'}</span>}
                  {!editing && cost !== undefined && cost !== null && eligible.length > 0 && !mismatched.length && <button type="button" disabled={busy} aria-label={`Edit receipt cost for ${group.name}`} title="Edit receipt cost" onClick={() => { setEditingCosts(current => ({ ...current, [group.key]: true })); setCosts(current => ({ ...current, [group.key]: String(cost) })) }} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-gray-600 text-lime-300 disabled:opacity-40"><Pencil className="h-4 w-4" /></button>}
                  {(editing || pending.length > 0) && !mismatched.length && (
                    <span className="flex w-full min-w-0 flex-wrap items-center gap-2">
                      <span className="w-full font-bold text-amber-300">{editing ? `${targets.length} receipt labels` : `${pending.length} cost pending`}</span>
                      <input aria-label={`Cost for ${group.name}`} type="number" min="0" step="0.01" value={costs[group.key] || ''} onChange={event => setCosts({ ...costs, [group.key]: event.target.value })} placeholder={group.unit === 'm' ? '₹ per m' : '₹ per piece'} className={`${field} w-28 p-1.5`} />
                      <button type="button" disabled={busy || !validCost || !targets.length} onClick={async () => {
                        if (editing && !window.confirm(`Set receipt cost to ₹${enteredCost} per ${group.unit === 'm' ? 'metre' : 'piece'} for ${targets.length} label(s) of ${group.name} on ${invoice.code}? This includes sold labels and changes their recorded purchase cost. The catalogue cost is unchanged.`)) return
                        if (await run({ action: 'set_cost', unitCost: enteredCost, barcodes: targets.map(unit => unit.barcode) })) {
                          setEditingCosts(current => ({ ...current, [group.key]: false }))
                          setCosts(current => ({ ...current, [group.key]: '' }))
                        }
                      }} className="min-h-11 rounded bg-lime-400 px-3 py-2 font-bold text-emerald-950 disabled:opacity-40">{busy ? 'Saving...' : 'Save receipt cost'}</button>
                      {editing && <button type="button" disabled={busy} aria-label={`Cancel cost edit for ${group.name}`} title="Cancel cost edit" onClick={() => { setEditingCosts(current => ({ ...current, [group.key]: false })); setCosts(current => ({ ...current, [group.key]: '' })) }} className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-lg border border-gray-600 text-gray-300"><X className="h-4 w-4" /></button>}
                    </span>
                  )}
                </div>
              )
            })}
          </section>
          {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
        </div>
      )}
    </div>
  )
}
