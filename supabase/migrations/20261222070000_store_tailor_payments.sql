create table public.offline_tailor_job_payments (
  store_id text not null check (store_id in ('fc', 'br')),
  order_id text not null,
  job_id uuid not null,
  tailor_name text not null,
  quantity integer not null check (quantity > 0),
  amount numeric(14,2) not null check (amount >= 0),
  reference text not null check (length(btrim(reference)) between 1 and 120),
  recorded_by text not null,
  paid_at timestamptz not null default now(),
  primary key (store_id, order_id, job_id)
);

alter table public.offline_tailor_job_payments enable row level security;
revoke all on public.offline_tailor_job_payments from public, anon, authenticated;
grant select, insert on public.offline_tailor_job_payments to service_role;
