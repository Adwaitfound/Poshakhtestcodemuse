-- Allow a staff account to work at both FC and BR (switching in the app). The manager stays BR-only.
do $$
declare constraint_name text;
begin
  for constraint_name in
    select con.conname from pg_constraint con
    where con.conrelid = 'public.offline_team_members'::regclass and con.contype = 'c'
      and pg_get_constraintdef(con.oid) like '%store_id%' and con.conname <> 'offline_team_manager_store'
  loop
    execute format('alter table public.offline_team_members drop constraint %I', constraint_name);
  end loop;
end $$;

alter table public.offline_team_members
  add constraint offline_team_members_store_id_check check (store_id in ('fc','br','both'));
