-- Persist the adaptive cooldown per proposal (legacy campaigns retain their 7-day interval).
ALTER TABLE discount_campaigns ADD COLUMN suggestion_interval_days integer NOT NULL DEFAULT 7
 CHECK (suggestion_interval_days BETWEEN 5 AND 14);

-- A NULL expiry grants access only when permanent access is explicitly approved.
ALTER TABLE platform_access_requests ADD COLUMN access_mode text
 CHECK (access_mode IN ('timed','permanent'));
SELECT set_config('app.platform_admin','on',true);
UPDATE platform_access_requests SET access_mode='timed' WHERE expires_at IS NOT NULL;
-- Never silently turn a legacy approval with no expiry into a permanent grant.
UPDATE platform_access_requests SET status='revoked' WHERE status='approved' AND expires_at IS NULL;
SELECT set_config('app.platform_admin','off',true);
ALTER TABLE platform_access_requests ADD CONSTRAINT approved_access_has_explicit_mode
 CHECK (status <> 'approved' OR (
   access_mode IS NOT NULL AND (
   (access_mode='timed' AND expires_at IS NOT NULL) OR
   (access_mode='permanent' AND expires_at IS NULL))));
