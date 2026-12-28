import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const module = { exports: {} }
new Function('module', 'exports', ts.transpileModule(readFileSync('src/lib/tailor-production.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
}).outputText)(module, module.exports)
const domain = module.exports
const create = { action: 'create', requestId: '31000000-0000-4000-8000-000000000001', expectedRevision: 0,
  productId: 'exact-product', sizes: { M: 10 }, workType: 'Both', plannedMetres: 5, cuttingRate: 0,
  stitchingRate: 250, accessoriesCost: 0, packagingCost: 0, otherCost: 0, tailor: 'A', date: '2026-10-31' }
const receive = { action: 'receive', requestId: create.requestId, expectedRevision: 1, batchId: create.requestId,
  date: create.date, actualFabricMetres: 5, accepted: { M: 8 }, rejected: { M: 1 }, rework: { M: 1 },
  confirmed: true, imageUrls: { chest: 'https://example.com/chest.jpg', waist: 'https://example.com/waist.jpg', hip: 'https://example.com/hip.jpg' } }

test('cost estimate includes frozen fabric price and performed-stage labour plus extras', () => {
  assert.deepEqual(domain.estimateTailorProductionCost({ ...create, fabricCostPerMetre: 200 }),
    { estimatedTotalCost: 3500, estimatedCostPerPiece: 350 })
  assert.equal(domain.estimateTailorProductionCost({ ...create, cuttingRate: 50, accessoriesCost: 100, fabricCostPerMetre: 200 }).estimatedCostPerPiece, 410)
  assert.equal(domain.estimateTailorProductionCost({ ...create, cuttingRate: 50, workType: 'Cut', fabricCostPerMetre: 200 }).estimatedCostPerPiece, 150)
})
test('strict commands reject task linking and preserve receipt identity', () => {
  assert.throws(() => domain.parseTailorProductionCommand({ ...create, sourceTaskId: 'source' }), /Unsupported/)
  assert.deepEqual(domain.parseTailorProductionCommand({ ...create, sizes: { 'Custom size': 2 } }).sizes, { 'Custom size': 2 })
  assert.deepEqual(domain.parseTailorProductionCommand(receive), receive)
  for (const action of ['start', 'return-to-queue', 'cancel']) {
    const command = { action, requestId: create.requestId, expectedRevision: 1, batchId: create.requestId }
    assert.deepEqual(domain.parseTailorProductionCommand(command), command)
  }
})
test('nonfinite rates, fractional/negative quantities, unknown fields, dates and unperformed labour are rejected', () => {
  for (const extra of [
    { sizes: { M: 1.5 } }, { sizes: { M: -1 } }, { sizes: {} }, { stitchingRate: NaN }, { cuttingRate: Infinity },
    { fabricCostPerMetre: 2 }, { actor: 'spoof' }, { expectedRevision: 1 }, { requestId: 'not-a-uuid' },
    { date: '2026-02-30' }, { workType: 'Stitch', cuttingRate: 50 }, { plannedMetres: 0 }, { productId: ' ' }, { tailor: '' },
  ]) assert.throws(() => domain.parseTailorProductionCommand({ ...create, ...extra }), domain.TailorProductionError)
})
test('receipts require confirmation, valid image content/URLs and strictly bounded size observations', () => {
  for (const extra of [
    { confirmed: false }, { confirmed: undefined }, { accepted: { M: 2.2 } }, { actualFabricMetres: Infinity },
    { imageUrls: { chest: 'javascript:alert(1)' } }, { imageUrls: { chest: 'https://user:password@example.com/x' } },
    { imageUrls: { chest: 'data:image/png;base64,YWJjZA==' } }, { imageUrls: { extra: 'https://example.com/x.jpg' } },
    { imageUrls: { chest: 'x'.repeat(2 * 1024 * 1024 + 1) } }, { date: 'bad' },
    { accepted: {}, rejected: {}, rework: {} },
  ]) assert.throws(() => domain.parseTailorProductionCommand({ ...receive, ...extra }), domain.TailorProductionError)
  const png = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII='
  assert.equal(domain.parseTailorProductionCommand({ ...receive, imageUrls: { chest: png } }).imageUrls.chest, png)
})
test('missing migration and optimistic conflicts remain actionable and do not leak unexpected DB details', () => {
  for (const code of ['PGRST202', '42883', '42P01']) {
    assert.equal(domain.productionDatabaseError({ code }).code, 'MIGRATION_REQUIRED')
    assert.equal(domain.productionDatabaseError({ code }).status, 503)
  }
  assert.equal(domain.productionDatabaseError({ message: 'REVISION_CONFLICT' }).status, 409)
  assert.equal(domain.productionDatabaseError({ message: 'REQUEST_CONFLICT' }).code, 'REQUEST_CONFLICT')
  assert.equal(domain.productionDatabaseError({ code: '42501' }).status, 403)
  assert.equal(domain.productionDatabaseError({ message: 'sensitive connection detail' }).message.includes('sensitive'), false)
})
test('server commits use trusted actor/role and return a directly typed persisted workspace', async () => {
  const workspace = { ready: true, workflowVersion: 2, products: [], fabrics: [], batches: [], receipts: [], warnings: [] }
  const calls = []
  const client = { rpc: async (...args) => { calls.push(args); return { data: workspace, error: null } } }
  assert.deepEqual(await domain.commitTailorProduction(client, create, 'Admin', 'admin'), workspace)
  assert.deepEqual(calls[0], ['tailor_production_costing_workspace'])
  assert.deepEqual(calls[1], ['tailor_production_costing_commit', { p_request: create, p_actor: 'Admin', p_role: 'admin' }])
  assert.deepEqual(await domain.loadTailorProduction(client), workspace)
  await assert.rejects(domain.loadTailorProduction({ rpc: async () => ({ data: { workflowVersion: 2 }, error: null }) }), /Invalid production service/)
  const oldCalls = []
  await assert.rejects(domain.commitTailorProduction({ rpc: async name => { oldCalls.push(name); return { data: { batches: [], receipts: [] }, error: null } } }, create, 'Admin', 'admin'), /20261031060000/)
  assert.deepEqual(oldCalls, ['tailor_production_costing_workspace'])
})
