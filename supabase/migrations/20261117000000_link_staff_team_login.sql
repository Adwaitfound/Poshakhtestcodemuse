-- Explicit account links reuse the team password and permissions, never a legacy PIN.
alter table public.app_users
  add column if not exists team_member_id uuid references public.offline_team_members(id);

create unique index if not exists app_users_team_member_key
  on public.app_users(team_member_id) where team_member_id is not null;
