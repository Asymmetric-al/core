-- EXPAND-EXCEPTION: two helper functions of AL-2571 that only tenant_guard can call are dropped, after every function that called them is replaced in the same transaction. The status trigger, the index of the running import and seven CHECK constraints are dropped and made again in the same transaction. Confirm takes one more argument for omitted rows. Both seven-argument functions are replaced in the same transaction. The running release can't reach any of them: no kind of import is switched on for any organization and People import has no live owner (LIVE_IMPORT_OWNERS), so no import can be confirmed. The REVOKEs clear default grants of the functions this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2576
-- AL-2576 (P30-E20, part A). Phase 30: every people import comes to an end.
--
-- 1. public.imports_migration_imports: the status stopping for an import that writes nothing new
--    and looks up what its last batch wrote, and the status failed for one that saved nothing.
--    importing_stopped is the only place for the reason. It is set while an import is stopping
--    and stays when it ended early; it is empty when every row was finished.
-- 2. handed_out_to is the last place of the plan whose rows a worker received for writing.
--    read_import_chunk stores it under the lock of the import before it gives rows out, so 0
--    means that nobody can have written anything. Rows at or before it without an outcome are
--    not known. Only the lease that received this batch can still write. A stopping read
--    closes that permission before the first receipt is read, under the same locks as the owner.
-- 3. tenant_guard.end_import alone decides how an import ends early. ask_import_to_stop stores
--    the wish to stop, or ends the import at once when no worker holds it and nothing is left to
--    look up. give_up_running_import gives an import one look-up after its request was given up,
--    and ends it without one the second time. look_up_requested stores that it had its look-up.
--    part_saved stores that a part of a row was saved, so that the end can say so.
-- 4. A ministry's place stays occupied while the import runs, stops or has an open filing.
--    The next start can be requested as soon as writing ends. It waits for the filing to close.
--    An import that is importing has no stored reason, so paused_import_still_writes is gone.
-- 5. The human command end_data_import: cancel before any row was handed out, stop afterwards.
--    It works while the kind is switched off. It answers with the request that is to be sent now.
-- 6. Three worker entries. Their wrappers require the expected ministry and know no request of
--    another one. stop_claimed_import checks the worker token before storing a stop.
--    settle_import_stop ends an import that is stopping after its look-up.
--    give_up_import is called when a delivery has no retry left, with the fencing token it held.
--    It closes the request and decides about the import in one transaction, or changes nothing.
-- 7. The net below: public.list_given_up_import_starts names a request that was given up at any
--    batch, not only at the first, and still reads the ledger alone. request_waiting_import then
--    does the same as give_up_import for the import that runs in that ministry.
-- 8. After an early end, hold_import allows only the open filing, while the right is intact.
--    If the last writing request was closed, end_import requests a fresh chunk for the filing.
--    filing_given_up records that recovery reported an abandoned filing.
-- 9. list_sweep_artifacts: the rows of an import are in use only while it waits, runs or is
--    stopping, or while the job files possible duplicates. private.imports_deletion_rule_version is 4.
--    Reviewed digest: 686bc703d59b5ab1447492684bf30a7ae441b3e297e53d855fb4988beb3f4cb3
-- 10. needs_attention stays terminal here: the way back to importing comes with the command that
--    resumes an import.
--
-- 11. Confirm fixes the rows the confirmer cannot see. The plan stays the same. A worker gets
--     just the line and group for an omitted row. The owner cannot write it. Permission lost
--     later for a row inside Confirm still stops the batch.
--
-- 12. record_import_lost_fields answers like record_import_outcomes when the right to import ended
--     after rows were written: recorded, with the status stopping. The worker then settles the stop.
--     start_waiting_import lets a delivery through to an import that is stopping, for the same reason.
--
-- Lock order, as before: the dispatch request, its lease, the organization, the assignment, the
-- own import, the advisory lock. Another import is read after that lock and never locked.
--
-- Locks of this file: ALTER TABLE, the trigger and the index take at most ACCESS EXCLUSIVE on
-- the imports, steps, outcomes and staged rows until COMMIT. Each lock waits at most five
-- seconds. The field policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at ADD COLUMN handed_out_to (42701) and changes nothing.
-- An earlier paused import fails imports_migration_imports_pause_check (23514) and rolls back the transaction.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.give_up_import(uuid, uuid, bigint)') IS NOT NULL;
-- Down: rollback_20270357366664_al2576_every_end.sql, only while no import runs, is stopping or
-- ended early, and no waiting import has omitted rows.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN handed_out_to integer NOT NULL DEFAULT 0,
  ADD COLUMN writing_token bigint,
  ADD COLUMN failed_start_token bigint CHECK (failed_start_token > 0),
  ADD CONSTRAINT imports_migration_imports_writing_check
    CHECK (writing_token IS NULL OR (writing_token > 0 AND handed_out_to > 0 AND status IN ('importing', 'stopping'))),
  ADD COLUMN filing_given_up boolean NOT NULL DEFAULT false
    CHECK (NOT filing_given_up OR (finished_at IS NOT NULL AND written_count > 0)),
  ADD COLUMN look_up_requested boolean NOT NULL DEFAULT false,
  ADD COLUMN part_saved boolean NOT NULL DEFAULT false,
  ADD COLUMN kept_saved_count integer NOT NULL DEFAULT 0 CHECK (kept_saved_count BETWEEN 0 AND kept_outcome_count),
  ADD CONSTRAINT imports_migration_imports_part_saved_check
    CHECK (NOT part_saved OR (status = 'needs_attention' AND importing_stopped IS NOT NULL)),
  ADD CONSTRAINT imports_migration_imports_handed_out_check
    CHECK (handed_out_to >= 0 AND (handed_out_to = 0 OR started_at IS NOT NULL)),
  DROP CONSTRAINT imports_migration_imports_status_check,
  ADD CONSTRAINT imports_migration_imports_status_check
    CHECK (status IN ('draft', 'checking_file', 'ready_to_review', 'waiting_to_start', 'importing', 'stopping',
                      'done', 'needs_attention', 'stopped', 'failed')),
  DROP CONSTRAINT imports_migration_imports_started_check,
  ADD CONSTRAINT imports_migration_imports_started_check
    CHECK (CASE WHEN status IN ('importing', 'stopping', 'done', 'needs_attention') THEN started_at IS NOT NULL
                WHEN status IN ('stopped', 'failed') THEN true
                ELSE started_at IS NULL END),
  DROP CONSTRAINT imports_migration_imports_confirmed_check,
  ADD CONSTRAINT imports_migration_imports_confirmed_check
    CHECK (pg_catalog.num_nonnulls(confirmed_by, confirmed_at, acting_profile_id, acting_needs,
             file_sha256, plan_sha256, schema_version, profile_id, profile_version, mapped_fields)
           = CASE WHEN status IN ('waiting_to_start', 'importing', 'stopping', 'done', 'needs_attention',
                                  'stopped', 'failed')
                  THEN 10 ELSE 0 END),
  DROP CONSTRAINT imports_migration_imports_pause_check,
  ADD CONSTRAINT imports_migration_imports_pause_check
    CHECK (CASE WHEN status IN ('stopping', 'stopped', 'failed') THEN importing_stopped IS NOT NULL
                WHEN status = 'needs_attention' THEN true
                ELSE importing_stopped IS NULL END),
  DROP CONSTRAINT imports_migration_imports_end_check,
  ADD CONSTRAINT imports_migration_imports_end_check
    CHECK (CASE
             WHEN status = 'done' OR (status = 'needs_attention' AND importing_stopped IS NULL) THEN
               finished_at IS NOT NULL
               AND written_count + not_written_count = new_count
               AND filled_in_count + not_filled_in_count + kept_outcome_count = coalesce(update_count, 0)
               AND (status = 'done')
                   = (not_written_count + not_filled_in_count + incomplete_count
                      + coalesce(left_out_count, 0) + coalesce(held_count, 0) = 0)
             WHEN status = 'needs_attention' THEN
               finished_at IS NOT NULL
               AND written_count + not_written_count + filled_in_count + not_filled_in_count
                   + kept_outcome_count < new_count + coalesce(update_count, 0)
             WHEN status IN ('stopped', 'failed') THEN
               finished_at IS NOT NULL
               AND written_count + filled_in_count + kept_saved_count = 0
             WHEN status = 'waiting_to_start' THEN
               finished_at IS NULL
               AND written_count + not_written_count + filled_in_count + not_filled_in_count
                   + kept_outcome_count = 0
             ELSE finished_at IS NULL
           END);

-- Existing outcomes all receive false, so the check already holds without a scan under the lock.
ALTER TABLE public.imports_migration_row_outcomes
  ADD COLUMN saved_with_kept boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT imports_migration_outcomes_saved_with_kept_check
    CHECK (NOT saved_with_kept OR outcome = 'kept') NOT VALID;

ALTER TABLE public.imports_migration_import_steps
  DROP CONSTRAINT imports_migration_import_steps_step_check,
  ADD CONSTRAINT imports_migration_import_steps_step_check
    CHECK (step IN ('draft_started', 'file_recorded', 'header_confirmed', 'columns_confirmed', 'plan_built',
                    'rows_decided', 'import_confirmed', 'import_cancelled', 'import_stop_asked'));

DROP INDEX public.imports_migration_imports_one_running;
CREATE UNIQUE INDEX imports_migration_imports_one_running
  ON public.imports_migration_imports (tenant_id, environment)
  WHERE status IN ('importing', 'stopping');

DROP TRIGGER imports_migration_imports_status_forward_only ON public.imports_migration_imports;
CREATE TRIGGER imports_migration_imports_status_forward_only
  AFTER UPDATE ON public.imports_migration_imports
  FOR EACH ROW EXECUTE FUNCTION private.imports_migration_forward_only(
    'status',
    '{"states": ["draft", "checking_file", "ready_to_review", "waiting_to_start", "importing", "stopping", "done", "needs_attention", "stopped", "failed"], "forward": ["draft>checking_file", "checking_file>ready_to_review", "ready_to_review>importing", "ready_to_review>waiting_to_start", "waiting_to_start>importing", "waiting_to_start>stopped", "waiting_to_start>failed", "importing>stopping", "importing>done", "importing>needs_attention", "importing>stopped", "importing>failed", "stopping>done", "stopping>needs_attention", "stopping>stopped", "stopping>failed"], "terminal": ["done", "needs_attention", "stopped", "failed"]}'
  );
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_status_forward_only;

ALTER TABLE public.imports_migration_staged_rows
  ADD COLUMN omitted_at_confirmation boolean NOT NULL DEFAULT false;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_staged_row()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF NEW.omitted_at_confirmation IS DISTINCT FROM OLD.omitted_at_confirmation THEN
    IF current_user <> 'tenant_guard' OR OLD.omitted_at_confirmation
       OR OLD.planned NOT IN ('new', 'fill_in', 'kept')
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_imports AS i
          WHERE i.tenant_id = OLD.tenant_id
            AND i.environment = OLD.environment
            AND i.id = OLD.import_id
            AND i.plan_revision = OLD.plan_revision
            AND i.confirmed_at IS NULL) THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;

    -- Compare the complete staged row with just the new flag put back.
    NEW.omitted_at_confirmation := OLD.omitted_at_confirmation;
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;
    NEW.omitted_at_confirmation := true;
    RETURN NEW;
  END IF;

  IF (NEW.tenant_id, NEW.environment, NEW.import_id, NEW.plan_revision, NEW.row_number, NEW.position,
      NEW.file_source_id, NEW.content_key, NEW.household_key, NEW.retention_class)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.import_id, OLD.plan_revision, OLD.row_number, OLD.position,
      OLD.file_source_id, OLD.content_key, OLD.household_key, OLD.retention_class) THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF OLD.planned = 'checking' THEN
    IF NEW.planned = 'checking'
       OR (NEW.planned <> 'needs_fixing' AND NEW.content <> OLD.content)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_imports AS i
          WHERE i.tenant_id = NEW.tenant_id
            AND i.environment = NEW.environment
            AND i.id = NEW.import_id
            AND i.checking_revision = NEW.plan_revision) THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF OLD.reason_code IS NULL OR NEW.decision IS NULL
     OR (NEW.content, NEW.reason_code, NEW.record_id, NEW.record_revision, NEW.matched_by,
         NEW.match_planned, NEW.changes, NEW.refused_choice, NEW.refused_fields)
        IS DISTINCT FROM
        (OLD.content, OLD.reason_code, OLD.record_id, OLD.record_revision, OLD.matched_by,
         OLD.match_planned, OLD.changes, OLD.refused_choice, OLD.refused_fields)
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = NEW.tenant_id
          AND i.environment = NEW.environment
          AND i.id = NEW.import_id
          AND i.plan_revision = NEW.plan_revision
          AND i.confirmed_at IS NULL) THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT fields.record_type, fields.field_key, surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_imports', 'handed_out_to'),
    ('imports_migration_imports', 'writing_token'),
    ('imports_migration_imports', 'failed_start_token'),
    ('imports_migration_imports', 'filing_given_up'),
    ('imports_migration_imports', 'look_up_requested'),
    ('imports_migration_imports', 'part_saved'),
    ('imports_migration_imports', 'kept_saved_count'),
    ('imports_migration_row_outcomes', 'saved_with_kept'),
    ('imports_migration_staged_rows', 'omitted_at_confirmation')
  ) AS fields (record_type, field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.import_person_name(p_tenant_id uuid, p_user_id uuid)
RETURNS text
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN EXISTS (
                SELECT FROM public.account_links AS l
                  JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = l.party_id
                 WHERE l.tenant_id = p_tenant_id
                   AND l.user_id = p_user_id
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) THEN NULL
              ELSE NULLIF(private.profile_display_name(p_user_id), p_user_id::text) END;
$$;
ALTER FUNCTION tenant_guard.import_person_name(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_person_name(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_person_name(uuid, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.running_heavy_job(p_tenant_id uuid)
RETURNS TABLE (import_id uuid, kind text, started_at timestamptz, started_by_name text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT i.id, i.kind, i.started_at,
         tenant_guard.import_person_name(i.tenant_id, i.confirmed_by)
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.status IN ('importing', 'stopping')
  UNION ALL
  (SELECT NULL, NULL, NULL, NULL
     FROM private.import_batches AS b
    WHERE b.tenant_id = p_tenant_id
      AND (b.state IN ('committing', 'reversing')
           OR (b.state = 'paused' AND b.phase IN ('apply', 'reverse')))
    LIMIT 1);
$$;

COMMENT ON FUNCTION tenant_guard.running_heavy_job(uuid) IS
  'What is running for one ministry now: its import that runs or is stopping (AL-2571, AL-2576), and the first importer as a row without an import. For tenant_guard only.';

DROP FUNCTION tenant_guard.paused_import_still_writes(uuid);
DROP FUNCTION tenant_guard.stop_import(public.imports_migration_imports, text);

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
    'not_written_count', 'filled_in_count', 'not_filled_in_count', 'kept_outcome_count', 'kept_saved_count',
    'moved_to_kept_count', 'incomplete_count', 'acting_profile_id', 'acting_needs', 'importing_stopped',
    'started_at', 'finished_at', 'handed_out_to', 'writing_token', 'failed_start_token', 'filing_given_up', 'look_up_requested', 'part_saved', 'name', 'file_name'];
  v_when_finished text[] := ARRAY['name', 'file_name', 'filing_given_up'];
  v_new jsonb;
  v_old jsonb;
  v_planned integer;
  v_planned_at timestamptz;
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

    NEW.plan_started_at := NULL;
    NEW.replaced_counts := NULL;

    RETURN NEW;
  END IF;

  v_new := pg_catalog.to_jsonb(NEW);
  v_old := pg_catalog.to_jsonb(OLD);

  IF v_new = v_old THEN
    RETURN NEW;
  END IF;

  IF (OLD.status IN ('done', 'needs_attention', 'stopped', 'failed')
      AND v_new - v_when_finished <> v_old - v_when_finished)
     OR NEW.revision < OLD.revision
     OR (NEW.handed_out_to > OLD.handed_out_to AND OLD.status <> 'importing')
     OR (NEW.handed_out_to < OLD.handed_out_to
         AND (OLD.status = 'stopping' AND NEW.status <> 'stopping') IS NOT TRUE)
     OR (NEW.writing_token IS NOT NULL AND NEW.writing_token IS DISTINCT FROM OLD.writing_token
         AND (OLD.status <> 'importing' OR NEW.status <> 'importing'))
     OR (OLD.filing_given_up AND NOT NEW.filing_given_up)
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
    WHEN OLD.plan_revision IS NULL OR NEW.plan_revision = OLD.plan_revision THEN OLD.replaced_counts
    ELSE pg_catalog.jsonb_build_object(
           'needs_fixing', OLD.needs_fixing_count, 'needs_decision', coalesce(OLD.needs_decision_count, 0),
           'new', OLD.new_count, 'fill_in', coalesce(OLD.fill_in_count, 0),
           'no_change', coalesce(OLD.no_change_count, 0), 'kept', coalesce(OLD.kept_count, 0),
           'left_out', coalesce(OLD.left_out_count, 0), 'held', coalesce(OLD.held_count, 0))
  END;

  IF NEW.plan_revision IS NULL THEN
    NEW.needs_decision_count := NULL;
    NEW.fill_in_count := NULL;
    NEW.no_change_count := NULL;
    NEW.kept_count := NULL;
    NEW.left_out_count := NULL;
    NEW.held_count := NULL;
    NEW.update_count := NULL;
  ELSIF NEW.plan_revision IS DISTINCT FROM OLD.plan_revision
     OR (OLD.confirmed_at IS NULL AND NEW.revision <> OLD.revision) THEN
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
$$;

CREATE OR REPLACE FUNCTION private.guard_first_importer_start()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || NEW.tenant_id::text, 0));

  IF EXISTS (
    SELECT FROM tenant_guard.running_heavy_job(NEW.tenant_id) AS j WHERE j.import_id IS NOT NULL
  ) OR tenant_guard.import_still_files_duplicates(NEW.tenant_id) THEN
    RAISE EXCEPTION 'people_import_running' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION tenant_guard.unfiled_import_rows(p_import public.imports_migration_imports)
RETURNS SETOF integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT s.row_number
    FROM public.imports_migration_staged_rows AS s
    JOIN public.imports_migration_row_outcomes AS o
      ON o.tenant_id = s.tenant_id AND o.environment = s.environment
     AND o.import_id = s.import_id AND o.row_number = s.row_number
   WHERE s.tenant_id = p_import.tenant_id AND s.environment = p_import.environment
     AND s.import_id = p_import.id AND s.plan_revision = p_import.plan_revision
     AND s.planned = 'new' AND s.reason_code IS NOT NULL
     AND o.outcome = 'added'
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_duplicates AS d
        WHERE d.tenant_id = s.tenant_id AND d.environment = s.environment
          AND d.import_id = s.import_id AND d.row_number = s.row_number);
$$;
ALTER FUNCTION tenant_guard.unfiled_import_rows(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.unfiled_import_rows(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.unfiled_import_rows(public.imports_migration_imports) TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.import_still_files_duplicates(p_tenant_id uuid, p_import_id uuid DEFAULT NULL::uuid)
RETURNS boolean
LANGUAGE sql
 STABLE
SET search_path = ''
AS $$
  WITH active AS MATERIALIZED (
    SELECT CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                THEN r.subject_id::uuid END AS import_id,
           r.context ->> 'planRevision' AS plan_revision
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_tenant_id
       AND r.workflow_name = 'workflows/chunk.requested'
       AND r.subject_type = 'import'
       AND (p_import_id IS NULL OR r.subject_id = p_import_id::text)
       AND r.status <> 'dead_letter'
       AND r.lease_expires_at IS NOT NULL
  )
  SELECT EXISTS (
    SELECT
      FROM active AS a
      JOIN public.imports_migration_imports AS i
        ON i.tenant_id = p_tenant_id AND i.environment = (SELECT private.imports_environment())
       AND i.id = a.import_id AND i.plan_revision::text = a.plan_revision
      JOIN public.imports_migration_staged_rows AS s
        ON s.tenant_id = i.tenant_id AND s.environment = i.environment
       AND s.import_id = i.id AND s.plan_revision = i.plan_revision
      JOIN public.imports_migration_row_outcomes AS o
        ON o.tenant_id = s.tenant_id AND o.environment = s.environment
       AND o.import_id = s.import_id AND o.row_number = s.row_number
     WHERE i.status IN ('done', 'needs_attention', 'stopped', 'failed')
       AND i.importing_stopped IS DISTINCT FROM 'authority_lost'
       AND NOT i.filing_given_up
       AND s.planned = 'new' AND s.reason_code IS NOT NULL
       AND o.outcome = 'added'
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_row_duplicates AS d
          WHERE d.tenant_id = s.tenant_id AND d.environment = s.environment
            AND d.import_id = s.import_id AND d.row_number = s.row_number));
$$;

CREATE FUNCTION tenant_guard.import_chunk_size(p_import public.imports_migration_imports)
RETURNS integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT l.chunk_size
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_import.tenant_id
     AND l.subject_type = 'import'
     AND l.subject_id = p_import.id::text
     AND l.plan_revision = p_import.plan_revision
     AND l.chunk_size IS NOT NULL
   ORDER BY l.chunk_key
   LIMIT 1;
$$;
ALTER FUNCTION tenant_guard.import_chunk_size(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_chunk_size(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_chunk_size(public.imports_migration_imports) TO tenant_guard;

CREATE FUNCTION tenant_guard.import_is_being_written(p_import public.imports_migration_imports)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT
      FROM public.workflow_chunk_leases AS l
     WHERE l.tenant_id = p_import.tenant_id
       AND l.subject_type = 'import'
       AND l.subject_id = p_import.id::text
       AND l.plan_revision = p_import.plan_revision
       AND l.status = 'leased'
       AND l.lease_expires_at > pg_catalog.clock_timestamp());
$$;
ALTER FUNCTION tenant_guard.import_is_being_written(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_is_being_written(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_is_being_written(public.imports_migration_imports) TO tenant_guard;

-- A request that was sent directly stays pending until the scan sees it, also after its batch is done.
CREATE FUNCTION tenant_guard.import_has_open_request(
  p_import public.imports_migration_imports,
  p_besides uuid DEFAULT NULL
)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_import.tenant_id
       AND r.subject_type = 'import'
       AND r.subject_id = p_import.id::text
       AND r.id IS DISTINCT FROM p_besides
       AND (r.status IN ('pending', 'processing', 'failed')
            OR (r.status = 'dispatched' AND r.lease_expires_at IS NOT NULL))
       AND NOT EXISTS (
         SELECT FROM public.workflow_chunk_leases AS l
          WHERE l.tenant_id = r.tenant_id
            AND l.subject_type = 'import'
            AND l.subject_id = r.subject_id
            AND l.plan_revision = (r.context ->> 'planRevision')::integer
            AND l.chunk_key = (r.context ->> 'chunk')::integer
            AND l.status = 'completed'));
$$;
ALTER FUNCTION tenant_guard.import_has_open_request(public.imports_migration_imports, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_has_open_request(public.imports_migration_imports, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_has_open_request(public.imports_migration_imports, uuid) TO tenant_guard;

-- The rows that a worker received for writing and that have no outcome. Only the last batch
-- that was handed out can hold any, so no more than one batch of the plan is read.
CREATE FUNCTION tenant_guard.import_has_unknown_rows(p_import public.imports_migration_imports)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_import.handed_out_to > 0 AND EXISTS (
    SELECT
      FROM public.imports_migration_staged_rows AS s
     WHERE s.tenant_id = p_import.tenant_id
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
            AND o.row_number = s.row_number));
$$;
ALTER FUNCTION tenant_guard.import_has_unknown_rows(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_has_unknown_rows(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_has_unknown_rows(public.imports_migration_imports) TO tenant_guard;

CREATE FUNCTION tenant_guard.request_import_look_up(p_import public.imports_migration_imports)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_chunk integer;
  v_request_id uuid;
BEGIN
  IF tenant_guard.import_has_open_request(p_import) THEN
    RETURN NULL;
  END IF;

  v_chunk := GREATEST(
    pg_catalog.ceil(p_import.handed_out_to::numeric / tenant_guard.import_chunk_size(p_import))::integer, 1);

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    p_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', p_import.id::text,
    'workflow-chunk/import/' || p_import.id::text || '/' || p_import.plan_revision::text || '/'
      || v_chunk::text || '/' || pg_catalog.gen_random_uuid()::text,
    pg_catalog.jsonb_build_object(
      'planRevision', p_import.plan_revision, 'chunk', v_chunk, 'actorId', p_import.acting_profile_id)
  )
  RETURNING id INTO v_request_id;

  UPDATE public.imports_migration_imports AS i
     SET look_up_requested = true, writing_token = NULL
   WHERE i.tenant_id = p_import.tenant_id
     AND i.environment = p_import.environment
     AND i.id = p_import.id;

  RETURN v_request_id;
END;
$$;
ALTER FUNCTION tenant_guard.request_import_look_up(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.request_import_look_up(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_import_look_up(public.imports_migration_imports) TO tenant_guard;

-- The one place that decides how an import ends before all of its rows have an outcome.
-- p_handed_out_to is the place of the plan up to which rows were handed out for writing.
-- p_wrote_part says that a row without an outcome was written in part, so something was saved.
CREATE FUNCTION tenant_guard.end_import(
  p_import public.imports_migration_imports,
  p_code text,
  p_handed_out_to integer,
  p_wrote_part boolean
)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_code text := coalesce(p_code, p_import.importing_stopped);
  v_part boolean;
  v_written boolean;
  v_chunk integer;
  v_request uuid;
  v_next uuid;
BEGIN
  v_part := p_wrote_part IS NOT FALSE
    OR (p_import.not_filled_in_count > 0 AND EXISTS (
      SELECT FROM public.imports_migration_row_outcomes AS o
       WHERE o.tenant_id = p_import.tenant_id
         AND o.environment = p_import.environment
         AND o.import_id = p_import.id
         AND o.outcome = 'not_filled_in'
         AND o.reason_code IN ('restriction_partly_saved', 'row_unfinished')));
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
$$;
ALTER FUNCTION tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_import(public.imports_migration_imports, text, integer, boolean) TO tenant_guard;

-- Stores the wish to stop, or ends the import at once when nothing can be written any more and
-- nothing is left to look up. The answer is the request that is to be sent now, if there is one.
CREATE FUNCTION tenant_guard.ask_import_to_stop(p_import public.imports_migration_imports, p_code text)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_is_written boolean;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  IF (p_import.status IN ('waiting_to_start', 'importing')) IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  v_is_written := p_import.handed_out_to > 0 AND tenant_guard.import_is_being_written(p_import);

  IF NOT v_is_written AND NOT tenant_guard.import_has_unknown_rows(p_import) THEN
    RETURN tenant_guard.end_import(p_import, p_code, p_import.handed_out_to, false);
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = 'stopping',
         importing_stopped = p_code,
         writing_token = CASE WHEN p_code = 'stopped_by_person' AND v_is_written THEN i.writing_token END,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_import.tenant_id
     AND i.environment = p_import.environment
     AND i.id = p_import.id
  RETURNING i.* INTO v_import;

  IF v_is_written THEN
    RETURN NULL;
  END IF;

  RETURN tenant_guard.request_import_look_up(v_import);
END;
$$;
ALTER FUNCTION tenant_guard.ask_import_to_stop(public.imports_migration_imports, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.ask_import_to_stop(public.imports_migration_imports, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.ask_import_to_stop(public.imports_migration_imports, text) TO tenant_guard;

-- An import whose last request was given up, closed or lost. While it isn't known what was
-- written, it gets one look-up, also when it was stopping before; it keeps its reason then.
-- When that look-up is given up too, the import ends without it.
CREATE FUNCTION tenant_guard.give_up_running_import(
  p_import public.imports_migration_imports,
  OUT request_id uuid,
  OUT failure jsonb
)
RETURNS record
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_unknown boolean;
  v_code text;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  IF (p_import.status IN ('waiting_to_start', 'importing', 'stopping')) IS NOT TRUE
     OR tenant_guard.import_has_open_request(p_import)
     OR tenant_guard.import_is_being_written(p_import) THEN
    RETURN;
  END IF;

  v_unknown := tenant_guard.import_has_unknown_rows(p_import);

  IF p_import.look_up_requested OR NOT v_unknown THEN
    v_code := CASE WHEN v_unknown THEN 'write_not_confirmed'
                   WHEN p_import.status IN ('waiting_to_start', 'importing') THEN 'repeated_failure'
                   ELSE p_import.importing_stopped END;
    request_id := tenant_guard.end_import(p_import, v_code, p_import.handed_out_to, false);
    IF v_code IN ('repeated_failure', 'write_not_confirmed') THEN
      failure := pg_catalog.jsonb_build_object('import_id', p_import.id, 'code', v_code);
    END IF;
    RETURN;
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = 'stopping',
         importing_stopped = coalesce(i.importing_stopped, 'repeated_failure'),
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_import.tenant_id
     AND i.environment = p_import.environment
     AND i.id = p_import.id
  RETURNING i.* INTO v_import;

  request_id := tenant_guard.request_import_look_up(v_import);
END;
$$;
ALTER FUNCTION tenant_guard.give_up_running_import(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.give_up_running_import(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.give_up_running_import(public.imports_migration_imports) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 4;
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
  IF p_source = 'uploads' THEN
    RETURN QUERY SELECT * FROM tenant_guard.list_upload_artifacts(p_tenant_id, p_after, p_limit, p_only);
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
                  AND h.import_id = i.id))))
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
$$;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import(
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
          AND import.acting_profile_id::text = v_request.context ->> 'actorId'
          AND (import.status <> 'waiting_to_start'
               OR (p_needs_lease IS FALSE AND v_request.status <> 'dead_letter'))) IS TRUE THEN 'held'
    ELSE 'replaced'
  END;

  IF outcome <> 'held' THEN
    RETURN;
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

    PERFORM tenant_guard.ask_import_to_stop(import, outcome);

    SELECT i.*
      INTO import
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.environment = private.imports_environment()
       AND i.id = v_request.subject_id::uuid;
  END IF;
END;
$$;

-- The People command calls this inside its own transaction after entering the organization.
-- Only held permits a write. The request, lease and import stay locked through the receipt.
CREATE FUNCTION tenant_guard.hold_import_write(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_import_id uuid,
  p_plan_revision integer,
  p_acting_profile_id uuid,
  p_row_number integer
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_end bigint;
BEGIN
  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_held.outcome IS DISTINCT FROM 'held' THEN
    RETURN v_held.outcome;
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_end := v_lease.chunk_key::bigint * v_lease.chunk_size;
  IF (v_import.id = p_import_id
      AND v_import.plan_revision = p_plan_revision
      AND v_import.acting_profile_id = p_acting_profile_id
      AND v_import.writing_token = p_fencing_token
      AND v_import.handed_out_to = v_end
      AND (v_import.status = 'importing' OR
           (v_import.status = 'stopping' AND v_import.importing_stopped = 'stopped_by_person'))
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()
      AND EXISTS (
        SELECT FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = v_import.tenant_id
           AND s.environment = v_import.environment
           AND s.import_id = v_import.id
           AND s.plan_revision = v_import.plan_revision
           AND s.row_number = p_row_number
           AND NOT s.omitted_at_confirmation
           AND s.position > v_end - v_lease.chunk_size
           AND s.position <= v_end
           AND (s.planned IN ('new', 'fill_in')
                OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
           AND NOT EXISTS (
             SELECT FROM public.imports_migration_row_outcomes AS o
              WHERE o.tenant_id = s.tenant_id
                AND o.environment = s.environment
                AND o.import_id = s.import_id
                AND o.row_number = s.row_number))) IS NOT TRUE THEN
    RETURN 'refused';
  END IF;

  RETURN 'held';
END;
$$;
ALTER FUNCTION tenant_guard.hold_import_write(uuid, uuid, bigint, uuid, integer, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_import_write(uuid, uuid, bigint, uuid, integer, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_import_write(uuid, uuid, bigint, uuid, integer, uuid, integer) TO tenant_guard;

DROP FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb);

-- Keep the existing dashboard gate and its 50-request window. Only the guard can ask for
-- the dispatch results. It reads the import end with its own rights in the selected tenant.
CREATE FUNCTION private.workflow_dispatch_summaries()
RETURNS TABLE (
  dispatch_request_id UUID,
  product_area TEXT,
  workflow_name TEXT,
  subject_type TEXT,
  subject_id TEXT,
  state TEXT,
  attempts INTEGER,
  last_error_code TEXT,
  created_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL
     OR (authz.assignment_holds('admin.dashboard.access')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Workflow summaries require Mission Control dashboard access in the selected tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    WITH recent AS (
      SELECT r.id, r.tenant_id, r.product_area, r.workflow_name,
             r.subject_type, r.subject_id, r.status, r.dispatch_attempts,
             r.last_error_code, r.created_at, r.dispatched_at,
             r.context->>'retryKind' AS retry_kind,
             CASE WHEN r.status = 'dispatched' AND r.product_area = 'identity'
                       AND r.workflow_name = 'membership/invitation.requested'
                       AND r.subject_type = 'membership_invitation'
                  THEN 'auth/' || r.tenant_id::text || '/' || r.id::text || '/auth_invitation'
             END AS invitation_key,
             CASE WHEN r.status = 'dispatched' AND r.product_area = 'contributions'
                       AND r.workflow_name = 'contributions/receipt-resend.requested'
                       AND r.subject_type = 'staged_gift'
                       AND pg_catalog.pg_input_is_valid(r.context->>'factsId', 'uuid')
                  THEN (r.context->>'factsId')::uuid
             END AS receipt_facts_id,
             r.status = 'dispatched' AND r.product_area = 'contributions'
               AND r.workflow_name = 'contributions/receipt-resend.requested'
               AND r.subject_type = 'staged_gift'
               AND NOT (r.context ? 'factsId') AS unversioned_receipt,
             r.context->>'resendOf' AS resend_of,
             'donation-receipt/' || r.tenant_id::text || '/' || (r.context->>'donationId')
               || '/' || r.subject_id AS first_receipt_key
        FROM public.workflow_dispatch_requests AS r
       WHERE r.tenant_id = v_tenant_id
         AND r.subject_type NOT IN ('import_sweep', 'import_legal_hold')
         AND NOT EXISTS (
           SELECT 1 FROM private.sealed_care_intake_messages AS mail
             JOIN private.sealed_care_intakes AS intake
               ON intake.tenant_id = mail.tenant_id AND intake.id = mail.intake_id
            WHERE r.subject_type = 'email_inbound_message'
              AND mail.tenant_id = r.tenant_id AND intake.source = 'email'
              AND mail.inbound_email_id = CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                                               THEN r.subject_id::UUID END
         )
       ORDER BY r.created_at DESC
       LIMIT 50
    )
    SELECT r.id,
           r.product_area,
           r.workflow_name,
           r.subject_type,
           r.subject_id,
           CASE
             WHEN inbound.routing_outcome = 'failed' THEN 'failed'
             WHEN inbound.routing_outcome = 'unconfirmed' THEN 'processing'
             WHEN inbound.routing_outcome = 'completed' THEN 'completed'
             WHEN r.invitation_key IS NOT NULL OR r.receipt_facts_id IS NOT NULL
               OR r.unversioned_receipt THEN
               CASE
                 WHEN COALESCE(invitation.status, receipt.status) IN ('sent', 'delivered') THEN 'completed'
                 -- The claim stopped this specific retry after proving the earlier send.
                 WHEN receipt.status = 'not_sent' AND receipt.error_code = 'receipt_already_accepted' THEN 'completed'
                 WHEN COALESCE(invitation.status, receipt.status) IN
                   ('bounced', 'complained', 'suppressed', 'failed', 'not_sent') THEN 'failed'
                 WHEN COALESCE(invitation.status, receipt.status) IN ('unknown', 'submitting') THEN 'processing'
                 WHEN r.invitation_key IS NOT NULL AND r.last_error_code IN
                   ('invitation_sender_unready', 'invitation_reissue_required') THEN 'failed'
                 WHEN r.receipt_facts_id IS NOT NULL AND mail.outcome = 'already_sent' THEN 'completed'
                 WHEN r.invitation_key IS NULL AND mail.outcome IN
                   ('receipt_failed', 'superseded', 'not_due') THEN 'failed'
                 WHEN failed_receipt.failed_dispatch_id IS NOT NULL THEN 'failed'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND saga.found THEN
               CASE saga.status
                 WHEN 'completed' THEN 'completed'
                 WHEN 'dead_letter' THEN 'dead_letter'
                 WHEN 'failed' THEN 'retrying'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND stripe.found THEN
               CASE
                 WHEN stripe.status IN ('processed', 'ignored') THEN 'completed'
                 WHEN stripe.status = 'dead_letter' THEN 'dead_letter'
                 WHEN stripe.status = 'failed' THEN 'retrying'
                 ELSE 'processing'
               END
             WHEN r.status = 'dispatched' AND inbound.found THEN
               CASE
                 WHEN r.retry_kind = 'attachments' AND inbound.support_message_id IS NOT NULL THEN
                   CASE mail.outcome
                     WHEN 'attachments_failed' THEN 'failed'
                     WHEN 'attachments_retrieved' THEN 'completed'
                     ELSE 'processing'
                   END
                 WHEN inbound.support_message_id IS NOT NULL THEN 'completed'
                 WHEN inbound.review_held THEN 'action_required'
                 WHEN inbound.body_retrieval_status = 'failed' THEN 'failed'
                 ELSE 'processing'
               END
             WHEN r.status = 'dead_letter' THEN 'dead_letter'
             WHEN r.status = 'failed' THEN 'retrying'
             WHEN r.status = 'pending' THEN 'dispatching'
             ELSE 'processing'
           END,
           r.dispatch_attempts,
           CASE
             WHEN invitation.status IN ('sent', 'delivered') THEN NULL
             WHEN inbound.routing_outcome = 'failed' THEN 'inbound_routing_failed'
             WHEN inbound.routing_outcome = 'unconfirmed' THEN 'inbound_routing_unconfirmed'
             WHEN inbound.routing_outcome = 'completed' THEN NULL
             WHEN r.last_error_code IS NULL AND r.status = 'dispatched'
               AND r.product_area = 'email' AND r.workflow_name = 'email/inbound-email.process.requested'
               AND r.retry_kind = 'attachments' AND inbound.support_message_id IS NOT NULL
               AND mail.outcome IS NULL
               AND r.created_at < (SELECT started_at FROM private.attachment_retry_capture)
             THEN CASE
               WHEN inbound.attachments_retrieved_at IS NOT NULL AND inbound.attachment_retrieval_status = 'available'
                 THEN 'attachment_retry_unconfirmed_available'
               WHEN inbound.attachments_retrieved_at IS NOT NULL AND inbound.attachment_retrieval_status = 'none'
                 THEN 'attachment_retry_unconfirmed_none'
               ELSE 'attachment_retry_unconfirmed'
             END
             WHEN r.last_error_code IS NOT NULL THEN r.last_error_code
             WHEN r.invitation_key IS NOT NULL AND invitation.status IS NULL
               AND invite.minted_at IS NULL
               AND (invite.status <> 'issued' OR invite.expires_at <= pg_catalog.now())
             THEN 'invitation_closed_before_email'
             WHEN (r.unversioned_receipt OR r.receipt_facts_id IS NOT NULL)
               AND COALESCE(r.dispatched_at, r.created_at) < pg_catalog.now() - interval '1 day'
               AND (receipt.status IN ('submitting', 'unknown')
                    OR (COALESCE(receipt.status, 'pending') = 'pending' AND mail.outcome IS NULL
                        AND failed_receipt.failed_dispatch_id IS NULL))
             THEN 'receipt_resend_unconfirmed'
           END,
           r.created_at,
           r.dispatched_at
      FROM recent AS r
      LEFT JOIN private.workflow_mail_outcomes AS mail
        ON mail.tenant_id = r.tenant_id AND mail.dispatch_id = r.id
      LEFT JOIN public.email_send_logs AS invitation
        ON invitation.tenant_id = r.tenant_id
       AND invitation.idempotency_key = r.invitation_key
       AND invitation.purpose = 'auth_invitation'
       AND invitation.source_kind = 'auth_request'
       AND invitation.source_id::text = r.subject_id
      LEFT JOIN public.membership_invitations AS invite
        ON invite.tenant_id = r.tenant_id
       AND invite.dispatch_id = r.id
       AND invite.id::text = r.subject_id
      -- A gift can have several copies, including a failed request and a
      -- successful replacement for the same receipt version and parent.
      LEFT JOIN LATERAL (
        SELECT l.status, l.error_code
          FROM public.email_send_logs AS l
         WHERE (r.receipt_facts_id IS NOT NULL OR r.unversioned_receipt)
           AND l.tenant_id = r.tenant_id
           AND l.staged_gift_id = CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                                       THEN r.subject_id::uuid END
           AND l.purpose = 'receipt'
           AND l.source_kind = 'staged_gift'
           AND l.source_id = l.staged_gift_id
           AND CASE
                 WHEN r.receipt_facts_id IS NOT NULL THEN
                   l.metadata->>'receipt_target' = r.receipt_facts_id::text
                   AND l.metadata->>'receipt_dispatch_id' = r.id::text
                 ELSE
                   NOT (l.metadata ? 'receipt_dispatch_id')
                   AND l.resend_of::text IS NOT DISTINCT FROM r.resend_of
                   AND (r.resend_of IS NOT NULL OR l.idempotency_key = r.first_receipt_key)
                   AND l.requested_at >= r.created_at
                   AND (
                     (l.status IN ('bounced', 'complained', 'suppressed', 'failed', 'not_sent')
                      AND l.error_code IS DISTINCT FROM 'receipt_already_accepted')
                     OR NOT EXISTS (
                       SELECT 1
                         FROM public.workflow_dispatch_requests AS other
                         LEFT JOIN private.workflow_mail_outcomes AS ended
                           ON ended.tenant_id = other.tenant_id
                          AND ended.dispatch_id = other.id
                          AND ended.outcome = 'receipt_failed'
                        WHERE other.tenant_id = r.tenant_id
                          AND other.subject_type = r.subject_type
                          AND other.subject_id = r.subject_id
                          AND other.workflow_name = r.workflow_name
                          AND other.status = 'dispatched'
                          AND other.id <> r.id
                          AND NOT (other.context ? 'factsId')
                          AND other.context->>'resendOf' IS NOT DISTINCT FROM r.resend_of
                          AND other.created_at <= l.requested_at
                          AND (ended.dispatch_id IS NULL OR mail.outcome IS NOT NULL)
                     )
                   )
               END
         ORDER BY l.requested_at DESC, l.id DESC
         LIMIT 1
      ) AS receipt ON true
      LEFT JOIN private.receipt_reissues AS failed_receipt
        ON failed_receipt.tenant_id = r.tenant_id
       AND failed_receipt.successor_facts_id = r.receipt_facts_id
       AND failed_receipt.failed_dispatch_id = r.id
      LEFT JOIN LATERAL (
        SELECT true AS found, o.status
          FROM public.donation_saga_outbox AS o
         WHERE r.subject_type = 'donation_saga_outbox'
           AND o.tenant_id = r.tenant_id
           AND o.id::TEXT = r.subject_id
         LIMIT 1
      ) AS saga ON true
      LEFT JOIN LATERAL (
        SELECT true AS found, e.processing_status AS status
          FROM public.stripe_raw_events AS e
         WHERE r.subject_type = 'stripe_raw_event'
           AND e.tenant_id = r.tenant_id
           AND e.id::TEXT = r.subject_id
         LIMIT 1
      ) AS stripe ON true
      LEFT JOIN LATERAL (
        SELECT true AS found,
               i.support_message_id,
               CASE WHEN i.withdrawn_at IS NOT NULL AND r.status <> 'dead_letter'
                          AND r.product_area = 'email' AND r.workflow_name = 'email/inbound-email.process.requested'
                          AND mail.outcome IS DISTINCT FROM 'attachments_failed'
                    THEN (
                      SELECT m.routing_outcomes ->> r.id::TEXT
                        FROM private.sealed_care_intake_messages AS m
                       WHERE m.tenant_id = i.tenant_id AND m.inbound_email_id = i.id
                    )
               END AS routing_outcome,
               i.body_retrieval_status,
               i.attachment_retrieval_status,
               i.attachments_retrieved_at,
               EXISTS (
                 SELECT 1
                   FROM public.support_inbound_routing_reviews AS v
                  WHERE v.tenant_id = i.tenant_id
                    AND v.inbound_email_id = i.id
                    AND v.status = 'pending'
               ) AS review_held
          FROM public.email_inbound_messages AS i
         WHERE r.subject_type = 'email_inbound_message'
           AND i.tenant_id = r.tenant_id
           AND i.id::TEXT = r.subject_id
         LIMIT 1
      ) AS inbound ON true
     ORDER BY r.created_at DESC;
END;
$$;
REVOKE ALL ON FUNCTION private.workflow_dispatch_summaries()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.workflow_dispatch_summaries() TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.admin_workflow_run_summaries(p_tenant_id uuid)
RETURNS TABLE (
  dispatch_request_id UUID,
  product_area TEXT,
  workflow_name TEXT,
  subject_type TEXT,
  subject_id TEXT,
  state TEXT,
  attempts INTEGER,
  last_error_code TEXT,
  created_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ
)
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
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
$$;
REVOKE ALL ON FUNCTION tenant_guard.admin_workflow_run_summaries(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.admin_workflow_run_summaries(uuid) TO authenticated;

CREATE FUNCTION tenant_guard.end_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_wish text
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
  v_import public.imports_migration_imports%ROWTYPE;
  v_step text;
  v_known record;
  v_code text;
  v_request_id uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_operation_id IS NULL OR (p_wish IN ('cancel', 'stop')) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: an end has an operation and a wish' USING ERRCODE = '22023';
  END IF;

  v_environment := private.imports_environment();
  v_step := CASE p_wish WHEN 'cancel' THEN 'import_cancelled' ELSE 'import_stop_asked' END;
  v_code := CASE p_wish WHEN 'cancel' THEN 'cancelled_by_person' ELSE 'stopped_by_person' END;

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

  SELECT s.import_id, s.step
    INTO v_known
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND AND (v_known.import_id, v_known.step) IS DISTINCT FROM (v_import.id, v_step) THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF FOUND
     OR (v_import.importing_stopped = v_code AND v_import.status IN ('needs_attention', 'stopped'))
     OR (p_wish = 'stop' AND v_import.status = 'stopping') THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up', 'request', NULL);
  END IF;

  IF v_import.status IN ('done', 'needs_attention', 'stopped', 'failed') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_ended');
  END IF;

  IF v_import.status NOT IN ('waiting_to_start', 'importing', 'stopping')
     OR (p_wish = 'stop' AND v_import.status = 'waiting_to_start') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_wish = 'cancel' AND v_import.handed_out_to > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'has_started_saving');
  END IF;

  v_request_id := CASE p_wish
    WHEN 'cancel' THEN tenant_guard.end_import(v_import, v_code, 0, false)
    ELSE tenant_guard.ask_import_to_stop(v_import, v_code) END;

  SELECT i.*
    INTO STRICT v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = v_environment
     AND i.id = p_import_id;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    v_step, v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up',
    'request', (
      SELECT pg_catalog.jsonb_build_object('id', r.id, 'import_id', r.subject_id, 'context', r.context)
        FROM public.workflow_dispatch_requests AS r
       WHERE r.id = v_request_id
         AND r.tenant_id = v_ctx.tenant_id));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.end_data_import(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_data_import(uuid, uuid, uuid, text) TO authenticated;

DROP FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb);

CREATE FUNCTION tenant_guard.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_expected_revision integer,
  p_may_wait boolean,
  p_left_out_fields jsonb,
  p_omitted_rows jsonb DEFAULT '[]'::jsonb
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
  v_waits boolean;
  v_left_out text[];
  v_writable jsonb;
  v_omitted integer;
  v_now timestamptz;
  v_replay boolean;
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
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up', 'request_id', v_request_id);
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

  IF pg_catalog.jsonb_typeof(p_left_out_fields) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the fields to leave out are not a list' USING ERRCODE = '22023';
  END IF;

  v_left_out := ARRAY(SELECT DISTINCT f.field_key
                        FROM pg_catalog.jsonb_array_elements_text(p_left_out_fields) AS f (field_key));

  IF pg_catalog.cardinality(v_left_out) <> pg_catalog.jsonb_array_length(p_left_out_fields)
     OR (v_left_out <@ ARRAY(
           SELECT c.item ->> 'field'
             FROM pg_catalog.jsonb_array_elements(v_content #> '{mapping,columns}') AS c (item)
            WHERE c.item ->> 'field' IS NOT NULL)) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a field to leave out is not in the plan' USING ERRCODE = '22023';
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
            OR (s.planned = 'new' AND s.decision = 'add_as_new'));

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
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up', 'request_id', v_request_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import(
  p_tenant_id uuid,
  p_import_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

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
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed)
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
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_imports(
  p_tenant_id uuid,
  p_needs_attention boolean,
  p_kind text,
  p_status text,
  p_started_by uuid,
  p_from date,
  p_to date,
  p_page integer,
  p_page_size integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_zone text;
  v_answer jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  IF (p_needs_attention IS NOT NULL AND p_page >= 1 AND p_page_size BETWEEN 1 AND 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: this page of the list cannot be read'
      USING ERRCODE = '22023';
  END IF;

  v_zone := private.imports_ministry_time_zone(v_ctx.tenant_id);

  WITH listed AS MATERIALIZED (
    SELECT i.id, i.kind, i.name, i.created_by, i.created_at, i.row_count,
           CASE WHEN i.status = 'ready_to_review' AND i.plan_revision IS NULL THEN 'checking_file'
                ELSE i.status END AS status,
           CASE WHEN i.started_at IS NOT NULL THEN
             pg_catalog.jsonb_build_object(
               'added', i.written_count,
               'not_added', i.not_written_count,
               'filled_in', i.filled_in_count,
               'not_filled_in', i.not_filled_in_count,
               'no_change', coalesce(i.no_change_count, 0),
               'kept', coalesce(i.kept_count, 0) - coalesce(i.update_count - i.fill_in_count, 0)
                       + i.kept_outcome_count,
               'left_out', coalesce(i.left_out_count, 0),
               'held', coalesce(i.held_count, 0))
           END AS outcomes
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
                        'row_count', p.row_count,
                        'outcomes', p.outcomes,
                        'reversal_deadline', NULL)
                      ORDER BY p.created_at DESC, p.id DESC), '[]'::jsonb)
               FROM shown AS p
               JOIN starters AS s ON s.id = p.created_by))
    INTO STRICT v_answer
    FROM asked AS a;

  RETURN v_answer;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_duplicates(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_rows jsonb)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_filing boolean;
  v_unfinished boolean;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_filing := v_import.finished_at IS NOT NULL AND tenant_guard.import_still_files_duplicates(p_tenant_id, p_import_id);
  v_unfinished := v_import.finished_at IS NOT NULL AND NOT v_filing
    AND EXISTS (SELECT FROM tenant_guard.unfiled_import_rows(v_import));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'plan_revision', v_import.plan_revision,
    'waiting', v_filing,
    'unfinished', v_unfinished,
    'unfiled', CASE WHEN v_unfinished AND pg_catalog.jsonb_array_length(p_rows) > 0 THEN (
      SELECT coalesce(pg_catalog.jsonb_agg(u.row_number ORDER BY u.row_number), '[]'::jsonb)
        FROM tenant_guard.unfiled_import_rows(v_import) AS u(row_number)
       WHERE u.row_number IN (SELECT w.value::integer FROM pg_catalog.jsonb_array_elements_text(p_rows) AS w(value))
    ) ELSE '[]'::jsonb END,
    'fitted', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('row', s.row_number, 'record_ids', s.fitted_record_ids)
               ORDER BY s.row_number), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements_text(p_rows) AS wanted (value)
        JOIN public.imports_migration_staged_rows AS s
          ON s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.row_number = wanted.value::integer
       WHERE s.fitted_record_ids IS NOT NULL),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', d.row_number, 'added_record_id', o.added_record_id,
                 'duplicate_id', d.duplicate_id, 'duplicate_kind', d.duplicate_kind,
                 'other_record_id', d.other_record_id)
               ORDER BY d.row_number), '[]'::jsonb)
        FROM public.imports_migration_row_duplicates AS d
        JOIN public.imports_migration_row_outcomes AS o
          ON o.tenant_id = d.tenant_id
         AND o.environment = d.environment
         AND o.import_id = d.import_id
         AND o.row_number = d.row_number
       WHERE d.tenant_id = v_import.tenant_id
         AND d.environment = v_import.environment
         AND d.import_id = v_import.id
         AND d.row_number IN (SELECT wanted.value::integer FROM pg_catalog.jsonb_array_elements_text(p_rows) AS wanted)
         AND d.duplicate_id IS NOT NULL));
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

  IF v_held.outcome NOT IN ('held', 'authority_lost', 'ended') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_held.outcome = 'held' OR v_import.status = 'stopping' THEN 'found'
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
               'upload', tenant_guard.describe_import_upload(v_import.tenant_id, v_import.file_id),
               'mapping_version', v_import.mapping_version, 'content', p.content,
               'is_out_of_date',
               (v_import.plan_started_at >= pg_catalog.clock_timestamp() - interval '24 hours') IS NOT TRUE)
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.plan_revision) END);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk_sources(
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
  v_kind text;
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_sources_left_out text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT r.subject_type
    INTO v_kind
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id;

  IF v_kind = 'import_plan' THEN
    v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  ELSE
    v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  END IF;

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  v_sources_left_out := ARRAY(
    SELECT l.field_key
      FROM public.imports_migration_left_out_fields AS l
      JOIN public.imports_migration_plan_revisions AS p
        ON p.tenant_id = l.tenant_id
       AND p.environment = l.environment
       AND p.import_id = l.import_id
       AND p.revision = v_import.plan_revision
     CROSS JOIN pg_catalog.jsonb_array_elements(p.content::jsonb #> '{use,fields}') AS f (item)
     WHERE l.tenant_id = v_import.tenant_id
       AND l.environment = v_import.environment
       AND l.import_id = v_import.id
       AND f.item ->> 'key' = l.field_key
       AND f.item ->> 'kind' = 'source_id');

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'namespace', (
      SELECT pg_catalog.jsonb_build_object(
               'id', n.id, 'tenant_id', n.tenant_id, 'environment', n.environment,
               'source_system', n.source_system, 'installation', n.installation, 'mode', n.mode)
        FROM public.imports_migration_source_namespaces AS n
       WHERE n.tenant_id = v_import.tenant_id
         AND n.environment = v_import.environment
         AND n.id = v_import.source_namespace_id),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number,
                 'source_id', CASE WHEN pg_catalog.cardinality(v_sources_left_out) = 0 OR NOT EXISTS (
                    SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
                     WHERE e.item ->> 'field' = ANY (v_sources_left_out))
                   THEN s.file_source_id END,
                 'separate_from', CASE WHEN s.decision = 'add_as_new' THEN s.fitted_record_ids END,
                 'chosen', coalesce(s.decision = 'use_match' AND s.reason_code <> 'address_from_service', false))
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE v_kind = 'import' AND v_import.finished_at IS NULL
         AND NOT s.omitted_at_confirmation
         AND s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND (s.planned IN ('new', 'fill_in')
              OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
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
  v_is_stopping boolean;
  v_replay boolean;
  v_content jsonb;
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
    INTO STRICT v_content
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  v_left_out := ARRAY(
    SELECT l.field_key
      FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id
       AND l.environment = v_import.environment
       AND l.import_id = v_import.id
     ORDER BY l.recorded_at, l.field_key);

  v_restrictions := tenant_guard.import_fields_of_kinds(v_content, ARRAY['restriction']);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', v_import.row_count,
    'is_stopping', v_is_stopping,
    'is_filing', v_import.finished_at IS NOT NULL,
    'is_replay', v_replay,
    'plan_revision', v_import.plan_revision,
    'confirmed_on', (v_import.confirmed_at AT TIME ZONE 'UTC')::date,
    'use', v_content -> 'use',
    'left_out_fields', pg_catalog.to_jsonb(v_left_out),
    'lost_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(l.field_key ORDER BY l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id
         AND l.reason_code = 'right_ended'),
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
                                         'result', c.item -> 'result')) ORDER BY c.place), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) WITH ORDINALITY AS c (item, place)
                                 WHERE NOT (c.item ->> 'field' = ANY (v_left_out))),
                              'withheld_changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) AS c (item)
                                 WHERE c.item -> 'kept' = 'false'::jsonb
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
  v_new record;
  v_open bigint;
  v_left bigint;
  v_lost boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome NOT IN ('held', 'authority_lost') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  -- What was written exists, so that is recorded also without the right. A refused row
  -- then stays undecided: whoever resumes gets it decided again under their own right.
  v_lost := v_held.outcome = 'authority_lost'
    OR (v_import.status = 'stopping' AND v_import.importing_stopped = 'authority_lost');
  v_lease := v_held.lease;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  IF v_held.outcome = 'authority_lost' AND v_import.status <> 'stopping' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  IF v_import.status NOT IN ('importing', 'stopping') THEN
    RAISE EXCEPTION 'imports: the import is not importing' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_outcomes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the outcomes are not a list' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_planned
    FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer, outcome text, reason_code text, added_record_id uuid)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = g.row_number
     AND (NOT s.omitted_at_confirmation OR (
          g.outcome IN ('not_added', 'not_filled_in') AND g.reason_code = 'changed_since_check'
          AND g.added_record_id IS NULL))
     AND CASE s.planned
           WHEN 'new' THEN g.outcome IN ('added', 'not_added')
           WHEN 'fill_in' THEN g.outcome IN ('filled_in', 'not_filled_in', 'kept')
           WHEN 'kept' THEN g.outcome IN ('not_filled_in', 'kept') AND s.changes @> '[{"kept": false}]'::jsonb
           ELSE false END
     AND s.position > v_from
     AND s.position <= LEAST(v_from + v_lease.chunk_size, v_import.handed_out_to);

  IF v_planned <> pg_catalog.jsonb_array_length(p_outcomes) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  WITH recorded AS (
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, saved_with_kept, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id,
           g.row_number, g.outcome, g.reason_code, g.added_record_id, coalesce(g.saved_with_kept, false), 'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid, saved_with_kept boolean)
     WHERE NOT v_lost OR g.outcome NOT IN ('not_added', 'not_filled_in')
    ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING
    RETURNING row_number, outcome, reason_code, saved_with_kept
  )
  SELECT pg_catalog.count(*) AS found,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'added') AS added,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_added') AS not_added,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'filled_in') AS filled_in,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_filled_in') AS not_filled_in,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'kept') AS kept,
         pg_catalog.count(*) FILTER (WHERE r.saved_with_kept) AS kept_saved,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'kept' AND s.planned = 'fill_in') AS moved,
         pg_catalog.count(*) FILTER (WHERE r.outcome NOT IN ('not_added', 'not_filled_in')
                                        AND r.reason_code IS NOT NULL) AS incomplete
    INTO v_new
    FROM recorded AS r
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = r.row_number;

  IF v_new.found > 0 THEN
    v_open := v_import.new_count + coalesce(v_import.update_count, 0)
              - v_import.written_count - v_import.not_written_count - v_import.filled_in_count
              - v_import.not_filled_in_count - v_import.kept_outcome_count - v_new.found;
    v_left := v_import.not_written_count + v_import.not_filled_in_count + v_import.incomplete_count
              + v_new.not_added + v_new.not_filled_in + v_new.incomplete
              + coalesce(v_import.left_out_count, 0) + coalesce(v_import.held_count, 0);

    UPDATE public.imports_migration_imports AS i
       SET written_count = i.written_count + v_new.added,
           not_written_count = i.not_written_count + v_new.not_added,
           filled_in_count = i.filled_in_count + v_new.filled_in,
           not_filled_in_count = i.not_filled_in_count + v_new.not_filled_in,
           kept_outcome_count = i.kept_outcome_count + v_new.kept,
           kept_saved_count = i.kept_saved_count + v_new.kept_saved,
           moved_to_kept_count = i.moved_to_kept_count + v_new.moved,
           incomplete_count = i.incomplete_count + v_new.incomplete,
           status = CASE WHEN v_open > 0 THEN i.status
                         WHEN v_left = 0 THEN 'done'
                         ELSE 'needs_attention' END,
           finished_at = CASE WHEN v_open > 0 THEN NULL ELSE pg_catalog.clock_timestamp() END,
           importing_stopped = CASE WHEN v_open > 0 THEN i.importing_stopped END,
           writing_token = CASE WHEN v_open > 0 THEN i.writing_token END,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;

    IF v_import.status NOT IN ('importing', 'stopping') THEN
      PERFORM tenant_guard.request_next_import(v_import.tenant_id);
    END IF;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'tenant_id', v_import.tenant_id,
    'status', v_import.status,
    'written_count', v_import.written_count,
    'not_written_count', v_import.not_written_count);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.record_import_lost_fields(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_fields jsonb,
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
    tenant_id, environment, import_id, field_key, reason_code, first_row, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id,
         f.field_key, 'right_ended', pg_catalog.min(s.row_number), 'run_evidence'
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
     AND EXISTS (
       SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
        WHERE e.item ->> 'field' = f.field_key)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = s.tenant_id
          AND o.environment = s.environment
          AND o.import_id = s.import_id
          AND o.row_number = s.row_number)
   GROUP BY f.field_key
  ON CONFLICT (tenant_id, environment, import_id, field_key) DO NOTHING;

  RETURN v_recorded;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_waiting_import(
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
  v_status text;
  v_stopped text;
  v_id uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT i.status, i.importing_stopped, i.id
    INTO v_status, v_stopped, v_id
    FROM public.workflow_dispatch_requests AS r
    JOIN public.imports_migration_imports AS i
      ON i.tenant_id = r.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id::text = r.subject_id
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import';

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'tenant_id', p_tenant_id, 'is_waiting', v_status = 'waiting_to_start',
    'is_stopping', v_status = 'stopping',
    'is_filing', v_status IN ('done', 'needs_attention', 'stopped', 'failed') AND tenant_guard.import_still_files_duplicates(p_tenant_id, v_id),
    'has_ended', v_status IN ('stopped', 'failed') OR (v_status = 'needs_attention' AND v_stopped IS NOT NULL));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.start_waiting_import(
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
  v_on boolean;
  v_outcome text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, NULL, false);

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
$$;

CREATE OR REPLACE FUNCTION tenant_guard.stop_import_job(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_code text,
  p_only_waiting boolean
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
  v_status text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_code IS NULL THEN
    RAISE EXCEPTION 'imports: a stop has a reason' USING ERRCODE = '22023';
  END IF;

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, NULL, false);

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
$$;

CREATE OR REPLACE FUNCTION tenant_guard.request_waiting_import(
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
  v_import public.imports_migration_imports%ROWTYPE;
  v_request_id uuid;
  v_end record;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM r.id
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import'
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- A delivery that died before reporting an abandoned filing is picked up by the scan.
  IF EXISTS (
    SELECT FROM public.workflow_dispatch_requests AS r
      JOIN public.imports_migration_imports AS i
        ON i.tenant_id = r.tenant_id AND i.id::text = r.subject_id AND i.environment = private.imports_environment()
     WHERE r.id = p_dispatch_request_id AND r.tenant_id = p_tenant_id AND r.status = 'dead_letter'
       AND i.finished_at IS NOT NULL AND NOT i.filing_given_up AND i.written_count > 0
       AND NOT EXISTS (
         SELECT FROM public.workflow_dispatch_requests AS next
          WHERE next.tenant_id = r.tenant_id AND next.subject_id = r.subject_id
            AND next.subject_type = r.subject_type AND next.created_at > r.created_at)) THEN
    v_answer := tenant_guard.give_up_import(p_tenant_id, p_dispatch_request_id, NULL);
    IF v_answer ? 'failure' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'nothing_to_request', 'tenant_id', p_tenant_id, 'failure', v_answer -> 'failure');
    END IF;
  END IF;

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

  IF v_request_id IS NULL THEN
    RETURN v_answer || pg_catalog.jsonb_build_object('outcome', 'nothing_to_request');
  END IF;

  RETURN (
    SELECT v_answer || pg_catalog.jsonb_build_object('outcome', 'requested', 'request', pg_catalog.to_jsonb(r))
      FROM public.workflow_dispatch_requests AS r
     WHERE r.id = v_request_id
       AND r.tenant_id = p_tenant_id);
END;
$$;

CREATE FUNCTION tenant_guard.stop_claimed_import(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_code text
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

  IF (p_code IN ('authority_lost', 'write_not_confirmed')) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: invalid stop reason' USING ERRCODE = '22023';
  END IF;

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome NOT IN ('held', 'authority_lost') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  PERFORM tenant_guard.ask_import_to_stop(v_import, p_code);

  UPDATE public.imports_migration_imports AS i
     SET writing_token = NULL
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
     AND i.status = 'stopping';

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN FOUND THEN 'stopping' ELSE 'stopped' END, 'tenant_id', p_tenant_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.stop_claimed_import(uuid, uuid, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_claimed_import(uuid, uuid, bigint, text) TO service_role;

CREATE FUNCTION tenant_guard.settle_import_stop(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_is_sure boolean,
  p_wrote_part boolean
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
  v_from bigint;
  v_unknown boolean;
  v_reason text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  v_import := v_held.import;

  IF v_held.outcome NOT IN ('held', 'authority_lost') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  IF v_import.status = 'stopping' THEN
    v_from := ((v_held.lease).chunk_key::bigint - 1) * (v_held.lease).chunk_size;
    v_unknown := tenant_guard.import_has_unknown_rows(v_import);

    IF v_import.writing_token IS NOT NULL THEN
      RAISE EXCEPTION 'imports: close the batch before looking up writes' USING ERRCODE = '22023';
    END IF;

    IF p_is_sure IS TRUE AND v_unknown AND v_import.handed_out_to <> v_from + (v_held.lease).chunk_size THEN
      RAISE EXCEPTION 'imports: the rows to look up are in another chunk' USING ERRCODE = '22023';
    END IF;

    PERFORM tenant_guard.end_import(
      v_import,
      CASE WHEN v_unknown AND p_is_sure IS NOT TRUE THEN 'write_not_confirmed' END,
      CASE WHEN v_unknown AND p_is_sure IS TRUE THEN v_from::integer ELSE v_import.handed_out_to END,
      p_wrote_part);
  END IF;

  SELECT i.importing_stopped
    INTO v_reason
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'settled', 'tenant_id', p_tenant_id, 'reason', v_reason,
    'is_filing', tenant_guard.import_still_files_duplicates(p_tenant_id, v_import.id));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.settle_import_stop(uuid, uuid, bigint, boolean, boolean) TO service_role;

-- Called when a delivery has no retry left. It decides and closes in one transaction, or it
-- leaves the request its deadline and remaining sends. While waiting, remember which handoff
-- actually reached a worker and failed. An undelivered retry has a newer token and can be
-- requested again. Pausing gives a send back and never calls this function.
CREATE FUNCTION tenant_guard.give_up_import(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_held_token bigint
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_unchanged jsonb;
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_is_newest boolean;
  v_end record;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_unchanged := pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT r.*
    INTO v_request
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import'
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT l.*
    INTO v_lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = 'import'
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer
     FOR UPDATE OF l;

  -- A delivery that never claimed names no token. It is the newest one while no other delivery
  -- of its request has claimed either.
  v_is_newest := CASE
    WHEN p_held_token IS NULL THEN v_lease.dispatch_request_id IS DISTINCT FROM p_dispatch_request_id
    ELSE (v_lease.dispatch_request_id = p_dispatch_request_id
          AND v_lease.fencing_token = p_held_token) IS TRUE END;

  -- A dead letter has no send left, so no newer delivery can come.
  IF v_request.status = 'processing'
     OR (v_request.status <> 'dead_letter' AND (NOT v_is_newest OR v_lease.status = 'completed')) THEN
    RETURN v_unchanged;
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id::text = v_request.subject_id
     AND i.plan_revision::text = v_request.context ->> 'planRevision'
     AND (i.status IN ('waiting_to_start', 'importing', 'stopping')
          OR (v_request.status = 'dead_letter' AND i.finished_at IS NOT NULL AND NOT i.filing_given_up))
     FOR UPDATE OF i;

  IF NOT FOUND
     OR tenant_guard.import_has_open_request(v_import, p_dispatch_request_id)
     OR EXISTS (
       SELECT FROM public.workflow_chunk_leases AS l
        WHERE l.tenant_id = p_tenant_id
          AND l.subject_type = 'import'
          AND l.subject_id = v_request.subject_id
          AND l.status = 'leased'
          AND l.lease_expires_at > pg_catalog.clock_timestamp()
          AND (p_held_token IS NOT NULL
               AND l.dispatch_request_id = p_dispatch_request_id
               AND l.fencing_token = p_held_token) IS NOT TRUE) THEN
    RETURN v_unchanged;
  END IF;

  IF v_import.finished_at IS NOT NULL THEN
    IF v_import.importing_stopped = 'authority_lost'
       OR NOT EXISTS (SELECT FROM tenant_guard.unfiled_import_rows(v_import)) THEN
      RETURN v_unchanged;
    END IF;

    UPDATE public.imports_migration_imports AS i
       SET filing_given_up = true
     WHERE i.tenant_id = p_tenant_id AND i.environment = v_import.environment AND i.id = v_import.id;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'given_up', 'tenant_id', p_tenant_id,
      'failure', pg_catalog.jsonb_build_object('import_id', v_import.id, 'code', 'repeated_failure'));
  END IF;

  IF v_import.status = 'waiting_to_start' THEN
    IF v_request.status <> 'dead_letter' THEN
      IF p_held_token IS NOT NULL THEN
        UPDATE public.imports_migration_imports AS i
           SET failed_start_token = p_held_token
         WHERE i.tenant_id = v_import.tenant_id
           AND i.environment = v_import.environment
           AND i.id = v_import.id;
      END IF;
      RETURN v_unchanged;
    END IF;

    IF (v_request.last_error_code = 'workflow_chunk_abandoned'
        AND v_lease.dispatch_request_id = p_dispatch_request_id
        AND v_lease.fencing_token = v_import.failed_start_token) IS NOT TRUE THEN
      RETURN v_unchanged;
    END IF;
  END IF;

  -- A request that was sent directly is still pending, and the scan would send it again. The
  -- worker has it, so it was sent. Its chunk is stopped by the function every job stops with.
  IF v_request.status IN ('pending', 'failed') THEN
    PERFORM tenant_guard.record_workflow_dispatch_outcome(
      p_tenant_id, p_dispatch_request_id, true, v_request.event_ids, NULL, NULL, NULL);
  END IF;

  PERFORM tenant_guard.claim_workflow_chunk(
    p_tenant_id, p_dispatch_request_id, NULL, p_held_token => p_held_token, p_stop => true);

  v_end := tenant_guard.give_up_running_import(v_import);
  IF v_end.failure IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'given_up', 'tenant_id', p_tenant_id, 'failure', v_end.failure);
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'given_up', 'tenant_id', p_tenant_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.give_up_import(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.give_up_import(uuid, uuid, bigint) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_expected_revision integer,
  p_may_wait boolean,
  p_left_out_fields jsonb,
  p_omitted_rows jsonb DEFAULT '[]'::jsonb
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_data_import(
    p_tenant_id, p_operation_id, p_import_id, p_plan_revision, p_expected_revision, p_may_wait, p_left_out_fields, p_omitted_rows);
$$;

ALTER FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean, jsonb, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.end_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_wish text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.end_data_import(p_tenant_id, p_operation_id, p_import_id, p_wish);
$$;

ALTER FUNCTION public.end_data_import(uuid, uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.end_data_import(uuid, uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.stop_claimed_import(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_code text
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.stop_claimed_import(v_tenant, p_dispatch_request_id, p_fencing_token, p_code);
END;
$$;

ALTER FUNCTION public.stop_claimed_import(uuid, uuid, bigint, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stop_claimed_import(uuid, uuid, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stop_claimed_import(uuid, uuid, bigint, text) TO service_role;

CREATE FUNCTION public.settle_import_stop(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_is_sure boolean,
  p_wrote_part boolean
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.settle_import_stop(v_tenant, p_dispatch_request_id, p_fencing_token, p_is_sure, p_wrote_part);
END;
$$;

ALTER FUNCTION public.settle_import_stop(uuid, uuid, bigint, boolean, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.settle_import_stop(uuid, uuid, bigint, boolean, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.settle_import_stop(uuid, uuid, bigint, boolean, boolean) TO service_role;

CREATE FUNCTION public.give_up_import(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_held_token bigint
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.give_up_import(v_tenant, p_dispatch_request_id, p_held_token);
END;
$$;

ALTER FUNCTION public.give_up_import(uuid, uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.give_up_import(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.give_up_import(uuid, uuid, bigint) TO service_role;

-- One request for each ministry that has an import whose last request was given up. The scan
-- reads this across the organizations, so it reads the ledger alone and gives identifiers only;
-- request_waiting_import decides inside the ministry whether an import still waits for help.
-- The order is by chance: a scan that is full can't leave the same ones out every time.
CREATE OR REPLACE FUNCTION public.list_given_up_import_starts(
  p_limit integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('tenant_id', g.tenant_id, 'request_id', g.id)), '[]'::jsonb)
    FROM (
      SELECT o.tenant_id, o.id
        FROM (
          SELECT DISTINCT ON (r.tenant_id) r.tenant_id, r.id
            FROM public.workflow_dispatch_requests AS r
           WHERE r.status = 'dead_letter'
             AND coalesce(r.dead_letter_at, r.created_at) >= pg_catalog.now() - interval '30 days'
             AND r.workflow_name = 'workflows/chunk.requested'
             AND r.subject_type = 'import'
             AND NOT EXISTS (
               SELECT FROM public.workflow_dispatch_requests AS n
                WHERE n.tenant_id = r.tenant_id
                  AND n.subject_type = r.subject_type
                  AND n.subject_id = r.subject_id
                  AND n.created_at > r.created_at)
           ORDER BY r.tenant_id, r.created_at DESC
        ) AS o
       ORDER BY pg_catalog.random()
       LIMIT GREATEST(p_limit, 0)
    ) AS g;
$$;

CREATE OR REPLACE FUNCTION public.admin_workflow_run_summaries()
RETURNS TABLE (
  dispatch_request_id UUID,
  product_area TEXT,
  workflow_name TEXT,
  subject_type TEXT,
  subject_id TEXT,
  state TEXT,
  attempts INTEGER,
  last_error_code TEXT,
  created_at TIMESTAMPTZ,
  dispatched_at TIMESTAMPTZ
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
BEGIN
  v_tenant_id := authz.current_tenant_id();
  IF v_tenant_id IS NULL
     OR (authz.assignment_holds('admin.dashboard.access')) IS NOT TRUE THEN
    RAISE EXCEPTION 'Workflow summaries require Mission Control dashboard access in the selected tenant.'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY SELECT * FROM tenant_guard.admin_workflow_run_summaries(v_tenant_id);
END;
$$;

NOTIFY pgrst, 'reload schema';

COMMIT;
