create or replace function public.manage_offline_customer(p_request jsonb,p_actor text,p_role text)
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
    return jsonb_build_object('customer',case when action_name='link' then null else saved.after_data end,
      'customerId',customer_id,'orderId',case when action_name='link' then order_id else null end);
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
      if duplicate_id is not null and p_request->'acknowledgeDuplicatePhone' is distinct from 'true'::jsonb then
        raise exception 'duplicate_phone: Confirm the duplicate phone number to continue; no customers are merged';
      end if;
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
