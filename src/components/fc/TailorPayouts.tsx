'use client'

import { useEffect, useState } from 'react'
import type { TailorPayout } from '@/lib/tailor-payouts'
import { loadTailorList } from '@/lib/tailor-list'

const field = 'min-h-11 w-full min-w-0 rounded-xl border border-emerald-700 bg-emerald-950 p-2 text-sm text-white'
const button = 'min-h-11 rounded-xl border border-emerald-700 px-3 text-xs font-bold text-lime-200 disabled:opacity-40'
const card = 'min-w-0 rounded-2xl border border-emerald-800 bg-emerald-950/30 p-4'
const money = (amount: number) => amount.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })

interface Report { tailors: string[]; payouts?: TailorPayout[] }

export default function TailorPayouts({ storeId, start, end, canEdit }: { storeId: 'fc' | 'br'; start: string; end: string; canEdit: boolean }) {
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [newTailor, setNewTailor] = useState('')
  useEffect(() => {
    if (!start || !end || start > end) return
    const controller = new AbortController()
    setError('')
    fetch(`/api/fc/tailors?storeId=${storeId}&start=${start}&end=${end}`, { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load tailor payouts')
        setReport(result)
      })
      .catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load tailor payouts') })
    return () => controller.abort()
  }, [storeId, start, end, refresh])

  async function post(body: Record<string, unknown>) {
    const response = await fetch('/api/fc/tailors', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Not saved')
  }
  async function run(work: () => Promise<void>, done: string) {
    setBusy(true); setError(''); setMessage('')
    try { await work(); setMessage(done); void loadTailorList(true).catch(() => undefined); setRefresh(value => value + 1) }
    catch (failure) { setError(failure instanceof Error ? failure.message : 'Not saved') }
    finally { setBusy(false) }
  }

  return <section aria-label="Tailor rates and payouts" className="space-y-3">
    <h3 className="font-bold text-white">Tailor payouts</h3>
    <p className="text-xs text-emerald-200">A garment is owed to the tailor once it is marked “Received from tailor” (dated by that handover). Tailor costs are set per outfit in Master Offline → Tailor Floor.</p>
    {error && <p role="alert" className="text-sm text-red-200">{error}</p>}
    {message && <p role="status" className="text-xs text-lime-200">{message}</p>}
    {!report && !error && <p role="status" className="text-xs text-emerald-200">Loading tailors…</p>}
    <div className="grid gap-3 sm:grid-cols-2">{report?.payouts?.map(payout => <article key={payout.tailor} className={card}>
      <h4 className="font-bold text-white">{payout.tailor}</h4>
      <dl className="mt-3 grid grid-cols-2 gap-2 text-xs text-emerald-200">
        <dt className="font-bold text-lime-200">To pay (stitched in period)</dt><dd className="font-bold text-lime-200">{money(payout.stitched.amount)} · {payout.stitched.garments} garment(s)</dd>
        <dt>With tailor now</dt><dd>{money(payout.withTailor.amount)} · {payout.withTailor.garments} garment(s)</dd>
      </dl>
      {payout.stitched.missingRate + payout.withTailor.missingRate > 0 && <p role="status" className="mt-2 text-xs text-amber-200">{payout.stitched.missingRate + payout.withTailor.missingRate} garment(s) have no tailor cost yet and are not in the totals. Set it in Tailor Floor.</p>}
      {!!payout.stitchedJobs.length && <details className="mt-3"><summary className="min-h-11 cursor-pointer text-xs font-bold text-lime-200">Stitched garments ({payout.stitchedJobs.length})</summary>
        <ul className="space-y-1 text-xs text-emerald-100">{payout.stitchedJobs.map((job, index) => <li key={`${job.orderId}:${index}`} className="border-t border-emerald-900 py-2">{job.date} · {job.orderNumber} · {job.customerName}<br />{job.garment} × {job.quantity} · {job.amount === null ? 'Cost not set' : money(job.amount)} <span className="text-emerald-400">({job.stage}{job.rateSource === 'Current rate' ? ' · current rate' : ''})</span></li>)}</ul>
      </details>}
      {!!payout.withTailorJobs.length && <details className="mt-1"><summary className="min-h-11 cursor-pointer text-xs font-bold text-lime-200">With tailor now ({payout.withTailorJobs.length})</summary>
        <ul className="space-y-1 text-xs text-emerald-100">{payout.withTailorJobs.map((job, index) => <li key={`${job.orderId}:${index}`} className="border-t border-emerald-900 py-2">{job.orderNumber} · {job.customerName}<br />{job.garment} × {job.quantity} · {job.amount === null ? 'Cost not set' : money(job.amount)} <span className="text-emerald-400">({job.stage})</span></li>)}</ul>
      </details>}
      {canEdit && <button type="button" disabled={busy} className={`${button} mt-2 border-red-800 text-red-200`} onClick={() => { if (confirm(`Remove ${payout.tailor} from the tailor list? Past jobs stay as they are.`)) void run(() => post({ action: 'remove', tailorName: payout.tailor }), `${payout.tailor} removed from the list`) }}>Remove tailor</button>}
    </article>)}</div>
    {canEdit && report && <div className="flex gap-2"><input aria-label="New tailor name" className={field} maxLength={120} placeholder="Add a tailor (name)" value={newTailor} onChange={event => setNewTailor(event.target.value)} /><button type="button" className={button} disabled={busy || !newTailor.trim()} onClick={() => void run(async () => { await post({ action: 'add', tailorName: newTailor.trim() }); setNewTailor('') }, 'Tailor added')}>Add tailor</button></div>}
  </section>
}
