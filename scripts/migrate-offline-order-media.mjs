import nextEnv from '@next/env'
import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'

nextEnv.loadEnvConfig(process.cwd())

const APPLY = process.argv.includes('--apply')
const CONFIRM = process.argv.includes('--confirm=OFFLINE_ORDER_MEDIA')
const EXPECTED_REF = 'rhlwcjfryuivtlbrgnae'
const BUCKET = 'offline-order-media'
const IMAGE = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/=\r\n]+)$/
const BASE64 = /^[A-Za-z0-9+/]*={0,2}$/
const PAGE_SIZE = 10
const uuidUrl = id => `/api/fc/order-media/${id}`

const supabaseUrl = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\\n/g, '').trim()
const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\\n/g, '').trim()
if (!supabaseUrl || !serviceKey) throw new Error('Supabase service credentials are required')
if (new URL(supabaseUrl).hostname.split('.')[0] !== EXPECTED_REF) {
  throw new Error('The configured Supabase project is not the expected Poshakh production project')
}
if (APPLY && !CONFIRM) throw new Error('Applying changes requires --confirm=OFFLINE_ORDER_MEDIA')

const admin = createClient(supabaseUrl, serviceKey, {
  auth: { persistSession: false, autoRefreshToken: false },
  global: { fetch: (url, options) => fetch(url, { ...options, signal: AbortSignal.timeout(120_000) }) },
})
const mediaCache = new Map()
const totals = { rowsScanned: 0, rowsUpdated: 0, photos: 0, bytes: 0 }

async function mediaReference(orderId, dataUrl) {
  const match = dataUrl.match(IMAGE)
  if (!match) throw new Error('Unsupported or invalid inline image encountered')
  const base64 = match[2].replace(/\s/g, '')
  if (!base64 || base64.length % 4 !== 0 || !BASE64.test(base64)) {
    throw new Error('Invalid base64 image encountered')
  }
  if (base64.length > Math.ceil(10 * 1024 * 1024 / 3) * 4) throw new Error('Image exceeds the 10 MB limit')
  const bytes = Buffer.from(base64, 'base64')
  if (!bytes.length || bytes.toString('base64') !== base64) throw new Error('Invalid base64 image encountered')
  if (!bytes.length || bytes.length > 10 * 1024 * 1024) throw new Error('Image exceeds the 10 MB limit')
  const digest = createHash('sha256').update(bytes).digest('hex')
  const cacheKey = `${orderId}:${digest}`
  if (mediaCache.has(cacheKey)) return mediaCache.get(cacheKey)
  const ext = match[1] === 'image/jpeg' ? 'jpg' : match[1].slice('image/'.length)
  const objectPath = `images/${digest}.${ext}`
  const { error: uploadError } = await admin.storage.from(BUCKET).upload(objectPath, bytes, {
    contentType: match[1], cacheControl: '3600', upsert: true,
  })
  if (uploadError) throw new Error(`Storage upload failed for order ${orderId}: ${uploadError.message}`)
  const { data: asset, error: assetError } = await admin.from('offline_order_media_assets').upsert({
    order_id: orderId, object_path: objectPath, content_type: match[1], sha256: digest, byte_size: bytes.byteLength,
  }, { onConflict: 'order_id,sha256' }).select('id').single()
  if (assetError || !asset) throw new Error(`Photo registration failed for order ${orderId}: ${assetError?.message || 'missing ID'}`)
  totals.photos++
  totals.bytes += bytes.byteLength
  const reference = uuidUrl(asset.id)
  mediaCache.set(cacheKey, reference)
  return reference
}

async function convert(value, orderId) {
  if (typeof value === 'string') {
    if (!value.startsWith('data:image/')) return value
    if (!APPLY) {
      totals.photos++
      const match = value.match(IMAGE)
      if (!match) throw new Error('Unsupported or invalid inline image encountered')
      totals.bytes += Buffer.from(match[2].replace(/\s/g, ''), 'base64').byteLength
      return value
    }
    return mediaReference(orderId, value)
  }
  if (Array.isArray(value)) {
    const result = []
    for (const item of value) result.push(await convert(item, orderId))
    return result
  }
  if (value && typeof value === 'object') {
    const entries = []
    for (const [key, child] of Object.entries(value)) entries.push([key, await convert(child, orderId)])
    return Object.fromEntries(entries)
  }
  return value
}

async function migrateTable(table, select, update) {
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const { data, error } = await admin.from(table).select(select).order(table === 'offline_orders' ? 'id' : 'request_id').range(offset, offset + PAGE_SIZE - 1)
    if (error) throw new Error(`Could not read ${table} at offset ${offset}: ${error.message}`)
    for (const row of data || []) {
      totals.rowsScanned++
      const orderId = row.order_id || row.id
      const original = table === 'offline_orders' ? row.data : {
        request: row.request, before_data: row.before_data, after_data: row.after_data,
      }
      const converted = await convert(original, orderId)
      if (JSON.stringify(original) === JSON.stringify(converted)) continue
      totals.rowsUpdated++
      if (APPLY) {
        const { error: writeError } = await update(row, converted)
        if (writeError) throw new Error(`Could not migrate ${table} record for order ${orderId}: ${writeError.message}`)
      }
    }
    console.log(`${table}: scanned ${Math.min(offset + (data || []).length, offset + PAGE_SIZE)}; changed ${totals.rowsUpdated} total`)
    if (!data || data.length < PAGE_SIZE) break
  }
}

await migrateTable('offline_orders', 'id,data', (row, data) =>
  admin.rpc('migrate_offline_order_media', { p_order_id: row.id, p_data: data }))
await migrateTable('offline_order_changes', 'request_id,order_id,request,before_data,after_data', (row, data) =>
  admin.rpc('migrate_offline_order_history_media', {
    p_request_id: row.request_id, p_request: data.request, p_before_data: data.before_data, p_after_data: data.after_data,
  }))
await migrateTable('offline_tailoring_actions', 'request_id,order_id,request,before_data,after_data', (row, data) =>
  admin.rpc('migrate_offline_tailoring_action_media', {
    p_request_id: row.request_id, p_request: data.request, p_before_data: data.before_data, p_after_data: data.after_data,
  }))

console.log(JSON.stringify({ mode: APPLY ? 'apply' : 'dry-run', ...totals }, null, 2))
if (!APPLY) console.log('No rows or storage objects were changed.')
