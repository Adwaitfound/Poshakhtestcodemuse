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
  removable numeric;
  remaining numeric;
  amount numeric;
  result jsonb := '[]';
begin
  if p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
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
  if not fabric and (nullif(trim(p_size),'') is null or (lower(product.type) in ('outfit','shirt') and p_size='quantity')) then raise exception 'Choose a size'; end if;
  if not fabric and (p_quantity<>trunc(p_quantity) or abs(p_quantity)>500) then raise exception 'Enter 1 to 500 whole pieces'; end if;
  if p_quantity>0 then
    result := public.universal_stock_receipt(gen_random_uuid(),p_product_id,'online',case when fabric then null else p_size end,p_quantity,'Manual inventory add',p_actor,p_role);
  else
    physical := case when fabric then coalesce(product."currentLength",0) else coalesce((product."stockBreakdown"->>p_size)::numeric,0) end;
    remaining := -p_quantity;
    if remaining>physical then raise exception 'Cannot remove more than physical stock'; end if;
    perform 1 from public.inventory_units where product_id=p_product_id order by id for update;
    select coalesce(sum(current_quantity),0), coalesce(sum(case when status in ('available','back_room','on_rack') and coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false)=false then current_quantity else 0 end),0)
      into tracked,removable from public.inventory_units
      where product_id=p_product_id and current_quantity>0 and status not in ('sold','lost','finished')
        and coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false)=false
        and ((fabric and location_type='online' and unit_type in ('fabric_roll','fabric_cut'))
          or (not fabric and location_type in ('online','fc','br') and coalesce(size,'quantity')=p_size and unit_type not in ('fabric_roll','fabric_cut')));
    if tracked>physical then raise exception 'Barcode count exceeds physical stock; reconcile before removing stock'; end if;
    if remaining>removable+physical-tracked then raise exception 'Stock is reserved, in transit, or awaiting inspection'; end if;
    perform public.inventory_adjust_balance(p_product_id,'online',null,case when fabric then null else p_size end,p_quantity,fabric);
    for unit in select * from public.inventory_units
      where product_id=p_product_id and current_quantity>0 and status in ('available','back_room','on_rack')
        and coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false)=false
        and ((fabric and location_type='online' and unit_type in ('fabric_roll','fabric_cut'))
          or (not fabric and location_type in ('online','fc','br') and coalesce(size,'quantity')=p_size and unit_type not in ('fabric_roll','fabric_cut')))
      order by created_at,id
    loop
      exit when remaining<=0;
      amount := least(remaining,unit.current_quantity);
      result := result || jsonb_build_array(to_jsonb(public.record_inventory_event(unit.barcode,
        case when amount=unit.current_quantity then 'lost' else 'quantity_adjustment' end,
        null,null,null,-amount,'inventory_operation',p_id::text,p_actor,'Manual inventory removal',jsonb_build_object('aggregateSynced',true))));
      remaining := remaining-amount;
    end loop;
  end if;
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.manual_inventory_adjustment(uuid,text,text,numeric,text,text) from public,anon,authenticated;
grant execute on function public.manual_inventory_adjustment(uuid,text,text,numeric,text,text) to service_role;