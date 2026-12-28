begin;
set local lock_timeout='5s';

do $patch$
declare definition text;
begin
  definition := pg_get_functiondef('public.unified_offline_checkout(jsonb,text,text)'::regprocedure);
  if position('customer_id !~*' in definition)=0 then raise exception 'Unexpected checkout customer validator'; end if;
  definition := replace(definition,
    $old$customer_id !~* '^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$'$old$,
    $new$length(customer_id)>200 or customer_id<>trim(customer_id)$new$);
  definition := replace(definition,$old$source_order->'unifiedCheckout' is distinct from 'true'::jsonb$old$,
    $new$(source_order->'unifiedCheckout' is distinct from 'true'::jsonb and coalesce(source_order->>'orderType','') not in ('readymade','combined'))$new$);
  definition := replace(definition,
    $old$select 1 from jsonb_array_elements(coalesce(source_order->'items','[]')) source_line
            where source_line->>'id'=job->>'sourceLineId'$old$,
    $new$select 1 from jsonb_array_elements(coalesce(source_order->'items','[]')) with ordinality source_line(value,position)
            where coalesce(value->>'id','legacy-item-'||position)=job->>'sourceLineId'$new$);
  execute definition;
  definition := pg_get_functiondef('public.edit_unified_offline_order_before_business_dates(jsonb,text,text)'::regprocedure);
  if position($old$'customerFabricQty','instructions'$old$ in definition)=0 then raise exception 'Unexpected job correction fields'; end if;
  definition := replace(definition,$old$'customerFabricQty','instructions'$old$,
    $new$'customerFabricQty','materials','sourceOrderId','sourceLineId','sourceOrderNumber','sourceItemName','sourceImageUrl','instructions'$new$);
  definition := replace(definition,'validated := old_job || validated',
    $new$validated := (old_job - case when editable ? 'materials' then array['sourceOrderId','sourceLineId','sourceOrderNumber','sourceItemName','sourceImageUrl'] else array[]::text[] end) || validated$new$);
  execute definition;
  definition := pg_get_functiondef('public.edit_unified_offline_order(jsonb,text,text)'::regprocedure);
  definition := replace(definition,$old$source_order->'unifiedCheckout' is distinct from 'true'::jsonb$old$,
    $new$(source_order->'unifiedCheckout' is distinct from 'true'::jsonb and coalesce(source_order->>'orderType','') not in ('readymade','combined'))$new$);
  definition := replace(definition,$old$select 1 from jsonb_array_elements(source_order->'items') i where i->>'id'=source_line_id$old$,
    $new$select 1 from jsonb_array_elements(source_order->'items') with ordinality i(value,position) where coalesce(value->>'id','legacy-item-'||position)=source_line_id$new$);
  definition := replace(definition,$old$source_id := coalesce(nullif(job->>'sourceOrderId',''),old_job->>'sourceOrderId');$old$,
    $new$source_id := case when job ? 'materials' then nullif(job->>'sourceOrderId','') else coalesce(nullif(job->>'sourceOrderId',''),old_job->>'sourceOrderId') end;$new$);
  definition := replace(definition,$old$source_line_id := coalesce(nullif(job->>'sourceLineId',''),old_job->>'sourceLineId');$old$,
    $new$source_line_id := case when job ? 'materials' then nullif(job->>'sourceLineId','') else coalesce(nullif(job->>'sourceLineId',''),old_job->>'sourceLineId') end;$new$);
  execute definition;
end;
$patch$;

create function public.offline_job_materials(p_jobs jsonb,p_customer text,p_store text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare job jsonb; material jsonb; source jsonb; line jsonb; materials jsonb; jobs jsonb := '[]';
begin
  for job in select value from jsonb_array_elements(p_jobs) loop
    if job ? 'materials' then
      if jsonb_typeof(job->'materials') is distinct from 'array' or jsonb_array_length(job->'materials')>12 then
        raise exception 'Use up to 12 purchased fabrics per garment job';
      end if;
      materials := '[]';
      for material in select value from jsonb_array_elements(job->'materials') loop
        if jsonb_typeof(material) is distinct from 'object' or jsonb_typeof(material->'usage') is distinct from 'string' or nullif(trim(material->>'usage'),'') is null
          or (material ? 'quantity' and jsonb_typeof(material->'quantity') is distinct from 'string')
          or length(material->>'usage')>120 or length(coalesce(material->>'quantity',''))>60
          or nullif(material->>'sourceOrderId','') is null or nullif(material->>'sourceLineId','') is null then
          raise exception 'Purchased fabric needs a bill, line and usage label';
        end if;
        if exists(select 1 from jsonb_array_elements(materials) m where m->>'sourceOrderId'=material->>'sourceOrderId'
          and m->>'sourceLineId'=material->>'sourceLineId') then raise exception 'Purchased fabric is already selected for this job'; end if;
        select data into source from public.offline_orders where id=material->>'sourceOrderId' for share;
        if source is null or source->>'customerId' is distinct from p_customer or coalesce(source->>'storeId','fc')<>p_store
          or source->>'status'='Cancelled' or (source->'unifiedCheckout' is distinct from 'true'::jsonb and coalesce(source->>'orderType','') not in ('readymade','combined'))
          or coalesce(source->>'billKind','legacy') not in ('product','legacy') then
          raise exception 'Every fabric must be purchased by this customer at this store';
        end if;
        select value into line from jsonb_array_elements(coalesce(source->'items','[]')) with ordinality i(value,position) where coalesce(value->>'id','legacy-item-'||position)=material->>'sourceLineId';
        if line is null then raise exception 'Purchased fabric line no longer exists'; end if;
        materials := materials || jsonb_build_array(jsonb_build_object(
          'sourceOrderId',material->>'sourceOrderId','sourceLineId',material->>'sourceLineId','usage',trim(material->>'usage'),
          'quantity',coalesce(material->>'quantity',''),'sourceOrderNumber',source->>'orderNumber',
          'sourceItemName',coalesce(line->>'itemName','Purchased fabric'),'sourceImageUrl',coalesce(line->>'imageUrl',line->>'fabricPhotoUrl')));
      end loop;
      job := (job-array['sourceOrderId','sourceLineId','sourceOrderNumber','sourceItemName','sourceImageUrl']) || jsonb_build_object('materials',materials);
      if jsonb_array_length(materials)>0 then
        job := job || ((materials->0)-array['usage','quantity']);
      end if;
    end if;
    jobs := jobs || jsonb_build_array(job);
  end loop;
  return jobs;
end;
$$;
revoke all on function public.offline_job_materials(jsonb,text,text) from public,anon,authenticated,service_role;

create table public.offline_checkout_drafts (
  id uuid primary key,
  owner_key text not null,
  store_id text not null check(store_id in ('fc','br')),
  bill_kind text not null check(bill_kind in ('product','tailoring')),
  data jsonb not null,
  revision integer not null default 1,
  updated_at timestamptz not null default clock_timestamp(),
  completed_order_id text references public.offline_orders(id)
);
create table public.offline_checkout_draft_requests (
  request_id uuid primary key,
  request jsonb not null,
  result jsonb not null
);
alter table public.offline_checkout_drafts enable row level security;
alter table public.offline_checkout_draft_requests enable row level security;
revoke all on public.offline_checkout_drafts,public.offline_checkout_draft_requests from anon,authenticated;
grant all on public.offline_checkout_drafts,public.offline_checkout_draft_requests to service_role;
create function public.save_offline_checkout_draft(p_request jsonb,p_owner text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare rid uuid := (p_request->>'requestId')::uuid; did uuid := (p_request->>'id')::uuid;
  prior public.offline_checkout_drafts%rowtype; saved public.offline_checkout_draft_requests%rowtype;
  payload jsonb := jsonb_build_object('body',p_request,'owner',p_owner); result jsonb;
begin
  if rid is null or did is null or nullif(p_owner,'') is null or coalesce(p_request->>'storeId','') not in ('fc','br')
    or coalesce(p_request->>'billKind','') not in ('product','tailoring') or jsonb_typeof(p_request->'data') is distinct from 'object'
    or coalesce(p_request->>'expectedRevision','') !~ '^[0-9]+$' then raise exception 'Invalid draft'; end if;
  perform pg_advisory_xact_lock(hashtextextended('checkout-draft-request:'||rid,0));
  select * into saved from public.offline_checkout_draft_requests where request_id=rid;
  if found then
    if saved.request is distinct from payload then raise exception 'Draft request ID belongs to another action'; end if;
    return saved.result;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('checkout-draft:'||did,0));
  select * into prior from public.offline_checkout_drafts where id=did for update;
  if found and (prior.owner_key<>p_owner or prior.store_id<>p_request->>'storeId' or prior.bill_kind<>p_request->>'billKind') then raise exception 'Draft not accessible'; end if;
  if prior.completed_order_id is not null then raise exception 'This draft is already a saved bill. Check Orders'; end if;
  if coalesce(prior.revision,0) is distinct from (p_request->>'expectedRevision')::integer then raise exception 'Draft changed in another session. Reopen it before editing'; end if;
  insert into public.offline_checkout_drafts(id,owner_key,store_id,bill_kind,data)
    values(did,p_owner,p_request->>'storeId',p_request->>'billKind',p_request->'data')
    on conflict(id) do update set data=excluded.data,revision=offline_checkout_drafts.revision+1,updated_at=clock_timestamp()
    returning jsonb_build_object('id',id,'revision',revision,'updatedAt',updated_at) into result;
  insert into public.offline_checkout_draft_requests values(rid,payload,result);
  return result;
end;
$$;
revoke all on function public.save_offline_checkout_draft(jsonb,text) from public,anon,authenticated;
grant execute on function public.save_offline_checkout_draft(jsonb,text) to service_role;

alter function public.unified_offline_checkout(jsonb,text,text) rename to unified_offline_checkout_before_materials;
create function public.unified_offline_checkout(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare draft public.offline_checkout_drafts%rowtype; result jsonb;
begin
  if p_request ? 'draftId' then
    select * into draft from public.offline_checkout_drafts where id=(p_request->>'draftId')::uuid for update;
    if not found or draft.owner_key is distinct from p_request->>'draftOwner'
      or draft.store_id is distinct from p_request->>'storeId' or draft.bill_kind is distinct from p_request->>'billKind' then raise exception 'Draft not accessible'; end if;
    if draft.completed_order_id is not null and draft.completed_order_id<>p_request->>'orderId' then raise exception 'Draft was already billed. Check Orders'; end if;
    if draft.revision is distinct from (p_request->>'draftRevision')::integer then raise exception 'Draft changed. Reopen it before billing'; end if;
  end if;
  if p_request->>'billKind'='tailoring' then
    p_request := jsonb_set(p_request,'{customerJobs}',public.offline_job_materials(p_request->'customerJobs',p_request->>'customerId',p_request->>'storeId'));
  end if;
  result := public.unified_offline_checkout_before_materials(p_request,p_actor,p_role);
  if p_request ? 'draftId' then update public.offline_checkout_drafts set completed_order_id=p_request->>'orderId' where id=draft.id; end if;
  return result;
end;
$$;
revoke all on function public.unified_offline_checkout_before_materials(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.unified_offline_checkout(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.unified_offline_checkout(jsonb,text,text) to service_role;

alter function public.edit_unified_offline_order(jsonb,text,text) rename to edit_unified_offline_order_before_materials;
create function public.edit_unified_offline_order(p_request jsonb,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare previous jsonb;
begin
  select data into previous from public.offline_orders where id=p_request->>'orderId';
  if previous->>'billKind'='tailoring' then
    p_request := jsonb_set(p_request,'{garments}',public.offline_job_materials(p_request->'garments',
      coalesce(nullif(p_request->>'customerId',''),previous->>'customerId'),coalesce(previous->>'storeId','fc')));
  end if;
  return public.edit_unified_offline_order_before_materials(p_request,p_actor,p_role);
end;
$$;
revoke all on function public.edit_unified_offline_order_before_materials(jsonb,text,text) from public,anon,authenticated,service_role;
revoke all on function public.edit_unified_offline_order(jsonb,text,text) from public,anon,authenticated;
grant execute on function public.edit_unified_offline_order(jsonb,text,text) to service_role;
notify pgrst,'reload schema';
commit;
