-- AL-2566. Keep file names, samples, mapped headers and stored plan content
-- out of follow-only reads. Resolve the starter without relying on active membership.
-- Lock order is unchanged. These readers take no new row locks.
--
-- Recovery. A second run replaces the same four definitions unchanged. No data is rewritten.
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef('tenant_guard.read_data_import(uuid,uuid)'::regprocedure), 'started_by_name') > 0 AS committed;
-- Check ends
-- Follow docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Down: rollback_20270357461100_al2566_follow_only.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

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
  IF (v_rights @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    v_import.file_name := NULL;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'started_by_name', tenant_guard.import_person_name(v_import.tenant_id, v_import.created_by),
    'import', CASE WHEN 'imports.prepare' = ANY(v_rights)
      THEN pg_catalog.to_jsonb(v_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up'
      ELSE pg_catalog.jsonb_build_object(
        'tenant_id', v_import.tenant_id,
        'id', v_import.id,
        'kind', v_import.kind,
        'name', v_import.name,
        'status', v_import.status,
        'revision', v_import.revision,
        'updated_at', v_import.updated_at,
        'edited_plan_revision', v_import.edited_plan_revision,
        'plan_revision', v_import.plan_revision,
        'row_count', v_import.row_count,
        'new_count', v_import.new_count,
        'needs_fixing_count', v_import.needs_fixing_count,
        'needs_decision_count', v_import.needs_decision_count,
        'fill_in_count', v_import.fill_in_count,
        'no_change_count', v_import.no_change_count,
        'kept_count', v_import.kept_count,
        'left_out_count', v_import.left_out_count,
        'held_count', v_import.held_count,
        'replaced_counts', v_import.replaced_counts,
        'update_count', v_import.update_count,
        'checking_started_at', v_import.checking_started_at,
        'checking_stopped', v_import.checking_stopped,
        'checking_revision', v_import.checking_revision,
        'written_count', v_import.written_count,
        'not_written_count', v_import.not_written_count,
        'filled_in_count', v_import.filled_in_count,
        'not_filled_in_count', v_import.not_filled_in_count,
        'kept_outcome_count', v_import.kept_outcome_count,
        'kept_saved_count', v_import.kept_saved_count,
        'moved_to_kept_count', v_import.moved_to_kept_count,
        'handed_out_to', v_import.handed_out_to,
        'part_saved', v_import.part_saved,
        'finished_at', v_import.finished_at,
        'confirmed_at', v_import.confirmed_at,
        'importing_stopped', v_import.importing_stopped) END,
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
      SELECT CASE WHEN 'imports.prepare' = ANY(v_rights) THEN pg_catalog.jsonb_build_object(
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
             ELSE pg_catalog.jsonb_build_object(
               'confirmed', m.confirmed,
               'columns', (SELECT coalesce(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object('field', c.value -> 'field') ORDER BY c.ordinality), '[]'::jsonb)
                 FROM pg_catalog.jsonb_array_elements(m.columns) WITH ORDINALITY AS c)) END
        FROM public.imports_migration_mapping_versions AS m
       WHERE v_rights && ARRAY['imports.prepare', 'imports.run']
         AND m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version),
    'left_out_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'field_key', l.field_key, 'reason_code', l.reason_code, 'first_row', l.first_row)
               ORDER BY l.recorded_at, l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE 'imports.prepare' = ANY(v_rights)
         AND l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import_file(p_tenant_id uuid, p_import_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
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

  SELECT u.*
    INTO v_upload
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = v_import.tenant_id
     AND u.environment = v_import.environment
     AND u.import_id = v_import.id
     AND u.id = v_import.file_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'import_revision', v_import.revision,
    'file_id', v_import.file_id,
    'header_counts', COALESCE(v_upload.header_counts, '{}'::jsonb),
    'file', CASE WHEN 'imports.prepare' = ANY(authz.assignment_capabilities(v_ctx.assignment_id))
                 THEN tenant_guard.describe_import_upload(v_import.tenant_id, v_import.file_id) - 'file_name'
                 WHEN v_upload.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'state', v_upload.state, 'row_count', v_upload.row_count) END,
    'reading', tenant_guard.import_file_read_open(v_upload.tenant_id, v_upload.id, v_upload.read_revision));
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

  SELECT CASE WHEN 'imports.prepare' = ANY(authz.assignment_capabilities(v_ctx.assignment_id))
              THEN p.content END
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
$function$;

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
      SELECT f.field_key FROM pg_catalog.jsonb_array_elements_text(p_left_out_fields) AS f (field_key))));
END;
$function$;

COMMIT;
