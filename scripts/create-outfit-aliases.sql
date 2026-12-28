-- Run once in Supabase SQL Editor.
-- Stores per-platform mappings from external product titles/SKUs → inventory outfit IDs.
-- Used by sync to auto-link orders even when the marketplace title doesn't match
-- any inventory name via fuzzy search.

CREATE TABLE IF NOT EXISTS outfit_aliases (
    id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    platform      text NOT NULL DEFAULT 'any',          -- 'Amazon' | 'Shopify' | 'Shopdeck' | 'Myntra' | 'any'
    external_sku  text,                                  -- optional: Amazon SellerSKU / Shopify variant SKU
    external_title text,                                 -- optional: normalized title key (case-insensitive)
    "outfitId"    text NOT NULL,                         -- fabrics.id (text — matches existing schema)
    "createdAt"   timestamptz DEFAULT now(),
    "createdBy"   text,
    UNIQUE (platform, external_sku),
    UNIQUE (platform, external_title)
);

CREATE INDEX IF NOT EXISTS outfit_aliases_outfitId_idx ON outfit_aliases ("outfitId");
CREATE INDEX IF NOT EXISTS outfit_aliases_title_idx   ON outfit_aliases (external_title);
CREATE INDEX IF NOT EXISTS outfit_aliases_sku_idx     ON outfit_aliases (external_sku);

-- Ensure table is reachable via PostgREST
GRANT SELECT, INSERT, UPDATE, DELETE ON outfit_aliases TO anon, authenticated, service_role;
