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
      Prefer: 'return=representation,resolution=merge-duplicates',
      ...(init?.headers || {}),
    },
    cache: 'no-store',
  })
  const text = await res.text()
  if (!res.ok) throw new Error(`PostgREST ${res.status}: ${text}`)
  try { return text ? JSON.parse(text) : null } catch { return text }
}

interface Rule {
  pattern: string
  category: string
  subcategory: string | null
  is_revenue: boolean
  is_owner_capital: boolean
  priority: number
}

function classify(p: string, rules: Rule[]) {
  const t = (p || '').toLowerCase()
  for (const r of rules) {
    if (t.includes(r.pattern.toLowerCase())) return r
  }
  return null
}

// Auto-detect delimiter and header columns.
// IDFC CSV headers vary: "Transaction Date", "Value Date", "Particulars",
// "Cheque no", "Debit", "Credit", "Balance" (or "Amount(INR)" + "DR/CR").
function parseStatement(raw: string) {
  const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!text) return [] as any[]
  const lines = text.split('\n').filter(l => l.trim().length > 0)
  // Detect delimiter from first line
  const first = lines[0]
  const delim = first.includes('\t') ? '\t' : ','

  // Detect header row
  const headerIdx = lines.findIndex(l => /date/i.test(l) && /particulars|narration|description/i.test(l))
  let cols: string[] = []
  let dataStart = 0
  if (headerIdx >= 0) {
    cols = lines[headerIdx].split(delim).map(s => s.trim().toLowerCase().replace(/^"|"$/g, ''))
    dataStart = headerIdx + 1
  }

  const findCol = (re: RegExp) => cols.findIndex(c => re.test(c))
  const iDate = headerIdx >= 0 ? findCol(/^(txn|transaction|value)?\s*date/) : 0
  const iParticulars = headerIdx >= 0 ? findCol(/particular|narration|description/) : 1
  const iDebit = headerIdx >= 0 ? findCol(/^debit|withdrawal|dr\s*amount|amount\s*\(dr\)/) : 2
  const iCredit = headerIdx >= 0 ? findCol(/^credit|deposit|cr\s*amount|amount\s*\(cr\)/) : 3
  const iBalance = headerIdx >= 0 ? findCol(/balance/) : 4

  const parseDate = (s: string) => {
    if (!s) return null
    const t = s.trim().replace(/^"|"$/g, '')
    // ISO 2026-01-13
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10)
    // DD/MM/YYYY or DD-MM-YYYY
    const m = t.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/)
    if (m) {
      const y = m[3].length === 2 ? `20${m[3]}` : m[3]
      return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
    }
    // 13-Jan-2026
    const m2 = t.match(/^(\d{1,2})[\-\s]([A-Za-z]{3})[\-\s](\d{2,4})/)
    if (m2) {
      const months: Record<string, string> = { jan: '01', feb: '02', mar: '03', apr: '04', may: '05', jun: '06', jul: '07', aug: '08', sep: '09', oct: '10', nov: '11', dec: '12' }
      const mo = months[m2[2].toLowerCase()]
      const y = m2[3].length === 2 ? `20${m2[3]}` : m2[3]
      if (mo) return `${y}-${mo}-${m2[1].padStart(2, '0')}`
    }
    return null
  }

  const parseNum = (s: string) => {
    if (!s) return 0
    const t = String(s).replace(/["',\s]/g, '')
    const n = parseFloat(t)
    return isNaN(n) ? 0 : n
  }

  const splitCsvLine = (line: string) => {
    if (delim === '\t') return line.split('\t')
    // Simple CSV split handling quoted fields
    const out: string[] = []
    let cur = ''
    let inQ = false
    for (let i = 0; i < line.length; i++) {
      const ch = line[i]
      if (ch === '"') { inQ = !inQ; continue }
      if (ch === ',' && !inQ) { out.push(cur); cur = ''; continue }
      cur += ch
    }
    out.push(cur)
    return out
  }

  const rows: any[] = []
  for (let i = dataStart; i < lines.length; i++) {
    const parts = splitCsvLine(lines[i])
    const date = parseDate(parts[iDate] || '')
    if (!date) continue
    const particulars = (parts[iParticulars] || '').trim().replace(/^"|"$/g, '')
    const debit = parseNum(parts[iDebit] || '')
    const credit = parseNum(parts[iCredit] || '')
    const balance = iBalance >= 0 ? parseNum(parts[iBalance] || '') : null
    if (debit === 0 && credit === 0) continue
    rows.push({ txn_date: date, particulars, debit, credit, balance })
  }
  return rows
}

export async function POST(req: NextRequest) {
  try {
    const ct = req.headers.get('content-type') || ''
    let raw = ''
    let account = 'IDFC-10263717263'

    if (ct.includes('application/json')) {
      const body = await req.json()
      raw = String(body.content || body.csv || body.tsv || '')
      account = String(body.account || account)
    } else if (ct.includes('multipart/form-data')) {
      const form = await req.formData()
      const file = form.get('file')
      if (file && typeof (file as any).text === 'function') {
        raw = await (file as any).text()
      }
      if (form.get('account')) account = String(form.get('account'))
    } else {
      raw = await req.text()
    }

    if (!raw.trim()) {
      return NextResponse.json({ ok: false, error: 'empty input' }, { status: 400 })
    }

    const parsed = parseStatement(raw)
    if (parsed.length === 0) {
      return NextResponse.json({ ok: false, error: 'no rows detected — check format' }, { status: 400 })
    }

    const rules = ((await rest('bank_categorization_rules?select=*&order=priority.asc')) as Rule[]) || []

    const payload = parsed.map(r => {
      const matched = classify(r.particulars, rules)
      const revenueFallbackPattern = /(?:UPI\/CR|IMPS|NEFT|RTGS|ACH)/i
      const expenseFallbackPattern = /(?:UPI\/DR|IMPS|NEFT|RTGS|ACH)/i
      const fallbackRevenue = !matched && r.credit > 0 && r.debit === 0 && revenueFallbackPattern.test(r.particulars)
      const fallbackExpense = !matched && r.debit > 0 && r.credit === 0 && expenseFallbackPattern.test(r.particulars)
      return {
        txn_date: r.txn_date,
        value_date: r.txn_date,
        particulars: r.particulars,
        debit: r.debit,
        credit: r.credit,
        balance: r.balance,
        account,
        source: 'csv-import',
        category: matched?.category ?? (fallbackRevenue ? 'Revenue' : fallbackExpense ? 'Expense' : null),
        subcategory: matched?.subcategory ?? (fallbackRevenue ? 'Uncategorized' : fallbackExpense ? 'Uncategorized' : null),
        is_revenue: matched?.is_revenue ?? fallbackRevenue,
        is_owner_capital: matched?.is_owner_capital ?? false,
      }
    })

    let total = 0
    for (let i = 0; i < payload.length; i += 150) {
      const chunk = payload.slice(i, i + 150)
      const res = (await rest(
        'bank_transactions?on_conflict=account,txn_date,particulars,debit,credit',
        { method: 'POST', body: JSON.stringify(chunk) }
      )) as unknown[]
      if (Array.isArray(res)) total += res.length
    }

    const uncategorized = payload.filter(p => !p.category).length
    return NextResponse.json({ ok: true, parsed: payload.length, upserted: total, uncategorized, account })
  } catch (e: unknown) {
    return NextResponse.json({ ok: false, error: e instanceof Error ? e.message : String(e) }, { status: 500 })
  }
}
