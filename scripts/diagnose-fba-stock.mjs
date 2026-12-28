// Diagnoses what FBA stock existed by looking at AFN orders that were fulfilled
import { createClient } from '@supabase/supabase-js'

const supabase = createClient(
  'https://rhlwcjfryuivtlbrgnae.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

const { data: orders, error } = await supabase
  .from('production_orders')
  .select('id, orderNumber, items, fulfillmentChannel, stockDeductedAt, createdAt')
  .eq('fulfillmentChannel', 'AFN')
  .order('createdAt', { ascending: false })

if (error) { console.error(error); process.exit(1) }

console.log(`\n=== AFN Orders (${orders.length} total) ===\n`)

// Aggregate stock consumed by item+size from FBA
const consumed = {}
for (const o of orders) {
  const items = o.items || []
  for (const item of items) {
    const key = `${item.outfitName || item.name || item.sku}`
    const size = item.size || 'FREE'
    const qty = item.quantity || 1
    if (!consumed[key]) consumed[key] = {}
    consumed[key][size] = (consumed[key][size] || 0) + qty
  }
}

console.log('=== Stock consumed via AFN orders (minimum FBA stock that existed) ===\n')
for (const [name, sizes] of Object.entries(consumed)) {
  const total = Object.values(sizes).reduce((a,b)=>a+b,0)
  console.log(`${name}  (${total} pcs total)`)
  for (const [size, qty] of Object.entries(sizes)) {
    console.log(`    ${size}: ${qty}`)
  }
}

console.log('\n=== Current fba_inventory entries ===\n')
const { data: fba } = await supabase.from('fba_inventory').select('id, data, updated_at')
if (!fba || fba.length === 0) {
  console.log('EMPTY - this confirms the RLS bug wiped all inserts')
} else {
  for (const r of fba) console.log(JSON.stringify(r.data, null, 2))
}
