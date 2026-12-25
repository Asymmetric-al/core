-- Rollback of 20270357381000_al2555_legal_hold.sql.
-- It refuses while a hold, a step of a storage hold or the answer held is recorded: without the tables a
-- sweep would delete what somebody asked to keep. Roll back the application first, so that nothing calls
-- the commands and the worker entries of the hold.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE
  public.imports_migration_legal_holds,
  public.imports_migration_legal_hold_releases,
  public.imports_migration_storage_holds,
  public.imports_migration_sweep_findings
  IN ACCESS EXCLUSIVE MODE;
DO $empty$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_legal_holds)
     OR EXISTS (SELECT FROM public.imports_migration_storage_holds)
     OR EXISTS (SELECT FROM public.imports_migration_sweep_findings AS f
                 WHERE f.answer = 'held') THEN
    RAISE EXCEPTION 'Legal holds are recorded. Keep the tables and repair forward.';
  END IF;
END;
$empty$;

DROP FUNCTION public.place_import_legal_hold(uuid, uuid, text, uuid, text, date);
DROP FUNCTION public.release_import_legal_hold(uuid, uuid, uuid, text);
DROP FUNCTION public.list_import_legal_holds(uuid);
DROP FUNCTION public.plan_import_storage_holds(uuid, bigint, integer, integer);
DROP FUNCTION public.record_import_storage_hold(uuid, bigint, uuid, text);

CREATE OR REPLACE FUNCTION tenant_guard.sweep_answers(
  p_tenant_id uuid,
  p_source text,
  p_after uuid,
  p_limit integer,
  p_only uuid
)
RETURNS TABLE (artifact_id uuid, artifact_class public.imports_migration_retention_class, answer text, due_at timestamptz, is_new boolean, seen_class public.imports_migration_retention_class)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_state jsonb := private.imports_sweep_state();
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  RETURN QUERY
  SELECT a.artifact_id,
         CASE WHEN n.answer = 'no_longer_due' THEN l.artifact_class ELSE a.artifact_class END,
         n.answer,
         a.due_at,
         n.answer IS NOT NULL AND (
           l.answer IS NULL
           OR n.answer <> l.answer
           OR (n.answer <> 'no_longer_due'
               AND (a.artifact_class, a.due_at, private.imports_deletion_rule_version())
                   IS DISTINCT FROM (l.artifact_class, l.due_at, l.rule_version))),
         a.artifact_class
    FROM tenant_guard.list_sweep_artifacts(p_tenant_id, p_source, p_after, p_limit, p_only) AS a
    LEFT JOIN LATERAL (
      SELECT CASE f.answer WHEN 'partly_deleted' THEN 'to_delete' ELSE f.answer END AS answer,
             f.artifact_class, f.due_at, f.rule_version
        FROM public.imports_migration_sweep_findings AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.environment = private.imports_environment()
         AND f.artifact_id = a.artifact_id
       ORDER BY f.place DESC
       LIMIT 1) AS l ON true
   CROSS JOIN LATERAL (
     SELECT CASE
       WHEN (a.artifact_class IS NOT NULL AND a.due_at <= v_now) IS NOT TRUE THEN
         CASE WHEN l.answer <> 'deleted' THEN 'no_longer_due' END
       WHEN a.kept_because IS NOT NULL THEN a.kept_because
       WHEN (v_state -> 'deleting' ?& a.needed_classes) IS NOT TRUE THEN 'would_delete'
       WHEN (v_state -> 'paused') IS DISTINCT FROM 'false'::jsonb THEN 'paused'
       ELSE 'to_delete'
     END AS answer) AS n
   ORDER BY a.artifact_id;
END;
$$;

CREATE OR REPLACE FUNCTION public.claim_import_purge()
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_batch_id UUID;
  v_tenant_id UUID;
  v_claim JSONB;
  v_passed UUID[];
BEGIN
  IF (SELECT m.deletes FROM tenant_guard.import_purge_mode AS m) IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  v_passed := ARRAY[]::UUID[];

  FOR v_try IN 1..10 LOOP
    SELECT d.id
      INTO v_batch_id
      FROM tenant_guard.import_purge_due AS d
     WHERE d.id <> ALL (v_passed)
     ORDER BY d.tenant_tried_at ASC NULLS FIRST,
              d.purge_tried_at ASC NULLS FIRST,
              d.purge_at ASC,
              d.id ASC
     LIMIT 1;

    IF v_batch_id IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT b.tenant_id
      INTO v_tenant_id
      FROM tenant_guard.import_batch_anchors AS b
     WHERE b.id = v_batch_id;

    IF v_tenant_id IS NULL THEN
      RETURN NULL;
    END IF;

    BEGIN
      v_claim := tenant_guard.claim_import_purge(v_tenant_id, v_batch_id);

      IF v_claim IS NULL THEN
        RAISE EXCEPTION 'import_purge_passed' USING ERRCODE = 'P2671';
      END IF;

      RETURN v_claim;
    EXCEPTION
      WHEN SQLSTATE 'P2671' THEN
        v_passed := v_passed || v_batch_id;
    END;
  END LOOP;

  RETURN NULL;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.report_import_sweep_page(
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
  v_run public.imports_migration_sweep_runs%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_source text;
  v_last uuid;
  v_seen integer;
  v_due integer;
  v_kept integer;
  v_due_ids uuid[];
  v_classes public.imports_migration_retention_class[];
  v_delete jsonb;
  v_first boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_sweep(p_tenant_id, p_dispatch_request_id, p_fencing_token);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome, 'tenant_id', p_tenant_id);
  END IF;

  v_run := v_held.run;
  v_lease := v_held.lease;
  v_first := v_lease.chunk_key > v_run.chunk;
  v_delete := '[]'::jsonb;

  IF v_lease.chunk_key NOT BETWEEN v_run.chunk AND v_run.chunk + 1 THEN
    RAISE EXCEPTION 'imports: the page is not the next one of this run' USING ERRCODE = '22023';
  END IF;

  IF v_first THEN
    v_run.failed_count := v_run.failed_count
      + tenant_guard.count_undeleted_artifacts(p_tenant_id, v_run.due_artifact_ids);
    v_run.due_artifact_ids := '{}';
    v_run.from_place := v_run.to_place;
    v_run.from_artifact_id := v_run.to_artifact_id;
  END IF;

  SELECT s.source
    INTO v_source
    FROM tenant_guard.sweep_sources() AS s
   WHERE s.cadence = v_run.sweep_cadence
     AND s.place = v_run.from_place;

  IF FOUND THEN
    WITH answers AS MATERIALIZED (
      SELECT a.*
        FROM tenant_guard.sweep_answers(
               p_tenant_id, v_source, v_run.from_artifact_id, v_lease.chunk_size, NULL) AS a
       WHERE v_first
      UNION ALL
      SELECT a.*
        FROM pg_catalog.unnest(v_run.due_artifact_ids) AS d (artifact_id)
       CROSS JOIN LATERAL tenant_guard.sweep_answers(p_tenant_id, v_source, NULL, 1, d.artifact_id) AS a
       WHERE NOT v_first
    ), written AS (
      INSERT INTO public.imports_migration_sweep_findings (
        tenant_id, environment, artifact_id, run_id, source, artifact_class, answer, size_bytes, rule_version,
        due_at, retention_class
      )
      SELECT p_tenant_id, v_run.environment, a.artifact_id, v_run.id, v_source, a.artifact_class, a.answer,
             tenant_guard.sweep_artifact_size(p_tenant_id, v_source, a.artifact_id), private.imports_deletion_rule_version(),
             a.due_at, 'run_evidence'
        FROM answers AS a
       WHERE a.is_new
    )
    SELECT pg_catalog.count(*),
           pg_catalog.count(*) FILTER (WHERE a.answer IN ('would_delete', 'to_delete', 'paused')),
           pg_catalog.count(*) FILTER (WHERE a.answer IN ('in_use', 'waiting_for_review')),
           (pg_catalog.array_agg(a.artifact_id ORDER BY a.artifact_id DESC))[1],
           coalesce(pg_catalog.array_agg(a.artifact_id ORDER BY a.artifact_id)
             FILTER (WHERE a.answer IN ('would_delete', 'to_delete', 'paused')), '{}'),
           pg_catalog.array_agg(DISTINCT a.seen_class) FILTER (WHERE a.seen_class IS NOT NULL),
           coalesce(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object('source', v_source, 'artifact_id', a.artifact_id)
             ORDER BY a.artifact_id) FILTER (WHERE a.answer = 'to_delete'), '[]'::jsonb)
      INTO v_seen, v_due, v_kept, v_last, v_due_ids, v_classes, v_delete
      FROM answers AS a;

    IF v_first THEN
      v_run.seen_count := v_run.seen_count + v_seen;
      v_run.due_count := v_run.due_count + v_due;
      v_run.kept_count := v_run.kept_count + v_kept;
      v_run.due_artifact_ids := v_due_ids;
      v_run.seen_classes := ARRAY(
        SELECT DISTINCT c.seen_class FROM pg_catalog.unnest(v_run.seen_classes || v_classes) AS c (seen_class));

      IF v_seen = v_lease.chunk_size THEN
        v_run.to_place := v_run.from_place;
        v_run.to_artifact_id := v_last;
      ELSE
        SELECT coalesce(pg_catalog.min(s.place), 2147483647)
          INTO v_run.to_place
          FROM tenant_guard.sweep_sources() AS s
         WHERE s.cadence = v_run.sweep_cadence
           AND s.place > v_run.from_place;

        v_run.to_artifact_id := NULL;
      END IF;
    END IF;
  END IF;

  UPDATE public.imports_migration_sweep_runs AS r
     SET chunk = v_lease.chunk_key,
         from_place = v_run.from_place,
         from_artifact_id = v_run.from_artifact_id,
         to_place = v_run.to_place,
         to_artifact_id = v_run.to_artifact_id,
         due_artifact_ids = v_run.due_artifact_ids,
         seen_classes = v_run.seen_classes,
         seen_count = v_run.seen_count,
         due_count = v_run.due_count,
         kept_count = v_run.kept_count,
         failed_count = v_run.failed_count
   WHERE r.tenant_id = v_run.tenant_id
     AND r.environment = v_run.environment
     AND r.id = v_run.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'reported',
    'tenant_id', p_tenant_id,
    'seen', v_run.seen_count,
    'due', v_run.due_count,
    'kept', v_run.kept_count,
    'delete', v_delete,
    'last_page', v_run.to_place = 2147483647);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_import_sweep_artifact(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_source text,
  p_artifact_id uuid,
  p_piece integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_run public.imports_migration_sweep_runs%ROWTYPE;
  v_found record;
  v_started record;
  v_size bigint;
  v_deleted_at timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_sweep(p_tenant_id, p_dispatch_request_id, p_fencing_token);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome, 'tenant_id', p_tenant_id);
  END IF;

  v_run := v_held.run;

  IF (p_piece BETWEEN 1 AND 1000) IS NOT TRUE OR p_artifact_id IS NULL
     OR NOT EXISTS (SELECT FROM tenant_guard.sweep_sources() AS s
                     WHERE s.source = p_source AND s.cadence = v_run.sweep_cadence) THEN
    RAISE EXCEPTION 'imports: an artifact of this sweep and a piece of at most 1000 rows are required'
      USING ERRCODE = '22023';
  END IF;

  PERFORM 1
     FROM public.imports_migration_imports AS i
    WHERE i.tenant_id = p_tenant_id
      AND i.environment = v_run.environment
      AND i.id = p_artifact_id
      FOR UPDATE OF i;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(pg_catalog.hashtextextended('imports_sweep_settings', 0));

  SELECT a.*
    INTO v_found
    FROM tenant_guard.sweep_answers(p_tenant_id, p_source, NULL, 1, p_artifact_id) AS a;

  IF v_found.is_new THEN
    INSERT INTO public.imports_migration_sweep_findings (
      tenant_id, environment, artifact_id, run_id, source, artifact_class, answer, size_bytes, rule_version,
      due_at, retention_class
    )
    VALUES (
      p_tenant_id, v_run.environment, p_artifact_id, v_run.id, p_source, v_found.artifact_class, v_found.answer,
      tenant_guard.sweep_artifact_size(p_tenant_id, p_source, p_artifact_id), private.imports_deletion_rule_version(),
      v_found.due_at, 'run_evidence'
    );
  END IF;

  IF v_found.answer IS DISTINCT FROM 'to_delete' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'kept', 'tenant_id', p_tenant_id);
  END IF;

  SELECT f.answer, f.size_bytes
    INTO v_started
    FROM public.imports_migration_sweep_findings AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.environment = v_run.environment
     AND f.artifact_id = p_artifact_id
     AND f.answer IN ('partly_deleted', 'no_longer_due')
   ORDER BY f.place DESC
   LIMIT 1;

  v_size := CASE WHEN v_started.answer = 'partly_deleted' THEN v_started.size_bytes
                 ELSE tenant_guard.sweep_artifact_size(p_tenant_id, p_source, p_artifact_id) END;

  IF NOT tenant_guard.delete_sweep_piece(p_tenant_id, p_source, p_artifact_id, p_piece) THEN
    IF v_started.answer IS DISTINCT FROM 'partly_deleted' THEN
      INSERT INTO public.imports_migration_sweep_findings (
        tenant_id, environment, artifact_id, run_id, source, artifact_class, answer, size_bytes, rule_version,
        due_at, retention_class
      )
      VALUES (
        p_tenant_id, v_run.environment, p_artifact_id, v_run.id, p_source, v_found.artifact_class, 'partly_deleted',
        v_size, private.imports_deletion_rule_version(), v_found.due_at, 'run_evidence'
      );
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'more', 'tenant_id', p_tenant_id);
  END IF;

  v_deleted_at := pg_catalog.clock_timestamp();

  INSERT INTO public.imports_migration_deletion_log (
    tenant_id, environment, artifact_id, artifact_retention_class, size_bytes, rule_version, deleted_at,
    verified_at, verification_result, retention_class
  )
  VALUES (
    p_tenant_id, v_run.environment, p_artifact_id, v_found.artifact_class, v_size, private.imports_deletion_rule_version(),
    v_deleted_at, pg_catalog.clock_timestamp(), 'confirmed_absent', 'run_evidence'
  );

  INSERT INTO public.imports_migration_sweep_findings (
    tenant_id, environment, artifact_id, run_id, source, artifact_class, answer, size_bytes, rule_version,
    due_at, retention_class
  )
  VALUES (
    p_tenant_id, v_run.environment, p_artifact_id, v_run.id, p_source, v_found.artifact_class, 'deleted',
    v_size, private.imports_deletion_rule_version(), v_found.due_at, 'run_evidence'
  );

  UPDATE public.imports_migration_sweep_runs AS r
     SET deleted_count = r.deleted_count + 1
   WHERE r.tenant_id = v_run.tenant_id
     AND r.environment = v_run.environment
     AND r.id = v_run.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'deleted', 'tenant_id', p_tenant_id);
END;
$$;

GRANT EXECUTE ON FUNCTION tenant_guard.claim_import_purge(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION tenant_guard.purge_import_chunk(uuid, uuid, bigint, text) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.claim_import_purge(
  p_tenant_id UUID,
  p_batch_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch private.import_batches%ROWTYPE;
  v_now TIMESTAMPTZ;
  v_attempt BIGINT;
  v_lease_until TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_batch_id IS NULL THEN
    RETURN NULL;
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id
     FOR UPDATE SKIP LOCKED;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_batch.purged_at IS NOT NULL
     OR v_batch.held
     OR NOT (
       v_batch.state IN ('uploading', 'ready', 'rejected', 'committed', 'reversed', 'stopped')
       OR (v_batch.state = 'paused' AND v_batch.phase = 'validate')
     )
     OR v_batch.purge_at IS NULL
     OR v_batch.purge_at > v_now
     OR (v_batch.lease_until IS NOT NULL AND v_batch.lease_until > v_now)
     OR (
       v_batch.purge_problem IS NOT NULL
       AND v_batch.purge_tried_at IS NOT NULL
       AND v_batch.purge_tried_at > v_now - INTERVAL '1 hour'
     ) THEN
    RETURN NULL;
  END IF;

  v_attempt := v_batch.attempt + 1;
  v_lease_until := v_now + INTERVAL '60 seconds';

  UPDATE private.import_batches AS b
     SET state = CASE WHEN b.state IN ('uploading', 'ready', 'paused') THEN 'rejected' ELSE b.state END,
         phase = NULL,
         problem = CASE WHEN b.state IN ('uploading', 'ready', 'paused') THEN 'expired' ELSE b.problem END,
         attempt = v_attempt,
         lease_until = v_lease_until,
         next_at = v_lease_until,
         purge_tried_at = v_now
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id;

  RETURN pg_catalog.jsonb_build_object(
    'batch_id', v_batch.id,
    'phase', 'purge',
    'attempt', v_attempt,
    'byte_offset', v_batch.byte_offset,
    'object_key', v_batch.object_key,
    'cursor', v_batch.cursor
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.purge_import_chunk(
  p_tenant_id UUID,
  p_batch_id UUID,
  p_attempt BIGINT,
  p_problem TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_batch private.import_batches%ROWTYPE;
  v_now TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_batch_id IS NULL
     OR p_attempt IS NULL
     OR (p_problem IS NOT NULL AND p_problem !~ '^[a-z0-9_]{1,64}$') THEN
    RAISE EXCEPTION 'Invalid purge_import_chunk arguments' USING ERRCODE = '22023';
  END IF;

  SELECT b.*
    INTO v_batch
    FROM private.import_batches AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.id = p_batch_id
     FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'Import batch not found' USING ERRCODE = 'P0002';
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF v_batch.attempt IS DISTINCT FROM p_attempt
     OR v_batch.lease_until IS NULL
     OR v_batch.lease_until <= v_now
     OR v_batch.purged_at IS NOT NULL
     OR v_batch.held
     OR v_batch.state NOT IN ('rejected', 'committed', 'reversed', 'stopped')
     OR v_batch.purge_at IS NULL
     OR v_batch.purge_at > v_now THEN
    RAISE EXCEPTION 'Import chunk lease is stale or expired' USING ERRCODE = '40001';
  END IF;

  IF p_problem IS NOT NULL THEN
    UPDATE private.import_batches AS b
       SET purge_problem = p_problem,
           lease_until = NULL,
           next_at = NULL
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;

    RETURN pg_catalog.jsonb_build_object(
      'state', v_batch.state,
      'cursor', v_batch.cursor,
      'problem', p_problem
    );
  END IF;

  DELETE FROM private.import_rows AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.batch_id = p_batch_id
     AND r.row_no IN (
       SELECT s.row_no
         FROM private.import_rows AS s
        WHERE s.tenant_id = p_tenant_id
          AND s.batch_id = p_batch_id
        ORDER BY s.row_no ASC
        LIMIT 1000
     );

  IF EXISTS (
    SELECT 1
      FROM private.import_rows AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.batch_id = p_batch_id
  ) THEN
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           next_at = NULL,
           purge_problem = NULL
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;
  ELSE
    UPDATE private.import_batches AS b
       SET lease_until = NULL,
           next_at = NULL,
           purge_problem = NULL,
           purged_at = v_now
     WHERE b.tenant_id = p_tenant_id
       AND b.id = p_batch_id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'import.purged',
      'import_batch',
      p_batch_id::text,
      pg_catalog.jsonb_build_object(
        'state', v_batch.state,
        'problem', v_batch.problem,
        'purge_at', v_batch.purge_at,
        'purged_at', v_now
      )
    );
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'state', v_batch.state,
    'cursor', v_batch.cursor,
    'problem', v_batch.problem
  );
END;
$$;

REVOKE EXECUTE ON FUNCTION tenant_guard.claim_import_purge(uuid, uuid) FROM tenant_guard;
REVOKE EXECUTE ON FUNCTION tenant_guard.purge_import_chunk(uuid, uuid, bigint, text) FROM tenant_guard;

DROP FUNCTION tenant_guard.place_import_legal_hold(uuid, uuid, text, uuid, text, date);
DROP FUNCTION tenant_guard.release_import_legal_hold(uuid, uuid, uuid, text);
DROP FUNCTION tenant_guard.list_import_legal_holds(uuid);
DROP FUNCTION tenant_guard.plan_import_storage_holds(uuid, uuid, bigint, integer, integer);
DROP FUNCTION tenant_guard.record_import_storage_hold(uuid, uuid, bigint, uuid, text);
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.hold_storage_hold_job(uuid, uuid, bigint);
DROP FUNCTION tenant_guard.release_legal_hold_as(uuid, uuid, uuid, text, text, uuid);
DROP FUNCTION tenant_guard.place_legal_hold_as(uuid, uuid, text, uuid, text, date, text, uuid);
DROP FUNCTION tenant_guard.describe_legal_holds(uuid, uuid);
DROP FUNCTION tenant_guard.open_storage_hold(uuid, uuid);
DROP FUNCTION tenant_guard.import_stored_files(uuid);
DROP FUNCTION tenant_guard.ministry_is_held(uuid);
DROP FUNCTION tenant_guard.artifact_is_held(uuid, text, uuid);
DROP FUNCTION tenant_guard.standing_legal_holds(uuid, text, uuid);
DROP FUNCTION tenant_guard.lock_legal_holds(uuid, boolean);

ALTER TABLE public.imports_migration_sweep_findings
  DROP CONSTRAINT imports_migration_sweep_findings_answer_check,
  ADD CONSTRAINT imports_migration_sweep_findings_answer_check CHECK (answer IN (
    'would_delete', 'to_delete', 'partly_deleted', 'paused', 'in_use', 'waiting_for_review', 'no_longer_due',
    'deleted'));

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type IN (
   'imports_migration_legal_holds', 'imports_migration_legal_hold_releases', 'imports_migration_storage_holds');

DROP TABLE public.imports_migration_storage_holds;
DROP TABLE public.imports_migration_legal_hold_releases;
DROP TABLE public.imports_migration_legal_holds;

NOTIFY pgrst, 'reload schema';
COMMIT;
