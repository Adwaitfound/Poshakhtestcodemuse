begin;
set local lock_timeout = '5s';

-- New receipts never replay the restored manual-stock ledger or retired Production Line.
create table public.tailor_production_costing_batches (
  id uuid primary key,
  task_id text not null unique,
  task_collection text not null default 'priority_tasks' check (task_collection = 'priority_tasks'),
  revision integer not null default 0 check (revision >= 0),
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now(),
  foreign key (task_collection, task_id) references public.tailor_floor_documents(collection_name,document_id)
);

create table public.tailor_production_costing_receipts (
  id uuid primary key,
  batch_id uuid not null references public.tailor_production_costing_batches(id),
  request_id uuid not null unique,
  data jsonb not null check (jsonb_typeof(data) = 'object'),
  created_at timestamptz not null default now()
);
create table public.tailor_production_costing_requests (
  request_id uuid primary key,
  request jsonb not null,
  actor text not null,
  result jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.tailor_production_costing_batches enable row level security;
alter table public.tailor_production_costing_receipts enable row level security;
alter table public.tailor_production_costing_requests enable row level security;
revoke all on public.tailor_production_costing_batches, public.tailor_production_costing_receipts,
  public.tailor_production_costing_requests from public,anon,authenticated,service_role;
grant select on public.tailor_production_costing_batches, public.tailor_production_costing_receipts to service_role;
create policy tailor_costing_batch_read on public.tailor_production_costing_batches for select to service_role using(true);
create policy tailor_costing_receipt_read on public.tailor_production_costing_receipts for select to service_role using(true);

create function public.tailor_costing_number(p_value jsonb, p_label text) returns numeric
language plpgsql immutable set search_path = public as $$
declare result numeric;
begin
  if jsonb_typeof(p_value) is distinct from 'number' then raise exception 'Invalid %',p_label; end if;
  result := p_value::numeric;
  if result < 0 or result > 1000000 or result::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid %',p_label; end if;
  return result;
end;
$$;
create function public.tailor_costing_quantity(p_value jsonb) returns integer
language plpgsql immutable set search_path = public as $$
declare item record; total numeric := 0; quantity numeric;
begin
  if jsonb_typeof(p_value) is distinct from 'object' then raise exception 'Sizes must be an object'; end if;
  if (select count(*) from jsonb_object_keys(p_value)) > 30 then raise exception 'Too many sizes'; end if;
  for item in select * from jsonb_each(p_value) loop
    if length(trim(item.key)) not between 1 and 40 or item.key <> trim(item.key) or item.key ~ '[[:cntrl:]]' then raise exception 'Invalid size'; end if;
    quantity := tailor_costing_number(item.value,'size quantity');
    if quantity <> trunc(quantity) then raise exception 'Quantity must be an integer'; end if;
    total := total + quantity;
  end loop;
  if total > 1000000 then raise exception 'Too many pieces'; end if;
  return total::integer;
end;
$$;

create function public.tailor_production_costing_workspace() returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'products',coalesce((select jsonb_agg(jsonb_build_object(
      'id',f.id::text,'name',f.name,'sku',to_jsonb(f)->>'sku',
      'variants',coalesce((select jsonb_agg(jsonb_build_object('sku',v.sku,'size',v.size) order by v.size)
        from online_sku_variants v where v.product_id=f.id::text),'[]'::jsonb),
      'parentFabricId',f."parentFabricId",'stock',coalesce(f."stockBreakdown",'{}'::jsonb),
      'imageUrl',coalesce(to_jsonb(f)->>'imageUrl',to_jsonb(f)->>'image'),
      'lengthRequiredPerOutfit',f."lengthRequiredPerOutfit"
    ) order by f.name,f.id) from fabrics f where lower(coalesce(f.type,'')) <> 'fabric'),'[]'::jsonb),
    'fabrics',coalesce((select jsonb_agg(jsonb_build_object('id',f.id::text,'name',f.name,
      'metres',f."currentLength",'costPerMetre',f."costPerMeter") order by f.name,f.id)
      from fabrics f where lower(f.type)='fabric'),'[]'::jsonb),
    'batches',coalesce((select jsonb_agg((b.data - 'pendingCarryCost') || jsonb_build_object('id',b.id,'taskId',b.task_id,
      'revision',b.revision,'createdAt',b.created_at) order by b.created_at desc,b.id) from tailor_production_costing_batches b),'[]'::jsonb),
    'receipts',coalesce((select jsonb_agg((r.data - 'imageUrls') || jsonb_build_object('id',r.id,'batchId',r.batch_id,
      'requestId',r.request_id,'createdAt',r.created_at,'hasImages',true,
      'imageUrls',coalesce((select jsonb_object_agg(i.key,i.value) from jsonb_each(r.data->'imageUrls') i
        where i.value #>> '{}' like 'https://%'),'{}'::jsonb))
      order by r.created_at desc,r.id) from tailor_production_costing_receipts r),'[]'::jsonb),
    'ready',true,'warnings',coalesce((select jsonb_agg('Missing or invalid fabric cost rate: ' || f.name)
      from fabrics f where lower(f.type)='fabric' and (f."costPerMeter" is null or f."costPerMeter" <= 0)),'[]'::jsonb)
  );
$$;

-- Inline QC proofs are loaded on demand, not repeatedly embedded in workspace/list responses.
create function public.tailor_production_costing_receipt(p_id uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select data || jsonb_build_object('id',id,'batchId',batch_id,'requestId',request_id,'createdAt',created_at)
  from tailor_production_costing_receipts where id=p_id;
$$;

-- Existing legacy APIs cannot rewrite linked tasks or fabricate a second manual ledger receipt.
create function public.tailor_guard_costing_documents() returns trigger
language plpgsql set search_path = public as $$
declare document jsonb; collection text; identifier text;
begin
  if current_setting('poshakh.costing_commit',true) = 'on' then
    if tg_op='DELETE' then return old; else return new; end if;
  end if;
  if tg_op='DELETE' then document:=old.data; collection:=old.collection_name; identifier:=old.document_id;
  else document:=new.data; collection:=new.collection_name; identifier:=new.document_id; end if;
  if (collection='priority_tasks' and (
    document ? 'costingBatchId' or exists(select 1 from tailor_production_costing_batches where task_id=identifier)))
    or (collection='ledger' and (document ? 'costingReceiptId' or document ? 'costingBatchId'
      or (tg_op='UPDATE' and (old.data ? 'costingReceiptId' or old.data ? 'costingBatchId'))
      or (document->>'type'='production' and exists(select 1 from tailor_production_costing_batches b
        where b.data->>'status' in ('queued','in_production')
          and (b.data->>'productId'=document->>'productId' or b.data->>'productName'=document->>'product')))))
  then raise exception 'Use Production costing actions for batch-linked work'; end if;
  if tg_op='DELETE' then return old; else return new; end if;
end;
$$;
create trigger tailor_guard_costing_documents before insert or update or delete on public.tailor_floor_documents
for each row execute function public.tailor_guard_costing_documents();

create function public.tailor_production_costing_commit(p_request jsonb,p_actor text,p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
<<commit>>
declare
  action text := p_request->>'action'; request_id uuid; batch_id uuid; child_id uuid;
  previous_request tailor_production_costing_requests%rowtype;
  batch tailor_production_costing_batches%rowtype;
  product fabrics%rowtype; fabric fabrics%rowtype;
  snapshot jsonb; task jsonb; source jsonb; source_id text; task_id text;
  sizes jsonb; accepted jsonb; rejected jsonb; rework jsonb;
  accepted_total integer; rejected_total integer; rework_total integer; total integer; finalized integer;
  item record; key text; q integer; remaining integer; size_accepted integer; size_rejected integer; size_rework integer;
  planned numeric; fabric_rate numeric; cut_rate numeric; stitch_rate numeric; extras numeric; labour numeric;
  fabric_metres numeric; earned numeric; actual_cost numeric; carry numeric; receipt jsonb; result jsonb;
  old_accepted jsonb; old_rejected jsonb; old_rework jsonb; variants jsonb; status text;
  allowed text[]; field text; photo text; pieces_done integer; extra_share numeric;
  prior_context text := current_setting('poshakh.costing_commit',true);
  prior_start text := current_setting('poshakh.live_start',true);
begin
  if jsonb_typeof(p_request) is distinct from 'object' or octet_length(p_request::text)>7340032
    or nullif(trim(p_actor),'') is null or length(p_actor)>200 then raise exception 'Invalid production request'; end if;
  if p_role not in ('admin','staff') or p_role is null then raise exception 'Production access denied' using errcode='42501'; end if;
  if p_role='staff' and action is distinct from 'start' then raise exception 'Only admin may confirm production' using errcode='42501'; end if;
  if coalesce(p_request->>'requestId','') !~* '^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$' then raise exception 'requestId must be a UUID'; end if;
  request_id := (p_request->>'requestId')::uuid;
  perform tailor_costing_number(p_request->'expectedRevision','expectedRevision');
  if (p_request->>'expectedRevision')::numeric <> trunc((p_request->>'expectedRevision')::numeric) then raise exception 'Invalid revision'; end if;
  allowed := case action when 'create' then array['action','requestId','expectedRevision','productId','sourceTaskId','sizes','workType','fabricId','plannedMetres','cuttingRate','stitchingRate','accessoriesCost','packagingCost','otherCost','tailor','date','platform','orderNumber','priority']
    when 'receive' then array['action','requestId','expectedRevision','batchId','date','actualFabricMetres','accepted','rejected','rework','imageUrls','confirmed','notes']
    when 'start' then array['action','requestId','expectedRevision','batchId']
    when 'return-to-queue' then array['action','requestId','expectedRevision','batchId']
    when 'cancel' then array['action','requestId','expectedRevision','batchId'] else array[]::text[] end;
  if cardinality(allowed)=0 or exists(select 1 from jsonb_object_keys(p_request) k where not k=any(allowed)) then raise exception 'Invalid action or field'; end if;
  if action in ('create','receive') then
    if coalesce(p_request->>'date','') !~ '^\d{4}-\d{2}-\d{2}$'
      or to_char((p_request->>'date')::date,'YYYY-MM-DD') <> p_request->>'date' then raise exception 'Invalid date'; end if;
  end if;
  perform pg_advisory_xact_lock(hashtextextended('tailor-production-costing',0));
  select * into previous_request from tailor_production_costing_requests r where r.request_id=commit.request_id;
  if found then
    if previous_request.request is distinct from p_request or previous_request.actor is distinct from p_actor then raise exception 'REQUEST_CONFLICT'; end if;
    return tailor_production_costing_workspace();
  end if;
  perform set_config('poshakh.costing_commit','on',true);
  if action='create' then
    if (p_request->>'expectedRevision')::integer<>0 then raise exception 'REVISION_CONFLICT'; end if;
    if p_request->>'workType' not in ('Cut','Both','Stitch') or p_request->>'workType' is null then raise exception 'Invalid work type'; end if;
    if nullif(trim(p_request->>'tailor'),'') is null or length(p_request->>'tailor')>200 then raise exception 'A tailor is required'; end if;
    sizes := p_request->'sizes'; total := tailor_costing_quantity(sizes);
    if total=0 then raise exception 'At least one piece is required'; end if;
    select * into product from fabrics where id::text=p_request->>'productId' and lower(coalesce(type,''))<>'fabric' for update;
    if not found then raise exception 'Select an exact outfit inventory ID'; end if;
    select * into fabric from fabrics where id::text=coalesce(p_request->>'fabricId',product."parentFabricId"::text) and lower(type)='fabric' for update;
    if not found then raise exception 'Select a valid raw fabric or configure the outfit recipe'; end if;
    if fabric."costPerMeter" is null or fabric."costPerMeter"<=0 or fabric."costPerMeter"::text in ('NaN','Infinity','-Infinity') then raise exception 'Missing or invalid fabric inventory price'; end if;
    fabric_rate := fabric."costPerMeter";
    planned := tailor_costing_number(p_request->'plannedMetres','planned metres');
    if planned<=0 then raise exception 'Planned metres must be positive'; end if;
    cut_rate := tailor_costing_number(p_request->'cuttingRate','cutting rate');
    stitch_rate := tailor_costing_number(p_request->'stitchingRate','stitching rate');
    if p_request->>'workType'='Stitch' and cut_rate<>0 then raise exception 'Stitch-only work cannot charge cutting labour'; end if;
    extras := tailor_costing_number(p_request->'accessoriesCost','accessories cost')+
      tailor_costing_number(p_request->'packagingCost','packaging cost')+tailor_costing_number(p_request->'otherCost','other cost');
    select coalesce(jsonb_agg(jsonb_build_object('sku',v.sku,'size',v.size) order by v.size),'[]'::jsonb)
      into variants from online_sku_variants v where v.product_id=product.id::text and sizes ? v.size;
    if exists(select 1 from online_sku_variants where product_id=product.id::text) and
      exists(select 1 from jsonb_each(sizes) s where s.value::numeric>0 and not exists(
        select 1 from online_sku_variants v where v.product_id=product.id::text and v.size=s.key))
    then raise exception 'Selected size has no canonical SKU mapping'; end if;
    source_id := p_request->>'sourceTaskId';
    batch_id := gen_random_uuid(); task_id := batch_id::text;
    if source_id is not null then
      select data into source from tailor_floor_documents where collection_name='priority_tasks' and document_id=source_id for update;
      if not found or source->>'status'<>'pending' or source ? 'costingBatchId'
        or source ? 'liveStartRequestId' or source ? 'legacyStart' or source ? 'productionBatchId'
        or source->>'createdBy'='Cut workflow' then raise exception 'Only unstarted queued tasks can be converted; review historical cutting separately'; end if;
      if source->>'createdBy'='Order demand' and (source->>'platform'<>'Shopify / Website' or nullif(source->>'approvedBy','') is null)
        then raise exception 'Approve the Shopify task before conversion'; end if;
      if source->>'createdBy'='Order demand' and total>coalesce((source->>'approvedQuantity')::integer,0)
        then raise exception 'Selected quantity exceeds approved Shopify quantity'; end if;
      if source->>'productId' is distinct from product.id::text then raise exception 'Source task requires the exact outfit ID; review its product mapping first'; end if;
      if (source->>'quantity')::integer < total or (select count(*) from jsonb_each(sizes) where value::numeric>0)<>1
        or coalesce((sizes->>coalesce(source->>'size',''))::integer,0)<>total then raise exception 'Selected task quantities or sizes do not match'; end if;
      if total=(source->>'quantity')::integer then task_id:=source_id;
      else
        update tailor_floor_documents set data=data || jsonb_build_object('quantity',(source->>'quantity')::integer-total,
          'approvedQuantity',greatest(coalesce((source->>'approvedQuantity')::integer,(source->>'quantity')::integer)-total,0)),
          updated_at=now() where collection_name='priority_tasks' and document_id=source_id;
      end if;
    end if;
    labour := case p_request->>'workType' when 'Cut' then cut_rate when 'Stitch' then stitch_rate else cut_rate+stitch_rate end;
    snapshot := jsonb_build_object('status','queued','productId',product.id::text,'productName',product.name,
      'sku',coalesce(variants->0->>'sku',to_jsonb(product)->>'sku'),'variants',variants,
      'sizes',sizes,'acceptedSizes','{}'::jsonb,'rejectedSizes','{}'::jsonb,'reworkSizes','{}'::jsonb,
      'workType',p_request->>'workType','fabricId',fabric.id::text,'fabricName',fabric.name,
      'fabricCostPerMetre',fabric_rate,'plannedMetres',planned,'cuttingRate',cut_rate,'stitchingRate',stitch_rate,
      'accessoriesCost',p_request->'accessoriesCost','packagingCost',p_request->'packagingCost','otherCost',p_request->'otherCost',
      'carriedCost',0,'pendingCarryCost',0,'estimatedTotalCost',planned*fabric_rate+total*labour+extras,
      'estimatedCostPerPiece',(planned*fabric_rate+total*labour+extras)/total,'tailor',p_request->>'tailor',
      'platform',coalesce(source->>'platform',p_request->>'platform','Shopify / Website'),
      'orderNumber',coalesce(source->>'orderNumber',p_request->>'orderNumber',''),
      'priority',coalesce(source->>'priority',p_request->>'priority','3'),
      'date',p_request->>'date','parentBatchId',null);
    task := coalesce(source,'{}'::jsonb) || jsonb_build_object('productId',product.id::text,'product',product.name,
      'size',case when (select count(*) from jsonb_each(sizes) where value::numeric>0)=1 then (select s.key from jsonb_each(sizes) s where s.value::numeric>0 limit 1) else 'Mixed' end,
      'sizes',sizes,'quantity',total,'workType',p_request->>'workType','pieceRate',labour,'status','pending',
      'assignee',p_request->>'tailor','costingBatchId',batch_id,'createdBy','Production costing','createdAt',now(),
      'platform',snapshot->>'platform','orderNumber',snapshot->>'orderNumber','priority',snapshot->>'priority');
    insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks',task_id,task)
      on conflict(collection_name,document_id) do update set data=excluded.data,updated_at=now();
    insert into tailor_production_costing_batches(id,task_id,data) values(batch_id,task_id,snapshot);
  else
    begin batch_id:=(p_request->>'batchId')::uuid; exception when invalid_text_representation then raise exception 'Invalid batch ID'; end;
    select * into batch from tailor_production_costing_batches where id=batch_id for update;
    if not found then raise exception 'Batch not found'; end if;
    if p_role='staff' and batch.data->>'tailor' is distinct from p_actor then raise exception 'Start only your assigned batch' using errcode='42501'; end if;
    if batch.revision<>(p_request->>'expectedRevision')::integer then raise exception 'REVISION_CONFLICT'; end if;
    snapshot:=batch.data; status:=snapshot->>'status'; task_id:=batch.task_id;
    if action='start' then
      if status<>'queued' then raise exception 'Only queued batches can start'; end if;
      snapshot:=snapshot || jsonb_build_object('status','in_production','startedAt',now(),'startedBy',p_actor);
      perform set_config('poshakh.live_start',task_id,true);
      update tailor_floor_documents set data=data || jsonb_build_object('status','in_progress','startedAt',now(),'startedBy',p_actor),
        updated_at=now() where collection_name='priority_tasks' and document_id=task_id;
    elsif action in ('return-to-queue','cancel') then
      if status not in ('queued','in_production') then raise exception 'Batch is not active'; end if;
      if exists(select 1 from tailor_production_costing_receipts r where r.batch_id=commit.batch_id) then raise exception 'Received batches cannot be cancelled or returned to queue'; end if;
      if action='return-to-queue' and status<>'in_production' then raise exception 'Only started batches can return to queue'; end if;
      if action='cancel' and snapshot->>'parentBatchId' is not null then raise exception 'Cut follow-on work cannot be discarded; finish QC'; end if;
      snapshot:=snapshot || jsonb_build_object('status',case when action='cancel' then 'cancelled' else 'queued' end);
      update tailor_floor_documents set data=data || jsonb_build_object('status',case when action='cancel' then 'cancelled' else 'pending' end),
        updated_at=now() where collection_name='priority_tasks' and document_id=task_id;
    elsif action='receive' then
      if status<>'in_production' then raise exception 'Start the batch before receipt'; end if;
      if p_request->'confirmed' is distinct from 'true'::jsonb then raise exception 'Explicit receipt confirmation is required'; end if;
      accepted:=p_request->'accepted'; rejected:=p_request->'rejected'; rework:=p_request->'rework';
      accepted_total:=tailor_costing_quantity(accepted); rejected_total:=tailor_costing_quantity(rejected); rework_total:=tailor_costing_quantity(rework);
      if accepted_total+rejected_total+rework_total=0 then raise exception 'A receipt requires QC quantities'; end if;
      if jsonb_typeof(p_request->'imageUrls') is distinct from 'object' then raise exception 'QC photos are required'; end if;
      if exists(select 1 from jsonb_object_keys(p_request->'imageUrls') k where k not in ('chest','waist','hip')) then raise exception 'Invalid QC photo slot'; end if;
      foreach field in array case when snapshot->>'workType'='Cut' then array['chest'] else array['chest','waist','hip'] end loop
        photo:=p_request->'imageUrls'->>field;
        if photo is null or length(photo)>2097152 or
          (photo !~ '^https://[^[:space:]/@]+(/[^[:space:]]*)?$' and photo !~ '^data:image/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$')
          then raise exception 'Valid QC photo required: %',field; end if;
        if photo ~ '^https://' and length(photo)>4096 then raise exception 'QC URL too long'; end if;
        if photo ~ '^data:image/' then
          if length(split_part(photo,',',2)) % 4 <> 0 or
            (photo ~ '^data:image/png' and encode(substring(decode(split_part(photo,',',2),'base64') from 1 for 8),'hex')<>'89504e470d0a1a0a') or
            (photo ~ '^data:image/jpeg' and encode(substring(decode(split_part(photo,',',2),'base64') from 1 for 3),'hex')<>'ffd8ff')
            then raise exception 'Malformed QC photo'; end if;
        end if;
      end loop;
      sizes:=snapshot->'sizes'; total:=tailor_costing_quantity(sizes);
      old_accepted:=snapshot->'acceptedSizes'; old_rejected:=snapshot->'rejectedSizes'; old_rework:=snapshot->'reworkSizes';
      for key in select distinct k from (
        select jsonb_object_keys(accepted) k union select jsonb_object_keys(rejected) union select jsonb_object_keys(rework)) keys loop
        size_accepted:=coalesce((accepted->>key)::integer,0); size_rejected:=coalesce((rejected->>key)::integer,0); size_rework:=coalesce((rework->>key)::integer,0);
        remaining:=coalesce((sizes->>key)::integer,0)-coalesce((old_accepted->>key)::integer,0)-coalesce((old_rejected->>key)::integer,0);
        if size_accepted+size_rejected+size_rework>remaining then raise exception 'Receipt exceeds remaining quantity for size %',key; end if;
        old_accepted:=jsonb_set(old_accepted,array[key],to_jsonb(coalesce((old_accepted->>key)::integer,0)+size_accepted));
        old_rejected:=jsonb_set(old_rejected,array[key],to_jsonb(coalesce((old_rejected->>key)::integer,0)+size_rejected));
        -- A re-inspection consumes prior rework first. Rework never finalizes stock or wages.
        old_rework:=jsonb_set(old_rework,array[key],to_jsonb(greatest(coalesce((old_rework->>key)::integer,0)-size_accepted-size_rejected,0)+
          greatest(size_rework-coalesce((old_rework->>key)::integer,0),0)));
      end loop;
      finalized:=accepted_total+rejected_total;
      fabric_metres:=tailor_costing_number(p_request->'actualFabricMetres','actual fabric metres');
      if snapshot->>'parentBatchId' is not null and fabric_metres<>0 then raise exception 'Stitch follow-on fabric was already deducted at cutting'; end if;
      if snapshot->>'parentBatchId' is null and fabric_metres=0 and not exists(
        select 1 from tailor_production_costing_receipts r where r.batch_id=commit.batch_id and (r.data->>'actualFabricMetres')::numeric>0)
        then raise exception 'Explicit positive actual fabric metres are required'; end if;
      -- Lock inventory rows in consistent ID order, also protecting against non-costing stock writers.
      perform 1 from fabrics where id::text in (snapshot->>'productId',snapshot->>'fabricId') order by id for update;
      select * into product from fabrics where id::text=snapshot->>'productId';
      select * into fabric from fabrics where id::text=snapshot->>'fabricId';
      if product.id is null or fabric.id is null then raise exception 'Batch inventory no longer exists'; end if;
      if fabric_metres>0 then
        if fabric."currentLength" is null or fabric."currentLength"<fabric_metres or fabric."currentLength"::text in ('NaN','Infinity','-Infinity') then raise exception 'Insufficient fabric stock'; end if;
        update fabrics set "currentLength"="currentLength"-fabric_metres,"updatedAt"=now() where id=fabric.id;
      end if;
      if snapshot->>'workType'<>'Cut' then
        for item in select * from jsonb_each(accepted) loop
          q:=item.value::integer;
          if q>0 then
            if coalesce((product."stockBreakdown"->>item.key)::numeric,0)<0
              or coalesce((product."stockBreakdown"->>item.key)::numeric,0)::text in ('NaN','Infinity','-Infinity')
              then raise exception 'Invalid current outfit stock'; end if;
            product."stockBreakdown":=jsonb_set(coalesce(product."stockBreakdown",'{}'::jsonb),array[item.key],
              to_jsonb(coalesce((product."stockBreakdown"->>item.key)::numeric,0)+q));
          end if;
        end loop;
        update fabrics set "stockBreakdown"=product."stockBreakdown","updatedAt"=now() where id=product.id;
      end if;
      cut_rate:=(snapshot->>'cuttingRate')::numeric; stitch_rate:=(snapshot->>'stitchingRate')::numeric;
      fabric_rate:=(snapshot->>'fabricCostPerMetre')::numeric;
      labour:=case snapshot->>'workType' when 'Cut' then cut_rate when 'Stitch' then stitch_rate else cut_rate+stitch_rate end;
      -- Preserve the original floor's rejected-work earnings policy.
      earned:=accepted_total*labour;
      extra_share:=finalized::numeric/total;
      extras:=((snapshot->>'accessoriesCost')::numeric+(snapshot->>'packagingCost')::numeric+(snapshot->>'otherCost')::numeric)*extra_share;
      actual_cost:=fabric_metres*fabric_rate+earned+extras+(snapshot->>'carriedCost')::numeric*extra_share;
      child_id:=null;
      if snapshot->>'workType'='Cut' then
        carry:=coalesce((snapshot->>'pendingCarryCost')::numeric,0)+actual_cost;
        if accepted_total>0 then
          child_id:=gen_random_uuid();
          task:=jsonb_build_object('productId',snapshot->>'productId','product',snapshot->>'productName','size',
            case when (select count(*) from jsonb_each(accepted) where value::numeric>0)=1 then (select s.key from jsonb_each(accepted) s where s.value::numeric>0 limit 1) else 'Mixed' end,
            'sizes',accepted,'quantity',accepted_total,'workType','Stitch','pieceRate',stitch_rate,'status','pending',
            'assignee',snapshot->>'tailor','costingBatchId',child_id,'createdBy','Production costing',
            'platform',snapshot->>'platform','orderNumber',snapshot->>'orderNumber','priority',snapshot->>'priority','createdAt',now());
          insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks',child_id::text,task);
          insert into tailor_production_costing_batches(id,task_id,data) values(child_id,child_id::text,
            snapshot || jsonb_build_object('status','queued','workType','Stitch','sizes',accepted,
              'acceptedSizes','{}'::jsonb,'rejectedSizes','{}'::jsonb,'reworkSizes','{}'::jsonb,
              'parentBatchId',batch_id,'plannedMetres',0,'cuttingRate',0,'carriedCost',carry,'pendingCarryCost',0,
              'accessoriesCost',0,'packagingCost',0,'otherCost',0,
              'estimatedTotalCost',carry+accepted_total*stitch_rate,
              'estimatedCostPerPiece',(carry+accepted_total*stitch_rate)/accepted_total,'date',p_request->>'date'));
          carry:=0;
        end if;
        snapshot:=snapshot || jsonb_build_object('pendingCarryCost',carry);
      end if;
      receipt:=jsonb_build_object('date',p_request->>'date','workType',snapshot->>'workType',
        'productId',snapshot->>'productId','productName',snapshot->>'productName','variants',snapshot->'variants',
        'accepted',accepted,'rejected',rejected,'rework',rework,'actualFabricMetres',fabric_metres,
        'fabricCostPerMetre',fabric_rate,'fabricCost',fabric_metres*fabric_rate,'earnedAmount',earned,
        'cuttingRate',cut_rate,'stitchingRate',stitch_rate,
        'accessoriesCost',(snapshot->>'accessoriesCost')::numeric*extra_share,
        'packagingCost',(snapshot->>'packagingCost')::numeric*extra_share,'otherCost',(snapshot->>'otherCost')::numeric*extra_share,
        'actualTotalCost',actual_cost,'actualCostPerAcceptedPiece',case when accepted_total>0 then actual_cost/accepted_total else null end,
        'carriedCost',(snapshot->>'carriedCost')::numeric*extra_share,
        'imageUrls',p_request->'imageUrls','tailor',snapshot->>'tailor','actor',p_actor,
        'followOnBatchId',child_id,'notes',coalesce(p_request->>'notes',''));
      insert into tailor_production_costing_receipts(id,batch_id,request_id,data) values(request_id,batch_id,request_id,receipt);
      if accepted_total>0 then
        task:='{}'::jsonb;
        for key in select jsonb_object_keys(accepted) loop
          q:=coalesce((accepted->>key)::integer,0);
          if q>0 then task:=jsonb_set(task,array[key],to_jsonb(q)); end if;
        end loop;
        insert into tailor_floor_documents(collection_name,document_id,data) values('ledger',request_id::text,
          jsonb_build_object('type','production','date',p_request->>'date','tailor',snapshot->>'tailor',
            'productId',snapshot->>'productId','product',snapshot->>'productName','sizes',task,'totalPieces',accepted_total,
            'workType',snapshot->>'workType','pieceRate',labour,'amount',earned,'qcStatus','approved',
            'costingAcceptedSizes',accepted,'costingRejectedSizes',rejected,'costingReworkSizes',rework,'imageUrls',p_request->'imageUrls',
            'platform',snapshot->>'platform','orderNumber',snapshot->>'orderNumber',
            'costingBatchId',batch_id,'costingReceiptId',request_id,'inventoryReceived',true,'inventoryMode','costing receipt',
            'timestamp',now(),'note','Confirmed production receipt; materials and extras excluded from earnings'));
      end if;
      pieces_done:=tailor_costing_quantity(old_accepted)+tailor_costing_quantity(old_rejected);
      snapshot:=snapshot || jsonb_build_object('acceptedSizes',old_accepted,'rejectedSizes',old_rejected,
        'reworkSizes',old_rework,'status',case when pieces_done=total then 'completed' else 'in_production' end);
      update tailor_floor_documents set data=data || jsonb_build_object('status',
        case when pieces_done=total then 'completed' else 'in_progress' end,'quantity',total-pieces_done,
        'costingReceivedSizes',old_accepted,'costingRejectedSizes',old_rejected,'costingReworkSizes',old_rework),
        updated_at=now() where collection_name='priority_tasks' and document_id=task_id;
    end if;
    update tailor_production_costing_batches set data=snapshot,revision=revision+1 where id=batch_id;
  end if;
  result:=tailor_production_costing_workspace();
  insert into tailor_production_costing_requests(request_id,request,actor,result) values(request_id,p_request,p_actor,jsonb_build_object('batchId',batch_id));
  perform set_config('poshakh.costing_commit',coalesce(prior_context,''),true);
  perform set_config('poshakh.live_start',coalesce(prior_start,''),true);
  return result;
end;
$$;

revoke all on function public.tailor_costing_number(jsonb,text),public.tailor_costing_quantity(jsonb),
  public.tailor_production_costing_workspace(),public.tailor_production_costing_receipt(uuid),public.tailor_production_costing_commit(jsonb,text,text),
  public.tailor_guard_costing_documents() from public,anon,authenticated;
grant execute on function public.tailor_production_costing_workspace(),public.tailor_production_costing_receipt(uuid),
  public.tailor_production_costing_commit(jsonb,text,text) to service_role;
notify pgrst,'reload schema';
commit;
