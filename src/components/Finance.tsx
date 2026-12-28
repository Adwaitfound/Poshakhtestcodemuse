/* eslint-disable @typescript-eslint/no-explicit-any */
'use client'

import { useState, useEffect, useMemo, useCallback } from 'react'
import BankStatementImport from './BankStatementImport'
import { isUnreviewedBankEvidence } from '@/lib/bank-statement'
import { indiaDate } from '@/lib/offline-order-dates'
import {
  TrendingUp, TrendingDown, Plus, Trash2, RefreshCw, Upload, Filter,
  IndianRupee, Wallet, ShoppingCart, Megaphone, Scissors, Package, Truck,
  AlertCircle, CheckCircle2,
} from 'lucide-react'

interface BankTxn {
  id: string
  txn_date: string
  value_date?: string | null
  particulars: string
  reference?: string | null
  debit: number
  credit: number
  balance?: number | null
  account: string
  category: string | null
  subcategory: string | null
  is_revenue: boolean
  is_owner_capital: boolean
  is_internal_transfer?: boolean
  notes?: string | null
  source?: string
}

const fmt = (n: number) => '₹' + Math.round(n).toLocaleString('en-IN')
const fmtK = (n: number) => {
  if (Math.abs(n) >= 100000) return '₹' + (n / 100000).toFixed(2) + 'L'
  if (Math.abs(n) >= 1000) return '₹' + (n / 1000).toFixed(1) + 'k'
  return '₹' + Math.round(n).toLocaleString('en-IN')
}
const monthKey = (d: string) => d?.slice(0, 7) // 'YYYY-MM'
const monthLabel = (k: string) => {
  const [y, m] = k.split('-')
  const months = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec']
  return `${months[parseInt(m, 10) - 1]} ${y}`
}

const CATEGORY_ICONS: Record<string, any> = {
  Revenue: TrendingUp,
  Marketing: Megaphone,
  Fabric: Package,
  Stitching: Scissors,
  Logistics: Truck,
  Accessories: ShoppingCart,
  'Platform Fees': IndianRupee,
  'Owner Capital': Wallet,
  'Owner Draw': Wallet,
  'Bank Charges': AlertCircle,
}

const CATEGORY_OPTIONS = [
  'Revenue', 'Owner Capital', 'Marketing', 'Fabric', 'Stitching',
  'Accessories', 'Logistics', 'Platform Fees', 'Owner Draw', 'Bank Charges', 'Misc',
]

export default function Finance() {
  const [txns, setTxns] = useState<BankTxn[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [showAdd, setShowAdd] = useState(false)
  const [filterCategory, setFilterCategory] = useState<string>('all')
  const [filterMonth, setFilterMonth] = useState<string>('all')
  const [seeding, setSeeding] = useState(false)
  const [importingPDF, setImportingPDF] = useState(false)

  const load = useCallback(async () => {
    setLoading(true)
    setError(null)
    try {
      const r = await fetch('/api/finance/transactions', { cache: 'no-store' })
      const j = await r.json()
      if (!j.ok) throw new Error(j.error || 'Failed to load')
      setTxns(j.rows || [])
    } catch (e: any) {
      setError(e?.message || String(e))
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => { load() }, [load])

  // ── Aggregations ───────────────────────────────────────────────────
  const months = useMemo(() => {
    const set = new Set<string>()
    txns.forEach(t => set.add(monthKey(t.txn_date)))
    return Array.from(set).sort().reverse()
  }, [txns])

  const filtered = useMemo(() => {
    return txns.filter(t => {
      // Hide rows that have no monetary value (both zero) — these create empty UI rows
      if (t.debit === 0 && t.credit === 0) return false
      if (filterMonth !== 'all' && monthKey(t.txn_date) !== filterMonth) return false
      if (filterCategory !== 'all' && (t.category || 'Misc') !== filterCategory) return false
      return true
    })
  }, [txns, filterCategory, filterMonth])

  // Totals (over filtered set)
  const totals = useMemo(() => {
    let revenue = 0, capital = 0, expenses = 0, draws = 0
    const byCat: Record<string, number> = {}
    const bySub: Record<string, Record<string, number>> = {}
    for (const t of filtered) {
      if (isUnreviewedBankEvidence(t)) continue
      if (t.is_internal_transfer) continue
      const cat = t.category || 'Misc'
      if (t.is_revenue) revenue += t.credit
      else if (t.is_owner_capital) capital += t.credit
      else if (cat === 'Owner Draw') draws += t.debit
      else if (t.debit > 0) {
        expenses += t.debit
        byCat[cat] = (byCat[cat] || 0) + t.debit
        if (t.subcategory) {
          bySub[cat] = bySub[cat] || {}
          bySub[cat][t.subcategory] = (bySub[cat][t.subcategory] || 0) + t.debit
        }
      }
    }
    return { revenue, capital, expenses, draws, byCat, bySub }
  }, [filtered])

  // Per-month series (over ALL txns, ignoring filters)
  const monthly = useMemo(() => {
    const m: Record<string, { rev: number; cap: number; exp: number; net: number }> = {}
    for (const t of txns) {
      if (isUnreviewedBankEvidence(t)) continue
      const k = monthKey(t.txn_date)
      if (!m[k]) m[k] = { rev: 0, cap: 0, exp: 0, net: 0 }
      if (t.is_revenue) m[k].rev += t.credit
      else if (t.is_owner_capital) m[k].cap += t.credit
      if (t.debit > 0 && !t.is_owner_capital && !t.is_internal_transfer) m[k].exp += t.debit
    }
    Object.values(m).forEach(v => { v.net = v.rev - v.exp })
    return Object.entries(m).sort((a, b) => a[0].localeCompare(b[0]))
  }, [txns])

  // ── PDF import ────────────────────────────────────────────────────
  const importPDF = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0]
    e.target.value = ''
    if (!file) return
    setImportingPDF(true)
    try {
      const form = new FormData()
      form.append('file', file)
      form.append('account', 'IDFC-10263717263')
      const r = await fetch('/api/finance/import-pdf', { method: 'POST', body: form })
      const j = await r.json()
      if (!j.ok) throw new Error(j.error || 'Import failed')
      alert(`PDF imported: ${j.parsed} rows parsed, ${j.upserted} upserted, ${j.uncategorized} uncategorized.`)
      await load()
    } catch (err: any) {
      alert('PDF import failed: ' + (err?.message || err))
    } finally {
      setImportingPDF(false)
    }
  }

  // ── Bulk seed (calls our seed API) ─────────────────────────────────
  const seedIDFC = async () => {
    if (!confirm('Seed IDFC bank statement Jan-Apr 2026? (Safe — uses upsert, won\'t duplicate.)')) return
    setSeeding(true)
    try {
      const r = await fetch('/api/finance/seed-idfc', { method: 'POST' })
      const j = await r.json()
      if (!j.ok) throw new Error(j.error || 'seed failed')
      alert(`Seeded ${j.count} transactions`)
      await load()
    } catch (e: any) {
      alert('Seed failed: ' + (e?.message || e))
    } finally {
      setSeeding(false)
    }
  }

  // ── Add transaction ────────────────────────────────────────────────
  const [form, setForm] = useState({
    txn_date: new Date().toISOString().slice(0, 10),
    particulars: '',
    debit: '',
    credit: '',
    category: '',
    subcategory: '',
    is_revenue: false,
    is_owner_capital: false,
    notes: '',
  })

  const submitAdd = async () => {
    if (!form.particulars.trim()) return alert('Particulars required')
    if (!form.debit && !form.credit) return alert('Either debit or credit required')
    try {
      const r = await fetch('/api/finance/transactions', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          txns: [{
            ...form,
            debit: parseFloat(form.debit) || 0,
            credit: parseFloat(form.credit) || 0,
            category: form.category || null,
            subcategory: form.subcategory || null,
          }],
          autoCategorize: !form.category,
        }),
      })
      const j = await r.json()
      if (!j.ok) throw new Error(j.error)
      setShowAdd(false)
      setForm({ ...form, particulars: '', debit: '', credit: '', notes: '' })
      await load()
    } catch (e: any) {
      alert('Add failed: ' + (e?.message || e))
    }
  }

  const deleteTxn = async (id: string) => {
    if (!confirm('Delete this transaction?')) return
    await fetch(`/api/finance/transactions?id=${id}`, { method: 'DELETE' })
    await load()
  }

  // ── Render ─────────────────────────────────────────────────────────
  if (loading) {
    return <div className="p-8 text-center text-gray-400">Loading finance data…</div>
  }

  if (error) {
    return (
      <div className="p-6 max-w-2xl mx-auto">
        <div className="bg-red-900/20 border border-red-700 rounded-xl p-4 text-red-300">
          <div className="font-bold mb-2 flex items-center gap-2"><AlertCircle size={18}/> Failed to load</div>
          <div className="text-sm mb-3">{error}</div>
          <div className="text-xs text-red-200/80">
            If this says <code>relation &quot;bank_transactions&quot; does not exist</code>, run the migration in
            Supabase SQL editor first: <code>poshakh-nextjs/sql/bank_transactions.sql</code>
          </div>
          <button onClick={load} className="mt-3 px-3 py-1.5 bg-red-700 hover:bg-red-600 text-white text-sm rounded-lg">
            Retry
          </button>
        </div>
      </div>
    )
  }

  if (txns.length === 0) {
    return (
      <div className="p-6 max-w-2xl mx-auto text-center space-y-4">
        <div className="text-gray-400">No bank transactions yet.</div>
        <BankStatementImport onImported={load} />
        <button onClick={seedIDFC} disabled={seeding}
          className="inline-flex items-center gap-2 px-4 py-2 bg-emerald-600 hover:bg-emerald-500 text-white rounded-xl">
          <Upload size={16}/> {seeding ? 'Seeding…' : 'Seed IDFC Statement (Jan–Apr 2026)'}
        </button>
        <div>
          <button onClick={() => setShowAdd(true)} className="inline-flex items-center gap-2 px-4 py-2 bg-lime-glow text-emerald-pine font-semibold rounded-xl">
            <Plus size={16}/> Add transaction manually
          </button>
        </div>
        {showAdd && <AddForm form={form} setForm={setForm} onCancel={() => setShowAdd(false)} onSubmit={submitAdd}/>}
      </div>
    )
  }

  const operatingLoss = totals.revenue - totals.expenses
  const netCash = operatingLoss + totals.capital - totals.draws

  return (
    <div className="p-4 sm:p-6 max-w-7xl mx-auto space-y-6">
      {/* Header */}
      <div className="flex items-center justify-between flex-wrap gap-3">
        <div>
          <h2 className="text-xl sm:text-2xl font-bold text-white">Classified bank cashflow</h2>
          <p className="text-xs text-gray-400">Bank-statement based. {filtered.length} of {txns.length} transactions shown.</p>
        </div>
        <div className="flex items-center gap-2">
          <button onClick={load} className="p-2 bg-gray-800 hover:bg-gray-700 text-white rounded-lg" title="Refresh">
            <RefreshCw size={16}/>
          </button>
          <button onClick={() => setShowAdd(true)} className="inline-flex items-center gap-2 px-3 py-2 bg-lime-glow text-emerald-pine font-semibold rounded-lg">
            <Plus size={16}/> Add
          </button>
          <button onClick={seedIDFC} disabled={seeding} className="inline-flex items-center gap-2 px-3 py-2 bg-emerald-700 hover:bg-emerald-600 text-white rounded-lg text-sm">
            <Upload size={14}/> {seeding ? 'Seeding…' : 'Seed IDFC'}
          </button>
          <label className={`inline-flex items-center gap-2 px-3 py-2 rounded-lg text-sm cursor-pointer ${importingPDF ? 'bg-gray-700 text-gray-400' : 'bg-indigo-700 hover:bg-indigo-600 text-white'}`}>
            <Upload size={14}/> {importingPDF ? 'Importing…' : 'Import PDF'}
            <input type="file" accept=".pdf,.csv,.tsv" className="hidden" disabled={importingPDF} onChange={importPDF}/>
          </label>
        </div>
      </div>

      <BankStatementImport onImported={load} />
      {filtered.some(isUnreviewedBankEvidence) && <p className="rounded border border-amber-700 p-3 text-sm text-amber-200">
        {filtered.filter(isUnreviewedBankEvidence).length} Excel-imported transactions await classification and are excluded from the classified revenue/expense totals below. Bank cash movements alone do not prove income, expense or profit.
      </p>}

      {/* KPI Row */}
      <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
        <KPI title="Classified sales credits" value={fmt(totals.revenue)} icon={TrendingUp} color="emerald"/>
        <KPI title="Classified expense debits" value={fmt(totals.expenses)} icon={TrendingDown} color="red"/>
        <KPI title={operatingLoss >= 0 ? 'Classified net inflow' : 'Classified net outflow'}
          value={fmt(Math.abs(operatingLoss))}
          icon={operatingLoss >= 0 ? CheckCircle2 : AlertCircle}
          color={operatingLoss >= 0 ? 'emerald' : 'red'}/>
        <KPI title="Owner Capital In" value={fmt(totals.capital)} icon={Wallet} color="amber"/>
      </div>

      {/* Filters */}
      <div className="flex items-center gap-2 flex-wrap text-sm">
        <Filter size={14} className="text-gray-400"/>
        <select value={filterMonth} onChange={e => setFilterMonth(e.target.value)}
          className="bg-gray-800 border border-gray-700 text-white rounded-lg px-2 py-1.5">
          <option value="all">All months</option>
          {months.map(m => <option key={m} value={m}>{monthLabel(m)}</option>)}
        </select>
        <select value={filterCategory} onChange={e => setFilterCategory(e.target.value)}
          className="bg-gray-800 border border-gray-700 text-white rounded-lg px-2 py-1.5">
          <option value="all">All categories</option>
          {CATEGORY_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
      </div>

      {/* Monthly P&L grid */}
      <section>
        <h3 className="text-sm font-bold text-gray-300 mb-2">Monthly classified cashflow (not verified profit)</h3>
        <div className="overflow-x-auto bg-gray-900/50 border border-gray-800 rounded-xl">
          <table className="w-full text-sm">
            <thead className="bg-gray-800/60 text-gray-400">
              <tr>
                <th className="text-left px-3 py-2">Month</th>
                <th className="text-right px-3 py-2">Sales Revenue</th>
                <th className="text-right px-3 py-2">Expenses</th>
                <th className="text-right px-3 py-2">Classified net cashflow</th>
                <th className="text-right px-3 py-2">Owner Capital</th>
              </tr>
            </thead>
            <tbody>
              {monthly.map(([k, v]) => (
                <tr key={k} className="border-t border-gray-800 text-white">
                  <td className="px-3 py-2 font-semibold">{monthLabel(k)}</td>
                  <td className="px-3 py-2 text-right text-emerald-300">{fmt(v.rev)}</td>
                  <td className="px-3 py-2 text-right text-red-300">{fmt(v.exp)}</td>
                  <td className={'px-3 py-2 text-right font-bold ' + (v.net >= 0 ? 'text-emerald-300' : 'text-red-300')}>
                    {v.net >= 0 ? '' : '-'}{fmt(Math.abs(v.net))}
                  </td>
                  <td className="px-3 py-2 text-right text-amber-300">{fmt(v.cap)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <Reconciliation />

      <Allocator />

      <MetaAds />

      <PlannedVsActual />

      <RulesManager />

      <SourceTruth />

      {/* Expense breakdown by category */}
      <section>
        <h3 className="text-sm font-bold text-gray-300 mb-2">Expense Breakdown {filterMonth !== 'all' && `· ${monthLabel(filterMonth)}`}</h3>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {Object.entries(totals.byCat)
            .sort((a, b) => b[1] - a[1])
            .map(([cat, amt]) => {
              const Icon = CATEGORY_ICONS[cat] || ShoppingCart
              const pct = totals.expenses > 0 ? (amt / totals.expenses) * 100 : 0
              const subs = totals.bySub[cat]
              return (
                <div key={cat} className="bg-gray-900/50 border border-gray-800 rounded-xl p-4">
                  <div className="flex items-center justify-between mb-2">
                    <div className="flex items-center gap-2 text-white font-semibold">
                      <Icon size={16}/> {cat}
                    </div>
                    <div className="text-right">
                      <div className="text-white font-bold">{fmtK(amt)}</div>
                      <div className="text-xs text-gray-500">{pct.toFixed(1)}%</div>
                    </div>
                  </div>
                  <div className="h-2 bg-gray-800 rounded overflow-hidden mb-2">
                    <div className="h-full bg-emerald-500" style={{ width: pct + '%' }}/>
                  </div>
                  {subs && (
                    <div className="text-xs text-gray-400 space-y-0.5 mt-2">
                      {Object.entries(subs).sort((a, b) => b[1] - a[1]).slice(0, 5).map(([s, v]) => (
                        <div key={s} className="flex justify-between"><span>{s}</span><span>{fmtK(v)}</span></div>
                      ))}
                    </div>
                  )}
                </div>
              )
            })}
        </div>
      </section>

      {/* Recent transactions */}
      <section>
        <h3 className="text-sm font-bold text-gray-300 mb-2">Transactions ({filtered.length})</h3>
        <div className="overflow-x-auto bg-gray-900/50 border border-gray-800 rounded-xl">
          <table className="w-full text-xs">
            <thead className="bg-gray-800/60 text-gray-400">
              <tr>
                <th className="text-left px-2 py-2">Date</th>
                <th className="text-left px-2 py-2">Particulars</th>
                <th className="text-left px-2 py-2">Category</th>
                <th className="text-right px-2 py-2">Debit</th>
                <th className="text-right px-2 py-2">Credit</th>
                <th className="px-2 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {filtered.slice(0, 200).map(t => (
                <tr key={t.id} className="border-t border-gray-800 text-white">
                  <td className="px-2 py-1.5 text-gray-400">{t.txn_date}</td>
                  <td className="px-2 py-1.5 max-w-md truncate" title={t.particulars}>{t.particulars}</td>
                  <td className="px-2 py-1.5">
                    {t.category ? (
                      <span className="px-2 py-0.5 bg-gray-800 rounded text-xs">{t.category}{t.subcategory ? ` · ${t.subcategory}` : ''}</span>
                    ) : <span className="text-gray-600">—</span>}
                  </td>
                  <td className="px-2 py-1.5 text-right text-red-300">{t.debit > 0 ? fmt(t.debit) : ''}</td>
                  <td className="px-2 py-1.5 text-right text-emerald-300">{t.credit > 0 ? fmt(t.credit) : ''}</td>
                  <td className="px-2 py-1.5 text-right">
                    <button onClick={() => deleteTxn(t.id)} className="text-gray-500 hover:text-red-400" title="Delete">
                      <Trash2 size={12}/>
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {filtered.length > 200 && (
            <div className="px-3 py-2 text-xs text-gray-500 border-t border-gray-800">
              Showing first 200 rows. Use filters to narrow.
            </div>
          )}
        </div>
      </section>

      {showAdd && <AddForm form={form} setForm={setForm} onCancel={() => setShowAdd(false)} onSubmit={submitAdd}/>}
    </div>
  )
}

function KPI({ title, value, icon: Icon, color }: { title: string; value: string; icon: any; color: string }) {
  const colors: Record<string, string> = {
    emerald: 'from-emerald-900/40 to-emerald-700/20 border-emerald-700 text-emerald-300',
    red: 'from-red-900/40 to-red-700/20 border-red-700 text-red-300',
    amber: 'from-amber-900/40 to-amber-700/20 border-amber-700 text-amber-300',
  }
  return (
    <div className={`bg-gradient-to-br ${colors[color] || colors.emerald} border rounded-xl p-3`}>
      <div className="flex items-center justify-between mb-1">
        <span className="text-xs uppercase tracking-wide opacity-80">{title}</span>
        <Icon size={16}/>
      </div>
      <div className="text-xl font-bold text-white">{value}</div>
    </div>
  )
}

function AddForm({ form, setForm, onCancel, onSubmit }: any) {
  return (
    <div className="fixed inset-0 bg-black/60 z-50 flex items-end sm:items-center justify-center p-4 backdrop-blur-sm">
      <div className="bg-gray-900 border border-gray-700 rounded-2xl w-full max-w-md p-5 space-y-3">
        <h3 className="text-lg font-bold text-white">Add Transaction</h3>
        <input type="date" value={form.txn_date} onChange={e => setForm({ ...form, txn_date: e.target.value })}
          className="w-full bg-gray-800 border border-gray-700 text-white rounded-lg px-3 py-2"/>
        <input placeholder="Particulars (e.g. UPI/DR/.../Meta Ads)" value={form.particulars}
          onChange={e => setForm({ ...form, particulars: e.target.value })}
          className="w-full bg-gray-800 border border-gray-700 text-white rounded-lg px-3 py-2"/>
        <div className="grid grid-cols-2 gap-2">
          <input type="number" placeholder="Debit (₹)" value={form.debit}
            onChange={e => setForm({ ...form, debit: e.target.value })}
            className="bg-gray-800 border border-gray-700 text-white rounded-lg px-3 py-2"/>
          <input type="number" placeholder="Credit (₹)" value={form.credit}
            onChange={e => setForm({ ...form, credit: e.target.value })}
            className="bg-gray-800 border border-gray-700 text-white rounded-lg px-3 py-2"/>
        </div>
        <select value={form.category} onChange={e => setForm({ ...form, category: e.target.value })}
          className="w-full bg-gray-800 border border-gray-700 text-white rounded-lg px-3 py-2">
          <option value="">Auto-categorize</option>
          {CATEGORY_OPTIONS.map(c => <option key={c} value={c}>{c}</option>)}
        </select>
        <input placeholder="Subcategory (optional)" value={form.subcategory}
          onChange={e => setForm({ ...form, subcategory: e.target.value })}
          className="w-full bg-gray-800 border border-gray-700 text-white rounded-lg px-3 py-2"/>
        {form.category === 'Revenue' && (
          <label className="flex items-center gap-2 text-white text-sm">
            <input type="checkbox" checked={form.is_revenue} onChange={e => setForm({ ...form, is_revenue: e.target.checked })}/>
            Mark as sales revenue
          </label>
        )}
        {form.category === 'Owner Capital' && (
          <label className="flex items-center gap-2 text-white text-sm">
            <input type="checkbox" checked={form.is_owner_capital} onChange={e => setForm({ ...form, is_owner_capital: e.target.checked })}/>
            Mark as owner capital
          </label>
        )}
        <textarea placeholder="Notes" value={form.notes}
          onChange={e => setForm({ ...form, notes: e.target.value })}
          className="w-full bg-gray-800 border border-gray-700 text-white rounded-lg px-3 py-2 text-sm" rows={2}/>
        <div className="flex gap-2 justify-end pt-2">
          <button onClick={onCancel} className="px-3 py-2 bg-gray-700 hover:bg-gray-600 text-white rounded-lg">Cancel</button>
          <button onClick={onSubmit} className="px-3 py-2 bg-lime-glow text-emerald-pine font-bold rounded-lg">Add</button>
        </div>
      </div>
    </div>
  )
}

interface ReconMonth {
  month: string
  shopifyOrders: number
  shopifyGross: number
  amazonOrders: number
  amazonGross: number
  otherOrders: number
  otherGross: number
  bankShopify: number
  bankAmazon: number
  bankOther: number
}

function Reconciliation() {
  const [rows, setRows] = useState<ReconMonth[]>([])
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)

  useEffect(() => {
    (async () => {
      setLoading(true)
      setErr(null)
      try {
        const r = await fetch('/api/finance/reconcile', { cache: 'no-store' })
        const j = await r.json()
        if (!j.ok) throw new Error(j.error || 'failed')
        setRows(j.months || [])
      } catch (e: any) {
        setErr(e?.message || String(e))
      } finally {
        setLoading(false)
      }
    })()
  }, [])

  const totals = useMemo(() => rows.reduce((a, r) => {
    a.shopifyGross += r.shopifyGross
    a.amazonGross += r.amazonGross
    a.bankShopify += r.bankShopify
    a.bankAmazon += r.bankAmazon
    a.shopifyOrders += r.shopifyOrders
    a.amazonOrders += r.amazonOrders
    return a
  }, { shopifyGross: 0, amazonGross: 0, bankShopify: 0, bankAmazon: 0, shopifyOrders: 0, amazonOrders: 0 }), [rows])

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-bold text-gray-300">Reconciliation · Orders vs Bank Credits</h3>
        <span className="text-xs text-gray-500">Gap = pending settlements / platform fees / returns</span>
      </div>
      {loading ? (
        <div className="text-gray-400 text-sm p-4 bg-gray-900/50 border border-gray-800 rounded-xl">Loading…</div>
      ) : err ? (
        <div className="text-red-300 text-sm p-4 bg-red-900/20 border border-red-800 rounded-xl">{err}</div>
      ) : rows.length === 0 ? (
        <div className="text-gray-400 text-sm p-4 bg-gray-900/50 border border-gray-800 rounded-xl">
          No order/bank data in range.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
            <ReconKPI label="Shopify Orders" value={fmt(totals.shopifyGross)} sub={`${totals.shopifyOrders} orders`} color="emerald"/>
            <ReconKPI label="Shopify Received" value={fmt(totals.bankShopify)} sub={`gap ${fmtK(totals.shopifyGross - totals.bankShopify)}`} color={totals.bankShopify >= totals.shopifyGross ? 'emerald' : 'amber'}/>
            <ReconKPI label="Amazon Orders" value={fmt(totals.amazonGross)} sub={`${totals.amazonOrders} orders`} color="emerald"/>
            <ReconKPI label="Amazon Received" value={fmt(totals.bankAmazon)} sub={`gap ${fmtK(totals.amazonGross - totals.bankAmazon)}`} color={totals.bankAmazon >= totals.amazonGross ? 'emerald' : 'amber'}/>
          </div>
          <div className="overflow-x-auto bg-gray-900/50 border border-gray-800 rounded-xl">
            <table className="w-full text-sm">
              <thead className="bg-gray-800/60 text-gray-400">
                <tr>
                  <th className="text-left px-3 py-2">Month</th>
                  <th className="text-right px-3 py-2">Shop. Orders</th>
                  <th className="text-right px-3 py-2">Shop. Gross</th>
                  <th className="text-right px-3 py-2">Shop. Bank</th>
                  <th className="text-right px-3 py-2">Δ Shop.</th>
                  <th className="text-right px-3 py-2">Amz Orders</th>
                  <th className="text-right px-3 py-2">Amz Gross</th>
                  <th className="text-right px-3 py-2">Amz Bank</th>
                  <th className="text-right px-3 py-2">Δ Amz</th>
                </tr>
              </thead>
              <tbody>
                {rows.map(r => {
                  const dS = r.shopifyGross - r.bankShopify
                  const dA = r.amazonGross - r.bankAmazon
                  return (
                    <tr key={r.month} className="border-t border-gray-800 text-white">
                      <td className="px-3 py-2 font-semibold">{monthLabel(r.month)}</td>
                      <td className="px-3 py-2 text-right text-gray-300">{r.shopifyOrders}</td>
                      <td className="px-3 py-2 text-right text-emerald-300">{fmtK(r.shopifyGross)}</td>
                      <td className="px-3 py-2 text-right text-sky-300">{fmtK(r.bankShopify)}</td>
                      <td className={'px-3 py-2 text-right font-semibold ' + (Math.abs(dS) < 100 ? 'text-gray-400' : dS > 0 ? 'text-amber-300' : 'text-emerald-300')}>{dS >= 0 ? '' : '+'}{fmtK(Math.abs(dS))}</td>
                      <td className="px-3 py-2 text-right text-gray-300">{r.amazonOrders}</td>
                      <td className="px-3 py-2 text-right text-emerald-300">{fmtK(r.amazonGross)}</td>
                      <td className="px-3 py-2 text-right text-sky-300">{fmtK(r.bankAmazon)}</td>
                      <td className={'px-3 py-2 text-right font-semibold ' + (Math.abs(dA) < 100 ? 'text-gray-400' : dA > 0 ? 'text-amber-300' : 'text-emerald-300')}>{dA >= 0 ? '' : '+'}{fmtK(Math.abs(dA))}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
          </div>
          <div className="text-xs text-gray-500 mt-2">
            Orders = gross sale price (pre-fee). Bank = credits tagged Easebuzz / Razorpay / Shiprocket COD / Gokwik (Shopify channel) or Amazon Payout. A positive Δ means money is still to land (or lost to platform fees / RTOs).
          </div>
        </>
      )}
    </section>
  )
}

function ReconKPI({ label, value, sub, color }: { label: string; value: string; sub: string; color: string }) {
  const colors: Record<string, string> = {
    emerald: 'from-emerald-900/40 to-emerald-700/20 border-emerald-700 text-emerald-300',
    amber: 'from-amber-900/40 to-amber-700/20 border-amber-700 text-amber-300',
  }
  return (
    <div className={`bg-gradient-to-br ${colors[color] || colors.emerald} border rounded-xl p-3`}>
      <div className="text-xs uppercase tracking-wide opacity-80">{label}</div>
      <div className="text-lg font-bold text-white mt-1">{value}</div>
      <div className="text-[11px] opacity-80">{sub}</div>
    </div>
  )
}

// ============================================================================
// Allocator — Phase 1: sampling week, daily stitch queue, monthly allocation
// ============================================================================

interface StitchItem {
  outfitId: string
  outfitName: string
  velocityPerDay: number
  currentStock: number
  needed: number
  stitchingCost: number
  fabricMeters: number
  stitchingSpend: number
}
interface AllocData {
  sampling: {
    totalMeters: number
    totalSpend: number
    weekAvgPerMeter: number
    vendorCount: number
    vendorBreakdown: Record<string, { meters: number; spend: number; avgPerMeter: number }>
  }
  activeStitching: Array<{ outfitId: string; outfitName: string; pieces: number; sizes: Record<string, number>; stitchingCost: number; fabricCost: number; totalCost: number; tailorName: string }>
  pendingFulfillment: Array<{ outfitId: string; outfitName: string; pieces: number; sizes: Record<string, number>; stitchingCost: number; fabricCost: number; totalCost: number; tailorName: string }>
  stitchQueue: StitchItem[]
  queueTotals: { pieces: number; meters: number; stitching: number }
  lowStock: Array<{ outfitId: string; outfitName: string; currentStock: number; reorderPoint: number }>
  revenue: { last30: number; perDay: number; projectedMonth: number }
}
interface Plan {
  month: string
  ad_pct: number
  reserve_pct: number
  buffer_days: number
  sampling_count: number
  sampling_auto_flex: boolean
  sampling_price_threshold: number
  expected_revenue: number
  fabric_budget: number
  stitching_budget: number
  ads_budget: number
  reserve_budget: number
  ops_budget: number
  notes?: string
}

function currentMonthKey() {
  const d = new Date()
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

function Allocator() {
  const [data, setData] = useState<AllocData | null>(null)
  const [plan, setPlan] = useState<Plan | null>(null)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [err, setErr] = useState<string | null>(null)
  const [msg, setMsg] = useState<string | null>(null)

  const load = async (buffer?: number) => {
    setLoading(true)
    setErr(null)
    try {
      const [pr, ar] = await Promise.all([
        fetch(`/api/finance/plan?month=${currentMonthKey()}`, { cache: 'no-store' }).then(r => r.json()),
        fetch(`/api/finance/allocator?buffer=${buffer ?? plan?.buffer_days ?? 5}`, { cache: 'no-store' }).then(r => r.json()),
      ])
      if (!pr.ok) throw new Error(pr.error || 'plan load failed')
      if (!ar.ok) throw new Error(ar.error || 'allocator load failed')
      setPlan(pr.plan)
      setData(ar)
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { load() }, [])

  const samplingCount = useMemo(() => {
    if (!plan || !data) return 4
    if (!plan.sampling_auto_flex) return plan.sampling_count
    return data.sampling.weekAvgPerMeter > plan.sampling_price_threshold ? Math.max(1, plan.sampling_count - 1) : plan.sampling_count
  }, [plan, data])

  const derived = useMemo(() => {
    if (!plan || !data) return null
    const expected = plan.expected_revenue || data.revenue.projectedMonth || 0
    const ads = expected * (plan.ad_pct / 100)
    const reserve = expected * (plan.reserve_pct / 100)
    const monthlyStitch = plan.buffer_days > 0 ? (data.queueTotals.stitching / plan.buffer_days) * 30 : 0
    const monthlyFabric = plan.buffer_days > 0 ? (data.queueTotals.meters / plan.buffer_days) * 30 * data.sampling.weekAvgPerMeter : 0
    const ops = expected - ads - reserve - monthlyStitch - monthlyFabric
    return { expected, ads, reserve, monthlyStitch, monthlyFabric, ops }
  }, [plan, data])

  const updatePlan = (patch: Partial<Plan>) => setPlan(p => (p ? { ...p, ...patch } : p))

  const save = async () => {
    if (!plan) return
    setSaving(true)
    setMsg(null)
    try {
      const body = {
        ...plan,
        expected_revenue: derived?.expected || plan.expected_revenue,
        ads_budget: derived?.ads || 0,
        reserve_budget: derived?.reserve || 0,
        stitching_budget: derived?.monthlyStitch || 0,
        fabric_budget: derived?.monthlyFabric || 0,
        ops_budget: derived?.ops || 0,
      }
      const r = await fetch('/api/finance/plan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) })
      const j = await r.json()
      if (!j.ok) throw new Error(j.error || 'save failed')
      setPlan(j.plan)
      setMsg('Plan saved ✓')
      setTimeout(() => setMsg(null), 3000)
    } catch (e: any) {
      setErr(e?.message || String(e))
    } finally {
      setSaving(false)
    }
  }

  if (loading) {
    return (
      <section>
        <h3 className="text-sm font-bold text-gray-300 mb-2">Finance Allocator</h3>
        <div className="text-gray-400 text-sm p-4 bg-gray-900/50 border border-gray-800 rounded-xl">Loading allocator…</div>
      </section>
    )
  }
  if (err || !plan || !data) {
    return (
      <section>
        <h3 className="text-sm font-bold text-gray-300 mb-2">Finance Allocator</h3>
        <div className="text-red-300 text-sm p-4 bg-red-900/20 border border-red-800 rounded-xl">{err || 'No data'}</div>
      </section>
    )
  }

  const avgColor = data.sampling.weekAvgPerMeter > plan.sampling_price_threshold ? 'text-amber-300' : 'text-emerald-300'

  return (
    <section className="space-y-4">
      <div className="flex items-center justify-between">
        <h3 className="text-sm font-bold text-gray-300">Finance Allocator · {monthLabel(plan.month)}</h3>
        {msg && <span className="text-xs text-emerald-300">{msg}</span>}
      </div>

      {/* Section 1: Sampling Week */}
      <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-4">
        <div className="flex items-center justify-between mb-2">
          <h4 className="text-sm font-semibold text-white">This Week · Sampling</h4>
          <span className="text-xs text-gray-500">fabric buys in last 7 days</span>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-2 mb-3">
          <ReconKPI label="Week Avg ₹/m" value={fmt(Math.round(data.sampling.weekAvgPerMeter))} sub={`threshold ${fmt(plan.sampling_price_threshold)}`} color={data.sampling.weekAvgPerMeter > plan.sampling_price_threshold ? 'amber' : 'emerald'} />
          <ReconKPI label="Meters Bought" value={fmt(Math.round(data.sampling.totalMeters))} sub={`${data.sampling.vendorCount} vendors`} color="emerald" />
          <ReconKPI label="Spend (7d)" value={fmt(Math.round(data.sampling.totalSpend))} sub="fabric purchases" color="emerald" />
          <ReconKPI label="Designs to Sample" value={String(samplingCount)} sub={plan.sampling_auto_flex && data.sampling.weekAvgPerMeter > plan.sampling_price_threshold ? 'auto-flexed 4→3' : 'fixed'} color={plan.sampling_auto_flex && data.sampling.weekAvgPerMeter > plan.sampling_price_threshold ? 'amber' : 'emerald'} />
        </div>
        {Object.keys(data.sampling.vendorBreakdown).length > 0 && (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-gray-500">
                <tr><th className="text-left py-1">Vendor</th><th className="text-right py-1">Meters</th><th className="text-right py-1">Spend</th><th className={'text-right py-1 ' + avgColor}>₹/m</th></tr>
              </thead>
              <tbody>
                {Object.entries(data.sampling.vendorBreakdown).sort((a, b) => b[1].meters - a[1].meters).map(([name, b]) => (
                  <tr key={name} className="border-t border-gray-800 text-gray-300">
                    <td className="py-1">{name}</td>
                    <td className="text-right py-1">{Math.round(b.meters)}</td>
                    <td className="text-right py-1">{fmtK(b.spend)}</td>
                    <td className="text-right py-1">{fmt(Math.round(b.avgPerMeter))}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Section 2: In Stitching Now — production batches at tailor (status=Pending) */}
      {data.activeStitching.length > 0 && (
        <div className="bg-indigo-950/30 border border-indigo-800/50 rounded-xl p-4">
          <div className="flex items-baseline justify-between mb-2">
            <h4 className="text-sm font-semibold text-white">In Production Now · committed to tailor</h4>
            <div className="text-xs text-indigo-300/70">
              {data.activeStitching.reduce((s, o) => s + o.pieces, 0)} pcs ·
              {' '}stitch ₹{Math.round(data.activeStitching.reduce((s, o) => s + o.stitchingCost, 0)).toLocaleString('en-IN')} ·
              {' '}fabric ₹{Math.round(data.activeStitching.reduce((s, o) => s + o.fabricCost, 0)).toLocaleString('en-IN')} ·
              {' '}<span className="text-white font-semibold">total ₹{Math.round(data.activeStitching.reduce((s, o) => s + o.totalCost, 0)).toLocaleString('en-IN')}</span>
            </div>
          </div>
          <table className="w-full text-xs">
            <thead className="text-gray-500">
              <tr>
                <th className="text-left py-0.5">Outfit</th>
                <th className="text-right py-0.5">Pcs</th>
                <th className="text-right py-0.5">Stitch ₹</th>
                <th className="text-right py-0.5">Fabric ₹</th>
                <th className="text-right py-0.5 text-white">Total ₹</th>
                <th className="text-left py-0.5 pl-3">Sizes</th>
              </tr>
            </thead>
            <tbody>
              {data.activeStitching.map(o => (
                <tr key={o.outfitId || o.outfitName} className="border-t border-indigo-900/60 text-gray-200">
                  <td className="py-1 font-medium">
                    {o.outfitName}
                    {o.tailorName && <div className="text-[10px] text-gray-500">{o.tailorName}</div>}
                  </td>
                  <td className="py-1 text-right font-bold text-indigo-300">{o.pieces}</td>
                  <td className="py-1 text-right text-gray-300">{o.stitchingCost > 0 ? `₹${Math.round(o.stitchingCost).toLocaleString('en-IN')}` : '—'}</td>
                  <td className="py-1 text-right text-gray-300">{o.fabricCost > 0 ? `₹${Math.round(o.fabricCost).toLocaleString('en-IN')}` : '—'}</td>
                  <td className="py-1 text-right font-semibold text-emerald-300">{o.totalCost > 0 ? `₹${Math.round(o.totalCost).toLocaleString('en-IN')}` : '—'}</td>
                  <td className="py-1 pl-3 text-gray-400 text-[10px]">{Object.entries(o.sizes).map(([sz, n]) => `${sz}×${n}`).join(', ')}</td>
                </tr>
              ))}
            </tbody>
          </table>
          <div className="mt-1.5 text-[10px] text-gray-600">Piece counts are based on quantities sent. Actual delivery may differ — update batch on receipt if pieces change.</div>
        </div>
      )}

      {/* Section 3: Stitch Queue (velocity forecast) */}
      <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-4">
        <div className="flex items-center justify-between mb-2">
          <h4 className="text-sm font-semibold text-white">Today's Stitch Queue · {plan.buffer_days}-day buffer</h4>
          <div className="flex items-center gap-2">
            <label className="text-xs text-gray-500">Buffer days:</label>
            <input type="number" min={1} max={30} value={plan.buffer_days} onChange={e => updatePlan({ buffer_days: Number(e.target.value) || 5 })} className="w-14 bg-gray-800 border border-gray-700 rounded px-2 py-0.5 text-xs text-white" />
            <button onClick={() => load(plan.buffer_days)} className="text-xs bg-sky-700 hover:bg-sky-600 text-white rounded px-2 py-1">Recompute</button>
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 mb-3">
          <ReconKPI label="Pieces to Stitch" value={String(data.queueTotals.pieces)} sub={`over ${plan.buffer_days} days`} color="emerald" />
          <ReconKPI label="Fabric Needed" value={`${Math.round(data.queueTotals.meters)} m`} sub={fmtK(data.queueTotals.meters * data.sampling.weekAvgPerMeter) + ' @ current ₹/m'} color="emerald" />
          <ReconKPI label="Stitching Cost" value={fmtK(data.queueTotals.stitching)} sub="sum of stitch cost × pcs" color="emerald" />
        </div>
        {data.stitchQueue.length === 0 ? (
          <div className="text-xs text-gray-500 py-2">No stitch orders needed — stock covers {plan.buffer_days}-day forward demand.</div>
        ) : (
          <div className="overflow-x-auto max-h-96 overflow-y-auto">
            <table className="w-full text-xs">
              <thead className="bg-gray-800/60 text-gray-400 sticky top-0">
                <tr>
                  <th className="text-left px-2 py-1">Outfit</th>
                  <th className="text-right px-2 py-1">Velocity /day</th>
                  <th className="text-right px-2 py-1">In Stock</th>
                  <th className="text-right px-2 py-1">Need</th>
                  <th className="text-right px-2 py-1">Fabric (m)</th>
                  <th className="text-right px-2 py-1">Stitch Cost</th>
                </tr>
              </thead>
              <tbody>
                {data.stitchQueue.map(s => (
                  <tr key={s.outfitId || s.outfitName} className="border-t border-gray-800 text-gray-200">
                    <td className="px-2 py-1 font-medium">{s.outfitName}</td>
                    <td className="px-2 py-1 text-right">{s.velocityPerDay.toFixed(2)}</td>
                    <td className="px-2 py-1 text-right text-gray-400">{s.currentStock}</td>
                    <td className="px-2 py-1 text-right font-bold text-amber-300">{s.needed}</td>
                    <td className="px-2 py-1 text-right text-sky-300">{s.fabricMeters.toFixed(1)}</td>
                    <td className="px-2 py-1 text-right text-emerald-300">{fmtK(s.stitchingSpend)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Section 4: Monthly Allocation */}
      <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-4">
        <div className="flex items-center justify-between mb-3">
          <h4 className="text-sm font-semibold text-white">Monthly Allocation · top-down</h4>
          <button onClick={save} disabled={saving} className="text-xs bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white rounded px-3 py-1">{saving ? 'Saving…' : 'Save Plan'}</button>
        </div>
        <div className="grid grid-cols-2 md:grid-cols-4 gap-3 mb-3">
          <PlanInput label="Expected Revenue (₹)" value={plan.expected_revenue || Math.round(data.revenue.projectedMonth)} onChange={v => updatePlan({ expected_revenue: v })} />
          <PlanInput label="Ad %" value={plan.ad_pct} onChange={v => updatePlan({ ad_pct: v })} step={1} suffix="%" />
          <PlanInput label="Reserve %" value={plan.reserve_pct} onChange={v => updatePlan({ reserve_pct: v })} step={1} suffix="%" />
          <PlanInput label="Sampling Threshold ₹/m" value={plan.sampling_price_threshold} onChange={v => updatePlan({ sampling_price_threshold: v })} />
        </div>
        {derived && (
          <div className="grid grid-cols-2 md:grid-cols-6 gap-2 text-xs">
            <AllocCard label="Revenue" val={derived.expected} color="emerald" />
            <AllocCard label="Ads" val={derived.ads} color="sky" sub={`${plan.ad_pct}%`} />
            <AllocCard label="Fabric" val={derived.monthlyFabric} color="amber" sub="queue × 30d" />
            <AllocCard label="Stitching" val={derived.monthlyStitch} color="amber" sub="queue × 30d" />
            <AllocCard label="Reserve" val={derived.reserve} color="emerald" sub={`${plan.reserve_pct}%`} />
            <AllocCard label="Ops / buffer" val={derived.ops} color={derived.ops < 0 ? 'rose' : 'emerald'} sub={derived.ops < 0 ? 'OVER BUDGET' : 'packaging / misc'} />
          </div>
        )}
        <div className="text-[11px] text-gray-500 mt-3">
          Ads & Reserve are % of revenue. Fabric & Stitching extrapolate queue spend to 30 days at current velocity. Ops = residual — if red, you're over-allocated.
        </div>
      </div>

      {data.lowStock.length > 0 && (
        <div className="bg-amber-950/30 border border-amber-800/60 rounded-xl p-3 text-xs">
          <span className="font-semibold text-amber-300">Low stock ({data.lowStock.length}):</span>
          <span className="text-amber-200/80 ml-2">{data.lowStock.slice(0, 6).map(l => `${l.outfitName} (${l.currentStock}/${l.reorderPoint})`).join(' · ')}{data.lowStock.length > 6 ? ` · +${data.lowStock.length - 6} more` : ''}</span>
        </div>
      )}
    </section>
  )
}

function PlanInput({ label, value, onChange, step, suffix }: { label: string; value: number; onChange: (v: number) => void; step?: number; suffix?: string }) {
  return (
    <label className="block">
      <span className="block text-[11px] uppercase tracking-wide text-gray-500 mb-0.5">{label}</span>
      <div className="relative">
        <input type="number" step={step || 'any'} value={value} onChange={e => onChange(Number(e.target.value) || 0)} className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1 text-sm text-white" />
        {suffix && <span className="absolute right-2 top-1 text-xs text-gray-500">{suffix}</span>}
      </div>
    </label>
  )
}

function AllocCard({ label, val, color, sub }: { label: string; val: number; color: string; sub?: string }) {
  const colors: Record<string, string> = {
    emerald: 'border-emerald-700 text-emerald-300',
    sky: 'border-sky-700 text-sky-300',
    amber: 'border-amber-700 text-amber-300',
    rose: 'border-rose-700 text-rose-300',
  }
  return (
    <div className={`bg-gray-800/50 border ${colors[color] || colors.emerald} rounded-lg p-2`}>
      <div className="text-[10px] uppercase tracking-wide opacity-80">{label}</div>
      <div className="text-sm font-bold text-white">{fmtK(val)}</div>
      {sub && <div className="text-[10px] opacity-70">{sub}</div>}
    </div>
  )
}

// ============================================================================
// Phase 2 — Planned vs Actual (bank-tagged spend vs finance_plans budgets)
// ============================================================================

interface PVARow { key: string; label: string; budget: number; actual: number; committed: number; count: number; samples: string[] }
interface PVAData {
  month: string
  plan: any
  revenue: number
  ownerCapital: number
  totalSpend: number
  totalBudget: number
  monthProgress: number
  rows: PVARow[]
  byCategory: Record<string, number>
  txnCount: number
  unreviewedBankRows: number
  metaSpend: number
  committedStitching: number
  committedFabric: number
}

function PlannedVsActual() {
  const [month, setMonth] = useState<string>(currentMonthKey())
  const [data, setData] = useState<PVAData | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    (async () => {
      setLoading(true); setErr(null)
      try {
        const r = await fetch(`/api/finance/planned-vs-actual?month=${month}`, { cache: 'no-store' }).then(r => r.json())
        if (!r.ok) throw new Error(r.error || 'failed')
        setData(r)
      } catch (e: any) { setErr(e?.message || String(e)) }
      finally { setLoading(false) }
    })()
  }, [month])

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-bold text-gray-300">Planned vs Actual · {monthLabel(month)}</h3>
        <input type="month" value={month.slice(0, 7)} onChange={e => setMonth(`${e.target.value}-01`)} className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" />
      </div>
      {loading ? <div className="text-gray-400 text-sm p-4 bg-gray-900/50 border border-gray-800 rounded-xl">Loading…</div>
      : err ? <div className="text-red-300 text-sm p-4 bg-red-900/20 border border-red-800 rounded-xl">{err}</div>
      : !data ? null : (
        <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-4 text-xs text-gray-400">
            <span>Revenue: <span className="text-emerald-300 font-semibold">{fmtK(data.revenue)}</span></span>
            <span>Owner Capital: <span className="text-sky-300 font-semibold">{fmtK(data.ownerCapital)}</span></span>
            <span>Total Spend: <span className="text-amber-300 font-semibold">{fmtK(data.totalSpend)}</span></span>
            <span>Month Progress: <span className="text-white font-semibold">{Math.round(data.monthProgress * 100)}%</span></span>
            <span>Txns: {data.txnCount}</span>
            {data.unreviewedBankRows > 0 && <span className="text-amber-200">{data.unreviewedBankRows} Excel rows excluded pending classification</span>}
            {data.metaSpend > 0 && <span className="text-indigo-300">Meta Ads: <span className="font-semibold">{fmtK(data.metaSpend)}</span> <span className="text-gray-500">(included in Ads actual)</span></span>}
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="text-gray-400 bg-gray-800/60">
                <tr>
                  <th className="text-left px-2 py-1.5">Category</th>
                  <th className="text-right px-2 py-1.5">Budget</th>
                  <th className="text-right px-2 py-1.5">Paid (bank)</th>
                  <th className="text-right px-2 py-1.5" title="Sent to tailor / committed this month — not yet in bank statement">Committed ⓘ</th>
                  <th className="text-right px-2 py-1.5">Used %</th>
                  <th className="text-right px-2 py-1.5">Remaining</th>
                  <th className="text-left px-2 py-1.5">Pacing</th>
                  <th className="text-right px-2 py-1.5">Txns</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map(r => {
                  const committed = r.committed || 0
                  const total = r.actual + committed
                  const used = r.budget > 0 ? (total / r.budget) * 100 : 0
                  const pacingTarget = data.monthProgress * 100
                  const pacingDelta = used - pacingTarget
                  const pacingColor = r.budget === 0 ? 'text-gray-500' : Math.abs(pacingDelta) < 10 ? 'text-gray-400' : pacingDelta > 0 ? 'text-amber-300' : 'text-emerald-300'
                  const usedColor = used > 100 ? 'text-rose-300' : used > 80 ? 'text-amber-300' : 'text-emerald-300'
                  const remaining = r.budget - total
                  return (
                    <tr key={r.key} className="border-t border-gray-800 text-gray-200">
                      <td className="px-2 py-1.5 font-medium">
                        {r.label}
                        {r.samples.length > 0 && <div className="text-[10px] text-gray-500 truncate max-w-[280px]">{r.samples[0]}</div>}
                      </td>
                      <td className="px-2 py-1.5 text-right">{r.budget > 0 ? fmtK(r.budget) : '—'}</td>
                      <td className="px-2 py-1.5 text-right">{r.actual > 0 ? fmtK(r.actual) : <span className="text-gray-600">₹0</span>}</td>
                      <td className="px-2 py-1.5 text-right">
                        {committed > 0
                          ? <span className="text-amber-300 font-semibold" title="In production — payment pending">{fmtK(committed)}</span>
                          : <span className="text-gray-600">—</span>}
                      </td>
                      <td className={`px-2 py-1.5 text-right font-semibold ${usedColor}`}>{r.budget > 0 ? `${Math.round(used)}%` : '—'}</td>
                      <td className={`px-2 py-1.5 text-right font-semibold ${r.budget === 0 ? 'text-gray-500' : remaining < 0 ? 'text-rose-300' : 'text-emerald-300'}`}>
                        {r.budget > 0 ? fmtK(remaining) : '—'}
                      </td>
                      <td className={`px-2 py-1.5 text-[11px] ${pacingColor}`}>
                        {r.budget === 0 ? '—' : pacingDelta > 5 ? `${Math.round(pacingDelta)}% ahead` : pacingDelta < -5 ? `${Math.round(-pacingDelta)}% behind` : 'on pace'}
                      </td>
                      <td className="px-2 py-1.5 text-right text-gray-400">{r.count}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            <div className="mt-1.5 text-[10px] text-gray-600">Committed = sent to tailor this month, payment due on delivery. Once bank statement is imported, Committed moves to Paid automatically.</div>
          </div>
          {!data.plan && (
            <div className="text-xs text-amber-300/80">No plan saved for this month — budgets read as 0. Use the Allocator above to save a plan.</div>
          )}
        </div>
      )}
    </section>
  )
}

// ============================================================================
// Phase 2 — Rules Manager + CSV Import
// ============================================================================

interface CatRule {
  id?: string
  pattern: string
  category: string
  subcategory: string | null
  is_revenue: boolean
  is_owner_capital: boolean
  priority: number
}

function RulesManager() {
  const [rules, setRules] = useState<CatRule[]>([])
  const [draft, setDraft] = useState<CatRule>({ pattern: '', category: '', subcategory: '', is_revenue: false, is_owner_capital: false, priority: 100 } as any)
  const [loading, setLoading] = useState(true)
  const [msg, setMsg] = useState<string | null>(null)
  const [err, setErr] = useState<string | null>(null)
  const [csvText, setCsvText] = useState('')
  const [importing, setImporting] = useState(false)
  const [importResult, setImportResult] = useState<string | null>(null)

  const load = async () => {
    setLoading(true); setErr(null)
    try {
      const r = await fetch('/api/finance/rules', { cache: 'no-store' }).then(r => r.json())
      if (!r.ok) throw new Error(r.error || 'failed')
      setRules(r.rules || [])
    } catch (e: any) { setErr(e?.message || String(e)) }
    finally { setLoading(false) }
  }
  useEffect(() => { load() }, [])

  const save = async () => {
    if (!draft.pattern || !draft.category) { setErr('Pattern and category required'); return }
    setErr(null); setMsg(null)
    try {
      const r = await fetch('/api/finance/rules', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(draft),
      }).then(r => r.json())
      if (!r.ok) throw new Error(r.error || 'failed')
      setMsg(`Saved. Applied to ${r.applied} existing transactions.`)
      setDraft({ pattern: '', category: '', subcategory: '', is_revenue: false, is_owner_capital: false, priority: 100 } as any)
      await load()
      setTimeout(() => setMsg(null), 4000)
    } catch (e: any) { setErr(e?.message || String(e)) }
  }

  const del = async (id?: string) => {
    if (!id) return
    if (!confirm('Delete this rule?')) return
    try {
      const r = await fetch(`/api/finance/rules?id=${id}`, { method: 'DELETE' }).then(r => r.json())
      if (!r.ok) throw new Error(r.error || 'failed')
      await load()
    } catch (e: any) { setErr(e?.message || String(e)) }
  }

  const onFile = (f: File | undefined) => {
    if (!f) return
    const reader = new FileReader()
    reader.onload = () => setCsvText(String(reader.result || ''))
    reader.readAsText(f)
  }

  const importCsv = async () => {
    if (!csvText.trim()) { setImportResult('Paste CSV/TSV or choose a file first'); return }
    setImporting(true); setImportResult(null)
    try {
      const r = await fetch('/api/finance/import-csv', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ content: csvText }),
      }).then(r => r.json())
      if (!r.ok) throw new Error(r.error || 'failed')
      setImportResult(`Parsed ${r.parsed}, upserted ${r.upserted}, uncategorized ${r.uncategorized}`)
      setCsvText('')
    } catch (e: any) { setImportResult(`Error: ${e?.message || String(e)}`) }
    finally { setImporting(false) }
  }

  return (
    <section>
      <h3 className="text-sm font-bold text-gray-300 mb-2">Bank Import + Categorization Rules</h3>
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
        {/* CSV Import */}
        <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-4 space-y-2">
          <h4 className="text-sm font-semibold text-white">Import IDFC Statement (CSV / TSV)</h4>
          <input type="file" accept=".csv,.tsv,.txt" onChange={e => onFile(e.target.files?.[0])} className="text-xs text-gray-300" />
          <textarea
            value={csvText}
            onChange={e => setCsvText(e.target.value)}
            placeholder="…or paste CSV / TSV content here"
            className="w-full h-24 bg-gray-800 border border-gray-700 rounded p-2 text-[11px] text-gray-200 font-mono"
          />
          <div className="flex items-center gap-2">
            <button onClick={importCsv} disabled={importing} className="text-xs bg-sky-700 hover:bg-sky-600 disabled:opacity-50 text-white rounded px-3 py-1">{importing ? 'Importing…' : 'Import'}</button>
            {importResult && <span className="text-xs text-gray-300">{importResult}</span>}
          </div>
          <p className="text-[11px] text-gray-500">Auto-detects delimiter and header columns. Transactions are auto-categorized using the rules on the right. Duplicates (same account/date/particulars/debit/credit) are merged.</p>
        </div>

        {/* Rules List + Add */}
        <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="text-sm font-semibold text-white">Categorization Rules</h4>
            <span className="text-xs text-gray-500">{rules.length} rules · sorted by priority</span>
          </div>
          {msg && <div className="text-xs text-emerald-300">{msg}</div>}
          {err && <div className="text-xs text-rose-300">{err}</div>}
          <div className="grid grid-cols-2 md:grid-cols-6 gap-2 items-end">
            <label className="col-span-2"><span className="block text-[10px] text-gray-500 uppercase">Pattern</span>
              <input value={draft.pattern} onChange={e => setDraft({ ...draft, pattern: e.target.value })} placeholder="e.g. RAZORPAY" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" />
            </label>
            <label><span className="block text-[10px] text-gray-500 uppercase">Category</span>
              <input value={draft.category} onChange={e => setDraft({ ...draft, category: e.target.value })} placeholder="Revenue" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" />
            </label>
            <label><span className="block text-[10px] text-gray-500 uppercase">Subcategory</span>
              <input value={draft.subcategory || ''} onChange={e => setDraft({ ...draft, subcategory: e.target.value })} placeholder="Razorpay" className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" />
            </label>
            <label><span className="block text-[10px] text-gray-500 uppercase">Priority</span>
              <input type="number" value={draft.priority} onChange={e => setDraft({ ...draft, priority: Number(e.target.value) || 100 })} className="w-full bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" />
            </label>
            <button onClick={save} className="text-xs bg-emerald-700 hover:bg-emerald-600 text-white rounded px-3 py-1.5">Add Rule</button>
          </div>
          <div className="flex items-center gap-3 text-[11px] text-gray-400">
            <label className="flex items-center gap-1"><input type="checkbox" checked={draft.is_revenue} onChange={e => setDraft({ ...draft, is_revenue: e.target.checked })} /> is_revenue</label>
            <label className="flex items-center gap-1"><input type="checkbox" checked={draft.is_owner_capital} onChange={e => setDraft({ ...draft, is_owner_capital: e.target.checked })} /> owner_capital</label>
          </div>
          <div className="overflow-y-auto max-h-72 mt-2">
            {loading ? <div className="text-xs text-gray-400">Loading…</div> : (
              <table className="w-full text-[11px]">
                <thead className="text-gray-500 sticky top-0 bg-gray-900/80">
                  <tr>
                    <th className="text-left py-1">Pattern</th>
                    <th className="text-left py-1">Category</th>
                    <th className="text-left py-1">Sub</th>
                    <th className="text-right py-1">Pri</th>
                    <th className="text-center py-1">Rev</th>
                    <th className="py-1"></th>
                  </tr>
                </thead>
                <tbody>
                  {rules.map(r => (
                    <tr key={r.id || r.pattern} className="border-t border-gray-800 text-gray-300">
                      <td className="py-1 font-mono">{r.pattern}</td>
                      <td className="py-1">{r.category}</td>
                      <td className="py-1 text-gray-500">{r.subcategory || '—'}</td>
                      <td className="py-1 text-right">{r.priority}</td>
                      <td className="py-1 text-center">{r.is_revenue ? '✓' : ''}</td>
                      <td className="py-1 text-right"><button onClick={() => del(r.id)} className="text-rose-400 hover:text-rose-300">✕</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      </div>
    </section>
  )
}

// ============================================================================
// Phase 3 — Source-of-truth: Shopify + Amazon direct API pull
// ============================================================================

interface SourceTruthData {
  range: { from: string; to: string }
  shopify: any
  amazon: any
  local: { shopify: { orders: number; gross: number }; amazon: { orders: number; gross: number } } | null
  bankTotals: { shopify: number; amazon: number } | null
  localError?: string
}

function SourceTruth() {
  const today = new Date().toISOString().slice(0, 10)
  const monthStart = new Date()
  monthStart.setDate(1)
  const [from, setFrom] = useState<string>(monthStart.toISOString().slice(0, 10))
  const [to, setTo] = useState<string>(today)
  const [data, setData] = useState<SourceTruthData | null>(null)
  const [loading, setLoading] = useState(false)
  const [err, setErr] = useState<string | null>(null)

  const run = async () => {
    setLoading(true); setErr(null); setData(null)
    try {
      const r = await fetch(`/api/finance/source-truth?from=${from}&to=${to}`, { cache: 'no-store' }).then(r => r.json())
      if (!r.ok) throw new Error(r.error || 'failed')
      setData(r)
    } catch (e: any) { setErr(e?.message || String(e)) }
    finally { setLoading(false) }
  }

  const gap = (label: string, source: number, local: number, bank: number) => {
    const sourceLocalDelta = source - local
    const sourceBankDelta = source - bank
    return (
      <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3 space-y-1">
        <div className="text-xs font-semibold text-white">{label}</div>
        <div className="grid grid-cols-3 gap-2 text-[11px]">
          <div><div className="text-gray-500">API (truth)</div><div className="text-emerald-300 font-bold">{fmtK(source)}</div></div>
          <div><div className="text-gray-500">Local DB</div><div className="text-sky-300 font-bold">{fmtK(local)}</div></div>
          <div><div className="text-gray-500">Bank</div><div className="text-amber-300 font-bold">{fmtK(bank)}</div></div>
        </div>
        <div className="text-[10px] text-gray-400 grid grid-cols-2 gap-2">
          <span>DB drift: <span className={Math.abs(sourceLocalDelta) < 100 ? 'text-gray-400' : 'text-rose-300'}>{fmtK(sourceLocalDelta)}</span></span>
          <span>Bank gap: <span className={sourceBankDelta > 0 ? 'text-amber-300' : 'text-emerald-300'}>{fmtK(sourceBankDelta)}</span></span>
        </div>
      </div>
    )
  }

  return (
    <section>
      <div className="flex items-center justify-between mb-2">
        <h3 className="text-sm font-bold text-gray-300">Source of Truth · Shopify + Amazon direct APIs</h3>
        <span className="text-xs text-gray-500">API = real; DB = production_orders; Bank = credits</span>
      </div>
      <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-4 space-y-3">
        <div className="flex items-end gap-2 flex-wrap">
          <label className="text-xs text-gray-400">From <input type="date" value={from} onChange={e => setFrom(e.target.value)} className="ml-1 bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" /></label>
          <label className="text-xs text-gray-400">To <input type="date" value={to} onChange={e => setTo(e.target.value)} className="ml-1 bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" /></label>
          <button onClick={run} disabled={loading} className="text-xs bg-sky-700 hover:bg-sky-600 disabled:opacity-50 text-white rounded px-3 py-1.5">{loading ? 'Fetching…' : 'Fetch APIs'}</button>
          <span className="text-[11px] text-gray-500">Shopify GraphQL + Amazon SP-API — may take 10–30s for wide ranges.</span>
        </div>

        {err && <div className="text-xs text-rose-300">{err}</div>}
        {data && (
          <>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {data.shopify?.error ? (
                <div className="bg-rose-950/30 border border-rose-800/60 rounded-xl p-3 text-xs text-rose-300">Shopify error: {data.shopify.error}</div>
              ) : data.shopify?.skipped ? (
                <div className="text-xs text-gray-500">Shopify skipped</div>
              ) : (
                gap(`Shopify · ${data.shopify.orders} orders`, Number(data.shopify.gross || 0), data.local?.shopify.gross || 0, data.bankTotals?.shopify || 0)
              )}
              {data.amazon?.error ? (
                <div className="bg-rose-950/30 border border-rose-800/60 rounded-xl p-3 text-xs text-rose-300">Amazon error: {data.amazon.error}</div>
              ) : data.amazon?.skipped ? (
                <div className="text-xs text-gray-500">Amazon skipped</div>
              ) : (
                gap(`Amazon · ${data.amazon.orders} orders`, Number(data.amazon.gross || 0), data.local?.amazon.gross || 0, data.bankTotals?.amazon || 0)
              )}
            </div>
            <div className="text-[11px] text-gray-500">
              DB drift ≠ 0 means `production_orders` is out of sync with the platform (likely a webhook miss or a canceled order in DB). Bank gap reflects fees / RTOs / unsettled payouts.
            </div>
          </>
        )}
      </div>
    </section>
  )
}

// ============================================================================
// Meta Ads — daily spend + ROAS + auto-suggest budget change
// ============================================================================

interface MetaDaily {
  date: string; spend: number; impressions: number; clicks: number
  purchases: number; purchaseValue: number; addToCart: number; initiateCheckout: number
  landingPageViews: number; cpc: number; cpm: number; ctr: number; roas: number; cac: number
  trueRevenue: number; trueOrders: number; shopifyRevenue: number; amazonRevenue: number; otherRevenue: number
  blendedRoas: number; attributionGap: number
  nonAdCost: number; netProfit: number; netMargin: number
}
interface MetaInsightsData {
  range: { from: string; to: string }
  timezone: string
  currency: string
  orderSource: string
  orderScope: string
  accounts: string[]
  accountNames: Record<string, string>
  activeAccount: string
  totals: {
    spend: number; impressions: number; clicks: number; purchases: number; purchaseValue: number
    addToCart: number; initiateCheckout: number; landingPageViews: number
    trueRevenue: number; trueOrders: number; shopifyRevenue: number; amazonRevenue: number; otherRevenue: number
    nonAdCost: number
    roas: number; blendedRoas: number; attributionGap: number; attributionGapPct: number
    cac: number; blendedCac: number; cpc: number; cpm: number; ctr: number; cvr: number
    netProfit: number; netMarginPct: number; nonAdCostRatio: number
  }
  daily: MetaDaily[]
  trend: {
    last7: { spend: number; revenue: number; trueRevenue: number; roas: number; blendedRoas: number }
    prev7: { spend: number; revenue: number; trueRevenue: number; roas: number; blendedRoas: number }
  }
  recommendation: { action: 'increase' | 'decrease' | 'hold' | 'none'; reason: string; delta: number; driver: string; driverRoas: number }
  target: number
  targetProfitPct: number
  targetSource: string
  profit: { revenue: number; nonAdCost: number; adSpend: number; netProfit: number; netMarginPct: number; nonAdCostRatio: number }
}

function Sparkline({ values, color }: { values: number[]; color: string }) {
  if (values.length === 0) return null
  const max = Math.max(...values, 1)
  const min = Math.min(...values, 0)
  const range = max - min || 1
  const w = 160, h = 36
  const step = values.length > 1 ? w / (values.length - 1) : w
  const points = values.map((v, i) => `${i * step},${h - ((v - min) / range) * h}`).join(' ')
  return (
    <svg width={w} height={h} className="block">
      <polyline fill="none" stroke={color} strokeWidth="1.5" points={points} />
    </svg>
  )
}

function MetaAds() {
  const today = indiaDate()
  const [from, setFrom] = useState(`${today.slice(0, 7)}-01`)
  const [to, setTo] = useState(today)
  const [targetProfitPct, setTargetProfitPct] = useState(50) // percent
  const [selectedAccount, setSelectedAccount] = useState<string>('all')
  const [data, setData] = useState<MetaInsightsData | null>(null)
  const [plan, setPlan] = useState<any | null>(null)
  const [loading, setLoading] = useState(true)
  const [err, setErr] = useState<string | null>(null)
  const [applying, setApplying] = useState(false)
  const [applyMsg, setApplyMsg] = useState<string | null>(null)

  const load = async () => {
    setLoading(true); setErr(null)
    try {
      const month = currentMonthKey()
      const [r, planRes] = await Promise.all([
        fetch(`/api/finance/meta/insights?from=${from}&to=${to}&targetProfit=${(targetProfitPct / 100).toFixed(2)}${selectedAccount !== 'all' ? `&account=${selectedAccount}` : ''}`, { cache: 'no-store' }).then(r => r.json()),
        fetch(`/api/finance/plan?month=${month}`, { cache: 'no-store' }).then(r => r.json()).catch(() => null),
      ])
      if (!r.ok) throw new Error(r.error || 'failed')
      setData(r)
      setPlan(planRes?.plan || null)
    } catch (e: any) { setErr(e?.message || String(e)) }
    finally { setLoading(false) }
  }
  useEffect(() => { load() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [])

  const applyRecommendation = async () => {
    if (!data) return
    setApplying(true); setApplyMsg(null)
    try {
      const month = currentMonthKey()
      const planRes = await fetch(`/api/finance/plan?month=${month}`, { cache: 'no-store' }).then(r => r.json())
      const plan = planRes?.plan || {}
      const current = Number(plan.ads_budget) || 0
      if (current === 0) { setApplyMsg('No ads_budget set for this month yet — save a plan first.'); setApplying(false); return }
      const newBudget = Math.round(current * (1 + data.recommendation.delta / 100))
      const save = await fetch('/api/finance/plan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...plan, month, ads_budget: newBudget }),
      }).then(r => r.json())
      if (!save.ok) throw new Error(save.error || 'save failed')
      setApplyMsg(`Updated ads_budget: ${fmtK(current)} → ${fmtK(newBudget)}`)
    } catch (e: any) { setApplyMsg(`Error: ${e?.message || String(e)}`) }
    finally { setApplying(false) }
  }

  const spendSeries = (data?.daily || []).map(d => d.spend)
  const revSeries = (data?.daily || []).map(d => d.purchaseValue)
  const trueRevSeries = (data?.daily || []).map(d => d.trueRevenue)
  const roasSeries = (data?.daily || []).map(d => d.roas)
  const blendedRoasSeries = (data?.daily || []).map(d => d.blendedRoas)
  const allAccounts = data?.activeAccount === 'all'

  const recColor = data?.recommendation.action === 'increase' ? 'text-emerald-300'
    : data?.recommendation.action === 'decrease' ? 'text-amber-300'
    : data?.recommendation.action === 'hold' ? 'text-gray-300' : 'text-gray-500'
  const recBg = data?.recommendation.action === 'increase' ? 'bg-emerald-900/20 border-emerald-800/60'
    : data?.recommendation.action === 'decrease' ? 'bg-amber-900/20 border-amber-800/60'
    : 'bg-gray-900/50 border-gray-800'

  return (
    <section>
      <div className="flex items-center justify-between mb-2 flex-wrap gap-2">
        <h3 className="text-sm font-bold text-gray-300">Meta Ads · daily spend + ROAS</h3>
        <div className="flex items-center gap-2 flex-wrap">
          {/* Account picker — shown once we have the account list from API */}
          {data && data.accounts && data.accounts.length > 0 && (
            <select
              aria-label="Meta ad account"
              value={selectedAccount}
              onChange={e => setSelectedAccount(e.target.value)}
              className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white"
            >
              <option value="all">All accounts (combined)</option>
              {data.accounts.map(a => (
                <option key={a} value={a}>{data.accountNames?.[a] || a}</option>
              ))}
            </select>
          )}
          <label className="text-[11px] text-gray-500">Profit goal:</label>
          <select value={targetProfitPct} onChange={e => setTargetProfitPct(Number(e.target.value))} className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white">
            {[30, 35, 40, 45, 50, 55, 60].map(v => <option key={v} value={v}>{v}%</option>)}
          </select>
          <input aria-label="Meta report start date" type="date" value={from} onChange={e => setFrom(e.target.value)} className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" />
          <input aria-label="Meta report end date" type="date" value={to} onChange={e => setTo(e.target.value)} className="bg-gray-800 border border-gray-700 rounded px-2 py-1 text-xs text-white" />
          <button onClick={load} disabled={loading} className="text-xs bg-sky-700 hover:bg-sky-600 disabled:opacity-50 text-white rounded px-3 py-1">{loading ? '…' : 'Refresh'}</button>
        </div>
      </div>

      {err && <div className="text-xs text-rose-300 p-3 bg-rose-900/20 border border-rose-800 rounded-xl">{err}</div>}
      {data && !err && !loading && (
        <div className="space-y-3">
          <p className="text-[11px] text-gray-400">
            {data.range.from} to {data.range.to} · {data.timezone} · {data.currency}. Store figures are imported order records, not Meta-attributed sales or confirmed CAPI deliveries.
            {!allAccounts && ' Store totals remain store-wide; ratios against selected-account spend are not account ROAS. Budget suggestions are disabled in this view.'}
            {allAccounts && ' Combined Meta attribution can overlap across accounts; it is not a deduplicated order count.'}
          </p>
          {/* Monthly plan pacing strip — single source of truth: finance_plans for the current month */}
          {allAccounts && plan && Number(plan.ads_budget) > 0 && (() => {
            const now = new Date()
            const curMonth = now.toISOString().slice(0, 7)
            const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate()
            const dayOfMonth = now.getDate()
            const mtdSpend = (data.daily || []).filter(d => d.date.startsWith(curMonth)).reduce((s, d) => s + d.spend, 0)
            const mtdTrueRev = (data.daily || []).filter(d => d.date.startsWith(curMonth)).reduce((s, d) => s + d.trueRevenue, 0)
            const budget = Number(plan.ads_budget)
            const expected = Number(plan.expected_revenue) || 0
            const pacedBudgetToDate = (budget / daysInMonth) * dayOfMonth
            const pacePct = pacedBudgetToDate > 0 ? (mtdSpend / pacedBudgetToDate) * 100 : 0
            const paceTone = pacePct > 115 ? 'text-rose-300' : pacePct < 85 ? 'text-amber-300' : 'text-emerald-300'
            const revPacedToDate = expected > 0 ? (expected / daysInMonth) * dayOfMonth : 0
            const revPacePct = revPacedToDate > 0 ? (mtdTrueRev / revPacedToDate) * 100 : 0
            const revTone = revPacePct >= 100 ? 'text-emerald-300' : revPacePct >= 80 ? 'text-amber-300' : 'text-rose-300'
            return (
              <div className="grid grid-cols-2 md:grid-cols-4 gap-2 text-[11px] bg-indigo-950/30 border border-indigo-800/50 rounded-xl p-2">
                <div><span className="text-indigo-300/70 uppercase text-[10px] mr-1">Ads budget (plan)</span><span className="text-white font-semibold">{fmtK(budget)}</span></div>
                <div><span className="text-indigo-300/70 uppercase text-[10px] mr-1">MTD spend</span><span className="text-white font-semibold">{fmtK(mtdSpend)}</span><span className="text-[10px] text-gray-500 ml-1">/{fmtK(pacedBudgetToDate)} paced</span></div>
                <div><span className="text-indigo-300/70 uppercase text-[10px] mr-1">Ads pace</span><span className={`font-semibold ${paceTone}`}>{pacePct.toFixed(0)}%</span></div>
                <div><span className="text-indigo-300/70 uppercase text-[10px] mr-1">Revenue pace</span><span className={`font-semibold ${revTone}`}>{expected > 0 ? `${revPacePct.toFixed(0)}%` : '—'}</span><span className="text-[10px] text-gray-500 ml-1">{expected > 0 ? `${fmtK(mtdTrueRev)}/${fmtK(expected)}` : 'no plan revenue'}</span></div>
              </div>
            )
          })()}
          {plan && !Number(plan.ads_budget) && (
            <div className="text-[11px] text-amber-300 bg-amber-900/20 border border-amber-800/40 rounded-xl p-2">No monthly ads_budget saved yet. Set one in the Allocator card or accept an auto-suggestion to unlock pacing.</div>
          )}

          {/* Top KPIs */}
          <div className="grid grid-cols-2 md:grid-cols-6 gap-2">
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3"><div className="text-[10px] text-gray-500 uppercase">Spend</div><div className="text-white font-bold">{fmtK(data.totals.spend)}</div></div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3">
              <div className="text-[10px] text-gray-500 uppercase">Store revenue (recorded)</div>
              <div className="text-emerald-300 font-bold">{fmtK(data.totals.trueRevenue)}</div>
              <div className="text-[10px] text-gray-500">Meta-attributed: {fmtK(data.totals.purchaseValue)}</div>
            </div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3"><div className="text-[10px] text-gray-500 uppercase">Store orders (recorded)</div><div className="text-white font-bold">{data.totals.trueOrders}<span className="text-[10px] text-gray-500 ml-1">· Meta-attributed {data.totals.purchases}</span></div></div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3">
              <div className="text-[10px] text-gray-500 uppercase">{allAccounts ? 'Blended revenue / spend' : 'Store revenue / selected spend'}</div>
              <div className={`font-bold ${data.totals.blendedRoas >= 3 ? 'text-emerald-300' : data.totals.blendedRoas >= 2 ? 'text-amber-300' : 'text-rose-300'}`}>{data.totals.blendedRoas.toFixed(2)}x</div>
              <div className="text-[10px] text-gray-500">Meta ROAS: {data.totals.roas.toFixed(2)}x</div>
            </div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3">
              <div className="text-[10px] text-gray-500 uppercase">Spend / store order</div>
              <div className="text-white font-bold">{data.totals.trueOrders > 0 ? `₹${Math.round(data.totals.blendedCac).toLocaleString('en-IN')}` : '—'}</div>
              <div className="text-[10px] text-gray-500">Meta cost / purchase: {data.totals.purchases > 0 ? `₹${Math.round(data.totals.cac).toLocaleString('en-IN')}` : '—'}</div>
            </div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3">
              <div className="text-[10px] text-gray-500 uppercase">Store − Meta revenue</div>
              <div className="text-amber-300 font-bold">{fmtK(data.totals.attributionGap)}</div>
              <div className="text-[10px] text-gray-500">Not a tracking-loss estimate</div>
            </div>
          </div>

          {/* Revenue split */}
          <div className="grid grid-cols-3 gap-2 text-[11px]">
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-2"><span className="text-gray-500">Shopify</span> <span className="text-white font-semibold ml-1">{fmtK(data.totals.shopifyRevenue)}</span></div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-2"><span className="text-gray-500">Amazon</span> <span className="text-white font-semibold ml-1">{fmtK(data.totals.amazonRevenue)}</span></div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-2"><span className="text-gray-500">Other</span> <span className="text-white font-semibold ml-1">{fmtK(data.totals.otherRevenue)}</span></div>
          </div>

          {/* Profit strip — same math as Dashboard */}
          {allAccounts && <div className="grid grid-cols-2 md:grid-cols-5 gap-2 text-[11px] bg-emerald-950/30 border border-emerald-800/40 rounded-xl p-2">
            <div><span className="text-emerald-300/70 uppercase text-[10px] mr-1">Revenue</span><span className="text-white font-semibold">{fmtK(data.profit.revenue)}</span></div>
            <div><span className="text-emerald-300/70 uppercase text-[10px] mr-1">Non-ad costs</span><span className="text-white font-semibold">{fmtK(data.profit.nonAdCost)}</span><span className="text-[10px] text-gray-500 ml-1">{(data.profit.nonAdCostRatio * 100).toFixed(1)}%</span></div>
            <div><span className="text-emerald-300/70 uppercase text-[10px] mr-1">Ad spend</span><span className="text-white font-semibold">{fmtK(data.profit.adSpend)}</span></div>
            <div><span className="text-emerald-300/70 uppercase text-[10px] mr-1">Net profit</span><span className={`font-semibold ${data.profit.netProfit >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>{fmtK(data.profit.netProfit)}</span></div>
            <div><span className="text-emerald-300/70 uppercase text-[10px] mr-1">Net margin</span><span className={`font-semibold ${data.profit.netMarginPct >= targetProfitPct ? 'text-emerald-300' : data.profit.netMarginPct >= targetProfitPct * 0.7 ? 'text-amber-300' : 'text-rose-300'}`}>{data.profit.netMarginPct.toFixed(1)}%</span><span className="text-[10px] text-gray-500 ml-1">goal {targetProfitPct}%</span></div>
          </div>}

          {/* Trend sparklines */}
          <div className="grid grid-cols-1 md:grid-cols-3 gap-2">
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3">
              <div className="text-[10px] text-gray-500 uppercase mb-1">Daily Spend</div>
              <Sparkline values={spendSeries} color="#f59e0b" />
              <div className="text-[11px] text-gray-400 mt-1">last 7d: {fmtK(data.trend.last7.spend)} · prev 7d: {fmtK(data.trend.prev7.spend)}</div>
            </div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3">
              <div className="text-[10px] text-gray-500 uppercase mb-1">Daily revenue (store vs Meta)</div>
              <Sparkline values={trueRevSeries} color="#10b981" />
              <Sparkline values={revSeries} color="#64748b" />
              <div className="text-[11px] text-gray-400 mt-1">store 7d: {fmtK(data.trend.last7.trueRevenue)} · Meta 7d: {fmtK(data.trend.last7.revenue)}</div>
            </div>
            <div className="bg-gray-900/50 border border-gray-800 rounded-xl p-3">
              <div className="text-[10px] text-gray-500 uppercase mb-1">Daily revenue / spend (store vs Meta)</div>
              <Sparkline values={blendedRoasSeries} color="#38bdf8" />
              <Sparkline values={roasSeries} color="#64748b" />
              <div className="text-[11px] text-gray-400 mt-1">store 7d: {data.trend.last7.blendedRoas.toFixed(2)}x · Meta 7d: {data.trend.last7.roas.toFixed(2)}x</div>
            </div>
          </div>

          {/* Recommendation */}
          {allAccounts && <div className={`rounded-xl p-4 border ${recBg} flex items-center justify-between gap-4`}>
            <div>
              <div className="text-xs text-gray-400">Auto-suggestion · target {data.target.toFixed(2)}x · driver: <span className="text-white">{data.recommendation.driver} ROAS</span></div>
              <div className="text-[10px] text-gray-500 mt-0.5">Target source: {data.targetSource}</div>
              <div className={`text-sm font-bold ${recColor}`}>
                {data.recommendation.action === 'increase' && `▲ Scale ads_budget +${data.recommendation.delta}%`}
                {data.recommendation.action === 'decrease' && `▼ Cool off ads_budget ${data.recommendation.delta}%`}
                {data.recommendation.action === 'hold' && '= Hold budget'}
                {data.recommendation.action === 'none' && '— No recent spend'}
              </div>
              <div className="text-[11px] text-gray-500 mt-0.5">{data.recommendation.reason}</div>
            </div>
            {data.recommendation.delta !== 0 && (
              <button onClick={applyRecommendation} disabled={applying} className="text-xs bg-emerald-700 hover:bg-emerald-600 disabled:opacity-50 text-white rounded px-3 py-1.5 whitespace-nowrap">
                {applying ? '…' : 'Apply to monthly plan'}
              </button>
            )}
          </div>}
          {applyMsg && <div className="text-xs text-gray-300">{applyMsg}</div>}

          {/* Daily table */}
          <div className="bg-gray-900/50 border border-gray-800 rounded-xl overflow-x-auto">
            <table className="w-full text-[11px]">
              <thead className="text-gray-500 bg-gray-800/60">
                <tr>
                  <th className="text-left px-2 py-1.5">Date</th>
                  <th className="text-right px-2 py-1.5">Spend</th>
                  <th className="text-right px-2 py-1.5">Store Rev</th>
                  <th className="text-right px-2 py-1.5">Meta Rev</th>
                  <th className="text-right px-2 py-1.5">Orders (store / Meta)</th>
                  <th className="text-right px-2 py-1.5">Store Rev / Spend</th>
                  <th className="text-right px-2 py-1.5">Meta ROAS</th>
                  <th className="text-right px-2 py-1.5">Store − Meta</th>
                  <th className="text-right px-2 py-1.5">CTR</th>
                  <th className="text-right px-2 py-1.5">CPC</th>
                </tr>
              </thead>
              <tbody>
                {data.daily.slice().reverse().map(d => (
                  <tr key={d.date} className="border-t border-gray-800 text-gray-300">
                    <td className="px-2 py-1 font-mono">{d.date}</td>
                    <td className="px-2 py-1 text-right">{fmtK(d.spend)}</td>
                    <td className={`px-2 py-1 text-right font-semibold ${d.trueRevenue > 0 ? 'text-emerald-300' : 'text-gray-600'}`} title={`Shopify ${fmtK(d.shopifyRevenue)} · Amazon ${fmtK(d.amazonRevenue)} · Other ${fmtK(d.otherRevenue)}`}>{d.trueRevenue > 0 ? fmtK(d.trueRevenue) : '—'}</td>
                    <td className={`px-2 py-1 text-right ${d.purchaseValue > 0 ? 'text-gray-400' : 'text-gray-600'}`}>{d.purchaseValue > 0 ? fmtK(d.purchaseValue) : '—'}</td>
                    <td className="px-2 py-1 text-right">{d.trueOrders || '—'}<span className="text-gray-600 ml-1">/{d.purchases || 0}</span></td>
                    <td className={`px-2 py-1 text-right font-semibold ${d.blendedRoas >= 3 ? 'text-emerald-300' : d.blendedRoas >= 2 ? 'text-amber-300' : d.blendedRoas > 0 ? 'text-rose-300' : 'text-gray-600'}`}>{d.blendedRoas > 0 ? `${d.blendedRoas.toFixed(2)}x` : '—'}</td>
                    <td className={`px-2 py-1 text-right ${d.roas > 0 ? 'text-gray-400' : 'text-gray-600'}`}>{d.roas > 0 ? `${d.roas.toFixed(2)}x` : '—'}</td>
                    <td className={`px-2 py-1 text-right ${d.attributionGap !== 0 ? 'text-amber-300' : 'text-gray-600'}`}>{fmtK(d.attributionGap)}</td>
                    <td className="px-2 py-1 text-right">{d.ctr.toFixed(2)}%</td>
                    <td className="px-2 py-1 text-right">{d.cpc > 0 ? `₹${d.cpc.toFixed(1)}` : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-[10px] text-gray-500">Store revenue = <code>{data.orderSource}</code> (Shopify + Amazon + other, excluding cancelled records; not bank settlements). Orders count qualifying records. Meta revenue uses one Purchase action family per source row, preferring website Purchase; overlapping aliases are not added. The store/Meta difference can reflect attribution windows, organic sales, refunds, sync delays or duplicate events; it does not measure missed tracking. Budget suggestions use blended results across all configured accounts when store revenue is available, otherwise Meta attribution.</p>
        </div>
      )}
    </section>
  )
}
