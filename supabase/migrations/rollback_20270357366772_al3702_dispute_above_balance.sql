-- Rollback of 20270357366772_al3702_dispute_above_balance.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied and after
-- the application that reads gift_disputes.gift_cents is rolled back. It refuses while a
-- dispute has an amount above its gift: the functions before it would count the whole amount
-- against the gift. It also refuses if the upgrade would change any step,
-- including its evidence, dates or split. From functions the migration changed in named
-- places it takes only what it put there, and stops when it doesn't find it.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.gift_disputes IN ACCESS EXCLUSIVE MODE;
LOCK TABLE private.gift_dispute_steps IN ACCESS EXCLUSIVE MODE;
DO $$
DECLARE
  v_dispute public.gift_disputes%ROWTYPE;
  v_prior_tenant TEXT := pg_catalog.current_setting('app.current_tenant_id', TRUE);
BEGIN
  IF EXISTS (SELECT 1 FROM public.gift_disputes AS c WHERE c.gift_cents <> c.amount_cents) THEN
    RAISE EXCEPTION 'a dispute has an amount above its gift; repair forward instead'
      USING ERRCODE = '23514';
  END IF;

  FOR v_dispute IN SELECT * FROM public.gift_disputes LOOP
    PERFORM pg_catalog.set_config('app.current_tenant_id', v_dispute.tenant_id::TEXT, TRUE);
    IF EXISTS (
         SELECT 1 FROM private.gift_dispute_steps AS s
          WHERE s.tenant_id = v_dispute.tenant_id AND s.gift_dispute_id = v_dispute.id
            AND s.gift_cents <> s.amount_cents)
       OR ARRAY(
         SELECT s FROM private.gift_dispute_steps AS s
          WHERE s.tenant_id = v_dispute.tenant_id AND s.gift_dispute_id = v_dispute.id
          ORDER BY s.step)
       IS DISTINCT FROM ARRAY(
         SELECT s FROM private.rebuild_gift_dispute_steps(v_dispute) AS s ORDER BY s.step)
    THEN
      RAISE EXCEPTION 'dispute history cannot be reconstructed exactly; repair forward instead'
        USING ERRCODE = '23514';
    END IF;
  END LOOP;
  PERFORM pg_catalog.set_config('app.current_tenant_id', COALESCE(v_prior_tenant, ''), TRUE);
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts
      FROM (VALUES
      ('private.provider_dispute_days(uuid,text,boolean,text)', 1,
       $old$    SELECT first_day.opened_at, lost.at, won.at,
           CASE WHEN t.gift_dispute_id IS NULL THEN t.called_off_at ELSE called_off.at END$old$,
       $new$    SELECT CASE
             WHEN t.taken_at IS NOT NULL THEN t.taken_at
             WHEN t.disputed_at IS NULL OR t.was_inquiry THEN t.disputed_at
             ELSE LEAST(t.made_at, t.disputed_at)
           END, t.lost_at, t.won_at, t.called_off_at$new$),
      ('private.provider_dispute_days(uuid,text,boolean,text)', 2,
       $old$               pg_catalog.min(m.told_at) FILTER (
                 WHERE m.status IN ('needs_response', 'under_review')) AS first_open,
               pg_catalog.min(m.told_at) FILTER (
                 WHERE m.status IN ('needs_response', 'under_review', 'lost', 'won')) AS disputed_at,
               pg_catalog.array_agg(m.told_at) FILTER (WHERE m.status = 'lost') AS losses,
               pg_catalog.array_agg(m.told_at) FILTER (WHERE m.status = 'won') AS wins,
               pg_catalog.any_value(m.gift_dispute_id) AS gift_dispute_id,$old$,
       $new$               pg_catalog.min(m.told_at) FILTER (
                 WHERE m.status IN ('needs_response', 'under_review', 'lost', 'won')) AS disputed_at,
               pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'lost') AS lost_at,
               pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'won') AS won_at,$new$),
      ('private.provider_dispute_days(uuid,text,boolean,text)', 3,
       $old$                   e.event_created_at AS told_at, e.gift_dispute_id, e.withdrawn_at
              FROM private.provider_dispute_reports AS e
             WHERE e.tenant_id = p_tenant_id
               AND e.dates_dispute$old$,
       $new$                   e.event_created_at AS told_at
              FROM public.stripe_connect_events AS e
             WHERE e.tenant_id = p_tenant_id$new$),
      ('private.provider_dispute_days(uuid,text,boolean,text)', 4,
       $old$      ) AS t
      LEFT JOIN private.gift_dispute_steps AS initial
        ON initial.tenant_id = p_tenant_id AND initial.gift_dispute_id = t.gift_dispute_id
       AND initial.step = 1
     CROSS JOIN LATERAL (
       SELECT CASE WHEN t.gift_dispute_id IS NULL OR initial.kind IN ('lost', 'won')
                   THEN t.disputed_at ELSE COALESCE(t.first_open, t.disputed_at) END AS at
     ) AS dispute
     CROSS JOIN LATERAL (
       SELECT COALESCE(CASE WHEN t.taken_at IS NULL OR initial.kind IS DISTINCT FROM 'opened'
             THEN t.taken_at ELSE (
               SELECT pg_catalog.min(w.taken_at)
                 FROM private.gift_dispute_withdrawals(p_tenant_id, t.gift_dispute_id) AS w
                WHERE w.step = 1 AND w.dates_hold) END,
           CASE
             WHEN initial.after_close THEN initial.happened_at
             WHEN dispute.at IS NULL OR t.was_inquiry THEN dispute.at
             ELSE LEAST(t.made_at, dispute.at)
           END) AS opened_at
     ) AS first_day
      LEFT JOIN LATERAL (
       SELECT private.gift_dispute_called_off_at(s) AS at
         FROM private.gift_dispute_steps AS s
        WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = t.gift_dispute_id
          AND s.kind = 'called_off'
        ORDER BY s.step DESC LIMIT 1
     ) AS called_off ON TRUE
     CROSS JOIN LATERAL (
       SELECT COALESCE((
         SELECT CASE s.kind WHEN 'opened' THEN private.gift_dispute_hold_day(s)
                  ELSE private.gift_dispute_called_off_at(s) END
           FROM private.gift_dispute_steps AS s
          WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = t.gift_dispute_id
            AND s.step > 1 AND s.kind IN ('opened', 'called_off')
          ORDER BY s.step DESC LIMIT 1
       ), first_day.opened_at) AS since
     ) AS hold
     CROSS JOIN LATERAL (
       SELECT COALESCE(pg_catalog.min(d.at) FILTER (
                WHERE t.gift_dispute_id IS NULL OR d.at >= hold.since),
                CASE WHEN t.losses IS NOT NULL THEN hold.since END) AS at
         FROM pg_catalog.unnest(t.losses) AS d(at)
     ) AS lost
     CROSS JOIN LATERAL (
       SELECT COALESCE(pg_catalog.min(d.at) FILTER (
                WHERE t.gift_dispute_id IS NULL OR d.at >= COALESCE(lost.at, hold.since)),
                CASE WHEN t.wins IS NOT NULL THEN COALESCE(lost.at, hold.since) END) AS at
         FROM pg_catalog.unnest(t.wins) AS d(at)
     ) AS won;$old$,
       $new$      ) AS t;$new$),
      ('private.provider_dispute_days(uuid,text,boolean,text)', 5,
       $old$               pg_catalog.min(m.withdrawn_at) AS taken_at$old$,
       $new$               pg_catalog.min((
                 SELECT pg_catalog.min(private.provider_time(b.change -> 'created'))
                   FROM pg_catalog.jsonb_array_elements(
                     CASE WHEN pg_catalog.jsonb_typeof(m.told -> 'balance_transactions') = 'array'
                       THEN m.told -> 'balance_transactions' ELSE '[]'::JSONB END) AS b(change)
                  WHERE pg_catalog.jsonb_typeof(b.change -> 'amount') = 'number'
                    AND b.change ->> 'amount' LIKE '-%')) AS taken_at$new$),
      ('private.accounting_gift_disputes(uuid,uuid,date)', 1,
       $old$h.opened_on,$old$,
       $new$(t.opened_at AT TIME ZONE k.zone)::DATE,$new$),
      ('private.accounting_gift_disputes(uuid,uuid,date)', 2,
       $old$           AND (c.status <> 'closed' OR EXISTS (
                 SELECT 1 FROM private.gift_dispute_steps AS s
                  WHERE s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id
                    AND s.kind = 'called_off'))
           AND (p_from IS NULL OR c.status = 'open'
                OR (c.observed_at AT TIME ZONE z.zone)::DATE >= p_from
                OR (p_from <> 'infinity' AND EXISTS (
                  SELECT 1 FROM private.gift_dispute_date_checks AS q
                   WHERE q.tenant_id = c.tenant_id AND q.gift_dispute_id = c.id)))$old$,
       $new$           AND (p_from IS NULL OR c.status = 'open'
                OR (c.observed_at AT TIME ZONE z.zone)::DATE >= p_from)$new$),
      ('private.accounting_gift_disputes(uuid,uuid,date)', 3,
       $old$  -- A prevention alone held no money. A backdated decision or a late
  -- withdrawal can make a day of the dispute later than observed_at.
  -- OFFSET 0 keeps ordinary older decisions out of the provider lookup.$old$,
       $new$  -- One the provider called off is over, but it held money until then. No day of a
  -- dispute is later than the last message about it that Giving recorded. OFFSET 0 keeps
  -- the planner from asking for the days, which cost much more, before the rest.$new$),
      ('private.accounting_gift_disputes(uuid,uuid,date)', 4,
       $old$     CROSS JOIN LATERAL (
       SELECT (COALESCE((
                SELECT private.gift_dispute_hold_day(s)
                  FROM private.gift_dispute_steps AS s
                 WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = (k.held).id
                   AND s.kind = 'opened' AND s.step > 1
                 ORDER BY s.step DESC LIMIT 1
              ), t.opened_at) AT TIME ZONE k.zone)::DATE AS opened_on
     ) AS h
     WHERE t.opened_at IS NOT NULL
       AND (p_from IS NULL OR (k.held).status = 'open'
            OR (t.changed_at AT TIME ZONE k.zone)::DATE >= p_from);$old$,
       $new$     WHERE t.opened_at IS NOT NULL;$new$),
      ('private.accounting_gift_changes_since(uuid,uuid,date)', 1,
       $old$            WHERE c.opened_on >= p_from
               OR (c.status <> 'open' AND c.last_change_on >= p_from)
         ) OR EXISTS (
           -- The provider can date a withdrawal after it called the hold off. No hold begins
           -- after its end, so the days above don't show that this money moved since.
           SELECT 1
             FROM private.gift_dispute_steps AS s
             JOIN public.gift_disputes AS c
               ON c.tenant_id = s.tenant_id AND c.id = s.gift_dispute_id
             JOIN public.donations AS d
               ON d.tenant_id = c.tenant_id AND d.id = c.donation_id
             LEFT JOIN public.posted_gifts AS g
               ON g.tenant_id = c.tenant_id AND g.donation_id = c.donation_id
            CROSS JOIN LATERAL private.gift_dispute_withdrawals(c.tenant_id, c.id) AS w
            WHERE s.tenant_id = p_tenant_id AND (s.kind = 'called_off' OR s.after_close)
              AND COALESCE(g.legal_entity_id, d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND NOT w.dates_hold
              AND (w.taken_at AT TIME ZONE v_zone)::DATE >= p_from
$old$,
       $new$            WHERE c.opened_on >= p_from
               OR (c.status <> 'open' AND c.last_change_on >= p_from)
$new$),
      ('private.accounting_staged_gifts_left(uuid,uuid,date,uuid[])', 1,
       $old$      SELECT c.gift_cents
        FROM public.gift_disputes AS c
$old$,
       $new$      SELECT c.amount_cents
        FROM public.gift_disputes AS c
$new$),
      ('private.accounting_staged_gifts_left(uuid,uuid,date,uuid[])', 2,
       $old$           -- Giving also finishes stale messages after a plain win. Only a step proves
           -- that it accepted a loss before the win. lost_at has that loss's day, also
           -- when a report that staff settled as already recorded gives it.
           AND EXISTS (
             SELECT 1 FROM private.gift_dispute_steps AS s
              WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = c.id AND s.kind = 'lost')))
$old$,
       $new$           -- Giving also finishes stale messages after a plain win. It must have
           -- accepted a loss before the win. A matching repeat can date that loss.
           AND EXISTS (
             SELECT 1
               FROM public.stripe_connect_events AS l
               JOIN public.stripe_connect_events AS w
                 ON w.tenant_id = l.tenant_id AND w.id = c.last_event_id
              WHERE l.tenant_id = p_tenant_id AND l.provider_account_id = c.provider_account_ref
                AND l.livemode = c.livemode AND l.event_type LIKE 'charge.dispute.%'
                AND l.raw_payload #>> '{data,object,id}' = c.dispute_id
                AND l.raw_payload #>> '{data,object,status}' = 'lost'
                AND l.raw_payload #>> '{data,object,payment_intent}' = c.payment_intent_id
                AND l.raw_payload #>> '{data,object,amount}' = c.amount_cents::TEXT
                AND l.raw_payload #>> '{data,object,currency}' = c.currency
                AND l.processing_status = 'processed' AND l.processing_outcome ->> 'outcome' = 'applied'
             HAVING pg_catalog.bool_or(l.updated_at < w.updated_at AND NOT l.processing_outcome ? 'reconciled_by')
                AND (pg_catalog.min(l.event_created_at) AT TIME ZONE v_zone)::DATE < p_before)))
$new$),
      ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)', 1,
       $old$ IF message->>'settle'='already_recorded' AND e.event_type LIKE 'charge.dispute.%' THEN
   INSERT INTO private.gift_dispute_date_checks(tenant_id,gift_dispute_id)
   SELECT d.tenant_id,d.id FROM public.gift_disputes d
    WHERE d.tenant_id=ctx.tenant_id AND d.provider_account_ref=e.provider_account_id
      AND d.livemode=e.livemode AND d.dispute_id=e.raw_payload#>>'{data,object,id}'
   ON CONFLICT DO NOTHING;
 END IF;
 IF message->>'settle'='already_recorded' AND e.event_type NOT LIKE 'charge.dispute.%' THEN
$old$,
       $new$ IF message->>'settle'='already_recorded' AND e.event_type NOT LIKE 'charge.dispute.%' THEN
$new$),
      ('private.current_receipt_source(uuid,uuid)', 1,
       $old$          SELECT 'dispute' AS reason, d.dispute_id AS reference, d.gift_cents AS amount
$old$,
       $new$          SELECT 'dispute' AS reason, d.dispute_id AS reference, d.amount_cents AS amount
$new$),
      ('private.available_dispute_cents(uuid,uuid,text,text,uuid)', 1,
       $old$ SELECT greatest(0::bigint,m.cents,
   CASE WHEN p_dispute IS NOT NULL AND p_refund IS NULL AND p_attempt IS NULL THEN (
     SELECT c.reserved_cents FROM public.gift_disputes c
     WHERE c.tenant_id=p_tenant AND c.donation_id=p_donation AND c.dispute_id=p_dispute
   ) END) FROM private.dispute_cash_margin(
$old$,
       $new$ SELECT greatest(0::bigint,m.cents) FROM private.dispute_cash_margin(
$new$),
      ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)', 1,
       $old$ -- Another dispute gets what the gift's parts of the disputes leave. A new refund and a
 -- correction get what the provider has left once it keeps the whole of each dispute: more of
 -- the gift can fall on one when an earlier dispute is won or a refund fails. A refund that was
 -- on its way when a dispute got its part keeps its own place.
 CROSS JOIN LATERAL (SELECT p_dispute IS NULL AND NOT coalesce(
     EXISTS(SELECT 1 FROM private.gift_refunds f WHERE f.tenant_id=d.tenant_id AND f.donation_id=d.id
       AND f.refund_id=p_refund AND f.state='pending')
     OR EXISTS(SELECT 1 FROM private.posted_refund_reservations v WHERE v.tenant_id=d.tenant_id AND v.donation_id=d.id
       AND v.refund_id=p_refund AND v.state<>'released')
     OR EXISTS(SELECT 1 FROM public.contribution_refund_attempts ra WHERE ra.tenant_id=d.tenant_id AND ra.donation_id=d.id
       AND ra.provider_reference_id=p_refund AND (ra.state='claimed'
         OR ra.provider_outcome->>'status' IN ('pending','requires_action','local_update_failed')
         -- unposted_refund_cash already counted this payment before its signed confirmation.
         OR (p_attempt IS NULL AND ra.state='finalized' AND ra.provider_outcome->>'status'='succeeded'
           AND NOT EXISTS(SELECT 1 FROM public.posted_gifts g WHERE g.tenant_id=d.tenant_id AND g.donation_id=d.id))
       )),false) AS whole) ask
 CROSS JOIN LATERAL (SELECT sum(CASE WHEN ask.whole THEN c.amount_cents ELSE c.gift_cents END) FILTER(WHERE c.status='lost') AS lost,
     coalesce(sum(CASE WHEN ask.whole AND c.status='open' THEN c.amount_cents ELSE c.reserved_cents END)
       FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute),0) +
$old$,
       $new$ CROSS JOIN LATERAL (SELECT sum(c.amount_cents) FILTER(WHERE c.status='lost') AS lost,
     coalesce(sum(c.reserved_cents) FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute),0) +
$new$),
      ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)', 2,
       $old$        SELECT r.dispute_id,max(greatest(0,least(r.cents,d.amount)-coalesce(CASE
          WHEN ask.whole AND booked.status IN ('open','lost') THEN booked.amount_cents
          WHEN booked.status='lost' THEN booked.gift_cents ELSE booked.reserved_cents END,0))) AS cents
$old$,
       $new$        SELECT r.dispute_id,max(greatest(0,r.cents-coalesce(CASE WHEN booked.status='lost' THEN booked.amount_cents ELSE booked.reserved_cents END,0))) AS cents
$new$),
      ('private.finalize_preposted_gift_effects(uuid,uuid)', 1,
       $old$    IF c.gift_cents > 0 THEN
      PERFORM private.book_gift_effect_entries(
        c.tenant_id, g.id, c.donation_id, c.dispute_id, c.gift_cents, NULL, 'dispute', false
      );
    END IF;
$old$,
       $new$    PERFORM private.book_gift_effect_entries(
      c.tenant_id, g.id, c.donation_id, c.dispute_id, c.amount_cents, NULL, 'dispute', false
    );
$new$),
      ('private.finalize_preposted_gift_effects(uuid,uuid)', 2,
       $old$    disputed_total := disputed_total + c.gift_cents;
$old$,
       $new$    disputed_total := disputed_total + c.amount_cents;
$new$),
      ('private.parked_case_snapshot_evidence(uuid,uuid)', 1,
       $old$sum(CASE WHEN q.status='lost' THEN q.gift_cents ELSE q.reserved_cents END)$old$,
       $new$sum(CASE WHEN q.status='lost' THEN q.amount_cents ELSE q.reserved_cents END)$new$),
      ('private.post_preposted_dispute_loss()', 1,
       $old$   IF c.gift_cents>0 THEN
     PERFORM private.book_gift_effect(c.tenant_id,gift,c.donation_id,c.dispute_id,c.gift_cents,NULL,'dispute',false);
   END IF;
$old$,
       $new$   PERFORM private.book_gift_effect(c.tenant_id,gift,c.donation_id,c.dispute_id,c.amount_cents,NULL,'dispute',false);
$new$),
      ('private.refresh_deferred_payment_attention(uuid,uuid,boolean)', 1,
       $old$  dispute text;
  above_gift boolean;
  dispute_note text;
$old$,
       $new$  dispute text;
  dispute_note text;
$new$),
      ('private.refresh_deferred_payment_attention(uuid,uuid,boolean)', 2,
       $old$    SELECT c.status, c.gift_cents < c.amount_cents INTO dispute, above_gift
$old$,
       $new$    SELECT c.status INTO dispute
$new$),
      ('private.refresh_deferred_payment_attention(uuid,uuid,boolean)', 3,
       $old$    WHEN 'closed' THEN 'Payment dispute closed. Check the gift balance and posting status.'
  END;
  IF above_gift AND dispute IN ('open', 'lost') THEN
    dispute_note := dispute_note || ' The disputed amount was above what was left of the gift.';
  END IF;
  IF reinstated AND private.lost_excess_note(p_tenant, intake) <> '' THEN
    refund_note := refund_note || ' A lost dispute took more than the gift had left, so the payment provider may already have this money.';
  END IF;
$old$,
       $new$    WHEN 'closed' THEN 'Payment dispute closed. Check the gift balance and posting status.'
  END;
$new$),
      ('private.reviewed_open_dispute_events(uuid,uuid)', 1,
       $old$   AND obj->>'currency'=d.currency AND (NOT obj?'livemode' OR obj->'livemode'=to_jsonb(e.livemode))
   AND amount.cents IS NOT NULL
$old$,
       $new$   AND obj->>'currency'=d.currency AND (NOT obj?'livemode' OR obj->'livemode'=to_jsonb(e.livemode))
   AND amount.cents<=d.amount
$new$),
      ('private.settle_returned_staged_gift(uuid,uuid,text,uuid)', 1,
       $old$  SELECT COALESCE(pg_catalog.sum(gd.gift_cents), 0)::bigint,
$old$,
       $new$  SELECT COALESCE(pg_catalog.sum(gd.amount_cents), 0)::bigint,
$new$),
      ('private.stopped_provider_message(uuid,uuid)', 1,
       $old$   ELSIF v_currency<>d.currency THEN cause:='other_currency';
$old$,
       $new$   ELSIF v_currency<>d.currency THEN cause:='other_currency';
   ELSIF v_amount>d.amount THEN cause:='above_gift';
$new$),
      ('private.stopped_provider_message(uuid,uuid)', 2,
       $old$   ELSIF stage IS NULL THEN cause:='payment_not_recorded';
$old$,
       $new$   ELSIF stage IS NULL THEN cause:='payment_not_recorded';
   ELSIF told IN ('open','lost') AND v_amount>private.available_dispute_cents(p_tenant_id,d.id,reference,NULL,NULL) THEN cause:='above_balance';
$new$),
      ('private.posted_change_effect(uuid,uuid,text,jsonb)', 1,
       $old$           SELECT pg_catalog.sum(c.gift_cents)
             FROM public.gift_disputes AS c
$old$,
       $new$           SELECT pg_catalog.sum(c.amount_cents)
             FROM public.gift_disputes AS c
$new$),
      ('public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)', 1,
       $old$      coalesce((SELECT sum(c.gift_cents) FROM public.gift_disputes c
$old$,
       $new$      coalesce((SELECT sum(c.amount_cents) FROM public.gift_disputes c
$new$),
      ('public.posted_gift_effective_lines_for_tenant(uuid,uuid,boolean)', 1,
       $old$ SELECT l.*,coalesce((SELECT sum(c.gift_cents) FROM public.gift_disputes c
$old$,
       $new$ SELECT l.*,coalesce((SELECT sum(c.amount_cents) FROM public.gift_disputes c
$new$),
      ('public.staff_crm_person_record(uuid,integer)', 1,
       $old$                        'amount_cents', x.amount_cents,
                        'gift_cents', x.gift_cents,
                        'reserved_cents', x.reserved_cents,
                        'currency', x.currency
$old$,
       $new$                        'amount_cents', x.amount_cents,
                        'reserved_cents', x.reserved_cents,
                        'currency', x.currency
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 1,
       $old$ provider_id text; provider_status text; next_state text; amount bigint; decision text; prior_state text; from_gift bigint;
$old$,
       $new$ provider_id text; provider_status text; next_state text; amount bigint; decision text; prior_state text;
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 2,
       $old$   ELSIF obj->>'currency' IS DISTINCT FROM intake.currency THEN decision:='needs_review';
$old$,
       $new$   ELSIF obj->>'currency' IS DISTINCT FROM intake.currency OR amount>intake.amount THEN decision:='needs_review';
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 3,
       $old$     ELSE
       -- The provider takes the whole amount. Only what is left of the gift can fall on it,
       -- and what this dispute itself reserves is left for it.
       IF next_state='open' AND prior_state='closed' AND EXISTS (
         SELECT 1 FROM public.stripe_connect_events prev
          WHERE prev.tenant_id=p_tenant_id AND prev.id=c.last_event_id
            AND prev.raw_payload#>>'{data,object,status}'='warning_closed') THEN
         prior_state:='warning_closed';
       END IF;
       from_gift:=c.gift_cents;
       IF c.id IS NULL OR next_state IN ('open','lost') THEN
         from_gift:=least(amount,coalesce(private.available_dispute_cents(p_tenant_id,intake.id,provider_id,NULL,NULL),0));
       END IF;
       IF c.id IS NULL THEN
         INSERT INTO public.gift_disputes(tenant_id,donation_id,provider_account_ref,livemode,payment_intent_id,dispute_id,amount_cents,gift_cents,currency,status,last_event_id,observed_at)
         VALUES(p_tenant_id,intake.id,e.provider_account_id,e.livemode,obj->>'payment_intent',provider_id,amount,from_gift,intake.currency,next_state,p_event_id,e.event_created_at)
         RETURNING * INTO c;
       ELSE
         UPDATE public.gift_disputes d SET status=next_state,gift_cents=from_gift,last_event_id=p_event_id,observed_at=greatest(c.observed_at,e.event_created_at)
$old$,
       $new$     ELSIF next_state IN ('open','lost') AND amount>private.available_dispute_cents(p_tenant_id,intake.id,provider_id,NULL,NULL) THEN
       decision:='needs_review';
     ELSE
       IF c.id IS NULL THEN
         INSERT INTO public.gift_disputes(tenant_id,donation_id,provider_account_ref,livemode,payment_intent_id,dispute_id,amount_cents,currency,status,last_event_id,observed_at)
         VALUES(p_tenant_id,intake.id,e.provider_account_id,e.livemode,obj->>'payment_intent',provider_id,amount,intake.currency,next_state,p_event_id,e.event_created_at)
         RETURNING * INTO c;
       ELSE
         UPDATE public.gift_disputes d SET status=next_state,last_event_id=p_event_id,observed_at=greatest(c.observed_at,e.event_created_at)
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 4,
       $old$         IF c.gift_cents>0 THEN
           PERFORM private.book_gift_effect(p_tenant_id,gift,intake.id,provider_id,c.gift_cents,NULL,'dispute',next_state='won');
         END IF;
$old$,
       $new$         PERFORM private.book_gift_effect(p_tenant_id,gift,intake.id,provider_id,amount,NULL,'dispute',next_state='won');
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 5,
       $old$ IF decision='applied' THEN
   -- The event now has its durable application timestamp. Only a transition
   -- writes a step, even when a repeat advanced last_event_id.
   IF c.last_event_id=p_event_id AND c.status IS DISTINCT FROM prior_state THEN
     PERFORM private.record_gift_dispute_step(c,gift,prior_state,e.event_created_at);
   END IF;
   -- The accepted case now owns this exposure. Finish only older, verified
$old$,
       $new$ IF decision='applied' THEN
   -- The accepted case now owns this exposure. Finish only older, verified
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 6,
       $old$   UPDATE public.mission_control_tasks t SET description=CASE WHEN private.dispute_excess_note(c) IS NOT NULL
     THEN pg_catalog.format('Payment dispute %s (%s).',c.status,pg_catalog.upper(c.currency))
     ELSE pg_catalog.format(
     'Payment dispute %s. Disputed amount %s minor units (%s). Reserved %s minor units.',
     c.status,pg_catalog.to_char(c.amount_cents,'FM999,999,999,999,990'),pg_catalog.upper(c.currency),
     pg_catalog.to_char(c.reserved_cents,'FM999,999,999,999,990')) END
$old$,
       $new$   UPDATE public.mission_control_tasks t SET description=pg_catalog.format(
     'Payment dispute %s. Disputed amount %s minor units (%s). Reserved %s minor units.',
     c.status,pg_catalog.to_char(c.amount_cents,'FM999,999,999,999,990'),pg_catalog.upper(c.currency),
     pg_catalog.to_char(c.reserved_cents,'FM999,999,999,999,990'))
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 7,
       $old$        WHERE s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);
   -- A task can be about a refund of the same gift too. It names the excess all the same.
   UPDATE public.mission_control_tasks t SET description=private.with_dispute_excess(t.description,p_tenant_id,intake.id)
    WHERE t.tenant_id=p_tenant_id AND t.id=task
      AND t.description IS DISTINCT FROM private.with_dispute_excess(t.description,p_tenant_id,intake.id);
$old$,
       $new$        WHERE s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 8,
       $old$       AND (NOT reviewed.is_lost OR c.status IN ('lost','won'));
   END IF;
   -- Include reconciled messages, out-of-order observations and withdrawal
   -- evidence, even if the current report made no transition.
   IF (c.status<>'warning' AND FOUND) OR e.event_created_at<c.observed_at
      OR obj->'balance_transactions'<>'[]'::jsonb THEN
     INSERT INTO private.gift_dispute_date_checks(tenant_id,gift_dispute_id)
     VALUES(p_tenant_id,c.id) ON CONFLICT DO NOTHING;
   END IF;
$old$,
       $new$       AND (NOT reviewed.is_lost OR c.status IN ('lost','won'));
   END IF;
$new$),
      ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)', 1,
       $old$     'Confirmed refunds of %s minor units and reinstated %s minor units after refund failure. Review the gift balance and posting status.',
     observed+reinstated_cents,reinstated_cents)||private.lost_excess_note(p_tenant_id,intake)
$old$,
       $new$     'Confirmed refunds of %s minor units and reinstated %s minor units after refund failure. Review the gift balance and posting status.',
     observed+reinstated_cents,reinstated_cents)
$new$),
      ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)', 2,
       $old$          ELSE 'Confirmed refund of %s minor units. Review the gift balance and posting status.' END,
     abs(observed))||CASE WHEN observed<0 THEN private.lost_excess_note(p_tenant_id,intake) ELSE '' END
$old$,
       $new$          ELSE 'Confirmed refund of %s minor units. Review the gift balance and posting status.' END,
     abs(observed))
$new$),
      ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)', 1,
       $old$sum(CASE WHEN q.status='lost' THEN q.gift_cents ELSE q.reserved_cents END)$old$,
       $new$sum(CASE WHEN q.status='lost' THEN q.amount_cents ELSE q.reserved_cents END)$new$)
      ) AS v(target, place, old_text, new_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.old_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.old_texts[v_place], ''))
         <> pg_catalog.length(change.old_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.old_texts[v_place], change.new_texts[v_place]);
    END LOOP;

    IF starts_with(change.target, 'tenant_guard.') THEN
      SET LOCAL ROLE tenant_guard;
    END IF;

    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP VIEW private.effective_gift_dispute_steps;
DROP VIEW private.provider_dispute_reports;
DROP FUNCTION private.rebuild_gift_dispute_steps(public.gift_disputes);
DROP FUNCTION private.gift_dispute_opening_shares(public.gift_disputes, UUID, public.stripe_connect_events);
DROP FUNCTION private.gift_dispute_hold_day(private.gift_dispute_steps);
DROP FUNCTION private.gift_dispute_withdrawals(UUID, UUID);
DROP FUNCTION private.gift_dispute_called_off_at(private.gift_dispute_steps);
DROP TABLE private.gift_dispute_steps;
DROP TABLE private.gift_dispute_date_checks;
DROP FUNCTION
  private.gift_dispute_step_complete(),
  private.record_gift_dispute_step(public.gift_disputes, UUID, TEXT, TIMESTAMPTZ),
  private.gift_dispute_first_day(public.gift_disputes),
  private.gift_dispute_entry_shares(UUID, UUID, TEXT, TEXT),
  private.with_dispute_excess(TEXT, UUID, UUID),
  private.dispute_excess_note(public.gift_disputes),
  private.lost_excess_note(UUID, UUID),
  private.minor_units_text(BIGINT, TEXT);

ALTER TABLE public.gift_disputes
  DROP CONSTRAINT gift_disputes_tenant_id_id_key,
  DROP CONSTRAINT gift_disputes_gift_cents_check,
  ALTER COLUMN reserved_cents SET EXPRESSION AS (
    CASE WHEN status = 'open' THEN amount_cents ELSE 0 END);
ALTER TABLE public.gift_disputes DROP COLUMN gift_cents;
COMMENT ON COLUMN public.gift_disputes.amount_cents IS NULL;
COMMENT ON COLUMN public.gift_disputes.reserved_cents IS NULL;

DELETE FROM public.field_policies
 WHERE tenant_id IS NULL
   AND record_type = 'gift_disputes'
   AND field_key = 'gift_cents';

NOTIFY pgrst, 'reload schema';
COMMIT;
