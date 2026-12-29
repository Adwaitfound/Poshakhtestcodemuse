'use client'

import { useRef, useState } from 'react'
import ScanCapture from '../ScanCapture'
import BarcodeScanListener from '../BarcodeScanListener'

interface ScanEntry { code: string; status: 'queued' | 'checking' | 'added' | 'error'; message?: string }

export default function CheckoutBatchScanner({ onScan, onClose }: {
  onScan: (code: string) => Promise<void>
  onClose: () => void
}) {
  const [entries, setEntries] = useState<ScanEntry[]>([])
  const queue = useRef<string[]>([])
  const seen = useRef(new Set<string>())
  const processing = useRef(false)
  const handler = useRef(onScan)
  handler.current = onScan
  const pending = entries.some(entry => entry.status === 'queued' || entry.status === 'checking')
  function patch(code: string, patch: Partial<ScanEntry>) {
    setEntries(previous => previous.map(entry => entry.code === code ? { ...entry, ...patch } : entry))
  }
  async function drain() {
    if (processing.current) return
    processing.current = true
    try {
      while (queue.current.length) {
        const code = queue.current.shift()!
        patch(code, { status: 'checking' })
        try {
          await handler.current(code)
          patch(code, { status: 'added', message: 'Added to bill' })
        } catch (failure) {
          patch(code, { status: 'error', message: failure instanceof Error ? failure.message : 'Could not add this label' })
        }
      }
    } finally { processing.current = false }
  }
  function enqueue(raw: string) {
    const code = raw.trim()
    if (!code || seen.current.has(code)) return
    seen.current.add(code)
    queue.current.push(code)
    setEntries(previous => [...previous, { code, status: 'queued' }])
    void drain()
  }
  return <div role="dialog" aria-modal="true" aria-label="Batch scan billing stock" className="px-batch-scan fixed inset-0 z-[80] overflow-y-auto bg-gray-950 p-4 text-white">
    <div className="mx-auto max-w-2xl space-y-4">
      <header className="flex items-start justify-between gap-3"><div><h3 className="text-lg font-bold">Batch scan stock into this bill</h3><p className="text-sm text-emerald-200">Keep scanning. Labels are checked in order; duplicate reads are ignored.</p></div><button type="button" disabled={pending} onClick={onClose} className="min-h-11 rounded-lg border border-emerald-700 px-3 disabled:opacity-40">Done scanning</button></header>
      <ScanCapture camera={false} onScanned={enqueue} />
      <BarcodeScanListener ignoreInputs onScan={enqueue} />
      <p role="status" aria-live="polite" className="rounded-lg bg-emerald-950 p-3 text-sm">{entries.filter(entry => entry.status === 'added').length} added · {entries.filter(entry => entry.status === 'error').length} failed · {entries.filter(entry => ['queued', 'checking'].includes(entry.status)).length} waiting / checking</p>
      <p className="text-xs text-emerald-200">Fixed pieces use their labelled length. Enter purchased metres for by-metre rolls in Stock. Nothing is deducted until the bill is saved.</p>
      <ul className="max-h-80 space-y-2 overflow-y-auto">{entries.map(entry => <li key={entry.code} className={`rounded-lg border p-3 text-sm ${entry.status === 'error' ? 'border-red-700 text-red-200' : 'border-emerald-800'}`}>
        <div className="flex items-center justify-between gap-2"><span className="break-all font-mono">{entry.code}</span><span>{entry.status === 'added' ? 'Added' : entry.status === 'error' ? 'Not added' : entry.status === 'checking' ? 'Checking...' : 'Queued'}</span></div>
        {entry.message && <p className="mt-1 text-xs">{entry.message}</p>}
        {entry.status === 'error' && <button type="button" className="mt-1 min-h-11 font-bold text-lime-200" onClick={() => {
          patch(entry.code, { status: 'queued', message: undefined })
          queue.current.push(entry.code); void drain()
        }}>Retry {entry.code}</button>}
      </li>)}</ul>
    </div>
  </div>
}
