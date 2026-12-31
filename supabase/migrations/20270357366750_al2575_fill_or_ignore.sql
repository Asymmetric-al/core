-- LOCK-REVIEWED: issue=AL-2575 People import is not active. New columns start empty. Both checks are NOT VALID.
-- AL-2575 (P30-E10, part C1). Phase 30: each matched column is filled in only where Asym has
-- nothing yet, or is ignored.
--
-- 1. public.imports_migration_imports.column_modes: the columns whose choice differs from
--    "Fill empty only", as a list of {column, field, mode}. It is empty for every import so far,
--    and an import without the list fills in. It holds column numbers and field keys, no value
--    of the file. An entry counts only while the confirmed Columns step gives the same field to
--    the same column. Confirm freezes the list with the rest of the import. The checked plan
--    keeps the choice it was made with in its own content.
-- 2. tenant_guard.set_data_import_column_mode is the only writer. It never changes the plan:
--    it sets edited_plan_revision, so that Confirm waits for a new check, as after a correction.
--    A restriction column can't be ignored. The step it records is columns_confirmed, because
--    the choice is a part of how the columns are used.
-- 3. tenant_guard.read_import_plan_chunk also hands the check the list, and for each row the
--    values that only find the person (an ignored email or source ID). They are kept apart from
--    the effects, which stay the only values that any later step can write.
--
-- 4. For staff who can run but not prepare, read_data_import shows Ignore
--    with the field key. It still omits the header, cells and examples.
--
-- Lock order, as before: the organization, the assignment, the own import.
--
-- Each recorded choice keeps the plan revision, column position and mode on
-- its immutable step. A retry must also match the actor and import revision.
-- Mapping receipts can point to the version they saved. Only the version number stays on the
-- step. Its fields follow the mapping's usual deletion schedule.
-- Locks of this file: ALTER TABLE takes ACCESS EXCLUSIVE on imports and steps until COMMIT, and waits
-- at most five seconds. The field policy insert takes ROW EXCLUSIVE.
--
-- Recovery. A second run stops at ADD COLUMN column_modes (42701) and changes nothing.
-- This file has committed when this read-only check is true:
--   SELECT to_regprocedure('public.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text)') IS NOT NULL;
-- Down: rollback_20270357366750_al2575_fill_or_ignore.sql, only before the first recorded choice.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_imports
  ADD COLUMN column_modes jsonb,
  ADD CONSTRAINT imports_migration_imports_column_modes_check
    CHECK (column_modes IS NULL OR pg_catalog.jsonb_typeof(column_modes) = 'array') NOT VALID;

ALTER TABLE public.imports_migration_import_steps
  ADD COLUMN column_mode_choice jsonb,
  ADD COLUMN column_mapping_version integer,
  ADD CONSTRAINT imports_migration_step_mode_choice_check
    CHECK (column_mode_choice IS NULL OR (step = 'columns_confirmed'
      AND pg_catalog.jsonb_typeof(column_mode_choice) = 'object')) NOT VALID;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT f.record_type, f.field_key, s.surface, false, false, false,
       'internal'::public.field_sensitivity_category
  FROM (VALUES ('imports_migration_imports', 'column_modes'),
               ('imports_migration_import_steps', 'column_mapping_version'),
               ('imports_migration_import_steps', 'column_mode_choice')) AS f(record_type, field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.set_data_import_column_mode(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_plan_revision integer,
  p_column integer,
  p_mode text
)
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
  v_modes jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF (p_mode IN ('fill_empty', 'ignore')) IS NOT TRUE THEN
    RAISE EXCEPTION 'column_mode_is_not_known' USING ERRCODE = '22023';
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

  v_choice := pg_catalog.jsonb_build_object(
    'planRevision', p_plan_revision, 'column', p_column, 'mode', p_mode);

  SELECT s.*
    INTO v_step
    FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id
     AND s.environment = v_environment
     AND s.operation_id = p_operation_id;

  IF FOUND THEN
    IF (v_step.import_id, v_step.actor_id, v_step.step, v_step.revision - 1)
       IS DISTINCT FROM (v_import.id, v_ctx.actor_id, 'columns_confirmed'::text, p_expected_revision)
       OR v_step.column_mode_choice IS DISTINCT FROM v_choice THEN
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

  IF p_mode = 'ignore' AND v_chosen ->> 'restrictionField' IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'column_always_used');
  END IF;

  SELECT coalesce(pg_catalog.jsonb_agg(o.item ORDER BY (o.item ->> 'column')::integer), '[]'::jsonb)
    INTO v_modes
    FROM pg_catalog.jsonb_array_elements(coalesce(v_import.column_modes, '[]'::jsonb)) AS o (item)
   WHERE EXISTS (
     SELECT FROM pg_catalog.jsonb_array_elements(v_columns) AS c (item)
      WHERE c.item -> 'column' = o.item -> 'column'
        AND c.item -> 'field' = o.item -> 'field');

  IF (p_mode = 'ignore')
     = (v_modes @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('column', p_column))) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  IF p_mode = 'ignore' THEN
    v_modes := v_modes || pg_catalog.jsonb_build_object(
      'column', p_column, 'field', v_chosen -> 'field', 'mode', p_mode);
  ELSE
    SELECT coalesce(pg_catalog.jsonb_agg(o.item ORDER BY (o.item ->> 'column')::integer), '[]'::jsonb)
      INTO v_modes
      FROM pg_catalog.jsonb_array_elements(v_modes) AS o (item)
     WHERE (o.item ->> 'column')::integer <> p_column;
  END IF;

  UPDATE public.imports_migration_imports AS i
     SET column_modes = NULLIF(v_modes, '[]'::jsonb),
         edited_plan_revision = i.plan_revision,
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class, column_mode_choice
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'columns_confirmed', v_ctx.actor_id, 'run_evidence', v_choice
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$function$;

REVOKE ALL ON FUNCTION tenant_guard.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text)
  TO authenticated;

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
                                   -- The plan drops ignored non-identifying fields. Only the matching
                                   -- saved choice can explain a null in place of a mapped field.
                                   CASE WHEN c.item -> 'field' = 'null'::jsonb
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
      SELECT pg_catalog.jsonb_build_object(
               'confirmed', m.confirmed,
               'columns', (SELECT coalesce(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object('field', c.value -> 'field')
                 || CASE WHEN m.confirmed AND c.value ->> 'field' IS NOT NULL
                              AND v_import.column_modes @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                                'column', c.value -> 'column', 'field', c.value -> 'field', 'mode', 'ignore'))
                      THEN '{"mode":"ignore"}'::jsonb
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.set_data_import_column_mode(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_plan_revision integer,
  p_column integer,
  p_mode text
)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.set_data_import_column_mode(
    p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_plan_revision, p_column, p_mode);
$function$;

ALTER FUNCTION public.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_data_import_column_mode(uuid, uuid, uuid, integer, integer, integer, text)
  TO authenticated;

NOTIFY pgrst, 'reload schema';

COMMIT;
