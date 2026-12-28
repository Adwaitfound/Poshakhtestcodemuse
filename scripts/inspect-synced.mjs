import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const run = async () => {
  // Look at rows just inserted by API sync
  const { data } = await sb
    .from('production_orders')
    .select('id,orderNumber,outfitName,shopifyOrderId,platform,source,sellingPrice,stitchingCost,fabricCost,productionCostPerPiece,profitPerPiece,quantity,status')
    .eq('source', 'Shopify API Sync')
    .limit(10)
  console.log('API-sync rows:', data)

  // Sample of existing rows that should be matched
  const { data: existing, count } = await sb
    .from('production_orders')
    .select('orderNumber,shopifyOrderId', { count: 'exact' })
    .eq('platform', 'Shopify')
    .is('shopifyOrderId', null)
    .limit(20)
  console.log('\nShopify rows w/o shopifyOrderId count=', count)
  console.log('orderNumber samples:', existing?.map(r => r.orderNumber))

  // Any rows with shopifyOrderId populated?
  const { data: withId, count: cnt2 } = await sb
    .from('production_orders')
    .select('orderNumber,shopifyOrderId', { count: 'exact' })
    .not('shopifyOrderId', 'is', null)
    .limit(5)
  console.log('\nShopify rows WITH shopifyOrderId count=', cnt2, 'samples:', withId)
}
run()
