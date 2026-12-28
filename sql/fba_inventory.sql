-- FBA inventory mirror table — same JSONB shape as fc_fabrics so the UI can
-- be a near-copy of OfflineStore. One row per outfit/variant currently in FBA.
CREATE TABLE IF NOT EXISTS fba_inventory (
  id TEXT PRIMARY KEY,
  data JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_fba_inventory_data_name ON fba_inventory ((data->>'name'));
CREATE INDEX IF NOT EXISTS idx_fba_inventory_data_sku ON fba_inventory ((data->>'sku'));

-- Track AFN vs MFN on each Amazon order so we know which bucket to deduct from.
ALTER TABLE production_orders ADD COLUMN IF NOT EXISTS "fulfillmentChannel" TEXT;
