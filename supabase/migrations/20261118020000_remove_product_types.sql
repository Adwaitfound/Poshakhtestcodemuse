begin;
set local lock_timeout='5s';

create or replace function public.sync_offline_piece_quantity()
returns trigger language plpgsql set search_path=public as $$
declare breakdown jsonb;
begin
  if tg_op='UPDATE'
    and new.data->'quantity' is not distinct from old.data->'quantity'
    and new.data->'stockBreakdown' is not distinct from old.data->'stockBreakdown'
    and new.data->'sizeBreakdown' is not distinct from old.data->'sizeBreakdown'
    and (lower(coalesce(new.data->>'itemType','other'))='fabric')
      is not distinct from (lower(coalesce(old.data->>'itemType','other'))='fabric')
  then return new; end if;
  if lower(coalesce(new.data->>'itemType','other'))<>'fabric' then
    breakdown := coalesce(new.data->'stockBreakdown',new.data->'sizeBreakdown');
    if jsonb_typeof(breakdown)='object' and breakdown<>'{}'::jsonb then
      if tg_op='UPDATE' and breakdown=jsonb_build_object('quantity',breakdown->'quantity')
        and breakdown=coalesce(old.data->'stockBreakdown',old.data->'sizeBreakdown')
        and new.data->'quantity' is distinct from old.data->'quantity' then
        breakdown := jsonb_build_object('quantity',new.data->'quantity');
        new.data := new.data || jsonb_build_object('stockBreakdown',breakdown,'sizeBreakdown',breakdown);
      end if;
      new.data := new.data || jsonb_build_object('quantity',
        (select coalesce(sum(value::numeric),0) from jsonb_each_text(breakdown)));
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.remove_product_type(p_name text,p_replacement text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public,pg_temp set lock_timeout='5s' as $$
declare
  source public.product_types%rowtype;
  target public.product_types%rowtype;
  online_count integer;
  branch_count integer;
  group_count integer;
  before_online jsonb;
  before_branch jsonb;
  before_units jsonb;
  before_groups jsonb;
  group_ids text[];
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if nullif(trim(p_actor),'') is null then raise exception 'Actor required'; end if;
  lock table public.fabrics,public.fc_fabrics,public.offline_stock_groups,public.product_types in share row exclusive mode;
  select * into source from public.product_types where lower(trim(name))=lower(trim(p_name));
  if not found then raise exception 'Product type no longer exists; refresh the list'; end if;
  if source.name in ('Fabric','Outfit','Other','Saree','Accessories') then
    raise exception 'Core stock types cannot be removed';
  end if;
  if p_replacement is not null then
    select * into target from public.product_types where lower(trim(name))=lower(trim(p_replacement));
    if not found then raise exception 'Choose a replacement from the shared product type list'; end if;
    if target.id=source.id or target.name='Fabric' then raise exception 'Choose a different piece-based replacement'; end if;
  end if;
  select count(*) into online_count from public.fabrics
    where lower(trim(coalesce(nullif(trim("productCategory"),''),case lower(type)
      when 'shirt' then 'Shirt' when 'outfit' then 'Outfit' when 'saree' then 'Saree'
      when 'jewellery' then 'Accessories' when 'fabric' then 'Fabric' end)))=lower(source.name);
  select count(*) into branch_count from public.fc_fabrics
    where lower(trim(data->>'itemType'))=lower(source.name) or lower(trim(data->>'productCategory'))=lower(source.name);
  select count(*) into group_count from public.offline_stock_groups where lower(trim(item_type))=lower(source.name);
  select array_agg(id::text) into group_ids from public.offline_stock_groups where lower(trim(item_type))=lower(source.name);
  if target.id is null and online_count+branch_count+group_count>0 then
    raise exception 'Product type is used by % Online products, % branch products and % colour groups. Choose a replacement to merge it.',online_count,branch_count,group_count;
  end if;
  if exists(select 1 from public.fc_fabrics b join public.offline_stock_groups g on g.id::text=b.data->>'stockGroupId'
    where (lower(trim(g.item_type))=lower(source.name)) is distinct from (lower(trim(b.data->>'itemType'))=lower(source.name))
      and (lower(trim(g.item_type))=lower(source.name) or lower(trim(b.data->>'itemType'))=lower(source.name))) then
    raise exception 'A colour group has inconsistent product types; correct it before merging';
  end if;
  select coalesce(jsonb_object_agg(id::text,to_jsonb(f)-'productCategory'),'{}') into before_online from public.fabrics f;
  select coalesce(jsonb_object_agg(id::text,(to_jsonb(b)-'data') || jsonb_build_object('data',data-array['itemType','productCategory','stockGroupVersion'])),'{}')
    into before_branch from public.fc_fabrics b;
  select coalesce(jsonb_object_agg(id::text,to_jsonb(u)),'{}') into before_units from public.inventory_units u;
  select coalesce(jsonb_object_agg(id::text,to_jsonb(g)-array['item_type','version','updated_at','updated_by']),'{}')
    into before_groups from public.offline_stock_groups g;
  if target.id is not null then
    update public.fabrics set "productCategory"=target.name
      where lower(trim(coalesce(nullif(trim("productCategory"),''),case lower(type) when 'shirt' then 'Shirt' end)))=lower(source.name);
    update public.offline_stock_groups set item_type=target.name,version=version+1,updated_at=now(),updated_by=p_actor
      where id::text=any(group_ids);
    update public.fc_fabrics b set data=data
      || case when lower(trim(data->>'itemType'))=lower(source.name) then jsonb_build_object('itemType',target.name) else '{}'::jsonb end
      || case when lower(trim(data->>'productCategory'))=lower(source.name) then jsonb_build_object('productCategory',target.name) else '{}'::jsonb end
      || coalesce((select jsonb_build_object('stockGroupVersion',g.version) from public.offline_stock_groups g
          where g.id::text=b.data->>'stockGroupId' and g.item_type=target.name),'{}'::jsonb)
      where lower(trim(data->>'itemType'))=lower(source.name) or lower(trim(data->>'productCategory'))=lower(source.name);
    insert into public.offline_stock_group_history(group_id,snapshot,performed_by)
      select g.id,jsonb_build_object('group',to_jsonb(g),'action','merge_product_type','previousType',source.name,'replacement',target.name),p_actor
      from public.offline_stock_groups g
      where g.id::text=any(group_ids);
  end if;
  if before_online is distinct from (select coalesce(jsonb_object_agg(id::text,to_jsonb(f)-'productCategory'),'{}') from public.fabrics f)
    or before_branch is distinct from (select coalesce(jsonb_object_agg(id::text,(to_jsonb(b)-'data') || jsonb_build_object('data',data-array['itemType','productCategory','stockGroupVersion'])),'{}') from public.fc_fabrics b)
    or before_units is distinct from (select coalesce(jsonb_object_agg(id::text,to_jsonb(u)),'{}') from public.inventory_units u)
    or before_groups is distinct from (select coalesce(jsonb_object_agg(id::text,to_jsonb(g)-array['item_type','version','updated_at','updated_by']),'{}') from public.offline_stock_groups g)
  then raise exception 'Inventory changed unexpectedly; product type removal was rolled back'; end if;
  if exists(select 1 from public.fabrics where lower(trim("productCategory"))=lower(source.name))
    or exists(select 1 from public.fc_fabrics where lower(trim(data->>'itemType'))=lower(source.name) or lower(trim(data->>'productCategory'))=lower(source.name))
    or exists(select 1 from public.offline_stock_groups where lower(trim(item_type))=lower(source.name))
  then raise exception 'Some products still use this type; removal was rolled back'; end if;
  delete from public.product_types where id=source.id;
  return jsonb_build_object('removed',source.name,'replacement',target.name,'online',online_count,'branches',branch_count,'groups',group_count);
end;
$$;
revoke all on function public.remove_product_type(text,text,text,text) from public,anon,authenticated;
grant execute on function public.remove_product_type(text,text,text,text) to service_role;
notify pgrst,'reload schema';
commit;
