-- AL-2681, the review of pull request 2901: one comparison pass reads one
-- window.
--
-- The scheduled comparison lists a test-mode account's PaymentIntents created
-- in the last thirty days, newest first, a page at a time, and a pass that
-- spans ticks resumes from the cursor this database stores. The window's lower
-- bound was taken from the clock at every tick, so a payment in a pass's
-- unread tail that grew older than thirty days while the pass waited was never
-- read. The bound is now fixed when a pass starts and stored with the pass,
-- beside its cursor.
--
-- 1. public.payment_provider_accounts gains payments_window_from: the earliest
--    creation time the pass in progress reads, NULL between passes. A check
--    keeps it NULL whenever payments_cursor is NULL. The guard may update it;
--    it is classified internal, seen by Mission Control only.
-- 2. tenant_guard.compare_provider_payments(tenant, account, page) is
--    replaced with the same signature, owner, security and grantees. A page
--    may name created_gte, the bound it was listed from, in whole seconds
--    since the epoch; a created_gte that is present and not null and is not
--    whole seconds makes the page malformed (22023
--    comparison_page_malformed). A page that does not complete the pass
--    stores its cursor, and with it: the page's bound when it starts the pass
--    (no cursor stored), the stored bound when it continues a pass that has
--    one, and the page's bound when it continues a pass that has none. A page
--    of a pass whose bound is stored that was listed from another bound is
--    refused (22023 comparison_window_changed) with nothing written. A page
--    may also name starting_after, the cursor it continued from (null when
--    it starts the pass); one that names it is taken only when it equals the
--    stored cursor, and otherwise is refused (22023
--    comparison_cursor_changed) with nothing written, so two ticks at once,
--    or two builds, can neither move the cursor back nor complete a pass
--    twice; a starting_after that is present and is neither null nor a
--    PaymentIntent makes the page malformed. The page that completes the
--    pass clears the cursor and the bound and stamps payments_compared_at.
--    Everything else is as before.
-- 3. tenant_guard.reconcile_payment_account(tenant, account, snapshot) is
--    replaced with the same signature, owner, security and grantees: every
--    answer that carries payments_cursor also carries payments_window_from,
--    the stored bound in whole seconds since the epoch, or null.
--
-- A build from before this file sends pages with no created_gte and no
-- starting_after. They are compared as before, with no check of where they
-- started: a pass such a page starts stores no bound, and a pass it
-- continues keeps the bound it has. That build never reads
-- payments_window_from and passes over the extra key in reconcile's answers.
-- A pass it began (a cursor with no bound) is resumed by the newer build from
-- the clock's bound, which that build's next page stores, so every later page
-- of the pass reads one window.
--
-- Locks: ACCESS EXCLUSIVE on public.payment_provider_accounts, taken first,
-- once, at that strength, and held to COMMIT: the column and its check, which
-- scans that table's rows (one per connected account); ROW EXCLUSIVE on
-- public.field_policies for its five rows; CREATE OR REPLACE takes each
-- replaced function's object lock. lock_timeout = '5s' stops a run rather than
-- let it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the
-- next run at its ALTER TABLE (ADD COLUMN payments_window_from, 42701
-- duplicate column), rolling back and changing nothing. This file has
-- committed when this read-only check is true (false, never an error, before
-- it has):
--   SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_attribute WHERE attrelid = 'public.payment_provider_accounts'::regclass AND attname = 'payments_window_from' AND NOT attisdropped)
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version, the
-- fourteen digits its name begins with.
--
-- Down, an operator's last resort, only after the build that sends
-- created_gte is rolled back; a pass in progress then goes on from its cursor
-- with the clock's bound, as before this file:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   LOCK TABLE public.payment_provider_accounts IN ACCESS EXCLUSIVE MODE;
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard; SET LOCAL ROLE tenant_guard;
--   re-run, verbatim, the CREATE OR REPLACE FUNCTION of
--     tenant_guard.reconcile_payment_account from 20261201000000, and that
--     file's CREATE FUNCTION of tenant_guard.compare_provider_payments as
--     CREATE OR REPLACE;
--   RESET ROLE; REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   DELETE FROM public.field_policies WHERE record_type = 'payment_provider_accounts'
--     AND field_key = 'payments_window_from';
--   REVOKE UPDATE (payments_window_from)
--     ON TABLE public.payment_provider_accounts FROM tenant_guard;
--   ALTER TABLE public.payment_provider_accounts
--     DROP CONSTRAINT payment_provider_accounts_payments_window_check,
--     DROP COLUMN payments_window_from;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.payment_provider_accounts IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.payment_provider_accounts
  ADD COLUMN payments_window_from TIMESTAMPTZ,
  ADD CONSTRAINT payment_provider_accounts_payments_window_check
    CHECK (payments_window_from IS NULL OR payments_cursor IS NOT NULL);

GRANT UPDATE (payments_window_from)
  ON TABLE public.payment_provider_accounts TO tenant_guard;

INSERT INTO public.field_policies (
  record_type,
  field_key,
  surface,
  visible,
  editable,
  exportable,
  sensitivity_category
)
SELECT
  'payment_provider_accounts',
  'payments_window_from',
  surface,
  surface = 'mission_control',
  false,
  false,
  'internal'::public.field_sensitivity_category
FROM pg_catalog.unnest(
  ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
) AS surface;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.reconcile_payment_account(
  p_tenant_id UUID,
  p_account_id UUID,
  p_snapshot JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account RECORD;
  v_binding RECORD;
  v_target TEXT;
  v_task UUID;
  v_window_from BIGINT;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Reconciling an account runs only at READ COMMITTED.';
  END IF;

  SELECT a.id, a.legal_entity_id, a.provider_account_id, a.livemode, a.payments_cursor,
         a.payments_window_from
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.id = p_account_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  v_window_from := EXTRACT(EPOCH FROM v_account.payments_window_from)::BIGINT;

  IF (p_snapshot ->> 'id' = v_account.provider_account_id
      AND pg_catalog.jsonb_typeof(p_snapshot -> 'livemode') = 'boolean'
      AND (p_snapshot ->> 'livemode')::BOOLEAN = v_account.livemode) IS NOT TRUE THEN
    RAISE EXCEPTION 'snapshot_mismatch'
      USING ERRCODE = '22023',
            DETAIL = 'The reading does not name this account and mode.';
  END IF;

  UPDATE public.payment_provider_accounts
     SET reconciled_at = pg_catalog.clock_timestamp()
   WHERE id = v_account.id;

  SELECT b.id, b.status
    INTO v_binding
    FROM public.payment_account_bindings AS b
   WHERE b.tenant_id = p_tenant_id
     AND b.legal_entity_id = v_account.legal_entity_id
     AND b.provider_account_ref = v_account.provider_account_id
     AND b.livemode = v_account.livemode
     AND b.status IN ('pending', 'active', 'restricted')
     FOR SHARE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'no_binding',
      'account_id', p_account_id,
      'payments_cursor', v_account.payments_cursor,
      'payments_window_from', v_window_from,
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  IF (p_snapshot -> 'read_failed') = 'true'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'read_failed',
      'binding_status', v_binding.status,
      'payments_cursor', v_account.payments_cursor,
      'payments_window_from', v_window_from,
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  IF COALESCE(p_snapshot ->> 'closed', 'false') = 'true'
     OR (p_snapshot -> 'access_lost') = 'true'::JSONB THEN
    v_target := 'disconnected';
  ELSIF p_snapshot ->> 'card_payments_status' = 'active' THEN
    v_target := 'active';
  ELSIF v_binding.status IN ('active', 'restricted') THEN
    v_target := 'restricted';
  ELSE
    v_target := 'pending';
  END IF;

  IF v_target = v_binding.status THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'in_line',
      'binding_status', v_binding.status,
      'payments_cursor', v_account.payments_cursor,
      'payments_window_from', v_window_from,
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  SELECT l.task_id
    INTO v_task
    FROM public.mission_control_task_links AS l
    JOIN public.mission_control_tasks AS t
      ON t.id = l.task_id
   WHERE l.tenant_id = p_tenant_id
     AND l.record_type = 'payment_account_binding'
     AND l.record_id = v_binding.id::TEXT
     AND t.issue_type = 'payment_account_drift'
     AND t.status IN ('open', 'in_progress')
   ORDER BY t.created_at, t.id
   LIMIT 1;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_flagged',
      'task_id', v_task,
      'observed', v_target,
      'binding_status', v_binding.status,
      'payments_cursor', v_account.payments_cursor,
      'payments_window_from', v_window_from,
      'tenant_id', tenant_guard.current_tenant_id()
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
    p_tenant_id,
    'Payment account differs from its binding',
    pg_catalog.format(
      'The provider reads account %s (livemode %s) as %s while its binding is %s. Nothing changed: the binding moves only with the account''s own events.',
      v_account.provider_account_id, v_account.livemode, v_target, v_binding.status
    ),
    'open',
    'high',
    'payments',
    'payment_account_drift',
    'system'
  )
  RETURNING id INTO v_task;

  INSERT INTO public.mission_control_task_links (
    tenant_id, task_id, record_type, record_id, relationship, metadata
  )
  VALUES (
    p_tenant_id, v_task, 'payment_account_binding', v_binding.id::TEXT, 'payment_account_drift',
    pg_catalog.jsonb_build_object(
      'observed', v_target,
      'binding_status', v_binding.status,
      'provider_account_id', v_account.provider_account_id,
      'access_lost', (p_snapshot -> 'access_lost') = 'true'::JSONB
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'drift_flagged',
    'task_id', v_task,
    'observed', v_target,
    'binding_status', v_binding.status,
    'payments_cursor', v_account.payments_cursor,
    'payments_window_from', v_window_from,
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.compare_provider_payments(
  p_tenant_id UUID,
  p_account_id UUID,
  p_page JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_account RECORD;
  v_payment JSONB;
  v_pi TEXT;
  v_status TEXT;
  v_received BIGINT;
  v_currency TEXT;
  v_since TIMESTAMPTZ;
  v_intake RECORD;
  v_found BOOLEAN;
  v_core_paid BOOLEAN;
  v_kind TEXT;
  v_case UUID;
  v_task UUID;
  v_opened JSONB;
  v_compared INTEGER;
  v_complete BOOLEAN;
  v_cursor TEXT;
  v_now TIMESTAMPTZ;
  v_paid_seen TIMESTAMPTZ;
  v_page_from TIMESTAMPTZ;
  v_window_from TIMESTAMPTZ;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Comparing payments runs only at READ COMMITTED.';
  END IF;

  SELECT a.id, a.provider_account_id, a.livemode, a.payments_cursor, a.payments_window_from
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.id = p_account_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

  IF v_account.livemode IS NOT FALSE THEN
    RAISE EXCEPTION 'live_mode_refused'
      USING ERRCODE = '22023',
            DETAIL = 'Only a test-mode account is compared.';
  END IF;

  IF (pg_catalog.jsonb_typeof(p_page) = 'object'
      AND pg_catalog.jsonb_typeof(p_page -> 'payments') = 'array'
      AND pg_catalog.jsonb_array_length(p_page -> 'payments') <= 100
      AND pg_catalog.jsonb_typeof(p_page -> 'complete') = 'boolean'
      AND (pg_catalog.jsonb_typeof(p_page -> 'next_cursor') = 'null'
           OR (pg_catalog.jsonb_typeof(p_page -> 'next_cursor') = 'string'
               AND (p_page ->> 'next_cursor') ~ '^pi_[A-Za-z0-9]+$'))
      AND ((p_page -> 'complete') = 'true'::JSONB
           OR pg_catalog.jsonb_typeof(p_page -> 'next_cursor') = 'string')
      AND pg_catalog.jsonb_typeof(p_page -> 'listed_at') = 'number'
      AND (pg_catalog.jsonb_typeof(p_page -> 'created_gte') IS NULL
           OR pg_catalog.jsonb_typeof(p_page -> 'created_gte') = 'null'
           OR (pg_catalog.jsonb_typeof(p_page -> 'created_gte') = 'number'
               AND (p_page ->> 'created_gte') ~ '^(0|[1-9][0-9]{0,10})$'))
      AND (pg_catalog.jsonb_typeof(p_page -> 'starting_after') IS NULL
           OR pg_catalog.jsonb_typeof(p_page -> 'starting_after') = 'null'
           OR (pg_catalog.jsonb_typeof(p_page -> 'starting_after') = 'string'
               AND (p_page ->> 'starting_after') ~ '^pi_[A-Za-z0-9]+$'))) IS NOT TRUE THEN
    RAISE EXCEPTION 'comparison_page_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'A page holds at most 100 payments, a complete flag and a cursor that is null or a PaymentIntent; a page that is not complete names its cursor; every page says when it was listed; a page that names the bound it was listed from names whole seconds; a page that names the cursor it continued from names null or a PaymentIntent.';
  END IF;

  IF pg_catalog.jsonb_typeof(p_page -> 'starting_after') IS NOT NULL
     AND (p_page ->> 'starting_after') IS DISTINCT FROM v_account.payments_cursor THEN
    RAISE EXCEPTION 'comparison_cursor_changed'
      USING ERRCODE = '22023',
            DETAIL = 'A page continues a pass only from the cursor this database holds for it.';
  END IF;

  v_page_from := CASE
                   WHEN pg_catalog.jsonb_typeof(p_page -> 'created_gte') = 'number'
                   THEN pg_catalog.to_timestamp((p_page ->> 'created_gte')::DOUBLE PRECISION)
                 END;

  IF v_account.payments_cursor IS NOT NULL
     AND v_account.payments_window_from IS NOT NULL
     AND v_page_from IS NOT NULL
     AND v_page_from <> v_account.payments_window_from THEN
    RAISE EXCEPTION 'comparison_window_changed'
      USING ERRCODE = '22023',
            DETAIL = 'A page of a pass in progress is listed from the bound the pass began with.';
  END IF;

  v_window_from := CASE
                     WHEN v_account.payments_cursor IS NULL THEN v_page_from
                     ELSE COALESCE(v_account.payments_window_from, v_page_from)
                   END;

  v_opened := '[]'::JSONB;
  v_compared := 0;
  v_complete := (p_page ->> 'complete')::BOOLEAN;
  v_cursor := CASE WHEN v_complete THEN NULL ELSE p_page ->> 'next_cursor' END;
  v_now := pg_catalog.clock_timestamp();

  FOR v_payment IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_page -> 'payments')
  LOOP
    IF (pg_catalog.jsonb_typeof(v_payment) = 'object'
        AND pg_catalog.jsonb_typeof(v_payment -> 'livemode') = 'boolean') IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'Every payment states its mode.';
    END IF;

    IF (v_payment -> 'livemode') <> 'false'::JSONB THEN
      RAISE EXCEPTION 'live_mode_refused'
        USING ERRCODE = '22023',
              DETAIL = 'A live-mode payment is never compared.';
    END IF;

    IF ((v_payment ->> 'object') = 'payment_intent'
        AND (v_payment ->> 'id') ~ '^pi_[A-Za-z0-9]+$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'status') = 'string'
        AND pg_catalog.jsonb_typeof(v_payment -> 'amount') = 'number'
        AND (v_payment ->> 'amount') ~ '^(0|[1-9][0-9]{0,17})$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'amount_received') = 'number'
        AND (v_payment ->> 'amount_received') ~ '^(0|[1-9][0-9]{0,17})$'
        AND (v_payment ->> 'currency') ~ '^[a-z]{3}$'
        AND pg_catalog.jsonb_typeof(v_payment -> 'created') = 'number'
        AND (v_payment ->> 'created') ~ '^(0|[1-9][0-9]{0,10})$'
        AND (pg_catalog.jsonb_typeof(v_payment -> 'paid_at') IS NULL
             OR pg_catalog.jsonb_typeof(v_payment -> 'paid_at') = 'null'
             OR (pg_catalog.jsonb_typeof(v_payment -> 'paid_at') = 'number'
                 AND (v_payment ->> 'paid_at') ~ '^(0|[1-9][0-9]{0,10})$'))) IS NOT TRUE THEN
      RAISE EXCEPTION 'comparison_page_malformed'
        USING ERRCODE = '22023',
              DETAIL = 'A payment is a PaymentIntent with a status, an integer amount and amount received, a currency, a creation time and, when it has one, the time it was paid.';
    END IF;

    v_compared := v_compared + 1;
    v_pi := v_payment ->> 'id';
    v_status := v_payment ->> 'status';
    v_received := (v_payment ->> 'amount_received')::BIGINT;
    v_currency := v_payment ->> 'currency';
    v_since := COALESCE(
                 pg_catalog.to_timestamp((v_payment ->> 'paid_at')::DOUBLE PRECISION),
                 pg_catalog.to_timestamp((v_payment ->> 'created')::DOUBLE PRECISION)
               );

    SELECT d.id, d.legal_entity_id, d.status, d.amount, d.currency
      INTO v_intake
      FROM public.donations AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.provider_account_ref = v_account.provider_account_id
       AND d.livemode = false
       AND d.stripe_payment_intent_id = v_pi;
    v_found := FOUND;

    v_core_paid := v_found AND (
      v_intake.status = 'completed'
      OR EXISTS (
           SELECT 1
             FROM public.payment_observations AS p
            WHERE p.tenant_id = p_tenant_id
              AND p.donation_id = v_intake.id
              AND p.effect_kind = 'succeeded'
         )
      OR EXISTS (
           SELECT 1
             FROM public.payment_event_cases AS c
            WHERE c.tenant_id = p_tenant_id
              AND c.donation_id = v_intake.id
              AND c.kind IN ('paid_after_abandon', 'paid_while_parked')
         )
    );

    v_kind := NULL;
    IF v_status = 'succeeded' THEN
      IF NOT v_found THEN
        v_kind := 'unmatched_payment';
      ELSIF v_received <> v_intake.amount OR v_currency <> v_intake.currency THEN
        v_kind := 'amount_mismatch';
      ELSIF NOT v_core_paid AND v_since <= v_now - INTERVAL '1 hour' THEN
        v_kind := 'effect_missing_in_core';
      END IF;
    ELSIF v_core_paid THEN
      SELECT LEAST(
               (SELECT pg_catalog.min(p.created_at)
                  FROM public.payment_observations AS p
                 WHERE p.tenant_id = p_tenant_id
                   AND p.donation_id = v_intake.id
                   AND p.effect_kind = 'succeeded'),
               (SELECT pg_catalog.min(c.created_at)
                  FROM public.payment_event_cases AS c
                 WHERE c.tenant_id = p_tenant_id
                   AND c.donation_id = v_intake.id
                   AND c.kind IN ('paid_after_abandon', 'paid_while_parked'))
             )
        INTO v_paid_seen;
      IF v_paid_seen IS NULL
         OR v_paid_seen < pg_catalog.to_timestamp((p_page ->> 'listed_at')::DOUBLE PRECISION) THEN
        v_kind := 'effect_missing_at_provider';
      END IF;
    END IF;

    CONTINUE WHEN v_kind IS NULL;

    v_case := NULL;
    INSERT INTO public.payment_event_cases (
      tenant_id, kind, event_id, payment_object_id, donation_id, legal_entity_id,
      provenance, provider_account_ref, livemode, provider_object
    )
    VALUES (
      p_tenant_id, v_kind, NULL, v_pi,
      CASE WHEN v_found THEN v_intake.id END,
      CASE WHEN v_found THEN v_intake.legal_entity_id END,
      'reconciliation', v_account.provider_account_id, false,
      pg_catalog.jsonb_build_object(
        'id', v_payment -> 'id',
        'object', v_payment -> 'object',
        'status', v_payment -> 'status',
        'amount', v_payment -> 'amount',
        'amount_received', v_payment -> 'amount_received',
        'currency', v_payment -> 'currency',
        'livemode', v_payment -> 'livemode',
        'created', v_payment -> 'created',
        'paid_at', v_payment -> 'paid_at'
      )
    )
    ON CONFLICT (tenant_id, provider_account_ref, livemode, payment_object_id, kind)
      WHERE provenance = 'reconciliation' AND resolved_at IS NULL
      DO NOTHING
    RETURNING id INTO v_case;

    CONTINUE WHEN v_case IS NULL;

    INSERT INTO public.mission_control_tasks (
      tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind
    )
    VALUES (
      p_tenant_id,
      CASE v_kind
        WHEN 'unmatched_payment' THEN 'Payment at Stripe with no gift in Core'
        WHEN 'amount_mismatch' THEN 'Payment amount differs between Stripe and Core'
        WHEN 'effect_missing_in_core' THEN 'Payment succeeded at Stripe but not in Core'
        ELSE 'Gift paid in Core but not at Stripe'
      END,
      pg_catalog.format(
        'The scheduled comparison read PaymentIntent %s on account %s (test mode) as %s, %s %s, and found case %s for intake %s. Nothing was changed.',
        v_pi, v_account.provider_account_id, v_status, v_received, v_currency,
        v_kind, COALESCE(v_intake.id::TEXT, 'none')
      ),
      'open',
      'high',
      'payments',
      'payment_comparison_case',
      'system'
    )
    RETURNING id INTO v_task;

    INSERT INTO public.mission_control_task_links (
      tenant_id, task_id, record_type, record_id, relationship, metadata
    )
    VALUES (
      p_tenant_id, v_task, 'payment_event_case', v_case::TEXT, 'payment_event_case_opened',
      pg_catalog.jsonb_build_object(
        'kind', v_kind,
        'provenance', 'reconciliation',
        'account_id', p_account_id,
        'provider_account_id', v_account.provider_account_id,
        'payment_object_id', v_pi,
        'donation_id', CASE WHEN v_found THEN v_intake.id END,
        'compared_at', v_now
      )
    );

    v_opened := v_opened || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object('case_id', v_case, 'task_id', v_task, 'kind', v_kind, 'payment_object_id', v_pi)
    );
  END LOOP;

  UPDATE public.payment_provider_accounts
     SET payments_cursor = v_cursor,
         payments_window_from = CASE WHEN v_complete THEN NULL ELSE v_window_from END,
         payments_compared_at = CASE WHEN v_complete THEN v_now ELSE payments_compared_at END
   WHERE id = v_account.id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'compared',
    'compared', v_compared,
    'opened', v_opened,
    'complete', v_complete,
    'payments_cursor', v_cursor,
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
