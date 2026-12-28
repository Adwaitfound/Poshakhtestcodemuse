-- ============================================================================
-- finance_plans: monthly allocation plan (budgets + policy knobs)
-- One row per month. Upsert by `month` (YYYY-MM-01).
-- ============================================================================
CREATE TABLE IF NOT EXISTS finance_plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  month DATE NOT NULL UNIQUE,               -- first day of the month, e.g. 2026-04-01

  -- policy knobs (can drift from org defaults on any given month)
  ad_pct NUMERIC(5,2) DEFAULT 25.00,        -- % of expected revenue
  reserve_pct NUMERIC(5,2) DEFAULT 15.00,
  buffer_days INT DEFAULT 5,                -- stitch queue forward-cover
  sampling_count INT DEFAULT 4,             -- designs to sample per week
  sampling_auto_flex BOOLEAN DEFAULT TRUE,  -- cut 4→3 when avg ₹/m high
  sampling_price_threshold NUMERIC(8,2) DEFAULT 180.00, -- ₹/m

  -- budgets (₹, planned for the month)
  expected_revenue NUMERIC(14,2) DEFAULT 0,
  fabric_budget    NUMERIC(14,2) DEFAULT 0,
  stitching_budget NUMERIC(14,2) DEFAULT 0,
  ads_budget       NUMERIC(14,2) DEFAULT 0,
  reserve_budget   NUMERIC(14,2) DEFAULT 0,
  ops_budget       NUMERIC(14,2) DEFAULT 0, -- packaging, delivery, misc

  notes TEXT,
  locked_at TIMESTAMPTZ,                    -- if set, month is closed
  created_at TIMESTAMPTZ DEFAULT now(),
  updated_at TIMESTAMPTZ DEFAULT now()
);

ALTER TABLE finance_plans DISABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS idx_finance_plans_month ON finance_plans(month DESC);
