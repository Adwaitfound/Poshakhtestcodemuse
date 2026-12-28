-- Master Offline team accounts, approvals, shift cash counts and the manager discount limit.
-- All new tables are server-only: the public browser key cannot read or write them.

do $$
begin
  -- app_users holds login PINs; only the server (service role) may read it.
  if to_regclass('public.app_users') is not null then
    execute 'alter table public.app_users enable row level security';
    execute 'revoke all on public.app_users from public, anon, authenticated';
    execute 'grant all on public.app_users to service_role';
  end if;
end $$;

create table if not exists public.offline_team_members (
  id uuid primary key default gen_random_uuid(),
  username text not null check (username ~ '^[a-z0-9._-]{3,32}$'),
  display_name text not null check (length(trim(display_name)) between 1 and 60),
  role text not null check (role in ('manager','staff')),
  store_id text not null check (store_id in ('fc','br')),
  password_hash text not null,
  active boolean not null default true,
  password_changed_at timestamptz not null default now(),
  last_login_at timestamptz,
  created_by text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint offline_team_manager_store check (role <> 'manager' or store_id = 'br')
);
create unique index if not exists offline_team_members_username_key on public.offline_team_members (lower(username));
-- Exactly one manager account may be active at a time.
create unique index if not exists offline_team_single_active_manager on public.offline_team_members ((true)) where role = 'manager' and active;

create table if not exists public.offline_approval_requests (
  id uuid primary key default gen_random_uuid(),
  kind text not null check (kind in ('stock_receipt')),
  store_id text not null check (store_id in ('fc','br','online')),
  payload jsonb not null,
  summary text not null,
  requested_by text not null,
  requested_member_id uuid references public.offline_team_members(id),
  requested_team_role text not null check (requested_team_role in ('manager','staff')),
  status text not null default 'pending' check (status in ('pending','approved','rejected')),
  decided_by text,
  decided_at timestamptz,
  decision_note text,
  result jsonb,
  created_at timestamptz not null default now()
);
create index if not exists offline_approval_requests_pending on public.offline_approval_requests (store_id, created_at desc) where status = 'pending';

create table if not exists public.offline_shift_cash_counts (
  id uuid primary key default gen_random_uuid(),
  store_id text not null check (store_id in ('fc','br')),
  counted_amount numeric(12,2) not null check (counted_amount >= 0 and counted_amount < 100000000),
  notes text not null default '' check (length(notes) <= 500),
  counted_by text not null,
  counted_member_id uuid references public.offline_team_members(id),
  created_at timestamptz not null default now()
);
create index if not exists offline_shift_cash_counts_store on public.offline_shift_cash_counts (store_id, created_at desc);

create table if not exists public.offline_team_activity (
  id bigint generated always as identity primary key,
  actor text not null,
  team_role text,
  store_id text,
  action text not null,
  details jsonb not null default '{}'::jsonb,
  created_at timestamptz not null default now()
);
create index if not exists offline_team_activity_recent on public.offline_team_activity (created_at desc);

alter table public.offline_team_members enable row level security;
alter table public.offline_approval_requests enable row level security;
alter table public.offline_shift_cash_counts enable row level security;
alter table public.offline_team_activity enable row level security;
revoke all on public.offline_team_members, public.offline_approval_requests, public.offline_shift_cash_counts, public.offline_team_activity from public, anon, authenticated;
grant all on public.offline_team_members, public.offline_approval_requests, public.offline_shift_cash_counts, public.offline_team_activity to service_role;

-- Manager manual discounts: the server marks a manager's selection with managerApproval.
-- Managers may give at most 25% of the bill after offers and never more than Rs 2,000.
do $$
begin
  if to_regprocedure('public.offline_discount_quote_role_base(jsonb,jsonb,text)') is null then
    alter function public.offline_discount_quote(jsonb,jsonb,text) rename to offline_discount_quote_role_base;
  end if;
end $$;

create or replace function public.offline_discount_quote(p_order jsonb,p_selection jsonb,p_role text)
returns jsonb language plpgsql security definer set search_path = public as $$
declare
  selection jsonb := coalesce(p_selection,'{}'::jsonb);
  clean jsonb;
  quote jsonb;
  manual_amount numeric;
  remaining numeric;
begin
  if jsonb_typeof(selection) is distinct from 'object' then
    return public.offline_discount_quote_role_base(p_order, p_selection, p_role);
  end if;
  clean := selection - 'managerApproval';
  if p_role = 'fc' and selection ? 'managerApproval' and clean ? 'manual' and clean->'manual' <> 'null'::jsonb then
    quote := public.offline_discount_quote_role_base(p_order, clean, 'admin');
    manual_amount := coalesce((quote->>'manualAmount')::numeric, 0);
    remaining := coalesce((quote->>'subtotal')::numeric, 0) - coalesce((quote->>'offerAmount')::numeric, 0);
    if manual_amount > 2000 or manual_amount > round(remaining * 0.25, 2) then
      raise exception 'Manager discounts are limited to 25%% of the bill and Rs 2,000. Ask the admin for a larger discount.';
    end if;
    return quote;
  end if;
  return public.offline_discount_quote_role_base(p_order, clean, p_role);
end $$;

revoke all on function public.offline_discount_quote_role_base(jsonb,jsonb,text) from public, anon, authenticated;
revoke all on function public.offline_discount_quote(jsonb,jsonb,text) from public, anon, authenticated;
grant execute on function public.offline_discount_quote(jsonb,jsonb,text) to service_role;
grant execute on function public.offline_discount_quote_role_base(jsonb,jsonb,text) to service_role;
