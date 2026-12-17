-- SwipeSort accounts: an account is owned by its id alone. Hardcover, Trakt and passkeys are
-- independent sign-in methods linked to it. Additive only; existing ids, sessions and grants stay.

-- Hardcover becomes optional. The subject stays unique; a disconnected subject keeps its reservation.
ALTER TABLE accounts ALTER COLUMN hardcover_user_id DROP NOT NULL;
ALTER TABLE accounts ADD COLUMN hardcover_username text;
ALTER TABLE accounts ADD COLUMN hardcover_disconnected_at timestamptz;
UPDATE accounts SET hardcover_username = username WHERE hardcover_user_id IS NOT NULL;

-- OAuth attempts carry the provider, the intent and, for linking, the owner and the session that asked.
ALTER TABLE oauth_attempts ADD COLUMN provider text NOT NULL DEFAULT 'hardcover';
ALTER TABLE oauth_attempts ADD COLUMN intent text NOT NULL DEFAULT 'login';
ALTER TABLE oauth_attempts ADD COLUMN link_account_id uuid REFERENCES accounts(id) ON DELETE CASCADE;
ALTER TABLE oauth_attempts ADD COLUMN link_session_hash text;

-- Passkeys: public keys only. credential_id is the base64url WebAuthn credential id.
CREATE TABLE passkeys (
  credential_id text PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  public_key bytea NOT NULL,
  counter bigint NOT NULL DEFAULT 0,
  transports jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT now(),
  last_used_at timestamptz
);
CREATE INDEX passkeys_account ON passkeys(account_id);

-- One pending WebAuthn challenge per browser binding cookie, consumed once, valid for 5 minutes.
-- account_id is null for a pending signup or a discoverable login.
CREATE TABLE passkey_challenges (
  binding_hash text PRIMARY KEY,
  challenge text NOT NULL,
  purpose text NOT NULL,
  account_id uuid REFERENCES accounts(id) ON DELETE CASCADE,
  session_hash text,
  user_handle uuid,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '5 minutes'
);

-- Trakt connection: stable Trakt user uuid as subject, sealed rotating grant, single-flight refresh claim.
CREATE TABLE trakt_connections (
  account_id uuid PRIMARY KEY REFERENCES accounts(id) ON DELETE CASCADE,
  subject text NOT NULL UNIQUE,
  username text NOT NULL,
  grant_sealed text,
  access_expires_at timestamptz,
  refresh_claim uuid,
  refresh_claimed_at timestamptz,
  grant_lost boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz,
  disconnected_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
