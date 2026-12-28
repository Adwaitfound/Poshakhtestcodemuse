import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const run = async () => {
  // Distinct platform values + counts
  const { data: all } = await sb
    .from('production_orders')
    .select('platform, status, orderNumber, outfitName, sellingPrice, finalSellingPrice, orderTotal, discount, fabricCost, stitchingCost, acquisitionCost, deliveryCost, productionCostPerPiece, quantity, codCharge, otherExpenses, shippingCost')
    .limit(10000)

  // Platform tally ignoring Imported/Cancelled (same as widget filter)
  const active = all.filter(o => o.status !== 'Imported' && o.status !== 'Cancelled')
  const counts = {}
  for (const o of active) {
    const p = (o.platform || '').trim() || '(null)'
    counts[p] = (counts[p] || 0) + 1
  }
  console.log('platform counts on active orders:')
  console.table(counts)

  // Inspect Shopify revenue/cost vs the widget math
  const shopify = active.filter(o => (o.platform || '').toLowerCase() === 'shopify')
  let rev = 0, cost = 0
  let sampleBroken = []
  for (const o of shopify) {
    const qty = parseInt(o.quantity) || 1
    const r = parseFloat(o.finalSellingPrice || o.orderTotal || o.sellingPrice || 0) - parseFloat(o.discount || 0)
    const c = parseFloat(o.fabricCost || 0) +
              parseFloat(o.stitchingCost || 0) +
              parseFloat(o.shippingCost || 0) +
              parseFloat(o.deliveryCost || 0) +
              parseFloat(o.acquisitionCost || 0) +
              parseFloat(o.codCharge || 0) +
              parseFloat(o.otherExpenses || 0) +
              parseFloat(o.productionCostPerPiece || 0) * qty
    rev += r; cost += c
    if (c > r * 1.5 && sampleBroken.length < 5) sampleBroken.push({ orderNumber: o.orderNumber, outfit: o.outfitName, revenue: r, cost: c, qty, fabric: o.fabricCost, stitch: o.stitchingCost, prodPP: o.productionCostPerPiece })
  }
  console.log('\nShopify aggregate:', { count: shopify.length, revenue: Math.round(rev), cost: Math.round(cost), profit: Math.round(rev - cost), margin: ((rev - cost) / rev * 100).toFixed(1) + '%' })
  console.log('\nSample orders where cost > revenue (likely double-counting):')
  console.table(sampleBroken)

  // What's in "Other"? (non-standard platform names)
  const other = active.filter(o => {
    const p = (o.platform || '').toLowerCase()
    return p !== 'shopify' && p !== 'shopdeck' && p !== 'shopodeck' && p !== 'myntra' && p !== 'amazon'
  })
  const otherByPlatform = {}
  for (const o of other) {
    const p = (o.platform || '(null)')
    otherByPlatform[p] = (otherByPlatform[p] || 0) + 1
  }
  console.log('\nWhat rolls up into "Other":')
  console.table(otherByPlatform)
  console.log('\nSample Other orders:')
  console.table(other.slice(0, 5).map(o => ({ orderNumber: o.orderNumber, platform: o.platform, outfit: o.outfitName })))
}
run()
