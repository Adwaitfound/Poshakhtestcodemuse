begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';
alter table public.tailor_production_batches add column if not exists live_sizes jsonb not null default '{}';
alter table public.tailor_production_batches add column if not exists stitching_rate numeric not null default 0 check (stitching_rate>=0);

create or replace function public.tailor_start_live(p_request_id uuid,p_groups jsonb,p_tailor text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  request_data jsonb:=jsonb_build_object('action','tailor_start_live','groups',p_groups,'tailor',trim(p_tailor),'actor',p_actor,'role',p_role);
  saved public.inventory_operations%rowtype; group_data jsonb; selection jsonb;
  task public.tailor_floor_documents%rowtype; outfit public.fabrics%rowtype; fabric public.fabrics%rowtype; batch public.tailor_production_batches%rowtype;
  batch_id text; stitch_batch_id text; task_id text; live_task_id text; platform_name text; order_number text; work_type text;
  group_sizes jsonb; result_groups jsonb:='[]'; result_tasks jsonb:='[]'; result jsonb;
  started_at timestamptz; actual_metres numeric; fabric_rate numeric; recipe_metres numeric; piece_rate numeric;
  selected_quantity integer; remaining_quantity integer; group_total integer; group_index integer:=0; prior_live_start text; size_entry record; task_rate numeric;
begin
  if p_role not in ('admin','staff') then raise exception 'Tailor Floor access required'; end if;
  if nullif(trim(p_actor),'') is null or nullif(trim(p_tailor),'') is null then raise exception 'Select the tailor starting this work'; end if;
  if p_role='staff' and trim(p_tailor)<>trim(p_actor) then raise exception 'Staff can only start work under their own name'; end if;
  if jsonb_typeof(p_groups) is distinct from 'array' or jsonb_array_length(p_groups) not between 1 and 20 then raise exception 'Select 1 to 20 production groups'; end if;
  perform pg_advisory_xact_lock(hashtextextended('tailor-live-start:'||p_request_id::text,0));
  select * into saved from public.inventory_operations where id=p_request_id for update;
  if found then if saved.request is distinct from request_data then raise exception 'Live-start request ID belongs to a different production start'; end if; return saved.result; end if;

  for group_data in select value from jsonb_array_elements(p_groups) loop
    group_index:=group_index+1; work_type:=group_data->>'workType'; platform_name:=group_data->>'platform'; order_number:=trim(coalesce(group_data->>'orderNumber',''));
    actual_metres:=nullif(group_data->>'actualFabricUsed','')::numeric; piece_rate:=nullif(group_data->>'pieceRate','')::numeric;
    if work_type not in ('Cut','Stitch','Both') or nullif(trim(group_data->>'productId'),'') is null or nullif(trim(platform_name),'') is null
      or jsonb_typeof(group_data->'selections') is distinct from 'array' or jsonb_array_length(group_data->'selections') not between 1 and 100 then raise exception 'Each start needs a product, work type, platform and selected tasks'; end if;
    if (select count(*) from jsonb_array_elements(group_data->'selections'))<>(select count(distinct value->>'taskId') from jsonb_array_elements(group_data->'selections')) then raise exception 'A task appears more than once in a production group'; end if;
    select * into outfit from public.fabrics where id::text=group_data->>'productId' and type='outfit' for update;
    if not found then raise exception 'Select a valid inventory outfit'; end if;
    if piece_rate is null then piece_rate:=case when work_type='Both' then 250 else 120 end; end if;
    if piece_rate<0 then raise exception 'Tailoring rate cannot be negative'; end if;
    group_sizes:='{}'; group_total:=0; stitch_batch_id:=null;

    for task_id in select value->>'taskId' from jsonb_array_elements(group_data->'selections') order by value->>'taskId' loop
      select * into task from public.tailor_floor_documents where collection_name='priority_tasks' and document_id=task_id for update;
      if not found then raise exception 'Selected task % no longer exists',task_id; end if;
      if task.data ? 'deletedAt' then raise exception 'Deleted tasks cannot be started'; end if;
      if task.data->>'createdBy'='Order demand' and task.data->>'platform'='Shopify / Website'
        and (task.data->>'approvedBy' is null or coalesce((task.data->>'approvedQuantity')::integer,0)<coalesce((task.data->>'quantity')::integer,0)) then raise exception 'Approve the Shopify shortage request before starting production'; end if;
      if coalesce(task.data->>'status','') not in ('pending','rejected') then raise exception 'Selected task % is no longer queued',task_id; end if;
      if task.data->>'productId' is distinct from outfit.id::text or coalesce(task.data->>'workType','Both')<>work_type
        or coalesce(task.data->>'platform','Shopify / Website')<>platform_name or trim(coalesce(task.data->>'orderNumber',''))<>order_number then raise exception 'Selected tasks must match the same outfit, platform, order and work type'; end if;
      task_rate:=coalesce(nullif(task.data->>'pieceRate','')::numeric,case when work_type='Both' then 250 else 120 end);
      if task_rate<>piece_rate then raise exception 'Labour rate changed; refresh the task before starting production'; end if;
      select value into selection from jsonb_array_elements(group_data->'selections') where value->>'taskId'=task_id;
      selected_quantity:=(selection->>'quantity')::integer;
      if selected_quantity is null or selected_quantity<=0 or selected_quantity>(task.data->>'quantity')::integer then raise exception 'Selected quantity exceeds the queued task'; end if;
      if task.data->>'size' not in ('XXS','XS','S','M','L','XL','XXL') then raise exception 'Selected task has an invalid size'; end if;
      if p_role='staff' and coalesce(task.data->>'assignee','Any') not in ('Any',trim(p_actor)) then raise exception 'This task is assigned to another tailor'; end if;
      if work_type='Stitch' then
        if nullif(task.data->>'productionBatchId','') is null then raise exception 'Stitch task is not linked to a cutting batch'; end if;
        if stitch_batch_id is null then stitch_batch_id:=task.data->>'productionBatchId'; elsif stitch_batch_id is distinct from task.data->>'productionBatchId' then raise exception 'Select Stitch tasks from one cutting batch'; end if;
      elsif nullif(task.data->>'productionBatchId','') is not null then raise exception 'This task already belongs to a production batch'; end if;
      group_sizes:=jsonb_set(group_sizes,array[task.data->>'size'],to_jsonb(coalesce((group_sizes->>(task.data->>'size'))::integer,0)+selected_quantity),true);
      group_total:=group_total+selected_quantity;
    end loop;

    started_at:=now();
    if work_type='Stitch' then
      select * into batch from public.tailor_production_batches where id=stitch_batch_id for update;
      if not found or batch.work_type<>'Cut' or batch.outfit_id<>outfit.id::text or batch.platform<>platform_name or batch.order_number<>order_number then raise exception 'Select the matching cutting batch before starting Stitch work'; end if;
      if not exists(select 1 from public.tailor_floor_documents proof where proof.collection_name='ledger' and proof.document_id=batch.cut_document_id and proof.data->>'qcStatus'='approved') then raise exception 'Approve the cutting proof before starting Stitch work'; end if;
      if batch.live_sizes<>'{}' and batch.stitching_rate is distinct from piece_rate then raise exception 'Stitch labour rate differs from the rate saved on the first Live start'; end if;
      for size_entry in select key,value from jsonb_each_text(group_sizes) loop
        if coalesce((batch.received_sizes->>size_entry.key)::integer,0)+coalesce((batch.live_sizes->>size_entry.key)::integer,0)+size_entry.value::integer>coalesce((batch.sizes->>size_entry.key)::integer,0) then
          raise exception 'Stitch selection exceeds remaining approved cut quantity for size %',size_entry.key;
        end if;
        batch.live_sizes:=jsonb_set(coalesce(batch.live_sizes,'{}'),array[size_entry.key],to_jsonb(coalesce((batch.live_sizes->>size_entry.key)::integer,0)+size_entry.value::integer),true);
      end loop;
      update public.tailor_production_batches set live_sizes=batch.live_sizes,stitching_rate=piece_rate where id=batch.id;
      batch_id:=stitch_batch_id; fabric_rate:=batch.fabric_rate; actual_metres:=0;
    else
      if actual_metres is null or actual_metres<=0 then raise exception 'Measured fabric metres are required before starting Cut or Both work'; end if;
      if nullif(trim(outfit."parentFabricId"),'') is null and nullif(trim(group_data->>'fabricId'),'') is null then raise exception 'Choose the fabric being cut for this style'; end if;
      if nullif(trim(outfit."parentFabricId"),'') is not null and nullif(trim(group_data->>'fabricId'),'') is not null and trim(group_data->>'fabricId')<>trim(outfit."parentFabricId") then raise exception 'This style''s recipe uses a different fabric; update it in Setup first'; end if;
      select * into fabric from public.fabrics where id::text=coalesce(nullif(trim(outfit."parentFabricId"),''),trim(group_data->>'fabricId')) and type='fabric' for update;
      if not found then raise exception 'Parent fabric not found'; end if;
      recipe_metres:=coalesce(nullif(outfit."lengthRequiredPerOutfit",0),actual_metres/group_total); fabric_rate:=coalesce(nullif(fabric."actualCostPerMeter",0),fabric."costPerMeter",0);
      batch_id:='live:'||p_request_id::text||':'||group_index::text;
      if exists(select 1 from public.tailor_production_batches where id=batch_id) then raise exception 'Live batch exists without its saved operation'; end if;
      insert into public.tailor_production_batches(id,outfit_id,fabric_id,platform,order_number,cut_document_id,work_type,sizes,fabric_used,fabric_per_piece,fabric_rate,cutting_rate,stitching_rate)
        values(batch_id,outfit.id::text,fabric.id::text,platform_name,order_number,'live-start:'||p_request_id::text||':'||group_index::text,work_type,group_sizes,actual_metres,recipe_metres,fabric_rate,case when work_type='Cut' then piece_rate else 0 end,case when work_type='Cut' then 0 else piece_rate end) returning * into batch;
      perform public.tailor_apply_stock('fabric:'||batch_id,fabric.id::text,null,-actual_metres,'fabric_issue',batch_id,p_actor,
        jsonb_build_object('batchId',batch_id,'liveStartRequestId',p_request_id,'plannedMetres',recipe_metres*group_total,'issuedMetres',actual_metres,'usageBasis','Measured at Live','rateSnapshot',fabric_rate,'productId',outfit.id::text,'sizes',group_sizes));
      insert into public.production_batches(id,"outfitId","outfitName","outfitImageUrl","fabricId","fabricName","fabricUsed","fabricCostPerMeter","fabricPerPiece","actualFabricPerPiece",variance,"sizeBreakdown","totalPieces","receivedBreakdown","totalReceivedPieces","fabricCostPerPiece","stitchingCostPerPiece","stitchingCostTotal","totalCostPerPiece","tailorName",status,"createdAt",created_at,"updatedAt",notes,data)
        values('tf:'||batch_id,outfit.id::text,outfit.name,outfit."imageUrl",fabric.id::text,fabric.name,actual_metres,fabric_rate,recipe_metres,actual_metres/group_total,actual_metres/group_total-recipe_metres,group_sizes,group_total,'{}',0,actual_metres*fabric_rate/group_total,piece_rate,case when work_type='Cut' then piece_rate*group_total else 0 end,actual_metres*fabric_rate/group_total+case when work_type='Cut' then piece_rate else 0 end,p_tailor,'In Progress',started_at,started_at,started_at,'Managed by Tailor Floor Live start',jsonb_build_object('managedByTailorFloor',true,'floorBatchId',batch_id,'liveStartRequestId',p_request_id));
      insert into public.production_line(id,name,type,"outfitId","outfitName","imageUrl","fromBatch","batchId","fabricId","fabricName","fabricLength","fabricCost","fabricCostPerMeter","tailorName","tailorCost","totalCost","totalPieces","sizeBreakdown","currentStage","createdAt",created_at,"updatedAt",notes)
        values('tf:'||batch_id,outfit.name,'outfit',outfit.id::text,outfit.name,outfit."imageUrl",true,'tf:'||batch_id,fabric.id::text,fabric.name,actual_metres::text,(actual_metres*fabric_rate)::text,fabric_rate::text,p_tailor,(case when work_type='Cut' then piece_rate*group_total else 0 end)::text,actual_metres*fabric_rate+case when work_type='Cut' then piece_rate*group_total else 0 end,group_total,group_sizes,case when work_type='Cut' then 'cutting' else 'stitching' end,started_at,started_at,started_at,'Managed by Tailor Floor Live start');
    end if;

    prior_live_start:=current_setting('poshakh.live_start',true);
    for selection in select value from jsonb_array_elements(group_data->'selections') order by value->>'taskId' loop
      task_id:=selection->>'taskId'; selected_quantity:=(selection->>'quantity')::integer;
      select * into task from public.tailor_floor_documents where collection_name='priority_tasks' and document_id=task_id for update;
      remaining_quantity:=(task.data->>'quantity')::integer-selected_quantity;
      live_task_id:=case when remaining_quantity>0 then 'live:'||p_request_id::text||':'||group_index::text||':'||task_id else task_id end;
      if remaining_quantity>0 and exists(select 1 from public.tailor_floor_documents where collection_name='priority_tasks' and document_id=live_task_id) then raise exception 'Live task ID already exists'; end if;
      if remaining_quantity>0 then update public.tailor_floor_documents set data=data||jsonb_build_object('quantity',remaining_quantity),updated_at=started_at where collection_name='priority_tasks' and document_id=task_id; end if;
      perform set_config('poshakh.live_start',live_task_id,true);
      if remaining_quantity>0 then
        insert into public.tailor_floor_documents(collection_name,document_id,data,updated_at) values('priority_tasks',live_task_id,task.data||jsonb_build_object('quantity',selected_quantity,'status','in_progress','assignee',trim(p_tailor),'startedBy',trim(p_tailor),'startedAt',started_at,'productionBatchId',batch_id,'liveStartRequestId',p_request_id,'liveSourceTaskId',task_id,'liveStartedFabricMetres',actual_metres),started_at);
      else
        update public.tailor_floor_documents set data=data||jsonb_build_object('status','in_progress','assignee',trim(p_tailor),'startedBy',trim(p_tailor),'startedAt',started_at,'productionBatchId',batch_id,'liveStartRequestId',p_request_id,'liveSourceTaskId',task_id,'liveStartedFabricMetres',actual_metres),updated_at=started_at where collection_name='priority_tasks' and document_id=task_id;
      end if;
      result_tasks:=result_tasks||jsonb_build_array(jsonb_build_object('taskId',live_task_id,'sourceTaskId',task_id,'quantity',selected_quantity,'size',task.data->>'size','productionBatchId',batch_id));
    end loop;
    perform set_config('poshakh.live_start',coalesce(prior_live_start,''),true);
    result_groups:=result_groups||jsonb_build_array(jsonb_build_object('batchId',batch_id,'productId',outfit.id::text,'product',outfit.name,'platform',platform_name,'orderNumber',order_number,'workType',work_type,'sizes',group_sizes,'totalPieces',group_total,'fabricUsed',actual_metres,'fabricRate',fabric_rate,'pieceRate',piece_rate));
  end loop;
  result:=jsonb_build_object('requestId',p_request_id,'tailor',trim(p_tailor),'groups',result_groups,'tasks',result_tasks);
  insert into public.inventory_operations(id,request,result,performed_by) values(p_request_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.tailor_start_live(uuid,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.tailor_start_live(uuid,jsonb,text,text,text) to service_role;

create or replace function public.tailor_guard_task_approval()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='INSERT' then
    if new.collection_name='priority_tasks' and new.data->>'createdBy'='Order demand' and new.data->>'platform'='Shopify / Website'
      and coalesce(new.data->>'status','') not in ('awaiting_approval','cancelled')
      and current_setting('poshakh.live_start',true) is distinct from new.document_id then
      raise exception 'Approve the Shopify shortage request before starting production';
    end if;
    return new;
  end if;
  if old.collection_name='priority_tasks' and (old.data->>'status'='awaiting_approval'
    or (old.data->>'status'='cancelled' and old.data->>'createdBy'='Order demand' and old.data->>'platform'='Shopify / Website'))
    and coalesce(new.data->>'status','') not in ('awaiting_approval','cancelled') then
    if new.data->>'status'<>'pending' or current_setting('poshakh.task_approval',true) is distinct from old.document_id then
      raise exception 'Approve the Shopify shortage request before starting production';
    end if;
  end if;
  return new;
end;
$$;

create or replace function public.tailor_guard_live_task()
returns trigger language plpgsql security definer set search_path=public as $$
begin
  if tg_op='UPDATE' and new.collection_name='priority_tasks' and new.data ? 'legacyStart' and not old.data ? 'legacyStart'
    and current_setting('poshakh.legacy_mark',true) is distinct from 'on' then
    raise exception 'Only pre-cutover tasks can use the legacy start';
  end if;
  if tg_op='INSERT' and new.collection_name='priority_tasks' and new.data->>'status'='in_progress' and current_setting('poshakh.live_start',true) is distinct from new.document_id then raise exception 'Use the atomic Start Live action to begin production'; end if;
  if tg_op='UPDATE' and old.collection_name='priority_tasks' then
    if old.data->>'status' is distinct from 'in_progress' and new.data->>'status'='in_progress' and current_setting('poshakh.live_start',true) is distinct from new.document_id then raise exception 'Use the atomic Start Live action to begin production'; end if;
    if old.data ? 'liveStartRequestId' and new.data is distinct from old.data and current_setting('poshakh.live_qc',true) is distinct from old.document_id
      and current_setting('poshakh.live_undo',true) is distinct from old.document_id then raise exception 'Started production cannot be edited outside QC or material reconciliation'; end if;
  end if;
  return new;
end;
$$;
revoke all on function public.tailor_guard_live_task() from public,anon,authenticated;
drop trigger if exists tailor_guard_live_task on public.tailor_floor_documents;
create trigger tailor_guard_live_task before insert or update on public.tailor_floor_documents for each row execute function public.tailor_guard_live_task();

do $$
declare definition text:=pg_get_functiondef('public.tailor_write_document(text,text,jsonb,boolean,text)'::regprocedure); anchor text; replacement text;
begin
  if position('liveStartRequestId' in definition)=0 then
    definition:=replace(definition,'  work text;',E'  work text;\n  prior_live_qc text;');
    anchor:=E'      if work = ''Stitch'' and task.data->>''productionBatchId'' is distinct from document->>''productionBatchId'' then raise exception ''Stitching batch must match source task''; end if;\n        sources_total := sources_total + quantity;';
    replacement:=E'      if work = ''Stitch'' and task.data->>''productionBatchId'' is distinct from document->>''productionBatchId'' then raise exception ''Stitching batch must match source task''; end if;\n        prior_live_qc:=current_setting(''poshakh.live_qc'',true); perform set_config(''poshakh.live_qc'',task.document_id,true);\n        sources_total := sources_total + quantity;';
    if position(anchor in definition)=0 then raise exception 'Live QC task guard anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);
    anchor:=E'      end loop;\n      if jsonb_array_length(sources) > 0 and (sources_total <> total or source_sizes <> document->''sizes'') then raise exception ''Production sizes must match selected task pieces''; end if;';
    replacement:=E'        perform set_config(''poshakh.live_qc'',coalesce(prior_live_qc,''''),true);\n      end loop;\n      if jsonb_array_length(sources) > 0 and (sources_total <> total or source_sizes <> document->''sizes'') then raise exception ''Production sizes must match selected task pieces''; end if;';
    if position(anchor in definition)=0 then raise exception 'Live QC task guard restore anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);
    anchor:=E'      else\n        batch_id := p_id;\n        select * into fabric from public.fabrics where id::text = product."parentFabricId" and type = ''fabric'' for update;';
    replacement:=E'      else\n        if nullif(document->>''liveStartRequestId'','''') is not null then\n          batch_id:=document->>''productionBatchId'';\n          select * into batch from public.tailor_production_batches where id=batch_id for update;\n          if not found or batch.outfit_id<>product.id::text or batch.work_type<>work or batch.platform<>document->>''platform'' or batch.order_number<>coalesce(document->>''orderNumber'','''') or batch.cut_document_id not like ''live-start:''||(document->>''liveStartRequestId'')||'':%'' then raise exception ''Live-start batch does not match QC submission''; end if;\n          if work=''Cut'' then update public.tailor_production_batches set cut_document_id=p_id where id=batch_id; batch.cut_document_id:=p_id; end if;\n          document:=document||jsonb_build_object(''costSnapshot'',jsonb_build_object(''fabricId'',batch.fabric_id,''fabricUsed'',batch.fabric_used,''fabricRate'',batch.fabric_rate,''fabricCostPerPiece'',batch.fabric_used*batch.fabric_rate/(select sum(value::numeric) from jsonb_each_text(batch.sizes)),''tailoringCostPerPiece'',case when work=''Stitch'' then batch.cutting_rate+rate when work=''Cut'' then batch.cutting_rate else rate end,''totalCostPerPiece'',batch.fabric_used*batch.fabric_rate/(select sum(value::numeric) from jsonb_each_text(batch.sizes))+case when work=''Stitch'' then batch.cutting_rate+rate when work=''Cut'' then batch.cutting_rate else rate end));\n        else\n          batch_id := p_id;\n          select * into fabric from public.fabrics where id::text = product."parentFabricId" and type = ''fabric'' for update;';
    if position(anchor in definition)=0 then raise exception 'Live-start QC reuse anchor not found'; end if;
        replacement:=replace(replacement,$find$document:=document||jsonb_build_object('costSnapshot'$find$,$insert$rate:=case when work='Cut' then batch.cutting_rate else batch.stitching_rate end;
          document:=document||jsonb_build_object('pieceRate',rate,'amount',rate*(document->>'totalPieces')::numeric,'costSnapshot'$insert$);
        replacement:=replace(replacement,$old$batch.cutting_rate+rate$old$,$new$batch.cutting_rate+batch.stitching_rate$new$);
        replacement:=replace(replacement,$old$else rate end$old$,$new$else batch.stitching_rate end$new$);
        if position('rate:=case when work=''Cut''' in replacement)=0 then raise exception 'Live rate snapshot replacement did not apply'; end if;
        definition:=replace(definition,anchor,replacement);
    anchor:=E'          jsonb_build_object(''batchId'',batch_id,''plannedMetres'',product."lengthRequiredPerOutfit" * total,''issuedMetres'',fabric_amount,\n            ''usageBasis'',case when nullif(document->>''actualFabricUsed'','''') is null then ''Recipe estimate'' else ''Measured usage'' end));\n      end if;\n      fabric_cpp := batch.fabric_used * batch.fabric_rate';
    replacement:=E'          jsonb_build_object(''batchId'',batch_id,''plannedMetres'',product."lengthRequiredPerOutfit" * total,''issuedMetres'',fabric_amount,\n            ''usageBasis'',case when nullif(document->>''actualFabricUsed'','''') is null then ''Recipe estimate'' else ''Measured usage'' end));\n        end if;\n      end if;\n      fabric_cpp := batch.fabric_used * batch.fabric_rate';
    if position(anchor in definition)=0 then raise exception 'Live-start issue boundary not found'; end if;
    definition:=replace(definition,anchor,replacement);
    anchor:='      update public.tailor_production_batches set received_sizes = batch.received_sizes where id = batch.id;';
    replacement:=E'      if nullif(document->>''liveStartRequestId'','''') is not null and batch.work_type=''Cut'' then\n        for size_entry in select * from jsonb_each_text(document->''sizes'') loop\n          if coalesce((batch.live_sizes->>size_entry.key)::integer,0)<size_entry.value::integer then raise exception ''QC exceeds started Stitch quantity for size %'',size_entry.key; end if;\n          batch.live_sizes:=jsonb_set(coalesce(batch.live_sizes,''{}''),array[size_entry.key],to_jsonb((batch.live_sizes->>size_entry.key)::integer-size_entry.value::integer),true);\n        end loop;\n      end if;\n      update public.tailor_production_batches set received_sizes=batch.received_sizes,live_sizes=batch.live_sizes where id=batch.id;';
    if position(anchor in definition)=0 then raise exception 'Live Stitch WIP receipt anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);
    anchor:=E'    if document->>''qcStatus'' = ''approved'' and coalesce(previous->>''inventoryReceived'',''false'') <> ''true'' and document->>''workType'' <> ''Cut'' then';
    replacement:=E'    if nullif(document->>''liveStartRequestId'','''') is not null then\n      select * into batch from public.tailor_production_batches where id=document->>''productionBatchId'' for update;\n      if not found or not exists(select 1 from public.inventory_operations where id=(document->>''liveStartRequestId'')::uuid and request->>''action''=''tailor_start_live'') then raise exception ''Live-start batch or operation not found''; end if;\n      rate:=case when document->>''workType''=''Cut'' then batch.cutting_rate else batch.stitching_rate end;\n      fabric_cpp:=batch.fabric_used*batch.fabric_rate/(select sum(value::numeric) from jsonb_each_text(batch.sizes));\n      labour_cpp:=case when document->>''workType''=''Stitch'' then batch.cutting_rate+batch.stitching_rate when document->>''workType''=''Cut'' then batch.cutting_rate else batch.stitching_rate end;\n      document:=document||jsonb_build_object(''pieceRate'',rate,''amount'',rate*(document->>''totalPieces'')::numeric,''costSnapshot'',jsonb_build_object(''fabricId'',batch.fabric_id,''fabricUsed'',batch.fabric_used,''fabricRate'',batch.fabric_rate,''fabricCostPerPiece'',fabric_cpp,''tailoringCostPerPiece'',labour_cpp,''totalCostPerPiece'',fabric_cpp+labour_cpp));\n    end if;\n    if document->>''qcStatus'' = ''approved'' and coalesce(previous->>''inventoryReceived'',''false'') <> ''true'' and document->>''workType'' <> ''Cut'' then';
    if position(anchor in definition)=0 then raise exception 'Live QC saved-cost override anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);
    anchor:=E'      if work <> ''Stitch'' then\n        insert into public.production_batches';
    replacement:=E'      if work <> ''Stitch'' and nullif(document->>''liveStartRequestId'','''') is null then\n        insert into public.production_batches';
    if position(anchor in definition)=0 then raise exception 'Live-start duplicate mirror guard anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);
    anchor:=E'      else\n        update public.production_line set "currentStage" = ''quality_check''';
    replacement:=E'      elsif work <> ''Stitch'' then\n        update public.production_batches set status=''In Progress'',"updatedAt"=now() where id=''tf:''||batch_id;\n        update public.production_line set "currentStage"=case when work=''Cut'' then ''quality_check'' else ''stitching'' end,"updatedAt"=now() where id=''tf:''||batch_id;\n      else\n        update public.production_line set "currentStage" = ''quality_check''';
    if position(anchor in definition)=0 then raise exception 'Live-start mirror reuse anchor not found'; end if;
    definition:=replace(definition,anchor,replacement);
    definition:=replace(definition,$old_labour$labour_cpp := case when work = 'Stitch' then batch.cutting_rate + rate else rate end;$old_labour$,
      $new_labour$labour_cpp := case when nullif(document->>'liveStartRequestId','') is not null then case when work='Stitch' then batch.cutting_rate+batch.stitching_rate when work='Cut' then batch.cutting_rate else batch.stitching_rate end else case when work = 'Stitch' then batch.cutting_rate + rate else rate end end;$new_labour$);
    execute definition;
  end if;
end;
$$;
-- Reverses a mistaken Live start before any QC: Cut/Both undo the whole batch, Stitch undoes one task.
create or replace function public.tailor_undo_live_start(p_request_id uuid,p_task_id text,p_returned_metres numeric,p_reason text,p_actor text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  request_data jsonb:=jsonb_build_object('action','tailor_undo_live_start','taskId',p_task_id,'returnedMetres',p_returned_metres,'reason',trim(coalesce(p_reason,'')),'actor',p_actor);
  saved public.inventory_operations%rowtype; task public.tailor_floor_documents%rowtype; source public.tailor_floor_documents%rowtype;
  batch public.tailor_production_batches%rowtype; fabric_event record; batch_id text; is_stitch boolean;
  returned numeric:=coalesce(p_returned_metres,0); remaining numeric; restored numeric; quantity integer;
  undone jsonb:='[]'; result jsonb; prior_undo text; merged_into text;
begin
  if nullif(trim(p_actor),'') is null then raise exception 'Actor required'; end if;
  if length(trim(coalesce(p_reason,'')))<3 then raise exception 'Give a reason for undoing this Live start'; end if;
  perform pg_advisory_xact_lock(hashtextextended('tailor-live-undo:'||p_request_id::text,0));
  select * into saved from public.inventory_operations where id=p_request_id for update;
  if found then if saved.request is distinct from request_data then raise exception 'Undo request ID belongs to a different operation'; end if; return saved.result; end if;

  select * into task from public.tailor_floor_documents where collection_name='priority_tasks' and document_id=p_task_id for update;
  if not found or nullif(task.data->>'liveStartRequestId','') is null then raise exception 'Only work started with Start Live can be undone'; end if;
  if task.data->>'status'<>'in_progress' then raise exception 'This Live work is no longer in progress'; end if;
  batch_id:=task.data->>'productionBatchId'; is_stitch:=coalesce(task.data->>'workType','Both')='Stitch';
  select * into batch from public.tailor_production_batches where id=batch_id for update;
  if not found then raise exception 'Live batch not found'; end if;

  if is_stitch then
    if returned<>0 then raise exception 'Stitch work has no fabric to return'; end if;
    quantity:=(task.data->>'quantity')::integer;
    if coalesce((batch.live_sizes->>(task.data->>'size'))::integer,0)<quantity then raise exception 'Live Stitch quantity is out of balance; reconcile before undoing'; end if;
    update public.tailor_production_batches set live_sizes=jsonb_set(live_sizes,array[task.data->>'size'],to_jsonb((live_sizes->>(task.data->>'size'))::integer-quantity)) where id=batch.id;
  else
    if batch.cut_document_id not like 'live-start:%' or batch.received_sizes<>'{}'
      or exists(select 1 from public.tailor_floor_documents where collection_name='ledger' and data->>'productionBatchId'=batch_id) then
      raise exception 'Pieces from this batch were already submitted for QC; record wastage instead of undoing';
    end if;
    if returned<0 or returned>batch.fabric_used then raise exception 'Returned fabric must be between 0 and % m',batch.fabric_used; end if;
    if exists(select 1 from public.tailor_floor_documents where collection_name='priority_tasks' and data->>'productionBatchId'=batch_id and data->>'liveStartRequestId' is not null and data->>'status'<>'in_progress') then
      raise exception 'Some pieces in this batch are no longer in progress';
    end if;
    if returned>0 then
      perform public.tailor_apply_stock('fabric-return:'||batch_id,batch.fabric_id,null,returned,'fabric_return',batch_id,p_actor,
        jsonb_build_object('batchId',batch_id,'issuedMetres',batch.fabric_used,'returnedMetres',returned,'wastageMetres',batch.fabric_used-returned,'reason',trim(p_reason),'undoRequestId',p_request_id));
      remaining:=returned;
      for fabric_event in select event.inventory_unit_id,-event.quantity_delta as consumed from public.inventory_events event
        join public.inventory_units unit on unit.id=event.inventory_unit_id
        where event.metadata->>'stockEvent'='fabric:'||batch_id and event.quantity_delta<0 and unit.status in ('available','reserved','back_room')
        order by event.inventory_unit_id loop
        exit when remaining<=0;
        restored:=least(remaining,fabric_event.consumed);
        update public.inventory_units set current_quantity=current_quantity+restored where id=fabric_event.inventory_unit_id;
        insert into public.inventory_events(inventory_unit_id,event_type,quantity_delta,reference_type,reference_id,performed_by,metadata)
          values(fabric_event.inventory_unit_id,'quantity_adjustment',restored,'tailor_floor',batch_id,p_actor,jsonb_build_object('aggregateSynced',true,'stockEvent','fabric-return:'||batch_id));
        remaining:=remaining-restored;
      end loop;
    end if;
    delete from public.production_line where id='tf:'||batch_id;
    delete from public.production_batches where id='tf:'||batch_id;
  end if;

  prior_undo:=current_setting('poshakh.live_undo',true);
  for task in select * from public.tailor_floor_documents where collection_name='priority_tasks' and data->>'status'='in_progress'
    and ((is_stitch and document_id=p_task_id) or (not is_stitch and data->>'productionBatchId'=batch_id and data->>'liveStartRequestId' is not null))
    order by document_id for update loop
    perform set_config('poshakh.live_undo',task.document_id,true);
    select * into source from public.tailor_floor_documents where collection_name='priority_tasks' and document_id=task.data->>'liveSourceTaskId'
      and document_id<>task.document_id and data->>'status' in ('pending','rejected') and not data ? 'deletedAt' and data->>'size'=task.data->>'size' for update;
    merged_into:=case when found then source.document_id end;
    if merged_into is not null then
      update public.tailor_floor_documents set data=data||jsonb_build_object('quantity',(data->>'quantity')::integer+(task.data->>'quantity')::integer),updated_at=now() where collection_name='priority_tasks' and document_id=source.document_id;
      update public.tailor_floor_documents set data=data||jsonb_build_object('status','cancelled','deletedAt',now(),'deletedBy',p_actor,'liveUndoneAt',now(),'liveUndoReason',trim(p_reason)),updated_at=now() where collection_name='priority_tasks' and document_id=task.document_id;
    else
      update public.tailor_floor_documents set data=(data-array['liveStartRequestId','liveSourceTaskId','startedBy','startedAt','liveStartedFabricMetres']
        -case when is_stitch then 'liveStartRequestId' else 'productionBatchId' end)
        ||jsonb_build_object('status','pending','liveUndoneAt',now(),'liveUndoneBy',p_actor,'liveUndoReason',trim(p_reason)),updated_at=now() where collection_name='priority_tasks' and document_id=task.document_id;
    end if;
    undone:=undone||jsonb_build_array(jsonb_build_object('taskId',task.document_id,'mergedInto',merged_into,'quantity',(task.data->>'quantity')::integer,'size',task.data->>'size'));
  end loop;
  perform set_config('poshakh.live_undo',coalesce(prior_undo,''),true);
  if jsonb_array_length(undone)=0 then raise exception 'No Live work was undone'; end if;
  result:=jsonb_build_object('requestId',p_request_id,'batchId',batch_id,'returnedMetres',case when is_stitch then 0 else returned end,'wastageMetres',case when is_stitch then 0 else batch.fabric_used-returned end,'tasks',undone);
  insert into public.inventory_operations(id,request,result,performed_by) values(p_request_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.tailor_undo_live_start(uuid,text,numeric,text,text) from public,anon,authenticated;
grant execute on function public.tailor_undo_live_start(uuid,text,numeric,text,text) to service_role;

-- Pre-cutover tasks with no outfit link or no cutting batch keep the old flow: start without fabric, fabric recorded at QC.
create or replace function public.tailor_start_legacy(p_request_id uuid,p_selections jsonb,p_tailor text,p_actor text,p_role text)
returns jsonb language plpgsql security definer set search_path=public as $$
declare
  request_data jsonb:=jsonb_build_object('action','tailor_start_legacy','selections',p_selections,'tailor',trim(p_tailor),'actor',p_actor,'role',p_role);
  saved public.inventory_operations%rowtype; selection jsonb; task public.tailor_floor_documents%rowtype;
  live_task_id text; selected_quantity integer; remaining integer; started_at timestamptz:=now(); prior_live_start text; result_tasks jsonb:='[]'; result jsonb;
begin
  if p_role not in ('admin','staff') then raise exception 'Tailor Floor access required'; end if;
  if nullif(trim(p_actor),'') is null or nullif(trim(p_tailor),'') is null then raise exception 'Select the tailor starting this work'; end if;
  if p_role='staff' and trim(p_tailor)<>trim(p_actor) then raise exception 'Staff can only start work under their own name'; end if;
  if jsonb_typeof(p_selections) is distinct from 'array' or jsonb_array_length(p_selections) not between 1 and 100 then raise exception 'Select 1 to 100 tasks'; end if;
  if (select count(*) from jsonb_array_elements(p_selections))<>(select count(distinct value->>'taskId') from jsonb_array_elements(p_selections)) then raise exception 'A task appears more than once'; end if;
  perform pg_advisory_xact_lock(hashtextextended('tailor-live-start:'||p_request_id::text,0));
  select * into saved from public.inventory_operations where id=p_request_id for update;
  if found then if saved.request is distinct from request_data then raise exception 'Start request ID belongs to a different production start'; end if; return saved.result; end if;
  prior_live_start:=current_setting('poshakh.live_start',true);
  for selection in select value from jsonb_array_elements(p_selections) order by value->>'taskId' loop
    select * into task from public.tailor_floor_documents where collection_name='priority_tasks' and document_id=selection->>'taskId' for update;
    if not found or task.data ? 'deletedAt' then raise exception 'Selected task no longer exists'; end if;
    if not task.data ? 'legacyStart' or (nullif(task.data->>'productId','') is not null and not (coalesce(task.data->>'workType','Both')='Stitch' and nullif(task.data->>'productionBatchId','') is null)) then
      raise exception 'This task is linked to an outfit; use Start Live and enter measured fabric';
    end if;
    if coalesce(task.data->>'status','') not in ('pending','rejected') then raise exception 'Selected task is no longer queued'; end if;
    if p_role='staff' and coalesce(task.data->>'assignee','Any') not in ('Any',trim(p_actor)) then raise exception 'This task is assigned to another tailor'; end if;
    selected_quantity:=(selection->>'quantity')::integer; remaining:=(task.data->>'quantity')::integer-coalesce(selected_quantity,0);
    if selected_quantity is null or selected_quantity<=0 or remaining<0 then raise exception 'Selected quantity exceeds the queued task'; end if;
    live_task_id:=case when remaining>0 then 'legacy:'||p_request_id::text||':'||task.document_id else task.document_id end;
    perform set_config('poshakh.live_start',live_task_id,true);
    if remaining>0 then
      update public.tailor_floor_documents set data=data||jsonb_build_object('quantity',remaining),updated_at=started_at where collection_name='priority_tasks' and document_id=task.document_id;
      insert into public.tailor_floor_documents(collection_name,document_id,data,updated_at) values('priority_tasks',live_task_id,task.data||jsonb_build_object('quantity',selected_quantity,'status','in_progress','assignee',trim(p_tailor),'startedBy',trim(p_tailor),'startedAt',started_at),started_at);
    else
      update public.tailor_floor_documents set data=data||jsonb_build_object('status','in_progress','assignee',trim(p_tailor),'startedBy',trim(p_tailor),'startedAt',started_at),updated_at=started_at where collection_name='priority_tasks' and document_id=task.document_id;
    end if;
    result_tasks:=result_tasks||jsonb_build_array(jsonb_build_object('taskId',live_task_id,'sourceTaskId',task.document_id,'quantity',selected_quantity));
  end loop;
  perform set_config('poshakh.live_start',coalesce(prior_live_start,''),true);
  result:=jsonb_build_object('requestId',p_request_id,'tailor',trim(p_tailor),'legacy',true,'tasks',result_tasks);
  insert into public.inventory_operations(id,request,result,performed_by) values(p_request_id,request_data,result,p_actor);
  return result;
end;
$$;
revoke all on function public.tailor_start_legacy(uuid,jsonb,text,text,text) from public,anon,authenticated;
grant execute on function public.tailor_start_legacy(uuid,jsonb,text,text,text) to service_role;

select set_config('poshakh.legacy_mark','on',true);
update public.tailor_floor_documents set data=data||'{"legacyStart":true}'
  where collection_name='priority_tasks' and not data ? 'deletedAt' and not data ? 'liveStartRequestId' and not data ? 'legacyStart'
    and data->>'status' in ('pending','rejected','in_progress')
    and (nullif(data->>'productId','') is null or (coalesce(data->>'workType','Both')='Stitch' and nullif(data->>'productionBatchId','') is null));
select set_config('poshakh.legacy_mark','',true);

notify pgrst,'reload schema';
commit;