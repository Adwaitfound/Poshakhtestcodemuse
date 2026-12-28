import type { SupabaseClient } from '@supabase/supabase-js'
import { skuKey, type OnlineSkuVariant, type OnlineSkuChannel } from './online-sku'
import { resolveListingSku } from './listing-combinations-store'

export function onlineSkuSchemaMissing(error: { code?: string } | null): boolean {
  return !!error && ['42P01', 'PGRST205', 'PGRST202'].includes(error.code || '')
}

export async function readOnlineSkus(admin: SupabaseClient) {
  const variants: OnlineSkuVariant[] = []
  const channels: OnlineSkuChannel[] = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('online_sku_variants')
      .select('sku,product_id,size,shopify_variant_id,shopify_product_id,product_title,variant_title')
      .order('sku').range(offset, offset + 499)
    if (error) throw new Error(onlineSkuSchemaMissing(error) ? 'Install the online SKU Master SQL migration before using this screen.' : error.message)
    variants.push(...(data || []))
    if (!data || data.length < 500) break
  }
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('online_sku_channels')
      .select('channel,channel_sku,canonical_sku').order('channel_sku_key').range(offset, offset + 499)
    if (error) throw new Error(error.message)
    channels.push(...(data || []))
    if (!data || data.length < 500) break
  }
  return { variants, channels }
}

let missingSchemaReported = false

export async function resolveOnlineSku(admin: SupabaseClient, sku: string, platform?: string | null): Promise<OnlineSkuVariant | null> {
  if (!sku.trim()) return null
  let canonical = skuKey(sku)
  if (platform === 'Amazon FBA') {
    const { data, error } = await admin.from('online_sku_channels')
      .select('canonical_sku').eq('channel', 'fba').eq('channel_sku_key', canonical).maybeSingle()
    if (error) {
      if (!onlineSkuSchemaMissing(error)) throw new Error(`Could not resolve FBA SKU: ${error.message}`)
      reportMissingSchema()
      return null
    }

    if (data) canonical = skuKey(data.canonical_sku)
  }
  const { data, error } = await admin.from('online_sku_variants')
    .select('sku,product_id,size,shopify_variant_id,shopify_product_id,product_title,variant_title')
    .eq('sku_key', canonical).maybeSingle()
  if (error) {
    if (!onlineSkuSchemaMissing(error)) throw new Error(`Could not resolve online SKU: ${error.message}`)
    reportMissingSchema()
    return null
  }
  return data || ((!platform || /^shopify/i.test(platform)) ? await resolveListingSku(admin, canonical) : null)
}

export async function onlineProductIsMapped(admin: SupabaseClient, productId: string): Promise<boolean> {
  const { data, error } = await admin.from('online_sku_variants').select('sku').eq('product_id', productId).limit(1)
  if (error) {
    if (!onlineSkuSchemaMissing(error)) throw new Error(`Could not check online product identity: ${error.message}`)
    reportMissingSchema()
    return false
  }
  return !!data?.length
}

function reportMissingSchema() {
  if (!missingSchemaReported) {
    console.warn('Online SKU Master migration is not installed; retaining legacy matching until rollout.')
    missingSchemaReported = true
  }
}
