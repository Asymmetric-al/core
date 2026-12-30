-- EXPAND-EXCEPTION: Each check that is dropped returns in the same statement and admits every row it admitted before. Three commands are dropped and created again with arguments that have a default, so a call of the running release still finds them. People import has no live owner and is switched on for no organization. The REVOKE statements clear the default grants of the functions this file creates and take back this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-2564
-- LOCK-REVIEWED: issue=AL-2564 the imports, their mapping versions and their uploads are empty: People import is switched on for no organization. The checks and the added columns scan no row.
-- AL-2564 (P30-E03). An import also takes an Excel file (.xlsx), and a person chooses its sheet.
--
-- 1. public.imports_migration_uploads: the sheets the background read found, each with its
--    place, its name and whether the file hides it; the sheet that is read; and how many cells
--    of it hold a formula. Such a file has no separator and no text encoding, and a text file
--    has no sheet: a check keeps the two apart.
-- 2. public.imports_migration_mapping_versions: the place and the name of the sheet the columns
--    belong to, in place of the separator. No caller names it. record_data_import_columns takes
--    it from the upload under the lock of the import, and open_import_plan accepts only a plan
--    that was made from the same sheet.
-- 3. request_data_import_file_read also takes a sheet. Another sheet is another read, like
--    another separator: the import forgets its columns and its plan. A sheet that the read did
--    not find in this file is refused.
-- 4. finish_import_file_read and stop_import_file_read store the sheets. A read that stops
--    because a person must choose stores nothing else.
-- 5. read_data_import_first_rows: the first ten rows of the sheet, as the read stored them
--    beside its findings in header_reads. A request never opens an Excel file. They have a
--    command of their own because the page asks for the file again and again.
--
-- A sheet name and a cell are private text. They are deleted with the samples of the text: when
-- the import takes another file, when it is confirmed and when it is deleted. The mapping keeps
-- the name of its sheet as long as the import keeps its rows (run_staging).
--
-- The sheet list and the first rows are upload data. The selected sheet in the mapping
-- and the plan is run_staging. The same sweep sources, clocks and Legal holds apply.
-- Deletion rule version 5 requires a new report and review before deletion.
--
-- Reviewed digest: 75f7735adc11db8c47db06c3fbe41c94af4197c2322aee48118632d8120beffa
--
-- Lock order: unchanged. record_data_import_columns reads the upload after it has locked the
-- import, as every other command does.
--
-- Locks of this file: ALTER TABLE takes ACCESS EXCLUSIVE on three tables, which hold no row,
-- until COMMIT. Each lock waits at most five seconds.
--
-- Recovery. A second run stops at ADD COLUMN sheet (42701) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.read_data_import_first_rows(uuid,uuid,uuid,integer)') IS NOT NULL;
-- Down: rollback_20270357366678_al2564_xlsx_files.sql, only while no Excel file was sent.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  DROP CONSTRAINT imports_migration_imports_file_type_check,
  ADD CONSTRAINT imports_migration_imports_file_type_check CHECK (file_type IN ('csv', 'tsv', 'txt', 'xlsx'));

ALTER TABLE public.imports_migration_mapping_versions
  ALTER COLUMN separator DROP NOT NULL,
  ADD COLUMN sheet integer CHECK (sheet > 0),
  ADD COLUMN sheet_name text CHECK (pg_catalog.char_length(sheet_name) BETWEEN 1 AND 255),
  ADD CONSTRAINT imports_migration_mapping_versions_format_check
    CHECK ((separator IS NULL) = (sheet IS NOT NULL)
           AND (sheet IS NULL) = (sheet_name IS NULL)
           AND (sheet IS NULL OR text_encoding IS NULL));

ALTER TABLE public.imports_migration_uploads
  ADD COLUMN sheets jsonb CHECK (pg_catalog.jsonb_typeof(sheets) = 'array'),
  ADD COLUMN sheet integer CHECK (sheet > 0),
  ADD COLUMN formula_cells integer CHECK (formula_cells >= 0),
  DROP CONSTRAINT imports_migration_uploads_file_type_check,
  ADD CONSTRAINT imports_migration_uploads_file_type_check CHECK (file_type IN ('csv', 'tsv', 'txt', 'xlsx')),
  ADD CONSTRAINT imports_migration_uploads_format_check
    CHECK (CASE WHEN file_type = 'xlsx' THEN pg_catalog.num_nonnulls(separator, text_encoding, samples) = 0
                ELSE pg_catalog.num_nonnulls(sheets, sheet, formula_cells) = 0 END),
  DROP CONSTRAINT imports_migration_uploads_read_check,
  ADD CONSTRAINT imports_migration_uploads_read_check
    CHECK (pg_catalog.num_nonnulls(row_count, column_ends) IN (0, 2)
           AND (row_count IS NULL
                OR (state = 'clean' AND read_stopped IS NULL
                    AND CASE WHEN file_type = 'xlsx' THEN pg_catalog.num_nonnulls(sheet, formula_cells) = 2
                             ELSE pg_catalog.num_nonnulls(separator, text_encoding) = 2 END))
           AND (formula_cells IS NULL OR row_count IS NOT NULL)
           AND (samples IS NULL OR (row_count IS NOT NULL AND NOT encoding_confirmed))
           AND (header_reads IS NULL OR row_count IS NOT NULL)
           AND (read_stopped IS NULL OR state IN ('waiting', 'clean'))),
  DROP CONSTRAINT imports_migration_uploads_without_import_check,
  ADD CONSTRAINT imports_migration_uploads_without_import_check
    CHECK (import_id IS NOT NULL
           OR (state <> 'receiving' AND pg_catalog.num_nonnulls(file_name, samples, header_reads, sheets) = 0));

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT field.record_type, field.field_key, surfaces.surface, false, false, false,
       field.category::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_uploads', 'sheets', 'contact'),
    ('imports_migration_uploads', 'sheet', 'internal'),
    ('imports_migration_uploads', 'formula_cells', 'internal'),
    ('imports_migration_mapping_versions', 'sheet', 'internal'),
    ('imports_migration_mapping_versions', 'sheet_name', 'contact')
  ) AS field (record_type, field_key, category)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
RETURNS integer
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT 5;
$$;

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
    WHEN NEW.reviewed_plan_revision IS NULL THEN NULL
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

CREATE OR REPLACE FUNCTION private.guard_imports_migration_upload()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.origin_import_id IS DISTINCT FROM NEW.import_id OR NEW.import_id IS NULL
       OR NEW.state <> 'receiving' OR NEW.received_bytes <> 0 THEN
      RAISE EXCEPTION 'imports_migration_upload_starts_empty' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- The import was deleted. An upload that was still being sent has nowhere to go.
  IF NEW.import_id IS NULL THEN
    NEW.samples := NULL;
    NEW.header_reads := NULL;
    NEW.sheets := NULL;

    IF NEW.state = 'receiving' THEN
      NEW.state := 'cancelled';
      NEW.file_name := NULL;
    END IF;
  END IF;

  IF NEW.header_reads IS NULL THEN
    NEW.header_counts := NULL;
  END IF;

  IF (NEW.tenant_id, NEW.environment, NEW.id, NEW.origin_import_id, NEW.operation_id, NEW.import_revision,
      NEW.started_by, NEW.started_at, NEW.file_type, NEW.file_bytes, NEW.profile_id, NEW.profile_version)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.id, OLD.origin_import_id, OLD.operation_id, OLD.import_revision,
      OLD.started_by, OLD.started_at, OLD.file_type, OLD.file_bytes, OLD.profile_id, OLD.profile_version)
     OR (NEW.import_id IS NOT NULL AND NEW.import_id IS DISTINCT FROM OLD.import_id)
     OR NEW.received_bytes < OLD.received_bytes
     OR NEW.read_revision < OLD.read_revision
     OR (NEW.read_revision = OLD.read_revision
         AND (NEW.read_for, NEW.read_actor_id, NEW.read_assignment_id)
             IS DISTINCT FROM (OLD.read_for, OLD.read_actor_id, OLD.read_assignment_id))
     OR (OLD.encoding_confirmed AND NOT NEW.encoding_confirmed)
     OR (OLD.state <> 'receiving'
         AND (NEW.received_bytes, NEW.file_sha256, NEW.generation, NEW.finished_at)
             IS DISTINCT FROM (OLD.received_bytes, OLD.file_sha256, OLD.generation, OLD.finished_at)) THEN
    RAISE EXCEPTION 'imports_migration_upload_is_fixed' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION private.forget_imports_migration_file_content()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  UPDATE public.imports_migration_uploads AS u
     SET samples = NULL,
         header_reads = NULL,
         sheets = NULL,
         state = CASE u.state WHEN 'receiving' THEN 'cancelled' ELSE u.state END,
         file_name = CASE u.state WHEN 'receiving' THEN NULL ELSE u.file_name END
   WHERE u.tenant_id = NEW.tenant_id
     AND u.environment = NEW.environment
     AND u.import_id = NEW.id
     AND (NEW.confirmed_at IS NOT NULL OR u.id IS DISTINCT FROM NEW.file_id)
     AND (u.state = 'receiving' OR pg_catalog.num_nonnulls(u.samples, u.header_reads, u.sheets) > 0);

  RETURN NULL;
END;
$$;

DROP FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text);
DROP FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb);
DROP FUNCTION public.stop_import_file_read(uuid, text, bigint);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text);
DROP FUNCTION tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb);
DROP FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text, bigint);

CREATE OR REPLACE FUNCTION tenant_guard.record_data_import_columns(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_header_row integer,
  p_separator text,
  p_text_encoding text,
  p_columns jsonb,
  p_confirmed boolean,
  p_source_namespace_id uuid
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
  v_source_namespace_id uuid;
  v_earlier jsonb;
  v_columns jsonb;
  v_person_id uuid;
  v_now timestamptz;
  v_sheet integer;
  v_sheet_name text;
  v_reviewed_sheet_name text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();
  v_columns := p_columns;
  v_source_namespace_id := CASE WHEN p_confirmed THEN p_source_namespace_id END;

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

  IF p_source_namespace_id IS NOT NULL AND NOT EXISTS (
    SELECT FROM public.imports_migration_source_namespaces AS n
     WHERE n.tenant_id = v_import.tenant_id
       AND n.environment = v_import.environment
       AND n.id = p_source_namespace_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'source_not_found');
  END IF;

  SELECT coalesce(pg_catalog.max(m.version), 0) + 1
    INTO v_version
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id
     AND m.environment = v_import.environment
     AND m.import_id = v_import.id;

  IF pg_catalog.jsonb_typeof(p_columns) = 'array' AND EXISTS (
    SELECT
      FROM pg_catalog.jsonb_array_elements(p_columns) AS c (item)
     WHERE c.item #> '{rules,override}' IS NOT NULL
  ) THEN
    IF EXISTS (
      SELECT
        FROM pg_catalog.jsonb_array_elements(p_columns) AS c (item)
       WHERE c.item #> '{rules,override}' IS NOT NULL
         AND (pg_catalog.jsonb_typeof(c.item #> '{rules,override,reason}') = 'string'
              AND pg_catalog.char_length(pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n'))
                  BETWEEN 1 AND 500) IS NOT TRUE
    ) THEN
      RAISE EXCEPTION 'override_reason_is_not_usable' USING ERRCODE = '22023';
    END IF;

    v_person_id := private.caller_profile_id();

    IF v_person_id IS NULL THEN
      RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
    END IF;

    v_now := pg_catalog.clock_timestamp();

    SELECT m.columns
      INTO v_earlier
      FROM public.imports_migration_mapping_versions AS m
     WHERE m.tenant_id = v_import.tenant_id
       AND m.environment = v_import.environment
       AND m.import_id = v_import.id
       AND m.version = v_import.mapping_version;

    SELECT pg_catalog.jsonb_agg(
             CASE
               WHEN c.item #> '{rules,override}' IS NULL THEN c.item
               ELSE pg_catalog.jsonb_set(
                      c.item, '{rules,override}',
                      coalesce(
                        (SELECT e.item #> '{rules,override}'
                           FROM pg_catalog.jsonb_array_elements(v_earlier) AS e (item)
                          WHERE e.item -> 'column' = c.item -> 'column'
                            AND e.item -> 'header' = c.item -> 'header'
                            AND e.item #>> '{rules,override,reason}'
                                = pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n')
                          LIMIT 1),
                        pg_catalog.jsonb_build_object(
                          'reason', pg_catalog.btrim(c.item #>> '{rules,override,reason}', E' \t\r\n'),
                          'by', v_person_id,
                          'at', v_now)))
             END
             ORDER BY c.place)
      INTO v_columns
      FROM pg_catalog.jsonb_array_elements(p_columns) WITH ORDINALITY AS c (item, place);
  END IF;

  -- The caller never names the sheet of an Excel file: it is the one the read has stored.
  IF v_import.file_type = 'xlsx' THEN
    SELECT u.sheet, s.sheet ->> 'name'
      INTO v_sheet, v_sheet_name
      FROM public.imports_migration_uploads AS u
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(u.sheets) AS s (sheet)
     WHERE u.tenant_id = v_import.tenant_id
       AND u.environment = v_import.environment
       AND u.import_id = v_import.id
       AND u.id = v_import.file_id
       AND u.row_count IS NOT NULL
       AND s.sheet ->> 'ordinal' = u.sheet::text;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
  END IF;

  IF v_sheet_name IS NOT NULL AND v_import.reviewed_plan_revision IS NOT NULL THEN
    SELECT m.sheet_name
      INTO v_reviewed_sheet_name
      FROM public.imports_migration_plan_revisions AS p
      JOIN public.imports_migration_mapping_versions AS m
        ON m.tenant_id = p.tenant_id
       AND m.environment = p.environment
       AND m.import_id = p.import_id
       AND m.version = p.mapping_version
     WHERE p.tenant_id = v_import.tenant_id
       AND p.environment = v_import.environment
       AND p.import_id = v_import.id
       AND p.revision = v_import.reviewed_plan_revision;
  END IF;

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, sheet, sheet_name, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_version, p_header_row, p_separator,
    p_text_encoding, v_columns, p_confirmed, v_sheet, v_sheet_name, 'run_staging'
  );

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version,
         source_namespace_id = v_source_namespace_id,
         reviewed_plan_revision = CASE
           WHEN i.source_namespace_id IS NOT DISTINCT FROM v_source_namespace_id
                AND (v_sheet_name IS NULL
                     OR v_reviewed_sheet_name IS NULL
                     OR v_sheet_name = v_reviewed_sheet_name)
           THEN i.reviewed_plan_revision
         END,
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
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed,
               'sheet', m.sheet, 'sheet_name', m.sheet_name)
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

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import_header(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_read_revision integer,
  p_header_row integer
)
RETURNS jsonb
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  SELECT u.*
    INTO v_upload
    FROM public.imports_migration_uploads AS u
    JOIN public.imports_migration_imports AS i
      ON i.tenant_id = u.tenant_id
     AND i.environment = u.environment
     AND i.id = u.import_id
     AND i.file_id = u.id
   WHERE u.tenant_id = v_ctx.tenant_id
     AND u.environment = private.imports_environment()
     AND u.import_id = p_import_id
     AND u.id = p_upload_id
     AND u.read_revision = p_read_revision
     AND u.row_count IS NOT NULL;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_upload.tenant_id,
    'judged', v_upload.header_reads IS NOT NULL,
    'previous', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'column', last_choice.item -> 'column', 'header', last_choice.item -> 'header',
                 'field', last_choice.item -> 'field')
               || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                    'restrictionField', last_choice.item -> 'restrictionField'))), '[]'::jsonb)
        FROM (
          SELECT DISTINCT ON (c.item -> 'column', c.item ->> 'header') c.item
            FROM public.imports_migration_mapping_versions AS m
           CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(m.columns) AS c (item)
           WHERE m.tenant_id = v_upload.tenant_id
             AND m.environment = v_upload.environment
             AND m.import_id = v_upload.import_id
             AND m.recorded_at > v_upload.finished_at
             AND m.sheet IS NOT DISTINCT FROM v_upload.sheet
           ORDER BY c.item -> 'column', c.item ->> 'header', m.version DESC
        ) AS last_choice),
    'header', (
      SELECT h.answer
        FROM pg_catalog.jsonb_array_elements(v_upload.header_reads) AS h (answer)
       WHERE h.answer ->> 'row' = p_header_row::text
       LIMIT 1));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.open_import_plan(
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
      AND (v_content ->> 'decisionsFrom')::integer IS NOT DISTINCT FROM v_import.reviewed_plan_revision
      AND EXISTS (
        SELECT FROM public.imports_migration_mapping_versions AS m
         WHERE m.tenant_id = v_import.tenant_id
           AND m.environment = v_import.environment
           AND m.import_id = v_import.id
           AND m.version = v_import.mapping_version
           AND (m.sheet::text, m.sheet_name)
               IS NOT DISTINCT FROM (v_content #>> '{sheet,ordinal}', v_content #>> '{sheet,name}')))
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

CREATE OR REPLACE FUNCTION tenant_guard.read_import_plan_chunk(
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
                 'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed,
                 'sheet', m.sheet, 'sheet_name', m.sheet_name)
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
$$;

CREATE FUNCTION tenant_guard.read_data_import_first_rows(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_read_revision integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');

  SELECT u.*
    INTO v_upload
    FROM public.imports_migration_uploads AS u
    JOIN public.imports_migration_imports AS i
      ON i.tenant_id = u.tenant_id
     AND i.environment = u.environment
     AND i.id = u.import_id
     AND i.file_id = u.id
   WHERE u.tenant_id = v_ctx.tenant_id
     AND u.environment = private.imports_environment()
     AND u.import_id = p_import_id
     AND u.id = p_upload_id
     AND u.read_revision = p_read_revision
     AND u.row_count IS NOT NULL;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_upload.tenant_id,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', h.answer -> 'row', 'cells', coalesce(h.answer -> 'cells', '[]'::jsonb))
               ORDER BY h.place), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements(v_upload.header_reads) WITH ORDINALITY AS h (answer, place)));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_data_import_first_rows(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_data_import_first_rows(uuid, uuid, uuid, integer) TO authenticated;

CREATE FUNCTION tenant_guard.request_data_import_file_read(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_upload_id uuid,
  p_read_revision integer,
  p_separator text,
  p_sheet integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
  v_person_id uuid;
  v_request_id uuid;
  v_saved jsonb;
  v_sheet_name text;
  v_reviewed_sheet_name text;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_held := tenant_guard.hold_import_upload(v_ctx.tenant_id, p_import_id, p_upload_id, NULL);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_upload := v_held.upload;

  IF v_import.file_id IS DISTINCT FROM v_upload.id
     OR v_import.confirmed_at IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF v_upload.read_operation_id = p_operation_id THEN
    -- A request that names no separator or no sheet keeps the one of the file, so its repeat does too.
    IF coalesce(p_sheet, v_upload.sheet) IS DISTINCT FROM v_upload.sheet
       OR coalesce(p_separator, v_upload.separator) IS DISTINCT FROM v_upload.separator THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;

    v_request_id := tenant_guard.pending_import_file_read(
      v_upload.tenant_id, v_upload.id, v_upload.read_revision);

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id),
      'request_id', v_request_id);
  END IF;

  IF v_import.revision IS DISTINCT FROM p_expected_revision
     OR v_upload.read_revision IS DISTINCT FROM p_read_revision
     OR v_upload.state NOT IN ('waiting', 'clean')
     OR (p_separator IS NOT NULL AND (p_sheet IS NOT NULL OR v_upload.file_type = 'xlsx'))
     OR (p_sheet IS NOT NULL AND NOT EXISTS (
           SELECT
             FROM pg_catalog.jsonb_array_elements(v_upload.sheets) AS s (sheet)
            WHERE s.sheet ->> 'ordinal' = p_sheet::text)) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_person_id := private.caller_profile_id();

  IF v_person_id IS NULL THEN
    RAISE EXCEPTION 'tenant_guard: the caller has no profile' USING ERRCODE = '42501';
  END IF;

  v_saved := pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));

  -- Another separator or another sheet gives other columns and other rows, so the import forgets both as it does for a new file.
  -- The same one gives the same rows of the same bytes, so both stay.
  IF (p_separator IS NOT NULL AND p_separator IS DISTINCT FROM v_upload.separator)
     OR (p_sheet IS NOT NULL AND p_sheet IS DISTINCT FROM v_upload.sheet) THEN
    v_saved := tenant_guard.record_data_import_file(
      v_import.tenant_id, p_operation_id, v_import.id, v_import.revision, v_upload.id,
      v_import.file_name, v_import.file_type, v_import.file_bytes);

    IF v_saved ->> 'outcome' <> 'recorded' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    IF p_sheet IS NOT NULL AND v_import.reviewed_plan_revision IS NOT NULL THEN
      SELECT s.sheet ->> 'name'
        INTO v_sheet_name
        FROM pg_catalog.jsonb_array_elements(v_upload.sheets) AS s (sheet)
       WHERE s.sheet ->> 'ordinal' = p_sheet::text
       LIMIT 1;

      SELECT m.sheet_name
        INTO v_reviewed_sheet_name
        FROM public.imports_migration_plan_revisions AS p
        JOIN public.imports_migration_mapping_versions AS m
          ON m.tenant_id = p.tenant_id
         AND m.environment = p.environment
         AND m.import_id = p.import_id
         AND m.version = p.mapping_version
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.reviewed_plan_revision;

      IF v_sheet_name IS NOT NULL AND v_reviewed_sheet_name IS NOT NULL
         AND v_sheet_name <> v_reviewed_sheet_name THEN
        UPDATE public.imports_migration_imports AS i
           SET reviewed_plan_revision = NULL
         WHERE i.tenant_id = v_import.tenant_id
           AND i.environment = v_import.environment
           AND i.id = v_import.id
        RETURNING i.* INTO v_import;

        v_saved := pg_catalog.jsonb_build_object('outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import));
      END IF;
    END IF;
  END IF;

  UPDATE public.imports_migration_uploads AS u
     SET read_revision = u.read_revision + 1,
         read_operation_id = p_operation_id,
         read_for = v_person_id,
         read_actor_id = v_ctx.actor_id,
         read_assignment_id = v_ctx.assignment_id,
         separator = coalesce(p_separator, u.separator),
         sheet = coalesce(p_sheet, u.sheet),
         formula_cells = NULL,
         read_stopped = NULL,
         text_encoding = CASE WHEN u.encoding_confirmed THEN u.text_encoding END,
         row_count = NULL,
         column_ends = NULL,
         samples = NULL,
         header_reads = NULL
   WHERE u.tenant_id = v_upload.tenant_id
     AND u.environment = v_upload.environment
     AND u.id = v_upload.id
  RETURNING u.* INTO v_upload;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  )
  VALUES (
    v_upload.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_file', v_upload.id::text,
    'workflow-chunk/import_file/' || v_upload.id::text || '/' || v_upload.read_revision::text || '/1',
    pg_catalog.jsonb_build_object('planRevision', v_upload.read_revision, 'chunk', 1, 'actorId', v_person_id)
  )
  RETURNING id INTO v_request_id;

  RETURN v_saved || pg_catalog.jsonb_build_object(
    'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id), 'request_id', v_request_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text, integer) TO authenticated;

CREATE FUNCTION tenant_guard.finish_import_file_read(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_separator text,
  p_text_encoding text,
  p_row_count integer,
  p_column_ends jsonb,
  p_samples jsonb,
  p_header_reads jsonb,
  p_sheet integer DEFAULT NULL,
  p_sheets jsonb DEFAULT NULL,
  p_formula_cells integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_file(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_upload := v_held.upload;

  UPDATE public.imports_migration_uploads AS u
     SET separator = p_separator,
         text_encoding = p_text_encoding,
         encoding_confirmed = u.encoding_confirmed OR p_text_encoding <> 'windows-1252' OR p_samples IS NULL,
         row_count = p_row_count,
         column_ends = p_column_ends,
         samples = CASE WHEN u.encoding_confirmed OR p_text_encoding <> 'windows-1252' THEN NULL ELSE p_samples END,
         header_counts = (
           SELECT pg_catalog.jsonb_object_agg(h.answer ->> 'row', h.answer -> 'rowCount')
             FROM pg_catalog.jsonb_array_elements(p_header_reads) AS h (answer)
            WHERE h.answer ? 'rowCount' AND h.answer ? 'row'
         ),
         header_reads = p_header_reads,
         sheet = p_sheet,
         sheets = p_sheets,
         formula_cells = p_formula_cells,
         read_stopped = NULL
   WHERE u.tenant_id = v_upload.tenant_id
     AND u.environment = v_upload.environment
     AND u.id = v_upload.id;

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', v_upload.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb, integer, jsonb, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.finish_import_file_read(uuid, uuid, bigint, text, text, integer, jsonb, jsonb, jsonb, integer, jsonb, integer) TO service_role;

CREATE FUNCTION tenant_guard.stop_import_file_read(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_code text,
  p_fencing_token bigint DEFAULT NULL,
  p_sheets jsonb DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_file(p_tenant_id, p_dispatch_request_id, p_fencing_token,
      CASE WHEN p_fencing_token IS NOT NULL THEN true END);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_upload := v_held.upload;

  IF v_upload.row_count IS NULL THEN
    UPDATE public.imports_migration_uploads AS u
       SET read_stopped = p_code,
           sheets = coalesce(p_sheets, u.sheets)
     WHERE u.tenant_id = v_upload.tenant_id
       AND u.environment = v_upload.environment
       AND u.id = v_upload.id
       AND u.state IN ('waiting', 'clean');
  END IF;

  RETURN pg_catalog.jsonb_build_object('outcome', 'stopped', 'tenant_id', v_upload.tenant_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text, bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_import_file_read(uuid, uuid, text, bigint, jsonb) TO service_role;

CREATE OR REPLACE FUNCTION tenant_guard.confirm_data_import_file_encoding(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  v_held := tenant_guard.hold_import_upload(v_ctx.tenant_id, p_import_id, p_upload_id, NULL);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_upload := v_held.upload;

  -- No expected revision: the answer is about the letters of exactly this file, whose bytes never change. The file
  -- is compared with the import's file under the import's lock, and another separator changes no letter.
  IF v_import.file_id IS DISTINCT FROM v_upload.id OR v_import.confirmed_at IS NOT NULL
     OR v_upload.row_count IS NULL OR v_upload.file_type = 'xlsx' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  UPDATE public.imports_migration_uploads AS u
     SET encoding_confirmed = true,
         samples = NULL
   WHERE u.tenant_id = v_upload.tenant_id
     AND u.environment = v_upload.environment
     AND u.id = v_upload.id
  RETURNING u.* INTO v_upload;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'upload', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id));
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.describe_import_upload(
  p_tenant_id uuid,
  p_upload_id uuid
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.to_jsonb(described)
    FROM (
    SELECT u.tenant_id, u.environment, u.id, u.import_id, u.operation_id,
           u.import_revision, u.started_by, u.started_at, u.state, u.file_name,
           u.file_type, u.file_bytes, u.received_bytes, u.profile_id, u.profile_version,
           u.file_sha256, u.generation, u.finished_at, u.read_revision, u.read_operation_id,
           u.read_for, u.read_actor_id, u.read_assignment_id, u.read_stopped, u.separator,
           u.text_encoding, u.encoding_confirmed, u.row_count, u.column_ends, u.samples,
           u.sheets, u.sheet, u.formula_cells,
           u.retention_class
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.environment = private.imports_environment()
       AND u.id = p_upload_id
  ) AS described;
$$;

CREATE FUNCTION public.read_data_import_first_rows(
  p_tenant_id uuid,
  p_import_id uuid,
  p_upload_id uuid,
  p_read_revision integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_data_import_first_rows(p_tenant_id, p_import_id, p_upload_id, p_read_revision);
$$;

ALTER FUNCTION public.read_data_import_first_rows(uuid, uuid, uuid, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_data_import_first_rows(uuid, uuid, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.request_data_import_file_read(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_upload_id uuid,
  p_read_revision integer,
  p_separator text,
  p_sheet integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.request_data_import_file_read(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_upload_id, p_read_revision, p_separator, p_sheet);
$$;

ALTER FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.request_data_import_file_read(uuid, uuid, uuid, integer, uuid, integer, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION public.finish_import_file_read(
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_separator text,
  p_text_encoding text,
  p_row_count integer,
  p_column_ends jsonb,
  p_samples jsonb,
  p_header_reads jsonb,
  p_sheet integer DEFAULT NULL,
  p_sheets jsonb DEFAULT NULL,
  p_formula_cells integer DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
SET statement_timeout = '60s'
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

  RETURN tenant_guard.finish_import_file_read(v_tenant, p_dispatch_request_id, p_fencing_token, p_separator, p_text_encoding, p_row_count, p_column_ends, p_samples, p_header_reads, p_sheet, p_sheets, p_formula_cells);
END;
$$;

ALTER FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb, integer, jsonb, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb, integer, jsonb, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.finish_import_file_read(uuid, bigint, text, text, integer, jsonb, jsonb, jsonb, integer, jsonb, integer) TO service_role;

CREATE FUNCTION public.stop_import_file_read(
  p_dispatch_request_id uuid,
  p_code text,
  p_fencing_token bigint DEFAULT NULL,
  p_sheets jsonb DEFAULT NULL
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

  RETURN tenant_guard.stop_import_file_read(v_tenant, p_dispatch_request_id, p_code, p_fencing_token, p_sheets);
END;
$$;

ALTER FUNCTION public.stop_import_file_read(uuid, text, bigint, jsonb) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.stop_import_file_read(uuid, text, bigint, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.stop_import_file_read(uuid, text, bigint, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
