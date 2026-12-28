import { readFileSync } from 'node:fs'
import nextEnv from '@next/env'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

nextEnv.loadEnvConfig(process.cwd())
const version = '20261102000000'
const migration = readFileSync(`supabase/migrations/${version}_shared_product_categories.sql`, 'utf8')
const body = migration.replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
const result = await tailorManagementQuery(`
begin;
set local lock_timeout='5s';
set local statement_timeout='100s';
create temporary table category_migration_invariants(table_name text primary key, signature text) on commit drop;
do $$
declare
  item record;
  row_expression text;
  signature text;
begin
  for item in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','p') and c.relname<>'product_types' order by c.relname
  loop
    execute format('lock table public.%I in share row exclusive mode',item.relname);
    row_expression := case item.relname
      when 'fabrics' then '(to_jsonb(t)-''productCategory'')'
      when 'fc_fabrics' then '((to_jsonb(t)-''data'') || jsonb_build_object(''data'',t.data-''itemType''))'
      else 'to_jsonb(t)' end;
    execute format('select md5(coalesce(string_agg(row_hash,'''' order by row_hash),'''')) from
      (select md5((%s)::text) as row_hash from public.%I t) hashed',row_expression,item.relname) into signature;
    insert into category_migration_invariants values(item.relname,signature);
  end loop;
end;
$$;
${body}
do $$
declare
  item record;
  row_expression text;
  signature text;
begin
  for item in select * from category_migration_invariants order by table_name loop
    row_expression := case item.table_name
      when 'fabrics' then '(to_jsonb(t)-''productCategory'')'
      when 'fc_fabrics' then '((to_jsonb(t)-''data'') || jsonb_build_object(''data'',t.data-''itemType''))'
      else 'to_jsonb(t)' end;
    execute format('select md5(coalesce(string_agg(row_hash,'''' order by row_hash),'''')) from
      (select md5((%s)::text) as row_hash from public.%I t) hashed',row_expression,item.table_name) into signature;
    if signature is distinct from item.signature then
      raise exception 'Migration invariant failed for %. All changes rolled back.',item.table_name;
    end if;
  end loop;
end;
$$;
insert into supabase_migrations.schema_migrations(version,name,statements)
values('${version}','shared_product_categories',array['Shared product type registry and identity-linked category metadata only'])
on conflict(version) do nothing;
select jsonb_build_object(
  'migration','${version}_shared_product_categories.sql',
  'status','installed',
  'verifiedTables',(select count(*) from category_migration_invariants),
  'productTypes',(select count(*) from public.product_types),
  'onlineProducts',(select count(*) from public.fabrics),
  'branchProducts',(select count(*) from public.fc_fabrics)
) as result;
commit;
`)
console.log(JSON.stringify(result, null, 2))
