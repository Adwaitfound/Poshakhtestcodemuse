begin;
set local lock_timeout='5s';
alter function public.manage_offline_tailoring_job(jsonb,text,text)
  rename to manage_offline_tailoring_job_before_aggregate;
create function public.manage_offline_tailoring_job(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare result jsonb; order_id text := p_request->>'orderId';
  request_id uuid := (p_request->>'requestId')::uuid; garments jsonb; status_name text;
begin
  perform public.manage_offline_tailoring_job_before_aggregate(p_request,p_actor,p_role);
  select data into result from public.offline_orders where id=order_id for update;
  select jsonb_agg(value||jsonb_build_object('status',case value->>'tailoringStage'
    when 'Delivered' then 'Delivered' when 'Ready' then 'Ready' when 'Taken' then 'Pending'
    else case when value->>'tailoringStage' is null then coalesce(value->>'status','Pending') else 'In progress' end end)
    order by ordinal) into garments from jsonb_array_elements(result->'garments') with ordinality entries(value,ordinal);
  status_name := case
    when not exists(select 1 from jsonb_array_elements(garments) g where g->>'status'<>'Delivered')
      and not exists(select 1 from jsonb_array_elements(coalesce(result->'items','[]')) i where i->>'status' is distinct from 'Delivered') then 'Delivered'
    when not exists(select 1 from jsonb_array_elements(garments) g where g->>'status' not in ('Ready','Delivered')) then 'Ready'
    when exists(select 1 from jsonb_array_elements(garments) g where g->>'status'<>'Pending') then 'In Progress'
    else 'Taken' end;
  result := result||jsonb_build_object('garments',garments,'status',status_name,'fulfillment',
    (select coalesce(jsonb_agg(jsonb_build_object('lineId',value->>'id','status',value->>'status')),'[]')
      from (select value from jsonb_array_elements(coalesce(result->'items','[]'))
        union all select value from jsonb_array_elements(garments)) lines));
  perform set_config('poshakh.tailoring_stage_write',order_id,true);
  perform set_config('poshakh.unified_order',order_id,true);
  update public.offline_orders set data=result where id=order_id;
  update public.offline_order_changes set after_data=result where offline_order_changes.request_id=request_id;
  update public.offline_tailoring_actions set after_data=result where offline_tailoring_actions.request_id=request_id;
  perform set_config('poshakh.tailoring_stage_write','',true);
  perform set_config('poshakh.unified_order','',true);
  return result;
end;
$$;
revoke all on function public.manage_offline_tailoring_job_before_aggregate(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.manage_offline_tailoring_job(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.manage_offline_tailoring_job(jsonb,text,text) to service_role;
commit;
