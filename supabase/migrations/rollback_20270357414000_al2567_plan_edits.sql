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
CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_rows(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_group text,
  p_reason_code text,
  p_problem_code text,
  p_search text,
  p_outcome text,
  p_after_row integer,
  p_limit integer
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', page.planned,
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
                 'decision', page.decision,
                 'decision_id', last.revision,
                 'decided_by_viewer', last.actor_id = v_ctx.actor_id,
                 'outcome_code', written.reason_code)
               ORDER BY page.row_number), '[]'::jsonb)
        FROM (
          SELECT s.*
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL OR s.planned = p_group)
             AND s.row_number > p_after_row
             AND (p_reason_code IS NULL OR s.reason_code = p_reason_code)
             AND (p_problem_code IS NULL
                  OR s.content -> 'problems' @> pg_catalog.jsonb_build_array(
                       pg_catalog.jsonb_build_object('code', p_problem_code)))
             AND (p_search IS NULL OR EXISTS (
               SELECT FROM pg_catalog.jsonb_array_elements(coalesce(
                        CASE s.planned WHEN 'needs_fixing' THEN s.content -> 'cells'
                                       ELSE s.content -> 'effects' END, '[]'::jsonb)) AS c (cell)
                WHERE pg_catalog.strpos(
                        pg_catalog.lower(c.cell ->> 'value'), pg_catalog.lower(p_search)) > 0))
             AND (p_outcome IS NULL OR EXISTS (
               SELECT FROM public.imports_migration_row_outcomes AS o
                WHERE o.tenant_id = s.tenant_id
                  AND o.environment = s.environment
                  AND o.import_id = s.import_id
                  AND o.row_number = s.row_number
                  AND o.outcome = p_outcome))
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
        ) AS last ON true
        LEFT JOIN public.imports_migration_row_outcomes AS written
          ON written.tenant_id = page.tenant_id
         AND written.environment = page.environment
         AND written.import_id = page.import_id
         AND written.row_number = page.row_number));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.read_import_review_records(
  p_tenant_id uuid,
  p_membership_id uuid,
  p_actor_user_id uuid,
  p_import_id uuid,
  p_plan_revision integer,
  p_group text,
  p_outcome text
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

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT s.record_id, s.reason_code, s.refused_choice, pg_catalog.count(*) AS found,
                 pg_catalog.max(s.row_number) AS last_row
            FROM public.imports_migration_staged_rows AS s
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND s.planned = p_group
             AND (p_outcome IS NULL OR EXISTS (
               SELECT FROM public.imports_migration_row_outcomes AS o
                WHERE o.tenant_id = s.tenant_id
                  AND o.environment = s.environment
                  AND o.import_id = s.import_id
                  AND o.row_number = s.row_number
                  AND o.outcome = p_outcome))
           GROUP BY s.record_id, s.reason_code, s.refused_choice
        ) AS r));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.stage_import_plan_rows(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_first_position integer,
  p_rows jsonb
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
    file_source_id, content_key, retention_class
  )
  SELECT v_import.tenant_id, v_import.environment, v_import.id, v_import.checking_revision,
         (r.item #>> '{content,ordinal}')::integer, p_first_position + r.place::integer - 1,
         CASE r.item #>> '{content,disposition}' WHEN 'proposed' THEN 'checking' ELSE 'needs_fixing' END,
         r.item -> 'content', r.item ->> 'source_id', r.item ->> 'content_key', 'run_staging'
    FROM pg_catalog.jsonb_array_elements(p_rows) WITH ORDINALITY AS r (item, place)
  ON CONFLICT (tenant_id, environment, import_id, plan_revision, row_number) DO NOTHING;

  RETURN pg_catalog.jsonb_build_object('outcome', 'staged', 'tenant_id', v_import.tenant_id);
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
                 'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed)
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
               'policy_revision', p.content::json #>> '{revisions,policy}')
        FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', s.row_number, 'source_id', s.file_source_id, 'effects', s.content -> 'effects')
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

CREATE OR REPLACE FUNCTION tenant_guard.record_import_plan_rows(
  p_tenant_id uuid,
  p_dispatch_request_id uuid,
  p_fencing_token bigint,
  p_rows jsonb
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

  v_from := (v_lease.chunk_key::bigint - 2) * v_lease.chunk_size;

  WITH given AS (
    SELECT g.*
      FROM pg_catalog.jsonb_to_recordset(p_rows) AS g (
             row_number integer, planned text, reason_code text, record_id uuid, record_revision text,
             matched_by text, match_planned text, changes jsonb, refused_choice text, refused_fields jsonb, problems jsonb)
  ), asked AS (
    SELECT g.row_number, s.content_key, g.reason_code, g.record_id, g.record_revision, g.refused_choice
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
      FROM (SELECT DISTINCT a.content_key, a.reason_code, a.record_id, a.record_revision, a.refused_choice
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
    'import', pg_catalog.to_jsonb(v_import),
    'check_opened', EXISTS (
      SELECT FROM public.imports_migration_plan_revisions AS p
       WHERE p.tenant_id = v_import.tenant_id
         AND p.environment = v_import.environment
         AND p.import_id = v_import.id
         AND p.revision = v_import.checking_revision),
    'mapping', (
      SELECT pg_catalog.jsonb_build_object(
               'version', m.version, 'header_row', m.header_row, 'separator', m.separator,
               'text_encoding', m.text_encoding, 'columns', m.columns, 'confirmed', m.confirmed)
        FROM public.imports_migration_mapping_versions AS m
       WHERE m.tenant_id = v_import.tenant_id
         AND m.environment = v_import.environment
         AND m.import_id = v_import.id
         AND m.version = v_import.mapping_version));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.record_data_import_columns(
  p_tenant_id uuid,
  p_operation_id uuid,
  p_import_id uuid,
  p_expected_revision integer,
  p_header_row integer,
  p_separator text,
  p_text_encoding text,
  p_columns jsonb,
  p_confirmed boolean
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
  v_earlier jsonb;
  v_columns jsonb;
  v_person_id uuid;
  v_now timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'imports.commit');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'imports.commit');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  v_environment := private.imports_environment();
  v_columns := p_columns;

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

  INSERT INTO public.imports_migration_mapping_versions (
    tenant_id, environment, import_id, version, header_row, separator, text_encoding, columns,
    confirmed, retention_class
  )
  VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_version, p_header_row, p_separator,
    p_text_encoding, v_columns, p_confirmed, 'run_staging'
  );

  UPDATE public.imports_migration_imports AS i
     SET mapping_version = v_version,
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

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_staged_row()
RETURNS trigger
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF (NEW.tenant_id, NEW.environment, NEW.import_id, NEW.plan_revision, NEW.row_number, NEW.position,
      NEW.file_source_id, NEW.content_key, NEW.retention_class)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.environment, OLD.import_id, OLD.plan_revision, OLD.row_number, OLD.position,
      OLD.file_source_id, OLD.content_key, OLD.retention_class) THEN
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
$$;
DROP VIEW private.import_review_source;
DROP VIEW private.import_mapped_edits;
DROP TABLE public.imports_migration_plan_edit_values;
DROP TABLE public.imports_migration_plan_edits;
DROP FUNCTION private.require_import_edit_values();
ALTER TABLE public.imports_migration_imports DROP COLUMN edited_plan_revision;
DELETE FROM public.field_policies
 WHERE record_type IN ('imports_migration_plan_edits','imports_migration_plan_edit_values')
    OR (record_type = 'imports_migration_imports' AND field_key = 'edited_plan_revision');
NOTIFY pgrst, 'reload schema';
COMMIT;
