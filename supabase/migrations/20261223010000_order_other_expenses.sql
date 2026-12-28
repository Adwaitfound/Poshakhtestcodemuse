create table public.offline_order_expenses (
  id uuid primary key default gen_random_uuid(),
  store_id text not null check (store_id in ('fc', 'br')),
  order_id text not null,
  description text not null check (length(btrim(description)) between 1 and 120),
  amount numeric(14,2) not null check (amount > 0 and amount < 100000000),
  recorded_by text not null,
  created_at timestamptz not null default now()
);

create index offline_order_expenses_store_order on public.offline_order_expenses (store_id, order_id);

alter table public.offline_order_expenses enable row level security;
revoke all on public.offline_order_expenses from public, anon, authenticated;
grant select, insert, delete on public.offline_order_expenses to service_role;
