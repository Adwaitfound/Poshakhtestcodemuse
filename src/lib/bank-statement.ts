import { paise } from '@/lib/october-reconciliation'

export class BankStatementError extends Error {}
export interface StatementRow {
  statementRow: number
  txn_date: string
  value_date: string
  particulars: string
  reference: string | null
  debit: string
  credit: string
  balance: string
}
export interface BankStatement {
  account: string
  firstDate: string
  lastDate: string
  rows: StatementRow[]
  totals: { debit: number; credit: number; openingBalance: number; closingBalance: number }
  warnings: string[]
}
export interface ExistingStatementRow {
  txn_date: string; particulars: string; debit: number | string; credit: number | string; balance: number | string | null
}
const text = (value: unknown) => value === null || value === undefined ? '' : String(value).trim()
const decimal = (value: number) => (value / 100).toFixed(2)
function amount(value: unknown, label: string, emptyIsZero = false): number {
  if (emptyIsZero && !text(value)) return 0
  let result: number | null = null
  if (typeof value === 'number' && Number.isFinite(value)) {
    const rounded = Math.round(value * 100)
    if (Number.isSafeInteger(rounded) && Math.abs(value * 100 - rounded) < 0.000001) result = rounded
  } else if (typeof value === 'string') {
    const normalized = value.trim()
    if (/^-?(?:\d+|\d{1,3}(?:,\d{3})+|\d{1,2}(?:,\d{2})*,\d{3})(?:\.\d{1,2})?$/.test(normalized)) result = paise(normalized.replace(/,/g, ''))
  }
  if (result === null) throw new BankStatementError(`Invalid or missing ${label}`)
  return result
}
function date(value: unknown): string | null {
  if (value instanceof Date && Number.isFinite(value.getTime())) return value.toISOString().slice(0, 10)
  const raw = text(value)
  let iso = raw
  const named = raw.match(/^(\d{1,2})-([A-Za-z]{3})-(\d{4})$/)
  const numeric = raw.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/)
  if (named) {
    const month = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(named[2].toLowerCase()) + 1
    if (!month) return null
    iso = `${named[3]}-${String(month).padStart(2, '0')}-${named[1].padStart(2, '0')}`
  } else if (numeric) iso = `${numeric[3]}-${numeric[2].padStart(2, '0')}-${numeric[1].padStart(2, '0')}`
  if (!/^\d{4}-\d{2}-\d{2}$/.test(iso)) return null
  const parsed = new Date(`${iso}T00:00:00Z`)
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === iso ? iso : null
}
function identity(row: Pick<ExistingStatementRow, 'txn_date' | 'particulars' | 'debit' | 'credit'>) {
  return JSON.stringify([row.txn_date, row.particulars, amount(row.debit, 'debit'), amount(row.credit, 'credit')])
}
export function isUnreviewedBankEvidence(row: { source?: string | null; category?: string | null }) {
  return row.source === 'idfc-xlsx' && !row.category
}
export function parseBankStatement(grid: unknown[][]): BankStatement {
  if (grid.length > 10000) throw new BankStatementError('Statement exceeds 10000 worksheet rows')
  const header = grid.findIndex(row => row.some(cell => text(cell).toLowerCase() === 'transaction date') && row.some(cell => text(cell).toLowerCase() === 'particulars'))
  if (header < 0) throw new BankStatementError('IDFC transaction header not found. Upload the original Excel statement.')
  const metadata = grid.slice(0, header)
  const accountRow = metadata.find(row => /^account\s*(number|no\.?)$/i.test(text(row[0])))
  const accountNumber = text(accountRow?.[1])
  if (!/^\d{8,20}$/.test(accountNumber)) throw new BankStatementError('A complete account number is required in the statement header')
  const account = `IDFC-${accountNumber}`
  const columns = grid[header].map(cell => text(cell).toLowerCase().replace(/\s+/g, ' '))
  const col = (name: string) => {
    const index = columns.indexOf(name)
    if (index < 0) throw new BankStatementError(`Missing ${name} column`)
    return index
  }
  const txnCol = col('transaction date'), valueCol = col('value date'), particularsCol = col('particulars')
  const debitCol = col('debit'), creditCol = col('credit'), balanceCol = col('balance')
  const chequeCol = columns.findIndex(value => /^cheque\s*no\.?$/.test(value))
  const rows: StatementRow[] = [], seen = new Set<string>()
  let debit = 0, credit = 0, previousBalance: number | null = null, openingBalance = 0, footerSeen = false
  for (let index = header + 1; index < grid.length; index++) {
    const row = grid[index], label = `at worksheet row ${index + 1}`
    if (row.every(cell => !text(cell))) continue
    if (row.some(cell => text(cell).toLowerCase() === 'total')) {
      if (amount(row[debitCol], `debit total ${label}`) !== debit || amount(row[creditCol], `credit total ${label}`) !== credit) throw new BankStatementError('Statement footer totals do not match parsed transactions')
      footerSeen = true
      continue
    }
    if (footerSeen) {
      if (date(row[txnCol])) throw new BankStatementError(`Transaction found after statement totals ${label}`)
      continue
    }
    const txnDate = date(row[txnCol]), valueDate = date(row[valueCol])
    if (!txnDate || !valueDate) throw new BankStatementError(`Invalid transaction/value date ${label}`)
    const particulars = text(row[particularsCol])
    if (!particulars || particulars.length > 4000) throw new BankStatementError(`Invalid particulars ${label}`)
    const dr = amount(row[debitCol], `debit ${label}`, true), cr = amount(row[creditCol], `credit ${label}`, true)
    const balance = amount(row[balanceCol], `balance ${label}`)
    if (dr < 0 || cr < 0 || (dr > 0) === (cr > 0)) throw new BankStatementError(`Exactly one positive debit or credit is required ${label}`)
    const parsed: StatementRow = { statementRow: index + 1, txn_date: txnDate, value_date: valueDate, particulars,
      reference: chequeCol < 0 || !text(row[chequeCol]) || text(row[chequeCol]) === '0' ? null : text(row[chequeCol]),
      debit: decimal(dr), credit: decimal(cr), balance: decimal(balance) }
    const key = identity(parsed)
    if (seen.has(key)) throw new BankStatementError(`Ambiguous duplicate bank identity ${label}; review with the bank before importing`)
    seen.add(key)
    if (rows.length && txnDate < rows[rows.length - 1].txn_date) throw new BankStatementError(`Transactions are not in chronological order ${label}`)
    if (previousBalance !== null && previousBalance - dr + cr !== balance) throw new BankStatementError(`Running balance does not reconcile ${label}`)
    if (previousBalance === null) openingBalance = balance + dr - cr
    previousBalance = balance
    debit += dr; credit += cr
    if (![debit, credit, openingBalance, balance].every(Number.isSafeInteger)) throw new BankStatementError('Statement totals exceed supported precision')
    rows.push(parsed)
    if (rows.length > 5000) throw new BankStatementError('Statement exceeds 5000 transactions')
  }
  if (!rows.length || previousBalance === null) throw new BankStatementError('No statement transactions found')
  const summaryIndex = metadata.findIndex(row => text(row[0]).toLowerCase() === 'opening balance' && text(row[1]).toLowerCase() === 'total debit')
  if (summaryIndex >= 0) {
    const summary = metadata[summaryIndex + 1]
    if (!summary || amount(summary[0], 'opening balance') !== openingBalance || amount(summary[1], 'summary debit') !== debit ||
      amount(summary[2], 'summary credit') !== credit || amount(summary[3], 'closing balance') !== previousBalance) {
      throw new BankStatementError('Statement summary does not match parsed transactions; incomplete imports are blocked')
    }
  }
  const firstDate = rows[0].txn_date, lastDate = rows[rows.length - 1].txn_date
  const warnings = ['Bank movements are unclassified evidence, not automatically revenue, expenses or order settlements. Existing classifications will not be changed.',
    'Shipping wallet recharges are not per-shipment charges. Do not count both as shipping expense.']
  if (!footerSeen && summaryIndex < 0) warnings.push('No statement summary/footer totals found; only transaction running balances could be validated.')
  const period = metadata.find(row => text(row[0]).toLowerCase() === 'statement period')
  if (period) {
    const bounds = text(period[1]).split(/\s+to\s+/i).map(date)
    if (bounds.length !== 2 || bounds[0] !== firstDate || bounds[1] !== lastDate) warnings.push('Statement header period differs from actual transaction coverage. Only the displayed transaction dates will be imported.')
  }
  return { account, firstDate, lastDate, rows, totals: { debit, credit, openingBalance, closingBalance: previousBalance }, warnings }
}
export function planBankStatementImport(statement: BankStatement, existing: ExistingStatementRow[]) {
  const matches = new Map<string, ExistingStatementRow[]>()
  for (const row of existing) {
    const key = identity(row)
    matches.set(key, [...(matches.get(key) || []), row])
  }
  const conflicts: number[] = [], newRows: StatementRow[] = []
  let duplicates = 0
  const rows = statement.rows.map(row => {
    const found = matches.get(identity(row)) || []
    let status: 'new' | 'duplicate' | 'conflict' = 'new'
    if (found.length > 1 || found.some(match => match.balance !== null && amount(match.balance, 'existing balance') !== amount(row.balance, 'statement balance'))) {
      conflicts.push(row.statementRow); status = 'conflict'
    } else if (found.length) { duplicates++; status = 'duplicate' }
    else newRows.push(row)
    return { ...row, status }
  })
  return { duplicates, conflicts, newRows, rows }
}
