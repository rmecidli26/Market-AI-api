ALTER TABLE discount_proposals ADD COLUMN journal_at timestamptz;
ALTER TABLE companies ADD COLUMN logo_url text;
SELECT set_config('app.platform_admin', 'on', true);
INSERT INTO roles(code,name,scope,is_system) VALUES ('viewer','Viewer','branch',true);
INSERT INTO role_permissions(role_id,permission_id)
SELECT r.id,p.id FROM roles r CROSS JOIN permissions p WHERE r.code='viewer' AND r.company_id IS NULL
 AND p.code IN ('catalog.view','batch.view','inventory.view','report.view');

-- Product visibility and discount eligibility are separate concerns.
UPDATE company_settings SET boycott_filter=false WHERE boycott_filter;
DELETE FROM boycott_hidden_variants WHERE reason='boycott';
SELECT set_config('app.platform_admin', '', true);
CREATE FUNCTION app.discount_allowed(vid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (
   SELECT 1 FROM product_variants v JOIN products p ON p.id=v.product_id
   LEFT JOIN brands br ON br.id=p.brand_id
   WHERE v.id=vid AND v.deleted_at IS NULL
     AND lower(concat_ws(' ',v.full_name,br.name)) !~ '(^|[^a-z0-9])(coca[^a-z0-9]*cola|fanta|sprite|schweppes|sodastream|sabra|osem|ahava|carrefour|mcdonald|burger king|papa john|johnson)([^a-z]|$)'
     AND NOT EXISTS (SELECT 1 FROM boycott_brands b WHERE b.company_id=v.company_id AND b.active
       AND position(lower(trim(b.pattern)) IN lower(concat_ws(' ',v.full_name,br.name)))>0)
 )
$$;

ALTER TABLE import_jobs ADD COLUMN tracked boolean NOT NULL DEFAULT false;
ALTER TABLE import_jobs ADD COLUMN processing boolean NOT NULL DEFAULT false;
ALTER TABLE sales_history ADD COLUMN import_job_id uuid REFERENCES import_jobs ON DELETE SET NULL;
ALTER TABLE price_history ADD COLUMN import_job_id uuid REFERENCES import_jobs ON DELETE SET NULL;
CREATE INDEX sales_history_job_idx ON sales_history(import_job_id) WHERE import_job_id IS NOT NULL;
CREATE INDEX price_history_job_idx ON price_history(import_job_id) WHERE import_job_id IS NOT NULL;
CREATE TABLE import_links (
 company_id uuid NOT NULL REFERENCES companies,
 job_id uuid NOT NULL REFERENCES import_jobs ON DELETE CASCADE,
 variant_id uuid NOT NULL REFERENCES product_variants ON DELETE CASCADE,
 batch_id uuid REFERENCES product_batches ON DELETE CASCADE,
 movement_id bigint,
 created_variant boolean NOT NULL DEFAULT false,
 version_at timestamptz,
 line_no int NOT NULL,
 PRIMARY KEY(job_id,line_no)
);
CREATE INDEX import_links_variant_idx ON import_links(variant_id);
CREATE INDEX import_links_batch_idx ON import_links(batch_id);
SELECT app.enable_tenant_rls('import_links');
