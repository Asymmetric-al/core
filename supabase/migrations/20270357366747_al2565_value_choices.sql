-- AL-2565. Keep each choice of a value on its own immutable mapping version.
-- The group comes from visible checked cells. The staff request names only a row,
-- column and existing option ID (null leaves the cell out). The worker checks that
-- ID against the current field before a row can be proposed.
-- A choice belongs to the column, the field and the way the file is read. It outlives a new
-- confirmation of the columns, and corrections made in Review outlive a choice.
-- The new step restarts draft inactivity. Rule 12 requires a fresh retention review.
-- ALTER TABLE uses ACCESS EXCLUSIVE for the new column and the widened step check.
-- Recovery. A second run stops at ADD COLUMN value_choice (42701) without changing data.
-- Check: SELECT pg_catalog.to_regprocedure('public.record_data_import_value(uuid,uuid,uuid,integer,integer,integer,text)') IS NOT NULL;
-- Down: rollback_20270357366747_al2565_value_choices.sql before the first choice.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.imports_migration_mapping_versions ADD COLUMN value_choice jsonb;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'imports_migration_mapping_versions', 'value_choice', s.surface, false, false, false,
       'care'::public.field_sensitivity_category
  FROM pg_catalog.unnest(ARRAY['mission_control','donor','missionary','public','export']) AS s (surface);

ALTER TABLE public.imports_migration_import_steps
  DROP CONSTRAINT imports_migration_import_steps_step_check,
  ADD CONSTRAINT imports_migration_import_steps_step_check
    CHECK (step IN ('draft_started', 'file_recorded', 'file_choice_saved', 'letters_confirmed', 'header_confirmed',
                    'columns_saved', 'columns_confirmed', 'value_saved', 'plan_built',
                    'rows_decided', 'import_confirmed', 'import_cancelled', 'import_stop_asked', 'import_resumed',
                    'draft_discarded', 'draft_expired'));

CREATE OR REPLACE FUNCTION tenant_guard.draft_discard_due(i public.imports_migration_imports)
 RETURNS timestamp with time zone
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN i.confirmed_at IS NOT NULL OR i.kind NOT IN ('people_import', 'gift_file') THEN NULL
    WHEN i.status = 'discarded' THEN i.discarded_at
    ELSE private.imports_deletion_date('import_draft', pg_catalog.jsonb_build_object(
      'changed_at', GREATEST(i.created_at, i.checking_started_at, i.plan_started_at, (
        SELECT pg_catalog.max(s.recorded_at)
          FROM public.imports_migration_import_steps AS s
         WHERE s.tenant_id = i.tenant_id AND s.environment = i.environment AND s.import_id = i.id
           AND s.step IN ('draft_started','file_recorded','file_choice_saved','letters_confirmed',
                          'header_confirmed','columns_saved','columns_confirmed','value_saved','rows_decided')), (
        SELECT pg_catalog.max(a.recorded_at)
          FROM public.imports_migration_import_activity AS a
         WHERE a.tenant_id = i.tenant_id AND a.environment = i.environment AND a.import_id = i.id
           AND a.activity = 'renamed'))))
  END;
$function$;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 12;
$function$;

-- Only the worker can mark a visible cell as a member of an option group. Do not
-- derive a choice from a proposed header, a protected cell or another file.
CREATE FUNCTION tenant_guard.import_option_cells(
  i public.imports_migration_imports, p_column integer, p_row integer)
RETURNS TABLE (line integer, field_key text, group_key text, source_value text)
LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT r.row_number, cell.item ->> 'field', r.content -> 'option_groups' ->> p_column::text, cell.item ->> 'value'
    FROM public.imports_migration_mapping_versions AS m
    JOIN public.imports_migration_plan_revisions AS p
      ON p.tenant_id = m.tenant_id AND p.environment = m.environment AND p.import_id = m.import_id
     AND p.revision = i.reviewed_plan_revision
     AND p.mapping_version BETWEEN coalesce((m.value_choice ->> 'base')::integer, m.version) AND m.version
     AND p.content::jsonb ->> 'sourceRef' = i.file_id::text
    JOIN public.imports_migration_staged_rows AS r
      ON r.tenant_id = p.tenant_id AND r.environment = p.environment AND r.import_id = p.import_id
     AND r.plan_revision = p.revision AND (p_row IS NULL OR r.row_number = p_row)
    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(coalesce(r.content -> 'file_cells', r.content -> 'cells')) AS cell(item)
   WHERE m.tenant_id = i.tenant_id AND m.environment = i.environment AND m.import_id = i.id
     AND m.version = i.mapping_version AND m.confirmed
     AND i.confirmed_at IS NULL AND i.status <> 'discarded'
     AND r.content -> 'option_groups' ->> p_column::text IS NOT NULL
     AND cell.item -> 'column' = pg_catalog.to_jsonb(p_column)
     AND cell.item ->> 'field' IS NOT NULL AND cell.item ->> 'value' <> ''
     AND EXISTS (
       SELECT FROM pg_catalog.jsonb_array_elements(m.columns) AS c(item)
        WHERE c.item -> 'column' = cell.item -> 'column' AND c.item ->> 'field' = cell.item ->> 'field')
     AND EXISTS (
       SELECT FROM pg_catalog.jsonb_array_elements(p.content::jsonb #> '{use,fields}') AS f(item)
        WHERE f.item ->> 'kind' = 'option' AND f.item ->> 'key' = cell.item ->> 'field');
$$;

-- Each Values change appends one delta to the confirmed columns. This names the version
-- they start from: corrections of any plan since then still fit the file and its columns.
CREATE FUNCTION tenant_guard.import_mapping_base(i public.imports_migration_imports)
RETURNS integer LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT coalesce((m.value_choice ->> 'base')::integer, m.version)
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = i.tenant_id AND m.environment = i.environment AND m.import_id = i.id
     AND m.version = i.mapping_version;
$$;

-- A choice stays with the column and the field it was made for, also after the columns are
-- confirmed again, for as long as the same file is read the same way. The newest one counts.
CREATE FUNCTION tenant_guard.import_option_choices(i public.imports_migration_imports)
RETURNS TABLE (choice jsonb) LANGUAGE sql STABLE SET search_path = ''
AS $$
  SELECT DISTINCT ON (v.value_choice -> 'column', v.value_choice -> 'group') v.value_choice
    FROM public.imports_migration_mapping_versions AS m
    JOIN public.imports_migration_uploads AS u
      ON u.tenant_id = m.tenant_id AND u.environment = m.environment AND u.id = i.file_id
    JOIN public.imports_migration_mapping_versions AS v
      ON v.tenant_id = m.tenant_id AND v.environment = m.environment AND v.import_id = m.import_id
     AND v.version <= m.version AND v.recorded_at > u.finished_at
     AND (v.header_row, v.separator, v.text_encoding, v.sheet)
         IS NOT DISTINCT FROM (m.header_row, m.separator, m.text_encoding, m.sheet)
   WHERE m.tenant_id = i.tenant_id AND m.environment = i.environment AND m.import_id = i.id
     AND m.version = i.mapping_version AND v.value_choice IS NOT NULL
     AND m.columns @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
           'column', v.value_choice -> 'column', 'field', v.value_choice -> 'field'))
   ORDER BY v.value_choice -> 'column', v.value_choice -> 'group', v.version DESC;
$$;

ALTER FUNCTION tenant_guard.import_option_cells(public.imports_migration_imports, integer, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_option_cells(public.imports_migration_imports, integer, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_option_cells(public.imports_migration_imports, integer, integer) TO tenant_guard;

ALTER FUNCTION tenant_guard.import_mapping_base(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_mapping_base(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_mapping_base(public.imports_migration_imports) TO tenant_guard;

ALTER FUNCTION tenant_guard.import_option_choices(public.imports_migration_imports) OWNER TO postgres;
REVOKE ALL ON FUNCTION tenant_guard.import_option_choices(public.imports_migration_imports) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_option_choices(public.imports_migration_imports) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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

CREATE OR REPLACE FUNCTION tenant_guard.stage_import_plan_rows(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_first_position integer, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_base integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_base := tenant_guard.import_mapping_base(v_import);

  IF v_lease.chunk_key <> 1 THEN
    RAISE EXCEPTION 'imports: only the first chunk stores the rows of a plan' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_staged_rows (
    tenant_id, environment, import_id, plan_revision, row_number, position, planned, content,
    file_source_id, content_key, household_key, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
         (r.item #>> '{content,ordinal}')::integer, p_first_position + r.place::integer - 1,
         CASE WHEN last.edit_kind = 'exclude' OR r.item #>> '{content,correction,excluded}' = 'true' THEN 'left_out'
              WHEN r.item #>> '{content,disposition}' = 'proposed' THEN 'checking' ELSE 'needs_fixing' END,
         CASE WHEN last.edit_kind = 'exclude' OR r.item #>> '{content,correction,excluded}' = 'true' THEN
                (r.item -> 'content') || '{"disposition":"proposed","excluded":true}'::jsonb
              ELSE r.item -> 'content' END, r.item ->> 'source_id', r.item ->> 'content_key',
         r.item ->> 'household_key', 'run_staging'
    FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r (item, place)
    LEFT JOIN LATERAL (
      SELECT e.edit_kind FROM private.import_mapped_edits AS e
       WHERE e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
         AND e.import_id = v_import.id AND e.file_id = v_import.file_id AND e.column_number = 0
         AND e.mapping_version BETWEEN v_base AND v_import.mapping_version
         AND e.row_number = (r.item #>> '{content,ordinal}')::integer
       ORDER BY e.revision DESC LIMIT 1
    ) AS last ON true
  ON CONFLICT (tenant_id, environment, import_id, plan_revision, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'staged', 'tenant_id', v_import.tenant_id);
END;
$function$;

CREATE FUNCTION tenant_guard.read_import_option_values(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_column integer, p_after_row integer, p_limit integer, p_search text, p_spelling_after integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_values jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  SELECT i.* INTO v_import FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
     AND i.id = p_import_id AND i.confirmed_at IS NULL AND i.status <> 'discarded'
   FOR SHARE OF i;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  WITH cells AS MATERIALIZED (
    SELECT * FROM tenant_guard.import_option_cells(v_import, p_column, NULL)
  ), page AS (
    SELECT c.group_key, pg_catalog.min(c.line) AS first_row, pg_catalog.count(*) AS n,
           pg_catalog.count(DISTINCT pg_catalog.btrim(c.source_value)) - 1 AS other_spellings
      FROM cells AS c
     GROUP BY c.group_key
    HAVING pg_catalog.min(c.line) > p_after_row
       AND (p_search IS NULL OR pg_catalog.bool_or(
             pg_catalog.strpos(pg_catalog.lower(c.source_value), pg_catalog.lower(p_search)) > 0))
     ORDER BY first_row
     LIMIT least(greatest(p_limit, 1), 100)
  )
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
      'row', p.first_row, 'source', c.source_value, 'rows', p.n, 'field', c.field_key,
      'decided', d.choice IS NOT NULL, 'optionId', d.choice -> 'optionId',
      -- One choice counts for all of them, so the person has to see that "15" goes with "1.5".
      'other_spellings', p.other_spellings,
      'spellings', ARRAY(
        SELECT s.source_value
          FROM (SELECT pg_catalog.btrim(o.source_value) AS source_value, pg_catalog.min(o.line) AS line
                  FROM cells AS o
                 WHERE p.other_spellings > 0 AND o.group_key = p.group_key
                   AND pg_catalog.btrim(o.source_value) <> pg_catalog.btrim(c.source_value)
                 GROUP BY 1) AS s
         ORDER BY (p_search IS NOT NULL
                   AND pg_catalog.lower(s.source_value) = pg_catalog.lower(pg_catalog.btrim(p_search))) DESC,
                  (p_search IS NOT NULL
                   AND pg_catalog.strpos(pg_catalog.lower(s.source_value), pg_catalog.lower(p_search)) > 0) DESC,
                  s.line
         OFFSET greatest(coalesce(p_spelling_after, 0), 0)
         LIMIT 100))
      ORDER BY p.first_row), '[]'::jsonb)
    INTO v_values FROM page AS p JOIN cells AS c ON c.line = p.first_row
    LEFT JOIN tenant_guard.import_option_choices(v_import) AS d
      ON d.choice -> 'column' = pg_catalog.to_jsonb(p_column) AND d.choice ->> 'group' = p.group_key;

  RETURN pg_catalog.jsonb_build_object('outcome', 'found', 'tenant_id', v_import.tenant_id,
    'revision', v_import.revision, 'values', v_values);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_import_option_values(uuid, uuid, uuid, uuid, integer, integer, integer, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_import_option_values(uuid, uuid, uuid, uuid, integer, integer, integer, text, integer) TO service_role;

CREATE FUNCTION tenant_guard.record_data_import_value(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_row integer, p_column integer, p_option_id text)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_step public.imports_migration_import_steps%ROWTYPE;
  v_cell record;
  v_version integer;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.prepare');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  IF p_operation_id IS NULL OR (p_expected_revision > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: missing operation or revision' USING ERRCODE = '22023';
  END IF;

  SELECT i.* INTO v_import FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id AND i.environment = private.imports_environment()
     AND i.id = p_import_id AND i.kind IN ('people_import','gift_file')
     FOR UPDATE OF i;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF (SELECT s.is_on FROM public.imports_migration_switch_changes AS s
       WHERE s.tenant_id = v_ctx.tenant_id AND s.environment = v_import.environment AND s.target = v_import.kind
       ORDER BY s.revision DESC LIMIT 1) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  SELECT s.* INTO v_step FROM public.imports_migration_import_steps AS s
   WHERE s.tenant_id = v_ctx.tenant_id AND s.environment = v_import.environment AND s.operation_id = p_operation_id;
  IF FOUND THEN
    IF (v_step.import_id, v_step.actor_id, v_step.step, v_step.revision - 1)
       IS DISTINCT FROM (v_import.id, v_ctx.actor_id, 'value_saved'::text, p_expected_revision)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_mapping_versions AS m
          WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment
            AND m.import_id = v_import.id AND (m.value_choice ->> 'revision')::integer = v_step.revision
            AND (m.value_choice ->> 'row')::integer = p_row AND (m.value_choice ->> 'column')::integer = p_column
            AND m.value_choice ->> 'optionId' IS NOT DISTINCT FROM p_option_id) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

IF v_import.confirmed_at IS NOT NULL OR v_import.status = 'discarded'
     OR p_expected_revision <> v_import.revision OR v_import.checking_revision IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_row IS NULL OR p_row <= 0 OR p_column IS NULL OR p_column <= 0
     OR (p_option_id IS NOT NULL AND (pg_catalog.btrim(p_option_id) = '' OR pg_catalog.length(p_option_id) > 256)) THEN
    RAISE EXCEPTION 'imports: invalid value choice' USING ERRCODE = '22023';
  END IF;

  SELECT c.* INTO v_cell FROM tenant_guard.import_option_cells(v_import, p_column, p_row) AS c;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  IF EXISTS (SELECT FROM tenant_guard.import_option_choices(v_import) AS d
              WHERE d.choice -> 'column' = pg_catalog.to_jsonb(p_column)
                AND d.choice ->> 'group' = v_cell.group_key
                AND d.choice ->> 'optionId' IS NOT DISTINCT FROM p_option_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing',
      'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
  END IF;

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, sheet, sheet_name, retention_class, value_choice
  )
  SELECT m.tenant_id, m.environment, m.import_id, m.version + 1, m.header_row, m.separator,
         m.text_encoding, m.columns, true, m.sheet, m.sheet_name, 'run_staging',
         pg_catalog.jsonb_build_object('base', coalesce((m.value_choice ->> 'base')::integer, m.version),
           'revision', v_import.revision + 1, 'row', p_row, 'column', p_column,
           'field', v_cell.field_key, 'group', v_cell.group_key,
           'source', v_cell.source_value, 'optionId', p_option_id)
    FROM public.imports_migration_mapping_versions AS m
   WHERE m.tenant_id = v_import.tenant_id AND m.environment = v_import.environment AND m.import_id = v_import.id
     AND m.version = v_import.mapping_version
  RETURNING version INTO STRICT v_version;

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version, revision = i.revision + 1,
         plan_revision = NULL, row_count = NULL, new_count = NULL, needs_fixing_count = NULL,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = v_import.tenant_id AND i.environment = v_import.environment AND i.id = v_import.id
  RETURNING i.* INTO STRICT v_import;

  INSERT INTO public.imports_migration_import_steps (
    tenant_id, environment, import_id, revision, operation_id, step, actor_id, retention_class
  ) VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.revision, p_operation_id,
    'value_saved', v_ctx.actor_id, 'run_evidence'
  );

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded',
    'import', tenant_guard.import_for_assignment(v_import, v_ctx.assignment_id));
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_import_option_values(p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_column integer, p_after_row integer, p_limit integer, p_search text, p_spelling_after integer DEFAULT 0)
RETURNS jsonb LANGUAGE plpgsql SET search_path = ''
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

  RETURN tenant_guard.read_import_option_values(v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_column, p_after_row, p_limit, p_search, p_spelling_after);
END;
$$;
ALTER FUNCTION public.read_import_option_values(uuid, uuid, uuid, integer, integer, integer, text, integer) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_import_option_values(uuid, uuid, uuid, integer, integer, integer, text, integer) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_import_option_values(uuid, uuid, uuid, integer, integer, integer, text, integer) TO service_role;

CREATE FUNCTION public.record_data_import_value(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_row integer, p_column integer, p_option_id text)
RETURNS jsonb LANGUAGE sql SET search_path = ''
AS $$
  SELECT tenant_guard.record_data_import_value(p_tenant_id, p_operation_id, p_import_id, p_expected_revision, p_row, p_column, p_option_id);
$$;
ALTER FUNCTION public.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.record_data_import_value(uuid, uuid, uuid, integer, integer, integer, text) TO authenticated;

COMMIT;
