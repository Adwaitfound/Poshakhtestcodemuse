import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser, sessionNeedsRefresh, setSessionCookie } from '@/lib/server-auth'

export const dynamic = 'force-dynamic'

// The scanner (/scan), StockScanResult and AuthProvider all call this to
// confirm the login cookie is still valid. It was missing, so /scan showed
// "Log in to Poshakh" even for signed-in staff.
export async function GET(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) {
    return NextResponse.json({ ok: false, user: null }, { status: 401, headers: { 'Cache-Control': 'no-store' } })
  }
  const { iat: _iat, ...publicUser } = user
  const response = NextResponse.json({ ok: true, user: publicUser }, { headers: { 'Cache-Control': 'no-store' } })
  if (sessionNeedsRefresh(user)) setSessionCookie(response, publicUser)
  return response
}
