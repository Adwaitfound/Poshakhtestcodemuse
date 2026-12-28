'use client'

import { useEffect, useState } from 'react'
import type { stockSalesInsights } from '@/lib/stock-sales-insights'
import StockPriceGuidance from './StockPriceGuidance'

type Report = ReturnType<typeof stockSalesInsights>
const card = 'min-w-0 rounded-xl border border-gray-700 bg-gray-900 p-4'
const money = (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })
const number = (value: number) => value.toLocaleString('en-IN', { maximumFractionDigits: 3 })

export default function StockSalesInsights() {
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [editingUnit, setEditingUnit] = useState('')
  useEffect(() => {
    const controller = new AbortController()
    void fetch('/api/inventory/sales-insights', { credentials: 'include', cache: 'no-store', signal: controller.signal }).then(async response => {
      if (!response.ok && !response.headers.get('content-type')?.includes('application/json')) throw new Error('Could not load stock insights. Please reopen Reports and try again.')
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load stock insights')
      if (!controller.signal.aborted) setReport(result)
    }).catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load stock insights') })
    return () => controller.abort()
  }, [])
  if (error) return <p role="alert" className="text-sm text-red-300">{error}</p>
  if (!report) return <p role="status" className="text-sm text-gray-400">Loading stock insights…</p>
  const owing = report.vendors.filter(vendor => vendor.outstanding > 0).sort((a, b) => (a.dueDate || '9999').localeCompare(b.dueDate || '9999') || a.name.localeCompare(b.name))
  return <section aria-label="Stock sales and vendor insights" className="space-y-4">
    <header>
      <h3 className="text-lg font-bold text-white">Stock sales & vendor insights</h3>
      <p className="mt-1 text-xs text-gray-300">Last 90 days of tracked offline-label movements, net of recorded corrections. Cancelled bills are excluded. This does not include unlabelled sales or online orders, so use it as an indication, not total sales.</p>
      <p role="status" className="mt-2 text-xs text-amber-300">{report.coverage.unlinkedStockLabels} of {report.coverage.stockLabels} in-stock labels have no linked supplier invoice; {report.coverage.unknownTypeLabels} have no known type. {report.coverage.openRackLabels} have a recorded current rack period.{report.coverage.missingOrderEvents ? ` ${report.coverage.missingOrderEvents} movements have no matching bill and are excluded.` : ''}</p>
      <p className="mt-1 text-xs text-amber-300">{report.coverage.unlinkedSalesMovements} of {report.coverage.trackedSalesMovements} included sales/correction movements have no linked supplier; {report.coverage.unknownTypeSalesMovements} have no known type.</p>
    </header>
    <div className="grid gap-4 lg:grid-cols-2">
      {(['pieces', 'metres'] as const).map(unit => {
        const stockField = unit === 'pieces' ? 'stockPieces' : 'stockMetres'
        const rows = report.types.filter(row => row[unit] !== 0 || row[stockField] > 0).sort((a, b) => b[unit] - a[unit] || a.type.localeCompare(b.type))
        return <section key={unit} className={card}>
          <h4 className="font-bold text-lime-300">Stock types · {unit}</h4>
          <p className="mt-1 text-xs text-gray-400">Higher net volume appears first. No recorded sales does not prove an item did not sell.</p>
          {rows.length ? <div className="mt-3 space-y-2">{rows.map(row => <div key={row.type} className="flex flex-wrap justify-between gap-2 border-t border-gray-800 pt-2 text-sm"><strong className="text-white">{row.type}</strong><span className="text-gray-300">{number(row[unit])} net sold · {number(row[stockField])} tracked in stock</span></div>)}</div> : <p className="mt-3 text-xs text-gray-400">No tracked stock or sales in this unit.</p>}
        </section>
      })}
      <section className={card}>
        <h4 className="font-bold text-lime-300">Vendor sales · linked labels only</h4>
        <p className="mt-1 text-xs text-gray-400">Compare pieces and metres separately. Missing invoice links are excluded.</p>
        {report.vendors.filter(vendor => vendor.pieces || vendor.metres).length ? <div className="mt-3 space-y-2">{report.vendors.filter(vendor => vendor.pieces || vendor.metres).sort((a, b) => b.pieces - a.pieces || b.metres - a.metres).map(vendor => <div key={vendor.id} className="border-t border-gray-800 pt-2 text-sm"><strong className="text-white">{vendor.name}</strong><p className="text-gray-300">{number(vendor.pieces)} pieces · {number(vendor.metres)} m net sold</p></div>)}</div> : <p className="mt-3 text-xs text-gray-400">No linked vendor sales recorded in this period.</p>}
      </section>
      <section className={card}>
        <h4 className="font-bold text-lime-300">Vendor credit · review due dates first</h4>
        <p className="mt-1 text-xs text-gray-400">Live non-advance supplier invoices only. A review list, not a payment instruction. Check terms, available cash and the invoice before paying.</p>
        {owing.length ? <div className="mt-3 space-y-2">{owing.map(vendor => <div key={vendor.id} className="border-t border-gray-800 pt-2 text-sm"><strong className="text-white">{vendor.name}</strong><p className="text-gray-300">{money(vendor.outstanding)} across {vendor.invoices} invoice(s) · earliest recorded due {vendor.dueDate || 'unknown'}</p><p className="text-xs text-gray-400">Tracked 90-day sales: {number(vendor.pieces)} pieces · {number(vendor.metres)} m</p></div>)}</div> : <p className="mt-3 text-xs text-gray-400">No open supplier credit in the recorded invoices.</p>}
      </section>
    </div>
    <section className={card}>
      <h4 className="font-bold text-lime-300">Similar stock to review for reordering</h4>
      <p className="mt-1 text-xs text-gray-400">Types and suppliers with positive tracked net sales in the last 90 days. Check remaining stock, recent demand and supplier terms before ordering. Missing type or supplier links are excluded.</p>
      {(['pieces', 'metres'] as const).map(unit => {
        const rows = report.combinations.filter(row => row[unit] > 0).sort((a, b) => b[unit] - a[unit]).slice(0, 10)
        return <div key={unit} className="mt-3">
          <h5 className="text-sm font-bold text-white">{unit}</h5>
          {rows.length ? rows.map(row => <p key={`${row.vendorId}:${row.type}`} className="mt-1 text-sm text-gray-300">{row.type} · {row.vendor} · {number(row[unit])} net sold</p>) : <p className="text-xs text-gray-400">No linked sales to suggest.</p>}
        </div>
      })}
    </section>
    <section className={card}>
      <h4 className="font-bold text-lime-300">Oldest tracked stock</h4>
      <p className="mt-1 text-xs text-gray-400">Stock age starts when the label was created, not necessarily when purchased. Rack age is shown only when a current rack period was recorded.</p>
      {report.aged.length ? <div className="mt-3 space-y-2">{report.aged.slice(0, 30).map(unit => <article key={unit.id} className="border-t border-gray-800 pt-2 text-sm">
        <strong className="text-white">{unit.name}</strong><p className="text-gray-300">{unit.type} · {unit.location.toUpperCase()} · {number(unit.quantity)} {unit.unit} · {unit.vendor || 'Vendor not linked'}</p>
        <p className="text-xs text-gray-400">Label {unit.barcode} · {unit.stockDays === null ? 'Stock age unknown' : `${unit.stockDays} days since label created`} · {unit.rackDays === null ? 'Rack age not recorded' : `${unit.rackDays} days on rack`}</p>
        <button type="button" className="mt-2 min-h-11 rounded-lg border border-emerald-700 px-3 text-xs font-bold text-lime-200" aria-expanded={editingUnit === unit.id} onClick={() => setEditingUnit(editingUnit === unit.id ? '' : unit.id)}>Set staff price guidance</button>
        {editingUnit === unit.id && <StockPriceGuidance unitId={unit.id} storeId={unit.location} unit={unit.unit} canEdit />}
      </article>)}</div> : <p className="mt-3 text-xs text-gray-400">No tracked stock available.</p>}
    </section>
  </section>
}
