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
-- After any request or stored reversal date, repair forward.
-- Down: rollback_20270357366849_al2579_bring_held_rows_in.sql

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

-- Keep staging while a review is open. Reset the sweep to reporting until the rule is reviewed.
CREATE OR REPLACE FUNCTION private.imports_deletion_rule_version()
 RETURNS integer
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT 15;
$function$;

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
  ADD COLUMN reversal_deadline timestamptz,
  ADD CONSTRAINT imports_migration_imports_reversal_deadline_check CHECK (
    reversal_deadline IS NULL OR confirmed_at IS NOT NULL) NOT VALID,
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
      'review_kept_count', 'review_no_change_count', 'review_saved_at', 'reversal_deadline']),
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

CREATE FUNCTION tenant_guard.hold_held_review(
  p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_needs_lease boolean, p_giving_up boolean DEFAULT false,
  OUT outcome text, OUT refusal text, OUT parent public.imports_migration_imports,
  OUT held public.imports_migration_held_rows, OUT lease public.workflow_chunk_leases)
 RETURNS record
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_dispatch public.workflow_dispatch_requests%ROWTYPE;
  v_receipt public.imports_migration_held_review_requests%ROWTYPE;
  v_chunk integer;
  v_plan integer;
  v_proved boolean;
  v_suspended boolean;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  SELECT d.* INTO v_dispatch
    FROM public.workflow_dispatch_requests AS d
   WHERE d.id = p_dispatch_request_id AND d.tenant_id = p_tenant_id
     FOR NO KEY UPDATE OF d;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'imports: the dispatch request is not in the entered tenant' USING ERRCODE = '42501';
  END IF;

  outcome := 'not_found';
  IF (v_dispatch.product_area = 'imports-migration' AND v_dispatch.workflow_name = 'workflows/chunk.requested'
      AND v_dispatch.subject_type = 'import_review'
      AND v_dispatch.subject_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
      AND v_dispatch.context ->> 'planRevision' ~ '^[1-9][0-9]{0,8}$'
      AND v_dispatch.context ->> 'chunk' ~ '^[1-9][0-9]{0,2}$'
      AND v_dispatch.context ->> 'actorId' IS NOT NULL) IS NOT TRUE THEN
    RETURN;
  END IF;
  v_chunk := (v_dispatch.context ->> 'chunk')::integer;
  v_plan := (v_dispatch.context ->> 'planRevision')::integer;
  IF v_dispatch.idempotency_key IS DISTINCT FROM
     'workflow-chunk/import_review/' || v_dispatch.subject_id || '/' || v_plan::text || '/' || v_chunk::text THEN
    RETURN;
  END IF;

  SELECT l.* INTO lease
    FROM public.workflow_chunk_leases AS l
   WHERE l.tenant_id = p_tenant_id AND l.subject_type = v_dispatch.subject_type
     AND l.subject_id = v_dispatch.subject_id AND l.plan_revision = v_plan AND l.chunk_key = v_chunk
     FOR UPDATE OF l;
  IF p_needs_lease IS NOT FALSE AND (lease.dispatch_request_id = p_dispatch_request_id
       AND lease.fencing_token = p_fencing_token AND lease.chunk_size = 1
       AND lease.status = 'leased' AND lease.lease_expires_at > pg_catalog.clock_timestamp()) IS NOT TRUE THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  SELECT q.* INTO v_receipt
    FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = p_tenant_id AND q.environment = private.imports_environment()
     AND q.request_id = v_dispatch.subject_id::uuid AND q.plan_revision = v_plan;
  IF NOT FOUND OR v_receipt.rows[v_chunk] IS NULL
     OR v_dispatch.context IS DISTINCT FROM pg_catalog.jsonb_build_object(
       'planRevision', v_plan, 'chunk', v_chunk, 'actorId', v_receipt.profile_id) THEN
    RETURN;
  END IF;

  v_suspended := private.share_lock_tenant(p_tenant_id) = 'suspended';
  v_proved := NOT v_suspended AND tenant_guard.prove_live_assignment(
    p_tenant_id, v_receipt.actor_id, v_receipt.assignment_id, 'imports.run');

  SELECT i.* INTO parent
    FROM public.imports_migration_imports AS i
   WHERE i.tenant_id = p_tenant_id AND i.environment = v_receipt.environment AND i.id = v_receipt.import_id
     AND i.plan_revision = v_receipt.plan_revision AND i.confirmed_at IS NOT NULL AND i.kind = 'people_import'
     FOR UPDATE OF i;
  IF NOT FOUND THEN
    RETURN;
  END IF;

  IF p_needs_lease IS FALSE AND lease.status = 'completed' AND lease.dispatch_request_id = p_dispatch_request_id THEN
    outcome := 'completed';
    RETURN;
  END IF;

  outcome := 'ended';
  IF v_dispatch.status = 'dead_letter' AND p_giving_up IS NOT TRUE THEN
    RETURN;
  END IF;
  SELECT h.* INTO held
    FROM public.imports_migration_held_rows AS h
   WHERE h.tenant_id = parent.tenant_id AND h.environment = parent.environment
     AND h.import_id = parent.id AND h.plan_revision = parent.plan_revision
     AND h.state = 'held' AND h.review_request_id = v_receipt.request_id AND h.review_code IS NULL
   ORDER BY h.row_number LIMIT 1 FOR UPDATE OF h;
  IF NOT FOUND OR held.row_number <> v_receipt.rows[v_chunk] THEN
    RETURN;
  END IF;

  outcome := 'held';
  IF v_suspended THEN
    refusal := 'organization_suspended';
  ELSIF v_proved IS NOT TRUE OR private.eve_actor_profile_id(v_receipt.actor_id) IS DISTINCT FROM v_receipt.profile_id
        OR (authz.assignment_capabilities(v_receipt.assignment_id)
          @> ARRAY['imports.view','imports.prepare','imports.run']) IS NOT TRUE THEN
    refusal := 'authority_lost';
  ELSIF (SELECT s.is_on FROM public.imports_migration_switch_changes AS s
          WHERE s.tenant_id = parent.tenant_id AND s.environment = parent.environment AND s.target = parent.kind
          ORDER BY s.revision DESC LIMIT 1) IS NOT TRUE THEN
    refusal := 'not_switched_on';
  ELSIF held.review_changes @> '[{"kept":false,"replaces":true}]'::jsonb
        AND ('imports.replace_values' = ANY(authz.assignment_capabilities(v_receipt.assignment_id))) IS NOT TRUE THEN
    refusal := 'replace_not_held';
  END IF;

  IF p_needs_lease IS NOT FALSE AND lease.lease_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.hold_held_review(uuid, uuid, bigint, boolean, boolean) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_held_review(uuid, uuid, bigint, boolean, boolean) TO tenant_guard;

CREATE FUNCTION tenant_guard.hold_held_row_write(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint,
  p_import_id uuid, p_plan_revision integer, p_acting_profile_id uuid, p_row_number integer)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_work record;
BEGIN
  v_work := tenant_guard.hold_held_review(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_work.outcome IS DISTINCT FROM 'held' THEN
    RETURN 'refused';
  END IF;
  IF v_work.refusal IS NOT NULL THEN
    RETURN 'authority_lost';
  END IF;
  IF (v_work.held).import_id = p_import_id AND (v_work.held).plan_revision = p_plan_revision
     AND (v_work.held).row_number = p_row_number AND (v_work.held).review_handed_out
     AND EXISTS (
       SELECT FROM public.imports_migration_held_review_requests AS q
        WHERE q.tenant_id = p_tenant_id AND q.environment = (v_work.held).environment
          AND q.import_id = p_import_id AND q.plan_revision = p_plan_revision
          AND q.request_id = (v_work.held).review_request_id AND q.profile_id = p_acting_profile_id)
     AND (v_work.lease).lease_expires_at > pg_catalog.clock_timestamp() THEN
    RETURN 'held';
  END IF;
  RETURN 'refused';
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.hold_held_row_write(uuid, uuid, bigint, uuid, integer, uuid, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.hold_held_row_write(uuid, uuid, bigint, uuid, integer, uuid, integer) TO tenant_guard;

CREATE FUNCTION tenant_guard.held_review_row(
  h public.imports_migration_held_rows, restrictions jsonb, left_out text[], clears jsonb)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
 SET enable_sort TO 'off'
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'ordinal', h.row_number,
    'record_id', h.record_id,
    'record_revision', h.record_revision,
    'fitted_record_ids', NULL,
    'has_source_id', s.file_source_id IS NOT NULL,
    'effects', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
               'field', e.item -> 'field', 'value', e.item -> 'value',
               'date', e.item -> 'date', 'country', e.item -> 'country')) ORDER BY e.place), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') WITH ORDINALITY AS e (item, place)
       WHERE NOT (e.item ->> 'field' = ANY(left_out)) AND NOT (clears ? (e.item ->> 'field'))),
    'withheld', (
      SELECT coalesce(pg_catalog.jsonb_agg(DISTINCT e.item ->> 'field'), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
       WHERE e.item ->> 'field' = ANY(left_out) AND NOT (clears ? (e.item ->> 'field'))),
    'withheld_restrictions', (
      SELECT coalesce(pg_catalog.jsonb_agg(w.field_key), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements_text(
               tenant_guard.import_row_restrictions(s.content, restrictions)) AS w (field_key)
       WHERE w.field_key = ANY(left_out) AND NOT (clears ? w.field_key)),
    'changes', coalesce(h.review_changes, '[]'::jsonb),
    'withheld_changes', (
      SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements(h.review_changes) AS c (item)
       WHERE c.item -> 'kept' = 'false'::jsonb AND c.item ->> 'field' = ANY(left_out)),
    'withheld_replacements', (
      SELECT coalesce(pg_catalog.jsonb_agg(c.item -> 'field'), '[]'::jsonb)
        FROM pg_catalog.jsonb_array_elements(h.review_changes) AS c (item)
       WHERE c.item -> 'kept' = 'false'::jsonb AND c.item -> 'replaces' = 'true'::jsonb
         AND c.item ->> 'field' = ANY(left_out)),
    'address_from_service', coalesce((s.content ->> 'address_from_service')::boolean, false),
    'household_rows', h.review_household_rows)
    FROM public.imports_migration_staged_rows AS s
   WHERE s.tenant_id = h.tenant_id AND s.environment = h.environment AND s.import_id = h.import_id
     AND s.plan_revision = h.plan_revision AND s.row_number BETWEEN h.row_number AND h.row_number
     AND s.planned = 'held'
   ORDER BY s.row_number LIMIT 1;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.held_review_row(public.imports_migration_held_rows, jsonb, text[], jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.held_review_row(public.imports_migration_held_rows, jsonb, text[], jsonb)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.hold_import_write(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_import_id uuid, p_plan_revision integer, p_acting_profile_id uuid, p_row_number integer)
 RETURNS text
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_held record;
  v_import public.imports_migration_imports%ROWTYPE;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_end bigint;
BEGIN
  IF EXISTS (
    SELECT FROM public.workflow_dispatch_requests AS d
     WHERE d.tenant_id = p_tenant_id AND d.id = p_dispatch_request_id
       AND d.subject_type = 'import_review') THEN
    RETURN tenant_guard.hold_held_row_write(p_tenant_id, p_dispatch_request_id, p_fencing_token,
      p_import_id, p_plan_revision, p_acting_profile_id, p_row_number);
  END IF;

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
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_held_review(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_hand_out boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_work record;
  v_parent public.imports_migration_imports%ROWTYPE;
  v_row public.imports_migration_held_rows%ROWTYPE;
  v_request public.imports_migration_held_review_requests%ROWTYPE;
  v_content jsonb;
  v_left_out text[];
  v_result jsonb;
  v_payload jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF p_hand_out IS NULL OR (p_hand_out AND p_fencing_token IS NULL) THEN
    RAISE EXCEPTION 'imports: giving out work requires a lease' USING ERRCODE = '22023';
  END IF;

  v_work := tenant_guard.hold_held_review(p_tenant_id, p_dispatch_request_id, p_fencing_token, p_fencing_token IS NOT NULL);
  v_parent := v_work.parent;
  v_row := v_work.held;
  IF v_work.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_work.outcome, 'tenant_id', p_tenant_id, 'import_id', v_parent.id);
  END IF;

  SELECT q.* INTO STRICT v_request FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = p_tenant_id AND q.environment = v_parent.environment AND q.import_id = v_parent.id
     AND q.plan_revision = v_parent.plan_revision AND q.request_id = v_row.review_request_id;

  v_result := pg_catalog.jsonb_build_object(
    'outcome', 'found', 'tenant_id', p_tenant_id, 'import_id', v_parent.id, 'kind', v_parent.kind,
    'acting_profile_id', v_request.profile_id, 'profile_id', v_parent.profile_id,
    'profile_version', v_parent.profile_version, 'refusal', v_work.refusal,
    'replaces', v_row.review_changes @> '[{"kept":false,"replaces":true}]'::jsonb);
  IF p_fencing_token IS NULL OR v_work.refusal IS NOT NULL THEN
    RETURN v_result;
  END IF;

  SELECT p.content::jsonb INTO STRICT v_content FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = p_tenant_id AND p.environment = v_parent.environment
     AND p.import_id = v_parent.id AND p.revision = v_parent.plan_revision;

  v_left_out := ARRAY(
    SELECT l.field_key FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = p_tenant_id AND l.environment = v_parent.environment
       AND l.import_id = v_parent.id
       AND (l.reason_code = 'confirmer_cannot_edit'
            OR l.run_revision = tenant_guard.import_run_revision(v_parent))
     ORDER BY l.recorded_at, l.field_key);

  v_payload := tenant_guard.held_review_row(v_row,
    tenant_guard.import_fields_of_kinds(v_content, ARRAY['restriction']), v_left_out,
    coalesce(v_content #> '{use,clear}', '[]'::jsonb));
  IF v_payload IS NULL THEN
    RAISE EXCEPTION 'imports: held row staging is missing' USING ERRCODE = 'P0002';
  END IF;

  IF (v_work.lease).lease_expires_at <= pg_catalog.clock_timestamp() THEN
    RAISE EXCEPTION 'workflow_chunk_lease_lost' USING ERRCODE = '55000';
  END IF;

  IF p_hand_out AND NOT v_row.review_handed_out THEN
    UPDATE public.imports_migration_held_rows AS h SET review_handed_out = true
     WHERE h.tenant_id = p_tenant_id AND h.environment = v_parent.environment AND h.import_id = v_parent.id
       AND h.plan_revision = v_parent.plan_revision AND h.row_number = v_row.row_number
       AND h.review_request_id = v_request.request_id AND h.state = 'held' AND h.review_code IS NULL;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'imports: this review is no longer open' USING ERRCODE = '55000';
    END IF;
  END IF;

  RETURN v_result || pg_catalog.jsonb_build_object(
    'was_handed_out', v_row.review_handed_out, 'plan_revision', v_parent.plan_revision,
    'confirmed_on', (v_request.asked_at AT TIME ZONE 'UTC')::date,
    'use', (v_content -> 'use') - 'clear', 'required_fields', v_content -> 'requiredFields',
    'left_out_fields', v_left_out, 'review_email_match', v_row.review_email_match,
    'namespace', (
      SELECT pg_catalog.jsonb_build_object('id', n.id, 'tenant_id', n.tenant_id, 'environment', n.environment,
               'source_system', n.source_system, 'installation', n.installation, 'mode', n.mode)
        FROM public.imports_migration_source_namespaces AS n
       WHERE n.tenant_id = p_tenant_id AND n.environment = v_parent.environment AND n.id = v_parent.source_namespace_id),
    'source_id', (
      SELECT s.file_source_id FROM public.imports_migration_staged_rows AS s
       WHERE s.tenant_id = p_tenant_id AND s.environment = v_parent.environment AND s.import_id = v_parent.id
         AND s.plan_revision = v_parent.plan_revision AND s.row_number = v_row.row_number
         AND NOT EXISTS (
           SELECT FROM pg_catalog.jsonb_array_elements(s.content -> 'effects') AS e (item)
            WHERE e.item ->> 'field' = ANY(v_left_out)
              AND tenant_guard.import_fields_of_kinds(v_content, ARRAY['source_id']) ? (e.item ->> 'field'))),
    'row', v_payload);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.read_held_review(uuid, uuid, bigint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_held_review(uuid, uuid, bigint, boolean) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_held_review(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_hand_out boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.read_held_review(v_tenant, p_dispatch_request_id, p_fencing_token, p_hand_out);
END;
$function$;
REVOKE ALL ON FUNCTION public.read_held_review(uuid, uuid, bigint, boolean) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_held_review(uuid, uuid, bigint, boolean) TO service_role;

CREATE FUNCTION private.import_reversal_deadline(p_from timestamptz)
 RETURNS timestamptz
 LANGUAGE sql
 IMMUTABLE
 SET search_path TO ''
AS $function$
  SELECT p_from + interval '720 hours';
$function$;
REVOKE ALL ON FUNCTION private.import_reversal_deadline(timestamptz) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.import_reversal_deadline(timestamptz) TO tenant_guard;

CREATE FUNCTION tenant_guard.import_wrote(i public.imports_migration_imports)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT i.part_saved OR i.written_count + i.filled_in_count + i.kept_saved_count > 0
      OR i.review_saved_at IS NOT NULL OR tenant_guard.import_saved_part(i);
$function$;
REVOKE ALL ON FUNCTION tenant_guard.import_wrote(public.imports_migration_imports)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.import_wrote(public.imports_migration_imports) TO tenant_guard;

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
    'expired_count', 'reviewed_count', 'review_left_out_count', 'review_filled_in_count', 'review_not_filled_in_count',
    'review_kept_count', 'review_no_change_count', 'review_saved_at', 'reversal_deadline'];
  v_resume text[] := ARRAY['status', 'revision', 'finished_at', 'updated_at', 'resumed_by',
    'acting_profile_id', 'acting_assignment_id', 'resume_first_chunk', 'resume_chunk_shift',
    'importing_stopped', 'look_up_requested', 'part_saved', 'filing_given_up', 'filing_stopped',
    'no_result_count', 'partly_saved_count'];
  v_when_finished text[] := ARRAY['name', 'file_name', 'filing_given_up', 'filing_stopped', 'expired_count',
    'reviewed_count', 'review_left_out_count', 'review_filled_in_count', 'review_not_filled_in_count',
    'review_kept_count', 'review_no_change_count', 'review_saved_at', 'reversal_deadline'];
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
    IF NEW.status <> 'draft' OR NEW.revision <> 1 OR NEW.first_finished_at IS NOT NULL
       OR NEW.reviewed_count <> 0 OR NEW.review_left_out_count <> 0
       OR NEW.review_filled_in_count <> 0 OR NEW.review_not_filled_in_count <> 0
       OR NEW.review_kept_count <> 0 OR NEW.review_no_change_count <> 0
       OR NEW.review_saved_at IS NOT NULL OR NEW.reversal_deadline IS NOT NULL THEN
      RAISE EXCEPTION 'imports_migration_import_starts_as_draft' USING ERRCODE = '23514';
    END IF;

    NEW.plan_started_at := NULL;
    NEW.replaced_counts := NULL;

    RETURN NEW;
  END IF;

  NEW.reversal_deadline := CASE
    WHEN OLD.reversal_deadline IS NOT NULL THEN OLD.reversal_deadline
    WHEN NEW.review_saved_at IS NOT NULL THEN private.import_reversal_deadline(NEW.review_saved_at)
    WHEN NEW.kind IN ('people_import', 'gift_file') AND NEW.finished_at IS NOT NULL
         AND (NEW.status = 'done' OR (NEW.status = 'needs_attention' AND tenant_guard.import_wrote(NEW)))
      THEN private.import_reversal_deadline(NEW.finished_at) END;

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
  IF (NEW.reviewed_count, NEW.review_left_out_count, NEW.review_filled_in_count, NEW.review_not_filled_in_count,
      NEW.review_kept_count, NEW.review_no_change_count, NEW.review_saved_at)
     IS DISTINCT FROM
     (OLD.reviewed_count, OLD.review_left_out_count, OLD.review_filled_in_count, OLD.review_not_filled_in_count,
      OLD.review_kept_count, OLD.review_no_change_count, OLD.review_saved_at)
     AND (NEW.reviewed_count < OLD.reviewed_count OR NEW.review_left_out_count < OLD.review_left_out_count
          OR NEW.review_filled_in_count < OLD.review_filled_in_count
          OR NEW.review_not_filled_in_count < OLD.review_not_filled_in_count
          OR NEW.review_kept_count < OLD.review_kept_count OR NEW.review_no_change_count < OLD.review_no_change_count
          OR (OLD.review_saved_at IS NOT NULL AND OLD.review_saved_at IS DISTINCT FROM NEW.review_saved_at)
          OR NOT EXISTS (
            SELECT FROM public.imports_migration_held_reviews AS r
             WHERE r.tenant_id = NEW.tenant_id AND r.environment = NEW.environment
               AND r.import_id = NEW.id AND r.plan_revision = NEW.plan_revision
            HAVING NEW.reviewed_count = pg_catalog.count(*)
               AND NEW.review_left_out_count = pg_catalog.count(*) FILTER (WHERE r.outcome = 'left_out')
               AND NEW.review_filled_in_count = pg_catalog.count(*) FILTER (WHERE r.outcome = 'filled_in')
               AND NEW.review_not_filled_in_count = pg_catalog.count(*) FILTER (WHERE r.outcome = 'not_filled_in')
               AND NEW.review_kept_count = pg_catalog.count(*) FILTER (WHERE r.outcome = 'kept')
               AND NEW.review_no_change_count = pg_catalog.count(*) FILTER (WHERE r.outcome = 'no_change')
               AND NEW.review_saved_at IS NOT DISTINCT FROM
                   pg_catalog.min(r.reviewed_at) FILTER (WHERE tenant_guard.held_review_saved(r))))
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

CREATE OR REPLACE FUNCTION tenant_guard.import_results(i public.imports_migration_imports)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT pg_catalog.jsonb_build_object(
    'finished_at', i.finished_at,
    'reversal_deadline', i.reversal_deadline,
    'review_deadline', CASE WHEN i.held_count > i.expired_count + i.reviewed_count
      THEN tenant_guard.import_review_ends_at(i) END,
    'review_ended', coalesce(i.held_count > i.expired_count + i.reviewed_count, false)
      AND tenant_guard.import_review_ended(i, pg_catalog.statement_timestamp()),
    'outcomes', CASE WHEN i.confirmed_at IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'added', i.written_count,
      'not_added', i.not_written_count,
      'filled_in', i.filled_in_count + i.review_filled_in_count,
      'not_filled_in', i.not_filled_in_count + i.review_not_filled_in_count,
      'no_change', coalesce(i.no_change_count, 0) + i.review_no_change_count,
      'kept', coalesce(i.kept_count, 0) - coalesce(i.update_count - i.fill_in_count, 0)
              + i.kept_outcome_count + i.review_kept_count,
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

CREATE OR REPLACE FUNCTION tenant_guard.import_for_assignment(p_import public.imports_migration_imports, p_assignment_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE WHEN 'imports.prepare' = ANY (held.rights) THEN
           pg_catalog.to_jsonb(p_import) - 'first_finished_at' - 'writing_token' - 'failed_start_token' - 'filing_given_up'
             - 'file_sha256' - 'plan_sha256' - 'mapped_fields' - 'review_saved_at' - 'reversal_deadline'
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
    || pg_catalog.jsonb_build_object(
         'review_saved', p_import.review_saved_at IS NOT NULL,
         'review_filled_in_count', p_import.review_filled_in_count,
         'review_not_filled_in_count', p_import.review_not_filled_in_count,
         'review_kept_count', p_import.review_kept_count,
         'review_no_change_count', p_import.review_no_change_count)
    FROM (SELECT authz.assignment_capabilities(p_assignment_id) AS rights) AS held;
$function$;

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
  v_written := v_part OR p_import.saved_before_resume OR p_import.review_saved_at IS NOT NULL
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

  IF p_wish = 'cancel' AND (v_import.handed_out_to > 0 OR v_import.saved_before_resume
                              OR v_import.review_saved_at IS NOT NULL) THEN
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

CREATE FUNCTION tenant_guard.store_held_review(
  p_import public.imports_migration_imports, p_held public.imports_migration_held_rows, p_result jsonb)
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
REVOKE ALL ON FUNCTION tenant_guard.store_held_review(
  public.imports_migration_imports, public.imports_migration_held_rows, jsonb)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.store_held_review(
  public.imports_migration_imports, public.imports_migration_held_rows, jsonb) TO tenant_guard;

CREATE FUNCTION tenant_guard.release_held_review(
  p_import public.imports_migration_imports, p_request_id uuid, p_code text, p_row_number integer)
 RETURNS integer
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_released integer[];
  v_expired integer;
BEGIN
  WITH released AS (
    UPDATE public.imports_migration_held_rows AS h
       SET review_code = p_code, review_handed_out = false
     WHERE h.tenant_id = p_import.tenant_id AND h.environment = p_import.environment
       AND h.import_id = p_import.id AND h.plan_revision = p_import.plan_revision
       AND h.review_request_id = p_request_id AND h.state = 'held' AND h.review_code IS NULL
       AND (p_row_number IS NULL OR h.row_number = p_row_number)
       AND (p_code <> 'stopped_by_person' OR NOT h.review_handed_out)
    RETURNING h.row_number
  )
  SELECT pg_catalog.array_agg(r.row_number) INTO v_released FROM released AS r;

  IF v_released IS NULL THEN
    RETURN 0;
  END IF;

  IF tenant_guard.import_review_ended(p_import, pg_catalog.clock_timestamp()) THEN
    UPDATE public.imports_migration_held_rows AS h SET state = 'expired'
     WHERE h.tenant_id = p_import.tenant_id AND h.environment = p_import.environment
       AND h.import_id = p_import.id AND h.plan_revision = p_import.plan_revision
       AND h.review_request_id = p_request_id AND h.state = 'held' AND h.review_code = p_code
       AND h.row_number = ANY(v_released);
    GET DIAGNOSTICS v_expired = ROW_COUNT;

    UPDATE public.imports_migration_imports AS i SET expired_count = i.expired_count + v_expired
     WHERE i.tenant_id = p_import.tenant_id AND i.environment = p_import.environment
       AND i.id = p_import.id AND i.plan_revision = p_import.plan_revision;
  END IF;
  RETURN pg_catalog.cardinality(v_released);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.release_held_review(public.imports_migration_imports, uuid, text, integer)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.release_held_review(public.imports_migration_imports, uuid, text, integer)
  TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.settle_held_review(p_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_result jsonb, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_work record;
  v_parent public.imports_migration_imports%ROWTYPE;
  v_held public.imports_migration_held_rows%ROWTYPE;
  v_code text;
  v_more boolean;
  v_released integer;
  v_completion jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_work := tenant_guard.hold_held_review(p_tenant_id, p_dispatch_request_id, p_fencing_token, true);
  IF v_work.outcome <> 'held' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_work.outcome, 'tenant_id', p_tenant_id);
  END IF;
  v_parent := v_work.parent;
  v_held := v_work.held;

  IF (p_result IS NULL) = (p_code IS NULL)
     OR p_code NOT IN ('authority_lost', 'person_unavailable', 'organization_suspended',
                       'not_switched_on', 'replace_not_held', 'held_row_has_closed_column',
                       'held_row_cannot_be_used') THEN
    RAISE EXCEPTION 'imports: one result or one reason is required' USING ERRCODE = '22023';
  END IF;

  v_code := coalesce(v_work.refusal, p_code);
  IF v_code IS NULL THEN
    PERFORM tenant_guard.store_held_review(v_parent, v_held, p_result);
    v_released := 0;
  ELSE
    v_released := tenant_guard.release_held_review(v_parent, v_held.review_request_id, v_code,
      CASE WHEN v_code NOT IN ('authority_lost','organization_suspended','not_switched_on')
           THEN v_held.row_number END);
  END IF;

  SELECT EXISTS (
    SELECT FROM public.imports_migration_held_rows AS h
     WHERE h.tenant_id = v_parent.tenant_id AND h.environment = v_parent.environment
       AND h.import_id = v_parent.id AND h.plan_revision = v_parent.plan_revision
       AND h.review_request_id = v_held.review_request_id AND h.state = 'held' AND h.review_code IS NULL)
  INTO v_more;
  IF NOT v_more THEN
    PERFORM tenant_guard.request_next_import(p_tenant_id);
  END IF;

  v_completion := tenant_guard.complete_workflow_chunk(
    p_tenant_id, p_dispatch_request_id, p_fencing_token,
    pg_catalog.jsonb_build_object('reviewed', (v_code IS NULL)::integer, 'released', v_released), v_more);
  RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'tenant_id', p_tenant_id,
    'completion', v_completion, 'code', v_code);
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.settle_held_review(uuid, uuid, bigint, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.settle_held_review(uuid, uuid, bigint, jsonb, text) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.settle_held_review(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_fencing_token bigint, p_result jsonb, p_code text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.settle_held_review(v_tenant, p_dispatch_request_id, p_fencing_token, p_result, p_code);
END;
$function$;
REVOKE ALL ON FUNCTION public.settle_held_review(uuid, uuid, bigint, jsonb, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.settle_held_review(uuid, uuid, bigint, jsonb, text) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.stop_held_review(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_environment text;
  v_import public.imports_migration_imports%ROWTYPE;
  v_revision integer;
  v_released integer;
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

  IF v_import.kind <> 'people_import' OR v_import.confirmed_at IS NULL OR v_import.plan_revision IS DISTINCT FROM p_plan_revision THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'changed_elsewhere');
  END IF;

  SELECT q.import_revision INTO v_revision
    FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
     AND q.import_id = v_import.id AND q.plan_revision = v_import.plan_revision
     AND q.actor_id = v_ctx.actor_id AND q.request_id = p_request_id;
  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'held_row_not_found');
  END IF;

  v_released := tenant_guard.release_held_review(v_import, p_request_id, 'stopped_by_person', NULL);
  IF v_released > 0 AND tenant_guard.import_with_open_review(p_tenant_id) IS NULL THEN
    PERFORM tenant_guard.request_next_import(p_tenant_id);
  END IF;

  v_import.revision := v_revision;
  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_released > 0 THEN 'recorded' ELSE 'existing' END,
    'tenant_id', p_tenant_id, 'import', pg_catalog.to_jsonb(v_import));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.stop_held_review(uuid, uuid, uuid, uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.stop_held_review(uuid, uuid, uuid, uuid, integer, uuid) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.stop_held_review(p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_request_id uuid)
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

  RETURN tenant_guard.stop_held_review(v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_plan_revision, p_request_id);
END;
$function$;
REVOKE ALL ON FUNCTION public.stop_held_review(uuid, uuid, uuid, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.stop_held_review(uuid, uuid, uuid, integer, uuid) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.give_up_held_review(p_tenant_id uuid, p_dispatch_request_id uuid, p_held_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_unchanged jsonb;
  v_request public.workflow_dispatch_requests%ROWTYPE;
  v_work record;
  v_lease public.workflow_chunk_leases%ROWTYPE;
  v_parent public.imports_migration_imports%ROWTYPE;
  v_next uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_unchanged := pg_catalog.jsonb_build_object('outcome', 'unchanged', 'tenant_id', p_tenant_id);
  SELECT r.* INTO v_request FROM public.workflow_dispatch_requests AS r
   WHERE r.id = p_dispatch_request_id AND r.tenant_id = p_tenant_id
     AND r.product_area = 'imports-migration' AND r.workflow_name = 'workflows/chunk.requested'
     AND r.subject_type = 'import_review'
     FOR NO KEY UPDATE OF r;
  IF NOT FOUND OR v_request.status = 'processing' THEN
    RETURN v_unchanged;
  END IF;

  v_work := tenant_guard.hold_held_review(p_tenant_id, p_dispatch_request_id, NULL, false, true);
  v_lease := v_work.lease;
  v_parent := v_work.parent;
  IF v_work.outcome <> 'held' OR v_lease.status = 'completed'
     OR (v_lease.dispatch_request_id IS NOT NULL AND v_lease.dispatch_request_id <> p_dispatch_request_id)
     OR (p_held_token IS NOT NULL AND p_held_token IS DISTINCT FROM v_lease.fencing_token)
     OR (p_held_token IS NULL AND v_lease.dispatch_request_id IS NOT NULL
         AND (v_request.status <> 'dead_letter' OR v_lease.lease_expires_at > pg_catalog.clock_timestamp())) THEN
    RETURN v_unchanged;
  END IF;

  IF v_request.status IN ('pending', 'failed') THEN
    PERFORM tenant_guard.record_workflow_dispatch_outcome(
      p_tenant_id, p_dispatch_request_id, true, v_request.event_ids, NULL, NULL, NULL);
  END IF;
  PERFORM tenant_guard.claim_workflow_chunk(
    p_tenant_id, p_dispatch_request_id, NULL, p_held_token => p_held_token, p_stop => true);

  PERFORM tenant_guard.release_held_review(v_parent, (v_work.held).review_request_id, 'repeated_failure', NULL);
  v_next := tenant_guard.request_next_import(p_tenant_id);
  RETURN pg_catalog.jsonb_build_object('outcome', 'given_up', 'tenant_id', p_tenant_id, 'next_id', v_next,
    'failure', pg_catalog.jsonb_build_object('import_id', v_parent.id, 'code', 'repeated_failure'));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.give_up_held_review(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.give_up_held_review(uuid, uuid, bigint) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.give_up_held_review(p_expected_tenant_id uuid, p_dispatch_request_id uuid, p_held_token bigint)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT r.tenant_id INTO v_tenant
    FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_expected_tenant_id AND r.id = p_dispatch_request_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor');
  END IF;

  RETURN tenant_guard.give_up_held_review(v_tenant, p_dispatch_request_id, p_held_token);
END;
$function$;
REVOKE ALL ON FUNCTION public.give_up_held_review(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.give_up_held_review(uuid, uuid, bigint) TO service_role;

CREATE OR REPLACE FUNCTION public.list_given_up_import_starts(p_limit integer)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT coalesce(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('tenant_id', g.tenant_id, 'request_id', g.id)), '[]'::jsonb)
    FROM (
      SELECT o.tenant_id, o.id
        FROM (
          (SELECT DISTINCT ON (r.tenant_id) r.tenant_id, r.id, 1::bigint AS place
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
           ORDER BY r.tenant_id, r.created_at DESC)
          UNION ALL
          SELECT r.tenant_id, r.id,
                 pg_catalog.row_number() OVER (PARTITION BY r.tenant_id ORDER BY r.created_at DESC, r.id)
            FROM public.workflow_dispatch_requests AS r
           WHERE r.status = 'dead_letter'
             AND coalesce(r.dead_letter_at, r.created_at) >= pg_catalog.now() - interval '30 days'
             AND r.product_area = 'imports-migration'
             AND r.workflow_name = 'workflows/chunk.requested'
             AND r.subject_type = 'import_review'
        ) AS o
       ORDER BY o.place, pg_catalog.random()
       LIMIT GREATEST(p_limit, 0)
    ) AS g;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.request_waiting_import(p_tenant_id uuid, p_dispatch_request_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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

  IF EXISTS (
    SELECT FROM public.workflow_dispatch_requests AS r
     WHERE r.id = p_dispatch_request_id AND r.tenant_id = p_tenant_id
       AND r.workflow_name = 'workflows/chunk.requested' AND r.subject_type = 'import_review'
       AND r.product_area = 'imports-migration' AND r.status = 'dead_letter') THEN
    v_answer := tenant_guard.give_up_held_review(p_tenant_id, p_dispatch_request_id, NULL);
    v_request_id := (v_answer ->> 'next_id')::uuid;
    v_answer := v_answer - 'next_id' - 'outcome';
  ELSE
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
                'job', CASE WHEN j.import_id IS NOT NULL THEN 'import'
                            WHEN tenant_guard.import_with_open_review(v_import.tenant_id) IS NOT NULL THEN 'older_import'
                            ELSE 'first_importer' END,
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

CREATE FUNCTION tenant_guard.read_held_review_status(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_receipt public.imports_migration_held_review_requests%ROWTYPE;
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

  SELECT q.* INTO v_receipt FROM public.imports_migration_held_review_requests AS q
   WHERE q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
     AND q.import_id = v_import.id AND q.plan_revision = v_import.plan_revision AND q.actor_id = v_ctx.actor_id
   ORDER BY q.asked_at DESC, q.request_id LIMIT 1;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'tenant_id', v_import.tenant_id, 'request_id', v_receipt.request_id,
    'rows', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'row', h.row_number, 'record_id', h.record_id, 'state', h.state,
               'code', h.review_code, 'outcome', r.outcome, 'reason_code', r.reason_code,
               'saved_with_kept', coalesce(r.saved_with_kept, false)) ORDER BY h.row_number), '[]'::jsonb)
        FROM pg_catalog.unnest(v_receipt.rows) AS work(ordinal)
       CROSS JOIN LATERAL (
         SELECT h.row_number, h.record_id, h.state, h.review_code
           FROM public.imports_migration_held_rows AS h
          WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
            AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
            AND h.row_number BETWEEN work.ordinal AND work.ordinal
            AND h.review_request_id = v_receipt.request_id
          ORDER BY h.row_number LIMIT 1) AS h
        LEFT JOIN LATERAL (
          SELECT r.outcome, r.reason_code, r.saved_with_kept
            FROM public.imports_migration_held_reviews AS r
           WHERE r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment
             AND r.import_id = v_import.id AND r.plan_revision = v_import.plan_revision
             AND r.row_number BETWEEN work.ordinal AND work.ordinal AND r.operation_id = v_receipt.operation_id
             AND r.decision = 'bring_in'
           ORDER BY r.row_number LIMIT 1) AS r ON true
       WHERE h.state <> 'reviewed' OR r.outcome IS NOT NULL));
END;
$function$;
REVOKE ALL ON FUNCTION tenant_guard.read_held_review_status(uuid, uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_held_review_status(uuid, uuid, uuid, uuid, integer) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_held_review_status(p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer)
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

  RETURN tenant_guard.read_held_review_status(v_tenant, p_membership_id, p_actor_user_id, p_import_id, p_plan_revision);
END;
$function$;
REVOKE ALL ON FUNCTION public.read_held_review_status(uuid, uuid, uuid, integer) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.read_held_review_status(uuid, uuid, uuid, integer) TO service_role;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_held_import_rows(p_tenant_id uuid, p_membership_id uuid, p_actor_user_id uuid, p_import_id uuid, p_plan_revision integer, p_row_number integer, p_after_row integer, p_limit integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
 SET plan_cache_mode TO 'force_custom_plan'
 SET enable_sort TO 'off'
 SET jit TO 'off'
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_import public.imports_migration_imports%ROWTYPE;
  v_open boolean;
  v_content jsonb;
  v_restrictions jsonb;
  v_clears jsonb;
  v_left_out text[];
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

  SELECT p.content::jsonb INTO v_content FROM public.imports_migration_plan_revisions AS p
   WHERE p.tenant_id = v_import.tenant_id AND p.environment = v_import.environment
     AND p.import_id = v_import.id AND p.revision = v_import.plan_revision;
  v_left_out := ARRAY(
    SELECT l.field_key FROM public.imports_migration_left_out_fields AS l
     WHERE l.tenant_id = v_import.tenant_id AND l.environment = v_import.environment
       AND l.import_id = v_import.id
       AND (l.reason_code = 'confirmer_cannot_edit'
            OR l.run_revision = tenant_guard.import_run_revision(v_import))
     ORDER BY l.recorded_at, l.field_key);
  v_clears := coalesce(v_content #> '{use,clear}', '[]'::jsonb);
  v_restrictions := tenant_guard.import_fields_of_kinds(v_content, ARRAY['restriction']);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found', 'tenant_id', v_import.tenant_id,
    'use', (v_content -> 'use') - 'clear', 'required_fields', v_content -> 'requiredFields',
    'left_out_fields', v_left_out, 'rows', (
      WITH page AS MATERIALIZED (
        SELECT selected.entry AS held, h.row_number, h.record_id, h.state, h.review_request_id,
               s.household_key, s.visible_cells,
               h.state = 'held' AND h.review_request_id IS NOT NULL AND h.review_code IS NULL AS is_open,
               q.actor_id IS NOT DISTINCT FROM v_ctx.actor_id AS own
          FROM (
            SELECT h AS entry
              FROM public.imports_migration_held_rows AS h
             WHERE h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
               AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
               AND h.row_number >= coalesce(p_row_number, p_after_row)
               AND h.row_number <= coalesce(p_row_number, 2147483647)
               AND (p_row_number IS NOT NULL
                    OR (v_open AND h.state = 'held' AND h.row_number > p_after_row))
             ORDER BY h.row_number
             LIMIT CASE WHEN p_row_number IS NULL THEN p_limit ELSE 1 END
          ) AS selected
         CROSS JOIN LATERAL (SELECT (selected.entry).*) AS h
         CROSS JOIN LATERAL (
           SELECT s.household_key, src.visible_cells
             FROM public.imports_migration_staged_rows AS s
            CROSS JOIN LATERAL (
              SELECT src.visible_cells FROM private.import_review_source AS src
               WHERE src.tenant_id = v_import.tenant_id AND src.environment = v_import.environment
                 AND src.import_id = v_import.id AND src.plan_revision = v_import.plan_revision
                 AND src.row_number BETWEEN h.row_number AND h.row_number
               ORDER BY src.row_number LIMIT 1) AS src
            WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
              AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
              AND s.row_number BETWEEN h.row_number AND h.row_number
            ORDER BY s.row_number LIMIT 1) AS s
          LEFT JOIN public.imports_migration_held_review_requests AS q
            ON q.tenant_id = v_import.tenant_id AND q.environment = v_import.environment
           AND q.import_id = v_import.id AND q.plan_revision = v_import.plan_revision
           AND q.request_id = h.review_request_id
      ), households AS MATERIALIZED (
        SELECT keys.household_key, (
          SELECT pg_catalog.count(DISTINCT CASE WHEN m.planned = 'held' THEN h.record_id::text
                 WHEN m.planned = 'new' THEN m.row_number::text ELSE coalesce(m.record_id::text, m.row_number::text) END)
            FROM (
              SELECT s.planned, s.row_number, s.record_id
                FROM public.imports_migration_staged_rows AS s
               WHERE s.tenant_id = v_import.tenant_id AND s.environment = v_import.environment
                 AND s.import_id = v_import.id AND s.plan_revision = v_import.plan_revision
                 AND s.household_key BETWEEN keys.household_key AND keys.household_key
                 AND s.planned IN ('new', 'fill_in', 'no_change', 'kept', 'needs_decision', 'held')
               ORDER BY s.household_key OFFSET 0) AS m
            LEFT JOIN LATERAL (
              SELECT h.record_id FROM public.imports_migration_held_rows AS h
               WHERE m.planned = 'held' AND h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
                 AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
                 AND h.row_number BETWEEN m.row_number AND m.row_number
                 AND (h.state = 'held' OR (h.state = 'reviewed' AND h.review_code IS NULL AND h.review_handed_out))
               ORDER BY h.row_number LIMIT 1) AS h ON true) AS members
          FROM (SELECT DISTINCT household_key FROM page
                 WHERE household_key IS NOT NULL AND state = 'held' AND NOT is_open AND v_open) AS keys
      )
      SELECT coalesce(pg_catalog.jsonb_agg(
        pg_catalog.jsonb_build_object(
          'row', p.row_number, 'record_id', p.record_id, 'state', p.state,
          'record_revision', (p.held).record_revision,
          'prior_request_id', p.review_request_id, 'open', p.is_open, 'own', p.own,
          'review_code', CASE WHEN p.own THEN (p.held).review_code END,
          'cells', CASE WHEN v_clears = '[]'::jsonb THEN p.visible_cells ELSE (
            SELECT coalesce(pg_catalog.jsonb_agg(c.item ORDER BY c.place), '[]'::jsonb)
              FROM pg_catalog.jsonb_array_elements(p.visible_cells) WITH ORDINALITY AS c(item, place)
             WHERE (v_clears ? (c.item ->> 'field')) IS NOT TRUE) END)
        || CASE WHEN v_open AND p.state = 'held' AND NOT p.is_open THEN
             (tenant_guard.held_review_row(p.held, v_restrictions, v_left_out, v_clears)
              - ARRAY['changes','withheld_changes','withheld_replacements','ordinal','fitted_record_ids'])
             || pg_catalog.jsonb_build_object('household_rows', coalesce(households.members, 0))
           ELSE '{}'::jsonb END ORDER BY p.row_number), '[]'::jsonb)
        FROM page AS p LEFT JOIN households ON households.household_key = p.household_key));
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
  SELECT p_import.finished_at IS NOT NULL AND (EXISTS (
    SELECT FROM public.imports_migration_row_outcomes AS o
     WHERE o.tenant_id = p_import.tenant_id
       AND o.environment = p_import.environment
       AND o.import_id = p_import.id
       AND (o.added_record_id IS NOT NULL OR o.changed_record_id IS NOT NULL))
    OR EXISTS (
      SELECT FROM public.imports_migration_held_reviews AS r
       WHERE r.tenant_id = p_import.tenant_id AND r.environment = p_import.environment
         AND r.import_id = p_import.id AND r.plan_revision = p_import.plan_revision
         AND r.decision = 'bring_in' AND r.changed));
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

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
      FROM (
        SELECT coalesce(o.added_record_id, o.changed_record_id) AS id
          FROM public.imports_migration_row_outcomes AS o
         WHERE o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
           AND o.import_id = v_import.id
        UNION ALL
        SELECT r.matched_record_id
          FROM public.imports_migration_held_reviews AS r
         WHERE r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment
           AND r.import_id = v_import.id AND r.plan_revision = v_import.plan_revision
           AND r.decision = 'bring_in' AND r.changed
      ) AS person
     WHERE person.id IS NOT NULL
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
     AND i.id = p_import_id FOR SHARE OF i;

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
  IF p_group IN ('fill_in', 'kept', 'no_change') AND v_import.reviewed_count > v_import.review_left_out_count THEN
    v_planned := v_planned || ARRAY['held'];
  END IF;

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
    'brought_in_count', v_import.reviewed_count - v_import.review_left_out_count,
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
              SELECT s.*, effective.outcome, effective.group_name, o.added_record_id,
                     CASE WHEN effective.brought_in THEN r.reason_code ELSE o.outcome_code END AS outcome_code,
                     CASE WHEN effective.brought_in THEN r.left_out_fields ELSE o.outcome_left_out END AS outcome_left_out,
                     effective.record_id AS shown_record_id, effective.brought_in,
                     CASE WHEN effective.brought_in THEN h.review_changes ELSE s.changes END AS shown_changes,
                     h.state = 'expired' AS expired,
                     coalesce(r.decision = 'leave_out', false) AS left_out_in_review,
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
                   WHERE v_import.confirmed_at IS NOT NULL AND s.planned <> 'held'
                     AND o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
                     AND o.import_id = v_import.id AND o.row_number BETWEEN s.row_number AND s.row_number
                   ORDER BY o.row_number LIMIT 1
                ) AS o ON true
                LEFT JOIN LATERAL (
                  SELECT h.state, h.record_id, h.review_changes
                    FROM public.imports_migration_held_rows AS h
                   WHERE v_import.expired_count + v_import.reviewed_count > 0 AND s.planned = 'held'
                     AND h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
                     AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
                     AND h.row_number BETWEEN s.row_number AND s.row_number
                   ORDER BY h.row_number LIMIT 1
                ) AS h ON true
                LEFT JOIN LATERAL (
                  SELECT r.decision, r.outcome, r.reason_code, r.left_out_fields
                    FROM public.imports_migration_held_reviews AS r
                   WHERE v_import.reviewed_count > 0 AND s.planned = 'held'
                     AND r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment
                     AND r.import_id = v_import.id AND r.plan_revision = v_import.plan_revision
                     AND r.row_number BETWEEN s.row_number AND s.row_number
                   ORDER BY r.row_number LIMIT 1
                ) AS r ON true
                CROSS JOIN LATERAL (
                  SELECT coalesce(r.decision = 'bring_in', false) AS brought_in,
                         CASE WHEN s.planned = 'held' THEN CASE WHEN r.decision = 'bring_in' THEN h.record_id END
                              ELSE s.record_id END AS record_id,
                         CASE WHEN r.decision = 'bring_in' THEN r.outcome ELSE o.outcome END AS outcome,
                         CASE WHEN h.state = 'expired' OR r.decision = 'leave_out' THEN 'left_out'
                              WHEN r.outcome = 'kept' OR o.outcome = 'kept' THEN 'kept'
                              WHEN r.outcome = 'no_change' THEN 'no_change'
                              WHEN r.outcome IN ('filled_in','not_filled_in') THEN 'fill_in'
                              ELSE s.planned END AS group_name
                ) AS effective
               WHERE (p_group IS NULL OR effective.group_name = p_group)
                   AND (p_outcome IS NULL
                        OR (p_outcome = 'did_not_come_in'
                            AND (effective.outcome IN ('not_added','not_filled_in')
                                 OR s.planned = 'left_out' OR (s.planned = 'held' AND NOT effective.brought_in)
                                 OR (effective.outcome IS NULL
                                     AND (s.planned IN ('new','fill_in')
                                          OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb)))))
                        OR effective.outcome = p_outcome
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
                 'group', page.group_name,
                 'brought_in', page.brought_in,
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
                 'record_id', page.shown_record_id,
                 'multiple', coalesce(pg_catalog.cardinality(page.fitted_record_ids) > 1, false),
                 'match_options', coalesce(page.content -> 'match_options', '[]'::jsonb),
                 'matched_by', page.matched_by,
                 'match_planned', page.match_planned,
                 'changes', page.shown_changes,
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
     AND i.id = p_import_id FOR SHARE OF i;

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
        'outcome', 'found', 'tenant_id', v_import.tenant_id,
        'revision', v_import.revision, 'brought_in_count', 0, 'records', (
          SELECT coalesce(pg_catalog.jsonb_agg(r.item || '{"expired":false,"left_out_in_review":false,"brought_in":false}'::jsonb ORDER BY r.n), '[]'::jsonb)
            FROM pg_catalog.jsonb_array_elements(v_records) WITH ORDINALITY AS r(item, n)));
    END IF;
  END IF;

  v_planned := CASE WHEN p_group IN ('fill_in', 'kept') THEN ARRAY['fill_in', 'kept']
                    WHEN p_group = 'left_out' AND v_import.expired_count + v_import.review_left_out_count > 0
                      THEN ARRAY['left_out', 'held']
                    ELSE ARRAY[p_group] END;
  IF p_group IN ('fill_in', 'kept', 'no_change') AND v_import.reviewed_count > v_import.review_left_out_count THEN
    v_planned := v_planned || ARRAY['held'];
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_import.tenant_id,
    'revision', v_import.revision,
    'brought_in_count', v_import.reviewed_count - v_import.review_left_out_count,
    'records', (
      SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'record_id', r.record_id, 'address_open', r.address_open, 'related', r.related, 'set_records', r.set_records,
               'multiple', r.multiple,
               'reason_code', r.reason_code,
               'refused_choice', r.refused_choice,
               'left_out_fields', r.left_out_fields,
               'excluded', r.excluded,
               'expired', r.expired,
               'left_out_in_review', r.left_out_in_review, 'brought_in', r.brought_in,
               'address_from_service', r.address_from_service,
               'rows', r.found,
               'last_row', r.last_row)), '[]'::jsonb)
        FROM (
          SELECT coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false) AS multiple,
                 s.address_role IS NOT DISTINCT FROM 'open' AS address_open, s.related_row IS NOT NULL AS related,
                 CASE WHEN s.address_role IS NOT NULL OR s.related_row IS NOT NULL THEN
                  tenant_guard.import_peer_records(v_import.tenant_id, v_import.environment, v_import.id, v_import.plan_revision, s.address_key, s.related_row) END AS set_records,
                 effective.record_id, s.reason_code, s.refused_choice, effective.omissions AS left_out_fields,
                 s.content ? 'excluded' AS excluded, coalesce((s.content ->> 'address_from_service')::boolean, false) AS address_from_service,
                 coalesce(h.state = 'expired', false) AS expired, effective.brought_in,
                 coalesce(r.decision = 'leave_out', false) AS left_out_in_review,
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
               WHERE v_import.confirmed_at IS NOT NULL AND s.planned <> 'held'
                 AND o.tenant_id = v_import.tenant_id AND o.environment = v_import.environment
                 AND o.import_id = v_import.id AND o.row_number BETWEEN s.row_number AND s.row_number
               ORDER BY o.row_number LIMIT 1
            ) AS o ON true
            LEFT JOIN LATERAL (
              SELECT h.state, h.record_id
                FROM public.imports_migration_held_rows AS h
               WHERE v_import.expired_count + v_import.reviewed_count > 0 AND s.planned = 'held'
                 AND h.tenant_id = v_import.tenant_id AND h.environment = v_import.environment
                 AND h.import_id = v_import.id AND h.plan_revision = v_import.plan_revision
                 AND h.row_number BETWEEN s.row_number AND s.row_number
               ORDER BY h.row_number LIMIT 1
            ) AS h ON true
            LEFT JOIN LATERAL (
              SELECT r.decision, r.outcome, r.left_out_fields
                FROM public.imports_migration_held_reviews AS r
               WHERE v_import.reviewed_count > 0 AND s.planned = 'held'
                 AND r.tenant_id = v_import.tenant_id AND r.environment = v_import.environment
                 AND r.import_id = v_import.id AND r.plan_revision = v_import.plan_revision
                 AND r.row_number BETWEEN s.row_number AND s.row_number
               ORDER BY r.row_number LIMIT 1
            ) AS r ON true
            CROSS JOIN LATERAL (
              SELECT coalesce(r.decision = 'bring_in', false) AS brought_in,
                     CASE WHEN s.planned = 'held' THEN CASE WHEN r.decision = 'bring_in' THEN h.record_id END
                          ELSE s.record_id END AS record_id,
                     CASE WHEN r.decision = 'bring_in' THEN r.outcome ELSE o.outcome END AS outcome,
                     CASE WHEN h.state = 'expired' OR r.decision = 'leave_out' THEN 'left_out'
                          WHEN r.outcome = 'kept' OR o.outcome = 'kept' THEN 'kept'
                          WHEN r.outcome = 'no_change' THEN 'no_change'
                          WHEN r.outcome IN ('filled_in','not_filled_in') THEN 'fill_in'
                          ELSE s.planned END AS group_name,
                     CASE WHEN r.decision = 'bring_in' THEN r.left_out_fields ELSE s.left_out_fields END AS omissions
            ) AS effective
           WHERE (p_group IS NULL OR effective.group_name = p_group)
               AND (p_outcome IS NULL
                    OR (p_outcome = 'did_not_come_in'
                        AND (effective.outcome IN ('not_added','not_filled_in')
                             OR s.planned = 'left_out' OR (s.planned = 'held' AND NOT effective.brought_in)
                             OR (effective.outcome IS NULL
                                 AND (s.planned IN ('new','fill_in')
                                      OR (s.planned = 'kept' AND s.changes @> '[{"kept": false}]'::jsonb)))))
                    OR effective.outcome = p_outcome
                    OR (p_outcome = 'kept'
                        AND s.planned = 'kept'
                        AND NOT s.changes @> '[{"kept": false}]'::jsonb))
           GROUP BY address_open, related, set_records, coalesce(pg_catalog.cardinality(s.fitted_record_ids) > 1, false), effective.record_id,
                    s.reason_code, s.refused_choice, effective.omissions, coalesce((s.content ->> 'address_from_service')::boolean, false),
                    s.content ? 'excluded', coalesce(h.state = 'expired', false), effective.brought_in, coalesce(r.decision = 'leave_out', false)
        ) AS r));
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
