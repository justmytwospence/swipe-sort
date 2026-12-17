-- SwipeSort media: movies, TV and imported lists live apart from the Hardcover `library`, which stays
-- books only. A media sync can never mark a book removed, and a provider can never overwrite file rows.

-- One row per (owner, source, unit, external key). The local id is the pile member id (`m:<id>` keys);
-- it is reused when a provider row comes back, so evidence on removed rows survives a refresh.
-- Trakt keys are provider ids (show id plus season number for seasons); file rows use `<import uuid>:<row>`.
CREATE TABLE media_items (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  source text NOT NULL CHECK (source IN ('trakt', 'import')),
  unit text NOT NULL CHECK (unit IN ('movie', 'show', 'season', 'episode', 'item')),
  external_key text NOT NULL,
  data jsonb NOT NULL,
  removed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, source, unit, external_key)
);
CREATE INDEX media_items_unit ON media_items(account_id, unit, id);

-- File imports, for idempotent retries of one upload. Rows and piles refer to the import by id.
CREATE TABLE imports (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX imports_account ON imports(account_id);

-- Resumable Trakt sync, mirroring sync_runs: one active run per account, optimistic `version`,
-- retry and backoff state, one provider page per request.
CREATE TABLE trakt_runs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phase text NOT NULL,                 -- provider phase name while active, then done | failed
  page integer NOT NULL DEFAULT 1,
  page_count integer,                  -- from pagination headers when Trakt sends them
  page_digest text,                    -- digest of the last staged page, to detect repeated pages
  show_ids bigint[] NOT NULL DEFAULT '{}',
  show_index integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 0,
  fetched integer NOT NULL DEFAULT 0,
  retry_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX trakt_runs_one_active ON trakt_runs(account_id) WHERE phase NOT IN ('done', 'failed');
CREATE INDEX trakt_runs_account ON trakt_runs(account_id, started_at DESC);

-- Raw staged pages, keyed by run, phase and page; promoted only when the run completes.
CREATE TABLE trakt_stage (
  run_id uuid NOT NULL REFERENCES trakt_runs(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phase text NOT NULL,
  page integer NOT NULL,
  payload jsonb NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (run_id, phase, page)
);

-- Cached Trakt artwork bytes per owner, served only for that owner's media rows.
CREATE TABLE trakt_images (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  url_hash text NOT NULL,
  content_type text NOT NULL,
  bytes bytea NOT NULL,
  fetched_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, url_hash)
);
