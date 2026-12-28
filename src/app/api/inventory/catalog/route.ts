import { NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } })

interface OrderItem {
  SellerSKU?: string
  sku?: string
  Title?: string
  title?: string
  name?: string
  QuantityOrdered?: number
  quantity?: number
}

interface CatalogEntry {
  platform: string
  sku: string
  title: string
  orderCount: number
  totalQty: number
  mappedOutfitId: string | null
  mappedOutfitName: string | null
  unmatchedOrderIds: string[]
}

function pickSku(it: OrderItem): string {
  return String(it.SellerSKU || it.sku || '').trim()
}
function pickTitle(it: OrderItem): string {
  return String(it.Title || it.title || it.name || '').trim()
}
function pickQty(it: OrderItem): number {
  const q = it.QuantityOrdered ?? it.quantity ?? 1
  const n = parseInt(String(q), 10)
  return Number.isFinite(n) && n > 0 ? n : 1
}

export async function GET() {
  // 1) Pull all orders (id, platform, outfitId, items). We filter/aggregate client-side.
  const { data: orders, error } = await supabaseAdmin
    .from('production_orders')
    .select('id, platform, outfitId, items')
    .limit(5000)

  if (error) {
    return NextResponse.json({ error: error.message }, { status: 500 })
  }

  // 2) Aggregate distinct (platform, sku|title) entries
  const map = new Map<string, CatalogEntry>()
  for (const o of orders || []) {
    const platform = String((o as { platform?: string }).platform || 'Other')
    const outfitId = (o as { outfitId?: string | null }).outfitId || null
    const items = ((o as { items?: OrderItem[] }).items || []) as OrderItem[]
    if (!Array.isArray(items)) continue
    for (const it of items) {
      const sku = pickSku(it)
      const title = pickTitle(it)
      if (!sku && !title) continue
      const key = `${platform}::${sku || `T:${title}`}`
      const existing = map.get(key)
      const qty = pickQty(it)
      if (existing) {
        existing.orderCount += 1
        existing.totalQty += qty
        if (!outfitId && existing.unmatchedOrderIds.length < 50) {
          existing.unmatchedOrderIds.push(String(o.id))
        }
      } else {
        map.set(key, {
          platform,
          sku,
          title,
          orderCount: 1,
          totalQty: qty,
          mappedOutfitId: null,
          mappedOutfitName: null,
          unmatchedOrderIds: outfitId ? [] : [String(o.id)],
        })
      }
    }
  }

  // 3) Pull inventory products (everything except raw fabric) for the dropdown.
  //    Include rows where type is NULL too (legacy entries).
  const { data: outfits, error: outErr } = await supabaseAdmin
    .from('fabrics')
    .select('id, name, sku, type')
    .or('type.neq.fabric,type.is.null')
    .order('name', { ascending: true })
    .limit(5000)

  if (outErr) {
    return NextResponse.json({ error: outErr.message }, { status: 500 })
  }

  // 4) Pull existing aliases and pre-fill mapped outfit per entry
  //    Using raw fetch because the shared supabase-js client sometimes returns
  //    an empty array for freshly-created tables when its schema cache is stale.
  let aliases: Array<{ platform?: string; sku?: string | null; title?: string | null; outfitId?: string }> = []
  try {
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/outfit_aliases?select=platform,sku,title,outfitId&limit=5000`,
      { headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` }, cache: 'no-store' },
    )
    if (r.ok) aliases = await r.json()
  } catch {
    // ignore
  }

  const outfitById = new Map<string, { id: string; name: string | null; sku: string | null }>()
  for (const o of outfits || []) outfitById.set(String(o.id), o as { id: string; name: string | null; sku: string | null })

  for (const a of aliases || []) {
    const platform = String((a as { platform?: string }).platform || '')
    const sku = String((a as { sku?: string }).sku || '').trim()
    const title = String((a as { title?: string }).title || '').trim()
    const outfitId = String((a as { outfitId?: string }).outfitId || '')
    const outfit = outfitById.get(outfitId) || null
    const keys = [] as string[]
    if (sku) keys.push(`${platform}::${sku}`)
    if (title) keys.push(`${platform}::T:${title}`)
    for (const k of keys) {
      const entry = map.get(k)
      if (entry) {
        entry.mappedOutfitId = outfitId
        entry.mappedOutfitName = outfit?.name || null
      }
    }
  }

  const entries = Array.from(map.values()).sort((a, b) => {
    // Unmapped first, then by order count desc
    if (!a.mappedOutfitId && b.mappedOutfitId) return -1
    if (a.mappedOutfitId && !b.mappedOutfitId) return 1
    return b.orderCount - a.orderCount
  })

  return NextResponse.json({
    entries,
    outfits: (outfits || []).map((o) => ({ id: o.id, name: o.name, sku: o.sku })),
    totalOrders: orders?.length || 0,
    totalEntries: entries.length,
    unmapped: entries.filter((e) => !e.mappedOutfitId).length,
  })
}
