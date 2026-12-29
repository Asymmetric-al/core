-- EXPAND-EXCEPTION: The service role loses EXECUTE on both create_imported_person entries. No page, route or job calls them (People import has no live owner, LIVE_IMPORT_OWNERS), and write_imported_person takes their place in the same transaction. The other REVOKEs clear default grants of the functions this file creates and take back this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-620
-- AL-620, the import part. Phase 30: an import adds a person only with its batch in hand.
--
-- 1. write_imported_person is the only entry through which the job of an import adds a person. The
--    organization comes from the dispatch request. tenant_guard.hold_import_write proves the lease,
--    the assignment, the plan, the batch and the open row under the locks that last until the person,
--    the audit event and the receipt are committed. Only then does it call create_imported_person.
-- 2. Without the batch nothing is written. A worker whose answer got lost still hears whom its row
--    added: for the request, import and plan of that row, while the person who confirmed holds both
--    rights, and with the same values and the same decision. A refusal names nobody.
-- 3. create_imported_person also finishes the batch in hand after a person pressed Stop. It can't tell
--    a batch itself, so the service role can no longer call either of its two entries.
-- 4. The receipt still names the import and the row and never the lease, so a later worker gets the
--    same answer.
--
-- Lock order, as in hold_import: the dispatch request, its lease, the organization, the assignment,
-- the import, the receipt, the address.
--
-- Recovery. A second run stops at CREATE FUNCTION write_imported_person (42723) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.write_imported_person(uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[])') IS NOT NULL;
-- Down: rollback_20270357468700_al620_shared_mailbox_import.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_imported_person(p_tenant_id uuid, p_import_id uuid, p_row_number integer, p_acting_profile_id uuid, p_values jsonb, p_separate_from uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  -- Only write_imported_person calls this, after it proved the batch. After Stop that batch is finished.
  IF ((v_import.status = 'importing' AND v_import.importing_stopped IS NULL)
      OR (v_import.status = 'stopping' AND v_import.importing_stopped = 'stopped_by_person')) IS NOT TRUE THEN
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
$function$;

CREATE FUNCTION tenant_guard.write_imported_person(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_import_id uuid, p_plan_revision integer, p_row_number integer, p_acting_profile_id uuid, p_values jsonb, p_separate_from uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held text;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_person jsonb;
  v_identity text;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  BEGIN
    v_held := tenant_guard.hold_import_write(
      p_tenant_id, p_dispatch_request_id, p_fencing_token, p_import_id, p_plan_revision,
      p_acting_profile_id, p_row_number);
  EXCEPTION WHEN SQLSTATE '55000' THEN
    IF SQLERRM <> 'workflow_chunk_lease_lost' THEN
      RAISE;
    END IF;

    v_held := 'lease_lost';
  END;

  IF v_held = 'held' THEN
    RETURN tenant_guard.create_imported_person(
      p_tenant_id, p_import_id, p_row_number, p_acting_profile_id, p_values, p_separate_from);
  END IF;

  -- The batch is not in hand. From here on nothing is written: a worker whose answer got lost only
  -- hears whom this row added before.
  SELECT i.confirmed_by, i.acting_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_imports AS i
    JOIN public.workflow_dispatch_requests AS r
      ON r.tenant_id = i.tenant_id
     AND r.subject_id = i.id::text
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     AND i.plan_revision = p_plan_revision
     AND i.confirmed_at IS NOT NULL
     AND r.id = p_dispatch_request_id
     AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import'
     AND r.context ->> 'planRevision' = p_plan_revision::text
     AND r.context ->> 'actorId' = i.acting_profile_id::text;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  -- The same order as hold_import: the organization and the assignment before the import.
  v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.run')
    AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'admin.crm.manage');

  SELECT * INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR SHARE OF i;

  IF v_proved IS NOT TRUE OR p_acting_profile_id IS DISTINCT FROM v_import.acting_profile_id THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'authority_lost');
  END IF;

  v_person := tenant_guard.person_values(p_values);

  IF v_person IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  v_identity := 'import/' || p_import_id::text || '/row/' || p_row_number::text;

  IF v_identity IS NOT NULL THEN
    v_answer := tenant_guard.person_receipt_answer(p_tenant_id, v_identity, v_person);
  END IF;

  IF v_answer ->> 'outcome' <> 'added' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'changed_since_check');
  END IF;

  IF v_answer IS NOT NULL THEN
    IF p_separate_from IS NULL OR NOT EXISTS (
      SELECT FROM public.crm_person_receipts AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.identity = v_identity
         AND r.separation_digest IS NOT DISTINCT FROM private.crm_separation_digest(p_separate_from)) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
    END IF;

    RETURN v_answer;
  END IF;

  IF v_held = 'lease_lost' THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome',
    CASE WHEN v_import.status = 'importing' THEN 'row_not_open' ELSE 'import_not_running' END);
END;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.write_imported_person(uuid, uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.write_imported_person(uuid, uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[]) TO service_role;
REVOKE EXECUTE ON FUNCTION tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) FROM service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE EXECUTE ON FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) FROM service_role;

CREATE FUNCTION public.write_imported_person(p_dispatch_request_id uuid, p_fencing_token bigint, p_import_id uuid, p_plan_revision integer, p_row_number integer, p_acting_profile_id uuid, p_values jsonb, p_separate_from uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.write_imported_person(
    v_tenant, p_dispatch_request_id, p_fencing_token, p_import_id, p_plan_revision, p_row_number,
    p_acting_profile_id, p_values, p_separate_from);
END;
$function$;

REVOKE ALL ON FUNCTION public.write_imported_person(uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[]) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.write_imported_person(uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[]) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
