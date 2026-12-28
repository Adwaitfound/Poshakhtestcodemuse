'use client'

import { useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { indiaDate, monthDateRange } from '@/lib/offline-order-dates'
import type { ProfitReport, ServiceCostRate, ProfitLine } from '@/lib/offline-profit'
import CheckoutHelp from './CheckoutHelp'
import TailorPayouts from './TailorPayouts'

const field = 'min-h-11 w-full min-w-0 rounded-xl border border-emerald-700 bg-emerald-950 p-2 text-sm text-white'
const button = 'min-h-11 rounded-xl border border-emerald-700 px-3 text-xs font-bold text-lime-200 disabled:opacity-40'
const card = 'min-w-0 rounded-2xl border border-emerald-800 bg-emerald-950/30 p-4'
const money = (amount: number) => amount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })

export default function ProfitFinance({ storeId, prices, onPricesChanged, canEdit = true }: { storeId: 'fc' | 'br'; prices: Record<string, { basePrice?: number }>; onPricesChanged?: (service: string, charge: number) => void; canEdit?: boolean }) {
  const [start, setStart] = useState(monthDateRange().start)
  const [end, setEnd] = useState(indiaDate())
  const [report, setReport] = useState<ProfitReport | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [busy, setBusy] = useState(false)
  const [editingRate, setEditingRate] = useState<ServiceCostRate | null>(null)
  const [editingJob, setEditingJob] = useState<ProfitLine | null>(null)
  const [charge, setCharge] = useState('')
  const [cost, setCost] = useState('')
  const [message, setMessage] = useState('')
  const request = useRef<{ signature: string; id: string } | null>(null)
  const editor = useRef<HTMLFieldSetElement | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    setReport(null); setError(''); setLoading(true)
    if (!start || !end || start > end) { setError('Choose a valid date range'); setLoading(false); return }
    async function load() {
      try {
        const response = await fetch(`/api/fc/profit?storeId=${storeId}&start=${start}&end=${end}`, { cache: 'no-store', signal: controller.signal })
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load profit report')
        if (!controller.signal.aborted) setReport(result)
      } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load profit report') }
      finally { if (!controller.signal.aborted) setLoading(false) }
    }
    void load()
    return () => controller.abort()
  }, [storeId, start, end, refresh])
  useEffect(() => { editor.current?.scrollIntoView({ behavior: 'smooth', block: 'center' }) }, [editingRate, editingJob])
  async function save() {
    if (!editingRate && !editingJob) return
    if ((editingJob && cost === '') || (cost !== '' && (!Number.isFinite(Number(cost)) || Number(cost) < 0))
      || (editingRate && (charge === '' || !Number.isFinite(Number(charge)) || Number(charge) < 0))) { setError('Enter valid charges and costs; blank tailor cost means missing'); return }
    const payload = editingRate ? { action: 'rate', service: editingRate.service, customerCharge: Number(charge), tailorCost: cost === '' ? null : Number(cost), expectedRevision: editingRate.revision }
      : { action: 'job', storeId, orderId: editingJob!.orderId, jobId: editingJob!.id, tailorCost: Number(cost), expectedRevision: editingJob!.costRevision || 0 }
    const signature = JSON.stringify(payload)
    if (!request.current || request.current.signature !== signature) request.current = { signature, id: createUuid() }
    setBusy(true); setError(''); setMessage('')
    try {
      const response = await fetch('/api/fc/profit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ ...payload, requestId: request.current.id }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Cost save was not confirmed')
      if (editingRate) onPricesChanged?.(editingRate.service, Number(charge))
      request.current = null; setEditingRate(null); setEditingJob(null); setMessage('Saved. Existing bill charges are unchanged.'); setRefresh(value => value + 1)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save cost') }
    finally { setBusy(false) }
  }
  const rates = new Map<string, ServiceCostRate>()
  for (const [service, config] of Object.entries(prices)) rates.set(service, { service, customerCharge: config.basePrice ?? null, tailorCost: null, revision: 0 })
  for (const rate of report?.rates || []) rates.set(rate.service, { ...rate, customerCharge: rate.customerCharge ?? prices[rate.service]?.basePrice ?? null })
  return <section aria-label="Revenue and direct profit" className="space-y-4">
    <header className="flex items-center justify-between"><h3 className="font-bold text-white">Revenue & direct profit{canEdit ? ' · Admin only' : ' · View only'}</h3><CheckoutHelp label="Profit calculation">Net billed revenue after discounts, minus direct product/tailor costs. Discounts are allocated proportionally across billed lines. Profit excludes lines with missing costs. Product cost uses saved cost if available, otherwise current inventory cost; tailor cost is set per outfit in Tailor Floor (an outfit&apos;s own cost, otherwise its outfit-type cost). These are direct gross-profit estimates, not payment settlements, actual tailor payouts, or profit after rent/tax/shop expenses. Default cost edits recalculate uncovered existing jobs; overrides stay fixed.</CheckoutHelp></header>
    <div className="grid grid-cols-2 gap-3"><label className="text-xs text-emerald-200">From<input aria-label="Profit from date" className={field} type="date" value={start} onChange={event => setStart(event.target.value)} /></label><label className="text-xs text-emerald-200">To<input aria-label="Profit to date" className={field} type="date" value={end} onChange={event => setEnd(event.target.value)} /></label></div>
    <div className="flex gap-2"><button className={button} onClick={() => { setStart(indiaDate()); setEnd(indiaDate()) }}>Today</button><button className={button} onClick={() => { setStart(monthDateRange().start); setEnd(indiaDate()) }}>This month</button><button className={button} disabled={loading || busy} onClick={() => { setEditingJob(null); setEditingRate(null); request.current = null; setRefresh(value => value + 1) }}>Refresh</button></div>
    <TailorPayouts storeId={storeId} start={start} end={end} canEdit={canEdit} />
    {loading && <p role="status" className="text-xs text-emerald-200">Loading costs and revenue…</p>}
    {error && <p role="alert" className="text-sm text-red-200">{error}</p>}
    {message && <p role="status" className="text-xs text-lime-200">{message}</p>}
    {report && <>
      {!!report.excludedBills && <p role="status" className="text-xs text-amber-200">{report.excludedBills} historical bill(s) · {money(report.excludedRevenue)} revenue cannot be split reliably; shown separately, not included in category profit.</p>}
      <div className="grid gap-3 sm:grid-cols-2">{report.summaries.map(summary => <article key={summary.type} className={card}><h4 className="font-bold text-white">{summary.type === 'product' ? 'Product' : 'Tailoring'}</h4><dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-emerald-200"><dt>Net revenue</dt><dd>{money(summary.revenue)}</dd><dt>Covered revenue</dt><dd>{money(summary.coveredRevenue)}</dd><dt>Direct costs</dt><dd>{money(summary.cost)}</dd><dt className="font-bold text-lime-200">Known-cost profit</dt><dd className="font-bold text-lime-200">{summary.profit === null ? 'Awaiting costs' : money(summary.profit)}</dd></dl>{summary.missingLines > 0 && <p role="status" className="mt-3 text-xs text-amber-200">{summary.missingLines} {summary.type === 'product' ? 'product lines' : 'garment jobs'} have no cost price · {summary.type === 'product' ? `${summary.missingPieces} pieces / ${summary.missingMetres} metres` : `${summary.missingQuantity} garments`} · {money(summary.missingRevenue)} revenue excluded from profit.</p>}</article>)}</div>
      <details className={card}><summary className="min-h-11 cursor-pointer text-sm font-bold text-lime-200">Service charges</summary><p className="mb-3 text-xs text-emerald-200">Per garment. Charges prefill new orders only. Tailor costs are shown here for reference and are set in Master Offline → Tailor Floor.</p><div className="space-y-2">{Array.from(rates.values()).sort((a, b) => a.service.localeCompare(b.service)).map(rate => <article key={rate.service} className="flex flex-wrap items-center justify-between gap-2 border-t border-emerald-900 py-3"><div><strong className="text-sm text-white">{rate.service}</strong><p className="text-xs text-emerald-200">We charge: {rate.customerCharge === null ? 'Not configured' : money(rate.customerCharge)} · Tailor: {rate.tailorCost === null ? 'Missing' : money(rate.tailorCost)}</p></div>{canEdit && <button className={button} disabled={busy} onClick={() => { setEditingRate(rate); setEditingJob(null); setCharge(rate.customerCharge === null ? '' : String(rate.customerCharge)); setCost(rate.tailorCost === null ? '' : String(rate.tailorCost)) }}>Edit charge</button>}</article>)}</div></details>
      <details className={card}><summary className="min-h-11 cursor-pointer text-sm font-bold text-lime-200">Order/job costs & profit</summary><div className="space-y-3">{report.lines.map(line => <article key={`${line.orderId}:${line.type}:${line.id}`} className="border-t border-emerald-900 py-3 text-xs"><p className="font-bold text-white">{line.customerName} · {line.orderNumber} · {line.name} × {line.quantity}</p><p className="mt-1 text-emerald-200">Net revenue {money(line.netRevenue)} · {line.unitCost === null ? 'Cost missing · profit not shown' : `Cost ${money(line.unitCost * line.quantity)} · Profit ${money(line.netRevenue - Math.round(line.unitCost * line.quantity * 100) / 100)}`} · {line.costSource}</p></article>)}</div></details>
    </>}
    {canEdit && (editingRate || editingJob) && <fieldset ref={editor} disabled={busy} className={`${card} space-y-3`}><h4 className="font-bold text-white">{editingRate?.service || `${editingJob?.orderNumber} · ${editingJob?.name}`}</h4>{editingRate && <label className="block text-xs text-emerald-200">Customer charge per garment<input aria-label="Admin service customer charge" className={field} type="number" min="0" step="0.01" value={charge} onChange={event => setCharge(event.target.value)} /></label>}<button className={button} onClick={() => void save()}>Save charge</button><button className={`${button} ml-2`} onClick={() => { setEditingRate(null); setEditingJob(null) }}>Cancel</button></fieldset>}
  </section>
}
