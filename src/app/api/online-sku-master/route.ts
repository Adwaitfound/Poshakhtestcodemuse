import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canManageOperations } from '@/lib/team-access'
import { activeTeamSession } from '@/lib/team-auth'
import { shopifyGraphQL } from '@/lib/shopify'
import { SHOPIFY_SKU_FIELDS, skuKey, shopifyVariantSize, parseOnlineSkuMappings, duplicateOnlineProducts, type OnlineSkuProduct, type ShopifySkuVariant } from '@/lib/online-sku'
import { readOnlineSkus, onlineSkuSchemaMissing } from '@/lib/online-sku-store'

export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

async function access(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return { error: NextResponse.json({ error: 'Sign in to continue' }, { status: 401 }) }
  if (!canManageOperations(session)) return { error: NextResponse.json({ error: 'Manager access required' }, { status: 403 }) }
  if (!admin) return { error: NextResponse.json({ error: 'SKU service unavailable' }, { status: 503 }) }
  const live = await activeTeamSession(admin, session)
  if (!live.session) return { error: NextResponse.json({ error: live.error }, { status: 401 }) }
  if (!canManageOperations(live.session)) return { error: NextResponse.json({ error: 'Manager access required' }, { status: 403 }) }
  return { session: live.session }
}

export async function GET(request: NextRequest) {
  const auth = await access(request)
  if (auth.error) return auth.error
  if (!admin) return NextResponse.json({ error: 'SKU service is not configured' }, { status: 503 })
  try {
    const products: OnlineSkuProduct[] = []
    const fbaSkus = new Set<string>()
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await admin.from('fabrics').select('id,name,type,sku,stockBreakdown')
        .or('type.neq.fabric,type.is.null').order('id').range(offset, offset + 499)
      if (error) throw new Error(error.message)
      products.push(...(data || []))
      if (!data || data.length < 500) break
    }
    const mappings = await readOnlineSkus(admin)
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await admin.from('fba_inventory').select('id,data').order('id').range(offset, offset + 499)
      if (error) throw new Error(error.message)
      for (const row of data || []) if (typeof row.data?.sku === 'string' && row.data.sku.trim()) fbaSkus.add(row.data.sku.trim())
      if (!data || data.length < 500) break
    }
    return NextResponse.json({ products, ...mappings, fbaSkus: Array.from(fbaSkus).sort(), warnings: duplicateOnlineProducts(products) },
      { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Online SKU catalogue failed:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not load online SKU catalogue' }, { status: 503 })
  }
}

export async function POST(request: NextRequest) {
  const auth = await access(request)
  if (auth.error) return auth.error
  if (!admin) return NextResponse.json({ error: 'SKU service is not configured' }, { status: 503 })
  let body: Record<string, unknown>
  let mappings
  try {
    body = await request.json()
    if (!body || !['preview', 'apply'].includes(String(body.action))) throw new Error('Choose preview or apply.')
    mappings = parseOnlineSkuMappings(body.mappings)
    if (body.action === 'apply' && (typeof body.revision !== 'string' || !/^[a-f0-9]{32}$/.test(body.revision))) throw new Error('Preview the mappings before applying.')
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid mapping request' }, { status: 400 })
  }
  try {
    const ids = Array.from(new Set(mappings.map(row => row.shopifyVariantId)))
    const variants = new Map<string, ShopifySkuVariant>()
    for (let offset = 0; offset < ids.length; offset += 100) {
      const data = await shopifyGraphQL<{ nodes: Array<ShopifySkuVariant | null> }>(
        `query VerifyOnlineSkus($ids: [ID!]!) { nodes(ids: $ids) { ... on ProductVariant { ${SHOPIFY_SKU_FIELDS} } } }`,
        { ids: ids.slice(offset, offset + 100) },
      )
      for (const variant of data.nodes) if (variant?.id) variants.set(variant.id, variant)
    }
    const verified = mappings.map(mapping => {
      const variant = variants.get(mapping.shopifyVariantId)
      if (!variant?.sku?.trim()) throw new Error(`Shopify variant is missing or has no SKU: ${mapping.shopifyVariantId}`)
      if (variant.sku !== variant.sku.trim()) throw new Error(`Remove surrounding spaces from Shopify SKU "${variant.sku}" before mapping.`)
      const size = shopifyVariantSize(variant)
      if (size && size !== mapping.size) throw new Error(`Shopify SKU ${variant.sku} is size ${size}, not ${mapping.size}.`)
      return {
        ...mapping, sku: variant.sku, shopifyProductId: variant.product.id,
        productTitle: variant.product.title, variantTitle: variant.title,
      }
    })
    const skus = Array.from(new Set(verified.map(row => row.sku)))
    for (let offset = 0; offset < skus.length; offset += 50) {
      const selected = skus.slice(offset, offset + 50)
      const query = selected.map(sku => `sku:"${sku.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`).join(' OR ')
      const matches = new Map<string, Set<string>>()
      const cursors = new Set<string>()
      let after: string | null = null
      do {
        const data: { productVariants: { nodes: Array<{ id: string; sku: string }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } } } =
          await shopifyGraphQL(`query CheckUniqueOnlineSkus($query: String!, $after: String) {
            productVariants(first: 100, query: $query, after: $after) {
              nodes { id sku } pageInfo { hasNextPage endCursor }
            }
          }`, { query, after })
        for (const variant of data.productVariants.nodes) {
          if (!variant.sku) continue
          const key = skuKey(variant.sku)
          const ids = matches.get(key) || new Set<string>()
          ids.add(variant.id); matches.set(key, ids)
        }
        if (!data.productVariants.pageInfo.hasNextPage) break
        after = data.productVariants.pageInfo.endCursor
        if (!after || cursors.has(after) || cursors.size >= 100) throw new Error('Could not complete Shopify SKU uniqueness check. Nothing was changed.')
        cursors.add(after)
      } while (true)
      for (const sku of selected) {
        const found = matches.get(skuKey(sku))
        const expected = verified.find(row => row.sku === sku)!
        if (found?.size !== 1 || !found.has(expected.shopifyVariantId)) throw new Error(`Shopify SKU ${sku} is missing or duplicated across Shopify variants. Resolve it in Shopify before mapping.`)
      }
    }
    const { data, error } = await admin.rpc('apply_online_sku_mappings', {
      p_mappings: verified, p_actor: auth.session.name, p_apply: body.action === 'apply',
      p_expected_revision: body.action === 'apply' ? body.revision : null,
    })
    if (error) {
      console.error('Online SKU mapping failed:', error)
      return NextResponse.json({ error: onlineSkuSchemaMissing(error) ? 'Install the online SKU Master SQL migration first.' : error.message },
        { status: onlineSkuSchemaMissing(error) ? 503 : 409 })
    }
    return NextResponse.json({ ...data, rows: verified }, { status: data.conflicts?.length ? 409 : 200, headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Online SKU verification failed:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not verify Shopify SKUs. Nothing was changed.' }, { status: 502 })
  }
}
