'use client'

import React, { useEffect, useState } from 'react'
import type { CustomerAppQuote } from '@/lib/offline-bill'
import { billMoney } from '@/lib/order-currency'

const input = 'min-h-11 w-full min-w-0 rounded-lg border border-sky-700 bg-gray-950 px-3 py-2 text-base text-white sm:text-sm'
const button = 'min-h-11 rounded-lg border border-sky-500 px-3 py-2 text-sm font-bold text-sky-100 disabled:opacity-40'
const money = (value: number) => `₹${value.toLocaleString('en-IN')}`
const SHOPIFY_ADMIN = 'https://admin.shopify.com/store/0a939e-5c'
const numericId = (gid?: string) => gid?.split('/').pop() || ''

type Order = { id: string; appIntakeKind?: string; appMarket?: 'GB'; quote?: CustomerAppQuote; quoteEstimate?: number; shopifyOrderId?: string; shopifyDraftId?: string; status?: string }

/** Quote form for Customer App custom design requests, and Shopify links for editing paid app orders. */
export default function CustomerAppQuotePanel({ order, hideMoney, onSent, onCancelled }: { order: Order; hideMoney?: boolean; onSent: (quote: CustomerAppQuote) => void; onCancelled?: (reason: string) => void }) {
  const sent = order.quote
  const uk = order.appMarket === 'GB'
  const pounds = billMoney(order)
  const [fabric, setFabric] = useState(String(sent?.uk?.base.fabric ?? sent?.fabric ?? ''))
  const [tailoring, setTailoring] = useState(String(sent?.uk?.base.tailoring ?? sent?.tailoring ?? (order.quoteEstimate || '')))
  const [readyBy, setReadyBy] = useState(sent?.readyBy || '')
  const [message, setMessage] = useState(sent?.message || '')
  const [callRequested, setCallRequested] = useState(!!sent?.callRequested)
  const [notified, setNotified] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [whatsapp, setWhatsapp] = useState<string | null>(null)
  const prefill = order.appIntakeKind === 'quote' && !sent && !hideMoney
  // Start from the fabric the customer chose in the app; staff can change it before sending.
  useEffect(() => {
    if (!prefill) return
    let live = true
    fetch(`/api/fc/customer-app/quote?orderId=${encodeURIComponent(order.id)}`, { credentials: 'include' })
      .then(response => response.ok ? response.json() : null)
      .then((estimate: { fabric?: number; tailoring?: number } | null) => {
        if (!live || !estimate) return
        if (estimate.fabric) setFabric(current => current || String(estimate.fabric))
        if (estimate.tailoring) setTailoring(current => current || String(estimate.tailoring))
      })
      .catch(() => undefined)
    return () => { live = false }
  }, [prefill, order.id])
  const shopifyAdmin = uk ? 'https://admin.shopify.com/store/ztejgd-dg' : SHOPIFY_ADMIN
  const shopifyLink = order.shopifyOrderId ? `${shopifyAdmin}/orders/${numericId(order.shopifyOrderId)}` : order.shopifyDraftId ? `${shopifyAdmin}/draft_orders/${numericId(order.shopifyDraftId)}` : ''
  const deposit = Math.round(Number(tailoring || 0) * 0.2)
  const dueNow = Math.round(Number(fabric || 0)) + deposit

  if (order.appIntakeKind !== 'quote') return <div className="space-y-2 rounded-xl border border-sky-400/60 bg-sky-950/30 p-3 text-sm text-sky-100">
    {sent && !hideMoney && <p>Paid quote: fabric {money(sent.fabric)} + tailoring {money(sent.tailoring)} ({money(sent.dueNow)} paid in the app, balance {money(sent.balance)}).</p>}
    <p>To change items or prices on this paid online order, edit it in Shopify (Order → Edit). Measurements, instructions and photos can be edited below.</p>
    {shopifyLink && <a className={`${button} inline-flex items-center`} href={shopifyLink} target="_blank" rel="noreferrer">Edit in Shopify</a>}
  </div>

  if (hideMoney) return null
  const send = async () => {
    setBusy(true); setError(''); setWhatsapp(null)
    try {
      const response = await fetch('/api/fc/customer-app/quote', { method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, fabric: Number(fabric || 0), tailoring: Number(tailoring || 0), readyBy, message, callRequested }) })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Could not send the quote')
      setWhatsapp(result.whatsapp)
      setNotified(result.notified === true)
      onSent(result.quote)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not send the quote')
    } finally { setBusy(false) }
  }
  const cancel = async () => {
    const reason = window.prompt('Why is this request being cancelled? The customer will see it as cancelled in the app.')?.trim()
    if (!reason) return
    setBusy(true); setError('')
    try {
      const response = await fetch('/api/fc/customer-app/quote', { method: 'DELETE', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId: order.id, reason }) })
      const result = await response.json().catch(() => ({}))
      if (!response.ok) throw new Error(result.error || 'Could not cancel the request')
      onCancelled?.(reason)
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not cancel the request')
    } finally { setBusy(false) }
  }
  return <section aria-label="Send quote" className="space-y-3 rounded-xl border border-sky-400/60 bg-sky-950/30 p-3 text-sm text-sky-100">
    <h3 className="font-bold">{sent ? `Quote sent${(sent.revision || 1) > 1 ? ` · update ${(sent.revision || 1) - 1}` : ''}` : 'Send quote to customer'}</h3>
    {uk && <p className="rounded-lg bg-fuchsia-950 p-3 text-fuchsia-100">🇬🇧 UK custom order. Enter Indian base prices below; the app applies 3x in INR, then converts to GBP at the current rate when you send. Shipping via our UK warehouse is included. Do not enter already-tripled prices.</p>}
    {sent?.uk && <p className="font-semibold text-fuchsia-200">Customer quote: £{sent.uk.total.toFixed(2)} total, £{sent.uk.dueNow.toFixed(2)} to confirm. Rate dated {sent.uk.rate.date}. Internal bill/receipt values remain INR.</p>}
    {sent && <p>Sent {new Date(sent.sentAt).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}{sent.sentBy ? ` by ${sent.sentBy}` : ''}: fabric {money(sent.fabric)}, tailoring {money(sent.tailoring)}, customer pays {money(sent.dueNow)} now. Waiting for payment in the app. You can revise it below until they pay.</p>}
    <div className="grid gap-2 sm:grid-cols-2">
      <label className="block text-xs">Fabric (₹){prefill && <span className="text-sky-300"> · as chosen by customer, change if required</span>}<input className={input} inputMode="numeric" value={fabric} onChange={event => setFabric(event.target.value.replace(/[^\d]/g, ''))} /></label>
      <label className="block text-xs">Tailoring total (₹)<input className={input} inputMode="numeric" value={tailoring} onChange={event => setTailoring(event.target.value.replace(/[^\d]/g, ''))} /></label>
      <label className="block text-xs">Ready by<input className={input} type="date" value={readyBy} onChange={event => setReadyBy(event.target.value)} /></label>
    </div>
    <label className="block text-xs">Message to customer<textarea className={input} rows={3} maxLength={600} value={message} onChange={event => setMessage(event.target.value)} placeholder="Design notes, fabric suggestion, trial date…" /></label>
    <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" className="h-5 w-5" checked={callRequested} onChange={event => setCallRequested(event.target.checked)} />Designer would like to get in touch with the customer</label>
    {uk ? <p>Customer pays now ≈ <strong className="text-fuchsia-200">{pounds(dueNow * 3)}</strong> (fabric + 20% tailoring deposit {pounds(deposit * 3)}). Balance ≈ {pounds(Math.max(0, Number(tailoring || 0) - deposit) * 3)} after design approval. <span className="text-xs text-fuchsia-200">Indian base {money(dueNow)} × 3, converted at the order rate; the exact £ is fixed at today's rate when you send.</span></p>
      : <p>Customer pays now: <strong>{money(dueNow)}</strong> (fabric + 20% tailoring deposit {money(deposit)}). Balance {money(Math.max(0, Number(tailoring || 0) - deposit))} after design approval.</p>}
    {error && <p role="alert" className="text-red-200">{error}</p>}
    {notified !== null && <p role="status" className="rounded-lg bg-sky-900 p-2 text-xs">{notified ? 'Saved. The customer was sent a WhatsApp message and sees the updated quote in the app.' : 'Saved. The customer sees "Quote updated" in the app. Tap Send on WhatsApp to message them too.'}</p>}
    <div className="flex flex-wrap gap-2">
      <button type="button" className={`${button} bg-sky-800`} disabled={busy || dueNow < 1} onClick={() => void send()}>{busy ? 'Saving…' : sent ? 'Update quote' : 'Send quote'}</button>
      {whatsapp && <a className={`${button} inline-flex items-center bg-green-800`} href={whatsapp} target="_blank" rel="noreferrer">Send on WhatsApp</a>}
      {shopifyLink && <a className={`${button} inline-flex items-center`} href={shopifyLink} target="_blank" rel="noreferrer">Open in Shopify</a>}
      <button type="button" className={`${button} ml-auto border-red-400 text-red-200`} disabled={busy} onClick={() => void cancel()}>Cancel request</button>
    </div>
    <p className="text-xs text-sky-200">The customer gets a "Quote updated" alert in the app and approves the cost under My Orders by paying fabric + 20% deposit. Paying turns these bills into a normal paid Customer App order.</p>
  </section>
}
