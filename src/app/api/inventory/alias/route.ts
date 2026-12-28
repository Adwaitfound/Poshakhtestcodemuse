import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { deductStockOnce } from '@/lib/match-inventory'
import { sizeFromSku, sizeFromTitle } from '@/lib/match-inventory'
import { onlineProductIsMapped, resolveOnlineSku } from '@/lib/online-sku-store'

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

interface OrderRow {
  id: string
  platform?: string | null
  outfitId?: string | null
  outfitName?: string | null
  stockDeductedAt?: string | null
  items?: OrderItem[] | null
  size?: string | null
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

/**
 * POST /api/inventory/alias
 * Body: { platform: string, sku?: string, title?: string, outfitId: string, backfill?: boolean, deductStock?: boolean }
 *
 * Upserts an alias, then (if backfill) scans production_orders where outfitId IS NULL
 * and the items[] contain the same SKU/title, setting outfitId + outfitName on each match.
 * If deductStock=true, also runs deductStockOnce for each newly-matched order.
 */
export async function POST(req: NextRequest) {
  let body: {
    platform?: string
    sku?: string
    title?: string
    outfitId?: string
    backfill?: boolean
    deductStock?: boolean
  }
  try {
    body = await req.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 })
  }

  const platform = String(body.platform || '').trim()
  const sku = String(body.sku || '').trim()
  const title = String(body.title || '').trim()
  const outfitId = String(body.outfitId || '').trim()
  const backfill = body.backfill !== false // default true
  const deductStock = body.deductStock === true

  if (!platform || !outfitId || (!sku && !title)) {
    return NextResponse.json(
      { error: 'platform + outfitId + (sku or title) are required' },
      { status: 400 },
    )
  }

  // Validate outfit exists — any inventory row that isn't raw fabric is accepted.
  const { data: outfit, error: outErr } = await supabaseAdmin
    .from('fabrics')
    .select('id, name, sku, stockBreakdown, type')
    .eq('id', outfitId)
    .limit(1)
    .maybeSingle()

  if (outErr || !outfit) {
    return NextResponse.json({ error: 'Outfit not found' }, { status: 404 })
  }
  if (outfit.type === 'fabric') {
    return NextResponse.json({ error: 'Cannot map to a raw fabric row' }, { status: 400 })
  }
  try {
    if (await onlineProductIsMapped(supabaseAdmin, outfitId) || await resolveOnlineSku(supabaseAdmin, sku, platform)) {
      return NextResponse.json({ error: 'This product or SKU is standardised. Manage its Shopify and FBA mappings in SKU Master; legacy alias backfills are disabled.' }, { status: 409 })
    }
  } catch (error) {
    console.error('Could not verify SKU ownership for legacy alias:', error)
    return NextResponse.json({ error: 'Could not verify SKU ownership. No alias or order was changed.' }, { status: 503 })
  }

  // Upsert alias via raw PostgREST (supabase-js has a stale schema cache for this new table).
  const aliasHeaders = {
    apikey: SERVICE_KEY,
    Authorization: `Bearer ${SERVICE_KEY}`,
    'Content-Type': 'application/json',
  }
  // When a SKU is provided, treat it as the authoritative identifier and do NOT
  // store the title. This avoids (platform, title) collisions across size variants
  // that share the same display title (e.g. "Halter Neck Kurti" in S / M / L).
  // Title-only aliases are reserved for rows that have no SKU at all.
  const effectiveSku = sku || null
  const effectiveTitle = sku ? null : title || null

  // Look up any existing row keyed by the same identifier we're about to write.
  const orParts: string[] = []
  if (effectiveSku) orParts.push(`sku.eq.${encodeURIComponent(effectiveSku)}`)
  if (effectiveTitle) orParts.push(`title.eq.${encodeURIComponent(effectiveTitle)}`)
  const existingQs = new URLSearchParams({
    select: 'id,sku,title',
    platform: `eq.${platform}`,
  })
  if (orParts.length) existingQs.set('or', `(${orParts.join(',')})`)
  let existing: Array<{ id: string; sku: string | null; title: string | null }> = []
  try {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/outfit_aliases?${existingQs.toString()}`, {
      headers: aliasHeaders,
      cache: 'no-store',
    })
    if (r.ok) existing = await r.json()
  } catch {
    // ignore — treated as not existing
  }

  const row = {
    platform,
    sku: effectiveSku,
    title: effectiveTitle,
    outfitId,
    updatedAt: new Date().toISOString(),
  }

  if (existing.length) {
    // Update the first match; if there are multiple colliding rows (e.g. one by sku,
    // another by title), delete the extras so the new row is the single source of truth.
    const primary = existing[0]
    const extras = existing.slice(1)
    const r = await fetch(
      `${SUPABASE_URL}/rest/v1/outfit_aliases?id=eq.${encodeURIComponent(primary.id)}`,
      { method: 'PATCH', headers: aliasHeaders, body: JSON.stringify(row) },
    )
    if (!r.ok) {
      const msg = await r.text()
      return NextResponse.json({ error: `alias update failed: ${msg}` }, { status: 500 })
    }
    for (const ex of extras) {
      await fetch(
        `${SUPABASE_URL}/rest/v1/outfit_aliases?id=eq.${encodeURIComponent(ex.id)}`,
        { method: 'DELETE', headers: aliasHeaders },
      )
    }
  } else {
    const r = await fetch(`${SUPABASE_URL}/rest/v1/outfit_aliases`, {
      method: 'POST',
      headers: aliasHeaders,
      body: JSON.stringify(row),
    })
    if (!r.ok) {
      const msg = await r.text()
      return NextResponse.json({ error: `alias insert failed: ${msg}` }, { status: 500 })
    }
  }

  let matched = 0
  let deducted = 0

  if (backfill) {
    const { data: orders, error: ordErr } = await supabaseAdmin
      .from('production_orders')
      .select('id, platform, outfitId, stockDeductedAt, items, size')
      .eq('platform', platform)
      .limit(5000)

    if (ordErr) return NextResponse.json({ error: ordErr.message }, { status: 500 })

    for (const o of (orders || []) as OrderRow[]) {
      const items = Array.isArray(o.items) ? o.items : []
      let qty = 0
      let derivedSize: string | null = null
      const matches = items.some((it) => {
        const s = pickSku(it)
        const t = pickTitle(it)
        const hit = (sku && s && s === sku) || (title && t && t === title)
        if (hit) {
          qty += pickQty(it)
          derivedSize = derivedSize || sizeFromSku(s) || sizeFromTitle(t)
        }
        return hit
      })
      if (!matches) continue

      const update: Record<string, unknown> = { outfitId, outfitName: outfit.name }
      if (!o.size && derivedSize) update.size = derivedSize
      // If we're deducting and this order was previously "deducted" without a real
      // decrement (e.g. size was null → defaulted to FREE which had 0 stock),
      // clear the flag so deductStockOnce can run again with the proper size.
      let effectiveAlreadyDeductedAt = o.stockDeductedAt
      if (deductStock && !o.size && derivedSize && o.stockDeductedAt) {
        update.stockDeductedAt = null
        effectiveAlreadyDeductedAt = null
      }
      const { error: upOrdErr } = await supabaseAdmin
        .from('production_orders')
        .update(update)
        .eq('id', o.id)
      if (upOrdErr) continue
      matched += 1

      if (deductStock && !effectiveAlreadyDeductedAt && qty > 0) {
        const didDeduct = await deductStockOnce(supabaseAdmin, {
          orderId: o.id,
          alreadyDeductedAt: effectiveAlreadyDeductedAt,
          outfit: {
            id: outfit.id,
            name: outfit.name,
            sku: outfit.sku,
            stockBreakdown: outfit.stockBreakdown,
          },
          size: derivedSize || o.size,
          qty,
        })
        if (didDeduct) deducted += 1
      }
    }
  }

  return NextResponse.json({
    ok: true,
    alias: { platform, sku: sku || null, title: title || null, outfitId, outfitName: outfit.name },
    matched,
    deducted,
  })
}

/**
 * DELETE /api/inventory/alias?platform=...&sku=...&title=...
 * Removes the alias. Does NOT unlink already-backfilled orders.
 */
export async function DELETE(req: NextRequest) {
  const url = new URL(req.url)
  const platform = String(url.searchParams.get('platform') || '').trim()
  const sku = String(url.searchParams.get('sku') || '').trim()
  const title = String(url.searchParams.get('title') || '').trim()

  if (!platform || (!sku && !title)) {
    return NextResponse.json({ error: 'platform + (sku or title) required' }, { status: 400 })
  }

  const qs = new URLSearchParams({ platform: `eq.${platform}` })
  if (sku) qs.set('sku', `eq.${sku}`)
  else qs.set('title', `eq.${title}`)
  const r = await fetch(`${SUPABASE_URL}/rest/v1/outfit_aliases?${qs.toString()}`, {
    method: 'DELETE',
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
  })
  if (!r.ok) {
    const msg = await r.text()
    return NextResponse.json({ error: msg }, { status: 500 })
  }
  return NextResponse.json({ ok: true })
}
