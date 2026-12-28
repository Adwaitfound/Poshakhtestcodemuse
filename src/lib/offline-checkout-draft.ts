import type { CheckoutJob, CheckoutLine } from './unified-checkout'
import type { CheckoutDiscount } from './offline-discounts'
import type { SplitPaymentAmounts } from './split-payment'

export type TailoringView = 'customer' | 'garment' | 'design' | 'details' | 'review' | 'payment'
export type ProductView = 'customer' | 'products' | 'review' | 'payment'

export interface CheckoutDraftData {
  lines: CheckoutLine[]
  customerJobs: CheckoutJob[]
  customerName: string
  customerId: string
  phone: string
  address: string
  orderDate: string
  advance: string
  paymentMode: string
  splitPayment?: SplitPaymentAmounts
  notes: string
  step: number
  tailoringView?: TailoringView
  productView?: ProductView
  expandedJob: string
  jobSections: Record<string, number>
  discountSelection: CheckoutDiscount['selection']
  orderId: string
  relatedProductOrderId?: string
  editing?: {
    orderId: string
    expectedRevision: number
    reason: string
    preserveDiscount: boolean
  }
}
export interface CheckoutDraftSummary {
  id: string
  revision: number
  updated_at: string
  customerName: string
  jobCount: string
}
