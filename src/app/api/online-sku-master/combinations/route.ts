import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canManageOperations } from '@/lib/team-access'
import { activeTeamSession } from '@/lib/team-auth'
import { shopifyGraphQL } from '@/lib/shopify'
import { SHOPIFY_SKU_FIELDS, type ShopifySkuVariant } from '@/lib/online-sku'
import { listingSize } from '@/lib/listing-combinations'

export const dynamic = 'force-dynamic'

async function access(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session || !canManageOperations(session)) return { response: NextResponse.json({ error: 'Manager access required' }, { status: session ? 403 : 401 }) }
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(), key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return { response: NextResponse.json({ error: 'Listing review service is not configured' }, { status: 503 }) }
  const admin = createClient(url, key, { auth: { persistSession: false } })
  const live = await activeTeamSession(admin, session)
  if (!live.session) return { response: NextResponse.json({ error: live.error }, { status: 401 }) }
  return { session: live.session, admin }
}

export async function GET(request: NextRequest) {
  const { admin, response } = await access(request)
  if (response) return response
  if (!admin) return NextResponse.json({ error: 'Listing review service unavailable' }, { status: 503 })
  try {
    const links: Record<string, unknown>[] = [], decisions: Record<string, unknown>[] = []
    for (const [table, rows] of [['online_listing_links', links], ['online_listing_decisions', decisions]] as const) {
      for (let offset = 0; ; offset += 500) {
        const { data, error } = await admin.from(table).select('*').order(table === 'online_listing_links' ? 'listing_id' : 'id').range(offset, offset + 499)
        if (error) throw new Error(['42P01', 'PGRST205'].includes(error.code) ? 'Install the Online listing combinations migration before reviewing groups.' : error.message)
        rows.push(...(data || []))
        if (!data || data.length < 500) break
      }
    }
    return NextResponse.json({ links, decisions }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Listing combinations read failed:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not load listing decisions' }, { status: 503 })
  }
}

export async function POST(request: NextRequest) {
  const { admin, session, response } = await access(request)
  if (response) return response
  if (!admin || !session) return NextResponse.json({ error: 'Listing review service unavailable' }, { status: 503 })
  if (request.headers.get('origin') && request.headers.get('origin') !== request.nextUrl.origin) return NextResponse.json({ error: 'Same-origin request required' }, { status: 403 })
  let body: { action?: string; decision?: string; listingIds?: string[]; productId?: string; revision?: string }
  try {
    body = await request.json()
    if (!['preview', 'apply'].includes(body.action || '') || !['combine', 'separate'].includes(body.decision || '')
      || !Array.isArray(body.listingIds) || body.listingIds.length < 1 || body.listingIds.length > 50
      || body.listingIds.some(id => typeof id !== 'string' || !/^gid:\/\/shopify\/Product\/\d+$/.test(id))
      || new Set(body.listingIds).size !== body.listingIds.length
      || (body.decision === 'combine' && (typeof body.productId !== 'string' || !body.productId.trim()))
      || (body.action === 'apply' && !/^[a-f0-9]{32}$/.test(body.revision || ''))) throw new Error('Select listings, a stock item and preview before applying.')
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid listing review' }, { status: 400 })
  }
  try {
    const result = await shopifyGraphQL<{ nodes: Array<{ id: string; title: string; variants: { nodes: ShopifySkuVariant[]; pageInfo: { hasNextPage: boolean } } } | null> }>(
      `query VerifyListingCombination($ids:[ID!]!){nodes(ids:$ids){... on Product{id title variants(first:100){nodes{${SHOPIFY_SKU_FIELDS}} pageInfo{hasNextPage}}}}}`, { ids: body.listingIds })
    if (result.nodes.length !== body.listingIds!.length || result.nodes.some(node => !node)) throw new Error('A selected Shopify listing no longer exists. Reload listings.')
    const listings = result.nodes.map(node => {
      if (!node || node.variants.pageInfo.hasNextPage) throw new Error('Listings with more than 100 variants need separate review; no mappings were changed.')
      const variants = node.variants.nodes.map(variant => ({ id: variant.id, sku: variant.sku || '', size: listingSize(variant) }))
      if (body.decision === 'combine' && variants.some(variant => !variant.size)) throw new Error(`Select a supported size for all Shopify variants in "${node.title}" before combining. No Shopify data was changed.`)
      return { id: node.id, title: node.title, variants }
    }).sort((a, b) => a.id.localeCompare(b.id))
    const { data, error } = await admin.rpc('review_online_listings', {
      p_request: { decision: body.decision, productId: body.productId || null, listings },
      p_actor: session.name, p_apply: body.action === 'apply', p_revision: body.revision || null,
    })
    if (error) {
      console.error('Listing combinations review rejected:', error.message)
      return NextResponse.json({ error: error.code === 'PGRST202' ? 'Install the Online listing combinations migration before combining.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
    }
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Listing verification failed:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not verify Shopify listings. Nothing was changed.' }, { status: 502 })
  }
}
