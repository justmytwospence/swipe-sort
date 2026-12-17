-- One cached copy of each Trakt poster, shared by every owner of a media row that points at it.
-- Access is still checked per owner before serving; the bytes are public CDN images.
-- trakt_images (per-owner copies) is left in place but no longer read or written.
CREATE TABLE artwork_cache (
  url_hash text PRIMARY KEY,
  content_type text NOT NULL,
  bytes bytea NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now()
);
