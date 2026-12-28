create or replace function public.set_branch_fabric_metres(p_id uuid, p_product_id text, p_location text, p_expected numeric, p_metres numeric, p_actor text, p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  saved public.inventory_operations%rowtype;
  branch public.fc_fabrics%rowtype;
  unit public.inventory_units%rowtype;
  identities text[];
  identity text;
  physical numeric;
  tracked numeric;
  remaining numeric;
  amount numeric;
  result jsonb;
  request_data jsonb := jsonb_build_object('action','set_fabric_stock','productId',p_product_id,'location',p_location,'expected',p_expected,'metres',p_metres,'actor',p_actor,'role',p_role);
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Administrator access required'; end if;
  if p_location is null or p_location not in ('fc','br') then raise exception 'Choose FC or BR'; end if;
  if p_expected is null or p_expected<0 or p_expected::text in ('NaN','Infinity','-Infinity') or p_metres is null or p_metres<0 or p_metres::text in ('NaN','Infinity','-Infinity') or p_metres<>round(p_metres,3) then raise exception 'Enter valid metres, zero or more, with up to 3 decimal places'; end if;
  perform pg_advisory_xact_lock(hashtextextended('inventory-operation:' || p_id,0));
  select * into saved from public.inventory_operations where id=p_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Operation ID belongs to a different request'; end if;
    return saved.result;
  end if;
  select * into branch from public.fc_fabrics where id::text=p_product_id and store_id=p_location;
  if not found then raise exception 'Branch fabric not found'; end if;
  identities := array[p_product_id,coalesce(branch.data->>'sourceFabricId',p_product_id)];
  for identity in select distinct unnest(identities) order by 1 loop
    perform pg_advisory_xact_lock(hashtextextended('barcode-product:' || identity,0));
  end loop;
  select * into branch from public.fc_fabrics where id::text=p_product_id and store_id=p_location for update;
  if not found or coalesce(branch.data->>'sourceFabricId',p_product_id)<>identities[2] then raise exception 'Fabric changed; refresh before editing'; end if;
  if coalesce(branch.data->>'itemType','Fabric')<>'Fabric' or coalesce((branch.data->>'quantity')::numeric,0)<>0 then raise exception 'Item is not metre-only fabric; reconcile its stock type first'; end if;
  physical := coalesce((branch.data->>'stockMeters')::numeric,0);
  if physical<>p_expected then raise exception 'Stock changed since editing started; refresh and try again'; end if;
  perform 1 from public.inventory_units where product_id=any(identities) and location_type=p_location order by id for update;
  if exists(select 1 from public.inventory_units where product_id=any(identities) and location_type=p_location and current_quantity>0 and status not in ('sold','lost','finished') and (unit_type not in ('fabric_roll','fabric_cut') or status not in ('available','back_room','on_rack') or coalesce((metadata->>'stockExcludedUntilInspection')::boolean,false))) then
    raise exception 'Stock has held, transit, inspection or mismatched labels; reconcile before editing';
  end if;
  select coalesce(sum(current_quantity),0) into tracked from public.inventory_units where product_id=any(identities) and location_type=p_location and current_quantity>0 and status in ('available','back_room','on_rack');
  if tracked>physical then raise exception 'Barcode metres exceed physical stock; reconcile before editing'; end if;
  if p_metres>physical then
    perform public.universal_stock_receipt(gen_random_uuid(),p_product_id,p_location,null,p_metres-physical,'Fabric metre correction',p_actor,p_role);
  elsif p_metres<physical then
    remaining := physical-p_metres;
    for unit in select * from public.inventory_units where product_id=any(identities) and location_type=p_location and current_quantity>0 and status in ('available','back_room','on_rack') order by created_at,id loop
      exit when remaining<=0;
      amount := least(remaining,unit.current_quantity);
      perform public.record_inventory_event(unit.barcode,case when amount=unit.current_quantity then 'lost' else 'quantity_adjustment' end,null,null,null,-amount,'inventory_operation',p_id::text,p_actor,'Fabric metre correction',jsonb_build_object('aggregateSynced',true));
      remaining := remaining-amount;
    end loop;
    update public.fc_fabrics set data=data || jsonb_build_object('stockMeters',p_metres) where id=branch.id;
  end if;
  result := jsonb_build_object('productId',p_product_id,'stockMeters',p_metres);
  insert into public.inventory_operations(id,request,result,performed_by) values(p_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.set_branch_fabric_metres(uuid,text,text,numeric,numeric,text,text) from public,anon,authenticated;
grant execute on function public.set_branch_fabric_metres(uuid,text,text,numeric,numeric,text,text) to service_role;