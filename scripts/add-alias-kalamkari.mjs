import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'

readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g,'').trim()
})

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

// Look up outfit
const { data: outfit } = await sb.from('fabrics').select('id,name,sku').eq('sku','OUT-KALAM-NA-TOP').maybeSingle()
if (!outfit) { console.error('Outfit OUT-KALAM-NA-TOP not found'); process.exit(1) }
console.log('Found outfit:', outfit)

// Upsert alias via PATCH on the unique constraint name
const qs = new URLSearchParams({ platform: 'eq.Amazon', sku: 'eq.TOP-HALT-KLMKRI_M' })
const headers = {
  'apikey': process.env.SUPABASE_SERVICE_ROLE_KEY,
  'Authorization': `Bearer ${process.env.SUPABASE_SERVICE_ROLE_KEY}`,
  'Content-Type': 'application/json',
  'Prefer': 'return=representation',
}
// Check existing
const existing = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/outfit_aliases?${qs}`, { headers })
const rows = await existing.json()
console.log('Existing alias rows:', rows)

if (rows.length > 0) {
  const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/outfit_aliases?${qs}`, {
    method: 'PATCH', headers, body: JSON.stringify({ outfitId: outfit.id }),
  })
  if (!res.ok) { console.error('patch failed:', await res.text()); process.exit(1) }
  console.log('✓ Alias updated: TOP-HALT-KLMKRI_M (Amazon) →', outfit.name)
} else {
  const res = await fetch(`${process.env.NEXT_PUBLIC_SUPABASE_URL}/rest/v1/outfit_aliases`, {
    method: 'POST', headers: { ...headers, 'Prefer': 'resolution=merge-duplicates' },
    body: JSON.stringify({ platform: 'Amazon', sku: 'TOP-HALT-KLMKRI_M', title: null, outfitId: outfit.id }),
  })
  if (!res.ok) { console.error('insert failed:', await res.text()); process.exit(1) }
  console.log('✓ Alias created: TOP-HALT-KLMKRI_M (Amazon) →', outfit.name)
}

// Backfill: update production_orders line items that have this SKU but outfitId=NULL
const { data: orders } = await sb
  .from('production_orders')
  .select('id, orderNumber, items')
  .like('source', '%Amazon%')
  .filter('stockDeductedAt', 'not.is', null)

let backfilled = 0
for (const o of (orders || [])) {
  let changed = false
  const items = (o.items || []).map(li => {
    if (li.sku === 'TOP-HALT-KLMKRI_M' && !li.outfitId) {
      changed = true
      return { ...li, outfitId: outfit.id }
    }
    return li
  })
  if (changed) {
    await sb.from('production_orders').update({ items }).eq('id', o.id)
    backfilled++
    console.log(`  backfilled order ${o.orderNumber}`)
  }
}
console.log(`✓ Backfilled ${backfilled} order(s)`)
