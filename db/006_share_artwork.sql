-- Server-only poster sources for a published snapshot: public image id -> Trakt artwork URL.
-- The public payload carries only the image ids; the URLs never leave the server, and the poster
-- route serves nothing that is not listed here. Null for book and imported-list shares.
ALTER TABLE shares ADD COLUMN artwork jsonb;
