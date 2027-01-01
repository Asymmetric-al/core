BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_staged_rows, public.imports_migration_plan_decisions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_staged_rows WHERE address_role IS NOT NULL OR relation IS NOT NULL)
     OR EXISTS (SELECT FROM public.imports_migration_plan_decisions WHERE choice = 'keeps_address')
     OR EXISTS (SELECT FROM public.imports_migration_row_duplicates AS d
                 JOIN public.imports_migration_staged_rows AS s USING (tenant_id, environment, import_id, row_number)
                WHERE s.relation = 'possible_duplicate') THEN
    RAISE EXCEPTION 'imports: a file has related rows or a shared address' USING ERRCODE = '55000';
  END IF;
END $$;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_staged_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF NEW.omitted_at_confirmation IS DISTINCT FROM OLD.omitted_at_confirmation THEN
    IF current_user <> 'tenant_guard' OR OLD.omitted_at_confirmation
       OR OLD.planned NOT IN ('new', 'fill_in', 'kept')
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_imports AS i
          WHERE i.tenant_id = OLD.tenant_id
            AND i.environment = OLD.environment
            AND i.id = OLD.import_id
            AND i.plan_revision = OLD.plan_revision
            AND i.confirmed_at IS NULL) THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;

    -- Compare the complete staged row with just the new flag put back.
    NEW.omitted_at_confirmation := OLD.omitted_at_confirmation;
    IF NEW IS DISTINCT FROM OLD THEN
      RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
    END IF;
    NEW.omitted_at_confirmation := true;
    RETURN NEW;
  END IF;

  IF (NEW.tenant_id, NEW.environment, NEW.import_id, NEW.plan_revision, NEW.row_number, NEW.position,
      NEW.file_source_id, NEW.content_key, NEW.household_key, NEW.retention_class)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.import_id, OLD.plan_revision, OLD.row_number, OLD.position,
      OLD.file_source_id, OLD.content_key, OLD.household_key, OLD.retention_class) THEN
    RAISE EXCEPTION 'imports_migration_staged_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF OLD.planned = 'checking' THEN
    IF NEW.planned = 'checking'
       OR (NEW.planned <> 'needs_fixing' AND NEW.content <> OLD.content AND
           (current_user <> 'tenant_guard' OR NEW.reason_code IS NULL
            OR NEW.content - 'match_options' <> OLD.content OR OLD.content ? 'match_options'))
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

  IF OLD.reason_code IS NULL AND NEW.reason_code IS NULL AND OLD.decision IS NULL AND NEW.decision IS NULL
     AND (pg_catalog.to_jsonb(NEW) - 'planned' - 'content') = (pg_catalog.to_jsonb(OLD) - 'planned' - 'content')
     AND ((OLD.planned = 'needs_fixing' AND NEW.planned = 'left_out'
           AND NEW.content = OLD.content || '{"disposition":"proposed","excluded":true}'::jsonb)
       OR (OLD.planned = 'left_out' AND OLD.content ? 'excluded' AND NEW.planned = 'needs_fixing'
           AND NEW.content = (OLD.content - 'excluded') || '{"disposition":"needs_correction"}'::jsonb))
     AND EXISTS (
       SELECT FROM public.imports_migration_imports AS i
        WHERE i.tenant_id = NEW.tenant_id AND i.environment = NEW.environment AND i.id = NEW.import_id
          AND i.plan_revision = NEW.plan_revision AND i.confirmed_at IS NULL AND i.kind = 'people_import') THEN
    RETURN NEW;
  END IF;

  IF OLD.reason_code IS NULL OR NEW.decision IS NULL
     OR (NEW.content, NEW.reason_code, NEW.matched_by, NEW.refused_choice, NEW.refused_fields, NEW.fitted_record_ids,
         NEW.left_out_fields)
        IS DISTINCT FROM
        (OLD.content, OLD.reason_code, OLD.matched_by, OLD.refused_choice, OLD.refused_fields, OLD.fitted_record_ids,
         OLD.left_out_fields)
     OR ((NEW.record_id, NEW.record_revision, NEW.match_planned, NEW.changes)
         IS DISTINCT FROM (OLD.record_id, OLD.record_revision, OLD.match_planned, OLD.changes)
         AND (current_user <> 'tenant_guard' OR NEW.decision <> 'use_match'
          OR NOT EXISTS (
            SELECT FROM pg_catalog.jsonb_array_elements(OLD.content -> 'match_options') AS o (item)
             WHERE o.item = pg_catalog.jsonb_build_object(
               'record_id', NEW.record_id, 'record_revision', NEW.record_revision,
               'match_planned', NEW.match_planned, 'changes', NEW.changes))))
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
$function$;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 13;
$function$;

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

CREATE OR REPLACE FUNCTION tenant_guard.record_import_plan_rows(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_rows jsonb)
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
  v_found integer;
  v_same_file boolean;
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

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS g (planned text, held_record_id uuid, held_record_revision text)
     WHERE pg_catalog.num_nonnulls(g.held_record_id, g.held_record_revision)
           <> CASE g.planned WHEN 'held' THEN 2 ELSE 0 END) THEN
    RAISE EXCEPTION 'imports: a held row, and no other row, names the record it is held for'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS g (reason_code text, record_id uuid, fitted_record_ids uuid[])
     WHERE (g.reason_code IS NULL) <> (g.fitted_record_ids IS NULL)
        OR pg_catalog.array_position(g.fitted_record_ids, NULL) IS NOT NULL
        OR (g.record_id IS NOT NULL AND g.record_id <> ALL (g.fitted_record_ids))) THEN
    RAISE EXCEPTION 'imports: an uncertain row, and no other row, names every record it fits'
      USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows)
             AS g (reason_code text, refused_choice text, left_out_fields jsonb)
     WHERE g.left_out_fields IS NOT NULL
       AND (g.reason_code IS NOT NULL
            AND g.refused_choice IS DISTINCT FROM 'add_as_new'
            AND g.left_out_fields = '["email"]'::jsonb) IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: only a row that can be added as new after a decision names what it leaves out'
      USING ERRCODE = '22023';
  END IF;

  -- The check sends a separate, validated write plan for each usable person.
  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
      match_options jsonb, fitted_record_ids uuid[], record_id uuid, record_revision text,
      changes jsonb, match_planned text, planned text)
     WHERE g.match_options IS NOT NULL AND (
       g.planned IS DISTINCT FROM 'needs_decision' OR coalesce(pg_catalog.cardinality(g.fitted_record_ids), 0) < 2
       OR EXISTS (
         SELECT FROM pg_catalog.jsonb_to_recordset(g.match_options)
           AS m (record_id uuid, record_revision text, changes jsonb, match_planned text)
          WHERE (m.record_id = ANY(g.fitted_record_ids) AND m.record_revision <> ''
             AND pg_catalog.jsonb_typeof(m.changes) = 'array'
             AND m.match_planned IN ('no_change', 'fill_in', 'kept')) IS NOT TRUE)
       OR (SELECT pg_catalog.count(DISTINCT m.item ->> 'record_id')
             FROM pg_catalog.jsonb_array_elements(g.match_options) AS m (item))
          <> pg_catalog.jsonb_array_length(g.match_options)
       OR (g.match_planned IS NOT NULL AND NOT EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(g.match_options) AS m (item)
          WHERE m.item = pg_catalog.jsonb_build_object(
            'record_id', g.record_id, 'record_revision', g.record_revision,
            'changes', g.changes, 'match_planned', g.match_planned))))) THEN
    RAISE EXCEPTION 'imports: invalid choice of person' USING ERRCODE = '22023';
  END IF;

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  SELECT p.content::jsonb ->> 'sourceRef' = v_import.file_id::text
         AND old_map.sheet IS NOT DISTINCT FROM current_map.sheet INTO v_same_file
    FROM public.imports_migration_plan_revisions AS p
    JOIN public.imports_migration_mapping_versions AS old_map
      ON old_map.tenant_id = p.tenant_id AND old_map.environment = p.environment
     AND old_map.import_id = p.import_id AND old_map.version = p.mapping_version
    JOIN public.imports_migration_mapping_versions AS current_map
      ON current_map.tenant_id = p.tenant_id AND current_map.environment = p.environment
     AND current_map.import_id = p.import_id AND current_map.version = v_import.mapping_version
   WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
     AND p.import_id = v_import.id AND p.revision = v_import.reviewed_plan_revision;

  WITH given AS (
    SELECT g.*,
           CASE WHEN g.fitted_record_ids IS NOT NULL
                THEN ARRAY(SELECT DISTINCT f.id FROM pg_catalog.unnest(g.fitted_record_ids) AS f (id) ORDER BY f.id)
           END AS fitted
      FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
             row_number integer, planned text, reason_code text, record_id uuid, record_revision text,
             fitted_record_ids uuid[], matched_by text, match_planned text, changes jsonb, refused_choice text,
             refused_fields jsonb, left_out_fields jsonb, problems jsonb, match_options jsonb)
  ), asked AS (
    SELECT g.row_number, s.content_key, g.reason_code, m.record_id, m.record_revision, g.fitted, g.refused_choice,
           g.left_out_fields
      FROM given AS g
      JOIN public.imports_migration_staged_rows AS s
        ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
       AND s.plan_revision = v_import.checking_revision
       AND s.row_number = g.row_number
     CROSS JOIN LATERAL (
       SELECT g.record_id, g.record_revision
       UNION ALL
       SELECT o.record_id, o.record_revision
         FROM pg_catalog.jsonb_to_recordset(g.match_options) AS o (record_id uuid, record_revision text)
        WHERE o.record_id <> g.record_id
     ) AS m
     WHERE g.planned = 'needs_decision'
  ), reviewed AS MATERIALIZED (
    SELECT q.*, b.choice, b.rows_before, n.rows_now
      FROM (SELECT DISTINCT a.content_key, a.reason_code, a.record_id, a.record_revision, a.fitted,
                              a.refused_choice, a.left_out_fields
              FROM asked AS a WHERE v_same_file IS NOT TRUE) AS q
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
          AND e.fitted_record_ids = q.fitted
          AND e.left_out_fields IS NOT DISTINCT FROM q.left_out_fields
       HAVING pg_catalog.bool_and(e.record_id IS NOT DISTINCT FROM q.record_id
                                AND e.record_revision IS NOT DISTINCT FROM q.record_revision)
          AND pg_catalog.count(e.decision) = pg_catalog.count(*)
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
    UNION ALL
    SELECT a.content_key, a.reason_code, a.record_id, a.record_revision, a.fitted,
           a.refused_choice, a.left_out_fields, e.decision, ARRAY[a.row_number], ARRAY[a.row_number]
      FROM asked AS a
      JOIN public.imports_migration_staged_rows AS e
        ON e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
       AND e.import_id = v_import.id AND e.plan_revision = v_import.reviewed_plan_revision
       AND e.row_number = a.row_number AND e.content_key = a.content_key
       AND e.reason_code = a.reason_code AND e.record_id IS NOT DISTINCT FROM a.record_id
       AND e.record_revision IS NOT DISTINCT FROM a.record_revision AND e.fitted_record_ids = a.fitted
       AND e.left_out_fields IS NOT DISTINCT FROM a.left_out_fields
     WHERE v_same_file AND e.decision IS NOT NULL AND e.decision IS DISTINCT FROM a.refused_choice
  ), carried AS (
    SELECT a.row_number, r.choice, r.record_id, (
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
       AND a.fitted = r.fitted
       AND a.refused_choice IS NOT DISTINCT FROM r.refused_choice
       AND a.left_out_fields IS NOT DISTINCT FROM r.left_out_fields
  ), changed AS (
    UPDATE public.imports_migration_staged_rows AS s
       SET planned = CASE c.choice WHEN 'add_as_new' THEN 'new'
                                   WHEN 'leave_out' THEN 'left_out'
                                   WHEN 'use_match' THEN coalesce(m.match_planned, g.match_planned)
                                   ELSE g.planned END,
           decision = c.choice,
           reason_code = g.reason_code,
           record_id = coalesce(m.record_id, g.record_id),
           record_revision = coalesce(m.record_revision, g.record_revision),
           fitted_record_ids = g.fitted,
           matched_by = g.matched_by,
           match_planned = coalesce(m.match_planned, g.match_planned),
           changes = coalesce(m.changes, g.changes),
           refused_choice = g.refused_choice,
           refused_fields = g.refused_fields,
           left_out_fields = g.left_out_fields,
           content = CASE WHEN g.planned = 'needs_fixing'
                          THEN s.content || pg_catalog.jsonb_build_object(
                                 'disposition', 'needs_correction', 'effects', '[]'::jsonb,
                                 'cells', s.content -> 'effects', 'problems', g.problems)
                          WHEN g.match_options IS NOT NULL
                          THEN s.content || pg_catalog.jsonb_build_object('match_options', g.match_options)
                          ELSE s.content END
      FROM given AS g
      LEFT JOIN carried AS c ON c.row_number = g.row_number
      LEFT JOIN LATERAL pg_catalog.jsonb_to_recordset(g.match_options)
        AS m (record_id uuid, record_revision text, match_planned text, changes jsonb)
        ON m.record_id = c.record_id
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

  INSERT INTO public.imports_migration_held_rows (
    tenant_id, environment, import_id, plan_revision, row_number, record_id, record_revision, state,
    prepared_by, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision, g.row_number,
         g.held_record_id, g.held_record_revision, 'held', v_import.checking_profile_id, 'run_staging'
    FROM pg_catalog.jsonb_to_recordset(p_rows)
           AS g (row_number integer, planned text, held_record_id uuid, held_record_revision text)
   WHERE g.planned = 'held';

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', v_import.tenant_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.finish_import_plan(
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP VIEW private.import_review_source;
CREATE OR REPLACE VIEW private.import_review_source WITH (security_invoker = true) AS
 SELECT s.tenant_id,
    s.environment,
    s.import_id,
    s.plan_revision,
    s.row_number,
    s."position",
    s.planned,
    s.content,
    s.retention_class,
    s.file_source_id,
    s.content_key,
    s.reason_code,
    s.record_id,
    s.record_revision,
    s.matched_by,
    s.match_planned,
    s.changes,
    s.refused_choice,
    s.refused_fields,
    s.decision,
    s.fitted_record_ids,
    s.household_key,
    s.omitted_at_confirmation,
    COALESCE(c.visible, '[]'::jsonb) AS visible_cells,
    COALESCE(c.fixable, '[]'::jsonb) AS fixable_cells,
    s.left_out_fields
   FROM public.imports_migration_staged_rows s
     JOIN public.imports_migration_plan_revisions p ON p.tenant_id = s.tenant_id AND p.environment = s.environment AND p.import_id = s.import_id AND p.revision = s.plan_revision
     JOIN public.imports_migration_mapping_versions m ON m.tenant_id = s.tenant_id AND m.environment = s.environment AND m.import_id = s.import_id AND m.version = p.mapping_version
     LEFT JOIN LATERAL ( SELECT jsonb_agg(x.cell || jsonb_build_object('value', COALESCE(v.new_value, x.cell ->> 'value'::text)) ORDER BY x.col) FILTER (WHERE x.shown OR v.new_value <> ''::text AND v.new_value <> (x.cell ->> 'value'::text)) AS visible,
            jsonb_agg(jsonb_build_object('column', x.col, 'value', COALESCE(v.new_value, x.cell ->> 'value'::text)) ORDER BY x.col) FILTER (WHERE s.planned = 'needs_fixing'::text AND x.problem AND (mapped.item ->> 'field'::text) IS NOT NULL AND (mapped.item ->> 'column'::text) = x.col::text) AS fixable
           FROM ( SELECT f.cell,
                    (f.cell ->> 'column'::text)::integer AS col,
                    true AS shown,
                    (EXISTS ( SELECT
                           FROM jsonb_array_elements(s.content -> 'problems'::text) b(item)
                          WHERE (b.item ->> 'column'::text) = (f.cell ->> 'column'::text) AND ((b.item ->> 'code'::text) <> ALL (ARRAY['malformed_quote'::text, 'shifted_row'::text, 'number_for_word'::text, 'extra_cell'::text])))) AS problem
                   FROM jsonb_array_elements(
                        CASE
                            WHEN s.planned = 'needs_fixing'::text OR s.content ? 'excluded'::text THEN COALESCE(s.content -> 'cells'::text, s.content -> 'effects'::text)
                            ELSE s.content -> 'effects'::text
                        END) f(cell)
                UNION ALL
                 SELECT b.item - 'code'::text,
                    (b.item ->> 'column'::text)::integer AS int4,
                    false,
                    true
                   FROM jsonb_array_elements(s.content -> 'problems'::text) b(item)
                  WHERE (b.item ->> 'code'::text) = 'missing_value'::text AND b.item ? 'value'::text AND NOT (EXISTS ( SELECT
                           FROM jsonb_array_elements(s.content -> 'problems'::text) q(item)
                          WHERE (q.item ->> 'code'::text) = ANY (ARRAY['malformed_quote'::text, 'shifted_row'::text, 'number_for_word'::text, 'extra_cell'::text]))) AND NOT (EXISTS ( SELECT
                           FROM jsonb_array_elements(s.content -> 'cells'::text) f(cell)
                          WHERE (f.cell ->> 'column'::text) = (b.item ->> 'column'::text)))) x
             LEFT JOIN LATERAL jsonb_array_elements(m.columns) mapped(item) ON (mapped.item ->> 'column'::text) = x.col::text
             LEFT JOIN LATERAL ( SELECT e.revision
                   FROM public.imports_migration_plan_edits e
                  WHERE e.tenant_id = s.tenant_id AND e.environment = s.environment AND e.import_id = s.import_id AND e.plan_revision = s.plan_revision AND e.file_id::text = (p.content::jsonb ->> 'sourceRef'::text) AND e.row_number = s.row_number AND e.column_number = x.col
                  ORDER BY e.revision DESC
                 LIMIT 1) recent ON true
             LEFT JOIN public.imports_migration_plan_edit_values v ON v.tenant_id = s.tenant_id AND v.environment = s.environment AND v.import_id = s.import_id AND v.revision = recent.revision AND v.row_number = s.row_number AND v.column_number = x.col
          WHERE (recent.revision IS NULL OR v.revision IS NOT NULL) AND (mapped.item ->> 'refused'::text) IS NULL AND ((mapped.item #>> '{found,doubt}'::text[]) IS NULL OR (mapped.item #> '{rules,override}'::text[]) IS NOT NULL)) c ON true;
GRANT SELECT ON private.import_review_source TO tenant_guard;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_import()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_identity text[] := ARRAY['tenant_id', 'environment', 'id', 'kind', 'created_by', 'created_at'];
  v_after_confirm text[] := ARRAY['status', 'revision', 'updated_at', 'written_count',
    'not_written_count', 'filled_in_count', 'not_filled_in_count', 'kept_outcome_count', 'kept_saved_count',
    'moved_to_kept_count', 'incomplete_count', 'acting_profile_id', 'acting_needs', 'importing_stopped',
    'started_at', 'finished_at', 'handed_out_to', 'writing_token', 'failed_start_token', 'filing_given_up', 'filing_stopped', 'look_up_requested', 'part_saved', 'name', 'file_name',
    'expired_count', 'reviewed_count', 'review_left_out_count'];
  v_resume text[] := ARRAY['status', 'revision', 'finished_at', 'updated_at', 'resumed_by',
    'acting_profile_id', 'acting_assignment_id', 'resume_first_chunk', 'resume_chunk_shift',
    'importing_stopped', 'look_up_requested', 'part_saved', 'filing_given_up', 'filing_stopped',
    'no_result_count', 'partly_saved_count'];
  v_when_finished text[] := ARRAY['name', 'file_name', 'filing_given_up', 'filing_stopped', 'expired_count',
    'reviewed_count', 'review_left_out_count'];
  v_new jsonb;
  v_old jsonb;
  v_planned integer;
  v_planned_at timestamptz;
  v_last integer;
  v_checking integer;
  v_counted boolean := false;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'DELETE' THEN
    IF OLD.confirmed_at IS NOT NULL OR OLD.status = 'discarded' THEN
      RAISE EXCEPTION 'imports_migration_import_is_kept' USING ERRCODE = '23514';
    END IF;

    RETURN OLD;
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' OR NEW.revision <> 1 OR NEW.first_finished_at IS NOT NULL THEN
      RAISE EXCEPTION 'imports_migration_import_starts_as_draft' USING ERRCODE = '23514';
    END IF;

    NEW.plan_started_at := NULL;
    NEW.replaced_counts := NULL;

    RETURN NEW;
  END IF;

  v_new := pg_catalog.to_jsonb(NEW);
  v_old := pg_catalog.to_jsonb(OLD);

  IF OLD.status = 'discarded' OR NEW.first_finished_at IS DISTINCT FROM OLD.first_finished_at THEN
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.status = 'discarded' THEN
    IF current_user = 'tenant_guard' AND OLD.confirmed_at IS NULL
       AND NEW.revision = OLD.revision + 1 AND NEW.updated_at = NEW.discarded_at
       AND v_new - ARRAY['status','revision','updated_at','discarded_at','retention_class']
         = (v_old || '{"file_id":null,"file_name":null,"file_type":null,"file_bytes":null,"file_choice":null,
             "mapping_version":null,"plan_revision":null,"plan_started_at":null,"checking_revision":null,
             "checking_operation_id":null,"checking_profile_id":null,"checking_actor_id":null,
             "checking_assignment_id":null,"checking_started_at":null,"checking_stopped":null}'::jsonb)
           - ARRAY['status','revision','updated_at','discarded_at','retention_class']
       AND EXISTS (
         SELECT FROM public.imports_migration_import_steps AS s
          WHERE s.tenant_id = OLD.tenant_id AND s.environment = OLD.environment AND s.import_id = OLD.id
            AND s.revision = NEW.revision AND s.recorded_at = NEW.discarded_at
            AND s.step IN ('draft_discarded','draft_expired')) THEN
      RETURN NEW;
    END IF;
    RAISE EXCEPTION 'imports_migration_import_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF v_new = v_old THEN
    RETURN NEW;
  END IF;

  -- A resume is authorized by the step just appended by the guarded command.
  -- All original plan, confirmation, handoff and outcome facts stay fixed.
  IF OLD.status = 'needs_attention' AND OLD.importing_stopped IS NOT NULL
     AND NEW.status = 'importing' AND current_user = 'tenant_guard'
     AND NEW.revision = OLD.revision + 1 AND NEW.finished_at IS NULL
     AND NEW.resume_first_chunk > coalesce(OLD.resume_first_chunk, 0)
     AND NEW.acting_assignment_id IS NOT NULL
     AND NEW.no_result_count = 0 AND NEW.partly_saved_count = 0
     AND v_new - v_resume = v_old - v_resume
     AND EXISTS (SELECT FROM public.imports_migration_import_steps AS s
                  WHERE s.tenant_id = OLD.tenant_id AND s.environment = OLD.environment
                    AND s.import_id = OLD.id AND s.revision = NEW.revision
                    AND s.step = 'import_resumed' AND s.actor_id = NEW.resumed_by) THEN
    NEW.resume_partly_saved_count := OLD.partly_saved_count;
    NEW.saved_before_resume := OLD.saved_before_resume OR OLD.part_saved
      OR OLD.written_count + OLD.filled_in_count + OLD.kept_saved_count > 0
      OR tenant_guard.import_saved_part(OLD);
    NEW.first_finished_at := coalesce(OLD.first_finished_at, OLD.finished_at);
    RETURN NEW;
  END IF;

  IF (OLD.status IN ('done', 'needs_attention', 'stopped', 'failed')
      AND v_new - v_when_finished <> v_old - v_when_finished)
     OR NEW.saved_before_resume IS DISTINCT FROM OLD.saved_before_resume
     OR NEW.resume_partly_saved_count IS DISTINCT FROM OLD.resume_partly_saved_count
     OR NEW.revision < OLD.revision
     OR (NEW.handed_out_to > OLD.handed_out_to AND OLD.status <> 'importing')
     OR (NEW.handed_out_to < OLD.handed_out_to
         AND (OLD.status = 'stopping' AND NEW.status <> 'stopping') IS NOT TRUE)
     OR (NEW.writing_token IS NOT NULL AND NEW.writing_token IS DISTINCT FROM OLD.writing_token
         AND (OLD.status <> 'importing' OR NEW.status <> 'importing'))
     OR (OLD.filing_given_up AND (NOT NEW.filing_given_up OR NEW.filing_stopped IS DISTINCT FROM OLD.filing_stopped))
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

  -- The count only follows the rows: up, after the review ended, and to the rows that were left out.
  IF NEW.expired_count <> OLD.expired_count
     AND (NEW.expired_count < OLD.expired_count
          OR NOT tenant_guard.import_review_ended(NEW, pg_catalog.clock_timestamp())
          OR NEW.expired_count <> (
            SELECT pg_catalog.count(*)
              FROM public.imports_migration_held_rows AS h
             WHERE h.tenant_id = NEW.tenant_id
               AND h.environment = NEW.environment
               AND h.import_id = NEW.id
               AND h.plan_revision = NEW.plan_revision
               AND h.state = 'expired'))
  THEN
    RAISE EXCEPTION 'imports_migration_expired_rows_are_miscounted' USING ERRCODE = '23514';
  END IF;

  -- These counts only follow the stored reviews. The command that starts a review asks for its date.
  IF (NEW.reviewed_count, NEW.review_left_out_count)
     IS DISTINCT FROM (OLD.reviewed_count, OLD.review_left_out_count)
     AND (NEW.reviewed_count < OLD.reviewed_count
          OR NEW.review_left_out_count < OLD.review_left_out_count
          OR (NEW.reviewed_count, NEW.review_left_out_count) <> (
            SELECT pg_catalog.count(*), pg_catalog.count(*) FILTER (WHERE r.outcome = 'left_out')
              FROM public.imports_migration_held_reviews AS r
             WHERE r.tenant_id = NEW.tenant_id
               AND r.environment = NEW.environment
               AND r.import_id = NEW.id
               AND r.plan_revision = NEW.plan_revision))
  THEN
    RAISE EXCEPTION 'imports_migration_reviewed_rows_are_miscounted' USING ERRCODE = '23514';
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
         || coalesce((SELECT pg_catalog.jsonb_build_object('replaces', c.people -> 'replaces')
                        FROM public.imports_migration_review_counts AS c
                       WHERE c.tenant_id = OLD.tenant_id AND c.environment = OLD.environment AND c.import_id = OLD.id
                         AND c.plan_revision = OLD.plan_revision AND c.people ? 'replaces'), '{}'::jsonb)
  END;

  -- A corrected cell waits for the next check and moves no row. Only the command
  -- that wrote such an edit at this revision takes the last counts with it.
  IF NEW.plan_revision = OLD.plan_revision AND NEW.confirmed_at IS NULL AND NEW.revision <> OLD.revision
     AND EXISTS (
       SELECT FROM public.imports_migration_plan_edits AS e
        WHERE e.tenant_id = NEW.tenant_id AND e.environment = NEW.environment AND e.import_id = NEW.id
          AND e.plan_revision = NEW.plan_revision AND e.revision = NEW.revision AND e.column_number > 0) THEN
    UPDATE public.imports_migration_review_counts AS c
       SET revision = NEW.revision
     WHERE c.tenant_id = NEW.tenant_id AND c.environment = NEW.environment AND c.import_id = NEW.id
       AND c.plan_revision = NEW.plan_revision AND c.revision = OLD.revision;
    v_counted := FOUND;
  END IF;

  IF NEW.plan_revision IS NULL THEN
    NEW.needs_decision_count := NULL;
    NEW.fill_in_count := NULL;
    NEW.no_change_count := NULL;
    NEW.kept_count := NULL;
    NEW.left_out_count := NULL;
    NEW.held_count := NULL;
    NEW.update_count := NULL;
  ELSIF NEW.plan_revision IS DISTINCT FROM OLD.plan_revision
     OR (NEW.confirmed_at IS NULL AND NEW.revision <> OLD.revision AND NOT v_counted) THEN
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

    -- A group containing a match always goes through the live record query.
    -- Grouping sets also serve the unfiltered request without double counting.
    INSERT INTO public.imports_migration_review_counts AS c
      (tenant_id, environment, import_id, plan_revision, revision, people, groups, retention_class)
    SELECT NEW.tenant_id, NEW.environment, NEW.id, NEW.plan_revision, NEW.revision,
           tenant_guard.count_writable_import_people(NEW, '{}'::text[]),
           coalesce(pg_catalog.jsonb_object_agg(g.label, g.records), '{}'::jsonb), 'run_staging'
      FROM (
        SELECT coalesce(b.planned, '*') AS label,
               CASE WHEN pg_catalog.bool_or(b.matched) THEN 'null'::jsonb
                    ELSE pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'record_id', NULL, 'multiple', b.multiple, 'reason_code', b.reason_code, 'refused_choice', b.refused_choice,
                      'left_out_fields', NULL,
                      'excluded', b.excluded, 'address_from_service', b.from_service,
                      'rows', b.found, 'last_row', b.last_row)) END AS records
          FROM (
            SELECT r.planned, coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false) AS multiple,
                   r.reason_code, r.refused_choice, r.content ? 'excluded' AS excluded,
                   coalesce((r.content ->> 'address_from_service')::boolean, false) AS from_service,
                   pg_catalog.bool_or(r.record_id IS NOT NULL OR r.left_out_fields IS NOT NULL) AS matched,
                   pg_catalog.count(*) AS found, pg_catalog.max(r.row_number) AS last_row
              FROM public.imports_migration_staged_rows AS r
             WHERE r.tenant_id = NEW.tenant_id AND r.environment = NEW.environment
               AND r.import_id = NEW.id AND r.plan_revision = NEW.plan_revision
             GROUP BY GROUPING SETS ((r.planned), ()), coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false),
                      r.reason_code, r.refused_choice,
                      r.content ? 'excluded', coalesce((r.content ->> 'address_from_service')::boolean, false)
          ) AS b
         GROUP BY b.planned
      ) AS g
    ON CONFLICT (tenant_id, environment, import_id) DO UPDATE
       SET plan_revision = excluded.plan_revision, revision = excluded.revision,
           people = excluded.people, groups = excluded.groups;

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
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_records(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_group text, p_outcome text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET jit TO 'off'
 SET enable_sort TO 'off'
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_planned text[];
  v_records jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,
    CASE WHEN 'imports.prepare' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))
         THEN 'imports.prepare' ELSE 'imports.view' END);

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

  IF p_outcome = 'awaiting_resume' THEN
    PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.run');

    IF v_import.status <> 'needs_attention' OR v_import.importing_stopped IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    IF NOT EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
         AND p.import_id = v_import.id AND p.revision = v_import.plan_revision
    ) OR NOT EXISTS (
      SELECT FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
         AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'rows_no_longer_kept');
    END IF;

    -- Both row numbers are primary keys. Read the outcome numbers once:
    -- without statistics a correlated anti-join can scan them for every row.
    -- The plan validates every option against fitted_record_ids. A decision
    -- requires sight of all candidates, even when the choice was Add as new.
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'found', 'tenant_id', v_import.tenant_id,
      'left_out_fields', ARRAY(
        SELECT l.field_key FROM public.imports_migration_left_out_fields AS l
         WHERE l.tenant_id = v_import.tenant_id AND l.environment = v_import.environment
           AND l.import_id = v_import.id AND l.reason_code = 'confirmer_cannot_edit'
         ORDER BY l.field_key),
      'match_ids', ARRAY(
        SELECT pg_catalog.unnest(CASE WHEN s.decision IN ('add_as_new', 'use_match')
                                    THEN coalesce(s.fitted_record_ids, ARRAY[NULL::uuid])
                                    ELSE ARRAY[s.record_id] END)
          FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
           AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
           AND (s.record_id IS NOT NULL OR s.decision IN ('add_as_new', 'use_match'))
           AND (s.planned IN ('new', 'fill_in')
                OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
           AND s.row_number NOT IN (
             SELECT o.row_number FROM public.imports_migration_row_outcomes AS o
              WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
                AND o.import_id = v_import.id)));
  END IF;

  IF v_import.confirmed_at IS NULL AND p_outcome IS NULL AND p_group IS DISTINCT FROM '*' THEN
    SELECT coalesce(c.groups -> coalesce(p_group, '*'), '[]'::jsonb)
      INTO v_records
      FROM public.imports_migration_review_counts AS c
     WHERE c.tenant_id = v_import.tenant_id AND c.environment = v_import.environment
       AND c.import_id = v_import.id AND c.plan_revision = v_import.plan_revision
       AND c.revision = v_import.revision
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_staged_rows AS r
          WHERE r.tenant_id = c.tenant_id AND r.environment = c.environment
            AND r.import_id = c.import_id AND r.plan_revision = c.plan_revision
            AND r.position > v_import.row_count);

    IF v_records IS NOT NULL AND v_records <> 'null'::jsonb THEN
      -- The cache is only used before confirmation, when no row can have expired or been reviewed.
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'found', 'tenant_id', v_import.tenant_id, 'records', (
          SELECT coalesce(pg_catalog.jsonb_agg(r.item || '{"expired":false,"left_out_in_review":false}'::jsonb ORDER BY r.n), '[]'::jsonb)
            FROM pg_catalog.jsonb_array_elements(v_records) WITH ORDINALITY AS r(item, n)));
    END IF;
  END IF;

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept']
                    WHEN p_group = 'left_out' AND v_import.expired_count + v_import.review_left_out_count > 0
                      THEN ARRAY['left_out', 'held']
                    ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id,
               'multiple', r.multiple,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'left_out_fields', r.left_out_fields,
               'excluded', r.excluded,
               'expired', r.expired,
               'left_out_in_review', r.left_out_in_review,
               'address_from_service', r.address_from_service,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false) AS multiple,
                 s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, s.content ? 'excluded' AS excluded, f.address_from_service,
                 coalesce(h.state = 'expired', false) AS expired,
                 review.row_number IS NOT NULL AS left_out_in_review,
                 pg_catalog.count(*) AS found, pg_catalog.max(s.row_number) AS last_row
            -- Each row looks up its result, held state and review by its number, as read_import_review_rows does.
            FROM (
              SELECT s.planned, s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, s.fitted_record_ids,
                     s.content, s.changes, s.row_number
                FROM public.imports_migration_staged_rows AS s
               WHERE s.tenant_id = v_import.tenant_id
                 AND s.environment = v_import.environment
                 AND s.import_id = v_import.id
                 AND s.plan_revision = v_import.plan_revision
                 AND (p_group IS NULL OR s.planned = ANY (v_planned))
               ORDER BY s.row_number OFFSET 0
            ) AS s
            LEFT JOIN LATERAL (
              SELECT o.outcome
                FROM public.imports_migration_row_outcomes AS o
               WHERE v_import.confirmed_at IS NOT NULL
                 AND o.tenant_id = v_import.tenant_id
                 AND o.environment = v_import.environment
                 AND o.import_id = v_import.id
                 AND o.row_number BETWEEN s.row_number AND s.row_number
               ORDER BY o.row_number
               LIMIT 1
            ) AS o ON true
            LEFT JOIN LATERAL (
              SELECT h.state
                FROM public.imports_migration_held_rows AS h
               WHERE v_import.expired_count > 0
                 AND s.planned = 'held'
                 AND h.tenant_id = v_import.tenant_id
                 AND h.environment = v_import.environment
                 AND h.import_id = v_import.id
                 AND h.plan_revision = v_import.plan_revision
                 AND h.row_number BETWEEN s.row_number AND s.row_number
                 AND h.state = 'expired'
               ORDER BY h.row_number
               LIMIT 1
            ) AS h ON true
            LEFT JOIN LATERAL (
              SELECT r.row_number
                FROM public.imports_migration_held_reviews AS r
               WHERE v_import.review_left_out_count > 0
                 AND s.planned = 'held'
                 AND r.tenant_id = v_import.tenant_id
                 AND r.environment = v_import.environment
                 AND r.import_id = v_import.id
                 AND r.plan_revision = v_import.plan_revision
                 AND r.row_number BETWEEN s.row_number AND s.row_number
                 AND r.outcome = 'left_out'
               ORDER BY r.row_number
               LIMIT 1
            ) AS review ON true
           CROSS JOIN LATERAL (
             SELECT coalesce((s.content ->> 'address_from_service')::boolean, false)
           ) AS f (address_from_service)
           WHERE (p_group IS NULL
                  OR CASE WHEN o.outcome = 'kept' THEN 'kept'
                          WHEN h.state = 'expired' OR review.row_number IS NOT NULL THEN 'left_out'
                          ELSE s.planned END = p_group)
             AND (p_outcome IS NULL
                  OR o.outcome = p_outcome
                  OR (p_outcome = 'kept'
                      AND s.planned = 'kept'
                      AND NOT s.changes @> '[{"kept": false}]'::jsonb))
           GROUP BY coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false), s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, f.address_from_service, s.content ? 'excluded',
                    coalesce(h.state = 'expired', false), review.row_number IS NOT NULL
        ) AS r));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_group text, p_reason_code text, p_problem_code text, p_search text, p_outcome text, p_after_row integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
 SET jit TO 'off'
 SET enable_sort TO 'off'
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_planned text[];
  v_doubt boolean;
  v_doubt_from integer;
  v_doubt_to integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,
    CASE WHEN 'imports.prepare' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))
         THEN 'imports.prepare' ELSE 'imports.view' END);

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

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept']
                    WHEN p_group = 'left_out' AND v_import.expired_count + v_import.review_left_out_count > 0
                      THEN ARRAY['left_out', 'held']
                    ELSE ARRAY[p_group] END;

  -- The import keeps how many rows of its last batch may have been saved, not which ones. An unsure
  -- look-up leaves handed_out_to at the end of that batch, a sure one sets it back to the start.
  v_doubt := v_import.finished_at IS NOT NULL
    AND v_import.partly_saved_count + v_import.no_result_count > 0;
  IF v_doubt THEN
    v_doubt_to := coalesce(tenant_guard.import_chunk_size(v_import), 0);
    v_doubt_from := v_import.handed_out_to
      - CASE WHEN tenant_guard.import_unknown_count(v_import) > 0 THEN v_doubt_to ELSE 0 END;
    v_doubt_to := v_doubt_from + v_doubt_to;
  END IF;

  RETURN CASE WHEN p_outcome = 'did_not_come_in' AND p_after_row = 0 THEN
    pg_catalog.jsonb_build_object('complete', (
      SELECT pg_catalog.count(*)
        FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision) = v_import.row_count)
    ELSE '{}'::jsonb END || pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'revision', v_import.revision,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      WITH page AS MATERIALIZED (
          -- The columns that hold the search term, so the caller can leave out
          -- a row that only a column closed to the person matches.
          SELECT row.*, c.visible_cells, c.fixable_cells,
                 CASE WHEN p_search IS NOT NULL THEN (
                   SELECT pg_catalog.jsonb_agg(c.cell -> 'column')
                     FROM pg_catalog.jsonb_array_elements(c.visible_cells) AS c (cell)
                    WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)) END AS found_in
            FROM (
              -- Row by row in the order of the file, so the page ends as soon as it is full. The result, the
              -- held state and the review of a row are looked up by its number. Joins could start at the other
              -- table: a table without statistics looks to PostgreSQL as if the whole import were one row, and
              -- it then compared every row with every result. Every index of the staged rows costs the same for
              -- it, too. With enable_sort off, only the index with the order of ORDER BY can answer, and a
              -- number that is compared with "=" would drop out of that order.
              SELECT s.*, o.outcome, o.outcome_code, o.outcome_left_out, o.added_record_id,
                     h.state = 'expired' AS expired,
                     r.row_number IS NOT NULL AS left_out_in_review,
                     v_doubt AND o.row_number IS NULL
                       AND s."position" > v_doubt_from AND s."position" <= v_doubt_to
                       AND coalesce((s.planned IN ('new', 'fill_in')
                                    OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb)), false) AS unsure
                FROM (
                  SELECT s.*
                    FROM public.imports_migration_staged_rows AS s
                   WHERE s.tenant_id = v_import.tenant_id
                     AND s.environment = v_import.environment
                     AND s.import_id = v_import.id
                     AND s.plan_revision = v_import.plan_revision
                     AND s.row_number > p_after_row
                     AND (p_group IS NULL OR s.planned = ANY (v_planned))
                     AND (p_reason_code IS NULL OR s.reason_code = p_reason_code)
                     AND (p_problem_code IS NULL
                          OR s.content -> 'problems' @> pg_catalog.jsonb_build_array(
                               pg_catalog.jsonb_build_object('code', p_problem_code)))
                   ORDER BY s.row_number OFFSET 0
                ) AS s
                LEFT JOIN LATERAL (
                  SELECT o.row_number, o.outcome, o.reason_code AS outcome_code,
                         o.left_out_fields AS outcome_left_out, o.added_record_id
                    FROM public.imports_migration_row_outcomes AS o
                   WHERE v_import.confirmed_at IS NOT NULL
                     AND o.tenant_id = v_import.tenant_id
                     AND o.environment = v_import.environment
                     AND o.import_id = v_import.id
                     AND o.row_number BETWEEN s.row_number AND s.row_number
                   ORDER BY o.row_number
                   LIMIT 1
                ) AS o ON true
                LEFT JOIN LATERAL (
                  SELECT h.state
                    FROM public.imports_migration_held_rows AS h
                   WHERE v_import.expired_count > 0
                     AND s.planned = 'held'
                     AND h.tenant_id = v_import.tenant_id
                     AND h.environment = v_import.environment
                     AND h.import_id = v_import.id
                     AND h.plan_revision = v_import.plan_revision
                     AND h.row_number BETWEEN s.row_number AND s.row_number
                     AND h.state = 'expired'
                   ORDER BY h.row_number
                   LIMIT 1
                ) AS h ON true
                LEFT JOIN LATERAL (
                  SELECT r.row_number
                    FROM public.imports_migration_held_reviews AS r
                   WHERE v_import.review_left_out_count > 0
                     AND s.planned = 'held'
                     AND r.tenant_id = v_import.tenant_id
                     AND r.environment = v_import.environment
                     AND r.import_id = v_import.id
                     AND r.plan_revision = v_import.plan_revision
                     AND r.row_number BETWEEN s.row_number AND s.row_number
                     AND r.outcome = 'left_out'
                   ORDER BY r.row_number
                   LIMIT 1
                ) AS r ON true
               WHERE (p_group IS NULL
                      OR CASE WHEN o.outcome = 'kept' THEN 'kept'
                              WHEN h.state = 'expired' OR r.row_number IS NOT NULL THEN 'left_out'
                              ELSE s.planned END = p_group)
                 AND (p_outcome IS NULL
                      OR (p_outcome = 'did_not_come_in'
                          AND (o.outcome IN ('not_added', 'not_filled_in')
                               OR s.planned IN ('left_out', 'held')
                               OR (o.row_number IS NULL
                                   AND (s.planned IN ('new', 'fill_in')
                                        OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb)))))
                      OR o.outcome = p_outcome
                      OR (p_outcome = 'kept'
                          AND s.planned = 'kept'
                          AND NOT s.changes @> '[{"kept": false}]'::jsonb))
               ORDER BY s.row_number OFFSET 0
            ) AS row
           CROSS JOIN (SELECT t.plain, t.pattern FROM authz.search_term(p_search) AS t OFFSET 0) AS term
           -- Putting the cells together costs most, so a search first looks at the values as they are stored.
           -- A row with corrected cells is always looked at, because its values stand elsewhere.
           CROSS JOIN LATERAL (
             SELECT s.visible_cells, s.fixable_cells
               FROM private.import_review_source AS s
              WHERE s.tenant_id = v_import.tenant_id
                AND s.environment = v_import.environment
                AND s.import_id = v_import.id
                AND s.plan_revision = v_import.plan_revision
                AND s.row_number BETWEEN row.row_number AND row.row_number
                AND (p_search IS NULL
                     OR EXISTS (
                       SELECT FROM pg_catalog.jsonb_array_elements(
                                     coalesce(row.content -> 'cells', '[]'::jsonb)
                                     || coalesce(row.content -> 'effects', '[]'::jsonb)
                                     || coalesce(row.content -> 'problems', '[]'::jsonb)) AS stored (cell)
                        WHERE authz.search_matches(stored.cell ->> 'value', term.plain, term.pattern))
                     OR EXISTS (
                       SELECT FROM (
                         SELECT FROM public.imports_migration_plan_edits AS e
                          WHERE e.tenant_id = v_import.tenant_id
                            AND e.environment = v_import.environment
                            AND e.import_id = v_import.id
                            AND e.row_number BETWEEN row.row_number AND row.row_number
                          ORDER BY e.row_number
                          LIMIT 1) AS edited))
              ORDER BY s.row_number
              LIMIT 1
           ) AS c
           WHERE p_search IS NULL OR EXISTS (
             SELECT FROM pg_catalog.jsonb_array_elements(c.visible_cells) AS c (cell)
              WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern))
           ORDER BY row.row_number
           LIMIT least(greatest(p_limit, 1), 1000)
        ), households AS MATERIALIZED (
          -- One count for each key on the page, including members outside this result list.
          SELECT keys.household_key, (
              SELECT pg_catalog.count(DISTINCT coalesce(
                       CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
                FROM (
                  SELECT s.planned, s.record_id, s.row_number
                    FROM public.imports_migration_staged_rows AS s
                   WHERE s.tenant_id = v_import.tenant_id
                     AND s.environment = v_import.environment
                     AND s.import_id = v_import.id
                     AND s.plan_revision = v_import.plan_revision
                     AND s.household_key BETWEEN keys.household_key AND keys.household_key
                     AND s.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')
                   ORDER BY s.household_key OFFSET 0) AS h) AS members
            FROM (SELECT DISTINCT household_key FROM page WHERE household_key IS NOT NULL) AS keys
        )
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', CASE WHEN page.outcome = 'kept' THEN 'kept'
                               WHEN page.expired OR page.left_out_in_review THEN 'left_out' ELSE page.planned END,
                 'expired', coalesce(page.expired, false),
                 'left_out_in_review', page.left_out_in_review,
                 'cells', page.visible_cells,
                 'file_cells', coalesce(page.content -> 'file_cells', page.visible_cells),
                 'unsure', page.unsure,
                 'added_record_id', page.added_record_id,
                 'fixable', page.fixable_cells,
                 'found_in', page.found_in,
                 'excluded', page.content ? 'excluded',
                 'problems', page.content -> 'problems',
                 'reason_code', page.reason_code,
                 'record_id', page.record_id,
                 'multiple', coalesce(pg_catalog.cardinality(page.fitted_record_ids) > 1, false),
                 'match_options', coalesce(page.content -> 'match_options', '[]'::jsonb),
                 'matched_by', page.matched_by,
                 'match_planned', page.match_planned,
                 'changes', page.changes,
                 'refused_choice', page.refused_choice,
                 'refused_fields', page.refused_fields,
                 'left_out_fields', CASE WHEN page.outcome IS NULL THEN page.left_out_fields ELSE page.outcome_left_out END,
                 'address_from_service', coalesce((page.content ->> 'address_from_service')::boolean, false),
                 'decision', page.decision,
                 'decision_id', last.revision,
                 'decided_by_viewer', last.actor_id = v_ctx.actor_id,
                 'outcome_code', page.outcome_code,
                 'household_rows', coalesce(households.members, 0))
               ORDER BY page.row_number), '[]'::jsonb)
        FROM page
        LEFT JOIN households ON households.household_key = page.household_key
        LEFT JOIN LATERAL (
          SELECT d.revision, d.actor_id
            FROM public.imports_migration_plan_decisions AS d
           WHERE d.tenant_id = v_import.tenant_id
             AND d.environment = v_import.environment
             AND d.import_id = v_import.id
             AND d.plan_revision = v_import.plan_revision
             AND d.row_number = page.row_number
           ORDER BY d.revision DESC
           LIMIT 1
        ) AS last ON true));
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
  v_needs jsonb;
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

  -- The rows were checked with another row of names or separator than the one that is picked now.
  IF tenant_guard.import_reading_changed(v_import) THEN
    RETURN '{"outcome": "check_out_of_date", "reading_changed": true}'::jsonb;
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
  v_needs := tenant_guard.import_plan_needs(v_content);

  IF (authz.assignment_capabilities(v_ctx.assignment_id) @> ARRAY(
        SELECT n.item ->> 'key' FROM pg_catalog.jsonb_array_elements(v_needs) AS n (item))) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replace_not_held');
  END IF;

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
         acting_needs = v_needs,
         file_sha256 = v_content ->> 'sourceDigest',
         plan_sha256 = v_plan.content_sha256,
         schema_version = v_plan.schema_version,
         profile_id = v_plan.profile_id,
         profile_version = v_plan.profile_version,
         mapped_fields = (
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_build_object('column', c.item -> 'column', 'field',
                      -- Email and source ID may still find people when the checked plan ignores them for writing.
                      CASE WHEN v_content -> 'columnModes' @> pg_catalog.jsonb_build_array(
                             pg_catalog.jsonb_build_object('column', c.item -> 'column', 'mode', 'ignore'))
                           THEN NULL ELSE c.item -> 'field' END)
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

CREATE OR REPLACE FUNCTION tenant_guard.decide_import_review_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_choice text, p_reason_code text, p_rows jsonb, p_seen_decision integer, p_skip_changed boolean)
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
  v_rows integer[];
  v_fit integer[];
  v_pick jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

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

  IF pg_catalog.jsonb_typeof(p_rows -> 0) = 'object' THEN
    IF p_choice <> 'use_match' OR p_skip_changed IS NOT FALSE OR pg_catalog.jsonb_array_length(p_rows) <> 1 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;

    v_rows := ARRAY[(p_rows -> 0 ->> 'row')::integer];
    SELECT m.item INTO v_pick
      FROM public.imports_migration_staged_rows AS s
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s.content -> 'match_options') AS m (item)
     WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
       AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
       AND s.row_number = v_rows[1] AND pg_catalog.cardinality(s.fitted_record_ids) > 1
       AND (m.item ->> 'record_id')::uuid = ANY (s.fitted_record_ids)
       AND m.item ->> 'record_id' = p_rows -> 0 ->> 'record_id';

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
  ELSE
    SELECT pg_catalog.array_agg(g.item::integer)
      INTO v_rows
      FROM pg_catalog.jsonb_array_elements_text(p_rows) AS g (item);
  END IF;

  SELECT coalesce(pg_catalog.array_agg(s.row_number), '{}')
    INTO v_fit
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = ANY (v_rows)
     AND s.reason_code = p_reason_code
     AND (p_choice <> 'use_match' OR (s.record_id IS NOT NULL
          AND (v_pick IS NOT NULL OR pg_catalog.cardinality(s.fitted_record_ids) = 1)))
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
         record_id = coalesce((v_pick ->> 'record_id')::uuid, s.record_id),
         record_revision = coalesce(v_pick ->> 'record_revision', s.record_revision),
         match_planned = coalesce(v_pick ->> 'match_planned', s.match_planned),
         changes = coalesce(v_pick -> 'changes', s.changes),
         planned = CASE p_choice WHEN 'add_as_new' THEN 'new'
                                 WHEN 'leave_out' THEN 'left_out'
                                 ELSE coalesce(v_pick ->> 'match_planned', s.match_planned) END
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
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.count_writable_import_people(p_import public.imports_migration_imports, p_left_out_fields text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
  WITH plan AS MATERIALIZED (
    SELECT tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) - p_left_out_fields AS emails,
           ARRAY(SELECT pg_catalog.jsonb_array_elements_text(
                   tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) - p_left_out_fields)) AS email_keys,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['restriction']) AS restrictions,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_id']) AS households,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_person']) AS seconds,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['source_id']) ?| p_left_out_fields AS lacks_source,
           tenant_guard.import_fields_of_kinds(
             p.content::jsonb, ARRAY['makes_current', 'makes_primary', 'restriction', 'source_id']) AS not_alone,
           p.content::jsonb -> 'requiredFields' AS required,
           NULLIF(p.content::jsonb #> '{use,replace}', '[]'::jsonb) AS replaced
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = p_import.tenant_id
       AND p.environment = p_import.environment
       AND p.import_id = p_import.id
       AND p.revision = p_import.plan_revision
  ), every_row AS MATERIALIZED (
    SELECT r.row_number, r.planned, r.record_id,
           CASE WHEN plan.emails <> '[]'::jsonb THEN (
             -- Printable non-space ASCII survives both normalizations unchanged.
             SELECT CASE WHEN m.raw_email COLLATE "C" ~ '^[!-~]+$' THEN pg_catalog.lower(m.raw_email)
                         ELSE public.normalize_email(private.normalize_safety_text(m.raw_email)) END
               FROM (
                 SELECT CASE WHEN r.planned = 'new' THEN (
                          SELECT e.item ->> 'value'
                            FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') WITH ORDINALITY AS e (item, place)
                           WHERE plan.emails ? (e.item ->> 'field')
                           ORDER BY e.place
                           LIMIT 1)
                        WHEN found.fields ?| plan.email_keys THEN
                          pg_catalog.jsonb_path_query_first(
                            r.changes, '$[*] ? (@.kept == false && @.field == $emails[*])',
                            pg_catalog.jsonb_build_object('emails', plan.emails)) ->> 'result' END AS raw_email
                 OFFSET 0) AS m)
           END AS email,
           CASE WHEN NOT plan.lacks_source THEN r.file_source_id END AS file_source_id,
           (pg_catalog.cardinality(p_left_out_fields) = 0
            -- Most people keep at least one change. That is known sooner than which fields the row names.
            OR (r.planned <> 'new'
                AND NOT coalesce(r.content -> 'restrictions',
                                 tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND coalesce(pg_catalog.jsonb_path_exists(
                      r.changes, '$[*] ? (@.kept == false && !(@.field == $out[*]))',
                      pg_catalog.jsonb_build_object(
                        'out', pg_catalog.to_jsonb(p_left_out_fields)
                               || CASE WHEN family.alone THEN plan.households ELSE '[]'::jsonb END)), false))
            OR NOT pg_catalog.jsonb_path_query_array(r.content, '$.effects[*].field') ?| p_left_out_fields
            OR (r.planned = 'new'
                AND NOT coalesce(r.content -> 'restrictions',
                                 tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND NOT EXISTS (
                      SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                       WHERE e.item ->> 'field' = ANY (p_left_out_fields)
                         AND plan.required ? (e.item ->> 'field'))
                AND (pg_catalog.jsonb_array_length(coalesce(r.content -> 'restrictions',
                       tenant_guard.import_row_restrictions(r.content, plan.restrictions))) > 0
                     OR EXISTS (
                       SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                        WHERE NOT (e.item ->> 'field' = ANY (p_left_out_fields))
                          AND NOT plan.not_alone ? (e.item ->> 'field')
                          AND NOT (family.alone AND plan.households ? (e.item ->> 'field')))))) AS is_writable,
           CASE WHEN plan.replaced IS NOT NULL THEN found.fields END AS replaced_fields
      FROM public.imports_migration_staged_rows AS r
     CROSS JOIN plan
     CROSS JOIN LATERAL (
       -- The changes of a row are long, so they are read once for the address and the replaced fields.
       SELECT CASE WHEN r.planned <> 'new' AND (plan.replaced IS NOT NULL OR plan.emails <> '[]'::jsonb)
                   THEN pg_catalog.jsonb_path_query_array(
                r.changes, '$[*] ? (@.kept == false && (@.replaces == true || @.field == $emails[*])).field',
                pg_catalog.jsonb_build_object('emails', plan.emails)) END AS fields
       OFFSET 0) AS found
     CROSS JOIN LATERAL (
       SELECT r.household_key IS NOT NULL
          AND pg_catalog.cardinality(p_left_out_fields) > 0
          AND NOT EXISTS (
            SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
             WHERE plan.seconds ? (e.item ->> 'field')
               AND NOT (e.item ->> 'field' = ANY (p_left_out_fields)))
          AND NOT EXISTS (
            SELECT FROM public.imports_migration_staged_rows AS h
             WHERE h.tenant_id = r.tenant_id
               AND h.environment = r.environment
               AND h.import_id = r.import_id
               AND h.plan_revision = r.plan_revision
               AND h.household_key = r.household_key
               AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')
               AND h.row_number <> r.row_number
               AND (h.planned = 'new' OR r.planned = 'new' OR h.record_id IS DISTINCT FROM r.record_id))
     ) AS family (alone)
     WHERE r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
       AND r.plan_revision = p_import.plan_revision
       AND (r.planned IN ('new', 'fill_in')
            OR (r.planned = 'kept' AND r.changes @> '[{"kept": false}]'::jsonb))
  ), planned AS MATERIALIZED (
    SELECT e.* FROM every_row AS e WHERE e.is_writable
  ), additions AS (
    -- One person holds an address, and one person is bound to a source ID. So a row adds nobody when an
    -- earlier row added somebody with its address or its ID. With two IDs at one address nobody can tell:
    -- the rules let two people of one file come in, and the address has one holder.
    SELECT f.is_first,
           (f.email IS NOT NULL AND pg_catalog.bool_or(f.is_first) OVER (PARTITION BY f.email)
            AND (f.file_source_id IS NULL OR f.id_of_first IS NULL OR f.file_source_id = f.id_of_first))
           OR (f.file_source_id IS NOT NULL AND pg_catalog.bool_or(f.is_first) OVER (PARTITION BY f.file_source_id)) AS is_known
      FROM (
        SELECT p.email, p.file_source_id,
               pg_catalog.first_value(p.file_source_id) OVER (PARTITION BY p.email ORDER BY p.row_number) AS id_of_first,
               (p.email IS NULL
                OR pg_catalog.row_number() OVER (PARTITION BY p.email ORDER BY p.row_number) = 1)
               AND (p.file_source_id IS NULL
                    OR pg_catalog.row_number() OVER (PARTITION BY p.file_source_id ORDER BY p.row_number) = 1) AS is_first
          FROM planned AS p
         WHERE p.planned = 'new') AS f
  ), replaced AS (
    -- One person and one field are one existing value, also when two rows of the file bring it.
    -- The fields are put together for each person. Most people share one set of fields, so equal sets
    -- are counted first, and each set is taken apart once.
    SELECT pg_catalog.jsonb_object_agg(f.field, coalesce(n.people, 0)) AS counts
      FROM plan
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(plan.replaced) AS f (field)
      LEFT JOIN (
        SELECT e.field, pg_catalog.sum(p.people)::bigint AS people
          FROM (
            SELECT o.of_rows, pg_catalog.count(*) AS people
              FROM (
                SELECT pg_catalog.array_agg(d.replaced_fields) AS of_rows
                  FROM planned AS d
                 WHERE d.replaced_fields <> '[]'::jsonb
                 GROUP BY d.record_id) AS o
             GROUP BY o.of_rows) AS p
         CROSS JOIN LATERAL (
           SELECT DISTINCT k.field
             FROM pg_catalog.unnest(p.of_rows) AS r (fields)
            CROSS JOIN LATERAL pg_catalog.jsonb_array_elements_text(r.fields) AS k (field)) AS e
         GROUP BY e.field) AS n ON n.field = f.field
     WHERE NOT (f.field = ANY (p_left_out_fields))
  )
  SELECT pg_catalog.jsonb_build_object(
    'not_writable', (SELECT pg_catalog.count(*) FROM every_row AS e WHERE NOT e.is_writable))
    || CASE WHEN EXISTS (
         SELECT FROM planned AS d
          WHERE d.file_source_id IS NOT NULL
          GROUP BY d.file_source_id
         HAVING pg_catalog.count(DISTINCT CASE WHEN d.planned = 'new' THEN 'new' ELSE d.record_id::text END) > 1)
       THEN '{"source_conflict":true,"new":0,"updates":0}'::jsonb
       ELSE pg_catalog.jsonb_build_object(
         'new', (SELECT pg_catalog.count(*) FROM additions AS a WHERE a.is_first),
         'updates', (SELECT pg_catalog.count(DISTINCT d.record_id) FROM planned AS d WHERE d.planned <> 'new'))
         -- No number when it depends on more than the order of the rows: an address that a known person
         -- gets as well, or a row that repeats one which may not come in itself.
         || CASE WHEN EXISTS (SELECT FROM additions AS a WHERE NOT a.is_first AND NOT a.is_known)
              OR EXISTS (
                SELECT FROM planned AS d
                 WHERE d.email IS NOT NULL
                 GROUP BY d.email
                HAVING pg_catalog.bool_or(d.planned <> 'new')
                   AND pg_catalog.count(DISTINCT CASE WHEN d.planned = 'new' THEN 'new' ELSE d.record_id::text END) > 1)
            THEN '{"uncertain":true}'::jsonb ELSE '{}'::jsonb END
       END
    || coalesce((
         SELECT pg_catalog.jsonb_build_object('replaces', coalesce(r.counts, '{}'::jsonb))
           FROM plan
          CROSS JOIN replaced AS r
          WHERE plan.replaced IS NOT NULL), '{}'::jsonb);
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk_sources(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_kind text;
  v_held record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_import public.imports_migration_imports%ROWTYPE;
  v_from bigint;
  v_sources_left_out text[];
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  SELECT r.subject_type
    INTO v_kind
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id;

  IF v_kind = 'import_plan' THEN
    v_held := tenant_guard.hold_import_plan(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  ELSE
    v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  END IF;

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  v_sources_left_out := ARRAY(
    SELECT l.field_key
      FROM public.imports_migration_left_out_fields AS l
      JOIN public.imports_migration_plan_revisions AS p
        ON p.tenant_id = l.tenant_id
       AND p.environment = l.environment
       AND p.import_id = l.import_id
       AND p.revision = v_import.plan_revision
     CROSS JOIN pg_catalog.jsonb_array_elements(p.content::jsonb #> '{use,fields}') AS f (item)
     WHERE l.tenant_id = v_import.tenant_id
       AND l.environment = v_import.environment
       AND l.import_id = v_import.id
       AND f.item ->> 'key' = l.field_key
       AND f.item ->> 'kind' = 'source_id'
       AND (l.reason_code = 'confirmer_cannot_edit'
            OR l.run_revision = tenant_guard.import_run_revision(v_import)));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'namespace', (
      SELECT pg_catalog.jsonb_build_object(
               'id', n.id, 'tenant_id', n.tenant_id, 'environment', n.environment,
               'source_system', n.source_system, 'installation', n.installation, 'mode', n.mode)
        FROM public.imports_migration_source_namespaces AS n
       WHERE n.tenant_id = v_import.tenant_id
         AND n.environment = v_import.environment
         AND n.id = v_import.source_namespace_id),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number,
                 'source_id', CASE WHEN pg_catalog.cardinality(v_sources_left_out) = 0 OR NOT EXISTS (
                    SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
                     WHERE e.item ->> 'field' = ANY (v_sources_left_out))
                   THEN s.file_source_id END,
                 'separate_from', CASE WHEN s.decision = 'add_as_new' THEN s.fitted_record_ids END,
                 'chosen', coalesce(s.decision = 'use_match' AND s.reason_code <> 'address_from_service', false))
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE v_kind = 'import' AND v_import.finished_at IS NULL
         AND NOT s.omitted_at_confirmation
         AND s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= v_from + v_lease.chunk_size
         AND (s.planned IN ('new', 'fill_in')
              OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
         AND NOT EXISTS (
           SELECT FROM public.imports_migration_row_outcomes AS o
            WHERE o.tenant_id = s.tenant_id
              AND o.environment = s.environment
              AND o.import_id = s.import_id
              AND o.row_number = s.row_number)));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_import_outcomes(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_outcomes jsonb)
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
  v_planned integer;
  v_new record;
  v_open bigint;
  v_left bigint;
  v_lost boolean;
  v_chunk_rows integer[];
  v_chunk jsonb;
  v_proven boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome NOT IN ('held', 'authority_lost') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  -- What was written exists, so that is recorded also without the right. A refused row
  -- then stays undecided: whoever resumes gets it decided again under their own right.
  v_lost := v_held.outcome = 'authority_lost'
    OR (v_import.status = 'stopping' AND v_import.importing_stopped = 'authority_lost');
  v_lease := v_held.lease;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  IF v_held.outcome = 'authority_lost' AND v_import.status <> 'stopping' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  -- After the last outcomes are stored the worker can still owe the chunk its completion. Then it
  -- sends no outcome and hears the counts.
  IF v_import.status NOT IN ('importing', 'stopping')
     AND (v_import.finished_at IS NULL OR p_outcomes IS DISTINCT FROM '[]'::jsonb) THEN
    RAISE EXCEPTION 'imports: the import is not importing' USING ERRCODE = '22023';
  END IF;

  IF pg_catalog.jsonb_typeof(p_outcomes) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the outcomes are not a list' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_planned
    FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer, outcome text, reason_code text, added_record_id uuid)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = g.row_number
     AND (NOT s.omitted_at_confirmation OR (
          g.outcome IN ('not_added', 'not_filled_in') AND g.reason_code = 'changed_since_check'
          AND g.added_record_id IS NULL))
     AND CASE s.planned
           WHEN 'new' THEN g.outcome IN ('added', 'not_added')
           WHEN 'fill_in' THEN g.outcome IN ('filled_in', 'not_filled_in', 'kept')
           WHEN 'kept' THEN g.outcome IN ('not_filled_in', 'kept') AND s.changes @> '[{"kept": false}]'::jsonb
           ELSE false END
     AND s.position > v_from
     AND s.position <= LEAST(v_from + v_lease.chunk_size, v_import.handed_out_to);

  IF v_planned <> pg_catalog.jsonb_array_length(p_outcomes) THEN
    RAISE EXCEPTION 'imports: a row is not in this chunk of the plan' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (outcome text, left_out_fields jsonb)
     WHERE g.left_out_fields IS NOT NULL
       AND (g.outcome = 'added' AND g.left_out_fields = '["email"]'::jsonb) IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: only an added row names what it left out' USING ERRCODE = '22023';
  END IF;

  -- The worker says only that it changed the matched person. Which person that is comes from the plan.
  IF EXISTS (
    SELECT
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, saved_with_kept boolean, changed boolean)
      JOIN public.imports_migration_staged_rows AS s
        ON s.tenant_id = v_import.tenant_id
       AND s.environment = v_import.environment
       AND s.import_id = v_import.id
       AND s.plan_revision = v_import.plan_revision
       AND s.row_number = g.row_number
     WHERE g.changed
       AND (s.planned <> 'new'
            AND s.record_id IS NOT NULL
            AND (g.outcome = 'filled_in'
                 OR (g.outcome = 'kept' AND g.saved_with_kept)
                 OR (g.outcome = 'not_filled_in'
                     AND g.reason_code IN ('restriction_partly_saved', 'row_unfinished')))) IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: this row changed no matched person' USING ERRCODE = '22023';
  END IF;

  -- hold_import locks the import, which the command that adds a person reads FOR SHARE. So the receipt
  -- of a person whose answer got lost is visible here, and the row is never stored as not added.
  WITH recorded AS (
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, saved_with_kept,
      left_out_fields, chunk_key, changed_record_id, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id, g.row_number,
           CASE WHEN r.party_id IS NOT NULL THEN 'added' ELSE g.outcome END,
           CASE WHEN r.party_id IS NOT NULL AND (g.outcome = 'not_added' OR r.party_id IS DISTINCT FROM g.added_record_id)
                THEN 'row_unfinished' ELSE g.reason_code END,
           coalesce(r.party_id, g.added_record_id), coalesce(g.saved_with_kept, false),
           CASE WHEN r.party_id IS NULL THEN g.left_out_fields
                WHEN EXISTS (
                  SELECT FROM public.crm_shared_mailboxes AS m
                   WHERE m.tenant_id = r.tenant_id
                     AND m.party_id = r.party_id
                     AND m.identity = r.identity) THEN '["email"]'::jsonb END,
           v_lease.chunk_key + coalesce(v_import.resume_chunk_shift, 0),
           CASE WHEN g.outcome = 'filled_in' OR (g.changed AND g.outcome IN ('kept', 'not_filled_in'))
                THEN s.record_id END,
           'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid, saved_with_kept boolean,
                   left_out_fields jsonb, changed boolean)
      JOIN public.imports_migration_staged_rows AS s
        ON s.tenant_id = v_import.tenant_id
       AND s.environment = v_import.environment
       AND s.import_id = v_import.id
       AND s.plan_revision = v_import.plan_revision
       AND s.row_number = g.row_number
      LEFT JOIN public.crm_person_receipts AS r
        ON g.outcome IN ('added', 'not_added')
       AND r.tenant_id = v_import.tenant_id
       AND r.identity = 'import/' || v_import.id::text || '/row/' || g.row_number::text
       AND r.erased_at IS NULL
     WHERE NOT v_lost OR g.outcome NOT IN ('not_added', 'not_filled_in') OR r.party_id IS NOT NULL
    ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING
    RETURNING row_number, outcome, reason_code, saved_with_kept
  )
  SELECT pg_catalog.count(*) AS found,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'added') AS added,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_added') AS not_added,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'filled_in') AS filled_in,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_filled_in') AS not_filled_in,
         pg_catalog.count(*) FILTER (WHERE r.outcome = 'kept') AS kept,
         pg_catalog.count(*) FILTER (WHERE r.saved_with_kept) AS kept_saved,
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
           kept_saved_count = i.kept_saved_count + v_new.kept_saved,
           moved_to_kept_count = i.moved_to_kept_count + v_new.moved,
           incomplete_count = i.incomplete_count + v_new.incomplete,
           status = CASE WHEN v_open > 0 THEN i.status
                         WHEN v_left = 0 THEN 'done'
                         ELSE 'needs_attention' END,
           finished_at = CASE WHEN v_open > 0 THEN NULL ELSE pg_catalog.clock_timestamp() END,
           importing_stopped = CASE WHEN v_open > 0 THEN i.importing_stopped END,
           writing_token = CASE WHEN v_open > 0 THEN i.writing_token END,
           revision = i.revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;

    IF v_import.status NOT IN ('importing', 'stopping') THEN
      PERFORM tenant_guard.request_next_import(v_import.tenant_id);
    END IF;
  END IF;

  -- The plan has every position, also of a row that needs no write. While the whole range is there its
  -- index finds the rows of this chunk.
  v_chunk_rows := ARRAY(
    SELECT s.row_number
      FROM public.imports_migration_staged_rows AS s
     WHERE s.tenant_id = v_import.tenant_id
       AND s.environment = v_import.environment
       AND s.import_id = v_import.id
       AND s.plan_revision = v_import.plan_revision
       AND s.position > v_from
       AND s.position <= v_from + v_lease.chunk_size);

  IF pg_catalog.cardinality(v_chunk_rows) <> greatest(0, least(v_lease.chunk_size, v_import.row_count - v_from)) THEN
    -- The sweep took the plan, or a part of it. The chunk key of each outcome is left. One outcome
    -- without a key, or one that is missing, makes every count a guess.
    SELECT coalesce(pg_catalog.array_agg(o.row_number) FILTER (WHERE o.chunk_key = v_lease.chunk_key + coalesce(v_import.resume_chunk_shift, 0)), '{}'),
           pg_catalog.count(o.chunk_key) = pg_catalog.count(*)
             AND pg_catalog.count(*) = v_import.written_count + v_import.not_written_count
               + v_import.filled_in_count + v_import.not_filled_in_count + v_import.kept_outcome_count
      INTO v_chunk_rows, v_proven
      FROM public.imports_migration_row_outcomes AS o
     WHERE o.tenant_id = v_import.tenant_id
       AND o.environment = v_import.environment
       AND o.import_id = v_import.id;

    IF v_proven IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: incomplete chunk evidence' USING ERRCODE = '55000';
    END IF;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'added', pg_catalog.count(*) FILTER (WHERE o.outcome = 'added'),
           'not_added', pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_added'),
           'filled_in', pg_catalog.count(*) FILTER (WHERE o.outcome = 'filled_in'),
           'not_filled_in', pg_catalog.count(*) FILTER (WHERE o.outcome = 'not_filled_in'),
           'kept', pg_catalog.count(*) FILTER (WHERE o.outcome = 'kept'))
    INTO v_chunk
    FROM public.imports_migration_row_outcomes AS o
   WHERE o.tenant_id = v_import.tenant_id
     AND o.environment = v_import.environment
     AND o.import_id = v_import.id
     AND o.row_number = ANY (v_chunk_rows)
     AND (v_import.resume_first_chunk IS NULL OR o.chunk_key = v_lease.chunk_key + v_import.resume_chunk_shift);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'tenant_id', v_import.tenant_id,
    'status', v_import.status,
    'chunk_counts', v_chunk,
    'written_count', v_import.written_count,
    'not_written_count', v_import.not_written_count);
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.unfiled_import_rows(p_import public.imports_migration_imports)
RETURNS SETOF integer
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT s.row_number
    FROM public.imports_migration_staged_rows AS s
    JOIN public.imports_migration_row_outcomes AS o
      ON o.tenant_id = s.tenant_id AND o.environment = s.environment
     AND o.import_id = s.import_id AND o.row_number = s.row_number
   WHERE s.tenant_id = p_import.tenant_id AND s.environment = p_import.environment
     AND s.import_id = p_import.id AND s.plan_revision = p_import.plan_revision
     AND s.planned = 'new' AND s.reason_code IS NOT NULL
     AND o.outcome = 'added'
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_duplicates AS d
        WHERE d.tenant_id = s.tenant_id AND d.environment = s.environment
          AND d.import_id = s.import_id AND d.row_number = s.row_number);
$$;

CREATE OR REPLACE FUNCTION tenant_guard.import_still_files_duplicates(p_tenant_id uuid, p_import_id uuid DEFAULT NULL::uuid)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH active AS MATERIALIZED (
    SELECT CASE WHEN pg_catalog.pg_input_is_valid(r.subject_id, 'uuid')
                THEN r.subject_id::uuid END AS import_id,
           r.context ->> 'planRevision' AS plan_revision,
           (r.context ->> 'chunk')::integer AS chunk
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
       AND a.chunk >= coalesce(i.resume_first_chunk, 1)
      JOIN public.imports_migration_staged_rows AS s
        ON s.tenant_id = i.tenant_id AND s.environment = i.environment
       AND s.import_id = i.id AND s.plan_revision = i.plan_revision
      JOIN public.imports_migration_row_outcomes AS o
        ON o.tenant_id = s.tenant_id AND o.environment = s.environment
       AND o.import_id = s.import_id AND o.row_number = s.row_number
     WHERE i.status IN ('done', 'needs_attention', 'stopped', 'failed')
       AND i.importing_stopped IS DISTINCT FROM 'authority_lost'
       AND NOT i.filing_given_up
       AND s.planned = 'new' AND s.reason_code IS NOT NULL
       AND o.outcome = 'added'
       AND NOT EXISTS (
         SELECT FROM public.imports_migration_row_duplicates AS d
          WHERE d.tenant_id = s.tenant_id AND d.environment = s.environment
            AND d.import_id = s.import_id AND d.row_number = s.row_number));
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_unfiled_duplicates(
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
  v_found jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;

  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'row', due.row_number, 'added_record_id', due.added_record_id,
             'matched_id', due.record_id, 'reason_code', due.reason_code)
           ORDER BY due.row_number), '[]'::jsonb)
    INTO v_found
    FROM (
          SELECT s.row_number, s.record_id, s.reason_code, (
                   SELECT o.added_record_id
                     FROM public.imports_migration_row_outcomes AS o
                    WHERE o.tenant_id = s.tenant_id
                      AND o.environment = s.environment
                      AND o.import_id = s.import_id
                      AND o.row_number = s.row_number
                    LIMIT 1) AS added_record_id
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.planned = 'new'
             AND s.reason_code IS NOT NULL
             AND (SELECT o.outcome
                    FROM public.imports_migration_row_outcomes AS o
                   WHERE o.tenant_id = s.tenant_id
                     AND o.environment = s.environment
                     AND o.import_id = s.import_id
                     AND o.row_number = s.row_number
                   LIMIT 1) = 'added'
             AND (SELECT d.row_number
                    FROM public.imports_migration_row_duplicates AS d
                   WHERE d.tenant_id = s.tenant_id
                     AND d.environment = s.environment
                     AND d.import_id = s.import_id
                     AND d.row_number = s.row_number
                   LIMIT 1) IS NULL
           ORDER BY s.row_number
           LIMIT v_lease.chunk_size + 1
         ) AS due;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'more', pg_catalog.jsonb_array_length(v_found) > v_lease.chunk_size,
    'rows', CASE WHEN pg_catalog.jsonb_array_length(v_found) > v_lease.chunk_size
                 THEN v_found - v_lease.chunk_size ELSE v_found END);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.record_import_duplicates(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_duplicates jsonb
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
  v_known integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  IF v_held.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_import := v_held.import;

  IF pg_catalog.jsonb_typeof(p_duplicates) IS DISTINCT FROM 'array' THEN
    RAISE EXCEPTION 'imports: the duplicates are not a list' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.count(*)
    INTO v_known
    FROM pg_catalog.jsonb_to_recordset(p_duplicates) AS g (row_number integer)
    JOIN public.imports_migration_staged_rows AS s
      ON s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = g.row_number
     AND s.planned = 'new'
     AND s.reason_code IS NOT NULL
    JOIN public.imports_migration_row_outcomes AS o
      ON o.tenant_id = s.tenant_id
     AND o.environment = s.environment
     AND o.import_id = s.import_id
     AND o.row_number = s.row_number
     AND o.outcome = 'added';

  IF v_known <> pg_catalog.jsonb_array_length(p_duplicates) THEN
    RAISE EXCEPTION 'imports: a row has no possible duplicate to file' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_row_duplicates (
    tenant_id, environment, import_id, row_number, duplicate_id, duplicate_kind, other_record_id, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id,
         g.row_number, g.duplicate_id, g.duplicate_kind, g.other_record_id, 'run_evidence'
    FROM pg_catalog.jsonb_to_recordset(p_duplicates)
           AS g (row_number integer, duplicate_id uuid, duplicate_kind text, other_record_id uuid)
  ON CONFLICT (tenant_id, environment, import_id, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', v_import.tenant_id);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_duplicates(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_rows jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_filing boolean;
  v_unfinished boolean;
  v_import public.imports_migration_imports%ROWTYPE;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx,
    CASE WHEN 'imports.prepare' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))
         THEN 'imports.prepare' ELSE 'imports.view' END);

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = v_ctx.tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  v_filing := v_import.finished_at IS NOT NULL AND tenant_guard.import_still_files_duplicates(p_tenant_id, p_import_id);
  v_unfinished := v_import.finished_at IS NOT NULL AND NOT v_filing
    AND EXISTS (SELECT FROM tenant_guard.unfiled_import_rows(v_import));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'plan_revision', v_import.plan_revision,
    'waiting', v_filing,
    'unfinished', v_unfinished,
    'filing_stopped', v_import.filing_stopped,
    'unfiled', CASE WHEN v_unfinished AND pg_catalog.jsonb_array_length(p_rows) > 0 THEN (
      SELECT coalesce(pg_catalog.jsonb_agg(u.row_number ORDER BY u.row_number), '[]'::jsonb)
        FROM tenant_guard.unfiled_import_rows(v_import) AS u(row_number)
       WHERE u.row_number IN (SELECT w.value::integer FROM pg_catalog.jsonb_array_elements_text(p_rows) AS w(value))
    ) ELSE '[]'::jsonb END,
    'fitted', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('row', s.row_number, 'record_ids', s.fitted_record_ids)
               ORDER BY s.row_number), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements_text(p_rows) AS wanted (value)
        JOIN public.imports_migration_staged_rows AS s
          ON s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.row_number = wanted.value::integer
       WHERE s.fitted_record_ids IS NOT NULL),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', d.row_number, 'added_record_id', o.added_record_id,
                 'duplicate_id', d.duplicate_id, 'duplicate_kind', d.duplicate_kind,
                 'other_record_id', d.other_record_id)
               ORDER BY d.row_number), '[]'::jsonb)
        FROM public.imports_migration_row_duplicates AS d
        JOIN public.imports_migration_row_outcomes AS o
          ON o.tenant_id = d.tenant_id
         AND o.environment = d.environment
         AND o.import_id = d.import_id
         AND o.row_number = d.row_number
       WHERE d.tenant_id = v_import.tenant_id
         AND d.environment = v_import.environment
         AND d.import_id = v_import.id
         AND d.row_number IN (SELECT wanted.value::integer FROM pg_catalog.jsonb_array_elements_text(p_rows) AS wanted)
         AND d.duplicate_id IS NOT NULL));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.import_duplicate_pairs(public.imports_migration_imports);

DROP FUNCTION public.decide_import_address_holder(uuid, uuid, uuid, uuid, integer, integer, integer);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.decide_import_address_holder(uuid, uuid, uuid, uuid, uuid, integer, integer, integer);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.import_peer_records(uuid, text, uuid, integer, text, integer);

DROP FUNCTION tenant_guard.link_address_slice(uuid, text, uuid, integer, integer, text, text, integer, uuid);

DROP FUNCTION private.analyze_import_rows_once();

DROP FUNCTION tenant_guard.keep_address_holders(uuid, text, uuid, integer, integer, text[], integer, uuid);

DROP FUNCTION tenant_guard.set_address_roles(uuid, text, uuid, integer, text[], integer, boolean);

DROP FUNCTION tenant_guard.address_people(uuid, text, uuid, integer, text[]);

DROP FUNCTION tenant_guard.relate_address_rows(uuid, text, uuid, integer, text[]);

DROP FUNCTION tenant_guard.relate_source_rows(uuid, text, uuid, integer, integer[]);

DROP FUNCTION tenant_guard.import_row_wants_address(text, jsonb, jsonb, text);

DROP FUNCTION tenant_guard.import_row_own_group(public.imports_migration_staged_rows);

DROP FUNCTION private.import_address_key(text);

REVOKE EXECUTE ON FUNCTION private.crm_first_name_agrees(text, text, text, text) FROM tenant_guard;

DELETE FROM public.field_policies
 WHERE record_type = 'imports_migration_staged_rows' AND field_key = ANY (ARRAY['address_key', 'address_claims', 'address_role', 'address_basis', 'address_revision', 'related_row', 'relation']);

ALTER TABLE public.imports_migration_plan_decisions
  DROP CONSTRAINT imports_migration_plan_decisions_choice_check,
  ADD CONSTRAINT imports_migration_plan_decisions_choice_check CHECK (choice IN ('add_as_new', 'use_match', 'leave_out'));

DROP INDEX public.imports_migration_staged_rows_address_idx, public.imports_migration_staged_rows_source_idx;

ALTER TABLE public.imports_migration_staged_rows
  DROP CONSTRAINT imports_migration_staged_rows_group_check,
  ADD CONSTRAINT imports_migration_staged_rows_group_check CHECK (
CASE
    WHEN (reason_code IS NOT NULL) THEN
    CASE planned
        WHEN 'needs_decision'::text THEN (decision IS NULL)
        WHEN 'new'::text THEN (NOT (decision IS DISTINCT FROM 'add_as_new'::text))
        WHEN 'left_out'::text THEN (NOT (decision IS DISTINCT FROM 'leave_out'::text))
        ELSE ((NOT (decision IS DISTINCT FROM 'use_match'::text)) AND (NOT (planned IS DISTINCT FROM match_planned)))
    END
    WHEN (decision IS NOT NULL) THEN false
    WHEN (planned = ANY (ARRAY['fill_in'::text, 'no_change'::text, 'kept'::text])) THEN ((matched_by IS NOT NULL) AND (NOT (planned IS DISTINCT FROM match_planned)))
    ELSE ((planned = ANY (ARRAY['checking'::text, 'needs_fixing'::text, 'new'::text, 'left_out'::text, 'held'::text])) AND (record_id IS NULL))
END),
  DROP CONSTRAINT imports_migration_staged_rows_address_check,
  DROP CONSTRAINT imports_migration_staged_rows_relation_check,
  DROP COLUMN address_key,
  DROP COLUMN address_claims,
  DROP COLUMN address_role,
  DROP COLUMN address_basis,
  DROP COLUMN address_revision,
  DROP COLUMN related_row,
  DROP COLUMN relation;

COMMIT;
