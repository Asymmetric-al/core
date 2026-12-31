-- AL-2576. A suspension stops a running import but leaves a waiting request
-- available for the worker's ordinary retry. Keep the dispatch and lease locks
-- before the ministry, assignment and import. A suspended ministry authorizes
-- no writes. A held batch can still report what was saved before the stop.
--
-- Recovery. This file runs again unchanged. This check is true after commit.
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--   'tenant_guard.hold_import(uuid,uuid,bigint,boolean)'::regprocedure),
--   'organization_suspended') > 0;
-- Check ends
-- Down: rollback_20270357366748_al2576_suspended_organization.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION tenant_guard.hold_import_file(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_needs_lease boolean, OUT outcome text, OUT upload public.imports_migration_uploads)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_suspended boolean;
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
      AND v_request.subject_type = 'import_file'
      AND v_request.subject_id ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  IF p_needs_lease IS NOT FALSE THEN
    SELECT l.*
      INTO v_lease
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = v_request.subject_type
       AND l.subject_id = v_request.subject_id
       AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
       AND l.chunk_key = (v_request.context ->> 'chunk')::integer
       FOR UPDATE OF l;

    -- A pre-claim stop (NULL) may not supersede an active attempt. A post-claim
    -- stop or finish (true) must own that attempt. Reads and verdicts pass false.
    IF p_needs_lease IS NULL THEN
      IF v_lease.status = 'leased' AND v_lease.lease_expires_at > pg_catalog.clock_timestamp() THEN
        outcome := 'replaced';
        RETURN;
      END IF;
    ELSIF (v_lease.dispatch_request_id = p_dispatch_request_id
        AND v_lease.fencing_token = p_fencing_token
        AND v_lease.status = 'leased'
        AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
      RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
    END IF;
  END IF;

  -- A human command locks the organization and the assignment before the import, so this does too.
  SELECT u.read_actor_id, u.read_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = p_tenant_id
     AND u.environment = private.imports_environment()
     AND u.id = v_request.subject_id::uuid;

  v_suspended := private.share_lock_tenant(p_tenant_id) = 'suspended';
  v_proved := NOT v_suspended AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.prepare');

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
    JOIN public.imports_migration_uploads AS u
      ON u.tenant_id = i.tenant_id
     AND u.environment = i.environment
     AND u.import_id = i.id
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND u.id = v_request.subject_id::uuid
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  SELECT u.*
    INTO STRICT upload
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = v_import.tenant_id
     AND u.environment = v_import.environment
     AND u.id = v_request.subject_id::uuid
     FOR UPDATE OF u;

  -- A returned row unpacks every value in it, and no caller needs the findings.
  upload.header_reads := NULL;

  outcome := CASE
    WHEN (v_import.file_id = upload.id
          AND v_import.confirmed_at IS NULL
          AND upload.read_revision = (v_request.context ->> 'planRevision')::integer
          AND upload.read_for::text = v_request.context ->> 'actorId'
          AND upload.row_count IS NULL
          AND upload.read_stopped IS NULL) IS TRUE THEN 'held'
    ELSE 'replaced'
  END;

  IF outcome = 'held' AND v_proved IS NOT TRUE THEN
    outcome := CASE WHEN v_suspended THEN 'organization_suspended' ELSE 'authority_lost' END;

    UPDATE public.imports_migration_uploads AS u
       SET read_stopped = outcome
     WHERE u.tenant_id = upload.tenant_id
       AND u.environment = upload.environment
       AND u.id = upload.id
       AND u.state IN ('waiting', 'clean');
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import_plan(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_needs_lease boolean, OUT outcome text, OUT import public.imports_migration_imports, OUT lease public.workflow_chunk_leases)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_suspended boolean;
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

  v_suspended := private.share_lock_tenant(p_tenant_id) = 'suspended';
  v_proved := NOT v_suspended AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.prepare');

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
    outcome := CASE WHEN v_suspended THEN 'organization_suspended' ELSE 'authority_lost' END;

    UPDATE public.imports_migration_imports AS i
       SET checking_stopped = outcome,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = import.tenant_id
       AND i.environment = import.environment
       AND i.id = import.id;
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_needs_lease boolean, OUT outcome text, OUT import public.imports_migration_imports, OUT lease public.workflow_chunk_leases)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_suspended boolean;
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

  v_suspended := private.share_lock_tenant(p_tenant_id) = 'suspended';
  v_proved := NOT v_suspended AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.run');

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
          AND import.acting_profile_id::text = v_request.context ->> 'actorId'
          AND (import.status <> 'waiting_to_start'
               OR (p_needs_lease IS FALSE AND v_request.status <> 'dead_letter'))) IS TRUE THEN 'held'
    ELSE 'replaced'
  END;

  IF outcome <> 'held' THEN
    RETURN;
  END IF;

  -- Keep the first waiting dispatch alive. The next attempt checks the same
  -- assignment, file, plan age and heavy-job slot before it can start.
  IF v_suspended AND p_needs_lease IS FALSE AND (
       import.status = 'waiting_to_start' OR
       (import.finished_at IS NOT NULL AND
        tenant_guard.import_still_files_duplicates(p_tenant_id, import.id))) THEN
    outcome := 'paused';
    RETURN;
  END IF;

  IF import.finished_at IS NOT NULL AND v_proved IS NOT TRUE AND NOT v_suspended THEN
    PERFORM tenant_guard.ask_import_to_stop(import, 'authority_lost');
  END IF;

  -- After an early end only the open filing may proceed. No row write has a token then.
  IF import.finished_at IS NOT NULL AND (
       v_proved IS NOT TRUE OR import.filing_given_up OR
       (import.importing_stopped IS NOT NULL AND (
          v_request.lease_expires_at IS NULL OR v_request.status = 'dead_letter'
          OR NOT tenant_guard.import_still_files_duplicates(p_tenant_id, import.id)))) THEN
    outcome := 'ended';
    RETURN;
  END IF;

  IF v_proved IS NOT TRUE THEN
    outcome := 'authority_lost';

    -- Keep the existing no-write result for every leased caller. The reason
    -- stored for staff distinguishes a suspension from a revoked assignment.
    PERFORM tenant_guard.ask_import_to_stop(import,
      CASE WHEN v_suspended THEN 'organization_suspended' ELSE outcome END);

    SELECT i.*
      INTO import
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = v_request.subject_id::uuid;

    -- The stop itself may leave a possible duplicate on a row already saved.
    -- Keep this dispatch open to file it when the ministry returns.
    IF v_suspended AND p_needs_lease IS FALSE AND import.finished_at IS NOT NULL
       AND tenant_guard.import_still_files_duplicates(p_tenant_id, import.id) THEN
      outcome := 'paused';
    END IF;
  END IF;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_job(p_tenant_id uuid, p_dispatch_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome = 'paused' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'paused', 'tenant_id', p_tenant_id);
  END IF;

  IF v_held.outcome NOT IN ('held', 'authority_lost', 'ended') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_held.outcome = 'held' OR v_import.status = 'stopping' THEN 'found'
                    WHEN v_held.outcome = 'authority_lost' AND v_import.importing_stopped = 'organization_suspended'
                    THEN 'organization_suspended'
                    ELSE v_held.outcome END,
    'is_stopping', v_import.status = 'stopping',
    'tenant_id', v_import.tenant_id,
    'import_id', v_import.id,
    'kind', v_import.kind,
    'plan_revision', v_import.plan_revision,
    'acting_profile_id', v_import.acting_profile_id,
    'acting_needs', v_import.acting_needs,
    'profile_id', v_import.profile_id,
    'profile_version', v_import.profile_version,
    'waiting', CASE WHEN v_import.status = 'waiting_to_start' THEN (
      SELECT pg_catalog.jsonb_build_object(
               'upload', tenant_guard.describe_import_upload(v_import.tenant_id, v_import.file_id) || (
                 SELECT pg_catalog.jsonb_build_object('file_sha256', u.file_sha256, 'column_ends', u.column_ends)
                   FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = v_import.tenant_id AND u.environment = v_import.environment
                    AND u.import_id = v_import.id AND u.id = v_import.file_id),
               'mapping_version', v_import.mapping_version, 'content', p.content,
               'is_out_of_date',
               (v_import.plan_started_at >= pg_catalog.clock_timestamp() - interval '24 hours') IS NOT TRUE)
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.plan_revision) END);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.start_waiting_import(p_tenant_id uuid, p_dispatch_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_on boolean;
  v_outcome text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome = 'paused' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'paused', 'tenant_id', p_tenant_id);
  END IF;

  -- Another delivery started this import and died, and the right ended since: the import is
  -- stopping, and this delivery settles the stop. A refusal here would close its request.
  IF v_held.outcome <> 'held'
     AND NOT (v_held.outcome = 'authority_lost' AND (v_held.import).status = 'stopping') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_outcome := 'started';

  IF v_import.status = 'waiting_to_start' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtextextended('imports_active:' || p_tenant_id::text, 0));

    SELECT s.is_on
      INTO v_on
      FROM public.imports_migration_switch_changes AS s
     WHERE s.tenant_id = v_import.tenant_id
       AND s.environment = v_import.environment
       AND s.target = v_import.kind
     ORDER BY s.revision DESC
     LIMIT 1;

    IF v_on IS NOT TRUE THEN
      v_outcome := 'not_switched_on';
    ELSIF (v_import.plan_started_at >= pg_catalog.clock_timestamp() - interval '24 hours') IS NOT TRUE THEN
      v_outcome := 'check_out_of_date';
      PERFORM tenant_guard.ask_import_to_stop(v_import, v_outcome);
    ELSIF EXISTS (SELECT FROM tenant_guard.running_heavy_job(p_tenant_id))
       OR tenant_guard.import_still_files_duplicates(p_tenant_id) THEN
      v_outcome := 'other_import_running';
    ELSE
      UPDATE public.imports_migration_imports AS i
         SET status = 'importing',
             started_at = pg_catalog.clock_timestamp(),
             updated_at = pg_catalog.clock_timestamp()
       WHERE i.tenant_id = v_import.tenant_id
         AND i.environment = v_import.environment
         AND i.id = v_import.id;
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', v_outcome, 'tenant_id', p_tenant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.stop_import_job(p_tenant_id uuid, p_dispatch_request_id uuid, p_code text, p_only_waiting boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_status text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_code IS NULL THEN
    RAISE EXCEPTION 'imports: a stop has a reason' USING ERRCODE = '22023';
  END IF;

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome = 'paused' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  END IF;

  IF v_held.outcome NOT IN ('held', 'authority_lost', 'ended') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  -- Another delivery may have started the import while this one checked it.
  IF p_only_waiting IS NOT FALSE AND v_held.outcome = 'held' AND v_import.status <> 'waiting_to_start' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  END IF;

  PERFORM tenant_guard.ask_import_to_stop(v_import, p_code);

  SELECT i.status
    INTO v_status
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_status = 'stopping' THEN 'stopping'
                    WHEN tenant_guard.import_still_files_duplicates(p_tenant_id, v_import.id) THEN 'filing'
                    ELSE 'stopped' END, 'tenant_id', p_tenant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.admin_workflow_run_summaries(p_tenant_id uuid)
 RETURNS TABLE(dispatch_request_id uuid, product_area text, workflow_name text, subject_type text, subject_id text, state text, attempts integer, last_error_code text, created_at timestamp with time zone, dispatched_at timestamp with time zone)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');

  RETURN QUERY
    SELECT r.dispatch_request_id, r.product_area, r.workflow_name, r.subject_type, r.subject_id,
           CASE WHEN ended.status = 'done' THEN 'completed'
                ELSE coalesce(ended.status, r.state) END,
           r.attempts,
           CASE WHEN ended.status IS NOT NULL THEN ended.code ELSE r.last_error_code END,
           r.created_at, r.dispatched_at
      FROM private.workflow_dispatch_summaries() AS r
      LEFT JOIN LATERAL (
        SELECT i.status,
               CASE WHEN i.importing_stopped IN ('cancelled_by_person', 'stopped_by_person', 'authority_lost',
                       'organization_suspended',
                       'not_switched_on', 'switch_unknown', 'check_out_of_date', 'changed_elsewhere',
                       'file_not_safe', 'file_infected', 'upload_out_of_date', 'file_too_large',
                       'file_type_not_readable', 'repeated_failure', 'write_not_confirmed')
                    THEN i.importing_stopped
                    WHEN i.status = 'needs_attention' AND i.importing_stopped IS NULL THEN (
                      SELECT o.reason_code
                        FROM public.imports_migration_row_outcomes AS o
                       WHERE o.tenant_id = i.tenant_id AND o.environment = i.environment AND o.import_id = i.id
                         AND o.reason_code IN ('value_not_accepted', 'changed_since_check', 'email_taken',
                           'restriction_not_saved', 'owner_refused', 'restriction_partly_saved', 'row_unfinished',
                           'nothing_written', 'fields_not_editable')
                       ORDER BY o.row_number
                       LIMIT 1)
               END AS code
          FROM public.imports_migration_imports AS i
         WHERE r.subject_type = 'import' AND r.workflow_name = 'workflows/chunk.requested'
           AND i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
           AND i.id = CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid') THEN r.subject_id::uuid END
           AND i.status IN ('done', 'needs_attention', 'stopped', 'failed')
      ) AS ended ON true
     ORDER BY r.created_at DESC;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
