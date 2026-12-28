import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const run = async () => {
  const { data } = await sb
    .from('production_orders')
    .select('orderNumber, sellingPrice, finalSellingPrice, orderTotal, discount, subtotal')
    .eq('orderNumber', 'PoshakhFC1319')
    .limit(1)
  console.log('Raw data for PoshakhFC1319:', data)

  // Count rows with discount > 0
  const { data: withDiscount, count } = await sb
    .from('production_orders')
    .select('orderNumber, finalSellingPrice, discount', { count: 'exact' })
    .eq('platform', 'Shopify')
    .gt('discount', 0)
    .limit(5)
  console.log('\nShopify rows with non-zero discount count:', count)
  console.table(withDiscount)
}
run()
