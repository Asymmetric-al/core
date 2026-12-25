-- Rollback of 20270357395000_al1144_support_sources.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the
-- newest applied and after the application that calls these functions is rolled
-- back. It refuses while any missionary or fund was linked.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.field_support_sources IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_support_sources) THEN
    RAISE EXCEPTION 'Field support sources hold rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.set_field_support_source(UUID, UUID, UUID, JSONB, UUID, UUID);
DROP FUNCTION public.read_field_support_sources(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.set_field_support_source(UUID, UUID, UUID, JSONB, UUID, UUID);
DROP FUNCTION tenant_guard.read_field_support_sources(UUID, UUID, TEXT, UUID, TEXT, TEXT, UUID);
RESET ROLE;
DROP FUNCTION private.field_support_target_link(UUID, TEXT, UUID, TIMESTAMPTZ);
DROP TABLE private.field_support_sources;
DROP INDEX public.funds_tenant_entity_name_idx;
DROP INDEX public.funds_tenant_entity_missionary_idx;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
