import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import readXlsxFile from 'read-excel-file/node'
import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/server-auth'
import { readXlsxGrids } from '@/lib/xlsx-grid'
import { parseDelimitedSettlement, parseMyntraSettlementGrid, summariseMyntraCAMethod, summariseMyntraSettlements, type MyntraSettlementRow } from '@/lib/myntra-settlement'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60
const MAX_BYTES = 5 * 1024 * 1024
const headers = { 'Cache-Control': 'private, no-store' }
const missingTable = (error: any) => ['42P01', 'PGRST205'].includes(error?.code) || /marketplace_settlements.*(does not exist|not found|schema cache)/i.test(error?.message || '')

function adminClient() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim()
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  return url && key ? createClient(url, key, { auth: { persistSession: false } }) : null
}
function requireAdmin(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user) return { error: NextResponse.json({ error: 'Authentication required' }, { status: 401, headers }) }
  if (!['admin', 'owner'].includes(user.role)) return { error: NextResponse.json({ error: 'Administrator access required' }, { status: 403, headers }) }
  return { user }
}

export async function GET(request: NextRequest) {
  const auth = requireAdmin(request)
  if (auth.error) return auth.error
  const db = adminClient()
  if (!db) return NextResponse.json({ error: 'Settlement service is not configured' }, { status: 503, headers })
  const days = [7, 30, 90, 365].includes(Number(request.nextUrl.searchParams.get('days'))) ? Number(request.nextUrl.searchParams.get('days')) : 90
  const since = new Date(Date.now() - (days - 1) * 86400_000).toISOString().slice(0, 10)
  const { data, error } = await db.from('marketplace_settlements')
    .select('settlement_date,settlement_id,order_id,style_id,sku,gross_amount,commission,fees,gst,shipping,returns,net_payable,source_file,imported_at,raw')
    .eq('channel', 'Myntra').gte('settlement_date', since)
    .order('settlement_date', { ascending: false }).limit(1000)
  if (error && missingTable(error)) {
    return NextResponse.json({
      ok: true, ready: false, days,
      message: 'Myntra import is ready in the app. One database migration is still needed before rows can be saved.',
      migration: 'supabase/migrations/20261229010000_marketplace_settlements.sql',
      summary: null, rows: [],
    }, { headers })
  }
  if (error) return NextResponse.json({ error: 'Could not load Myntra settlements' }, { status: 503, headers })
  const rows: MyntraSettlementRow[] = (data || []).map((r: any) => {
    const ca = (r.raw && typeof r.raw === 'object' && r.raw.__ca) || {}
    return {
      settlementDate: r.settlement_date, settlementId: r.settlement_id, orderId: r.order_id,
      styleId: r.style_id, sku: r.sku, grossAmount: Number(r.gross_amount) || 0,
      commission: Number(r.commission) || 0, fees: Number(r.fees) || 0, gst: Number(r.gst) || 0,
      shipping: Number(r.shipping) || 0, returns: Number(r.returns) || 0,
      netPayable: Number(r.net_payable) || 0,
      paymentType: ['postpaid', 'prepaid'].includes(ca.paymentType) ? ca.paymentType : 'unknown',
      expectedAmount: Number(ca.expectedAmount) || 0, settledAmount: Number(ca.settledAmount) || 0,
      forwardSettlement: Number(ca.forwardSettlement) || 0, reverseSettlement: Number(ca.reverseSettlement) || 0,
      raw: {},
    }
  })
  return NextResponse.json({ ok: true, ready: true, days, summary: summariseMyntraSettlements(rows), caMethod: summariseMyntraCAMethod(rows), rows: rows.slice(0, 50) }, { headers })
}

export async function POST(request: NextRequest) {
  const auth = requireAdmin(request)
  if (auth.error) return auth.error
  const origin = request.headers.get('origin')
  if (origin && origin !== request.nextUrl.origin) return NextResponse.json({ error: 'Cross-origin imports are not allowed' }, { status: 403, headers })
  try {
    const form = await request.formData()
    const file = form.get('file')
    const mode = String(form.get('mode') || 'preview')
    if (!file || typeof file === 'string') throw new Error('Choose a Myntra settlement CSV or XLSX file.')
    if (!/\.(csv|tsv|xlsx)$/i.test(file.name)) throw new Error('Upload a Myntra settlement .csv, .tsv or .xlsx file.')
    if (!file.size || file.size > MAX_BYTES) throw new Error('Settlement file must be between 1 byte and 5 MB.')
    if (!['preview', 'import'].includes(mode)) throw new Error('Invalid import action.')
    const buffer = Buffer.from(await file.arrayBuffer())
    let parsed: ReturnType<typeof parseMyntraSettlementGrid>
    if (/\.xlsx$/i.test(file.name)) {
      // PnL workbooks keep the detail on SKU_Detail, not the first sheet:
      // try every sheet and keep the one with the most settlement rows.
      let sheets: any[]
      try { sheets = await readXlsxFile(buffer) as any[] }
      catch { sheets = readXlsxGrids(buffer) } // Myntra PnL zip format read-excel-file rejects
      let best: ReturnType<typeof parseMyntraSettlementGrid> | null = null
      let lastError: unknown = null
      for (const sheet of sheets as any[]) {
        const grid = Array.isArray(sheet) ? sheet : sheet?.data
        if (!Array.isArray(grid) || !grid.length) continue
        try {
          const attempt = parseMyntraSettlementGrid(grid as unknown[][])
          if (!best || attempt.rows.length > best.rows.length) best = attempt
        } catch (e) { lastError = e }
      }
      if (!best) throw lastError instanceof Error ? lastError : new Error('Could not find Myntra settlement headers in any sheet of this workbook.')
      parsed = best
    } else {
      parsed = parseMyntraSettlementGrid(parseDelimitedSettlement(buffer.toString('utf8')))
    }
    const summary = summariseMyntraSettlements(parsed.rows)
    const preview = {
      ok: true, mode, fileName: file.name, headers: parsed.headers, warnings: parsed.warnings,
      summary, caMethod: summariseMyntraCAMethod(parsed.rows), rows: parsed.rows.slice(0, 25),
    }
    if (mode === 'preview') return NextResponse.json(preview, { headers })

    const db = adminClient()
    if (!db) return NextResponse.json({ error: 'Settlement service is not configured' }, { status: 503, headers })
    const importedAt = new Date().toISOString()
    const payload = parsed.rows.map(row => ({
      channel: 'Myntra',
      settlement_date: row.settlementDate || importedAt.slice(0, 10),
      settlement_id: row.settlementId,
      order_id: row.orderId,
      style_id: row.styleId,
      sku: row.sku,
      gross_amount: row.grossAmount,
      commission: row.commission,
      fees: row.fees,
      gst: row.gst,
      shipping: row.shipping,
      returns: row.returns,
      net_payable: row.netPayable,
      source_file: file.name,
      fingerprint: createHash('sha256').update(JSON.stringify([
        row.settlementDate, row.settlementId, row.orderId, row.styleId, row.sku,
        row.grossAmount, row.commission, row.fees, row.gst, row.shipping, row.returns, row.netPayable,
        row.paymentType, row.expectedAmount, row.settledAmount, row.forwardSettlement, row.reverseSettlement,
      ])).digest('hex'),
      raw: { ...row.raw, __ca: {
        paymentType: row.paymentType, expectedAmount: row.expectedAmount,
        settledAmount: row.settledAmount, forwardSettlement: row.forwardSettlement,
        reverseSettlement: row.reverseSettlement,
      } },
      imported_by: auth.user!.name,
      imported_at: importedAt,
    }))
    let inserted = 0
    for (let i = 0; i < payload.length; i += 500) {
      const { count, error } = await db.from('marketplace_settlements')
        .upsert(payload.slice(i, i + 500), { onConflict: 'channel,fingerprint', ignoreDuplicates: true, count: 'exact' })
      if (error && missingTable(error)) {
        return NextResponse.json({
          ...preview, ready: false, imported: 0,
          message: 'Preview worked, but nothing was saved. Run the marketplace settlements migration once, then import again.',
          migration: 'supabase/migrations/20261229010000_marketplace_settlements.sql',
        }, { status: 409, headers })
      }
      if (error) throw new Error('Myntra settlement import failed. Preview again before retrying.')
      inserted += count || 0
    }
    return NextResponse.json({
      ...preview, ready: true, imported: inserted, skipped: payload.length - inserted,
      message: `${inserted} new Myntra settlement rows saved; ${payload.length - inserted} duplicates skipped.`,
    }, { headers })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Myntra settlement import failed' }, { status: 400, headers })
  }
}
