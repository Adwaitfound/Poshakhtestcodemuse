-- Outfit alias table: maps external platform SKUs / titles to inventory outfit rows in `fabrics`.
-- Used by src/lib/match-inventory.ts to resolve verbose Amazon titles or non-matching Shopify SKUs
-- to a canonical outfit so stock deduction + reporting work end-to-end.

CREATE TABLE IF NOT EXISTS outfit_aliases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  sku TEXT,                               -- external SKU (Amazon SellerSKU, Shopify SKU, etc.)
  title TEXT,                             -- external product title (fallback when SKU missing)
  platform TEXT NOT NULL,                 -- 'Amazon' | 'Shopify' | 'Shopdeck' | 'Myntra' | 'Other'
  "outfitId" TEXT NOT NULL REFERENCES fabrics(id) ON DELETE CASCADE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Unique per (platform, sku) and per (platform, title) — allow one of them to be null
CREATE UNIQUE INDEX IF NOT EXISTS outfit_aliases_platform_sku_uidx
  ON outfit_aliases(platform, sku)
  WHERE sku IS NOT NULL;

CREATE UNIQUE INDEX IF NOT EXISTS outfit_aliases_platform_title_uidx
  ON outfit_aliases(platform, title)
  WHERE title IS NOT NULL;

CREATE INDEX IF NOT EXISTS outfit_aliases_sku_idx ON outfit_aliases(sku);
CREATE INDEX IF NOT EXISTS outfit_aliases_title_idx ON outfit_aliases(title);
CREATE INDEX IF NOT EXISTS outfit_aliases_outfit_idx ON outfit_aliases("outfitId");
