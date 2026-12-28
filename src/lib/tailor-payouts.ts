import { tailoringStage } from './customer-tailoring'
import { indiaDate, orderBusinessDate } from './offline-order-dates'

export type TailorRates = Record<string, Record<string, number>>

export interface TailorPayoutJob {
  orderId: string
  orderNumber: string
  customerName: string
  garment: string
  quantity: number
  unitCost: number | null
  amount: number | null
  stage: string
  date: string
  rateSource: 'Set on this outfit' | 'Saved at assignment' | 'Current rate' | 'Rate missing'
}

export interface TailorPayout {
  tailor: string
  stitched: { garments: number; amount: number; missingRate: number }
  withTailor: { garments: number; amount: number; missingRate: number }
  stitchedJobs: TailorPayoutJob[]
  withTailorJobs: TailorPayoutJob[]
}

const STITCHED = ['Received from tailor', 'QC', 'Ready', 'Delivered']
const WITH_TAILOR = ['Assigned', 'Sent to tailor', 'Rework']

export function rateFor(rates: TailorRates, tailor: string, garment: string): number | null {
  const byService = rates[tailor] || {}
  const key = Object.keys(byService).find(service => service.toLowerCase() === String(garment || '').toLowerCase())
  return key === undefined ? null : byService[key]
}

function receivedDate(job: any, order: any): string {
  const history = Array.isArray(job.tailoringHistory) ? job.tailoringHistory : []
  const received = [...history].reverse().find((event: any) => event?.action === 'receive' || event?.stage === 'Received from tailor')
  const at = received?.at || received?.performedAt
  const parsed = at ? new Date(at) : null
  if (parsed && Number.isFinite(parsed.getTime())) return indiaDate(parsed)
  try { return orderBusinessDate(order) } catch { return '' }
}

/** Garments count as stitched (owed) once received back from the tailor, dated by that handover. */
/** Outfit cost order: cost set on the outfit, cost saved at assignment, tailor's own rate, then the outfit-type cost. */
export function tailorPayouts(orders: any[], tailors: string[], rates: TailorRates, start: string, end: string,
  costs: { overrides?: Map<string, number>; serviceRates?: TailorRates[string] } = {}): TailorPayout[] {
  const result = new Map<string, TailorPayout>(tailors.map(tailor => [tailor, {
    tailor, stitched: { garments: 0, amount: 0, missingRate: 0 }, withTailor: { garments: 0, amount: 0, missingRate: 0 }, stitchedJobs: [], withTailorJobs: [],
  }]))
  for (const order of orders) {
    if (order.status === 'Cancelled') continue
    for (const job of Array.isArray(order.garments) ? order.garments : []) {
      const payout = result.get(job.tailorName)
      if (!payout) continue
      const stage = tailoringStage(job, order)
      const stitched = STITCHED.includes(stage)
      if (!stitched && !WITH_TAILOR.includes(stage)) continue
      const date = stitched ? receivedDate(job, order) : ''
      if (stitched && (!date || date < start || date > end)) continue
      const quantity = Math.max(1, Number(job.quantity) || 1)
      const saved = typeof job.tailorCost === 'number' && Number.isFinite(job.tailorCost) ? job.tailorCost : null
      const override = costs.overrides?.get(`${order.id}:${job.id}`) ?? null
      const unitCost = override ?? saved ?? rateFor(rates, payout.tailor, job.type) ?? rateFor({ type: costs.serviceRates || {} }, 'type', job.type)
      const line: TailorPayoutJob = {
        orderId: order.id, orderNumber: order.orderNumber || '', customerName: order.customerName || '', garment: job.type || 'Garment',
        quantity, unitCost, amount: unitCost === null ? null : unitCost * quantity, stage, date,
        rateSource: override !== null ? 'Set on this outfit' : saved !== null ? 'Saved at assignment' : unitCost !== null ? 'Current rate' : 'Rate missing',
      }
      const bucket = stitched ? payout.stitched : payout.withTailor
      bucket.garments += quantity
      if (line.amount === null) bucket.missingRate += quantity
      else bucket.amount += line.amount
      ;(stitched ? payout.stitchedJobs : payout.withTailorJobs).push(line)
    }
  }
  const payouts = Array.from(result.values())
  payouts.forEach(payout => payout.stitchedJobs.sort((a, b) => b.date.localeCompare(a.date)))
  return payouts
}
