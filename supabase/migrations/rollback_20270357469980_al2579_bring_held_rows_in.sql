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
     OR EXISTS (SELECT FROM public.imports_migration_held_reviews WHERE decision = 'bring_in') THEN
    RAISE EXCEPTION 'imports: a held review request is kept' USING ERRCODE = '55000';
  END IF;
END;
$check$;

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
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.running_heavy_job(p_tenant_id uuid)
 RETURNS TABLE(import_id uuid, kind text, started_at timestamp with time zone, started_by_name text)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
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
$function$;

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
       'review_kept_count', 'review_no_change_count', 'review_saved_at')));

ALTER TABLE public.imports_migration_imports
  DROP COLUMN review_saved_at, DROP COLUMN review_filled_in_count, DROP COLUMN review_not_filled_in_count,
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
