-- AL-2555 (P30-F12, part A). Phase 30: the one Retention sweep, in report-only mode.
--
-- 1. private.imports_deletion_date: the only place that turns the recorded clocks of an artifact
--    into a deletion date. A clock that has not started, or a fact that is missing, gives no date.
-- 2. public.imports_migration_sweep_settings: the pause of the sweep and the mode of each class, for
--    every ministry at once. It starts empty, and empty means running and report-only. This file sets
--    no class to deleting. platform.change_imports_sweep is the only way in, and it refuses deleting
--    until a report-only run with the present rules has seen the class and finished
--    (public.imports_migration_sweep_class_reports). A mode belongs to the version of the rules it was
--    set for: with other rules the class is report-only again until the operator sets it anew.
-- 3. public.imports_migration_sweep_runs and public.imports_migration_sweep_findings: what each run saw.
--    A finding is written when the answer for an artifact changes, not every day.
-- 4. tenant_guard.sweep_sources: which tables hold artifacts and which cadence sweeps them. A test
--    fails when a table with a Retention class is in no source.
-- 5. tenant_guard.sweep_answers: the one deletion guard. The report and the deletion both ask it.
--    tenant_guard.delete_sweep_piece is the only function that deletes an artifact. The run counts an
--    artifact that was due for deletion and is still there without a new answer as failed.
-- 6. public.request_import_sweeps: the dispatch recovery scan asks it which ministries are due. The
--    period comes from the database clock and is part of the key of the request, so two scans or a
--    repeated event never give a second run for the same period.
-- 7. public.admin_workflow_run_summaries, the only existing function that this file replaces: the
--    Workflows page of a ministry leaves out the sweep, which nobody there can do anything about, and the
--    jobs of a Legal hold, whose placing and time not everybody who sees the page may learn. The text is
--    that of 20270357364100 with one more condition; signature, owner and grants stay.
--
-- Lock order: dispatch request, chunk lease, sweep run, import, sweep settings (shared), rows of the
-- import. The commands of an import take the same order without the run and the settings. A change of
-- the settings takes the settings lock alone and exclusively: when a pause has returned, no deletion
-- is still under way.
--
-- Locks: the new tenant tables have a foreign key to public.tenants, which takes SHARE ROW EXCLUSIVE
-- on it until COMMIT. Each lock waits at most five seconds. The field policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at the first CREATE TABLE (42P07) and changes nothing. This file has
-- committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_sweep_runs') IS NOT NULL;
-- Down: rollback_20270357365520_al2555_retention_sweep.sql, only while no setting, run or finding is
-- recorded. After the first one, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_sweep_settings (
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  target text NOT NULL CHECK (target IN (
    'sweep', 'final_export', 'superseded_export', 'run_staging', 'unfinished_upload', 'import_draft',
    'import_file', 'reversal_prior_values', 'plan_edit_cell_values')),
  revision integer NOT NULL CHECK (revision > 0),
  old_state text NOT NULL,
  new_state text NOT NULL,
  reason_reference text NOT NULL CHECK (reason_reference ~ '^(AL-|#)[1-9][0-9]{0,6}$'),
  rule_version integer NOT NULL CHECK (rule_version > 0),
  operator_id uuid NOT NULL CHECK (operator_id <> '00000000-0000-0000-0000-000000000000'),
  changed_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (environment, target, revision),
  CONSTRAINT imports_migration_sweep_settings_move_check CHECK (
    old_state <> new_state
    AND CASE target
          WHEN 'sweep' THEN old_state IN ('running', 'paused') AND new_state IN ('running', 'paused')
          ELSE old_state IN ('report_only', 'deleting') AND new_state IN ('report_only', 'deleting')
        END)
);

CREATE TABLE public.imports_migration_sweep_class_reports (
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  artifact_class public.imports_migration_retention_class NOT NULL,
  rule_version integer NOT NULL CHECK (rule_version > 0),
  reported_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  PRIMARY KEY (environment, artifact_class, rule_version)
);

CREATE TABLE public.imports_migration_sweep_runs (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL DEFAULT pg_catalog.gen_random_uuid(),
  sweep_cadence text NOT NULL CHECK (sweep_cadence ~ '^[a-z][a-z_]{0,39}$'),
  period_start timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'running' CHECK (state IN ('running', 'finished', 'abandoned')),
  rule_version integer NOT NULL CHECK (rule_version > 0),
  chunk integer NOT NULL DEFAULT 0 CHECK (chunk >= 0),
  from_place integer NOT NULL CHECK (from_place > 0),
  from_artifact_id uuid,
  to_place integer NOT NULL CHECK (to_place > 0),
  to_artifact_id uuid,
  due_artifact_ids uuid[] NOT NULL DEFAULT '{}',
  seen_classes public.imports_migration_retention_class[] NOT NULL DEFAULT '{}',
  seen_count integer NOT NULL DEFAULT 0 CHECK (seen_count >= 0),
  due_count integer NOT NULL DEFAULT 0 CHECK (due_count >= 0),
  kept_count integer NOT NULL DEFAULT 0 CHECK (kept_count >= 0),
  deleted_count integer NOT NULL DEFAULT 0 CHECK (deleted_count >= 0),
  failed_count integer NOT NULL DEFAULT 0 CHECK (failed_count >= 0),
  started_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  ended_at timestamptz,
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, id),
  CONSTRAINT imports_migration_sweep_runs_period_key UNIQUE (tenant_id, environment, sweep_cadence, period_start),
  CONSTRAINT imports_migration_sweep_runs_ended_check CHECK ((state = 'running') = (ended_at IS NULL))
);

CREATE TABLE public.imports_migration_sweep_findings (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  artifact_id uuid NOT NULL,
  place bigint GENERATED ALWAYS AS IDENTITY,
  run_id uuid NOT NULL,
  source text NOT NULL CHECK (source ~ '^[a-z][a-z_]{0,39}$'),
  artifact_class public.imports_migration_retention_class NOT NULL CHECK (artifact_class <> 'run_evidence'),
  answer text NOT NULL CHECK (answer IN (
    'would_delete', 'to_delete', 'partly_deleted', 'paused', 'in_use', 'waiting_for_review', 'no_longer_due',
    'deleted')),
  size_bytes bigint NOT NULL CHECK (size_bytes >= 0),
  rule_version integer NOT NULL CHECK (rule_version > 0),
  due_at timestamptz,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, artifact_id, place),
  CONSTRAINT imports_migration_sweep_findings_run_fkey
    FOREIGN KEY (tenant_id, environment, run_id)
    REFERENCES public.imports_migration_sweep_runs (tenant_id, environment, id) ON DELETE RESTRICT,
  CONSTRAINT imports_migration_sweep_findings_due_check CHECK (due_at IS NOT NULL OR answer = 'no_longer_due')
);

CREATE INDEX imports_migration_sweep_findings_run_idx
  ON public.imports_migration_sweep_findings (tenant_id, environment, run_id);

COMMENT ON TABLE public.imports_migration_sweep_settings IS
  'One appended row for each pause or resume of the Retention sweep and each change of the mode of a class, for every ministry at once (AL-2555).';
ALTER TABLE public.imports_migration_sweep_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_sweep_settings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_sweep_settings
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER imports_migration_sweep_settings_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_sweep_settings
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_settings
  ENABLE ALWAYS TRIGGER imports_migration_sweep_settings_no_mutate;
CREATE TRIGGER imports_migration_sweep_settings_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_sweep_settings
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_settings
  ENABLE ALWAYS TRIGGER imports_migration_sweep_settings_no_truncate;

COMMENT ON TABLE public.imports_migration_sweep_class_reports IS
  'The classes that a finished report-only run has covered with a version of the date rules (AL-2555).';
ALTER TABLE public.imports_migration_sweep_class_reports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_sweep_class_reports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_sweep_class_reports
  FROM PUBLIC, anon, authenticated, service_role;
CREATE TRIGGER imports_migration_sweep_class_reports_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_sweep_class_reports
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_class_reports
  ENABLE ALWAYS TRIGGER imports_migration_sweep_class_reports_no_mutate;
CREATE TRIGGER imports_migration_sweep_class_reports_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_sweep_class_reports
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_class_reports
  ENABLE ALWAYS TRIGGER imports_migration_sweep_class_reports_no_truncate;

COMMENT ON TABLE public.imports_migration_sweep_runs IS
  'One Retention sweep of one ministry for one period (AL-2555). tenant_guard grants: SELECT, INSERT, UPDATE on public.imports_migration_sweep_runs';
ALTER TABLE public.imports_migration_sweep_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_sweep_runs FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_sweep_runs
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.imports_migration_sweep_runs TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_sweep_runs
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_sweep_runs_no_delete
  BEFORE DELETE ON public.imports_migration_sweep_runs
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_runs
  ENABLE ALWAYS TRIGGER imports_migration_sweep_runs_no_delete;
CREATE TRIGGER imports_migration_sweep_runs_ended_is_fixed
  BEFORE UPDATE ON public.imports_migration_sweep_runs
  FOR EACH ROW WHEN (OLD.state <> 'running') EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_runs
  ENABLE ALWAYS TRIGGER imports_migration_sweep_runs_ended_is_fixed;
CREATE TRIGGER imports_migration_sweep_runs_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_sweep_runs
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_runs
  ENABLE ALWAYS TRIGGER imports_migration_sweep_runs_no_truncate;

CREATE TRIGGER imports_migration_sweep_runs_forward_only
  AFTER UPDATE ON public.imports_migration_sweep_runs
  FOR EACH ROW EXECUTE FUNCTION private.imports_migration_forward_only(
    'state',
    '{"states": ["running", "finished", "abandoned"], "forward": ["running>finished", "running>abandoned"], "terminal": ["finished", "abandoned"]}');
ALTER TABLE public.imports_migration_sweep_runs
  ENABLE ALWAYS TRIGGER imports_migration_sweep_runs_forward_only;

COMMENT ON TABLE public.imports_migration_sweep_findings IS
  'What the Retention sweep answered for an artifact, written when the answer changes (AL-2555). tenant_guard grants: SELECT, INSERT on public.imports_migration_sweep_findings';
ALTER TABLE public.imports_migration_sweep_findings ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_sweep_findings FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_sweep_findings
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_sweep_findings TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_sweep_findings
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_sweep_findings_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_sweep_findings
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_findings
  ENABLE ALWAYS TRIGGER imports_migration_sweep_findings_no_mutate;
CREATE TRIGGER imports_migration_sweep_findings_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_sweep_findings
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_sweep_findings
  ENABLE ALWAYS TRIGGER imports_migration_sweep_findings_no_truncate;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_sweep_' || field.record_type, field.field_key, surfaces.surface, false, false, false,
       (CASE field.field_key WHEN 'state' THEN 'public' ELSE 'internal' END)::public.field_sensitivity_category
  FROM (
    SELECT 'settings', pg_catalog.unnest(ARRAY[
      'environment', 'target', 'revision', 'old_state', 'new_state', 'reason_reference', 'rule_version',
      'operator_id', 'changed_at'])
    UNION ALL
    SELECT 'class_reports', pg_catalog.unnest(ARRAY[
      'environment', 'artifact_class', 'rule_version', 'reported_at'])
    UNION ALL
    SELECT 'runs', pg_catalog.unnest(ARRAY[
      'tenant_id', 'environment', 'id', 'sweep_cadence', 'period_start', 'state', 'rule_version', 'chunk',
      'from_place', 'from_artifact_id', 'to_place', 'to_artifact_id', 'due_artifact_ids',
      'seen_classes', 'seen_count', 'due_count', 'kept_count', 'deleted_count', 'failed_count', 'started_at', 'ended_at', 'retention_class'])
    UNION ALL
    SELECT 'findings', pg_catalog.unnest(ARRAY[
      'tenant_id', 'environment', 'artifact_id', 'place', 'run_id', 'source', 'artifact_class', 'answer',
      'size_bytes', 'rule_version', 'due_at', 'recorded_at', 'retention_class'])
  ) AS field (record_type, field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

-- Raise this number with every change of a date rule, of a clock that feeds one, or of the sources: each
-- class is then report-only until a run has reported it by the new rules and an operator has set it again.
CREATE FUNCTION private.imports_deletion_rule_version()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 1;
$$;

ALTER FUNCTION private.imports_deletion_rule_version() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_deletion_rule_version()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.imports_deletion_rule_version() TO tenant_guard;

-- Asym's owner of ministry closures has not delivered a closure date yet. Until it does, no
-- ministry has one, and the 30-day cap below never applies.
CREATE FUNCTION private.imports_tenant_closed_at(
  p_tenant_id uuid
)
RETURNS timestamptz
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT NULL::timestamptz;
$$;

ALTER FUNCTION private.imports_tenant_closed_at(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_tenant_closed_at(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.imports_tenant_closed_at(uuid) TO tenant_guard;

CREATE FUNCTION private.imports_deletion_date(
  p_class public.imports_migration_retention_class,
  p_clocks jsonb
)
RETURNS timestamptz
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET timezone = 'UTC'
AS $$
DECLARE
  c record;
  v_date timestamptz;
BEGIN
  IF p_class IS NULL OR pg_catalog.jsonb_typeof(p_clocks) IS DISTINCT FROM 'object'
     OR (p_clocks - ARRAY['go_live_at', 'switch_closed_at', 'superseded_at', 'signed_off_at', 'committed_at',
                          'discarded_at', 'final_run', 'started_at', 'changed_at', 'reversal_window_ends_at',
                          'reversal_running', 'tenant_closed_at']) <> '{}'::jsonb THEN
    RAISE EXCEPTION 'imports: a class and known clocks are required' USING ERRCODE = '22023';
  END IF;

  SELECT *
    INTO c
    FROM pg_catalog.jsonb_to_record(p_clocks) AS r (
           go_live_at timestamptz, switch_closed_at timestamptz, superseded_at timestamptz,
           signed_off_at timestamptz, committed_at timestamptz, discarded_at timestamptz, final_run boolean,
           started_at timestamptz, changed_at timestamptz, reversal_window_ends_at timestamptz,
           reversal_running boolean, tenant_closed_at timestamptz);

  v_date := CASE p_class
    WHEN 'final_export' THEN
      CASE WHEN c.go_live_at IS NOT NULL
           THEN LEAST(c.switch_closed_at + interval '90 days', c.go_live_at + interval '24 months') END
    WHEN 'superseded_export' THEN GREATEST(c.superseded_at, c.signed_off_at) + interval '30 days'
    WHEN 'run_staging' THEN
      CASE c.final_run WHEN true THEN c.go_live_at + interval '30 days'
                       WHEN false THEN GREATEST(c.committed_at, c.discarded_at) + interval '30 days' END
    WHEN 'unfinished_upload' THEN c.started_at + interval '24 hours'
    WHEN 'import_draft' THEN c.changed_at + interval '14 days'
    WHEN 'import_file' THEN c.committed_at + interval '30 days'
    WHEN 'reversal_prior_values' THEN CASE WHEN c.reversal_running IS FALSE THEN c.reversal_window_ends_at END
    WHEN 'plan_edit_cell_values' THEN c.reversal_window_ends_at
  END;

  IF p_class IN ('final_export', 'superseded_export', 'run_staging') THEN
    v_date := LEAST(v_date, c.tenant_closed_at + interval '30 days');
  END IF;

  RETURN v_date;
END;
$$;

ALTER FUNCTION private.imports_deletion_date(public.imports_migration_retention_class, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_deletion_date(public.imports_migration_retention_class, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.imports_deletion_date(public.imports_migration_retention_class, jsonb) TO tenant_guard;

-- The mode in force of the sweep and of each class, which is not always the last word that was stored.
CREATE FUNCTION private.imports_sweep_modes()
RETURNS TABLE (target text, place bigint, revision integer, state text, reported boolean)
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT t.target,
         t.place,
         coalesce(s.revision, 0),
         CASE
           WHEN t.target = 'sweep' THEN coalesce(s.new_state, 'running')
           WHEN s.new_state = 'deleting' AND s.rule_version = private.imports_deletion_rule_version() AND c.reported
             THEN 'deleting'
           ELSE 'report_only'
         END,
         c.reported
    FROM pg_catalog.unnest(ARRAY[
           'sweep', 'final_export', 'superseded_export', 'run_staging', 'unfinished_upload', 'import_draft',
           'import_file', 'reversal_prior_values', 'plan_edit_cell_values']) WITH ORDINALITY AS t (target, place)
   CROSS JOIN LATERAL (
     SELECT EXISTS (
       SELECT FROM public.imports_migration_sweep_class_reports AS r
        WHERE r.environment = private.imports_environment()
          AND r.artifact_class::text = t.target
          AND r.rule_version = private.imports_deletion_rule_version()) AS reported) AS c
    LEFT JOIN LATERAL (
      SELECT g.new_state, g.revision, g.rule_version
        FROM public.imports_migration_sweep_settings AS g
       WHERE g.environment = private.imports_environment()
         AND g.target = t.target
       ORDER BY g.revision DESC
       LIMIT 1) AS s ON true;
$$;

ALTER FUNCTION private.imports_sweep_modes() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_sweep_modes()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.imports_sweep_state()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  RETURN (
    SELECT pg_catalog.jsonb_build_object(
             'paused', pg_catalog.bool_or(m.target = 'sweep' AND m.state <> 'running'),
             'deleting', coalesce(pg_catalog.jsonb_agg(m.target) FILTER (WHERE m.state = 'deleting'), '[]'::jsonb))
      FROM private.imports_sweep_modes() AS m);
EXCEPTION WHEN OTHERS THEN
  RETURN '{"paused": true, "deleting": []}'::jsonb;
END;
$$;

ALTER FUNCTION private.imports_sweep_state() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_sweep_state()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.imports_sweep_state() TO tenant_guard;

CREATE FUNCTION private.record_imports_class_reports(
  p_classes public.imports_migration_retention_class[]
)
RETURNS void
LANGUAGE sql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
  INSERT INTO public.imports_migration_sweep_class_reports (environment, artifact_class, rule_version)
  SELECT private.imports_environment(), c.artifact_class, private.imports_deletion_rule_version()
    FROM pg_catalog.unnest(p_classes) AS c (artifact_class)
  ON CONFLICT (environment, artifact_class, rule_version) DO NOTHING;
$$;

ALTER FUNCTION private.record_imports_class_reports(public.imports_migration_retention_class[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.record_imports_class_reports(public.imports_migration_retention_class[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.record_imports_class_reports(public.imports_migration_retention_class[]) TO tenant_guard;

CREATE FUNCTION platform.change_imports_sweep(
  p_target text,
  p_state text,
  p_reason text,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
  v_mode record;
BEGIN
  PERFORM private.lock_platform_operator_row(v_operator);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_target IS NULL OR p_state IS NULL OR p_reason IS NULL OR p_expected_revision IS NULL THEN
    RAISE EXCEPTION 'imports: a target, a state, a reason and a revision are required' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('imports_sweep_settings', 0));

  SELECT m.*
    INTO v_mode
    FROM private.imports_sweep_modes() AS m
   WHERE m.target = p_target;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the target is not known' USING ERRCODE = '22023';
  END IF;

  IF p_expected_revision <> v_mode.revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_mode.revision);
  END IF;

  IF p_state = v_mode.state THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unchanged', 'revision', v_mode.revision);
  END IF;

  IF p_state = 'deleting' AND NOT v_mode.reported THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_reported', 'revision', v_mode.revision);
  END IF;

  INSERT INTO public.imports_migration_sweep_settings (
    environment, target, revision, old_state, new_state, reason_reference, rule_version, operator_id
  )
  VALUES (
    private.imports_environment(), p_target, v_mode.revision + 1, v_mode.state, p_state, p_reason,
    private.imports_deletion_rule_version(), v_operator
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'changed', 'revision', v_mode.revision + 1);
END;
$$;

ALTER FUNCTION platform.change_imports_sweep(text, text, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.change_imports_sweep(text, text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.change_imports_sweep(text, text, text, integer) TO authenticated;

CREATE FUNCTION public.change_imports_sweep(
  p_target text,
  p_state text,
  p_reason text,
  p_expected_revision integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.change_imports_sweep(p_target, p_state, p_reason, p_expected_revision);
$$;

ALTER FUNCTION public.change_imports_sweep(text, text, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.change_imports_sweep(text, text, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_imports_sweep(text, text, text, integer) TO authenticated;

CREATE FUNCTION platform.imports_sweep_settings()
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_operator uuid := platform.require_operator();
BEGIN
  RETURN (
    SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'target', m.target, 'state', m.state, 'revision', m.revision, 'reported', m.reported) ORDER BY m.place)
      FROM private.imports_sweep_modes() AS m);
END;
$$;

ALTER FUNCTION platform.imports_sweep_settings() OWNER TO postgres;
REVOKE ALL ON FUNCTION platform.imports_sweep_settings()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION platform.imports_sweep_settings() TO authenticated;

CREATE FUNCTION public.imports_sweep_settings()
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT platform.imports_sweep_settings();
$$;

ALTER FUNCTION public.imports_sweep_settings() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.imports_sweep_settings()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.imports_sweep_settings() TO authenticated;

-- ROWS keeps the planner from expecting a thousand cadences: with that guess the scan below read the whole
-- history of requests each time.
CREATE FUNCTION public.import_sweep_cadences()
RETURNS TABLE (cadence text, lasts interval)
LANGUAGE sql
IMMUTABLE
ROWS 1
SECURITY INVOKER
SET search_path = ''
AS $$
  VALUES ('daily', interval '1 day');
$$;

ALTER FUNCTION public.import_sweep_cadences() OWNER TO postgres;
REVOKE ALL ON FUNCTION public.import_sweep_cadences()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.import_sweep_cadences() TO service_role;
GRANT EXECUTE ON FUNCTION public.import_sweep_cadences() TO tenant_guard;

CREATE FUNCTION public.request_import_sweeps(
  p_limit integer
)
RETURNS SETOF public.workflow_dispatch_requests
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH due AS (
    SELECT t.id AS tenant_id,
           c.cadence || ':' || pg_catalog.to_char(
             pg_catalog.date_bin(c.lasts, pg_catalog.statement_timestamp(), '2000-01-01T00:00:00Z'::timestamptz)
               AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI"Z"') AS subject_id
      FROM public.import_sweep_cadences() AS c
     CROSS JOIN public.tenants AS t
     WHERE NOT EXISTS (
       SELECT FROM public.workflow_dispatch_requests AS r
        WHERE r.tenant_id = t.id
          AND r.subject_type = 'import_sweep'
          AND pg_catalog.starts_with(r.subject_id, c.cadence || ':')
          AND (r.status IN ('pending', 'processing', 'failed')
               OR (r.status = 'dispatched' AND r.lease_expires_at IS NOT NULL)))
  )
  INSERT INTO public.workflow_dispatch_requests
    (tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context)
  SELECT d.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_sweep', d.subject_id,
         'workflow-chunk/import_sweep/' || d.subject_id || '/1/1',
         '{"planRevision": 1, "chunk": 1}'::jsonb
    FROM due AS d
   WHERE NOT EXISTS (
     SELECT FROM public.workflow_dispatch_requests AS r
      WHERE r.tenant_id = d.tenant_id
        AND r.idempotency_key = 'workflow-chunk/import_sweep/' || d.subject_id || '/1/1')
   ORDER BY d.tenant_id, d.subject_id
   LIMIT GREATEST(p_limit, 0)
  ON CONFLICT (tenant_id, idempotency_key) DO NOTHING
  RETURNING *;
$$;

ALTER FUNCTION public.request_import_sweeps(integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_import_sweeps(integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.request_import_sweeps(integer) TO service_role;

-- Each source says which cadence sweeps it, the classes it can hold and the tables of its artifacts. To
-- add one, give it a place here and a branch in the three functions that follow. A table that refers to a
-- table of another source also belongs to that source, in its tables and in its branches: its rows have
-- to go with that artifact, or they stop the deletion.
CREATE FUNCTION tenant_guard.sweep_sources()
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

ALTER FUNCTION tenant_guard.sweep_sources() OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sweep_sources()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sweep_sources() TO tenant_guard;

GRANT DELETE ON TABLE
  public.imports_migration_held_rows,
  public.imports_migration_plan_decisions,
  public.imports_migration_staged_rows,
  public.imports_migration_plan_revisions,
  public.imports_migration_mapping_versions,
  public.imports_migration_imports
  TO tenant_guard;

-- needed_classes are the classes that must all be set to deleting before the artifact may go: a draft
-- also holds the rows of its own checks, which are staging. A check runs while its dispatch request is
-- open; one that was given up keeps nothing.
CREATE FUNCTION tenant_guard.list_sweep_artifacts(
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

ALTER FUNCTION tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.list_sweep_artifacts(uuid, text, uuid, integer, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.sweep_artifact_size(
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

ALTER FUNCTION tenant_guard.sweep_artifact_size(uuid, text, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sweep_artifact_size(uuid, text, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sweep_artifact_size(uuid, text, uuid) TO tenant_guard;

-- Deletes up to p_limit rows of one artifact, children first, and answers whether nothing is left. A
-- draft loses its plan with the first piece: a deletion that stops halfway must leave nothing that
-- somebody could still confirm. It decides nothing: only tenant_guard.delete_import_sweep_artifact calls it, after the guard has answered.
CREATE FUNCTION tenant_guard.delete_sweep_piece(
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

ALTER FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer) TO tenant_guard;
COMMENT ON FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer) IS
  'The only function that deletes an artifact with a Retention class (AL-2555). tenant_guard grants: DELETE on public.imports_migration_held_rows. tenant_guard grants: DELETE on public.imports_migration_plan_decisions. tenant_guard grants: DELETE on public.imports_migration_staged_rows. tenant_guard grants: DELETE on public.imports_migration_plan_revisions. tenant_guard grants: DELETE on public.imports_migration_mapping_versions. tenant_guard grants: DELETE on public.imports_migration_imports.';

-- The deletion guard. For each artifact: its date by the rules, whether something still needs it, and
-- what the pause and the modes allow, all read now. is_new says that the sweep has not recorded this
-- answer yet; seen_class is the class the artifact has now.
CREATE FUNCTION tenant_guard.sweep_answers(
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

ALTER FUNCTION tenant_guard.sweep_answers(uuid, text, uuid, integer, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.sweep_answers(uuid, text, uuid, integer, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.sweep_answers(uuid, text, uuid, integer, uuid) TO tenant_guard;

-- How many of these artifacts the sweep still has to delete: a deletion that failed leaves the answer
-- as it was, and every other end writes a new one.
CREATE FUNCTION tenant_guard.count_undeleted_artifacts(
  p_tenant_id uuid,
  p_artifact_ids uuid[]
)
RETURNS integer
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.count(*)::integer
    FROM pg_catalog.unnest(p_artifact_ids) AS d (artifact_id)
   CROSS JOIN LATERAL (
     SELECT f.answer
       FROM public.imports_migration_sweep_findings AS f
      WHERE f.tenant_id = p_tenant_id
        AND f.environment = private.imports_environment()
        AND f.artifact_id = d.artifact_id
      ORDER BY f.place DESC
      LIMIT 1) AS l
   WHERE l.answer IN ('to_delete', 'partly_deleted');
$$;

ALTER FUNCTION tenant_guard.count_undeleted_artifacts(uuid, uuid[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.count_undeleted_artifacts(uuid, uuid[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.count_undeleted_artifacts(uuid, uuid[]) TO tenant_guard;

CREATE FUNCTION tenant_guard.hold_import_sweep(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  OUT outcome text,
  OUT run public.imports_migration_sweep_runs,
  OUT lease public.workflow_chunk_leases
)
RETURNS record
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_cadence text;
  v_period timestamptz;
  v_place integer;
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
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant' USING ERRCODE = '42501';
  END IF;

  IF (v_request.workflow_name = 'workflows/chunk.requested'
      AND v_request.subject_type = 'import_sweep'
      AND v_request.subject_id ~ '^[a-z][a-z_]{0,39}:[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}Z$') IS NOT TRUE THEN
    outcome := 'not_found';
    RETURN;
  END IF;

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

  v_cadence := pg_catalog.split_part(v_request.subject_id, ':', 1);
  v_period := pg_catalog.substr(v_request.subject_id, pg_catalog.length(v_cadence) + 2)::timestamptz;

  IF v_period > pg_catalog.clock_timestamp()
     OR NOT EXISTS (SELECT FROM public.import_sweep_cadences() AS c WHERE c.cadence = v_cadence) THEN
    outcome := 'not_found';
    RETURN;
  END IF;

  IF lease.chunk_key = 1 THEN
    SELECT coalesce(pg_catalog.min(s.place), 2147483647)
      INTO v_place
      FROM tenant_guard.sweep_sources() AS s
     WHERE s.cadence = v_cadence;

    INSERT INTO public.imports_migration_sweep_runs (
      tenant_id, environment, sweep_cadence, period_start, rule_version, from_place, to_place, retention_class
    )
    VALUES (
      p_tenant_id, private.imports_environment(), v_cadence, v_period, private.imports_deletion_rule_version(),
      v_place, v_place, 'run_evidence'
    )
    ON CONFLICT (tenant_id, environment, sweep_cadence, period_start) DO NOTHING;

    IF FOUND THEN
      UPDATE public.imports_migration_sweep_runs AS r
         SET state = 'abandoned',
             ended_at = pg_catalog.clock_timestamp()
       WHERE r.tenant_id = p_tenant_id
         AND r.environment = private.imports_environment()
         AND r.sweep_cadence = v_cadence
         AND r.period_start < v_period
         AND r.state = 'running';
    END IF;
  END IF;

  SELECT r.*
    INTO run
    FROM public.imports_migration_sweep_runs AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.environment = private.imports_environment()
     AND r.sweep_cadence = v_cadence
     AND r.period_start = v_period
     FOR UPDATE OF r;

  outcome := CASE
    WHEN run.id IS NULL THEN 'not_found'
    WHEN run.state <> 'running' THEN 'ended'
    ELSE 'held'
  END;
END;
$$;

ALTER FUNCTION tenant_guard.hold_import_sweep(uuid, uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.hold_import_sweep(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_import_sweep(uuid, uuid, bigint) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- One page. A page that is asked for again looks only at what the first attempt found due, so that it
-- counts nothing twice and takes in nothing that came later.
CREATE FUNCTION tenant_guard.report_import_sweep_page(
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

REVOKE ALL ON FUNCTION tenant_guard.report_import_sweep_page(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.report_import_sweep_page(uuid, uuid, bigint) TO service_role;

-- One piece of one artifact. The answer of the page before is not trusted: the import is locked, the
-- settings are locked against a change, and the guard answers again. The log names the size from before
-- the first piece, also when a stop lies between two pieces.
CREATE FUNCTION tenant_guard.delete_import_sweep_artifact(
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

REVOKE ALL ON FUNCTION tenant_guard.delete_import_sweep_artifact(uuid, uuid, bigint, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.delete_import_sweep_artifact(uuid, uuid, bigint, text, uuid, integer) TO service_role;

CREATE FUNCTION tenant_guard.finish_import_sweep(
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
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_sweep(p_tenant_id, p_dispatch_request_id, p_fencing_token);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome, 'tenant_id', p_tenant_id);
  END IF;

  v_run := v_held.run;

  IF v_run.chunk <> (v_held.lease).chunk_key OR v_run.to_place <> 2147483647 THEN
    RAISE EXCEPTION 'imports: the run has pages left' USING ERRCODE = '22023';
  END IF;

  UPDATE public.imports_migration_sweep_runs AS r
     SET state = 'finished',
         failed_count = v_run.failed_count
           + tenant_guard.count_undeleted_artifacts(p_tenant_id, v_run.due_artifact_ids),
         ended_at = pg_catalog.clock_timestamp()
   WHERE r.tenant_id = v_run.tenant_id
     AND r.environment = v_run.environment
     AND r.id = v_run.id
  RETURNING r.* INTO v_run;

  IF v_run.rule_version = private.imports_deletion_rule_version() THEN
    PERFORM private.record_imports_class_reports(v_run.seen_classes);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'finished',
    'tenant_id', p_tenant_id,
    'seen', v_run.seen_count,
    'due', v_run.due_count,
    'kept', v_run.kept_count,
    'deleted', v_run.deleted_count,
    'failed', v_run.failed_count);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.finish_import_sweep(uuid, uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.finish_import_sweep(uuid, uuid, bigint) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.report_import_sweep_page(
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

  RETURN tenant_guard.report_import_sweep_page(v_tenant, p_dispatch_request_id, p_fencing_token);
END;
$$;

ALTER FUNCTION public.report_import_sweep_page(uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.report_import_sweep_page(uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.report_import_sweep_page(uuid, bigint) TO service_role;

CREATE FUNCTION public.delete_import_sweep_artifact(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_source text,
  p_artifact_id uuid,
  p_piece integer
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

  RETURN tenant_guard.delete_import_sweep_artifact(v_tenant, p_dispatch_request_id, p_fencing_token, p_source, p_artifact_id, p_piece);
END;
$$;

ALTER FUNCTION public.delete_import_sweep_artifact(uuid, bigint, text, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.delete_import_sweep_artifact(uuid, bigint, text, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.delete_import_sweep_artifact(uuid, bigint, text, uuid, integer) TO service_role;

CREATE FUNCTION public.finish_import_sweep(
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

  RETURN tenant_guard.finish_import_sweep(v_tenant, p_dispatch_request_id, p_fencing_token);
END;
$$;

ALTER FUNCTION public.finish_import_sweep(uuid, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_import_sweep(uuid, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_import_sweep(uuid, bigint) TO service_role;

-- As in 20270357364100, without two kinds of jobs that Asym runs for itself. The filter stands before the
-- LIMIT, or the daily sweep would push the runs of the ministry out of its list.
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
       ORDER BY r.created_at DESC
       LIMIT 50
    )
    SELECT r.id,
           r.product_area,
           r.workflow_name,
           r.subject_type,
           r.subject_id,
           CASE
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

NOTIFY pgrst, 'reload schema';
COMMIT;
