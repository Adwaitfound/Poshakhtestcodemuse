'use client'

import React, { useCallback, useEffect, useState } from 'react'
import { ChevronDown } from 'lucide-react'
import type { ScanInsight, ScanItemRef, StockStatus } from '@/lib/stock-insights'
import { useProductCategories } from '@/components/ProductCategorySelect'
import { productCategoryOptions } from '@/lib/product-categories'

const STATUS: Record<StockStatus, { label: string; tone: string }> = {
  fast: { label: 'Best seller', tone: 'bg-lime-300 text-black' },
  healthy: { label: 'Selling steadily', tone: 'bg-emerald-700 text-white' },
  new: { label: 'New · not sold yet', tone: 'bg-sky-800 text-white' },
  slow: { label: 'Slow mover', tone: 'bg-amber-600 text-black' },
  dead: { label: 'Not selling', tone: 'bg-red-700 text-white' },
  out: { label: 'Sold out', tone: 'bg-gray-700 text-white' },
}
const money = (value: number | null | undefined) => value === null || value === undefined ? '—' : `₹${Math.round(value).toLocaleString('en-IN')}`
const qty = (value: number, unit: 'm' | 'pcs') => unit === 'm' ? `${Math.round(value * 10) / 10} m` : `${value} pc${value === 1 ? '' : 's'}`
const day = (iso: string | null) => iso ? new Date(iso).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : 'never'
const sizesText = (sizes?: Record<string, number>) => sizes ? Object.entries(sizes).map(([size, count]) => `${size}×${count}`).join(' ') : ''
const field = 'min-h-11 w-full rounded-lg border border-emerald-700 bg-gray-950 px-3 text-sm text-white'

function ItemRow({ item, showStore }: { item: ScanItemRef; showStore?: boolean }) {
  return <li className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-b border-emerald-950 py-2 text-xs">
    <span className="min-w-0 break-words text-white">{showStore && <strong className="mr-1 text-sky-300">{item.storeId.toUpperCase()}</strong>}{item.name}
      {item.hasSize && <span className="ml-1 rounded bg-lime-300 px-1 text-[10px] font-bold text-black">has your size</span>}</span>
    <span className="text-emerald-200">{money(item.price)} · {qty(item.onHand, item.unit)}{item.sizes ? ` · ${sizesText(item.sizes)}` : ''}</span>
  </li>
}

/** Closed by default so the scan screen stays short; the count tells staff whether it is worth opening. */
function Section({ title, count, tone = 'emerald', children }: { title: string; count?: string; tone?: 'emerald' | 'sky' | 'amber'; children: React.ReactNode }) {
  const tones = { emerald: 'border-emerald-800 text-emerald-100', sky: 'border-sky-800 text-sky-100', amber: 'border-amber-700 text-amber-100' }
  return <details className={`group rounded-xl border bg-gray-950/50 ${tones[tone]}`}>
    <summary className="flex min-h-12 cursor-pointer list-none items-center justify-between gap-3 px-3 text-sm font-bold [&::-webkit-details-marker]:hidden">
      <span>{title}</span>
      <span className="flex items-center gap-2 text-xs font-normal opacity-80">{count}<ChevronDown aria-hidden className="h-4 w-4 transition-transform group-open:rotate-180" /></span>
    </summary>
    <div className="border-t border-inherit px-3 pb-3 pt-1">{children}</div>
  </details>
}

/** Mounted only for administrators so staff scans never load the category list. */
function CategoryField({ current, value, onChange }: { current: string; value: string; onChange: (value: string) => void }) {
  const registry = useProductCategories()
  const choices = productCategoryOptions([current], registry.names).filter(name => name !== 'Fabric')
  const unset = !current || current === 'Other'
  return <label className="text-xs">Category{unset && <span className="ml-1 text-amber-300">(not set)</span>}
    <select aria-label="Category" className={field} value={value || current} onChange={event => onChange(event.target.value === current ? '' : event.target.value)}>
      {!choices.includes(current) && <option value={current}>{current}</option>}
      {choices.map(name => <option key={name} value={name}>{name}</option>)}
    </select>
    {registry.error && <span className="mt-1 block text-red-300">{registry.error}</span>}
  </label>
}

/** Sales, discount and buying guidance for a scanned stock item. Cost figures come from the server only for administrators. */
export default function ScanStockInsight({ productId, storeId, size, staffPreview = false }: { productId: string; storeId?: string; size?: string; staffPreview?: boolean }) {
  const [insight, setInsight] = useState<ScanInsight | null>(null)
  const [state, setState] = useState<'loading' | 'ready' | 'none' | 'error'>('loading')
  const [fix, setFix] = useState({ cost: '', received: '', reorder: '', category: '' })
  const [saving, setSaving] = useState(false)
  const [note, setNote] = useState('')
  const load = useCallback(async (signal?: AbortSignal) => {
    const query = new URLSearchParams({ scan: productId, ...(storeId === 'fc' || storeId === 'br' ? { storeId } : {}), ...(size ? { size } : {}) })
    const response = await fetch(`/api/fc/stock-insights?${query}`, { credentials: 'include', cache: 'no-store', signal })
    if (response.status === 403) { setInsight(null); setState('none'); return }
    if (!response.ok) throw new Error('unavailable')
    const result = await response.json()
    setInsight(result.insight)
    setState(result.insight ? 'ready' : 'none')
  }, [productId, storeId, size])
  useEffect(() => {
    if (!productId) { setState('none'); return }
    const controller = new AbortController()
    setState('loading')
    load(controller.signal).catch(() => { if (!controller.signal.aborted) setState('error') })
    return () => controller.abort()
  }, [productId, load])

  if (state === 'loading') return <p role="status" className="rounded-lg border border-emerald-900 p-3 text-xs text-emerald-300">Checking sales and discount for this item…</p>
  if (state === 'error') return <p className="rounded-lg border border-emerald-900 p-3 text-xs text-amber-200">Sales insight is unavailable right now. Stock and selling price below are unaffected.</p>
  if (state === 'none' || !insight) return null
  const { item, admin } = insight
  const status = STATUS[item.status]

  async function saveFix() {
    if (!admin) return
    const update: Record<string, unknown> = { id: item.id }
    if (fix.cost.trim()) { const cost = Number(fix.cost); if (!Number.isFinite(cost) || cost < 0) { setNote('Enter a valid cost'); return } update.unitCost = cost }
    if (fix.received) update.receivedAt = fix.received
    if (fix.reorder.trim()) { const level = Number(fix.reorder); if (!Number.isFinite(level) || level < 0) { setNote('Enter a valid reorder level'); return } update.reorderPoint = level }
    if (fix.category && fix.category !== admin.itemType) update.itemType = fix.category
    if (Object.keys(update).length === 1) { setNote('Fill at least one field'); return }
    setSaving(true); setNote('')
    try {
      const response = await fetch('/api/fc/stock-insights', { method: 'PATCH', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ updates: [update] }) })
      const result = await response.json()
      if (!response.ok || result.failed?.length) throw new Error(result.error || 'Stock changed while saving. Try again.')
      setFix({ cost: '', received: '', reorder: '', category: '' })
      setNote('Saved.')
      await load()
    } catch (failure) { setNote(failure instanceof Error ? failure.message : 'Could not save') }
    finally { setSaving(false) }
  }

  const showAdmin = admin && !staffPreview
  const pieces = (unit: 'm' | 'pcs') => unit === 'm' ? 'metre' : 'piece'
  const suggestionCount = insight.together.reduce((total, suggestion) => total + Math.max(1, suggestion.items.length), 0)
  const sizeLabel = size && size !== 'quantity' ? size : ''
  const sizeMatches = insight.similar.filter(other => other.hasSize).length
  const adminFlags = showAdmin ? [admin.unitCost === null && 'cost missing', admin.reorderQty > 0 && 'reorder', admin.transfers.length > 0 && 'move stock'].filter(Boolean).join(' · ') : ''

  return <section aria-label="Stock insight" className="space-y-2 text-sm text-emerald-50">
    <div className="rounded-xl border border-emerald-800 bg-emerald-950/40 p-3">
      <div className="flex flex-wrap items-center gap-2">
        <span className={`rounded-full px-2.5 py-1 text-xs font-black ${status.tone}`}>{status.label}</span>
        <span className="text-xs text-emerald-200">{item.style !== 'Not in name' ? `${item.family} · ${item.style}` : item.family}</span>
      </div>
      <dl className="mt-3 grid grid-cols-4 gap-1 text-center">
        {[
          ['In store', `${item.ageDays}d`],
          ['Last sold', item.lastSoldAt ? day(item.lastSoldAt) : 'Never'],
          ['Sold 90d', qty(item.sold90, item.unit)],
          ['Left', qty(item.onHand, item.unit)],
        ].map(([label, value]) => <div key={label} className="rounded-lg bg-gray-950/60 px-1 py-2"><dt className="text-[10px] uppercase tracking-wide text-emerald-300">{label}</dt><dd className="mt-0.5 text-sm font-bold text-white">{value}</dd></div>)}
      </dl>
      {item.sizes && <p className="mt-2 text-xs text-emerald-200">Sizes here: {sizesText(item.sizes)}</p>}
    </div>

    {item.maxDiscountPercent > 0
      ? <div className="rounded-xl border border-lime-600 bg-lime-950/40 p-3"><p className="font-bold text-lime-200">🏷️ Up to {item.maxDiscountPercent}% old-stock discount{item.discountPerUnit ? ` · ≈ ${money(item.discountPerUnit)} off per ${pieces(item.unit)}` : ''}</p><p className="mt-1 text-xs text-lime-100">Start a bill — the discount button appears at payment.</p></div>
      : item.discountBlocked === 'no-cost' ? <p className="rounded-xl border border-amber-700 p-2 text-xs text-amber-200">Old enough for a discount, but blocked until the cost price is added.</p>
      : item.discountBlocked === 'no-price' ? <p className="rounded-xl border border-amber-700 p-2 text-xs text-amber-200">Old enough for a discount, but blocked until a selling price is set.</p>
      : item.discountBlocked === 'margin' ? <p className="rounded-xl border border-amber-700 p-2 text-xs text-amber-200">No old-stock discount: the margin is too low.</p>
      : null}

    {insight.together.length > 0 && <Section title="💡 Suggest to the customer" count={`${suggestionCount} idea${suggestionCount === 1 ? '' : 's'}`} tone="sky">
      <ul>{insight.together.map(suggestion => <li key={`${suggestion.kind}:${suggestion.label}`} className="pt-2 text-xs">
        <p className="font-bold text-sky-100">{suggestion.label} <span className="font-normal text-sky-300">· {Math.round(suggestion.confidence * 100)}% of buyers also took this{suggestion.kind === 'service' ? ' · offer stitching' : ''}</span></p>
        {suggestion.items.length > 0 && <ul>{suggestion.items.map(other => <ItemRow key={other.id} item={other} />)}</ul>}
      </li>)}</ul>
    </Section>}

    {insight.similar.length > 0 && <Section title="Similar in this store" count={sizeLabel && sizeMatches ? `${sizeMatches} in size ${sizeLabel}` : `${insight.similar.length}`}>
      <ul>{insight.similar.map(other => <ItemRow key={other.id} item={other} />)}</ul>
    </Section>}

    {insight.elsewhere.length > 0 && <Section title="At the other store" count={insight.elsewhere.map(other => other.storeId.toUpperCase()).filter((store, index, all) => all.indexOf(store) === index).join(', ')}>
      <ul>{insight.elsewhere.map(other => <ItemRow key={other.id} item={other} showStore />)}</ul>
    </Section>}

    {showAdmin && <Section title="🔒 Admin: buying & margin" count={adminFlags} tone="amber">
      <div className="space-y-2 pt-2">
        <dl className="grid grid-cols-2 gap-2 text-xs sm:grid-cols-4">
          <div><dt className="text-emerald-300">Margin after max discount</dt><dd className="font-bold text-white">{admin.marginAfterDiscountPercent === null ? '—' : `${admin.marginAfterDiscountPercent}%`}</dd></div>
          <div><dt className="text-emerald-300">Money tied up</dt><dd className="font-bold text-white">{money(admin.tiedValue)}</dd></div>
          <div><dt className="text-emerald-300">Sells per month</dt><dd className="font-bold text-white">{qty(item.perMonth, item.unit)}</dd></div>
          <div><dt className="text-emerald-300">Stock lasts</dt><dd className="font-bold text-white">{admin.daysCover === null ? '—' : `${Math.round(admin.daysCover)} days`}</dd></div>
          <div><dt className="text-emerald-300">Sold last 30 days</dt><dd className="font-bold text-white">{qty(item.sold30, item.unit)}</dd></div>
          {admin.unitCost === null && <div><dt className="text-emerald-300">Cost</dt><dd className="font-bold text-amber-300">Missing</dd></div>}
        </dl>
        {admin.reorderQty > 0 && <p className="rounded-lg border border-lime-700 p-2 text-xs text-lime-200">🛒 Reorder about {qty(admin.reorderQty, item.unit)}{admin.vendorName ? ` from ${admin.vendorName}` : ''}.</p>}
        {admin.transfers.map(move => <p key={`${move.from}-${move.to}-${move.fromId}`} className="rounded-lg border border-sky-700 p-2 text-xs text-sky-200">🚚 Send {qty(move.qty, move.unit)} from {move.from.toUpperCase()} to {move.to.toUpperCase()} — sells about {move.toPerMonth} a month there.</p>)}
        {admin.receivedSource === 'added' && <p className="text-xs text-amber-200">Age counts from the date this item was added. Set the real received date below if you know it.</p>}
        <div className="rounded-lg border border-amber-800 p-3">
          <p className="mb-2 text-xs font-bold text-amber-200">Fix data for this item</p>
          <div className="grid gap-2 sm:grid-cols-2">
            <label className="text-xs">Cost per {pieces(item.unit)}<input aria-label="Cost price" className={field} type="number" min="0" step="0.01" value={fix.cost} placeholder={admin.unitCost === null ? 'Missing' : String(admin.unitCost)} onChange={event => setFix(previous => ({ ...previous, cost: event.target.value }))} /></label>
            <label className="text-xs">Received on<input aria-label="Received date" className={field} type="date" max={new Date().toISOString().slice(0, 10)} value={fix.received} onChange={event => setFix(previous => ({ ...previous, received: event.target.value }))} /></label>
            {item.unit === 'm'
              ? <p className="text-xs text-emerald-300">Category: Fabric (metres can&apos;t be switched to a piece type).</p>
              : admin.grouped
                ? <p className="text-xs text-emerald-300">Category: {admin.itemType}. Change it on the product group in Stock so all colours stay together.</p>
                : <CategoryField current={admin.itemType} value={fix.category} onChange={category => setFix(previous => ({ ...previous, category }))} />}
            <label className="text-xs">Reorder when below<input aria-label="Reorder level" className={field} type="number" min="0" step={item.unit === 'm' ? '0.5' : '1'} value={fix.reorder} placeholder={admin.reorderPoint === null ? 'Not set' : String(admin.reorderPoint)} onChange={event => setFix(previous => ({ ...previous, reorder: event.target.value }))} /></label>
          </div>
          <button type="button" disabled={saving} onClick={() => void saveFix()} className="mt-2 min-h-11 rounded-lg bg-amber-500 px-4 text-xs font-bold text-black disabled:opacity-50">{saving ? 'Saving…' : 'Save fixes'}</button>
          {note && <p role="status" className="mt-2 text-xs text-amber-100">{note}</p>}
        </div>
      </div>
    </Section>}
  </section>
}
