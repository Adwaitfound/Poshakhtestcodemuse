begin;
set local lock_timeout = '5s';
lock table public.offline_orders,public.offline_order_changes,public.offline_customers in share row exclusive mode;

create function public.offline_customer_address(p_value jsonb) returns text
language plpgsql immutable set search_path=public as $$
begin
  if jsonb_typeof(p_value) is distinct from 'string' or length(p_value #>> '{}')>1000 then
    raise exception 'Address must be a string of at most 1000 characters';
  end if;
  return p_value #>> '{}';
end;
$$;

-- Run after the underlying RPC's customer upsert but before cache/audit snapshots.
-- Omission keeps the bill's address only when it still belongs to that customer.
create function public.sync_unified_offline_customer_address() returns trigger
language plpgsql security definer set search_path=public as $$
declare
  requested jsonb := nullif(current_setting('poshakh.order_customer_address',true),'')::jsonb;
  customer_data jsonb; address_data jsonb;
begin
  if requested->>'id' is distinct from new.id then return new; end if;
  select data into customer_data from public.offline_customers where id=new.data->>'customerId' for update;
  if not found then raise exception 'Shared customer record was not found'; end if;
  if requested ? 'address' then
    perform public.offline_customer_address(requested->'address');
    address_data := requested->'address';
    update public.offline_customers set data=data || jsonb_build_object('address',address_data,'updatedAt',clock_timestamp())
      where id=new.data->>'customerId' and data->'address' is distinct from address_data;
  elsif tg_op='UPDATE' and old.data->>'customerId' is not distinct from new.data->>'customerId'
    and old.data ? 'address' then
    address_data := old.data->'address';
  else
    address_data := customer_data->'address';
  end if;
  new.data := new.data-'address';
  if address_data is not null then
    perform public.offline_customer_address(address_data);
    new.data := new.data || jsonb_build_object('address',address_data);
  end if;
  return new;
end;
$$;
create trigger b_offline_order_customer_address before insert or update of data on public.offline_orders
for each row execute function public.sync_unified_offline_customer_address();

alter function public.unified_offline_checkout(jsonb,text,text) rename to unified_offline_checkout_before_customer_address;
create function public.unified_offline_checkout(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  request_data jsonb := jsonb_build_object('checkout',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype; result jsonb;
  prior_address text := current_setting('poshakh.order_customer_address',true);
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline checkout access required'; end if;
  if p_request ? 'address' then perform public.offline_customer_address(p_request->'address'); end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to a different checkout'; end if;
    return saved.after_data;
  end if;
  perform set_config('poshakh.order_customer_address',(jsonb_build_object('id',(p_request->>'orderId')::uuid::text)
    || case when p_request ? 'address' then jsonb_build_object('address',p_request->'address') else '{}'::jsonb end)::text,true);
  perform public.unified_offline_checkout_before_customer_address(p_request-'address',p_actor,p_role);
  update public.offline_order_changes set request=request_data where offline_order_changes.request_id=request_id
    returning after_data into result;
  perform set_config('poshakh.order_customer_address',coalesce(prior_address,''),true);
  return result;
end;
$$;

alter function public.edit_unified_offline_order(jsonb,text,text) rename to edit_unified_offline_order_before_customer_address;
create function public.edit_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  request_data jsonb := jsonb_build_object('unifiedEdit',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype; result jsonb;
  prior_address text := current_setting('poshakh.order_customer_address',true);
begin
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Only administrators can correct saved orders'; end if;
  if p_request ? 'address' then perform public.offline_customer_address(p_request->'address'); end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform set_config('poshakh.order_customer_address',(jsonb_build_object('id',(p_request->>'orderId')::uuid::text)
    || case when p_request ? 'address' then jsonb_build_object('address',p_request->'address') else '{}'::jsonb end)::text,true);
  perform public.edit_unified_offline_order_before_customer_address(p_request-'address',p_actor,p_role);
  update public.offline_order_changes set request=request_data where offline_order_changes.request_id=request_id
    returning after_data into result;
  perform set_config('poshakh.order_customer_address',coalesce(prior_address,''),true);
  return result;
end;
$$;

revoke all on function public.offline_customer_address(jsonb),public.sync_unified_offline_customer_address()
  from public,anon,authenticated;
revoke all on function public.unified_offline_checkout_before_customer_address(jsonb,text,text),
  public.edit_unified_offline_order_before_customer_address(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.unified_offline_checkout(jsonb,text,text),
  public.edit_unified_offline_order(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.unified_offline_checkout(jsonb,text,text),
  public.edit_unified_offline_order(jsonb,text,text) to service_role;
notify pgrst, 'reload schema';
commit;
