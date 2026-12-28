import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const SHIPPED = 'Order Shipped (Completed)'
const CANCELLED = 'Cancelled'
const TERMINAL = [SHIPPED, 'Delivered', 'In Transit', CANCELLED]

const run = async () => {
  const { data: rows, error } = await sb
    .from('production_orders')
    .select('id, status, fulfillmentStatus, paid, paymentMethod')
    .eq('platform', 'Shopify')
    .not('shopifyOrderId', 'is', null)
  if (error) { console.error(error); process.exit(1) }

  let shipped = 0, cancelled = 0, unchanged = 0
  for (const r of rows) {
    const ff = (r.fulfillmentStatus || '').toUpperCase()
    const fin = (r.paymentMethod || '').toUpperCase()
    let target = null
    if (fin === 'REFUNDED' || fin === 'VOIDED') target = CANCELLED
    else if (ff === 'FULFILLED') target = SHIPPED

    if (!target) { unchanged++; continue }

    const cur = (r.status || '').trim()
    // Don't downgrade terminal Delivered/In Transit
    if (cur === 'Delivered' || cur === 'In Transit') { unchanged++; continue }
    if (cur === target) { unchanged++; continue }

    const { error: upErr } = await sb.from('production_orders').update({ status: target }).eq('id', r.id)
    if (upErr) { console.error('update fail', r.id, upErr.message); continue }
    if (target === SHIPPED) shipped++
    else cancelled++
  }
  console.log({ processed: rows.length, markedShipped: shipped, markedCancelled: cancelled, unchanged })
}
run()
