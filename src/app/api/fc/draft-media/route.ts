import { NextRequest, NextResponse } from 'next/server'
import { teamRequestContext, teamFail } from '@/lib/team-server'
import { canUseTeamStore } from '@/lib/team-access'
import { storeOfflineOrderMedia } from '@/lib/offline-order-media'

export const dynamic = 'force-dynamic'
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

// Upload checkout photos to Storage at capture time and return small
// /api/fc/order-media/<id> references, so draft autosaves never resend
// multi-MB base64 images inside the draft JSON (30 Dec Disk-IO outage).
export async function POST(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  let body: { orderId?: unknown; storeId?: unknown; images?: unknown }
  try {
    const raw = await request.text()
    if (Buffer.byteLength(raw) > 8 * 1024 * 1024) return teamFail('Photos exceed 8MB. Crop the reference and try again.', 413)
    body = JSON.parse(raw)
  } catch { return teamFail('Invalid JSON') }
  if (!uuid.test(String(body.orderId || '')) || !['fc', 'br'].includes(String(body.storeId || ''))
    || !canUseTeamStore(context.session!, String(body.storeId))
    || !Array.isArray(body.images) || !body.images.length || body.images.length > 4
    || body.images.some(image => typeof image !== 'string' || image.length > 2_000_000)) {
    return teamFail('Choose up to four compressed photos for an accessible store')
  }
  try {
    const images = await storeOfflineOrderMedia(context.admin!, String(body.orderId), body.images)
    return NextResponse.json({ images }, { headers: { 'Cache-Control': 'private, no-store' } })
  } catch (error) {
    return teamFail(error instanceof Error ? error.message : 'Could not store photos', 503)
  }
}
