'use client'

import { useCallback, useEffect, useState } from 'react'
import { createSharedImageLoader, type TailorProductImageData } from './tailor-product-image-data'

export { resolveTailorProductImage, safeTailorImageUrl } from './tailor-product-image-data'
export type { TailorProductImageData, TailorImageSource } from './tailor-product-image-data'

const empty: TailorProductImageData = { images: {}, variantImages: {}, variantIds: {}, warnings: [] }
const listeners = new Set<(data: TailorProductImageData) => void>()
const shared = createSharedImageLoader(async () => {
  const response = await fetch('/api/readymade/tailor/product-images', { cache: 'no-store', credentials: 'same-origin' })
  const data = await response.json()
  if (!response.ok) throw new Error(typeof data.error === 'string' ? data.error : 'Unable to load product images.')
  if (!data.images || !data.variantImages || !Array.isArray(data.warnings)) throw new Error('Invalid product image response.')
  return { ...data, variantIds: data.variantIds || {} } as TailorProductImageData
})

export interface TailorProductImagesResult extends TailorProductImageData {
  loading: boolean
  error: string | null
  refresh: () => Promise<void>
}

export function useTailorProductImages(enabled = true): TailorProductImagesResult {
  const [data, setData] = useState<TailorProductImageData>(empty)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const load = useCallback(async (refresh: boolean) => {
    if (!enabled) return
    setLoading(true)
    setError(null)
    try {
      const next = await shared.load(refresh)
      listeners.forEach(listener => listener(next))
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Unable to load product images.')
    } finally {
      setLoading(false)
    }
  }, [enabled])

  useEffect(() => {
    if (!enabled) {
      setData(empty)
      setError(null)
      setLoading(false)
      return
    }
    const update = (next: TailorProductImageData) => { setData(next); setError(null) }
    listeners.add(update)
    const cached = shared.peek()
    if (cached) setData(cached)
    void load(false)
    return () => { listeners.delete(update) }
  }, [enabled, load])

  const refresh = useCallback(() => load(true), [load])
  return { ...data, loading, error, refresh }
}
