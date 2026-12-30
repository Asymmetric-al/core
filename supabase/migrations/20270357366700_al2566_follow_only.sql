-- AL-2566. Keep file names, samples, mapped headers and stored plan content
-- out of all direct answers. Resolve the starter without relying on active membership.
-- One helper decides what the selected assignment may know of an import. The reader
-- and every import command a signed-in person can call answer with it.
-- Lock order is unchanged. No function takes a new row lock.
--
-- Recovery. No data is rewritten. A second run stops at CREATE FUNCTION and changes nothing.
-- Check begins
-- SELECT pg_catalog.to_regprocedure('tenant_guard.import_for_assignment(public.imports_migration_imports,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Follow docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Down: rollback_20270357366700_al2566_follow_only.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- Only the server can distinguish a Manage grant from three separate permissions.
CREATE FUNCTION tenant_guard.import_for_assignment(p_import public.imports_migration_imports, p_assignment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN 'imports.prepare' = ANY (held.rights) THEN
           pg_catalog.to_jsonb(p_import) - 'writing_token' - 'failed_start_token' - 'filing_given_up'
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
           'part_saved', p_import.part_saved,
           'finished_at', p_import.finished_at,
           'confirmed_at', p_import.confirmed_at,
           'importing_stopped', p_import.importing_stopped) END
    FROM (SELECT authz.assignment_capabilities(p_assignment_id) AS rights) AS held;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.import_for_assignment(public.imports_migration_imports, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_guard.import_for_assignment(public.imports_migration_imports, uuid) TO tenant_guard;

-- Confirm needs the chosen fields and the authorship of overrides, never the file.
CREATE FUNCTION tenant_guard.import_mapping_choices(m public.imports_migration_mapping_versions)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
      'confirmed', m.confirmed,
      'columns', (SELECT coalesce(pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object('field', c.value -> 'field')
        || CASE WHEN m.confirmed AND c.value ->> 'field' IS NOT NULL
                     AND c.value #>> '{rules,override,at}' IS NOT NULL
             THEN pg_catalog.jsonb_build_object('override', pg_catalog.jsonb_build_object(
               'column', c.value -> 'column',
               'at', c.value #> '{rules,override,at}',
               'yours', (c.value #>> '{rules,override,by}') IS NOT DISTINCT FROM private.caller_profile_id()::text))
             ELSE '{}'::jsonb END
        ORDER BY c.ordinality), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements(m.columns) WITH ORDINALITY AS c));
$function$;
REVOKE ALL ON FUNCTION tenant_guard.import_mapping_choices(public.imports_migration_mapping_versions) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION tenant_guard.import_mapping_choices(public.imports_migration_mapping_versions) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Only the server may see stored file values. It resolves the field and level grants
-- outside Postgres. Lock the actor's live assignment before reading the current upload.
CREATE FUNCTION tenant_guard.read_import_file_values(
  p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid,
  p_upload_id uuid, p_part text, p_read_revision integer, p_header_row integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
  v_missing jsonb;
  v_right text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_missing := '{"outcome":"not_found"}';
  -- Confirm compares the checked file with the stored one, also for a person who only runs.
  v_right := CASE WHEN p_part = 'check'
                       AND 'imports.prepare' <> ALL (authz.assignment_capabilities(p_membership_id))
                  THEN 'imports.run' ELSE 'imports.prepare' END;
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  BEGIN
    PERFORM tenant_guard.lock_live_assignment(v_ctx, v_right);
  EXCEPTION WHEN insufficient_privilege THEN
    RETURN v_missing;
  END;

  SELECT i.* INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
     AND i.id = p_import_id AND i.file_id = p_upload_id;
  IF NOT FOUND OR (v_right = 'imports.run'
                   AND (v_import.plan_revision IS NULL OR v_import.confirmed_at IS NOT NULL)) THEN
    RETURN v_missing;
  END IF;

  SELECT u.* INTO v_upload
    FROM public.imports_migration_uploads AS u
   WHERE u.tenant_id = v_import.tenant_id AND u.environment = v_import.environment
     AND u.import_id = v_import.id AND u.id = v_import.file_id;

  IF p_part = 'check' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found', 'tenant_id', v_import.tenant_id, 'import_revision', v_import.revision,
      'file', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id)
              || pg_catalog.jsonb_build_object(
                   'file_sha256', v_upload.file_sha256, 'column_ends', v_upload.column_ends),
      'plan_digest', (
        SELECT p.content::jsonb -> 'sourceDigest'
          FROM public.imports_migration_plan_revisions AS p
         WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
           AND p.import_id = v_import.id AND p.revision = v_import.plan_revision));
  END IF;

  IF p_part = 'file' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found', 'tenant_id', v_import.tenant_id,
      'file_id', v_import.file_id, 'import_revision', v_import.revision, 'file_name', v_import.file_name,
      'header_counts', coalesce(v_upload.header_counts, '{}'::jsonb),
      'file', tenant_guard.describe_import_upload(v_upload.tenant_id, v_upload.id)
              || pg_catalog.jsonb_build_object(
                   'samples', v_upload.samples, 'sheets', v_upload.sheets,
                   'file_sha256', v_upload.file_sha256, 'column_ends', v_upload.column_ends),
      'reading', tenant_guard.import_file_read_open(v_upload.tenant_id, v_upload.id, v_upload.read_revision),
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
         WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment
           AND m.import_id = v_import.id AND m.version = v_import.mapping_version),
      'restrictions', (
        SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object(
                 'column', c.item -> 'column', 'header', c.item -> 'header',
                 'field', c.item -> 'restrictionField',
                 'separator', m.separator, 'sheet', m.sheet, 'headerRow', m.header_row)), '[]'::jsonb)
          FROM public.imports_migration_mapping_versions AS m
         CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(m.columns) AS c(item)
         WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment
           AND m.import_id = v_import.id AND m.recorded_at > v_upload.finished_at
           AND c.item ->> 'restrictionField' IS NOT NULL));
  END IF;

  IF v_upload.read_revision IS DISTINCT FROM p_read_revision OR v_upload.row_count IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_part = 'rows' THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found',
      'tenant_id', v_upload.tenant_id,
      'rows', (
        SELECT coalesce(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'row', h.answer -> 'row', 'cells', coalesce(h.answer -> 'cells', '[]'::jsonb))
                 ORDER BY h.place), '[]'::jsonb)
          FROM pg_catalog.jsonb_array_elements(v_upload.header_reads) WITH ORDINALITY AS h (answer, place)));
  END IF;

  IF p_part <> 'header' OR p_part IS NULL THEN
    RETURN v_missing;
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
$function$;
REVOKE ALL ON FUNCTION tenant_guard.read_import_file_values(uuid, uuid, uuid, uuid, uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_file_values(uuid, uuid, uuid, uuid, uuid, text, integer, integer) TO service_role;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import_header(p_tenant_id uuid, p_import_id uuid, p_upload_id uuid, p_read_revision integer, p_header_row integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');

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
    'outcome', 'found', 'tenant_id', v_upload.tenant_id, 'judged', v_upload.header_reads IS NOT NULL,
    'row_count', v_upload.header_counts -> p_header_row::text);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_data_import_first_rows(p_tenant_id uuid, p_import_id uuid, p_upload_id uuid, p_read_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');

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
                 'row', h.answer -> 'row', 'count', pg_catalog.jsonb_array_length(coalesce(h.answer -> 'cells', '[]'::jsonb)))
               ORDER BY h.place), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements(v_upload.header_reads) WITH ORDINALITY AS h (answer, place)));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_file_job(p_tenant_id uuid, p_dispatch_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_upload public.imports_migration_uploads%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_file(p_tenant_id, p_dispatch_request_id, NULL, false);

  IF v_held.outcome = 'not_found' THEN
    v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, NULL, false);
    v_import := v_held.import;

    SELECT u.*
      INTO v_upload
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = v_import.tenant_id
       AND u.environment = v_import.environment
       AND u.import_id = v_import.id
       AND u.id = v_import.file_id;
  ELSE
    v_upload := v_held.upload;
  END IF;

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_upload.id IS NULL THEN 'not_found' ELSE 'found' END,
    'tenant_id', p_tenant_id,
    'acting_profile_id', v_upload.read_for,
    'file', tenant_guard.describe_import_upload(p_tenant_id, v_upload.id)
            || pg_catalog.jsonb_build_object(
                 'samples', v_upload.samples, 'sheets', v_upload.sheets,
                 'file_sha256', v_upload.file_sha256, 'column_ends', v_upload.column_ends));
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'started_by_name', tenant_guard.import_person_name(v_import.tenant_id, v_import.created_by),
    'shown_status', tenant_guard.shown_import_status(v_import),
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
      || CASE WHEN v_runs_check THEN pg_catalog.jsonb_build_object(
           'file_id', v_import.file_id, 'file_type', v_import.file_type,
           'mapping_version', v_import.mapping_version)
         ELSE '{}'::jsonb END,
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
      SELECT tenant_guard.import_mapping_choices(m)
        FROM public.imports_migration_mapping_versions AS m
       WHERE ('imports.prepare' = ANY(v_rights) OR v_runs_check)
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
       WHERE ('imports.prepare' = ANY(v_rights)
              -- Whoever confirmed agreed to leave these fields out.
              OR ('imports.run' = ANY(v_rights) AND v_import.confirmed_by = v_ctx.actor_id
                  AND l.reason_code = 'confirmer_cannot_edit'))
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
                 THEN tenant_guard.describe_import_upload(v_import.tenant_id, v_import.file_id)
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

  SELECT CASE WHEN authz.assignment_capabilities(v_ctx.assignment_id) && ARRAY['imports.run', 'imports.prepare']
                   AND i.confirmed_at IS NULL AND p.revision = i.plan_revision
              THEN CASE WHEN p.mapping_version = i.mapping_version AND m.confirmed
                        AND doc.plan ->> 'sourceRef' = i.file_id::text
                        AND (SELECT pg_catalog.jsonb_object_agg(c.item ->> 'column', c.item -> 'field')
                               FROM pg_catalog.jsonb_array_elements(m.columns) AS c(item))
                          = (SELECT pg_catalog.jsonb_object_agg(c.item ->> 'column', c.item -> 'field')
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
    'outcome', 'recorded',
    'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)
      -- The API sends the new request in this person's name.
      || CASE WHEN v_request_id IS NULL THEN '{}'::jsonb
              ELSE pg_catalog.jsonb_build_object('acting_profile_id', v_import.acting_profile_id) END,
    'request_id', v_request_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.end_data_import(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_wish text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step text;
  v_known record;
  v_code text;
  v_request_id uuid;
  v_withheld jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.run');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.run');

  -- The API reads these keys. Without Prepare they have no value.
  v_withheld := '{"file_id": null, "file_name": null, "file_type": null, "file_bytes": null,
    "mapping_version": null, "checking_profile_id": null, "acting_profile_id": null}';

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
      'outcome', 'existing',
      'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id),
      'request', NULL);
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
    'import', v_withheld || tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id),
    'request', (
      SELECT pg_catalog.jsonb_build_object('id', r.id, 'import_id', r.subject_id, 'context', r.context)
        FROM public.workflow_dispatch_requests AS r
       WHERE r.id = v_request_id
         AND r.tenant_id = v_ctx.tenant_id));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_import_file_values(
  p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid,
  p_upload_id uuid, p_part text, p_read_revision integer, p_header_row integer
) RETURNS jsonb LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN tenant_guard.read_import_file_values(
    v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_upload_id, p_part,
    p_read_revision, p_header_row);
END;
$function$;
REVOKE ALL ON FUNCTION public.read_import_file_values(uuid, uuid, uuid, uuid, text, integer, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_import_file_values(uuid, uuid, uuid, uuid, text, integer, integer) TO service_role;

-- No reply about a file needs its name.
CREATE OR REPLACE FUNCTION tenant_guard.describe_import_upload(p_tenant_id uuid, p_upload_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.to_jsonb(described)
    FROM (
    SELECT u.tenant_id, u.environment, u.id, u.import_id, u.operation_id,
           u.import_revision, u.started_by, u.started_at, u.state,
           u.file_type, u.file_bytes, u.received_bytes, u.profile_id, u.profile_version,
           NULL::text AS file_sha256, u.generation, u.finished_at, u.read_revision, u.read_operation_id,
           u.read_for, u.read_actor_id, u.read_assignment_id, u.read_stopped, u.separator,
           u.text_encoding, u.encoding_confirmed, u.row_count, NULL::jsonb AS column_ends, NULL::jsonb AS samples,
           NULL::jsonb AS sheets, u.sheet, u.formula_cells,
           u.retention_class
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.environment = private.imports_environment()
       AND u.id = p_upload_id
  ) AS described;
$function$;

-- The commands of Prepare answered with the whole row. Match every reply, first and
-- repeated, and stop when a definition is not the one this file knows.
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_old CONSTANT text := $sql$'import', pg_catalog.to_jsonb(v_import)$sql$;
  v_new CONSTANT text := $sql$'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id)$sql$;
  v_target regprocedure;
  v_times integer;
  v_body text;
BEGIN
  FOR v_target, v_times IN
    SELECT signature::regprocedure, times FROM (VALUES
      ('tenant_guard.start_data_import(uuid,uuid,text)', 2),
      ('tenant_guard.start_data_import_upload(uuid,uuid,uuid,integer,text,text,bigint,text,text)', 2),
      ('tenant_guard.record_data_import_upload_part(uuid,uuid,uuid,bigint,bigint)', 1),
      ('tenant_guard.finish_data_import_upload(uuid,uuid,uuid,text,text)', 1),
      ('tenant_guard.cancel_data_import_upload(uuid,uuid,uuid)', 1),
      ('tenant_guard.record_data_import_file(uuid,uuid,uuid,integer,uuid,text,text,bigint)', 2),
      ('tenant_guard.request_data_import_file_read(uuid,uuid,uuid,integer,uuid,integer,text,integer)', 3),
      ('tenant_guard.confirm_data_import_file_encoding(uuid,uuid,uuid)', 1),
      ('tenant_guard.record_data_import_columns(uuid,uuid,uuid,integer,integer,text,text,jsonb,boolean,uuid)', 2),
      ('tenant_guard.request_data_import_plan(uuid,uuid,uuid,integer)', 3)
    ) AS edits(signature, times)
  LOOP
    v_body := pg_catalog.pg_get_functiondef(v_target);
    IF length(v_body) - length(replace(v_body, v_old, '')) <> v_times * length(v_old) THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_target;
    END IF;
    EXECUTE replace(v_body, v_old, v_new);
  END LOOP;
END $patch$;

-- The job that writes the rows proves the file by its digest. Direct replies leave it out.
CREATE OR REPLACE FUNCTION tenant_guard.read_import_job(p_tenant_id uuid, p_dispatch_request_id uuid)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $function$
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
               'upload', tenant_guard.describe_import_upload(v_import.tenant_id, v_import.file_id) || (
                 SELECT pg_catalog.jsonb_build_object('file_sha256', u.file_sha256, 'column_ends', u.column_ends)
                   FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = v_import.tenant_id AND u.environment = v_import.environment
                    AND u.import_id = v_import.id AND u.id = v_import.file_id),
               'mapping_version', v_import.mapping_version, 'content', p.content,
               'is_out_of_date',
               (v_import.plan_started_at >= pg_catalog.clock_timestamp() - interval '24 hours') IS NOT TRUE)
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.plan_revision) END);
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
