begin;
set local lock_timeout = '5s';

-- A single MVCC snapshot: no customer fields, photos or stock writes.
create or replace function public.tailor_order_shortage_snapshot() returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object(
    'orders',coalesce((select jsonb_agg(jsonb_build_object(
      'id',o.id,'orderNumber',o."orderNumber",'platform',o.platform,'status',o.status,
      'fulfillmentStatus',o."fulfillmentStatus",'fulfillmentChannel',to_jsonb(o)->'fulfillmentChannel',
      'stockDeductedAt',o."stockDeductedAt",'outfitId',o."outfitId",
      'sku',to_jsonb(o)->'sku','quantity',o.quantity,
      'items',case when jsonb_typeof(o.items)='array' then (
        select jsonb_agg(jsonb_build_object('sku',i->'sku','outfitId',i->'outfitId',
          'quantity',i->'quantity','qty',i->'qty','currentQuantity',i->'currentQuantity') order by n)
        from jsonb_array_elements(o.items) with ordinality as item(i,n)
      ) else '[]'::jsonb end) order by o.id)
      from production_orders o where o.platform in ('Shopify','Amazon')
        and o."stockDeductedAt" is null
        and coalesce(o.status,'') !~* 'cancel|shipped|delivered|in transit|returned|refund|closed'
        and upper(coalesce(o."fulfillmentStatus",'')) not in ('FULFILLED','SHIPPED','CANCELLED','CANCELED')
        and not (o.platform='Amazon' and upper(coalesce(to_jsonb(o)->>'fulfillmentChannel',''))='AFN')),'[]'::jsonb),
    'products',coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'stockBreakdown',"stockBreakdown") order by id)
      from fabrics where type='outfit'),'[]'::jsonb),
    'variants',coalesce((select jsonb_agg(jsonb_build_object('sku',sku,'product_id',product_id,'size',size) order by sku)
      from online_sku_variants),'[]'::jsonb),
    'listings',coalesce((select jsonb_agg(jsonb_build_object('sku',sku,'product_id',product_id,'size',size) order by variant_id)
      from online_listing_variant_links),'[]'::jsonb),
    'titles',coalesce((select jsonb_agg(jsonb_build_object('title',title,'product_id',product_id) order by listing_id)
      from online_listing_links),'[]'::jsonb),
    'work',coalesce((select jsonb_agg(jsonb_build_object(
      'id',document_id,'collection',collection_name,'productId',coalesce(data->'productId',data->'product_id'),
      'product',coalesce(data->'product',data->'product_name'),'platform',data->'platform',
      'workType',coalesce(data->'workType',data->'work_type'),'status',data->'status',
      'quantity',data->'quantity','size',data->'size','sizes',data->'sizes','type',data->'type','qcStatus',data->'qcStatus')
      order by collection_name,document_id)
      from (
        select document_id,collection_name,data from tailor_floor_documents
          where collection_name='priority_tasks' and data->>'status' in ('pending','rejected','in_progress','awaiting_approval')
        union all
        select document_id,collection_name,list_data from tailor_floor_documents
          where collection_name='ledger' and list_data->>'type'='production' and list_data->>'qcStatus'='pending'
      ) work where not (data ?| array['deletedAt','voidedAt','costingBatchId'])
        and coalesce(data->>'workType',data->>'work_type','Both')<>'Cut'
        and data->>'platform' in ('Shopify / Website','Amazon','Myntra')
        and ((collection_name='priority_tasks' and data->>'status' in ('pending','rejected','in_progress','awaiting_approval'))
          or (collection_name='ledger' and data->>'type'='production' and data->>'qcStatus'='pending'))),'[]'::jsonb)
  );
$$;

create or replace function public.tailor_order_shortage_review() returns jsonb
language sql stable security definer set search_path=public as $$
  select jsonb_build_object('snapshot',s,'revision',md5(s::text)) from (select tailor_order_shortage_snapshot() s) source;
$$;

-- Only the server builds p_task. Lock the source tables briefly to reject a stale
-- preview, including concurrent approvals, order changes and inventory receipts.
create or replace function public.tailor_approve_shortage_review(
  p_request_id uuid,p_revision text,p_task jsonb,p_actor text
) returns jsonb language plpgsql security definer set search_path=public as $$
declare saved inventory_operations%rowtype; request_data jsonb; result jsonb; document jsonb; task_id text;
begin
  if p_request_id is null or nullif(btrim(p_actor),'') is null then raise exception 'Approval request and actor required'; end if;
  request_data:=jsonb_build_object('action','tailor-shortage-approval','revision',p_revision,'task',p_task,'actor',p_actor);
  perform pg_advisory_xact_lock(hashtextextended('tailor-shortage:'||p_request_id::text,0));
  select * into saved from inventory_operations where id=p_request_id;
  if found then
    if saved.request is distinct from request_data then raise exception 'Request ID belongs to another operation'; end if;
    return saved.result;
  end if;
  lock table production_orders,fabrics,online_sku_variants,online_listing_links,online_listing_variant_links,tailor_floor_documents in share row exclusive mode;
  if p_revision is distinct from md5(tailor_order_shortage_snapshot()::text) then
    raise exception 'SHORTAGE_CHANGED: refresh and review the current shortage';
  end if;
  if p_task->>'createdBy' is distinct from 'Order shortage review'
    or p_task->>'status' is distinct from 'pending' or p_task->>'approvedBy' is distinct from p_actor
    or p_task->>'workType' is distinct from 'Both' or p_task->>'platform' not in ('Shopify / Website','Amazon')
    or p_task->>'quantity' is null or (p_task->>'quantity')::integer<=0
    or not exists(select 1 from fabrics where id::text=p_task->>'productId' and type='outfit')
  then raise exception 'Invalid reviewed shortage task'; end if;
  task_id:='shortage:'||p_request_id::text;
  document:=p_task||jsonb_build_object('createdAt',now(),'approvedAt',now());
  perform tailor_write_task_document('priority_tasks',task_id,document,false,p_actor);
  result:=jsonb_build_object('taskId',task_id,'quantity',p_task->'quantity');
  insert into inventory_operations(id,request,result,performed_by) values(p_request_id,request_data,result,p_actor);
  return result;
end;
$$;

revoke all on function public.tailor_order_shortage_snapshot(),public.tailor_order_shortage_review(),
  public.tailor_approve_shortage_review(uuid,text,jsonb,text) from public,anon,authenticated;
grant execute on function public.tailor_order_shortage_snapshot(),public.tailor_order_shortage_review(),
  public.tailor_approve_shortage_review(uuid,text,jsonb,text) to service_role;
notify pgrst,'reload schema';
commit;
