-- New tenant-scoped workflows. Existing migrations remain untouched.
ALTER TABLE discount_campaigns ALTER COLUMN group_id DROP NOT NULL;
ALTER TABLE discount_campaigns ADD COLUMN reason text NOT NULL DEFAULT 'Əl ilə planlaşdırılmış kampaniya';
ALTER TABLE discount_campaigns ADD COLUMN theme text NOT NULL DEFAULT 'classic';
ALTER TABLE discount_campaigns ADD COLUMN automatic boolean NOT NULL DEFAULT false;
CREATE TABLE company_reminders (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies,
 user_id uuid NOT NULL REFERENCES users, title text NOT NULL, due_at timestamptz NOT NULL,
 dismissed_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX company_reminders_due ON company_reminders(user_id,due_at) WHERE dismissed_at IS NULL;
CREATE TABLE company_messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies,
 user_id uuid NOT NULL REFERENCES users, body text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE company_decisions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies,
 created_by uuid NOT NULL REFERENCES users, title text NOT NULL, body text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(), decided_at timestamptz
);
CREATE TABLE company_decision_votes (
 company_id uuid NOT NULL REFERENCES companies, kind text NOT NULL CHECK(kind IN ('decision','campaign','discount')),
 subject_id uuid NOT NULL, user_id uuid NOT NULL REFERENCES users, vote text NOT NULL CHECK(vote IN ('approved','rejected')),
 created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY(kind,subject_id,user_id)
);
CREATE TABLE platform_access_requests (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(), company_id uuid NOT NULL REFERENCES companies,
 requester_id uuid NOT NULL REFERENCES users, reason text NOT NULL,
 status text NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','approved','rejected','revoked')),
 created_at timestamptz NOT NULL DEFAULT now(), decided_by uuid REFERENCES users, expires_at timestamptz
);
CREATE UNIQUE INDEX platform_access_pending ON platform_access_requests(company_id,requester_id) WHERE status='pending';
SELECT app.enable_tenant_rls('company_reminders');
SELECT app.enable_tenant_rls('company_messages');
SELECT app.enable_tenant_rls('company_decisions');
SELECT app.enable_tenant_rls('company_decision_votes');
SELECT app.enable_tenant_rls('platform_access_requests');

-- Viewer is attached to a company, not a branch. Existing viewer accounts are retained.
SELECT set_config('app.platform_admin','on',true);
UPDATE roles SET scope='company' WHERE code='viewer' AND company_id IS NULL;
UPDATE users SET branch_id=NULL WHERE role_id IN (SELECT id FROM roles WHERE code='viewer');
DELETE FROM role_permissions WHERE role_id IN (SELECT id FROM roles WHERE code='viewer');
SELECT set_config('app.platform_admin','off',true);

-- Logical general database: independent append-only archive schema; no cascading foreign keys.
CREATE SCHEMA market_archive;
CREATE TABLE market_archive.product_history (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 company_id uuid NOT NULL, entity_type text NOT NULL, entity_id uuid NOT NULL,
 operation text NOT NULL, snapshot jsonb NOT NULL, recorded_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX product_history_lookup ON market_archive.product_history(company_id, entity_type, entity_id, recorded_at);
ALTER TABLE market_archive.product_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE market_archive.product_history FORCE ROW LEVEL SECURITY;
CREATE POLICY archive_read ON market_archive.product_history FOR SELECT USING (app.is_platform_admin() OR company_id=app.current_company_id());
CREATE POLICY archive_insert ON market_archive.product_history FOR INSERT WITH CHECK (app.is_platform_admin() OR company_id=app.current_company_id());
CREATE FUNCTION app.archive_product() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE item jsonb;
BEGIN
 IF TG_OP='DELETE' THEN item=to_jsonb(OLD); ELSE item=to_jsonb(NEW); END IF;
 INSERT INTO market_archive.product_history(company_id,entity_type,entity_id,operation,snapshot)
 VALUES ((item->>'company_id')::uuid,TG_TABLE_NAME,(item->>'id')::uuid,TG_OP,item);
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER archive_variants AFTER INSERT OR UPDATE OR DELETE ON product_variants FOR EACH ROW EXECUTE FUNCTION app.archive_product();
CREATE TRIGGER archive_products AFTER INSERT OR UPDATE OR DELETE ON products FOR EACH ROW EXECUTE FUNCTION app.archive_product();
CREATE TRIGGER archive_barcodes AFTER INSERT OR UPDATE OR DELETE ON product_barcodes FOR EACH ROW EXECUTE FUNCTION app.archive_product();
SELECT set_config('app.platform_admin','on',true);
INSERT INTO market_archive.product_history(company_id,entity_type,entity_id,operation,snapshot)
 SELECT company_id,'product_variants',id,'BASELINE',to_jsonb(v) FROM product_variants v
 UNION ALL SELECT company_id,'products',id,'BASELINE',to_jsonb(p) FROM products p
 UNION ALL SELECT company_id,'product_barcodes',id,'BASELINE',to_jsonb(b) FROM product_barcodes b;
SELECT set_config('app.platform_admin','off',true);
CREATE FUNCTION app.protect_product_archive() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION 'Product archive is append-only'; END $$;
CREATE TRIGGER protect_product_archive BEFORE UPDATE OR DELETE OR TRUNCATE ON market_archive.product_history
 FOR EACH STATEMENT EXECUTE FUNCTION app.protect_product_archive();

-- Boycott wording/filter was requested removed previously. Do not change the calculation engine.
CREATE OR REPLACE FUNCTION app.discount_allowed(vid uuid) RETURNS boolean LANGUAGE sql STABLE AS $$
 SELECT EXISTS (SELECT 1 FROM product_variants v WHERE v.id=vid AND v.deleted_at IS NULL)
$$;
