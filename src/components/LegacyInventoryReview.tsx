'use client'

import { useEffect, useRef, useState } from 'react'
import { productCategory } from '@/lib/product-categories'

export type HistoricalItem = {
  id: string
  name: string | null
  type: string | null
  sku: string | null
  updatedAt: string | null
  metres: number | null
  unit: string | null
  sizes: { size: string; quantity: number }[]
  hasImage?: boolean
  image?: string | null
}

export function legacyItemMatches(item: HistoricalItem, search: string, filter: string): boolean {
  const term = search.trim().toLowerCase()
  if (term && ![item.name, item.sku].some(value => value?.toLowerCase().includes(term))) return false
  if (filter === 'all') return true
  if (filter === 'fabrics') return item.type === 'fabric'
  if (filter === 'outfits') return item.type === 'outfit'
  if (filter === 'jewellery') return item.type === 'jewellery'
  if (filter === 'saree') return item.type === 'saree'
  if (filter === 'shirt') return productCategory(item) === 'Shirt'
  if (filter.startsWith('category:')) return productCategory(item) === filter.slice(9)
  return false
}

function LegacyImage({ item }: { item: HistoricalItem }) {
  const [src, setSrc] = useState<string | null>(item.image || null)
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (src || !item.hasImage) return
    const el = ref.current
    if (!el) return
    let cancelled = false
    const obs = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return
      obs.disconnect()
      fetch(`/api/inventory/legacy-review?image=${encodeURIComponent(item.id)}`, { credentials: 'include' })
        .then(response => response.ok ? response.json() : null)
        .then(result => { if (!cancelled && result?.image) setSrc(result.image) })
        .catch(() => {})
    }, { rootMargin: '120px' })
    obs.observe(el)
    return () => { cancelled = true; obs.disconnect() }
  }, [item.id, item.hasImage, src])
  return <div ref={ref} className="absolute inset-0 bg-gray-200">{src && <img loading="lazy" decoding="async" src={src} alt="" className="h-full w-full object-cover" />}</div>
}

export function LegacyInventoryCard({ item }: { item: HistoricalItem }) {
  const date = item.updatedAt ? new Date(item.updatedAt) : null
  const nonzeroSizes = item.sizes.filter(size => size.quantity > 0)
  const recorded = item.type?.toLowerCase() === 'fabric'
    ? item.metres === null ? 'Not recorded' : `${item.metres} ${item.unit || 'm'}`
    : item.sizes.length ? nonzeroSizes.length ? nonzeroSizes.map(size => `${size.size}: ${size.quantity}`).join(', ') : '0' : 'Not recorded'
  return <article className="px-product-card relative aspect-[3/4] overflow-hidden rounded-2xl bg-gray-800 ring-2 ring-amber-500">
    <LegacyImage item={item} />
    <span className="absolute right-2 top-2 rounded-full bg-amber-500 px-2 py-1 text-[10px] font-bold text-black">Historical</span>
    <div className="px-on-image absolute bottom-0 w-full space-y-1 bg-gradient-to-t from-black via-black/80 to-transparent p-3 pt-10">
      <h4 className="font-bold text-white">{item.name || 'Unnamed legacy record'}</h4>
      <p className="text-xs text-gray-200">{item.type || 'Type not recorded'}{item.sku ? ` · ${item.sku}` : ''}</p>
      <p className="text-xs font-semibold text-amber-200">Historical stock: {recorded}</p>
      <p className="text-xs text-gray-300">Last saved: {date && !Number.isNaN(date.getTime()) ? date.toLocaleDateString('en-IN', { timeZone: 'Asia/Kolkata' }) : 'Unknown'}</p>
      <p className="break-all text-[10px] text-gray-300">Record: {item.id}</p>
    </div>
  </article>
}

export function useLegacyInventory(enabled: boolean) {
  const [items, setItems] = useState<HistoricalItem[] | null>(null)
  const [error, setError] = useState('')
  const [attempt, setAttempt] = useState(0)

  useEffect(() => {
    if (!enabled) return
    const controller = new AbortController()
    setError('')
    fetch('/api/inventory/legacy-review', { cache: 'no-store', signal: controller.signal })
      .then(async response => {
        const result = await response.json()
        if (!response.ok) throw new Error(result.error || 'Could not load historical products')
        if (!Array.isArray(result.items)) throw new Error('Invalid historical product response. Please retry.')
        setItems(result.items)
      })
      .catch(error => { if (!controller.signal.aborted) setError(error instanceof Error ? error.message : 'Could not load historical products') })
    return () => controller.abort()
  }, [attempt, enabled])

  return { items: enabled ? items : null, error: enabled ? error : '', retry: () => setAttempt(value => value + 1) }
}
