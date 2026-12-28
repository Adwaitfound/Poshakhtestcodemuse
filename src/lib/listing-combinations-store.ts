import type { SupabaseClient } from '@supabase/supabase-js'
import type { OnlineSkuVariant } from './online-sku'

let missingReported = false
function missing(error: { code?: string }) {
  if (!['42P01', 'PGRST205'].includes(error.code || '')) return false
  if (!missingReported) {
    console.warn('Online listing combinations are not installed; explicit listing aliases are unavailable.')
    missingReported = true
  }
  return true
}

export async function resolveListingTitle(admin: SupabaseClient, title: string): Promise<string | null> {
  if (!title.trim()) return null
  const { data, error } = await admin.from('online_listing_links').select('product_id').eq('title', title).limit(101)
  if (error) {
    if (missing(error)) return null
    throw new Error(`Could not resolve reviewed listing title: ${error.message}`)
  }
  if (data?.length === 101) throw new Error('Too many identical listing titles; review the mapping before stock processing.')
  const ids = new Set((data || []).map(row => String(row.product_id)))
  if (ids.size > 1) throw new Error('Listing title identifies different inventory items. Review the mappings before stock processing.')
  return ids.size ? Array.from(ids)[0] : null
}

export async function resolveListingSku(admin: SupabaseClient, sku: string): Promise<OnlineSkuVariant | null> {
  if (!sku.trim()) return null
  const { data, error } = await admin.from('online_listing_variant_links')
    .select('variant_id,listing_id,sku,size,product_id').eq('sku_key', sku.trim().toUpperCase()).limit(101)
  if (error) {
    if (missing(error)) return null
    throw new Error(`Could not resolve reviewed listing SKU: ${error.message}`)
  }
  if (data?.length === 101) throw new Error('Too many identical listing SKUs; review the mapping before stock processing.')
  if (!data?.length) return null
  const identities = new Set(data.map(row => `${row.product_id}:${row.size}`))
  if (identities.size !== 1) throw new Error('Listing SKU identifies different inventory items or sizes. Review the mappings before stock processing.')
  const row = data[0]
  return { sku: row.sku, product_id: row.product_id, size: row.size, shopify_variant_id: row.variant_id,
    shopify_product_id: row.listing_id, product_title: '', variant_title: row.size }
}
