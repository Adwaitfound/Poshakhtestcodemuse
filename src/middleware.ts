import { NextRequest, NextResponse } from 'next/server'
import { OFFLINE_MAINTENANCE_MESSAGE, offlineRequestPaused } from '@/lib/offline-maintenance'
import { isBrBillingStaff, isOfflineStoreLead, isScopedStoreLead } from '@/lib/team-access'

const encoder = new TextEncoder()

// API routes that must stay reachable without a session: login/logout, signed
// webhooks, and cron endpoints (each handler enforces its own secret/signature).
const PUBLIC_API_PATHS = new Set([
  '/api/auth/login',
  '/api/auth/logout',
  '/api/shopify/webhook',
  '/api/whatsapp/bitespeed/webhook',
  '/api/shopify/sync-orders',
  '/api/amazon/sync-orders',
  '/api/marketing/meta-store-sales/sync',
  '/api/whatsapp/outbox',
])

const VALID_SESSION_ROLES = new Set(['admin', 'owner', 'staff', 'fc'])

// Mirrors isTeamMember in src/lib/team-access.ts; middleware stays dependency-free.
function isTeamMember(session: { role: string; teamRole?: string; storeId?: string }): boolean {
  return session.role === 'fc' && (session.teamRole === 'manager' || session.teamRole === 'staff')
    && (session.storeId === 'fc' || session.storeId === 'br' || (session.storeId === 'both' && session.teamRole === 'staff'))
}

function decodeBase64Url(value: string): Uint8Array<ArrayBuffer> {
  const base64 = value.replace(/-/g, '+').replace(/_/g, '/')
  const binary = atob(base64 + '='.repeat((4 - base64.length % 4) % 4))
  return Uint8Array.from(binary, character => character.charCodeAt(0))
}

async function getSession(value: string, secret: string): Promise<{ role: string; teamRole?: string; storeId?: string; teamMemberId?: string } | null> {
  const separator = value.lastIndexOf('.')
  if (separator <= 0) return null

  const payload = value.slice(0, separator)
  const signature = value.slice(separator + 1)
  try {
    const key = await crypto.subtle.importKey(
      'raw',
      encoder.encode(secret),
      { name: 'HMAC', hash: 'SHA-256' },
      false,
      ['verify'],
    )
    const valid = await crypto.subtle.verify(
      'HMAC',
      key,
      decodeBase64Url(signature),
      encoder.encode(payload),
    )
    if (!valid) return null

    const session = JSON.parse(new TextDecoder().decode(decodeBase64Url(payload))) as { role?: string; exp?: number; teamRole?: string; storeId?: string; teamMemberId?: string }
    if (!session.role || !session.exp || session.exp < Math.floor(Date.now() / 1000)) return null
    return { role: session.role.toLowerCase(), teamRole: session.teamRole, storeId: session.storeId, teamMemberId: session.teamMemberId }
  } catch {
    return null
  }
}

export async function middleware(request: NextRequest) {
  const maintenanceResponse = () => NextResponse.json({
    error: OFFLINE_MAINTENANCE_MESSAGE, code: 'MASTER_OFFLINE_PAUSED',
  }, { status: 503, headers: { 'Cache-Control': 'no-store' } })
  if (offlineRequestPaused(request.nextUrl.pathname, request.method, request.nextUrl.searchParams)) return maintenanceResponse()
  const secret = process.env.POSHAKH_SESSION_SECRET || process.env.SUPABASE_SERVICE_ROLE_KEY || ''
  const cookie = request.cookies.get('poshakh-session')?.value || ''
  const session = secret ? await getSession(cookie, secret) : null
  if (offlineRequestPaused(request.nextUrl.pathname, request.method, request.nextUrl.searchParams, session?.role)) return maintenanceResponse()
  const pathname = request.nextUrl.pathname
  // Auth guard: every /api/* route outside the public allowlist requires a
  // valid session. Previously a missing/non-fc session fell through to
  // NextResponse.next() below, leaving all APIs reachable unauthenticated.
  if (pathname.startsWith('/api/') && !PUBLIC_API_PATHS.has(pathname)
    && (!session || !VALID_SESSION_ROLES.has(session.role))) {
    return NextResponse.json(
      { error: 'Unauthorized' },
      { status: 401, headers: { 'Cache-Control': 'no-store' } },
    )
  }
  if (session?.role === 'franchise' && !['/api/auth/logout', '/api/auth/login'].includes(request.nextUrl.pathname)) {
    const response = request.nextUrl.pathname.startsWith('/api/')
      ? NextResponse.json({ error: 'This account no longer has app access' }, { status: 403 })
      : NextResponse.redirect(new URL('/', request.url))
    response.cookies.set('poshakh-session', '', { httpOnly: true, expires: new Date(0), path: '/' })
    return response
  }
  if (isBrBillingStaff(session) && pathname === '/api/operations/data') return NextResponse.next()
  if (isScopedStoreLead(session)) {
    if (pathname === '/readymade/tailor' || pathname.startsWith('/api/readymade/tailor/')) {
      return NextResponse.json({ error: 'Tailor Floor is not available to this account' }, { status: 403 })
    }
    if (pathname === '/api/operations/data') return NextResponse.next()
    if (isOfflineStoreLead(session) && request.method === 'GET' && ['/api/fc/finance', '/api/fc/profit'].includes(pathname)) return NextResponse.next()
  }
  if (session?.role === 'fc' && session.teamRole === 'manager' && session.storeId !== 'both' && session.teamMemberId && pathname.startsWith('/api/')) {
    const operationsPaths = new Set([
      '/api/auth/login', '/api/auth/logout', '/api/auth/session', '/api/operations/data',
      '/api/fc/readymade', '/api/fc/checkout', '/api/fc/orders', '/api/fc/customers',
      '/api/fc/drafts', '/api/fc/daily-report', '/api/fc/tailoring', '/api/fc/tailors', '/api/fc/tailoring-stock', '/api/fc/measurement-book',
      '/api/fc/stock-groups', '/api/fc/discounts', '/api/fc/discounts/quote', '/api/fc/discounts/sarees', '/api/fc/stock-insights', '/api/fc/draft-media',
      '/api/barcode/lookup', '/api/barcode/stock', '/api/barcode/label-prices',
      '/api/inventory/operations', '/api/inventory/incoming', '/api/inventory/store-units',
      '/api/inventory/units', '/api/inventory/units/bulk-register', '/api/inventory/product-types', '/api/inventory/price-guidance',
      '/api/inventory/fabric-selling', '/api/inventory/history',
      '/api/team/approvals', '/api/team/cash-counts', '/api/purchase-invoices',
      '/api/online-sku-master', '/api/online-sku-master/catalogue', '/api/online-sku-master/shopify',
      '/api/online-sku-master/combinations', '/api/shipping-stats', '/api/marketing/contacts',
    ])
    if (operationsPaths.has(pathname) || pathname.startsWith('/api/fc/order-media/') || pathname.startsWith('/api/readymade/tailor/')) return NextResponse.next()
    return NextResponse.json({ error: 'This endpoint is not available in the operations workspace' }, { status: 403, headers: { 'Cache-Control': 'no-store' } })
  }
  if (session?.role === 'fc' && isTeamMember(session)
    && (pathname === '/readymade/tailor' || pathname.startsWith('/api/readymade/tailor/'))) {
    return NextResponse.next()
  }
  if (session?.role !== 'fc') return NextResponse.next()
  if (session.teamRole === 'manager' && pathname === '/api/online-sku-master/catalogue' && request.method === 'GET') return NextResponse.next()

  const allowedAuthPaths = new Set(['/api/auth/login', '/api/auth/logout', '/api/auth/session', '/api/fc/readymade', '/api/barcode/lookup', '/api/barcode/stock', '/api/inventory/operations', '/api/inventory/incoming', '/api/inventory/store-units', '/api/inventory/units', '/api/inventory/units/bulk-register', '/api/purchase-invoices'])
  const isStaticAsset = /\.[a-z0-9]{2,8}$/i.test(pathname)
  // These handlers enforce live team sessions, store access and action-specific rights.
  if (['/api/fc/checkout', '/api/fc/orders', '/api/fc/customers', '/api/fc/drafts', '/api/fc/daily-report', '/api/fc/tailoring',
    '/api/fc/tailors', '/api/fc/tailoring-stock', '/api/fc/measurement-book', '/api/fc/stock-groups',
    '/api/fc/discounts', '/api/fc/discounts/quote', '/api/fc/discounts/sarees', '/api/fc/stock-insights', '/api/fc/draft-media',
    '/api/inventory/product-types', '/api/inventory/fabric-selling', '/api/inventory/price-guidance', '/api/marketing/contacts'].includes(pathname)) return NextResponse.next()
  if (pathname.startsWith('/api/fc/order-media/')) return NextResponse.next()
  if (allowedAuthPaths.has(pathname) || pathname === '/api/barcode/label-prices') return NextResponse.next()
  if (['/api/team/approvals', '/api/team/cash-counts'].includes(pathname)) return NextResponse.next()
  if (pathname.startsWith('/api/')) {
    return NextResponse.json({ error: 'This endpoint is not available to PoshakhFC users' }, { status: 403 })
  }
  if (pathname === '/' || pathname === '/scan' || pathname.startsWith('/report/') || pathname.startsWith('/_next/') || isStaticAsset) return NextResponse.next()
  return NextResponse.redirect(new URL('/', request.url))
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sb-storage/).*)'],
}