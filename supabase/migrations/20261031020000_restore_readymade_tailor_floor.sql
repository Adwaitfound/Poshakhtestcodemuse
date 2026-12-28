begin;
set local lock_timeout = '5s';

drop trigger if exists retired_tailor_floor_read_only on public.tailor_floor_documents;

revoke all on public.tailor_floor_documents from public, anon, authenticated;
grant all on public.tailor_floor_documents to service_role;

revoke all on function
  public.tailor_write_document(text,text,jsonb,boolean,text),
  public.tailor_write_document_manual_stock(text,text,jsonb,boolean,text),
  public.tailor_start_live(uuid,jsonb,text,text,text),
  public.tailor_start_live_manual_stock(uuid,jsonb,text,text,text),
  public.tailor_start_legacy(uuid,jsonb,text,text,text),
  public.tailor_undo_live_start(uuid,text,numeric,text,text),
  public.tailor_undo_live_start_manual_stock(uuid,text,numeric,text,text),
  public.tailor_approve_order_task(text,integer,text),
  public.tailor_correct_order_task_product(text,text,integer,text),
  public.tailor_manage_task(text,text,jsonb,text),
  public.tailor_dispatch_myntra_task(text,text),
  public.tailor_manual_dispatch(text,text,text,text,integer,text),
  public.tailor_reverse_dispatch(text,text,text)
from public, anon, authenticated;

grant execute on function
  public.tailor_write_document(text,text,jsonb,boolean,text),
  public.tailor_write_document_manual_stock(text,text,jsonb,boolean,text),
  public.tailor_start_live(uuid,jsonb,text,text,text),
  public.tailor_start_live_manual_stock(uuid,jsonb,text,text,text),
  public.tailor_start_legacy(uuid,jsonb,text,text,text),
  public.tailor_undo_live_start(uuid,text,numeric,text,text),
  public.tailor_undo_live_start_manual_stock(uuid,text,numeric,text,text),
  public.tailor_approve_order_task(text,integer,text),
  public.tailor_correct_order_task_product(text,text,integer,text),
  public.tailor_manage_task(text,text,jsonb,text),
  public.tailor_dispatch_myntra_task(text,text),
  public.tailor_manual_dispatch(text,text,text,text,integer,text),
  public.tailor_reverse_dispatch(text,text,text)
to service_role;

-- Restore only the archived task-status cancellation branch, not order demand registration.
do $$
declare
  definition text := pg_get_functiondef('public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure);
  retired_branch text := '-- Retired Tailor Floor task history is immutable.';
  original_branch text := $new$    update public.tailor_floor_documents set data=data || '{"status":"cancelled"}',updated_at=now()
      where collection_name='priority_tasks' and data->>'linkedOrderId'=p_order_id
        and data->>'createdBy'='Order demand' and data->>'status'='pending';$new$;
begin
  if position(retired_branch in definition) > 0 then
    if length(definition) - length(replace(definition, retired_branch, '')) <> length(retired_branch) then
      raise exception 'Tailor Floor restore found multiple retired cancellation branches';
    end if;
    definition := replace(definition, retired_branch, original_branch);
    execute definition;
  elsif position(original_branch in definition) = 0 then
    raise exception 'Tailor Floor restore found an unexpected order-sync definition';
  end if;
end;
$$;

-- Production Line stays retired: Tailor Floor keeps its own batches/ledger but stops
-- mirroring into the read-only production_line/production_batches archive.
do $$
declare
  target record;
  definition text;
  mirror_write text := '\n[ \t]*(insert into|update|delete from) public\.production_(line|batches)[ (][^;]*;';
  found_writes integer;
begin
  for target in select * from (values
    ('public.tailor_write_document(text,text,jsonb,boolean,text)', 8),
    ('public.tailor_start_live(uuid,jsonb,text,text,text)', 2),
    ('public.tailor_undo_live_start(uuid,text,numeric,text,text)', 2)
  ) as mirrors(signature, expected)
  loop
    definition := pg_get_functiondef(target.signature::regprocedure);
    select count(*) into found_writes from regexp_matches(definition, mirror_write, 'g');
    if found_writes = 0 then
      continue;
    elsif found_writes <> target.expected then
      raise exception 'Tailor Floor restore found % Production Line mirror writes in %, expected %',
        found_writes, target.signature, target.expected;
    end if;
    definition := regexp_replace(definition, mirror_write, '', 'g');
    if definition ~ '(insert into|update|delete from) public\.production_(line|batches)' then
      raise exception 'Tailor Floor restore left a Production Line mirror write in %', target.signature;
    end if;
    execute definition;
  end loop;
end;
$$;

notify pgrst, 'reload schema';
commit;
