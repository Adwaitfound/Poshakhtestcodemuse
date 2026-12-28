// Apply sql/stock_history.sql via Supabase exec_sql RPC.
// Idempotent: re-running is safe.

import { createClient } from '@supabase/supabase-js'
import { readFileSync, existsSync } from 'fs'

for (const f of ['.env.local', '.env.vercel.tmp']) {
  if (!existsSync(f)) continue
  readFileSync(f, 'utf8').split('\n').forEach(l => {
    const m = l.match(/^([A-Z0-9_]+)=(.*)$/)
    if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^"|"$/g, '').replace(/\\n/g, '').trim()
  })
}

const sb = createClient(
  process.env.NEXT_PUBLIC_SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY,
)

const sql = readFileSync('sql/stock_history.sql', 'utf8')

const { error } = await sb.rpc('exec_sql', { sql })
if (error) {
  console.error('rpc exec_sql missing or failed:', error.message)
  console.log('\nRun this SQL manually in the Supabase SQL Editor:\n')
  console.log(sql)
  process.exit(1)
}
console.log('✓ stock_history table + indexes + policy applied.')
