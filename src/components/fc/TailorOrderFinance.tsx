'use client'

import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { profitSummary, type ProfitLine } from '@/lib/offline-profit'
import { indiaDate } from '@/lib/offline-order-dates'

interface Payment { order_id: string; job_id: string; amount: number; paid_at: string; reference: string }
type Status = 'pay' | 'nocost' | 'paid' | 'with' | 'notsent' | 'unknown'
type FinanceTone = 'danger' | 'warning' | 'success' | 'neutral'
const key = (orderId: string, jobId: string) => JSON.stringify([orderId, jobId])
const money = (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2 })
const button = 'tailor-finance-button min-h-11 rounded-lg border border-gray-700 px-3 text-sm font-bold text-gray-100 hover:border-lime-500 disabled:opacity-50'
const primary = 'tailor-finance-primary min-h-11 rounded-lg bg-lime-300 px-4 text-sm font-black text-black'
const field = 'min-h-11 rounded-lg border border-gray-800 bg-black px-3 text-sm text-white'
const receivable = (line: ProfitLine) => !!line.tailorName && ['Received from tailor', 'QC', 'Ready', 'Delivered'].includes(line.tailoringStage || '')
const amountFor = (line: ProfitLine) => line.unitCost === null ? null : Math.round(line.unitCost * line.quantity * 100) / 100
const percent = (profit: number, revenue: number) => revenue > 0 ? `${(100 * profit / revenue).toFixed(1)}%` : '—'
const statusInfo: Record<Status, { label: string; tone: FinanceTone }> = {
  pay: { label: 'Back from tailor · not paid yet', tone: 'danger' },
  nocost: { label: 'Back from tailor · set tailor cost first', tone: 'warning' },
  paid: { label: '✓ Tailor paid', tone: 'success' },
  with: { label: 'Still with tailor · pay after it comes back', tone: 'neutral' },
  notsent: { label: 'Not sent to tailor yet', tone: 'neutral' },
  unknown: { label: 'Payment status loading', tone: 'neutral' },
}
const badgeColors: Record<FinanceTone, string> = {
  danger: 'bg-red-950 text-red-100',
  warning: 'bg-amber-950 text-amber-100',
  success: 'bg-lime-900 text-lime-100',
  neutral: 'bg-gray-800 text-gray-200',
}

function FinanceBadge({ tone, children }: { tone: FinanceTone; children: ReactNode }) {
  return <span data-tone={tone} className={`tailor-finance-badge rounded-full px-3 py-1 text-xs font-bold ${badgeColors[tone]}`}>{children}</span>
}

function financeTotals(lines: ProfitLine[], other: number) {
  const [, summary] = profitSummary(lines)
  const profit = summary.profit === null || summary.missingLines ? null : summary.profit - other
  return { ...summary, profit }
}

function Totals({ lines, other = 0 }: { lines: ProfitLine[]; other?: number }) {
  const { revenue, cost, missingLines, profit } = financeTotals(lines, other)
  return <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
    <span className="tailor-finance-muted text-gray-300">Client paid <strong className="tailor-finance-value text-white">{money(revenue)}</strong></span>
    <span className="tailor-finance-muted text-gray-300">Tailor <strong className="tailor-finance-value text-white">{missingLines ? 'cost not set' : money(cost)}</strong></span>
    {other > 0 && <span className="tailor-finance-muted text-gray-300">Other <strong className="tailor-finance-value text-white">{money(other)}</strong></span>}
    {profit === null
      ? <FinanceBadge tone="warning">Set tailor cost to see profit</FinanceBadge>
      : <FinanceBadge tone={profit < 0 ? 'danger' : 'success'}>Profit {money(profit)} · {percent(profit, revenue)}</FinanceBadge>}
  </div>
}

export default function TailorOrderFinance({ storeId, orderId, revision = 0 }: { storeId: 'fc' | 'br'; orderId?: string; revision?: string | number }) {
  const [lines, setLines] = useState<ProfitLine[] | null>(null)
  const [excluded, setExcluded] = useState(0)
  const [payments, setPayments] = useState<Payment[] | null>(null)
  const [expenses, setExpenses] = useState<{ order_id: string; amount: number }[] | null>(null)
  const [reportError, setReportError] = useState('')
  const [paymentError, setPaymentError] = useState('')
  const [expenseError, setExpenseError] = useState('')
  const [filter, setFilter] = useState('all')
  const [search, setSearch] = useState('')
  const [limit, setLimit] = useState(20)
  const [selected, setSelected] = useState<ProfitLine | null>(null)
  const [reference, setReference] = useState('')
  const [busy, setBusy] = useState(false)
  const [reload, setReload] = useState(0)
  const params = new URLSearchParams({ storeId, ...(orderId ? { orderId } : {}) }).toString()
  useEffect(() => {
    const controller = new AbortController()
    setLines(null); setPayments(null); setReportError(''); setPaymentError('')
    setExpenses(null); setExpenseError('')
    async function read(url: string) {
      const response = await fetch(url, { signal: controller.signal, cache: 'no-store' })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not load tailoring finances.')
      return data
    }
    void read(`/api/fc/profit?${params}&tailoring=1`).then(data => {
      if (!controller.signal.aborted) { setLines(data.lines); setExcluded(data.excludedBills) }
    }).catch(error => { if (!controller.signal.aborted) setReportError(error.message) })
    void read(`/api/fc/order-expenses?${params}`).then(data => {
      if (!controller.signal.aborted) setExpenses(data.expenses || [])
    }).catch(error => { if (!controller.signal.aborted) setExpenseError(error.message) })
    void read(`/api/fc/tailor-payments?${params}`).then(data => {
      if (!controller.signal.aborted) setPayments(data.payments)
    }).catch(error => { if (!controller.signal.aborted) setPaymentError(error.message) })
    return () => controller.abort()
  }, [params, revision, reload])
  const paid = useMemo(() => new Map(payments?.map(payment => [key(payment.order_id, payment.job_id), payment])), [payments])
  const groups = useMemo(() => {
    const result = new Map<string, ProfitLine[]>()
    for (const line of lines || []) {
      const group = result.get(line.orderId) || []
      group.push(line)
      result.set(line.orderId, group)
    }
    return Array.from(result.values()).reverse()
  }, [lines])
  const otherFor = (ids: Set<string>) => (expenses || []).filter(expense => ids.has(expense.order_id)).reduce((sum, expense) => sum + Number(expense.amount), 0)
  const status = (line: ProfitLine): Status => !payments ? 'unknown' : paid.has(key(line.orderId, line.id)) ? 'paid'
    : receivable(line) ? (amountFor(line) === null ? 'nocost' : 'pay')
    : ['Sent to tailor', 'Rework'].includes(line.tailoringStage || '') ? 'with' : 'notsent'
  const withPaidCosts = (values: ProfitLine[]) => values.map(line => {
    const payment = paid.get(key(line.orderId, line.id))
    return payment ? { ...line, unitCost: Number(payment.amount) / line.quantity } : line
  })
  const overview = useMemo(() => {
    const counts: Record<Status, number> = { pay: 0, nocost: 0, paid: 0, with: 0, notsent: 0, unknown: 0 }
    let toPay = 0, paidTotal = 0, revenue = 0, profit = 0, counted = 0
    for (const line of lines || []) {
      const state = status(line)
      counts[state]++
      if (state === 'pay') toPay += amountFor(line) || 0
      if (state === 'paid') paidTotal += Number(paid.get(key(line.orderId, line.id))?.amount || 0)
    }
    for (const group of groups) {
      const costed = withPaidCosts(group)
      if (costed.some(line => line.unitCost === null)) continue
      const [, summary] = profitSummary(costed)
      counted++; revenue += summary.revenue; profit += (summary.profit || 0) - otherFor(new Set([group[0].orderId]))
    }
    return { counts, toPay, paidTotal, revenue, profit, counted }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [lines, payments, expenses, groups])
  const visible = groups.filter(group => group.some(line => (filter === 'all' || status(line) === filter)
    && [line.orderNumber, line.customerName, line.name, line.tailorName].some(value => value?.toLowerCase().includes(search.trim().toLowerCase()))))

  async function record(line: ProfitLine) {
    setBusy(true); setPaymentError('')
    try {
      const response = await fetch(`/api/fc/tailor-payments?${params}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: line.orderId, jobId: line.id, amount: amountFor(line), reference }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Payment was not recorded.')
      setPayments(previous => [...(previous || []), data.payment])
      setSelected(null); setReference('')
    } catch (error) { setPaymentError(error instanceof Error ? error.message : 'Payment was not recorded.') }
    finally { setBusy(false) }
  }

  const chips: [string, string, number][] = [
    ['pay', 'Need paying', overview.counts.pay], ['nocost', 'Cost not set', overview.counts.nocost], ['paid', 'Paid', overview.counts.paid],
    ['with', 'With tailor', overview.counts.with], ['notsent', 'Not sent yet', overview.counts.notsent], ['all', 'All', lines?.length || 0],
  ]
  const refresh = <button type="button" className={button} disabled={busy} onClick={() => setReload(value => value + 1)}>Refresh</button>
  const breakdown = <>
    {reportError && <p role="alert" className="tailor-finance-value text-sm text-red-200" data-tone="danger">{reportError}</p>}
    {paymentError && <p role="alert" className="tailor-finance-value text-sm text-amber-200" data-tone="warning">{paymentError}</p>}
    {expenseError && <p role="alert" className="tailor-finance-value text-sm text-amber-200" data-tone="warning">{expenseError}</p>}
    {!lines && !reportError && <p role="status">Loading tailoring figures…</p>}
    {excluded > 0 && <p className="tailor-finance-value text-sm text-amber-200" data-tone="warning">{excluded} bill(s) could not be matched and are left out of profit.</p>}
    {!orderId && lines && <dl className="grid grid-cols-2 gap-2 lg:grid-cols-4">
      {[
        ['To pay tailors now', money(overview.toPay), `${overview.counts.pay} outfit(s) back, not paid${overview.counts.nocost ? ` · ${overview.counts.nocost} need a cost` : ''}`, 'text-red-300'],
        ['Paid to tailors', money(overview.paidTotal), `${overview.counts.paid} outfit(s) recorded here`, 'text-lime-300'],
        ['Still with tailors', String(overview.counts.with), 'outfit(s) · pay when they come back', 'text-amber-300'],
        ['Profit on costed orders', money(overview.profit), `${percent(overview.profit, overview.revenue)} margin · ${overview.counted} of ${groups.length} orders`, overview.profit < 0 ? 'text-red-300' : 'text-lime-300'],
      ].map(([label, value, note, tone]) => <div key={label} className="rounded-xl border border-gray-800 bg-[#111] p-3">
        <dt className="text-xs font-bold uppercase tracking-wide text-gray-400">{label}</dt>
        <dd className={`mt-1 text-2xl font-black ${tone}`}>{value}</dd>
        <dd className="text-xs text-gray-400">{note}</dd>
      </div>)}
    </dl>}
    <details className="tailor-finance-muted text-xs text-gray-400"><summary className="tailor-finance-value min-h-11 cursor-pointer py-3 font-bold text-gray-300">How these numbers work</summary>
      <p>{orderId ? 'Client charged' : 'Client paid'} = tailoring charges on the bill after discounts (products not included). Profit = tailoring charges − tailor cost − other costs for the order. Margin = profit ÷ tailoring charges. “Not paid yet” only means no payment has been recorded in this app, so check older jobs before paying.</p>
    </details>
    {!orderId && <div className="space-y-2">
      <div role="group" aria-label="Tailor payment status" className="flex flex-wrap gap-2">
        {chips.map(([value, label, count]) => <button key={value} type="button" aria-pressed={filter === value} onClick={() => { setFilter(value); setLimit(20) }}
          className={`min-h-11 rounded-full border px-4 text-sm font-bold ${filter === value ? 'border-lime-400 bg-lime-300/10 text-lime-300' : 'border-gray-800 text-gray-300 hover:border-gray-600'}`}>{label} <span className="text-gray-500">{count}</span></button>)}
      </div>
      <input className={`${field} w-full`} aria-label="Find order or tailor" value={search} onChange={event => { setSearch(event.target.value); setLimit(20) }} placeholder="Find order, customer or tailor" />
    </div>}
    {lines && !visible.length && <p className="tailor-finance-muted text-sm text-gray-400">Nothing here.</p>}
    {visible.slice(0, limit).map(group => <article key={group[0].orderId} className="tailor-finance-jobs space-y-3 rounded-xl border border-gray-800 bg-[#111] p-3">
      {!orderId && <div className="space-y-2"><h4 className="font-black">{group[0].orderNumber} <span className="font-normal text-gray-400">· {group[0].customerName}</span></h4><Totals lines={withPaidCosts(group)} other={otherFor(new Set([group[0].orderId]))} /></div>}
      {group.map(line => {
        const payment = paid.get(key(line.orderId, line.id))
        const cost = payment ? Number(payment.amount) : amountFor(line)
        const state = status(line)
        const info = statusInfo[state]
        const editing = selected?.id === line.id && selected.orderId === line.orderId
        return <div key={line.id} className="tailor-finance-job space-y-2 border-t border-gray-800 pt-3">
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div className="min-w-0">
              <p className="font-semibold">{line.name} × {line.quantity} <span className="tailor-finance-muted font-normal text-gray-400">· {line.tailorName || 'No tailor yet'}</span></p>
              <p className="tailor-finance-muted text-sm text-gray-300">Client {money(line.netRevenue)} · Tailor {cost === null ? <span className="tailor-finance-value text-amber-300" data-tone="warning">not set</span> : money(cost)}{cost !== null && <> · <strong className={`tailor-finance-value tailor-finance-earnings ${line.netRevenue < cost ? 'text-red-300' : 'text-lime-300'}`} data-tone={line.netRevenue < cost ? 'danger' : 'success'}>earns {money(line.netRevenue - cost)}</strong></>}</p>
            </div>
            <FinanceBadge tone={info.tone}>{info.label}</FinanceBadge>
          </div>
          {payment && <p className="tailor-finance-value text-xs text-lime-200" data-tone="success">Paid {money(Number(payment.amount))} on {indiaDate(new Date(payment.paid_at))} · {payment.reference}</p>}
          {state === 'nocost' && <p className="tailor-finance-value text-xs text-amber-200" data-tone="warning">Set this tailor&apos;s cost on the Tailor cost per outfit tab, or on the job card under Jobs.</p>}
          {state === 'pay' && cost !== null && !editing && <button className={primary} type="button" disabled={busy} onClick={() => { setSelected(line); setReference('') }}>Pay {line.tailorName} {money(cost)}</button>}
          {editing && <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); if (!busy && reference.trim()) void record(line) }}>
            <input required className={field} aria-label="Payment reference" maxLength={120} value={reference} onChange={event => setReference(event.target.value)} placeholder="How paid? e.g. Cash, UPI ref" />
            <button type="submit" className={`${primary} disabled:opacity-50`} disabled={busy || !reference.trim() || cost === null}>{busy ? 'Recording…' : cost !== null ? `Record ${money(cost)} paid` : 'Cost unavailable'}</button>
            <button type="button" className={button} disabled={busy} onClick={() => setSelected(null)}>Cancel</button>
          </form>}
        </div>
      })}
    </article>)}
    {visible.length > limit && <button className={button} type="button" onClick={() => setLimit(value => value + 20)}>Show more orders</button>}
  </>

  const other = orderId ? otherFor(new Set([orderId])) : 0
  const totals = orderId && lines?.length ? financeTotals(withPaidCosts(lines), other) : null
  const profit = payments && expenses ? totals?.profit ?? null : null
  const noTotals = reportError ? 'Unavailable' : lines ? '—' : 'Loading…'
  const awaitingCosts = paymentError ? 'Unavailable' : 'Loading…'
  const awaitingProfit = paymentError || expenseError ? 'Unavailable' : 'Loading…'
  const metrics = [
    { label: 'Client charged', value: totals ? money(totals.revenue) : noTotals },
    { label: 'Tailor charge', value: !totals ? noTotals : !payments ? awaitingCosts : totals.missingLines ? 'Not set' : money(totals.cost) },
    {
      label: 'Profit',
      value: !totals ? noTotals : !payments || !expenses ? awaitingProfit : profit === null ? 'Not available' : money(profit),
      tone: profit === null ? undefined : profit < 0 ? 'danger' : 'success',
    },
  ]

  return <section aria-label="Tailoring payments and margin" className="tailor-finance space-y-4 rounded-xl border border-gray-800 bg-[#0d0d0d] p-3 text-white sm:p-4">
    {orderId ? <details className="group/finance">
      <summary className="cursor-pointer list-none space-y-2 rounded-xl [&::-webkit-details-marker]:hidden">
        <span className="flex items-center justify-between gap-2">
          <span className="font-bold">Tailor payment &amp; profit</span>
          <span aria-hidden="true" className="tailor-finance-muted flex items-center gap-1 text-xs font-semibold">Details <span className="text-base leading-none group-open/finance:rotate-90">›</span></span>
        </span>
        <span className="grid grid-cols-3 gap-1.5 sm:gap-2">
          {metrics.map(({ label, value, tone }) => <span key={label} data-tone={tone} className="tailor-finance-metric min-w-0 break-words rounded-xl px-2 py-2 sm:px-3">
            <span className="tailor-finance-muted block text-xs">{label}</span>
            <strong className="block text-sm tabular-nums sm:text-base">{value}</strong>
          </span>)}
        </span>
      </summary>
      <div className="mt-4 space-y-3 border-t border-[#e5ece2] pt-3">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {refresh}
          {expenses && other > 0 && <span className="tailor-finance-muted text-sm">Other costs {money(other)}</span>}
          {totals && profit !== null && <span className="tailor-finance-muted text-sm">Margin {percent(profit, totals.revenue)}</span>}
        </div>
        {breakdown}
      </div>
    </details> : <>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-lg font-black">Tailor payments &amp; profit</h3>
        {refresh}
      </header>
      {breakdown}
    </>}
  </section>
}
