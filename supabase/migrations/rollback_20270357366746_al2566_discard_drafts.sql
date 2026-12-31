-- AL-2566. Roll back only before a first discard. Discarded choices cannot be reconstructed.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_imports WHERE discarded_at IS NOT NULL) THEN
    RAISE EXCEPTION 'imports: a draft was discarded' USING ERRCODE = '55000';
  END IF;
END;
$$;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 10;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_sources()
 RETURNS TABLE(source text, place integer, cadence text, classes public.imports_migration_retention_class[], tables text[])
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  VALUES (
    'imports', 1, 'daily',
    ARRAY['import_draft', 'run_staging']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_plan_edit_values', 'imports_migration_plan_edits',
          'imports_migration_held_rows', 'imports_migration_plan_decisions', 'imports_migration_staged_rows',
          'imports_migration_review_counts', 'imports_migration_plan_revisions', 'imports_migration_mapping_versions', 'imports_migration_imports']),
  ('uploads', 2, 'daily',
    ARRAY['unfinished_upload', 'import_file']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_uploads']),
  ('plan_edit_values', 3, 'daily',
    ARRAY['plan_edit_cell_values']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_plan_edit_values']);
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_artifact_size(p_tenant_id uuid, p_source text, p_artifact_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_environment text := private.imports_environment();
BEGIN
  IF p_source = 'uploads' THEN
    RETURN (SELECT u.received_bytes FROM public.imports_migration_uploads AS u
             WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id);
  END IF;

  IF p_source = 'plan_edit_values' THEN
    RETURN (SELECT coalesce(pg_catalog.sum(pg_catalog.pg_column_size(v.*)), 0)
              FROM public.imports_migration_plan_edit_values AS v
             WHERE v.tenant_id = p_tenant_id AND v.environment = v_environment AND v.import_id = p_artifact_id);
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN coalesce((
    SELECT pg_catalog.sum(z.bytes)
      FROM (
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_plan_edits AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
           AND EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL)
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_plan_edit_values AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
           AND EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL)
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_held_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_decisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_staged_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_review_counts AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_revisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_mapping_versions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_imports AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.id = p_artifact_id
           AND t.confirmed_at IS NULL
      ) AS z), 0)::bigint;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_sweep_piece(p_tenant_id uuid, p_source text, p_artifact_id uuid, p_limit integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_environment text := private.imports_environment();
  v_left integer := p_limit;
  v_gone integer;
BEGIN
  IF p_source = 'uploads' THEN
    RAISE EXCEPTION 'imports: custody has not confirmed that the file is gone' USING ERRCODE = '55000';
  END IF;

  IF p_source NOT IN ('imports', 'plan_edit_values') OR (p_limit > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a known source and a piece size are required' USING ERRCODE = '22023';
  END IF;

  IF p_source = 'plan_edit_values' AND NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
       AND i.id = p_artifact_id AND i.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'imports: the values belong to a draft' USING ERRCODE = '22023';
  END IF;

  IF p_source = 'plan_edit_values' OR EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL) THEN
    DELETE FROM public.imports_migration_plan_edit_values AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_plan_edit_values AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    v_left := v_left - v_gone;

    IF p_source = 'plan_edit_values' THEN
      RETURN NOT EXISTS (SELECT FROM public.imports_migration_plan_edit_values AS d
                          WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id);
    END IF;

    DELETE FROM public.imports_migration_plan_edits AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_plan_edits AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    v_left := v_left - v_gone;
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = NULL,
         plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
         checking_revision = NULL,
         checking_operation_id = NULL,
         checking_profile_id = NULL,
         checking_actor_id = NULL,
         checking_assignment_id = NULL,
         checking_started_at = NULL,
         checking_stopped = NULL,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = v_environment
     AND i.id = p_artifact_id
     AND i.confirmed_at IS NULL
     AND i.mapping_version IS NOT NULL;

  DELETE FROM public.imports_migration_held_rows AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_held_rows AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_plan_decisions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_plan_decisions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_staged_rows AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_staged_rows AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_plan_revisions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_plan_revisions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  DELETE FROM public.imports_migration_mapping_versions AS t
   WHERE t.ctid = ANY (ARRAY(
     SELECT d.ctid FROM public.imports_migration_mapping_versions AS d
      WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
      LIMIT v_left));
  GET DIAGNOSTICS v_gone = ROW_COUNT;
  v_left := v_left - v_gone;

  IF v_left > 0 THEN
    DELETE FROM public.imports_migration_imports AS t
     WHERE t.tenant_id = p_tenant_id
       AND t.environment = v_environment
       AND t.id = p_artifact_id
       AND t.confirmed_at IS NULL;
  END IF;

  RETURN NOT (
    EXISTS (SELECT FROM public.imports_migration_held_rows AS d
             WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_plan_decisions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_staged_rows AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_plan_revisions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_mapping_versions AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id)
    OR EXISTS (SELECT FROM public.imports_migration_imports AS d
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.id = p_artifact_id
                  AND d.confirmed_at IS NULL));
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.delete_import_sweep_artifact(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_source text, p_artifact_id uuid, p_piece integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  PERFORM tenant_guard.lock_legal_holds(p_tenant_id, false);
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
     AND f.source = p_source AND f.artifact_id = p_artifact_id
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
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE DELETE ON TABLE public.imports_migration_uploads FROM tenant_guard;
GRANT DELETE ON TABLE public.imports_migration_imports TO tenant_guard;
COMMENT ON FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer) IS
  'The only function that deletes an artifact with a Retention class (AL-2555). tenant_guard grants: DELETE on public.imports_migration_held_rows. tenant_guard grants: DELETE on public.imports_migration_plan_decisions. tenant_guard grants: DELETE on public.imports_migration_staged_rows. tenant_guard grants: DELETE on public.imports_migration_plan_revisions. tenant_guard grants: DELETE on public.imports_migration_mapping_versions. tenant_guard grants: DELETE on public.imports_migration_imports. tenant_guard grants: DELETE on public.imports_migration_plan_edit_values. tenant_guard grants: DELETE on public.imports_migration_plan_edits.';
DROP FUNCTION private.remove_discarded_import_file(uuid, text, uuid, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.report_import_sweep_page(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
           pg_catalog.count(*) FILTER (WHERE a.answer IN ('held', 'in_use', 'waiting_for_review')),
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
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.list_upload_artifacts(p_tenant_id uuid, p_after uuid, p_limit integer, p_only uuid)
 RETURNS TABLE(artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamp with time zone, kept_because text)
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT u.id, u.retention_class,
         CASE WHEN u.retention_class = 'unfinished_upload' THEN ARRAY['unfinished_upload']
              WHEN a.artifact_class = 'import_draft' THEN a.needed_classes || ARRAY['import_file']
              ELSE ARRAY['import_file'] END,
         CASE WHEN u.retention_class = 'unfinished_upload' THEN
                private.imports_deletion_date('unfinished_upload', pg_catalog.jsonb_build_object('started_at', u.started_at))
              WHEN u.import_id IS NULL THEN
                private.imports_deletion_date('import_draft', pg_catalog.jsonb_build_object('changed_at', u.finished_at))
              WHEN i.confirmed_at IS NULL THEN a.due_at
              ELSE private.imports_deletion_date('import_file', pg_catalog.jsonb_build_object('committed_at', i.finished_at))
         END,
         a.kept_because
    FROM (
      SELECT x.id, x.tenant_id, x.environment, x.import_id, x.started_at, x.finished_at, x.retention_class
        FROM public.imports_migration_uploads AS x
       WHERE x.tenant_id = p_tenant_id AND x.environment = private.imports_environment()
         AND (p_only IS NULL OR x.id = p_only)
         AND (p_after IS NULL OR x.id > p_after)
       ORDER BY x.id
       LIMIT p_limit
    ) AS u
    LEFT JOIN public.imports_migration_imports AS i
      ON u.retention_class = 'import_file' AND i.tenant_id = u.tenant_id
     AND i.environment = u.environment AND i.id = u.import_id
    LEFT JOIN LATERAL (
      SELECT r.artifact_class, r.due_at, r.needed_classes, r.kept_because
        FROM tenant_guard.list_sweep_artifacts(p_tenant_id, 'imports', NULL, 1, i.id) AS r
       WHERE i.id IS NOT NULL
    ) AS a ON true
   ORDER BY u.id;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.list_sweep_artifacts(p_tenant_id uuid, p_source text, p_after uuid, p_limit integer, p_only uuid)
 RETURNS TABLE(artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamp with time zone, kept_because text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_closed timestamptz := private.imports_tenant_closed_at(p_tenant_id);
BEGIN
  IF p_source = 'uploads' THEN
    RETURN QUERY SELECT * FROM tenant_guard.list_upload_artifacts(p_tenant_id, p_after, p_limit, p_only);
    RETURN;
  END IF;

  IF p_source = 'plan_edit_values' THEN
    RETURN QUERY
    SELECT i.id, 'plan_edit_cell_values'::public.imports_migration_retention_class,
           ARRAY['plan_edit_cell_values'],
           private.imports_deletion_date('plan_edit_cell_values', pg_catalog.jsonb_build_object(
             'reversal_window_ends_at', i.finished_at + interval '30 days')),
           CASE WHEN i.finished_at IS NULL THEN 'in_use' END
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment()
       AND i.confirmed_at IS NOT NULL
       AND (p_only IS NULL OR i.id = p_only)
       AND (p_after IS NULL OR i.id > p_after)
       AND EXISTS (SELECT FROM public.imports_migration_plan_edit_values AS v
                    WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.import_id = i.id)
     ORDER BY i.id LIMIT p_limit;
    RETURN;
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT i.id,
         k.artifact_class,
         CASE WHEN k.artifact_class = 'import_draft' AND s.staged THEN ARRAY['import_draft', 'run_staging']
              ELSE ARRAY[k.artifact_class::text] END,
         CASE k.artifact_class
           WHEN 'import_draft' THEN private.imports_deletion_date('import_draft', pg_catalog.jsonb_build_object(
             'changed_at', GREATEST(i.created_at, i.checking_started_at, (
               SELECT pg_catalog.max(h.recorded_at)
                 FROM public.imports_migration_import_steps AS h
                WHERE h.tenant_id = i.tenant_id
                  AND h.environment = i.environment
                  AND h.import_id = i.id), (
               SELECT pg_catalog.max(a.recorded_at)
                 FROM public.imports_migration_import_activity AS a
                WHERE a.tenant_id = i.tenant_id
                  AND a.environment = i.environment
                  AND a.import_id = i.id))))
           WHEN 'run_staging' THEN private.imports_deletion_date('run_staging', pg_catalog.jsonb_build_object(
             'committed_at', i.finished_at, 'final_run', false, 'tenant_closed_at', v_closed))
         END,
         CASE
           WHEN k.artifact_class = 'import_draft'
                AND tenant_guard.import_draft_file_in_use(i.tenant_id, i.id, i.file_id) THEN 'in_use'
           WHEN k.artifact_class = 'import_draft'
                AND i.checking_revision IS NOT NULL AND i.checking_stopped IS NULL
                AND EXISTS (
                  SELECT FROM public.workflow_dispatch_requests AS r
                   WHERE r.tenant_id = i.tenant_id
                     AND r.subject_type = 'import_plan'
                     AND r.subject_id = i.id::text
                     AND r.context ->> 'planRevision' = i.checking_revision::text
                     AND (r.status IN ('pending', 'processing', 'failed')
                          OR (r.status = 'dispatched' AND r.lease_expires_at IS NOT NULL))) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging'
                AND i.status IN ('waiting_to_start', 'importing', 'stopping') THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status IN ('done', 'needs_attention', 'stopped', 'failed')
                AND tenant_guard.import_still_files_duplicates(i.tenant_id, i.id) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status NOT IN ('stopped', 'failed') AND EXISTS (
             SELECT FROM public.imports_migration_held_rows AS h
              WHERE h.tenant_id = i.tenant_id
                AND h.environment = i.environment
                AND h.import_id = i.id
                AND h.plan_revision = i.plan_revision
                AND h.state = 'held') THEN 'waiting_for_review'
         END
    FROM public.imports_migration_imports AS i
   CROSS JOIN LATERAL (
     SELECT EXISTS (
       SELECT FROM public.imports_migration_mapping_versions AS m
        WHERE m.tenant_id = i.tenant_id
          AND m.environment = i.environment
          AND m.import_id = i.id) AS staged) AS s
   CROSS JOIN LATERAL (
     SELECT (CASE WHEN i.confirmed_at IS NULL THEN 'import_draft'
                  WHEN s.staged THEN 'run_staging'
             END)::public.imports_migration_retention_class AS artifact_class) AS k
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND (p_only IS NULL OR i.id = p_only)
     AND (p_after IS NULL OR i.id > p_after)
   ORDER BY i.id
   LIMIT p_limit;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
                   AND a.user_id = s.created_by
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
                        'row_count', p.row_count) || tenant_guard.import_results(i)
                          || tenant_guard.import_last_rename(i)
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

  RETURN tenant_guard.import_results(v_import) || tenant_guard.import_last_rename(v_import)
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
              GROUP BY c.item ->> 'field') AS keys))
       ELSE '{}'::jsonb END
    || pg_catalog.jsonb_build_object(
    'outcome', 'found',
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
    'people', CASE WHEN v_import.confirmed_at IS NULL AND v_import.plan_revision IS NOT NULL
                        AND v_import.needs_fixing_count + coalesce(v_import.needs_decision_count, 0) = 0
                   THEN tenant_guard.count_import_people(v_import) END,
    'waits_for', CASE WHEN v_import.status = 'waiting_to_start' THEN coalesce(
      (SELECT pg_catalog.jsonb_build_object(
                'job', CASE WHEN j.import_id IS NULL THEN 'first_importer' ELSE 'import' END,
                'kind', j.kind, 'started_at', j.started_at, 'started_by', j.started_by_name)
         FROM tenant_guard.running_heavy_job(v_import.tenant_id) AS j
        ORDER BY j.import_id NULLS LAST
        LIMIT 1),
      (SELECT pg_catalog.jsonb_build_object(
                'job', 'older_import', 'kind', NULL, 'started_at', NULL, 'started_by', NULL)
         FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = v_import.tenant_id
          AND i.environment = v_import.environment
          AND i.status = 'waiting_to_start'
          AND (i.confirmed_at, i.id) < (v_import.confirmed_at, v_import.id)
        LIMIT 1)) END,
    'reading_changed', v_rights && ARRAY['imports.prepare', 'imports.run']
                       AND tenant_guard.import_reading_changed(v_import),
    'check_opened', EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'mapping', (
      SELECT tenant_guard.import_mapping_choices(m)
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.import_history(p_import public.imports_migration_imports, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH done AS (
    SELECT s.revision, s.actor_id, s.recorded_at,
           CASE
             WHEN s.step = 'rows_decided' AND s.revision IN (
               SELECT e.revision
                 FROM public.imports_migration_plan_edits AS e
                WHERE e.tenant_id = p_import.tenant_id
                  AND e.environment = p_import.environment
                  AND e.import_id = p_import.id
                  AND e.edit_kind <> 'exclude') THEN 'rows_corrected'
             -- Every file has an upload of its own. Reading it again only records a step.
             WHEN s.step = 'file_recorded' AND NOT EXISTS (
               SELECT FROM public.imports_migration_uploads AS u
                WHERE u.tenant_id = s.tenant_id
                  AND u.environment = s.environment
                  AND u.operation_id = s.operation_id) AND EXISTS (
               SELECT FROM public.imports_migration_uploads AS u
                WHERE u.tenant_id = p_import.tenant_id
                  AND u.environment = p_import.environment
                  AND u.id = p_import.file_id) THEN 'file_read_again'
             ELSE s.step
           END AS kind
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
    UNION ALL
    SELECT p_import.revision, p_import.checking_actor_id, p_import.checking_started_at, 'check_asked'
     WHERE p_import.checking_started_at IS NOT NULL
  ), runs AS (
    SELECT d.*,
           pg_catalog.row_number() OVER (ORDER BY d.revision, d.recorded_at)
           - pg_catalog.row_number() OVER (PARTITION BY d.kind, d.actor_id ORDER BY d.revision, d.recorded_at) AS run
      FROM done AS d
  ), newest AS (
    SELECT r.kind, r.actor_id,
           pg_catalog.min(r.recorded_at) AS first_at,
           pg_catalog.max(r.recorded_at) AS last_at,
           pg_catalog.max(r.revision) AS revision
      FROM runs AS r
     GROUP BY r.kind, r.actor_id, r.run
     ORDER BY pg_catalog.max(r.revision) DESC, pg_catalog.max(r.recorded_at) DESC
     LIMIT 200
  )
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', n.kind, 'name', p.name, 'yours', n.actor_id IS NOT DISTINCT FROM p_viewer,
             'first_at', n.first_at, 'last_at', n.last_at, 'revision', n.revision)
           ORDER BY n.revision, n.last_at), '[]'::jsonb)
    FROM newest AS n
    JOIN (
      SELECT a.actor_id, tenant_guard.import_person_name(p_import.tenant_id, a.actor_id) AS name
        FROM (SELECT DISTINCT m.actor_id FROM newest AS m) AS a
    ) AS p ON p.actor_id = n.actor_id;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import_plan(p_tenant_id uuid, p_import_id uuid, p_plan_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_content text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, NULL);
  PERFORM tenant_guard.require_import_reader(v_ctx);

  SELECT CASE WHEN authz.assignment_capabilities(v_ctx.assignment_id) && ARRAY['imports.run', 'imports.prepare']
                   AND i.confirmed_at IS NULL AND p.revision = i.plan_revision
              THEN CASE WHEN p.mapping_version = i.mapping_version AND m.confirmed
                        AND doc.plan ->> 'sourceRef' = i.file_id::text
                        AND (SELECT pg_catalog.jsonb_object_agg(c.item ->> 'column', c.item -> 'field')
                               FROM pg_catalog.jsonb_array_elements(m.columns) AS c(item))
                          = (SELECT pg_catalog.jsonb_object_agg(c.item ->> 'column', c.item -> 'field')
                               FROM pg_catalog.jsonb_array_elements(doc.plan #> '{mapping,columns}') AS c(item))
                        AND m.header_row = (doc.plan ->> 'headerRow')::integer
                        AND m.sheet IS NOT DISTINCT FROM (doc.plan #>> '{sheet,ordinal}')::integer
                        AND m.sheet_name IS NOT DISTINCT FROM doc.plan #>> '{sheet,name}'
                   -- A plan references an immutable mapping version. Compare its private
                   -- sheet details here and omit rule values and sheet names from the reply.
                   THEN (pg_catalog.jsonb_build_object(
                     'schemaVersion', doc.plan -> 'schemaVersion', 'rulesVersion', doc.plan -> 'rulesVersion',
                     'parserVersion', doc.plan -> 'parserVersion',
                     'target', pg_catalog.jsonb_build_object(
                       'id', doc.plan #> '{target,id}', 'version', doc.plan #> '{target,version}',
                       'purpose', doc.plan #> '{target,purpose}', 'bounds', doc.plan #> '{target,bounds}',
                       'workbook', doc.plan #> '{target,workbook}',
                       'fields', (SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                         'key', f.item -> 'key', 'kind', f.item -> 'kind', 'cardinality', f.item -> 'cardinality')
                         ORDER BY f.ordinality)
                         FROM pg_catalog.jsonb_array_elements(doc.plan #> '{target,fields}') WITH ORDINALITY AS f(item, ordinality))),
                     'requiredFields', doc.plan -> 'requiredFields',
                     'revisions', pg_catalog.jsonb_build_object(
                       'catalog', doc.plan #> '{revisions,catalog}', 'policy', doc.plan #> '{revisions,policy}'),
                     'headerRow', m.header_row,
                     'mapping', pg_catalog.jsonb_build_object('version', doc.plan #>> '{mapping,version}', 'columns', '[]'::jsonb),
                     'rowCount', p.row_count, 'sourceRef', i.file_id, 'decisionsFrom', NULL, 'excludedRows', '[]'::jsonb)
                     || CASE WHEN m.sheet IS NULL THEN pg_catalog.jsonb_build_object(
                          'encoding', doc.plan -> 'encoding', 'separator', doc.plan -> 'separator')
                        ELSE pg_catalog.jsonb_build_object('sheet', pg_catalog.jsonb_build_object(
                          'ordinal', m.sheet, 'name', '')) END)::text
                   ELSE '{}' END END
    INTO v_content
    FROM public.imports_migration_plan_revisions AS p
    JOIN public.imports_migration_imports AS i
      ON (i.tenant_id, i.environment, i.id) = (p.tenant_id, p.environment, p.import_id)
    JOIN public.imports_migration_mapping_versions AS m
      ON (m.tenant_id, m.environment, m.import_id, m.version) =
         (p.tenant_id, p.environment, p.import_id, p.mapping_version)
    CROSS JOIN LATERAL (SELECT p.content::jsonb AS plan) AS doc
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.environment = private.imports_environment()
     AND p.import_id = p_import_id
     AND p.revision = p_plan_revision;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'found', 'content', v_content);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.rename_data_import(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_name_version integer, p_name text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_known record;
  v_last integer;
  v_version integer;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage changes the name of an import' USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_operation_id IS NOT NULL AND p_expected_name_version >= 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a new name has an operation and the version it replaces' USING ERRCODE = '22023';
  END IF;

  -- Spaces and signs that show nothing are no name. The same signs stand in import-name.ts.
  IF (p_name ~ ('[^\u0000-\u0020\u007F-\u00A0\u00AD\u034F\u061C\u115F\u1160\u1680\u17B4\u17B5\u180B-\u180F\u2000-\u200F'
                || '\u2028-\u202F\u205F-\u206F\u2800\u3000\u3164\uFE00-\uFE0F\uFEFF\uFFA0'
                || '\uFFF0-\uFFFB\U0001BCA0-\U0001BCA3\U0001D173-\U0001D17A\U000E0000-\U000E0FFF]')) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'name_needed');
  END IF;

  -- The CHECK of the table would repeat the whole row in its message.
  IF p_name <> pg_catalog.btrim(p_name)
     OR pg_catalog.char_length(p_name) > 200
     OR p_name ~ '[\u0001-\u001F\u007F-\u009F\u061C\u200E\u200F\u2028-\u202E\u2066-\u2069]' THEN
    RAISE EXCEPTION 'imports: this name cannot be stored' USING ERRCODE = '22023';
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

  SELECT coalesce(pg_catalog.max(a.sequence), 0),
         coalesce(pg_catalog.max(a.sequence) FILTER (WHERE a.activity = 'renamed'), 0)
    INTO v_last, v_version
    FROM public.imports_migration_import_activity AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.environment = v_environment
     AND a.import_id = v_import.id;

  SELECT a.import_id, a.actor_id, a.activity, a.sequence
    INTO v_known
    FROM public.imports_migration_import_activity AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.environment = v_environment
     AND a.operation_id = p_operation_id;

  IF FOUND AND ((v_known.import_id, v_known.actor_id, v_known.activity)
                  IS DISTINCT FROM (v_import.id, v_ctx.actor_id, 'renamed')
                OR (v_known.sequence = v_version AND v_import.name <> p_name)) THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  -- No earlier name is kept, so an operation before the latest cannot be proved: it is out of date.
  IF coalesce(v_known.sequence, p_expected_name_version) <> v_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF FOUND OR v_import.name = p_name THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET name = p_name
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = v_import.id
  RETURNING i.* INTO STRICT v_import;

  INSERT INTO public.imports_migration_import_activity (
    tenant_id, environment, import_id, sequence, operation_id, activity, actor_id, retention_class
  )
  VALUES (
    v_ctx.tenant_id, v_environment, v_import.id, v_last + 1, p_operation_id, 'renamed',
    v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import_upload(p_tenant_id uuid, p_import_id uuid, p_upload_id uuid, p_started_by uuid, OUT outcome text, OUT import public.imports_migration_imports, OUT upload public.imports_migration_uploads)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_on boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT i.*
    INTO import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = import.tenant_id
     AND s.environment = import.environment
     AND s.target = import.kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    outcome := 'not_switched_on';
    RETURN;
  END IF;

  IF p_upload_id IS NOT NULL THEN
    SELECT u.*
      INTO upload
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = import.tenant_id
       AND u.environment = import.environment
       AND u.import_id = import.id
       AND u.id = p_upload_id
       AND (p_started_by IS NULL OR u.started_by = p_started_by)
       FOR UPDATE OF u;

    IF NOT FOUND THEN
      outcome := 'not_found';
      RETURN;
    END IF;

    -- A returned row unpacks every value in it, and no caller needs the findings.
    upload.header_reads := NULL;
  END IF;

  outcome := 'held';
END;
$function$;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_import()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_identity text[] := ARRAY['tenant_id', 'environment', 'id', 'kind', 'created_by', 'created_at'];
  v_after_confirm text[] := ARRAY['status', 'revision', 'updated_at', 'written_count',
    'not_written_count', 'filled_in_count', 'not_filled_in_count', 'kept_outcome_count', 'kept_saved_count',
    'moved_to_kept_count', 'incomplete_count', 'acting_profile_id', 'acting_needs', 'importing_stopped',
    'started_at', 'finished_at', 'handed_out_to', 'writing_token', 'failed_start_token', 'filing_given_up', 'filing_stopped', 'look_up_requested', 'part_saved', 'name', 'file_name'];
  v_resume text[] := ARRAY['status', 'revision', 'finished_at', 'updated_at', 'resumed_by',
    'acting_profile_id', 'acting_assignment_id', 'resume_first_chunk', 'resume_chunk_shift',
    'importing_stopped', 'look_up_requested', 'part_saved', 'filing_given_up', 'filing_stopped',
    'no_result_count', 'partly_saved_count'];
  v_when_finished text[] := ARRAY['name', 'file_name', 'filing_given_up', 'filing_stopped'];
  v_new jsonb;
  v_old jsonb;
  v_planned integer;
  v_planned_at timestamptz;
  v_last integer;
  v_checking integer;
  v_counted boolean := false;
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

    NEW.plan_started_at := NULL;
    NEW.replaced_counts := NULL;

    RETURN NEW;
  END IF;

  v_new := pg_catalog.to_jsonb(NEW);
  v_old := pg_catalog.to_jsonb(OLD);

  IF v_new = v_old THEN
    RETURN NEW;
  END IF;

  -- A resume is authorized by the step just appended by the guarded command.
  -- All original plan, confirmation, handoff and outcome facts stay fixed.
  IF OLD.status = 'needs_attention' AND OLD.importing_stopped IS NOT NULL
     AND NEW.status = 'importing' AND current_user = 'tenant_guard'
     AND NEW.revision = OLD.revision + 1 AND NEW.finished_at IS NULL
     AND NEW.resume_first_chunk > coalesce(OLD.resume_first_chunk, 0)
     AND NEW.acting_assignment_id IS NOT NULL
     AND NEW.no_result_count = 0 AND NEW.partly_saved_count = 0
     AND v_new - v_resume = v_old - v_resume
     AND EXISTS (SELECT FROM public.imports_migration_import_steps AS s
                  WHERE s.tenant_id = OLD.tenant_id AND s.environment = OLD.environment
                    AND s.import_id = OLD.id AND s.revision = NEW.revision
                    AND s.step = 'import_resumed' AND s.actor_id = NEW.resumed_by) THEN
    NEW.resume_partly_saved_count := OLD.partly_saved_count;
    NEW.saved_before_resume := OLD.saved_before_resume OR OLD.part_saved
      OR OLD.written_count + OLD.filled_in_count + OLD.kept_saved_count > 0
      OR tenant_guard.import_saved_part(OLD);
    RETURN NEW;
  END IF;

  IF (OLD.status IN ('done', 'needs_attention', 'stopped', 'failed')
      AND v_new - v_when_finished <> v_old - v_when_finished)
     OR NEW.saved_before_resume IS DISTINCT FROM OLD.saved_before_resume
     OR NEW.resume_partly_saved_count IS DISTINCT FROM OLD.resume_partly_saved_count
     OR NEW.revision < OLD.revision
     OR (NEW.handed_out_to > OLD.handed_out_to AND OLD.status <> 'importing')
     OR (NEW.handed_out_to < OLD.handed_out_to
         AND (OLD.status = 'stopping' AND NEW.status <> 'stopping') IS NOT TRUE)
     OR (NEW.writing_token IS NOT NULL AND NEW.writing_token IS DISTINCT FROM OLD.writing_token
         AND (OLD.status <> 'importing' OR NEW.status <> 'importing'))
     OR (OLD.filing_given_up AND (NOT NEW.filing_given_up OR NEW.filing_stopped IS DISTINCT FROM OLD.filing_stopped))
     OR (OLD.look_up_requested AND NOT NEW.look_up_requested)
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
          NEW.fill_in_count, NEW.no_change_count, NEW.kept_count, NEW.left_out_count, NEW.held_count,
          NEW.update_count)
         IS DISTINCT FROM
         (OLD.mapping_version, OLD.row_count, OLD.new_count, OLD.needs_fixing_count, OLD.needs_decision_count,
          OLD.fill_in_count, OLD.no_change_count, OLD.kept_count, OLD.left_out_count, OLD.held_count,
          OLD.update_count)
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  NEW.plan_started_at := CASE WHEN NEW.plan_revision = OLD.plan_revision THEN OLD.plan_started_at END;
  NEW.replaced_counts := CASE
    WHEN NEW.reviewed_plan_revision IS NULL THEN NULL
    WHEN OLD.plan_revision IS NULL OR NEW.plan_revision = OLD.plan_revision THEN OLD.replaced_counts
    ELSE pg_catalog.jsonb_build_object(
           'needs_fixing', OLD.needs_fixing_count, 'needs_decision', coalesce(OLD.needs_decision_count, 0),
           'new', OLD.new_count, 'fill_in', coalesce(OLD.fill_in_count, 0),
           'no_change', coalesce(OLD.no_change_count, 0), 'kept', coalesce(OLD.kept_count, 0),
           'left_out', coalesce(OLD.left_out_count, 0), 'held', coalesce(OLD.held_count, 0))
  END;

  -- A corrected cell waits for the next check and moves no row. Only the command
  -- that wrote such an edit at this revision takes the last counts with it.
  IF NEW.plan_revision = OLD.plan_revision AND NEW.confirmed_at IS NULL AND NEW.revision <> OLD.revision
     AND EXISTS (
       SELECT FROM public.imports_migration_plan_edits AS e
        WHERE e.tenant_id = NEW.tenant_id AND e.environment = NEW.environment AND e.import_id = NEW.id
          AND e.plan_revision = NEW.plan_revision AND e.revision = NEW.revision AND e.column_number > 0) THEN
    UPDATE public.imports_migration_review_counts AS c
       SET revision = NEW.revision
     WHERE c.tenant_id = NEW.tenant_id AND c.environment = NEW.environment AND c.import_id = NEW.id
       AND c.plan_revision = NEW.plan_revision AND c.revision = OLD.revision;
    v_counted := FOUND;
  END IF;

  IF NEW.plan_revision IS NULL THEN
    NEW.needs_decision_count := NULL;
    NEW.fill_in_count := NULL;
    NEW.no_change_count := NULL;
    NEW.kept_count := NULL;
    NEW.left_out_count := NULL;
    NEW.held_count := NULL;
    NEW.update_count := NULL;
  ELSIF NEW.plan_revision IS DISTINCT FROM OLD.plan_revision
     OR (NEW.confirmed_at IS NULL AND NEW.revision <> OLD.revision AND NOT v_counted) THEN
    SELECT p.row_count, p.recorded_at
      INTO v_planned, v_planned_at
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
           pg_catalog.count(*) FILTER (WHERE r.planned = 'fill_in'
                                          OR (r.planned = 'kept' AND r.changes @> '[{"kept": false}]'::jsonb)),
           pg_catalog.count(*) FILTER (WHERE r.planned = 'checking'),
           coalesce(pg_catalog.max(r.position), 0)
      INTO NEW.row_count, NEW.new_count, NEW.needs_fixing_count, NEW.needs_decision_count,
           NEW.fill_in_count, NEW.no_change_count, NEW.kept_count, NEW.left_out_count, NEW.held_count,
           NEW.update_count, v_checking, v_last
      FROM public.imports_migration_staged_rows AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.environment = NEW.environment
       AND r.import_id = NEW.id
       AND r.plan_revision = NEW.plan_revision;

    IF NEW.row_count IS DISTINCT FROM v_planned OR NEW.row_count <> v_last OR v_checking > 0 THEN
      RAISE EXCEPTION 'imports_migration_plan_is_incomplete' USING ERRCODE = '23514';
    END IF;

    -- A group containing a match always goes through the live record query.
    -- Grouping sets also serve the unfiltered request without double counting.
    INSERT INTO public.imports_migration_review_counts AS c
      (tenant_id, environment, import_id, plan_revision, revision, people, groups, retention_class)
    SELECT NEW.tenant_id, NEW.environment, NEW.id, NEW.plan_revision, NEW.revision,
           tenant_guard.count_writable_import_people(NEW, '{}'::text[]),
           coalesce(pg_catalog.jsonb_object_agg(g.label, g.records), '{}'::jsonb), 'run_staging'
      FROM (
        SELECT coalesce(b.planned, '*') AS label,
               CASE WHEN pg_catalog.bool_or(b.matched) THEN 'null'::jsonb
                    ELSE pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'record_id', NULL, 'multiple', b.multiple, 'reason_code', b.reason_code, 'refused_choice', b.refused_choice,
                      'left_out_fields', NULL,
                      'excluded', b.excluded, 'address_from_service', b.from_service,
                      'rows', b.found, 'last_row', b.last_row)) END AS records
          FROM (
            SELECT r.planned, coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false) AS multiple,
                   r.reason_code, r.refused_choice, r.content ? 'excluded' AS excluded,
                   coalesce((r.content ->> 'address_from_service')::boolean, false) AS from_service,
                   pg_catalog.bool_or(r.record_id IS NOT NULL OR r.left_out_fields IS NOT NULL) AS matched,
                   pg_catalog.count(*) AS found, pg_catalog.max(r.row_number) AS last_row
              FROM public.imports_migration_staged_rows AS r
             WHERE r.tenant_id = NEW.tenant_id AND r.environment = NEW.environment
               AND r.import_id = NEW.id AND r.plan_revision = NEW.plan_revision
             GROUP BY GROUPING SETS ((r.planned), ()), coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false),
                      r.reason_code, r.refused_choice,
                      r.content ? 'excluded', coalesce((r.content ->> 'address_from_service')::boolean, false)
          ) AS b
         GROUP BY b.planned
      ) AS g
    ON CONFLICT (tenant_id, environment, import_id) DO UPDATE
       SET plan_revision = excluded.plan_revision, revision = excluded.revision,
           people = excluded.people, groups = excluded.groups;

    NEW.reviewed_plan_revision := NEW.plan_revision;

    IF NEW.plan_revision IS DISTINCT FROM OLD.plan_revision THEN
      NEW.plan_started_at := CASE WHEN NEW.plan_revision = OLD.checking_revision THEN OLD.checking_started_at
                                  ELSE v_planned_at END;
    END IF;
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

  -- An early end takes the counts as they are: every outcome was counted when it was recorded.
  IF NEW.status IN ('needs_attention', 'stopped', 'failed')
     AND OLD.status <> NEW.status
     AND NEW.importing_stopped IS NOT NULL
     AND (NEW.written_count, NEW.not_written_count, NEW.filled_in_count, NEW.not_filled_in_count,
          NEW.kept_outcome_count, NEW.kept_saved_count, NEW.moved_to_kept_count, NEW.incomplete_count)
         IS DISTINCT FROM
         (OLD.written_count, OLD.not_written_count, OLD.filled_in_count, OLD.not_filled_in_count,
          OLD.kept_outcome_count, OLD.kept_saved_count, OLD.moved_to_kept_count, OLD.incomplete_count)
  THEN
    RAISE EXCEPTION 'imports_migration_outcomes_are_incomplete' USING ERRCODE = '23514';
  END IF;

  IF NEW.status IN ('done', 'needs_attention')
     AND NEW.importing_stopped IS NULL
     AND OLD.status NOT IN ('done', 'needs_attention')
     AND (NEW.written_count, NEW.not_written_count, NEW.filled_in_count, NEW.not_filled_in_count,
          NEW.kept_outcome_count, NEW.kept_saved_count, NEW.moved_to_kept_count, NEW.incomplete_count) <> (
       SELECT pg_catalog.count(*) FILTER (WHERE o.outcome = 'added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'filled_in'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_filled_in'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'kept'),
              pg_catalog.count(*) FILTER (WHERE o.saved_with_kept),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'kept' AND r.planned = 'fill_in'),
              pg_catalog.count(*) FILTER (WHERE o.outcome NOT IN ('not_added', 'not_filled_in')
                                             AND o.reason_code IS NOT NULL)
         FROM public.imports_migration_row_outcomes AS o
         JOIN public.imports_migration_staged_rows AS r
           ON r.tenant_id = o.tenant_id
          AND r.environment = o.environment
          AND r.import_id = o.import_id
          AND r.plan_revision = NEW.plan_revision
          AND r.row_number = o.row_number
        WHERE o.tenant_id = NEW.tenant_id
          AND o.environment = NEW.environment
          AND o.import_id = NEW.id)
  THEN
    RAISE EXCEPTION 'imports_migration_outcomes_are_incomplete' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE TRIGGER imports_migration_imports_forget_file_content
  AFTER UPDATE ON public.imports_migration_imports FOR EACH ROW
  WHEN (NEW.file_id IS DISTINCT FROM OLD.file_id
        OR (OLD.confirmed_at IS NULL AND NEW.confirmed_at IS NOT NULL))
  EXECUTE FUNCTION private.forget_imports_migration_file_content();
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_forget_file_content;

DROP FUNCTION public.discard_data_import(uuid, uuid, uuid, integer);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.discard_data_import(uuid, uuid, uuid, integer);
RESET ROLE;
DROP FUNCTION tenant_guard.end_import_draft(public.imports_migration_imports, uuid, uuid);
DROP FUNCTION tenant_guard.draft_discard_due(public.imports_migration_imports);

ALTER TABLE public.imports_migration_imports
  DROP CONSTRAINT imports_migration_imports_discard_date,
  DROP COLUMN discarded_at,
  DROP CONSTRAINT imports_migration_imports_status_check,
  ADD CONSTRAINT imports_migration_imports_status_check
    CHECK ((status = ANY (ARRAY['draft'::text, 'checking_file'::text, 'ready_to_review'::text, 'waiting_to_start'::text, 'importing'::text, 'stopping'::text, 'done'::text, 'needs_attention'::text, 'stopped'::text, 'failed'::text]))),
  DROP CONSTRAINT imports_migration_imports_file_check,
  ADD CONSTRAINT imports_migration_imports_file_check
    CHECK ((num_nonnulls(file_id, file_type, file_bytes) =
CASE
    WHEN (status = 'draft'::text) THEN 0
    ELSE 3
END)),
  DROP CONSTRAINT imports_migration_imports_file_name_kept_check,
  ADD CONSTRAINT imports_migration_imports_file_name_kept_check
    CHECK (
CASE
    WHEN (file_name IS NULL) THEN ((status = 'draft'::text) OR (confirmed_at IS NOT NULL))
    ELSE (status <> 'draft'::text)
END),
  DROP CONSTRAINT imports_migration_imports_retention_check,
  ADD CONSTRAINT imports_migration_imports_retention_check
    CHECK (((retention_class)::text =
CASE
    WHEN (confirmed_at IS NULL) THEN 'import_draft'::text
    ELSE 'run_evidence'::text
END)),
  DROP CONSTRAINT imports_migration_imports_plan_check,
  ADD CONSTRAINT imports_migration_imports_plan_check
    CHECK (((num_nonnulls(plan_revision, row_count, new_count, needs_fixing_count) =
CASE
    WHEN (plan_revision IS NULL) THEN 0
    ELSE 4
END) AND ((plan_revision IS NULL) OR (mapping_version IS NOT NULL)))),
  DROP CONSTRAINT imports_migration_imports_group_counts_check,
  ADD CONSTRAINT imports_migration_imports_group_counts_check
    CHECK ((((plan_revision IS NOT NULL) OR (num_nonnulls(needs_decision_count, fill_in_count, no_change_count, kept_count, left_out_count, held_count, update_count) = 0)) AND ((update_count IS NULL) OR ((update_count >= fill_in_count) AND (update_count <= (fill_in_count + kept_count))))));

DELETE FROM public.field_policies WHERE record_type = 'imports_migration_imports' AND field_key = 'discarded_at';
DELETE FROM public.field_policies
 WHERE record_type = 'imports_migration_import_steps'
   AND field_key IN ('history_kind', 'check_asked_by', 'check_asked_at', 'prior_history_kinds');

DROP TRIGGER imports_migration_import_steps_name_step ON public.imports_migration_import_steps;
DROP FUNCTION private.name_import_step();
ALTER TABLE public.imports_migration_import_steps
  DROP CONSTRAINT imports_migration_import_steps_history_kind_check,
  DROP CONSTRAINT imports_migration_import_steps_check_asked_check,
  DROP CONSTRAINT imports_migration_import_steps_prior_history_kinds_check,
  DROP COLUMN history_kind,
  DROP COLUMN check_asked_by,
  DROP COLUMN check_asked_at,
  DROP COLUMN prior_history_kinds,
  DROP CONSTRAINT imports_migration_import_steps_auto_actor,
  ALTER COLUMN actor_id SET NOT NULL;

ALTER TABLE public.imports_migration_import_steps
  DROP CONSTRAINT imports_migration_import_steps_step_check,
  ADD CONSTRAINT imports_migration_import_steps_step_check
    CHECK (step IN ('draft_started', 'file_recorded', 'file_choice_saved', 'letters_confirmed', 'header_confirmed',
                    'columns_saved', 'columns_confirmed', 'plan_built',
                    'rows_decided', 'import_confirmed', 'import_cancelled', 'import_stop_asked', 'import_resumed'));

DROP TRIGGER imports_migration_imports_status_forward_only ON public.imports_migration_imports;
CREATE TRIGGER imports_migration_imports_status_forward_only
  AFTER UPDATE ON public.imports_migration_imports
  FOR EACH ROW EXECUTE FUNCTION private.imports_migration_forward_only(
    'status',
    '{"states": ["draft", "checking_file", "ready_to_review", "waiting_to_start", "importing", "stopping", "done", "needs_attention", "stopped", "failed"], "forward": ["draft>checking_file", "checking_file>ready_to_review", "ready_to_review>importing", "ready_to_review>waiting_to_start", "waiting_to_start>importing", "waiting_to_start>stopped", "waiting_to_start>failed", "importing>stopping", "importing>done", "importing>needs_attention", "importing>stopped", "importing>failed", "stopping>done", "stopping>needs_attention", "stopping>stopped", "stopping>failed"], "exceptions": ["needs_attention>importing"], "terminal": ["done", "stopped", "failed"]}'
  );
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_status_forward_only;

COMMIT;
