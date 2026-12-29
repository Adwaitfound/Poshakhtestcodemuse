'use client'

import { useCallback, useEffect, useState } from 'react'

type AnyRow = Record<string, any>
const inr = (v: unknown) => `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-2xl bg-gray-950 p-3 text-center">
      <p className="break-words text-lg font-extrabold tabular-nums text-white">{value}</p>
      <p className="mt-0.5 text-[11px] leading-tight text-gray-400">{label}</p>
    </div>
  )
}


function CAMethodCard({ ca, title }: { ca: AnyRow; title: string }) {
  if (!ca) return null
  return (
    <section className="rounded-3xl border border-lime-800 bg-gray-900 p-4">
      <h3 className="text-base font-extrabold text-white">{title}</h3>
      <p className="mt-1 text-sm leading-6 text-gray-400">
        CA method, order by order: pending = expected − actually settled, and settled = forward − reverse settlement.
        Myntra pays out <b className="text-gray-200">postpaid only</b>, so only postpaid settled counts as bank payout.
      </p>
      {!ca.ready ? (
        <p className="mt-3 rounded-2xl border border-amber-600 bg-amber-950 p-3 text-sm leading-6 text-amber-100">
          This file has no expected/projected settlement column, so pending shortfall cannot be calculated yet.
          Upload the Myntra order-flow / settlement file with expected and settled amounts.
        </p>
      ) : (
        <>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Stat label="postpaid expected" value={inr(ca.bankPayoutExpected)} />
            <Stat label="postpaid settled (bank payout)" value={inr(ca.bankPayoutSettled)} />
            <Stat label="postpaid pending shortfall" value={inr(ca.bankPayoutPending)} />
            <Stat label="orders checked" value={String(ca.orders || 0)} />
          </div>
          <p className="mt-3 text-sm leading-6 text-gray-300">
            Postpaid: {ca.postpaid?.fullySettled || 0} fully settled · {ca.postpaid?.partlySettled || 0} partly settled · {ca.postpaid?.unsettled || 0} unsettled
            {ca.postpaid?.overSettled ? ` · ${ca.postpaid.overSettled} over-settled` : ''}
          </p>
          <p className="mt-1 text-sm leading-6 text-gray-400">
            Prepaid (not bank payout): expected {inr(ca.prepaid?.expected)} · settled {inr(ca.prepaid?.settled)} · pending {inr(ca.prepaid?.pending)} · {ca.prepaid?.orders || 0} orders
          </p>
          {!ca.hasPaymentType && (
            <p className="mt-2 text-sm leading-6 text-amber-200">
              No prepaid/postpaid column in this file, so the split above is empty — totals: expected {inr(ca.totalExpected)} · settled {inr(ca.totalSettled)} · pending {inr(ca.totalPending)}.
            </p>
          )}
          {(ca.topPending || []).length > 0 && (
            <div className="mt-4 space-y-2">
              <p className="text-sm font-extrabold text-white">Biggest pending shortfalls</p>
              {(ca.topPending || []).slice(0, 10).map((o: AnyRow, i: number) => (
                <div key={i} className="min-w-0 rounded-2xl border border-gray-700 bg-gray-950 p-4">
                  <div className="flex flex-col gap-1 min-[420px]:flex-row min-[420px]:items-baseline min-[420px]:justify-between min-[420px]:gap-3">
                    <span className="min-w-0 break-all font-bold text-white">{o.orderId}</span>
                    <span className="shrink-0 font-extrabold tabular-nums text-amber-300">{inr(o.pending)} pending</span>
                  </div>
                  <p className="mt-1 text-xs leading-5 text-gray-400">
                    {o.paymentType} · {String(o.status).replace(/-/g, ' ')} · expected {inr(o.expected)} · settled {inr(o.settled)}
                    {(o.forward || o.reverse) ? ` · forward ${inr(o.forward)} − reverse ${inr(o.reverse)}` : ''}
                  </p>
                </div>
              ))}
            </div>
          )}
        </>
      )}
    </section>
  )
}

export default function MyntraSettlementImport({ onImported }: { onImported?: () => void | Promise<void> }) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<AnyRow | null>(null)
  const [saved, setSaved] = useState<AnyRow | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')

  const loadSaved = useCallback(async () => {
    try {
      const res = await fetch('/api/finance/myntra-settlements?days=90', { credentials: 'include' })
      const json = await res.json()
      if (res.ok) setSaved(json)
    } catch { /* preview/import still works */ }
  }, [])
  useEffect(() => { void loadSaved() }, [loadSaved])

  async function submit(mode: 'preview' | 'import') {
    if (!file) { setError('Choose the Myntra settlement file first.'); return }
    if (mode === 'import' && !preview) { setError('Preview the file before importing.'); return }
    setBusy(true); setError(''); setMessage('')
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('mode', mode)
      const res = await fetch('/api/finance/myntra-settlements', { method: 'POST', body: form, credentials: 'include' })
      const json = await res.json()
      if (!res.ok && mode === 'preview') throw new Error(json.error || 'Could not read this settlement file')
      setPreview(json)
      if (mode === 'import') {
        setMessage(json.message || json.error || 'Import finished.')
        await loadSaved()
        if (json.imported) await onImported?.()
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Myntra settlement import failed')
    } finally { setBusy(false) }
  }

  const summary = preview?.summary
  return (
    <div className="min-w-0 max-w-full space-y-4 overflow-x-clip">
      <section className="rounded-3xl border border-gray-700 bg-gray-900 p-4">
        <h3 className="text-base font-extrabold text-white">Myntra settlements</h3>
        <p className="mt-1 text-sm leading-6 text-gray-400">
          Download the settlement / order-flow report from Myntra Partner Portal (desktop view), then upload it here. PnL workbooks also work — the detail sheet is read automatically.
          CSV or Excel works. Preview first — nothing is saved until you confirm import.
        </p>
        {saved && !saved.ready && (
          <p className="mt-3 rounded-2xl border border-amber-600 bg-amber-950 p-3 text-sm leading-6 text-amber-100">
            Import screen is ready. Saving needs one database migration, so preview totals will show here first and import will clearly say if rows could not be saved yet.
          </p>
        )}
        {saved?.ready && saved.summary && (
          <div className="mt-3 grid grid-cols-2 gap-2 sm:grid-cols-3">
            <Stat label="saved rows · 90 days" value={String(saved.summary.rows || 0)} />
            <Stat label="gross" value={inr(saved.summary.grossAmount)} />
            <Stat label="net payable" value={inr(saved.summary.netPayable)} />
          </div>
        )}
        {saved?.ready && saved.caMethod?.ready && (
          <div className="mt-4"><CAMethodCard ca={saved.caMethod} title="CA postpaid truth · saved rows (90 days)" /></div>
        )}
        <label className="mt-4 block text-sm font-bold text-gray-200">
          Settlement file
          <input type="file" accept=".csv,.tsv,.xlsx" disabled={busy}
            onChange={event => { setFile(event.target.files?.[0] || null); setPreview(null); setError(''); setMessage('') }}
            className="mt-2 block min-h-14 w-full min-w-0 max-w-full rounded-2xl border border-gray-600 bg-gray-950 p-3 text-base text-gray-200 file:mr-3 file:min-h-11 file:rounded-xl file:border-0 file:bg-lime-400 file:px-4 file:py-2.5 file:font-extrabold file:text-black" />
        </label>
        <button type="button" disabled={busy || !file} onClick={() => void submit('preview')}
          className="mt-3 min-h-14 w-full rounded-2xl bg-lime-400 px-4 py-3 text-base font-extrabold text-black touch-manipulation active:scale-[0.98] disabled:opacity-40">
          {busy ? 'Reading file…' : 'Preview settlement file'}
        </button>
        {error && <p role="alert" className="mt-3 rounded-2xl border border-red-700 bg-red-950 p-3 text-sm text-red-100">{error}</p>}
        {message && <p role="status" className="mt-3 rounded-2xl border border-lime-700 bg-lime-950 p-3 text-sm text-lime-100">{message}</p>}
      </section>

      {summary && (
        <section className="rounded-3xl border border-gray-700 bg-gray-900 p-4">
          <h3 className="break-all text-base font-extrabold text-white">Preview · {preview.fileName}</h3>
          <p className="mt-1 text-xs text-gray-400">
            {summary.rows} rows · {summary.orders} orders
            {summary.firstDate ? ` · ${summary.firstDate} to ${summary.lastDate}` : ''}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Stat label="gross sales" value={inr(summary.grossAmount)} />
            <Stat label="net payable" value={inr(summary.netPayable)} />
            <Stat label="commission" value={inr(summary.commission)} />
            <Stat label="fees + GST" value={inr((summary.fees || 0) + (summary.gst || 0))} />
            <Stat label="shipping" value={inr(summary.shipping)} />
            <Stat label="returns / refunds" value={inr(summary.returns)} />
          </div>
          <p className="mt-3 text-sm text-gray-300">Total deductions: <b className="text-white">{inr(summary.deductions)}</b></p>
          {(preview.warnings || []).map((w: string) => (
            <p key={w} className="mt-2 text-sm leading-6 text-amber-200">• {w}</p>
          ))}
          <div className="mt-4 space-y-2">
            {(preview.rows || []).slice(0, 5).map((r: AnyRow, i: number) => (
              <div key={i} className="min-w-0 rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <div className="flex flex-col gap-1 min-[420px]:flex-row min-[420px]:items-baseline min-[420px]:justify-between min-[420px]:gap-3">
                  <span className="min-w-0 break-all font-bold text-white">{r.orderId || r.settlementId || 'Settlement row'}</span>
                  <span className="shrink-0 font-extrabold tabular-nums text-lime-300">{inr(r.netPayable)}</span>
                </div>
                <p className="mt-1 text-xs leading-5 text-gray-400">
                  {r.settlementDate || 'No date'} · gross {inr(r.grossAmount)}
                  {r.styleId ? ` · style ${r.styleId}` : ''}{r.sku ? ` · ${r.sku}` : ''}
                </p>
              </div>
            ))}
          </div>
          {preview.caMethod && <div className="mt-4"><CAMethodCard ca={preview.caMethod} title="CA postpaid truth · this file" /></div>}
          <button type="button" disabled={busy} onClick={() => void submit('import')}
            className="mt-4 min-h-14 w-full rounded-2xl bg-lime-400 px-4 py-3 text-base font-extrabold text-black touch-manipulation active:scale-[0.98] disabled:opacity-40">
            {busy ? 'Importing…' : `Import ${summary.rows} settlement rows`}
          </button>
          <p className="mt-2 text-center text-xs text-gray-500">Duplicates are skipped automatically.</p>
        </section>
      )}
    </div>
  )
}
