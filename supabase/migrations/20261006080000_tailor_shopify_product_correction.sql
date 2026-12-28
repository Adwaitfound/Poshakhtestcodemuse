alter table public.tailor_order_links
  add column if not exists product_corrections jsonb not null default '{}';

create or replace function public.tailor_sync_matched_order(p_order_id text, p_lines jsonb, p_actor text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  previous_context text := current_setting('poshakh.matched_order', true);
  result jsonb;
begin
  perform set_config('poshakh.matched_order', p_order_id, true);
  result := public.tailor_sync_order(p_order_id, p_lines, false, p_actor);
  perform set_config('poshakh.matched_order', coalesce(previous_context, ''), true);
  return result;
end;
$$;
revoke all on function public.tailor_sync_matched_order(text,jsonb,text) from public, anon, authenticated;
grant execute on function public.tailor_sync_matched_order(text,jsonb,text) to service_role;

do $$
declare
  definition text := pg_get_functiondef('public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure);
  anchor text := '  update public.tailor_order_reservations set quantity = dispatched_quantity where order_id = p_order_id;';
begin
  if position('product_corrections' in definition) = 0 then
    if position(anchor in definition) = 0 then raise exception 'Product correction sync anchor not found'; end if;
    definition := replace(definition, anchor, $replacement$
  if link.product_corrections <> '{}'::jsonb and current_setting('poshakh.matched_order', true) is distinct from p_order_id then
    for line in select value from jsonb_array_elements(p_lines) loop
      if nullif(line->>'productId', '') is null or nullif(line->>'size', '') is null
        or (line->>'quantity')::integer is null or (line->>'quantity')::integer <= 0 then
        raise exception 'Every order line requires a matched product, size and positive quantity';
      end if;
    end loop;
    select coalesce(jsonb_agg(jsonb_build_object('productId', matched.product_id, 'size', matched.size, 'quantity', matched.quantity)), '[]'::jsonb)
      into p_lines from (
        select coalesce(link.product_corrections #>> array[item->>'productId', item->>'size'], item->>'productId') as product_id,
          item->>'size' as size, sum((item->>'quantity')::integer) as quantity
        from jsonb_array_elements(p_lines) as incoming(item) group by 1,2
      ) matched;
  end if;
  update public.tailor_order_reservations set quantity = dispatched_quantity where order_id = p_order_id;
$replacement$);
    execute definition;
  end if;
end;
$$;

do $$
declare
  definition text := pg_get_functiondef('public.tailor_approve_order_task(text,integer,text)'::regprocedure);
  anchor text := 'perform public.tailor_sync_order(linked_order, order_lines, false, p_actor);';
begin
  if position('tailor_sync_matched_order' in definition) = 0 then
    if position(anchor in definition) = 0 then raise exception 'Product correction approval anchor not found'; end if;
    execute replace(definition, anchor, 'perform public.tailor_sync_matched_order(linked_order, order_lines, p_actor);');
  end if;
end;
$$;

create or replace function public.tailor_correct_order_task_product(
  p_task_id text, p_product_id text, p_expected_quantity integer, p_actor text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  task_data jsonb;
  linked_order text;
  order_row public.production_orders;
  order_link public.tailor_order_links;
  target_product public.fabrics;
  old_product text;
  task_size text;
  corrections jsonb;
  order_lines jsonb;
  replacement_id text;
  replacement_data jsonb;
begin
  select data into task_data from public.tailor_floor_documents
    where collection_name = 'priority_tasks' and document_id = p_task_id;
  linked_order := task_data->>'linkedOrderId';
  if linked_order is null then raise exception 'Shopify shortage request not found'; end if;
  select * into order_row from public.production_orders where id::text = linked_order for update;
  if not found then raise exception 'Order not found'; end if;
  select data into task_data from public.tailor_floor_documents
    where collection_name = 'priority_tasks' and document_id = p_task_id for update;
  if task_data->>'createdBy' is distinct from 'Order demand' or task_data->>'platform' is distinct from 'Shopify / Website'
    or task_data->>'status' is distinct from 'awaiting_approval' then
    raise exception 'Only Shopify requests awaiting approval can change product';
  end if;
  if p_expected_quantity is null or p_expected_quantity <= 0 or (task_data->>'quantity')::integer is distinct from p_expected_quantity then
    raise exception 'Shortage quantity changed; refresh and review the request again';
  end if;
  select * into order_link from public.tailor_order_links where order_id = linked_order for update;
  if not found or order_link.state <> 'reserved' or order_row.status = 'Cancelled' or order_row."stockDeductedAt" is not null
    or upper(coalesce(order_row."fulfillmentStatus", '')) in ('FULFILLED', 'SHIPPED') then
    raise exception 'This order is no longer awaiting production';
  end if;
  select * into target_product from public.fabrics where id::text = p_product_id and type = 'outfit';
  if not found then raise exception 'Select a valid inventory outfit'; end if;
  old_product := task_data->>'productId';
  task_size := task_data->>'size';
  if not exists (select 1 from public.tailor_order_reservations where order_id = linked_order and product_id = old_product and size = task_size and quantity > 0) then
    raise exception 'Order mapping changed; refresh and review the request again';
  end if;
  if exists (select 1 from public.tailor_order_reservations where order_id = linked_order and product_id = old_product and size = task_size and dispatched_quantity > 0)
    or exists (select 1 from public.tailor_floor_documents where collection_name = 'priority_tasks' and data->>'linkedOrderId' = linked_order
      and data->>'productId' = old_product and data->>'size' = task_size and data->>'status' in ('pending', 'in_progress'))
    or exists (select 1 from public.tailor_production_batches where outfit_id = old_product and platform = 'Shopify / Website'
      and regexp_replace(trim(order_number), '^#', '') = order_link.order_number and coalesce((sizes->>task_size)::integer, 0) > 0) then
    raise exception 'Production or dispatch already started for this product; reconcile it before changing the mapping';
  end if;
  if old_product = p_product_id then return jsonb_build_object('taskId', p_task_id, 'requiresProduction', true); end if;
  select coalesce(jsonb_object_agg(source.key, case when source.value->>task_size = old_product
    then source.value || jsonb_build_object(task_size, p_product_id) else source.value end), '{}')
    into corrections from jsonb_each(order_link.product_corrections) source;
  corrections := jsonb_set(corrections, array[old_product], coalesce(corrections->old_product, '{}') || jsonb_build_object(task_size, p_product_id));
  select jsonb_agg(jsonb_build_object('productId', matched.product_id, 'size', matched.size, 'quantity', matched.quantity))
    into order_lines from (
      select case when product_id = old_product and size = task_size then p_product_id else product_id end as product_id,
        size, sum(quantity) as quantity from public.tailor_order_reservations
      where order_id = linked_order and quantity > 0 group by 1,2
    ) matched;
  update public.tailor_order_links set product_corrections = corrections where order_id = linked_order;
  perform public.tailor_sync_matched_order(linked_order, order_lines, p_actor);
  replacement_id := 'order-demand:' || linked_order || ':' || p_product_id || ':' || task_size;
  update public.tailor_floor_documents set data = data || jsonb_build_object(
    'productCorrectedBy', p_actor, 'productCorrectedAt', now(), 'correctedProductId', p_product_id, 'replacementTaskId', replacement_id
  ), updated_at = now() where collection_name = 'priority_tasks' and document_id = p_task_id;
  select data into replacement_data from public.tailor_floor_documents
    where collection_name = 'priority_tasks' and document_id = replacement_id;
  return jsonb_build_object('taskId', replacement_id, 'requiresProduction', coalesce(replacement_data->>'status' = 'awaiting_approval', false));
end;
$$;
revoke all on function public.tailor_correct_order_task_product(text,text,integer,text) from public, anon, authenticated;
grant execute on function public.tailor_correct_order_task_product(text,text,integer,text) to service_role;
notify pgrst, 'reload schema';