import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { readSheet } from 'read-excel-file/node'
import { createClient } from '@supabase/supabase-js'
import { NextRequest, NextResponse } from 'next/server'
import { getSessionUser } from '@/lib/server-auth'
import { BankStatementError, parseBankStatement, planBankStatementImport, type ExistingStatementRow } from '@/lib/bank-statement'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'
export const maxDuration = 60
const MAX_FILE_BYTES = 3 * 1024 * 1024
const headers = { 'Cache-Control': 'private, no-store' }

function validateWorkbook(buffer: Buffer) {
  if (buffer.length < 22 || buffer.readUInt32LE(0) !== 0x04034b50) throw new BankStatementError('Upload a valid, unencrypted .xlsx workbook')
  let end = buffer.length - 22
  for (; end >= Math.max(0, buffer.length - 65557); end--) {
    if (buffer.readUInt32LE(end) === 0x06054b50 && end + 22 + buffer.readUInt16LE(end + 20) === buffer.length) break
  }
  if (end < Math.max(0, buffer.length - 65557) || buffer.readUInt16LE(end + 4) || buffer.readUInt16LE(end + 6)) throw new BankStatementError('Unsupported Excel archive')
  const count = buffer.readUInt16LE(end + 10)
  let offset = buffer.readUInt32LE(end + 16), total = 0
  if (!count || count > 256) throw new BankStatementError('Workbook contains too many archive entries')
  for (let index = 0; index < count; index++) {
    if (offset + 46 > end || buffer.readUInt32LE(offset) !== 0x02014b50) throw new BankStatementError('Invalid Excel archive directory')
    if (buffer.readUInt16LE(offset + 8) & 1) throw new BankStatementError('Encrypted workbooks are not supported')
    const size = buffer.readUInt32LE(offset + 24)
    total += size
    if (size > 12 * 1024 * 1024 || total > 24 * 1024 * 1024) throw new BankStatementError('Workbook expanded size exceeds the import limit')
    offset += 46 + buffer.readUInt16LE(offset + 28) + buffer.readUInt16LE(offset + 30) + buffer.readUInt16LE(offset + 32)
  }
  if (offset !== end) throw new BankStatementError('Unsupported Excel archive layout')
}

export async function POST(request: NextRequest) {
  const user = getSessionUser(request)
  if (!user || !['admin', 'owner'].includes(user.role)) return NextResponse.json({ error: 'Admin access required' }, { status: user ? 403 : 401, headers })
  const origin = request.headers.get('origin')
  if (origin && origin !== request.nextUrl.origin) return NextResponse.json({ error: 'Cross-origin imports are not allowed' }, { status: 403, headers })
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL?.trim(), key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
  if (!url || !key) return NextResponse.json({ error: 'Statement import service is not configured' }, { status: 503, headers })
  try {
    const contentLength = Number(request.headers.get('content-length'))
    if (contentLength > MAX_FILE_BYTES + 65536) throw new BankStatementError('Workbook must be 3 MB or smaller')
    const form = await request.formData()
    const file = form.get('file'), mode = form.get('mode') || 'preview'
    if (mode !== 'preview' && mode !== 'import') throw new BankStatementError('Invalid import action')
    if (!file || typeof file === 'string' || !/\.xlsx$/i.test(file.name)) throw new BankStatementError('Choose an IDFC .xlsx statement')
    if (!file.size || file.size > MAX_FILE_BYTES) throw new BankStatementError('Workbook must be between 1 byte and 3 MB')
    const buffer = Buffer.from(await file.arrayBuffer())
    validateWorkbook(buffer)
    let grid: unknown[][]
    try { grid = await readSheet(buffer) }
    catch { throw new BankStatementError('Excel could not be read. Upload the original, unencrypted IDFC statement.') }
    const statement = parseBankStatement(grid)
    const fingerprint = createHash('sha256').update(buffer).digest('hex')
    const secret = process.env.POSHAKH_SESSION_SECRET || key
    const sign = (expires: string) => createHmac('sha256', secret).update(JSON.stringify(['bank-xlsx-v1', fingerprint, statement.account, user.name, expires])).digest('hex')
    if (mode === 'import') {
      const token = textField(form.get('previewToken')), [expires, signature] = token.split('.')
      const expected = sign(expires || '')
      if (!/^\d+$/.test(expires || '') || Number(expires) < Date.now() || signature?.length !== expected.length ||
        !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new BankStatementError('Preview expired or file changed. Preview the statement again before importing.')
    }
    const admin = createClient(url, key, { auth: { persistSession: false } })
    const existing: ExistingStatementRow[] = []
    for (let offset = 0; ; offset += 500) {
      const { data, error } = await admin.from('bank_transactions').select('txn_date,particulars,debit,credit,balance')
        .eq('account', statement.account).gte('txn_date', statement.firstDate).lte('txn_date', statement.lastDate)
        .order('id').range(offset, offset + 499)
      if (error) {
        console.error('Statement duplicate-check read failed:', error.code)
        throw new Error('Could not check existing transactions. No import was attempted.')
      }
      existing.push(...(data || []))
      if (!data || data.length < 500) break
    }
    const plan = planBankStatementImport(statement, existing)
    if (mode === 'preview') {
      const expires = String(Date.now() + 15 * 60 * 1000)
      return NextResponse.json({
        ...statement, rows: plan.rows, newCount: plan.newRows.length, duplicates: plan.duplicates,
        conflicts: plan.conflicts, previewToken: `${expires}.${sign(expires)}`,
      }, { headers })
    }
    if (plan.conflicts.length) throw new BankStatementError('Some existing bank rows have conflicting balances or ambiguous identities. Resolve them before importing.')
    let inserted = 0
    if (plan.newRows.length) {
      const payload = plan.newRows.map(({ statementRow, ...row }) => ({
        ...row, account: statement.account, source: 'idfc-xlsx', category: null, subcategory: null,
        is_revenue: false, is_owner_capital: false, is_internal_transfer: false,
        notes: `Unreviewed bank evidence. Excel row ${statementRow}; imported by ${user.name}. Not an order/settlement allocation.`,
      }))
      // One INSERT statement is atomic; conflict-ignore preserves existing classifications.
      const { count, error } = await admin.from('bank_transactions').upsert(payload, {
        onConflict: 'account,txn_date,particulars,debit,credit', ignoreDuplicates: true, count: 'exact',
      })
      if (error) {
        console.error('Statement atomic insert failed:', error.code)
        throw new Error('Statement import failed. Preview again to verify saved coverage before retrying.')
      }
      if (count === null) throw new Error('Import returned without a row count. Preview again to verify saved coverage before retrying.')
      inserted = count
    }
    return NextResponse.json({ imported: inserted, skipped: statement.rows.length - inserted, total: statement.rows.length, account: statement.account,
      message: 'Bank evidence saved. Existing rows were not changed; new rows remain unclassified, not verified revenue or expenses.' }, { headers })
  } catch (error) {
    if (error instanceof BankStatementError) return NextResponse.json({ error: error.message }, { status: 400, headers })
    console.error('Bank Excel import failed:', error instanceof Error ? error.message : 'Unknown error')
    return NextResponse.json({ error: 'Statement service failed. Preview again to check saved coverage before retrying; no classifications or financial matches were inferred.' }, { status: 503, headers })
  }
}
function textField(value: FormDataEntryValue | null) {
  return typeof value === 'string' ? value : ''
}
