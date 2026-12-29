-- AL-2580. Keep the count of unanswered writes when saving ends. Both reads use
-- the same import counters and finish instant, including after run staging is gone.
-- Lock order is unchanged: request, lease, organization, assignment, own import,
-- advisory lock. The finish trigger only reads the current batch under that lock.
-- ADD COLUMN takes ACCESS EXCLUSIVE on imports. Field policies take ROW EXCLUSIVE.
-- Recovery. A second run stops at ADD COLUMN no_result_count (42701). After commit this is true:
-- SELECT to_regprocedure('tenant_guard.import_results(public.imports_migration_imports)') IS NOT NULL;
-- Down: rollback_20270357462100_al2580_one_summary.sql before any unanswered writes are retained.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN no_result_count integer NOT NULL DEFAULT 0,
  ADD CONSTRAINT imports_migration_no_result_count CHECK (
    no_result_count = 0 OR (
      no_result_count > 0 AND finished_at IS NOT NULL
      AND no_result_count <= coalesce(new_count, 0) + coalesce(update_count, 0)
        - written_count - not_written_count - filled_in_count - not_filled_in_count - kept_outcome_count
    )
  ) NOT VALID;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_imports', 'no_result_count', s.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE OR REPLACE FUNCTION tenant_guard.import_unknown_count(p_import public.imports_migration_imports)
 RETURNS integer
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.count(*)::integer
      FROM public.imports_migration_staged_rows AS s
     WHERE p_import.handed_out_to > 0
       AND s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
       AND s.plan_revision = p_import.plan_revision
       AND NOT s.omitted_at_confirmation
       AND s.position <= p_import.handed_out_to
       AND s.position > p_import.handed_out_to - tenant_guard.import_chunk_size(p_import)
       AND (s.planned IN ('new', 'fill_in')
            OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_row_outcomes AS o
          WHERE o.tenant_id = s.tenant_id
            AND o.environment = s.environment
            AND o.import_id = s.import_id
            AND o.row_number = s.row_number);
$function$;

ALTER FUNCTION tenant_guard.import_unknown_count(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_unknown_count(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_unknown_count(public.imports_migration_imports) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.import_has_unknown_rows(p_import public.imports_migration_imports)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.import_unknown_count(p_import) > 0;
$function$;

-- Run after imports_migration_imports_guard. The guard rejects direct changes to
-- this counter after Confirm. A sure lookup can rewind handed_out_to, so use
-- the original batch when the owner saved only part of a row.
CREATE FUNCTION private.retain_import_unknown_count()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $$
BEGIN
  IF NEW.importing_stopped = 'write_not_confirmed' OR NEW.part_saved THEN
    NEW.no_result_count := tenant_guard.import_unknown_count(OLD);
  END IF;
  RETURN NEW;
END;
$$;
ALTER FUNCTION private.retain_import_unknown_count() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.retain_import_unknown_count() FROM PUBLIC, anon, authenticated, service_role;

CREATE TRIGGER imports_migration_imports_retain_unknown
  BEFORE UPDATE ON public.imports_migration_imports
  FOR EACH ROW WHEN (OLD.finished_at IS NULL AND NEW.finished_at IS NOT NULL)
  EXECUTE FUNCTION private.retain_import_unknown_count();

CREATE FUNCTION tenant_guard.import_saved_part(p_import public.imports_migration_imports)
RETURNS boolean
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT (p_import.not_filled_in_count > 0 AND EXISTS (
      SELECT FROM public.imports_migration_row_outcomes AS o
       WHERE o.tenant_id = p_import.tenant_id
         AND o.environment = p_import.environment
         AND o.import_id = p_import.id
         AND o.outcome = 'not_filled_in'
         AND o.reason_code IN ('restriction_partly_saved', 'row_unfinished')));
$$;
ALTER FUNCTION tenant_guard.import_saved_part(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_saved_part(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_saved_part(public.imports_migration_imports) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.end_import(p_import public.imports_migration_imports, p_code text, p_handed_out_to integer, p_wrote_part boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_code text := coalesce(p_code, p_import.importing_stopped);
  v_part boolean;
  v_written boolean;
  v_chunk integer;
  v_request uuid;
  v_next uuid;
BEGIN
  v_part := p_wrote_part IS NOT FALSE
    OR tenant_guard.import_saved_part(p_import);
  v_written := v_part
    OR p_import.written_count + p_import.filled_in_count + p_import.kept_saved_count > 0;

  UPDATE public.imports_migration_imports AS i
     SET status = CASE
           WHEN i.status = 'waiting_to_start' AND v_code = 'repeated_failure' THEN 'failed'
           WHEN i.status = 'waiting_to_start' THEN 'stopped'
           WHEN v_written OR v_code = 'write_not_confirmed' THEN 'needs_attention'
           WHEN v_code IN ('cancelled_by_person', 'stopped_by_person') THEN 'stopped'
           WHEN v_code = 'repeated_failure' THEN 'failed'
           ELSE 'needs_attention' END,
         importing_stopped = v_code,
         handed_out_to = p_handed_out_to,
         writing_token = NULL,
         part_saved = v_part,
         finished_at = pg_catalog.clock_timestamp(),
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_import.tenant_id
     AND i.environment = p_import.environment
     AND i.id = p_import.id
     AND i.status IN ('waiting_to_start', 'importing', 'stopping');

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  -- A delivery that was given up cannot carry the filing. Give it a fresh chunk after
  -- all prior deliveries, so a completed lease never replays the last write as a filing.
  IF p_import.written_count > 0 AND v_code <> 'authority_lost'
     AND NOT tenant_guard.import_still_files_duplicates(p_import.tenant_id, p_import.id)
     AND EXISTS (SELECT FROM tenant_guard.unfiled_import_rows(p_import)) THEN
    SELECT coalesce(pg_catalog.max((r.context ->> 'chunk')::integer), 0) + 1
      INTO v_chunk
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_import.tenant_id AND r.subject_type = 'import'
       AND r.subject_id = p_import.id::text
       AND r.context ->> 'planRevision' = p_import.plan_revision::text;

    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    ) VALUES (
      p_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', p_import.id::text,
      'workflow-chunk/import/' || p_import.id::text || '/' || p_import.plan_revision::text || '/' || v_chunk::text,
      pg_catalog.jsonb_build_object(
        'planRevision', p_import.plan_revision, 'chunk', v_chunk, 'actorId', p_import.acting_profile_id)
    ) RETURNING id INTO v_request;
  END IF;

  v_next := tenant_guard.request_next_import(p_import.tenant_id);
  RETURN coalesce(v_request, v_next);
END;
$function$;

CREATE FUNCTION tenant_guard.import_results(i public.imports_migration_imports)
RETURNS jsonb
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'finished_at', i.finished_at,
    'reversal_deadline', CASE WHEN i.kind IN ('people_import', 'gift_file')
      AND i.finished_at IS NOT NULL
      AND (i.part_saved OR i.written_count + i.filled_in_count + i.kept_saved_count > 0
           OR tenant_guard.import_saved_part(i))
      THEN i.finished_at + interval '720 hours' END,
    'outcomes', CASE WHEN i.confirmed_at IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'added', i.written_count,
      'not_added', i.not_written_count,
      'filled_in', i.filled_in_count,
      'not_filled_in', i.not_filled_in_count,
      'no_change', coalesce(i.no_change_count, 0),
      'kept', coalesce(i.kept_count, 0) - coalesce(i.update_count - i.fill_in_count, 0)
              + i.kept_outcome_count,
      'left_out', coalesce(i.left_out_count, 0),
      'held', coalesce(i.held_count, 0),
      'waiting', CASE WHEN i.finished_at IS NULL THEN remaining ELSE 0 END,
      'no_result', i.no_result_count,
      'not_reached', CASE WHEN i.finished_at IS NOT NULL THEN remaining - i.no_result_count ELSE 0 END)
    END)
  FROM (SELECT coalesce(i.new_count, 0) + coalesce(i.update_count, 0)
               - i.written_count - i.not_written_count - i.filled_in_count
               - i.not_filled_in_count - i.kept_outcome_count AS remaining) AS pending;
$$;
ALTER FUNCTION tenant_guard.import_results(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_results(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_results(public.imports_migration_imports) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import(p_tenant_id uuid, p_import_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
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

  RETURN tenant_guard.import_results(v_import) || pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'import', pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up',
    'time_zone', private.imports_ministry_time_zone(v_import.tenant_id),
    'stopped_for', CASE WHEN v_import.importing_stopped = 'authority_lost'
                        THEN tenant_guard.import_person_name(v_import.tenant_id, v_import.confirmed_by) END,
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
    'check_opened', EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'mapping', (
      SELECT pg_catalog.jsonb_build_object(
               'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed,
               'sheet', m.sheet, 'sheet_name', m.sheet_name,
               'has_edits', EXISTS (
      SELECT FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id
         AND e.mapping_version = v_import.mapping_version)
      OR EXISTS (
        SELECT FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.plan_revision
           AND p.mapping_version = v_import.mapping_version AND p.content::jsonb ->> 'hasEdits' = 'true'))
        FROM public.imports_migration_mapping_versions AS m
       WHERE m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version),
    'left_out_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'field_key', l.field_key, 'reason_code', l.reason_code, 'first_row', l.first_row)
               ORDER BY l.recorded_at, l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE l.tenant_id = v_import.tenant_id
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
           CASE WHEN i.status = 'ready_to_review' AND i.plan_revision IS NULL THEN 'checking_file'
                ELSE i.status END AS status,
           tenant_guard.import_results(i) AS results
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
                        'row_count', p.row_count) || p.results
                      ORDER BY p.created_at DESC, p.id DESC), '[]'::jsonb)
               FROM shown AS p
               JOIN starters AS s ON s.id = p.created_by))
    INTO STRICT v_answer
    FROM asked AS a;

  RETURN v_answer;
END;
$function$;

COMMIT;
