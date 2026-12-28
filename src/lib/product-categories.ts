export const PRODUCT_CATEGORIES = ['Fabric', 'Saree', 'Blouse Piece', 'Kurta Set', 'Lehenga', 'Dupatta', 'Suit Set', 'Accessories', 'Shirt', "Men's Shirt", "Men's Kurta", 'Kurta', 'Top', 'Dress', 'Kurti', 'Outfit', 'Other']

export function categoryUsesSizes(category: string) {
  const name = category.trim().toLowerCase()
  return !/\bpiece\b/.test(name) && /\b(shirts?|kurtas?|tops?|dresses|dress|kurtis?|outfits?|skirts?|trousers?|pants?|lehengas?)\b/.test(name)
}

export function stockReceiptSizes(category: string, existing: readonly string[], defaults: readonly string[]) {
  const recorded = existing.filter(size => size !== 'quantity')
  return categoryUsesSizes(category)
    ? Array.from(new Set([...defaults, ...recorded, 'Free size']))
    : recorded.length ? Array.from(new Set(recorded)) : ['quantity']
}

export function productCategory(item: { productCategory?: string | null; itemType?: string | null; type?: string | null }) {
  if (item.productCategory?.trim()) return item.productCategory.trim()
  if (item.itemType?.trim() && item.itemType !== 'Other') return item.itemType.trim()
  return ({ fabric: 'Fabric', shirt: 'Shirt', saree: 'Saree', jewellery: 'Accessories', outfit: 'Outfit' } as Record<string, string>)[item.type || ''] || item.itemType?.trim() || 'Other'
}

export const PROTECTED_PRODUCT_CATEGORIES = ['Fabric', 'Outfit', 'Other', 'Saree', 'Accessories']

export function productCategoryOptions(names: readonly string[], registered?: readonly string[]) {
  const choices = registered?.length ? registered : [...PRODUCT_CATEGORIES, ...names]
  return Array.from(new Set(choices.filter(name => name.trim()).map(name => name.trim())))
}

export function categoryStockType(category: string): 'fabric' | 'outfit' | 'shirt' | 'saree' | 'jewellery' {
  return category === 'Fabric' ? 'fabric' : category === 'Shirt' ? 'shirt' : category === 'Saree' ? 'saree' : category === 'Accessories' ? 'jewellery' : 'outfit'
}
