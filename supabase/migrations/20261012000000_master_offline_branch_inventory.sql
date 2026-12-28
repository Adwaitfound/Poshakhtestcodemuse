alter table public.fc_fabrics
  add column if not exists store_id text not null default 'fc';

do $$
declare
  constraint_exists boolean;
begin
  select exists (
    select 1 from pg_constraint
    where conrelid = 'public.fc_fabrics'::regclass and conname = 'fc_fabrics_store_id_check'
  ) into constraint_exists;
  if not constraint_exists then
    alter table public.fc_fabrics
      add constraint fc_fabrics_store_id_check check (store_id in ('fc', 'br'));
  end if;
end;
$$;

create index if not exists fc_fabrics_store_created_idx
  on public.fc_fabrics(store_id, created_at desc);

notify pgrst, 'reload schema';