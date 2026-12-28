'use client'

import { useState } from 'react'
import type { reconcileOctober } from '@/lib/october-reconciliation'
import BankStatementImport from './BankStatementImport'

type Review = Omit<ReturnType<typeof reconcileOctober>, 'rows'> & {
  refreshedAt: string
  rows: Array<ReturnType<typeof reconcileOctober>['rows'][number] & {
    tracking: Array<{ awb: string; status: string; identityMatched: boolean; receivedAt: string }>
  }>
}
const rupees = (value: number | null) => value === null ? 'Missing / unverified' : (value / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })

export default function OctoberReconciliation() {
  const [data, setData] = useState<Review | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [payment, setPayment] = useState('All')
  const [page, setPage] = useState(0)
  async function load() {
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/finance/october-review', { cache: 'no-store' })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'October review failed')
      setData(result); setPage(0)
    } catch (error) { setError(error instanceof Error ? error.message : 'October review failed') }
    finally { setBusy(false) }
  }
  const rows = (data?.rows || []).filter(row => (payment === 'All' || row.paymentType === payment) &&
    `${row.number} ${row.products.map(item => `${item.title} ${item.sku}`).join(' ')} ${row.awbs.join(' ')}`.toLowerCase().includes(search.toLowerCase()))
  const currentPage = Math.min(page, Math.max(0, Math.ceil(rows.length / 25) - 1))
  return <section className="space-y-5 text-white">
    <h2 className="text-xl font-bold">October 2026 - Financial Reconciliation</h2>
    <p className="text-sm text-gray-300">Read-only Shopify order cohort: 1-31 October, India time. Live order/payment evidence compared with imported orders, courier callbacks, bank statements and recorded production receipts. No ledger, stock or historical order writes.</p>
    <button disabled={busy} onClick={() => void load()} className="min-h-11 rounded-xl bg-lime-400 px-4 font-bold text-black disabled:opacity-40">{busy ? 'Reading October sources...' : data ? 'Refresh October evidence' : 'Load October evidence'}</button>
    <p className="text-xs text-amber-200">This is an evidence review, not an audited profit statement. Net profit, actual allocated COGS and settlement matches are not inferred from order totals or bank descriptions. Loading makes read-only Shopify API calls; no automatic polling.</p>
    <BankStatementImport onImported={() => { setData(null); setError('') }} />
    {error && <p role="alert" className="rounded border border-red-500 p-3">{error}{data ? ' Previous snapshot is stale.' : ''}</p>}
    {data && <>
      <p className="text-xs text-gray-400">Snapshot: {new Date(data.refreshedAt).toLocaleString('en-IN')}. Order values and lifetime collections reflect current source state, including later changes.</p>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {[
          ['October Shopify orders', String(data.totals.orders)],
          ['Cancelled orders', String(data.totals.cancelled)],
          ['COD / Prepaid', `${data.totals.cod} / ${data.totals.prepaid}`],
          ['Unknown or mixed payment', String(data.totals.unknownPayment)],
          ['Booked order value incl. tax (all statuses)', rupees(data.totals.bookedIncludingTax)],
          ['Cancelled booked value incl. tax', rupees(data.totals.cancelledBookedIncludingTax)],
          ['Successful collections - lifetime, October cohort', rupees(data.totals.successfulCollectionsLifetime)],
          ['Successful refunds - lifetime, October cohort', rupees(data.totals.successfulRefundsLifetime)],
          ['Collected during October - October cohort only', rupees(data.totals.octoberCollections)],
          ['Refunded during October - October cohort only', rupees(data.totals.octoberRefunds)],
          ['October bank rows', String(data.totals.bankRows)],
          ['October bank credits (all imported accounts)', data.totals.bankRows ? rupees(data.totals.bankCredits) : 'No statement data'],
          ['October bank debits (not automatically expenses)', data.totals.bankRows ? rupees(data.totals.bankDebits) : 'No statement data'],
          ['Possible gateway/COD credits - unmatched', data.totals.bankRows ? rupees(data.totals.settlementCandidateCredits) : 'No statement data'],
          ['Recorded tailor earned - unallocated / not proof of payment', data.totals.productionReceipts ? rupees(data.production.some(row => row.earned === null) ? null : data.totals.recordedTailorEarned) : 'No receipt evidence'],
          ['Approved tailor ledger - unallocated / not proof of payment', data.totals.approvedLedgerRows ? rupees(data.labour.some(row => row.amount === null) ? null : data.totals.approvedLedgerAmount) : 'No approved ledger evidence'],
          ['Tailor payouts recorded in October', data.totals.tailorPaymentRows ? rupees(data.tailorPayments.some(row => row.amount === null) ? null : data.totals.recordedTailorPaid) : 'No payment entries'],
          ['Verified order profit', 'Unavailable - evidence gaps'],
        ].map(([label, value]) => <div key={label} className="rounded-xl border border-gray-700 bg-gray-950 p-3"><p className="text-xs text-gray-400">{label}</p><p className="mt-2 text-lg font-bold">{value}</p></div>)}
      </div>
      <div className="rounded-xl border border-amber-700 p-4"><h3 className="font-bold">Evidence gaps / next imports</h3><ul className="mt-2 list-inside list-disc space-y-2 text-sm text-amber-100">{data.warnings.map(value => <li key={value}>{value}</li>)}</ul><p className="mt-3 text-sm">Needed: gateway settlement breakdowns, Shiprocket shipping invoices and COD remittances, complete bank statements, and stock-batch production cost allocation. Payment gateway names classify COD/prepaid; Paid/Unpaid alone never does.</p></div>
      <div className="flex flex-wrap gap-3">
        <label className="flex-1 text-sm">Search order / products / SKU / AWB<input value={search} onChange={event => { setSearch(event.target.value); setPage(0) }} className="mt-1 block min-h-11 w-full rounded border border-gray-600 bg-black p-2" /></label>
        <label className="text-sm">Payment type<select value={payment} onChange={event => { setPayment(event.target.value); setPage(0) }} className="mt-1 block min-h-11 rounded border border-gray-600 bg-black p-2">{['All', 'COD', 'Prepaid', 'Mixed / review', 'Unknown / manual'].map(value => <option key={value}>{value}</option>)}</select></label>
      </div>
      <p className="text-sm">{rows.length} matching orders. All monetary values shown in INR.</p>
      <div className="overflow-auto rounded-xl border border-gray-700"><table className="w-full text-left text-sm"><thead><tr>{['Order / payment', 'Purchased products', 'Financial evidence', 'Courier comparison', 'Costs / reconciliation'].map(value => <th key={value} className="p-3">{value}</th>)}</tr></thead><tbody>
        {rows.slice(currentPage * 25, currentPage * 25 + 25).map(row => <tr key={row.id} className="border-t border-gray-800 align-top">
          <td className="min-w-44 p-3"><strong>{row.number}</strong><p>{row.paymentType} · {row.financialStatus}</p><p>{row.cancelled ? 'Cancelled' : row.fulfillmentStatus}</p><p className="text-xs text-gray-400">{row.gateways.join(', ') || 'No gateway evidence'}</p></td>
          <td className="min-w-64 space-y-2 p-3">{row.products.map((item, index) => <div key={index}><p>{item.title} · {item.size || 'No size'} × {item.quantity}</p><p className="text-xs text-gray-400">{item.sku || 'No SKU'} · discounted line total {rupees(item.total)}</p></div>)}</td>
          <td className="min-w-52 space-y-1 p-3"><p>Booked incl. tax: {rupees(row.booked)}</p><p>Current incl. tax: {rupees(row.current)}</p><p>Successful collections: {rupees(row.captured)}</p><p>Successful refunds: {rupees(row.refundedTransactions)}</p><p>Shopify refund total: {rupees(row.refunded)}</p><p className="text-xs text-amber-200">Not bank settlement or recognised profit</p></td>
          <td className="min-w-52 space-y-2 p-3"><p>Shopify AWBs: {row.awbs.join(', ') || 'Not recorded'}</p>{row.tracking.map(item => <p key={item.awb}>{item.awb}: {item.status} · {item.identityMatched ? 'Order + AWB matched' : 'Identity mismatch'}</p>)}{!row.tracking.length && <p className="text-amber-200">No courier callback coverage</p>}</td>
          <td className="min-w-64 space-y-2 p-3"><p>Unverified saved cost: {rupees(row.recordedCost)}</p><p>{row.settlement}</p><ul className="list-inside list-disc text-xs text-amber-200">{row.issues.map(issue => <li key={issue}>{issue}</li>)}</ul></td>
        </tr>)}
      </tbody></table></div>
      <div className="flex items-center justify-between"><button disabled={currentPage === 0} onClick={() => setPage(currentPage - 1)} className="min-h-11 rounded border px-3 disabled:opacity-40">Previous</button><span>Page {currentPage + 1} of {Math.max(1, Math.ceil(rows.length / 25))}</span><button disabled={(currentPage + 1) * 25 >= rows.length} onClick={() => setPage(currentPage + 1)} className="min-h-11 rounded border px-3 disabled:opacity-40">Next</button></div>
      <details className="rounded border border-gray-700 p-3"><summary>October bank evidence ({data.bankRows.length} rows, no order matches inferred)</summary><div className="max-h-96 space-y-3 overflow-auto pt-3">{data.bankRows.map(row => <p key={row.id} className="text-sm">{row.txn_date} · {row.account} · {row.reference || 'No reference'} · {row.particulars} · Credit {rupees(row.credit)} · Debit {rupees(row.debit)} · {row.matchStatus}</p>)}</div></details>
      <details className="rounded border border-gray-700 p-3"><summary>October production receipts ({data.production.length}, not COGS or proof of payment)</summary><div className="max-h-96 space-y-3 overflow-auto pt-3">{data.production.map(row => <p key={row.id} className="text-sm">{row.date} · {row.product} · Earned {rupees(row.earned)} · Total receipt cost {rupees(row.cost)} · {row.note}</p>)}</div></details>
      <details className="rounded border border-gray-700 p-3"><summary>October approved tailor-work ledger ({data.labour.length})</summary><p className="text-xs text-amber-200">Recorded work value only. Not added to production receipt totals, not allocated to sold inventory, and not proof the tailor was paid.</p><div className="max-h-96 space-y-3 overflow-auto pt-3">{data.labour.map(row => <p key={row.id} className="text-sm">{row.date} · {row.product} · {row.tailor} · {rupees(row.amount)}</p>)}</div></details>
      <details className="rounded border border-gray-700 p-3"><summary>October tailor payments ({data.tailorPayments.length})</summary>
        <p className="text-xs text-amber-200">Payouts recorded in Tailor Floor, not automatically matched to bank debits or allocated to October sales. The ledger has no structured payment method or bank reference; notes are shown as recorded. Payment periods may cover earlier work.</p>
        <div className="max-h-96 space-y-3 overflow-auto pt-3">{data.tailorPayments.map(row => <div key={row.id} className="text-sm">
          <p>{row.date} · {row.tailor} · {rupees(row.amount)}</p>
          <p>Work period: {row.periodStart || 'Not recorded'} to {row.periodEnd || 'Not recorded'}</p>
          {row.note && <p className="whitespace-pre-wrap">{row.note}</p>}<p className="text-xs text-amber-200">{row.bankMatch}</p>
        </div>)}</div>
      </details>
      {!!data.missingInShopify.length && <details className="rounded border border-amber-700 p-3"><summary>Local October Shopify records absent from live result ({data.missingInShopify.length})</summary><p className="text-sm">Check saved dates, Shopify identity, deletion or API visibility; absence is not proof of cancellation.</p>{data.missingInShopify.map(row => <p key={row.id}>{row.number || row.id}</p>)}</details>}
    </>}
  </section>
}
