import nextEnv from '@next/env'
import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

nextEnv.loadEnvConfig(process.cwd())
const version = '20261102020000'
const migration = readFileSync(`supabase/migrations/${version}_offline_group_identity_cast.sql`, 'utf8')
const body = migration.replace(/^begin;\n/, '').replace(/\ncommit;\s*$/, '')
const quote = value => `'${value.replaceAll("'", "''")}'`
const result = await tailorManagementQuery(`
begin;
set local lock_timeout='5s';
set local statement_timeout='90s';
create temporary table group_identity_install_invariants(table_name text primary key,row_count bigint,fingerprint text) on commit drop;
do $capture$
declare r record; n bigint; h text;
begin
  for r in select c.relname from pg_class c join pg_namespace s on s.oid=c.relnamespace
    where s.nspname='public' and c.relkind='r' order by c.relname loop
    execute format('lock table public.%I in share mode',r.relname);
    execute format('select count(*),md5(coalesce(string_agg(md5(to_jsonb(t)::text),'''' order by md5(to_jsonb(t)::text)),'''')) from public.%I t',r.relname) into n,h;
    insert into group_identity_install_invariants values(r.relname,n,h);
  end loop;
end;
$capture$;
${body}
do $verify$
declare r record; n bigint; h text;
begin
  for r in select * from group_identity_install_invariants loop
    execute format('select count(*),md5(coalesce(string_agg(md5(to_jsonb(t)::text),'''' order by md5(to_jsonb(t)::text)),'''')) from public.%I t',r.table_name) into n,h;
    if n<>r.row_count or h<>r.fingerprint then raise exception 'Business-row preservation failed; installation rolled back'; end if;
  end loop;
  if not exists(select 1 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.proname='save_offline_product_group' and strpos(p.prosrc,'affected_ids text[];')>0)
  then raise exception 'Stock group function was not repaired'; end if;
end;
$verify$;
insert into supabase_migrations.schema_migrations(version,name,statements)
  values(${quote(version)},'offline_group_identity_cast',array[${quote(migration)}])
  on conflict(version) do nothing;
select true installed,count(*) business_tables_verified,true all_row_counts_and_fingerprints_unchanged
  from group_identity_install_invariants;
commit;
`)
console.log(JSON.stringify(result))
