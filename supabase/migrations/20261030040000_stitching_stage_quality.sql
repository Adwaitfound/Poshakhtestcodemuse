-- Stage evidence is separate from locked production references and never moves stock.
begin;

alter function public.fulfill_unified_offline_order(jsonb,text,text)
  rename to fulfill_unified_offline_order_before_quality;

create function public.fulfill_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  order_id text := (p_request->>'orderId')::uuid::text;
  previous jsonb; job jsonb; checks jsonb; change jsonb; evidence jsonb := p_request->'qualityCheck';
  stage text; job_id text; photo jsonb; reason text; historical boolean;
  received boolean; trial boolean; delivered boolean;
begin
  if p_role is null or p_role not in ('admin','owner','fc','staff','employee') then raise exception 'Offline checkout access required'; end if;
  -- The public update entry point already holds the request and order locks.
  perform pg_advisory_xact_lock(hashtextextended(order_id,0));
  select data into previous from public.offline_orders where id=order_id for update;
  if previous is null or previous->'unifiedCheckout' is distinct from 'true'::jsonb then raise exception 'Unified order not found'; end if;
  if previous->>'status'='Cancelled' then raise exception 'Cancelled orders are read-only'; end if;
  if previous->>'updatedAt' is distinct from p_request->>'expectedRevision'
    and previous->>'checkoutRevision' is distinct from p_request->>'expectedRevision' then raise exception 'Order changed; reload before saving'; end if;

  if evidence is not null then
    stage := evidence->>'stage'; job_id := evidence->>'jobId';
    if jsonb_typeof(evidence) is distinct from 'object' or stage is null or stage not in ('received','trial','delivered')
      or jsonb_typeof(evidence->'photos') is distinct from 'array'
      or jsonb_typeof(p_request->'fulfillment') is distinct from 'array'
      or jsonb_array_length(p_request->'fulfillment')<>1
      or p_request->'fulfillment'->0->>'lineId' is distinct from job_id
      or p_request->'fulfillment'->0->>'status' is distinct from (case when stage='delivered' then 'Delivered' else 'Ready' end)
      then raise exception 'QC requires one matching stitching stage'; end if;
    select value into job from jsonb_array_elements(previous->'garments') where value->>'id'=job_id;
    if job is null then raise exception 'Stitching job not found'; end if;
    checks := previous->'qualityChecks'->job_id;
    historical := checks is null and job->>'status' in ('Ready','Delivered');
    received := coalesce(checks ? 'received',false) or historical;
    trial := coalesce(checks ? 'trial',false) or historical;
    delivered := coalesce(checks ? 'delivered',false) or job->>'status'='Delivered';
    if delivered or (stage='received' and received) or (stage='trial' and trial) then raise exception 'QC stage already completed'; end if;
    if (stage='trial' and not received) or (stage='delivered' and (not received or not trial)) then raise exception 'Complete earlier QC stages first'; end if;
    if jsonb_typeof(evidence->'skipReason') is distinct from 'string' then raise exception 'Trial skip reason must be text'; end if;
    reason := trim(evidence->>'skipReason');
    if length(reason)>300 or (reason<>'' and stage<>'trial') then raise exception 'Only trial may be skipped, with a short reason'; end if;
    if jsonb_array_length(evidence->'photos')>4
      or (reason='' and jsonb_array_length(evidence->'photos')<1)
      or (reason<>'' and jsonb_array_length(evidence->'photos')<>0) then raise exception 'At least one QC photo required, or skip trial with a reason'; end if;
    for photo in select value from jsonb_array_elements(evidence->'photos') loop
      if jsonb_typeof(photo) is distinct from 'string' or length(photo#>>'{}')>2000000
        or (photo#>>'{}') !~ '^data:image/(jpeg|png|webp);base64,[A-Za-z0-9+/=]+$' then raise exception 'Invalid QC photo'; end if;
    end loop;
    checks := coalesce(checks,'{}');
    -- Preserve old completed stages without manufacturing evidence.
    if historical then checks := checks || '{"legacyCompleted":true}'; end if;
    checks := checks || jsonb_build_object(stage,jsonb_build_object(
      'photos',evidence->'photos','photoCount',jsonb_array_length(evidence->'photos'),
      'completedAt',clock_timestamp(),'completedBy',p_actor,'skipReason',reason));
    previous := jsonb_set(previous,'{qualityChecks}',coalesce(previous->'qualityChecks','{}') || jsonb_build_object(job_id,checks));
    update public.offline_orders set data=previous where id=order_id;
  end if;

  for change in select value from jsonb_array_elements(p_request->'fulfillment') loop
    select value into job from jsonb_array_elements(previous->'garments') where value->>'id'=change->>'lineId';
    if job is null then continue; end if;
    checks := previous->'qualityChecks'->(job->>'id');
    if change->>'status'='Ready' and job->>'status' not in ('Ready','Delivered')
      and not coalesce(checks ? 'received',false) then raise exception 'Received-from-tailor QC photo required'; end if;
    if change->>'status'='Delivered' and job->>'status'<>'Delivered'
      and not coalesce(checks ? 'delivered',false) then raise exception 'Delivery QC photo required'; end if;
  end loop;
  return public.fulfill_unified_offline_order_before_quality(p_request,p_actor,p_role);
end;
$$;

revoke all on function public.fulfill_unified_offline_order_before_quality(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.fulfill_unified_offline_order(jsonb,text,text) from public,anon,authenticated,service_role;

-- A versioned entry point makes a missing migration fail closed in the UI.
create function public.update_unified_offline_order_quality(p_request jsonb,p_actor text,p_role text)
returns jsonb language sql security definer set search_path=public as $$
  select public.update_unified_offline_order(p_request,p_actor,p_role);
$$;
revoke all on function public.update_unified_offline_order_quality(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.update_unified_offline_order_quality(jsonb,text,text) to service_role;

create or replace function public.offline_order_cache_list_data()
returns trigger language plpgsql set search_path=public as $$
declare job_entry record; stage_entry record; summary jsonb; job_summary jsonb;
begin
  new.list_data := coalesce(new.data,'{}') - array['trialImages','qcImages','paymentProofs','qualityChecks'];
  if new.data->'unifiedCheckout'='true'::jsonb then
    new.list_data := new.list_data || jsonb_build_object('garments',
      (select coalesce(jsonb_agg(value-array['designPhotos','measurementPhotos','fabricPhotoUrl','customerFabricPhotos']),'[]')
        from jsonb_array_elements(new.data->'garments')),
      'items',(select coalesce(jsonb_agg(value-array['imageUrl','fabricPhotoUrl']),'[]')
        from jsonb_array_elements(new.data->'items')));
    summary := '{}';
    for job_entry in select * from jsonb_each(coalesce(new.data->'qualityChecks','{}')) loop
      job_summary := '{}';
      for stage_entry in select * from jsonb_each(job_entry.value) loop
        job_summary := job_summary || jsonb_build_object(stage_entry.key,
          case when jsonb_typeof(stage_entry.value)='object' then stage_entry.value-'photos' else stage_entry.value end);
      end loop;
      summary := summary || jsonb_build_object(job_entry.key,job_summary);
    end loop;
    new.list_data := new.list_data || jsonb_build_object('qualityChecks',summary);
  end if;
  return new;
end;
$$;
commit;
