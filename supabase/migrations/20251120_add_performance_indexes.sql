-- Performance indexes for hot query paths.
-- Run in Supabase SQL editor. Safe to re-run (IF NOT EXISTS).

-- Orders: barcode scan lookup + listings sorted by orderNumber
CREATE INDEX IF NOT EXISTS idx_production_orders_order_number
  ON production_orders ("orderNumber");

CREATE INDEX IF NOT EXISTS idx_production_orders_status
  ON production_orders (status);

CREATE INDEX IF NOT EXISTS idx_production_orders_created_at
  ON production_orders (created_at DESC);

-- Fabrics: lookups by vendor, name
CREATE INDEX IF NOT EXISTS idx_fabrics_vendor_id
  ON fabrics ("vendorId");

CREATE INDEX IF NOT EXISTS idx_fabrics_name
  ON fabrics (name);

