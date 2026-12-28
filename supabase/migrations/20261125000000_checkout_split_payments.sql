begin;
set local lock_timeout = '5s';

-- Only the checkout wrapper can supply parts; ordinary updates keep the existing
-- server-managed receipt history and append a single receipt as before.
do $migration$
declare definition text; updated text;
begin
  select pg_get_functiondef('public.guard_offline_order_business_dates()'::regprocedure) into definition;
  updated := replace(definition,
    $old$      receipts := receipts || jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',clock_timestamp()));$old$,
    $new$      if new.id = current_setting('poshakh.split_order',true) and delta > 0 then
        if delta is distinct from (current_setting('poshakh.split_total',true))::numeric then
          raise exception 'Split payment does not match the recorded payment';
        end if;
        select receipts || coalesce(jsonb_agg(value || jsonb_build_object('receivedAt',clock_timestamp()) order by ordinality),'[]'::jsonb)
          into receipts from jsonb_array_elements(current_setting('poshakh.split_parts',true)::jsonb) with ordinality;
      else
        receipts := receipts || jsonb_build_array(jsonb_build_object('amount',delta,'receivedAt',clock_timestamp()));
      end if;$new$);
  if updated = definition then raise exception 'Cannot locate receipt append in business date guard'; end if;
  execute updated;

  select pg_get_functiondef('public.stamp_offline_receipt_mode()'::regprocedure) into definition;
  updated := replace(definition,
    $old$then public.offline_finance_mode(new.data->>'paymentMode') else 'Unclassified' end$old$,
    $new$then case when new.id = current_setting('poshakh.split_order',true)
          then public.offline_finance_mode(receipt->>'paymentMode')
          else public.offline_finance_mode(new.data->>'paymentMode') end
          else 'Unclassified' end$new$);
  if updated = definition then raise exception 'Cannot locate receipt mode stamping'; end if;
  execute updated;
end
$migration$;

alter function public.unified_offline_checkout(jsonb,text,text) rename to unified_offline_checkout_before_split_payment;
create function public.unified_offline_checkout(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  parts jsonb := p_request->'paymentParts';
  entry jsonb;
  amount numeric;
  total numeric := 0;
  modes text[] := array[]::text[];
  result jsonb;
  prior_order text := current_setting('poshakh.split_order',true);
  prior_total text := current_setting('poshakh.split_total',true);
  prior_parts text := current_setting('poshakh.split_parts',true);
begin
  if parts is null then
    if p_request->>'paymentMode'='Mixed' then raise exception 'Split payment amounts are required'; end if;
    return public.unified_offline_checkout_before_split_payment(p_request,p_actor,p_role);
  end if;
  if p_request->>'paymentMode' is distinct from 'Mixed' or jsonb_typeof(parts) is distinct from 'array'
    or jsonb_array_length(parts) not between 2 and 4 or jsonb_typeof(p_request->'advancePaid') is distinct from 'number' then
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
  if total is distinct from (p_request->>'advancePaid')::numeric then raise exception 'Split amounts must equal the amount paid now'; end if;
  perform set_config('poshakh.split_order',(p_request->>'orderId')::uuid::text,true);
  perform set_config('poshakh.split_total',total::text,true);
  perform set_config('poshakh.split_parts',parts::text,true);
  result := public.unified_offline_checkout_before_split_payment(p_request,p_actor,p_role);
  perform set_config('poshakh.split_order',coalesce(prior_order,''),true);
  perform set_config('poshakh.split_total',coalesce(prior_total,''),true);
  perform set_config('poshakh.split_parts',coalesce(prior_parts,''),true);
  return result;
end;
$$;

create function public.checkout_split_payment_ready() returns boolean language sql stable set search_path=public as $$ select true $$;
revoke all on function public.unified_offline_checkout_before_split_payment(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.unified_offline_checkout(jsonb,text,text), public.checkout_split_payment_ready() from public,anon,authenticated;
grant execute on function public.unified_offline_checkout(jsonb,text,text), public.checkout_split_payment_ready() to service_role;
commit;
