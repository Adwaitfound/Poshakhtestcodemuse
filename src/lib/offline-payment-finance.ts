export const PAYMENT_MODES = ['Cash', 'UPI', 'Card', 'Bank Transfer'] as const
export type PaymentMode = typeof PAYMENT_MODES[number]
export type DigitalPaymentMode = Exclude<PaymentMode, 'Cash'>

export interface FinanceReceipt {
  orderId: string
  receiptIndex: number
  orderNumber: string
  customerName: string
  amount: number
  receivedAt: string | null
  paymentMode: PaymentMode | 'Unclassified'
}
export interface BankSettlement {
  id: string
  paymentMode: DigitalPaymentMode
  grossAmount: number
  bankAmount: number
  fees: number
  settledDate: string
  reference: string
  notes: string
  recordedBy: string
  voidedAt?: string | null
  voidReason?: string
}
export interface PaymentFinanceReport {
  receipts: FinanceReceipt[]
  balances: { paymentMode: DigitalPaymentMode; netCollected: number; settled: number; outstanding: number }[]
  settlements: BankSettlement[]
  unknownDatedAmount: number
  undatedAmount: number
}
export function paymentMode(value: unknown): PaymentMode | 'Unclassified' {
  return PAYMENT_MODES.find(mode => mode.toLowerCase() === String(value || '').trim().toLowerCase()) || 'Unclassified'
}
export function paymentBreakdown(receipts: FinanceReceipt[]) {
  return [...PAYMENT_MODES, 'Unclassified' as const].map(mode => {
    const selected = receipts.filter(receipt => receipt.paymentMode === mode)
    const collected = selected.reduce((sum, receipt) => sum + Math.max(0, Math.round(receipt.amount * 100)), 0)
    const refunds = selected.reduce((sum, receipt) => sum + Math.max(0, -Math.round(receipt.amount * 100)), 0)
    return { paymentMode: mode, collected: collected / 100, refunds: refunds / 100, net: (collected - refunds) / 100, count: selected.length }
  })
}
