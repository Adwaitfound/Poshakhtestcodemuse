begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create function public.guard_offline_cancellation() returns trigger language plpgsql set search_path=public as $$
begin
  if old.data->>'status'='Cancelled' then raise exception 'Cancelled bills are read-only'; end if;
  if new.data->>'status'='Cancelled' and current_setting('poshakh.cancelling_order',true) is distinct from old.id then
    raise exception 'Use Cancel order to reverse stock and finance together';
  end if;
  return new;
end;
$$;
create trigger offline_cancellation_guard before update on public.offline_orders for each row execute function public.guard_offline_cancellation();

create function public.cancel_offline_order(p_request_id uuid,p_order_id text,p_expected text,p_reason text,p_stock_returned boolean,p_refund_confirmed boolean,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  previous jsonb;
  result jsonb;
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('orderId',p_order_id,'expected',p_expected,'reason',p_reason,'stockReturned',p_stock_returned,'refundConfirmed',p_refund_confirmed,'actor',p_actor,'role',p_role);
  item jsonb;
  garment jsonb;
  product public.fabrics%rowtype;
  store_product public.fc_fabrics%rowtype;
  physical_unit public.inventory_units%rowtype;
  scanned_barcode text;
  store text;
  size text;
  quantity numeric;
  sold_quantity numeric;
  returned_quantity numeric;
  sale_time timestamptz;
  paid numeric;
  meters numeric;
  previous_flag text;
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Only administrators can cancel orders'; end if;
  if nullif(trim(p_reason),'') is null then raise exception 'A cancellation reason is required'; end if;
  if p_stock_returned is distinct from true then raise exception 'Confirm all items and fabric are back in sellable stock'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:' || p_request_id,0));
  select * into saved from public.offline_order_changes where request_id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_order_id,0));
  select data into previous from public.offline_orders where id=p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  if previous->>'status'='Cancelled' then raise exception 'Order is already cancelled'; end if;
  if coalesce(previous->>'updatedAt',previous->>'createdAt') is distinct from p_expected then raise exception 'Order changed since it was opened. Reload before cancelling'; end if;
  store := coalesce(previous->>'storeId','fc');
  if store not in ('fc','br') then raise exception 'Invalid offline store'; end if;
  paid := coalesce(nullif(previous->>'advancePaid','')::numeric,nullif(previous->>'paidAmount','')::numeric,0);
  if paid>0 and p_refund_confirmed is distinct from true then raise exception 'Confirm the full customer payment has been refunded'; end if;
  if previous->>'orderType' in ('readymade','combined') and jsonb_array_length(coalesce(previous->'items','[]'))=0 then raise exception 'Original sold items need reconciliation before cancellation'; end if;
  for item in select value from jsonb_array_elements(coalesce(previous->'items','[]')) order by value->>'stockId',value->>'size' loop
    quantity := (item->>'qty')::numeric;
    if quantity is null or quantity<=0 or jsonb_array_length(coalesce(item->'barcodes','[]'))=0 then raise exception 'Original barcode movements need reconciliation before cancellation'; end if;
    size := nullif(item->>'size','');
    if item->>'stockId' like 'online_outfit:%' then
      select * into product from public.fabrics where id::text=substring(item->>'stockId' from 15) for update;
      if not found or size is null then raise exception 'Original shared product or size was not found'; end if;
      update public.fabrics set "stockBreakdown"=jsonb_set(coalesce("stockBreakdown",'{}'),array[size],to_jsonb(coalesce(("stockBreakdown"->>size)::numeric,0)+quantity)),"updatedAt"=now() where id=product.id;
    elsif item->>'stockId' like 'fc_fab:%' then
      select * into store_product from public.fc_fabrics where store_id=store and (id::text=substring(item->>'stockId' from 8) or data->>'sourceFabricId'=substring(item->>'stockId' from 8)) order by created_at limit 1 for update;
      if not found then raise exception 'Original store product was not found'; end if;
      if lower(store_product.data->>'itemType')='fabric' then
        update public.fc_fabrics set data=jsonb_set(data,'{stockMeters}',to_jsonb(coalesce((data->>'stockMeters')::numeric,0)+quantity)) where id=store_product.id;
      elsif size is not null and (store_product.data ? 'stockBreakdown' or store_product.data ? 'sizeBreakdown') then
        result := jsonb_set(coalesce(store_product.data->'stockBreakdown',store_product.data->'sizeBreakdown','{}'),array[size],to_jsonb(coalesce((coalesce(store_product.data->'stockBreakdown',store_product.data->'sizeBreakdown')->>size)::numeric,0)+quantity));
        update public.fc_fabrics set data=jsonb_set(jsonb_set(data,'{stockBreakdown}',result),'{sizeBreakdown}',result) where id=store_product.id;
      else
        update public.fc_fabrics set data=jsonb_set(data,'{quantity}',to_jsonb(coalesce((data->>'quantity')::numeric,0)+quantity)) where id=store_product.id;
      end if;
    else raise exception 'Original stock source needs reconciliation before cancellation'; end if;
    returned_quantity := 0;
    for scanned_barcode in select jsonb_array_elements_text(item->'barcodes') order by 1 loop
      select * into physical_unit from public.inventory_units where inventory_units.barcode=scanned_barcode for update;
      if not found then raise exception 'Original barcode was not found'; end if;
      select sum(-quantity_delta),max(occurred_at) into sold_quantity,sale_time from public.inventory_events
        where inventory_unit_id=physical_unit.id and reference_type='offline_bill' and reference_id=p_order_id and event_type in ('sold','quantity_adjustment') and quantity_delta<0;
      if sold_quantity is null or sold_quantity<=0 or physical_unit.location_type<>store
        or physical_unit.status not in ('sold','available','back_room','on_rack')
        or exists(select 1 from public.inventory_events where inventory_unit_id=physical_unit.id and occurred_at>sale_time) then
        raise exception 'Barcode % has changed since sale; reconcile it before cancelling',scanned_barcode;
      end if;
      perform public.record_inventory_event(p_barcode=>scanned_barcode,p_event_type=>'return_received',p_quantity_delta=>sold_quantity,p_reference_type=>'offline_cancellation',p_reference_id=>p_order_id,p_performed_by=>p_actor,p_reason=>p_reason);
      perform public.record_inventory_event(p_barcode=>scanned_barcode,p_event_type=>'inspection_passed',p_reference_type=>'offline_cancellation',p_reference_id=>p_order_id,p_performed_by=>p_actor,p_reason=>'Administrator confirmed sellable stock return');
      returned_quantity := returned_quantity+sold_quantity;
    end loop;
    if returned_quantity<>quantity then raise exception 'Sold quantities do not match the bill; reconcile before cancelling'; end if;
  end loop;
  if jsonb_array_length(coalesce(previous->'garments','[]'))=0 and nullif(previous->>'fabricId','') is not null and coalesce((previous->>'fabricMeters')::numeric,0)>0 then raise exception 'Historical fabric usage needs reconciliation before cancellation'; end if;
  for garment in select value from jsonb_array_elements(coalesce(previous->'garments','[]')) order by value->>'fabricId' loop
    meters := coalesce(nullif(garment->>'fabricMeters','')::numeric,0);
    if nullif(garment->>'fabricId','') is not null and meters>0 then
      if garment->>'fabricStockStatus' is distinct from 'deducted' then raise exception 'Historical fabric usage needs reconciliation before cancellation'; end if;
      select * into store_product from public.fc_fabrics where id::text=garment->>'fabricId' and store_id=store for update;
      if not found then raise exception 'Original custom fabric was not found'; end if;
      update public.fc_fabrics set data=jsonb_set(data,'{stockMeters}',to_jsonb(coalesce((data->>'stockMeters')::numeric,0)+meters)) where id=store_product.id;
    end if;
  end loop;
  result := previous || jsonb_build_object('status','Cancelled','balanceDue',0,'balanceAmount',0,'cancelledAt',now(),'cancelledBy',p_actor,'cancellationReason',trim(p_reason),'refundedAmount',paid,'stockReturned',true,'updatedAt',now());
  previous_flag := current_setting('poshakh.cancelling_order',true);
  perform set_config('poshakh.cancelling_order',p_order_id,true);
  update public.offline_orders set data=result where id=p_order_id;
  perform set_config('poshakh.cancelling_order',coalesce(previous_flag,''),true);
  insert into public.offline_order_changes values(p_request_id,p_order_id,'cancel',p_actor,p_role,request_data,previous,result,now());
  return result;
end;
$$;
revoke all on function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text) from public,anon,authenticated;
grant execute on function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text) to service_role;
commit;