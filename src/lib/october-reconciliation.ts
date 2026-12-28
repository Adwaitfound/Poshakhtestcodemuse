export const OCTOBER_START = '2026-09-30T18:30:00Z'
export const OCTOBER_END = '2026-10-31T18:30:00Z'
export interface MoneySet { shopMoney: { amount: string; currencyCode: string } }
export interface OctoberShopifyOrder {
  id: string; name: string; createdAt: string; cancelledAt: string | null
  displayFinancialStatus: string; displayFulfillmentStatus: string; paymentGatewayNames: string[]
  totalPriceSet: MoneySet; currentTotalPriceSet: MoneySet; currentTotalTaxSet: MoneySet
  totalRefundedSet: MoneySet
  transactions: Array<{ kind: string; status: string; gateway: string; amountSet: MoneySet; processedAt: string }>
  lineItems: { nodes: Array<{ title: string; sku: string | null; quantity: number; variantTitle: string | null; discountedTotalSet: MoneySet }>; pageInfo: { hasNextPage: boolean } }
  fulfillments: Array<{ status: string; trackingInfo: Array<{ number: string | null }> }>
}
export interface OctoberLocalOrder {
  id: string; shopifyOrderId: string | null; orderNumber: string | null; platform: string | null
  orderDate: string | null; createdAt: string | null; status: string | null; quantity: number | null
  productionCostPerPiece: number | null; stitchingCost: number | null; fabricCost: number | null
  finalSellingPrice: number | null; items: unknown
}
export interface OctoberBankRow {
  id: string; txn_date: string; reference: string | null; particulars: string | null
  account: string | null; credit: number | string | null; debit: number | string | null
  subcategory: string | null; is_owner_capital: boolean | null; is_internal_transfer: boolean | null
}
export interface OctoberReceipt { id: string; data: { date?: string; productName?: string; productId?: string; earnedAmount?: number; actualTotalCost?: number; estimatedLabourCost?: number; actualFabricMetres?: number; workflow?: string } }
export interface OctoberLedger { document_id: string; data: { date?: string; qcStatus?: string; type?: string; product?: string; tailor?: string; amount?: number | string | null; note?: string; periodStart?: string; periodEnd?: string; deletedAt?: string; voidedAt?: string } }
export const OCTOBER_QUERY = `query OctoberReconciliation($after: String) {
  orders(first:100,after:$after,sortKey:CREATED_AT,query:"created_at:>='2026-09-30T18:30:00Z' AND created_at:<'2026-10-31T18:30:00Z'") {
    pageInfo { hasNextPage endCursor }
    nodes {
      id name createdAt cancelledAt displayFinancialStatus displayFulfillmentStatus paymentGatewayNames
      totalPriceSet { shopMoney { amount currencyCode } }
      currentTotalPriceSet { shopMoney { amount currencyCode } }
      currentTotalTaxSet { shopMoney { amount currencyCode } }
      totalRefundedSet { shopMoney { amount currencyCode } }
      transactions(first:100) { kind status gateway processedAt amountSet { shopMoney { amount currencyCode } } }
      lineItems(first:100) {
        nodes { title sku quantity variantTitle discountedTotalSet { shopMoney { amount currencyCode } } }
        pageInfo { hasNextPage }
      }
      fulfillments { status trackingInfo { number } }
    }
  }
}`

export function paise(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const text = String(value).trim()
  if (!/^-?\d+(?:\.\d{1,2})?$/.test(text)) return null
  const negative = text.startsWith('-')
  const [whole, fraction = ''] = text.replace(/^-/, '').split('.')
  const result = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(result) ? (negative ? -result : result) : null
}
const money = (value: MoneySet) => {
  if (value.shopMoney.currencyCode !== 'INR') throw new Error('October contains non-INR amounts; currency conversion must be reviewed')
  const amount = paise(value.shopMoney.amount)
  if (amount === null) throw new Error('Invalid financial amount in Shopify response')
  return amount
}
export function octoberDate(value: string | null | undefined): boolean {
  if (!value) return false
  // Date-only saved order values represent Indian business dates.
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value >= '2026-10-01' && value < '2026-11-01'
  const parsed = Date.parse(value)
  return Number.isFinite(parsed) && parsed >= Date.parse(OCTOBER_START) && parsed < Date.parse(OCTOBER_END)
}
export function paymentType(gateways: string[]) {
  const names = gateways.map(value => value.toLowerCase().trim())
  if (names.some(value => /ppcod|partial.*cod|partially.*cod/.test(value))) return 'Mixed / review'
  const cod = names.some(value => /\bcod\b|cash on delivery|cash_on_delivery/.test(value))
  const prepaid = names.some(value => /razorpay|easebuzz|payu|paypal|stripe|shopify payments|phonepe|cashfree|paytm|gokwik (upi|cards|netbanking)/.test(value))
  if ((cod || prepaid) && names.some(value => value === 'manual')) return 'Mixed / review'
  return cod && prepaid ? 'Mixed / review' : cod ? 'COD' : prepaid ? 'Prepaid' : 'Unknown / manual'
}

export function reconcileOctober(live: OctoberShopifyOrder[], locals: OctoberLocalOrder[], bank: OctoberBankRow[], receipts: OctoberReceipt[], liveAvailable = true, ledger: OctoberLedger[] = []) {
  const totals = { orders: live.length, cancelled: 0, cod: 0, prepaid: 0, unknownPayment: 0,
    bookedIncludingTax: 0, cancelledBookedIncludingTax: 0, currentIncludingTax: 0, currentTax: 0,
    refundedLifetime: 0, successfulCollectionsLifetime: 0, successfulRefundsLifetime: 0,
    octoberCollections: 0, octoberRefunds: 0, bankCredits: 0, bankDebits: 0, settlementCandidateCredits: 0,
    bankRows: 0, productionReceipts: 0, recordedTailorEarned: 0, unallocatedReceiptCost: 0, approvedLedgerRows: 0, approvedLedgerAmount: 0,
    tailorPaymentRows: 0, recordedTailorPaid: 0 }
  const warnings: string[] = []
  const seen = new Set<string>()
  const rows = live.map(order => {
    if (seen.has(order.id)) throw new Error('Duplicate Shopify order encountered; refresh required')
    seen.add(order.id)
    if (!octoberDate(order.createdAt)) throw new Error('Shopify returned an order outside October India time')
    const id = order.id.split('/').at(-1)
    const matches = locals.filter(local => local.platform === 'Shopify' && String(local.shopifyOrderId || '') === id)
    const local = matches.length === 1 ? matches[0] : null
    const issues: string[] = []
    if (matches.length !== 1) issues.push(matches.length ? 'Duplicate imported Shopify identity' : 'Not imported locally')
    if (local && Boolean(order.cancelledAt) !== /cancel/i.test(local.status || '')) issues.push('Local cancellation status differs from Shopify')
    if (order.lineItems.pageInfo.hasNextPage) issues.push('Product list exceeds 100 lines; incomplete')
    if (order.transactions.length >= 100) throw new Error('October order reached the transaction limit; incomplete collection totals were not published')
    const type = paymentType(order.paymentGatewayNames)
    if (type === 'COD') totals.cod++
    else if (type === 'Prepaid') totals.prepaid++
    else totals.unknownPayment++
    const booked = money(order.totalPriceSet), current = money(order.currentTotalPriceSet), refunded = money(order.totalRefundedSet)
    totals.bookedIncludingTax += booked; totals.currentIncludingTax += current
    totals.currentTax += money(order.currentTotalTaxSet); totals.refundedLifetime += refunded
    if (order.cancelledAt) { totals.cancelled++; totals.cancelledBookedIncludingTax += booked }
    let captured = 0, refundedTransactions = 0
    for (const transaction of order.transactions) {
      if (transaction.status !== 'SUCCESS') continue
      if (['SALE', 'CAPTURE'].includes(transaction.kind)) {
        const amount = money(transaction.amountSet); captured += amount
        if (octoberDate(transaction.processedAt)) totals.octoberCollections += amount
      }
      if (transaction.kind === 'REFUND') {
        const amount = money(transaction.amountSet); refundedTransactions += amount
        if (octoberDate(transaction.processedAt)) totals.octoberRefunds += amount
      }
    }
    totals.successfulCollectionsLifetime += captured; totals.successfulRefundsLifetime += refundedTransactions
    if (refunded !== refundedTransactions) issues.push('Refund total differs from successful refund transactions')
    // Recorded costs are evidence to inspect, never automatically actual COGS.
    const unitCost = local ? paise(local.productionCostPerPiece) : null
    const quantity = local?.quantity
    const recordedCost = unitCost !== null && quantity && Number.isInteger(quantity) && quantity > 0 ? unitCost * quantity : null
    issues.push(recordedCost === null ? 'Missing cost allocation' : 'Recorded unit cost unverified; may include ₹600 import default')
    return {
      id: order.id, number: order.name, date: order.createdAt, paymentType: type,
      financialStatus: order.displayFinancialStatus, fulfillmentStatus: order.displayFulfillmentStatus,
      cancelled: !!order.cancelledAt, gateways: order.paymentGatewayNames,
      booked, current, refunded, captured, refundedTransactions, recordedCost,
      products: order.lineItems.nodes.map(item => ({ title: item.title, sku: item.sku, size: item.variantTitle, quantity: item.quantity, total: money(item.discountedTotalSet) })),
      awbs: order.fulfillments.filter(item => item.status === 'SUCCESS').flatMap(item => item.trackingInfo.map(info => info.number).filter((value): value is string => !!value)),
      issues, localId: local?.id || null, settlement: 'Unmatched - settlement breakdown required',
    }
  })
  const bankRows = bank.filter(row => row.txn_date >= '2026-10-01' && row.txn_date < '2026-11-01').map(row => {
    const credit = paise(row.credit), debit = paise(row.debit)
    if (credit === null || debit === null || credit < 0 || debit < 0) throw new Error('Invalid bank amounts; reconcile the imported statement first')
    totals.bankCredits += credit; totals.bankDebits += debit; totals.bankRows++
    const candidate = !row.is_owner_capital && !row.is_internal_transfer && /easebuzz|razorpay|shiprocket|gokwik|blitzscale|cashfree|payu|phonepe/.test(`${row.subcategory || ''} ${row.particulars || ''}`.toLowerCase())
    if (candidate) totals.settlementCandidateCredits += credit
    return { ...row, credit, debit, candidate, matchStatus: 'Unmatched - not allocated to orders' }
  })
  const production = receipts.filter(row => row.data.date && row.data.date >= '2026-10-01' && row.data.date < '2026-11-01').map(row => {
    const earned = paise(row.data.earnedAmount), cost = paise(row.data.actualTotalCost)
    totals.productionReceipts++
    if (earned !== null) totals.recordedTailorEarned += earned
    if (cost !== null) totals.unallocatedReceiptCost += cost
    return { id: row.id, date: row.data.date, product: row.data.productName || row.data.productId || 'Unknown product', earned, cost,
      note: 'Recorded production receipt; not allocated to October sales or verified as paid' }
  })
  const localOctober = locals.filter(order => order.platform === 'Shopify' && octoberDate(order.orderDate || order.createdAt))
  const labour = ledger.filter(row => row.data.date && row.data.date >= '2026-10-01' && row.data.date < '2026-11-01'
    && row.data.type === 'production' && row.data.qcStatus === 'approved' && !row.data.deletedAt && !row.data.voidedAt).map(row => {
    const amount = paise(row.data.amount)
    totals.approvedLedgerRows++
    if (amount !== null) totals.approvedLedgerAmount += amount
    return { id: row.document_id, date: row.data.date, product: row.data.product || 'Unspecified product', tailor: row.data.tailor || 'Unspecified tailor', amount }
  })
  const tailorPayments = ledger.filter(row => octoberDate(row.data.date) && row.data.type === 'payment' && !row.data.deletedAt && !row.data.voidedAt).map(row => {
    const parsed = paise(row.data.amount)
    const amount = parsed !== null && parsed > 0 ? parsed : null
    totals.tailorPaymentRows++
    if (amount !== null) totals.recordedTailorPaid += amount
    return { id: row.document_id, date: row.data.date, tailor: row.data.tailor || 'Unspecified tailor', amount,
      note: row.data.note || '', periodStart: row.data.periodStart || null, periodEnd: row.data.periodEnd || null,
      bankMatch: 'Not matched to bank; do not add ledger payment and bank debit together' }
  })
  const missingInShopify = liveAvailable ? localOctober.filter(order => !seen.has(`gid://shopify/Order/${order.shopifyOrderId}`)).map(order => ({ id: order.id, number: order.orderNumber })) : []
  if (!bankRows.length) warnings.push('No October bank transactions imported. Bank reconciliation is unavailable, not zero income.')
  if (!production.length) warnings.push('No dated October production receipts found. Actual stitching/fabric cost coverage is missing.')
  if (!labour.length) warnings.push('No dated October approved production ledger entries found; recorded actual tailor-work evidence is missing.')
  if (!tailorPayments.length) warnings.push('No dated October tailor payment entries found. Payment coverage is missing, not zero paid.')
  if (tailorPayments.some(row => row.amount === null)) warnings.push('Some tailor payments have missing/invalid amounts. The recorded payment sum is incomplete.')
  if (production.some(row => row.earned === null || row.cost === null)) warnings.push('Some production receipts have missing/invalid amounts. Recorded totals cover valid amounts only, not complete cost evidence.')
  if (labour.some(row => row.amount === null)) warnings.push('Some approved tailor ledger amounts are missing/invalid. The recorded sum is incomplete.')
  warnings.push('No order-level gateway payout or Shiprocket remittance/invoice allocations exist in this review. Bank credits are not matched to orders.')
  warnings.push('Shipping fees charged to customers are not courier costs. No verified order profit or net business profit is calculated.')
  warnings.push('Tailor ledger payments are recorded payouts, separate from approved work earned. They are not added to bank debits or work costs. Payment dates may settle earlier work; no October closing tailor balance or sold-order COGS is inferred.')
  warnings.push('Order totals are current Shopify snapshots. Collections/refunds are for the October-created order cohort; they exclude October payments on earlier orders.')
  return { month: 'October 2026', currency: 'INR', amounts: 'integer paise', totals, rows, bankRows, production, labour, tailorPayments, missingInShopify, warnings,
    verifiedProfit: null, bankMatchedOrders: 0, actualCostAllocatedOrders: 0, liveAvailable }
}
