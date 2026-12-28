/**
 * Migrates base64 imageUrl values from Supabase tables → Supabase Storage bucket 'images'.
 * Run once: node migrate-images-to-storage.mjs
 *
 * Tables handled:
 *   fabrics       — imageUrl column (text)
 *   samples       — imageUrl column (text)
 *   fc_fabrics    — data->>'imageUrl' inside JSONB 'data' column
 */

import { createClient } from '@supabase/supabase-js'

const SUPABASE_URL = 'https://rhlwcjfryuivtlbrgnae.supabase.co'
// Use service role key so we can read + write without RLS restrictions
const SERVICE_KEY = 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJobHdjamZyeXVpdnRsYnJnbmFlIiwicm9sZSI6InNlcnZpY2Vfcm9sZSIsImlhdCI6MTc3NTA1ODExNSwiZXhwIjoyMDkwNjM0MTE1fQ.6FNccss-4wFKR2v5hlndTi0uBXvmLpa2vvGTKFHC1eY'
const BUCKET = 'images'

const supabase = createClient(SUPABASE_URL, SERVICE_KEY)

// --- helpers ---

function base64ToBuffer(dataUrl) {
  const comma = dataUrl.indexOf(',')
  if (comma === -1) return null
  const b64 = dataUrl.slice(comma + 1)
  return Buffer.from(b64, 'base64')
}

function mimeFromDataUrl(dataUrl) {
  const m = dataUrl.match(/^data:([^;]+);/)
  return m ? m[1] : 'image/webp'
}

function extFromMime(mime) {
  if (mime === 'image/webp') return 'webp'
  if (mime === 'image/jpeg') return 'jpg'
  if (mime === 'image/png') return 'png'
  return 'webp'
}

async function uploadBuffer(buffer, mime, prefix) {
  const ext = extFromMime(mime)
  const fileName = `${prefix}${Date.now()}_${Math.random().toString(36).slice(2)}.${ext}`
  const { error } = await supabase.storage.from(BUCKET).upload(fileName, buffer, {
    contentType: mime,
    upsert: false,
  })
  if (error) throw error
  const { data } = supabase.storage.from(BUCKET).getPublicUrl(fileName)
  return data.publicUrl
}

// --- migrate fabrics table ---
async function migrateFabrics() {
  console.log('\n=== fabrics ===')
  const { data: rows, error } = await supabase
    .from('fabrics')
    .select('id, imageUrl')
    .like('imageUrl', 'data:%')
  if (error) { console.error('  fetch error:', error.message); return }
  console.log(`  Found ${rows.length} rows with base64 imageUrl`)
  let ok = 0, fail = 0
  for (const row of rows) {
    try {
      const mime = mimeFromDataUrl(row.imageUrl)
      const buf = base64ToBuffer(row.imageUrl)
      if (!buf) { fail++; continue }
      const url = await uploadBuffer(buf, mime, 'fabrics/')
      await supabase.from('fabrics').update({ imageUrl: url }).eq('id', row.id)
      console.log(`  ✓ ${row.id} → ${url.slice(-40)}`)
      ok++
    } catch (e) {
      console.error(`  ✗ ${row.id}:`, e.message)
      fail++
    }
  }
  console.log(`  Done: ${ok} migrated, ${fail} failed`)
}

// --- migrate samples table ---
async function migrateSamples() {
  console.log('\n=== samples ===')
  const { data: rows, error } = await supabase
    .from('samples')
    .select('id, imageUrl')
    .like('imageUrl', 'data:%')
  if (error) { console.error('  fetch error:', error.message); return }
  console.log(`  Found ${rows.length} rows with base64 imageUrl`)
  let ok = 0, fail = 0
  for (const row of rows) {
    try {
      const mime = mimeFromDataUrl(row.imageUrl)
      const buf = base64ToBuffer(row.imageUrl)
      if (!buf) { fail++; continue }
      const url = await uploadBuffer(buf, mime, 'samples/')
      await supabase.from('samples').update({ imageUrl: url }).eq('id', row.id)
      console.log(`  ✓ ${row.id} → ${url.slice(-40)}`)
      ok++
    } catch (e) {
      console.error(`  ✗ ${row.id}:`, e.message)
      fail++
    }
  }
  console.log(`  Done: ${ok} migrated, ${fail} failed`)
}

// --- migrate fc_fabrics table (imageUrl inside JSONB 'data' column) ---
async function migrateFCFabrics() {
  console.log('\n=== fc_fabrics ===')
  const { data: rows, error } = await supabase
    .from('fc_fabrics')
    .select('id, data')
  if (error) { console.error('  fetch error:', error.message); return }
  const needsMigration = rows.filter(r => r.data?.imageUrl?.startsWith('data:'))
  console.log(`  Found ${needsMigration.length} rows with base64 imageUrl`)
  let ok = 0, fail = 0
  for (const row of needsMigration) {
    try {
      const b64 = row.data.imageUrl
      const mime = mimeFromDataUrl(b64)
      const buf = base64ToBuffer(b64)
      if (!buf) { fail++; continue }
      const url = await uploadBuffer(buf, mime, 'fc_fabrics/')
      const newData = { ...row.data, imageUrl: url }
      await supabase.from('fc_fabrics').update({ data: newData }).eq('id', row.id)
      console.log(`  ✓ ${row.id} → ${url.slice(-40)}`)
      ok++
    } catch (e) {
      console.error(`  ✗ ${row.id}:`, e.message)
      fail++
    }
  }
  console.log(`  Done: ${ok} migrated, ${fail} failed`)
}

// --- run ---
console.log('Starting base64 → Supabase Storage migration...')
await migrateFabrics()
await migrateSamples()
await migrateFCFabrics()
console.log('\nMigration complete.')
