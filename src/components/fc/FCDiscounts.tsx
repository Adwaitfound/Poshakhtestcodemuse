'use client'

import { useEffect, useState } from 'react'

interface DiscountOffer {
  id?: string
  name: string
  code: string
  kind: 'percent' | 'fixed' | 'buy2get1' | 'saree1get1' | 'buy3get1'
  value: number
  audience: 'all' | 'first' | 'repeat' | 'vip' | 'winback'
  minOrders: number
  minSpend: number
  inactiveDays: number
  minSubtotal: number
  maxDiscount: number | null
  startsAt: string | null
  endsAt: string | null
  active: boolean
  storeIds: ('fc' | 'br')[]
}

const emptyOffer = (): DiscountOffer => ({
  name: '', code: '', kind: 'percent', value: 0, audience: 'all',
  minOrders: 0, minSpend: 0, inactiveDays: 90, minSubtotal: 0,
  maxDiscount: null, startsAt: null, endsAt: null, active: false, storeIds: ['fc', 'br'],
})

const audiences: Record<DiscountOffer['audience'], string> = {
  all: 'All customers', first: 'First purchase', repeat: 'Repeat customers',
  vip: 'VIP customers', winback: 'Winback customers',
}
const presets: { name: string; description: string; values: Partial<DiscountOffer> }[] = [
  { name: 'Buy 2, get 1', description: 'Cheapest eligible readymade item free for every 3 eligible items.', values: { name: 'Buy 2, get 1', code: 'BUY2GET1', kind: 'buy2get1', value: 0 } },
  { name: 'Buy 1 saree, get 1 free', description: 'Select two sarees from store stock; the cheaper saree is free. Repeats every pair.', values: { name: 'Buy 1 saree, get 1 free', code: 'SAREE1GET1', kind: 'saree1get1', value: 0 } },
  { name: 'Buy 4, pay for 3', description: 'Mix readymades and fabric in exact 2.5 m multiples. Cheapest product free every 4.', values: { name: 'Buy 4, pay for 3', code: 'BUY3GET1', kind: 'buy3get1', value: 0 } },
  { name: 'Welcome', description: 'Example: 10% off a first purchase.', values: { name: 'Welcome offer', code: 'WELCOME', audience: 'first', value: 10 } },
  { name: 'Repeat loyalty', description: 'Example: 5% off after 2 completed purchases.', values: { name: 'Repeat loyalty', code: 'LOYALTY', audience: 'repeat', minOrders: 2, value: 5 } },
  { name: 'VIP', description: 'Example: 10% off after ₹20,000 lifetime completed net spend.', values: { name: 'VIP offer', code: 'VIP', audience: 'vip', minSpend: 20000, value: 10 } },
  { name: 'Winback', description: 'Example: 10% off after 90 inactive days.', values: { name: 'Welcome back', code: 'WINBACK', audience: 'winback', inactiveDays: 90, value: 10 } },
  { name: 'Spend & save', description: 'Example: ₹200 off a ₹2,000 minimum subtotal.', values: { name: 'Spend and save', code: 'SAVE200', kind: 'fixed', value: 200, minSubtotal: 2000 } },
]

const inputClass = 'mt-1 w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-lime-200 disabled:opacity-60'
const buttonClass = 'rounded-xl border border-emerald-200 px-3 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50'
const money = (value: number) => `₹${value.toLocaleString('en-IN')}`

function localDate(value: string | null): string {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const pad = (part: number) => String(part).padStart(2, '0')
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function validate(offer: DiscountOffer): string | null {
  if (!offer.name.trim() || !offer.code.trim()) return 'Enter an offer name and code.'
  if (!offer.storeIds.length) return 'Select at least one store.'
  if (!Number.isFinite(offer.value) || offer.value < 0) return 'Enter a valid non-negative discount.'
  if (['percent', 'fixed'].includes(offer.kind) && offer.value <= 0) return 'Discount must be greater than zero.'
  if (offer.kind === 'percent' && offer.value > 100) return 'Percentage cannot exceed 100.'
  if (![offer.minOrders, offer.minSpend, offer.inactiveDays, offer.minSubtotal].every(value => Number.isFinite(value) && value >= 0)) return 'Thresholds must be valid non-negative numbers.'
  if (!Number.isInteger(offer.minOrders) || !Number.isInteger(offer.inactiveDays)) return 'Order count and inactive days must be whole numbers.'
  if (offer.maxDiscount !== null && (!Number.isFinite(offer.maxDiscount) || offer.maxDiscount <= 0)) return 'Maximum discount must be positive or left blank.'
  if ([offer.startsAt, offer.endsAt].some(value => value !== null && Number.isNaN(Date.parse(value)))) return 'Enter valid start and end dates.'
  if (offer.startsAt && offer.endsAt && Date.parse(offer.endsAt) <= Date.parse(offer.startsAt)) return 'End date must be after the start date.'
  return null
}

async function request<T>(options?: RequestInit): Promise<T> {
  const response = await fetch('/api/fc/discounts', { cache: 'no-store', ...options })
  const data = await response.json().catch(() => null)
  if (!response.ok) {
    throw new Error(response.status === 403
      ? 'Only owners and admins can manage offers.'
      : typeof data?.error === 'string' ? data.error : `Could not ${options?.method === 'POST' ? 'save' : 'load'} offers (${response.status}).`)
  }
  if (!data) throw new Error('The server returned an invalid response. Please retry.')
  return data as T
}

export default function FCDiscounts({ canManage }: { canManage: boolean }) {
  const [offers, setOffers] = useState<DiscountOffer[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [saving, setSaving] = useState(false)
  const [notice, setNotice] = useState('')
  const [reload, setReload] = useState(0)
  const [draft, setDraft] = useState<DiscountOffer | null>(null)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setLoadError('')
    request<{ offers: DiscountOffer[] }>({ signal: controller.signal })
      .then(data => {
        if (!Array.isArray(data.offers)) throw new Error('The server returned an invalid offer list.')
        if (!controller.signal.aborted) setOffers(data.offers)
      })
      .catch(error => {
        if (!controller.signal.aborted) setLoadError(error instanceof Error ? error.message : 'Could not load offers.')
      })
      .finally(() => { if (!controller.signal.aborted) setLoading(false) })
    return () => controller.abort()
  }, [reload])

  function edit(offer: DiscountOffer) {
    setDraft({ ...offer, storeIds: [...offer.storeIds] })
    setSaveError('')
    setNotice('')
  }

  function update<K extends keyof DiscountOffer>(key: K, value: DiscountOffer[K]) {
    setDraft(current => current ? { ...current, [key]: value } : current)
  }

  async function save(offer: DiscountOffer, closeEditor = false) {
    if (!canManage || saving || loading) return
    const payload = { ...offer, name: offer.name.trim(), code: offer.code.trim().toUpperCase(), value: ['percent', 'fixed'].includes(offer.kind) ? offer.value : 0 }
    const error = validate(payload)
    setSaveError(error || '')
    setNotice('')
    if (error) return
    setSaving(true)
    try {
      const data = await request<{ offer: DiscountOffer }>({
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload),
      })
      if (!data.offer?.id) throw new Error('The server did not return the saved offer. Refresh before retrying.')
      setOffers(current => {
        const exists = current.some(item => item.id === data.offer.id)
        return exists ? current.map(item => item.id === data.offer.id ? data.offer : item) : [data.offer, ...current]
      })
      if (closeEditor) setDraft(null)
      else setDraft(current => current && current.id === data.offer.id ? { ...current, active: data.offer.active } : current)
      setNotice(`“${data.offer.name}” saved ${data.offer.active ? 'enabled' : 'disabled'}. Dates and eligibility still apply.`)
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : 'Could not save this offer. Please retry.')
    } finally {
      setSaving(false)
    }
  }

  return (
    <section aria-labelledby="discounts-heading" className="space-y-5 text-emerald-950">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 id="discounts-heading" className="text-2xl font-bold">Discounts & offers</h2>
          <p className="text-sm text-emerald-700">Offers for Master Offline · FC Road & Branch</p>
        </div>
        {canManage && <button type="button" className="rounded-xl bg-emerald-800 px-4 py-2 font-semibold text-lime-200 disabled:opacity-50" disabled={saving} onClick={() => edit(emptyOffer())}>New offer</button>}
      </header>

      <div className="rounded-2xl border border-lime-200 bg-lime-50 p-4 text-sm">
        <p>Apply one eligible offer per sale. Manual discounts apply after the offer and require a reason. Employees/managers can give the lower of 25% or ₹2,000; larger discounts need an owner/admin.</p>
        <p className="mt-2">Loyalty eligibility uses phone-matched, completed, non-cancelled purchases. Lifetime spend means completed net spend, not the current cart.</p>
        <p className="mt-2">{canManage ? 'New offers and presets start disabled. Review the details, explicitly enable when ready, then save.' : 'Everyone can view offers. Only owners and admins can create, edit, enable or disable them.'}</p>
      </div>

      {notice && <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm text-emerald-800">{notice}</p>}
      {saveError && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{saveError}</p>}

      {canManage && (
        <div className="rounded-2xl border border-emerald-100 bg-white p-4">
          <h3 className="font-bold">Start from a preset</h3>
          <p className="mt-1 text-sm text-emerald-700">Examples only: choosing a preset replaces the editor draft, never saves or activates an offer.</p>
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
            {presets.map(preset => <button key={preset.name} type="button" disabled={saving} className={`${buttonClass} text-left`} onClick={() => edit({ ...emptyOffer(), ...preset.values, active: false })}>
              <span className="block">{preset.name}</span>
              <span className="mt-1 block text-xs font-normal">{preset.description}</span>
            </button>)}
          </div>
        </div>
      )}

      {canManage && draft && (
        <form className="rounded-2xl border border-emerald-200 bg-white p-4" onSubmit={event => { event.preventDefault(); void save(draft, true) }}>
          <h3 className="mb-4 text-lg font-bold">{draft.id ? 'Edit offer' : 'New disabled draft'}</h3>
          <fieldset disabled={saving || loading} className="space-y-4">
            <legend className="sr-only">Offer settings</legend>
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-sm font-medium">Offer name<input required maxLength={120} className={inputClass} value={draft.name} onChange={event => update('name', event.target.value)} /></label>
              <label className="text-sm font-medium">Code<input required maxLength={64} autoCapitalize="characters" className={inputClass} value={draft.code} onChange={event => update('code', event.target.value.toUpperCase())} /></label>
              <label className="text-sm font-medium">Offer type<select className={inputClass} value={draft.kind} onChange={event => update('kind', event.target.value as DiscountOffer['kind'])}>
                <option value="percent">Percentage off</option><option value="fixed">Fixed rupees off</option><option value="buy2get1">Buy 2, get 1</option>
                <option value="saree1get1">Buy 1 saree, get 1 free</option><option value="buy3get1">Buy 4, pay for 3 (including fabric)</option>
              </select></label>
              <label className="text-sm font-medium">{draft.kind === 'percent' ? 'Discount (%)' : draft.kind === 'fixed' ? 'Discount (₹)' : 'Discount value (calculated from eligible products)'}
                <input type="number" required disabled={!['percent', 'fixed'].includes(draft.kind)} min="0" max={draft.kind === 'percent' ? 100 : undefined} step="0.01" className={inputClass} value={['percent', 'fixed'].includes(draft.kind) ? draft.value : 0} onChange={event => update('value', Number(event.target.value))} />
              </label>
              <label className="text-sm font-medium">Audience<select className={inputClass} value={draft.audience} onChange={event => update('audience', event.target.value as DiscountOffer['audience'])}>
                {Object.entries(audiences).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select></label>
              <label className="text-sm font-medium">Minimum completed orders<input type="number" required min="0" step="1" className={inputClass} value={draft.minOrders} onChange={event => update('minOrders', Number(event.target.value))} /></label>
              <label className="text-sm font-medium">Minimum lifetime completed net spend (₹)<input type="number" required min="0" step="0.01" className={inputClass} value={draft.minSpend} onChange={event => update('minSpend', Number(event.target.value))} /></label>
              <label className="text-sm font-medium">Inactive days (winback)<input type="number" required min="0" step="1" className={inputClass} value={draft.inactiveDays} onChange={event => update('inactiveDays', Number(event.target.value))} /></label>
              <label className="text-sm font-medium">Minimum sale subtotal (₹)<input type="number" required min="0" step="0.01" className={inputClass} value={draft.minSubtotal} onChange={event => update('minSubtotal', Number(event.target.value))} /></label>
              <label className="text-sm font-medium">Maximum discount (₹; blank = no cap)<input type="number" min="0.01" step="0.01" className={inputClass} value={draft.maxDiscount ?? ''} onChange={event => update('maxDiscount', event.target.value === '' ? null : Number(event.target.value))} /></label>
              <label className="text-sm font-medium">Starts at (your local time; optional)<input type="datetime-local" className={inputClass} value={localDate(draft.startsAt)} onChange={event => update('startsAt', event.target.value ? new Date(event.target.value).toISOString() : null)} /></label>
              <label className="text-sm font-medium">Ends at (your local time; optional)<input type="datetime-local" className={inputClass} value={localDate(draft.endsAt)} onChange={event => update('endsAt', event.target.value ? new Date(event.target.value).toISOString() : null)} /></label>
            </div>
            {draft.kind === 'buy2get1' && <p className="rounded-xl bg-lime-50 p-3 text-sm">The cheapest eligible readymade item is free for every 3 eligible items. The numeric discount value is ignored.</p>}
            {draft.kind === 'saree1get1' && <p className="rounded-xl bg-lime-50 p-3 text-sm">Only stock categorised as Saree/Sari qualifies. Choose both physical sarees; cheapest free every pair. Four sarees give the two cheapest free.</p>}
            {draft.kind === 'buy3get1' && <p className="rounded-xl bg-lime-50 p-3 text-sm">Cheapest eligible product free every 4. Mix readymade pieces and billed fabric (scanned rolls or garment fabric charges): exact multiples of 2.5 m only; 5 m counts as two products valued at 2.5 m each. Stitching is excluded.</p>}
            <fieldset className="flex flex-wrap gap-4">
              <legend className="mb-2 text-sm font-semibold">Eligible stores (select at least one)</legend>
              {(['fc', 'br'] as const).map(store => <label key={store} className="flex items-center gap-2 text-sm"><input type="checkbox" className="accent-emerald-700" checked={draft.storeIds.includes(store)} onChange={event => update('storeIds', event.target.checked ? [...draft.storeIds, store] : draft.storeIds.filter(id => id !== store))} />{store === 'fc' ? 'FC Road' : 'Branch'}</label>)}
            </fieldset>
            <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" className="accent-emerald-700" checked={draft.active} onChange={event => update('active', event.target.checked)} />Enable this offer when saved (subject to dates and eligibility)</label>
            <div className="flex gap-2">
              <button type="submit" className="rounded-xl bg-emerald-800 px-4 py-2 text-sm font-semibold text-lime-200 disabled:opacity-50">{saving ? 'Saving…' : draft.active ? 'Save enabled offer' : 'Save disabled offer'}</button>
              <button type="button" className={buttonClass} onClick={() => { setDraft(null); setSaveError('') }}>Cancel</button>
            </div>
          </fieldset>
        </form>
      )}

      <div aria-busy={loading || saving} className="space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h3 className="text-lg font-bold">Saved offers</h3>
          <button type="button" disabled={loading || saving} className={buttonClass} onClick={() => setReload(value => value + 1)}>Refresh offers</button>
        </div>
        {loading && <p role="status" className="text-sm text-emerald-700">Loading offers…</p>}
        {saving && <p role="status" className="text-sm text-emerald-700">Saving offer…</p>}
        {loadError && <p role="alert" className="rounded-xl bg-red-50 p-3 text-sm text-red-800">{loadError} Use Refresh offers to retry.</p>}
        {!loading && !loadError && offers.length === 0 && <p className="rounded-xl border border-dashed border-emerald-200 p-6 text-sm">No offers yet. {canManage ? 'Create a disabled draft or choose a preset above.' : 'An owner or admin can add offers here.'}</p>}
        {offers.map((offer, index) => (
          <article key={offer.id ?? index} className="rounded-2xl border border-emerald-100 bg-white p-4">
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div><h4 className="font-bold">{offer.name} <span className="ml-1 rounded-full bg-lime-100 px-2 py-1 text-xs text-emerald-800">{offer.active ? 'Enabled' : 'Disabled'}</span></h4>
                <p className="mt-2 text-sm"><span className="font-mono font-semibold">{offer.code}</span> · {offer.kind === 'buy2get1' ? 'Buy 2, get 1: cheapest eligible readymade free every 3' : offer.kind === 'saree1get1' ? 'Cheapest saree free every pair' : offer.kind === 'buy3get1' ? 'Buy 4, pay for 3: readymades + exact 2.5 m fabric units' : offer.kind === 'percent' ? `${offer.value}% off` : `${money(offer.value)} off`}</p>
              </div>
              {canManage && <div className="flex gap-2">
                <button type="button" disabled={saving} aria-label={`Edit ${offer.name}`} className={buttonClass} onClick={() => edit(offer)}>Edit</button>
                <button type="button" disabled={saving || loading || !offer.id} aria-label={`${offer.active ? 'Disable' : 'Enable'} ${offer.name}`} className={buttonClass} onClick={() => void save({ ...offer, active: !offer.active })}>{offer.active ? 'Disable' : 'Enable'}</button>
              </div>}
            </div>
            <dl className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
              <div><dt className="font-semibold">Audience</dt><dd>{audiences[offer.audience]} · minimum {offer.minOrders} completed orders · lifetime net spend {money(offer.minSpend)}{offer.audience === 'winback' ? ` · ${offer.inactiveDays} inactive days` : ''}</dd></div>
              <div><dt className="font-semibold">Sale limits</dt><dd>Subtotal from {money(offer.minSubtotal)} · {offer.maxDiscount === null ? 'No discount cap' : `Discount cap ${money(offer.maxDiscount)}`}</dd></div>
              <div><dt className="font-semibold">Schedule (your local time)</dt><dd>{offer.startsAt ? new Date(offer.startsAt).toLocaleString() : 'No start limit'} — {offer.endsAt ? new Date(offer.endsAt).toLocaleString() : 'No end limit'}</dd></div>
              <div><dt className="font-semibold">Stores</dt><dd>{offer.storeIds.map(store => store === 'fc' ? 'FC Road' : 'Branch').join(', ')}</dd></div>
            </dl>
          </article>
        ))}
      </div>
    </section>
  )
}
