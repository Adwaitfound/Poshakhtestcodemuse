'use client'

import React, { useCallback, useEffect, useMemo, useState } from 'react'

const Finance = React.lazy(() => import('./Finance'))
const FinancialInsights = React.lazy(() => import('./FinancialInsights'))
const MyntraSettlementImport = React.lazy(() => import('./MyntraSettlementImport'))

type AnyRow = Record<string, any>
const inr = (v: unknown) => `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`
const pct = (v: unknown) => `${(Number(v) || 0).toFixed(0)}%`
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const cleanName = (v: unknown, fallback = 'Unnamed product') => {
  const s = String(v || '').trim()
  return !s || UUID_RE.test(s) ? fallback : s
}
const cleanLocation = (v: unknown) => {
  const s = String(v || '').trim().toLowerCase()
  if (s === 'br' || s.includes('baner')) return 'Baner'
  if (s === 'fc' || s.includes('fc road')) return 'FC Road'
  return s ? String(v) : '—'
}

type DivisionId = 'all' | 'fc' | 'baner' | 'online' | 'stores' | 'online_stores'
const DIVISIONS: { id: DivisionId; label: string; hint: string }[] = [
  { id: 'all', label: 'All', hint: 'Everything together' },
  { id: 'fc', label: 'FC Road', hint: 'FC store only' },
  { id: 'baner', label: 'Baner', hint: 'Baner store only' },
  { id: 'online', label: 'Online', hint: 'Website + marketplaces' },
  { id: 'stores', label: 'FC + Baner', hint: 'Both stores' },
  { id: 'online_stores', label: 'Online + Stores', hint: 'Online plus both stores' },
]

function divisionOf(channel: string): 'fc' | 'baner' | 'online' | 'store_other' {
  const s = channel.toLowerCase()
  if (s.includes('fc road')) return 'fc'
  if (s.includes('baner')) return 'baner'
  if (s.startsWith('store')) return 'store_other'
  return 'online'
}
function inDivision(channel: string, div: DivisionId): boolean {
  const d = divisionOf(channel)
  if (div === 'all' || div === 'online_stores') return true
  if (div === 'fc') return d === 'fc'
  if (div === 'baner') return d === 'baner'
  if (div === 'online') return d === 'online'
  if (div === 'stores') return d !== 'online'
  return true
}

function sumChannels(rows: AnyRow[]) {
  const s = { orders: 0, units: 0, revenue: 0, knownCost: 0, predictedCost: 0, adsAllocated: 0, contribution: 0, predictedContribution: 0, costedOrders: 0 }
  for (const c of rows) {
    s.orders += Number(c.orders) || 0
    s.units += Number(c.units) || 0
    s.revenue += Number(c.revenue) || 0
    s.knownCost += Number(c.knownCost) || 0
    s.predictedCost += Number(c.predictedCost) || 0
    s.adsAllocated += Number(c.adsAllocated) || 0
    s.contribution += Number(c.contribution) || 0
    s.predictedContribution += Number(c.predictedContribution) || 0
    s.costedOrders += Number(c.costedOrders) || 0
  }
  return {
    ...s,
    marginPct: s.revenue > 0 ? (s.contribution / s.revenue) * 100 : 0,
    costCoveragePct: s.orders > 0 ? (s.costedOrders / s.orders) * 100 : 0,
    verified: s.orders > 0 && s.costedOrders / s.orders >= 0.95,
    avgBill: s.orders > 0 ? s.revenue / s.orders : 0,
  }
}

function Row({ label, value, tone = 'text-white' }: { label: string; value: string; tone?: string }) {
  return (
    <div className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 py-2">
      <span className="min-w-0 text-sm leading-5 text-gray-400">{label}</span>
      <span className={`min-w-0 break-words text-right text-base font-bold tabular-nums ${tone}`}>{value}</span>
    </div>
  )
}

function Section({ title, sub, children, defaultOpen = false }: { title: string; sub?: string; children: React.ReactNode; defaultOpen?: boolean }) {
  const [open, setOpen] = useState(defaultOpen)
  return (
    <section className="min-w-0 overflow-hidden rounded-3xl border border-gray-700 bg-gray-900">
      <button type="button" onClick={() => setOpen(v => !v)} aria-expanded={open}
        className="flex min-h-16 w-full items-center justify-between gap-3 px-4 py-3 text-left touch-manipulation active:bg-gray-800 sm:px-5">
        <span className="min-w-0">
          <span className="block text-base font-extrabold text-white">{title}</span>
          {sub && <span className="mt-0.5 block text-xs leading-4 text-gray-400">{sub}</span>}
        </span>
        <span aria-hidden className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-gray-600 text-xl font-extrabold text-lime-300">{open ? '−' : '+'}</span>
      </button>
      {open && <div className="space-y-2 px-4 pb-4 sm:px-5 sm:pb-5">{children}</div>}
    </section>
  )
}

export default function MoneyTruth({ inventoryItems = [], allOrders = [] }: { inventoryItems?: any[]; allOrders?: any[] }) {
  const [view, setView] = useState<'truth' | 'bank' | 'myntra' | 'insights'>('truth')
  const [days, setDays] = useState(30)
  const [division, setDivision] = useState<DivisionId>('all')
  const [data, setData] = useState<AnyRow | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)
  const [simPrice, setSimPrice] = useState(1999)
  const [simQty, setSimQty] = useState(3)
  const [simOffer, setSimOffer] = useState<'none'|'b2g1'|'15'|'20'|'25'>('b2g1')
  const [simMargin, setSimMargin] = useState(65)

  const load = useCallback(async (fresh = false) => {
    setLoading(true); setError('')
    try {
      const res = await fetch(`/api/finance/money-truth?days=${days}${fresh ? '&fresh=1' : ''}`, { credentials: 'include' })
      const json = await res.json()
      if (!res.ok) throw new Error(json.error || 'Money Truth could not load')
      setData(json)
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Money Truth could not load')
    } finally { setLoading(false) }
  }, [days])

  useEffect(() => { void load() }, [load])

  const channels: AnyRow[] = data?.channels || []
  const selected = useMemo(
    () => sumChannels(channels.filter(c => inDivision(String(c.channel || ''), division))),
    [channels, division],
  )
  const divisionCards = useMemo(
    () => DIVISIONS.map(d => ({ ...d, ...sumChannels(channels.filter(c => inDivision(String(c.channel || ''), d.id))) })),
    [channels],
  )
  const topSkus = (data?.topSkus || []).filter((r: AnyRow) => inDivision(String(r.channel || ''), division)).slice(0, 10)
  const weakSkus = (data?.bottomSkus || []).filter((r: AnyRow) => inDivision(String(r.channel || ''), division)).slice(0, 5)
  const selectedLabel = DIVISIONS.find(d => d.id === division)?.label || 'All'

  return (
    <div className="money-truth-mobile mx-auto w-full min-w-0 max-w-full space-y-4 overflow-x-clip pb-[calc(6rem+env(safe-area-inset-bottom))] sm:max-w-3xl">
      <div>
        <h2 className="text-2xl font-extrabold text-white">Money Truth</h2>
        <p className="mt-1 text-sm text-gray-400">Profit first. Tap a section to open it.</p>
      </div>

      <div className="grid grid-cols-2 gap-2 min-[480px]:grid-cols-4" role="tablist" aria-label="Money Truth sections">
        {([
          ['truth', 'Truth'],
          ['bank', 'Bank'],
          ['myntra', 'Myntra'],
          ['insights', 'Insights'],
        ] as const).map(([id, label]) => (
          <button key={id} type="button" role="tab" aria-selected={view === id} onClick={() => setView(id)}
            className={`min-h-14 rounded-2xl px-2 py-3 text-base font-extrabold touch-manipulation focus-visible:outline focus-visible:outline-2 focus-visible:outline-lime-300 active:scale-[0.98] ${view === id ? 'bg-lime-400 text-black' : 'border border-gray-600 bg-gray-900 text-gray-100'}`}>
            {label}
          </button>
        ))}
      </div>

      {view === 'bank' && (
        <React.Suspense fallback={<p className="py-10 text-center text-lime-300">Loading bank finance…</p>}>
          <section className="rounded-3xl border border-gray-700 bg-gray-900 p-4">
            <h3 className="text-base font-extrabold text-white">Bank statements</h3>
            <p className="mt-1 text-sm leading-6 text-gray-400">
              At month end, upload the bank statement below. Preview first, confirm import, then classify rows.
              Bank credits/debits update cash and reconciliation; they are not counted as profit until classified and matched.
            </p>
          </section>
          <div className="money-truth-embed min-w-0 max-w-full overflow-x-clip">
            <Finance />
          </div>
        </React.Suspense>
      )}

      {view === 'myntra' && (
        <React.Suspense fallback={<p className="py-10 text-center text-lime-300">Loading Myntra settlements…</p>}>
          <MyntraSettlementImport onImported={() => load(true)} />
        </React.Suspense>
      )}

      {view === 'insights' && (
        <React.Suspense fallback={<p className="py-10 text-center text-lime-300">Loading insights…</p>}>
          <div className="money-truth-embed min-w-0 max-w-full overflow-x-clip">
            <FinancialInsights inventoryItems={inventoryItems} allOrders={allOrders} />
          </div>
        </React.Suspense>
      )}

      {view === 'truth' && (<>

      <div className="grid grid-cols-3 gap-2 min-[480px]:grid-cols-4">
        {[7, 30, 90].map(d => (
          <button key={d} type="button" onClick={() => setDays(d)}
            className={`min-h-14 rounded-2xl px-2 py-3 text-base font-extrabold touch-manipulation active:scale-[0.98] ${days === d ? 'bg-lime-400 text-black' : 'border border-gray-600 bg-gray-900 text-gray-200'}`}>
            {d} days
          </button>
        ))}
        <button type="button" onClick={() => void load(true)}
          className="col-span-3 min-h-14 rounded-2xl border border-gray-600 bg-gray-900 px-4 py-3 text-base font-extrabold text-gray-200 touch-manipulation active:scale-[0.98] min-[480px]:col-span-1">Refresh</button>
      </div>

      {loading && <p className="py-10 text-center text-lime-300">Loading…</p>}
      {error && <p role="alert" className="rounded-2xl border border-red-700 bg-red-950 p-4 text-sm text-red-100">{error}</p>}

      {data && !loading && (
        <>
          {/* Division picker */}
          <div className="-mx-1 flex gap-2 overflow-x-auto px-1 pb-1" aria-label="Division">
            {DIVISIONS.map(d => (
              <button key={d.id} type="button" onClick={() => setDivision(d.id)}
                className={`min-h-12 shrink-0 rounded-full px-4 py-2.5 text-sm font-extrabold touch-manipulation active:scale-[0.98] ${division === d.id ? 'bg-lime-400 text-black' : 'border border-gray-600 bg-gray-900 text-gray-100'}`}>
                {d.label}
              </button>
            ))}
          </div>

          {!selected.verified && selected.orders > 0 && (
            <p role="alert" className="rounded-2xl border border-amber-600 bg-amber-950 p-4 text-sm leading-6 text-amber-100">
              <b>{selectedLabel} profit is not verified yet.</b> Cost is known for only {pct(selected.costCoveragePct)} of orders.
              Revenue is real; profit will change once missing costs are filled.
            </p>
          )}

          {/* Big simple summary */}
          <section className="min-w-0 rounded-3xl border-2 border-lime-400/60 bg-gray-900 p-4 sm:p-5">
            <p className="text-xs font-bold uppercase tracking-wide text-gray-400">{selectedLabel} · last {days} days</p>
            <p className="mt-2 break-words text-[clamp(2rem,11vw,2.75rem)] font-extrabold leading-none tabular-nums text-white">{inr(selected.revenue)}</p>
            <p className="text-sm text-gray-400">revenue · {selected.orders} orders · avg bill {inr(selected.avgBill)}</p>
            <div className="mt-4 grid grid-cols-2 gap-2">
              <div className="rounded-2xl bg-gray-950 p-3">
                <p className={`break-words text-xl font-extrabold tabular-nums ${selected.predictedContribution >= 0 ? 'text-lime-300' : 'text-red-300'}`}>{inr(selected.predictedContribution)}</p>
                <p className="mt-0.5 text-xs text-gray-400">predicted profit{selected.adsAllocated > 0 ? ' after ads' : ''}</p>
              </div>
              <div className="rounded-2xl bg-gray-950 p-3">
                <p className={`break-words text-xl font-extrabold tabular-nums ${selected.verified ? 'text-lime-300' : 'text-amber-300'}`}>{pct(selected.costCoveragePct)}</p>
                <p className="mt-0.5 text-xs text-gray-400">orders with known cost</p>
              </div>
            </div>
            <p className="mt-3 text-xs leading-5 text-gray-500">
              Known cost {inr(selected.knownCost)}
              {selected.predictedCost > 0 ? ` · predicted cost ${inr(selected.predictedCost)} (60–70% margin)` : ''}
              {selected.adsAllocated > 0 ? ` · ads ${inr(selected.adsAllocated)}` : ''}
            </p>
          </section>

          {/* All divisions at a glance */}
          <Section title="All divisions" sub="FC, Baner, Online and combinations">
            {divisionCards.map(d => (
              <button key={d.id} type="button" onClick={() => setDivision(d.id)}
                className={`min-h-20 w-full min-w-0 rounded-2xl border p-4 text-left touch-manipulation focus-visible:outline focus-visible:outline-2 focus-visible:outline-lime-300 active:scale-[0.99] ${division === d.id ? 'border-lime-400 bg-gray-800' : 'border-gray-700 bg-gray-950'}`}>
                <div className="flex flex-col gap-1 min-[420px]:flex-row min-[420px]:items-baseline min-[420px]:justify-between min-[420px]:gap-3">
                  <span className="min-w-0 text-base font-extrabold text-white">{d.label}</span>
                  <span className="min-w-0 break-words text-xl font-extrabold tabular-nums text-white">{inr(d.revenue)}</span>
                </div>
                <p className="mt-1 text-xs text-gray-400">{d.hint} · {d.orders} orders</p>
                <div className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm">
                  <span className={d.contribution >= 0 ? 'font-bold text-lime-300' : 'font-bold text-red-300'}>
                    {inr(d.contribution)} contribution
                  </span>
                  <span className="text-gray-300">{pct(d.marginPct)} margin</span>
                  {!d.verified && d.orders > 0 && <span className="font-bold text-amber-300">cost {pct(d.costCoveragePct)} known</span>}
                </div>
              </button>
            ))}
          </Section>

          {/* Channel detail inside selected division */}
          <Section title={`${selectedLabel} breakdown`}>
            {channels.filter(c => inDivision(String(c.channel || ''), division)).map((c: AnyRow) => (
              <div key={c.channel} className="min-w-0 rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <div className="flex flex-col gap-1 min-[420px]:flex-row min-[420px]:items-baseline min-[420px]:justify-between min-[420px]:gap-3">
                  <span className="min-w-0 break-words font-extrabold text-white">{String(c.channel).replace('Store — ', '')}</span>
                  <span className="min-w-0 break-words text-lg font-extrabold tabular-nums text-white">{inr(c.revenue)}</span>
                </div>
                <p className="mt-1 text-sm text-gray-400">
                  {c.orders} orders · cost {inr(c.knownCost)}
                  {Number(c.adsAllocated) > 0 ? ` · ads ${inr(c.adsAllocated)}` : ''}
                </p>
                <p className={`mt-1 text-sm font-bold ${Number(c.contribution) >= 0 ? 'text-lime-300' : 'text-red-300'}`}>
                  Predicted {inr(c.predictedContribution)} contribution ({pct(c.predictedMarginPct)})
                  {!c.verified && <span className="ml-2 text-amber-300">· unverified</span>}
                </p>
                {Number(c.settlementRows) > 0 && (
                  <p className="mt-1 text-sm text-gray-300">
                    Settled net <b className="text-lime-300">{inr(c.settlementNet)}</b> · deductions {inr(c.settlementFees)} · {c.settlementRows} settlement rows
                  </p>
                )}
              </div>
            ))}
            {channels.filter(c => inDivision(String(c.channel || ''), division)).length === 0 && (
              <p className="text-sm text-gray-400">No sales in this division for this period.</p>
            )}
          </Section>

          <Section defaultOpen title="Myntra settlements" sub="CA postpaid truth + bank gap">
            {data.myntraSettlements?.rows > 0 ? (
              <>
                <Row label="Settlement rows" value={String(data.myntraSettlements.rows)} />
                <Row label="Gross" value={inr(data.myntraSettlements.grossAmount)} />
                <Row label="Commission + fees + GST" value={inr((data.myntraSettlements.commission || 0) + (data.myntraSettlements.fees || 0) + (data.myntraSettlements.gst || 0))} />
                <Row label="Net payable" value={inr(data.myntraSettlements.netPayable)} tone="text-lime-300" />
                {data.myntraSettlements.caMethod?.ready && (
                  <>
                    <Row label="CA postpaid expected" value={inr(data.myntraSettlements.caMethod.bankPayoutExpected)} />
                    <Row label="CA postpaid settled (bank payout)" value={inr(data.myntraSettlements.caMethod.bankPayoutSettled)} tone="text-lime-300" />
                    <Row label="CA postpaid pending shortfall" value={inr(data.myntraSettlements.caMethod.bankPayoutPending)} tone="text-amber-300" />
                    <p className="mt-1 text-xs leading-5 text-gray-400">
                      Order-by-order CA method. Prepaid settled {inr(data.myntraSettlements.caMethod.prepaid?.settled)} is not counted as bank payout.
                    </p>
                  </>
                )}
              </>
            ) : (
              <>
                <p className="text-sm leading-6 text-gray-300">
                  No Myntra settlement rows saved for this period yet, so Myntra is not fully accounted for in profit.
                </p>
                <button type="button" onClick={() => setView('myntra')}
                  className="min-h-14 w-full rounded-2xl bg-lime-400 px-4 py-3 text-base font-extrabold text-black touch-manipulation active:scale-[0.98]">
                  Upload Myntra settlement file
                </button>
              </>
            )}
            {data.myntraReconciliation && (
              <div className="mt-4 border-t border-gray-800 pt-4">
                <p className="text-base font-extrabold text-white">Myntra vs bank — Aug to Nov</p>
                <p className="mt-1 text-xs leading-5 text-gray-400">{data.myntraReconciliation.source}</p>
                <div className="mt-2 divide-y divide-gray-800">
                  <Row label="Gross sales (PnL)" value={inr(data.myntraReconciliation.totals.gross)} />
                  <Row label="Returns / cancellations" value={inr(data.myntraReconciliation.totals.returns)} tone="text-red-300" />
                  <Row label="Net sales" value={inr(data.myntraReconciliation.totals.netSales)} />
                  <Row label="Myntra expenses" value={inr(data.myntraReconciliation.totals.expenses)} tone="text-red-300" />
                  <Row label="Projected bank settlement" value={inr(data.myntraReconciliation.totals.projected)} />
                  <Row label="Settled (Myntra says paid)" value={inr(data.myntraReconciliation.totals.settled)} />
                  <Row label="Unsettled" value={inr(data.myntraReconciliation.totals.unsettled)} tone="text-amber-300" />
                  <Row label="Actually credited in IDFC Aug–Nov" value={inr(data.myntraReconciliation.totals.bankAugNov)} tone="text-lime-300" />
                  <Row label="Gap: settled − bank Aug–Nov" value={inr(data.myntraReconciliation.totals.settledMinusBankAugNov)} tone="text-red-300" />
                  <Row label="Credited in IDFC Aug–24 Dec" value={inr(data.myntraReconciliation.totals.bankAugDec24)} tone="text-lime-300" />
                  <Row label="Gap even after Dec credits" value={inr(data.myntraReconciliation.totals.settledMinusBankAugDec24)} tone="text-red-300" />
                </div>
                <p role="alert" className="mt-3 rounded-2xl border border-amber-600 bg-amber-950 p-4 text-sm leading-6 text-amber-100">
                  Myntra says {inr(data.myntraReconciliation.totals.settled)} is settled for Aug–Nov orders, but only{' '}
                  {inr(data.myntraReconciliation.totals.bankAugNov)} reached the IDFC account in Aug–Nov
                  ({inr(data.myntraReconciliation.totals.bankAugDec24)} including December credits to the 24th).
                  The balance is either in another bank account or held by Myntra — check the payout account in the Partner Portal.
                </p>
                <div className="mt-3 space-y-2">
                  {(data.myntraReconciliation.pnl || []).map((row: AnyRow) => (
                    <div key={row.month} className="rounded-2xl border border-gray-700 bg-gray-950 p-4">
                      <p className="font-extrabold text-white">{row.label}</p>
                      <p className="mt-1 text-sm leading-6 text-gray-300">
                        Projected {inr(row.projected)} · Settled {inr(row.settled)} · Unsettled {inr(row.unsettled)}
                      </p>
                    </div>
                  ))}
                </div>
                <p className="mt-3 text-sm font-bold text-white">IDFC credits by month</p>
                <div className="divide-y divide-gray-800">
                  {(data.myntraReconciliation.bankByMonth || []).map((row: AnyRow) => (
                    <Row key={row.month} label={`${row.label} · ${row.count} credits`} value={inr(row.credits)} />
                  ))}
                </div>
                {(data.myntraReconciliation.notes || []).map((note: string) => (
                  <p key={note} className="mt-2 text-xs leading-5 text-gray-400">• {note}</p>
                ))}
              </div>
            )}
          </Section>

          <Section title="Top products" sub={`${selectedLabel} only`}>
            {topSkus.length === 0 && <p className="text-sm text-gray-400">No product sales here in this period.</p>}
            {topSkus.map((r: AnyRow, i: number) => (
              <div key={i} className="min-w-0 rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <p className="break-words font-bold leading-snug text-white">{cleanName(r.name)}</p>
                <p className="mt-1 text-sm text-gray-400">{r.units} sold · {inr(r.revenue)} revenue</p>
                <p className={`mt-1 text-sm font-bold ${Number(r.contribution) >= 0 ? 'text-lime-300' : 'text-red-300'}`}>
                  {inr(r.contribution)} contribution · {inr(r.contributionPerUnit)} per piece · {r.costBasis || 'actual'}
                </p>
              </div>
            ))}
          </Section>

          {weakSkus.length > 0 && (
            <Section title="Weakest products" sub="Fully costed only — check price or stop pushing these.">
              {weakSkus.map((r: AnyRow, i: number) => (
                <div key={i} className="min-w-0 rounded-2xl border border-gray-700 bg-gray-950 p-4">
                  <p className="break-words font-bold leading-snug text-white">{cleanName(r.name)}</p>
                  <p className="mt-1 text-sm text-gray-400">{r.units} sold · {inr(r.revenue)} revenue</p>
                  <p className={`mt-1 text-sm font-bold ${Number(r.contribution) >= 0 ? 'text-lime-300' : 'text-red-300'}`}>
                    {inr(r.contribution)} contribution · {inr(r.contributionPerUnit)} per piece
                  </p>
                </div>
              ))}
            </Section>
          )}

          <Section title="Missing costs" sub="Fill these to make profit trustworthy.">
            <div className="grid grid-cols-2 gap-2">
              <div className="rounded-2xl bg-gray-950 p-4 text-center">
                <p className="break-words text-2xl font-extrabold tabular-nums text-amber-300 sm:text-3xl">{data.costQueue?.offlineUncostedBills || 0}</p>
                <p className="mt-1 text-xs text-gray-400">store bills without full cost</p>
              </div>
              <div className="rounded-2xl bg-gray-950 p-4 text-center">
                <p className="break-words text-2xl font-extrabold tabular-nums text-amber-300 sm:text-3xl">{data.costQueue?.pendingUnits || 0}</p>
                <p className="mt-1 text-xs text-gray-400">stock pieces missing cost</p>
              </div>
            </div>
            {(data.costQueue?.rows || []).slice(0, 10).map((r: AnyRow, i: number) => (
              <div key={i} className="flex items-center justify-between gap-3 rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <div className="min-w-0">
                  <p className="break-words font-bold leading-snug text-white">{cleanName(r.product)}</p>
                  <p className="text-xs text-gray-400">
                    {(r.locations || []).map(cleanLocation).join(', ') || '—'}
                    {r.ageDays !== null && r.ageDays !== undefined ? ` · waiting ${r.ageDays} days` : ''}
                  </p>
                </div>
                <span className="shrink-0 rounded-full bg-amber-900 px-3 py-1 text-sm font-extrabold text-amber-100">{r.units} pcs</span>
              </div>
            ))}
          </Section>

          <Section title="Cash" sub="Opening balance may be stale if bank statements are not current.">
            <Row label="Bank balance (latest imported)"
              value={data.totals?.openingBalance === null || data.totals?.openingBalance === undefined ? 'Unknown' : inr(data.totals.openingBalance)} />
            <Row label="Vendor payables due" value={inr(data.totals?.payablesDue)} />
            <Row label="Overdue payables" value={inr(data.totals?.overduePayables)} tone="text-red-300" />
            <Row label="Settlement pending (estimate)" value={inr(data.totals?.settlementPending)} />
            <div className="pt-2">
              <p className="mb-2 text-sm font-bold text-white">Next 13 weeks — projected balance</p>
              <div className="space-y-1">
                {(data.cashflow || []).map((r: AnyRow) => (
                  <div key={r.week} className="grid grid-cols-[minmax(0,1fr)_auto] items-baseline gap-3 rounded-xl bg-gray-950 px-3 py-2.5">
                    <span className="text-sm text-gray-400">Week {r.week} · {r.starts}</span>
                    <span className={`font-bold ${r.projectedBalance === null ? 'text-gray-400' : r.projectedBalance >= 0 ? 'text-lime-300' : 'text-red-300'}`}>
                      {r.projectedBalance === null ? 'Unknown' : inr(r.projectedBalance)}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          </Section>


          <Section defaultOpen title="Leakage alerts" sub="Biggest money leaks first.">
            {(data.leakage || []).slice(0,10).map((r: AnyRow, i:number)=>(
              <div key={i} className="rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <div className="flex flex-col gap-1 min-[420px]:flex-row min-[420px]:justify-between">
                  <span className="font-extrabold text-white">{r.title}</span>
                  <span className={r.severity==='high'?'font-extrabold text-red-300':'font-extrabold text-amber-300'}>{inr(r.amount)}</span>
                </div>
                <p className="mt-1 text-sm text-gray-400">{r.detail}</p>
              </div>))}
            {(data.leakage || []).length===0 && <p className="text-sm text-gray-400">No leakage flags in this period.</p>}
          </Section>

          <Section title="Ads to profit" sub="Meta spend vs D2C revenue. Break-even 2.00 ROAS.">
            <Row label="Meta spend" value={inr(data.adsToProfit?.metaSpend)} />
            <Row label="D2C revenue" value={inr(data.adsToProfit?.d2cRevenue)} />
            <Row label="ROAS" value={data.adsToProfit?.roas ? `${Number(data.adsToProfit.roas).toFixed(2)}x` : '—'} />
            <Row label="Predicted contribution after ads" value={inr(data.adsToProfit?.predictedContributionAfterAds)} tone={Number(data.adsToProfit?.predictedContributionAfterAds)>=0?'text-lime-300':'text-red-300'} />
            <p className="text-sm text-amber-200">{data.adsToProfit?.verdict}</p>
          </Section>

          <Section title="Inventory capital" sub={data.inventoryCapital?.note}>
            <Row label="Stock units" value={String(data.inventoryCapital?.units || 0)} />
            <Row label="Stock value (actual + predicted)" value={inr(data.inventoryCapital?.totalValue)} />
            <Row label="Known cost value" value={inr(data.inventoryCapital?.knownCostValue)} />
            <Row label="Predicted cost value" value={inr(data.inventoryCapital?.predictedCostValue)} tone="text-amber-300" />
            <Row label="Dead stock >90 days" value={`${data.inventoryCapital?.deadUnits || 0} units · ${inr(data.inventoryCapital?.deadValue)}`} tone="text-red-300" />
            {(data.inventoryCapital?.byLocation || []).map((r:AnyRow)=><Row key={r.location} label={cleanLocation(r.location)} value={`${r.units} units · ${inr(r.value)}`} />)}
            {(data.inventoryCapital?.lowStockHeroes || []).map((r:AnyRow,i:number)=>(
              <p key={i} className="rounded-2xl bg-amber-950 p-3 text-sm text-amber-100"><b>{cleanName(r.name)}</b> sold {r.sold}, stock {r.stock} — {r.action}</p>))}
          </Section>

          <Section title="Customer repeat" sub={data.customerRepeat?.note}>
            <Row label="Customers in period" value={String(data.customerRepeat?.customers || 0)} />
            <Row label="Repeat customers" value={String(data.customerRepeat?.repeatCustomers || 0)} />
            <Row label="Repeat revenue" value={inr(data.customerRepeat?.repeatRevenue)} tone="text-lime-300" />
            {(data.customerRepeat?.top || []).slice(0,5).map((r:AnyRow,i:number)=>(
              <div key={i} className="rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <p className="font-bold text-white">{r.name}</p>
                <p className="text-sm text-gray-400">{r.channel} · {r.orders} orders · {inr(r.revenue)} · avg {inr(r.avgBill)}</p>
              </div>))}
          </Section>

          <Section title="Marketplace hub" sub="Orders, returns, predicted profit and settlement status.">
            {(data.marketplaceHub || []).map((r:AnyRow)=>(
              <div key={r.channel} className="rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <p className="font-extrabold text-white">{r.channel}</p>
                <p className="mt-1 text-sm text-gray-300">{r.orders} orders · {inr(r.revenue)} revenue · returns {inr(r.returnRevenue)}</p>
                <p className="text-sm text-gray-300">Predicted contribution {inr(r.predictedContribution)} · settled net {inr(r.settlementNet)}</p>
                <p className="mt-1 text-xs text-amber-200">{r.status}</p>
              </div>))}
            {(data.marketplaceHub || []).length===0 && <p className="text-sm text-gray-400">No marketplace orders in app for this period. Myntra PnL reconciliation is above.</p>}
            <div className="rounded-2xl border border-gray-700 bg-gray-950 p-4">
              <p className="font-extrabold text-white">ROW / International</p>
              <p className="mt-1 text-sm text-gray-300">{data.rowProfit?.orders || 0} orders · {inr(data.rowProfit?.revenue)} revenue · predicted {inr(data.rowProfit?.predictedContribution)}</p>
              <p className="mt-1 text-xs text-gray-400">{data.rowProfit?.note}</p>
            </div>
          </Section>

          <Section title="Price / offer simulator" sub="Check margin before publishing an offer. Predicted cost only.">
            <label className="block text-sm text-gray-300">Price per piece
              <input type="number" inputMode="numeric" value={simPrice} onChange={e=>setSimPrice(Number(e.target.value)||0)} className="mt-1 min-h-14 w-full rounded-2xl border border-gray-600 bg-gray-950 px-4 text-base text-white" />
            </label>
            <label className="block text-sm text-gray-300">Pieces in basket
              <input type="number" inputMode="numeric" value={simQty} onChange={e=>setSimQty(Math.max(1,Number(e.target.value)||1))} className="mt-1 min-h-14 w-full rounded-2xl border border-gray-600 bg-gray-950 px-4 text-base text-white" />
            </label>
            <div className="grid grid-cols-2 gap-2">
              {([['none','No offer'],['b2g1','Buy 2 Get 1'],['15','15% off'],['20','20% off'],['25','25% off']] as const).map(([id,label])=>(
                <button key={id} type="button" onClick={()=>setSimOffer(id)} className={`min-h-14 rounded-2xl px-3 font-extrabold ${simOffer===id?'bg-lime-400 text-black':'border border-gray-600 bg-gray-950 text-white'}`}>{label}</button>))}
            </div>
            <label className="block text-sm text-gray-300">Margin before offer: {simMargin}%
              <input type="range" min={60} max={70} value={simMargin} onChange={e=>setSimMargin(Number(e.target.value))} className="mt-2 w-full" />
            </label>
            {(()=>{ const gross=simPrice*simQty; const free=simOffer==='b2g1'?Math.floor(simQty/3)*simPrice:0; const pctOff=simOffer==='15'?0.15:simOffer==='20'?0.20:simOffer==='25'?0.25:0; const net=gross-free-gross*pctOff; const cost=gross*(1-simMargin/100); const profit=net-cost; return (<div className="divide-y divide-gray-800">
              <Row label="Customer pays" value={inr(net)} />
              <Row label="Predicted cost" value={inr(cost)} />
              <Row label="Predicted profit" value={inr(profit)} tone={profit>=0?'text-lime-300':'text-red-300'} />
              <Row label="Margin after offer" value={net>0?pct(profit/net*100):'—'} tone={profit>=0?'text-lime-300':'text-red-300'} />
            </div>) })()}
          </Section>

          <Section title="Vendor / tailor payables" sub="Due first. Overdue in red.">
            <Row label="Total payables due" value={inr(data.totals?.payablesDue)} />
            <Row label="Overdue" value={inr(data.totals?.overduePayables)} tone="text-red-300" />
            {(data.payables || []).slice(0,10).map((r:AnyRow,i:number)=>(
              <div key={i} className="rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <p className="font-bold text-white">{r.code}</p>
                <p className="text-sm text-gray-400">Balance {inr(r.balance)} of {inr(r.total)} · due {r.dueDate || 'no date'}</p>
              </div>))}
          </Section>

          <Section title="Staff scorecard" sub="Store bills by created-by where available.">
            {(data.staffScorecard || []).slice(0,10).map((r:AnyRow,i:number)=>(
              <div key={i} className="rounded-2xl border border-gray-700 bg-gray-950 p-4">
                <p className="font-extrabold text-white">{r.name} · {r.store}</p>
                <p className="mt-1 text-sm text-gray-300">{r.bills} bills · {inr(r.revenue)} · avg bill {inr(r.avgBill)}</p>
                <p className="text-sm text-gray-400">Balance pending {inr(r.balancePending)} · discounts {inr(r.discounts)}</p>
              </div>))}
            {(data.staffScorecard || []).length===0 && <p className="text-sm text-gray-400">No staff-tagged store bills in this period.</p>}
          </Section>

          <Section title="Content to sales" sub="Orders by source/platform in app data. Add UTM/reel IDs to make this exact.">
            {(data.contentToSales || []).map((r:AnyRow,i:number)=>(
              <Row key={i} label={`${r.source} · ${r.orders} orders`} value={inr(r.revenue)} />))}
          </Section>

          <Section title="GST / CA export" sub="Month-end pack in CA folder structure: statements, Myntra PnL, channel P&L, payables.">
            <button type="button" className="min-h-14 w-full rounded-2xl bg-lime-400 px-4 py-3 text-base font-extrabold text-black touch-manipulation active:scale-[0.98]"
              onClick={()=>{
                const lines=[['section','name','orders','revenue','known_cost','predicted_cost','ads','predicted_contribution'],...(data.channels||[]).map((c:AnyRow)=>['channel',c.channel,c.orders,c.revenue,c.knownCost,c.predictedCost,c.adsAllocated,c.predictedContribution]),['myntra_pnl','Aug-Nov projected','','', '', '', '', data.myntraReconciliation?.totals?.projected],['myntra_bank','Aug-Nov IDFC actual','','','','','',data.myntraReconciliation?.totals?.bankAugNov],['payables','total due','','','','','',data.totals?.payablesDue]]
                const csv=lines.map(r=>r.map((x:any)=>`"${String(x??'').replace(/"/g,'""')}"`).join(',')).join('\n')
                const a=document.createElement('a'); a.href=URL.createObjectURL(new Blob([csv],{type:'text/csv'})); a.download='poshakh-ca-money-truth.csv'; a.click(); URL.revokeObjectURL(a.href)
              }}>Download CA CSV pack</button>
            <p className="text-sm leading-6 text-gray-400">Upload bank statement in Bank and Myntra file in Myntra before sending to CA. GST filing still needs CA confirmation.</p>
          </Section>

          {(data.warnings || []).length > 0 && (
            <Section title="Notes">
              {(data.warnings || []).map((w: string) => <p key={w} className="text-sm leading-6 text-gray-300">• {w}</p>)}
              <p className="text-xs text-gray-500">
                Contribution = revenue − known cost − ad spend (online). Settlement pending is an estimate, not matched payouts.
                Updated {data.generatedAt ? new Date(data.generatedAt).toLocaleString('en-IN') : ''}.
              </p>
            </Section>
          )}
        </>
      )}
      </>)}
    </div>
  )
}
