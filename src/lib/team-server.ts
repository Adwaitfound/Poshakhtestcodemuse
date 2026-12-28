import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, type SessionUser } from '@/lib/server-auth'
import { activeTeamSession } from '@/lib/team-auth'

let cached: SupabaseClient | null = null

export function teamAdminClient(): SupabaseClient | null {
  if (cached) return cached
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\\n/g, '').trim()
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\\n/g, '').trim()
  cached = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
  return cached
}

export function teamFail(error: string, status = 400) {
  return NextResponse.json({ error }, { status, headers: { 'Cache-Control': 'no-store' } })
}

export function missingTeamSetup(error: { code?: string } | null): boolean {
  return Boolean(error && ['PGRST205', '42P01'].includes(String(error.code)))
}

export async function teamRequestContext(request: NextRequest): Promise<{ admin?: SupabaseClient; session?: SessionUser; response?: NextResponse }> {
  const admin = teamAdminClient()
  if (!admin) return { response: teamFail('Missing Supabase configuration', 503) }
  const raw = getSessionUser(request)
  if (!raw) return { response: teamFail('Sign in to continue', 401) }
  const { session, error, retryable } = await activeTeamSession(admin, raw)
  if (!session) return { response: teamFail(error || 'Sign in again', retryable ? 503 : 401) }
  return { admin, session }
}

export function isOfflineAdmin(session: SessionUser): boolean {
  return ['admin', 'owner'].includes(String(session.role).toLowerCase())
}
