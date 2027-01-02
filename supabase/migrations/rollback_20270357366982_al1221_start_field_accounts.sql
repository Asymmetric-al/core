-- Rollback of 20270357366982_al1221_start_field_accounts.sql. Operator use
-- only, newest migration first. A start or a decision that references its
-- records purpose requires forward repair.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL row_security = off;

LOCK TABLE private.field_account_starts IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT 1 FROM private.field_account_starts) THEN
    RAISE EXCEPTION 'Field Accounts have started. Repair forward instead.' USING ERRCODE = '23514';
  END IF;
END;
$empty$;

DELETE FROM private.field_records_purposes WHERE purpose = 'field_account_start';
SET LOCAL row_security = on;

DROP FUNCTION public.start_field_accounts(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID);
DROP FUNCTION public.read_field_account_start(UUID, UUID, TEXT, UUID);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_field_accounts_doorway(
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
  v_allowed UUID[];
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'field_accounts.view');

  v_allowed := authz.assignment_legal_entities(v_ctx.assignment_id);

  IF p_legal_entity_id IS NOT NULL
     AND (p_legal_entity_id = ANY (v_allowed)) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF NOT EXISTS (
    SELECT FROM public.legal_entities AS le WHERE le.tenant_id = v_ctx.tenant_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'legal_entity_missing');
  ELSIF COALESCE(pg_catalog.cardinality(v_allowed), 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  ELSIF p_legal_entity_id IS NULL AND pg_catalog.cardinality(v_allowed) > 1 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'multi_entity_not_ready');
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'status', 'not_started',
           'legal_entity_id', le.id,
           'legal_entity_name', COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name),
           'observed_at', pg_catalog.statement_timestamp()
         )
    INTO v_answer
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = COALESCE(p_legal_entity_id, v_allowed[1]);

  RETURN v_answer;
END;
$$;

DROP FUNCTION tenant_guard.start_field_accounts(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.read_field_account_start(UUID, UUID, TEXT, UUID);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.field_account_practice_openings(UUID, UUID);

DROP FUNCTION private.record_field_account_start(UUID, UUID, TEXT, UUID, TEXT, UUID, UUID, UUID);
DROP FUNCTION private.field_account_start_receipt(UUID, UUID, TEXT, UUID, UUID, UUID);
DROP FUNCTION private.field_records_of_field_account_start(UUID, UUID);

CREATE OR REPLACE FUNCTION private.field_accounts_started_at(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_currency TEXT,
  OUT started_at TIMESTAMPTZ,
  OUT cutover_zone TEXT
)
RETURNS RECORD
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULL::TIMESTAMPTZ, NULL::TEXT WHERE FALSE;
$$;

CREATE OR REPLACE FUNCTION private.field_account_opening(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT,
  OUT basis TEXT, OUT through_date DATE, OUT captured_cursor BIGINT,
  OUT manifest_id UUID, OUT manifest_sha256 TEXT
)
RETURNS RECORD LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT NULL::TEXT, NULL::DATE, NULL::BIGINT, NULL::UUID, NULL::TEXT WHERE FALSE;
$$;

CREATE OR REPLACE FUNCTION private.field_account_opening_positions(
  p_tenant_id UUID, p_legal_entity_id UUID, p_currency TEXT
)
RETURNS TABLE (field_account_id UUID, amount_minor BIGINT)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT NULL::UUID, NULL::BIGINT WHERE FALSE;
$$;

DROP TABLE private.field_account_starts;

DO $capability$
DECLARE
  v_added CONSTANT TEXT := E'      (''staff_finance'', ''field_accounts.start''),\n';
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

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
