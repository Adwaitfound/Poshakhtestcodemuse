begin;
set local lock_timeout = '5s';

-- Archive in place; financial reports and saved order costs still read batches.
create or replace function public.reject_retired_production_line_write()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception using
    errcode = '55000',
    message = 'Readymade Production Line has been retired; historical records are read-only';
end;
$$;
revoke all on function public.reject_retired_production_line_write() from public, anon, authenticated, service_role;

drop trigger if exists retired_production_line_read_only on public.production_line;
create trigger retired_production_line_read_only
  before insert or update or delete or truncate on public.production_line
  for each statement execute function public.reject_retired_production_line_write();
alter table public.production_line enable always trigger retired_production_line_read_only;

drop trigger if exists retired_production_batches_read_only on public.production_batches;
create trigger retired_production_batches_read_only
  before insert or update or delete or truncate on public.production_batches
  for each statement execute function public.reject_retired_production_line_write();
alter table public.production_batches enable always trigger retired_production_batches_read_only;

revoke insert, update, delete, truncate on public.production_line, public.production_batches
  from public, anon, authenticated, service_role;

notify pgrst, 'reload schema';
commit;
