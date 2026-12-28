import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canUseTeamStore, isOperationsManager } from '@/lib/team-access'
import { operationsView } from '@/lib/operations-data'
import { activeTeamSession } from '@/lib/team-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null

export async function POST(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'fc'].includes(session.role)) return NextResponse.json({ error: 'Inventory access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service is not configured' }, { status: 503 })
  const live = await activeTeamSession(admin, session)
  if (!live.session) return NextResponse.json({ error: live.error }, { status: 401 })
  let body
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const labels = body.labels
  if (!Array.isArray(labels) || !labels.length || labels.length > 500) return NextResponse.json({ error: 'Provide 1 to 500 labels' }, { status: 400 })
  for (const label of labels) {
    if (!label || typeof label !== 'object' || !label.barcode || !label.productId || !label.itemName) return NextResponse.json({ error: 'Every label requires barcode, productId and itemName' }, { status: 400 })
    if (session.role === 'fc' && !isOperationsManager(session) && (!['fc', 'br'].includes(label.locationType) || !canUseTeamStore(session, label.locationType))) return NextResponse.json({ error: 'This stock location is not available to this account' }, { status: 403 })
    if (label.locationType === 'franchise') return NextResponse.json({ error: 'Franchise stock is archived. No labels were registered.' }, { status: 410 })
  }
  const { data, error } = await admin.rpc('register_inventory_labels', { p_labels: labels, p_actor: session.name })
  if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Universal barcode migration is not installed. No labels were registered.' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
  return NextResponse.json(operationsView({ registered: data || [], count: data?.length || 0 }, session))
}