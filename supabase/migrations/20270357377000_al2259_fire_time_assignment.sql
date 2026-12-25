-- AL-2259. The check and the run of a People import prove the assignment of the person
-- they act for again, in the transaction that reads or writes (ADR-0224, decision 4).
--
-- 1. public.imports_migration_imports: checking_assignment_id is the assignment of the
--    person who asked for the check, acting_assignment_id that of the person who
--    confirmed, and importing_stopped says why a confirmed import is paused, as
--    checking_stopped does for a check. Both assignments come from the caller's own token
--    context. No argument names one. A trigger keeps acting_assignment_id for as long as
--    the import exists and checking_assignment_id for as long as the check does.
-- 2. tenant_guard.prove_live_assignment asks tenant_guard.lock_live_assignment and answers
--    true or false, so that work can pause where a command is refused. The assignment must
--    be this person's, live, in an active organization, and hold the capability. Another
--    assignment of the same person never stands in for it.
-- 3. tenant_guard.hold_import_plan, the gate of the seven worker entries of a check, proves
--    the assignment for imports.commit, the capability of request_data_import_plan. If it
--    is lost, it stores authority_lost as the reason and the entry does nothing else.
-- 4. tenant_guard.hold_import is the same gate for the three worker entries of a confirmed
--    import, for the capability of confirm_data_import. read_import_job, read_import_chunk
--    and record_import_outcomes each had their own copy of its other checks. A paused
--    import stays paused when the person gets the right back: a person decides to go on.
--    record_import_outcomes still records the people who were already added, in the
--    transaction that stores the pause, and no refused row. If they complete the import,
--    it is finished and not paused. The two reads give nothing without the proof.
-- 5. Replaced with the same signature, owner and grants: the trigger function of the
--    table, hold_import_plan, request_data_import_plan, confirm_data_import and the three
--    entries of point 4.
--
-- An import without an assignment is not proved and pauses. There is none to carry over:
-- no kind of import is switched on for any organization, and People import has no live
-- owner (LIVE_IMPORT_OWNERS), so its jobs wait.
--
-- Lock order: the dispatch request, its lease, the organization, the assignment, the
-- import. A human command locks the organization, the assignment and the import in the
-- same order.
--
-- Locks of this file: ALTER TABLE takes ACCESS EXCLUSIVE on the imports, which hold no
-- row, until COMMIT. The lock waits at most five seconds.
--
-- Recovery. A second run stops at ADD COLUMN checking_assignment_id (42701) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regprocedure('tenant_guard.prove_live_assignment(uuid,uuid,uuid,text)') IS NOT NULL;
-- Down: rollback_20270357377000_al2259_fire_time_assignment.sql, only while no check and no
-- import runs or is paused.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN checking_assignment_id uuid
    CHECK (checking_assignment_id <> '00000000-0000-0000-0000-000000000000'),
  ADD COLUMN acting_assignment_id uuid
    CHECK (acting_assignment_id <> '00000000-0000-0000-0000-000000000000'),
  ADD COLUMN importing_stopped text CHECK (importing_stopped ~ '^[a-z][a-z0-9_]{0,79}$'),
  ADD CONSTRAINT imports_migration_imports_assignments_check
    CHECK ((checking_assignment_id IS NULL OR checking_revision IS NOT NULL)
           AND (acting_assignment_id IS NULL OR confirmed_at IS NOT NULL)),
  ADD CONSTRAINT imports_migration_imports_pause_check
    CHECK (importing_stopped IS NULL OR status = 'importing');

CREATE OR REPLACE FUNCTION private.guard_imports_migration_import()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_identity text[] := ARRAY['tenant_id', 'environment', 'id', 'kind', 'created_by', 'created_at'];
  v_after_confirm text[] := ARRAY['status', 'revision', 'updated_at', 'written_count',
    'not_written_count', 'acting_profile_id', 'acting_needs', 'importing_stopped', 'finished_at', 'name',
    'file_name'];
  v_when_finished text[] := ARRAY['name', 'file_name'];
  v_new jsonb;
  v_old jsonb;
  v_planned integer;
  v_last integer;
  v_checking integer;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.confirmed_at IS NOT NULL THEN
      RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 1 THEN
      RAISE EXCEPTION 'imports_migration_import_starts_as_draft' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  v_new := pg_catalog.to_jsonb(NEW);
  v_old := pg_catalog.to_jsonb(OLD);

  IF v_new = v_old THEN
    RETURN NEW;
  END IF;

  IF (OLD.status IN ('done', 'needs_attention')
      AND v_new - v_when_finished <> v_old - v_when_finished)
     OR NEW.revision < OLD.revision
     OR (NEW.checking_revision = OLD.checking_revision
         AND NEW.checking_assignment_id IS DISTINCT FROM OLD.checking_assignment_id)
     OR EXISTS (SELECT FROM pg_catalog.unnest(v_identity) AS f (field)
                 WHERE v_new -> f.field IS DISTINCT FROM v_old -> f.field)
     OR (OLD.confirmed_at IS NOT NULL
         AND (v_new - v_after_confirm <> v_old - v_after_confirm
              OR (NEW.file_name IS NOT NULL AND NEW.file_name IS DISTINCT FROM OLD.file_name)))
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.plan_revision IS NOT NULL AND NEW.plan_revision = OLD.plan_revision
     AND (NEW.mapping_version, NEW.row_count, NEW.new_count, NEW.needs_fixing_count, NEW.needs_decision_count,
          NEW.fill_in_count, NEW.no_change_count, NEW.kept_count, NEW.left_out_count, NEW.held_count)
         IS DISTINCT FROM
         (OLD.mapping_version, OLD.row_count, OLD.new_count, OLD.needs_fixing_count, OLD.needs_decision_count,
          OLD.fill_in_count, OLD.no_change_count, OLD.kept_count, OLD.left_out_count, OLD.held_count)
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.plan_revision IS NULL THEN
    NEW.needs_decision_count := NULL;
    NEW.fill_in_count := NULL;
    NEW.no_change_count := NULL;
    NEW.kept_count := NULL;
    NEW.left_out_count := NULL;
    NEW.held_count := NULL;
  ELSIF NEW.plan_revision IS DISTINCT FROM OLD.plan_revision
     OR (OLD.confirmed_at IS NULL AND NEW.revision <> OLD.revision) THEN
    SELECT p.row_count
      INTO v_planned
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = NEW.tenant_id
       AND p.environment = NEW.environment
       AND p.import_id = NEW.id
       AND p.revision = NEW.plan_revision
       AND p.mapping_version = NEW.mapping_version;

    SELECT pg_catalog.count(*),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'new'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'needs_fixing'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'needs_decision'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'fill_in'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'no_change'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'kept'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'left_out'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'held'),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'checking'),
           coalesce(pg_catalog.max(r.position), 0)
      INTO NEW.row_count, NEW.new_count, NEW.needs_fixing_count, NEW.needs_decision_count,
           NEW.fill_in_count, NEW.no_change_count, NEW.kept_count, NEW.left_out_count, NEW.held_count,
           v_checking, v_last
      FROM public.imports_migration_staged_rows AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.environment = NEW.environment
       AND r.import_id = NEW.id
       AND r.plan_revision = NEW.plan_revision;

    IF NEW.row_count IS DISTINCT FROM v_planned OR NEW.row_count <> v_last OR v_checking > 0 THEN
      RAISE EXCEPTION 'imports_migration_plan_is_incomplete' USING ERRCODE = '23514';
    END IF;

    NEW.reviewed_plan_revision := NEW.plan_revision;
  END IF;

  IF NEW.plan_revision IS NOT NULL
     OR (NEW.checking_revision = OLD.checking_revision
         AND (NEW.file_id, NEW.mapping_version) IS DISTINCT FROM (OLD.file_id, OLD.mapping_version)) THEN
    NEW.checking_revision := NULL;
    NEW.checking_operation_id := NULL;
    NEW.checking_profile_id := NULL;
    NEW.checking_actor_id := NULL;
    NEW.checking_assignment_id := NULL;
    NEW.checking_started_at := NULL;
    NEW.checking_stopped := NULL;
  END IF;

  IF NEW.status IN ('done', 'needs_attention')
     AND (NEW.written_count, NEW.not_written_count) <> (
       SELECT pg_catalog.count(*) FILTER (WHERE o.outcome = 'added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_added')
         FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = NEW.tenant_id
          AND o.environment = NEW.environment
          AND o.import_id = NEW.id)
  THEN
    RAISE EXCEPTION 'imports_migration_outcomes_are_incomplete' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_imports', key.field_key, surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['checking_assignment_id', 'acting_assignment_id', 'importing_stopped']) AS key (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.prove_live_assignment(
  p_tenant_id uuid,
  p_actor_id uuid,
  p_assignment_id uuid,
  p_capability text
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  -- Without a capability lock_live_assignment asks for a missionary instead.
  IF p_tenant_id IS NULL OR p_actor_id IS NULL OR p_assignment_id IS NULL OR p_capability IS NULL THEN
    RETURN false;
  END IF;

  v_ctx.actor_id := p_actor_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_assignment_id;

  BEGIN
    PERFORM tenant_guard.lock_live_assignment(v_ctx, p_capability);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN false;
  END;

  RETURN true;
END;
$$;
ALTER FUNCTION tenant_guard.prove_live_assignment(uuid, uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.prove_live_assignment(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.prove_live_assignment(uuid, uuid, uuid, text) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import_plan(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_needs_lease boolean,
  OUT outcome text,
  OUT import public.imports_migration_imports,
  OUT lease public.workflow_chunk_leases
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT r.*
    INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (v_request.workflow_name = 'workflows/chunk.requested'
      AND v_request.subject_type = 'import_plan'
      AND v_request.subject_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  IF p_needs_lease IS NOT FALSE THEN
    SELECT l.*
      INTO lease
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
       AND l.chunk_key = (v_request.context ->> 'chunk')::integer
       FOR UPDATE OF l;

    IF (lease.dispatch_request_id = p_dispatch_request_id
        AND lease.fencing_token = p_fencing_token
        AND lease.status = 'leased'
        AND lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
      RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
    END IF;

    IF lease.chunk_size IS NULL THEN
      RAISE EXCEPTION 'imports: the chunk has no size' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- A human command locks the organization and the assignment before the import, so this does too.
  SELECT i.checking_actor_id, i.checking_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid;

  v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.commit');

  SELECT i.*
    INTO import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  outcome := CASE
    WHEN (import.checking_revision = (v_request.context ->> 'planRevision')::integer
          AND import.checking_profile_id::text = v_request.context ->> 'actorId'
          AND import.checking_stopped IS NULL) IS TRUE THEN 'held'
    ELSE 'replaced'
  END;

  IF outcome = 'held' AND v_proved IS NOT TRUE THEN
    outcome := 'authority_lost';

    UPDATE public.imports_migration_imports AS i
       SET checking_stopped = outcome,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = import.tenant_id
       AND i.environment = import.environment
       AND i.id = import.id;
  END IF;
END;
$$;

CREATE FUNCTION tenant_guard.hold_import(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_needs_lease boolean,
  OUT outcome text,
  OUT import public.imports_migration_imports,
  OUT lease public.workflow_chunk_leases
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT r.*
    INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF (v_request.workflow_name = 'workflows/chunk.requested'
      AND v_request.subject_type = 'import'
      AND v_request.subject_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  IF p_needs_lease IS NOT FALSE THEN
    SELECT l.*
      INTO lease
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
       AND l.chunk_key = (v_request.context ->> 'chunk')::integer
       FOR UPDATE OF l;

    IF (lease.dispatch_request_id = p_dispatch_request_id
        AND lease.fencing_token = p_fencing_token
        AND lease.status = 'leased'
        AND lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
      RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
    END IF;

    IF lease.chunk_size IS NULL THEN
      RAISE EXCEPTION 'imports: the chunk has no size' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- A human command locks the organization and the assignment before the import, so this does too.
  SELECT i.confirmed_by, i.acting_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     AND i.confirmed_at IS NOT NULL;

  v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.commit');

  SELECT i.*
    INTO import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     AND i.confirmed_at IS NOT NULL
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  outcome := CASE
    WHEN (import.plan_revision = (v_request.context ->> 'planRevision')::integer
          AND import.acting_profile_id::text = v_request.context ->> 'actorId') IS TRUE THEN 'held'
    ELSE 'replaced'
  END;

  IF outcome = 'held' AND (v_proved IS NOT TRUE OR import.importing_stopped IS NOT NULL) THEN
    outcome := 'authority_lost';

    UPDATE public.imports_migration_imports AS i
       SET importing_stopped = outcome,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = import.tenant_id
       AND i.environment = import.environment
       AND i.id = import.id
       AND i.status = 'importing'
       AND i.importing_stopped IS NULL;
  END IF;
END;
$$;
ALTER FUNCTION tenant_guard.hold_import(uuid, uuid, bigint, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_import(uuid, uuid, bigint, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_import(uuid, uuid, bigint, boolean) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.request_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_person_id uuid;
  v_revision integer;
  v_request_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  SELECT s.*
    INTO v_step
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_step.import_id <> v_import.id OR v_step.step <> 'plan_built' THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', NULL);
  END IF;

  IF v_import.checking_operation_id = p_operation_id THEN
    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = 'workflow-chunk/import_plan/' || v_import.id::text || '/'
                               || v_import.checking_revision::text || '/1'
       AND r.status = 'pending';

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_mapping_versions AS m
        WHERE m.tenant_id = v_import.tenant_id
          AND m.environment = v_import.environment
          AND m.import_id = v_import.id
          AND m.version = v_import.mapping_version
          AND m.confirmed)
     OR EXISTS (
       SELECT FROM public.imports_migration_plan_revisions AS p
        WHERE p.tenant_id = v_import.tenant_id
          AND p.environment = v_import.environment
          AND p.operation_id = p_operation_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  SELECT greatest(v_import.last_plan_revision, coalesce(pg_catalog.max(p.revision), 0)) + 1
    INTO v_revision
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id;

  UPDATE public.imports_migration_imports AS i
     SET plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
         last_plan_revision = v_revision,
         checking_revision = v_revision,
         checking_operation_id = p_operation_id,
         checking_profile_id = v_person_id,
         checking_actor_id = v_ctx.actor_id,
         checking_assignment_id = v_ctx.assignment_id,
         checking_started_at = pg_catalog.clock_timestamp(),
         checking_stopped = NULL,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_plan', v_import.id::text,
    'workflow-chunk/import_plan/' || v_import.id::text || '/' || v_revision::text || '/1',
    pg_catalog.jsonb_build_object('planRevision', v_revision, 'chunk', 1, 'actorId', v_person_id)
  )
  RETURNING id INTO v_request_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_on boolean;
  v_import public.imports_migration_imports%ROWTYPE;
  v_plan public.imports_migration_plan_revisions%ROWTYPE;
  v_content jsonb;
  v_person_id uuid;
  v_key text;
  v_request_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  IF v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_key := 'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/1';

  IF v_import.confirmed_at IS NOT NULL THEN
    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = v_key
       AND r.status = 'pending';

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
  END IF;

  PERFORM
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_import.needs_fixing_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
  END IF;

  IF v_import.needs_decision_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_decision');
  END IF;

  IF v_import.new_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_to_add');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || v_ctx.tenant_id::text, 0));

  IF EXISTS (
    SELECT FROM private.import_batches AS b
     WHERE b.tenant_id = v_ctx.tenant_id
       AND (b.state IN ('committing', 'reversing')
            OR (b.state = 'paused' AND b.phase IN ('apply', 'reverse')))
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  SELECT p.*
    INTO STRICT v_plan
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  v_content := v_plan.content::jsonb;

  UPDATE public.imports_migration_imports AS i
     SET status = 'importing',
         confirmed_by = v_ctx.actor_id,
         confirmed_at = pg_catalog.clock_timestamp(),
         acting_profile_id = v_person_id,
         acting_assignment_id = v_ctx.assignment_id,
         acting_needs = '[{"key": "imports.run"}]'::jsonb,
         file_sha256 = v_content ->> 'sourceDigest',
         plan_sha256 = v_plan.content_sha256,
         schema_version = v_plan.schema_version,
         profile_id = v_plan.profile_id,
         profile_version = v_plan.profile_version,
         mapped_fields = (
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object('column', c.item -> 'column', 'field', c.item -> 'field')
                    ORDER BY c.place)
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}')
                    WITH ORDINALITY AS c (item, place)),
         retention_class = 'run_evidence',
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'import_confirmed', v_ctx.actor_id, 'run_evidence'
  );

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text, v_key,
    pg_catalog.jsonb_build_object(
      'planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_person_id)
  )
  RETURNING id INTO v_request_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_job(
  p_tenant_id uuid,
  p_dispatch_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'import_id', v_import.id,
    'kind', v_import.kind,
    'plan_revision', v_import.plan_revision,
    'acting_profile_id', v_import.acting_profile_id,
    'acting_needs', v_import.acting_needs,
    'profile_id', v_import.profile_id,
    'profile_version', v_import.profile_version);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', v_import.row_count,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(s.content ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND s.planned = 'new'
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.record_import_outcomes(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_outcomes jsonb
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_planned integer;
  v_outcome text;
  v_added integer;
  v_not_added integer;
  v_lost boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome NOT IN ('held', 'authority_lost') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  -- A person who was added exists, so that is recorded also without the right. A refused
  -- row then stays undecided: whoever resumes gets it decided again under their own right.
  v_lost := v_held.outcome = 'authority_lost';

  v_import := v_held.import;
  v_lease := v_held.lease;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  IF v_import.status <> 'importing' THEN
    RAISE EXCEPTION 'imports: the import is not importing' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_outcomes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the outcomes are not a list' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_planned
    FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = g.row_number
     AND s.planned = 'new'
     AND s.position > v_from
     AND s.position <= v_from + v_lease.chunk_size;

  IF v_planned <> pg_catalog.jsonb_array_length(p_outcomes) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  v_added := 0;
  v_not_added := 0;

  FOR v_outcome IN
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id,
           g.row_number, g.outcome, g.reason_code, g.added_record_id, 'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid)
     WHERE NOT v_lost OR g.outcome = 'added'
    ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING
    RETURNING outcome
  LOOP
    IF v_outcome = 'added' THEN
      v_added := v_added + 1;
    ELSE
      v_not_added := v_not_added + 1;
    END IF;
  END LOOP;

  IF v_added + v_not_added > 0 THEN
    v_added := v_import.written_count + v_added;
    v_not_added := v_import.not_written_count + v_not_added;

    UPDATE public.imports_migration_imports AS i
       SET written_count = v_added,
           not_written_count = v_not_added,
           status = CASE WHEN v_added + v_not_added < i.new_count THEN 'importing'
                         WHEN v_not_added = 0
                              AND coalesce(i.left_out_count, 0) + coalesce(i.held_count, 0)
                                  + coalesce(i.fill_in_count, 0) = 0 THEN 'done'
                         ELSE 'needs_attention' END,
           finished_at = CASE WHEN v_added + v_not_added < i.new_count THEN NULL
                              ELSE pg_catalog.clock_timestamp() END,
           importing_stopped = CASE WHEN v_added + v_not_added < i.new_count THEN i.importing_stopped END,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;
  END IF;

  IF v_lost AND v_import.status = 'importing' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'authority_lost');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'tenant_id', v_import.tenant_id,
    'status', v_import.status,
    'written_count', v_import.written_count,
    'not_written_count', v_import.not_written_count);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
