begin;
set local lock_timeout = '5s';
lock table public.offline_orders,public.offline_order_changes in share row exclusive mode;
create index if not exists offline_order_changes_order_history_idx
  on public.offline_order_changes(order_id,created_at,request_id);

create function public.offline_business_date(p_value jsonb) returns text
language plpgsql immutable set search_path=public as $$
declare result text;
begin
  if jsonb_typeof(p_value) is distinct from 'string'
    or (p_value #>> '{}') !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$' then
    raise exception 'Order date must be a real YYYY-MM-DD date';
  end if;
  result := p_value #>> '{}';
  if to_char(result::date,'YYYY-MM-DD') is distinct from result then
    raise exception 'Order date must be a real YYYY-MM-DD date';
  end if;
  return result;
exception when datetime_field_overflow or invalid_datetime_format then
  raise exception 'Order date must be a real YYYY-MM-DD date';
end;
$$;

-- advancePaid is already net of partial correction refunds. Cancellation keeps
-- the old advance for display, but its actual net receipts are zero.
create function public.offline_order_net_paid(p_data jsonb) returns numeric
language sql immutable set search_path=public as $$
  select case when p_data->>'status'='Cancelled' then 0
    else coalesce(nullif(p_data->>'advancePaid','')::numeric,
      nullif(p_data->>'paidAmount','')::numeric,0) end;
$$;

create function public.offline_order_creation_time(p_data jsonb,p_created_at timestamptz)
returns timestamptz language plpgsql stable set search_path=public as $$
declare result timestamptz;
begin
  if nullif(p_data->>'createdAt','') is null then return p_created_at; end if;
  result := (p_data->>'createdAt')::timestamptz;
  if not isfinite(result) then return p_created_at; end if;
  return result;
exception when datetime_field_overflow or invalid_datetime_format then
  return p_created_at;
end;
$$;

create function public.offline_order_historical_receipts(p_order_id text,p_data jsonb,p_created_at timestamptz)
returns jsonb language plpgsql stable set search_path=public as $$
declare
  change public.offline_order_changes%rowtype;
  receipts jsonb := '[]'; balance numeric := 0;
  before_paid numeric; after_paid numeric; delta numeric; refund numeric; recorded_refund numeric;
  creation_time timestamptz := public.offline_order_creation_time(p_data,p_created_at);
begin
  for change in select * from public.offline_order_changes where order_id=p_order_id
    order by created_at,request_id loop
    before_paid := public.offline_order_net_paid(change.before_data);
    after_paid := public.offline_order_net_paid(change.after_data);
    -- An opening snapshot is not proof that its balance was collected at creation.
    if before_paid<>balance then
      receipts := receipts || jsonb_build_array(jsonb_build_object('amount',before_paid-balance,'receivedAt',null));
    end if;
    delta := after_paid-before_paid;
    if delta<>0 then
      receipts := receipts || jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',
        case when (change.before_data is null or change.before_data='{}'::jsonb)
          and change.action in ('create','unified_checkout') then creation_time
          else change.created_at end));
    end if;
    balance := after_paid;
  end loop;
  delta := public.offline_order_net_paid(p_data)-balance;
  if delta<>0 then
    receipts := receipts || jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',null));
  end if;
  -- Preserve known but undated refunds too, without attributing them to a sale day.
  select coalesce(sum(-(value->>'amount')::numeric),0) into recorded_refund
    from jsonb_array_elements(receipts) where (value->>'amount')::numeric<0;
  refund := greatest(coalesce(nullif(p_data->>'refundedAmount','')::numeric,0),
    case when p_data->>'status'='Cancelled' then coalesce(nullif(p_data->>'advancePaid','')::numeric,
      nullif(p_data->>'paidAmount','')::numeric,0) else 0 end)-recorded_refund;
  if refund>0 then
    receipts := receipts || jsonb_build_array(jsonb_build_object('amount',refund,'receivedAt',null),
      jsonb_build_object('amount',-refund,'receivedAt',null));
  end if;
  return receipts;
end;
$$;

-- Existing guards remain active during the backfill. No inventory or payments
-- are changed; only reporting metadata is added.
create or replace function public.sync_order_customer_measurements()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='UPDATE' and new.data-array['orderDate','paymentReceipts']
    is not distinct from old.data-array['orderDate','paymentReceipts'] then return new; end if;
  perform public.sync_confirmed_customer_measurements(new.data || jsonb_build_object('id',new.id,'updatedAt',clock_timestamp()),
    case when tg_op='UPDATE' then old.data else null end);
  return new;
end;
$$;
create or replace function public.guard_offline_cancellation() returns trigger
language plpgsql set search_path=public as $$
begin
  if current_setting('poshakh.business_date_backfill',true)=old.id
    and new.data-array['orderDate','paymentReceipts'] is not distinct from old.data-array['orderDate','paymentReceipts']
    and new.created_at is not distinct from old.created_at then return new; end if;
  if old.data->>'status'='Cancelled' then raise exception 'Cancelled bills are read-only'; end if;
  if new.data->>'status'='Cancelled' and current_setting('poshakh.cancelling_order',true) is distinct from old.id then
    raise exception 'Use Cancel order to reverse stock and finance together';
  end if;
  return new;
end;
$$;
do $$
declare row_data record; enriched jsonb; prior_guard text := current_setting('poshakh.unified_order',true);
begin
  for row_data in select id,data,list_data,created_at from public.offline_orders for update loop
    perform set_config('poshakh.unified_order',row_data.id,true);
    perform set_config('poshakh.business_date_backfill',row_data.id,true);
    update public.offline_orders set data=row_data.data || jsonb_build_object(
      'orderDate',to_char(public.offline_order_creation_time(row_data.data,row_data.created_at)
        at time zone 'Asia/Kolkata','YYYY-MM-DD'),
      'paymentReceipts',public.offline_order_historical_receipts(row_data.id,row_data.data,row_data.created_at))
      where id=row_data.id returning data into enriched;
    -- Installed cache functions may reshape old proof snapshots. Preserve the
    -- exact pre-migration cache; this update does not fire update-of-data hooks.
    update public.offline_orders set list_data=case when row_data.list_data is null then null
      else row_data.list_data || jsonb_build_object('orderDate',enriched->'orderDate',
        'paymentReceipts',enriched->'paymentReceipts') end where id=row_data.id;
  end loop;
  perform set_config('poshakh.unified_order',coalesce(prior_guard,''),true);
  perform set_config('poshakh.business_date_backfill','',true);
end;
$$;
create or replace function public.guard_offline_cancellation() returns trigger
language plpgsql set search_path=public as $$
begin
  if old.data->>'status'='Cancelled' then raise exception 'Cancelled bills are read-only'; end if;
  if new.data->>'status'='Cancelled' and current_setting('poshakh.cancelling_order',true) is distinct from old.id then
    raise exception 'Use Cancel order to reverse stock and finance together';
  end if;
  return new;
end;
$$;

create function public.guard_offline_order_business_dates() returns trigger
language plpgsql set search_path=public as $$
declare
  requested jsonb := nullif(current_setting('poshakh.order_business_date',true),'')::jsonb;
  receipts jsonb; delta numeric;
begin
  if tg_op='INSERT' then
    new.data := new.data || jsonb_build_object('createdAt',new.created_at);
    receipts := '[]';
    delta := public.offline_order_net_paid(new.data);
    if delta<>0 then
      receipts := jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',new.created_at));
    end if;
    new.data := new.data || jsonb_build_object('orderDate',
      to_char(new.created_at at time zone 'Asia/Kolkata','YYYY-MM-DD'));
  else
    new.created_at := old.created_at;
    new.data := new.data || jsonb_build_object('createdAt',coalesce(old.data->'createdAt',to_jsonb(old.created_at)));
    receipts := old.data->'paymentReceipts';
    if jsonb_typeof(receipts) is distinct from 'array' then
      receipts := public.offline_order_historical_receipts(old.id,old.data,old.created_at);
    end if;
    delta := public.offline_order_net_paid(new.data)-public.offline_order_net_paid(old.data);
    if delta<>0 then
      receipts := receipts || jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',clock_timestamp()));
    end if;
    new.data := new.data || jsonb_build_object('orderDate',coalesce(old.data->>'orderDate',
      to_char(public.offline_order_creation_time(old.data,old.created_at) at time zone 'Asia/Kolkata','YYYY-MM-DD')));
  end if;
  if requested->>'id'=new.id then
    new.data := new.data || jsonb_build_object('orderDate',public.offline_business_date(requested->'date'));
  end if;
  -- Caller-supplied receipts and timestamps never become authoritative history.
  new.data := new.data || jsonb_build_object('paymentReceipts',receipts);
  return new;
end;
$$;
create trigger a_offline_order_business_dates before insert or update on public.offline_orders
for each row execute function public.guard_offline_order_business_dates();

create function public.offline_order_audit_final_state() returns trigger
language plpgsql set search_path=public as $$
declare persisted jsonb;
begin
  select data into persisted from public.offline_orders where id=new.order_id;
  if persisted is not null then new.after_data := persisted; end if;
  return new;
end;
$$;
create trigger offline_order_audit_final_state before insert or update of after_data on public.offline_order_changes
for each row execute function public.offline_order_audit_final_state();

alter function public.unified_offline_checkout(jsonb,text,text) rename to unified_offline_checkout_before_business_dates;
create function public.unified_offline_checkout(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  request_data jsonb := jsonb_build_object('checkout',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype; result jsonb;
  prior_date text := current_setting('poshakh.order_business_date',true);
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline checkout access required'; end if;
  if p_request ? 'orderDate' then perform public.offline_business_date(p_request->'orderDate'); end if;
  if p_request ?| array['paymentReceipts','createdAt'] then raise exception 'Receipt history and creation time are server managed'; end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different checkout'; end if;
    return saved.after_data;
  end if;
  perform set_config('poshakh.order_business_date',case when p_request ? 'orderDate'
    then jsonb_build_object('id',(p_request->>'orderId')::uuid::text,'date',p_request->'orderDate')::text else '' end,true);
  perform public.unified_offline_checkout_before_business_dates(p_request-'orderDate',p_actor,p_role);
  update public.offline_order_changes set request=request_data where offline_order_changes.request_id=request_id
    returning after_data into result;
  perform set_config('poshakh.order_business_date',coalesce(prior_date,''),true);
  return result;
end;
$$;

alter function public.edit_unified_offline_order(jsonb,text,text) rename to edit_unified_offline_order_before_business_dates;
create function public.edit_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  request_data jsonb := jsonb_build_object('unifiedEdit',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype; result jsonb;
  prior_date text := current_setting('poshakh.order_business_date',true);
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Only administrators can correct saved orders'; end if;
  if p_request ? 'orderDate' then perform public.offline_business_date(p_request->'orderDate'); end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform set_config('poshakh.order_business_date',case when p_request ? 'orderDate'
    then jsonb_build_object('id',(p_request->>'orderId')::uuid::text,'date',p_request->'orderDate')::text else '' end,true);
  perform public.edit_unified_offline_order_before_business_dates(p_request-'orderDate',p_actor,p_role);
  update public.offline_order_changes set request=request_data where offline_order_changes.request_id=request_id
    returning after_data into result;
  perform set_config('poshakh.order_business_date',coalesce(prior_date,''),true);
  return result;
end;
$$;

alter function public.save_offline_order(uuid,text,text,jsonb,text,text,text) rename to save_offline_order_before_business_dates;
create function public.save_offline_order(p_request_id uuid,p_order_id text,p_action text,p_updates jsonb,p_expected text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  request_data jsonb := jsonb_build_object('orderId',p_order_id,'action',p_action,'updates',p_updates,
    'expected',p_expected,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype; result jsonb;
  prior_date text := current_setting('poshakh.order_business_date',true);
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline order access required'; end if;
  if p_action='edit' and p_role not in ('admin','owner') then raise exception 'Only administrators can edit saved orders'; end if;
  if p_updates ? 'paymentReceipts' then raise exception 'Receipt history is server managed'; end if;
  if p_updates ? 'orderDate' then
    if p_action not in ('create','edit') then raise exception 'Only administrators can correct order details'; end if;
    perform public.offline_business_date(p_updates->'orderDate');
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||p_request_id,0));
  select * into saved from public.offline_order_changes where request_id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different order change'; end if;
    return saved.after_data;
  end if;
  perform set_config('poshakh.order_business_date',case when p_updates ? 'orderDate'
    then jsonb_build_object('id',p_order_id,'date',p_updates->'orderDate')::text else '' end,true);
  perform public.save_offline_order_before_business_dates(p_request_id,p_order_id,p_action,p_updates-'orderDate',p_expected,p_actor,p_role);
  update public.offline_order_changes set request=request_data where request_id=p_request_id returning after_data into result;
  perform set_config('poshakh.order_business_date',coalesce(prior_date,''),true);
  return result;
end;
$$;

-- Workflow routines retain their installed validation/idempotency. Return the
-- trigger-enriched audit snapshot, including payments and cancellation refunds.
alter function public.update_unified_offline_order(jsonb,text,text) rename to update_unified_offline_order_before_business_dates;
create function public.update_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare result jsonb;
begin
  if p_request ?| array['orderDate','paymentReceipts','createdAt'] then raise exception 'Use administrator correction for order dates; receipt history and creation time are server managed'; end if;
  perform public.update_unified_offline_order_before_business_dates(p_request,p_actor,p_role);
  select after_data into result from public.offline_order_changes where request_id=(p_request->>'requestId')::uuid;
  return result;
end;
$$;
create or replace function public.update_unified_offline_order_quality(p_request jsonb,p_actor text,p_role text)
returns jsonb language sql security definer set search_path=public as $$
  select public.update_unified_offline_order(p_request,p_actor,p_role);
$$;

alter function public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text) rename to cancel_offline_order_before_business_dates;
create function public.cancel_offline_order(p_request_id uuid,p_order_id text,p_expected text,p_reason text,
  p_stock_returned boolean,p_refund_confirmed boolean,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare result jsonb;
begin
  perform public.cancel_offline_order_before_business_dates(p_request_id,p_order_id,p_expected,p_reason,
    p_stock_returned,p_refund_confirmed,p_actor,p_role);
  select after_data into result from public.offline_order_changes where request_id=p_request_id;
  return result;
end;
$$;

revoke all on function public.offline_business_date(jsonb),public.offline_order_net_paid(jsonb),
  public.offline_order_creation_time(jsonb,timestamptz),public.offline_order_historical_receipts(text,jsonb,timestamptz),
  public.guard_offline_order_business_dates(),public.offline_order_audit_final_state()
  from public,anon,authenticated;
revoke all on function public.unified_offline_checkout_before_business_dates(jsonb,text,text),
  public.edit_unified_offline_order_before_business_dates(jsonb,text,text),
  public.save_offline_order_before_business_dates(uuid,text,text,jsonb,text,text,text),
  public.update_unified_offline_order_before_business_dates(jsonb,text,text),
  public.cancel_offline_order_before_business_dates(uuid,text,text,text,boolean,boolean,text,text)
  from public,anon,authenticated,service_role;
revoke all on function public.unified_offline_checkout(jsonb,text,text),
  public.edit_unified_offline_order(jsonb,text,text),public.save_offline_order(uuid,text,text,jsonb,text,text,text),
  public.update_unified_offline_order(jsonb,text,text),public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text)
  from public,anon,authenticated;
grant execute on function public.unified_offline_checkout(jsonb,text,text),
  public.edit_unified_offline_order(jsonb,text,text),public.save_offline_order(uuid,text,text,jsonb,text,text,text),
  public.update_unified_offline_order(jsonb,text,text),public.cancel_offline_order(uuid,text,text,text,boolean,boolean,text,text)
  to service_role;
-- The row trigger executes as the table writer, including service-role writes.
grant execute on function public.offline_business_date(jsonb),public.offline_order_net_paid(jsonb),
  public.offline_order_creation_time(jsonb,timestamptz),public.offline_order_historical_receipts(text,jsonb,timestamptz)
  to service_role;

commit;
