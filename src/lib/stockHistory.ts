/**
 * Stock-history logger. Records every fabric/outfit stock change to the
 * `stock_history` table so the UI can render an audit trail per item.
 *
 * Failures are swallowed (logged in dev) — never let history-write block the
 * main stock mutation it accompanies.
 */

export type StockHistoryType =
  | 'ORDER_DEDUCT'
  | 'ORDER_RESTORE'
  | 'EXCHANGE_OUT'
  | 'EXCHANGE_IN'
  | 'QUICK_ADD'
  | 'QUICK_REMOVE'
  | 'SEND_TO_FC'
  | 'SEND_TO_FBA'
  | 'PRODUCTION_IN'

export interface StockHistoryEntry {
  fabricId: string
  type: StockHistoryType
  qtyChange: number          // signed: +ve add, -ve remove
  size?: string | null
  newTotal?: number | null
  orderId?: string | null
  orderNumber?: string | null
  source?: string | null     // 'Amazon', 'Shopify', 'Manual', 'FC Transfer', ...
  userEmail?: string | null
  notes?: string | null
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type AnyClient = any

export async function logStockChange(
  client: AnyClient,
  entry: StockHistoryEntry,
): Promise<void> {
  if (!client || !entry?.fabricId || !entry?.type) return
  try {
    const payload = {
      fabric_id: entry.fabricId,
      type: entry.type,
      size: entry.size ?? null,
      qty_change: entry.qtyChange,
      new_total: entry.newTotal ?? null,
      order_id: entry.orderId ?? null,
      order_number: entry.orderNumber ?? null,
      source: entry.source ?? null,
      user_email: entry.userEmail ?? null,
      notes: entry.notes ?? null,
    }
    const { error } = await client.from('stock_history').insert(payload)
    if (error) {
      console.error('[stockHistory] insert failed', error.code, error.message)
    }
  } catch (e) {
    if (process.env.NODE_ENV !== 'production') {
      console.debug('[stockHistory] threw', e)
    }
  }
}
