import { createHash } from 'node:crypto'
import { createClient } from '@supabase/supabase-js'
import readXlsxFile from 'read-excel-file/node'
import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/server-auth'
import { readXlsxGrids } from '@/lib/xlsx-grid'
import { detectSettlementPeriod, parseDelimitedSettlement, parseMyntraSettlementGrid, periodFromFileName, summariseMyntraCAMethod, summariseMyntraSettlements, type MyntraSettlementRow } from '@/lib/myntra-settlement'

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
    let period: string | null = null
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
      // PnL SKU_Detail has no date column; the period is on PnL_Summary
      // ("Orders Received During: September 2026"). Scan all sheets.
      const cellTexts: string[] = []
      for (const sheet of sheets as any[]) {
        const grid = Array.isArray(sheet) ? sheet : sheet?.data
        if (!Array.isArray(grid)) continue
        for (const row of grid.slice(0, 30)) if (Array.isArray(row)) for (const cell of row) if (cell != null) cellTexts.push(String(cell))
      }
      period = detectSettlementPeriod(cellTexts, file.name)
    } else {
      parsed = parseMyntraSettlementGrid(parseDelimitedSettlement(buffer.toString('utf8')))
      period = detectSettlementPeriod([], file.name)
    }
    if (!period) {
      const firstDated = parsed.rows.find(row => row.settlementDate)
      period = firstDated?.settlementDate?.slice(0, 7) || null
    }
    const summary = summariseMyntraSettlements(parsed.rows)
    const preview = {
      ok: true, mode, fileName: file.name, period, headers: parsed.headers, warnings: parsed.warnings,
      summary, caMethod: summariseMyntraCAMethod(parsed.rows), rows: parsed.rows.slice(0, 25),
    }
    if (mode === 'preview') return NextResponse.json(preview, { headers })

    const db = adminClient()
    if (!db) return NextResponse.json({ error: 'Settlement service is not configured' }, { status: 503, headers })
    const importedAt = new Date().toISOString()
    // Fingerprint includes channel + settlement period: identical SKU rows
    // in different months are distinct settlements, not duplicates. Rows
    // imported before this fix carry a legacy fingerprint without the
    // period, so a legacy match only counts as a duplicate when the
    // existing row came from the same period's file — otherwise September
    // rows that collided with August would stay missing, and re-uploading
    // September would double-save the rows that did land.
    const fingerprintOf = (row: MyntraSettlementRow, withPeriod: boolean) => createHash('sha256').update(JSON.stringify([
      ...(withPeriod ? ['Myntra', period] : []),
      row.settlementDate, row.settlementId, row.orderId, row.styleId, row.sku,
      row.grossAmount, row.commission, row.fees, row.gst, row.shipping, row.returns, row.netPayable,
      row.paymentType, row.expectedAmount, row.settledAmount, row.forwardSettlement, row.reverseSettlement,
    ])).digest('hex')
    const seenInFile = new Set<string>()
    const uniqueRows = parsed.rows.filter(row => {
      const fp = fingerprintOf(row, true)
      if (seenInFile.has(fp)) return false
      seenInFile.add(fp)
      return true
    })
    const legacyByFingerprint = new Map<string, string | null>()
    const legacyFingerprints = uniqueRows.map(row => fingerprintOf(row, false))
    for (let i = 0; i < legacyFingerprints.length; i += 200) {
      const { data: existing } = await db.from('marketplace_settlements')
        .select('fingerprint,source_file,raw').eq('channel', 'Myntra')
        .in('fingerprint', legacyFingerprints.slice(i, i + 200))
      for (const r of existing || []) {
        const rawPeriod = r.raw && typeof r.raw === 'object' ? r.raw.__ca?.period : null
        legacyByFingerprint.set(r.fingerprint, rawPeriod || periodFromFileName(r.source_file))
      }
    }
    const rowsToImport = uniqueRows.filter((row, i) => {
      const existingPeriod = legacyByFingerprint.get(legacyFingerprints[i])
      return !(existingPeriod !== undefined && existingPeriod === period)
    })
    const payload = rowsToImport.map(row => ({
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
      fingerprint: fingerprintOf(row, true),
      raw: { ...row.raw, __ca: {
        period,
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
    const skipped = parsed.rows.length - inserted
    return NextResponse.json({
      ...preview, ready: true, imported: inserted, skipped,
      message: `${inserted} new Myntra settlement rows saved; ${skipped} duplicates skipped.`,
    }, { headers })
  } catch (error) {
    return NextResponse.json({ error: error instanceof Error ? error.message : 'Myntra settlement import failed' }, { status: 400, headers })
  }
}
