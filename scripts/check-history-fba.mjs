import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'

readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g,'').trim()
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

console.log('\n=== stock_history (last 10) ===')
const { data: hist, error: he } = await sb.from('stock_history').select('*').order('created_at', { ascending: false }).limit(10)
if (he) console.error('stock_history error:', he.message)
else console.log(hist?.length ? hist : 'EMPTY — no rows yet')

console.log('\n=== fba_inventory (all rows) ===')
const { data: fba, error: fe } = await sb.from('fba_inventory').select('id, data, updated_at').order('updated_at', { ascending: false })
if (fe) console.error('fba_inventory error:', fe.message)
else console.log(fba?.length ? fba.map(r => ({ id: r.id, name: r.data?.name, sku: r.data?.sku, qty: r.data?.quantity, bd: r.data?.stockBreakdown, updated: r.updated_at })) : 'EMPTY — no rows')
