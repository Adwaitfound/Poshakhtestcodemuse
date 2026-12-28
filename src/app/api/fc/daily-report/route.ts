import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { canUseTeamStore } from '@/lib/team-access'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession } from '@/lib/team-auth'
import { dailyReport, isReportKind, reportSummary, type ReportSlot } from '@/lib/daily-report'
import { REPORT_STORES, loadReportStores, reportLinkToken } from '@/lib/daily-report-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\\n/g, '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\\n/g, '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const roles = ['admin', 'owner', 'fc', 'staff', 'employee']

export async function GET(request: NextRequest) {
  const raw = getSessionUser(request)
  if (!raw) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!roles.includes(raw.role.toLowerCase())) return NextResponse.json({ error: 'Store access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Report service unavailable' }, { status: 503 })
  const live = await activeTeamSession(admin, raw)
  if (!live.session) return NextResponse.json({ error: live.error || 'Authentication required' }, { status: 401 })
  const slotParam = request.nextUrl.searchParams.get('slot')
  const slot: ReportSlot = slotParam === 'evening' ? 'evening' : slotParam === 'morning' ? 'morning'
    : Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Kolkata', hour: 'numeric', hour12: false }).format(new Date())) >= 15 ? 'evening' : 'morning'
  const kind = request.nextUrl.searchParams.get('kind') ?? 'overview'
  if (!isReportKind(kind)) return NextResponse.json({ error: 'Unknown report type' }, { status: 400 })
  const storeParam = request.nextUrl.searchParams.get('store')
  const storeIds = REPORT_STORES.map(store => store.id)
    .filter(id => canUseTeamStore(live.session, id) && (!storeParam || storeParam === 'all' || id === storeParam))
  if (!storeIds.length) return NextResponse.json({ error: 'This account cannot see that store' }, { status: 403 })

  let stores
  try { stores = await loadReportStores(admin, storeIds) } catch { return NextResponse.json({ error: 'Could not load orders for the report' }, { status: 503 }) }
  const report = dailyReport(stores, slot, undefined, kind)
  const link = `${request.nextUrl.origin}/report/${reportLinkToken(storeIds, slot, kind)}`
  return NextResponse.json({ slot, ...report, link, summary: reportSummary(report, link) }, { headers: { 'Cache-Control': 'private, no-store' } })
}
