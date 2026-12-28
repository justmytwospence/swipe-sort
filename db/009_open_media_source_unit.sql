-- Media sources and units are declared in code (src/domain/registry-data.ts): the database only checks
-- that they are slugs, so a new source or unit needs no migration.
ALTER TABLE media_items DROP CONSTRAINT media_items_source_check;
ALTER TABLE media_items ADD CONSTRAINT media_items_source_check CHECK (source ~ '^[a-z][a-z0-9_-]{0,31}$');
ALTER TABLE media_items DROP CONSTRAINT media_items_unit_check;
ALTER TABLE media_items ADD CONSTRAINT media_items_unit_check CHECK (unit ~ '^[a-z][a-z0-9_-]{0,31}$');
