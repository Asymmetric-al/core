-- WP8b pull request 3, piece P1 (AL-2681), item zero: a line's worker is
-- found one way everywhere, a worker's own fund line is a line that names
-- that worker, and a post that keeps failing goes to a person.
--
-- 1. private.line_worker_id(tenant, missionary, fund) answers a line's
--    worker: the line's own missionary_id, or else the missionary_id of the
--    line's fund in the same organization, or NULL for an organization fund.
--    It refuses (42501) unless the guard tenant is the organization asked
--    about. Only tenant_guard may execute it.
-- 2. private.receipt_fact_lines(tenant, staged gift) builds a gift's receipt
--    facts lines. A line whose worker private.line_worker_id finds names that
--    worker and takes its label from the name projection
--    (private.worker_public_name_for: the alias when there is one), never the
--    fund's free-text name; its Fund ID stays. Any other line takes its
--    fund's name, and an organization fund's line that is not a fee cover
--    also its restriction class, as before. Same tenant check; only
--    tenant_guard may execute it.
-- 3. private.staged_gift_auto_post_failures counts, per gift, the runs of the
--    posting worker that failed, with the last failure's SQLSTATE (never its
--    message). RLS on and forced, no grant: only
--    private.auto_post_failed_runs (read) and private.count_auto_post_failure
--    (count) reach it, each with the same tenant check and executable by
--    tenant_guard alone. A count is a compare-and-set on the runs the
--    caller saw before it tried: two runs of one gift at once count once.
-- 4. public.staged_gift_holds accepts the reason 'auto_post_failed'; its
--    reason check is replaced (NOT VALID, then VALIDATE).
-- 5. tenant_guard.money_apply_payment_event is replaced as 20261201000100
--    wrote it, with one change: the restricted_worker hold at staging finds
--    each line's worker through private.line_worker_id, so a line to a
--    restricted worker's own fund is held as a line naming that worker is,
--    and approval by hand meets that hold.
-- 6. tenant_guard.auto_post_staged_gift is replaced as its owner, as
--    20261206010000 wrote it, with three changes: it finds the lines' workers
--    through private.line_worker_id; its facts lines are
--    private.receipt_fact_lines; and everything after its first read of the
--    gift runs in one block whose failure (any SQLSTATE, query_canceled
--    included) rolls back the post. The body inside the block is indented
--    by two spaces; compare it with 20261206010000 ignoring whitespace.
--    After a failure, with the count of failed runs read before the block:
--    a. A transient failure (40001, 40P01, 55P03, 57014) of a run that saw
--       fewer than two counted runs is counted and answers outcome
--       'failed', leaving the gift due.
--    b. Any other failure leads to a hold. The handler first takes the
--       locks again in approval's order (the organization FOR SHARE, the
--       setting FOR SHARE, the donation, the gift) and only then counts, so
--       it never holds the gift (as the count's foreign key does) while it
--       waits for the donation. An organization no longer active then
--       answers outcome 'refused', refusal 'organization_inactive', as the
--       entry does, with nothing counted or written. Otherwise the run is
--       counted; a gift posted meanwhile answers 'already_posted'; one that
--       has had an 'auto_post_failed' hold, open or resolved, answers 'held'
--       with nothing recorded (a hold a person resolved while this run was
--       failing is not written again); else the hold 'auto_post_failed' is
--       recorded (details: the SQLSTATE and the count), the gift is marked
--       held, the audit row is written, and the answer is 'held'.
--    c. A statement deadline or a cancel request fires once: once the block
--       has caught it (57014), the rest of the call runs with no deadline.
--       So the handler sets lock_timeout to 3s for itself, transaction-local,
--       and puts the caller's value back before it answers. Each of its lock
--       waits then ends within 3 seconds; one that reaches the bound raises
--       55P03. Nothing in the handler is caught: an error there rolls the
--       whole call back, the run is not counted, and the next run tries
--       again.
-- 7. tenant_guard.approve_and_post_staged_gift is replaced as its owner, as
--    20261203010100 wrote it, with two changes: its facts lines are
--    private.receipt_fact_lines; and after its gift and its lines' balance
--    it takes FOR SHARE, by Party id, the Party of every line's worker
--    (found through private.line_worker_id), as the worker does in the same
--    place of the same order. A restriction, which locks the Party FOR
--    UPDATE, therefore waits for an approval that has read the worker's
--    name, and an approval waits for an open restriction and then reads
--    the name it leaves.
--
-- Locks: ACCESS EXCLUSIVE on public.staged_gift_holds from the reason check's
-- swap until COMMIT (the table is small; VALIDATE reads it once).
-- staged_gifts and tenants take a SHARE ROW EXCLUSIVE lock for the new
-- table's foreign keys. CREATE FUNCTION and each CREATE OR REPLACE take the
-- function's object lock; GRANT and REVOKE take the schema's and the
-- functions' catalog rows. lock_timeout = '5s' stops a run rather than let it
-- queue behind a running apply, post or hold.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at CREATE FUNCTION private.line_worker_id (42723, function already
-- exists), rolling back and changing nothing. This file has committed when
-- this read-only check is true (false, never an error, before it has):
--   SELECT to_regprocedure('private.line_worker_id(uuid, uuid, uuid)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261206020000.
--
-- Down, an operator's last resort, only after the build that relies on these
-- holds, labels and counts is rolled back. Holds already recorded stay; they
-- are ordinary holds a person resolves, and an 'auto_post_failed' hold keeps
-- its reason, so the old reason check comes back NOT VALID. Receipt facts
-- already written stay as written. The full Down:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   re-run, verbatim, the CREATE OR REPLACE of
--     tenant_guard.money_apply_payment_event from 20261201000100;
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard; SET LOCAL ROLE tenant_guard;
--   re-run the CREATE FUNCTION tenant_guard.auto_post_staged_gift from
--     20261206010000 as CREATE OR REPLACE, otherwise verbatim;
--   re-run, verbatim, the CREATE OR REPLACE of
--     tenant_guard.approve_and_post_staged_gift from 20261203010100;
--   RESET ROLE; REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   ALTER TABLE public.staged_gift_holds
--     DROP CONSTRAINT staged_gift_holds_reason_check,
--     ADD CONSTRAINT staged_gift_holds_reason_check
--       CHECK (reason IN ('name_mismatch', 'possible_duplicate', 'restricted_worker',
--                         'large_gift', 'threshold_currency_unknown')) NOT VALID;
--   DROP FUNCTION private.count_auto_post_failure(uuid, uuid, integer, text);
--   DROP FUNCTION private.auto_post_failed_runs(uuid, uuid);
--   DROP TABLE private.staged_gift_auto_post_failures;
--   DROP FUNCTION private.receipt_fact_lines(uuid, uuid);
--   DROP FUNCTION private.line_worker_id(uuid, uuid, uuid);
--   COMMIT;

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.line_worker_id(
  p_tenant_id UUID,
  p_missionary_id UUID,
  p_fund_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  IF p_missionary_id IS NOT NULL THEN
    RETURN p_missionary_id;
  END IF;

  RETURN (
    SELECT f.missionary_id
      FROM public.funds AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.id = p_fund_id
  );
END;
$$;

ALTER FUNCTION private.line_worker_id(UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.line_worker_id(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.line_worker_id(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.receipt_fact_lines(
  p_tenant_id UUID,
  p_staged_gift_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_alloc RECORD;
  v_worker UUID;
  v_fund_name TEXT;
  v_fund_kind TEXT;
  v_fund_restriction_class TEXT;
  v_line JSONB;
  v_lines JSONB := '[]'::JSONB;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  FOR v_alloc IN
    SELECT a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover, a.amount
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
     ORDER BY a.line_number
  LOOP
    v_worker := private.line_worker_id(p_tenant_id, v_alloc.missionary_id, v_alloc.fund_id);
    v_fund_name := NULL;
    v_fund_kind := NULL;
    v_fund_restriction_class := NULL;
    IF v_alloc.fund_id IS NOT NULL THEN
      SELECT f.name, f.fund_kind, f.restriction_class
        INTO v_fund_name, v_fund_kind, v_fund_restriction_class
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.id = v_alloc.fund_id;
    END IF;

    v_line := pg_catalog.jsonb_build_object(
      'line_number', v_alloc.line_number,
      'amount_cents', v_alloc.amount,
      'is_fee_cover', v_alloc.is_fee_cover,
      'fund_id', v_alloc.fund_id,
      'missionary_id', v_worker,
      'label', CASE
                 WHEN v_worker IS NOT NULL THEN private.worker_public_name_for(p_tenant_id, v_worker)
                 ELSE v_fund_name
               END
    );
    IF v_alloc.fund_id IS NOT NULL
       AND NOT v_alloc.is_fee_cover
       AND v_fund_kind = 'organization' THEN
      v_line := v_line || pg_catalog.jsonb_build_object(
        'restriction_class', v_fund_restriction_class
      );
    END IF;

    v_lines := v_lines || pg_catalog.jsonb_build_array(v_line);
  END LOOP;

  RETURN v_lines;
END;
$$;

ALTER FUNCTION private.receipt_fact_lines(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_fact_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.receipt_fact_lines(UUID, UUID) TO tenant_guard;

CREATE TABLE private.staged_gift_auto_post_failures (
  tenant_id UUID NOT NULL,
  staged_gift_id UUID NOT NULL,
  failed_runs INTEGER NOT NULL
    CONSTRAINT staged_gift_auto_post_failures_runs_check CHECK (failed_runs > 0),
  last_sqlstate TEXT NOT NULL
    CONSTRAINT staged_gift_auto_post_failures_sqlstate_check CHECK (last_sqlstate ~ '^[0-9A-Z]{5}$'),
  last_failed_at TIMESTAMPTZ NOT NULL,
  CONSTRAINT staged_gift_auto_post_failures_pkey PRIMARY KEY (tenant_id, staged_gift_id),
  CONSTRAINT staged_gift_auto_post_failures_gift_fk
    FOREIGN KEY (staged_gift_id)
    REFERENCES public.staged_gifts (id)
    ON DELETE RESTRICT,
  CONSTRAINT staged_gift_auto_post_failures_tenant_fk
    FOREIGN KEY (tenant_id)
    REFERENCES public.tenants (id)
    ON DELETE RESTRICT
);
ALTER TABLE private.staged_gift_auto_post_failures OWNER TO postgres;
ALTER TABLE private.staged_gift_auto_post_failures ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.staged_gift_auto_post_failures FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.staged_gift_auto_post_failures
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.auto_post_failed_runs(
  p_tenant_id UUID,
  p_staged_gift_id UUID
)
RETURNS INTEGER
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  RETURN COALESCE((
    SELECT f.failed_runs
      FROM private.staged_gift_auto_post_failures AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.staged_gift_id = p_staged_gift_id
  ), 0);
END;
$$;

CREATE FUNCTION private.count_auto_post_failure(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_seen INTEGER,
  p_sqlstate TEXT
)
RETURNS INTEGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_runs INTEGER;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  INSERT INTO private.staged_gift_auto_post_failures AS f (
    tenant_id,
    staged_gift_id,
    failed_runs,
    last_sqlstate,
    last_failed_at
  )
  SELECT g.tenant_id,
         g.id,
         1,
         p_sqlstate,
         pg_catalog.clock_timestamp()
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_staged_gift_id
  ON CONFLICT (tenant_id, staged_gift_id) DO UPDATE
     SET failed_runs = f.failed_runs + 1,
         last_sqlstate = EXCLUDED.last_sqlstate,
         last_failed_at = EXCLUDED.last_failed_at
   WHERE f.failed_runs = p_seen
  RETURNING f.failed_runs INTO v_runs;

  IF v_runs IS NULL THEN
    SELECT f.failed_runs
      INTO v_runs
      FROM private.staged_gift_auto_post_failures AS f
     WHERE f.tenant_id = p_tenant_id
       AND f.staged_gift_id = p_staged_gift_id;
  END IF;

  RETURN v_runs;
END;
$$;

ALTER FUNCTION private.auto_post_failed_runs(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.count_auto_post_failure(UUID, UUID, INTEGER, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION
  private.auto_post_failed_runs(UUID, UUID),
  private.count_auto_post_failure(UUID, UUID, INTEGER, TEXT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION
  private.auto_post_failed_runs(UUID, UUID),
  private.count_auto_post_failure(UUID, UUID, INTEGER, TEXT)
  TO tenant_guard;

ALTER TABLE public.staged_gift_holds
  DROP CONSTRAINT staged_gift_holds_reason_check,
  ADD CONSTRAINT staged_gift_holds_reason_check
    CHECK (reason IN ('name_mismatch', 'possible_duplicate', 'restricted_worker',
                      'large_gift', 'threshold_currency_unknown', 'auto_post_failed'))
    NOT VALID;
ALTER TABLE public.staged_gift_holds
  VALIDATE CONSTRAINT staged_gift_holds_reason_check;

CREATE OR REPLACE FUNCTION tenant_guard.money_apply_payment_event(p_event_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_event RECORD;
  v_found BOOLEAN;
  v_payload JSONB;
  v_object JSONB;
  v_effect TEXT;
  v_pi TEXT;
  v_amount BIGINT;
  v_received BIGINT;
  v_currency TEXT;
  v_operation TEXT;
  v_link RECORD;
  v_intake RECORD;
  v_request RECORD;
  v_candidate UUID;
  v_create RECORD;
  v_cancel_id UUID;
  v_case_id UUID;
  v_reason TEXT;
  v_operation_id UUID;
  v_earlier TEXT;
  v_newer BOOLEAN;
  v_status_after TEXT;
  v_gift_id UUID;
  v_line_count BIGINT;
  v_observed UUID;
  v_task_id UUID;
  v_outcome TEXT;
  v_contact RECORD;
  v_party UUID;
  v_via TEXT;
  v_donor_count BIGINT;
  v_donor_id UUID;
  v_donor_name TEXT;
  v_membership BOOLEAN;
  v_match_email TEXT;
  v_norm_email TEXT;
  v_given_name TEXT;
  v_candidates UUID[];
  v_holds JSONB;
  v_restricted UUID[];
  v_threshold BIGINT;
  v_large TEXT;
  v_attribution_held BOOLEAN;
  v_cancels UUID[];
  v_declines BIGINT;
  v_abandoned UUID[];
  v_moved BIGINT;
  v_cancel_params JSONB;
  v_cancel_op UUID;
  v_parked_op UUID;
  v_binding_id UUID;
  v_binding_status TEXT;
  v_disconnect_task UUID;
  v_abandon_at TIMESTAMPTZ;
BEGIN
  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The money core runs only at READ COMMITTED.';
  END IF;

  SELECT e.id, e.tenant_id, e.stripe_event_id, e.event_type, e.livemode,
         e.provider_account_id, e.event_created_at, e.raw_payload
    INTO v_event
    FROM public.stripe_connect_events AS e
   WHERE e.id = p_event_id;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment event with this id in the entered tenant.';
  END IF;

  v_payload := v_event.raw_payload;

  IF (pg_catalog.jsonb_typeof(v_payload) = 'object'
      AND pg_catalog.jsonb_typeof(v_payload -> 'object') = 'string'
      AND (v_payload ->> 'object') = 'event'
      AND pg_catalog.jsonb_typeof(v_payload -> 'id') = 'string'
      AND (v_payload ->> 'id') = v_event.stripe_event_id
      AND pg_catalog.jsonb_typeof(v_payload -> 'type') = 'string'
      AND (v_payload ->> 'type') = v_event.event_type
      AND pg_catalog.jsonb_typeof(v_payload -> 'account') = 'string'
      AND (v_payload ->> 'account') = v_event.provider_account_id
      AND pg_catalog.jsonb_typeof(v_payload -> 'livemode') = 'boolean'
      AND (v_payload -> 'livemode') = pg_catalog.to_jsonb(v_event.livemode)
      AND pg_catalog.jsonb_typeof(v_payload -> 'created') = 'number'
      AND CASE
            WHEN (v_payload ->> 'created') ~ '^(0|[1-9][0-9]{0,10})$' THEN
              pg_catalog.to_timestamp((v_payload ->> 'created')::DOUBLE PRECISION) = v_event.event_created_at
            ELSE false
          END) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s object, id, type, account, mode or creation time disagrees with its row.';
  END IF;

  v_effect := CASE v_event.event_type
    WHEN 'payment_intent.succeeded' THEN 'succeeded'
    WHEN 'payment_intent.canceled' THEN 'canceled'
    WHEN 'payment_intent.processing' THEN 'processing'
    WHEN 'payment_intent.payment_failed' THEN 'payment_failed'
  END;

  IF v_effect IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'ignored_type');
  END IF;

  v_object := v_payload -> 'data' -> 'object';

  IF (pg_catalog.jsonb_typeof(v_payload -> 'data') = 'object'
      AND pg_catalog.jsonb_typeof(v_object) = 'object'
      AND pg_catalog.jsonb_typeof(v_object -> 'object') = 'string'
      AND (v_object ->> 'object') = 'payment_intent'
      AND pg_catalog.jsonb_typeof(v_object -> 'id') = 'string'
      AND (v_object ->> 'id') ~ '^pi_[A-Za-z0-9]+$'
      AND pg_catalog.jsonb_typeof(v_object -> 'amount') = 'number'
      AND (v_object ->> 'amount') ~ '^(0|[1-9][0-9]{0,17})$'
      AND (v_effect <> 'succeeded'
           OR (pg_catalog.jsonb_typeof(v_object -> 'amount_received') = 'number'
               AND (v_object ->> 'amount_received') ~ '^(0|[1-9][0-9]{0,17})$'))
      AND pg_catalog.jsonb_typeof(v_object -> 'currency') = 'string'
      AND (v_object ->> 'currency') ~ '^[a-z]{3}$'
      AND pg_catalog.jsonb_typeof(v_object -> 'livemode') = 'boolean'
      AND (v_object -> 'livemode') = pg_catalog.to_jsonb(v_event.livemode)
      AND pg_catalog.jsonb_typeof(v_object -> 'metadata') = 'object') IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s PaymentIntent is not a PaymentIntent of this mode with integer amounts, a currency and metadata.';
  END IF;

  v_pi := v_object ->> 'id';
  v_amount := (v_object ->> 'amount')::BIGINT;
  v_received := CASE WHEN v_effect = 'succeeded' THEN (v_object ->> 'amount_received')::BIGINT END;
  v_currency := v_object ->> 'currency';

  SELECT l.task_id, l.metadata
    INTO v_link
    FROM public.mission_control_task_links AS l
   WHERE l.tenant_id = v_event.tenant_id
     AND l.record_type = 'stripe_connect_event'
     AND l.record_id = p_event_id::TEXT
     AND l.relationship = 'payment_contradiction';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'contradiction',
      'reason', v_link.metadata ->> 'reason',
      'task_id', v_link.task_id,
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_link.metadata -> 'donation_id'
    );
  END IF;

  <<decide>>
  BEGIN
    SELECT d.id
      INTO v_candidate
      FROM public.donations AS d
     WHERE d.tenant_id = v_event.tenant_id
       AND d.provider_account_ref = v_event.provider_account_id
       AND d.livemode = v_event.livemode
       AND d.stripe_payment_intent_id = v_pi;
    v_found := FOUND;

    IF v_found THEN
      PERFORM 1
         FROM public.donation_saga_outbox AS o
        WHERE o.tenant_id = v_event.tenant_id
          AND o.donation_id = v_candidate
          AND o.kind = 'provider_request'
        ORDER BY o.id
          FOR NO KEY UPDATE;

      SELECT d.id, d.tenant_id, d.legal_entity_id, d.status, d.amount, d.currency,
             d.stripe_payment_intent_id, d.abandoned_by
        INTO v_intake
        FROM public.donations AS d
       WHERE d.id = v_candidate
         AND d.stripe_payment_intent_id = v_pi
         FOR NO KEY UPDATE;
      v_found := FOUND;
    END IF;

    IF v_found THEN
      SELECT l.task_id, l.metadata
        INTO v_link
        FROM public.mission_control_task_links AS l
       WHERE l.tenant_id = v_event.tenant_id
         AND l.record_type = 'stripe_connect_event'
         AND l.record_id = p_event_id::TEXT
         AND l.relationship = 'payment_contradiction';
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'contradiction',
          'reason', v_link.metadata ->> 'reason',
          'task_id', v_link.task_id,
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_link.metadata -> 'donation_id'
        );
      END IF;
    END IF;

    IF NOT v_found THEN
      IF (pg_catalog.jsonb_typeof(v_object -> 'metadata' -> 'asym_operation') = 'string'
          AND (v_object -> 'metadata' ->> 'asym_operation')
                ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$') IS NOT TRUE THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'unmatched',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'reason', 'no_operation'
        );
      END IF;
      v_operation := v_object -> 'metadata' ->> 'asym_operation';

      SELECT o.donation_id
        INTO v_candidate
        FROM public.donation_saga_outbox AS o
       WHERE o.id = v_operation::UUID
         AND o.kind = 'provider_request'
         AND o.tenant_id = v_event.tenant_id
         AND o.provider_account_ref = v_event.provider_account_id
         AND o.livemode = v_event.livemode;
      v_found := FOUND;

      IF NOT v_found THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'unmatched',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'reason', 'unknown_operation'
        );
      END IF;
      PERFORM 1
         FROM public.donation_saga_outbox AS o
        WHERE o.tenant_id = v_event.tenant_id
          AND o.donation_id = v_candidate
          AND o.kind = 'provider_request'
        ORDER BY o.id
          FOR NO KEY UPDATE;

      SELECT o.id, o.donation_id, o.status, o.first_sent_at, o.amount, o.currency
        INTO v_request
        FROM public.donation_saga_outbox AS o
       WHERE o.id = v_operation::UUID;
      v_operation_id := v_request.id;

      SELECT d.id, d.tenant_id, d.legal_entity_id, d.status, d.amount, d.currency,
             d.stripe_payment_intent_id, d.abandoned_by
        INTO v_intake
        FROM public.donations AS d
       WHERE d.id = v_request.donation_id
         FOR NO KEY UPDATE;

      SELECT l.task_id, l.metadata
        INTO v_link
        FROM public.mission_control_task_links AS l
       WHERE l.tenant_id = v_event.tenant_id
         AND l.record_type = 'stripe_connect_event'
         AND l.record_id = p_event_id::TEXT
         AND l.relationship = 'payment_contradiction';
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'contradiction',
          'reason', v_link.metadata ->> 'reason',
          'task_id', v_link.task_id,
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_link.metadata -> 'donation_id'
        );
      END IF;

      IF (v_intake.stripe_payment_intent_id = v_pi) IS TRUE THEN
        NULL;
      ELSIF ((v_object -> 'metadata' -> 'asym_intake') = pg_catalog.to_jsonb(v_request.donation_id::TEXT)) IS NOT TRUE THEN
        v_reason := 'operation_mismatch';
        EXIT decide;
      ELSIF v_intake.stripe_payment_intent_id IS NOT NULL THEN
        v_reason := 'intake_names_another_object';
        EXIT decide;
      ELSIF v_request.status = 'parked' THEN
        NULL;
      ELSIF v_request.status IN ('sending', 'retry_wait') AND v_request.first_sent_at IS NOT NULL THEN
        IF (v_amount = v_request.amount
            AND v_currency = v_request.currency
            AND (v_effect <> 'succeeded' OR v_received = v_request.amount)) IS NOT TRUE THEN
          v_reason := 'amount_mismatch';
          EXIT decide;
        END IF;
        UPDATE public.donations
           SET stripe_payment_intent_id = v_pi,
               updated_at = pg_catalog.clock_timestamp()
         WHERE id = v_intake.id;
        v_intake.stripe_payment_intent_id := v_pi;
      ELSE
        v_reason := 'request_' || v_request.status;
        EXIT decide;
      END IF;
    END IF;

    IF (v_amount = v_intake.amount
        AND v_currency = v_intake.currency
        AND (v_effect <> 'succeeded' OR v_received = v_intake.amount)) IS NOT TRUE THEN
      v_reason := 'amount_mismatch';
      EXIT decide;
    END IF;

    IF v_intake.status = 'abandoned' AND v_effect = 'succeeded' AND v_intake.abandoned_by = 'staff' THEN
      SELECT c.id
        INTO v_case_id
        FROM public.payment_event_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.event_id = p_event_id
         AND c.kind = 'paid_after_abandon';
      IF NOT FOUND THEN
        INSERT INTO public.payment_event_cases (
          tenant_id,
          kind,
          event_id,
          payment_object_id,
          donation_id,
          legal_entity_id
        )
        VALUES (
          v_event.tenant_id,
          'paid_after_abandon',
          p_event_id,
          v_pi,
          v_intake.id,
          v_intake.legal_entity_id
        )
        RETURNING id INTO v_case_id;

        INSERT INTO public.mission_control_tasks (
          tenant_id,
          title,
          description,
          status,
          urgency,
          source_module,
          issue_type,
          created_by_kind
        )
        VALUES (
          v_event.tenant_id,
          'Payment received for an abandoned gift',
          pg_catalog.format(
            'Payment event %s (Stripe event %s, account %s, livemode %s) reports PaymentIntent %s paid for intake %s, which staff abandoned. No gift was created; case %s needs a decision.',
            p_event_id, v_event.stripe_event_id, v_event.provider_account_id, v_event.livemode,
            v_pi, v_intake.id, v_case_id
          ),
          'open',
          'high',
          'payments',
          'payment_after_abandon',
          'system'
        )
        RETURNING id INTO v_task_id;

        INSERT INTO public.mission_control_task_links (
          tenant_id,
          task_id,
          record_type,
          record_id,
          relationship,
          metadata
        )
        VALUES (
          v_event.tenant_id,
          v_task_id,
          'payment_event_case',
          v_case_id::TEXT,
          'payment_event_case_opened',
          pg_catalog.jsonb_build_object(
            'kind', 'paid_after_abandon',
            'event_id', p_event_id,
            'donation_id', v_intake.id,
            'payment_object_id', v_pi
          )
        );
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'case_opened',
        'kind', 'paid_after_abandon',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'case_id', v_case_id
      );
    END IF;

    IF v_intake.status = 'abandoned' AND v_intake.abandoned_by = 'staff' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', CASE WHEN v_effect = 'canceled' THEN 'applied' ELSE 'stale' END,
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    SELECT o.id, o.status, o.amount, o.currency
      INTO v_create
      FROM public.donation_saga_outbox AS o
     WHERE o.tenant_id = v_intake.tenant_id
       AND o.donation_id = v_intake.id
       AND o.kind = 'provider_request'
       AND o.request_kind = 'create_payment';
    IF FOUND AND v_create.status = 'parked' THEN
      IF (v_amount = v_create.amount
          AND v_currency = v_create.currency
          AND (v_effect <> 'succeeded' OR v_received = v_create.amount)
          AND v_amount = v_intake.amount
          AND v_currency = v_intake.currency) IS NOT TRUE THEN
        v_reason := 'amount_mismatch';
        EXIT decide;
      END IF;
      SELECT c.id
        INTO v_case_id
        FROM public.payment_repair_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.operation_id = v_create.id
         AND c.resolved_at IS NULL;
      IF v_case_id IS NOT NULL OR v_effect <> 'succeeded' THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'case_evidence',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'case_id', v_case_id
        );
      END IF;

      SELECT c.id
        INTO v_case_id
        FROM public.payment_event_cases AS c
       WHERE c.tenant_id = v_event.tenant_id
         AND c.event_id = p_event_id
         AND c.kind = 'paid_while_parked';
      IF NOT FOUND THEN
        INSERT INTO public.payment_event_cases (
          tenant_id,
          kind,
          event_id,
          payment_object_id,
          donation_id,
          legal_entity_id
        )
        VALUES (
          v_event.tenant_id,
          'paid_while_parked',
          p_event_id,
          v_pi,
          v_intake.id,
          v_intake.legal_entity_id
        )
        RETURNING id INTO v_case_id;

        INSERT INTO public.mission_control_tasks (
          tenant_id,
          title,
          description,
          status,
          urgency,
          source_module,
          issue_type,
          created_by_kind
        )
        VALUES (
          v_event.tenant_id,
          'Payment received while its request was parked',
          pg_catalog.format(
            'Payment event %s (Stripe event %s, account %s, livemode %s) reports PaymentIntent %s paid for intake %s, whose payment request %s is parked with no open repair case. No gift was created; case %s needs a decision.',
            p_event_id, v_event.stripe_event_id, v_event.provider_account_id, v_event.livemode,
            v_pi, v_intake.id, v_create.id, v_case_id
          ),
          'open',
          'high',
          'payments',
          'payment_while_parked',
          'system'
        )
        RETURNING id INTO v_task_id;

        INSERT INTO public.mission_control_task_links (
          tenant_id,
          task_id,
          record_type,
          record_id,
          relationship,
          metadata
        )
        VALUES (
          v_event.tenant_id,
          v_task_id,
          'payment_event_case',
          v_case_id::TEXT,
          'payment_event_case_opened',
          pg_catalog.jsonb_build_object(
            'kind', 'paid_while_parked',
            'event_id', p_event_id,
            'donation_id', v_intake.id,
            'payment_object_id', v_pi,
            'operation_id', v_create.id
          )
        );
      END IF;

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'case_opened',
        'kind', 'paid_while_parked',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'case_id', v_case_id
      );
    END IF;

    SELECT p.effect_kind
      INTO v_earlier
      FROM public.payment_observations AS p
     WHERE p.event_id = p_event_id;
    IF FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'no_change',
        'effect', v_earlier,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    SELECT p.effect_kind
      INTO v_earlier
      FROM public.payment_observations AS p
     WHERE p.provider_account_ref = v_event.provider_account_id
       AND p.livemode = v_event.livemode
       AND p.payment_object_id = v_pi
       AND p.effect_kind IN ('succeeded', 'canceled');
    IF NOT FOUND THEN
      v_earlier := NULL;
    END IF;

    IF v_earlier IS NOT NULL AND v_effect = v_earlier THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'no_change',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    IF v_earlier = 'succeeded' AND v_effect = 'canceled' THEN
      v_reason := 'cancel_after_success';
      EXIT decide;
    END IF;

    IF v_earlier = 'canceled' AND v_effect = 'succeeded' THEN
      v_reason := 'success_after_cancel';
      EXIT decide;
    END IF;

    IF v_effect IN ('processing', 'payment_failed') THEN
      SELECT NOT EXISTS (
               SELECT 1
                 FROM public.payment_observations AS p
                WHERE p.tenant_id = v_intake.tenant_id
                  AND p.donation_id = v_intake.id
                  AND p.payment_object_id = v_pi
                  AND p.effect_kind IN ('processing', 'payment_failed')
                  AND p.provider_created_at >= v_event.event_created_at
             )
        INTO v_newer;
      IF v_earlier IS NOT NULL OR NOT v_newer OR v_intake.status = 'abandoned' THEN
        v_outcome := 'stale';
        v_status_after := v_intake.status;
      ELSE
        v_outcome := 'applied';
        v_status_after := CASE v_effect WHEN 'processing' THEN 'processing' ELSE 'failed' END;
      END IF;
    ELSE
      v_outcome := 'applied';
      v_status_after := CASE
        WHEN v_effect = 'succeeded' THEN 'completed'
        WHEN v_intake.status = 'abandoned' THEN 'abandoned'
        ELSE 'failed'
      END;
    END IF;

    INSERT INTO public.payment_observations (
      tenant_id,
      donation_id,
      event_id,
      provider_account_ref,
      livemode,
      payment_object_id,
      effect_kind,
      provider_created_at,
      amount,
      currency
    )
    VALUES (
      v_intake.tenant_id,
      v_intake.id,
      p_event_id,
      v_event.provider_account_id,
      v_event.livemode,
      v_pi,
      v_effect,
      v_event.event_created_at,
      v_amount,
      v_currency
    )
    ON CONFLICT DO NOTHING
    RETURNING id INTO v_observed;

    IF v_observed IS NULL THEN
      SELECT p.effect_kind
        INTO v_earlier
        FROM public.payment_observations AS p
       WHERE p.event_id = p_event_id;
      IF FOUND THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'no_change',
          'effect', v_earlier,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'status', v_intake.status
        );
      END IF;
      SELECT p.effect_kind
        INTO v_earlier
        FROM public.payment_observations AS p
       WHERE p.provider_account_ref = v_event.provider_account_id
         AND p.livemode = v_event.livemode
         AND p.payment_object_id = v_pi
         AND p.effect_kind IN ('succeeded', 'canceled');
      IF v_earlier = v_effect THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'no_change',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'status', v_intake.status
        );
      END IF;
      v_reason := CASE v_effect WHEN 'canceled' THEN 'cancel_after_success' ELSE 'success_after_cancel' END;
      EXIT decide;
    END IF;

    IF v_effect = 'payment_failed' AND v_intake.status IN ('pending', 'processing', 'failed') THEN
      SELECT pg_catalog.count(DISTINCT p.event_id)
        INTO v_declines
        FROM public.payment_observations AS p
       WHERE p.tenant_id = v_intake.tenant_id
         AND p.donation_id = v_intake.id
         AND p.provider_account_ref = v_event.provider_account_id
         AND p.livemode = v_event.livemode
         AND p.payment_object_id = v_pi
         AND p.effect_kind = 'payment_failed';

      IF v_declines >= 4 AND NOT EXISTS (
           SELECT 1
             FROM public.payment_observations AS p
            WHERE p.provider_account_ref = v_event.provider_account_id
              AND p.livemode = v_event.livemode
              AND p.payment_object_id = v_pi
              AND p.effect_kind IN ('succeeded', 'canceled')
         ) THEN
        v_abandon_at := pg_catalog.clock_timestamp();

        IF v_intake.status = 'processing' THEN
          UPDATE public.donations
             SET status = 'failed',
                 updated_at = v_abandon_at
           WHERE id = v_intake.id;
        END IF;

        UPDATE public.donations
           SET status = 'abandoned',
               abandoned_by = 'sweep',
               updated_at = v_abandon_at
         WHERE id = v_intake.id;

        v_abandoned := ARRAY(
          SELECT o.id
            FROM public.donation_saga_outbox AS o
           WHERE o.tenant_id = v_intake.tenant_id
             AND o.donation_id = v_intake.id
             AND o.kind = 'provider_request'
             AND o.request_kind = 'create_payment'
             AND o.status = 'queued'
           ORDER BY o.id
        );

        UPDATE public.donation_saga_outbox AS o
           SET status = 'abandoned',
               updated_at = v_abandon_at
         WHERE o.tenant_id = v_intake.tenant_id
           AND o.id = ANY (v_abandoned)
           AND o.status = 'queued';
        GET DIAGNOSTICS v_moved = ROW_COUNT;
        IF v_moved <> COALESCE(pg_catalog.cardinality(v_abandoned), 0) THEN
          RAISE EXCEPTION 'provider_request_abandon_lost'
            USING ERRCODE = '40001',
                  DETAIL = 'A request locked for abandoning was not abandoned.';
        END IF;

        v_cancel_params := pg_catalog.jsonb_build_object(
          'payment_intent', v_pi,
          'cancellation_reason', 'abandoned'
        );
        INSERT INTO public.donation_saga_outbox (
          id,
          tenant_id,
          donation_id,
          amount,
          currency,
          idempotency_key,
          status,
          next_attempt_at,
          request_kind,
          provider_account_ref,
          livemode,
          request_params,
          request_digest
        )
        VALUES (
          pg_catalog.gen_random_uuid(),
          v_intake.tenant_id,
          v_intake.id,
          v_intake.amount,
          v_intake.currency,
          'gift:' || v_intake.id::TEXT || ':cancel_payment',
          'queued',
          v_abandon_at,
          'cancel_payment',
          v_event.provider_account_id,
          v_event.livemode,
          v_cancel_params,
          pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_cancel_params::TEXT, 'UTF8')), 'hex')
        )
        ON CONFLICT DO NOTHING
        RETURNING id INTO v_cancel_op;

        SELECT b.id, b.status
          INTO v_binding_id, v_binding_status
          FROM public.donations AS d
          JOIN public.payment_account_bindings AS b
            ON b.tenant_id = d.tenant_id
           AND b.id = d.payment_account_binding_id
         WHERE d.id = v_intake.id;

        IF v_cancel_op IS NOT NULL AND v_binding_status = 'disconnected' THEN
          UPDATE public.donation_saga_outbox AS o
             SET status = 'parked',
                 last_error_code = 'binding_disconnected',
                 updated_at = v_abandon_at
           WHERE o.tenant_id = v_intake.tenant_id
             AND o.id = v_cancel_op
             AND o.status = 'queued';

          SELECT l.task_id
            INTO v_disconnect_task
            FROM public.mission_control_task_links AS l
           WHERE l.tenant_id = v_intake.tenant_id
             AND l.record_type = 'payment_account_binding'
             AND l.record_id = v_binding_id::TEXT
             AND l.relationship = 'disconnected_binding'
           ORDER BY l.created_at DESC, l.id DESC
           LIMIT 1;

          IF v_disconnect_task IS NOT NULL THEN
            INSERT INTO public.mission_control_task_links (
              tenant_id,
              task_id,
              record_type,
              record_id,
              relationship,
              metadata
            )
            VALUES (
              v_intake.tenant_id,
              v_disconnect_task,
              'donation_saga_outbox',
              v_cancel_op::TEXT,
              'provider_request_parked_disconnected',
              pg_catalog.jsonb_build_object('binding_id', v_binding_id, 'event_id', p_event_id)
            );
          END IF;

          v_parked_op := v_cancel_op;
          v_cancel_op := NULL;
        END IF;

        INSERT INTO public.audit_logs (
          tenant_id,
          user_id,
          action,
          resource_type,
          resource_id,
          details
        )
        VALUES (
          v_intake.tenant_id,
          NULL,
          'donation_abandoned',
          'donation',
          v_intake.id::TEXT,
          pg_catalog.jsonb_build_object(
            'abandoned_by', 'sweep',
            'reason', 'fourth_decline',
            'declines', v_declines,
            'event_id', p_event_id,
            'status_before', v_intake.status,
            'abandoned_requests', pg_catalog.to_jsonb(v_abandoned),
            'cancel_operation_id', COALESCE(v_cancel_op, v_parked_op),
            'cancel_parked', v_parked_op IS NOT NULL
          )
        );

        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'abandoned',
          'reason', 'fourth_decline',
          'effect', v_effect,
          'payment_object_id', v_pi,
          'donation_id', v_intake.id,
          'declines', v_declines,
          'cancel_operation_id', v_cancel_op,
          'cancel_parked_operation_id', v_parked_op
        );
      END IF;
    END IF;

    IF v_outcome = 'stale' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'stale',
        'effect', v_effect,
        'payment_object_id', v_pi,
        'donation_id', v_intake.id,
        'status', v_intake.status
      );
    END IF;

    IF v_status_after IS DISTINCT FROM v_intake.status THEN
      UPDATE public.donations
         SET status = v_status_after,
             updated_at = pg_catalog.clock_timestamp()
       WHERE id = v_intake.id;
    END IF;

    v_holds := '[]'::JSONB;
    v_cancels := ARRAY[]::UUID[];

    IF v_effect = 'succeeded' THEN
      SELECT g.id
        INTO v_gift_id
        FROM public.staged_gifts AS g
       WHERE g.tenant_id = v_intake.tenant_id
         AND g.donation_id = v_intake.id;
      IF FOUND THEN
        v_gift_id := NULL;
      ELSE
        SELECT c.email, c.first_name, c.last_name, c.address,
               c.actor_user_id, c.actor_email, c.actor_email_confirmed
          INTO v_contact
          FROM public.donation_intake_contacts AS c
         WHERE c.tenant_id = v_intake.tenant_id
           AND c.donation_id = v_intake.id;

        v_given_name := NULLIF(pg_catalog.btrim(
          pg_catalog.btrim(COALESCE(v_contact.first_name, ''),
            E' \t\n\r\u000B\f                 　﻿')
          || ' ' ||
          pg_catalog.btrim(COALESCE(v_contact.last_name, ''),
            E' \t\n\r\u000B\f                 　﻿'),
          ' '), '');

        v_party := NULL;
        v_via := NULL;
        v_membership := false;

        IF v_contact.actor_user_id IS NOT NULL THEN
          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtext('donor_party_writer'),
            pg_catalog.hashtext(v_intake.tenant_id::TEXT || ':' || v_contact.actor_user_id::TEXT)
          );

          SELECT al.party_id
            INTO v_party
            FROM public.account_links AS al
           WHERE al.tenant_id = v_intake.tenant_id
             AND al.user_id = v_contact.actor_user_id;
          IF v_party IS NOT NULL THEN
            v_via := 'account_link';
          ELSE
            SELECT CASE WHEN pg_catalog.count(*) = 1 THEN (pg_catalog.array_agg(m.party_id))[1] END
              INTO v_party
              FROM public.missionaries AS m
             WHERE m.tenant_id = v_intake.tenant_id
               AND m.profile_id = v_contact.actor_user_id;
            IF v_party IS NOT NULL THEN
              v_via := 'worker_row';
            ELSE
              SELECT d.party_id
                INTO v_party
                FROM public.donors AS d
               WHERE d.tenant_id = v_intake.tenant_id
                 AND d.profile_id = v_contact.actor_user_id
                 AND d.party_id IS NOT NULL;
              IF v_party IS NOT NULL THEN
                v_via := 'login_donor';
              END IF;
            END IF;
          END IF;

          IF v_party IS NOT NULL THEN
            SELECT p.display_name
              INTO v_donor_name
              FROM public.parties AS p
             WHERE p.tenant_id = v_intake.tenant_id
               AND p.id = v_party
               FOR UPDATE;

            SELECT pg_catalog.count(*), (pg_catalog.array_agg(d.id ORDER BY d.id))[1]
              INTO v_donor_count, v_donor_id
              FROM public.donors AS d
             WHERE d.tenant_id = v_intake.tenant_id
               AND d.party_id = v_party;

            IF v_donor_count > 1 THEN
              RAISE EXCEPTION 'more_than_one_donor'
                USING ERRCODE = '21000',
                      DETAIL = 'The giver''s Party has more than one donor in this organization.';
            END IF;

            IF v_donor_count = 0 THEN
              IF public.donor_party_for_insert(v_intake.tenant_id, v_contact.actor_user_id, NULL, NULL)
                   IS DISTINCT FROM v_party THEN
                RAISE EXCEPTION 'giver_party_moved'
                  USING ERRCODE = '40001',
                        DETAIL = 'The Party writer named another Party under the same lock.';
              END IF;
              INSERT INTO public.donors (tenant_id, party_id, name, giving_preferences, total_given)
              VALUES (v_intake.tenant_id, v_party, v_donor_name, '{}'::JSONB, 0)
              RETURNING id INTO v_donor_id;
              IF v_via = 'account_link' THEN
                v_membership := private.grant_linked_donor_membership(
                  v_intake.tenant_id, v_contact.actor_user_id, v_party);
              END IF;
              v_via := v_via || ':new_donor';
            END IF;
          END IF;
        END IF;

        IF v_party IS NULL THEN
          v_match_email := CASE
            WHEN v_contact.actor_user_id IS NOT NULL AND v_contact.actor_email_confirmed THEN v_contact.actor_email
            ELSE v_contact.email
          END;
          v_norm_email := NULLIF(public.normalize_email(v_match_email), '');

          IF v_norm_email IS NULL THEN
            RAISE EXCEPTION 'giver_email_missing'
              USING ERRCODE = '22023',
                    DETAIL = 'A paid intake with no account to resolve needs the giver''s email.';
          END IF;

          PERFORM pg_catalog.pg_advisory_xact_lock(
            pg_catalog.hashtext('donor_email_writer'),
            pg_catalog.hashtext(v_intake.tenant_id::TEXT || ':' || v_norm_email)
          );

          SELECT d.id, d.name
            INTO v_donor_id, v_donor_name
            FROM public.donors AS d
           WHERE d.tenant_id = v_intake.tenant_id
             AND d.email_normalized = v_norm_email;

          IF v_donor_id IS NOT NULL THEN
            v_via := 'email_match';
            IF private.money_entered_name(v_contact.first_name, v_contact.last_name)
                 IS DISTINCT FROM private.money_norm(v_donor_name) THEN
              v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'reason', 'name_mismatch',
                'details', pg_catalog.jsonb_build_object('donor_id', v_donor_id)));
            END IF;
          ELSE
            v_candidates := private.money_duplicate_donors(
              v_intake.tenant_id, v_contact.first_name, v_contact.last_name, v_contact.address, NULL);

            v_party := public.donor_party_for_insert(v_intake.tenant_id, NULL, v_given_name, v_match_email);
            v_donor_id := private.insert_giver_donor(
              v_intake.tenant_id, v_party, v_given_name, v_match_email, v_contact.address);
            v_via := 'new_party';

            IF pg_catalog.cardinality(v_candidates) > 0 THEN
              v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'reason', 'possible_duplicate',
                'details', pg_catalog.jsonb_build_object(
                  'donor_id', v_donor_id,
                  'candidates', pg_catalog.to_jsonb(v_candidates))));
            END IF;
          END IF;
        END IF;

        SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
          INTO v_restricted
          FROM (
            SELECT private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id) AS missionary_id
              FROM public.donation_intake_lines AS l
             WHERE l.tenant_id = v_intake.tenant_id
               AND l.donation_id = v_intake.id
          ) AS w
          LEFT JOIN public.missionaries AS m
            ON m.tenant_id = v_intake.tenant_id
           AND m.id = w.missionary_id
          LEFT JOIN public.parties AS p
            ON p.tenant_id = m.tenant_id
           AND p.id = m.party_id
         WHERE w.missionary_id IS NOT NULL
           AND (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;
        IF pg_catalog.cardinality(v_restricted) > 0 THEN
          v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'reason', 'restricted_worker',
            'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
        END IF;

        SELECT cp.large_gift_threshold_cents
          INTO v_threshold
          FROM public.contribution_approval_policies AS cp
         WHERE cp.tenant_id = v_intake.tenant_id;
        v_large := private.money_large_gift_hold(v_intake.amount, v_intake.currency, v_threshold);
        IF v_large IS NOT NULL THEN
          v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'reason', v_large,
            'details', pg_catalog.jsonb_build_object(
              'amount', v_intake.amount,
              'currency', v_intake.currency,
              'threshold_cents', v_threshold)));
        END IF;

        v_attribution_held := pg_catalog.jsonb_path_exists(
          v_holds, '$[*] ? (@.reason == "name_mismatch" || @.reason == "possible_duplicate")');

        SELECT pg_catalog.count(*)
          INTO v_line_count
          FROM public.donation_intake_lines AS l
         WHERE l.tenant_id = v_intake.tenant_id
           AND l.donation_id = v_intake.id;

        INSERT INTO public.staged_gifts (
          tenant_id,
          donation_id,
          legal_entity_id,
          donor_id,
          amount,
          currency,
          status,
          donor_match_status,
          allocation_status,
          review_reason,
          stripe_payment_intent_id,
          stripe_event_id
        )
        VALUES (
          v_intake.tenant_id,
          v_intake.id,
          v_intake.legal_entity_id,
          v_donor_id,
          v_intake.amount,
          v_intake.currency,
          'needs_review',
          CASE WHEN v_attribution_held THEN 'needs_review' ELSE 'matched' END,
          CASE WHEN v_line_count > 1 THEN 'split' ELSE 'single_allocation' END,
          CASE WHEN pg_catalog.jsonb_array_length(v_holds) > 0 THEN 'held' ELSE 'awaiting_review' END,
          v_pi,
          v_event.stripe_event_id
        )
        RETURNING id INTO v_gift_id;

        INSERT INTO public.staged_gift_allocations (
          tenant_id,
          staged_gift_id,
          legal_entity_id,
          line_number,
          fund_id,
          missionary_id,
          is_fee_cover,
          amount
        )
        SELECT l.tenant_id,
               v_gift_id,
               l.legal_entity_id,
               l.line_number,
               l.fund_id,
               l.missionary_id,
               l.is_fee_cover,
               l.amount
          FROM public.donation_intake_lines AS l
         WHERE l.tenant_id = v_intake.tenant_id
           AND l.donation_id = v_intake.id
         ORDER BY l.line_number;

        INSERT INTO public.staged_gift_holds (
          tenant_id,
          staged_gift_id,
          donation_id,
          legal_entity_id,
          reason,
          details
        )
        SELECT v_intake.tenant_id,
               v_gift_id,
               v_intake.id,
               v_intake.legal_entity_id,
               h.value ->> 'reason',
               h.value -> 'details'
          FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

        UPDATE public.donations
           SET donor_id = v_donor_id,
               updated_at = pg_catalog.clock_timestamp()
         WHERE id = v_intake.id;

        IF v_intake.status = 'abandoned' THEN
          FOR v_cancel_id IN
            UPDATE public.donation_saga_outbox AS o
               SET status = 'abandoned',
                   updated_at = pg_catalog.clock_timestamp()
             WHERE o.tenant_id = v_intake.tenant_id
               AND o.donation_id = v_intake.id
               AND o.kind = 'provider_request'
               AND o.request_kind = 'cancel_payment'
               AND o.status = 'queued'
            RETURNING o.id
          LOOP
            v_cancels := v_cancels || v_cancel_id;
          END LOOP;
        END IF;
      END IF;
    END IF;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      v_intake.tenant_id,
      NULL,
      'payment_applied',
      'donation',
      v_intake.id::TEXT,
      pg_catalog.jsonb_build_object(
        'event_id', p_event_id,
        'stripe_event_id', v_event.stripe_event_id,
        'effect', v_effect,
        'status_before', v_intake.status,
        'status_after', v_status_after,
        'staged_gift_id', v_gift_id,
        'donor_id', CASE WHEN v_gift_id IS NOT NULL THEN v_donor_id END,
        'giver_resolved_by', CASE WHEN v_gift_id IS NOT NULL THEN v_via END,
        'donor_membership_granted', CASE WHEN v_gift_id IS NOT NULL THEN v_membership END,
        'holds', CASE WHEN v_gift_id IS NOT NULL THEN v_holds END,
        'cancel_requests_abandoned', pg_catalog.to_jsonb(v_cancels)
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'applied',
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_intake.id,
      'status', v_status_after,
      'staged_gift_id', v_gift_id,
      'donor_id', CASE WHEN v_gift_id IS NOT NULL THEN v_donor_id END,
      'holds', CASE WHEN v_gift_id IS NOT NULL
                    THEN (SELECT COALESCE(pg_catalog.jsonb_agg(h.value ->> 'reason' ORDER BY h.value ->> 'reason'), '[]'::JSONB)
                            FROM pg_catalog.jsonb_array_elements(v_holds) AS h)
                    END
    );
  END decide;

  SELECT l.task_id, l.metadata
    INTO v_link
    FROM public.mission_control_task_links AS l
   WHERE l.tenant_id = v_event.tenant_id
     AND l.record_type = 'stripe_connect_event'
     AND l.record_id = p_event_id::TEXT
     AND l.relationship = 'payment_contradiction';
  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'contradiction',
      'reason', v_link.metadata ->> 'reason',
      'task_id', v_link.task_id,
      'effect', v_effect,
      'payment_object_id', v_pi,
      'donation_id', v_link.metadata -> 'donation_id'
    );
  END IF;

  INSERT INTO public.mission_control_tasks (
    tenant_id,
    title,
    description,
    status,
    urgency,
    source_module,
    issue_type,
    created_by_kind
  )
  VALUES (
    v_event.tenant_id,
    'Payment event contradicts its intake',
    pg_catalog.format(
      'Payment event %s (Stripe event %s, %s, account %s, livemode %s) on PaymentIntent %s contradicts intake %s (request %s): %s. No money row was changed.',
      p_event_id, v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id,
      v_event.livemode, v_pi, COALESCE(v_intake.id::TEXT, 'none'),
      COALESCE(v_operation_id::TEXT, 'none'), v_reason
    ),
    'open',
    'high',
    'payments',
    'payment_contradiction',
    'system'
  )
  RETURNING id INTO v_task_id;

  INSERT INTO public.mission_control_task_links (
    tenant_id,
    task_id,
    record_type,
    record_id,
    relationship,
    metadata
  )
  VALUES (
    v_event.tenant_id,
    v_task_id,
    'stripe_connect_event',
    p_event_id::TEXT,
    'payment_contradiction',
    pg_catalog.jsonb_build_object(
      'reason', v_reason,
      'donation_id', v_intake.id,
      'operation_id', v_operation_id,
      'payment_object_id', v_pi
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'contradiction',
    'reason', v_reason,
    'task_id', v_task_id,
    'effect', v_effect,
    'payment_object_id', v_pi,
    'donation_id', pg_catalog.to_jsonb(v_intake.id)
  );
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.auto_post_staged_gift(
  p_tenant_id UUID,
  p_staged_gift_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_tenant_status TEXT;
  v_policy RECORD;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_workers UUID[];
  v_restricted UUID[];
  v_large TEXT;
  v_holds JSONB;
  v_recorded JSONB;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_seen INTEGER;
  v_failed_sqlstate TEXT;
  v_failed_runs INTEGER;
  v_lock_timeout TEXT;
  v_answer JSONB;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Automatic posting runs only at READ COMMITTED.';
  END IF;

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501';
  END IF;

  v_seen := private.auto_post_failed_runs(p_tenant_id, p_staged_gift_id);

  BEGIN
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT cp.auto_posting_enabled,
           cp.auto_posting_version,
           cp.large_gift_threshold_cents
      INTO v_policy
      FROM public.contribution_approval_policies AS cp
     WHERE cp.tenant_id = p_tenant_id
       FOR SHARE;

    IF NOT FOUND OR v_policy.auto_posting_enabled IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'auto_posting_off',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT d.id,
           d.status,
           d.legal_entity_id,
           d.payment_account_binding_id,
           d.provider_account_ref,
           d.livemode,
           d.stripe_payment_intent_id,
           d.is_anonymous,
           d.gift_date,
           d.created_at,
           d.refund_amount,
           d.site_id,
           d.entry_surface,
           d.source_code_id
      INTO v_donation
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.id = v_donation_id
       FOR NO KEY UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found'
        USING ERRCODE = '42501';
    END IF;

    SELECT g.id,
           g.donor_id,
           g.legal_entity_id,
           g.amount,
           g.currency,
           g.status
      INTO v_gift
      FROM public.staged_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id
       FOR UPDATE;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'not_found'
        USING ERRCODE = '42501';
    END IF;

    IF v_gift.status = 'posted'
       OR EXISTS (
         SELECT 1
           FROM public.posted_gifts AS pg
          WHERE pg.tenant_id = p_tenant_id
            AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
       ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'already_posted',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_gift.status IN ('refunded', 'voided', 'failed')
       OR v_donation.status = 'refunded'
       OR COALESCE(v_donation.refund_amount, 0) > 0 THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_donation.status IS DISTINCT FROM 'completed' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'payment_not_final',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_gift.donor_id IS NULL THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_donor_required',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.staged_gift_holds AS h
       WHERE h.tenant_id = p_tenant_id
         AND h.staged_gift_id = p_staged_gift_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', '[]'::JSONB,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.contribution_refund_attempts AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.donation_id = v_donation.id
         AND (
           r.state = 'claimed'
           OR (
             r.state = 'finalized'
             AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
           )
         )
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'refund_reserved',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF EXISTS (
      SELECT 1
        FROM public.contribution_refund_attempts AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.donation_id = v_donation.id
         AND r.state = 'finalized'
         AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_refunded_or_closed',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF (
      v_donation.stripe_payment_intent_id IS NOT NULL
      AND EXISTS (
        SELECT 1
          FROM public.stripe_connect_events AS e
         WHERE e.tenant_id = p_tenant_id
           AND e.processing_status NOT IN ('processed', 'ignored')
           AND e.provider_account_id = v_donation.provider_account_ref
           AND e.livemode = v_donation.livemode
           AND (
             e.event_type LIKE 'charge.refund%'
             OR e.event_type LIKE 'refund.%'
             OR e.event_type LIKE 'charge.dispute.%'
           )
           AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
      )
    ) OR EXISTS (
      SELECT 1
        FROM public.mission_control_task_links AS l
        JOIN public.mission_control_tasks AS t
          ON t.id = l.task_id
         AND t.tenant_id = p_tenant_id
       WHERE l.tenant_id = p_tenant_id
         AND l.record_type = 'donation'
         AND l.record_id = v_donation.id::TEXT
         AND t.issue_type = 'payment_event_deferred'
         AND t.status NOT IN ('resolved', 'closed', 'completed')
    ) THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'waiting',
        'waiting_on', 'deferred_event',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT pg_catalog.sum(a.amount),
           COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
      INTO v_line_total, v_fee_total
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id;

    IF v_line_total IS NULL OR v_line_total <> v_gift.amount THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'staged_gift_allocations_unbalanced',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
      INTO v_workers
      FROM (
        SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
          FROM public.staged_gift_allocations AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.staged_gift_id = p_staged_gift_id
      ) AS w
     WHERE w.missionary_id IS NOT NULL;

    PERFORM 1
       FROM public.parties AS p
      WHERE p.tenant_id = p_tenant_id
        AND p.id IN (
          SELECT m.party_id
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant_id
             AND m.id = ANY (v_workers)
        )
      ORDER BY p.id
        FOR SHARE OF p;

    SELECT COALESCE(pg_catalog.array_agg(w.missionary_id ORDER BY w.missionary_id), ARRAY[]::UUID[])
      INTO v_restricted
      FROM pg_catalog.unnest(v_workers) AS w(missionary_id)
      LEFT JOIN public.missionaries AS m
        ON m.tenant_id = p_tenant_id
       AND m.id = w.missionary_id
      LEFT JOIN public.parties AS p
        ON p.tenant_id = m.tenant_id
       AND p.id = m.party_id
     WHERE (p.security_level IN ('standard', 'sensitive')) IS NOT TRUE;

    v_holds := '[]'::JSONB;
    IF pg_catalog.cardinality(v_restricted) > 0 THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', 'restricted_worker',
        'details', pg_catalog.jsonb_build_object('missionary_ids', pg_catalog.to_jsonb(v_restricted))));
    END IF;

    v_large := private.money_large_gift_hold(v_gift.amount, v_gift.currency, v_policy.large_gift_threshold_cents);
    IF v_large IS NOT NULL THEN
      v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', v_large,
        'details', pg_catalog.jsonb_build_object(
          'amount', v_gift.amount,
          'currency', v_gift.currency,
          'threshold_cents', v_policy.large_gift_threshold_cents)));
    END IF;

    v_now := pg_catalog.clock_timestamp();

    IF pg_catalog.jsonb_array_length(v_holds) > 0 THEN
      INSERT INTO public.staged_gift_holds (
        tenant_id,
        staged_gift_id,
        donation_id,
        legal_entity_id,
        reason,
        details
      )
      SELECT p_tenant_id,
             p_staged_gift_id,
             v_donation.id,
             v_gift.legal_entity_id,
             h.value ->> 'reason',
             h.value -> 'details'
        FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

      UPDATE public.staged_gifts AS g
         SET review_reason = 'held',
             updated_at = v_now
       WHERE g.tenant_id = p_tenant_id
         AND g.id = p_staged_gift_id;

      SELECT pg_catalog.jsonb_agg(h.value -> 'reason')
        INTO v_recorded
        FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

      INSERT INTO public.audit_logs (
        tenant_id,
        user_id,
        action,
        resource_type,
        resource_id,
        details
      )
      VALUES (
        p_tenant_id,
        NULL,
        'staged_gift_held',
        'staged_gift',
        p_staged_gift_id::TEXT,
        pg_catalog.jsonb_build_object(
          'held_by_mode', 'auto',
          'auto_posting_policy_version', v_policy.auto_posting_version,
          'reasons', v_recorded
        )
      );

      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'held',
        'recorded', v_recorded,
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT le.legal_name, le.country_code, le.tax_id
      INTO v_entity
      FROM public.legal_entities AS le
     WHERE le.tenant_id = p_tenant_id
       AND le.id = v_gift.legal_entity_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'legal_entity_not_found',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    SELECT dn.name, dn.address
      INTO v_donor
      FROM public.donors AS dn
     WHERE dn.tenant_id = p_tenant_id
       AND dn.id = v_gift.donor_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'donor_not_found',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    END IF;

    IF v_entity.country_code IS DISTINCT FROM 'US' THEN
      v_eligibility := 'issuer_not_supported';
      v_ineligibility := 'issuer_not_supported';
    ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
      v_eligibility := 'issuer_tax_id_missing';
      v_ineligibility := 'issuer_tax_id_missing';
    ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
      v_eligibility := 'donor_legal_name_missing';
      v_ineligibility := 'donor_legal_name_missing';
    ELSE
      v_eligibility := 'eligible';
      v_ineligibility := NULL;
    END IF;

    v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);

    INSERT INTO public.posted_gifts (
      tenant_id,
      donation_id,
      staged_gift_id,
      source_occurrence_key,
      posting_kind,
      donor_id,
      legal_entity_id,
      payment_account_binding_id,
      is_anonymous,
      amount,
      fee_cover_amount_cents,
      currency,
      gift_date,
      site_id,
      entry_surface,
      source_code_id,
      recorded_outside_asym,
      import_batch_id,
      receipt_eligibility,
      receipt_ineligibility_reason,
      posted_by_mode,
      posted_by_user_id,
      posted_by_assignment_id,
      auto_posting_policy_version,
      posted_at
    )
    VALUES (
      p_tenant_id,
      v_donation.id,
      p_staged_gift_id,
      'donation:' || v_donation.id::TEXT,
      'online_intake',
      v_gift.donor_id,
      v_gift.legal_entity_id,
      v_donation.payment_account_binding_id,
      COALESCE(v_donation.is_anonymous, false),
      v_gift.amount,
      v_fee_total,
      v_gift.currency,
      v_gift_date,
      v_donation.site_id,
      v_donation.entry_surface,
      v_donation.source_code_id,
      false,
      NULL,
      v_eligibility,
      v_ineligibility,
      'auto',
      NULL,
      NULL,
      v_policy.auto_posting_version,
      v_now
    )
    RETURNING id INTO v_posted_gift_id;

    INSERT INTO public.posted_gift_lines (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      currency,
      line_number,
      fund_id,
      missionary_id,
      is_fee_cover,
      amount
    )
    SELECT p_tenant_id,
           v_posted_gift_id,
           v_gift.legal_entity_id,
           v_gift.currency,
           a.line_number,
           a.fund_id,
           a.missionary_id,
           a.is_fee_cover,
           a.amount
      FROM public.staged_gift_allocations AS a
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
     ORDER BY a.line_number;

    v_receipt_fact_id := NULL;
    v_receipt_number := NULL;

    IF v_eligibility = 'eligible' THEN
      v_lines_snapshot := private.receipt_fact_lines(p_tenant_id, p_staged_gift_id);

      INSERT INTO public.legal_entity_receipt_sequences (
        tenant_id,
        legal_entity_id,
        next_number,
        updated_at
      )
      VALUES (
        p_tenant_id,
        v_gift.legal_entity_id,
        2,
        v_now
      )
      ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
        SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
            updated_at = v_now
      RETURNING next_number - 1 INTO v_receipt_number;

      INSERT INTO public.gift_receipt_facts (
        tenant_id,
        posted_gift_id,
        legal_entity_id,
        donor_id,
        receipt_number,
        facts_version,
        fact_reason,
        donor_legal_name,
        donor_address,
        issuer_legal_name,
        issuer_country_code,
        issuer_tax_id,
        currency,
        gift_date,
        total_amount_cents,
        tax_deductible_amount_cents,
        lines_snapshot,
        issued_at
      )
      VALUES (
        p_tenant_id,
        v_posted_gift_id,
        v_gift.legal_entity_id,
        v_gift.donor_id,
        v_receipt_number,
        1,
        'initial',
        pg_catalog.btrim(v_donor.name),
        v_donor.address,
        v_entity.legal_name,
        v_entity.country_code,
        v_entity.tax_id,
        v_gift.currency,
        v_gift_date,
        v_gift.amount,
        v_gift.amount,
        v_lines_snapshot,
        v_now
      )
      RETURNING id INTO v_receipt_fact_id;
    END IF;

    UPDATE public.staged_gifts AS g
       SET status = 'posted',
           posted_at = v_now,
           updated_at = v_now
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_staged_gift_id;

    INSERT INTO public.audit_logs (
      tenant_id,
      user_id,
      action,
      resource_type,
      resource_id,
      details
    )
    VALUES (
      p_tenant_id,
      NULL,
      'staged_gift_posted',
      'posted_gift',
      v_posted_gift_id::TEXT,
      pg_catalog.jsonb_build_object(
        'posted_by_mode', 'auto',
        'auto_posting_policy_version', v_policy.auto_posting_version,
        'staged_gift_id', p_staged_gift_id,
        'receipt_eligibility', v_eligibility,
        'receipt_fact_id', v_receipt_fact_id,
        'receipt_number', v_receipt_number
      )
    );

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'posted',
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', v_posted_gift_id,
      'auto_posting_policy_version', v_policy.auto_posting_version,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    );
  EXCEPTION
    WHEN query_canceled OR OTHERS THEN
      GET STACKED DIAGNOSTICS v_failed_sqlstate = RETURNED_SQLSTATE;
  END;

  v_lock_timeout := pg_catalog.current_setting('lock_timeout');
  PERFORM pg_catalog.set_config('lock_timeout', '3s', true);

  IF v_failed_sqlstate IN ('40001', '40P01', '55P03', '57014') AND v_seen < 2 THEN
    v_failed_runs := private.count_auto_post_failure(
      p_tenant_id, p_staged_gift_id, v_seen, v_failed_sqlstate);

    v_answer := pg_catalog.jsonb_build_object(
      'outcome', 'failed',
      'failed_sqlstate', v_failed_sqlstate,
      'failed_runs', v_failed_runs,
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id
    );
  ELSE
    v_tenant_status := private.share_lock_tenant(p_tenant_id);

    IF (v_tenant_status = 'active') IS NOT TRUE THEN
      v_answer := pg_catalog.jsonb_build_object(
        'outcome', 'refused',
        'refusal', 'organization_inactive',
        'tenant_id', tenant_guard.current_tenant_id(),
        'staged_gift_id', p_staged_gift_id
      );
    ELSE
      SELECT cp.auto_posting_enabled,
             cp.auto_posting_version,
             cp.large_gift_threshold_cents
        INTO v_policy
        FROM public.contribution_approval_policies AS cp
       WHERE cp.tenant_id = p_tenant_id
         FOR SHARE;

      PERFORM 1
         FROM public.donations AS d
        WHERE d.tenant_id = p_tenant_id
          AND d.id = v_donation_id
          FOR NO KEY UPDATE;

      SELECT g.id,
             g.legal_entity_id,
             g.status
        INTO v_gift
        FROM public.staged_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.id = p_staged_gift_id
         FOR UPDATE;

      v_failed_runs := private.count_auto_post_failure(
        p_tenant_id, p_staged_gift_id, v_seen, v_failed_sqlstate);

      IF v_gift.status = 'posted'
         OR EXISTS (
           SELECT 1
             FROM public.posted_gifts AS pg
            WHERE pg.tenant_id = p_tenant_id
              AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation_id)
         ) THEN
        v_answer := pg_catalog.jsonb_build_object(
          'outcome', 'already_posted',
          'tenant_id', tenant_guard.current_tenant_id(),
          'staged_gift_id', p_staged_gift_id
        );
      ELSIF EXISTS (
        SELECT 1
          FROM public.staged_gift_holds AS h
         WHERE h.tenant_id = p_tenant_id
           AND h.staged_gift_id = p_staged_gift_id
           AND h.reason = 'auto_post_failed'
      ) THEN
        v_answer := pg_catalog.jsonb_build_object(
          'outcome', 'held',
          'recorded', '[]'::JSONB,
          'failed_sqlstate', v_failed_sqlstate,
          'failed_runs', v_failed_runs,
          'tenant_id', tenant_guard.current_tenant_id(),
          'staged_gift_id', p_staged_gift_id
        );
      ELSE
        INSERT INTO public.staged_gift_holds (
          tenant_id,
          staged_gift_id,
          donation_id,
          legal_entity_id,
          reason,
          details
        )
        VALUES (
          p_tenant_id,
          p_staged_gift_id,
          v_donation_id,
          v_gift.legal_entity_id,
          'auto_post_failed',
          pg_catalog.jsonb_build_object(
            'sqlstate', v_failed_sqlstate,
            'failed_runs', v_failed_runs
          )
        );

        v_now := pg_catalog.clock_timestamp();

        UPDATE public.staged_gifts AS g
           SET review_reason = 'held',
               updated_at = v_now
         WHERE g.tenant_id = p_tenant_id
           AND g.id = p_staged_gift_id;

        INSERT INTO public.audit_logs (
          tenant_id,
          user_id,
          action,
          resource_type,
          resource_id,
          details
        )
        VALUES (
          p_tenant_id,
          NULL,
          'staged_gift_held',
          'staged_gift',
          p_staged_gift_id::TEXT,
          pg_catalog.jsonb_build_object(
            'held_by_mode', 'auto',
            'auto_posting_policy_version', v_policy.auto_posting_version,
            'reasons', pg_catalog.jsonb_build_array('auto_post_failed'),
            'failed_sqlstate', v_failed_sqlstate,
            'failed_runs', v_failed_runs
          )
        );

        v_answer := pg_catalog.jsonb_build_object(
          'outcome', 'held',
          'recorded', pg_catalog.jsonb_build_array('auto_post_failed'),
          'failed_sqlstate', v_failed_sqlstate,
          'failed_runs', v_failed_runs,
          'tenant_id', tenant_guard.current_tenant_id(),
          'staged_gift_id', p_staged_gift_id
        );
      END IF;
    END IF;
  END IF;

  PERFORM pg_catalog.set_config('lock_timeout', v_lock_timeout, true);
  RETURN v_answer;
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.approve_and_post_staged_gift(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_expected_updated_at TIMESTAMPTZ,
  p_idempotency_key UUID,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_tenant_status TEXT;
  v_assignment RECORD;
  v_assignment_found BOOLEAN;
  v_capability_held BOOLEAN;
  v_reason TEXT;
  v_key TEXT;
  v_payload JSONB;
  v_digest TEXT;
  v_reason_digest TEXT;
  v_donation_id UUID;
  v_donation RECORD;
  v_gift RECORD;
  v_gift_found BOOLEAN;
  v_log RECORD;
  v_entity RECORD;
  v_donor RECORD;
  v_line_count BIGINT;
  v_line_total BIGINT;
  v_fee_total BIGINT;
  v_lines_snapshot JSONB;
  v_eligibility TEXT;
  v_ineligibility TEXT;
  v_gift_date DATE;
  v_now TIMESTAMPTZ;
  v_profile_id UUID;
  v_posted_gift_id UUID;
  v_receipt_fact_id UUID;
  v_receipt_number BIGINT;
  v_workers UUID[];
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  v_tenant_status := private.share_lock_tenant(v_ctx.tenant_id);

  SELECT m.user_id, m.tenant_id, m.is_active, m.revoked_at
    INTO v_assignment
    FROM authz.memberships AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = v_ctx.assignment_id
     FOR SHARE;
  v_assignment_found := FOUND;

  v_capability_held := 'contributions.apply_corrections' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF (v_tenant_status = 'active') IS NOT TRUE
     OR (
       v_assignment_found
       AND v_assignment.user_id = v_ctx.actor_id
       AND v_assignment.tenant_id = v_ctx.tenant_id
       AND v_assignment.is_active
       AND v_assignment.revoked_at IS NULL
     ) IS NOT TRUE
     OR v_capability_held IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller no longer holds the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  v_reason := pg_catalog.btrim(
    COALESCE(p_reason, ''),
    E' \t\n\r\u000B\f\u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A\u2028\u2029\u202F\u205F\u3000\uFEFF'
  );
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'staged_gift_approve_reason_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF p_staged_gift_id IS NULL
     OR p_expected_updated_at IS NULL
     OR p_idempotency_key IS NULL THEN
    RAISE EXCEPTION 'staged_gift_approve_input_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_key := p_idempotency_key::TEXT;
  v_payload := pg_catalog.jsonb_build_object(
    'staged_gift_id', p_staged_gift_id,
    'expected_updated_at', p_expected_updated_at AT TIME ZONE 'UTC',
    'reason', v_reason
  );
  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_payload::TEXT, 'UTF8')),
    'hex'
  );
  v_reason_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_reason, 'UTF8')),
    'hex'
  );

  SELECT g.donation_id
    INTO v_donation_id
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  IF NOT FOUND THEN
    IF private.staged_gift_is_legacy(v_ctx.tenant_id, p_staged_gift_id) THEN
      RAISE EXCEPTION 'legacy_staged_gift_refused'
        USING ERRCODE = '23514';
    END IF;
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT d.id,
         d.status,
         d.amount,
         d.currency,
         d.legal_entity_id,
         d.payment_account_binding_id,
         d.provider_account_ref,
         d.livemode,
         d.stripe_payment_intent_id,
         d.is_anonymous,
         d.gift_date,
         d.created_at,
         d.refund_amount,
         d.site_id,
         d.entry_surface,
         d.source_code_id
    INTO v_donation
    FROM public.donations AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.id = v_donation_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT g.id,
         g.donation_id,
         g.donor_id,
         g.legal_entity_id,
         g.amount,
         g.currency,
         g.status,
         g.updated_at
    INTO v_gift
    FROM public.staged_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id
     FOR UPDATE;
  v_gift_found := FOUND;

  IF NOT v_gift_found THEN
    RAISE EXCEPTION 'staged_gift_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT l.id, l.action, l.actor_user_id, l.resource_id, l.command_payload, l.result_summary
    INTO v_log
    FROM public.crm_command_logs AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.idempotency_key = v_key;

  IF FOUND THEN
    IF v_log.action IS DISTINCT FROM 'contributions.staged_gift.approve_and_post'
       OR v_log.actor_user_id IS DISTINCT FROM v_ctx.actor_id
       OR v_log.resource_id IS DISTINCT FROM p_staged_gift_id::TEXT
       OR v_log.command_payload IS DISTINCT FROM pg_catalog.jsonb_build_object('sha256', v_digest) THEN
      RAISE EXCEPTION 'approve_idempotency_key_conflict'
        USING ERRCODE = '23505';
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'tenant_id', tenant_guard.current_tenant_id(),
      'staged_gift_id', p_staged_gift_id,
      'posted_gift_id', (v_log.result_summary ->> 'posted_gift_id')::UUID,
      'receipt_eligibility', v_log.result_summary ->> 'receipt_eligibility',
      'receipt_fact_id', NULLIF(v_log.result_summary ->> 'receipt_fact_id', '')::UUID,
      'receipt_number', NULLIF(v_log.result_summary ->> 'receipt_number', '')::BIGINT,
      'duplicate', true
    );
  END IF;

  IF v_gift.status = 'posted'
     OR EXISTS (
       SELECT 1
         FROM public.posted_gifts AS pg
        WHERE pg.tenant_id = v_ctx.tenant_id
          AND (pg.staged_gift_id = p_staged_gift_id OR pg.donation_id = v_donation.id)
     ) THEN
    RAISE EXCEPTION 'staged_gift_already_posted'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.status IN ('refunded', 'voided', 'failed')
     OR v_donation.status = 'refunded'
     OR COALESCE(v_donation.refund_amount, 0) > 0 THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF v_donation.status IS DISTINCT FROM 'completed' THEN
    RAISE EXCEPTION 'staged_gift_unpaid'
      USING ERRCODE = '23514';
  END IF;

  IF v_gift.updated_at IS DISTINCT FROM p_expected_updated_at THEN
    RAISE EXCEPTION 'staged_gift_stale_revision'
      USING ERRCODE = '40001';
  END IF;

  IF v_gift.donor_id IS NULL THEN
    RAISE EXCEPTION 'staged_gift_donor_required'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.staged_gift_holds AS h
     WHERE h.tenant_id = v_ctx.tenant_id
       AND h.staged_gift_id = p_staged_gift_id
       AND h.resolved_at IS NULL
  ) THEN
    RAISE EXCEPTION 'staged_gift_held'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND (
         r.state = 'claimed'
         OR (
           r.state = 'finalized'
           AND COALESCE(r.provider_outcome ->> 'status', '') IN ('pending', 'requires_action')
         )
       )
  ) THEN
    RAISE EXCEPTION 'staged_gift_refund_reserved'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM public.contribution_refund_attempts AS r
     WHERE r.tenant_id = v_ctx.tenant_id
       AND r.donation_id = v_donation.id
       AND r.state = 'finalized'
       AND COALESCE(r.provider_outcome ->> 'status', '') NOT IN ('failed', 'canceled', 'pending', 'requires_action')
  ) THEN
    RAISE EXCEPTION 'staged_gift_refunded_or_closed'
      USING ERRCODE = '23514';
  END IF;

  IF (
    v_donation.stripe_payment_intent_id IS NOT NULL
    AND EXISTS (
      SELECT 1
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND e.provider_account_id = v_donation.provider_account_ref
         AND e.livemode = v_donation.livemode
         AND (
           e.event_type LIKE 'charge.refund%'
           OR e.event_type LIKE 'refund.%'
           OR e.event_type LIKE 'charge.dispute.%'
         )
         AND e.raw_payload -> 'data' -> 'object' ->> 'payment_intent' = v_donation.stripe_payment_intent_id
    )
  ) OR EXISTS (
    SELECT 1
      FROM public.mission_control_task_links AS l
      JOIN public.mission_control_tasks AS t
        ON t.id = l.task_id
       AND t.tenant_id = v_ctx.tenant_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.record_type = 'donation'
       AND l.record_id = v_donation.id::TEXT
       AND t.issue_type = 'payment_event_deferred'
       AND t.status NOT IN ('resolved', 'closed', 'completed')
  ) THEN
    RAISE EXCEPTION 'staged_gift_deferred_event'
      USING ERRCODE = '23514';
  END IF;

  SELECT pg_catalog.count(*),
         COALESCE(pg_catalog.sum(a.amount), 0),
         COALESCE(pg_catalog.sum(a.amount) FILTER (WHERE a.is_fee_cover), 0)
    INTO v_line_count, v_line_total, v_fee_total
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id;

  IF v_line_count < 1 OR v_line_total <> v_gift.amount THEN
    RAISE EXCEPTION 'staged_gift_allocations_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::UUID[])
    INTO v_workers
    FROM (
      SELECT private.line_worker_id(a.tenant_id, a.missionary_id, a.fund_id) AS missionary_id
        FROM public.staged_gift_allocations AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.staged_gift_id = p_staged_gift_id
    ) AS w
   WHERE w.missionary_id IS NOT NULL;

  PERFORM 1
     FROM public.parties AS p
    WHERE p.tenant_id = v_ctx.tenant_id
      AND p.id IN (
        SELECT m.party_id
          FROM public.missionaries AS m
         WHERE m.tenant_id = v_ctx.tenant_id
           AND m.id = ANY (v_workers)
      )
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT le.legal_name, le.country_code, le.tax_id
    INTO v_entity
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id
     AND le.id = v_gift.legal_entity_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'legal_entity_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  SELECT dn.name, dn.address
    INTO v_donor
    FROM public.donors AS dn
   WHERE dn.tenant_id = v_ctx.tenant_id
     AND dn.id = v_gift.donor_id;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'donor_not_found'
      USING ERRCODE = 'P0002';
  END IF;

  IF v_entity.country_code IS DISTINCT FROM 'US' THEN
    v_eligibility := 'issuer_not_supported';
    v_ineligibility := 'issuer_not_supported';
  ELSIF v_entity.tax_id IS NULL OR pg_catalog.btrim(v_entity.tax_id) = '' THEN
    v_eligibility := 'issuer_tax_id_missing';
    v_ineligibility := 'issuer_tax_id_missing';
  ELSIF v_donor.name IS NULL OR pg_catalog.btrim(v_donor.name) = '' THEN
    v_eligibility := 'donor_legal_name_missing';
    v_ineligibility := 'donor_legal_name_missing';
  ELSE
    v_eligibility := 'eligible';
    v_ineligibility := NULL;
  END IF;

  v_gift_date := COALESCE(v_donation.gift_date, (v_donation.created_at AT TIME ZONE 'UTC')::DATE);
  v_now := pg_catalog.clock_timestamp();
  v_profile_id := private.caller_profile_id();

  INSERT INTO public.posted_gifts (
    tenant_id,
    donation_id,
    staged_gift_id,
    source_occurrence_key,
    posting_kind,
    donor_id,
    legal_entity_id,
    payment_account_binding_id,
    is_anonymous,
    amount,
    fee_cover_amount_cents,
    currency,
    gift_date,
    site_id,
    entry_surface,
    source_code_id,
    recorded_outside_asym,
    import_batch_id,
    receipt_eligibility,
    receipt_ineligibility_reason,
    posted_by_mode,
    posted_by_user_id,
    posted_by_assignment_id,
    auto_posting_policy_version,
    posted_at
  )
  VALUES (
    v_ctx.tenant_id,
    v_donation.id,
    p_staged_gift_id,
    'donation:' || v_donation.id::TEXT,
    'online_intake',
    v_gift.donor_id,
    v_gift.legal_entity_id,
    v_donation.payment_account_binding_id,
    COALESCE(v_donation.is_anonymous, false),
    v_gift.amount,
    v_fee_total,
    v_gift.currency,
    v_gift_date,
    v_donation.site_id,
    v_donation.entry_surface,
    v_donation.source_code_id,
    false,
    NULL,
    v_eligibility,
    v_ineligibility,
    'human',
    v_ctx.actor_id,
    v_ctx.assignment_id,
    NULL,
    v_now
  )
  RETURNING id INTO v_posted_gift_id;

  INSERT INTO public.posted_gift_lines (
    tenant_id,
    posted_gift_id,
    legal_entity_id,
    currency,
    line_number,
    fund_id,
    missionary_id,
    is_fee_cover,
    amount
  )
  SELECT v_ctx.tenant_id,
         v_posted_gift_id,
         v_gift.legal_entity_id,
         v_gift.currency,
         a.line_number,
         a.fund_id,
         a.missionary_id,
         a.is_fee_cover,
         a.amount
    FROM public.staged_gift_allocations AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.staged_gift_id = p_staged_gift_id
   ORDER BY a.line_number;

  v_receipt_fact_id := NULL;
  v_receipt_number := NULL;

  IF v_eligibility = 'eligible' THEN
    v_lines_snapshot := private.receipt_fact_lines(v_ctx.tenant_id, p_staged_gift_id);

    INSERT INTO public.legal_entity_receipt_sequences (
      tenant_id,
      legal_entity_id,
      next_number,
      updated_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_gift.legal_entity_id,
      2,
      v_now
    )
    ON CONFLICT (tenant_id, legal_entity_id) DO UPDATE
      SET next_number = public.legal_entity_receipt_sequences.next_number + 1,
          updated_at = v_now
    RETURNING next_number - 1 INTO v_receipt_number;

    INSERT INTO public.gift_receipt_facts (
      tenant_id,
      posted_gift_id,
      legal_entity_id,
      donor_id,
      receipt_number,
      facts_version,
      fact_reason,
      donor_legal_name,
      donor_address,
      issuer_legal_name,
      issuer_country_code,
      issuer_tax_id,
      currency,
      gift_date,
      total_amount_cents,
      tax_deductible_amount_cents,
      lines_snapshot,
      issued_at
    )
    VALUES (
      v_ctx.tenant_id,
      v_posted_gift_id,
      v_gift.legal_entity_id,
      v_gift.donor_id,
      v_receipt_number,
      1,
      'initial',
      pg_catalog.btrim(v_donor.name),
      v_donor.address,
      v_entity.legal_name,
      v_entity.country_code,
      v_entity.tax_id,
      v_gift.currency,
      v_gift_date,
      v_gift.amount,
      v_gift.amount,
      v_lines_snapshot,
      v_now
    )
    RETURNING id INTO v_receipt_fact_id;
  END IF;

  UPDATE public.staged_gifts AS g
     SET status = 'posted',
         posted_at = v_now,
         posted_by_profile_id = v_profile_id,
         reviewed_at = COALESCE(g.reviewed_at, v_now),
         reviewed_by_profile_id = COALESCE(g.reviewed_by_profile_id, v_profile_id),
         updated_at = v_now
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.id = p_staged_gift_id;

  INSERT INTO public.crm_command_logs (
    tenant_id,
    actor_user_id,
    actor_profile_id,
    action,
    resource_type,
    resource_id,
    idempotency_key,
    status,
    command_payload,
    result_summary
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    v_profile_id,
    'contributions.staged_gift.approve_and_post',
    'staged_gift',
    p_staged_gift_id::TEXT,
    v_key,
    'succeeded',
    pg_catalog.jsonb_build_object('sha256', v_digest),
    pg_catalog.jsonb_build_object(
      'posted_gift_id', v_posted_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number
    )
  );

  INSERT INTO public.audit_logs (
    tenant_id,
    user_id,
    action,
    resource_type,
    resource_id,
    details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'staged_gift_posted',
    'posted_gift',
    v_posted_gift_id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'staged_gift_id', p_staged_gift_id,
      'receipt_eligibility', v_eligibility,
      'receipt_fact_id', v_receipt_fact_id,
      'receipt_number', v_receipt_number,
      'reason_sha256', v_reason_digest
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', tenant_guard.current_tenant_id(),
    'staged_gift_id', p_staged_gift_id,
    'posted_gift_id', v_posted_gift_id,
    'receipt_eligibility', v_eligibility,
    'receipt_fact_id', v_receipt_fact_id,
    'receipt_number', v_receipt_number,
    'duplicate', false
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
