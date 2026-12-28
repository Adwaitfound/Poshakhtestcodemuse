import { onlineSkuSize, type ShopifySkuVariant } from './online-sku'

export interface ListingLink {
  listing_id: string
  title: string
  product_id: string
}
export interface ListingVariantLink extends ListingLink {
  variant_id: string
  sku: string
  size: string
}

export function listingSize(variant: ShopifySkuVariant): string {
  const option = variant.selectedOptions.find(value => value.name.toLowerCase() === 'size')?.value || variant.title.split(' / ')[0]
  return onlineSkuSize(option.split('/')[0]) || ''
}

function words(value: string) {
  return new Set(value.toLowerCase().replace(/[^a-z0-9 ]/g, ' ').split(/\s+/)
    .filter(word => word.length > 2 && !['the', 'top', 'cotton', 'poshakh', 'women', 'for', 'tunic', 'with'].includes(word)))
}

export function listingSimilarity(left: string, right: string): number {
  const a = words(left), b = words(right)
  const overlap = Array.from(a).filter(word => b.has(word)).length
  return overlap < 2 ? 0 : overlap / Math.max(a.size, b.size, 1)
}

export function listingSuggestions(variants: ShopifySkuVariant[], kept: string[][]) {
  const listings = new Map<string, { id: string; title: string; families: Set<string> }>()
  for (const variant of variants) {
    const listing = listings.get(variant.product.id) || { id: variant.product.id, title: variant.product.title, families: new Set<string>() }
    const family = variant.sku?.toUpperCase().replace(/(^|[-_])(XXXS|XXS|XS|XXXL|XXL|XL|S|M|L)(?=[-_]|$)/g, '$1#').replace(/V\d+$/, '')
    if (family) listing.families.add(family)
    listings.set(listing.id, listing)
  }
  const rows = Array.from(listings.values()), result: Array<{ ids: string[]; titles: string[]; reason: string }> = []
  for (let i = 0; i < rows.length; i++) {
    for (let j = i + 1; j < rows.length; j++) {
      const a = rows[i], b = rows[j]
      if (kept.some(ids => ids.includes(a.id) && ids.includes(b.id))) continue
      const familyMatch = Array.from(a.families).some(value => b.families.has(value))
      if (!familyMatch && listingSimilarity(a.title, b.title) < 0.4) continue
      result.push({ ids: [a.id, b.id], titles: [a.title, b.title], reason: familyMatch ? 'Similar SKU family — review colour and cut' : 'Similar names — review colour and cut' })
    }
  }
  return result.slice(0, 100)
}
