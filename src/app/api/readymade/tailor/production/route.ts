import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getTailorFloorUser, requireSameOrigin } from '../access'
import type { SessionUser } from '@/lib/server-auth'
import { activeTeamSession } from '@/lib/team-auth'
import { commitTailorProduction, loadTailorProduction, loadTailorProductionReceipt, parseTailorProductionCommand, TailorProductionError, TAILOR_PRODUCTION_MAX_BYTES } from '@/lib/tailor-production'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
function client() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  if (!url || !key) throw new TailorProductionError('Production service is not configured', 503, 'SERVICE_UNAVAILABLE')
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}
function failure(error: unknown) {
  const problem = error instanceof TailorProductionError ? error : new TailorProductionError('Production service unavailable. No changes were confirmed.', 503, 'SERVICE_UNAVAILABLE')
  return NextResponse.json({ error: problem.message, code: problem.code }, { status: problem.status, headers })
}
async function liveClient(user: SessionUser) {
  const admin = client()
  if (user.teamMemberId) {
    const live = await activeTeamSession(admin, { ...user, role: 'fc' })
    if (!live.session) throw new TailorProductionError(live.error || 'Sign in again', 401, 'UNAUTHORIZED')
  }
  return admin
}
export async function GET(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401, headers })
  if (!['admin', 'staff'].includes(user.role)) return NextResponse.json({ error: 'Tailor Floor access required' }, { status: 403, headers })
  try {
    const admin = await liveClient(user)
    const receiptId = request.nextUrl.searchParams.get('receiptId')
    const result = receiptId ? { receipt: await loadTailorProductionReceipt(admin, receiptId) } : await loadTailorProduction(admin)
    return NextResponse.json(result, { headers })
  } catch (error) { return failure(error) }
}
export async function POST(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401, headers })
  if (!['admin', 'staff'].includes(user.role)) return NextResponse.json({ error: 'Tailor Floor access required' }, { status: 403, headers })
  const denied = requireSameOrigin(request)
  if (denied) return denied
  try {
    if (!/^application\/json(?:;|$)/i.test(request.headers.get('content-type') || '')) throw new TailorProductionError('JSON content type required', 415)
    const declared = request.headers.get('content-length')
    if (declared && (!/^\d+$/.test(declared) || Number(declared) > TAILOR_PRODUCTION_MAX_BYTES)) throw new TailorProductionError('Request is too large', 413)
    const reader = request.body?.getReader()
    if (!reader) throw new TailorProductionError('Request body required')
    const chunks: Uint8Array[] = []
    let bytes = 0
    try {
      while (true) {
        const chunk = await reader.read()
        if (chunk.done) break
        bytes += chunk.value.byteLength
        if (bytes > TAILOR_PRODUCTION_MAX_BYTES) { await reader.cancel(); throw new TailorProductionError('Request is too large', 413) }
        chunks.push(chunk.value)
      }
    } finally { reader.releaseLock() }
    let value: unknown
    try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new TailorProductionError('Invalid JSON') }
    const command = parseTailorProductionCommand(value)
    if (user.role === 'staff' && command.action !== 'start') throw new TailorProductionError('Only administrators can plan production costing', 403, 'FORBIDDEN')
    const admin = await liveClient(user)
    const result = await commitTailorProduction(admin, command, user.name, user.role)
    return NextResponse.json(result, { headers })
  } catch (error) { return failure(error) }
}
