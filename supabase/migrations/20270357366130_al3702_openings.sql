-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, or restate the exclusions of functions this file replaces, whose callers are granted again in the same transaction. The two checks on private.accounting_native_decisions are replaced by wider ones in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The unique index and the constraint trigger go on private.accounting_entries while it is empty: the same transaction refuses to go on when it finds an entry, so nothing is scanned. No entity can have books in Asym yet, so nobody waits for the lock.
-- AL-3702 (native fund accounting, task 6.1): Native books open with the balances an
-- organization already has, not only at zero.
--
-- 1. The opening package is a preparation like the present one. Its answers hold one
--    more key, package: the lines, and whether the old books hold anything dated on
--    or after the opening date. prepare_native_books, abandon_native_books and
--    approve_native_books stay the only way. Starting from nothing keeps its words,
--    its text and its refusals.
-- 2. A package can be saved unfinished (attested is FALSE; attested_by is then the
--    person who saved it). Each save is a new preparation, and the one before it gets
--    the decision replaced, in the same transaction. So no version is lost, a stale
--    save is refused, and an approval names exactly one version and its digest.
-- 3. private.native_package_findings(...): the one list of what is still missing or
--    wrong, by line or by Fund. The page shows it, the attestation needs it empty, and
--    the approval asks it again after its last lock. Nothing offers an amount that
--    would make an opening balance.
-- 4. A line names its account by its number in the prepared chart, because an account
--    gets its id at approval. Its balance is in cents, a debit above zero and a credit
--    below. closing_balance is what the old books closed with. A line can have a
--    balance of 0 when the old books had one: it needs a reason like every other
--    difference, and it is not part of the entry.
-- 5. The closing balances must add up to zero, as those of any closed books do. If they
--    don't, a balance of the old books is missing here.
-- 6. private.accounting_opening_files: the evidence, in the private file store of
--    #2437, kind opening_evidence. Which kind a restriction needs is the confirmed
--    policy choice opening_restriction_evidence.
-- 7. The approval posts one entry with origin opening through
--    private.post_native_entry. At commit private.accounting_opening_complete() proves
--    for every role, a replica session included, that approved books have the opening
--    entry their preparation says and no other, from the side of the decision and from
--    the side of the entry. Books that start from nothing have none.
-- 8. An opening takes up to 500 lines. Every other entry keeps its limit of 200. Only an
--    opening may use the accounts of net assets, and it may use no account that starts
--    a year at zero and no control account of a part that isn't built. Nobody can
--    reverse or correct it by hand: a second opening doesn't exist.
-- 9. private.accounting_gifts_held(...) is the question about gifts that
--    private.accounting_earlier_activity(...) asked, now for a range of days. An
--    approval of a package is refused while Core holds a gift dated on or after the
--    opening date (gifts_since_opening), or a refund, a dispute or another change of an
--    earlier gift since then (gift_changes_since_opening): the balances can't hold it
--    and no entry would. Task 6.2 books them with the approval and removes both. It is
--    refused as well while a refund or a dispute isn't finished (gift_changes_unfinished):
--    a message since the opening that Giving hasn't worked off, a refund the provider
--    hasn't finished, and what the comparison with the provider found about either, until
--    staff settle that case. The last two have no day, so they count as new. A line that
--    names the gift of such a change is not complete, whatever its day. A refund of a
--    payment that Core has no gift for stops counting when Giving gives up looking for
--    the gift. That gift can still come after the approval. It isn't in the opening
--    either, so both are late facts, and the current books take them together. Nobody
--    can settle two things by hand yet, and that command belongs to 6.2: a message that
--    Giving can't record, and a refund or a dispute whose last message never came.
--    Staff can dismiss what the comparison found about the second, but Core then still
--    has the refund as waiting or the dispute as open, so the refund stops the opening
--    and the dispute asks for its receivable. What counts is the day something happened
--    (private.gift_change_happened_at), not the day Core wrote it down: a refund of
--    December that Core works off in January belongs to December. A refund counts from
--    the day its money left, a dispute from the day it began to hold money, and its end
--    from the day the provider decided it. The provider's messages say these days
--    (private.gift_refund_made_at, private.gift_refund_failed_at,
--    private.gift_dispute_days), in whatever order Giving worked them off;
--    20270357366120 finds them. Where Core asked the provider for a refund, its answer
--    counts like a message, and it names the day the money left. A refund whose money
--    left and came back is a change also when only the message that it came back names
--    the money.
-- 10. The package has to carry each gift with an open dispute, as the specification asks:
--    a receivable by gift and Fund. private.native_package_disputes(...) answers how much,
--    and both the refusal and the list on the page read it. The disputes of one gift are
--    added up and shared the way Giving shares a loss: over what was left of each line
--    before the opening, by private.split_by_weight, summed by the line's present Fund.
--    Too much is as wrong as too little. What the provider took over what was left belongs to no
--    line: it is shown and stops nothing. A gift that isn't posted is shared by its planned
--    split, in the order in which Giving books when it posts the gift
--    (private.accounting_staged_gifts_left). Only without a complete split its total counts.
--    Two open disputes of one gift can differ by a cent in a Fund from what Giving books:
--    its shares depend on which of them is lost first, and nobody knows that yet.
--    A line that names two such gifts counts for none. A dispute from before the opening
--    that Giving hasn't finished recording stops the opening until it has. One about a
--    payment that Core has no gift for does the same until Giving gives up looking for the
--    gift, and from then on only while the provider held its money at the opening, whenever
--    Core heard of it (private.provider_dispute_days). An inquiry
--    holds no money and stops nothing: it counts from the day it became a dispute. The
--    share of a Fund that serves one worker, or of a line given directly to a missionary, can't be
--    carried yet (fund_of_one_worker).
--    accounting_gift_disputes, accounting_gift_changes_since and
--    accounting_gift_changes_unfinished are STABLE on purpose: all of them read the
--    snapshot of the statement that asks. Otherwise a dispute that Giving finishes between
--    two of the reads could be missing from both.
-- 11. Where an organization wants two persons, everyone who saved a version of a package
--    is the first one, not only the last. The version before it can hold the same lines.
--    Giving a package up doesn't change who wrote its numbers: whoever brought a line
--    into it counts as well while the package being approved holds that line too.
--
-- jit is off where an answer reads the lines: compiling took a second longer than the
-- reading for sixteen lines.
--
-- A Fund that serves one worker is refused (fund_of_one_worker), as in every other
-- entry: Core cannot keep books for such a Fund yet. It comes back without its name.
--
-- Gifts dated before the opening never create it and never fill in a line. The page
-- shows their number and total by Fund beside the lines, without what went back before
-- the opening (private.accounting_gifts_left), and the open disputes whose amount no
-- line carries. No answer, audit row or error
-- holds the name of a donor or a worker. Reasons, references and labels are free text:
-- they are in the package and in no audit row or error.
--
-- private.native_books_can_start still answers no, so no organization reaches this.
--
-- Locks. An approval takes: tenant row FOR SHARE, assignment FOR SHARE,
-- accounting_intent:<tenant> exclusive (new, so that 6.2 can release in the same
-- transaction), accounting_books:<tenant> exclusive, the approval policy (key 2896)
-- shared, accounting_policy:<tenant> shared. The other commands keep their order.
-- Nothing in giving takes these locks. This file takes ACCESS EXCLUSIVE on
-- private.accounting_entries and the two tables of the preparation. lock_timeout =
-- '5s' stops rather than queue behind traffic.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- ADD COLUMN attested with SQLSTATE 42701 (duplicate_column) and changes nothing.
-- Whether the file has committed:
-- SELECT to_regclass('private.accounting_opening_files') IS NOT NULL;
-- Down: rollback_20270357366130_al3702_openings.sql, which refuses while a package,
-- an evidence file or an entry exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold entries; this file expects none'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_native_preparations
  ADD COLUMN attested BOOLEAN NOT NULL DEFAULT TRUE;

COMMENT ON COLUMN private.accounting_native_preparations.attested IS
  'FALSE for an opening package saved before anyone attested it. attested_by, attested_by_assignment_id and attested_at then say who saved it and when (AL-3702).';
COMMENT ON TABLE private.accounting_native_preparations IS
  'What a person prepared to open a Legal Entity''s Native books, from nothing or with an opening package, one appended row per version. It opens nothing (AL-3702).';

ALTER TABLE private.accounting_native_decisions
  ALTER COLUMN reason DROP NOT NULL,
  DROP CONSTRAINT accounting_native_decisions_outcome_check,
  ADD CONSTRAINT accounting_native_decisions_outcome_check
    CHECK (outcome IN ('approved', 'abandoned', 'replaced')),
  DROP CONSTRAINT accounting_native_decisions_reason_check,
  ADD CONSTRAINT accounting_native_decisions_reason_check CHECK (
    CASE WHEN outcome = 'replaced' THEN reason IS NULL
      ELSE (reason ~ '[^[:space:]]' AND pg_catalog.char_length(reason) <= 500) IS TRUE
    END
  );

COMMENT ON TABLE private.accounting_native_decisions IS
  'How each preparation of Native books ended, once: approved, abandoned, or replaced by the next version of the same opening package (AL-3702).';

CREATE UNIQUE INDEX accounting_entries_one_opening_idx
  ON private.accounting_entries (tenant_id, legal_entity_id, native_preparation)
  WHERE origin = 'opening';

INSERT INTO private.file_kinds (
  kind, bucket, add_by, read_by, hold_by, retention_class, max_bytes, content_types
)
VALUES (
  'opening_evidence', 'private-files', ARRAY['accounting.manage_setup'],
  ARRAY['accounting.manage_setup'], ARRAY[]::TEXT[], 'opening_balance_evidence', 15728640,
  ARRAY['application/pdf', 'image/jpeg', 'image/png', 'text/csv']
);

CREATE TABLE private.accounting_opening_files (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  file_id UUID NOT NULL,
  file_kind TEXT NOT NULL DEFAULT 'opening_evidence'
    CONSTRAINT accounting_opening_files_kind_check CHECK (file_kind = 'opening_evidence'),
  shows TEXT NOT NULL
    CONSTRAINT accounting_opening_files_shows_check
      CHECK (shows IN ('donor_terms', 'accountant_schedule', 'unpaid_bills', 'other_record')),
  label TEXT NOT NULL
    CONSTRAINT accounting_opening_files_label_check CHECK (
      label ~ '[^[:space:]]' AND label !~ '[[:cntrl:]]'
      AND pg_catalog.char_length(label) <= 100
    ),
  kept_at TIMESTAMPTZ NOT NULL,
  kept_by UUID NOT NULL,
  kept_by_assignment_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, file_id),
  CONSTRAINT accounting_opening_files_root_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.accounting_roots (tenant_id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_opening_files_file_fk
    FOREIGN KEY (tenant_id, file_kind, file_id)
    REFERENCES private.stored_files (tenant_id, kind, id) ON DELETE RESTRICT
);

CREATE INDEX accounting_opening_files_entity_idx
  ON private.accounting_opening_files (tenant_id, legal_entity_id, kept_at);
CREATE INDEX accounting_opening_files_stored_file_idx
  ON private.accounting_opening_files (tenant_id, file_kind, file_id);

ALTER TABLE private.accounting_opening_files OWNER TO postgres;
ALTER TABLE private.accounting_opening_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_opening_files FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_opening_files
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_opening_files TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_opening_files
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_opening_files_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_opening_files
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_opening_files_no_truncate
  BEFORE TRUNCATE ON private.accounting_opening_files
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_opening_files
  ENABLE ALWAYS TRIGGER accounting_opening_files_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_opening_files_no_truncate;

COMMENT ON TABLE private.accounting_opening_files IS
  'The evidence kept for the opening of a Legal Entity''s Native books: which file, what it shows and what a person called it. Append-only (AL-3702).';

CREATE FUNCTION private.accounting_gifts_held(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_dated_from DATE,
  p_dated_before DATE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_days DATERANGE := pg_catalog.daterange(p_dated_from, p_dated_before);
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gifts_held: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  RETURN EXISTS (
           SELECT 1 FROM public.posted_gifts AS g
            WHERE g.tenant_id = p_tenant_id
              AND g.legal_entity_id = p_legal_entity_id
              AND g.gift_date <@ v_days
         ) OR EXISTS (
           SELECT 1 FROM public.staged_gifts AS s
            WHERE s.tenant_id = p_tenant_id
              AND COALESCE(s.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND s.status <> 'failed'
              AND COALESCE(s.gift_date,
                    (COALESCE(s.paid_at, s.created_at) AT TIME ZONE v_zone)::DATE) <@ v_days
         ) OR EXISTS (
           SELECT 1 FROM public.donations AS d
            WHERE d.tenant_id = p_tenant_id
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND COALESCE(d.status, '') NOT IN ('pending', 'failed', 'abandoned')
              AND d.gift_date <@ v_days
         ) OR EXISTS (
           -- A case found by the comparison with the provider reports money
           -- received, except the one that says the provider has no payment. One
           -- about a refund or a dispute reports the payment of its gift, so it
           -- belongs to the day of that gift.
           SELECT 1
             FROM public.payment_event_cases AS c
             LEFT JOIN public.stripe_connect_events AS e
               ON e.tenant_id = c.tenant_id AND e.id = c.event_id
             LEFT JOIN public.donations AS d
               ON d.tenant_id = c.tenant_id AND d.id = c.donation_id
              AND c.kind IN ('refund_missing_in_core', 'refund_mismatch',
                             'dispute_missing_in_core', 'dispute_mismatch')
            WHERE c.tenant_id = p_tenant_id
              AND COALESCE(c.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND CASE c.provenance
                    WHEN 'event' THEN e.event_type = 'payment_intent.succeeded'
                    ELSE c.kind <> 'effect_missing_at_provider'
                  END
              AND COALESCE(d.gift_date, (COALESCE(
                    e.event_created_at,
                    CASE
                      WHEN pg_catalog.jsonb_typeof(c.provider_object -> 'paid_at') = 'number'
                       AND (c.provider_object ->> 'paid_at') ~ '^[1-9][0-9]{0,10}$'
                      THEN pg_catalog.to_timestamp((c.provider_object ->> 'paid_at')::DOUBLE PRECISION)
                    END,
                    c.created_at) AT TIME ZONE v_zone)::DATE) <@ v_days
         ) OR EXISTS (
           SELECT 1
             FROM public.recurring_invoice_cases AS c
             JOIN public.recurring_invoices AS i
               ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
             JOIN public.recurring_groups AS r
               ON r.tenant_id = i.tenant_id AND r.id = i.group_id
             JOIN public.stripe_connect_events AS e
               ON e.tenant_id = c.tenant_id AND e.id = c.event_id
            WHERE c.tenant_id = p_tenant_id
              AND c.paid_cents > 0
              AND r.legal_entity_id = p_legal_entity_id
              AND (private.staged_gift_paid_at(e.tenant_id, NULL, e.stripe_event_id, NULL)
                    AT TIME ZONE v_zone)::DATE <@ v_days
         ) OR EXISTS (
           SELECT 1
             FROM public.stripe_connect_events AS e
             LEFT JOIN public.donations AS d
               ON d.tenant_id = e.tenant_id
              AND d.id = CASE
                    WHEN pg_catalog.pg_input_is_valid(e.processing_outcome ->> 'donation_id', 'uuid')
                    THEN (e.processing_outcome ->> 'donation_id')::UUID
                  END
            WHERE e.tenant_id = p_tenant_id
              AND e.event_type = 'payment_intent.succeeded'
              AND e.processing_status = 'processed'
              AND e.processing_outcome ->> 'effect' = 'succeeded'
              AND e.processing_outcome ->> 'outcome' IS DISTINCT FROM 'applied'
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND (e.event_created_at AT TIME ZONE v_zone)::DATE <@ v_days
         );
END;
$$;

ALTER FUNCTION private.accounting_gifts_held(UUID, UUID, DATE, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gifts_held(UUID, UUID, DATE, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gifts_held(UUID, UUID, DATE, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gifts_held(UUID, UUID, DATE, DATE) IS
  'Whether Core holds a gift for a Legal Entity, posted or not, dated from the first day and before the second one. NULL leaves that side open (AL-3702).';

CREATE FUNCTION private.provider_time(p_seconds JSONB)
RETURNS TIMESTAMPTZ
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN pg_catalog.jsonb_typeof(p_seconds) = 'number'
     AND p_seconds #>> '{}' ~ '^[1-9][0-9]{0,10}$'
    THEN pg_catalog.to_timestamp((p_seconds #>> '{}')::DOUBLE PRECISION)
  END;
$$;

ALTER FUNCTION private.provider_time(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.provider_time(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.provider_time(JSONB) IS
  'A time as the payment provider writes it, in whole seconds, or NULL when it is none (AL-3702).';

CREATE FUNCTION private.provider_dispute_days(
  p_tenant_id UUID,
  p_account TEXT,
  p_livemode BOOLEAN,
  p_dispute_id TEXT
)
RETURNS TABLE (
  opened_at TIMESTAMPTZ,
  lost_at TIMESTAMPTZ,
  won_at TIMESTAMPTZ,
  called_off_at TIMESTAMPTZ
)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 1
SET search_path = ''
AS $$
  -- A dispute holds money from the day the provider took it out of the balance. Without
  -- that, it began on the day the provider gave it. An inquiry holds no money. When it
  -- becomes a dispute, it keeps its ID and that day, so it counts from the first message
  -- that called it a dispute. The first message that says how it ended gives that day.
  SELECT CASE
           WHEN t.taken_at IS NOT NULL THEN t.taken_at
           WHEN t.disputed_at IS NULL OR t.was_inquiry THEN t.disputed_at
           ELSE LEAST(t.made_at, t.disputed_at)
         END, t.lost_at, t.won_at, t.called_off_at
    FROM (
      SELECT COALESCE(pg_catalog.bool_or(m.status IN (
               'warning_needs_response', 'warning_under_review', 'warning_closed')), FALSE) AS was_inquiry,
             pg_catalog.min(m.told_at) FILTER (
               WHERE m.status IN ('needs_response', 'under_review', 'lost', 'won')) AS disputed_at,
             pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'lost') AS lost_at,
             pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'won') AS won_at,
             pg_catalog.min(m.told_at) FILTER (WHERE m.status = 'prevented') AS called_off_at,
             pg_catalog.min(private.provider_time(m.told -> 'created')) AS made_at,
             pg_catalog.min((
               SELECT pg_catalog.min(private.provider_time(b.change -> 'created'))
                 FROM pg_catalog.jsonb_array_elements(
                   CASE WHEN pg_catalog.jsonb_typeof(m.told -> 'balance_transactions') = 'array'
                     THEN m.told -> 'balance_transactions' ELSE '[]'::JSONB END) AS b(change)
                WHERE pg_catalog.jsonb_typeof(b.change -> 'amount') = 'number'
                  AND b.change ->> 'amount' LIKE '-%')) AS taken_at
        FROM (
          SELECT e.raw_payload #> '{data,object}' AS told,
                 e.raw_payload #>> '{data,object,status}' AS status,
                 e.event_created_at AS told_at
            FROM public.stripe_connect_events AS e
           WHERE e.tenant_id = p_tenant_id
             AND e.provider_account_id = p_account
             AND e.livemode = p_livemode
             AND e.event_type LIKE 'charge.dispute.%'
             AND e.raw_payload #>> '{data,object,id}' = p_dispute_id
        ) AS m
    ) AS t;
$$;

ALTER FUNCTION private.provider_dispute_days(UUID, TEXT, BOOLEAN, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.provider_dispute_days(UUID, TEXT, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.provider_dispute_days(UUID, TEXT, BOOLEAN, TEXT) IS
  'What the messages of the payment provider say about a dispute, whether Giving has recorded it or not: when it began to hold money (NULL when it never did, as an inquiry), and when it was lost, won or called off (AL-3702).';

CREATE FUNCTION private.gift_dispute_days(p_dispute public.gift_disputes)
RETURNS TABLE (opened_at TIMESTAMPTZ, lost_at TIMESTAMPTZ, changed_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 1
SET search_path = ''
AS $$
  -- Where no message says it, the day Giving noted counts.
  SELECT COALESCE(t.opened_at, CASE WHEN p_dispute.status NOT IN ('warning', 'closed')
           THEN p_dispute.observed_at END),
         COALESCE(t.lost_at, CASE WHEN p_dispute.status = 'lost' THEN p_dispute.observed_at END),
         COALESCE(CASE p_dispute.status
                    WHEN 'lost' THEN t.lost_at
                    WHEN 'won' THEN t.won_at
                    WHEN 'closed' THEN t.called_off_at
                  END, p_dispute.observed_at)
    FROM private.provider_dispute_days(p_dispute.tenant_id, p_dispute.provider_account_ref,
      p_dispute.livemode, p_dispute.dispute_id) AS t;
$$;

ALTER FUNCTION private.gift_dispute_days(public.gift_disputes) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_dispute_days(public.gift_disputes)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.gift_dispute_days(public.gift_disputes) IS
  'When a dispute began to hold money (NULL for an inquiry that never did), when it was lost (NULL when it never was), and when it became what it is now, at the payment provider. Not when Core heard of it (AL-3702).';

CREATE FUNCTION private.accounting_gift_disputes(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE
)
RETURNS TABLE (
  posted_gift_id UUID,
  donation_id UUID,
  gift_date DATE,
  status TEXT,
  currency TEXT,
  amount BIGINT,
  opened_on DATE,
  last_change_on DATE
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gift_disputes: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  -- One the provider called off is over, but it held money until then. No day of a
  -- dispute is later than the last message about it that Giving recorded. OFFSET 0 keeps
  -- the planner from asking for the days, which cost much more, before the rest.
  RETURN QUERY
    SELECT k.gift_id, k.given_id, k.given_on, (k.held).status, (k.held).currency,
           (k.held).amount_cents, (t.opened_at AT TIME ZONE k.zone)::DATE,
           (t.changed_at AT TIME ZONE k.zone)::DATE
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
           AND (p_from IS NULL OR c.status = 'open'
                OR (c.observed_at AT TIME ZONE z.zone)::DATE >= p_from)
        OFFSET 0
      ) AS k
     CROSS JOIN LATERAL private.gift_dispute_days(k.held) AS t
     WHERE t.opened_at IS NOT NULL;
END;
$$;

ALTER FUNCTION private.accounting_gift_disputes(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gift_disputes(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_disputes(UUID, UUID, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gift_disputes(UUID, UUID, DATE) IS
  'The disputes Core knows of on the gifts of a Legal Entity that hold or held money: open, lost, won, or closed when the provider called it off, with the days they began to hold it and became what they are in its time zone. From a day on, those that were over before it are left out; NULL leaves out none (AL-3702).';

CREATE FUNCTION private.gift_refund_answers(p_refund private.gift_refunds)
RETURNS TABLE (
  told_at TIMESTAMPTZ,
  made_at TIMESTAMPTZ,
  status TEXT,
  has_left BOOLEAN,
  left_at TIMESTAMPTZ,
  had_waited BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- The money of a refund has left when the provider says it succeeded or names the
  -- change of the balance, also in the message that it failed after that. A refund found
  -- by asking the provider has no message, only the answer kept with the request of staff.
  -- That one names the day the money left, unless it was kept before Core asked for it. A
  -- message names what it changed as it was before: a refund whose money hadn't left yet
  -- had waited.
  SELECT m.told_at, private.provider_time(m.refund -> 'created'), m.refund ->> 'status',
         (m.refund ->> 'status' = 'succeeded'
           OR m.refund ->> 'balance_transaction' IS NOT NULL
           OR m.refund ->> 'failure_balance_transaction' IS NOT NULL) IS TRUE,
         private.provider_time(m.left_on),
         ((m.refund || m.before) ->> 'balance_transaction' IS NULL
           AND (pg_catalog.jsonb_exists(m.before, 'balance_transaction')
             OR m.before ->> 'status' IN ('pending', 'requires_action'))) IS TRUE
    FROM (
      SELECT e.raw_payload #> '{data,object}' AS refund, e.event_created_at AS told_at,
             e.raw_payload #> '{data,previous_attributes}' AS before, NULL::JSONB AS left_on
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = p_refund.tenant_id
         AND e.provider_account_id = p_refund.account
         AND e.livemode = p_refund.livemode
         AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')
         AND e.raw_payload #>> '{data,object,id}' = p_refund.refund_id
      UNION ALL
      SELECT l.refund, e.event_created_at, NULL, NULL
        FROM public.stripe_connect_events AS e
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
         CASE WHEN pg_catalog.jsonb_typeof(e.raw_payload #> '{data,object,refunds,data}') = 'array'
           THEN e.raw_payload #> '{data,object,refunds,data}'
           ELSE '[]'::JSONB END) AS l(refund)
       WHERE e.tenant_id = p_refund.tenant_id
         AND e.id IN (p_refund.first_event_id, p_refund.last_event_id,
                      p_refund.signed_success_event_id)
         AND e.event_type = 'charge.refunded'
         AND l.refund ->> 'id' = p_refund.refund_id
      UNION ALL
      SELECT v.read_answer -> 'refund', (v.read_answer ->> 'observed_at')::TIMESTAMPTZ,
             NULL, v.read_answer #> '{refund,balance_transaction_created}'
        FROM private.posted_refund_reservations AS v
       WHERE v.tenant_id = p_refund.tenant_id
         AND v.donation_id = p_refund.donation_id
         AND v.refund_id = p_refund.refund_id
         AND v.read_answer #>> '{refund,id}' = p_refund.refund_id
    ) AS m;
$$;

ALTER FUNCTION private.gift_refund_answers(private.gift_refunds) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_refund_answers(private.gift_refunds)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.gift_refund_answers(private.gift_refunds) IS
  'What the payment provider said of a refund, one row each time: when it said so, when it made the refund, what became of it, whether the money had left by then, on which day if it says so, and whether it had waited until then (AL-3702).';

CREATE FUNCTION private.gift_refund_made_at(p_refund private.gift_refunds)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- Until its money has left, a refund can wait for weeks, as when the balance is too
  -- low. The day the provider itself names comes first. One that waited counts from the
  -- first message that says the money had left. Any other counts from the day the provider
  -- made it or, without that, from the first message that spoke of it.
  SELECT CASE
           WHEN pg_catalog.count(a.left_at) > 0 THEN pg_catalog.min(a.left_at)
           WHEN pg_catalog.bool_and(a.has_left AND NOT a.had_waited)
             THEN LEAST(pg_catalog.min(a.made_at), pg_catalog.min(a.told_at))
           ELSE pg_catalog.min(a.told_at) FILTER (WHERE a.has_left)
         END
    FROM private.gift_refund_answers(p_refund) AS a
   WHERE a.has_left OR a.status IN ('pending', 'requires_action');
$$;

ALTER FUNCTION private.gift_refund_made_at(private.gift_refunds) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_refund_made_at(private.gift_refunds)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.gift_refund_made_at(private.gift_refunds) IS
  'When the payment provider took the money of a refund, or NULL when it never said that it had. Not when Core heard of it (AL-3702).';

CREATE FUNCTION private.gift_refund_failed_at(p_refund private.gift_refunds)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.min(a.told_at)
    FROM private.gift_refund_answers(p_refund) AS a
   WHERE p_refund.state = 'failed' AND a.status IN ('failed', 'canceled');
$$;

ALTER FUNCTION private.gift_refund_failed_at(private.gift_refunds) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_refund_failed_at(private.gift_refunds)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.gift_refund_failed_at(private.gift_refunds) IS
  'When the payment provider first said that a refund had failed, or NULL while it has not (AL-3702).';

CREATE FUNCTION private.gift_change_happened_at(p_entry public.posted_gift_entries)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- effective_at is when Core wrote the entry down. That is the day of what staff
  -- corrected. A refund or a dispute happened at the provider, on its day.
  SELECT LEAST(p_entry.effective_at, CASE
    WHEN p_entry.entry_kind IN ('refund_reversal', 'refund_reinstatement') THEN (
      SELECT CASE p_entry.entry_kind
               WHEN 'refund_reversal' THEN private.gift_refund_made_at(r)
               ELSE private.gift_refund_failed_at(r)
             END
        FROM public.posted_gifts AS g
        JOIN private.gift_refunds AS r
          ON r.tenant_id = g.tenant_id AND r.donation_id = g.donation_id
       WHERE g.tenant_id = p_entry.tenant_id
         AND g.id = p_entry.posted_gift_id
         AND r.refund_id = pg_catalog.split_part(p_entry.source_key, '/', 1)
    )
    WHEN p_entry.entry_kind IN ('dispute_reversal', 'dispute_reinstatement') THEN (
      SELECT CASE p_entry.entry_kind WHEN 'dispute_reversal' THEN t.lost_at ELSE t.changed_at END
        FROM public.posted_gifts AS g
        JOIN public.gift_disputes AS c
          ON c.tenant_id = g.tenant_id AND c.donation_id = g.donation_id
       CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
       WHERE g.tenant_id = p_entry.tenant_id
         AND g.id = p_entry.posted_gift_id
         AND c.dispute_id = pg_catalog.split_part(p_entry.source_key, '/', 1)
    )
  END);
$$;

ALTER FUNCTION private.gift_change_happened_at(public.posted_gift_entries) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_change_happened_at(public.posted_gift_entries)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.gift_change_happened_at(public.posted_gift_entries) IS
  'When what an entry of a gift records happened: a refund or a dispute at the payment provider, anything else when Core wrote it down. Never later than that (AL-3702).';

CREATE FUNCTION private.accounting_gift_changes_since(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE
)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gift_changes_since: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  -- Finding a day reads the provider's messages, so CASE asks everything else first. The
  -- planner is free to turn conditions joined by AND around.
  RETURN EXISTS (
           SELECT 1 FROM public.posted_gift_entries AS e
            WHERE e.tenant_id = p_tenant_id
              AND e.legal_entity_id = p_legal_entity_id
              AND CASE WHEN (e.effective_at AT TIME ZONE v_zone)::DATE >= p_from
                    THEN (private.gift_change_happened_at(e) AT TIME ZONE v_zone)::DATE >= p_from
                  END
         ) OR EXISTS (
           SELECT 1
             FROM private.accounting_gift_disputes(p_tenant_id, p_legal_entity_id, p_from) AS c
            WHERE c.opened_on >= p_from
               OR (c.status <> 'open' AND c.last_change_on >= p_from)
         ) OR EXISTS (
           -- A refund that has no entry on a gift: the gift isn't posted, or never will be.
           -- One the provider gave no day for counts as new.
           SELECT 1
             FROM private.gift_refunds AS r
             JOIN public.donations AS d
               ON d.tenant_id = r.tenant_id AND d.id = r.donation_id
            WHERE r.tenant_id = p_tenant_id
              AND r.state = 'confirmed'
              AND CASE WHEN COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
                        AND (NOT r.posted OR NOT EXISTS (
                          SELECT 1 FROM public.posted_gifts AS g
                           WHERE g.tenant_id = r.tenant_id AND g.donation_id = r.donation_id))
                    THEN (COALESCE(private.gift_refund_made_at(r), pg_catalog.now())
                           AT TIME ZONE v_zone)::DATE >= p_from
                  END
         ) OR EXISTS (
           -- The money of a refund came back. A gift that is posted after that gets no
           -- entry of it, and Giving writes nothing about a refund it never confirmed.
           SELECT 1
             FROM public.payment_observations AS o
             JOIN public.donations AS d
               ON d.tenant_id = o.tenant_id AND d.id = o.donation_id
            WHERE o.tenant_id = p_tenant_id
              AND o.effect_kind = 'refund_failed'
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND (o.provider_created_at AT TIME ZONE v_zone)::DATE >= p_from
         ) OR EXISTS (
           SELECT 1
             FROM private.gift_refunds AS r
             JOIN public.donations AS d
               ON d.tenant_id = r.tenant_id AND d.id = r.donation_id
            WHERE r.tenant_id = p_tenant_id
              AND r.state = 'failed'
              AND CASE WHEN COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
                    THEN (COALESCE(private.gift_refund_failed_at(r), pg_catalog.now())
                           AT TIME ZONE v_zone)::DATE >= p_from
                         AND private.gift_refund_made_at(r) IS NOT NULL
                  END
         ) OR EXISTS (
           -- Staff refunded a gift that isn't posted, and no message about it came yet.
           SELECT 1
             FROM public.contribution_refund_attempts AS a
             JOIN public.donations AS d
               ON d.tenant_id = a.tenant_id AND d.id = a.donation_id
            WHERE a.tenant_id = p_tenant_id
              AND a.state = 'finalized'
              AND COALESCE(a.provider_outcome ->> 'status', '')
                  NOT IN ('failed', 'canceled', 'pending', 'requires_action')
              AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
              AND (a.finalized_at AT TIME ZONE v_zone)::DATE >= p_from
              AND NOT EXISTS (
                SELECT 1 FROM private.gift_refunds AS r
                 WHERE r.tenant_id = a.tenant_id
                   AND r.donation_id = a.donation_id
                   AND r.refund_id = a.provider_reference_id)
         );
END;
$$;

ALTER FUNCTION private.accounting_gift_changes_since(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gift_changes_since(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_changes_since(UUID, UUID, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gift_changes_since(UUID, UUID, DATE) IS
  'Whether a refund, a dispute or another change of a gift of a Legal Entity that Core holds happened on or after a day in its time zone (AL-3702).';

CREATE FUNCTION private.accounting_gift_changes_unfinished(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE,
  p_donation_ids UUID[]
)
RETURNS TABLE (
  donation_id UUID,
  told_on DATE,
  kind TEXT,
  posted_gift_id UUID,
  gift_date DATE,
  currency TEXT,
  ended_on DATE,
  gave_up BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gift_changes_unfinished: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  -- Without a day it counts as new.
  RETURN QUERY
    SELECT u.id, u.on_day, u.what, g.id, COALESCE(g.gift_date, d.gift_date),
           COALESCE(d.currency, u.told_currency), u.over_on, u.no_gift
      FROM (
      SELECT v.donation_id AS id, NULL::DATE AS on_day, 'refund' AS what,
             NULL::TEXT AS told_currency, NULL::DATE AS over_on, FALSE AS no_gift
        FROM private.posted_refund_reservations AS v
        JOIN public.posted_gifts AS g
          ON g.tenant_id = v.tenant_id AND g.id = v.posted_gift_id
       WHERE v.tenant_id = p_tenant_id
         AND v.state = 'held'
         AND g.legal_entity_id = p_legal_entity_id
      UNION ALL
      -- Giving gives up on an attempt whose end it can't find out and never takes it up
      -- again. If the provider did refund, its message speaks for it.
      SELECT a.donation_id, NULL, 'refund', NULL, NULL, FALSE
        FROM public.contribution_refund_attempts AS a
        JOIN public.donations AS d
          ON d.tenant_id = a.tenant_id AND d.id = a.donation_id
       WHERE a.tenant_id = p_tenant_id
         AND (a.state = 'claimed'
              OR a.provider_outcome ->> 'status' IN ('pending', 'requires_action'))
         AND a.recovery_context ->> 'needsPerson' IS DISTINCT FROM 'true'
         AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
         AND NOT EXISTS (
           SELECT 1 FROM private.gift_refunds AS r
            WHERE r.tenant_id = a.tenant_id
              AND r.donation_id = a.donation_id
              AND r.refund_id = a.provider_reference_id)
      UNION ALL
      -- Nobody knows yet whether a pending refund will succeed, and when.
      SELECT r.donation_id, NULL, 'refund', NULL, NULL, FALSE
        FROM private.gift_refunds AS r
        JOIN public.donations AS d
          ON d.tenant_id = r.tenant_id AND d.id = r.donation_id
       WHERE r.tenant_id = p_tenant_id
         AND r.state = 'pending'
         AND COALESCE(d.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
      UNION ALL
      -- What the comparison with the provider found, until staff settle it. It doesn't say
      -- when the money moved. An inquiry moved none.
      SELECT c.donation_id, NULL, pg_catalog.split_part(c.kind, '_', 1),
             c.provider_object ->> 'currency', NULL, FALSE
        FROM public.payment_event_cases AS c
       WHERE c.tenant_id = p_tenant_id
         AND c.resolved_at IS NULL
         AND c.kind IN ('refund_missing_in_core', 'refund_mismatch',
                        'dispute_missing_in_core', 'dispute_mismatch')
         AND COALESCE(c.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
         AND COALESCE(c.provider_object ->> 'status', '') NOT LIKE 'warning%'
      UNION ALL
      -- A message about a refund or a dispute that Giving hasn't worked off. It belongs to
      -- the entity of its gift, else to that of its payment account, else to every one. It
      -- is finished as well when Giving has recorded the same or something later of that
      -- refund or dispute. A closed review of it proves nothing: Giving closes them itself.
      -- A refund that waits has no day until another message says how it ended.
      -- An inquiry holds no money. While Giving looks for the gift of a payment, a message
      -- about it counts like any other. Once Giving gave up, a refund counts no more: that
      -- gift isn't in the opening either, and if it comes after all, both are late facts
      -- for the current books. Of a dispute, only the money counts that the provider
      -- holds: from the day it took it until the day it said how the dispute ended.
      SELECT d.id,
             CASE
               WHEN w.gave_up THEN (n.opened_at AT TIME ZONE v_zone)::DATE
               WHEN o.told ->> 'status' IN ('pending', 'requires_action') AND NOT EXISTS (
                 SELECT 1 FROM public.stripe_connect_events AS l
                  WHERE l.tenant_id = e.tenant_id
                    AND l.provider_account_id = e.provider_account_id
                    AND l.livemode = e.livemode
                    AND (l.event_type LIKE 'refund.%' OR l.event_type LIKE 'charge.refund%')
                    AND l.raw_payload #>> '{data,object,id}' = o.told ->> 'id'
                    AND l.raw_payload #>> '{data,object,status}'
                        IN ('succeeded', 'failed', 'canceled')) THEN NULL
               ELSE (e.event_created_at AT TIME ZONE v_zone)::DATE
             END,
             CASE WHEN e.event_type LIKE 'charge.dispute.%' THEN 'dispute' ELSE 'refund' END,
             o.told ->> 'currency',
             (n.ended_at AT TIME ZONE v_zone)::DATE,
             w.gave_up
        FROM public.stripe_connect_events AS e
       CROSS JOIN LATERAL (SELECT e.raw_payload #> '{data,object}' AS told) AS o
        LEFT JOIN public.donations AS d
          ON d.tenant_id = e.tenant_id
         AND d.provider_account_ref = e.provider_account_id
         AND d.livemode = e.livemode
         AND d.stripe_payment_intent_id = o.told ->> 'payment_intent'
        LEFT JOIN public.payment_provider_accounts AS a
          ON a.tenant_id = e.tenant_id
         AND a.provider_account_id = e.provider_account_id
         AND a.livemode = e.livemode
       CROSS JOIN LATERAL (
          -- Giving ends its search with this reason. Without a PaymentIntent it has nothing
          -- to search by, and no gift can come: Core makes no payment without one.
          SELECT (d.id IS NULL AND CASE
                   WHEN o.told ->> 'payment_intent' IS NULL
                     THEN e.processing_outcome ->> 'outcome' = 'needs_review'
                   ELSE e.processing_outcome ->> 'reason' = 'unmatched_payment'
                 END) IS TRUE AS gave_up
        ) AS w
        LEFT JOIN LATERAL (
          SELECT t.opened_at, LEAST(t.lost_at, t.won_at, t.called_off_at) AS ended_at
            FROM (SELECT 1 WHERE w.gave_up AND e.event_type LIKE 'charge.dispute.%' OFFSET 0) AS q
           CROSS JOIN LATERAL private.provider_dispute_days(
             e.tenant_id, e.provider_account_id, e.livemode, o.told ->> 'id') AS t
        ) AS n ON TRUE
       WHERE e.tenant_id = p_tenant_id
         AND e.processing_status NOT IN ('processed', 'ignored')
         AND (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%'
              OR e.event_type LIKE 'charge.dispute.%')
         AND COALESCE(o.told ->> 'status', '') NOT IN (
           'warning_needs_response', 'warning_under_review', 'warning_closed')
         AND COALESCE(d.legal_entity_id, a.legal_entity_id, p_legal_entity_id)
             = p_legal_entity_id
         AND (p_donation_ids IS NULL OR d.id = ANY (p_donation_ids))
         AND (p_from IS NULL
              OR e.event_type LIKE 'charge.dispute.%'
              OR o.told ->> 'status' IN ('pending', 'requires_action')
              OR (e.event_created_at AT TIME ZONE v_zone)::DATE >= p_from)
         AND NOT (w.gave_up AND n.opened_at IS NULL)
         AND NOT EXISTS (
           SELECT 1 FROM private.gift_refunds AS r
             LEFT JOIN public.stripe_connect_events AS l
               ON l.tenant_id = r.tenant_id AND l.id = r.last_event_id
            WHERE r.tenant_id = e.tenant_id
              AND r.account = e.provider_account_id
              AND r.livemode = e.livemode
              AND r.refund_id = o.told ->> 'id'
              AND (l.event_created_at >= e.event_created_at
                   OR r.state = CASE o.told ->> 'status'
                        WHEN 'succeeded' THEN 'confirmed'
                        WHEN 'failed' THEN 'failed'
                        WHEN 'canceled' THEN 'failed' END))
         AND NOT EXISTS (
           SELECT 1 FROM public.gift_disputes AS c
            WHERE c.tenant_id = e.tenant_id
              AND c.provider_account_ref = e.provider_account_id
              AND c.livemode = e.livemode
              AND c.dispute_id = o.told ->> 'id'
              AND c.observed_at >= e.event_created_at)
         -- charge.refunded names no refund, only what the payment had refunded by then.
         -- When the refunds Giving knows of that time make up that total, none is missing,
         -- whatever became of them since. A total with those that still waited then counts
         -- as well as one without them.
         AND NOT (e.event_type = 'charge.refunded' AND EXISTS (
           SELECT 1
             FROM (
               SELECT pg_catalog.sum(r.amount) AS known,
                      pg_catalog.sum(r.amount) FILTER (WHERE w.had_left) AS gone
                 FROM private.gift_refunds AS r
                CROSS JOIN LATERAL (
                  SELECT pg_catalog.min(LEAST(q.made_at, q.told_at)) AS made_at,
                         pg_catalog.bool_or(q.has_left AND q.told_at <= e.event_created_at)
                           AS had_left,
                         pg_catalog.bool_or(q.status IN ('failed', 'canceled')
                           AND q.told_at <= e.event_created_at) AS had_failed
                    FROM private.gift_refund_answers(r) AS q
                ) AS w
                WHERE r.tenant_id = e.tenant_id
                  AND r.donation_id = d.id
                  AND r.account = e.provider_account_id
                  AND r.livemode = e.livemode
                  AND r.currency = o.told ->> 'currency'
                  AND w.made_at <= e.event_created_at
                  AND w.had_failed IS NOT TRUE
             ) AS x
            WHERE o.told -> 'amount_refunded'
                  IN (pg_catalog.to_jsonb(x.known), pg_catalog.to_jsonb(x.gone))))
      ) AS u
      LEFT JOIN public.donations AS d
        ON d.tenant_id = p_tenant_id AND d.id = u.id
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id AND g.donation_id = u.id
     WHERE p_donation_ids IS NULL OR u.id = ANY (p_donation_ids);
END;
$$;

ALTER FUNCTION private.accounting_gift_changes_unfinished(UUID, UUID, DATE, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gift_changes_unfinished(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_changes_unfinished(UUID, UUID, DATE, UUID[]) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gift_changes_unfinished(UUID, UUID, DATE, UUID[]) IS
  'The refunds and disputes Core knows of for a Legal Entity and has not finished recording: which of the two, the gift with its date, NULL when Core has none for the payment, the currency of the gift or else of the message, NULL when unknown, and the day in its time zone, NULL when nobody knows it. gave_up: Giving stopped looking for the gift of a dispute; the day is then the one on which the provider took the money, and ended_on the one from which it holds none. From a day on, messages about refunds from before it are left out. NULL for the day or the gifts asks for all (AL-3702).';

CREATE FUNCTION private.accounting_gifts_left(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before DATE,
  p_gift_ids UUID[]
)
RETURNS TABLE (posted_gift_id UUID, line_number INTEGER, fund_id UUID, amount BIGINT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gifts_left: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  RETURN QUERY
    WITH gift AS (
      -- NULL asks for every gift. A separate branch lets a cached plan look
      -- up specific IDs by index even when it cannot see the array yet.
      SELECT g.id
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND g.gift_date < p_before
         AND p_gift_ids IS NULL
      UNION ALL
      SELECT g.id
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND g.gift_date < p_before
         AND g.id = ANY (p_gift_ids)
    ), entry AS (
      SELECT e.id, e.posted_gift_id AS gift_id, e.posted_gift_line_id AS line_id,
             e.amount_delta_cents AS delta,
             CASE WHEN (e.effective_at AT TIME ZONE v_zone)::DATE < p_before THEN TRUE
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
    )
    SELECT t.posted_gift_id, t.line_number, t.fund_id,
           GREATEST(0, COALESCE(h.cents, t.amount + COALESCE(c.delta, 0)))::BIGINT
      FROM gift
     -- Keep the lookup per gift even with a generic plan. OFFSET 0 prevents the
     -- planner from joining the entire line history to a short list of gifts.
     CROSS JOIN LATERAL (
       SELECT l.id, l.posted_gift_id, l.line_number, l.fund_id, l.amount
         FROM private.posted_gift_line_targets AS l
        WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = gift.id
       OFFSET 0
     ) AS t
      LEFT JOIN change AS c ON c.line_id = t.id
      LEFT JOIN replayed AS h ON h.line_id = t.id;
END;
$$;

ALTER FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) IS
  'What each line of a gift of a Legal Entity dated before a day still had when that day began, and its Fund today: its amount minus what went back or was corrected until then. NULL asks for every gift (AL-3702).';

CREATE FUNCTION private.accounting_staged_gifts_left(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before DATE,
  p_donation_ids UUID[]
)
RETURNS TABLE (
  donation_id UUID,
  line_number INTEGER,
  fund_id UUID,
  amount BIGINT,
  gift_left BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone TEXT;
  v_gift RECORD;
  v_lost BIGINT;
  v_cents BIGINT[];
  v_total BIGINT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_staged_gifts_left: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  FOR v_gift IN
    SELECT s.donation_id AS id, a.funds, a.cents, a.total,
           COALESCE((
             SELECT pg_catalog.sum(r.amount) FROM private.gift_refunds AS r
              WHERE r.tenant_id = p_tenant_id
                AND r.donation_id = s.donation_id
                AND CASE WHEN r.state = 'confirmed' AND NOT r.posted
                      THEN (COALESCE(private.gift_refund_made_at(r), pg_catalog.now())
                             AT TIME ZONE v_zone)::DATE < p_before
                    END), 0)::BIGINT AS refunded
      FROM public.staged_gifts AS s
     CROSS JOIN LATERAL (
       SELECT pg_catalog.array_agg(l.fund_id ORDER BY l.line_number, l.id) AS funds,
              pg_catalog.array_agg(l.amount ORDER BY l.line_number, l.id) AS cents,
              pg_catalog.sum(l.amount)::BIGINT AS total,
              pg_catalog.bool_and(
                pg_catalog.num_nonnulls(l.fund_id, l.missionary_id) > 0) AS complete
         FROM public.staged_gift_allocations AS l
        WHERE l.tenant_id = p_tenant_id AND l.staged_gift_id = s.id
     ) AS a
     WHERE s.tenant_id = p_tenant_id
       AND s.donation_id = ANY (p_donation_ids)
       AND COALESCE(s.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
       AND a.complete
       AND a.total = s.amount
  LOOP
    v_cents := v_gift.cents;
    v_total := v_gift.total;

    -- When Giving posts a gift it books the lost disputes first, in this order, and the
    -- refunds after them (private.finalize_preposted_gift_effects).
    FOR v_lost IN
      SELECT c.amount_cents
        FROM public.gift_disputes AS c
       CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
       WHERE c.tenant_id = p_tenant_id
         AND c.donation_id = v_gift.id
         AND c.status = 'lost'
         AND NOT c.loss_posted
         AND (t.lost_at AT TIME ZONE v_zone)::DATE < p_before
       ORDER BY c.id
    LOOP
      EXIT WHEN v_total = 0;
      v_cents := ARRAY(
        SELECT w.cents - w.taken
          FROM ROWS FROM (
            pg_catalog.unnest(v_cents),
            pg_catalog.unnest(private.split_by_weight(LEAST(v_lost, v_total), v_cents))
          ) WITH ORDINALITY AS w(cents, taken, place)
         ORDER BY w.place);
      v_total := v_total - LEAST(v_lost, v_total);
    END LOOP;

    RETURN QUERY
      SELECT v_gift.id, w.place::INTEGER, w.fund, w.cents,
             GREATEST(0, v_total - v_gift.refunded)
        FROM ROWS FROM (
          pg_catalog.unnest(v_gift.funds), pg_catalog.unnest(v_cents)
        ) WITH ORDINALITY AS w(fund, cents, place);
  END LOOP;
END;
$$;

ALTER FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[]) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[]) IS
  'The planned split of gifts that are not posted, by which Giving will share a loss when it posts them: each line with its Fund (NULL when given directly to a missionary) and its amount after the disputes lost before a day, and what the whole gift still had after its refunds until then. No rows for a gift without a complete split (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_earlier_activity(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_dated_before DATE
)
RETURNS TEXT[]
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_earlier_activity: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN ARRAY(
    SELECT k.kind
      FROM (VALUES
        (1, 'gifts', private.accounting_gifts_held(
           p_tenant_id, p_legal_entity_id, NULL, p_dated_before)),
        (2, 'releases', EXISTS (
           SELECT 1 FROM private.accounting_releases AS r
            WHERE r.tenant_id = p_tenant_id AND r.legal_entity_id = p_legal_entity_id
         )),
        (3, 'books', EXISTS (
           SELECT 1 FROM private.accounting_destinations AS b
            WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
         ))
      ) AS k(place, kind, held)
     WHERE k.held
     ORDER BY k.place
  );
END;
$$;

ALTER FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_earlier_activity(UUID, UUID, DATE) TO tenant_guard;

CREATE FUNCTION private.native_books_path_refusal(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_package BOOLEAN
)
RETURNS TEXT
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN r.refusal = 'earlier_activity' AND p_package
             AND NOT EXISTS (
               SELECT 1 FROM private.accounting_destinations AS b
                WHERE b.tenant_id = p_tenant_id AND b.legal_entity_id = p_legal_entity_id
             ) THEN NULL
           ELSE r.refusal
         END
    FROM private.native_books_refusal(p_tenant_id, p_legal_entity_id) AS r(refusal);
$$;

ALTER FUNCTION private.native_books_path_refusal(UUID, UUID, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_path_refusal(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_path_refusal(UUID, UUID, BOOLEAN) TO tenant_guard;

COMMENT ON FUNCTION private.native_books_path_refusal(UUID, UUID, BOOLEAN) IS
  'Why an entity cannot prepare its books on this path. Gifts in Core close the path from nothing and leave the one with an opening package open (AL-3702).';

CREATE FUNCTION private.native_package_attestation(p_outside_books TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE p_outside_books
    WHEN 'exist' THEN 'These are all the balances of this legal entity on its opening date. '
      'Its old books are closed at that date and hold nothing dated on or after it.'
    ELSE 'These are all the balances of this legal entity on its opening date, worked out '
      'from its own records. It never kept books.'
  END;
$$;

ALTER FUNCTION private.native_package_attestation(TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_attestation(TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_attestation(TEXT) TO tenant_guard;

CREATE FUNCTION private.native_package_problem(p_package JSONB)
RETURNS TEXT
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  c_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_cents CONSTANT TEXT := '^(0|-?[1-9][0-9]{0,12})$';
BEGIN
  IF (pg_catalog.jsonb_typeof(p_package) = 'object'
      AND p_package OPERATOR(pg_catalog.-) ARRAY['old_books_after_opening', 'lines'] = '{}'::JSONB
      AND (p_package ->> 'old_books_after_opening' IN ('none', 'exist')) IS NOT FALSE
      AND pg_catalog.jsonb_typeof(p_package -> 'lines') = 'array') IS NOT TRUE THEN
    RETURN 'package_malformed';
  ELSIF pg_catalog.jsonb_array_length(p_package -> 'lines') > 500 THEN
    RETURN 'package_too_long';
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(p_package -> 'lines') AS l(line)
     WHERE (CASE WHEN pg_catalog.jsonb_typeof(l.line) = 'object' THEN
              l.line OPERATOR(pg_catalog.-) ARRAY[
                'account', 'fund_id', 'balance', 'closing_balance', 'source', 'reason',
                'purpose', 'ends_on', 'perpetual', 'gift_id', 'gift_reference', 'file_id'
              ] = '{}'::JSONB
              AND NOT EXISTS (
                SELECT 1 FROM pg_catalog.jsonb_each(l.line) AS f(name, value)
                 WHERE pg_catalog.jsonb_typeof(f.value) <> 'null'
                   AND (CASE
                          WHEN f.name IN ('balance', 'closing_balance') THEN
                            pg_catalog.jsonb_typeof(f.value) = 'number'
                            AND f.value::TEXT ~ c_cents
                          WHEN f.name = 'perpetual' THEN
                            pg_catalog.jsonb_typeof(f.value) = 'boolean'
                          WHEN pg_catalog.jsonb_typeof(f.value) <> 'string' THEN FALSE
                          WHEN f.name IN ('fund_id', 'gift_id', 'file_id') THEN
                            f.value #>> '{}' ~ c_uuid
                          WHEN f.name = 'ends_on' THEN
                            f.value #>> '{}' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
                            AND pg_catalog.pg_input_is_valid(f.value #>> '{}', 'date')
                          ELSE f.value #>> '{}' ~ '[^[:space:]]'
                            AND f.value #>> '{}' !~ '[[:cntrl:]]'
                            AND pg_catalog.char_length(f.value #>> '{}') <= CASE f.name
                              WHEN 'account' THEN 20
                              WHEN 'gift_reference' THEN 100
                              WHEN 'source' THEN 200
                              ELSE 500
                            END
                        END) IS NOT TRUE
              )
            END) IS NOT TRUE
  ) THEN
    RETURN 'package_malformed';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.native_package_problem(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_problem(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_problem(JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_package_problem(JSONB) IS
  'Whether an opening package can be stored at all. Unfinished is allowed: what a line still lacks is for private.native_package_findings (AL-3702).';

CREATE FUNCTION private.native_package_lines(p_answers JSONB)
RETURNS TABLE (
  line INTEGER,
  account TEXT,
  account_role TEXT,
  account_name TEXT,
  fund_id UUID,
  balance BIGINT,
  closing_balance BIGINT,
  source TEXT,
  reason TEXT,
  purpose TEXT,
  ends_on DATE,
  perpetual BOOLEAN,
  gift_id UUID,
  gift_reference TEXT,
  file_id UUID
)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 100
SET search_path = ''
SET jit = off
AS $$
  SELECT l.place::INTEGER, l.line ->> 'account', c.account ->> 'account_role',
         c.account ->> 'name', (l.line ->> 'fund_id')::UUID, (l.line ->> 'balance')::BIGINT,
         (l.line ->> 'closing_balance')::BIGINT, l.line ->> 'source', l.line ->> 'reason',
         l.line ->> 'purpose', (l.line ->> 'ends_on')::DATE, (l.line ->> 'perpetual')::BOOLEAN,
         (l.line ->> 'gift_id')::UUID, l.line ->> 'gift_reference',
         (l.line ->> 'file_id')::UUID
    FROM pg_catalog.jsonb_array_elements(p_answers #> '{package,lines}')
           WITH ORDINALITY AS l(line, place)
    LEFT JOIN pg_catalog.jsonb_array_elements(p_answers -> 'chart') AS c(account)
      ON c.account ->> 'number' = l.line ->> 'account';
$$;

ALTER FUNCTION private.native_package_lines(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_lines(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_lines(JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_package_lines(JSONB) IS
  'The lines of an opening package as rows, each with the role and name of its account in the prepared chart (AL-3702).';

CREATE FUNCTION private.native_opening_lines(p_answers JSONB)
RETURNS TABLE (
  ordinal INTEGER,
  line INTEGER,
  account TEXT,
  account_role TEXT,
  fund_id UUID,
  debit_amount BIGINT,
  credit_amount BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 100
SET search_path = ''
SET jit = off
AS $$
  SELECT (pg_catalog.row_number() OVER (ORDER BY l.line))::INTEGER, l.line, l.account,
         l.account_role, l.fund_id, CASE WHEN l.balance > 0 THEN l.balance END,
         CASE WHEN l.balance < 0 THEN -l.balance END
    FROM private.native_package_lines(p_answers) AS l
   WHERE l.balance <> 0;
$$;

ALTER FUNCTION private.native_opening_lines(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_opening_lines(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_opening_lines(JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_opening_lines(JSONB) IS
  'The lines of the opening entry that a package gives, and the line of the package each one comes from. The approval posts them and the commit check compares them. Task 7.1 finds the restriction behind a line of the opening through line (AL-3702).';

CREATE FUNCTION private.native_package_disputes(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_answers JSONB
)
RETURNS TABLE (
  gift_id UUID,
  reference UUID,
  gift_date DATE,
  disputed BIGINT,
  beyond BIGINT,
  unrecorded BOOLEAN,
  shared_lines INTEGER[],
  fund_id UUID,
  of_one_worker BOOLEAN,
  share BIGINT,
  carried BIGINT,
  missing BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  -- These books are in US dollars and hold no gift in another currency.
  WITH asked AS MATERIALIZED (
    SELECT (p_answers ->> 'opening_date')::DATE AS opening_date
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
  ), dispute AS MATERIALIZED (
    SELECT c.donation_id, c.posted_gift_id, c.gift_date, a.opening_date,
           pg_catalog.sum(c.amount)::BIGINT AS amount
      FROM asked AS a
     CROSS JOIN private.accounting_gift_disputes(
       p_tenant_id, p_legal_entity_id, 'infinity') AS c
     WHERE c.status = 'open'
       AND c.currency = 'usd'
       AND c.gift_date < a.opening_date
       AND c.opened_on < a.opening_date
     GROUP BY c.donation_id, c.posted_gift_id, c.gift_date, a.opening_date
  ), unrecorded AS MATERIALIZED (
    -- A message since the opening stops the approval by itself. Once Giving gave up
    -- looking for the gift of a dispute, it counts here alone, while the provider held its
    -- money at the opening: the gift can only be older than its dispute.
    SELECT DISTINCT u.donation_id, u.posted_gift_id, u.gift_date, TRUE AS waits
      FROM asked AS a
     CROSS JOIN private.accounting_gift_changes_unfinished(
       p_tenant_id, p_legal_entity_id, 'infinity', NULL) AS u
     WHERE u.kind = 'dispute'
       AND COALESCE(u.currency = 'usd', TRUE)
       AND COALESCE(u.gift_date < a.opening_date, TRUE)
       AND u.told_on < a.opening_date
       AND COALESCE(u.ended_on >= a.opening_date, TRUE)
  ), kept AS MATERIALIZED (
    SELECT d.donation_id, pg_catalog.sum(k.amount)::BIGINT AS total,
           pg_catalog.array_agg(k.fund_id ORDER BY k.line_number) AS funds,
           pg_catalog.array_agg(k.amount ORDER BY k.line_number) AS weights
      FROM (
        SELECT pg_catalog.min(d.opening_date) AS opening_date,
               pg_catalog.array_agg(d.posted_gift_id) AS ids
          FROM dispute AS d
         WHERE d.posted_gift_id IS NOT NULL
        HAVING pg_catalog.count(*) > 0
      ) AS n
     CROSS JOIN private.accounting_gifts_left(
       p_tenant_id, p_legal_entity_id, n.opening_date, n.ids) AS k
      JOIN dispute AS d ON d.posted_gift_id = k.posted_gift_id
     WHERE k.amount > 0
     GROUP BY d.donation_id
    UNION ALL
    SELECT k.donation_id, k.gift_left,
           pg_catalog.array_agg(k.fund_id ORDER BY k.line_number),
           pg_catalog.array_agg(k.amount ORDER BY k.line_number)
      FROM (
        SELECT pg_catalog.min(d.opening_date) AS opening_date,
               pg_catalog.array_agg(d.donation_id) AS ids
          FROM dispute AS d
         WHERE d.posted_gift_id IS NULL
        HAVING pg_catalog.count(*) > 0
      ) AS n
     CROSS JOIN private.accounting_staged_gifts_left(
       p_tenant_id, p_legal_entity_id, n.opening_date, n.ids) AS k
     GROUP BY k.donation_id, k.gift_left
  ), owed AS MATERIALIZED (
    SELECT d.*, COALESCE(k.total, 0) AS total, k.funds, k.weights,
           d.posted_gift_id IS NOT NULL OR k.donation_id IS NOT NULL AS by_fund
      FROM dispute AS d
      LEFT JOIN kept AS k ON k.donation_id = d.donation_id
  ), named AS MATERIALIZED (
    -- A person's own words name a gift when they hold a reference to it.
    SELECT d.donation_id, d.by_fund, l.line, l.fund_id, l.balance,
           pg_catalog.count(*) OVER (PARTITION BY l.line) > 1 AS is_shared
      FROM owed AS d
      JOIN private.native_package_lines(p_answers) AS l
        ON l.gift_id IN (d.posted_gift_id, d.donation_id)
        OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), d.donation_id::TEXT) > 0
        OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), d.posted_gift_id::TEXT) > 0
     WHERE l.account_role = 'processor_dispute_receivable' AND l.balance <> 0
  ), part AS (
    -- Giving shares a lost dispute over what is left of each line of the gift.
    -- A line given directly to a missionary has no Fund.
    SELECT d.donation_id, s.fund_id, s.fund_id IS NULL AS no_fund, s.cents AS share,
           0::BIGINT AS carried
      FROM owed AS d
     CROSS JOIN LATERAL ROWS FROM (
       pg_catalog.unnest(d.funds),
       pg_catalog.unnest(private.split_by_weight(LEAST(d.amount, d.total), d.weights))
     ) AS s(fund_id, cents)
     WHERE d.total > 0
    UNION ALL
    -- Nobody knows the Funds of a gift without a complete split, so its total counts.
    SELECT d.donation_id, NULL, FALSE, d.amount, 0
      FROM owed AS d
     WHERE NOT d.by_fund
    UNION ALL
    -- One amount can't say how much of it is for which gift.
    SELECT n.donation_id, CASE WHEN n.by_fund THEN n.fund_id END, FALSE, 0, n.balance
      FROM named AS n
     WHERE NOT n.is_shared
       AND (n.fund_id IS NOT NULL OR NOT n.by_fund)
  ), summed AS (
    SELECT p.donation_id, CASE WHEN f.id IS NULL THEN p.fund_id END AS fund_id,
           p.no_fund OR f.id IS NOT NULL AS of_one_worker,
           pg_catalog.sum(p.share)::BIGINT AS share,
           pg_catalog.sum(p.carried)::BIGINT AS carried
      FROM part AS p
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id AND f.id = p.fund_id AND f.fund_kind = 'missionary'
     GROUP BY 1, 2, 3
  )
  -- No line may name a Fund that serves one worker, so the share of a worker always misses.
  SELECT COALESCE(d.posted_gift_id, u.posted_gift_id), COALESCE(d.donation_id, u.donation_id),
         COALESCE(d.gift_date, u.gift_date), d.amount,
         CASE WHEN d.by_fund THEN GREATEST(0, d.amount - d.total) ELSE 0 END,
         COALESCE(u.waits, FALSE),
         ARRAY(SELECT n.line FROM named AS n
                WHERE n.donation_id = d.donation_id AND n.is_shared
                ORDER BY n.line),
         s.fund_id, COALESCE(s.of_one_worker, FALSE), COALESCE(s.share, 0),
         COALESCE(s.carried, 0),
         CASE WHEN s.of_one_worker THEN s.share ELSE COALESCE(s.share - s.carried, 0) END
    FROM owed AS d
    FULL JOIN unrecorded AS u ON u.donation_id = d.donation_id
    LEFT JOIN summed AS s ON s.donation_id = d.donation_id;
$$;

ALTER FUNCTION private.native_package_disputes(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_disputes(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_disputes(UUID, UUID, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_package_disputes(UUID, UUID, JSONB) IS
  'What an opening package has to carry of each gift with an open dispute, by Fund: the share as Giving would share the loss, what the lines carry, and what misses (below zero when it is too much). beyond is what the provider took over what was left of the gift; it belongs to no line. unrecorded: the provider told of a dispute of this gift that Giving has not finished recording; without a recorded one there is no amount, and for payments Core has no gift for there is one row without a gift. shared_lines name another such gift too and count for none. No Fund: the gift has no complete split yet, or the share is for one worker, by a Fund or given directly (AL-3702).';

CREATE FUNCTION private.native_package_findings(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_answers JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH line AS MATERIALIZED (
    SELECT l.*, p_answers ->> 'outside_books' = 'exist' AS old_books,
           l.account_role IN ('conditional_gift_liability', 'agent_gift_liability',
                              'processor_dispute_receivable') AS of_gift,
           l.account_role = 'net_assets_with_donor_restrictions' AS restricted,
           (p_answers ->> 'opening_date')::DATE AS opening_date
      FROM private.native_package_lines(p_answers) AS l
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
  ), rule AS (
    SELECT COALESCE(v.content::JSONB #>> '{choices,native_books,opening_restriction_evidence}',
                    'not_decided') AS evidence
      FROM (SELECT 1) AS asked
      LEFT JOIN private.accounting_policy_in_force(
        p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE
  ), named_gift AS MATERIALIZED (
    -- The line may name a posted gift or its donation. Look up each distinct name
    -- once by either key. If both keys name the same gift, it still counts once.
    SELECT n.reference, n.opening_date, g.id, g.donation_id, g.gift_date
      FROM (SELECT DISTINCT gift_id AS reference, opening_date FROM line WHERE gift_id IS NOT NULL) AS n
     CROSS JOIN LATERAL (
       SELECT p.id, p.donation_id, p.gift_date FROM public.posted_gifts AS p
        WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
          AND p.id = n.reference
       UNION
       SELECT p.id, p.donation_id, p.gift_date FROM public.posted_gifts AS p
        WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
          AND p.donation_id = n.reference
     ) AS g
  ), gift_part AS MATERIALIZED (
    SELECT k.posted_gift_id, k.fund_id, pg_catalog.sum(k.amount)::BIGINT AS amount
      FROM (
        SELECT pg_catalog.min(g.opening_date) AS opening_date, pg_catalog.array_agg(g.id) AS ids
          FROM named_gift AS g
      ) AS n
     CROSS JOIN private.accounting_gifts_left(
       p_tenant_id, p_legal_entity_id, n.opening_date, n.ids) AS k
     WHERE n.ids IS NOT NULL
     GROUP BY k.posted_gift_id, k.fund_id
  ), mentioned AS MATERIALIZED (
    -- Every ID in a line that is for a gift, also in a person's own words.
    SELECT l.gift_id AS id
      FROM line AS l
     WHERE l.of_gift AND l.balance <> 0 AND l.gift_id IS NOT NULL
    UNION
    SELECT w.word[1]::UUID
      FROM line AS l
     CROSS JOIN LATERAL pg_catalog.regexp_matches(pg_catalog.lower(l.gift_reference),
       '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})', 'g') AS w(word)
     WHERE l.of_gift AND l.balance <> 0
  ), unfinished AS MATERIALIZED (
    SELECT DISTINCT u.donation_id::TEXT AS donation_id, u.posted_gift_id::TEXT AS posted_gift_id
      FROM (
        SELECT pg_catalog.array_agg(d.id) AS ids
          FROM (SELECT pg_catalog.array_agg(m.id) AS ids FROM mentioned AS m) AS w
         CROSS JOIN LATERAL (
           -- An array, so that each gift is found by its index and not among all of them.
           SELECT w.ids || ARRAY(
             SELECT g.donation_id FROM public.posted_gifts AS g
              WHERE g.tenant_id = p_tenant_id AND g.id = ANY (w.ids)) AS ids
         ) AS k
          JOIN public.donations AS d
            ON d.tenant_id = p_tenant_id AND d.id = ANY (k.ids)
        HAVING pg_catalog.count(*) > 0
      ) AS n
     CROSS JOIN private.accounting_gift_changes_unfinished(
       p_tenant_id, p_legal_entity_id, NULL, n.ids) AS u
  ), checked AS (
    SELECT l.*, f.shows, r.evidence, n.fund_kind,
           g.id AS known_gift, g.gift_date,
           k.amount AS gift_left,
           EXISTS (SELECT 1 FROM unfinished AS u
                    WHERE u.donation_id = g.donation_id::TEXT
                       OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), u.donation_id) > 0
                       OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), u.posted_gift_id) > 0
                  ) AS change_unfinished,
           pg_catalog.count(*) FILTER (WHERE l.of_gift AND l.balance <> 0) OVER (
             PARTITION BY l.account_role, l.fund_id,
                          COALESCE(g.id::TEXT, pg_catalog.lower(l.gift_reference))
           ) AS same_gift,
           pg_catalog.sum(-l.balance) FILTER (
             WHERE l.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
           ) OVER (PARTITION BY l.fund_id, g.id) AS owed_on_gift
      FROM line AS l
     CROSS JOIN rule AS r
      LEFT JOIN private.accounting_opening_files AS f
        ON f.tenant_id = p_tenant_id
       AND f.legal_entity_id = p_legal_entity_id
       AND f.file_id = l.file_id
      LEFT JOIN public.funds AS n
        ON n.tenant_id = p_tenant_id
       AND n.legal_entity_id = p_legal_entity_id
       AND n.id = l.fund_id
      LEFT JOIN named_gift AS g ON g.reference = l.gift_id
      LEFT JOIN gift_part AS k
        ON k.posted_gift_id = g.id AND k.fund_id = l.fund_id
  ), dispute AS MATERIALIZED (
    SELECT d.* FROM private.native_package_disputes(
      p_tenant_id, p_legal_entity_id, p_answers) AS d
  ), found AS (
    SELECT 1 AS part, c.line, x.place, x.reason, NULL::UUID AS fund_id, x.amount,
           NULL::UUID AS reference
      FROM checked AS c
     CROSS JOIN LATERAL (VALUES
       (1, CASE
             WHEN c.account IS NULL THEN 'account_missing'
             WHEN c.account_role IS NULL THEN 'account_unknown'
             ELSE private.native_entry_role_problem(c.account_role, 'opening')
           END, NULL::BIGINT),
       (2, CASE
             WHEN c.fund_id IS NULL THEN 'fund_missing'
             WHEN c.fund_kind IS NULL THEN 'fund_unknown'
             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
           END, NULL),
       (3, CASE
             WHEN c.balance IS NULL
               OR (c.balance = 0 AND COALESCE(c.closing_balance, 0) = 0) THEN 'balance_missing'
             WHEN (c.account_role = 'processor_dispute_receivable' AND c.balance < 0)
               OR (c.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
                   AND c.balance > 0)
               OR (c.restricted AND c.balance > 0 AND c.perpetual IS NOT TRUE)
               THEN 'balance_on_wrong_side'
           END, NULL),
       (4, CASE
             WHEN NOT c.old_books THEN CASE
               WHEN c.closing_balance IS NOT NULL THEN 'closing_not_expected'
               WHEN c.source IS NULL THEN 'source_missing'
             END
             WHEN c.closing_balance IS NULL THEN 'closing_missing'
             WHEN c.balance <> c.closing_balance AND c.reason IS NULL
               THEN 'difference_without_reason'
           END, CASE WHEN c.old_books THEN c.balance - c.closing_balance END),
       (5, CASE WHEN c.restricted AND c.balance <> 0 AND c.purpose IS NULL
             THEN 'purpose_missing' END, NULL),
       (6, CASE WHEN c.restricted AND c.balance <> 0 THEN CASE
             WHEN c.perpetual IS NULL THEN 'duration_missing'
             WHEN c.perpetual AND c.ends_on IS NOT NULL THEN 'perpetual_with_end'
             WHEN c.ends_on < c.opening_date THEN 'restriction_ended'
           END END, NULL),
       (7, CASE
             WHEN c.file_id IS NOT NULL AND c.shows IS NULL THEN 'evidence_unknown'
             WHEN c.balance = 0 THEN NULL
             WHEN c.restricted AND c.evidence = 'not_decided' THEN 'evidence_rule_not_decided'
             WHEN c.restricted AND c.shows IS NULL THEN 'evidence_missing'
             WHEN c.restricted AND c.shows <> c.evidence THEN 'evidence_of_other_kind'
             WHEN c.account_role = 'accrued_expense' AND c.shows IS NULL THEN 'bills_missing'
             WHEN c.account_role = 'accrued_expense'
               AND c.shows NOT IN ('unpaid_bills', 'other_record') THEN 'evidence_of_other_kind'
           END, NULL),
       (8, CASE WHEN c.of_gift AND c.balance <> 0 THEN CASE
             WHEN pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 0 THEN 'gift_missing'
             WHEN pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 2 THEN 'gift_named_twice'
             WHEN c.gift_id IS NOT NULL AND c.known_gift IS NULL THEN 'gift_unknown'
             WHEN c.gift_date >= c.opening_date THEN 'gift_after_opening'
             WHEN c.gift_id IS NOT NULL AND c.gift_left IS NULL THEN 'gift_of_other_fund'
             WHEN c.same_gift > 1 THEN 'gift_repeated'
             WHEN pg_catalog.abs(c.balance) > c.gift_left THEN 'gift_amount_too_large'
             -- What is held under a condition and what is held for someone else are parts
             -- of one gift. What the provider keeps back in a dispute is not.
             WHEN c.account_role <> 'processor_dispute_receivable'
               AND c.owed_on_gift > c.gift_left THEN 'gift_owed_too_much'
           END END, CASE WHEN c.same_gift = 1 AND c.gift_date < c.opening_date
             AND pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 1
             THEN NULLIF(GREATEST(0, CASE
               WHEN pg_catalog.abs(c.balance) > c.gift_left
                 OR c.account_role = 'processor_dispute_receivable'
               THEN pg_catalog.abs(c.balance) ELSE c.owed_on_gift END - c.gift_left), 0)::BIGINT
           END),
       -- What is left of this gift isn't known for sure, whatever the day of the change.
       (9, CASE WHEN c.of_gift AND c.balance <> 0 AND c.change_unfinished
             THEN 'gift_change_unfinished' END, NULL)
     ) AS x(place, reason, amount)
    UNION ALL
    SELECT 2, NULL, 1, 'lines_missing', NULL, NULL, NULL
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
       AND NOT EXISTS (SELECT 1 FROM line AS l WHERE l.balance <> 0)
    UNION ALL
    SELECT 2, NULL, 2, 'fund_unbalanced', l.fund_id, pg_catalog.sum(l.balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.fund_id IS NOT NULL
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(l.balance) <> 0
    UNION ALL
    SELECT 2, NULL, 3, 'closing_unbalanced', NULL, pg_catalog.sum(l.closing_balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.old_books
    HAVING pg_catalog.sum(l.closing_balance) <> 0
    UNION ALL
    SELECT 2, NULL, 4, 'fund_loans_unequal', NULL, pg_catalog.sum(l.balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.account_role IN ('due_from_other_funds', 'due_to_other_funds')
    HAVING pg_catalog.sum(l.balance) <> 0
    UNION ALL
    SELECT 2, NULL, 5, CASE p_answers #>> '{package,old_books_after_opening}'
             WHEN 'none' THEN NULL
             WHEN 'exist' THEN 'old_books_not_closed'
             ELSE 'old_books_not_answered'
           END, NULL, NULL, NULL
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
       AND p_answers ->> 'outside_books' = 'exist'
    UNION ALL
    SELECT 2, NULL, 6,
           CASE WHEN d.of_one_worker THEN 'fund_of_one_worker' ELSE 'dispute_not_carried' END,
           d.fund_id, d.missing, d.reference
      FROM dispute AS d
     WHERE d.missing <> 0
    UNION ALL
    SELECT DISTINCT 2, NULL::INTEGER, 6, 'dispute_not_recorded', NULL::UUID, NULL::BIGINT,
           d.reference
      FROM dispute AS d
     WHERE d.unrecorded
    UNION ALL
    SELECT DISTINCT 1, s.line, 10, 'gifts_on_one_line', NULL::UUID, NULL::BIGINT, NULL::UUID
      FROM dispute AS d
     CROSS JOIN LATERAL pg_catalog.unnest(d.shared_lines) AS s(line)
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
             'reason', f.reason, 'line', f.line, 'fund_id', f.fund_id, 'amount', f.amount,
             'reference', f.reference))
           ORDER BY f.part, f.line, f.place, f.reference, f.fund_id), '[]'::JSONB)
    FROM found AS f
   WHERE f.reason IS NOT NULL;
$$;

ALTER FUNCTION private.native_package_findings(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_findings(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_findings(UUID, UUID, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_package_findings(UUID, UUID, JSONB) IS
  'What an opening package still lacks, by line, by Fund or by gift with an open dispute, or an empty list. Always empty for books that start from nothing. Codes, places, Funds, amounts and IDs only (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_books_opening(
  p_legal_entity_id UUID,
  p_answers JSONB,
  OUT content TEXT,
  OUT opening_date DATE,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_month INTEGER;
  v_package BOOLEAN;
BEGIN
  IF (pg_catalog.jsonb_typeof(p_answers) = 'object') IS NOT TRUE
     OR (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
           FROM pg_catalog.jsonb_object_keys(p_answers) AS k(name)
          WHERE k.name <> 'package'
        ) IS DISTINCT FROM ARRAY[
          'basis', 'chart', 'currency', 'field_offices', 'fiscal_year_first_month',
          'foreign_items', 'opening_date', 'outside_books'
        ]
     OR (p_answers -> 'outside_books' IN ('"none"', '"exist"')
         AND p_answers -> 'basis' IN ('"accrual"', '"other"')
         AND p_answers -> 'currency' IN ('"usd"', '"other"')
         AND p_answers -> 'foreign_items' IN ('"none"', '"exist"')
         AND p_answers -> 'field_offices' IN ('"none"', '"all_usd"', '"not_confirmed"')
         AND p_answers ->> 'fiscal_year_first_month' ~ '^([1-9]|1[0-2])$'
         AND pg_catalog.jsonb_typeof(p_answers -> 'fiscal_year_first_month') = 'number'
         AND pg_catalog.jsonb_typeof(p_answers -> 'opening_date') = 'string'
         AND p_answers ->> 'opening_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
         AND pg_catalog.pg_input_is_valid(p_answers ->> 'opening_date', 'date')) IS NOT TRUE
  THEN
    problem := 'answers_malformed';
    RETURN;
  END IF;

  v_package := pg_catalog.jsonb_exists(p_answers, 'package');

  problem := CASE
    WHEN p_answers ->> 'outside_books' = 'exist' AND NOT v_package THEN 'existing_books'
    WHEN p_answers ->> 'basis' = 'other' THEN 'basis_not_accrual'
    WHEN p_answers ->> 'currency' = 'other' THEN 'currency_not_usd'
    WHEN p_answers ->> 'foreign_items' = 'exist' THEN 'foreign_items'
    WHEN p_answers ->> 'field_offices' = 'not_confirmed' THEN 'field_office_not_confirmed'
  END;

  IF problem IS NOT NULL THEN
    RETURN;
  END IF;

  problem := private.accounting_chart_problem(p_answers -> 'chart');

  IF problem IS NOT NULL THEN
    RETURN;
  END IF;

  IF v_package THEN
    problem := private.native_package_problem(p_answers -> 'package');

    IF problem IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;

  v_month := (p_answers ->> 'fiscal_year_first_month')::INTEGER;
  opening_date := (p_answers ->> 'opening_date')::DATE;

  IF EXTRACT(DAY FROM opening_date) <> 1 OR EXTRACT(MONTH FROM opening_date) <> v_month THEN
    problem := 'opening_date_not_fiscal_year_start';
    RETURN;
  END IF;

  IF v_package THEN
    content := pg_catalog.jsonb_build_object(
      'rules_version', 1,
      'legal_entity_id', p_legal_entity_id,
      'path', 'opening_package',
      'opening', 'balances',
      'answers', p_answers,
      'limits', pg_catalog.jsonb_build_array(
        'no_move_from_native_books_yet', 'no_year_close_with_offline_gifts_yet'
      ),
      'attestation', private.native_package_attestation(p_answers ->> 'outside_books'),
      'acceptance', 'I have the authority to approve this for our organization. I have checked '
        'these balances against the records they come from, and I approve that these books open '
        'with them on that date.'
    )::TEXT;
    RETURN;
  END IF;

  content := pg_catalog.jsonb_build_object(
    'rules_version', 1,
    'legal_entity_id', p_legal_entity_id,
    'path', 'from_nothing',
    'opening', 'zero',
    'answers', p_answers,
    'earlier_activity', pg_catalog.jsonb_build_object(
      'gifts', 'none', 'deposits', 'none', 'field_accounts', 'none',
      'releases', 'none', 'books', 'none'
    ),
    'limits', pg_catalog.jsonb_build_array(
      'no_move_from_native_books_yet', 'no_year_close_with_offline_gifts_yet'
    ),
    'attestation', private.native_books_attestation(),
    'acceptance', 'I have the authority to approve this for our organization. I confirm that '
      'the statement above is true, and I approve that these books open at zero on that date.'
  )::TEXT;
END;
$$;

ALTER FUNCTION private.native_books_opening(UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_opening(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_opening(UUID, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_books_waiting_for(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_approver UUID
)
RETURNS TEXT[]
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.array_remove(ARRAY[
           private.native_books_path_refusal(
             p_tenant_id, p_legal_entity_id,
             pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')),
           CASE WHEN p.content IS DISTINCT FROM (
             SELECT o.content
               FROM private.native_books_opening(
                 p_legal_entity_id, p.content::JSONB -> 'answers') AS o
           ) THEN 'preparation_out_of_date' END,
           CASE WHEN private.native_package_findings(
             p_tenant_id, p_legal_entity_id, p.content::JSONB -> 'answers') <> '[]'::JSONB
             THEN 'package_unfinished' END,
           CASE WHEN NOT p.attested THEN 'attestation_missing' END,
           CASE WHEN p.opening_date > (
             SELECT (pg_catalog.clock_timestamp()
                     AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
               FROM public.legal_entities AS le
              WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
           ) THEN 'opening_date_not_reached' END,
           CASE WHEN pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')
                 AND private.accounting_gifts_held(
                   p_tenant_id, p_legal_entity_id, p.opening_date, NULL)
             THEN 'gifts_since_opening' END,
           CASE WHEN pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')
                 AND EXISTS (
                   SELECT 1 FROM private.accounting_gift_changes_unfinished(
                     p_tenant_id, p_legal_entity_id, p.opening_date, NULL) AS u
                    WHERE COALESCE(u.told_on >= p.opening_date, TRUE)
                      -- That one counts only in the package, by who holds the money.
                      AND NOT u.gave_up)
             THEN 'gift_changes_unfinished' END,
           CASE WHEN pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')
                 AND private.accounting_gift_changes_since(
                   p_tenant_id, p_legal_entity_id, p.opening_date)
             THEN 'gift_changes_since_opening' END,
           CASE WHEN (EXISTS (
             -- Whoever saved a version of a package worked on it, the last one or not.
             SELECT 1 FROM private.accounting_native_preparations AS q
              WHERE q.tenant_id = p.tenant_id
                AND q.legal_entity_id = p.legal_entity_id
                AND q.attested_by = p_approver
                AND q.preparation <= p.preparation
                AND (q.preparation = p.preparation OR (
                  pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')
                  AND q.preparation > COALESCE((
                    SELECT pg_catalog.max(d.preparation)
                      FROM private.accounting_native_decisions AS d
                     WHERE d.tenant_id = p.tenant_id
                       AND d.legal_entity_id = p.legal_entity_id
                       AND d.preparation < p.preparation
                       AND d.outcome <> 'replaced'
                  ), 0)))
           ) OR EXISTS (
             -- Giving a package up doesn't change who wrote its numbers. A line that this
             -- package holds too counts for the person who brought it in: it is in a
             -- version they saved and not in the version before that one.
             SELECT 1 FROM private.accounting_native_preparations AS q
              WHERE pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')
                AND q.tenant_id = p.tenant_id
                AND q.legal_entity_id = p.legal_entity_id
                AND q.attested_by = p_approver
                AND q.preparation < p.preparation
                AND q.preparation > COALESCE((
                  SELECT pg_catalog.max(d.preparation)
                    FROM private.accounting_native_decisions AS d
                   WHERE d.tenant_id = p.tenant_id
                     AND d.legal_entity_id = p.legal_entity_id
                     AND d.outcome = 'approved'
                ), 0)
                AND EXISTS (
                  (SELECT l.account, l.fund_id, l.balance
                     FROM private.native_package_lines(q.content::JSONB -> 'answers') AS l
                    WHERE l.balance <> 0
                   EXCEPT
                   SELECT l.account, l.fund_id, l.balance
                     FROM private.accounting_native_preparations AS b
                    CROSS JOIN LATERAL private.native_package_lines(
                      b.content::JSONB -> 'answers') AS l
                    WHERE b.tenant_id = q.tenant_id
                      AND b.legal_entity_id = q.legal_entity_id
                      AND b.preparation = (
                        SELECT pg_catalog.max(e.preparation)
                          FROM private.accounting_native_preparations AS e
                         WHERE e.tenant_id = q.tenant_id
                           AND e.legal_entity_id = q.legal_entity_id
                           AND e.preparation < q.preparation))
                  INTERSECT
                  SELECT l.account, l.fund_id, l.balance
                    FROM private.native_package_lines(p.content::JSONB -> 'answers') AS l
                )
           )) AND EXISTS (
             SELECT 1 FROM public.contribution_approval_policies AS c
              WHERE c.tenant_id = p_tenant_id
                AND c.ownership_mode = 'separation_of_duties'
           ) THEN CASE WHEN pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')
             THEN 'opening_second_person_needed' ELSE 'second_person_needed' END END,
           (SELECT CASE
                     WHEN pg_catalog.jsonb_exists(
                       v.content::JSONB -> 'choices', 'native_books') IS NOT TRUE
                       THEN 'policy_not_confirmed'
                     WHEN (v.content::JSONB #>> '{choices,native_books,operations_in_usd}'
                           = 'confirmed') IS NOT TRUE
                       THEN 'policy_usd_not_confirmed'
                   END
              FROM (SELECT 1) AS asked
              LEFT JOIN private.accounting_policy_in_force(
                p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE),
           CASE WHEN private.native_books_can_start(p_tenant_id, p_legal_entity_id) IS NOT TRUE
             THEN 'books_not_usable_yet' END
         ], NULL)
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_preparation;
$$;

ALTER FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_waiting_for(UUID, UUID, BIGINT, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_role_problem(p_account_role TEXT, p_origin TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_account_role IN ('net_assets_without_donor_restrictions',
                                   'net_assets_with_donor_restrictions') THEN
             CASE WHEN p_origin <> 'opening' THEN 'net_assets_account' END
           WHEN p_origin = 'opening' THEN
             CASE WHEN p_account_role IN ('payable', 'organization_card') THEN 'control_account'
                  WHEN p_account_role NOT IN (
                    'bank', 'undeposited_funds', 'processor_clearing', 'payout_in_transit',
                    'processor_dispute_receivable', 'promise_receivable', 'due_from_other_funds',
                    'other_asset', 'property_and_equipment', 'accumulated_depreciation',
                    'accrued_expense', 'conditional_gift_liability', 'agent_gift_liability',
                    'due_to_other_funds', 'other_liability') THEN 'account_starts_at_zero' END
           WHEN p_origin <> 'by_hand' THEN NULL
           WHEN p_account_role IN ('bank', 'other_asset', 'property_and_equipment',
                                   'accumulated_depreciation', 'accrued_expense',
                                   'other_liability', 'other_income', 'expense') THEN NULL
           WHEN p_account_role IN ('payable', 'organization_card') THEN 'control_account'
           WHEN p_account_role IN ('contribution_income', 'refund', 'dispute',
                                   'gift_in_kind_income', 'promise_receivable',
                                   'conditional_gift_liability', 'agent_gift_liability')
             THEN 'gift_account'
           WHEN p_account_role IN ('due_from_other_funds', 'due_to_other_funds')
             THEN 'fund_loan_account'
           WHEN p_account_role = 'release_from_restriction' THEN 'restriction_release_account'
           ELSE 'processor_account'
         END;
$$;

ALTER FUNCTION private.native_entry_role_problem(TEXT, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_role_problem(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_role_problem(TEXT, TEXT) TO tenant_guard;

CREATE FUNCTION private.native_entry_request_within(
  p_entry JSONB,
  p_line_limit INTEGER
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  c_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_cents CONSTANT TEXT := '^[1-9][0-9]{0,12}$';
  v_valid BOOLEAN;
BEGIN
  v_valid := pg_catalog.jsonb_typeof(p_entry) = 'object';

  IF v_valid THEN
    v_valid := p_entry - ARRAY['entry_date', 'entry_kind', 'reason', 'reference',
                               'correction', 'corrects_entry_id', 'posting_intent_id',
                               'lines'] = '{}'::JSONB
      AND p_entry ->> 'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND p_entry ->> 'entry_kind' IN ('ordinary', 'adjusting', 'reconciling', 'release')
      AND (p_entry ->> 'posting_intent_id' ~ c_uuid) IS NOT FALSE
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'reason'), 'null') IN ('string', 'null')
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'reference'), 'null') IN ('string', 'null')
      AND CASE p_entry ->> 'correction'
            WHEN 'reversal' THEN p_entry ->> 'corrects_entry_id' ~ c_uuid
              AND p_entry ->> 'lines' IS NULL
            WHEN 'adjustment' THEN p_entry ->> 'corrects_entry_id' ~ c_uuid
              AND pg_catalog.jsonb_typeof(p_entry -> 'lines') = 'array'
            ELSE p_entry ->> 'correction' IS NULL
              AND p_entry ->> 'corrects_entry_id' IS NULL
              AND pg_catalog.jsonb_typeof(p_entry -> 'lines') = 'array'
          END;
  END IF;

  IF v_valid AND p_entry ->> 'correction' IS DISTINCT FROM 'reversal' THEN
    v_valid := pg_catalog.jsonb_array_length(p_entry -> 'lines') <= p_line_limit
      AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines') AS l(line)
         WHERE (CASE WHEN pg_catalog.jsonb_typeof(l.line) = 'object' THEN
                  l.line - ARRAY['account_id', 'account_role', 'debit_amount', 'credit_amount',
                                 'fund_id', 'donor_restriction', 'expense_function',
                                 'activity_region'] = '{}'::JSONB
                  AND (l.line ->> 'account_id' ~ c_uuid) IS NOT FALSE
                  AND COALESCE(l.line ->> 'account_id', l.line ->> 'account_role') IS NOT NULL
                  AND l.line ->> 'fund_id' ~ c_uuid
                  AND (l.line ->> 'debit_amount' ~ c_cents) IS NOT FALSE
                  AND (l.line ->> 'credit_amount' ~ c_cents) IS NOT FALSE
                  AND pg_catalog.num_nonnulls(
                        l.line ->> 'debit_amount', l.line ->> 'credit_amount') = 1
                  AND (l.line ->> 'donor_restriction' IN (
                        'with_donor_restrictions', 'without_donor_restrictions',
                        'not_applicable')) IS NOT FALSE
                  AND (pg_catalog.num_nonnulls(
                         l.line ->> 'expense_function', l.line ->> 'activity_region') = 0
                       OR private.native_expense_problems(
                         'expense',
                         COALESCE(l.line ->> 'expense_function', 'program'),
                         COALESCE(l.line ->> 'activity_region', 'united_states')) = '{}')
                END) IS NOT TRUE
      );
  END IF;

  IF v_valid IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'entry_date', (p_entry ->> 'entry_date')::DATE,
    'entry_kind', p_entry ->> 'entry_kind',
    'reason', CASE WHEN p_entry ->> 'reason' ~ '[^[:space:]]'
      THEN pg_catalog.btrim(p_entry ->> 'reason', E' \t\r\n') END,
    'reference', CASE WHEN p_entry ->> 'reference' ~ '[^[:space:]]'
      THEN pg_catalog.btrim(p_entry ->> 'reference', E' \t\r\n') END,
    'correction', p_entry ->> 'correction',
    'corrects_entry_id', p_entry ->> 'corrects_entry_id',
    'posting_intent_id', p_entry ->> 'posting_intent_id',
    'lines', CASE WHEN p_entry ->> 'correction' IS DISTINCT FROM 'reversal' THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', l.ordinal,
                 'account_id', l.line ->> 'account_id',
                 'account_role', l.line ->> 'account_role',
                 'debit_amount', (l.line ->> 'debit_amount')::BIGINT,
                 'credit_amount', (l.line ->> 'credit_amount')::BIGINT,
                 'fund_id', l.line ->> 'fund_id',
                 'donor_restriction', l.line ->> 'donor_restriction',
                 'expense_function', l.line ->> 'expense_function',
                 'activity_region', l.line ->> 'activity_region')
               ORDER BY l.ordinal), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines')
          WITH ORDINALITY AS l(line, ordinal)
    ) END
  );
END;
$$;

ALTER FUNCTION private.native_entry_request_within(JSONB, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_request_within(JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_request_within(JSONB, INTEGER) TO tenant_guard;

COMMENT ON FUNCTION private.native_entry_request_within(JSONB, INTEGER) IS
  'Reads and checks the shape of an entry with at most this many lines (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_entry_request(p_entry JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT private.native_entry_request_within(p_entry, 200);
$$;

ALTER FUNCTION private.native_entry_request(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_request(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_request(JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_check(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_origin TEXT,
  p_person tenant_guard.command_context,
  p_request JSONB,
  OUT refusals JSONB,
  OUT entry private.accounting_entries,
  OUT lines JSONB,
  OUT basis_sha256 TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_gate RECORD;
  v_taken RECORD;
  v_line RECORD;
  v_original private.accounting_entries;
  v_next UUID;
  v_found JSONB[] := ARRAY[]::JSONB[];
  v_problem TEXT;
  v_role TEXT;
  v_account UUID;
  v_asked JSONB;
  v_retired BOOLEAN;
  v_settles BOOLEAN;
  v_restrictions TEXT[];
  v_restriction TEXT;
  v_key TEXT;
  v_rule JSONB;
  v_rules JSONB := '{}'::JSONB;
BEGIN
  refusals := '[]'::JSONB;
  lines := '[]'::JSONB;

  IF (p_origin = 'by_hand' AND p_request ->> 'entry_kind' = 'release')
     OR (p_origin <> 'source_fact' AND p_request ->> 'posting_intent_id' IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  IF p_origin = 'by_hand' THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended(p_tenant_id::TEXT, 2896)
    );
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_gate
    FROM private.native_period_admission(
      p_tenant_id, p_legal_entity_id, (p_request ->> 'entry_date')::DATE,
      p_request ->> 'entry_kind', p_person, p_request ->> 'reason');

  IF v_gate.status = 'books_not_native' THEN
    refusals := '[{"reason": "books_not_started"}]'::JSONB;
    RETURN;
  END IF;

  entry.tenant_id := p_tenant_id;
  entry.legal_entity_id := p_legal_entity_id;
  entry.native_preparation := v_gate.native_preparation;
  entry.origin := p_origin;
  entry.entry_kind := p_request ->> 'entry_kind';
  entry.entry_date := (p_request ->> 'entry_date')::DATE;
  entry.currency := 'usd';
  entry.reason := p_request ->> 'reason';
  entry.reference := p_request ->> 'reference';
  entry.correction := p_request ->> 'correction';
  entry.corrects_entry_id := (p_request ->> 'corrects_entry_id')::UUID;
  entry.posting_intent_id := (p_request ->> 'posting_intent_id')::UUID;
  entry.request_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(p_request::TEXT, 'UTF8')), 'hex');

  v_problem := CASE
    WHEN entry.reason IS NULL
      AND (p_origin <> 'source_fact' OR (p_person).actor_id IS NOT NULL) THEN 'reason_missing'
    WHEN pg_catalog.char_length(entry.reason) > 500 THEN 'reason_too_long'
    WHEN entry.reason ~ '[[:cntrl:]]' THEN 'reason_malformed'
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  v_problem := CASE
    WHEN pg_catalog.char_length(entry.reference) > 100 THEN 'reference_too_long'
    WHEN entry.reference ~ '[[:cntrl:]]' THEN 'reference_malformed'
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  v_problem := CASE
    WHEN p_origin = 'by_hand' AND entry.entry_date > (
      SELECT (pg_catalog.clock_timestamp()
              AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
    ) THEN 'date_in_future'
    WHEN v_gate.status <> 'admitted' THEN v_gate.status
  END;
  v_found := pg_catalog.array_append(
    v_found, pg_catalog.jsonb_build_object('reason', v_problem));

  IF entry.corrects_entry_id IS NOT NULL THEN
    SELECT * INTO v_original
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = v_gate.native_preparation
       AND e.id = entry.corrects_entry_id;

    SELECT e.id INTO v_next
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.corrects_entry_id = v_original.id;

    v_found := pg_catalog.array_append(v_found, CASE
      WHEN v_original.id IS NULL THEN '{"reason": "entry_unknown"}'::JSONB
      WHEN p_origin = 'by_hand' AND v_original.origin = 'source_fact'
        THEN '{"reason": "entry_from_source"}'::JSONB
      WHEN v_original.origin = 'opening' THEN '{"reason": "entry_is_opening"}'::JSONB
      WHEN v_next IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'reason', 'entry_already_corrected', 'entry_id', v_next)
      WHEN entry.correction = 'reversal' AND entry.entry_date < v_original.entry_date
        THEN '{"reason": "reversal_before_original"}'::JSONB
    END);
  END IF;

  v_asked := CASE WHEN entry.correction = 'reversal'
    THEN private.native_entry_reversed_lines(p_tenant_id, v_original.id)
    ELSE p_request -> 'lines' END;

  FOR v_line IN
    SELECT l.*
      FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
             credit_amount BIGINT, fund_id UUID, donor_restriction TEXT,
             expense_function TEXT, activity_region TEXT)
     ORDER BY l.ordinal
  LOOP
    v_role := v_line.account_role;
    v_account := v_line.account_id;
    v_restriction := v_line.donor_restriction;
    v_settles := FALSE;

    IF v_account IS NOT NULL THEN
      SELECT a.account_role, a.retired_at IS NOT NULL INTO v_role, v_retired
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND a.native_preparation = v_gate.native_preparation
         AND a.account_id = v_account
         AND a.account_role = COALESCE(v_line.account_role, a.account_role);

      IF v_retired THEN
        SELECT entry.correction IS NOT DISTINCT FROM 'reversal'
               OR COALESCE((
                 SELECT (pg_catalog.sum(m.net) <= 0
                         AND pg_catalog.bool_and(m.settles) FILTER (WHERE m.net < 0))
                        OR (pg_catalog.sum(m.net) >= 0
                            AND pg_catalog.bool_and(m.settles) FILTER (WHERE m.net > 0))
                   FROM (
                     SELECT asked.net,
                            COALESCE(asked.net * held.net < 0
                              AND pg_catalog.abs(asked.net) <= pg_catalog.abs(held.net),
                              FALSE) AS settles
                       FROM (
                         SELECT l.expense_function,
                                pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) AS net
                           FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(
                             account_id UUID, debit_amount BIGINT, credit_amount BIGINT,
                             fund_id UUID, expense_function TEXT, activity_region TEXT)
                          WHERE l.account_id = v_account
                            AND l.fund_id = v_line.fund_id
                            AND l.activity_region IS NOT DISTINCT FROM v_line.activity_region
                          GROUP BY l.expense_function
                       ) AS asked
                       CROSS JOIN LATERAL (
                         SELECT pg_catalog.sum(COALESCE(o.debit_amount, -o.credit_amount)) AS net
                           FROM private.accounting_entry_lines AS o
                          WHERE o.tenant_id = p_tenant_id
                            AND o.account_id = v_account
                            AND o.fund_id = v_line.fund_id
                            AND o.activity_region IS NOT DISTINCT FROM v_line.activity_region
                            AND o.expense_function IS NOT DISTINCT FROM asked.expense_function
                       ) AS held
                   ) AS m
               ), FALSE)
          INTO v_settles;
      END IF;
    END IF;

    v_key := pg_catalog.jsonb_build_array(
      v_role, v_account, v_settles, v_line.expense_function, v_line.activity_region)::TEXT;
    v_rule := v_rules -> v_key;

    IF v_rule IS NULL THEN
      v_problem := CASE WHEN v_role IS NULL THEN 'account_unknown'
        ELSE private.native_entry_role_problem(v_role, p_origin) END;
      v_rule := pg_catalog.jsonb_build_object(
        'restrictions', (
          SELECT pg_catalog.to_jsonb(r.donor_restrictions)
            FROM private.accounting_account_roles() AS r
           WHERE r.account_role = v_role
        ),
        'expense_problems', CASE WHEN v_problem IS NULL
          THEN pg_catalog.to_jsonb(private.native_expense_problems(
            v_role, v_line.expense_function, v_line.activity_region))
          ELSE '[]'::JSONB END);

      IF v_problem IS NULL THEN
        SELECT * INTO v_taken
          FROM private.native_posting_admission(
            p_tenant_id, p_legal_entity_id, v_role, v_account, v_settles,
            CASE WHEN v_line.activity_region <> 'united_states'
                      AND entry.correction IS DISTINCT FROM 'reversal'
              THEN ARRAY['foreign_activity_location'] ELSE ARRAY[]::TEXT[] END);

        IF v_taken.status = 'admitted' THEN
          v_account := v_taken.account_id;
          entry.policy_version := v_taken.policy_version;
          entry.policy_sha256 := v_taken.content_sha256;
        ELSE
          v_problem := CASE
            WHEN v_taken.waits_for = ARRAY['foreign_activity_location']
              THEN 'activity_rule_not_decided'
            ELSE v_taken.status
          END;
        END IF;
      END IF;

      v_rule := v_rule || pg_catalog.jsonb_build_object(
        'problem', v_problem, 'account_id', v_account);
      v_rules := v_rules || pg_catalog.jsonb_build_object(v_key, v_rule);
    END IF;

    v_problem := v_rule ->> 'problem';
    v_account := (v_rule ->> 'account_id')::UUID;

    v_found := pg_catalog.array_append(v_found, CASE
      WHEN v_problem IN ('policy_not_confirmed', 'policy_choice_not_decided')
        THEN pg_catalog.jsonb_build_object('reason', v_problem)
      ELSE pg_catalog.jsonb_build_object('reason', v_problem, 'line', v_line.ordinal)
    END);

    v_restrictions := CASE WHEN v_rule ->> 'restrictions' IS NOT NULL THEN ARRAY(
      SELECT pg_catalog.jsonb_array_elements_text(v_rule -> 'restrictions')) END;

    IF v_restriction IS NULL AND pg_catalog.cardinality(v_restrictions) = 1 THEN
      v_restriction := v_restrictions[1];
    ELSIF (v_restriction = ANY (v_restrictions)) IS NOT TRUE AND v_restrictions IS NOT NULL THEN
      v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
        'reason', 'restriction_needed', 'line', v_line.ordinal));
    END IF;

    v_found := v_found || ARRAY(
      SELECT pg_catalog.jsonb_build_object('reason', e.reason, 'line', v_line.ordinal)
        FROM pg_catalog.jsonb_array_elements_text(v_rule -> 'expense_problems')
          WITH ORDINALITY AS e(reason, place)
       ORDER BY e.place
    );

    IF NOT EXISTS (
      SELECT 1 FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.legal_entity_id = p_legal_entity_id
         AND f.id = v_line.fund_id
         AND f.fund_kind <> 'missionary'
         AND (p_origin <> 'by_hand' OR f.fund_kind <> 'system')
    ) THEN
      v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
        'reason', 'fund_unknown', 'line', v_line.ordinal));
    END IF;

    lines := lines || pg_catalog.jsonb_build_object(
      'ordinal', v_line.ordinal,
      'account_id', v_account,
      'account_role', v_role,
      'debit_amount', v_line.debit_amount,
      'credit_amount', v_line.credit_amount,
      'fund_id', v_line.fund_id,
      'donor_restriction', v_restriction,
      'expense_function', v_line.expense_function,
      'activity_region', v_line.activity_region);
  END LOOP;

  IF lines = '[]'::JSONB AND entry.correction IS DISTINCT FROM 'reversal' THEN
    v_found := pg_catalog.array_append(v_found, '{"reason": "lines_missing"}'::JSONB);
  END IF;

  v_found := v_found || ARRAY(
    SELECT pg_catalog.jsonb_build_object('reason', 'fund_unbalanced', 'fund_id', l.fund_id)
      FROM pg_catalog.jsonb_to_recordset(lines)
        AS l(ordinal INTEGER, debit_amount BIGINT, credit_amount BIGINT, fund_id UUID)
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0
     ORDER BY pg_catalog.min(l.ordinal)
  );

  SELECT GREATEST(pg_catalog.sum(l.debit_amount), pg_catalog.sum(l.credit_amount))
    INTO entry.amount
    FROM pg_catalog.jsonb_to_recordset(lines) AS l(debit_amount BIGINT, credit_amount BIGINT);

  IF p_origin = 'by_hand' AND EXISTS (
    SELECT 1 FROM public.contribution_approval_policies AS a
     WHERE a.tenant_id = p_tenant_id
       AND (a.ownership_mode = 'separation_of_duties'
            OR entry.amount > a.second_approver_amount_cents)
  ) THEN
    v_found := pg_catalog.array_append(v_found, '{"reason": "second_person_needed"}'::JSONB);
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(d.refusal ORDER BY d.place), '[]'::JSONB)
    INTO refusals
    FROM (
      SELECT f.refusal, pg_catalog.min(f.place) AS place
        FROM pg_catalog.unnest(v_found) WITH ORDINALITY AS f(refusal, place)
       WHERE f.refusal ->> 'reason' IS NOT NULL
       GROUP BY f.refusal
    ) AS d;

  IF p_origin = 'source_fact' THEN
    RETURN;
  END IF;

  basis_sha256 := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
    pg_catalog.jsonb_build_object(
      'content', private.native_entry_content(entry, lines),
      'period_state', v_gate.period_state,
      'period_change', (
        SELECT pg_catalog.max(c.sequence)
          FROM private.accounting_period_changes AS c
         WHERE c.tenant_id = p_tenant_id
           AND c.legal_entity_id = p_legal_entity_id
           AND c.native_preparation = v_gate.native_preparation
           AND c.period_start = v_gate.period_start
      ),
      'accounts', (
        SELECT pg_catalog.jsonb_object_agg(a.account_id, a.revision)
          FROM private.accounting_accounts AS a
         WHERE a.tenant_id = p_tenant_id
           AND a.legal_entity_id = p_legal_entity_id
           AND a.account_id IN (
             SELECT l.account_id
               FROM pg_catalog.jsonb_to_recordset(lines) AS l(account_id UUID))
      ),
      'funds', (
        SELECT pg_catalog.jsonb_object_agg(f.id, pg_catalog.jsonb_build_array(
                 f.name, f.restriction_class, f.is_active))
          FROM public.funds AS f
         WHERE f.tenant_id = p_tenant_id
           AND f.legal_entity_id = p_legal_entity_id
           AND f.id IN (
             SELECT l.fund_id
               FROM pg_catalog.jsonb_to_recordset(lines) AS l(fund_id UUID))
      )
    )::TEXT, 'UTF8')), 'hex');
END;
$$;

ALTER FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.post_native_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_origin TEXT,
  p_person tenant_guard.command_context,
  p_entry JSONB,
  p_basis_sha256 TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_request JSONB := private.native_entry_request_within(
    p_entry, CASE WHEN p_origin = 'opening' THEN 500 ELSE 200 END);
  v_check RECORD;
  v_entry private.accounting_entries;
BEGIN
  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_origin IN ('by_hand', 'opening', 'source_fact')) IS NOT TRUE
     OR (p_origin <> 'source_fact' AND (p_person).actor_id IS NULL)
     OR (p_origin = 'by_hand' AND p_basis_sha256 IS NULL)
     OR (p_origin = 'source_fact' AND p_basis_sha256 IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.command_id = p_command_id;

  IF FOUND THEN
    IF v_entry.legal_entity_id <> p_legal_entity_id
       OR v_entry.origin <> p_origin
       OR v_entry.posted_by IS DISTINCT FROM (p_person).actor_id
       OR v_entry.request_sha256 <> pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'entry_id', v_entry.id
    );
  END IF;

  SELECT * INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posting_intent_id = (v_request ->> 'posting_intent_id')::UUID;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_posted', 'entry_id', v_entry.id);
  END IF;

  SELECT * INTO v_check
    FROM private.native_entry_check(
      p_tenant_id, p_legal_entity_id, p_origin, p_person, v_request);

  IF v_check.refusals <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'reason', v_check.refusals #>> '{0,reason}',
      'refusals', v_check.refusals
    );
  ELSIF v_check.basis_sha256 <> p_basis_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_entry := v_check.entry;
  v_entry.id := pg_catalog.gen_random_uuid();
  v_entry.command_id := p_command_id;
  v_entry.posted_at := pg_catalog.clock_timestamp();
  v_entry.posted_by := (p_person).actor_id;
  v_entry.posted_by_assignment_id := (p_person).assignment_id;
  v_entry.content := private.native_entry_content(v_entry, v_check.lines);
  v_entry.content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

  INSERT INTO private.accounting_entries SELECT v_entry.*;

  INSERT INTO private.accounting_entry_lines (
    tenant_id, entry_id, ordinal, account_id, account_role, debit_amount,
    credit_amount, fund_id, donor_restriction, expense_function, activity_region
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.donor_restriction, l.expense_function,
         l.activity_region
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, donor_restriction TEXT, expense_function TEXT,
      activity_region TEXT);

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    p_tenant_id, v_entry.posted_by, 'accounting_entry_posted', 'accounting_entry',
    v_entry.id::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_entry.posted_by_assignment_id,
      'legal_entity_id', p_legal_entity_id,
      'native_preparation', v_entry.native_preparation,
      'origin', v_entry.origin,
      'entry_kind', v_entry.entry_kind,
      'entry_date', v_entry.entry_date,
      'amount', v_entry.amount,
      'correction', v_entry.correction,
      'corrects_entry_id', v_entry.corrects_entry_id,
      'posting_intent_id', v_entry.posting_intent_id,
      'content_sha256', v_entry.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'entry_id', v_entry.id
  );
END;
$$;

ALTER FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) TO tenant_guard;

CREATE FUNCTION private.accounting_opening_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_row JSONB := pg_catalog.to_jsonb(NEW);
  v_prepared private.accounting_native_preparations;
  v_decided_by UUID;
  v_entry private.accounting_entries;
BEGIN
  SELECT p.* INTO v_prepared
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = NEW.tenant_id
     AND p.legal_entity_id = NEW.legal_entity_id
     AND p.preparation = COALESCE(v_row ->> 'native_preparation', v_row ->> 'preparation')::BIGINT;

  SELECT d.decided_by INTO v_decided_by
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = NEW.tenant_id
     AND d.legal_entity_id = NEW.legal_entity_id
     AND d.preparation = v_prepared.preparation
     AND d.outcome = 'approved';

  SELECT e.* INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = NEW.tenant_id
     AND e.legal_entity_id = NEW.legal_entity_id
     AND e.native_preparation = v_prepared.preparation
     AND e.origin = 'opening';

  IF v_prepared.content::JSONB ->> 'path' = 'from_nothing' THEN
    IF v_entry.id IS NOT NULL THEN
      RAISE EXCEPTION 'accounting_opening_not_prepared'
        USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
  END IF;

  IF v_entry.id IS NULL THEN
    RAISE EXCEPTION 'accounting_opening_missing'
      USING ERRCODE = '23514';
  END IF;

  IF (v_prepared.attested
      AND v_entry.posted_by = v_decided_by
      AND v_entry.entry_date = v_prepared.opening_date
      AND v_entry.entry_kind = 'ordinary'
      AND v_entry.corrects_entry_id IS NULL) IS NOT TRUE
     OR EXISTS (
       SELECT 1
         FROM private.native_opening_lines(v_prepared.content::JSONB -> 'answers') AS o
         FULL JOIN (
           SELECT l.ordinal, a.number, l.fund_id, l.debit_amount, l.credit_amount
             FROM private.accounting_entry_lines AS l
             JOIN private.accounting_accounts AS a
               ON a.tenant_id = l.tenant_id AND a.account_id = l.account_id
            WHERE l.tenant_id = v_entry.tenant_id AND l.entry_id = v_entry.id
         ) AS s ON s.ordinal = o.ordinal
        WHERE (o.account, o.fund_id, o.debit_amount, o.credit_amount)
              IS DISTINCT FROM (s.number, s.fund_id, s.debit_amount, s.credit_amount)
     ) THEN
    RAISE EXCEPTION 'accounting_opening_differs_from_its_package'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.accounting_opening_complete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_opening_complete()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_complete() TO postgres;

COMMENT ON FUNCTION private.accounting_opening_complete() IS
  'At commit: approved books have exactly the opening entry their preparation says, and an opening entry belongs to an approved package. Checked from the decision and from the entry (AL-3702).';

CREATE CONSTRAINT TRIGGER accounting_native_decisions_opening
  AFTER INSERT ON private.accounting_native_decisions
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.outcome = 'approved')
  EXECUTE FUNCTION private.accounting_opening_complete();
ALTER TABLE private.accounting_native_decisions
  ENABLE ALWAYS TRIGGER accounting_native_decisions_opening;

CREATE CONSTRAINT TRIGGER accounting_entries_opening
  AFTER INSERT ON private.accounting_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.origin = 'opening')
  EXECUTE FUNCTION private.accounting_opening_complete();
ALTER TABLE private.accounting_entries
  ENABLE ALWAYS TRIGGER accounting_entries_opening;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'state', v_books.state,
    'kind', v_books.kind,
    'effective_from', v_books.effective_from,
    'today', (
      SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ),
    'earlier_activity', private.accounting_earlier_activity(
      v_ctx.tenant_id, v_entity, (
        SELECT p.opening_date FROM private.accounting_native_preparations AS p
         WHERE p.tenant_id = v_ctx.tenant_id
           AND p.legal_entity_id = v_entity
           AND p.preparation = v_books.native_preparation
      )),
    'refusal', private.native_books_refusal(v_ctx.tenant_id, v_entity),
    'can_start', private.native_books_can_start(v_ctx.tenant_id, v_entity),
    'attestation', pg_catalog.jsonb_build_object(
      'text', private.native_books_attestation(),
      'sha256', pg_catalog.encode(pg_catalog.sha256(
        pg_catalog.convert_to(private.native_books_attestation(), 'UTF8')), 'hex')
    ),
    'package_attestations', (
      SELECT pg_catalog.jsonb_object_agg(b.outside_books, pg_catalog.jsonb_build_object(
               'text', t.words,
               'sha256', pg_catalog.encode(pg_catalog.sha256(
                 pg_catalog.convert_to(t.words, 'UTF8')), 'hex')))
        FROM (VALUES ('none'), ('exist')) AS b(outside_books)
       CROSS JOIN private.native_package_attestation(b.outside_books) AS t(words)
    ),
    'preparations', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'preparation', p.preparation,
                 'content', p.content::JSONB #- '{answers,package}',
                 'attested', p.attested,
                 'content_sha256', p.content_sha256,
                 'attested_at', p.attested_at,
                 'attested_by_name', NULLIF(
                   private.profile_display_name(p.attested_by), p.attested_by::TEXT),
                 'waiting_for', CASE WHEN d.outcome IS NULL
                   THEN private.native_books_waiting_for(
                     v_ctx.tenant_id, v_entity, p.preparation, v_ctx.actor_id)
                   ELSE ARRAY[]::TEXT[] END,
                 'decision', CASE WHEN d.outcome IS NOT NULL
                   THEN pg_catalog.jsonb_build_object(
                     'outcome', d.outcome,
                     'reason', d.reason,
                     'decided_at', d.decided_at,
                     'decided_by_name', NULLIF(
                       private.profile_display_name(d.decided_by), d.decided_by::TEXT)
                   ) END
               ) ORDER BY p.preparation DESC
             ), '[]'::JSONB)
        FROM private.accounting_native_preparations AS p
        LEFT JOIN private.accounting_native_decisions AS d
          ON d.tenant_id = p.tenant_id
         AND d.legal_entity_id = p.legal_entity_id
         AND d.preparation = p.preparation
       WHERE p.tenant_id = v_ctx.tenant_id
         AND p.legal_entity_id = v_entity
         AND d.outcome IS DISTINCT FROM 'replaced'
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_books(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_books(UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.prepare_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_expected_preparation BIGINT,
  p_answers JSONB,
  p_attested BOOLEAN,
  p_attestation_sha256 TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_last private.accounting_native_preparations;
  v_opening RECORD;
  v_digest TEXT;
  v_today DATE;
  v_year_start DATE;
  v_package BOOLEAN;
  v_replaces private.accounting_native_preparations;
  v_attestation TEXT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_package := COALESCE(pg_catalog.jsonb_exists(p_answers, 'package'), FALSE);
  v_attestation := CASE WHEN v_package
    THEN private.native_package_attestation(p_answers ->> 'outside_books')
    ELSE private.native_books_attestation() END;

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_expected_preparation IS NULL
     OR p_attestation_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_last
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.command_id = p_command_id;

  IF FOUND THEN
    IF (v_last.attested_by = v_ctx.actor_id
        AND v_last.legal_entity_id = v_entity
        AND v_last.preparation = p_expected_preparation + 1
        AND v_last.content::JSONB -> 'answers' = p_answers
        AND pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
              v_last.content::JSONB ->> 'attestation', 'UTF8')), 'hex') = p_attestation_sha256
        AND v_last.attested = p_attested) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_last.preparation
    );
  END IF;

  SELECT * INTO v_last
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
   ORDER BY p.preparation DESC
   LIMIT 1;

  IF p_expected_preparation <> COALESCE(v_last.preparation, 0)
     OR p_attestation_sha256 <> pg_catalog.encode(pg_catalog.sha256(
          pg_catalog.convert_to(v_attestation, 'UTF8')), 'hex') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  v_problem := private.native_books_path_refusal(v_ctx.tenant_id, v_entity, v_package);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  ELSIF v_last.preparation IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.accounting_native_decisions AS d
     WHERE d.tenant_id = v_ctx.tenant_id
       AND d.legal_entity_id = v_entity
       AND d.preparation = v_last.preparation
  ) THEN
    IF NOT v_package
       OR NOT pg_catalog.jsonb_exists(v_last.content::JSONB -> 'answers', 'package') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'preparation_open');
    END IF;

    v_replaces := v_last;
  END IF;

  SELECT * INTO v_opening
    FROM private.native_books_opening(v_entity, p_answers);

  IF v_opening.problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_opening.problem);
  END IF;

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  v_year_start := pg_catalog.make_date(
    EXTRACT(YEAR FROM v_today)::INTEGER,
    (p_answers ->> 'fiscal_year_first_month')::INTEGER, 1);

  IF v_year_start > v_today THEN
    v_year_start := (v_year_start - INTERVAL '1 year')::DATE;
  END IF;

  IF v_opening.opening_date NOT IN (
    v_year_start, (v_year_start + INTERVAL '1 year')::DATE
  ) AND v_opening.opening_date IS DISTINCT FROM v_replaces.opening_date THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused', 'reason', 'opening_date_not_offered');
  ELSIF p_attested IS NULL OR NOT (p_attested OR v_package) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'attestation_missing');
  ELSIF p_attested AND private.native_package_findings(
    v_ctx.tenant_id, v_entity, p_answers) <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'package_unfinished');
  END IF;

  v_digest := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_opening.content, 'UTF8')), 'hex');

  IF v_replaces.preparation IS NOT NULL THEN
    INSERT INTO private.accounting_native_decisions (
      tenant_id, legal_entity_id, preparation, outcome, content_sha256,
      decided_at, decided_by, decided_by_assignment_id, command_id
    )
    VALUES (
      v_ctx.tenant_id, v_entity, v_replaces.preparation, 'replaced', v_replaces.content_sha256,
      pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
    );
  END IF;

  INSERT INTO private.accounting_native_preparations (
    tenant_id, legal_entity_id, preparation, fiscal_year_first_month, opening_date,
    content, content_sha256, attested_at, attested_by, attested_by_assignment_id, command_id,
    attested
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_expected_preparation + 1,
    (p_answers ->> 'fiscal_year_first_month')::INTEGER, v_opening.opening_date,
    v_opening.content, v_digest, pg_catalog.clock_timestamp(), v_ctx.actor_id,
    v_ctx.assignment_id, p_command_id, p_attested
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_prepared', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_expected_preparation + 1,
      'content_sha256', v_digest,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    ) || CASE WHEN v_package THEN pg_catalog.jsonb_build_object(
      'attested', p_attested, 'replaces', v_replaces.preparation) ELSE '{}'::JSONB END
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_expected_preparation + 1
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.prepare_native_books(UUID, UUID, BIGINT, JSONB, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.approve_native_books(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT,
  p_content_sha256 TEXT,
  p_accepted BOOLEAN,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_reason TEXT;
  v_open private.accounting_native_preparations;
  v_decision private.accounting_native_decisions;
  v_now TIMESTAMPTZ;
  v_package BOOLEAN;
  v_posted JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF p_preparation IS NULL
     OR p_content_sha256 IS NULL
     OR p_command_id IS NULL
     OR p_correlation_id IS NULL THEN
    RAISE EXCEPTION 'native_books_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_intent:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT * INTO v_decision
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_decision.decided_by = v_ctx.actor_id
        AND v_decision.legal_entity_id = v_entity
        AND v_decision.preparation = p_preparation
        AND v_decision.outcome = 'approved'
        AND v_decision.reason = v_reason
        AND v_decision.content_sha256 = p_content_sha256
        AND p_accepted) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'preparation', v_decision.preparation
    );
  END IF;

  SELECT * INTO v_open
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_native_decisions AS d
        WHERE d.tenant_id = p.tenant_id
          AND d.legal_entity_id = p.legal_entity_id
          AND d.preparation = p.preparation
     );

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF v_open.content_sha256 <> p_content_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  ELSIF p_accepted IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'acceptance_missing');
  ELSIF v_reason IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_missing');
  ELSIF pg_catalog.char_length(v_reason) > 500 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'reason_too_long');
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_ctx.tenant_id::TEXT, 2896)
  );

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
  );

  v_problem := (private.native_books_waiting_for(
    v_ctx.tenant_id, v_entity, p_preparation, v_ctx.actor_id))[1];

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.accounting_native_decisions (
    tenant_id, legal_entity_id, preparation, outcome, content_sha256, reason,
    decided_at, decided_by, decided_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_preparation, 'approved', v_open.content_sha256, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO private.accounting_destinations (
    tenant_id, legal_entity_id, sequence, kind, effective_from,
    native_preparation, native_outcome
  )
  VALUES (
    v_ctx.tenant_id, v_entity, 1, 'core_ledger', v_now, p_preparation, 'approved'
  );

  INSERT INTO private.accounting_accounts (
    tenant_id, legal_entity_id, native_preparation, account_id, account_role,
    number, name, revision, changed_at, changed_by
  )
  SELECT v_ctx.tenant_id, v_entity, p_preparation, pg_catalog.gen_random_uuid(),
         c.account ->> 'account_role', c.account ->> 'number', c.account ->> 'name',
         1, v_now, v_ctx.actor_id
    FROM pg_catalog.jsonb_array_elements(v_open.content::JSONB #> '{answers,chart}') AS c(account);

  v_package := pg_catalog.jsonb_exists(v_open.content::JSONB -> 'answers', 'package');

  IF v_package THEN
    SELECT private.post_native_entry(
             v_ctx.tenant_id, v_entity, 'opening', v_ctx,
             pg_catalog.jsonb_build_object(
               'entry_date', v_open.opening_date,
               'entry_kind', 'ordinary',
               'reason', 'Opening balances',
               'lines', pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'account_id', a.account_id,
                 'fund_id', l.fund_id,
                 'debit_amount', l.debit_amount,
                 'credit_amount', l.credit_amount) ORDER BY l.ordinal)),
             NULL, p_command_id, p_correlation_id)
      INTO v_posted
      FROM private.native_opening_lines(v_open.content::JSONB -> 'answers') AS l
      JOIN private.accounting_accounts AS a
        ON a.tenant_id = v_ctx.tenant_id
       AND a.legal_entity_id = v_entity
       AND a.native_preparation = p_preparation
       AND a.number = l.account;

    IF v_posted ->> 'outcome' IS DISTINCT FROM 'applied' THEN
      RAISE EXCEPTION 'accounting_opening_not_posted'
        USING ERRCODE = '55000', DETAIL = COALESCE(v_posted ->> 'reason', 'no answer');
    END IF;
  END IF;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_approved', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'preparation', p_preparation,
      'content_sha256', v_open.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    ) || CASE WHEN v_package THEN pg_catalog.jsonb_build_object(
      'opening_entry_id', v_posted ->> 'entry_id') ELSE '{}'::JSONB END
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', p_preparation
  ) || CASE WHEN v_package
    THEN pg_catalog.jsonb_build_object('entry_id', v_posted ->> 'entry_id') ELSE '{}'::JSONB END;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.approve_native_books(UUID, UUID, BIGINT, TEXT, BOOLEAN, TEXT, UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_opening_package(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET jit = off
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_shown private.accounting_native_preparations;
  v_outcome TEXT;
  v_answers JSONB;
  v_first BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT p.* INTO v_shown
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package');

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'package_unknown');
  END IF;

  v_answers := v_shown.content::JSONB -> 'answers';

  SELECT d.outcome INTO v_outcome
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.preparation = v_shown.preparation;

  SELECT COALESCE(pg_catalog.max(d.preparation), 0) + 1 INTO v_first
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.preparation < v_shown.preparation
     AND d.outcome <> 'replaced';

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', v_shown.preparation,
    'content_sha256', v_shown.content_sha256,
    'state', COALESCE(v_outcome, 'open'),
    'attested', v_shown.attested,
    'saved_at', v_shown.attested_at,
    'saved_by_name', NULLIF(
      private.profile_display_name(v_shown.attested_by), v_shown.attested_by::TEXT),
    'outside_books', v_answers ->> 'outside_books',
    'old_books_after_opening', v_answers #>> '{package,old_books_after_opening}',
    'entry_id', (
      SELECT e.id FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_shown.preparation
         AND e.origin = 'opening'
    ),
    'findings', CASE WHEN v_outcome IS NULL
      THEN private.native_package_findings(v_ctx.tenant_id, v_entity, v_answers)
      ELSE '[]'::JSONB END,
    'lines', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l) ORDER BY l.line), '[]'::JSONB)
        FROM private.native_package_lines(v_answers) AS l
    ),
    'funds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', t.fund_id,
               'fund_name', (
                 SELECT f.name FROM public.funds AS f
                  WHERE f.tenant_id = v_ctx.tenant_id
                    AND f.legal_entity_id = v_entity
                    AND f.id = t.fund_id
                    AND f.fund_kind <> 'missionary'),
               'debit_amount', t.debits,
               'credit_amount', t.credits,
               'closing_balance', t.closing) ORDER BY t.place), '[]'::JSONB)
        FROM (
          SELECT l.fund_id, pg_catalog.min(l.line) AS place,
                 COALESCE(pg_catalog.sum(l.balance) FILTER (WHERE l.balance > 0), 0) AS debits,
                 COALESCE(-pg_catalog.sum(l.balance) FILTER (WHERE l.balance < 0), 0) AS credits,
                 pg_catalog.sum(l.closing_balance) AS closing
            FROM private.native_package_lines(v_answers) AS l
           WHERE l.fund_id IS NOT NULL
           GROUP BY l.fund_id
        ) AS t
    ),
    'fund_choices', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', f.id, 'fund_name', f.name) ORDER BY f.name, f.id), '[]'::JSONB)
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.fund_kind <> 'missionary'
    ),
    'files', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'file_id', f.file_id,
               'shows', f.shows,
               'label', f.label,
               'kept_at', f.kept_at,
               'kept_by_name', NULLIF(
                 private.profile_display_name(f.kept_by), f.kept_by::TEXT)
             ) ORDER BY f.kept_at, f.file_id), '[]'::JSONB)
        FROM private.accounting_opening_files AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
    ),
    'gifts_before', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', t.fund_id,
               'fund_name', f.name,
               'gifts', t.gifts,
               'amount', t.amount) ORDER BY f.name, t.fund_id), '[]'::JSONB)
        FROM (
          SELECT k.fund_id, pg_catalog.count(DISTINCT k.posted_gift_id) AS gifts,
                 pg_catalog.sum(k.amount) AS amount
            FROM private.accounting_gifts_left(
              v_ctx.tenant_id, v_entity, v_shown.opening_date, NULL) AS k
            JOIN public.posted_gifts AS g
              ON g.tenant_id = v_ctx.tenant_id AND g.id = k.posted_gift_id
           WHERE k.amount > 0 AND g.currency = 'usd'
           GROUP BY k.fund_id
        ) AS t
        LEFT JOIN public.funds AS f
          ON f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.id = t.fund_id
         AND f.fund_kind <> 'missionary'
    ),
    'open_disputes', CASE WHEN v_outcome IS NULL THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'gift_id', t.gift_id,
               'reference', t.reference,
               'gift_date', t.gift_date,
               'amount', t.disputed,
               'beyond', t.beyond,
               'unrecorded', t.unrecorded,
               'parts', t.parts) ORDER BY t.gift_date, t.reference), '[]'::JSONB)
        FROM (
          SELECT c.gift_id, c.reference, c.gift_date, c.disputed, c.beyond, c.unrecorded,
                 COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'fund_id', c.fund_id,
                   'fund_name', f.name,
                   'of_one_worker', c.of_one_worker,
                   'amount', c.share,
                   'carried', c.carried) ORDER BY c.of_one_worker, f.name, c.fund_id)
                   FILTER (WHERE c.share <> 0 OR c.carried <> 0), '[]'::JSONB) AS parts
            FROM private.native_package_disputes(v_ctx.tenant_id, v_entity, v_answers) AS c
            LEFT JOIN public.funds AS f
              ON f.tenant_id = v_ctx.tenant_id
             AND f.legal_entity_id = v_entity
             AND f.id = c.fund_id
           GROUP BY c.gift_id, c.reference, c.gift_date, c.disputed, c.beyond, c.unrecorded
          HAVING c.beyond > 0 OR c.unrecorded OR pg_catalog.bool_or(c.missing <> 0)
        ) AS t
    ) ELSE '[]'::JSONB END,
    'version', v_shown.preparation - v_first + 1,
    'versions', (
      SELECT pg_catalog.jsonb_agg(v.version ORDER BY v.preparation DESC)
        FROM (
          SELECT p.preparation, pg_catalog.jsonb_build_object(
                   'preparation', p.preparation,
                   'version', p.preparation - v_first + 1,
                   'saved_at', p.attested_at,
                   'saved_by_name', NULLIF(
                     private.profile_display_name(p.attested_by), p.attested_by::TEXT)
                 ) AS version
            FROM private.accounting_native_preparations AS p
           WHERE p.tenant_id = v_ctx.tenant_id
             AND p.legal_entity_id = v_entity
             AND p.preparation BETWEEN v_first AND v_shown.preparation
           ORDER BY p.preparation DESC
           LIMIT 20
        ) AS v
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_opening_package(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_opening_package(UUID, UUID, BIGINT)
  TO authenticated;

CREATE FUNCTION tenant_guard.keep_opening_file(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_file_id UUID,
  p_shows TEXT,
  p_label TEXT,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_label TEXT;
  v_held private.accounting_opening_files;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_label := pg_catalog.btrim(p_label);

  IF p_file_id IS NULL OR p_correlation_id IS NULL
     OR (p_shows IN ('donor_terms', 'accountant_schedule', 'unpaid_bills',
                     'other_record')) IS NOT TRUE
     OR (v_label <> '' AND v_label !~ '[[:cntrl:]]'
         AND pg_catalog.char_length(v_label) <= 100) IS NOT TRUE THEN
    RAISE EXCEPTION 'opening_file_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT f.* INTO v_held
    FROM private.accounting_opening_files AS f
   WHERE f.tenant_id = v_ctx.tenant_id AND f.file_id = p_file_id;

  IF FOUND THEN
    IF (v_held.legal_entity_id, v_held.shows, v_held.label, v_held.kept_by)
       IS DISTINCT FROM (v_entity, p_shows, v_label, v_ctx.actor_id) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'legal_entity_id', v_entity, 'file_id', p_file_id);
  END IF;

  v_problem := private.native_books_path_refusal(v_ctx.tenant_id, v_entity, TRUE);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  PERFORM tenant_guard.keep_file(v_ctx, 'opening_evidence', p_file_id);

  INSERT INTO private.accounting_opening_files (
    tenant_id, legal_entity_id, file_id, shows, label, kept_at, kept_by, kept_by_assignment_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_file_id, p_shows, v_label, pg_catalog.clock_timestamp(),
    v_ctx.actor_id, v_ctx.assignment_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'native_books_evidence_kept', 'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'file_id', p_file_id,
      'shows', p_shows,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'legal_entity_id', v_entity, 'file_id', p_file_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.keep_opening_file(UUID, UUID, UUID, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.keep_opening_file(UUID, UUID, UUID, TEXT, TEXT, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.start_opening_file(
  p_tenant_id UUID,
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF p_file_name IS DISTINCT FROM ('opening-evidence.' || CASE p_content_type
       WHEN 'application/pdf' THEN 'pdf'
       WHEN 'image/jpeg' THEN 'jpg'
       WHEN 'image/png' THEN 'png'
       WHEN 'text/csv' THEN 'csv'
     END) THEN
    RAISE EXCEPTION 'file_name_not_allowed'
      USING ERRCODE = '22023';
  END IF;

  RETURN tenant_guard.start_file(
    v_ctx, 'opening_evidence', p_file_name, p_content_type, p_byte_size);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.start_opening_file(UUID, TEXT, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.start_opening_file(UUID, TEXT, TEXT, BIGINT)
  TO authenticated;

CREATE FUNCTION tenant_guard.pending_opening_file(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  RETURN tenant_guard.pending_file(v_ctx, 'opening_evidence', p_file_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.pending_opening_file(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.pending_opening_file(UUID, UUID)
  TO authenticated;

CREATE FUNCTION tenant_guard.open_opening_file(
  p_tenant_id UUID,
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');

  IF tenant_guard.file_right(v_ctx, 'opening_evidence', 'read') IS NOT NULL
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_opening_files AS f
        WHERE f.tenant_id = v_ctx.tenant_id
          AND f.file_id = p_file_id
          AND f.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     ) THEN
    PERFORM tenant_guard.record_file_opening(
      v_ctx, 'opening_evidence', p_file_id, 'opening_review', 'not_found');

    RETURN pg_catalog.jsonb_build_object('opened', FALSE, 'refusal', 'not_found');
  END IF;

  RETURN tenant_guard.open_file(v_ctx, 'opening_evidence', p_file_id, 'opening_review');
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.open_opening_file(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.open_opening_file(UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_opening_package(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_opening_package(
    p_tenant_id, p_legal_entity_id, p_preparation
  );
$$;

ALTER FUNCTION public.read_opening_package(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_opening_package(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_opening_package(UUID, UUID, BIGINT)
  TO authenticated;

CREATE FUNCTION public.keep_opening_file(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_file_id UUID,
  p_shows TEXT,
  p_label TEXT,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.keep_opening_file(
    p_tenant_id, p_legal_entity_id, p_file_id, p_shows, p_label, p_correlation_id
  );
$$;

ALTER FUNCTION public.keep_opening_file(UUID, UUID, UUID, TEXT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.keep_opening_file(UUID, UUID, UUID, TEXT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.keep_opening_file(UUID, UUID, UUID, TEXT, TEXT, UUID)
  TO authenticated;

CREATE FUNCTION public.start_opening_file(
  p_file_name TEXT,
  p_content_type TEXT,
  p_byte_size BIGINT
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.start_opening_file(
    authz.request_tenant_id(), p_file_name, p_content_type, p_byte_size
  );
$$;

ALTER FUNCTION public.start_opening_file(TEXT, TEXT, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.start_opening_file(TEXT, TEXT, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.start_opening_file(TEXT, TEXT, BIGINT)
  TO authenticated;

CREATE FUNCTION public.pending_opening_file(
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.pending_opening_file(
    authz.request_tenant_id(), p_file_id
  );
$$;

ALTER FUNCTION public.pending_opening_file(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.pending_opening_file(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.pending_opening_file(UUID)
  TO authenticated;

CREATE FUNCTION public.open_opening_file(
  p_file_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.open_opening_file(
    authz.request_tenant_id(), p_file_id
  );
$$;

ALTER FUNCTION public.open_opening_file(UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.open_opening_file(UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.open_opening_file(UUID)
  TO authenticated;


COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
