import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/server-auth'
import { teamAdminClient } from '@/lib/team-server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function text(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function quantity(value: unknown): number | null {
  if ((typeof value !== 'string' && typeof value !== 'number') || String(value).trim() === '') return null
  const parsed = Number(value)
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null
}

export async function GET(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner'].includes(user.role)) return NextResponse.json({ error: 'Administrator access required' }, { status: 403 })
  const admin = teamAdminClient()
  if (!admin) return NextResponse.json({ error: 'Inventory service is not configured' }, { status: 503 })

  const items = []
  const pageSize = 100
  for (let offset = 0; ; offset += pageSize) {
    const { data, error } = await admin.from('fabrics').select('id,data')
      .or('name.is.null,name.eq.').order('id').range(offset, offset + pageSize - 1)
    if (error) return NextResponse.json({ error: 'Could not load historical products. Please retry.' }, { status: 502 })
    for (const row of data || []) {
      const saved = row.data && typeof row.data === 'object' && !Array.isArray(row.data) ? row.data as Record<string, unknown> : {}
      const sizes = saved.stockBreakdown && typeof saved.stockBreakdown === 'object' && !Array.isArray(saved.stockBreakdown)
        ? Object.entries(saved.stockBreakdown).flatMap(([size, value]) => {
          const recorded = quantity(value)
          return recorded === null ? [] : [{ size, quantity: recorded }]
        }) : []
      const image = text(saved.imageUrl)
      items.push({
        id: row.id,
        name: text(saved.name),
        type: text(saved.type),
        sku: text(saved.sku),
        updatedAt: text(saved.updatedAt),
        metres: quantity(saved.currentLength),
        unit: text(saved.unit),
        sizes,
        image: image && image.length <= 1_000_000 && /^data:image\/(?:jpeg|png|webp|gif);base64,[a-z0-9+/=]+$/i.test(image) ? image : null,
      })
    }
    if (!data || data.length < pageSize) break
  }
  return NextResponse.json({ items }, { headers: { 'Cache-Control': 'private, no-store' } })
}
