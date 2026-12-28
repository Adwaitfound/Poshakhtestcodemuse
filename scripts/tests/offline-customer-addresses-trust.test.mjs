import { test } from 'node:test'
import assert from 'node:assert/strict'
import { sql } from './tailor-db.mjs'

test('address wrappers alone are service callable; prior layers and validation helpers remain private', () => {
  for (const role of ['anon', 'authenticated']) {
    for (const fn of ['unified_offline_checkout(jsonb,text,text)', 'edit_unified_offline_order(jsonb,text,text)',
      'unified_offline_checkout_before_customer_address(jsonb,text,text)', 'edit_unified_offline_order_before_customer_address(jsonb,text,text)',
      'offline_customer_address(jsonb)', 'sync_unified_offline_customer_address()']) {
      assert.equal(sql(`select has_function_privilege('${role}','${fn}','execute')`), 'f', `${role} ${fn}`)
    }
  }
  for (const fn of ['unified_offline_checkout(jsonb,text,text)', 'edit_unified_offline_order(jsonb,text,text)']) {
    assert.equal(sql(`select has_function_privilege('service_role','${fn}','execute')`), 't')
  }
  for (const fn of ['unified_offline_checkout_before_customer_address(jsonb,text,text)', 'edit_unified_offline_order_before_customer_address(jsonb,text,text)']) {
    assert.equal(sql(`select has_function_privilege('service_role','${fn}','execute')`), 'f')
  }
})

test('address injection runs before cached list snapshot and retains business-date/audit triggers', () => {
  const triggers = sql(`select tgname from pg_trigger where tgrelid='offline_orders'::regclass and not tgisinternal order by tgname`).split('\n')
  assert.ok(triggers.includes('a_offline_order_business_dates'))
  assert.ok(triggers.indexOf('b_offline_order_customer_address') < triggers.indexOf('offline_order_cache_list_data'))
  assert.equal(sql(`select count(*) from pg_trigger where tgrelid='offline_order_changes'::regclass
    and tgname='offline_order_audit_final_state' and not tgisinternal`), '1')
})
