-- LOCK-REVIEWED: issue=AL-3702 The checked patch replaces the event reader in private.provider_dispute_days and tests for a posted gift in private.dispute_cash_margin. It executes function definitions only. Reads of public.stripe_connect_events and public.posted_gifts during history replay take ACCESS SHARE and change neither table.
-- AL-3702 a dispute above what is left of a gift, and the steps of every dispute. The payment
-- provider takes the whole disputed amount, also when part of the gift was refunded before.
-- Core refused such a message, so nobody saw the dispute. From now on Giving records it.
--
-- 1. public.gift_disputes.gift_cents says how much of the disputed amount falls on the gift:
--    the smaller of that amount and private.available_dispute_cents(...), asked without what
--    the dispute itself reserves. It is worked out when the dispute is first recorded, when
--    it becomes open and when it is lost, never after the loss. The rest is above the gift
--    and belongs to no line of it. amount_cents stays what the provider says.
-- 2. reserved_cents follows gift_cents: an open dispute can't reserve what isn't there.
-- 3. A loss takes gift_cents from the gift and a win after it puts back the same. With 0
--    neither changes a line or a receipt.
-- 4. From a new refund and from a correction a dispute still holds back its whole amount, open
--    or lost: when an earlier dispute is won or a refund fails, the money is the provider's
--    already or more of the gift falls on the dispute. A refund that was on its way when the
--    dispute got its part keeps its own place.
-- 5. private.gift_dispute_steps keeps each step, because gift_disputes changes in place:
--    opened, lost, won, won after the loss, and called off, which is how the provider ends a
--    dispute that it prevented. A step has the shares of the gift lines, the signed event and
--    the provider's time. The shares of opened are the split that a loss would use. A win or
--    call-off repeats them only when it immediately follows the opening. The shares of lost
--    and won_after_loss equal the entries of the gift. The database checks that at commit.
--    A gift that isn't posted has no lines, so the step has no shares. A warning and an
--    inquiry take no money and make no step (ADR-0235).
-- 6. Replay the steps Giving already accepted, including call-offs, reopenings and wins
--    after a loss before posting. The reducer can finish a stale report without changing
--    the dispute. A repeat is evidence of the provider's day, never another movement.
--    A step before posting has no shares. A loss on a posted gift and its reinstatement
--    use Giving's entries. A past opening uses what stood on each line at the time. When
--    the records leave that open, the step has no shares and says shares_unknown; the
--    upgrade neither stops nor guesses, and a loss still has its own exact shares.
--    private.gift_dispute_date_checks flags reports that can change the effective dates
--    without changing an accepted step. The reducer and staff settlement only insert keys.
-- 7. private.stopped_provider_message(...) answers above_gift and above_balance for a dispute
--    no longer. Messages that stopped earlier stay as they are; staff can try them again.
-- 8. The task of a dispute, and that of a refund that fails after such a loss, say the excess
--    in words. Donors see nothing of it. A dispute within the balance reads as before.
--
-- Not here: another currency than the gift's stays a message for review. The books, and what
-- they do with the excess, are later slices.
--
-- Locks. The reducer takes the locks it took: the message, the receipts, the intake, the staged
-- gift, the dispute, the posted gift. No accounting table is read or locked.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at ADD COLUMN
-- gift_cents with SQLSTATE 42701 (duplicate_column) and changes nothing. Whether the file has
-- committed: SELECT to_regclass('private.gift_dispute_steps') IS NOT NULL;
-- Down: rollback_20270357366772_al3702_dispute_above_balance.sql, which refuses while a dispute
-- has an amount above its gift or an upgrade could not restore its exact history. A split
-- that is unknown before and after is the same history.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE public.gift_disputes IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.gift_disputes ADD COLUMN gift_cents BIGINT;
UPDATE public.gift_disputes SET gift_cents = amount_cents;
ALTER TABLE public.gift_disputes
  ALTER COLUMN gift_cents SET NOT NULL,
  ALTER COLUMN reserved_cents SET EXPRESSION AS (
    CASE WHEN status = 'open' THEN gift_cents ELSE 0 END),
  ADD CONSTRAINT gift_disputes_gift_cents_check CHECK (gift_cents BETWEEN 0 AND amount_cents),
  ADD CONSTRAINT gift_disputes_tenant_id_id_key UNIQUE (tenant_id, id);

GRANT SELECT (gift_cents) ON TABLE public.gift_disputes TO authenticated;
GRANT UPDATE (gift_cents) ON TABLE public.gift_disputes TO tenant_guard;

COMMENT ON COLUMN public.gift_disputes.amount_cents IS
  'What the payment provider says is disputed, also when the gift has less left.';
COMMENT ON COLUMN public.gift_disputes.gift_cents IS
  'How much of amount_cents falls on the gift. The rest was above what was left of it then. Worked out when the dispute is first recorded, becomes open or is lost; never after the loss (AL-3702).';
COMMENT ON COLUMN public.gift_disputes.reserved_cents IS
  'gift_cents while the dispute is open, otherwise 0.';

CREATE TABLE private.gift_dispute_steps (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  gift_dispute_id UUID NOT NULL,
  step INTEGER NOT NULL
    CONSTRAINT gift_dispute_steps_step_check CHECK (step >= 1),
  kind TEXT NOT NULL
    CONSTRAINT gift_dispute_steps_kind_check
      CHECK (kind IN ('opened', 'lost', 'won', 'won_after_loss', 'called_off')),
  amount_cents BIGINT NOT NULL,
  gift_cents BIGINT NOT NULL,
  line_shares JSONB
    CONSTRAINT gift_dispute_steps_shares_check
      CHECK (pg_catalog.jsonb_typeof(line_shares) = 'object'),
  event_id UUID NOT NULL,
  happened_at TIMESTAMPTZ NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT pg_catalog.now(),
  after_close BOOLEAN NOT NULL DEFAULT FALSE CHECK (NOT after_close OR kind = 'opened'),
  shares_unknown BOOLEAN NOT NULL DEFAULT FALSE
    CONSTRAINT gift_dispute_steps_unknown_check
      CHECK (NOT shares_unknown OR (kind = 'opened' AND line_shares IS NULL)),
  PRIMARY KEY (tenant_id, gift_dispute_id, step),
  CONSTRAINT gift_dispute_steps_amount_check
    CHECK (amount_cents > 0 AND gift_cents BETWEEN 0 AND amount_cents),
  CONSTRAINT gift_dispute_steps_dispute_fk
    FOREIGN KEY (tenant_id, gift_dispute_id)
    REFERENCES public.gift_disputes (tenant_id, id) ON DELETE RESTRICT,
  CONSTRAINT gift_dispute_steps_event_fk
    FOREIGN KEY (tenant_id, event_id)
    REFERENCES public.stripe_connect_events (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.gift_dispute_steps IS
  'The history of public.gift_disputes, which changes in place: one row for each step of a dispute that moves money, as it was when Giving recorded it. Rows never change (AL-3702).';
COMMENT ON COLUMN private.gift_dispute_steps.line_shares IS
  'The cents on each line of the gift, by posted_gift_lines.id. An empty object when nothing falls on the gift. NULL before posting, when shares_unknown, or for a plain win without an immediately preceding opening.';
COMMENT ON COLUMN private.gift_dispute_steps.happened_at IS
  'The provider''s time as known at this step. Later evidence changes the effective day only.';
COMMENT ON COLUMN private.gift_dispute_steps.recorded_at IS
  'When Giving marked the signed report applied under the dispute lock, which can be later than receipt.';
COMMENT ON COLUMN private.gift_dispute_steps.after_close IS
  'The hold began after a prevention. Closing an inquiry does not prevent the first withdrawal.';

COMMENT ON COLUMN private.gift_dispute_steps.shares_unknown IS
  'The upgrade found this opening on a posted gift, and nothing Giving kept says what stood on each line then. Never guessed: gift_cents is exact, and a loss brings its own shares from the entries of the gift.';

ALTER TABLE private.gift_dispute_steps OWNER TO postgres;
ALTER TABLE private.gift_dispute_steps ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gift_dispute_steps FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.gift_dispute_steps
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.gift_dispute_steps TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.gift_dispute_steps
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER gift_dispute_steps_no_mutate
  BEFORE UPDATE OR DELETE ON private.gift_dispute_steps
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.gift_dispute_steps ENABLE ALWAYS TRIGGER gift_dispute_steps_no_mutate;
CREATE TRIGGER gift_dispute_steps_no_truncate
  BEFORE TRUNCATE ON private.gift_dispute_steps
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.gift_dispute_steps ENABLE ALWAYS TRIGGER gift_dispute_steps_no_truncate;

-- A late report can move a decision past observed_at without making another
-- step. Keep only the keys that need the full date check. No money, date or
-- evidence comes from this set. An extra key only costs a provider lookup.
CREATE TABLE private.gift_dispute_date_checks (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  gift_dispute_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, gift_dispute_id),
  FOREIGN KEY (tenant_id, gift_dispute_id)
    REFERENCES public.gift_disputes (tenant_id, id) ON DELETE RESTRICT
);
ALTER TABLE private.gift_dispute_date_checks OWNER TO postgres;
ALTER TABLE private.gift_dispute_date_checks ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gift_dispute_date_checks FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.gift_dispute_date_checks
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT INSERT ON TABLE private.gift_dispute_date_checks TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.gift_dispute_date_checks
  FOR INSERT TO tenant_guard
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

-- Dates and transition evidence must describe the same payment. Keep the no-gift
-- path for an unmatched payment.
CREATE VIEW private.provider_dispute_reports WITH (security_invoker = true) AS
WITH reports AS (
SELECT e.tenant_id, e.id, e.provider_account_id, e.livemode, e.event_type, e.raw_payload,
       e.event_created_at, e.updated_at, e.processing_status, e.processing_outcome,
       d.id AS gift_dispute_id, d.status AS gift_status, d.last_event_id
  FROM public.stripe_connect_events AS e
  LEFT JOIN public.gift_disputes AS d
    ON d.tenant_id = e.tenant_id
   AND d.provider_account_ref = e.provider_account_id
   AND d.livemode = e.livemode
   AND d.dispute_id = e.raw_payload #>> '{data,object,id}'
 WHERE e.event_type LIKE 'charge.dispute.%'
   AND (d.id IS NULL OR (
     e.raw_payload #>> '{data,object,payment_intent}' = d.payment_intent_id
     AND e.raw_payload #>> '{data,object,currency}' = d.currency
     AND pg_catalog.jsonb_typeof(e.raw_payload #> '{data,object,amount}') = 'number'
     AND e.raw_payload #>> '{data,object,amount}' = d.amount_cents::TEXT
     AND ((e.processing_status = 'processed' AND e.processing_outcome ->> 'outcome' = 'applied')
       -- A staff settlement can corroborate a decision, never create a transition.
       -- Check its immutable resolution against this exact payment and attempt.
       OR (e.processing_status = 'ignored'
           AND e.processing_outcome ->> 'outcome' = 'settled_without_change'
           AND e.processing_outcome ->> 'settled_as' = 'already_recorded'
           AND e.processing_outcome -> 'settled_generation' = pg_catalog.to_jsonb(e.process_attempts)
           AND e.raw_payload #>> '{data,object,status}' IN ('lost', 'won')
           AND EXISTS (
             SELECT 1 FROM public.parked_provider_resolutions AS r
              WHERE r.tenant_id = e.tenant_id AND r.item_kind = 'event' AND r.item_id = e.id
                AND r.attempt_generation = e.process_attempts AND r.outcome = 'abandoned'
                AND r.evidence_event_id = e.id AND r.source_donation_id = d.donation_id
                AND r.provider_account_ref = e.provider_account_id AND r.livemode = e.livemode
                AND r.payment_object_id = d.payment_intent_id)))))
)
SELECT e.*,
       (SELECT pg_catalog.min(private.provider_time(b.change -> 'created'))
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(e.raw_payload #> '{data,object,balance_transactions}') = 'array'
                 THEN e.raw_payload #> '{data,object,balance_transactions}' ELSE '[]'::JSONB END) AS b(change)
         WHERE pg_catalog.jsonb_typeof(b.change -> 'amount') = 'number'
           AND b.change ->> 'amount' LIKE '-%') AS withdrawn_at,
       ARRAY(
         SELECT private.provider_time(b.change -> 'created')
           FROM pg_catalog.jsonb_array_elements(
             CASE WHEN pg_catalog.jsonb_typeof(e.raw_payload #> '{data,object,balance_transactions}') = 'array'
                  THEN e.raw_payload #> '{data,object,balance_transactions}' ELSE '[]'::JSONB END) AS b(change)
          WHERE pg_catalog.jsonb_typeof(b.change -> 'amount') = 'number'
            AND b.change ->> 'amount' LIKE '-%') AS withdrawals,
       -- Whether a report can date anything. A prevention can only by
       -- private.gift_dispute_called_off_at, which knows the hold it ended.
       CASE WHEN e.gift_status = 'won' AND e.raw_payload #>> '{data,object,status}' = 'lost'
         THEN EXISTS (
           SELECT 1 FROM private.gift_dispute_steps AS s
            WHERE s.tenant_id = e.tenant_id AND s.gift_dispute_id = e.gift_dispute_id
              AND s.kind = 'lost')
         ELSE TRUE END AS dates_dispute
  FROM reports AS e;
REVOKE ALL ON private.provider_dispute_reports FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE FUNCTION private.gift_dispute_called_off_at(p_step private.gift_dispute_steps)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
BEGIN
  -- An earlier report of the prevention that ended this hold corrects its day, whenever it
  -- came. It must be later than the opening of the hold. A report that the dispute was
  -- still open after it makes it stale: it can't have released the money. Step 0 is the end
  -- of a hold before the first step, which has no opening.
  RETURN COALESCE((
    SELECT pg_catalog.min(e.event_created_at)
      FROM public.gift_disputes AS d
      LEFT JOIN private.gift_dispute_steps AS o
        ON o.tenant_id = d.tenant_id AND o.gift_dispute_id = d.id AND o.step = p_step.step - 1
      LEFT JOIN public.stripe_connect_events AS opening
        ON opening.tenant_id = o.tenant_id AND opening.id = o.event_id
      JOIN private.provider_dispute_reports AS e
        ON e.tenant_id = d.tenant_id AND e.provider_account_id = d.provider_account_ref
       AND e.livemode = d.livemode AND e.raw_payload #>> '{data,object,id}' = d.dispute_id
       AND e.gift_dispute_id = d.id AND e.raw_payload #>> '{data,object,status}' = 'prevented'
     WHERE d.tenant_id = p_step.tenant_id AND d.id = p_step.gift_dispute_id
       AND e.event_created_at <= p_step.happened_at
       AND (p_step.step = 0
            OR (e.event_created_at, e.updated_at) > (opening.event_created_at, opening.updated_at))
       AND NOT EXISTS (
         SELECT 1 FROM private.provider_dispute_reports AS seen
          WHERE seen.tenant_id = d.tenant_id AND seen.provider_account_id = d.provider_account_ref
            AND seen.livemode = d.livemode AND seen.raw_payload #>> '{data,object,id}' = d.dispute_id
            AND seen.gift_dispute_id = d.id
            AND seen.raw_payload #>> '{data,object,status}' IN ('needs_response', 'under_review')
            AND NOT seen.processing_outcome ? 'reconciled_by'
            AND seen.event_created_at > e.event_created_at
            AND (seen.event_created_at, seen.updated_at) < (p_step.happened_at, p_step.recorded_at))
  ), p_step.happened_at);
END;
$function$;

COMMENT ON FUNCTION private.gift_dispute_called_off_at(private.gift_dispute_steps) IS
  'When the provider first said that it called off the hold which this step ended (AL-3702).';

-- The one rule for which hold a withdrawal belongs to. Every reader of such a day asks here.
CREATE FUNCTION private.gift_dispute_withdrawals(p_tenant_id UUID, p_gift_dispute_id UUID)
RETURNS TABLE (step INTEGER, taken_at TIMESTAMPTZ, dates_hold BOOLEAN)
LANGUAGE plpgsql
STABLE
ROWS 2
SET search_path = ''
AS $function$
BEGIN
  -- The provider lists every withdrawal in every later report, so each counts once. It
  -- can't belong to a hold that began after a report told of it, nor to one after a call-off
  -- that it precedes. Of the holds left it belongs to the last, but only if it precedes the
  -- call-off of that hold or was told while the hold was open. Otherwise it belongs to none.
  -- A hold never begins after its own end: a later day stays with the hold, and dates nothing.
  -- A report from between two holds can tell of the later one before Giving accepted its
  -- opening. It must say that the dispute is open, and be later than the last prevention.
  RETURN QUERY
    WITH opened AS (
      SELECT s AS row, s.step, opening.event_created_at AS told_at,
             opening.updated_at AS recorded_at, prevented.at AS prevented_at,
             prevented.recorded_at AS prevented_recorded_at
        FROM private.gift_dispute_steps AS s
        JOIN public.gift_disputes AS d
          ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
        JOIN public.stripe_connect_events AS opening
          ON opening.tenant_id = s.tenant_id AND opening.id = s.event_id
        LEFT JOIN LATERAL (
          SELECT e.event_created_at AS at, pg_catalog.max(e.updated_at) AS recorded_at
            FROM private.provider_dispute_reports AS e
           WHERE e.tenant_id = d.tenant_id AND e.provider_account_id = d.provider_account_ref
             AND e.livemode = d.livemode AND e.raw_payload #>> '{data,object,id}' = d.dispute_id
             AND e.gift_dispute_id = d.id AND e.raw_payload #>> '{data,object,status}' = 'prevented'
             AND (e.event_created_at, e.updated_at) < (opening.event_created_at, opening.updated_at)
           GROUP BY e.event_created_at
           ORDER BY e.event_created_at DESC LIMIT 1
        ) AS prevented ON s.after_close
       WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = p_gift_dispute_id
         AND s.kind = 'opened'
    ), hold AS (
      SELECT o.step, o.told_at, o.recorded_at, o.prevented_at, o.prevented_recorded_at,
             ended.called_off_at, ended.recorded_at AS ended_recorded_at
        FROM opened AS o
        LEFT JOIN LATERAL (
          SELECT private.gift_dispute_called_off_at(n) AS called_off_at, n.recorded_at
            FROM private.gift_dispute_steps AS n
           WHERE n.tenant_id = p_tenant_id AND n.gift_dispute_id = p_gift_dispute_id
             AND n.step = o.step + 1 AND n.kind = 'called_off'
        ) AS ended ON TRUE
      UNION ALL
      -- A prevention before the first hold made no step. What it ended is hold 0.
      SELECT 0, NULL, NULL, NULL, NULL,
             private.gift_dispute_called_off_at(pg_catalog.jsonb_populate_record(
               o.row, pg_catalog.jsonb_build_object(
                 'step', 0, 'happened_at', o.prevented_at, 'recorded_at', o.prevented_recorded_at))),
             o.prevented_recorded_at
        FROM opened AS o
       WHERE o.step = 1 AND o.prevented_at IS NOT NULL
    ), withdrawal AS (
      SELECT DISTINCT ON (b.key) b.taken_at, e.event_created_at AS told_at,
             -- A report that waited for a person has the time of the report that settled it.
             COALESCE(settled.updated_at, e.updated_at) AS recorded_at,
             e.raw_payload #>> '{data,object,status}' IN (
               'needs_response', 'under_review', 'lost', 'won') AS says_open
        FROM public.gift_disputes AS d
        JOIN private.provider_dispute_reports AS e
          ON e.tenant_id = d.tenant_id AND e.provider_account_id = d.provider_account_ref
         AND e.livemode = d.livemode AND e.raw_payload #>> '{data,object,id}' = d.dispute_id
         AND e.gift_dispute_id = d.id AND e.dates_dispute
         AND pg_catalog.cardinality(e.withdrawals) > 0
        LEFT JOIN public.stripe_connect_events AS settled
          ON settled.tenant_id = e.tenant_id
         AND settled.id = (e.processing_outcome ->> 'reconciled_by')::UUID
       CROSS JOIN LATERAL (
         SELECT private.provider_time(c.change -> 'created') AS taken_at,
                COALESCE(NULLIF(c.change -> 'id', 'null'::JSONB), pg_catalog.jsonb_build_array(
                  c.change -> 'created', c.change -> 'amount')) AS key
           FROM pg_catalog.jsonb_array_elements(e.raw_payload #> '{data,object,balance_transactions}')
                  AS c(change)
          WHERE pg_catalog.jsonb_typeof(c.change -> 'amount') = 'number'
            AND c.change ->> 'amount' LIKE '-%'
       ) AS b
       WHERE d.tenant_id = p_tenant_id AND d.id = p_gift_dispute_id
         AND b.taken_at IS NOT NULL
       ORDER BY b.key, e.event_created_at, COALESCE(settled.updated_at, e.updated_at), e.id
    )
    SELECT CASE WHEN w.taken_at < owner.called_off_at
                  OR (owner.step = begun.step
                      AND ((w.told_at, w.recorded_at) < (owner.called_off_at, owner.ended_recorded_at))
                            IS NOT FALSE)
                THEN owner.step END,
           w.taken_at,
           (w.taken_at < owner.called_off_at
             OR (owner.step = begun.step
                 AND ((w.told_at, w.recorded_at) < (owner.called_off_at, owner.ended_recorded_at))
                       IS NOT FALSE
                 AND (w.taken_at <= owner.called_off_at) IS NOT FALSE)) IS TRUE
      FROM withdrawal AS w
     CROSS JOIN LATERAL (
       SELECT pg_catalog.max(h.step) AS step
         FROM hold AS h
        WHERE h.prevented_at IS NULL
           OR (h.told_at, h.recorded_at) <= (w.told_at, w.recorded_at)
           OR (w.says_open
               AND (w.told_at, w.recorded_at) > (h.prevented_at, h.prevented_recorded_at))
     ) AS begun
     CROSS JOIN LATERAL (
       SELECT h.step, h.called_off_at, h.ended_recorded_at
         FROM hold AS h
        WHERE h.step = LEAST(begun.step, (
                SELECT pg_catalog.min(n.step) FROM hold AS n WHERE w.taken_at < n.called_off_at))
     ) AS owner;
END;
$function$;

COMMENT ON FUNCTION private.gift_dispute_withdrawals(UUID, UUID) IS
  'Each withdrawal the provider reported for a dispute, once: the step that opened the hold it belongs to (NULL for none, 0 for a hold before the first step), and whether that hold can begin on its day (AL-3702).';

CREATE FUNCTION private.gift_dispute_hold_day(p_step private.gift_dispute_steps)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
SET search_path = ''
AS $function$
BEGIN
  RETURN COALESCE((
    SELECT pg_catalog.min(w.taken_at)
      FROM private.gift_dispute_withdrawals(p_step.tenant_id, p_step.gift_dispute_id) AS w
     WHERE w.step = p_step.step AND w.dates_hold
  ), p_step.happened_at);
END;
$function$;

COMMENT ON FUNCTION private.gift_dispute_hold_day(private.gift_dispute_steps) IS
  'The day a hold after a prevention began: the withdrawal that belongs to it, else the provider''s day of its opening (AL-3702).';

CREATE FUNCTION private.gift_dispute_entry_shares(
  p_tenant_id UUID,
  p_gift_id UUID,
  p_dispute_id TEXT,
  p_kind TEXT
)
RETURNS JSONB
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT COALESCE(pg_catalog.jsonb_object_agg(
           e.posted_gift_line_id, pg_catalog.abs(e.amount_delta_cents)), '{}'::JSONB)
    FROM public.posted_gift_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posted_gift_id = p_gift_id
     AND e.entry_kind = CASE p_kind WHEN 'lost' THEN 'dispute_reversal'
                          WHEN 'won_after_loss' THEN 'dispute_reinstatement' END
     AND e.source_key = p_dispute_id || '/' || e.posted_gift_line_id::TEXT;
$function$;

COMMENT ON FUNCTION private.gift_dispute_entry_shares(UUID, UUID, TEXT, TEXT) IS
  'What the loss of a dispute, or a win after it, changed on each line of a posted gift, in cents above 0 (AL-3702).';

-- Row security keeps a comparison inside a message out of an index, so tenant_guard would read
-- every message of the account to find those of one dispute. This runs as its owner, which
-- finds them by stripe_connect_events_reversal_messages_idx.
CREATE FUNCTION private.gift_dispute_first_day(p_dispute public.gift_disputes)
RETURNS TIMESTAMPTZ
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
BEGIN
  IF (p_dispute.tenant_id
        = NULLIF(pg_catalog.current_setting('app.current_tenant_id', TRUE), '')::UUID) IS NOT TRUE
  THEN
    RAISE EXCEPTION 'gift_dispute_first_day: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  -- Replaying the first accepted report must not import a later correction into
  -- the immutable step. Follow the same reducer order as the history rebuild.
  RETURN (
    SELECT COALESCE(e.withdrawn_at, CASE WHEN EXISTS (
      SELECT 1 FROM private.provider_dispute_reports AS i
       WHERE i.tenant_id = e.tenant_id AND i.provider_account_id = e.provider_account_id
         AND i.livemode = e.livemode AND i.raw_payload #>> '{data,object,id}' = p_dispute.dispute_id
         AND i.gift_dispute_id = e.gift_dispute_id
         AND i.raw_payload #>> '{data,object,status}' IN (
           'warning_needs_response', 'warning_under_review', 'warning_closed')
         AND (i.updated_at, i.id) < (e.updated_at, e.id)
    ) THEN e.event_created_at
      ELSE LEAST(private.provider_time(e.raw_payload #> '{data,object,created}'), e.event_created_at) END)
      FROM private.provider_dispute_reports AS e
     WHERE e.tenant_id = p_dispute.tenant_id AND e.gift_dispute_id = p_dispute.id
       AND e.id = p_dispute.last_event_id);
END;
$function$;

COMMENT ON FUNCTION private.gift_dispute_first_day(public.gift_disputes) IS
  'The day supported by the opening report when Giving accepted it, for the organization a command entered (AL-3702).';

CREATE FUNCTION private.record_gift_dispute_step(
  p_dispute public.gift_disputes,
  p_gift_id UUID,
  p_prior_status TEXT,
  p_told_at TIMESTAMPTZ
)
RETURNS VOID
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_kind TEXT := CASE p_dispute.status
    WHEN 'open' THEN 'opened'
    WHEN 'lost' THEN 'lost'
    WHEN 'won' THEN CASE WHEN p_prior_status = 'lost' THEN 'won_after_loss' ELSE 'won' END
    WHEN 'closed' THEN CASE WHEN p_prior_status = 'open' THEN 'called_off' END
  END;
  v_last private.gift_dispute_steps%ROWTYPE;
  v_shares JSONB;
  v_happened_at TIMESTAMPTZ := p_told_at;
BEGIN
  IF v_kind IS NULL THEN
    RETURN;
  END IF;

  SELECT s.* INTO v_last
    FROM private.gift_dispute_steps AS s
   WHERE s.tenant_id = p_dispute.tenant_id
     AND s.gift_dispute_id = p_dispute.id
   ORDER BY s.step DESC
   LIMIT 1;

  IF v_kind IN ('won', 'called_off') THEN
    v_shares := CASE WHEN v_last.kind = 'opened' THEN v_last.line_shares END;
  ELSIF p_gift_id IS NOT NULL AND v_kind = 'opened' THEN
    v_shares := CASE WHEN p_dispute.gift_cents = 0 THEN '{}'::JSONB ELSE (
      SELECT pg_catalog.jsonb_object_agg(a.line_id, a.cents)
        FROM private.refund_allocations(
          p_dispute.tenant_id, p_gift_id, p_dispute.gift_cents, NULL) AS a) END;
  ELSIF p_gift_id IS NOT NULL THEN
    v_shares := private.gift_dispute_entry_shares(
      p_dispute.tenant_id, p_gift_id, p_dispute.dispute_id, v_kind);
  END IF;

  IF v_kind = 'opened' AND v_last.step IS NULL AND p_prior_status IS DISTINCT FROM 'closed' THEN
    v_happened_at := COALESCE(private.gift_dispute_first_day(p_dispute), p_told_at);
  END IF;

  INSERT INTO private.gift_dispute_steps (
    tenant_id, gift_dispute_id, step, kind, amount_cents, gift_cents, line_shares, event_id,
    happened_at, recorded_at, after_close)
  VALUES (
    p_dispute.tenant_id, p_dispute.id, COALESCE(v_last.step, 0) + 1, v_kind,
    p_dispute.amount_cents, p_dispute.gift_cents, v_shares, p_dispute.last_event_id,
    v_happened_at, (SELECT e.updated_at FROM public.stripe_connect_events AS e
                     WHERE e.tenant_id = p_dispute.tenant_id AND e.id = p_dispute.last_event_id),
    v_kind = 'opened' AND (v_last.step IS NOT NULL OR p_prior_status IS NOT DISTINCT FROM 'closed'));
END;
$function$;

COMMENT ON FUNCTION private.record_gift_dispute_step(public.gift_disputes, UUID, TEXT, TIMESTAMPTZ) IS
  'Keeps the step that a dispute just took, after its row and the entries of its gift changed. The caller holds the dispute''s row (AL-3702).';

CREATE FUNCTION private.gift_dispute_step_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $function$
DECLARE
  v_dispute public.gift_disputes%ROWTYPE;
  v_gift_id UUID;
  v_posted_at TIMESTAMPTZ;
  v_shares_agree BOOLEAN;
BEGIN
  SELECT c.* INTO STRICT v_dispute
    FROM public.gift_disputes AS c
   WHERE c.tenant_id = NEW.tenant_id
     AND c.id = NEW.gift_dispute_id;

  SELECT g.id, g.posted_at INTO v_gift_id, v_posted_at
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = NEW.tenant_id
     AND g.donation_id = v_dispute.donation_id;

  -- The last step says what the row says.
  IF NOT EXISTS (
       SELECT 1 FROM private.gift_dispute_steps AS later
        WHERE later.tenant_id = NEW.tenant_id
          AND later.gift_dispute_id = NEW.gift_dispute_id
          AND later.step > NEW.step)
     AND (NEW.amount_cents, NEW.gift_cents, CASE NEW.kind
            WHEN 'opened' THEN 'open'
            WHEN 'lost' THEN 'lost'
            WHEN 'called_off' THEN 'closed'
            ELSE 'won' END)
       IS DISTINCT FROM (v_dispute.amount_cents, v_dispute.gift_cents, v_dispute.status) THEN
    RAISE EXCEPTION 'gift_dispute_step_differs' USING ERRCODE = '23514';
  END IF;

  v_shares_agree := CASE
    WHEN NEW.kind IN ('won', 'called_off') THEN
      NEW.line_shares IS NOT DISTINCT FROM (
        SELECT s.line_shares FROM private.gift_dispute_steps AS s
         WHERE s.tenant_id = NEW.tenant_id
           AND s.gift_dispute_id = NEW.gift_dispute_id
           AND s.step = NEW.step - 1
           AND s.kind = 'opened')
    WHEN NEW.line_shares IS NULL THEN
      -- Posting later in this same transaction stamps posted_at with its start.
      v_gift_id IS NULL OR NEW.shares_unknown
        OR v_posted_at >= LEAST(NEW.recorded_at, pg_catalog.now())
    ELSE
      NEW.gift_cents = (
        SELECT COALESCE(pg_catalog.sum(n.value::BIGINT), 0)
          FROM pg_catalog.jsonb_each_text(NEW.line_shares) AS n)
      AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.jsonb_each_text(NEW.line_shares) AS n
          LEFT JOIN public.posted_gift_lines AS l
            ON l.tenant_id = NEW.tenant_id
           AND l.posted_gift_id = v_gift_id
           AND l.id = n.key::UUID
         WHERE l.id IS NULL OR n.value::BIGINT < 1)
      AND (NEW.kind = 'opened' OR NEW.line_shares = private.gift_dispute_entry_shares(
        NEW.tenant_id, v_gift_id, v_dispute.dispute_id, NEW.kind))
  END;

  IF v_shares_agree IS NOT TRUE THEN
    RAISE EXCEPTION 'gift_dispute_step_shares' USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$function$;

COMMENT ON FUNCTION private.gift_dispute_step_complete() IS
  'At commit: a step agrees with its dispute, its shares add up to what falls on the gift, and those of a loss or of a win after it equal the entries of the gift (AL-3702).';

CREATE CONSTRAINT TRIGGER gift_dispute_steps_complete
  AFTER INSERT ON private.gift_dispute_steps
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.gift_dispute_step_complete();

CREATE FUNCTION private.minor_units_text(p_units BIGINT, p_currency TEXT)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $function$
  SELECT COALESCE((
    SELECT pg_catalog.to_char(p_units / pg_catalog.power(10::NUMERIC, m.exponent),
             'FM999,999,999,999,990' || CASE WHEN m.exponent > 0
               THEN '.' || pg_catalog.repeat('0', m.exponent) ELSE '' END)
      FROM public.currency_metadata AS m
     WHERE m.code = p_currency
  ), p_units::TEXT || ' minor units');
$function$;

COMMENT ON FUNCTION private.minor_units_text(BIGINT, TEXT) IS
  'An amount in the smallest unit of a currency, written with its decimals: 10300 in usd is 103.00 (AL-3702).';

CREATE FUNCTION private.dispute_excess_note(p_dispute public.gift_disputes)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT pg_catalog.format(
           '%s disputed, %s of it from this gift. %s was above what was left when the dispute %s.',
           private.minor_units_text(p_dispute.amount_cents, p_dispute.currency),
           private.minor_units_text(p_dispute.gift_cents, p_dispute.currency),
           private.minor_units_text(p_dispute.amount_cents - p_dispute.gift_cents, p_dispute.currency),
           CASE p_dispute.status WHEN 'open' THEN 'opened' ELSE 'was lost' END)
   WHERE p_dispute.status IN ('open', 'lost')
     AND p_dispute.gift_cents < p_dispute.amount_cents;
$function$;

COMMENT ON FUNCTION private.dispute_excess_note(public.gift_disputes) IS
  'Tells staff how much of a dispute that is open or lost was above what was left of its gift, and when that was: a refund that fails later leaves it true. NULL otherwise (AL-3702).';

CREATE FUNCTION private.with_dispute_excess(p_description TEXT, p_tenant_id UUID, p_donation_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT CASE WHEN n.notes IS NULL THEN d.kept
           ELSE pg_catalog.concat_ws(' ', NULLIF(d.kept, ''), n.notes) END
    FROM (
      SELECT pg_catalog.regexp_replace(p_description,
        ' *[0-9.,]+( minor units)? disputed, [0-9.,]+( minor units)? of it from this gift[.] [0-9.,]+( minor units)? was above what was left when the dispute (opened|was lost)[.]',
        '', 'g') AS kept
    ) AS d
   CROSS JOIN (
     SELECT pg_catalog.string_agg(
              private.dispute_excess_note(c), ' ' ORDER BY c.observed_at, c.id) AS notes
       FROM public.gift_disputes AS c
      WHERE c.tenant_id = p_tenant_id
        AND c.donation_id = p_donation_id
   ) AS n;
$function$;

COMMENT ON FUNCTION private.with_dispute_excess(TEXT, UUID, UUID) IS
  'The description of a task with what each dispute of its gift has above the gift now, in place of what it said of that before (AL-3702).';

CREATE FUNCTION private.lost_excess_note(p_tenant_id UUID, p_donation_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $function$
  SELECT COALESCE((
    SELECT pg_catalog.format(
             ' A lost dispute took %s more than the gift had left. The payment provider may already have the reinstated money.',
             private.minor_units_text(
               pg_catalog.sum(c.amount_cents - c.gift_cents)::BIGINT, pg_catalog.min(c.currency)))
      FROM public.gift_disputes AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.donation_id = p_donation_id
       AND c.status = 'lost'
    HAVING pg_catalog.sum(c.amount_cents - c.gift_cents) > 0
  ), '');
$function$;

COMMENT ON FUNCTION private.lost_excess_note(UUID, UUID) IS
  'What a refund that fails adds to its task when a lost dispute of the same gift took more than the gift had left. Empty otherwise (AL-3702).';

REVOKE ALL ON FUNCTION
  private.gift_dispute_called_off_at(private.gift_dispute_steps),
  private.gift_dispute_withdrawals(UUID, UUID),
  private.gift_dispute_hold_day(private.gift_dispute_steps)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION
  private.gift_dispute_entry_shares(UUID, UUID, TEXT, TEXT),
  private.gift_dispute_first_day(public.gift_disputes),
  private.record_gift_dispute_step(public.gift_disputes, UUID, TEXT, TIMESTAMPTZ),
  private.gift_dispute_step_complete(),
  private.minor_units_text(BIGINT, TEXT),
  private.dispute_excess_note(public.gift_disputes),
  private.with_dispute_excess(TEXT, UUID, UUID),
  private.lost_excess_note(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  private.gift_dispute_entry_shares(UUID, UUID, TEXT, TEXT),
  private.gift_dispute_first_day(public.gift_disputes),
  private.record_gift_dispute_step(public.gift_disputes, UUID, TEXT, TIMESTAMPTZ),
  private.minor_units_text(BIGINT, TEXT),
  private.dispute_excess_note(public.gift_disputes),
  private.with_dispute_excess(TEXT, UUID, UUID),
  private.lost_excess_note(UUID, UUID)
  TO tenant_guard;

-- Each function below changes in the named places only, so whatever else its text says stays.
-- Only its owner may replace a function, and tenant_guard owns the two reducers and the
-- settlement of parked payments.
--
-- An opening package and its change guard need the current hold. Its first day after a
-- call-off is the reopening step, even when the provider repeats the original creation
-- date. Keep the first opening separate for the immutable history and its reconstruction.
-- A plain win can also mark an obsolete loss processed. Only a lost step proves a reversal
-- before a win. Of the signed dates for each decision, take the earliest within that hold
-- and, for a reinstatement, on or after the loss. Equal times follow step order. If every
-- report predates its prerequisite, keep the accepted movement at that boundary until a
-- compatible report arrives. Payments with no matching gift retain their original dates.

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
       $old$    SELECT CASE
             WHEN t.taken_at IS NOT NULL THEN t.taken_at
             WHEN t.disputed_at IS NULL OR t.was_inquiry THEN t.disputed_at
             ELSE LEAST(t.made_at, t.disputed_at)
           END, t.lost_at, t.won_at, t.called_off_at$old$,
       $new$    SELECT first_day.opened_at, lost.at, won.at,
           CASE WHEN t.gift_dispute_id IS NULL THEN t.called_off_at ELSE called_off.at END$new$),
      ('private.provider_dispute_days(uuid,text,boolean,text)', 2,
       $old$               pg_catalog.min(m.told_at) FILTER (
                 WHERE m.status IN ('needs_response', 'under_review', 'lost', 'won')) AS disputed_at,
               pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'lost') AS lost_at,
               pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'won') AS won_at,$old$,
       $new$               pg_catalog.min(m.told_at) FILTER (
                 WHERE m.status IN ('needs_response', 'under_review')) AS first_open,
               pg_catalog.min(m.told_at) FILTER (
                 WHERE m.status IN ('needs_response', 'under_review', 'lost', 'won')) AS disputed_at,
               pg_catalog.array_agg(m.told_at) FILTER (WHERE m.status = 'lost') AS losses,
               pg_catalog.array_agg(m.told_at) FILTER (WHERE m.status = 'won') AS wins,
               pg_catalog.any_value(m.gift_dispute_id) AS gift_dispute_id,$new$),
      ('private.provider_dispute_days(uuid,text,boolean,text)', 3,
       $old$                   e.event_created_at AS told_at
              FROM public.stripe_connect_events AS e
             WHERE e.tenant_id = p_tenant_id$old$,
       $new$                   e.event_created_at AS told_at, e.gift_dispute_id, e.withdrawn_at
              FROM private.provider_dispute_reports AS e
             WHERE e.tenant_id = p_tenant_id
               AND e.dates_dispute$new$),
      ('private.provider_dispute_days(uuid,text,boolean,text)', 4,
       $old$      ) AS t;$old$,
       $new$      ) AS t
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
     ) AS won;$new$),
      ('private.provider_dispute_days(uuid,text,boolean,text)', 5,
       $old$               pg_catalog.min((
                 SELECT pg_catalog.min(private.provider_time(b.change -> 'created'))
                   FROM pg_catalog.jsonb_array_elements(
                     CASE WHEN pg_catalog.jsonb_typeof(m.told -> 'balance_transactions') = 'array'
                       THEN m.told -> 'balance_transactions' ELSE '[]'::JSONB END) AS b(change)
                  WHERE pg_catalog.jsonb_typeof(b.change -> 'amount') = 'number'
                    AND b.change ->> 'amount' LIKE '-%')) AS taken_at$old$,
       $new$               pg_catalog.min(m.withdrawn_at) AS taken_at$new$),
      ('private.accounting_gift_disputes(uuid,uuid,date)', 1,
       $old$(t.opened_at AT TIME ZONE k.zone)::DATE,$old$,
       $new$h.opened_on,$new$),
      ('private.accounting_gift_disputes(uuid,uuid,date)', 2,
       $old$           AND (p_from IS NULL OR c.status = 'open'
                OR (c.observed_at AT TIME ZONE z.zone)::DATE >= p_from)$old$,
       $new$           AND (c.status <> 'closed' OR EXISTS (
                 SELECT 1 FROM private.gift_dispute_steps AS s
                  WHERE s.tenant_id = c.tenant_id AND s.gift_dispute_id = c.id
                    AND s.kind = 'called_off'))
           AND (p_from IS NULL OR c.status = 'open'
                OR (c.observed_at AT TIME ZONE z.zone)::DATE >= p_from
                OR (p_from <> 'infinity' AND EXISTS (
                  SELECT 1 FROM private.gift_dispute_date_checks AS q
                   WHERE q.tenant_id = c.tenant_id AND q.gift_dispute_id = c.id)))$new$),
      ('private.accounting_gift_disputes(uuid,uuid,date)', 3,
       $old$  -- One the provider called off is over, but it held money until then. No day of a
  -- dispute is later than the last message about it that Giving recorded. OFFSET 0 keeps
  -- the planner from asking for the days, which cost much more, before the rest.$old$,
       $new$  -- A prevention alone held no money. A backdated decision or a late
  -- withdrawal can make a day of the dispute later than observed_at.
  -- OFFSET 0 keeps ordinary older decisions out of the provider lookup.$new$),
      ('private.accounting_gift_disputes(uuid,uuid,date)', 4,
       $old$     WHERE t.opened_at IS NOT NULL;$old$,
       $new$     CROSS JOIN LATERAL (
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
            OR (t.changed_at AT TIME ZONE k.zone)::DATE >= p_from);$new$),
      ('private.accounting_gift_changes_since(uuid,uuid,date)', 1,
       $old$            WHERE c.opened_on >= p_from
               OR (c.status <> 'open' AND c.last_change_on >= p_from)
$old$,
       $new$            WHERE c.opened_on >= p_from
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
$new$),
      ('private.accounting_staged_gifts_left(uuid,uuid,date,uuid[])', 1,
       $old$      SELECT c.amount_cents
        FROM public.gift_disputes AS c
$old$,
       $new$      SELECT c.gift_cents
        FROM public.gift_disputes AS c
$new$),
      ('private.accounting_staged_gifts_left(uuid,uuid,date,uuid[])', 2,
       $old$           -- Giving also finishes stale messages after a plain win. It must have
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
$old$,
       $new$           -- Giving also finishes stale messages after a plain win. Only a step proves
           -- that it accepted a loss before the win. lost_at has that loss's day, also
           -- when a report that staff settled as already recorded gives it.
           AND EXISTS (
             SELECT 1 FROM private.gift_dispute_steps AS s
              WHERE s.tenant_id = p_tenant_id AND s.gift_dispute_id = c.id AND s.kind = 'lost')))
$new$),
      ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)', 1,
       $old$ IF message->>'settle'='already_recorded' AND e.event_type NOT LIKE 'charge.dispute.%' THEN
$old$,
       $new$ IF message->>'settle'='already_recorded' AND e.event_type LIKE 'charge.dispute.%' THEN
   INSERT INTO private.gift_dispute_date_checks(tenant_id,gift_dispute_id)
   SELECT d.tenant_id,d.id FROM public.gift_disputes d
    WHERE d.tenant_id=ctx.tenant_id AND d.provider_account_ref=e.provider_account_id
      AND d.livemode=e.livemode AND d.dispute_id=e.raw_payload#>>'{data,object,id}'
   ON CONFLICT DO NOTHING;
 END IF;
 IF message->>'settle'='already_recorded' AND e.event_type NOT LIKE 'charge.dispute.%' THEN
$new$),
      ('private.current_receipt_source(uuid,uuid)', 1,
       $old$          SELECT 'dispute' AS reason, d.dispute_id AS reference, d.amount_cents AS amount
$old$,
       $new$          SELECT 'dispute' AS reason, d.dispute_id AS reference, d.gift_cents AS amount
$new$),
      ('private.available_dispute_cents(uuid,uuid,text,text,uuid)', 1,
       $old$ SELECT greatest(0::bigint,m.cents) FROM private.dispute_cash_margin(
$old$,
       $new$ SELECT greatest(0::bigint,m.cents,
   CASE WHEN p_dispute IS NOT NULL AND p_refund IS NULL AND p_attempt IS NULL THEN (
     SELECT c.reserved_cents FROM public.gift_disputes c
     WHERE c.tenant_id=p_tenant AND c.donation_id=p_donation AND c.dispute_id=p_dispute
   ) END) FROM private.dispute_cash_margin(
$new$),
      ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)', 1,
       $old$ CROSS JOIN LATERAL (SELECT sum(c.amount_cents) FILTER(WHERE c.status='lost') AS lost,
     coalesce(sum(c.reserved_cents) FILTER(WHERE c.dispute_id IS DISTINCT FROM p_dispute),0) +
$old$,
       $new$ -- Another dispute gets what the gift's parts of the disputes leave. A new refund and a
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
$new$),
      ('private.dispute_cash_margin(uuid,uuid,text,text,uuid,bigint)', 2,
       $old$        SELECT r.dispute_id,max(greatest(0,r.cents-coalesce(CASE WHEN booked.status='lost' THEN booked.amount_cents ELSE booked.reserved_cents END,0))) AS cents
$old$,
       $new$        SELECT r.dispute_id,max(greatest(0,least(r.cents,d.amount)-coalesce(CASE
          WHEN ask.whole AND booked.status IN ('open','lost') THEN booked.amount_cents
          WHEN booked.status='lost' THEN booked.gift_cents ELSE booked.reserved_cents END,0))) AS cents
$new$),
      ('private.finalize_preposted_gift_effects(uuid,uuid)', 1,
       $old$    PERFORM private.book_gift_effect_entries(
      c.tenant_id, g.id, c.donation_id, c.dispute_id, c.amount_cents, NULL, 'dispute', false
    );
$old$,
       $new$    IF c.gift_cents > 0 THEN
      PERFORM private.book_gift_effect_entries(
        c.tenant_id, g.id, c.donation_id, c.dispute_id, c.gift_cents, NULL, 'dispute', false
      );
    END IF;
$new$),
      ('private.finalize_preposted_gift_effects(uuid,uuid)', 2,
       $old$    disputed_total := disputed_total + c.amount_cents;
$old$,
       $new$    disputed_total := disputed_total + c.gift_cents;
$new$),
      ('private.parked_case_snapshot_evidence(uuid,uuid)', 1,
       $old$sum(CASE WHEN q.status='lost' THEN q.amount_cents ELSE q.reserved_cents END)$old$,
       $new$sum(CASE WHEN q.status='lost' THEN q.gift_cents ELSE q.reserved_cents END)$new$),
      ('private.post_preposted_dispute_loss()', 1,
       $old$   PERFORM private.book_gift_effect(c.tenant_id,gift,c.donation_id,c.dispute_id,c.amount_cents,NULL,'dispute',false);
$old$,
       $new$   IF c.gift_cents>0 THEN
     PERFORM private.book_gift_effect(c.tenant_id,gift,c.donation_id,c.dispute_id,c.gift_cents,NULL,'dispute',false);
   END IF;
$new$),
      ('private.refresh_deferred_payment_attention(uuid,uuid,boolean)', 1,
       $old$  dispute text;
  dispute_note text;
$old$,
       $new$  dispute text;
  above_gift boolean;
  dispute_note text;
$new$),
      ('private.refresh_deferred_payment_attention(uuid,uuid,boolean)', 2,
       $old$    SELECT c.status INTO dispute
$old$,
       $new$    SELECT c.status, c.gift_cents < c.amount_cents INTO dispute, above_gift
$new$),
      ('private.refresh_deferred_payment_attention(uuid,uuid,boolean)', 3,
       $old$    WHEN 'closed' THEN 'Payment dispute closed. Check the gift balance and posting status.'
  END;
$old$,
       $new$    WHEN 'closed' THEN 'Payment dispute closed. Check the gift balance and posting status.'
  END;
  IF above_gift AND dispute IN ('open', 'lost') THEN
    dispute_note := dispute_note || ' The disputed amount was above what was left of the gift.';
  END IF;
  IF reinstated AND private.lost_excess_note(p_tenant, intake) <> '' THEN
    refund_note := refund_note || ' A lost dispute took more than the gift had left, so the payment provider may already have this money.';
  END IF;
$new$),
      ('private.reviewed_open_dispute_events(uuid,uuid)', 1,
       $old$   AND obj->>'currency'=d.currency AND (NOT obj?'livemode' OR obj->'livemode'=to_jsonb(e.livemode))
   AND amount.cents<=d.amount
$old$,
       $new$   AND obj->>'currency'=d.currency AND (NOT obj?'livemode' OR obj->'livemode'=to_jsonb(e.livemode))
   AND amount.cents IS NOT NULL
$new$),
      ('private.settle_returned_staged_gift(uuid,uuid,text,uuid)', 1,
       $old$  SELECT COALESCE(pg_catalog.sum(gd.amount_cents), 0)::bigint,
$old$,
       $new$  SELECT COALESCE(pg_catalog.sum(gd.gift_cents), 0)::bigint,
$new$),
      ('private.stopped_provider_message(uuid,uuid)', 1,
       $old$   ELSIF v_currency<>d.currency THEN cause:='other_currency';
   ELSIF v_amount>d.amount THEN cause:='above_gift';
$old$,
       $new$   ELSIF v_currency<>d.currency THEN cause:='other_currency';
$new$),
      ('private.stopped_provider_message(uuid,uuid)', 2,
       $old$   ELSIF stage IS NULL THEN cause:='payment_not_recorded';
   ELSIF told IN ('open','lost') AND v_amount>private.available_dispute_cents(p_tenant_id,d.id,reference,NULL,NULL) THEN cause:='above_balance';
$old$,
       $new$   ELSIF stage IS NULL THEN cause:='payment_not_recorded';
$new$),
      ('private.posted_change_effect(uuid,uuid,text,jsonb)', 1,
       $old$           SELECT pg_catalog.sum(c.amount_cents)
             FROM public.gift_disputes AS c
$old$,
       $new$           SELECT pg_catalog.sum(c.gift_cents)
             FROM public.gift_disputes AS c
$new$),
      ('public.donor_portal_gift_page(uuid,uuid,uuid,text,integer)', 1,
       $old$      coalesce((SELECT sum(c.amount_cents) FROM public.gift_disputes c
$old$,
       $new$      coalesce((SELECT sum(c.gift_cents) FROM public.gift_disputes c
$new$),
      ('public.posted_gift_effective_lines_for_tenant(uuid,uuid,boolean)', 1,
       $old$ SELECT l.*,coalesce((SELECT sum(c.amount_cents) FROM public.gift_disputes c
$old$,
       $new$ SELECT l.*,coalesce((SELECT sum(c.gift_cents) FROM public.gift_disputes c
$new$),
      ('public.staff_crm_person_record(uuid,integer)', 1,
       $old$                        'amount_cents', x.amount_cents,
                        'reserved_cents', x.reserved_cents,
                        'currency', x.currency
$old$,
       $new$                        'amount_cents', x.amount_cents,
                        'gift_cents', x.gift_cents,
                        'reserved_cents', x.reserved_cents,
                        'currency', x.currency
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 1,
       $old$ provider_id text; provider_status text; next_state text; amount bigint; decision text; prior_state text;
$old$,
       $new$ provider_id text; provider_status text; next_state text; amount bigint; decision text; prior_state text; from_gift bigint;
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 2,
       $old$   ELSIF obj->>'currency' IS DISTINCT FROM intake.currency OR amount>intake.amount THEN decision:='needs_review';
$old$,
       $new$   ELSIF obj->>'currency' IS DISTINCT FROM intake.currency THEN decision:='needs_review';
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 3,
       $old$     ELSIF next_state IN ('open','lost') AND amount>private.available_dispute_cents(p_tenant_id,intake.id,provider_id,NULL,NULL) THEN
       decision:='needs_review';
     ELSE
       IF c.id IS NULL THEN
         INSERT INTO public.gift_disputes(tenant_id,donation_id,provider_account_ref,livemode,payment_intent_id,dispute_id,amount_cents,currency,status,last_event_id,observed_at)
         VALUES(p_tenant_id,intake.id,e.provider_account_id,e.livemode,obj->>'payment_intent',provider_id,amount,intake.currency,next_state,p_event_id,e.event_created_at)
         RETURNING * INTO c;
       ELSE
         UPDATE public.gift_disputes d SET status=next_state,last_event_id=p_event_id,observed_at=greatest(c.observed_at,e.event_created_at)
$old$,
       $new$     ELSE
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
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 4,
       $old$         PERFORM private.book_gift_effect(p_tenant_id,gift,intake.id,provider_id,amount,NULL,'dispute',next_state='won');
$old$,
       $new$         IF c.gift_cents>0 THEN
           PERFORM private.book_gift_effect(p_tenant_id,gift,intake.id,provider_id,c.gift_cents,NULL,'dispute',next_state='won');
         END IF;
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 5,
       $old$ IF decision='applied' THEN
   -- The accepted case now owns this exposure. Finish only older, verified
$old$,
       $new$ IF decision='applied' THEN
   -- The event now has its durable application timestamp. Only a transition
   -- writes a step, even when a repeat advanced last_event_id.
   IF c.last_event_id=p_event_id AND c.status IS DISTINCT FROM prior_state THEN
     PERFORM private.record_gift_dispute_step(c,gift,prior_state,e.event_created_at);
   END IF;
   -- The accepted case now owns this exposure. Finish only older, verified
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 6,
       $old$   UPDATE public.mission_control_tasks t SET description=pg_catalog.format(
     'Payment dispute %s. Disputed amount %s minor units (%s). Reserved %s minor units.',
     c.status,pg_catalog.to_char(c.amount_cents,'FM999,999,999,999,990'),pg_catalog.upper(c.currency),
     pg_catalog.to_char(c.reserved_cents,'FM999,999,999,999,990'))
$old$,
       $new$   UPDATE public.mission_control_tasks t SET description=CASE WHEN private.dispute_excess_note(c) IS NOT NULL
     THEN pg_catalog.format('Payment dispute %s (%s).',c.status,pg_catalog.upper(c.currency))
     ELSE pg_catalog.format(
     'Payment dispute %s. Disputed amount %s minor units (%s). Reserved %s minor units.',
     c.status,pg_catalog.to_char(c.amount_cents,'FM999,999,999,999,990'),pg_catalog.upper(c.currency),
     pg_catalog.to_char(c.reserved_cents,'FM999,999,999,999,990')) END
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 7,
       $old$        WHERE s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);
$old$,
       $new$        WHERE s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);
   -- A task can be about a refund of the same gift too. It names the excess all the same.
   UPDATE public.mission_control_tasks t SET description=private.with_dispute_excess(t.description,p_tenant_id,intake.id)
    WHERE t.tenant_id=p_tenant_id AND t.id=task
      AND t.description IS DISTINCT FROM private.with_dispute_excess(t.description,p_tenant_id,intake.id);
$new$),
      ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)', 8,
       $old$       AND (NOT reviewed.is_lost OR c.status IN ('lost','won'));
   END IF;
$old$,
       $new$       AND (NOT reviewed.is_lost OR c.status IN ('lost','won'));
   END IF;
   -- Include reconciled messages, out-of-order observations and withdrawal
   -- evidence, even if the current report made no transition.
   IF (c.status<>'warning' AND FOUND) OR e.event_created_at<c.observed_at
      OR obj->'balance_transactions'<>'[]'::jsonb THEN
     INSERT INTO private.gift_dispute_date_checks(tenant_id,gift_dispute_id)
     VALUES(p_tenant_id,c.id) ON CONFLICT DO NOTHING;
   END IF;
$new$),
      ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)', 1,
       $old$     'Confirmed refunds of %s minor units and reinstated %s minor units after refund failure. Review the gift balance and posting status.',
     observed+reinstated_cents,reinstated_cents)
$old$,
       $new$     'Confirmed refunds of %s minor units and reinstated %s minor units after refund failure. Review the gift balance and posting status.',
     observed+reinstated_cents,reinstated_cents)||private.lost_excess_note(p_tenant_id,intake)
$new$),
      ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)', 2,
       $old$          ELSE 'Confirmed refund of %s minor units. Review the gift balance and posting status.' END,
     abs(observed))
$old$,
       $new$          ELSE 'Confirmed refund of %s minor units. Review the gift balance and posting status.' END,
     abs(observed))||CASE WHEN observed<0 THEN private.lost_excess_note(p_tenant_id,intake) ELSE '' END
$new$),
      ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)', 1,
       $old$sum(CASE WHEN q.status='lost' THEN q.amount_cents ELSE q.reserved_cents END)$old$,
       $new$sum(CASE WHEN q.status='lost' THEN q.gift_cents ELSE q.reserved_cents END)$new$)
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

-- The signed reports are the append-only correction evidence. Never move the step,
-- change its source, or count the gift twice. Chronological readers see the event
-- supporting the effective day alongside the original reducer event.
CREATE VIEW private.effective_gift_dispute_steps WITH (security_invoker = true) AS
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
REVOKE ALL ON private.effective_gift_dispute_steps FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- NULL says that the records leave more than one answer, so the step is marked instead of
-- guessed. The upgrade never stops on it: a refund that failed long ago mustn't hold back a
-- release, and the money of the dispute is exact without the split.
CREATE FUNCTION private.gift_dispute_opening_shares(
  p_dispute public.gift_disputes, p_gift_id UUID, p_opening public.stripe_connect_events
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $shares$
DECLARE
  v_entry public.posted_gift_entries%ROWTYPE;
  v_applied TIMESTAMPTZ;
  -- Some records have only the start of their transaction. A start proves that the rest
  -- came later. It proves that the rest came before the opening only when no transaction
  -- can last so long. Nothing limits a transaction, and a statement of Giving may take a
  -- minute or two, so this leaves far more than that.
  v_surely_before CONSTANT TIMESTAMPTZ := p_opening.received_at - INTERVAL '1 hour';
  v_later UUID[] := '{}';
  v_ids UUID[];
  v_weights BIGINT[];
  v_available BIGINT;
  v_holds JSONB[] := '{}';
  v_hold RECORD;
BEGIN
  SELECT pg_catalog.array_agg(l.id ORDER BY l.line_number) INTO v_ids
    FROM public.posted_gift_lines AS l
   WHERE l.tenant_id = p_dispute.tenant_id AND l.posted_gift_id = p_gift_id;
  IF pg_catalog.cardinality(v_ids) = 1 THEN
    RETURN pg_catalog.jsonb_build_object(v_ids[1], p_dispute.amount_cents);
  END IF;

  -- Entry and receipt times can both be the start of the same transaction.
  -- A refund list can post some members and retry the rest. Its last update
  -- proves the movement happened by then, never that it waited until then.
  FOR v_entry IN
    SELECT e.* FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p_dispute.tenant_id AND e.posted_gift_id = p_gift_id
  LOOP
    v_applied := NULL;
    -- Only an entry of 20270357366771 or later is dated after the start of its transaction,
    -- which effective_at keeps. That is the time it was written under the lock of the gift.
    IF v_entry.created_at > v_entry.effective_at THEN
      v_applied := v_entry.created_at;
    ELSIF v_entry.entry_kind IN ('refund_reversal', 'refund_reinstatement') THEN
      SELECT pg_catalog.min(e.updated_at) INTO v_applied
        FROM public.payment_observations AS o
        JOIN public.stripe_connect_events AS e ON e.tenant_id = o.tenant_id AND e.id = o.event_id
       WHERE o.tenant_id = p_dispute.tenant_id AND o.donation_id = p_dispute.donation_id
         AND o.created_at = v_entry.created_at
         AND o.effect_kind = CASE v_entry.entry_kind WHEN 'refund_reversal'
                               THEN 'refund_confirmed' ELSE 'refund_failed' END
         AND CASE WHEN e.event_type = 'charge.refunded' THEN
           e.updated_at < p_opening.updated_at AND CASE v_entry.entry_kind
             WHEN 'refund_reinstatement' THEN e.processing_outcome -> 'reinstated_refund_ids'
               ? pg_catalog.split_part(v_entry.source_key, '/', 1)
             ELSE e.raw_payload #> '{data,object,refunds,data}'
               @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                 'id', pg_catalog.split_part(v_entry.source_key, '/', 1), 'status', 'succeeded'))
           END
         ELSE e.raw_payload #>> '{data,object,id}' = pg_catalog.split_part(v_entry.source_key, '/', 1)
         END;
    ELSIF v_entry.entry_kind IN ('dispute_reversal', 'dispute_reinstatement') THEN
      SELECT pg_catalog.min(e.updated_at) INTO v_applied
        FROM private.provider_dispute_reports AS e
       WHERE e.tenant_id = p_dispute.tenant_id AND e.provider_account_id = p_dispute.provider_account_ref
         AND e.livemode = p_dispute.livemode AND e.gift_dispute_id IS NOT NULL
         AND e.raw_payload #>> '{data,object,payment_intent}' = p_dispute.payment_intent_id
         AND e.raw_payload #>> '{data,object,id}' = pg_catalog.split_part(v_entry.source_key, '/', 1)
         AND e.raw_payload #>> '{data,object,status}' = CASE v_entry.entry_kind
               WHEN 'dispute_reversal' THEN 'lost' ELSE 'won' END
         AND e.processing_status = 'processed' AND e.processing_outcome ->> 'outcome' = 'applied'
         AND NOT e.processing_outcome ? 'reconciled_by';
    END IF;

    IF v_applied IS NULL AND v_entry.created_at NOT BETWEEN v_surely_before AND p_opening.updated_at THEN
      v_applied := v_entry.created_at;
    END IF;
    IF v_applied IS NULL OR v_applied = p_opening.updated_at THEN
      RETURN NULL;
    END IF;
    IF v_applied > p_opening.updated_at THEN
      v_later := pg_catalog.array_append(v_later, v_entry.id);
    END IF;
  END LOOP;

  -- A staff refund sets lines aside until it is booked, or released when it is refused,
  -- stopped, given up or failed. The release lies between free_from and free_by.
  FOR v_hold IN
    SELECT r.allocations, o.created_at, free.free_from, free.free_by
      FROM private.posted_refund_reservations AS r
      JOIN public.donation_saga_outbox AS o ON o.tenant_id = r.tenant_id AND o.id = r.operation_id
      LEFT JOIN private.gift_refunds AS f ON f.tenant_id = r.tenant_id AND f.donation_id = r.donation_id
        AND f.account = p_dispute.provider_account_ref AND f.livemode = p_dispute.livemode
        AND f.refund_id = r.refund_id
      LEFT JOIN public.stripe_connect_events AS failure
        ON failure.tenant_id = f.tenant_id AND failure.id = f.last_event_id
     CROSS JOIN LATERAL (
       -- The task of a dead letter has the start of its transaction.
       SELECT pg_catalog.min(l.created_at) AS at
         FROM public.mission_control_task_links AS l
        WHERE l.tenant_id = o.tenant_id AND l.record_type = 'donation_saga_outbox'
          AND l.record_id = o.id::TEXT AND l.relationship = 'provider_request_dead_letter'
     ) AS stopped
     CROSS JOIN LATERAL (
       SELECT pg_catalog.min(a.resolved_at) AS at
         FROM public.parked_provider_resolutions AS a
        WHERE a.tenant_id = o.tenant_id AND a.item_kind = 'operation' AND a.item_id = o.id
          AND a.outcome = 'abandoned'
     ) AS given_up
     CROSS JOIN LATERAL (
       SELECT CASE
           -- The provider's answer linked the refund after the opening, whatever Giving had
           -- decided before. That decision released the lines, and its own record says when.
           WHEN o.status = 'linked' AND o.updated_at > p_opening.updated_at THEN CASE
             WHEN stopped.at IS NOT NULL THEN stopped.at
             WHEN given_up.at IS NOT NULL THEN
               CASE WHEN r.read_attempt > 0 OR o.first_sent_at IS NULL THEN given_up.at ELSE '-infinity' END
             WHEN o.last_error_code IS NULL OR EXISTS (
               SELECT 1 FROM public.payment_repair_cases AS c
                WHERE c.tenant_id = o.tenant_id AND c.operation_id = o.id
                  AND c.resolution = 'provider_linked') THEN 'infinity'
             ELSE '-infinity' END
           WHEN o.status = 'abandoned' AND o.park_reason = 'dead_letter' THEN COALESCE(stopped.at, '-infinity')
           WHEN o.status IN ('refused', 'dead_letter', 'abandoned') THEN o.updated_at
           WHEN f.state = 'failed' AND f.last_event_id IS NULL THEN o.updated_at
           -- A refund list can be worked off again after it told of the failure.
           WHEN f.state = 'failed' AND failure.event_type = 'charge.refunded' THEN '-infinity'
           WHEN f.state = 'failed' THEN failure.updated_at
           ELSE 'infinity' END AS free_from,
         CASE
           WHEN o.status = 'linked' AND o.updated_at > p_opening.updated_at THEN CASE
             WHEN stopped.at < v_surely_before THEN stopped.at
             WHEN stopped.at IS NULL THEN COALESCE(given_up.at, 'infinity')
             ELSE 'infinity' END
           WHEN o.status = 'abandoned' AND o.park_reason = 'dead_letter'
             AND stopped.at < v_surely_before THEN stopped.at
           WHEN o.status IN ('refused', 'dead_letter', 'abandoned') THEN o.updated_at
           WHEN f.state = 'failed' AND f.last_event_id IS NULL THEN o.updated_at
           WHEN f.state = 'failed' THEN failure.updated_at
           ELSE 'infinity' END AS free_by
     ) AS free
     WHERE r.tenant_id = p_dispute.tenant_id AND r.posted_gift_id = p_gift_id
       AND o.created_at <= p_opening.updated_at
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_entries AS d
          WHERE d.tenant_id = r.tenant_id AND d.posted_gift_id = p_gift_id
            AND d.entry_kind = 'refund_reversal' AND pg_catalog.split_part(d.source_key, '/', 1) = r.refund_id
            AND d.id <> ALL(v_later))
  LOOP
    CONTINUE WHEN v_hold.free_by < p_opening.updated_at;
    IF v_hold.created_at >= v_surely_before
       OR (v_hold.free_from > p_opening.updated_at) IS NOT TRUE THEN
      RETURN NULL;
    END IF;
    v_holds := pg_catalog.array_append(v_holds, v_hold.allocations);
  END LOOP;

  SELECT pg_catalog.array_agg(n.id ORDER BY n.line_number),
         pg_catalog.array_agg(n.cents ORDER BY n.line_number), pg_catalog.sum(n.cents)
    INTO v_ids, v_weights, v_available
    FROM (
      SELECT l.id, l.line_number, (COALESCE(b.cents, l.amount + COALESCE((
               SELECT pg_catalog.sum(e.amount_delta_cents)
                 FROM public.posted_gift_entries AS e
                WHERE e.tenant_id = l.tenant_id AND e.posted_gift_id = p_gift_id
                  AND e.posted_gift_line_id = l.id AND e.id <> ALL(v_later)), 0))
             - COALESCE((SELECT pg_catalog.sum((h.shares ->> l.id::TEXT)::BIGINT)
                           FROM pg_catalog.unnest(v_holds) AS h(shares)), 0))::BIGINT AS cents
        FROM public.posted_gift_lines AS l
        LEFT JOIN private.historic_designated_balances(p_dispute.tenant_id, p_gift_id, v_later) AS b
          ON b.line_id = l.id
       WHERE l.tenant_id = p_dispute.tenant_id AND l.posted_gift_id = p_gift_id
    ) AS n WHERE n.cents > 0;

  IF COALESCE(v_available, 0) < p_dispute.amount_cents THEN
    RETURN NULL;
  END IF;
  RETURN (
    SELECT pg_catalog.jsonb_object_agg(v_ids[c.place], c.cents)
      FROM pg_catalog.unnest(private.split_by_weight(p_dispute.amount_cents, v_weights))
           WITH ORDINALITY AS c(cents, place)
     WHERE c.cents > 0);
END;
$shares$;
REVOKE ALL ON FUNCTION private.gift_dispute_opening_shares(
  public.gift_disputes, UUID, public.stripe_connect_events)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- Run the very same reconstruction before dropping any history. Only the migration
-- owner can call it, with the dispute's tenant entered for the allocation helpers.
CREATE FUNCTION private.rebuild_gift_dispute_steps(v_dispute public.gift_disputes)
RETURNS SETOF private.gift_dispute_steps
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $rebuild$
DECLARE
  v_opening public.gift_disputes%ROWTYPE := v_dispute;
  v_gift RECORD;
  v_event RECORD;
  v_state TEXT;
  v_next TEXT;
  v_observed TIMESTAMPTZ;
  v_first_after_close BOOLEAN := FALSE;
  v_prevented BOOLEAN := FALSE;
  v_kind TEXT;
  v_kinds TEXT[] := '{}';
  v_events UUID[] := '{}';
  v_source public.stripe_connect_events%ROWTYPE;
  v_lost JSONB;
  v_won JSONB;
  v_shares JSONB;
  v_unknown BOOLEAN;
BEGIN
  IF v_dispute.status = 'warning' THEN
    RETURN;
  END IF;

  SELECT g.id, g.posted_at INTO v_gift
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_dispute.tenant_id
     AND g.donation_id = v_dispute.donation_id;

  v_lost := private.gift_dispute_entry_shares(
    v_dispute.tenant_id, v_gift.id, v_dispute.dispute_id, 'lost');
  v_won := private.gift_dispute_entry_shares(
    v_dispute.tenant_id, v_gift.id, v_dispute.dispute_id, 'won_after_loss');
  -- The reducer marks repeated and stale messages applied too. It writes updated_at
  -- under the dispute lock, even when received_at is the same for a whole transaction.
  -- Follow its decisions in that order. A reconciled observation never ran this transition.
  FOR v_event IN
    SELECT e.id, e.event_created_at, e.raw_payload #>> '{data,object,status}' AS status
      FROM private.provider_dispute_reports AS e
     WHERE e.tenant_id = v_dispute.tenant_id
       AND e.provider_account_id = v_dispute.provider_account_ref
       AND e.livemode = v_dispute.livemode
       AND e.gift_dispute_id = v_dispute.id
       AND e.raw_payload #>> '{data,object,id}' = v_dispute.dispute_id
       AND e.processing_status = 'processed'
       AND e.processing_outcome ->> 'outcome' = 'applied'
       AND NOT e.processing_outcome ? 'reconciled_by'
     ORDER BY e.updated_at, e.id
  LOOP
    v_next := CASE
      WHEN v_event.status IN ('warning_needs_response', 'warning_under_review') THEN 'warning'
      WHEN v_event.status IN ('warning_closed', 'prevented') THEN 'closed'
      WHEN v_event.status IN ('needs_response', 'under_review') THEN 'open'
      WHEN v_event.status IN ('lost', 'won') THEN v_event.status
    END;
    CONTINUE WHEN v_next IS NULL OR v_state = 'won'
      OR (v_state = 'lost' AND v_next <> 'won')
      OR (v_next IN ('warning', 'open', 'closed') AND v_event.event_created_at < v_observed)
      OR (v_state = 'open' AND v_event.status LIKE 'warning_%')
      OR (v_state = 'closed' AND v_next = 'warning');
    IF v_next = 'closed' AND (v_state IS DISTINCT FROM 'closed' OR v_event.event_created_at > v_observed) THEN
      v_prevented := v_event.status = 'prevented';
    END IF;
    v_observed := GREATEST(v_observed, v_event.event_created_at);
    CONTINUE WHEN v_state = v_next;

    v_kind := CASE v_next
      WHEN 'open' THEN 'opened'
      WHEN 'lost' THEN 'lost'
      WHEN 'won' THEN CASE WHEN v_state = 'lost' THEN 'won_after_loss' ELSE 'won' END
      WHEN 'closed' THEN CASE WHEN v_state = 'open' THEN 'called_off' END
    END;
    IF v_kind = 'opened' AND pg_catalog.cardinality(v_kinds) = 0 THEN
      v_first_after_close := v_prevented;
      v_opening.last_event_id := v_event.id;
    END IF;
    v_state := v_next;
    IF v_kind IS NOT NULL THEN
      v_kinds := pg_catalog.array_append(v_kinds, v_kind);
      v_events := pg_catalog.array_append(v_events, v_event.id);
    END IF;
  END LOOP;

  IF v_state IS DISTINCT FROM v_dispute.status
     OR (v_lost <> '{}' AND NOT 'lost' = ANY(v_kinds))
     OR (v_won <> '{}' AND NOT 'won_after_loss' = ANY(v_kinds)) THEN
    RAISE EXCEPTION 'cannot reconstruct dispute history for %', v_dispute.id
      USING ERRCODE = '23514';
  END IF;

  FOR v_step IN 1 .. pg_catalog.cardinality(v_kinds) LOOP
    SELECT e.* INTO STRICT v_source
      FROM public.stripe_connect_events AS e
     WHERE e.tenant_id = v_dispute.tenant_id
       AND e.id = v_events[v_step];

    v_unknown := FALSE;
    IF v_kinds[v_step] IN ('won', 'called_off') THEN
      v_shares := CASE WHEN v_kinds[v_step - 1] = 'opened' THEN v_shares END;
    ELSIF v_gift.id IS NULL OR v_gift.posted_at > v_source.updated_at THEN
      v_shares := NULL;
    ELSIF v_kinds[v_step] = 'opened' THEN
      v_shares := private.gift_dispute_opening_shares(v_dispute, v_gift.id, v_source);
      v_unknown := v_shares IS NULL;
    ELSIF v_kinds[v_step] IN ('lost', 'won_after_loss') THEN
      v_shares := CASE v_kinds[v_step] WHEN 'lost' THEN v_lost ELSE v_won END;
    END IF;

    RETURN NEXT (
      v_dispute.tenant_id, v_dispute.id, v_step, v_kinds[v_step], v_dispute.amount_cents,
      v_dispute.gift_cents, v_shares, v_source.id,
      CASE WHEN v_step = 1 AND v_kinds[v_step] = 'opened' AND NOT v_first_after_close
           THEN private.gift_dispute_first_day(v_opening) ELSE v_source.event_created_at END,
      v_source.updated_at, v_kinds[v_step] = 'opened' AND (v_step > 1 OR v_first_after_close),
      v_unknown
    )::private.gift_dispute_steps;
  END LOOP;
END;
$rebuild$;
REVOKE ALL ON FUNCTION private.rebuild_gift_dispute_steps(public.gift_disputes)
  FROM PUBLIC, anon, authenticated, service_role;

DO $steps$
DECLARE
  v_dispute public.gift_disputes%ROWTYPE;
  v_prior_tenant TEXT := pg_catalog.current_setting('app.current_tenant_id', TRUE);
BEGIN
  FOR v_dispute IN
    SELECT c.* FROM public.gift_disputes AS c
     ORDER BY c.tenant_id, c.donation_id, c.observed_at, c.id
  LOOP
    PERFORM pg_catalog.set_config('app.current_tenant_id', v_dispute.tenant_id::TEXT, TRUE);

    INSERT INTO private.gift_dispute_steps
    SELECT * FROM private.rebuild_gift_dispute_steps(v_dispute);

    -- Include observations that advanced the provider clock without making a
    -- step. In reducer order any earlier report can invalidate the shortcut.
    INSERT INTO private.gift_dispute_date_checks (tenant_id, gift_dispute_id)
    SELECT v_dispute.tenant_id, v_dispute.id
     WHERE EXISTS (
       SELECT 1 FROM (
         SELECT e.event_created_at,
                pg_catalog.max(e.event_created_at) OVER (ORDER BY e.updated_at, e.id) AS observed,
                e.processing_status = 'ignored' OR e.processing_outcome ? 'reconciled_by'
                  OR e.raw_payload #> '{data,object,balance_transactions}' <> '[]'::JSONB AS extra
           FROM private.provider_dispute_reports AS e
          WHERE e.tenant_id = v_dispute.tenant_id AND e.gift_dispute_id = v_dispute.id
            AND e.provider_account_id = v_dispute.provider_account_ref AND e.livemode = v_dispute.livemode
            AND e.raw_payload #>> '{data,object,id}' = v_dispute.dispute_id
       ) AS m WHERE m.extra OR m.event_created_at < m.observed);
  END LOOP;

  PERFORM pg_catalog.set_config('app.current_tenant_id', COALESCE(v_prior_tenant, ''), TRUE);
END;
$steps$;

-- Staff may see how much of a dispute falls on the gift, as they see its amount.
INSERT INTO public.field_policies
  (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'gift_disputes', 'gift_cents', surfaces.surface, surfaces.surface = 'mission_control',
       false, false, 'financial'::public.field_sensitivity_category
  FROM pg_catalog.unnest(
         ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']) AS surfaces (surface)
ON CONFLICT ON CONSTRAINT field_policies_lookup_key DO NOTHING;

NOTIFY pgrst, 'reload schema';

COMMIT;
