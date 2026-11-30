-- WP8c pull request 1 (AL-2681; issue 2857 items 20, 21 and 25): the scheduled
-- comparison of connected accounts' payments with Core, and access loss.
--
-- 1. public.payment_provider_accounts gains payments_cursor (the PaymentIntent
--    a comparison pass resumes after, NULL between passes) and
--    payments_compared_at (when a pass last finished). The guard may update
--    both columns; both are classified internal, seen by Mission Control only.
-- 2. public.payment_event_cases keeps every row as it is and admits evidence
--    the comparison found without an event: provenance 'reconciliation', no
--    event_id, the account and mode compared, and the provider's PaymentIntent
--    as read (provider_object: its eight named fields and nothing else). Three kinds join for it: amount_mismatch,
--    effect_missing_in_core and effect_missing_at_provider; unmatched_payment
--    serves both provenances. One open comparison case per account, mode,
--    PaymentIntent and kind (a partial unique index); the rules trigger keeps
--    the new columns fixed with the anchor.
-- 3. tenant_guard.compare_provider_payments(tenant, account, page) and its
--    worker wrapper public.compare_provider_payments(account, page) compare one
--    page of the provider's PaymentIntents of a test-mode account (with when it
--    was listed) with the
--    intakes of that account and mode in the entered tenant. It opens a case
--    and one task for a succeeded payment Core has no intake for, a collected
--    amount or currency that differs, a payment the provider reports succeeded
--    that Core has not (an hour after it was paid: the time of its latest
--    charge, or the intent's creation when the page gives none; never a time
--    that moves from one run to the next), and a payment Core holds paid that the
--    provider does not, unless Core recorded that success after the page was
--    listed; it writes no money row, refuses live mode (22023
--    live_mode_refused) and stores the page's cursor, or clears it and stamps
--    payments_compared_at when the page completes the pass.
-- 4. tenant_guard.reconcile_payment_account reads a snapshot with access_lost
--    true (the provider refused the read for the account itself) as the
--    disconnected reading a closed snapshot gives, so it opens the same drift
--    task and keeps the binding; its dedupe reuses a drift task that is open
--    or in progress (item 25); every answer carries the account's
--    payments_cursor.
--
-- Locks: ACCESS EXCLUSIVE on public.payment_provider_accounts, then
-- public.payment_event_cases, both taken first, once, at that strength and in
-- that order, and held to COMMIT (their columns, constraints and index need
-- it; no lock is raised after another table is locked). Both are held across
-- the constraint validation and the index build, which scan
-- payment_event_cases, so the window is bounded by the two tables' row
-- counts; the coordinator reads both row counts on each hosted database
-- before the release that carries this file; ROW EXCLUSIVE on
-- public.field_policies for its ten rows; CREATE OR REPLACE takes each
-- replaced function's object lock. lock_timeout = '5s' stops a run rather than
-- let it queue behind live traffic.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first ALTER TABLE (ADD COLUMN payments_cursor, 42701 duplicate
-- column), rolling back and changing nothing. This file has committed when
-- this read-only check is true (false, never an error, before it has):
--   SELECT to_regprocedure('public.compare_provider_payments(uuid, jsonb)') IS NOT NULL
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20261130020000.
--
-- Down, an operator's last resort, only after the build that calls these
-- functions is rolled back, and only before any reconciliation case exists:
-- the cases cannot be deleted, so once one exists, rolling back means to
-- stop the writer (the schedule's comparison) and
-- keep the wider schema and the cases. The full Down:
--   BEGIN;
--   SET LOCAL lock_timeout = '5s';
--   LOCK TABLE public.payment_provider_accounts IN ACCESS EXCLUSIVE MODE;
--   LOCK TABLE public.payment_event_cases IN ACCESS EXCLUSIVE MODE;
--   DO $$ BEGIN
--     IF EXISTS (SELECT 1 FROM public.payment_event_cases WHERE provenance = 'reconciliation') THEN
--       RAISE EXCEPTION 'reconciliation_cases_exist'
--         USING DETAIL = 'Export and resolve the comparison''s cases before their columns are dropped.';
--     END IF;
--   END $$;
--   DROP FUNCTION public.compare_provider_payments(uuid, jsonb);
--   DROP FUNCTION tenant_guard.compare_provider_payments(uuid, uuid, jsonb);
--   GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard; SET LOCAL ROLE tenant_guard;
--   re-run, verbatim, the CREATE FUNCTION of tenant_guard.reconcile_payment_account
--     from 20261127050300 as CREATE OR REPLACE;
--   RESET ROLE; REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
--   re-run, verbatim, the CREATE FUNCTION of private.payment_event_cases_rules()
--     from 20261127030200 as CREATE OR REPLACE;
--   DROP INDEX public.payment_event_cases_one_open_comparison;
--   ALTER TABLE public.payment_event_cases DROP CONSTRAINT payment_event_cases_provenance_check,
--     DROP CONSTRAINT payment_event_cases_kind_check,
--     ADD CONSTRAINT payment_event_cases_kind_check
--       CHECK (kind IN ('unmatched_payment', 'paid_after_abandon', 'paid_while_parked'));
--   ALTER TABLE public.payment_event_cases ALTER COLUMN event_id SET NOT NULL,
--     DROP COLUMN provider_object, DROP COLUMN livemode,
--     DROP COLUMN provider_account_ref, DROP COLUMN provenance;
--   DELETE FROM public.field_policies WHERE record_type = 'payment_provider_accounts'
--     AND field_key IN ('payments_cursor', 'payments_compared_at');
--   REVOKE UPDATE (payments_cursor, payments_compared_at)
--     ON TABLE public.payment_provider_accounts FROM tenant_guard;
--   ALTER TABLE public.payment_provider_accounts
--     DROP CONSTRAINT payment_provider_accounts_payments_cursor_check,
--     DROP COLUMN payments_compared_at, DROP COLUMN payments_cursor;
--   COMMIT;
--   SELECT pg_notify('pgrst', 'reload schema');

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.payment_provider_accounts IN ACCESS EXCLUSIVE MODE;
LOCK TABLE public.payment_event_cases IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.payment_provider_accounts
  ADD COLUMN payments_cursor TEXT,
  ADD COLUMN payments_compared_at TIMESTAMPTZ,
  ADD CONSTRAINT payment_provider_accounts_payments_cursor_check
    CHECK (payments_cursor IS NULL OR payments_cursor ~ '^pi_[A-Za-z0-9]+$');

GRANT UPDATE (payments_cursor, payments_compared_at)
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
  fields.record_type,
  fields.field_key,
  surface,
  surface = 'mission_control',
  false,
  false,
  fields.category::public.field_sensitivity_category
FROM (
  VALUES
    ('payment_provider_accounts', 'payments_cursor', 'internal'),
    ('payment_provider_accounts', 'payments_compared_at', 'internal')
) AS fields (record_type, field_key, category)
CROSS JOIN pg_catalog.unnest(
  ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']
) AS surface;

ALTER TABLE public.payment_event_cases
  ALTER COLUMN event_id DROP NOT NULL,
  ADD COLUMN provenance TEXT NOT NULL DEFAULT 'event',
  ADD COLUMN provider_account_ref TEXT,
  ADD COLUMN livemode BOOLEAN,
  ADD COLUMN provider_object JSONB;

ALTER TABLE public.payment_event_cases
  DROP CONSTRAINT payment_event_cases_kind_check,
  ADD CONSTRAINT payment_event_cases_kind_check
    CHECK (kind IN ('unmatched_payment', 'paid_after_abandon', 'paid_while_parked',
                    'amount_mismatch', 'effect_missing_in_core', 'effect_missing_at_provider')) NOT VALID,
  ADD CONSTRAINT payment_event_cases_provenance_check
    CHECK (
      (provenance = 'event'
        AND event_id IS NOT NULL
        AND provider_account_ref IS NULL
        AND livemode IS NULL
        AND provider_object IS NULL
        AND kind IN ('unmatched_payment', 'paid_after_abandon', 'paid_while_parked'))
      OR (provenance = 'reconciliation'
        AND event_id IS NULL
        AND provider_account_ref IS NOT NULL
        AND livemode IS NOT NULL
        AND provider_object IS NOT NULL
        AND provider_account_ref ~ '^acct_[A-Za-z0-9]+$'
        AND livemode = false
        AND pg_catalog.jsonb_typeof(provider_object) = 'object'
        AND kind IN ('unmatched_payment', 'amount_mismatch', 'effect_missing_in_core',
                     'effect_missing_at_provider'))
    ) NOT VALID;

ALTER TABLE public.payment_event_cases VALIDATE CONSTRAINT payment_event_cases_kind_check;
ALTER TABLE public.payment_event_cases VALIDATE CONSTRAINT payment_event_cases_provenance_check;

CREATE UNIQUE INDEX payment_event_cases_one_open_comparison
  ON public.payment_event_cases (tenant_id, provider_account_ref, livemode, payment_object_id, kind)
  WHERE provenance = 'reconciliation' AND resolved_at IS NULL;

GRANT INSERT (provenance, provider_account_ref, livemode, provider_object)
  ON TABLE public.payment_event_cases TO tenant_guard;

CREATE OR REPLACE FUNCTION private.payment_event_cases_rules()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  IF TG_OP IN ('DELETE', 'TRUNCATE') THEN
    RAISE EXCEPTION 'payment_event_case_sealed'
      USING ERRCODE = '23514',
            DETAIL = 'A payment event case is evidence and is never deleted.';
  END IF;

  IF (current_user = 'tenant_guard') IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_case_guard_only'
      USING ERRCODE = '42501',
            DETAIL = 'Only the guard role opens or changes a payment event case.';
  END IF;

  IF TG_OP = 'INSERT' THEN
    IF (NEW.resolved_at IS NULL) IS NOT TRUE THEN
      RAISE EXCEPTION 'payment_event_case_created_open'
        USING ERRCODE = '23514',
              DETAIL = 'A payment event case is created open.';
    END IF;
    RETURN NEW;
  END IF;

  IF (NEW.id IS NOT DISTINCT FROM OLD.id
      AND NEW.tenant_id IS NOT DISTINCT FROM OLD.tenant_id
      AND NEW.kind IS NOT DISTINCT FROM OLD.kind
      AND NEW.event_id IS NOT DISTINCT FROM OLD.event_id
      AND NEW.payment_object_id IS NOT DISTINCT FROM OLD.payment_object_id
      AND NEW.donation_id IS NOT DISTINCT FROM OLD.donation_id
      AND NEW.legal_entity_id IS NOT DISTINCT FROM OLD.legal_entity_id
      AND NEW.created_at IS NOT DISTINCT FROM OLD.created_at
      AND NEW.provenance IS NOT DISTINCT FROM OLD.provenance
      AND NEW.provider_account_ref IS NOT DISTINCT FROM OLD.provider_account_ref
      AND NEW.livemode IS NOT DISTINCT FROM OLD.livemode
      AND NEW.provider_object IS NOT DISTINCT FROM OLD.provider_object) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_case_anchor_fixed'
      USING ERRCODE = '23514',
            DETAIL = 'A payment event case keeps its tenant, kind, event, payment object, intake, creation time and the provenance it was found by.';
  END IF;

  IF OLD.resolved_at IS NOT NULL AND (NEW IS NOT DISTINCT FROM OLD) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_case_resolved'
      USING ERRCODE = '23514',
            DETAIL = 'A resolved payment event case never changes.';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.payment_event_cases_rules()
  FROM PUBLIC, anon, authenticated, service_role;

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
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Reconciling an account runs only at READ COMMITTED.';
  END IF;

  SELECT a.id, a.legal_entity_id, a.provider_account_id, a.livemode, a.payments_cursor
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.id = p_account_id
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'tenant_guard: payment provider account not found in entered tenant'
      USING ERRCODE = '42501';
  END IF;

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
      'tenant_id', tenant_guard.current_tenant_id()
    );
  END IF;

  IF (p_snapshot -> 'read_failed') = 'true'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'read_failed',
      'binding_status', v_binding.status,
      'payments_cursor', v_account.payments_cursor,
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
    'tenant_id', tenant_guard.current_tenant_id()
  );
END;
$$;

RESET ROLE;

CREATE FUNCTION tenant_guard.compare_provider_payments(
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
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'Comparing payments runs only at READ COMMITTED.';
  END IF;

  SELECT a.id, a.provider_account_id, a.livemode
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
      AND pg_catalog.jsonb_typeof(p_page -> 'listed_at') = 'number') IS NOT TRUE THEN
    RAISE EXCEPTION 'comparison_page_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'A page holds at most 100 payments, a complete flag and a cursor that is null or a PaymentIntent; a page that is not complete names its cursor; every page says when it was listed.';
  END IF;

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

CREATE FUNCTION public.compare_provider_payments(p_account_id UUID, p_page JSONB)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant UUID;
BEGIN
  SELECT a.tenant_id INTO v_tenant FROM public.payment_provider_accounts AS a WHERE a.id = p_account_id;

  IF v_tenant IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'unknown_anchor', 'account_id', p_account_id);
  END IF;

  RETURN tenant_guard.compare_provider_payments(v_tenant, p_account_id, p_page);
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.compare_provider_payments(UUID, UUID, JSONB),
  public.compare_provider_payments(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.compare_provider_payments(UUID, UUID, JSONB),
  public.compare_provider_payments(UUID, JSONB)
  TO service_role;

ALTER FUNCTION tenant_guard.compare_provider_payments(UUID, UUID, JSONB) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
