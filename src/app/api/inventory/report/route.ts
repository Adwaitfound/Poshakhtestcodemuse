import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null
const SOURCE_TABLES = ['fabrics', 'fc_fabrics', 'fc_store_stock', 'franchise_stock', 'fba_inventory', 'inventory_units'] as const

function errorResponse(message: string, status = 400) {
  return NextResponse.json({ error: message }, { status })
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return errorResponse('Authentication required', 401)
  if (!['admin', 'owner'].includes(session.role.toLowerCase())) return errorResponse('Admin access required', 403)
  if (!admin) return errorResponse('Inventory service is not configured', 503)

  const results: Array<{ table: string; rowCount: number | null; error?: string }> = []
  for (const table of SOURCE_TABLES) {
    const { count, error } = await admin.from(table).select('*', { count: 'exact', head: true })
    results.push({ table, rowCount: count, ...(error ? { error: error.message } : {}) })
  }

  const { data: unitsByLocation, error: unitsError } = await admin
    .from('inventory_units')
    .select('location_type, location_id, location_name, status')
    .limit(10000)
  if (unitsError) return errorResponse(unitsError.message, 500)

  const locationCounts = new Map<string, { locationType: string; locationId: string | null; locationName: string | null; count: number }>()
  for (const unit of unitsByLocation || []) {
    const key = `${unit.location_type || 'unknown'}:${unit.location_id || ''}:${unit.location_name || ''}`
    const current = locationCounts.get(key) || {
      locationType: unit.location_type || 'unknown',
      locationId: unit.location_id || null,
      locationName: unit.location_name || null,
      count: 0,
    }
    current.count += 1
    locationCounts.set(key, current)
  }

  return NextResponse.json({
    generatedAt: new Date().toISOString(),
    mode: 'read_only',
    sourceTables: results,
    physicalUnits: {
      total: (unitsByLocation || []).length,
      locations: Array.from(locationCounts.values()),
      note: (unitsByLocation || []).length >= 10000 ? 'Physical-unit location results are capped at 10,000 rows.' : undefined,
    },
    nextStep: 'Review the unit/product discrepancies, then use the shared physical-label workflow and universal stock operations. Do not infer physical locations from aggregate quantities.',
  })
}
