import { createClient } from '@supabase/supabase-js'
import { readFileSync } from 'fs'

readFileSync('.env.local', 'utf8').split('\n').forEach(l => {
  const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
  if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g,'').trim()
})

const SUPA_URL = process.env.NEXT_PUBLIC_SUPABASE_URL
const SERVICE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY
const ANON_KEY = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY

const sbAdmin = createClient(SUPA_URL, SERVICE_KEY)
const sbAnon = createClient(SUPA_URL, ANON_KEY)

// 1. Try inserting into stock_history with anon client
console.log('\n=== Test stock_history insert (anon) ===')
const { error: shAnonErr } = await sbAnon.from('stock_history').insert({
  fabric_id: 'test-fabric-id',
  type: 'QUICK_ADD',
  qty_change: 1,
})
if (shAnonErr) console.error('FAIL:', shAnonErr.code, shAnonErr.message)
else {
  console.log('OK — cleaning up')
  await sbAdmin.from('stock_history').delete().eq('fabric_id', 'test-fabric-id')
}

// 2. Check fba_inventory columns by inserting with admin
console.log('\n=== Test fba_inventory insert (admin) ===')
const testId = 'test-fba-' + Date.now()
const { error: fbaAdminErr } = await sbAdmin.from('fba_inventory').insert({
  id: testId,
  data: { name: 'Test Item', sku: 'TEST', quantity: 1 },
})
if (fbaAdminErr) console.error('FAIL (admin):', fbaAdminErr.code, fbaAdminErr.message)
else {
  console.log('Admin insert OK')
  // check columns inserted
  const { data: row } = await sbAdmin.from('fba_inventory').select('*').eq('id', testId).single()
  console.log('Row columns:', Object.keys(row || {}))
  await sbAdmin.from('fba_inventory').delete().eq('id', testId)
}

// 3. Try fba_inventory insert with anon client
console.log('\n=== Test fba_inventory insert (anon) ===')
const { error: fbaAnonErr } = await sbAnon.from('fba_inventory').insert({
  id: 'test-anon-' + Date.now(),
  data: { name: 'Test Anon', sku: 'ANON-TEST', quantity: 1 },
})
if (fbaAnonErr) console.error('FAIL (anon):', fbaAnonErr.code, fbaAnonErr.message)
else {
  console.log('Anon insert OK')
  await sbAdmin.from('fba_inventory').delete().eq('data->>name', 'Test Anon')
}

// 4. Check RLS policies
console.log('\n=== RLS policies on stock_history & fba_inventory ===')
const { data: policies } = await sbAdmin.rpc('pg_policies_info').catch(() => ({ data: null }))
if (!policies) {
  // fallback: check via information_schema
  const url = `${SUPA_URL}/rest/v1/rpc/exec_sql`
  // just report what we know
  console.log('Cannot check RLS via RPC — policies need to be verified in Supabase dashboard')
  console.log('Expected: stock_history and fba_inventory both need anon INSERT grants')
}
