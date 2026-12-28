begin;
set local lock_timeout = '5s';

create or replace function public.manual_inventory_adjustment(p_id uuid, p_product_id text, p_size text, p_quantity numeric, p_actor text, p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved public.inventory_operations%rowtype;
  product public.fabrics%rowtype;
  unit public.inventory_units%rowtype;
  request_data jsonb := jsonb_build_object('action','manual_adjust','productId',p_product_id,'size',p_size,'quantity',p_quantity,'actor',p_actor,'role',p_role);
  fabric boolean;
  physical numeric;
  tracked numeric;
  remaining numeric;
  amount numeric;
  result jsonb := '[]';
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if p_quantity is null or p_quantity=0 or p_quantity::text in ('NaN','Infinity','-Infinity') then raise exception 'Enter a valid stock quantity'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inventory-operation:' || p_id,0));
  select * into saved from public.inventory_operations where id=p_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Operation ID belongs to a different request'; end if;
    return public.inventory_current_operation_units(saved.result);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('barcode-product:' || p_product_id,0));
  select * into product from public.fabrics where id::text=p_product_id for update;
  if not found then raise exception 'Inventory item not found'; end if;
  fabric := lower(product.type)='fabric';
  if fabric and p_quantity<>round(p_quantity,3) then raise exception 'Enter metres with up to 3 decimal places'; end if;
  if not fabric and (nullif(trim(p_size),'') is null or (lower(product.type) in ('outfit','shirt') and p_size='quantity')) then raise exception 'Choose a size'; end if;
  if not fabric and (p_quantity<>trunc(p_quantity) or abs(p_quantity)>500) then raise exception 'Enter 1 to 500 whole pieces'; end if;

  -- Online readymade quantity correction also supports measured fabric.
  physical := case when fabric then coalesce(product."currentLength",0) else coalesce((product."stockBreakdown"->>p_size)::numeric,0) end;
  if physical+p_quantity<0 then raise exception 'Cannot remove more than physical stock'; end if;
  perform 1 from public.inventory_units
    where product_id=p_product_id and location_type='online' order by id for update;
  if fabric then
    update public.fabrics set "currentLength"=physical+p_quantity where id::text=p_product_id;
  else
    update public.fabrics set "stockBreakdown"=jsonb_set(coalesce("stockBreakdown",'{}'),
      array[p_size],to_jsonb((physical+p_quantity)::integer),true) where id::text=p_product_id;
  end if;

  -- Correct available online labels without changing reserved, transit or branch stock.
  if p_quantity<0 then
    select coalesce(sum(current_quantity),0) into tracked from public.inventory_units
      where product_id=p_product_id and location_type='online' and current_quantity>0
        and status in ('available','back_room','on_rack')
        and coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false)=false
        and ((fabric and unit_type in ('fabric_roll','fabric_cut'))
          or (not fabric and coalesce(size,'quantity')=p_size and unit_type not in ('fabric_roll','fabric_cut')));
    remaining := greatest(-p_quantity,tracked-(physical+p_quantity));
    for unit in select * from public.inventory_units
      where product_id=p_product_id and location_type='online' and current_quantity>0
        and status in ('available','back_room','on_rack')
        and coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false)=false
        and ((fabric and unit_type in ('fabric_roll','fabric_cut'))
          or (not fabric and coalesce(size,'quantity')=p_size and unit_type not in ('fabric_roll','fabric_cut')))
      -- Fixed-length fabric pieces can only be retired whole, so trim by-metre labels first.
      order by coalesce(metadata->>'fabricSellingMode','')='fixed',created_at,id
    loop
      exit when remaining<=0;
      continue when unit.metadata->>'fabricSellingMode'='fixed' and remaining<unit.current_quantity;
      amount := least(remaining,unit.current_quantity);
      result := result || jsonb_build_array(to_jsonb(public.record_inventory_event(unit.barcode,
        case when amount=unit.current_quantity then 'lost' else 'quantity_adjustment' end,
        null,null,null,-amount,'inventory_operation',p_id::text,p_actor,
        case when fabric then 'Online fabric length correction' else 'Online readymade quantity correction' end,
        jsonb_build_object('aggregateSynced',true))));
      remaining := remaining-amount;
    end loop;
  end if;
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.manual_inventory_adjustment(uuid,text,text,numeric,text,text) from public,anon,authenticated;
grant execute on function public.manual_inventory_adjustment(uuid,text,text,numeric,text,text) to service_role;
notify pgrst,'reload schema';
commit;
