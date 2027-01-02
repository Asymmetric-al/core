-- AL-1219. Before the first comparison only. After it, repair forward: a sealed
-- result is evidence.
BEGIN;
SET LOCAL lock_timeout = '5s';
LOCK TABLE private.field_account_opening_shadows IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_opening_shadows) THEN
    RAISE EXCEPTION 'opening_shadow_already_in_use' USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_field_account_opening_shadow(UUID, UUID, TEXT, UUID);
DROP FUNCTION public.continue_field_account_opening_shadow(UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION public.start_field_account_opening_shadow(UUID, UUID, TEXT, UUID, BIGINT, UUID, UUID);

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_field_account_opening_shadow(UUID, UUID, TEXT, UUID);
DROP FUNCTION tenant_guard.continue_field_account_opening_shadow(UUID, UUID, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.start_field_account_opening_shadow(UUID, UUID, TEXT, UUID, BIGINT, UUID, UUID);
RESET ROLE;

DROP FUNCTION private.field_account_opening_shadow_faults(UUID, UUID, TEXT, UUID, TEXT);
DROP FUNCTION private.field_account_opening_shadow_since(UUID, UUID);
DROP FUNCTION private.field_account_opening_shadow_proof(UUID, UUID, TIMESTAMPTZ);
DROP FUNCTION private.field_account_opening_shadow_batch(UUID, UUID);
DROP FUNCTION private.field_account_opening_shadow_stale(UUID, UUID, INTEGER);
DROP FUNCTION private.field_account_opening_shadow_expected(UUID, UUID);
DROP FUNCTION private.field_account_opening_shadow_changes(UUID, UUID);
DROP FUNCTION private.field_account_opening_shadow_pins(UUID, UUID);
DROP FUNCTION private.field_account_opening_rules_sha256();
DROP FUNCTION private.field_account_opening_shadow_places(UUID, UUID);
DROP FUNCTION private.field_account_gifts_since_opening(UUID, UUID, TIMESTAMPTZ, UUID, INTEGER);

DROP TABLE private.field_account_opening_shadow_results;
DROP TABLE private.field_account_opening_shadow_lines;
DROP TABLE private.field_account_opening_shadow_gifts;
DROP TABLE private.field_account_opening_shadows;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
