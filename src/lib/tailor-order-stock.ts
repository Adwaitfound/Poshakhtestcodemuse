import type { SupabaseClient } from '@supabase/supabase-js'
import { findOutfitByTitle, sizeFromSku, sizeFromTitle } from './match-inventory'
import { resolveOnlineSku, onlineProductIsMapped } from './online-sku-store'

let missingCourierSchemaReported = false

export async function syncTailorOrderStock(admin: SupabaseClient, row: Record<string, unknown>, newImport = false) {
  const dispatch = row.status !== 'Cancelled' && ['FULFILLED', 'SHIPPED'].includes(String(row.fulfillmentStatus || '').toUpperCase())
  if (!dispatch && row.status !== 'Cancelled') return { state: 'unreserved' }
  if (dispatch && row.platform === 'Shopify') {
    const { data, error } = await admin.from('courier_stock_settings').select('enabled').limit(1)
    if (error) {
      if (!['PGRST205', '42P01'].includes(error.code)) throw new Error(`Could not read courier stock policy: ${error.message}`)
      if (!missingCourierSchemaReported) {
        console.warn('Courier pickup stock migration is not installed; retaining Shopify fulfillment stock policy.')
        missingCourierSchemaReported = true
      }
    } else if (data?.[0]?.enabled) return { state: 'awaiting_courier_pickup' }
  }
  const { error: setupError } = await admin.from('tailor_inventory_settings').select('id').limit(1)
  if (setupError) {
    if (['PGRST205', '42P01'].includes(setupError.code)) return { pendingSetup: true }
    throw new Error(setupError.message)
  }
  const items = Array.isArray(row.items) && row.items.length ? row.items : [row]
  const lines = new Map<string, { productId: string; size: string; quantity: number }>()
  if (!row.stockDeductedAt && row.status !== 'Cancelled') {
    for (const item of items as Record<string, unknown>[]) {
      const title = String(item.outfitName || item.title || row.outfitName || '')
      const sku = String(item.sku || row.sku || '')
      const explicitSize = String(item.size || item.variantTitle || item.variant_title || (items.length === 1 ? row.size || '' : ''))
      const standard = await resolveOnlineSku(admin, sku, String(row.platform || ''))
      const size = standard?.size || explicitSize.toUpperCase().match(/\b(XXS|XS|S|M|L|XL|XXL|XXXL|FREE)\b/)?.[1] || sizeFromSku(sku) || sizeFromTitle(title)
      const quantity = Number(item.qty ?? item.quantity ?? (items.length === 1 ? row.quantity : 0))
      const outfit = item.outfitId || (items.length === 1 ? row.outfitId : null)
      if (standard && outfit && standard.product_id !== String(outfit)) throw new Error(`Order ${row.orderNumber}: saved product conflicts with standard SKU ${sku}. Review the order before dispatch.`)
      if (!standard && outfit && await onlineProductIsMapped(admin, String(outfit))) throw new Error(`Order ${row.orderNumber}: SKU ${sku || '(missing)'} is not mapped to this standardised product.`)
      const productId = standard?.product_id || (outfit ? String(outfit) : (await findOutfitByTitle(admin, title, sku, String(row.platform || '')))?.id)
      if (!productId || !size || !Number.isInteger(quantity) || quantity <= 0) {
        throw new Error(`Order ${row.orderNumber}: match product, size and quantity for ${title || sku || 'order item'} before inventory processing`)
      }
      const key = `${productId}:${size}`
      const previous = lines.get(key)
      lines.set(key, { productId, size, quantity: quantity + (previous?.quantity || 0) })
    }
  }
  const { data, error } = await admin.rpc('tailor_sync_order', {
    p_order_id: String(row.id), p_lines: Array.from(lines.values()), p_dispatch: dispatch,
    p_actor: `${row.platform} sync`, p_new_import: newImport,
  })
  if (error) throw new Error(`Order ${row.orderNumber}: ${error.message}`)
  return data
}