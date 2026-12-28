import { NextRequest, NextResponse } from 'next/server'
import { getTailorFloorUser, requireSameOrigin } from '../access'
import { approveEach, parseBatchApprovalIds } from '@/lib/tailor-ledger-batch'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function POST(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (user.role !== 'admin') return NextResponse.json({ error: 'Only admins can approve QC' }, { status: 403 })
  const originDenied = requireSameOrigin(request)
  if (originDenied) return originDenied
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  if (!url || !key) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 500 })

  const body = await request.json().catch(() => null) as { ids?: unknown } | null
  const ids = parseBatchApprovalIds(body?.ids)
  if (typeof ids === 'string') return NextResponse.json({ error: ids }, { status: 400 })

  const results = await approveEach(ids, async id => {
    const response = await fetch(`${url}/rest/v1/rpc/tailor_write_task_document`, {
      method: 'POST',
      headers: { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_collection: 'ledger', p_id: id, p_data: { qcStatus: 'approved' }, p_patch: true, p_actor: user.name || 'Workspace' }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    })
    const result = await response.json().catch(() => ({}))
    if (!response.ok) throw new Error(String(result.message || result.details || 'Approval failed'))
    return result as Record<string, unknown>
  })
  return NextResponse.json({ results }, { headers: { 'Cache-Control': 'no-store' } })
}
