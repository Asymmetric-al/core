-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. The check on the facts of an intent is replaced in the same transaction by a wider one: every row that was allowed still is. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The check goes on private.accounting_posting_intents while it is empty: the same transaction refuses to go on when it finds an intent, so nothing is scanned. No entity can have books in Asym yet, so nobody waits for the lock.
-- AL-3702 for books in Asym (native fund accounting): a disputed gift that was open when the
-- books began. The opening balances hold what the payment provider owed for it on
-- processor_dispute_receivable. This says how it ends in the books, and which disputes an
-- opening has to hold.
--
-- 1. private.gift_dispute_open_at(...) answers for one day: did the provider hold the money of
--    this dispute as that day began? It goes by the provider's own days, in the time zone of
--    the entity, and never by how the dispute stands today. An end that Core heard of only
--    after the approval doesn't count, because the opening couldn't know it. When the provider
--    said an end twice and Core heard the later message first, the earlier one counts
--    (private.gift_dispute_over_before), as for what was left of the gift.
--    private.accounting_gift_disputes(...) asks it. So the review of an opening asks for a
--    dispute that was open on the opening day also when it was decided before the approval,
--    and for none that was over by then or began later.
-- 2. private.accounting_opening_disputes(...) says what the approved opening holds for each
--    dispute, by Fund: the lines on processor_dispute_receivable that name its gift. More than
--    one dispute of a gift can share them. Disputes known at approval come first, then
--    the provider’s date and dispute reference. The last one gets the exact rest.
-- 3. The step after what the opening holds is booked like any other (the refunds page, the
--    same command, right, fence and locks):
--      dispute_lost            D the liability of the Fund first, then its revenue, as for a
--                                refund, in the Fund where the opening has the receivable
--                              C processor_dispute_receivable, all that the opening held
--      dispute_won, _called_off
--                              D processor_clearing
--                              C processor_dispute_receivable, the same Fund and amount
--      dispute_won_after_loss, when the opening held the loss
--                              D processor_clearing
--                              C where the terms of the gift put the money
--    The gift itself may be of before the opening: it has no entry of its own, so its donor
--    terms and its Fund come from Giving. A gift whose restriction ended or not nobody can say
--    waits, as for a refund (opening_restriction_unknown).
-- 4. When the gift belongs to another Fund now than the one that holds the receivable, a win
--    takes the money to the gift's own Fund, and its contribution goes with it (D
--    contribution_income in the one, C in the other, together 0.00). The review shows it before
--    the release. Only money without donor restrictions can go like that; the rest waits. A
--    gift for a missionary stays in any Fund that was chosen for them before.
-- 5. The intent of such a step names no step before it. Its text names the opening instead, by
--    its digest (follows.opening_sha256). The checks at commit read what the opening holds and
--    prove that the entry clears it to the cent. Every other text stays as it was, to the byte.
-- 6. A gift that Giving posted only after the approval is in the opening when the opening
--    carries its dispute: the whole gift, or its part in the gift's own Funds
--    (private.accounting_opening_carries_gift). A gift that a refund or a loss lowered before
--    the opening day isn't told apart from one that is missing, so it stays a late gift.
-- 7. What a dispute takes above its gift isn't money of the gift. The review of an opening asks
--    for it (dispute_above_the_gift): on other_asset, because someone owes it, or as a line of
--    0.00 on other_asset that names the gift and says why not.
-- 8. The new books can book an ordinary later dispute step. A reopening, a decision
--    corrected across the opening or the return of a loss that affected another hold
--    still stops approval (private.accounting_gift_changes_since).
-- 9. The close of a month. private.close_ended_disputes(...) answers for itself now: a step
--    until the end of the month that has no entry, and a dispute whose end is booked while
--    processor_dispute_receivable still holds money for it. It says clear only because it
--    looked. An end that is booked in a later month doesn't hold the month before it up.
--    private.close_gift_changes(...) still looks up refund changes separately.
--
-- Not here: money that no gift explains, such as what a lost dispute took above its gift
-- (20270357366807), and a lost dispute of a gift that was never posted, which that settles too.
-- private.native_books_can_start still answers no, so no organization reaches this.
--
-- Locks. As every release: the tenant, the assignment, accounting_intent exclusive,
-- accounting_source shared, accounting_books exclusive, accounting_policy and
-- accounting_mapping shared. No row of Giving is locked: a step and an approved opening never
-- change.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at CREATE FUNCTION
-- private.accounting_gifts_left_stored with SQLSTATE 42723 (duplicate_function), or earlier with 23514
-- when an admitted gift exists, and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.accounting_opening_disputes(uuid,uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270358100000_al3702_disputes_at_the_opening.sql, which refuses while an
-- admitted gift or an entry exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents) THEN
    RAISE EXCEPTION 'the books hold gifts already; widen their table in steps instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check
    CHECK ((((gift_dispute_id IS NOT NULL) = (source_event = ANY (ARRAY['dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text]))) AND
CASE
    WHEN (source_event = ANY (ARRAY['payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, payout_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0) AND
    CASE source_event
        WHEN 'payout_left'::text THEN ((num_nonnulls(snapshot_revision, payout_intent_id) <= 1) AND ((opening_amount IS NULL) OR (payout_intent_id IS NULL)))
        ELSE ((snapshot_revision IS NULL) AND (num_nonnulls(payout_intent_id, opening_amount) = 1))
    END)
    ELSE ((num_nonnulls(payout_id, snapshot_revision, payout_intent_id, opening_amount) = 0) AND
    CASE
        WHEN (source_event = ANY (ARRAY['processor_cost'::text, 'processor_cost_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, component_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0))
        ELSE ((posted_gift_id IS NOT NULL) AND (num_nonnulls(settlement_account_id, component_id) = 0) AND
        CASE
            WHEN (source_event = 'gift_posted'::text) THEN (num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0)
            WHEN (source_event = ANY (ARRAY['refund'::text, 'dispute_opened'::text, 'dispute_lost'::text, 'dispute_lost_more'::text])) THEN ((source_fact_id IS NOT NULL) AND (returns_intent_id IS NULL))
            WHEN (source_event = ANY (ARRAY['dispute_won'::text, 'dispute_called_off'::text, 'dispute_won_after_loss'::text])) THEN (source_fact_id IS NOT NULL)
            ELSE (num_nulls(source_fact_id, returns_intent_id) = 0)
        END)
    END)
END));

CREATE FUNCTION private.accounting_gifts_left_stored(
  p_tenant_id UUID, p_legal_entity_id UUID, p_before DATE, p_gift_ids UUID[]
)
RETURNS TABLE (
  posted_gift_id UUID, line_number INTEGER, fund_id UUID, books_fund_id UUID, amount BIGINT
)
LANGUAGE plpgsql
STABLE
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $function$
DECLARE
  v_zone TEXT;
BEGIN
  v_zone := private.accounting_opening_zone(p_tenant_id, p_legal_entity_id, p_before);

  RETURN QUERY
    WITH gift AS (
      SELECT g.id
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND g.gift_date < p_before
         AND g.id = ANY (p_gift_ids)
    ), entry AS (
      SELECT e.id, e.posted_gift_id AS gift_id, e.posted_gift_line_id AS line_id,
             e.amount_delta_cents AS delta,
             CASE WHEN e.entry_kind NOT IN ('dispute_reversal', 'dispute_reinstatement')
                    AND (e.effective_at AT TIME ZONE v_zone)::DATE < p_before THEN TRUE
               ELSE (private.gift_change_happened_at(e) AT TIME ZONE v_zone)::DATE < p_before
             END AS earlier
        FROM gift
        JOIN public.posted_gift_entries AS e
          ON e.tenant_id = p_tenant_id AND e.posted_gift_id = gift.id
    ), change AS (
      SELECT e.line_id, pg_catalog.sum(e.delta) AS delta
        FROM entry AS e
       WHERE e.earlier AND e.line_id IS NOT NULL
       GROUP BY e.line_id
    ), replayed AS (
      -- An old change names no line. Giving's own rule says which lines it took from.
      SELECT h.line_id, h.cents
        FROM (
          SELECT e.gift_id,
                 COALESCE(pg_catalog.array_agg(e.id) FILTER (WHERE NOT e.earlier),
                          ARRAY[]::UUID[]) AS later
            FROM entry AS e
           GROUP BY e.gift_id
          HAVING pg_catalog.bool_or(e.earlier AND e.line_id IS NULL)
        ) AS o
       CROSS JOIN LATERAL private.historic_designated_balances(
         p_tenant_id, o.gift_id, o.later) AS h
    ), line AS MATERIALIZED (
      SELECT t.posted_gift_id, t.line_number, t.fund_id, t.missionary_id,
             GREATEST(0, COALESCE(h.cents, t.amount + COALESCE(c.delta, 0)))::BIGINT AS amount
        FROM gift
        JOIN private.posted_gift_line_targets AS t
          ON t.tenant_id = p_tenant_id AND t.posted_gift_id = gift.id
        LEFT JOIN change AS c ON c.line_id = t.id
        LEFT JOIN replayed AS h ON h.line_id = t.id
    )
    SELECT l.posted_gift_id, l.line_number, l.fund_id,
           CASE WHEN l.missionary_id IS NULL THEN l.fund_id ELSE b.fund_id END, l.amount
      FROM line AS l
      LEFT JOIN private.accounting_open_program_funds(
             p_tenant_id, p_legal_entity_id,
             ARRAY(SELECT DISTINCT w.missionary_id FROM line AS w
                    WHERE w.missionary_id IS NOT NULL)) AS b
        ON b.missionary_id = l.missionary_id;
END;
$function$;

COMMENT ON FUNCTION private.accounting_gifts_left_stored(UUID, UUID, DATE, UUID[]) IS
  'What each line of the gifts it is asked for, of a Legal Entity and dated before a day, still had when that day began, and its Fund today: its amount minus what went back or was corrected until then. fund_id is the Fund the line names, NULL when it was given directly to a missionary. books_fund_id is the Fund it stands in in the books: for a line toward a missionary, named directly or by a Fund of their own, the program Fund the mapping in force gives them while Giving has it open, and otherwise NULL. It never says which missionary. private.accounting_gifts_before adds up all gifts (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_gifts_left(
  p_tenant_id UUID, p_legal_entity_id UUID, p_before DATE, p_gift_ids UUID[]
)
RETURNS TABLE (
  posted_gift_id UUID, line_number INTEGER, fund_id UUID, books_fund_id UUID, amount BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gifts_left: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
    SELECT g.*
      FROM private.accounting_gifts_left_stored(
        p_tenant_id, p_legal_entity_id, p_before, p_gift_ids) AS g;
END;
$function$;

COMMENT ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) IS
  'private.accounting_gifts_left_stored() for a command: only for the organization it entered (AL-3702).';

CREATE FUNCTION private.gift_dispute_over_before(
  p_dispute public.gift_disputes, p_step INTEGER, p_day DATE, p_zone TEXT, p_known_by TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SET search_path = ''
SET plan_cache_mode = auto
AS $function$
DECLARE
  v_status TEXT;
  v_since TIMESTAMPTZ;
BEGIN
  SELECT CASE s.kind WHEN 'lost' THEN 'lost' WHEN 'lost_more' THEN 'lost' WHEN 'called_off' THEN 'prevented'
           WHEN 'opened' THEN NULL ELSE 'won' END, b.happened_at
    INTO v_status, v_since
    FROM private.gift_dispute_steps AS s
    JOIN private.effective_gift_dispute_steps AS b
      ON b.tenant_id = s.tenant_id
     AND b.gift_dispute_id = s.gift_dispute_id
     AND b.step = s.step - 1
   WHERE s.tenant_id = p_dispute.tenant_id
     AND s.gift_dispute_id = p_dispute.id
     AND s.step = p_step;

  -- A step has the day of the message that Giving worked off first. The provider can have said
  -- the same before, in a message that came later. The report must already have qualified
  -- as evidence when the opening was approved.
  RETURN v_status IS NOT NULL AND EXISTS (
    SELECT 1 FROM private.provider_dispute_reports AS e
      JOIN public.stripe_connect_events AS original
        ON original.tenant_id = e.tenant_id AND original.id = e.id
     WHERE e.tenant_id = p_dispute.tenant_id
       AND e.provider_account_id = p_dispute.provider_account_ref
       AND e.livemode = p_dispute.livemode
       AND e.event_type LIKE 'charge.dispute.%'
       AND e.raw_payload #>> '{data,object,id}' = p_dispute.dispute_id
       AND e.raw_payload #>> '{data,object,status}' = v_status
       AND e.dates_dispute
       AND e.event_created_at >= v_since
       AND (e.event_created_at AT TIME ZONE p_zone)::DATE < p_day
       AND e.updated_at < COALESCE(p_known_by, 'infinity'::TIMESTAMPTZ)
       AND original.received_at < COALESCE(p_known_by, 'infinity'::TIMESTAMPTZ));
END;
$function$;

COMMENT ON FUNCTION private.gift_dispute_over_before(public.gift_disputes, INTEGER, DATE, TEXT, TIMESTAMPTZ) IS
  'Whether the provider had said before that day, in that time zone, what this step says, although Giving dates the step later. Only messages that Core had by p_known_by count; NULL counts all (AL-3702).';

CREATE FUNCTION private.gift_dispute_open_at(
  p_dispute public.gift_disputes, p_day DATE, p_zone TEXT, p_approved_at TIMESTAMPTZ
)
RETURNS TABLE (step INTEGER, gift_cents BIGINT, opened_on DATE, last_change_on DATE)
LANGUAGE plpgsql
STABLE
ROWS 1
SET search_path = ''
AS $function$
DECLARE
  v_last RECORD;
  v_first TEXT;
  v_days RECORD;
BEGIN
  -- Read the provider's messages just once for both days. As in effective_gift_dispute_steps,
  -- a corrected first opening dates the first step, never a later reopening.
  SELECT * INTO v_days FROM private.gift_dispute_days(p_dispute);

  -- An end that Core heard of only after the approval doesn't count: the opening couldn't know
  -- it. That it had begun counts whenever Core heard it, because a line of the opening says so.
  -- A decision cannot predate the hold or the loss it reverses. An earlier repeat must
  -- also pass the approval cutoff in gift_dispute_over_before below.
  SELECT s.step, s.kind, s.gift_cents, day.happened_on
    INTO v_last
    FROM private.gift_dispute_steps AS s
   CROSS JOIN LATERAL (
     SELECT (CASE WHEN s.kind = 'called_off' THEN GREATEST(s.happened_at, private.gift_dispute_called_off_at(s))
                  WHEN s.kind = 'lost_more' THEN GREATEST(s.happened_at, private.gift_dispute_late_day(s))
                  WHEN s.kind = 'opened' AND s.after_close
                    THEN COALESCE(private.gift_dispute_hold_day(s), s.happened_at)
                  WHEN s.kind = 'opened' AND s.step = 1 THEN COALESCE(v_days.opened_at, s.happened_at)
                  WHEN s.kind = 'lost' THEN GREATEST(s.happened_at, v_days.lost_at)
                  WHEN s.kind IN ('won', 'won_after_loss') THEN GREATEST(s.happened_at, v_days.changed_at)
                  ELSE s.happened_at END AT TIME ZONE p_zone)::DATE AS happened_on
   ) AS day
   WHERE s.tenant_id = p_dispute.tenant_id
     AND s.gift_dispute_id = p_dispute.id
     AND day.happened_on < p_day
     AND (s.kind = 'opened'
          OR s.recorded_at < COALESCE(p_approved_at, 'infinity'::TIMESTAMPTZ))
   ORDER BY s.step DESC
   LIMIT 1;

  IF FOUND THEN
    IF v_last.kind = 'opened' AND NOT EXISTS (
      SELECT 1 FROM private.gift_dispute_steps AS s
       WHERE s.tenant_id = p_dispute.tenant_id
         AND s.gift_dispute_id = p_dispute.id
         AND s.step = v_last.step + 1
         AND s.recorded_at < COALESCE(p_approved_at, 'infinity'::TIMESTAMPTZ)
         AND private.gift_dispute_over_before(p_dispute, s.step, p_day, p_zone, p_approved_at)
    ) THEN
      RETURN QUERY SELECT v_last.step, v_last.gift_cents, v_last.happened_on,
                          (v_days.changed_at AT TIME ZONE p_zone)::DATE;
    END IF;

    RETURN;
  END IF;

  SELECT s.kind INTO v_first
    FROM private.gift_dispute_steps AS s
   WHERE s.tenant_id = p_dispute.tenant_id
     AND s.gift_dispute_id = p_dispute.id
   ORDER BY s.step
   LIMIT 1;

  IF v_first = 'opened' OR (v_first IS NULL AND p_dispute.status = 'closed') THEN
    RETURN;
  END IF;

  -- No step says when it began. The provider's own days do: Core may have heard first how it
  -- ended, and an older dispute has no steps at all.
  RETURN QUERY
    SELECT 0, p_dispute.gift_cents, (v_days.opened_at AT TIME ZONE p_zone)::DATE,
           (v_days.changed_at AT TIME ZONE p_zone)::DATE
     WHERE (v_days.opened_at AT TIME ZONE p_zone)::DATE < p_day
       AND (v_first IS NOT NULL
            OR ((v_days.lost_at AT TIME ZONE p_zone)::DATE < p_day) IS NOT TRUE
               AND (p_dispute.status = 'open'
                    OR (v_days.changed_at AT TIME ZONE p_zone)::DATE >= p_day));
END;
$function$;

COMMENT ON FUNCTION private.gift_dispute_open_at(public.gift_disputes, DATE, TEXT, TIMESTAMPTZ) IS
  'One row when the provider still held the money of this dispute as that day began in that time zone: the step that opened it, 0 when no step says so, and what it took of the gift. An end that Core heard of after p_approved_at doesn''t count (AL-3702).';

CREATE FUNCTION private.accounting_opening_disputes(
  p_tenant_id UUID, p_legal_entity_id UUID, p_donation_id UUID
)
RETURNS TABLE (gift_dispute_id UUID, step INTEGER, fund_id UUID, amount BIGINT, restricted BOOLEAN)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
DECLARE
  v_books RECORD;
  v_gift RECORD;
  v_restricted UUID[];
  v_total BIGINT;
  v_takes BIGINT[];
  v_first INTEGER;
  v_last INTEGER;
  v_more BIGINT;
  v_left BIGINT[];
  v_shares BIGINT[];
BEGIN
  SELECT p.opening_date, d.decided_at, COALESCE(d.tax_time_zone, 'UTC') AS zone,
         p.content::JSONB -> 'answers' AS answers
    INTO v_books
    FROM private.accounting_entries AS e
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = e.tenant_id
     AND p.legal_entity_id = e.legal_entity_id
     AND p.preparation = e.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
     AND d.outcome = 'approved'
   WHERE e.tenant_id = p_tenant_id
     AND e.legal_entity_id = p_legal_entity_id
     AND e.origin = 'opening'
   ORDER BY p.preparation DESC
   LIMIT 1;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  FOR v_gift IN
    WITH line AS MATERIALIZED (
      SELECT l.line, l.fund_id, l.balance, l.gift_id, l.gift_reference
        FROM private.native_package_lines(v_books.answers) AS l
       WHERE l.account_role = 'processor_dispute_receivable' AND l.balance > 0
    ), named AS (
      SELECT l.line, l.fund_id, l.balance, l.gift_id AS id
        FROM line AS l
       WHERE l.gift_id IS NOT NULL
      UNION
      -- A person's own words name a gift when they hold a reference to it.
      SELECT l.line, l.fund_id, l.balance, w.word[1]::UUID
        FROM line AS l
       CROSS JOIN LATERAL pg_catalog.regexp_matches(pg_catalog.lower(l.gift_reference),
         '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})', 'g') AS w(word)
    ), given AS MATERIALIZED (
      SELECT n.line, n.fund_id, n.balance, d.id AS donation_id
        FROM named AS n
        JOIN public.donations AS d ON d.tenant_id = p_tenant_id AND d.id = n.id
      UNION
      SELECT n.line, n.fund_id, n.balance, g.donation_id
        FROM named AS n
        JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = n.id
    ), ranked AS (
      SELECT c.donation_id, c.id, c.amount_cents, o.step, o.gift_cents,
             COALESCE(s.recorded_at, c.observed_at) < v_books.decided_at AS known,
             o.opened_on, c.dispute_id, c.provider_account_ref
        FROM (SELECT DISTINCT g.donation_id FROM given AS g) AS w
        JOIN public.gift_disputes AS c
          ON c.tenant_id = p_tenant_id AND c.donation_id = w.donation_id
       CROSS JOIN LATERAL private.gift_dispute_open_at(
         c, v_books.opening_date, v_books.zone, v_books.decided_at) AS o
        LEFT JOIN private.gift_dispute_steps AS s
          ON s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id AND s.step = o.step
       WHERE c.currency = 'usd'
         AND c.status <> 'warning'
    ), dispute AS (
      SELECT r.donation_id, pg_catalog.count(*) FILTER (WHERE r.known)::INTEGER AS known,
             pg_catalog.array_agg(r.id ORDER BY r.place) AS ids,
             pg_catalog.array_agg(r.step ORDER BY r.place) AS steps,
             pg_catalog.array_agg(r.gift_cents ORDER BY r.place) AS of_gift,
             pg_catalog.array_agg(r.amount_cents ORDER BY r.place) AS amounts
        FROM (
          SELECT d.*, pg_catalog.row_number() OVER (
            PARTITION BY d.donation_id ORDER BY d.known DESC, d.opened_on,
            d.dispute_id COLLATE "C", d.provider_account_ref COLLATE "C") AS place
            FROM ranked AS d
        ) AS r
       GROUP BY r.donation_id
    ), owed AS (
      SELECT o.donation_id,
             pg_catalog.array_agg(o.fund_id ORDER BY o.first_line) AS funds,
             pg_catalog.array_agg(o.cents ORDER BY o.first_line) AS cents
        FROM (
          SELECT g.donation_id, g.fund_id, pg_catalog.min(g.line) AS first_line,
                 pg_catalog.sum(g.balance)::BIGINT AS cents
            FROM (
              -- One amount can't say how much of it is for which gift. No approval let one pass.
              SELECT n.*, pg_catalog.count(*) OVER (PARTITION BY n.line) AS gifts
                FROM given AS n
                JOIN dispute AS d ON d.donation_id = n.donation_id
            ) AS g
           WHERE g.gifts = 1
           GROUP BY 1, 2
        ) AS o
       GROUP BY o.donation_id
    )
    SELECT d.ids, d.steps, d.known, d.of_gift, d.amounts, o.funds, o.cents
      FROM dispute AS d
      JOIN owed AS o ON o.donation_id = d.donation_id
     WHERE p_donation_id IS NULL OR d.donation_id = p_donation_id
     ORDER BY d.donation_id
  LOOP
    v_restricted := COALESCE(v_restricted, ARRAY(
      SELECT DISTINCT l.fund_id
        FROM private.native_package_lines(v_books.answers) AS l
       WHERE l.account_role = 'net_assets_with_donor_restrictions' AND l.balance <> 0));
    v_left := v_gift.cents;
    v_takes := '{}';

    SELECT pg_catalog.sum(c.cents)::BIGINT INTO v_total FROM pg_catalog.unnest(v_left) AS c(cents);

    -- Finish allocating the holds known at approval, including any excess, before
    -- considering late messages. Within each group the gift’s own money goes first.
    v_first := 1;
    FOREACH v_last IN ARRAY ARRAY[v_gift.known, pg_catalog.cardinality(v_gift.ids)] LOOP
      FOR v_at IN v_first .. v_last LOOP
        v_takes[v_at] := LEAST(v_gift.of_gift[v_at], v_total);
        v_total := v_total - v_takes[v_at];
      END LOOP;

      FOR v_at IN v_first .. v_last LOOP
        v_more := LEAST(v_gift.amounts[v_at] - v_takes[v_at], v_total);
        v_takes[v_at] := v_takes[v_at] + v_more;
        v_total := v_total - v_more;
      END LOOP;
      v_first := v_last + 1;
    END LOOP;

    -- The last of them takes the exact rest of every Fund, so no cent stays behind.
    FOR v_at IN 1 .. pg_catalog.cardinality(v_gift.ids) LOOP
      CONTINUE WHEN v_takes[v_at] = 0;
      v_shares := private.split_by_weight(v_takes[v_at], v_left);

      RETURN QUERY
        SELECT v_gift.ids[v_at], v_gift.steps[v_at], w.fund, w.cents, w.fund = ANY (v_restricted)
          FROM ROWS FROM (
            pg_catalog.unnest(v_gift.funds), pg_catalog.unnest(v_shares)
          ) AS w(fund, cents)
         WHERE w.cents > 0;

      v_left := ARRAY(
        SELECT w.cents - w.taken
          FROM ROWS FROM (
            pg_catalog.unnest(v_left), pg_catalog.unnest(v_shares)
          ) WITH ORDINALITY AS w(cents, taken, place)
         ORDER BY w.place);
    END LOOP;
  END LOOP;
END;
$function$;

COMMENT ON FUNCTION private.accounting_opening_disputes(UUID, UUID, UUID) IS
  'What the opening balances hold on processor_dispute_receivable for each dispute that was open as the opening day began, by Fund, with the step that opened it. Several disputes of one gift share its lines, and nothing is left over. restricted: the opening has net assets with donor restrictions in that Fund. p_donation_id NULL asks for all (AL-3702).';

CREATE FUNCTION private.accounting_opening_dispute_shares(
  p_tenant_id UUID, p_legal_entity_id UUID, p_posted_gift_id UUID, p_opening_date DATE,
  p_held BIGINT, p_shares JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT CASE
           WHEN p_held = (
             SELECT pg_catalog.sum(s.cents::BIGINT)
               FROM pg_catalog.jsonb_each_text(p_shares) AS s(line_id, cents)) THEN p_shares
           ELSE (
             -- Giving kept no shares, or others: the dispute is older than the posted gift.
             SELECT pg_catalog.jsonb_object_agg(w.line_id, w.cents) FILTER (WHERE w.cents > 0)
               FROM (
                 SELECT pg_catalog.array_agg(l.id ORDER BY l.line_number) AS ids,
                        pg_catalog.array_agg(l.amount ORDER BY l.line_number) AS given,
                        pg_catalog.array_agg(COALESCE(k.amount, 0) ORDER BY l.line_number) AS kept,
                        COALESCE(pg_catalog.sum(k.amount), 0) AS total
                   FROM public.posted_gift_lines AS l
                   LEFT JOIN private.accounting_gifts_left_stored(
                          p_tenant_id, p_legal_entity_id, p_opening_date,
                          ARRAY[p_posted_gift_id]) AS k
                     ON k.line_number = l.line_number
                  WHERE l.tenant_id = p_tenant_id
                    AND l.posted_gift_id = p_posted_gift_id
               ) AS g
              CROSS JOIN LATERAL ROWS FROM (
                pg_catalog.unnest(g.ids),
                pg_catalog.unnest(private.split_by_weight(
                  p_held, CASE WHEN g.total >= p_held THEN g.kept ELSE g.given END))
              ) AS w(line_id, cents))
         END;
$function$;

COMMENT ON FUNCTION private.accounting_opening_dispute_shares(UUID, UUID, UUID, DATE, BIGINT, JSONB) IS
  'By line of the gift, what comes back of the amount that the opening holds for a dispute: the shares that Giving kept when they add up to it, else its own rule over what was left of each line as the opening day began (AL-3702).';

CREATE FUNCTION private.accounting_opening_dispute_funds(
  p_tenant_id UUID, p_posted_gift_id UUID, p_lines JSONB, p_gift_lines JSONB, p_held JSONB
)
RETURNS TABLE (place INTEGER, own_fund_id UUID, fund_id UUID, amount BIGINT, moves BOOLEAN)
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
DECLARE
  v_lines JSONB;
  v_funds UUID[];
  v_held BIGINT[];
  v_left BIGINT[];
  v_line RECORD;
  v_taken BIGINT;
  v_found JSONB := '[]';
BEGIN
  -- also: the program Funds that the missionary of this line has had. A gift for a missionary
  -- stays where it stood when another Fund is chosen for them later.
  SELECT pg_catalog.jsonb_agg(
           p.part || pg_catalog.jsonb_build_object('also', (
             SELECT pg_catalog.jsonb_agg(DISTINCT a.fund_id)
               FROM pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
               JOIN public.posted_gifts AS g
                 ON g.tenant_id = p_tenant_id AND g.id = p_posted_gift_id
               JOIN private.accounting_mapping_assignments AS a
                 ON a.tenant_id = g.tenant_id
                AND a.legal_entity_id = g.legal_entity_id
                AND a.missionary_id = (t.line ->> 'missionary_id')::UUID
              WHERE t.line -> 'posted_gift_line_id' = p.part -> 'posted_gift_line_id'))
           ORDER BY p.place),
         pg_catalog.array_agg((p.part ->> 'amount')::BIGINT ORDER BY p.place)
    INTO v_lines, v_left
    FROM pg_catalog.jsonb_array_elements(private.accounting_dispute_parts(
           p_tenant_id, p_posted_gift_id, p_lines, p_gift_lines)) WITH ORDINALITY AS p(part, place);

  SELECT pg_catalog.array_agg((h.owed ->> 'fund_id')::UUID ORDER BY h.place),
         pg_catalog.array_agg((h.owed ->> 'amount')::BIGINT ORDER BY h.place)
    INTO v_funds, v_held
    FROM pg_catalog.jsonb_array_elements(p_held) WITH ORDINALITY AS h(owed, place);

  -- Each line first where it belongs, one for a missionary after the others, then in a Fund that
  -- the missionary had. Only what is left then stands in a Fund that isn't its own.
  FOR v_pass IN 1 .. 4 LOOP
    FOR v_line IN
      SELECT l.place, l.line ->> 'fund_id' AS fund_id, l.line -> 'also' AS also
        FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS l(line, place)
       WHERE v_pass = 4 OR (l.line ->> 'also' IS NOT NULL) = (v_pass > 1)
       ORDER BY l.place
    LOOP
      FOR v_at IN 1 .. COALESCE(pg_catalog.cardinality(v_funds), 0) LOOP
        CONTINUE WHEN v_pass < 3 AND v_funds[v_at]::TEXT <> v_line.fund_id;
        CONTINUE WHEN v_pass = 3
          AND NOT v_line.also @> pg_catalog.to_jsonb(v_funds[v_at]);
        v_taken := LEAST(v_left[v_line.place], v_held[v_at]);
        CONTINUE WHEN v_taken = 0;
        v_left[v_line.place] := v_left[v_line.place] - v_taken;
        v_held[v_at] := v_held[v_at] - v_taken;
        v_found := v_found || pg_catalog.jsonb_build_object(
          'place', v_line.place, 'own_fund_id', v_line.fund_id, 'fund_id', v_funds[v_at],
          'amount', v_taken, 'moves', v_pass = 4);
      END LOOP;
    END LOOP;
  END LOOP;

  RETURN QUERY
    SELECT f.place, f.own_fund_id, f.fund_id, pg_catalog.sum(f.amount)::BIGINT, f.moves
      FROM (
        SELECT r.place, r.own_fund_id, r.fund_id, r.amount, r.moves
          FROM pg_catalog.jsonb_to_recordset(v_found) AS r(
                 place INTEGER, own_fund_id UUID, fund_id UUID, amount BIGINT, moves BOOLEAN)
         UNION ALL
        SELECT l.place::INTEGER, (l.line ->> 'fund_id')::UUID, (l.line ->> 'fund_id')::UUID,
               v_left[l.place], FALSE
          FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS l(line, place)
         WHERE v_left[l.place] > 0
      ) AS f
     GROUP BY f.place, f.own_fund_id, f.fund_id, f.moves
     ORDER BY f.place, f.moves, f.fund_id;
END;
$function$;

COMMENT ON FUNCTION private.accounting_opening_dispute_funds(UUID, UUID, JSONB, JSONB, JSONB) IS
  'For each line of a dispute step (place counts p_lines from 1), the Fund where the opening has it on the receivable, and the Fund that the gift names now. moves: the two differ, and not because another program Fund was chosen for a missionary. No row when a line has no Fund (AL-3702).';

CREATE FUNCTION private.accounting_opening_dispute_parts(
  p_tenant_id UUID, p_posted_gift_id UUID, p_event TEXT, p_lines JSONB, p_gift_lines JSONB,
  p_held JSONB, p_dispute_role TEXT, p_undecided BOOLEAN, p_unposted JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
DECLARE
  v_fund RECORD;
  v_taken JSONB;
  v_parts JSONB := '[]';
BEGIN
  IF p_lines = '[]'::JSONB OR (
       p_undecided AND p_event IN ('dispute_lost', 'dispute_won_after_loss')) THEN
    RETURN '[]';
  END IF;

  -- The opening has no line of a loss that it holds: its net assets are lower. The gift's terms
  -- say where the money that came back belongs.
  IF p_event = 'dispute_won_after_loss' THEN
    RETURN (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', n.line -> 'posted_gift_line_id',
                 'amount', n.line -> 'amount',
                 'account_role', CASE c.account_role
                   WHEN 'contribution_income' THEN p_dispute_role ELSE c.account_role END,
                 'activity', c.activity,
                 'purpose', CASE WHEN (n.line ->> 'is_fee_cover')::BOOLEAN
                   THEN 'fee_cover' ELSE 'gift' END,
                 'fund_id', t.line -> 'fund_id',
                 'missionary_id', CASE WHEN NOT (n.line ->> 'is_fee_cover')::BOOLEAN
                   THEN t.line ->> 'missionary_id' END,
                 'donor_restriction', c.donor_restriction,
                 'support_condition', c.support_condition)
               ORDER BY n.place)
        FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
        JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
          ON t.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id'
       CROSS JOIN LATERAL private.accounting_gift_line_credit(
         (n.line ->> 'is_fee_cover')::BOOLEAN, t.line ->> 'donor_restriction',
         t.line ->> 'support_condition', t.line ->> 'held_as') AS c);
  END IF;

  -- A win gives back what the receivable holds, Fund by Fund. When the gift stands in another
  -- Fund now, its part goes there.
  IF p_event <> 'dispute_lost' THEN
    RETURN (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', n.line -> 'posted_gift_line_id',
                 'amount', f.amount,
                 'account_role', 'processor_dispute_receivable',
                 'activity', NULL,
                 'purpose', NULL,
                 'fund_id', f.fund_id,
                 'missionary_id', NULL,
                 'donor_restriction', NULL,
                 'support_condition', NULL)
               || CASE WHEN NOT f.moves THEN '{}'::JSONB
                    ELSE pg_catalog.jsonb_build_object('moves_to', pg_catalog.jsonb_build_object(
                      'fund_id', f.own_fund_id,
                      'missionary_id', CASE WHEN NOT (n.line ->> 'is_fee_cover')::BOOLEAN
                        THEN t.line ->> 'missionary_id' END,
                      'purpose', CASE WHEN (n.line ->> 'is_fee_cover')::BOOLEAN
                        THEN 'fee_cover' ELSE 'gift' END,
                      -- Only money that nobody restricted can go by itself.
                      'free', (
                        NOT EXISTS (
                          SELECT 1 FROM pg_catalog.jsonb_array_elements(p_held) AS h(owed)
                           WHERE (h.owed ->> 'fund_id')::UUID = f.fund_id
                             AND (h.owed ->> 'restricted')::BOOLEAN)
                        AND EXISTS (
                          SELECT 1 FROM private.accounting_gift_line_credit(
                            (n.line ->> 'is_fee_cover')::BOOLEAN, t.line ->> 'donor_restriction',
                            t.line ->> 'support_condition', t.line ->> 'held_as') AS c
                           WHERE c.account_role = 'contribution_income'
                             AND c.donor_restriction = 'without_donor_restrictions')))) END
               ORDER BY f.place, f.moves, f.fund_id)
        FROM private.accounting_opening_dispute_funds(
               p_tenant_id, p_posted_gift_id, p_lines, p_gift_lines, p_held) AS f
        JOIN pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
          ON n.place = f.place
        LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
          ON t.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id');
  END IF;

  -- A loss is taken where the opening has the gift, so what the provider owed is gone to the
  -- cent. Its liability goes first, then revenue, as for every loss.
  FOR v_fund IN
    SELECT f.fund_id,
           pg_catalog.jsonb_agg(
             n.line || pg_catalog.jsonb_build_object('amount', f.amount) ORDER BY f.place) AS lines
      FROM private.accounting_opening_dispute_funds(
             p_tenant_id, p_posted_gift_id, p_lines, p_gift_lines, p_held) AS f
      JOIN pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
        ON n.place = f.place
     GROUP BY f.fund_id
     ORDER BY pg_catalog.min(f.place), f.fund_id
  LOOP
    v_taken := private.accounting_refund_parts(
      p_tenant_id, p_posted_gift_id, v_fund.lines, p_dispute_role,
      (
        SELECT pg_catalog.jsonb_agg(
                 CASE WHEN v_fund.lines @> pg_catalog.jsonb_build_array(
                             pg_catalog.jsonb_build_object(
                               'posted_gift_line_id', t.line -> 'posted_gift_line_id'))
                   THEN t.line || pg_catalog.jsonb_build_object(
                          'fund_id', v_fund.fund_id, 'missionary_id', NULL)
                   ELSE t.line END
                 ORDER BY t.place)
          FROM pg_catalog.jsonb_array_elements(p_gift_lines) WITH ORDINALITY AS t(line, place)),
      p_unposted || (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 p.part || pg_catalog.jsonb_build_object(
                   'posted_gift_id', p_posted_gift_id,
                   'net', -(p.part ->> 'amount')::BIGINT)), '[]'::JSONB)
          FROM pg_catalog.jsonb_array_elements(v_parts) AS p(part)));

    IF v_taken IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT v_parts || COALESCE(pg_catalog.jsonb_agg(
             CASE WHEN p.part ->> 'purpose' = 'gift' AND t.line ->> 'missionary_id' IS NOT NULL
               THEN p.part || pg_catalog.jsonb_build_object(
                      'missionary_id', t.line -> 'missionary_id')
               ELSE p.part END
             ORDER BY p.place), '[]'::JSONB)
      INTO v_parts
      FROM pg_catalog.jsonb_array_elements(v_taken) WITH ORDINALITY AS p(part, place)
      LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
        ON t.line -> 'posted_gift_line_id' = p.part -> 'posted_gift_line_id';
  END LOOP;

  RETURN NULLIF(v_parts, '[]'::JSONB);
END;
$function$;

COMMENT ON FUNCTION private.accounting_opening_dispute_parts(UUID, UUID, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, JSONB) IS
  'What a step takes or gives back by line of the gift when the step before it is in the opening balances. moves_to: the Fund that the gift names now, when the opening has it in another one. NULL when a line has no Fund (AL-3702).';

CREATE FUNCTION private.accounting_opening_carries_gift(p_tenant_id UUID, p_posted_gift_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
DECLARE
  v_gift RECORD;
  v_books RECORD;
  v_held JSONB;
  v_total BIGINT;
  v_terms JSONB;
  v_lines JSONB;
BEGIN
  SELECT g.donation_id, g.legal_entity_id, g.amount INTO v_gift
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_posted_gift_id
     AND EXISTS (
       SELECT 1 FROM public.gift_disputes AS c
        WHERE c.tenant_id = g.tenant_id AND c.donation_id = g.donation_id);

  IF NOT FOUND THEN
    RETURN FALSE;
  END IF;

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'fund_id', h.fund_id, 'amount', h.amount) ORDER BY h.fund_id),
         pg_catalog.sum(h.amount)::BIGINT
    INTO v_held, v_total
    FROM (
      SELECT o.fund_id, pg_catalog.sum(o.amount)::BIGINT AS amount
        FROM private.accounting_opening_disputes(
               p_tenant_id, v_gift.legal_entity_id, v_gift.donation_id) AS o
       GROUP BY o.fund_id
    ) AS h;

  IF v_total IS NULL THEN
    RETURN FALSE;
  END IF;

  SELECT p.opening_date, COALESCE(d.tax_time_zone, 'UTC') AS zone INTO v_books
    FROM private.accounting_books_state(p_tenant_id, v_gift.legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = p_tenant_id
     AND p.legal_entity_id = v_gift.legal_entity_id
     AND p.preparation = b.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
     AND d.outcome = 'approved';

  -- What a refund or a lost dispute took before the opening isn't in the opening by name, so
  -- nobody can tell such a gift from one that is missing there.
  IF EXISTS (
    SELECT 1 FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.posted_gift_id = p_posted_gift_id
       AND (private.gift_change_happened_at(e) AT TIME ZONE v_books.zone)::DATE
             < v_books.opening_date
  ) THEN
    RETURN FALSE;
  END IF;

  IF v_total >= v_gift.amount THEN
    RETURN TRUE;
  END IF;

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'posted_gift_line_id', t.id,
           'missionary_id', t.missionary_id,
           'fund_id', CASE WHEN t.missionary_id IS NULL THEN t.fund_id
             ELSE private.accounting_program_fund(
               p_tenant_id, v_gift.legal_entity_id, t.missionary_id, NULL) END))
    INTO v_terms
    FROM private.posted_gift_line_targets AS t
   WHERE t.tenant_id = p_tenant_id
     AND t.posted_gift_id = p_posted_gift_id;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('posted_gift_line_id', s.line_id, 'amount', s.cents::BIGINT)
           ORDER BY s.line_id)
    INTO v_lines
    FROM pg_catalog.jsonb_each_text(private.accounting_opening_dispute_shares(
           p_tenant_id, v_gift.legal_entity_id, p_posted_gift_id, v_books.opening_date, v_total,
           NULL)) AS s(line_id, cents);

  -- A cent for each line can fall on another Fund by rounding.
  RETURN (
    SELECT COALESCE(pg_catalog.sum(f.amount) FILTER (WHERE f.moves), 0)
             <= pg_catalog.jsonb_array_length(v_lines)
           AND pg_catalog.count(*) > 0
      FROM private.accounting_opening_dispute_funds(
             p_tenant_id, p_posted_gift_id, v_lines, v_terms, v_held) AS f);
END;
$function$;

COMMENT ON FUNCTION private.accounting_opening_carries_gift(UUID, UUID) IS
  'Whether the opening balances hold this gift because they carry its dispute: the whole gift, or a part of it in the Funds that the gift names. Asked for a gift that Giving posted only after the approval (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_dispute_steps_not_booked(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT
)
RETURNS TABLE (
  gift_dispute_id UUID, step INTEGER, kind TEXT, happened_on DATE, amount BIGINT, donation_id UUID,
  posted_gift_id UUID
)
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  WITH books AS MATERIALIZED (
    SELECT p.opening_date, d.decided_at, COALESCE(d.tax_time_zone, 'UTC') AS zone
      FROM private.accounting_native_preparations AS p
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  ), carried AS MATERIALIZED (
    SELECT o.gift_dispute_id, o.step, pg_catalog.sum(o.amount)::BIGINT AS amount
      FROM private.accounting_opening_disputes(p_tenant_id, p_legal_entity_id, NULL) AS o
     GROUP BY o.gift_dispute_id, o.step
  )
  SELECT s.gift_dispute_id, s.step, s.kind,
         CASE WHEN c.step = s.step - 1 AND (s.happened_at AT TIME ZONE o.zone)::DATE < o.opening_date
              THEN (s.applied_happened_at AT TIME ZONE o.zone)::DATE
              ELSE (s.happened_at AT TIME ZONE o.zone)::DATE END,
         CASE WHEN c.step = s.step - 1 THEN c.amount
              WHEN s.kind IN ('lost', 'lost_more', 'won_after_loss') THEN COALESCE(w.amount, 0)
              ELSE s.gift_cents END,
         d.donation_id, g.id
    FROM books AS o
    JOIN private.effective_gift_dispute_steps AS s
      ON s.tenant_id = p_tenant_id
    JOIN public.gift_disputes AS d
      ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
    LEFT JOIN public.posted_gifts AS g
      ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
    LEFT JOIN private.effective_gift_dispute_steps AS b
      ON b.tenant_id = s.tenant_id
     AND b.gift_dispute_id = s.gift_dispute_id
     AND b.step = s.step - 1
    LEFT JOIN carried AS c
      ON c.gift_dispute_id = s.gift_dispute_id
    LEFT JOIN LATERAL (
      SELECT pg_catalog.min(l.created_at) AS written_at,
             pg_catalog.abs(pg_catalog.sum(l.amount_delta_cents))::BIGINT AS amount
        FROM public.posted_gift_entries AS l
       WHERE l.tenant_id = s.tenant_id
         AND l.posted_gift_id = g.id
         AND l.entry_kind = CASE s.kind WHEN 'lost' THEN 'dispute_reversal'
                              WHEN 'lost_more' THEN 'dispute_reversal'
                              WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
         AND pg_catalog.split_part(l.source_key, '/', 1) = d.dispute_id
         -- A later take names its step between the dispute and the line.
         AND CASE s.kind
               WHEN 'lost' THEN pg_catalog.split_part(l.source_key, '/', 3) = ''
               WHEN 'lost_more' THEN pg_catalog.split_part(l.source_key, '/', 3) <> ''
                 AND pg_catalog.split_part(l.source_key, '/', 2) = s.step::TEXT
               ELSE TRUE END
     ) AS w ON true
    -- Only the opening can hold a dispute of a gift that was never posted.
   WHERE CASE WHEN g.id IS NULL THEN c.step IS NOT NULL
           ELSE g.legal_entity_id = p_legal_entity_id END
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = s.tenant_id
          AND i.gift_dispute_id = s.gift_dispute_id
          AND i.source_revision = s.step)
     -- The same rule as the list of what waits (private.accounting_refund_facts_stored), so
     -- that nobody is sent to an empty one.
     AND CASE WHEN c.step = s.step - 1 THEN TRUE
           WHEN w.written_at IS NOT NULL THEN s.kind IN ('lost', 'lost_more') OR b.kind IN ('lost', 'lost_more')
           WHEN s.kind = 'lost' THEN
             b.kind = 'opened' AND b.gift_cents > 0 AND b.line_shares IS NOT NULL
           WHEN s.kind IN ('won', 'called_off') AND b.recorded_at < o.decided_at
                AND (b.happened_at AT TIME ZONE o.zone)::DATE < o.opening_date THEN FALSE
           ELSE s.kind NOT IN ('won_after_loss', 'lost_more') AND s.gift_cents > 0 AND s.line_shares IS NOT NULL
         END
     -- What the opening holds is in the books.
     AND CASE WHEN c.step >= s.step THEN FALSE
           WHEN c.step = s.step - 1 THEN TRUE
           WHEN GREATEST(w.written_at, s.recorded_at) >= o.decided_at THEN TRUE
           WHEN (s.happened_at AT TIME ZONE o.zone)::DATE < o.opening_date THEN FALSE
           ELSE NOT private.gift_dispute_over_before(
             d, s.step, o.opening_date, o.zone, o.decided_at) END;
$function$;

COMMENT ON FUNCTION private.accounting_dispute_steps_not_booked(UUID, UUID, BIGINT) IS
  'The steps of disputes that have something to book in these books and have no entry yet. posted_gift_id is NULL for a gift that was never posted: only the opening can hold its dispute (AL-3702).';

CREATE FUNCTION private.accounting_gift_changes_not_booked(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT
)
RETURNS TABLE (posted_gift_id UUID, what TEXT)
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  WITH books AS MATERIALIZED (
    SELECT p.opening_date, d.decided_at, COALESCE(d.tax_time_zone, 'UTC') AS zone
      FROM private.accounting_native_preparations AS p
      JOIN private.accounting_native_decisions AS d
        ON d.tenant_id = p.tenant_id
       AND d.legal_entity_id = p.legal_entity_id
       AND d.preparation = p.preparation
     WHERE p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  )
  SELECT l.posted_gift_id, 'refund'
    FROM books AS o
    JOIN public.posted_gift_entries AS l
      ON l.tenant_id = p_tenant_id
     AND l.legal_entity_id = p_legal_entity_id
     AND l.entry_kind IN ('refund_reversal', 'refund_reinstatement')
   WHERE NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS b
        WHERE b.tenant_id = l.tenant_id
          AND b.posted_gift_id = l.posted_gift_id
          AND b.source_fact_id = private.accounting_refund_fact_id(
            l.posted_gift_id, l.source_key, l.entry_kind))
     -- What the opening holds is in the books.
     AND NOT (l.created_at < o.decided_at
              AND (private.gift_change_happened_at(l) AT TIME ZONE o.zone)::DATE < o.opening_date)
   GROUP BY l.posted_gift_id
  HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
   UNION
  SELECT s.posted_gift_id, 'dispute'
    FROM private.accounting_dispute_steps_not_booked(
           p_tenant_id, p_legal_entity_id, p_native_preparation) AS s
   WHERE s.posted_gift_id IS NOT NULL
   UNION
  -- A loss that has no kept step. The list can't show it, but it lowered its gift.
  SELECT l.posted_gift_id, 'dispute'
    FROM books AS o
    JOIN public.posted_gift_entries AS l
      ON l.tenant_id = p_tenant_id
     AND l.legal_entity_id = p_legal_entity_id
     AND l.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')
    JOIN public.posted_gifts AS g
      ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
   WHERE NOT EXISTS (
       SELECT 1
         FROM public.gift_disputes AS d
         JOIN private.gift_dispute_steps AS s
           ON s.tenant_id = d.tenant_id AND s.gift_dispute_id = d.id AND s.kind = 'lost'
        WHERE d.tenant_id = l.tenant_id
          AND d.donation_id = g.donation_id
          AND d.dispute_id = pg_catalog.split_part(l.source_key, '/', 1))
     AND NOT (l.created_at < o.decided_at
              AND (private.gift_change_happened_at(l) AT TIME ZONE o.zone)::DATE < o.opening_date)
   GROUP BY l.posted_gift_id
  HAVING pg_catalog.sum(l.amount_delta_cents) <> 0;
$function$;

COMMENT ON FUNCTION private.accounting_gift_changes_not_booked(UUID, UUID, BIGINT) IS
  'The posted gifts with a refund or a dispute that these books have no entry of. What counts them and what lists them ask here, so both say the same (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_dispute_standing(
  p_tenant_id UUID, p_gift_dispute_id UUID
)
RETURNS TABLE (fund_id UUID, amount BIGINT)
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT o.fund_id, pg_catalog.sum(o.amount)::BIGINT
    FROM (
      SELECT l.fund_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
        FROM private.accounting_posting_intents AS i
        JOIN private.accounting_entries AS e
          ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
       WHERE i.tenant_id = p_tenant_id
         AND i.gift_dispute_id = p_gift_dispute_id
         AND l.account_role = 'processor_dispute_receivable'
       UNION ALL
      SELECT c.fund_id, c.amount
        FROM (
          SELECT DISTINCT d.donation_id, e.legal_entity_id
            FROM public.gift_disputes AS d
            JOIN private.accounting_entries AS e
              ON e.tenant_id = d.tenant_id AND e.origin = 'opening'
           WHERE d.tenant_id = p_tenant_id AND d.id = p_gift_dispute_id
        ) AS k
       CROSS JOIN LATERAL private.accounting_opening_disputes(
         p_tenant_id, k.legal_entity_id, k.donation_id) AS c
       WHERE c.gift_dispute_id = p_gift_dispute_id
    ) AS o
   GROUP BY o.fund_id
  HAVING pg_catalog.sum(o.amount) <> 0;
$function$;

COMMENT ON FUNCTION private.accounting_dispute_standing(UUID, UUID) IS
  'What stands on processor_dispute_receivable for this dispute, by Fund: the entries of its steps and what the opening balances hold for it. No row when nothing does, which must be so after every end (AL-3702).';

CREATE FUNCTION private.accounting_opening_covers_gift_stored(
  p_tenant_id UUID, p_posted_gift_id UUID, p_opening_date DATE, p_approved_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT EXISTS (
    SELECT 1 FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_posted_gift_id
       AND g.gift_date < p_opening_date
       AND CASE WHEN g.created_at < p_approved_at THEN TRUE
             ELSE private.accounting_opening_carries_gift(p_tenant_id, g.id) END
  );
$function$;

COMMENT ON FUNCTION private.accounting_opening_covers_gift_stored(UUID, UUID, DATE, TIMESTAMPTZ) IS
  'Whether the opening balances could hold a gift: it is dated before the opening, and Giving had posted it before the approval, or the opening carries its dispute. The one place that answers this. The checks at commit, where no command is running, ask it (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_opening_covers_gift(
  p_tenant_id UUID, p_posted_gift_id UUID, p_opening_date DATE, p_approved_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN private.accounting_opening_covers_gift_stored(
    p_tenant_id, p_posted_gift_id, p_opening_date, p_approved_at);
END;
$function$;

COMMENT ON FUNCTION private.accounting_opening_covers_gift(UUID, UUID, DATE, TIMESTAMPTZ) IS
  'private.accounting_opening_covers_gift_stored() for a command: only for the organization it entered. A refund of a gift that is neither in the opening nor in an entry waits (AL-1091).';

CREATE OR REPLACE FUNCTION private.accounting_gift_disputes(
  p_tenant_id UUID, p_legal_entity_id UUID, p_from DATE
)
RETURNS TABLE (
  posted_gift_id UUID, donation_id UUID, gift_date DATE, status TEXT, currency TEXT, amount BIGINT,
  opened_on DATE, last_change_on DATE
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gift_disputes: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  -- A backdated decision or late withdrawal can put the effective day after observed_at.
  -- Only those keys need a second look. OFFSET 0 keeps ordinary old decisions out of the
  -- provider lookup, and gift_dispute_open_at checks the actual hold at the cutoff.
  RETURN QUERY
    SELECT k.gift_id, k.given_id, k.given_on, (k.held).status, (k.held).currency,
           (k.held).amount_cents, o.opened_on, o.last_change_on
      FROM (
        SELECT c AS held, g.id AS gift_id, d.id AS given_id,
               COALESCE(g.gift_date, d.gift_date) AS given_on, z.zone
          FROM (
            SELECT COALESCE((
              SELECT le.tax_time_zone FROM public.legal_entities AS le
               WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
            ), 'UTC') AS zone
          ) AS z
         CROSS JOIN public.gift_disputes AS c
          JOIN public.donations AS d
            ON d.tenant_id = c.tenant_id AND d.id = c.donation_id
          LEFT JOIN public.posted_gifts AS g
            ON g.tenant_id = c.tenant_id AND g.donation_id = c.donation_id
         WHERE c.tenant_id = p_tenant_id
           AND COALESCE(g.legal_entity_id, d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
           AND c.status <> 'warning'
           AND (p_from IS NULL OR c.status = 'open' OR (c.observed_at AT TIME ZONE z.zone)::DATE >= p_from
                OR (p_from <> 'infinity' AND EXISTS (
                  SELECT 1 FROM private.gift_dispute_date_checks AS q
                   WHERE q.tenant_id = c.tenant_id AND q.gift_dispute_id = c.id)))
        OFFSET 0
      ) AS k
     CROSS JOIN LATERAL (
       SELECT h.opened_on, h.last_change_on
         FROM private.gift_dispute_open_at(k.held, p_from, k.zone, NULL) AS h
        WHERE p_from IS NOT NULL
       UNION ALL
       -- With no cutoff this is the current history. After a prevention only the
       -- withdrawal for the new hold dates it, even when it is the first recorded step.
       SELECT (COALESCE((
                SELECT private.gift_dispute_hold_day(s)
                  FROM private.gift_dispute_steps AS s
                 WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = (k.held).id
                   AND s.kind = 'opened' AND s.after_close
                 ORDER BY s.step DESC LIMIT 1
              ), t.opened_at) AT TIME ZONE k.zone)::DATE,
              (t.changed_at AT TIME ZONE k.zone)::DATE
         FROM private.gift_dispute_days(k.held) AS t
        WHERE p_from IS NULL AND t.opened_at IS NOT NULL
          AND ((k.held).status <> 'closed' OR EXISTS (
            SELECT 1 FROM private.gift_dispute_steps AS s
             WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = (k.held).id
               AND s.kind = 'called_off'))
     ) AS o;
END;
$function$;

COMMENT ON FUNCTION private.accounting_gift_disputes(UUID, UUID, DATE) IS
  'The disputes whose money the provider still held as the day p_from began, in the time zone of the entity: also one that ended on that day or later. status and last_change_on say how it stands now. NULL reads the history without a cutoff (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_posted_gifts_changed(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_before DATE
)
RETURNS BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_opening DATE;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation;

  RETURN (
    WITH not_booked AS MATERIALIZED (
      SELECT DISTINCT n.posted_gift_id
        FROM private.accounting_gift_changes_not_booked(
               p_tenant_id, p_legal_entity_id, p_native_preparation) AS n
    )
    SELECT pg_catalog.count(*) + (
             SELECT pg_catalog.count(*)
               FROM not_booked AS n
               JOIN public.posted_gifts AS g
                 ON g.tenant_id = p_tenant_id AND g.id = n.posted_gift_id
               LEFT JOIN public.payment_account_bindings AS b
                 ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
              WHERE g.gift_date < v_opening
                AND NOT g.recorded_outside_asym
                AND (b.livemode IS NOT FALSE
                     OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE))
      FROM private.accounting_entries AS e
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < p_before
       AND i.source_event = 'gift_posted'
       AND i.posted_gift_id IN (
         SELECT n.posted_gift_id FROM not_booked AS n
          UNION ALL
         SELECT l.posted_gift_id
           FROM public.posted_gift_entries AS l
          WHERE l.tenant_id = p_tenant_id
          GROUP BY l.posted_gift_id
         HAVING pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off', 'correction_delta'))
          UNION ALL
         SELECT s.posted_gift_id
           FROM public.posted_gift_successors AS s
          WHERE s.tenant_id = p_tenant_id
            AND s.action <> 'anonymity_correction'
          UNION ALL
         SELECT f.posted_gift_id
           FROM public.contribution_dating_facts AS f
          WHERE f.tenant_id = p_tenant_id
            AND f.revision > 1)
  );
END;
$function$;

CREATE OR REPLACE FUNCTION private.close_ended_disputes(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_month DATE,
  OUT state TEXT, OUT found BIGINT, OUT amount BIGINT, OUT items JSONB
)
RETURNS RECORD
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_count ALIAS FOR $6;
  v_end DATE := (p_month + INTERVAL '1 month')::DATE;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  WITH waiting AS (
    SELECT s.gift_dispute_id AS id, pg_catalog.min(s.happened_on) AS since,
           (pg_catalog.array_agg(s.amount ORDER BY s.step))[1] AS cents
      FROM private.accounting_dispute_steps_not_booked(
             p_tenant_id, p_legal_entity_id, p_native_preparation) AS s
     WHERE s.happened_on < v_end
     GROUP BY s.gift_dispute_id
  ), booked AS MATERIALIZED (
    SELECT i.gift_dispute_id AS id, i.source_revision AS step, i.source_event AS event,
           e.entry_date,
           COALESCE((
             SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
               FROM private.accounting_entry_lines AS l
              WHERE l.tenant_id = e.tenant_id
                AND l.entry_id = e.id
                AND l.account_role = 'processor_dispute_receivable'), 0) AS cents
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
     WHERE i.tenant_id = p_tenant_id
       AND i.gift_dispute_id IS NOT NULL
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.entry_date < v_end
  ), owed AS (
    SELECT o.id, pg_catalog.sum(o.cents)::BIGINT AS cents
      FROM (
        SELECT b.id, b.cents FROM booked AS b
         UNION ALL
        SELECT c.gift_dispute_id, c.amount
          FROM private.accounting_opening_disputes(p_tenant_id, p_legal_entity_id, NULL) AS c
      ) AS o
     GROUP BY o.id
    HAVING pg_catalog.sum(o.cents) <> 0
  ), ended AS (
    -- An end that is booked in a later month doesn't hold this one up: the provider still
    -- owed the money in these books.
    SELECT o.id, l.entry_date AS since, o.cents
      FROM owed AS o
     CROSS JOIN LATERAL (
       SELECT b.event, b.entry_date FROM booked AS b
        WHERE b.id = o.id
        ORDER BY b.step DESC
        LIMIT 1
     ) AS l
     WHERE l.event <> 'dispute_opened'
  ), problem AS (
    SELECT w.id, w.since, w.cents, 'step_not_booked' AS what FROM waiting AS w
     UNION ALL
    SELECT e.id, e.since, e.cents, 'still_owed' FROM ended AS e
     WHERE NOT EXISTS (SELECT 1 FROM waiting AS w WHERE w.id = e.id)
  ), counted AS MATERIALIZED (
    SELECT p.*, d.donation_id,
           pg_catalog.row_number() OVER (ORDER BY p.since, p.id) AS place
      FROM problem AS p
      JOIN public.gift_disputes AS d
        ON d.tenant_id = p_tenant_id AND d.id = p.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
     WHERE g.recorded_outside_asym IS NOT TRUE
       AND (d.livemode
            OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
  )
  SELECT CASE WHEN pg_catalog.count(*) = 0 THEN 'clear' ELSE 'open' END,
         pg_catalog.count(*), pg_catalog.sum(c.cents)::BIGINT,
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'kind', 'dispute', 'id', c.donation_id, 'date', c.since, 'amount', c.cents,
             'what', c.what)
           ORDER BY c.place) FILTER (WHERE c.place <= 20), '[]'::JSONB)
    INTO state, v_count, amount, items
    FROM counted AS c;
END;
$function$;

COMMENT ON FUNCTION private.close_ended_disputes(UUID, UUID, BIGINT, DATE) IS
  'Hard close, disputes: a step until the end of the month that isn''t booked, and a dispute whose end is booked while processor_dispute_receivable still holds money for it. One item for each dispute; its id is the page of the gift (AL-3702).';

REVOKE ALL ON FUNCTION private.accounting_gifts_left_stored(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.gift_dispute_over_before(public.gift_disputes, INTEGER, DATE, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.gift_dispute_open_at(public.gift_disputes, DATE, TEXT, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.accounting_opening_disputes(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.accounting_opening_dispute_shares(UUID, UUID, UUID, DATE, BIGINT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.accounting_opening_dispute_funds(UUID, UUID, JSONB, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_dispute_funds(UUID, UUID, JSONB, JSONB, JSONB)
  TO tenant_guard;
REVOKE ALL ON FUNCTION private.accounting_opening_dispute_parts(UUID, UUID, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_dispute_parts(UUID, UUID, TEXT, JSONB, JSONB, JSONB, TEXT, BOOLEAN, JSONB)
  TO tenant_guard;
REVOKE ALL ON FUNCTION private.accounting_opening_carries_gift(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.accounting_opening_covers_gift_stored(UUID, UUID, DATE, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.accounting_dispute_steps_not_booked(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.accounting_gift_changes_not_booked(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
-- Only the check at commit asks it, as the owner.
REVOKE ALL ON FUNCTION private.accounting_dispute_standing(UUID, UUID) FROM tenant_guard;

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
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 1,
       $old$  ), found AS (
    SELECT private.accounting_refund_fact_id(
$old$,
       $new$  ), carried AS MATERIALIZED (
    -- What the opening holds for a dispute that was open then, with the step that opened it.
    SELECT o.gift_dispute_id, o.step, pg_catalog.sum(o.amount)::BIGINT AS total,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'fund_id', o.fund_id, 'amount', o.amount, 'restricted', o.restricted)
             ORDER BY o.fund_id) AS held
      FROM (
        SELECT g.donation_id FROM public.posted_gifts AS g
         WHERE g.tenant_id = p_tenant_id
           AND g.id = p_posted_gift_id
           AND EXISTS (
             SELECT 1 FROM public.gift_disputes AS d
              WHERE d.tenant_id = g.tenant_id AND d.donation_id = g.donation_id)
         UNION ALL
        SELECT NULL
         WHERE p_posted_gift_id IS NULL
           AND EXISTS (
             SELECT 1 FROM private.gift_dispute_steps AS s WHERE s.tenant_id = p_tenant_id)
      ) AS w
     CROSS JOIN LATERAL private.accounting_opening_disputes(
       p_tenant_id, p_legal_entity_id, w.donation_id) AS o
     GROUP BY o.gift_dispute_id, o.step
  ), found AS (
    SELECT private.accounting_refund_fact_id(
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 2,
       $old$             ELSE q.cents_before > 0 AND q.shared_before END AS follows,
           CASE WHEN q.step IS NULL THEN NULL
$old$,
       $new$             ELSE q.cents_before > 0 AND q.shared_before END
             AND q.held_before IS NOT TRUE AS follows,
           CASE WHEN q.step IS NULL OR q.ends_the_opening THEN NULL
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 3,
       $old$        SELECT p.*,
               pg_catalog.min(p.written_in_turn) OVER (
                 steps ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS placed_at,
$old$,
       $new$        SELECT p.*,
               pg_catalog.lag(p.step_held) OVER steps AS held_before,
               -- The first step after what the opening holds: the end of a dispute that was open
               -- then, or a win after a loss that lowered its net assets.
               COALESCE(CASE p.entry_kind
                 WHEN 'dispute_opened' THEN FALSE
                 WHEN 'dispute_won_after_loss' THEN
                   p.one_entry IS NOT NULL
                   AND pg_catalog.lag(p.entry_kind) OVER steps = 'dispute_lost'
                   AND pg_catalog.lag(p.step_held) OVER steps
                 ELSE p.carried_step = p.step - 1 END, FALSE) AS ends_the_opening,
               pg_catalog.min(p.written_in_turn) OVER (
                 steps ROWS BETWEEN CURRENT ROW AND UNBOUNDED FOLLOWING) AS placed_at,
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 4,
       $old$                            ORDER BY f.last_number, f.recorded_at, f.id) END AS written_in_turn
              FROM found AS f
$old$,
       $new$                            ORDER BY f.last_number, f.recorded_at, f.id) END AS written_in_turn,
                   c.step AS carried_step, c.total AS carried_total, c.held AS carried_held,
                   CASE WHEN f.step IS NULL THEN NULL
                        WHEN c.step >= f.step THEN TRUE
                        WHEN GREATEST(f.recorded_at, f.accepted_at) >= p_approved_at THEN FALSE
                        WHEN (f.written_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date
                          THEN TRUE
                        ELSE (
                          SELECT private.gift_dispute_over_before(
                                   d, f.step, p_opening_date, v_opening_zone, p_approved_at)
                            FROM public.gift_disputes AS d
                           WHERE d.tenant_id = p_tenant_id AND d.id = f.dispute_id)
                   END AS step_held
              FROM found AS f
              LEFT JOIN carried AS c ON c.gift_dispute_id = f.dispute_id
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 5,
       $old$     -- The way a dispute that was opened without shares ended took nothing either.
     WHERE (q.entry_kind IN ('dispute_won', 'dispute_called_off') AND NOT q.shared) IS NOT TRUE
$old$,
       $new$     -- The way a dispute that was opened without shares ended took nothing either, nor did that
     -- of one that began before the opening and that no line of it holds.
     WHERE q.ends_the_opening
        OR (q.entry_kind IN ('dispute_won', 'dispute_called_off')
            AND (NOT q.shared OR q.held_before)) IS NOT TRUE
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 6,
       $old$           CASE WHEN f.recorded_at >= p_approved_at THEN FALSE
$old$,
       $new$           CASE WHEN f.step IS NOT NULL THEN f.step_held
                WHEN f.recorded_at >= p_approved_at THEN FALSE
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 7,
       $old$                -- A step has the provider's own time already.
                WHEN f.step IS NOT NULL THEN FALSE
                ELSE COALESCE((
$old$,
       $new$                ELSE COALESCE((
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 8,
       $old$           'before_event', CASE WHEN b.before_id IS NOT NULL THEN a.kind_before END,
$old$,
       $new$           'before_event', CASE WHEN b.before_id IS NOT NULL THEN a.kind_before END,
           -- What the opening holds of it, which this step ends.
           'opening', CASE WHEN a.ends_the_opening THEN CASE a.entry_kind
             WHEN 'dispute_won_after_loss' THEN '[]'::JSONB ELSE a.carried_held END END,
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 9,
       $old$     SELECT k.amount_cents AS disputed,$old$,
       $new$     SELECT CASE WHEN a.ends_the_opening THEN GREATEST(k.amount_cents, h.amount)
              ELSE k.amount_cents END AS disputed,$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 10,
       $old$          FROM pg_catalog.jsonb_each_text(k.line_shares) AS c(line_id, cents)
$old$,
       $new$          FROM pg_catalog.jsonb_each_text(
                 CASE WHEN a.ends_the_opening AND k.kind IN ('won', 'called_off')
                   THEN private.accounting_opening_dispute_shares(
                     p_tenant_id, p_legal_entity_id, a.gift_id, p_opening_date, a.carried_total,
                     k.line_shares)
                   ELSE k.line_shares END) AS c(line_id, cents)
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 11,
       $old$        -- A dispute that was called off before the opening left nothing there. What came after
        -- it begins anew. So does what a lost dispute took later: the opening has the gift
        -- without what the loss took.
        AND ((k.kind = 'called_off' OR a.entry_kind = 'dispute_lost_more')
             AND k.recorded_at < p_approved_at
             AND (k.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date) IS NOT TRUE
$old$,
       $new$        AND (a.entry_kind = 'dispute_lost_more'
             AND k.recorded_at < p_approved_at
             AND (k.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date) IS NOT TRUE
$new$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 12,
       $old$           COALESCE(w.recorded_at, s.recorded_at), s.happened_at, COALESCE(w.last_number, 0),
$old$,
       $new$           COALESCE(w.recorded_at, s.recorded_at),
           -- A corrected day learned after approval cannot move the end into the opening
           -- that still carries the receivable. Keep the applied day in that case.
           CASE WHEN (s.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date
                     AND EXISTS (SELECT 1 FROM carried AS c
                                  WHERE c.gift_dispute_id = s.gift_dispute_id AND c.step = s.step - 1)
                THEN s.applied_happened_at ELSE s.happened_at END,
           COALESCE(w.last_number, 0),
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean,text)', 1,
       $old$             'before_event', f.dispute -> 'before_event',
$old$,
       $new$             'before_event', f.dispute -> 'before_event',
             'opening', f.dispute -> 'opening',
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean,text)', 2,
       $old$    parts := CASE
$old$,
       $new$    parts := CASE
      WHEN v_change ->> 'opening' IS NOT NULL THEN private.accounting_opening_dispute_parts(
        p_tenant_id, p_posted_gift_id, v_event, v_change -> 'lines', p_gift_lines,
        v_change -> 'opening', p_dispute_role, p_undecided, v_unposted)
$new$),
      ('private.accounting_refund_turns(uuid,uuid,date,timestamp with time zone,uuid,text,jsonb,boolean,text)', 3,
       $old$    held := '[]';

    IF v_event = 'dispute_lost' AND$old$,
       $new$    held := '[]';

    IF v_event = 'dispute_lost' AND v_change ->> 'opening' IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(o.owed OPERATOR(pg_catalog.-) 'restricted' ORDER BY o.place)
        INTO held
        FROM pg_catalog.jsonb_array_elements(v_change -> 'opening')
               WITH ORDINALITY AS o(owed, place);
    ELSIF v_event = 'dispute_lost' AND$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $old$  v_dispute_role TEXT;
$old$,
       $new$  v_dispute_role TEXT;
  v_opening_sha256 TEXT;
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 2,
       $old$  SELECT p.preparation, p.opening_date, d.decided_at
    INTO native_preparation, opening_date, approved_at
$old$,
       $new$  SELECT p.preparation, p.opening_date, d.decided_at, p.content_sha256
    INTO native_preparation, opening_date, approved_at, v_opening_sha256
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 3,
       $old$    ELSIF v_gift.id IS NULL AND NOT private.accounting_opening_covers_gift(
$old$,
       $new$    ELSIF v_gift.id IS NULL AND v_fact.dispute ->> 'opening' IS NULL
          AND NOT private.accounting_opening_covers_gift(
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 4,
       $old$               WHERE t.turn ->> 'refund_id' = v_before::TEXT) THEN
        SELECT CASE WHEN r.in_the_opening THEN 'dispute_open_at_the_opening'
                    ELSE 'dispute_step_first' END
          INTO v_reason
          FROM private.accounting_refund_facts(
            p_tenant_id, p_legal_entity_id, opening_date, approved_at, ARRAY[v_before], NULL,
            v_fact.posted_gift_id) AS r;
      ELSIF v_fact.event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more')
            AND v_known ->> 'waits_for' IS NOT NULL THEN
$old$,
       $new$               WHERE t.turn ->> 'refund_id' = v_before::TEXT) THEN
        v_reason := 'dispute_step_first';
      ELSIF v_known ->> 'waits_for' IS NOT NULL AND (
              v_fact.event IN ('refund', 'dispute_opened', 'dispute_lost', 'dispute_lost_more')
              -- The terms say where money goes that comes back to a gift of the opening.
              OR v_fact.dispute ->> 'opening' IS NOT NULL AND (
                v_turn IS NULL
                OR v_fact.event = 'dispute_won_after_loss'
                OR v_turn -> 'parts' @> '[{"moves_to": {}}]')) THEN
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 5,
       $old$         WHERE p.part ->> 'donor_restriction' = 'with_donor_restrictions'
      ) THEN
$old$,
       $new$         WHERE p.part ->> 'donor_restriction' = 'with_donor_restrictions'
            OR p.part #>> '{moves_to,free}' = 'false'
      ) THEN
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 6,
       $old$               || CASE WHEN v_fact.event = 'dispute_lost_more'$old$,
       $new$               || CASE WHEN v_turn -> 'parts' @> '[{"moves_to": {}}]' THEN
                    pg_catalog.jsonb_build_object('moves', (
                      SELECT pg_catalog.jsonb_agg(
                               pg_catalog.jsonb_build_object(
                                 'from_fund_id', m.from_fund_id, 'from_fund_name', a.name,
                                 'fund_id', m.fund_id, 'fund_name', b.name,
                                 'amount', m.amount)
                               ORDER BY m.place)
                        FROM (
                          SELECT p.part ->> 'fund_id' AS from_fund_id,
                                 p.part #>> '{moves_to,fund_id}' AS fund_id,
                                 pg_catalog.sum((p.part ->> 'amount')::BIGINT) AS amount,
                                 pg_catalog.min(p.place) AS place
                            FROM pg_catalog.jsonb_array_elements(v_turn -> 'parts')
                                   WITH ORDINALITY AS p(part, place)
                           WHERE p.part ->> 'moves_to' IS NOT NULL
                           GROUP BY 1, 2
                        ) AS m
                        LEFT JOIN public.funds AS a
                          ON a.tenant_id = p_tenant_id AND a.id = m.from_fund_id::UUID
                         AND a.missionary_id IS NULL AND a.fund_kind <> 'missionary'
                        LEFT JOIN public.funds AS b
                          ON b.tenant_id = p_tenant_id AND b.id = m.fund_id::UUID
                         AND b.missionary_id IS NULL AND b.fund_kind <> 'missionary'))
                    ELSE '{}'::JSONB END
               || CASE WHEN v_fact.event = 'dispute_lost_more'$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 7,
       $old$      'before_id', CASE WHEN v_fact.dispute IS NOT NULL THEN v_before END,
$old$,
       $new$      'before_id', CASE WHEN v_fact.dispute IS NOT NULL THEN v_before END,
      'ends_the_opening', v_fact.dispute ->> 'opening' IS NOT NULL,
$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 8,
       $old$                   WHERE b.intent -> 'refund_id' = v_item -> 'before_id'))),
$old$,
       $new$                   WHERE b.intent -> 'refund_id' = v_item -> 'before_id')))
              || CASE WHEN (v_item ->> 'ends_the_opening')::BOOLEAN
                   THEN pg_catalog.jsonb_build_object('opening_sha256', v_opening_sha256)
                   ELSE '{}'::JSONB END,
$new$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 1,
       $old$    FROM pg_catalog.jsonb_each(p_facts OPERATOR(pg_catalog.-) 'taken_before') AS f(name, value);
$old$,
       $new$    -- A step that ends what the opening holds names the opening in place of a step before it.
    FROM pg_catalog.jsonb_each(
           p_facts OPERATOR(pg_catalog.-) 'taken_before' OPERATOR(pg_catalog.-) 'opening_sha256') AS f(name, value);
$new$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 2,
       $old$                 ELSE l.line ->> 'account_role' = 'processor_dispute_receivable' END) IS TRUE), TRUE)
$old$,
       $new$                 ELSE l.line ->> 'account_role' = 'processor_dispute_receivable' END
           AND (l.line ->> 'moves_to' IS NULL
                OR (v_event IN ('dispute_won', 'dispute_called_off')
                    AND p_facts ->> 'opening_sha256' IS NOT NULL
                    AND (l.line #>> '{moves_to,free}')::BOOLEAN
                    AND l.line #>> '{moves_to,purpose}' IN ('gift', 'fee_cover')
                    AND l.line #>> '{moves_to,fund_id}' <> l.line ->> 'fund_id'))) IS TRUE), TRUE)
$new$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 3,
       $old$      AND (NOT v_returns OR p_facts ->> 'step_before_sha256' IS NOT NULL)
$old$,
       $new$      AND (NOT v_returns OR p_facts ->> 'step_before_sha256' IS NOT NULL
           OR p_facts ->> 'opening_sha256' IS NOT NULL)
      AND pg_catalog.num_nonnulls(
        p_facts ->> 'step_before_sha256', p_facts ->> 'opening_sha256') <= 1
$new$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 4,
       $old$  ), cash AS (
    SELECT f.fund_id, pg_catalog.sum(f.cents) AS cents, pg_catalog.min(f.place) AS place
      FROM (
        SELECT p.fund_id, p.cents, p.place FROM part AS p
$old$,
       $new$  ), moved AS (
    -- The opening has this part of the gift in another Fund than the one it belongs to now. Its
    -- contribution goes there with the money.
    SELECT p.fund_id AS from_fund_id, p.line #>> '{moves_to,fund_id}' AS fund_id,
           p.line #>> '{moves_to,purpose}' AS purpose,
           p.line #>> '{moves_to,missionary_id}' AS missionary_id,
           pg_catalog.sum(p.cents) AS cents, pg_catalog.min(p.place) AS place
      FROM part AS p
     WHERE p.line ->> 'moves_to' IS NOT NULL
     GROUP BY 1, 2, 3, 4
  ), cash AS (
    SELECT f.fund_id, pg_catalog.sum(f.cents) AS cents, pg_catalog.min(f.place) AS place
      FROM (
        SELECT COALESCE(p.line #>> '{moves_to,fund_id}', p.fund_id) AS fund_id, p.cents, p.place
          FROM part AS p
$new$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 5,
       $old$           p.line OPERATOR(pg_catalog.-) 'posted_gift_line_id' AS line,
$old$,
       $new$           p.line OPERATOR(pg_catalog.-) ARRAY['posted_gift_line_id', 'moves_to'] AS line,
$new$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 6,
       $old$      FROM cash AS c CROSS JOIN empty AS n
$old$,
       $new$      FROM cash AS c CROSS JOIN empty AS n
     UNION ALL
    SELECT 4, 2 * m.place + (s.side = 'to')::INTEGER, s.side = 'from', m.cents,
           pg_catalog.jsonb_build_object(
             'fund_id', CASE s.side WHEN 'from' THEN m.from_fund_id ELSE m.fund_id END,
             'account_role', 'contribution_income',
             'activity', 'contribution',
             'purpose', m.purpose,
             'missionary_id', CASE s.side WHEN 'to' THEN m.missionary_id END,
             'donor_restriction', 'without_donor_restrictions',
             'support_condition', CASE m.purpose
               WHEN 'fee_cover' THEN 'not_applicable' ELSE 'unconditional' END),
           v_event || ':moved_' || s.side || ':' || m.place
      FROM moved AS m CROSS JOIN (VALUES ('from'), ('to')) AS s(side)
$new$),
      ('private.accounting_dispute_content(jsonb,jsonb,jsonb)', 7,
       $old$      'step_before_sha256', p_facts -> 'step_before_sha256'
    ),
$old$,
       $new$      'step_before_sha256', p_facts -> 'step_before_sha256'
    ) || CASE WHEN p_facts ->> 'opening_sha256' IS NULL THEN '{}'::JSONB
           ELSE pg_catalog.jsonb_build_object('opening_sha256', p_facts -> 'opening_sha256') END,
$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 1,
       $old$  v_last RECORD;
BEGIN
  SELECT p.preparation, p.opening_date, d.decided_at
$old$,
       $new$  v_last RECORD;
  v_ends_the_opening BOOLEAN;
BEGIN
  SELECT p.preparation, p.opening_date, p.content_sha256, d.decided_at
$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 2,
       $old$      ARRAY[(p_intent).source_fact_id], NULL, (p_intent).posted_gift_id);

$old$,
       $new$      ARRAY[(p_intent).source_fact_id], NULL, (p_intent).posted_gift_id);

  v_ends_the_opening := v_fact.dispute ->> 'opening' IS NOT NULL;

$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 3,
       $old$    AND (v_gift.id IS NOT NULL OR private.accounting_opening_covers_gift(
$old$,
       $new$    AND (v_gift.id IS NOT NULL OR v_ends_the_opening
         OR private.accounting_opening_covers_gift_stored(
$new$),
      ('private.accounting_refund_complete(private.accounting_posting_intents)', 1,
       $old$    AND (v_gift.id IS NOT NULL OR private.accounting_opening_covers_gift(
$old$,
       $new$    AND (v_gift.id IS NOT NULL OR private.accounting_opening_covers_gift_stored(
$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 4,
       $old$        'step_before_sha256', v_before.intent_sha256),
$old$,
       $new$        'step_before_sha256', v_before.intent_sha256)
        || CASE WHEN v_ends_the_opening
             THEN pg_catalog.jsonb_build_object('opening_sha256', v_books.content_sha256)
             ELSE '{}'::JSONB END,
$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 5,
       $old$        'version', (p_intent).policy_version, 'sha256', (p_intent).policy_sha256))
$old$,
       $new$        'version', (p_intent).policy_version, 'sha256', (p_intent).policy_sha256))
    AND pg_catalog.jsonb_exists(v_intent -> 'follows', 'opening_sha256') = v_ends_the_opening
$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 6,
       $old$    -- A line that names a gift line is of the gift or, while the dispute is open, of the
    -- receivable. The money at the provider names none, nor does what a loss clears.
$old$,
       $new$    -- A line that names a gift line is of the gift or, while the dispute is open, of the
    -- receivable. The money at the provider names none, nor does what a loss clears, nor the
    -- contribution that goes to another Fund with it.
$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 7,
       $old$                WHEN l.account_role = 'processor_clearing' THEN
                  (p_intent).source_event = 'dispute_lost'
$old$,
       $new$                WHEN l.account_role = 'contribution_income' THEN
                  v_ends_the_opening
                  AND (p_intent).source_event IN ('dispute_won', 'dispute_called_off')
                WHEN l.account_role = 'processor_clearing' THEN
                  (p_intent).source_event = 'dispute_lost'
$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 8,
       $old$    -- Per gift line exactly the shares of the step.
$old$,
       $new$    -- What goes to another Fund leaves the total of the contributions as it is.
    AND NOT EXISTS (
      SELECT 1
        FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id
         AND l.posting_intent_id = (p_intent).id
         AND l.account_role = 'contribution_income'
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_coverage_units AS u
            WHERE u.tenant_id = l.tenant_id
              AND u.posting_intent_id = l.posting_intent_id
              AND u.covered_by_ordinal = l.ordinal)
      HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0)
    -- Per gift line exactly the shares of the step.
$new$),
      ('private.accounting_dispute_complete(private.accounting_posting_intents)', 9,
       $old$    AND CASE WHEN v_takes THEN (p_intent).returns_intent_id IS NULL
$old$,
       $new$    -- What the opening holds has no step to name: its amounts are proved by what stands below.
    AND CASE WHEN v_takes OR v_ends_the_opening THEN (p_intent).returns_intent_id IS NULL
$new$),
      ('private.native_dispute_intent_holds(private.accounting_posting_intents)', 1,
       $old$  WITH step AS (
    SELECT s.kind, s.line_shares, d.dispute_id
      FROM private.gift_dispute_steps AS s
$old$,
       $new$  WITH opening AS MATERIALIZED (
    -- The opening that this step names, when it ends what that one holds.
    SELECT p.opening_date
      FROM private.accounting_entries AS e
      JOIN private.accounting_native_preparations AS p
        ON p.tenant_id = e.tenant_id
       AND p.legal_entity_id = e.legal_entity_id
       AND p.preparation = e.native_preparation
     WHERE e.tenant_id = (p_intent).tenant_id
       AND e.legal_entity_id = (p_intent).legal_entity_id
       AND e.origin = 'opening'
       AND CASE WHEN (p_intent).intent_content IS JSON OBJECT
             THEN (p_intent).intent_content::JSONB #>> '{follows,opening_sha256}'
                    = p.content_sha256 END
  ), step AS (
    SELECT s.kind, CASE WHEN s.kind IN ('won', 'called_off') AND o.opening_date IS NOT NULL THEN
             private.accounting_opening_dispute_shares(
               (p_intent).tenant_id, (p_intent).legal_entity_id, (p_intent).posted_gift_id,
               o.opening_date, (
                 SELECT pg_catalog.sum(c.amount)::BIGINT
                   FROM private.accounting_opening_disputes(
                          (p_intent).tenant_id, (p_intent).legal_entity_id, d.donation_id) AS c
                  WHERE c.gift_dispute_id = d.id), s.line_shares)
             ELSE s.line_shares END AS line_shares,
           d.dispute_id
      FROM private.gift_dispute_steps AS s
      LEFT JOIN opening AS o ON TRUE
$new$),
      ('private.native_dispute_intent_holds(private.accounting_posting_intents)', 2,
       $old$           ELSE TRUE END;
$old$,
       $new$           ELSE (p_intent).source_event IN ('dispute_opened', 'dispute_lost', 'dispute_lost_more')
                OR EXISTS (SELECT 1 FROM opening) END
     AND (NOT COALESCE((p_intent).intent_content::JSONB #>> '{follows,opening_sha256}' IS NOT NULL,
                       FALSE)
          OR EXISTS (SELECT 1 FROM opening));
$new$),
      ('private.native_package_disputes(uuid,uuid,jsonb)', 1,
       $old$     CROSS JOIN private.accounting_gift_disputes(
       p_tenant_id, p_legal_entity_id, 'infinity') AS c
     WHERE c.status = 'open'
       AND c.currency = 'usd'
       AND c.gift_date < a.opening_date
       AND c.opened_on < a.opening_date
$old$,
       $new$     -- Also one that was decided since: the provider held its money as that day began.
     CROSS JOIN private.accounting_gift_disputes(
       p_tenant_id, p_legal_entity_id, a.opening_date) AS c
     WHERE c.currency = 'usd'
       AND c.gift_date < a.opening_date
$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 1,
       $old$           (p_answers ->> 'opening_date')::DATE AS opening_date
      FROM private.native_package_lines(p_answers) AS l
$old$,
       $new$           -- A line of 0.00 says why nothing is asked for beyond a gift.
           (l.account_role = 'other_asset'
            AND l.balance = 0
            AND COALESCE(l.closing_balance, 0) = 0
            AND l.reason IS NOT NULL
            AND pg_catalog.num_nonnulls(l.gift_id, l.gift_reference) > 0) IS TRUE AS only_says_why,
           (p_answers ->> 'opening_date')::DATE AS opening_date
      FROM private.native_package_lines(p_answers) AS l
$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 2,
       $old$    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing
      FROM private.native_package_disputes(p_tenant_id, p_legal_entity_id, p_answers) AS d
     WHERE p_disputes IS NULL
    UNION ALL
    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing
      FROM pg_catalog.jsonb_to_recordset(p_disputes) AS d(
             reference UUID, unrecorded BOOLEAN, shared_lines INTEGER[], fund_id UUID,
             without_program_fund BOOLEAN, missing BIGINT)
  ), found AS (
$old$,
       $new$    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing,
           d.gift_id, d.beyond
      FROM private.native_package_disputes(p_tenant_id, p_legal_entity_id, p_answers) AS d
     WHERE p_disputes IS NULL
    UNION ALL
    SELECT d.reference, d.unrecorded, d.shared_lines, d.fund_id, d.without_program_fund, d.missing,
           d.gift_id, d.beyond
      FROM pg_catalog.jsonb_to_recordset(p_disputes) AS d(
             reference UUID, unrecorded BOOLEAN, shared_lines INTEGER[], fund_id UUID,
             without_program_fund BOOLEAN, missing BIGINT, gift_id UUID, beyond BIGINT)
  ), above_the_gift AS (
    -- What the provider holds beyond a gift is no balance of the gift. Someone owes it to the
    -- organization, or a person says why not.
    SELECT d.reference, d.beyond, COALESCE(pg_catalog.sum(l.balance), 0)::BIGINT AS carried,
           COALESCE(pg_catalog.bool_or(l.only_says_why), FALSE) AS explained
      FROM (SELECT DISTINCT o.reference, o.gift_id, o.beyond FROM dispute AS o
             WHERE o.beyond > 0) AS d
      LEFT JOIN line AS l
        ON l.account_role = 'other_asset'
       AND (l.gift_id IN (d.gift_id, d.reference)
            OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), d.reference::TEXT) > 0
            OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), d.gift_id::TEXT) > 0)
     GROUP BY d.reference, d.gift_id, d.beyond
  ), found AS (
$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 3,
       $old$             WHEN c.balance IS NULL
               OR (c.balance = 0 AND COALESCE(c.closing_balance, 0) = 0) THEN 'balance_missing'
$old$,
       $new$             WHEN c.only_says_why THEN NULL
             WHEN c.balance IS NULL
               OR (c.balance = 0 AND COALESCE(c.closing_balance, 0) = 0) THEN 'balance_missing'
$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 4,
       $old$       (4, CASE
             WHEN NOT c.old_books THEN CASE
$old$,
       $new$       (4, CASE
             WHEN c.only_says_why THEN NULL
             WHEN NOT c.old_books THEN CASE
$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 5,
       $old$     WHERE d.unrecorded
    UNION ALL
$old$,
       $new$     WHERE d.unrecorded
    UNION ALL
    SELECT 2, NULL, 7, 'dispute_above_the_gift', NULL, a.beyond - a.carried, a.reference
      FROM above_the_gift AS a
     WHERE a.carried <> a.beyond
       AND NOT (a.carried = 0 AND a.explained)
    UNION ALL
$new$),
      ('private.accounting_gift_changes_since(uuid,uuid,date)', 1,
       $old$  -- planner is free to turn conditions joined by AND around.
$old$,
       $new$  -- planner is free to turn conditions joined by AND around. Check dispute steps separately
  -- because their effective day can be later than the entry.
$new$),
      ('private.accounting_gift_changes_since(uuid,uuid,date)', 2,
       $old$              AND e.legal_entity_id = p_legal_entity_id
              AND CASE WHEN (e.effective_at$old$,
       $new$              AND e.legal_entity_id = p_legal_entity_id
              AND e.entry_kind NOT IN ('dispute_reversal', 'dispute_reinstatement')
              AND CASE WHEN (e.effective_at$new$),
      ('private.accounting_gift_changes_since(uuid,uuid,date)', 3,
       $old$         ) OR EXISTS (
           SELECT 1
             FROM private.accounting_gift_disputes(p_tenant_id, p_legal_entity_id, p_from) AS c
            WHERE c.opened_on >= p_from
               OR (c.status <> 'open' AND c.last_change_on >= p_from)
         ) OR EXISTS (
           -- The provider can date a withdrawal$old$,
       $new$         ) OR EXISTS (
           -- The new books can post an ordinary later step. They cannot use an earlier
           -- hold for a reopening, move an applied decision across the opening, or
           -- reinstate a loss that determined another dispute's share of the gift.
           SELECT 1
             FROM public.gift_disputes AS c
             JOIN public.donations AS d
               ON d.tenant_id = c.tenant_id AND d.id = c.donation_id
             LEFT JOIN public.posted_gifts AS g
               ON g.tenant_id = c.tenant_id AND g.donation_id = c.donation_id
             JOIN private.gift_dispute_steps AS s
               ON s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id
            WHERE c.tenant_id = p_tenant_id
              AND COALESCE(g.legal_entity_id, d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND CASE
                WHEN s.after_close THEN (s.happened_at AT TIME ZONE v_zone)::DATE >= p_from
                WHEN s.kind NOT IN ('lost', 'won', 'won_after_loss') THEN FALSE
                WHEN (s.happened_at AT TIME ZONE v_zone)::DATE < p_from THEN
                  CASE WHEN EXISTS (
                    SELECT 1 FROM private.gift_dispute_date_checks AS q
                     WHERE q.tenant_id = c.tenant_id AND q.gift_dispute_id = c.id
                  ) THEN (
                    SELECT (CASE WHEN s.kind = 'lost' THEN t.lost_at ELSE t.changed_at END
                              AT TIME ZONE v_zone)::DATE >= p_from
                      FROM private.gift_dispute_days(c) AS t
                  ) END
                WHEN s.kind = 'lost' AND EXISTS (
                  SELECT 1 FROM private.gift_dispute_date_checks AS q
                   WHERE q.tenant_id = c.tenant_id AND q.gift_dispute_id = c.id
                ) THEN EXISTS (
                  SELECT 1 FROM private.gift_dispute_days(c) AS t
                   WHERE (t.lost_at AT TIME ZONE v_zone)::DATE < p_from
                )
                WHEN s.kind = 'won_after_loss' AND EXISTS (
                  SELECT 1 FROM public.gift_disputes AS other
                   CROSS JOIN LATERAL private.gift_dispute_open_at(other, p_from, v_zone, NULL) AS held
                   WHERE other.tenant_id = c.tenant_id AND other.donation_id = c.donation_id
                     AND other.id <> c.id AND other.status <> 'warning'
                ) THEN EXISTS (
                  SELECT 1 FROM private.gift_dispute_days(c) AS t
                   WHERE (t.lost_at AT TIME ZONE v_zone)::DATE < p_from
                     AND (t.changed_at AT TIME ZONE v_zone)::DATE >= p_from
                )
                ELSE FALSE END
         ) OR EXISTS (
           -- The provider can date a withdrawal$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 1,
       $old$          WHERE g.gift_date < o.opening_date AND g.created_at < o.decided_at)
$old$,
       $new$          WHERE g.gift_date < o.opening_date
            AND (g.created_at < o.decided_at
                 OR private.accounting_opening_carries_gift(p_tenant_id, g.id)))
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

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

COMMIT;
