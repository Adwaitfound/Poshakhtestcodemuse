'use client'

import { useEffect, useState } from 'react'

interface TailoringStockReceipt {
  id: string
  ledgerId: string
  storeId: 'br' | 'fc'
  productId: string | null
  productName: string
  sizes: Record<string, number>
  quantity: number
  data: Record<string, unknown>
  createdAt: string
}

export default function TailoringStock({ storeId }: { storeId: 'br' | 'fc' }) {
  const [receipts, setReceipts] = useState<TailoringStockReceipt[]>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    const controller = new AbortController()
    setLoading(true)
    setError('')
    setReceipts([])
    fetch(`/api/fc/tailoring-stock?storeId=${storeId}`, {
      credentials: 'include', cache: 'no-store', signal: controller.signal,
    }).then(async response => {
      const result = await response.json()
      if (!response.ok) throw new Error(result.error || 'Could not load tailoring stock')
      if (!Array.isArray(result.receipts)) throw new Error('Could not load tailoring stock')
      if (!controller.signal.aborted) setReceipts(result.receipts)
    }).catch(failure => {
      if (!controller.signal.aborted) setError(failure instanceof Error ? failure.message : 'Could not load tailoring stock')
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false)
    })
    return () => controller.abort()
  }, [storeId, attempt])

  return (
    <section aria-label="Tailoring stock receipts" className="space-y-3">
      <p className="rounded-xl border border-emerald-700/40 bg-emerald-950/60 p-3 text-sm text-emerald-200">
        Received from Tailoring · reference only. These receipts are not sellable stock or current balances. No barcodes, selling, transfers, edits or labels.
      </p>
      {loading ? <p role="status" className="text-sm text-emerald-200">Loading tailoring stock…</p>
        : error ? <div role="alert" className="space-y-2 text-sm text-red-200">
          <p>{error}</p>
          <button type="button" onClick={() => setAttempt(value => value + 1)} className="rounded-lg border border-emerald-700 px-3 py-2 text-white">Retry</button>
        </div>
          : receipts.length === 0 ? <p role="status" className="text-sm text-emerald-200">No tailoring stock received at {storeId.toUpperCase()} yet.</p>
            : <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {receipts.map(receipt => (
                <article key={receipt.id} className="space-y-2 rounded-2xl border border-emerald-700/40 bg-emerald-950/60 p-4">
                  <h3 className="font-bold text-white">{receipt.productName}</h3>
                  <p className="text-sm font-semibold text-lime-200">Received quantity: {receipt.quantity.toLocaleString('en-IN')}</p>
                  <p className="text-sm text-emerald-200">
                    Sizes: {Object.entries(receipt.sizes).map(([size, quantity]) => `${size}: ${quantity}`).join(' · ') || 'Not specified'}
                  </p>
                  <p className="text-xs text-emerald-300">Received: <time dateTime={receipt.createdAt}>
                    {Number.isFinite(Date.parse(receipt.createdAt)) ? new Date(receipt.createdAt).toLocaleString('en-IN') : 'Date unavailable'}
                  </time></p>
                </article>
              ))}
            </div>}
    </section>
  )
}
