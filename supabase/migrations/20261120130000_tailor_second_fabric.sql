begin;
set local lock_timeout = '5s';

create or replace function public.tailor_production_costing_commit(p_request jsonb,p_actor text,p_role text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  action text:=p_request->>'action'; request_id uuid; batch_id uuid;
  saved tailor_production_costing_requests%rowtype; batch tailor_production_costing_batches%rowtype;
  product fabrics%rowtype; fabric fabrics%rowtype; snapshot jsonb; result jsonb; proof jsonb;
  sizes jsonb; accepted jsonb; rejected jsonb; rework jsonb; old_accepted jsonb; old_rejected jsonb; old_rework jsonb;
  total integer; accepted_total integer; finalized integer; item record; key text; remaining integer;
  metres numeric; fabric_rate numeric; cutting numeric; stitching numeric; extras numeric; labour numeric; actual_cost numeric;
  second_fabric fabrics%rowtype; second_metres numeric; second_rate numeric; fabric_cost numeric;
  second_id text; fabric_line jsonb;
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
    fabric_cost:=metres*fabric_rate;
    if p_request ? 'secondFabric' then
      second_id:=p_request->'secondFabric'->>'fabricId';
      if jsonb_typeof(p_request->'secondFabric') is distinct from 'object' then raise exception 'Select a valid second fabric'; end if;
      if second_id=fabric.id::text then raise exception 'Choose two different fabrics'; end if;
      select * into second_fabric from fabrics where id::text=second_id and lower(type)='fabric';
      if not found then raise exception 'Select a valid second fabric'; end if;
      second_rate:=second_fabric."costPerMeter";
      if second_rate is null or second_rate<=0 or second_rate::text in ('NaN','Infinity','-Infinity') then raise exception 'Set a valid cost per metre for the second fabric'; end if;
      second_metres:=tailor_costing_number(p_request->'secondFabric'->'plannedMetres','second fabric planned metres');
      if second_metres=0 then raise exception 'Second fabric planned metres must be positive'; end if;
      fabric_cost:=fabric_cost+second_metres*second_rate;
    end if;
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
      'carriedCost',0,'estimatedTotalCost',fabric_cost+total*labour+extras,
      'estimatedCostPerPiece',(fabric_cost+total*labour+extras)/total,
      'tailor',p_request->>'tailor','date',p_request->>'date','parentBatchId',null,
      'platform',coalesce(p_request->>'platform','Shopify / Website'),'orderNumber',coalesce(p_request->>'orderNumber',''),'priority','3');
    if second_id is not null then
      snapshot:=snapshot||jsonb_build_object('plannedMetres',metres+second_metres,'plannedFabricCost',fabric_cost,
        'fabricPlan',jsonb_build_array(
          jsonb_build_object('fabricId',fabric.id::text,'fabricName',fabric.name,'plannedMetres',metres,'fabricCostPerMetre',fabric_rate),
          jsonb_build_object('fabricId',second_id,'fabricName',second_fabric.name,'plannedMetres',second_metres,'fabricCostPerMetre',second_rate)));
    end if;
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
      fabric_line:=snapshot->'fabricPlan'->1;
      second_id:=fabric_line->>'fabricId';
      if second_id is not null then
        second_metres:=tailor_costing_number(p_request->'actualSecondFabricMetres','actual second fabric metres');
        second_rate:=(fabric_line->>'fabricCostPerMetre')::numeric;
      elsif p_request ? 'actualSecondFabricMetres' then
        raise exception 'This batch has no second fabric';
      end if;
      if metres+coalesce(second_metres,0)=0 and not exists(select 1 from tailor_production_costing_receipts where tailor_production_costing_receipts.batch_id=batch.id) then raise exception 'Enter positive actual fabric metres for the first receipt'; end if;
      perform 1 from fabrics where id::text in (snapshot->>'fabricId',second_id) and lower(type)='fabric' order by id for update;
      select * into fabric from fabrics where id::text=snapshot->>'fabricId' and lower(type)='fabric';
      if not found then raise exception 'Fabric inventory no longer exists'; end if;
      if fabric."currentLength" is null or fabric."currentLength"<metres or fabric."currentLength"::text in ('NaN','Infinity','-Infinity') then raise exception 'Insufficient fabric stock'; end if;
      if second_id is not null then
        select * into second_fabric from fabrics where id::text=second_id and lower(type)='fabric';
        if not found then raise exception 'Second fabric inventory no longer exists'; end if;
        if second_fabric."currentLength" is null or second_fabric."currentLength"<second_metres or second_fabric."currentLength"::text in ('NaN','Infinity','-Infinity') then
          raise exception 'Insufficient fabric stock for %',second_fabric.name;
        end if;
        if second_metres>0 then update fabrics set "currentLength"="currentLength"-second_metres,"updatedAt"=now() where id=second_fabric.id; end if;
      end if;
      if metres>0 then update fabrics set "currentLength"="currentLength"-metres,"updatedAt"=now() where id=fabric.id; end if;
      fabric_rate:=(snapshot->>'fabricCostPerMetre')::numeric;
      fabric_cost:=metres*fabric_rate+coalesce(second_metres*second_rate,0);
      labour:=case snapshot->>'workType' when 'Cut' then (snapshot->>'cuttingRate')::numeric when 'Stitch' then (snapshot->>'stitchingRate')::numeric else (snapshot->>'cuttingRate')::numeric+(snapshot->>'stitchingRate')::numeric end;
      extras:=((snapshot->>'accessoriesCost')::numeric+(snapshot->>'packagingCost')::numeric+(snapshot->>'otherCost')::numeric)*finalized::numeric/total;
      actual_cost:=fabric_cost+accepted_total*labour+extras;
      proof:=jsonb_build_object('workflow','independent','date',p_request->>'date','workType',snapshot->>'workType',
        'productId',snapshot->>'productId','productName',snapshot->>'productName','variants',snapshot->'variants',
        'accepted',accepted,'rejected',rejected,'rework',rework,'actualFabricMetres',metres+coalesce(second_metres,0),'fabricCostPerMetre',fabric_rate,
        'fabricCost',fabric_cost,'earnedAmount',0,'estimatedLabourCost',accepted_total*labour,
        'cuttingRate',snapshot->'cuttingRate','stitchingRate',snapshot->'stitchingRate',
        'accessoriesCost',(snapshot->>'accessoriesCost')::numeric*finalized::numeric/total,
        'packagingCost',(snapshot->>'packagingCost')::numeric*finalized::numeric/total,
        'otherCost',(snapshot->>'otherCost')::numeric*finalized::numeric/total,
        'actualTotalCost',actual_cost,'actualCostPerAcceptedPiece',case when accepted_total>0 then actual_cost/accepted_total else null end,
        'carriedCost',0,'imageUrls',coalesce(p_request->'imageUrls','{}'::jsonb),'notes',coalesce(p_request->>'notes',''),
        'tailor',snapshot->>'tailor','actor',p_actor,'followOnBatchId',null);
      if second_id is not null then
        proof:=proof||jsonb_build_object('fabricUsage',jsonb_build_array(
          jsonb_build_object('fabricId',fabric.id::text,'fabricName',snapshot->>'fabricName','actualMetres',metres,'fabricCost',metres*fabric_rate),
          jsonb_build_object('fabricId',second_id,'fabricName',fabric_line->>'fabricName','actualMetres',second_metres,'fabricCost',second_metres*second_rate)));
      end if;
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

do $$
declare definition text:=pg_get_functiondef('public.tailor_production_costing_workspace()'::regprocedure);
begin
  if position('''workflowVersion'',2' in definition)=0 then raise exception 'Unexpected production workspace version'; end if;
  execute replace(definition,'''workflowVersion'',2','''workflowVersion'',2,''supportsSecondFabric'',true');
end;
$$;

notify pgrst,'reload schema';
commit;
