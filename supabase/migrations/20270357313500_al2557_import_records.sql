-- AL-2557 (P30-E01). Phase 30: the records of an import, from its draft to its
-- outcomes, and the commands and reads a staff member needs up to Confirm.
--
-- 1. public.imports_migration_imports: one row for each import. It holds the
--    status, the reviewed file, the counts and who confirmed. Its counts are
--    the only counts: a trigger takes them from the stored rows.
-- 2. public.imports_migration_import_steps: who did which step, and when. An
--    operation ID is stored once, so a repeated request is recognized. The rows
--    have no foreign key to the import: they are evidence, and stay when the
--    Retention sweep deletes a draft.
-- 3. public.imports_migration_mapping_versions: each version of the header row
--    and of the columns.
-- 4. public.imports_migration_plan_revisions: each plan, as the text that was
--    stored. A version 1 plan of #2347 is stored and read back unchanged.
-- 5. public.imports_migration_staged_rows: the planned rows of a plan.
-- 6. public.imports_migration_row_outcomes: at most one outcome for each row of
--    an import. Nothing writes here yet; the job of AL-2557 does.
-- 7. private.guard_first_importer_start and two triggers on
--    private.import_batches: the first importer does not start while an import runs.
-- 8. private.imports_ministry_time_zone, private.guard_imports_migration_import,
--    and the human lane (imports.commit): ten functions of tenant_guard with
--    their public wrappers.
--
-- A column header, a file name, an import name and a cell are personal data.
-- No client role can read a table here, and no function writes one of them to
-- a log or to an error.
--
-- A command writes only while the kind of the import is switched on. An ID of
-- another organization and an unknown ID get the same answer.
--
-- An import and a batch of the first importer (AL-2686) never run beside each
-- other for one organization. Confirm refuses while a batch commits or reverses,
-- or is paused in one of the two. A batch that would enter that state is refused
-- while an import has the status importing. A batch that is already in it goes on.
-- That importer keeps no environment, so a batch counts for the environment of
-- this database, and an import of the other environment does not hold it up. No
-- function of that importer changes.
--
-- What was confirmed is fixed. Two things may still change, also when the import
-- is finished: its name, and its file name, which can only be forgotten. The
-- digests, the profile and the column numbers with their fields are copied to the
-- import at Confirm, because the columns, the plan and its rows are staging and
-- are deleted. No header and no cell is copied.
--
-- Lock order of Confirm and of a starting batch: the status of the organization
-- and the assignment, then the own import or batch, then the advisory lock
-- 'imports_active:<organization>'. The other side is read after that lock, in a
-- new statement, and never locked. So one of the two waits, sees the other, and
-- neither waits for a row of the other. Both refuse a transaction that is not at
-- read committed, because its older snapshot would hide the other side.
--
-- Locks of this file: the foreign keys take SHARE ROW EXCLUSIVE on public.tenants
-- until COMMIT, without a scan, because the referencing tables are new and empty.
-- The two triggers take SHARE ROW EXCLUSIVE on private.import_batches until
-- COMMIT, without a scan: a batch can be read, and a write to one waits. The field
-- policy insert takes ROW EXCLUSIVE. Each lock waits at most five seconds.
--
-- Recovery. A second run stops at CREATE TABLE (42P07) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regclass('public.imports_migration_imports') IS NOT NULL;
-- Down: rollback_20270357313500_al2557_import_records.sql, only while no import is recorded.
-- After the first import, repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE TABLE public.imports_migration_imports (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  id uuid NOT NULL CHECK (id <> '00000000-0000-0000-0000-000000000000'),
  kind text NOT NULL CHECK (kind IN ('people_import')),
  name text NOT NULL
    CHECK (name = pg_catalog.btrim(name) AND pg_catalog.char_length(name) BETWEEN 1 AND 200),
  status text NOT NULL DEFAULT 'draft'
    CHECK (status IN ('draft', 'checking_file', 'ready_to_review', 'importing', 'done', 'needs_attention')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_by uuid NOT NULL CHECK (created_by <> '00000000-0000-0000-0000-000000000000'),
  created_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  updated_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  file_id uuid,
  file_name text CHECK (pg_catalog.char_length(file_name) BETWEEN 1 AND 1000),
  file_type text CHECK (file_type IN ('csv', 'tsv', 'txt')),
  file_bytes bigint CHECK (file_bytes >= 0),
  mapping_version integer CHECK (mapping_version > 0),
  plan_revision integer CHECK (plan_revision > 0),
  row_count integer CHECK (row_count >= 0),
  new_count integer CHECK (new_count >= 0),
  needs_fixing_count integer CHECK (needs_fixing_count >= 0),
  written_count integer NOT NULL DEFAULT 0 CHECK (written_count >= 0),
  not_written_count integer NOT NULL DEFAULT 0 CHECK (not_written_count >= 0),
  confirmed_by uuid CHECK (confirmed_by <> '00000000-0000-0000-0000-000000000000'),
  confirmed_at timestamptz,
  acting_profile_id uuid CHECK (acting_profile_id <> '00000000-0000-0000-0000-000000000000'),
  acting_needs jsonb
    CHECK (pg_catalog.jsonb_typeof(acting_needs) = 'array' AND acting_needs <> '[]'::jsonb),
  file_sha256 text CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  plan_sha256 text CHECK (plan_sha256 ~ '^[0-9a-f]{64}$'),
  schema_version integer CHECK (schema_version > 0),
  profile_id text CHECK (profile_id <> ''),
  profile_version text CHECK (profile_version <> ''),
  mapped_fields jsonb CHECK (pg_catalog.jsonb_typeof(mapped_fields) = 'array'),
  finished_at timestamptz,
  retention_class public.imports_migration_retention_class NOT NULL,
  PRIMARY KEY (tenant_id, environment, id),
  CONSTRAINT imports_migration_imports_file_check
    CHECK (pg_catalog.num_nonnulls(file_id, file_type, file_bytes)
           = CASE WHEN status = 'draft' THEN 0 ELSE 3 END),
  CONSTRAINT imports_migration_imports_file_name_kept_check
    CHECK (CASE WHEN file_name IS NULL THEN status = 'draft' OR confirmed_at IS NOT NULL
                ELSE status <> 'draft' END),
  CONSTRAINT imports_migration_imports_mapping_check
    CHECK (mapping_version IS NULL OR file_id IS NOT NULL),
  CONSTRAINT imports_migration_imports_plan_check
    CHECK (pg_catalog.num_nonnulls(plan_revision, row_count, new_count, needs_fixing_count)
           = CASE WHEN plan_revision IS NULL THEN 0 ELSE 4 END
           AND (plan_revision IS NULL OR mapping_version IS NOT NULL)),
  CONSTRAINT imports_migration_imports_review_counts_check
    CHECK (new_count + needs_fixing_count = row_count),
  CONSTRAINT imports_migration_imports_confirmed_check
    CHECK (pg_catalog.num_nonnulls(confirmed_by, confirmed_at, acting_profile_id, acting_needs,
             file_sha256, plan_sha256, schema_version, profile_id, profile_version, mapped_fields)
           = CASE WHEN status IN ('importing', 'done', 'needs_attention') THEN 10 ELSE 0 END),
  CONSTRAINT imports_migration_imports_confirmed_plan_check
    CHECK (confirmed_at IS NULL
           OR (plan_revision IS NOT NULL AND row_count > 0 AND needs_fixing_count = 0)),
  CONSTRAINT imports_migration_imports_outcome_counts_check
    CHECK (written_count + not_written_count
           <= CASE WHEN confirmed_at IS NULL THEN 0 ELSE row_count END),
  CONSTRAINT imports_migration_imports_end_check
    CHECK (CASE status
             WHEN 'done' THEN finished_at IS NOT NULL AND written_count = row_count
             WHEN 'needs_attention' THEN finished_at IS NOT NULL AND not_written_count > 0
                                         AND written_count + not_written_count = row_count
             ELSE finished_at IS NULL
           END),
  CONSTRAINT imports_migration_imports_retention_check
    CHECK (retention_class::text
           = CASE WHEN confirmed_at IS NULL THEN 'import_draft' ELSE 'run_evidence' END)
);

CREATE TABLE public.imports_migration_import_steps (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  operation_id uuid NOT NULL CHECK (operation_id <> '00000000-0000-0000-0000-000000000000'),
  step text NOT NULL
    CHECK (step IN ('draft_started', 'file_recorded', 'header_confirmed', 'columns_confirmed', 'plan_built', 'import_confirmed')),
  actor_id uuid NOT NULL CHECK (actor_id <> '00000000-0000-0000-0000-000000000000'),
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, revision),
  CONSTRAINT imports_migration_import_steps_operation_key
    UNIQUE (tenant_id, environment, operation_id)
);

CREATE TABLE public.imports_migration_mapping_versions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  header_row integer NOT NULL CHECK (header_row > 0),
  separator text NOT NULL CHECK (separator IN (',', ';', E'\t')),
  text_encoding text CHECK (text_encoding = 'windows-1252'),
  columns jsonb NOT NULL CHECK (pg_catalog.jsonb_typeof(columns) = 'array'),
  confirmed boolean NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_staging'),
  PRIMARY KEY (tenant_id, environment, import_id, version),
  CONSTRAINT imports_migration_mapping_versions_import_fkey
    FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT
);

CREATE TABLE public.imports_migration_plan_revisions (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  revision integer NOT NULL CHECK (revision > 0),
  operation_id uuid NOT NULL CHECK (operation_id <> '00000000-0000-0000-0000-000000000000'),
  mapping_version integer NOT NULL,
  schema_version integer NOT NULL CHECK (schema_version > 0),
  profile_id text NOT NULL CHECK (profile_id <> ''),
  profile_version text NOT NULL CHECK (profile_version <> ''),
  row_count integer NOT NULL CHECK (row_count >= 0),
  content text NOT NULL,
  content_sha256 text NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_staging'),
  PRIMARY KEY (tenant_id, environment, import_id, revision),
  CONSTRAINT imports_migration_plan_revisions_operation_key
    UNIQUE (tenant_id, environment, operation_id),
  CONSTRAINT imports_migration_plan_revisions_mapping_fkey
    FOREIGN KEY (tenant_id, environment, import_id, mapping_version)
    REFERENCES public.imports_migration_mapping_versions (tenant_id, environment, import_id, version)
    ON DELETE RESTRICT,
  CONSTRAINT imports_migration_plan_revisions_digest_check
    CHECK (content_sha256 = pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex'))
);

CREATE TABLE public.imports_migration_staged_rows (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  plan_revision integer NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  position integer NOT NULL CHECK (position > 0),
  planned text NOT NULL CHECK (planned IN ('new', 'needs_fixing')),
  content jsonb NOT NULL,
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_staging'),
  PRIMARY KEY (tenant_id, environment, import_id, plan_revision, row_number),
  CONSTRAINT imports_migration_staged_rows_position_key
    UNIQUE (tenant_id, environment, import_id, plan_revision, position),
  CONSTRAINT imports_migration_staged_rows_plan_fkey
    FOREIGN KEY (tenant_id, environment, import_id, plan_revision)
    REFERENCES public.imports_migration_plan_revisions (tenant_id, environment, import_id, revision)
    ON DELETE RESTRICT,
  CONSTRAINT imports_migration_staged_rows_content_check
    CHECK ((content ->> 'ordinal' = row_number::text
            AND content ->> 'disposition'
                = CASE planned WHEN 'new' THEN 'proposed' ELSE 'needs_correction' END) IS TRUE)
);

CREATE INDEX imports_migration_staged_rows_needs_fixing_idx
  ON public.imports_migration_staged_rows (tenant_id, environment, import_id, plan_revision, row_number)
  WHERE planned = 'needs_fixing';

CREATE TABLE public.imports_migration_row_outcomes (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  import_id uuid NOT NULL,
  row_number integer NOT NULL CHECK (row_number > 0),
  outcome text NOT NULL CHECK (outcome IN ('added', 'not_added')),
  reason_code text CHECK (reason_code ~ '^[a-z][a-z0-9_]{0,79}$'),
  added_record_id uuid,
  recorded_at timestamptz NOT NULL DEFAULT pg_catalog.clock_timestamp(),
  retention_class public.imports_migration_retention_class NOT NULL
    CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, import_id, row_number),
  CONSTRAINT imports_migration_row_outcomes_import_fkey
    FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  CONSTRAINT imports_migration_row_outcomes_result_check
    CHECK (CASE outcome WHEN 'added' THEN added_record_id IS NOT NULL AND reason_code IS NULL
                        ELSE added_record_id IS NULL AND reason_code IS NOT NULL END)
);

CREATE FUNCTION private.guard_imports_migration_import()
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

  IF NEW.plan_revision IS NOT NULL AND NEW.plan_revision IS DISTINCT FROM OLD.plan_revision THEN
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
           coalesce(pg_catalog.max(r.position), 0)
      INTO NEW.row_count, NEW.new_count, NEW.needs_fixing_count, v_last
      FROM public.imports_migration_staged_rows AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.environment = NEW.environment
       AND r.import_id = NEW.id
       AND r.plan_revision = NEW.plan_revision;

    IF NEW.row_count IS DISTINCT FROM v_planned OR NEW.row_count <> v_last THEN
      RAISE EXCEPTION 'imports_migration_plan_is_incomplete' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.plan_revision IS NOT NULL
    AND (NEW.mapping_version, NEW.row_count, NEW.new_count, NEW.needs_fixing_count)
        IS DISTINCT FROM (OLD.mapping_version, OLD.row_count, OLD.new_count, OLD.needs_fixing_count)
  THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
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

ALTER FUNCTION private.guard_imports_migration_import() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_imports_migration_import()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.guard_first_importer_start()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_running text[];
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || NEW.tenant_id::text, 0));

  SELECT pg_catalog.array_agg(i.environment)
    INTO v_running
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = NEW.tenant_id
     AND i.status = 'importing';

  IF v_running IS NOT NULL THEN
    IF private.imports_environment() = ANY (v_running) THEN
      RAISE EXCEPTION 'people_import_running' USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN NEW;
END;
$$;

ALTER FUNCTION private.guard_first_importer_start() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.guard_first_importer_start()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER import_batches_start_inserted
  BEFORE INSERT ON private.import_batches
  FOR EACH ROW
  WHEN (NEW.state IN ('committing', 'reversing')
        OR (NEW.state = 'paused' AND NEW.phase IN ('apply', 'reverse')))
  EXECUTE FUNCTION private.guard_first_importer_start();
ALTER TABLE private.import_batches ENABLE ALWAYS TRIGGER import_batches_start_inserted;
CREATE TRIGGER import_batches_start_updated
  BEFORE UPDATE ON private.import_batches
  FOR EACH ROW
  WHEN ((NEW.state IN ('committing', 'reversing')
         OR (NEW.state = 'paused' AND NEW.phase IN ('apply', 'reverse')))
        AND (OLD.state IN ('committing', 'reversing')
             OR (OLD.state = 'paused' AND OLD.phase IN ('apply', 'reverse'))) IS NOT TRUE)
  EXECUTE FUNCTION private.guard_first_importer_start();
ALTER TABLE private.import_batches ENABLE ALWAYS TRIGGER import_batches_start_updated;

CREATE FUNCTION private.imports_ministry_time_zone(p_tenant_id uuid)
RETURNS text
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone text;
BEGIN
  SELECT t.default_timezone
    INTO v_zone
    FROM public.tenants AS t
   WHERE t.id = p_tenant_id;

  PERFORM pg_catalog.now() AT TIME ZONE v_zone;

  RETURN coalesce(v_zone, 'UTC');
EXCEPTION WHEN invalid_parameter_value THEN
  RETURN 'UTC';
END;
$$;

COMMENT ON FUNCTION private.imports_ministry_time_zone(uuid) IS
  'The time zone an organization set for itself, or UTC when it is not a time zone (AL-2557). For tenant_guard only.';
ALTER FUNCTION private.imports_ministry_time_zone(uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.imports_ministry_time_zone(uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.imports_ministry_time_zone(uuid) TO tenant_guard;

COMMENT ON TABLE public.imports_migration_imports IS
  'One row for each import (AL-2557). tenant_guard grants: SELECT, INSERT, UPDATE on public.imports_migration_imports';
ALTER TABLE public.imports_migration_imports ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_imports FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_imports
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT, UPDATE ON TABLE public.imports_migration_imports TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_imports
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_imports_guard
  BEFORE INSERT OR UPDATE OR DELETE ON public.imports_migration_imports
  FOR EACH ROW EXECUTE FUNCTION private.guard_imports_migration_import();
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_guard;
CREATE TRIGGER imports_migration_imports_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_imports
  FOR EACH STATEMENT EXECUTE FUNCTION private.guard_imports_migration_import();
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_no_truncate;
CREATE TRIGGER imports_migration_imports_status_forward_only
  AFTER UPDATE ON public.imports_migration_imports
  FOR EACH ROW EXECUTE FUNCTION private.imports_migration_forward_only(
    'status',
    '{"states": ["draft", "checking_file", "ready_to_review", "importing", "done", "needs_attention"], "forward": ["draft>checking_file", "checking_file>ready_to_review", "ready_to_review>importing", "importing>done", "importing>needs_attention"], "terminal": ["done", "needs_attention"]}'
  );
ALTER TABLE public.imports_migration_imports
  ENABLE ALWAYS TRIGGER imports_migration_imports_status_forward_only;

COMMENT ON TABLE public.imports_migration_import_steps IS
  'Who did which step of an import (AL-2557). tenant_guard grants: SELECT, INSERT on public.imports_migration_import_steps';
ALTER TABLE public.imports_migration_import_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_import_steps FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_import_steps
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_import_steps TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_import_steps
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_import_steps_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_import_steps
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_import_steps
  ENABLE ALWAYS TRIGGER imports_migration_import_steps_no_mutate;
CREATE TRIGGER imports_migration_import_steps_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_import_steps
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_import_steps
  ENABLE ALWAYS TRIGGER imports_migration_import_steps_no_truncate;

COMMENT ON TABLE public.imports_migration_mapping_versions IS
  'Each version of the header row and columns of an import (AL-2557). tenant_guard grants: SELECT, INSERT on public.imports_migration_mapping_versions';
ALTER TABLE public.imports_migration_mapping_versions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_mapping_versions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_mapping_versions
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_mapping_versions TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_mapping_versions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_mapping_versions_no_mutate
  BEFORE UPDATE ON public.imports_migration_mapping_versions
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_mapping_versions
  ENABLE ALWAYS TRIGGER imports_migration_mapping_versions_no_mutate;
CREATE TRIGGER imports_migration_mapping_versions_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_mapping_versions
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_mapping_versions
  ENABLE ALWAYS TRIGGER imports_migration_mapping_versions_no_truncate;

COMMENT ON TABLE public.imports_migration_plan_revisions IS
  'Each plan of an import, as stored (AL-2557). tenant_guard grants: SELECT, INSERT on public.imports_migration_plan_revisions';
ALTER TABLE public.imports_migration_plan_revisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_plan_revisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_plan_revisions
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_plan_revisions TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_plan_revisions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_plan_revisions_no_mutate
  BEFORE UPDATE ON public.imports_migration_plan_revisions
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_revisions
  ENABLE ALWAYS TRIGGER imports_migration_plan_revisions_no_mutate;
CREATE TRIGGER imports_migration_plan_revisions_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_plan_revisions
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_plan_revisions
  ENABLE ALWAYS TRIGGER imports_migration_plan_revisions_no_truncate;

COMMENT ON TABLE public.imports_migration_staged_rows IS
  'The planned rows of a plan (AL-2557). tenant_guard grants: SELECT, INSERT on public.imports_migration_staged_rows';
ALTER TABLE public.imports_migration_staged_rows ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_staged_rows FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_staged_rows
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_staged_rows TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_staged_rows
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_staged_rows_no_mutate
  BEFORE UPDATE ON public.imports_migration_staged_rows
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_staged_rows
  ENABLE ALWAYS TRIGGER imports_migration_staged_rows_no_mutate;
CREATE TRIGGER imports_migration_staged_rows_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_staged_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_staged_rows
  ENABLE ALWAYS TRIGGER imports_migration_staged_rows_no_truncate;

COMMENT ON TABLE public.imports_migration_row_outcomes IS
  'At most one outcome for each row of an import (AL-2557). No command writes one yet. tenant_guard grants: SELECT on public.imports_migration_row_outcomes';
ALTER TABLE public.imports_migration_row_outcomes ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_row_outcomes FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_row_outcomes
  FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE public.imports_migration_row_outcomes TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_row_outcomes
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_row_outcomes_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_row_outcomes
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_row_outcomes
  ENABLE ALWAYS TRIGGER imports_migration_row_outcomes_no_mutate;
CREATE TRIGGER imports_migration_row_outcomes_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_row_outcomes
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_row_outcomes
  ENABLE ALWAYS TRIGGER imports_migration_row_outcomes_no_truncate;

-- The rows of a plan, its mapping and its text can be deleted, by the Retention
-- sweep that declares the grant. Nothing holds DELETE on them today.

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT field.record_type, key.field_key, surfaces.surface, false, false, false,
       field.category::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_imports', 'internal', ARRAY['tenant_id', 'environment', 'id', 'kind', 'revision', 'created_by', 'created_at', 'updated_at', 'file_id', 'file_type', 'file_bytes', 'mapping_version', 'plan_revision', 'row_count', 'new_count', 'needs_fixing_count', 'written_count', 'not_written_count', 'confirmed_by', 'confirmed_at', 'acting_profile_id', 'acting_needs', 'file_sha256', 'plan_sha256', 'schema_version', 'profile_id', 'profile_version', 'mapped_fields', 'finished_at', 'retention_class']),
    ('imports_migration_imports', 'contact', ARRAY['name', 'file_name']),
    ('imports_migration_imports', 'care', ARRAY['status']),
    ('imports_migration_import_steps', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'revision', 'operation_id', 'step', 'actor_id', 'recorded_at', 'retention_class']),
    ('imports_migration_mapping_versions', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'version', 'header_row', 'separator', 'text_encoding', 'confirmed', 'recorded_at', 'retention_class']),
    ('imports_migration_mapping_versions', 'contact', ARRAY['columns']),
    ('imports_migration_plan_revisions', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'revision', 'operation_id', 'mapping_version', 'schema_version', 'profile_id', 'profile_version', 'row_count', 'content_sha256', 'recorded_at', 'retention_class']),
    ('imports_migration_plan_revisions', 'care', ARRAY['content']),
    ('imports_migration_staged_rows', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'plan_revision', 'row_number', 'position', 'planned', 'retention_class']),
    ('imports_migration_staged_rows', 'care', ARRAY['content']),
    ('imports_migration_row_outcomes', 'internal', ARRAY['tenant_id', 'environment', 'import_id', 'row_number', 'reason_code', 'added_record_id', 'recorded_at', 'retention_class']),
    ('imports_migration_row_outcomes', 'care', ARRAY['outcome'])
  ) AS field (record_type, category, field_keys)
 CROSS JOIN LATERAL pg_catalog.unnest(field.field_keys) AS key (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.start_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_kind text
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

  SELECT s.is_on
    INTO v_on
    FROM public.imports_migration_switch_changes AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.target = p_kind
   ORDER BY s.revision DESC
   LIMIT 1;

  IF v_on IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  INSERT INTO public.imports_migration_imports (
    tenant_id, environment, id, kind, name, created_by, retention_class
  )
  VALUES (
    v_ctx.tenant_id, v_environment, p_operation_id, p_kind,
    CASE p_kind WHEN 'people_import' THEN 'People import' END || ', '
      || pg_catalog.to_char(
           pg_catalog.now() AT TIME ZONE private.imports_ministry_time_zone(v_ctx.tenant_id),
           'FMDD Mon YYYY, HH24:MI'),
    v_ctx.actor_id, 'import_draft'
  )
  ON CONFLICT (tenant_id, environment, id) DO NOTHING
  RETURNING * INTO v_import;

  IF NOT FOUND THEN
    SELECT i.*
      INTO STRICT v_import
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = v_ctx.tenant_id
       AND i.environment = v_environment
       AND i.id = p_operation_id;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'draft_started', v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_data_import(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_data_import(uuid, uuid, text) TO authenticated;

CREATE FUNCTION tenant_guard.record_data_import_file(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_file_id uuid,
  p_file_name text,
  p_file_type text,
  p_file_bytes bigint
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
    IF v_step.import_id <> v_import.id OR v_step.step <> 'file_recorded' THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET status = CASE i.status WHEN 'draft' THEN 'checking_file' ELSE i.status END,
         file_id = p_file_id,
         file_name = p_file_name,
         file_type = p_file_type,
         file_bytes = p_file_bytes,
         mapping_version = NULL,
         plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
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
    'file_recorded', v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint) TO authenticated;

CREATE FUNCTION tenant_guard.record_data_import_columns(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_header_row integer,
  p_separator text,
  p_text_encoding text,
  p_columns jsonb,
  p_confirmed boolean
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
  v_version integer;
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
    IF v_step.import_id <> v_import.id OR v_step.step <> (CASE WHEN p_confirmed THEN 'columns_confirmed' ELSE 'header_confirmed' END) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_import.confirmed_at IS NOT NULL
     OR v_import.file_id IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  SELECT coalesce(pg_catalog.max(m.version), 0) + 1
    INTO v_version
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id
     AND m.environment = v_import.environment
     AND m.import_id = v_import.id;

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_version, p_header_row, p_separator,
    p_text_encoding, p_columns, p_confirmed, 'run_staging'
  );

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version,
         plan_revision = NULL,
         row_count = NULL,
         new_count = NULL,
         needs_fixing_count = NULL,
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
    CASE WHEN p_confirmed THEN 'columns_confirmed' ELSE 'header_confirmed' END, v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean) TO authenticated;

CREATE FUNCTION tenant_guard.open_data_import_plan(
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

  SELECT coalesce(pg_catalog.max(p.revision), 0) + 1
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

  RETURN pg_catalog.jsonb_build_object('outcome', 'opened', 'plan_revision', v_revision);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.open_data_import_plan(uuid, uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.open_data_import_plan(uuid, uuid, uuid, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.stage_data_import_rows(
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

REVOKE ALL ON FUNCTION tenant_guard.stage_data_import_rows(uuid, uuid, integer, integer, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stage_data_import_rows(uuid, uuid, integer, integer, jsonb) TO authenticated;

CREATE FUNCTION tenant_guard.finish_data_import_plan(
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

REVOKE ALL ON FUNCTION tenant_guard.finish_data_import_plan(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.finish_data_import_plan(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.confirm_data_import(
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

  IF v_import.confirmed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import));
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

  IF v_import.row_count = 0 THEN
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

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_data_import(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.read_data_import(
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

REVOKE ALL ON FUNCTION tenant_guard.read_data_import(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_data_import(uuid, uuid) TO authenticated;

CREATE FUNCTION tenant_guard.read_data_import_plan(
  p_tenant_id uuid,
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
  v_content text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  SELECT p.content
    INTO v_content
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.environment = private.imports_environment()
     AND p.import_id = p_import_id
     AND p.revision = p_plan_revision;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'found', 'content', v_content);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_data_import_plan(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_data_import_plan(uuid, uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.read_data_import_problems(
  p_tenant_id uuid,
  p_import_id uuid,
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
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', page.row_number,
                 'problems', (
                   SELECT coalesce(pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'code', e.problem -> 'code',
                              'column', e.problem -> 'column',
                              'field', e.problem -> 'field')
                            ORDER BY e.place), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(page.content -> 'problems')
                            WITH ORDINALITY AS e (problem, place)))
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          SELECT r.row_number, r.content
            FROM public.imports_migration_staged_rows AS r
           WHERE r.tenant_id = v_import.tenant_id
             AND r.environment = v_import.environment
             AND r.import_id = v_import.id
             AND r.plan_revision = v_import.plan_revision
             AND r.planned = 'needs_fixing'
             AND r.row_number > p_after_row
           ORDER BY r.row_number
           LIMIT least(greatest(p_limit, 1), 200)
        ) AS page));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_data_import_problems(uuid, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_data_import_problems(uuid, uuid, integer, integer) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.start_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_kind text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_data_import(p_tenant_id, p_operation_id, p_kind);
$$;

ALTER FUNCTION public.start_data_import(uuid, uuid, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_data_import(uuid, uuid, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_data_import(uuid, uuid, text) TO authenticated;

CREATE FUNCTION public.record_data_import_file(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_file_id uuid,
  p_file_name text,
  p_file_type text,
  p_file_bytes bigint
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.record_data_import_file(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_file_id, p_file_name, p_file_type, p_file_bytes);
$$;

ALTER FUNCTION public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_data_import_file(uuid, uuid, uuid, integer, uuid, text, text, bigint) TO authenticated;

CREATE FUNCTION public.record_data_import_columns(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_header_row integer,
  p_separator text,
  p_text_encoding text,
  p_columns jsonb,
  p_confirmed boolean
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.record_data_import_columns(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_header_row, p_separator, p_text_encoding, p_columns, p_confirmed);
$$;

ALTER FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_data_import_columns(uuid, uuid, uuid, integer, integer, text, text, jsonb, boolean) TO authenticated;

CREATE FUNCTION public.open_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_content text
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.open_data_import_plan(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_content);
$$;

ALTER FUNCTION public.open_data_import_plan(uuid, uuid, uuid, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.open_data_import_plan(uuid, uuid, uuid, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_data_import_plan(uuid, uuid, uuid, integer, text) TO authenticated;

CREATE FUNCTION public.stage_data_import_rows(
  p_tenant_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_first_position integer,
  p_rows jsonb
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.stage_data_import_rows(p_tenant_id, p_import_id, p_plan_revision, p_first_position, p_rows);
$$;

ALTER FUNCTION public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stage_data_import_rows(uuid, uuid, integer, integer, jsonb) TO authenticated;

CREATE FUNCTION public.finish_data_import_plan(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.finish_data_import_plan(p_tenant_id, p_operation_id, p_import_id, p_plan_revision);
$$;

ALTER FUNCTION public.finish_data_import_plan(uuid, uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_data_import_plan(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_data_import_plan(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION public.confirm_data_import(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_plan_revision integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_data_import(p_tenant_id, p_operation_id, p_import_id, p_plan_revision);
$$;

ALTER FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_data_import(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION public.read_data_import(
  p_tenant_id uuid,
  p_import_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_data_import(p_tenant_id, p_import_id);
$$;

ALTER FUNCTION public.read_data_import(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_data_import(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_data_import(uuid, uuid) TO authenticated;

CREATE FUNCTION public.read_data_import_plan(
  p_tenant_id uuid,
  p_import_id uuid,
  p_plan_revision integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_data_import_plan(p_tenant_id, p_import_id, p_plan_revision);
$$;

ALTER FUNCTION public.read_data_import_plan(uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_data_import_plan(uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_data_import_plan(uuid, uuid, integer) TO authenticated;

CREATE FUNCTION public.read_data_import_problems(
  p_tenant_id uuid,
  p_import_id uuid,
  p_after_row integer,
  p_limit integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_data_import_problems(p_tenant_id, p_import_id, p_after_row, p_limit);
$$;

ALTER FUNCTION public.read_data_import_problems(uuid, uuid, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_data_import_problems(uuid, uuid, integer, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_data_import_problems(uuid, uuid, integer, integer) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
