BEGIN;
SET LOCAL lock_timeout = '5s';

DELETE FROM public.field_policies
WHERE tenant_id IS NULL AND record_type = 'site_releases' AND field_key = 'audience';

ALTER TABLE public.site_releases DROP COLUMN audience;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
