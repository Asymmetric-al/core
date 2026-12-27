-- AL-3339 / ISM-28. A paid monthly invoice is checked line by line against
-- its commitment's terms, including the fee-cover line. The stored event
-- lists only the provider's first few lines; Stripe pages the rest. A gift
-- with more lines than that (checkout accepts up to 20) always failed the
-- check, so every collection went to reconciliation, and with fees covered
-- the fee could never be verified, so staff could never adopt it either.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to replace a tenant_guard function. issue=AL-3339
--
-- tenant_guard.apply_invoice keeps its signature, owner (tenant_guard),
-- SECURITY DEFINER, empty search path, VOLATILE, PARALLEL UNSAFE and EXECUTE
-- grants. One change in the paid branch: when the event's lines say more
-- exist (has_more true) and the provider read passed as p_payments is the
-- same invoice with a complete line list (has_more false), that list is
-- checked instead. It must pass every existing check: one line per bound
-- item of this leg, the invoice's currency, integer amounts, no proration
-- when fees are covered, a total equal to the amount paid and each line
-- equal to the frozen terms. Every other invoice is checked exactly as
-- before, and any shortfall still holds the invoice for review. The outcome
-- records line_source 'event' or 'provider_read'.
--
-- An invoice already held keeps its case: a paid invoice records one paid
-- effect, and a later delivery is already_recorded.
-- Locks: the function's catalog row only. Wait at most five seconds.
--
-- Read-only check:
-- Check begins
-- SELECT pg_catalog.strpos(pg_catalog.pg_get_functiondef(
--          'tenant_guard.apply_invoice(uuid,uuid,integer,jsonb)'::regprocedure),
--          'provider_read') > 0;
-- Check ends
-- Expected: true.
--
-- Down: rollback_20270311040000_al3339_ism28_invoice_line_pages.sql restores
-- the earlier body. Gifts recorded meanwhile stay recorded; later invoices
-- with more lines than the event lists go to reconciliation again.

BEGIN;
SET LOCAL lock_timeout = '5s';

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
  v_items jsonb;
  v_line_source text;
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

    IF leg.is_current THEN
      PERFORM private.record_recurring_card(p_tenant_id, c.id, p_event, v_paid_at, p_payments -> 'payment_method', true);
    END IF;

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

    -- The event lists only the provider's first few lines. When it says more
    -- exist, the complete list read with the payments stands in for it and
    -- must pass every check below. Anything less stays incomplete.
    v_items := v_obj -> 'lines';
    v_line_source := 'event';
    IF (v_items -> 'has_more') = 'true'::jsonb
       AND (p_payments ->> 'id') = v_invoice
       AND pg_catalog.jsonb_typeof(p_payments #> '{lines,data}') = 'array'
       AND (p_payments #> '{lines,has_more}') = 'false'::jsonb THEN
      v_items := p_payments -> 'lines';
      v_line_source := 'provider_read';
    END IF;

    IF pg_catalog.jsonb_typeof(v_items -> 'data') = 'array'
       AND (v_items -> 'has_more') = 'false'::jsonb THEN
      SELECT pg_catalog.jsonb_object_agg(b.line_id::text, x.value -> 'amount'),
             pg_catalog.sum((x.value ->> 'amount')::numeric)
        INTO v_item_map, v_item_total
        FROM pg_catalog.jsonb_array_elements(v_items -> 'data') AS x
        JOIN public.recurring_item_bindings AS b
          ON b.tenant_id = p_tenant_id
         AND b.leg_id = v_leg
         AND b.item_id = x.value #>> '{parent,subscription_item_details,subscription_item}'
       WHERE x.value ->> 'currency' = v_currency
         AND pg_catalog.jsonb_typeof(x.value -> 'amount') = 'number'
         AND x.value ->> 'amount' ~ '^(0|[1-9][0-9]{0,17})$'
         AND (NOT g.cover_fees OR
              COALESCE(x.value #> '{parent,subscription_item_details,proration}', 'false'::jsonb) = 'false'::jsonb)
      HAVING pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_items -> 'data');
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
    'giver_holds', v_giver_holds,
    'line_source', v_line_source
  ));
END;
$$;


RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
