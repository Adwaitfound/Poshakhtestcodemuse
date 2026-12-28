-- Stock history (transaction log) for inventory items.
-- Captures every increment / decrement of fabric/outfit stock so the
-- "Stock History" UI can show provenance and audit trail.
--
-- type values:
--   ORDER_DEDUCT     -- order shipped/delivered, stock removed
--   ORDER_RESTORE    -- order returned, stock added back
--   EXCHANGE_OUT     -- exchange: stock added back for original outfit
--   EXCHANGE_IN      -- exchange: stock removed for replacement outfit
--   QUICK_ADD        -- manual stock-in via Inventory modal
--   QUICK_REMOVE     -- manual stock-out via Inventory modal
--   SEND_TO_FC       -- sent to franchise / poshakhfc
--   SEND_TO_FBA      -- sent to Amazon FBA
--   PRODUCTION_IN    -- batch received from tailor
--
-- qty_change is signed: positive = added, negative = removed.

create table if not exists public.stock_history (
  id            uuid primary key default gen_random_uuid(),
  fabric_id     text not null,
  type          text not null,
  size          text,
  qty_change    numeric not null,
  new_total     numeric,
  order_id      text,
  order_number  text,
  source        text,
  user_email    text,
  notes         text,
  created_at    timestamptz not null default now()
);

create index if not exists stock_history_fabric_idx
  on public.stock_history (fabric_id, created_at desc);

create index if not exists stock_history_order_idx
  on public.stock_history (order_id);

-- Public read/write (matches the access pattern used by other tables in this app).
alter table public.stock_history enable row level security;

drop policy if exists "stock_history_all" on public.stock_history;
create policy "stock_history_all"
  on public.stock_history
  for all
  using (true)
  with check (true);
