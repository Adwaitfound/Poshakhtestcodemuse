create or replace view public.tailor_myntra_dispatch_queue as
select task.document_id as task_id,
  regexp_replace(trim(task.data->>'orderNumber'), '^#', '') as order_number,
  product.id::text as product_id, product.name as product_name,
  task.data->>'size' as size,
  case when task.data->>'quantity' ~ '^[1-9][0-9]{0,8}$' then (task.data->>'quantity')::integer else 0 end as quantity,
  task.updated_at as created_at
from public.tailor_floor_documents task
join public.fabrics product on product.id::text = task.data->>'productId' and product.type = 'outfit'
left join public.tailor_order_links orders on orders.platform = 'Myntra'
  and orders.order_number = regexp_replace(trim(task.data->>'orderNumber'), '^#', '')
where task.collection_name = 'priority_tasks' and task.data->>'platform' = 'Myntra'
  and task.data->>'status' = 'pending'
  and coalesce(task.data->>'workType', 'Both') in ('Both', 'Cut')
  and nullif(task.data->>'startedAt', '') is null
  and nullif(trim(task.data->>'orderNumber'), '') is not null
  and task.data->>'size' in ('XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL')
  and task.data->>'quantity' ~ '^[1-9][0-9]{0,8}$'
  and orders.order_id is null
  and not exists (
    select 1 from public.tailor_floor_documents sibling
    where sibling.collection_name = 'priority_tasks' and sibling.data->>'platform' = 'Myntra'
      and regexp_replace(trim(sibling.data->>'orderNumber'), '^#', '') = regexp_replace(trim(task.data->>'orderNumber'), '^#', '')
      and (sibling.data->>'status' = 'in_progress' or (sibling.data->>'status' = 'pending'
        and (nullif(sibling.data->>'startedAt', '') is not null or sibling.data->>'workType' = 'Stitch')))
  )
  and not exists (
    select 1 from public.production_orders existing
    where lower(existing.platform) = 'myntra'
      and regexp_replace(trim(existing."orderNumber"), '^#', '') = regexp_replace(trim(task.data->>'orderNumber'), '^#', '')
      and (existing.status in ('Cancelled', 'Order Shipped (Completed)', 'Delivered', 'In Transit') or existing."stockDeductedAt" is not null)
  );

revoke all on public.tailor_myntra_dispatch_queue from public, anon, authenticated;
grant select on public.tailor_myntra_dispatch_queue to service_role;

create or replace function public.tailor_dispatch_myntra_task(p_task_id text, p_actor text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  task_data jsonb;
  candidate public.tailor_myntra_dispatch_queue;
  request_id text := 'myntra-task:' || p_task_id;
  dispatched_order text;
  result jsonb;
  target_order_number text;
  dispatched_tasks integer := 0;
begin
  select data into task_data from public.tailor_floor_documents
    where collection_name = 'priority_tasks' and document_id = p_task_id;
  if not found then raise exception 'Myntra task not found'; end if;
  target_order_number := regexp_replace(trim(task_data->>'orderNumber'), '^#', '');
  perform pg_advisory_xact_lock(hashtextextended('myntra-task-order:' || coalesce(target_order_number, p_task_id), 0));
  perform 1 from public.tailor_floor_documents task
    where task.collection_name = 'priority_tasks' and task.data->>'platform' = 'Myntra' and task.data->>'status' = 'pending'
      and regexp_replace(trim(task.data->>'orderNumber'), '^#', '') = target_order_number
    order by task.document_id for update;
  select reference_id into dispatched_order from public.tailor_stock_events where event_key = 'manual:' || request_id;
  if found then return jsonb_build_object('orderId', dispatched_order, 'alreadyDispatched', true); end if;
  select * into candidate from public.tailor_myntra_dispatch_queue where task_id = p_task_id;
  if not found then raise exception 'Myntra task is no longer eligible for existing-stock dispatch; refresh the dispatch list'; end if;
  for candidate in select * from public.tailor_myntra_dispatch_queue queue
    where queue.order_number = target_order_number order by queue.product_id, queue.size, queue.task_id
  loop
    request_id := 'myntra-task:' || candidate.task_id;
    result := public.tailor_manual_dispatch(request_id, candidate.order_number, candidate.product_id, candidate.size, candidate.quantity, p_actor);
    update public.tailor_floor_documents set data = data || jsonb_build_object(
      'status', 'completed', 'completionBasis', 'Dispatched from existing stock',
      'dispatchedAt', now(), 'dispatchOrderId', result->>'orderId', 'completedBy', p_actor
    ), updated_at = now() where collection_name = 'priority_tasks' and document_id = candidate.task_id;
    update public.tailor_stock_events set metadata = metadata || jsonb_build_object('taskId', candidate.task_id)
      where event_key = 'manual:' || request_id;
    dispatched_tasks := dispatched_tasks + 1;
  end loop;
  return result || jsonb_build_object('tasksDispatched', dispatched_tasks);
end;
$$;

revoke all on function public.tailor_dispatch_myntra_task(text, text) from public, anon, authenticated;
grant execute on function public.tailor_dispatch_myntra_task(text, text) to service_role;

notify pgrst, 'reload schema';