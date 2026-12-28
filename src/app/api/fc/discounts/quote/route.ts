import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { canUseTeamStore, operationsRpcRole, teamStoreLabel } from '@/lib/team-access'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, teamDiscountSelection } from '@/lib/team-auth'

export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

export async function POST(request: NextRequest) {
  const rawSession = getSessionUser(request)
  if (!rawSession) return NextResponse.json({ error: 'Sign in to continue' }, { status: 401 })
  if (!['admin', 'owner', 'fc', 'staff', 'employee'].includes(rawSession.role)) return NextResponse.json({ error: 'Offline access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Discount service unavailable' }, { status: 503 })
  const { session, error: sessionError } = await activeTeamSession(admin, rawSession)
  if (!session) return NextResponse.json({ error: sessionError }, { status: 401 })
  let body
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid quote request' }, { status: 400 }) }
  if (!body?.order || !['fc', 'br'].includes(body.order.storeId) || !Array.isArray(body.order.items) || body.order.items.length > 100) return NextResponse.json({ error: 'Valid store and basket required' }, { status: 400 })
  if (session.teamRole && !canUseTeamStore(session, body.order.storeId)) return NextResponse.json({ error: `This account can only bill at ${teamStoreLabel(session.storeId)}` }, { status: 403 })
  const { data, error } = await admin.rpc('offline_discount_quote', { p_order: body.order, p_selection: teamDiscountSelection(body.selection || {}, session), p_role: operationsRpcRole(session) })
  if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Discount setup is pending. No discount has been applied.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
  return NextResponse.json({ quote: data }, { headers: { 'Cache-Control': 'private, no-store' } })
}
