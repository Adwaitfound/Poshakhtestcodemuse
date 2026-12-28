import nextEnv from '@next/env'
import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

nextEnv.loadEnvConfig(process.cwd())
const install = process.argv.includes('--install')
const version = '20261118010000'
const migration = readFileSync(new URL(`../supabase/migrations/${version}_stock_editing_and_sizes.sql`, import.meta.url), 'utf8')
const body = migration.replace(/^begin;\n/, '').replace(/\ncommit;\s*$/, '')
const quote = value => `'${value.replaceAll("'", "''")}'`
const result = await tailorManagementQuery(`begin isolation level repeatable read;
  set local lock_timeout='5s';
  set local statement_timeout='60s';
  create temporary table category_inventory_before on commit drop as
    select 'branch' kind,id::text id,to_jsonb(b) snapshot from public.fc_fabrics b
    union all select 'online',id::text,to_jsonb(f) from public.fabrics f
    union all select 'unit',id::text,to_jsonb(u) from public.inventory_units u
    union all select 'group',id::text,to_jsonb(g) from public.offline_stock_groups g;
  ${body}
  do $verify$
  begin
    if exists(
      select 1 from category_inventory_before old full join (
        select 'branch' kind,id::text id,to_jsonb(b) snapshot from public.fc_fabrics b
        union all select 'online',id::text,to_jsonb(f) from public.fabrics f
        union all select 'unit',id::text,to_jsonb(u) from public.inventory_units u
        union all select 'group',id::text,to_jsonb(g) from public.offline_stock_groups g
      ) current using(kind,id)
      where old.snapshot is distinct from current.snapshot
    ) then raise exception 'Existing inventory changed; rolled back'; end if;
    if has_function_privilege('authenticated',
      'public.set_offline_product_category(uuid,text,text,text,integer,text,text)','execute')
      or has_function_privilege('anon',
      'public.set_offline_product_category(uuid,text,text,text,integer,text,text)','execute')
    then raise exception 'Product type editing must be server-only'; end if;
  end;
  $verify$;
  insert into supabase_migrations.schema_migrations(version,name,statements)
    values(${quote(version)},'stock_editing_and_sizes',array[${quote(migration)}])
    on conflict(version) do nothing;
  select kind,count(*) verified from category_inventory_before group by kind order by kind;
  ${install ? 'commit' : 'rollback'};`)
console.log(JSON.stringify({ installed: install, verified: true, existingInventoryUnchanged: true, result }))
