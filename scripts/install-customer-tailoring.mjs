import nextEnv from '@next/env'
import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

nextEnv.loadEnvConfig(process.cwd())
const install = process.argv.includes('--install')
const verifyOnly = process.argv.includes('--verify')
const migrationArgument = process.argv.slice(2).find(flag => flag.startsWith('--migration='))
const migrationStem = migrationArgument?.slice('--migration='.length) || '20261103000000_customer_tailoring_bills'
if (install === verifyOnly || process.argv.slice(2).some(flag => !['--install', '--verify'].includes(flag) && !flag.startsWith('--migration='))) {
  throw new Error('Choose exactly one mode: --verify (atomic install/rollback rehearsal) or --install.')
}

const migrationMatch = migrationStem.match(/^([0-9]{14})_([a-z0-9_]+)$/)
if (!migrationMatch) throw new Error('Migration must use a timestamped lowercase Supabase migration name.')
const [, version, migrationName] = migrationMatch
const migration = readFileSync(`supabase/migrations/${version}_${migrationName}.sql`, 'utf8')
const body = migration.replace(/^begin;\s*/i, '').replace(/\s*commit;\s*$/i, '')
const quote = value => `'${String(value).replaceAll("'", "''")}'`
const result = await tailorManagementQuery(`
begin;
set local lock_timeout='5s';
set local statement_timeout='120s';
do $preflight$
begin
  if to_regclass('public.offline_orders') is null or to_regclass('public.offline_customers') is null
    or to_regclass('public.offline_order_changes') is null then
    raise exception 'Required offline billing tables are missing; no installation performed';
  end if;
  if to_regprocedure('public.unified_offline_checkout(jsonb,text,text)') is null
    or to_regprocedure('public.update_unified_offline_order(jsonb,text,text)') is null then
    raise exception 'Required checkout/payment functions are missing; no installation performed';
  end if;
end;
$preflight$;
create temporary table customer_tailoring_invariants(table_name text primary key,signature text) on commit drop;
do $capture$
declare r record; h text;
begin
  for r in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind in ('r','p')
      and c.relname not in ('offline_customer_audit','offline_tailoring_actions')
    order by c.relname loop
    execute format('lock table public.%I in share row exclusive mode',r.relname);
    execute format('select md5(coalesce(string_agg(md5(to_jsonb(t)::text),'''' order by md5(to_jsonb(t)::text)),'''')) from public.%I t',r.relname) into h;
    insert into customer_tailoring_invariants values(r.relname,h);
  end loop;
end;
$capture$;
${body}
do $verify$
declare r record; h text;
begin
  for r in select * from customer_tailoring_invariants loop
    execute format('select md5(coalesce(string_agg(md5(to_jsonb(t)::text),'''' order by md5(to_jsonb(t)::text)),'''')) from public.%I t',r.table_name) into h;
    if h is distinct from r.signature then raise exception 'Business row preservation failed for %; transaction rolled back',r.table_name; end if;
  end loop;
  if to_regprocedure('public.allocate_offline_customer_payment(jsonb,text,text)') is null
    or to_regprocedure('public.manage_offline_customer(jsonb,text,text)') is null
    or to_regprocedure('public.manage_offline_tailoring_job(jsonb,text,text)') is null then
    raise exception 'Expected customer/tailoring API functions are missing; transaction rolled back';
  end if;
end;
$verify$;
${install ? `insert into supabase_migrations.schema_migrations(version,name,statements)
  values(${quote(version)},${quote(migrationName)},array[${quote(migration)}])
  on conflict(version) do nothing;` : ''}
${install ? 'commit;' : 'rollback;'}
`)
console.log(JSON.stringify({
  migration: `${version}_${migrationName}`,
  installed: install,
  rollbackRehearsed: verifyOnly,
  verification: result,
  preservedBusinessRows: true,
}))
