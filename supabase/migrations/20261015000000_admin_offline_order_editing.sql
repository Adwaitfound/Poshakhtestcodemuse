create table if not exists public.offline_order_changes (
  request_id uuid primary key, order_id text not null, action text not null,
  actor text not null, role text not null, request jsonb not null,
  before_data jsonb, after_data jsonb not null, created_at timestamptz not null default now()
);
alter table public.offline_order_changes enable row level security;
revoke all on public.offline_order_changes from public,anon,authenticated;
grant all on public.offline_order_changes to service_role;

create or replace function public.save_offline_order(p_request_id uuid,p_order_id text,p_action text,p_updates jsonb,p_expected text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  previous jsonb;
  next_data jsonb;
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('orderId',p_order_id,'action',p_action,'updates',p_updates,'expected',p_expected,'actor',p_actor,'role',p_role);
  is_admin boolean := p_role in ('admin','owner');
  total numeric;
  paid numeric;
  prior_paid numeric;
  usage record;
  fabric public.fc_fabrics%rowtype;
  old_usage jsonb := '{}';
  new_usage jsonb := '{}';
  garment jsonb;
  fabric_id text;
  meters numeric;
  delta numeric;
  garments jsonb := '[]';
  store text;
  pipeline text[] := array['Taken','Cutting','Stitching','Trial','Ready','Delivered'];
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline order access required'; end if;
  if p_action not in ('create','edit','workflow') or p_action is null or jsonb_typeof(p_updates) is distinct from 'object' then raise exception 'Valid order action and fields required'; end if;
  if p_action='edit' and not is_admin then raise exception 'Only administrators can edit saved orders'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:' || p_request_id,0));
  select * into saved from public.offline_order_changes where request_id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different order change'; end if;
    return saved.after_data;
  end if;
  select data into previous from public.offline_orders where id=p_order_id for update;
  if p_action='create' then
    if found then raise exception 'Order already exists'; end if;
    if p_updates->>'orderType'='readymade' then raise exception 'Use barcode billing for new readymade sales'; end if;
    previous := '{}';
    next_data := p_updates || jsonb_build_object('status','Taken','createdAt',now(),'createdBy',p_actor,'orderNumber',upper(coalesce(p_updates->>'storeId','fc')) || '-' || replace(p_order_id,'-',''));
  else
    if not found then raise exception 'Order not found'; end if;
    if coalesce(previous->>'updatedAt',previous->>'createdAt') is distinct from p_expected then raise exception 'Order changed since it was opened. Reload before saving'; end if;
    if p_updates ?| array['id','orderNumber','createdAt','createdBy','storeId','orderType','audit','updatedAt','stockId','stockSource'] then raise exception 'Order identity and audit fields cannot be changed'; end if;
    if p_action='workflow' and exists(select 1 from jsonb_object_keys(p_updates) field where field not in ('status','trialDate','advancePaid','balanceDue','paymentProofs','qcImages','trialImages')) then raise exception 'Only administrators can correct order details'; end if;
    if p_action='edit' and exists(select 1 from jsonb_object_keys(p_updates) field where field not in ('customerName','customerId','phone','customerPhone','email','address','garments','garmentType','addons','serviceCharge','addonCharges','totalServiceCharge','totalAddonCharges','fabricId','fabricName','fabricMeters','fabricCostPerMeter','fabricSellPerMeter','fabricRevenue','customerFabricSaleId','measurements','measurementsByGarment','customerMeasurementsByGarment','dueDate','trialDate','notes','tailorName','status','paymentMode','totalBill','advancePaid','balanceDue','items')) then raise exception 'Unsupported order field'; end if;
    next_data := previous || p_updates;
  end if;
  store := coalesce(next_data->>'storeId','fc');
  if store not in ('fc','br') then raise exception 'Select a valid offline store'; end if;
  if nullif(trim(next_data->>'customerName'),'') is null then raise exception 'Customer name required'; end if;
  if nullif(next_data->>'customerId','') is not null and not exists(select 1 from public.offline_customers where id=next_data->>'customerId') then raise exception 'Customer not found'; end if;
  if next_data ? 'status' and not (next_data->>'status'=any(pipeline) or next_data->>'status' in ('Paid','Partially Paid','Cancelled','Pending')) then raise exception 'Invalid order status'; end if;
  total := coalesce(nullif(next_data->>'totalBill','')::numeric,nullif(next_data->>'totalAmount','')::numeric,0);
  paid := coalesce(nullif(next_data->>'advancePaid','')::numeric,nullif(next_data->>'paidAmount','')::numeric,0);
  prior_paid := coalesce(nullif(previous->>'advancePaid','')::numeric,nullif(previous->>'paidAmount','')::numeric,0);
  if total<0 or paid<0 or paid>total or total::text in ('NaN','Infinity','-Infinity') or paid::text in ('NaN','Infinity','-Infinity') then raise exception 'Payment must be between zero and the total bill'; end if;
  if p_action='workflow' then
    if paid<prior_paid then raise exception 'Only administrators can reduce payments'; end if;
    if paid>prior_paid then
      if jsonb_typeof(p_updates->'paymentProofs') is distinct from 'array' or jsonb_array_length(p_updates->'paymentProofs')<>jsonb_array_length(coalesce(previous->'paymentProofs','[]'))+1
        or (select coalesce(jsonb_agg(value order by ordinal),'[]') from jsonb_array_elements(p_updates->'paymentProofs') with ordinality entry(value,ordinal) where ordinal<=jsonb_array_length(coalesce(previous->'paymentProofs','[]'))) is distinct from coalesce(previous->'paymentProofs','[]')
        or coalesce((p_updates->'paymentProofs'->-1->>'amount')::numeric,0)<>paid-prior_paid
        or nullif(p_updates->'paymentProofs'->-1->>'proof','') is null then raise exception 'New payments need a matching proof; saved payments cannot be edited'; end if;
    elsif p_updates ? 'paymentProofs' and p_updates->'paymentProofs' is distinct from previous->'paymentProofs' then raise exception 'Only administrators can edit saved payments'; end if;
    if p_updates ? 'status' and next_data->>'status' is distinct from previous->>'status' then
      if array_position(pipeline,next_data->>'status') is distinct from array_position(pipeline,previous->>'status')+1 then raise exception 'Employees can only advance to the next status'; end if;
      if next_data->>'status'='Trial' and (jsonb_array_length(coalesce(next_data->'trialImages','[]'))<2 or nullif(next_data->>'trialDate','') is null) then raise exception 'Trial requires two photos and a trial date'; end if;
      if next_data->>'status'='Delivered' and (jsonb_array_length(coalesce(next_data->'qcImages','[]'))<2 or paid<total) then raise exception 'Delivery requires two QC photos and full payment'; end if;
    end if;
  end if;
  if next_data->>'orderType'='readymade' then
    if p_updates ? 'items' then
      if jsonb_typeof(p_updates->'items') is distinct from 'array' or jsonb_array_length(p_updates->'items')<>jsonb_array_length(coalesce(previous->'items','[]'))
        or (select jsonb_agg(value-'price'-'itemName' order by ordinal) from jsonb_array_elements(p_updates->'items') with ordinality entry(value,ordinal)) is distinct from
          (select jsonb_agg(value-'price'-'itemName' order by ordinal) from jsonb_array_elements(previous->'items') with ordinality entry(value,ordinal)) then raise exception 'Barcode-billed item identities and quantities require an exchange'; end if;
      if exists(select 1 from jsonb_array_elements(p_updates->'items') item where nullif(trim(item->>'itemName'),'') is null or (item->>'price')::numeric<0 or coalesce(item->>'price','NaN') in ('NaN','Infinity','-Infinity')) then raise exception 'Valid item name and non-negative price required'; end if;
    end if;
  elsif p_action in ('create','edit') and p_updates ? 'garments' then
    if jsonb_typeof(next_data->'garments') is distinct from 'array' or jsonb_array_length(next_data->'garments') not between 1 and 50 then raise exception 'Choose 1 to 50 garments'; end if;
    for garment in select value from jsonb_array_elements(coalesce(previous->'garments','[]')) loop
      fabric_id := nullif(garment->>'fabricId','');
      meters := coalesce(nullif(garment->>'fabricMeters','')::numeric,0);
      if fabric_id is not null and meters>0 and coalesce(garment->>'fabricStockStatus','unverified') in ('deducted','unverified') then old_usage := jsonb_set(old_usage,array[fabric_id],to_jsonb(coalesce((old_usage->>fabric_id)::numeric,0)+meters)); end if;
    end loop;
    if jsonb_array_length(coalesce(previous->'garments','[]'))=0 and nullif(previous->>'fabricId','') is not null and coalesce(nullif(previous->>'fabricMeters','')::numeric,0)>0 then
      old_usage := jsonb_build_object(previous->>'fabricId',(previous->>'fabricMeters')::numeric);
    end if;
    for garment in select value from jsonb_array_elements(next_data->'garments') loop
      if nullif(trim(garment->>'type'),'') is null then raise exception 'Garment type required'; end if;
      fabric_id := nullif(garment->>'fabricId','');
      meters := coalesce(nullif(garment->>'fabricMeters','')::numeric,0);
      if meters<0 or meters::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid fabric metres'; end if;
      if exists(select 1 from jsonb_each_text(garment) field where key in ('serviceCharge','addonCharges','fabricCostPerMeter','fabricRevenue') and (nullif(value,'')::numeric<0 or value in ('NaN','Infinity','-Infinity'))) then raise exception 'Garment charges cannot be negative'; end if;
      if fabric_id is not null and meters>0 then new_usage := jsonb_set(new_usage,array[fabric_id],to_jsonb(coalesce((new_usage->>fabric_id)::numeric,0)+meters)); end if;
      garments := garments || jsonb_build_array(garment || jsonb_build_object('fabricStockStatus',case when fabric_id is null then coalesce(garment->>'fabricStockStatus','none') when meters<=0 then 'quantity_pending'
        when exists(select 1 from jsonb_array_elements(coalesce(previous->'garments','[]')) old_garment where old_garment->>'fabricId'=fabric_id and coalesce(old_garment->>'fabricStockStatus','unverified')='unverified')
          or (jsonb_array_length(coalesce(previous->'garments','[]'))=0 and previous->>'fabricId'=fabric_id) then 'unverified' else 'deducted' end));
    end loop;
    for usage in select distinct key from jsonb_each(old_usage || new_usage) order by key loop
      select * into fabric from public.fc_fabrics where id::text=usage.key and store_id=store for update;
      if not found then raise exception 'Fabric does not belong to this store'; end if;
      delta := coalesce((new_usage->>usage.key)::numeric,0)-coalesce((old_usage->>usage.key)::numeric,0);
      if delta<>0 and (exists(select 1 from jsonb_array_elements(coalesce(previous->'garments','[]')) old_garment where old_garment->>'fabricId'=usage.key and coalesce(old_garment->>'fabricStockStatus','unverified')='unverified')
        or (jsonb_array_length(coalesce(previous->'garments','[]'))=0 and previous->>'fabricId'=usage.key)) then raise exception 'Historical fabric usage needs reconciliation before changing stock'; end if;
      meters := coalesce((fabric.data->>'stockMeters')::numeric,0)-delta;
      if meters<0 then raise exception 'Insufficient fabric stock for this order change'; end if;
      if delta<>0 then update public.fc_fabrics set data=jsonb_set(coalesce(data,'{}'),'{stockMeters}',to_jsonb(meters)) where id=fabric.id; end if;
    end loop;
    next_data := next_data || jsonb_build_object('garments',garments);
  end if;
  next_data := next_data || jsonb_build_object('totalBill',total,'totalAmount',total,'advancePaid',paid,'paidAmount',paid,'balanceDue',total-paid,'balanceAmount',total-paid,'customerPhone',coalesce(next_data->>'phone',next_data->>'customerPhone',''),'updatedAt',now());
  if p_action='create' then insert into public.offline_orders(id,data,created_at) values(p_order_id,next_data,now());
  else update public.offline_orders set data=next_data where id=p_order_id; end if;
  if next_data ? 'measurements' and nullif(next_data->>'customerId','') is not null and p_action in ('create','edit') then
    update public.offline_customers set data=coalesce(data,'{}') || jsonb_build_object('measurements',coalesce(data->'measurements','{}') || coalesce(next_data->'measurements','{}'),'measurementsByGarment',coalesce(data->'measurementsByGarment','{}') || coalesce(next_data->'measurementsByGarment','{}')) where id=next_data->>'customerId';
  end if;
  insert into public.offline_order_changes values(p_request_id,p_order_id,p_action,p_actor,p_role,request_data,previous,next_data,now());
  return next_data;
end;
$$;
revoke all on function public.save_offline_order(uuid,text,text,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.save_offline_order(uuid,text,text,jsonb,text,text,text) to service_role;
revoke insert,update,delete,truncate,references,trigger on public.offline_orders from anon,authenticated;
grant select on public.offline_orders to anon,authenticated;