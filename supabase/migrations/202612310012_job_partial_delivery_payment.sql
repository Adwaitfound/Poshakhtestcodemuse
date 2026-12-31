-- Per-tailoring-job partial delivery billing (2026-12-31).
-- Run in PoshakhNEXTjsSUPAapp (rhlwcjfryuivtlbrgnae) only.
--
-- Customer has 5 tailoring jobs on one bill and takes only 1: charge only
-- that job. Unallocated advance already on the bill is applied to that job
-- first, then only that job's remaining balance is collected. Allocations
-- are recorded in data.jobPaymentAllocations so the same advance can never
-- be counted twice; remaining jobs stay separately payable. A job paid in
-- full through allocation may be delivered while other jobs still have a
-- balance (previously delivery required the whole bill to be paid).
-- Combined bill total/paid behaviour is unchanged.
begin;
set local lock_timeout='5s';

-- Charge buckets: products/material, one per garment, other legacy charges.
-- Discount shared proportionally; buckets sum exactly to the bill total.
-- Mirrors src/lib/job-payment-allocation.ts.
create function public.offline_job_buckets(p_data jsonb)
returns jsonb language plpgsql immutable set search_path=public as $$
declare
  total numeric := round(coalesce(nullif(p_data->>'totalBill','')::numeric,nullif(p_data->>'totalAmount','')::numeric,0),2);
  discount numeric := round(greatest(0,coalesce(nullif(p_data->>'discountTotal','')::numeric,0)),2);
  buckets jsonb := '[]'::jsonb; entry jsonb; gross numeric; gross_total numeric := 0;
  share_base numeric; assigned numeric := 0; share numeric; idx integer := 0; count_buckets integer;
  result jsonb := '[]'::jsonb;
begin
  select round(coalesce(sum(coalesce(nullif(value->>'price','')::numeric,0)*coalesce(nullif(value->>'qty','')::numeric,0)),0),2)
    into gross from jsonb_array_elements(coalesce(p_data->'items','[]'::jsonb));
  if gross > 0 then buckets := buckets || jsonb_build_array(jsonb_build_object('jobId','products','grossCharge',gross)); end if;
  for entry in select value from jsonb_array_elements(coalesce(p_data->'garments','[]'::jsonb)) loop
    if nullif(entry->>'id','') is not null then
      buckets := buckets || jsonb_build_array(jsonb_build_object('jobId',entry->>'id',
        'grossCharge',round(coalesce(nullif(entry->>'serviceCharge','')::numeric,0)
          + coalesce(nullif(entry->>'addonCharges','')::numeric,0),2)));
    end if;
  end loop;
  select round(coalesce(sum((value->>'grossCharge')::numeric),0),2) into gross_total
    from jsonb_array_elements(buckets);
  gross := round(total + discount - gross_total,2);
  if abs(gross) >= 0.01 then
    buckets := buckets || jsonb_build_array(jsonb_build_object('jobId','other','grossCharge',gross));
  end if;
  select round(coalesce(sum((value->>'grossCharge')::numeric),0),2) into share_base
    from jsonb_array_elements(buckets);
  count_buckets := jsonb_array_length(buckets);
  for entry in select value from jsonb_array_elements(buckets) loop
    idx := idx + 1;
    if discount <= 0 or share_base <= 0 then share := 0;
    elsif idx = count_buckets then share := round(discount - assigned,2);
    else share := round(discount * (entry->>'grossCharge')::numeric / share_base,2); end if;
    assigned := round(assigned + share,2);
    result := result || jsonb_build_array(entry || jsonb_build_object(
      'discountShare',share,'charge',round((entry->>'grossCharge')::numeric - share,2)));
  end loop;
  return result;
end;
$$;

create function public.offline_job_charge(p_data jsonb,p_job_id text)
returns numeric language sql immutable set search_path=public as $$
  select coalesce((select (value->>'charge')::numeric from jsonb_array_elements(public.offline_job_buckets(p_data))
    where value->>'jobId'=p_job_id),0)
$$;

create function public.offline_job_allocated(p_data jsonb,p_job_id text)
returns numeric language sql immutable set search_path=public as $$
  select round(coalesce(sum(coalesce(nullif(value->>'amount','')::numeric,0)),0),2)
  from jsonb_array_elements(coalesce(p_data->'jobPaymentAllocations','[]'::jsonb))
  where value->>'jobId'=p_job_id
$$;

-- Delivery guard: a garment job paid in full through allocation may be
-- delivered while other jobs on the bill still have a balance.
do $patch$
declare original text; updated text;
begin
  original := pg_get_functiondef('public.fulfill_unified_offline_order_before_quality(jsonb,text,text)'::regprocedure);
  if position('offline_job_allocated' in original) = 0 then
    updated := replace(original,
      $old$if change->>'status'='Delivered' and (previous->>'balanceDue')::numeric>0 then raise exception 'Full bill payment required before delivery'; end if;$old$,
      $new$if change->>'status'='Delivered' and coalesce((previous->>'balanceDue')::numeric,0)>0
            and not (field='garments' and public.offline_job_allocated(previous,change->>'lineId')
              >= public.offline_job_charge(previous,change->>'lineId') - 0.005)
          then raise exception 'This job must be paid in full before delivery; other jobs can stay pending'; end if;$new$);
    if updated = original then raise exception 'Cannot locate fulfillment delivery payment guard; no changes made'; end if;
    execute updated;
  end if;
  -- The guard lives in the innermost renamed function, not the wrappers.
  original := pg_get_functiondef(coalesce(
    to_regprocedure('public.manage_offline_tailoring_job_before_quality_evidence(jsonb,text,text)'),
    to_regprocedure('public.manage_offline_tailoring_job(jsonb,text,text)')));
  if position('offline_job_allocated' in original) = 0 then
    updated := replace(original,
      $old$if action_name='deliver' and coalesce((previous->>'balanceDue')::numeric,0)>0 then raise exception 'Full bill payment required before delivery'; end if;$old$,
      $new$if action_name='deliver' and coalesce((previous->>'balanceDue')::numeric,0)>0
    and public.offline_job_allocated(previous,job_id) < public.offline_job_charge(previous,job_id) - 0.005
    then raise exception 'This job must be paid in full before delivery; other jobs can stay pending'; end if;$new$);
    if updated = original then raise exception 'Cannot locate tailoring delivery payment guard; no changes made'; end if;
    execute updated;
  end if;
end;
$patch$;

alter function public.update_unified_offline_order_quality(jsonb,text,text)
  rename to update_unified_offline_order_quality_before_job_payment;
create function public.update_unified_offline_order_quality(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  order_id text := (p_request->>'orderId')::uuid::text;
  request_data jsonb := jsonb_build_object('jobPayment',p_request,'actor',p_actor,'role',p_role);
  saved public.offline_order_changes%rowtype;
  previous jsonb; result jsonb; garment jsonb;
  charge numeric; allocated numeric; balance numeric; paid numeric;
  allocated_total numeric; unallocated numeric; apply_advance numeric;
  collect numeric; max_collect numeric; payment_request jsonb;
  allocations jsonb; mark_delivered boolean;
begin
  if p_request->>'action' is distinct from 'job_payment' then
    return public.update_unified_offline_order_quality_before_job_payment(p_request,p_actor,p_role);
  end if;
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then
    raise exception 'Offline checkout access required';
  end if;
  if request_id is null or order_id is null or nullif(trim(p_actor),'') is null
    or nullif(p_request->>'jobId','') is null
    or jsonb_typeof(p_request->'collectAmount') is distinct from 'number'
    or coalesce(p_request->>'paymentMode','') not in ('Cash','UPI','Card','Bank Transfer','Mixed')
    or (p_request->>'paymentMode'='Mixed') is distinct from (p_request ? 'paymentParts')
    or exists(select 1 from jsonb_object_keys(p_request) key where key not in
      ('action','requestId','orderId','expectedRevision','jobId','collectAmount','paymentMode','paymentParts','markDelivered','customerTook'))
    then raise exception 'Select one tailoring job, a collect amount and a payment method';
  end if;
  collect := round((p_request->>'collectAmount')::numeric,2);
  if collect < 0 or collect > 10000000 or collect <> (p_request->>'collectAmount')::numeric then
    raise exception 'Invalid collect amount for this job';
  end if;
  mark_delivered := coalesce(p_request->'markDelivered','false'::jsonb) = 'true'::jsonb;
  if mark_delivered and coalesce(p_request->'customerTook','false'::jsonb) is distinct from 'true'::jsonb then
    raise exception 'Confirm the customer has taken this garment before marking it delivered';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-order-request:'||request_id,0));
  select * into saved from public.offline_order_changes where offline_order_changes.request_id=request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another order change'; end if;
    return saved.after_data;
  end if;
  perform pg_advisory_xact_lock(hashtextextended(order_id,0));
  select data into previous from public.offline_orders where id=order_id for update;
  if previous is null or previous->'unifiedCheckout' is distinct from 'true'::jsonb then
    raise exception 'Unified order not found';
  end if;
  if previous->>'status'='Cancelled' then raise exception 'Cancelled orders are read-only'; end if;
  if previous->>'source'='customer-app' then
    raise exception 'Manage customer app payments through the online order';
  end if;
  if previous->>'checkoutRevision' is distinct from p_request->>'expectedRevision'
    and previous->>'updatedAt' is distinct from p_request->>'expectedRevision' then
    raise exception 'Order changed; reload before saving';
  end if;
  select value into garment from jsonb_array_elements(coalesce(previous->'garments','[]'::jsonb))
    where value->>'id'=p_request->>'jobId';
  if garment is null then raise exception 'Tailoring job not found on this bill'; end if;
  charge := public.offline_job_charge(previous,p_request->>'jobId');
  allocated := public.offline_job_allocated(previous,p_request->>'jobId');
  balance := round(greatest(0,charge-allocated),2);
  paid := round(coalesce(nullif(previous->>'advancePaid','')::numeric,nullif(previous->>'paidAmount','')::numeric,0),2);
  select round(coalesce(sum(coalesce(nullif(value->>'amount','')::numeric,0)),0),2) into allocated_total
    from jsonb_array_elements(coalesce(previous->'jobPaymentAllocations','[]'::jsonb));
  unallocated := round(greatest(0,paid-allocated_total),2);
  apply_advance := round(least(unallocated,balance),2);
  max_collect := round(balance-apply_advance,2);
  if collect > max_collect + 0.001 then
    raise exception 'Collect at most % for this job; the rest stays payable when the other jobs are taken', max_collect;
  end if;
  if mark_delivered and round(balance-apply_advance-collect,2) > 0.005 then
    raise exception 'This job must be paid in full before delivery; collect % more for this job', round(balance-apply_advance-collect,2);
  end if;
  if collect = 0 and apply_advance = 0 and not mark_delivered then
    raise exception 'Nothing to collect for this job; it is already allocated in full or no advance is available';
  end if;
  result := previous;
  if collect > 0 then
    payment_request := jsonb_build_object('action','payment',
      'requestId',md5('poshakh-job-payment:'||request_id::text)::uuid,
      'orderId',order_id,'expectedRevision',previous->'checkoutRevision',
      'advancePaid',paid+collect,'paymentMode',p_request->>'paymentMode');
    if p_request ? 'paymentParts' then
      payment_request := payment_request || jsonb_build_object('paymentParts',p_request->'paymentParts');
    end if;
    result := public.update_unified_offline_order_quality_before_job_payment(payment_request,p_actor,p_role);
  end if;
  allocations := coalesce(result->'jobPaymentAllocations','[]'::jsonb);
  if apply_advance > 0 then
    allocations := allocations || jsonb_build_array(jsonb_build_object(
      'id',md5('poshakh-job-alloc-advance:'||request_id::text)::uuid,
      'jobId',p_request->>'jobId','amount',apply_advance,'source','advance',
      'at',clock_timestamp(),'by',p_actor,
      'note','Advance already on bill applied to this job'));
  end if;
  if collect > 0 then
    allocations := allocations || jsonb_build_array(jsonb_build_object(
      'id',md5('poshakh-job-alloc-collection:'||request_id::text)::uuid,
      'jobId',p_request->>'jobId','amount',collect,'source','collection',
      'paymentMode',p_request->>'paymentMode','at',clock_timestamp(),'by',p_actor,
      'note','Collected for this job only'));
  end if;
  result := result || jsonb_build_object('jobPaymentAllocations',allocations);
  if mark_delivered then
    result := jsonb_set(result,'{garments}',(select coalesce(jsonb_agg(
      case when value->>'id'=p_request->>'jobId' then value || jsonb_build_object(
        'status','Delivered','tailoringStage','Delivered',
        'tailoringHistory',coalesce(value->'tailoringHistory','[]'::jsonb) || jsonb_build_array(
          jsonb_build_object('stage','Delivered','action','deliver_partial','at',clock_timestamp(),
            'actor',p_actor,'reason','Customer took this job; other jobs pending separately')))
      else value end order by ordinal),'[]'::jsonb)
      from jsonb_array_elements(coalesce(result->'garments','[]'::jsonb)) with ordinality entries(value,ordinal)));
    result := jsonb_set(result,'{fulfillment}',
      (select coalesce(jsonb_agg(case when value->>'lineId'=p_request->>'jobId'
        then value || jsonb_build_object('status','Delivered','fulfilledAt',clock_timestamp(),'fulfilledBy',p_actor)
        else value end),'[]'::jsonb)
       from jsonb_array_elements(coalesce(result->'fulfillment','[]'::jsonb)))
      || case when exists(select 1 from jsonb_array_elements(coalesce(result->'fulfillment','[]'::jsonb))
            where value->>'lineId'=p_request->>'jobId') then '[]'::jsonb
          else jsonb_build_array(jsonb_build_object('lineId',p_request->>'jobId','status','Delivered',
            'fulfilledAt',clock_timestamp(),'fulfilledBy',p_actor)) end);
    if not exists(select 1 from (
      select value from jsonb_array_elements(coalesce(result->'items','[]'::jsonb))
      union all select value from jsonb_array_elements(coalesce(result->'garments','[]'::jsonb))
    ) lines where coalesce(lines.value->>'status','Pending')<>'Delivered') then
      result := result || '{"status":"Delivered"}'::jsonb;
    end if;
  end if;
  result := result || jsonb_build_object('updatedAt',clock_timestamp(),
    'checkoutRevision',coalesce(nullif(result->>'checkoutRevision','')::bigint,0)+1);
  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=result where id=order_id;
  perform set_config('poshakh.unified_order','',true);
  insert into public.offline_order_changes(request_id,order_id,action,actor,role,request,before_data,after_data)
    values(request_id,order_id,'unified_job_payment',p_actor,p_role,request_data,previous,result);
  return result;
end;
$$;

-- Payment correction reverses job allocations (newest first) so a corrected
-- receipt cannot leave a job looking paid with money that was removed.
alter function public.correct_unified_payment_entry(jsonb,text,text)
  rename to correct_unified_payment_entry_before_job_allocations;
create function public.correct_unified_payment_entry(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  order_id text := (p_request->>'orderId')::uuid::text;
  previous jsonb; result jsonb; allocations jsonb; entry jsonb;
  remaining numeric; take numeric; reversals jsonb := '[]'::jsonb; idx integer;
begin
  select data into previous from public.offline_orders where id=order_id;
  result := public.correct_unified_payment_entry_before_job_allocations(p_request,p_actor,p_role);
  allocations := coalesce(result->'jobPaymentAllocations','[]'::jsonb);
  remaining := round(coalesce(nullif(previous->>'advancePaid','')::numeric,0)
    - coalesce(nullif(result->>'advancePaid','')::numeric,0),2);
  if remaining > 0 and jsonb_array_length(allocations) > 0 then
    for idx in reverse (jsonb_array_length(allocations)-1)..0 loop
      exit when remaining <= 0;
      entry := allocations->idx;
      if coalesce(nullif(entry->>'amount','')::numeric,0) > 0 then
        take := round(least(remaining,(entry->>'amount')::numeric),2);
        reversals := reversals || jsonb_build_array(jsonb_build_object(
          'id',md5('poshakh-job-alloc-reversal:'||request_id::text||':'||idx::text)::uuid,
          'jobId',entry->>'jobId','amount',-take,'source','correction-reversal',
          'at',clock_timestamp(),'by',p_actor,
          'note','Payment entry corrected; allocation reversed'));
        remaining := round(remaining-take,2);
      end if;
    end loop;
    if jsonb_array_length(reversals) > 0 then
      result := result || jsonb_build_object('jobPaymentAllocations',allocations || reversals,
        'updatedAt',clock_timestamp(),
        'checkoutRevision',coalesce(nullif(result->>'checkoutRevision','')::bigint,0)+1);
      perform set_config('poshakh.unified_order',order_id,true);
      update public.offline_orders set data=result where id=order_id;
      perform set_config('poshakh.unified_order','',true);
      update public.offline_order_changes set after_data=result
        where offline_order_changes.request_id=request_id;
    end if;
  end if;
  return result;
end;
$$;

create function public.job_payment_ready() returns boolean
language sql stable set search_path=public as $$ select true $$;
revoke all on function public.offline_job_buckets(jsonb),public.offline_job_charge(jsonb,text),
  public.offline_job_allocated(jsonb,text) from public,anon,authenticated;
revoke all on function public.update_unified_offline_order_quality_before_job_payment(jsonb,text,text),
  public.correct_unified_payment_entry_before_job_allocations(jsonb,text,text)
  from public,anon,authenticated,service_role;
revoke all on function public.update_unified_offline_order_quality(jsonb,text,text),
  public.correct_unified_payment_entry(jsonb,text,text),public.job_payment_ready()
  from public,anon,authenticated;
grant execute on function public.update_unified_offline_order_quality(jsonb,text,text),
  public.correct_unified_payment_entry(jsonb,text,text),public.job_payment_ready() to service_role;
notify pgrst,'reload schema';
commit;
