begin;
set local lock_timeout = '5s';

-- Retain documents, production history, stock events and reservations verbatim.
-- Platform cancellation still updates its order link, not the retired task archive.
do $$
declare
  definition text := pg_get_functiondef('public.tailor_sync_order(text,jsonb,boolean,text,boolean)'::regprocedure);
  obsolete_write text := $old$    update public.tailor_floor_documents set data=data || '{"status":"cancelled"}',updated_at=now()
      where collection_name='priority_tasks' and data->>'linkedOrderId'=p_order_id
        and data->>'createdBy'='Order demand' and data->>'status'='pending';$old$;
begin
  if position('tailor_floor_documents' in definition) > 0 then
    if position(obsolete_write in definition) = 0 then
      raise exception 'Tailor retirement requires the simple online stock cancellation implementation';
    end if;
    definition := replace(definition, obsolete_write, '-- Retired Tailor Floor task history is immutable.');
    if position('tailor_floor_documents' in definition) > 0 then
      raise exception 'Unexpected Tailor Floor document dependency in shared order stock sync';
    end if;
    execute definition;
  end if;
end;
$$;

create or replace function public.reject_retired_tailor_floor_write()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception using
    errcode = '55000',
    message = 'Readymade Tailor Floor has been retired; historical records are read-only';
end;
$$;
revoke all on function public.reject_retired_tailor_floor_write() from public, anon, authenticated, service_role;

drop trigger if exists retired_tailor_floor_read_only on public.tailor_floor_documents;
create trigger retired_tailor_floor_read_only
  before insert or update or delete or truncate on public.tailor_floor_documents
  for each statement execute function public.reject_retired_tailor_floor_write();
alter table public.tailor_floor_documents enable always trigger retired_tailor_floor_read_only;
revoke insert, update, delete, truncate on public.tailor_floor_documents from public, anon, authenticated, service_role;

-- Only UI/task-specific entry points are retired. Shared tailor_apply_stock,
-- tailor_sync_order, dispatch helpers and stock availability remain operational.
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
from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
