'use client'

import { useEffect, useState } from 'react'
import { requestDiscountQuote, type CheckoutDiscount, type DiscountCart, type DiscountSelection } from '@/lib/offline-discounts'
import CheckoutHelp from './CheckoutHelp'

const money = (amount: number) => amount.toLocaleString('en-IN', { style: 'currency', currency: 'INR' })
const input = 'min-h-11 min-w-0 w-full rounded-lg border border-emerald-700 bg-emerald-950 p-2 text-sm text-white'

export default function DiscountCheckout({ order, canManual, manualLimit = null, value, onChange, compact = false, simplified = false }: {
  order: DiscountCart
  canManual: boolean
  manualLimit?: { percent: number; amount: number } | null
  value: CheckoutDiscount
  onChange: (value: CheckoutDiscount) => void
  compact?: boolean
  simplified?: boolean
}) {
  const [code, setCode] = useState(value.selection.code || '')
  const [manualKind, setManualKind] = useState<'fixed' | 'percent'>(value.selection.manual?.kind || 'fixed')
  const [manualValue, setManualValue] = useState(String(value.selection.manual?.value || ''))
  const [reason, setReason] = useState(value.selection.manual?.reason || '')
  const [error, setError] = useState('')
  const [loading, setLoading] = useState(false)
  const [retry, setRetry] = useState(0)
  const context = JSON.stringify(order)
  const selectionKey = JSON.stringify(value.selection)

  useEffect(() => {
    setCode(value.selection.code || '')
    setManualKind(value.selection.manual?.kind || 'fixed')
    setManualValue(String(value.selection.manual?.value || ''))
    setReason(value.selection.manual?.reason || '')
  }, [selectionKey])

  useEffect(() => {
    if (!(order.totalBill > 0)) { setLoading(false); setError(''); return }
    const controller = new AbortController()
    setLoading(true)
    setError('')
    const timer = setTimeout(async () => {
      try {
        const quote = await requestDiscountQuote(JSON.parse(context), JSON.parse(selectionKey), controller.signal)
        if (!controller.signal.aborted) onChange({ selection: JSON.parse(selectionKey), quote, context })
      } catch (failure) {
        if (!controller.signal.aborted) {
          setError(failure instanceof Error ? failure.message : 'Could not check discounts')
          onChange({ selection: JSON.parse(selectionKey), quote: null, context })
        }
      } finally { if (!controller.signal.aborted) setLoading(false) }
    }, 300)
    return () => { clearTimeout(timer); controller.abort() }
  }, [context, selectionKey, onChange, retry])

  const select = (selection: DiscountSelection) => onChange({ selection, quote: null, context: '' })
  const quote = value.context === context ? value.quote : null
  return (
    <section aria-label="Checkout discounts" className={compact ? 'checkout-discounts space-y-2' : 'space-y-3 rounded-xl border border-emerald-700 bg-emerald-950/40 p-3'}>
      {!compact && <h4 className="text-sm font-bold text-lime-200">Discounts & loyalty</h4>}
      <div className="checkout-discount-entry flex items-end gap-2">
        <label className="min-w-0 flex-1 text-xs text-emerald-200"><span className={simplified ? 'sr-only' : undefined}>Discount code</span>
          <input className={input} value={code} onChange={event => setCode(event.target.value.toUpperCase())} placeholder="Enter code" />
        </label>
        <button type="button" disabled={!(order.totalBill > 0) || loading} className="min-h-11 rounded-lg border border-emerald-700 px-3 text-sm font-bold text-lime-200 disabled:opacity-40" onClick={() => { select({ ...value.selection, code: code.trim() }); setRetry(previous => previous + 1) }}>Apply code</button>
      </div>
      {value.selection.code && <button type="button" className="min-h-11 text-xs text-red-300" onClick={() => { setCode(''); select({ ...value.selection, code: undefined }) }}>Remove {value.selection.code}</button>}
      {loading && <p role="status" className="text-xs text-emerald-200">Checking eligible offers...</p>}
      {error && <p role="alert" className="text-sm text-red-300">{error} {value.selection.code || value.selection.manual ? 'Remove the discount or resolve this before checkout.' : 'You can continue without a discount.'}</p>}
      {error && <button type="button" disabled={loading} className="min-h-11 text-sm font-bold text-lime-200" onClick={() => setRetry(previous => previous + 1)}>Retry discounts</button>}
      {!(order.totalBill > 0) && !simplified && <p className="text-xs text-emerald-200">Add stock or service charges to check eligible discounts.</p>}
      {quote && <>
        <p className="text-xs text-emerald-200">{order.phone ? `${quote.loyalty.orders} completed purchases · ${money(quote.loyalty.spend)} net spend` : 'Enter customer phone for loyalty suggestions.'}</p>
        {quote.suggestions.length > 0 ? <div className="space-y-2">
          <p className="text-xs font-bold text-lime-200">Best eligible offer: {quote.suggestions[0].offer.name} · save {money(quote.suggestions[0].amount)}</p>
          {quote.suggestions.map(({ offer, amount }) => <button key={offer.id} type="button" aria-pressed={value.selection.code === offer.code} className="min-h-11 w-full rounded-lg border border-emerald-700 p-2 text-left text-xs text-white" onClick={() => { setCode(offer.code); select({ ...value.selection, code: offer.code }) }}>{offer.code} · {offer.name} · save {money(amount)}</button>)}
        </div> : <p className="text-xs text-emerald-300">No eligible offers for this basket.</p>}
      </>}
      <div className={compact ? 'checkout-discount-actions flex items-start justify-between gap-2' : undefined}>
      {canManual && <details className="min-w-0 flex-1">
        <summary className="min-h-11 cursor-pointer py-3 text-xs font-bold text-lime-200">{compact ? 'Add manual discount' : manualLimit ? `Manual discount (up to ${manualLimit.percent}% or ${money(manualLimit.amount)}, whichever is lower)` : 'Owner/admin manual discount'}</summary>
        <div className="space-y-2">
          {compact && manualLimit && <p className="text-xs text-emerald-200">Employee/manager limit: {manualLimit.percent}% or {money(manualLimit.amount)}, whichever is lower.</p>}
          <div className="grid grid-cols-2 gap-2">
            <label className="text-xs text-emerald-200">Type<select className={input} value={manualKind} onChange={event => setManualKind(event.target.value === 'percent' ? 'percent' : 'fixed')}><option value="fixed">Amount (INR)</option><option value="percent">Percentage (%)</option></select></label>
            <label className="text-xs text-emerald-200">Value<input className={input} type="number" min="0" step="0.01" value={manualValue} onChange={event => setManualValue(event.target.value)} /></label>
          </div>
          <label className="block text-xs text-emerald-200">Reason<input className={input} value={reason} onChange={event => setReason(event.target.value)} /></label>
          <button type="button" className="min-h-11 text-xs font-bold text-lime-200" onClick={() => {
            if (!(Number(manualValue) > 0) || !reason.trim()) { setError('Enter a positive manual discount and its reason'); return }
            if (manualLimit && (manualKind === 'percent' ? Number(manualValue) > manualLimit.percent : Number(manualValue) > manualLimit.amount)) {
              setError(`Employee/manager discounts are limited to ${manualLimit.percent}% or ${money(manualLimit.amount)}, whichever is lower. Ask the admin for more.`)
              return
            }
            select({ ...value.selection, manual: { kind: manualKind, value: Number(manualValue), reason: reason.trim() } })
          }}>Apply manual discount after offer</button>
        </div>
      </details>}
      {compact && <CheckoutHelp label="Discount rules">One offer per bill; manual discounts apply afterward. Buy 2 get 1: cheapest readymade free every 3. Saree offer: cheapest saree free every pair; add both in the stock picker. Buy 4 pay for 3: mix readymades and fabric in exact 2.5 m multiples (5 m = 2 products), cheapest free every 4. Other fabric lengths do not qualify. Stitching never counts as a free product.</CheckoutHelp>}
      </div>
      {value.selection.manual && <button type="button" className="min-h-11 text-xs text-red-300" onClick={() => { setManualValue(''); setReason(''); select({ ...value.selection, manual: undefined }) }}>Remove manual discount</button>}
      {quote && quote.discountTotal > 0 && <dl className="grid grid-cols-2 gap-2 text-sm text-emerald-200">
        <dt>Subtotal</dt><dd className="text-right">{money(quote.subtotal)}</dd>
        <dt>Offer {quote.offer?.code}</dt><dd className="text-right">−{money(quote.offerAmount)}</dd>
        <dt>Manual discount</dt><dd className="text-right">−{money(quote.manualAmount)}</dd>
        <dt className="font-bold text-white">Total to pay</dt><dd className="text-right text-lg font-bold text-white">{money(quote.total)}</dd>
      </dl>}
      {!compact && <p className="text-xs text-emerald-300">One offer per bill; manual discounts apply afterward. Buy 2 get 1: cheapest readymade free every 3. Saree offer: cheapest saree free every pair; use the stock picker to add both. Buy 4 pay for 3: mix readymades and fabric in exact 2.5 m multiples (5 m = 2 products), cheapest free every 4. Other fabric lengths do not qualify. Stitching never counts as a free product.</p>}
    </section>
  )
}
