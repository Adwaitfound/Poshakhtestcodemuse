import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { sql } from './tailor-db.mjs'

const migration = readFileSync('supabase/migrations/20261030090000_online_sku_master.sql', 'utf8')
  .replace(/^begin;\s*/i, '').replace(/commit;\s*$/i, '')
const mapping = {
  productId: 'sku:local', sku: 'OG-BLCK-S', size: 'S',
  shopifyVariantId: 'gid://shopify/ProductVariant/101', shopifyProductId: 'gid://shopify/Product/10',
  productTitle: 'Original Black', variantTitle: 'Small', fbaSkus: ['FBA-OG-1'],
}
const json = value => `'${JSON.stringify(value).replaceAll("'", "''")}'::jsonb`
const fixture = `
  insert into fabrics(id,name,type,sku,"stockBreakdown") values
    ('sku:local','Legacy name','outfit','OLD-CODE','{"S":5,"M":3}'),
    ('sku:other','Duplicate old name','outfit','OLD-CODE','{"S":2}'),
    ('sku:raw','Raw fabric','fabric','RAW','{}');
  select create_inventory_unit(p_barcode=>'SKU-OLD-LABEL',p_unit_type=>'outfit',p_item_name=>'Legacy name',p_product_id=>'sku:local',p_sku=>'LEGACY-SAVED',p_size=>'S',p_location_type=>'online');
  ${migration}
`
const enabled = { skip: !process.env.TEST_DATABASE_URL && 'Requires the isolated test database' }

test('SKU preview/apply preserves every stock, offline, order and physical label record; only identity tables change', enabled, () => {
  const tables = ['fabrics', 'fc_fabrics', 'fba_inventory', 'inventory_units', 'inventory_events', 'offline_orders', 'production_orders']
  const result = sql(`
    begin;
    ${fixture}
    create temporary table sku_snapshots(table_name text,snapshot jsonb) on commit drop;
    ${tables.map(table => `insert into sku_snapshots select '${table}', coalesce(jsonb_agg(to_jsonb(row) order by to_jsonb(row)::text),'[]') from ${table} row;`).join('\n')}
    do $assert$
    declare
      preview jsonb;
      applied jsonb;
      entry record;
      current_rows jsonb;
      role_name text;
      table_name text;
    begin
      preview := apply_online_sku_mappings(${json([mapping])},'Trusted admin');
      if preview->'conflicts'<>'[]'::jsonb or (preview->>'applied')::boolean then raise exception 'Invalid preview: %',preview; end if;
      if exists(select 1 from online_sku_variants) or exists(select 1 from online_sku_audit) then raise exception 'Preview wrote data'; end if;
      applied := apply_online_sku_mappings(${json([mapping])},'Trusted admin',true,preview->>'revision');
      if not (applied->>'applied')::boolean or (select count(*) from online_sku_variants)<>1 then raise exception 'Apply failed'; end if;
      if (select canonical_sku from online_sku_channels where channel_sku_key='FBA-OG-1') <> 'OG-BLCK-S' then raise exception 'FBA mapping missing'; end if;
      if (select actor from online_sku_audit limit 1)<>'Trusted admin' then raise exception 'Missing audit'; end if;
      for entry in select * from sku_snapshots loop
        execute format('select coalesce(jsonb_agg(to_jsonb(row) order by to_jsonb(row)::text),''[]'') from %I row',entry.table_name) into current_rows;
        if entry.snapshot is distinct from current_rows then raise exception 'Mapping changed %',entry.table_name; end if;
      end loop;
      begin
        perform apply_online_sku_mappings(${json([mapping])},'Trusted admin',true,preview->>'revision');
        raise exception 'Stale preview accepted';
      exception when raise_exception then
        if sqlerrm not like 'Mappings changed since preview%' then raise; end if;
      end;
      foreach role_name in array array['anon','authenticated'] loop
        if has_function_privilege(role_name,'apply_online_sku_mappings(jsonb,text,boolean,text)','EXECUTE') then raise exception 'Public role can change mappings'; end if;
        foreach table_name in array array['online_sku_variants','online_sku_channels','online_sku_audit'] loop
          if has_table_privilege(role_name,table_name,'SELECT,INSERT,UPDATE,DELETE') then raise exception 'Browser role can access mappings'; end if;
        end loop;
      end loop;
    end;
    $assert$;
    set local role service_role;
    select sku from online_sku_variants where sku_key='OG-BLCK-S';
    reset role;
    select create_inventory_unit(p_barcode=>'SKU-NEW-ONLINE',p_unit_type=>'outfit',p_item_name=>'Legacy name',p_product_id=>'sku:local',p_sku=>'FORGED',p_size=>'S',p_location_type=>'online');
    select create_inventory_unit(p_barcode=>'SKU-NEW-OFFLINE',p_unit_type=>'outfit',p_item_name=>'Legacy name',p_product_id=>'sku:local',p_sku=>'OFFLINE-KEEP',p_size=>'S',p_location_type=>'fc');
    do $assert$
    begin
      if (select sku from inventory_units where barcode='SKU-OLD-LABEL') is distinct from 'LEGACY-SAVED' then
        raise exception 'Old label SKU changed';
      end if;
      if (select sku from inventory_units where barcode='SKU-NEW-ONLINE')<>'OG-BLCK-S' then raise exception 'New online label not canonical'; end if;
      if (select sku from inventory_units where barcode='SKU-NEW-OFFLINE')<>'OFFLINE-KEEP' then raise exception 'Offline label changed'; end if;
      begin
        perform create_inventory_unit(p_barcode=>'SKU-WRONG-SIZE',p_unit_type=>'outfit',p_item_name=>'Legacy name',p_product_id=>'sku:local',p_size=>'XL',p_location_type=>'online');
        raise exception 'Unmapped label size accepted';
      exception when raise_exception then
        if sqlerrm not like 'Map this online product size%' then raise; end if;
      end;
    end;
    $assert$;
    select 'online-sku-isolation-ok';
    rollback;
  `)
  assert.match(result, /online-sku-isolation-ok/)
  assert.match(result, /OG-BLCK-S/)
})

test('duplicate sizes, shared SKUs, cross-product assignments, raw fabrics and FBA collisions cannot partially apply', enabled, () => {
  const conflicts = [
    [mapping, { ...mapping, productId: 'sku:other' }],
    [mapping, { ...mapping, sku: 'OG-BLCK-SECOND', shopifyVariantId: 'gid://shopify/ProductVariant/102' }],
    [mapping, mapping],
    [mapping, { ...mapping, sku: 'OTHER-M', size: 'M', shopifyProductId: 'gid://shopify/Product/11', shopifyVariantId: 'gid://shopify/ProductVariant/103' }],
    [mapping, { ...mapping, sku: 'OTHER-S', productId: 'sku:other', shopifyVariantId: 'gid://shopify/ProductVariant/104' }],
    [mapping, { ...mapping, sku: 'OG-BLCK-M', size: 'M', shopifyVariantId: 'gid://shopify/ProductVariant/102', fbaSkus: ['fba-og-1'] }],
    [mapping, { ...mapping, sku: 'FBA-OG-1', size: 'M', shopifyVariantId: 'gid://shopify/ProductVariant/102', fbaSkus: [] }],
    [{ ...mapping, productId: 'sku:raw' }],
    [{ ...mapping, productId: 'not-an-online-product' }],
  ]
  sql(`begin; ${fixture}
    do $assert$
    declare result jsonb;
    begin
      ${conflicts.map(rows => `
        result := apply_online_sku_mappings(${json(rows)},'Trusted admin',true,'forged');
        if result->'conflicts'='[]'::jsonb then raise exception 'Conflict not detected: %',result; end if;
        if exists(select 1 from online_sku_variants) or exists(select 1 from online_sku_channels) or exists(select 1 from online_sku_audit) then
          raise exception 'Conflicting batch partially wrote data';
        end if;
      `).join('\n')}
    end;
    $assert$;
    rollback;`)
})

test('existing SKU ownership cannot be reassigned and an FBA-only edit is previewed/audited without changing product identity', enabled, () => {
  const second = { ...mapping, size: 'M', sku: 'OG-BLCK-M', shopifyVariantId: 'gid://shopify/ProductVariant/102', fbaSkus: [] }
  const edit = { ...mapping, fbaSkus: ['NEW-FBA-S'] }
  sql(`begin; ${fixture}
    do $assert$
    declare preview jsonb; result jsonb;
    begin
      preview := apply_online_sku_mappings(${json([mapping, second])},'Trusted admin');
      perform apply_online_sku_mappings(${json([mapping, second])},'Trusted admin',true,preview->>'revision');
      result := apply_online_sku_mappings(${json([{ ...mapping, productId: 'sku:other' }])},'Trusted admin');
      if result->'conflicts'='[]'::jsonb then raise exception 'Ownership reassignment accepted'; end if;
      preview := apply_online_sku_mappings(${json([edit])},'Trusted admin');
      perform apply_online_sku_mappings(${json([edit])},'Trusted admin',true,preview->>'revision');
      if (select count(*) from online_sku_variants)<>2 or (select count(*) from online_sku_channels)<>1
        or (select channel_sku from online_sku_channels)<>'NEW-FBA-S'
        or (select count(*) from online_sku_audit)<>2 then raise exception 'FBA edit broke mapping'; end if;
    end;
    $assert$;
    rollback;`)
})
