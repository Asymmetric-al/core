-- EXPAND-EXCEPTION: begin_accounting_connection and confirm_accounting_connection are dropped and created again in the same transaction with more arguments that have defaults, so the running release calls them with the arguments it knows and gets the same answers. private.outside_books_refusal gets one more argument with a default; only the commands of this file call it. The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1051
-- AL-1051, first part of AL-1094 (Phase 20, P20-11 and P20-54): an organization changes its
-- set of books on one day. What happened before that day belongs to the old books, what
-- happens from it on to the new ones: nothing to both and nothing to neither.
--
-- 1. private.accounting_destinations stays the one line of books. An outside company that
--    replaces other books also names first_day, the time zone that day begins in, and the
--    reason a person gave. For books in Asym the opening date of the approved preparation
--    stays the only boundary, so those columns are empty there. The row is written when the
--    change is confirmed, also when its day is still to come: nothing can cancel it, so its
--    start is final. private.accounting_books_state goes by the clock and needs no job.
-- 2. The earlier destination, its connection, grant and credentials stay as they are. Nobody
--    has to sign in to the old company to leave it: the check that a Xero login still reaches
--    every connected organization asks neither about the entity whose books change nor about
--    a company that no longer keeps the books of its entity.
-- 3. replaces_sequence, on a sign-in: which books it is meant to replace. A first connection
--    never turns into a replacement, or the other way round, and a sign-in for books that
--    changed meanwhile ends without any effect. The person, the assignment, the session, the
--    setup revision and the time limit are checked as before.
-- 4. The first day is after today, and at most private.books_change_days_ahead() days ahead,
--    because nothing can take a wrong day back yet. It is also after the first day of the
--    books before it: the time zone of the entity can have changed since. The commit checks
--    that order again, and that the books start when their first day does. It is no CHECK of
--    the table: a restore asks those again, and countries change their clocks. A change needs
--    no approval, wait or fiscal period between two outside companies (AL-1051,
--    books-of-record).
-- 5. The company that keeps the books now is refused: that is a reconnection. So is one that
--    kept them before: its earlier connection has not ended, and #1049 brings that.
-- 6. private.accounting_books_occurrences(...) is the one rule. It lists every gift, change
--    to a gift, processing fee and payout of an entity once, with the one set of books it
--    belongs to: the last one in the line whose first day is on or before the day of the
--    occurrence. A gift goes by the day Giving posted it with, which never changes, so a date
--    corrected later can't move it into other books. All entries of one refund or correction
--    are one occurrence, and a payout belongs whole to its own day.
--    The provider's messages about a refund or a dispute come in any order, and
--    private.gift_change_happened_at reads all of them each time, so its answer can change. The
--    owner must not. private.gift_change_days therefore keeps the day Core knew when Giving
--    wrote the entry, written once in the same transaction. Giving names the accepted debit
--    or return in gift_refunds before posting, then marks the message processed. During
--    posting, gift_refund_answers can already use that one accepted message. Giving writes
--    a dispute step after it marks the report applied. For a decision in progress, keep
--    the effective day then, in the same transaction, while Giving still holds the row.
--    Money that a lost dispute takes later, when a refund fails or another dispute is won, is
--    a change of its own with the day the money came back (20270357366807).
--    Recorded times can't stand in for the day. The list of refunds, the kept answer of
--    the provider and the state of a dispute are overwritten. A message can commit after
--    the entry although it was received before it. The ledger goes on asking the function.
--    An entry that is older than this file has no such row and goes by the day Core wrote it.
--    For books in Asym the rules of the opening hold: a gift or a change that Core recorded
--    after the approval belongs to them, whatever its day (accounting_opening_covers_gift,
--    accounting_refund_facts). Fees and payouts go by their day alone. A later file that says
--    more about what the opening has changes this function too, so both keep one answer.
-- 7. Late is what belongs to earlier outside books and was recorded after the next outside
--    books began. It stays theirs and is counted, because somebody still has to enter it.
-- 8. From an outside company into books in Asym: private.native_books_path_refusal lets a
--    preparation with an opening package through, and
--    private.native_books_change_refusal(...) says what still stops it. The approval writes
--    the next row of the line instead of always the first.
-- 9. From books in Asym to an outside company is refused (native_books_current): which facts
--    wait during such a change is an open question of the ledger's design (task 16.4).
-- 10. read_accounting_connection answers the company of the books that are current, and
--    read_accounting_book_changes the whole line, with what belongs to each.
--
-- Not here: releases to QuickBooks and Xero. None exists, so nothing can be on its way to the
-- old company. private.outside_books_can_connect and private.native_books_can_start still
-- answer no, so no organization reaches any of this.
--
-- Expand only for rows: nothing is backfilled and no existing row changes. The new checks hold
-- for every row the running release can write: it writes sequence 1 only. A refund or a
-- dispute it writes gets its day from the trigger.
--
-- Locks. The commands lock as before: tenant, assignment, accounting_books:<tenant>, the
-- sign-in. A change then takes the legal entity FOR SHARE, so that its time zone holds still.
-- Giving takes none of them, so no gift waits. Two people who confirm at once meet at
-- accounting_books; the second one is told that a change is planned.
-- This file takes ACCESS EXCLUSIVE on private.accounting_destinations and
-- private.accounting_connection_attempts, which nothing uses yet. For its trigger and foreign
-- key it takes SHARE ROW EXCLUSIVE on private.gift_dispute_steps, public.posted_gift_entries
-- and public.posted_gifts:
-- posting waits until the file commits. It reads and writes no row of them.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops at ADD COLUMN
-- first_day with SQLSTATE 42701 (duplicate_column) and changes nothing. Whether the file has
-- committed:
-- SELECT to_regprocedure('private.accounting_books_occurrences(uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270357366842_al1051_change_of_books.sql, which refuses while books have
-- been changed or a sign-in for a change exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE private.accounting_destinations
  ADD COLUMN first_day DATE,
  ADD COLUMN time_zone TEXT,
  ADD COLUMN change_reason TEXT,
  ADD CONSTRAINT accounting_destinations_change_check CHECK (
    CASE WHEN sequence > 1 AND kind <> 'core_ledger'
      THEN pg_catalog.num_nulls(first_day, time_zone, change_reason) = 0
           AND pg_catalog.char_length(change_reason) BETWEEN 1 AND 500
      ELSE pg_catalog.num_nonnulls(first_day, time_zone, change_reason) = 0
    END
  );

COMMENT ON TABLE private.accounting_destinations IS
  'Where a Legal Entity''s books are kept: one dated line per entity, each row in force until the next one starts. A row is written only when its start is final. A confirmed change of books can''t be cancelled, so its row is written at once, also when it starts later. No row means Not managed in Core (AL-3702, AL-1051).';
COMMENT ON COLUMN private.accounting_destinations.first_day IS
  'The first day that belongs to an outside company that replaced other books. What happened before it belongs to those. NULL on the first books, and for books in Asym, whose opening date says it (AL-1051).';
COMMENT ON COLUMN private.accounting_destinations.time_zone IS
  'The time zone first_day begins in: that of the Legal Entity when the change was confirmed (AL-1051).';
COMMENT ON COLUMN private.accounting_destinations.change_reason IS
  'Why the books were changed, in the words of the person who confirmed it (AL-1051).';

ALTER TABLE private.accounting_connection_attempts
  ADD COLUMN replaces_sequence BIGINT,
  ADD CONSTRAINT accounting_connection_attempts_replaces_fk
    FOREIGN KEY (tenant_id, legal_entity_id, replaces_sequence)
    REFERENCES private.accounting_destinations (tenant_id, legal_entity_id, sequence)
    ON DELETE RESTRICT;

COMMENT ON COLUMN private.accounting_connection_attempts.replaces_sequence IS
  'The books this sign-in is meant to replace. NULL for the first connection of a Legal Entity (AL-1051).';

CREATE TABLE private.gift_change_days (
  tenant_id UUID NOT NULL REFERENCES public.tenants (id) ON DELETE RESTRICT,
  posted_gift_id UUID NOT NULL,
  entry_kind TEXT NOT NULL
    CONSTRAINT gift_change_days_kind_check CHECK (entry_kind IN (
      'refund_reversal', 'refund_reinstatement', 'dispute_reversal', 'dispute_reinstatement')),
  provider_source TEXT NOT NULL,
  happened_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (tenant_id, posted_gift_id, entry_kind, provider_source),
  CONSTRAINT gift_change_days_gift_fk
    FOREIGN KEY (tenant_id, posted_gift_id)
    REFERENCES public.posted_gifts (tenant_id, id) ON DELETE RESTRICT
);

COMMENT ON TABLE private.gift_change_days IS
  'When a refund or a dispute happened, as Core knew it when Giving wrote its entry: one row per change of a gift, written in the same transaction and never changed. It decides which set of books the change belongs to, so a message that comes later can''t move it (AL-1051).';
COMMENT ON COLUMN private.gift_change_days.provider_source IS
  'The provider''s ID of the refund or the dispute, and for money that a lost dispute took later also its step: private.gift_change_source of its entries.';

ALTER TABLE private.gift_change_days OWNER TO postgres;
ALTER TABLE private.gift_change_days ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.gift_change_days FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.gift_change_days
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
CREATE TRIGGER gift_change_days_no_mutate
  BEFORE UPDATE OR DELETE ON private.gift_change_days
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.gift_change_days ENABLE ALWAYS TRIGGER gift_change_days_no_mutate;
CREATE TRIGGER gift_change_days_no_truncate
  BEFORE TRUNCATE ON private.gift_change_days
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.gift_change_days ENABLE ALWAYS TRIGGER gift_change_days_no_truncate;

CREATE FUNCTION private.keep_gift_change_days()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF TG_RELID = 'private.gift_dispute_steps'::REGCLASS THEN
    INSERT INTO private.gift_change_days (
      tenant_id, posted_gift_id, entry_kind, provider_source, happened_at
    )
    SELECT s.tenant_id, g.id,
           CASE s.kind WHEN 'won_after_loss' THEN 'dispute_reinstatement' ELSE 'dispute_reversal' END,
           d.dispute_id || CASE s.kind WHEN 'lost_more' THEN '/' || s.step::TEXT ELSE '' END,
           s.happened_at
      FROM private.effective_gift_dispute_steps AS s
      JOIN public.gift_disputes AS d
        ON d.tenant_id = s.tenant_id AND d.id = s.gift_dispute_id
      JOIN public.posted_gifts AS g
        ON g.tenant_id = d.tenant_id AND g.donation_id = d.donation_id
     WHERE s.tenant_id = NEW.tenant_id AND s.gift_dispute_id = NEW.gift_dispute_id
       AND s.step = NEW.step
    ON CONFLICT DO NOTHING;

    RETURN NULL;
  END IF;

  -- A dispute being decided has entries before the report can date them, and what a lost
  -- dispute takes later has entries before its step. Only these wait for the step. A loss
  -- posted with the gift already has its steps.
  INSERT INTO private.gift_change_days (
    tenant_id, posted_gift_id, entry_kind, provider_source, happened_at
  )
  SELECT e.tenant_id, e.posted_gift_id, e.entry_kind,
         private.gift_change_source(e.entry_kind, e.source_key),
         pg_catalog.min(private.gift_change_happened_at(e))
    FROM new_rows AS n
    JOIN public.posted_gift_entries AS e ON e.id = n.id
   WHERE n.entry_kind IN ('refund_reversal', 'refund_reinstatement')
      OR (n.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')
          AND NOT EXISTS (
            SELECT 1
              FROM public.posted_gifts AS g
              JOIN public.gift_disputes AS d
                ON d.tenant_id = g.tenant_id AND d.donation_id = g.donation_id
              JOIN public.stripe_connect_events AS m
                ON m.tenant_id = d.tenant_id AND m.id = d.last_event_id
             WHERE g.tenant_id = e.tenant_id AND g.id = e.posted_gift_id
               AND d.dispute_id = pg_catalog.split_part(e.source_key, '/', 1)
               AND m.processing_status = 'deferred'
               AND m.processing_outcome ->> 'outcome' = 'dispute_claimed')
          AND (private.gift_change_source(e.entry_kind, e.source_key)
                 = pg_catalog.split_part(e.source_key, '/', 1)
               OR EXISTS (
                 SELECT 1
                   FROM public.posted_gifts AS g
                   JOIN public.gift_disputes AS d
                     ON d.tenant_id = g.tenant_id AND d.donation_id = g.donation_id
                   JOIN private.gift_dispute_steps AS s
                     ON s.tenant_id = d.tenant_id AND s.gift_dispute_id = d.id
                  WHERE g.tenant_id = e.tenant_id AND g.id = e.posted_gift_id
                    AND s.kind = 'lost_more'
                    AND d.dispute_id || '/' || s.step::TEXT
                          = private.gift_change_source(e.entry_kind, e.source_key))))
   GROUP BY e.tenant_id, e.posted_gift_id, e.entry_kind,
            private.gift_change_source(e.entry_kind, e.source_key)
  ON CONFLICT DO NOTHING;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.keep_gift_change_days()
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.keep_gift_change_days() IS
  'Keeps the day of a refund or a dispute when Giving writes its entries. The first day stays (AL-1051).';
CREATE TRIGGER posted_gift_entries_change_days
  AFTER INSERT ON public.posted_gift_entries
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION private.keep_gift_change_days();
CREATE TRIGGER gift_dispute_steps_change_days
  AFTER INSERT ON private.gift_dispute_steps
  FOR EACH ROW WHEN (NEW.kind IN ('lost', 'lost_more', 'won_after_loss') AND NEW.line_shares <> '{}'::JSONB)
  EXECUTE FUNCTION private.keep_gift_change_days();

CREATE FUNCTION private.books_change_days_ahead()
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT 92;
$$;
REVOKE ALL ON FUNCTION private.books_change_days_ahead()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.books_change_days_ahead() TO tenant_guard;
COMMENT ON FUNCTION private.books_change_days_ahead() IS
  'How many days ahead the first day of other books may be: a quarter of a year. A confirmed change can''t be cancelled yet, and until its day no other change can be planned (AL-1051).';

DROP FUNCTION private.outside_books_refusal(UUID, UUID);
CREATE FUNCTION private.outside_books_refusal(
  p_tenant_id UUID, p_legal_entity_id UUID, p_replaces_sequence BIGINT DEFAULT NULL)
RETURNS TEXT
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_replaces_sequence IS NULL AND b.state <> 'not_managed' THEN 'books_exist'
           WHEN p_replaces_sequence IS NOT NULL AND b.state = 'native'
             THEN 'native_books_current'
           WHEN p_replaces_sequence IS DISTINCT FROM b.sequence THEN 'books_changed'
           WHEN EXISTS (
             SELECT 1 FROM private.accounting_destinations AS a
              WHERE a.tenant_id = p_tenant_id
                AND a.legal_entity_id = p_legal_entity_id
                AND a.sequence > b.sequence
           ) THEN 'change_scheduled'
           WHEN EXISTS (
             SELECT 1
               FROM private.accounting_native_preparations AS p
              WHERE p.tenant_id = p_tenant_id
                AND p.legal_entity_id = p_legal_entity_id
                AND NOT EXISTS (
                  SELECT 1
                    FROM private.accounting_native_decisions AS d
                   WHERE d.tenant_id = p.tenant_id
                     AND d.legal_entity_id = p.legal_entity_id
                     AND d.preparation = p.preparation
                )
           ) THEN 'books_in_preparation'
         END
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;
$$;
REVOKE ALL ON FUNCTION private.outside_books_refusal(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.outside_books_refusal(UUID, UUID, BIGINT) TO tenant_guard;
COMMENT ON FUNCTION private.outside_books_refusal(UUID, UUID, BIGINT) IS
  'Why an outside company can''t become the books of a Legal Entity now, or NULL when nothing stands in the way. Without p_replaces_sequence for the first connection: the entity has books, or a preparation of books in Core is open. With it for a change of books: those books are no longer current, they are kept in Core, another change is planned, or a preparation is open. A command that relies on it holds the lock accounting_books:<tenant> (AL-1047, AL-1051).';

CREATE FUNCTION private.outside_books_current(
  p_tenant_id UUID, p_legal_entity_id UUID,
  OUT sequence BIGINT, OUT effective_from TIMESTAMPTZ)
LANGUAGE sql
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT b.sequence, b.effective_from
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;
$$;
REVOKE ALL ON FUNCTION private.outside_books_current(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.outside_books_current(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.outside_books_current(UUID, UUID) IS
  'The place in its line and the start of the books that are in force for a Legal Entity, for the commands that connect an outside company. Both NULL when it has none (AL-1051).';

CREATE FUNCTION private.books_change_earliest_day(
  p_tenant_id UUID, p_legal_entity_id UUID, p_sequence BIGINT, p_today DATE)
RETURNS DATE
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT GREATEST(p_today, (
           SELECT d.first_day FROM private.accounting_destinations AS d
            WHERE d.tenant_id = p_tenant_id
              AND d.legal_entity_id = p_legal_entity_id
              AND d.sequence = p_sequence)) + 1;
$$;
REVOKE ALL ON FUNCTION private.books_change_earliest_day(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.books_change_earliest_day(UUID, UUID, BIGINT, DATE)
  TO tenant_guard;
COMMENT ON FUNCTION private.books_change_earliest_day(UUID, UUID, BIGINT, DATE) IS
  'The earliest first day of an outside company that replaces the books p_sequence: after p_today, and after the first day of those books (AL-1051).';

CREATE FUNCTION private.outside_books_company_refusal(
  p_tenant_id UUID, p_legal_entity_id UUID, p_provider TEXT, p_environment TEXT,
  p_external_ids TEXT[])
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN pg_catalog.count(*) FILTER (WHERE c.id IS NULL) > 0 THEN NULL
           WHEN pg_catalog.count(*) FILTER (WHERE c.destination_sequence = b.sequence) > 0
             THEN 'same_company'
           ELSE 'company_used_before'
         END
    FROM private.outside_books_current(p_tenant_id, p_legal_entity_id) AS b
   CROSS JOIN pg_catalog.unnest(p_external_ids) AS asked(external_id)
    LEFT JOIN private.accounting_destination_connections AS c
      ON c.tenant_id = p_tenant_id
     AND c.legal_entity_id = p_legal_entity_id
     AND c.provider = p_provider
     AND c.environment = p_environment
     AND c.external_id = asked.external_id
     AND c.ended_at IS NULL;
$$;
REVOKE ALL ON FUNCTION private.outside_books_company_refusal(UUID, UUID, TEXT, TEXT, TEXT[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.outside_books_company_refusal(UUID, UUID, TEXT, TEXT, TEXT[])
  TO tenant_guard;
COMMENT ON FUNCTION private.outside_books_company_refusal(UUID, UUID, TEXT, TEXT, TEXT[]) IS
  'Why none of these companies can take over the books of a Legal Entity, or NULL when at least one can: it keeps them now, or it kept them before and that connection has not ended (AL-1051).';

CREATE FUNCTION private.native_books_change_refusal(
  p_tenant_id UUID, p_legal_entity_id UUID, p_outside_books TEXT, p_opening_date DATE)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN b.state <> 'external' THEN NULL
           WHEN p_outside_books IS DISTINCT FROM 'exist' THEN 'external_books_current'
           WHEN EXISTS (
             SELECT 1 FROM private.accounting_destinations AS a
              WHERE a.tenant_id = p_tenant_id
                AND a.legal_entity_id = p_legal_entity_id
                AND a.sequence > b.sequence
           ) THEN 'books_change_scheduled'
           WHEN EXISTS (
             SELECT 1 FROM private.accounting_destinations AS a
              WHERE a.tenant_id = p_tenant_id
                AND a.legal_entity_id = p_legal_entity_id
                AND a.sequence = b.sequence
                AND a.first_day >= p_opening_date
           ) THEN 'opening_before_current_books'
         END
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;
$$;
REVOKE ALL ON FUNCTION private.native_books_change_refusal(UUID, UUID, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_books_change_refusal(UUID, UUID, TEXT, DATE)
  TO tenant_guard;
COMMENT ON FUNCTION private.native_books_change_refusal(UUID, UUID, TEXT, DATE) IS
  'Why books in Core can''t follow the outside company that keeps the books now, or NULL: the preparation says there were no other books, another change is planned, or the opening day is not after the first day of the current books. NULL also when no outside company keeps them (AL-1051).';

CREATE FUNCTION private.accounting_books_line(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TABLE (
  sequence BIGINT,
  kind TEXT,
  first_day DATE,
  until_day DATE,
  time_zone TEXT,
  starts_at TIMESTAMPTZ)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT l.sequence, l.kind, l.first_day,
         pg_catalog.lead(l.first_day) OVER (ORDER BY l.sequence),
         l.time_zone, l.effective_from
    FROM (
      SELECT d.sequence, d.kind, d.effective_from,
             COALESCE(d.first_day, p.opening_date) AS first_day,
             COALESCE(d.time_zone, private.accounting_opening_zone(
               p_tenant_id, p_legal_entity_id, p.opening_date)) AS time_zone
        FROM private.accounting_destinations AS d
        LEFT JOIN private.accounting_native_preparations AS p
          ON p.tenant_id = d.tenant_id
         AND p.legal_entity_id = d.legal_entity_id
         AND p.preparation = d.native_preparation
       WHERE d.tenant_id = p_tenant_id
         AND d.legal_entity_id = p_legal_entity_id
    ) AS l;
$$;
REVOKE ALL ON FUNCTION private.accounting_books_line(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_books_line(UUID, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.accounting_opening_zone(UUID, UUID, DATE)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_books_line(UUID, UUID) IS
  'The books of a Legal Entity in their order. Each has the days from first_day up to, not including, until_day. The first books of an outside company have no first day: they take everything earlier. For books in Core the first day is their opening date (AL-1051).';

CREATE FUNCTION private.check_accounting_books_line()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NEW.effective_from <> NEW.first_day::TIMESTAMP AT TIME ZONE NEW.time_zone THEN
    RAISE EXCEPTION 'accounting_books_start_not_their_first_day'
      USING ERRCODE = '23514';
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_books_line(NEW.tenant_id, NEW.legal_entity_id) AS l
     WHERE l.until_day <= l.first_day
  ) THEN
    RAISE EXCEPTION 'accounting_books_out_of_order'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.check_accounting_books_line()
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.check_accounting_books_line() IS
  'Refuses at commit books that replace others and start at another moment than their first day, or whose first day is not after that of the books before them (AL-1051).';
CREATE CONSTRAINT TRIGGER accounting_destinations_line
  AFTER INSERT ON private.accounting_destinations
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW WHEN (NEW.sequence > 1)
  EXECUTE FUNCTION private.check_accounting_books_line();

CREATE FUNCTION private.accounting_books_occurrences(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TABLE (
  family TEXT,
  occurrence_id TEXT,
  happened_on DATE,
  recorded_at TIMESTAMPTZ,
  currency TEXT,
  amount BIGINT,
  left_out TEXT,
  sequence BIGINT,
  late BOOLEAN)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
SET plan_cache_mode = 'force_custom_plan'
AS $$
DECLARE
  v_test_counts BOOLEAN := (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH line AS MATERIALIZED (
    SELECT l.*, pg_catalog.lead(CASE WHEN l.kind <> 'core_ledger' THEN l.starts_at END)
             OVER (ORDER BY l.sequence) AS next_outside_at
      FROM private.accounting_books_line(p_tenant_id, p_legal_entity_id) AS l
  ), gift AS MATERIALIZED (
    SELECT g.id, g.gift_date, g.created_at, g.currency, g.amount,
           CASE WHEN g.recorded_outside_asym THEN 'gift_recorded_outside_asym'
                WHEN b.livemode IS FALSE AND NOT v_test_counts THEN 'test_payment' END AS left_out
      FROM public.posted_gifts AS g
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
  ), change AS (
    -- One refund, dispute step or correction writes an entry for each line of the gift. They
    -- are one occurrence with one day, so no part of it can reach other books. What a lost
    -- dispute took later is an occurrence of its own, on the day the money came back.
    SELECT g.id AS gift_id, e.entry_kind, r.reference, g.currency, g.left_out,
           pg_catalog.min(e.created_at) AS created_at,
           pg_catalog.min(e.effective_at) AS effective_at,
           pg_catalog.sum(e.amount_delta_cents)::BIGINT AS amount
      FROM gift AS g
      JOIN public.posted_gift_entries AS e
        ON e.tenant_id = p_tenant_id AND e.posted_gift_id = g.id
     CROSS JOIN LATERAL (
       SELECT pg_catalog.split_part(
                private.gift_change_source(e.entry_kind, e.source_key), ':', 1) AS reference
     ) AS r
     GROUP BY g.id, e.entry_kind, r.reference, g.currency, g.left_out
  ), component AS MATERIALIZED (
    -- The newest evidence says how much, the first says since when Core knows.
    SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
           c.settlement_account_id, c.component_id, c.amount, c.fee, c.currency,
           c.provider_created_at,
           pg_catalog.min(c.recorded_at) OVER (
             PARTITION BY c.settlement_account_id, c.component_id) AS recorded_at,
           private.settlement_component_class(c.type, c.reporting_category) AS class,
           CASE WHEN NOT (a.livemode OR v_test_counts) THEN 'test_payment' END AS left_out
      FROM private.settlement_accounts AS a
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = a.id
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
     ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
              c.revision DESC
  ), occurrence AS (
    SELECT 'gift' AS family, g.id::TEXT AS id, g.gift_date AS day, NULL::TIMESTAMPTZ AS at,
           g.created_at AS recorded_at, g.currency, g.amount, g.left_out,
           TRUE AS follows_the_approval
      FROM gift AS g
    UNION ALL
    -- The day of a refund or a dispute was kept with its entry. Staff corrected something on
    -- the day they wrote it down.
    SELECT 'gift_change', c.gift_id::TEXT || '/' || c.entry_kind || '/' || c.reference, NULL,
           COALESCE(k.happened_at, c.effective_at), c.created_at, c.currency, c.amount,
           c.left_out, TRUE
      FROM change AS c
      LEFT JOIN private.gift_change_days AS k
        ON k.tenant_id = p_tenant_id
       AND k.posted_gift_id = c.gift_id
       AND k.entry_kind = c.entry_kind
       AND k.provider_source = c.reference
    UNION ALL
    SELECT 'processing_fee', c.settlement_account_id::TEXT || '/' || c.component_id, NULL,
           c.provider_created_at, c.recorded_at, c.currency, f.cost, c.left_out, FALSE
      FROM component AS c
     CROSS JOIN LATERAL (
       SELECT c.fee - CASE WHEN c.class IN ('provider_fee', 'tax') THEN c.amount ELSE 0 END AS cost
     ) AS f
     WHERE f.cost <> 0
    UNION ALL
    SELECT 'payout', c.settlement_account_id::TEXT || '/' || c.component_id, NULL,
           c.provider_created_at, c.recorded_at, c.currency, -c.amount, c.left_out, FALSE
      FROM component AS c
     WHERE c.class IN ('payout', 'payout_reversal')
  )
  SELECT o.family, o.id, COALESCE(o.day, (o.at AT TIME ZONE COALESCE(w.time_zone, 'UTC'))::DATE),
         o.recorded_at, o.currency, o.amount, o.left_out, w.sequence,
         (o.recorded_at >= w.next_outside_at) IS TRUE
    FROM occurrence AS o
    LEFT JOIN LATERAL (
      SELECT l.sequence, l.time_zone, l.next_outside_at
        FROM line AS l
       WHERE l.first_day IS NULL
          OR COALESCE(o.day, (o.at AT TIME ZONE l.time_zone)::DATE) >= l.first_day
          OR (l.kind = 'core_ledger' AND o.follows_the_approval AND o.recorded_at >= l.starts_at)
       ORDER BY l.sequence DESC
       LIMIT 1
    ) AS w ON TRUE;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_books_occurrences(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_books_occurrences(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_books_occurrences(UUID, UUID) IS
  'Every gift, change to a gift, processing fee and payout of a Legal Entity, once, with the one set of books it belongs to: by its own day, and in books in Asym by what their opening has. sequence is NULL when it happened before the first books, which only books in Core with an opening can have. late: it belongs to earlier outside books and Core recorded it after the next outside books began. left_out: no books get it from Core. The caller has entered the organization (AL-1051, AL-1094).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_book_changes(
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
  v_zone TEXT;
  v_today DATE;
  v_holds JSONB;
  v_left_out JSONB;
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

  SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;
  v_today := (pg_catalog.clock_timestamp() AT TIME ZONE v_zone)::DATE;

  -- With one set of books everything belongs to it, so nothing needs counting.
  IF EXISTS (
    SELECT 1 FROM private.accounting_destinations AS d
     WHERE d.tenant_id = v_ctx.tenant_id AND d.legal_entity_id = v_entity AND d.sequence > 1
  ) THEN
    WITH occurrence AS MATERIALIZED (
      SELECT * FROM private.accounting_books_occurrences(v_ctx.tenant_id, v_entity)
    )
    SELECT (
             SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t))
               FROM (
                 SELECT o.sequence, o.family, o.currency, pg_catalog.count(*) AS count,
                        pg_catalog.sum(o.amount) AS amount,
                        pg_catalog.count(*) FILTER (WHERE o.late) AS late_count,
                        COALESCE(pg_catalog.sum(o.amount) FILTER (WHERE o.late), 0) AS late_amount
                   FROM occurrence AS o
                  WHERE o.left_out IS NULL
                  GROUP BY o.sequence, o.family, o.currency
                  ORDER BY o.sequence, o.family, o.currency
               ) AS t
           ),
           (
             SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t))
               FROM (
                 SELECT o.left_out AS reason, pg_catalog.count(*) AS count
                   FROM occurrence AS o
                  WHERE o.left_out IS NOT NULL
                  GROUP BY o.left_out
                  ORDER BY o.left_out
               ) AS t
           )
      INTO v_holds, v_left_out;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'legal_entity_id', v_entity,
    'legal_entity_name', (
      SELECT COALESCE(NULLIF(pg_catalog.btrim(le.legal_name), ''), le.name)
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ),
    'today', v_today,
    'time_zone', v_zone,
    'earliest_day', private.books_change_earliest_day(
      v_ctx.tenant_id, v_entity, v_books.sequence, v_today),
    'latest_day', v_today + private.books_change_days_ahead(),
    'current_sequence', v_books.sequence,
    'refusal', CASE WHEN v_books.state = 'not_managed' THEN 'not_managed'
      ELSE private.outside_books_refusal(v_ctx.tenant_id, v_entity, v_books.sequence) END,
    'books', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'sequence', l.sequence,
                 'kind', l.kind,
                 'state', CASE WHEN l.sequence = v_books.sequence THEN 'current'
                   WHEN l.sequence > v_books.sequence THEN 'next' ELSE 'earlier' END,
                 'first_day', l.first_day,
                 'until_day', l.until_day,
                 'reason', COALESCE(d.change_reason, n.reason),
                 'decided_at', COALESCE(c.connected_at, n.decided_at),
                 'decided_by_name', NULLIF(
                   private.profile_display_name(COALESCE(c.connected_by, n.decided_by)),
                   COALESCE(c.connected_by, n.decided_by)::TEXT),
                 'company', CASE WHEN c.id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                   'provider', c.provider,
                   'environment', c.environment,
                   'company_name', c.external_name,
                   'company_id_ending', pg_catalog.right(
                     c.external_id, CASE c.provider WHEN 'xero' THEN 8 ELSE 4 END),
                   'country', c.external_country,
                   'currency', c.external_currency) END
               ) ORDER BY l.sequence
             ), '[]'::JSONB)
        FROM private.accounting_books_line(v_ctx.tenant_id, v_entity) AS l
        JOIN private.accounting_destinations AS d
          ON d.tenant_id = v_ctx.tenant_id
         AND d.legal_entity_id = v_entity
         AND d.sequence = l.sequence
        LEFT JOIN private.accounting_destination_connections AS c
          ON c.tenant_id = d.tenant_id
         AND c.legal_entity_id = d.legal_entity_id
         AND c.destination_sequence = d.sequence
        LEFT JOIN private.accounting_native_decisions AS n
          ON n.tenant_id = d.tenant_id
         AND n.legal_entity_id = d.legal_entity_id
         AND n.preparation = d.native_preparation
    ),
    'holds', COALESCE(v_holds, '[]'::JSONB),
    'left_out', COALESCE(v_left_out, '[]'::JSONB)
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_book_changes(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_book_changes(UUID, UUID)
  TO authenticated;
RESET ROLE;

-- Each function below changes in the named places only, so whatever else its text says stays.
-- Only its owner may replace a function, and tenant_guard owns the commands.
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
      ('private.gift_refund_answers(private.gift_refunds)', 1,
       $old$AND (e.processing_status = 'processed'
              OR (e.processing_status = 'ignored'$old$,
       $new$AND (e.processing_status = 'processed'
              OR (e.processing_status = 'deferred'
                  AND e.processing_outcome ->> 'outcome' = 'refund_claimed'
                  AND e.id = p_refund.last_event_id
                  AND e.id IN (p_refund.total_success_event_id, p_refund.earliest_failure_event_id))
              OR (e.processing_status = 'ignored'$new$),
      ('private.native_books_path_refusal(uuid,uuid,boolean)', 1,
       $old$             ) THEN NULL
           ELSE r.refusal$old$,
       $new$             ) THEN NULL
           WHEN r.refusal = 'external_books_current' AND p_package THEN NULL
           ELSE r.refusal$new$),
      ('private.native_books_waiting_for(uuid,uuid,bigint,uuid)', 1,
       $old$             pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')),
           CASE WHEN p.content IS DISTINCT FROM ($old$,
       $new$             pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package')),
           private.native_books_change_refusal(
             p_tenant_id, p_legal_entity_id,
             p.content::JSONB #>> '{answers,outside_books}', p.opening_date),
           CASE WHEN p.content IS DISTINCT FROM ($new$),
      ('tenant_guard.prepare_native_books(uuid,uuid,bigint,jsonb,boolean,text,uuid,uuid)', 1,
       $old$  IF v_opening.opening_date NOT IN (
    v_year_start,$old$,
       $new$  v_problem := private.native_books_change_refusal(
    v_ctx.tenant_id, v_entity, p_answers ->> 'outside_books', v_opening.opening_date);

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  ELSIF v_opening.opening_date NOT IN (
    v_year_start,$new$),
      ('tenant_guard.approve_native_books(uuid,uuid,bigint,text,boolean,text,uuid,uuid)', 1,
       $old$    tenant_id, legal_entity_id, sequence, kind, effective_from,
    native_preparation, native_outcome
  )
  VALUES (
    v_ctx.tenant_id, v_entity, 1, 'core_ledger', v_now, p_preparation, 'approved'
  );
$old$,
       $new$    tenant_id, legal_entity_id, sequence, kind, effective_from,
    replaces_sequence, replaces_effective_from, native_preparation, native_outcome
  )
  SELECT v_ctx.tenant_id, v_entity, COALESCE(b.sequence, 0) + 1, 'core_ledger', v_now,
         b.sequence, b.effective_from, p_preparation, 'approved'
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity) AS b;
$new$),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', 1,
       $old$         AND c.ended_at IS NULL
       ORDER BY c.destination_sequence DESC
       LIMIT 1
$old$,
       $new$         AND c.ended_at IS NULL
         AND c.destination_sequence = (
           SELECT b.sequence
             FROM private.outside_books_current(v_ctx.tenant_id, v_entity) AS b)
$new$),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', 2,
       $old$               'currency', t.external_currency,
               'expires_at', t.expires_at
$old$,
       $new$               'currency', t.external_currency,
               'expires_at', t.expires_at,
               'replaces_sequence', t.replaces_sequence
$new$),
      ('tenant_guard.read_accounting_connection(uuid,uuid)', 3,
       $old$               'environment', t.environment,
               'expires_at', t.expires_at,
               'companies', ($old$,
       $new$               'environment', t.environment,
               'expires_at', t.expires_at,
               'replaces_sequence', t.replaces_sequence,
               'companies', ($new$),
      ('tenant_guard.consume_accounting_connection(uuid,text,text,text,uuid)', 1,
       $old$v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$,
       $new$v_refusal := private.outside_books_refusal(
    v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence);$new$),
      ('tenant_guard.place_accounting_login(uuid,uuid,text,timestamptz,uuid)', 1,
       $old$v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$,
       $new$v_refusal := private.outside_books_refusal(
    v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence);$new$),
      ('tenant_guard.stage_accounting_connection(uuid,uuid,jsonb,text[],text,text,timestamptz,timestamptz,timestamptz,uuid)', 1,
       $old$v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$,
       $new$v_refusal := COALESCE(
    private.outside_books_refusal(v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence),
    private.outside_books_company_refusal(
      v_ctx.tenant_id, v_entity, v_attempt.provider, v_attempt.environment, ARRAY(
        SELECT c.external_id
          FROM pg_catalog.jsonb_to_recordset(p_companies) AS c(external_id TEXT))));$new$),
      ('tenant_guard.stage_accounting_connection(uuid,uuid,jsonb,text[],text,text,timestamptz,timestamptz,timestamptz,uuid)', 2,
       $old$             external_id TEXT, name TEXT, country TEXT, currency TEXT, connection_id TEXT);
$old$,
       $new$             external_id TEXT, name TEXT, country TEXT, currency TEXT, connection_id TEXT)
     WHERE private.outside_books_company_refusal(
             v_ctx.tenant_id, v_entity, v_attempt.provider, v_attempt.environment,
             ARRAY[c.external_id]) IS NULL;
$new$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid)', 1,
       $old$p_correlation_id uuid)
 RETURNS jsonb$old$,
       $new$p_correlation_id uuid, p_replaces_sequence bigint DEFAULT NULL::bigint)
 RETURNS jsonb$new$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid)', 2,
       $old$v_problem := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$,
       $new$v_problem := private.outside_books_refusal(v_ctx.tenant_id, v_entity, p_replaces_sequence);$new$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid)', 3,
       $old$    session_id, status, expires_at
  )$old$,
       $new$    session_id, status, expires_at, replaces_sequence
  )$new$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid)', 4,
       $old$'started', v_now + INTERVAL '10 minutes'
  );$old$,
       $new$'started', v_now + INTERVAL '10 minutes',
    p_replaces_sequence
  );$new$),
      ('tenant_guard.begin_accounting_connection(uuid,uuid,text,text,text[],text,uuid)', 5,
       $old$    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt,
      'provider', p_provider,
      'environment', p_environment,
      'correlation_id', p_correlation_id
    )
$old$,
       $new$    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'attempt_id', v_attempt,
      'provider', p_provider,
      'environment', p_environment,
      'replaces_sequence', p_replaces_sequence,
      'correlation_id', p_correlation_id
    ))
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 1,
       $old$p_correlation_id uuid)
 RETURNS jsonb$old$,
       $new$p_correlation_id uuid, p_first_day date DEFAULT NULL::date, p_reason text DEFAULT NULL::text)
 RETURNS jsonb$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 2,
       $old$  v_now TIMESTAMPTZ;
BEGIN
$old$,
       $new$  v_now TIMESTAMPTZ;
  v_books RECORD;
  v_reason TEXT;
  v_zone TEXT;
  v_today DATE;
BEGIN
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 3,
       $old$  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
$old$,
       $new$  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 4,
       $old$       OR v_done.connected_by <> v_ctx.actor_id THEN
$old$,
       $new$       OR v_done.connected_by <> v_ctx.actor_id
       OR NOT EXISTS (
         SELECT 1 FROM private.accounting_destinations AS d
          WHERE d.tenant_id = v_done.tenant_id
            AND d.legal_entity_id = v_done.legal_entity_id
            AND d.sequence = v_done.destination_sequence
            AND d.first_day IS NOT DISTINCT FROM p_first_day
            AND d.change_reason IS NOT DISTINCT FROM v_reason) THEN
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 5,
       $old$v_refusal := private.outside_books_refusal(v_ctx.tenant_id, v_entity);$old$,
       $new$v_refusal := private.outside_books_refusal(
    v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence);$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 6,
       $old$    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_attempt.login_sha256 IS NOT NULL THEN
$old$,
       $new$    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  IF v_attempt.replaces_sequence IS NULL
     AND (p_first_day IS NOT NULL OR v_reason IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_connection_invalid'
      USING ERRCODE = '22023';
  END IF;

  IF v_attempt.replaces_sequence IS NOT NULL THEN
    -- The first day begins by this zone, so nobody changes it before the end.
    SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
      FROM public.legal_entities AS le
     WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
       FOR SHARE;
    v_today := (pg_catalog.clock_timestamp() AT TIME ZONE v_zone)::DATE;

    -- Nothing changes here, so the same review can go on with another day or a reason.
    v_problem := CASE
      WHEN v_refusal IS NOT NULL THEN NULL
      WHEN (p_first_day >= private.books_change_earliest_day(
              v_ctx.tenant_id, v_entity, v_attempt.replaces_sequence, v_today)
            AND p_first_day <= v_today + private.books_change_days_ahead()) IS NOT TRUE
        THEN 'first_day_not_offered'
      WHEN v_reason IS NULL THEN 'reason_missing'
      WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    END;

    IF v_problem IS NOT NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
    END IF;
  END IF;

  IF v_attempt.login_sha256 IS NOT NULL THEN
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 7,
       $old$       AND c.ended_at IS NULL
       AND c.id <> ALL (v_attempt.reached_connection_ids)
$old$,
       $new$       AND c.ended_at IS NULL
       -- Who changes the books may have lost the old ones: nobody needs that login to stop.
       -- A company that no longer keeps the books of its entity holds up no other entity.
       AND c.legal_entity_id <> v_entity
       AND c.destination_sequence >= (
         SELECT b.sequence
           FROM private.outside_books_current(v_ctx.tenant_id, c.legal_entity_id) AS b)
       AND c.id <> ALL (v_attempt.reached_connection_ids)
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 8,
       $old$    v_problem := 'connected_company_unreached';
  END IF;
$old$,
       $new$    v_problem := 'connected_company_unreached';
  ELSE
    v_problem := private.outside_books_company_refusal(
      v_ctx.tenant_id, v_entity, v_attempt.provider, v_attempt.environment,
      ARRAY[COALESCE(v_attempt.external_id, v_candidate.external_id)]);
  END IF;
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 9,
       $old$    v_now := pg_catalog.clock_timestamp();
    v_connection$old$,
       $new$    SELECT b.sequence, b.effective_from INTO v_books
      FROM private.outside_books_current(v_ctx.tenant_id, v_entity) AS b;
    v_now := pg_catalog.clock_timestamp();
    v_connection$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 10,
       $old$        tenant_id, legal_entity_id, sequence, kind, effective_from
      )
      VALUES (v_ctx.tenant_id, v_entity, 1, v_attempt.provider, v_now);
$old$,
       $new$        tenant_id, legal_entity_id, sequence, kind, effective_from,
        replaces_sequence, replaces_effective_from, first_day, time_zone, change_reason
      )
      VALUES (
        v_ctx.tenant_id, v_entity, COALESCE(v_books.sequence, 0) + 1, v_attempt.provider,
        COALESCE(p_first_day::TIMESTAMP AT TIME ZONE v_zone, v_now),
        v_books.sequence, v_books.effective_from, p_first_day, v_zone, v_reason
      );
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 11,
       $old$        v_ctx.tenant_id, v_connection, v_entity, 1, v_attempt.provider, v_attempt.environment,
$old$,
       $new$        v_ctx.tenant_id, v_connection, v_entity, COALESCE(v_books.sequence, 0) + 1,
        v_attempt.provider, v_attempt.environment,
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 12,
       $old$  IF v_problem IS NULL OR v_refusal = 'books_exist' THEN
$old$,
       $new$  IF v_problem IS NULL OR v_refusal IN (
    'books_exist', 'books_changed', 'change_scheduled', 'native_books_current') THEN
$new$),
      ('tenant_guard.confirm_accounting_connection(uuid,uuid,uuid,uuid,text,text,uuid,uuid)', 13,
       $old$      'reason', v_problem,
      'command_id', p_command_id,
$old$,
       $new$      'reason', v_problem,
      'replaces_sequence', v_attempt.replaces_sequence,
      'first_day', p_first_day,
      'command_id', p_command_id,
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

DROP FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID);
DROP FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID);
DROP FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID);
REVOKE ALL ON FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID, BIGINT)
  TO authenticated;
REVOKE ALL ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT)
  TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.begin_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_scopes TEXT[],
  p_state_sha256 TEXT,
  p_correlation_id UUID,
  p_replaces_sequence BIGINT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.begin_accounting_connection(
    p_tenant_id, p_legal_entity_id, p_provider, p_environment, p_scopes, p_state_sha256,
    p_correlation_id, p_replaces_sequence
  );
$$;
REVOKE ALL ON FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID, BIGINT)
  TO authenticated;
COMMENT ON FUNCTION public.begin_accounting_connection(UUID, UUID, TEXT, TEXT, TEXT[], TEXT, UUID, BIGINT) IS
  'Starts a sign-in at an accounting provider: for the first connection of a Legal Entity, or with p_replaces_sequence for the company that is to take over from those books (AL-1047, AL-1051).';

CREATE FUNCTION public.confirm_accounting_connection(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_attempt_id UUID,
  p_candidate_id UUID,
  p_provider TEXT,
  p_environment TEXT,
  p_command_id UUID,
  p_correlation_id UUID,
  p_first_day DATE DEFAULT NULL,
  p_reason TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.confirm_accounting_connection(
    p_tenant_id, p_legal_entity_id, p_attempt_id, p_candidate_id, p_provider,
    p_environment, p_command_id, p_correlation_id, p_first_day, p_reason
  );
$$;
REVOKE ALL ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT)
  TO authenticated;
COMMENT ON FUNCTION public.confirm_accounting_connection(UUID, UUID, UUID, UUID, TEXT, TEXT, UUID, UUID, DATE, TEXT) IS
  'Confirms the company a person checked. For a change of books also the first day that belongs to it, and why (AL-1047, AL-1048, AL-1051).';

CREATE FUNCTION public.read_accounting_book_changes(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_book_changes(p_tenant_id, p_legal_entity_id);
$$;
REVOKE ALL ON FUNCTION public.read_accounting_book_changes(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_book_changes(UUID, UUID)
  TO authenticated;
COMMENT ON FUNCTION public.read_accounting_book_changes(UUID, UUID) IS
  'The books of a Legal Entity, earlier, current and planned, with the days and the gifts, changes, fees and payouts that belong to each, and whether another company can take over now (AL-1051).';

NOTIFY pgrst, 'reload schema';
COMMIT;
