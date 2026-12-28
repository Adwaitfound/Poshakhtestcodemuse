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

// Polyfill DOMMatrix for Node.js/Vercel lambdas where pdfjs-dist v5 expects it.
// pdfjs references it at module initialisation even when only extracting text.
function ensureDOMMatrix() {
  if (typeof (globalThis as any).DOMMatrix !== 'undefined') return
  class DOMMatrix {
    m11=1; m12=0; m13=0; m14=0
    m21=0; m22=1; m23=0; m24=0
    m31=0; m32=0; m33=1; m34=0
    m41=0; m42=0; m43=0; m44=1
    is2D=true; isIdentity=true
    get a(){return this.m11} set a(v){this.m11=v}
    get b(){return this.m12} set b(v){this.m12=v}
    get c(){return this.m21} set c(v){this.m21=v}
    get d(){return this.m22} set d(v){this.m22=v}
    get e(){return this.m41} set e(v){this.m41=v}
    get f(){return this.m42} set f(v){this.m42=v}
    constructor(init?: number[]|string) {
      if (Array.isArray(init) && init.length===6) {
        this.m11=init[0]; this.m12=init[1]; this.m21=init[2]; this.m22=init[3]; this.m41=init[4]; this.m42=init[5]
      } else if (Array.isArray(init) && init.length===16) {
        [this.m11,this.m12,this.m13,this.m14,this.m21,this.m22,this.m23,this.m24,
         this.m31,this.m32,this.m33,this.m34,this.m41,this.m42,this.m43,this.m44]=init
      }
    }
    multiply(o: any): DOMMatrix {
      const a=this,b=o
      return new DOMMatrix([
        a.m11*b.m11+a.m12*b.m21+a.m13*b.m31+a.m14*b.m41, a.m11*b.m12+a.m12*b.m22+a.m13*b.m32+a.m14*b.m42,
        a.m11*b.m13+a.m12*b.m23+a.m13*b.m33+a.m14*b.m43, a.m11*b.m14+a.m12*b.m24+a.m13*b.m34+a.m14*b.m44,
        a.m21*b.m11+a.m22*b.m21+a.m23*b.m31+a.m24*b.m41, a.m21*b.m12+a.m22*b.m22+a.m23*b.m32+a.m24*b.m42,
        a.m21*b.m13+a.m22*b.m23+a.m23*b.m33+a.m24*b.m43, a.m21*b.m14+a.m22*b.m24+a.m23*b.m34+a.m24*b.m44,
        a.m31*b.m11+a.m32*b.m21+a.m33*b.m31+a.m34*b.m41, a.m31*b.m12+a.m32*b.m22+a.m33*b.m32+a.m34*b.m42,
        a.m31*b.m13+a.m32*b.m23+a.m33*b.m33+a.m34*b.m43, a.m31*b.m14+a.m32*b.m24+a.m33*b.m34+a.m34*b.m44,
        a.m41*b.m11+a.m42*b.m21+a.m43*b.m31+a.m44*b.m41, a.m41*b.m12+a.m42*b.m22+a.m43*b.m32+a.m44*b.m42,
        a.m41*b.m13+a.m42*b.m23+a.m43*b.m33+a.m44*b.m43, a.m41*b.m14+a.m42*b.m24+a.m43*b.m34+a.m44*b.m44,
      ])
    }
    translate(tx=0,ty=0,tz=0): DOMMatrix { const m=new DOMMatrix([...this.toArray16()]); m.m41+=tx; m.m42+=ty; m.m43+=tz; return m }
    scale(s=1): DOMMatrix { return this.multiply(new DOMMatrix([s,0,0,0,0,s,0,0,0,0,s,0,0,0,0,1])) }
    inverse(): DOMMatrix { return new DOMMatrix() }
    transformPoint(p: any) { return p || {x:0,y:0,z:0,w:1} }
    toFloat32Array() { return new Float32Array(this.toArray16()) }
    toFloat64Array() { return new Float64Array(this.toArray16()) }
    toArray16() { return [this.m11,this.m12,this.m13,this.m14,this.m21,this.m22,this.m23,this.m24,this.m31,this.m32,this.m33,this.m34,this.m41,this.m42,this.m43,this.m44] }
    static fromMatrix(o?: any) { return new DOMMatrix(o?[o.m11,o.m12,o.m13,o.m14,o.m21,o.m22,o.m23,o.m24,o.m31,o.m32,o.m33,o.m34,o.m41,o.m42,o.m43,o.m44]:undefined) }
    static fromFloat32Array(a: Float32Array) { return new DOMMatrix(Array.from(a)) }
    static fromFloat64Array(a: Float64Array) { return new DOMMatrix(Array.from(a)) }
  }
  ;(globalThis as any).DOMMatrix = DOMMatrix
}

// Extract all text from a PDF buffer using pdf-parse (no worker needed, Node.js native)
async function extractPDFText(buffer: ArrayBuffer): Promise<string> {
  const pdfParse = (await import('pdf-parse')).default
  const result = await pdfParse(Buffer.from(buffer))
  return result.text
}

// ── Detect delimiter and parse statement rows ─────────────────────────────
function parseStatement(raw: string) {
  const text = raw.replace(/\r\n/g, '\n').replace(/\r/g, '\n').trim()
  if (!text) return [] as any[]
  const lines = text.split('\n').filter(l => l.trim().length > 0)
  const first = lines[0]
  const delim = first.includes('\t') ? '\t' : ','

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
    if (/^\d{4}-\d{2}-\d{2}/.test(t)) return t.slice(0, 10)
    const m = t.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{2,4})/)
    if (m) {
      const y = m[3].length === 2 ? `20${m[3]}` : m[3]
      return `${y}-${m[2].padStart(2, '0')}-${m[1].padStart(2, '0')}`
    }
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

  // For PDF text, columns are space-separated within the extracted lines.
  // Try CSV/TSV first; fall back to whitespace-split if no header detected.
  const splitLine = (line: string): string[] => {
    if (delim === '\t') return line.split('\t')
    if (headerIdx >= 0) {
      // CSV with possible quoted fields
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
    // PDF text: split on 2+ spaces to separate columns
    return line.split(/\s{2,}/)
  }

  const rows: any[] = []
  for (let i = dataStart; i < lines.length; i++) {
    const parts = splitLine(lines[i])
    const date = parseDate(parts[iDate >= 0 ? iDate : 0] || '')
    if (!date) continue
    const particulars = (parts[iParticulars >= 0 ? iParticulars : 1] || '').trim().replace(/^"|"$/g, '')
    const debit = parseNum(parts[iDebit >= 0 ? iDebit : 2] || '')
    const credit = parseNum(parts[iCredit >= 0 ? iCredit : 3] || '')
    const balance = iBalance >= 0 ? parseNum(parts[iBalance] || '') : null
    if (debit === 0 && credit === 0) continue
    rows.push({ txn_date: date, particulars, debit, credit, balance })
  }
  return rows
}

export async function POST(req: NextRequest) {
  try {
    const ct = req.headers.get('content-type') || ''
    if (!ct.includes('multipart/form-data')) {
      return NextResponse.json({ ok: false, error: 'Expected multipart/form-data with a PDF file' }, { status: 400 })
    }

    const form = await req.formData()
    const file = form.get('file') as File | null
    if (!file) {
      return NextResponse.json({ ok: false, error: 'No file field in form data' }, { status: 400 })
    }

    const account = String(form.get('account') || 'IDFC-10263717263')

    const buffer = await file.arrayBuffer()

    // Determine if this is actually a PDF (magic bytes %PDF)
    const magic = new Uint8Array(buffer.slice(0, 4))
    const isPDF = magic[0] === 0x25 && magic[1] === 0x50 && magic[2] === 0x44 && magic[3] === 0x46

    let rawText: string
    if (isPDF) {
      rawText = await extractPDFText(buffer)
    } else {
      // Fallback: treat as text (CSV/TSV)
      rawText = new TextDecoder().decode(buffer)
    }

    if (!rawText.trim()) {
      return NextResponse.json({ ok: false, error: 'No text could be extracted from the file' }, { status: 400 })
    }

    const parsed = parseStatement(rawText)
    if (parsed.length === 0) {
      return NextResponse.json({
        ok: false,
        error: 'No transaction rows detected. The PDF layout may not be supported — try exporting as CSV from your bank.',
        rawPreview: rawText.slice(0, 500),
      }, { status: 400 })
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
        source: 'pdf-import',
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
