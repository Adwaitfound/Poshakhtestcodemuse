import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

export const OFFLINE_ORDER_MEDIA_BUCKET = 'offline-order-media'
const INLINE_IMAGE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/
const MEDIA_URL = /^(?:https?:\/\/[^/]+)?\/api\/fc\/order-media\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const MAX_IMAGE_BYTES = 10 * 1024 * 1024
const MAX_REQUEST_IMAGE_BYTES = 24 * 1024 * 1024
const MAX_IMAGES_PER_REQUEST = 60

function mediaUrl(id: string) {
  return `/api/fc/order-media/${id}`
}

export function offlineOrderMediaId(value: unknown): string | null {
  if (typeof value !== 'string') return null
  return value.match(MEDIA_URL)?.[1] || null
}

export async function storeOfflineOrderMedia(
  admin: SupabaseClient,
  orderId: string,
  value: unknown,
): Promise<unknown> {
  if (!/^[A-Za-z0-9._-]{1,200}$/.test(orderId)) throw new Error('Invalid order ID for photo storage')
  const uploaded = new Map<string, string>()
  const rebound = new Map<string, string>()
  let totalBytes = 0

  // A photo captured while adding an order is first registered under the
  // draft's order ID. If that draft is reopened, repeated or billed under a
  // different order ID, the saved reference still points at an asset owned by
  // the old ID and the photo route cannot find its order, so the picture
  // renders broken. Re-register existing references under the order being
  // saved now so the reference always belongs to this order.
  async function rebindReference(id: string): Promise<string> {
    const cached = rebound.get(id)
    if (cached) return cached
    const { data: asset, error } = await admin.from('offline_order_media_assets')
      .select('id,order_id,object_path,content_type,sha256,byte_size').eq('id', id).maybeSingle()
    if (error || !asset) return mediaUrl(id)
    if (asset.order_id === orderId) {
      rebound.set(id, mediaUrl(id))
      return mediaUrl(id)
    }
    const { data: copy, error: copyError } = await admin.from('offline_order_media_assets').upsert({
      order_id: orderId,
      object_path: asset.object_path,
      content_type: asset.content_type,
      sha256: asset.sha256,
      byte_size: asset.byte_size,
    }, { onConflict: 'order_id,sha256' }).select('id').single()
    const url = copyError || !copy ? mediaUrl(id) : mediaUrl(copy.id)
    rebound.set(id, url)
    return url
  }

  async function visit(item: unknown): Promise<unknown> {
    if (typeof item === 'string') {
      const reference = item.match(MEDIA_URL)
      if (reference) return rebindReference(reference[1])
      if (!item.startsWith('data:image/')) return item
      const match = item.match(INLINE_IMAGE)
      if (!match) throw new Error('Only JPEG, PNG or WebP order photos can be saved')
      const base64 = match[2].replace(/\s/g, '')
      if (!base64 || base64.length % 4 !== 0 || !BASE64.test(base64)) {
        throw new Error('An order photo is not valid base64 data')
      }
      if (base64.length > Math.ceil(MAX_IMAGE_BYTES / 3) * 4) throw new Error('Each order photo must be 10 MB or smaller')
      const bytes = Buffer.from(base64, 'base64')
      if (!bytes.length || bytes.toString('base64') !== base64) throw new Error('An order photo is not valid base64 data')
      if (bytes.length > MAX_IMAGE_BYTES) throw new Error('Each order photo must be 10 MB or smaller')
      totalBytes += bytes.length
      if (totalBytes > MAX_REQUEST_IMAGE_BYTES) throw new Error('Order photos exceed the 24 MB upload limit')
      if (uploaded.size >= MAX_IMAGES_PER_REQUEST && !uploaded.has(match[0])) throw new Error('Too many order photos in one request')
      const digest = createHash('sha256').update(bytes).digest('hex')
      const existing = uploaded.get(digest)
      if (existing) return existing
      const ext = match[1] === 'image/jpeg' ? 'jpg' : match[1].slice('image/'.length)
      const objectPath = `images/${digest}.${ext}`
      const bucket = admin.storage.from(OFFLINE_ORDER_MEDIA_BUCKET)
      const { error: uploadError } = await bucket.upload(objectPath, bytes, {
        contentType: match[1],
        cacheControl: '3600',
        upsert: true,
      })
      if (uploadError) throw new Error(`Could not store order photo: ${uploadError.message}`)
      const { data: asset, error: assetError } = await admin.from('offline_order_media_assets').upsert({
        order_id: orderId,
        object_path: objectPath,
        content_type: match[1],
        sha256: digest,
        byte_size: bytes.byteLength,
      }, { onConflict: 'order_id,sha256' }).select('id').single()
      if (assetError || !asset) throw new Error(`Could not register order photo: ${assetError?.message || 'Missing photo record'}`)
      const url = mediaUrl(asset.id)
      uploaded.set(digest, url)
      return url
    }
    if (Array.isArray(item)) {
      const result = []
      for (const child of item) result.push(await visit(child))
      return result
    }
    if (item && typeof item === 'object') {
      const entries = []
      for (const [key, child] of Object.entries(item)) entries.push([key, await visit(child)] as const)
      return Object.fromEntries(entries)
    }
    return item
  }

  return visit(value)
}

// Checkout copies the branch catalogue photo into each bill line inside the database. Store-stock photos are
// still kept inline on fc_fabrics, so register them for this order first; the database then swaps them for
// stored references before the inline-media guard runs.
export async function storeCatalogueMediaForOrder(
  admin: SupabaseClient,
  orderId: string,
  items: unknown,
): Promise<number> {
  if (!Array.isArray(items)) return 0
  const ids = Array.from(new Set(items.flatMap(line => {
    const stockId = line && typeof line === 'object' ? (line as { stockId?: unknown }).stockId : null
    return typeof stockId === 'string' && stockId.startsWith('fc_fab:') ? [stockId.slice('fc_fab:'.length)] : []
  }))).filter(id => /^[A-Za-z0-9._-]{1,200}$/.test(id))
  if (!ids.length) return 0
  const { data, error } = await admin.from('fc_fabrics')
    .select('imageUrl:data->>imageUrl,photoUrl:data->>photoUrl').in('id', ids.slice(0, 200))
  if (error) throw new Error(`Could not read product photos: ${error.message}`)
  const photos = (data || []).flatMap(row => [row.imageUrl, row.photoUrl])
    .filter((photo): photo is string => typeof photo === 'string' && photo.startsWith('data:image/'))
  if (!photos.length) return 0
  await storeOfflineOrderMedia(admin, orderId, Array.from(new Set(photos)))
  return photos.length
}

// Photos are streamed through the app because some Indian ISPs block supabase.co,
// so devices must never be redirected to a storage URL.
export async function downloadOfflineOrderMedia(admin: SupabaseClient, objectPath: string): Promise<Blob> {
  const { data, error } = await admin.storage.from(OFFLINE_ORDER_MEDIA_BUCKET).download(objectPath)
  if (error || !data) throw new Error(`Could not open order photo: ${error?.message || 'Missing photo'}`)
  return data
}
