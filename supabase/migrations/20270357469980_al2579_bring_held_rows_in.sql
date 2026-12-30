-- LOCK-REVIEWED: issue=AL-2579 People import is inactive. New counters start at zero and the new foreign key starts empty.
-- AL-2579 (P30-E14). A reviewer asks for specific rows in a confirmed People plan. Only the
-- job acting for that reviewer can record a write. The request is run evidence. Current work,
-- including the fields and match evidence, stays on the held row and expires with the file.
--
-- Lock the organization and assignment, import, operation, rows in order, then the ministry's
-- import slot. The worker starts with its dispatch and lease. No caller takes a parent after
-- the slot or waits for another dispatch while holding the import. The five-second limit also
-- bounds the waits for ACCESS EXCLUSIVE on imports, held rows and reviews during installation.
--
-- Recovery. A second run stops at CREATE FUNCTION private.ordered_held_review_rows (42723)
-- and changes nothing. Check with SELECT to_regprocedure('public.bring_in_held_import_row(uuid,uuid,uuid,uuid,integer,jsonb,boolean)') IS NOT NULL;
-- Deploy before the readers and workers. Restore those first before rolling back.
-- Once a request was accepted, repair forward.
-- Down: rollback_20270357469980_al2579_bring_held_rows_in.sql

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

LOCK TABLE public.imports_migration_imports, public.imports_migration_held_rows,
           public.imports_migration_held_reviews IN ACCESS EXCLUSIVE MODE;

DO $check$
BEGIN
  IF EXISTS (SELECT FROM public.imports_migration_held_reviews WHERE decision = 'bring_in') THEN
    RAISE EXCEPTION 'imports: a held review already saved a result' USING ERRCODE = '55000';
  END IF;
END;
$check$;

CREATE FUNCTION private.ordered_held_review_rows(p_rows integer[])
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT p_rows = ARRAY(SELECT DISTINCT n FROM pg_catalog.unnest(p_rows) AS x(n)
                         WHERE n > 0 ORDER BY n);
$function$;
REVOKE ALL ON FUNCTION private.ordered_held_review_rows(integer[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.ordered_held_review_rows(integer[]) TO tenant_guard;

CREATE TABLE public.imports_migration_held_review_requests (
  tenant_id uuid NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  environment text NOT NULL CHECK (environment IN ('production', 'preview')),
  operation_id uuid NOT NULL CHECK (operation_id <> '00000000-0000-0000-0000-000000000000'),
  request_id uuid NOT NULL CHECK (request_id <> '00000000-0000-0000-0000-000000000000'),
  import_id uuid NOT NULL,
  plan_revision integer NOT NULL CHECK (plan_revision > 0),
  import_revision integer NOT NULL CHECK (import_revision > 0),
  actor_id uuid NOT NULL CHECK (actor_id <> '00000000-0000-0000-0000-000000000000'),
  profile_id uuid NOT NULL CHECK (profile_id <> '00000000-0000-0000-0000-000000000000'),
  assignment_id uuid NOT NULL CHECK (assignment_id <> '00000000-0000-0000-0000-000000000000'),
  asked_at timestamptz NOT NULL,
  rows integer[] NOT NULL,
  refused integer[] NOT NULL,
  retention_class public.imports_migration_retention_class NOT NULL CHECK (retention_class = 'run_evidence'),
  PRIMARY KEY (tenant_id, environment, operation_id),
  UNIQUE (tenant_id, environment, request_id),
  FOREIGN KEY (tenant_id, environment, import_id)
    REFERENCES public.imports_migration_imports (tenant_id, environment, id) ON DELETE RESTRICT,
  CHECK (pg_catalog.cardinality(rows) > 0 AND pg_catalog.cardinality(rows) + pg_catalog.cardinality(refused) <= 100
         AND NOT rows && refused
         AND private.ordered_held_review_rows(rows) AND private.ordered_held_review_rows(refused))
);
CREATE INDEX imports_migration_held_review_requests_actor_idx
  ON public.imports_migration_held_review_requests (tenant_id, environment, import_id, actor_id, asked_at DESC, request_id);

COMMENT ON TABLE public.imports_migration_held_review_requests IS
  'The reviewer, request and row numbers of one decision to bring rows in (AL-2579). tenant_guard grants: SELECT, INSERT on public.imports_migration_held_review_requests';
ALTER TABLE public.imports_migration_held_review_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.imports_migration_held_review_requests FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.imports_migration_held_review_requests FROM PUBLIC, anon, authenticated, service_role;
GRANT SELECT, INSERT ON TABLE public.imports_migration_held_review_requests TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON public.imports_migration_held_review_requests
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER imports_migration_held_review_requests_no_mutate
  BEFORE UPDATE OR DELETE ON public.imports_migration_held_review_requests
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_held_review_requests ENABLE ALWAYS TRIGGER imports_migration_held_review_requests_no_mutate;
CREATE TRIGGER imports_migration_held_review_requests_no_truncate
  BEFORE TRUNCATE ON public.imports_migration_held_review_requests
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.imports_migration_held_review_requests ENABLE ALWAYS TRIGGER imports_migration_held_review_requests_no_truncate;

ALTER TABLE public.imports_migration_held_rows
  ADD COLUMN review_request_id uuid,
  ADD COLUMN review_email_match jsonb,
  ADD COLUMN review_changes jsonb,
  ADD COLUMN review_household_rows integer,
  ADD COLUMN review_handed_out boolean NOT NULL DEFAULT false,
  ADD COLUMN review_code text,
  ADD CONSTRAINT imports_migration_held_rows_request_fkey
    FOREIGN KEY (tenant_id, environment, review_request_id)
    REFERENCES public.imports_migration_held_review_requests (tenant_id, environment, request_id)
    ON DELETE RESTRICT NOT VALID,
  ADD CONSTRAINT imports_migration_held_rows_request_check CHECK ((
    CASE WHEN review_request_id IS NULL
      THEN review_email_match IS NULL AND review_changes IS NULL AND review_household_rows IS NULL
           AND NOT review_handed_out AND review_code IS NULL
      ELSE pg_catalog.jsonb_typeof(review_changes) = 'array' AND review_household_rows >= 0
           AND (review_email_match IS NULL OR pg_catalog.jsonb_typeof(review_email_match) = 'object')
           AND (review_code IS NULL OR (NOT review_handed_out AND review_code IN (
             'authority_lost', 'person_unavailable', 'organization_suspended', 'not_switched_on',
             'replace_not_held', 'held_row_has_closed_column', 'repeated_failure', 'stopped_by_person',
             'held_row_cannot_be_used')))
    END) IS TRUE) NOT VALID;
ALTER TABLE public.imports_migration_held_rows VALIDATE CONSTRAINT imports_migration_held_rows_request_fkey;
GRANT UPDATE (review_request_id, review_email_match, review_changes, review_household_rows,
              review_handed_out, review_code) ON public.imports_migration_held_rows TO tenant_guard;
CREATE INDEX imports_migration_held_rows_open_request_idx
  ON public.imports_migration_held_rows (tenant_id, environment, import_id, review_request_id, row_number)
  WHERE state = 'held' AND review_request_id IS NOT NULL AND review_code IS NULL;

ALTER TABLE public.imports_migration_held_reviews
  ADD COLUMN matched_record_id uuid,
  ADD COLUMN changed boolean NOT NULL DEFAULT false,
  ADD COLUMN left_out_fields jsonb,
  ADD COLUMN captured_effects integer,
  ADD CONSTRAINT imports_migration_held_reviews_capture_check CHECK (captured_effects >= 0) NOT VALID,
  ADD CONSTRAINT imports_migration_held_reviews_write_check CHECK (
    (matched_record_id IS NOT NULL) = (decision = 'bring_in')
    AND (outcome <> 'filled_in' OR changed)
    AND (NOT changed OR outcome = 'filled_in' OR saved_with_kept
         OR (outcome = 'not_filled_in' AND reason_code IN ('restriction_partly_saved', 'row_unfinished')))
    AND (left_out_fields IS NULL OR (decision = 'bring_in' AND left_out_fields = '["email"]'::jsonb))
    AND (captured_effects IS NULL OR decision = 'bring_in')) NOT VALID;

ALTER TABLE public.imports_migration_imports
  ADD COLUMN review_filled_in_count integer NOT NULL DEFAULT 0,
  ADD COLUMN review_not_filled_in_count integer NOT NULL DEFAULT 0,
  ADD COLUMN review_kept_count integer NOT NULL DEFAULT 0,
  ADD COLUMN review_no_change_count integer NOT NULL DEFAULT 0,
  ADD COLUMN review_saved_at timestamptz,
  ADD CONSTRAINT imports_migration_imports_review_results_check CHECK (
    review_filled_in_count >= 0 AND review_not_filled_in_count >= 0
    AND review_kept_count >= 0 AND review_no_change_count >= 0
    AND reviewed_count = review_left_out_count + review_filled_in_count + review_not_filled_in_count
                         + review_kept_count + review_no_change_count) NOT VALID;

INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT field.record_type, key.field_key, s.surface, false, false, false,
       field.category::public.field_sensitivity_category
  FROM (VALUES
    ('imports_migration_imports', 'internal', ARRAY['review_filled_in_count', 'review_not_filled_in_count',
      'review_kept_count', 'review_no_change_count', 'review_saved_at']),
    ('imports_migration_held_reviews', 'internal', ARRAY['matched_record_id', 'changed', 'left_out_fields', 'captured_effects']),
    ('imports_migration_held_rows', 'internal', ARRAY['review_request_id', 'review_household_rows', 'review_handed_out', 'review_code']),
    ('imports_migration_held_rows', 'care', ARRAY['review_changes', 'review_email_match']),
    ('imports_migration_held_review_requests', 'internal', ARRAY['tenant_id', 'environment', 'operation_id',
      'request_id', 'import_id', 'plan_revision', 'import_revision', 'actor_id', 'profile_id', 'assignment_id',
      'asked_at', 'rows', 'refused', 'retention_class'])
  ) AS field (record_type, category, field_keys)
 CROSS JOIN LATERAL pg_catalog.unnest(field.field_keys) AS key (field_key)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS s (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

CREATE FUNCTION tenant_guard.import_with_open_review(p_tenant_id uuid)
 RETURNS uuid
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT h.import_id FROM public.imports_migration_held_rows AS h
   WHERE h.tenant_id = p_tenant_id AND h.environment = private.imports_environment()
     AND h.state = 'held' AND h.review_request_id IS NOT NULL AND h.review_code IS NULL
   LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.import_with_open_review(uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_with_open_review(uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.held_review_saved(r public.imports_migration_held_reviews)
 RETURNS boolean
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT r.outcome = 'filled_in' OR r.saved_with_kept
      OR (r.outcome = 'not_filled_in' AND r.reason_code IN ('restriction_partly_saved', 'row_unfinished'));
$function$;
REVOKE ALL ON FUNCTION tenant_guard.held_review_saved(public.imports_migration_held_reviews) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.held_review_saved(public.imports_migration_held_reviews) TO tenant_guard;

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
    LIMIT 1)
  UNION ALL
  SELECT NULL, NULL, NULL, NULL
   WHERE tenant_guard.import_with_open_review(p_tenant_id) IS NOT NULL;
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
  ) OR tenant_guard.import_with_open_review(NEW.tenant_id) IS NOT NULL
    OR tenant_guard.import_still_files_duplicates(NEW.tenant_id) THEN
    RAISE EXCEPTION 'people_import_running' USING ERRCODE = '55000';
  END IF;

  RETURN NEW;
END;
$function$;

CREATE OR REPLACE FUNCTION private.guard_imports_migration_held_row()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'held' OR NEW.review_request_id IS NOT NULL THEN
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

  IF OLD.state <> 'held' THEN
    IF NEW.state IS DISTINCT FROM OLD.state THEN
      RAISE EXCEPTION 'imports_migration_state_move_refused' USING ERRCODE = '23514';
    END IF;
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

  IF NEW.review_request_id IS DISTINCT FROM OLD.review_request_id THEN
    IF NEW.state <> 'held' OR NEW.review_handed_out OR NEW.review_code IS NOT NULL
       OR (OLD.review_request_id IS NOT NULL AND OLD.review_code IS NULL)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_held_review_requests AS q
         JOIN public.imports_migration_imports AS i
           ON i.tenant_id = q.tenant_id AND i.environment = q.environment AND i.id = q.import_id
          AND i.plan_revision = q.plan_revision AND i.confirmed_at IS NOT NULL AND i.revision = q.import_revision
          WHERE q.tenant_id = NEW.tenant_id AND q.environment = NEW.environment
            AND q.request_id = NEW.review_request_id AND q.import_id = NEW.import_id
            AND q.plan_revision = NEW.plan_revision AND NEW.row_number = ANY(q.rows)) THEN
      RAISE EXCEPTION 'imports_migration_held_request_is_fixed' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.review_email_match, NEW.review_changes, NEW.review_household_rows)
     IS DISTINCT FROM (OLD.review_email_match, OLD.review_changes, OLD.review_household_rows)
     OR (OLD.review_code IS NOT NULL AND NEW.review_code IS DISTINCT FROM OLD.review_code) THEN
    RAISE EXCEPTION 'imports_migration_held_request_is_fixed' USING ERRCODE = '23514';
  END IF;

  IF OLD.review_request_id IS NOT NULL AND OLD.review_code IS NULL THEN
    IF NEW.state = 'held' AND ((NEW.review_code IS NULL AND NOT OLD.review_handed_out AND NEW.review_handed_out)
          OR (NEW.review_code IS NOT NULL AND NOT NEW.review_handed_out)) THEN
      RETURN NEW;
    END IF;
    IF NEW.state <> 'reviewed' OR NOT OLD.review_handed_out OR NOT NEW.review_handed_out
       OR NEW.review_code IS NOT NULL OR NOT EXISTS (
         SELECT FROM public.imports_migration_held_reviews AS r
         JOIN public.imports_migration_held_review_requests AS q
           ON q.tenant_id = r.tenant_id AND q.environment = r.environment AND q.operation_id = r.operation_id
          AND q.import_id = r.import_id AND q.plan_revision = r.plan_revision
          AND q.import_revision = r.import_revision AND q.actor_id = r.actor_id
          WHERE r.tenant_id = NEW.tenant_id AND r.environment = NEW.environment
            AND r.import_id = NEW.import_id AND r.plan_revision = NEW.plan_revision
            AND r.row_number = NEW.row_number AND r.matched_record_id = NEW.record_id
            AND r.decision = 'bring_in' AND q.request_id = OLD.review_request_id) THEN
      RAISE EXCEPTION 'imports_migration_held_row_is_in_review' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.state = 'reviewed' AND NOT EXISTS (
    SELECT FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = NEW.tenant_id AND r.environment = NEW.environment
       AND r.import_id = NEW.import_id AND r.plan_revision = NEW.plan_revision
       AND r.row_number = NEW.row_number AND r.decision = 'leave_out') THEN
    RAISE EXCEPTION 'imports_migration_held_row_has_no_review' USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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

  IF NOT v_repeated OR EXISTS (
    SELECT FROM public.imports_migration_held_review_requests AS q
     WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
       AND q.operation_id = p_operation_id) THEN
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

  IF tenant_guard.import_review_ends_at(v_import) IS NULL OR EXISTS (
    SELECT FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
       AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
       AND h.row_number = p_row_number AND h.review_request_id IS NOT NULL AND h.review_code IS NULL) THEN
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
          AND h.state = 'held' AND (h.review_request_id IS NULL OR h.review_code IS NOT NULL))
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
       AND h.state = 'held' AND (h.review_request_id IS NULL OR h.review_code IS NOT NULL)
     ORDER BY h.row_number
     LIMIT p_limit
  )
  UPDATE public.imports_migration_held_rows AS h
     SET state = 'expired'
   WHERE h.tenant_id = v_import.tenant_id
     AND h.environment = v_import.environment
     AND h.import_id = v_import.id
     AND h.plan_revision = v_import.plan_revision
     AND h.state = 'held' AND (h.review_request_id IS NULL OR h.review_code IS NOT NULL)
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

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.bring_in_held_import_row(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_items jsonb, p_probe boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_asked integer[];
  v_rows integer[];
  v_refused integer[];
  v_held public.imports_migration_held_rows%ROWTYPE;
  v_receipt public.imports_migration_held_review_requests%ROWTYPE;
  v_open public.imports_migration_held_review_requests%ROWTYPE;
  v_existing uuid;
  v_item jsonb;
  v_row integer;
  v_replay boolean;
  v_expired boolean;
  v_stale boolean;
  v_pointers jsonb;
  v_profile uuid;
  v_request uuid;
  v_now timestamptz;
  v_count integer;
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

  IF v_import.kind <> 'people_import' OR v_import.confirmed_at IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  v_rows := '{}';
  v_refused := '{}';
  v_expired := false;
  v_stale := false;
  v_pointers := '{}'::jsonb;

  IF (p_operation_id <> '00000000-0000-0000-0000-000000000000'
      AND p_probe IS NOT NULL AND pg_catalog.jsonb_typeof(p_items) = 'array'
      AND pg_catalog.jsonb_array_length(p_items) BETWEEN 1 AND 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'imports: a review needs one to one hundred rows' USING ERRCODE = '22023';
  END IF;

  IF EXISTS (
    SELECT FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
     WHERE (pg_catalog.jsonb_typeof(a.item -> 'row_number') = 'number'
        AND a.item ->> 'row_number' ~ '^[1-9][0-9]{0,9}$'
        AND (a.item ->> 'row_number')::numeric <= 2147483647
        AND a.item ->> 'record_id' ~* '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$') IS NOT TRUE) THEN
    RAISE EXCEPTION 'imports: each row names its match' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT a.row_number ORDER BY a.row_number) INTO v_asked
    FROM pg_catalog.jsonb_to_recordset(p_items) AS a(row_number integer);

  IF pg_catalog.cardinality(v_asked) <> pg_catalog.jsonb_array_length(p_items) THEN
    RAISE EXCEPTION 'imports: each row is named once' USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(
    pg_catalog.concat_ws(':', 'imports_held_review', v_import.tenant_id, v_import.environment, p_operation_id), 0));

  SELECT q.* INTO v_receipt
    FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment AND q.operation_id = p_operation_id;
  v_replay := FOUND;

  IF v_replay THEN
    IF (v_receipt.import_id, v_receipt.plan_revision, v_receipt.actor_id)
       IS DISTINCT FROM (p_import_id, p_plan_revision, p_actor_user_id)
       OR v_asked <> ARRAY(SELECT n FROM pg_catalog.unnest(v_receipt.rows || v_receipt.refused) AS a(n) ORDER BY n) THEN
      RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
    END IF;
  ELSIF EXISTS (
    SELECT FROM public.imports_migration_held_reviews AS r
     WHERE r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment AND r.operation_id = p_operation_id) THEN
    RAISE EXCEPTION 'operation_id_is_used' USING ERRCODE = '22023';
  END IF;

  FOR v_item IN SELECT item FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
                 ORDER BY (item ->> 'row_number')::integer LOOP
    v_row := (v_item ->> 'row_number')::integer;
    SELECT h.* INTO v_held
      FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
       AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
       AND h.row_number = v_row AND h.record_id = (v_item ->> 'record_id')::uuid
       FOR UPDATE OF h;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'held_row_not_found');
    END IF;
    CONTINUE WHEN v_replay;

    IF v_held.state = 'reviewed' OR (v_held.state = 'held' AND v_held.review_request_id IS NOT NULL
                                      AND v_held.review_code IS NULL) THEN
      SELECT q.* INTO v_open
        FROM public.imports_migration_held_review_requests AS q
       WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
         AND q.import_id = v_import.id AND q.plan_revision = v_import.plan_revision
         AND q.request_id = v_held.review_request_id AND q.actor_id = v_ctx.actor_id
         AND v_held.review_code IS NULL;

      IF NOT FOUND THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'already_reviewed');
      END IF;
      IF v_existing IS NOT NULL AND v_existing <> v_open.request_id THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
      END IF;
      v_existing := v_open.request_id;
    ELSE
      v_expired := v_expired OR v_held.state = 'expired';
      v_stale := v_stale OR (v_item ->> 'prior_request_id') IS DISTINCT FROM v_held.review_request_id::text;
      v_pointers := v_pointers || pg_catalog.jsonb_build_object(v_row::text, v_held.review_request_id);
    END IF;
  END LOOP;

  IF v_existing IS NOT NULL THEN
    IF v_pointers <> '{}'::jsonb THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
    END IF;
    v_receipt := v_open;
  END IF;

  IF v_replay OR v_existing IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'existing', 'tenant_id', v_import.tenant_id,
      'import', pg_catalog.to_jsonb(v_import) || pg_catalog.jsonb_build_object('revision', v_receipt.import_revision),
      'refused', v_receipt.refused, 'request_id', NULL, 'review_id', NULL);
  END IF;

  IF v_expired OR tenant_guard.import_review_ended(v_import, pg_catalog.clock_timestamp()) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_time_over');
  END IF;
  IF tenant_guard.import_review_ends_at(v_import) IS NULL OR (NOT p_probe AND v_stale) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;
  IF p_probe THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ready', 'tenant_id', v_import.tenant_id, 'pointers', v_pointers);
  END IF;

  FOR v_item IN SELECT item FROM pg_catalog.jsonb_array_elements(p_items) AS a(item)
                 ORDER BY (item ->> 'row_number')::integer LOOP
    v_row := (v_item ->> 'row_number')::integer;
    IF (pg_catalog.jsonb_typeof(v_item -> 'changes') = 'array'
          AND pg_catalog.jsonb_typeof(v_item -> 'household_rows') = 'number'
          AND v_item ->> 'household_rows' ~ '^(0|[1-9][0-9]{0,8})$'
          AND v_item - ARRAY['row_number', 'record_id', 'prior_request_id', 'changes', 'email_match',
                             'household_rows', 'may_replace'] = '{}'::jsonb) IS NOT TRUE
       OR EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(v_item -> 'changes') AS c(item)
          WHERE (pg_catalog.jsonb_typeof(c.item -> 'field') = 'string' AND c.item ->> 'field' <> ''
             AND CASE c.item -> 'kept'
               WHEN 'true'::jsonb THEN c.item - ARRAY['field','kept','alreadyRestricted'] = '{}'::jsonb
                 AND (NOT c.item ? 'alreadyRestricted' OR c.item -> 'alreadyRestricted' = 'true'::jsonb)
               WHEN 'false'::jsonb THEN c.item - ARRAY['field','kept','replaces','result'] = '{}'::jsonb
                 AND pg_catalog.jsonb_typeof(c.item -> 'result') = 'string'
                 AND (NOT c.item ? 'replaces' OR c.item -> 'replaces' = 'true'::jsonb)
               ELSE false END) IS NOT TRUE)
       OR NOT EXISTS (
         SELECT FROM public.imports_migration_staged_rows AS s
          WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
            AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
            AND s.row_number = v_row AND s.planned = 'held')
       OR EXISTS (
         SELECT FROM public.imports_migration_row_outcomes AS o
          WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
            AND o.import_id = v_import.id AND o.row_number = v_row) THEN
      RAISE EXCEPTION 'imports: not a held row plan' USING ERRCODE = '22023';
    END IF;

    IF v_item -> 'changes' @> '[{"kept":false,"replaces":true}]'::jsonb
       AND (v_item -> 'may_replace' = 'true'::jsonb AND
            'imports.replace_values' = ANY(authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
      v_refused := pg_catalog.array_append(v_refused, v_row);
    ELSE
      v_rows := pg_catalog.array_append(v_rows, v_row);
    END IF;
  END LOOP;

  IF pg_catalog.cardinality(v_rows) = 0 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'replace_not_held');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('imports_active:' || v_import.tenant_id::text, 0));
  v_now := pg_catalog.clock_timestamp();
  IF tenant_guard.import_review_ended(v_import, v_now) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'review_time_over');
  END IF;
  IF EXISTS (SELECT FROM tenant_guard.running_heavy_job(v_import.tenant_id))
     OR EXISTS (SELECT FROM public.imports_migration_imports AS i
                 WHERE i.tenant_id = v_import.tenant_id AND i.environment = v_import.environment
                   AND i.status = 'waiting_to_start')
     OR tenant_guard.import_still_files_duplicates(v_import.tenant_id) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'other_import_running');
  END IF;

  v_profile := private.eve_actor_profile_id(v_ctx.actor_id);
  IF v_profile IS NULL THEN
    RAISE EXCEPTION 'imports: no current profile' USING ERRCODE = '42501';
  END IF;

  INSERT INTO public.imports_migration_held_review_requests (
    tenant_id, environment, import_id, plan_revision, import_revision, actor_id, assignment_id, profile_id,
    operation_id, request_id, rows, refused, asked_at, retention_class
  ) VALUES (
    v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, v_import.revision,
    v_ctx.actor_id, v_ctx.assignment_id, v_profile, p_operation_id, pg_catalog.gen_random_uuid(),
    v_rows, v_refused, v_now, 'run_evidence'
  ) RETURNING * INTO STRICT v_receipt;

  UPDATE public.imports_migration_held_rows AS h
     SET review_request_id = v_receipt.request_id, review_handed_out = false, review_code = NULL,
         review_changes = a.changes, review_email_match = a.email_match, review_household_rows = a.household_rows
    FROM pg_catalog.jsonb_to_recordset(p_items) AS a(row_number integer, changes jsonb, email_match jsonb, household_rows integer)
   WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
     AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
     AND h.row_number = a.row_number AND h.row_number = ANY(v_rows) AND h.state = 'held'
     AND (h.review_request_id IS NULL OR h.review_code IS NOT NULL);
  GET DIAGNOSTICS v_count = ROW_COUNT;
  IF v_count <> pg_catalog.cardinality(v_rows) THEN
    RAISE EXCEPTION 'imports: the held rows changed' USING ERRCODE = '23514';
  END IF;

  INSERT INTO public.workflow_dispatch_requests (
    tenant_id, product_area, workflow_name, subject_type, subject_id, idempotency_key, context
  ) VALUES (
    v_import.tenant_id, 'imports-migration', 'workflows/chunk.requested', 'import_review', v_receipt.request_id::text,
    'workflow-chunk/import_review/' || v_receipt.request_id::text || '/' || v_import.plan_revision::text || '/1',
    pg_catalog.jsonb_build_object('planRevision', v_import.plan_revision, 'chunk', 1, 'actorId', v_profile)
  ) RETURNING id INTO v_request;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'recorded', 'tenant_id', v_import.tenant_id, 'import', pg_catalog.to_jsonb(v_import),
    'refused', v_refused, 'request_id', v_request, 'review_id', v_receipt.request_id);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.bring_in_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.bring_in_held_import_row(uuid, uuid, uuid, uuid, uuid, integer, jsonb, boolean) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.bring_in_held_import_row(p_membership_id uuid, p_actor_user_id uuid, p_operation_id uuid, p_import_id uuid, p_plan_revision integer, p_items jsonb, p_probe boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant
    FROM authz.memberships AS m
   WHERE m.id = p_membership_id;

  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'imports: the assignment is not known' USING ERRCODE = '42501';
  END IF;

  RETURN tenant_guard.bring_in_held_import_row(v_tenant, p_membership_id, p_actor_user_id, p_operation_id, p_import_id, p_plan_revision, p_items, p_probe);
END;
$function$;
REVOKE ALL ON FUNCTION public.bring_in_held_import_row(uuid, uuid, uuid, uuid, integer, jsonb, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.bring_in_held_import_row(uuid, uuid, uuid, uuid, integer, jsonb, boolean) TO service_role;

NOTIFY pgrst, 'reload schema';

COMMIT;
