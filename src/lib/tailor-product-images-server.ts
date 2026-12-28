import type { SupabaseClient } from '@supabase/supabase-js'
import { skuKey, onlineSkuSize, type OnlineSkuVariant } from './online-sku'
import { onlineSkuSchemaMissing } from './online-sku-store'
import { shopifyGraphQL } from './shopify'
import { inventoryProductImage, safeTailorImageUrl, type TailorProductImageData } from './tailor-product-image-data'

export interface ShopifyImageVariant {
  id: string
  sku: string | null
  image?: { url: string } | null
  product: { id: string; featuredImage?: { url: string } | null }
}

type ImageMapping = Pick<OnlineSkuVariant, 'sku' | 'product_id' | 'shopify_variant_id' | 'shopify_product_id'>

const IMAGE_QUERY = `query TailorProductImages($ids: [ID!]!) {
  nodes(ids: $ids) {
    ... on ProductVariant {
      id sku image { url }
      product { id featuredImage { url } }
    }
  }
}`

export function createShopifyImageLookup(
  query: (ids: string[]) => Promise<Array<ShopifyImageVariant | null>>,
  { ttlMs = 300_000, maxEntries = 1000, now = Date.now } = {},
) {
  const cache = new Map<string, { value: ShopifyImageVariant | null; expires: number }>()
  const pending = new Map<string, Promise<ShopifyImageVariant | null>>()
  return async (ids: string[]): Promise<Array<ShopifyImageVariant | null>> => {
    const unique = Array.from(new Set(ids))
    const missing = unique.filter(id => !pending.has(id) && (!cache.has(id) || cache.get(id)!.expires <= now()))
    for (let offset = 0; offset < missing.length; offset += 100) {
      const batch = missing.slice(offset, offset + 100)
      const request = Promise.resolve().then(() => query(batch)).then(nodes => {
        const byId = new Map(nodes.filter((node): node is ShopifyImageVariant => !!node).map(node => [node.id, node]))
        for (const id of batch) {
          cache.delete(id)
          cache.set(id, { value: byId.get(id) || null, expires: now() + ttlMs })
        }
        while (cache.size > maxEntries) cache.delete(cache.keys().next().value!)
        return byId
      })
      for (const id of batch) {
        pending.set(id, request.then(nodes => nodes.get(id) || null).finally(() => { pending.delete(id) }))
      }
    }
    return Promise.all(unique.map(id => pending.get(id) || Promise.resolve(cache.get(id)?.value || null)))
  }
}

const lookupImages = createShopifyImageLookup(async ids => {
  const data = await shopifyGraphQL<{ nodes: Array<ShopifyImageVariant | null> }>(IMAGE_QUERY, { ids })
  return data.nodes
})

interface LegacyImageIdentity {
  productId: string
  sku: string
  variantId?: string
  shopifyProductId?: string
}

const skuSnapshots = new Map<string, { expires: number; request: Promise<ShopifyImageVariant[]> }>()
async function lookupSkuImages(skus: string[]): Promise<ShopifyImageVariant[]> {
  const keys = Array.from(new Set(skus.map(skuKey)))
  const missing = keys.filter(key => !skuSnapshots.has(key) || skuSnapshots.get(key)!.expires <= Date.now())
  for (let offset = 0; offset < missing.length; offset += 20) {
    const batch = missing.slice(offset, offset + 20)
    const variables: Record<string, unknown> = {}
    const fields = batch.map((sku, index) => {
      variables[`q${index}`] = `sku:${JSON.stringify(sku)}`
      return `s${index}: productVariants(first: 100, query: $q${index}) {
        nodes { id sku image { url } product { id featuredImage { url } } }
        pageInfo { hasNextPage }
      }`
    })
    const query = `query LegacyTailorImages(${batch.map((_, i) => `$q${i}: String!`).join(',')}) { ${fields.join('\n')} }`
    const request = Promise.resolve().then(() => shopifyGraphQL<Record<string, {
      nodes: ShopifyImageVariant[]; pageInfo: { hasNextPage: boolean }
    }>>(query, variables))
    batch.forEach((sku, index) => {
      const entry = request.then(data => {
        const connection = data[`s${index}`]
        if (!connection || connection.pageInfo.hasNextPage) throw new Error('Shopify SKU lookup is incomplete.')
        return connection.nodes.filter(node => skuKey(node.sku || '') === sku)
      }).catch(error => { skuSnapshots.delete(sku); throw error })
      skuSnapshots.delete(sku)
      skuSnapshots.set(sku, { expires: Date.now() + 300_000, request: entry })
    })
    while (skuSnapshots.size > 1000) skuSnapshots.delete(skuSnapshots.keys().next().value!)
  }
  return (await Promise.all(keys.map(key => skuSnapshots.get(key)?.request || Promise.resolve([])))).flat()
}

function shopifyGid(value: unknown, kind: 'ProductVariant' | 'Product'): string | undefined {
  const id = typeof value === 'string' || typeof value === 'number' ? String(value) : ''
  if (/^\d+$/.test(id)) return `gid://shopify/${kind}/${id}`
  return new RegExp(`^gid://shopify/${kind}/\\d+$`).test(id) ? id : undefined
}

export function legacyTaskImageIdentity(
  task: Record<string, unknown>, order: Record<string, unknown>,
): LegacyImageIdentity | null {
  if (typeof task.productId !== 'string' || !task.productId || !onlineSkuSize(String(task.size || ''))) return null
  const items = Array.isArray(order.items) && order.items.length ? order.items : [order]
  const candidates = items.filter(item => {
    if (!item || typeof item !== 'object') return false
    const sku = skuKey(String(item.sku || (items.length === 1 ? order.sku || '' : '')))
    const sizeOption = Array.isArray(item.variant?.selectedOptions)
      ? item.variant.selectedOptions.find((option: { name?: string }) => option.name?.toLowerCase() === 'size')?.value : ''
    const size = onlineSkuSize(String(item.size || sizeOption || item.variantTitle || item.variant_title || (items.length === 1 ? order.size || '' : '')))
      || onlineSkuSize(sku.split(/[-_.]/).at(-1) || '')
    const internalId = item.outfitId || item.productId || (items.length === 1 ? order.outfitId : null)
    return size === onlineSkuSize(String(task.size)) && !!sku && sku.length <= 200 && !/[\x00-\x1f\x7f]/.test(sku)
      && (!task.sku || skuKey(String(task.sku)) === sku)
      && (!internalId || String(internalId) === task.productId)
  })
  if (candidates.length !== 1) return null
  const item = candidates[0]
  return {
    productId: task.productId,
    sku: skuKey(String(item.sku || order.sku || '')),
    variantId: shopifyGid(item.variant?.id || item.variant_id || item.shopifyVariantId, 'ProductVariant'),
    shopifyProductId: shopifyGid(item.variant?.product?.id || item.product?.id || item.product_id || item.shopifyProductId, 'Product'),
  }
}

async function enrichLegacyTaskImages(
  admin: SupabaseClient,
  result: TailorProductImageData,
  mappings: ImageMapping[],
  lookup: (ids: string[]) => Promise<Array<ShopifyImageVariant | null>>,
  lookupSkus: (skus: string[]) => Promise<ShopifyImageVariant[]>,
) {
  const { data: tasks, error } = await admin.from('tailor_floor_documents_list')
    .select('document_id,data').eq('collection_name', 'priority_tasks')
    .eq('data->>status', 'awaiting_approval').order('document_id').limit(501)
  if (error) {
    result.warnings.push('Legacy approval image links could not be read; inventory images were retained.')
    return
  }
  if ((tasks?.length || 0) > 500) result.warnings.push('Legacy approval image lookup is limited to 500 active tasks.')
  const active = (tasks || []).slice(0, 500).map(row => row.data as Record<string, unknown>)
    .filter(task => typeof task.linkedOrderId === 'string' && typeof task.productId === 'string'
      && (!task.platform || String(task.platform).includes('Shopify')))
  if (!active.length) return
  const orderIds = Array.from(new Set(active.map(task => String(task.linkedOrderId))))
  const orders = new Map<string, Record<string, unknown>>()
  for (let offset = 0; offset < orderIds.length; offset += 100) {
    const response = await admin.from('production_orders').select('id,items,sku,size,outfitId').in('id', orderIds.slice(offset, offset + 100))
    if (response.error) {
      result.warnings.push('Linked order SKUs could not be read for legacy approval images; inventory images were retained.')
      return
    }
    for (const row of response.data || []) orders.set(row.id, row)
  }
  const identities: LegacyImageIdentity[] = []
  for (const task of active) {
    const order = orders.get(String(task.linkedOrderId))
    const identity = order ? legacyTaskImageIdentity(task, order) : null
    if (!identity) {
      result.warnings.push(`Legacy approval ${String(task.productId)} has no unique exact order SKU/size link; inventory image retained.`)
      continue
    }
    const canonical = mappings.filter(row => skuKey(row.sku) === identity.sku)
    if (canonical.length) {
      if (canonical.some(row => row.product_id !== identity.productId)) {
        result.warnings.push(`Legacy SKU ${identity.sku} conflicts with the saved task product identity; inventory image retained.`)
      }
      continue
    }
    identities.push(identity)
  }
  if (!identities.length) return
  try {
    const ids = Array.from(new Set(identities.filter(row => row.variantId).map(row => row.variantId!)))
    const skus = Array.from(new Set(identities.filter(row => !row.variantId).map(row => row.sku)))
    const variantNodes = ids.length ? await lookup(ids) : []
    const skuNodes = skus.length ? await lookupSkus(skus) : []
    const nodes = [...variantNodes, ...skuNodes].filter((node): node is ShopifyImageVariant => !!node)
    const accepted: ImageMapping[] = []
    for (const identity of identities) {
      const matches = nodes.filter(node => skuKey(node.sku || '') === identity.sku
        && (!identity.variantId || node.id === identity.variantId))
      const unique = new Map(matches.map(node => [node.id, node]))
      const node = unique.size === 1 ? Array.from(unique.values())[0] : null
      if (!node || !shopifyGid(node.id, 'ProductVariant') || !shopifyGid(node.product?.id, 'Product')
        || (identity.shopifyProductId && identity.shopifyProductId !== node.product.id)) {
        result.warnings.push(`Legacy SKU ${identity.sku} has an ambiguous or unverified Shopify identity; inventory image retained.`)
        continue
      }
      accepted.push({ sku: identity.sku, product_id: identity.productId, shopify_variant_id: node.id, shopify_product_id: node.product.id })
    }
    applyShopifyProductImages(result, accepted, nodes)
  } catch {
    result.warnings.push('Legacy Shopify SKU images are unavailable; inventory and Setup fallback images remain available.')
  }
}

export function applyShopifyProductImages(
  result: TailorProductImageData,
  mappings: ImageMapping[],
  nodes: Array<ShopifyImageVariant | null>,
): void {
  const groups = new Map<string, ImageMapping[]>()
  for (const row of mappings) {
    const key = skuKey(row.sku)
    groups.set(key, [...(groups.get(key) || []), row])
  }
  const byId = new Map(nodes.filter((node): node is ShopifyImageVariant => !!node).map(node => [node.id, node]))
  const productChoices = new Map<string, { url: string; variant: boolean }>()
  for (const [sku, rows] of Array.from(groups.entries()).sort(([a], [b]) => a.localeCompare(b))) {
    const identities = new Set(rows.map(row => `${row.product_id}|${row.shopify_variant_id}|${row.shopify_product_id}`))
    if (!sku || identities.size !== 1) {
      result.warnings.push(`Ambiguous canonical SKU ${sku || '(empty)'}; its Shopify image was not used.`)
      continue
    }
    const row = rows[0]
    const node = byId.get(row.shopify_variant_id)
    if (!node || node.product?.id !== row.shopify_product_id || skuKey(node.sku || '') !== sku) {
      result.warnings.push(`Shopify identity could not be verified for SKU ${sku}; existing images were retained.`)
      continue
    }
    const variantUrl = safeTailorImageUrl(node.image?.url)
    const featuredUrl = safeTailorImageUrl(node.product.featuredImage?.url)
    const variant = variantUrl?.startsWith('https://') ? variantUrl : null
    const image = variant || (featuredUrl?.startsWith('https://') ? featuredUrl : null)
    if (!image) continue
    result.variantImages[sku] = image
    result.variantIds[node.id] = image
    if (!productChoices.has(row.product_id) || (variant && !productChoices.get(row.product_id)!.variant)) {
      productChoices.set(row.product_id, { url: image, variant: !!variant })
    }
  }
  productChoices.forEach(({ url }, id) => { result.images[id] = url })
}

export async function readTailorProductImages(
  admin: SupabaseClient,
  lookup: (ids: string[]) => Promise<Array<ShopifyImageVariant | null>> = lookupImages,
  lookupSkus: (skus: string[]) => Promise<ShopifyImageVariant[]> = lookupSkuImages,
): Promise<TailorProductImageData> {
  const result: TailorProductImageData = { images: {}, variantImages: {}, variantIds: {}, warnings: [] }
  for (let offset = 0; ; offset += 250) {
    const { data, error } = await admin.from('fabrics').select('id,imageUrl').in('type', ['outfit', 'fabric']).order('id').range(offset, offset + 249)
    if (error) throw new Error('Unable to read inventory product images.')
    for (const row of data || []) {
      const image = inventoryProductImage(row.id, row.imageUrl)
      if (image) result.images[row.id] = image
    }
    if (!data || data.length < 250) break
  }
  const mappings: ImageMapping[] = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('online_sku_variants')
      .select('sku,product_id,shopify_variant_id,shopify_product_id').order('sku').range(offset, offset + 499)
    if (error) {
      result.warnings.push(onlineSkuSchemaMissing(error)
        ? 'Install the online SKU Master SQL migration to resolve Shopify images. Existing inventory and Setup images remain available.'
        : 'Online SKU mappings are unavailable; check database permissions. Existing inventory and Setup images remain available.')
      await enrichLegacyTaskImages(admin, result, [], lookup, lookupSkus)
      return result
    }
    mappings.push(...(data || []))
    if (!data || data.length < 500) break
  }
  const verified = mappings.filter(row => /^gid:\/\/shopify\/ProductVariant\/\d+$/.test(row.shopify_variant_id)
    && /^gid:\/\/shopify\/Product\/\d+$/.test(row.shopify_product_id))
  if (!mappings.length) {
    result.warnings.push('No online SKU Master mappings are configured; catalog-wide Shopify image enrichment was not requested. Only uniquely linked active approval order SKUs can be enriched; other images use inventory and Setup fallback.')
  }
  if (verified.length !== mappings.length) result.warnings.push('Some online SKU mappings have invalid Shopify identifiers and were skipped.')
  if (verified.length) {
    try {
      applyShopifyProductImages(result, mappings, await lookup(verified.map(row => row.shopify_variant_id)))
    } catch {
      // Shopify exceptions can contain token-exchange responses; never send them to the browser.
      result.warnings.push('Shopify images are unavailable; check Shopify configuration and product read permissions. Existing inventory and Setup images remain available.')
    }
  }
  await enrichLegacyTaskImages(admin, result, mappings, lookup, lookupSkus)
  return result
}
