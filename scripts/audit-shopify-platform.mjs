import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
for (const f of ['.env.local', '.env.vercel.tmp']) {
  if (!existsSync(f)) continue
  readFileSync(f, 'utf8').split('\n').forEach(l => {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '').replace(/\\n/g, '').trim()
  })
}
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)
const { data } = await sb.from('production_orders').select('source, shopifyOrderId, platform, orderNumber, createdAt').eq('platform', 'Shopify')
const bucket = {}
const samplesNoId = []
for (const r of data) {
  const k = r.shopifyOrderId ? 'hasShopifyId' : 'noShopifyId_src=' + (r.source || 'null')
  bucket[k] = (bucket[k] || 0) + 1
  if (!r.shopifyOrderId && samplesNoId.length < 8) samplesNoId.push(r)
}
console.log(bucket)
console.log('\nSample rows WITHOUT shopifyOrderId (these may be mis-classified):')
for (const r of samplesNoId) console.log(' ', r.orderNumber, 'src=', r.source, 'created=', r.createdAt)
