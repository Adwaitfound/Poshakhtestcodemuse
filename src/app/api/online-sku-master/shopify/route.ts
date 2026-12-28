import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/server-auth'
import { canManageOperations } from '@/lib/team-access'
import { teamRequestContext } from '@/lib/team-server'
import { shopifyGraphQL } from '@/lib/shopify'
import { SHOPIFY_SKU_FIELDS, type ShopifySkuVariant } from '@/lib/online-sku'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Sign in to continue' }, { status: 401 })
  if (!canManageOperations(session)) return NextResponse.json({ error: 'Manager access required' }, { status: 403 })
  if (session.teamMemberId) {
    const context = await teamRequestContext(request)
    if (context.response) return context.response
  }
  const after = request.nextUrl.searchParams.get('after')
  if (after && after.length > 2000) return NextResponse.json({ error: 'Invalid Shopify cursor' }, { status: 400 })
  try {
    const data = await shopifyGraphQL<{
      productVariants: { nodes: ShopifySkuVariant[]; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
    }>(`query OnlineSkuVariants($after: String) {
      productVariants(first: 100, after: $after, sortKey: ID) {
        nodes { ${SHOPIFY_SKU_FIELDS} }
        pageInfo { hasNextPage endCursor }
      }
    }`, { after })
    return NextResponse.json(data.productVariants, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Shopify SKU catalogue failed:', error)
    return NextResponse.json({ error: 'Could not read Shopify products. Check Shopify connection and read_products permission, then retry.' }, { status: 502 })
  }
}
