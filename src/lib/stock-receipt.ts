import type { SupabaseClient } from '@supabase/supabase-js'

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i

export type StockReceiptRequest = {
  operationId: string
  productId: string
  locationType: string
  quantity: number
  size?: string | null
  variants?: Record<string, number> | null
  reference?: string | null
  invoiceId?: string | null
  unitCost?: number | null
}

export function parseStockReceipt(body: any, canEnterCost: boolean): { receipt?: StockReceiptRequest; error?: string; status?: number } {
  if (!uuid.test(body?.operationId || '')) return { error: 'An operation ID is required', status: 400 }
  if (typeof body.productId !== 'string' || !body.productId.trim() || !Number.isFinite(Number(body.quantity)) || Number(body.quantity) <= 0) return { error: 'Product and positive quantity required', status: 400 }
  if (!['online', 'fc', 'br', 'fba'].includes(body.locationType)) return { error: 'Choose a valid stock location', status: 400 }
  if (body.size != null && (typeof body.size !== 'string' || body.size.length > 40)) return { error: 'Invalid size', status: 400 }
  if (body.reference != null && (typeof body.reference !== 'string' || body.reference.length > 1000)) return { error: 'Reference must be at most 1,000 characters', status: 400 }
  let variants: Record<string, number> | null = null
  if (body.variants != null) {
    if (typeof body.variants !== 'object' || Array.isArray(body.variants)) return { error: 'Provide sizes and whole-piece quantities', status: 400 }
    const entries = Object.entries(body.variants)
    if (!entries.length || entries.length > 100 || entries.some(([size, quantity]) =>
      !size.trim() || size.length > 40 || ['__proto__', 'constructor', 'prototype'].includes(size)
      || typeof quantity !== 'number' || !Number.isSafeInteger(quantity) || quantity < 0)) {
      return { error: 'Provide sizes and non-negative whole-piece quantities', status: 400 }
    }
    const total = entries.reduce((sum, [, quantity]) => sum + Number(quantity), 0)
    if (total !== Number(body.quantity) || total > 500) return { error: 'Size quantities must match the total of 1 to 500 pieces', status: 400 }
    variants = Object.fromEntries(entries.map(([size, quantity]) => [size, Number(quantity)]))
  }
  const invoiceId = typeof body.invoiceId === 'string' && uuid.test(body.invoiceId) ? body.invoiceId : null
  if (body.invoiceId && !invoiceId) return { error: 'Invalid purchase invoice', status: 400 }
  if (invoiceId && !canEnterCost) return { error: 'Only administrators can link a purchase invoice', status: 403 }
  const unitCost = body.unitCost === undefined || body.unitCost === null || body.unitCost === '' ? null : Number(body.unitCost)
  if (unitCost !== null && (!Number.isFinite(unitCost) || unitCost < 0)) return { error: 'Purchase cost must be zero or more', status: 400 }
  if (unitCost !== null && !canEnterCost) return { error: 'Only administrators can enter a purchase cost', status: 403 }
  return { receipt: {
    operationId: body.operationId, productId: body.productId.trim(), locationType: body.locationType, quantity: Number(body.quantity),
    size: body.size || null, variants,
    reference: body.reference || null, invoiceId, unitCost,
  } }
}

export async function executeStockReceipt(admin: SupabaseClient, receipt: StockReceiptRequest, actor: string, role: string) {
  const purchase = { p_invoice_id: receipt.invoiceId || null, p_unit_cost: receipt.unitCost ?? null }
  const { data, error } = receipt.variants
    ? await admin.rpc('universal_stock_batch_receipt', { p_id: receipt.operationId, p_product_id: receipt.productId, p_location: receipt.locationType, p_variants: receipt.variants, p_reference: receipt.reference || null, p_actor: actor, p_role: role, ...purchase })
    : await admin.rpc('universal_stock_receipt', { p_id: receipt.operationId, p_product_id: receipt.productId, p_location: receipt.locationType, p_size: receipt.size || null, p_quantity: receipt.quantity, p_reference: receipt.reference || null, p_actor: actor, p_role: role, ...purchase })
  if (error) return { error: error.code === 'PGRST202' ? 'Universal stock migration is not installed. No stock was changed.' : error.message, status: error.code === 'PGRST202' ? 503 : 409 }
  if (receipt.invoiceId) {
    // Remember the latest invoice on the item so stock screens show its vendor and code.
    const { data: invoice } = await admin.from('purchase_invoices').select('code,vendor_id').eq('id', receipt.invoiceId).maybeSingle()
    const { data: vendor } = invoice ? await admin.from('vendors').select('name').eq('id', invoice.vendor_id).maybeSingle() : { data: null }
    if (invoice) {
      const { data: branch } = await admin.from('fc_fabrics').select('id,data').eq('id', receipt.productId).maybeSingle()
      if (branch) await admin.from('fc_fabrics').update({ data: { ...(branch.data || {}), invoiceId: receipt.invoiceId, invoiceCode: invoice.code, vendorName: vendor?.name || '' } }).eq('id', branch.id)
      else await admin.from('fabrics').update({ vendorId: invoice.vendor_id, vendorName: vendor?.name || null, invoiceNumber: invoice.code }).eq('id', receipt.productId)
    }
  }
  return { units: data }
}

export async function stockReceiptSummary(admin: SupabaseClient, receipt: StockReceiptRequest): Promise<string> {
  const table = receipt.locationType === 'online' ? 'fabrics' : 'fc_fabrics'
  const { data } = table === 'fabrics'
    ? await admin.from('fabrics').select('name').eq('id', receipt.productId).maybeSingle()
    : await admin.from('fc_fabrics').select('name:data->>name').eq('id', receipt.productId).maybeSingle()
  const name = (data as any)?.name || 'Stock item'
  const sizes = receipt.variants ? Object.entries(receipt.variants).map(([size, qty]) => `${size === 'quantity' ? '' : `${size} × `}${qty}`).join(', ') : `${receipt.quantity}${receipt.size ? ` (${receipt.size})` : ''}`
  return `${name}: add ${sizes} at ${receipt.locationType.toUpperCase()}`
}

export function stockDraftHasQuantity(item: { quantity?: unknown; stockMeters?: unknown; stockBreakdown?: unknown; sizeBreakdown?: unknown }): boolean {
  const quantities = [item.quantity, item.stockMeters]
  for (const breakdown of [item.stockBreakdown, item.sizeBreakdown]) {
    if (breakdown && typeof breakdown === 'object' && !Array.isArray(breakdown)) quantities.push(...Object.values(breakdown))
  }
  return quantities.some(value => Number(value) > 0)
}

export async function hiddenRejectedStockDrafts(admin: SupabaseClient, storeId: string): Promise<string[]> {
  const candidates: string[] = []
  for (let offset = 0; ; offset += 500) {
    const { data, error } = await admin.from('fc_fabrics')
      .select('id,quantity:data->>quantity,stockMeters:data->>stockMeters,stockBreakdown:data->stockBreakdown,sizeBreakdown:data->sizeBreakdown')
      .eq('store_id', storeId).eq('data->>stockApprovalDraft', 'true').order('id').range(offset, offset + 499)
    if (error) throw new Error(`Could not check stock drafts: ${error.message}`)
    for (const item of data || []) {
      if (!stockDraftHasQuantity(item)) candidates.push(item.id)
    }
    if (!data || data.length < 500) break
  }
  const hidden: string[] = []
  for (let start = 0; start < candidates.length; start += 100) {
    const ids = candidates.slice(start, start + 100)
    const rejected = new Set<string>(), approved = new Set<string>()
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await admin.from('offline_approval_requests')
        .select('product_id:payload->>productId,status').eq('store_id', storeId)
        .in('payload->>productId', ids).in('status', ['rejected', 'approved'])
        .order('id').range(offset, offset + 499)
      if (error) throw new Error(`Could not check stock approval history: ${error.message}`)
      for (const item of data || []) {
        if (typeof item.product_id === 'string') (item.status === 'approved' ? approved : rejected).add(item.product_id)
      }
      if (!data || data.length < 500) break
    }
    const rejectedOnly = ids.filter(id => rejected.has(id) && !approved.has(id))
    if (!rejectedOnly.length) continue
    const received = new Set<string>()
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await admin.from('inventory_units').select('id,product_id')
        .in('product_id', rejectedOnly).order('id').range(offset, offset + 499)
      if (error) throw new Error(`Could not verify stock history: ${error.message}`)
      for (const item of data || []) if (item.product_id) received.add(item.product_id)
      if (!data || data.length < 500) break
    }
    hidden.push(...rejectedOnly.filter(id => !received.has(id)))
  }
  return hidden
}
