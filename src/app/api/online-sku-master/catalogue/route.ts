import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { readOnlineSkus } from '@/lib/online-sku-store'
import { activeTeamSession } from '@/lib/team-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Sign in to continue' }, { status: 401 })
  if (!['admin', 'owner', 'staff'].includes(session.role) && !(session.role === 'fc' && session.teamRole === 'manager')) return NextResponse.json({ error: 'Online inventory access required' }, { status: 403 })
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  if (!url || !key) return NextResponse.json({ error: 'SKU service is not configured' }, { status: 503 })
  const admin = createClient(url, key, { auth: { persistSession: false } })
  const live = await activeTeamSession(admin, session)
  if (!live.session) return NextResponse.json({ error: live.error || 'Sign in again' }, { status: 401 })
  try {
    const data = await readOnlineSkus(admin)
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    console.error('Online SKU display failed:', error)
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Could not load online SKU identities' }, { status: 503 })
  }
}
