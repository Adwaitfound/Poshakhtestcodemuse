import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { canManageOfflineOperations, canManageOperations, canUseTeamStore, operationsRpcRole } from '@/lib/team-access'
import { activeTeamSession } from '@/lib/team-auth'
import { operationsView } from '@/lib/operations-data'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const migrationError = 'Shared product types are not set up yet. Apply the shared product categories migration.'

function isMissingRegistry(error: { code?: string } | null) {
  return error?.code === 'PGRST205' || error?.code === '42P01'
}

export async function GET(request: NextRequest) {
  if (!getSessionUser(request)) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const { data, error } = await admin.from('product_types').select('id,name').order('name')
  if (error) return NextResponse.json({ error: isMissingRegistry(error) ? migrationError : error.message }, { status: 503 })
  return NextResponse.json({ types: data || [] }, { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!canManageOfflineOperations(user)) {
    return NextResponse.json({ error: 'Administrator access required' }, { status: 403 })
  }

  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const live = await activeTeamSession(admin, user)
  if (!live.session) return NextResponse.json({ error: live.error }, { status: 401 })

  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const name = body && typeof body === 'object' && !Array.isArray(body)
    ? (body as { name?: unknown }).name
    : undefined
  if (typeof name !== 'string' || !name.trim() || name.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(name)) {
    return NextResponse.json({ error: 'Product type name must be 1 to 60 characters' }, { status: 400 })
  }
  const trimmed = name.trim()

  const { data: existing, error: readError } = await admin.from('product_types').select('id,name').order('name')
  if (readError) return NextResponse.json({ error: isMissingRegistry(readError) ? migrationError : readError.message }, { status: 503 })
  const duplicate = (existing || []).find(type => String(type.name).trim().toLowerCase() === trimmed.toLowerCase())
  if (duplicate) return NextResponse.json({ type: duplicate }, { headers: { 'Cache-Control': 'private, no-store' } })

  const { data, error } = await admin.from('product_types').insert({ name: trimmed }).select('id,name').single()
  if (!error && data) return NextResponse.json({ type: data }, { status: 201, headers: { 'Cache-Control': 'private, no-store' } })
  if (error?.code === '23505') {
    const { data: raced, error: retryError } = await admin.from('product_types').select('id,name').order('name')
    const matching = (raced || []).find(type => String(type.name).trim().toLowerCase() === trimmed.toLowerCase())
    if (matching) return NextResponse.json({ type: matching }, { headers: { 'Cache-Control': 'private, no-store' } })
    return NextResponse.json({ error: retryError?.message || 'A product type with this name already exists' }, { status: 409 })
  }
  return NextResponse.json({ error: error && isMissingRegistry(error) ? migrationError : error?.message || 'Could not save product type' }, {
    status: error && isMissingRegistry(error) ? 503 : 500,
  })
}

export async function PATCH(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!canManageOfflineOperations(user)) {
    return NextResponse.json({ error: 'Administrator access required' }, { status: 403 })
  }
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const live = await activeTeamSession(admin, user)
  if (!live.session) return NextResponse.json({ error: live.error }, { status: 401 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return NextResponse.json({ error: 'Provide a product, store and product type' }, { status: 400 })
  }
  const { productId, storeId, name, expectedType, expectedVersion } = body as Record<string, unknown>
  if (typeof productId !== 'string' || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(productId)
    || typeof storeId !== 'string' || !['fc', 'br'].includes(storeId)
    || typeof name !== 'string' || !name.trim() || name.trim().length > 60 || /[\u0000-\u001f\u007f]/.test(name)
    || typeof expectedType !== 'string' || !expectedType.trim() || expectedType.length > 60
    || (expectedVersion != null && (typeof expectedVersion !== 'number' || !Number.isSafeInteger(expectedVersion) || expectedVersion < 1))) {
    return NextResponse.json({ error: 'Provide a valid product, store and product type' }, { status: 400 })
  }
  if (!canUseTeamStore(live.session, storeId)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  const { data, error } = await admin.rpc('set_offline_product_category', {
    p_id: productId, p_store: storeId, p_category: name.trim(), p_expected_type: expectedType,
    p_expected_version: expectedVersion ?? null, p_actor: user.name, p_role: operationsRpcRole(user).toLowerCase(),
  })
  if (error) return NextResponse.json({
    error: error.code === 'PGRST202' ? 'Product type editing is not set up yet. Apply the stock editing and sizes migration.' : error.message,
  }, { status: error.code === 'PGRST202' ? 503 : 409 })
  return NextResponse.json(operationsView(data, live.session), { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function DELETE(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) return NextResponse.json({ error: 'Authentication required' }, { status: 401 })
  if (!canManageOperations(user)) {
    return NextResponse.json({ error: 'Administrator access required' }, { status: 403 })
  }
  if (!admin) return NextResponse.json({ error: 'Inventory service unavailable' }, { status: 503 })
  const live = await activeTeamSession(admin, user)
  if (!live.session) return NextResponse.json({ error: live.error }, { status: 401 })
  let body: unknown
  try { body = await request.json() } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  const fields = body && typeof body === 'object' && !Array.isArray(body) ? body as Record<string, unknown> : null
  const validName = (name: unknown): name is string => typeof name === 'string'
    && name.trim().length > 0 && name.trim().length <= 60 && !/[\u0000-\u001f\u007f]/.test(name)
  if (!fields || !validName(fields.name) || (fields.replacement != null && !validName(fields.replacement))) {
    return NextResponse.json({ error: 'Choose the product type to remove and a valid replacement, if needed' }, { status: 400 })
  }
  const { data, error } = await admin.rpc('remove_product_type', {
    p_name: fields.name.trim(), p_replacement: typeof fields.replacement === 'string' ? fields.replacement.trim() : null,
    p_actor: user.name, p_role: operationsRpcRole(user).toLowerCase(),
  })
  if (error) return NextResponse.json({
    error: error.code === 'PGRST202' ? 'Product type removal is not set up yet. Apply the product type removal migration.' : error.message,
  }, { status: error.code === 'PGRST202' ? 503 : 409 })
  return NextResponse.json(operationsView(data, live.session), { headers: { 'Cache-Control': 'private, no-store' } })
}
