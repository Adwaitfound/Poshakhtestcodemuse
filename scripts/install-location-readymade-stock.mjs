import nextEnv from '@next/env'
import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

nextEnv.loadEnvConfig(process.cwd())
const barcodeAuthoritative = process.argv.includes('--barcode-locations-authoritative')
const preflight = await tailorManagementQuery(`
with physical as (
  select u.product_id,coalesce(u.size,'quantity') size,sum(u.current_quantity) qty
    from public.inventory_units u join public.fabrics f on f.id::text=u.product_id
    where lower(coalesce(f.type,''))<>'fabric' and u.location_type in ('fc','br')
      and u.status not in ('sold','lost','finished','in_transit') and u.current_quantity>0
      and coalesce(u.metadata->>'stockExcludedUntilInspection','false')<>'true'
    group by 1,2
), checks as (
  select p.*,coalesce((f."stockBreakdown"->>p.size)::numeric,0) pool,
    coalesce((select sum(u.current_quantity) from public.inventory_units u
      where u.product_id=p.product_id and coalesce(u.size,'quantity')=p.size and u.location_type='online'
        and u.status not in ('sold','lost','finished','in_transit') and u.current_quantity>0
        and coalesce(u.metadata->>'stockExcludedUntilInspection','false')<>'true'),0) online
  from physical p join public.fabrics f on f.id::text=p.product_id
)
select count(*) physical_product_size_groups,coalesce(sum(qty),0) verified_physical_pieces,
  count(*) filter(where pool-qty<0) negative_online_groups,
  count(*) filter(where pool-qty<online) online_identity_conflicts
  from checks;
`)
console.log(JSON.stringify({ preflight }))
if (!barcodeAuthoritative && preflight.some(row => Number(row.negative_online_groups) > 0 || Number(row.online_identity_conflicts) > 0)) {
  console.log('BLOCKED: reconcile saved Online pools and physical identities before approval. No stock or business rows changed.')
  process.exitCode = 1
} else if (process.argv.includes('--install') || process.argv.includes('--verify')) {
  const version = '20261102010000'
  const migration = readFileSync(`supabase/migrations/${version}_location_readymade_stock.sql`, 'utf8')
  const body = migration.replace(/^begin;\n/, '').replace(/\ncommit;\s*$/, '')
  const quote = value => `'${value.replaceAll("'", "''")}'`
  const result = await tailorManagementQuery(`begin;
    set local lock_timeout='5s';
    set local statement_timeout='120s';
    select set_config('poshakh.location_reconciliation',${quote(barcodeAuthoritative ? 'active_barcode_locations' : 'preserve_total')},true);
    create temporary table location_install_invariants(table_name text primary key,signature text) on commit drop;
    do $capture$
    declare r record; h text; expression text;
    begin
      for r in select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
        where n.nspname='public' and c.relkind in ('r','p')
          and c.relname not in ('fc_fabrics','location_readymade_reconciliations','location_readymade_installation')
        order by c.relname loop
        execute format('lock table public.%I in share row exclusive mode',r.relname);
        expression:=case when r.relname='fabrics' then 'to_jsonb(t)-''stockBreakdown''' else 'to_jsonb(t)' end;
        execute format('select md5(coalesce(string_agg(h,'''' order by h),'''')) from
          (select md5((%s)::text) h from public.%I t) hashes',expression,r.relname) into h;
        insert into location_install_invariants values(r.relname,h);
      end loop;
      lock table public.fc_fabrics in access exclusive mode;
    end;
    $capture$;
    create temporary table location_branch_invariants on commit drop as select id::text id,to_jsonb(b) snapshot from public.fc_fabrics b;
    ${body}
    do $verify$
    declare r record; h text; expression text;
    begin
      for r in select * from location_install_invariants loop
        expression:=case when r.table_name='fabrics' then 'to_jsonb(t)-''stockBreakdown''' else 'to_jsonb(t)' end;
        execute format('select md5(coalesce(string_agg(h,'''' order by h),'''')) from
          (select md5((%s)::text) h from public.%I t) hashes',expression,r.table_name) into h;
        if h is distinct from r.signature then raise exception 'Business-row preservation failed for %; installation rolled back',r.table_name; end if;
      end loop;
      if exists(select 1 from location_branch_invariants old left join public.fc_fabrics b on b.id::text=old.id
        where b.id is null or to_jsonb(b)-'data' is distinct from old.snapshot-'data'
          or not ((b.data-array['quantity','stockBreakdown','sizeBreakdown','stockMeters','locationInventoryVersion','itemType'])
            @> ((old.snapshot->'data')-array['quantity','stockBreakdown','sizeBreakdown','stockMeters','locationInventoryVersion','itemType'])))
      then raise exception 'Existing branch identities or metadata changed; installation rolled back'; end if;
      if exists(select 1 from public.fc_fabrics b where not exists(select 1 from location_branch_invariants old where old.id=b.id::text)
        and (b.data->>'locationInventoryVersion' is distinct from '1' or b.store_id not in ('fc','br')
          or not exists(select 1 from public.fabrics f where f.id::text=b.data->>'sourceFabricId')))
      then raise exception 'Unexpected new branch rows; installation rolled back'; end if;
    end;
    $verify$;
    insert into supabase_migrations.schema_migrations(version,name,statements)
      values(${quote(version)},'location_readymade_stock',array[${quote(migration)}])
      on conflict(version) do nothing;
    select count(*) reconciled_product_size_groups,sum(physical_fc+physical_br) physical_pieces,
      sum(shared_transit) in_transit_pieces,sum(approved_adjustment) approved_quantity_adjustment,
      (select count(*) from location_install_invariants) business_tables_verified,
      bool_and(online_before+approved_adjustment=online_after+physical_fc+physical_br+shared_transit) audited_location_quantity_identity_preserved
      from public.location_readymade_reconciliations;
    ${process.argv.includes('--install') ? 'commit' : 'rollback'};`)
  console.log(JSON.stringify({ installed: process.argv.includes('--install'), verified: true, reconciliation: result }))
} else {
  console.log('Preflight only. Use --verify for a rolled-back rehearsal or --install to persist. --barcode-locations-authoritative requires explicit approval and audits any quantity increase; unlabelled surplus is retained.')
}
