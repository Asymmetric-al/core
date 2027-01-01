-- Rollback of 20270357366838_al1416_capacity_profile.sql.
-- Refuses once a release has recorded its profile version. The version is written once,
-- and nothing else says which limits were in force. Keep the column then and repair
-- forward. docs/guides/operations/website-capacity.md has the steps.
--
-- The tables are locked in the order in which publishing uses them, so no release can
-- appear between the check and the drop.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.publish_intents, public.site_releases IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF pg_catalog.row_security_active('public.site_releases'::regclass) THEN
    RAISE EXCEPTION 'This role may not see every release. Run the rollback as a role that bypasses row security.'
      USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT 1 FROM public.site_releases WHERE capacity_profile IS NOT NULL) THEN
    RAISE EXCEPTION 'A release has recorded its capacity profile version. Keep this migration and repair forward.'
      USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP TRIGGER publish_intents_open_limit ON public.publish_intents;
DROP FUNCTION private.limit_open_publish_intents();
DROP INDEX public.publish_intents_open_idx;

DELETE FROM public.field_policies
WHERE tenant_id IS NULL AND record_type = 'site_releases' AND field_key = 'capacity_profile';

ALTER TABLE public.site_releases DROP COLUMN capacity_profile;

COMMIT;
SELECT pg_notify('pgrst', 'reload schema');
