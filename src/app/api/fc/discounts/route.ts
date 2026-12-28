import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { validateOffer } from '@/lib/offline-discounts'
import { offlineAccess } from '@/lib/team-access'
import { activeTeamSession } from '@/lib/team-auth'

export const dynamic = 'force-dynamic'
const admin = createClient((process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim(), (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim(), { auth: { persistSession: false } })

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Sign in to continue' }, { status: 401 })
  if (!['admin', 'owner', 'fc', 'staff', 'employee'].includes(session.role)) return NextResponse.json({ error: 'Offline access required' }, { status: 403 })
  const { data, error } = await admin.from('offline_discount_offers').select('id,data').order('created_at', { ascending: false })
  if (error) return NextResponse.json({ error: error.code === '42P01' || error.code === 'PGRST205' ? 'Discount setup is pending. Apply the offline discounts migration.' : error.message }, { status: 503 })
  return NextResponse.json({ offers: data.map(row => ({ ...row.data, id: row.id })) }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Sign in to continue' }, { status: 401 })
  const live = await activeTeamSession(admin, session)
  if (!live.session) return NextResponse.json({ error: live.error }, { status: 401 })
  if (!offlineAccess(live.session).canManageDiscounts) return NextResponse.json({ error: 'Only administrators can manage discounts' }, { status: 403 })
  let offer
  try { offer = validateOffer(await request.json()) } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Invalid discount' }, { status: 400 })
  }
  const { id, ...fields } = offer
  const row = { data: { ...fields, updatedBy: session.name, updatedAt: new Date().toISOString() } }
  const { data, error } = id
    ? await admin.from('offline_discount_offers').update(row).eq('id', id).select('id,data').single()
    : await admin.from('offline_discount_offers').insert(row).select('id,data').single()
  if (error) return NextResponse.json({ error: error.code === '23505' ? 'This discount code already exists' : error.message }, { status: 409 })
  return NextResponse.json({ offer: { ...data.data, id: data.id } })
}
