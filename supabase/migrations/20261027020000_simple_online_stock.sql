begin;
set local lock_timeout = '5s';

-- Keep historical reservations for audit, but stop allocating stock to them.
create or replace view public.tailor_stock_commitments as
select orders.order_id, orders.platform, orders.order_number, reservation.product_id,
  reservation.size, reservation.quantity, 0::integer as allocated_quantity
from public.tailor_order_links orders
join public.tailor_order_reservations reservation on reservation.order_id = orders.order_id
where false;

-- Production still records quantities, QC and costs, independently of stock.
do $$
declare
  definition text := pg_get_functiondef('public.tailor_apply_stock(text,text,text,numeric,text,text,text,jsonb)'::regprocedure);
  anchor text := '  select * into product from public.fabrics where id::text = p_product for update;';
begin
  if position('Production quantities are recorded separately' in definition) = 0 then
    if position(anchor in definition) = 0 then raise exception 'Tailor stock writer anchor not found'; end if;
    definition := replace(definition, anchor, $manual$
  -- Production quantities are recorded separately; only confirmed sales move stock.
  if p_kind in ('fabric_issue','fabric_return','qc_receipt','assumed_dispatch') then return; end if;
$manual$ || anchor);
    execute definition;
  end if;
end;
$$;

do $$
declare
  definition text := pg_get_functiondef('public.tailor_write_document(text,text,jsonb,boolean,text)'::regprocedure);
  anchor text;
  replacement text;
begin
  if position('Manual stock; QC does not add or dispatch inventory' in definition) > 0 then return; end if;
  anchor := $old$
      if document->>'platform' = 'Myntra' then
        floor_order_id := public.tailor_myntra_order(document->>'orderNumber');
      else
        select id::text into floor_order_id from public.production_orders where
          regexp_replace(trim("orderNumber"),'^#','') = regexp_replace(trim(coalesce(document->>'orderNumber','')),'^#','')
          and case when document->>'platform' = 'Amazon' then platform = 'Amazon' else platform = 'Shopify' end limit 1;
      end if;
$old$;
  replacement := $new$
      select id::text into floor_order_id from public.production_orders where
        nullif(trim(document->>'orderNumber'),'') is not null
        and regexp_replace(trim("orderNumber"),'^#','') = regexp_replace(trim(document->>'orderNumber'),'^#','')
        and platform = case document->>'platform' when 'Amazon' then 'Amazon' when 'Myntra' then 'Myntra' else 'Shopify' end limit 1;
$new$;
  if position(anchor in definition) = 0 then raise exception 'Tailor QC order link anchor not found'; end if;
  definition := replace(definition, anchor, replacement);

  anchor := $old$
        if document->>'platform' = 'Myntra' then
          perform public.tailor_apply_stock('myntra-dispatch:' || p_id || ':' || size_entry.key,batch.outfit_id,size_entry.key,-quantity,'assumed_dispatch',floor_order_id,p_actor,
            jsonb_build_object('basis','Assumed dispatched at QC','documentId',p_id));
          insert into public.tailor_order_reservations(order_id,product_id,size,quantity,dispatched_quantity) values(floor_order_id,batch.outfit_id,size_entry.key,quantity,quantity)
            on conflict(order_id,product_id,size) do update set quantity = tailor_order_reservations.quantity + excluded.quantity, dispatched_quantity = tailor_order_reservations.dispatched_quantity + excluded.dispatched_quantity;
        end if;
$old$;
  if position(anchor in definition) = 0 then raise exception 'Tailor QC assumed dispatch anchor not found'; end if;
  definition := replace(definition, anchor, '');

  anchor := $old$
      select sum(quantity_delta * (metadata->'costSnapshot'->>'totalCostPerPiece')::numeric) / sum(quantity_delta),
        sum(quantity_delta * (metadata->'costSnapshot'->>'tailoringCostPerPiece')::numeric) / sum(quantity_delta)
        into mirror_cost,mirror_labour from public.tailor_stock_events where event_type = 'qc_receipt' and metadata->>'batchId' = batch.id;
$old$;
  replacement := $new$
      select sum((proof->>'totalPieces')::numeric * (proof->'costSnapshot'->>'totalCostPerPiece')::numeric) / sum((proof->>'totalPieces')::numeric),
        sum((proof->>'totalPieces')::numeric * (proof->'costSnapshot'->>'tailoringCostPerPiece')::numeric) / sum((proof->>'totalPieces')::numeric)
        into mirror_cost,mirror_labour from (
          select data as proof from public.tailor_floor_documents
          where collection_name='ledger' and document_id<>p_id and data->>'type'='production'
            and data->>'productionBatchId'=batch.id and data->>'qcStatus'='approved' and data->>'workType'<>'Cut'
          union all select document
        ) approvals;
$new$;
  if position(anchor in definition) = 0 then raise exception 'Tailor QC weighted cost anchor not found'; end if;
  definition := replace(definition, anchor, replacement);

  anchor := $old$
      document := document || jsonb_build_object('inventoryReceived',true,'dispatchBasis',case when document->>'platform' = 'Myntra' then 'Assumed dispatched at QC' else 'Awaiting confirmed dispatch' end);
$old$;
  if position(anchor in definition) = 0 then raise exception 'Tailor QC completion anchor not found'; end if;
  definition := replace(definition, anchor, $new$
      document := document || jsonb_build_object('inventoryReceived',true,'dispatchBasis','Manual stock; QC does not add or dispatch inventory');
$new$);

  anchor := $old$
        if document->>'platform' = 'Myntra' then
          perform public.tailor_refresh_myntra_items(floor_order_id);
          update public.tailor_order_links set state = 'dispatched',dispatch_basis = 'Assumed dispatched at QC' where tailor_order_links.order_id = floor_order_id;
          update public.production_orders set "outfitName" = coalesce("outfitName",document->>'product'),"outfitId" = coalesce("outfitId",batch.outfit_id),
            status = 'Order Shipped (Completed)', "stockDeductedAt" = now(),"updatedAt" = now(),
            data = coalesce(production_orders.data,'{}') || jsonb_build_object('dispatchBasis','Assumed dispatched at QC','saleValuePending',true)
            where id = order_row.id;
        end if;
$old$;
  if position(anchor in definition) = 0 then raise exception 'Tailor QC shipping status anchor not found'; end if;
  definition := replace(definition, anchor, '');
  execute definition;
end;
$$;

create or replace function public.tailor_sync_order(
  p_order_id text, p_lines jsonb, p_dispatch boolean default false,
  p_actor text default 'Platform sync', p_new_import boolean default false
) returns jsonb language plpgsql security definer set search_path=public as $$
declare
  order_row public.production_orders;
  link public.tailor_order_links;
  line jsonb;
  amount integer;
  previous_dispatch integer;
  channel text;
begin
  select * into order_row from public.production_orders where id::text=p_order_id for update;
  if not found then raise exception 'Order not found'; end if;
  select * into link from public.tailor_order_links where order_id=p_order_id for update;
  if order_row."stockDeductedAt" is not null or link.state in ('legacy','dispatched') then
    return jsonb_build_object('state',coalesce(link.state,'dispatched'));
  end if;
  if order_row.status='Cancelled' then
    update public.tailor_order_links set state='cancelled' where order_id=p_order_id;
    update public.tailor_floor_documents set data=data || '{"status":"cancelled"}',updated_at=now()
      where collection_name='priority_tasks' and data->>'linkedOrderId'=p_order_id
        and data->>'createdBy'='Order demand' and data->>'status'='pending';
    return jsonb_build_object('state','cancelled');
  end if;
  if not p_dispatch then return jsonb_build_object('state','unreserved'); end if;
  if p_new_import and coalesce(order_row."createdAt"::timestamptz,now()) < (select enabled_at from public.tailor_inventory_settings) then
    return jsonb_build_object('state','legacy');
  end if;
  if link.dispatch_basis='Dispatch reversed manually' and p_actor<>'Manual dispatch' then
    return jsonb_build_object('state','correction_requires_manual_dispatch');
  end if;
  if jsonb_typeof(p_lines) is distinct from 'array' or jsonb_array_length(p_lines)=0 then
    raise exception 'Match all order products and sizes before dispatch';
  end if;
  if exists(select 1 from jsonb_array_elements(p_lines) entry group by entry->>'productId',entry->>'size' having count(*)>1) then
    raise exception 'Combine duplicate product and size lines before dispatch';
  end if;
  if exists(select 1 from public.tailor_order_reservations prior where prior.order_id=p_order_id
    and prior.dispatched_quantity>0 and not exists(select 1 from jsonb_array_elements(p_lines) entry
      where entry->>'productId'=prior.product_id and entry->>'size'=prior.size)) then
    raise exception 'Partially dispatched products cannot be removed from the order';
  end if;
  channel := case when lower(order_row.platform) like '%amazon%' then 'Amazon' when lower(order_row.platform) like '%myntra%' then 'Myntra' else 'Shopify' end;
  insert into public.tailor_order_links(order_id,platform,order_number)
    values(p_order_id,channel,regexp_replace(trim(coalesce(order_row."orderNumber",p_order_id)),'^#',''))
    on conflict(order_id) do nothing;
  for line in select value from jsonb_array_elements(p_lines) order by value->>'productId',value->>'size' loop
    if nullif(trim(line->>'productId'),'') is null or nullif(trim(line->>'size'),'') is null
      or coalesce((line->>'quantity')::numeric,0)<=0 or (line->>'quantity')::numeric<>trunc((line->>'quantity')::numeric)
      or (line->>'quantity')::numeric>10000 then
      raise exception 'Every order line requires a matched product, size and positive whole quantity';
    end if;
    select dispatched_quantity into previous_dispatch from public.tailor_order_reservations
      where order_id=p_order_id and product_id=line->>'productId' and size=line->>'size' for update;
    if coalesce(previous_dispatch,0)>(line->>'quantity')::integer then raise exception 'Quantity is below the amount already dispatched'; end if;
    amount := (line->>'quantity')::integer-coalesce(previous_dispatch,0);
    if amount>0 then
      perform public.tailor_apply_stock('dispatch:' || p_order_id || ':' || (line->>'productId') || ':' || (line->>'size') || ':' || (line->>'quantity'),
        line->>'productId',line->>'size',-amount,'dispatch',p_order_id,p_actor);
    end if;
    insert into public.tailor_order_reservations(order_id,product_id,size,quantity,dispatched_quantity)
      values(p_order_id,line->>'productId',line->>'size',(line->>'quantity')::integer,(line->>'quantity')::integer)
      on conflict(order_id,product_id,size) do update set quantity=excluded.quantity,dispatched_quantity=excluded.dispatched_quantity;
  end loop;
  update public.tailor_order_links set state='dispatched',dispatch_basis='Confirmed platform dispatch' where order_id=p_order_id;
  update public.production_orders set "stockDeductedAt"=now(),"updatedAt"=now() where id=order_row.id;
  return jsonb_build_object('state','dispatched');
end;
$$;

-- New entry points fail closed on an older database instead of moving stock.
create or replace function public.tailor_write_document_manual_stock(
  p_collection text,p_id text,p_data jsonb,p_patch boolean default false,p_actor text default 'Workspace'
) returns jsonb language sql security definer set search_path=public as $$
  select public.tailor_write_document(p_collection,p_id,p_data,p_patch,p_actor);
$$;
create or replace function public.tailor_start_live_manual_stock(
  p_request_id uuid,p_groups jsonb,p_tailor text,p_actor text,p_role text
) returns jsonb language sql security definer set search_path=public as $$
  select public.tailor_start_live(p_request_id,p_groups,p_tailor,p_actor,p_role);
$$;
create or replace function public.tailor_undo_live_start_manual_stock(
  p_request_id uuid,p_task_id text,p_returned_metres numeric,p_reason text,p_actor text
) returns jsonb language sql security definer set search_path=public as $$
  select public.tailor_undo_live_start(p_request_id,p_task_id,p_returned_metres,p_reason,p_actor);
$$;
revoke all on function public.tailor_write_document_manual_stock(text,text,jsonb,boolean,text),
  public.tailor_start_live_manual_stock(uuid,jsonb,text,text,text),
  public.tailor_undo_live_start_manual_stock(uuid,text,numeric,text,text) from public,anon,authenticated;
grant execute on function public.tailor_write_document_manual_stock(text,text,jsonb,boolean,text),
  public.tailor_start_live_manual_stock(uuid,jsonb,text,text,text),
  public.tailor_undo_live_start_manual_stock(uuid,text,numeric,text,text) to service_role;

revoke all on public.tailor_stock_commitments from public,anon,authenticated;
grant select on public.tailor_stock_commitments to service_role;
revoke all on function public.tailor_sync_order(text,jsonb,boolean,text,boolean) from public,anon,authenticated;
grant execute on function public.tailor_sync_order(text,jsonb,boolean,text,boolean) to service_role;
notify pgrst,'reload schema';
commit;
