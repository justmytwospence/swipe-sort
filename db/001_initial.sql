-- Bookswipe initial schema. Every reader-owned row is keyed by account; shelf rows by (account, shelf).

CREATE TABLE accounts (
  id uuid PRIMARY KEY,
  hardcover_user_id bigint NOT NULL UNIQUE,
  username text NOT NULL,
  -- AES-256-GCM sealed {access, refresh} grant; null when the reader must reconnect.
  grant_sealed text,
  access_expires_at timestamptz,
  -- Single-flight refresh claim shared across function instances.
  refresh_claim uuid,
  refresh_claimed_at timestamptz,
  grant_lost boolean NOT NULL DEFAULT false,
  library_revision integer NOT NULL DEFAULT 0,
  last_synced_at timestamptz,
  all_read_created boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE oauth_attempts (
  state_hash text PRIMARY KEY,
  binding_hash text NOT NULL,
  verifier text NOT NULL,
  return_to text NOT NULL DEFAULT '/',
  expires_at timestamptz NOT NULL
);

CREATE TABLE sessions (
  token_hash text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_account ON sessions(account_id);

CREATE TABLE sync_runs (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  phase text NOT NULL,                 -- books | lists | list_books | done | failed
  cursor bigint NOT NULL DEFAULT 0,
  list_ids bigint[] NOT NULL DEFAULT '{}',
  list_index integer NOT NULL DEFAULT 0,
  version integer NOT NULL DEFAULT 0,
  fetched integer NOT NULL DEFAULT 0,
  retry_at timestamptz,
  attempts integer NOT NULL DEFAULT 0,
  error text,
  started_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  finished_at timestamptz
);
CREATE UNIQUE INDEX sync_runs_one_active ON sync_runs(account_id) WHERE phase IN ('books', 'lists', 'list_books');

CREATE TABLE sync_stage (
  run_id uuid NOT NULL REFERENCES sync_runs(id) ON DELETE CASCADE,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  kind text NOT NULL,                  -- book | list | list_book
  ext_id bigint NOT NULL,
  payload jsonb NOT NULL,
  PRIMARY KEY (run_id, kind, ext_id)
);

CREATE TABLE lists (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  list_id bigint NOT NULL,
  name text NOT NULL,
  books_count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (account_id, list_id)
);

CREATE TABLE library (
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  book_id bigint NOT NULL,
  user_book_id bigint NOT NULL,
  data jsonb NOT NULL,                 -- BaseBook
  lists bigint[] NOT NULL DEFAULT '{}',
  overrides jsonb,
  removed_at timestamptz,
  revision integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, book_id)
);

CREATE TABLE shelves (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  name text NOT NULL,
  question text NOT NULL,
  config jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 0,
  next_seq integer NOT NULL DEFAULT 1,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_active_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (account_id, id)
);
CREATE INDEX shelves_account ON shelves(account_id, last_active_at DESC);

CREATE TABLE entities (
  account_id uuid NOT NULL,
  shelf_id uuid NOT NULL,
  key text NOT NULL,
  seed double precision,
  first_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shelf_id, key),
  FOREIGN KEY (account_id, shelf_id) REFERENCES shelves(account_id, id) ON DELETE CASCADE
);

CREATE TABLE events (
  account_id uuid NOT NULL,
  shelf_id uuid NOT NULL,
  seq integer NOT NULL,
  action_id uuid NOT NULL,
  payload jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (shelf_id, seq),
  UNIQUE (shelf_id, action_id),
  FOREIGN KEY (account_id, shelf_id) REFERENCES shelves(account_id, id) ON DELETE CASCADE
);

CREATE TABLE rounds (
  account_id uuid NOT NULL,
  shelf_id uuid NOT NULL PRIMARY KEY,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, shelf_id) REFERENCES shelves(account_id, id) ON DELETE CASCADE
);

CREATE TABLE projections (
  shelf_id uuid NOT NULL PRIMARY KEY REFERENCES shelves(id) ON DELETE CASCADE,
  revision integer NOT NULL,
  library_revision integer NOT NULL,
  engine text NOT NULL,
  data jsonb NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE shares (
  account_id uuid NOT NULL,
  shelf_id uuid NOT NULL PRIMARY KEY,
  digest text NOT NULL UNIQUE,
  options jsonb NOT NULL,
  payload jsonb NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (account_id, shelf_id) REFERENCES shelves(account_id, id) ON DELETE CASCADE
);

CREATE TABLE cover_blocks (
  image_id text PRIMARY KEY,
  reason text,
  blocked_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE rate_windows (
  key_hash text NOT NULL,
  bucket bigint NOT NULL,
  count integer NOT NULL DEFAULT 0,
  PRIMARY KEY (key_hash, bucket)
);
