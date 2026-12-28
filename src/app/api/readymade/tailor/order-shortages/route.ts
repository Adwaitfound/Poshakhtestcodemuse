import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getTailorFloorUser, requireSameOrigin } from '../access'
import { orderShortageReport, shortageTask, type ShortageSnapshot } from '@/lib/tailor-order-shortages'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  if (!url || !key) throw new Error('Missing Supabase configuration')
  return createClient(url, key, { auth: { persistSession: false } })
}

function failure(error: unknown) {
  const message = error instanceof Error ? error.message : 'Could not load order shortages'
  const missing = /PGRST202|function .* does not exist|schema cache/i.test(message)
  return NextResponse.json({ error: missing
    ? 'Order shortage review needs migration 20261116000000_tailor_order_shortage_review.sql. No tasks or stock were changed.'
    : message }, { status: missing ? 503 : /SHORTAGE_CHANGED/.test(message) ? 409 : 502 })
}

async function review(admin: ReturnType<typeof client>) {
  const { data, error } = await admin.rpc('tailor_order_shortage_review')
  if (error) throw new Error(`${error.code}: ${error.message}`)
  if (!data || typeof data.revision !== 'string' || !data.snapshot) throw new Error('Invalid shortage review response')
  return orderShortageReport(data.snapshot as ShortageSnapshot, data.revision)
}

export async function GET(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (user.role !== 'admin') return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  try {
    return NextResponse.json(await review(client()), { headers: { 'Cache-Control': 'no-store' } })
  } catch (error) { return failure(error) }
}

export async function POST(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (user.role !== 'admin') return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  const denied = requireSameOrigin(request)
  if (denied) return denied
  const body = await request.json().catch(() => null)
  if (!body || typeof body.requestId !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(body.requestId)
    || typeof body.revision !== 'string' || !/^[0-9a-f]{32}$/.test(body.revision)
    || typeof body.key !== 'string' || body.key.length > 300 || !Number.isSafeInteger(body.quantity) || body.quantity <= 0) {
    return NextResponse.json({ error: 'Reviewed shortage, revision, quantity and request ID are required' }, { status: 400 })
  }
  try {
    const admin = client()
    const saved = await admin.from('inventory_operations').select('request,result').eq('id', body.requestId).maybeSingle()
    if (saved.error) throw new Error(saved.error.message)
    if (saved.data) {
      const previous = saved.data.request
      if (previous?.action !== 'tailor-shortage-approval' || previous.actor !== user.name || previous.revision !== body.revision
        || JSON.stringify([previous.task?.productId, previous.task?.size]) !== body.key || previous.task?.quantity !== body.quantity) {
        return NextResponse.json({ error: 'Request ID belongs to another operation' }, { status: 409 })
      }
      return NextResponse.json(saved.data.result)
    }
    const report = await review(admin)
    const group = report.groups.find(item => item.key === body.key)
    if (report.revision !== body.revision || !group || group.shortage !== body.quantity || !report.canApprove) {
      return NextResponse.json({ error: 'Shortage changed or has unresolved mapping issues. Refresh and review before approving.' }, { status: 409 })
    }
    const { data, error } = await admin.rpc('tailor_approve_shortage_review', {
      p_request_id: body.requestId, p_revision: body.revision, p_task: shortageTask(group, user.name), p_actor: user.name,
    })
    if (error) throw new Error(`${error.code}: ${error.message}`)
    return NextResponse.json(data)
  } catch (error) { return failure(error) }
}
