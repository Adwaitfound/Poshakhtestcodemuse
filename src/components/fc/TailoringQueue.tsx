'use client'

import React, { useEffect, useMemo, useState } from 'react'
import { CalendarDays, ClipboardList, QrCode, RefreshCw, Search, Settings2, Wallet } from 'lucide-react'
import { indiaDate } from '@/lib/offline-order-dates'
import { canonicalTailorName, isTailoringOrder, TAILOR_MASTERS, tailorJobsSentInRange, tailoringStage, TAILORING_STAGES, type CustomerOrder } from '@/lib/customer-tailoring'
import CustomerAppSource from './CustomerAppSource'
import { appOrderTone } from '@/lib/order-currency'
import TailorOrderFinance from './TailorOrderFinance'
import TailorSlipScanner from './TailorSlipScanner'
import type { ProfitLine, ServiceCostRate } from '@/lib/offline-profit'
import { createUuid } from '@/lib/create-uuid'

interface TailorPayment { order_id: string; job_id: string; amount: number; paid_at: string; reference: string }
const money = (value: number) => value.toLocaleString('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 })
const payable = (stage: string) => ['Received from tailor', 'QC', 'Ready', 'Delivered'].includes(stage)

export interface OrderExpense { id: string; order_id: string; description: string; amount: number; created_at: string }
const lineCost = (line: ProfitLine, payment?: TailorPayment) => payment ? Number(payment.amount) : line.unitCost === null ? null : Math.round(line.unitCost * line.quantity * 100) / 100
const marginText = (profit: number | null, revenue: number) => profit !== null && revenue > 0 ? `${(100 * profit / revenue).toFixed(1)}%` : '—'
const smallButton = 'min-h-11 rounded-lg border border-gray-700 px-3 text-sm text-gray-200 hover:border-lime-500 disabled:opacity-50'
const input = 'min-h-11 rounded-lg border border-gray-800 bg-black px-3 text-sm text-white'
const floorPanel = 'rounded-2xl border border-gray-800 bg-[#111]'
const floorViews = [
  { id: 'jobs', label: 'Jobs', icon: ClipboardList, admin: false },
  { id: 'scan', label: 'Scan returned slips', icon: QrCode, admin: false },
  { id: 'weekly', label: 'Payout by dates', icon: CalendarDays, admin: false },
  { id: 'payments', label: 'Payments & margin', icon: Wallet, admin: true },
  { id: 'rates', label: 'Tailor cost per outfit', icon: Settings2, admin: true },
] as const

function Figures({ items, profit }: { items: [string, string][]; profit: number | null }) {
  return <dl className={`grid grid-cols-2 gap-2 text-sm ${items.length > 4 ? 'sm:grid-cols-3 2xl:grid-cols-5' : 'sm:grid-cols-2'}`}>
    {items.map(([label, value]) => <div key={label} className="rounded-lg bg-black/40 p-2"><dt className="text-xs text-gray-400">{label}</dt><dd className={`font-bold ${label === 'Profit' ? (profit !== null && profit < 0 ? 'text-red-300' : 'text-lime-300') : 'text-white'}`}>{value}</dd></div>)}
  </dl>
}

function CardFinance({ line, loaded, payment, stage, hasTailor, orderLines, payments, extras, onPay, onCost, onAddExtra, onRemoveExtra }: {
  line?: ProfitLine; loaded: boolean; payment?: TailorPayment; stage: string; hasTailor: boolean; orderLines: ProfitLine[]; payments: Map<string, TailorPayment> | null; extras: OrderExpense[]
  onPay: (reference: string) => Promise<string | null>; onCost: (unitCost: number) => Promise<string | null>
  onAddExtra: (description: string, amount: number) => Promise<string | null>; onRemoveExtra: (id: string) => Promise<string | null>
}) {
  const [reference, setReference] = useState('')
  const [form, setForm] = useState<'' | 'pay' | 'cost' | 'extra'>('')
  const [costInput, setCostInput] = useState('')
  const [extraLabel, setExtraLabel] = useState('')
  const [extraAmount, setExtraAmount] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  if (!line) return <p className="text-xs text-emerald-300">{loaded ? 'No tailoring charge found on this bill.' : 'Loading charges…'}</p>
  const run = async (work: () => Promise<string | null>) => {
    setBusy(true); setFailure('')
    const error = await work()
    setBusy(false)
    if (error) setFailure(error); else setForm('')
  }
  const cost = lineCost(line, payment)
  const other = extras.reduce((sum, expense) => sum + Number(expense.amount), 0)
  const single = orderLines.length <= 1
  const profit = cost === null ? null : line.netRevenue - cost - (single ? other : 0)
  const orderRevenue = orderLines.reduce((sum, entry) => sum + entry.netRevenue, 0)
  const orderCosts = orderLines.map(entry => lineCost(entry, payments?.get(`${entry.orderId}:${entry.id}`)))
  const orderTailor = orderCosts.reduce<number>((sum, value) => sum + (value || 0), 0)
  const orderProfit = orderCosts.some(value => value === null) ? null : orderRevenue - orderTailor - other
  const status = payment ? 'paid' : stage === 'Cancelled' ? 'cancelled' : hasTailor && payable(stage) ? 'unpaid' : 'waiting'
  const badge = {
    paid: ['bg-lime-900 text-lime-100', `✓ Tailor paid · ${indiaDate(new Date(payment?.paid_at || 0))}`],
    unpaid: ['bg-red-950 text-red-100', '✗ Tailor not paid'],
    waiting: ['bg-gray-800 text-gray-200', 'Not payable yet · still with tailor or unassigned'],
    cancelled: ['bg-gray-800 text-gray-200', 'Cancelled · nothing to pay'],
  }[status]
  return <div className="space-y-3 border-t border-gray-800 pt-3">
    <Figures profit={profit} items={[
      ['Charged to client', money(line.netRevenue)],
      [`Tailor cost${line.quantity > 1 ? ` (${line.quantity} pcs)` : ''}`, cost === null ? 'Not set' : money(cost)],
      ...(single ? [['Other costs', money(other)] as [string, string]] : []),
      ['Profit', profit === null ? '—' : money(profit)],
      ['Margin', marginText(profit, line.netRevenue)],
    ]} />
    {!single && <p className="text-xs text-emerald-100">Whole order ({orderLines.length} outfits): client {money(orderRevenue)} · tailor {money(orderTailor)}{orderCosts.some(value => value === null) ? ' (some costs not set)' : ''} · other {money(other)} · <strong>profit {orderProfit === null ? '—' : money(orderProfit)} · {marginText(orderProfit, orderRevenue)}</strong></p>}
    <div className="flex flex-wrap items-center gap-2">
      <span className={`rounded-full px-3 py-1 text-xs font-bold ${badge[0]}`}>{badge[1]}</span>
      {payment && <span className="text-xs text-emerald-200">Ref: {payment.reference}</span>}
      {!payment && stage !== 'Cancelled' && !form && <button type="button" className={smallButton} onClick={() => { setForm('cost'); setFailure(''); setCostInput(line.unitCost === null ? '' : String(line.unitCost)) }}>{cost === null ? 'Set tailor cost' : 'Edit tailor cost'}</button>}
      {status === 'unpaid' && cost !== null && !form && <button type="button" className="min-h-11 rounded-lg border border-lime-700 px-3 text-sm font-bold text-lime-200" onClick={() => { setForm('pay'); setFailure('') }}>Mark tailor paid</button>}
    </div>
    {form === 'pay' && <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); if (!busy && reference.trim()) void run(() => onPay(reference.trim())) }}>
      <input required maxLength={120} aria-label="Payment reference" className={`${input} flex-1`} value={reference} onChange={event => setReference(event.target.value)} placeholder="UPI reference or cash note" />
      <button type="submit" disabled={busy || !reference.trim()} className="min-h-11 rounded-lg bg-lime-700 px-3 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : `Record ${money(cost || 0)} paid`}</button>
      <button type="button" disabled={busy} className={smallButton} onClick={() => setForm('')}>Cancel</button>
    </form>}
    {form === 'cost' && <form className="flex flex-wrap items-center gap-2" onSubmit={event => {
      event.preventDefault()
      const value = Number(costInput)
      if (!busy && costInput.trim() !== '' && Number.isFinite(value) && value >= 0) void run(() => onCost(Math.round(value * 100) / 100))
    }}>
      <label className="text-xs text-emerald-200">Tailor cost for this outfit{line.quantity > 1 ? ' (per piece)' : ''} ₹<input required type="number" min="0" step="1" inputMode="decimal" aria-label="Tailor cost" className={`${input} ml-2 w-32`} value={costInput} onChange={event => setCostInput(event.target.value)} /></label>
      <button type="submit" disabled={busy || costInput.trim() === ''} className="min-h-11 rounded-lg bg-lime-700 px-3 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Save cost'}</button>
      <button type="button" disabled={busy} className={smallButton} onClick={() => setForm('')}>Cancel</button>
    </form>}
    <div className="space-y-1 border-t border-emerald-800/60 pt-2">
      <p className="text-xs font-bold text-emerald-200">Other paid for this order{extras.length ? ` · ${money(other)}` : ''}</p>
      {extras.map(expense => <div key={expense.id} className="flex flex-wrap items-center justify-between gap-2 text-sm text-white">
        <span>{expense.description} · {money(Number(expense.amount))} <span className="text-xs text-emerald-300">{indiaDate(new Date(expense.created_at))}</span></span>
        <button type="button" disabled={busy} className={smallButton} onClick={() => { if (confirm(`Remove “${expense.description}” (${money(Number(expense.amount))}) from this order?`)) void run(() => onRemoveExtra(expense.id)) }}>Remove</button>
      </div>)}
      {form !== 'extra' && <button type="button" disabled={!!form} className={smallButton} onClick={() => { setForm('extra'); setFailure(''); setExtraLabel(''); setExtraAmount('') }}>+ Add other cost</button>}
      {form === 'extra' && <form className="flex flex-wrap gap-2" onSubmit={event => {
        event.preventDefault()
        const value = Number(extraAmount)
        if (!busy && extraLabel.trim() && Number.isFinite(value) && value > 0) void run(() => onAddExtra(extraLabel.trim(), Math.round(value * 100) / 100))
      }}>
        <input required maxLength={120} aria-label="Other cost description" className={`${input} flex-1`} value={extraLabel} onChange={event => setExtraLabel(event.target.value)} placeholder="What for? e.g. Embroidery, lining, courier" />
        <input required type="number" min="1" step="1" inputMode="decimal" aria-label="Other cost amount" className={`${input} w-32`} value={extraAmount} onChange={event => setExtraAmount(event.target.value)} placeholder="₹ Amount" />
        <button type="submit" disabled={busy || !extraLabel.trim() || !(Number(extraAmount) > 0)} className="min-h-11 rounded-lg bg-lime-700 px-3 text-sm font-bold text-white disabled:opacity-50">{busy ? 'Saving…' : 'Add'}</button>
        <button type="button" disabled={busy} className={smallButton} onClick={() => setForm('')}>Cancel</button>
      </form>}
    </div>
    {failure && <p role="alert" className="text-xs text-red-200">{failure}</p>}
  </div>
}

type TailorRateData = { tailors: string[]; rates: Record<string, Record<string, number>>; services: string[] }

function TailorOwnCosts({ tailor, data, usual, onSave }: { tailor: string; data: TailorRateData; usual: ServiceCostRate[]; onSave: (service: string, cost: number | null) => Promise<string | null> }) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const own = data.rates[tailor] || {}
  const services = Array.from(new Set([...usual.map(rate => rate.service), ...data.services])).sort((a, b) => a.localeCompare(b))
  const pending = services.filter(service => drafts[service] !== undefined && drafts[service].trim() !== (own[service] === undefined ? '' : String(own[service])))
  async function saveAll() {
    const values = pending.map(service => ({ service, value: drafts[service].trim() === '' ? null : Number(drafts[service]) }))
    if (values.some(({ value }) => value !== null && (!Number.isFinite(value) || value < 0))) { setNotice('Enter every cost as a number.'); return }
    setBusy('all'); setNotice('')
    const failed: string[] = []
    for (const { service, value } of values) {
      const error = await onSave(service, value === null ? null : Math.round(value * 100) / 100)
      if (error) failed.push(`${service}: ${error}`)
      else setDrafts(previous => { const next = { ...previous }; delete next[service]; return next })
    }
    setBusy('')
    setNotice(failed.length ? `Not saved — ${failed.join(' · ')}` : `Saved ${values.length} cost(s) for ${tailor}.`)
  }
  const saveAllButton = <button type="button" disabled={!pending.length || !!busy} className="min-h-11 rounded-lg bg-emerald-700 px-3 text-sm font-bold text-white disabled:opacity-50" onClick={() => void saveAll()}>{busy === 'all' ? 'Saving…' : `Save all changes${pending.length ? ` (${pending.length})` : ''}`}</button>
  return <div className="space-y-2">
    <p className="text-xs text-emerald-200">What you pay <b className="text-white">{tailor}</b> per piece. Fill in as many as you like, then press <b>Save all changes</b>. Leave blank to use the usual cost. It is used for this tailor’s outfits that have no cost set on the card, and is saved onto new outfits when they are assigned to {tailor}.</p>
    {saveAllButton}
    {notice && <p role="status" className="text-xs text-amber-200">{notice}</p>}
    {services.map(service => {
      const current = own[service] ?? null
      const draft = drafts[service] ?? (current === null ? '' : String(current))
      const changed = draft.trim() !== (current === null ? '' : String(current))
      const fallback = usual.find(rate => rate.service.toLowerCase() === service.toLowerCase())?.tailorCost ?? null
      return <form key={service} className="grid grid-cols-[1fr_7rem_auto] items-center gap-2 border-t border-emerald-900 py-2 text-sm" onSubmit={async event => {
        event.preventDefault()
        const value = draft.trim() === '' ? null : Number(draft)
        if (value !== null && (!Number.isFinite(value) || value < 0)) { setNotice('Enter the cost as a number.'); return }
        setBusy(service); setNotice('')
        const error = await onSave(service, value === null ? null : Math.round(value * 100) / 100)
        setBusy('')
        if (error) setNotice(`${service}: ${error}`)
        else setDrafts(previous => { const next = { ...previous }; delete next[service]; return next })
      }}>
        <span className="text-white">{service}<span className="block text-xs text-emerald-300">Usual cost {fallback === null ? 'not set' : money(fallback)}</span></span>
        <input type="number" min="0" step="1" inputMode="decimal" aria-label={`${tailor} ${service} tailor cost`} placeholder="Usual" className={input} value={draft} onChange={event => setDrafts(previous => ({ ...previous, [service]: event.target.value }))} />
        <button type="submit" disabled={!changed || !!busy} className={smallButton}>{busy === service ? 'Saving…' : 'Save'}</button>
      </form>
    })}
    {saveAllButton}
  </div>
}

function OutfitTypeCosts({ rates, onSave, tailorData, onSaveTailorRate }: {
  rates: ServiceCostRate[] | null
  onSave: (rate: ServiceCostRate, tailorCost: number | null) => Promise<string | null>
  tailorData?: TailorRateData | null
  onSaveTailorRate?: (tailor: string, service: string, cost: number | null) => Promise<string | null>
}) {
  const [drafts, setDrafts] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState('')
  const [notice, setNotice] = useState('')
  const [who, setWho] = useState('')
  if (!rates) return <p role="status" className="text-xs text-emerald-200">Loading outfit costs…</p>
  const picker = tailorData && onSaveTailorRate && <label className="block text-xs text-emerald-200">Whose cost?
    <select aria-label="Tailor cost for" className="mt-1 min-h-11 w-full rounded-lg bg-gray-950 p-2 text-white" value={who} onChange={event => setWho(event.target.value)}>
      <option value="">Usual cost (all tailors)</option>
      {tailorData.tailors.map(name => <option key={name} value={name}>{name}{tailorData.rates[name] && Object.keys(tailorData.rates[name]).length ? ` · ${Object.keys(tailorData.rates[name]).length} own cost(s)` : ''}</option>)}
    </select>
  </label>
  if (who && tailorData && onSaveTailorRate) return <div className="space-y-2">{picker}
    <TailorOwnCosts key={who} tailor={who} data={tailorData} usual={rates} onSave={(service, cost) => onSaveTailorRate(who, service, cost)} />
  </div>
  const pending = rates.filter(rate => drafts[rate.service] !== undefined && drafts[rate.service].trim() !== (rate.tailorCost === null ? '' : String(rate.tailorCost)))
  async function saveAll() {
    const values = pending.map(rate => ({ rate, value: drafts[rate.service].trim() === '' ? null : Number(drafts[rate.service]) }))
    if (values.some(({ value }) => value !== null && (!Number.isFinite(value) || value < 0))) { setNotice('Enter every cost as a number.'); return }
    setBusy('all'); setNotice('')
    const failed: string[] = []
    for (const { rate, value } of values) {
      const error = await onSave(rate, value === null ? null : Math.round(value * 100) / 100)
      if (error) failed.push(`${rate.service}: ${error}`)
      else setDrafts(previous => { const next = { ...previous }; delete next[rate.service]; return next })
    }
    setBusy('')
    setNotice(failed.length ? `Not saved — ${failed.join(' · ')}` : `Saved ${values.length} usual cost(s).`)
  }
  const saveAllButton = <button type="button" disabled={!pending.length || !!busy} className="min-h-11 rounded-lg bg-emerald-700 px-3 text-sm font-bold text-white disabled:opacity-50" onClick={() => void saveAll()}>{busy === 'all' ? 'Saving…' : `Save all changes${pending.length ? ` (${pending.length})` : ''}`}</button>
  return <div className="space-y-2">
    {picker}
    <p className="text-xs text-emerald-200">Usual tailor cost per piece for each outfit. It is used when the tailor has no cost of their own for that outfit. Fill in as many as you like, then press <b>Save all changes</b>. To change one order only, use “Edit tailor cost” on its card.</p>
    {notice && <p role="status" className="text-xs text-amber-200">{notice}</p>}
    {saveAllButton}
    {rates.map(rate => {
      const draft = drafts[rate.service] ?? (rate.tailorCost === null ? '' : String(rate.tailorCost))
      const changed = draft !== (rate.tailorCost === null ? '' : String(rate.tailorCost))
      return <form key={rate.service} className="grid grid-cols-[1fr_7rem_auto] items-center gap-2 border-t border-emerald-900 py-2 text-sm" onSubmit={async event => {
        event.preventDefault()
        const value = draft.trim() === '' ? null : Number(draft)
        if (value !== null && (!Number.isFinite(value) || value < 0)) { setNotice('Enter the cost as a number.'); return }
        setBusy(rate.service); setNotice('')
        const error = await onSave(rate, value === null ? null : Math.round(value * 100) / 100)
        setBusy('')
        if (error) setNotice(`${rate.service}: ${error}`)
        else setDrafts(previous => { const next = { ...previous }; delete next[rate.service]; return next })
      }}>
        <span className="text-white">{rate.service}<span className="block text-xs text-emerald-300">Client charge {rate.customerCharge === null ? 'not set' : money(rate.customerCharge)}</span></span>
        <input type="number" min="0" step="1" inputMode="decimal" aria-label={`${rate.service} tailor cost`} placeholder="Not set" className={input} value={draft} onChange={event => setDrafts(previous => ({ ...previous, [rate.service]: event.target.value }))} />
        <button type="submit" disabled={!changed || !!busy} className={smallButton}>{busy === rate.service ? 'Saving…' : 'Save'}</button>
      </form>
    })}
    {saveAllButton}
  </div>
}

export default function TailoringQueue({ orders, onOpen, storeId = 'fc', floor }: { orders: CustomerOrder[]; onOpen: (order: CustomerOrder) => void; storeId?: 'fc' | 'br'; floor?: { isAdmin: boolean; revision: number } }) {
  const [fullOrders, setFullOrders] = useState<CustomerOrder[] | null>(null)
  const [error, setError] = useState('')
  const [reload, setReload] = useState(0)
  const [view, setView] = useState<typeof floorViews[number]['id']>('jobs')
  const [lines, setLines] = useState<Map<string, ProfitLine> | null>(null)
  const [payments, setPayments] = useState<Map<string, TailorPayment> | null>(null)
  const [financeError, setFinanceError] = useState('')
  const [paidCount, setPaidCount] = useState(0)
  const [payFilter, setPayFilter] = useState('')
  const [expenses, setExpenses] = useState<Map<string, OrderExpense[]> | null>(null)
  const [rates, setRates] = useState<ServiceCostRate[] | null>(null)
  const [tailorData, setTailorData] = useState<TailorRateData | null>(null)
  const [financeReload, setFinanceReload] = useState(0)
  const isFloor = !!floor
  const [rangeStart, setRangeStart] = useState(() => {
    const date = new Date(`${indiaDate()}T00:00:00Z`)
    date.setUTCDate(date.getUTCDate() - (date.getUTCDay() + 6) % 7)
    return date.toISOString().slice(0, 10)
  })
  const [rangeEnd, setRangeEnd] = useState(() => indiaDate())
  const [payoutTailor, setPayoutTailor] = useState('Azeem')
  const revision = floor?.revision
  useEffect(() => {
    const controller = new AbortController()
    setError('')
    async function load() {
      try {
        const response = await fetch(`/api/fc/tailoring?storeId=${storeId}`, { cache: 'no-store', signal: controller.signal })
        const result = await response.json()
        if (!response.ok || !Array.isArray(result.orders)) throw new Error(result.error || 'Could not load the full tailoring queue')
        if (!controller.signal.aborted) setFullOrders(result.orders)
      } catch (failure) { if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load tailoring jobs') }
    }
    void load()
    return () => controller.abort()
  }, [storeId, orders, reload, revision])
  const isAdminFloor = !!floor?.isAdmin
  useEffect(() => {
    if (!isAdminFloor) return
    const controller = new AbortController()
    // Cost lists stay on screen while refreshing so unsaved typing in them is not lost.
    setLines(null); setPayments(null); setExpenses(null); setFinanceError('')
    async function read(url: string) {
      const response = await fetch(url, { cache: 'no-store', signal: controller.signal })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not load charges')
      return data
    }
    const fail = (failure: unknown) => { if (!controller.signal.aborted) setFinanceError(failure instanceof Error ? failure.message : 'Could not load charges') }
    void read(`/api/fc/profit?storeId=${storeId}&tailoring=1`).then(data => {
      if (controller.signal.aborted) return
      setLines(new Map((data.lines as ProfitLine[]).map(line => [`${line.orderId}:${line.id}`, line])))
      setRates(((data.rates || []) as ServiceCostRate[]).slice().sort((x, y) => x.service.localeCompare(y.service)))
    }).catch(fail)
    void read('/api/fc/tailors').then(data => {
      if (!controller.signal.aborted) setTailorData({ tailors: data.tailors || [], rates: data.rates || {}, services: data.services || [] })
    }).catch(fail)
    void read(`/api/fc/order-expenses?storeId=${storeId}`).then(data => {
      if (controller.signal.aborted) return
      const grouped = new Map<string, OrderExpense[]>()
      for (const expense of (data.expenses || []) as OrderExpense[]) grouped.set(expense.order_id, [...grouped.get(expense.order_id) || [], expense])
      setExpenses(grouped)
    }).catch(fail)
    void read(`/api/fc/tailor-payments?storeId=${storeId}`).then(data => {
      if (!controller.signal.aborted) setPayments(new Map((data.payments as TailorPayment[]).map(payment => [`${payment.order_id}:${payment.job_id}`, payment])))
    }).catch(fail)
    return () => controller.abort()
  }, [isAdminFloor, storeId, reload, revision, financeReload])
  const linesByOrder = useMemo(() => {
    const grouped = new Map<string, ProfitLine[]>()
    for (const line of Array.from(lines?.values() || [])) grouped.set(line.orderId, [...grouped.get(line.orderId) || [], line])
    return grouped
  }, [lines])
  async function send(url: string, method: string, body?: unknown) {
    try {
      const response = await fetch(url, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) })
      const data = await response.json()
      return response.ok ? { data } : { error: String(data.error || 'Not saved.') }
    } catch { return { error: 'Not saved. Check the connection and try again.' } }
  }
  async function addExpense(orderId: string, description: string, amount: number) {
    const result = await send(`/api/fc/order-expenses?storeId=${storeId}`, 'POST', { orderId, description, amount })
    if (result.error) return result.error
    setExpenses(previous => new Map(previous || []).set(orderId, [...previous?.get(orderId) || [], result.data.expense]))
    setPaidCount(count => count + 1)
    return null
  }
  async function removeExpense(orderId: string, id: string) {
    const result = await send(`/api/fc/order-expenses?storeId=${storeId}&id=${id}`, 'DELETE')
    if (result.error) return result.error
    setExpenses(previous => new Map(previous || []).set(orderId, (previous?.get(orderId) || []).filter(expense => expense.id !== id)))
    setPaidCount(count => count + 1)
    return null
  }
  async function saveTypeCost(rate: ServiceCostRate, tailorCost: number | null) {
    if (rate.customerCharge === null) return 'Set the client charge for this outfit in Finance first.'
    const result = await send('/api/fc/profit', 'POST', { action: 'rate', service: rate.service, customerCharge: rate.customerCharge, tailorCost, expectedRevision: rate.revision, requestId: createUuid() })
    if (result.error) return result.error
    setFinanceReload(value => value + 1)
    return null
  }
  async function saveTailorRate(tailorName: string, service: string, cost: number | null) {
    const result = await send('/api/fc/tailors', 'POST', { action: 'rate', tailorName, service, cost })
    if (result.error) return result.error
    setTailorData(previous => {
      if (!previous) return previous
      const own = { ...previous.rates[tailorName] || {} }
      if (cost === null) delete own[service]
      else own[service] = cost
      return { ...previous, rates: { ...previous.rates, [tailorName]: own } }
    })
    setFinanceReload(value => value + 1)
    return null
  }
  async function saveCost(line: ProfitLine, unitCost: number) {
    try {
      const response = await fetch('/api/fc/profit', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'job', storeId, orderId: line.orderId, jobId: line.id, tailorCost: unitCost, requestId: createUuid(), expectedRevision: line.costRevision || 0 }),
      })
      const data = await response.json()
      if (!response.ok) return data.error || 'Tailor cost was not saved.'
      const saved = { ...line, unitCost: Number(data.after?.unitCost ?? unitCost), costRevision: Number(data.after?.revision ?? (line.costRevision || 0) + 1), costSource: 'Order/job override' }
      setLines(previous => new Map(previous || []).set(`${line.orderId}:${line.id}`, saved))
      setPaidCount(count => count + 1)
      return null
    } catch { return 'Tailor cost was not saved. Check the connection and try again.' }
  }
  async function pay(line: ProfitLine, amount: number, reference: string) {
    try {
      const response = await fetch(`/api/fc/tailor-payments?storeId=${storeId}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: line.orderId, jobId: line.id, amount, reference }),
      })
      const data = await response.json()
      if (!response.ok) return data.error || 'Payment was not recorded.'
      setPayments(previous => new Map(previous || []).set(`${line.orderId}:${line.id}`, data.payment))
      setPaidCount(count => count + 1)
      return null
    } catch { return 'Payment was not recorded. Check the connection and try again.' }
  }
  const [stage, setStage] = useState(floor ? 'All' : 'Active')
  const [tailor, setTailor] = useState('')
  const [search, setSearch] = useState('')
  const [overdue, setOverdue] = useState(false)
  const [showScanner, setShowScanner] = useState(false)
  const [visibleCount, setVisibleCount] = useState(50)
  const jobs = useMemo(() => (fullOrders || (isFloor ? [] : orders)).filter(order => (isFloor || order.status !== 'Cancelled') && isTailoringOrder(order))
    .flatMap(order => (order.garments || []).map(job => ({ order, job, stage: order.status === 'Cancelled' ? 'Cancelled' : tailoringStage(job, order) }))), [fullOrders, orders, isFloor])
  const sentRows = useMemo(() => fullOrders ? tailorJobsSentInRange(fullOrders, payoutTailor, rangeStart, rangeEnd) : [], [fullOrders, payoutTailor, rangeStart, rangeEnd])
  const otherTailorNames = useMemo(() => Array.from(new Set((fullOrders || []).flatMap(order => (order.garments || []).flatMap(job => [job.tailorName, ...(job.tailoringHistory || []).map(event => event.tailorName)]))
    .filter((name): name is string => !!name && !TAILOR_MASTERS.includes(canonicalTailorName(name) as typeof TAILOR_MASTERS[number])))).sort(), [fullOrders])
  const sentTotals = useMemo(() => {
    const totals = { bills: new Set(sentRows.map(row => row.orderId)).size, jobs: sentRows.length, pieces: sentRows.reduce((sum, row) => sum + row.quantity, 0), cost: 0, paid: 0, toPay: 0, withTailor: 0, missingCost: 0 }
    for (const row of sentRows) {
      const line = lines?.get(`${row.orderId}:${row.jobId}`)
      const payment = payments?.get(`${row.orderId}:${row.jobId}`)
      const cost = line ? lineCost(line, payment) : null
      if (cost === null) { totals.missingCost += row.quantity; continue }
      totals.cost += cost
      if (payment) totals.paid += cost
      else if (payable(row.stage)) totals.toPay += cost
      else totals.withTailor += cost
    }
    return totals
  }, [sentRows, lines, payments])
  const tailors = [...TAILOR_MASTERS]
  const today = indiaDate()
  const filtered = jobs.filter(entry => (stage === 'All' || stage === 'Active' && !['Delivered', 'Cancelled'].includes(entry.stage) || entry.stage === stage)
    && (!tailor || (tailor === '__unassigned' ? !entry.job.tailorName : canonicalTailorName(entry.job.tailorName) === tailor))
    && (!payFilter || isAdminFloor && payments && (() => {
      const key = `${entry.order.id}:${entry.job.id}`
      if (payFilter === 'paid') return payments.has(key)
      return !payments.has(key) && entry.stage !== 'Cancelled' && !!entry.job.tailorName && payable(entry.stage)
    })())
    && (!overdue || entry.stage !== 'Delivered' && !!entry.job.dueDate && entry.job.dueDate < today)
    && [entry.order.customerName, entry.order.phone, entry.order.customerPhone, entry.order.orderNumber, entry.job.type].some(value => String(value || '').toLowerCase().includes(search.trim().toLowerCase())))
  return <section aria-label="Tailoring queue" className={isFloor ? 'space-y-5 rounded-2xl bg-[#0a0a0a] p-3 text-white sm:p-5' : 'space-y-3'}>
    {floor && <>
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-black uppercase tracking-widest text-lime-300">Offline tailoring</p>
          <h2 className="text-2xl font-black sm:text-3xl">{storeId.toUpperCase()} Tailor Floor</h2>
        </div>
        <button type="button" className={`${smallButton} flex items-center gap-2 bg-[#111]`} onClick={() => setReload(value => value + 1)}><RefreshCw size={16} aria-hidden="true" />Refresh floor</button>
      </header>
      <nav aria-label="Offline Tailor Floor views" className="flex flex-wrap gap-1 border-y border-gray-800 py-1">
        {floorViews.filter(item => !item.admin || isAdminFloor).map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" aria-pressed={view === id} onClick={() => setView(id)}
            className={`flex min-h-11 flex-1 items-center justify-center gap-2 rounded-lg px-2 py-2 text-xs font-bold sm:flex-none sm:px-4 ${view === id ? 'bg-lime-300/10 text-lime-300' : 'text-gray-400 hover:bg-[#111] hover:text-white'}`}>
            <Icon size={17} className="shrink-0" aria-hidden="true" />{label}
          </button>
        ))}
      </nav>
    </>}
    {floor && !fullOrders && !error && <p role="status">Loading {storeId.toUpperCase()} tailoring history…</p>}
    {error && <div role="alert" className="rounded-xl bg-red-950 p-3 text-sm text-red-200">{error}. Cached jobs may be incomplete.<button type="button" className="ml-2 min-h-11 underline" onClick={() => setReload(previous => previous + 1)}>Retry queue</button></div>}
    {isAdminFloor && financeError && <p role="alert" className="rounded-xl bg-amber-950 p-3 text-sm text-amber-100">{financeError}</p>}
    {(isFloor ? view === 'scan' : showScanner) && <TailorSlipScanner orders={fullOrders || orders} isAdmin={isAdminFloor} lines={lines} payments={payments} onPay={pay}
      onReceived={saved => setFullOrders(previous => (previous || orders).map(entry => entry.id === saved.id ? saved : entry))} />}
    {isFloor && view === 'weekly' && <section aria-label="Tailor payout by dates" className="space-y-3">
      <div>
        <h3 className="text-lg font-black">Tailor payout by dates</h3>
        <p className="text-sm text-gray-400">Only jobs <b className="text-gray-200">sent to the selected tailor</b> between the start and end dates (both included, India time). AZI, AZIM and Azeem Bhai all count as <b className="text-gray-200">Azeem</b>. A job sent again for rework is listed once with every sent date.</p>
      </div>
      <div className={`${floorPanel} grid gap-3 p-3 sm:grid-cols-3 sm:p-4`}>
        <label className="text-xs text-gray-400">Tailor
          <select aria-label="Payout tailor" className="mt-1 min-h-11 w-full rounded-lg bg-gray-950 p-2 text-white" value={payoutTailor} onChange={event => setPayoutTailor(event.target.value)}>
            {TAILOR_MASTERS.map(name => <option key={name} value={name}>{name}</option>)}
            <option value="">All three masters</option>
            {!!otherTailorNames.length && <option value="__other">Other names — review ({otherTailorNames.join(', ')})</option>}
          </select>
        </label>
        <label className="text-xs text-gray-400">Start date
          <input type="date" aria-label="Payout start date" className={`${input} mt-1 w-full`} value={rangeStart} max={rangeEnd || undefined} onChange={event => setRangeStart(event.target.value)} />
        </label>
        <label className="text-xs text-gray-400">End date
          <input type="date" aria-label="Payout end date" className={`${input} mt-1 w-full`} value={rangeEnd} min={rangeStart || undefined} onChange={event => setRangeEnd(event.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-3">
          {([['This week', 0], ['Last week', 1]] as const).map(([label, weeksAgo]) => <button key={label} type="button" className={smallButton} onClick={() => {
            const monday = new Date(`${indiaDate()}T00:00:00Z`)
            monday.setUTCDate(monday.getUTCDate() - (monday.getUTCDay() + 6) % 7 - weeksAgo * 7)
            setRangeStart(monday.toISOString().slice(0, 10))
            setRangeEnd(weeksAgo ? new Date(monday.getTime() + 6 * 86400000).toISOString().slice(0, 10) : indiaDate())
          }}>{label}</button>)}
          <button type="button" className={smallButton} onClick={() => { setRangeStart(`${indiaDate().slice(0, 8)}01`); setRangeEnd(indiaDate()) }}>This month</button>
          <span className="flex items-center text-xs text-gray-400">Example: Azeem · 12 Dec 2026 to 24 Dec 2026</span>
        </div>
      </div>
      {rangeStart && rangeEnd && rangeStart > rangeEnd && <p role="alert" className="rounded-xl bg-red-950 p-3 text-sm text-red-200">Start date is after end date. Pick the earlier date as start.</p>}
      {!error && fullOrders && rangeStart <= rangeEnd && <>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-3 xl:grid-cols-6">
          {[
            ['Bills', String(sentTotals.bills), 'text-lime-300'],
            ['Jobs sent', String(sentTotals.jobs), 'text-lime-300'],
            ['Pieces', String(sentTotals.pieces), 'text-sky-300'],
            ...(isAdminFloor ? [
              ['Tailor cost total', money(sentTotals.cost), 'text-white'],
              ['Already paid', money(sentTotals.paid), 'text-lime-300'],
              ['To pay now', money(sentTotals.toPay), 'text-amber-300'],
            ] as [string, string, string][] : []),
          ].map(([label, value, tone]) => <div key={label} className={`${floorPanel} p-3 sm:p-4`}><dt className="text-xs font-bold uppercase text-gray-400">{label}</dt><dd className={`mt-1 text-2xl font-black ${tone}`}>{value}</dd></div>)}
        </dl>
        {isAdminFloor && <p className="text-xs text-gray-400">To pay now counts only jobs received back from the tailor and not yet marked paid. Still with tailor / not payable yet: {money(sentTotals.withTailor)}{sentTotals.missingCost ? ` · ${sentTotals.missingCost} piece(s) have no tailor cost set and are not in the money totals` : ''}.</p>}
        {!!sentRows.length && <div className="flex flex-wrap gap-2">
          <button type="button" className={smallButton} onClick={() => {
            const cell = (value: string | number) => `"${String(value).replace(/"/g, '""')}"`
            const rows = [['Tailor', 'Recorded as', 'Sent date(s)', 'Bill', 'Customer', 'Garment', 'Qty', 'Stage', 'Received back', ...(isAdminFloor ? ['Tailor cost', 'Payment'] : [])],
              ...sentRows.map(row => {
                const line = lines?.get(`${row.orderId}:${row.jobId}`)
                const payment = payments?.get(`${row.orderId}:${row.jobId}`)
                const cost = line ? lineCost(line, payment) : null
                return [row.tailor, row.recordedNames.join(' / '), row.sentDates.join(' / '), row.orderNumber, row.customerName, row.garment, row.quantity, row.stage, row.receivedDate || '',
                  ...(isAdminFloor ? [cost === null ? 'Cost not set' : cost, payment ? `Paid ${indiaDate(new Date(payment.paid_at))}` : payable(row.stage) ? 'To pay' : 'Not payable yet'] : [])]
              })]
            const blob = new Blob([rows.map(row => row.map(cell).join(',')).join('\n')], { type: 'text/csv' })
            const link = document.createElement('a')
            link.href = URL.createObjectURL(blob)
            link.download = `tailor-payout-${(payoutTailor || 'all-masters').replace(/\s+/g, '-').toLowerCase()}-${rangeStart}-to-${rangeEnd}.csv`
            link.click()
            URL.revokeObjectURL(link.href)
          }}>Download CSV</button>
          <button type="button" className={smallButton} onClick={() => window.print()}>Print payout statement</button>
        </div>}
        {sentRows.length ? <div className={`${floorPanel} overflow-x-auto`}><table className="w-full min-w-[720px] text-left text-sm">
          <thead className="text-xs uppercase text-gray-400"><tr>{['Sent', 'Bill · Customer', 'Garment', 'Stage', ...(isAdminFloor ? ['Tailor cost', 'Payment'] : [])].map(label => <th key={label} scope="col" className="p-3">{label}</th>)}</tr></thead>
          <tbody>{sentRows.map(row => {
            const line = lines?.get(`${row.orderId}:${row.jobId}`)
            const payment = payments?.get(`${row.orderId}:${row.jobId}`)
            const cost = line ? lineCost(line, payment) : null
            return <tr key={`${row.orderId}:${row.jobId}`} className="border-t border-gray-800">
              <td className="p-3">{row.sentDates.join(', ')}{row.trips > row.sentDates.length ? <span className="block text-xs text-gray-400">{row.trips} trips</span> : null}
                {row.recordedNames.some(name => name !== row.tailor) && <span className="block text-xs text-gray-400">recorded as {row.recordedNames.join(' / ')}</span>}</td>
              <td className="p-3"><button type="button" className="min-h-11 text-left font-bold text-lime-200 underline" onClick={() => { const order = fullOrders.find(entry => entry.id === row.orderId); if (order) onOpen(order) }}>{row.orderNumber}</button>
                <span className="block text-gray-300">{row.customerName}</span></td>
              <td className="p-3">{row.garment} × {row.quantity}{row.dueDate && <span className="block text-xs text-gray-400">Due {row.dueDate}</span>}</td>
              <td className="p-3">{row.stage}{row.receivedDate && <span className="block text-xs text-gray-400">Received {row.receivedDate}</span>}</td>
              {isAdminFloor && <td className="p-3">{cost === null ? <span className="text-amber-300">Cost not set</span> : money(cost)}</td>}
              {isAdminFloor && <td className="p-3">{payment ? <span className="text-lime-300">✓ Paid {indiaDate(new Date(payment.paid_at))}</span> : payable(row.stage) ? <span className="text-amber-300">To pay</span> : <span className="text-gray-400">Not payable yet</span>}</td>}
            </tr>
          })}</tbody>
        </table></div> : <p className={`${floorPanel} p-4 text-sm text-gray-400`}>No jobs were sent to {payoutTailor === '__other' ? 'other tailor names' : payoutTailor || 'the three masters'} between {rangeStart} and {rangeEnd}. Jobs without a recorded sent date cannot appear here — mark them “Sent to tailor” on the job card first.</p>}
      </>}
    </section>}
    {isAdminFloor && view === 'payments' && <section aria-label="Payments and margin" className={`${floorPanel} p-3 sm:p-4`}><TailorOrderFinance storeId={storeId} revision={`${revision}:${reload}:${paidCount}:${financeReload}`} /></section>}
    {isAdminFloor && <section aria-label="Tailor cost per outfit" hidden={view !== 'rates'} className={`${floorPanel} p-3 sm:p-4`}>
      <h3 className="mb-3 text-lg font-black">Tailor cost per outfit</h3>
      <OutfitTypeCosts rates={rates} onSave={saveTypeCost} tailorData={tailorData} onSaveTailorRate={saveTailorRate} />
    </section>}
    {(!isFloor || view === 'jobs') && <>
    {!isFloor && <button type="button" aria-expanded={showScanner} className="flex min-h-11 items-center gap-2 rounded-xl border border-lime-700 px-3 text-sm font-bold text-lime-200" onClick={() => setShowScanner(value => !value)}><QrCode size={16} aria-hidden="true" />{showScanner ? 'Hide slip scanner' : 'Scan returned tailor copies'}</button>}
    <p className={isFloor ? 'text-sm text-gray-400' : 'text-xs text-emerald-200'}>{isFloor ? 'Open a job to assign it, mark it sent or received, or review its history.' : 'Only garment jobs need progress tracking. Separate requests and garments remain independent.'}</p>
    <div className={isFloor ? `${floorPanel} space-y-3 p-3` : 'space-y-3'}>
      <div className={isFloor ? 'relative' : undefined}>
        {isFloor && <Search size={16} className="absolute left-3 top-3.5 text-gray-400" aria-hidden="true" />}
        <input aria-label="Search tailoring jobs" className={isFloor ? `${input} w-full pl-9` : 'min-h-11 w-full rounded-xl border border-emerald-700 bg-gray-950 p-3 text-white'} value={search} onChange={event => setSearch(event.target.value)} placeholder="Customer, phone, garment or request number" />
      </div>
      <div className={isFloor ? 'grid grid-cols-2 gap-2 sm:grid-cols-4 sm:items-end' : 'grid grid-cols-2 gap-2'}>
      <label className={isFloor ? 'text-xs text-gray-400' : 'text-xs text-emerald-200'}>Stage<select aria-label="Tailoring stage filter" className="mt-1 min-h-11 w-full rounded-lg bg-gray-950 p-2 text-white" value={stage} onChange={event => setStage(event.target.value)}>{['Active', 'All', ...TAILORING_STAGES, ...(floor ? ['Cancelled'] : [])].map(value => <option key={value}>{value}</option>)}</select></label>
      <label className={isFloor ? 'text-xs text-gray-400' : 'text-xs text-emerald-200'}>Tailor<select aria-label="Tailoring tailor filter" className="mt-1 min-h-11 w-full rounded-lg bg-gray-950 p-2 text-white" value={tailor} onChange={event => setTailor(event.target.value)}><option value="">All tailors</option><option value="__unassigned">Not assigned</option>{tailors.map(name => <option key={name}>{name}</option>)}</select></label>
    {isAdminFloor && <label className="block text-xs text-gray-400">Tailor payment<select aria-label="Tailor payment filter" className="mt-1 min-h-11 w-full rounded-lg bg-gray-950 p-2 text-white" value={payFilter} onChange={event => setPayFilter(event.target.value)}>
      <option value="">All jobs</option><option value="unpaid">✗ Back from tailor, not paid</option><option value="paid">✓ Tailor paid</option>
    </select></label>}
    <label className="flex min-h-11 items-center gap-2 text-xs text-amber-200"><input type="checkbox" checked={overdue} onChange={event => setOverdue(event.target.checked)} />Overdue jobs only</label>
    </div>
    </div>
    {(!isFloor || fullOrders) && <p className={isFloor ? 'text-xs font-bold uppercase tracking-wide text-gray-400' : 'text-xs text-emerald-200'}>{filtered.length} garment job(s)</p>}
    {!filtered.length && (!floor || fullOrders) && <p className="rounded-xl border border-emerald-800 p-4 text-sm text-emerald-200">No tailoring jobs match these filters.</p>}
    <div className={isFloor ? 'grid items-start gap-3 xl:grid-cols-2' : 'space-y-3'}>
    {(isFloor ? filtered.slice(0, visibleCount) : filtered).map(({ order, job, stage: jobStage }) => <div key={`${order.id}:${job.id}`} className={`space-y-3 rounded-2xl border p-4 ${appOrderTone(order) || (isFloor ? 'border-gray-800 bg-[#111]' : 'border-violet-800 bg-violet-950/20')}`}><button type="button" onClick={() => onOpen(order)} className="w-full space-y-2 text-left">
      <div className="flex justify-between gap-2"><strong className="text-white">{job.type} × {job.quantity}</strong><span className="rounded-full bg-emerald-900 px-2 py-1 text-xs text-lime-200">{jobStage}</span></div>
      <p className="text-sm text-violet-100">{order.customerName} · {order.phone || order.customerPhone || 'No phone'}</p>
      <CustomerAppSource order={order} />
      <p className="text-xs text-emerald-200">{order.appMarket === 'GB' && '🇬🇧 '}{order.orderNumber} · Tailor: {job.tailorName || 'Not assigned'}</p>
      <p className={`text-xs ${jobStage !== 'Delivered' && job.dueDate < today ? 'text-amber-200' : 'text-emerald-200'}`}>Due {job.dueDate || 'not set'} · Open request to update this garment</p>
    </button>
      {isAdminFloor && (() => {
        const line = lines?.get(`${order.id}:${job.id}`)
        return <CardFinance line={line} loaded={!!lines} payment={payments?.get(`${order.id}:${job.id}`)} stage={jobStage} hasTailor={!!job.tailorName}
          orderLines={linesByOrder.get(order.id) || []} payments={payments} extras={expenses?.get(order.id) || []}
          onAddExtra={(description, amount) => addExpense(order.id, description, amount)} onRemoveExtra={id => removeExpense(order.id, id)}
          onPay={reference => line ? pay(line, line.unitCost === null ? 0 : Math.round(line.unitCost * line.quantity * 100) / 100, reference) : Promise.resolve('Charges not loaded')}
          onCost={unitCost => line ? saveCost(line, unitCost) : Promise.resolve('Charges not loaded')} />
      })()}
    </div>)}
    </div>
    {isFloor && filtered.length > visibleCount && <button type="button" className={smallButton} onClick={() => setVisibleCount(count => count + 50)}>Show more jobs</button>}
    </>}
  </section>
}
