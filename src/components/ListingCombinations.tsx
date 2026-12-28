'use client'

import { useEffect, useMemo, useState } from 'react'
import { listingSuggestions, type ListingLink } from '@/lib/listing-combinations'
import type { OnlineSkuProduct, ShopifySkuVariant } from '@/lib/online-sku'

interface Preview {
  revision: string
  decision: 'combine' | 'separate'
  mainName: string | null
  stockBreakdown: Record<string, number> | null
  listings: Array<{ id: string; title: string }>
}

export default function ListingCombinations({ products, variants, onChanged }: {
  products: OnlineSkuProduct[]; variants: ShopifySkuVariant[]; onChanged: () => Promise<void>
}) {
  const [links, setLinks] = useState<ListingLink[]>([])
  const [kept, setKept] = useState<string[][]>([])
  const [selected, setSelected] = useState<string[]>([])
  const [productId, setProductId] = useState('')
  const [search, setSearch] = useState('')
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const load = async () => {
    const response = await fetch('/api/online-sku-master/combinations', { cache: 'no-store' })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Could not load combination decisions')
    setLinks(data.links)
    setKept(data.decisions.filter((row: { decision: string }) => row.decision === 'separate').map((row: { listing_ids: string[] }) => row.listing_ids))
  }
  useEffect(() => { void load().catch(error => setError(error.message)) }, [])
  const listings = useMemo(() => Array.from(new Map(variants.map(variant => [variant.product.id, variant.product])).values()), [variants])
  const suggestions = useMemo(() => listingSuggestions(variants, kept)
    .filter(group => !group.ids.every(id => links.some(link => link.listing_id === id && link.product_id === links.find(link => link.listing_id === group.ids[0])?.product_id))), [variants, kept, links])
  const product = products.find(row => row.id === productId)
  const editSelection = (ids: string[]) => { setSelected(ids); setPreview(null); setMessage('') }

  const review = async (decision: 'combine' | 'separate', apply = false) => {
    setBusy(true); setError(''); setMessage('')
    try {
      const response = await fetch('/api/online-sku-master/combinations', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: apply ? 'apply' : 'preview', decision, listingIds: selected, productId: decision === 'combine' ? productId : null, revision: preview?.revision }),
      })
      const data = await response.json()
      if (!response.ok) throw new Error(data.error || 'Could not save this decision')
      if (!apply) setPreview(data)
      else {
        setPreview(null); setSelected([])
        setMessage(decision === 'combine' ? 'Listings now share the selected inventory item. No stock quantities, barcodes, Shopify listings or past orders were changed.' : 'Saved Keep separate. Existing mappings and stock were not changed.')
        await load()
        await onChanged()
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Listing review failed')
      if (apply) setPreview(null)
    } finally { setBusy(false) }
  }
  return <section aria-label="Combine Shopify listings" className="space-y-4 rounded-xl border border-sky-800 bg-gray-950 p-4">
    <h3 className="text-lg font-bold">Combine listing names into one stock item</h3>
    <p className="text-sm text-gray-300">Review possible matches or manually select any listings. One existing inventory name and stock pool serves every confirmed listing. Different cuts and colours should stay separate. This does not merge physical inventory records or add their quantities.</p>
    {!variants.length && <p className="text-sm text-amber-200">Use “Read SKUs from Shopify” above to load suggestions and manual listing choices. Missing SKUs are supported through verified listing names; no Shopify edits are made.</p>}
    {error && <p role="alert" className="rounded border border-rose-700 bg-rose-950 p-3">{error}</p>}
    {message && <p role="status" className="rounded bg-emerald-950 p-3">{message}</p>}
    {!!suggestions.length && <details>
      <summary>Possible combinations ({suggestions.length}) — suggestions only</summary>
      <ul className="mt-3 max-h-80 space-y-3 overflow-auto">{suggestions.map(group => <li key={group.ids.join('|')} className="rounded-lg border border-gray-700 p-3">
        <p className="text-xs text-amber-200">{group.reason}</p>
        {group.titles.map(title => <p key={title} className="text-sm">{title}</p>)}
        <button type="button" disabled={busy} onClick={() => editSelection(group.ids)} className="mt-2 min-h-11 rounded border border-sky-600 px-3">Review combine / keep separate</button>
      </li>)}</ul>
    </details>}
    <label className="block text-sm">Search all Shopify listings (manual selection)
      <input value={search} onChange={event => setSearch(event.target.value)} className="mt-1 block w-full rounded border border-gray-700 bg-black p-3" />
    </label>
    <div className="max-h-72 space-y-2 overflow-auto">
      {listings.filter(row => row.title.toLowerCase().includes(search.toLowerCase()) || selected.includes(row.id)).map(row => {
        const link = links.find(link => link.listing_id === row.id)
        return <label key={row.id} className="flex items-start gap-3 rounded-lg border border-gray-800 p-3 text-sm">
          <input type="checkbox" disabled={busy} checked={selected.includes(row.id)} onChange={event => editSelection(event.target.checked ? [...selected, row.id] : selected.filter(id => id !== row.id))} />
          <span>{row.title}{link && <span className="block text-xs text-sky-300">Current stock item: {products.find(product => product.id === link.product_id)?.name || link.product_id}</span>}</span>
        </label>
      })}
    </div>
    <p className="text-sm">{selected.length} selected · select up to 50. Previously kept-separate listings can still be selected manually.</p>
    <label className="block text-sm">Main inventory name / shared stock item
      <select aria-label="Main inventory stock item" disabled={busy} value={productId} onChange={event => { setProductId(event.target.value); setPreview(null) }} className="mt-1 block w-full rounded border border-gray-700 bg-black p-3">
        <option value="">Choose the exact existing outfit — no automatic matching</option>
        {products.filter(row => row.type === 'outfit').map(row => <option key={row.id} value={row.id}>{row.name} [{row.id}]</option>)}
      </select>
    </label>
    {product && <p className="text-sm text-gray-300">Current stock: {Object.entries(product.stockBreakdown || {}).map(([size, quantity]) => `${size}: ${quantity}`).join(' · ') || 'No size quantities saved'}. Proposed stock: unchanged. Shopify listing quantities are not added together.</p>}
    <div className="flex flex-wrap gap-3">
      <button type="button" disabled={busy || !selected.length || !productId} onClick={() => void review('combine')} className="min-h-11 rounded bg-sky-500 px-4 font-bold text-black disabled:opacity-40">Preview combine</button>
      <button type="button" disabled={busy || selected.length < 2} onClick={() => void review('separate')} className="min-h-11 rounded border border-gray-600 px-4 disabled:opacity-40">Keep separate</button>
    </div>
    {preview && <div role="region" aria-label="Combination preview" className="space-y-3 rounded-xl border border-amber-600 p-4">
      <p className="font-bold">{preview.decision === 'combine' ? `One main stock item: ${preview.mainName}` : 'Keep these listings separate (does not unlink existing mappings)'}</p>
      <ul className="text-sm">{preview.listings.map(row => <li key={row.id}>{row.title}</li>)}</ul>
      <p>Stock before and after: {Object.entries(preview.stockBreakdown || {}).map(([size, quantity]) => `${size}: ${quantity}`).join(' · ') || 'unchanged'}. No stock will be added or deducted.</p>
      <p className="text-sm">Applies to future matching and pending unlinked Online QC approvals. Historical records and existing saved order product assignments are not rewritten.</p>
      <button type="button" disabled={busy} onClick={() => void review(preview.decision, true)} className="min-h-11 rounded bg-amber-400 px-4 font-bold text-black disabled:opacity-40">Confirm {preview.decision === 'combine' ? 'combination — stock unchanged' : 'keep separate'}</button>
    </div>}
  </section>
}
