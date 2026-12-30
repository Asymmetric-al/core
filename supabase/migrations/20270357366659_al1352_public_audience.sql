-- AL-1352. Page and navigation releases have one audience. This constant
-- default covers existing releases without changing their immutable bodies.
--
-- Recovery. A second run fails at ADD COLUMN audience. If the ledger
-- entry is missing, record the version only when this check returns true.
-- Check begins
-- SELECT EXISTS (
--   SELECT 1 FROM pg_catalog.pg_constraint
--   WHERE conrelid = 'public.site_releases'::regclass
--     AND conname = 'site_releases_audience_check' AND convalidated
-- ) AND 5 = (
--   SELECT count(*) FROM public.field_policies
--   WHERE tenant_id IS NULL AND record_type = 'site_releases' AND field_key = 'audience'
-- );
-- Check ends
-- To reverse, use rollback_20270357366659_al1352_public_audience.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.site_releases
  ADD COLUMN audience text NOT NULL DEFAULT 'public'
    CONSTRAINT site_releases_audience_check CHECK (audience = 'public');

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT 'site_releases', 'audience', surface,
       surface IN ('mission_control', 'public'), false, false, 'public'
FROM unnest(ARRAY['mission_control','donor','missionary','public','export']) AS surface;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
