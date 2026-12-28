import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canManageOfflineOperations, operationsRpcRole } from '@/lib/team-access'
import { validVariationPhoto } from '@/lib/offline-colour-stock'
import { activeTeamSession } from '@/lib/team-auth'
import { canUseTeamStore } from '@/lib/team-access'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const migrationError = 'Product variation setup is pending. Apply the product variation purchase defaults migration. No stock was changed.'

export async function GET(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!['admin', 'owner', 'fc'].includes(user.role)) return NextResponse.json({ error: 'Offline inventory access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const store = request.nextUrl.searchParams.get('storeId')
  if (store !== 'fc' && store !== 'br') return NextResponse.json({ error: 'Choose FC or BR' }, { status: 400 })
  const live = await activeTeamSession(admin, user)
  if (!live.session) return NextResponse.json({ error: live.error || 'Sign in again' }, { status: 401 })
  if (!canUseTeamStore(live.session, store)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  const canViewPurchase = ['admin', 'owner'].includes(live.session.role)
  const fields = `id,store_id,name,selling_price,notes,image_url,version,item_type${canViewPurchase ? ',purchase_invoice_id,purchase_unit_cost' : ''}`
  const { data, error } = await admin.from('offline_stock_groups').select(fields).eq('store_id', store).order('name')
  if (error) return NextResponse.json({ error: ['PGRST205', 'PGRST204', '42P01', '42703'].includes(error.code) ? migrationError : error.message }, { status: 503 })
  return NextResponse.json({ groups: data || [] }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!canManageOfflineOperations(user)) return NextResponse.json({ error: 'Manager access required' }, { status: 403 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  let body
  const live = await activeTeamSession(admin, user)
  if (!live.session) return NextResponse.json({ error: live.error }, { status: 401 })
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  if (!body || !uuid.test(body.id || '') || !['fc', 'br'].includes(body.storeId)
    || typeof body.name !== 'string' || !body.name.trim() || body.name.trim().length > 120
    || typeof body.sellingPrice !== 'number' || !Number.isFinite(body.sellingPrice) || body.sellingPrice <= 0
    || typeof body.itemType !== 'string' || !body.itemType.trim() || body.itemType.trim().length > 60
    || (body.version !== null && body.version !== undefined && (!Number.isInteger(body.version) || body.version < 1))
    || (body.notes !== undefined && (typeof body.notes !== 'string' || body.notes.length > 2000))
    || (body.imageUrl !== undefined && (typeof body.imageUrl !== 'string' || body.imageUrl.length > 2000000))
    || !Array.isArray(body.members) || !body.members.length || body.members.length > 100) {
    return NextResponse.json({ error: 'Provide a valid product, category, price and 1 to 100 variations' }, { status: 400 })
  }
  if (!canUseTeamStore(live.session, body.storeId)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  if (Object.prototype.hasOwnProperty.call(body, 'purchase')) {
    if (!['admin', 'owner'].includes(live.session.role)) return NextResponse.json({ error: 'Only administrators can change purchase details' }, { status: 403 })
    const purchase = body.purchase
    if (!purchase || typeof purchase !== 'object' || Array.isArray(purchase)
      || Object.keys(purchase).some(key => !['invoiceId', 'unitCost'].includes(key))
      || !(purchase.invoiceId === null || (typeof purchase.invoiceId === 'string' && uuid.test(purchase.invoiceId)))
      || !(purchase.unitCost === null || (typeof purchase.unitCost === 'number' && Number.isFinite(purchase.unitCost)
        && purchase.unitCost >= 0 && purchase.unitCost <= 10000000 && Math.abs(Math.round(purchase.unitCost * 100) - purchase.unitCost * 100) < 1e-7))
      || (purchase.invoiceId === null && purchase.unitCost !== null)) {
      return NextResponse.json({ error: 'Choose a valid purchase invoice and cost' }, { status: 400 })
    }
  }
  if (Object.prototype.hasOwnProperty.call(body, 'opening')) {
    if (!['admin', 'owner'].includes(live.session.role)) return NextResponse.json({ error: 'Only administrators can record opening stock here' }, { status: 403 })
    if (!Array.isArray(body.opening) || body.opening.length > 100) return NextResponse.json({ error: 'Provide valid opening stock' }, { status: 400 })
  }
  const { data: categories, error: categoryError } = await admin.from('product_types').select('name').order('name')
  if (categoryError) return NextResponse.json({
    error: ['PGRST205', '42P01'].includes(categoryError.code) ? migrationError : categoryError.message,
  }, { status: 503 })
  const itemType = (categories || []).find(category =>
    String(category.name).trim().toLowerCase() === body.itemType.trim().toLowerCase()
  )?.name
  if (!itemType) return NextResponse.json({ error: 'Choose a product category from the shared product type list' }, { status: 400 })
  const ids = new Set<string>()
  const colours = new Set<string>()
  for (const member of body.members) {
    if (!member || !uuid.test(member.id || '') || typeof member.colourName !== 'string'
      || !member.colourName.trim() || member.colourName.trim().length > 60 || ids.has(member.id)
      || colours.has(member.colourName.trim().toLowerCase())
      || (member.isNew !== undefined && typeof member.isNew !== 'boolean')
      || (Object.prototype.hasOwnProperty.call(member, 'imageUrl') && !validVariationPhoto(member.imageUrl))
      || (member.sizes !== undefined && (!Array.isArray(member.sizes) || member.sizes.length > 20
        || member.sizes.some((size: unknown) => typeof size !== 'string' || !size.trim() || size.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(size.trim()))
        || new Set(member.sizes.map((size: string) => size.trim().toLowerCase())).size !== member.sizes.length))
      || (member.sellingPriceOverride != null && (typeof member.sellingPriceOverride !== 'number'
        || !Number.isFinite(member.sellingPriceOverride) || member.sellingPriceOverride <= 0))) {
      return NextResponse.json({ error: 'Each variation needs a unique item, name and valid price' }, { status: 400 })
    }
    ids.add(member.id)
    colours.add(member.colourName.trim().toLowerCase())
  }
  const { data, error } = await admin.rpc('save_offline_product_group_purchase', {
    p_id: body.id, p_store: body.storeId, p_name: body.name.trim(), p_price: body.sellingPrice,
    p_notes: body.notes || '', p_image: body.imageUrl || '', p_members: body.members,
    p_expected_version: body.version ?? null, p_actor: live.session.name, p_role: operationsRpcRole(live.session),
    p_item_type: itemType, p_purchase: body.purchase ?? null, p_opening: body.opening ?? [],
  })
  if (error) return NextResponse.json({ error: error.code === 'PGRST202' ? migrationError : error.code === '23505' ? 'A product group with this name already exists in this store' : error.message }, { status: error.code === 'PGRST202' ? 503 : 409 })
  if (!['admin', 'owner'].includes(live.session.role) && data?.group) {
    const { purchase_invoice_id, purchase_unit_cost, ...group } = data.group
    return NextResponse.json({ group, units: [] })
  }
  return NextResponse.json(data)
}
