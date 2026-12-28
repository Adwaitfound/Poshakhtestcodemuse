// Cleanup previously-synced Shopify rows:
//   - strip leading '#' from orderNumber
//   - merge into the existing manual row (same orderNumber w/o '#') if one exists:
//       * copy shopifyOrderId, source, fulfillmentStatus, totals, items onto the manual row
//       * delete the #-prefixed duplicate
//   - apply default cost fields on rows that truly stay (no existing manual match)

import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'
readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m) process.env[m[1]] = m[2].replace(/^"|"$/g, '')
})

const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const DEFAULT_FABRIC_COST = 200
const DEFAULT_STITCHING_COST = 250
const DEFAULT_PRODUCTION_COST = 600

async function main() {
  // All rows inserted by the API sync
  const { data: synced, error } = await sb
    .from('production_orders')
    .select('*')
    .eq('source', 'Shopify API Sync')
  if (error) { console.error(error); process.exit(1) }
  console.log(`Found ${synced.length} API-sync rows`)

  let merged = 0
  let cleanedOnly = 0
  let deleted = 0

  for (const s of synced) {
    const normalized = (s.orderNumber || '').replace(/^#/, '').trim()
    if (!normalized) continue

    // Search for an existing manual row with the same normalized orderNumber
    const { data: matches } = await sb
      .from('production_orders')
      .select('id, orderNumber, shopifyOrderId, fabricCost, stitchingCost, productionCostPerPiece, profitPerPiece, outfitName, customerName, customerPhone, sellingPrice, source')
      .or(`orderNumber.eq.${normalized},orderNumber.eq.#${normalized}`)
      .neq('id', s.id)

    const manualMatch = (matches || []).find(m => m.source !== 'Shopify API Sync')

    if (manualMatch) {
      // Backfill the manual row with Shopify metadata, then delete the duplicate
      const patch = {
        shopifyOrderId: s.shopifyOrderId,
        source: manualMatch.source || 'Shopify API Sync',
        fulfillmentStatus: s.fulfillmentStatus,
        paid: s.paid,
        items: s.items,
        orderTotal: manualMatch.sellingPrice ?? s.orderTotal,
        updatedAt: s.updatedAt,
        importedAt: s.importedAt,
        ...(manualMatch.outfitName ? {} : { outfitName: s.outfitName }),
        ...(manualMatch.customerName ? {} : { customerName: s.customerName }),
        ...(manualMatch.customerPhone ? {} : { customerPhone: s.customerPhone }),
      }
      const { error: upErr } = await sb.from('production_orders').update(patch).eq('id', manualMatch.id)
      if (upErr) { console.error('merge update failed', s.id, upErr.message); continue }
      const { error: delErr } = await sb.from('production_orders').delete().eq('id', s.id)
      if (delErr) { console.error('delete duplicate failed', s.id, delErr.message); continue }
      merged++
      deleted++
      console.log(`merged #${normalized}: kept manual ${manualMatch.id}, deleted ${s.id}`)
    } else {
      // Keep this row but strip the '#' and fill defaults where missing
      const qty = s.quantity || 1
      const sellingPrice = s.sellingPrice || s.orderTotal || 0
      const patch = {
        orderNumber: normalized,
        ...(s.fabricCost == null ? { fabricCost: DEFAULT_FABRIC_COST } : {}),
        ...(s.stitchingCost == null ? { stitchingCost: DEFAULT_STITCHING_COST } : {}),
        ...(s.fabricCostPerPiece == null ? { fabricCostPerPiece: DEFAULT_FABRIC_COST } : {}),
        ...(s.stitchingCostPerPiece == null ? { stitchingCostPerPiece: DEFAULT_STITCHING_COST } : {}),
        ...(s.productionCostPerPiece == null ? { productionCostPerPiece: DEFAULT_PRODUCTION_COST } : {}),
        ...(s.profitPerPiece == null ? { profitPerPiece: sellingPrice && qty ? (sellingPrice / qty) - DEFAULT_PRODUCTION_COST : 0 } : {}),
      }
      if (Object.keys(patch).length === 0) continue
      const { error: upErr } = await sb.from('production_orders').update(patch).eq('id', s.id)
      if (upErr) { console.error('cleanup update failed', s.id, upErr.message); continue }
      cleanedOnly++
      console.log(`cleaned ${s.id}: orderNumber=${normalized}`)
    }
  }

  console.log(`\nDone. merged=${merged} deleted=${deleted} cleanedOnly=${cleanedOnly}`)
}

main()
