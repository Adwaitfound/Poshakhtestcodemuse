import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'
await tailorManagementQuery(readFileSync(new URL('../supabase/migrations/20261211000000_customer_app_quotes.sql', import.meta.url), 'utf8'))
console.log(JSON.stringify(await tailorManagementQuery(`select proname from pg_proc where proname in ('send_customer_app_quote','pay_customer_app_quote')`)))
