// Per-tailoring-job payment allocation for partial delivery.
//
// A combined bill keeps one total and one cumulative paid amount. When a
// customer takes only one of several tailoring jobs, staff charge only that
// job: any unallocated advance already on the bill is applied to that job
// first, then only the remaining balance for that job is collected. The
// allocation ledger below records exactly which rupees belong to which job,
// so the same advance can never be counted twice and the remaining jobs stay
// separately payable when they are taken.
//
// Buckets: one per tailoring garment (service + add-ons) plus a "products"
// bucket for stock/material lines when present. A bill discount is shared
// across buckets in proportion to their gross charge so bucket charges always
// sum exactly to the bill total. This mirrors the SQL helpers in
// supabase/migrations/202612310012_job_partial_delivery_payment.sql — keep
// the two in step.

export interface JobPaymentAllocation {
  id: string
  /** Garment/job id, or 'products' for stock/material lines. */
  jobId: string
  amount: number
  source: 'advance' | 'collection' | 'correction-reversal'
  paymentMode?: string
  at?: string
  by?: string
  note?: string
}

export interface AllocationBucket {
  jobId: string
  label: string
  grossCharge: number
  discountShare: number
  /** Net charge for this job/bucket after its discount share. */
  charge: number
  allocatedPaid: number
  balance: number
  status: 'Paid' | 'Part paid' | 'Unpaid'
}

export interface JobPaymentSummary {
  buckets: AllocationBucket[]
  total: number
  paid: number
  /** Advance on the bill not yet assigned to any job. */
  unallocatedAdvance: number
  /** Allocations exceed recorded paid (should not happen; surfaced, not hidden). */
  overAllocated: number
}

interface AllocationOrder {
  items?: { qty?: number; price?: number }[]
  garments?: { id?: string; type?: string; quantity?: number; serviceCharge?: number | string; addonCharges?: number | string }[]
  totalBill?: number
  totalAmount?: number
  advancePaid?: number
  paidAmount?: number
  discountTotal?: number
  jobPaymentAllocations?: JobPaymentAllocation[]
  status?: string
}

const round2 = (value: number) => Math.round(value * 100) / 100
const amount = (value: unknown) => {
  const parsed = Number(value || 0)
  return Number.isFinite(parsed) ? parsed : 0
}

export function jobPaymentSummary(order: AllocationOrder): JobPaymentSummary {
  const total = round2(amount(order.totalBill ?? order.totalAmount))
  const paid = round2(amount(order.advancePaid ?? order.paidAmount))
  const discount = round2(Math.max(0, amount(order.discountTotal)))
  const productsGross = round2((order.items || []).reduce((sum, item) => sum + amount(item.price) * amount(item.qty), 0))
  const raw: { jobId: string; label: string; grossCharge: number }[] = []
  if (productsGross > 0) raw.push({ jobId: 'products', label: 'Products / material', grossCharge: productsGross })
  for (const garment of order.garments || []) {
    if (!garment.id) continue
    raw.push({
      jobId: garment.id,
      label: `${garment.type || 'Garment'}${Number(garment.quantity) > 1 ? ` × ${garment.quantity}` : ''}`,
      grossCharge: round2(amount(garment.serviceCharge) + amount(garment.addonCharges)),
    })
  }
  const grossTotal = round2(raw.reduce((sum, bucket) => sum + bucket.grossCharge, 0))
  // Legacy bills can carry charges outside items/garments; keep buckets
  // summing to the bill total instead of inventing or dropping rupees.
  const otherGross = round2(total + discount - grossTotal)
  if (Math.abs(otherGross) >= 0.01) raw.push({ jobId: 'other', label: 'Other charges', grossCharge: otherGross })
  const shareBase = round2(raw.reduce((sum, bucket) => sum + bucket.grossCharge, 0))
  let discountAssigned = 0
  const buckets = raw.map((bucket, index) => {
    const discountShare = discount <= 0 || shareBase <= 0 ? 0
      : index === raw.length - 1 ? round2(discount - discountAssigned)
        : round2(discount * bucket.grossCharge / shareBase)
    discountAssigned = round2(discountAssigned + discountShare)
    const charge = round2(bucket.grossCharge - discountShare)
    const allocatedPaid = round2((order.jobPaymentAllocations || [])
      .filter(entry => entry.jobId === bucket.jobId)
      .reduce((sum, entry) => sum + amount(entry.amount), 0))
    const balance = order.status === 'Cancelled' ? 0 : round2(Math.max(0, charge - allocatedPaid))
    return {
      ...bucket, discountShare, charge, allocatedPaid, balance,
      status: balance <= 0 && charge > 0 ? 'Paid' as const : allocatedPaid > 0 ? 'Part paid' as const : 'Unpaid' as const,
    }
  })
  const allocatedTotal = round2(buckets.reduce((sum, bucket) => sum + bucket.allocatedPaid, 0))
  return {
    buckets, total, paid,
    unallocatedAdvance: round2(Math.max(0, paid - allocatedTotal)),
    overAllocated: round2(Math.max(0, allocatedTotal - paid)),
  }
}

export interface JobCollectionPlan {
  bucket: AllocationBucket
  /** Existing unallocated advance applied to this job (no new money). */
  applyAdvance: number
  /** New money to collect now so this job is paid in full. */
  collectNow: number
  /** Balance left on this job after applying advance + collecting collectNow. */
  balanceAfter: number
  /** Balance still payable later for the other jobs/buckets. */
  otherBalance: number
}

/** Plan charging only one job: advance first, then collect the rest of that job only. */
export function planJobCollection(order: AllocationOrder, jobId: string, collectOverride?: number): JobCollectionPlan {
  const summary = jobPaymentSummary(order)
  const bucket = summary.buckets.find(entry => entry.jobId === jobId)
  if (!bucket) throw new Error('Tailoring job not found on this bill')
  const applyAdvance = round2(Math.min(summary.unallocatedAdvance, bucket.balance))
  const maxCollect = round2(bucket.balance - applyAdvance)
  const collectNow = collectOverride === undefined ? maxCollect : round2(collectOverride)
  if (!Number.isFinite(collectNow) || collectNow < 0 || collectNow > maxCollect + 0.001
    || Math.abs(collectNow * 100 - Math.round(collectNow * 100)) > 0.000001) {
    throw new Error(`Collect between 0 and ${maxCollect} for this job; the rest stays payable when the other jobs are taken`)
  }
  return {
    bucket, applyAdvance, collectNow,
    balanceAfter: round2(bucket.balance - applyAdvance - collectNow),
    otherBalance: round2(summary.buckets.filter(entry => entry.jobId !== jobId)
      .reduce((sum, entry) => sum + entry.balance, 0)),
  }
}
