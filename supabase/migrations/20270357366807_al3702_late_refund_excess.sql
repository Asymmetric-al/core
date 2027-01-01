-- LOCK-REVIEWED: issue=AL-3702 The upgrade books entries on public.posted_gift_entries and rows on public.gift_receipt_facts only for a gift with a lost dispute that took more than the gift had and that has money again since. Migration 20270357366772 made that state possible, so there are none or a handful, each found from its lost dispute. The rest of the file replaces function and view definitions and adds one nullable column to a small table.
-- AL-3702 money that comes back to a gift after a lost dispute took more than the gift had.
--
-- A donor gives 100 and gets a refund of 35. The bank takes the whole 100 in a dispute. The
-- gift had 65 left, so the dispute took 65 from it and 35 stayed above the gift. Then the
-- refund fails. Its 35 came back to the gift, and nobody had it: the bank kept the 100. The
-- gift, the receipt, the donor's statement, the Fund and an opening of the books all said 35.
--
-- 1. private.take_lost_excess(...) lets a lost dispute take what it could not take before. It
--    runs in the transaction that gives money back to a gift: a refund fails, or another
--    dispute is won or called off. It takes the smaller of the excess and what the gift has
--    free, by the rule of the loss itself, private.available_dispute_cents(...). Money that a
--    pending refund or an open dispute holds stays where it is. The oldest report goes first.
-- 2. A refund request that was refused or stopped also frees money that it held. A trigger on
--    the request asks the same function, after the trigger that locks the gift.
--    A refund message that Giving refused holds its amount too, while the gift isn't posted.
--    private.unposted_refund_cash(...) no longer counts it once that refund has failed, as for
--    a posted gift. Otherwise the message ends when its refund is recorded, and
--    private.apply_refund_evidence(...) asks the same function then.
-- 3. Each take is a step 'lost_more' in private.gift_dispute_steps. returned_by names what gave
--    the money back. gift_cents and line_shares are the totals after the step. The entries on
--    the gift are of kind dispute_reversal with the key dispute/step/line; the first loss
--    keeps the key dispute/line. A win gives back every entry of the dispute.
-- 4. The day of a take is the day the money came back, never before the day of the loss. An
--    opening of the books between the two days is as it was. When another dispute gave the
--    money back, the day is that of the step that did, also after that dispute opens again.
-- 5. A gift that isn't posted has no entries. Its dispute gets the larger share. Posting writes
--    the loss and each later take as entries of their own, with their own days, as if the
--    gift had been posted before. A gift with nothing left closes again.
-- 6. The tasks say what the dispute took. An excess that is gone is no longer in their text,
--    and an open task that said the money may be with the provider says that it was taken.
-- 7. private.online_gift_payment(...) no longer refuses a correction that lowers a gift, or
--    one that leaves the amount as it is. A correction upward keeps its limit.
-- 8. The account of a missionary counts each take as a change of its own, on its own day.
--    private.gift_change_source(...) tells it from the first loss (AL-1144).
-- 9. The revision of a gift counts each take too. A form or an approval from before the take is
--    refused, so it can't put back money that the dispute has taken since. The view has the
--    rule of private.gift_change_source(...) in its own words, because a view checks EXECUTE
--    on a function for each role that reads it.
-- 10. Upgrade. A gift that is already in this state is brought to the same end, with the refund
--    or dispute that gave the money back and its day. When the records don't name one, the
--    step says 'upgrade' and has the time of the upgrade. That is so for a refund request of
--    staff. This changes reports of past days, from the day the money came back. A gift whose
--    dispute was won before the upgrade is right today and isn't touched: its history of steps
--    can't be rewritten, so the days between the return and the win keep the higher amount.
--
-- Not here: a correction to 0. Staff still can't enter it, and with 1 they no longer need it.
--
-- Locks. The function runs under the locks its callers hold: the receipts, the intake, the
-- staged gift. It then takes the lost disputes and the gift, as the reducer of a dispute does.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at ADD COLUMN
-- returned_by with SQLSTATE 42701 (duplicate_column) and changes nothing. Whether the file has
-- committed: SELECT to_regprocedure('private.take_lost_excess(uuid,uuid,text,uuid,bigint)') IS NOT NULL;
-- Down: rollback_20270357366807_al3702_late_refund_excess.sql, which refuses while a dispute
-- has taken money that came back later.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.gift_dispute_steps
  ADD COLUMN returned_by TEXT,
  DROP CONSTRAINT gift_dispute_steps_kind_check,
  ADD CONSTRAINT gift_dispute_steps_kind_check
    CHECK (kind IN ('opened', 'lost', 'lost_more', 'won', 'won_after_loss', 'called_off')),
  ADD CONSTRAINT gift_dispute_steps_returned_by_check
    CHECK ((kind = 'lost_more') = (returned_by IS NOT NULL));

COMMENT ON COLUMN private.gift_dispute_steps.returned_by IS
  'Of a lost_more step, what gave the money back to the gift: the provider''s id of the refund or of the other dispute, Giving''s id of the refund request, or upgrade when the records name none.';
COMMENT ON COLUMN private.gift_dispute_steps.event_id IS
  'The signed message that Giving applied. Of a lost_more step the message that gave the money back, or the last one of the dispute when no message did.';
COMMENT ON COLUMN public.gift_disputes.gift_cents IS
  'How much of amount_cents falls on the gift. The rest was above what was left of it then. Worked out when the dispute is first recorded, becomes open or is lost. After the loss it grows when money comes back to the gift (AL-3702).';

CREATE OR REPLACE FUNCTION private.gift_dispute_entry_shares(
  p_tenant_id UUID, p_gift_id UUID, p_dispute_id TEXT, p_kind TEXT)
RETURNS JSONB
LANGUAGE SQL
STABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(pg_catalog.jsonb_object_agg(t.line_id, t.cents), '{}'::JSONB)
    FROM (
      SELECT e.posted_gift_line_id AS line_id,
             pg_catalog.abs(pg_catalog.sum(e.amount_delta_cents)) AS cents
        FROM public.posted_gift_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.posted_gift_id = p_gift_id
         AND CASE p_kind
               WHEN 'lost' THEN e.entry_kind = 'dispute_reversal'
                 AND e.source_key = p_dispute_id || '/' || e.posted_gift_line_id::TEXT
               WHEN 'won_after_loss' THEN e.entry_kind = 'dispute_reinstatement'
                 AND pg_catalog.split_part(e.source_key, '/', 1) = p_dispute_id
             END
       GROUP BY e.posted_gift_line_id
    ) AS t;
$function$;

CREATE FUNCTION private.gift_dispute_late_shares(
  p_tenant_id UUID, p_gift_id UUID, p_dispute_id TEXT, p_step INTEGER)
RETURNS JSONB
LANGUAGE SQL
STABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(pg_catalog.jsonb_object_agg(t.line_id, t.cents), '{}'::JSONB)
    FROM (
      SELECT e.posted_gift_line_id AS line_id, -pg_catalog.sum(e.amount_delta_cents) AS cents
        FROM public.posted_gift_entries AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.posted_gift_id = p_gift_id
         AND e.entry_kind = 'dispute_reversal'
         AND pg_catalog.split_part(e.source_key, '/', 1) = p_dispute_id
         AND CASE WHEN pg_catalog.split_part(e.source_key, '/', 3) = '' THEN TRUE
                  ELSE pg_catalog.split_part(e.source_key, '/', 2)::INTEGER <= p_step END
       GROUP BY e.posted_gift_line_id
    ) AS t;
$function$;
COMMENT ON FUNCTION private.gift_dispute_late_shares(UUID, UUID, TEXT, INTEGER) IS
  'What a lost dispute had taken from each line of the gift after one of its lost_more steps (AL-3702).';
REVOKE ALL ON FUNCTION private.gift_dispute_late_shares(UUID, UUID, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.gift_dispute_late_shares(UUID, UUID, TEXT, INTEGER) TO tenant_guard;

CREATE FUNCTION private.gift_dispute_late_day(p_step private.gift_dispute_steps)
RETURNS TIMESTAMPTZ
LANGUAGE SQL
STABLE
SET search_path = ''
AS $function$
  -- The entry of a failed refund is never dated after Giving wrote it, so this isn't either.
  SELECT GREATEST(t.lost_at, COALESCE(
           (SELECT LEAST(p_step.recorded_at, private.gift_refund_failed_at(r))
              FROM private.gift_refunds AS r
             WHERE r.tenant_id = c.tenant_id AND r.donation_id = c.donation_id
               AND r.refund_id = p_step.returned_by),
           (SELECT CASE o.kind WHEN 'called_off' THEN private.gift_dispute_called_off_at(o)
                     ELSE d.changed_at END
              FROM public.gift_disputes AS w
              JOIN private.gift_dispute_steps AS o
                ON o.tenant_id = w.tenant_id AND o.gift_dispute_id = w.id
             CROSS JOIN LATERAL private.gift_dispute_days(w) AS d
             WHERE w.tenant_id = c.tenant_id AND w.donation_id = c.donation_id
               AND w.dispute_id = p_step.returned_by
               AND o.event_id = p_step.event_id
               AND o.kind IN ('called_off', 'won', 'won_after_loss')
             ORDER BY o.step DESC
             LIMIT 1),
           p_step.happened_at))
    FROM public.gift_disputes AS c
   CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
   WHERE c.tenant_id = p_step.tenant_id
     AND c.id = p_step.gift_dispute_id;
$function$;
COMMENT ON FUNCTION private.gift_dispute_late_day(private.gift_dispute_steps) IS
  'The day of a lost_more step: when the money came back to the gift, never before the loss (AL-3702).';
REVOKE ALL ON FUNCTION private.gift_dispute_late_day(private.gift_dispute_steps)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.book_lost_dispute_entries(p_dispute public.gift_disputes, p_gift_id UUID)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_part RECORD;
BEGIN
  FOR v_part IN
    WITH late AS (
      SELECT s.step, s.gift_cents - before.gift_cents AS cents
        FROM private.gift_dispute_steps AS s
        JOIN private.gift_dispute_steps AS before
          ON before.tenant_id = s.tenant_id AND before.gift_dispute_id = s.gift_dispute_id
         AND before.step = s.step - 1
       WHERE s.tenant_id = p_dispute.tenant_id
         AND s.gift_dispute_id = p_dispute.id
         AND s.kind = 'lost_more'
    )
    SELECT 0 AS step, p_dispute.dispute_id AS source,
           p_dispute.gift_cents - COALESCE((SELECT pg_catalog.sum(l.cents) FROM late AS l), 0)::BIGINT AS cents
    UNION ALL
    SELECT l.step, p_dispute.dispute_id || '/' || l.step::TEXT, l.cents FROM late AS l
     ORDER BY 1
  LOOP
    CONTINUE WHEN v_part.cents = 0;
    PERFORM private.book_gift_effect_entries(
      p_dispute.tenant_id, p_gift_id, p_dispute.donation_id, v_part.source, v_part.cents,
      NULL, 'dispute', FALSE);
  END LOOP;
END;
$function$;
COMMENT ON FUNCTION private.book_lost_dispute_entries(public.gift_disputes, UUID) IS
  'Writes what a lost dispute took from a gift that is being posted: the loss, and each later take with its own step and so its own day (AL-3702).';
REVOKE ALL ON FUNCTION private.book_lost_dispute_entries(public.gift_disputes, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.book_lost_dispute_entries(public.gift_disputes, UUID) TO tenant_guard;

CREATE FUNCTION private.excess_still_note(p_tenant_id UUID, p_donation_id UUID)
RETURNS TEXT
LANGUAGE SQL
STABLE
SET search_path = ''
AS $function$
  SELECT COALESCE((
    SELECT pg_catalog.format(
             ' The provider still has %s more than the gift gave.',
             private.minor_units_text(
               pg_catalog.sum(c.amount_cents - c.gift_cents)::BIGINT, pg_catalog.min(c.currency)))
      FROM public.gift_disputes AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.donation_id = p_donation_id
       AND c.status = 'lost'
    HAVING pg_catalog.sum(c.amount_cents - c.gift_cents) > 0
  ), '');
$function$;
COMMENT ON FUNCTION private.excess_still_note(UUID, UUID) IS
  'What the provider still has above the gift after a lost dispute took money that came back. Empty when there is none (AL-3702).';
REVOKE ALL ON FUNCTION private.excess_still_note(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.excess_still_note(UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.late_excess_note(p_tenant_id UUID, p_donation_id UUID, p_event_id UUID)
RETURNS TEXT
LANGUAGE SQL
STABLE
SET search_path = ''
AS $function$
  SELECT COALESCE((
    SELECT pg_catalog.format(
             ' A lost dispute took %s of it, because the payment provider had taken more than the gift had left.',
             private.minor_units_text(
               pg_catalog.sum(s.gift_cents - before.gift_cents)::BIGINT, pg_catalog.min(c.currency)))
           || private.excess_still_note(p_tenant_id, p_donation_id)
      FROM public.gift_disputes AS c
      JOIN private.gift_dispute_steps AS s
        ON s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id
      JOIN private.gift_dispute_steps AS before
        ON before.tenant_id = s.tenant_id AND before.gift_dispute_id = s.gift_dispute_id
       AND before.step = s.step - 1
     WHERE c.tenant_id = p_tenant_id
       AND c.donation_id = p_donation_id
       AND s.kind = 'lost_more'
       AND s.event_id = p_event_id
    HAVING pg_catalog.count(*) > 0
  ), private.lost_excess_note(p_tenant_id, p_donation_id));
$function$;
COMMENT ON FUNCTION private.late_excess_note(UUID, UUID, UUID) IS
  'What a lost dispute took of the money that this message gave back. Without that, what private.lost_excess_note says (AL-3702).';
REVOKE ALL ON FUNCTION private.late_excess_note(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.late_excess_note(UUID, UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.take_lost_excess(
  p_tenant_id UUID, p_donation_id UUID, p_returned_by TEXT, p_event_id UUID, p_limit BIGINT)
RETURNS BIGINT
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_dispute public.gift_disputes%ROWTYPE;
  v_gift_id UUID;
  v_step INTEGER;
  v_cents BIGINT;
  v_taken BIGINT := 0;
  v_waiting CONSTANT TEXT := ' A lost dispute took [0-9.,]+( minor units)? more than the gift had left[.] The payment provider may already have the reinstated money[.]';
  v_still CONSTANT TEXT := ' The provider still has [0-9.,]+( minor units)? more than the gift gave[.]';
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', TRUE) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  FOR v_dispute IN
    SELECT c.*
      FROM public.gift_disputes AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.donation_id = p_donation_id
       AND c.status = 'lost'
       AND c.gift_cents < c.amount_cents
     ORDER BY c.observed_at, c.id
       FOR UPDATE
  LOOP
    v_cents := LEAST(
      v_dispute.amount_cents - v_dispute.gift_cents,
      p_limit - v_taken,
      COALESCE(private.available_dispute_cents(
        p_tenant_id, p_donation_id, v_dispute.dispute_id, NULL, NULL), 0));
    CONTINUE WHEN v_cents <= 0;

    SELECT g.id INTO v_gift_id
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.donation_id = p_donation_id;

    SELECT pg_catalog.max(s.step) + 1 INTO STRICT v_step
      FROM private.gift_dispute_steps AS s
     WHERE s.tenant_id = p_tenant_id
       AND s.gift_dispute_id = v_dispute.id;

    UPDATE public.gift_disputes AS c
       SET gift_cents = c.gift_cents + v_cents
     WHERE c.tenant_id = p_tenant_id
       AND c.id = v_dispute.id
    RETURNING c.* INTO STRICT v_dispute;

    IF v_gift_id IS NOT NULL THEN
      PERFORM private.book_gift_effect(
        p_tenant_id, v_gift_id, p_donation_id, v_dispute.dispute_id || '/' || v_step::TEXT,
        v_cents, NULL, 'dispute', FALSE);
    END IF;

    INSERT INTO private.gift_dispute_steps (
      tenant_id, gift_dispute_id, step, kind, amount_cents, gift_cents, line_shares, event_id,
      happened_at, recorded_at, returned_by)
    VALUES (
      p_tenant_id, v_dispute.id, v_step, 'lost_more', v_dispute.amount_cents, v_dispute.gift_cents,
      CASE WHEN v_gift_id IS NOT NULL THEN private.gift_dispute_late_shares(
        p_tenant_id, v_gift_id, v_dispute.dispute_id, v_step) END,
      COALESCE(p_event_id, v_dispute.last_event_id),
      COALESCE((
        SELECT e.event_created_at FROM public.stripe_connect_events AS e
         WHERE e.tenant_id = p_tenant_id AND e.id = p_event_id), pg_catalog.clock_timestamp()),
      pg_catalog.clock_timestamp(), p_returned_by);

    v_taken := v_taken + v_cents;
  END LOOP;

  IF v_taken = 0 THEN
    RETURN 0;
  END IF;

  IF v_gift_id IS NULL THEN
    PERFORM private.settle_returned_staged_gift(p_tenant_id, p_donation_id, 'dispute_lost');
  END IF;

  -- Only a text that names an excess changes. Once the whole dispute falls on the gift, its
  -- own task reads like that of any other dispute.
  UPDATE public.mission_control_tasks AS t
     SET description = CASE WHEN n.excess
           THEN private.with_dispute_excess(n.description, p_tenant_id, p_donation_id)
           ELSE n.description END
    FROM public.mission_control_task_links AS l
    JOIN public.mission_control_tasks AS old ON old.tenant_id = l.tenant_id AND old.id = l.task_id
   CROSS JOIN LATERAL (
     SELECT old.description ~ ' disputed, [0-9.,]+( minor units)? of it from this gift[.]' AS excess,
            old.description ~ (v_waiting || '|' || v_still) AS waiting,
            pg_catalog.regexp_replace(
              pg_catalog.regexp_replace(old.description, v_still, '', 'g'), v_waiting,
              ' A lost dispute has since taken money that came back to this gift, because the payment provider had taken more than the gift had left.',
              'g')
            || CASE WHEN old.description ~ (v_waiting || '|' || v_still)
                 THEN private.excess_still_note(p_tenant_id, p_donation_id) ELSE '' END AS description
   ) AS n
   WHERE l.tenant_id = p_tenant_id
     AND l.record_type = 'donation'
     AND l.record_id = p_donation_id::TEXT
     AND t.tenant_id = l.tenant_id
     AND t.id = l.task_id
     AND t.source_module = 'payments'
     AND t.status IN ('open', 'in_progress')
     AND (n.excess OR n.waiting);

  RETURN v_taken;
END;
$function$;
COMMENT ON FUNCTION private.take_lost_excess(UUID, UUID, TEXT, UUID, BIGINT) IS
  'Lets the lost disputes of a gift take money that came back to it, up to what the provider took above the gift. The caller holds the intake. p_limit NULL means as much as there is (AL-3702).';
REVOKE ALL ON FUNCTION private.take_lost_excess(UUID, UUID, TEXT, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.take_lost_excess(UUID, UUID, TEXT, UUID, BIGINT) TO tenant_guard;

CREATE FUNCTION private.take_lost_excess_after_request()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_request RECORD;
  v_prior_tenant TEXT := pg_catalog.current_setting('app.current_tenant_id', TRUE);
BEGIN
  IF TG_TABLE_NAME = 'posted_refund_reservations' THEN
    v_request := ROW(NEW.tenant_id, NEW.donation_id, NEW.operation_id);
  ELSIF TG_OP = 'DELETE' THEN
    v_request := ROW(OLD.tenant_id, OLD.donation_id, OLD.id);
  ELSE
    v_request := ROW(NEW.tenant_id, NEW.donation_id, NEW.id);
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM public.gift_disputes AS c
     WHERE c.tenant_id = v_request.f1 AND c.donation_id = v_request.f2
       AND c.status = 'lost' AND c.gift_cents < c.amount_cents) THEN
    RETURN NULL;
  END IF;
  IF COALESCE(v_prior_tenant, '') NOT IN ('', v_request.f1::TEXT) THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('app.current_tenant_id', v_request.f1::TEXT, TRUE);
  PERFORM private.take_lost_excess(v_request.f1, v_request.f2, v_request.f3::TEXT, NULL, NULL);
  PERFORM pg_catalog.set_config('app.current_tenant_id', COALESCE(v_prior_tenant, ''), TRUE);

  RETURN NULL;
END;
$function$;
COMMENT ON FUNCTION private.take_lost_excess_after_request() IS
  'A refund request that ended without a refund frees what it held. Lost disputes take it first (AL-3702).';
REVOKE ALL ON FUNCTION private.take_lost_excess_after_request()
  FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION private.gift_change_source(p_entry_kind TEXT, p_source_key TEXT)
RETURNS TEXT
LANGUAGE SQL
IMMUTABLE
SET search_path = ''
AS $function$
  SELECT pg_catalog.split_part(p_source_key, '/', 1)
         || CASE WHEN p_entry_kind = 'dispute_reversal' AND pg_catalog.split_part(p_source_key, '/', 3) <> ''
                 THEN '/' || pg_catalog.split_part(p_source_key, '/', 2) ELSE '' END;
$function$;
COMMENT ON FUNCTION private.gift_change_source(TEXT, TEXT) IS
  'Which change of a gift an entry belongs to: the provider''s refund or dispute, and for money that a lost dispute took later also its step, because that has a day of its own (AL-3702).';
REVOKE ALL ON FUNCTION private.gift_change_source(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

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
      ('private.book_gift_effect_entries(uuid,uuid,uuid,text,bigint,jsonb,text,boolean)', 1,
       $old$    SELECT pg_catalog.jsonb_object_agg(e.posted_gift_line_id, -e.amount_delta_cents)
      INTO changes
      FROM public.posted_gift_entries e
     WHERE e.tenant_id = p_tenant
       AND e.posted_gift_id = p_gift
       AND e.entry_kind = p_effect || '_reversal'
       AND e.source_key = source_prefix || e.posted_gift_line_id::text;$old$,
       $new$    -- A lost dispute can have taken from the gift more than once (AL-3702).
    SELECT pg_catalog.jsonb_object_agg(t.line_id, t.cents)
      INTO changes
      FROM (
        SELECT e.posted_gift_line_id AS line_id, -pg_catalog.sum(e.amount_delta_cents) AS cents
          FROM public.posted_gift_entries e
         WHERE e.tenant_id = p_tenant
           AND e.posted_gift_id = p_gift
           AND e.entry_kind = p_effect || '_reversal'
           AND pg_catalog.split_part(e.source_key, '/', 1) = p_source
         GROUP BY e.posted_gift_line_id
      ) t;$new$),
      ('private.book_gift_effect_entries(uuid,uuid,uuid,text,bigint,jsonb,text,boolean)', 2,
       $old$         n.key::uuid,
         g.legal_entity_id,
         g.currency,
         kind,
         source_prefix || n.key,
         n.value::bigint,
         written_at
    FROM pg_catalog.jsonb_each_text(changes) n
   ORDER BY n.key::uuid;$old$,
       $new$         n.line_id,
         g.legal_entity_id,
         g.currency,
         kind,
         n.source_key,
         n.cents,
         written_at
    FROM (
      SELECT c.key::uuid AS line_id, source_prefix || c.key AS source_key, c.value::bigint AS cents
        FROM pg_catalog.jsonb_each_text(changes) c
       WHERE NOT p_reinstate
      UNION ALL
      SELECT e.posted_gift_line_id, e.source_key, -e.amount_delta_cents
        FROM public.posted_gift_entries e
       WHERE p_reinstate
         AND e.tenant_id = p_tenant
         AND e.posted_gift_id = p_gift
         AND e.entry_kind = p_effect || '_reversal'
         AND pg_catalog.split_part(e.source_key, '/', 1) = p_source
    ) n
   ORDER BY n.line_id, n.source_key;$new$),
      ('private.serialize_receipt_fact_version()', 1,
       $old$e.entry_kind='dispute_reinstatement' AND e.source_key=c.dispute_id||'/'||e.posted_gift_line_id::text))$old$,
       $new$e.entry_kind='dispute_reinstatement' AND pg_catalog.split_part(e.source_key,'/',1)=c.dispute_id))$new$),
      ('private.current_receipt_source(uuid,uuid)', 1,
       $old$         AND e.source_key = proof.reference || '/' || e.posted_gift_line_id::text
$old$,
       $new$         AND pg_catalog.split_part(e.source_key, '/', 1) = proof.reference
$new$),
      ('private.gift_dispute_step_complete()', 1,
       $old$            WHEN 'lost' THEN 'lost'
            WHEN 'called_off'$old$,
       $new$            WHEN 'lost' THEN 'lost'
            WHEN 'lost_more' THEN 'lost'
            WHEN 'called_off'$new$),
      ('private.gift_dispute_step_complete()', 2,
       $old$      AND (NEW.kind = 'opened' OR NEW.line_shares = private.gift_dispute_entry_shares(
        NEW.tenant_id, v_gift_id, v_dispute.dispute_id, NEW.kind))
$old$,
       $new$      AND (NEW.kind = 'opened' OR NEW.line_shares = CASE NEW.kind
        WHEN 'lost_more' THEN private.gift_dispute_late_shares(
          NEW.tenant_id, v_gift_id, v_dispute.dispute_id, NEW.step)
        ELSE private.gift_dispute_entry_shares(
          NEW.tenant_id, v_gift_id, v_dispute.dispute_id, NEW.kind) END)
$new$),
      ('private.gift_change_happened_at(public.posted_gift_entries)', 1,
       $old$        SELECT CASE p_entry.entry_kind WHEN 'dispute_reversal' THEN t.lost_at ELSE t.changed_at END
$old$,
       $new$        SELECT CASE
                 WHEN p_entry.entry_kind = 'dispute_reinstatement' THEN t.changed_at
                 WHEN pg_catalog.split_part(p_entry.source_key, '/', 3) = '' THEN t.lost_at
                 ELSE (
                   SELECT private.gift_dispute_late_day(s)
                     FROM private.gift_dispute_steps AS s
                    WHERE s.tenant_id = c.tenant_id
                      AND s.gift_dispute_id = c.id
                      AND s.step = pg_catalog.split_part(p_entry.source_key, '/', 2)::INTEGER)
               END
$new$),
      ('private.posted_gift_change_history(uuid,uuid)', 1,
       $old$pg_catalog.split_part(e.source_key,'/',1) AS source
$old$,
       $new$pg_catalog.split_part(e.source_key,'/',1)
             || CASE WHEN e.entry_kind='dispute_reversal' AND pg_catalog.split_part(e.source_key,'/',3)<>''
                     THEN '/'||pg_catalog.split_part(e.source_key,'/',2) ELSE '' END AS source
$new$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer)', 1,
       $old$ELSE e.source_key = m.source_id || '/' || t.id::TEXT
$old$,
       $new$ELSE pg_catalog.split_part(e.source_key, '/', 1) = m.source_id
$new$),
      ('private.online_gift_payment(uuid,uuid,bigint)', 1,
       $old$  maximum := GREATEST(0, paid - refunded - lost);
$old$,
       $new$  -- What the gift has today is no news about the payment. A correction that lowers the
  -- gift, or leaves it as it is, is never above the limit.
  maximum := GREATEST(0, paid - refunded - lost, private.posted_gift_present_cents(p_tenant, p_gift));
$new$),
      ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)', 1,
       $old$     END IF;
   END IF;
   RETURN 'failed';
$old$,
       $new$     END IF;
   END IF;
   PERFORM private.take_lost_excess(p_tenant,p_donation,refund,p_event,NULL);
   RETURN 'failed';
$new$),
      ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)', 2,
       $old$   UPDATE private.gift_refunds f SET posted=true WHERE f.tenant_id=p_tenant AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=refund;
$old$,
       $new$   UPDATE private.gift_refunds f SET posted=true WHERE f.tenant_id=p_tenant AND f.account=r.account AND f.livemode=r.livemode AND f.refund_id=refund;
   IF delta<0 THEN
     PERFORM private.take_lost_excess(p_tenant,p_donation,refund,p_event,NULL);
   END IF;
$new$),
      ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)', 3,
       $old$   -- The posting path's sums close or reopen the unposted gift.
$old$,
       $new$   IF delta<0 THEN
     -- What the gift shows as refunded decides how much a lost dispute can still take.
     UPDATE public.donations v SET refund_amount=total,refunded_at=CASE WHEN total>0 THEN now() END
      WHERE v.tenant_id=p_tenant AND v.id=p_donation;
   END IF;
   PERFORM private.take_lost_excess(p_tenant,p_donation,refund,p_event,NULL);
   -- The posting path's sums close or reopen the unposted gift.
$new$),
      ('private.apply_refund_evidence(uuid,uuid,jsonb,uuid,text,jsonb)', 4,
       $old$ IF status IN ('pending','requires_action') THEN RETURN 'pending'; END IF;
$old$,
       $new$ IF status IN ('pending','requires_action') THEN
   PERFORM private.take_lost_excess(p_tenant,p_donation,refund,p_event,NULL);
   RETURN 'pending';
 END IF;
$new$),
      ('private.unposted_refund_cash(uuid,uuid,text,uuid)', 1,
       $old$r.amount AS review_amount,
$old$,
       $new$r.amount AS review_amount,
     coalesce(l.state='failed',false) AS failed,
$new$),
      ('private.unposted_refund_cash(uuid,uuid,text,uuid)', 2,
       $old$greatest(paid,held,review_amount)$old$,
       $new$greatest(paid,held,CASE WHEN NOT failed THEN review_amount END)$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 1,
       $old$CASE WHEN next_state='won' THEN 'dispute_won' ELSE 'dispute_lost' END);
       END IF;
$old$,
       $new$CASE WHEN next_state='won' THEN 'dispute_won' ELSE 'dispute_lost' END);
       END IF;
       IF next_state IN ('won','closed') THEN
         PERFORM private.take_lost_excess(p_tenant_id,intake.id,provider_id,p_event_id,NULL);
       END IF;
$new$),
      ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)', 1,
       $old$observed+reinstated_cents,reinstated_cents)||private.lost_excess_note(p_tenant_id,intake)
$old$,
       $new$observed+reinstated_cents,reinstated_cents)||private.late_excess_note(p_tenant_id,intake,p_event_id)
$new$),
      ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)', 2,
       $old$CASE WHEN observed<0 THEN private.lost_excess_note(p_tenant_id,intake) ELSE '' END$old$,
       $new$CASE WHEN observed<0 THEN private.late_excess_note(p_tenant_id,intake,p_event_id) ELSE '' END$new$),
      ('private.refresh_deferred_payment_attention(uuid,uuid,boolean)', 1,
       $old$  IF reinstated AND private.lost_excess_note(p_tenant, intake) <> '' THEN
$old$,
       $new$  IF reinstated AND EXISTS (
    SELECT 1
      FROM private.gift_dispute_steps AS s
      JOIN public.gift_disputes AS c ON c.tenant_id = s.tenant_id AND c.id = s.gift_dispute_id
      JOIN private.gift_refunds AS f
        ON f.tenant_id = c.tenant_id AND f.donation_id = c.donation_id AND f.refund_id = s.returned_by
      JOIN public.stripe_connect_events AS e ON e.tenant_id = f.tenant_id AND e.id = f.last_event_id
     WHERE s.tenant_id = p_tenant AND c.donation_id = intake AND s.kind = 'lost_more'
       AND e.processing_outcome->>'task_id' = p_task::text
  ) THEN
    refund_note := refund_note || ' A lost dispute took this money, or part of it, from the gift.';
  ELSIF reinstated AND private.lost_excess_note(p_tenant, intake) <> '' THEN
$new$),
      ('private.deferred_payment_attention_changed()', 1,
       $old$(OLD.status, OLD.last_event_id)
         IS NOT DISTINCT FROM (NEW.status, NEW.last_event_id) THEN$old$,
       $new$(OLD.status, OLD.last_event_id, OLD.gift_cents)
         IS NOT DISTINCT FROM (NEW.status, NEW.last_event_id, NEW.gift_cents) THEN$new$),
      ('private.field_account_line_changes(uuid,uuid)', 1,
       $old$                    THEN pg_catalog.split_part(e.source_key, '/', 1)
                  ELSE e.id::TEXT END AS source
$old$,
       $new$                    THEN private.gift_change_source(e.entry_kind, e.source_key)
                  ELSE e.id::TEXT END AS source
$new$),
      ('private.settle_field_account_gift(uuid,uuid)', 1,
       $old$                 SELECT pg_catalog.to_jsonb(d) FROM public.gift_disputes AS c
                   CROSS JOIN LATERAL private.gift_dispute_days(c) AS d
                  WHERE c.tenant_id = p_tenant_id AND c.donation_id = gift.donation_id
                    AND c.dispute_id = item.provider_source
$old$,
       $new$                 SELECT pg_catalog.to_jsonb(d) || COALESCE((
                          SELECT pg_catalog.jsonb_build_object('step', s.step, 'returned_by', s.returned_by)
                            FROM private.gift_dispute_steps AS s
                           WHERE s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id
                             AND item.provider_source = c.dispute_id || '/' || s.step::TEXT), '{}'::JSONB)
                   FROM public.gift_disputes AS c
                   CROSS JOIN LATERAL private.gift_dispute_days(c) AS d
                  WHERE c.tenant_id = p_tenant_id AND c.donation_id = gift.donation_id
                    AND c.dispute_id = pg_catalog.split_part(item.provider_source, '/', 1)
$new$),
      ('private.settle_field_account_gift(uuid,uuid)', 2,
       $old$           AND e.entry_kind = item.provider_kind AND pg_catalog.split_part(e.source_key, '/', 1) = item.provider_source;
$old$,
       $new$           AND e.entry_kind = item.provider_kind AND private.gift_change_source(e.entry_kind, e.source_key) = item.provider_source;
$new$),
      ('private.rebuild_gift_dispute_steps(public.gift_disputes)', 1,
       $old$      v_unknown
    )::private.gift_dispute_steps;$old$,
       $new$      v_unknown, NULL
    )::private.gift_dispute_steps;$new$),
      ('private.finalize_preposted_gift_effects(uuid,uuid)', 1,
       $old$      PERFORM private.book_gift_effect_entries(
        c.tenant_id, g.id, c.donation_id, c.dispute_id, c.gift_cents, NULL, 'dispute', false
      );
$old$,
       $new$      PERFORM private.book_lost_dispute_entries(c, g.id);
$new$),
      ('private.accounting_staged_gifts_left(uuid,uuid,date,uuid[])', 1,
       $old$      SELECT c.gift_cents
        FROM public.gift_disputes AS c
       CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
$old$,
       $new$      SELECT c.gift_cents - COALESCE((
               SELECT pg_catalog.sum(s.gift_cents - before.gift_cents)
                 FROM private.gift_dispute_steps AS s
                 JOIN private.gift_dispute_steps AS before
                   ON before.tenant_id = s.tenant_id AND before.gift_dispute_id = s.gift_dispute_id
                  AND before.step = s.step - 1
                WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = c.id AND s.kind = 'lost_more'
                  AND (private.gift_dispute_late_day(s) AT TIME ZONE v_zone)::DATE >= p_before), 0)
        FROM public.gift_disputes AS c
       CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
$new$)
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

CREATE OR REPLACE VIEW private.effective_gift_dispute_steps WITH (security_invoker = true) AS
SELECT s.tenant_id, s.gift_dispute_id, s.step, s.kind, s.amount_cents, s.gift_cents,
       s.line_shares, COALESCE(source.id, s.event_id) AS event_id,
       COALESCE(day.effective_at, s.happened_at) AS happened_at, s.recorded_at,
       s.event_id AS applied_event_id, s.happened_at AS applied_happened_at, s.shares_unknown
  FROM private.gift_dispute_steps AS s
  JOIN public.gift_disputes AS d ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
 CROSS JOIN LATERAL private.gift_dispute_days(d) AS t
 CROSS JOIN LATERAL (
   SELECT CASE
     WHEN s.kind = 'opened' AND s.after_close THEN private.gift_dispute_hold_day(s)
     WHEN s.kind = 'opened' AND s.step = 1 THEN t.opened_at
     WHEN s.kind = 'lost' THEN t.lost_at
     WHEN s.kind IN ('won', 'won_after_loss') THEN t.changed_at
     WHEN s.kind = 'called_off' THEN private.gift_dispute_called_off_at(s)
           WHEN s.kind = 'lost_more' THEN private.gift_dispute_late_day(s)
   END AS effective_at
 ) AS day
  LEFT JOIN LATERAL (
    SELECT e.id
      FROM private.provider_dispute_reports AS e
     CROSS JOIN LATERAL (
       SELECT e.raw_payload #> '{data,object}' AS told,
              s.kind = 'opened' AND day.effective_at = ANY (e.withdrawals) AS took
     ) AS m
     WHERE e.tenant_id = d.tenant_id
       AND e.provider_account_id = d.provider_account_ref
       AND e.livemode = d.livemode
       AND e.raw_payload #>> '{data,object,id}' = d.dispute_id
       AND e.dates_dispute
       AND s.kind <> 'lost_more'
       AND (day.effective_at IS DISTINCT FROM s.happened_at OR (s.kind = 'opened' AND s.step = 1))
       AND CASE s.kind
         WHEN 'opened' THEN
           (e.event_created_at = day.effective_at
             AND m.told ->> 'status' IN ('needs_response', 'under_review', 'lost', 'won'))
           OR private.provider_time(m.told -> 'created') = day.effective_at
           OR m.took
         ELSE e.event_created_at = day.effective_at AND m.told ->> 'status' = CASE s.kind
           WHEN 'lost' THEN 'lost' WHEN 'called_off' THEN 'prevented' ELSE 'won' END
       END
     ORDER BY m.took IS TRUE DESC,
              (e.id = s.event_id) DESC, e.event_created_at, e.id
     LIMIT 1
  ) AS source ON TRUE;

CREATE OR REPLACE VIEW private.posted_gift_revision_state AS
 SELECT g.tenant_id, g.id AS posted_gift_id, last_change.id AS successor_id, facts.id AS current_facts_id,
        (COALESCE(last_change.staff_changes,0) + ledger.financial_changes + COALESCE(facts.label_changes,0))::integer AS revision,
        COALESCE(visibility.is_anonymous,g.is_anonymous) AS is_anonymous,
        COALESCE(last_change.action='imported_void',false) OR COALESCE(g.amount+ledger.delta<=0,false) AS is_void
   FROM public.posted_gifts g
   CROSS JOIN LATERAL (
     SELECT sum(e.amount_delta_cents) AS delta,
            count(DISTINCT (e.entry_kind,split_part(e.source_key,'/',1)
              || CASE WHEN e.entry_kind='dispute_reversal' AND split_part(e.source_key,'/',3)<>''
                   THEN '/'||split_part(e.source_key,'/',2) ELSE '' END)) FILTER (
              WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement','dispute_reversal','dispute_reinstatement')
            ) AS financial_changes
       FROM public.posted_gift_entries e WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
   ) ledger
   LEFT JOIN LATERAL (SELECT s.id,s.action,count(*) OVER () AS staff_changes FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id ORDER BY s.revision DESC LIMIT 1) last_change ON true
   LEFT JOIN LATERAL (SELECT s.is_anonymous FROM public.posted_gift_successors s
     WHERE s.tenant_id=g.tenant_id AND s.posted_gift_id=g.id AND s.action='anonymity_correction'
     ORDER BY s.revision DESC LIMIT 1) visibility ON true
   LEFT JOIN LATERAL (SELECT f.id,count(*) FILTER (WHERE f.fact_reason='worker_restricted') OVER () AS label_changes FROM public.gift_receipt_facts f
     WHERE f.tenant_id=g.tenant_id AND f.posted_gift_id=g.id ORDER BY f.facts_version DESC LIMIT 1) facts ON true;

CREATE OR REPLACE VIEW private.field_account_provider_date_conflicts WITH (security_invoker = true) AS
SELECT p.tenant_id, p.posted_gift_id, p.entry_kind, p.provider_source, p.occurrence_id,
       o.occurred_on AS recorded_day, d.observed_day
  FROM private.field_account_provider_dates AS p
  JOIN private.field_account_occurrences AS o ON o.tenant_id = p.tenant_id AND o.id = p.occurrence_id
  CROSS JOIN LATERAL (
    SELECT (pg_catalog.min(private.gift_change_happened_at(e)) AT TIME ZONE p.cutover_tz)::DATE AS observed_day
      FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p.tenant_id AND e.posted_gift_id = p.posted_gift_id
       AND e.entry_kind = p.entry_kind AND private.gift_change_source(e.entry_kind, e.source_key) = p.provider_source
  ) AS d
 WHERE d.observed_day IS DISTINCT FROM o.occurred_on;

CREATE OR REPLACE TRIGGER deferred_payment_attention_dispute
AFTER INSERT OR UPDATE OF status, last_event_id, gift_cents ON public.gift_disputes
FOR EACH ROW EXECUTE FUNCTION private.deferred_payment_attention_changed();

-- The names put these after the return_refused_messages triggers, which lock the gift.
CREATE TRIGGER take_lost_excess_request
AFTER UPDATE OF state ON private.posted_refund_reservations
FOR EACH ROW WHEN (NEW.state = 'released' AND OLD.state = 'held')
EXECUTE FUNCTION private.take_lost_excess_after_request();

CREATE TRIGGER take_lost_excess_attempt
AFTER UPDATE OF state, provider_outcome ON public.contribution_refund_attempts
FOR EACH ROW WHEN (NEW.state = 'finalized' AND NEW.provider_outcome ->> 'status' IN ('failed', 'canceled')
  AND (OLD.state <> 'finalized' OR OLD.provider_outcome ->> 'status' IS DISTINCT FROM NEW.provider_outcome ->> 'status'))
EXECUTE FUNCTION private.take_lost_excess_after_request();

CREATE TRIGGER take_lost_excess_claim
AFTER DELETE ON public.contribution_refund_attempts
FOR EACH ROW WHEN (OLD.state = 'claimed')
EXECUTE FUNCTION private.take_lost_excess_after_request();

DO $upgrade$
DECLARE
  v_gift RECORD;
  v_cause RECORD;
  v_prior_tenant TEXT := pg_catalog.current_setting('app.current_tenant_id', TRUE);
BEGIN
  FOR v_gift IN
    SELECT c.tenant_id, c.donation_id, pg_catalog.min(s.recorded_at) AS lost_at
      FROM public.gift_disputes AS c
      JOIN private.gift_dispute_steps AS s
        ON s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id AND s.kind = 'lost'
     WHERE c.status = 'lost' AND c.gift_cents < c.amount_cents
     GROUP BY c.tenant_id, c.donation_id
     ORDER BY c.tenant_id, c.donation_id
  LOOP
    PERFORM pg_catalog.set_config('app.current_tenant_id', v_gift.tenant_id::TEXT, TRUE);
    PERFORM 1 FROM public.donations AS d
      WHERE d.tenant_id = v_gift.tenant_id AND d.id = v_gift.donation_id FOR NO KEY UPDATE;

    -- What came back after the loss, in the order in which Giving recorded it.
    FOR v_cause IN
      SELECT r.refund_id AS id, r.amount AS cents, e.id AS event_id, e.updated_at AS told_at
        FROM private.gift_refunds AS r
        JOIN public.stripe_connect_events AS e
          ON e.tenant_id = r.tenant_id AND e.id = r.last_event_id
       WHERE r.tenant_id = v_gift.tenant_id AND r.donation_id = v_gift.donation_id
         AND r.state = 'failed' AND e.updated_at > v_gift.lost_at
      UNION ALL
      SELECT c.dispute_id, c.gift_cents, s.event_id, s.recorded_at
        FROM public.gift_disputes AS c
       CROSS JOIN LATERAL (
         SELECT x.kind, x.event_id, x.recorded_at
           FROM private.gift_dispute_steps AS x
          WHERE x.tenant_id = c.tenant_id AND x.gift_dispute_id = c.id
          ORDER BY x.step DESC
          LIMIT 1) AS s
       WHERE c.tenant_id = v_gift.tenant_id AND c.donation_id = v_gift.donation_id
         AND c.status IN ('won', 'closed')
         AND s.kind IN ('called_off', 'won', 'won_after_loss') AND s.recorded_at > v_gift.lost_at
       ORDER BY told_at, id
    LOOP
      PERFORM private.take_lost_excess(
        v_gift.tenant_id, v_gift.donation_id, v_cause.id, v_cause.event_id, v_cause.cents);
    END LOOP;

    PERFORM private.take_lost_excess(
      v_gift.tenant_id, v_gift.donation_id, 'upgrade', NULL, NULL);
  END LOOP;

  PERFORM pg_catalog.set_config('app.current_tenant_id', COALESCE(v_prior_tenant, ''), TRUE);
END;
$upgrade$;

COMMIT;
