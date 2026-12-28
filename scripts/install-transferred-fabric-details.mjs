import nextEnv from '@next/env'
import { readFileSync } from 'node:fs'
import { tailorManagementQuery } from './tailor-supabase-management.mjs'

nextEnv.loadEnvConfig(process.cwd())
const install = process.argv.includes('--install')
const version = '20261118000000'
const migration = readFileSync(new URL(`../supabase/migrations/${version}_transferred_fabric_details.sql`, import.meta.url), 'utf8')
const body = migration.replace(/^begin;\n/, '').replace(/\ncommit;\s*$/, '')
const quote = value => `'${value.replaceAll("'", "''")}'`
const result = await tailorManagementQuery(`begin;
  set local lock_timeout='5s';
  set local statement_timeout='60s';
  lock table public.fc_fabrics in share row exclusive mode;
  create temporary table transferred_details_before on commit drop as
    select id,to_jsonb(b) snapshot from public.fc_fabrics b;
  create temporary table transferred_source_before on commit drop as
    select id,to_jsonb(f) snapshot from public.fabrics f
    where id::text in (select snapshot->'data'->>'sourceFabricId' from transferred_details_before);
  create temporary table transferred_units_before on commit drop as
    select id,to_jsonb(u) snapshot from public.inventory_units u
    where product_id in (select id::text from transferred_source_before);
  ${body}
  do $verify$
  declare fields text[] := array['name','itemType','sku','unit','costPerMeter','sellingPrice','vendorName'];
  begin
    if exists(select 1 from transferred_details_before old full join public.fc_fabrics b using(id)
      where old.id is null or b.id is null or to_jsonb(b)-'data' is distinct from old.snapshot-'data'
        or (b.data-fields) is distinct from ((old.snapshot->'data')-fields)
        or exists(select 1 from unnest(fields) field where nullif(btrim(old.snapshot->'data'->>field),'') is not null
          and b.data->field is distinct from old.snapshot->'data'->field))
    then raise exception 'Branch quantities, identities or saved details changed; rolled back'; end if;
    if exists(select 1 from transferred_source_before old left join public.fabrics f using(id)
      where f.id is null or to_jsonb(f) is distinct from old.snapshot)
    then raise exception 'Online source data changed; rolled back'; end if;
    if exists(select 1 from transferred_units_before old left join public.inventory_units u using(id)
      where u.id is null or to_jsonb(u) is distinct from old.snapshot)
      or exists(select 1 from public.inventory_units u where u.product_id in (select id::text from transferred_source_before)
        and not exists(select 1 from transferred_units_before old where old.id=u.id))
    then raise exception 'Physical inventory changed; rolled back'; end if;
  end;
  $verify$;
  insert into supabase_migrations.schema_migrations(version,name,statements)
    values(${quote(version)},'transferred_fabric_details',array[${quote(migration)}])
    on conflict(version) do nothing;
  select
    (select count(*) from transferred_details_before old join public.fc_fabrics b using(id)
      where b.data is distinct from old.snapshot->'data') repaired_branch_items,
    (select count(*) from transferred_details_before) branch_items_verified,
    (select count(*) from transferred_units_before) physical_units_verified,
    true quantities_and_existing_details_preserved;
  ${install ? 'commit' : 'rollback'};`)
console.log(JSON.stringify({ installed: install, verified: true, result }))
