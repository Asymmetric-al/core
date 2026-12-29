-- AL-620. Check the reviewed people against the confirmed import row. A retry must present
-- the same set, even after staging expires. The caller and its grants stay the same.
-- This ships with 20270357366594. No application page, route or job calls create_imported_person
-- yet. Between the two migrations the old entry omits typed_email, so the new writer refuses
-- a new import row without writing anything.
--
-- Locks of this file: none on application tables. The owner replaces the function with a
-- temporary CREATE grant on its schema.
--
-- Recovery. A second run replaces the same definition. This check returns true for the new body:
--   SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--     'tenant_guard.create_imported_person(uuid,uuid,integer,uuid,jsonb,uuid[])'::regprocedure),
--     'crm_separation_digest') > 0;
-- Down: rollback_20270357366595_al620_imported_person.sql after reverting 20270357366596
-- and before reverting 20270357366594. Once a marker or separation decision exists, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_imported_person(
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
  v_beside uuid[];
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

  -- Only an authorized replay with the same decision may recover the original answer, even after
  -- retention removes the staged row. The receipt key is locked by person_receipt_answer.
  IF v_answer IS NOT NULL THEN
    IF p_separate_from IS NULL OR NOT EXISTS (
      SELECT FROM public.crm_person_receipts AS r
       WHERE r.tenant_id = p_tenant_id AND r.identity = v_identity
         AND r.separation_digest IS NOT DISTINCT FROM private.crm_separation_digest(p_separate_from)) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
    END IF;
    RETURN v_answer;
  END IF;

  IF v_import.status <> 'importing' OR v_import.importing_stopped IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'import_not_running');
  END IF;

  SELECT (SELECT pg_catalog.jsonb_agg(effect.value - 'column')
            FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS effect (value)),
         CASE WHEN s.decision = 'add_as_new' THEN s.fitted_record_ids ELSE '{}' END
    INTO v_staged, v_beside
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

  -- The list decides whether the address stays with somebody else, so it has to be the one of the row
  -- that a member decided to add as a new person.
  IF (v_beside @> p_separate_from AND p_separate_from @> v_beside) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  -- No field comes twice (person_values), so containment both ways is the same list in any order.
  IF (v_staged @> p_values AND p_values @> v_staged) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  RETURN tenant_guard.create_person(p_tenant_id, v_identity, v_import.acting_profile_id, 'api',
    v_person || pg_catalog.jsonb_build_object('typed_email', private.crm_typed_email(p_values)), p_separate_from);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
