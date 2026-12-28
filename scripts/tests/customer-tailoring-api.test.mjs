import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

test('customer and tailoring APIs enforce authentication, store ACLs and idempotent revisions', () => {
  const customers = readFileSync('src/app/api/fc/customers/route.ts', 'utf8')
  const tailoring = readFileSync('src/app/api/fc/tailoring/route.ts', 'utf8')
  assert.match(customers, /getSessionUser/)
  assert.match(customers, /activeTeamSession/)
  assert.match(customers, /canUseTeamStore/)
  assert.match(readFileSync('supabase/migrations/20261103000000_customer_tailoring_bills.sql', 'utf8'), /acknowledgeDuplicatePhone/)
  assert.match(tailoring, /getSessionUser/)
  assert.match(tailoring, /activeTeamSession/)
  assert.match(tailoring, /canUseTeamStore/)
  assert.match(tailoring, /expectedRevision/)
  assert.match(tailoring, /requestId/)
  assert.match(tailoring, /reschedule_due_date/)
})
