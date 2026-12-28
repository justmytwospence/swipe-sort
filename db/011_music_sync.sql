-- Last.fm (built but off: README, Last.fm). Connected by username, which is public and proves nothing, so
-- several accounts may name the same one and it is never a way to sign in. Times are Unix seconds.
CREATE TABLE music_connections (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  username text NOT NULL,
  synced_to bigint,                    -- every play before this has been counted
  last_synced_at timestamptz,
  disconnected_at timestamptz
);

-- Resumable sync, mirroring trakt_runs: one active run per account, optimistic `version`, one page per
-- request. The cursor is a page of one window of time; windows run from the oldest to `upto`, which is
-- fixed when the run starts so that new plays can't move the pages.
CREATE TABLE music_runs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phase text NOT NULL DEFAULT 'plays', -- plays | library, then done | failed
  upto bigint NOT NULL,
  window_from bigint NOT NULL,         -- inclusive
  window_to bigint NOT NULL,           -- exclusive
  page integer NOT NULL DEFAULT 1,
  total integer,                       -- plays in the window; if it changes the pages have moved
  restarts integer NOT NULL DEFAULT 0, -- of this window, because of that
  version integer NOT NULL DEFAULT 0,
  fetched integer NOT NULL DEFAULT 0,
  retry_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX music_runs_one_active ON music_runs(account_id) WHERE phase NOT IN ('done', 'failed');
CREATE INDEX music_runs_account ON music_runs(account_id, started_at DESC);

-- How often each (time, track) of the window being read, and of the day before it, has been counted.
-- `seen` is how often this reading has come across it: only what goes past `counted` is new, so reading
-- anything again adds nothing. Older rows are dropped as the cursor moves on.
CREATE TABLE music_plays (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  at bigint NOT NULL,
  track text NOT NULL,
  counted integer NOT NULL,
  seen integer NOT NULL,
  PRIMARY KEY (account_id, at, track)
);

-- Plays added up per artist, album and track; the library is made from these when a run completes.
CREATE TABLE music_totals (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  unit text NOT NULL,
  key text NOT NULL,                   -- hash of the identity (src/domain/music.ts)
  mbid boolean NOT NULL,
  name text NOT NULL,
  artist text NOT NULL,
  artist_id bigint NOT NULL,
  album text,
  plays integer NOT NULL,
  first_played bigint NOT NULL,
  last_played bigint NOT NULL,
  PRIMARY KEY (account_id, unit, key)
);
