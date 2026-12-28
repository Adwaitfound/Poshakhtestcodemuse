export const ONLINE_SKU_SIZES = ['XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL', 'XXXL', 'FREE'] as const
export const SHOPIFY_SKU_FIELDS = 'id sku title selectedOptions { name value } product { id title status }'

export interface ShopifySkuVariant {
  id: string
  sku: string
  title: string
  selectedOptions: Array<{ name: string; value: string }>
  product: { id: string; title: string; status: string }
}

export interface OnlineSkuVariant {
  sku: string
  product_id: string
  size: string
  shopify_variant_id: string
  shopify_product_id: string
  product_title: string
  variant_title: string
}

export interface OnlineSkuChannel {
  channel: 'fba'
  channel_sku: string
  canonical_sku: string
}

export interface OnlineSkuProduct {
  id: string
  name: string
  sku: string | null
  type: string | null
  stockBreakdown: Record<string, number | string> | null
}

export interface OnlineSkuMapping {
  productId: string
  shopifyVariantId: string
  size: string
  fbaSkus: string[]
}

export interface OnlineSkuIdentity {
  onlineSkus?: Array<Pick<OnlineSkuVariant, 'sku' | 'size' | 'product_title'>>
}

export function onlineVariantSku(product: OnlineSkuIdentity, size: string): string | null {
  const key = onlineSkuSize(size)
  return product.onlineSkus?.find(variant => variant.size === key)?.sku || null
}

export function fbaStandardVariants(
  product: { sku?: string; productId?: string }, variants: OnlineSkuVariant[], channels: OnlineSkuChannel[],
): OnlineSkuVariant[] {
  const key = skuKey(product.sku || '')
  const alias = channels.find(row => skuKey(row.channel_sku) === key)
  const canonical = alias ? skuKey(alias.canonical_sku) : key
  const exact = variants.filter(row => skuKey(row.sku) === canonical)
  return exact.length ? exact : variants.filter(row => row.product_id === product.productId)
}

export function skuKey(value: string): string {
  return value.trim().toUpperCase()
}

export function onlineSkuSize(value: string): string | null {
  const size = value.trim().toUpperCase().replace(/^SIZE\s*:\s*/, '').replace(/\s+/g, '')
  const normalized = size === 'FREESIZE' || size === 'ONESIZE' ? 'FREE' : size === '2XL' ? 'XXL' : size === '3XL' ? 'XXXL' : size
  return ONLINE_SKU_SIZES.find(entry => entry === normalized) || null
}

export function shopifyVariantSize(variant: ShopifySkuVariant): string {
  const option = variant.selectedOptions.find(entry => entry.name.trim().toLowerCase() === 'size')
  return (option && onlineSkuSize(option.value)) || onlineSkuSize(variant.sku.split(/[-_.]/).at(-1) || '') || ''
}

export function parseOnlineSkuMappings(input: unknown): OnlineSkuMapping[] {
  if (!Array.isArray(input) || !input.length || input.length > 500) throw new Error('Select between 1 and 500 size variants per batch.')
  return input.map(entry => {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error('Invalid mapping row.')
    const { productId, shopifyVariantId, size, fbaSkus } = entry
    if (typeof productId !== 'string' || !productId.trim() || productId.length > 200
      || typeof shopifyVariantId !== 'string' || !/^gid:\/\/shopify\/ProductVariant\/\d+$/.test(shopifyVariantId)
      || typeof size !== 'string' || !onlineSkuSize(size)
      || !Array.isArray(fbaSkus) || fbaSkus.length > 20
      || fbaSkus.some(sku => typeof sku !== 'string' || !sku.trim() || sku.length > 200 || /[\x00-\x1f\x7f]/.test(sku))) {
      throw new Error('Each row needs an online product, Shopify variant, supported size and valid FBA SKUs.')
    }
    return { productId: productId.trim(), shopifyVariantId, size: onlineSkuSize(size)!, fbaSkus: fbaSkus.map(sku => sku.trim()) }
  })
}

export function duplicateOnlineProducts(products: OnlineSkuProduct[]): string[] {
  const warnings: string[] = []
  for (const field of ['name', 'sku'] as const) {
    const groups = new Map<string, OnlineSkuProduct[]>()
    for (const product of products) {
      const key = skuKey(product[field] || '').replace(/\s+/g, ' ')
      if (key) groups.set(key, [...(groups.get(key) || []), product])
    }
    for (const rows of Array.from(groups.values()).filter(rows => rows.length > 1)) {
      warnings.push(`Same ${field}: ${rows.map(row => `${row.name} [${row.id}]`).join(' / ')}. Records will not be merged.`)
    }
  }
  return warnings
}
