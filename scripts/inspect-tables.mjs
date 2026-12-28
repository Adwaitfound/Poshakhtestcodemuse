import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const run = async () => {
  for (const t of ['orders', 'production_orders']) {
    const { data, error, count } = await sb.from(t).select('*', { count: 'exact' }).limit(1)
    console.log('---', t, 'count=', count, 'err=', error?.message)
    if (data && data[0]) console.log('keys:', Object.keys(data[0]).sort().join(','))
  }
  console.log('\n=== production_orders Shopify samples ===')
  const { data: r1 } = await sb
    .from('production_orders')
    .select('id,orderNumber,outfitName,shopifyOrderId,platform,source,sellingPrice,stitchingCost,fabricCost')
    .eq('platform', 'Shopify')
    .limit(5)
  console.log(r1)

  console.log('\n=== orders Shopify samples ===')
  const { data: r2 } = await sb
    .from('orders')
    .select('id,order_number,outfit_name,platform,source,selling_price,stitching_cost_per_piece,fabric_cost_per_piece')
    .eq('platform', 'Shopify')
    .limit(5)
  console.log(r2)
}
run()
