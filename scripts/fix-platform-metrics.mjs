// One-time fix for previously-synced Shopify rows:
//   1. Null out fabricCost/stitchingCost where they equal our defaults (200/250) AND
//      productionCostPerPiece is set (600). This stops the triple-counting in
//      PlatformAnalytics.
//   2. Restore sellingPrice / finalSellingPrice from orderTotal where they got
//      corrupted to sub-1 fractions (e.g. 0.1262 instead of 1262.6).
//   3. Zero out discount on Shopify-synced rows (currentTotalPrice is already
//      post-discount, so the dashboard was subtracting it twice).
//   4. Assign platform='Shopify' to legacy rows whose orderNumber matches the
//      PoshakhFC pattern but have platform=null, so they stop counting as "Other".

import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

async function main() {
  // --- 1 & 3: fix API-synced rows -----------------------------------------
  const { data: synced } = await sb
    .from('production_orders')
    .select('id, orderNumber, fabricCost, stitchingCost, fabricCostPerPiece, stitchingCostPerPiece, productionCostPerPiece, sellingPrice, finalSellingPrice, orderTotal, subtotal, discount')
    .eq('source', 'Shopify API Sync')

  let costFixed = 0, priceFixed = 0, discountZeroed = 0
  for (const r of synced) {
    const patch = {}

    // 1. Strip default fabricCost/stitchingCost if productionCostPerPiece is set.
    //    Only clear the value if it literally equals our default — never touch user edits.
    if (r.productionCostPerPiece && Number(r.productionCostPerPiece) > 0) {
      if (Number(r.fabricCost) === 200) patch.fabricCost = null
      if (Number(r.stitchingCost) === 250) patch.stitchingCost = null
      if (Number(r.fabricCostPerPiece) === 200) patch.fabricCostPerPiece = null
      if (Number(r.stitchingCostPerPiece) === 250) patch.stitchingCostPerPiece = null
    }

    // 2. Revive corrupted sellingPrice/finalSellingPrice (< 1 is bogus for our scale)
    const goodTotal = Number(r.orderTotal) || Number(r.subtotal) || 0
    if (goodTotal > 0 && Number(r.sellingPrice) < 1 && Number(r.sellingPrice) !== 0) {
      patch.sellingPrice = goodTotal
    }
    if (goodTotal > 0 && Number(r.finalSellingPrice) < 1 && Number(r.finalSellingPrice) !== 0) {
      patch.finalSellingPrice = goodTotal
    }

    // 3. Zero out discount (widget already implicitly includes it via post-discount total)
    if (r.discount && Number(r.discount) > 0) patch.discount = 0

    if (Object.keys(patch).length === 0) continue

    const { error } = await sb.from('production_orders').update(patch).eq('id', r.id)
    if (error) { console.error('patch failed', r.id, error.message); continue }

    if ('fabricCost' in patch || 'stitchingCost' in patch) costFixed++
    if ('sellingPrice' in patch || 'finalSellingPrice' in patch) priceFixed++
    if ('discount' in patch) discountZeroed++
  }
  console.log(`Synced rows: costFixed=${costFixed}, priceFixed=${priceFixed}, discountZeroed=${discountZeroed}`)

  // --- 4: classify null-platform PoshakhFC rows ---------------------------
  const { data: nulls } = await sb
    .from('production_orders')
    .select('id, orderNumber, status')
    .is('platform', null)
    .neq('status', 'Imported')

  let reclassified = 0
  const pattern = /^#?(PoshakhFC|FC-?)?\d{3,5}\b/i
  for (const r of nulls) {
    if (!r.orderNumber) continue
    if (!pattern.test(r.orderNumber.trim())) continue
    const { error } = await sb.from('production_orders').update({ platform: 'Shopify' }).eq('id', r.id)
    if (error) { console.error('platform patch failed', r.id, error.message); continue }
    reclassified++
  }
  console.log(`Reclassified ${reclassified} null-platform rows to Shopify`)
}

main()
