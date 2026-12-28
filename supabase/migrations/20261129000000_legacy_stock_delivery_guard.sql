begin;
set local lock_timeout='5s';

do $migration$
declare original text; definition text;
begin
  select pg_get_functiondef('public.manage_offline_tailoring_job_before_quality_evidence(jsonb,text,text)'::regprocedure) into original;
  definition := replace(original,
    $old$when job->>'status'='Delivered' or exists(select 1$old$,
    $new$when job->>'status'='Delivered' or (previous->'unifiedCheckout' is distinct from 'true'::jsonb
      and nullif(job->>'status','') is null and previous->>'status'='Delivered') or exists(select 1$new$);
  if definition=original then raise exception 'Historical tailoring stage logic does not match expected source'; end if;
  execute definition;
end;
$migration$;

create or replace function public.guard_offline_tailoring_stage_writes() returns trigger
language plpgsql set search_path=public as $$
declare job jsonb; replacement jsonb; protected boolean := false;
begin
  if current_setting('poshakh.tailoring_stage_write',true)=old.id then return new; end if;
  for job in select value from jsonb_array_elements(case when jsonb_typeof(old.data->'garments')='array'
    then old.data->'garments' else '[]'::jsonb end) loop
    if nullif(job->>'tailoringStage','') is null then continue; end if;
    protected := true;
    select value into replacement from jsonb_array_elements(case when jsonb_typeof(new.data->'garments')='array'
      then new.data->'garments' else '[]'::jsonb end) where value->>'id'=job->>'id';
    if replacement is null or jsonb_build_array(job->'tailoringStage',job->'tailoringHistory',job->'status',
        job->'tailorName',job->'tailorId',job->'sentToTailor') is distinct from
      jsonb_build_array(replacement->'tailoringStage',replacement->'tailoringHistory',replacement->'status',
        replacement->'tailorName',replacement->'tailorId',replacement->'sentToTailor') then
      raise exception 'Use tailoring stage actions; generic updates cannot remove or overwrite job progress';
    end if;
  end loop;
  if protected and new.data->'status' is distinct from old.data->'status'
    and new.data->>'status'<>'Cancelled'
    and not (
      coalesce(current_setting('poshakh.legacy_stock_delivery',true)=old.id,false)
      and new.data->>'status'='Delivered'
      and coalesce((new.data->>'balanceDue')::numeric,1)=0
      and not exists(select 1 from jsonb_array_elements(new.data->'garments') g
        where g->>'status' is distinct from 'Delivered')
      and not exists(select 1 from jsonb_array_elements(new.data->'items') i
        where i->>'status' is distinct from 'Delivered')
    ) then
    raise exception 'Order status cannot change independently of tailoring job progress';
  end if;
  return new;
end;
$$;

alter function public.fulfill_unified_offline_order(jsonb,text,text)
  rename to fulfill_unified_offline_order_before_legacy_stock_delivery;
create function public.fulfill_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare previous jsonb; result jsonb; order_id text := p_request->>'orderId'; stock_only boolean := false;
begin
  select data into previous from public.offline_orders where id=order_id;
  if previous->>'billKind' is null and p_request->'qualityCheck' is null
    and jsonb_typeof(p_request->'fulfillment')='array' then
    stock_only := jsonb_array_length(p_request->'fulfillment')>0
      and not exists(select 1 from jsonb_array_elements(p_request->'fulfillment') c
        where c->>'status' is distinct from 'Delivered'
          or not exists(select 1 from jsonb_array_elements(previous->'items') i where i->>'id'=c->>'lineId'));
  end if;
  if stock_only then perform set_config('poshakh.legacy_stock_delivery',order_id,true); end if;
  result := public.fulfill_unified_offline_order_before_legacy_stock_delivery(p_request,p_actor,p_role);
  if stock_only then perform set_config('poshakh.legacy_stock_delivery','',true); end if;
  return result;
end;
$$;
revoke all on function public.fulfill_unified_offline_order_before_legacy_stock_delivery(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.fulfill_unified_offline_order(jsonb,text,text) from public,anon,authenticated,service_role;
notify pgrst,'reload schema';
commit;
