import nextEnv from '@next/env'
import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

nextEnv.loadEnvConfig(process.cwd())
const install = process.argv.includes('--install')
const version = '20261124010000'
const migration = readFileSync(new URL(`../supabase/migrations/${version}_employee_manual_discounts.sql`, import.meta.url), 'utf8')
const body = migration.replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
const quote = value => `'${value.replaceAll("'", "''")}'`
const tables = ['fc_fabrics', 'fabrics', 'inventory_units', 'inventory_events', 'inventory_operations', 'offline_orders', 'offline_order_changes', 'bank_transactions']
const snapshot = tables.map(table => `select '${table}' kind,${table === 'offline_order_changes' ? 'request_id' : 'id'}::text id,to_jsonb(b) snapshot from public.${table} b`).join(' union all ')
const result = await tailorManagementQuery(`begin isolation level repeatable read;
  set local lock_timeout='5s';
  set local statement_timeout='60s';
  create temporary table employee_discount_before on commit drop as ${snapshot};
  ${body}
  do $verify$
  begin
    if exists(select 1 from employee_discount_before old full join (${snapshot}) current using(kind,id)
      where old.snapshot is distinct from current.snapshot)
    then raise exception 'Existing orders, payments or inventory changed; rolled back'; end if;
    if has_function_privilege('authenticated','public.offline_discount_quote(jsonb,jsonb,text)','execute')
      or has_function_privilege('anon','public.offline_discount_quote(jsonb,jsonb,text)','execute')
      or has_function_privilege('authenticated','public.offline_discount_quote_role_base(jsonb,jsonb,text)','execute')
      or has_function_privilege('anon','public.offline_discount_quote_role_base(jsonb,jsonb,text)','execute')
      or not has_function_privilege('service_role','public.offline_discount_quote(jsonb,jsonb,text)','execute')
    then raise exception 'Discount authorization must remain server-only'; end if;
  end;
  $verify$;
  insert into supabase_migrations.schema_migrations(version,name,statements)
    values(${quote(version)},'employee_manual_discounts',array[${quote(migration)}])
    on conflict(version) do nothing;
  select kind,count(*) verified from employee_discount_before group by kind order by kind;
  ${install ? 'commit' : 'rollback'};`)
console.log(JSON.stringify({ installed: install, verified: true, existingBusinessRecordsUnchanged: true, result }))
