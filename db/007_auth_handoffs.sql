-- Native sign-in bridge. The system browser cannot hand a session cookie to the app's web view, so a
-- native attempt ends in a short-lived, single-use, hash-keyed row that the web view redeems.
-- `native` marks an attempt that started from an app: null for web, otherwise `ios` or `android`.
ALTER TABLE oauth_attempts ADD COLUMN native text CHECK (native IN ('ios', 'android'));

-- Only the hash of a code or ticket is stored. `intent` is `login` or `link` for a finished sign-in
-- (sealed provider identity and grant) and `ticket` for a one-time link-start ticket (sealed binding
-- and provider URL). Link rows are bound to the account and session that started the link.
CREATE TABLE auth_handoffs (
  code_hash text PRIMARY KEY,
  provider text NOT NULL,
  intent text NOT NULL CHECK (intent IN ('login', 'link', 'ticket')),
  sealed bytea NOT NULL,
  link_account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  link_session_hash text,
  return_to text NOT NULL,
  expires_at timestamptz NOT NULL
);
