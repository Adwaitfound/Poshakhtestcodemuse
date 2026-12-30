import { NextRequest, NextResponse } from 'next/server'
import { teamFail, teamRequestContext } from '@/lib/team-server'
import { canUseTeamStore, isBrOnlyStaff, isBrStoreLead, isOfflineStoreLead, isScopedStoreAccount, usesOfflineDataBroker } from '@/lib/team-access'
import { containsPrivateFinancials, isPrivateFinancialField, retainPrivateFinancials, withoutPrivateFinancials } from '@/lib/operations-data'
import { customerBelongsToStore, customerWithVisibleOrderHistory, sharedCustomerIdentity } from '@/lib/shared-customer-identity'
import { DEFAULT_ORDER_COSTS, toNum } from '@/lib/utils'

export const dynamic = 'force-dynamic'

const tables = new Map([
  ['fabrics', true], ['production_orders', true], ['orders', true],
  ['vendors', true], ['vendor_orders', true], ['samples', true], ['customers', true],
  ['offline_customers', true], ['fc_fabrics', true], ['offline_orders', false], ['offline_prices', true], ['fc_expenses', false],
  ['stock_history', true], ['change_history', true], ['notifications', true],
  ['production_batches', false], ['fba_inventory', false], ['sync_logs', false],
])

async function handle(request: NextRequest) {
  const context = await teamRequestContext(request)
  if (context.response) return context.response
  const { admin, session } = context
  if (!admin || !session || !usesOfflineDataBroker(session)) return teamFail('Operations access required', 403)
  const table = request.nextUrl.searchParams.get('path') || ''
  if (!tables.has(table)) return teamFail('This data is not part of the operations workspace', 403)
  const storeLead = isScopedStoreAccount(session)
  const brOnly = isBrOnlyStaff(session)
  if (table === 'fc_expenses' && !isOfflineStoreLead(session)) return teamFail('Store finance access required', 403)
  if (storeLead && !['fc_fabrics', 'offline_orders', 'offline_customers', 'offline_prices', 'fc_expenses'].includes(table)) {
    return teamFail('Only FC and BR data is available to this account', 403)
  }
  const read = request.method === 'GET' || request.method === 'HEAD'
  const financialRead = isOfflineStoreLead(session) && read && ['fc_fabrics', 'fc_expenses'].includes(table)
  if (!read && !tables.get(table)) return teamFail('Use the approved workflow to change this data', 403)
  if (!read && brOnly && ['offline_customers', 'offline_prices'].includes(table)) return teamFail('Use the approved store workflow to change this data', 403)
  const origin = request.headers.get('origin')
  const expectedOrigin = new URL(request.nextUrl.origin)
  const host = request.headers.get('host')
  if (host) expectedOrigin.host = host
  const forwardedProtocol = request.headers.get('x-forwarded-proto')
  if (forwardedProtocol === 'https' || forwardedProtocol === 'http') expectedOrigin.protocol = `${forwardedProtocol}:`
  if (!read && (origin && origin !== expectedOrigin.origin || request.headers.get('sec-fetch-site') === 'cross-site')) return teamFail('Same-origin request required', 403)
  const query = new URLSearchParams(request.nextUrl.searchParams.get('query') || '')
  const safeScalar = `name|itemType|sku|sourceFabricId|notes|stockMeters|quantity|sellingPrice|invoiceId|invoiceCode|vendorName|stockGroupId|stockGroupName|stockGroupVersion|colourName|colourPriceOverride|storeId|stockId|status|orderType|billKind|orderNumber|customerName|customerPhone|phone|customerId|garmentType|trialDate|dueDate|cancellationReason|cancelledBy|cancelledAt|paymentMode|tailor|address|createdAt|orderDate|createdBy|updatedAt|order_type|source|appOrderRef|purchaseId|appIntakeKind|appMarket|shopifyOrderName|appCustomerEmail|appCommunicationPhone${financialRead ? '|costPerMeter|costPrice' : ''}`
  const selection = new RegExp(`^(?:\\w+:)?(?:\\*|\\w+(?:->\\w+|->>(?:${safeScalar}))?)$`)
  for (const [key, value] of Array.from(query.entries())) {
    if (key === 'select' || key === 'columns') {
      const fields = value.split(',').map(field => field.trim()).filter(field => financialRead || !isPrivateFinancialField(field))
      if (fields.some(field => !selection.test(field))) return teamFail('Joined, cast or private JSON-text queries are not available here', 403)
      if (!fields.length) return teamFail('No permitted fields selected', 403)
      query.set(key, fields.join(','))
    } else if (!financialRead && (isPrivateFinancialField(key)
      || (['or', 'and', 'order'].includes(key) && value.split(/[(),]/).some(part => isPrivateFinancialField(part.split('.')[0]))))) {
      return teamFail('Cost and profit queries are not permitted', 403)
    }
    if (query.has('on_conflict') && query.get('on_conflict') !== 'id') return teamFail('Operations upserts require a stable record ID', 403)
  }
  if (storeLead && table === 'fc_fabrics') query.append('store_id', brOnly ? 'eq.br' : 'in.(fc,br)')
  if (brOnly && table === 'offline_orders') query.append('list_data->>storeId', 'eq.br')
  if (brOnly && table === 'offline_customers' && !isBrStoreLead(session)) query.append('or', '(data->storeTags.cs.["br"],and(data->storeTags.is.null,data->>createdFromStore.eq.br))')
  if (read && table === 'offline_customers' && isBrStoreLead(session)
    && query.get('select')?.replace(/\s/g, '') !== 'id,data,created_at') return teamFail('Choose the customer directory projection', 403)
  if (isOfflineStoreLead(session) && table === 'fc_expenses') query.append('or', '(data->>storeId.in.(fc,br),data->>storeId.is.null)')
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').replace(/\\n/g, '').trim()
  const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').replace(/\\n/g, '').trim()
  if (!url || !key) return teamFail('Data service is not configured', 503)
  let body: unknown
  if (!read && request.method !== 'DELETE') {
    try { body = await request.json() } catch { return teamFail('Valid JSON required') }
    if (containsPrivateFinancials(body)) return teamFail('Only administrators may change cost and profit fields', 403)
    const records = Array.isArray(body) ? body : [body]
    const output: unknown[] = []
    for (const record of records) {
      if (!record || typeof record !== 'object' || Array.isArray(record)) return teamFail('Invalid record')
      const row = record as Record<string, unknown>
      if (storeLead && table === 'fc_fabrics' && (
        (request.method === 'POST' && !canUseTeamStore(session, row.store_id))
        || ('store_id' in row && !canUseTeamStore(session, row.store_id))
      )) return teamFail('Choose FC or BR stock', 403)
      const filterId = query.get('id')?.startsWith('eq.') ? query.get('id')?.slice(3) : null
      if (request.method === 'PATCH' && row.id && row.id !== filterId) return teamFail('The record ID must match the chosen record')
      const id = row.id || (request.method === 'PATCH' ? filterId : null)
      if ('data' in record && request.method === 'PATCH' && !query.get('id')?.startsWith('eq.')) return teamFail('Choose one record before editing')
      let existing: Record<string, unknown> | null = null
      if (id) {
        const current = await admin.from(table).select('*').eq('id', id).maybeSingle()
        if (current.error) return teamFail('Could not verify the existing record', 502)
        existing = current.data
        if (storeLead && table === 'fc_fabrics' && existing && (
          !canUseTeamStore(session, existing.store_id)
          || (row.store_id && row.store_id !== existing.store_id)
        )) return teamFail('This product belongs to another stock location', 403)
      }
      let next: unknown = row
      try {
        // PATCH leaves omitted columns intact; only replaced JSON needs restoration.
        next = request.method === 'PATCH'
          ? Object.fromEntries(Object.entries(row).map(([field, value]) => [field, retainPrivateFinancials(existing?.[field], value)]))
          : retainPrivateFinancials(existing, row)
      } catch (error) {
        console.error('Operations accounting preservation failed:', error)
        return teamFail('This record cannot be safely edited without an administrator', 409)
      }
      if (table === 'production_orders' && request.method === 'POST' && !existing) {
        const costs: Record<string, number> = { ...DEFAULT_ORDER_COSTS }
        if (row.orderType === 'stock') {
          if (typeof row.outfitId !== 'string') return teamFail('Choose an existing outfit')
          const product = await admin.from('fabrics').select('id,productionCostPerPiece,stitchingCost').eq('id', row.outfitId).maybeSingle()
          const batches = await admin.from('production_batches')
            .select('id,receivedDate,totalCostPerPiece,fabricCostPerPiece,stitchingCostPerPiece')
            .eq('outfitId', row.outfitId).eq('status', 'Completed').order('receivedDate', { ascending: false }).limit(1)
          if (product.error || batches.error) return teamFail('Could not verify production accounting', 502)
          if (!product.data) return teamFail('The outfit is no longer available', 409)
          const batch = batches.data?.[0]
          const unitCost = batch?.totalCostPerPiece ?? product.data.productionCostPerPiece
          if (unitCost === undefined || unitCost === null || !Number.isFinite(Number(unitCost)) || Number(unitCost) < 0) return teamFail('An administrator must set this outfit’s production cost before it can be sold', 409)
          const quantity = Number(row.quantity)
          if (!Number.isSafeInteger(quantity) || quantity < 1) return teamFail('A positive whole-piece quantity is required')
          const fabric = toNum(batch?.fabricCostPerPiece)
          const stitching = toNum(batch?.stitchingCostPerPiece ?? product.data.stitchingCost)
          Object.assign(costs, {
            productionCostPerPiece: Number(unitCost), fabricCostPerPiece: fabric, stitchingCostPerPiece: stitching,
            fabricCost: fabric * quantity, stitchingCost: stitching * quantity,
            profitPerPiece: toNum(row.sellingPrice) - Number(unitCost),
          })
        }
        next = { ...row, ...costs }
      }
      if (table === 'fabrics' && request.method === 'POST' && !existing && row.fromSample) {
        if (typeof row.sampleId !== 'string') return teamFail('Choose the source sample')
        const sample = await admin.from('samples').select('*').eq('id', row.sampleId).maybeSingle()
        if (sample.error || !sample.data) return teamFail('Could not verify the source sample accounting', 409)
        const fields = ['costPerMeter', 'actualCostPerMeter', 'transportCost', 'otherCosts', 'stitchingCost']
        const costs = Object.fromEntries(fields.filter(field => sample.data[field] !== undefined).map(field => [field, sample.data[field]]))
        next = { ...row, ...costs }
      }
      output.push(next)
    }
    body = Array.isArray(body) ? output : output[0]
  }
  const headers = new Headers({
    apikey: key, Authorization: `Bearer ${key}`,
    Accept: request.headers.get('accept') || 'application/json',
    'Content-Type': 'application/json',
  })
  for (const field of ['prefer', 'range']) {
    const value = request.headers.get(field)
    if (value) headers.set(field, value)
  }
  let upstream: Response
  try {
    upstream = await fetch(`${url}/rest/v1/${table}?${query}`, {
      method: request.method, headers, body: body === undefined ? undefined : JSON.stringify(body), cache: 'no-store',
      // Fail fast instead of holding the function (and a DB connection) for 300s when Supabase hangs.
      signal: AbortSignal.timeout(15000),
    })
  } catch (error) {
    console.error('Operations data request failed:', error)
    const timedOut = error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')
    return teamFail(timedOut ? 'Data service timed out. Please retry.' : 'Could not reach the data service', timedOut ? 504 : 502)
  }
  const responseHeaders = new Headers({ 'Cache-Control': 'private, no-store' })
  for (const field of ['content-range', 'preference-applied']) {
    const value = upstream.headers.get(field)
    if (value) responseHeaders.set(field, value)
  }
  if (request.method === 'HEAD' || upstream.status === 204) return new NextResponse(null, { status: upstream.status, headers: responseHeaders })
  const text = await upstream.text()
  if (!upstream.ok) {
    console.error('Operations data service rejected request:', table, upstream.status, text)
    return NextResponse.json({ message: 'The data change was not confirmed. Check the fields and retry.', code: 'OPERATIONS_DATA_ERROR' }, { status: upstream.status, headers: responseHeaders })
  }
  if (!text) return new NextResponse(null, { status: upstream.status, headers: responseHeaders })
  try {
    const data = JSON.parse(text)
    if (read && table === 'offline_customers' && isBrStoreLead(session)) {
      if (!Array.isArray(data) || data.some(row => !row || typeof row.data !== 'object' || !row.data || Array.isArray(row.data))) {
        return teamFail('The customer directory returned an invalid response', 502)
      }
      return NextResponse.json(withoutPrivateFinancials(data.map(row => customerBelongsToStore(row.data, 'br')
        ? { ...row, data: customerWithVisibleOrderHistory(row.data, 'br', new Set()) }
        : { id: row.id, created_at: row.created_at, data: sharedCustomerIdentity(row.data) })), { status: upstream.status, headers: responseHeaders })
    }
    return NextResponse.json(financialRead ? data : withoutPrivateFinancials(data), { status: upstream.status, headers: responseHeaders })
  } catch (error) {
    console.error('Operations data response was invalid:', error)
    return teamFail('The data service returned an invalid response', 502)
  }
}

export const GET = handle
export const HEAD = handle
export const POST = handle
export const PATCH = handle
export const DELETE = handle
