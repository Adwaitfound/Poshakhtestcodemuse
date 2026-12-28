'use client'

import { useCallback, useEffect, useMemo, useState } from 'react'
import ListingCombinations from './ListingCombinations'
import {
  ONLINE_SKU_SIZES, onlineSkuSize, shopifyVariantSize, type OnlineSkuProduct, type OnlineSkuVariant,
  type OnlineSkuChannel, type OnlineSkuMapping, type ShopifySkuVariant,
} from '@/lib/online-sku'

interface Catalogue {
  products: OnlineSkuProduct[]
  variants: OnlineSkuVariant[]
  channels: OnlineSkuChannel[]
  fbaSkus: string[]
  warnings: string[]
}
interface Preview {
  revision: string
  conflicts: string[]
  rows: Array<OnlineSkuMapping & { sku: string; productTitle: string }>
}
type Draft = OnlineSkuMapping & { fbaText: string }

export default function OnlineSkuMaster({ onDataChanged }: { onDataChanged?: () => Promise<void> }) {
  const [catalogue, setCatalogue] = useState<Catalogue | null>(null)
  const [shopify, setShopify] = useState<ShopifySkuVariant[]>([])
  const [shopifyLoaded, setShopifyLoaded] = useState(false)
  const [drafts, setDrafts] = useState<Draft[]>([])
  const [preview, setPreview] = useState<Preview | null>(null)
  const [busy, setBusy] = useState('')
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const [duplicatesReviewed, setDuplicatesReviewed] = useState(false)
  const [unmappedOnly, setUnmappedOnly] = useState(false)

  const load = useCallback(async () => {
    const response = await fetch('/api/online-sku-master', { cache: 'no-store' })
    const data = await response.json()
    if (!response.ok) throw new Error(data.error || 'Could not load online products.')
    setCatalogue(data)
  }, [])
  useEffect(() => {
    setBusy('Loading products')
    load().catch(error => setError(error.message)).finally(() => setBusy(''))
  }, [load])

  const groups = useMemo(() => {
    const result = new Map<string, { title: string; variants: ShopifySkuVariant[] }>()
    for (const variant of shopify) {
      const group = result.get(variant.product.id) || { title: variant.product.title, variants: [] }
      group.variants.push(variant)
      result.set(variant.product.id, group)
    }
    return Array.from(result.entries()).sort((a, b) => a[1].title.localeCompare(b[1].title))
  }, [shopify])
  const mappedProducts = new Set(catalogue?.variants.map(variant => variant.product_id))
  const products = (catalogue?.products || []).filter(product => (!unmappedOnly || !mappedProducts.has(product.id))
    && `${product.name} ${product.sku || ''} ${product.id} ${(catalogue?.variants || []).filter(v => v.product_id === product.id).map(v => `${v.product_title} ${v.sku}`).join(' ')}`.toLowerCase().includes(search.toLowerCase()))
  const displayed = products.slice(page * 20, page * 20 + 20)
  const stockCount = (product: OnlineSkuProduct) => Object.values(product.stockBreakdown || {}).reduce<number>((sum, quantity) => sum + (Number(quantity) || 0), 0)

  async function loadShopify() {
    setBusy('Reading Shopify SKUs'); setError(''); setMessage('')
    try {
      const variants: ShopifySkuVariant[] = []
      const cursors = new Set<string>()
      let after: string | null = null
      do {
        const response: Response = await fetch(`/api/online-sku-master/shopify${after ? `?after=${encodeURIComponent(after)}` : ''}`, { cache: 'no-store' })
        const data: { error?: string; nodes: ShopifySkuVariant[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } } = await response.json()
        if (!response.ok) throw new Error(data.error || 'Could not read Shopify SKUs.')
        variants.push(...data.nodes)
        if (!data.pageInfo.hasNextPage) break
        after = data.pageInfo.endCursor
        if (!after || cursors.has(after)) throw new Error('Shopify pagination did not advance. Reload the catalogue.')
        cursors.add(after)
      } while (true)
      setShopify(variants); setShopifyLoaded(true); setPreview(null)
      setMessage(`Loaded ${variants.length} Shopify variants. No listings or stock were changed.`)
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not read Shopify SKUs.')
    } finally { setBusy('') }
  }

  function chooseProduct(productId: string, shopifyProductId: string) {
    const selected = groups.find(([id]) => id === shopifyProductId)?.[1].variants || []
    setDrafts(previous => [
      ...previous.filter(row => row.productId !== productId),
      ...selected.map(variant => {
        const saved = catalogue?.variants.find(row => row.shopify_variant_id === variant.id && row.product_id === productId)
        return {
          productId, shopifyVariantId: variant.id, size: saved?.size || shopifyVariantSize(variant), fbaSkus: [],
          fbaText: (catalogue?.channels.filter(row => row.canonical_sku === saved?.sku).map(row => row.channel_sku) || []).join(', '),
        }
      }),
    ])
    setPreview(null); setMessage(''); setDuplicatesReviewed(false)
  }

  function editDraft(id: string, productId: string, update: Partial<Draft>) {
    setDrafts(previous => previous.map(row => row.shopifyVariantId === id && row.productId === productId ? { ...row, ...update } : row))
    setPreview(null)
  }

  async function submit(action: 'preview' | 'apply') {
    setBusy(action === 'apply' ? 'Applying mappings' : 'Verifying preview'); setError(''); setMessage('')
    try {
      const response = await fetch('/api/online-sku-master', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action, revision: preview?.revision,
          mappings: drafts.map(({ fbaText, ...row }) => ({ ...row, fbaSkus: fbaText.split(',').map(sku => sku.trim()).filter(Boolean) })),
        }),
      })
      const result = await response.json()
      if (result.rows && action === 'preview') setPreview(result)
      if (!response.ok) throw new Error(result.error || result.conflicts?.join('\n') || 'Mapping failed. Nothing was changed.')
      if (action === 'apply') {
        setDrafts([]); setPreview(null)
        setMessage(`Saved ${result.count} SKU mappings. No stock, bills, barcodes or Master Offline records were changed.`)
        await load()
        await onDataChanged?.()
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not save mappings.')
      if (action === 'apply') setPreview(null)
    } finally { setBusy('') }
  }

  return <section className="space-y-4 text-white">
    <header>
      <h2 className="text-xl font-bold">Online Product &amp; SKU Master</h2>
      <p className="mt-1 text-sm text-gray-300">Shopify SKUs are the standard. Match existing online products, then map FBA seller SKUs to each size.</p>
      <p className="mt-2 text-xs text-amber-200">Online Readymades only. Reviewed listings can share one existing stock item. No physical inventory merging, stock movement, barcode replacement, historical bill edits or changes to Master Offline.</p>
    </header>
    <div className="flex flex-wrap gap-2">
      <button disabled={!!busy} onClick={loadShopify} className="rounded-xl bg-emerald-700 px-4 py-2 text-sm disabled:opacity-50">{shopifyLoaded ? 'Reload Shopify SKUs' : 'Read SKUs from Shopify'}</button>
      <button disabled={!!busy || !!drafts.length} onClick={() => { setBusy('Refreshing'); setError(''); load().catch(error => setError(error.message)).finally(() => setBusy('')) }} className="rounded-xl border border-gray-600 px-4 py-2 text-sm disabled:opacity-50">Refresh products</button>
    </div>
    {busy && <p role="status">{busy}...</p>}
    {error && <p role="alert" className="whitespace-pre-line rounded-xl border border-red-500 bg-red-950 p-3 text-sm">{error}</p>}
    {message && <p role="status" className="rounded-xl bg-emerald-950 p-3 text-sm">{message}</p>}
    {catalogue && <>
      <ListingCombinations products={catalogue.products} variants={shopify} onChanged={async () => { await load(); await onDataChanged?.() }} />
      <p className="text-sm">{catalogue.products.length} online products · {mappedProducts.size} with SKU mappings · {catalogue.products.length - mappedProducts.size} with no mappings yet</p>
      {!!catalogue.warnings.length && <details className="rounded-xl border border-amber-600 p-3 text-sm">
        <summary>Review {catalogue.warnings.length} possible duplicate groups (no automatic merging)</summary>
        <ul className="mt-2 space-y-2">{catalogue.warnings.map(warning => <li key={warning}>{warning}</li>)}</ul>
      </details>}
      <div className="flex flex-wrap items-center gap-3">
        <input aria-label="Search online products" placeholder="Search product, SKU or ID" value={search} onChange={event => { setSearch(event.target.value); setPage(0) }} className="min-w-0 flex-1 rounded-xl border border-gray-600 bg-gray-900 p-3 text-sm" />
        <label className="text-sm"><input type="checkbox" checked={unmappedOnly} onChange={event => { setUnmappedOnly(event.target.checked); setPage(0) }} /> No mappings yet</label>
      </div>
      <datalist id="fba-seller-skus">{catalogue.fbaSkus.map(sku => <option key={sku} value={sku} />)}</datalist>
      {displayed.map(product => {
        const saved = catalogue.variants.filter(row => row.product_id === product.id)
        const draft = drafts.filter(row => row.productId === product.id)
        const sizes = new Set([...saved, ...draft].map(row => row.size))
        const missingStockSizes = Object.entries(product.stockBreakdown || {})
          .filter(([size, quantity]) => Number(quantity) > 0 && !sizes.has(onlineSkuSize(size) || size)).map(([size]) => size)
        const selectedGroup = shopify.find(variant => variant.id === draft[0]?.shopifyVariantId)?.product.id || ''
        return <article key={product.id} className="rounded-2xl border border-gray-700 bg-gray-900 p-4">
          <div className="flex items-start gap-3">
            <img loading="lazy" src={`/api/fc/readymade?image=${encodeURIComponent(product.id)}`} alt="" className="h-16 w-16 rounded-lg bg-gray-800 object-cover" />
            <div className="min-w-0">
              <h3 className="break-words font-bold">{product.name}</h3>
              <p className="break-all text-xs text-gray-400">ID: {product.id} · Legacy SKU: {product.sku || 'none'} · Stock: {stockCount(product)}</p>
              {saved.length > 0 && <p className="mt-1 text-xs text-emerald-300">Standard: {saved[0].product_title} · {saved.map(row => row.sku).join(', ')}</p>}
              {!!(saved.length || draft.length) && !!missingStockSizes.length && <p className="mt-1 text-xs text-amber-200">Stocked sizes without SKU mappings: {missingStockSizes.join(', ')}. Map these before new online labels or sales.</p>}
            </div>
          </div>
          <label className="mt-3 block text-sm">Match to Shopify product
            <select disabled={!shopifyLoaded || !!busy} value={selectedGroup} onChange={event => chooseProduct(product.id, event.target.value)}
              className="mt-1 w-full rounded-xl border border-gray-600 bg-gray-950 p-3 text-sm disabled:opacity-50">
              <option value="">{shopifyLoaded ? 'Choose product - nothing is matched automatically' : 'Read Shopify SKUs first'}</option>
              {groups.map(([id, group]) => <option key={id} value={id}>{group.title} · {group.variants.map(row => row.sku || '(no SKU)').join(', ')}</option>)}
            </select>
          </label>
          {draft.map(row => {
            const variant = shopify.find(variant => variant.id === row.shopifyVariantId)
            return <div key={row.shopifyVariantId} className="mt-3 grid gap-2 rounded-xl bg-gray-800 p-3 sm:grid-cols-3">
              <div><p className="break-all font-mono text-sm">{variant?.sku || 'Missing Shopify SKU - cannot apply'}</p><p className="text-xs text-gray-400">{variant?.title}</p></div>
              <label className="text-xs">Inventory size
                <select aria-label={`Size for ${variant?.sku || row.shopifyVariantId}`} value={row.size} disabled={!!busy} onChange={event => editDraft(row.shopifyVariantId, product.id, { size: event.target.value })} className="mt-1 w-full rounded-lg bg-gray-950 p-2 text-sm">
                  <option value="">Choose size</option>{ONLINE_SKU_SIZES.map(size => <option key={size}>{size}</option>)}
                </select>
              </label>
              <label className="text-xs">FBA seller SKU(s), comma-separated (optional)
                <input list="fba-seller-skus" value={row.fbaText} disabled={!!busy} onChange={event => editDraft(row.shopifyVariantId, product.id, { fbaText: event.target.value })} className="mt-1 w-full rounded-lg bg-gray-950 p-2 text-sm" />
              </label>
              <button disabled={!!busy} onClick={() => { setDrafts(previous => previous.filter(entry => entry !== row)); setPreview(null) }} className="text-left text-xs text-amber-200 underline">Exclude this variant from the batch</button>
            </div>
          })}
          {!draft.length && saved.length > 0 && <ul className="mt-2 text-xs text-gray-300">{saved.map(row => <li key={row.sku}>{row.size}: {row.sku} · FBA: {catalogue.channels.filter(channel => channel.canonical_sku === row.sku).map(channel => channel.channel_sku).join(', ') || 'not mapped'}</li>)}</ul>}
        </article>
      })}
      <div className="flex items-center gap-3 text-sm">
        <button disabled={!page} onClick={() => setPage(previous => previous - 1)} className="rounded-lg border border-gray-600 px-3 py-2 disabled:opacity-40">Previous</button>
        <span>Page {page + 1} of {Math.max(1, Math.ceil(products.length / 20))}</span>
        <button disabled={(page + 1) * 20 >= products.length} onClick={() => setPage(previous => previous + 1)} className="rounded-lg border border-gray-600 px-3 py-2 disabled:opacity-40">Next</button>
      </div>
      <div className="space-y-3 rounded-2xl border border-emerald-600 bg-gray-950 p-4 shadow-xl">
        <p className="text-sm">{drafts.length} size variants in this batch (maximum 500). Products not selected stay unchanged.</p>
        <div className="flex flex-wrap gap-2">
          <button disabled={!!busy || !drafts.length || drafts.length > 500} onClick={() => submit('preview')} className="rounded-xl bg-emerald-700 px-4 py-2 text-sm disabled:opacity-40">Preview &amp; check conflicts</button>
          <button disabled={!!busy || !drafts.length} onClick={() => { setDrafts([]); setPreview(null) }} className="rounded-xl border border-gray-600 px-4 py-2 text-sm disabled:opacity-40">Discard draft</button>
        </div>
        {preview && <div>
          <h3 className="font-bold">Standardisation preview</h3>
          <p className="text-xs text-gray-300">Only online identity mappings change. Stock and existing physical labels remain untouched.</p>
          <ul className="my-2 max-h-40 overflow-auto text-xs">{preview.rows.map(row => <li key={`${row.productId}:${row.shopifyVariantId}`}>{catalogue.products.find(product => product.id === row.productId)?.name} → {row.productTitle} · {row.size} · {row.sku} · FBA: {row.fbaSkus.join(', ') || 'none'}</li>)}</ul>
          {!!preview.conflicts.length && <ul role="alert" className="text-sm text-red-300">{preview.conflicts.map((conflict, index) => <li key={index}>{conflict}</li>)}</ul>}
          {!!catalogue.warnings.length && <label className="mb-2 block text-sm"><input type="checkbox" checked={duplicatesReviewed} onChange={event => setDuplicatesReviewed(event.target.checked)} /> I reviewed the duplicate warnings; keep all records separate.</label>}
          <button disabled={!!busy || !!preview.conflicts.length || (!!catalogue.warnings.length && !duplicatesReviewed)} onClick={() => submit('apply')} className="rounded-xl bg-lime-400 px-4 py-2 text-sm font-bold text-emerald-950 disabled:opacity-40">Apply reviewed mappings</button>
        </div>}
      </div>
    </>}
  </section>
}
