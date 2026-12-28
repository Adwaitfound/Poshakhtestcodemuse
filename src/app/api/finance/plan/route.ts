import { NextRequest, NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()

function monthKey(d: Date) {
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

async function rest(path: string, init?: RequestInit) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`PostgREST ${res.status}: ${text}`)
  return text ? JSON.parse(text) : []
}

const DEFAULTS = {
  ad_pct: 25,
  reserve_pct: 15,
  buffer_days: 5,
  sampling_count: 4,
  sampling_auto_flex: true,
  sampling_price_threshold: 180,
  expected_revenue: 200000,
  fabric_budget: 0,
  stitching_budget: 0,
  ads_budget: 0,
  reserve_budget: 0,
  ops_budget: 0,
  notes: '',
}

export async function GET(req: NextRequest) {
  try {
    const url = new URL(req.url)
    const month = url.searchParams.get('month') || monthKey(new Date())
    const rows = await rest(`finance_plans?month=eq.${month}&limit=1`)
    const plan = rows[0] || { month, ...DEFAULTS }
    return NextResponse.json({ ok: true, plan })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}

export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const month = body.month || monthKey(new Date())
    const payload = {
      month,
      ad_pct: Number(body.ad_pct ?? DEFAULTS.ad_pct),
      reserve_pct: Number(body.reserve_pct ?? DEFAULTS.reserve_pct),
      buffer_days: Number(body.buffer_days ?? DEFAULTS.buffer_days),
      sampling_count: Number(body.sampling_count ?? DEFAULTS.sampling_count),
      sampling_auto_flex: !!(body.sampling_auto_flex ?? DEFAULTS.sampling_auto_flex),
      sampling_price_threshold: Number(body.sampling_price_threshold ?? DEFAULTS.sampling_price_threshold),
      expected_revenue: Number(body.expected_revenue ?? 0),
      fabric_budget: Number(body.fabric_budget ?? 0),
      stitching_budget: Number(body.stitching_budget ?? 0),
      ads_budget: Number(body.ads_budget ?? 0),
      reserve_budget: Number(body.reserve_budget ?? 0),
      ops_budget: Number(body.ops_budget ?? 0),
      notes: body.notes ?? '',
      updated_at: new Date().toISOString(),
    }
    const out = await rest(`finance_plans?on_conflict=month`, {
      method: 'POST',
      headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
      body: JSON.stringify(payload),
    })
    return NextResponse.json({ ok: true, plan: Array.isArray(out) ? out[0] : out })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}
