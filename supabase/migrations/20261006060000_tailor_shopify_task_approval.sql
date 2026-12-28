do $$
declare
  definition text := pg_get_functiondef('public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure);
  creation_anchor text := '''status'',''pending'',''assignee'',''Any''';
  update_anchor text := 'jsonb_build_object(''quantity'',amount,''status'',''pending'')';
begin
  if position('awaiting_approval' in definition) = 0 then
    if position(creation_anchor in definition) = 0 or position(update_anchor in definition) = 0 then
      raise exception 'Shopify shortage approval anchor not found';
    end if;
    definition := replace(definition, 'data->>''status'' = ''pending''', 'data->>''status'' in (''pending'',''awaiting_approval'')');
    definition := replace(definition, creation_anchor,
      '''status'',case when channel = ''Shopify'' then ''awaiting_approval'' else ''pending'' end,''assignee'',''Any''');
    definition := replace(definition, update_anchor,
      'jsonb_build_object(''quantity'',amount,''status'',case when channel <> ''Shopify'' then ''pending''
        when tailor_floor_documents.data->>''status'' = ''pending'' and amount <= coalesce((tailor_floor_documents.data->>''approvedQuantity'')::integer,(tailor_floor_documents.data->>''quantity'')::integer)
          then ''pending'' else ''awaiting_approval'' end)');
    definition := replace(definition, 'in (''pending'',''completed'',''cancelled'')', 'in (''pending'',''awaiting_approval'',''completed'',''cancelled'')');
    execute definition;
  end if;
end;
$$;

create or replace function public.tailor_guard_task_approval()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'INSERT' then
    if new.collection_name = 'priority_tasks' and new.data->>'createdBy' = 'Order demand'
      and new.data->>'platform' = 'Shopify / Website' and coalesce(new.data->>'status', '') not in ('awaiting_approval', 'cancelled') then
      raise exception 'Approve the Shopify shortage request before starting production';
    end if;
    return new;
  end if;
  if old.collection_name = 'priority_tasks' and (old.data->>'status' = 'awaiting_approval'
    or (old.data->>'status' = 'cancelled' and old.data->>'createdBy' = 'Order demand' and old.data->>'platform' = 'Shopify / Website'))
    and coalesce(new.data->>'status', '') not in ('awaiting_approval', 'cancelled') then
    if new.data->>'status' <> 'pending' or current_setting('poshakh.task_approval', true) is distinct from old.document_id then
      raise exception 'Approve the Shopify shortage request before starting production';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.tailor_guard_task_approval() from public, anon, authenticated;
drop trigger if exists tailor_guard_task_approval on public.tailor_floor_documents;
create trigger tailor_guard_task_approval before insert or update on public.tailor_floor_documents
  for each row execute function public.tailor_guard_task_approval();

create or replace function public.tailor_approve_order_task(p_task_id text, p_expected_quantity integer, p_actor text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  task_data jsonb;
  linked_order text;
  order_lines jsonb;
  previous_approval text;
begin
  select data into task_data from public.tailor_floor_documents
    where collection_name = 'priority_tasks' and document_id = p_task_id;
  if not found or task_data->>'createdBy' is distinct from 'Order demand' or task_data->>'platform' is distinct from 'Shopify / Website'
    or nullif(task_data->>'linkedOrderId', '') is null then
    raise exception 'Shopify shortage request not found';
  end if;
  linked_order := task_data->>'linkedOrderId';
  perform 1 from public.production_orders where id::text = linked_order for update;
  if not found then raise exception 'Order not found'; end if;
  select coalesce(jsonb_agg(jsonb_build_object('productId', product_id, 'size', size, 'quantity', quantity)), '[]'::jsonb)
    into order_lines from public.tailor_order_reservations where order_id = linked_order and quantity > 0;
  perform public.tailor_sync_order(linked_order, order_lines, false, p_actor);
  select data into task_data from public.tailor_floor_documents
    where collection_name = 'priority_tasks' and document_id = p_task_id for update;
  if not exists (select 1 from public.tailor_order_links where order_id = linked_order and state = 'reserved') then
    update public.tailor_floor_documents set data = data || '{"status":"cancelled"}', updated_at = now()
      where collection_name = 'priority_tasks' and document_id = p_task_id and data->>'status' in ('pending', 'awaiting_approval');
    return jsonb_build_object('approved', false, 'status', 'cancelled');
  end if;
  if task_data->>'status' = 'cancelled' then return jsonb_build_object('approved', false, 'status', 'cancelled'); end if;
  if task_data->>'status' = 'pending' and task_data->>'approvedBy' is not null then
    return jsonb_build_object('approved', true, 'alreadyApproved', true);
  end if;
  if task_data->>'status' <> 'awaiting_approval' then raise exception 'Request is no longer awaiting approval'; end if;
  if p_expected_quantity is null or p_expected_quantity <= 0 or (task_data->>'quantity')::integer <> p_expected_quantity then
    raise exception 'Shortage quantity changed; refresh and review the request again';
  end if;
  previous_approval := current_setting('poshakh.task_approval', true);
  perform set_config('poshakh.task_approval', p_task_id, true);
  update public.tailor_floor_documents set data = data || jsonb_build_object(
    'status', 'pending', 'approvedBy', p_actor, 'approvedAt', now(), 'approvedQuantity', p_expected_quantity
  ), updated_at = now() where collection_name = 'priority_tasks' and document_id = p_task_id;
  perform set_config('poshakh.task_approval', coalesce(previous_approval, ''), true);
  return jsonb_build_object('approved', true, 'taskId', p_task_id);
end;
$$;
revoke all on function public.tailor_approve_order_task(text,integer,text) from public, anon, authenticated;
grant execute on function public.tailor_approve_order_task(text,integer,text) to service_role;
notify pgrst, 'reload schema';