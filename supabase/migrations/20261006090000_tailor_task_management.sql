create or replace function public.tailor_manage_task(p_task_id text, p_action text, p_updates jsonb, p_actor text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  task_data jsonb;
  updated_data jsonb;
  field_name text;
  product public.fabrics;
begin
  select data into task_data from public.tailor_floor_documents
    where collection_name = 'priority_tasks' and document_id = p_task_id for update;
  if not found then raise exception 'Task not found'; end if;
  if p_action = 'delete' and task_data ? 'deletedAt' then return task_data || jsonb_build_object('id', p_task_id); end if;
  if task_data ? 'deletedAt' or coalesce(task_data->>'status', '') not in ('pending', 'rejected', 'awaiting_approval') then
    raise exception 'Only queued tasks can be edited or deleted; work already started must be reconciled first';
  end if;
  if p_action = 'delete' then
    updated_data := task_data || jsonb_build_object('status', 'cancelled', 'deletedAt', now(), 'deletedBy', p_actor);
  elsif p_action = 'edit' then
    if p_updates is null or jsonb_typeof(p_updates) <> 'object' or p_updates = '{}'::jsonb then raise exception 'Task edits are required'; end if;
    for field_name in select jsonb_object_keys(p_updates) loop
      if field_name not in ('productId', 'product', 'size', 'quantity', 'workType', 'pieceRate', 'platform', 'orderNumber', 'assignee', 'priority') then
        raise exception 'Task field cannot be edited: %', field_name;
      end if;
      if (nullif(task_data->>'linkedOrderId', '') is not null or nullif(task_data->>'productionBatchId', '') is not null
        or task_data->>'createdBy' in ('Order demand', 'Cut workflow')) and field_name not in ('assignee', 'priority') then
        raise exception 'Linked order/cutting task details are managed by their source; only assignee and priority can be edited here';
      end if;
    end loop;
    updated_data := task_data || p_updates;
    if p_updates ? 'quantity' and (jsonb_typeof(p_updates->'quantity') <> 'number' or (p_updates->>'quantity') !~ '^[1-9][0-9]*$') then
      raise exception 'Task quantity must be a positive whole number';
    end if;
    if p_updates ? 'size' and coalesce(updated_data->>'size', '') not in ('XXS', 'XS', 'S', 'M', 'L', 'XL', 'XXL') then raise exception 'Invalid task size'; end if;
    if p_updates ? 'workType' and coalesce(updated_data->>'workType', '') not in ('Both', 'Cut', 'Stitch') then raise exception 'Invalid work type'; end if;
    if p_updates ? 'priority' and coalesce(updated_data->>'priority', '') not in ('1', '2', '3', '4') then raise exception 'Invalid priority'; end if;
    if p_updates ? 'assignee' and nullif(trim(updated_data->>'assignee'), '') is null then raise exception 'Select a tailor'; end if;
    if p_updates ? 'pieceRate' and (jsonb_typeof(p_updates->'pieceRate') is distinct from 'number' or (p_updates->>'pieceRate')::numeric < 0) then raise exception 'Invalid piece rate'; end if;
    if p_updates ? 'product' or p_updates ? 'productId' then
      select * into product from public.fabrics where type = 'outfit' and
        ((nullif(updated_data->>'productId', '') is not null and id::text = updated_data->>'productId')
          or (nullif(updated_data->>'productId', '') is null and lower(trim(name)) = lower(trim(updated_data->>'product'))));
      if not found then raise exception 'Select a valid inventory outfit'; end if;
      updated_data := updated_data || jsonb_build_object('productId', product.id::text, 'product', product.name);
    end if;
    updated_data := updated_data || jsonb_build_object('editedAt', now(), 'editedBy', p_actor);
  else raise exception 'Invalid task action';
  end if;
  update public.tailor_floor_documents set data = updated_data, updated_at = now()
    where collection_name = 'priority_tasks' and document_id = p_task_id;
  return updated_data || jsonb_build_object('id', p_task_id);
end;
$$;
revoke all on function public.tailor_manage_task(text,text,jsonb,text) from public, anon, authenticated;
grant execute on function public.tailor_manage_task(text,text,jsonb,text) to service_role;

create or replace function public.tailor_guard_deleted_task()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if old.collection_name = 'priority_tasks' and old.data ? 'deletedAt' then
    if tg_op = 'DELETE' then raise exception 'Deleted task audit cannot be removed'; end if;
    if new.data is distinct from old.data then raise exception 'Deleted task cannot be restarted or edited'; end if;
  end if;
  return case when tg_op = 'DELETE' then old else new end;
end;
$$;
revoke all on function public.tailor_guard_deleted_task() from public, anon, authenticated;
drop trigger if exists tailor_guard_deleted_task on public.tailor_floor_documents;
create trigger tailor_guard_deleted_task before update or delete on public.tailor_floor_documents
  for each row execute function public.tailor_guard_deleted_task();

do $$
declare
  definition text := pg_get_functiondef('public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure);
  anchor text := '      if amount > 0 then';
begin
  if position('deletedAt' in definition) = 0 then
    if position(anchor in definition) = 0 then raise exception 'Task dismissal sync anchor not found'; end if;
    execute replace(definition, anchor, $replacement$
      if exists (select 1 from public.tailor_floor_documents dismissed where dismissed.collection_name = 'priority_tasks'
        and dismissed.document_id = demand_task and dismissed.data ? 'deletedAt') then continue; end if;
      if amount > 0 then
$replacement$);
  end if;
end;
$$;
notify pgrst, 'reload schema';