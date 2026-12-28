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
    .select('orderNumber, source, fabricCost, stitchingCost, productionCostPerPiece, fabricCostPerPiece, stitchingCostPerPiece, acquisitionCost, deliveryCost, sellingPrice, discount, quantity')
    .eq('platform', 'Shopify')
    .not('shopifyOrderId', 'is', null)
    .neq('source', 'Shopify API Sync')
    .limit(8)
  console.log('Rows NOT created by sync (pre-existing manual):')
  console.table(data)

  const { data: d2 } = await sb
    .from('production_orders')
    .select('orderNumber, source, fabricCost, stitchingCost, productionCostPerPiece')
    .eq('source', 'Shopify API Sync')
    .limit(5)
  console.log('Rows created by API sync:')
  console.table(d2)
}
run()
