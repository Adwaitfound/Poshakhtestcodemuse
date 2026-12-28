import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getTailorFloorUser } from '../access'
import { readTailorProductImages } from '@/lib/tailor-product-images-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'staff'].includes(user.role)) return NextResponse.json({ error: 'Tailor Floor access required' }, { status: 403 })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  if (!url || !key) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 503 })
  try {
    const admin = createClient(url, key, { auth: { persistSession: false } })
    return NextResponse.json(await readTailorProductImages(admin), { headers: { 'Cache-Control': 'private, no-store' } })
  } catch {
    return NextResponse.json({ error: 'Unable to read product images.' }, { status: 502 })
  }
}
