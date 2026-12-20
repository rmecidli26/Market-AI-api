-- One saved cover for the general journal or for each company campaign.
CREATE TABLE journal_cover_designs (
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE CASCADE,
  scope_key text NOT NULL,
  campaign_id uuid REFERENCES discount_campaigns(id) ON DELETE CASCADE,
  prompt text NOT NULL CHECK (char_length(prompt) BETWEEN 1 AND 2000),
  image_jpeg bytea NOT NULL CHECK (octet_length(image_jpeg) BETWEEN 4 AND 3750000),
  created_by uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(company_id,scope_key),
  CHECK ((campaign_id IS NULL AND scope_key='general') OR (campaign_id IS NOT NULL AND scope_key=campaign_id::text))
);
SELECT app.enable_tenant_rls('journal_cover_designs');
