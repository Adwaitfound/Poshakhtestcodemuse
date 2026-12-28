begin;
set local lock_timeout = '5s';

create table if not exists public.product_types (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(trim(name)) between 1 and 60),
  created_at timestamptz not null default now()
);
create unique index if not exists product_types_name_ci
  on public.product_types(lower(trim(name)));
alter table public.product_types enable row level security;
revoke all on public.product_types from public, anon, authenticated;
grant all on public.product_types to service_role;

insert into public.product_types(name) values
  ('Fabric'), ('Saree'), ('Blouse Piece'), ('Kurta Set'), ('Lehenga'), ('Dupatta'),
  ('Suit Set'), ('Accessories'), ('Shirt'), ('Men''s Kurta'), ('Outfit'), ('Other')
on conflict do nothing;

alter table public.fabrics add column if not exists "productCategory" text;

update public.fabrics
set "productCategory" = case lower(trim(type))
  when 'fabric' then 'Fabric'
  when 'shirt' then 'Shirt'
  when 'saree' then 'Saree'
  when 'jewellery' then 'Accessories'
  when 'outfit' then 'Outfit'
  else null
end
where nullif(trim("productCategory"), '') is null
  and lower(trim(coalesce(type, ''))) in ('fabric', 'shirt', 'saree', 'jewellery', 'outfit');

alter table public.offline_stock_groups
  drop constraint if exists offline_stock_groups_item_type_check;

create or replace function public.validate_product_category()
returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare
  selected_category text;
  canonical_category text;
begin
  if tg_table_name = 'fabrics' then
    if tg_op = 'UPDATE' and new."productCategory" is not distinct from old."productCategory"
      and new.type is not distinct from old.type then
      return new;
    end if;
    selected_category := nullif(trim(new."productCategory"), '');
    if selected_category is null then return new; end if;
  elsif tg_table_name = 'fc_fabrics' then
    if tg_op = 'INSERT' and (nullif(trim(new.data->>'itemType'), '') is null
      or lower(trim(new.data->>'itemType')) in ('other','outfit')) then
      select coalesce(nullif(trim(source."productCategory"), ''),
        case lower(source.type) when 'fabric' then 'Fabric' when 'shirt' then 'Shirt'
          when 'saree' then 'Saree' when 'jewellery' then 'Accessories' when 'outfit' then 'Outfit' end)
        into selected_category from public.fabrics source
        where source.id::text=new.data->>'sourceFabricId';
      if selected_category is not null then
        new.data := jsonb_set(new.data, '{itemType}', to_jsonb(selected_category), true);
      end if;
    end if;
    if tg_op = 'UPDATE' and new.data->'itemType' is not distinct from old.data->'itemType' then
      return new;
    end if;
    selected_category := nullif(trim(new.data->>'itemType'), '');
    if selected_category is null then return new; end if;
  else
    selected_category := nullif(trim(new.item_type), '');
  end if;

  select name into canonical_category
  from public.product_types
  where lower(trim(name)) = lower(trim(selected_category));
  if not found then
    raise exception 'Choose a product category from the shared product type list';
  end if;

  if tg_table_name = 'fabrics' then
    if (lower(coalesce(new.type,''))='fabric') is distinct from (canonical_category='Fabric') then
      raise exception 'Fabric category must use physical fabric stock; piece categories must use piece stock';
    end if;
    new."productCategory" := canonical_category;
  elsif tg_table_name = 'fc_fabrics' then
    new.data := jsonb_set(new.data, '{itemType}', to_jsonb(canonical_category), true);
  else
    new.item_type := canonical_category;
  end if;
  return new;
end;
$$;

drop trigger if exists validate_fabrics_product_category on public.fabrics;
create trigger validate_fabrics_product_category
  before insert or update of "productCategory", type on public.fabrics
  for each row execute function public.validate_product_category();
drop trigger if exists validate_fc_fabrics_product_category on public.fc_fabrics;
create trigger validate_fc_fabrics_product_category
  before insert or update of data on public.fc_fabrics
  for each row execute function public.validate_product_category();
drop trigger if exists validate_offline_stock_group_category on public.offline_stock_groups;
create trigger validate_offline_stock_group_category
  before insert or update of item_type on public.offline_stock_groups
  for each row execute function public.validate_product_category();
revoke all on function public.validate_product_category() from public,anon,authenticated;

-- Category backfill must not recalculate legacy quantities from size breakdowns.
do $$
begin
  if exists(select 1 from pg_trigger where tgrelid='public.fc_fabrics'::regclass
    and tgname='fc_fabrics_sync_piece_quantity' and not tgisinternal) then
    alter table public.fc_fabrics disable trigger fc_fabrics_sync_piece_quantity;
  end if;
end;
$$;

update public.fc_fabrics branch
set data = jsonb_set(branch.data, '{itemType}', to_jsonb(source_category.name), true)
from public.fabrics source
cross join lateral (
  select coalesce(
    (select product_type.name from public.product_types product_type
      where lower(trim(product_type.name)) = lower(trim(source."productCategory"))),
    case lower(trim(coalesce(source.type, '')))
      when 'fabric' then 'Fabric'
      when 'shirt' then 'Shirt'
      when 'saree' then 'Saree'
      when 'jewellery' then 'Accessories'
      when 'outfit' then 'Outfit'
      else null
    end
  ) as name
) source_category
where branch.data->>'sourceFabricId' = source.id::text
  and (nullif(trim(branch.data->>'itemType'), '') is null
    or lower(trim(branch.data->>'itemType')) = 'other')
  and source_category.name is not null;

do $$
begin
  if exists(select 1 from pg_trigger where tgrelid='public.fc_fabrics'::regclass
    and tgname='fc_fabrics_sync_piece_quantity' and not tgisinternal) then
    alter table public.fc_fabrics enable trigger fc_fabrics_sync_piece_quantity;
  end if;
end;
$$;

create or replace function public.save_offline_product_group(
  p_id uuid,p_store text,p_name text,p_price numeric,p_notes text,p_image text,
  p_members jsonb,p_expected_version integer,p_actor text,p_role text,p_item_type text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  parent public.offline_stock_groups%rowtype;
  member jsonb;
  item public.fc_fabrics%rowtype;
  member_id uuid;
  affected_ids uuid[];
  sizes jsonb;
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if nullif(trim(p_actor),'') is null then raise exception 'Actor required'; end if;
  if p_store is null or p_store not in ('fc','br') then raise exception 'Choose FC or BR'; end if;
  if p_item_type is null or nullif(trim(p_item_type),'') is null then raise exception 'Choose a supported product category'; end if;
  select name into p_item_type from public.product_types where lower(trim(name))=lower(trim(p_item_type));
  if not found then raise exception 'Choose a supported product category'; end if;
  if p_name is null or length(trim(p_name)) not between 1 and 120 then raise exception 'Enter a product name (1 to 120 characters)'; end if;
  if p_price is null or p_price<=0 or p_price::text in ('NaN','Infinity','-Infinity') then raise exception 'Enter a positive default selling price'; end if;
  if jsonb_typeof(p_members) is distinct from 'array' then raise exception 'Provide a variation list'; end if;
  if jsonb_array_length(p_members) not between 1 and 100 then raise exception 'Provide 1 to 100 variations'; end if;
  if exists(select 1 from jsonb_array_elements(p_members) m where nullif(m->>'id','') is null
      or length(trim(coalesce(m->>'colourName',''))) not between 1 and 60)
    or (select count(distinct m->>'id') from jsonb_array_elements(p_members) m)<>jsonb_array_length(p_members)
    or (select count(distinct lower(trim(m->>'colourName'))) from jsonb_array_elements(p_members) m)<>jsonb_array_length(p_members)
    then raise exception 'Each variation needs a unique item and name'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-colour-group:' || p_id,0));
  select * into parent from public.offline_stock_groups where id=p_id for update;
  if found then
    if parent.store_id<>p_store then raise exception 'Product group does not belong to this store'; end if;
    if parent.item_type<>p_item_type then raise exception 'Existing group category cannot be changed'; end if;
    if p_expected_version is distinct from parent.version then raise exception 'Product group changed; refresh before saving'; end if;
    update public.offline_stock_groups set name=trim(p_name),selling_price=p_price,
      notes=coalesce(p_notes,''),image_url=coalesce(p_image,''),version=version+1,updated_at=now(),updated_by=p_actor where id=p_id returning * into parent;
  else
    if p_expected_version is not null then raise exception 'Product group not found'; end if;
    insert into public.offline_stock_groups(id,store_id,name,selling_price,notes,image_url,updated_by,item_type)
      values(p_id,p_store,trim(p_name),p_price,coalesce(p_notes,''),coalesce(p_image,''),p_actor,p_item_type) returning * into parent;
  end if;
  perform 1 from public.fc_fabrics where data->>'stockGroupId'=p_id::text
    or id::text in (select m->>'id' from jsonb_array_elements(p_members) m) order by id for update;
  select array_agg(distinct id) into affected_ids from (
    select id from public.fc_fabrics where data->>'stockGroupId'=p_id::text
    union select (m->>'id')::uuid from jsonb_array_elements(p_members) m
  ) affected;
  for member in select value from jsonb_array_elements(p_members) loop
    member_id := (member->>'id')::uuid;
    select * into item from public.fc_fabrics where id=member_id;
    if found then
      if coalesce((member->>'isNew')::boolean,false) then raise exception 'New variation ID already exists; refresh and try again'; end if;
      if item.store_id<>p_store then raise exception 'Variation stock does not belong to this store'; end if;
      if coalesce(item.data->>'itemType','Fabric')<>p_item_type then raise exception 'Select items matching the group category'; end if;
      if nullif(item.data->>'stockGroupId','') is not null and item.data->>'stockGroupId'<>p_id::text then raise exception 'Item already belongs to another product group'; end if;
    else
      if not coalesce((member->>'isNew')::boolean,false) then raise exception 'Selected stock item not found'; end if;
      sizes := coalesce(member->'sizes','[]'::jsonb);
      if jsonb_typeof(sizes) is distinct from 'array' then raise exception 'Provide sizes as a list'; end if;
      if jsonb_array_length(sizes)>20 or exists(select 1 from jsonb_array_elements(sizes) s
          where jsonb_typeof(s)<>'string' or length(trim(s#>>'{}')) not between 1 and 40
            or trim(s#>>'{}') in ('__proto__','constructor','prototype'))
          or (select count(distinct lower(trim(s#>>'{}'))) from jsonb_array_elements(sizes) s)<>jsonb_array_length(sizes)
        then raise exception 'Provide up to 20 unique valid sizes'; end if;
      insert into public.fc_fabrics(id,store_id,data) values(member_id,p_store,
        jsonb_build_object('name',trim(p_name) || ' - ' || trim(member->>'colourName'),
          'itemType',p_item_type,'sellingPrice',p_price,'createdAt',now())
        || case when p_item_type='Fabric' then '{"stockMeters":0}'::jsonb
          else jsonb_build_object('quantity',0,
            'stockBreakdown',coalesce((select jsonb_object_agg(trim(s#>>'{}'),0) from jsonb_array_elements(sizes) s),'{}'::jsonb),
            'sizeBreakdown',coalesce((select jsonb_object_agg(trim(s#>>'{}'),0) from jsonb_array_elements(sizes) s),'{}'::jsonb))
          end) returning * into item;
    end if;
    update public.fc_fabrics set data=data || jsonb_build_object(
      'ungroupedName',coalesce(data->>'ungroupedName',data->>'name'),
      'stockGroupId',p_id,'stockGroupVersion',parent.version,'colourName',trim(member->>'colourName'),
      'colourPriceOverride',nullif(member->>'sellingPriceOverride','')::numeric) where id=member_id;
  end loop;
  update public.fc_fabrics set data=(data-'stockGroupId'-'stockGroupName'-'stockGroupVersion'-'colourName'-'colourPriceOverride'-'ungroupedName')
    || jsonb_build_object('name',coalesce(data->>'ungroupedName',data->>'name'))
    where data->>'stockGroupId'=p_id::text and id::text not in(select m->>'id' from jsonb_array_elements(p_members) m);
  update public.inventory_units u set item_name=f.data->>'name'
    from public.fc_fabrics f where u.product_id=f.id::text and f.id=any(affected_ids)
      and u.status not in ('sold','lost','finished') and u.item_name is distinct from f.data->>'name';
  insert into public.offline_stock_group_history(group_id,snapshot,performed_by)
    values(p_id,jsonb_build_object('group',to_jsonb(parent),'members',p_members),p_actor);
  return to_jsonb(parent);
end;
$$;
revoke all on function public.save_offline_product_group(uuid,text,text,numeric,text,text,jsonb,integer,text,text,text) from public,anon,authenticated;
grant execute on function public.save_offline_product_group(uuid,text,text,numeric,text,text,jsonb,integer,text,text,text) to service_role;

notify pgrst, 'reload schema';
commit;
