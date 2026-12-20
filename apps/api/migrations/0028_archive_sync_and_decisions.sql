-- A durable queue for replicating the general archive to an independent PostgreSQL database.
CREATE TABLE market_archive.source_instance (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 instance_id uuid NOT NULL DEFAULT gen_random_uuid()
);
INSERT INTO market_archive.source_instance(singleton) VALUES(true);
CREATE TABLE market_archive.replication_receipts (
 history_id bigint NOT NULL REFERENCES market_archive.product_history(id),
 destination_id uuid NOT NULL,
 PRIMARY KEY(history_id,destination_id),
 replicated_at timestamptz NOT NULL DEFAULT now()
);

-- Typed company decisions can apply a branch status change only after unanimous approval.
ALTER TABLE company_decisions ADD COLUMN action jsonb;
-- Restrict direct execution to the existing normal branch management flow; approved decisions are an additional audited path.
SELECT set_config('app.platform_admin','on',true);
UPDATE discount_proposals SET journal_at=COALESCE(decided_at,now()) WHERE status='approved' AND journal_at IS NULL;
SELECT set_config('app.platform_admin','off',true);

-- Retain recycle-bin hiding, disable only boycott-specific behavior.
SELECT set_config('app.platform_admin','on',true);
UPDATE company_settings SET boycott_filter=false WHERE boycott_filter;
DELETE FROM boycott_hidden_variants WHERE reason='boycott';
SELECT set_config('app.platform_admin','off',true);
CREATE OR REPLACE FUNCTION app.boycott_refresh(p_company uuid,p_variant uuid DEFAULT NULL) RETURNS void LANGUAGE sql AS $$
 DELETE FROM boycott_hidden_variants WHERE company_id=p_company AND reason='boycott' AND (p_variant IS NULL OR variant_id=p_variant)
$$;
