begin;
set local lock_timeout = '5s';

-- Nullable task IDs distinguish new independent production from preserved linked history.
alter table public.tailor_production_costing_batches alter column task_id drop not null;

create table public.tailor_task_stock_receipts (
  ledger_id text primary key,
  destination text not null check (destination in ('online','br','fc')),
  product_id text,
  product_name text not null,
  sizes jsonb not null,
  quantity integer not null check (quantity > 0),
  created_at timestamptz not null default now()
);
create table public.tailor_store_stock_receipts (
  id uuid primary key default gen_random_uuid(),
  ledger_id text not null unique references public.tailor_task_stock_receipts(ledger_id),
  store_id text not null check (store_id in ('br','fc')),
  product_id text,
  product_name text not null,
  sizes jsonb not null,
  quantity integer not null check (quantity > 0),
  data jsonb not null,
  created_at timestamptz not null default now()
);
alter table public.tailor_task_stock_receipts enable row level security;
alter table public.tailor_store_stock_receipts enable row level security;
revoke all on public.tailor_task_stock_receipts, public.tailor_store_stock_receipts from public, anon, authenticated, service_role;
grant select on public.tailor_task_stock_receipts, public.tailor_store_stock_receipts to service_role;
create policy tailor_task_stock_read on public.tailor_task_stock_receipts for select to service_role using (true);
create policy tailor_store_stock_read on public.tailor_store_stock_receipts for select to service_role using (true);

create or replace function public.tailor_guard_costing_documents() returns trigger
language plpgsql set search_path = public as $$
declare document jsonb; collection text; identifier text;
begin
  if current_setting('poshakh.costing_commit',true) = 'on' then
    if tg_op='DELETE' then return old; else return new; end if;
  end if;
  if tg_op='DELETE' then document:=old.data; collection:=old.collection_name; identifier:=old.document_id;
  else document:=new.data; collection:=new.collection_name; identifier:=new.document_id; end if;
  if (collection='priority_tasks' and (document ? 'costingBatchId'
    or exists(select 1 from tailor_production_costing_batches where task_id=identifier)))
    or (collection='ledger' and (document ? 'costingReceiptId' or document ? 'costingBatchId'
      or (tg_op='UPDATE' and (old.data ? 'costingReceiptId' or old.data ? 'costingBatchId'))))
  then raise exception 'Historical linked costing records are preserved read-only'; end if;
  if tg_op='DELETE' then return old; else return new; end if;
end;
$$;

create or replace function public.tailor_production_costing_commit(p_request jsonb,p_actor text,p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  action text:=p_request->>'action'; request_id uuid; batch_id uuid;
  saved tailor_production_costing_requests%rowtype; batch tailor_production_costing_batches%rowtype;
  product fabrics%rowtype; fabric fabrics%rowtype; snapshot jsonb; result jsonb; proof jsonb;
  sizes jsonb; accepted jsonb; rejected jsonb; rework jsonb; old_accepted jsonb; old_rejected jsonb; old_rework jsonb;
  total integer; accepted_total integer; finalized integer; item record; key text; remaining integer;
  metres numeric; fabric_rate numeric; cutting numeric; stitching numeric; extras numeric; labour numeric; actual_cost numeric;
begin
  if p_role not in ('admin','staff') or nullif(btrim(p_actor),'') is null then raise exception 'Tailor Floor access required' using errcode='42501'; end if;
  if action not in ('create','start','return-to-queue','cancel','receive') or action is null then raise exception 'Invalid production action'; end if;
  if p_role<>'admin' and action<>'start' then raise exception 'Admin access required' using errcode='42501'; end if;
  if octet_length(p_request::text)>7340032 then raise exception 'Production request is too large'; end if;
  request_id:=(p_request->>'requestId')::uuid;
  if request_id is null then raise exception 'Request ID required'; end if;
  perform pg_advisory_xact_lock(hashtextextended('tailor-costing:'||request_id::text,0));
  select * into saved from tailor_production_costing_requests where tailor_production_costing_requests.request_id=(p_request->>'requestId')::uuid;
  if found then
    if saved.request is distinct from p_request or saved.actor is distinct from p_actor then raise exception 'Request ID belongs to another operation'; end if;
    return tailor_production_costing_workspace();
  end if;
  if p_request ? 'sourceTaskId' then raise exception 'Production is independent; tasks cannot be linked'; end if;
  if action='create' then
    if (p_request->>'expectedRevision')::integer is distinct from 0 then raise exception 'REVISION_CONFLICT'; end if;
    if p_request->>'workType' not in ('Cut','Both','Stitch') or p_request->>'workType' is null then raise exception 'Invalid work type'; end if;
    if nullif(btrim(p_request->>'tailor'),'') is null then raise exception 'Select a tailor'; end if;
    sizes:=p_request->'sizes'; total:=tailor_costing_quantity(sizes);
    if total=0 then raise exception 'At least one piece is required'; end if;
    select * into product from fabrics where id::text=p_request->>'productId' and lower(coalesce(type,''))<>'fabric';
    if not found then raise exception 'Select a valid outfit'; end if;
    select * into fabric from fabrics where id::text=coalesce(p_request->>'fabricId',product."parentFabricId") and lower(type)='fabric';
    if not found then raise exception 'Select a valid fabric'; end if;
    fabric_rate:=fabric."costPerMeter";
    if fabric_rate is null or fabric_rate<=0 or fabric_rate::text in ('NaN','Infinity','-Infinity') then raise exception 'Set a valid fabric cost per metre'; end if;
    metres:=tailor_costing_number(p_request->'plannedMetres','planned metres');
    if metres=0 then raise exception 'Planned metres must be positive'; end if;
    cutting:=tailor_costing_number(p_request->'cuttingRate','cutting rate');
    stitching:=tailor_costing_number(p_request->'stitchingRate','stitching rate');
    if p_request->>'workType'='Stitch' and cutting<>0 then raise exception 'Stitch-only work cannot charge cutting'; end if;
    extras:=tailor_costing_number(p_request->'accessoriesCost','accessories cost')+
      tailor_costing_number(p_request->'packagingCost','packaging cost')+tailor_costing_number(p_request->'otherCost','other cost');
    labour:=case p_request->>'workType' when 'Cut' then cutting when 'Stitch' then stitching else cutting+stitching end;
    batch_id:=gen_random_uuid();
    snapshot:=jsonb_build_object('workflow','independent','status','queued','productId',product.id::text,'productName',product.name,
      'sku',to_jsonb(product)->>'sku','variants',coalesce((select jsonb_agg(jsonb_build_object('sku',v.sku,'size',v.size) order by v.size)
        from online_sku_variants v where v.product_id=product.id::text and sizes ? v.size),'[]'::jsonb),
      'sizes',sizes,'acceptedSizes','{}'::jsonb,'rejectedSizes','{}'::jsonb,'reworkSizes','{}'::jsonb,
      'workType',p_request->>'workType','fabricId',fabric.id::text,'fabricName',fabric.name,'fabricCostPerMetre',fabric_rate,
      'plannedMetres',metres,'cuttingRate',cutting,'stitchingRate',stitching,
      'accessoriesCost',p_request->'accessoriesCost','packagingCost',p_request->'packagingCost','otherCost',p_request->'otherCost',
      'carriedCost',0,'estimatedTotalCost',metres*fabric_rate+total*labour+extras,
      'estimatedCostPerPiece',(metres*fabric_rate+total*labour+extras)/total,
      'tailor',p_request->>'tailor','date',p_request->>'date','parentBatchId',null,
      'platform',coalesce(p_request->>'platform','Shopify / Website'),'orderNumber',coalesce(p_request->>'orderNumber',''),'priority','3');
    insert into tailor_production_costing_batches(id,task_id,data) values(batch_id,null,snapshot);
  else
    batch_id:=(p_request->>'batchId')::uuid;
    select * into batch from tailor_production_costing_batches where id=batch_id for update;
    if not found then raise exception 'Batch not found'; end if;
    if batch.task_id is not null then raise exception 'Historical linked batches are read-only; create an independent production record'; end if;
    if p_role='staff' and batch.data->>'tailor' is distinct from p_actor then raise exception 'Start only your assigned batch' using errcode='42501'; end if;
    if batch.revision is distinct from (p_request->>'expectedRevision')::integer then raise exception 'REVISION_CONFLICT'; end if;
    snapshot:=batch.data;
    if action='start' then
      if snapshot->>'status'<>'queued' then raise exception 'Only queued batches can start'; end if;
      snapshot:=snapshot||jsonb_build_object('status','in_production','startedAt',now(),'startedBy',p_actor);
    elsif action in ('return-to-queue','cancel') then
      if snapshot->>'status' not in ('queued','in_production') then raise exception 'Batch is not active'; end if;
      if exists(select 1 from tailor_production_costing_receipts where tailor_production_costing_receipts.batch_id=batch.id) then raise exception 'Received production cannot be cancelled or returned'; end if;
      if action='return-to-queue' and snapshot->>'status'<>'in_production' then raise exception 'Only started batches can return to queue'; end if;
      snapshot:=snapshot||jsonb_build_object('status',case when action='cancel' then 'cancelled' else 'queued' end);
    else
      if snapshot->>'status'<>'in_production' then raise exception 'Start the batch before marking received'; end if;
      if p_request->'confirmed' is distinct from 'true'::jsonb then raise exception 'Confirm fabric deduction before receipt'; end if;
      accepted:=p_request->'accepted'; rejected:=p_request->'rejected'; rework:=p_request->'rework';
      accepted_total:=tailor_costing_quantity(accepted);
      finalized:=accepted_total+tailor_costing_quantity(rejected);
      if finalized+tailor_costing_quantity(rework)=0 then raise exception 'Enter received quantities'; end if;
      sizes:=snapshot->'sizes'; total:=tailor_costing_quantity(sizes);
      old_accepted:=snapshot->'acceptedSizes'; old_rejected:=snapshot->'rejectedSizes'; old_rework:=snapshot->'reworkSizes';
      for key in select k from (select jsonb_object_keys(accepted) k union select jsonb_object_keys(rejected) union select jsonb_object_keys(rework)) keys loop
        remaining:=coalesce((sizes->>key)::integer,0)-coalesce((old_accepted->>key)::integer,0)-coalesce((old_rejected->>key)::integer,0);
        if coalesce((accepted->>key)::integer,0)+coalesce((rejected->>key)::integer,0)+coalesce((rework->>key)::integer,0)>remaining then raise exception 'Receipt exceeds remaining quantity for size %',key; end if;
        old_accepted:=jsonb_set(old_accepted,array[key],to_jsonb(coalesce((old_accepted->>key)::integer,0)+coalesce((accepted->>key)::integer,0)));
        old_rejected:=jsonb_set(old_rejected,array[key],to_jsonb(coalesce((old_rejected->>key)::integer,0)+coalesce((rejected->>key)::integer,0)));
        old_rework:=jsonb_set(old_rework,array[key],to_jsonb(
          greatest(coalesce((old_rework->>key)::integer,0)-coalesce((accepted->>key)::integer,0)-coalesce((rejected->>key)::integer,0),0)
          +greatest(coalesce((rework->>key)::integer,0)-coalesce((old_rework->>key)::integer,0),0)));
      end loop;
      metres:=tailor_costing_number(p_request->'actualFabricMetres','actual fabric metres');
      if metres=0 and not exists(select 1 from tailor_production_costing_receipts where tailor_production_costing_receipts.batch_id=batch.id) then raise exception 'Enter positive actual fabric metres for the first receipt'; end if;
      select * into fabric from fabrics where id::text=snapshot->>'fabricId' and lower(type)='fabric' for update;
      if not found then raise exception 'Fabric inventory no longer exists'; end if;
      if fabric."currentLength" is null or fabric."currentLength"<metres or fabric."currentLength"::text in ('NaN','Infinity','-Infinity') then raise exception 'Insufficient fabric stock'; end if;
      if metres>0 then update fabrics set "currentLength"="currentLength"-metres,"updatedAt"=now() where id=fabric.id; end if;
      fabric_rate:=(snapshot->>'fabricCostPerMetre')::numeric;
      labour:=case snapshot->>'workType' when 'Cut' then (snapshot->>'cuttingRate')::numeric when 'Stitch' then (snapshot->>'stitchingRate')::numeric else (snapshot->>'cuttingRate')::numeric+(snapshot->>'stitchingRate')::numeric end;
      extras:=((snapshot->>'accessoriesCost')::numeric+(snapshot->>'packagingCost')::numeric+(snapshot->>'otherCost')::numeric)*finalized::numeric/total;
      actual_cost:=metres*fabric_rate+accepted_total*labour+extras;
      proof:=jsonb_build_object('workflow','independent','date',p_request->>'date','workType',snapshot->>'workType',
        'productId',snapshot->>'productId','productName',snapshot->>'productName','variants',snapshot->'variants',
        'accepted',accepted,'rejected',rejected,'rework',rework,'actualFabricMetres',metres,'fabricCostPerMetre',fabric_rate,
        'fabricCost',metres*fabric_rate,'earnedAmount',0,'estimatedLabourCost',accepted_total*labour,
        'cuttingRate',snapshot->'cuttingRate','stitchingRate',snapshot->'stitchingRate',
        'accessoriesCost',(snapshot->>'accessoriesCost')::numeric*finalized::numeric/total,
        'packagingCost',(snapshot->>'packagingCost')::numeric*finalized::numeric/total,
        'otherCost',(snapshot->>'otherCost')::numeric*finalized::numeric/total,
        'actualTotalCost',actual_cost,'actualCostPerAcceptedPiece',case when accepted_total>0 then actual_cost/accepted_total else null end,
        'carriedCost',0,'imageUrls',coalesce(p_request->'imageUrls','{}'::jsonb),'notes',coalesce(p_request->>'notes',''),
        'tailor',snapshot->>'tailor','actor',p_actor,'followOnBatchId',null);
      insert into tailor_production_costing_receipts(id,batch_id,request_id,data) values(gen_random_uuid(),batch.id,request_id,proof);
      snapshot:=snapshot||jsonb_build_object('acceptedSizes',old_accepted,'rejectedSizes',old_rejected,'reworkSizes',old_rework,
        'status',case when tailor_costing_quantity(old_accepted)+tailor_costing_quantity(old_rejected)=total then 'completed' else 'in_production' end);
    end if;
    update tailor_production_costing_batches set data=snapshot,revision=revision+1 where id=batch.id;
  end if;
  result:=jsonb_build_object('batchId',batch_id,'taskId',null,'followOnBatchId',null);
  insert into tailor_production_costing_requests(request_id,request,actor,result) values(request_id,p_request,p_actor,result);
  return tailor_production_costing_workspace();
end;
$$;

create or replace function public.tailor_start_task_work(p_request_id uuid,p_selections jsonb,p_tailor text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare request_data jsonb; saved inventory_operations%rowtype; selection jsonb; task tailor_floor_documents%rowtype;
  live_id text; quantity integer; remaining integer; result jsonb; started jsonb:='[]'::jsonb;
begin
  if p_role not in ('admin','staff') or nullif(btrim(p_actor),'') is null or nullif(btrim(p_tailor),'') is null then raise exception 'Select the tailor starting work'; end if;
  if p_role='staff' and p_tailor<>p_actor then raise exception 'Staff can only start their own work' using errcode='42501'; end if;
  if p_request_id is null or jsonb_typeof(p_selections) is distinct from 'array' or jsonb_array_length(p_selections) not between 1 and 100 then raise exception 'Select 1 to 100 tasks'; end if;
  if (select count(*) from jsonb_array_elements(p_selections))<>(select count(distinct value->>'taskId') from jsonb_array_elements(p_selections)) then raise exception 'A task appears more than once'; end if;
  request_data:=jsonb_build_object('action','tailor_start_task_work','selections',p_selections,'tailor',p_tailor,'actor',p_actor,'role',p_role);
  perform pg_advisory_xact_lock(hashtextextended('tailor-live-start:'||p_request_id::text,0));
  select * into saved from inventory_operations where id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another start'; end if;
    return saved.result;
  end if;
  for selection in select value from jsonb_array_elements(p_selections) order by value->>'taskId' loop
    select * into task from tailor_floor_documents where collection_name='priority_tasks' and document_id=selection->>'taskId' for update;
    if not found or task.data ? 'deletedAt' or task.data ? 'costingBatchId' then raise exception 'Selected task is unavailable'; end if;
    if task.data->>'status' not in ('pending','rejected') or task.data->>'status' is null then raise exception 'Selected task is no longer queued'; end if;
    if task.data->>'createdBy'='Order demand' and nullif(task.data->>'approvedBy','') is null then raise exception 'Approve the Shopify shortage before starting'; end if;
    if p_role='staff' and coalesce(task.data->>'assignee','Any') not in ('Any',p_actor) then raise exception 'Task is assigned to another tailor'; end if;
    quantity:=tailor_costing_quantity(jsonb_build_object('piece',selection->'quantity'));
    if quantity=0 or quantity>(task.data->>'quantity')::integer then raise exception 'Selected quantity exceeds queued task'; end if;
    remaining:=(task.data->>'quantity')::integer-quantity;
    live_id:=case when remaining>0 then 'task:'||p_request_id::text||':'||task.document_id else task.document_id end;
    perform set_config('poshakh.live_start',live_id,true);
    if remaining>0 then
      update tailor_floor_documents set data=data||jsonb_build_object('quantity',remaining),updated_at=now()
        where collection_name='priority_tasks' and document_id=task.document_id;
      insert into tailor_floor_documents(collection_name,document_id,data) values('priority_tasks',live_id,
        task.data||jsonb_build_object('quantity',quantity,'status','in_progress','assignee',p_tailor,'startedBy',p_tailor,'startedAt',now(),'taskStockWorkflow',2));
    else
      update tailor_floor_documents set data=data||jsonb_build_object('status','in_progress','assignee',p_tailor,'startedBy',p_tailor,'startedAt',now(),'taskStockWorkflow',2),
        updated_at=now() where collection_name='priority_tasks' and document_id=task.document_id;
    end if;
    started:=started||jsonb_build_array(jsonb_build_object('taskId',live_id,'sourceTaskId',task.document_id,'quantity',quantity));
  end loop;
  perform set_config('poshakh.live_start','',true);
  result:=jsonb_build_object('requestId',p_request_id,'tailor',p_tailor,'tasks',started);
  insert into inventory_operations(id,request,result,performed_by) values(p_request_id,request_data,result,p_actor);
  return result;
end;
$$;

create or replace function public.tailor_write_task_document(
  p_collection text,p_id text,p_data jsonb,p_patch boolean default false,p_actor text default 'Workspace'
) returns jsonb language plpgsql security definer set search_path=public as $$
declare previous jsonb; document jsonb; task tailor_floor_documents%rowtype; source jsonb;
  sizes jsonb; source_sizes jsonb:='{}'::jsonb; total integer; source_total integer:=0; quantity integer;
  product fabrics%rowtype; destination text; field text; item record; photo text;
begin
  perform pg_advisory_xact_lock(hashtextextended('floor:'||p_collection||':'||p_id,0));
  select data into previous from tailor_floor_documents where collection_name=p_collection and document_id=p_id for update;
  if p_collection<>'ledger' or coalesce(p_data->>'type',previous->>'type','')<>'production'
    or (previous is not null and previous->>'taskStockWorkflow' is distinct from '2') then
    return tailor_write_document_manual_stock(p_collection,p_id,p_data,p_patch,p_actor);
  end if;
  if p_patch and previous is null then raise exception 'Document not found'; end if;
  document:=coalesce(previous,'{}'::jsonb)||(p_data-array['inventoryReceived','inventoryVersion','taskStockWorkflow','taskStockReceived','costSnapshot','floorDeliveredAt']);
  if previous is not null and not p_patch then
    foreach field in array array['productId','product','platform','orderNumber','workType','sizes','totalPieces','pieceRate','tailor','sourceTasks','imageUrls','date'] loop
      if previous->field is distinct from p_data->field then raise exception 'Submission ID belongs to different work'; end if;
    end loop;
    return previous||jsonb_build_object('id',p_id);
  end if;
  if previous is not null and (previous-array['qcStatus','imageUrls','note','date','timestamp']) is distinct from
    (document-array['qcStatus','imageUrls','note','date','timestamp']) then raise exception 'Submitted work details are locked; correct photos or notes only'; end if;
  if document->>'workType' not in ('Cut','Stitch','Both') or document->>'workType' is null then raise exception 'Invalid work type'; end if;
  if document->>'platform' not in ('Shopify / Website','Amazon','Myntra','BR','FC') or document->>'platform' is null then raise exception 'Select a valid store or channel'; end if;
  sizes:=document->'sizes'; total:=tailor_costing_quantity(sizes);
  if total=0 or total is distinct from (document->>'totalPieces')::integer then raise exception 'Size quantities must equal total pieces'; end if;
  if nullif(btrim(document->>'product'),'') is null or nullif(btrim(document->>'tailor'),'') is null then raise exception 'Select a product and tailor'; end if;
  perform tailor_costing_number(to_jsonb((document->>'pieceRate')::numeric),'piece rate');
  document:=document||jsonb_build_object('taskStockWorkflow',2,'amount',total*(document->>'pieceRate')::numeric);
  if previous is null then
    if coalesce(document->>'qcStatus','pending')<>'pending' then raise exception 'New work must await QC approval'; end if;
    if jsonb_typeof(coalesce(document->'sourceTasks','[]'::jsonb))<>'array' then raise exception 'Invalid source tasks'; end if;
    if (select count(*) from jsonb_array_elements(coalesce(document->'sourceTasks','[]'::jsonb)))<>
      (select count(distinct value->>'taskId') from jsonb_array_elements(coalesce(document->'sourceTasks','[]'::jsonb))) then raise exception 'Duplicate source task'; end if;
    for source in select value from jsonb_array_elements(coalesce(document->'sourceTasks','[]'::jsonb)) order by value->>'taskId' loop
      select * into task from tailor_floor_documents where collection_name='priority_tasks' and document_id=source->>'taskId' for update;
      quantity:=tailor_costing_quantity(jsonb_build_object('piece',source->'quantity'));
      if task.document_id is null or task.data->>'status' is distinct from 'in_progress' or quantity=0 or quantity>(task.data->>'quantity')::integer then raise exception 'Selected task quantity is no longer available'; end if;
      if coalesce(task.data->>'product',task.data->>'product_name') is distinct from document->>'product'
        or coalesce(task.data->>'platform','Shopify / Website') is distinct from document->>'platform'
        or coalesce(task.data->>'workType','Both') is distinct from document->>'workType'
        or coalesce(task.data->>'orderNumber',task.data->>'order_number','') is distinct from coalesce(document->>'orderNumber','')
        or coalesce(task.data->>'startedBy',task.data->>'assignee') is distinct from document->>'tailor'
        or coalesce(nullif(task.data->>'pieceRate','')::numeric,case when document->>'workType'='Both' then 250 else 120 end) is distinct from (document->>'pieceRate')::numeric
        or (nullif(document->>'productId','') is not null and coalesce(task.data->>'productId',task.data->>'product_id') is distinct from document->>'productId')
      then raise exception 'QC must match its source tasks'; end if;
      source_total:=source_total+quantity;
      source_sizes:=jsonb_set(source_sizes,array[task.data->>'size'],to_jsonb(coalesce((source_sizes->>(task.data->>'size'))::integer,0)+quantity));
      perform set_config('poshakh.live_qc',task.document_id,true);
      update tailor_floor_documents set data=data||case when quantity=(data->>'quantity')::integer then '{"status":"completed"}'::jsonb
        else jsonb_build_object('quantity',(data->>'quantity')::integer-quantity) end,updated_at=now()
        where collection_name='priority_tasks' and document_id=task.document_id;
    end loop;
    perform set_config('poshakh.live_qc','',true);
    if source_total>0 and (source_total<>total or source_sizes<>sizes) then raise exception 'QC sizes must match selected task pieces'; end if;
  end if;
  if document->>'qcStatus' not in ('pending','approved','rejected') or document->>'qcStatus' is null then raise exception 'Invalid QC status'; end if;
  if previous->>'taskStockReceived'='true' and document->>'qcStatus'<>'approved' then raise exception 'Received stock cannot be rejected; use an explicit stock correction'; end if;
  if document->>'qcStatus'='approved' then
    foreach field in array case when document->>'workType'='Cut' then array['chest'] else array['chest','waist','hip'] end loop
      photo:=document->'imageUrls'->>field;
      if photo is null or length(photo)>2097152 or (photo !~ '^https://[^[:space:]/@]+(/[^[:space:]]*)?$'
        and photo !~ '^data:image/(jpeg|png);base64,[A-Za-z0-9+/]+={0,2}$') then raise exception 'Valid QC photo required: %',field; end if;
      if photo ~ '^https://' and length(photo)>4096 then raise exception 'QC URL too long'; end if;
      if photo ~ '^data:image/' and (length(split_part(photo,',',2))%4<>0
        or (photo ~ '^data:image/png' and encode(substring(decode(split_part(photo,',',2),'base64') from 1 for 8),'hex')<>'89504e470d0a1a0a')
        or (photo ~ '^data:image/jpeg' and encode(substring(decode(split_part(photo,',',2),'base64') from 1 for 3),'hex')<>'ffd8ff'))
      then raise exception 'Malformed QC photo'; end if;
    end loop;
    if document->>'workType'<>'Cut' and previous->>'taskStockReceived' is distinct from 'true' then
      destination:=case document->>'platform' when 'BR' then 'br' when 'FC' then 'fc' else 'online' end;
      if destination='online' then
        if (select count(*) from fabrics where type='outfit' and
          ((nullif(document->>'productId','') is not null and id::text=document->>'productId') or
          (nullif(document->>'productId','') is null and btrim(name)=btrim(document->>'product'))))<>1 then raise exception 'Match this task to a unique Online Readymade outfit before approval'; end if;
        select * into product from fabrics where type='outfit' and
          ((nullif(document->>'productId','') is not null and id::text=document->>'productId') or
          (nullif(document->>'productId','') is null and btrim(name)=btrim(document->>'product'))) for update;
        for item in select * from jsonb_each(sizes) order by key loop
          if coalesce((product."stockBreakdown"->>item.key)::numeric,0)<0
            or coalesce((product."stockBreakdown"->>item.key)::numeric,0)::text in ('NaN','Infinity','-Infinity') then raise exception 'Invalid current outfit stock'; end if;
          product."stockBreakdown":=jsonb_set(coalesce(product."stockBreakdown",'{}'::jsonb),array[item.key],to_jsonb(coalesce((product."stockBreakdown"->>item.key)::numeric,0)+item.value::numeric));
        end loop;
        update fabrics set "stockBreakdown"=product."stockBreakdown","updatedAt"=now() where id=product.id;
        document:=document||jsonb_build_object('productId',product.id::text);
      end if;
      insert into tailor_task_stock_receipts(ledger_id,destination,product_id,product_name,sizes,quantity)
        values(p_id,destination,document->>'productId',document->>'product',sizes,total);
      if destination<>'online' then
        insert into tailor_store_stock_receipts(ledger_id,store_id,product_id,product_name,sizes,quantity,data)
          values(p_id,destination,document->>'productId',document->>'product',sizes,total,
            jsonb_build_object('itemType','Tailoring stock','date',document->>'date','tailor',document->>'tailor','workType',document->>'workType'));
      end if;
      document:=document||jsonb_build_object('taskStockReceived',true,'floorDeliveredAt',now());
    end if;
  end if;
  insert into tailor_floor_documents(collection_name,document_id,data) values(p_collection,p_id,document)
    on conflict(collection_name,document_id) do update set data=excluded.data,updated_at=now();
  return document||jsonb_build_object('id',p_id);
end;
$$;

create function public.tailor_guard_task_stock_receipt() returns trigger
language plpgsql set search_path=public as $$
begin
  if tg_op='DELETE' and old.collection_name='ledger' and old.data->>'taskStockWorkflow'='2'
    and jsonb_array_length(coalesce(old.data->'sourceTasks','[]'::jsonb))>0 then
    raise exception 'Submitted task QC audit cannot be deleted; reject it or correct photos instead';
  end if;
  if old.collection_name='ledger' and old.data->>'taskStockReceived'='true'
    and exists(select 1 from tailor_task_stock_receipts where ledger_id=old.document_id) then
    if tg_op='DELETE' then raise exception 'Received task stock audit cannot be deleted'; end if;
    if (old.data-array['imageUrls','note','date','timestamp']) is distinct from (new.data-array['imageUrls','note','date','timestamp']) then
      raise exception 'Received task stock audit is locked';
    end if;
  end if;
  if tg_op='DELETE' then return old; else return new; end if;
end;
$$;
create trigger tailor_guard_task_stock_receipt before update or delete on public.tailor_floor_documents
for each row execute function public.tailor_guard_task_stock_receipt();

do $$
declare definition text;
begin
  definition:=pg_get_functiondef('public.tailor_production_costing_workspace()'::regprocedure);
  if position('''ready'',true' in definition)=0 then raise exception 'Unexpected production workspace version'; end if;
  definition:=replace(definition,'''ready'',true','''workflowVersion'',2,''ready'',true');
  definition:=replace(definition,'''hasImages'',true',
    '''hasImages'',exists(select 1 from jsonb_each(coalesce(r.data->''imageUrls'',''{}''::jsonb)) photo where nullif(photo.value #>> ''{}'','''') is not null)');
  execute definition;
  definition:=pg_get_functiondef('public.tailor_manage_task(text,text,jsonb,text)'::regprocedure);
  if position('''XXL'') then raise exception ''Invalid task size''' in definition)=0 then raise exception 'Unexpected task size validation'; end if;
  definition:=replace(definition,'''XXL'') then raise exception ''Invalid task size''','''XXL'', ''Custom size'') then raise exception ''Invalid task size''');
  if position('if p_updates ? ''product'' or p_updates ? ''productId'' then' in definition)=0 then raise exception 'Unexpected task product validation'; end if;
  definition:=replace(definition,'if p_updates ? ''product'' or p_updates ? ''productId'' then',
    'if (p_updates ? ''product'' or p_updates ? ''productId'') and coalesce(updated_data->>''platform'','''') not in (''BR'',''FC'') then');
  definition:=replace(definition,'updated_data := task_data || p_updates;',
    'updated_data := task_data || p_updates;
    if coalesce(updated_data->>''platform'','''') in (''BR'',''FC'') and nullif(btrim(updated_data->>''product''),'''') is null then raise exception ''Select a product for the store receipt''; end if;');
  execute definition;
end;
$$;
revoke all on function public.tailor_start_task_work(uuid,jsonb,text,text,text),
  public.tailor_write_task_document(text,text,jsonb,boolean,text), public.tailor_guard_task_stock_receipt() from public,anon,authenticated;
grant execute on function public.tailor_start_task_work(uuid,jsonb,text,text,text),
  public.tailor_write_task_document(text,text,jsonb,boolean,text) to service_role;

notify pgrst,'reload schema';
commit;
