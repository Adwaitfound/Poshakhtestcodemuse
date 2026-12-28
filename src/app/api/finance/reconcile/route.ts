import { NextRequest, NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()

async function rest(path: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
    },
    cache: 'no-store',
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`PostgREST ${res.status}: ${text}`)
  return text ? JSON.parse(text) : []
}

interface OrderRow {
  platform?: string | null
  source?: string | null
  finalSellingPrice?: number | null
  sellingPrice?: number | null
  orderTotal?: number | null
  orderDate?: string | null
  createdAt?: string | null
  status?: string | null
}

interface BankRow {
  txn_date: string
  credit: number
  is_revenue: boolean
  subcategory: string | null
  particulars: string
}

function monthKey(d?: string | null) {
  if (!d) return ''
  return d.slice(0, 7) // YYYY-MM
}

function platformBucket(o: OrderRow): 'Shopify' | 'Amazon' | 'Other' {
  const p = (o.platform || o.source || '').toLowerCase()
  if (p.includes('shopify')) return 'Shopify'
  if (p.includes('amazon')) return 'Amazon'
  return 'Other'
}

// Map Shopify/Amazon order revenue → the bank subcategories that settle each channel.
// Shopify: Easebuzz (website PA), Razorpay (also website PA), Shiprocket COD, Gokwik
// Amazon: Amazon Payout (NEFT DEUTH... "AMAZON SELLER SERVICE")
const BANK_BUCKETS: Record<'Shopify' | 'Amazon', string[]> = {
  Shopify: ['Easebuzz / Website', 'Razorpay', 'Shiprocket COD', 'Gokwik', 'Ecom Refund'],
  Amazon: ['Amazon Payout'],
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url)
    const from = url.searchParams.get('from') || '2026-01-01'
    const to = url.searchParams.get('to') || '2099-12-31'

    // Orders — filter by orderDate range (falls back to createdAt in grouping)
    const ordersQ =
      `production_orders?select=platform,source,finalSellingPrice,sellingPrice,orderTotal,orderDate,createdAt,status` +
      `&orderDate=gte.${from}&orderDate=lte.${to}T23:59:59` +
      `&limit=20000`
    const orders = ((await rest(ordersQ)) as OrderRow[]) || []

    const bankQ =
      `bank_transactions?select=txn_date,credit,is_revenue,subcategory,particulars` +
      `&is_revenue=eq.true` +
      `&txn_date=gte.${from}&txn_date=lte.${to}` +
      `&limit=20000`
    const bank = ((await rest(bankQ)) as BankRow[]) || []

    // Aggregate orders by month + platform
    type MonthAgg = {
      month: string
      shopifyOrders: number
      shopifyGross: number
      amazonOrders: number
      amazonGross: number
      otherOrders: number
      otherGross: number
      bankShopify: number
      bankAmazon: number
      bankOther: number
    }
    const months: Record<string, MonthAgg> = {}
    const m = (k: string): MonthAgg =>
      (months[k] ||= {
        month: k,
        shopifyOrders: 0,
        shopifyGross: 0,
        amazonOrders: 0,
        amazonGross: 0,
        otherOrders: 0,
        otherGross: 0,
        bankShopify: 0,
        bankAmazon: 0,
        bankOther: 0,
      })

    for (const o of orders) {
      const mk = monthKey(o.orderDate || o.createdAt)
      if (!mk) continue
      // Skip cancelled orders for reconciliation
      if ((o.status || '').toLowerCase().includes('cancel')) continue
      const price =
        Number(o.finalSellingPrice) || Number(o.sellingPrice) || Number(o.orderTotal) || 0
      const b = m(mk)
      const bucket = platformBucket(o)
      if (bucket === 'Shopify') {
        b.shopifyOrders += 1
        b.shopifyGross += price
      } else if (bucket === 'Amazon') {
        b.amazonOrders += 1
        b.amazonGross += price
      } else {
        b.otherOrders += 1
        b.otherGross += price
      }
    }

    for (const t of bank) {
      const mk = monthKey(t.txn_date)
      if (!mk) continue
      const sub = (t.subcategory || '').trim()
      const b = m(mk)
      if (BANK_BUCKETS.Shopify.includes(sub)) b.bankShopify += Number(t.credit) || 0
      else if (BANK_BUCKETS.Amazon.includes(sub)) b.bankAmazon += Number(t.credit) || 0
      else b.bankOther += Number(t.credit) || 0
    }

    const list = Object.values(months).sort((a, b) => a.month.localeCompare(b.month))

    // Totals
    const totals = list.reduce(
      (acc, r) => {
        acc.shopifyOrders += r.shopifyOrders
        acc.shopifyGross += r.shopifyGross
        acc.amazonOrders += r.amazonOrders
        acc.amazonGross += r.amazonGross
        acc.otherOrders += r.otherOrders
        acc.otherGross += r.otherGross
        acc.bankShopify += r.bankShopify
        acc.bankAmazon += r.bankAmazon
        acc.bankOther += r.bankOther
        return acc
      },
      {
        shopifyOrders: 0,
        shopifyGross: 0,
        amazonOrders: 0,
        amazonGross: 0,
        otherOrders: 0,
        otherGross: 0,
        bankShopify: 0,
        bankAmazon: 0,
        bankOther: 0,
      }
    )

    return NextResponse.json({ ok: true, months: list, totals, orderCount: orders.length, bankCount: bank.length })
  } catch (e: unknown) {
    return NextResponse.json(
      { ok: false, error: e instanceof Error ? e.message : String(e) },
      { status: 500 }
    )
  }
}
