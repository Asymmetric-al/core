-- AL-2586. Only before the first effect is stored. Stop the import, review and sweep jobs and restore
-- the earlier application and workers before this step. Let a sweep that has begun finish first, because
-- the earlier rules do not know its fourth source.
-- Recovery. Roll back this transaction on a lock timeout. After an effect is stored, repair forward.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.imports_migration_row_outcomes,
           public.imports_migration_import_effects, public.imports_migration_reversal_prior_values
  IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_import_effects) THEN
    RAISE EXCEPTION 'imports: what an import changed is stored' USING ERRCODE = '55000';
  END IF;
END;
$check$;

CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 15;
$function$;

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
    SELECT FROM pg_catalog.jsonb_to_recordset(p_outcomes) AS g (row_number integer, outcome text, left_out_fields jsonb)
     WHERE g.left_out_fields IS NOT NULL
       AND (g.left_out_fields = '["email"]'::jsonb AND (g.outcome = 'added' OR
            (g.outcome IN ('filled_in', 'kept') AND EXISTS (
              SELECT FROM public.imports_migration_staged_rows AS s
               WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
                 AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
                 AND s.row_number = g.row_number AND s.address_role = 'shares')))) IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: unexpected fields left out by the row' USING ERRCODE = '22023';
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

CREATE OR REPLACE FUNCTION tenant_guard.store_held_review(p_import public.imports_migration_imports, p_held public.imports_migration_held_rows, p_result jsonb)
 RETURNS public.imports_migration_imports
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_line public.imports_migration_held_reviews%ROWTYPE;
  v_parent public.imports_migration_imports%ROWTYPE;
  v_outcome text := p_result ->> 'outcome';
  v_reason text := p_result ->> 'reason_code';
  v_changed boolean := p_result -> 'changed' = 'true'::jsonb;
  v_kept boolean := coalesce(p_result -> 'saved_with_kept' = 'true'::jsonb, false);
  v_write boolean := p_held.review_changes @> '[{"kept":false}]'::jsonb;
  v_keep boolean;
BEGIN
  SELECT EXISTS (
    SELECT FROM pg_catalog.jsonb_array_elements(p_held.review_changes) AS c(item)
     WHERE c.item -> 'kept' = 'true'::jsonb AND NOT (c.item ? 'alreadyRestricted')) INTO v_keep;

  IF (p_held.review_handed_out AND pg_catalog.jsonb_typeof(p_result) = 'object'
      AND p_result - ARRAY['row_number','outcome','reason_code','added_record_id','changed',
                           'saved_with_kept','left_out_fields'] = '{}'::jsonb
      AND p_result -> 'row_number' = pg_catalog.to_jsonb(p_held.row_number)
      AND p_result -> 'added_record_id' = 'null'::jsonb
      AND pg_catalog.jsonb_typeof(p_result -> 'changed') = 'boolean'
      AND (p_result -> 'reason_code' = 'null'::jsonb OR v_reason IN (
        'value_not_accepted','changed_since_check','email_taken','restriction_not_saved','owner_refused',
        'restriction_partly_saved','row_unfinished','nothing_written','same_person_in_file','fields_not_editable'))
      AND (NOT p_result ? 'saved_with_kept' OR (v_outcome = 'kept'
           AND pg_catalog.jsonb_typeof(p_result -> 'saved_with_kept') = 'boolean'))
      AND (NOT p_result ? 'left_out_fields' OR (p_result -> 'left_out_fields' = '["email"]'::jsonb
           AND v_outcome IN ('filled_in','kept')))
      AND CASE v_outcome
        WHEN 'no_change' THEN NOT v_write AND NOT v_keep AND NOT v_changed AND v_reason IS NULL
        WHEN 'filled_in' THEN v_write AND NOT v_keep
        WHEN 'kept' THEN (v_keep OR v_write) AND (NOT v_kept OR v_write) AND (NOT v_changed OR v_kept)
        WHEN 'not_filled_in' THEN v_write AND v_reason IS NOT NULL
          AND (NOT v_changed OR v_reason IN ('restriction_partly_saved','row_unfinished'))
        ELSE false END) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: the result must match the handed-out row' USING ERRCODE = '22023';
  END IF;

  INSERT INTO public.imports_migration_held_reviews
    (tenant_id, environment, import_id, plan_revision, row_number, operation_id, import_revision,
     decision, outcome, reason_code, saved_with_kept, actor_id, retention_class, matched_record_id,
     changed, left_out_fields, captured_effects)
  SELECT q.tenant_id, q.environment, q.import_id, q.plan_revision, p_held.row_number, q.operation_id,
         q.import_revision, 'bring_in', v_outcome, v_reason, v_kept, q.actor_id, 'run_evidence', p_held.record_id,
         v_outcome = 'filled_in' OR v_changed, p_result -> 'left_out_fields',
         CASE WHEN NOT v_write THEN 0 END
    FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = p_import.tenant_id AND q.environment = p_import.environment
     AND q.import_id = p_import.id AND q.plan_revision = p_import.plan_revision
     AND q.request_id = p_held.review_request_id AND p_held.row_number = ANY(q.rows)
     AND NOT EXISTS (
       SELECT FROM public.imports_migration_row_outcomes AS o
        WHERE o.tenant_id = q.tenant_id AND o.environment = q.environment
          AND o.import_id = q.import_id AND o.row_number = p_held.row_number)
  RETURNING * INTO STRICT v_line;

  UPDATE public.imports_migration_held_rows AS h SET state = 'reviewed'
   WHERE h.tenant_id = v_line.tenant_id AND h.environment = v_line.environment
     AND h.import_id = v_line.import_id AND h.plan_revision = v_line.plan_revision
     AND h.row_number = v_line.row_number AND h.review_request_id = p_held.review_request_id
     AND h.state = 'held' AND h.review_code IS NULL AND h.review_handed_out;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: this review is no longer open' USING ERRCODE = '55000';
  END IF;

  UPDATE public.imports_migration_imports AS i SET
    reviewed_count = i.reviewed_count + 1,
    review_filled_in_count = i.review_filled_in_count + (v_outcome = 'filled_in')::integer,
    review_not_filled_in_count = i.review_not_filled_in_count + (v_outcome = 'not_filled_in')::integer,
    review_no_change_count = i.review_no_change_count + (v_outcome = 'no_change')::integer,
    review_kept_count = i.review_kept_count + (v_outcome = 'kept')::integer,
    review_saved_at = coalesce(i.review_saved_at,
      CASE WHEN tenant_guard.held_review_saved(v_line) THEN v_line.reviewed_at END)
   WHERE i.tenant_id = v_line.tenant_id AND i.environment = v_line.environment
     AND i.id = v_line.import_id AND i.plan_revision = v_line.plan_revision
  RETURNING i.* INTO STRICT v_parent;
  RETURN v_parent;
END;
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
    ARRAY['imports_migration_plan_edit_values', 'imports_migration_plan_edits',
          'imports_migration_held_rows', 'imports_migration_plan_decisions', 'imports_migration_staged_rows',
          'imports_migration_review_counts', 'imports_migration_plan_revisions', 'imports_migration_mapping_versions']),
  ('uploads', 2, 'daily',
    ARRAY['unfinished_upload', 'import_file', 'import_draft']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_uploads']),
  ('plan_edit_values', 3, 'daily',
    ARRAY['plan_edit_cell_values']::public.imports_migration_retention_class[],
    ARRAY['imports_migration_plan_edit_values']);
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
           WHEN k.artifact_class = 'run_staging'
                AND i.id = tenant_guard.import_with_open_review(i.tenant_id) THEN 'in_use'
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

  IF p_source = 'plan_edit_values' THEN
    RETURN (SELECT coalesce(pg_catalog.sum(pg_catalog.pg_column_size(v.*)), 0)
              FROM public.imports_migration_plan_edit_values AS v
             WHERE v.tenant_id = p_tenant_id AND v.environment = v_environment AND v.import_id = p_artifact_id);
  END IF;

  IF p_source <> 'imports' THEN
    RAISE EXCEPTION 'imports: the source is not known' USING ERRCODE = '22023';
  END IF;

  RETURN coalesce((
    SELECT pg_catalog.sum(z.bytes)
      FROM (
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_plan_edits AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
           AND EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL)
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_plan_edit_values AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
           AND EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL)
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) AS bytes FROM public.imports_migration_held_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_decisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_staged_rows AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_review_counts AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_plan_revisions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
        UNION ALL
        SELECT pg_catalog.pg_column_size(t.*) FROM public.imports_migration_mapping_versions AS t
         WHERE t.tenant_id = p_tenant_id AND t.environment = v_environment AND t.import_id = p_artifact_id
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
  v_generation text;
  v_left integer := p_limit;
  v_gone integer;
BEGIN
  IF p_source = 'uploads' THEN
    SELECT u.generation INTO v_generation
      FROM public.imports_migration_uploads AS u
      JOIN public.imports_migration_imports AS i
        ON i.tenant_id = u.tenant_id AND i.environment = u.environment AND i.id = u.import_id
     WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id
       AND u.retention_class = 'import_file' AND i.status = 'discarded'
       AND i.confirmed_at IS NULL AND i.discarded_at <= pg_catalog.clock_timestamp()
       FOR UPDATE OF u;
    IF NOT FOUND OR private.remove_discarded_import_file(
        p_tenant_id, v_environment, p_artifact_id, v_generation) IS NOT TRUE THEN
      RAISE EXCEPTION 'imports: custody has not confirmed that the file is gone' USING ERRCODE = '55000';
    END IF;

    DELETE FROM public.imports_migration_uploads AS u
     WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment
       AND u.id = p_artifact_id AND u.generation = v_generation;

    RETURN NOT EXISTS (
      SELECT FROM public.imports_migration_uploads AS u
       WHERE u.tenant_id = p_tenant_id AND u.environment = v_environment AND u.id = p_artifact_id);
  END IF;

  IF p_source NOT IN ('imports', 'plan_edit_values') OR (p_limit > 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a known source and a piece size are required' USING ERRCODE = '22023';
  END IF;

  IF p_source = 'imports' AND EXISTS (
    SELECT FROM public.imports_migration_imports AS i WHERE i.tenant_id = p_tenant_id
       AND i.environment = v_environment AND i.id = p_artifact_id AND i.confirmed_at IS NULL
       AND i.status <> 'discarded') THEN
    RAISE EXCEPTION 'imports: the draft must end first' USING ERRCODE = '55000';
  END IF;

  IF p_source = 'plan_edit_values' AND NOT EXISTS (
    SELECT FROM public.imports_migration_imports AS i
     WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
       AND i.id = p_artifact_id AND i.confirmed_at IS NOT NULL) THEN
    RAISE EXCEPTION 'imports: the values belong to a draft' USING ERRCODE = '22023';
  END IF;

  IF p_source = 'plan_edit_values' OR EXISTS (SELECT FROM public.imports_migration_imports AS i
               WHERE i.tenant_id = p_tenant_id AND i.environment = v_environment
                 AND i.id = p_artifact_id AND i.confirmed_at IS NULL) THEN
    DELETE FROM public.imports_migration_plan_edit_values AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_plan_edit_values AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    v_left := v_left - v_gone;

    IF p_source = 'plan_edit_values' THEN
      RETURN NOT EXISTS (SELECT FROM public.imports_migration_plan_edit_values AS d
                          WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id);
    END IF;

    DELETE FROM public.imports_migration_plan_edits AS t
     WHERE t.ctid = ANY (ARRAY(
       SELECT d.ctid FROM public.imports_migration_plan_edits AS d
        WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id
        LIMIT v_left));
    GET DIAGNOSTICS v_gone = ROW_COUNT;
    v_left := v_left - v_gone;
  END IF;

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
                WHERE d.tenant_id = p_tenant_id AND d.environment = v_environment AND d.import_id = p_artifact_id));
END;
$function$;

COMMENT ON FUNCTION tenant_guard.delete_sweep_piece(uuid, text, uuid, integer) IS
  'The only function that deletes an artifact with a Retention class (AL-2555). tenant_guard grants: DELETE on public.imports_migration_held_rows. tenant_guard grants: DELETE on public.imports_migration_plan_decisions. tenant_guard grants: DELETE on public.imports_migration_staged_rows. tenant_guard grants: DELETE on public.imports_migration_plan_revisions. tenant_guard grants: DELETE on public.imports_migration_mapping_versions. tenant_guard grants: DELETE on public.imports_migration_uploads. tenant_guard grants: DELETE on public.imports_migration_plan_edit_values. tenant_guard grants: DELETE on public.imports_migration_plan_edits.';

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
  ELSIF p_source NOT IN ('imports', 'plan_edit_values') THEN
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

DROP FUNCTION tenant_guard.store_import_effects(public.imports_migration_imports, jsonb, text, uuid);

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL AND (
   record_type IN ('imports_migration_import_effects', 'imports_migration_reversal_prior_values')
   OR (record_type = 'imports_migration_row_outcomes' AND field_key = 'captured_effects'));

ALTER TABLE public.imports_migration_row_outcomes DROP COLUMN captured_effects;
DROP TABLE public.imports_migration_reversal_prior_values;
DROP TABLE public.imports_migration_import_effects;

NOTIFY pgrst, 'reload schema';

COMMIT;
