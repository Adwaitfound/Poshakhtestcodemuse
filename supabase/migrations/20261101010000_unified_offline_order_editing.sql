begin;
set local lock_timeout = '5s';

-- Preservation is explicit: an old authorized snapshot may survive expiry.
create function public.unified_edit_discount_quote(p_bill jsonb,p_previous jsonb,p_selection jsonb,p_role text)
returns jsonb language plpgsql set search_path=public as $$
declare
  subtotal numeric := (p_bill->>'totalBill')::numeric;
  discount_amount numeric := coalesce((p_previous->>'discountTotal')::numeric,0);
begin
  if p_selection is not null then return public.offline_discount_quote(p_bill,p_selection,p_role); end if;
  if discount_amount<0 or discount_amount>subtotal then raise exception 'Saved discount exceeds corrected subtotal; choose a new discount'; end if;
  return coalesce(p_previous->'discount','{}') || jsonb_build_object('subtotal',subtotal,
    'discountTotal',discount_amount,'total',subtotal-discount_amount);
end;
$$;

create function public.unified_edit_inventory(p_line jsonb,p_allocations jsonb,p_store text,p_order text,p_request uuid,
  p_actor text,p_reason text,p_return boolean)
returns void language plpgsql security definer set search_path=public as $$
declare
  allocation jsonb; unit public.inventory_units%rowtype; amount numeric;
  last_sale timestamptz; sold numeric; product_id text;
begin
  product_id := substring(p_line->>'stockId' from case when p_line->>'stockId' like 'online_outfit:%' then 15 else 8 end);
  for allocation in select value from jsonb_array_elements(p_allocations) order by value->>'barcode' loop
    amount := (allocation->>'qty')::numeric;
    if amount<=0 then continue; end if;
    select * into unit from public.inventory_units where barcode=allocation->>'barcode' for update;
    if not found or unit.location_type<>p_store or unit.location_id is not null or unit.archived_at is not null then
      raise exception 'Stock identity is no longer at this store; reconcile before editing';
    end if;
    if p_return then
      select max(occurred_at),coalesce(sum(-quantity_delta),0) into last_sale,sold
        from public.inventory_events where inventory_unit_id=unit.id and reference_id=p_order
          and reference_type in ('offline_bill','offline_order_edit')
          and quantity_delta<0 and event_type in ('sold','quantity_adjustment');
      if last_sale is null or sold<amount or unit.status not in ('sold','available','back_room','on_rack')
        or exists(select 1 from public.inventory_events where inventory_unit_id=unit.id and occurred_at>last_sale
          and not (reference_type='offline_order_edit' and reference_id=p_order)) then
        raise exception 'Returned stock identity changed after sale; manual reconciliation required';
      end if;
      perform public.record_inventory_event(p_barcode=>unit.barcode,p_event_type=>'return_received',
        p_quantity_delta=>amount,p_reference_type=>'offline_order_edit',p_reference_id=>p_order,
        p_performed_by=>p_actor,p_reason=>p_reason,
        p_metadata=>jsonb_build_object('aggregateSynced',true,'requestId',p_request,'lineId',p_line->>'id','physicallyReturned',true));
      perform public.record_inventory_event(p_barcode=>unit.barcode,p_event_type=>'inspection_passed',
        p_reference_type=>'offline_order_edit',p_reference_id=>p_order,p_performed_by=>p_actor,
        p_reason=>'Explicit confirmation of physically returned unused sellable stock',
        p_metadata=>jsonb_build_object('aggregateSynced',true,'requestId',p_request));
    else
      if unit.status not in ('available','back_room','on_rack') or unit.current_quantity<amount then
        raise exception 'Barcode is unavailable for additional stock';
      end if;
      perform public.record_inventory_event(p_barcode=>unit.barcode,
        p_event_type=>case when amount=unit.current_quantity then 'sold' else 'quantity_adjustment' end,
        p_quantity_delta=>-amount,p_reference_type=>'offline_order_edit',p_reference_id=>p_order,
        p_performed_by=>p_actor,p_reason=>p_reason,
        p_metadata=>jsonb_build_object('aggregateSynced',true,'requestId',p_request,'lineId',p_line->>'id'));
    end if;
    perform public.inventory_adjust_balance(product_id,p_store,null,p_line->>'size',
      case when p_return then amount else -amount end,p_line->>'unitType'='fabric_roll');
  end loop;
end;
$$;

create function public.edit_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  order_id text := (p_request->>'orderId')::uuid::text;
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('unifiedEdit',p_request,'actor',p_actor,'role',p_role);
  previous jsonb; bill jsonb; line jsonb; old_line jsonb; new_line jsonb; allocation jsonb; material jsonb;
  old_job jsonb; job jsonb; validated jsonb; editable jsonb; quote jsonb; field text; return_id text;
  items jsonb := '[]'; garments jsonb := '[]'; kept jsonb; removed jsonb; extra jsonb; labels jsonb;
  dispositions jsonb := '[]'; delta numeric; retained numeric; amount numeric; qty numeric; price numeric;
  same_stock boolean; physically_returned boolean;
  material_total numeric; total_service numeric; total_addon numeric; subtotal numeric; total numeric; paid numeric; refund numeric;
  customer_id text; customer_phone text; customer_data jsonb; store text;
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Only administrators can correct saved orders'; end if;
  if octet_length(p_request::text)>16*1024*1024 then raise exception 'Checkout exceeds 16MB'; end if;
  if request_id is null or order_id is null or p_request->>'action' is distinct from 'edit'
    or nullif(trim(p_actor),'') is null or nullif(trim(p_request->>'reason'),'') is null
    or length(p_request->>'reason')>2000 or nullif(p_request->>'expectedRevision','') is null
    or jsonb_typeof(p_request->'customerName') is distinct from 'string' or nullif(trim(p_request->>'customerName'),'') is null
    or jsonb_typeof(p_request->'phone') is distinct from 'string'
    or (p_request ? 'customerId' and jsonb_typeof(p_request->'customerId') is distinct from 'string')
    or (p_request ? 'notes' and (jsonb_typeof(p_request->'notes') is distinct from 'string' or length(p_request->>'notes')>2000))
    or (p_request ? 'preserveDiscount' and jsonb_typeof(p_request->'preserveDiscount') is distinct from 'boolean')
    or jsonb_typeof(p_request->'items') is distinct from 'array'
    or jsonb_typeof(p_request->'garments') is distinct from 'array'
    or jsonb_array_length(p_request->'items')>100 or jsonb_array_length(p_request->'garments')>50
    or jsonb_array_length(p_request->'items')+jsonb_array_length(p_request->'garments')=0
    or jsonb_typeof(p_request->'physicallyReturnedLineIds') is distinct from 'array'
    or jsonb_typeof(p_request->'refundConfirmed') is distinct from 'boolean'
    or exists(select 1 from jsonb_object_keys(p_request) k where k not in
      ('action','requestId','orderId','expectedRevision','reason','customerName','phone','customerId',
       'paymentMode','notes','items','garments','discountSelection','preserveDiscount','physicallyReturnedLineIds','refundConfirmed','expectedTotal')) then
    raise exception 'Invalid complete order correction; workflow and paid amount are not editable';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(order_id,0));
  select data into previous from public.offline_orders where id=order_id for update;
  if previous is null or previous->'unifiedCheckout' is distinct from 'true'::jsonb then raise exception 'Unified order not found'; end if;
  if previous->>'status'='Cancelled' then raise exception 'Cancelled orders are read-only'; end if;
  if previous->>'checkoutRevision' is distinct from p_request->>'expectedRevision'
    and previous->>'updatedAt' is distinct from p_request->>'expectedRevision' then raise exception 'Order changed; reload before saving'; end if;
  store := previous->>'storeId';
  if exists(select 1 from (
      select value->>'id' id from jsonb_array_elements(p_request->'items')
      union all select value->>'id' from jsonb_array_elements(p_request->'garments')) ids
    where coalesce(id,'') !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$')
    or exists(select lower(id) from (
      select value->>'id' id from jsonb_array_elements(p_request->'items')
      union all select value->>'id' from jsonb_array_elements(p_request->'garments')) ids group by lower(id) having count(*)>1) then
    raise exception 'Line and job UUIDs must be valid and unique';
  end if;
  if exists(select 1 from jsonb_array_elements(p_request->'items') i join jsonb_array_elements(previous->'garments') j on lower(i->>'id')=lower(j->>'id'))
    or exists(select 1 from jsonb_array_elements(p_request->'garments') j join jsonb_array_elements(previous->'items') i on lower(i->>'id')=lower(j->>'id')) then
    raise exception 'Existing identities cannot change between stock and jobs';
  end if;
  if exists(select value from jsonb_array_elements(p_request->'physicallyReturnedLineIds') group by value having count(*)>1) then
    raise exception 'Duplicate returned line ID';
  end if;
  for return_id in select jsonb_array_elements_text(p_request->'physicallyReturnedLineIds') loop
    select value into old_line from jsonb_array_elements(previous->'items') where value->>'id'=return_id;
    select value into new_line from jsonb_array_elements(p_request->'items') where value->>'id'=return_id;
    if old_line is null or (new_line->>'stockId'=old_line->>'stockId'
      and nullif(new_line->>'size','') is not distinct from nullif(old_line->>'size','')
      and (new_line->>'qty')::numeric>=(old_line->>'qty')::numeric) then
      raise exception 'Physical return must identify an old removed, reduced or replaced line';
    end if;
  end loop;
  -- Release only explicitly attested unused quantities, before acquiring additions.
  for old_line in select value from jsonb_array_elements(previous->'items') order by value->>'stockId',value->>'id' loop
    if jsonb_typeof(old_line->'allocations') is distinct from 'array'
      or (select coalesce(sum((a->>'qty')::numeric),0) from jsonb_array_elements(old_line->'allocations') a) is distinct from (old_line->>'qty')::numeric then
      raise exception 'Saved stock allocations are incomplete; reconcile before editing';
    end if;
    select value into new_line from jsonb_array_elements(p_request->'items') where value->>'id'=old_line->>'id';
    same_stock := coalesce(new_line->>'stockId'=old_line->>'stockId'
      and nullif(new_line->>'size','') is not distinct from nullif(old_line->>'size',''),false);
    retained := case when same_stock then least((new_line->>'qty')::numeric,(old_line->>'qty')::numeric) else 0 end;
    removed := '[]';
    for allocation in select value from jsonb_array_elements(old_line->'allocations') loop
      amount := least(retained,(allocation->>'qty')::numeric);
      retained := retained-amount;
      if (allocation->>'qty')::numeric>amount then removed := removed || jsonb_build_array(allocation || jsonb_build_object('qty',(allocation->>'qty')::numeric-amount)); end if;
    end loop;
    if jsonb_array_length(removed)>0 then
      physically_returned := p_request->'physicallyReturnedLineIds' ? (old_line->>'id');
      if physically_returned then perform public.unified_edit_inventory(old_line,removed,store,order_id,request_id,p_actor,p_request->>'reason',true); end if;
      dispositions := dispositions || jsonb_build_array(jsonb_build_object('lineId',old_line->>'id','allocations',removed,
        'physicallyReturned',physically_returned,'disposition',case when physically_returned then 'Returned unused sellable stock' else 'Not restocked; manual reconciliation if required' end));
    end if;
  end loop;
  for line in select value from jsonb_array_elements(p_request->'items') order by value->>'stockId',value->>'id' loop
    if jsonb_typeof(line) is distinct from 'object' or jsonb_typeof(line->'qty') is distinct from 'number'
      or jsonb_typeof(line->'price') is distinct from 'number'
      or coalesce(line->>'stockId','') !~ '^(fc_fab:|online_outfit:).+'
      or (line ? 'size' and jsonb_typeof(line->'size') not in ('string','null'))
      or (line ? 'barcodes' and (jsonb_typeof(line->'barcodes') is distinct from 'array'
        or exists(select 1 from jsonb_array_elements(line->'barcodes') b where jsonb_typeof(b)<>'string'))) then raise exception 'Invalid stock line'; end if;
    qty := (line->>'qty')::numeric; price := (line->>'price')::numeric;
    if qty<=0 or qty>10000 or qty::text in ('NaN','Infinity','-Infinity')
      or price<0 or price>10000000 or price<>round(price,2) or price::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid stock quantity or authorized price'; end if;
    select value into old_line from jsonb_array_elements(previous->'items') where value->>'id'=line->>'id';
    same_stock := coalesce(old_line->>'stockId'=line->>'stockId'
      and nullif(old_line->>'size','') is not distinct from nullif(line->>'size',''),false);
    retained := case when same_stock then least(qty,(old_line->>'qty')::numeric) else 0 end;
    delta := qty-retained; kept := '[]';
    if same_stock then
      if (old_line->>'unitType'='fabric_roll' and qty<>round(qty,3))
        or (old_line->>'unitType'<>'fabric_roll' and qty<>trunc(qty)) then raise exception 'Invalid stock quantity precision'; end if;
      for allocation in select value from jsonb_array_elements(old_line->'allocations') loop
        amount := least(retained,(allocation->>'qty')::numeric); retained := retained-amount;
        if amount>0 then kept := kept || jsonb_build_array(allocation || jsonb_build_object('qty',amount)); end if;
      end loop;
      if retained<>0 then raise exception 'Saved stock allocations are incomplete; reconcile before editing'; end if;
      material := old_line;
    end if;
    if delta>0 then
      select coalesce(jsonb_agg(b),'[]') into labels from jsonb_array_elements(coalesce(line->'barcodes','[]')) b
        where not exists(select 1 from jsonb_array_elements(coalesce(old_line->'allocations','[]')) a where a->'barcode'=b);
      extra := public.unified_checkout_labels(jsonb_build_object('id',line->>'id','stockId',line->>'stockId',
        'size',line->'size','qty',delta,'barcodes',labels),store,p_actor);
      perform public.unified_edit_inventory(extra,extra->'allocations',store,order_id,request_id,p_actor,p_request->>'reason',false);
      kept := kept || (extra->'allocations');
      if not same_stock then
        material := coalesce(old_line,'{}') || extra || jsonb_build_object('productId',substring(extra->>'stockId'
          from case when extra->>'stockId' like 'online_outfit:%' then 15 else 8 end),
          'stockSource',case when extra->>'stockId' like 'online_outfit:%' then 'shared_readymade' else store end);
      end if;
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('barcode',barcode,'qty',allocated) order by first_position),'[]') into kept
      from (select a->>'barcode' barcode,sum((a->>'qty')::numeric) allocated,min(ordinal) first_position
        from jsonb_array_elements(kept) with ordinality entries(a,ordinal) group by a->>'barcode') combined;
    select coalesce(jsonb_agg(a->'barcode'),'[]') into labels from jsonb_array_elements(kept) a;
    material := material || jsonb_build_object('id',line->>'id','qty',qty,'price',price,'barcodes',labels,'allocations',kept,
      'status',coalesce(old_line->>'status','Pending'));
    if exists(select 1 from jsonb_array_elements(items) i where i->>'stockId'=material->>'stockId'
      and i->>'size' is not distinct from material->>'size') then raise exception 'Combine duplicate stock/size lines before editing'; end if;
    items := items || jsonb_build_array(material);
  end loop;
  for job in select value from jsonb_array_elements(p_request->'garments') loop
    material := null;
    if nullif(job->>'materialLineId','') is not null then
      select value into material from jsonb_array_elements(items) where value->>'id'=job->>'materialLineId';
      if material is null then raise exception 'Stitching material line not found'; end if;
    end if;
    select value into old_job from jsonb_array_elements(previous->'garments') where value->>'id'=job->>'id';
    select jsonb_object_agg(key,value) into editable from jsonb_each(job) where key in
      ('id','type','serviceCharge','addonCharges','quantity','addons','designPhotos','measurementPhotos','customerFabricPhotos',
       'customerFabricQty','instructions','measurements','measurementUnit','measurementsConfirmed','dueDate');
    validated := public.unified_checkout_job(editable,material);
    if old_job is not null then
      validated := old_job || validated || jsonb_build_object('status',old_job->>'status');
    end if;
    garments := garments || jsonb_build_array(validated);
  end loop;
  customer_phone := public.offline_customer_phone(p_request->>'phone');
  customer_id := nullif(p_request->>'customerId','');
  perform pg_advisory_xact_lock(hashtextextended('offline-customer-phone:'||customer_phone,0));
  if customer_id is null and customer_phone<>'' then
    select id into customer_id from public.offline_customers where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=customer_phone
      order by created_at limit 1 for update;
  end if;
  if customer_id is null then
    customer_id := gen_random_uuid()::text;
    insert into public.offline_customers(id,data) values(customer_id,jsonb_build_object('name',trim(p_request->>'customerName'),'phone',p_request->>'phone','createdAt',now()));
  end if;
  select data into customer_data from public.offline_customers where id=customer_id for update;
  if not found then raise exception 'Shared customer record was not found'; end if;
  update public.offline_customers set data=customer_data || jsonb_build_object('name',trim(p_request->>'customerName'),
    'phone',p_request->>'phone','updatedAt',clock_timestamp(),'storeTags',
    case when coalesce(customer_data->'storeTags','[]') ? store then customer_data->'storeTags'
      else coalesce(customer_data->'storeTags','[]') || jsonb_build_array(store) end) where id=customer_id;
  select coalesce(sum((value->>'qty')::numeric*(value->>'price')::numeric),0) into material_total from jsonb_array_elements(items);
  select coalesce(sum((value->>'serviceCharge')::numeric),0),coalesce(sum((value->>'addonCharges')::numeric),0)
    into total_service,total_addon from jsonb_array_elements(garments);
  subtotal := round(material_total+total_service+total_addon,2);
  bill := previous || jsonb_build_object('id',order_id,'customerId',customer_id,'customerName',trim(p_request->>'customerName'),
    'phone',p_request->>'phone','customerPhone',p_request->>'phone','items',items,'garments',garments,
    'readymadeTotal',material_total,'materialTotal',material_total,'totalServiceCharge',total_service,'totalAddonCharges',total_addon,
    'serviceCharge',total_service,'addonCharges',total_addon,'fabricRevenue',0,'totalBill',subtotal,'totalAmount',subtotal,
    'orderType',case when jsonb_array_length(garments)>0 then 'combined' else 'readymade' end,
    'dueDate',(select min(value->>'dueDate') from jsonb_array_elements(garments)),
    'updatedAt',clock_timestamp(),'updatedBy',p_actor);
  if p_request ? 'paymentMode' then
    if jsonb_typeof(p_request->'paymentMode') is distinct from 'string' or nullif(trim(p_request->>'paymentMode'),'') is null then raise exception 'Payment mode required'; end if;
    bill := bill || jsonb_build_object('paymentMode',p_request->>'paymentMode');
  end if;
  if p_request ? 'notes' then bill := bill || jsonb_build_object('notes',p_request->>'notes'); end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-loyalty:'||customer_phone,0));
  quote := public.unified_edit_discount_quote(bill,previous,
    case when p_request->'preserveDiscount'='true'::jsonb or not (p_request ? 'discountSelection') then null
      else p_request->'discountSelection' end,p_role);
  total := (quote->>'total')::numeric;
  if p_request ? 'expectedTotal' and (jsonb_typeof(p_request->'expectedTotal') is distinct from 'number'
    or (p_request->>'expectedTotal')::numeric is distinct from total) then raise exception 'Prices or discounts changed; review corrected total before saving'; end if;
  paid := coalesce((previous->>'advancePaid')::numeric,(previous->>'paidAmount')::numeric,0);
  refund := greatest(paid-total,0);
  if refund>0 and p_request->'refundConfirmed' is distinct from 'true'::jsonb then raise exception 'Confirm customer refund of % before reducing this bill below paid amount',refund; end if;
  paid := paid-refund;
  bill := bill || jsonb_build_object('subtotal',subtotal,'discountTotal',quote->'discountTotal',
    'discount',case when p_request->'preserveDiscount'='true'::jsonb or not (p_request ? 'discountSelection')
      then coalesce(previous->'discount','{}') else quote || jsonb_build_object('appliedBy',p_actor,'appliedAt',clock_timestamp()) end,
    'totalBill',total,'totalAmount',total,'advancePaid',paid,'paidAmount',paid,'balanceDue',total-paid,'balanceAmount',total-paid,
    'refundedAmount',coalesce((previous->>'refundedAmount')::numeric,0)+refund,
    'lastCorrection',jsonb_build_object('requestId',request_id,'reason',trim(p_request->>'reason'),'by',p_actor,
      'at',clock_timestamp(),'refundAmount',refund,'stockDispositions',dispositions));
  bill := public.unified_order_snapshot(bill);
  -- Completion is derived from retained actual fulfillment, never from supplied proof.
  bill := bill || jsonb_build_object('status',case
    when not exists(select 1 from jsonb_array_elements(bill->'fulfillment') f where f->>'status' is distinct from 'Delivered') and total=paid then 'Delivered'
    when jsonb_array_length(garments)=0 and total=paid then 'Paid'
    else 'Taken' end);
  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=bill where id=order_id;
  if customer_id is distinct from previous->>'customerId' then perform public.sync_confirmed_customer_measurements(bill,null); end if;
  insert into public.offline_order_changes values(request_id,order_id,'unified_edit',p_actor,p_role,request_data,previous,bill,now());
  perform set_config('poshakh.unified_order','',true);
  return bill;
end;
$$;

-- Historical cancellation sums sales per barcode. After a correction, that
-- includes removed material which was explicitly NOT returned. Use ownership
-- in the current allocation snapshot instead, and leave discarded sales alone.
alter function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text)
  rename to cancel_offline_order_before_full_edit;
create function public.cancel_offline_order(p_request_id uuid,p_order_id text,p_expected text,p_reason text,
  p_stock_returned boolean,p_refund_confirmed boolean,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  previous jsonb; result jsonb; line jsonb; saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('orderId',p_order_id,'expected',p_expected,'reason',p_reason,
    'stockReturned',p_stock_returned,'refundConfirmed',p_refund_confirmed,'actor',p_actor,'role',p_role);
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Only administrators can cancel orders'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||p_request_id,0));
  select * into saved from public.offline_order_changes where request_id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(p_order_id,0));
  select data into previous from public.offline_orders where id=p_order_id for update;
  if previous->'unifiedCheckout' is distinct from 'true'::jsonb or not (previous ? 'lastCorrection') then
    return public.cancel_offline_order_before_full_edit(p_request_id,p_order_id,p_expected,p_reason,
      p_stock_returned,p_refund_confirmed,p_actor,p_role);
  end if;
  if p_request_id is null or nullif(trim(p_reason),'') is null or p_stock_returned is null then raise exception 'Confirm whether stock is being returned'; end if;
  if previous->>'status'='Cancelled' or (previous->>'updatedAt' is distinct from p_expected
    and previous->>'checkoutRevision' is distinct from p_expected) then raise exception 'Order changed; reload before cancelling'; end if;
  if p_stock_returned then
    if exists(select 1 from jsonb_array_elements(previous->'garments') j where j->>'status' is distinct from 'Pending' or j ? 'sentToTailor')
      or exists(select 1 from jsonb_array_elements(previous->'items') i where i->>'status' is distinct from 'Pending') then
      raise exception 'Progressed material or stitching requires manual stock reconciliation; use stockReturned:false';
    end if;
    for line in select value from jsonb_array_elements(previous->'items') order by value->>'stockId',value->>'id' loop
      perform public.unified_edit_inventory(line,line->'allocations',previous->>'storeId',p_order_id,p_request_id,p_actor,p_reason,true);
    end loop;
  end if;
  if coalesce((previous->>'advancePaid')::numeric,0)>0 and p_refund_confirmed is distinct from true then raise exception 'Confirm full customer refund'; end if;
  result := public.unified_order_snapshot(previous || jsonb_build_object('status','Cancelled','balanceDue',0,'balanceAmount',0,
    'cancelledAt',clock_timestamp(),'updatedAt',clock_timestamp(),'cancelledBy',p_actor,'cancellationReason',trim(p_reason),
    'stockReturned',p_stock_returned,
    'stockDisposition',case when p_stock_returned then 'Returned only current unused allocations; removed non-returned stock remains consumed'
      else 'Retained: manual reconciliation required; cut material is not sellable stock' end,
    'refundedAmount',coalesce((previous->>'refundedAmount')::numeric,0)+coalesce((previous->>'advancePaid')::numeric,0)));
  perform set_config('poshakh.unified_order',p_order_id,true);
  perform set_config('poshakh.cancelling_order',p_order_id,true);
  update public.offline_orders set data=result where id=p_order_id;
  perform set_config('poshakh.cancelling_order','',true);
  insert into public.offline_order_changes values(p_request_id,p_order_id,'cancel',p_actor,p_role,request_data,previous,result,now());
  perform set_config('poshakh.unified_order','',true);
  return result;
end;
$$;

revoke all on function public.unified_edit_discount_quote(jsonb,jsonb,jsonb,text) from public,anon,authenticated;
revoke all on function public.unified_edit_inventory(jsonb,jsonb,text,text,uuid,text,text,boolean) from public,anon,authenticated;
revoke all on function public.edit_unified_offline_order(jsonb,text,text) from public,anon,authenticated;
revoke all on function public.cancel_offline_order_before_full_edit(uuid,text,text,text,boolean,boolean,text,text) from public,anon,authenticated;
revoke all on function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text) from public,anon,authenticated;
grant execute on function public.edit_unified_offline_order(jsonb,text,text) to service_role;
grant execute on function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text) to service_role;
commit;
