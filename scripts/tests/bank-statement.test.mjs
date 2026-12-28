import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
function load(file, overrides = {}) {
  const module = { exports: {} }
  const code = ts.transpileModule(readFileSync(file, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, jsx: ts.JsxEmit.ReactJSX } }).outputText
  new Function('require', 'module', 'exports', code)(name => name in overrides ? overrides[name] : require(name), module, module.exports)
  return module.exports
}
const helper = load('src/lib/bank-statement.ts', { '@/lib/october-reconciliation': load('src/lib/october-reconciliation.ts') })
const grid = () => [
  ['ACCOUNT NUMBER', '12345678901'],
  ['STATEMENT PERIOD', '01-Oct-2026 TO 31-Oct-2026'],
  ['Opening Balance', 'Total Debit', 'Total Credit', 'Closing Balance'],
  [100, 25.1, 200, 274.9],
  ['Transaction Date', 'Value Date', 'Particulars', 'Cheque No.', 'Debit', 'Credit', 'Balance'],
  ['01-Oct-2026', '01-Oct-2026', 'Gateway credit', null, null, 200, 300],
  ['02-Oct-2026', '03-Oct-2026', 'Wallet recharge', null, 25.1, null, 274.9],
  [null, 'Total', null, null, 25.1, 200],
]

test('IDFC Excel layout, exact paise, coverage, account and balance totals are validated without classifying cash as revenue', () => {
  const result = helper.parseBankStatement(grid())
  assert.equal(result.account, 'IDFC-12345678901')
  assert.equal(result.rows.length, 2)
  assert.equal(result.rows[1].debit, '25.10')
  assert.equal(result.rows[1].value_date, '2026-10-03')
  assert.deepEqual(result.totals, { debit: 2510, credit: 20000, openingBalance: 10000, closingBalance: 27490 })
  assert.equal(result.firstDate, '2026-10-01')
  assert.equal(result.rows[0].is_revenue, undefined)
})
test('malformed dates, missing money, negative sides, contradictory sides and broken balances block import', () => {
  for (const [column, value] of [[0, '31-Feb-2026'], [4, 'garbage'], [4, -1], [4, 5], [6, 301]]) {
    const data = grid()
    data[5][column] = value
    assert.throws(() => helper.parseBankStatement(data))
  }
  const missing = grid(); missing[5][5] = null
  assert.throws(() => helper.parseBankStatement(missing))
  const truncated = grid(); truncated.splice(6, 1)
  assert.throws(() => helper.parseBankStatement(truncated), /total|balance/i)
})
test('duplicate bank identities inside a statement cannot silently lose legitimate transactions', () => {
  const data = grid()
  data.splice(6, 0, [...data[5]])
  assert.throws(() => helper.parseBankStatement(data), /duplicate/i)
})
test('existing rows are skipped, conflicting balances are blocked and classifications are never overwritten', () => {
  const statement = helper.parseBankStatement(grid())
  const existing = [{ ...statement.rows[0], category: 'Owner Capital', is_owner_capital: true }]
  const result = helper.planBankStatementImport(statement, existing)
  assert.equal(result.duplicates, 1)
  assert.equal(result.newRows.length, 1)
  assert.equal(result.conflicts.length, 0)
  assert.equal(existing[0].category, 'Owner Capital')
  const conflict = helper.planBankStatementImport(statement, [{ ...existing[0], balance: '999.00' }])
  assert.equal(conflict.conflicts.length, 1)
  assert.equal(conflict.newRows.length, 1)
})
test('statement metadata mismatch warns rather than fabricating missing historic transactions', () => {
  const data = grid(); data[1][1] = '01-Jan-2026 TO 05-Nov-2026'
  assert.ok(helper.parseBankStatement(data).warnings.some(w => /coverage/i.test(w)))
})
test('new Excel evidence is excluded from classified cashflow until reviewed; existing classes still work', () => {
  assert.equal(helper.isUnreviewedBankEvidence({ source: 'idfc-xlsx', category: null }), true)
  assert.equal(helper.isUnreviewedBankEvidence({ source: 'idfc-xlsx', category: 'Marketing' }), false)
  assert.equal(helper.isUnreviewedBankEvidence({ source: 'manual', category: null }), false)
})
