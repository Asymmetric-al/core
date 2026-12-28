-- Rollback of 20270357460000_al2558_import_files.sql.
-- It refuses once an upload is recorded: the row is the only place that says which file of
-- custody belongs to an import, and under which import profile it was accepted. Roll the
-- application back first. Restore the seven AL-2555 functions and their previous rule version.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_uploads IN ACCESS EXCLUSIVE MODE;
DO $unused$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_uploads) THEN
    RAISE EXCEPTION 'An upload is recorded. Keep its record and repair forward.';
  END IF;
END;
$unused$;

DROP FUNCTION public.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text);
DROP FUNCTION public.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint);
DROP FUNCTION public.finish_data_import_upload(uuid, uuid, uuid, text, text);
DROP FUNCTION public.cancel_data_import_upload(uuid, uuid, uuid);
DROP FUNCTION public.read_data_import_file(uuid, uuid);
DROP FUNCTION public.read_data_import_header(uuid, uuid, uuid, integer, integer);
DROP FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text);
DROP FUNCTION public.confirm_data_import_file_encoding(uuid, uuid, uuid);
DROP FUNCTION public.read_import_file_job(uuid);
DROP FUNCTION public.record_import_file_verdict(uuid, text);
DROP FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb);
DROP FUNCTION public.stop_import_file_read(uuid, text, bigint);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.start_data_import_upload(uuid, uuid, uuid, integer, text, text, bigint, text, text);
DROP FUNCTION tenant_guard.record_data_import_upload_part(uuid, uuid, uuid, bigint, bigint);
DROP FUNCTION tenant_guard.finish_data_import_upload(uuid, uuid, uuid, text, text);
DROP FUNCTION tenant_guard.cancel_data_import_upload(uuid, uuid, uuid);
DROP FUNCTION tenant_guard.read_data_import_file(uuid, uuid);
DROP FUNCTION tenant_guard.read_data_import_header(uuid, uuid, uuid, integer, integer);
DROP FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text);
DROP FUNCTION tenant_guard.confirm_data_import_file_encoding(uuid, uuid, uuid);
DROP FUNCTION tenant_guard.read_import_file_job(uuid, uuid);
DROP FUNCTION tenant_guard.record_import_file_verdict(uuid, uuid, text);
DROP FUNCTION tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb);
DROP FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text, bigint);
RESET ROLE;
DROP FUNCTION tenant_guard.hold_import_file(uuid, uuid, bigint, boolean);
DROP FUNCTION tenant_guard.hold_import_upload(uuid, uuid, uuid, uuid);
DROP FUNCTION tenant_guard.describe_import_upload(uuid, uuid);
DROP TRIGGER imports_migration_imports_forget_file_content ON public.imports_migration_imports;
DROP FUNCTION private.forget_imports_migration_file_content();

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 1;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_sources()
RETURNS TABLE (source text, place integer, cadence text, classes public.imports_migration_retention_class[], tables text[])
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES (
    'imports', 1, 'daily',
    ARRAY['import_draft', 'run_staging']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_held_rows', 'imports_migration_plan_decisions', 'imports_migration_staged_rows',
          'imports_migration_plan_revisions', 'imports_migration_mapping_versions', 'imports_migration_imports']);
$$;

CREATE OR REPLACE FUNCTION tenant_guard.list_sweep_artifacts(
  p_tenant_id uuid,
  p_source text,
  p_after uuid,
  p_limit integer,
  p_only uuid
)
RETURNS TABLE (artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamptz, kept_because text)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_closed timestamptz := private.imports_tenant_closed_at(p_tenant_id);
BEGIN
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
                  AND h.import_id = i.id))))
           WHEN 'run_staging' THEN private.imports_deletion_date('run_staging', pg_catalog.jsonb_build_object(
             'committed_at', i.finished_at, 'final_run', false, 'tenant_closed_at', v_closed))
         END,
         CASE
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
                AND (i.status IN ('done', 'needs_attention')
                     AND i.written_count + i.not_written_count = i.new_count) IS NOT TRUE THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND EXISTS (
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
$$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_artifact_size(
  p_tenant_id uuid,
  p_source text,
  p_artifact_id uuid
)
RETURNS bigint
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_environment text := private.imports_environment();
BEGIN
  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN coalesce((
    SELECT pg_catalog.sum(z.bytes)
      FROM (
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_held_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_decisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_staged_rows AS t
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
$$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_sweep_piece(
  p_tenant_id uuid,
  p_source text,
  p_artifact_id uuid,
  p_limit integer
)
RETURNS boolean
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_environment text := private.imports_environment();
  v_left integer := p_limit;
  v_gone integer;
BEGIN
  IF p_source <> 'imports' OR (p_limit > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a known source and a piece size are required' USING ERRCODE = '22023';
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
$$;

CREATE OR REPLACE FUNCTION tenant_guard.standing_legal_holds(
  p_tenant_id uuid,
  p_source text,
  p_artifact_id uuid
)
RETURNS SETOF uuid
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT h.id
    FROM public.imports_migration_legal_holds AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.environment = private.imports_environment()
     AND (h.scope = 'ministry' OR h.import_id = p_artifact_id)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_legal_hold_releases AS r
        WHERE r.tenant_id = h.tenant_id
          AND r.environment = h.environment
          AND r.hold_id = h.id);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.import_stored_files(
  p_tenant_id uuid
)
RETURNS TABLE (file_id uuid, import_id uuid)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT i.file_id, i.id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.file_id IS NOT NULL
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_deletion_log AS d
        WHERE d.tenant_id = i.tenant_id
          AND d.environment = i.environment
          AND d.artifact_id = i.file_id);
$$;

DROP FUNCTION tenant_guard.import_draft_file_in_use(uuid, uuid, uuid);
DROP FUNCTION tenant_guard.import_file_read_open(uuid, uuid, integer);
DROP FUNCTION tenant_guard.pending_import_file_read(uuid, uuid, integer);
DROP FUNCTION tenant_guard.list_upload_artifacts(uuid, uuid, integer, uuid);
DROP TABLE public.imports_migration_uploads;
DROP FUNCTION private.guard_imports_migration_upload();

DELETE FROM public.field_policies WHERE record_type = 'imports_migration_uploads';

NOTIFY pgrst, 'reload schema';

COMMIT;
