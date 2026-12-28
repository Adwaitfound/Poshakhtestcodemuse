begin;
set local lock_timeout = '5s';

create table if not exists public.offline_stock_groups (
  id uuid primary key,
  store_id text not null check (store_id in ('fc','br')),
  name text not null check (length(trim(name)) between 1 and 120),
  selling_price numeric(12,2) not null check (selling_price>0),
  notes text not null default '',
  image_url text not null default '',
  version integer not null default 1,
  updated_at timestamptz not null default now(),
  updated_by text not null
);
create unique index if not exists offline_stock_groups_store_name
  on public.offline_stock_groups(store_id,lower(trim(name)));
alter table public.offline_stock_groups enable row level security;
revoke all on public.offline_stock_groups from public,anon,authenticated;
grant all on public.offline_stock_groups to service_role;

create table if not exists public.offline_stock_group_history (
  id uuid primary key default gen_random_uuid(),
  group_id uuid not null references public.offline_stock_groups(id),
  snapshot jsonb not null,
  performed_by text not null,
  created_at timestamptz not null default now()
);
alter table public.offline_stock_group_history enable row level security;
revoke all on public.offline_stock_group_history from public,anon,authenticated;
grant all on public.offline_stock_group_history to service_role;
create index if not exists fc_fabrics_colour_group on public.fc_fabrics((data->>'stockGroupId'))
  where data->>'stockGroupId' is not null;

create or replace function public.normalize_offline_colour()
returns trigger language plpgsql security definer set search_path=public as $$
declare
  parent public.offline_stock_groups%rowtype;
  override_price numeric;
begin
  if nullif(new.data->>'stockGroupId','') is null then return new; end if;
  if tg_op='UPDATE' and
    (new.data->'stockGroupId',new.data->'stockGroupVersion',new.data->'colourName',new.data->'colourPriceOverride',
      new.data->'name',new.data->'sellingPrice',new.data->'stockGroupName',new.store_id,new.data->'itemType')
    is not distinct from
    (old.data->'stockGroupId',old.data->'stockGroupVersion',old.data->'colourName',old.data->'colourPriceOverride',
      old.data->'name',old.data->'sellingPrice',old.data->'stockGroupName',old.store_id,old.data->'itemType')
    then return new; end if;
  select * into parent from public.offline_stock_groups
    where id::text=new.data->>'stockGroupId' for update;
  if not found or parent.store_id<>new.store_id then raise exception 'Colour group does not belong to this store'; end if;
  if coalesce(new.data->>'itemType','Fabric')<>'Fabric' then raise exception 'Colour groups currently support fabric only'; end if;
  if length(trim(coalesce(new.data->>'colourName',''))) not between 1 and 60 then raise exception 'Enter a colour name (1 to 60 characters)'; end if;
  override_price := nullif(new.data->>'colourPriceOverride','')::numeric;
  if override_price is not null and (override_price<=0 or override_price::text in ('NaN','Infinity','-Infinity')) then raise exception 'Colour price must be greater than zero'; end if;
  new.data := new.data || jsonb_build_object('name',parent.name || ' - ' || trim(new.data->>'colourName'),
    'colourName',trim(new.data->>'colourName'),'stockGroupName',parent.name,
    'sellingPrice',coalesce(override_price,parent.selling_price),'stockGroupVersion',parent.version);
  return new;
end;
$$;
drop trigger if exists normalize_offline_colour on public.fc_fabrics;
create trigger normalize_offline_colour before insert or update on public.fc_fabrics
  for each row execute function public.normalize_offline_colour();

create or replace function public.check_offline_colour()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if exists (
    select 1 from public.fc_fabrics where data->>'stockGroupId'=new.data->>'stockGroupId'
    group by lower(trim(data->>'colourName')) having count(*)>1
  ) then raise exception 'Each colour must have a unique name within the product'; end if;
  return null;
end;
$$;
drop trigger if exists check_offline_colour on public.fc_fabrics;
create constraint trigger check_offline_colour after insert or update on public.fc_fabrics
  deferrable initially deferred for each row execute function public.check_offline_colour();

create or replace function public.save_offline_stock_group(
  p_id uuid,p_store text,p_name text,p_price numeric,p_notes text,p_image text,
  p_members jsonb,p_expected_version integer,p_actor text,p_role text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  parent public.offline_stock_groups%rowtype;
  member jsonb;
  item public.fc_fabrics%rowtype;
  member_id uuid;
  affected_ids uuid[];
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if nullif(trim(p_actor),'') is null then raise exception 'Actor required'; end if;
  if p_store is null or p_store not in ('fc','br') then raise exception 'Choose FC or BR'; end if;
  if p_name is null or length(trim(p_name)) not between 1 and 120 then raise exception 'Enter a product name (1 to 120 characters)'; end if;
  if p_price is null or p_price<=0 or p_price::text in ('NaN','Infinity','-Infinity') then raise exception 'Enter a positive default selling price per metre'; end if;
  if jsonb_typeof(p_members) is distinct from 'array' then raise exception 'Provide a colour list'; end if;
  if jsonb_array_length(p_members) not between 1 and 100 then raise exception 'Provide 1 to 100 colours'; end if;
  if exists(select 1 from jsonb_array_elements(p_members) m where nullif(m->>'id','') is null
      or length(trim(coalesce(m->>'colourName',''))) not between 1 and 60)
    or (select count(distinct m->>'id') from jsonb_array_elements(p_members) m)<>jsonb_array_length(p_members)
    or (select count(distinct lower(trim(m->>'colourName'))) from jsonb_array_elements(p_members) m)<>jsonb_array_length(p_members)
    then raise exception 'Each colour needs a unique item and colour name'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-colour-group:' || p_id,0));
  select * into parent from public.offline_stock_groups where id=p_id for update;
  if found then
    if parent.store_id<>p_store then raise exception 'Colour group does not belong to this store'; end if;
    if p_expected_version is distinct from parent.version then raise exception 'Colour group changed; refresh before saving'; end if;
    update public.offline_stock_groups set name=trim(p_name),selling_price=p_price,
      notes=coalesce(p_notes,''),image_url=coalesce(p_image,''),version=version+1,updated_at=now(),updated_by=p_actor where id=p_id returning * into parent;
  else
    if p_expected_version is not null then raise exception 'Colour group not found'; end if;
    insert into public.offline_stock_groups(id,store_id,name,selling_price,notes,image_url,updated_by)
      values(p_id,p_store,trim(p_name),p_price,coalesce(p_notes,''),coalesce(p_image,''),p_actor) returning * into parent;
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
      if coalesce((member->>'isNew')::boolean,false) then raise exception 'New colour ID already exists; refresh and try again'; end if;
      if item.store_id<>p_store then raise exception 'Colour stock does not belong to this store'; end if;
      if coalesce(item.data->>'itemType','Fabric')<>'Fabric' then raise exception 'Select fabric items only'; end if;
      if nullif(item.data->>'stockGroupId','') is not null and item.data->>'stockGroupId'<>p_id::text then raise exception 'Item already belongs to another colour group'; end if;
    else
      if not coalesce((member->>'isNew')::boolean,false) then raise exception 'Selected stock item not found'; end if;
      insert into public.fc_fabrics(id,store_id,data) values(member_id,p_store,
        jsonb_build_object('name',trim(p_name) || ' - ' || trim(member->>'colourName'),
          'itemType','Fabric','stockMeters',0,'sellingPrice',p_price,'createdAt',now())) returning * into item;
    end if;
    update public.fc_fabrics set data=data || jsonb_build_object(
      'ungroupedName',coalesce(data->>'ungroupedName',data->>'name'),
      'stockGroupId',p_id,'stockGroupVersion',parent.version,'colourName',trim(member->>'colourName'),
      'colourPriceOverride',nullif(member->>'sellingPriceOverride','')::numeric) where id=member_id;
  end loop;
  update public.fc_fabrics set data=(data-'stockGroupId'-'stockGroupName'-'stockGroupVersion'-'colourName'-'colourPriceOverride'-'ungroupedName')
    || jsonb_build_object('name',coalesce(data->>'ungroupedName',data->>'name'))
    where data->>'stockGroupId'=p_id::text and id::text not in(select m->>'id' from jsonb_array_elements(p_members) m);
  -- Keep active label names current; order/bill snapshots are never rewritten.
  update public.inventory_units u set item_name=f.data->>'name'
    from public.fc_fabrics f where u.product_id=f.id::text
      and f.id=any(affected_ids)
      and u.status not in ('sold','lost','finished') and u.item_name is distinct from f.data->>'name';
  insert into public.offline_stock_group_history(group_id,snapshot,performed_by)
    values(p_id,jsonb_build_object('group',to_jsonb(parent),'members',p_members),p_actor);
  return to_jsonb(parent);
end;
$$;
revoke all on function public.normalize_offline_colour(),public.check_offline_colour() from public,anon,authenticated;
revoke all on function public.save_offline_stock_group(uuid,text,text,numeric,text,text,jsonb,integer,text,text) from public,anon,authenticated;
grant execute on function public.save_offline_stock_group(uuid,text,text,numeric,text,text,jsonb,integer,text,text) to service_role;
commit;
