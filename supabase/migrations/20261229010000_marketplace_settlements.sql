create table if not exists public.marketplace_settlements (
  id uuid primary key default gen_random_uuid(),
  channel text not null,
  settlement_date date not null,
  settlement_id text,
  order_id text,
  style_id text,
  sku text,
  gross_amount numeric(14,2) not null default 0,
  commission numeric(14,2) not null default 0,
  fees numeric(14,2) not null default 0,
  gst numeric(14,2) not null default 0,
  shipping numeric(14,2) not null default 0,
  returns numeric(14,2) not null default 0,
  net_payable numeric(14,2) not null default 0,
  source_file text,
  fingerprint text not null,
  raw jsonb not null default '{}'::jsonb,
  imported_by text,
  imported_at timestamptz not null default now(),
  unique (channel, fingerprint)
);

create index if not exists marketplace_settlements_channel_date_idx
  on public.marketplace_settlements (channel, settlement_date desc);
create index if not exists marketplace_settlements_order_idx
  on public.marketplace_settlements (channel, order_id);

alter table public.marketplace_settlements enable row level security;
revoke all on public.marketplace_settlements from anon, authenticated;
grant all on public.marketplace_settlements to service_role;
