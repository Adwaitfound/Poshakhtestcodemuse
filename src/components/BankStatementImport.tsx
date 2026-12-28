'use client'

import { useState } from 'react'
import type { BankStatement, StatementRow } from '@/lib/bank-statement'

type Preview = Omit<BankStatement, 'rows'> & {
  rows: Array<StatementRow & { status: 'new' | 'duplicate' | 'conflict' }>
  newCount: number
  duplicates: number
  conflicts: number[]
  previewToken: string
}
const rupees = (paise: number) => (paise / 100).toLocaleString('en-IN', { style: 'currency', currency: 'INR' })

export default function BankStatementImport({ onImported }: { onImported: () => void | Promise<void> }) {
  const [file, setFile] = useState<File | null>(null)
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [page, setPage] = useState(0)
  async function submit(mode: 'preview' | 'import') {
    if (!file) { setError('Choose an Excel statement first.'); return }
    if (mode === 'import' && !preview) { setError('Preview the statement before importing.'); return }
    setBusy(true); setError(''); setMessage('')
    if (mode === 'preview') setPreview(null)
    try {
      const form = new FormData()
      form.append('file', file); form.append('mode', mode)
      if (mode === 'import' && preview) form.append('previewToken', preview.previewToken)
      const response = await fetch('/api/finance/import-xlsx', { method: 'POST', body: form })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Statement request failed')
      if (mode === 'preview') { setPreview(result); setPage(0) }
      else {
        setMessage(`${result.imported} new transactions imported; ${result.skipped} existing transactions skipped. New bank rows are unclassified evidence, not automatically revenue or expenses.`)
        setPreview(null)
        await onImported()
      }
    } catch (error) { setError(error instanceof Error ? error.message : 'Statement request failed') }
    finally { setBusy(false) }
  }
  return <section className="space-y-3 rounded-xl border border-gray-700 bg-gray-950 p-4 text-white">
    <h3 className="font-bold">IDFC Excel statement import</h3>
    <p className="text-sm text-gray-300">Preview the whole original .xlsx statement (up to 3 MB). Dates, totals and running balances are validated. Existing transactions and classifications are preserved. Nothing is written until you confirm.</p>
    <div className="flex flex-wrap items-end gap-3">
      <label className="text-sm">Excel bank statement<input type="file" accept=".xlsx" disabled={busy} onChange={event => {
        setFile(event.target.files?.[0] || null); setPreview(null); setError(''); setMessage(''); setPage(0)
      }} className="mt-1 block max-w-full text-sm" /></label>
      <button disabled={busy || !file} onClick={() => void submit('preview')} className="min-h-11 rounded-lg bg-indigo-700 px-4 text-sm disabled:opacity-40">{busy ? 'Reading statement...' : 'Preview Excel statement'}</button>
    </div>
    {error && <p role="alert" className="rounded border border-red-500 p-3 text-sm">{error}</p>}
    {message && <p role="status" className="text-sm text-lime-300">{message}</p>}
    {preview && <>
      <p className="text-sm">Account ending {preview.account.slice(-4)}. Actual coverage: {preview.firstDate} to {preview.lastDate}. {preview.rows.length} transactions; {preview.newCount} new; {preview.duplicates} existing; {preview.conflicts.length} conflicts.</p>
      <p className="text-sm">Statement credits: {rupees(preview.totals.credit)} · Debits: {rupees(preview.totals.debit)} · Opening: {rupees(preview.totals.openingBalance)} · Closing: {rupees(preview.totals.closingBalance)}.</p>
      <ul className="list-inside list-disc space-y-1 text-xs text-amber-200">{preview.warnings.map(value => <li key={value}>{value}</li>)}</ul>
      {!!preview.conflicts.length && <p role="alert" className="text-sm text-red-300">Import blocked: conflicting worksheet rows {preview.conflicts.join(', ')}. Existing balances differ or identities are ambiguous.</p>}
      <div className="overflow-auto"><table className="w-full text-left text-xs"><thead><tr>{['Excel row', 'Date / value date', 'Particulars', 'Debit (INR)', 'Credit (INR)', 'Balance (INR)', 'Import status'].map(value => <th key={value} className="p-2">{value}</th>)}</tr></thead><tbody>
        {preview.rows.slice(page * 25, page * 25 + 25).map(row => <tr key={row.statementRow} className="border-t border-gray-800">
          <td className="p-2">{row.statementRow}</td><td className="p-2">{row.txn_date}<br />{row.value_date}</td>
          <td className="min-w-64 p-2">{row.particulars}</td><td className="p-2">{row.debit}</td><td className="p-2">{row.credit}</td><td className="p-2">{row.balance}</td><td className="p-2">{row.status}</td>
        </tr>)}
      </tbody></table></div>
      <div className="flex items-center justify-between text-sm">
        <button disabled={busy || page === 0} onClick={() => setPage(page - 1)} className="min-h-11 rounded border px-3 disabled:opacity-40">Previous preview page</button>
        <span>Page {page + 1} of {Math.ceil(preview.rows.length / 25)}</span>
        <button disabled={busy || (page + 1) * 25 >= preview.rows.length} onClick={() => setPage(page + 1)} className="min-h-11 rounded border px-3 disabled:opacity-40">Next preview page</button>
      </div>
      <button disabled={busy || !!preview.conflicts.length || !preview.newCount} onClick={() => void submit('import')} className="min-h-11 rounded-lg bg-lime-400 px-4 font-bold text-black disabled:opacity-40">Confirm import of {preview.newCount} new transactions</button>
      {!preview.newCount && !preview.conflicts.length && <p className="text-sm text-lime-300">All transactions already exist. Nothing needs importing.</p>}
    </>}
  </section>
}
