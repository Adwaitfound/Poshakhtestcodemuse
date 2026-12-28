begin;

create function public.merge_offline_customers(p_request jsonb, p_actor text, p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
#variable_conflict use_variable
declare
  request_id uuid := (p_request->>'requestId')::uuid;
  target_id text := p_request->>'targetId';
  source_id text := p_request->>'sourceId';
  target_data jsonb;
  source_data jsonb;
  merged jsonb;
  history jsonb;
  tags jsonb;
  row_data record;
  order_ids jsonb := '[]'::jsonb;
  revision bigint;
  saved public.offline_customer_audit%rowtype;
  result jsonb;
begin
  if p_role is null or p_role not in ('owner', 'admin') then raise exception 'Only owners and administrators can merge customers'; end if;
  if request_id is null or nullif(trim(p_actor), '') is null or nullif(trim(target_id), '') is null
    or nullif(trim(source_id), '') is null or target_id=source_id or p_request->'confirmed' is distinct from 'true'::jsonb
    or coalesce(p_request->>'targetRevision','') !~ '^[0-9]+$'
    or coalesce(p_request->>'sourceRevision','') !~ '^[0-9]+$' then
    raise exception 'Two different customers, their revisions and confirmation are required';
  end if;
  perform pg_advisory_xact_lock(hashtextextended('offline-customer-request:'||request_id,0));
  select * into saved from public.offline_customer_audit where offline_customer_audit.request_id=request_id;
  if found then
    if saved.action<>'merge' or saved.request is distinct from p_request then raise exception 'Request ID belongs to another customer change'; end if;
    return saved.after_data;
  end if;
  perform set_config('lock_timeout','5s',true);
  lock table public.offline_customers, public.offline_orders, public.offline_checkout_drafts in share row exclusive mode;
  select data into target_data from public.offline_customers where id=target_id for update;
  if not found then raise exception 'Customer to keep was not found. Reload customers'; end if;
  select data into source_data from public.offline_customers where id=source_id for update;
  if not found then raise exception 'Customer to combine was not found. Reload customers'; end if;
  if coalesce(target_data->>'profileRevision','0')<>p_request->>'targetRevision'
    or coalesce(source_data->>'profileRevision','0')<>p_request->>'sourceRevision'
    or target_data->>'updatedAt' is distinct from p_request->>'targetUpdatedAt'
    or source_data->>'updatedAt' is distinct from p_request->>'sourceUpdatedAt' then
    raise exception 'Customer details changed. Reload and verify both profiles again';
  end if;
  if exists(select 1 from public.offline_checkout_drafts
    where completed_order_id is null and data->>'customerId' in (target_id,source_id)) then
    raise exception 'An unfinished saved checkout uses one of these customers. Finish it before merging';
  end if;
  if (target_data ? 'measurementHistory' and jsonb_typeof(target_data->'measurementHistory')<>'array')
    or (source_data ? 'measurementHistory' and jsonb_typeof(source_data->'measurementHistory')<>'array')
    or (target_data ? 'measurementProfilesByGarment' and jsonb_typeof(target_data->'measurementProfilesByGarment')<>'object')
    or (source_data ? 'measurementProfilesByGarment' and jsonb_typeof(source_data->'measurementProfilesByGarment')<>'object')
    or (target_data ? 'measurementsByGarment' and jsonb_typeof(target_data->'measurementsByGarment')<>'object')
    or (source_data ? 'measurementsByGarment' and jsonb_typeof(source_data->'measurementsByGarment')<>'object') then
    raise exception 'Customer measurement data needs review before merging';
  end if;
  if (source_data ? 'measurements' and jsonb_typeof(source_data->'measurements')<>'object')
    or (jsonb_typeof(source_data->'measurementsByGarment')='object' and exists(
      select 1 from jsonb_each(source_data->'measurementsByGarment') where jsonb_typeof(value)<>'object'))
    or (jsonb_typeof(source_data->'measurementProfilesByGarment')='object' and exists(
      select 1 from jsonb_each(source_data->'measurementProfilesByGarment') where jsonb_typeof(value)<>'object')) then
    raise exception 'Duplicate customer measurements need review before merging';
  end if;
  history := coalesce(target_data->'measurementHistory','[]'::jsonb) || coalesce(source_data->'measurementHistory','[]'::jsonb);
  if jsonb_typeof(source_data->'latestMeasurementProfile')='object' then
    history := history || jsonb_build_array(source_data->'latestMeasurementProfile');
  end if;
  if jsonb_typeof(source_data->'measurementProfilesByGarment')='object' then
    select history || coalesce(jsonb_agg(value),'[]'::jsonb) into history
      from jsonb_each(source_data->'measurementProfilesByGarment');
  end if;
  if jsonb_typeof(source_data->'measurementsByGarment')='object' then
    select history || coalesce(jsonb_agg(jsonb_build_object('garmentType',key,'measurements',value,
      'measurementUnit',coalesce(source_data->>'measurementUnit','in'),'measurementsConfirmed',false)),'[]'::jsonb)
      into history from jsonb_each(source_data->'measurementsByGarment')
      where jsonb_typeof(value)='object';
  end if;
  if jsonb_typeof(source_data->'measurements')='object' and source_data->'measurements'<>'{}'::jsonb then
    history := history || jsonb_build_array(jsonb_build_object('garmentType','General saved measurements',
      'measurements',source_data->'measurements','measurementUnit',coalesce(source_data->>'measurementUnit','in'),
      'measurementsConfirmed',false));
  end if;
  select coalesce(jsonb_agg(distinct tag),'[]'::jsonb) into tags from (
    select jsonb_array_elements_text(case when jsonb_typeof(target_data->'storeTags')='array'
      then target_data->'storeTags' else jsonb_build_array(coalesce(target_data->>'createdFromStore','fc')) end) as tag
    union all
    select jsonb_array_elements_text(case when jsonb_typeof(source_data->'storeTags')='array'
      then source_data->'storeTags' else jsonb_build_array(coalesce(source_data->>'createdFromStore','fc')) end)
    union all select coalesce(target_data->>'createdFromStore','fc')
    union all select coalesce(source_data->>'createdFromStore','fc')
  ) stores;
  revision := coalesce((target_data->>'profileRevision')::bigint,0)+1;
  merged := target_data || jsonb_build_object(
    'storeTags',tags,'measurementHistory',history,
    'measurementProfilesByGarment',coalesce(source_data->'measurementProfilesByGarment','{}'::jsonb) || coalesce(target_data->'measurementProfilesByGarment','{}'::jsonb),
    'measurementsByGarment',coalesce(source_data->'measurementsByGarment','{}'::jsonb) || coalesce(target_data->'measurementsByGarment','{}'::jsonb),
    'profileRevision',revision,'customerRevision',revision,'revision',revision,'updatedAt',clock_timestamp());
  if not merged ? 'latestMeasurementProfile' and source_data ? 'latestMeasurementProfile' then
    merged := merged || jsonb_build_object('latestMeasurementProfile',source_data->'latestMeasurementProfile');
  end if;
  if (not merged ? 'measurements' or merged->'measurements'='{}'::jsonb) and source_data ? 'measurements' then
    merged := merged || jsonb_build_object('measurements',source_data->'measurements',
      'measurementUnit',coalesce(source_data->>'measurementUnit','in'));
  end if;
  for row_data in select id,data from public.offline_orders where data->>'customerId'=source_id order by id for update loop
    perform set_config('poshakh.unified_order',row_data.id,true);
    update public.offline_orders set data=row_data.data || jsonb_build_object('customerId',target_id,'updatedAt',clock_timestamp())
      || case when row_data.data->'unifiedCheckout'='true'::jsonb
        then jsonb_build_object('checkoutRevision',coalesce((row_data.data->>'checkoutRevision')::bigint,0)+1)
        else '{}'::jsonb end where id=row_data.id;
    order_ids := order_ids || jsonb_build_array(row_data.id);
  end loop;
  perform set_config('poshakh.unified_order','',true);
  update public.offline_customers set data=merged where id=target_id;
  delete from public.offline_customers where id=source_id;
  result := jsonb_build_object('targetId',target_id,'sourceId',source_id,'ordersMoved',jsonb_array_length(order_ids));
  insert into public.offline_customer_audit(request_id,customer_id,action,actor,role,request,before_data,after_data)
    values(request_id,target_id,'merge',p_actor,p_role,p_request,
      jsonb_build_object('target',target_data,'source',source_data,'orderIds',order_ids),result);
  return result;
end;
$$;
revoke all on function public.merge_offline_customers(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.merge_offline_customers(jsonb,text,text) to service_role;

commit;
