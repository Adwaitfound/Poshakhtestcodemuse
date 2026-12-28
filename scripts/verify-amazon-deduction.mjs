// Checks the last 10 Amazon orders to see whether stock was actually deducted.
// For each order it shows:
//  - order number, channel, stockDeductedAt
//  - each line item: sku, outfitId, _deductedAt, and current stockBreakdown from fabrics

import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'

for (const f of ['.env.local', '.env.vercel.tmp']) {
  if (!existsSync(f)) continue
  readFileSync(f, 'utf8').split('\n').forEach(l => {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '').replace(/\\n/g, '').trim()
  })
}

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
)

const { data: orders, error } = await sb
  .from('production_orders')
  .select('id, orderNumber, fulfillmentChannel, stockDeductedAt, items, updatedAt')
  .like('source', '%Amazon%')
  .order('updatedAt', { ascending: false })
  .limit(10)

if (error) { console.error(error); process.exit(1) }

if (!orders.length) { console.log('No Amazon orders found.'); process.exit(0) }

// Collect all outfit IDs referenced across all orders
const outfitIds = new Set()
for (const o of orders) {
  for (const li of (o.items || [])) {
    if (li.outfitId) outfitIds.add(li.outfitId)
  }
}

// Also try to lookup unmatched items by SKU
const skuSet = new Set()
for (const o of orders) {
  for (const li of (o.items || [])) {
    if (!li.outfitId && li.sku) skuSet.add(li.sku)
  }
}

// Fetch all referenced fabrics
const fabricMap = {}
if (outfitIds.size > 0) {
  const { data: fabrics } = await sb
    .from('fabrics')
    .select('id, name, sku, stockBreakdown, currentLength')
    .in('id', [...outfitIds])
  for (const f of (fabrics || [])) fabricMap[f.id] = f
}

// Fetch recent stock_history entries for those outfits
const histMap = {}
if (outfitIds.size > 0) {
  const { data: hist } = await sb
    .from('stock_history')
    .select('fabric_id, type, size, qty_change, new_total, order_number, source, created_at')
    .in('fabric_id', [...outfitIds])
    .order('created_at', { ascending: false })
    .limit(200)
  for (const h of (hist || [])) {
    if (!histMap[h.fabric_id]) histMap[h.fabric_id] = []
    histMap[h.fabric_id].push(h)
  }
}

const pad = (s, n) => String(s ?? '').padEnd(n)
const yn = v => v ? '✅' : '❌'

console.log('\n═══════════════════════════════════════════════════════════')
console.log('  Amazon Order Deduction Verification')
console.log('═══════════════════════════════════════════════════════════\n')

let unmatched = []

for (const o of orders) {
  const channel = String(o.fulfillmentChannel || '').toUpperCase()
  const deducted = !!o.stockDeductedAt
  console.log(`${yn(deducted)} ORDER ${o.orderNumber || o.id}  [${channel}]  stockDeductedAt: ${o.stockDeductedAt || 'NULL'}`)

  for (const li of (o.items || [])) {
    const outfit = li.outfitId ? fabricMap[li.outfitId] : null
    const itemDeducted = !!li._deductedAt
    const stockInfo = outfit
      ? `stock=${JSON.stringify(outfit.stockBreakdown)}`
      : '(no outfit match)'
    console.log(
      `   ${yn(itemDeducted)} ${pad(li.sku || li.outfitName, 28)} size=${pad(li.size,4)} qty=${li.qty}  outfitId=${li.outfitId || 'NULL'}  ${stockInfo}`
    )
    // Check stock_history
    if (outfit) {
      const relevant = (histMap[outfit.id] || []).filter(h => h.order_number === o.orderNumber)
      if (relevant.length) {
        for (const h of relevant) {
          console.log(`      📋 history: ${h.type}  size=${h.size}  Δ${h.qty_change}  total→${h.new_total}  ${h.created_at}`)
        }
      } else {
        console.log(`      ⚠️  No stock_history entries for this order+outfit yet`)
      }
    }
    if (!li.outfitId) {
      unmatched.push({ orderNumber: o.orderNumber, sku: li.sku, name: li.outfitName, size: li.size })
    }
  }
  console.log()
}

if (unmatched.length) {
  console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
  console.log(`UNMATCHED LINE ITEMS (no outfitId — stock never deducted):`)
  for (const u of unmatched) {
    console.log(`  order ${u.orderNumber}  sku=${u.sku || '–'}  name="${u.name || ''}"  size=${u.size}`)
  }
  console.log()
  console.log('Fix: add an alias in /api/inventory/alias for the missing SKUs, or')
  console.log('     ensure the outfit name in Shopify/Amazon matches the fabric name exactly.')
}

// Show stock_history counts per fabric
console.log('━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━━')
console.log('Stock history totals for referenced outfits:')
for (const id of outfitIds) {
  const f = fabricMap[id]
  const count = (histMap[id] || []).length
  console.log(`  ${f?.name || id}: ${count} history entries (showing newest ${Math.min(count, 200)})`)
}
