'use client'

import { useCallback, useEffect, useState } from 'react'
import { WHATSAPP_KINDS, WHATSAPP_KIND_LABELS, type WhatsAppKind } from '@/lib/whatsapp-kinds'

interface OutboxRow { id: number; kind: WhatsAppKind; status: string; detail: string | null; created_at: string; sent_at: string | null; orderNumber: string | null; customerName: string | null }
interface Status { configured: boolean; templates: Record<WhatsAppKind, boolean>; webhookReady: boolean; recent: OutboxRow[] }

const buttonClass = 'rounded-xl border border-emerald-200 px-3 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50'
const STATUS_LABEL: Record<string, string> = { pending: '⏳ Waiting', sending: '📤 Sending', sent: '✅ Sent', failed: '⚠️ Failed', skipped: '⏭️ Not sent' }
const when = (value: string) => new Date(value).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })

export default function WhatsAppUpdates() {
  const [status, setStatus] = useState<Status | null>(null)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')
  const [busy, setBusy] = useState(false)

  const load = useCallback(async () => {
    setError('')
    const response = await fetch('/api/whatsapp/outbox', { cache: 'no-store', credentials: 'include' })
    const data = await response.json().catch(() => null)
    if (!response.ok) { setStatus(null); setError(data?.error || 'Could not load WhatsApp updates.'); return }
    setStatus(data as Status)
  }, [])

  useEffect(() => { void load() }, [load])

  async function sendNow() {
    setBusy(true); setError(''); setNotice('')
    try {
      const response = await fetch('/api/whatsapp/outbox', { method: 'POST', credentials: 'include' })
      const data = await response.json().catch(() => null)
      if (!response.ok) throw new Error(data?.error || 'Sending failed.')
      setNotice(`Sent ${data.sent} · failed ${data.failed} · not sent ${data.skipped}`)
      await load()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Sending failed.')
    } finally { setBusy(false) }
  }

  return (
    <section aria-labelledby="whatsapp-updates-heading" className="space-y-5 text-emerald-950">
      <header>
        <h2 id="whatsapp-updates-heading" className="text-2xl font-bold">WhatsApp (Bitespeed)</h2>
        <p className="text-sm text-emerald-700">Order updates go out automatically from the Poshakh WhatsApp number. Broadcasts are sent from Bitespeed.</p>
      </header>

      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}

      {status && <>
        <div className={`rounded-2xl border p-4 text-sm ${status.configured ? 'border-lime-200 bg-lime-50' : 'border-amber-200 bg-amber-50'}`}>
          <p className="font-bold">{status.configured ? '🟢 Bitespeed is connected' : '🟡 Bitespeed is not connected yet'}</p>
          <p className="mt-1">{status.configured
            ? 'When staff move an order forward, the customer gets a WhatsApp message within a minute.'
            : 'Order updates are being queued but not sent. Once the Bitespeed API key is added, new updates send automatically. Anything older than 2 days is never sent.'}</p>
          <ul className="mt-2 grid gap-1 sm:grid-cols-2">
            {WHATSAPP_KINDS.map(kind => <li key={kind}>{status.templates[kind] ? '✅' : '➖'} {WHATSAPP_KIND_LABELS[kind]}{status.templates[kind] ? '' : ' (no template yet)'}</li>)}
            <li>{status.webhookReady ? '✅' : '➖'} STOP replies remove the customer from broadcasts</li>
          </ul>
        </div>

        <div className="space-y-2 rounded-2xl border border-emerald-100 bg-white p-4 text-sm">
          <h3 className="text-lg font-bold">Broadcast list</h3>
          <p className="text-emerald-800">Customers who agreed to WhatsApp messages, tagged by store, spend and last visit. Upload this file in Bitespeed → Contacts, then pick a tag when sending a broadcast.</p>
          <a className={`${buttonClass} inline-block`} href="/api/marketing/contacts?channel=whatsapp&format=bitespeed">Download broadcast list</a>
        </div>

        <div className="space-y-3 rounded-2xl border border-emerald-100 bg-white p-4 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-lg font-bold">Recent order updates</h3>
            <div className="flex gap-2">
              <button type="button" className={buttonClass} onClick={() => void load()}>Refresh</button>
              <button type="button" className={buttonClass} disabled={busy || !status.configured} onClick={() => void sendNow()}>{busy ? 'Sending…' : 'Send waiting now'}</button>
            </div>
          </div>
          {status.recent.length ? (
            <ul className="divide-y divide-emerald-50">
              {status.recent.map(row => (
                <li key={row.id} className="flex flex-wrap justify-between gap-2 py-2">
                  <span><strong>{row.orderNumber || 'Order'}</strong> · {row.customerName || 'Customer'} · {WHATSAPP_KIND_LABELS[row.kind]}</span>
                  <span className="text-emerald-700">{STATUS_LABEL[row.status] || row.status}{row.detail ? ` — ${row.detail}` : ''} · {when(row.sent_at || row.created_at)}</span>
                </li>
              ))}
            </ul>
          ) : <p className="text-emerald-700">No order updates yet. They appear here when bills are saved or orders move to Trial, Ready or Delivered.</p>}
        </div>
      </>}
    </section>
  )
}
