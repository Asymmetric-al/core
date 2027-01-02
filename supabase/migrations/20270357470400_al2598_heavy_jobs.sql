-- AL-2598 (P30-R04). One queue for the heavy jobs of a ministry. An import that adds or changes people,
-- an Import reversal, a review of held rows and the first importer never write at the same time. What
-- waits starts in the order in which it was confirmed. The turn of an Import reversal is a row in
-- imports_migration_job_turns. An import has no such row: it waits in its own status.
--
-- An import of a kind that is switched off keeps its place, but the ones behind it go first. An Import
-- reversal never asks for the kind of the import that it takes back.
--
-- Lock order: request, lease, organization, assignment, import, operation, attempt, switches. The lock
-- of the queue comes last. Under it nobody takes another import, locks another request or sends.
--
-- Nothing opens a turn yet. Until then only imports, held rows and the first importer use the queue. Three
-- things are new for them: the first importer no longer starts in front of an import that waits, a start that
-- has to wait also asks for the one at the head, and what waits says how many jobs are in front of it.
--
-- Recovery. A second run stops at CREATE FUNCTION tenant_guard.hold_heavy_queue (42723) and changes
-- nothing. This check is true after commit:
-- SELECT to_regprocedure('tenant_guard.hold_heavy_queue(uuid)') IS NOT NULL;
-- Down: rollback_20270357470400_al2598_heavy_jobs.sql, only before the first Import reversal is confirmed.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The lock of the queue. Whoever starts, ends or orders a heavy job holds it until the transaction ends.
CREATE FUNCTION tenant_guard.hold_heavy_queue(p_tenant_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || p_tenant_id::text, 0));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.hold_heavy_queue(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_heavy_queue(uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.running_heavy_job(p_tenant_id uuid)
 RETURNS TABLE(import_id uuid, kind text, started_at timestamp with time zone, started_by_name text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT i.id, i.kind, i.started_at,
         tenant_guard.import_person_name(i.tenant_id, i.confirmed_by)
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.status IN ('importing', 'stopping')
  UNION ALL
  SELECT t.job_id, t.kind, t.started_at,
         tenant_guard.import_person_name(t.tenant_id, t.confirmed_user)
    FROM public.imports_migration_job_turns AS t
   WHERE t.tenant_id = p_tenant_id
     AND t.environment = private.imports_environment()
     AND t.started_at IS NOT NULL
     AND t.released_at IS NULL
  UNION ALL
  (SELECT NULL, NULL, NULL, NULL
     FROM private.import_batches AS b
    WHERE b.tenant_id = p_tenant_id
      AND (b.state IN ('committing', 'reversing')
           OR (b.state = 'paused' AND b.phase IN ('apply', 'reverse')))
    LIMIT 1)
  UNION ALL
  SELECT NULL, NULL, NULL, NULL
   WHERE tenant_guard.import_with_open_review(p_tenant_id) IS NOT NULL;
$function$;
COMMENT ON FUNCTION tenant_guard.running_heavy_job(uuid) IS
  'What is running for one ministry now: its import that runs or is stopping (AL-2571, AL-2576), its Import reversal that runs, under the ID of the attempt (AL-2598), and the first importer or an open review as a row without an ID. For tenant_guard only.';

-- Everything that waits. The caller puts it in order: queued_at, job_type COLLATE "C", job_id.
CREATE FUNCTION tenant_guard.waiting_jobs(p_tenant_id uuid)
 RETURNS TABLE(job_type text, job_id uuid, queued_at timestamp with time zone, revision integer, chunk integer, profile_id uuid, may_start boolean)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT 'import', i.id, i.confirmed_at, i.plan_revision, 1, i.acting_profile_id,
         coalesce((
           SELECT s.is_on
             FROM public.imports_migration_switch_changes AS s
            WHERE s.tenant_id = i.tenant_id
              AND s.environment = i.environment
              AND s.target = i.kind
            ORDER BY s.revision DESC
            LIMIT 1), false)
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.status = 'waiting_to_start'
  UNION ALL
  SELECT t.kind, t.job_id, t.queued_at, t.generation, t.first_chunk, t.actor_profile, true
    FROM public.imports_migration_job_turns AS t
   WHERE t.tenant_id = p_tenant_id
     AND t.environment = private.imports_environment()
     AND t.started_at IS NULL
     AND t.released_at IS NULL;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.waiting_jobs(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.waiting_jobs(uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.first_waiting_job(p_tenant_id uuid)
 RETURNS TABLE(job_type text, job_id uuid, queued_at timestamp with time zone, revision integer, chunk integer, profile_id uuid)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM tenant_guard.hold_heavy_queue(p_tenant_id);

  RETURN QUERY
  SELECT w.job_type, w.job_id, w.queued_at, w.revision, w.chunk, w.profile_id
    FROM tenant_guard.waiting_jobs(p_tenant_id) AS w
   WHERE w.may_start
   ORDER BY w.queued_at, w.job_type COLLATE "C", w.job_id
   LIMIT 1;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.first_waiting_job(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.first_waiting_job(uuid) TO tenant_guard;

-- What keeps this job from starting now, or null. A job never waits for itself, so a second delivery of
-- one that runs gets null as well. A job that is new here waits for everything that waits already.
CREATE FUNCTION tenant_guard.heavy_blocker(p_tenant_id uuid, p_type text, p_id uuid)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_running record;
  v_type text;
BEGIN
  PERFORM tenant_guard.hold_heavy_queue(p_tenant_id);

  SELECT j.import_id, j.kind
    INTO v_running
    FROM tenant_guard.running_heavy_job(p_tenant_id) AS j
   ORDER BY j.import_id NULLS LAST
   LIMIT 1;

  IF v_running.import_id IS NOT NULL THEN
    v_type := CASE v_running.kind WHEN 'import_reversal' THEN 'import_reversal' ELSE 'import' END;
    RETURN CASE WHEN (v_type, v_running.import_id) IS DISTINCT FROM (p_type, p_id) THEN v_type END;
  END IF;

  RETURN CASE
    WHEN tenant_guard.import_with_open_review(p_tenant_id) IS NOT NULL THEN 'review'
    WHEN p_type <> 'first_importer' AND EXISTS (
      SELECT FROM tenant_guard.running_heavy_job(p_tenant_id)) THEN 'first_importer'
    -- An import may go on while it files its own possible duplicates. Its first batch files the rest.
    WHEN EXISTS (
      SELECT FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = p_tenant_id AND r.workflow_name = 'workflows/chunk.requested'
         AND r.subject_type = 'import' AND (p_type <> 'import' OR r.subject_id <> p_id::text)
         AND r.status <> 'dead_letter' AND r.lease_expires_at IS NOT NULL
         AND CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                  THEN tenant_guard.import_still_files_duplicates(p_tenant_id, r.subject_id::uuid)
                  ELSE false END) THEN 'duplicate_filing'
    WHEN EXISTS (
      SELECT FROM tenant_guard.first_waiting_job(p_tenant_id) AS w
       WHERE (w.job_type, w.job_id) IS DISTINCT FROM (p_type, p_id)) THEN 'older_job' END;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.heavy_blocker(uuid, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.heavy_blocker(uuid, text, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.guard_first_importer_start()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  -- The trigger fires only when the first importer takes the place, never while it holds it.
  IF tenant_guard.heavy_blocker(NEW.tenant_id, 'first_importer', NEW.id) IS NOT NULL THEN
    RAISE EXCEPTION 'people_import_running' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.request_next_import(p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_head record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_key text;
  v_request_id uuid;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || p_tenant_id::text, 0));

  -- The first importer and a review don't stop this: the start waits for them and the request stays open.
  IF EXISTS (SELECT FROM tenant_guard.running_heavy_job(p_tenant_id) AS j WHERE j.import_id IS NOT NULL) THEN
    RETURN NULL;
  END IF;

  -- With nothing but imports of a kind that is switched off, the oldest one keeps a request that asks
  -- again, so that the queue moves on when the kind is switched on.
  SELECT w.job_type, w.job_id
    INTO v_head
    FROM tenant_guard.waiting_jobs(p_tenant_id) AS w
   ORDER BY w.may_start DESC, w.queued_at, w.job_type COLLATE "C", w.job_id
   LIMIT 1;

  -- The turn of an Import reversal was stored together with its request.
  IF NOT FOUND OR v_head.job_type <> 'import' THEN
    RETURN NULL;
  END IF;

  SELECT i.*
    INTO STRICT v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_head.job_id;

  IF tenant_guard.import_has_open_request(v_import) THEN
    RETURN NULL;
  END IF;

  v_key := 'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/1';

  IF EXISTS (
    SELECT FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.idempotency_key = v_key
  ) THEN
    v_key := v_key || '/' || pg_catalog.gen_random_uuid()::text;
  END IF;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    p_tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text, v_key,
    pg_catalog.jsonb_build_object(
      'planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_import.acting_profile_id)
  )
  RETURNING id INTO v_request_id;

  RETURN v_request_id;
END;
$function$;

-- An attempt that runs waits for its turn. The caller holds the attempt and stores the request.
CREATE FUNCTION tenant_guard.open_job_turn(p_reversal public.imports_migration_import_reversals)
 RETURNS public.imports_migration_job_turns
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_turn public.imports_migration_job_turns%ROWTYPE;
BEGIN
  PERFORM tenant_guard.hold_heavy_queue(p_reversal.tenant_id);

  INSERT INTO public.imports_migration_job_turns (
    tenant_id, environment, import_id, job_id, turn_no, kind, generation, first_chunk, actor_profile,
    confirmed_user, queued_at, retention_class
  )
  SELECT a.tenant_id, a.environment, a.import_id, a.reversal_id,
         1 + coalesce((
           SELECT pg_catalog.max(t.turn_no) FROM public.imports_migration_job_turns AS t
            WHERE t.tenant_id = a.tenant_id AND t.environment = a.environment
              AND t.import_id = a.import_id AND t.job_id = a.reversal_id), 0),
         'import_reversal', a.generation, a.next_chunk, a.acting_profile, a.confirmed_by,
         pg_catalog.clock_timestamp(), 'run_evidence'
    FROM public.imports_migration_import_reversals AS a
   WHERE a.tenant_id = p_reversal.tenant_id AND a.environment = p_reversal.environment
     AND a.import_id = p_reversal.import_id AND a.reversal_id = p_reversal.reversal_id
     AND a.generation = p_reversal.generation AND a.state = 'running'
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_job_turns AS t
        WHERE t.tenant_id = a.tenant_id AND t.environment = a.environment AND t.import_id = a.import_id
          AND t.released_at IS NULL)
  RETURNING * INTO v_turn;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: only an attempt that runs without a turn can wait for one' USING ERRCODE = '55000';
  END IF;

  RETURN v_turn;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.open_job_turn(public.imports_migration_import_reversals)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.open_job_turn(public.imports_migration_import_reversals) TO tenant_guard;

-- Starts this turn when it is the first in the queue and nothing runs. A second delivery finds the turn
-- started and changes nothing.
CREATE FUNCTION tenant_guard.start_job_turn(p_turn public.imports_migration_job_turns)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_turn public.imports_migration_job_turns%ROWTYPE;
BEGIN
  PERFORM tenant_guard.hold_heavy_queue(p_turn.tenant_id);

  SELECT t.* INTO v_turn
    FROM public.imports_migration_job_turns AS t
    JOIN public.imports_migration_import_reversals AS a
      ON a.tenant_id = t.tenant_id AND a.environment = t.environment AND a.import_id = t.import_id
     AND a.reversal_id = t.job_id AND a.generation = t.generation AND a.state = 'running'
   WHERE t.tenant_id = p_turn.tenant_id AND t.environment = p_turn.environment AND t.import_id = p_turn.import_id
     AND t.job_id = p_turn.job_id AND t.turn_no = p_turn.turn_no AND t.released_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: this turn is not open' USING ERRCODE = '55000';
  END IF;

  IF v_turn.started_at IS NOT NULL THEN
    RETURN 'started';
  END IF;

  IF tenant_guard.heavy_blocker(v_turn.tenant_id, v_turn.kind, v_turn.job_id) IS NOT NULL THEN
    RETURN 'waiting';
  END IF;

  UPDATE public.imports_migration_job_turns AS t
     SET started_at = pg_catalog.clock_timestamp()
   WHERE t.tenant_id = v_turn.tenant_id AND t.environment = v_turn.environment AND t.import_id = v_turn.import_id
     AND t.job_id = v_turn.job_id AND t.turn_no = v_turn.turn_no;
  RETURN 'started';
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.start_job_turn(public.imports_migration_job_turns)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_job_turn(public.imports_migration_job_turns) TO tenant_guard;

-- Gives a turn back once, also one that never started, and asks for the next job. The answer is the new
-- request of an import, if there is one. The caller sends it after commit.
CREATE FUNCTION tenant_guard.release_job_turn(p_turn public.imports_migration_job_turns, p_code text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  PERFORM tenant_guard.hold_heavy_queue(p_turn.tenant_id);

  UPDATE public.imports_migration_job_turns AS t
     SET released_at = pg_catalog.clock_timestamp(), release_code = p_code
   WHERE t.tenant_id = p_turn.tenant_id AND t.environment = p_turn.environment AND t.import_id = p_turn.import_id
     AND t.job_id = p_turn.job_id AND t.turn_no = p_turn.turn_no AND t.released_at IS NULL;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: this turn is not open' USING ERRCODE = '55000';
  END IF;

  RETURN tenant_guard.request_next_import(p_turn.tenant_id);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.release_job_turn(public.imports_migration_job_turns, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.release_job_turn(public.imports_migration_job_turns, text) TO tenant_guard;

-- What an import waits for, as whoever may see the import may read it: what kind of job is in front and,
-- of one that runs, who started it and when. No ID, no title and no place in the queue. A server of the
-- release before this one knows only "job" with its three values, so what is new stands in "in_front".
CREATE FUNCTION tenant_guard.import_waits_for(p_import public.imports_migration_imports)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
           'job', CASE WHEN f.in_front IN ('import', 'first_importer') THEN f.in_front ELSE 'older_import' END,
           'in_front', f.in_front, 'kind', f.kind, 'started_at', f.started_at, 'started_by', f.started_by)
    FROM (
      (SELECT 1 AS place,
              CASE WHEN j.kind = 'import_reversal' THEN 'import_reversal'
                   WHEN j.import_id IS NOT NULL THEN 'import'
                   WHEN tenant_guard.import_with_open_review(p_import.tenant_id) IS NOT NULL THEN 'review'
                   ELSE 'first_importer' END AS in_front,
              NULLIF(j.kind, 'import_reversal') AS kind, j.started_at, j.started_by_name AS started_by
         FROM tenant_guard.running_heavy_job(p_import.tenant_id) AS j
        ORDER BY j.import_id NULLS LAST
        LIMIT 1)
      UNION ALL
      (SELECT 2, CASE w.job_type WHEN 'import_reversal' THEN 'import_reversal' ELSE 'older_job' END,
              NULL, NULL, NULL
         FROM tenant_guard.waiting_jobs(p_import.tenant_id) AS w
        WHERE w.may_start
          AND (w.queued_at, w.job_type COLLATE "C", w.job_id)
              < (p_import.confirmed_at, 'import' COLLATE "C", p_import.id)
        ORDER BY w.queued_at, w.job_type COLLATE "C", w.job_id
        LIMIT 1)
      UNION ALL
      SELECT 3, 'older_job', NULL, NULL, NULL
       WHERE tenant_guard.import_still_files_duplicates(p_import.tenant_id)
    ) AS f
   ORDER BY f.place
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.import_waits_for(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_waits_for(public.imports_migration_imports) TO tenant_guard;

-- Requests of heavy jobs that nobody sends any more. For each job and each generation the newest request
-- counts, and only when that one is dead. The page moves on with every scan, so that no ministry hides
-- another one. An Import reversal stays here for good, because the ledger cannot tell whether its end
-- was stored. Asking again changes nothing then.
CREATE OR REPLACE FUNCTION public.list_given_up_import_starts(p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  WITH given_up AS (
    SELECT DISTINCT ON (r.tenant_id, r.subject_type, r.subject_id, r.context ->> 'planRevision') r.tenant_id, r.id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.status = 'dead_letter'
       AND r.workflow_name = 'workflows/chunk.requested'
       AND r.product_area = 'imports-migration'
       AND r.subject_type IN ('import', 'import_reversal', 'import_review')
       AND (r.subject_type = 'import_reversal'
            OR coalesce(r.dead_letter_at, r.created_at) >= pg_catalog.now() - interval '30 days')
       AND NOT EXISTS (
         SELECT FROM public.workflow_dispatch_requests AS n
          WHERE n.tenant_id = r.tenant_id
            AND n.subject_type = r.subject_type
            AND n.subject_id = r.subject_id
            AND n.context ->> 'planRevision' IS NOT DISTINCT FROM r.context ->> 'planRevision'
            AND n.created_at > r.created_at)
     ORDER BY r.tenant_id, r.subject_type, r.subject_id, r.context ->> 'planRevision', r.created_at DESC, r.id
  ), page AS (
    SELECT GREATEST(LEAST(p_limit, 100), 0) AS size
  ), placed AS (
    SELECT g.tenant_id, g.id,
           pg_catalog.row_number() OVER (ORDER BY g.id) - 1 AS place,
           pg_catalog.count(*) OVER () AS total
      FROM given_up AS g
  ), turned AS (
    SELECT d.tenant_id, d.id, page.size,
           (d.place + d.total
             - (pg_catalog.floor(extract(epoch FROM pg_catalog.now()) / 1800)::bigint * page.size) % d.total
           ) % d.total AS place
      FROM placed AS d CROSS JOIN page
  )
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('tenant_id', t.tenant_id, 'request_id', t.id) ORDER BY t.place), '[]'::jsonb)
    FROM turned AS t
   WHERE t.place < t.size;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_data_import(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_expected_revision integer, p_may_wait boolean, p_left_out_fields jsonb, p_omitted_rows jsonb DEFAULT '[]'::jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
  v_waits boolean;
  v_left_out text[];
  v_writable jsonb;
  v_omitted integer;
  v_now timestamptz;
  v_replay boolean;
  v_withheld jsonb;
  v_needs jsonb;
  v_missing text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.run');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.run');

  -- The API reads these keys. Without Prepare they have no value.
  v_withheld := '{"file_id": null, "file_name": null, "file_type": null, "file_bytes": null,
    "mapping_version": null, "checking_profile_id": null, "acting_profile_id": null}';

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

  v_key := 'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/1';

  SELECT s.import_id = v_import.id AND s.step = 'import_confirmed'
    INTO v_replay
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND AND NOT v_replay THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_import.confirmed_at IS NOT NULL THEN
    IF v_import.plan_revision IS DISTINCT FROM p_plan_revision
       OR (v_replay IS NOT TRUE AND NOT EXISTS (
         SELECT FROM public.imports_migration_import_steps AS s
          WHERE s.tenant_id = v_ctx.tenant_id
            AND s.environment = v_environment
            AND s.import_id = v_import.id
            AND s.step = 'import_confirmed'
            AND s.revision - 1 = p_expected_revision
            AND CASE WHEN pg_catalog.jsonb_typeof(p_left_out_fields) = 'array' THEN (
              SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(p_left_out_fields)
                 AND coalesce(pg_catalog.bool_and(p_left_out_fields ? f.field_key), true)
                FROM public.imports_migration_left_out_fields AS f
               WHERE f.tenant_id = s.tenant_id
                 AND f.environment = s.environment
                 AND f.import_id = s.import_id
                 AND f.reason_code = 'confirmer_cannot_edit')
              ELSE false END
            AND CASE WHEN pg_catalog.jsonb_typeof(p_omitted_rows) = 'array' THEN (
              SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(p_omitted_rows)
                 AND coalesce(pg_catalog.bool_and(p_omitted_rows @> pg_catalog.to_jsonb(r.row_number)), true)
                FROM public.imports_migration_staged_rows AS r
               WHERE r.tenant_id = s.tenant_id
                 AND r.environment = s.environment
                 AND r.import_id = s.import_id
                 AND r.plan_revision = p_plan_revision
                 AND r.omitted_at_confirmation)
              ELSE false END
       )) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = v_key
       AND r.subject_type = 'import'
       AND r.subject_id = v_import.id::text
       AND r.status = 'pending'
       AND (v_import.status <> 'waiting_to_start' OR NOT EXISTS (
         SELECT FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
          WHERE j.import_id IS NULL));

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
        -- The API sends the new request in this person's name.
        || CASE WHEN v_request_id IS NULL THEN '{}'::jsonb
                ELSE pg_catalog.jsonb_build_object('acting_profile_id', v_import.acting_profile_id) END,
      'request_id', v_request_id);
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || v_ctx.tenant_id::text, 0));
  v_now := pg_catalog.clock_timestamp();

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
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision
     OR v_import.revision IS DISTINCT FROM p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  -- The rows were checked with another row of names or separator than the one that is picked now.
  IF tenant_guard.import_reading_changed(v_import) THEN
    RETURN '{"outcome": "check_out_of_date", "reading_changed": true}'::jsonb;
  END IF;

  IF (v_import.plan_started_at >= v_now - interval '24 hours') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'check_out_of_date');
  END IF;

  IF v_import.needs_fixing_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
  END IF;

  IF v_import.needs_decision_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_decision');
  END IF;

  IF v_import.new_count + coalesce(v_import.update_count, 0) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_to_add');
  END IF;

  v_waits := tenant_guard.heavy_blocker(v_ctx.tenant_id, 'import', v_import.id) IS NOT NULL;

  IF v_waits AND p_may_wait IS NOT TRUE THEN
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
  v_needs := tenant_guard.import_plan_needs(v_content);

  SELECT n.item ->> 'key'
    INTO v_missing
    FROM pg_catalog.jsonb_array_elements(v_needs) WITH ORDINALITY AS n (item, place)
   WHERE (n.item ->> 'key' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE
   ORDER BY n.place
   LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE v_missing WHEN 'imports.clear_values' THEN 'clear_not_held' ELSE 'replace_not_held' END);
  END IF;

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the fields to leave out are not a list' USING ERRCODE = '22023';
  END IF;

  v_left_out := ARRAY(SELECT DISTINCT f.field_key
                        FROM pg_catalog.jsonb_array_elements_text(p_left_out_fields) AS f (field_key));

  IF pg_catalog.cardinality(v_left_out) <> pg_catalog.jsonb_array_length(p_left_out_fields)
     OR (v_left_out <@ ARRAY(
           SELECT c.item ->> 'field'
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}') AS c (item)
            WHERE c.item ->> 'field' IS NOT NULL
           UNION ALL
           SELECT k.field
             FROM pg_catalog.jsonb_array_elements_text(v_content #> '{use,clear}') AS k (field))) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a field to leave out is not in the plan' USING ERRCODE = '22023';
  END IF;

  -- Every Clear has its own confirmation, for the number of values that is stored for this plan.
  IF v_content #> '{use,clear}' IS NOT NULL AND EXISTS (
       SELECT FROM pg_catalog.jsonb_each(tenant_guard.count_import_people(v_import) -> 'clears') AS c (field, people)
        WHERE c.people <> '0'::jsonb AND NOT (c.field = ANY (v_left_out))
          AND (tenant_guard.import_clears_confirmed(v_import) -> c.field @> pg_catalog.jsonb_build_object(
                 'values', c.people, 'matches_changed', false)) IS NOT TRUE) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'clear_not_confirmed');
  END IF;

  IF pg_catalog.cardinality(v_left_out) > 0
     OR (v_import.source_namespace_id IS NOT NULL AND v_import.update_count > 0) THEN
    v_writable := tenant_guard.count_writable_import_people(v_import, v_left_out);
    IF v_writable ? 'source_conflict' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
    END IF;
    IF v_writable @> '{"new": 0, "updates": 0}'::jsonb THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_editable');
    END IF;
  END IF;

  IF pg_catalog.jsonb_typeof(p_omitted_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the rows to omit are not a list' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_array_length(p_omitted_rows) > 0 THEN
    IF pg_catalog.jsonb_array_length(p_omitted_rows) >= v_import.new_count + coalesce(v_import.update_count, 0)
       OR EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(p_omitted_rows) AS f (line)
          WHERE CASE WHEN pg_catalog.jsonb_typeof(f.line) = 'number'
                     THEN f.line::text !~ '^[1-9][0-9]{0,9}$' OR f.line::numeric > 2147483647
                     ELSE true END) THEN
      RAISE EXCEPTION 'imports: invalid omitted rows' USING ERRCODE = '22023';
    END IF;

    UPDATE public.imports_migration_staged_rows AS s
       SET omitted_at_confirmation = true
      FROM pg_catalog.jsonb_array_elements_text(p_omitted_rows) AS f (line)
     WHERE s.tenant_id = v_import.tenant_id
       AND s.environment = v_import.environment
       AND s.import_id = v_import.id
       AND s.plan_revision = v_import.plan_revision
       AND s.row_number = f.line::integer
       AND (s.planned = 'fill_in' OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb)
            OR (s.planned = 'new' AND (s.decision = 'add_as_new' OR s.address_role IS NOT NULL OR s.related_row IS NOT NULL)));

    GET DIAGNOSTICS v_omitted = ROW_COUNT;
    IF v_omitted <> pg_catalog.jsonb_array_length(p_omitted_rows) THEN
      RAISE EXCEPTION 'imports: invalid omitted rows' USING ERRCODE = '22023';
    END IF;
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = CASE WHEN v_waits THEN 'waiting_to_start' ELSE 'importing' END,
         started_at = CASE WHEN v_waits THEN NULL ELSE v_now END,
         confirmed_by = v_ctx.actor_id,
         confirmed_at = v_now,
         acting_profile_id = v_person_id,
         acting_assignment_id = v_ctx.assignment_id,
         acting_needs = v_needs,
         file_sha256 = v_content ->> 'sourceDigest',
         plan_sha256 = v_plan.content_sha256,
         schema_version = v_plan.schema_version,
         profile_id = v_plan.profile_id,
         profile_version = v_plan.profile_version,
         mapped_fields = (
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object('column', c.item -> 'column', 'field',
                      -- An active Clear writes the field without reading the source cell.
                      -- Ignored match identifiers without a Clear are only used for finding people.
                      CASE WHEN k.item IS NOT NULL THEN k.item -> 'field'
                           WHEN v_content -> 'columnModes' @> pg_catalog.jsonb_build_array(
                             pg_catalog.jsonb_build_object('column', c.item -> 'column', 'mode', 'ignore'))
                           THEN NULL ELSE c.item -> 'field' END)
                    ORDER BY c.place)
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}')
                    WITH ORDINALITY AS c (item, place)
             LEFT JOIN pg_catalog.jsonb_array_elements(i.column_clears) AS k (item)
               ON k.item -> 'column' = c.item -> 'column'
              AND v_content #> '{use,clear}' ? (k.item ->> 'field')),
         retention_class = 'run_evidence',
         revision = i.revision + 1,
         updated_at = v_now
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

  INSERT INTO public.imports_migration_left_out_fields (
    tenant_id, environment, import_id, field_key, reason_code, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, f.field_key, 'confirmer_cannot_edit', 'run_evidence'
    FROM pg_catalog.unnest(v_left_out) AS f (field_key);

  -- An import that waits gets its request when its turn comes. Nothing may be running
  -- while an older job waits, so this asks for that one again.
  IF v_waits THEN
    v_request_id := tenant_guard.request_next_import(v_import.tenant_id);
    -- Confirm can send only its own request. An older waiter has a different subject.
    -- While the first importer runs, leave the first send to the recovery scan.
    IF v_request_id IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_import.tenant_id AND r.id = v_request_id
         AND r.subject_type = 'import'
         AND r.subject_id = v_import.id::text
         AND NOT EXISTS (
           SELECT FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
            WHERE j.import_id IS NULL)
    ) THEN
      v_request_id := NULL;
    END IF;
  ELSE
    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    )
    VALUES (
      v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text, v_key,
      pg_catalog.jsonb_build_object(
        'planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_person_id)
    )
    RETURNING id INTO v_request_id;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
      -- The API sends the new request in this person's name.
      || CASE WHEN v_request_id IS NULL THEN '{}'::jsonb
              ELSE pg_catalog.jsonb_build_object('acting_profile_id', v_import.acting_profile_id) END,
    'request_id', v_request_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.resume_data_import(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_left_out_fields jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_on boolean;
  v_profile uuid;
  v_size integer;
  v_first integer;
  v_count integer;
  v_chunk integer;
  v_shift integer;
  v_request uuid;
  v_context jsonb;
  v_withheld jsonb;
  v_missing text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.run');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.run');

  v_withheld := '{"file_id": null, "file_name": null, "file_type": null, "file_bytes": null,
    "mapping_version": null, "checking_profile_id": null, "acting_profile_id": null}';

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT i.* INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT s.* INTO v_step
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.environment = v_import.environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    IF (v_step.import_id, v_step.step, v_step.actor_id, v_step.revision)
       IS DISTINCT FROM (p_import_id, 'import_resumed'::text, v_ctx.actor_id, p_expected_revision + 1) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'request', NULL,
      'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  IF v_import.status = 'importing' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_running');
  END IF;

  IF v_import.status <> 'needs_attention' OR v_import.importing_stopped IS NULL
     OR v_import.finished_at IS NULL OR v_import.plan_revision IS NULL
     OR v_import.new_count + coalesce(v_import.update_count, 0) <=
       v_import.written_count + v_import.not_written_count + v_import.filled_in_count
       + v_import.not_filled_in_count + v_import.kept_outcome_count THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_ended');
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  -- Whoever continues an import acts for it from then on.
  SELECT n.item ->> 'key'
    INTO v_missing
    FROM pg_catalog.jsonb_array_elements(v_import.acting_needs) WITH ORDINALITY AS n (item, place)
   WHERE (n.item ->> 'key' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE
   ORDER BY n.place
   LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE v_missing WHEN 'imports.clear_values' THEN 'clear_not_held' ELSE 'replace_not_held' END);
  END IF;

  -- A confirmed reversal must close this path when reversal is introduced.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || v_ctx.tenant_id::text, 0));

  SELECT s.is_on INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.environment = v_import.environment
     AND s.target = v_import.kind
   ORDER BY s.revision DESC LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  IF tenant_guard.heavy_blocker(v_ctx.tenant_id, 'import', v_import.id) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  -- The retention worker holds this same import lock while deleting any part.
  SELECT pg_catalog.count(*) INTO v_count
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
     AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision;

  SELECT s.position INTO v_first
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
     AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
     AND (s.planned IN ('new', 'fill_in')
          OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
     AND s.row_number NOT IN (
       SELECT o.row_number FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
          AND o.import_id = v_import.id)
   ORDER BY s.position LIMIT 1;

  IF v_count <> v_import.row_count OR v_first IS NULL OR NOT EXISTS (
    SELECT FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
       AND p.import_id = v_import.id AND p.revision = v_import.plan_revision) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'rows_no_longer_kept');
  END IF;

  v_profile := private.caller_profile_id();

  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: expected the fields left out at confirmation' USING ERRCODE = '22023';
  END IF;

  IF NOT (
    SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(p_left_out_fields)
       AND coalesce(pg_catalog.bool_and(p_left_out_fields ? l.field_key), true)
      FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id AND l.environment = v_import.environment
       AND l.import_id = v_import.id AND l.reason_code = 'confirmer_cannot_edit'
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  -- A previous delivery may still finish and ask for its successor. Skip that
  -- number too, keeping the old leases and every row identity intact.
  SELECT coalesce(pg_catalog.max((r.context ->> 'chunk')::integer), 0) + 2 INTO v_chunk
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = v_import.tenant_id AND r.subject_type = 'import'
     AND r.subject_id = v_import.id::text AND r.context ->> 'planRevision' = v_import.plan_revision::text;

  v_size := tenant_guard.import_chunk_size(v_import);
  v_shift := v_chunk - (1 + coalesce((v_first - 1) / v_size, 0));
  v_context := pg_catalog.jsonb_build_object(
    'planRevision', v_import.plan_revision, 'chunk', v_chunk, 'actorId', v_profile);

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class, last_row
  ) VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision + 1, p_operation_id,
    'import_resumed', v_ctx.actor_id, 'run_evidence',
    coalesce((SELECT o.row_number
                FROM public.imports_migration_row_outcomes AS o
               WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
                 AND o.import_id = v_import.id
               ORDER BY o.row_number DESC
               LIMIT 1), 0)
  );

  UPDATE public.imports_migration_imports AS i
     SET status = 'importing', finished_at = NULL, importing_stopped = NULL,
         resumed_by = v_ctx.actor_id, acting_profile_id = v_profile, acting_assignment_id = v_ctx.assignment_id,
         resume_first_chunk = v_chunk, resume_chunk_shift = v_shift,
         no_result_count = 0, partly_saved_count = 0,
         look_up_requested = false, part_saved = false, filing_given_up = false, filing_stopped = NULL,
         revision = i.revision + 1, updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id AND i.environment = v_import.environment AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  ) VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text,
    'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/'
      || v_chunk::text || '/' || p_operation_id::text, v_context
  ) RETURNING id INTO v_request;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id),
    'request', pg_catalog.jsonb_build_object('id', v_request, 'import_id', v_import.id, 'context', v_context));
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
    ELSIF tenant_guard.heavy_blocker(p_tenant_id, 'import', v_import.id) IS NOT NULL THEN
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

    -- The first job that may start always has a request, whoever is asked here.
    IF v_outcome IN ('not_switched_on', 'other_import_running') THEN
      PERFORM tenant_guard.request_next_import(p_tenant_id);
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', v_outcome, 'tenant_id', p_tenant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import(p_tenant_id uuid, p_import_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_rights text[];
  v_import public.imports_migration_imports%ROWTYPE;
  v_runs_check boolean;
  v_needs jsonb;
  v_people jsonb;
  v_ready boolean;
  v_replaces boolean;
  v_clears boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.require_import_reader(v_ctx);

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_rights := authz.assignment_capabilities(v_ctx.assignment_id);
  -- Confirm compares the checked file and columns. Only a finished check needs that.
  v_runs_check := 'imports.run' = ANY(v_rights)
    AND v_import.plan_revision IS NOT NULL AND v_import.confirmed_at IS NULL;

  IF v_rights && ARRAY['imports.prepare', 'imports.run'] THEN
    v_needs := CASE WHEN v_import.confirmed_at IS NOT NULL THEN v_import.acting_needs ELSE (
      SELECT tenant_guard.import_plan_needs(p.content::jsonb)
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.plan_revision) END;
  END IF;

  v_ready := v_import.confirmed_at IS NULL AND v_import.plan_revision IS NOT NULL
    AND v_import.needs_fixing_count + coalesce(v_import.needs_decision_count, 0) = 0;
  -- The numbers of replaced and cleared values also show while rows still wait for a decision.
  v_replaces := (v_import.confirmed_at IS NULL
                 AND v_needs @> '[{"key": "imports.replace_values"}]'::jsonb) IS TRUE;
  v_clears := (v_import.confirmed_at IS NULL
               AND v_needs @> '[{"key": "imports.clear_values"}]'::jsonb) IS TRUE;

  IF v_ready OR v_replaces OR v_clears THEN
    v_people := tenant_guard.count_import_people(v_import);
  END IF;

  -- The numbers of the last check go to the same people, for as long as those of this one.
  IF NOT v_replaces THEN
    v_import.replaced_counts := v_import.replaced_counts - 'replaces';
  END IF;

  IF NOT v_clears THEN
    v_import.replaced_counts := v_import.replaced_counts - 'clears';
  END IF;

  RETURN tenant_guard.import_results(v_import) || tenant_guard.import_last_rename(v_import)
    || pg_catalog.jsonb_build_object(
      -- A draft that has to be kept shows no discard date.
      'discard_at', CASE WHEN v_import.discarded_at IS NULL
                          AND NOT tenant_guard.artifact_is_held(v_import.tenant_id, 'imports', v_import.id)
                         THEN tenant_guard.draft_discard_due(v_import) END,
      'discarded_at', v_import.discarded_at,
      'expired', v_import.discarded_at IS NOT NULL AND EXISTS (
        SELECT FROM public.imports_migration_import_steps AS ending
         WHERE ending.tenant_id = v_import.tenant_id AND ending.environment = v_import.environment
           AND ending.import_id = v_import.id AND ending.revision = v_import.revision AND ending.step = 'draft_expired'))
    || CASE WHEN 'imports.run' = ANY(v_rights)
                 AND v_import.status = 'needs_attention' AND v_import.importing_stopped IS NOT NULL
                 AND v_import.new_count + coalesce(v_import.update_count, 0) >
                     v_import.written_count + v_import.not_written_count + v_import.filled_in_count
                     + v_import.not_filled_in_count + v_import.kept_outcome_count
       THEN pg_catalog.jsonb_build_object('resume_fields', (
         SELECT coalesce(pg_catalog.jsonb_agg(keys.field ORDER BY keys.first_place), '[]'::jsonb)
           FROM (
             SELECT c.item ->> 'field' AS field, pg_catalog.min(c.place) AS first_place
               FROM pg_catalog.jsonb_array_elements(v_import.mapped_fields) WITH ORDINALITY AS c(item, place)
              WHERE c.item ->> 'field' IS NOT NULL
              GROUP BY c.item ->> 'field') AS keys),
         -- The fields whose values this import replaces, with the kind that Review saw.
         'resume_replaces', (
         SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                  'key', used.item -> 'key', 'kind', used.item -> 'kind') ORDER BY used.place), '[]'::jsonb)
           FROM public.imports_migration_plan_revisions AS p
          CROSS JOIN LATERAL (SELECT p.content::jsonb -> 'use' AS use) AS c
          CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.use -> 'fields')
                       WITH ORDINALITY AS used (item, place)
          WHERE p.tenant_id = v_import.tenant_id
            AND p.environment = v_import.environment
            AND p.import_id = v_import.id
            AND p.revision = v_import.plan_revision
            AND c.use -> 'replace' ? (used.item ->> 'key')))
       ELSE '{}'::jsonb END
    || CASE WHEN v_rights && ARRAY['imports.prepare', 'imports.run'] THEN pg_catalog.jsonb_build_object(
         'needs', v_needs, 'replaces', CASE WHEN v_replaces THEN v_people -> 'replaces' END,
         'clears', CASE WHEN v_clears THEN v_people -> 'clears' END,
         -- The change since which each of these numbers stands for the same people. A Clear that waits
         -- on the page for another choice is only sent while this is still what the person saw.
         'clears_since', CASE WHEN v_clears THEN (
           SELECT pg_catalog.jsonb_object_agg(t.key, t.value -> 'revision')
             FROM pg_catalog.jsonb_each(v_people -> 'clear_targets') AS t) END,
         'clears_confirmed', CASE WHEN v_clears THEN tenant_guard.import_clears_confirmed(v_import) END)
       ELSE '{}'::jsonb END
    || pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'people_saved', tenant_guard.import_people_saved(v_import),
    'rows_kept', v_import.finished_at IS NOT NULL AND EXISTS (
      SELECT FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision),
    'started_by_name', tenant_guard.import_person_name(v_import.tenant_id, v_import.created_by),
    'shown_status', tenant_guard.shown_import_status(v_import),
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
      || CASE WHEN v_runs_check THEN pg_catalog.jsonb_build_object(
           'file_id', v_import.file_id, 'file_type', v_import.file_type,
           'mapping_version', v_import.mapping_version)
         ELSE '{}'::jsonb END,
    'time_zone', private.imports_ministry_time_zone(v_import.tenant_id),
    'history', CASE WHEN v_rights && ARRAY['imports.prepare', 'imports.run']
                    THEN tenant_guard.import_history(v_import, v_ctx.actor_id) ELSE '[]'::jsonb END,
    'stopped_for', CASE WHEN v_import.importing_stopped = 'authority_lost'
                        THEN tenant_guard.import_person_name(v_import.tenant_id, coalesce(v_import.resumed_by, v_import.confirmed_by)) END,
    'people', CASE WHEN v_ready THEN v_people - 'replaces' - 'clears' - 'clear_targets' END,
    'waits_for', CASE WHEN v_import.status = 'waiting_to_start' THEN tenant_guard.import_waits_for(v_import) END,
    'reading_changed', v_rights && ARRAY['imports.prepare', 'imports.run']
                       AND tenant_guard.import_reading_changed(v_import),
    'check_opened', EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'mapping', (
      SELECT pg_catalog.jsonb_build_object(
               'confirmed', m.confirmed,
               'columns', (SELECT coalesce(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object('field', c.value -> 'field')
                 || CASE WHEN m.confirmed AND c.value ->> 'field' IS NOT NULL THEN coalesce((
                      SELECT pg_catalog.jsonb_build_object('mode', k.item -> 'mode')
                        FROM pg_catalog.jsonb_array_elements(v_import.column_modes) AS k (item)
                       WHERE k.item -> 'column' = c.value -> 'column'
                         AND k.item -> 'field' = c.value -> 'field'), '{}'::jsonb)
                      || CASE WHEN EXISTS (
                           SELECT FROM pg_catalog.jsonb_array_elements(v_import.column_clears) AS k (item)
                            WHERE k.item -> 'column' = c.value -> 'column'
                              AND k.item -> 'field' = c.value -> 'field')
                         THEN '{"clears": true}'::jsonb ELSE '{}'::jsonb END
                      ELSE '{}'::jsonb END
                 || CASE WHEN m.confirmed AND c.value ->> 'field' IS NOT NULL
                              AND c.value #>> '{rules,override,at}' IS NOT NULL
                      THEN pg_catalog.jsonb_build_object('override', pg_catalog.jsonb_build_object(
                        'column', c.value -> 'column',
                        'at', c.value #> '{rules,override,at}',
                        'yours', (c.value #>> '{rules,override,by}') IS NOT DISTINCT FROM private.caller_profile_id()::text))
                      ELSE '{}'::jsonb END
                 ORDER BY c.ordinality), '[]'::jsonb)
                 FROM pg_catalog.jsonb_array_elements(m.columns) WITH ORDINALITY AS c))
        FROM public.imports_migration_mapping_versions AS m
       WHERE ('imports.prepare' = ANY(v_rights) OR v_runs_check)
         AND m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version),
    'left_out_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'field_key', l.field_key, 'reason_code', l.reason_code, 'first_row', l.first_row,
                 -- The next resume ended the run that had lost this field.
                 'last_row', CASE WHEN l.reason_code = 'right_ended' THEN (
                   SELECT s.last_row
                     FROM public.imports_migration_import_steps AS s
                    WHERE s.tenant_id = l.tenant_id
                      AND s.environment = l.environment
                      AND s.import_id = l.import_id
                      AND s.step = 'import_resumed'
                      AND s.revision > l.run_revision
                    ORDER BY s.revision
                    LIMIT 1) END)
               ORDER BY l.recorded_at, l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE ('imports.prepare' = ANY(v_rights)
              -- Whoever confirmed agreed to leave these fields out.
              OR ('imports.run' = ANY(v_rights) AND v_import.confirmed_by = v_ctx.actor_id
                  AND l.reason_code = 'confirmer_cannot_edit'))
         AND l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_imports(p_tenant_id uuid, p_needs_attention boolean, p_kind text, p_status text, p_started_by uuid, p_from date, p_to date, p_page integer, p_page_size integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_zone text;
  v_answer jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.view');

  IF (p_needs_attention IS NOT NULL AND p_page >= 1 AND p_page_size BETWEEN 1 AND 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: this page of the list cannot be read'
      USING ERRCODE = '22023';
  END IF;

  v_zone := private.imports_ministry_time_zone(v_ctx.tenant_id);

  WITH listed AS MATERIALIZED (
    SELECT i.id, i.kind, i.name, i.created_by, i.created_at, i.row_count,
           tenant_guard.shown_import_status(i) AS status
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.environment = private.imports_environment()
       AND i.kind IN ('people_import', 'gift_file', 'switch_run')
  ), starters AS MATERIALIZED (
    SELECT s.created_by AS id, r.is_protected,
           CASE WHEN r.is_protected THEN NULL
                ELSE NULLIF(private.profile_display_name(s.created_by), s.created_by::text) END AS name
      FROM (SELECT DISTINCT l.created_by FROM listed AS l) AS s
     CROSS JOIN LATERAL (
       SELECT EXISTS (
                SELECT FROM public.account_links AS a
                  JOIN public.parties AS p ON p.tenant_id = a.tenant_id AND p.id = a.party_id
                 WHERE a.tenant_id = v_ctx.tenant_id
                   AND a.user_id = ANY (private.person_logins(s.created_by))
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) AS is_protected
     ) AS r
  ), matched AS MATERIALIZED (
    SELECT l.*
      FROM listed AS l
     WHERE (NOT p_needs_attention OR l.status IN ('needs_attention', 'stopped', 'failed'))
       AND (p_kind IS NULL OR l.kind = p_kind)
       AND (p_status IS NULL OR l.status = p_status)
       AND (p_started_by IS NULL
            OR l.created_by = p_started_by
            OR NOT EXISTS (
                 SELECT FROM starters AS s WHERE s.id = p_started_by AND NOT s.is_protected))
       AND (p_from IS NULL OR (l.created_at AT TIME ZONE v_zone)::date >= p_from)
       AND (p_to IS NULL OR (l.created_at AT TIME ZONE v_zone)::date <= p_to)
  ), counted AS (
    SELECT pg_catalog.count(*)::integer AS total FROM matched
  ), asked AS (
    SELECT c.total,
           LEAST(p_page, GREATEST(1, pg_catalog.ceil(c.total::numeric / p_page_size)::integer)) AS page
      FROM counted AS c
  ), shown AS (
    SELECT m.*
      FROM matched AS m
     ORDER BY m.created_at DESC, m.id DESC
    OFFSET (SELECT (a.page - 1)::bigint * p_page_size FROM asked AS a)
     LIMIT p_page_size
  )
  SELECT pg_catalog.jsonb_build_object(
           'outcome', 'found',
           'tenant_id', v_ctx.tenant_id,
           'time_zone', v_zone,
           'any', EXISTS (SELECT FROM listed),
           'total', a.total,
           'page', a.page,
           'kinds', (
             SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT l.kind), '[]'::jsonb) FROM listed AS l),
           'statuses', (
             SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT l.status), '[]'::jsonb) FROM listed AS l),
           'people', (
             SELECT coalesce(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object('id', s.id, 'name', s.name)
                      ORDER BY pg_catalog.lower(s.name) NULLS LAST, s.id), '[]'::jsonb)
               FROM starters AS s
              WHERE NOT s.is_protected),
           'imports', (
             SELECT coalesce(pg_catalog.jsonb_agg(
                      pg_catalog.jsonb_build_object(
                        'id', p.id,
                        'kind', p.kind,
                        'name', p.name,
                        'status', p.status,
                        'started_by_name', s.name,
                        'created_at', p.created_at,
                        'row_count', p.row_count,
                        'waits_for', CASE WHEN i.status = 'waiting_to_start' THEN tenant_guard.import_waits_for(i) END
                      ) || tenant_guard.import_results(i)
                          || tenant_guard.import_last_rename(i)
    || pg_catalog.jsonb_build_object(
      'discard_at', CASE WHEN i.discarded_at IS NULL
                          AND NOT tenant_guard.artifact_is_held(i.tenant_id, 'imports', i.id)
                         THEN tenant_guard.draft_discard_due(i) END,
      'discarded_at', i.discarded_at,
      'expired', i.discarded_at IS NOT NULL AND EXISTS (
        SELECT FROM public.imports_migration_import_steps AS ending
         WHERE ending.tenant_id = i.tenant_id AND ending.environment = i.environment
           AND ending.import_id = i.id AND ending.revision = i.revision AND ending.step = 'draft_expired'))
                      ORDER BY p.created_at DESC, p.id DESC), '[]'::jsonb)
               FROM shown AS p
               JOIN starters AS s ON s.id = p.created_by
               JOIN public.imports_migration_imports AS i
                 ON i.tenant_id = v_ctx.tenant_id
                AND i.environment = private.imports_environment()
                AND i.id = p.id))
    INTO STRICT v_answer
    FROM asked AS a;

  RETURN v_answer;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.bring_in_held_import_row(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_items jsonb, p_probe boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_asked integer[];
  v_rows integer[];
  v_refused integer[];
  v_held public.imports_migration_held_rows%ROWTYPE;
  v_receipt public.imports_migration_held_review_requests%ROWTYPE;
  v_open public.imports_migration_held_review_requests%ROWTYPE;
  v_existing uuid;
  v_item jsonb;
  v_row integer;
  v_replay boolean;
  v_expired boolean;
  v_stale boolean;
  v_pointers jsonb;
  v_profile uuid;
  v_request uuid;
  v_now timestamptz;
  v_count integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage reviews held rows' USING ERRCODE = '42501';
  END IF;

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

  IF (SELECT s.is_on
        FROM public.imports_migration_switch_changes AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.environment = v_environment
         AND s.target = v_import.kind
       ORDER BY s.revision DESC
       LIMIT 1) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  IF v_import.kind <> 'people_import' OR v_import.confirmed_at IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_rows := '{}';
  v_refused := '{}';
  v_expired := false;
  v_stale := false;
  v_pointers := '{}'::jsonb;

  IF (p_operation_id <> '00000000-0000-0000-0000-000000000000'
      AND p_probe IS NOT NULL AND pg_catalog.jsonb_typeof(p_items) = 'array'
      AND pg_catalog.jsonb_array_length(p_items) BETWEEN 1 AND 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a review needs one to one hundred rows' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
     WHERE (pg_catalog.jsonb_typeof(a.item -> 'row_number') = 'number'
        AND a.item ->> 'row_number' ~ '^[1-9][0-9]{0,9}$'
        AND (a.item ->> 'row_number')::numeric <= 2147483647
        AND a.item ->> 'record_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: each row names its match' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT a.row_number ORDER BY a.row_number) INTO v_asked
    FROM pg_catalog.jsonb_to_recordset(p_items) AS a(row_number integer);

  IF pg_catalog.cardinality(v_asked) <> pg_catalog.jsonb_array_length(p_items) THEN
    RAISE EXCEPTION 'imports: each row is named once' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.concat_ws(':', 'imports_held_review', v_import.tenant_id, v_import.environment, p_operation_id), 0));

  SELECT q.* INTO v_receipt
    FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment AND q.operation_id = p_operation_id;
  v_replay := FOUND;

  IF v_replay THEN
    IF (v_receipt.import_id, v_receipt.plan_revision, v_receipt.actor_id)
       IS DISTINCT FROM (p_import_id, p_plan_revision, p_actor_user_id)
       OR v_asked <> ARRAY(SELECT n FROM pg_catalog.unnest(v_receipt.rows || v_receipt.refused) AS a(n) ORDER BY n) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;
  ELSIF EXISTS (
    SELECT FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment AND r.operation_id = p_operation_id) THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT item FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
                 ORDER BY (item ->> 'row_number')::integer LOOP
    v_row := (v_item ->> 'row_number')::integer;
    SELECT h.* INTO v_held
      FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
       AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
       AND h.row_number = v_row AND h.record_id = (v_item ->> 'record_id')::uuid
       FOR UPDATE OF h;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'held_row_not_found');
    END IF;
    CONTINUE WHEN v_replay;

    IF v_held.state = 'reviewed' OR (v_held.state = 'held' AND v_held.review_request_id IS NOT NULL
                                      AND v_held.review_code IS NULL) THEN
      SELECT q.* INTO v_open
        FROM public.imports_migration_held_review_requests AS q
       WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
         AND q.import_id = v_import.id AND q.plan_revision = v_import.plan_revision
         AND q.request_id = v_held.review_request_id AND q.actor_id = v_ctx.actor_id
         AND v_held.review_code IS NULL;

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'already_reviewed');
      END IF;
      IF v_existing IS NOT NULL AND v_existing <> v_open.request_id THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
      END IF;
      v_existing := v_open.request_id;
    ELSE
      v_expired := v_expired OR v_held.state = 'expired';
      v_stale := v_stale OR (v_item ->> 'prior_request_id') IS DISTINCT FROM v_held.review_request_id::text;
      v_pointers := v_pointers || pg_catalog.jsonb_build_object(v_row::text, v_held.review_request_id);
    END IF;
  END LOOP;

  IF v_existing IS NOT NULL THEN
    IF v_pointers <> '{}'::jsonb THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
    v_receipt := v_open;
  END IF;

  IF v_replay OR v_existing IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'tenant_id', v_import.tenant_id,
      'import', pg_catalog.to_jsonb(v_import) || pg_catalog.jsonb_build_object('revision', v_receipt.import_revision),
      'refused', v_receipt.refused, 'request_id', NULL, 'review_id', NULL);
  END IF;

  IF v_expired OR tenant_guard.import_review_ended(v_import, pg_catalog.clock_timestamp()) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_time_over');
  END IF;
  IF tenant_guard.import_review_ends_at(v_import) IS NULL OR (NOT p_probe AND v_stale) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;
  IF p_probe THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ready', 'tenant_id', v_import.tenant_id, 'pointers', v_pointers);
  END IF;

  FOR v_item IN SELECT item FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
                 ORDER BY (item ->> 'row_number')::integer LOOP
    v_row := (v_item ->> 'row_number')::integer;
    IF (pg_catalog.jsonb_typeof(v_item -> 'changes') = 'array'
          AND pg_catalog.jsonb_typeof(v_item -> 'household_rows') = 'number'
          AND v_item ->> 'household_rows' ~ '^(0|[1-9][0-9]{0,8})$'
          AND v_item - ARRAY['row_number', 'record_id', 'prior_request_id', 'changes', 'email_match',
                             'household_rows', 'may_replace'] = '{}'::jsonb) IS NOT TRUE
       OR EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(v_item -> 'changes') AS c(item)
          WHERE (pg_catalog.jsonb_typeof(c.item -> 'field') = 'string' AND c.item ->> 'field' <> ''
             AND CASE c.item -> 'kept'
               WHEN 'true'::jsonb THEN c.item - ARRAY['field','kept','alreadyRestricted'] = '{}'::jsonb
                 AND (NOT c.item ? 'alreadyRestricted' OR c.item -> 'alreadyRestricted' = 'true'::jsonb)
               WHEN 'false'::jsonb THEN c.item - ARRAY['field','kept','replaces','result'] = '{}'::jsonb
                 AND pg_catalog.jsonb_typeof(c.item -> 'result') = 'string'
                 AND (NOT c.item ? 'replaces' OR c.item -> 'replaces' = 'true'::jsonb)
               ELSE false END) IS NOT TRUE)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_staged_rows AS s
          WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
            AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
            AND s.row_number = v_row AND s.planned = 'held')
       OR EXISTS (
         SELECT FROM public.imports_migration_row_outcomes AS o
          WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
            AND o.import_id = v_import.id AND o.row_number = v_row) THEN
      RAISE EXCEPTION 'imports: not a held row plan' USING ERRCODE = '22023';
    END IF;

    IF v_item -> 'changes' @> '[{"kept":false,"replaces":true}]'::jsonb
       AND (v_item -> 'may_replace' = 'true'::jsonb AND
            'imports.replace_values' = ANY(authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
      v_refused := pg_catalog.array_append(v_refused, v_row);
    ELSE
      v_rows := pg_catalog.array_append(v_rows, v_row);
    END IF;
  END LOOP;

  IF pg_catalog.cardinality(v_rows) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replace_not_held');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('imports_active:' || v_import.tenant_id::text, 0));
  v_now := pg_catalog.clock_timestamp();
  IF tenant_guard.import_review_ended(v_import, v_now) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_time_over');
  END IF;
  IF tenant_guard.heavy_blocker(v_import.tenant_id, 'import_review', p_operation_id) IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  v_profile := private.eve_actor_profile_id(v_ctx.actor_id);
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'imports: no current profile' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.imports_migration_held_review_requests (
    tenant_id, environment, import_id, plan_revision, import_revision, actor_id, assignment_id, profile_id,
    operation_id, request_id, rows, refused, asked_at, retention_class
  ) VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, v_import.revision,
    v_ctx.actor_id, v_ctx.assignment_id, v_profile, p_operation_id, pg_catalog.gen_random_uuid(),
    v_rows, v_refused, v_now, 'run_evidence'
  ) RETURNING * INTO STRICT v_receipt;

  UPDATE public.imports_migration_held_rows AS h
     SET review_request_id = v_receipt.request_id, review_handed_out = false, review_code = NULL,
         review_changes = a.changes, review_email_match = a.email_match, review_household_rows = a.household_rows
    FROM pg_catalog.jsonb_to_recordset(p_items) AS a(row_number integer, changes jsonb, email_match jsonb, household_rows integer)
   WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
     AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
     AND h.row_number = a.row_number AND h.row_number = ANY(v_rows) AND h.state = 'held'
     AND (h.review_request_id IS NULL OR h.review_code IS NOT NULL);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> pg_catalog.cardinality(v_rows) THEN
    RAISE EXCEPTION 'imports: the held rows changed' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  ) VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_review', v_receipt.request_id::text,
    'workflow-chunk/import_review/' || v_receipt.request_id::text || '/' || v_import.plan_revision::text || '/1',
    pg_catalog.jsonb_build_object('planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_profile)
  ) RETURNING id INTO v_request;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'tenant_id', v_import.tenant_id, 'import', pg_catalog.to_jsonb(v_import),
    'refused', v_refused, 'request_id', v_request, 'review_id', v_receipt.request_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.give_up_reversal(p_tenant_id uuid, p_dispatch_request_id uuid, p_held_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_unchanged jsonb;
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_work record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_attempt public.imports_migration_import_reversals%ROWTYPE;
  v_runs boolean;
  v_turn public.imports_migration_job_turns%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_unchanged := pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  SELECT r.* INTO v_request FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id AND r.tenant_id = p_tenant_id
     AND r.product_area = 'imports-migration' AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import_reversal'
     FOR NO KEY UPDATE OF r;
  IF NOT FOUND OR v_request.status = 'processing' THEN
    RETURN v_unchanged;
  END IF;

  v_work := tenant_guard.hold_reversal(p_tenant_id, p_dispatch_request_id, NULL, false, true);
  v_lease := v_work.lease;
  v_attempt := v_work.attempt;
  -- An attempt that runs is settled by the request of its next chunk and of nobody else.
  v_runs := v_work.outcome = 'found' AND v_attempt.state = 'running'
    AND v_request.context = pg_catalog.jsonb_build_object(
      'planRevision', v_attempt.generation, 'chunk', v_attempt.next_chunk, 'actorId', v_attempt.acting_profile);
  IF v_work.outcome <> 'found' OR (v_work.refusal IN ('gone', 'replayed') AND v_runs IS NOT TRUE)
     OR v_lease.status = 'completed'
     OR (v_lease.dispatch_request_id IS NOT NULL AND v_lease.dispatch_request_id <> p_dispatch_request_id)
     OR (p_held_token IS NOT NULL AND p_held_token IS DISTINCT FROM v_lease.fencing_token)
     OR (p_held_token IS NULL AND v_lease.dispatch_request_id IS NOT NULL
         AND (v_request.status <> 'dead_letter' OR v_lease.lease_expires_at > pg_catalog.clock_timestamp())) THEN
    RETURN v_unchanged;
  END IF;

  IF v_request.status IN ('pending', 'failed') THEN
    PERFORM tenant_guard.record_workflow_dispatch_outcome(
      p_tenant_id, p_dispatch_request_id, true, v_request.event_ids, NULL, NULL, NULL);
  END IF;
  PERFORM tenant_guard.claim_workflow_chunk(
    p_tenant_id, p_dispatch_request_id, NULL, p_held_token => p_held_token, p_stop => true);

  IF v_runs THEN
    SELECT t.* INTO v_turn
      FROM public.imports_migration_job_turns AS t
     WHERE t.tenant_id = v_attempt.tenant_id AND t.environment = v_attempt.environment
       AND t.import_id = v_attempt.import_id AND t.job_id = v_attempt.reversal_id AND t.released_at IS NULL;
    IF NOT FOUND THEN
      v_turn := tenant_guard.open_job_turn(v_attempt);
    END IF;

    UPDATE public.imports_migration_import_reversals AS a
       SET version = a.version + 1, state = 'failed', failed_at = pg_catalog.clock_timestamp(),
           cause = 'repeated_failure'
     WHERE a.tenant_id = v_attempt.tenant_id AND a.environment = v_attempt.environment
       AND a.import_id = v_attempt.import_id AND a.reversal_id = v_attempt.reversal_id
    RETURNING a.* INTO STRICT v_attempt;
    PERFORM tenant_guard.store_reversal_step(
      v_attempt, 'failed', 'failed', v_attempt.acting_user, 'repeated_failure');
    PERFORM tenant_guard.release_job_turn(v_turn, 'failed');
  -- The arm for an attempt that is stopping belongs here, together with the command that stops one.
  ELSE
    PERFORM tenant_guard.seal_reversal(v_attempt, 'repeated_failure');
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'given_up', 'tenant_id', p_tenant_id,
    'failure', pg_catalog.jsonb_build_object(
      'import_id', v_attempt.import_id, 'reversal_id', v_attempt.reversal_id, 'code', 'repeated_failure'));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.request_waiting_import(p_tenant_id uuid, p_dispatch_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_request_id uuid;
  v_end record;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT r.* INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.workflow_name = 'workflows/chunk.requested'
     AND (r.subject_type = 'import'
          OR (r.subject_type IN ('import_review', 'import_reversal')
              AND r.product_area = 'imports-migration' AND r.status = 'dead_letter'))
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- One call settles one job. Only the import arm without a dead filing takes the import that runs.
  IF v_request.subject_type = 'import_review' THEN
    v_answer := tenant_guard.give_up_held_review(p_tenant_id, p_dispatch_request_id, NULL);
    v_request_id := (v_answer ->> 'next_id')::uuid;
    v_answer := v_answer - 'next_id' - 'outcome';
  ELSIF v_request.subject_type = 'import_reversal' THEN
    v_answer := tenant_guard.give_up_reversal(p_tenant_id, p_dispatch_request_id, NULL);
    v_request_id := tenant_guard.request_next_import(p_tenant_id);
    -- The turn that was given back has asked already. That request is new, so this call sends it.
    IF v_request_id IS NULL AND v_answer ->> 'outcome' = 'given_up' THEN
      SELECT r.id INTO v_request_id
        FROM tenant_guard.first_waiting_job(p_tenant_id) AS w
        JOIN public.workflow_dispatch_requests AS r
          ON r.tenant_id = p_tenant_id AND r.subject_type = w.job_type AND r.subject_id = w.job_id::text
         AND r.workflow_name = 'workflows/chunk.requested' AND r.status = 'pending'
       ORDER BY r.created_at DESC, r.id
       LIMIT 1;
    END IF;
    v_answer := v_answer - 'outcome';
  -- A delivery that died before reporting an abandoned filing is picked up by the scan.
  ELSIF v_request.status = 'dead_letter' AND EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.id::text = v_request.subject_id AND i.environment = private.imports_environment()
       AND i.finished_at IS NOT NULL AND NOT i.filing_given_up AND i.written_count > 0
       AND NOT EXISTS (
         SELECT FROM public.workflow_dispatch_requests AS next
          WHERE next.tenant_id = p_tenant_id AND next.subject_id = v_request.subject_id
            AND next.subject_type = v_request.subject_type AND next.created_at > v_request.created_at)) THEN
    v_answer := tenant_guard.give_up_import(p_tenant_id, p_dispatch_request_id, NULL) - 'outcome';
    v_request_id := tenant_guard.request_next_import(p_tenant_id);
  ELSE
    -- The request may be one of an import that is over. The import that runs is the one to help.
    SELECT i.*
      INTO v_import
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.status IN ('importing', 'stopping')
       FOR UPDATE OF i;

    v_end := tenant_guard.give_up_running_import(v_import);
    v_request_id := coalesce(v_end.request_id, tenant_guard.request_next_import(p_tenant_id));
    v_answer := pg_catalog.jsonb_build_object('tenant_id', p_tenant_id);
    IF v_end.failure IS NOT NULL THEN
      v_answer := v_answer || pg_catalog.jsonb_build_object('failure', v_end.failure);
    END IF;
  END IF;

  IF v_request_id IS NULL THEN
    RETURN v_answer || pg_catalog.jsonb_build_object('outcome', 'nothing_to_request');
  END IF;

  RETURN (
    SELECT v_answer || pg_catalog.jsonb_build_object('outcome', 'requested', 'request', pg_catalog.to_jsonb(r))
      FROM public.workflow_dispatch_requests AS r
     WHERE r.id = v_request_id
       AND r.tenant_id = p_tenant_id);
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
