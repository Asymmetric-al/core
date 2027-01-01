-- AL-2584. Takes the list of an import's people and the record of downloads away, only while nobody has
-- downloaded rows or results of an import and no import has changed a person who was in Asym before.
-- Who downloaded can't be worked out again, and whom an import changed can't be either once its staged
-- rows are deleted.
-- LOCK TABLE takes the strongest lock of this file first, so neither is recorded meanwhile. The second
-- check reads the row outcomes under it.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_import_activity, public.imports_migration_row_outcomes IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_import_activity AS a WHERE a.activity <> 'renamed') THEN
    RAISE EXCEPTION 'imports: recorded downloads still in use' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (SELECT FROM public.imports_migration_row_outcomes AS o WHERE o.changed_record_id IS NOT NULL) THEN
    RAISE EXCEPTION 'imports: the people an import changed are still listed' USING ERRCODE = '55000';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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

  -- hold_import locks the import, which the command that adds a person reads FOR SHARE. So the receipt
  -- of a person whose answer got lost is visible here, and the row is never stored as not added.
  WITH recorded AS (
    INSERT INTO public.imports_migration_row_outcomes (
      tenant_id, environment, import_id, row_number, outcome, reason_code, added_record_id, saved_with_kept,
      left_out_fields, chunk_key, retention_class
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
           v_lease.chunk_key + coalesce(v_import.resume_chunk_shift, 0), 'run_evidence'
      FROM pg_catalog.jsonb_to_recordset(p_outcomes)
             AS g (row_number integer, outcome text, reason_code text, added_record_id uuid, saved_with_kept boolean,
                   left_out_fields jsonb)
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
  -- The number of replaced values also shows while rows still wait for a decision.
  v_replaces := (v_import.confirmed_at IS NULL
                 AND v_needs @> '[{"key": "imports.replace_values"}]'::jsonb) IS TRUE;

  IF v_ready OR v_replaces THEN
    v_people := tenant_guard.count_import_people(v_import);
  END IF;

  -- The numbers of the last check go to the same people, for as long as those of this one.
  IF NOT v_replaces THEN
    v_import.replaced_counts := v_import.replaced_counts - 'replaces';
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
         'needs', v_needs, 'replaces', CASE WHEN v_replaces THEN v_people -> 'replaces' END)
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
    'people', CASE WHEN v_ready THEN v_people - 'replaces' END,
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

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept']
                    WHEN p_group = 'left_out' AND v_import.expired_count + v_import.review_left_out_count > 0
                      THEN ARRAY['left_out', 'held']
                    ELSE ARRAY[p_group] END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'revision', v_import.revision,
    'confirmed', v_import.confirmed_at IS NOT NULL,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'row', page.row_number,
                 'group', CASE WHEN page.outcome = 'kept' THEN 'kept'
                               WHEN page.expired OR page.left_out_in_review THEN 'left_out' ELSE page.planned END,
                 'expired', page.expired,
                 'left_out_in_review', page.left_out_in_review,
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
                 'left_out_fields', CASE WHEN page.outcome IS NULL THEN page.left_out_fields ELSE page.outcome_left_out END,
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
          SELECT s.*, o.outcome, o.reason_code AS outcome_code, o.left_out_fields AS outcome_left_out, h.expired, h.left_out_in_review,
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
           CROSS JOIN LATERAL (
             -- Each set is read once. As joins they were looked up by import alone while the
             -- statistics do not know the expired rows yet: all of them for each row.
             SELECT v_import.expired_count > 0 AND s.planned = 'held' AND s.row_number IN (
                      SELECT q.row_number
                        FROM public.imports_migration_held_rows AS q
                       WHERE q.tenant_id = v_import.tenant_id
                         AND q.environment = v_import.environment
                         AND q.import_id = v_import.id
                         AND q.plan_revision = v_import.plan_revision
                         AND q.state = 'expired') AS expired,
                    v_import.review_left_out_count > 0 AND s.planned = 'held' AND s.row_number IN (
                      SELECT q.row_number
                        FROM public.imports_migration_held_reviews AS q
                       WHERE q.tenant_id = v_import.tenant_id
                         AND q.environment = v_import.environment
                         AND q.import_id = v_import.id
                         AND q.plan_revision = v_import.plan_revision
                         AND q.outcome = 'left_out') AS left_out_in_review
           ) AS h
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL
                  OR (s.planned = ANY (v_planned)
                      AND CASE WHEN o.outcome = 'kept' THEN 'kept'
                               WHEN h.expired OR h.left_out_in_review THEN 'left_out'
                               ELSE s.planned END = p_group))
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
                 h.expired, h.left_out_in_review,
                 pg_catalog.count(*) AS found, pg_catalog.max(s.row_number) AS last_row
            FROM private.import_review_source AS s
            LEFT JOIN public.imports_migration_row_outcomes AS o
              ON o.tenant_id = s.tenant_id
             AND o.environment = s.environment
             AND o.import_id = s.import_id
             AND o.row_number = s.row_number
           CROSS JOIN LATERAL (
             -- Each set is read once. As joins they were looked up by import alone while the
             -- statistics do not know the expired rows yet: all of them for each row.
             SELECT v_import.expired_count > 0 AND s.planned = 'held' AND s.row_number IN (
                      SELECT q.row_number
                        FROM public.imports_migration_held_rows AS q
                       WHERE q.tenant_id = v_import.tenant_id
                         AND q.environment = v_import.environment
                         AND q.import_id = v_import.id
                         AND q.plan_revision = v_import.plan_revision
                         AND q.state = 'expired') AS expired,
                    v_import.review_left_out_count > 0 AND s.planned = 'held' AND s.row_number IN (
                      SELECT q.row_number
                        FROM public.imports_migration_held_reviews AS q
                       WHERE q.tenant_id = v_import.tenant_id
                         AND q.environment = v_import.environment
                         AND q.import_id = v_import.id
                         AND q.plan_revision = v_import.plan_revision
                         AND q.outcome = 'left_out') AS left_out_in_review
           ) AS h
           CROSS JOIN LATERAL (
             SELECT coalesce((s.content ->> 'address_from_service')::boolean, false)
           ) AS f (address_from_service)
           WHERE s.tenant_id = v_import.tenant_id
             AND s.environment = v_import.environment
             AND s.import_id = v_import.id
             AND s.plan_revision = v_import.plan_revision
             AND (p_group IS NULL
                  OR (s.planned = ANY (v_planned)
                      AND CASE WHEN o.outcome = 'kept' THEN 'kept'
                               WHEN h.expired OR h.left_out_in_review THEN 'left_out'
                               ELSE s.planned END = p_group))
             AND (p_outcome IS NULL
                  OR o.outcome = p_outcome
                  OR (p_outcome = 'kept'
                      AND s.planned = 'kept'
                      AND NOT s.changes @> '[{"kept": false}]'::jsonb))
           GROUP BY coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false), s.record_id, s.reason_code, s.refused_choice, s.left_out_fields, f.address_from_service, s.content ? 'excluded',
                    h.expired, h.left_out_in_review
        ) AS r));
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
    WHEN 'import_rows_downloaded' THEN 'imports.prepare'
    WHEN 'crm_export_created' THEN 'admin.reports.view'
    WHEN 'support_report_exported' THEN 'admin.dashboard.access'
    WHEN 'receipt_file_downloaded' THEN 'admin.gifts.manage'
    WHEN 'reimbursement_package_downloaded' THEN 'expenses.reimburse'
  END;
  IF v_capability IS NULL
     OR pg_catalog.btrim(COALESCE(p_resource_type, '')) = ''
     OR (p_details IS NOT NULL AND pg_catalog.jsonb_typeof(p_details) <> 'object') THEN
    RAISE EXCEPTION 'The export audit entry is not valid.' USING ERRCODE = '22023';
  END IF;

  IF p_action = 'import_rows_downloaded' THEN
    IF (p_resource_type = 'import' AND p_details - ARRAY['rowCount','heldCount','planRevision'] = '{}'::jsonb
        AND p_details ->> 'rowCount' ~ '^[0-9]+$' AND p_details ->> 'heldCount' ~ '^[0-9]+$'
        AND p_details ->> 'planRevision' ~ '^[0-9]+$'
        AND EXISTS (SELECT FROM public.imports_migration_imports AS i
                     WHERE i.tenant_id = p_tenant_id AND i.environment = private.imports_environment()
                       AND i.id = p_resource_id::uuid AND i.kind = 'people_import'
                       AND i.plan_revision = (p_details ->> 'planRevision')::integer)) IS NOT TRUE THEN
      RAISE EXCEPTION 'The import audit entry is not valid.' USING ERRCODE = '22023';
    END IF;
    p_ip_address := NULL;
    p_user_agent := NULL;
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

DROP FUNCTION tenant_guard.read_import_people(uuid, uuid, uuid, uuid, uuid, integer);

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.import_history(p_import public.imports_migration_imports, p_viewer uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH snap AS (
    SELECT s.prior_history_kinds AS kinds
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
       AND s.prior_history_kinds IS NOT NULL
     ORDER BY s.revision DESC
     LIMIT 1
  ), done AS (
    SELECT s.revision, s.actor_id, s.recorded_at,
           coalesce(
             s.history_kind,
             (SELECT snap.kinds ->> s.revision::text FROM snap),
             CASE
               WHEN s.step = 'rows_decided' AND s.revision IN (
                 SELECT e.revision
                   FROM public.imports_migration_plan_edits AS e
                  WHERE e.tenant_id = p_import.tenant_id
                    AND e.environment = p_import.environment
                    AND e.import_id = p_import.id
                    AND e.edit_kind <> 'exclude') THEN 'rows_corrected'
               WHEN s.step = 'file_recorded' AND NOT EXISTS (
                 SELECT FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = s.tenant_id
                    AND u.environment = s.environment
                    AND u.operation_id = s.operation_id) AND EXISTS (
                 SELECT FROM public.imports_migration_uploads AS u
                  WHERE u.tenant_id = p_import.tenant_id
                    AND u.environment = p_import.environment
                    AND u.id = p_import.file_id) THEN 'file_read_again'
               ELSE s.step END) AS kind
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
    UNION ALL
    SELECT p_import.revision, p_import.checking_actor_id, p_import.checking_started_at, 'check_asked'
     WHERE p_import.checking_started_at IS NOT NULL
    UNION ALL
    -- A discarded draft keeps no open check. Its last step says who had asked for one.
    SELECT s.revision - 1, s.check_asked_by, s.check_asked_at, 'check_asked'
      FROM public.imports_migration_import_steps AS s
     WHERE s.tenant_id = p_import.tenant_id
       AND s.environment = p_import.environment
       AND s.import_id = p_import.id
       AND s.check_asked_at IS NOT NULL
    UNION ALL
    -- One line for each reviewer, decision and revision: reviewers who take turns push no line out.
    SELECT r.import_revision, r.actor_id, pg_catalog.max(r.reviewed_at),
           CASE r.decision WHEN 'leave_out' THEN 'held_rows_left_out' ELSE 'held_rows_brought_in' END
      FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = p_import.tenant_id
       AND r.environment = p_import.environment
       AND r.import_id = p_import.id
     GROUP BY r.import_revision, r.actor_id, r.decision
  ), runs AS (
    SELECT d.*,
           pg_catalog.row_number() OVER (ORDER BY d.revision, d.recorded_at)
           - pg_catalog.row_number() OVER (PARTITION BY d.kind, d.actor_id ORDER BY d.revision, d.recorded_at) AS run
      FROM done AS d
  ), newest AS (
    SELECT r.kind, r.actor_id,
           pg_catalog.min(r.recorded_at) AS first_at,
           pg_catalog.max(r.recorded_at) AS last_at,
           pg_catalog.max(r.revision) AS revision
      FROM runs AS r
     GROUP BY r.kind, r.actor_id, r.run
     ORDER BY pg_catalog.max(r.revision) DESC, pg_catalog.max(r.recorded_at) DESC
     LIMIT 200
  )
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', n.kind, 'name', p.name, 'yours', n.actor_id IS NOT DISTINCT FROM p_viewer,
             'first_at', n.first_at, 'last_at', n.last_at, 'revision', n.revision)
           ORDER BY n.revision, n.last_at), '[]'::jsonb)
    FROM newest AS n
    LEFT JOIN (
      SELECT a.actor_id, CASE WHEN a.actor_id IS NOT NULL THEN tenant_guard.import_person_name(p_import.tenant_id, a.actor_id) END AS name
        FROM (SELECT DISTINCT m.actor_id FROM newest AS m) AS a
    ) AS p ON p.actor_id IS NOT DISTINCT FROM n.actor_id;
$function$;

DROP FUNCTION public.read_import_people(uuid, uuid, uuid, uuid, integer);
DROP FUNCTION tenant_guard.import_people_saved(public.imports_migration_imports);

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND ((record_type = 'imports_migration_row_outcomes' AND field_key = 'changed_record_id')
        OR (record_type = 'imports_migration_import_activity' AND field_key = 'import_revision')
        OR record_type = 'import_result_rows');
ALTER TABLE public.imports_migration_import_activity
  DROP CONSTRAINT imports_migration_import_activity_revision_check,
  DROP CONSTRAINT imports_migration_import_activity_activity_check,
  ADD CONSTRAINT imports_migration_import_activity_activity_check CHECK (activity = 'renamed'),
  DROP COLUMN import_revision;
ALTER TABLE public.imports_migration_row_outcomes
  DROP CONSTRAINT imports_migration_row_outcomes_changed_check,
  DROP COLUMN changed_record_id;

COMMIT;
