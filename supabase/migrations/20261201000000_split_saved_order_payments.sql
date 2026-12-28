begin;
set local lock_timeout='5s';

alter function public.update_unified_offline_order_quality(jsonb,text,text)
  rename to update_unified_offline_order_quality_before_split_receipts;
create function public.update_unified_offline_order_quality(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  request_data jsonb := jsonb_build_object('unifiedUpdate',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype;
  parts jsonb := p_request->'paymentParts';
  entry jsonb; amount numeric; total numeric := 0; modes text[] := array[]::text[]; result jsonb; previous jsonb;
  prior_order text := current_setting('poshakh.split_order',true);
  prior_total text := current_setting('poshakh.split_total',true);
  prior_parts text := current_setting('poshakh.split_parts',true);
begin
  if parts is null then
    if p_request->>'action'='payment' and p_request->>'paymentMode'='Mixed' then
      raise exception 'Split payment amounts are required';
    end if;
    return public.update_unified_offline_order_quality_before_split_receipts(p_request,p_actor,p_role);
  end if;
  if p_request->>'action' is distinct from 'payment' or p_request->>'paymentMode' is distinct from 'Mixed'
    or jsonb_typeof(parts) is distinct from 'array' or jsonb_array_length(parts) not between 2 and 4 then
    raise exception 'Invalid split payment';
  end if;
  for entry in select value from jsonb_array_elements(parts) loop
    if jsonb_typeof(entry) is distinct from 'object' or jsonb_typeof(entry->'amount') is distinct from 'number'
      or coalesce(entry->>'paymentMode','') not in ('Cash','UPI','Card','Bank Transfer')
      or exists(select 1 from jsonb_object_keys(entry) key where key not in ('paymentMode','amount'))
      or entry->>'paymentMode'=any(modes) then raise exception 'Invalid split payment method'; end if;
    amount := (entry->>'amount')::numeric;
    if amount <= 0 or amount > 10000000 or amount <> round(amount,2) then raise exception 'Invalid split payment amount'; end if;
    modes := array_append(modes,entry->>'paymentMode');
    total := total + amount;
  end loop;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  if jsonb_typeof(p_request->'advancePaid') is distinct from 'number' then raise exception 'Cumulative payment required'; end if;
  perform pg_advisory_xact_lock(hashtextextended((p_request->>'orderId')::uuid::text,0));
  select data into previous from public.offline_orders where id=(p_request->>'orderId')::uuid::text for update;
  if previous is null or (p_request->>'advancePaid')::numeric - coalesce((previous->>'advancePaid')::numeric,0) is distinct from total then
    raise exception 'Split amounts must equal the amount paid now';
  end if;
  perform set_config('poshakh.split_order',(p_request->>'orderId')::uuid::text,true);
  perform set_config('poshakh.split_total',total::text,true);
  perform set_config('poshakh.split_parts',parts::text,true);
  perform public.update_unified_offline_order_quality_before_split_receipts(p_request-'paymentParts',p_actor,p_role);
  update public.offline_order_changes set request=request_data where offline_order_changes.request_id=request_id returning after_data into result;
  perform set_config('poshakh.split_order',coalesce(prior_order,''),true);
  perform set_config('poshakh.split_total',coalesce(prior_total,''),true);
  perform set_config('poshakh.split_parts',coalesce(prior_parts,''),true);
  return result;
end;
$$;

alter function public.edit_unified_offline_order(jsonb,text,text)
  rename to edit_unified_offline_order_before_added_payment;
create function public.edit_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  payment_id uuid := md5('poshakh-edit-payment:'||request_id::text)::uuid;
  request_data jsonb := jsonb_build_object('unifiedEdit',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype; corrected jsonb; result jsonb; amount numeric; payment_request jsonb;
begin
  if not (p_request ? 'paymentNow') then
    if p_request ? 'paymentParts' then raise exception 'Payment amount required'; end if;
    return public.edit_unified_offline_order_before_added_payment(p_request,p_actor,p_role);
  end if;
  if p_role is null or p_role not in ('admin','owner') then raise exception 'Only administrators can correct saved orders'; end if;
  if jsonb_typeof(p_request->'paymentNow') is distinct from 'number'
    or coalesce(p_request->>'paymentMode','') not in ('Cash','UPI','Card','Bank Transfer','Mixed') then
    raise exception 'Valid payment amount and mode required';
  end if;
  amount := (p_request->>'paymentNow')::numeric;
  if amount <= 0 or amount > 10000000 or amount <> round(amount,2) then raise exception 'Invalid payment amount'; end if;
  if (p_request->>'paymentMode'='Mixed') is distinct from (p_request ? 'paymentParts') then
    raise exception 'Split payment amounts are required only for split payments';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  if payment_id=request_id or exists(select 1 from public.offline_order_changes where offline_order_changes.request_id=payment_id) then
    raise exception 'Payment request ID already exists';
  end if;
  corrected := public.edit_unified_offline_order_before_added_payment(p_request-'paymentNow'-'paymentParts',p_actor,p_role);
  if coalesce((corrected->>'refundedAmount')::numeric,0) >
    coalesce((select (before_data->>'refundedAmount')::numeric from public.offline_order_changes where offline_order_changes.request_id=request_id),0) then
    raise exception 'Cannot collect a payment and refund in the same correction';
  end if;
  payment_request := jsonb_build_object('action','payment','requestId',payment_id,'orderId',p_request->>'orderId',
    'expectedRevision',corrected->'checkoutRevision','advancePaid',coalesce((corrected->>'advancePaid')::numeric,0)+amount,
    'paymentMode',p_request->>'paymentMode');
  if p_request ? 'paymentParts' then payment_request := payment_request || jsonb_build_object('paymentParts',p_request->'paymentParts'); end if;
  result := public.update_unified_offline_order_quality(payment_request,p_actor,p_role);
  update public.offline_order_changes set request=request_data,after_data=result where offline_order_changes.request_id=request_id;
  return result;
end;
$$;

create function public.saved_order_split_payment_ready() returns boolean language sql stable set search_path=public as $$ select true $$;
revoke all on function public.update_unified_offline_order_quality_before_split_receipts(jsonb,text,text),
  public.edit_unified_offline_order_before_added_payment(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.update_unified_offline_order_quality(jsonb,text,text),public.edit_unified_offline_order(jsonb,text,text) from public,anon,authenticated;
revoke all on function public.saved_order_split_payment_ready() from public,anon,authenticated;
grant execute on function public.update_unified_offline_order_quality(jsonb,text,text),public.edit_unified_offline_order(jsonb,text,text) to service_role;
grant execute on function public.saved_order_split_payment_ready() to service_role;
commit;
