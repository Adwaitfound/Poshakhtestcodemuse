begin;
set local lock_timeout = '5s';

alter function public.manage_offline_tailoring_job(jsonb,text,text)
  rename to manage_offline_tailoring_job_before_quality_evidence;

create function public.manage_offline_tailoring_job(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  order_id text := p_request->>'orderId';
  job_id text := p_request->>'jobId';
  request_id uuid := (p_request->>'requestId')::uuid;
  action_name text := p_request->>'action';
  result jsonb;
  persisted jsonb;
  checks jsonb;
  evidence jsonb;
  photos jsonb := coalesce(p_request->'photos','[]'::jsonb);
begin
  result := public.manage_offline_tailoring_job_before_quality_evidence(p_request,p_actor,p_role);
  if action_name not in ('qc','deliver') then
    select data into persisted from public.offline_orders where id=order_id;
    return coalesce(persisted,result);
  end if;
  select data into persisted from public.offline_orders where id=order_id for update;
  if persisted is null then raise exception 'Order not found'; end if;
  checks := coalesce(persisted->'qualityChecks'->job_id,'{}'::jsonb);
  if action_name='qc' and checks->'received'->>'requestId'=request_id::text then return persisted; end if;
  if action_name='deliver' and checks->'delivered'->>'requestId'=request_id::text then return persisted; end if;
  if action_name='qc' then
    evidence := jsonb_build_object('photos',photos,'photoCount',jsonb_array_length(photos),
      'completedAt',clock_timestamp(),'completedBy',p_actor,'passed',p_request->'passed',
      'reason',p_request->>'reason','skipReason','','requestId',request_id);
    checks := checks||jsonb_build_object('received',evidence,'trial',evidence);
  else
    checks := checks||jsonb_build_object('delivered',jsonb_build_object('photos',photos,
      'photoCount',jsonb_array_length(photos),'completedAt',clock_timestamp(),'completedBy',p_actor,
      'reason',p_request->>'reason','skipReason','','requestId',request_id));
  end if;
  result := jsonb_set(persisted,'{qualityChecks}',coalesce(persisted->'qualityChecks','{}'::jsonb)||
    jsonb_build_object(job_id,checks),true);
  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=result where id=order_id;
  update public.offline_tailoring_actions set after_data=result where offline_tailoring_actions.request_id=request_id;
  update public.offline_order_changes set after_data=result where offline_order_changes.request_id=request_id;
  perform set_config('poshakh.unified_order','',true);
  return result;
end;
$$;

revoke all on function public.manage_offline_tailoring_job_before_quality_evidence(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.manage_offline_tailoring_job(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.manage_offline_tailoring_job(jsonb,text,text) to service_role;

commit;
