-- Updating an imported pile from a newer file. A row's external key is `<import id>:k:<key>` when the
-- browser gave it a stable key (opaque here: it keeps the secret behind it), or `<import id>:<row>`.
ALTER TABLE imports
  ADD COLUMN revision integer NOT NULL DEFAULT 0,
  ADD COLUMN adapter text CHECK (adapter ~ '^[a-z][a-z0-9_-]{0,31}$'),
  ADD COLUMN historical boolean NOT NULL DEFAULT false,
  -- The last update applied and its answer, so a retry applies it once.
  ADD COLUMN last_request uuid,
  ADD COLUMN last_result jsonb;
