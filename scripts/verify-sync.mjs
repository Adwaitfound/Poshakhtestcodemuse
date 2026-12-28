import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const run = async () => {
  const { count: total } = await sb.from('production_orders').select('*', { count: 'exact', head: true }).eq('platform', 'Shopify')
  const { count: withShopId } = await sb.from('production_orders').select('*', { count: 'exact', head: true }).eq('platform', 'Shopify').not('shopifyOrderId', 'is', null)
  const { count: hashBug } = await sb.from('production_orders').select('*', { count: 'exact', head: true }).like('orderNumber', '#%')
  const { count: nullOutfit } = await sb.from('production_orders').select('*', { count: 'exact', head: true }).eq('platform', 'Shopify').is('outfitName', null)
  const { count: nullCost } = await sb.from('production_orders').select('*', { count: 'exact', head: true }).eq('platform', 'Shopify').is('stitchingCost', null)
  console.log({ totalShopify: total, withShopifyOrderId: withShopId, stillHashPrefixed: hashBug, nullOutfit, nullStitchingCost: nullCost })

  const { data } = await sb.from('production_orders').select('id,orderNumber,shopifyOrderId,outfitName,stitchingCost,fabricCost,productionCostPerPiece,sellingPrice,source').eq('platform', 'Shopify').not('shopifyOrderId', 'is', null).limit(5)
  console.log('\nSample backfilled rows:', data)
}
run()
