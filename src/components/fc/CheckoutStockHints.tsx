'use client'

import { useEffect, useMemo, useRef, useState } from 'react'
import { oldStockBillDiscount, OLD_STOCK_REASON, type CheckoutHints, type CheckoutSuggestion } from '@/lib/stock-insights'
import type { DiscountSelection } from '@/lib/offline-discounts'

type Line = { stockId: string; name: string; qty: number; price: number }
const money = (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const button = 'min-h-11 shrink-0 rounded-lg border border-sky-400 bg-white px-3 text-sm font-bold text-sky-900 hover:bg-sky-100 disabled:opacity-50'
const idOf = (stockId: string) => stockId.replace(/^fc_fab:/, '')
const keyOf = (suggestion: CheckoutSuggestion) => `${suggestion.kind}:${suggestion.label}`

function record(event: 'shown' | 'added', suggestions: CheckoutSuggestion[]) {
  if (!suggestions.length) return
  void fetch('/api/fc/stock-insights', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ event, suggestions: suggestions.map(suggestion => ({ key: keyOf(suggestion), label: suggestion.label })) }) }).catch(() => undefined)
}

export function useCheckoutHints(storeId: string, enabled: boolean) {
  const [hints, setHints] = useState<CheckoutHints | null>(null)
  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    fetch(`/api/fc/stock-insights?hints=1&storeId=${storeId}`, { credentials: 'include', signal: controller.signal })
      .then(response => response.ok ? response.json() : null).then(result => { if (!controller.signal.aborted) setHints(result) }).catch(() => undefined)
    return () => controller.abort()
  }, [storeId, enabled])
  return hints
}

/** Shows ageing stock in the bill and a one-tap old-stock discount. Costs are never shown to staff. */
export function OldStockDiscount({ hints, lines, billTotal, canManual, limit, selection, onApply }: {
  hints: CheckoutHints | null; lines: Line[]; billTotal: number; canManual: boolean; limit: { percent: number; amount: number } | null
  selection: DiscountSelection; onApply: (manual: NonNullable<DiscountSelection['manual']>) => void
}) {
  if (!hints) return null
  const aged = lines.filter(line => hints.ageing[idOf(line.stockId)])
  if (!aged.length) return null
  const offer = oldStockBillDiscount(lines, hints.ageing, billTotal, limit)
  const blocked = aged.filter(line => hints.ageing[idOf(line.stockId)].maxPercent <= 0)
  const applied = selection.manual?.reason.startsWith(OLD_STOCK_REASON) && selection.manual.value === offer.amount
  return <div className="space-y-2 rounded-xl border border-amber-300 bg-amber-50 p-3 text-left text-sm text-amber-950">
    <p className="text-base font-bold text-amber-950">🏷️ Old stock in this bill</p>
    <ul className="space-y-1.5 text-sm text-stone-800">{aged.map(line => { const hint = hints.ageing[idOf(line.stockId)]
      return <li key={line.stockId}><span className="font-semibold">{line.name}</span> · in store {hint.ageDays} days · {hint.maxPercent > 0 ? <span className="font-bold text-emerald-800">up to {hint.maxPercent}% off allowed</span> : <span className="font-semibold text-orange-800">{hint.blocked === 'no-cost' ? 'no discount until admin adds the cost price' : 'no discount allowed on this price'}</span>}</li> })}</ul>
    {offer.amount > 0 && (canManual
      ? <div className="flex flex-wrap items-center gap-2">
        {applied
          ? <p role="status" className="flex min-h-11 items-center rounded-lg border border-emerald-600 bg-emerald-50 px-4 text-sm font-bold text-emerald-900">✓ Old-stock discount {money(offer.amount)} added to the bill</p>
          : <button type="button" className="min-h-11 rounded-lg border border-emerald-800 bg-emerald-700 px-4 text-sm font-bold !text-white hover:bg-emerald-800" onClick={() => onApply({ kind: 'fixed', value: offer.amount, reason: offer.reason })}>Give old-stock discount {money(offer.amount)}</button>}
        {offer.capped && <span className="text-xs text-orange-800">Limited by your discount limit.</span>}
        {selection.manual && !applied && <span className="text-xs text-orange-800">This replaces the manual discount already on the bill.</span>}
      </div>
      : <p className="text-sm text-stone-800">Up to {money(offer.amount)} discount is allowed — ask a manager to apply it.</p>)}
    {!offer.amount && blocked.length === aged.length && <p className="text-sm text-stone-800">No old-stock discount is available for these items yet.</p>}
  </div>
}

/** “Often bought together” suggestions for the items already in the bill. */
export function BoughtTogether({ hints, lines, onAdd, onBrowse }: { hints: CheckoutHints | null; lines: Line[]; onAdd: (itemId: string) => string | void; onBrowse: (category: string) => void }) {
  const [message, setMessage] = useState('')
  const shown = useRef(new Set<string>())
  const inBill = useMemo(() => new Set(lines.map(line => idOf(line.stockId))), [lines])
  const billNames = useMemo(() => new Set(lines.map(line => line.name.toLowerCase())), [lines])
  const suggestions = useMemo(() => {
    if (!hints) return []
    const picked = new Map<string, CheckoutSuggestion>()
    for (const line of lines) for (const suggestion of hints.together[idOf(line.stockId)] || []) {
      const itemIds = suggestion.itemIds.filter(id => !inBill.has(id))
      if (suggestion.kind !== 'service' && !itemIds.length) continue
      if (billNames.has(suggestion.label.toLowerCase())) continue
      const key = keyOf(suggestion)
      if (!picked.has(key) || picked.get(key)!.confidence < suggestion.confidence) picked.set(key, { ...suggestion, itemIds })
    }
    return Array.from(picked.values()).sort((a, b) => b.confidence - a.confidence).slice(0, 3)
  }, [hints, lines, inBill, billNames])
  useEffect(() => {
    const fresh = suggestions.filter(suggestion => !shown.current.has(keyOf(suggestion)))
    fresh.forEach(suggestion => shown.current.add(keyOf(suggestion)))
    record('shown', fresh)
  }, [suggestions])
  if (!suggestions.length) return null
  return <div className="space-y-2 rounded-xl border border-sky-300 bg-sky-50 p-3 text-left text-sm text-sky-950">
    <p className="text-base font-bold text-sky-950">💡 Customers often also buy</p>
    {suggestions.map(suggestion => <div key={keyOf(suggestion)} className="flex items-center justify-between gap-3 border-t border-sky-200 pt-2">
      <span className="min-w-0"><span className="block font-semibold text-sky-950">{suggestion.label}</span><span className="block text-xs text-stone-700">{Math.round(suggestion.confidence * 100)}% of similar customers also bought this</span></span>
      {suggestion.kind === 'service' ? <span className="shrink-0 text-xs font-semibold text-sky-900">Offer stitching</span>
        : suggestion.kind === 'category' ? <button type="button" className={button} onClick={() => { record('added', [suggestion]); onBrowse(suggestion.label) }}>Show {suggestion.label}</button>
        : <button type="button" className={button} onClick={() => {
          let failure = 'This item is no longer in stock'
          for (const id of suggestion.itemIds) { const result = onAdd(id); if (!result) { failure = ''; break } failure = result }
          if (!failure) record('added', [suggestion])
          setMessage(failure)
        }}>Add</button>}
    </div>)}
    {message && <p role="alert" className="text-xs font-semibold text-orange-800">{message}</p>}
  </div>
}
