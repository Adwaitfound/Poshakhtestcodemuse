alter table public.offline_prices
  add column if not exists data jsonb not null default '{}'::jsonb;