begin;
set local lock_timeout = '5s';

alter table public.offline_stock_groups add column if not exists item_type text not null default 'Fabric'
  check (item_type in ('Fabric','Saree','Blouse Piece','Kurta Set','Lehenga','Dupatta','Suit Set','Accessories','Other'));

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
  select * into parent from public.offline_stock_groups where id::text=new.data->>'stockGroupId' for update;
  if not found or parent.store_id<>new.store_id then raise exception 'Product group does not belong to this store'; end if;
  if coalesce(new.data->>'itemType','Fabric')<>parent.item_type then raise exception 'Variation category must match its product group'; end if;
  if length(trim(coalesce(new.data->>'colourName',''))) not between 1 and 60 then raise exception 'Enter a variation name (1 to 60 characters)'; end if;
  override_price := nullif(new.data->>'colourPriceOverride','')::numeric;
  if override_price is not null and (override_price<=0 or override_price::text in ('NaN','Infinity','-Infinity')) then raise exception 'Variation price must be greater than zero'; end if;
  new.data := new.data || jsonb_build_object('name',parent.name || ' - ' || trim(new.data->>'colourName'),
    'colourName',trim(new.data->>'colourName'),'stockGroupName',parent.name,
    'sellingPrice',coalesce(override_price,parent.selling_price),'stockGroupVersion',parent.version);
  return new;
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
  if p_item_type is null or p_item_type not in ('Fabric','Saree','Blouse Piece','Kurta Set','Lehenga','Dupatta','Suit Set','Accessories','Other') then raise exception 'Choose a supported product category'; end if;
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

create or replace function public.remove_offline_variation_stock(
  p_id uuid,p_product_id text,p_location text,p_size text,p_expected numeric,p_quantity numeric,p_actor text,p_role text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved public.inventory_operations%rowtype;
  branch public.fc_fabrics%rowtype;
  unit public.inventory_units%rowtype;
  identities text[];
  identity text;
  breakdown jsonb;
  physical numeric;
  tracked numeric;
  remaining numeric;
  amount numeric;
  result jsonb;
  request_data jsonb := jsonb_build_object('action','remove_variation_stock','productId',p_product_id,
    'location',p_location,'size',p_size,'expected',p_expected,'quantity',p_quantity,'actor',p_actor,'role',p_role);
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if nullif(trim(p_actor),'') is null then raise exception 'Actor required'; end if;
  if p_location is null or p_location not in ('fc','br') then raise exception 'Choose FC or BR'; end if;
  if nullif(trim(p_size),'') is null or p_quantity is null or p_quantity<=0 or p_quantity<>trunc(p_quantity)
    or p_expected is null or p_expected<0 or p_expected<>trunc(p_expected)
    or p_quantity::text in ('NaN','Infinity','-Infinity') or p_expected::text in ('NaN','Infinity','-Infinity')
    then raise exception 'Choose a size and positive whole-piece quantity'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inventory-operation:' || p_id,0));
  select * into saved from public.inventory_operations where id=p_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Operation ID belongs to a different request'; end if;
    return saved.result;
  end if;
  select * into branch from public.fc_fabrics where id::text=p_product_id and store_id=p_location;
  if not found then raise exception 'Variation not found in this store'; end if;
  identities := array[p_product_id,coalesce(branch.data->>'sourceFabricId',p_product_id)];
  for identity in select distinct unnest(identities) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('barcode-product:' || identity,0));
  end loop;
  select * into branch from public.fc_fabrics where id::text=p_product_id and store_id=p_location for update;
  if not found or coalesce(branch.data->>'sourceFabricId',p_product_id)<>identities[2] then raise exception 'Variation changed; refresh before editing'; end if;
  if nullif(branch.data->>'stockGroupId','') is null or coalesce(branch.data->>'itemType','Fabric')='Fabric'
    or coalesce((branch.data->>'stockMeters')::numeric,0)<>0 then raise exception 'Choose a grouped piece/set variation'; end if;
  breakdown := coalesce(branch.data->'stockBreakdown',branch.data->'sizeBreakdown','{}'::jsonb);
  if breakdown='{}'::jsonb then breakdown:=jsonb_build_object('quantity',coalesce((branch.data->>'quantity')::numeric,0)); end if;
  if not breakdown ? p_size then raise exception 'Choose a recorded variation size'; end if;
  physical := (breakdown->>p_size)::numeric;
  if physical<>p_expected then raise exception 'Stock changed; refresh before removing'; end if;
  if p_quantity>physical then raise exception 'Cannot remove more pieces than this size has in stock'; end if;
  perform 1 from public.inventory_units where product_id=any(identities) and location_type=p_location
    and coalesce(size,'quantity')=p_size order by id for update;
  if exists(select 1 from public.inventory_units where product_id=any(identities) and location_type=p_location
      and coalesce(size,'quantity')=p_size and current_quantity>0 and status not in ('sold','lost','finished')
      and (unit_type in ('fabric_roll','fabric_cut') or status not in ('available','back_room','on_rack')
        or coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false))) then
    raise exception 'This size has held, transit, inspection or mismatched labels; reconcile before removing';
  end if;
  select coalesce(sum(current_quantity),0) into tracked from public.inventory_units where product_id=any(identities)
    and location_type=p_location and coalesce(size,'quantity')=p_size and current_quantity>0 and status in ('available','back_room','on_rack');
  if tracked>physical then raise exception 'Barcode quantities exceed size stock; reconcile before removing'; end if;
  remaining := p_quantity;
  for unit in select * from public.inventory_units where product_id=any(identities) and location_type=p_location
    and coalesce(size,'quantity')=p_size and current_quantity>0 and status in ('available','back_room','on_rack') order by created_at,id loop
    exit when remaining<=0;
    amount := least(remaining,unit.current_quantity);
    perform public.record_inventory_event(unit.barcode,case when amount=unit.current_quantity then 'lost' else 'quantity_adjustment' end,
      null,null,null,-amount,'inventory_operation',p_id::text,p_actor,'Variation stock correction',jsonb_build_object('aggregateSynced',true));
    remaining := remaining-amount;
  end loop;
  breakdown := jsonb_set(breakdown,array[p_size],to_jsonb(physical-p_quantity),true);
  result := jsonb_build_object('stockBreakdown',breakdown,'sizeBreakdown',breakdown,
    'quantity',(select sum(value::numeric) from jsonb_each_text(breakdown)));
  update public.fc_fabrics set data=data || result where id=branch.id;
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.remove_offline_variation_stock(uuid,text,text,text,numeric,numeric,text,text) from public,anon,authenticated;
grant execute on function public.remove_offline_variation_stock(uuid,text,text,text,numeric,numeric,text,text) to service_role;
commit;
