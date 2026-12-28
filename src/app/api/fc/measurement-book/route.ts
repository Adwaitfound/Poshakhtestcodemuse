import { NextRequest, NextResponse } from 'next/server'
import { teamRequestContext, teamFail } from '@/lib/team-server'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { data, error } = await context.admin!.rpc('measurement_book_ready')
  if (error || data !== true) return teamFail('Editable drawing setup is not ready. No drawing was saved.', 503)
  const advanced = await context.admin!.rpc('measurement_book_v2_ready')
  if (advanced.error && advanced.error.code !== 'PGRST202') return teamFail('Could not check advanced drawing setup.', 503)
  return NextResponse.json({ ready: true, advancedReady: advanced.data === true }, { headers: { 'Cache-Control': 'private, no-store' } })
}
