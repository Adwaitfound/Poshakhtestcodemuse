import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, type SessionUser } from '@/lib/server-auth'
import { isOperationsManager, tailorFloorUser } from '@/lib/team-access'
import { activeTeamSession } from '@/lib/team-auth'
import { teamAdminClient } from '@/lib/team-server'

export async function getTailorFloorUser(request: NextRequest): Promise<SessionUser | null> {
  const session = getSessionUser(request)
  if (!isOperationsManager(session)) return tailorFloorUser(session)
  const admin = teamAdminClient()
  if (!admin) throw new Error('Tailor Floor authentication is not configured')
  const live = await activeTeamSession(admin, session)
  if (live.error === 'Team access could not be verified') throw new Error(live.error)
  return live.session ? { ...live.session, role: 'admin' } : null
}

export function requireSameOrigin(request: NextRequest): NextResponse | null {
  const origin = request.headers.get('origin')
  const expected = new URL(request.nextUrl.origin)
  const host = request.headers.get('host')
  if (host) expected.host = host
  const protocol = request.headers.get('x-forwarded-proto')
  if (protocol === 'http' || protocol === 'https') expected.protocol = `${protocol}:`
  if ((origin && origin !== expected.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
    return NextResponse.json({ error: 'Cross-site requests are not allowed' }, { status: 403 })
  }
  return null
}
