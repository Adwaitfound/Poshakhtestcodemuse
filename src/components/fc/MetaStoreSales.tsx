'use client'

import { useCallback, useEffect, useState } from 'react'

type StoreId = 'fc' | 'br'
interface Summary {
  storeId: StoreId
  label: string
  bills: number
  ready: number
  readyValue: number
  walkinOffer: number
  alreadySent: number
  cancelled: number
  noPhone: number
  noConsent: number
}
interface Preview { since: string; until: string; summaries: Summary[]; configured: boolean; pixelId: string; lastUpload: { at: string; by: string; count: number } | null }

const inputClass = 'mt-1 w-full rounded-xl border border-emerald-200 bg-white px-3 py-2 text-sm text-emerald-950 focus:border-emerald-600 focus:outline-none focus:ring-2 focus:ring-lime-200'
const buttonClass = 'rounded-xl border border-emerald-200 px-3 py-2 text-sm font-semibold text-emerald-800 hover:bg-emerald-50 disabled:cursor-not-allowed disabled:opacity-50'
const money = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 0 })}`
const istDate = (offsetDays = 0) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date(Date.now() - offsetDays * 86400000))

async function call<T>(init?: RequestInit, query = ''): Promise<T> {
  const response = await fetch(`/api/marketing/meta-store-sales${query}`, { cache: 'no-store', credentials: 'include', ...init })
  const data = await response.json().catch(() => null)
  if (!response.ok) throw new Error(typeof data?.error === 'string' ? data.error : 'Request failed. Please retry.')
  return data as T
}

export default function MetaStoreSales() {
  const [since, setSince] = useState(() => istDate(7))
  const [until, setUntil] = useState(() => istDate(0))
  const [stores, setStores] = useState<StoreId[]>(['fc', 'br'])
  const [testCode, setTestCode] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [loading, setLoading] = useState(false)
  const [sending, setSending] = useState(false)
  const [error, setError] = useState('')
  const [notice, setNotice] = useState('')

  const load = useCallback(async () => {
    setLoading(true); setError('')
    try {
      setPreview(await call<Preview>(undefined, `?${new URLSearchParams({ since, until, stores: stores.join(',') })}`))
    } catch (issue) {
      setPreview(null); setError(issue instanceof Error ? issue.message : 'Could not load store sales.')
    } finally { setLoading(false) }
  }, [since, until, stores])

  useEffect(() => { void load() }, [load])

  const ready = preview?.summaries.reduce((sum, item) => sum + item.ready, 0) ?? 0
  const readyValue = preview?.summaries.reduce((sum, item) => sum + item.readyValue, 0) ?? 0

  async function send(test: boolean) {
    if (!test && !window.confirm(`Upload ${ready} store bills (${money(readyValue)}) to Meta?\n\nEach bill is uploaded only once, so this can't be repeated or undone.`)) return
    setSending(true); setError(''); setNotice('')
    try {
      const result = await call<{ sent: number; received: number; test: boolean }>({
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ since, until, stores, ...(test ? { testEventCode: testCode } : {}) }),
      })
      setNotice(result.test
        ? `Test done: Meta received ${result.received} of ${result.sent} bills. Nothing was counted. You can still upload these bills for real.`
        : `Done! Meta received ${result.received} of ${result.sent} bills. Results show in Ads Manager within a few hours.`)
      if (!result.test) await load()
    } catch (issue) {
      setError(issue instanceof Error ? issue.message : 'Upload failed.')
    } finally { setSending(false) }
  }

  const skipped = (item: Summary) => [
    item.noConsent && `${item.noConsent} didn't agree to marketing`,
    item.noPhone && `${item.noPhone} have no phone number`,
    item.cancelled && `${item.cancelled} cancelled or ₹0`,
  ].filter(Boolean).join(' · ')

  return (
    <section aria-labelledby="meta-store-sales-heading" className="space-y-5 text-emerald-950">
      <header>
        <h2 id="meta-store-sales-heading" className="text-2xl font-bold">Store sales → Meta</h2>
        <p className="text-sm text-emerald-700">Upload store bills to Meta so Ads Manager can show which ads brought people into FC Road and Baner.</p>
      </header>

      <div className="rounded-2xl border border-lime-200 bg-lime-50 p-4 text-sm">
        <p className="font-bold">🔄 Uploads happen automatically every night at 11 PM</p>
        <p className="mt-1 text-emerald-800">Every bill from FC Road and Baner (last 7 days) is sent to Meta. Bills already sent are skipped. You don&apos;t need to do anything. Use the button below only if you want to upload right now.</p>
        {preview?.lastUpload && <p className="mt-2 text-emerald-800">Last upload: <strong>{new Date(preview.lastUpload.at).toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' })}</strong> · {preview.lastUpload.count} bills · by {preview.lastUpload.by}</p>}
        <p className="mt-2 text-emerald-800">Meta checks if these customers saw your ads, then shows the sale in Ads Manager. Phone numbers are scrambled before upload, so Meta can&apos;t read them.</p>
        <p className="mt-1 text-emerald-800"><strong>At billing:</strong> if a customer came from an ad, apply the <strong>STORE500</strong> offer.</p>
      </div>

      <div className="grid gap-3 rounded-2xl border border-emerald-100 bg-white p-4 sm:grid-cols-4">
        <label className="text-sm font-semibold">From<input type="date" className={inputClass} value={since} min={istDate(61)} max={until} onChange={event => setSince(event.target.value)} /></label>
        <label className="text-sm font-semibold">To<input type="date" className={inputClass} value={until} min={since} max={istDate(0)} onChange={event => setUntil(event.target.value)} /></label>
        <fieldset className="text-sm font-semibold">
          <legend>Stores</legend>
          <div className="mt-2 flex gap-3">
            {(['fc', 'br'] as StoreId[]).map(id => (
              <label key={id} className="flex items-center gap-1 font-normal">
                <input type="checkbox" checked={stores.includes(id)} onChange={event => setStores(current => event.target.checked ? [...current, id] : current.filter(item => item !== id))} />
                {id === 'fc' ? 'FC Road' : 'Baner'}
              </label>
            ))}
          </div>
        </fieldset>
        <div className="flex items-end"><button type="button" className={buttonClass} disabled={loading || !stores.length} onClick={() => void load()}>{loading ? 'Checking…' : 'Refresh'}</button></div>
        <p className="text-xs text-emerald-700 sm:col-span-4">Meta only accepts the last 61 days of sales.</p>
      </div>

      {error && <p role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {notice && <p role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-900">{notice}</p>}

      {preview && <>
        <div className="grid gap-3 sm:grid-cols-2">
          {preview.summaries.map(item => (
            <article key={item.storeId} className="rounded-2xl border border-emerald-100 bg-white p-4 text-sm">
              <h3 className="text-lg font-bold">{item.label}</h3>
              <p className="mt-1 text-2xl font-bold">{item.ready} of {item.bills} bills <span className="text-sm font-normal text-emerald-700">will upload · {money(item.readyValue)}</span></p>
              <ul className="mt-2 space-y-0.5 text-emerald-800">
                <li>🎯 From ads (STORE500 used): <strong>{item.walkinOffer}</strong></li>
                {item.alreadySent > 0 && <li>✅ Uploaded earlier: {item.alreadySent}</li>}
                {skipped(item) && <li>⏭️ Left out: {skipped(item)}</li>}
              </ul>
            </article>
          ))}
        </div>

        {!preview.configured && <p className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm text-amber-900">Meta isn&apos;t connected on the server yet, so nothing can be uploaded.</p>}

        <div className="space-y-3 rounded-2xl border border-emerald-100 bg-white p-4">
          <button type="button" className="w-full rounded-xl bg-emerald-700 px-4 py-3 text-base font-bold text-white hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50 sm:w-auto"
            disabled={sending || !ready || !preview.configured} onClick={() => void send(false)}>
            {sending ? 'Uploading…' : ready ? `Upload ${ready} bills now (${money(readyValue)})` : 'Nothing new to upload'}
          </button>
          <p className="text-xs text-emerald-700">Each bill is uploaded only once. Results appear in Ads Manager under “Offline purchases” within a few hours.</p>
          <details className="text-sm">
            <summary className="cursor-pointer font-semibold text-emerald-800">Advanced: send a test first</summary>
            <div className="mt-2 flex flex-wrap items-end gap-3">
              <label className="text-sm font-semibold">Test code from Meta Events Manager
                <input className={inputClass} placeholder="TEST12345" value={testCode} onChange={event => setTestCode(event.target.value.trim())} />
              </label>
              <button type="button" className={buttonClass} disabled={sending || !ready || !testCode || !preview.configured} onClick={() => void send(true)}>Send test</button>
            </div>
            <p className="mt-1 text-xs text-emerald-700">Test uploads aren&apos;t counted as sales. Pixel {preview.pixelId}.</p>
          </details>
        </div>
      </>}
    </section>
  )
}
