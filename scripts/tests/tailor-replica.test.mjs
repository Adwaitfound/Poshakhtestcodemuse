import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import ts from 'typescript'

const require = createRequire(import.meta.url)
const module = { exports: {} }
new Function('require', 'module', 'exports', ts.transpileModule(readFileSync('src/lib/tailor-replica.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText)(require, module, module.exports)
const { parseTailorReplicaCommit: parse, validateTailorReplicaDocument: validate, readTailorReplica: read, commitTailorReplica: save } = module.exports
const id = '31000000-0000-4000-8000-000000000001'
const production = (extra = {}) => ({ type: 'production', date: '2026-10-30', tailor: 'Tailor A', product: 'Blue Dress', workType: 'Cut',
  sizes: { M: 2, L: 1 }, pieceRate: 20, totalPieces: 3, amount: 60, qcStatus: 'pending', ...extra })
const commit = (data = production(), extra = {}) => ({ action: 'commit', requestId: id, expectedRevision: 0,
  operations: [{ collection: 'ledger', id, kind: 'set', data }], ...extra })
const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII='
const jpeg = `data:image/jpeg;base64,${Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0xff, 0xd9]).toString('base64')}`

test('replica accepts exact production, pending QC, payment, sign-off and setup documents', () => {
  assert.equal(parse(commit()).operations[0].data.qcStatus, 'pending')
  validate('ledger', { type: 'payment', date: '2026-10-30', tailor: 'Tailor A', amount: 0, signature: png, note: 'Cycle Sign-Off', periodStart: '2026-10-15', periodEnd: '2026-10-30' })
  validate('config', { tailors: ['Tailor A'], products: [{ name: 'Blue Dress', image: 'https://images.example.com/dress.jpg' }] })
  validate('priority_tasks', { product: 'Blue Dress', size: 'M', quantity: 3, pieceRate: 120, status: 'pending', workType: 'Stitch', priority: '3', startedBy: null, startedAt: null })
})
test('replica validates numeric types, finite values and whole pieces', () => {
  for (const patch of [{ amount: -1 }, { pieceRate: Infinity }, { pieceRate: NaN }, { amount: '60' }, { totalPieces: 3.2 }, { sizes: { M: -1 } }, { sizes: { M: '3' } }, { sizes: { M: 1.5 } }]) {
    assert.throws(() => parse(commit(production(patch))), /Invalid/)
  }
})
test('production total and amount must agree; pending is not silently approved or excluded', () => {
  assert.throws(() => parse(commit(production({ totalPieces: 4 }))), /quantities/)
  assert.throws(() => parse(commit(production({ amount: 61 }))), /amount/)
  assert.throws(() => parse(commit(production({ qcStatus: 'unknown' }))), /QC/)
  assert.equal(parse(commit()).operations[0].data.qcStatus, 'pending')
})
test('only cancelled tasks can have zero pieces', () => {
  const task = { product: 'Dress', size: 'M', quantity: 0, pieceRate: 120, status: 'pending' }
  assert.throws(() => validate('priority_tasks', task), /cancelled/)
  validate('priority_tasks', { ...task, status: 'cancelled' })
})
test('partial QC and task changes remain valid without resending the complete document', () => {
  parse(commit(undefined, { operations: [{ collection: 'ledger', id, kind: 'update', data: { qcStatus: 'rejected' } }] }))
  validate('priority_tasks', { status: 'in_progress', startedBy: 'Tailor A', startedAt: '2026-10-30T12:00:00Z' }, true)
  assert.throws(() => validate('ledger', { stockDeducted: true }, true), /Unsupported/)
})
test('request identity, revision and atomic operation constraints are mandatory', () => {
  for (const patch of [{ requestId: 'not-a-uuid' }, { expectedRevision: undefined }, { expectedRevision: -1 }, { expectedRevision: 0.1 }, { operations: [] }, { operations: Array(501).fill({}) }]) {
    assert.throws(() => parse(commit(undefined, patch)))
  }
  const duplicate = commit()
  duplicate.operations.push(duplicate.operations[0])
  assert.throws(() => parse(duplicate), /same document/)
  assert.throws(() => parse(commit(undefined, { operations: [{ collection: 'config', id: 'secret', kind: 'delete' }] })), /config\/setup/)
  assert.throws(() => parse(commit(undefined, { operations: [{ collection: 'ledger', id: '../escape', kind: 'delete' }] })), /id/)
})
test('photos accept HTTPS, JPEG/PNG data and null slots but reject executable or mislabeled data', () => {
  validate('ledger', production({ imageUrls: { chest: png, waist: null, hip: 'https://example.com/qc.jpg' } }))
  validate('ledger', production({ imageUrls: { chest: jpeg, waist: png, hip: jpeg } }))
  for (const image of ['javascript:alert(1)', 'http://example.com/a.jpg', 'data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,YmFk', 'data:image/jpeg;base64,iVBORw0KGgo=', 'https://user:pass@example.com/a.jpg', `data:image/png;base64,${'A'.repeat(2 * 1024 * 1024)}`]) {
    assert.throws(() => validate('ledger', production({ imageUrls: { chest: image } })), /Invalid/)
  }
  assert.throws(() => validate('ledger', production({ imageUrls: { unexpected: null } })), /photos/)
})
test('product images must use HTTPS and configuration rejects duplicates and unexpected fields', () => {
  for (const image of ['data:image/png;base64,iVBORw0KGgo=', 'http://example.com/a.jpg', 'javascript:alert(1)']) {
    assert.throws(() => validate('config', { tailors: [], products: [{ name: 'Dress', image }] }), /HTTPS/)
  }
  assert.throws(() => validate('config', { tailors: ['A', 'A'], products: [] }), /Duplicate/)
  assert.throws(() => validate('config', { tailors: [], products: [{ name: 'A', image: '', secret: 'x' }] }), /product/)
})
test('dates are real calendar days, not rollover dates', () => {
  assert.throws(() => parse(commit(production({ date: '2026-02-30' }))), /date/)
  assert.throws(() => parse(commit(production({ date: 'no date' }))), /date/)
  assert.throws(() => parse(commit(production({ date: '2026-99-99' }))), /date/)
})
test('RPC responses remain full snapshots and mutation uses trusted actor', async () => {
  const snapshot = { revision: 1, ledger: [], tasks: [], setup: { tailors: [], products: [] } }
  const calls = []
  const admin = { rpc: async (...args) => { calls.push(args); return { data: snapshot, error: null } } }
  assert.deepEqual(await read(admin), snapshot)
  assert.deepEqual(await save(admin, parse(commit()), 'Trusted admin'), snapshot)
  assert.equal(calls[0][0], 'tailor_replica_snapshot')
  assert.equal(calls[1][0], 'tailor_replica_commit')
  assert.equal(calls[1][1].p_actor, 'Trusted admin')
})
test('database conflicts and validation errors map to stable explicit errors', async () => {
  for (const [message, status, code] of [
    ['TAILOR_REPLICA_CONFLICT', 409, 'REVISION_CONFLICT'],
    ['TAILOR_REPLICA_REQUEST_REUSED', 409, 'REQUEST_ID_REUSED'],
    ['TAILOR_REPLICA_INVALID: Task split exceeds source quantity', 400, 'INVALID_REQUEST'],
  ]) {
    await assert.rejects(() => save({ rpc: async () => ({ error: { message } }) }, parse(commit()), 'Admin'), error => error.status === status && error.code === code)
  }
})
test('missing RPCs or tables explicitly identify the required migration for reads and commits', async () => {
  for (const code of ['PGRST202', '42883', '42P01']) {
    const admin = { rpc: async () => ({ error: { code, message: 'Missing schema object' } }) }
    for (const action of [() => read(admin), () => save(admin, parse(commit()), 'Admin')]) {
      await assert.rejects(action, error => error.status === 503 && error.code === 'MIGRATION_REQUIRED'
        && error.message === 'Apply 20261031010000_tailor_replica.sql before using Tailor Floor')
    }
  }
})
test('unexpected Supabase errors are logged, never echoed as a successful local save', async () => {
  const errors = []
  const original = console.error
  console.error = (...args) => errors.push(args)
  try {
    await assert.rejects(() => read({ rpc: async () => ({ error: { message: 'connection failed' } }) }), error => error.status === 503 && error.code === 'SERVICE_UNAVAILABLE')
    assert.equal(errors.length, 1)
  } finally { console.error = original }
})
