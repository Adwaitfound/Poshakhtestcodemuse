import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { shopifyGraphQL } from '@/lib/shopify'

export const dynamic = 'force-dynamic'
export const maxDuration = 60
const headers = { 'Cache-Control': 'private, no-store' }
const QUERY = `query ShippingCoverage($after: String) {
  currentAppInstallation { accessScopes { handle } }
  orders(first: 250, after: $after, sortKey: CREATED_AT) {
    nodes { id }
    pageInfo { hasNextPage endCursor }
  }
}`
interface Page {
  currentAppInstallation: { accessScopes: Array<{ handle: string }> }
  orders: { nodes: Array<{ id: string }>; pageInfo: { hasNextPage: boolean; endCursor: string | null } }
}
export async function GET(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user || !['admin', 'owner'].includes(user.role)) return NextResponse.json({ error: 'Admin access required' }, { status: user ? 403 : 401, headers })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(), key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return NextResponse.json({ error: 'Coverage service is not configured' }, { status: 503, headers })
  try {
    const admin = createClient(url, key, { auth: { persistSession: false } })
    const savedIds = new Set<string>()
    let savedRows = 0, missingIdentityRows = 0
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await admin.from('production_orders').select('shopifyOrderId')
        .eq('platform', 'Shopify').order('id').range(offset, offset + 499)
      if (error) throw new Error('Saved Shopify coverage could not be read')
      for (const row of data || []) {
        savedRows++
        const id = String(row.shopifyOrderId || '').split('/').pop()
        if (id) savedIds.add(id)
        else missingIdentityRows++
      }
      if (!data || data.length < 500) break
    }
    const liveIds = new Set<string>(), cursors = new Set<string>()
    let after: string | null = null, allHistoryAccess = false, complete = false
    for (let page = 0; page < 20; page++) {
      const result: Page = await shopifyGraphQL(QUERY, { after })
      allHistoryAccess = result.currentAppInstallation.accessScopes.some(scope => scope.handle === 'read_all_orders')
      for (const order of result.orders.nodes) {
        const id = order.id.split('/').pop()
        if (!id || liveIds.has(id)) throw new Error('Shopify returned ambiguous order identities')
        liveIds.add(id)
      }
      if (!result.orders.pageInfo.hasNextPage) { complete = true; break }
      after = result.orders.pageInfo.endCursor
      if (!after || cursors.has(after)) throw new Error('Shopify coverage pagination did not advance')
      cursors.add(after)
    }
    if (!complete) throw new Error('Coverage exceeds 5000 accessible orders; incomplete counts were not published')
    return NextResponse.json({
      savedRows, savedUniqueIds: savedIds.size, missingIdentityRows,
      duplicateIdentityRows: savedRows - missingIdentityRows - savedIds.size,
      accessibleShopifyOrders: liveIds.size,
      accessibleMissingLocally: Array.from(liveIds).filter(id => !savedIds.has(id)).length,
      savedNotCurrentlyAccessible: Array.from(savedIds).filter(id => !liveIds.has(id)).length,
      allHistoryAccess, checkedAt: new Date().toISOString(), readOnly: true,
    }, { headers })
  } catch (error) {
    console.error('Shopify shipping coverage failed:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Shopify coverage could not be verified. No partial counts, imports or stock changes were made.' }, { status: 503, headers })
  }
}
