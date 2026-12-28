import { NextRequest, NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()

// Use raw PostgREST fetch (avoids supabase-js schema cache issues for new tables).
async function rest(path: string, init?: RequestInit) {
  const res = await fetch(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...init,
    headers: {
      apikey: SERVICE_KEY,
      Authorization: `Bearer ${SERVICE_KEY}`,
      'Content-Type': 'application/json',
      Prefer: 'return=representation',
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  })
  const text = await res.text()
  let json: unknown
  try { json = text ? JSON.parse(text) : null } catch { json = text }
  if (!res.ok) {
    throw new Error(`PostgREST ${res.status}: ${typeof json === 'string' ? json : JSON.stringify(json)}`)
  }
  return json
}

interface CategorizationRule {
  pattern: string
  category: string
  subcategory: string | null
  is_revenue: boolean
  is_owner_capital: boolean
  priority: number
}

interface IncomingTxn {
  txn_date: string
  value_date?: string | null
  particulars: string
  reference?: string | null
  debit?: number | null
  credit?: number | null
  balance?: number | null
  account?: string | null
  category?: string | null
  subcategory?: string | null
  is_revenue?: boolean
  is_owner_capital?: boolean
  notes?: string | null
  source?: string | null
}

let rulesCache: { ts: number; rules: CategorizationRule[] } | null = null
async function getRules(): Promise<CategorizationRule[]> {
  if (rulesCache && Date.now() - rulesCache.ts < 60_000) return rulesCache.rules
  const rules = (await rest('bank_categorization_rules?select=*&order=priority.asc')) as CategorizationRule[]
  rulesCache = { ts: Date.now(), rules: rules || [] }
  return rulesCache.rules
}

function classify(particulars: string, rules: CategorizationRule[]): {
  category: string | null; subcategory: string | null; is_revenue: boolean; is_owner_capital: boolean
} {
  const text = (particulars || '').toLowerCase()
  for (const r of rules) {
    if (text.includes(r.pattern.toLowerCase())) {
      return {
        category: r.category,
        subcategory: r.subcategory,
        is_revenue: !!r.is_revenue,
        is_owner_capital: !!r.is_owner_capital,
      }
    }
  }
  return { category: null, subcategory: null, is_revenue: false, is_owner_capital: false }
}

// GET /api/finance/transactions?from=YYYY-MM-DD&to=YYYY-MM-DD
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    if (searchParams.get('audit') === 'true') {
      const uncategorizedCredits = await rest(
        'bank_transactions?select=id,txn_date,particulars,debit,credit,category,subcategory,is_revenue,is_owner_capital&credit=gt.0&category=is.null&is_owner_capital=eq.false&debit=eq.0&limit=10000'
      )
      const uncategorizedDebits = await rest(
        'bank_transactions?select=id,txn_date,particulars,debit,credit,category,subcategory,is_revenue,is_owner_capital&debit=gt.0&category=is.null&is_owner_capital=eq.false&credit=eq.0&limit=10000'
      )
      return NextResponse.json({
        ok: true,
        audit: {
          uncategorizedCredits: {
            count: Array.isArray(uncategorizedCredits) ? uncategorizedCredits.length : 0,
            rows: Array.isArray(uncategorizedCredits) ? uncategorizedCredits.slice(0, 100) : [],
          },
          uncategorizedDebits: {
            count: Array.isArray(uncategorizedDebits) ? uncategorizedDebits.length : 0,
            rows: Array.isArray(uncategorizedDebits) ? uncategorizedDebits.slice(0, 100) : [],
          },
        },
      })
    }
    const from = searchParams.get('from')
    const to = searchParams.get('to')
    const account = searchParams.get('account')
    const parts: string[] = ['select=*', 'order=txn_date.desc']
    if (from) parts.push(`txn_date=gte.${from}`)
    if (to) parts.push(`txn_date=lte.${to}`)
    if (account) parts.push(`account=eq.${encodeURIComponent(account)}`)
    parts.push('limit=10000')
    const rows = await rest(`bank_transactions?${parts.join('&')}`)
    return NextResponse.json({ ok: true, rows })
  } catch (e: unknown) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// POST /api/finance/transactions  body: { txns: IncomingTxn[], autoCategorize?: boolean }
//  -or-                            body: IncomingTxn  (single)
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const list: IncomingTxn[] = Array.isArray(body?.txns)
      ? body.txns
      : Array.isArray(body)
        ? body
        : [body]
    const autoCategorize = body?.autoCategorize !== false

    if (!list.length) return NextResponse.json({ ok: false, error: 'no txns' }, { status: 400 })

    const rules = autoCategorize ? await getRules() : []
    const prepared = list.map(t => {
      const base = {
        txn_date: t.txn_date,
        value_date: t.value_date || t.txn_date,
        particulars: t.particulars || '',
        reference: t.reference || null,
        debit: Number(t.debit || 0),
        credit: Number(t.credit || 0),
        balance: t.balance != null ? Number(t.balance) : null,
        account: t.account || 'IDFC-10263717263',
        notes: t.notes || null,
        source: t.source || 'manual',
      }
      if (t.category) {
        return {
          ...base,
          category: t.category,
          subcategory: t.subcategory || null,
          is_revenue: !!t.is_revenue,
          is_owner_capital: !!t.is_owner_capital,
        }
      }
      const c = autoCategorize ? classify(base.particulars, rules) : { category: null, subcategory: null, is_revenue: false, is_owner_capital: false }
      const revenueFallbackPattern = /(?:UPI\/CR|IMPS|NEFT|RTGS|ACH)/i
      const expenseFallbackPattern = /(?:UPI\/DR|IMPS|NEFT|RTGS|ACH)/i
      const fallbackRevenue = !c.category && base.credit > 0 && !c.is_owner_capital && base.debit === 0 && revenueFallbackPattern.test(base.particulars)
      const fallbackExpense = !c.category && base.debit > 0 && !c.is_owner_capital && base.credit === 0 && expenseFallbackPattern.test(base.particulars)
      return {
        ...base,
        category: c.category ?? (fallbackRevenue ? 'Revenue' : fallbackExpense ? 'Expense' : null),
        subcategory: c.subcategory ?? (fallbackRevenue ? 'Uncategorized' : fallbackExpense ? 'Uncategorized' : null),
        is_revenue: c.is_revenue || fallbackRevenue,
        is_owner_capital: c.is_owner_capital,
      }
    })

    // Upsert in batches of 200 to avoid payload limits
    const inserted: unknown[] = []
    for (let i = 0; i < prepared.length; i += 200) {
      const chunk = prepared.slice(i, i + 200)
      const res = await rest('bank_transactions?on_conflict=account,txn_date,particulars,debit,credit', {
        method: 'POST',
        headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
        body: JSON.stringify(chunk),
      })
      if (Array.isArray(res)) inserted.push(...res)
    }

    return NextResponse.json({ ok: true, count: inserted.length })
  } catch (e: unknown) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// PATCH /api/finance/transactions  body: { id, ...fields }
export async function PATCH(req: NextRequest) {
  try {
    const body = await req.json()
    const id = body?.id
    if (!id) return NextResponse.json({ ok: false, error: 'id required' }, { status: 400 })
    const { id: _omit, ...rest_ } = body
    void _omit
    const updated = { ...rest_, updated_at: new Date().toISOString() }
    const res = await rest(`bank_transactions?id=eq.${id}`, {
      method: 'PATCH',
      body: JSON.stringify(updated),
    })
    return NextResponse.json({ ok: true, row: Array.isArray(res) ? res[0] : res })
  } catch (e: unknown) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}

// DELETE /api/finance/transactions?id=...
export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ ok: false, error: 'id required' }, { status: 400 })
    await rest(`bank_transactions?id=eq.${id}`, { method: 'DELETE' })
    return NextResponse.json({ ok: true })
  } catch (e: unknown) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
