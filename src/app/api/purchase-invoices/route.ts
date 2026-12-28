import { NextRequest, NextResponse } from 'next/server'
import { createClient } from '@supabase/supabase-js'
import { getSessionUser } from '@/lib/server-auth'
import { invoiceUnitCost } from '@/lib/invoice-cost'
import { labelInventoryTypeMatches } from '@/lib/label-pricing'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
const url = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const key = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const db = url && key ? createClient(url, key, {
  auth: { persistSession: false },
  global: { fetch: (input, init) => fetch(input, { ...init, cache: 'no-store' }) },
}) : null

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i
const DATE = /^\d{4}-\d{2}-\d{2}$/
const PAYMENT_TYPES = ['credit', 'advance', 'paid_on_delivery', 'partial']
const PAYMENT_MODES = ['cash', 'upi', 'bank', 'cheque', 'card', 'other']
const GST_RATES = [0, 3, 5, 12, 18, 28, 40]
const noStore = { headers: { 'Cache-Control': 'private, no-store' } }
const isAdmin = (role: string) => ['admin', 'owner'].includes(role)
const fail = (error: string, status = 400) => NextResponse.json({ error }, { status })
const text = (value: unknown, max: number) => typeof value === 'string' ? value.trim().slice(0, max) : ''
const money = (value: unknown) => { const n = Number(value); return Number.isFinite(n) && n >= 0 ? Math.round(n * 100) / 100 : null }
const FINANCE_CATEGORY = 'Stock Purchase'

async function itemTypeMap(client: NonNullable<typeof db>, productIds: string[]) {
  const types = new Map<string, string>()
  const ids = Array.from(new Set(productIds.filter(Boolean)))
  if (!ids.length) return types
  const [{ data: online, error: onlineError }, { data: branch, error: branchError }] = await Promise.all([
    client.from('fabrics').select('id,type').in('id', ids),
    client.from('fc_fabrics').select('id,itemType:data->>itemType').in('id', ids),
  ])
  if (onlineError || branchError) throw onlineError || branchError
  for (const product of online || []) types.set(product.id, String(product.type || ''))
  for (const product of branch || []) types.set(product.id, String(product.itemType || ''))
  return types
}

async function incompatibleUnits(client: NonNullable<typeof db>, units: any[]) {
  const types = await itemTypeMap(client, units.map(unit => String(unit.product_id || '')))
  return units.filter(unit => !labelInventoryTypeMatches(types.get(unit.product_id), unit.unit_type))
}

async function invoiceLabel(client: NonNullable<typeof db>, invoiceId: string) {
  const { data: invoice } = await client.from('purchase_invoices').select('code,vendor_id').eq('id', invoiceId).maybeSingle()
  const { data: vendor } = invoice ? await client.from('vendors').select('name').eq('id', invoice.vendor_id).maybeSingle() : { data: null }
  return { code: invoice?.code || 'invoice', vendor: vendor?.name || 'Vendor' }
}

// Items remember their latest invoice so the stock screens can show vendor and code without extra lookups.
async function tagItems(client: NonNullable<typeof db>, invoiceId: string, productIds: string[]) {
  const ids = Array.from(new Set(productIds.filter(Boolean)))
  if (!ids.length) return
  const label = await invoiceLabel(client, invoiceId)
  const { data: invoice } = await client.from('purchase_invoices').select('vendor_id').eq('id', invoiceId).maybeSingle()
  const { data: branchRows } = await client.from('fc_fabrics').select('id,data').in('id', ids.filter(id => UUID.test(id)))
  for (const row of branchRows || []) await client.from('fc_fabrics').update({ data: { ...(row.data || {}), invoiceId, invoiceCode: label.code, vendorName: label.vendor } }).eq('id', row.id)
  await client.from('fabrics').update({ vendorId: invoice?.vendor_id || null, vendorName: label.vendor, invoiceNumber: label.code }).in('id', ids)
}

// Cash rows were created by this feature and are removed; imported bank rows get their old category back.
async function releaseBankRow(client: NonNullable<typeof db>, payment: any) {
  if (!payment.bank_transaction_id) return ''
  const { data: txn } = await client.from('bank_transactions').select('id,source,is_internal_transfer').eq('id', payment.bank_transaction_id).maybeSingle()
  await client.from('purchase_invoice_payments').update({ bank_transaction_id: null, bank_previous_category: null, bank_previous_subcategory: null, bank_previous_is_internal_transfer: null }).eq('id', payment.id)
  if (!txn) return ''
  const { error } = txn.source === 'vendor-payment'
    ? await client.from('bank_transactions').delete().eq('id', txn.id)
    : await client.from('bank_transactions').update({ category: payment.bank_previous_category || 'Expense', subcategory: payment.bank_previous_subcategory || 'Uncategorized', is_internal_transfer: payment.bank_previous_is_internal_transfer ?? false, updated_at: new Date().toISOString() }).eq('id', txn.id)
  return error ? error.message : ''
}

function invoiceFields(body: any) {
  const invoiceNo = text(body.invoiceNo, 40)
  const amount = money(body.amountExGst)
  const gstRate = Number(body.gstRate || 0)
  const creditDays = Number(body.creditDays || 0)
  if (!invoiceNo) return { error: 'Invoice number is required' }
  if (!DATE.test(body.invoiceDate || '')) return { error: 'Invoice date is required' }
  if (amount === null) return { error: 'Invoice amount must be zero or more' }
  if (!GST_RATES.includes(gstRate)) return { error: 'Choose a valid GST rate' }
  if (!PAYMENT_TYPES.includes(body.paymentType)) return { error: 'Choose a payment type' }
  if (!Number.isInteger(creditDays) || creditDays < 0 || creditDays > 365) return { error: 'Credit days must be 0 to 365' }
  if (body.receivedAt && !['online', 'fc', 'br'].includes(body.receivedAt)) return { error: 'Choose where the goods were received' }
  return {
    fields: {
      invoice_no: invoiceNo,
      invoice_date: body.invoiceDate,
      amount_ex_gst: amount,
      gst_enabled: !!body.gstEnabled,
      gst_rate: body.gstEnabled ? gstRate : 0,
      payment_type: body.paymentType,
      credit_days: body.paymentType === 'credit' || body.paymentType === 'partial' ? creditDays : 0,
      received_at: body.receivedAt || null,
      photo_url: text(body.photoUrl, 2000) || null,
      notes: text(body.notes, 1000) || null,
    },
  }
}

export async function GET(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return fail('Authentication required', 401)
  if (!['admin', 'owner', 'fc'].includes(session.role)) return fail('Stock entry access required', 403)
  if (!db) return fail('Invoice service unavailable', 503)

  if (request.nextUrl.searchParams.get('picker') === '1') {
    const signal = AbortSignal.timeout(10000)
    const [{ data: invoices, error: invoiceError }, { data: vendors, error: vendorError }] = await Promise.all([
      db.from('purchase_invoices').select('id,code,vendor_id').eq('status', 'live').order('invoice_date', { ascending: false }).abortSignal(signal),
      db.from('vendors').select('id,name,short_code,is_internal').order('name').abortSignal(signal),
    ])
    if (invoiceError || vendorError) return fail((invoiceError || vendorError)!.message, 503)
    const suppliers = (vendors || []).filter(vendor => !vendor.is_internal)
    const names = new Map(suppliers.map(vendor => [vendor.id, vendor.name]))
    const live = (invoices || []).filter(invoice => names.has(invoice.vendor_id))
    const used = new Set(live.map(invoice => invoice.vendor_id))
    return NextResponse.json({
      role: session.role,
      vendors: isAdmin(session.role) ? suppliers : suppliers.filter(vendor => used.has(vendor.id)),
      invoices: live.map(invoice => ({ id: invoice.id, code: invoice.code, vendorId: invoice.vendor_id, vendorName: names.get(invoice.vendor_id) || '' })),
    }, noStore)
  }

  if (!isAdmin(session.role)) {
    const { data, error } = await db.from('purchase_invoices').select('id,code,vendor_id,invoice_date').eq('status', 'live').order('invoice_date', { ascending: false }).limit(200)
    if (error) return fail(error.message, 503)
    const vendorIds = Array.from(new Set((data || []).map(row => row.vendor_id)))
    const { data: vendors } = vendorIds.length ? await db.from('vendors').select('id,name,is_internal').in('id', vendorIds) : { data: [] as any[] }
    const names = new Map((vendors || []).map((vendor: any) => [vendor.id, vendor.name]))
    const supplierVendorIds = new Set((vendors || []).filter((vendor: any) => !vendor.is_internal).map((vendor: any) => vendor.id))
    return NextResponse.json({ invoices: (data || []).filter(row => supplierVendorIds.has(row.vendor_id)).map(row => ({ id: row.id, code: row.code, vendorId: row.vendor_id, vendorName: names.get(row.vendor_id) || '' })) }, noStore)
  }

  const candidatesFor = request.nextUrl.searchParams.get('bankCandidates')
  if (candidatesFor) {
    if (!UUID.test(candidatesFor)) return fail('Payment is required')
    const { data: payment } = await db.from('purchase_invoice_payments').select('amount,paid_on').eq('id', candidatesFor).maybeSingle()
    if (!payment) return fail('Payment was not found', 404)
    const day = (offset: number) => { const d = new Date(`${payment.paid_on}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + offset); return d.toISOString().slice(0, 10) }
    const [{ data: rows, error: rowError }, { data: taken }] = await Promise.all([
      db.from('bank_transactions').select('id,txn_date,particulars,debit,category,subcategory,account').gte('debit', Number(payment.amount) - 1).lte('debit', Number(payment.amount) + 1).gte('txn_date', day(-10)).lte('txn_date', day(10)).or('source.is.null,source.neq.vendor-payment').order('txn_date').limit(20),
      db.from('purchase_invoice_payments').select('bank_transaction_id').not('bank_transaction_id', 'is', null),
    ])
    if (rowError) return fail(rowError.message, 503)
    const used = new Set((taken || []).map((row: any) => row.bank_transaction_id))
    return NextResponse.json({ candidates: (rows || []).filter((row: any) => !used.has(row.id)) }, noStore)
  }

  if (request.nextUrl.searchParams.get('summary') === '1') {
    const today = new Date().toISOString().slice(0, 10)
    const [{ count: pendingCosts, error: pendingError }, { data: open, error: openError }, { data: paid, error: paidError }] = await Promise.all([
      db.from('inventory_units').select('id', { count: 'exact', head: true }).eq('cost_status', 'pending'),
      db.from('purchase_invoices').select('id,code,total,due_date,payment_type'),
      db.from('purchase_invoice_payments').select('invoice_id,amount'),
    ])
    const failure = pendingError || openError || paidError
    if (failure) return fail(failure.code === '42P01' ? 'Vendor invoice setup is pending' : failure.message, 503)
    const paidBy = new Map<string, number>()
    for (const row of paid || []) paidBy.set(row.invoice_id, (paidBy.get(row.invoice_id) || 0) + Number(row.amount))
    const overdue = (open || []).filter((invoice: any) => invoice.due_date < today && invoice.payment_type !== 'advance' && Number(invoice.total) - (paidBy.get(invoice.id) || 0) > 0)
    return NextResponse.json({ pendingCosts: pendingCosts || 0, overdueCount: overdue.length, overdueAmount: overdue.reduce((sum: number, invoice: any) => sum + Number(invoice.total) - (paidBy.get(invoice.id) || 0), 0) }, noStore)
  }

  if (request.nextUrl.searchParams.get('report') === '1') {
    const units: any[] = []
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await db.from('inventory_units').select('purchase_invoice_id,product_id,unit_type,unit_cost,cost_status,current_quantity,original_quantity,status,location_type,created_at,sold_at,metadata').range(offset, offset + 999)
      if (error) return fail(error.code === '42703' ? 'Vendor invoice setup is pending' : error.message, 503)
      units.push(...(data || []))
      if (!data || data.length < 1000) break
    }
    const reportTypes = await itemTypeMap(db, units.map(unit => String(unit.product_id || '')))
    const mismatchedUnits = units.filter(unit => !labelInventoryTypeMatches(reportTypes.get(unit.product_id), unit.unit_type))
    const mismatchIds = new Set(mismatchedUnits.map(unit => unit.product_id))
    const [{ data: invoices }, { data: vendors }] = await Promise.all([
      db.from('purchase_invoices').select('id,vendor_id'),
      db.from('vendors').select('id,name,short_code'),
    ])
    const vendorOfInvoice = new Map((invoices || []).map((invoice: any) => [invoice.id, invoice.vendor_id]))
    const vendorName = new Map((vendors || []).map((vendor: any) => [vendor.id, vendor.short_code ? `${vendor.short_code} · ${vendor.name}` : vendor.name]))
    const inStock = (unit: any) => Number(unit.current_quantity) > 0 && !['sold', 'lost', 'finished'].includes(unit.status)
    const now = Date.now()
    const stockValue: Record<string, { cost: number; pieces: number; uncosted: number }> = {}
    const aging: Record<string, number[]> = {}
    const score: Record<string, { received: number; sold: number; cost: number; sellDays: number[] }> = {}
    for (const unit of units) {
      const vendorId = unit.purchase_invoice_id ? vendorOfInvoice.get(unit.purchase_invoice_id) : null
      const vendor = vendorId ? vendorName.get(vendorId) || 'Unknown vendor' : 'Opening / no invoice'
      if (inStock(unit)) {
        const place = unit.location_type || 'unknown'
        stockValue[place] ||= { cost: 0, pieces: 0, uncosted: 0 }
        stockValue[place].pieces += 1
        if (unit.cost_status === 'set' && !mismatchIds.has(unit.product_id)) stockValue[place].cost += Number(unit.unit_cost || 0) * Number(unit.current_quantity)
        else stockValue[place].uncosted += 1
        const days = (now - new Date(unit.created_at).getTime()) / 86400000
        aging[vendor] ||= [0, 0, 0, 0]
        aging[vendor][days < 60 ? 0 : days < 90 ? 1 : days < 180 ? 2 : 3] += 1
      }
      if (vendorId) {
        score[vendor] ||= { received: 0, sold: 0, cost: 0, sellDays: [] }
        score[vendor].received += 1
        if (!mismatchIds.has(unit.product_id)) score[vendor].cost += invoiceUnitCost(unit, reportTypes.get(unit.product_id)).verifiedCost
        if (unit.status === 'sold') {
          score[vendor].sold += 1
          if (unit.sold_at) score[vendor].sellDays.push((new Date(unit.sold_at).getTime() - new Date(unit.created_at).getTime()) / 86400000)
        }
      }
    }
    return NextResponse.json({
      stockValue,
      classificationMismatchCount: mismatchedUnits.length,
      aging: Object.entries(aging).map(([vendor, buckets]) => ({ vendor, buckets })).sort((a, b) => b.buckets[3] + b.buckets[2] - a.buckets[3] - a.buckets[2]),
      scorecard: Object.entries(score).map(([vendor, row]) => ({ vendor, received: row.received, sold: row.sold, soldPct: row.received ? Math.round((row.sold / row.received) * 100) : 0, cost: row.cost, avgDaysToSell: row.sellDays.length ? Math.round(row.sellDays.reduce((a, b) => a + b, 0) / row.sellDays.length) : null })).sort((a, b) => b.received - a.received),
    }, noStore)
  }

  const [{ data: invoices, error }, { data: payments, error: paymentError }, { data: vendors, error: vendorError }, { data: units, error: unitError }] = await Promise.all([
    db.from('purchase_invoices').select('*').order('invoice_date', { ascending: false }).limit(1000),
    db.from('purchase_invoice_payments').select('*').order('paid_on', { ascending: true }).limit(5000),
    db.from('vendors').select('id,name,short_code,gstin,phone,is_internal,internal_store'),
    db.from('inventory_units').select('id,barcode,purchase_invoice_id,interstore_invoice_id,unit_cost,cost_status,original_quantity,current_quantity,status,item_name,product_id,unit_type,size,location_type,unit_of_measure,created_at,metadata').not('purchase_invoice_id', 'is', null).limit(20000),
  ])
  const failure = error || paymentError || vendorError || unitError
  if (failure) return fail(failure.code === '42P01' ? 'Vendor invoice setup is pending' : failure.message, 503)
  const productIds = Array.from(new Set((units || []).map((unit: any) => String(unit.product_id || '')).filter(Boolean)))
  const itemTypes = new Map<string, string>()
  if (productIds.length) {
    const [{ data: onlineProducts, error: onlineError }, { data: branchProducts, error: branchError }] = await Promise.all([
      db.from('fabrics').select('id,type').in('id', productIds),
      db.from('fc_fabrics').select('id,itemType:data->>itemType').in('id', productIds),
    ])
    if (onlineError || branchError) return fail((onlineError || branchError)!.message, 503)
    for (const product of onlineProducts || []) itemTypes.set(product.id, String(product.type || ''))
    for (const product of branchProducts || []) itemTypes.set(product.id, String(product.itemType || ''))
  }
  const vendorById = new Map((vendors || []).map((vendor: any) => [vendor.id, vendor]))
  const internalInvoiceIds = (invoices || []).filter((invoice: any) => invoice.internal_transfer_id).map((invoice: any) => invoice.id)
  const { data: transferLines, error: transferLinesError } = internalInvoiceIds.length
    ? await db.from('interstore_invoice_lines').select('*').in('invoice_id', internalInvoiceIds).order('created_at')
    : { data: [], error: null }
  if (transferLinesError) return fail(transferLinesError.message, 503)
  const transferProductIds = Array.from(new Set((transferLines || []).map((line: any) => String(line.product_id || '')).filter((id: string) => id && !itemTypes.has(id))))
  if (transferProductIds.length) {
    const [{ data: onlineProducts, error: onlineError }, { data: branchProducts, error: branchError }] = await Promise.all([
      db.from('fabrics').select('id,type').in('id', transferProductIds),
      db.from('fc_fabrics').select('id,itemType:data->>itemType').in('id', transferProductIds),
    ])
    if (onlineError || branchError) return fail((onlineError || branchError)!.message, 503)
    for (const product of onlineProducts || []) itemTypes.set(product.id, String(product.type || ''))
    for (const product of branchProducts || []) itemTypes.set(product.id, String(product.itemType || ''))
  }
  const transferUnitIds = Array.from(new Set((transferLines || []).map((line: any) => line.inventory_unit_id)))
  const { data: transferUnits, error: transferUnitsError } = transferUnitIds.length
    ? await db.from('inventory_units').select('id,current_quantity,status,location_type,unit_of_measure,created_at').in('id', transferUnitIds)
    : { data: [], error: null }
  if (transferUnitsError) return fail(transferUnitsError.message, 503)
  const transferUnitById = new Map((transferUnits || []).map((unit: any) => [unit.id, unit]))
  const today = new Date().toISOString().slice(0, 10)
  const result = (invoices || []).map((invoice: any) => {
    const paid = (payments || []).filter((payment: any) => payment.invoice_id === invoice.id)
    const linked = invoice.internal_transfer_id
      ? (transferLines || []).filter((line: any) => line.invoice_id === invoice.id).map((line: any) => ({
        ...line, ...transferUnitById.get(line.inventory_unit_id), original_quantity: line.quantity,
        purchase_invoice_id: invoice.id,
      }))
      : (units || []).filter((unit: any) => unit.purchase_invoice_id === invoice.id)
    const paidTotal = paid.reduce((sum: number, payment: any) => sum + Number(payment.amount), 0)
    const balance = Math.max(0, Number(invoice.total) - paidTotal)
    const linkedWithType = linked.map((unit: any) => ({ ...unit, ...invoiceUnitCost(unit, itemTypes.get(unit.product_id)) }))
    const mismatched = linkedWithType.filter((unit: any) => unit.classificationMismatch)
    const linkedCost = linkedWithType.reduce((sum: number, unit: any) => sum + unit.verifiedCost, 0)
    const mismatchedLinkedCost = linkedWithType.reduce((sum: number, unit: any) => sum + unit.mismatchedCost, 0)
    return {
      ...invoice,
      vendorName: vendorById.get(invoice.vendor_id)?.name || '',
      vendorCode: vendorById.get(invoice.vendor_id)?.short_code || '',
      isInternalTransfer: Boolean(invoice.internal_transfer_id),
      internalTransferFrom: invoice.internal_transfer_from || null,
      internalTransferTo: invoice.internal_transfer_to || null,
      payments: paid,
      paidTotal,
      balance,
      paymentStatus: balance <= 0 ? 'paid' : paidTotal > 0 ? (invoice.due_date < today ? 'overdue' : 'part_paid') : (invoice.due_date < today && invoice.payment_type !== 'advance' ? 'overdue' : 'unpaid'),
      units: linkedWithType,
      linkedCost,
      mismatchedLinkedCost,
      classificationMismatchCount: mismatched.length,
      pendingCostCount: linked.filter((unit: any) => unit.cost_status === 'pending').length,
    }
  })
  return NextResponse.json({ invoices: result, vendors: vendors || [] }, noStore)
}

export async function POST(request: NextRequest) {
  const session = getSessionUser(request)
  if (!session) return fail('Authentication required', 401)
  if (!isAdmin(session.role)) return fail('Administrator access required', 403)
  if (!db) return fail('Invoice service unavailable', 503)
  let body: any
  try { body = await request.json() } catch { return fail('Invalid JSON') }

  if (body.action === 'create') {
    const vendorId = text(body.vendorId, 100)
    if (!vendorId) return fail('Choose a vendor')
    const { data: vendor } = await db.from('vendors').select('id,name,short_code,is_internal').eq('id', vendorId).maybeSingle()
    if (!vendor) return fail('Vendor was not found', 404)
    if (vendor.is_internal) return fail('Inter-store invoices are created automatically when the receiving store confirms stock')
    if (!vendor.short_code) return fail(`Add a short code for ${vendor.name} first (for example SB)`)
    const parsed = invoiceFields(body)
    if (parsed.error) return fail(parsed.error)
    const { data, error } = await db.from('purchase_invoices').insert({ ...parsed.fields, vendor_id: vendorId, code: `${vendor.short_code} ${parsed.fields!.invoice_no}`, created_by: session.name }).select().single()
    if (error) return fail(error.code === '23505' ? `${vendor.short_code} ${parsed.fields!.invoice_no} already exists` : error.message, 409)
    return NextResponse.json({ invoice: data })
  }

  if (body.action === 'vendor_code') {
    const vendorId = text(body.vendorId, 100)
    const shortCode = text(body.shortCode, 6).toUpperCase()
    if (!vendorId) return fail('Choose a vendor')
    if (!/^[A-Z0-9]{1,6}$/.test(shortCode)) return fail('Short code must be 1 to 6 letters or numbers, for example SB')
    const gstin = text(body.gstin, 15).toUpperCase()
    // Only write GSTIN when sent, so saving a short code never clears an existing one.
    const { data, error } = await db.from('vendors').update({ short_code: shortCode, ...(gstin ? { gstin } : {}) }).eq('id', vendorId).select('id,name,short_code,gstin').single()
    if (error) return fail(error.code === '23505' ? `${shortCode} is already used by another vendor` : error.message, 409)
    const { data: existing } = await db.from('purchase_invoices').select('id,invoice_no').eq('vendor_id', vendorId)
    for (const invoice of existing || []) await db.from('purchase_invoices').update({ code: `${shortCode} ${invoice.invoice_no}` }).eq('id', invoice.id)
    return NextResponse.json({ vendor: data })
  }

  if (!UUID.test(body.invoiceId || '') && body.action !== 'set_cost') return fail('Invoice is required')

  if (body.action === 'update') {
    const parsed = invoiceFields(body)
    if (parsed.error) return fail(parsed.error)
    const { data: current } = await db.from('purchase_invoices').select('vendor_id,internal_transfer_id').eq('id', body.invoiceId).maybeSingle()
    if (!current) return fail('Invoice was not found', 404)
    if (current.internal_transfer_id) return fail('Automatic transfer invoices cannot be edited. Update the linked label costs instead.', 409)
    const { data: vendor } = await db.from('vendors').select('short_code').eq('id', current.vendor_id).maybeSingle()
    const { data, error } = await db.from('purchase_invoices').update({ ...parsed.fields, code: `${vendor?.short_code || ''} ${parsed.fields!.invoice_no}`.trim(), updated_at: new Date().toISOString() }).eq('id', body.invoiceId).select().single()
    if (error) return fail(error.code === '23505' ? 'That invoice number already exists for this vendor' : error.message, 409)
    return NextResponse.json({ invoice: data })
  }

  if (body.action === 'close' || body.action === 'reopen') {
    const closing = body.action === 'close'
    const { data: existing } = await db.from('purchase_invoices').select('internal_transfer_id').eq('id', body.invoiceId).maybeSingle()
    if (existing?.internal_transfer_id) return fail('Automatic transfer invoices stay open so the two store balances remain accurate')
    const { data, error } = await db.from('purchase_invoices').update({ status: closing ? 'closed' : 'live', closed_at: closing ? new Date().toISOString() : null, updated_at: new Date().toISOString() }).eq('id', body.invoiceId).select().single()
    if (error) return fail(error.message, 409)
    return NextResponse.json({ invoice: data })
  }

  if (body.action === 'add_payment') {
    const amount = money(body.amount)
    if (!amount) return fail('Payment amount must be more than 0')
    if (!DATE.test(body.paidOn || '')) return fail('Payment date is required')
    if (!PAYMENT_MODES.includes(body.mode)) return fail('Choose a payment mode')
    const [{ data: invoice }, { data: previous }] = await Promise.all([
      db.from('purchase_invoices').select('total,internal_transfer_id').eq('id', body.invoiceId).maybeSingle(),
      db.from('purchase_invoice_payments').select('amount').eq('invoice_id', body.invoiceId),
    ])
    if (!invoice) return fail('Invoice was not found', 404)
    const balance = Number(invoice.total) - (previous || []).reduce((sum: number, row: any) => sum + Number(row.amount), 0)
    if (amount > balance + 0.005) return fail(`Payment is more than the balance of ₹${Math.max(0, balance).toLocaleString('en-IN')}`)
    const { data, error } = await db.from('purchase_invoice_payments').insert({ invoice_id: body.invoiceId, paid_on: body.paidOn, amount, mode: body.mode, reference: text(body.reference, 100) || null, note: text(body.note, 500) || null, created_by: session.name }).select().single()
    if (error) return fail(error.message, 409)
    if (body.mode === 'cash') {
      // Cash never appears in the bank statement, so it gets its own Finance row.
      const label = await invoiceLabel(db, body.invoiceId)
      const internal = Boolean(invoice.internal_transfer_id)
      const { data: txn, error: txnError } = await db.from('bank_transactions').insert({ txn_date: body.paidOn, particulars: `Cash paid to ${label.vendor} for ${label.code}`, reference: label.code, debit: amount, credit: 0, account: 'CASH', category: internal ? 'Inter-store transfer' : FINANCE_CATEGORY, subcategory: label.vendor, is_revenue: false, is_owner_capital: false, is_internal_transfer: internal, notes: `${internal ? 'Inter-store settlement' : 'Vendor invoice'} ${label.code}`, source: 'vendor-payment' }).select('id').single()
      if (txnError) return fail(`Payment saved but not added to Finance: ${txnError.message}`, 409)
      await db.from('purchase_invoice_payments').update({ bank_transaction_id: txn.id }).eq('id', data.id)
    }
    return NextResponse.json({ payment: data })
  }

  if (body.action === 'link_bank' || body.action === 'unlink_bank') {
    if (!UUID.test(body.paymentId || '')) return fail('Payment is required')
    const { data: payment } = await db.from('purchase_invoice_payments').select('*').eq('id', body.paymentId).eq('invoice_id', body.invoiceId).maybeSingle()
    if (!payment) return fail('Payment was not found', 404)
    if (body.action === 'unlink_bank') {
      const failure = await releaseBankRow(db, payment)
      if (failure) return fail(failure, 409)
      return NextResponse.json({ ok: true })
    }
    if (payment.bank_transaction_id) return fail('This payment is already matched')
    if (!UUID.test(body.bankTransactionId || '')) return fail('Choose the bank statement row')
    const { data: txn } = await db.from('bank_transactions').select('id,debit,category,subcategory,notes,is_internal_transfer').eq('id', body.bankTransactionId).maybeSingle()
    if (!txn) return fail('Bank statement row was not found', 404)
    if (Math.abs(Number(txn.debit || 0) - Number(payment.amount)) > 1) return fail('The bank amount does not match this payment')
    const [{ data: invoice }, label] = await Promise.all([
      db.from('purchase_invoices').select('internal_transfer_id').eq('id', body.invoiceId).maybeSingle(),
      invoiceLabel(db, body.invoiceId),
    ])
    const internal = Boolean(invoice?.internal_transfer_id)
    const { error } = await db.from('purchase_invoice_payments').update({ bank_transaction_id: txn.id, bank_previous_category: txn.category, bank_previous_subcategory: txn.subcategory, bank_previous_is_internal_transfer: txn.is_internal_transfer || false }).eq('id', payment.id)
    if (error) return fail(error.code === '23505' ? 'That bank row is already matched to another payment' : error.message, 409)
    await db.from('bank_transactions').update({ category: internal ? 'Inter-store transfer' : FINANCE_CATEGORY, subcategory: label.vendor, is_internal_transfer: internal, notes: [txn.notes, `${internal ? 'Inter-store settlement' : 'Vendor invoice'} ${label.code}`].filter(Boolean).join(' · '), updated_at: new Date().toISOString() }).eq('id', txn.id)
    return NextResponse.json({ ok: true })
  }

  if (body.action === 'link_products') {
    if (!['online', 'fc', 'br'].includes(body.location)) return fail('Choose the store')
    if (!Array.isArray(body.items) || !body.items.length || body.items.length > 200) return fail('Select 1 to 200 items')
    const { data: invoice } = await db.from('purchase_invoices').select('id,internal_transfer_id').eq('id', body.invoiceId).maybeSingle()
    if (!invoice) return fail('Invoice was not found', 404)
    if (invoice.internal_transfer_id) return fail('Choose a supplier invoice, not an automatic transfer invoice')
    const productIds = Array.from(new Set(body.items.map((item: any) => text(item?.productId, 100)).filter(Boolean)))
    // Labels received from the other store keep the sending store's product ID.
    const idsFor = (item: any) => Array.from(new Set([text(item?.productId, 100), text(item?.sourceProductId, 100)].filter(Boolean)))
    const allIds = Array.from(new Set(body.items.flatMap(idsFor)))
    const { data: candidateUnits, error: candidatesError } = await db.from('inventory_units').select('barcode,product_id,unit_type').in('product_id', allIds).eq('location_type', body.location).is('purchase_invoice_id', null).is('interstore_invoice_id', null).gt('current_quantity', 0).not('status', 'in', '(sold,lost,finished)')
    if (candidatesError) return fail(candidatesError.message, 503)
    const bad = new Set((await incompatibleUnits(db, candidateUnits || [])).map(unit => unit.barcode))
    let linked = 0
    const skipped: string[] = []
    const mismatched: string[] = []
    for (const item of body.items) {
      const productId = text(item?.productId, 100)
      if (!productId) continue
      const ids = idsFor(item)
      const units = (candidateUnits || []).filter((unit: any) => ids.includes(unit.product_id))
      const good = units.filter((unit: any) => !bad.has(unit.barcode)).map((unit: any) => unit.barcode)
      if (units.length > good.length) mismatched.push(text(item?.name, 100) || productId)
      if (!good.length) { if (units.length === good.length) skipped.push(text(item?.name, 100) || productId); continue }
      const cost = item.unitCost === undefined || item.unitCost === null || item.unitCost === '' ? null : money(item.unitCost)
      // Only in-stock labels without an invoice are linked, so existing links are never overwritten.
      const { data, error } = await db.from('inventory_units').update({ purchase_invoice_id: body.invoiceId, unit_cost: cost, cost_status: cost === null ? 'pending' : 'set', updated_at: new Date().toISOString() })
        .in('barcode', good).is('purchase_invoice_id', null).is('interstore_invoice_id', null).select('barcode')
      if (error) return fail(error.message, 409)
      linked += (data || []).length
    }
    await tagItems(db, body.invoiceId, productIds as string[])
    return NextResponse.json({ linked, skipped, mismatched })
  }

  if (body.action === 'link_units') {
    const cost = body.unitCost === undefined || body.unitCost === null || body.unitCost === '' ? null : money(body.unitCost)
    if (body.unitCost !== undefined && body.unitCost !== null && body.unitCost !== '' && cost === null) return fail('Enter a valid purchase cost')
    if (!Array.isArray(body.barcodes) || !body.barcodes.length || body.barcodes.length > 500 || body.barcodes.some((barcode: unknown) => typeof barcode !== 'string')) return fail('Provide 1 to 500 barcodes')
    const { data: invoice } = await db.from('purchase_invoices').select('id,status,internal_transfer_id').eq('id', body.invoiceId).maybeSingle()
    if (!invoice) return fail('Invoice was not found', 404)
    if (invoice.internal_transfer_id) return fail('Labels already received on a transfer invoice cannot be relinked')
    const requestedBarcodes = Array.from(new Set<string>(body.barcodes.map((barcode: string) => barcode.trim())))
    const { data: units, error: unitsError } = await db.from('inventory_units').select('barcode,product_id,unit_type,purchase_invoice_id,interstore_invoice_id').in('barcode', requestedBarcodes)
    if (unitsError) return fail(unitsError.message, 503)
    if ((units || []).length !== requestedBarcodes.length) return fail('One or more selected barcodes were not found; refresh and select the stock again', 409)
    if ((units || []).some((unit: any) => unit.interstore_invoice_id)) return fail('One or more selected labels are already linked to an inter-store invoice', 409)
    if ((units || []).some((unit: any) => unit.purchase_invoice_id)) return fail('One or more selected barcodes are already linked to an invoice; refresh and select only unlinked stock', 409)
    const bad = await incompatibleUnits(db, units || [])
    if (bad.length) return fail(`Cannot link invoice: ${bad.length} barcode(s) have a piece/fabric category mismatch. Reconcile those barcodes first: ${bad.slice(0, 5).map(unit => unit.barcode).join(', ')}`, 409)
    // Only stock without an invoice can be linked, so an existing link is never overwritten.
    const { data, error } = await db.from('inventory_units').update({ purchase_invoice_id: body.invoiceId, unit_cost: cost, cost_status: cost === null ? 'pending' : 'set', updated_at: new Date().toISOString() }).in('barcode', requestedBarcodes).is('purchase_invoice_id', null).select('barcode,product_id')
    if (error) return fail(error.message, 409)
    if ((data || []).length !== requestedBarcodes.length) return fail('Some selected labels changed while linking. Refresh the invoice and stock, then retry.', 409)
    await tagItems(db, body.invoiceId, (data || []).map((row: any) => row.product_id))
    return NextResponse.json({ linked: (data || []).length })
  }

  if (body.action === 'delete_payment') {
    if (!UUID.test(body.paymentId || '')) return fail('Payment is required')
    const { data: payment } = await db.from('purchase_invoice_payments').select('*').eq('id', body.paymentId).eq('invoice_id', body.invoiceId).maybeSingle()
    if (!payment) return fail('Payment was not found', 404)
    const failure = await releaseBankRow(db, payment)
    if (failure) return fail(failure, 409)
    const { error } = await db.from('purchase_invoice_payments').delete().eq('id', body.paymentId).eq('invoice_id', body.invoiceId)
    if (error) return fail(error.message, 409)
    return NextResponse.json({ ok: true })
  }

  if (body.action === 'set_cost') {
    const cost = money(body.unitCost)
    if (cost === null) return fail('Enter a valid purchase cost')
    if (!Array.isArray(body.barcodes) || !body.barcodes.length || body.barcodes.length > 500 || body.barcodes.some((barcode: unknown) => typeof barcode !== 'string')) return fail('Provide 1 to 500 barcodes')
    const requestedBarcodes = Array.from(new Set<string>(body.barcodes.map((barcode: string) => barcode.trim())))
    const { data: units, error: unitsError } = await db.from('inventory_units').select('barcode,product_id,unit_type,purchase_invoice_id,interstore_invoice_id,cost_status').in('barcode', requestedBarcodes)
    if (unitsError) return fail(unitsError.message, 503)
    if ((units || []).some((unit: any) => unit.purchase_invoice_id !== body.invoiceId && unit.interstore_invoice_id !== body.invoiceId)) return fail('One or more labels are not linked to this invoice', 409)
    if ((units || []).length !== requestedBarcodes.length || (units || []).some((unit: any) => (!unit.purchase_invoice_id && !unit.interstore_invoice_id) || !['pending','set'].includes(unit.cost_status))) return fail('One or more labels are no longer linked pending-cost stock. Refresh the invoice before setting costs.', 409)
    const bad = await incompatibleUnits(db, units || [])
    if (bad.length) return fail(`Cannot assign cost: ${bad.length} barcode(s) have a piece/fabric category mismatch. Reconcile those barcodes first: ${bad.slice(0, 5).map(unit => unit.barcode).join(', ')}`, 409)
    const { data, error } = await db.rpc('set_pending_unit_cost', { p_barcodes: requestedBarcodes, p_unit_cost: cost, p_actor: session.name, p_role: session.role })
    if (error) return fail(error.message, 409)
    return NextResponse.json({ updated: data })
  }

  return fail('Unsupported invoice action')
}
