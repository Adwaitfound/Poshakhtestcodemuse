'use client'

import { useCallback, useEffect, useRef, useState } from 'react'
import { createUuid } from '@/lib/create-uuid'
import { indiaDate, monthDateRange } from '@/lib/offline-order-dates'
import { PAYMENT_MODES, paymentBreakdown, type FinanceReceipt, type PaymentFinanceReport, type DigitalPaymentMode } from '@/lib/offline-payment-finance'
import CheckoutHelp from './CheckoutHelp'
import { ShiftCashPanel } from './TeamPanels'

const money = (amount: number) => amount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })
const card = 'min-w-0 break-words rounded-2xl border border-emerald-800 bg-emerald-950/30 p-4'
const input = 'min-h-11 w-full min-w-0 rounded-xl border border-emerald-700 bg-emerald-950 px-3 py-2 text-sm text-white'
const button = 'min-h-11 rounded-xl border border-emerald-700 px-3 py-2 text-xs font-bold text-lime-200 disabled:opacity-40'

export default function PaymentFinance({ storeId, canRecord = false }: { storeId: 'fc' | 'br'; canRecord?: boolean }) {
  const [start, setStart] = useState(monthDateRange().start)
  const [end, setEnd] = useState(indiaDate())
  const [report, setReport] = useState<PaymentFinanceReport | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [busy, setBusy] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const [mode, setMode] = useState<DigitalPaymentMode>('UPI')
  const [gross, setGross] = useState('')
  const [bank, setBank] = useState('')
  const [settledDate, setSettledDate] = useState(indiaDate())
  const [reference, setReference] = useState('')
  const [notes, setNotes] = useState('')
  const [classifying, setClassifying] = useState<FinanceReceipt | null>(null)
  const [verifiedMode, setVerifiedMode] = useState<typeof PAYMENT_MODES[number]>('Cash')
  const [voidId, setVoidId] = useState('')
  const [voidReason, setVoidReason] = useState('')
  const retry = useRef<{ signature: string; requestId: string } | null>(null)
  useEffect(() => {
    const controller = new AbortController()
    setReport(null); setError(''); setLoading(true)
    if (!start || !end || start > end) { setError('Choose a valid date range'); setLoading(false); return }
    async function load() {
      try {
        const response = await fetch(`/api/fc/finance?storeId=${storeId}&start=${start}&end=${end}`, { cache: 'no-store', signal: controller.signal })
        const data = await response.json()
        if (!response.ok) throw new Error(data.error || 'Could not load payment finance')
        if (!controller.signal.aborted) setReport(data)
      } catch (failure) {
        if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load payment finance')
      } finally { if (!controller.signal.aborted) setLoading(false) }
    }
    void load()
    return () => controller.abort()
  }, [storeId, start, end, refresh])
  useEffect(() => { setClassifying(null); setVoidId(''); setMessage(''); retry.current = null }, [storeId])
  const save = useCallback(async (body: Record<string, unknown>, done: () => void) => {
    setBusy(true); setError(''); setMessage('')
    try {
      const payload = { ...body, storeId }
      const signature = JSON.stringify(payload)
      if (!retry.current || retry.current.signature !== signature) retry.current = { signature, requestId: createUuid() }
      const response = await fetch('/api/fc/finance', { method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...payload, requestId: retry.current.requestId }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Finance action was not confirmed')
      retry.current = null; done(); setMessage('Recorded. Refreshing balances…'); setRefresh(value => value + 1)
    } catch (failure) { setError(failure instanceof Error ? failure.message : 'Could not save finance action') }
    finally { setBusy(false) }
  }, [storeId])
  const breakdown = report ? paymentBreakdown(report.receipts) : []
  const balance = report?.balances.find(item => item.paymentMode === mode)?.outstanding
  return <section aria-label="Payment modes and settlements" className="space-y-4">
    <header className="flex items-center justify-between gap-2"><h3 className="text-lg font-bold text-white">Collections & settlements</h3><CheckoutHelp label="Payment finance">Collections use actual receipt dates, not bill dates. Digital outstanding is the all-time verified net collection minus active gross settlements, independent of the selected date range. Bank amount plus fees equals gross settled. Cash collection is not an expected drawer balance: opening cash, cash expenses and withdrawals must also be reconciled.</CheckoutHelp></header>
    <div className="grid grid-cols-2 gap-3">
      <label className="text-xs text-emerald-200">From<input aria-label="Collection from date" type="date" className={input} value={start} onChange={event => setStart(event.target.value)} /></label>
      <label className="text-xs text-emerald-200">To<input aria-label="Collection to date" type="date" className={input} value={end} onChange={event => setEnd(event.target.value)} /></label>
    </div>
    <div className="flex gap-2"><button type="button" className={button} onClick={() => { setStart(indiaDate()); setEnd(indiaDate()) }}>Today</button><button type="button" className={button} onClick={() => { setStart(monthDateRange().start); setEnd(indiaDate()) }}>This month</button><button type="button" disabled={busy || loading} className={button} onClick={() => setRefresh(value => value + 1)}>Refresh</button></div>
    {loading && <p role="status" className="text-xs text-emerald-200">Loading verified collections…</p>}
    {error && <p role="alert" className="rounded-xl bg-red-950 p-3 text-sm text-red-200">{error}</p>}
    {message && <p role="status" className="text-xs text-lime-200">{message}</p>}
    {report && <>
      {(report.unknownDatedAmount > 0 || report.undatedAmount > 0) && <p role="status" className="rounded-xl border border-amber-800 p-3 text-xs text-amber-200">Unclassified dated receipts/refunds: {money(report.unknownDatedAmount)} · Unverified receipt dates: {money(report.undatedAmount)} (absolute amounts, all time). Digital balances exclude these and may be incomplete. Verify the mode from payment proof; never assume the bill&apos;s latest payment mode.</p>}
      <div aria-label="Collections by payment mode" className="grid grid-cols-2 gap-3 sm:grid-cols-3">
        {breakdown.map(item => <article key={item.paymentMode} className={card}><h4 className="text-sm font-bold text-lime-200">{item.paymentMode}</h4><p className="mt-2 text-xl font-bold text-white">{money(item.net)}</p><dl className="mt-2 text-xs text-emerald-200"><dt>Received</dt><dd>{money(item.collected)}</dd><dt>Refunds &amp; entry corrections</dt><dd>{money(item.refunds)}</dd></dl></article>)}
      </div>
      <section aria-label="Digital outstanding balances" className="space-y-2"><h4 className="text-sm font-bold text-white">Digital outstanding · all time</h4><div className="grid gap-2 sm:grid-cols-3">{report.balances.map(item => <article key={item.paymentMode} className={card}><p className="text-xs text-emerald-200">{item.paymentMode}</p><strong className={item.outstanding < 0 ? 'text-amber-200' : 'text-lime-200'}>{money(item.outstanding)}</strong><p className="mt-1 text-xs text-emerald-200">Net {money(item.netCollected)} · Settled {money(item.settled)}</p>{item.outstanding < 0 && <p className="text-xs text-amber-200">Over-settled after refunds or corrections. Reconcile bank adjustments.</p>}</article>)}</div></section>
      {canRecord && <details className={card}><summary className="min-h-11 cursor-pointer text-sm font-bold text-lime-200">Record bank settlement</summary>
        <fieldset disabled={busy} className="mt-3 grid grid-cols-2 gap-3">
          <label className="text-xs text-emerald-200">Payment mode<select aria-label="Settlement payment mode" className={input} value={mode} onChange={event => setMode(event.target.value as DigitalPaymentMode)}>{['UPI', 'Card', 'Bank Transfer'].map(value => <option key={value}>{value}</option>)}</select></label>
          <label className="text-xs text-emerald-200">Bank received date<input aria-label="Settlement date" type="date" max={indiaDate()} className={input} value={settledDate} onChange={event => setSettledDate(event.target.value)} /></label>
          <label className="text-xs text-emerald-200">Gross settled (₹)<input aria-label="Gross settlement amount" type="number" min="0.01" step="0.01" className={input} value={gross} onChange={event => setGross(event.target.value)} /></label>
          <label className="text-xs text-emerald-200">Bank credited (₹)<input aria-label="Bank credited amount" type="number" min="0.01" step="0.01" className={input} value={bank} onChange={event => setBank(event.target.value)} /></label>
          <p className="col-span-2 text-xs text-emerald-200">Available: {money(balance || 0)} · Fees: {money(Number(gross || 0) - Number(bank || 0))}</p>
          <label className="col-span-2 text-xs text-emerald-200">Bank / payout reference<input aria-label="Bank settlement reference" className={input} maxLength={200} value={reference} onChange={event => setReference(event.target.value)} /></label>
          <label className="col-span-2 text-xs text-emerald-200">Notes (optional)<input className={input} maxLength={500} value={notes} onChange={event => setNotes(event.target.value)} /></label>
          <button type="button" className={`${button} col-span-2 bg-emerald-800`} disabled={!gross || !bank || !reference.trim()} onClick={() => void save({ action: 'settle', paymentMode: mode, grossAmount: Number(gross), bankAmount: Number(bank), settledDate, reference, notes }, () => { setGross(''); setBank(''); setReference(''); setNotes('') })}>Confirm bank settlement</button>
        </fieldset>
      </details>}
      <details className={card}><summary className="min-h-11 cursor-pointer text-sm font-bold text-lime-200">Receipt register · {report.receipts.length}</summary>
        {!report.receipts.length && <p className="text-xs text-emerald-200">No dated receipts in this period.</p>}
        <ul className="divide-y divide-emerald-900">{report.receipts.map(receipt => <li key={`${receipt.orderId}:${receipt.receiptIndex}`} className="flex flex-wrap justify-between gap-2 py-3 text-xs">
          <div className="min-w-0"><p className="font-bold text-white">{receipt.customerName} · {receipt.orderNumber}</p><p className="text-emerald-200">{receipt.paymentMode} · {new Date(receipt.receivedAt!).toLocaleString('en-IN', { timeZone: 'Asia/Kolkata' })}</p></div>
          <strong className={receipt.amount < 0 ? 'text-red-200' : 'text-lime-200'}>{money(receipt.amount)}</strong>
          {canRecord && receipt.paymentMode === 'Unclassified' && <button type="button" disabled={busy} className={button} onClick={() => { setClassifying(receipt); setVerifiedMode('Cash') }}>Verify mode</button>}
        </li>)}</ul>
      </details>
      {classifying && <fieldset disabled={busy} className={`${card} space-y-3`}><p className="text-sm text-white">Verify {money(classifying.amount)} · {classifying.orderNumber} against payment/refund proof.</p><label className="block text-xs text-emerald-200">Verified payment mode<select aria-label="Verified receipt mode" className={input} value={verifiedMode} onChange={event => setVerifiedMode(event.target.value as typeof verifiedMode)}>{PAYMENT_MODES.map(value => <option key={value}>{value}</option>)}</select></label><div className="flex gap-2"><button type="button" className={button} onClick={() => void save({ action: 'classify', orderId: classifying.orderId, receiptIndex: classifying.receiptIndex, amount: classifying.amount, receivedAt: classifying.receivedAt, paymentMode: verifiedMode }, () => setClassifying(null))}>Confirm verified mode</button><button type="button" className={button} onClick={() => setClassifying(null)}>Cancel</button></div></fieldset>}
      <section aria-label="Bank settlement history" className={card}><h4 className="text-sm font-bold text-white">Bank credits · selected dates</h4>{!report.settlements.length && <p className="mt-2 text-xs text-emerald-200">No recorded settlements in this period.</p>}
        {report.settlements.map(settlement => <article key={settlement.id} className="mt-3 border-t border-emerald-900 pt-3 text-xs"><p className="font-bold text-lime-200">{settlement.paymentMode} · {settlement.settledDate} · {settlement.voidedAt ? 'Voided' : money(settlement.bankAmount)}</p><p className="text-emerald-200">Gross {money(settlement.grossAmount)} · Fees {money(settlement.fees)} · {settlement.reference} · {settlement.recordedBy}</p>{settlement.notes && <p className="text-emerald-200">{settlement.notes}</p>}{settlement.voidedAt ? <p className="text-amber-200">{settlement.voidReason}</p> : canRecord && <button type="button" disabled={busy} className={button} onClick={() => { setVoidId(settlement.id); setVoidReason('') }}>Void incorrect record</button>}</article>)}
        {voidId && <fieldset disabled={busy} className="mt-3 space-y-2"><label className="block text-xs text-emerald-200">Reason for voiding<input aria-label="Settlement void reason" className={input} maxLength={500} value={voidReason} onChange={event => setVoidReason(event.target.value)} /></label><button type="button" disabled={!voidReason.trim()} className={button} onClick={() => void save({ action: 'void', settlementId: voidId, reason: voidReason }, () => setVoidId(''))}>Confirm void</button><button type="button" className={button} onClick={() => setVoidId('')}>Cancel</button></fieldset>}
      </section>
      {canRecord && <details className={card}><summary className="min-h-11 cursor-pointer text-sm font-bold text-lime-200">Cash drawer counts</summary><ShiftCashPanel storeId={storeId} isAdmin /></details>}
    </>}
  </section>
}
