import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { indiaDate } from '@/lib/offline-order-dates'
import { uploadStoreSales } from '@/lib/meta-store-sales-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Nightly Vercel cron: uploads the last 7 days so bills entered late are still picked up; already-uploaded bills are skipped.
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim()
  const provided = request.headers.get('authorization')?.replace(/^Bearer\s+/i, '').trim() || request.headers.get('x-cron-secret')?.trim()
  if (!secret || provided !== secret) return NextResponse.json({ ok: false, error: 'Unauthorized' }, { status: 401 })
  if (process.env.META_STORE_SALES_AUTO_SYNC?.trim() === 'off') return NextResponse.json({ ok: true, skipped: 'Auto-sync is turned off' })
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
  if (!url || !key) return NextResponse.json({ ok: false, error: 'Database unavailable' }, { status: 503 })
  const admin = createClient(url, key, { auth: { persistSession: false } })
  try {
    const result = await uploadStoreSales(admin, {
      since: indiaDate(new Date(Date.now() - 7 * 86400000)), until: indiaDate(),
      actor: { name: 'Nightly auto-sync', role: 'system' },
    })
    return NextResponse.json({ ok: true, sent: result.sent, received: result.received })
  } catch (error) {
    console.error('Meta store sales auto-sync failed', { message: error instanceof Error ? error.message : 'Unknown' })
    return NextResponse.json({ ok: false, error: error instanceof Error ? error.message : 'Sync failed' }, { status: 500 })
  }
}
