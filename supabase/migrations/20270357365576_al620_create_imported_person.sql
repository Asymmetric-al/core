-- EXPAND-EXCEPTION: The REVOKE statements clear the default grants of the functions this file creates. issue=AL-620
-- AL-620 (narrowed). The entry through which a running People import creates a person. It writes
-- nothing itself: tenant_guard.create_person (20270357365575) makes the person, the audit event and
-- the receipt.
--
-- create_imported_person is for the server only. It proves the import, the person who confirmed it,
-- that person's stored assignment with imports.run and admin.crm.manage, and the confirmed row with
-- the same values.
--
-- Lock order: the organization, the assignment, the import, then the locks of create_person. The
-- import stays locked until the person is made, so record_import_outcomes waits for that, and a row
-- that has its outcome adds nobody.
--
-- Today no assignment holds imports.run, so it answers authority_lost to everybody. No page, route
-- or job calls it yet.
--
-- Locks of this file: none on a table. It creates two functions.
--
-- Recovery. A second run stops at CREATE FUNCTION (42723) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regprocedure('public.create_imported_person(uuid,uuid,integer,uuid,jsonb,uuid[])') IS NOT NULL;
-- Down: rollback_20270357365576_al620_create_imported_person.sql, before the rollback of 20270357365575.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.create_imported_person(
  p_tenant_id uuid,
  p_import_id uuid,
  p_row_number integer,
  p_acting_profile_id uuid,
  p_values jsonb,
  p_separate_from uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_staged jsonb;
  v_person jsonb;
  v_identity text;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  -- hold_import locks the organization and the assignment before the import, so this does too.
  SELECT i.confirmed_by, i.acting_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.run')
    AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'admin.crm.manage');

  SELECT * INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR SHARE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  IF v_proved IS NOT TRUE OR p_acting_profile_id IS DISTINCT FROM v_import.acting_profile_id THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'authority_lost');
  END IF;

  v_person := tenant_guard.person_values(p_values);

  IF v_person IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  v_identity := 'import/' || p_import_id::text || '/row/' || p_row_number::text;

  IF v_identity IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'row_not_open');
  END IF;

  v_answer := tenant_guard.person_receipt_answer(p_tenant_id, v_identity, v_person);

  -- The import knows one answer for a person who was erased, or was added with other values.
  IF v_answer ->> 'outcome' <> 'added' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'changed_since_check');
  END IF;

  IF v_answer IS NOT NULL THEN
    RETURN v_answer;
  END IF;

  IF v_import.status <> 'importing' OR v_import.importing_stopped IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'import_not_running');
  END IF;

  SELECT (SELECT pg_catalog.jsonb_agg(effect.value - 'column')
            FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS effect (value))
    INTO v_staged
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = p_row_number
     AND s.planned = 'new'
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = s.tenant_id
          AND o.environment = s.environment
          AND o.import_id = s.import_id
          AND o.row_number = s.row_number);

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'row_not_open');
  END IF;

  -- No field comes twice (person_values), so containment both ways is the same list in any order.
  IF (v_staged @> p_values AND p_values @> v_staged) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  RETURN tenant_guard.create_person(p_tenant_id, v_identity, v_import.acting_profile_id, 'api', v_person, p_separate_from);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_imported_person(
  p_expected_tenant_id uuid,
  p_import_id uuid,
  p_row_number integer,
  p_acting_profile_id uuid,
  p_values jsonb,
  p_separate_from uuid[]
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_subject text := p_import_id::text;
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id
     AND r.subject_id = v_subject
     AND r.subject_type = 'import';

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.create_imported_person(
    v_tenant, p_import_id, p_row_number, p_acting_profile_id, p_values, p_separate_from);
END;
$$;

ALTER FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
