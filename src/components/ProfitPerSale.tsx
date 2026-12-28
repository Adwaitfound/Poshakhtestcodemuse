'use client'
import React, { useEffect, useState } from 'react'

const inr = (n: number | null | undefined) => n === null || n === undefined ? '—' : `₹${Math.round(Number(n)).toLocaleString('en-IN')}`
const daysAgo = (days: number) => new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)

export default function ProfitPerSale({ store = 'all' }: { store?: 'all' | 'fc' | 'br' }) {
  const [from, setFrom] = useState(daysAgo(30))
  const [to, setTo] = useState(daysAgo(0))
  const [storeFilter, setStoreFilter] = useState(store)
  const [report, setReport] = useState<any>(null)
  const [error, setError] = useState('')
  useEffect(() => { setStoreFilter(store) }, [store])
  useEffect(() => {
    let active = true
    setError('')
    void fetch(`/api/profit?from=${from}&to=${to}&store=${storeFilter}`, { credentials: 'include', cache: 'no-store' }).then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load profit')
      if (active) setReport(result)
    }).catch(failure => { if (active) setError((failure as Error).message) })
    return () => { active = false }
  }, [from, to, storeFilter])
  const field = 'rounded-lg border border-gray-600 bg-gray-800 px-2 py-1.5 text-xs text-white'
  const cell = 'p-2 text-left'
  return (
    <section className="space-y-3 rounded-xl border border-gray-700 bg-gray-900 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <h4 className="mr-auto text-xs font-bold uppercase text-lime-300">Profit per sale (FC/BR readymade bills)</h4>
        <input aria-label="From date" type="date" value={from} onChange={event => setFrom(event.target.value)} className={field} />
        <input aria-label="To date" type="date" value={to} onChange={event => setTo(event.target.value)} className={field} />
        <select aria-label="Store" value={storeFilter} onChange={event => setStoreFilter(event.target.value as 'all' | 'fc' | 'br')} className={field}>
          <option value="all">FC + BR</option><option value="fc">Poshakh FC</option><option value="br">Poshakh BR</option>
        </select>
      </div>
      {error && <p role="alert" className="text-sm text-red-300">{error}</p>}
      {report && (
        <>
          <div className="grid grid-cols-2 gap-2 md:grid-cols-4">
            {[['Sales', inr(report.totals.revenue), `${report.totals.bills} bills`], ['Cost of pieces sold', inr(report.totals.cost), `${report.totals.costedBills} bills with full cost`], ['Gross profit', inr(report.totals.profit), report.totals.costedRevenue > 0 ? `${Math.round((report.totals.profit / report.totals.costedRevenue) * 1000) / 10}% margin` : '—'], ['Bills missing cost', String(report.totals.bills - report.totals.costedBills), 'opening stock or cost pending']].map(([title, value, note]) => (
              <div key={title} className="rounded-lg bg-gray-800 p-2"><p className="text-[10px] font-bold uppercase text-gray-400">{title}</p><p className="text-lg font-extrabold text-white">{value}</p><p className="text-[10px] text-gray-400">{note}</p></div>
            ))}
          </div>
          <div className="max-h-96 overflow-auto">
            <table className="w-full text-xs text-gray-300">
              <thead className="sticky top-0 bg-gray-900"><tr><th className={cell}>Bill</th><th className={cell}>Date</th><th className={cell}>Customer</th><th className={cell}>Sale</th><th className={cell}>Cost</th><th className={cell}>Profit</th></tr></thead>
              <tbody>
                {report.bills.map((bill: any) => (
                  <tr key={bill.id} className="border-t border-gray-800">
                    <td className={cell}>{bill.orderNumber}</td>
                    <td className={cell}>{String(bill.createdAt).slice(0, 10)}</td>
                    <td className={cell}>{bill.customerName}</td>
                    <td className={cell}>{inr(bill.revenue)}</td>
                    <td className={cell}>{bill.complete ? inr(bill.cost) : <span className="text-amber-300">{bill.uncosted} of {bill.pieces} without cost</span>}</td>
                    <td className={`${cell} font-bold ${bill.profit === null ? 'text-gray-500' : bill.profit >= 0 ? 'text-emerald-400' : 'text-red-400'}`}>{bill.profit === null ? '—' : `${inr(bill.profit)} (${bill.marginPct}%)`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            {report.bills.length === 0 && <p className="p-3 text-xs text-gray-400">No readymade bills in this period.</p>}
          </div>
        </>
      )}
    </section>
  )
}
