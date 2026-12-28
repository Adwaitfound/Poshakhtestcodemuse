-- Run this in Supabase SQL Editor to enable Amazon order syncing.

ALTER TABLE production_orders ADD COLUMN IF NOT EXISTS "amazonOrderId" TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS production_orders_amazon_order_id_idx
  ON production_orders ("amazonOrderId")
  WHERE "amazonOrderId" IS NOT NULL;

-- Optional but recommended: index on platform for faster dashboard queries
CREATE INDEX IF NOT EXISTS production_orders_platform_idx
  ON production_orders ("platform");
