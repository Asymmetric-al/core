-- Rollback of 20270357366974_al1218_opening_manifest.sql. Operator use only; the
-- migration runner never applies it. Run it before the rollback of any migration
-- that was applied earlier, and after the application that calls its two commands
-- is rolled back. It refuses once Finance has prepared an opening, and for a role
-- that row security would keep from seeing one.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $order$
BEGIN
  IF to_regclass('private.field_account_starts') IS NOT NULL OR
     (SELECT strpos(prosrc, 'v_boundary_at') > 0 FROM pg_proc WHERE oid = 'tenant_guard.save_field_account_opening'::regproc) THEN
    RAISE EXCEPTION 'Undo later Field Accounts migrations first. Repair started accounts forward.' USING ERRCODE = '23514';
  END IF;
END;
$order$;
SET LOCAL row_security = off;

LOCK TABLE private.field_account_opening_manifests IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_opening_manifests) THEN
    RAISE EXCEPTION 'The opening manifests hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$empty$;
SET LOCAL row_security = on;

DO $capability$
DECLARE
  v_added CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.prepare_opening''),\n';
  v_text TEXT := pg_catalog.pg_get_functiondef('authz.assignment_capabilities(uuid)'::REGPROCEDURE);
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_added, ''))
     <> pg_catalog.length(v_added) THEN
    RAISE EXCEPTION 'authz.assignment_capabilities has another text than expected'
      USING ERRCODE = '55000';
  END IF;
  EXECUTE pg_catalog.replace(v_text, v_added, '');
END;
$capability$;

DROP FUNCTION public.save_field_account_opening(
  UUID, UUID, TEXT, BIGINT, TEXT, DATE, TEXT, BOOLEAN, UUID, UUID);
DROP FUNCTION public.review_field_account_opening(UUID, UUID, TEXT, DATE);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.save_field_account_opening(
  UUID, UUID, TEXT, BIGINT, TEXT, DATE, TEXT, BOOLEAN, UUID, UUID);
DROP FUNCTION tenant_guard.review_field_account_opening(UUID, UUID, TEXT, DATE);
RESET ROLE;

DROP FUNCTION private.field_account_opening_manifest_faults(UUID, UUID, TEXT, UUID, TEXT);
DROP FUNCTION private.field_account_opening_package(UUID, UUID, TEXT, DATE);
DROP FUNCTION private.field_account_earlier_facts(UUID, UUID, TEXT, DATE, TEXT);
DROP FUNCTION private.field_account_opening_statement();
DROP TABLE private.field_account_opening_manifest_positions;
DROP TABLE private.field_account_opening_manifests;
DROP FUNCTION private.field_account_opening_position_belongs();
DROP FUNCTION private.field_account_opening_manifest_whole();

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
