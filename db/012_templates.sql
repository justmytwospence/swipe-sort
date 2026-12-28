-- Pile templates: a pile's items published for others to rank for themselves. Only a hash of the link's
-- token is stored. A template goes with its source pile or account; withdrawing one keeps its row, and
-- publishing again makes a new template with a new link.
CREATE TABLE pile_templates (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL,
  shelf_id uuid NOT NULL,
  digest text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  withdrawn_at timestamptz,
  FOREIGN KEY (account_id, shelf_id) REFERENCES shelves(account_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX pile_templates_live ON pile_templates(shelf_id) WHERE withdrawn_at IS NULL;

-- Never updated: people part way through a version keep it. Only `payload` is public.
CREATE TABLE pile_template_versions (
  template_id uuid NOT NULL REFERENCES pile_templates(id) ON DELETE CASCADE,
  number integer NOT NULL,
  payload jsonb NOT NULL,
  -- Public image id -> artwork URL. Null without artwork.
  artwork jsonb,
  -- Public entry id -> the pile's own item key, so an item keeps its entry id in the next version.
  sources jsonb NOT NULL,
  -- What the creator chose, to start the next version from.
  options jsonb NOT NULL,
  -- Of the preview the creator approved.
  digest text NOT NULL,
  published_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (template_id, number)
);

-- A guest's saved ranking. The id is the browser's, so repeating a save finds the same pile. The pile
-- belongs to whoever saved it and doesn't depend on the template.
CREATE TABLE pile_template_claims (
  id uuid PRIMARY KEY,
  account_id uuid NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  template_id uuid,
  version integer,
  shelf_id uuid NOT NULL REFERENCES shelves(id) ON DELETE CASCADE,
  -- How many actions were saved, to tell a repeated save from a longer ranking.
  actions integer NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (template_id, version) REFERENCES pile_template_versions(template_id, number) ON DELETE SET NULL
);
CREATE INDEX pile_template_claims_account ON pile_template_claims(account_id, template_id, version);
CREATE INDEX pile_template_claims_version ON pile_template_claims(template_id, version);
CREATE INDEX pile_template_claims_shelf ON pile_template_claims(shelf_id);
