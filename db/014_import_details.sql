-- What an imported row carries for its owner alone, apart from its labels: a link to the original, or
-- the outline of a route (src/domain/itemDetails.ts). Kept out of `data`, which older builds read
-- strictly, and out of everything published.
ALTER TABLE media_items ADD COLUMN details jsonb;
