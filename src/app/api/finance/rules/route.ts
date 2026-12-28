import { NextRequest, NextResponse } from 'next/server'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

const SUPABASE_URL = (process.env.NEXT_PUBLIC_SUPABASE_URL || '').trim()
const SERVICE_KEY = (process.env.SUPABASE_SERVICE_ROLE_KEY || '').trim()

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

export async function GET() {
  try {
    const rules = await rest('bank_categorization_rules?select=*&order=priority.asc,category.asc&limit=500')
    return NextResponse.json({ ok: true, rules })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}

// POST: upsert one rule and optionally re-apply to uncategorized transactions
export async function POST(req: NextRequest) {
  try {
    const body = await req.json()
    const payload = {
      ...(body.id ? { id: body.id } : {}),
      pattern: String(body.pattern || '').trim(),
      category: String(body.category || '').trim(),
      subcategory: body.subcategory ? String(body.subcategory).trim() : null,
      is_revenue: !!body.is_revenue,
      is_owner_capital: !!body.is_owner_capital,
      priority: Number(body.priority ?? 100),
    }
    if (!payload.pattern || !payload.category) {
      return NextResponse.json({ ok: false, error: 'pattern and category required' }, { status: 400 })
    }

    const saved = await rest('bank_categorization_rules', {
      method: 'POST',
      headers: { Prefer: 'return=representation,resolution=merge-duplicates' },
      body: JSON.stringify(payload),
    })

    // Apply this rule to matching uncategorized / overwrite-null rows
    const patchRes = await fetch(
      `${SUPABASE_URL}/rest/v1/bank_transactions?category=is.null&particulars=ilike.*${encodeURIComponent(payload.pattern)}*`,
      {
        method: 'PATCH',
        headers: {
          apikey: SERVICE_KEY,
          Authorization: `Bearer ${SERVICE_KEY}`,
          'Content-Type': 'application/json',
          Prefer: 'return=representation',
        },
        body: JSON.stringify({
          category: payload.category,
          subcategory: payload.subcategory,
          is_revenue: payload.is_revenue,
          is_owner_capital: payload.is_owner_capital,
        }),
        cache: 'no-store',
      }
    )
    const patched = patchRes.ok ? ((await patchRes.json()) as any[]) : []

    return NextResponse.json({ ok: true, rule: Array.isArray(saved) ? saved[0] : saved, applied: patched.length })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}

export async function DELETE(req: NextRequest) {
  try {
    const { searchParams } = new URL(req.url)
    const id = searchParams.get('id')
    if (!id) return NextResponse.json({ ok: false, error: 'id required' }, { status: 400 })
    await rest(`bank_categorization_rules?id=eq.${id}`, { method: 'DELETE' })
    return NextResponse.json({ ok: true })
  } catch (e: any) {
    return NextResponse.json({ ok: false, error: e?.message || String(e) }, { status: 500 })
  }
}
