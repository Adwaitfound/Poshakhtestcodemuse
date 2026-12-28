-- Adds top-level sku column to production_orders so SellerSKU/Shopify SKU
-- is queryable / visible in lists without unpacking the items JSON blob.
ALTER TABLE production_orders ADD COLUMN IF NOT EXISTS sku TEXT;
CREATE INDEX IF NOT EXISTS idx_production_orders_sku ON production_orders(sku);
