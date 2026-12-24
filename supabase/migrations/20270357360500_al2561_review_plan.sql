-- EXPAND-EXCEPTION: The checks that are dropped return in the same statement and admit every row they admitted before. The no_mutate trigger of the staged rows returns under its name in this transaction with a guard that still refuses every change the running release could make. The REVOKE on functions and on the new table clears default grants of objects this file creates, or repeats the grants of a function it replaces with the same signature and owner. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2561
-- LOCK-REVIEWED: issue=AL-2561 imports_migration_staged_rows is empty: no kind of import is switched on for any organization and People import has no live owner, so no plan was ever stored. The checks, the indexes and the added columns scan no row.
-- AL-2561 (P30-E05). Phase 30: the review plan of an import. A background job
-- checks the file, each row gets one of eight groups, and a person decides the
-- rows that need a decision.
--
-- 1. public.imports_migration_imports: the counts of six more groups, the check
--    that runs now, and the last plan a person could review. A trigger still
--    takes every count from the stored rows, and the eight groups together are
--    always the rows of the file.
-- 2. public.imports_migration_staged_rows: the group of a row, the record it
--    matches, and what the import would change. A row is 'checking' until the job
--    gives it a group, once. After that only a decision of a person moves it.
-- 3. public.imports_migration_plan_decisions: each decision about a row, append-only,
--    with the plan and the person. A decision that comes back after a new check names
--    the plan it was made for.
-- 4. The human lane (imports.commit): request_data_import_plan.
-- 5. The review lane (service_role only, through a public wrapper anchored on the
--    assignment of the person who asks): read_import_review_rows,
--    read_import_review_records and decide_import_review_rows. Each checks that the assignment is that person's, live
--    and holds imports.commit. They hold match facts: which record a row matches, why,
--    and what would change. The server gives those to a person only after the owner of
--    the record said that this person may see it, so no client role may call them.
-- 6. The worker lane (service_role, through a public wrapper that takes the dispatch
--    request and no organization): read_import_plan_job, read_import_plan_chunk,
--    open_import_plan, stage_import_plan_rows, record_import_plan_rows,
--    finish_import_plan and stop_import_plan. tenant_guard.hold_import_plan checks the request,
--    the lease and the import for all seven.
-- 7. Replaced with the same signature: open_data_import_plan takes its revision from
--    the same number as the job, and it and finish_data_import_plan refuse while a check
--    runs or once the job made a plan, stage_data_import_rows leaves the plan of a job alone,
--    confirm_data_import refuses while a row needs a decision, read_import_chunk gives
--    the commit job New rows only, read_data_import says if the check has opened its plan,
--    and record_import_outcomes ends an import with its
--    last New row.
--
-- A new check drops the present plan at once. So Confirm finds no plan while a check
-- runs, and a check that was overtaken finds another revision and writes nothing.
-- Each worker function that writes needs the lease of its chunk, and an import that
-- still waits for this revision, for this person.
--
-- The stored rows hold which fields a match changes and the new value, never the
-- value Asym has now. That value is read from its owner for each viewer.
--
-- A decision comes back after a new check when the content of the row, the reason, the
-- matched record and the revision of that record are the same, when all rows with that
-- content were decided the same way, and when the new plan has no more of them.
-- Otherwise all of them need a decision again.
--
-- Each of these decisions stays the decision of the person who made it.
--
-- A decision names the decision it replaces, so two people never overwrite each other.
--
-- Cells, source IDs and values are personal data. No client role can read a table
-- here, and no function writes one of them to a log or to an error.
--
-- Lock order: the dispatch request, its lease, the import, its rows. A human command
-- locks the import and inserts a request that nobody else can see yet.
--
-- Locks of this file: ALTER TABLE takes ACCESS EXCLUSIVE on the three existing tables
-- until COMMIT. Each lock waits at most five seconds. The field policy insert takes
-- ROW EXCLUSIVE.
--
-- Recovery. A second run stops at ADD COLUMN last_plan_revision (42701) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_plan_decisions') IS NOT NULL;
-- Down: rollback_20270357360500_al2561_review_plan.sql, only while no import has a plan
-- of the job. After the first one, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN last_plan_revision integer NOT NULL DEFAULT 0 CHECK (last_plan_revision >= 0),
  ADD COLUMN reviewed_plan_revision integer CHECK (reviewed_plan_revision > 0),
  ADD COLUMN needs_decision_count integer CHECK (needs_decision_count >= 0),
  ADD COLUMN fill_in_count integer CHECK (fill_in_count >= 0),
  ADD COLUMN no_change_count integer CHECK (no_change_count >= 0),
  ADD COLUMN kept_count integer CHECK (kept_count >= 0),
  ADD COLUMN left_out_count integer CHECK (left_out_count >= 0),
  ADD COLUMN held_count integer CHECK (held_count >= 0),
  ADD COLUMN checking_revision integer CHECK (checking_revision > 0),
  ADD COLUMN checking_operation_id uuid
    CHECK (checking_operation_id <> '00000000-0000-0000-0000-000000000000'),
  ADD COLUMN checking_profile_id uuid
    CHECK (checking_profile_id <> '00000000-0000-0000-0000-000000000000'),
  ADD COLUMN checking_actor_id uuid
    CHECK (checking_actor_id <> '00000000-0000-0000-0000-000000000000'),
  ADD COLUMN checking_started_at timestamptz,
  ADD COLUMN checking_stopped text CHECK (checking_stopped ~ '^[a-z][a-z0-9_]{0,79}$'),
  DROP CONSTRAINT imports_migration_imports_review_counts_check,
  ADD CONSTRAINT imports_migration_imports_review_counts_check
    CHECK (new_count + needs_fixing_count + coalesce(needs_decision_count, 0) + coalesce(fill_in_count, 0)
           + coalesce(no_change_count, 0) + coalesce(kept_count, 0) + coalesce(left_out_count, 0)
           + coalesce(held_count, 0) = row_count),
  ADD CONSTRAINT imports_migration_imports_group_counts_check
    CHECK (plan_revision IS NOT NULL
           OR pg_catalog.num_nonnulls(needs_decision_count, fill_in_count, no_change_count, kept_count,
                left_out_count, held_count) = 0),
  ADD CONSTRAINT imports_migration_imports_checking_check
    CHECK (pg_catalog.num_nonnulls(checking_revision, checking_operation_id, checking_profile_id,
             checking_actor_id, checking_started_at)
           = CASE WHEN checking_revision IS NULL THEN 0 ELSE 5 END
           AND CASE WHEN checking_revision IS NULL THEN checking_stopped IS NULL
                    ELSE plan_revision IS NULL AND confirmed_at IS NULL AND mapping_version IS NOT NULL
                         AND checking_revision <= last_plan_revision END),
  DROP CONSTRAINT imports_migration_imports_confirmed_plan_check,
  ADD CONSTRAINT imports_migration_imports_confirmed_plan_check
    CHECK (confirmed_at IS NULL
           OR (plan_revision IS NOT NULL AND row_count > 0 AND new_count > 0 AND needs_fixing_count = 0
               AND coalesce(needs_decision_count, 0) = 0)),
  DROP CONSTRAINT imports_migration_imports_outcome_counts_check,
  ADD CONSTRAINT imports_migration_imports_outcome_counts_check
    CHECK (written_count + not_written_count
           <= CASE WHEN confirmed_at IS NULL THEN 0 ELSE new_count END),
  DROP CONSTRAINT imports_migration_imports_end_check,
  ADD CONSTRAINT imports_migration_imports_end_check
    CHECK (CASE status
             WHEN 'done' THEN finished_at IS NOT NULL AND written_count = new_count
                              AND coalesce(left_out_count, 0) + coalesce(held_count, 0)
                                  + coalesce(fill_in_count, 0) = 0
             WHEN 'needs_attention' THEN finished_at IS NOT NULL
                                         AND written_count + not_written_count = new_count
                                         AND not_written_count + coalesce(left_out_count, 0)
                                             + coalesce(held_count, 0) + coalesce(fill_in_count, 0) > 0
             ELSE finished_at IS NULL
           END);

ALTER TABLE public.imports_migration_import_steps
  DROP CONSTRAINT imports_migration_import_steps_step_check,
  ADD CONSTRAINT imports_migration_import_steps_step_check
    CHECK (step IN ('draft_started', 'file_recorded', 'header_confirmed', 'columns_confirmed', 'plan_built', 'rows_decided', 'import_confirmed'));

ALTER TABLE public.imports_migration_staged_rows
  ADD COLUMN file_source_id text CHECK (file_source_id <> ''),
  ADD COLUMN content_key text CHECK (content_key ~ '^[0-9a-f]{64}$'),
  ADD COLUMN reason_code text CHECK (reason_code ~ '^[a-z][a-z0-9_]{0,79}$'),
  ADD COLUMN record_id uuid CHECK (record_id <> '00000000-0000-0000-0000-000000000000'),
  ADD COLUMN record_revision text CHECK (record_revision <> ''),
  ADD COLUMN matched_by text CHECK (matched_by IN ('source_id', 'owner_rule')),
  ADD COLUMN match_planned text CHECK (match_planned IN ('fill_in', 'no_change', 'kept')),
  ADD COLUMN changes jsonb CHECK (pg_catalog.jsonb_typeof(changes) = 'array'),
  ADD COLUMN refused_choice text CHECK (refused_choice IN ('add_as_new', 'use_match')),
  ADD COLUMN refused_fields jsonb CHECK (pg_catalog.jsonb_typeof(refused_fields) = 'array'),
  ADD COLUMN decision text CHECK (decision IN ('add_as_new', 'use_match', 'leave_out')),
  DROP CONSTRAINT imports_migration_staged_rows_planned_check,
  ADD CONSTRAINT imports_migration_staged_rows_planned_check
    CHECK (planned IN ('checking', 'needs_fixing', 'needs_decision', 'new', 'fill_in', 'no_change', 'kept', 'left_out', 'held')),
  DROP CONSTRAINT imports_migration_staged_rows_content_check,
  ADD CONSTRAINT imports_migration_staged_rows_content_check
    CHECK ((content ->> 'ordinal' = row_number::text
            AND content ->> 'disposition'
                = CASE planned WHEN 'needs_fixing' THEN 'needs_correction' ELSE 'proposed' END) IS TRUE),
  ADD CONSTRAINT imports_migration_staged_rows_match_check
    CHECK (pg_catalog.num_nonnulls(record_id, record_revision) <> 1
           AND pg_catalog.num_nonnulls(match_planned, changes)
               = CASE WHEN record_id IS NULL OR refused_choice IS NOT DISTINCT FROM 'use_match' THEN 0 ELSE 2 END
           AND pg_catalog.num_nonnulls(refused_choice, refused_fields) <> 1
           AND (refused_choice IS NULL OR (reason_code IS NOT NULL AND record_id IS NOT NULL
                                           AND decision IS DISTINCT FROM refused_choice))
           AND (matched_by IS NULL OR (record_id IS NOT NULL AND reason_code IS NULL))),
  ADD CONSTRAINT imports_migration_staged_rows_group_check
    CHECK (CASE
             WHEN reason_code IS NOT NULL THEN
               CASE planned
                 WHEN 'needs_decision' THEN decision IS NULL
                 WHEN 'new' THEN decision IS NOT DISTINCT FROM 'add_as_new'
                 WHEN 'left_out' THEN decision IS NOT DISTINCT FROM 'leave_out'
                 ELSE decision IS NOT DISTINCT FROM 'use_match' AND planned IS NOT DISTINCT FROM match_planned
               END
             WHEN decision IS NOT NULL THEN false
             WHEN planned IN ('fill_in', 'no_change', 'kept') THEN
               matched_by IS NOT NULL AND planned IS NOT DISTINCT FROM match_planned
             ELSE planned IN ('checking', 'needs_fixing', 'new', 'left_out', 'held') AND record_id IS NULL
           END);

CREATE INDEX imports_migration_staged_rows_group_idx
  ON public.imports_migration_staged_rows (tenant_id, environment, import_id, plan_revision, planned, row_number);
CREATE INDEX imports_migration_staged_rows_content_idx
  ON public.imports_migration_staged_rows (tenant_id, environment, import_id, plan_revision, content_key, row_number);

CREATE TABLE public.imports_migration_plan_decisions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  plan_revision integer NOT NULL,
  row_number integer NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  choice text NOT NULL CHECK (choice IN ('add_as_new', 'use_match', 'leave_out')),
  reason_code text NOT NULL CHECK (reason_code ~ '^[a-z][a-z0-9_]{0,79}$'),
  actor_id uuid NOT NULL CHECK (actor_id <> '00000000-0000-0000-0000-000000000000'),
  operation_id uuid NOT NULL CHECK (operation_id <> '00000000-0000-0000-0000-000000000000'),
  carried_from integer CHECK (carried_from > 0 AND carried_from < plan_revision),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_staging'),
  PRIMARY KEY (tenant_id, environment, import_id, plan_revision, row_number, revision),
  CONSTRAINT imports_migration_plan_decisions_row_fkey
    FOREIGN KEY (tenant_id, environment, import_id, plan_revision, row_number)
    REFERENCES public.imports_migration_staged_rows (tenant_id, environment, import_id, plan_revision, row_number)
    ON DELETE RESTRICT
);

COMMENT ON TABLE public.imports_migration_plan_decisions IS
  'Each decision about a row of a plan (AL-2561). tenant_guard grants: SELECT, INSERT on public.imports_migration_plan_decisions';
ALTER TABLE public.imports_migration_plan_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_plan_decisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_plan_decisions
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_plan_decisions TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_plan_decisions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_plan_decisions_no_mutate
  BEFORE UPDATE ON public.imports_migration_plan_decisions
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_decisions
  ENABLE ALWAYS TRIGGER imports_migration_plan_decisions_no_mutate;
CREATE TRIGGER imports_migration_plan_decisions_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_plan_decisions
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_decisions
  ENABLE ALWAYS TRIGGER imports_migration_plan_decisions_no_truncate;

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
    'not_written_count', 'acting_profile_id', 'acting_needs', 'finished_at', 'name', 'file_name'];
  v_when_finished text[] := ARRAY['name', 'file_name'];
  v_new jsonb;
  v_old jsonb;
  v_planned integer;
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

    RETURN NEW;
  END IF;

  v_new := pg_catalog.to_jsonb(NEW);
  v_old := pg_catalog.to_jsonb(OLD);

  IF v_new = v_old THEN
    RETURN NEW;
  END IF;

  IF (OLD.status IN ('done', 'needs_attention')
      AND v_new - v_when_finished <> v_old - v_when_finished)
     OR NEW.revision < OLD.revision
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
          NEW.fill_in_count, NEW.no_change_count, NEW.kept_count, NEW.left_out_count, NEW.held_count)
         IS DISTINCT FROM
         (OLD.mapping_version, OLD.row_count, OLD.new_count, OLD.needs_fixing_count, OLD.needs_decision_count,
          OLD.fill_in_count, OLD.no_change_count, OLD.kept_count, OLD.left_out_count, OLD.held_count)
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.plan_revision IS NULL THEN
    NEW.needs_decision_count := NULL;
    NEW.fill_in_count := NULL;
    NEW.no_change_count := NULL;
    NEW.kept_count := NULL;
    NEW.left_out_count := NULL;
    NEW.held_count := NULL;
  ELSIF NEW.plan_revision IS DISTINCT FROM OLD.plan_revision
     OR (OLD.confirmed_at IS NULL AND NEW.revision <> OLD.revision) THEN
    SELECT p.row_count
      INTO v_planned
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
           pg_catalog.count(*) FILTER (WHERE r.planned = 'checking'),
           coalesce(pg_catalog.max(r.position), 0)
      INTO NEW.row_count, NEW.new_count, NEW.needs_fixing_count, NEW.needs_decision_count,
           NEW.fill_in_count, NEW.no_change_count, NEW.kept_count, NEW.left_out_count, NEW.held_count,
           v_checking, v_last
      FROM public.imports_migration_staged_rows AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.environment = NEW.environment
       AND r.import_id = NEW.id
       AND r.plan_revision = NEW.plan_revision;

    IF NEW.row_count IS DISTINCT FROM v_planned OR NEW.row_count <> v_last OR v_checking > 0 THEN
      RAISE EXCEPTION 'imports_migration_plan_is_incomplete' USING ERRCODE = '23514';
    END IF;

    NEW.reviewed_plan_revision := NEW.plan_revision;
  END IF;

  IF NEW.plan_revision IS NOT NULL
     OR (NEW.checking_revision = OLD.checking_revision
         AND (NEW.file_id, NEW.mapping_version) IS DISTINCT FROM (OLD.file_id, OLD.mapping_version)) THEN
    NEW.checking_revision := NULL;
    NEW.checking_operation_id := NULL;
    NEW.checking_profile_id := NULL;
    NEW.checking_actor_id := NULL;
    NEW.checking_started_at := NULL;
    NEW.checking_stopped := NULL;
  END IF;

  IF NEW.status IN ('done', 'needs_attention')
     AND (NEW.written_count, NEW.not_written_count) <> (
       SELECT pg_catalog.count(*) FILTER (WHERE o.outcome = 'added'),
              pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_added')
         FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = NEW.tenant_id
          AND o.environment = NEW.environment
          AND o.import_id = NEW.id)
  THEN
    RAISE EXCEPTION 'imports_migration_outcomes_are_incomplete' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE FUNCTION private.guard_imports_migration_staged_row()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (NEW.tenant_id, NEW.environment, NEW.import_id, NEW.plan_revision, NEW.row_number, NEW.position,
      NEW.file_source_id, NEW.content_key, NEW.retention_class)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.import_id, OLD.plan_revision, OLD.row_number, OLD.position,
      OLD.file_source_id, OLD.content_key, OLD.retention_class) THEN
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

ALTER FUNCTION private.guard_imports_migration_staged_row() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_imports_migration_staged_row()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON TABLE public.imports_migration_staged_rows IS
  'The planned rows of a plan (AL-2557, AL-2561). tenant_guard grants: SELECT, INSERT, UPDATE on public.imports_migration_staged_rows';
GRANT UPDATE ON TABLE public.imports_migration_staged_rows TO tenant_guard;
DROP TRIGGER imports_migration_staged_rows_no_mutate ON public.imports_migration_staged_rows;
CREATE TRIGGER imports_migration_staged_rows_no_mutate
  BEFORE UPDATE ON public.imports_migration_staged_rows
  FOR EACH ROW EXECUTE FUNCTION private.guard_imports_migration_staged_row();
ALTER TABLE public.imports_migration_staged_rows
  ENABLE ALWAYS TRIGGER imports_migration_staged_rows_no_mutate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT field.record_type, key.field_key, surfaces.surface, false, false, false,
       field.category::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_imports', 'internal', ARRAY['last_plan_revision', 'reviewed_plan_revision', 'needs_decision_count', 'fill_in_count', 'no_change_count', 'kept_count', 'left_out_count', 'held_count', 'checking_revision', 'checking_operation_id', 'checking_profile_id', 'checking_actor_id', 'checking_started_at', 'checking_stopped']),
    ('imports_migration_staged_rows', 'internal', ARRAY['reason_code', 'record_id', 'record_revision', 'matched_by', 'match_planned', 'refused_choice', 'refused_fields', 'decision']),
    ('imports_migration_staged_rows', 'contact', ARRAY['file_source_id', 'content_key']),
    ('imports_migration_staged_rows', 'care', ARRAY['changes']),
    ('imports_migration_plan_decisions', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'plan_revision', 'row_number', 'revision', 'choice', 'reason_code', 'actor_id', 'operation_id', 'carried_from', 'recorded_at', 'retention_class'])
  ) AS field (record_type, category, field_keys)
 CROSS JOIN LATERAL pg_catalog.unnest(field.field_keys) AS key (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.hold_import_plan(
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
END;
$$;

ALTER FUNCTION tenant_guard.hold_import_plan(uuid, uuid, bigint, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_import_plan(uuid, uuid, bigint, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_import_plan(uuid, uuid, bigint, boolean) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.open_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_content text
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
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_plan public.imports_migration_plan_revisions%ROWTYPE;
  v_content json;
  v_revision integer;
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
    IF v_step.import_id <> v_import.id OR v_step.step <> 'plan_built' THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR (v_import.checking_revision IS NOT NULL AND v_import.checking_stopped IS NULL)
     OR EXISTS (
       SELECT FROM public.imports_migration_plan_revisions AS p
        WHERE p.tenant_id = v_import.tenant_id
          AND p.environment = v_import.environment
          AND p.import_id = v_import.id
          AND p.schema_version = 3)
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_mapping_versions AS m
        WHERE m.tenant_id = v_import.tenant_id
          AND m.environment = v_import.environment
          AND m.import_id = v_import.id
          AND m.version = v_import.mapping_version
          AND m.confirmed) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  SELECT p.*
    INTO v_plan
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.environment = v_environment
     AND p.operation_id = p_operation_id;

  IF FOUND THEN
    IF v_plan.import_id <> v_import.id OR v_plan.content IS DISTINCT FROM p_content THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'opened', 'plan_revision', v_plan.revision);
  END IF;

  SELECT greatest(v_import.last_plan_revision, coalesce(pg_catalog.max(p.revision), 0)) + 1
    INTO v_revision
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id;

  v_content := p_content::json;

  INSERT INTO public.imports_migration_plan_revisions (
    tenant_id, environment, import_id, revision, operation_id, mapping_version, schema_version,
    profile_id, profile_version, row_count, content, content_sha256, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_revision, p_operation_id,
    v_import.mapping_version, (v_content ->> 'schemaVersion')::integer,
    v_content #>> '{target,id}', v_content #>> '{target,version}',
    CASE v_content ->> 'schemaVersion'
      WHEN '1' THEN pg_catalog.json_array_length(v_content -> 'rows')
      ELSE (v_content ->> 'rowCount')::integer
    END,
    p_content,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_content, 'UTF8')), 'hex'),
    'run_staging'
  );

  UPDATE public.imports_migration_imports AS i
     SET last_plan_revision = v_revision
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'opened', 'plan_revision', v_revision);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.stage_data_import_rows(
  p_tenant_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_first_position integer,
  p_rows jsonb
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

  IF v_import.confirmed_at IS NOT NULL
     OR coalesce(p_plan_revision <= v_import.plan_revision, false)
     OR coalesce(p_plan_revision = v_import.checking_revision, false)
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_plan_revisions AS p
        WHERE p.tenant_id = v_import.tenant_id
          AND p.environment = v_import.environment
          AND p.import_id = v_import.id
          AND p.revision = p_plan_revision
          AND p.mapping_version = v_import.mapping_version) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  INSERT INTO public.imports_migration_staged_rows (
    tenant_id, environment, import_id, plan_revision, row_number, position, planned, content,
    retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, p_plan_revision,
         (r.content ->> 'ordinal')::integer, p_first_position + r.place::integer - 1,
         CASE r.content ->> 'disposition' WHEN 'proposed' THEN 'new' ELSE 'needs_fixing' END,
         r.content, 'run_staging'
    FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r (content, place)
  ON CONFLICT (tenant_id, environment, import_id, plan_revision, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'staged');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.finish_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer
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
  v_step public.imports_migration_import_steps%ROWTYPE;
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
    IF v_step.import_id <> v_import.id OR v_step.step <> 'plan_built' THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  IF v_import.confirmed_at IS NOT NULL
     OR (v_import.checking_revision IS NOT NULL AND v_import.checking_stopped IS NULL)
     OR EXISTS (
       SELECT FROM public.imports_migration_plan_revisions AS p
        WHERE p.tenant_id = v_import.tenant_id
          AND p.environment = v_import.environment
          AND p.import_id = v_import.id
          AND p.schema_version = 3)
     OR coalesce(p_plan_revision <= v_import.plan_revision, false)
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_plan_revisions AS p
        WHERE p.tenant_id = v_import.tenant_id
          AND p.environment = v_import.environment
          AND p.import_id = v_import.id
          AND p.revision = p_plan_revision
          AND p.operation_id = p_operation_id
          AND p.mapping_version = v_import.mapping_version) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = 'ready_to_review',
         plan_revision = p_plan_revision,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'plan_built', v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer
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
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_key := 'workflow-chunk/import/' || v_import.id::text || '/' || v_import.plan_revision::text || '/1';

  IF v_import.confirmed_at IS NOT NULL THEN
    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = v_key
       AND r.status = 'pending';

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
  END IF;

  PERFORM
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_import.needs_fixing_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_fixing');
  END IF;

  IF v_import.needs_decision_count > 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'needs_decision');
  END IF;

  IF v_import.new_count = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_to_add');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || v_ctx.tenant_id::text, 0));

  IF EXISTS (
    SELECT FROM private.import_batches AS b
     WHERE b.tenant_id = v_ctx.tenant_id
       AND (b.state IN ('committing', 'reversing')
            OR (b.state = 'paused' AND b.phase IN ('apply', 'reverse')))
  ) THEN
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
     SET status = 'importing',
         confirmed_by = v_ctx.actor_id,
         confirmed_at = pg_catalog.clock_timestamp(),
         acting_profile_id = v_person_id,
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
         updated_at = pg_catalog.clock_timestamp()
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

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', v_import.id::text, v_key,
    pg_catalog.jsonb_build_object(
      'planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_person_id)
  )
  RETURNING id INTO v_request_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
END;
$$;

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
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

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
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT l.*
    INTO v_lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer;

  IF (v_lease.dispatch_request_id = p_dispatch_request_id
      AND v_lease.fencing_token = p_fencing_token
      AND v_lease.status = 'leased'
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  IF v_lease.chunk_size IS NULL THEN
    RAISE EXCEPTION 'imports: the chunk has no size' USING ERRCODE = '22023';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     AND i.confirmed_at IS NOT NULL;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF (v_import.plan_revision = v_lease.plan_revision
      AND v_import.acting_profile_id::text = v_request.context ->> 'actorId') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replaced');
  END IF;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', v_import.row_count,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(s.content ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND s.planned = 'new'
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
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_planned integer;
  v_outcome text;
  v_added integer;
  v_not_added integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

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
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT l.*
    INTO v_lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id
     AND l.subject_type = v_request.subject_type
     AND l.subject_id = v_request.subject_id
     AND l.plan_revision = (v_request.context ->> 'planRevision')::integer
     AND l.chunk_key = (v_request.context ->> 'chunk')::integer
     FOR UPDATE OF l;

  IF (v_lease.dispatch_request_id = p_dispatch_request_id
      AND v_lease.fencing_token = p_fencing_token
      AND v_lease.status = 'leased'
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  IF v_lease.chunk_size IS NULL THEN
    RAISE EXCEPTION 'imports: the chunk has no size' USING ERRCODE = '22023';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = v_request.subject_id::uuid
     AND i.confirmed_at IS NOT NULL
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF (v_import.plan_revision = v_lease.plan_revision
      AND v_import.acting_profile_id::text = v_request.context ->> 'actorId') IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replaced');
  END IF;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  IF v_import.status <> 'importing' THEN
    RAISE EXCEPTION 'imports: the import is not importing' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_outcomes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the outcomes are not a list' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_planned
    FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = g.row_number
     AND s.planned = 'new'
     AND s.position > v_from
     AND s.position <= v_from + v_lease.chunk_size;

  IF v_planned <> pg_catalog.jsonb_array_length(p_outcomes) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  v_added := 0;
  v_not_added := 0;

  FOR v_outcome IN
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id,
           g.row_number, g.outcome, g.reason_code, g.added_record_id, 'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid)
    ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING
    RETURNING outcome
  LOOP
    IF v_outcome = 'added' THEN
      v_added := v_added + 1;
    ELSE
      v_not_added := v_not_added + 1;
    END IF;
  END LOOP;

  IF v_added + v_not_added > 0 THEN
    v_added := v_import.written_count + v_added;
    v_not_added := v_import.not_written_count + v_not_added;

    UPDATE public.imports_migration_imports AS i
       SET written_count = v_added,
           not_written_count = v_not_added,
           status = CASE WHEN v_added + v_not_added < i.new_count THEN 'importing'
                         WHEN v_not_added = 0
                              AND coalesce(i.left_out_count, 0) + coalesce(i.held_count, 0)
                                  + coalesce(i.fill_in_count, 0) = 0 THEN 'done'
                         ELSE 'needs_attention' END,
           finished_at = CASE WHEN v_added + v_not_added < i.new_count THEN NULL
                              ELSE pg_catalog.clock_timestamp() END,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'tenant_id', v_import.tenant_id,
    'status', v_import.status,
    'written_count', v_import.written_count,
    'not_written_count', v_import.not_written_count);
END;
$$;

CREATE FUNCTION tenant_guard.request_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer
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
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_person_id uuid;
  v_revision integer;
  v_request_id uuid;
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
    IF v_step.import_id <> v_import.id OR v_step.step <> 'plan_built' THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', NULL);
  END IF;

  IF v_import.checking_operation_id = p_operation_id THEN
    SELECT r.id
      INTO v_request_id
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.idempotency_key = 'workflow-chunk/import_plan/' || v_import.id::text || '/'
                               || v_import.checking_revision::text || '/1'
       AND r.status = 'pending';

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR NOT EXISTS (
       SELECT FROM public.imports_migration_mapping_versions AS m
        WHERE m.tenant_id = v_import.tenant_id
          AND m.environment = v_import.environment
          AND m.import_id = v_import.id
          AND m.version = v_import.mapping_version
          AND m.confirmed)
     OR EXISTS (
       SELECT FROM public.imports_migration_plan_revisions AS p
        WHERE p.tenant_id = v_import.tenant_id
          AND p.environment = v_import.environment
          AND p.operation_id = p_operation_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  SELECT greatest(v_import.last_plan_revision, coalesce(pg_catalog.max(p.revision), 0)) + 1
    INTO v_revision
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id;

  UPDATE public.imports_migration_imports AS i
     SET plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
         last_plan_revision = v_revision,
         checking_revision = v_revision,
         checking_operation_id = p_operation_id,
         checking_profile_id = v_person_id,
         checking_actor_id = v_ctx.actor_id,
         checking_started_at = pg_catalog.clock_timestamp(),
         checking_stopped = NULL,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_plan', v_import.id::text,
    'workflow-chunk/import_plan/' || v_import.id::text || '/' || v_revision::text || '/1',
    pg_catalog.jsonb_build_object('planRevision', v_revision, 'chunk', 1, 'actorId', v_person_id)
  )
  RETURNING id INTO v_request_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'request_id', v_request_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.request_data_import_plan(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_data_import_plan(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.decide_import_review_rows(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_choice text,
  p_reason_code text,
  p_rows jsonb,
  p_seen_decision integer,
  p_skip_changed boolean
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
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_rows integer[];
  v_fit integer[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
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
    IF v_step.import_id <> v_import.id OR v_step.step <> 'rows_decided' THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import),
      'tenant_id', v_import.tenant_id,
      'decided', (
        SELECT pg_catalog.count(*)
          FROM public.imports_migration_plan_decisions AS d
         WHERE d.tenant_id = v_import.tenant_id
           AND d.environment = v_import.environment
           AND d.import_id = v_import.id
           AND d.operation_id = p_operation_id));
  END IF;

  IF v_import.plan_revision IS NULL
     OR v_import.plan_revision IS DISTINCT FROM p_plan_revision
     OR v_import.confirmed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF (p_choice IN ('add_as_new', 'use_match', 'leave_out')
      AND pg_catalog.jsonb_typeof(p_rows) = 'array'
      AND pg_catalog.jsonb_array_length(p_rows) BETWEEN 1 AND 10000) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the decision is not readable' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(g.item::integer)
    INTO v_rows
    FROM pg_catalog.jsonb_array_elements_text(p_rows) AS g (item);

  SELECT coalesce(pg_catalog.array_agg(s.row_number), '{}')
    INTO v_fit
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = ANY (v_rows)
     AND s.reason_code = p_reason_code
     AND (p_choice <> 'use_match' OR s.record_id IS NOT NULL)
     AND s.refused_choice IS DISTINCT FROM p_choice
     AND (s.planned = 'needs_decision' OR s.decision IS NOT NULL)
     AND (
       SELECT pg_catalog.max(d.revision)
         FROM public.imports_migration_plan_decisions AS d
        WHERE d.tenant_id = s.tenant_id
          AND d.environment = s.environment
          AND d.import_id = s.import_id
          AND d.plan_revision = s.plan_revision
          AND d.row_number = s.row_number) IS NOT DISTINCT FROM p_seen_decision;

  IF p_skip_changed IS NOT TRUE
     AND pg_catalog.cardinality(v_fit) <> pg_catalog.cardinality(v_rows) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF pg_catalog.cardinality(v_fit) = 0 THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import),
      'tenant_id', v_import.tenant_id, 'decided', 0);
  END IF;

  UPDATE public.imports_migration_staged_rows AS s
     SET decision = p_choice,
         planned = CASE p_choice WHEN 'add_as_new' THEN 'new'
                                 WHEN 'leave_out' THEN 'left_out'
                                 ELSE s.match_planned END
   WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = ANY (v_fit);

  UPDATE public.imports_migration_imports AS i
     SET revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_plan_decisions (
    tenant_id, environment, import_id, plan_revision, row_number, revision, choice, reason_code,
    actor_id, operation_id, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, d.row_number,
         v_import.revision, p_choice, p_reason_code, v_ctx.actor_id, p_operation_id, 'run_staging'
    FROM pg_catalog.unnest(v_fit) AS d (row_number);

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'rows_decided', v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import),
    'tenant_id', v_import.tenant_id, 'decided', pg_catalog.cardinality(v_fit));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.decide_import_review_rows(uuid, uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_import_review_rows(uuid, uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean) TO service_role;

CREATE FUNCTION tenant_guard.read_import_review_rows(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_group text,
  p_reason_code text,
  p_problem_code text,
  p_search text,
  p_outcome text,
  p_after_row integer,
  p_limit integer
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

  IF v_import.plan_revision IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', page.planned,
                 'cells', coalesce(
                   CASE page.planned WHEN 'needs_fixing' THEN page.content -> 'cells'
                                     ELSE page.content -> 'effects' END, '[]'::jsonb),
                 'problems', page.content -> 'problems',
                 'reason_code', page.reason_code,
                 'record_id', page.record_id,
                 'matched_by', page.matched_by,
                 'match_planned', page.match_planned,
                 'changes', page.changes,
                 'refused_choice', page.refused_choice,
                 'refused_fields', page.refused_fields,
                 'decision', page.decision,
                 'decision_id', last.revision,
                 'decided_by_viewer', last.actor_id = v_ctx.actor_id,
                 'outcome_code', written.reason_code)
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          SELECT s.*
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL OR s.planned = p_group)
             AND s.row_number > p_after_row
             AND (p_reason_code IS NULL OR s.reason_code = p_reason_code)
             AND (p_problem_code IS NULL
                  OR s.content -> 'problems' @> pg_catalog.jsonb_build_array(
                       pg_catalog.jsonb_build_object('code', p_problem_code)))
             AND (p_search IS NULL OR EXISTS (
               SELECT FROM pg_catalog.jsonb_array_elements(coalesce(
                        CASE s.planned WHEN 'needs_fixing' THEN s.content -> 'cells'
                                       ELSE s.content -> 'effects' END, '[]'::jsonb)) AS c (cell)
                WHERE pg_catalog.strpos(
                        pg_catalog.lower(c.cell ->> 'value'), pg_catalog.lower(p_search)) > 0))
             AND (p_outcome IS NULL OR EXISTS (
               SELECT FROM public.imports_migration_row_outcomes AS o
                WHERE o.tenant_id = s.tenant_id
                  AND o.environment = s.environment
                  AND o.import_id = s.import_id
                  AND o.row_number = s.row_number
                  AND o.outcome = p_outcome))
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
        ) AS last ON true
        LEFT JOIN public.imports_migration_row_outcomes AS written
          ON written.tenant_id = page.tenant_id
         AND written.environment = page.environment
         AND written.import_id = page.import_id
         AND written.row_number = page.row_number));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer) TO service_role;

CREATE FUNCTION tenant_guard.read_import_review_records(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_group text,
  p_outcome text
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

  IF v_import.plan_revision IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT s.record_id, s.reason_code, s.refused_choice, pg_catalog.count(*) AS found,
                 pg_catalog.max(s.row_number) AS last_row
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.planned = p_group
             AND (p_outcome IS NULL OR EXISTS (
               SELECT FROM public.imports_migration_row_outcomes AS o
                WHERE o.tenant_id = s.tenant_id
                  AND o.environment = s.environment
                  AND o.import_id = s.import_id
                  AND o.row_number = s.row_number
                  AND o.outcome = p_outcome))
           GROUP BY s.record_id, s.reason_code, s.refused_choice
        ) AS r));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_review_records(uuid, uuid, uuid, uuid, integer, text, text) TO service_role;

CREATE FUNCTION tenant_guard.read_import_plan_job(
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

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'acting_profile_id', v_import.checking_profile_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_plan_job(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_plan_job(uuid, uuid) TO service_role;

CREATE FUNCTION tenant_guard.read_import_plan_chunk(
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
      'decisions_from', v_import.reviewed_plan_revision,
      'mapping', (
        SELECT pg_catalog.jsonb_build_object(
                 'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
                 'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed)
          FROM public.imports_migration_mapping_versions AS m
         WHERE m.tenant_id = v_import.tenant_id
           AND m.environment = v_import.environment
           AND m.import_id = v_import.id
           AND m.version = v_import.mapping_version));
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
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number, 'source_id', s.file_source_id, 'effects', s.content -> 'effects')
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
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_import_plan_chunk(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_plan_chunk(uuid, uuid, bigint) TO service_role;

CREATE FUNCTION tenant_guard.open_import_plan(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_content text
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
  v_plan public.imports_migration_plan_revisions%ROWTYPE;
  v_content json;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  v_content := p_content::json;

  IF (v_lease.chunk_key = 1
      AND v_content ->> 'schemaVersion' = '3'
      AND v_content ->> 'sourceRef' = v_import.file_id::text
      AND v_content #>> '{mapping,version}' = v_import.mapping_version::text
      AND (v_content ->> 'decisionsFrom')::integer IS NOT DISTINCT FROM v_import.reviewed_plan_revision)
     IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the plan is not the plan of this request' USING ERRCODE = '22023';
  END IF;

  SELECT p.*
    INTO v_plan
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.checking_revision;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_plan.content = p_content THEN 'opened' ELSE 'out_of_date' END,
      'tenant_id', v_import.tenant_id);
  END IF;

  INSERT INTO public.imports_migration_plan_revisions (
    tenant_id, environment, import_id, revision, operation_id, mapping_version, schema_version,
    profile_id, profile_version, row_count, content, content_sha256, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
    v_import.checking_operation_id, v_import.mapping_version, 3,
    v_content #>> '{target,id}', v_content #>> '{target,version}', (v_content ->> 'rowCount')::integer,
    p_content,
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_content, 'UTF8')), 'hex'),
    'run_staging'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'opened', 'tenant_id', v_import.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.open_import_plan(uuid, uuid, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.open_import_plan(uuid, uuid, bigint, text) TO service_role;

CREATE FUNCTION tenant_guard.stage_import_plan_rows(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_first_position integer,
  p_rows jsonb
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
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  IF v_lease.chunk_key <> 1 THEN
    RAISE EXCEPTION 'imports: only the first chunk stores the rows of a plan' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_staged_rows (
    tenant_id, environment, import_id, plan_revision, row_number, position, planned, content,
    file_source_id, content_key, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
         (r.item #>> '{content,ordinal}')::integer, p_first_position + r.place::integer - 1,
         CASE r.item #>> '{content,disposition}' WHEN 'proposed' THEN 'checking' ELSE 'needs_fixing' END,
         r.item -> 'content', r.item ->> 'source_id', r.item ->> 'content_key', 'run_staging'
    FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r (item, place)
  ON CONFLICT (tenant_id, environment, import_id, plan_revision, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'staged', 'tenant_id', v_import.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stage_import_plan_rows(uuid, uuid, bigint, integer, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.record_import_plan_rows(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_rows jsonb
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
  v_found integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  IF pg_catalog.jsonb_typeof(p_rows) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the rows are not a list' USING ERRCODE = '22023';
  END IF;

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  WITH given AS (
    SELECT g.*
      FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
             row_number integer, planned text, reason_code text, record_id uuid, record_revision text,
             matched_by text, match_planned text, changes jsonb, refused_choice text, refused_fields jsonb, problems jsonb)
  ), asked AS (
    SELECT g.row_number, s.content_key, g.reason_code, g.record_id, g.record_revision, g.refused_choice
      FROM given AS g
      JOIN public.imports_migration_staged_rows AS s
        ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
       AND s.plan_revision = v_import.checking_revision
       AND s.row_number = g.row_number
     WHERE g.planned = 'needs_decision'
  ), reviewed AS MATERIALIZED (
    SELECT q.*, b.choice, b.rows_before, n.rows_now
      FROM (SELECT DISTINCT a.content_key, a.reason_code, a.record_id, a.record_revision, a.refused_choice
              FROM asked AS a) AS q
     CROSS JOIN LATERAL (
       SELECT pg_catalog.min(e.decision) AS choice,
              pg_catalog.array_agg(e.row_number ORDER BY e.row_number) AS rows_before
         FROM public.imports_migration_staged_rows AS e
        WHERE e.tenant_id = v_import.tenant_id
          AND e.environment = v_import.environment
          AND e.import_id = v_import.id
          AND e.plan_revision = v_import.reviewed_plan_revision
          AND e.content_key = q.content_key
          AND e.reason_code = q.reason_code
          AND e.record_id IS NOT DISTINCT FROM q.record_id
          AND e.record_revision IS NOT DISTINCT FROM q.record_revision
       HAVING pg_catalog.count(e.decision) = pg_catalog.count(*)
          AND pg_catalog.min(e.decision) = pg_catalog.max(e.decision)
     ) AS b
     CROSS JOIN LATERAL (
       SELECT pg_catalog.array_agg(w.row_number ORDER BY w.row_number) AS rows_now
         FROM public.imports_migration_staged_rows AS w
        WHERE w.tenant_id = v_import.tenant_id
          AND w.environment = v_import.environment
          AND w.import_id = v_import.id
          AND w.plan_revision = v_import.checking_revision
          AND w.content_key = q.content_key
     ) AS n
     WHERE b.choice IS DISTINCT FROM q.refused_choice
       AND pg_catalog.cardinality(b.rows_before) >= pg_catalog.cardinality(n.rows_now)
  ), carried AS (
    SELECT a.row_number, r.choice, (
             SELECT d.actor_id
               FROM public.imports_migration_plan_decisions AS d
              WHERE d.tenant_id = v_import.tenant_id
                AND d.environment = v_import.environment
                AND d.import_id = v_import.id
                AND d.plan_revision = v_import.reviewed_plan_revision
                AND d.row_number = r.rows_before[p.place]
              ORDER BY d.revision DESC
              LIMIT 1) AS actor_id
      FROM reviewed AS r
     CROSS JOIN LATERAL pg_catalog.unnest(r.rows_now) WITH ORDINALITY AS p (row_number, place)
      JOIN asked AS a
        ON a.row_number = p.row_number
       AND a.reason_code = r.reason_code
       AND a.record_id IS NOT DISTINCT FROM r.record_id
       AND a.record_revision IS NOT DISTINCT FROM r.record_revision
       AND a.refused_choice IS NOT DISTINCT FROM r.refused_choice
  ), changed AS (
    UPDATE public.imports_migration_staged_rows AS s
       SET planned = CASE c.choice WHEN 'add_as_new' THEN 'new'
                                   WHEN 'leave_out' THEN 'left_out'
                                   WHEN 'use_match' THEN g.match_planned
                                   ELSE g.planned END,
           decision = c.choice,
           reason_code = g.reason_code,
           record_id = g.record_id,
           record_revision = g.record_revision,
           matched_by = g.matched_by,
           match_planned = g.match_planned,
           changes = g.changes,
           refused_choice = g.refused_choice,
           refused_fields = g.refused_fields,
           content = CASE WHEN g.planned = 'needs_fixing'
                          THEN s.content || pg_catalog.jsonb_build_object(
                                 'disposition', 'needs_correction', 'effects', '[]'::jsonb,
                                 'cells', s.content -> 'effects', 'problems', g.problems)
                          ELSE s.content END
      FROM given AS g
      LEFT JOIN carried AS c ON c.row_number = g.row_number
     WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
       AND s.plan_revision = v_import.checking_revision
       AND s.row_number = g.row_number
       AND s.position > v_from
       AND s.position <= v_from + v_lease.chunk_size
       AND s.planned = 'checking'
    RETURNING s.row_number
  ), kept AS (
    INSERT INTO public.imports_migration_plan_decisions (
      tenant_id, environment, import_id, plan_revision, row_number, revision, choice, reason_code,
      actor_id, operation_id, carried_from, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision, c.row_number,
           v_import.revision, c.choice, g.reason_code, c.actor_id, v_import.checking_operation_id,
           v_import.reviewed_plan_revision, 'run_staging'
      FROM carried AS c
      JOIN given AS g ON g.row_number = c.row_number
      JOIN changed AS w ON w.row_number = c.row_number
  )
  SELECT pg_catalog.count(*) INTO v_found FROM changed;

  IF v_found <> pg_catalog.jsonb_array_length(p_rows) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', v_import.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_import_plan_rows(uuid, uuid, bigint, jsonb) TO service_role;

CREATE FUNCTION tenant_guard.finish_import_plan(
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
  v_operation_id uuid;
  v_actor_id uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  v_operation_id := v_import.checking_operation_id;
  v_actor_id := v_import.checking_actor_id;

  UPDATE public.imports_migration_imports AS i
     SET status = 'ready_to_review',
         plan_revision = i.checking_revision,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, v_operation_id,
    'plan_built', v_actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'finished', 'tenant_id', v_import.tenant_id, 'row_count', v_import.row_count);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.finish_import_plan(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.finish_import_plan(uuid, uuid, bigint) TO service_role;

CREATE FUNCTION tenant_guard.stop_import_plan(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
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

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  UPDATE public.imports_migration_imports AS i
     SET checking_stopped = p_code,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'stopped', 'tenant_id', v_import.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.stop_import_plan(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_import_plan(uuid, uuid, text) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.request_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.request_data_import_plan(p_tenant_id, p_operation_id, p_import_id, p_expected_revision);
$$;

ALTER FUNCTION public.request_data_import_plan(uuid, uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_data_import_plan(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_data_import_plan(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION public.decide_import_review_rows(
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_choice text,
  p_reason_code text,
  p_rows jsonb,
  p_seen_decision integer,
  p_skip_changed boolean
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
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.decide_import_review_rows(v_tenant, p_membership_id, p_actor_user_id, p_operation_id, p_import_id, p_plan_revision, p_choice, p_reason_code, p_rows, p_seen_decision, p_skip_changed);
END;
$$;

ALTER FUNCTION public.decide_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_import_review_rows(uuid, uuid, uuid, uuid, integer, text, text, jsonb, integer, boolean) TO service_role;

CREATE FUNCTION public.read_import_review_rows(
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_group text,
  p_reason_code text,
  p_problem_code text,
  p_search text,
  p_outcome text,
  p_after_row integer,
  p_limit integer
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
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.read_import_review_rows(v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_plan_revision, p_group, p_reason_code, p_problem_code, p_search, p_outcome, p_after_row, p_limit);
END;
$$;

ALTER FUNCTION public.read_import_review_rows(uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_review_rows(uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_review_rows(uuid, uuid, uuid, integer, text, text, text, text, text, integer, integer) TO service_role;

CREATE FUNCTION public.read_import_review_records(
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_group text,
  p_outcome text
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
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.read_import_review_records(v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_plan_revision, p_group, p_outcome);
END;
$$;

ALTER FUNCTION public.read_import_review_records(uuid, uuid, uuid, integer, text, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_review_records(uuid, uuid, uuid, integer, text, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_review_records(uuid, uuid, uuid, integer, text, text) TO service_role;

CREATE FUNCTION public.read_import_plan_job(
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
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.read_import_plan_job(v_tenant, p_dispatch_request_id);
END;
$$;

ALTER FUNCTION public.read_import_plan_job(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_plan_job(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_plan_job(uuid) TO service_role;

CREATE FUNCTION public.read_import_plan_chunk(
  p_dispatch_request_id uuid,
  p_fencing_token bigint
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
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.read_import_plan_chunk(v_tenant, p_dispatch_request_id, p_fencing_token);
END;
$$;

ALTER FUNCTION public.read_import_plan_chunk(uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_plan_chunk(uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_plan_chunk(uuid, bigint) TO service_role;

CREATE FUNCTION public.open_import_plan(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_content text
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
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.open_import_plan(v_tenant, p_dispatch_request_id, p_fencing_token, p_content);
END;
$$;

ALTER FUNCTION public.open_import_plan(uuid, bigint, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.open_import_plan(uuid, bigint, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_import_plan(uuid, bigint, text) TO service_role;

CREATE FUNCTION public.stage_import_plan_rows(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_first_position integer,
  p_rows jsonb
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
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.stage_import_plan_rows(v_tenant, p_dispatch_request_id, p_fencing_token, p_first_position, p_rows);
END;
$$;

ALTER FUNCTION public.stage_import_plan_rows(uuid, bigint, integer, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stage_import_plan_rows(uuid, bigint, integer, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stage_import_plan_rows(uuid, bigint, integer, jsonb) TO service_role;

CREATE FUNCTION public.record_import_plan_rows(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_rows jsonb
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
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.record_import_plan_rows(v_tenant, p_dispatch_request_id, p_fencing_token, p_rows);
END;
$$;

ALTER FUNCTION public.record_import_plan_rows(uuid, bigint, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_import_plan_rows(uuid, bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_import_plan_rows(uuid, bigint, jsonb) TO service_role;

CREATE FUNCTION public.finish_import_plan(
  p_dispatch_request_id uuid,
  p_fencing_token bigint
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
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.finish_import_plan(v_tenant, p_dispatch_request_id, p_fencing_token);
END;
$$;

ALTER FUNCTION public.finish_import_plan(uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_import_plan(uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_import_plan(uuid, bigint) TO service_role;

CREATE FUNCTION public.stop_import_plan(
  p_dispatch_request_id uuid,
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
   WHERE r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.stop_import_plan(v_tenant, p_dispatch_request_id, p_code);
END;
$$;

ALTER FUNCTION public.stop_import_plan(uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stop_import_plan(uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stop_import_plan(uuid, text) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
