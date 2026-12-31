-- Last.fm's published limits (README, Last.fm). Requests are counted here for every account together,
-- before each one is sent, as one row per calendar month (UTC) and one per ten seconds of the last few
-- minutes. `start` is in Unix seconds.
CREATE TABLE lastfm_usage (
  period text NOT NULL CHECK (period IN ('month', 'recent')),
  start bigint NOT NULL,
  requests integer NOT NULL,
  PRIMARY KEY (period, start)
);

-- Plays may only be kept for a while, so each remembers the totals it was added to: plays that are dropped
-- before a refresh has compared them are taken out of the totals, and counted again when they are read again.
ALTER TABLE music_totals ADD COLUMN id bigint GENERATED ALWAYS AS IDENTITY;
ALTER TABLE music_plays ADD COLUMN totals bigint[] NOT NULL DEFAULT '{}';

-- Last.fm was never switched on for anyone. Plays counted in a trial can't be taken out again, so the next
-- sync starts over; the library and its piles stay.
UPDATE music_runs SET phase = 'failed', error = 'abandoned', version = version + 1, finished_at = now() WHERE phase NOT IN ('done', 'failed');
UPDATE music_connections SET synced_to = NULL;
DELETE FROM music_plays;
DELETE FROM music_totals;

-- What Last.fm data takes up is measured across accounts.
CREATE INDEX media_items_lastfm ON media_items(account_id) WHERE source = 'lastfm';
