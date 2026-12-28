begin;
set local lock_timeout = '5s';

insert into public.product_types(name) values
  ('Men''s Shirt'), ('Kurta'), ('Top'), ('Dress'), ('Kurti')
on conflict do nothing;

create or replace function public.set_offline_product_category(
  p_id uuid,p_store text,p_category text,p_expected_type text,p_expected_version integer,
  p_actor text,p_role text
) returns jsonb language plpgsql security definer set search_path=public,pg_temp as $$
declare
  item public.fc_fabrics%rowtype;
  parent public.offline_stock_groups%rowtype;
  group_key text;
  canonical text;
  affected text[];
  before_details jsonb;
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if nullif(trim(p_actor),'') is null then raise exception 'Actor required'; end if;
  if p_store is null or p_store not in ('fc','br') then raise exception 'Choose FC or BR'; end if;
  select name into canonical from public.product_types where lower(trim(name))=lower(trim(p_category));
  if not found then raise exception 'Choose a product category from the shared product type list'; end if;
  select nullif(data->>'stockGroupId','') into group_key from public.fc_fabrics where id::text=p_id::text and store_id=p_store;
  if group_key is not null then
    perform pg_advisory_xact_lock(hashtextextended('offline-colour-group:' || group_key,0));
    select * into parent from public.offline_stock_groups where id::text=group_key and store_id=p_store for update;
    if not found or p_expected_version is distinct from parent.version then
      raise exception 'Product group changed; refresh before changing its type';
    end if;
  end if;
  select * into item from public.fc_fabrics where id::text=p_id::text and store_id=p_store for update;
  if not found then raise exception 'Item not found in this store'; end if;
  if nullif(item.data->>'stockGroupId','') is distinct from group_key
    or coalesce(item.data->>'itemType','Fabric') is distinct from p_expected_type then
    raise exception 'Product type or colour group changed; refresh before saving';
  end if;
  if (coalesce(item.data->>'itemType','Fabric')='Fabric') is distinct from (canonical='Fabric') then
    raise exception 'Fabric metres and ready-made pieces cannot be interchanged. Create a separate item for a different stock unit';
  end if;
  if group_key is null then
    affected := array[p_id::text];
  else
    if (parent.item_type='Fabric') is distinct from (canonical='Fabric') then
      raise exception 'Fabric metres and ready-made pieces cannot be interchanged';
    end if;
    perform 1 from public.fc_fabrics where store_id=p_store and data->>'stockGroupId'=group_key order by id for update;
    select array_agg(id::text) into affected from public.fc_fabrics where store_id=p_store and data->>'stockGroupId'=group_key;
  end if;
  select jsonb_object_agg(id::text,data-array['itemType','productCategory','stockGroupVersion']) into before_details
    from public.fc_fabrics where id::text=any(affected);
  if group_key is not null then
    update public.offline_stock_groups set item_type=canonical,version=version+1,updated_at=now(),updated_by=p_actor
      where id=parent.id returning * into parent;
  end if;
  update public.fc_fabrics set data=data || jsonb_build_object('itemType',canonical)
    || case when data ? 'productCategory' then jsonb_build_object('productCategory',canonical) else '{}'::jsonb end
    || case when group_key is not null then jsonb_build_object('stockGroupVersion',parent.version) else '{}'::jsonb end
    where id::text=any(affected);
  if exists(select 1 from public.fc_fabrics where id::text=any(affected)
    and (data-array['itemType','productCategory','stockGroupVersion']) is distinct from before_details->id::text) then
    raise exception 'Stock details need reconciliation before changing the product type. No changes were saved';
  end if;
  if group_key is not null then
    insert into public.offline_stock_group_history(group_id,snapshot,performed_by)
      values(parent.id,jsonb_build_object('group',to_jsonb(parent),'action','change_product_type',
        'previousType',p_expected_type,'members',(select jsonb_agg(jsonb_build_object('id',id,'colourName',data->>'colourName'))
          from public.fc_fabrics where id::text=any(affected))),p_actor);
  end if;
  select * into item from public.fc_fabrics where id::text=p_id::text;
  return jsonb_build_object('item',item.data,'affectedIds',to_jsonb(affected));
end;
$$;
revoke all on function public.set_offline_product_category(uuid,text,text,text,integer,text,text) from public,anon,authenticated;
grant execute on function public.set_offline_product_category(uuid,text,text,text,integer,text,text) to service_role;

notify pgrst, 'reload schema';
commit;
