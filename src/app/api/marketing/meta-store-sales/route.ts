import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession } from '@/lib/team-auth'
import { indiaDate } from '@/lib/offline-order-dates'
import { lastStoreSalesUpload, metaSettings, prepareStoreSales, uploadStoreSales } from '@/lib/meta-store-sales-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const noStore = { 'Cache-Control': 'private, no-store' }

async function authorize(request: NextRequest) {
  const raw = getSessionUser(request)
  if (!raw) return { response: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) }
  if (!['owner', 'admin'].includes(raw.role.toLowerCase())) return { response: NextResponse.json({ error: 'Owner or admin access required' }, { status: 403 }) }
  if (!admin) return { response: NextResponse.json({ error: 'Store sales upload unavailable' }, { status: 503 }) }
  const live = await activeTeamSession(admin, raw)
  if (!live.session) return { response: NextResponse.json({ error: live.error || 'Authentication required' }, { status: 401 }) }
  return { session: live.session }
}

const failure = (error: unknown, status = 400) => NextResponse.json({ error: error instanceof Error ? error.message : 'Could not prepare store sales' }, { status, headers: noStore })

export async function GET(request: NextRequest) {
  const access = await authorize(request)
  if (access.response) return access.response
  const params = request.nextUrl.searchParams
  const today = indiaDate()
  try {
    const result = await prepareStoreSales(admin!, params.get('since') || today, params.get('until') || today, params.get('stores'))
    const settings = metaSettings()
    return NextResponse.json({
      ...result.window, summaries: result.summaries, configured: Boolean(settings.accessToken), pixelId: settings.pixelId,
      lastUpload: await lastStoreSalesUpload(admin!),
    }, { headers: noStore })
  } catch (error) { return failure(error) }
}

export async function POST(request: NextRequest) {
  const access = await authorize(request)
  if (access.response) return access.response
  const body = await request.json().catch(() => null) as { since?: unknown; until?: unknown; stores?: unknown; testEventCode?: unknown } | null
  if (!body) return NextResponse.json({ error: 'Invalid request' }, { status: 400 })
  const testEventCode = typeof body.testEventCode === 'string' && body.testEventCode.trim() ? body.testEventCode.trim().slice(0, 40) : undefined
  if (testEventCode && !/^[A-Za-z0-9_-]+$/.test(testEventCode)) return NextResponse.json({ error: 'Invalid test event code' }, { status: 400 })
  const session = access.session!
  try {
    const result = await uploadStoreSales(admin!, { since: body.since, until: body.until, stores: body.stores, testEventCode, actor: { name: session.name, role: session.teamRole || session.role, storeId: session.storeId } })
    return NextResponse.json(result, { headers: noStore })
  } catch (error) {
    console.error('Meta store sales upload failed', { type: error instanceof Error ? error.name : 'Unknown' })
    return failure(error, error instanceof Error && /Meta rejected/.test(error.message) ? 502 : 400)
  }
}
