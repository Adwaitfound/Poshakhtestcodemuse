import { NextResponse } from 'next/server'

export const dynamic = 'force-dynamic'

export async function GET() {
  const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
  const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!SUPABASE_URL || !SUPABASE_KEY) {
    return NextResponse.json({ error: 'Missing Supabase config' }, { status: 500 })
  }

  try {
    const headers = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}` }
    const res = await fetch(`${SUPABASE_URL}/rest/v1/bank_transactions?select=particulars,debit,credit&category=is.null&limit=5000`, {
      headers,
      cache: 'no-store',
      signal: AbortSignal.timeout(10000),
    })
    if (!res.ok) {
      const text = await res.text()
      return NextResponse.json({ error: 'Supabase fetch failed', detail: text }, { status: 502 })
    }
    const rows = await res.json()

    // Aggregate by particulars
    const map: Record<string, { particulars: string; count: number; sum_debit: number; sum_credit: number }> = {}
    for (const r of rows) {
      const p = (r.particulars || '').trim()
      if (!map[p]) map[p] = { particulars: p, count: 0, sum_debit: 0, sum_credit: 0 }
      map[p].count += 1
      map[p].sum_debit += Number(r.debit || 0)
      map[p].sum_credit += Number(r.credit || 0)
    }

    const list = Object.values(map).sort((a, b) => b.sum_debit - a.sum_debit)
    return NextResponse.json({ drivers: list, total: list.length })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || String(err) }, { status: 500 })
  }
}
