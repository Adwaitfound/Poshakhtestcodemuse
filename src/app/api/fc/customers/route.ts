import { NextRequest, NextResponse } from 'next/server'
import { normalizeTailoringOrder, protectOfflineCosts, enrichTailoringReferences } from '../_server/tailoring-order'
import { createClient } from '@supabase/supabase-js'
import { canManageOfflineOperations, canUseTeamStore, isBrOnlyStaff, operationsRpcRole } from '@/lib/team-access'
import { customerBelongsToStore, customerWithVisibleOrderHistory, sharedCustomerIdentity, sharedCustomerStore } from '@/lib/shared-customer-identity'
import { getSessionUser } from '@/lib/server-auth'
import { activeTeamSession, logTeamActivity } from '@/lib/team-auth'
import { validOfflineCustomerId } from '@/lib/offline-customer-id'
import { customerWithOrderMeasurementProfiles, orderMeasurementSources } from '@/lib/unified-checkout'
import { withCurrentCustomerNames } from '@/lib/offline-customer-names'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const admin = url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const validId = (value: unknown) => typeof value === 'string' && value.trim().length > 0 && value.length <= 200
const allowed = ['admin', 'owner', 'fc', 'staff', 'employee']

async function authorize(request: NextRequest) {
  const raw = getSessionUser(request)
  if (!raw) return { response: NextResponse.json({ error: 'Authentication required' }, { status: 401 }) }
  if (!allowed.includes(raw.role.toLowerCase())) return { response: NextResponse.json({ error: 'Customer access required' }, { status: 403 }) }
  if (!admin) return { response: NextResponse.json({ error: 'Customer service unavailable' }, { status: 503 }) }
  const live = await activeTeamSession(admin, raw)
  if (!live.session) return { response: NextResponse.json({ error: live.error || 'Authentication required' }, { status: 401 }) }
  return { session: live.session }
}

export async function GET(request: NextRequest) {
  const access = await authorize(request)
  if (access.response) return access.response
  const sharedStore = sharedCustomerStore(access.session)
  if (request.nextUrl.searchParams.get('directory') === '1') {
    if (!sharedStore) return NextResponse.json({ error: 'Shared customer directory is not available to this account' }, { status: 403 })
    const customers = []
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await admin!.from('offline_customers').select('id,data,created_at').order('id').range(offset, offset + 999)
      if (error || !data) return NextResponse.json({ error: 'Could not load customer directory. Please retry.' }, { status: 503 })
      customers.push(...data.map(row => ({ id: row.id, created_at: row.created_at, data: customerBelongsToStore(row.data || {}, sharedStore)
        ? customerWithVisibleOrderHistory(row.data || {}, sharedStore, new Set())
        : sharedCustomerIdentity(row.data || {}) })))
      if (data.length < 1000) break
    }
    return NextResponse.json(protectOfflineCosts({ customers }, access.session!), { headers: { 'Cache-Control': 'private, no-store' } })
  }
  const customerId = request.nextUrl.searchParams.get('customerId') || ''
  if (!validOfflineCustomerId(customerId)) return NextResponse.json({ error: 'Valid customer ID required' }, { status: 400 })
  const { data: customerRow, error: customerError } = await admin!.from('offline_customers').select('id,data').eq('id', customerId).maybeSingle()
  if (customerError) return NextResponse.json({ error: 'Could not load customer. Please retry.' }, { status: 503 })
  if (!customerRow) return NextResponse.json({ error: 'Customer not found' }, { status: 404 })
  const storeTags = Array.isArray(customerRow.data?.storeTags) ? customerRow.data.storeTags : [customerRow.data?.createdFromStore || 'fc']
  const sharedIdentityOnly = !!sharedStore && !customerBelongsToStore(customerRow.data || {}, sharedStore)
  if (!sharedIdentityOnly && !(sharedStore && customerBelongsToStore(customerRow.data || {}, sharedStore))
    && !storeTags.some((store: string) => canUseTeamStore(access.session!, store))) {
    return NextResponse.json({ error: 'This customer belongs to another store' }, { status: 403 })
  }
  const orders = []
  const measurementOrders = []
  let hasOtherStoreOrders = false
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin!.from('offline_orders').select('id,data,created_at')
      .eq('list_data->>customerId', customerId).order('created_at', { ascending: false }).range(offset, offset + 499)
    if (error) return NextResponse.json({ error: 'Could not load customer bills. Please retry.' }, { status: 503 })
    for (const row of data || []) {
      if (sharedStore && (row.data?.storeId || 'fc') !== sharedStore) hasOtherStoreOrders = true
      if (!canUseTeamStore(access.session!, row.data?.storeId || 'fc')) continue
      orders.push(normalizeTailoringOrder(row))
      measurementOrders.push(row)
    }
    if (!data || data.length < 500) break
  }
  const visibleCustomer = sharedIdentityOnly ? sharedCustomerIdentity(customerRow.data || {})
    : sharedStore ? customerWithVisibleOrderHistory(customerRow.data || {}, sharedStore, new Set(orders.map(order => order.id)), !hasOtherStoreOrders) : customerRow.data
  const savedMeasurementHistory = Array.isArray(visibleCustomer?.measurementHistory) ? visibleCustomer.measurementHistory : []
  const orderMeasurements = orders.flatMap((order: any) => (Array.isArray(order.garments) ? order.garments : [])
    .filter((job: any) => Object.values(job.measurements || {}).some(value => String(value).trim()) || job.measurementPhotos?.length)
    .map((job: any) => ({
      id: `${order.id}:${job.id}`, orderId: order.id, orderNumber: order.orderNumber, jobId: job.id,
      garmentType: job.type, measurements: job.measurements || {}, measurementUnit: job.measurementUnit || 'in',
      measurementPhotos: job.measurementPhotos || [], measurementsConfirmed: job.measurementsConfirmed,
      takenAt: order.orderDate || order.createdAt,
    })))
  const measurementHistory = savedMeasurementHistory.length ? savedMeasurementHistory : orderMeasurements
  return NextResponse.json(protectOfflineCosts({
    customer: customerWithOrderMeasurementProfiles({ ...visibleCustomer, id: customerRow.id }, measurementOrders),
    orders: withCurrentCustomerNames(await enrichTailoringReferences(admin!, orders, access.session!), [{ ...visibleCustomer, id: customerRow.id }]),
    measurementHistory,
    measurementSources: orderMeasurementSources(measurementOrders),
  }, access.session!), { headers: { 'Cache-Control': 'private, no-store' } })
}

export async function POST(request: NextRequest) {
  const access = await authorize(request)
  if (access.response) return access.response
  let body: any
  try {
    const raw = await request.text()
    if (Buffer.byteLength(raw, 'utf8') > 16 * 1024 * 1024) return NextResponse.json({ error: 'Request exceeds 16MB' }, { status: 413 })
    body = JSON.parse(raw)
  } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }) }
  if (!body || typeof body !== 'object' || Array.isArray(body) || !uuid.test(body.requestId || '')) {
    return NextResponse.json({ error: 'Valid request UUID required' }, { status: 400 })
  }
  if (!['create', 'update', 'measurement', 'link', 'payment', 'merge'].includes(body.action)) return NextResponse.json({ error: 'Invalid customer action' }, { status: 400 })
  if (body.action === 'merge') {
    const origin = request.headers.get('origin')
    const expectedOrigin = new URL(request.nextUrl.origin)
    const host = request.headers.get('host')
    const forwardedProtocol = request.headers.get('x-forwarded-proto')?.split(',')[0].trim()
    if (host) expectedOrigin.host = host
    if (forwardedProtocol === 'https' || forwardedProtocol === 'http') expectedOrigin.protocol = `${forwardedProtocol}:`
    if ((origin && origin !== expectedOrigin.origin) || request.headers.get('sec-fetch-site') === 'cross-site') {
      return NextResponse.json({ error: 'Same-origin request required' }, { status: 403 })
    }
    if (!['owner', 'admin'].includes(access.session!.role.toLowerCase())) {
      return NextResponse.json({ error: 'Only owners and administrators can merge customers' }, { status: 403 })
    }
    if (!validOfflineCustomerId(body.targetId) || !validOfflineCustomerId(body.sourceId)
      || body.targetId === body.sourceId || body.confirmed !== true
      || !Number.isSafeInteger(body.targetRevision) || body.targetRevision < 0
      || !Number.isSafeInteger(body.sourceRevision) || body.sourceRevision < 0
      || (body.targetUpdatedAt !== null && typeof body.targetUpdatedAt !== 'string')
      || (body.sourceUpdatedAt !== null && typeof body.sourceUpdatedAt !== 'string')) {
      return NextResponse.json({ error: 'Select two different customers and confirm their identity' }, { status: 400 })
    }
    const { data, error } = await admin!.rpc('merge_offline_customers', {
      p_request: body, p_actor: access.session!.name, p_role: access.session!.role.toLowerCase(),
    })
    if (error) return NextResponse.json({
      error: error.code === 'PGRST202' ? 'Customer merge setup is not installed. No customers were changed.' : error.message,
    }, { status: error.code === 'PGRST202' ? 503 : 409 })
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
  }
  if (body.action !== 'create' && !validOfflineCustomerId(body.customerId)) return NextResponse.json({ error: 'Valid customer ID required' }, { status: 400 })
  if (body.action === 'create' && !uuid.test(body.customerId || '')) return NextResponse.json({ error: 'A new stable customer UUID is required' }, { status: 400 })
  if (body.action === 'link' && !canManageOfflineOperations(access.session)) {
    return NextResponse.json({ error: 'Only administrators can link historical bills' }, { status: 403 })
  }
  if (body.action === 'create' && !['fc', 'br'].includes(body.storeId)) return NextResponse.json({ error: 'Choose FC or BR' }, { status: 400 })
  if (body.action === 'create' && !canUseTeamStore(access.session!, body.storeId)) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  if (body.action === 'link' && !validId(body.orderId)) return NextResponse.json({ error: 'Valid order ID required' }, { status: 400 })
  if (body.action === 'create' && (typeof body.name !== 'string' || !body.name.trim()
    || ('phone' in body && typeof body.phone !== 'string') || ('address' in body && typeof body.address !== 'string'))) {
    return NextResponse.json({ error: 'Name, phone and address must be valid text' }, { status: 400 })
  }
  if (body.action === 'update' && (!body.updates || typeof body.updates !== 'object' || Array.isArray(body.updates))) {
    return NextResponse.json({ error: 'Customer updates are required' }, { status: 400 })
  }
  if (body.action === 'measurement' && (!body.measurements || typeof body.measurements !== 'object'
    || Array.isArray(body.measurements) || !['in', 'cm'].includes(body.measurementUnit)
    || typeof body.garmentType !== 'string' || body.confirmed !== true
    || !Array.isArray(body.measurementPhotos))) {
    return NextResponse.json({ error: 'Confirmed measurements, units, garment type and photos are required' }, { status: 400 })
  }
  if ('expectedRevision' in body && !['string', 'number'].includes(typeof body.expectedRevision)) return NextResponse.json({ error: 'Invalid customer revision' }, { status: 400 })
  const writableStore = sharedCustomerStore(access.session)
  if (writableStore === 'fc' && !['create', 'payment'].includes(body.action)) {
    const { data: customer, error } = await admin!.from('offline_customers').select('data').eq('id', body.customerId).maybeSingle()
    if (error) return NextResponse.json({ error: 'Could not verify customer access' }, { status: 503 })
    if (!customer || !customerBelongsToStore(customer.data || {}, writableStore)) return NextResponse.json({ error: 'This customer belongs to another store' }, { status: 403 })
    if (body.action === 'update' && body.updates.createdFromStore && body.updates.createdFromStore !== writableStore) return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
  }
  if (isBrOnlyStaff(access.session) && body.action !== 'create') {
    const { data: customer, error } = await admin!.from('offline_customers').select('data').eq('id', body.customerId).maybeSingle()
    if (error) return NextResponse.json({ error: 'Could not verify customer access' }, { status: 503 })
    if (!customer || !customerBelongsToStore(customer.data || {}, 'br')) return NextResponse.json({ error: 'This customer belongs to another store' }, { status: 403 })
    if (body.action === 'update' && body.updates.createdFromStore && body.updates.createdFromStore !== 'br') return NextResponse.json({ error: 'This store is not available to this account' }, { status: 403 })
    if (body.action === 'link') {
      const { data: order, error: orderError } = await admin!.from('offline_orders').select('storeId:data->>storeId').eq('id', body.orderId).maybeSingle()
      if (orderError) return NextResponse.json({ error: 'Could not verify bill access' }, { status: 503 })
      if (!order || order.storeId !== 'br') return NextResponse.json({ error: 'This bill belongs to another store' }, { status: 403 })
    }
  }
  if (body.action === 'payment') {
    if (!Array.isArray(body.allocations) || body.allocations.length < 1 || body.allocations.length > 100
      || typeof body.amount !== 'number' || !Number.isFinite(body.amount) || body.amount <= 0
      || typeof body.paymentMode !== 'string' || !body.paymentMode.trim()) {
      return NextResponse.json({ error: 'Payment amount, mode and bill allocations are required' }, { status: 400 })
    }
    if (new Set(body.allocations.map((allocation: any) => allocation?.orderId)).size !== body.allocations.length
      || body.allocations.some((allocation: any) => !allocation || !uuid.test(allocation.orderId || '')
        || typeof allocation.amount !== 'number' || !Number.isFinite(allocation.amount) || allocation.amount <= 0
        || ('expectedRevision' in allocation && !['string', 'number'].includes(typeof allocation.expectedRevision)))) {
      return NextResponse.json({ error: 'Invalid bill payment allocation' }, { status: 400 })
    }
    for (const allocation of body.allocations) {
      const { data: order, error: orderError } = await admin!.from('offline_orders')
        .select('customerId:data->>customerId,storeId:data->>storeId').eq('id', allocation.orderId).maybeSingle()
      if (orderError) return NextResponse.json({ error: 'Could not verify bill access' }, { status: 503 })
      if (!order || order.customerId !== body.customerId) return NextResponse.json({ error: 'Every bill must belong to this customer' }, { status: 409 })
      if (!canUseTeamStore(access.session!, order.storeId || 'fc')) {
        return NextResponse.json({ error: 'A bill belongs to another store' }, { status: 403 })
      }
    }
    const { data, error } = await admin!.rpc('allocate_offline_customer_payment', {
      p_request: body, p_actor: access.session!.name, p_role: access.session!.role,
    })
    if (error) return NextResponse.json({
      error: error.code === 'PGRST202' ? 'Payment allocation setup is pending. No bill was changed.' : error.message,
    }, { status: error.code === 'PGRST202' ? 503 : 409 })
    if (access.session!.teamRole) await logTeamActivity(admin!, access.session!, 'customer_payment_allocated', {
      customerId: body.customerId, requestId: body.requestId, amount: body.amount, allocations: body.allocations.length,
    })
    return NextResponse.json(data, { headers: { 'Cache-Control': 'private, no-store' } })
  }
  const { data, error } = await admin!.rpc('manage_offline_customer', {
    p_request: body, p_actor: access.session!.name, p_role: body.action === 'link' ? operationsRpcRole(access.session!) : access.session!.role,
  })
  if (error) {
    const duplicatePhone = error.message.includes('duplicate_phone:')
    return NextResponse.json({
      error: duplicatePhone ? error.message.replace('duplicate_phone: ', '') : error.message,
      ...(duplicatePhone ? { code: 'duplicate_phone' } : {}),
    }, { status: error.code === 'PGRST202' ? 503 : 409 })
  }
  const customer = body.action === 'link' ? { id: body.customerId } : { id: body.customerId, ...data?.customer }
  return NextResponse.json({ customer, ...(body.action === 'link' ? { orderId: body.orderId } : {}) }, {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
