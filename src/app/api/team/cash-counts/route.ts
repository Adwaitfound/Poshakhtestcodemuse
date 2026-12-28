import { canManageOperations, canUseTeamStore, isOfflineOperationsLead, teamStoreLabel } from '@/lib/team-access'
import { NextRequest, NextResponse } from 'next/server'
import { logTeamActivity } from '@/lib/team-auth'
import { isOfflineAdmin, missingTeamSetup, teamFail, teamRequestContext } from '@/lib/team-server'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  if (isOfflineOperationsLead(session)) return teamFail('Cash counts are not available to this account', 403)
  let query = admin.from('offline_shift_cash_counts').select('id,store_id,counted_amount,notes,counted_by,created_at').order('created_at', { ascending: false }).limit(60)
  if (!canManageOperations(session)) {
    // Team members only see the counts they entered themselves.
    if (!session.teamMemberId) return teamFail('Shift cash is for the admin and team accounts', 403)
    query = query.eq('counted_member_id', session.teamMemberId).limit(10)
  }
  const { data, error } = await query
  if (missingTeamSetup(error)) return NextResponse.json({ ready: false, counts: [] })
  if (error) return teamFail(error.message, 502)
  return NextResponse.json({ ready: true, counts: data }, { headers: { 'Cache-Control': 'no-store' } })
}

export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context as Required<typeof context>
  if (isOfflineOperationsLead(session)) return teamFail('Cash counts are not available to this account', 403)
  const body = await request.json().catch(() => null)
  const isAdmin = isOfflineAdmin(session)
  if (!isAdmin && !session.teamMemberId) return teamFail('Shift cash is for the admin and team accounts', 403)
  const storeId = canManageOperations(session) || session.storeId === 'both' ? body?.storeId : session.storeId
  if (storeId !== 'fc' && storeId !== 'br') return teamFail('Choose the store')
  if (!canUseTeamStore(session, storeId)) return teamFail(`This account can only count cash at ${teamStoreLabel(session.storeId)}`, 403)
  const amount = Number(body?.amount)
  if (body?.amount === '' || body?.amount === null || !Number.isFinite(amount) || amount < 0 || amount >= 100000000) return teamFail('Enter the cash counted in the drawer')
  const notes = typeof body?.notes === 'string' ? body.notes.trim().slice(0, 500) : ''
  const { data, error } = await admin.from('offline_shift_cash_counts').insert({
    store_id: storeId, counted_amount: Math.round(amount * 100) / 100, notes, counted_by: session.name, counted_member_id: session.teamMemberId || null,
  }).select('id,store_id,counted_amount,notes,counted_by,created_at').single()
  if (missingTeamSetup(error)) return teamFail('Run the Master Offline team SQL migration first', 503)
  if (error) return teamFail(error.message, 409)
  await logTeamActivity(admin, session, 'shift_cash_counted', { storeId, amount: data.counted_amount })
  return NextResponse.json({ count: data })
}
