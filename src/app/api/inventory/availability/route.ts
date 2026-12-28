import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'

export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'staff'].includes(user.role)) return NextResponse.json({ error: 'Inventory access required' }, { status: 403 })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  if (!url || !key) return NextResponse.json({ error: 'Inventory configuration unavailable' }, { status: 503 })
  const admin = createClient(url, key, { auth: { persistSession: false } })
  const { data, error } = await admin.rpc('tailor_stock_availability')
  if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? 'Stock commitment migration is required' : error.message }, { status: 503 })
  return NextResponse.json({ products: data, checkedAt: new Date().toISOString() }, { headers: { 'Cache-Control': 'no-store' } })
}