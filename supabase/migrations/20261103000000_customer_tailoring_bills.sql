begin;
set local lock_timeout = '5s';

create table if not exists public.offline_customer_audit (
  request_id uuid primary key,
  customer_id text not null,
  action text not null,
  actor text not null,
  role text not null,
  request jsonb not null,
  before_data jsonb,
  after_data jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.offline_customer_audit enable row level security;
revoke all on public.offline_customer_audit from public, anon, authenticated;
grant all on public.offline_customer_audit to service_role;

create table if not exists public.offline_tailoring_actions (
  request_id uuid primary key,
  order_id text not null,
  job_id text not null,
  action text not null,
  actor text not null,
  role text not null,
  request jsonb not null,
  before_data jsonb not null,
  after_data jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.offline_tailoring_actions enable row level security;
revoke all on public.offline_tailoring_actions from public, anon, authenticated;
grant all on public.offline_tailoring_actions to service_role;
create index if not exists offline_tailoring_actions_order_idx
  on public.offline_tailoring_actions(order_id, created_at desc);

alter function public.unified_offline_checkout(jsonb,text,text)
  rename to unified_offline_checkout_before_customer_tailoring;

create function public.unified_offline_checkout(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  kind text := p_request->>'billKind';
  customer_id text := nullif(p_request->>'customerId','');
  order_id text := p_request->>'orderId';
  customer_store text;
  line jsonb;
  job jsonb;
  source_order jsonb;
  result jsonb;
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('checkout',p_request,'actor',p_actor,'role',p_role);
  purchase_id text;
  related_purchase_id text;
  tailored_jobs jsonb;
  related_id text := nullif(p_request->>'relatedProductOrderId','');
begin
  if kind is null then
    return public.unified_offline_checkout_before_customer_tailoring(p_request,p_actor,p_role);
  end if;
  if kind not in ('product','tailoring') then raise exception 'Bill kind must be product or tailoring'; end if;
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline checkout access required'; end if;
  if customer_id is null or customer_id !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$' then
    raise exception 'A saved customer ID is required for separate bills';
  end if;
  if coalesce(p_request->>'purchaseId','')<>'' and length(p_request->>'purchaseId')>120 then raise exception 'Invalid purchase ID'; end if;
  if kind='product' then
    if jsonb_typeof(p_request->'items') is distinct from 'array' or jsonb_array_length(p_request->'items')=0
      or jsonb_typeof(p_request->'customerJobs') is distinct from 'array' or jsonb_array_length(p_request->'customerJobs')<>0
      or exists(select 1 from jsonb_array_elements(p_request->'items') i where jsonb_array_length(coalesce(i->'jobs','[]'))>0) then
      raise exception 'Product bills accept stock items only; create a separate tailoring bill';
    end if;
  else
    if jsonb_typeof(p_request->'items') is distinct from 'array' or jsonb_array_length(p_request->'items')<>0
      or jsonb_typeof(p_request->'customerJobs') is distinct from 'array' or jsonb_array_length(p_request->'customerJobs')=0 then
      raise exception 'Tailoring bills accept customer jobs only and do not deduct stock';
    end if;
  end if;
  select data->>'createdFromStore' into customer_store from public.offline_customers where id=customer_id for update;
  if not found then raise exception 'Customer not found'; end if;
  if related_id is not null then
    select data into source_order from public.offline_orders where id=related_id for share;
    if source_order is null or source_order->>'customerId' is distinct from customer_id
      or source_order->>'storeId' is distinct from p_request->>'storeId'
      or source_order->'unifiedCheckout' is distinct from 'true'::jsonb
      or source_order->>'status'='Cancelled'
      or jsonb_array_length(coalesce(source_order->'items','[]'::jsonb))=0
      or coalesce(source_order->>'billKind','legacy') not in ('product','legacy') then
      raise exception 'Related product bill must belong to the same customer and store';
    end if;
    related_purchase_id := coalesce(source_order->>'purchaseId',related_id);
    if p_request ? 'purchaseId' and p_request->>'purchaseId' is distinct from related_purchase_id then
      raise exception 'Related product and tailoring bills must share a purchase ID';
    end if;
  end if;
  if kind='tailoring' then
    for job in select value from jsonb_array_elements(p_request->'customerJobs') loop
      if (job ? 'sourceOrderId') is distinct from (job ? 'sourceLineId') then
        raise exception 'Material reference requires both source order and line IDs';
      end if;
      if job ? 'sourceOrderId' then
        select data into source_order from public.offline_orders where id=job->>'sourceOrderId' for share;
        if source_order is null or source_order->>'customerId' is distinct from customer_id
          or source_order->>'storeId' is distinct from p_request->>'storeId'
          or source_order->'unifiedCheckout' is distinct from 'true'::jsonb
          or source_order->>'status'='Cancelled'
          or jsonb_array_length(coalesce(source_order->'items','[]'::jsonb))=0
          or coalesce(source_order->>'billKind','legacy') not in ('product','legacy')
          or not exists(select 1 from jsonb_array_elements(coalesce(source_order->'items','[]')) source_line
            where source_line->>'id'=job->>'sourceLineId') then
          raise exception 'Material reference must resolve to a purchased line for this customer at this store';
        end if;
      end if;
    end loop;
    select coalesce(jsonb_agg(value||jsonb_build_object('tailoringStage','Taken','tailoringHistory','[]'::jsonb)
      order by ordinality),'[]'::jsonb) into tailored_jobs
      from jsonb_array_elements(p_request->'customerJobs') with ordinality entries(value,ordinality);
    p_request := jsonb_set(p_request,'{customerJobs}',tailored_jobs);
    request_data := jsonb_build_object('checkout',p_request,'actor',p_actor,'role',p_role);
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||(p_request->>'requestId'),0));
  select * into saved from public.offline_order_changes where request_id=(p_request->>'requestId')::uuid;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different checkout'; end if;
    return saved.after_data;
  end if;
  purchase_id := coalesce(nullif(p_request->>'purchaseId',''),related_purchase_id,order_id);
  result := public.unified_offline_checkout_before_customer_tailoring(p_request,p_actor,p_role);
  result := result || jsonb_build_object('billKind',kind,'purchaseId',purchase_id,
    'relatedProductOrderId',related_id);
  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=result where id=order_id;
  update public.offline_order_changes set after_data=result
    where request_id=(p_request->>'requestId')::uuid;
  perform set_config('poshakh.unified_order','',true);
  return result;
end;
$$;

revoke all on function public.unified_offline_checkout_before_customer_tailoring(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.unified_offline_checkout(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.unified_offline_checkout(jsonb,text,text) to service_role;

create function public.manage_offline_customer(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  action_name text := p_request->>'action';
  customer_id text := nullif(p_request->>'customerId','');
  request_id uuid := (p_request->>'requestId')::uuid;
  previous jsonb;
  next_data jsonb;
  saved public.offline_customer_audit%rowtype;
  customer_row public.offline_customers%rowtype;
  duplicate_id text;
  updates jsonb;
  order_data jsonb;
  order_id text := p_request->>'orderId';
  record_data jsonb;
  measure_entry jsonb;
  expected text := nullif(p_request->>'expectedRevision','');
begin
  if p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline customer access required'; end if;
  if request_id is null or nullif(trim(p_actor),'') is null then raise exception 'Valid request ID and actor required'; end if;
  if action_name not in ('create','update','measurement','link') then raise exception 'Invalid customer action'; end if;
  if action_name='link' and p_role not in ('admin','owner') then raise exception 'Only administrators can link historical bills'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-customer-request:'||request_id,0));
  select * into saved from public.offline_customer_audit where offline_customer_audit.request_id=request_id;
  if found then
    if saved.request is distinct from p_request then raise exception 'Request ID belongs to a different customer change'; end if;
    return saved.after_data;
  end if;
  if action_name='create' then
    if customer_id is null or customer_id !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'
      or nullif(trim(p_request->>'name'),'') is null or nullif(trim(p_request->>'storeId'),'') not in ('fc','br') then
      raise exception 'Customer ID, name and store are required';
    end if;
    if exists(select 1 from public.offline_customers where id=customer_id) then raise exception 'Customer ID already exists'; end if;
    if public.offline_customer_phone(p_request->>'phone')<>'' then
      perform pg_advisory_xact_lock(hashtextextended('offline-customer-phone:'||
        public.offline_customer_phone(p_request->>'phone'),0));
      select id into duplicate_id from public.offline_customers
      where public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=
        public.offline_customer_phone(p_request->>'phone') limit 1 for update;
      if duplicate_id is not null then raise exception 'duplicate_phone: Select the existing customer instead of creating a duplicate'; end if;
    end if;
    next_data := jsonb_build_object('name',trim(p_request->>'name'),'phone',coalesce(p_request->>'phone',''),
      'address',coalesce(p_request->>'address',''),'storeTags',jsonb_build_array(p_request->>'storeId'),
      'createdFromStore',p_request->>'storeId','createdAt',now(),'profileRevision',1,'customerRevision',1,'revision',1);
    if p_request ? 'measurements' then next_data := next_data || jsonb_build_object('measurements',p_request->'measurements'); end if;
    insert into public.offline_customers(id,data) values(customer_id,next_data);
  else
    if customer_id is null then raise exception 'Customer ID required'; end if;
    select * into customer_row from public.offline_customers where id=customer_id for update;
    if not found then raise exception 'Customer not found'; end if;
    previous := customer_row.data;
    if expected is not null and expected is distinct from coalesce(previous->>'profileRevision','0') then
      raise exception 'Customer changed; reload before saving';
    end if;
    if action_name='update' then
      updates := p_request->'updates';
      if jsonb_typeof(updates) is distinct from 'object' or updates='{}'::jsonb then raise exception 'Customer updates are required'; end if;
      if exists(select 1 from jsonb_object_keys(updates) k where k not in ('name','phone','address','birthday','isVIP','createdFromStore')) then
        raise exception 'Unsupported customer profile field';
      end if;
      if updates ? 'name' and nullif(trim(updates->>'name'),'') is null then raise exception 'Customer name is required'; end if;
      if updates ? 'phone' and public.offline_customer_phone(updates->>'phone')<>'' then
        perform pg_advisory_xact_lock(hashtextextended('offline-customer-phone:'||
          public.offline_customer_phone(updates->>'phone'),0));
        select id into duplicate_id from public.offline_customers
        where id<>customer_id and public.offline_customer_phone(coalesce(data->>'phone',data->>'customerPhone'))=
          public.offline_customer_phone(updates->>'phone') limit 1 for update;
        if duplicate_id is not null and p_request->'acknowledgeDuplicatePhone' is distinct from 'true'::jsonb then
          raise exception 'duplicate_phone: Confirm the duplicate phone number to continue; no customers are merged';
        end if;
      end if;
      next_data := previous || updates || jsonb_build_object('profileRevision',coalesce((previous->>'profileRevision')::bigint,0)+1,
        'customerRevision',coalesce((previous->>'profileRevision')::bigint,0)+1,'revision',coalesce((previous->>'profileRevision')::bigint,0)+1,
        'updatedAt',now());
      update public.offline_customers set data=next_data where id=customer_id;
    elsif action_name='measurement' then
      if p_request->'confirmed' is distinct from 'true'::jsonb
        or jsonb_typeof(p_request->'measurements') is distinct from 'object'
        or p_request->>'measurementUnit' not in ('in','cm')
        or nullif(trim(p_request->>'garmentType'),'') is null
        or jsonb_typeof(p_request->'measurementPhotos') is distinct from 'array' then
        raise exception 'Confirmed measurements, units, garment type and photos are required';
      end if;
      if p_request->'measurements'='{}'::jsonb or jsonb_array_length(p_request->'measurementPhotos')>4
        or exists(select 1 from jsonb_each(p_request->'measurements') where jsonb_typeof(value)<>'string')
          or not exists(select 1 from jsonb_each_text(p_request->'measurements') where nullif(trim(value),'') is not null)
          or exists(select 1 from jsonb_array_elements(p_request->'measurementPhotos') p where jsonb_typeof(p)<>'string' or length(p#>>'{}')>2000000) then
        raise exception 'Invalid measurement fields or photos';
      end if;
      record_data := jsonb_build_object('id',request_id,'garmentType',p_request->>'garmentType','measurements',p_request->'measurements',
        'measurementUnit',p_request->>'measurementUnit','measurementPhotos',p_request->'measurementPhotos',
        'confirmed',true,'measurementsConfirmed',true,'confirmedAt',now(),'createdAt',now(),'createdBy',p_actor,
        'requestId',request_id,'orderId','','jobId','');
      next_data := previous || jsonb_build_object('measurements',p_request->'measurements',
        'measurementsByGarment',coalesce(previous->'measurementsByGarment','{}'::jsonb)||
          jsonb_build_object(p_request->>'garmentType',p_request->'measurements'),
        'measurementProfilesByGarment',coalesce(previous->'measurementProfilesByGarment','{}'::jsonb)||
          jsonb_build_object(p_request->>'garmentType',record_data),
        'latestMeasurementProfile',record_data,'measurementHistory',
        coalesce(previous->'measurementHistory','[]'::jsonb)||jsonb_build_array(record_data),
        'profileRevision',coalesce((previous->>'profileRevision')::bigint,0)+1,
        'customerRevision',coalesce((previous->>'profileRevision')::bigint,0)+1,'revision',coalesce((previous->>'profileRevision')::bigint,0)+1,
        'updatedAt',now());
      update public.offline_customers set data=next_data where id=customer_id;
    else
      if p_role not in ('admin','owner') then raise exception 'Only administrators can link historical bills'; end if;
      if nullif(trim(p_request->>'reason'),'') is null then raise exception 'Reason required for manual customer link'; end if;
      select data into order_data from public.offline_orders where id=order_id for update;
      if order_data is null then raise exception 'Order not found'; end if;
      if order_data->>'customerId' is not null and order_data->>'customerId'<>customer_id then raise exception 'Order already belongs to another customer'; end if;
      perform set_config('poshakh.unified_order',order_id,true);
      update public.offline_orders set data=order_data||jsonb_build_object('customerId',customer_id) where id=order_id;
      perform set_config('poshakh.unified_order','',true);
      next_data := jsonb_build_object('customerId',customer_id,'orderId',order_id,'reason',trim(p_request->>'reason'));
      insert into public.offline_order_changes(request_id,order_id,action,actor,role,request,before_data,after_data)
        values(request_id,order_id,'customer_link',p_actor,p_role,p_request,order_data,order_data||jsonb_build_object('customerId',customer_id));
    end if;
  end if;
  insert into public.offline_customer_audit(request_id,customer_id,action,actor,role,request,before_data,after_data)
    values(request_id,customer_id,action_name,p_actor,p_role,p_request,previous,next_data);
  return jsonb_build_object('customer',case when action_name='link' then null else next_data end,
    'customerId',customer_id,'orderId',case when action_name='link' then order_id else null end);
end;
$$;
revoke all on function public.manage_offline_customer(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.manage_offline_customer(jsonb,text,text) to service_role;

alter function public.edit_unified_offline_order(jsonb,text,text)
  rename to edit_unified_offline_order_before_customer_tailoring;
create function public.edit_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  order_id text := (p_request->>'orderId')::uuid::text;
  previous jsonb;
  kind text;
  job jsonb;
  old_job jsonb;
  source_order jsonb;
  source_id text;
  source_line_id text;
  customer_id text;
  store_id text;
  result jsonb;
begin
  select data into previous from public.offline_orders where id=order_id;
  kind := previous->>'billKind';
  if kind='product' and (jsonb_array_length(coalesce(p_request->'garments','[]'::jsonb))>0
      or exists(select 1 from jsonb_array_elements(coalesce(p_request->'items','[]'::jsonb)) i
        where jsonb_array_length(coalesce(i->'jobs','[]'::jsonb))>0)) then
    raise exception 'Product bill corrections cannot add tailoring jobs';
  end if;
  if kind='tailoring' and jsonb_array_length(coalesce(p_request->'items','[]'::jsonb))>0 then
    raise exception 'Tailoring bill corrections cannot add stock items';
  end if;
  if kind='tailoring' then
    customer_id := coalesce(nullif(p_request->>'customerId',''),previous->>'customerId');
    store_id := previous->>'storeId';
    for job in select value from jsonb_array_elements(coalesce(p_request->'garments','[]'::jsonb)) loop
      select value into old_job from jsonb_array_elements(coalesce(previous->'garments','[]'::jsonb))
        where value->>'id'=job->>'id';
      source_id := coalesce(nullif(job->>'sourceOrderId',''),old_job->>'sourceOrderId');
      source_line_id := coalesce(nullif(job->>'sourceLineId',''),old_job->>'sourceLineId');
      if (source_id is null)<>(source_line_id is null) then raise exception 'Material reference requires both source order and line IDs'; end if;
      if source_id is not null then
        select data into source_order from public.offline_orders where id=source_id;
        if source_order is null or source_order->>'customerId' is distinct from customer_id
          or source_order->>'storeId' is distinct from store_id
          or source_order->'unifiedCheckout' is distinct from 'true'::jsonb
          or source_order->>'status'='Cancelled'
          or jsonb_array_length(coalesce(source_order->'items','[]'::jsonb))=0
          or coalesce(source_order->>'billKind','legacy') not in ('product','legacy')
          or not exists(select 1 from jsonb_array_elements(source_order->'items') i where i->>'id'=source_line_id) then
          raise exception 'Material reference must resolve to a purchased line for this customer at this store';
        end if;
      end if;
    end loop;
  end if;
  result := public.edit_unified_offline_order_before_customer_tailoring(p_request,p_actor,p_role);
  return result;
end;
$$;
revoke all on function public.edit_unified_offline_order_before_customer_tailoring(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.edit_unified_offline_order(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.edit_unified_offline_order(jsonb,text,text) to service_role;

create function public.allocate_offline_customer_payment(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  customer_id text := p_request->>'customerId';
  amount numeric := (p_request->>'amount')::numeric;
  payment_mode text := nullif(trim(p_request->>'paymentMode'),'');
  allocation jsonb;
  allocation_amount numeric;
  order_id text;
  prior jsonb;
  updated jsonb;
  expected text;
  component_id uuid;
  part text;
  orders jsonb := '[]'::jsonb;
  saved public.offline_customer_audit%rowtype;
  before_data jsonb;
  after_data jsonb;
begin
  if p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Payment access required'; end if;
  if request_id is null or customer_id is null or nullif(trim(p_actor),'') is null
    or payment_mode is null or jsonb_typeof(p_request->'amount') is distinct from 'number'
    or jsonb_typeof(p_request->'allocations') is distinct from 'array'
    or jsonb_array_length(p_request->'allocations') not between 1 and 100
    or amount<=0 or amount<>round(amount,2) or amount::text in ('NaN','Infinity','-Infinity') then
    raise exception 'Valid payment amount, mode and bill allocations are required';
  end if;
  if exists(select 1 from jsonb_array_elements(p_request->'allocations') a
    where jsonb_typeof(a)<>'object' or coalesce(a->>'orderId','')='' or jsonb_typeof(a->'amount') is distinct from 'number'
      or (a->>'amount')::numeric<=0 or (a->>'amount')::numeric<>round((a->>'amount')::numeric,2)
      or ((a ? 'expectedRevision') and jsonb_typeof(a->'expectedRevision') not in ('string','number'))) then
    raise exception 'Invalid bill payment allocation';
  end if;
  if exists(select a->>'orderId' from jsonb_array_elements(p_request->'allocations') a group by 1 having count(*)>1) then
    raise exception 'A bill may appear only once in a payment allocation';
  end if;
  if (select sum((a->>'amount')::numeric) from jsonb_array_elements(p_request->'allocations') a)<>amount then
    raise exception 'Bill allocations must equal the received payment amount';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-customer-request:'||request_id,0));
  select * into saved from public.offline_customer_audit where offline_customer_audit.request_id=request_id;
  if found then
    if saved.request is distinct from p_request then raise exception 'Request ID belongs to another customer payment'; end if;
    return saved.after_data;
  end if;
  select data into before_data from public.offline_customers where id=customer_id for update;
  if before_data is null then raise exception 'Customer not found'; end if;
  for order_id in select a->>'orderId' from jsonb_array_elements(p_request->'allocations') a order by 1 loop
    perform 1 from public.offline_orders where id=order_id for update;
    if not found then raise exception 'Allocated bill not found'; end if;
  end loop;
  for allocation in select value from jsonb_array_elements(p_request->'allocations') loop
    order_id := allocation->>'orderId';
    select data into prior from public.offline_orders where id=order_id for update;
    if prior->>'customerId' is distinct from customer_id then raise exception 'Every bill must belong to this customer'; end if;
    if prior->>'status'='Cancelled' then raise exception 'Cancelled bills cannot receive payment'; end if;
    if prior->'unifiedCheckout' is distinct from 'true'::jsonb then
      raise exception 'Payment allocation supports unified bills only; use the historical bill payment workflow';
    end if;
    allocation_amount := (allocation->>'amount')::numeric;
    if allocation_amount>coalesce((prior->>'balanceDue')::numeric,
      (prior->>'totalBill')::numeric-coalesce((prior->>'advancePaid')::numeric,0)) then
      raise exception 'Allocation exceeds the bill balance';
    end if;
    expected := coalesce(allocation->>'expectedRevision',prior->>'checkoutRevision',prior->>'updatedAt');
    if expected is null then raise exception 'Bill revision is missing'; end if;
    part := substr(md5(request_id::text||':'||order_id),1,8)||'-'||substr(md5(request_id::text||':'||order_id),9,4)||'-4'||
      substr(md5(request_id::text||':'||order_id),14,3)||'-8'||substr(md5(request_id::text||':'||order_id),18,3)||'-'||substr(md5(request_id::text||':'||order_id),21,12);
    component_id := part::uuid;
    updated := public.update_unified_offline_order(jsonb_build_object('action','payment','requestId',component_id,
      'orderId',order_id,'expectedRevision',expected,
      'advancePaid',coalesce((prior->>'advancePaid')::numeric,(prior->>'paidAmount')::numeric,0)+allocation_amount,
      'paymentMode',payment_mode),p_actor,p_role);
    orders := orders||jsonb_build_array(updated||jsonb_build_object('id',order_id,'allocatedAmount',allocation_amount));
  end loop;
  after_data := jsonb_build_object('payment',jsonb_build_object('requestId',request_id,'customerId',customer_id,
    'amount',amount,'paymentMode',payment_mode,'allocations',p_request->'allocations','receivedAt',clock_timestamp()),
    'orders',orders);
  insert into public.offline_customer_audit(request_id,customer_id,action,actor,role,request,before_data,after_data)
    values(request_id,customer_id,'payment',p_actor,p_role,p_request,before_data,after_data);
  return after_data;
end;
$$;
revoke all on function public.allocate_offline_customer_payment(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.allocate_offline_customer_payment(jsonb,text,text) to service_role;

alter function public.update_unified_offline_order(jsonb,text,text)
  rename to update_unified_offline_order_before_customer_tailoring;
create function public.update_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  order_id text := (p_request->>'orderId')::uuid::text;
  previous jsonb;
  result jsonb;
  action_name text := coalesce(p_request->>'action','fulfillment');
begin
  if action_name='fulfillment' then
    select data into previous from public.offline_orders where id=order_id;
    if previous->>'billKind'='tailoring' and jsonb_typeof(p_request->'fulfillment')='array'
      and jsonb_array_length(p_request->'fulfillment')>0 then
      raise exception 'Use the tailoring stage actions for this bill; generic fulfillment cannot bypass QC';
    end if;
  end if;
  result := public.update_unified_offline_order_before_customer_tailoring(p_request,p_actor,p_role);
  return result;
end;
$$;
revoke all on function public.update_unified_offline_order_before_customer_tailoring(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.update_unified_offline_order(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.update_unified_offline_order(jsonb,text,text) to service_role;

create function public.manage_offline_tailoring_job(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  order_id text := p_request->>'orderId';
  job_id text := p_request->>'jobId';
  request_id uuid := (p_request->>'requestId')::uuid;
  action_name text := p_request->>'action';
  previous jsonb;
  result jsonb;
  legacy_job jsonb;
  legacy_job_id text;
  job jsonb;
  next_job jsonb;
  history jsonb;
  stage text;
  next_stage text;
  tailor text := nullif(trim(p_request->>'tailorName'),'');
  reason text := nullif(trim(p_request->>'reason'),'');
  photos jsonb := coalesce(p_request->'photos','[]'::jsonb);
  entry jsonb;
  saved public.offline_tailoring_actions%rowtype;
  old_status text;
  next_status text;
  revision text := p_request->>'expectedRevision';
begin
  if p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Tailoring management access required'; end if;
  if action_name not in ('assign','send','receive','qc','ready','deliver','rework')
    or request_id is null or nullif(trim(order_id),'') is null or length(order_id)>200
    or nullif(trim(job_id),'') is null or length(job_id)>200 or nullif(trim(p_actor),'') is null then
    raise exception 'Valid tailoring action, order, job and request IDs required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-tailoring-request:'||request_id,0));
  select * into saved from public.offline_tailoring_actions where offline_tailoring_actions.request_id=request_id;
  if found then
    if saved.request is distinct from p_request then raise exception 'Request ID belongs to another tailoring action'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(order_id,0));
  select data into previous from public.offline_orders where id=order_id for update;
  if previous is null then raise exception 'Order not found'; end if;
  if jsonb_typeof(previous->'garments') is distinct from 'array' or jsonb_array_length(coalesce(previous->'garments','[]'::jsonb))=0 then
    if nullif(trim(previous->>'garmentType'),'') is null then raise exception 'Order has no tailoring jobs'; end if;
    legacy_job_id := substr(md5(order_id||':legacy-job:1'),1,8)||'-'||substr(md5(order_id||':legacy-job:1'),9,4)||'-'||
      substr(md5(order_id||':legacy-job:1'),13,4)||'-'||substr(md5(order_id||':legacy-job:1'),17,4)||'-'||substr(md5(order_id||':legacy-job:1'),21,12);
    legacy_job := jsonb_strip_nulls(jsonb_build_object('id',legacy_job_id,'type',previous->>'garmentType',
      'quantity',coalesce(nullif(previous->>'quantity','')::numeric,1),
      'serviceCharge',coalesce(nullif(previous->>'serviceCharge','')::numeric,0),
      'addonCharges',coalesce(nullif(previous->>'addonCharges','')::numeric,0),
      'addons',coalesce(previous->'addons','[]'::jsonb),'instructions',coalesce(previous->>'instructions',''),
      'dueDate',coalesce(previous->>'dueDate',to_char(now()::date,'YYYY-MM-DD')),
      'designPhotos',coalesce(previous->'designPhotos','[]'::jsonb),
      'measurementPhotos',coalesce(previous->'measurementPhotos','[]'::jsonb),
      'measurements',case when jsonb_typeof(previous->'measurements')='object' then previous->'measurements' else '{}'::jsonb end,
      'measurementUnit',case when previous->>'measurementUnit' in ('in','cm') then previous->>'measurementUnit' else 'in' end,
      'measurementsConfirmed',coalesce(previous->'measurementsConfirmed','false'::jsonb),
      'status',coalesce(previous->>'garmentStatus',previous->>'status'),
      'tailorName',previous->>'tailorName','sentToTailor',previous->'sentToTailor'));
    previous := previous||jsonb_build_object('garments',jsonb_build_array(legacy_job));
  end if;
  if previous->>'status'='Cancelled' then raise exception 'Cancelled orders are read-only'; end if;
  if revision is null or (coalesce(previous->>'updatedAt',previous->>'createdAt') is distinct from revision
    and previous->>'checkoutRevision' is distinct from revision) then
    raise exception 'Order changed; reload before saving';
  end if;
  select value into job from jsonb_array_elements(coalesce(previous->'garments','[]')) with ordinality entries(value,ordinality)
    where value->>'id'=job_id or (nullif(value->>'id','') is null and job_id=
      (select substr(hash,1,8)||'-'||substr(hash,9,4)||'-'||substr(hash,13,4)||'-'||substr(hash,17,4)||'-'||substr(hash,21,12)
       from (select md5(order_id||':legacy-job:'||ordinality::text) hash) stable));
  if job is null then raise exception 'Tailoring job not found'; end if;
  stage := coalesce(job->>'tailoringStage',case
    when job->>'status'='Delivered' or exists(select 1 from jsonb_array_elements(coalesce(previous->'fulfillment','[]')) f
      where f->>'lineId'=job_id and f->>'status'='Delivered') or coalesce(previous->'qualityChecks'->job_id ? 'delivered',false) then 'Delivered'
    when job->>'status'='Ready' or coalesce(previous->'qualityChecks'->job_id ? 'ready',false) then 'Ready'
    when coalesce(previous->'qualityChecks'->job_id ? 'trial',false) then 'QC'
    when coalesce(previous->'qualityChecks'->job_id ? 'received',false) then 'Received from tailor'
    when (job ? 'sentToTailor' and job->'sentToTailor'<>'null'::jsonb) or job->>'status'='Sent to tailor' then 'Sent to tailor'
    when nullif(job->>'tailorName','') is not null then 'Assigned'
    when job->>'status' in ('In Progress','in_progress') then 'Assigned'
    else 'Taken' end);
  next_stage := case action_name
    when 'assign' then 'Assigned' when 'send' then 'Sent to tailor' when 'receive' then 'Received from tailor'
    when 'qc' then case when p_request->'passed'='true'::jsonb then 'QC' else 'Rework' end
    when 'ready' then 'Ready' when 'deliver' then 'Delivered' when 'rework' then 'Rework' end;
  if action_name='assign' and (stage<>'Taken' or tailor is null or length(tailor)>120) then raise exception 'Assign a named tailor to a taken job'; end if;
  if action_name='send' and stage not in ('Assigned','Rework') then raise exception 'Only assigned or rework jobs can be sent'; end if;
  if action_name='send' and (job->'measurementsConfirmed' is distinct from 'true'::jsonb or job->'measurements'='{}'::jsonb) then
    raise exception 'Confirmed measurements are required before sending to tailor';
  end if;
  if action_name='receive' and stage<>'Sent to tailor' then raise exception 'Job must be sent to a tailor before receipt'; end if;
  if action_name='qc' and stage<>'Received from tailor' then raise exception 'Job must be received before QC'; end if;
  if action_name='qc' and p_request->'passed' is distinct from 'true'::jsonb and reason is null then raise exception 'Failed QC requires a reason'; end if;
  if action_name='ready' and stage<>'QC' then raise exception 'A passed QC is required before ready'; end if;
  if action_name='deliver' and stage<>'Ready' then raise exception 'Only ready jobs can be delivered'; end if;
  if action_name='deliver' and coalesce((previous->>'balanceDue')::numeric,0)>0 then raise exception 'Full bill payment required before delivery'; end if;
  if action_name='rework' and (stage not in ('QC','Rework') or reason is null) then raise exception 'Rework requires failed QC and a reason'; end if;
  if action_name in ('qc','ready','deliver') then
    if jsonb_typeof(photos) is distinct from 'array' or jsonb_array_length(photos)>4
      or (action_name in ('qc','deliver') and jsonb_array_length(photos)=0) then raise exception 'QC evidence photos are required'; end if;
    for entry in select value from jsonb_array_elements(photos) loop
      if jsonb_typeof(entry)<>'string' or length(entry#>>'{}')>2000000
        or (entry#>>'{}') !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'Invalid QC photo'; end if;
    end loop;
  elsif jsonb_array_length(photos)>0 then raise exception 'Photos are only accepted for QC, ready or delivery actions'; end if;
  if action_name='qc' and p_request->'passed' is distinct from 'true'::jsonb and p_request->'passed' is distinct from 'false'::jsonb then
    raise exception 'QC outcome must be true or false';
  end if;
  if action_name in ('receive','ready','deliver') and action_name<>'ready' and action_name<>'deliver' and jsonb_array_length(photos)>0 then
    raise exception 'Use QC action to attach evidence';
  end if;
  old_status := job->>'status';
  next_status := case when action_name='ready' then 'Ready' when action_name='deliver' then 'Delivered' else old_status end;
  history := coalesce(job->'tailoringHistory','[]'::jsonb);
  entry := jsonb_build_object('stage',next_stage,'action',action_name,'at',clock_timestamp(),'actor',p_actor,
    'tailorName',case when action_name='assign' then coalesce(tailor,job->>'tailorName') else job->>'tailorName' end,
    'tailorId',case when action_name='assign' then coalesce(p_request->>'tailorId',job->>'tailorId') else job->>'tailorId' end,
    'photos',photos,'reason',reason,'requestId',request_id);
  next_job := job || jsonb_build_object('id',job_id,'tailoringStage',next_stage,'tailoringHistory',history||jsonb_build_array(entry),
    'tailorName',case when action_name='assign' then coalesce(tailor,job->>'tailorName') else job->>'tailorName' end,
    'tailorId',case when action_name='assign' then coalesce(p_request->>'tailorId',job->>'tailorId') else job->>'tailorId' end,
    'sentToTailor',case when action_name='send' then jsonb_build_object('sentAt',clock_timestamp(),'sentBy',p_actor) else job->'sentToTailor' end,
    'status',next_status);
  result := jsonb_set(previous,'{garments}',(select jsonb_agg(case when value->>'id'=job_id
    or (nullif(value->>'id','') is null and job_id=
      (select substr(hash,1,8)||'-'||substr(hash,9,4)||'-'||substr(hash,13,4)||'-'||substr(hash,17,4)||'-'||substr(hash,21,12)
       from (select md5(order_id||':legacy-job:'||ordinality::text) hash) stable)) then next_job else value end order by ordinality)
    from jsonb_array_elements(previous->'garments') with ordinality entries(value,ordinality)));
  result := result || jsonb_build_object('updatedAt',clock_timestamp(),'checkoutRevision',coalesce((previous->>'checkoutRevision')::bigint,0)+1);
  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=result where id=order_id;
  perform set_config('poshakh.unified_order','',true);
  insert into public.offline_tailoring_actions(request_id,order_id,job_id,action,actor,role,request,before_data,after_data)
    values(request_id,order_id,job_id,action_name,p_actor,p_role,p_request,job,result);
  insert into public.offline_order_changes(request_id,order_id,action,actor,role,request,before_data,after_data)
    values(request_id,order_id,'tailoring_'||action_name,p_actor,p_role,p_request,previous,result);
  return result;
end;
$$;
revoke all on function public.manage_offline_tailoring_job(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.manage_offline_tailoring_job(jsonb,text,text) to service_role;

create or replace function public.offline_order_cache_list_data()
returns trigger language plpgsql set search_path=public as $$
declare job_entry record; stage_entry record; summary jsonb; job_summary jsonb;
begin
  new.list_data := coalesce(new.data,'{}') - array['trialImages','qcImages','paymentProofs','qualityChecks'];
  if jsonb_typeof(new.data->'garments')='array' then
    new.list_data := new.list_data || jsonb_build_object('garments',
      (select coalesce(jsonb_agg(
        (value-array['designPhotos','measurementPhotos','fabricPhotoUrl','customerFabricPhotos']) ||
        case when jsonb_typeof(value->'tailoringHistory')='array' then jsonb_build_object('tailoringHistory',
          (select coalesce(jsonb_agg(history_event-'photos'),'[]'::jsonb)
            from jsonb_array_elements(value->'tailoringHistory') history_event))
          else '{}'::jsonb end),'[]'::jsonb)
        from jsonb_array_elements(new.data->'garments')),
      'items',(select coalesce(jsonb_agg(value-array['imageUrl','fabricPhotoUrl']),'[]')
        from jsonb_array_elements(coalesce(new.data->'items','[]'::jsonb))));
  end if;
  if new.data->'unifiedCheckout'='true'::jsonb then
    new.list_data := new.list_data || jsonb_build_object('items',
      (select coalesce(jsonb_agg(value-array['imageUrl','fabricPhotoUrl']),'[]')
        from jsonb_array_elements(new.data->'items')));
    summary := '{}';
    for job_entry in select * from jsonb_each(coalesce(new.data->'qualityChecks','{}')) loop
      job_summary := '{}';
      for stage_entry in select * from jsonb_each(job_entry.value) loop
        job_summary := job_summary || jsonb_build_object(stage_entry.key,
          case when jsonb_typeof(stage_entry.value)='object' then stage_entry.value-'photos' else stage_entry.value end);
      end loop;
      summary := summary || jsonb_build_object(job_entry.key,job_summary);
    end loop;
    new.list_data := new.list_data || jsonb_build_object('qualityChecks',summary);
  end if;
  return new;
end;
$$;

commit;
