import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const source = readFileSync('src/components/readymade/TailorFloorDashboard.tsx', 'utf8')
const ast = ts.createSourceFile('floor.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
let handler
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(ast) === 'handleBatchSubmit') handler = node.initializer.getText(ast)
  ts.forEachChild(node, visit)
}
visit(ast)
async function submit({ editing = true, locked = false, fail = false } = {}) {
  const calls = [], notices = []
  const previous = { id: 'ledger', qcStatus: 'pending', taskStockWorkflow: 2 }
  const state = {
    batchForm: { tailor: 'Tailor', product: 'Test outfit', date: '2026-11-06', platform: 'Shopify', orderNumber: '', sizes: { M: 2 },
      pieceRate: 250, workType: 'Both' },
    batchPhotos: { chest: 'photo-1', waist: 'photo-2', hip: 'photo-3' },
    editingEntryId: editing ? 'ledger' : '', entries: [previous], selectedBatchProduct: { id: 'outfit' },
    batchSubmissionId: 'submission', userProfile: { role: 'admin' }, EMPTY_SIZES: {},
    formatProductName: value => value, hasLockedProductionDetails: () => locked,
    patchDocument: async (collection, id, updates) => { calls.push({ action: 'patch', updates }); if (fail) throw new Error('Save rejected') },
    saveDocument: async (collection, entry) => { calls.push({ action: 'create', updates: entry }) },
    tell: value => notices.push(value), setSaving() {}, setEditingEntryId: value => calls.push({ editing: value }),
    setBatchSubmissionId() {}, setBatchPhotos() {}, setBatchForm() {}, setActiveTab() {}, refresh() {},
    today: () => '2026-11-06', createUuid: () => 'new-id',
  }
  const code = ts.transpileModule(`const handler = ${handler}`, { compilerOptions: { target: ts.ScriptTarget.ES2020 } }).outputText
  await new Function(...Object.keys(state), `${code}; return handler;`)(...Object.values(state))({ preventDefault() {} })
  return { calls, notices }
}
test('ledger edit submits only correctable fields and preserves photos, quantities and rate', async () => {
  const { calls, notices } = await submit()
  const update = calls.find(call => call.action === 'patch').updates
  assert.equal('type' in update, false)
  assert.equal(update.pieceRate, 250); assert.equal(update.amount, 500)
  assert.deepEqual(update.sizes, { M: 2 })
  assert.equal(update.imageUrls.chest, 'photo-1')
  assert.ok(notices.includes('Production entry updated.'))
  const sql = readFileSync('supabase/migrations/20261031080000_tailor_ledger_corrections.sql', 'utf8')
  const allowed = sql.match(/if field not in \(([^)]+)\)/)[1].match(/'([^']+)'/g).map(value => value.slice(1, -1))
  assert.ok(Object.keys(update).every(field => allowed.includes(field)))
})
test('new production logs still include type; locked edits never change stock identity or quantities', async () => {
  const created = await submit({ editing: false })
  assert.equal(created.calls.find(call => call.action === 'create').updates.type, 'production')
  const locked = await submit({ locked: true })
  assert.deepEqual(Object.keys(locked.calls.find(call => call.action === 'patch').updates).sort(), ['date', 'imageUrls', 'pieceRate'])
})
test('rejected ledger correction keeps the edit open and surfaces the server error', async () => {
  const result = await submit({ fail: true })
  assert.ok(result.notices.includes('Save rejected'))
  assert.ok(!result.calls.some(call => call.editing === ''))
})
