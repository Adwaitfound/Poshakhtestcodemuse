// Find duplicate orders: pairs where one is Shopify-synced (#1234) and another
// is a legacy manual row (#PoshakhFC1234 / PoshakhFC-1234 / FC-1234) with the
// same numeric tail.

import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

function tail(num) {
  if (!num) return null
  const s = String(num).replace(/^#/, '').trim()
  const m = s.match(/(\d{3,6})$/)
  return m ? m[1] : null
}

const { data, error } = await sb
  .from('production_orders')
  .select('id, orderNumber, source, platform, createdAt, orderDate, sellingPrice, finalSellingPrice, orderTotal, customerName, outfitName, shopifyOrderId')
  .order('createdAt', { ascending: true })

if (error) { console.error(error); process.exit(1) }

const byTail = new Map()
for (const r of data) {
  const t = tail(r.orderNumber)
  if (!t) continue
  if (!byTail.has(t)) byTail.set(t, [])
  byTail.get(t).push(r)
}

const dupes = []
for (const [t, rows] of byTail) {
  if (rows.length < 2) continue
  // Only interested when at least one is API-synced and at least one is legacy
  const apiSynced = rows.filter(r => r.source === 'Shopify API Sync' || r.shopifyOrderId)
  const legacy = rows.filter(r => !(r.source === 'Shopify API Sync' || r.shopifyOrderId))
  if (apiSynced.length && legacy.length) dupes.push({ tail: t, rows })
}

console.log(`Found ${dupes.length} duplicate groups (API-synced + legacy pair).`)
for (const d of dupes.slice(0, 10)) {
  console.log(`\n-- tail ${d.tail} --`)
  for (const r of d.rows) {
    console.log(`  ${r.orderNumber.padEnd(20)} src=${(r.source||'').padEnd(20)} plat=${(r.platform||'').padEnd(10)} price=${r.finalSellingPrice || r.sellingPrice || r.orderTotal} outfit="${(r.outfitName||'').slice(0,40)}" customer="${(r.customerName||'').slice(0,25)}" shopifyId=${r.shopifyOrderId || '-'}  id=${r.id}`)
  }
}

if (dupes.length > 10) console.log(`\n… and ${dupes.length - 10} more.`)
console.log(`\nTotal legacy rows that would be deleted: ${dupes.reduce((n,d)=>n+d.rows.filter(r=>!(r.source==='Shopify API Sync'||r.shopifyOrderId)).length,0)}`)
