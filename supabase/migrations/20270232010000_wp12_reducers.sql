-- AL-2685 / AL-2671. Monthly gifts are written from the provider's invoices:
-- the invoice and subscription reducers, staff adoption of an invoice that
-- reconciliation holds, and a guard that keeps an invoice's PaymentIntent
-- out of the one-time payment path.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to install tenant_guard functions. issue=AL-2685
--
-- tenant_guard.apply_invoice, tenant_guard.apply_subscription_state and
-- tenant_guard.adopt_recurring_invoice_case replace the contract's raising
-- bodies. tenant_guard.apply_payment_outcome keeps its body and gains one
-- branch: a payment_intent.* event whose PaymentIntent names an invoice
-- (payment_details.order_reference) or is a recorded invoice payment is
-- processed as handled_by_invoice and opens no unmatched-payment case.
-- Signatures, owners, SECURITY DEFINER, empty search paths, VOLATILE,
-- PARALLEL UNSAFE and EXECUTE grants of the four stay unchanged.
--
-- Expand only. Six postgres-owned invoker helpers in private that only
-- tenant_guard may execute, and INSERT (is_recurring) on public.donations for
-- tenant_guard, so a renewal's intake is marked recurring. The previous
-- release routes no invoice or subscription event to these commands and
-- keeps working.
-- Locks: function catalog rows and the column grant's catalog row on
-- public.donations; no table rewrite. Wait at most five seconds.
--
-- Read-only check:
-- Check begins
-- SELECT to_regprocedure('private.recurring_gift(uuid,uuid,jsonb,bigint,text,text,uuid,text,jsonb)') IS NOT NULL
--   AND has_column_privilege('tenant_guard', 'public.donations', 'is_recurring', 'INSERT')
--   AND pg_get_functiondef('tenant_guard.apply_invoice(uuid,uuid,integer,jsonb)'::regprocedure) NOT LIKE '%not built yet%';
-- Check ends
-- Expected: true.
--
-- Down: halt new subscriptions, further charges and provider retries. Drain
-- event deliveries and workers and reconcile collections with the provider
-- before stopping routing. A missing invoice row does not rule out payment.
-- Run rollback_20270232010000_wp12_reducers.sql as the migrating role only
-- before the first collection. For any collection or unresolved payment
-- evidence, including invoices awaiting adoption, keep the reducers and repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT INSERT (is_recurring) ON public.donations TO tenant_guard;

CREATE FUNCTION private.recurring_event_open(p_tenant uuid, p_event uuid, p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  e record;
  a record;
  v jsonb;
BEGIN
  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001', DETAIL = 'The worker entry runs only at READ COMMITTED.';
  END IF;

  SELECT x.id, x.stripe_event_id, x.event_type, x.livemode, x.provider_account_id, x.event_created_at,
         x.raw_payload, x.processing_status, x.process_attempts, x.lease_expires_at, x.processing_outcome
    INTO e
    FROM public.stripe_connect_events AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = p_event
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501', DETAIL = 'No provider event with this id in the entered tenant.';
  END IF;

  SELECT y.id, y.sync_lease_event_id
    INTO a
    FROM public.payment_provider_accounts AS y
   WHERE y.tenant_id = p_tenant
     AND y.provider_account_id = e.provider_account_id
     AND y.livemode = e.livemode
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501', DETAIL = 'No payment provider account for this event in the entered tenant.';
  END IF;

  IF p_attempt IS DISTINCT FROM e.process_attempts THEN
    RAISE EXCEPTION 'stale_attempt'
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format('Attempt %s is not the current attempt %s.', p_attempt, e.process_attempts);
  END IF;

  IF e.processing_status = 'processed' AND (e.processing_outcome ->> 'attempt') = p_attempt::text THEN
    RETURN e.processing_outcome
      || pg_catalog.jsonb_build_object('replayed', true, 'event_id', p_event, 'tenant_id', p_tenant);
  END IF;

  IF (e.processing_status = 'processing'
      AND e.lease_expires_at > pg_catalog.clock_timestamp()
      AND a.sync_lease_event_id = p_event) IS NOT TRUE THEN
    RAISE EXCEPTION 'lease_lost'
      USING ERRCODE = '55000',
            DETAIL = 'The attempt no longer holds a live event lease and its account''s sync lease.';
  END IF;

  v := e.raw_payload;
  IF (pg_catalog.jsonb_typeof(v) = 'object'
      AND (v ->> 'object') = 'event'
      AND (v ->> 'id') = e.stripe_event_id
      AND (v ->> 'type') = e.event_type
      AND (v ->> 'account') = e.provider_account_id
      AND (v -> 'livemode') = pg_catalog.to_jsonb(e.livemode)
      AND pg_catalog.jsonb_typeof(v -> 'created') = 'number'
      AND CASE
            WHEN (v ->> 'created') ~ '^(0|[1-9][0-9]{0,10})$' THEN
              pg_catalog.to_timestamp((v ->> 'created')::double precision) = e.event_created_at
            ELSE false
          END
      AND pg_catalog.jsonb_typeof(v #> '{data,object}') = 'object') IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s object, id, type, account, mode or creation time disagrees with its row.';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'event_type', e.event_type,
    'stripe_event_id', e.stripe_event_id,
    'account', e.provider_account_id,
    'livemode', e.livemode,
    'created_at', e.event_created_at,
    'object', v #> '{data,object}'
  );
END;
$$;

CREATE FUNCTION private.recurring_event_close(p_tenant uuid, p_event uuid, p_attempt integer, p_result jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_result jsonb := pg_catalog.jsonb_strip_nulls(p_result);
BEGIN
  UPDATE public.stripe_connect_events AS e
     SET processing_status = 'processed',
         processed_at = v_now,
         lease_expires_at = NULL,
         processing_outcome = v_result || pg_catalog.jsonb_build_object('attempt', p_attempt),
         updated_at = v_now
   WHERE e.tenant_id = p_tenant
     AND e.id = p_event;

  UPDATE public.payment_provider_accounts AS a
     SET sync_lease_event_id = NULL,
         sync_lease_expires_at = NULL,
         updated_at = v_now
   WHERE a.tenant_id = p_tenant
     AND a.sync_lease_event_id = p_event;

  RETURN v_result || pg_catalog.jsonb_build_object(
    'attempt', p_attempt, 'replayed', false, 'event_id', p_event, 'tenant_id', p_tenant);
END;
$$;

CREATE FUNCTION private.recurring_leg(p_tenant uuid, p_account text, p_livemode boolean, p_sub text)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_leg uuid;
BEGIN
  IF (p_sub ~ '^sub_[A-Za-z0-9]+$') IS NOT TRUE THEN
    RETURN NULL;
  END IF;

  SELECT l.id
    INTO v_leg
    FROM public.recurring_execution_legs AS l
   WHERE l.tenant_id = p_tenant
     AND l.provider_account_id = p_account
     AND l.livemode = p_livemode
     AND l.sub_id = p_sub;

  IF v_leg IS NULL AND EXISTS (
    SELECT 1
      FROM public.recurring_execution_legs AS l
      JOIN public.recurring_cohorts AS c ON c.tenant_id = l.tenant_id AND c.id = l.cohort_id
      JOIN public.recurring_groups AS g ON g.tenant_id = c.tenant_id AND g.id = c.group_id
     WHERE l.tenant_id = p_tenant
       AND l.provider_account_id = p_account
       AND l.livemode = p_livemode
       AND l.is_current
       AND l.sub_id IS NULL
       AND g.commitment_status = 'pending'
  ) THEN
    RAISE EXCEPTION 'subscription_not_recorded'
      USING ERRCODE = '40001',
            DETAIL = 'A pending monthly gift on this account has not recorded its subscription yet.';
  END IF;

  RETURN v_leg;
END;
$$;

CREATE FUNCTION private.recurring_giver(p_tenant uuid, p_group uuid, p_customer text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  g record;
  k record;
  v_given text;
  v_party uuid;
  v_via text;
  v_donor uuid;
  v_name text;
  v_count bigint;
  v_email text;
  v_norm text;
  v_holds jsonb := '[]'::jsonb;
  v_candidates uuid[];
  v_proof boolean;
  v_customer text;
BEGIN
  SELECT x.id, x.binding_id, x.provider_account_id, x.livemode
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = p_group;

  SELECT c.email, c.first_name, c.last_name, c.address, c.actor_user_id, c.actor_email, c.email_confirmed
    INTO k
    FROM public.recurring_intake_contacts AS c
   WHERE c.tenant_id = p_tenant
     AND c.group_id = p_group;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'giver_contact_missing'
      USING ERRCODE = '22023', DETAIL = 'A monthly gift with no intake contact cannot name its giver.';
  END IF;

  v_given := NULLIF(pg_catalog.btrim(
          pg_catalog.btrim(COALESCE(k.first_name, ''),
            E' \t\n\r\u000B\f                 　﻿')
          || ' ' ||
          pg_catalog.btrim(COALESCE(k.last_name, ''),
            E' \t\n\r\u000B\f                 　﻿'),
          ' '), '');

  IF k.actor_user_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_party_writer'),
      pg_catalog.hashtext(p_tenant::text || ':' || k.actor_user_id::text)
    );

    SELECT al.party_id
      INTO v_party
      FROM public.account_links AS al
     WHERE al.tenant_id = p_tenant
       AND al.user_id = k.actor_user_id;

    IF v_party IS NOT NULL THEN
      v_via := 'account_link';

      SELECT p.display_name
        INTO v_name
        FROM public.parties AS p
       WHERE p.tenant_id = p_tenant
         AND p.id = v_party
         FOR UPDATE;

      SELECT pg_catalog.count(*), (pg_catalog.array_agg(d.id ORDER BY d.id))[1]
        INTO v_count, v_donor
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant
         AND d.party_id = v_party;

      IF v_count > 1 THEN
        RAISE EXCEPTION 'more_than_one_donor'
          USING ERRCODE = '21000',
                DETAIL = 'The giver''s Party has more than one donor in this organization.';
      END IF;

      IF v_count = 0 THEN
        IF public.donor_party_for_insert(p_tenant, k.actor_user_id, NULL, NULL) IS DISTINCT FROM v_party THEN
          RAISE EXCEPTION 'giver_party_moved'
            USING ERRCODE = '40001',
                  DETAIL = 'The Party writer named another Party under the same lock.';
        END IF;
        v_donor := private.insert_giver_donor(p_tenant, v_party, v_name, NULL, NULL);
        PERFORM private.grant_linked_donor_membership(p_tenant, k.actor_user_id, v_party);
        v_via := 'account_link:new_donor';
      END IF;
    END IF;
  END IF;

  IF v_party IS NULL THEN
    v_email := CASE
      WHEN k.actor_user_id IS NOT NULL AND k.email_confirmed THEN k.actor_email
      ELSE k.email
    END;
    v_norm := NULLIF(public.normalize_email(v_email), '');

    IF v_norm IS NULL THEN
      RAISE EXCEPTION 'giver_email_missing'
        USING ERRCODE = '22023',
              DETAIL = 'A paid invoice with no account to resolve needs the giver''s email.';
    END IF;

    PERFORM pg_catalog.pg_advisory_xact_lock(
      pg_catalog.hashtext('donor_email_writer'),
      pg_catalog.hashtext(p_tenant::text || ':' || v_norm)
    );

    SELECT d.id, d.party_id
      INTO v_donor, v_party
      FROM public.donors AS d
     WHERE d.tenant_id = p_tenant
       AND d.email_normalized = v_norm;

    -- An archive locks the Party before the donor. Read the donor's current
    -- status only after any archive holding that Party has finished.
    IF v_donor IS NOT NULL AND k.actor_user_id IS NOT NULL AND k.email_confirmed THEN
      PERFORM 1
         FROM public.parties AS p
         JOIN public.donors AS d ON d.tenant_id = p.tenant_id AND d.party_id = p.id
        WHERE d.tenant_id = p_tenant
          AND d.id = v_donor
          FOR UPDATE OF p;
    ELSIF v_donor IS NOT NULL THEN
      PERFORM 1
         FROM public.parties AS p
        WHERE p.tenant_id = p_tenant
          AND p.id = v_party
          FOR SHARE;
    END IF;

    IF k.actor_user_id IS NOT NULL
       AND k.email_confirmed
       AND private.login_confirmed_email(k.actor_user_id) IS DISTINCT FROM v_norm THEN
      v_donor := NULL;
      v_party := NULL;
      v_via := 'address_changed';
    ELSIF v_donor IS NOT NULL
       AND k.actor_user_id IS NOT NULL
       AND k.email_confirmed
       AND EXISTS (
             SELECT 1
               FROM public.account_links AS al
              WHERE al.tenant_id = p_tenant
                AND al.party_id = v_party
                AND al.user_id <> k.actor_user_id
           ) THEN
      v_donor := NULL;
      v_party := NULL;
      v_via := 'another_login';
    ELSIF v_donor IS NOT NULL THEN
      SELECT d.name
        INTO v_name
        FROM public.donors AS d
       WHERE d.tenant_id = p_tenant
         AND d.id = v_donor
         AND d.party_id = v_party
         AND d.email_normalized = v_norm
         AND d.status IS DISTINCT FROM 'archived'
         FOR SHARE;

      IF NOT FOUND THEN
        v_donor := NULL;
        v_party := NULL;
        v_via := 'archived_donor';
      ELSE
        v_via := 'email_match';
        IF private.money_entered_name(k.first_name, k.last_name) IS DISTINCT FROM private.money_norm(v_name) THEN
          v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
            'reason', 'name_mismatch',
            'details', pg_catalog.jsonb_build_object('donor_id', v_donor)));
        END IF;
      END IF;
    ELSE
      v_candidates := private.money_duplicate_donors(p_tenant, k.first_name, k.last_name, k.address, NULL);
      v_party := public.donor_party_for_insert(p_tenant, NULL, v_given, v_email);
      v_donor := private.insert_giver_donor(p_tenant, v_party, v_given, v_email, k.address);
      v_via := 'new_party';

      IF pg_catalog.cardinality(v_candidates) > 0 THEN
        v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
          'reason', 'possible_duplicate',
          'details', pg_catalog.jsonb_build_object(
            'donor_id', v_donor,
            'candidates', pg_catalog.to_jsonb(v_candidates))));
      END IF;
    END IF;
  END IF;

  v_proof := v_via = 'email_match';

  UPDATE public.recurring_groups AS x
     SET party_id = v_party,
         donor_id = v_donor,
         needs_proof = v_proof,
         updated_at = pg_catalog.clock_timestamp()
   WHERE x.tenant_id = p_tenant
     AND x.id = p_group;

  UPDATE public.recurring_cohorts AS c
     SET customer_id = p_customer,
         updated_at = pg_catalog.clock_timestamp()
   WHERE c.tenant_id = p_tenant
     AND c.group_id = p_group
     AND c.customer_id IS NULL
     AND p_customer ~ '^cus_[A-Za-z0-9]+$';

  SELECT c.customer_id
    INTO v_customer
    FROM public.recurring_cohorts AS c
   WHERE c.tenant_id = p_tenant
     AND c.group_id = p_group
   ORDER BY c.created_at, c.id
   LIMIT 1;

  IF v_donor IS NOT NULL AND NOT v_proof AND v_customer IS NOT NULL THEN
    INSERT INTO public.donor_provider_customers
      (tenant_id, donor_id, binding_id, provider_account_id, livemode, customer_id)
    VALUES (p_tenant, v_donor, g.binding_id, g.provider_account_id, g.livemode, v_customer)
    ON CONFLICT DO NOTHING;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'donor_id', v_donor,
    'party_id', v_party,
    'via', v_via,
    'needs_proof', v_proof,
    'holds', v_holds
  );
END;
$$;

CREATE FUNCTION private.recurring_gift(
  p_tenant uuid, p_group uuid, p_lines jsonb, p_amount bigint, p_currency text,
  p_pi text, p_donor uuid, p_event_name text, p_holds jsonb
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  g record;
  v_donation uuid := pg_catalog.gen_random_uuid();
  v_gift uuid;
  v_holds jsonb := COALESCE(p_holds, '[]'::jsonb);
  v_restricted uuid[];
  v_threshold bigint;
  v_large text;
  v_count bigint;
  v_held boolean;
BEGIN
  SELECT x.legal_entity_id, x.binding_id, x.provider_account_id, x.livemode, x.is_anonymous,
         x.site_id, x.surface, x.source_code_id, x.unlisted_code
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = p_group;

  INSERT INTO public.donations
    (id, tenant_id, legal_entity_id, payment_account_binding_id, provider_account_ref, livemode,
     amount, currency, is_anonymous, site_id, entry_surface, source_code_id, unlisted_source_code,
     payment_method, is_recurring)
  VALUES
    (v_donation, p_tenant, g.legal_entity_id, g.binding_id, g.provider_account_id, g.livemode,
     p_amount, p_currency, g.is_anonymous, g.site_id,
     CASE WHEN g.surface = 'website' AND g.site_id IS NULL THEN NULL ELSE g.surface END,
     g.source_code_id, CASE WHEN g.source_code_id IS NULL THEN g.unlisted_code END,
     'card', true);

  INSERT INTO public.donation_intake_lines
    (tenant_id, donation_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
  SELECT p_tenant, v_donation, g.legal_entity_id, l.ord::integer,
         (l.value ->> 'fund_id')::uuid, (l.value ->> 'missionary_id')::uuid,
         COALESCE((l.value ->> 'is_fee_cover')::boolean, false), (l.value ->> 'amount')::bigint
    FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(value, ord)
   ORDER BY l.ord;

  UPDATE public.donations AS d
     SET status = 'completed',
         donor_id = p_donor,
         stripe_payment_intent_id = p_pi,
         updated_at = pg_catalog.clock_timestamp()
   WHERE d.tenant_id = p_tenant
     AND d.id = v_donation;

  PERFORM p.id
     FROM public.parties AS p
    WHERE p.tenant_id = p_tenant
      AND p.id IN (
        SELECT m.party_id
          FROM public.donation_intake_lines AS l
          JOIN public.missionaries AS m
            ON m.tenant_id = l.tenant_id
           AND m.id = private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id)
         WHERE l.tenant_id = p_tenant
           AND l.donation_id = v_donation)
    ORDER BY p.id
      FOR SHARE OF p;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT w.missionary_id), ARRAY[]::uuid[])
    INTO v_restricted
    FROM (
      SELECT private.line_worker_id(l.tenant_id, l.missionary_id, l.fund_id) AS missionary_id
        FROM public.donation_intake_lines AS l
       WHERE l.tenant_id = p_tenant
         AND l.donation_id = v_donation
    ) AS w
    LEFT JOIN public.missionaries AS m
      ON m.tenant_id = p_tenant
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
   WHERE cp.tenant_id = p_tenant;
  v_large := private.money_large_gift_hold(p_amount, p_currency, v_threshold);
  IF v_large IS NOT NULL THEN
    v_holds := v_holds || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', v_large,
      'details', pg_catalog.jsonb_build_object(
        'amount', p_amount,
        'currency', p_currency,
        'threshold_cents', v_threshold)));
  END IF;

  v_held := p_donor IS NULL OR pg_catalog.jsonb_path_exists(
    v_holds, '$[*] ? (@.reason == "name_mismatch" || @.reason == "possible_duplicate")');

  SELECT pg_catalog.count(*)
    INTO v_count
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = p_tenant
     AND l.donation_id = v_donation;

  INSERT INTO public.staged_gifts
    (tenant_id, donation_id, legal_entity_id, donor_id, amount, currency, status, donor_match_status,
     allocation_status, review_reason, stripe_payment_intent_id, stripe_event_id)
  VALUES
    (p_tenant, v_donation, g.legal_entity_id, p_donor, p_amount, p_currency, 'needs_review',
     CASE WHEN v_held THEN 'needs_review' ELSE 'matched' END,
     CASE WHEN v_count > 1 THEN 'split' ELSE 'single_allocation' END,
     CASE WHEN pg_catalog.jsonb_array_length(v_holds) > 0 THEN 'held' ELSE 'awaiting_review' END,
     p_pi, p_event_name)
  RETURNING id INTO v_gift;

  INSERT INTO public.staged_gift_allocations
    (tenant_id, staged_gift_id, legal_entity_id, line_number, fund_id, missionary_id, is_fee_cover, amount)
  SELECT l.tenant_id, v_gift, l.legal_entity_id, l.line_number, l.fund_id, l.missionary_id, l.is_fee_cover, l.amount
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = p_tenant
     AND l.donation_id = v_donation
   ORDER BY l.line_number;

  INSERT INTO public.staged_gift_holds
    (tenant_id, staged_gift_id, donation_id, legal_entity_id, reason, details)
  SELECT p_tenant, v_gift, v_donation, g.legal_entity_id, h.value ->> 'reason', h.value -> 'details'
    FROM pg_catalog.jsonb_array_elements(v_holds) AS h;

  RETURN pg_catalog.jsonb_build_object('donation_id', v_donation, 'staged_gift_id', v_gift);
END;
$$;

CREATE FUNCTION private.recurring_case(
  p_tenant uuid, p_invoice uuid, p_event uuid, p_kind text, p_expected bigint, p_paid bigint, p_currency text
)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_case uuid;
  v_task uuid;
  i record;
BEGIN
  IF p_kind = 'retry_fired_anyway' THEN
    SELECT c.id
      INTO v_case
      FROM public.recurring_invoice_cases AS c
     WHERE c.tenant_id = p_tenant
       AND c.inv_row_id = p_invoice
       AND c.kind = p_kind;
    IF FOUND THEN
      RETURN v_case;
    END IF;
  END IF;

  INSERT INTO public.recurring_invoice_cases
    (tenant_id, inv_row_id, event_id, kind, expected_cents, paid_cents, currency,
     resolved_at, res_outcome, res_reason)
  VALUES (p_tenant, p_invoice, p_event, p_kind, p_expected, p_paid, p_currency,
    CASE WHEN p_kind = 'retry_fired_anyway' THEN pg_catalog.clock_timestamp() END,
    CASE WHEN p_kind = 'retry_fired_anyway' THEN 'dismissed' END,
    CASE WHEN p_kind = 'retry_fired_anyway'
      THEN 'The gift was recorded automatically when the provider collected the invoice; the task follows up on the retry setting.' END)
  ON CONFLICT (tenant_id, inv_row_id, kind) WHERE resolved_at IS NULL DO NOTHING
  RETURNING id INTO v_case;

  IF v_case IS NULL THEN
    SELECT c.id
      INTO STRICT v_case
      FROM public.recurring_invoice_cases AS c
     WHERE c.tenant_id = p_tenant
       AND c.inv_row_id = p_invoice
       AND c.kind = p_kind
       AND c.resolved_at IS NULL;
    RETURN v_case;
  END IF;

  SELECT x.invoice_id, x.provider_account_id, x.livemode
    INTO STRICT i
    FROM public.recurring_invoices AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = p_invoice;

  INSERT INTO public.mission_control_tasks
    (tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind)
  VALUES (
    p_tenant,
    CASE p_kind
      WHEN 'retry_fired_anyway' THEN 'Review a payment reported after automatic collection was disabled'
      ELSE 'Monthly gift invoice needs reconciliation'
    END,
    CASE p_kind
      WHEN 'retry_fired_anyway' THEN pg_catalog.format(
        'The provider reported payment for invoice %s on account %s (livemode %s) after confirming that automatic collection was disabled. One gift was recorded. Check the account''s Smart Retries setting in its Stripe dashboard. Case %s.',
        i.invoice_id, i.provider_account_id, i.livemode, v_case)
      WHEN 'unexpected_period' THEN pg_catalog.format(
        'Invoice %s on account %s (livemode %s) collected %s %s and is not a monthly renewal of its gift. No gift was recorded. Case %s holds it for adoption.',
        i.invoice_id, i.provider_account_id, i.livemode, p_paid, p_currency, v_case)
      ELSE pg_catalog.format(
        'Invoice %s on account %s (livemode %s) collected %s %s where its terms expect %s. No gift was recorded. Case %s holds it for adoption.',
        i.invoice_id, i.provider_account_id, i.livemode, p_paid, p_currency, p_expected, v_case)
    END,
    'open',
    'high',
    'payments',
    CASE p_kind WHEN 'retry_fired_anyway' THEN 'recurring_retry_fired' ELSE 'recurring_reconciliation' END,
    'system'
  )
  RETURNING id INTO v_task;

  INSERT INTO public.mission_control_task_links
    (tenant_id, task_id, record_type, record_id, relationship, metadata)
  VALUES (
    p_tenant, v_task, 'recurring_invoice_case', v_case::text, 'recurring_invoice_case_opened',
    pg_catalog.jsonb_build_object('kind', p_kind, 'invoice_id', i.invoice_id, 'event_id', p_event)
  );

  RETURN v_case;
END;
$$;

REVOKE ALL ON FUNCTION private.recurring_event_open(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.recurring_event_close(uuid, uuid, integer, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.recurring_leg(uuid, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.recurring_giver(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.recurring_gift(uuid, uuid, jsonb, bigint, text, text, uuid, text, jsonb) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION private.recurring_case(uuid, uuid, uuid, text, bigint, bigint, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.recurring_event_open(uuid, uuid, integer) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_event_close(uuid, uuid, integer, jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_leg(uuid, text, boolean, text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_giver(uuid, uuid, text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_gift(uuid, uuid, jsonb, bigint, text, text, uuid, text, jsonb) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_case(uuid, uuid, uuid, text, bigint, bigint, text) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.apply_invoice(p_tenant_id uuid, p_event uuid, p_attempt integer, p_payments jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ev jsonb;
  v_obj jsonb;
  v_kind text;
  v_effect text;
  v_status text;
  v_leg uuid;
  g record;
  c record;
  leg record;
  inv record;
  occ record;
  v_account text;
  v_live boolean;
  v_at timestamptz;
  v_invoice text;
  v_reason text;
  v_due bigint;
  v_paid bigint;
  v_paid_at timestamptz;
  v_currency text;
  v_ps timestamptz;
  v_pe timestamptz;
  v_effect_id uuid;
  v_occ uuid;
  v_tz text;
  v_date date;
  v_epoch uuid;
  v_rev integer;
  v_expected bigint;
  v_op uuid;
  v_key text;
  v_case uuid;
  v_pi text;
  v_giver jsonb;
  v_giver_holds jsonb;
  v_lines jsonb;
  v_lines_total bigint;
  v_terms_map jsonb;
  v_item_map jsonb;
  v_item_total numeric;
  v_fee_cover jsonb;
  v_raised timestamptz;
  v_mismatch text;
  v_gift jsonb;
  v_next text;
  v_outcome text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_outcome := 'recorded';

  v_ev := private.recurring_event_open(p_tenant_id, p_event, p_attempt);
  IF v_ev ? 'replayed' THEN
    RETURN v_ev;
  END IF;

  v_kind := CASE v_ev ->> 'event_type'
    WHEN 'invoice.created' THEN 'created'
    WHEN 'invoice.finalized' THEN 'finalized'
    WHEN 'invoice.paid' THEN 'paid'
    WHEN 'invoice.payment_failed' THEN 'payment_failed'
    WHEN 'invoice.voided' THEN 'voided'
  END;
  IF v_kind IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'ignored_type'));
  END IF;

  v_obj := v_ev -> 'object';
  v_account := v_ev ->> 'account';
  v_live := (v_ev ->> 'livemode')::boolean;
  v_at := (v_ev ->> 'created_at')::timestamptz;

  IF ((v_obj ->> 'object') = 'invoice'
      AND (v_obj ->> 'id') ~ '^in_[A-Za-z0-9]+$'
      AND pg_catalog.jsonb_typeof(v_obj -> 'amount_due') = 'number'
      AND (v_obj ->> 'amount_due') ~ '^(0|[1-9][0-9]{0,17})$'
      AND pg_catalog.jsonb_typeof(v_obj -> 'amount_paid') = 'number'
      AND (v_obj ->> 'amount_paid') ~ '^(0|[1-9][0-9]{0,17})$'
      AND (v_obj ->> 'currency') ~ '^[a-z]{3}$'
      AND (v_obj -> 'livemode') = pg_catalog.to_jsonb(v_live)) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s invoice is not an invoice of this mode with integer amounts and a currency.';
  END IF;

  v_invoice := v_obj ->> 'id';
  v_due := (v_obj ->> 'amount_due')::bigint;
  v_paid := (v_obj ->> 'amount_paid')::bigint;
  v_currency := v_obj ->> 'currency';
  v_reason := v_obj ->> 'billing_reason';
  v_ps := CASE WHEN (v_obj #>> '{lines,data,0,period,start}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{lines,data,0,period,start}')::double precision) END;
  v_pe := CASE WHEN (v_obj #>> '{lines,data,0,period,end}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{lines,data,0,period,end}')::double precision) END;
  v_raised := COALESCE(v_ps,
    CASE WHEN (v_obj ->> 'created') ~ '^[0-9]{1,11}$'
         THEN pg_catalog.to_timestamp((v_obj ->> 'created')::double precision) END,
    v_at);

  v_leg := private.recurring_leg(p_tenant_id, v_account, v_live,
    v_obj #>> '{parent,subscription_details,subscription}');
  IF v_leg IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'not_recurring', 'invoice_id', v_invoice));
  END IF;

  SELECT x.id, x.commitment_status, x.donor_id, x.currency, x.needs_proof, x.cover_fees, x.legal_entity_id
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant_id
     AND x.id = (
       SELECT y.group_id
         FROM public.recurring_cohorts AS y
         JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
        WHERE z.tenant_id = p_tenant_id
          AND z.id = v_leg)
     FOR NO KEY UPDATE;

  SELECT y.id, y.binding_id
    INTO STRICT c
    FROM public.recurring_cohorts AS y
    JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg
     FOR NO KEY UPDATE OF y;

  SELECT z.last_event_at, z.period_start, z.period_end, z.p_status, z.is_current
    INTO STRICT leg
    FROM public.recurring_execution_legs AS z
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg
     FOR NO KEY UPDATE;

  v_effect := CASE WHEN v_kind = 'paid' AND v_due = 0 THEN 'zero_due' ELSE v_kind END;
  v_status := CASE v_effect
    WHEN 'created' THEN 'draft'
    WHEN 'finalized' THEN 'open'
    WHEN 'payment_failed' THEN 'payment_failed'
    WHEN 'paid' THEN 'paid'
    WHEN 'voided' THEN 'void'
    ELSE 'zero_due'
  END;

  SELECT x.id, x.invoice_status, x.occurrence_id, x.pi_id, x.donation_id
    INTO inv
    FROM public.recurring_invoices AS x
   WHERE x.tenant_id = p_tenant_id
     AND x.provider_account_id = v_account
     AND x.livemode = v_live
     AND x.invoice_id = v_invoice
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.recurring_invoices
      (tenant_id, group_id, leg_id, provider_account_id, livemode, invoice_id, reason,
       period_start, period_end, due_cents, paid_cents, currency, invoice_status)
    VALUES
      (p_tenant_id, g.id, v_leg, v_account, v_live, v_invoice, v_reason,
       v_ps, v_pe, v_due, v_paid, v_currency, v_status)
    ON CONFLICT (provider_account_id, livemode, invoice_id) DO NOTHING;

    SELECT x.id, x.invoice_status, x.occurrence_id, x.pi_id, x.donation_id
      INTO STRICT inv
      FROM public.recurring_invoices AS x
     WHERE x.tenant_id = p_tenant_id
       AND x.provider_account_id = v_account
       AND x.livemode = v_live
       AND x.invoice_id = v_invoice
       FOR NO KEY UPDATE;
  ELSIF (CASE v_status WHEN 'draft' THEN 1 WHEN 'open' THEN 2 WHEN 'payment_failed' THEN 3 ELSE 4 END)
        > (CASE inv.invoice_status WHEN 'draft' THEN 1 WHEN 'open' THEN 2 WHEN 'payment_failed' THEN 3 ELSE 4 END) THEN
    UPDATE public.recurring_invoices AS x
       SET invoice_status = v_status,
           due_cents = v_due,
           paid_cents = v_paid,
           reason = COALESCE(x.reason, v_reason),
           period_start = COALESCE(x.period_start, v_ps),
           period_end = COALESCE(x.period_end, v_pe),
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;
  END IF;

  INSERT INTO public.recurring_invoice_effects
    (tenant_id, inv_row_id, event_id, provider_account_id, livemode, invoice_id, effect_kind, amount_cents, provider_at)
  VALUES
    (p_tenant_id, inv.id, p_event, v_account, v_live, v_invoice, v_effect,
     CASE WHEN v_effect = 'paid' THEN v_paid ELSE v_due END, v_at)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_effect_id;

  IF v_effect_id IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
      'outcome', 'already_recorded', 'group_id', g.id, 'occurrence_id', inv.occurrence_id,
      'donation_id', inv.donation_id));
  END IF;

  IF inv.occurrence_id IS NULL AND v_due > 0
     AND v_reason IN ('subscription_create', 'subscription_cycle') THEN
    IF v_reason = 'subscription_create' THEN
      SELECT o.id
        INTO v_occ
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.period_start IS NULL
       ORDER BY o.occ_num
       LIMIT 1
         FOR NO KEY UPDATE;
      IF v_occ IS NOT NULL AND v_ps IS NOT NULL AND v_pe IS NOT NULL THEN
        UPDATE public.recurring_occurrences AS o
           SET period_start = v_ps,
               period_end = v_pe,
               updated_at = pg_catalog.clock_timestamp()
         WHERE o.tenant_id = p_tenant_id
           AND o.id = v_occ;
      END IF;
    ELSIF v_ps IS NOT NULL AND v_pe IS NOT NULL THEN
      SELECT o.id
        INTO v_occ
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.period_start = v_ps
         AND o.period_end = v_pe
         FOR NO KEY UPDATE;
    END IF;

    IF v_occ IS NULL THEN
      SELECT e.giving_tz
        INTO v_tz
        FROM public.recurring_schedule_epochs AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.cohort_id = c.id
       ORDER BY e.epoch_num DESC
       LIMIT 1;
      v_date := (COALESCE(v_ps, v_at) AT TIME ZONE COALESCE(v_tz, 'UTC'))::date;

      SELECT e.id
        INTO v_epoch
        FROM public.recurring_schedule_epochs AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.cohort_id = c.id
       ORDER BY (e.effective_date <= v_date) DESC, e.effective_date DESC, e.epoch_num DESC
       LIMIT 1;

      SELECT COALESCE(
               pg_catalog.max(t.term_rev) FILTER (WHERE t.effective_date <= v_date AND t.created_at <= v_raised),
               pg_catalog.min(t.term_rev))
        INTO v_rev
        FROM public.recurring_line_terms AS t
       WHERE t.tenant_id = p_tenant_id
         AND t.group_id = g.id
         AND NOT EXISTS (
           SELECT FROM public.recurring_provider_ops AS op
            WHERE op.tenant_id = p_tenant_id AND op.cohort_id = c.id AND op.group_id = g.id
              AND op.request_kind = 'update_item_amount' AND op.req_params ->> 'term_rev' = t.term_rev::text
              AND (op.status <> 'linked' OR op.unknown_out OR op.updated_at > v_raised));

      SELECT pg_catalog.sum(x.amount_cents)
        INTO v_expected
        FROM (
          SELECT DISTINCT ON (t.line_id) t.amount_cents
            FROM public.recurring_line_terms AS t
           WHERE t.tenant_id = p_tenant_id
             AND t.group_id = g.id
             AND t.term_rev <= v_rev
           ORDER BY t.line_id, t.term_rev DESC
        ) AS x;

      IF v_epoch IS NULL OR v_rev IS NULL OR v_expected IS NULL THEN
        RAISE EXCEPTION 'monthly_gift_terms_missing'
          USING ERRCODE = '22023', DETAIL = 'The monthly gift has no schedule epoch or term revision.';
      END IF;

      INSERT INTO public.recurring_occurrences
        (tenant_id, cohort_id, leg_id, epoch_id, term_rev, occ_num, scheduled_date,
         period_start, period_end, expected_cents, status)
      SELECT p_tenant_id, c.id, v_leg, v_epoch, v_rev, COALESCE(pg_catalog.max(o.occ_num), 0) + 1, v_date,
             v_ps, v_pe, v_expected, 'invoiced'
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_occ;

      IF v_occ IS NULL THEN
        SELECT o.id
          INTO STRICT v_occ
          FROM public.recurring_occurrences AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.leg_id = v_leg
           AND o.period_start = v_ps
           AND o.period_end = v_pe;
      END IF;
    END IF;

    UPDATE public.recurring_occurrences AS o
       SET status = 'invoiced',
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = v_occ
       AND o.status = 'scheduled';

    SELECT o.term_rev
      INTO v_rev
      FROM public.recurring_occurrences AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.id = v_occ;

    UPDATE public.recurring_invoices AS x
       SET occurrence_id = v_occ,
           term_rev = v_rev,
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;
    inv.occurrence_id := v_occ;
  END IF;

  v_key := pg_catalog.format('inv:%s:%s:%s:disable_auto_advance', v_account, v_live::text, v_invoice);

  IF v_effect = 'payment_failed' THEN
    UPDATE public.recurring_occurrences AS o
       SET status = 'failed',
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id
       AND o.status IN ('scheduled', 'invoiced');

    IF v_due > 0
       AND v_reason IS DISTINCT FROM 'subscription_create'
       AND inv.invoice_status NOT IN ('paid', 'void', 'zero_due', 'reconciliation_needed') THEN
      INSERT INTO public.recurring_provider_ops
        (tenant_id, group_id, cohort_id, cohort_seq, binding_id, provider_account_id, livemode,
         request_kind, idem_key, req_params, req_digest, status, attempts, max_attempts, next_at, unknown_out)
      SELECT p_tenant_id, g.id, c.id, COALESCE(pg_catalog.max(o.cohort_seq), 0) + 1, c.binding_id, v_account, v_live,
             'disable_invoice_auto_advance', v_key,
             pg_catalog.jsonb_build_object('invoice_id', v_invoice),
             pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
               pg_catalog.jsonb_build_object('invoice_id', v_invoice)::text, 'UTF8')), 'hex'),
             'queued', 0, 8, pg_catalog.clock_timestamp(), false
        FROM public.recurring_provider_ops AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.cohort_id = c.id
      ON CONFLICT (tenant_id, idem_key) DO NOTHING
      RETURNING id INTO v_op;

      IF v_op IS NULL THEN
        SELECT o.id
          INTO STRICT v_op
          FROM public.recurring_provider_ops AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.idem_key = v_key;
      END IF;
    END IF;
  ELSIF v_effect = 'voided' THEN
    UPDATE public.recurring_occurrences AS o
       SET status = CASE WHEN v_reason = 'subscription_create' THEN 'not_started' ELSE 'cancelled' END,
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id
       AND o.status IN ('scheduled', 'invoiced', 'failed');
  ELSIF v_effect = 'paid' THEN
    v_paid_at := CASE
      WHEN (v_obj #>> '{status_transitions,paid_at}') ~ '^[0-9]{1,11}$' THEN
        LEAST(v_at, pg_catalog.to_timestamp((v_obj #>> '{status_transitions,paid_at}')::double precision))
      ELSE v_at
    END;

    SELECT CASE pg_catalog.jsonb_typeof(x.value #> '{payment,payment_intent}')
             WHEN 'string' THEN x.value #>> '{payment,payment_intent}'
             WHEN 'object' THEN x.value #>> '{payment,payment_intent,id}'
           END
      INTO v_pi
      FROM pg_catalog.jsonb_array_elements(
             CASE WHEN (p_payments ->> 'id') = v_invoice
                   AND pg_catalog.jsonb_typeof(p_payments #> '{payments,data}') = 'array'
                  THEN p_payments #> '{payments,data}'
                  ELSE '[]'::jsonb END) AS x
     WHERE (x.value ->> 'status') = 'paid'
       AND (x.value #>> '{payment,type}') = 'payment_intent'
     LIMIT 1;

    IF (v_pi ~ '^pi_[A-Za-z0-9]+$') IS NOT TRUE THEN
      RAISE EXCEPTION 'invoice_payment_missing'
        USING ERRCODE = '22023',
              DETAIL = 'A paid invoice is applied with its payments, read from the provider, naming its PaymentIntent.';
    END IF;

    UPDATE public.recurring_invoices AS x
       SET pi_id = v_pi,
           paid_cents = v_paid,
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;

    IF g.donor_id IS NULL THEN
      v_giver := private.recurring_giver(p_tenant_id, g.id, v_obj ->> 'customer');
      g.donor_id := (v_giver ->> 'donor_id')::uuid;
      g.needs_proof := (v_giver ->> 'needs_proof')::boolean;
      v_giver_holds := v_giver -> 'holds';
    ELSE
      -- Before adoption the case's event holds the evidence. After adoption
      -- only an unresolved gift hold carries forward, once per reason.
      WITH "pending"(reason, details) AS (
        SELECT h.reason, h.details
          FROM public.staged_gift_holds AS h
          JOIN public.recurring_invoices AS i
            ON i.tenant_id = h.tenant_id AND i.donation_id = h.donation_id
         WHERE h.tenant_id = p_tenant_id AND i.group_id = g.id
           AND h.resolved_at IS NULL
        UNION ALL
        SELECT h.value ->> 'reason', h.value -> 'details'
          FROM public.recurring_invoice_cases AS k
          JOIN public.recurring_invoices AS i
            ON i.tenant_id = k.tenant_id AND i.id = k.inv_row_id
          JOIN public.stripe_connect_events AS e
            ON e.tenant_id = k.tenant_id AND e.id = k.event_id
         CROSS JOIN pg_catalog.jsonb_array_elements(e.processing_outcome -> 'giver_holds') AS h
         WHERE k.tenant_id = p_tenant_id AND i.group_id = g.id
           AND k.resolved_at IS NULL
      ), "giver_holds" AS (
        SELECT DISTINCT ON (p.reason) p.reason, p.details
          FROM "pending" AS p
         WHERE p.reason IN ('name_mismatch', 'possible_duplicate')
           AND p.details ->> 'donor_id' = g.donor_id::text
           AND (g.needs_proof OR p.details ->> 'needs_proof' IS DISTINCT FROM 'true')
         ORDER BY p.reason, p.details
      )
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(h) ORDER BY h.reason)
        INTO v_giver_holds
        FROM "giver_holds" AS h;
    END IF;

    -- Resolving one gift does not prove the identity behind the commitment.
    IF g.needs_proof AND COALESCE(v_giver_holds, '[]'::jsonb) = '[]'::jsonb THEN
      v_giver_holds := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', CASE WHEN EXISTS (
          SELECT 1
            FROM public.recurring_intake_contacts AS k
            JOIN public.donors AS d ON d.tenant_id = k.tenant_id AND d.id = g.donor_id
           WHERE k.tenant_id = p_tenant_id AND k.group_id = g.id
             AND private.money_entered_name(k.first_name, k.last_name) IS DISTINCT FROM private.money_norm(d.name)
        ) THEN 'name_mismatch' ELSE 'possible_duplicate' END,
        'details', pg_catalog.jsonb_build_object('donor_id', g.donor_id, 'needs_proof', true)));
    END IF;

    SELECT o.term_rev, o.expected_cents, o.period_start, o.period_end
      INTO occ
      FROM public.recurring_occurrences AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id;

    IF occ.term_rev IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'line_id', x.line_id, 'fund_id', x.fund_id, 'missionary_id', x.missionary_id,
               'is_fee_cover', x.is_fee_cover, 'amount', x.amount_cents) ORDER BY x.line_num),
             pg_catalog.sum(x.amount_cents),
             pg_catalog.jsonb_object_agg(x.line_id::text, x.amount_cents)
        INTO v_lines, v_lines_total, v_terms_map
        FROM (
          SELECT DISTINCT ON (t.line_id) t.line_id, t.fund_id, t.missionary_id, t.is_fee_cover, t.amount_cents, r.line_num
            FROM public.recurring_line_terms AS t
            JOIN public.recurring_lines AS r ON r.tenant_id = t.tenant_id AND r.id = t.line_id
           WHERE t.tenant_id = p_tenant_id
             AND t.group_id = g.id
             AND t.term_rev <= occ.term_rev
           ORDER BY t.line_id, t.term_rev DESC
        ) AS x;
    END IF;

    IF pg_catalog.jsonb_typeof(v_obj #> '{lines,data}') = 'array'
       AND (v_obj #> '{lines,has_more}') = 'false'::jsonb THEN
      SELECT pg_catalog.jsonb_object_agg(b.line_id::text, x.value -> 'amount'),
             pg_catalog.sum((x.value ->> 'amount')::numeric)
        INTO v_item_map, v_item_total
        FROM pg_catalog.jsonb_array_elements(v_obj #> '{lines,data}') AS x
        JOIN public.recurring_item_bindings AS b
          ON b.tenant_id = p_tenant_id
         AND b.leg_id = v_leg
         AND b.item_id = x.value #>> '{parent,subscription_item_details,subscription_item}'
       WHERE x.value ->> 'currency' = v_currency
         AND pg_catalog.jsonb_typeof(x.value -> 'amount') = 'number'
         AND x.value ->> 'amount' ~ '^(0|[1-9][0-9]{0,17})$'
         AND (NOT g.cover_fees OR
              COALESCE(x.value #> '{parent,subscription_item_details,proration}', 'false'::jsonb) = 'false'::jsonb)
      HAVING pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_obj #> '{lines,data}');
    END IF;

    -- Bind the fee to this paid event and its frozen revision. Current item
    -- prices can already belong to a later month when staff see the case.
    IF g.cover_fees AND v_currency = pg_catalog.lower(g.currency)
       AND v_item_total = v_paid AND v_due = v_paid THEN
      SELECT pg_catalog.jsonb_build_object(
               'line_id', l.id, 'fund_id', l.fund_id, 'amount_cents', t.value -> 'amount')
        INTO v_fee_cover
        FROM pg_catalog.jsonb_array_elements(v_lines) AS t
        JOIN public.recurring_lines AS l
          ON l.tenant_id = p_tenant_id AND l.group_id = g.id AND l.legal_entity_id = g.legal_entity_id
         AND l.id = (t.value ->> 'line_id')::uuid AND l.is_fee_cover
         AND l.fund_id = (t.value ->> 'fund_id')::uuid
        JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
         AND f.legal_entity_id = g.legal_entity_id AND f.is_reserved_fee_cover AND f.currency = v_currency
       WHERE t.value -> 'is_fee_cover' = 'true'::jsonb
         AND t.value -> 'missionary_id' = 'null'::jsonb
         AND t.value -> 'amount' = v_item_map -> l.id::text
         AND (t.value ->> 'amount')::bigint < v_paid;
    END IF;

    IF v_reason NOT IN ('subscription_create', 'subscription_cycle') OR v_reason IS NULL
       OR inv.occurrence_id IS NULL THEN
      v_mismatch := 'unexpected_period';
    ELSIF v_paid <> occ.expected_cents
       OR (g.cover_fees AND v_fee_cover IS NULL)
       OR v_lines_total IS DISTINCT FROM v_paid
       OR v_currency <> pg_catalog.lower(g.currency)
       OR v_item_map IS DISTINCT FROM v_terms_map THEN
      v_mismatch := 'amount_mismatch';
    END IF;

    IF v_mismatch IS NOT NULL THEN
      -- Close takes FOR UPDATE in fund order. Keep the transition from
      -- payable to collected under the same locks until the case commits.
      PERFORM f.id
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id AND f.legal_entity_id = g.legal_entity_id
         AND EXISTS (
           SELECT FROM public.recurring_lines AS r
            WHERE r.tenant_id = p_tenant_id AND r.group_id = g.id
              AND r.fund_id = f.id AND NOT r.is_fee_cover
         )
       ORDER BY f.id FOR SHARE OF f;

      v_case := private.recurring_case(p_tenant_id, inv.id, p_event, v_mismatch, occ.expected_cents, v_paid, v_currency);
      UPDATE public.recurring_invoices AS x
         SET invoice_status = 'reconciliation_needed',
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = inv.id;
      v_outcome := 'reconciliation';
    ELSE
      v_gift := private.recurring_gift(p_tenant_id, g.id, v_lines, v_paid, v_currency, v_pi, g.donor_id,
        v_ev ->> 'stripe_event_id', v_giver_holds);

      UPDATE public.recurring_invoices AS x
         SET donation_id = (v_gift ->> 'donation_id')::uuid,
             invoice_status = 'paid',
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = inv.id;

      UPDATE public.recurring_occurrences AS o
         SET status = 'paid',
             updated_at = pg_catalog.clock_timestamp()
       WHERE o.tenant_id = p_tenant_id
         AND o.id = inv.occurrence_id;

      IF EXISTS (
        SELECT 1
          FROM public.recurring_provider_ops AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.idem_key = v_key
           AND o.cohort_id = c.id
           AND o.request_kind = 'disable_invoice_auto_advance'
           AND o.status = 'linked' AND NOT o.unknown_out
           AND o.obj_id = v_invoice
           AND o.updated_at < v_paid_at
      ) THEN
        v_case := private.recurring_case(p_tenant_id, inv.id, p_event, 'retry_fired_anyway',
          occ.expected_cents, v_paid, v_currency);
      END IF;
      v_outcome := 'applied';
    END IF;

    -- A report can omit billing dates and leave an expired period on the leg.
    -- Record the money, but only a period still current or later can clear debt.
    v_next := g.commitment_status;
    IF g.commitment_status IN ('pending', 'past_due') AND leg.is_current THEN
      IF g.commitment_status = 'pending' AND leg.p_status IS DISTINCT FROM 'past_due' THEN
        v_next := 'active';
      ELSIF v_paid > 0 AND occ.period_start < occ.period_end
         AND (leg.last_event_at IS NULL OR
              (v_paid_at > leg.last_event_at AND occ.period_end > leg.last_event_at))
         AND (leg.period_start IS NULL OR occ.period_start >= leg.period_start)
         AND (leg.period_end IS NULL OR occ.period_end >= leg.period_end)
         AND NOT EXISTS (
           SELECT 1 FROM public.recurring_invoices AS debt
            WHERE debt.tenant_id = p_tenant_id AND debt.leg_id = v_leg
              AND debt.invoice_status = 'payment_failed'
              AND (debt.period_start IS NULL OR debt.period_start >= occ.period_start)
         ) THEN
        v_next := 'active';
      ELSE
        v_next := 'past_due';
      END IF;
    END IF;
    IF v_next <> g.commitment_status THEN
      UPDATE public.recurring_groups AS x
         SET commitment_status = v_next,
             commitment_revision = x.commitment_revision + 1,
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = g.id;
    END IF;
  END IF;

  RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'group_id', g.id,
    'occurrence_id', inv.occurrence_id,
    'donation_id', v_gift -> 'donation_id',
    'staged_gift_id', v_gift -> 'staged_gift_id',
    'case_id', v_case,
    'disable_op_id', v_op,
    'fee_cover', v_fee_cover,
    'giver_holds', v_giver_holds
  ));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.apply_subscription_state(p_tenant_id uuid, p_event uuid, p_attempt integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ev jsonb;
  v_obj jsonb;
  v_leg uuid;
  g record;
  l record;
  v_at timestamptz;
  v_state text;
  v_terminal boolean;
  v_task uuid;
  v_next text;
  v_ended text;
  v_ps timestamptz;
  v_pe timestamptz;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  v_ev := private.recurring_event_open(p_tenant_id, p_event, p_attempt);
  IF v_ev ? 'replayed' THEN
    RETURN v_ev;
  END IF;

  IF (v_ev ->> 'event_type') NOT IN ('customer.subscription.updated', 'customer.subscription.deleted') THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'ignored_type'));
  END IF;

  v_obj := v_ev -> 'object';
  v_at := (v_ev ->> 'created_at')::timestamptz;

  IF ((v_obj ->> 'object') = 'subscription'
      AND (v_obj ->> 'id') ~ '^sub_[A-Za-z0-9]+$'
      AND (v_obj ->> 'status') IN ('incomplete', 'incomplete_expired', 'trialing', 'active',
                                   'past_due', 'canceled', 'unpaid', 'paused')) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s subscription has no id or no known status.';
  END IF;

  v_state := CASE WHEN (v_ev ->> 'event_type') = 'customer.subscription.deleted' THEN 'canceled'
                  ELSE v_obj ->> 'status' END;
  v_terminal := v_state IN ('canceled', 'unpaid', 'incomplete_expired');

  v_leg := private.recurring_leg(p_tenant_id, v_ev ->> 'account', (v_ev ->> 'livemode')::boolean, v_obj ->> 'id');
  IF v_leg IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'not_recurring'));
  END IF;

  SELECT x.id, x.commitment_status, x.cancel_kind
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant_id
     AND x.id = (
       SELECT y.group_id
         FROM public.recurring_cohorts AS y
         JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
        WHERE z.tenant_id = p_tenant_id
          AND z.id = v_leg)
     FOR NO KEY UPDATE;

  PERFORM 1
     FROM public.recurring_cohorts AS y
     JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
    WHERE z.tenant_id = p_tenant_id
      AND z.id = v_leg
      FOR NO KEY UPDATE OF y;

  SELECT z.id, z.p_status, z.last_event_at, z.period_start, z.period_end
    INTO STRICT l
    FROM public.recurring_execution_legs AS z
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg
     FOR NO KEY UPDATE;

  IF l.last_event_at > v_at
     OR (l.p_status IN ('canceled', 'unpaid', 'incomplete_expired') AND NOT v_terminal) THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
      'outcome', 'stale', 'group_id', g.id, 'status', g.commitment_status, 'p_status', l.p_status));
  END IF;

  v_ps := CASE WHEN (v_obj #>> '{items,data,0,current_period_start}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{items,data,0,current_period_start}')::double precision) END;
  v_pe := CASE WHEN (v_obj #>> '{items,data,0,current_period_end}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{items,data,0,current_period_end}')::double precision) END;

  -- Provider timestamps have second precision. Delivery order cannot settle
  -- conflicting snapshots. A terminal report still ends a live subscription.
  IF l.last_event_at = v_at
     AND (l.p_status IS DISTINCT FROM v_state OR l.period_start <> v_ps OR l.period_end <> v_pe)
     AND (NOT v_terminal OR l.p_status IN ('canceled', 'unpaid', 'incomplete_expired')) THEN
    INSERT INTO public.mission_control_tasks
      (tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind)
    VALUES (p_tenant_id, 'Check conflicting monthly gift updates',
      pg_catalog.format(
        'Stripe reported conflicting updates for subscription %s on account %s in the same second. The stored status is %s and the new report says %s. Verify the current status and billing period in Stripe.',
        v_obj ->> 'id', v_ev ->> 'account', l.p_status, v_state),
      'open', 'high', 'payments', 'recurring_subscription_conflict', 'system')
    RETURNING id INTO v_task;

    INSERT INTO public.mission_control_task_links
      (tenant_id, task_id, record_type, record_id, relationship, metadata)
    VALUES (p_tenant_id, v_task, 'recurring_group', g.id::text, 'recurring_subscription_conflict',
      pg_catalog.jsonb_build_object('event_id', p_event, 'provider_at', v_at,
        'stored_status', l.p_status, 'reported_status', v_state,
        'stored_period_start', l.period_start, 'stored_period_end', l.period_end,
        'reported_period_start', v_ps, 'reported_period_end', v_pe));

    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
      'outcome', 'reconciliation', 'group_id', g.id, 'status', g.commitment_status, 'p_status', l.p_status));
  END IF;

  UPDATE public.recurring_execution_legs AS z
     SET p_status = v_state,
         last_event_at = v_at,
         period_start = COALESCE(v_ps, z.period_start),
         period_end = COALESCE(v_pe, z.period_end),
         updated_at = pg_catalog.clock_timestamp()
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg;

  v_next := g.commitment_status;
  IF v_state = 'active' AND g.commitment_status IN ('pending', 'past_due') THEN
    v_next := 'active';
  -- The same recovery evidence applies when the subscription report arrives last.
  ELSIF v_state = 'past_due' AND g.commitment_status = 'active' AND NOT EXISTS (
    SELECT 1
      FROM public.recurring_invoices AS i
      JOIN public.recurring_invoice_effects AS fx ON fx.tenant_id = i.tenant_id AND fx.inv_row_id = i.id
       AND (fx.provider_account_id, fx.livemode, fx.invoice_id) = (i.provider_account_id, i.livemode, i.invoice_id)
      JOIN public.stripe_connect_events AS e ON e.tenant_id = fx.tenant_id AND e.id = fx.event_id
     WHERE i.tenant_id = p_tenant_id AND i.leg_id = v_leg
       AND i.occurrence_id IS NOT NULL AND i.paid_cents > 0 AND i.period_start < i.period_end
       AND (v_ps IS NULL OR i.period_start >= v_ps)
       AND i.period_end > v_at AND (v_pe IS NULL OR i.period_end >= v_pe)
       AND fx.effect_kind = 'paid' AND fx.provider_at > v_at
       AND CASE WHEN (e.raw_payload #>> '{data,object,status_transitions,paid_at}') ~ '^[0-9]{1,11}$'
                THEN pg_catalog.to_timestamp((e.raw_payload #>> '{data,object,status_transitions,paid_at}')::double precision) > v_at
                ELSE true END
       AND NOT EXISTS (
         SELECT 1 FROM public.recurring_invoices AS debt
          WHERE debt.tenant_id = p_tenant_id AND debt.leg_id = v_leg
            AND debt.invoice_status = 'payment_failed'
            AND (debt.period_start IS NULL OR debt.period_start >= i.period_start)
       )
  ) THEN
    v_next := 'past_due';
  ELSIF v_state = 'incomplete_expired' AND g.commitment_status IN ('pending', 'stop_pending') THEN
    v_next := 'not_started';
    v_ended := 'first_invoice_expired';
  -- An unpaid report records the collection state without confirming a requested stop.
  ELSIF v_state = 'canceled' OR (v_state = 'unpaid' AND g.commitment_status <> 'stop_pending') THEN
    v_ended := CASE
      WHEN g.commitment_status = 'stop_pending' AND g.cancel_kind = 'donor' THEN 'donor_cancelled'
      WHEN g.commitment_status = 'stop_pending' AND g.cancel_kind = 'staff' THEN 'staff_cancelled'
      WHEN v_state = 'unpaid' OR (v_obj #>> '{cancellation_details,reason}') = 'payment_failed' THEN 'provider_unpaid'
      ELSE 'provider_cancelled'
    END;
    v_next := CASE
      WHEN g.commitment_status = 'pending' THEN 'not_started'
      WHEN g.commitment_status IN ('active', 'past_due', 'stop_pending') THEN 'cancelled'
      ELSE g.commitment_status
    END;
  END IF;

  IF v_next <> g.commitment_status THEN
    UPDATE public.recurring_groups AS x
       SET commitment_status = v_next,
           ended_at = CASE WHEN v_next IN ('cancelled', 'not_started')
                           THEN COALESCE(x.ended_at, pg_catalog.clock_timestamp()) ELSE x.ended_at END,
           ended_reason = CASE WHEN v_next IN ('cancelled', 'not_started')
                               THEN COALESCE(x.ended_reason, v_ended) ELSE x.ended_reason END,
           cancel_kind = CASE WHEN v_next = 'cancelled' THEN COALESCE(x.cancel_kind, 'provider') ELSE x.cancel_kind END,
           commitment_revision = x.commitment_revision + 1,
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = g.id;

    IF v_next = 'not_started' THEN
      UPDATE public.recurring_occurrences AS o
         SET status = 'not_started',
             updated_at = pg_catalog.clock_timestamp()
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.status IN ('scheduled', 'invoiced', 'failed');
    ELSIF v_next = 'cancelled' THEN
      UPDATE public.recurring_occurrences AS o
         SET status = 'cancelled',
             updated_at = pg_catalog.clock_timestamp()
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.status = 'scheduled';
    END IF;
  END IF;

  RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'group_id', g.id, 'status', v_next, 'p_status', v_state));
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.adopt_recurring_invoice_case(p_tenant uuid, p_case uuid, p_lines jsonb, p_reason text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ctx tenant_guard.command_context;
  v_reason text;
  g record;
  inv record;
  k record;
  v_line jsonb;
  v_line_id uuid;
  v_seen uuid[];
  v_funds uuid[];
  v_eligible integer;
  v_lines jsonb;
  v_total bigint;
  v_fund uuid;
  v_worker uuid;
  v_fee boolean;
  v_submitted_fee jsonb;
  v_paid_fee jsonb;
  v_cents bigint;
  v_event_name text;
  v_giver_holds jsonb;
  v_gift jsonb;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.use_provider_actions');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select an assignment' USING ERRCODE = '42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.use_provider_actions');
  v_seen := ARRAY[]::uuid[];
  v_funds := ARRAY[]::uuid[];
  v_lines := '[]'::jsonb;
  v_total := 0;

  v_reason := pg_catalog.btrim(p_reason);
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'A reason of 3 to 500 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT x.id, x.donor_id, x.legal_entity_id, x.cover_fees
    INTO g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = (
       SELECT i.group_id
         FROM public.recurring_invoice_cases AS c
         JOIN public.recurring_invoices AS i ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
        WHERE c.tenant_id = p_tenant
          AND c.id = p_case)
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Case unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT i.id, i.pi_id, i.donation_id, i.occurrence_id
    INTO STRICT inv
    FROM public.recurring_invoices AS i
    JOIN public.recurring_invoice_cases AS c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR NO KEY UPDATE OF i;

  SELECT c.id, c.kind, c.event_id, c.paid_cents, c.currency, c.resolved_at, c.res_outcome, c.adopted_id
    INTO STRICT k
    FROM public.recurring_invoice_cases AS c
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR NO KEY UPDATE;

  IF k.res_outcome = 'adopted' THEN
    v_gift := pg_catalog.jsonb_build_object(
      'case_id', k.id,
      'donation_id', k.adopted_id,
      'staged_gift_id', (SELECT s.id FROM public.staged_gifts AS s
                          WHERE s.tenant_id = p_tenant AND s.donation_id = k.adopted_id));

    -- The immutable intake stores destinations and amounts, not recurring
    -- line ids. Compare their multisets, retaining the fee flag and duplicates.
    RETURN (
      SELECT v_gift || CASE
        WHEN pg_catalog.count(*) = pg_catalog.count(DISTINCT s.id)
         AND pg_catalog.jsonb_agg(s.allocation ORDER BY s.allocation) = (
           SELECT pg_catalog.jsonb_agg(r.allocation ORDER BY r.allocation)
             FROM (
               SELECT pg_catalog.jsonb_build_array(d.fund_id, d.missionary_id, d.is_fee_cover, d.amount) AS allocation
                 FROM public.donation_intake_lines AS d
                WHERE d.tenant_id = p_tenant AND d.donation_id = k.adopted_id
             ) AS r)
        THEN pg_catalog.jsonb_build_object('outcome', 'already_adopted')
        ELSE pg_catalog.jsonb_build_object('outcome', 'allocation_conflict', 'recorded_lines', (
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'line_id', (SELECT l.id FROM public.recurring_lines AS l
                         WHERE l.tenant_id = p_tenant AND l.group_id = g.id
                           AND l.fund_id IS NOT DISTINCT FROM d.fund_id
                           AND l.missionary_id IS NOT DISTINCT FROM d.missionary_id
                           AND l.is_fee_cover = d.is_fee_cover
                         ORDER BY l.line_num LIMIT 1),
            'amount_cents', d.amount) ORDER BY d.line_number)
            FROM public.donation_intake_lines AS d
           WHERE d.tenant_id = p_tenant AND d.donation_id = k.adopted_id))
      END
      FROM (
        SELECT l.id,
               pg_catalog.jsonb_build_array(l.fund_id, l.missionary_id, l.is_fee_cover, x.value -> 'amount_cents') AS allocation
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::jsonb END
          ) AS x
          LEFT JOIN public.recurring_lines AS l
            ON l.tenant_id = p_tenant AND l.group_id = g.id
           AND l.id::text = pg_catalog.lower(x.value ->> 'line_id')
      ) AS s
    );
  END IF;

  IF k.resolved_at IS NOT NULL
     OR k.kind NOT IN ('amount_mismatch', 'unexpected_period')
     OR inv.donation_id IS NOT NULL
     OR inv.pi_id IS NULL
     OR k.paid_cents <= 0 THEN
    RAISE EXCEPTION 'Case is unavailable for adoption' USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE = '22023';
  END IF;

  FOR v_line IN SELECT x.value FROM pg_catalog.jsonb_array_elements(p_lines) AS x LOOP
    IF (pg_catalog.jsonb_typeof(v_line) = 'object'
        AND v_line - ARRAY['line_id', 'amount_cents'] = '{}'::jsonb
        AND pg_catalog.jsonb_typeof(v_line -> 'line_id') = 'string'
        AND (v_line ->> 'line_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND pg_catalog.jsonb_typeof(v_line -> 'amount_cents') = 'number'
        AND (v_line ->> 'amount_cents') ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE = '22023';
    END IF;
    v_line_id := (v_line ->> 'line_id')::uuid;
    v_cents := (v_line ->> 'amount_cents')::bigint;
    SELECT l.fund_id, l.missionary_id, l.is_fee_cover
      INTO v_fund, v_worker, v_fee
      FROM public.recurring_lines AS l
     WHERE l.tenant_id = p_tenant
       AND l.group_id = g.id
       AND l.legal_entity_id = g.legal_entity_id
       AND l.id = v_line_id
       FOR SHARE;
    IF NOT FOUND OR v_line_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE = '22023';
    END IF;
    v_seen := pg_catalog.array_append(v_seen, v_line_id);
    IF v_fee THEN
      PERFORM f.id FROM public.funds AS f
       WHERE f.tenant_id = p_tenant AND f.legal_entity_id = g.legal_entity_id
         AND f.id = v_fund AND f.is_reserved_fee_cover AND f.currency = k.currency
       FOR SHARE;
      IF NOT FOUND OR NOT g.cover_fees THEN
        RAISE EXCEPTION 'Fee cover target unavailable' USING ERRCODE = '22023';
      END IF;
      v_submitted_fee := pg_catalog.jsonb_build_object(
        'line_id', v_line_id, 'fund_id', v_fund, 'amount_cents', v_cents);
    ELSIF v_fund IS NOT NULL AND v_fund <> ALL(v_funds) THEN
      v_funds := pg_catalog.array_append(v_funds, v_fund);
    END IF;
    v_total := v_total + v_cents;
    v_lines := v_lines || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'line_id', v_line_id, 'fund_id', v_fund, 'missionary_id', v_worker,
      'is_fee_cover', v_fee, 'amount', v_cents));
  END LOOP;

  IF v_total <> k.paid_cents THEN
    RAISE EXCEPTION 'Allocations must equal the collected amount' USING ERRCODE = '22023';
  END IF;

  -- A closed fund is never a new choice. The stop had to precede closure,
  -- so a payment before that stop is historical even if reported later.
  -- The fund's updated_at alone can move when someone edits its details.
  PERFORM f.id FROM public.funds AS f
   WHERE f.tenant_id = p_tenant AND f.legal_entity_id = g.legal_entity_id
     AND f.id = ANY(v_funds) AND f.currency = k.currency
     AND NOT f.is_reserved_fee_cover
     AND ((f.is_active AND f.public_visibility <> 'hidden')
       OR (NOT f.is_active AND f.fund_kind = 'organization' AND k.kind = 'amount_mismatch' AND EXISTS (
       SELECT FROM public.recurring_invoices AS i
       JOIN public.recurring_groups AS stopped ON stopped.tenant_id = i.tenant_id AND stopped.id = i.group_id
       JOIN public.recurring_invoice_effects AS fx ON fx.tenant_id = i.tenant_id AND fx.inv_row_id = i.id
         AND (fx.provider_account_id, fx.livemode, fx.invoice_id) = (i.provider_account_id, i.livemode, i.invoice_id)
       JOIN (
         SELECT e.tenant_id, e.id,
                e.raw_payload #> '{data,object,lines,data}' AS items,
                e.raw_payload #> '{data,object,lines,has_more}' AS has_more,
                e.raw_payload #>> '{data,object,status_transitions,paid_at}' AS paid_at
           FROM public.stripe_connect_events AS e
       ) AS evidence ON evidence.tenant_id = fx.tenant_id AND evidence.id = fx.event_id
       WHERE i.tenant_id = p_tenant AND i.id = inv.id AND i.group_id = g.id AND i.currency = k.currency
         AND fx.event_id = k.event_id AND fx.effect_kind = 'paid' AND fx.amount_cents = k.paid_cents
         AND stopped.ended_at <= f.updated_at
         AND CASE WHEN evidence.paid_at IS NULL THEN fx.provider_at
                  WHEN evidence.paid_at ~ '^[1-9][0-9]{0,10}$'
                  THEN pg_catalog.to_timestamp(evidence.paid_at::double precision)
             END < pg_catalog.date_trunc('second', stopped.ended_at)
         AND evidence.has_more = 'false'::jsonb
         -- Require a bijection between the complete paid items and the
         -- submitted split, using the destinations sealed for this invoice.
         AND CASE WHEN pg_catalog.jsonb_typeof(evidence.items) = 'array' THEN (
           SELECT pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(evidence.items)
              AND pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_lines)
             FROM pg_catalog.jsonb_array_elements(evidence.items) AS item
             JOIN public.recurring_item_bindings AS b
               ON b.tenant_id = i.tenant_id AND b.leg_id = i.leg_id
              AND b.item_id = item.value #>> '{parent,subscription_item_details,subscription_item}'
             JOIN public.recurring_line_terms AS term
               ON term.tenant_id = i.tenant_id AND term.group_id = i.group_id AND term.line_id = b.line_id
              AND term.term_rev = (
                SELECT pg_catalog.max(t.term_rev)
                  FROM public.recurring_line_terms AS t
                 WHERE t.tenant_id = i.tenant_id AND t.group_id = i.group_id
                   AND t.line_id = b.line_id AND t.term_rev <= i.term_rev
              )
            WHERE item.value ->> 'currency' = k.currency
              AND v_lines @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'line_id', b.line_id, 'fund_id', term.fund_id, 'missionary_id', term.missionary_id,
                'is_fee_cover', term.is_fee_cover, 'amount', item.value -> 'amount'))
         ) END
     )))
   ORDER BY f.id FOR SHARE;
  GET DIAGNOSTICS v_eligible = ROW_COUNT;
  IF v_eligible <> pg_catalog.cardinality(v_funds) THEN
    RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE = '22023';
  END IF;

  SELECT e.stripe_event_id, e.processing_outcome -> 'fee_cover',
         CASE WHEN pg_catalog.jsonb_typeof(e.processing_outcome -> 'giver_holds') = 'array'
              THEN e.processing_outcome -> 'giver_holds' ELSE '[]'::jsonb END
    INTO v_event_name, v_paid_fee, v_giver_holds
    FROM public.stripe_connect_events AS e
   WHERE e.tenant_id = p_tenant
     AND e.id = k.event_id;

  IF g.cover_fees AND (v_submitted_fee IS NULL OR v_submitted_fee IS DISTINCT FROM v_paid_fee) THEN
    RAISE EXCEPTION 'Fee cover must match the verified invoice line' USING ERRCODE = '22023';
  END IF;

  v_gift := private.recurring_gift(p_tenant, g.id, v_lines, k.paid_cents, k.currency, inv.pi_id, g.donor_id,
    v_event_name, COALESCE(v_giver_holds, '[]'::jsonb) || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', 'provider_adoption_review',
      'details', pg_catalog.jsonb_build_object('case_id', k.id, 'event_id', k.event_id))));

  UPDATE public.recurring_invoice_cases AS c
     SET resolved_at = pg_catalog.clock_timestamp(),
         res_outcome = 'adopted',
         res_user_id = ctx.actor_id,
         res_assignment_id = ctx.assignment_id,
         res_reason = v_reason,
         adopted_id = (v_gift ->> 'donation_id')::uuid,
         updated_at = pg_catalog.clock_timestamp()
   WHERE c.tenant_id = p_tenant
     AND c.id = k.id;

  UPDATE public.recurring_invoices AS i
     SET donation_id = (v_gift ->> 'donation_id')::uuid,
         invoice_status = 'paid',
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_tenant
     AND i.id = inv.id;

  UPDATE public.recurring_occurrences AS o
     SET status = 'paid',
         updated_at = pg_catalog.clock_timestamp()
   WHERE o.tenant_id = p_tenant
     AND o.id = inv.occurrence_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant, ctx.actor_id, 'recurring_invoice_case_adopted', 'recurring_invoice_case', k.id::text,
    pg_catalog.jsonb_build_object('donation_id', v_gift -> 'donation_id', 'assignment_id', ctx.assignment_id));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'adopted',
    'case_id', k.id,
    'donation_id', v_gift -> 'donation_id',
    'staged_gift_id', v_gift -> 'staged_gift_id');
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.apply_payment_outcome(
  p_tenant_id uuid,
  p_event_id uuid,
  p_attempt integer
)
RETURNS jsonb
LANGUAGE plpgsql
VOLATILE
PARALLEL UNSAFE
SECURITY DEFINER
SET search_path TO ''
AS $function$
DECLARE
  v_event RECORD;
  v_found BOOLEAN;
  v_account RECORD;
  v_now TIMESTAMPTZ;
  v_result JSONB;
  v_case_id UUID;
  v_task_id UUID;
  abandoned record; proof jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  IF (pg_catalog.current_setting('transaction_isolation') = 'read committed') IS NOT TRUE THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001',
            DETAIL = 'The worker entry runs only at READ COMMITTED.';
  END IF;

  SELECT e.id, e.tenant_id, e.stripe_event_id, e.event_type, e.livemode, e.provider_account_id,
         e.event_created_at, e.raw_payload, e.processing_status, e.process_attempts,
         e.max_attempts, e.lease_expires_at, e.processing_outcome
    INTO v_event
    FROM public.stripe_connect_events AS e
   WHERE e.id = p_event_id
     FOR NO KEY UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment event with this id in the entered tenant.';
  END IF;

  SELECT a.id, a.sync_lease_event_id
    INTO v_account
    FROM public.payment_provider_accounts AS a
   WHERE a.tenant_id = p_tenant_id
     AND a.provider_account_id = v_event.provider_account_id
     AND a.livemode = v_event.livemode
     FOR NO KEY UPDATE;
  v_found := FOUND;

  IF NOT v_found THEN
    RAISE EXCEPTION 'not_found'
      USING ERRCODE = '42501',
            DETAIL = 'No payment provider account for this event in the entered tenant.';
  END IF;

  IF p_attempt IS DISTINCT FROM v_event.process_attempts THEN
    RAISE EXCEPTION 'stale_attempt'
      USING ERRCODE = '55000',
            DETAIL = pg_catalog.format('Attempt %s is not the current attempt %s.', p_attempt, v_event.process_attempts);
  END IF;

  IF (v_event.processing_status = 'processed' OR (v_event.processing_status='dead_letter' AND v_event.processing_outcome->>'outcome'='operation_contradiction'))
     AND (v_event.processing_outcome ->> 'attempt') = p_attempt::TEXT THEN
    RETURN v_event.processing_outcome
      || pg_catalog.jsonb_build_object(
           'replayed', true,
           'event_id', p_event_id,
           'tenant_id', tenant_guard.current_tenant_id()
         );
  END IF;

  v_now := pg_catalog.clock_timestamp();

  IF (v_event.processing_status = 'processing'
      AND v_event.lease_expires_at > v_now
      AND v_account.sync_lease_event_id = p_event_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'lease_lost'
      USING ERRCODE = '55000',
            DETAIL = 'The attempt no longer holds a live event lease and its account''s sync lease.';
  END IF;

  IF v_event.event_type LIKE 'payment_intent.%'
     AND ((v_event.raw_payload #>> '{data,object,payment_details,order_reference}') ~ '^in_[A-Za-z0-9]+$'
          OR EXISTS (
            SELECT 1
              FROM public.recurring_invoices AS ri
             WHERE ri.tenant_id = p_tenant_id
               AND ri.provider_account_id = v_event.provider_account_id
               AND ri.livemode = v_event.livemode
               AND ri.pi_id = v_event.raw_payload #>> '{data,object,id}'
          )) THEN
    v_result := pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'outcome', 'handled_by_invoice',
      'payment_object_id', v_event.raw_payload #>> '{data,object,id}',
      'invoice_id', v_event.raw_payload #>> '{data,object,payment_details,order_reference}'
    ));
    UPDATE public.stripe_connect_events
       SET processing_status = 'processed',
           processed_at = v_now,
           lease_expires_at = NULL,
           processing_outcome = v_result || pg_catalog.jsonb_build_object('attempt', p_attempt),
           updated_at = v_now
     WHERE id = p_event_id;
    UPDATE public.payment_provider_accounts
       SET sync_lease_event_id = NULL,
           sync_lease_expires_at = NULL,
           updated_at = v_now
     WHERE id = v_account.id;
    RETURN v_result
      || pg_catalog.jsonb_build_object(
           'attempt', p_attempt,
           'replayed', false,
           'event_id', p_event_id,
           'tenant_id', tenant_guard.current_tenant_id()
         );
  END IF;

  IF v_event.event_type='payment_intent.succeeded' THEN
    proof:=private.parked_payment_proof(p_tenant_id,p_event_id,v_event.provider_account_id,v_event.livemode);
    IF proof IS NOT NULL AND (proof->>'amount_received')::bigint>0 THEN
      SELECT r.source_donation_id,d.legal_entity_id INTO abandoned FROM public.parked_provider_resolutions r
      JOIN public.donations d ON d.tenant_id=r.tenant_id AND d.id=r.source_donation_id
      JOIN public.donation_saga_outbox o ON o.tenant_id=r.tenant_id AND o.id=r.item_id AND o.request_kind='create_payment'
      WHERE r.tenant_id=p_tenant_id AND r.item_kind='operation' AND r.outcome='abandoned'
        AND r.provider_account_ref=v_event.provider_account_id AND r.livemode=v_event.livemode
        AND ((r.item_id::text=proof#>>'{metadata,asym_operation}' AND r.source_donation_id::text=proof#>>'{metadata,asym_intake}')
          OR r.payment_object_id=proof->>'id')
      LIMIT 1;
      IF FOUND THEN
        SELECT c.id INTO v_case_id FROM public.parked_provider_resolutions r
          JOIN public.payment_event_cases c ON c.tenant_id=r.tenant_id AND c.id=r.item_id AND c.kind='operation_contradiction'
          JOIN public.stripe_connect_events prev ON prev.tenant_id=r.tenant_id AND prev.id=r.evidence_event_id
         WHERE r.tenant_id=p_tenant_id AND r.item_kind='event_case' AND r.outcome='adopted'
           AND r.source_donation_id=abandoned.source_donation_id AND r.payment_object_id=proof->>'id'
           AND r.provider_account_ref=v_event.provider_account_id AND r.livemode=v_event.livemode
           AND prev.raw_payload#>'{data,object,amount_received}'=proof->'amount_received'
           AND prev.raw_payload#>'{data,object,currency}'=proof->'currency';
        IF NOT FOUND THEN
          INSERT INTO public.payment_event_cases(tenant_id,kind,event_id,payment_object_id,donation_id,legal_entity_id)
          VALUES(p_tenant_id,'operation_contradiction',p_event_id,proof->>'id',abandoned.source_donation_id,abandoned.legal_entity_id)
          ON CONFLICT (tenant_id,donation_id) WHERE kind='operation_contradiction' AND resolved_at IS NULL DO NOTHING
          RETURNING id INTO v_case_id;
          IF v_case_id IS NULL THEN
            SELECT c.id INTO STRICT v_case_id FROM public.payment_event_cases c WHERE c.tenant_id=p_tenant_id
             AND c.donation_id=abandoned.source_donation_id AND c.kind='operation_contradiction' AND c.resolved_at IS NULL;
          END IF;
        END IF;
        v_result:=pg_catalog.jsonb_build_object('outcome','operation_contradiction','case_id',v_case_id,'attempt',p_attempt);
        UPDATE public.stripe_connect_events e SET processing_status='dead_letter',dead_letter_at=v_now,lease_expires_at=NULL,
         processing_outcome=v_result,updated_at=v_now WHERE e.tenant_id=p_tenant_id AND e.id=p_event_id;
        UPDATE public.payment_provider_accounts a SET sync_lease_event_id=NULL,sync_lease_expires_at=NULL,updated_at=v_now
         WHERE a.tenant_id=p_tenant_id AND a.id=v_account.id;
        RETURN v_result;
      END IF;
    END IF;
  END IF;

  v_result := tenant_guard.money_apply_payment_event(p_event_id);

  IF (v_result ->> 'outcome') = 'unmatched' THEN
    IF v_event.process_attempts < v_event.max_attempts THEN
      v_now := pg_catalog.clock_timestamp();

      UPDATE public.stripe_connect_events
         SET processing_status = 'failed',
             failed_at = v_now,
             lease_expires_at = NULL,
             next_attempt_at = v_now + pg_catalog.make_interval(secs => 60),
             last_error_code = 'unmatched',
             last_error_message = COALESCE(v_result ->> 'reason', 'unmatched'),
             processing_outcome = v_result || pg_catalog.jsonb_build_object('attempt', p_attempt),
             updated_at = v_now
       WHERE tenant_id = p_tenant_id
         AND id = p_event_id;

      UPDATE public.payment_provider_accounts
         SET sync_lease_event_id = NULL,
             sync_lease_expires_at = NULL,
             updated_at = v_now
       WHERE tenant_id = p_tenant_id
         AND id = v_account.id
         AND sync_lease_event_id = p_event_id;

      RETURN v_result
        || pg_catalog.jsonb_build_object(
             'attempt', p_attempt,
             'replayed', false,
             'event_id', p_event_id,
             'tenant_id', tenant_guard.current_tenant_id()
           );
    END IF;

    INSERT INTO public.payment_event_cases (tenant_id, kind, event_id, payment_object_id)
    VALUES (p_tenant_id, 'unmatched_payment', p_event_id, v_result ->> 'payment_object_id')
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
      p_tenant_id,
      'Unmatched payment parked',
      pg_catalog.format(
        'Payment event %s (Stripe event %s, %s, account %s, livemode %s) on PaymentIntent %s matched no intake or request after attempt %s of %s (%s). Case %s holds it; no money row was changed.',
        p_event_id, v_event.stripe_event_id, v_event.event_type, v_event.provider_account_id,
        v_event.livemode, v_result ->> 'payment_object_id', v_event.process_attempts,
        v_event.max_attempts, v_result ->> 'reason', v_case_id
      ),
      'open',
      'high',
      'payments',
      'payment_unmatched',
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
      p_tenant_id,
      v_task_id,
      'payment_event_case',
      v_case_id::TEXT,
      'payment_event_case_opened',
      pg_catalog.jsonb_build_object(
        'kind', 'unmatched_payment',
        'event_id', p_event_id,
        'payment_object_id', v_result ->> 'payment_object_id',
        'reason', v_result ->> 'reason'
      )
    );

    v_result := pg_catalog.jsonb_build_object(
      'outcome', 'parked',
      'reason', v_result ->> 'reason',
      'effect', v_result ->> 'effect',
      'payment_object_id', v_result ->> 'payment_object_id',
      'case_id', v_case_id,
      'task_id', v_task_id
    );
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE public.stripe_connect_events
     SET processing_status = 'processed',
         processed_at = v_now,
         lease_expires_at = NULL,
         processing_outcome = v_result || pg_catalog.jsonb_build_object('attempt', p_attempt),
         updated_at = v_now
   WHERE id = p_event_id;

  UPDATE public.payment_provider_accounts
     SET sync_lease_event_id = NULL,
         sync_lease_expires_at = NULL,
         updated_at = v_now
   WHERE id = v_account.id;

  RETURN v_result
    || pg_catalog.jsonb_build_object(
         'attempt', p_attempt,
         'replayed', false,
         'event_id', p_event_id,
         'tenant_id', tenant_guard.current_tenant_id()
       );
END;
$function$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
