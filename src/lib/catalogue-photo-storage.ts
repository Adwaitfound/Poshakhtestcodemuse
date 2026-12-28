import { createHash } from 'node:crypto'
import type { SupabaseClient } from '@supabase/supabase-js'

export type CataloguePhotoScope = 'online' | 'fc' | 'br'
export const CATALOGUE_PHOTO_BUCKET = 'catalogue-photos'
export const CATALOGUE_PHOTO_LINK_SECONDS = 3600

export function cataloguePhotoStorageEnabled(): boolean {
  return process.env.CATALOGUE_PHOTO_STORAGE_ENABLED === 'true'
}

function storage(admin: SupabaseClient) {
  return admin.storage.from(CATALOGUE_PHOTO_BUCKET)
}

export async function cataloguePhotoLinks(admin: SupabaseClient, scope: CataloguePhotoScope, ids?: string[]): Promise<Record<string, string>> {
  if (!cataloguePhotoStorageEnabled() || ids?.length === 0) return {}
  const assets: { product_id: string; object_path: string }[] = []
  for (let offset = 0; ; offset += 500) {
    let query = admin.from('catalogue_photo_assets').select('product_id,object_path').eq('scope', scope).order('product_id')
    if (ids) query = query.in('product_id', ids)
    const { data, error } = await query.range(offset, offset + 499)
    if (error) throw new Error(`Could not load catalogue photo links: ${error.message}`)
    assets.push(...(data || []))
    if (!data || data.length < 500) break
  }
  const links: Record<string, string> = Object.create(null)
  for (let offset = 0; offset < assets.length; offset += 100) {
    const batch = assets.slice(offset, offset + 100)
    const { data, error } = await storage(admin).createSignedUrls(batch.map(asset => asset.object_path), CATALOGUE_PHOTO_LINK_SECONDS)
    if (error) throw new Error(`Could not sign catalogue photo links: ${error.message}`)
    if (data?.length !== batch.length || data.some(link => link.error || !link.signedUrl)) throw new Error('Some catalogue photo links could not be signed')
    batch.forEach((asset, index) => { links[asset.product_id] = data[index].signedUrl })
  }
  return links
}

// Keep the source photo intact. An image-change trigger invalidates this private,
// content-addressed copy, and registration checks that the source has not changed.
export async function cacheCataloguePhoto(admin: SupabaseClient, scope: CataloguePhotoScope, productId: string, image: string): Promise<string | null> {
  if (!cataloguePhotoStorageEnabled()) return null
  const match = image.trim().match(/^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/)
  if (!match) return null
  const bytes = Buffer.from(match[2], 'base64')
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) return null
  const extension = match[1] === 'image/jpeg' ? 'jpg' : match[1].slice(6)
  const path = `${scope}/${createHash('sha256').update(bytes).digest('hex')}.${extension}`
  const bucket = storage(admin)
  const { error: uploadError } = await bucket.upload(path, bytes, { contentType: match[1], cacheControl: '3600', upsert: false })
  if (uploadError && String(uploadError.statusCode) !== '409') throw new Error(`Could not store catalogue photo: ${uploadError.message}`)
  const { data: registered, error: registerError } = await admin.rpc('register_catalogue_photo_asset', {
    p_scope: scope, p_product_id: productId, p_source_image: image, p_object_path: path,
  })
  if (registerError) throw new Error(`Could not register catalogue photo: ${registerError.message}`)
  if (!registered) throw new Error('The product photo changed while it was loading. Refresh and try again.')
  const { data, error } = await bucket.createSignedUrl(path, CATALOGUE_PHOTO_LINK_SECONDS)
  if (error || !data?.signedUrl) throw new Error(`Could not sign catalogue photo: ${error?.message || 'Missing signed link'}`)
  return data.signedUrl
}
