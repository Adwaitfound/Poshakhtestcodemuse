'use client'
import { useEffect, useState } from 'react'
import { REPORT_LABELS, isReportKind, type ReportKind } from '@/lib/daily-report'

const REPORT_PHONE = (process.env.NEXT_PUBLIC_REPORT_WHATSAPP || '919096725484').replace(/\D/g, '')

type ReportResponse =
  | { query: string; data: { text: string; summary: string; parts: string[]; link: string } }
  | { query: string; error: string }

export default function DailyReport() {
  const [slot, setSlot] = useState<'morning' | 'evening'>(() =>
    Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(new Date())) >= 15 ? 'evening' : 'morning')
  const [store, setStore] = useState<'fc' | 'br' | 'all'>('fc')
  const [kind, setKind] = useState<ReportKind>('overview')
  const [response, setResponse] = useState<ReportResponse | null>(null)
  const [sent, setSent] = useState<number[]>([])
  const [copyError, setCopyError] = useState('')
  const [copied, setCopied] = useState(false)
  const query = `slot=${slot}&store=${store}&kind=${kind}`
  const result = response?.query === query ? response : null
  const data = result && 'data' in result ? result.data : null
  const error = result && 'error' in result ? result.error : copyError

  useEffect(() => {
    const controller = new AbortController()
    setResponse(null); setCopyError(''); setCopied(false); setSent([])
    fetch(`/api/fc/daily-report?${query}`, { cache: 'no-store', signal: controller.signal })
      .then(async res => {
        const payload = await res.json().catch(() => null)
        if (!res.ok) throw new Error(payload?.error || 'Could not build the report')
        if (typeof payload?.text !== 'string' || typeof payload.summary !== 'string' || typeof payload.link !== 'string') {
          throw new Error('The server returned an incomplete report')
        }
        const { text, summary, link } = payload
        const rawParts: unknown = payload.parts
        const parts = Array.isArray(rawParts) && rawParts.length && rawParts.every(part => typeof part === 'string') ? rawParts : [text]
        if (!controller.signal.aborted) setResponse({ query, data: { text, summary, link, parts } })
      })
      .catch(failure => {
        if (!controller.signal.aborted) setResponse({ query, error: failure instanceof Error ? failure.message : 'Could not build the report' })
      })
    return () => controller.abort()
  }, [query])

  async function copy(text: string) {
    setCopyError('')
    try { await navigator.clipboard.writeText(text); setCopied(true) } catch { setCopyError('Copy failed – open the full report and copy it manually.') }
  }

  const button = 'min-h-[44px] rounded-xl px-4 text-sm font-semibold'
  return (
    <section aria-label="Daily WhatsApp report" className="space-y-3">
      <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Store">
        {([['fc', 'FC store'], ['br', 'BR store'], ['all', 'Both']] as const).map(([value, label]) => <button key={value} type="button" onClick={() => setStore(value)}
          aria-pressed={store === value}
          className={`${button} border ${store === value ? 'border-lime-400 bg-lime-400 text-emerald-950' : 'border-emerald-700 text-emerald-100'}`}>{label}</button>)}
      </div>
      <label className="flex flex-wrap items-center gap-2 text-sm font-semibold text-emerald-100">
        Report type
        <select value={kind} onChange={event => {
          if (isReportKind(event.target.value)) setKind(event.target.value)
        }} className={`${button} border border-emerald-700 bg-black text-emerald-100`}>
          {Object.entries(REPORT_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
        </select>
      </label>
      {kind === 'overview' && <div className="flex flex-wrap items-center gap-2" role="group" aria-label="Overview period">
        {(['morning', 'evening'] as const).map(value => <button key={value} type="button" onClick={() => setSlot(value)}
          aria-pressed={slot === value}
          className={`${button} border ${slot === value ? 'border-lime-400 bg-lime-400 text-emerald-950' : 'border-emerald-700 text-emerald-100'}`}>
          {value === 'morning' ? 'Morning update' : 'Day summary'}
        </button>)}
      </div>}
      {error && <p role="alert" className="rounded-xl border border-red-800 p-3 text-sm text-red-200">{error}</p>}
      {!result && <p role="status" className="text-sm text-emerald-100">Building report…</p>}
      {data && <>
        <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-xl border border-emerald-800 bg-emerald-950/40 p-4 text-sm text-emerald-50">{data.summary}</pre>
        <div className="flex flex-wrap gap-2">
          <a href={data.link} target="_blank" rel="noopener noreferrer"
            className={`${button} inline-flex items-center border border-emerald-700 text-emerald-100`}>Open full report</a>
          <a href={`https://wa.me/${REPORT_PHONE}?text=${encodeURIComponent(data.summary)}`} target="_blank" rel="noopener noreferrer"
            className={`${button} inline-flex flex-1 items-center justify-center bg-lime-400 text-base text-emerald-950`}>Send to WhatsApp</a>
        </div>
        <p className="text-xs text-emerald-300">Opens WhatsApp to +{REPORT_PHONE} with this summary and a link to the full list. The link needs a staff login and works for 3 days.</p>
        <details key={query} className="rounded-xl border border-emerald-800 p-3">
          <summary className="cursor-pointer text-sm font-semibold text-emerald-100">Send the full list as text instead{data.parts.length > 1 ? ` (${data.parts.length} messages)` : ''}</summary>
          <div className="mt-3 flex flex-wrap gap-2">
            {data.parts.map((part, index) => <a key={index} href={`https://wa.me/${REPORT_PHONE}?text=${encodeURIComponent(part)}`} target="_blank" rel="noopener noreferrer"
              onClick={() => setSent(list => list.includes(index) ? list : [...list, index])}
              className={`${button} inline-flex items-center ${sent.includes(index) ? 'border border-lime-400 text-lime-200' : 'bg-lime-400 text-emerald-950'}`}>
              {data.parts.length > 1 ? `${sent.includes(index) ? '✓ ' : ''}Send part ${index + 1} of ${data.parts.length}` : 'Send to WhatsApp'}</a>)}
            <button type="button" onClick={() => void copy(data.text)} className={`${button} border border-emerald-700 text-emerald-100`}>{copied ? 'Copied' : data.parts.length > 1 ? 'Copy full report' : 'Copy text'}</button>
          </div>
        </details>
      </>}
    </section>
  )
}
