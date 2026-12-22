-- Rollback of 20270268140000_al1042_source_family_readiness.sql. Operator use
-- only; the migration runner never applies it. Run it only while that
-- migration is the newest applied and after the application that reads
-- 'source_families' is rolled back. It refuses while any readiness row exists.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_source_readiness_changes IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_source_readiness_changes) THEN
    RAISE EXCEPTION 'accounting_source_readiness_changes holds rows; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_doorway(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'tenant_id', le.tenant_id,
           'legal_entity_id', le.id,
           'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
           'revision', COALESCE(r.revision, 0),
           'started_at', r.started_at,
           'observed_at', pg_catalog.statement_timestamp()
         )
    INTO v_answer
    FROM public.legal_entities AS le
    LEFT JOIN public.accounting_roots AS r
      ON r.tenant_id = le.tenant_id
     AND r.legal_entity_id = le.id
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_entity;

  RETURN v_answer;
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.record_accounting_source_readiness(
  UUID, UUID, TEXT, BIGINT, BOOLEAN, TEXT, INTEGER, BOOLEAN, TEXT[], TEXT, TIMESTAMPTZ, TIMESTAMPTZ, TEXT, TEXT
);
DROP FUNCTION private.accounting_source_admission(UUID, UUID, TEXT, INTEGER, TEXT);
DROP FUNCTION private.accounting_source_readiness(UUID, UUID);
DROP TABLE private.accounting_source_readiness_changes;
DROP FUNCTION private.accounting_environment();
DROP POLICY environment_kind_guard_read ON platform.environment;
REVOKE SELECT (kind) ON TABLE platform.environment FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION platform.environment_kind() FROM tenant_guard;
REVOKE USAGE ON SCHEMA platform FROM tenant_guard;
DROP FUNCTION private.accounting_source_contracts();

COMMIT;
