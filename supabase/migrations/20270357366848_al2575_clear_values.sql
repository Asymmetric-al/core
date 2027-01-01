-- LOCK-REVIEWED: issue=AL-2575 People import is not active. New columns start empty. Both checks are NOT VALID.
-- AL-2575 (P30-E10, part C3). Phase 30: one column of a People import can clear its field for the
-- people of the file who have a value there. Each Clear is counted and confirmed on its own.
--
-- 1. public.imports_migration_imports.column_clears: the columns that clear their field, as a list
--    of {column, field}. It stands beside column_modes: a Clear is no choice of how a cell is used,
--    and an empty cell never clears anything. While a column is in the list no cell of it is read.
--    An entry counts only while the confirmed Columns step gives the same field to the same column.
--    Confirm freezes the list with the rest of the import.
-- 2. public.imports_migration_import_steps.clear_choice: what a person did with a Clear (add,
--    confirm, take_back), for which plan, column and field, and with confirm for how many values.
--    The step is columns_confirmed, as for a mode, so it moves the 14 days of a draft and the rule
--    of deletion stays as it is.
-- 3. tenant_guard.set_data_import_column_clear is the only writer of both. Adding and confirming
--    need imports.clear_values beside the right to prepare, taking back needs the right to prepare.
--    Adding and taking back ask for a new check. Confirming takes only the number of the last check.
--    Which fields can be cleared is known to their owner, so the API, the check and the worker
--    decide that. The database itself refuses a restriction.
-- 4. tenant_guard.import_clears_confirmed gives the Clears that are confirmed for the current plan:
--    the newest step of the field must be a confirmation. A new check, a Clear that was taken back
--    and one that was added again have none. A change to the people counted for a field ends its
--    confirmation even if the number or the people later return to what they were.
-- 5. import_plan_needs asks for imports.clear_values when the plan clears a field, so Confirm,
--    Resume and each worker step ask for it. confirm_data_import and resume_data_import name the
--    first right that is missing. Confirm also refuses while a Clear has no confirmation for the
--    number that is stored. A Clear of a field that is left out, or of no value, needs none.
-- 6. count_writable_import_people counts the people whose value a row clears, as "clears" in the
--    result. A row that only clears fields that are left out writes nothing.
-- 7. read_data_import gives the numbers and the confirmations to people who prepare or run, until
--    Confirm. count_data_import_people gives no number after Confirm.
-- 8. read_import_plan_chunk hands the check the list. read_import_chunk hands the worker the mark
--    of a Clear on each change and the confirmations. mapped_fields names the cleared fields, and
--    a cleared field that was lost on the way is recorded like any other.
-- 9. import_history names the three actions. read_data_import_plan compares the saved field
--    of a Clear with the mapping while keeping the file cells out of the plan.
-- 10. private.guard_imports_migration_import takes the counts of the last check along when a step of a
--    Clear raises the revision, as it does for a corrected cell: no row moves. So no such step reads
--    all rows again.
--
-- Lock order, as before: the organization, the assignment, the own import.
-- Locks of this file: ALTER TABLE takes ACCESS EXCLUSIVE on imports and steps until COMMIT, and waits
-- at most five seconds. The field policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at ADD COLUMN column_clears (42701) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.set_data_import_column_clear(uuid, uuid, uuid, integer, integer, integer, text, integer)') IS NOT NULL;
-- Down: rollback_20270357366848_al2575_clear_values.sql, only before the first Clear.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN column_clears jsonb,
  ADD CONSTRAINT imports_migration_imports_column_clears_check
    CHECK (column_clears IS NULL OR pg_catalog.jsonb_typeof(column_clears) = 'array') NOT VALID;

ALTER TABLE public.imports_migration_import_steps
  ADD COLUMN clear_choice jsonb,
  ADD CONSTRAINT imports_migration_step_clear_choice_check
    CHECK (clear_choice IS NULL OR (step = 'columns_confirmed' AND column_mode_choice IS NULL
      AND pg_catalog.jsonb_typeof(clear_choice) = 'object')) NOT VALID;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT f.record_type, f.field_key, s.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM (VALUES ('imports_migration_imports', 'column_clears'),
               ('imports_migration_import_steps', 'clear_choice')) AS f(record_type, field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.import_clears_confirmed(p_import public.imports_migration_imports)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT coalesce(pg_catalog.jsonb_object_agg(n.choice ->> 'field', pg_catalog.jsonb_build_object(
           'values', n.choice -> 'values', 'operation_id', n.operation_id,
           -- A decision about one row can free another row at its address. Use the last change
           -- to the people counted for this field. After Confirm the decisions are frozen.
           'matches_changed', p_import.confirmed_at IS NULL AND NOT EXISTS (
             SELECT FROM public.imports_migration_review_counts AS c
              WHERE c.tenant_id = p_import.tenant_id AND c.environment = p_import.environment
                AND c.import_id = p_import.id AND c.plan_revision = p_import.plan_revision
                AND c.revision = p_import.revision
                AND c.people #>> ARRAY['clear_targets', n.choice ->> 'field', 'fingerprint'] IS NOT NULL
                AND (c.people #>> ARRAY['clear_targets', n.choice ->> 'field', 'revision'])::integer
                    <= n.revision))), '{}'::jsonb)
    FROM (
      -- The newest step of a field decides. A Clear that was taken back is no longer confirmed.
      SELECT DISTINCT ON (s.clear_choice ->> 'field') s.clear_choice AS choice, s.operation_id, s.revision
        FROM public.imports_migration_import_steps AS s
       WHERE s.tenant_id = p_import.tenant_id
         AND s.environment = p_import.environment
         AND s.import_id = p_import.id
         AND s.clear_choice -> 'planRevision' = pg_catalog.to_jsonb(p_import.plan_revision)
       ORDER BY s.clear_choice ->> 'field', s.revision DESC) AS n
   WHERE n.choice ->> 'action' = 'confirm';
$function$;
ALTER FUNCTION tenant_guard.import_clears_confirmed(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_clears_confirmed(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_clears_confirmed(public.imports_migration_imports) TO tenant_guard;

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
    'expired_count', 'reviewed_count', 'review_left_out_count'];
  v_resume text[] := ARRAY['status', 'revision', 'finished_at', 'updated_at', 'resumed_by',
    'acting_profile_id', 'acting_assignment_id', 'resume_first_chunk', 'resume_chunk_shift',
    'importing_stopped', 'look_up_requested', 'part_saved', 'filing_given_up', 'filing_stopped',
    'no_result_count', 'partly_saved_count'];
  v_when_finished text[] := ARRAY['name', 'file_name', 'filing_given_up', 'filing_stopped', 'expired_count',
    'reviewed_count', 'review_left_out_count'];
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

  -- These counts only follow the stored reviews. The command that starts a review asks for its date.
  IF (NEW.reviewed_count, NEW.review_left_out_count)
     IS DISTINCT FROM (OLD.reviewed_count, OLD.review_left_out_count)
     AND (NEW.reviewed_count < OLD.reviewed_count
          OR NEW.review_left_out_count < OLD.review_left_out_count
          OR (NEW.reviewed_count, NEW.review_left_out_count) <> (
            SELECT pg_catalog.count(*), pg_catalog.count(*) FILTER (WHERE r.outcome = 'left_out')
              FROM public.imports_migration_held_reviews AS r
             WHERE r.tenant_id = NEW.tenant_id
               AND r.environment = NEW.environment
               AND r.import_id = NEW.id
               AND r.plan_revision = NEW.plan_revision))
  THEN
    RAISE EXCEPTION 'imports_migration_reviewed_rows_are_miscounted' USING ERRCODE = '23514';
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

  -- Taking the mapping away ends its Clears. An edit of the same file keeps only
  -- choices whose column and field still agree with the new mapping.
  IF OLD.column_clears IS NOT NULL AND NEW.mapping_version IS DISTINCT FROM OLD.mapping_version THEN
    SELECT pg_catalog.jsonb_agg(k.item ORDER BY k.place)
      INTO NEW.column_clears
      FROM public.imports_migration_mapping_versions AS m
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(OLD.column_clears) WITH ORDINALITY AS k (item, place)
     WHERE m.tenant_id = NEW.tenant_id AND m.environment = NEW.environment AND m.import_id = NEW.id
       AND m.version = NEW.mapping_version AND OLD.mapping_version IS NOT NULL
       AND EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(m.columns) AS c (item)
          WHERE c.item -> 'column' = k.item -> 'column' AND c.item -> 'field' = k.item -> 'field');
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
         || coalesce((SELECT pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                               'replaces', c.people -> 'replaces', 'clears', c.people -> 'clears'))
                        FROM public.imports_migration_review_counts AS c
                       WHERE c.tenant_id = OLD.tenant_id AND c.environment = OLD.environment AND c.import_id = OLD.id
                         AND c.plan_revision = OLD.plan_revision), '{}'::jsonb)
  END;

  -- A corrected cell and a step of a Clear wait for the next check and move no row. Only the
  -- command that wrote such an edit or step at this revision takes the last counts with it.
  IF NEW.plan_revision = OLD.plan_revision AND NEW.confirmed_at IS NULL AND NEW.revision <> OLD.revision
     AND (EXISTS (
       SELECT FROM public.imports_migration_plan_edits AS e
        WHERE e.tenant_id = NEW.tenant_id AND e.environment = NEW.environment AND e.import_id = NEW.id
          AND e.plan_revision = NEW.plan_revision AND e.revision = NEW.revision AND e.column_number > 0)
          OR EXISTS (
       SELECT FROM public.imports_migration_import_steps AS s
        WHERE s.tenant_id = NEW.tenant_id AND s.environment = NEW.environment AND s.import_id = NEW.id
          AND s.revision = NEW.revision AND s.clear_choice IS NOT NULL)) THEN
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
                      'left_out_fields', NULL, 'address_open', b.address_open, 'related', b.related, 'set_records', NULL,
                      'excluded', b.excluded, 'address_from_service', b.from_service,
                      'rows', b.found, 'last_row', b.last_row)) END AS records
          FROM (
            SELECT r.planned, coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false) AS multiple,
                   r.address_role IS NOT DISTINCT FROM 'open' AS address_open, r.related_row IS NOT NULL AS related,
                   r.reason_code, r.refused_choice, r.content ? 'excluded' AS excluded,
                   coalesce((r.content ->> 'address_from_service')::boolean, false) AS from_service,
                   pg_catalog.bool_or(r.record_id IS NOT NULL OR r.left_out_fields IS NOT NULL
                      OR (linked.any_match AND (r.address_role IS NOT NULL OR r.related_row IS NOT NULL))) AS matched,
                   pg_catalog.count(*) AS found, pg_catalog.max(r.row_number) AS last_row
              FROM public.imports_migration_staged_rows AS r
             CROSS JOIN (SELECT EXISTS (
               SELECT FROM public.imports_migration_staged_rows AS m WHERE m.tenant_id = NEW.tenant_id AND m.environment = NEW.environment
                  AND m.import_id = NEW.id AND m.plan_revision = NEW.plan_revision AND m.record_id IS NOT NULL) AS any_match) AS linked
             WHERE r.tenant_id = NEW.tenant_id AND r.environment = NEW.environment
               AND r.import_id = NEW.id AND r.plan_revision = NEW.plan_revision
             GROUP BY GROUPING SETS ((r.planned), ()), coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false),
                      r.reason_code, r.refused_choice, (r.address_role IS NOT DISTINCT FROM 'open'), (r.related_row IS NOT NULL),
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

CREATE OR REPLACE FUNCTION tenant_guard.import_plan_needs(p_content jsonb)
 RETURNS jsonb
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT '[{"key": "imports.run"}]'::jsonb
    || CASE WHEN coalesce(p_content #> '{use,replace}', '[]'::jsonb) <> '[]'::jsonb
            THEN '[{"key": "imports.replace_values"}]'::jsonb ELSE '[]'::jsonb END
    || CASE WHEN coalesce(p_content #> '{use,clear}', '[]'::jsonb) <> '[]'::jsonb
            THEN '[{"key": "imports.clear_values"}]'::jsonb ELSE '[]'::jsonb END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.count_writable_import_people(p_import public.imports_migration_imports, p_left_out_fields text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
  WITH plan AS MATERIALIZED (
    SELECT tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) - p_left_out_fields AS emails,
           ARRAY(SELECT pg_catalog.jsonb_array_elements_text(
                   tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) - p_left_out_fields)) AS email_keys,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['restriction']) AS restrictions,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_id']) AS households,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_person']) AS seconds,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['source_id']) ?| p_left_out_fields AS lacks_source,
           tenant_guard.import_fields_of_kinds(
             p.content::jsonb, ARRAY['makes_current', 'makes_primary', 'restriction', 'source_id']) AS not_alone,
           p.content::jsonb -> 'requiredFields' AS required,
           NULLIF(p.content::jsonb #> '{use,replace}', '[]'::jsonb) AS replaced,
           NULLIF(p.content::jsonb #> '{use,clear}', '[]'::jsonb) AS cleared,
           coalesce(p.content::jsonb #> '{use,clear}' ?| p_left_out_fields, false) AS leaves_out_clear,
           -- What each path below compares with is the same for every row, so it is put together once.
           pg_catalog.jsonb_build_object(
             'emails', tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) - p_left_out_fields) AS looks_at,
           pg_catalog.jsonb_build_object('out', pg_catalog.to_jsonb(p_left_out_fields)) AS leaves_out,
           pg_catalog.jsonb_build_object(
             'out', pg_catalog.to_jsonb(p_left_out_fields)
                    || tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_id'])) AS leaves_out_alone
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = p_import.tenant_id
       AND p.environment = p_import.environment
       AND p.import_id = p_import.id
       AND p.revision = p_import.plan_revision
  ), every_row AS MATERIALIZED (
    SELECT r.row_number, r.planned, r.record_id, r.address_role, r.address_basis, r.relation, r.related_row,
           CASE WHEN plan.emails <> '[]'::jsonb THEN (
             -- Printable non-space ASCII survives both normalizations unchanged.
             SELECT CASE WHEN m.raw_email IS NULL THEN NULL
                         WHEN m.raw_email COLLATE "C" ~ '^[!-~]+$' THEN pg_catalog.lower(m.raw_email)
                         ELSE public.normalize_email(private.normalize_safety_text(m.raw_email)) END
               FROM (
                 SELECT CASE WHEN r.planned = 'new' THEN (
                          SELECT e.item ->> 'value'
                            FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') WITH ORDINALITY AS e (item, place)
                           WHERE plan.emails ? (e.item ->> 'field')
                           ORDER BY e.place
                           LIMIT 1)
                        WHEN found.fields ?| plan.email_keys THEN
                          pg_catalog.jsonb_path_query_first(
                            r.changes, '$[*] ? (@.kept == false && @.field == $emails[*])',
                            plan.looks_at) ->> 'result' END AS raw_email
                 OFFSET 0) AS m)
           END AS email,
           CASE WHEN NOT plan.lacks_source THEN r.file_source_id END AS file_source_id,
           (pg_catalog.cardinality(p_left_out_fields) = 0
            -- Most people keep at least one change. That is known sooner than which fields the row names.
            OR (r.planned <> 'new'
                AND NOT coalesce(r.content -> 'restrictions',
                                 tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND coalesce(pg_catalog.jsonb_path_exists(
                      r.changes, '$[*] ? (@.kept == false && !(@.field == $out[*]))',
                      CASE WHEN family.alone THEN plan.leaves_out_alone ELSE plan.leaves_out END), false))
            OR (NOT pg_catalog.jsonb_path_query_array(r.content, '$.effects[*].field') ?| p_left_out_fields
                -- A cleared field is no effect of the row. A row that only clears such fields writes nothing.
                AND (r.planned = 'new' OR NOT plan.leaves_out_clear
                     OR coalesce(pg_catalog.jsonb_path_exists(
                          r.changes, '$[*] ? (@.kept == false && !(@.field == $out[*]))',
                          plan.leaves_out), false)))
            OR (r.planned = 'new'
                AND NOT coalesce(r.content -> 'restrictions',
                                 tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND NOT EXISTS (
                      SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                       WHERE e.item ->> 'field' = ANY (p_left_out_fields)
                         AND plan.required ? (e.item ->> 'field'))
                AND (pg_catalog.jsonb_array_length(coalesce(r.content -> 'restrictions',
                       tenant_guard.import_row_restrictions(r.content, plan.restrictions))) > 0
                     OR EXISTS (
                       SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                        WHERE NOT (e.item ->> 'field' = ANY (p_left_out_fields))
                          AND NOT plan.not_alone ? (e.item ->> 'field')
                          AND NOT (family.alone AND plan.households ? (e.item ->> 'field')))))) AS is_writable,
           CASE WHEN plan.replaced IS NOT NULL OR plan.cleared IS NOT NULL THEN found.fields END AS marked_fields
      FROM public.imports_migration_staged_rows AS r
     CROSS JOIN plan
     CROSS JOIN LATERAL (
       -- The changes of a row are long, so they are read once for the address and the marked fields.
       SELECT CASE WHEN r.planned <> 'new'
                        AND (plan.replaced IS NOT NULL OR plan.cleared IS NOT NULL OR plan.emails <> '[]'::jsonb)
                   THEN pg_catalog.jsonb_path_query_array(
                r.changes,
                '$[*] ? (@.kept == false && (@.replaces == true || @.clears == true || @.field == $emails[*])).field',
                plan.looks_at) END AS fields
       OFFSET 0) AS found
     CROSS JOIN LATERAL (
       SELECT r.household_key IS NOT NULL
          AND pg_catalog.cardinality(p_left_out_fields) > 0
          AND NOT EXISTS (
            SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
             WHERE plan.seconds ? (e.item ->> 'field')
               AND NOT (e.item ->> 'field' = ANY (p_left_out_fields)))
          AND NOT EXISTS (
            SELECT FROM public.imports_migration_staged_rows AS h
             WHERE h.tenant_id = r.tenant_id
               AND h.environment = r.environment
               AND h.import_id = r.import_id
               AND h.plan_revision = r.plan_revision
               AND h.household_key = r.household_key
               AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')
               AND h.row_number <> r.row_number
               AND (h.planned = 'new' OR r.planned = 'new' OR h.record_id IS DISTINCT FROM r.record_id))
     ) AS family (alone)
     WHERE r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
       AND r.plan_revision = p_import.plan_revision
       AND (r.planned IN ('new', 'fill_in')
            OR (r.planned = 'kept' AND r.changes @> '[{"kept": false}]'::jsonb))
  ), added_rows AS MATERIALIZED (
    SELECT pg_catalog.array_agg(e.row_number ORDER BY e.row_number) AS rows
      FROM every_row AS e WHERE e.planned = 'new' AND e.is_writable
  ), ranked AS (
    SELECT e.*, root.earlier, pg_catalog.min(e.row_number) OVER (PARTITION BY root.earlier) AS first_repeat
      FROM every_row AS e
     CROSS JOIN LATERAL (
       SELECT CASE WHEN e.planned = 'new'
                        AND ((e.relation = 'same_source_id' AND e.file_source_id IS NOT NULL)
                          OR (e.relation = 'same_person' AND e.email IS NOT NULL))
                   THEN e.related_row END AS earlier) AS root
     WHERE e.is_writable
  ), planned AS MATERIALIZED (
    SELECT r.row_number, r.planned, r.record_id, r.file_source_id, r.marked_fields,
           CASE WHEN r.address_role IS DISTINCT FROM 'shares' OR r.address_basis = 'in_asym' THEN r.email END AS email
      FROM ranked AS r CROSS JOIN added_rows AS a
     WHERE r.earlier IS NULL OR (r.row_number = r.first_repeat AND
           a.rows[pg_catalog.width_bucket(r.earlier, a.rows)] IS DISTINCT FROM r.earlier)
  ), additions AS (
    -- One person holds an address, and one person is bound to a source ID. So a row adds nobody when an
    -- earlier row added somebody with its address or its ID. With two IDs at one address nobody can tell:
    -- the rules let two people of one file come in, and the address has one holder.
    SELECT f.is_first,
           (f.email IS NOT NULL AND pg_catalog.bool_or(f.is_first) OVER (PARTITION BY f.email)
            AND (f.file_source_id IS NULL OR f.id_of_first IS NULL OR f.file_source_id = f.id_of_first))
           OR (f.file_source_id IS NOT NULL AND pg_catalog.bool_or(f.is_first) OVER (PARTITION BY f.file_source_id)) AS is_known
      FROM (
        SELECT p.email, p.file_source_id,
               pg_catalog.first_value(p.file_source_id) OVER (PARTITION BY p.email ORDER BY p.row_number) AS id_of_first,
               (p.email IS NULL
                OR pg_catalog.row_number() OVER (PARTITION BY p.email ORDER BY p.row_number) = 1)
               AND (p.file_source_id IS NULL
                    OR pg_catalog.row_number() OVER (PARTITION BY p.file_source_id ORDER BY p.row_number) = 1) AS is_first
          FROM planned AS p
         WHERE p.planned = 'new') AS f
  ), sets AS MATERIALIZED (
    -- Each person counts once, even with several rows. People with the same fields
    -- share a set, so their list of fields only needs to be opened once.
    SELECT (pg_catalog.row_number() OVER ())::integer AS set_id, o.of_rows, pg_catalog.count(*) AS people,
           pg_catalog.array_agg(o.record_id) FILTER (
             WHERE (SELECT plan.cleared IS NOT NULL FROM plan)
               AND pg_catalog.cardinality(p_left_out_fields) = 0 AND p_import.confirmed_at IS NULL) AS ids
      FROM (
        SELECT d.record_id, pg_catalog.array_agg(d.marked_fields) AS of_rows
          FROM planned AS d
         WHERE d.marked_fields <> '[]'::jsonb
         GROUP BY d.record_id) AS o
     GROUP BY o.of_rows
  ), marked AS MATERIALIZED (
    SELECT f.field, coalesce(n.people, 0) AS people, n.set_ids
      FROM plan
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(
             coalesce(plan.replaced, '[]'::jsonb) || coalesce(plan.cleared, '[]'::jsonb)) AS f (field)
      LEFT JOIN (
        SELECT e.field, pg_catalog.sum(p.people)::bigint AS people,
               pg_catalog.array_agg(p.set_id) FILTER (WHERE p.ids IS NOT NULL) AS set_ids
          FROM sets AS p
         CROSS JOIN LATERAL (
           SELECT DISTINCT k.field
             FROM pg_catalog.unnest(p.of_rows) AS r (fields)
            CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(r.fields) AS k (field)) AS e
         GROUP BY e.field) AS n ON n.field = f.field
     WHERE NOT (f.field = ANY (p_left_out_fields))
  ), targets AS MATERIALIZED (
    -- These set numbers only group fields in this query. A decision can split a set
    -- without changing who loses a particular field. Compare only the sorted UUIDs.
    SELECT m.set_ids, (
             SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.string_agg(
                      pg_catalog.uuid_send(t.person), ''::bytea ORDER BY t.person)), 'hex')
               FROM pg_catalog.unnest(m.set_ids) AS pick (set_id)
               JOIN sets AS s ON s.set_id = pick.set_id
              CROSS JOIN LATERAL pg_catalog.unnest(s.ids) AS t (person)) AS fingerprint
      FROM (SELECT DISTINCT k.set_ids FROM marked AS k CROSS JOIN plan
             WHERE k.set_ids IS NOT NULL AND plan.cleared ? k.field) AS m
  ), clears AS (
    SELECT k.field, k.people, t.fingerprint,
           CASE WHEN c.people #>> ARRAY['clear_targets', k.field, 'fingerprint'] = t.fingerprint
                THEN c.people #> ARRAY['clear_targets', k.field, 'revision']
                ELSE pg_catalog.to_jsonb(p_import.revision) END AS changed_at
      FROM marked AS k CROSS JOIN plan
      LEFT JOIN targets AS t ON t.set_ids = k.set_ids
      LEFT JOIN public.imports_migration_review_counts AS c
        ON c.tenant_id = p_import.tenant_id AND c.environment = p_import.environment
       AND c.import_id = p_import.id AND c.plan_revision = p_import.plan_revision
       AND c.revision BETWEEN p_import.revision - 1 AND p_import.revision
     WHERE plan.cleared ? k.field
  )
  SELECT pg_catalog.jsonb_build_object(
    'not_writable', (SELECT pg_catalog.count(*) FROM every_row AS e WHERE NOT e.is_writable))
    || CASE WHEN EXISTS (
         SELECT FROM planned AS d
          WHERE d.file_source_id IS NOT NULL
          GROUP BY d.file_source_id
         HAVING pg_catalog.count(DISTINCT CASE WHEN d.planned = 'new' THEN 'new' ELSE d.record_id::text END) > 1)
       THEN '{"source_conflict":true,"new":0,"updates":0}'::jsonb
       ELSE pg_catalog.jsonb_build_object(
         'new', (SELECT pg_catalog.count(*) FROM additions AS a WHERE a.is_first),
         'updates', (SELECT pg_catalog.count(DISTINCT d.record_id) FROM planned AS d WHERE d.planned <> 'new'))
         -- No number when it depends on more than the order of the rows: an address that a known person
         -- gets as well, or a row that repeats one which may not come in itself.
         || CASE WHEN EXISTS (SELECT FROM additions AS a WHERE NOT a.is_first AND NOT a.is_known)
              OR EXISTS (
                SELECT FROM planned AS d
                 WHERE d.email IS NOT NULL
                 GROUP BY d.email
                HAVING pg_catalog.bool_or(d.planned <> 'new')
                   AND pg_catalog.count(DISTINCT CASE WHEN d.planned = 'new' THEN 'new' ELSE d.record_id::text END) > 1)
            THEN '{"uncertain":true}'::jsonb ELSE '{}'::jsonb END
       END
    || coalesce((
         SELECT CASE WHEN plan.replaced IS NOT NULL THEN pg_catalog.jsonb_build_object(
                       'replaces', coalesce((SELECT pg_catalog.jsonb_object_agg(k.field, k.people)
                                              FROM marked AS k WHERE plan.replaced ? k.field), '{}'::jsonb))
                     ELSE '{}'::jsonb END
             || CASE WHEN plan.cleared IS NOT NULL THEN (
                       SELECT pg_catalog.jsonb_build_object(
                         'clears', coalesce(pg_catalog.jsonb_object_agg(k.field, k.people), '{}'::jsonb),
                         'clear_targets', coalesce(pg_catalog.jsonb_object_agg(k.field, pg_catalog.jsonb_build_object(
                           'fingerprint', k.fingerprint, 'revision', k.changed_at)), '{}'::jsonb))
                         FROM clears AS k)
                     ELSE '{}'::jsonb END
           FROM plan), '{}'::jsonb);
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.import_history(p_import public.imports_migration_imports, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH snap AS (
    SELECT s.prior_history_kinds AS kinds
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
       AND s.prior_history_kinds IS NOT NULL
     ORDER BY s.revision DESC
     LIMIT 1
  ), done AS (
    SELECT s.revision, s.actor_id, s.recorded_at,
           coalesce(
             s.history_kind,
             (SELECT snap.kinds ->> s.revision::text FROM snap),
             CASE
               WHEN s.step = 'rows_decided' AND s.revision IN (
                 SELECT e.revision
                   FROM public.imports_migration_plan_edits AS e
                  WHERE e.tenant_id = p_import.tenant_id
                    AND e.environment = p_import.environment
                    AND e.import_id = p_import.id
                    AND e.edit_kind <> 'exclude') THEN 'rows_corrected'
               WHEN s.step = 'file_recorded' AND NOT EXISTS (
                 SELECT FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = s.tenant_id
                    AND u.environment = s.environment
                    AND u.operation_id = s.operation_id) AND EXISTS (
                 SELECT FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = p_import.tenant_id
                    AND u.environment = p_import.environment
                    AND u.id = p_import.file_id) THEN 'file_read_again'
               WHEN s.clear_choice IS NOT NULL THEN 'clear_' || (s.clear_choice ->> 'action')
               ELSE s.step END) AS kind
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
    UNION ALL
    SELECT p_import.revision, p_import.checking_actor_id, p_import.checking_started_at, 'check_asked'
     WHERE p_import.checking_started_at IS NOT NULL
    UNION ALL
    -- A discarded draft keeps no open check. Its last step says who had asked for one.
    SELECT s.revision - 1, s.check_asked_by, s.check_asked_at, 'check_asked'
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
       AND s.check_asked_at IS NOT NULL
    UNION ALL
    -- One line for each reviewer, decision and revision: reviewers who take turns push no line out.
    SELECT r.import_revision, r.actor_id, pg_catalog.max(r.reviewed_at),
           CASE r.decision WHEN 'leave_out' THEN 'held_rows_left_out' ELSE 'held_rows_brought_in' END
      FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
     GROUP BY r.import_revision, r.actor_id, r.decision
  ), runs AS (
    SELECT d.*,
           pg_catalog.row_number() OVER (ORDER BY d.revision, d.recorded_at)
           - pg_catalog.row_number() OVER (PARTITION BY d.kind, d.actor_id ORDER BY d.revision, d.recorded_at) AS run
      FROM done AS d
  ), newest AS (
    (SELECT r.kind, r.actor_id,
            pg_catalog.min(r.recorded_at) AS first_at,
            pg_catalog.max(r.recorded_at) AS last_at,
            pg_catalog.max(r.revision) AS revision
       FROM runs AS r
      GROUP BY r.kind, r.actor_id, r.run
      ORDER BY pg_catalog.max(r.revision) DESC, pg_catalog.max(r.recorded_at) DESC
      LIMIT 200)
    UNION ALL
    -- A download changes nothing, so it has a limit of its own and pushes no step out. One line for each
    -- person, kind of download and revision.
    (SELECT a.activity, a.actor_id,
            pg_catalog.min(a.recorded_at),
            pg_catalog.max(a.recorded_at),
            a.import_revision
       FROM public.imports_migration_import_activity AS a
      WHERE a.tenant_id = p_import.tenant_id
        AND a.environment = p_import.environment
        AND a.import_id = p_import.id
        AND a.activity IN ('rows_downloaded', 'results_downloaded')
      GROUP BY a.import_revision, a.actor_id, a.activity
      ORDER BY a.import_revision DESC, pg_catalog.max(a.recorded_at) DESC
      LIMIT 20)
  )
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', n.kind, 'name', p.name, 'yours', n.actor_id IS NOT DISTINCT FROM p_viewer,
             'first_at', n.first_at, 'last_at', n.last_at, 'revision', n.revision)
           ORDER BY n.revision, n.last_at), '[]'::jsonb)
    FROM newest AS n
    LEFT JOIN (
      SELECT a.actor_id, CASE WHEN a.actor_id IS NOT NULL THEN tenant_guard.import_person_name(p_import.tenant_id, a.actor_id) END AS name
        FROM (SELECT DISTINCT m.actor_id FROM newest AS m) AS a
    ) AS p ON p.actor_id IS NOT DISTINCT FROM n.actor_id;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_data_import_column_clear(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_plan_revision integer, p_column integer, p_action text, p_values integer)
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
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_columns jsonb;
  v_chosen jsonb;
  v_choice jsonb;
  v_clears jsonb;
  v_is_on boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (CASE p_action WHEN 'confirm' THEN p_values > 0
                    WHEN 'add' THEN p_values IS NULL
                    WHEN 'take_back' THEN p_values IS NULL END) IS NOT TRUE THEN
    RAISE EXCEPTION 'column_clear_is_not_known' USING ERRCODE = '22023';
  END IF;

  -- Before the import is read, so the answer tells nothing about an ID of somebody else.
  IF p_action <> 'take_back'
     AND ('imports.clear_values' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'clear_not_held');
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
    IF (v_step.import_id, v_step.actor_id, v_step.step, v_step.revision - 1)
       IS DISTINCT FROM (v_import.id, v_ctx.actor_id, 'columns_confirmed'::text, p_expected_revision)
       OR v_step.clear_choice - 'field' IS DISTINCT FROM pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
            'planRevision', p_plan_revision, 'column', p_column, 'action', p_action, 'values', p_values)) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  SELECT m.columns
    INTO v_columns
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id
     AND m.environment = v_import.environment
     AND m.import_id = v_import.id
     AND m.version = v_import.mapping_version
     AND m.confirmed;

  SELECT c.item
    INTO v_chosen
    FROM pg_catalog.jsonb_array_elements(v_columns) AS c (item)
   WHERE (c.item ->> 'column')::integer = p_column
     AND c.item ->> 'field' IS NOT NULL;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL OR v_import.status = 'discarded'
     OR v_import.checking_revision IS NOT NULL
     OR v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision
     OR v_chosen IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_action <> 'take_back' AND v_chosen ->> 'restrictionField' IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'column_cannot_clear');
  END IF;

  SELECT coalesce(pg_catalog.jsonb_agg(o.item ORDER BY (o.item ->> 'column')::integer), '[]'::jsonb)
    INTO v_clears
    FROM pg_catalog.jsonb_array_elements(coalesce(v_import.column_clears, '[]'::jsonb)) AS o (item)
   WHERE EXISTS (
     SELECT FROM pg_catalog.jsonb_array_elements(v_columns) AS c (item)
      WHERE c.item -> 'column' = o.item -> 'column'
        AND c.item -> 'field' = o.item -> 'field');

  v_is_on := EXISTS (
    SELECT FROM pg_catalog.jsonb_array_elements(v_clears) AS k (item)
     WHERE (k.item ->> 'column')::integer = p_column);

  -- The number must be the one that the last check stored for exactly these columns.
  IF p_action = 'confirm'
     AND (NOT v_is_on OR v_import.edited_plan_revision IS NOT DISTINCT FROM v_import.plan_revision
          OR tenant_guard.count_import_people(v_import) #> ARRAY['clears', v_chosen ->> 'field']
             IS DISTINCT FROM pg_catalog.to_jsonb(p_values)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF (CASE p_action WHEN 'add' THEN v_is_on
                    WHEN 'take_back' THEN NOT v_is_on
                    ELSE (tenant_guard.import_clears_confirmed(v_import)
                          -> (v_chosen ->> 'field') @> pg_catalog.jsonb_build_object(
                            'values', p_values, 'matches_changed', false)) IS TRUE END) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  v_choice := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'planRevision', p_plan_revision, 'column', p_column, 'field', v_chosen -> 'field',
    'action', p_action, 'values', p_values));

  -- One column clears a field, so another column of the same field gives its Clear up.
  SELECT coalesce(pg_catalog.jsonb_agg(o.item ORDER BY (o.item ->> 'column')::integer), '[]'::jsonb)
    INTO v_clears
    FROM (
      SELECT k.item FROM pg_catalog.jsonb_array_elements(v_clears) AS k (item)
       WHERE (k.item ->> 'column')::integer <> p_column
         AND k.item -> 'field' <> v_chosen -> 'field'
      UNION ALL
      SELECT pg_catalog.jsonb_build_object('column', p_column, 'field', v_chosen -> 'field')
       WHERE p_action = 'add') AS o (item);

  -- The step comes first: the guard of the import takes the counts along for the revision it names.
  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class, clear_choice
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision + 1, p_operation_id,
    'columns_confirmed', v_ctx.actor_id, 'run_evidence', v_choice
  );

  UPDATE public.imports_migration_imports AS i
     SET column_clears = CASE WHEN p_action = 'confirm' THEN i.column_clears ELSE NULLIF(v_clears, '[]'::jsonb) END,
         edited_plan_revision = CASE WHEN p_action = 'confirm' THEN i.edited_plan_revision ELSE i.plan_revision END,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.set_data_import_column_clear(uuid, uuid, uuid, integer, integer, integer, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_data_import_column_clear(uuid, uuid, uuid, integer, integer, integer, text, integer)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.count_data_import_people(p_tenant_id uuid, p_import_id uuid, p_left_out_fields jsonb)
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

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the fields to leave out are not a list' USING ERRCODE = '22023';
  END IF;

  IF p_left_out_fields <> '[]'::jsonb
     AND (authz.assignment_capabilities(v_ctx.assignment_id) && ARRAY['imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the selected assignment does not hold the capability this command requires'
      USING ERRCODE = '42501';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'people', tenant_guard.count_writable_import_people(v_import, ARRAY(
      SELECT f.field_key FROM pg_catalog.jsonb_array_elements_text(p_left_out_fields) AS f (field_key)))
      - 'clear_targets'
      -- After Confirm a number of the whole file would tell how many values the people hold whom
      -- the confirmer couldn't see.
      - CASE WHEN v_import.confirmed_at IS NULL
                  AND (authz.assignment_capabilities(v_ctx.assignment_id)
                       && ARRAY['imports.prepare', 'imports.run']) IS TRUE
             THEN '{}'::text[] ELSE ARRAY['replaces', 'clears'] END);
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
                          = (SELECT pg_catalog.jsonb_object_agg(c.item ->> 'column',
                                   -- The checker reads no cell of a Clear, even when another
                                   -- column prevents the Clear. Compare its saved field here.
                                   CASE WHEN c.item -> 'field' = 'null'::jsonb AND EXISTS (
                                          SELECT FROM pg_catalog.jsonb_array_elements(i.column_clears) AS k(item)
                                           WHERE k.item -> 'column' = c.item -> 'column')
                                        THEN (SELECT k.item -> 'field'
                                                FROM pg_catalog.jsonb_array_elements(i.column_clears) AS k(item)
                                               WHERE k.item -> 'column' = c.item -> 'column')
                                        WHEN c.item -> 'field' = 'null'::jsonb
                                          AND doc.plan -> 'columnModes' @> pg_catalog.jsonb_build_array(
                                            pg_catalog.jsonb_build_object('column', c.item -> 'column', 'mode', 'ignore'))
                                        THEN (SELECT choice.item -> 'field'
                                                FROM pg_catalog.jsonb_array_elements(i.column_modes) AS choice(item)
                                               WHERE choice.item -> 'column' = c.item -> 'column'
                                                 AND choice.item ->> 'mode' = 'ignore')
                                        ELSE c.item -> 'field' END)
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
     AND p.revision = p_plan_revision AND i.status <> 'discarded';

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'found', 'content', v_content);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_plan_chunk(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  IF v_lease.chunk_key = 1 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_import.tenant_id,
      'file_id', v_import.file_id,
      'file_type', v_import.file_type,
      'edit_source', (
        SELECT p.content FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision
           AND p.revision IS DISTINCT FROM v_import.edits_set_aside_revision
           AND (p.mapping_version BETWEEN (SELECT tenant_guard.import_mapping_base(v_import)) AND v_import.mapping_version
                OR p.content::jsonb ->> 'sourceRef' <> v_import.file_id::text)
           AND (EXISTS (
             SELECT FROM public.imports_migration_plan_edits AS e
              WHERE e.tenant_id = p.tenant_id AND e.environment = p.environment
                AND e.import_id = p.import_id AND e.plan_revision = p.revision)
             OR p.content::jsonb ->> 'hasEdits' = 'true')),
      'decisions_from', v_import.reviewed_plan_revision,
      'column_modes', v_import.column_modes,
      'column_clears', v_import.column_clears,
      'option_choices', (
        SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'column', c.col, 'field', c.field, 'choices', c.items) ORDER BY c.col), '[]'::jsonb)
          FROM (
            SELECT (d.choice ->> 'column')::integer AS col, d.choice ->> 'field' AS field,
                   pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                     'source', d.choice -> 'source', 'optionId', d.choice -> 'optionId')
                     ORDER BY d.choice ->> 'group') AS items
              FROM tenant_guard.import_option_choices(v_import) AS d
             GROUP BY 1, 2
          ) AS c),
      'mapping', (
        SELECT pg_catalog.jsonb_build_object(
                 'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
                 'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed,
                 'sheet', m.sheet, 'sheet_name', m.sheet_name)
          FROM public.imports_migration_mapping_versions AS m
         WHERE m.tenant_id = v_import.tenant_id
           AND m.environment = v_import.environment
           AND m.import_id = v_import.id
           AND m.version = v_import.mapping_version));
  END IF;

  IF v_lease.chunk_key = 2 THEN
    PERFORM private.analyze_import_rows_once();
  END IF;

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', (
      SELECT p.row_count
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'source', (
      SELECT pg_catalog.jsonb_build_object(
               'file_id', p.content::json ->> 'sourceRef',
               'mapping_version', p.mapping_version,
               'catalog_revision', p.content::json #>> '{revisions,catalog}',
               'policy_revision', p.content::json #>> '{revisions,policy}',
               'use', p.content::json -> 'use')
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number, 'source_id', s.file_source_id, 'effects', s.content -> 'effects',
                 'matching', s.content -> 'matching',
                 'household_rows', CASE WHEN s.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(*)
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = s.tenant_id
                                        AND h.environment = s.environment
                                        AND h.import_id = s.import_id
                                        AND h.plan_revision = s.plan_revision
                                        AND h.household_key = s.household_key
                                        AND h.planned NOT IN ('needs_fixing', 'held', 'left_out')) END)
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.checking_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND s.planned = 'checking'));
END;
$function$;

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

  v_waits := EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.environment = v_environment
       AND i.status = 'waiting_to_start')
    OR EXISTS (SELECT FROM tenant_guard.running_heavy_job(v_ctx.tenant_id))
    OR tenant_guard.import_still_files_duplicates(v_ctx.tenant_id);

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
  -- while an older one waits, so this asks for that one again.
  IF v_waits THEN
    v_request_id := tenant_guard.request_next_import(v_import.tenant_id);
    -- Confirm can send only its own request. An older waiter has a different subject.
    -- While the first importer runs, leave the first send to the recovery scan.
    IF v_request_id IS NOT NULL AND NOT EXISTS (
      SELECT FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_import.tenant_id AND r.id = v_request_id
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

  IF EXISTS (SELECT FROM tenant_guard.running_heavy_job(v_ctx.tenant_id))
     OR EXISTS (SELECT FROM public.imports_migration_imports AS i
                 WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = v_import.environment
                   AND i.status = 'waiting_to_start')
     -- This import may go on while it files its own possible duplicates. Its first batch files the rest.
     OR EXISTS (SELECT FROM public.workflow_dispatch_requests AS r
                 WHERE r.tenant_id = v_ctx.tenant_id AND r.workflow_name = 'workflows/chunk.requested'
                   AND r.subject_type = 'import' AND r.subject_id <> v_import.id::text
                   AND r.status <> 'dead_letter' AND r.lease_expires_at IS NOT NULL
                   AND CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                            THEN tenant_guard.import_still_files_duplicates(v_ctx.tenant_id, r.subject_id::uuid)
                            ELSE false END) THEN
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

CREATE OR REPLACE FUNCTION tenant_guard.record_import_lost_fields(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_fields jsonb, p_outcomes jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_recorded jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_recorded := tenant_guard.record_import_outcomes(
    p_tenant_id, p_dispatch_request_id, p_fencing_token, p_outcomes);

  IF v_recorded ->> 'outcome' IS DISTINCT FROM 'recorded' THEN
    RETURN v_recorded;
  END IF;

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  -- The right ended after these rows were written: they are recorded and the import is
  -- stopping. The worker has to hear that, because it settles the stop.
  IF v_held.outcome = 'authority_lost' AND v_recorded ->> 'status' = 'stopping' THEN
    RETURN v_recorded;
  END IF;

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  IF pg_catalog.jsonb_typeof(p_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the lost fields are not a list' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_left_out_fields (
    tenant_id, environment, import_id, field_key, reason_code, first_row, run_revision, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id,
         f.field_key, 'right_ended', pg_catalog.min(s.row_number),
         tenant_guard.import_run_revision(v_import), 'run_evidence'
    FROM pg_catalog.jsonb_array_elements_text(p_fields) AS f (field_key)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.position > v_from
     AND s.position <= v_from + v_lease.chunk_size
     AND (s.planned IN ('new', 'fill_in')
          OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
     AND (EXISTS (
            SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
             WHERE e.item ->> 'field' = f.field_key)
          -- A cleared field is no effect of the row.
          OR s.changes @> pg_catalog.jsonb_build_array(
               pg_catalog.jsonb_build_object('field', f.field_key, 'clears', true)))
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = s.tenant_id
          AND o.environment = s.environment
          AND o.import_id = s.import_id
          AND o.row_number = s.row_number)
     -- Whoever confirmed had already left this field out of every run.
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_left_out_fields AS l
        WHERE l.tenant_id = v_import.tenant_id
          AND l.environment = v_import.environment
          AND l.import_id = v_import.id
          AND l.field_key = f.field_key
          AND l.reason_code = 'confirmer_cannot_edit')
   GROUP BY f.field_key
  ON CONFLICT (tenant_id, environment, import_id, field_key, run_revision) DO NOTHING;

  RETURN v_recorded;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_is_stopping boolean;
  v_replay boolean;
  v_content jsonb;
  v_run integer;
  v_left_out text[];
  v_restrictions jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_is_stopping := v_import.status = 'stopping';

  IF v_held.outcome <> 'held' AND (v_held.outcome = 'authority_lost' AND v_is_stopping) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  -- From here on nobody can say that nothing of these rows was written, so this is stored
  -- before the rows are given out. While the import is stopping no more rows are given out.
  v_replay := v_import.handed_out_to >= v_from + v_lease.chunk_size;
  IF v_is_stopping AND v_import.writing_token IS NOT NULL THEN
    UPDATE public.imports_migration_imports AS i
       SET writing_token = NULL
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id;
  ELSIF v_import.status = 'importing' AND v_from < v_import.row_count
     AND v_import.handed_out_to <= v_from + v_lease.chunk_size THEN
    UPDATE public.imports_migration_imports AS i
       SET handed_out_to = v_from + v_lease.chunk_size,
           writing_token = p_fencing_token,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;
  END IF;

  SELECT p.content::jsonb
    INTO v_content
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  -- Only a finished import can have lost its plan to the sweep. It has no row left to give out.
  IF NOT FOUND AND v_import.finished_at IS NULL THEN
    RAISE EXCEPTION 'imports: the plan is missing' USING ERRCODE = 'P0002';
  END IF;

  v_run := tenant_guard.import_run_revision(v_import);
  v_left_out := ARRAY(
    SELECT l.field_key
      FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id
       AND l.environment = v_import.environment
       AND l.import_id = v_import.id
       AND (l.reason_code = 'confirmer_cannot_edit' OR l.run_revision = v_run)
     ORDER BY l.recorded_at, l.field_key);

  v_restrictions := tenant_guard.import_fields_of_kinds(v_content, ARRAY['restriction']);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', v_import.row_count,
    'row_offset', v_from,
    'resuming', v_import.resume_first_chunk IS NOT NULL,
    'is_stopping', v_is_stopping,
    'is_filing', v_import.finished_at IS NOT NULL,
    'is_replay', v_replay,
    'plan_revision', v_import.plan_revision,
    'confirmed_on', (v_import.confirmed_at AT TIME ZONE 'UTC')::date,
    'use', v_content -> 'use',
    'left_out_fields', pg_catalog.to_jsonb(v_left_out),
    'clears_confirmed', CASE WHEN v_content #> '{use,clear}' IS NOT NULL
                             THEN tenant_guard.import_clears_confirmed(v_import) END,
    'lost_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(l.field_key ORDER BY l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id
         AND l.reason_code = 'right_ended'
         AND l.run_revision = v_run),
    -- Only the first batch after a resume can hold a person whom an earlier run had already
    -- written without one of these fields, and whose answer it had lost. Which run gave that batch
    -- out isn't stored, so the losses of every earlier run count: a complete person can be called
    -- unfinished then, but an unfinished one never complete.
    'lost_before', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'field', l.field_key, 'first_row', l.first_row) ORDER BY l.run_revision, l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE v_lease.chunk_key + v_import.resume_chunk_shift = v_import.resume_first_chunk
         AND l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id
         AND l.reason_code = 'right_ended'
         AND l.run_revision < v_run),
    'required_fields', v_content -> 'requiredFields',
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               CASE WHEN s.omitted_at_confirmation THEN pg_catalog.jsonb_build_object(
                      'ordinal', s.row_number, 'planned', s.planned, 'omitted', true)
                    ELSE pg_catalog.jsonb_build_object(
                 'ordinal', s.row_number,
                 'planned', s.planned,
                 'has_source_id', s.file_source_id IS NOT NULL,
                 'effects', (
                   SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                            'field', e.item -> 'field', 'value', e.item -> 'value',
                            'date', e.item -> 'date', 'country', e.item -> 'country')) ORDER BY e.place), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') WITH ORDINALITY AS e (item, place)
                    WHERE NOT (e.item ->> 'field' = ANY (v_left_out))),
                 'withheld', (
                   SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT e.item ->> 'field'), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
                    WHERE e.item ->> 'field' = ANY (v_left_out)),
                 'withheld_restrictions', (
                   SELECT coalesce(pg_catalog.jsonb_agg(w.field_key), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements_text(
                            tenant_guard.import_row_restrictions(s.content, v_restrictions)) AS w (field_key)
                    WHERE w.field_key = ANY (v_left_out)),
                 'household_rows', CASE WHEN s.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(DISTINCT coalesce(
                                              CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = s.tenant_id
                                        AND h.environment = s.environment
                                        AND h.import_id = s.import_id
                                        AND h.plan_revision = s.plan_revision
                                        AND h.household_key = s.household_key
                                        AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')) END)
               || CASE WHEN s.planned = 'new' THEN '{}'::jsonb
                       ELSE pg_catalog.jsonb_build_object(
                              'record_id', s.record_id,
                              'record_revision', s.record_revision,
                              'fitted_record_ids', s.fitted_record_ids,
                              'changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                                         'field', c.item -> 'field', 'kept', c.item -> 'kept',
                                         'alreadyRestricted', c.item -> 'alreadyRestricted',
                                         'replaces', c.item -> 'replaces', 'clears', c.item -> 'clears',
                                         'result', c.item -> 'result')) ORDER BY c.place), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) WITH ORDINALITY AS c (item, place)
                                 WHERE NOT (c.item ->> 'field' = ANY (v_left_out))),
                              'withheld_changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) AS c (item)
                                 WHERE c.item -> 'kept' = 'false'::jsonb
                                   AND c.item ->> 'field' = ANY (v_left_out)),
                              'withheld_replacements', (
                                SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) AS c (item)
                                 WHERE c.item -> 'kept' = 'false'::jsonb
                                   AND c.item -> 'replaces' = 'true'::jsonb
                                   AND c.item ->> 'field' = ANY (v_left_out))) END END
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE v_import.finished_at IS NULL
         AND s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= LEAST(v_from + v_lease.chunk_size, v_import.handed_out_to)
         AND (s.planned IN ('new', 'fill_in')
              OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_data_import_column_clear(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_plan_revision integer, p_column integer, p_action text, p_values integer DEFAULT NULL)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.set_data_import_column_clear(
    p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_plan_revision, p_column, p_action, p_values);
$function$;
ALTER FUNCTION public.set_data_import_column_clear(uuid, uuid, uuid, integer, integer, integer, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_data_import_column_clear(uuid, uuid, uuid, integer, integer, integer, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_data_import_column_clear(uuid, uuid, uuid, integer, integer, integer, text, integer)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
