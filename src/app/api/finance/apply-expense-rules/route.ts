import { NextResponse } from 'next/server'

type RuleRequest = {
  particulars: string
  subcategory?: string
}

type ReqBody = {
  rules?: RuleRequest[]
  extraMappings?: { match: string; subcategory?: string }[]
}

export async function POST(req: Request) {
  const SUPABASE_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
  const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!SUPABASE_URL || !SUPABASE_KEY) return NextResponse.json({ error: 'Missing supabase config' }, { status: 500 })

  const body: ReqBody = await req.json().catch(() => ({ rules: [] }))
  const headers = { apikey: SUPABASE_KEY, Authorization: `Bearer ${SUPABASE_KEY}`, 'Content-Type': 'application/json' }

  try {
    const created: any[] = []
    const patched: any[] = []

    const makeToken = (p: string) => {
      const toks = (p || '').toUpperCase().replace(/[^A-Z0-9 ]/g, ' ').split(/\s+/).filter(t => t.length>3)
      if (toks.length === 0) return p.slice(0, 30)
      // choose the longest informative token
      toks.sort((a,b)=>b.length-a.length)
      return toks[0]
    }

    // create rules & patch for each reviewed rule
    for (const item of body.rules || []) {
      const token = makeToken(item.particulars)
      const subcategory = item.subcategory || token
      const rule = { pattern: token, category: 'Expense', subcategory, is_revenue: false, is_owner_capital: false, priority: 10 }
      // insert rule (skip errors)
      try {
        const r = await fetch(`${SUPABASE_URL}/rest/v1/bank_categorization_rules`, { method: 'POST', headers, body: JSON.stringify(rule) })
        if (r.ok) created.push({ token, subcategory })
      } catch (e) {
        // ignore
      }
      // patch transactions matching token
      try {
        const patchBody = { category: 'Expense', subcategory, is_revenue: false }
        const patchUrl = `${SUPABASE_URL}/rest/v1/bank_transactions?category=is.null&particulars=ilike.*${encodeURIComponent(token)}*`
        const pr = await fetch(patchUrl, { method: 'PATCH', headers, body: JSON.stringify(patchBody) })
        if (pr.ok) patched.push({ token, subcategory })
      } catch (e) {
        // ignore
      }
    }

    // extraMappings (explicit matches)
    for (const m of body.extraMappings || []) {
      const token = m.match.toUpperCase()
      const rule = { pattern: token, category: 'Expense', subcategory: m.subcategory || 'Tailoring', is_revenue: false, is_owner_capital: false, priority: 5 }
      try { await fetch(`${SUPABASE_URL}/rest/v1/bank_categorization_rules`, { method: 'POST', headers, body: JSON.stringify(rule) }) } catch(_){}
      try {
        const patchBody = { category: 'Expense', subcategory: m.subcategory || 'Tailoring', is_revenue: false }
        const patchUrl = `${SUPABASE_URL}/rest/v1/bank_transactions?category=is.null&particulars=ilike.*${encodeURIComponent(token)}*`
        await fetch(patchUrl, { method: 'PATCH', headers, body: JSON.stringify(patchBody) })
        patched.push({ token })
      } catch (_) {}
    }

    return NextResponse.json({ created, patched })
  } catch (err: any) {
    return NextResponse.json({ error: err.message || String(err) }, { status: 500 })
  }
}
