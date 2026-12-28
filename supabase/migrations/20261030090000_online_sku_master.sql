begin;
set local lock_timeout = '5s';

-- This separate identity layer never rewrites fabrics, offline stock or labels.
create table public.online_sku_variants (
  sku text primary key check (sku = trim(sku) and length(sku) between 1 and 200),
  sku_key text generated always as (upper(trim(sku))) stored unique,
  product_id text not null,
  size text not null check (size in ('XXS','XS','S','M','L','XL','XXL','XXXL','FREE')),
  shopify_variant_id text not null unique,
  shopify_product_id text not null,
  product_title text not null,
  variant_title text not null,
  updated_at timestamptz not null default now(),
  updated_by text not null,
  unique(product_id,size)
);
create table public.online_sku_channels (
  channel text not null check (channel = 'fba'),
  channel_sku text not null check (channel_sku = trim(channel_sku) and length(channel_sku) between 1 and 200),
  channel_sku_key text generated always as (upper(trim(channel_sku))) stored,
  canonical_sku text not null references public.online_sku_variants(sku),
  updated_at timestamptz not null default now(),
  updated_by text not null,
  primary key(channel,channel_sku_key)
);
create table public.online_sku_audit (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  actor text not null,
  mappings jsonb not null
);
alter table public.online_sku_variants enable row level security;
alter table public.online_sku_channels enable row level security;
alter table public.online_sku_audit enable row level security;
revoke all on public.online_sku_variants,public.online_sku_channels,public.online_sku_audit from public,anon,authenticated,service_role;
grant select on public.online_sku_variants,public.online_sku_channels,public.online_sku_audit to service_role;
create policy online_sku_variants_service_read on public.online_sku_variants for select to service_role using(true);
create policy online_sku_channels_service_read on public.online_sku_channels for select to service_role using(true);
create policy online_sku_audit_service_read on public.online_sku_audit for select to service_role using(true);

create or replace function public.apply_online_sku_mappings(
  p_mappings jsonb, p_actor text, p_apply boolean default false, p_expected_revision text default null
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  entry jsonb;
  fba text;
  current_variant public.online_sku_variants%rowtype;
  revision text;
  conflicts jsonb := '[]'::jsonb;
begin
  if jsonb_typeof(p_mappings) is distinct from 'array' then raise exception 'Mappings must be an array'; end if;
  if jsonb_array_length(p_mappings) not between 1 and 500 or nullif(trim(p_actor),'') is null then
    raise exception 'Provide an actor and 1 to 500 mappings';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('online-sku-master',0));
  select md5(p_mappings::text || coalesce((select jsonb_agg(to_jsonb(v) order by v.sku)::text from online_sku_variants v),'[]')
    || coalesce((select jsonb_agg(to_jsonb(c) order by c.channel,c.channel_sku_key)::text from online_sku_channels c),'[]'))
    into revision;
  for entry in select value from jsonb_array_elements(p_mappings) loop
    if nullif(trim(entry->>'productId'),'') is null
      or nullif(trim(entry->>'sku'),'') is null or length(entry->>'sku') > 200
      or entry->>'sku' <> trim(entry->>'sku')
      or (entry->>'sku') ~ '[[:cntrl:]]'
      or coalesce(entry->>'size','') not in ('XXS','XS','S','M','L','XL','XXL','XXXL','FREE')
      or coalesce(entry->>'shopifyVariantId','') !~ '^gid://shopify/ProductVariant/[0-9]+$'
      or coalesce(entry->>'shopifyProductId','') !~ '^gid://shopify/Product/[0-9]+$'
      or nullif(trim(entry->>'productTitle'),'') is null
      or entry->>'variantTitle' is null
      or jsonb_typeof(entry->'fbaSkus') is distinct from 'array'
    then raise exception 'Invalid SKU mapping'; end if;
    perform 1 from fabrics where id::text = entry->>'productId' and lower(coalesce(type,'')) <> 'fabric' for share;
    if not found then
      conflicts := conflicts || jsonb_build_array('Online product is missing or is raw fabric: ' || (entry->>'productId'));
    end if;
    if exists(select 1 from jsonb_array_elements(p_mappings) other
      where other <> entry and (
        upper(other->>'sku') = upper(entry->>'sku')
        or other->>'shopifyVariantId' = entry->>'shopifyVariantId'
        or (other->>'productId'=entry->>'productId' and other->>'size'=entry->>'size')
        or (other->>'productId'=entry->>'productId' and other->>'shopifyProductId'<>entry->>'shopifyProductId')
        or (other->>'shopifyProductId'=entry->>'shopifyProductId' and other->>'productId'<>entry->>'productId')
      )) or (select count(*) from jsonb_array_elements(p_mappings) other where other = entry) > 1
    then conflicts := conflicts || jsonb_build_array('Duplicate or inconsistent product/size/SKU mapping: ' || (entry->>'sku')); end if;
    select * into current_variant from online_sku_variants where sku_key=upper(entry->>'sku');
    if found and (current_variant.sku<>entry->>'sku' or current_variant.product_id<>entry->>'productId'
      or current_variant.size<>entry->>'size' or current_variant.shopify_variant_id<>entry->>'shopifyVariantId'
      or current_variant.shopify_product_id<>entry->>'shopifyProductId') then
      conflicts := conflicts || jsonb_build_array('SKU already mapped differently: ' || (entry->>'sku'));
    end if;
    if exists(select 1 from online_sku_variants v where
      (v.shopify_variant_id=entry->>'shopifyVariantId' and v.sku<>entry->>'sku')
      or (v.product_id=entry->>'productId' and v.size=entry->>'size' and v.sku<>entry->>'sku')
      or (v.product_id=entry->>'productId' and v.shopify_product_id<>entry->>'shopifyProductId')
      or (v.shopify_product_id=entry->>'shopifyProductId' and v.product_id<>entry->>'productId'))
    then conflicts := conflicts || jsonb_build_array('Product or Shopify variant already mapped differently: ' || (entry->>'sku')); end if;
    if exists(select 1 from online_sku_channels c where c.channel_sku_key=upper(entry->>'sku') and c.canonical_sku<>entry->>'sku') then
      conflicts := conflicts || jsonb_build_array('Standard SKU is already an FBA alias for another variant: ' || (entry->>'sku'));
    end if;
    if jsonb_array_length(entry->'fbaSkus') > 20 then raise exception 'At most 20 FBA SKUs per variant'; end if;
    if exists(select 1 from jsonb_array_elements(entry->'fbaSkus') item where jsonb_typeof(item)<>'string') then raise exception 'FBA SKUs must be strings'; end if;
    for fba in select jsonb_array_elements_text(entry->'fbaSkus') loop
      if nullif(trim(fba),'') is null or length(fba)>200 or fba<>trim(fba) or fba ~ '[[:cntrl:]]' then raise exception 'Invalid FBA SKU'; end if;
      if exists(select 1 from online_sku_channels c where c.channel='fba' and c.channel_sku_key=upper(fba) and c.canonical_sku<>entry->>'sku')
        or exists(select 1 from online_sku_variants v where v.sku_key=upper(fba) and v.sku<>entry->>'sku')
        or exists(select 1 from jsonb_array_elements(p_mappings) other where other->>'sku'<>entry->>'sku'
          and (upper(other->>'sku')=upper(fba) or exists(select 1 from jsonb_array_elements_text(other->'fbaSkus') s where upper(s)=upper(fba))))
      then conflicts := conflicts || jsonb_build_array('FBA SKU points to multiple variants: ' || fba); end if;
    end loop;
  end loop;
  if jsonb_array_length(conflicts)>0 then
    return jsonb_build_object('applied',false,'conflicts',conflicts,'revision',revision);
  end if;
  if not p_apply then return jsonb_build_object('applied',false,'conflicts',conflicts,'revision',revision,'count',jsonb_array_length(p_mappings)); end if;
  if p_expected_revision is distinct from revision then raise exception 'Mappings changed since preview. Preview again before applying.'; end if;
  for entry in select value from jsonb_array_elements(p_mappings) loop
    insert into online_sku_variants(sku,product_id,size,shopify_variant_id,shopify_product_id,product_title,variant_title,updated_by)
      values(entry->>'sku',entry->>'productId',entry->>'size',entry->>'shopifyVariantId',entry->>'shopifyProductId',entry->>'productTitle',entry->>'variantTitle',p_actor)
      on conflict(sku) do update set product_title=excluded.product_title,variant_title=excluded.variant_title,updated_by=excluded.updated_by,updated_at=now();
    delete from online_sku_channels where canonical_sku=entry->>'sku' and channel='fba';
    for fba in select jsonb_array_elements_text(entry->'fbaSkus') loop
      insert into online_sku_channels(channel,channel_sku,canonical_sku,updated_by)
        values('fba',fba,entry->>'sku',p_actor) on conflict(channel,channel_sku_key) do nothing;
    end loop;
  end loop;
  insert into online_sku_audit(actor,mappings) values(p_actor,p_mappings);
  return jsonb_build_object('applied',true,'conflicts',conflicts,'count',jsonb_array_length(p_mappings));
end;
$$;
revoke all on function public.apply_online_sku_mappings(jsonb,text,boolean,text) from public,anon,authenticated;
grant execute on function public.apply_online_sku_mappings(jsonb,text,boolean,text) to service_role;

create or replace function public.stamp_online_variant_sku()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  canonical text;
begin
  if new.location_type <> 'online' or new.unit_type='fabric_roll' then return new; end if;
  select sku into canonical from online_sku_variants where product_id=new.product_id::text and size=upper(trim(new.size));
  if found then
    new.sku := canonical;
  elsif exists(select 1 from online_sku_variants where product_id=new.product_id::text) then
    raise exception 'Map this online product size in SKU Master before creating or changing its label SKU';
  end if;
  return new;
end;
$$;
revoke all on function public.stamp_online_variant_sku() from public,anon,authenticated,service_role;
create trigger stamp_online_variant_sku before insert or update of sku on public.inventory_units
  for each row execute function public.stamp_online_variant_sku();
notify pgrst,'reload schema';
commit;
