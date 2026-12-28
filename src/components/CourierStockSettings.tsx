'use client'

import { useEffect, useState } from 'react'

interface CourierState {
  settings: { enabled: boolean }
  tokenConfigured: boolean
  events: Array<{ id: string; payload: { awb: string; order_id: string; current_status: string }; error: string | null }>
  latest: { payload: { awb: string; current_status: string }; state: string; received_at: string } | null
}

export default function CourierStockSettings() {
  const [data, setData] = useState<CourierState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [message, setMessage] = useState('')
  async function load() {
    const response = await fetch('/api/courier/stock', { cache: 'no-store' })
    const result = await response.json()
    if (!response.ok) throw new Error(result.error || 'Could not load pickup stock')
    setData(result)
  }
  useEffect(() => { void load().catch(error => setError(error.message)) }, [])
  async function action(body: object) {
    setBusy(true); setError(''); setMessage('')
    try {
      const response = await fetch('/api/courier/stock', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
      })
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not update pickup stock')
      setMessage(result.state === 'pending' ? 'Update still needs review. See the reason below; no success is assumed.' : 'Courier stock action saved.')
      await load()
    } catch (error) { setError(error instanceof Error ? error.message : 'Courier stock action failed') }
    finally { setBusy(false) }
  }
  return <section aria-label="Courier pickup stock" className="mb-6 space-y-3 rounded-lg border border-gray-300 bg-white p-6 text-gray-900">
    <h2 className="text-xl font-semibold">Shiprocket pickup-based stock</h2>
    <p className="text-sm">When enabled, Shopify fulfillment alone does not deduct stock. Verified outbound Picked up / In transit updates deduct only the items on that AWB, once.</p>
    <p className="text-sm">Webhook URL: <code>https://app.poshakhfabrics.com/api/courier/tracking</code>. In Shiprocket, open Settings → API → Webhooks, enable this URL and set its security token to the server&apos;s SHIPROCKET_WEBHOOK_TOKEN. Never enter that token in this screen.</p>
    <p className="text-sm">Configure the token in Vercel and redeploy first. Check listing mappings and webhook setup before enabling. Existing completed orders are excluded from automatic cutover. Returns never restock automatically. Multi-package fulfillments require manual review.</p>
    {error && <p role="alert" className="rounded border border-red-500 p-3 text-red-800">{error}</p>}
    {message && <p role="status">{message}</p>}
    {data && <>
      <p className="font-semibold">{data.settings.enabled ? 'Enabled: deduct at courier pickup / transit' : 'Disabled: existing Shopify fulfillment deduction remains active'}</p>
      <p className="text-sm">Webhook token: {data.tokenConfigured ? 'configured on server' : 'not configured'}</p>
      <p className="text-sm">{data.latest ? `Last received: ${data.latest.received_at} · AWB ${data.latest.payload.awb} · ${data.latest.payload.current_status} · ${data.latest.state}` : 'No tracking callbacks received yet; the live connection is not verified.'}</p>
      <button disabled={busy || (!data.settings.enabled && !data.tokenConfigured)} onClick={() => void action({ action: 'configure', enabled: !data.settings.enabled })} className="rounded border border-blue-700 px-4 py-2 disabled:opacity-40">{data.settings.enabled ? 'Disable pickup-based deduction' : 'Enable pickup-based deduction'}</button>
      <button disabled={busy} onClick={() => { setError(''); void load().catch(error => setError(error.message)) }} className="ml-3 rounded border border-gray-500 px-4 py-2">Refresh tracking updates</button>
      <h3 className="font-semibold">Updates needing review (latest 50)</h3>
      {!data.events.length && <p className="text-sm">No pending tracking updates.</p>}
      {data.events.map(event => <div key={event.id} className="space-y-2 border-t border-gray-300 py-3 text-sm">
        <p>Order {event.payload.order_id} · AWB {event.payload.awb} · {event.payload.current_status}</p>
        <p className="text-red-800">{event.error || 'Awaiting processing'}</p>
        <button disabled={busy} onClick={() => void action({ action: 'retry', id: event.id })} className="rounded border border-blue-700 px-3 py-2">Retry this update</button>
      </div>)}
    </>}
  </section>
}
