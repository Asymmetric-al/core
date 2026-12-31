-- AL-2579. A row that nobody reviewed in time is left out: "Left out: not reviewed in time".
--
-- 1. The review of held rows ends at the stored deletion date of the everyday import file, 30 days
--    after the import finished. import_review_ends_at reads it from private.imports_deletion_date,
--    as the sweep of the files does, so there is one rule and no second date. An import that is
--    prepared, waits, runs, was canceled or saved nothing has no such date.
--    import_review_ended compares it with a moment: from that moment on, a review is too late.
-- 2. expire_held_import_rows works for the ministry of a stored dispatch request. It takes one
--    import whose review ended and moves at most p_limit rows that are still held, in the plan
--    that was confirmed, from held to expired. It reads no setting of the sweep and deletes
--    nothing. A second call goes on with the next rows, and answers nothing_due when no row is
--    left. Nothing calls it on a schedule yet.
-- 3. expired_count: how many held rows were left out this way. The plan, its staged rows and its
--    counts stay as they were confirmed. The readers take the number from held and add it to left out,
--    so the totals stay the same after the rows are gone. The guard of the import accepts only
--    the number of rows that are expired.
-- 4. read_import_review_rows and read_import_review_records give such a row in the group left_out,
--    with expired and without a match or a reason why it was held.
--
-- 5. When staff resume, finished_at clears while the remaining batches run. Keep the
--    original finish for the file, held rows, staging and reversal. A running job
--    still keeps its staging. Rule 13 requires a new report before deletion.
--
-- Lock order is unchanged: the dispatch request, the own import, then its held rows. Two calls for
-- one ministry wait for each other at the import, and so does a review that locks the import first.
-- ADD COLUMN and ADD CONSTRAINT take ACCESS EXCLUSIVE on the imports until COMMIT. The column
-- starts at 0, so every stored row meets the constraint. The column grant takes no table lock.
-- Field policies take ROW EXCLUSIVE.
--
-- Recovery. A second run stops at ADD COLUMN expired_count (42701) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.expire_held_import_rows(uuid, uuid, integer)') IS NOT NULL;
-- Deploy this migration before the app and workers. Restore the earlier app
-- and workers before rolling back the database so their readers still work.
-- Down: rollback_20270357366751_al2579_held_expiry.sql, before the first expiry or staff resume under this rule.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN expired_count integer NOT NULL DEFAULT 0,
  ADD COLUMN first_finished_at timestamptz,
  ADD CONSTRAINT imports_migration_imports_expired_count_check CHECK (
    expired_count = 0
    OR (expired_count > 0 AND coalesce(first_finished_at, finished_at) IS NOT NULL AND expired_count <= coalesce(held_count, 0)));

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_imports', f.key, s.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['expired_count','first_finished_at']) AS f (key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- The only two places that know when a review ends. The command and the list of a reviewer ask
-- import_review_ended with clock_timestamp(), after they hold the lock of the import.
CREATE FUNCTION tenant_guard.import_review_ends_at(p_import public.imports_migration_imports)
 RETURNS timestamptz
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN p_import.held_count > 0 AND (p_import.status = 'needs_attention'
                OR (p_import.first_finished_at IS NOT NULL AND p_import.status IN ('importing', 'stopping')))
              THEN private.imports_deletion_date('import_file', pg_catalog.jsonb_build_object(
                     'committed_at', coalesce(p_import.first_finished_at, p_import.finished_at))) END;
$function$;
ALTER FUNCTION tenant_guard.import_review_ends_at(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_review_ends_at(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_review_ends_at(public.imports_migration_imports) TO tenant_guard;

CREATE FUNCTION tenant_guard.import_review_ended(p_import public.imports_migration_imports, p_at timestamptz)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT coalesce(p_at >= tenant_guard.import_review_ends_at(p_import), false);
$function$;
ALTER FUNCTION tenant_guard.import_review_ended(public.imports_migration_imports, timestamptz) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_review_ended(public.imports_migration_imports, timestamptz)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_review_ended(public.imports_migration_imports, timestamptz) TO tenant_guard;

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
             'reversal_window_ends_at', coalesce(i.first_finished_at, i.finished_at) + interval '720 hours')),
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
           WHEN 'import_draft' THEN tenant_guard.draft_discard_due(i)
           WHEN 'run_staging' THEN private.imports_deletion_date('run_staging', pg_catalog.jsonb_build_object(
             'committed_at', coalesce(i.first_finished_at, i.finished_at), 'final_run', false, 'tenant_closed_at', v_closed))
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
     SELECT (CASE WHEN i.confirmed_at IS NULL THEN
                    CASE WHEN i.kind IN ('people_import', 'gift_file')
                              AND (i.status <> 'discarded' OR s.staged) THEN 'import_draft' END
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

CREATE OR REPLACE FUNCTION tenant_guard.list_upload_artifacts(p_tenant_id uuid, p_after uuid, p_limit integer, p_only uuid)
 RETURNS TABLE(artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamp with time zone, kept_because text)
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT u.id, CASE WHEN i.confirmed_at IS NULL AND i.kind IN ('people_import', 'gift_file')
                          THEN 'import_draft'::public.imports_migration_retention_class ELSE u.retention_class END,
         CASE WHEN u.retention_class = 'unfinished_upload' THEN ARRAY['unfinished_upload']
              WHEN i.confirmed_at IS NULL AND i.kind IN ('people_import', 'gift_file') THEN ARRAY['import_draft']
              ELSE ARRAY['import_file'] END,
         CASE WHEN u.retention_class = 'unfinished_upload' THEN
                private.imports_deletion_date('unfinished_upload', pg_catalog.jsonb_build_object('started_at', u.started_at))
              WHEN u.import_id IS NULL THEN
                private.imports_deletion_date('import_draft', pg_catalog.jsonb_build_object('changed_at', u.finished_at))
              WHEN i.confirmed_at IS NULL THEN coalesce(i.discarded_at, a.due_at)
              ELSE private.imports_deletion_date('import_file', pg_catalog.jsonb_build_object('committed_at', coalesce(i.first_finished_at, i.finished_at)))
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

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 13;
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
    'started_at', 'finished_at', 'handed_out_to', 'writing_token', 'failed_start_token', 'filing_given_up', 'filing_stopped', 'look_up_requested', 'part_saved', 'name', 'file_name',
    'expired_count'];
  v_resume text[] := ARRAY['status', 'revision', 'finished_at', 'updated_at', 'resumed_by',
    'acting_profile_id', 'acting_assignment_id', 'resume_first_chunk', 'resume_chunk_shift',
    'importing_stopped', 'look_up_requested', 'part_saved', 'filing_given_up', 'filing_stopped',
    'no_result_count', 'partly_saved_count'];
  v_when_finished text[] := ARRAY['name', 'file_name', 'filing_given_up', 'filing_stopped', 'expired_count'];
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
    IF OLD.confirmed_at IS NOT NULL OR OLD.status = 'discarded' THEN
      RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 1 OR NEW.first_finished_at IS NOT NULL THEN
      RAISE EXCEPTION 'imports_migration_import_starts_as_draft' USING ERRCODE = '23514';
    END IF;

    NEW.plan_started_at := NULL;
    NEW.replaced_counts := NULL;

    RETURN NEW;
  END IF;

  v_new := pg_catalog.to_jsonb(NEW);
  v_old := pg_catalog.to_jsonb(OLD);

  IF OLD.status = 'discarded' OR NEW.first_finished_at IS DISTINCT FROM OLD.first_finished_at THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'discarded' THEN
    IF current_user = 'tenant_guard' AND OLD.confirmed_at IS NULL
       AND NEW.revision = OLD.revision + 1 AND NEW.updated_at = NEW.discarded_at
       AND v_new - ARRAY['status','revision','updated_at','discarded_at','retention_class']
         = (v_old || '{"file_id":null,"file_name":null,"file_type":null,"file_bytes":null,"file_choice":null,
             "mapping_version":null,"plan_revision":null,"plan_started_at":null,"checking_revision":null,
             "checking_operation_id":null,"checking_profile_id":null,"checking_actor_id":null,
             "checking_assignment_id":null,"checking_started_at":null,"checking_stopped":null}'::jsonb)
           - ARRAY['status','revision','updated_at','discarded_at','retention_class']
       AND EXISTS (
         SELECT FROM public.imports_migration_import_steps AS s
          WHERE s.tenant_id = OLD.tenant_id AND s.environment = OLD.environment AND s.import_id = OLD.id
            AND s.revision = NEW.revision AND s.recorded_at = NEW.discarded_at
            AND s.step IN ('draft_discarded','draft_expired')) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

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
    NEW.first_finished_at := coalesce(OLD.first_finished_at, OLD.finished_at);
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

  -- The count only follows the rows: up, after the review ended, and to the rows that were left out.
  IF NEW.expired_count <> OLD.expired_count
     AND (NEW.expired_count < OLD.expired_count
          OR NOT tenant_guard.import_review_ended(NEW, pg_catalog.clock_timestamp())
          OR NEW.expired_count <> (
            SELECT pg_catalog.count(*)
              FROM public.imports_migration_held_rows AS h
             WHERE h.tenant_id = NEW.tenant_id
               AND h.environment = NEW.environment
               AND h.import_id = NEW.id
               AND h.plan_revision = NEW.plan_revision
               AND h.state = 'expired'))
  THEN
    RAISE EXCEPTION 'imports_migration_expired_rows_are_miscounted' USING ERRCODE = '23514';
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

CREATE OR REPLACE FUNCTION tenant_guard.import_results(i public.imports_migration_imports)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'finished_at', i.finished_at,
    'reversal_deadline', CASE WHEN i.kind IN ('people_import', 'gift_file')
      AND i.finished_at IS NOT NULL
      AND (i.part_saved OR i.written_count + i.filled_in_count + i.kept_saved_count > 0
           OR tenant_guard.import_saved_part(i))
      THEN coalesce(i.first_finished_at, i.finished_at) + interval '720 hours' END,
    'review_deadline', CASE WHEN i.held_count > i.expired_count THEN tenant_guard.import_review_ends_at(i) END,
    'review_ended', coalesce(i.held_count > i.expired_count, false)
      AND tenant_guard.import_review_ended(i, pg_catalog.statement_timestamp()),
    'outcomes', CASE WHEN i.confirmed_at IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'added', i.written_count,
      'not_added', i.not_written_count,
      'filled_in', i.filled_in_count,
      'not_filled_in', i.not_filled_in_count,
      'no_change', coalesce(i.no_change_count, 0),
      'kept', coalesce(i.kept_count, 0) - coalesce(i.update_count - i.fill_in_count, 0)
              + i.kept_outcome_count,
      'left_out', coalesce(i.left_out_count, 0) + i.expired_count,
      'held', coalesce(i.held_count, 0) - i.expired_count,
      'waiting', CASE WHEN i.finished_at IS NULL THEN remaining ELSE 0 END,
      'partly_saved', i.partly_saved_count,
      'no_result', i.no_result_count,
      'not_reached', CASE WHEN i.finished_at IS NOT NULL THEN remaining - i.partly_saved_count - i.no_result_count ELSE 0 END)
    END)
  FROM (SELECT coalesce(i.new_count, 0) + coalesce(i.update_count, 0)
               - i.written_count - i.not_written_count - i.filled_in_count
               - i.not_filled_in_count - i.kept_outcome_count AS remaining) AS pending;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.import_for_assignment(p_import public.imports_migration_imports, p_assignment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN 'imports.prepare' = ANY (held.rights) THEN
           pg_catalog.to_jsonb(p_import) - 'first_finished_at' - 'writing_token' - 'failed_start_token' - 'filing_given_up'
             - 'file_sha256' - 'plan_sha256' - 'mapped_fields'
           || '{"file_name": null, "prepares": true}'::jsonb
         ELSE pg_catalog.jsonb_build_object(
           'prepares', false,
           'tenant_id', p_import.tenant_id,
           'id', p_import.id,
           'kind', p_import.kind,
           'name', p_import.name,
           'status', p_import.status,
           'revision', p_import.revision,
           'updated_at', p_import.updated_at,
           'edited_plan_revision', p_import.edited_plan_revision,
           'plan_revision', p_import.plan_revision,
           'row_count', p_import.row_count,
           'new_count', p_import.new_count,
           'needs_fixing_count', p_import.needs_fixing_count,
           'needs_decision_count', p_import.needs_decision_count,
           'fill_in_count', p_import.fill_in_count,
           'no_change_count', p_import.no_change_count,
           'kept_count', p_import.kept_count,
           'left_out_count', p_import.left_out_count,
           'held_count', p_import.held_count,
           'expired_count', p_import.expired_count,
           'replaced_counts', p_import.replaced_counts,
           'update_count', p_import.update_count,
           'checking_started_at', p_import.checking_started_at,
           'checking_stopped', p_import.checking_stopped,
           'checking_revision', p_import.checking_revision,
           'written_count', p_import.written_count,
           'not_written_count', p_import.not_written_count,
           'filled_in_count', p_import.filled_in_count,
           'not_filled_in_count', p_import.not_filled_in_count,
           'kept_outcome_count', p_import.kept_outcome_count,
           'kept_saved_count', p_import.kept_saved_count,
           'moved_to_kept_count', p_import.moved_to_kept_count,
           'handed_out_to', p_import.handed_out_to,
           'saved_before_resume', p_import.saved_before_resume,
           'part_saved', p_import.part_saved,
           'finished_at', p_import.finished_at,
           'confirmed_at', p_import.confirmed_at,
           'importing_stopped', p_import.importing_stopped) END
    FROM (SELECT authz.assignment_capabilities(p_assignment_id) AS rights) AS held;
$function$;

GRANT UPDATE (state) ON public.imports_migration_held_rows TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_group text, p_reason_code text, p_problem_code text, p_search text, p_outcome text, p_after_row integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_planned text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,
    CASE WHEN 'imports.prepare' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))
         THEN 'imports.prepare' ELSE 'imports.view' END);

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_import.plan_revision IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept']
                    WHEN p_group = 'left_out' AND v_import.expired_count > 0 THEN ARRAY['left_out', 'held']
                    ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'revision', v_import.revision,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', CASE WHEN page.outcome = 'kept' THEN 'kept'
                               WHEN page.expired THEN 'left_out' ELSE page.planned END,
                 'expired', page.expired,
                 'cells', page.visible_cells,
                 'file_cells', CASE WHEN page.planned IN ('held','left_out') THEN
                     coalesce(page.content -> 'file_cells', page.visible_cells)
                     ELSE page.visible_cells END,
                 'fixable', page.fixable_cells,
                 'found_in', page.found_in,
                 'excluded', page.content ? 'excluded',
                 'problems', page.content -> 'problems',
                 'reason_code', page.reason_code,
                 'record_id', page.record_id,
                 'multiple', coalesce(pg_catalog.cardinality(page.fitted_record_ids) > 1, false),
                 'match_options', coalesce(page.content -> 'match_options', '[]'::jsonb),
                 'matched_by', page.matched_by,
                 'match_planned', page.match_planned,
                 'changes', page.changes,
                 'refused_choice', page.refused_choice,
                 'refused_fields', page.refused_fields,
                 'left_out_fields', CASE WHEN page.outcome IS NULL THEN page.left_out_fields ELSE page.outcome_left_out END,
                 'address_from_service', coalesce((page.content ->> 'address_from_service')::boolean, false),
                 'decision', page.decision,
                 'decision_id', last.revision,
                 'decided_by_viewer', last.actor_id = v_ctx.actor_id,
                 'outcome_code', page.outcome_code,
                 'household_rows', CASE WHEN page.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(DISTINCT coalesce(
                                              CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = page.tenant_id
                                        AND h.environment = page.environment
                                        AND h.import_id = page.import_id
                                        AND h.plan_revision = page.plan_revision
                                        AND h.household_key = page.household_key
                                        AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')) END)
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          -- The columns that hold the search term, so the caller can leave out
          -- a row that only a column closed to the person matches.
          SELECT s.*, o.outcome, o.reason_code AS outcome_code, o.left_out_fields AS outcome_left_out, h.expired,
                 CASE WHEN p_search IS NOT NULL THEN (
                   SELECT pg_catalog.jsonb_agg(c.cell -> 'column')
                     FROM pg_catalog.jsonb_array_elements(s.visible_cells) AS c (cell)
                    WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)) END AS found_in
            FROM private.import_review_source AS s
           CROSS JOIN (SELECT t.plain, t.pattern FROM authz.search_term(p_search) AS t OFFSET 0) AS term
            LEFT JOIN public.imports_migration_row_outcomes AS o
              ON o.tenant_id = s.tenant_id
             AND o.environment = s.environment
             AND o.import_id = s.import_id
             AND o.row_number = s.row_number
           CROSS JOIN LATERAL (
             -- The set is read once. As a join it was looked up by import alone while the
             -- statistics do not know the expired rows yet: all of them for each row.
             SELECT v_import.expired_count > 0 AND s.planned = 'held' AND s.row_number IN (
                      SELECT q.row_number
                        FROM public.imports_migration_held_rows AS q
                       WHERE q.tenant_id = v_import.tenant_id
                         AND q.environment = v_import.environment
                         AND q.import_id = v_import.id
                         AND q.plan_revision = v_import.plan_revision
                         AND q.state = 'expired') AS expired
           ) AS h
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL
                  OR (s.planned = ANY (v_planned)
                      AND CASE WHEN o.outcome = 'kept' THEN 'kept' WHEN h.expired THEN 'left_out' ELSE s.planned END = p_group))
             AND s.row_number > p_after_row
             AND (p_reason_code IS NULL OR s.reason_code = p_reason_code)
             AND (p_problem_code IS NULL
                  OR s.content -> 'problems' @> pg_catalog.jsonb_build_array(
                       pg_catalog.jsonb_build_object('code', p_problem_code)))
             AND (p_search IS NULL OR EXISTS (
               SELECT FROM pg_catalog.jsonb_array_elements(s.visible_cells) AS c (cell)
                WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)))
             AND (p_outcome IS NULL
                  OR o.outcome = p_outcome
                  OR (p_outcome = 'kept'
                      AND s.planned = 'kept'
                      AND NOT s.changes @> '[{"kept": false}]'::jsonb))
           ORDER BY s.row_number
           LIMIT least(greatest(p_limit, 1), 1000)
        ) AS page
        LEFT JOIN LATERAL (
          SELECT d.revision, d.actor_id
            FROM public.imports_migration_plan_decisions AS d
           WHERE d.tenant_id = page.tenant_id
             AND d.environment = page.environment
             AND d.import_id = page.import_id
             AND d.plan_revision = page.plan_revision
             AND d.row_number = page.row_number
           ORDER BY d.revision DESC
           LIMIT 1
        ) AS last ON true));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_records(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_group text, p_outcome text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_planned text[];
  v_records jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,
    CASE WHEN 'imports.prepare' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))
         THEN 'imports.prepare' ELSE 'imports.view' END);

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF v_import.plan_revision IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_outcome = 'awaiting_resume' THEN
    PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.run');

    IF v_import.status <> 'needs_attention' OR v_import.importing_stopped IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    IF NOT EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
         AND p.import_id = v_import.id AND p.revision = v_import.plan_revision
    ) OR NOT EXISTS (
      SELECT FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
         AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'rows_no_longer_kept');
    END IF;

    -- Both row numbers are primary keys. Read the outcome numbers once:
    -- without statistics a correlated anti-join can scan them for every row.
    -- The plan validates every option against fitted_record_ids. A decision
    -- requires sight of all candidates, even when the choice was Add as new.
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found', 'tenant_id', v_import.tenant_id,
      'left_out_fields', ARRAY(
        SELECT l.field_key FROM public.imports_migration_left_out_fields AS l
         WHERE l.tenant_id = v_import.tenant_id AND l.environment = v_import.environment
           AND l.import_id = v_import.id AND l.reason_code = 'confirmer_cannot_edit'
         ORDER BY l.field_key),
      'match_ids', ARRAY(
        SELECT pg_catalog.unnest(CASE WHEN s.decision IN ('add_as_new', 'use_match')
                                    THEN coalesce(s.fitted_record_ids, ARRAY[NULL::uuid])
                                    ELSE ARRAY[s.record_id] END)
          FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
           AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
           AND (s.record_id IS NOT NULL OR s.decision IN ('add_as_new', 'use_match'))
           AND (s.planned IN ('new', 'fill_in')
                OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
           AND s.row_number NOT IN (
             SELECT o.row_number FROM public.imports_migration_row_outcomes AS o
              WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
                AND o.import_id = v_import.id)));
  END IF;

  IF v_import.confirmed_at IS NULL AND p_outcome IS NULL AND p_group IS DISTINCT FROM '*' THEN
    SELECT coalesce(c.groups -> coalesce(p_group, '*'), '[]'::jsonb)
      INTO v_records
      FROM public.imports_migration_review_counts AS c
     WHERE c.tenant_id = v_import.tenant_id AND c.environment = v_import.environment
       AND c.import_id = v_import.id AND c.plan_revision = v_import.plan_revision
       AND c.revision = v_import.revision
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_staged_rows AS r
          WHERE r.tenant_id = c.tenant_id AND r.environment = c.environment
            AND r.import_id = c.import_id AND r.plan_revision = c.plan_revision
            AND r.position > v_import.row_count);

    IF v_records IS NOT NULL AND v_records <> 'null'::jsonb THEN
      -- The cache is only used before confirmation, when no row can have expired.
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'found', 'tenant_id', v_import.tenant_id, 'records', (
          SELECT coalesce(pg_catalog.jsonb_agg(r.item || '{"expired":false}'::jsonb ORDER BY r.n), '[]'::jsonb)
            FROM pg_catalog.jsonb_array_elements(v_records) WITH ORDINALITY AS r(item, n)));
    END IF;
  END IF;

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept']
                    WHEN p_group = 'left_out' AND v_import.expired_count > 0 THEN ARRAY['left_out', 'held']
                    ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id,
               'multiple', r.multiple,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'left_out_fields', r.left_out_fields,
               'excluded', r.excluded,
               'expired', r.expired,
               'address_from_service', r.address_from_service,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false) AS multiple,
                 s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, s.content ? 'excluded' AS excluded, f.address_from_service,
                 h.expired,
                 pg_catalog.count(*) AS found, pg_catalog.max(s.row_number) AS last_row
            FROM private.import_review_source AS s
            LEFT JOIN public.imports_migration_row_outcomes AS o
              ON o.tenant_id = s.tenant_id
             AND o.environment = s.environment
             AND o.import_id = s.import_id
             AND o.row_number = s.row_number
           CROSS JOIN LATERAL (
             -- The set is read once. As a join it was looked up by import alone while the
             -- statistics do not know the expired rows yet: all of them for each row.
             SELECT v_import.expired_count > 0 AND s.planned = 'held' AND s.row_number IN (
                      SELECT q.row_number
                        FROM public.imports_migration_held_rows AS q
                       WHERE q.tenant_id = v_import.tenant_id
                         AND q.environment = v_import.environment
                         AND q.import_id = v_import.id
                         AND q.plan_revision = v_import.plan_revision
                         AND q.state = 'expired') AS expired
           ) AS h
           CROSS JOIN LATERAL (
             SELECT coalesce((s.content ->> 'address_from_service')::boolean, false)
           ) AS f (address_from_service)
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL
                  OR (s.planned = ANY (v_planned)
                      AND CASE WHEN o.outcome = 'kept' THEN 'kept' WHEN h.expired THEN 'left_out' ELSE s.planned END = p_group))
             AND (p_outcome IS NULL
                  OR o.outcome = p_outcome
                  OR (p_outcome = 'kept'
                      AND s.planned = 'kept'
                      AND NOT s.changes @> '[{"kept": false}]'::jsonb))
           GROUP BY coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false), s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, f.address_from_service, s.content ? 'excluded',
                    h.expired
        ) AS r));
END;
$function$;

CREATE FUNCTION tenant_guard.expire_held_import_rows(p_tenant_id uuid, p_dispatch_request_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_rows integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'imports: between 1 and 1000 rows are left out at a time' USING ERRCODE = '22023';
  END IF;

  PERFORM r.id
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.product_area = 'imports-migration'
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant' USING ERRCODE = '42501';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.expired_count < i.held_count
     AND tenant_guard.import_review_ended(i, pg_catalog.clock_timestamp())
     AND EXISTS (
       SELECT FROM public.imports_migration_held_rows AS h
        WHERE h.tenant_id = i.tenant_id
          AND h.environment = i.environment
          AND h.import_id = i.id
          AND h.plan_revision = i.plan_revision
          AND h.state = 'held')
   ORDER BY coalesce(i.first_finished_at, i.finished_at), i.id
   LIMIT 1
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_due', 'tenant_id', p_tenant_id);
  END IF;

  -- Row numbers are unique within this locked plan. The last number in the
  -- batch bounds one update even when other holds have already been reviewed.
  WITH still_held AS (
    SELECT h.row_number
      FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id
       AND h.environment = v_import.environment
       AND h.import_id = v_import.id
       AND h.plan_revision = v_import.plan_revision
       AND h.state = 'held'
     ORDER BY h.row_number
     LIMIT p_limit
  )
  UPDATE public.imports_migration_held_rows AS h
     SET state = 'expired'
   WHERE h.tenant_id = v_import.tenant_id
     AND h.environment = v_import.environment
     AND h.import_id = v_import.id
     AND h.plan_revision = v_import.plan_revision
     AND h.state = 'held'
     AND h.row_number <= (SELECT pg_catalog.max(s.row_number) FROM still_held AS s);
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  UPDATE public.imports_migration_imports AS i
     SET expired_count = i.expired_count + v_rows
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'expired', 'tenant_id', v_import.tenant_id, 'import_id', v_import.id, 'rows', v_rows);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.expire_held_import_rows(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.expire_held_import_rows(uuid, uuid, integer) TO service_role;
COMMENT ON FUNCTION tenant_guard.expire_held_import_rows(uuid, uuid, integer) IS
  'Leaves out held rows that nobody reviewed in time (AL-2579). tenant_guard grants: UPDATE on public.imports_migration_held_rows';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.expire_held_import_rows(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.expire_held_import_rows(v_tenant, p_dispatch_request_id, p_limit);
END;
$function$;
ALTER FUNCTION public.expire_held_import_rows(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.expire_held_import_rows(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.expire_held_import_rows(uuid, uuid, integer) TO service_role;

COMMIT;
