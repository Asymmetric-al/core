-- Takes 20270357366746_al620_shared_mailbox_import.sql back. Only before the first left-out field or batch
-- key is stored: both are evidence of what an import did. The functions and the view get the text they
-- had before, and the service role gets back the two entries it had.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.imports_migration_staged_rows,
           public.imports_migration_row_outcomes IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_staged_rows WHERE left_out_fields IS NOT NULL)
     OR EXISTS (SELECT FROM public.imports_migration_row_outcomes
                 WHERE left_out_fields IS NOT NULL OR chunk_key IS NOT NULL) THEN
    RAISE EXCEPTION 'AL-620 shared mailbox import is in use: repair forward' USING ERRCODE = '55000';
  END IF;
END;
$$;

DROP FUNCTION public.write_imported_person(uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[]);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.write_imported_person(uuid, uuid, bigint, uuid, integer, integer, uuid, jsonb, uuid[]);

CREATE OR REPLACE FUNCTION tenant_guard.create_imported_person(p_tenant_id uuid, p_import_id uuid, p_row_number integer, p_acting_profile_id uuid, p_values jsonb, p_separate_from uuid[])
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_actor_id uuid;
  v_assignment_id uuid;
  v_proved boolean;
  v_staged jsonb;
  v_beside uuid[];
  v_person jsonb;
  v_identity text;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  -- hold_import locks the organization and the assignment before the import, so this does too.
  SELECT i.confirmed_by, i.acting_assignment_id
    INTO v_actor_id, v_assignment_id
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id;

  v_proved := tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'imports.run')
    AND tenant_guard.prove_live_assignment(p_tenant_id, v_actor_id, v_assignment_id, 'admin.crm.manage');

  SELECT * INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.id = p_import_id
     FOR SHARE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  IF v_proved IS NOT TRUE OR p_acting_profile_id IS DISTINCT FROM v_import.acting_profile_id THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'authority_lost');
  END IF;

  v_person := tenant_guard.person_values(p_values);

  IF v_person IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  v_identity := 'import/' || p_import_id::text || '/row/' || p_row_number::text;

  IF v_identity IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'row_not_open');
  END IF;

  v_answer := tenant_guard.person_receipt_answer(p_tenant_id, v_identity, v_person);

  -- The import knows one answer for a person who was erased, or was added with other values.
  IF v_answer ->> 'outcome' <> 'added' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'changed_since_check');
  END IF;

  -- Only an authorized replay with the same decision may recover the original answer, even after
  -- retention removes the staged row. The receipt key is locked by person_receipt_answer.
  IF v_answer IS NOT NULL THEN
    IF p_separate_from IS NULL OR NOT EXISTS (
      SELECT FROM public.crm_person_receipts AS r
       WHERE r.tenant_id = p_tenant_id AND r.identity = v_identity
         AND r.separation_digest IS NOT DISTINCT FROM private.crm_separation_digest(p_separate_from)) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
    END IF;
    RETURN v_answer;
  END IF;

  IF v_import.status <> 'importing' OR v_import.importing_stopped IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'import_not_running');
  END IF;

  SELECT (SELECT pg_catalog.jsonb_agg(effect.value - 'column')
            FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS effect (value)),
         CASE WHEN s.decision = 'add_as_new' THEN s.fitted_record_ids ELSE '{}' END
    INTO v_staged, v_beside
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = v_import.tenant_id
     AND s.environment = v_import.environment
     AND s.import_id = v_import.id
     AND s.plan_revision = v_import.plan_revision
     AND s.row_number = p_row_number
     AND s.planned = 'new'
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = s.tenant_id
          AND o.environment = s.environment
          AND o.import_id = s.import_id
          AND o.row_number = s.row_number);

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'row_not_open');
  END IF;

  -- The list decides whether the address stays with somebody else, so it has to be the one of the row
  -- that a member decided to add as a new person.
  IF (v_beside @> p_separate_from AND p_separate_from @> v_beside) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  -- No field comes twice (person_values), so containment both ways is the same list in any order.
  IF (v_staged @> p_values AND p_values @> v_staged) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'code', 'value_not_accepted');
  END IF;

  RETURN tenant_guard.create_person(p_tenant_id, v_identity, v_import.acting_profile_id, 'api',
    v_person || pg_catalog.jsonb_build_object('typed_email', private.crm_typed_email(p_values)), p_separate_from);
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
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'found', 'tenant_id', v_import.tenant_id, 'records', v_records);
    END IF;
  END IF;

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept'] ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id,
               'multiple', r.multiple,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'excluded', r.excluded,
               'address_from_service', r.address_from_service,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false) AS multiple,
                 s.record_id, s.reason_code, s.refused_choice, s.content ? 'excluded' AS excluded, f.address_from_service,
                 pg_catalog.count(*) AS found, pg_catalog.max(s.row_number) AS last_row
            FROM private.import_review_source AS s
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
           GROUP BY coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false), s.record_id, s.reason_code, s.refused_choice, f.address_from_service, s.content ? 'excluded'
        ) AS r));
END;
$function$;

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

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept'] ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'revision', v_import.revision,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', CASE page.outcome WHEN 'kept' THEN 'kept' ELSE page.planned END,
                 'cells', page.visible_cells,
                 'file_cells', CASE WHEN page.planned IN ('held','left_out') THEN
                     coalesce(page.content -> 'file_cells', page.visible_cells)
                     ELSE page.visible_cells END,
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
          -- The columns that hold the search term, so the caller can leave out
          -- a row that only a column closed to the person matches.
          SELECT s.*, o.outcome, o.reason_code AS outcome_code,
                 CASE WHEN p_search IS NOT NULL THEN (
                   SELECT pg_catalog.jsonb_agg(c.cell -> 'column')
                     FROM pg_catalog.jsonb_array_elements(s.visible_cells) AS c (cell)
                    WHERE authz.search_matches(c.cell ->> 'value', term.plain, term.pattern)) END AS found_in
            FROM private.import_review_source AS s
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
               SELECT FROM pg_catalog.jsonb_array_elements(s.visible_cells) AS c (cell)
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
             refused_fields jsonb, problems jsonb, match_options jsonb)
  ), asked AS (
    SELECT g.row_number, s.content_key, g.reason_code, m.record_id, m.record_revision, g.fitted, g.refused_choice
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
                              a.refused_choice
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
           a.refused_choice, e.decision, ARRAY[a.row_number], ARRAY[a.row_number]
      FROM asked AS a
      JOIN public.imports_migration_staged_rows AS e
        ON e.tenant_id = v_import.tenant_id AND e.environment = v_import.environment
       AND e.import_id = v_import.id AND e.plan_revision = v_import.reviewed_plan_revision
       AND e.row_number = a.row_number AND e.content_key = a.content_key
       AND e.reason_code = a.reason_code AND e.record_id IS NOT DISTINCT FROM a.record_id
       AND e.record_revision IS NOT DISTINCT FROM a.record_revision AND e.fitted_record_ids = a.fitted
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

CREATE OR REPLACE FUNCTION tenant_guard.read_import_chunk(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint)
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
  v_is_stopping boolean;
  v_replay boolean;
  v_content jsonb;
  v_left_out text[];
  v_restrictions jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_is_stopping := v_import.status = 'stopping';

  IF v_held.outcome <> 'held' AND (v_held.outcome = 'authority_lost' AND v_is_stopping) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_held.outcome);
  END IF;

  v_from := (v_lease.chunk_key::bigint - 1) * v_lease.chunk_size;

  -- From here on nobody can say that nothing of these rows was written, so this is stored
  -- before the rows are given out. While the import is stopping no more rows are given out.
  v_replay := v_import.handed_out_to >= v_from + v_lease.chunk_size;
  IF v_is_stopping AND v_import.writing_token IS NOT NULL THEN
    UPDATE public.imports_migration_imports AS i
       SET writing_token = NULL
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id;
  ELSIF v_import.status = 'importing' AND v_from < v_import.row_count
     AND v_import.handed_out_to <= v_from + v_lease.chunk_size THEN
    UPDATE public.imports_migration_imports AS i
       SET handed_out_to = v_from + v_lease.chunk_size,
           writing_token = p_fencing_token,
           updated_at = pg_catalog.clock_timestamp()
     WHERE i.tenant_id = v_import.tenant_id
       AND i.environment = v_import.environment
       AND i.id = v_import.id
    RETURNING i.* INTO v_import;
  END IF;

  SELECT p.content::jsonb
    INTO STRICT v_content
    FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id
     AND p.environment = v_import.environment
     AND p.import_id = v_import.id
     AND p.revision = v_import.plan_revision;

  v_left_out := ARRAY(
    SELECT l.field_key
      FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id
       AND l.environment = v_import.environment
       AND l.import_id = v_import.id
     ORDER BY l.recorded_at, l.field_key);

  v_restrictions := tenant_guard.import_fields_of_kinds(v_content, ARRAY['restriction']);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'row_count', v_import.row_count,
    'is_stopping', v_is_stopping,
    'is_filing', v_import.finished_at IS NOT NULL,
    'is_replay', v_replay,
    'plan_revision', v_import.plan_revision,
    'confirmed_on', (v_import.confirmed_at AT TIME ZONE 'UTC')::date,
    'use', v_content -> 'use',
    'left_out_fields', pg_catalog.to_jsonb(v_left_out),
    'lost_fields', (
      SELECT coalesce(pg_catalog.jsonb_agg(l.field_key ORDER BY l.field_key), '[]'::jsonb)
        FROM public.imports_migration_left_out_fields AS l
       WHERE l.tenant_id = v_import.tenant_id
         AND l.environment = v_import.environment
         AND l.import_id = v_import.id
         AND l.reason_code = 'right_ended'),
    'required_fields', v_content -> 'requiredFields',
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               CASE WHEN s.omitted_at_confirmation THEN pg_catalog.jsonb_build_object(
                      'ordinal', s.row_number, 'planned', s.planned, 'omitted', true)
                    ELSE pg_catalog.jsonb_build_object(
                 'ordinal', s.row_number,
                 'planned', s.planned,
                 'has_source_id', s.file_source_id IS NOT NULL,
                 'effects', (
                   SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                            'field', e.item -> 'field', 'value', e.item -> 'value',
                            'date', e.item -> 'date', 'country', e.item -> 'country')) ORDER BY e.place), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') WITH ORDINALITY AS e (item, place)
                    WHERE NOT (e.item ->> 'field' = ANY (v_left_out))),
                 'withheld', (
                   SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT e.item ->> 'field'), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
                    WHERE e.item ->> 'field' = ANY (v_left_out)),
                 'withheld_restrictions', (
                   SELECT coalesce(pg_catalog.jsonb_agg(w.field_key), '[]'::jsonb)
                     FROM pg_catalog.jsonb_array_elements_text(
                            tenant_guard.import_row_restrictions(s.content, v_restrictions)) AS w (field_key)
                    WHERE w.field_key = ANY (v_left_out)),
                 'household_rows', CASE WHEN s.household_key IS NULL THEN 0 ELSE (
                                     SELECT pg_catalog.count(DISTINCT coalesce(
                                              CASE WHEN h.planned <> 'new' THEN h.record_id::text END, h.row_number::text))
                                       FROM public.imports_migration_staged_rows AS h
                                      WHERE h.tenant_id = s.tenant_id
                                        AND h.environment = s.environment
                                        AND h.import_id = s.import_id
                                        AND h.plan_revision = s.plan_revision
                                        AND h.household_key = s.household_key
                                        AND h.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision')) END)
               || CASE WHEN s.planned = 'new' THEN '{}'::jsonb
                       ELSE pg_catalog.jsonb_build_object(
                              'record_id', s.record_id,
                              'record_revision', s.record_revision,
                              'fitted_record_ids', s.fitted_record_ids,
                              'changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                                         'field', c.item -> 'field', 'kept', c.item -> 'kept',
                                         'alreadyRestricted', c.item -> 'alreadyRestricted',
                                         'result', c.item -> 'result')) ORDER BY c.place), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) WITH ORDINALITY AS c (item, place)
                                 WHERE NOT (c.item ->> 'field' = ANY (v_left_out))),
                              'withheld_changes', (
                                SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
                                  FROM pg_catalog.jsonb_array_elements(s.changes) AS c (item)
                                 WHERE c.item -> 'kept' = 'false'::jsonb
                                   AND c.item ->> 'field' = ANY (v_left_out))) END END
               ORDER BY s.position), '[]'::jsonb)
        FROM public.imports_migration_staged_rows AS s
       WHERE v_import.finished_at IS NULL
         AND s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision
         AND s.position > v_from
         AND s.position <= LEAST(v_from + v_lease.chunk_size, v_import.handed_out_to)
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

  IF v_import.status NOT IN ('importing', 'stopping') THEN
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

  WITH recorded AS (
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, saved_with_kept, retention_class
    )
    SELECT v_import.tenant_id, v_import.environment, v_import.id,
           g.row_number, g.outcome, g.reason_code, g.added_record_id, coalesce(g.saved_with_kept, false), 'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid, saved_with_kept boolean)
     WHERE NOT v_lost OR g.outcome NOT IN ('not_added', 'not_filled_in')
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded',
    'tenant_id', v_import.tenant_id,
    'status', v_import.status,
    'written_count', v_import.written_count,
    'not_written_count', v_import.not_written_count);
END;
$function$;

GRANT EXECUTE ON FUNCTION tenant_guard.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

GRANT EXECUTE ON FUNCTION public.create_imported_person(uuid, uuid, integer, uuid, jsonb, uuid[]) TO service_role;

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
     OR (NEW.content, NEW.reason_code, NEW.matched_by, NEW.refused_choice, NEW.refused_fields, NEW.fitted_record_ids)
        IS DISTINCT FROM
        (OLD.content, OLD.reason_code, OLD.matched_by, OLD.refused_choice, OLD.refused_fields, OLD.fitted_record_ids)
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
    'started_at', 'finished_at', 'handed_out_to', 'writing_token', 'failed_start_token', 'filing_given_up', 'filing_stopped', 'look_up_requested', 'part_saved', 'name', 'file_name'];
  v_when_finished text[] := ARRAY['name', 'file_name', 'filing_given_up', 'filing_stopped'];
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
                      'excluded', b.excluded, 'address_from_service', b.from_service,
                      'rows', b.found, 'last_row', b.last_row)) END AS records
          FROM (
            SELECT r.planned, coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false) AS multiple,
                   r.reason_code, r.refused_choice, r.content ? 'excluded' AS excluded,
                   coalesce((r.content ->> 'address_from_service')::boolean, false) AS from_service,
                   pg_catalog.bool_or(r.record_id IS NOT NULL) AS matched,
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

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 7;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.count_writable_import_people(p_import public.imports_migration_imports, p_left_out_fields text[])
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET jit TO 'off'
AS $function$
  WITH plan AS MATERIALIZED (
    SELECT tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['email']) AS emails,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['restriction']) AS restrictions,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_id']) AS households,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['household_person']) AS seconds,
           tenant_guard.import_fields_of_kinds(p.content::jsonb, ARRAY['source_id']) ?| p_left_out_fields AS lacks_source,
           tenant_guard.import_fields_of_kinds(
             p.content::jsonb, ARRAY['makes_current', 'makes_primary', 'restriction', 'source_id']) AS not_alone,
           p.content::jsonb -> 'requiredFields' AS required
      FROM public.imports_migration_plan_revisions AS p
     WHERE p.tenant_id = p_import.tenant_id
       AND p.environment = p_import.environment
       AND p.import_id = p_import.id
       AND p.revision = p_import.plan_revision
  ), every_row AS MATERIALIZED (
    SELECT r.row_number, r.planned, r.record_id,
           CASE WHEN r.planned = 'new' AND plan.emails <> '[]'::jsonb THEN (
             SELECT pg_catalog.jsonb_build_array(m.first_name, n.email)
               FROM (
                 SELECT pg_catalog.min(e.item ->> 'value') FILTER (WHERE e.item ->> 'field' = 'first_name') AS first_name,
                        (pg_catalog.array_agg(e.item ->> 'value' ORDER BY e.place)
                          FILTER (WHERE plan.emails ? (e.item ->> 'field')))[1] AS raw_email
                   FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') WITH ORDINALITY AS e (item, place)
                  WHERE NOT (e.item ->> 'field' = ANY (p_left_out_fields))
                 OFFSET 0) AS m
              CROSS JOIN LATERAL (
                -- Printable non-space ASCII survives both normalizations unchanged.
                SELECT CASE WHEN m.raw_email COLLATE "C" ~ '^[!-~]+$' THEN pg_catalog.lower(m.raw_email)
                            ELSE public.normalize_email(private.normalize_safety_text(m.raw_email)) END AS email
                OFFSET 0) AS n
              WHERE m.first_name IS NOT NULL AND n.email IS NOT NULL)
           END AS name_and_email,
           CASE WHEN NOT plan.lacks_source THEN r.file_source_id END AS file_source_id,
           (pg_catalog.cardinality(p_left_out_fields) = 0
            OR NOT EXISTS (
              SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
               WHERE e.item ->> 'field' = ANY (p_left_out_fields))
            OR (NOT coalesce(r.content -> 'restrictions',
                             tenant_guard.import_row_restrictions(r.content, plan.restrictions)) ?| p_left_out_fields
                AND CASE WHEN r.planned = 'new' THEN
                      NOT EXISTS (
                        SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                         WHERE e.item ->> 'field' = ANY (p_left_out_fields)
                           AND plan.required ? (e.item ->> 'field'))
                      AND (pg_catalog.jsonb_array_length(coalesce(r.content -> 'restrictions',
                             tenant_guard.import_row_restrictions(r.content, plan.restrictions))) > 0
                           OR EXISTS (
                             SELECT FROM pg_catalog.jsonb_array_elements(r.content -> 'effects') AS e (item)
                              WHERE NOT (e.item ->> 'field' = ANY (p_left_out_fields))
                                AND NOT plan.not_alone ? (e.item ->> 'field')
                                AND NOT (family.alone AND plan.households ? (e.item ->> 'field'))))
                    ELSE EXISTS (
                      SELECT FROM pg_catalog.jsonb_array_elements(r.changes) AS c (item)
                       WHERE c.item -> 'kept' = 'false'::jsonb
                         AND NOT (c.item ->> 'field' = ANY (p_left_out_fields))
                         AND NOT (family.alone AND plan.households ? (c.item ->> 'field'))) END)) AS is_writable
      FROM public.imports_migration_staged_rows AS r
     CROSS JOIN plan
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
    SELECT d.file_source_id, d.person_key,
           pg_catalog.first_value(d.file_source_id) OVER (pairs ORDER BY d.row_number) AS first_source_id,
           pg_catalog.bool_or(d.file_source_id IS NULL) OVER pairs AS has_unbound
      FROM (
        SELECT s.row_number, s.file_source_id,
               coalesce(CASE WHEN s.is_shared THEN (
                          SELECT pg_catalog.jsonb_build_array(n.first_name, s.name_and_email -> 1)
                            FROM (SELECT private.crm_folded_text(s.name_and_email ->> 0) AS first_name OFFSET 0) AS n
                           WHERE n.first_name IS NOT NULL) END,
                        pg_catalog.to_jsonb(s.row_number)) AS person_key
          FROM (
            SELECT p.row_number, p.file_source_id, p.name_and_email,
                   p.name_and_email IS NOT NULL
                     AND pg_catalog.count(*) OVER (PARTITION BY p.name_and_email -> 1) > 1 AS is_shared
              FROM planned AS p
             WHERE p.planned = 'new'
          ) AS s
        OFFSET 0) AS d
    WINDOW pairs AS (PARTITION BY d.person_key)
  )
  SELECT pg_catalog.jsonb_build_object(
    'not_writable', (SELECT pg_catalog.count(*) FROM every_row AS e WHERE NOT e.is_writable))
    || CASE WHEN NOT EXISTS (SELECT FROM planned AS d WHERE d.file_source_id IS NOT NULL)
       THEN pg_catalog.jsonb_build_object(
         'new', (SELECT pg_catalog.count(DISTINCT pg_catalog.jsonb_build_array(k.first_name, k.email))
                          FILTER (WHERE k.first_name IS NOT NULL)
                      + pg_catalog.count(*) FILTER (WHERE k.first_name IS NULL)
                   FROM (
                     SELECT CASE WHEN p.name_and_email IS NULL THEN NULL
                                 WHEN (p.name_and_email ->> 0) COLLATE "C" ~ '^[!-~]+$'
                                   THEN pg_catalog.lower(p.name_and_email ->> 0)
                                 ELSE private.crm_folded_text(p.name_and_email ->> 0) END AS first_name,
                            p.name_and_email -> 1 AS email
                       FROM planned AS p WHERE p.planned = 'new'
                      OFFSET 0) AS k),
         'updates', (SELECT pg_catalog.count(DISTINCT d.record_id) FROM planned AS d WHERE d.planned <> 'new'))
       WHEN EXISTS (
         SELECT FROM planned AS d
          WHERE d.file_source_id IS NOT NULL
          GROUP BY d.file_source_id
         HAVING pg_catalog.count(DISTINCT CASE WHEN d.planned = 'new' THEN 'new' ELSE d.record_id::text END) > 1)
       THEN '{"source_conflict":true,"new":0,"updates":0}'::jsonb
       ELSE pg_catalog.jsonb_build_object(
         'new', (SELECT pg_catalog.count(DISTINCT a.file_source_id) FILTER (WHERE a.first_source_id IS NOT NULL)
                      + pg_catalog.count(DISTINCT a.person_key) FILTER (WHERE a.first_source_id IS NULL)
                   FROM additions AS a),
         'updates', (SELECT pg_catalog.count(DISTINCT d.record_id) FROM planned AS d WHERE d.planned <> 'new'))
         || CASE WHEN EXISTS (
              SELECT FROM additions AS a
               WHERE a.file_source_id IS NOT NULL
               GROUP BY a.file_source_id
              HAVING pg_catalog.bool_or(a.has_unbound) AND pg_catalog.count(DISTINCT a.person_key) > 1)
            THEN '{"uncertain":true}'::jsonb ELSE '{}'::jsonb END
       END;
$function$;

DROP VIEW private.import_review_source;
CREATE VIEW private.import_review_source WITH (security_invoker = true) AS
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
    COALESCE(c.fixable, '[]'::jsonb) AS fixable_cells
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
REVOKE ALL ON TABLE private.import_review_source FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT ON TABLE private.import_review_source TO tenant_guard;

ALTER TABLE public.imports_migration_staged_rows DROP COLUMN left_out_fields;
ALTER TABLE public.imports_migration_row_outcomes DROP COLUMN left_out_fields, DROP COLUMN chunk_key;

DELETE FROM public.field_policies
 WHERE (record_type, field_key) IN (
   ('imports_migration_staged_rows', 'left_out_fields'),
   ('imports_migration_row_outcomes', 'left_out_fields'),
   ('imports_migration_row_outcomes', 'chunk_key'));

NOTIFY pgrst, 'reload schema';
COMMIT;
