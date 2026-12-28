import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession } from '@/lib/team-auth'
import { canUseTeamStore } from '@/lib/team-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'fc'].includes(session.role.toLowerCase())) {
    return NextResponse.json({ error: 'Offline inventory access required' }, { status: 403 })
  }
  const storeId = request.nextUrl.searchParams.get('storeId')
  if (storeId !== 'br' && storeId !== 'fc') return NextResponse.json({ error: 'Choose FC or BR' }, { status: 400 })
  if (!canUseTeamStore(session, storeId)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })

  try {
    const live = await activeTeamSession(admin, session)
    if (!live.session) return NextResponse.json({ error: live.error || 'Authentication required' }, { status: 403 })
    const receipts = []
    const pageSize = 1000
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await admin.from('tailor_store_stock_receipts')
        .select('id,ledger_id,store_id,product_id,product_name,sizes,quantity,data,created_at')
        .eq('store_id', storeId)
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + pageSize - 1)
      if (error) return NextResponse.json({ error: 'Could not load tailoring stock receipts. Please retry.' }, { status: 503 })
      for (const row of data || []) receipts.push({
        id: row.id, ledgerId: row.ledger_id, storeId: row.store_id,
        productId: row.product_id, productName: row.product_name,
        sizes: row.sizes || {}, quantity: row.quantity, data: row.data || {}, createdAt: row.created_at,
      })
      if (!data || data.length < pageSize) break
    }
    return NextResponse.json({ receipts }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({ error: 'Could not load tailoring stock receipts. Please retry.' }, { status: 503 })
  }
}
