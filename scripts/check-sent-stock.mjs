import { createClient } from '@supabase/supabase-js'

const sb = createClient(
  'https://rhlwcjfryuivtlbrgnae.supabase.co',
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

const [fc, fab, fba] = await Promise.all([
  sb.from('fc_fabrics').select('id, data, updated_at').order('updated_at', { ascending: false }),
  sb.from('fabrics').select('id, name, sku, stockBreakdown, type').neq('type', 'fabric').order('name'),
  sb.from('fba_inventory').select('id, data, updated_at')
])

console.log('\n=== fc_fabrics (Franchise Centre stock) ===')
if (!fc.data || fc.data.length === 0) {
  console.log('EMPTY')
} else {
  for (const r of fc.data) {
    console.log(JSON.stringify(r.data))
  }
}

console.log('\n=== fba_inventory (Amazon FBA stock) ===')
if (!fba.data || fba.data.length === 0) {
  console.log('EMPTY')
} else {
  for (const r of fba.data) {
    console.log(JSON.stringify(r.data))
  }
}

console.log('\n=== Current outfit/saree/jewellery stock in main inventory ===')
for (const r of (fab.data || [])) {
  const bd = r.stockBreakdown || {}
  const keys = Object.keys(bd)
  if (keys.length > 0) {
    const total = Object.values(bd).reduce((a, b) => a + (parseInt(String(b)) || 0), 0)
    console.log(`${r.name} | ${r.sku || 'no-sku'} | stock: ${JSON.stringify(bd)} | total: ${total}`)
  }
}
