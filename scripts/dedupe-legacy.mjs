// Delete legacy duplicate rows where an API-synced row exists with the same
// numeric tail + same customer + price within 5%. Prints a dry-run summary
// first; set APPLY=1 to actually delete.

import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const APPLY = process.env.APPLY === '1'

function tail(num) {
  if (!num) return null
  const s = String(num).replace(/^#/, '').trim()
  const m = s.match(/(\d{3,6})$/)
  return m ? m[1] : null
}
const priceOf = r => parseFloat(String(r.finalSellingPrice || r.sellingPrice || r.orderTotal || 0))
const close = (a, b) => {
  if (!a || !b) return false
  const diff = Math.abs(a - b) / Math.max(a, b)
  return diff < 0.05
}

const { data, error } = await sb
  .from('production_orders')
  .select('id, orderNumber, source, platform, sellingPrice, finalSellingPrice, orderTotal, customerName, shopifyOrderId, createdAt')
if (error) { console.error(error); process.exit(1) }

const byTail = new Map()
for (const r of data) {
  const t = tail(r.orderNumber)
  if (!t) continue
  if (!byTail.has(t)) byTail.set(t, [])
  byTail.get(t).push(r)
}

const toDelete = []
for (const [t, rows] of byTail) {
  if (rows.length < 2) continue
  const synced = rows.filter(r => r.source === 'Shopify API Sync' || r.shopifyOrderId)
  const legacy = rows.filter(r => !(r.source === 'Shopify API Sync' || r.shopifyOrderId))
  if (!synced.length || !legacy.length) continue
  // Keep synced; delete legacy that match customer + price
  const keeper = synced[0]
  for (const l of legacy) {
    const sameCustomer = (l.customerName || '').trim().toLowerCase() === (keeper.customerName || '').trim().toLowerCase()
    const priceMatch = close(priceOf(l), priceOf(keeper))
    if (sameCustomer && priceMatch) {
      toDelete.push({ tail: t, legacy: l, keeper })
    } else {
      console.log(`SKIP tail=${t} legacy id=${l.id} (${l.orderNumber}) customer="${l.customerName}" price=${priceOf(l)}  vs keeper customer="${keeper.customerName}" price=${priceOf(keeper)}`)
    }
  }
}

console.log(`\nWill delete ${toDelete.length} legacy duplicate rows:`)
for (const d of toDelete) {
  console.log(`  delete ${d.legacy.id} (${d.legacy.orderNumber}) — keeping ${d.keeper.id} (${d.keeper.orderNumber})`)
}

if (!APPLY) {
  console.log('\nDry run. Re-run with APPLY=1 to delete.')
  process.exit(0)
}

for (const d of toDelete) {
  const { error } = await sb.from('production_orders').delete().eq('id', d.legacy.id)
  if (error) console.error('FAIL', d.legacy.id, error.message)
}
console.log(`\nDeleted ${toDelete.length} rows.`)
