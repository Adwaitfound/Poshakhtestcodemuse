import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const run = async () => {
  // Look at many rows to find the pattern
  const { data } = await sb
    .from('production_orders')
    .select('orderNumber, sellingPrice, finalSellingPrice, orderTotal, discount, subtotal, createdAt, source')
    .eq('platform', 'Shopify')
    .order('createdAt', { ascending: false })
    .limit(30)
  console.table(data.map(r => ({
    order: r.orderNumber,
    source: (r.source || '').replace('Shopify ',''),
    subtotal: r.subtotal,
    orderTotal: r.orderTotal,
    sellingPrice: r.sellingPrice,
    finalSellingPrice: r.finalSellingPrice,
    discount: r.discount,
  })))
}
run()
