// Reclassify rows that were mis-labeled as platform='Shopify' but never existed
// in Shopify (no shopifyOrderId). These are legacy Firebase / Poshakh website
// orders — label them as 'Other' so the dashboard stops inflating Shopify totals.

import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
for (const f of ['.env.local', '.env.vercel.tmp']) {
  if (!existsSync(f)) continue
  readFileSync(f, 'utf8').split('\n').forEach(l => {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '').replace(/\\n/g, '').trim()
  })
}
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const APPLY = process.env.APPLY === '1'

const { data, error } = await sb
  .from('production_orders')
  .select('id, orderNumber, platform, shopifyOrderId, source, createdAt')
  .eq('platform', 'Shopify')

if (error) { console.error(error); process.exit(1) }

const toFix = (data || []).filter(r => !r.shopifyOrderId && !(r.source || '').includes('Shopify'))

console.log(`Found ${toFix.length} rows with platform='Shopify' but no shopifyOrderId.`)
console.log('Sample:', toFix.slice(0, 5).map(r => ({ on: r.orderNumber, src: r.source, created: r.createdAt })))

if (!APPLY) {
  console.log(`\nDry run. Re-run with APPLY=1 to reclassify ${toFix.length} rows to platform='Other'.`)
  process.exit(0)
}

// Update in batches of 50
let updated = 0
for (let i = 0; i < toFix.length; i += 50) {
  const batch = toFix.slice(i, i + 50)
  const ids = batch.map(r => r.id)
  const { error: err } = await sb
    .from('production_orders')
    .update({ platform: 'Other' })
    .in('id', ids)
  if (err) { console.error('batch failed', err.message); continue }
  updated += batch.length
}
console.log(`\nReclassified ${updated} rows to platform='Other'.`)
