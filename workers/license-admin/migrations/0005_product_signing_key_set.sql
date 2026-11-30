-- Products signed by the tools key set use separate Worker secrets.
-- Existing products keep the default (LICENSE_V2_*) key set unchanged.
ALTER TABLE license_products
ADD COLUMN signing_key_set TEXT NOT NULL DEFAULT 'default'
    CHECK (signing_key_set IN ('default', 'tools'));
