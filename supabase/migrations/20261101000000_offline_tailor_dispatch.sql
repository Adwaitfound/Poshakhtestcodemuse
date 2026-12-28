-- Explicit handover is separate from QC and never moves inventory or payment.
begin;
create function public.update_unified_offline_order_dispatch(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  order_id text := (p_request->>'orderId')::uuid::text;
  job_id text := p_request->>'jobId';
  previous jsonb; result jsonb; job jsonb; jobs jsonb;
  saved public.offline_order_changes%rowtype;
  request_data jsonb := jsonb_build_object('unifiedUpdate',p_request,'actor',p_actor,'role',p_role);
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline checkout access required'; end if;
  if p_request->>'action' is distinct from 'send_to_tailor' then
    return public.update_unified_offline_order_quality(p_request,p_actor,p_role);
  end if;
  if request_id is null or order_id is null or nullif(job_id,'') is null
    or nullif(p_request->>'expectedRevision','') is null
    or exists(select 1 from jsonb_object_keys(p_request) key
      where key not in ('requestId','orderId','expectedRevision','action','jobId')) then
    raise exception 'One stitching job and revision required for tailor handover';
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
  if previous->>'updatedAt' is distinct from p_request->>'expectedRevision'
    and previous->>'checkoutRevision' is distinct from p_request->>'expectedRevision' then raise exception 'Order changed; reload before saving'; end if;
  select value into job from jsonb_array_elements(previous->'garments') where value->>'id'=job_id;
  if job is null then raise exception 'Stitching job not found'; end if;
  if job ? 'sentToTailor' then raise exception 'This job was already sent to tailor'; end if;
  if job->>'status' not in ('Pending','In progress') then raise exception 'Only outstanding stitching jobs can be sent to tailor'; end if;
  -- Reuse established measurement, fulfillment, revision and audit validation.
  result := public.update_unified_offline_order_quality(
    (p_request-'jobId') || jsonb_build_object('action','fulfillment','fulfillment',
      jsonb_build_array(jsonb_build_object('lineId',job_id,'status','In progress'))),p_actor,p_role);
  select jsonb_agg(case when value->>'id'=job_id then value || jsonb_build_object('sentToTailor',
      jsonb_build_object('sentAt',clock_timestamp(),'sentBy',p_actor)) else value end order by ordinal)
    into jobs from jsonb_array_elements(result->'garments') with ordinality entries(value,ordinal);
  result := jsonb_set(result,'{garments}',jobs);
  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=result where id=order_id;
  update public.offline_order_changes set action='unified_send_to_tailor',request=request_data,
    before_data=previous,after_data=result where offline_order_changes.request_id=request_id;
  perform set_config('poshakh.unified_order','',true);
  return result;
end;
$$;
revoke all on function public.update_unified_offline_order_dispatch(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.update_unified_offline_order_dispatch(jsonb,text,text) to service_role;
commit;
