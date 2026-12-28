'use client'

import { useEffect, useMemo, useState } from 'react'
import { AGE_BUCKETS, DEFAULT_STOCK_RULES, READY_MADE, bestGroup, kindReport, type AgeTier, type KindRow, type KindVerdict, type DiscountUsage, type ItemInsight, type PairRule, type StockRules, type StockStatus, type TransferSuggestion } from '@/lib/stock-insights'

type Report = {
  rules: StockRules
  items: ItemInsight[]
  transfers: TransferSuggestion[]
  together: { baskets: number; categories: PairRule[]; products: PairRule[] }
  discountUsage: DiscountUsage
  suggestionStats: Record<string, { shown: number; added: number; label: string }>
  summary: string
  ordersAnalysed: number
  generatedAt: string
}
type View = 'overview' | 'selling' | 'types' | 'reorder' | 'ageing' | 'move' | 'together' | 'discounts' | 'fix' | 'summary'
type Draft = { receivedAt?: string; unitCost?: string; reorderPoint?: string }

const money = (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const button = 'min-h-11 rounded-lg border border-gray-700 px-3 text-sm font-bold text-gray-100 hover:border-lime-500 disabled:opacity-50'
const primary = 'min-h-11 rounded-lg bg-lime-300 px-4 text-sm font-black text-black disabled:opacity-50'
const field = 'min-h-11 rounded-lg border border-gray-800 bg-black px-3 text-sm text-white'
const chip = (active: boolean) => `min-h-11 rounded-full border px-4 text-sm font-bold ${active ? 'border-lime-400 bg-lime-300/10 text-lime-300' : 'border-gray-800 text-gray-300 hover:border-gray-600'}`
const qty = (value: number, unit: 'm' | 'pcs') => unit === 'm' ? `${Math.round(value * 10) / 10} m` : `${value} pc${value === 1 ? '' : 's'}`
const title = (item: Pick<ItemInsight, 'name' | 'groupName' | 'colourName'>) => item.colourName && !item.name.includes(item.colourName) ? `${item.groupName} · ${item.colourName}` : item.name
const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Asia/Kolkata' }) : 'never'
const dateInput = (iso: string) => new Date(Date.parse(iso) + 5.5 * 3_600_000).toISOString().slice(0, 10)
const STATUS: Record<StockStatus, { label: string; tone: string }> = {
  fast: { label: 'Best seller', tone: 'bg-lime-900 text-lime-100' },
  healthy: { label: 'Selling', tone: 'bg-emerald-950 text-emerald-100' },
  new: { label: 'New in', tone: 'bg-sky-950 text-sky-100' },
  slow: { label: 'Slow', tone: 'bg-amber-950 text-amber-100' },
  dead: { label: 'Not selling', tone: 'bg-red-950 text-red-100' },
  out: { label: 'Sold out', tone: 'bg-gray-800 text-gray-200' },
}
const VIEWS: [View, string][] = [['overview', 'Overview'], ['selling', 'Selling well'], ['types', 'By product type'], ['reorder', 'Order now'], ['ageing', 'Old & not selling'], ['move', 'Move FC ↔ BR'], ['together', 'Bought together'], ['discounts', 'Old-stock discounts'], ['fix', 'Fix stock data'], ['summary', 'Weekly summary']]

const VERDICT: Record<KindVerdict, { label: string; tone: string; bar: string }> = {
  fast: { label: 'Selling fast', tone: 'bg-lime-900 text-lime-100', bar: 'bg-lime-400' },
  steady: { label: 'Selling steadily', tone: 'bg-emerald-950 text-emerald-100', bar: 'bg-emerald-400' },
  slow: { label: 'Slow', tone: 'bg-amber-950 text-amber-100', bar: 'bg-amber-400' },
  stuck: { label: 'Not selling', tone: 'bg-red-950 text-red-100', bar: 'bg-red-400' },
  new: { label: 'New, not sold yet', tone: 'bg-sky-950 text-sky-100', bar: 'bg-sky-400' },
}

function KindLine({ row, open, onClick, big }: { row: KindRow; open?: boolean; onClick: () => void; big?: boolean }) {
  const percent = Math.round(row.sellThrough * 100)
  return <button type="button" aria-expanded={open} onClick={onClick} className={`block w-full rounded-xl border p-3 text-left ${open ? 'border-lime-700 bg-lime-950/10' : 'border-gray-800 bg-[#111] hover:border-gray-600'}`}>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className={big ? 'text-base font-black' : 'text-sm font-bold'}>{row.label} <span className="text-xs font-normal text-gray-400">· {row.items} item{row.items === 1 ? '' : 's'}</span></p>
      <span className={`rounded-full px-3 py-1 text-xs font-bold ${VERDICT[row.verdict].tone}`}>{VERDICT[row.verdict].label}</span>
    </div>
    <div className="mt-2 flex items-center gap-2"><div className="h-2 flex-1 rounded-full bg-gray-900"><div className={`h-2 rounded-full ${VERDICT[row.verdict].bar}`} style={{ width: `${Math.max(row.sold90 > 0 ? 2 : 0, percent)}%` }} /></div><span className="w-24 text-right text-xs font-bold text-gray-200">{percent}% sold</span></div>
    <p className="mt-1 text-xs text-gray-300">Sold {qty(row.sold90, row.unit)} in 90 days ({qty(row.sold30, row.unit)} in 30){row.soldValue90 > 0 ? ` · ${money(row.soldValue90)}` : ''}</p>
    <p className="text-xs text-gray-400">In stock: {qty(row.onHand, row.unit)} across {row.inStock} item{row.inStock === 1 ? '' : 's'}{row.stockAtCost > 0 ? ` · ${money(row.stockAtCost)} at cost` : ''}{row.fast > 0 ? ` · ${row.fast} best seller${row.fast === 1 ? '' : 's'}` : ''}{row.dead > 0 ? <span className="text-red-300"> · {row.dead} not selling</span> : null}</p>
  </button>
}

function Badge({ status }: { status: StockStatus }) {
  return <span className={`rounded-full px-3 py-1 text-xs font-bold ${STATUS[status].tone}`}>{STATUS[status].label}</span>
}

function TierEditor({ tiers, onChange, label }: { tiers: AgeTier[]; onChange: (tiers: AgeTier[]) => void; label: string }) {
  return <div className="space-y-2">
    {tiers.map((tier, index) => <div key={index} className="flex flex-wrap items-center gap-2 text-sm">
      <span className="text-gray-400">From</span>
      <input aria-label={`${label} step ${index + 1} days`} type="number" min={1} className={`${field} w-24`} value={tier.minDays} onChange={event => onChange(tiers.map((entry, at) => at === index ? { ...entry, minDays: Number(event.target.value) } : entry))} />
      <span className="text-gray-400">days old → staff may give up to</span>
      <input aria-label={`${label} step ${index + 1} percent`} type="number" min={0} max={90} className={`${field} w-20`} value={tier.maxPercent} onChange={event => onChange(tiers.map((entry, at) => at === index ? { ...entry, maxPercent: Number(event.target.value) } : entry))} />
      <span className="text-gray-400">% off</span>
      <button type="button" className="min-h-11 px-2 text-sm text-red-300" onClick={() => onChange(tiers.filter((_, at) => at !== index))}>Remove</button>
    </div>)}
    <button type="button" className={button} onClick={() => onChange([...tiers, { minDays: (tiers.at(-1)?.minDays || 60) + 90, maxPercent: Math.min(90, (tiers.at(-1)?.maxPercent || 0) + 10) }])}>+ Add age step</button>
  </div>
}

export default function StockInsights({ storeId }: { storeId: 'fc' | 'br' }) {
  const [scope, setScope] = useState<'fc' | 'br' | 'all'>(storeId)
  const [view, setView] = useState<View>('overview')
  const [report, setReport] = useState<Report | null>(null)
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [reload, setReload] = useState(0)
  const [ageFilter, setAgeFilter] = useState<string>('90+')
  const [typeBy, setTypeBy] = useState<'style' | 'craft'>('style')
  const [openFamily, setOpenFamily] = useState('')
  const [openGroup, setOpenGroup] = useState('')
  const [sellFilter, setSellFilter] = useState<'fast' | 'healthy' | 'out' | 'new' | 'all'>('fast')
  const [fixFilter, setFixFilter] = useState<'cost' | 'date' | 'reorder' | 'all'>('cost')
  const [search, setSearch] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Draft>>({})
  const [bulkDate, setBulkDate] = useState('')
  const [rules, setRules] = useState<StockRules>(DEFAULT_STOCK_RULES)
  const [newCategory, setNewCategory] = useState('')
  const [message, setMessage] = useState('')
  const [saving, setSaving] = useState(false)
  const [limit, setLimit] = useState(40)

  useEffect(() => { setScope(storeId) }, [storeId])
  useEffect(() => {
    const controller = new AbortController()
    setLoading(true); setError('')
    fetch(`/api/fc/stock-insights?storeId=${scope}`, { credentials: 'include', cache: 'no-store', signal: controller.signal })
      .then(async response => { const result = await response.json(); if (!response.ok) throw new Error(result.error || 'Could not load stock insights'); return result as Report })
      .then(result => { setReport(result); setRules(result.rules) })
      .catch(failure => { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load stock insights') })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [scope, reload])
  useEffect(() => { setLimit(40) }, [view, ageFilter, sellFilter, fixFilter, search, scope])

  const items = useMemo(() => report?.items || [], [report])
  const term = search.trim().toLowerCase()
  const matches = (item: ItemInsight) => !term || [item.name, item.groupName, item.colourName, item.vendorName, item.invoiceCode, item.itemType].some(value => value.toLowerCase().includes(term))
  const inStock = items.filter(item => item.onHand > 0)
  const atCost = (list: ItemInsight[]) => list.reduce((sum, item) => sum + (item.tiedValue || 0), 0)
  const old = inStock.filter(item => item.ageDays > 90)
  const dead = inStock.filter(item => item.status === 'dead')
  const sellers = items.filter(item => item.sold90 > 0)
  const fast = inStock.filter(item => item.status === 'fast')
  const soldOut = items.filter(item => item.status === 'out' && item.sold90 > 0)
  const healthy = inStock.filter(item => item.status === 'healthy')
  const fresh = inStock.filter(item => item.status === 'new')
  const atPrice = (list: ItemInsight[]) => list.reduce((sum, item) => sum + item.sold90 * (item.unitPrice || 0), 0)
  const reorder = items.filter(item => item.reorderQty > 0).sort((a, b) => (a.daysCover ?? -1) - (b.daysCover ?? -1))
  const kinds = useMemo(() => kindReport(items, typeBy), [items, typeBy])
  const missingCost = inStock.filter(item => item.unitCost === null)
  const unconfirmed = inStock.filter(item => item.receivedSource === 'added')
  const showStore = scope === 'all'
  const storeTag = (item: { storeId: string }) => showStore ? <span className="ml-2 rounded bg-gray-800 px-1.5 py-0.5 text-[10px] font-black text-gray-300">{item.storeId.toUpperCase()}</span> : null

  async function saveFixes() {
    const updates = Object.entries(drafts).map(([id, draft]) => {
      const update: Record<string, unknown> = { id }
      if (draft.receivedAt !== undefined) update.receivedAt = draft.receivedAt || null
      if (draft.unitCost !== undefined) update.unitCost = draft.unitCost.trim() === '' ? null : Number(draft.unitCost)
      if (draft.reorderPoint !== undefined) update.reorderPoint = draft.reorderPoint.trim() === '' ? null : Number(draft.reorderPoint)
      return update
    })
    if (updates.some(update => [update.unitCost, update.reorderPoint].some(value => value !== undefined && value !== null && !(Number(value) >= 0)))) { setMessage('Costs and reorder levels must be numbers (0 or more).'); return }
    setSaving(true); setMessage('')
    try {
      let saved = 0
      const failed = new Set<string>()
      for (let start = 0; start < updates.length; start += 200) {
        const response = await fetch('/api/fc/stock-insights', { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ updates: updates.slice(start, start + 200) }) })
        const result = await response.json()
        if (!response.ok && !Array.isArray(result.failed)) throw new Error(result.error || 'Could not save stock data')
        saved += result.saved || 0
        for (const id of result.failed || []) failed.add(id)
      }
      setDrafts(previous => Object.fromEntries(Object.entries(previous).filter(([id]) => failed.has(id))))
      setMessage(failed.size ? `Saved ${saved}. ${failed.size} item(s) changed while saving — they are still listed; tap Save again.` : `Saved ${saved} item(s).`)
      setReload(value => value + 1)
    } catch (failure) { setMessage(failure instanceof Error ? failure.message : 'Could not save stock data') } finally { setSaving(false) }
  }

  async function saveRules() {
    setSaving(true); setMessage('')
    try {
      const response = await fetch('/api/fc/stock-insights', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ rules }) })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not save rules')
      setRules(result.rules); setMessage('Rules saved. Checkout will use them on the next bill.'); setReload(value => value + 1)
    } catch (failure) { setMessage(failure instanceof Error ? failure.message : 'Could not save rules') } finally { setSaving(false) }
  }

  const draftCount = Object.keys(drafts).length
  const fixList = (fixFilter === 'cost' ? missingCost : fixFilter === 'date' ? unconfirmed : fixFilter === 'reorder' ? inStock.filter(item => item.reorderPoint === null) : inStock).filter(matches)
  const ageList = inStock.filter(item => ageFilter === 'dead' ? item.status === 'dead' : ageFilter === 'slow' ? item.status === 'slow' : ageFilter === '90+' ? item.ageDays > 90 : item.bucket === ageFilter).filter(matches).sort((a, b) => b.ageDays - a.ageDays)
  const categories = Array.from(new Set(items.map(item => item.itemType))).sort()
  const vendors = Array.from(reorder.reduce((map, item) => map.set(item.vendorName || 'No vendor', [...(map.get(item.vendorName || 'No vendor') || []), item]), new Map<string, ItemInsight[]>()))

  return <section aria-label="Stock insights" className="space-y-4 rounded-xl border border-gray-800 bg-[#0d0d0d] p-3 text-white sm:p-4">
    <header className="flex flex-wrap items-center justify-between gap-2">
      <div><h3 className="text-lg font-black">Stock insights</h3><p className="text-xs text-gray-400">{report ? `${report.ordersAnalysed} bills analysed · updated ${new Date(report.generatedAt).toLocaleTimeString('en-IN', { timeZone: 'Asia/Kolkata', hour: 'numeric', minute: '2-digit' })}` : 'What to order, what is old, and what sells together'}</p></div>
      <div className="flex flex-wrap gap-2">
        <div role="group" aria-label="Store" className="flex gap-1">{(['fc', 'br', 'all'] as const).map(value => <button key={value} type="button" aria-pressed={scope === value} className={chip(scope === value)} onClick={() => setScope(value)}>{value === 'all' ? 'Both stores' : value.toUpperCase()}</button>)}</div>
        <button type="button" className={button} disabled={loading} onClick={() => setReload(value => value + 1)}>{loading ? 'Loading…' : 'Refresh'}</button>
      </div>
    </header>
    <nav aria-label="Stock insight sections" className="flex gap-2 overflow-x-auto pb-1">{VIEWS.map(([id, label]) => <button key={id} type="button" aria-current={view === id ? 'page' : undefined} className={`${chip(view === id)} shrink-0`} onClick={() => { setView(id); setMessage('') }}>{label}</button>)}</nav>
    {error && <p role="alert" className="text-sm text-red-200">{error}</p>}
    {message && <p role="status" className="rounded-lg bg-black/60 p-3 text-sm text-lime-200">{message}</p>}
    {!report && loading && <p className="text-sm text-gray-400">Working out stock insights…</p>}

    {report && view === 'overview' && <div className="space-y-4">
      <dl className="grid grid-cols-2 gap-2 lg:grid-cols-3">
        {([
          ['Stock at cost', money(atCost(inStock)), `${inStock.length} items in stock${missingCost.length ? ` · ${missingCost.length} without cost` : ''}`, 'text-white', 'fix'],
          ['Older than 90 days', money(atCost(old)), `${old.length} items`, 'text-amber-300', 'ageing'],
          ['Not selling', money(atCost(dead)), `${dead.length} items · no sale in ${report.rules.deadDays}+ days`, 'text-red-300', 'ageing'],
          ['Order now', String(reorder.length), 'items running low', 'text-lime-300', 'reorder'],
          ['Best sellers', String(fast.length), `top sellers in stock · ${soldOut.length} sellers sold out`, 'text-lime-300', 'selling'],
          ['Selling steadily', String(healthy.length), `${money(atPrice(sellers))} sold in 90 days`, 'text-emerald-300', 'selling'],
        ] as const).map(([label, value, note, tone, target]) => <button key={label} type="button" onClick={() => { setView(target); if (target === 'selling') setSellFilter(label === 'Best sellers' ? 'fast' : 'healthy'); if (target === 'ageing') setAgeFilter(label === 'Not selling' ? 'dead' : '90+') }} className="rounded-xl border border-gray-800 bg-[#111] p-3 text-left hover:border-gray-600">
          <dt className="text-xs font-bold uppercase tracking-wide text-gray-400">{label}</dt>
          <dd className={`mt-1 text-2xl font-black ${tone}`}>{value}</dd>
          <dd className="text-xs text-gray-400">{note}</dd>
        </button>)}
      </dl>
      <div className="rounded-xl border border-gray-800 bg-[#111] p-3">
        <h4 className="mb-2 text-sm font-black">How old is the stock?</h4>
        {AGE_BUCKETS.map(bucket => { const list = inStock.filter(item => item.bucket === bucket); const width = inStock.length ? Math.max(2, list.length / inStock.length * 100) : 0
          return <button key={bucket} type="button" className="mb-2 block w-full text-left" onClick={() => { setAgeFilter(bucket); setView('ageing') }}>
            <div className="flex justify-between text-xs text-gray-300"><span>{bucket}</span><span>{list.length} items · {money(atCost(list))}</span></div>
            <div className="mt-1 h-2 rounded-full bg-gray-900"><div className={`h-2 rounded-full ${bucket.startsWith('180') ? 'bg-red-400' : bucket.startsWith('91') ? 'bg-amber-400' : 'bg-lime-400'}`} style={{ width: `${width}%` }} /></div>
          </button> })}
      </div>
      {kinds.some(kind => kind.sold90 > 0) && <div className="rounded-xl border border-gray-800 bg-[#111] p-3">
        <div className="mb-2 flex items-center justify-between gap-2"><h4 className="text-sm font-black">What kind of product is selling?</h4><button type="button" className="min-h-11 text-sm font-bold text-lime-300" onClick={() => setView('types')}>See all types →</button></div>
        {kinds.filter(kind => kind.sold90 > 0).slice(0, 4).map(kind => <button key={kind.key} type="button" className="mb-2 block w-full text-left" onClick={() => { setOpenFamily(kind.key); setOpenGroup(''); setView('types') }}>
          <div className="flex justify-between gap-2 text-xs text-gray-300"><span>{kind.label}{bestGroup(kind) ? <span className="text-gray-500"> · best: {bestGroup(kind)!.label}</span> : null}</span><span>{Math.round(kind.sellThrough * 100)}% sold · {money(kind.soldValue90)}</span></div>
          <div className="mt-1 h-2 rounded-full bg-gray-900"><div className={`h-2 rounded-full ${VERDICT[kind.verdict].bar}`} style={{ width: `${Math.max(2, kind.sellThrough * 100)}%` }} /></div>
        </button>)}
      </div>}
      {(missingCost.length > 0 || unconfirmed.length > 0) && <button type="button" onClick={() => setView('fix')} className="w-full rounded-xl border border-amber-800 bg-amber-950/30 p-3 text-left text-sm text-amber-100">
        ⚠️ {missingCost.length} in-stock items have no cost price and {unconfirmed.length} use the date they were typed in, not the date received. Fix these so ages, values and old-stock discounts are accurate →
      </button>}
      <details className="text-xs text-gray-400"><summary className="min-h-11 cursor-pointer py-3 font-bold text-gray-300">How these numbers work</summary>
        <p>Age counts from the received date you set, otherwise the vendor invoice date, otherwise the day the item was added. Sales come from saved FC/BR bills (cancelled bills ignored). “Not selling” means no sale in {report.rules.deadDays} days; “Slow” means none in {Math.ceil(report.rules.deadDays / 2)} days. Order now suggests enough for {report.rules.coverWeeks} weeks plus a {report.rules.leadDays}-day delivery time, only for items that sell repeatedly or have a reorder level.</p>
      </details>
    </div>}

    {report && view === 'selling' && (() => {
      const list = (sellFilter === 'fast' ? fast : sellFilter === 'healthy' ? healthy : sellFilter === 'out' ? soldOut : sellFilter === 'new' ? fresh : sellers).filter(matches)
        .sort((a, b) => b.perDay - a.perDay || b.sold90 - a.sold90)
      return <div className="space-y-3">
        <p className="text-sm text-gray-300">What customers are buying. Best sellers are the top 20% by how fast they sell; “Selling steadily” sold in the last {Math.ceil(report.rules.deadDays / 2)} days. Keep these in stock.</p>
        <div role="group" aria-label="Selling filter" className="flex flex-wrap gap-2">
          {([['fast', 'Best sellers', fast.length], ['healthy', 'Selling steadily', healthy.length], ['out', 'Sold out, was selling', soldOut.length], ['new', `New, no sale yet (under ${Math.ceil(report.rules.deadDays / 2)} days)`, fresh.length], ['all', 'Everything sold in 90 days', sellers.length]] as const).map(([value, label, count]) => <button key={value} type="button" className={chip(sellFilter === value)} onClick={() => setSellFilter(value)}>{label} <span className="text-gray-500">{count}</span></button>)}
        </div>
        <input className={`${field} w-full`} aria-label="Find selling stock" value={search} onChange={event => setSearch(event.target.value)} placeholder="Find item, vendor or type" />
        {!list.length && <p className="text-sm text-gray-400">{sellFilter === 'fast' ? 'Not enough different items are selling yet to pick best sellers.' : 'Nothing here yet.'}</p>}
        {list.length > 0 && <p className="text-sm text-gray-300">{list.length} items · about {money(atPrice(list))} sold in 90 days</p>}
        {list.slice(0, limit).map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-800 bg-[#111] p-3 text-sm">
          <div className="min-w-0"><p className="font-semibold">{title(item)}{storeTag(item)}</p>
            <p className="text-xs text-gray-400">{item.itemType} · sold {qty(item.sold30, item.unit)} in 30 days · {qty(item.sold90, item.unit)} in 90 days · last sold {day(item.lastSoldAt)}</p>
            <p className="text-xs text-gray-300">{qty(item.onHand, item.unit)} left · {item.onHand <= 0 || item.daysCover === null ? <span className="text-red-300">sold out</span> : `about ${Math.floor(item.daysCover)} days of stock`}{item.reorderQty > 0 && <span className="text-lime-300"> · order {qty(item.reorderQty, item.unit)}</span>}</p>
          </div><Badge status={item.status} />
        </div>)}
        {list.length > limit && <button type="button" className={button} onClick={() => setLimit(value => value + 40)}>Show more</button>}
      </div>
    })()}

    {report && view === 'types' && <div className="space-y-3">
      <p className="text-sm text-gray-300"><strong>% sold</strong> = of everything you had in the last 90 days (what sold + what is left), how much sold. Tap a type to see what inside it is selling, then tap again to see the items.</p>
      <div role="group" aria-label="Break ready-mades down by" className="flex flex-wrap items-center gap-2 text-sm text-gray-300">Break ready-mades down by
        <button type="button" aria-pressed={typeBy === 'style'} className={chip(typeBy === 'style')} onClick={() => { setTypeBy('style'); setOpenGroup('') }}>Cut (halter, racerback…)</button>
        <button type="button" aria-pressed={typeBy === 'craft'} className={chip(typeBy === 'craft')} onClick={() => { setTypeBy('craft'); setOpenGroup('') }}>Print & fabric (Ajrakh, silk…)</button>
      </div>
      {!kinds.length && <p className="text-sm text-gray-400">No stock yet.</p>}
      {kinds.map(kind => <div key={kind.key} className="space-y-2">
        <KindLine big row={kind} open={openFamily === kind.key} onClick={() => { setOpenFamily(openFamily === kind.key ? '' : kind.key); setOpenGroup('') }} />
        {openFamily === kind.key && <div className="space-y-2 border-l-2 border-gray-800 pl-3">
          <p className="text-xs text-gray-400">{kind.label === READY_MADE && typeBy === 'style' ? 'By cut' : 'By print / fabric (from the item name)'} — best sellers first</p>
          {kind.groups.map(group => <div key={group.key} className="space-y-2">
            <KindLine row={group} open={openGroup === group.key} onClick={() => setOpenGroup(openGroup === group.key ? '' : group.key)} />
            {openGroup === group.key && <div className="space-y-1 pl-3">
              {items.filter(item => item.family === kind.label && item[kind.label === READY_MADE ? typeBy : 'style'] === group.label).sort((a, b) => b.sold90 - a.sold90 || b.onHand - a.onHand).map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-black/40 p-2 text-xs">
                <div className="min-w-0"><p className="font-semibold text-sm">{title(item)}{storeTag(item)}</p><p className="text-gray-400">Sold {qty(item.sold90, item.unit)} in 90 days · {qty(item.onHand, item.unit)} left · {item.ageDays} days old{item.itemType.toLowerCase() !== kind.label.toLowerCase() && kind.label === READY_MADE ? ` · saved as “${item.itemType}”` : ''}</p></div>
                <Badge status={item.status} />
              </div>)}
            </div>}
          </div>)}
        </div>}
      </div>)}
      <details className="text-xs text-gray-400"><summary className="min-h-11 cursor-pointer py-3 font-bold text-gray-300">How items are sorted into types</summary>
        <p>The type comes from the item type saved in stock. Halters, racerbacks, shirts, kurtis and other stitched pieces saved as “Other”, “Outfit”, “Top” or “Dress” are grouped together as Ready-made. The cut and the print/fabric are read from the item name, so naming items clearly (e.g. “Ajrakh Racerback Dress”) keeps this accurate. Items whose name has no print or fabric show as “Not in name”.</p>
      </details>
    </div>}

    {report && view === 'reorder' && <div className="space-y-3">
      <p className="text-sm text-gray-300">Items that keep selling and will run out within about {report.rules.leadDays + report.rules.safetyWeeks * 7} days. The quantity covers {report.rules.coverWeeks} weeks of sales.</p>
      {!reorder.length && <p className="text-sm text-gray-400">Nothing needs ordering right now.</p>}
      {vendors.map(([vendor, list]) => <article key={vendor} className="space-y-2 rounded-xl border border-gray-800 bg-[#111] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2"><h4 className="font-black">{vendor} <span className="font-normal text-gray-400">· {list.length} items</span></h4>
          <button type="button" className={button} onClick={() => { void navigator.clipboard?.writeText(`Order for ${vendor}:\n${list.map(item => `• ${title(item)} — ${qty(item.reorderQty, item.unit)}`).join('\n')}`); setMessage(`Order list for ${vendor} copied.`) }}>Copy order list</button></div>
        {list.map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 border-t border-gray-800 pt-2 text-sm">
          <div className="min-w-0"><p className="font-semibold">{title(item)}{storeTag(item)}</p><p className="text-xs text-gray-400">{item.itemType} · {qty(item.onHand, item.unit)} left · sold {qty(item.sold30, item.unit)} in 30 days · {item.onHand <= 0 || item.daysCover === null ? 'sold out' : `${Math.floor(item.daysCover)} days left`}{item.unitCost !== null ? ` · last cost ${money(item.unitCost)}/${item.unit === 'm' ? 'm' : 'pc'}` : ''}</p></div>
          <span className="rounded-full bg-lime-900 px-3 py-1 text-sm font-black text-lime-100">Order {qty(item.reorderQty, item.unit)}</span>
        </div>)}
      </article>)}
    </div>}

    {report && view === 'ageing' && <div className="space-y-3">
      <div role="group" aria-label="Age filter" className="flex flex-wrap gap-2">
        {[['90+', 'Older than 90 days'], ['dead', 'Not selling'], ['slow', 'Slow'], ...AGE_BUCKETS.map(bucket => [bucket, bucket])].map(([value, label]) => <button key={value} type="button" className={chip(ageFilter === value)} onClick={() => setAgeFilter(value)}>{label}</button>)}
      </div>
      <input className={`${field} w-full`} aria-label="Find stock" value={search} onChange={event => setSearch(event.target.value)} placeholder="Find item, vendor, invoice or type" />
      <p className="text-sm text-gray-300">{ageList.length} items · {money(atCost(ageList))} at cost</p>
      {ageList.slice(0, limit).map(item => <div key={item.id} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-800 bg-[#111] p-3 text-sm">
        <div className="min-w-0"><p className="font-semibold">{title(item)}{storeTag(item)}</p>
          <p className="text-xs text-gray-400">{item.itemType} · {qty(item.onHand, item.unit)} · {item.ageDays} days old · last sold {day(item.lastSoldAt)}{item.tiedValue !== null ? ` · ${money(item.tiedValue)} at cost` : ' · no cost price'}</p>
          {item.maxDiscountPercent > 0 && <p className="text-xs text-lime-300">Staff may give up to {item.maxDiscountPercent}% off</p>}
          {item.discountBlocked === 'no-cost' && <p className="text-xs text-amber-300">Old enough for a discount — add a cost price first</p>}
        </div><Badge status={item.status} />
      </div>)}
      {ageList.length > limit && <button type="button" className={button} onClick={() => setLimit(value => value + 40)}>Show more</button>}
    </div>}

    {report && view === 'move' && <div className="space-y-3">
      <p className="text-sm text-gray-300">The same item sits unsold in one store but sells in the other. Move it with the usual stock transfer.</p>
      {!report.transfers.length && <p className="text-sm text-gray-400">No moves suggested.</p>}
      {report.transfers.map(move => <div key={`${move.fromId}-${move.toId}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-800 bg-[#111] p-3 text-sm">
        <div><p className="font-semibold">{move.name}</p><p className="text-xs text-gray-400">{STATUS[move.fromStatus].label} at {move.from.toUpperCase()} · sells about {move.toPerMonth}/month at {move.to.toUpperCase()}</p></div>
        <span className="rounded-full bg-sky-950 px-3 py-1 text-sm font-black text-sky-100">Move {qty(move.qty, move.unit)} {move.from.toUpperCase()} → {move.to.toUpperCase()}</span>
      </div>)}
    </div>}

    {report && view === 'together' && <div className="space-y-4">
      <p className="text-sm text-gray-300">From {report.together.baskets} customer visits (bills on the same day or linked stitching bills count as one visit). Only pairs seen at least {report.rules.minPairCount} times are shown. Staff see the top suggestions at checkout.</p>
      {[['Types of items', report.together.categories], ['Specific products', report.together.products]].map(([heading, list]) => <div key={heading as string} className="space-y-2">
        <h4 className="text-sm font-black">{heading as string}</h4>
        {!(list as PairRule[]).length && <p className="text-sm text-gray-400">Not enough repeat pairs yet. This fills in as more bills are saved.</p>}
        {(list as PairRule[]).slice(0, 25).map(rule => <div key={`${rule.from}>${rule.to}`} className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-gray-800 bg-[#111] p-3 text-sm">
          <p>Customers buying <strong>{rule.fromLabel}</strong> also bought <strong className="text-lime-300">{rule.toLabel}</strong></p>
          <span className="text-xs text-gray-400">{Math.round(rule.confidence * 100)}% of the time · {rule.count} visits</span>
        </div>)}
      </div>)}
      {Object.keys(report.suggestionStats).length > 0 && <div className="space-y-2"><h4 className="text-sm font-black">Are staff using the suggestions?</h4>
        {Object.entries(report.suggestionStats).sort((a, b) => b[1].shown - a[1].shown).slice(0, 20).map(([key, stat]) => <p key={key} className="text-sm text-gray-300">{stat.label}: shown {stat.shown} times · added to bill {stat.added} times ({stat.shown ? Math.round(stat.added / stat.shown * 100) : 0}%)</p>)}
      </div>}
    </div>}

    {report && view === 'discounts' && <div className="space-y-4">
      <div className="rounded-xl border border-gray-800 bg-[#111] p-3 text-sm text-gray-300">
        <p>When staff add old stock to a bill, checkout shows how much discount is allowed and applies it in one tap. The discount is recorded as <strong>“Old stock”</strong> with the staff name. It never goes below cost + {rules.minMarginPercent}%, and staff limits ({'25% / ₹2,000'}) still apply.</p>
        <p className="mt-2">Used so far: <strong className="text-white">{report.discountUsage.orders} bills · {money(report.discountUsage.amount)}</strong>{report.discountUsage.byPerson.length > 0 && <> — {report.discountUsage.byPerson.map(person => `${person.name} ${person.orders} (${money(person.amount)})`).join(', ')}</>}</p>
        <p className="mt-2">Eligible right now: <strong className="text-white">{inStock.filter(item => item.maxDiscountPercent > 0).length} items</strong>{inStock.filter(item => item.discountBlocked === 'no-cost').length > 0 && <span className="text-amber-300"> · {inStock.filter(item => item.discountBlocked === 'no-cost').length} more once cost prices are added</span>}</p>
      </div>
      <div className="space-y-2"><h4 className="text-sm font-black">All items</h4><TierEditor label="All items" tiers={rules.tiers} onChange={tiers => setRules({ ...rules, tiers })} /></div>
      {Object.entries(rules.categoryTiers).map(([category, tiers]) => <div key={category} className="space-y-2 rounded-xl border border-gray-800 p-3">
        <div className="flex items-center justify-between"><h4 className="text-sm font-black">{category} <span className="font-normal text-gray-400">(instead of the general rule)</span></h4><button type="button" className="min-h-11 text-sm text-red-300" onClick={() => { const next = { ...rules.categoryTiers }; delete next[category]; setRules({ ...rules, categoryTiers: next }) }}>Remove</button></div>
        <TierEditor label={category} tiers={tiers} onChange={next => setRules({ ...rules, categoryTiers: { ...rules.categoryTiers, [category]: next } })} />
      </div>)}
      <div className="flex flex-wrap gap-2"><select aria-label="Category rule" className={field} value={newCategory} onChange={event => setNewCategory(event.target.value)}><option value="">Different rule for a type…</option>{categories.filter(category => !rules.categoryTiers[category]).map(category => <option key={category}>{category}</option>)}</select>
        <button type="button" className={button} disabled={!newCategory} onClick={() => { setRules({ ...rules, categoryTiers: { ...rules.categoryTiers, [newCategory]: rules.tiers } }); setNewCategory('') }}>Add type rule</button></div>
      <h4 className="text-sm font-black">Report settings</h4>
      <div className="grid gap-2 sm:grid-cols-2">
        {([['minMarginPercent', 'Never discount below cost +', '%'], ['deadDays', '“Not selling” after', 'days without a sale'], ['leadDays', 'Vendor delivery time', 'days'], ['safetyWeeks', 'Safety buffer', 'weeks'], ['coverWeeks', 'Order enough for', 'weeks'], ['minPairCount', 'Bought-together needs at least', 'visits']] as const).map(([key, label, unit]) => <label key={key} className="flex flex-wrap items-center gap-2 text-sm text-gray-300">{label}<input type="number" min={0} className={`${field} w-24`} value={rules[key]} onChange={event => setRules({ ...rules, [key]: Number(event.target.value) })} />{unit}</label>)}
      </div>
      <div className="flex gap-2"><button type="button" className={primary} disabled={saving} onClick={() => void saveRules()}>{saving ? 'Saving…' : 'Save rules'}</button><button type="button" className={button} disabled={saving} onClick={() => setRules(report.rules)}>Undo changes</button></div>
    </div>}

    {report && view === 'fix' && <div className="space-y-3">
      <p className="text-sm text-gray-300">Fill these in once so ages, stock value, reorder and old-stock discounts are correct. Type into as many rows as you like, then tap <strong>Save all changes</strong> once.</p>
      <div role="group" aria-label="Missing data" className="flex flex-wrap gap-2">
        {([['cost', 'No cost price', missingCost.length], ['date', 'Received date not confirmed', unconfirmed.length], ['reorder', 'No reorder level', inStock.filter(item => item.reorderPoint === null).length], ['all', 'All in stock', inStock.length]] as const).map(([value, label, count]) => <button key={value} type="button" className={chip(fixFilter === value)} onClick={() => setFixFilter(value)}>{label} <span className="text-gray-500">{count}</span></button>)}
      </div>
      <input className={`${field} w-full`} aria-label="Find stock to fix" value={search} onChange={event => setSearch(event.target.value)} placeholder="Find item, vendor or invoice code (e.g. one delivery)" />
      <div className="flex flex-wrap items-center gap-2 text-sm text-gray-300">Received date for all {fixList.length} shown:
        <input type="date" aria-label="Received date for all shown" className={field} value={bulkDate} max={dateInput(new Date().toISOString())} onChange={event => setBulkDate(event.target.value)} />
        <button type="button" className={button} disabled={!bulkDate || !fixList.length} onClick={() => setDrafts(previous => ({ ...previous, ...Object.fromEntries(fixList.map(item => [item.id, { ...previous[item.id], receivedAt: bulkDate }])) }))}>Fill these rows</button>
      </div>
      <div className="sticky top-0 z-10 flex items-center justify-between gap-2 rounded-xl bg-black/90 p-2">
        <span className="text-sm text-gray-300">{draftCount ? `${draftCount} item(s) changed — not saved yet` : 'No unsaved changes'}</span>
        <div className="flex gap-2">{draftCount > 0 && <button type="button" className={button} disabled={saving} onClick={() => setDrafts({})}>Discard</button>}<button type="button" className={primary} disabled={saving || !draftCount} onClick={() => void saveFixes()}>{saving ? 'Saving…' : `Save all changes${draftCount ? ` (${draftCount})` : ''}`}</button></div>
      </div>
      {fixList.slice(0, limit).map(item => { const draft = drafts[item.id] || {}
        const set = (patch: Draft) => setDrafts(previous => ({ ...previous, [item.id]: { ...previous[item.id], ...patch } }))
        return <div key={item.id} className={`grid gap-2 rounded-xl border p-3 text-sm sm:grid-cols-[1fr_auto_auto_auto] sm:items-end ${drafts[item.id] ? 'border-lime-700 bg-lime-950/10' : 'border-gray-800 bg-[#111]'}`}>
          <div className="min-w-0"><p className="font-semibold">{title(item)}{storeTag(item)}</p><p className="text-xs text-gray-400">{item.itemType} · {qty(item.onHand, item.unit)}{item.vendorName ? ` · ${item.vendorName}` : ''}{item.invoiceCode ? ` · ${item.invoiceCode}` : ''}{item.unitPrice ? ` · sells at ${money(item.unitPrice)}/${item.unit === 'm' ? 'm' : 'pc'}` : ''}</p></div>
          <label className="text-xs text-gray-400">Received on{item.receivedSource !== 'set' && !draft.receivedAt ? <span className="text-amber-300"> ({item.receivedSource === 'invoice' ? 'invoice date' : 'date added'})</span> : null}<input type="date" className={`${field} block w-40`} max={dateInput(new Date().toISOString())} value={draft.receivedAt ?? dateInput(item.receivedAt)} onChange={event => set({ receivedAt: event.target.value })} /></label>
          <label className="text-xs text-gray-400">Cost ₹/{item.unit === 'm' ? 'metre' : 'piece'}<input type="number" min={0} inputMode="decimal" className={`${field} block w-28`} value={draft.unitCost ?? (item.unitCost ?? '')} onChange={event => set({ unitCost: event.target.value })} /></label>
          <label className="text-xs text-gray-400">Reorder when below<input type="number" min={0} inputMode="decimal" className={`${field} block w-24`} value={draft.reorderPoint ?? (item.reorderPoint ?? '')} onChange={event => set({ reorderPoint: event.target.value })} /></label>
        </div> })}
      {fixList.length > limit && <button type="button" className={button} onClick={() => setLimit(value => value + 40)}>Show more</button>}
    </div>}

    {report && view === 'summary' && <div className="space-y-3">
      <p className="text-sm text-gray-300">Copy this every Monday, or send it straight to WhatsApp.</p>
      <pre className="whitespace-pre-wrap rounded-xl border border-gray-800 bg-[#111] p-3 text-sm text-gray-100">{report.summary}</pre>
      <div className="flex flex-wrap gap-2"><button type="button" className={button} onClick={() => { void navigator.clipboard?.writeText(report.summary); setMessage('Summary copied.') }}>Copy</button>
        <a className={`${primary} inline-flex items-center`} href={`https://wa.me/?text=${encodeURIComponent(report.summary)}`} target="_blank" rel="noreferrer">Send on WhatsApp</a></div>
    </div>}
  </section>
}
