begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
alter function public.save_offline_order(uuid,text,text,jsonb,text,text,text) rename to save_offline_order_details;
revoke all on function public.save_offline_order_details(uuid,text,text,jsonb,text,text,text) from public,anon,authenticated;

create function public.save_offline_order(p_request_id uuid,p_order_id text,p_action text,p_updates jsonb,p_expected text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  previous jsonb;
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('orderId',p_order_id,'action',p_action,'updates',p_updates,'expected',p_expected,'actor',p_actor,'role',p_role);
  updates jsonb := p_updates;
  sale jsonb;
  sale_items jsonb;
  result jsonb;
  garment jsonb;
  garments jsonb := '[]';
  stock jsonb;
  custom_total numeric := 0;
  readymade_total numeric := 0;
  revenue numeric;
  rate numeric;
  meters numeric;
  service_total numeric := 0;
  addon_total numeric := 0;
  fabric_total numeric := 0;
begin
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:' || p_request_id,0));
  select * into saved from public.offline_order_changes where request_id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_order_id,0));
  select data into previous from public.offline_orders where id=p_order_id for update;
  if (p_action='create' and (p_updates ? 'items' or p_updates->>'orderType'='combined'))
    or (previous->>'orderType'='combined' and p_action='edit') then
    if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline order access required'; end if;
    if p_action='create' then
      if previous is not null then raise exception 'Order already exists'; end if;
      if jsonb_typeof(p_updates->'items') is distinct from 'array' or jsonb_array_length(p_updates->'items')=0 then raise exception 'Scan at least one readymade for a combined bill'; end if;
      if exists(select 1 from jsonb_array_elements(p_updates->'items') item where
        jsonb_typeof(item->'barcodes') is distinct from 'array' or jsonb_array_length(item->'barcodes')=0
        or (coalesce(item->>'unitType','')<>'fabric_roll' and (item->>'qty')::numeric<>jsonb_array_length(item->'barcodes'))
        or (item->>'unitType'='fabric_roll' and jsonb_array_length(item->'barcodes')<>1)) then raise exception 'Scan one barcode for every piece'; end if;
      select jsonb_agg(case when item->>'unitType'='fabric_roll' then item
        else item || jsonb_build_object('qty',1,'barcodes',jsonb_build_array(barcode)) end)
        into sale_items from jsonb_array_elements(p_updates->'items') item
        cross join lateral jsonb_array_elements_text(item->'barcodes') barcode;
      sale := public.master_offline_sell_readymades(p_order_id::uuid,p_updates->>'storeId',p_updates->>'customerName',p_updates->>'phone',sale_items,0,p_updates->>'paymentMode',p_actor,nullif(p_updates->>'customerId',''));
      delete from public.offline_orders where id=p_order_id;
      readymade_total := (sale->>'totalBill')::numeric;
      updates := updates || jsonb_build_object('orderType','combined','items',sale->'items','readymadeTotal',readymade_total);
    else
      if p_updates ? 'items' and p_updates->'items' is distinct from previous->'items' then raise exception 'Sold readymades require an exchange; their bill lines cannot be changed'; end if;
      readymade_total := (previous->>'readymadeTotal')::numeric;
      updates := updates - 'items';
    end if;
    if jsonb_typeof(coalesce(updates->'garments',previous->'garments')) is distinct from 'array'
      or jsonb_array_length(coalesce(updates->'garments',previous->'garments')) not between 1 and 50 then raise exception 'Choose 1 to 50 custom garments'; end if;
    for garment in select value from jsonb_array_elements(coalesce(updates->'garments',previous->'garments')) loop
      meters := coalesce(nullif(garment->>'fabricMeters','')::numeric,0);
      revenue := coalesce(nullif(garment->>'fabricRevenue','')::numeric,0);
      if nullif(garment->>'fabricId','') is not null then
        select data into stock from public.fc_fabrics where id::text=garment->>'fabricId' and store_id=coalesce(updates->>'storeId',previous->>'storeId') for update;
        if not found then raise exception 'Fabric does not belong to this store'; end if;
        rate := coalesce(nullif(stock->>'sellingPrice','')::numeric,0);
        if p_action='edit' then
          rate := coalesce((select nullif(old_garment->>'fabricSellPerMeter','')::numeric
            from jsonb_array_elements(previous->'garments') old_garment
            where old_garment->>'fabricId'=garment->>'fabricId' and old_garment->>'type'=garment->>'type' limit 1),rate);
        end if;
        if rate<=0 then raise exception 'Set the fabric selling price in Stock before billing'; end if;
        revenue := rate*meters;
        garment := garment || jsonb_build_object('fabricSellPerMeter',rate,'fabricRevenue',revenue);
      end if;
      custom_total := custom_total + coalesce(nullif(garment->>'serviceCharge','')::numeric,0) + coalesce(nullif(garment->>'addonCharges','')::numeric,0) + revenue;
      service_total := service_total + coalesce(nullif(garment->>'serviceCharge','')::numeric,0);
      addon_total := addon_total + coalesce(nullif(garment->>'addonCharges','')::numeric,0);
      fabric_total := fabric_total + revenue;
      garments := garments || jsonb_build_array(garment);
    end loop;
    updates := updates || jsonb_build_object('garments',garments,'totalBill',custom_total+readymade_total,'totalServiceCharge',service_total,'totalAddonCharges',addon_total,'fabricRevenue',fabric_total);
  end if;
  result := public.save_offline_order_details(p_request_id,p_order_id,p_action,updates,p_expected,p_actor,p_role);
  if sale is not null then
    result := result || jsonb_build_object('orderNumber',sale->>'orderNumber','stockSource','combined');
    update public.offline_orders set data=result where id=p_order_id;
  end if;
  update public.offline_order_changes set request=request_data,after_data=result where request_id=p_request_id;
  return result;
end;
$$;
revoke all on function public.save_offline_order(uuid,text,text,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.save_offline_order(uuid,text,text,jsonb,text,text,text) to service_role;
commit;