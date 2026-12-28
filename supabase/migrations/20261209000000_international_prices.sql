-- Separate customer-app price lists for USD and AUD (GBP comes from the UK Shopify store).
CREATE TABLE IF NOT EXISTS international_prices (
  currency TEXT NOT NULL CHECK (currency IN ('USD', 'AUD')),
  handle TEXT NOT NULL CHECK (handle ~ '^[a-z0-9][a-z0-9-]{0,254}$'),
  price NUMERIC(10, 2) NOT NULL CHECK (price > 0),
  compare_at NUMERIC(10, 2) CHECK (compare_at IS NULL OR compare_at > price),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (currency, handle)
);

CREATE TABLE IF NOT EXISTS international_shipping (
  currency TEXT PRIMARY KEY CHECK (currency IN ('USD', 'AUD')),
  flat_rate NUMERIC(10, 2) NOT NULL CHECK (flat_rate >= 0),
  free_above NUMERIC(10, 2) CHECK (free_above IS NULL OR free_above > 0),
  delivery_days TEXT NOT NULL DEFAULT '7-12 business days',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

ALTER TABLE international_prices ENABLE ROW LEVEL SECURITY;
ALTER TABLE international_shipping ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON international_prices, international_shipping FROM anon, authenticated;
GRANT SELECT, INSERT, UPDATE, DELETE ON international_prices, international_shipping TO service_role;
