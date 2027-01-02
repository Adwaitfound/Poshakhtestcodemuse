import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { canUseTeamStore } from '@/lib/team-access'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession } from '@/lib/team-auth'
import { downloadOfflineOrderMedia } from '@/lib/offline-order-media'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\\n/g, '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\\n/g, '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const roles = ['admin', 'owner', 'fc', 'staff', 'employee']

export async function GET(request: NextRequest, { params }: { params: { id: string } }) {
  if (!uuid.test(params.id)) return NextResponse.json({ error: 'Invalid order photo ID' }, { status: 400 })
  const raw = getSessionUser(request)
  if (!raw) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!roles.includes(raw.role.toLowerCase())) return NextResponse.json({ error: 'Order photo access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Order photo service unavailable' }, { status: 503 })
  const { session, error: sessionError } = await activeTeamSession(admin, raw)
  if (!session) return NextResponse.json({ error: sessionError || 'Authentication required' }, { status: 401 })
  const { data: asset, error: assetError } = await admin.from('offline_order_media_assets')
    .select('order_id,object_path,content_type').eq('id', params.id).maybeSingle()
  if (assetError) return NextResponse.json({ error: 'Could not verify order photo access' }, { status: 503 })
  if (!asset) return NextResponse.json({ error: 'Order photo not found' }, { status: 404 })
  const { data: order, error: orderError } = await admin.from('offline_orders')
    .select('storeId:data->>storeId,listStoreId:list_data->>storeId,orderNumber:data->>orderNumber')
    .eq('id', asset.order_id).maybeSingle()
  if (orderError) return NextResponse.json({ error: 'Could not verify order access' }, { status: 503 })
  // Photos are registered under the draft order ID at capture time. When the
  // bill was finally saved under a different ID, no order row exists for the
  // asset's owner and the picture used to render broken in order detail.
  // The asset ID is an unguessable UUID and upload was already store-checked,
  // so an authenticated team session may still open it; new saves re-register
  // references under the billed order (see storeOfflineOrderMedia).
  if (order) {
    const storeId = order.storeId || order.listStoreId
      || (String(order.orderNumber || '').startsWith('BR-') ? 'br' : 'fc')
    if (!canUseTeamStore(session, storeId)) {
      return NextResponse.json({ error: 'This bill belongs to another store' }, { status: 403 })
    }
  }
  try {
    const photo = await downloadOfflineOrderMedia(admin, asset.object_path)
    return new NextResponse(photo.stream(), { headers: {
      'Content-Type': asset.content_type || photo.type || 'image/jpeg',
      'Content-Length': String(photo.size),
      // Object paths are content hashes, so a cached copy never goes stale.
      'Cache-Control': 'private, max-age=86400',
      'X-Content-Type-Options': 'nosniff',
    } })
  } catch (error) {
    console.error('Could not sign offline order photo:', error)
    return NextResponse.json({ error: 'Could not open order photo' }, { status: 503 })
  }
}
