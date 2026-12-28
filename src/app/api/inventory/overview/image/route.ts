import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const serviceKey = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && serviceKey ? createClient(url, serviceKey, { auth: { persistSession: false } }) : null

const text = (value: unknown) => String(value ?? '').trim()

function imageResponse(value: unknown, request: NextRequest): NextResponse | null {
  const image = text(value)
  if (!image) return null
  const dataImage = image.match(/^data:(image\/[a-zA-Z0-9.+-]+);base64,(.+)$/s)
  if (dataImage) {
    return new NextResponse(Buffer.from(dataImage[2], 'base64'), {
      headers: { 'Content-Type': dataImage[1], 'Cache-Control': 'private, max-age=3600' },
    })
  }
  try {
    return NextResponse.redirect(new URL(image, request.url))
  } catch {
    return null
  }
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner'].includes(session.role.toLowerCase())) return NextResponse.json({ error: 'Admin access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service is not configured' }, { status: 503 })

  const type = text(request.nextUrl.searchParams.get('type')).toLowerCase()
  if (!['online', 'fc', 'br', 'fba'].includes(type)) return NextResponse.json({ error: 'Invalid location type' }, { status: 400 })
  const id = text(request.nextUrl.searchParams.get('id'))
  const productId = text(request.nextUrl.searchParams.get('productId'))
  let image: unknown = null

  if (type === 'online' && id) {
    const { data } = await admin.from('fabrics').select('imageUrl').eq('id', id).maybeSingle()
    image = data?.imageUrl
  } else if ((type === 'fc' || type === 'br') && id) {
    const { data } = await admin.from('fc_fabrics').select('imageUrl:data->>imageUrl').eq('store_id', type).eq('id', id).maybeSingle()
    image = data?.imageUrl
  } else if (type === 'fba' && id) {
    const { data } = await admin.from('fba_inventory').select('imageUrl:data->>imageUrl').eq('id', id).maybeSingle()
    image = data?.imageUrl
  }

  if (!image && productId) {
    const { data } = await admin.from('fabrics').select('imageUrl').eq('id', productId).maybeSingle()
    image = data?.imageUrl
  }
  return imageResponse(image, request) || new NextResponse(null, { status: 404 })
}