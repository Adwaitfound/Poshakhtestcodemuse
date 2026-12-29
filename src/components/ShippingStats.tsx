'use client'

import { useEffect, useMemo, useState } from 'react'
import { SHIPPING_STAGES, type ShippingRow, type ShippingEvent } from '@/lib/shipping-stats'

interface Snapshot { rows: ShippingRow[]; unmatched: ShippingEvent[]; refreshedAt: string }
interface Coverage {
  savedRows: number; savedUniqueIds: number; missingIdentityRows: number; duplicateIdentityRows: number
  accessibleShopifyOrders: number; accessibleMissingLocally: number; savedNotCurrentlyAccessible: number
  allHistoryAccess: boolean; checkedAt: string
}
const date = (value: string | null) => value && Number.isFinite(Date.parse(value)) ? new Date(value).toLocaleString('en-IN') : 'Not recorded'

export default function ShippingStats() {
  const [snapshot, setSnapshot] = useState<Snapshot | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [platform, setPlatform] = useState('All')
  const [stage, setStage] = useState('All')
  const [reviewOnly, setReviewOnly] = useState(false)
  const [page, setPage] = useState(0)
  const [coverage, setCoverage] = useState<Coverage | null>(null)
  const [checkingCoverage, setCheckingCoverage] = useState(false)
  const [coverageError, setCoverageError] = useState('')
  async function checkCoverage() {
    setCheckingCoverage(true); setCoverageError('')
    try {
      const response = await fetch('/api/shipping-stats/coverage', { cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Coverage check failed')
      setCoverage(result)
    } catch (error) { setCoverageError(error instanceof Error ? error.message : 'Coverage check failed') }
    finally { setCheckingCoverage(false) }
  }
  async function refresh() {
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/shipping-stats', { cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Shipping stats failed')
      setSnapshot(result)
    } catch (error) { setError(error instanceof Error ? error.message : 'Shipping stats failed') }
    finally { setBusy(false) }
  }
  useEffect(() => { void refresh() }, [])
  const platforms = useMemo(() => Array.from(new Set((snapshot?.rows || []).map(row => row.order.platform || 'Other'))).sort(), [snapshot])
  const scoped = useMemo(() => (snapshot?.rows || []).filter(row => {
    if (platform !== 'All' && (row.order.platform || 'Other') !== platform) return false
    const haystack = [row.order.orderNumber, row.order.customerName, row.order.outfitName, row.order.awbNumber, row.order.courierName,
      ...row.shipments.map(event => `${event.payload.awb} ${event.payload.current_status}`)].join(' ').toLowerCase()
    return haystack.includes(search.trim().toLowerCase())
  }), [snapshot, platform, search])
  const counts = useMemo(() => {
    const result = new Map<string, number>()
    for (const row of scoped) result.set(row.stage, (result.get(row.stage) || 0) + 1)
    return result
  }, [scoped])
  const filtered = useMemo(() => scoped.filter(row => (stage === 'All' || row.stage === stage) && (!reviewOnly || row.needsReview))
    .sort((a, b) => (b.order.orderDate || b.order.createdAt || '').localeCompare(a.order.orderDate || a.order.createdAt || '')), [scoped, stage, reviewOnly])
  const pageCount = Math.max(1, Math.ceil(filtered.length / 50))
  const currentPage = Math.min(page, pageCount - 1)
  return <section className="space-y-5 text-white">
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div><h2 className="px-dup-title">Shipping Stats</h2><p className="mt-1 text-sm text-gray-300">All imported Readymade orders, grouped by shipping status. No stock or order edits from this screen.</p></div>
      <button disabled={busy} onClick={() => void refresh()} className="min-h-11 rounded-xl bg-lime-400 px-4 font-bold text-black disabled:opacity-40">{busy ? 'Refreshing...' : 'Refresh shipping stats'}</button>
    </header>
    <p className="text-xs text-amber-200">Shiprocket shows the latest callback received per AWB, not a live historical backfill. Orders without callbacks use their saved status; Shopify fulfilled is not proof of courier pickup or delivery. Mixed/partial shipments show individual AWBs below. Refresh to fetch new updates.</p>
    <div className="space-y-2 rounded-xl border border-amber-800 p-3 text-sm">
      <p>These totals cover imported orders only, not necessarily every Shopify order. Search and platform filters also change the totals.</p>
      <button disabled={checkingCoverage} onClick={() => void checkCoverage()} className="min-h-11 rounded border border-gray-600 px-3 disabled:opacity-40">{checkingCoverage ? 'Checking Shopify coverage...' : 'Check Shopify order coverage'}</button>
      {coverageError && <p role="alert" className="text-red-300">{coverageError}{coverage ? ' Previous coverage is stale.' : ''}</p>}
      {coverage && <div className="space-y-1">
        <p>Checked {date(coverage.checkedAt)} · Saved Shopify rows: {coverage.savedRows} ({coverage.savedUniqueIds} unique Shopify IDs). Currently accessible in Shopify: {coverage.accessibleShopifyOrders}.</p>
        <p>Accessible orders missing locally: {coverage.accessibleMissingLocally}. Saved IDs not currently accessible: {coverage.savedNotCurrentlyAccessible} (not proof of cancellation or deletion).</p>
        <p>Saved rows without Shopify IDs: {coverage.missingIdentityRows}; duplicate identity rows: {coverage.duplicateIdentityRows}.</p>
        {!coverage.allHistoryAccess && <p className="text-amber-200">Connection lacks read_all_orders. Shopify normally restricts order reads to the last 60 days. Accessible count is NOT the lifetime store total. Enable historical-order access for this Shopify app, then run a separately reviewed historical import. Existing saved history is retained.</p>}
        {coverage.allHistoryAccess && <p>Historical-order access is granted. Missing local identities still require a reviewed import; this check does not import or deduct stock.</p>}
      </div>}
    </div>
    {snapshot && <p className="text-xs text-gray-400">Last refreshed: {date(snapshot.refreshedAt)}{error ? ' - Showing previous snapshot; refresh failed.' : ''}</p>}
    {error && <p role="alert" className="rounded-xl border border-red-500 bg-red-950 p-3">{error}</p>}
    <div className="flex flex-wrap gap-3">
      <label className="flex-1 text-sm">Search order, customer, item or AWB<input value={search} onChange={event => { setSearch(event.target.value); setPage(0) }} className="mt-1 block min-h-11 w-full rounded-lg border border-gray-600 bg-black p-2" /></label>
      <label className="text-sm">Platform<select value={platform} onChange={event => { setPlatform(event.target.value); setPage(0) }} className="mt-1 block min-h-11 rounded-lg border border-gray-600 bg-black p-2"><option>All</option>{platforms.map(value => <option key={value}>{value}</option>)}</select></label>
    </div>
    {snapshot && <>
      {(() => { const total=Math.max(1,scoped.length); const del=counts.get('Delivered')||0; const transit=(counts.get('In transit')||0)+(counts.get('Out for delivery')||0)+(counts.get('Picked up')||0); const rto=counts.get('Returns / RTO')||0; const dp=Math.round(del/total*100), tp=Math.round(transit/total*100), rp=Math.round(rto/total*100); return (
      <div className="px-card">
        <div className="px-donut" style={{background:`conic-gradient(#5da130 0 ${dp}%,#cef17b ${dp}% ${dp+tp}%,#222 ${dp+tp}%)`}}><i>{dp}%<br/>delivered</i></div>
        <div className="px-row"><span className="px-row-main"><b>Delivered</b><small>{del} orders</small></span><span className="px-num green">{dp}%</span></div>
        <div className="px-row"><span className="px-row-main"><b>In transit</b><small>{transit} orders</small></span><span className="px-num">{tp}%</span></div>
        <div className="px-row"><span className="px-row-main"><b>RTO</b><small>{rto} orders</small></span><span className="px-num red">{rp}%</span></div>
      </div>) })()}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6" aria-label="Shipping status totals">
        {['All', ...SHIPPING_STAGES].map(value => <button key={value} aria-pressed={stage === value} onClick={() => { setStage(value); setPage(0) }} className={`min-h-20 rounded-xl border p-3 text-left ${stage === value ? 'border-lime-400 bg-emerald-950' : 'border-gray-700 bg-gray-950'}`}>
          <span className="block text-xs text-gray-300">{value === 'All' ? 'All orders' : value}</span><strong className="mt-1 block text-2xl">{value === 'All' ? scoped.length : counts.get(value) || 0}</strong>
        </button>)}
      </div>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={reviewOnly} onChange={event => { setReviewOnly(event.target.checked); setPage(0) }} />Needs stock/tracking review ({scoped.filter(row => row.needsReview).length})</label>
      <p className="text-sm">{filtered.length} matching orders · {stage}. Totals follow search/platform, before status/review filters.</p>
      <div className="overflow-x-auto rounded-xl border border-gray-700">
        <table className="w-full text-left text-sm">
          <thead className="bg-gray-900 text-gray-300"><tr>{['Order / customer', 'Status / source', 'AWB / tracking', 'Stock', 'Order date'].map(label => <th key={label} className="p-3">{label}</th>)}</tr></thead>
          <tbody>{filtered.slice(currentPage * 50, currentPage * 50 + 50).map(row => <tr key={row.order.id} className="border-t border-gray-800 align-top">
            <td className="min-w-48 p-3"><strong>#{row.order.orderNumber || row.order.id}</strong><p>{row.order.platform || 'Other'} · {row.order.customerName || 'Customer not recorded'}</p><p className="text-xs text-gray-400">{row.order.outfitName || 'Item not recorded'}</p></td>
            <td className="min-w-44 p-3"><strong className={row.needsReview ? 'text-amber-300' : 'text-lime-300'}>{row.stage}</strong><p className="text-xs text-gray-400">{row.source}</p><p className="text-xs">Saved: {row.order.status || 'Not recorded'}</p>{row.order.fulfillmentStatus && <p className="text-xs">Fulfillment: {row.order.fulfillmentStatus}</p>}</td>
            <td className="min-w-64 space-y-3 p-3">{row.shipments.length ? row.shipments.map(event => <div key={event.id}><p className="font-semibold">{event.payload.awb} · {event.payload.current_status}</p><p className="text-xs text-gray-400">Received {date(event.received_at)}</p>{event.state === 'pending' && <p className="text-xs text-amber-300">Needs review: {event.error || 'Awaiting stock processing'}. Retry in Integrations.</p>}</div>) : <><p>{row.order.awbNumber || 'No AWB recorded'}</p><p className="text-xs text-gray-400">{row.order.courierName || 'No courier callback received'}</p></>}</td>
            <td className="min-w-36 p-3">{row.order.stockDeductedAt ? <><p>Deducted</p><p className="text-xs text-gray-400">{date(row.order.stockDeductedAt)}</p></> : 'Not fully deducted'}{row.needsReview && <p className="text-xs text-amber-300">Review required</p>}{row.reviewErrors.map(message => <p key={message} className="mt-1 text-xs text-amber-300">{message}. Retry in Integrations.</p>)}</td>
            <td className="min-w-40 p-3 text-xs">{date(row.order.orderDate || row.order.createdAt)}</td>
          </tr>)}</tbody>
        </table>
        {!filtered.length && <p className="p-4 text-gray-400">No orders match these filters.</p>}
      </div>
      <div className="flex items-center justify-between gap-3"><button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} className="min-h-11 rounded border border-gray-600 px-4 disabled:opacity-40">Previous</button><span className="text-sm">Page {currentPage + 1} of {pageCount}</span><button disabled={currentPage + 1 >= pageCount} onClick={() => setPage(currentPage + 1)} className="min-h-11 rounded border border-gray-600 px-4 disabled:opacity-40">Next</button></div>
      {!!snapshot.unmatched.length && <details className="rounded-xl border border-amber-700 p-3"><summary>Unmatched / ambiguous courier AWBs ({snapshot.unmatched.length})</summary><p className="mt-2 text-xs text-gray-400">Not counted as orders above. Import or reconcile the correct order; no fuzzy customer-name matching is used.</p><ul className="mt-3 max-h-80 space-y-2 overflow-auto text-sm">{snapshot.unmatched.map(event => <li key={event.id}>Order {event.payload.order_id} · {event.payload.awb} · {event.payload.current_status} · {date(event.received_at)}</li>)}</ul></details>}
    </>}
  </section>
}
