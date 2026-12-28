-- Adds stockDeductedAt so the sync can deduct inventory exactly once per order.
-- Run in Supabase SQL Editor.

ALTER TABLE production_orders
  ADD COLUMN IF NOT EXISTS "stockDeductedAt" TIMESTAMPTZ;

CREATE INDEX IF NOT EXISTS production_orders_stock_deducted_idx
  ON production_orders ("stockDeductedAt");
