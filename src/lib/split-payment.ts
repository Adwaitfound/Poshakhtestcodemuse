export const PAYMENT_MODES = ['Cash', 'UPI', 'Card', 'Bank Transfer'] as const
export type PaymentMode = typeof PAYMENT_MODES[number]
export type SplitPaymentAmounts = Record<PaymentMode, string>
export type PaymentPart = { paymentMode: PaymentMode; amount: number }

export function emptySplitPayment(): SplitPaymentAmounts {
  return { Cash: '', UPI: '', Card: '', 'Bank Transfer': '' }
}

export function splitPaymentParts(amounts: SplitPaymentAmounts, paid: number): PaymentPart[] {
  const parts: PaymentPart[] = []
  for (const paymentMode of PAYMENT_MODES) {
    const raw = amounts[paymentMode].trim()
    if (!raw) continue
    if (!/^\d+(?:\.\d{1,2})?$/.test(raw)) throw new Error('Enter valid payment amounts with at most two decimal places')
    const amount = Number(raw)
    if (!Number.isSafeInteger(amount * 100) && Math.abs(Math.round(amount * 100) - amount * 100) > 0.000001) throw new Error('Enter valid payment amounts with at most two decimal places')
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000000) throw new Error('Each payment must be between zero and ₹1,00,00,000')
    if (amount > 0) parts.push({ paymentMode, amount })
  }
  if (parts.length < 2) throw new Error('Enter amounts for at least two payment methods')
  const cents = parts.reduce((sum, part) => sum + Math.round(part.amount * 100), 0)
  if (cents !== Math.round(paid * 100) || Math.abs(paid * 100 - Math.round(paid * 100)) > 0.000001) {
    throw new Error('Split amounts must equal the amount paid now')
  }
  return parts
}
