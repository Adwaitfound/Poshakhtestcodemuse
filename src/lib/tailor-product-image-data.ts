import { skuKey } from './online-sku'

export interface TailorProductImageData {
  images: Record<string, string>
  variantImages: Record<string, string>
  variantIds: Record<string, string>
  warnings: string[]
}

export function safeTailorImageUrl(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const url = value.trim()
  if (!url || url.length > 4096 || /[\x00-\x1f\x7f\\]/.test(url)) return null
  if (url.startsWith('/') && !url.startsWith('//')) return url
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password
      || Array.from(parsed.searchParams.keys()).some(key => /^(access_token|token|authorization)$/i.test(key))) return null
    return parsed.href
  } catch {
    return null
  }
}

export function inventoryProductImage(productId: string, image: unknown): string | null {
  if (typeof image === 'string' && /^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=\s]+$/.test(image.trim())
    && image.trim().split(',')[1].length <= 2_800_000) {
    return `/api/readymade/tailor/inventory/image?productId=${encodeURIComponent(productId)}`
  }
  return safeTailorImageUrl(image)
}

export interface TailorImageSource {
  productId?: string | null
  sku?: string | null
  shopifyVariantId?: string | null
  imageUrl?: string | null
  setupImageUrl?: string | null
}

export function resolveTailorProductImage(
  data: Pick<TailorProductImageData, 'images' | 'variantImages'> & Partial<Pick<TailorProductImageData, 'variantIds'>>,
  source: TailorImageSource,
): string | null {
  return safeTailorImageUrl(source.shopifyVariantId ? data.variantIds?.[source.shopifyVariantId] : null)
    || safeTailorImageUrl(source.sku ? data.variantImages[skuKey(source.sku)] : null)
    || safeTailorImageUrl(source.productId ? data.images[source.productId] : null)
    || (source.productId ? inventoryProductImage(source.productId, source.imageUrl) : safeTailorImageUrl(source.imageUrl))
    || safeTailorImageUrl(source.setupImageUrl)
}

export function createSharedImageLoader(
  fetchData: () => Promise<TailorProductImageData>,
  ttlMs = 300_000,
  now: () => number = Date.now,
) {
  let value: TailorProductImageData | null = null
  let expires = 0
  let pending: Promise<TailorProductImageData> | null = null
  return {
    peek: () => value,
    clear: () => { value = null; expires = 0 },
    load(refresh = false): Promise<TailorProductImageData> {
      if (pending) return pending
      if (!refresh && value && now() < expires) return Promise.resolve(value)
      pending = fetchData().then(data => {
        value = data
        expires = now() + ttlMs
        return data
      }).finally(() => { pending = null })
      return pending
    },
  }
}
