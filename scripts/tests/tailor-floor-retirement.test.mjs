import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import ts from 'typescript'

const root = new URL('../../', import.meta.url)

function loadTeamAccess() {
  const source = readFileSync(new URL('src/lib/team-access.ts', root), 'utf8')
  const compiled = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020 },
  }).outputText
  const module = { exports: {} }
  new Function('module', 'exports', compiled)(module, module.exports)
  return module.exports
}

test('Tailor Floor access restores owner/admin and valid team-floor accounts only', () => {
  const { tailorFloorUser } = loadTeamAccess()
  assert.equal(tailorFloorUser({ role: 'owner' }).role, 'admin')
  assert.equal(tailorFloorUser({ role: 'admin' }).role, 'admin')
  assert.equal(tailorFloorUser({ role: 'staff' }).role, 'staff')
  assert.equal(tailorFloorUser({ role: 'fc', teamRole: 'staff', storeId: 'both' }).role, 'staff')
  assert.equal(tailorFloorUser({ role: 'fc', teamRole: 'manager', storeId: 'fc' }).role, 'staff')
  assert.equal(tailorFloorUser({ role: 'fc', teamRole: 'manager', storeId: 'both' }), null)
  assert.equal(tailorFloorUser({ role: 'franchise' }), null)
})

test('restored floor-data reads safely and writes through the independent task stock wrapper', () => {
  const source = readFileSync(new URL('src/app/api/readymade/tailor/floor-data/route.ts', root), 'utf8')
  assert.match(source, /tailor_floor_documents_list/)
  assert.match(source, /getTailorFloorUser/)
  assert.match(source, /requireSameOrigin/)
  assert.equal((source.match(/tailor_write_task_document/g) || []).length, 2)
  assert.doesNotMatch(source, /retiredTailorFloor|tailor_write_document`/)
  assert.match(source, /20261031060000_tailor_independent_workflows\.sql/)
})

test('inventory restores original task operations without reintroducing order-demand registration', () => {
  const source = readFileSync(new URL('src/app/api/readymade/tailor/inventory/route.ts', root), 'utf8')
  assert.match(source, /tailor_start_live_manual_stock/)
  assert.match(source, /tailor_undo_live_start_manual_stock/)
  for (const action of ['dispatch', 'approve-shopify-task', 'correct-shopify-task-product', 'myntra-task', 'myntra-stock', 'manage-task', 'reverse']) {
    assert.ok(source.includes(`'${action}'`), `Missing inventory action ${action}`)
  }
  assert.doesNotMatch(source, /reserve-order|syncTailorOrderStock|retiredTailorFloor/)
  assert.match(source, /requireSameOrigin/)
  assert.match(source, /20261031020000_restore_readymade_tailor_floor\.sql/)
})

test('inventory image route accepts same-origin or HTTPS images only', () => {
  const source = readFileSync(new URL('src/app/api/readymade/tailor/inventory/image/route.ts', root), 'utf8')
  assert.match(source, /getTailorFloorUser/)
  assert.match(source, /remote\.protocol !== 'https:'/)
  assert.match(source, /remote\.username \|\| remote\.password/)
})
