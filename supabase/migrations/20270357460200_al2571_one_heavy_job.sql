-- EXPAND-EXCEPTION: confirm_data_import is dropped and made again with one more argument, which says if the import may wait. The running release can't reach the old one: no kind of import is switched on for any organization and People import has no live owner (LIVE_IMPORT_OWNERS), so its Confirm is refused before the database is asked. The status trigger and four CHECK constraints are dropped and made again wider in the same transaction. The REVOKEs clear default grants of the functions this file creates. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2571
-- AL-2571 (P30-E15, part B). Phase 30: one heavy job for each ministry.
--
-- 1. The place of a ministry is the state of its import, not a second record. At most one
--    import of an organization and environment is importing and not paused: a partial
--    unique index holds that, and the advisory lock 'imports_active:<organization>' puts
--    the decisions in order. A worker that dies leaves nothing to clean up: its chunk
--    lease runs out and the recovery scan goes on with the same import.
-- 2. tenant_guard.running_heavy_job is the one answer to "what is running for this ministry".
--    It has two sources, the imports and the first importer (AL-2686). A paused import
--    (importing_stopped) starts no further batch and never ends by itself, so it does not count.
--    It gives the name of the person who confirmed as the other staff screens do, and no
--    name when that person's record is restricted.
--    tenant_guard.paused_import_still_writes answers for the last batch of such an import:
--    until its chunk lease ends, nothing else starts and a new Confirm waits.
--    import_still_files_duplicates holds the place until filing ends or the request loses
--    its deadline or goes to dead letter. A stop can clear the deadline even on a pending send.
-- 3. public.imports_migration_imports: the status waiting_to_start for a confirmed import
--    whose turn has not come, the status stopped for a waiting import that needs a person,
--    and started_at, when it began to write.
-- 4. confirm_data_import takes p_may_wait, the rule of the import's own profile. While
--    another import runs or waits, the import waits, or is refused when it may not wait.
--    This includes a job of the first importer.
-- 5. tenant_guard.request_next_import writes the first chunk's request of the oldest
--    waiting import when no import runs. It is called in the transaction in which an import
--    ends, is paused or is stopped. That request holds identifiers only. While the start is
--    not possible yet, the request stays open and the recovery scan sends it again. A request
--    that was given up starts nothing any more, also when a late event of it arrives.
-- 6. Worker wrappers verify the expected ministry against the dispatch request before entry.
--    read_waiting_import says if an import still waits, before
--    anything about the person is asked. start_waiting_import proves the assignment of the
--    person who confirmed, checks the kind, the age of the plan and the place, and starts
--    the import in the same transaction. stop_import_job stores why an import can't go on:
--    a waiting import becomes stopped, a running one is paused. With p_only_waiting it
--    changes nothing once the import runs.
-- 7. The way back when a start request was given up: the recovery scan reads
--    public.list_given_up_import_starts, which looks at the ledger alone, and calls the worker
--    entry request_waiting_import for each ministry in a transaction of its own, because
--    tenant_guard.enter admits one organization in a transaction. That entry only calls
--    request_next_import, so it asks for nothing while an import runs or a request is open.
-- 8. Replaced with the same signature, owner and grants: private.guard_imports_migration_import,
--    private.guard_first_importer_start, tenant_guard.hold_import, read_import_job,
--    record_import_outcomes, read_data_import, read_data_imports, list_sweep_artifacts and
--    private.imports_deletion_rule_version, which is 3 from here on. read_import_job also
--    gives the stored upload of an import that waits. For the Retention sweep a stopped import
--    has ended: nothing of it was written, so its rows and its held rows wait for nobody.
--    The sweep keeps a waiting or running import and its uploads in use through duplicate filing.
--    Version 3 digest: 9fc1c04f1c7231b2deb3b280fb528b54527b1e34acb79c1dcadfc12e27fd576e.
--
-- 9. The Imports list shows results once writing starts. A stopped import needs attention.
--
-- Lock order: the dispatch request, its lease, the organization, the assignment, the own
-- import, the advisory lock. Another import is read after that lock and never locked.
--
-- Locks of this file: ALTER TABLE, the trigger and the index take at most ACCESS EXCLUSIVE
-- on the imports, which hold no row, until COMMIT. Each lock waits at most five seconds.
-- The field policy insert takes ROW EXCLUSIVE.
--
-- No kind is switched on and there are no live owners. No import can have been confirmed.
-- If one was confirmed, the started_at check stops this file with 23514 and nothing changes.
-- Recovery. A second run stops at ADD COLUMN started_at (42701) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('tenant_guard.running_heavy_job(uuid)') IS NOT NULL;
-- Down: rollback_20270357460200_al2571_one_heavy_job.sql, only while no import has been
-- confirmed and no check runs.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN started_at timestamptz,
  DROP CONSTRAINT imports_migration_imports_status_check,
  ADD CONSTRAINT imports_migration_imports_status_check
    CHECK (status IN ('draft', 'checking_file', 'ready_to_review', 'waiting_to_start', 'importing', 'done',
                      'needs_attention', 'stopped')),
  ADD CONSTRAINT imports_migration_imports_started_check
    CHECK ((started_at IS NOT NULL) = (status IN ('importing', 'done', 'needs_attention'))),
  DROP CONSTRAINT imports_migration_imports_confirmed_check,
  ADD CONSTRAINT imports_migration_imports_confirmed_check
    CHECK (pg_catalog.num_nonnulls(confirmed_by, confirmed_at, acting_profile_id, acting_needs,
             file_sha256, plan_sha256, schema_version, profile_id, profile_version, mapped_fields)
           = CASE WHEN status IN ('waiting_to_start', 'importing', 'done', 'needs_attention', 'stopped')
                  THEN 10 ELSE 0 END),
  DROP CONSTRAINT imports_migration_imports_pause_check,
  ADD CONSTRAINT imports_migration_imports_pause_check
    CHECK (CASE status WHEN 'importing' THEN true
                       WHEN 'stopped' THEN importing_stopped IS NOT NULL
                       ELSE importing_stopped IS NULL END),
  DROP CONSTRAINT imports_migration_imports_end_check,
  ADD CONSTRAINT imports_migration_imports_end_check
    CHECK (CASE
             WHEN status IN ('done', 'needs_attention') THEN
               finished_at IS NOT NULL
               AND written_count + not_written_count = new_count
               AND filled_in_count + not_filled_in_count + kept_outcome_count = coalesce(update_count, 0)
               AND (status = 'done')
                   = (not_written_count + not_filled_in_count + incomplete_count
                      + coalesce(left_out_count, 0) + coalesce(held_count, 0) = 0)
             WHEN status IN ('waiting_to_start', 'stopped') THEN
               (finished_at IS NOT NULL) = (status = 'stopped')
               AND written_count + not_written_count + filled_in_count + not_filled_in_count
                   + kept_outcome_count = 0
             ELSE finished_at IS NULL
           END);

CREATE UNIQUE INDEX imports_migration_imports_one_running
  ON public.imports_migration_imports (tenant_id, environment)
  WHERE status = 'importing' AND importing_stopped IS NULL;

DROP TRIGGER imports_migration_imports_status_forward_only ON public.imports_migration_imports;
CREATE TRIGGER imports_migration_imports_status_forward_only
  AFTER UPDATE ON public.imports_migration_imports
  FOR EACH ROW EXECUTE FUNCTION private.imports_migration_forward_only(
    'status',
    '{"states": ["draft", "checking_file", "ready_to_review", "waiting_to_start", "importing", "done", "needs_attention", "stopped"], "forward": ["draft>checking_file", "checking_file>ready_to_review", "ready_to_review>importing", "ready_to_review>waiting_to_start", "waiting_to_start>importing", "waiting_to_start>stopped", "importing>done", "importing>needs_attention"], "terminal": ["done", "needs_attention", "stopped"]}'
  );
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_status_forward_only;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_imports', 'started_at', surfaces.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.running_heavy_job(p_tenant_id uuid)
RETURNS TABLE (import_id uuid, kind text, started_at timestamptz, started_by_name text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT i.id, i.kind, i.started_at,
         CASE WHEN EXISTS (
                SELECT FROM public.account_links AS l
                  JOIN public.parties AS p ON p.tenant_id = l.tenant_id AND p.id = l.party_id
                 WHERE l.tenant_id = i.tenant_id
                   AND l.user_id = i.confirmed_by
                   AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE) THEN NULL
              ELSE NULLIF(private.profile_display_name(i.confirmed_by), i.confirmed_by::text) END
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.status = 'importing'
     AND i.importing_stopped IS NULL
  UNION ALL
  (SELECT NULL, NULL, NULL, NULL
     FROM private.import_batches AS b
    WHERE b.tenant_id = p_tenant_id
      AND (b.state IN ('committing', 'reversing')
           OR (b.state = 'paused' AND b.phase IN ('apply', 'reverse')))
    LIMIT 1);
$$;

COMMENT ON FUNCTION tenant_guard.running_heavy_job(uuid) IS
  'What is running for one ministry now (AL-2571): its import that writes, and the first importer as a row without an import. A paused import does not count; paused_import_still_writes says if it still writes. For tenant_guard only.';
ALTER FUNCTION tenant_guard.running_heavy_job(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.running_heavy_job(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.running_heavy_job(uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.paused_import_still_writes(p_tenant_id uuid)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT
      FROM public.workflow_chunk_leases AS l
      JOIN public.imports_migration_imports AS i
        ON i.tenant_id = l.tenant_id
       AND i.id::text = l.subject_id
     WHERE l.tenant_id = p_tenant_id
       AND l.subject_type = 'import'
       AND l.status = 'leased'
       AND l.lease_expires_at > pg_catalog.clock_timestamp()
       AND i.environment = private.imports_environment()
       AND i.status = 'importing'
       AND i.importing_stopped IS NOT NULL);
$$;

COMMENT ON FUNCTION tenant_guard.paused_import_still_writes(uuid) IS
  'Whether a paused import of one ministry still holds the lease of a chunk, so that its last batch may still be written (AL-2571). For tenant_guard only.';
ALTER FUNCTION tenant_guard.paused_import_still_writes(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.paused_import_still_writes(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.paused_import_still_writes(uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.import_still_files_duplicates(p_tenant_id uuid, p_import_id uuid DEFAULT NULL)
RETURNS boolean
LANGUAGE sql
STABLE
SECURITY INVOKER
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
     WHERE i.status IN ('done', 'needs_attention')
       AND s.planned = 'new' AND s.reason_code IS NOT NULL
       AND o.outcome = 'added'
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_row_duplicates AS d
          WHERE d.tenant_id = s.tenant_id AND d.environment = s.environment
            AND d.import_id = s.import_id AND d.row_number = s.row_number));
$$;

ALTER FUNCTION tenant_guard.import_still_files_duplicates(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_still_files_duplicates(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_still_files_duplicates(uuid, uuid) TO tenant_guard;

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
    'not_written_count', 'filled_in_count', 'not_filled_in_count', 'kept_outcome_count',
    'moved_to_kept_count', 'incomplete_count', 'acting_profile_id', 'acting_needs', 'importing_stopped',
    'started_at', 'finished_at', 'name', 'file_name'];
  v_when_finished text[] := ARRAY['name', 'file_name'];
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

  IF (OLD.status IN ('done', 'needs_attention', 'stopped')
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

  IF NEW.status IN ('done', 'needs_attention')
     AND OLD.status NOT IN ('done', 'needs_attention')
     AND (NEW.written_count, NEW.not_written_count, NEW.filled_in_count, NEW.not_filled_in_count,
          NEW.kept_outcome_count, NEW.moved_to_kept_count, NEW.incomplete_count) <> (
       SELECT pg_catalog.count(*) FILTER (WHERE o.outcome = 'added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'filled_in'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_filled_in'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'kept'),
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
  ) OR tenant_guard.paused_import_still_writes(NEW.tenant_id)
    OR tenant_guard.import_still_files_duplicates(NEW.tenant_id) THEN
    RAISE EXCEPTION 'people_import_running' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION tenant_guard.request_next_import(p_tenant_id uuid)
RETURNS uuid
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_key text;
  v_request_id uuid;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || p_tenant_id::text, 0));

  -- The first importer doesn't stop this: the start waits for it and the request stays open.
  IF EXISTS (SELECT FROM tenant_guard.running_heavy_job(p_tenant_id) AS j WHERE j.import_id IS NOT NULL) THEN
    RETURN NULL;
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.status = 'waiting_to_start'
   ORDER BY i.confirmed_at, i.id
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN NULL;
  END IF;

  PERFORM
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.subject_type = 'import'
     AND r.subject_id = v_import.id::text
     AND (r.status IN ('pending', 'failed')
          OR (r.status = 'dispatched' AND r.lease_expires_at IS NOT NULL));

  IF FOUND THEN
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
$$;
ALTER FUNCTION tenant_guard.request_next_import(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.request_next_import(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_next_import(uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.stop_import(p_import public.imports_migration_imports, p_code text)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.imports_migration_imports AS i
     SET status = CASE i.status WHEN 'waiting_to_start' THEN 'stopped' ELSE i.status END,
         finished_at = CASE i.status WHEN 'waiting_to_start' THEN pg_catalog.clock_timestamp() END,
         importing_stopped = p_code,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_import.tenant_id
     AND i.environment = p_import.environment
     AND i.id = p_import.id
     AND i.status IN ('waiting_to_start', 'importing')
     AND i.importing_stopped IS NULL;

  IF FOUND THEN
    PERFORM tenant_guard.request_next_import(p_import.tenant_id);
  END IF;
END;
$$;
ALTER FUNCTION tenant_guard.stop_import(public.imports_migration_imports, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.stop_import(public.imports_migration_imports, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_import(public.imports_migration_imports, text) TO tenant_guard;

-- The sweep's rules change with the next function, so each class is report-only until a run has
-- reported it by the new rules and an operator has set it again.
CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 3;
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
                AND (i.status = 'stopped'
                     OR (i.status IN ('done', 'needs_attention')
                         AND i.written_count + i.not_written_count = i.new_count)) IS NOT TRUE THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status IN ('done', 'needs_attention')
                AND tenant_guard.import_still_files_duplicates(i.tenant_id, i.id) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status <> 'stopped' AND EXISTS (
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
          AND import.status <> 'stopped'
          AND (import.status <> 'waiting_to_start'
               OR (p_needs_lease IS FALSE AND v_request.status <> 'dead_letter'))) IS TRUE THEN 'held'
    ELSE 'replaced'
  END;

  IF outcome = 'held' AND (v_proved IS NOT TRUE OR import.importing_stopped IS NOT NULL) THEN
    outcome := 'authority_lost';

    PERFORM tenant_guard.stop_import(import, outcome);
  END IF;
END;
$$;

DROP FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer);

CREATE FUNCTION tenant_guard.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_expected_revision integer,
  p_may_wait boolean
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
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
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
    OR tenant_guard.paused_import_still_writes(v_ctx.tenant_id)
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
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean) TO authenticated;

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
    'import', pg_catalog.to_jsonb(v_import),
    'time_zone', private.imports_ministry_time_zone(v_import.tenant_id),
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
         AND m.version = v_import.mapping_version));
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
     WHERE (NOT p_needs_attention OR l.status IN ('needs_attention', 'stopped'))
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

  -- What was written exists, so that is recorded also without the right. A refused row
  -- then stays undecided: whoever resumes gets it decided again under their own right.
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
    FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer, outcome text)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = g.row_number
     AND CASE s.planned
           WHEN 'new' THEN g.outcome IN ('added', 'not_added')
           WHEN 'fill_in' THEN g.outcome IN ('filled_in', 'not_filled_in', 'kept')
           WHEN 'kept' THEN g.outcome IN ('not_filled_in', 'kept') AND s.changes @> '[{"kept": false}]'::jsonb
           ELSE false END
     AND s.position > v_from
     AND s.position <= v_from + v_lease.chunk_size;

  IF v_planned <> pg_catalog.jsonb_array_length(p_outcomes) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  WITH recorded AS (
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id,
           g.row_number, g.outcome, g.reason_code, g.added_record_id, 'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid)
     WHERE NOT v_lost OR g.outcome NOT IN ('not_added', 'not_filled_in')
    ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING
    RETURNING row_number, outcome, reason_code
  )
  SELECT pg_catalog.count(*) AS found,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'added') AS added,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_added') AS not_added,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'filled_in') AS filled_in,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_filled_in') AS not_filled_in,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'kept') AS kept,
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
           moved_to_kept_count = i.moved_to_kept_count + v_new.moved,
           incomplete_count = i.incomplete_count + v_new.incomplete,
           status = CASE WHEN v_open > 0 THEN 'importing'
                         WHEN v_left = 0 THEN 'done'
                         ELSE 'needs_attention' END,
           finished_at = CASE WHEN v_open > 0 THEN NULL ELSE pg_catalog.clock_timestamp() END,
           importing_stopped = CASE WHEN v_open > 0 THEN i.importing_stopped END,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;

    IF v_import.status <> 'importing' THEN
      PERFORM tenant_guard.request_next_import(v_import.tenant_id);
    END IF;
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

CREATE FUNCTION tenant_guard.read_waiting_import(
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
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT i.status
    INTO v_status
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
    'outcome', 'found', 'tenant_id', p_tenant_id, 'is_waiting', v_status = 'waiting_to_start');
END;
$$;

CREATE FUNCTION tenant_guard.start_waiting_import(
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

  IF v_held.outcome <> 'held' THEN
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
      PERFORM tenant_guard.stop_import(v_import, v_outcome);
    ELSIF EXISTS (SELECT FROM tenant_guard.running_heavy_job(p_tenant_id))
       OR tenant_guard.paused_import_still_writes(p_tenant_id)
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

CREATE FUNCTION tenant_guard.stop_import_job(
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
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_code IS NULL THEN
    RAISE EXCEPTION 'imports: a stop has a reason' USING ERRCODE = '22023';
  END IF;

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  -- Another delivery may have started the import while this one checked it.
  IF p_only_waiting IS NOT FALSE AND v_import.status <> 'waiting_to_start' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  END IF;

  PERFORM tenant_guard.stop_import(v_import, p_code);

  RETURN pg_catalog.jsonb_build_object('outcome', 'stopped', 'tenant_id', p_tenant_id);
END;
$$;

CREATE FUNCTION tenant_guard.request_waiting_import(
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
  v_request_id uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import'
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_request_id := tenant_guard.request_next_import(p_tenant_id);

  IF v_request_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_to_request', 'tenant_id', p_tenant_id);
  END IF;

  RETURN (
    SELECT pg_catalog.jsonb_build_object(
             'outcome', 'requested', 'tenant_id', p_tenant_id, 'request', pg_catalog.to_jsonb(r))
      FROM public.workflow_dispatch_requests AS r
     WHERE r.id = v_request_id
       AND r.tenant_id = p_tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.request_waiting_import(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_waiting_import(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.read_waiting_import(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_waiting_import(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.start_waiting_import(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_waiting_import(uuid, uuid) TO service_role;
REVOKE ALL ON FUNCTION tenant_guard.stop_import_job(uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_import_job(uuid, uuid, text, boolean) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_expected_revision integer,
  p_may_wait boolean
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_data_import(
    p_tenant_id, p_operation_id, p_import_id, p_plan_revision, p_expected_revision, p_may_wait);
$$;

ALTER FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer, integer, boolean) TO authenticated;

CREATE FUNCTION public.read_waiting_import(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid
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

  RETURN tenant_guard.read_waiting_import(v_tenant, p_dispatch_request_id);
END;
$$;

ALTER FUNCTION public.read_waiting_import(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_waiting_import(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_waiting_import(uuid, uuid) TO service_role;

CREATE FUNCTION public.start_waiting_import(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid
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

  RETURN tenant_guard.start_waiting_import(v_tenant, p_dispatch_request_id);
END;
$$;

ALTER FUNCTION public.start_waiting_import(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_waiting_import(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_waiting_import(uuid, uuid) TO service_role;

CREATE FUNCTION public.stop_import_job(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_code text,
  p_only_waiting boolean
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

  RETURN tenant_guard.stop_import_job(v_tenant, p_dispatch_request_id, p_code, p_only_waiting);
END;
$$;

ALTER FUNCTION public.stop_import_job(uuid, uuid, text, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stop_import_job(uuid, uuid, text, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stop_import_job(uuid, uuid, text, boolean) TO service_role;

CREATE FUNCTION public.request_waiting_import(
  p_expected_tenant_id uuid,
  p_dispatch_request_id uuid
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

  RETURN tenant_guard.request_waiting_import(v_tenant, p_dispatch_request_id);
END;
$$;

ALTER FUNCTION public.request_waiting_import(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_waiting_import(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_waiting_import(uuid, uuid) TO service_role;

-- One start request that was given up for each ministry, from the ledger alone: it doesn't say
-- whether the import still waits, and request_waiting_import decides that inside the ministry.
-- An import that began and then lost its first request stays in this list, so the order is by
-- chance: a scan that is full can't leave the same ministries out every time.
CREATE FUNCTION public.list_given_up_import_starts(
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
             AND r.workflow_name = 'workflows/chunk.requested'
             AND r.subject_type = 'import'
             AND r.context ->> 'chunk' = '1'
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

ALTER FUNCTION public.list_given_up_import_starts(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.list_given_up_import_starts(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_given_up_import_starts(integer) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
