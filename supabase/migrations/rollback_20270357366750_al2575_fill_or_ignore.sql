-- Before the first choice. Never remove a saved receipt or write an ignored column.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.imports_migration_import_steps IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_imports WHERE column_modes IS NOT NULL) THEN
    RAISE EXCEPTION 'an import ignores a column';
  END IF;
  IF EXISTS (SELECT FROM public.imports_migration_import_steps WHERE column_mode_choice IS NOT NULL) THEN
    RAISE EXCEPTION 'an import has a recorded column choice';
  END IF;
END;
$$;

DROP FUNCTION public.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text);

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
              GROUP BY c.item ->> 'field') AS keys))
       ELSE '{}'::jsonb END
    || pg_catalog.jsonb_build_object(
    'outcome', 'found',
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
    'reading_changed', v_rights && ARRAY['imports.prepare', 'imports.run']
                       AND tenant_guard.import_reading_changed(v_import),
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

ALTER TABLE public.imports_migration_import_steps
  DROP COLUMN column_mapping_version,
  DROP COLUMN column_mode_choice;
ALTER TABLE public.imports_migration_imports DROP COLUMN column_modes;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND (record_type, field_key) IN (('imports_migration_imports', 'column_modes'),
                                    ('imports_migration_import_steps', 'column_mapping_version'),
                                    ('imports_migration_import_steps', 'column_mode_choice'));

NOTIFY pgrst, 'reload schema';

COMMIT;
