// Add amazonOrderId column + unique index to production_orders.
// Safe to re-run (IF NOT EXISTS).

import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'
for (const f of ['.env.local', '.env.vercel.tmp']) {
  if (!existsSync(f)) continue
  readFileSync(f, 'utf8').split('\n').forEach(l => {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '').replace(/\\n/g, '').trim()
  })
}
const sb = createClient(process.env.NEXT_PUBLIC_SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY)

const sql = `
  ALTER TABLE production_orders ADD COLUMN IF NOT EXISTS "amazonOrderId" TEXT;
  CREATE UNIQUE INDEX IF NOT EXISTS production_orders_amazon_order_id_idx
    ON production_orders ("amazonOrderId")
    WHERE "amazonOrderId" IS NOT NULL;
`

const { error } = await sb.rpc('exec_sql', { sql })
if (error) {
  console.error('rpc exec_sql missing or failed:', error.message)
  console.log('\nRun this SQL manually in Supabase SQL Editor:\n')
  console.log(sql)
  process.exit(1)
}
console.log('✓ Added amazonOrderId column + index.')
