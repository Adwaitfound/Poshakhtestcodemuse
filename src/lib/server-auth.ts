import { createHmac, timingSafeEqual } from 'node:crypto'
import type { NextRequest, NextResponse } from 'next/server'

export const SESSION_COOKIE = 'poshakh-session'
// Remember devices for 30 days; active use renews the cookie so staff are not asked to sign in mid-shift.
export const SESSION_TTL_SECONDS = 60 * 60 * 24 * 30
const SESSION_REFRESH_AFTER_SECONDS = 60 * 60 * 12

export type SessionUser = {
  name: string
  role: string
  teamRole?: 'manager' | 'staff'
  storeId?: 'fc' | 'br' | 'both'
  teamMemberId?: string
  username?: string
  iat?: number
}

function secret(): string {
  return process.env.POSHAKH_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
}

function encode(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function decode(value: string): string {
  return Buffer.from(value, 'base64url').toString('utf8')
}

function sign(payload: string): string {
  return createHmac('sha256', secret()).update(payload).digest('base64url')
}

export function setSessionCookie(response: NextResponse, user: SessionUser): void {
  const now = Math.floor(Date.now() / 1000)
  const payload = encode(JSON.stringify({ ...user, iat: now, exp: now + SESSION_TTL_SECONDS }))
  response.cookies.set(SESSION_COOKIE, `${payload}.${sign(payload)}`, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: SESSION_TTL_SECONDS,
    path: '/',
  })
}

export function sessionNeedsRefresh(user: SessionUser, now = Math.floor(Date.now() / 1000)): boolean {
  return !user.iat || now - user.iat >= SESSION_REFRESH_AFTER_SECONDS
}

export function clearSessionCookie(response: NextResponse): void {
  response.cookies.set(SESSION_COOKIE, '', { httpOnly: true, expires: new Date(0), path: '/' })
}

export function getSessionUser(request: NextRequest): SessionUser | null {
  return sessionFromCookieValue(request.cookies.get(SESSION_COOKIE)?.value || '')
}

export function sessionFromCookieValue(value: string): SessionUser | null {
  const separator = value.lastIndexOf('.')
  if (!secret() || separator <= 0) return null
  const payload = value.slice(0, separator)
  const signature = value.slice(separator + 1)
  const expected = sign(payload)
  try {
    if (signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) return null
    const user = JSON.parse(decode(payload)) as SessionUser & { exp?: number }
    if (!user.name || !user.role || !user.exp || user.exp < Math.floor(Date.now() / 1000)) return null
    if (!['admin', 'owner', 'staff', 'fc'].includes(user.role.toLowerCase())) return null
    return user
  } catch {
    return null
  }
}
