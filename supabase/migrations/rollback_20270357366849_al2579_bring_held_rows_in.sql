-- AL-2579. Stop review jobs and restore the earlier application and workers before this step.
-- Recovery. Roll back this transaction on a lock timeout. A saved request requires a forward repair.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.imports_migration_held_rows,
           public.imports_migration_held_review_requests, public.imports_migration_held_reviews
  IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_held_review_requests)
     OR EXISTS (SELECT FROM public.imports_migration_imports WHERE reversal_deadline IS NOT NULL)
     OR EXISTS (SELECT FROM public.imports_migration_held_reviews WHERE decision = 'bring_in') THEN
    RAISE EXCEPTION 'imports: a held review request is kept' USING ERRCODE = '55000';
  END IF;
END;
$check$;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 14;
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
        WITH pending AS MATERIALIZED (
          SELECT s.record_id, s.decision, s.fitted_record_ids, s.related_row,
                 CASE WHEN s.address_role IS NOT NULL OR s.related_row IS NOT NULL THEN s.address_key END AS address_key
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
             AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
             AND (s.record_id IS NOT NULL OR s.decision IN ('add_as_new', 'use_match')
                  OR s.address_role IS NOT NULL OR s.related_row IS NOT NULL)
             AND (s.planned IN ('new', 'fill_in')
                  OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
             AND s.row_number NOT IN (
               SELECT o.row_number FROM public.imports_migration_row_outcomes AS o
                WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
                  AND o.import_id = v_import.id)
        )
        SELECT pg_catalog.unnest(CASE WHEN p.decision IN ('add_as_new', 'use_match')
                                    THEN coalesce(p.fitted_record_ids, ARRAY[NULL::uuid])
                                    ELSE ARRAY[p.record_id] END)
          FROM pending AS p
         WHERE p.record_id IS NOT NULL OR p.decision IN ('add_as_new', 'use_match')
        UNION ALL
        -- An earlier match can still decide what gets written on a pending row.
        -- Collect the whole set once, even when hundreds of rows share an address.
        SELECT s.record_id
          FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
           AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
           AND s.record_id IS NOT NULL
           AND EXISTS (SELECT FROM pending WHERE address_key IS NOT NULL OR related_row IS NOT NULL)
           AND (s.row_number IN (SELECT related_row FROM pending WHERE related_row IS NOT NULL)
                OR (s.address_role IS NOT NULL AND s.address_key IN (
                  SELECT address_key FROM pending WHERE address_key IS NOT NULL)))));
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
               'record_id', r.record_id, 'address_open', r.address_open, 'related', r.related, 'set_records', r.set_records,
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
                 s.address_role IS NOT DISTINCT FROM 'open' AS address_open, s.related_row IS NOT NULL AS related,
                 CASE WHEN s.address_role IS NOT NULL OR s.related_row IS NOT NULL THEN
                  tenant_guard.import_peer_records(v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, s.address_key, s.related_row) END AS set_records,
                 s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, s.content ? 'excluded' AS excluded, f.address_from_service,
                 coalesce(h.state = 'expired', false) AS expired,
                 review.row_number IS NOT NULL AS left_out_in_review,
                 pg_catalog.count(*) AS found, pg_catalog.max(s.row_number) AS last_row
            -- Each row looks up its result, held state and review by its number, as read_import_review_rows does.
            FROM (
              SELECT s.planned, s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, s.fitted_record_ids,
                     s.content, s.changes, s.row_number, s.address_role, s.related_row, s.address_key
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
           GROUP BY address_open, related, set_records, coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false), s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, f.address_from_service, s.content ? 'excluded',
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
    -- A field left out at Confirm applies to every row: null. A later loss of access starts at
    -- the first affected row and ends where the next resume began. Keep this distinction for
    -- readers with View alone.
    'omitted_identifiers', (
      SELECT coalesce(pg_catalog.jsonb_object_agg(o.kind, o.spans), '{}'::jsonb)
        FROM (
          SELECT f.item ->> 'kind' AS kind,
                 CASE WHEN pg_catalog.bool_and(l.first_row IS NOT NULL) THEN
                   pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                     'first_row', l.first_row, 'last_row', next_run.last_row) ORDER BY l.first_row, l.field_key) END AS spans
            FROM public.imports_migration_left_out_fields AS l
            JOIN public.imports_migration_plan_revisions AS p
              ON p.tenant_id = l.tenant_id AND p.environment = l.environment
             AND p.import_id = l.import_id AND p.revision = v_import.plan_revision
           CROSS JOIN pg_catalog.jsonb_array_elements(p.content::jsonb #> '{use,fields}') AS f (item)
            LEFT JOIN LATERAL (
              SELECT s.last_row
                FROM public.imports_migration_import_steps AS s
               WHERE s.tenant_id = l.tenant_id AND s.environment = l.environment
                 AND s.import_id = l.import_id AND s.step = 'import_resumed'
                 AND s.revision > l.run_revision
               ORDER BY s.revision
               LIMIT 1) AS next_run ON true
           WHERE l.tenant_id = v_import.tenant_id AND l.environment = v_import.environment
             AND l.import_id = v_import.id AND f.item ->> 'key' = l.field_key
             AND f.item ->> 'kind' IN ('source_id', 'email')
           GROUP BY f.item ->> 'kind') AS o),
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
                     AND (p_reason_code IS NULL OR CASE p_reason_code
                             WHEN 'same_address' THEN s.address_role = 'open'
                             WHEN 'related' THEN s.related_row IS NOT NULL
                             ELSE s.reason_code = p_reason_code END)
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
                AND (p_search IS NULL OR p_search = '#' || row.row_number::text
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
           WHERE p_search IS NULL OR p_search = '#' || row.row_number::text OR EXISTS (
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
                 'set_records', CASE WHEN page.address_role IS NOT NULL OR page.related_row IS NOT NULL THEN
                  tenant_guard.import_peer_records(page.tenant_id, page.environment, page.import_id, page.plan_revision, page.address_key, page.related_row) END,
                 'related', CASE WHEN page.related_row IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'row', page.related_row, 'group', root.planned, 'relation', page.relation,
                   'first_repeat', chain.first_repeat,
                   'source_row', CASE WHEN page.relation IN ('same_source_id', 'same_person')
                         AND (root.planned NOT IN ('new','needs_decision') OR page.outcome_code = 'same_person_in_file') THEN (
                     SELECT s.row_number FROM public.imports_migration_staged_rows AS s
                      WHERE s.tenant_id = root.tenant_id AND s.environment = root.environment AND s.import_id = root.import_id
                        AND s.plan_revision = root.plan_revision AND s.file_source_id = root.file_source_id
                        AND s.row_number >= root.row_number AND s.row_number < chain.before_row
                        AND (s.row_number = root.row_number OR (s.related_row = root.row_number AND s.relation = 'same_source_id'))
                        AND s.planned = 'new' AND (page.outcome IS NULL OR EXISTS (
                            SELECT FROM public.imports_migration_row_outcomes AS o
                             WHERE o.tenant_id = s.tenant_id AND o.environment = s.environment
                               AND o.import_id = s.import_id AND o.row_number = s.row_number AND o.outcome = 'added'))
                      ORDER BY s.row_number LIMIT 1) END,
                   'email_row', CASE WHEN page.relation IN ('same_source_id', 'same_person')
                         AND (root.planned NOT IN ('new','needs_decision') OR page.outcome_code = 'same_person_in_file') THEN (
                     SELECT s.row_number FROM public.imports_migration_staged_rows AS s
                      WHERE s.tenant_id = root.tenant_id AND s.environment = root.environment AND s.import_id = root.import_id
                        AND s.plan_revision = root.plan_revision AND s.address_key = root.address_key
                        AND s.row_number >= root.row_number AND s.row_number < chain.before_row
                        AND (s.row_number = root.row_number OR (s.related_row = root.row_number AND s.relation = 'same_person'))
                        AND s.planned = 'new' AND (page.outcome IS NULL OR EXISTS (
                            SELECT FROM public.imports_migration_row_outcomes AS o
                             WHERE o.tenant_id = s.tenant_id AND o.environment = s.environment
                               AND o.import_id = s.import_id AND o.row_number = s.row_number AND o.outcome = 'added'))
                      ORDER BY s.row_number LIMIT 1) END,
                   'same_household', page.household_key IS NOT NULL AND coalesce((
                     SELECT m.household_key FROM public.imports_migration_staged_rows AS m
                      WHERE m.tenant_id = page.tenant_id AND m.environment = page.environment AND m.import_id = page.import_id
                        AND m.plan_revision = page.plan_revision AND m.row_number BETWEEN page.related_row AND page.related_row
                      ORDER BY m.row_number LIMIT 1) = page.household_key, false)) END,
                 'address', CASE WHEN page.address_role IS NOT NULL THEN (
                   SELECT pg_catalog.jsonb_build_object(
                     'state', page.address_role, 'basis', page.address_basis, 'seen', pg_catalog.max(a.address_revision),
                     'rows', pg_catalog.count(*), 'first_rows', (pg_catalog.array_agg(a.row_number ORDER BY a.row_number))[1:10],
                     'first_groups', (pg_catalog.array_agg(a.planned ORDER BY a.row_number))[1:10],
                     'holder_row', pg_catalog.min(a.row_number) FILTER (WHERE a.address_role = 'holds'),
                     'yours', pg_catalog.bool_or(a.actor_id = v_ctx.actor_id),
                     'records', pg_catalog.array_agg(DISTINCT a.record_id) FILTER (WHERE a.record_id IS NOT NULL))
                     FROM (SELECT s.row_number, s.address_revision, s.address_role, s.record_id, s.planned,
                             CASE WHEN s.address_role = 'holds' AND s.address_basis = 'chosen' THEN (
                               SELECT d.actor_id FROM public.imports_migration_plan_decisions AS d
                                WHERE d.tenant_id = s.tenant_id AND d.environment = s.environment AND d.import_id = s.import_id
                                  AND d.plan_revision = s.plan_revision AND d.row_number = s.row_number AND d.reason_code = 'same_address'
                                ORDER BY d.revision DESC LIMIT 1) END AS actor_id
                            FROM public.imports_migration_staged_rows AS s
                           WHERE s.tenant_id = page.tenant_id AND s.environment = page.environment AND s.import_id = page.import_id
                             AND s.plan_revision = page.plan_revision AND s.address_key BETWEEN page.address_key AND page.address_key
                             AND s.address_role IS NOT NULL
                           ORDER BY s.address_key, s.row_number OFFSET 0) AS a) END,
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
        -- A skipped row can itself be the earlier row of another repeat. Follow only
        -- saved repeats, strictly backwards. The first skip determines which identifiers
        -- were available and which earlier rows had already come in.
        LEFT JOIN LATERAL (
          WITH RECURSIVE skipped AS (
            SELECT page.row_number AS repeated_by, page.related_row AS prior
             WHERE page.outcome_code = 'same_person_in_file'
            UNION ALL
            SELECT s.row_number, s.related_row
              FROM skipped AS k
             CROSS JOIN LATERAL (
               SELECT o.row_number FROM public.imports_migration_row_outcomes AS o
                WHERE o.tenant_id = page.tenant_id AND o.environment = page.environment
                  AND o.import_id = page.import_id AND o.row_number BETWEEN k.prior AND k.prior
                  AND o.reason_code = 'same_person_in_file'
                ORDER BY o.row_number LIMIT 1) AS o
             CROSS JOIN LATERAL (
               SELECT s.row_number, s.related_row FROM public.imports_migration_staged_rows AS s
                WHERE s.tenant_id = page.tenant_id AND s.environment = page.environment
                  AND s.import_id = page.import_id AND s.plan_revision = page.plan_revision
                  AND s.row_number BETWEEN o.row_number AND o.row_number AND s.related_row < s.row_number
                ORDER BY s.row_number LIMIT 1) AS s
          )
          SELECT pg_catalog.min(repeated_by) AS first_repeat,
                 coalesce(pg_catalog.min(prior), page.related_row) AS first_row,
                 coalesce(pg_catalog.min(repeated_by), page.row_number) AS before_row
            FROM skipped
        ) AS chain ON true
        LEFT JOIN LATERAL (
          SELECT s.tenant_id, s.environment, s.import_id, s.plan_revision, s.row_number, s.file_source_id, s.address_key, s.planned
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND chain.first_row IS NOT NULL
             AND s.row_number BETWEEN chain.first_row AND chain.first_row
           ORDER BY s.row_number
           LIMIT 1
        ) AS root ON true
        LEFT JOIN LATERAL (
          SELECT d.revision, d.actor_id
            FROM public.imports_migration_plan_decisions AS d
           WHERE d.tenant_id = v_import.tenant_id
             AND d.environment = v_import.environment
             AND d.import_id = v_import.id
             AND d.plan_revision = v_import.plan_revision
             AND d.row_number = page.row_number
             AND d.reason_code <> 'same_address'
           ORDER BY d.revision DESC
           LIMIT 1
        ) AS last ON true));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_people(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_after uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
 SET jit TO 'off'
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_limit integer;
  v_people uuid[];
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

  -- One more than the page tells whether another page follows.
  v_limit := least(greatest(p_limit, 1), 1000);
  v_people := ARRAY(
    SELECT DISTINCT person.id
      FROM public.imports_migration_row_outcomes AS o
     CROSS JOIN LATERAL (SELECT coalesce(o.added_record_id, o.changed_record_id) AS id) AS person
     WHERE o.tenant_id = v_import.tenant_id
       AND o.environment = v_import.environment
       AND o.import_id = v_import.id
       AND person.id IS NOT NULL
       AND (p_after IS NULL OR person.id > p_after)
     ORDER BY person.id
     LIMIT v_limit + 1);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'people', pg_catalog.to_jsonb(v_people[1:v_limit]),
    'next_after', CASE WHEN pg_catalog.cardinality(v_people) > v_limit THEN v_people[v_limit] END);
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.import_people_saved(p_import public.imports_migration_imports)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT p_import.finished_at IS NOT NULL AND EXISTS (
    SELECT FROM public.imports_migration_row_outcomes AS o
     WHERE o.tenant_id = p_import.tenant_id
       AND o.environment = p_import.environment
       AND o.import_id = p_import.id
       AND (o.added_record_id IS NOT NULL OR o.changed_record_id IS NOT NULL));
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_held_import_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_row_number integer, p_after_row integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_open boolean;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage reviews held rows' USING ERRCODE = '42501';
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

  IF v_import.confirmed_at IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF p_row_number IS NULL AND (p_after_row >= 0 AND p_limit BETWEEN 1 AND 1000) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: between 1 and 1000 held rows are read at a time' USING ERRCODE = '22023';
  END IF;

  v_open := tenant_guard.import_review_ends_at(v_import) IS NOT NULL
            AND NOT tenant_guard.import_review_ended(v_import, pg_catalog.clock_timestamp());

  -- One row is given in any state and also after the date, so a request that is sent again still
  -- gets its first result. The list holds only what can be reviewed now.
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'record_id', held.record_id,
                 'state', held.state,
                 'cells', page.visible_cells)
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          SELECT s.row_number, s.visible_cells
            FROM private.import_review_source AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.planned = 'held'
             AND s.row_number >= coalesce(p_row_number, p_after_row)
             AND s.row_number <= coalesce(p_row_number, 2147483647)
             AND (p_row_number IS NOT NULL OR (v_open AND s.row_number > p_after_row))
             -- IS TRUE reads the held rows once, as a set. As a join they were looked up by import
             -- alone while the statistics do not know a large import yet: all its rows for each one.
             AND (s.row_number IN (
                    SELECT h.row_number
                      FROM public.imports_migration_held_rows AS h
                     WHERE h.tenant_id = v_import.tenant_id
                       AND h.environment = v_import.environment
                       AND h.import_id = v_import.id
                       AND h.plan_revision = v_import.plan_revision
                       AND h.row_number >= coalesce(p_row_number, p_after_row)
                       AND h.row_number <= coalesce(p_row_number, 2147483647)
                       AND (p_row_number IS NOT NULL OR h.state = 'held'))) IS TRUE
           ORDER BY s.row_number
           LIMIT CASE WHEN p_row_number IS NULL THEN p_limit ELSE 1 END
        ) AS page
       CROSS JOIN LATERAL (
         SELECT h.record_id, h.state
           FROM public.imports_migration_held_rows AS h
          WHERE h.tenant_id = v_import.tenant_id
            AND h.environment = v_import.environment
            AND h.import_id = v_import.id
            AND h.plan_revision = v_import.plan_revision
            AND h.row_number = page.row_number
         OFFSET 0
       ) AS held));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.read_held_review_status(uuid, uuid, uuid, integer);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.read_held_review_status(uuid, uuid, uuid, uuid, integer);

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
  v_needs jsonb;
  v_people jsonb;
  v_ready boolean;
  v_replaces boolean;
  v_clears boolean;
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

  IF v_rights && ARRAY['imports.prepare', 'imports.run'] THEN
    v_needs := CASE WHEN v_import.confirmed_at IS NOT NULL THEN v_import.acting_needs ELSE (
      SELECT tenant_guard.import_plan_needs(p.content::jsonb)
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.plan_revision) END;
  END IF;

  v_ready := v_import.confirmed_at IS NULL AND v_import.plan_revision IS NOT NULL
    AND v_import.needs_fixing_count + coalesce(v_import.needs_decision_count, 0) = 0;
  -- The numbers of replaced and cleared values also show while rows still wait for a decision.
  v_replaces := (v_import.confirmed_at IS NULL
                 AND v_needs @> '[{"key": "imports.replace_values"}]'::jsonb) IS TRUE;
  v_clears := (v_import.confirmed_at IS NULL
               AND v_needs @> '[{"key": "imports.clear_values"}]'::jsonb) IS TRUE;

  IF v_ready OR v_replaces OR v_clears THEN
    v_people := tenant_guard.count_import_people(v_import);
  END IF;

  -- The numbers of the last check go to the same people, for as long as those of this one.
  IF NOT v_replaces THEN
    v_import.replaced_counts := v_import.replaced_counts - 'replaces';
  END IF;

  IF NOT v_clears THEN
    v_import.replaced_counts := v_import.replaced_counts - 'clears';
  END IF;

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
              GROUP BY c.item ->> 'field') AS keys),
         -- The fields whose values this import replaces, with the kind that Review saw.
         'resume_replaces', (
         SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                  'key', used.item -> 'key', 'kind', used.item -> 'kind') ORDER BY used.place), '[]'::jsonb)
           FROM public.imports_migration_plan_revisions AS p
          CROSS JOIN LATERAL (SELECT p.content::jsonb -> 'use' AS use) AS c
          CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(c.use -> 'fields')
                       WITH ORDINALITY AS used (item, place)
          WHERE p.tenant_id = v_import.tenant_id
            AND p.environment = v_import.environment
            AND p.import_id = v_import.id
            AND p.revision = v_import.plan_revision
            AND c.use -> 'replace' ? (used.item ->> 'key')))
       ELSE '{}'::jsonb END
    || CASE WHEN v_rights && ARRAY['imports.prepare', 'imports.run'] THEN pg_catalog.jsonb_build_object(
         'needs', v_needs, 'replaces', CASE WHEN v_replaces THEN v_people -> 'replaces' END,
         'clears', CASE WHEN v_clears THEN v_people -> 'clears' END,
         -- The change since which each of these numbers stands for the same people. A Clear that waits
         -- on the page for another choice is only sent while this is still what the person saw.
         'clears_since', CASE WHEN v_clears THEN (
           SELECT pg_catalog.jsonb_object_agg(t.key, t.value -> 'revision')
             FROM pg_catalog.jsonb_each(v_people -> 'clear_targets') AS t) END,
         'clears_confirmed', CASE WHEN v_clears THEN tenant_guard.import_clears_confirmed(v_import) END)
       ELSE '{}'::jsonb END
    || pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'people_saved', tenant_guard.import_people_saved(v_import),
    'rows_kept', v_import.finished_at IS NOT NULL AND EXISTS (
      SELECT FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = v_import.tenant_id
         AND s.environment = v_import.environment
         AND s.import_id = v_import.id
         AND s.plan_revision = v_import.plan_revision),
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
    'people', CASE WHEN v_ready THEN v_people - 'replaces' - 'clears' - 'clear_targets' END,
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
                 || CASE WHEN m.confirmed AND c.value ->> 'field' IS NOT NULL THEN coalesce((
                      SELECT pg_catalog.jsonb_build_object('mode', k.item -> 'mode')
                        FROM pg_catalog.jsonb_array_elements(v_import.column_modes) AS k (item)
                       WHERE k.item -> 'column' = c.value -> 'column'
                         AND k.item -> 'field' = c.value -> 'field'), '{}'::jsonb)
                      || CASE WHEN EXISTS (
                           SELECT FROM pg_catalog.jsonb_array_elements(v_import.column_clears) AS k (item)
                            WHERE k.item -> 'column' = c.value -> 'column'
                              AND k.item -> 'field' = c.value -> 'field')
                         THEN '{"clears": true}'::jsonb ELSE '{}'::jsonb END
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

CREATE OR REPLACE FUNCTION tenant_guard.request_waiting_import(
  p_tenant_id uuid,
  p_dispatch_request_id uuid
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_request_id uuid;
  v_end record;
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM r.id
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import'
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  -- A delivery that died before reporting an abandoned filing is picked up by the scan.
  IF EXISTS (
    SELECT FROM public.workflow_dispatch_requests AS r
      JOIN public.imports_migration_imports AS i
        ON i.tenant_id = r.tenant_id AND i.id::text = r.subject_id AND i.environment = private.imports_environment()
     WHERE r.id = p_dispatch_request_id AND r.tenant_id = p_tenant_id AND r.status = 'dead_letter'
       AND i.finished_at IS NOT NULL AND NOT i.filing_given_up AND i.written_count > 0
       AND NOT EXISTS (
         SELECT FROM public.workflow_dispatch_requests AS next
          WHERE next.tenant_id = r.tenant_id AND next.subject_id = r.subject_id
            AND next.subject_type = r.subject_type AND next.created_at > r.created_at)) THEN
    v_answer := tenant_guard.give_up_import(p_tenant_id, p_dispatch_request_id, NULL);
    IF v_answer ? 'failure' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'nothing_to_request', 'tenant_id', p_tenant_id, 'failure', v_answer -> 'failure');
    END IF;
  END IF;

  -- The request may be one of an import that is over. The import that runs is the one to help.
  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.status IN ('importing', 'stopping')
     FOR UPDATE OF i;

  v_end := tenant_guard.give_up_running_import(v_import);
  v_request_id := coalesce(v_end.request_id, tenant_guard.request_next_import(p_tenant_id));
  v_answer := pg_catalog.jsonb_build_object('tenant_id', p_tenant_id);
  IF v_end.failure IS NOT NULL THEN
    v_answer := v_answer || pg_catalog.jsonb_build_object('failure', v_end.failure);
  END IF;

  IF v_request_id IS NULL THEN
    RETURN v_answer || pg_catalog.jsonb_build_object('outcome', 'nothing_to_request');
  END IF;

  RETURN (
    SELECT v_answer || pg_catalog.jsonb_build_object('outcome', 'requested', 'request', pg_catalog.to_jsonb(r))
      FROM public.workflow_dispatch_requests AS r
     WHERE r.id = v_request_id
       AND r.tenant_id = p_tenant_id);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.list_given_up_import_starts(
  p_limit integer
)
RETURNS jsonb
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('tenant_id', g.tenant_id, 'request_id', g.id)), '[]'::jsonb)
    FROM (
      SELECT o.tenant_id, o.id
        FROM (
          SELECT DISTINCT ON (r.tenant_id) r.tenant_id, r.id
            FROM public.workflow_dispatch_requests AS r
           WHERE r.status = 'dead_letter'
             AND coalesce(r.dead_letter_at, r.created_at) >= pg_catalog.now() - interval '30 days'
             AND r.workflow_name = 'workflows/chunk.requested'
             AND r.subject_type = 'import'
             AND NOT EXISTS (
               SELECT FROM public.workflow_dispatch_requests AS n
                WHERE n.tenant_id = r.tenant_id
                  AND n.subject_type = r.subject_type
                  AND n.subject_id = r.subject_id
                  AND n.created_at > r.created_at)
           ORDER BY r.tenant_id, r.created_at DESC
        ) AS o
       ORDER BY pg_catalog.random()
       LIMIT GREATEST(p_limit, 0)
    ) AS g;
$$;

DROP FUNCTION public.give_up_held_review(uuid, uuid, bigint);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.give_up_held_review(uuid, uuid, bigint);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.stop_held_review(uuid, uuid, uuid, integer, uuid);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.stop_held_review(uuid, uuid, uuid, uuid, integer, uuid);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION public.settle_held_review(uuid, uuid, bigint, jsonb, text);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.settle_held_review(uuid, uuid, bigint, jsonb, text);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.store_held_review(public.imports_migration_imports, public.imports_migration_held_rows, jsonb);

DROP FUNCTION tenant_guard.release_held_review(public.imports_migration_imports, uuid, text, integer);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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

  IF p_wish = 'cancel' AND (v_import.handed_out_to > 0 OR v_import.saved_before_resume) THEN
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

CREATE OR REPLACE FUNCTION tenant_guard.end_import(p_import public.imports_migration_imports, p_code text, p_handed_out_to integer, p_wrote_part boolean)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_code text := coalesce(p_code, p_import.importing_stopped);
  v_part boolean;
  v_part_rows integer := p_import.partly_saved_count;
  v_written boolean;
  v_ended boolean;
  v_chunk integer;
  v_request uuid;
  v_next uuid;
BEGIN
  -- Claiming a batch does not hand out rows. A stop before that first read has no new receipts to count.
  IF p_import.status IN ('importing', 'stopping') AND p_import.resume_partly_saved_count > 0
     AND p_import.handed_out_to <= (p_import.resume_first_chunk - p_import.resume_chunk_shift - 1)
                                   * tenant_guard.import_chunk_size(p_import) THEN
    v_part_rows := p_import.resume_partly_saved_count;
  END IF;

  v_part := p_wrote_part IS NOT FALSE OR v_part_rows > 0
    OR tenant_guard.import_saved_part(p_import);
  v_written := v_part OR p_import.saved_before_resume
    OR p_import.written_count + p_import.filled_in_count + p_import.kept_saved_count > 0;

  PERFORM pg_catalog.set_config('app.import_open_rows', pg_catalog.jsonb_build_object(
    'import_id', p_import.id, 'no_result', p_import.no_result_count,
    'partly_saved', v_part_rows)::text, true);

  UPDATE public.imports_migration_imports AS i
     SET status = CASE
           WHEN i.status = 'waiting_to_start' AND v_code = 'repeated_failure' THEN 'failed'
           WHEN i.status = 'waiting_to_start' THEN 'stopped'
           WHEN v_written OR v_code = 'write_not_confirmed' THEN 'needs_attention'
           WHEN v_code IN ('cancelled_by_person', 'stopped_by_person') THEN 'stopped'
           WHEN v_code = 'repeated_failure' THEN 'failed'
           ELSE 'needs_attention' END,
         importing_stopped = v_code,
         handed_out_to = p_handed_out_to,
         writing_token = NULL,
         part_saved = v_part,
         finished_at = pg_catalog.clock_timestamp(),
         revision = i.revision + 1,
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_import.tenant_id
     AND i.environment = p_import.environment
     AND i.id = p_import.id
     AND i.status IN ('waiting_to_start', 'importing', 'stopping');
  v_ended := FOUND;
  PERFORM pg_catalog.set_config('app.import_open_rows', '', true);

  IF NOT v_ended THEN
    RETURN NULL;
  END IF;

  -- A delivery that was given up cannot carry the filing. Give it a fresh chunk after
  -- all prior deliveries, so a completed lease never replays the last write as a filing.
  IF p_import.written_count > 0 AND v_code <> 'authority_lost'
     AND NOT tenant_guard.import_still_files_duplicates(p_import.tenant_id, p_import.id)
     AND EXISTS (SELECT FROM tenant_guard.unfiled_import_rows(p_import)) THEN
    SELECT coalesce(pg_catalog.max((r.context ->> 'chunk')::integer), 0) + 1
      INTO v_chunk
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_import.tenant_id AND r.subject_type = 'import'
       AND r.subject_id = p_import.id::text
       AND r.context ->> 'planRevision' = p_import.plan_revision::text;

    INSERT INTO public.workflow_dispatch_requests (
      tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
    ) VALUES (
      p_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import', p_import.id::text,
      'workflow-chunk/import/' || p_import.id::text || '/' || p_import.plan_revision::text || '/' || v_chunk::text,
      pg_catalog.jsonb_build_object(
        'planRevision', p_import.plan_revision, 'chunk', v_chunk, 'actorId', p_import.acting_profile_id)
    ) RETURNING id INTO v_request;
  END IF;

  v_next := tenant_guard.request_next_import(p_import.tenant_id);
  RETURN coalesce(v_request, v_next);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.import_for_assignment(p_import public.imports_migration_imports, p_assignment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN 'imports.prepare' = ANY (held.rights) THEN
           pg_catalog.to_jsonb(p_import) - 'first_finished_at' - 'writing_token' - 'failed_start_token' - 'filing_given_up'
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
           'expired_count', p_import.expired_count,
           'reviewed_count', p_import.reviewed_count,
           'review_left_out_count', p_import.review_left_out_count,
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
           'saved_before_resume', p_import.saved_before_resume,
           'part_saved', p_import.part_saved,
           'finished_at', p_import.finished_at,
           'confirmed_at', p_import.confirmed_at,
           'importing_stopped', p_import.importing_stopped) END
    FROM (SELECT authz.assignment_capabilities(p_assignment_id) AS rights) AS held;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.import_results(i public.imports_migration_imports)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'finished_at', i.finished_at,
    'reversal_deadline', CASE WHEN i.kind IN ('people_import', 'gift_file')
      AND i.finished_at IS NOT NULL
      AND (i.part_saved OR i.written_count + i.filled_in_count + i.kept_saved_count > 0
           OR tenant_guard.import_saved_part(i))
      THEN coalesce(i.first_finished_at, i.finished_at) + interval '720 hours' END,
    'review_deadline', CASE WHEN i.held_count > i.expired_count + i.reviewed_count
      THEN tenant_guard.import_review_ends_at(i) END,
    'review_ended', coalesce(i.held_count > i.expired_count + i.reviewed_count, false)
      AND tenant_guard.import_review_ended(i, pg_catalog.statement_timestamp()),
    'outcomes', CASE WHEN i.confirmed_at IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'added', i.written_count,
      'not_added', i.not_written_count,
      'filled_in', i.filled_in_count,
      'not_filled_in', i.not_filled_in_count,
      'no_change', coalesce(i.no_change_count, 0),
      'kept', coalesce(i.kept_count, 0) - coalesce(i.update_count - i.fill_in_count, 0)
              + i.kept_outcome_count,
      'left_out', coalesce(i.left_out_count, 0) + i.expired_count + i.review_left_out_count,
      'held', coalesce(i.held_count, 0) - i.expired_count - i.reviewed_count,
      'waiting', CASE WHEN i.finished_at IS NULL THEN remaining ELSE 0 END,
      'partly_saved', i.partly_saved_count,
      'no_result', i.no_result_count,
      'not_reached', CASE WHEN i.finished_at IS NOT NULL THEN remaining - i.partly_saved_count - i.no_result_count ELSE 0 END)
    END)
  FROM (SELECT coalesce(i.new_count, 0) + coalesce(i.update_count, 0)
               - i.written_count - i.not_written_count - i.filled_in_count
               - i.not_filled_in_count - i.kept_outcome_count AS remaining) AS pending;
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

  -- Taking the mapping away ends its Clears. An edit of the same file keeps only
  -- choices whose column and field still agree with the new mapping.
  IF OLD.column_clears IS NOT NULL AND NEW.mapping_version IS DISTINCT FROM OLD.mapping_version THEN
    SELECT pg_catalog.jsonb_agg(k.item ORDER BY k.place)
      INTO NEW.column_clears
      FROM public.imports_migration_mapping_versions AS m
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(OLD.column_clears) WITH ORDINALITY AS k (item, place)
     WHERE m.tenant_id = NEW.tenant_id AND m.environment = NEW.environment AND m.import_id = NEW.id
       AND m.version = NEW.mapping_version AND OLD.mapping_version IS NOT NULL
       AND EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(m.columns) AS c (item)
          WHERE c.item -> 'column' = k.item -> 'column' AND c.item -> 'field' = k.item -> 'field');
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
         || coalesce((SELECT pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                               'replaces', c.people -> 'replaces', 'clears', c.people -> 'clears'))
                        FROM public.imports_migration_review_counts AS c
                       WHERE c.tenant_id = OLD.tenant_id AND c.environment = OLD.environment AND c.import_id = OLD.id
                         AND c.plan_revision = OLD.plan_revision), '{}'::jsonb)
  END;

  -- A corrected cell and a step of a Clear wait for the next check and move no row. Only the
  -- command that wrote such an edit or step at this revision takes the last counts with it.
  IF NEW.plan_revision = OLD.plan_revision AND NEW.confirmed_at IS NULL AND NEW.revision <> OLD.revision
     AND (EXISTS (
       SELECT FROM public.imports_migration_plan_edits AS e
        WHERE e.tenant_id = NEW.tenant_id AND e.environment = NEW.environment AND e.import_id = NEW.id
          AND e.plan_revision = NEW.plan_revision AND e.revision = NEW.revision AND e.column_number > 0)
          OR EXISTS (
       SELECT FROM public.imports_migration_import_steps AS s
        WHERE s.tenant_id = NEW.tenant_id AND s.environment = NEW.environment AND s.import_id = NEW.id
          AND s.revision = NEW.revision AND s.clear_choice IS NOT NULL)) THEN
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
                      'left_out_fields', NULL, 'address_open', b.address_open, 'related', b.related, 'set_records', NULL,
                      'excluded', b.excluded, 'address_from_service', b.from_service,
                      'rows', b.found, 'last_row', b.last_row)) END AS records
          FROM (
            SELECT r.planned, coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false) AS multiple,
                   r.address_role IS NOT DISTINCT FROM 'open' AS address_open, r.related_row IS NOT NULL AS related,
                   r.reason_code, r.refused_choice, r.content ? 'excluded' AS excluded,
                   coalesce((r.content ->> 'address_from_service')::boolean, false) AS from_service,
                   pg_catalog.bool_or(r.record_id IS NOT NULL OR r.left_out_fields IS NOT NULL
                      OR (linked.any_match AND (r.address_role IS NOT NULL OR r.related_row IS NOT NULL))) AS matched,
                   pg_catalog.count(*) AS found, pg_catalog.max(r.row_number) AS last_row
              FROM public.imports_migration_staged_rows AS r
             CROSS JOIN (SELECT EXISTS (
               SELECT FROM public.imports_migration_staged_rows AS m WHERE m.tenant_id = NEW.tenant_id AND m.environment = NEW.environment
                  AND m.import_id = NEW.id AND m.plan_revision = NEW.plan_revision AND m.record_id IS NOT NULL) AS any_match) AS linked
             WHERE r.tenant_id = NEW.tenant_id AND r.environment = NEW.environment
               AND r.import_id = NEW.id AND r.plan_revision = NEW.plan_revision
             GROUP BY GROUPING SETS ((r.planned), ()), coalesce(pg_catalog.cardinality(r.fitted_record_ids) > 1, false),
                      r.reason_code, r.refused_choice, (r.address_role IS NOT DISTINCT FROM 'open'), (r.related_row IS NOT NULL),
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

DROP FUNCTION private.import_reversal_deadline(timestamptz);

DROP FUNCTION tenant_guard.import_wrote(public.imports_migration_imports);

DROP FUNCTION public.read_held_review(uuid, uuid, bigint, boolean);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.read_held_review(uuid, uuid, bigint, boolean);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import_write(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_import_id uuid,
  p_plan_revision integer,
  p_acting_profile_id uuid,
  p_row_number integer
)
RETURNS text
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_end bigint;
BEGIN
  v_held := tenant_guard.hold_import(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_held.outcome IS DISTINCT FROM 'held' THEN
    RETURN v_held.outcome;
  END IF;

  v_import := v_held.import;
  v_lease := v_held.lease;
  v_end := v_lease.chunk_key::bigint * v_lease.chunk_size;
  IF (v_import.id = p_import_id
      AND v_import.plan_revision = p_plan_revision
      AND v_import.acting_profile_id = p_acting_profile_id
      AND v_import.writing_token = p_fencing_token
      AND v_import.handed_out_to = v_end
      AND (v_import.status = 'importing' OR
           (v_import.status = 'stopping' AND v_import.importing_stopped = 'stopped_by_person'))
      AND v_lease.lease_expires_at > pg_catalog.clock_timestamp()
      AND EXISTS (
        SELECT FROM public.imports_migration_staged_rows AS s
         WHERE s.tenant_id = v_import.tenant_id
           AND s.environment = v_import.environment
           AND s.import_id = v_import.id
           AND s.plan_revision = v_import.plan_revision
           AND s.row_number = p_row_number
           AND NOT s.omitted_at_confirmation
           AND s.position > v_end - v_lease.chunk_size
           AND s.position <= v_end
           AND (s.planned IN ('new', 'fill_in')
                OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb))
           AND NOT EXISTS (
             SELECT FROM public.imports_migration_row_outcomes AS o
              WHERE o.tenant_id = s.tenant_id
                AND o.environment = s.environment
                AND o.import_id = s.import_id
                AND o.row_number = s.row_number))) IS NOT TRUE THEN
    RETURN 'refused';
  END IF;

  RETURN 'held';
END;
$$;

DROP FUNCTION tenant_guard.hold_held_row_write(uuid, uuid, bigint, uuid, integer, uuid, integer);

DROP FUNCTION tenant_guard.hold_held_review(uuid, uuid, bigint, boolean, boolean);

DROP FUNCTION tenant_guard.held_review_row(public.imports_migration_held_rows, jsonb, text[], jsonb);

DROP FUNCTION public.bring_in_held_import_row(uuid, uuid, uuid, uuid, integer, jsonb, boolean);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DROP FUNCTION tenant_guard.bring_in_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, jsonb, boolean);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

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

  IF p_source = 'plan_edit_values' THEN
    RETURN QUERY
    SELECT i.id, 'plan_edit_cell_values'::public.imports_migration_retention_class,
           ARRAY['plan_edit_cell_values'],
           private.imports_deletion_date('plan_edit_cell_values', pg_catalog.jsonb_build_object(
             'reversal_window_ends_at', coalesce(i.first_finished_at, i.finished_at) + interval '720 hours')),
           CASE WHEN i.finished_at IS NULL THEN 'in_use' END
      FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment()
       AND i.confirmed_at IS NOT NULL
       AND (p_only IS NULL OR i.id = p_only)
       AND (p_after IS NULL OR i.id > p_after)
       AND EXISTS (SELECT FROM public.imports_migration_plan_edit_values AS v
                    WHERE v.tenant_id = i.tenant_id AND v.environment = i.environment AND v.import_id = i.id)
     ORDER BY i.id LIMIT p_limit;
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
           WHEN 'import_draft' THEN tenant_guard.draft_discard_due(i)
           WHEN 'run_staging' THEN private.imports_deletion_date('run_staging', pg_catalog.jsonb_build_object(
             'committed_at', coalesce(i.first_finished_at, i.finished_at), 'final_run', false, 'tenant_closed_at', v_closed))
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
     SELECT (CASE WHEN i.confirmed_at IS NULL THEN
                    CASE WHEN i.kind IN ('people_import', 'gift_file')
                              AND (i.status <> 'discarded' OR s.staged) THEN 'import_draft' END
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

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.expire_held_import_rows(p_tenant_id uuid, p_dispatch_request_id uuid, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_import public.imports_migration_imports%ROWTYPE;
  v_rows integer;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_limit IS NULL OR p_limit NOT BETWEEN 1 AND 1000 THEN
    RAISE EXCEPTION 'imports: between 1 and 1000 rows are left out at a time' USING ERRCODE = '22023';
  END IF;

  PERFORM r.id
    FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id
     AND r.tenant_id = p_tenant_id
     AND r.product_area = 'imports-migration'
     FOR NO KEY UPDATE OF r;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant' USING ERRCODE = '42501';
  END IF;

  SELECT i.*
    INTO v_import
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.expired_count + i.reviewed_count < i.held_count
     AND tenant_guard.import_review_ended(i, pg_catalog.clock_timestamp())
     AND EXISTS (
       SELECT FROM public.imports_migration_held_rows AS h
        WHERE h.tenant_id = i.tenant_id
          AND h.environment = i.environment
          AND h.import_id = i.id
          AND h.plan_revision = i.plan_revision
          AND h.state = 'held')
   ORDER BY coalesce(i.first_finished_at, i.finished_at), i.id
   LIMIT 1
     FOR UPDATE OF i;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'nothing_due', 'tenant_id', p_tenant_id);
  END IF;

  -- Row numbers are unique within this locked plan. The last number in the
  -- batch bounds one update even when other holds have already been reviewed.
  WITH still_held AS (
    SELECT h.row_number
      FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id
       AND h.environment = v_import.environment
       AND h.import_id = v_import.id
       AND h.plan_revision = v_import.plan_revision
       AND h.state = 'held'
     ORDER BY h.row_number
     LIMIT p_limit
  )
  UPDATE public.imports_migration_held_rows AS h
     SET state = 'expired'
   WHERE h.tenant_id = v_import.tenant_id
     AND h.environment = v_import.environment
     AND h.import_id = v_import.id
     AND h.plan_revision = v_import.plan_revision
     AND h.state = 'held'
     AND h.row_number <= (SELECT pg_catalog.max(s.row_number) FROM still_held AS s);
  GET DIAGNOSTICS v_rows = ROW_COUNT;

  UPDATE public.imports_migration_imports AS i
     SET expired_count = i.expired_count + v_rows
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'expired', 'tenant_id', v_import.tenant_id, 'import_id', v_import.id, 'rows', v_rows);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.leave_out_held_import_row(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_row_number integer, p_record_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_repeated boolean;
  v_revision integer;
  v_state text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_ctx.actor_id := p_actor_user_id;
  v_ctx.tenant_id := p_tenant_id;
  v_ctx.assignment_id := p_membership_id;
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.prepare');

  IF (authz.assignment_capabilities(v_ctx.assignment_id)
      @> ARRAY['imports.view', 'imports.prepare', 'imports.run']) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: only Manage reviews held rows' USING ERRCODE = '42501';
  END IF;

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

  IF (SELECT s.is_on
        FROM public.imports_migration_switch_changes AS s
       WHERE s.tenant_id = v_ctx.tenant_id
         AND s.environment = v_environment
         AND s.target = v_import.kind
       ORDER BY s.revision DESC
       LIMIT 1) IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_switched_on');
  END IF;

  IF v_import.confirmed_at IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  IF (p_operation_id <> '00000000-0000-0000-0000-000000000000'
      AND p_row_number > 0 AND p_record_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a review has an operation, a row and the matched person' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.concat_ws(':', 'imports_held_review', v_import.tenant_id, v_import.environment, p_operation_id), 0));

  SELECT pg_catalog.bool_and((r.import_id, r.plan_revision, r.row_number, r.actor_id, r.decision)
                             = (v_import.id, v_import.plan_revision, p_row_number, v_ctx.actor_id, 'leave_out')),
         pg_catalog.max(r.import_revision)
    INTO v_repeated, v_revision
    FROM public.imports_migration_held_reviews AS r
   WHERE r.tenant_id = v_import.tenant_id
     AND r.environment = v_import.environment
     AND r.operation_id = p_operation_id;

  IF NOT v_repeated THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  IF v_repeated IS NULL THEN
    SELECT h.state
      INTO v_state
      FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id
       AND h.environment = v_import.environment
       AND h.import_id = v_import.id
       AND h.plan_revision = v_import.plan_revision
       AND h.row_number = p_row_number
       AND h.record_id = p_record_id
       FOR UPDATE OF h;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'held_row_not_found');
    END IF;

    -- A new operation of the same person with the same decision is the same review.
    IF v_state = 'reviewed' THEN
      SELECT r.import_revision
        INTO v_revision
        FROM public.imports_migration_held_reviews AS r
       WHERE r.tenant_id = v_import.tenant_id
         AND r.environment = v_import.environment
         AND r.import_id = v_import.id
         AND r.plan_revision = v_import.plan_revision
         AND r.row_number = p_row_number
         AND r.actor_id = v_ctx.actor_id
         AND r.decision = 'leave_out';

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'already_reviewed');
      END IF;

      v_repeated := true;
    END IF;
  END IF;

  -- The first answer named the revision the import had then, and Resume raises it.
  IF v_repeated THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'existing',
      'import', pg_catalog.to_jsonb(v_import) || pg_catalog.jsonb_build_object('revision', v_revision),
      'tenant_id', v_import.tenant_id);
  END IF;

  IF v_state = 'expired' OR tenant_guard.import_review_ended(v_import, pg_catalog.clock_timestamp()) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_time_over');
  END IF;

  IF tenant_guard.import_review_ends_at(v_import) IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  INSERT INTO public.imports_migration_held_reviews (
    tenant_id, environment, import_id, plan_revision, row_number, operation_id, import_revision,
    decision, outcome, actor_id, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, p_row_number,
    p_operation_id, v_import.revision, 'leave_out', 'left_out', v_ctx.actor_id, 'run_evidence'
  );

  UPDATE public.imports_migration_held_rows AS h
     SET state = 'reviewed'
   WHERE h.tenant_id = v_import.tenant_id
     AND h.environment = v_import.environment
     AND h.import_id = v_import.id
     AND h.plan_revision = v_import.plan_revision
     AND h.row_number = p_row_number;

  UPDATE public.imports_migration_imports AS i
     SET reviewed_count = i.reviewed_count + 1,
         review_left_out_count = i.review_left_out_count + 1
   WHERE i.tenant_id = v_import.tenant_id
     AND i.environment = v_import.environment
     AND i.id = v_import.id
  RETURNING i.* INTO STRICT v_import;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'import', pg_catalog.to_jsonb(v_import), 'tenant_id', v_import.tenant_id);
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_held_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'held' THEN
      RAISE EXCEPTION 'imports_migration_held_row_starts_held' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  IF (NEW.tenant_id, NEW.environment, NEW.import_id, NEW.plan_revision, NEW.row_number, NEW.record_id,
      NEW.record_revision, NEW.prepared_by, NEW.held_at, NEW.retention_class)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.import_id, OLD.plan_revision, OLD.row_number, OLD.record_id,
      OLD.record_revision, OLD.prepared_by, OLD.held_at, OLD.retention_class) THEN
    RAISE EXCEPTION 'imports_migration_held_row_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF NEW.state <> OLD.state AND NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = NEW.tenant_id
       AND i.environment = NEW.environment
       AND i.id = NEW.import_id
       AND i.plan_revision = NEW.plan_revision
       AND i.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'imports_migration_held_row_is_not_of_the_confirmed_plan' USING ERRCODE = '23514';
  END IF;

  IF NEW.state = 'reviewed' AND OLD.state <> 'reviewed' AND NOT EXISTS (
    SELECT FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = NEW.tenant_id
       AND r.environment = NEW.environment
       AND r.import_id = NEW.import_id
       AND r.plan_revision = NEW.plan_revision
       AND r.row_number = NEW.row_number) THEN
    RAISE EXCEPTION 'imports_migration_held_row_has_no_review' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.guard_first_importer_start()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('imports_active:' || NEW.tenant_id::text, 0));

  IF EXISTS (
    SELECT FROM tenant_guard.running_heavy_job(NEW.tenant_id) AS j WHERE j.import_id IS NOT NULL
  ) OR tenant_guard.import_still_files_duplicates(NEW.tenant_id) THEN
    RAISE EXCEPTION 'people_import_running' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.running_heavy_job(p_tenant_id uuid)
RETURNS TABLE (import_id uuid, kind text, started_at timestamptz, started_by_name text)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT i.id, i.kind, i.started_at,
         tenant_guard.import_person_name(i.tenant_id, i.confirmed_by)
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.environment = private.imports_environment()
     AND i.status IN ('importing', 'stopping')
  UNION ALL
  (SELECT NULL, NULL, NULL, NULL
     FROM private.import_batches AS b
    WHERE b.tenant_id = p_tenant_id
      AND (b.state IN ('committing', 'reversing')
           OR (b.state = 'paused' AND b.phase IN ('apply', 'reverse')))
    LIMIT 1);
$$;

DROP FUNCTION tenant_guard.held_review_saved(public.imports_migration_held_reviews);
DROP FUNCTION tenant_guard.import_with_open_review(uuid);

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL AND (
   record_type = 'imports_migration_held_review_requests'
   OR (record_type = 'imports_migration_held_rows' AND field_key IN ('review_request_id', 'review_email_match',
       'review_changes', 'review_household_rows', 'review_handed_out', 'review_code'))
   OR (record_type = 'imports_migration_held_reviews' AND field_key IN ('matched_record_id', 'changed',
       'left_out_fields', 'captured_effects'))
   OR (record_type = 'imports_migration_imports' AND field_key IN ('review_filled_in_count', 'review_not_filled_in_count',
       'review_kept_count', 'review_no_change_count', 'review_saved_at', 'reversal_deadline')));

ALTER TABLE public.imports_migration_imports
  DROP COLUMN reversal_deadline, DROP COLUMN review_saved_at, DROP COLUMN review_filled_in_count, DROP COLUMN review_not_filled_in_count,
  DROP COLUMN review_kept_count, DROP COLUMN review_no_change_count;
ALTER TABLE public.imports_migration_held_reviews
  DROP COLUMN matched_record_id, DROP COLUMN changed, DROP COLUMN left_out_fields, DROP COLUMN captured_effects;
ALTER TABLE public.imports_migration_held_rows
  DROP COLUMN review_request_id, DROP COLUMN review_email_match, DROP COLUMN review_changes,
  DROP COLUMN review_household_rows, DROP COLUMN review_handed_out, DROP COLUMN review_code;
DROP TABLE public.imports_migration_held_review_requests;
DROP FUNCTION private.ordered_held_review_rows(integer[]);

NOTIFY pgrst, 'reload schema';

COMMIT;
