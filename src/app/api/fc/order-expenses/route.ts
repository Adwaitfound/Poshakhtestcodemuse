import { NextRequest, NextResponse } from 'next/server'
import { canUseTeamStore } from '@/lib/team-access'
import { isOfflineAdmin, missingTeamSetup, teamFail, teamRequestContext } from '@/lib/team-server'
import { normalizeTailoringOrder } from '../_server/tailoring-order'

export const dynamic = 'force-dynamic'
const headers = { 'Cache-Control': 'private, no-store' }
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i
const fields = 'id,order_id,description,amount,created_at,recorded_by'

async function authorize(request: NextRequest) {
  const context = await teamRequestContext(request)
  const store = request.nextUrl.searchParams.get('storeId')
  if (context.response) return { error: context.response }
  if (!isOfflineAdmin(context.session!)) return { error: teamFail('Administrator access required', 403) }
  if ((store !== 'fc' && store !== 'br') || !canUseTeamStore(context.session, store)) return { error: teamFail('Choose an accessible store', 403) }
  return { admin: context.admin!, session: context.session!, store }
}
const setupError = (error: { code?: string; message?: string }, fallback: string) =>
  teamFail(missingTeamSetup(error) ? 'Other order costs setup is pending.' : fallback, 503)

export async function GET(request: NextRequest) {
  const auth = await authorize(request)
  if (auth.error) return auth.error
  const orderId = request.nextUrl.searchParams.get('orderId')
  const expenses = []
  for (let offset = 0; ; offset += 500) {
    let query = auth.admin.from('offline_order_expenses').select(fields).eq('store_id', auth.store)
    if (orderId) query = query.eq('order_id', orderId)
    const { data, error } = await query.order('created_at').order('id').range(offset, offset + 499)
    if (error) return setupError(error, 'Could not load other order costs.')
    expenses.push(...data)
    if (data.length < 500) return NextResponse.json({ expenses }, { headers })
  }
}

export async function POST(request: NextRequest) {
  const auth = await authorize(request)
  if (auth.error) return auth.error
  let body
  try { body = await request.json() } catch { return teamFail('Invalid JSON') }
  const { orderId, description, amount } = body || {}
  if (typeof orderId !== 'string' || !orderId || orderId.length > 200 || typeof description !== 'string' || !description.trim()
    || description.trim().length > 120 || typeof amount !== 'number' || !Number.isFinite(amount) || amount <= 0 || amount >= 100000000) {
    return teamFail('Enter what was paid for and an amount above zero.')
  }
  const { data: row, error: orderError } = await auth.admin.from('offline_orders').select('id,list_data,created_at').eq('id', orderId).maybeSingle()
  if (orderError) return teamFail('Could not verify the order.', 503)
  if (!row) return teamFail('Order not found.', 404)
  if (normalizeTailoringOrder({ id: row.id, data: row.list_data, created_at: row.created_at }).storeId !== auth.store) return teamFail('Order belongs to another store.', 403)
  const { data: expense, error } = await auth.admin.from('offline_order_expenses').insert({
    store_id: auth.store, order_id: orderId, description: description.trim(), amount: Math.round(amount * 100) / 100, recorded_by: auth.session.name,
  }).select(fields).single()
  if (error) return setupError(error, 'Other cost could not be saved.')
  return NextResponse.json({ expense }, { headers })
}

export async function DELETE(request: NextRequest) {
  const auth = await authorize(request)
  if (auth.error) return auth.error
  const id = request.nextUrl.searchParams.get('id') || ''
  if (!uuid.test(id)) return teamFail('Choose a cost to remove.')
  const { data, error } = await auth.admin.from('offline_order_expenses').delete().eq('id', id).eq('store_id', auth.store).select('id')
  if (error) return setupError(error, 'Other cost could not be removed.')
  if (!data.length) return teamFail('This cost was already removed. Refresh the floor.', 404)
  return NextResponse.json({ removed: id }, { headers })
}
