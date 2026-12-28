import type { CustomerAppQuote } from './offline-bill'

export const CUSTOMER_APP_ORDERS_URL = 'https://shop.poshakhfabrics.com/orders'

const rupees = (value: unknown) => {
  const amount = typeof value === 'string' && value.trim() ? Number(value) : value
  return typeof amount === 'number' && Number.isFinite(amount) && amount >= 0 && amount <= 1_000_000 ? Math.round(amount) : null
}
const inr = (value: number) => `₹${value.toLocaleString('en-IN')}`
const gbp = (value: number) => new Intl.NumberFormat('en-GB', { style: 'currency', currency: 'GBP' }).format(value)

export async function ukCustomerAppQuote(input: Record<string, unknown>, sentBy: string, previous?: CustomerAppQuote, fetcher: typeof fetch = fetch) {
  const base = customerAppQuote(input, sentBy)
  if ('error' in base) return base
  const response = await fetcher('https://api.frankfurter.dev/v1/latest?base=INR&symbols=GBP', { cache: 'no-store', signal: AbortSignal.timeout(10_000) })
  if (!response.ok) throw new Error(`UK exchange rate HTTP ${response.status}`)
  const data = await response.json() as { base?: string; amount?: number; date?: string; rates?: { GBP?: number } }
  const gbpPerInr = data.rates?.GBP
  const date = data.date || ''
  const at = Date.parse(`${date}T00:00:00Z`)
  if (data.base !== 'INR' || data.amount !== 1 || typeof gbpPerInr !== 'number' || !Number.isFinite(gbpPerInr) || gbpPerInr <= 0 || gbpPerInr >= 1
    || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isFinite(at) || at > Date.now() + 86_400_000 || Date.now() - at > 7 * 86_400_000) throw new Error('UK exchange rate is missing or out of date')
  const parsed = customerAppQuote({ ...input, fabric: base.quote.fabric * 3, tailoring: base.quote.tailoring * 3 }, sentBy, new Date(), previous)
  if ('error' in parsed) return parsed
  const convert = (value: number) => Math.round((value * gbpPerInr + Number.EPSILON) * 100) / 100
  const fabric = convert(parsed.quote.fabric)
  const tailoring = convert(parsed.quote.tailoring)
  const deposit = Math.round(tailoring * 20) / 100
  parsed.quote.uk = { fabric, tailoring, deposit, balance: Math.round((tailoring - deposit) * 100) / 100,
    dueNow: Math.round((fabric + deposit) * 100) / 100, total: Math.round((fabric + tailoring) * 100) / 100,
    currency: 'GBP', rate: { gbpPerInr, date }, base: { fabric: base.quote.fabric, tailoring: base.quote.tailoring } }
  if (parsed.quote.uk.dueNow < 0.01) return { error: 'The GBP amount to pay must be at least one penny' }
  return parsed
}

/** The customer pays fabric + 20% of tailoring now; the deposit is fully refundable until production starts. */
export function customerAppQuote(input: Record<string, unknown>, sentBy: string, now = new Date(), previous?: CustomerAppQuote): { quote: CustomerAppQuote } | { error: string } {
  const fabric = rupees(input.fabric)
  const tailoring = rupees(input.tailoring)
  if (fabric === null || tailoring === null) return { error: 'Enter fabric and tailoring prices in rupees' }
  const deposit = Math.round(tailoring * 0.2)
  const dueNow = fabric + deposit
  if (dueNow < 1) return { error: 'The amount to pay now must be at least ₹1' }
  const readyBy = typeof input.readyBy === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(input.readyBy) ? input.readyBy : ''
  const message = typeof input.message === 'string' ? input.message.trim().slice(0, 600) : ''
  const revision = previous ? (previous.revision || 1) + 1 : 1
  return { quote: { fabric, tailoring, deposit, balance: tailoring - deposit, dueNow, dueNowPaise: dueNow * 100, message, readyBy, sentAt: now.toISOString(), sentBy,
    revision, ...(previous ? { previousDueNow: previous.dueNow } : {}), callRequested: input.callRequested === true } }
}

export function customerAppQuoteMessage(ref: string, customerName: string, quote: CustomerAppQuote) {
  const amounts = quote.uk || quote
  const money = quote.uk ? gbp : inr
  const name = customerName.trim().split(/\s+/)[0]
  const readyBy = quote.readyBy ? new Date(`${quote.readyBy}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : ''
  const updated = (quote.revision || 1) > 1
  return [`Hi ${name || 'there'}, ${updated ? `your Poshakh custom design quote for #${ref} has been updated` : `your Poshakh custom design quote for #${ref} is ready`}.`,
    quote.callRequested ? 'Your designer would like to get in touch to go over your design. Reply here with a good time to call.' : '',
    amounts.fabric ? `Fabric: ${money(amounts.fabric)}` : '', `Tailoring: ${money(amounts.tailoring)}`,
    `Pay now to confirm: ${money(amounts.dueNow)}${amounts.tailoring ? ` (includes the 20% tailoring deposit of ${money(amounts.deposit)}, fully refundable until production starts)` : ''}`,
    amounts.balance ? `Balance ${money(amounts.balance)} is paid after you approve the design.` : '',
    quote.uk ? 'Made in India, via our UK warehouse and a local courier. Shipping included. Updates by email or WhatsApp.' : '',
    readyBy ? `Ready by: ${readyBy}` : '', quote.message || '',
    `Review and approve the cost in the Poshakh app: ${CUSTOMER_APP_ORDERS_URL}`].filter(Boolean).join('\n')
}

/** Approved WhatsApp template parameters: {{1}} first name, {{2}} garment / request, {{3}} amount to pay now. */
export function customerAppQuoteTemplate(customerName: string, title: string, quote: CustomerAppQuote) {
  return [customerName.trim().split(/\s+/)[0] || 'there', title, quote.uk ? gbp(quote.uk.dueNow) : inr(quote.dueNow)]
}
