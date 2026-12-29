-- Only before the first correction or exclusion. Preserve all recorded edits.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';
LOCK TABLE public.imports_migration_plan_edits IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_plan_edits) THEN
    RAISE EXCEPTION 'import_edits_are_kept';
  END IF;
END;
$$;
DROP FUNCTION public.edit_import_problem_rows(uuid, uuid, uuid, uuid, integer, integer, text, jsonb);
DROP FUNCTION public.read_import_cell_edits(uuid, bigint, integer, integer);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.edit_import_problem_rows(uuid, uuid, uuid, uuid, uuid, integer, integer, text, jsonb);
DROP FUNCTION tenant_guard.read_import_cell_edits(uuid, uuid, bigint, integer, integer);
CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_group text, p_reason_code text, p_problem_code text, p_search text, p_outcome text, p_after_row integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_planned text[];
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

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept'] ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', CASE page.outcome WHEN 'kept' THEN 'kept' ELSE page.planned END,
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
                 'address_from_service', coalesce((page.content ->> 'address_from_service')::boolean, false),
                 'decision', page.decision,
                 'decision_id', last.revision,
                 'decided_by_viewer', last.actor_id = v_ctx.actor_id,
                 'outcome_code', page.outcome_code,
                 'household_rows', CASE WHEN page.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(DISTINCT coalesce(
                                              CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = page.tenant_id
                                        AND h.environment = page.environment
                                        AND h.import_id = page.import_id
                                        AND h.plan_revision = page.plan_revision
                                        AND h.household_key = page.household_key
                                        AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')) END)
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          SELECT s.*, o.outcome, o.reason_code AS outcome_code
            FROM public.imports_migration_staged_rows AS s
           CROSS JOIN (SELECT t.plain, t.pattern FROM authz.search_term(p_search) AS t OFFSET 0) AS term
            LEFT JOIN public.imports_migration_row_outcomes AS o
              ON o.tenant_id = s.tenant_id
             AND o.environment = s.environment
             AND o.import_id = s.import_id
             AND o.row_number = s.row_number
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL
                  OR (s.planned = ANY (v_planned)
                      AND CASE o.outcome WHEN 'kept' THEN 'kept' ELSE s.planned END = p_group))
             AND s.row_number > p_after_row
             AND (p_reason_code IS NULL OR s.reason_code = p_reason_code)
             AND (p_problem_code IS NULL
                  OR s.content -> 'problems' @> pg_catalog.jsonb_build_array(
                       pg_catalog.jsonb_build_object('code', p_problem_code)))
             AND (p_search IS NULL OR EXISTS (
               SELECT FROM pg_catalog.jsonb_array_elements(coalesce(
                        CASE s.planned WHEN 'needs_fixing' THEN s.content -> 'cells'
                                       ELSE s.content -> 'effects' END, '[]'::jsonb)) AS c (cell)
                WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)))
             AND (p_outcome IS NULL
                  OR o.outcome = p_outcome
                  OR (p_outcome = 'kept'
                      AND s.planned = 'kept'
                      AND NOT s.changes @> '[{"kept": false}]'::jsonb))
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
        ) AS last ON true));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_records(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_group text, p_outcome text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_planned text[];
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

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept'] ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'address_from_service', r.address_from_service,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT s.record_id, s.reason_code, s.refused_choice, f.address_from_service,
                 pg_catalog.count(*) AS found, pg_catalog.max(s.row_number) AS last_row
            FROM public.imports_migration_staged_rows AS s
            LEFT JOIN public.imports_migration_row_outcomes AS o
              ON o.tenant_id = s.tenant_id
             AND o.environment = s.environment
             AND o.import_id = s.import_id
             AND o.row_number = s.row_number
           CROSS JOIN LATERAL (
             SELECT coalesce((s.content ->> 'address_from_service')::boolean, false)
           ) AS f (address_from_service)
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL
                  OR (s.planned = ANY (v_planned)
                      AND CASE o.outcome WHEN 'kept' THEN 'kept' ELSE s.planned END = p_group))
             AND (p_outcome IS NULL
                  OR o.outcome = p_outcome
                  OR (p_outcome = 'kept'
                      AND s.planned = 'kept'
                      AND NOT s.changes @> '[{"kept": false}]'::jsonb))
           GROUP BY s.record_id, s.reason_code, s.refused_choice, f.address_from_service
        ) AS r));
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
    file_source_id, content_key, household_key, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
         (r.item #>> '{content,ordinal}')::integer, p_first_position + r.place::integer - 1,
         CASE r.item #>> '{content,disposition}' WHEN 'proposed' THEN 'checking' ELSE 'needs_fixing' END,
         r.item -> 'content', r.item ->> 'source_id', r.item ->> 'content_key',
         r.item ->> 'household_key', 'run_staging'
    FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r (item, place)
  ON CONFLICT (tenant_id, environment, import_id, plan_revision, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'staged', 'tenant_id', v_import.tenant_id);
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

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  WITH given AS (
    SELECT g.*,
           CASE WHEN g.fitted_record_ids IS NOT NULL
                THEN ARRAY(SELECT DISTINCT f.id FROM pg_catalog.unnest(g.fitted_record_ids) AS f (id) ORDER BY f.id)
           END AS fitted
      FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
             row_number integer, planned text, reason_code text, record_id uuid, record_revision text,
             fitted_record_ids uuid[], matched_by text, match_planned text, changes jsonb, refused_choice text,
             refused_fields jsonb, problems jsonb)
  ), asked AS (
    SELECT g.row_number, s.content_key, g.reason_code, g.record_id, g.record_revision, g.fitted, g.refused_choice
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
      FROM (SELECT DISTINCT a.content_key, a.reason_code, a.record_id, a.record_revision, a.fitted,
                              a.refused_choice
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
          AND e.fitted_record_ids = q.fitted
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
       AND a.fitted = r.fitted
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
           fitted_record_ids = g.fitted,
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
CREATE OR REPLACE FUNCTION tenant_guard.read_data_import(p_tenant_id uuid, p_import_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_data_import_columns(p_tenant_id uuid, p_operation_id uuid, p_import_id uuid, p_expected_revision integer, p_header_row integer, p_separator text, p_text_encoding text, p_columns jsonb, p_confirmed boolean, p_source_namespace_id uuid)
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
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_import_sweep_artifact(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_source text, p_artifact_id uuid, p_piece integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  PERFORM tenant_guard.lock_legal_holds(p_tenant_id, false);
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
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_export_audit(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_action text, p_resource_type text, p_resource_id text, p_details jsonb, p_ip_address text, p_user_agent text)
 RETURNS uuid
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_capability TEXT;
  v_tenant_status TEXT;
  v_member RECORD;
  v_member_found BOOLEAN;
  v_id UUID;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_capability := CASE p_action
    WHEN 'crm_export_created' THEN 'admin.reports.view'
    WHEN 'support_report_exported' THEN 'admin.dashboard.access'
    WHEN 'receipt_file_downloaded' THEN 'admin.gifts.manage'
  END;
  IF v_capability IS NULL
     OR pg_catalog.btrim(COALESCE(p_resource_type, '')) = ''
     OR (p_details IS NOT NULL AND pg_catalog.jsonb_typeof(p_details) <> 'object') THEN
    RAISE EXCEPTION 'The export audit entry is not valid.' USING ERRCODE = '22023';
  END IF;

  v_tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT m.user_id, m.role::TEXT AS role, m.is_active, m.revoked_at
    INTO v_member
    FROM authz.memberships AS m
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_membership_id
     FOR SHARE;
  v_member_found := FOUND;

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_member_found
       AND p_actor_user_id IS NOT NULL
       AND v_member.user_id = p_actor_user_id
       AND v_member.is_active
       AND v_member.revoked_at IS NULL
       AND v_member.role = 'staff'
     ) IS NOT TRUE
     OR (v_capability = ANY (authz.assignment_capabilities(p_membership_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'The exporting assignment does not hold the authority this export requires.'
      USING ERRCODE = '42501';
  END IF;

  v_id := pg_catalog.gen_random_uuid();
  INSERT INTO public.audit_logs (
    id, tenant_id, user_id, action, resource_type, resource_id, details,
    ip_address, user_agent
  )
  VALUES (
    v_id,
    p_tenant_id,
    p_actor_user_id,
    p_action,
    p_resource_type,
    p_resource_id,
    COALESCE(p_details, '{}'::JSONB),
    p_ip_address,
    p_user_agent
  );

  RETURN v_id;
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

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
$function$;
CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 5;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_sources()
 RETURNS TABLE(source text, place integer, cadence text, classes public.imports_migration_retention_class[], tables text[])
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  VALUES (
    'imports', 1, 'daily',
    ARRAY['import_draft', 'run_staging']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_held_rows', 'imports_migration_plan_decisions', 'imports_migration_staged_rows',
          'imports_migration_plan_revisions', 'imports_migration_mapping_versions', 'imports_migration_imports']),
  ('uploads', 2, 'daily',
    ARRAY['unfinished_upload', 'import_file']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_uploads']);
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.standing_legal_holds(p_tenant_id uuid, p_source text, p_artifact_id uuid)
 RETURNS SETOF uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_import_id uuid := p_artifact_id;
BEGIN
  IF p_source = 'uploads' THEN
    SELECT u.origin_import_id INTO STRICT v_import_id
      FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id
       AND u.environment = private.imports_environment()
       AND u.id = p_artifact_id;
  ELSIF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN QUERY
  SELECT h.id
    FROM public.imports_migration_legal_holds AS h
   WHERE h.tenant_id = p_tenant_id
     AND h.environment = private.imports_environment()
     AND (h.scope = 'ministry' OR h.import_id = v_import_id)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_legal_hold_releases AS r
        WHERE r.tenant_id = h.tenant_id
          AND r.environment = h.environment
          AND r.hold_id = h.id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.list_sweep_artifacts(p_tenant_id uuid, p_source text, p_after uuid, p_limit integer, p_only uuid)
 RETURNS TABLE(artifact_id uuid, artifact_class public.imports_migration_retention_class, needed_classes text[], due_at timestamp with time zone, kept_because text)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_closed timestamptz := private.imports_tenant_closed_at(p_tenant_id);
BEGIN
  IF p_source = 'uploads' THEN
    RETURN QUERY SELECT * FROM tenant_guard.list_upload_artifacts(p_tenant_id, p_after, p_limit, p_only);
    RETURN;
  END IF;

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
                AND tenant_guard.import_draft_file_in_use(i.tenant_id, i.id, i.file_id) THEN 'in_use'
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
                AND i.status IN ('waiting_to_start', 'importing', 'stopping') THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status IN ('done', 'needs_attention', 'stopped', 'failed')
                AND tenant_guard.import_still_files_duplicates(i.tenant_id, i.id) THEN 'in_use'
           WHEN k.artifact_class = 'run_staging' AND i.status NOT IN ('stopped', 'failed') AND EXISTS (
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
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.sweep_artifact_size(p_tenant_id uuid, p_source text, p_artifact_id uuid)
 RETURNS bigint
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_environment text := private.imports_environment();
BEGIN
  IF p_source = 'uploads' THEN
    RETURN (SELECT u.received_bytes FROM public.imports_migration_uploads AS u
             WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id);
  END IF;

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
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.delete_sweep_piece(p_tenant_id uuid, p_source text, p_artifact_id uuid, p_limit integer)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_environment text := private.imports_environment();
  v_left integer := p_limit;
  v_gone integer;
BEGIN
  IF p_source = 'uploads' THEN
    RAISE EXCEPTION 'imports: custody has not confirmed that the file is gone' USING ERRCODE = '55000';
  END IF;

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
$function$;

COMMENT ON FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer) IS
  'The only function that deletes an artifact with a Retention class (AL-2555). tenant_guard grants: DELETE on public.imports_migration_held_rows. tenant_guard grants: DELETE on public.imports_migration_plan_decisions. tenant_guard grants: DELETE on public.imports_migration_staged_rows. tenant_guard grants: DELETE on public.imports_migration_plan_revisions. tenant_guard grants: DELETE on public.imports_migration_mapping_versions. tenant_guard grants: DELETE on public.imports_migration_imports.';

CREATE OR REPLACE FUNCTION tenant_guard.sweep_answers(p_tenant_id uuid, p_source text, p_after uuid, p_limit integer, p_only uuid)
 RETURNS TABLE(artifact_id uuid, artifact_class public.imports_migration_retention_class, answer text, due_at timestamp with time zone, is_new boolean, seen_class public.imports_migration_retention_class)
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
       WHEN tenant_guard.artifact_is_held(p_tenant_id, p_source, a.artifact_id) IS DISTINCT FROM false THEN 'held'
       WHEN a.kept_because IS NOT NULL THEN a.kept_because
       WHEN (v_state -> 'deleting' ?& a.needed_classes) IS NOT TRUE THEN 'would_delete'
       WHEN (v_state -> 'paused') IS DISTINCT FROM 'false'::jsonb THEN 'paused'
       ELSE 'to_delete'
     END AS answer) AS n
   ORDER BY a.artifact_id;
END;
$function$;

DROP VIEW private.import_review_source;
DROP VIEW private.import_mapped_edits;
DROP TABLE public.imports_migration_plan_edit_values;
DROP TABLE public.imports_migration_plan_edits;
DROP FUNCTION private.require_import_edit_values();
DROP FUNCTION private.guard_import_plan_edit();
ALTER TABLE public.imports_migration_imports DROP COLUMN edited_plan_revision, DROP COLUMN edits_set_aside_revision;
DELETE FROM public.field_policies
 WHERE record_type IN ('imports_migration_plan_edits','imports_migration_plan_edit_values')
    OR (record_type = 'imports_migration_imports' AND field_key IN ('edited_plan_revision', 'edits_set_aside_revision'));
NOTIFY pgrst, 'reload schema';
COMMIT;
