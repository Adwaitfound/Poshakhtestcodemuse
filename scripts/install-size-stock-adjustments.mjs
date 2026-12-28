import nextEnv from '@next/env'
import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

nextEnv.loadEnvConfig(process.cwd())
const install = process.argv.includes('--install')
const version = '20261124000000'
const migration = readFileSync(new URL(`../supabase/migrations/${version}_size_stock_adjustments.sql`, import.meta.url), 'utf8')
const body = migration.replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
const quote = value => `'${value.replaceAll("'", "''")}'`
const snapshot = `
  select 'branch' kind,id::text id,to_jsonb(b) snapshot from public.fc_fabrics b
  union all select 'online',id::text,to_jsonb(f) from public.fabrics f
  union all select 'unit',id::text,to_jsonb(u) from public.inventory_units u
  union all select 'event',id::text,to_jsonb(e) from public.inventory_events e
  union all select 'operation',id::text,to_jsonb(o) from public.inventory_operations o`
const result = await tailorManagementQuery(`begin isolation level repeatable read;
  set local lock_timeout='5s';
  set local statement_timeout='60s';
  create temporary table size_stock_before on commit drop as ${snapshot};
  ${body}
  do $verify$
  begin
    if exists(select 1 from size_stock_before old full join (${snapshot}) current using(kind,id)
      where old.snapshot is distinct from current.snapshot)
    then raise exception 'Existing inventory changed; rolled back'; end if;
    if has_function_privilege('authenticated',
      'public.remove_offline_variation_stock(uuid,text,text,text,numeric,numeric,text,text)','execute')
      or has_function_privilege('anon',
      'public.remove_offline_variation_stock(uuid,text,text,text,numeric,numeric,text,text)','execute')
    then raise exception 'Stock corrections must be server-only'; end if;
  end;
  $verify$;
  insert into supabase_migrations.schema_migrations(version,name,statements)
    values(${quote(version)},'size_stock_adjustments',array[${quote(migration)}])
    on conflict(version) do nothing;
  select kind,count(*) verified from size_stock_before group by kind order by kind;
  ${install ? 'commit' : 'rollback'};`)
console.log(JSON.stringify({ installed: install, verified: true, existingInventoryUnchanged: true, result }))
