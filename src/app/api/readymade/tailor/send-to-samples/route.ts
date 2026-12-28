import { NextRequest, NextResponse } from 'next/server'
import { getTailorFloorUser, requireSameOrigin } from '../access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

function photoFromDataUrl(value: unknown) {
  const match = typeof value === 'string' ? /^data:image\/(jpeg|png);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value) : null
  return match ? { type: `image/${match[1]}`, extension: match[1] === 'png' ? 'png' : 'jpg', bytes: Buffer.from(match[2], 'base64') } : null
}

export async function POST(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (user.role !== 'admin') return NextResponse.json({ error: 'Only admins can send work to Samples' }, { status: 403 })
  const originDenied = requireSameOrigin(request)
  if (originDenied) return originDenied
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  if (!url || !key) return NextResponse.json({ error: 'Missing Supabase configuration' }, { status: 500 })
  const auth = { apikey: key, Authorization: `Bearer ${key}` }

  const body = await request.json().catch(() => null) as { id?: unknown } | null
  const id = typeof body?.id === 'string' ? body.id.trim() : ''
  if (!/^[A-Za-z0-9_-]{1,120}$/.test(id)) return NextResponse.json({ error: 'Invalid entry ID' }, { status: 400 })

  try {
    const lookup = await fetch(`${url}/rest/v1/tailor_floor_documents?select=data&collection_name=eq.ledger&document_id=eq.${encodeURIComponent(id)}`, {
      headers: auth, cache: 'no-store', signal: AbortSignal.timeout(10000),
    })
    if (!lookup.ok) throw new Error(await lookup.text())
    const [row] = await lookup.json() as Array<{ data?: { imageUrls?: Record<string, unknown> } }>
    if (!row) return NextResponse.json({ error: 'Ledger entry not found' }, { status: 404 })

    // The sample card uses the QC chest photo as a normal storage image instead of inline data.
    let imageUrl: string | null = null
    const chest = row.data?.imageUrls?.chest
    const photo = photoFromDataUrl(chest)
    if (photo) {
      const path = `tailor-samples/${id}.${photo.extension}`
      const upload = await fetch(`${url}/storage/v1/object/images/${path}`, {
        method: 'POST',
        headers: { ...auth, 'Content-Type': photo.type, 'x-upsert': 'true' },
        body: photo.bytes,
        signal: AbortSignal.timeout(15000),
      })
      if (upload.ok) imageUrl = `${url}/storage/v1/object/public/images/${path}`
    } else if (typeof chest === 'string' && /^https:\/\/\S+$/.test(chest) && chest.length <= 4096) {
      imageUrl = chest
    }

    const result = await fetch(`${url}/rest/v1/rpc/tailor_send_to_samples`, {
      method: 'POST',
      headers: { ...auth, 'Content-Type': 'application/json' },
      body: JSON.stringify({ p_id: id, p_image_url: imageUrl, p_actor: user.name || 'Workspace' }),
      cache: 'no-store',
      signal: AbortSignal.timeout(15000),
    })
    const payload = await result.json().catch(() => ({}))
    if (!result.ok) {
      const missing = payload.code === 'PGRST202' || /function .*tailor_send_to_samples/i.test(String(payload.message || ''))
      return NextResponse.json({
        error: missing ? 'Apply migration 20261222060000_tailor_send_to_samples.sql first. Nothing was changed.' : String(payload.message || payload.details || 'Could not send to Samples'),
      }, { status: missing ? 503 : 409 })
    }
    const document = { ...payload }
    delete document.imageUrls
    return NextResponse.json({ document })
  } catch (error) {
    return NextResponse.json({ error: (error as Error).message || 'Could not send to Samples' }, { status: 502 })
  }
}
