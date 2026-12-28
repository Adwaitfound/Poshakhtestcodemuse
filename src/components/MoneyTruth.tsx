'use client'

import { useCallback, useEffect, useState } from 'react'

type AnyRow = Record<string, any>
const inr = (v: unknown) => `₹${Math.round(Number(v) || 0).toLocaleString('en-IN')}`
const pct = (v: unknown) => `${(Number(v) || 0).toFixed(1)}%`

function Card({ label, value, sub, tone = 'text-white' }: { label: string; value: string; sub?: string; tone?: string }) {
  return (
    <div className="rounded-2xl border border-gray-700 bg-gray-900 p-4">
      <p className="text-[11px] font-bold uppercase tracking-wide text-gray-400">{label}</p>
      <p className={`mt-1 text-2xl font-extrabold ${tone}`}>{value}</p>
      {sub && <p className="mt-1 text-xs text-gray-400">{sub}</p>}
    </div>
  )
}

function Table({ title, head, rows, empty }: { title: string; head: string[]; rows: React.ReactNode[][]; empty: string }) {
  return (
    <section className="rounded-2xl border border-gray-700 bg-gray-900 p-4">
      <h3 className="mb-3 text-base font-bold text-white">{title}</h3>
      {rows.length === 0 ? <p className="text-sm text-gray-400">{empty}</p> : (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] text-left text-sm">
            <thead><tr>{head.map(h => <th key={h} className="border-b border-gray-700 px-2 py-2 text-[11px] uppercase tracking-wide text-gray-400">{h}</th>)}</tr></thead>
            <tbody>{rows.map((row, i) => (
              <tr key={i} className="border-b border-gray-800 text-gray-200">
                {row.map((cell, j) => <td key={j} className="px-2 py-2 align-top">{cell}</td>)}
              </tr>
            ))}</tbody>
          </table>
        </div>
      )}
    </section>
  )
}

export default function MoneyTruth() {
  const [days, setDays] = useState(30)
  const [data, setData] = useState<AnyRow | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(true)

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

  const t = data?.totals || {}
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        <div>
          <h2 className="text-xl font-extrabold text-white">Money Truth</h2>
          <p className="text-sm text-gray-400">Channel profit, missing costs, settlements and cash — with unverified numbers labelled.</p>
        </div>
        <div className="ml-auto flex gap-2">
          {[7, 30, 90].map(d => (
            <button key={d} type="button" onClick={() => setDays(d)} className={`rounded-full px-3 py-1.5 text-xs font-bold ${days === d ? 'bg-lime-400 text-black' : 'border border-gray-600 text-gray-200'}`}>{d} days</button>
          ))}
          <button type="button" onClick={() => void load(true)} className="rounded-full border border-gray-600 px-3 py-1.5 text-xs font-bold text-gray-200">Refresh</button>
        </div>
      </div>

      {loading && <p className="py-10 text-center text-lime-300">Loading Money Truth…</p>}
      {error && <p role="alert" className="rounded-xl border border-red-700 bg-red-950 p-3 text-sm text-red-100">{error}</p>}

      {data && !loading && (
        <>
          {!t.verified && (
            <p role="alert" className="rounded-xl border border-amber-600 bg-amber-950 p-3 text-sm text-amber-100">
              Profit is <b>unverified</b>: cost coverage is {pct(t.costCoveragePct)} of orders. Treat contribution as directional until coverage reaches 95%.
            </p>
          )}
          {(data.warnings || []).map((w: string) => (
            <p key={w} className="rounded-xl border border-gray-700 bg-gray-900 p-3 text-xs text-gray-300">{w}</p>
          ))}

          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <Card label="Revenue" value={inr(t.revenue)} sub={`${t.orders || 0} orders · ${t.units || 0} units · ${data.from} to ${data.to}`} />
            <Card label="Contribution" value={inr(t.contribution)} sub={`After known cost ${inr(t.knownCost)} and ads ${inr(t.adsAllocated)}`} tone={(t.contribution || 0) >= 0 ? 'text-lime-300' : 'text-red-300'} />
            <Card label="Cost coverage" value={pct(t.costCoveragePct)} sub={`${data.costQueue?.pendingUnits || 0} stock units still missing cost`} tone={t.verified ? 'text-lime-300' : 'text-amber-300'} />
            <Card label="Cash opening" value={t.openingBalance === null ? 'Unknown' : inr(t.openingBalance)} sub={`Payables ${inr(t.payablesDue)} · overdue ${inr(t.overduePayables)}`} />
            <Card label="Settlement pending (proxy)" value={inr(t.settlementPending)} sub={`${t.settlementOrders || 0} COD/marketplace orders without settlement marker`} />
            <Card label="Offline uncosted bills" value={String(data.costQueue?.offlineUncostedBills || 0)} sub="Bills in period without complete barcode cost" tone="text-amber-300" />
          </div>

          <Table
            title="True channel P&L"
            head={['Channel', 'Orders', 'Revenue', 'Known cost', 'Ads', 'Contribution', 'Margin', 'Cost coverage']}
            empty="No channel sales in this period."
            rows={(data.channels || []).map((c: AnyRow) => [
              <span key="c"><b>{c.channel}</b>{c.verified ? '' : <span className="ml-2 rounded bg-amber-900 px-1.5 py-0.5 text-[10px] font-bold text-amber-100">UNVERIFIED</span>}</span>,
              c.orders, inr(c.revenue), inr(c.knownCost), inr(c.adsAllocated),
              <b key="x" className={c.contribution >= 0 ? 'text-lime-300' : 'text-red-300'}>{inr(c.contribution)}</b>,
              pct(c.contributionPct), pct(c.costCoveragePct),
            ])}
          />

          <div className="grid gap-4 xl:grid-cols-2">
            <Table
              title="Cost-completeness queue"
              head={['Product', 'Units missing cost', 'Oldest', 'Age', 'Location']}
              empty="No stock units are waiting for cost."
              rows={(data.costQueue?.rows || []).map((r: AnyRow) => [r.product, r.units, r.oldest || '—', r.ageDays === null ? '—' : `${r.ageDays}d`, (r.locations || []).join(', ') || '—'])}
            />
            <Table
              title="Settlement ageing (proxy)"
              head={['Age', 'Orders', 'Amount pending']}
              empty="No pending settlements in this period."
              rows={(data.settlementAgeing || []).map((r: AnyRow) => [r.bucket, r.orders, inr(r.amount)])}
            />
          </div>

          <div className="grid gap-4 xl:grid-cols-2">
            <Table
              title="Top SKU contribution"
              head={['Product', 'Channel', 'Units', 'Revenue', 'Contribution', 'Per unit']}
              empty="No SKU sales in this period."
              rows={(data.topSkus || []).map((r: AnyRow) => [r.name, r.channel, r.units, inr(r.revenue), inr(r.contribution), inr(r.contributionPerUnit)])}
            />
            <Table
              title="Weakest fully-costed SKUs"
              head={['Product', 'Channel', 'Units', 'Revenue', 'Contribution', 'Per unit']}
              empty="No fully-costed SKU sales yet — finish the cost queue first."
              rows={(data.bottomSkus || []).map((r: AnyRow) => [r.name, r.channel, r.units, inr(r.revenue), inr(r.contribution), inr(r.contributionPerUnit)])}
            />
          </div>

          <Table
            title="13-week cashflow forecast"
            head={['Week', 'Starts', 'Expected inflow (run-rate)', 'Outflow (run-rate)', 'Known payables due', 'Projected balance']}
            empty="Cashflow unavailable."
            rows={(data.cashflow || []).map((r: AnyRow) => [
              r.week, r.starts, inr(r.expectedInflow), inr(r.runRateOutflow), inr(r.knownPayablesDue),
              r.projectedBalance === null ? 'Unknown opening' : <b key="b" className={r.projectedBalance >= 0 ? 'text-lime-300' : 'text-red-300'}>{inr(r.projectedBalance)}</b>,
            ])}
          />

          <section className="rounded-2xl border border-gray-700 bg-gray-900 p-4 text-xs leading-5 text-gray-400">
            <h3 className="mb-2 text-sm font-bold text-white">How to read this</h3>
            {(data.assumptions || []).map((a: string) => <p key={a}>• {a}</p>)}
            <p className="mt-2">Generated {data.generatedAt ? new Date(data.generatedAt).toLocaleString('en-IN') : ''}. Cached up to 5 minutes; Refresh bypasses cache.</p>
          </section>
        </>
      )}
    </div>
  )
}
