import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getTailorFloorUser } from '../../access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

export async function GET(request: NextRequest) {
  const user = await getTailorFloorUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'staff'].includes(user.role)) return NextResponse.json({ error: 'Tailor Floor access required' }, { status: 403 })
  const productId = request.nextUrl.searchParams.get('productId')?.trim()
  if (!productId || productId.length > 100) return new NextResponse(null, { status: 400 })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\\n/g, '').trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.replace(/\\n/g, '').trim()
  if (!url || !key) return new NextResponse(null, { status: 503 })

  const admin = createClient(url, key, { auth: { persistSession: false } })
  const { data, error } = await admin.from('fabrics').select('imageUrl').eq('id', productId).in('type', ['outfit', 'fabric']).maybeSingle()
  if (error) return new NextResponse(null, { status: 502 })
  const image = typeof data?.imageUrl === 'string' ? data.imageUrl.trim() : ''
  if (!image) return new NextResponse(null, { status: 404 })

  const encoded = image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,([\s\S]+)$/)
  if (encoded && ['image/png', 'image/jpeg', 'image/webp'].includes(encoded[1]) && encoded[2].length <= 2_800_000) {
    return new NextResponse(Buffer.from(encoded[2], 'base64'), { headers: { 'Content-Type': encoded[1], 'Cache-Control': 'private, max-age=3600' } })
  }
  try {
    const remote = image.startsWith('/') && !image.startsWith('//')
      ? new URL(image, request.nextUrl.origin)
      : new URL(image)
    if ((remote.origin !== request.nextUrl.origin && remote.protocol !== 'https:') || remote.username || remote.password) {
      return new NextResponse(null, { status: 404 })
    }
    // supabase.co is blocked on some Indian networks; serve storage via the same-origin rewrite.
    const storage = remote.href.match(/^https:\/\/rhlwcjfryuivtlbrgnae\.supabase\.co\/storage\/v1\/object\/public\/(.+)$/)
    if (storage) return NextResponse.redirect(new URL(`/sb-storage/${storage[1]}`, request.nextUrl.origin), { headers: { 'Cache-Control': 'private, max-age=3600' } })
    return NextResponse.redirect(remote, { headers: { 'Cache-Control': 'private, max-age=3600' } })
  } catch {
    return new NextResponse(null, { status: 404 })
  }
}