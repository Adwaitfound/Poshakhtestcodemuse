import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'
await tailorManagementQuery(readFileSync(new URL('../supabase/migrations/20261210000000_app_order_numbers.sql', import.meta.url), 'utf8'))
await tailorManagementQuery(`notify pgrst, 'reload schema'`)
console.log(JSON.stringify(await tailorManagementQuery(`select sequencename, last_value, start_value from pg_sequences where sequencename like 'customer_app_%_order_seq'`)))
