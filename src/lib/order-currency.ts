type Rate = { gbpPerInr?: number } | null | undefined

/** Bill fields needed to show a UK Customer App order in pounds. */
export type MarketBill = {
  appMarket?: 'GB'
  quote?: { uk?: { rate?: Rate } } | null
  appPaymentRate?: Rate
  appExchangeRate?: Rate
}

const valid = (rate: Rate) => typeof rate?.gbpPerInr === 'number' && Number.isFinite(rate.gbpPerInr) && rate.gbpPerInr > 0 && rate.gbpPerInr < 1
  ? rate.gbpPerInr : null

/** Rate the customer was charged at (paid), else the sent quote's, else the rate when the request arrived. */
export function ukRate(bill: MarketBill): number | null {
  if (bill.appMarket !== 'GB') return null
  return valid(bill.appPaymentRate) ?? valid(bill.quote?.uk?.rate) ?? valid(bill.appExchangeRate)
}

const inr = (value: number) => `₹${value.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`
const gbp = (value: number) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(value)

/**
 * Formatter for one bill's amounts. UK bill ledgers stay in INR (Indian price x3) for accounting;
 * staff see them in GBP at the order's own rate.
 */
export function billMoney(bill: MarketBill): (ledgerInr: number) => string {
  const rate = ukRate(bill)
  return rate ? (value: number) => gbp(Math.round(value * rate * 100) / 100) : inr
}

/** UK quote estimates are saved as the Indian base price; the customer price is 3x, then converted. */
export function quoteEstimateLedger(bill: MarketBill, estimate: number) {
  return bill.appMarket === 'GB' ? estimate * 3 : estimate
}

/** Card/border colours: UK app orders are fuchsia, India app orders sky. */
export function appOrderTone(bill: MarketBill & { source?: string }) {
  if (bill.source !== 'customer-app') return null
  return bill.appMarket === 'GB' ? 'border-fuchsia-400 bg-fuchsia-950/40 hover:border-fuchsia-300' : 'border-sky-400/70 bg-sky-950/30 hover:border-sky-300'
}
