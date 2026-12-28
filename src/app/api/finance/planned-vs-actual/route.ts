import { NextRequest, NextResponse } from 'next/server'
import { isUnreviewedBankEvidence } from '@/lib/bank-statement'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()
const META_TOKEN = (process.env.META_ACCESS_TOKEN || '').trim()
const META_ACCOUNTS = (process.env.META_AD_ACCOUNT_IDS || process.env.META_AD_ACCOUNT_ID || '')
  .split(',').map(s => s.trim()).filter(Boolean)
const META_API_VERSION = (process.env.META_API_VERSION || 'v20.0').trim()

async function rest(path: string) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    headers: { apikey: SERVICE_KEY, Authorization: `Bearer ${SERVICE_KEY}` },
    cache: 'no-store',
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`PostgREST ${res.status}: ${text}`)
  return text ? JSON.parse(text) : []
}

function monthRange(month: string) {
  // month = YYYY-MM-01
  const start = month
  const d = new Date(month + 'T00:00:00Z')
  const end = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0))
    .toISOString()
    .slice(0, 10)
  return { start, end }
}

// Map plan budgets → category groups found in bank txn category/subcategory.
// Category names here come from bank_categorization_rules (existing data).
const CATEGORY_MAP: Record<string, { match: (c: string | null, s: string | null, isRev: boolean) => boolean; key: string; budget: string }> = {
  ads: { match: (c, s) => /ad|marketing|meta|google|facebook|instagram/i.test(`${c} ${s}`), key: 'ads', budget: 'ads_budget' },
  fabric: { match: (c, s) => /fabric|vendor|raw/i.test(`${c} ${s}`), key: 'fabric', budget: 'fabric_budget' },
  stitching: { match: (c, s) => /stitch|tailor|labour/i.test(`${c} ${s}`), key: 'stitching', budget: 'stitching_budget' },
  ops: { match: (c, s) => /pack|ship|delivery|courier|ops|misc|utility|saas|tools|subscription|office/i.test(`${c} ${s}`), key: 'ops', budget: 'ops_budget' },
}

// Fetch total Meta ad spend for a date range across all accounts
async function fetchMetaSpend(since: string, until: string): Promise<number> {
  if (!META_TOKEN || META_ACCOUNTS.length === 0) return 0
  const timeRange = encodeURIComponent(JSON.stringify({ since, until }))
  let total = 0
  await Promise.all(META_ACCOUNTS.map(async account => {
    try {
      const url = `https://graph.facebook.com/${META_API_VERSION}/${account}/insights?fields=spend&time_range=${timeRange}&level=account&limit=1&access_token=${META_TOKEN}`
      const res = await fetch(url, { cache: 'no-store' })
      const json = await res.json() as any
      for (const row of json.data || []) total += Number(row.spend) || 0
    } catch { /* ignore per-account failures */ }
  }))
  return total
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url)
    const now = new Date()
    const month = url.searchParams.get('month') || `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-01`
    const { start, end } = monthRange(month)

    const [planRows, txns, metaSpend, prodBatchesRaw] = await Promise.all([
      rest(`finance_plans?month=eq.${month}&limit=1`),
      rest(`bank_transactions?select=category,subcategory,debit,credit,is_revenue,is_owner_capital,is_internal_transfer,txn_date,particulars,source&txn_date=gte.${start}&txn_date=lte.${end}&limit=20000`),
      fetchMetaSpend(start, end).catch(() => 0),
      rest(`production_batches?select=stitchingCostTotal,fabricCostPerPiece,totalPieces,status,sentDate,createdAt&status=not.ilike.Cancelled&limit=5000`).catch(() => []),
    ])

    // Sum production batch costs committed this month (sent to tailor, may not have cleared bank yet)
    let committedStitching = 0
    let committedFabric = 0
    for (const b of prodBatchesRaw as any[]) {
      const d = (b.sentDate || b.createdAt || '').slice(0, 10)
      if (d >= start && d <= end) {
        committedStitching += Number(b.stitchingCostTotal) || 0
        committedFabric += (Number(b.fabricCostPerPiece) || 0) * (Number(b.totalPieces) || 0)
      }
    }

    const plan = planRows[0] || null

    let revenue = 0
    let ownerCapital = 0
    const actuals: Record<string, { amount: number; count: number; samples: string[] }> = {
      ads: { amount: 0, count: 0, samples: [] },
      fabric: { amount: 0, count: 0, samples: [] },
      stitching: { amount: 0, count: 0, samples: [] },
      ops: { amount: 0, count: 0, samples: [] },
      uncategorized: { amount: 0, count: 0, samples: [] },
      other: { amount: 0, count: 0, samples: [] },
    }

    const byCategory: Record<string, number> = {}
    let unreviewedBankRows = 0

    for (const t of txns as any[]) {
      if (isUnreviewedBankEvidence(t)) { unreviewedBankRows++; continue }
      if (t.is_internal_transfer) continue
      const debit = Number(t.debit) || 0
      const credit = Number(t.credit) || 0
      if (t.is_revenue) { revenue += credit; continue }
      if (t.is_owner_capital) { ownerCapital += credit; continue }
      if (debit <= 0) continue

      const cat = t.category || null
      const sub = t.subcategory || null
      if (cat) byCategory[cat] = (byCategory[cat] || 0) + debit

      let matched = false
      for (const [k, def] of Object.entries(CATEGORY_MAP)) {
        if (def.match(cat, sub, !!t.is_revenue)) {
          actuals[k].amount += debit
          actuals[k].count += 1
          if (actuals[k].samples.length < 3) actuals[k].samples.push(t.particulars)
          matched = true
          break
        }
      }
      if (!matched) {
        const bucket = cat ? 'other' : 'uncategorized'
        actuals[bucket].amount += debit
        actuals[bucket].count += 1
        if (actuals[bucket].samples.length < 5) actuals[bucket].samples.push(t.particulars)
      }
    }

    // Add Meta ad spend on top of any bank-tagged ad transactions
    if (metaSpend > 0) {
      actuals.ads.amount += metaSpend
      actuals.ads.count += 1
      actuals.ads.samples.unshift(`Meta Ads (API) ₹${Math.round(metaSpend).toLocaleString('en-IN')}`)
    }

    const budgets = {
      ads: Number(plan?.ads_budget || 0),
      fabric: Number(plan?.fabric_budget || 0),
      stitching: Number(plan?.stitching_budget || 0),
      ops: Number(plan?.ops_budget || 0),
      reserve: Number(plan?.reserve_budget || 0),
    }

    const rows = [
      { key: 'ads', label: 'Ads', budget: budgets.ads, actual: actuals.ads.amount, committed: 0, count: actuals.ads.count, samples: actuals.ads.samples },
      { key: 'fabric', label: 'Fabric', budget: budgets.fabric, actual: actuals.fabric.amount, committed: committedFabric, count: actuals.fabric.count, samples: actuals.fabric.samples },
      { key: 'stitching', label: 'Stitching', budget: budgets.stitching, actual: actuals.stitching.amount, committed: committedStitching, count: actuals.stitching.count, samples: actuals.stitching.samples },
      { key: 'ops', label: 'Ops / Packaging', budget: budgets.ops, actual: actuals.ops.amount, committed: 0, count: actuals.ops.count, samples: actuals.ops.samples },
      { key: 'other', label: 'Other (tagged)', budget: 0, actual: actuals.other.amount, committed: 0, count: actuals.other.count, samples: actuals.other.samples },
      { key: 'uncategorized', label: 'Uncategorized', budget: 0, actual: actuals.uncategorized.amount, committed: 0, count: actuals.uncategorized.count, samples: actuals.uncategorized.samples },
    ]

    const totalSpend = rows.reduce((s, r) => s + r.actual, 0)
    const totalBudget = budgets.ads + budgets.fabric + budgets.stitching + budgets.ops + budgets.reserve

    // Month progress for pacing
    const today = new Date()
    const inMonth = today >= new Date(start) && today <= new Date(end)
    const dayOfMonth = today.getUTCDate()
    const daysInMonth = new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + 1, 0)).getUTCDate()
    const monthProgress = inMonth ? dayOfMonth / daysInMonth : 1

    return NextResponse.json({
      ok: true,
      month,
      plan,
      revenue,
      ownerCapital,
      totalSpend,
      totalBudget,
      monthProgress,
      rows,
      byCategory,
      txnCount: (txns as any[]).length,
      unreviewedBankRows,
      metaSpend,
      committedStitching,
      committedFabric,
    })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}
