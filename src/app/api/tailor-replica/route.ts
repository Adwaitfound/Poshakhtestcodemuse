import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { TailorReplicaError, TAILOR_REPLICA_MAX_BYTES, parseTailorReplicaCommit, readTailorReplica, commitTailorReplica } from '@/lib/tailor-replica'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }

function access(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) throw new TailorReplicaError('Sign in to continue', 401, 'UNAUTHENTICATED')
  if (!['admin', 'owner'].includes(session.role)) throw new TailorReplicaError('Admin or owner access required', 403, 'FORBIDDEN')
  const origin = request.headers.get('origin')
  if ((origin && origin !== request.nextUrl.origin) || request.headers.get('sec-fetch-site') === 'cross-site') throw new TailorReplicaError('Cross-site requests are not allowed', 403, 'FORBIDDEN')
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  if (!url || !key) throw new TailorReplicaError('Tailor Floor service is not configured', 503, 'SERVICE_UNAVAILABLE')
  return { session, admin: createClient(url, key, { auth: { persistSession: false } }) }
}
function failed(error: unknown) {
  if (!(error instanceof TailorReplicaError)) console.error('[tailor-replica] Unexpected API failure', error)
  return NextResponse.json({
    error: error instanceof TailorReplicaError ? error.message : 'Tailor Floor is unavailable. Nothing was confirmed; retry the same save.',
    code: error instanceof TailorReplicaError ? error.code : 'SERVICE_UNAVAILABLE',
  }, { status: error instanceof TailorReplicaError ? error.status : 503, headers })
}
export async function GET(request: NextRequest) {
  try {
    const { admin } = access(request)
    return NextResponse.json(await readTailorReplica(admin), { headers })
  } catch (error) { return failed(error) }
}
export async function POST(request: NextRequest) {
  try {
    const { admin, session } = access(request)
    if (!request.headers.get('content-type')?.toLowerCase().startsWith('application/json')) throw new TailorReplicaError('Send application/json', 415, 'INVALID_CONTENT_TYPE')
    if (Number(request.headers.get('content-length') || '0') > TAILOR_REPLICA_MAX_BYTES) throw new TailorReplicaError('Commit exceeds 12 MB', 413, 'PAYLOAD_TOO_LARGE')
    // Bound the bytes actually read, including chunked requests without Content-Length.
    const reader = request.body?.getReader()
    if (!reader) throw new TailorReplicaError('Invalid JSON request')
    const chunks: Uint8Array[] = []
    let length = 0
    try {
      for (;;) {
        const { done, value } = await reader.read()
        if (done) break
        length += value.byteLength
        if (length > TAILOR_REPLICA_MAX_BYTES) {
          await reader.cancel()
          throw new TailorReplicaError('Commit exceeds 12 MB', 413, 'PAYLOAD_TOO_LARGE')
        }
        chunks.push(value)
      }
    } finally { reader.releaseLock() }
    let body: unknown
    try { body = JSON.parse(Buffer.concat(chunks).toString('utf8')) } catch { throw new TailorReplicaError('Invalid JSON request') }
    const commit = parseTailorReplicaCommit(body)
    return NextResponse.json(await commitTailorReplica(admin, commit, session.name || session.role), { headers })
  } catch (error) { return failed(error) }
}
