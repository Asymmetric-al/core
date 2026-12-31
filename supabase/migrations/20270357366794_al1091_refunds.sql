-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, or restate the exclusions of functions this file replaces, whose callers are granted again in the same transaction. create_accounting_release is dropped and created again in the same transaction with one more argument that has a default, so the running release calls it with the arguments it knows and gets the same answer. Four checks, one unique key and one primary key are replaced in the same transaction by wider ones: every row that was allowed still is. mapping_coverage_content and mapping_coverage_sha256 may be NULL only for a release of refunds. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-1091
-- LOCK-REVIEWED: issue=AL-1091 The columns, checks and keys go on private.accounting_posting_intents, private.accounting_effect_lines, private.accounting_coverage_units, private.accounting_releases and private.accounting_entry_lines while all of them are empty: the same transaction refuses to go on when it finds an admitted gift or an entry, so nothing is scanned. No entity can have books in Asym yet, so nobody waits for the locks. The statement that names public.donations and public.stripe_connect_events only puts new text into tenant_guard.approve_native_books: it reads, changes and locks no row of either table.
-- AL-1091 for books in Asym (native fund accounting, tasks 5.1 and 6.2): a refund that the
-- payment provider confirmed, and a refund that failed afterwards, reach the books through
-- a release of their own. The release and the entry of the gift never change.
--
-- 1. A refund is a new fact and no reversal. Its cause is subsequent_economic_event. An
--    intent holds one fact: source_fact_id comes from the gift, the provider's refund and
--    whether this is the refund or its return (private.accounting_refund_fact_id), so two
--    partial refunds are two intents and the same fact twice is one. corrects_entry_id
--    keeps its meaning, the link of an entry that takes back an entry by hand, and stays
--    empty here. gift_intent_id names the intent of the gift, returns_intent_id the refund
--    that a return undoes.
-- 2. The chain can't fork. A gift has one intent. A fact has one intent
--    (accounting_posting_intents_source_key) and a refund has one return
--    (accounting_posting_intents_returns_key). Two different refunds of one gift are not a
--    fork: each takes only what still stands (point 4), worked out under the exclusive
--    books lock, and the database refuses at commit when anything of the gift would stand
--    below zero. A unique gift_intent_id would have refused the second partial refund.
-- 3. The day of a refund is the provider's, from private.gift_change_happened_at(...) of
--    the openings, in the entity's time zone. That function falls back on the time Core
--    wrote the row; private.accounting_refund_facts(...) asks it with a time that never
--    comes, so a refund whose day the provider's record doesn't hold is seen and waits
--    (refund_day_not_known). A refund's first event never changes. The event of a failure
--    doesn't either: Giving never touches a refund that failed again.
--    The accounting date comes from private.correction_policy_evaluation(...) (#1090) and
--    from nowhere else. It is asked for the day of the refund, or for the date of the
--    gift's entry (for a return: of the refund's entry) when that is later: money can't
--    go back in the books before it came in. The intent holds the real day, the day Giving
--    learned of it, the accounting date and that there is no provider posting date.
-- 4. private.accounting_gift_standing(...) is the one answer to what of a gift still
--    stands, from posted entries: per gift line and Fund as a liability, in revenue or in
--    a promise's receivable. An entry names a gift line through a coverage unit, so an
--    entry of a later slice counts as soon as it has units. A refund takes from the
--    liability, then revenue, then the receivable. When not all of it stands anywhere it
--    waits as a whole (nothing_left), no Fund is charged, and a later slice settles it.
--    That is decided before any month, so such a refund counts in no month and asks nobody
--    to choose or reopen one. A return puts back the lines of its refund, the same amounts
--    on the same lines, whatever happened since.
--    What a refund takes depends on what went before, so the changes of one gift go in in
--    the order Giving wrote them (posted_gift_entries.entry_number), whichever month a
--    person releases first. private.accounting_refund_turns(...) is the one answer to that
--    order: next is always the earliest change that fits what stands by then. A change
--    waits, and counts in no month, until all before it are released or go into the same
--    release (another_refund_first). It waits for one that needs a choice, a month or the
--    accountant. It doesn't wait for one that can't go in as things stand: no day, no
--    lines, nothing left, a return of such a refund, or a return of one that the opening
--    holds. Otherwise a real refund would wait for ever. The return of a refund with
--    nothing left has nothing to put back (refund_not_in_the_books).
--    The check at commit proves that nothing of the gift goes below zero and that the parts
--    add up. It doesn't prove the order: private.accounting_refund_turns(...) alone decides
--    that, under the exclusive lock of the books.
-- 5. Fund, missionary and restriction are those of the gift's own entry;
--    private.accounting_reduction_fund(...) is the one answer to the Fund. The reduction of
--    revenue goes to the account the rules in force name: contributions or refunds.
-- 6. A gift from before the opening has no entry. What the opening names for it as a
--    liability goes first, in the Fund the opening names; the rest reduces revenue in the
--    line's Fund. Money held for someone else that the opening doesn't name was passed on
--    before, so it waits (nothing_left). A refund dated before the opening that Giving had
--    recorded before the approval is in the opening balances and gets no release
--    (refund_in_the_opening). One recorded at the same moment or later goes to #1090's
--    rules like any late fact. The moment itself counts as later: asking once too often
--    loses nothing, and leaving a refund out would.
--    The opening can hold only a gift that Giving had posted before the approval. One that
--    Giving posted at that moment or later is in no entry and no balance, so its refund and
--    the return of it wait (gift_not_in_the_books): booked, they would take money that the
--    books never got. private.accounting_opening_covers_gift(...) is the one answer to
--    that, for the review and for the check at commit. A later slice lets a person say per
--    gift whether the opening holds it, and extends that function.
--    A row in Giving can have a time before the approval and still be written after its
--    checks, so nobody saw it. For a refund the approval rules that out: it takes its own
--    time first, then refuses while Giving holds the message of a refund that it is
--    recording (gift_changes_unfinished), and only then does it check. A message from
--    before the opening that nobody works on stops nothing, and its refund comes later than
--    the approval. A gift from before the opening that Giving is still posting meanwhile
--    counts as held by the opening although nobody saw it.
--    The return of a refund that is in the opening waits: nobody can tell from the opening
--    what it took.
--    The approval keeps the entity's tax time zone of that moment
--    (accounting_native_decisions.tax_time_zone), and private.accounting_opening_zone(...)
--    is the one answer to which zone an opening goes by. A zone that a person changes later
--    moves no refund into the opening or out of it: booked twice, or never. It still gives
--    the day of every other refund, but it carries no day over the opening either.
-- 7. A release holds gifts or refunds, never both (holds). Up to 100 refunds, one month.
--    It is made by the same command, tenant_guard.create_accounting_release(...), with the
--    same right, locks and steps. The review text of a gift release is byte for byte the
--    one it was. A release of refunds asks the mapping only for a gift from before the
--    opening, so it stores the version and no coverage of it.
-- 8. Rules version 4. Versions 2 and 3 say that the date of a refund is not covered yet,
--    and people confirmed that text, so a refund under them waits until the organization
--    confirms again. Version 4 says that the correction rules give the date and that a
--    reduction may take a liability and a receivable. A policy without choices for books
--    in Asym keeps version 2 and its exact text.
-- 9. private.accounting_gift_content(...) stays the only compiler and
--    private.post_native_entry(...) the only way to an entry. The text of an intent of a
--    refund is intent_version 3, its effect builder_version 3 and its coverage
--    builder_version 2: a gift line can be covered by several lines, each with its part.
--    The texts of a gift don't change, nor does native_entry.v4.
-- 10. A restricted gift whose money a Fund already used is still refunded. Before donor
--    restrictions have keys, private.accounting_restricted_balances(...) measures restricted
--    money per Fund so the review says how much is short and the stored text of the release
--    keeps it. 20270357366795_al3702_restrictions.sql replaces it with per-restriction
--    shortfalls (private.accounting_restriction_shortfalls(...)) and per-restriction balances
--    for the close.
--
-- 11. A removed missionary without a Fund of the books was in "Funds for your missionaries"
--    only for a gift since the opening. private.accounting_mapping_waiting(...) now counts a
--    gift from before it too while a refund of it waits, as the donor terms of point 6 do.
--
-- Not here: open disputes and their entries, corrections of a gift, fees and payouts.
-- Giving reads none of this and waits for nothing. private.native_books_can_start still
-- answers no, so no organization reaches this.
--
-- Locks. The order is the agreed one: the tenant, the assignment, accounting_intent
-- exclusive, accounting_source shared, accounting_books exclusive, accounting_policy
-- shared, accounting_mapping shared. A review takes the same ones shared. No lock of
-- Giving. Then all Funds of the release FOR KEY SHARE in the order of their IDs, as
-- 20270357366771 does for gifts. An approval of an opening asks for the refund messages that
-- Giving has claimed FOR SHARE. It never waits for one and lets go of them at once.
-- This file takes ACCESS EXCLUSIVE on the tables named above.
--
-- Until the application of this change is live, the page of the application before it can't
-- read version 4 of the rules, and shows a release of refunds as one of gifts.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- ADD COLUMN source_fact_id with SQLSTATE 42701 (duplicate_column), or earlier with 23514
-- when an admitted gift exists, and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.accounting_gift_standing(uuid,uuid,jsonb)') IS NOT NULL;
-- Down: rollback_20270357366794_al1091_refunds.sql, which refuses while an admitted gift
-- or an entry exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents, private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold gifts or entries already; widen their tables in steps instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_posting_intents
  ADD COLUMN source_fact_id UUID,
  ADD COLUMN gift_intent_id UUID,
  ADD COLUMN returns_intent_id UUID,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check
    CHECK (source_event IN ('gift_posted', 'refund', 'refund_returned')),
  ADD CONSTRAINT accounting_posting_intents_fact_check CHECK (
    CASE source_event
      WHEN 'gift_posted' THEN pg_catalog.num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0
      WHEN 'refund' THEN source_fact_id IS NOT NULL AND returns_intent_id IS NULL
      ELSE pg_catalog.num_nulls(source_fact_id, returns_intent_id) = 0
    END),
  DROP CONSTRAINT accounting_posting_intents_source_key,
  ADD CONSTRAINT accounting_posting_intents_source_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, posted_gift_id, source_event, source_fact_id),
  ADD CONSTRAINT accounting_posting_intents_returns_key UNIQUE (tenant_id, returns_intent_id),
  ADD CONSTRAINT accounting_posting_intents_gift_intent_fk
    FOREIGN KEY (tenant_id, gift_intent_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES private.accounting_posting_intents (tenant_id, id, posted_gift_id, legal_entity_id, currency)
    ON DELETE RESTRICT,
  ADD CONSTRAINT accounting_posting_intents_returns_fk
    FOREIGN KEY (tenant_id, returns_intent_id, posted_gift_id, legal_entity_id, currency)
    REFERENCES private.accounting_posting_intents (tenant_id, id, posted_gift_id, legal_entity_id, currency)
    ON DELETE RESTRICT;

-- An opening goes by the tax time zone of its approval, whatever the entity's zone is later.
-- One approved before this file takes the zone of this moment: nothing holds an older one.
ALTER TABLE private.accounting_native_decisions
  ADD COLUMN tax_time_zone TEXT,
  DISABLE TRIGGER accounting_native_decisions_no_mutate;
UPDATE private.accounting_native_decisions AS d
   SET tax_time_zone = COALESCE((
         SELECT le.tax_time_zone FROM public.legal_entities AS le
          WHERE le.tenant_id = d.tenant_id AND le.id = d.legal_entity_id), 'UTC')
 WHERE d.outcome = 'approved';
ALTER TABLE private.accounting_native_decisions
  ENABLE ALWAYS TRIGGER accounting_native_decisions_no_mutate,
  ADD CONSTRAINT accounting_native_decisions_zone_check
    CHECK ((outcome = 'approved') = (tax_time_zone IS NOT NULL));

COMMENT ON COLUMN private.accounting_native_decisions.tax_time_zone IS
  'The tax time zone of the Legal Entity at the approval. The opening goes by it for good: which change of a gift happened before the opening day. NULL for a preparation nobody approved (AL-1091).';

COMMENT ON COLUMN private.accounting_posting_intents.source_fact_id IS
  'Which refund, or return of a refund, this intent books: private.accounting_refund_fact_id of the gift, the provider''s refund and the kind of entry in Giving. NULL for a gift, which its posted_gift_id names (AL-1091).';
COMMENT ON COLUMN private.accounting_posting_intents.gift_intent_id IS
  'The intent of the gift that a refund or a return follows. NULL when the gift is from before the opening, so these books never held an entry for it (AL-1091).';
COMMENT ON COLUMN private.accounting_posting_intents.returns_intent_id IS
  'The intent of the refund that failed. Its lines are taken back exactly, once (AL-1091).';

ALTER TABLE private.accounting_effect_lines
  DROP CONSTRAINT accounting_effect_lines_missionary_check,
  ADD CONSTRAINT accounting_effect_lines_missionary_check
    CHECK (missionary_id IS NULL OR (purpose = 'gift') IS TRUE),
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check CHECK ((
    pg_catalog.num_nonnulls(debit_amount, credit_amount) = 1
    AND COALESCE(debit_amount, credit_amount) > 0
    AND CASE account_role
      WHEN 'processor_clearing' THEN
        pg_catalog.num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0
      WHEN 'conditional_gift_liability' THEN
        activity = 'contribution' AND purpose = 'gift' AND fund_id IS NOT NULL
        AND donor_restriction = 'not_applicable' AND support_condition = 'conditional'
      WHEN 'agent_gift_liability' THEN
        activity = 'held_for_others' AND purpose = 'gift' AND fund_id IS NOT NULL
        AND donor_restriction = 'not_applicable' AND support_condition = 'not_applicable'
      WHEN 'promise_receivable' THEN
        activity = 'contribution' AND purpose = 'gift' AND fund_id IS NOT NULL
        AND donor_restriction = 'not_applicable' AND support_condition = 'not_applicable'
      ELSE
        account_role IN ('contribution_income', 'refund')
        AND activity = 'contribution' AND fund_id IS NOT NULL
        AND CASE purpose
          WHEN 'gift' THEN
            donor_restriction IN ('with_donor_restrictions', 'without_donor_restrictions')
            AND support_condition = 'unconditional'
          WHEN 'fee_cover' THEN
            donor_restriction = 'without_donor_restrictions'
            AND support_condition = 'not_applicable'
        END
    END) IS TRUE);

ALTER TABLE private.accounting_entry_lines
  DROP CONSTRAINT accounting_entry_lines_missionary_check,
  ADD CONSTRAINT accounting_entry_lines_missionary_check CHECK (
    missionary_id IS NULL
    OR account_role IN ('contribution_income', 'refund', 'conditional_gift_liability',
                        'agent_gift_liability', 'promise_receivable'));

ALTER TABLE private.accounting_coverage_units
  DROP CONSTRAINT accounting_coverage_units_pkey,
  -- Not a primary key: an excluded line is covered by none.
  ADD CONSTRAINT accounting_coverage_units_line_key UNIQUE NULLS NOT DISTINCT
    (tenant_id, posting_intent_id, posted_gift_line_id, covered_by_ordinal);

CREATE INDEX accounting_coverage_units_gift_idx
  ON private.accounting_coverage_units (tenant_id, posted_gift_id);

ALTER TABLE private.accounting_releases
  ADD COLUMN holds TEXT NOT NULL DEFAULT 'gifts',
  ALTER COLUMN mapping_coverage_content DROP NOT NULL,
  ALTER COLUMN mapping_coverage_sha256 DROP NOT NULL,
  ADD CONSTRAINT accounting_releases_holds_check CHECK (
    holds IN ('gifts', 'refunds')
    AND pg_catalog.num_nonnulls(mapping_coverage_content, mapping_coverage_sha256)
        = CASE holds WHEN 'gifts' THEN 2 ELSE 0 END);

COMMENT ON COLUMN private.accounting_releases.holds IS
  'gifts, or refunds: refunds and their returns, never together with gifts. gift_count then counts the refunds and returns (AL-1091).';

CREATE FUNCTION private.accounting_refund_fact_id(
  p_posted_gift_id UUID,
  p_source_key TEXT,
  p_entry_kind TEXT
)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.md5(
           p_posted_gift_id::TEXT || '/' || pg_catalog.split_part(p_source_key, '/', 1)
             || '/' || k.event)::UUID
    FROM (VALUES
      ('refund_reversal', 'refund'),
      ('refund_reinstatement', 'refund_returned')
    ) AS k(entry_kind, event)
   WHERE k.entry_kind = p_entry_kind;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_fact_id(UUID, TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_fact_id(UUID, TEXT, TEXT)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_refund_fact_id(UUID, TEXT, TEXT) IS
  'One name for a refund, or for the return of a refund, of a gift: from the gift, the provider''s refund that begins source_key, and the kind of entry in Giving. NULL for every other kind of entry (AL-1091).';

CREATE FUNCTION private.accounting_opening_covers_gift(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_posted_gift_id
       AND g.gift_date < p_opening_date
       AND g.created_at < p_approved_at
  );
$$;
REVOKE ALL ON FUNCTION private.accounting_opening_covers_gift(UUID, UUID, DATE, TIMESTAMPTZ)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_covers_gift(UUID, UUID, DATE, TIMESTAMPTZ)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_opening_covers_gift(UUID, UUID, DATE, TIMESTAMPTZ) IS
  'Whether the opening balances could hold a gift: it is dated before the opening and Giving had posted it before the approval. The one place that answers this, for the review of refunds and for the check at commit. A refund of a gift that is neither here nor in an entry waits (AL-1091).';

CREATE FUNCTION private.accounting_opening_zone(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT d.tax_time_zone
      FROM private.accounting_native_decisions AS d
      JOIN private.accounting_native_preparations AS p
        ON p.tenant_id = d.tenant_id
       AND p.legal_entity_id = d.legal_entity_id
       AND p.preparation = d.preparation
     WHERE d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
       AND d.outcome = 'approved'
       AND p.opening_date = p_opening_date
     ORDER BY d.preparation DESC
     LIMIT 1
  ), (
    SELECT le.tax_time_zone FROM public.legal_entities AS le
     WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id
  ), 'UTC');
$$;
REVOKE ALL ON FUNCTION private.accounting_opening_zone(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

COMMENT ON FUNCTION private.accounting_opening_zone(UUID, UUID, DATE) IS
  'The tax time zone an opening goes by: the one its approval kept, or the entity''s own while nobody approved an opening on that day. Whatever asks whether something happened before the opening asks here (AL-1091).';

CREATE FUNCTION private.accounting_refund_facts_stored(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ,
  p_refund_ids UUID[],
  p_after_refund_id UUID,
  p_posted_gift_id UUID
)
RETURNS TABLE (
  refund_id UUID,
  returns_refund_id UUID,
  event TEXT,
  reference TEXT,
  posted_gift_id UUID,
  contribution_id UUID,
  gift_date DATE,
  gift_left_out TEXT,
  gift_dating_fact_id UUID,
  currency TEXT,
  amount BIGINT,
  lines JSONB,
  lines_known BOOLEAN,
  revision INTEGER,
  recorded_at TIMESTAMPTZ,
  recorded_on DATE,
  happened_on DATE,
  in_the_opening BOOLEAN,
  opening_holds BIGINT,
  place BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
SET plan_cache_mode = force_custom_plan
AS $$
DECLARE
  v_zone TEXT;
  v_opening_zone TEXT := private.accounting_opening_zone(
    p_tenant_id, p_legal_entity_id, p_opening_date);
BEGIN
  SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;

  RETURN QUERY
  WITH found AS (
    SELECT private.accounting_refund_fact_id(
             e.posted_gift_id, pg_catalog.min(e.source_key), e.entry_kind) AS id,
           e.entry_kind, e.posted_gift_id AS gift_id,
           pg_catalog.split_part(e.source_key, '/', 1) AS reference,
           pg_catalog.min(e.created_at) AS recorded_at,
           pg_catalog.min(e.effective_at) AS written_at,
           COALESCE(pg_catalog.max(e.entry_number), 0) AS last_number,
           (pg_catalog.array_agg(e.id ORDER BY e.id))[1] AS one_entry
      FROM public.posted_gift_entries AS e
     WHERE e.tenant_id = p_tenant_id
       AND e.legal_entity_id = p_legal_entity_id
       AND e.entry_kind IN ('refund_reversal', 'refund_reinstatement')
       AND (p_posted_gift_id IS NULL OR e.posted_gift_id = p_posted_gift_id)
     GROUP BY e.posted_gift_id, e.entry_kind, pg_catalog.split_part(e.source_key, '/', 1)
  ), fact AS MATERIALIZED (
    -- Within a gift the order is the one Giving wrote its changes in. A transaction that began
    -- first may have written last, so a change never stands before an earlier one of its gift.
    SELECT p.*, pg_catalog.row_number() OVER (
             ORDER BY p.placed_at, p.gift_id, p.last_number, p.recorded_at, p.id) AS place
      FROM (
        SELECT f.*, pg_catalog.max(f.recorded_at) OVER (
                 PARTITION BY f.gift_id ORDER BY f.last_number, f.recorded_at, f.id) AS placed_at
          FROM found AS f
      ) AS p
  ), judged AS MATERIALIZED (
    SELECT f.*, g.donation_id, g.gift_date AS given_on, g.currency AS gift_currency,
           g.recorded_outside_asym,
           CASE WHEN g.recorded_outside_asym THEN 'gift_recorded_outside_asym'
                WHEN b.livemode IS FALSE
                     AND (private.accounting_environment() IN ('disposable', 'shared')) IS NOT TRUE
                  THEN 'test_payment' END AS left_out,
           -- The opening holds what happened before it and was in Giving at the approval.
           -- What Core wrote down before the opening day happened before it too.
           CASE WHEN f.recorded_at >= p_approved_at THEN FALSE
                WHEN (f.written_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date THEN TRUE
                ELSE COALESCE((
                  SELECT (private.gift_change_happened_at(e) AT TIME ZONE v_opening_zone)::DATE
                           < p_opening_date
                    FROM public.posted_gift_entries AS e
                   WHERE e.tenant_id = p_tenant_id
                     AND e.posted_gift_id = f.gift_id
                     AND e.id = f.one_entry), FALSE)
           END AS held
      FROM fact AS f
      JOIN public.posted_gifts AS g
        ON g.tenant_id = p_tenant_id AND g.id = f.gift_id
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
  ), asked AS MATERIALIZED (
    SELECT f.*
      FROM judged AS f
     WHERE CASE WHEN p_refund_ids IS NOT NULL THEN f.id = ANY (p_refund_ids)
             ELSE NOT f.held
                  AND NOT f.recorded_outside_asym
                  AND NOT EXISTS (
                    SELECT 1 FROM private.accounting_posting_intents AS i
                     WHERE i.tenant_id = p_tenant_id
                       AND i.posted_gift_id = f.gift_id
                       AND i.source_fact_id = f.id)
                  AND (p_after_refund_id IS NULL OR f.place > (
                         SELECT a.place FROM fact AS a WHERE a.id = p_after_refund_id))
           END
     ORDER BY f.place
     LIMIT CASE WHEN p_posted_gift_id IS NULL THEN private.accounting_release_limit() + 1 END
  )
  SELECT a.id,
         CASE a.entry_kind WHEN 'refund_reinstatement' THEN private.accounting_refund_fact_id(
           a.gift_id, a.reference, 'refund_reversal') END,
         CASE a.entry_kind WHEN 'refund_reversal' THEN 'refund' ELSE 'refund_returned' END,
         a.reference, a.gift_id, a.donation_id, a.given_on, a.left_out, t.id, a.gift_currency,
         m.amount, m.lines, m.known AND t.id IS NOT NULL, m.revision,
         a.recorded_at, (a.recorded_at AT TIME ZONE v_zone)::DATE, d.happened_on,
         a.held, n.opening_holds, a.place
    FROM (
      SELECT pg_catalog.count(*) FILTER (
               WHERE j.held AND NOT j.recorded_outside_asym) AS opening_holds
        FROM judged AS j
    ) AS n
    LEFT JOIN asked AS a ON true
    LEFT JOIN LATERAL (
     SELECT pg_catalog.abs(pg_catalog.sum(e.amount_delta_cents))::BIGINT AS amount,
            pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'posted_gift_line_id', l.id,
                'is_fee_cover', l.is_fee_cover,
                'amount', pg_catalog.abs(e.amount_delta_cents))
              ORDER BY l.line_number) AS lines,
            pg_catalog.bool_and((
              l.id IS NOT NULL
              AND e.currency = a.gift_currency
              AND (e.amount_delta_cents < 0) = (a.entry_kind = 'refund_reversal')) IS TRUE)
              AND pg_catalog.count(DISTINCT l.id) = pg_catalog.count(*) AS known,
            COALESCE(pg_catalog.max(e.entry_number), 0) AS revision
       FROM public.posted_gift_entries AS e
       LEFT JOIN public.posted_gift_lines AS l
         ON l.tenant_id = e.tenant_id AND l.id = e.posted_gift_line_id
      WHERE e.tenant_id = p_tenant_id
        AND e.posted_gift_id = a.gift_id
        AND e.entry_kind = a.entry_kind
        AND pg_catalog.split_part(e.source_key, '/', 1) = a.reference
   ) AS m ON true
   -- The one value of a gift nobody is shown: no digest of a refund tells its worker.
   LEFT JOIN LATERAL (
     SELECT f.id FROM public.contribution_dating_facts AS f
      WHERE f.tenant_id = p_tenant_id AND f.posted_gift_id = a.gift_id
      ORDER BY f.revision
      LIMIT 1
   ) AS t ON true
   LEFT JOIN LATERAL (
     SELECT CASE WHEN pg_catalog.isfinite(
                        private.gift_change_happened_at(
                          pg_catalog.jsonb_populate_record(e, '{"effective_at": "infinity"}')))
                 THEN (
                   -- On the side of the opening where the zone of the opening sees it.
                   SELECT CASE WHEN (h.happened_at AT TIME ZONE v_opening_zone)::DATE < p_opening_date
                            THEN LEAST((h.happened_at AT TIME ZONE v_zone)::DATE, p_opening_date - 1)
                            ELSE GREATEST((h.happened_at AT TIME ZONE v_zone)::DATE, p_opening_date)
                          END
                     FROM (SELECT private.gift_change_happened_at(e) AS happened_at) AS h)
            END AS happened_on
       FROM public.posted_gift_entries AS e
      WHERE e.tenant_id = p_tenant_id
        AND e.posted_gift_id = a.gift_id
        AND e.id = a.one_entry
   ) AS d ON true
   ORDER BY a.place;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID)
  TO postgres;

COMMENT ON FUNCTION private.accounting_refund_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID) IS
  'Refunds and returns of refunds as Giving recorded them, one row each with its amount per gift line. place is the one order of all of them: within a gift the order of posted_gift_entries.entry_number, across gifts the time Giving recorded them. Given names, those; without, the next ones that no release holds, without gifts recorded outside Asym and without what the opening holds. p_posted_gift_id reads the refunds of that gift only. opening_holds says how many the opening holds, on every row, and on a row of its own when there is no refund to answer with, so that one reading answers both. happened_on is NULL when the provider''s record holds no day (AL-1091).';

CREATE FUNCTION private.accounting_refund_facts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ,
  p_refund_ids UUID[],
  p_after_refund_id UUID,
  p_posted_gift_id UUID
)
RETURNS TABLE (
  refund_id UUID,
  returns_refund_id UUID,
  event TEXT,
  reference TEXT,
  posted_gift_id UUID,
  contribution_id UUID,
  gift_date DATE,
  gift_left_out TEXT,
  gift_dating_fact_id UUID,
  currency TEXT,
  amount BIGINT,
  lines JSONB,
  lines_known BOOLEAN,
  revision INTEGER,
  recorded_at TIMESTAMPTZ,
  recorded_on DATE,
  happened_on DATE,
  in_the_opening BOOLEAN,
  opening_holds BIGINT,
  place BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT f.*
    FROM private.accounting_refund_facts_stored(
      p_tenant_id, p_legal_entity_id, p_opening_date, p_approved_at, p_refund_ids,
      p_after_refund_id, p_posted_gift_id) AS f
   ORDER BY f.place;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_refund_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[], UUID, UUID) IS
  'private.accounting_refund_facts_stored() for a command: only for the organization it entered. The checks at commit, where no command is running, ask the stored facts themselves (AL-1091).';

CREATE FUNCTION private.accounting_gift_standing(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_unposted JSONB
)
RETURNS TABLE (
  posted_gift_line_id UUID,
  stands_as TEXT,
  account_role TEXT,
  fund_id UUID,
  missionary_id UUID,
  donor_restriction TEXT,
  amount BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH gift AS (
    SELECT EXISTS (
             SELECT 1 FROM private.accounting_posting_intents AS i
              WHERE i.tenant_id = p_tenant_id
                AND i.posted_gift_id = p_posted_gift_id
                AND i.source_event = 'gift_posted') AS has_entry
  ), line AS (
    SELECT u.posted_gift_line_id, l.account_role, l.fund_id, l.missionary_id,
           l.donor_restriction, COALESCE(l.credit_amount, -l.debit_amount) AS net
      FROM private.accounting_coverage_units AS u
      JOIN private.accounting_entries AS e
        ON e.tenant_id = u.tenant_id AND e.posting_intent_id = u.posting_intent_id
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id AND l.ordinal = u.covered_by_ordinal
     WHERE u.tenant_id = p_tenant_id
       AND u.posted_gift_id = p_posted_gift_id
     UNION ALL
    SELECT n.posted_gift_line_id, n.account_role, n.fund_id, n.missionary_id,
           n.donor_restriction, n.net
      FROM pg_catalog.jsonb_to_recordset(p_unposted) AS n(
             posted_gift_id UUID, posted_gift_line_id UUID, account_role TEXT, fund_id UUID,
             missionary_id UUID, donor_restriction TEXT, net BIGINT)
     WHERE n.posted_gift_id = p_posted_gift_id
     UNION ALL
    SELECT NULL, o.account_role, o.fund_id, NULL, 'not_applicable', -o.balance
      FROM public.posted_gifts AS g
      JOIN private.accounting_entries AS e
        ON e.tenant_id = g.tenant_id
       AND e.legal_entity_id = g.legal_entity_id
       AND e.origin = 'opening'
      JOIN private.accounting_native_preparations AS p
        ON p.tenant_id = e.tenant_id
       AND p.legal_entity_id = e.legal_entity_id
       AND p.preparation = e.native_preparation
     CROSS JOIN LATERAL private.native_package_lines(p.content::JSONB -> 'answers') AS o
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_posted_gift_id
       -- The opening may name the gift or its donation, whose page shows it.
       AND o.gift_id IN (g.id, g.donation_id)
       AND o.balance <> 0
  ), sorted AS (
    SELECT l.*,
           CASE WHEN l.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
                  THEN 'liability'
                WHEN l.account_role IN ('contribution_income', 'refund') THEN 'revenue'
                WHEN l.account_role = 'promise_receivable' THEN 'promise_receivable'
           END AS stands_as,
           g.has_entry
      FROM line AS l CROSS JOIN gift AS g
  )
  SELECT CASE WHEN s.has_entry THEN s.posted_gift_line_id END,
         s.stands_as,
         CASE s.stands_as WHEN 'revenue' THEN 'contribution_income' ELSE s.account_role END,
         s.fund_id,
         CASE WHEN s.has_entry THEN s.missionary_id END,
         s.donor_restriction,
         pg_catalog.sum(s.net)::BIGINT
    FROM sorted AS s
   WHERE s.stands_as IS NOT NULL
     -- Revenue of a gift from before the opening is in the net assets of the opening, which
     -- names no gift, so only what the opening holds as a liability can be told.
     AND (s.has_entry OR s.stands_as = 'liability')
   GROUP BY 1, 2, 3, 4, 5, 6
  HAVING pg_catalog.sum(s.net) <> 0;
$$;
REVOKE ALL ON FUNCTION private.accounting_gift_standing(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_standing(UUID, UUID, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gift_standing(UUID, UUID, JSONB) IS
  'How much of a gift still stands in the books, per gift line and Fund: as a liability, in revenue, or in the receivable of a promise that its money paid. From posted entries whose coverage units name the gift, and from the liabilities the opening names for it, which belong to no one line. p_unposted adds lines of the release at hand that are not posted yet. The one place that answers this (AL-1091, #3702 task 5.1).';

CREATE FUNCTION private.accounting_reduction_fund(p_stands JSONB, p_terms JSONB)
RETURNS UUID
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(p_stands ->> 'fund_id', p_terms ->> 'fund_id')::UUID;
$$;
REVOKE ALL ON FUNCTION private.accounting_reduction_fund(JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_reduction_fund(JSONB, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_reduction_fund(JSONB, JSONB) IS
  'The one answer to which Fund a reduction of a gift uses: the Fund where its amount stands, as the gift''s own entry or the opening named it, and never the mapping of today. Only what stands nowhere in the books, of a gift from before the opening, takes the Fund of the gift line (AL-1091).';

CREATE FUNCTION private.accounting_refund_parts(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_lines JSONB,
  p_refund_role TEXT,
  p_gift_lines JSONB,
  p_unposted JSONB
)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_standing JSONB;
  v_line RECORD;
  v_part RECORD;
  v_left BIGINT;
  v_taken BIGINT;
  v_parts JSONB := '[]';
BEGIN
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.to_jsonb(s)
           ORDER BY pg_catalog.array_position(
                      ARRAY['liability', 'revenue', 'promise_receivable'], s.stands_as),
                    s.account_role COLLATE "C", s.fund_id, s.donor_restriction COLLATE "C"),
           '[]'::JSONB)
    INTO v_standing
    FROM private.accounting_gift_standing(p_tenant_id, p_posted_gift_id, p_unposted) AS s
   WHERE s.amount > 0;

  FOR v_line IN
    SELECT (n.line ->> 'posted_gift_line_id')::UUID AS posted_gift_line_id,
           (n.line ->> 'amount')::BIGINT AS amount,
           (n.line ->> 'is_fee_cover')::BOOLEAN AS is_fee_cover,
           g.line AS terms
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
      LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS g(line)
        ON g.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id'
     ORDER BY n.place
  LOOP
    v_left := v_line.amount;

    FOR v_part IN
      SELECT s.place - 1 AS at, s.stood ->> 'stands_as' AS stands_as,
             s.stood ->> 'account_role' AS account_role,
             private.accounting_reduction_fund(s.stood, v_line.terms) AS fund_id,
             s.stood ->> 'missionary_id' AS missionary_id,
             s.stood ->> 'donor_restriction' AS donor_restriction,
             (s.stood ->> 'amount')::BIGINT AS amount
        FROM pg_catalog.jsonb_array_elements(v_standing) WITH ORDINALITY AS s(stood, place)
       WHERE CASE WHEN p_gift_lines IS NULL
               THEN s.stood ->> 'posted_gift_line_id' = v_line.posted_gift_line_id::TEXT
               -- A gift toward a missionary may stand in another program Fund than the one
               -- chosen for the missionary today. Fee cover was never a liability.
               ELSE NOT v_line.is_fee_cover
                    AND (s.stood -> 'fund_id' = v_line.terms -> 'fund_id'
                         OR v_line.terms ->> 'missionary_id' IS NOT NULL)
                    -- The opening names the gift and not the line. When the terms and the
                    -- Fund of other lines fit what it holds and those of this one don't,
                    -- it is theirs.
                    AND COALESCE((
                      SELECT pg_catalog.bool_or(o.line = v_line.terms)
                        FROM pg_catalog.jsonb_array_elements(p_gift_lines) AS o(line)
                       CROSS JOIN LATERAL private.accounting_gift_line_credit(
                         (o.line ->> 'is_fee_cover')::BOOLEAN, o.line ->> 'donor_restriction',
                         o.line ->> 'support_condition', o.line ->> 'held_as') AS c
                       WHERE o.line -> 'fund_id' = s.stood -> 'fund_id'
                         AND c.account_role = s.stood ->> 'account_role'), TRUE)
             END
       ORDER BY s.place
    LOOP
      v_taken := LEAST(v_left, v_part.amount);

      IF v_taken > 0 THEN
        v_left := v_left - v_taken;
        v_standing := pg_catalog.jsonb_set(
          v_standing, ARRAY[v_part.at::TEXT, 'amount'],
          pg_catalog.to_jsonb(v_part.amount - v_taken));
        v_parts := v_parts || pg_catalog.jsonb_build_object(
          'posted_gift_line_id', v_line.posted_gift_line_id,
          'amount', v_taken,
          'account_role', CASE v_part.stands_as
            WHEN 'revenue' THEN p_refund_role ELSE v_part.account_role END,
          'activity', CASE v_part.account_role
            WHEN 'agent_gift_liability' THEN 'held_for_others' ELSE 'contribution' END,
          'purpose', CASE WHEN v_line.is_fee_cover THEN 'fee_cover' ELSE 'gift' END,
          'fund_id', v_part.fund_id,
          'missionary_id', COALESCE(v_part.missionary_id, v_line.terms ->> 'missionary_id'),
          'donor_restriction', v_part.donor_restriction,
          'support_condition', CASE
            WHEN v_part.account_role = 'conditional_gift_liability' THEN 'conditional'
            WHEN v_part.stands_as = 'revenue' AND NOT v_line.is_fee_cover THEN 'unconditional'
            ELSE 'not_applicable' END);
      END IF;
    END LOOP;

    IF v_left > 0 AND p_gift_lines IS NOT NULL
       AND v_line.terms ->> 'held_as' IS DISTINCT FROM 'agent' THEN
      v_parts := v_parts || pg_catalog.jsonb_build_object(
        'posted_gift_line_id', v_line.posted_gift_line_id,
        'amount', v_left,
        'account_role', p_refund_role,
        'activity', 'contribution',
        'purpose', CASE WHEN v_line.is_fee_cover THEN 'fee_cover' ELSE 'gift' END,
        'fund_id', private.accounting_reduction_fund(NULL, v_line.terms),
        'missionary_id', v_line.terms -> 'missionary_id',
        'donor_restriction', CASE WHEN v_line.is_fee_cover
          THEN 'without_donor_restrictions' ELSE v_line.terms ->> 'donor_restriction' END,
        'support_condition', CASE WHEN v_line.is_fee_cover
          THEN 'not_applicable' ELSE 'unconditional' END);
      v_left := 0;
    END IF;

    IF v_left > 0 THEN
      RETURN NULL;
    END IF;
  END LOOP;

  RETURN v_parts;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_parts(UUID, UUID, JSONB, TEXT, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_parts(UUID, UUID, JSONB, TEXT, JSONB, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_refund_parts(UUID, UUID, JSONB, TEXT, JSONB, JSONB) IS
  'What a refund takes: for each gift line first from its liability, then from revenue, then from the receivable of a promise, as far as each still stands. p_gift_lines is given only for a gift from before the opening: what its liabilities don''t hold reduces revenue. NULL when a part of the refund stands nowhere (AL-1091).';

CREATE FUNCTION private.accounting_restricted_balances(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_fund_ids UUID[]
)
RETURNS TABLE (fund_id UUID, balance BIGINT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT f.id, COALESCE((
           SELECT pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount))
             FROM private.accounting_entry_lines AS l
             JOIN private.accounting_entries AS e
               ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
            WHERE l.tenant_id = p_tenant_id
              AND l.fund_id = f.id
              AND l.donor_restriction = 'with_donor_restrictions'
              AND e.legal_entity_id = p_legal_entity_id
              AND e.native_preparation = p_native_preparation), 0)::BIGINT
    FROM pg_catalog.unnest(p_fund_ids) AS f(id);
$$;
REVOKE ALL ON FUNCTION private.accounting_restricted_balances(UUID, UUID, BIGINT, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_restricted_balances(UUID, UUID, BIGINT, UUID[])
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_restricted_balances(UUID, UUID, BIGINT, UUID[]) IS
  'What each Fund holds with donor restrictions in these books, from every posted entry. Below zero the Fund released more than it still has, after a refund of restricted money that was already used: a shortfall that a close has to ask for (AL-1091).';

CREATE OR REPLACE FUNCTION private.accounting_policy_content(
  p_source_family TEXT,
  p_contract_version INTEGER,
  p_choices JSONB,
  OUT content TEXT,
  OUT problem TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_contract INTEGER;
  v_refund_role TEXT;
  v_dispute_role TEXT;
  v_native BOOLEAN := pg_catalog.jsonb_exists(p_choices, 'native_books');
BEGIN
  SELECT c.contract_version
    INTO v_contract
    FROM (
      SELECT s.source_family, s.contract_version FROM private.accounting_source_contracts() AS s
      UNION ALL
      SELECT 'corrections', 1
    ) AS c
   WHERE c.source_family = p_source_family;

  IF NOT FOUND THEN
    problem := 'source_family_unknown';
    RETURN;
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
  ) THEN
    problem := 'source_family_not_covered';
    RETURN;
  ELSIF p_contract_version IS DISTINCT FROM v_contract THEN
    problem := 'contract_unsupported';
    RETURN;
  ELSIF (pg_catalog.jsonb_typeof(p_choices) = 'object') IS NOT TRUE THEN
    problem := 'choices_malformed';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_object_keys(p_choices) AS given(choice)
     WHERE (given.choice <> 'native_books' OR p_source_family = 'corrections') AND NOT EXISTS (
       SELECT 1 FROM private.accounting_policy_choices() AS k
        WHERE k.source_family = p_source_family AND k.choice = given.choice
     )
  ) THEN
    problem := 'choice_unknown';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND NOT pg_catalog.jsonb_exists(p_choices, k.choice)
  ) THEN
    problem := 'choice_missing';
    RETURN;
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_choices() AS k
     WHERE k.source_family = p_source_family
       AND (pg_catalog.jsonb_typeof(p_choices -> k.choice) = 'string'
            AND (p_choices ->> k.choice) = ANY (k.answers)) IS NOT TRUE
  ) THEN
    problem := 'choice_answer_unknown';
    RETURN;
  END IF;

  IF p_source_family = 'corrections' THEN
    content := pg_catalog.jsonb_build_object(
      'rules_version', 1,
      'source_family', p_source_family,
      'contract_version', v_contract,
      'books', 'core_ledger',
      'choices', p_choices,
      'causes', (
        SELECT pg_catalog.jsonb_object_agg(k.cause, k.settled_by)
          FROM private.correction_causes() AS k
      ),
      'also_for', pg_catalog.jsonb_build_array('late_first_booking'),
      'months', pg_catalog.jsonb_build_object(
        'open', pg_catalog.jsonb_build_object(
          'treatments', pg_catalog.jsonb_build_array('own_date'),
          'recommended', 'own_date'
        ),
        'soft_closed', pg_catalog.jsonb_build_object(
          'treatments', pg_catalog.jsonb_build_array('own_date'),
          'waits_for', 'accounting.adjust_closed_periods',
          'needs_a_reason', pg_catalog.jsonb_build_array(
            'accounting_policy_or_mapping_correction')
        ),
        'hard_closed', CASE p_choices ->> 'hard_closed_month'
          WHEN 'first_open_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month'),
            'recommended', 'first_open_month')
          WHEN 'reopen_own_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('reopen_own_month'),
            'recommended', 'reopen_own_month')
          WHEN 'either_first_open_month_suggested' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month', 'reopen_own_month'),
            'recommended', 'first_open_month')
          ELSE pg_catalog.jsonb_build_object('treatments', '[]'::JSONB)
        END,
        'before_opening', CASE p_choices ->> 'before_opening'
          WHEN 'first_open_month' THEN pg_catalog.jsonb_build_object(
            'treatments', pg_catalog.jsonb_build_array('first_open_month'),
            'recommended', 'first_open_month')
          ELSE pg_catalog.jsonb_build_object('treatments', '[]'::JSONB)
        END
      ),
      'no_treatment', 'accountant_decides',
      'first_open_month', 'first_after_the_last_closed_month',
      'date_in_first_open_month', 'first_day',
      'into_a_later_fiscal_year', 'person_decides_each_time_with_a_reason',
      'not_the_suggested_way', 'person_gives_a_reason',
      'dates_kept', pg_catalog.jsonb_build_array(
        'source_effective', 'discovery', 'accounting_effective', 'provider_posting'),
      'provider_posting_date', 'none_these_books_have_no_provider',
      'never', pg_catalog.jsonb_build_array(
        'judges_whether_an_error_is_material', 'opens_or_closes_a_month',
        'changes_what_is_released'),
      'acceptance', 'Our organization and its accountant decide how late events and corrections '
        'reach our books in Asym. We confirm these rules. Asym applies them, does not certify '
        'them, and never decides whether an error is material.'
    )::TEXT;
    RETURN;
  END IF;

  IF pg_catalog.jsonb_exists(p_choices, 'native_books') THEN
    problem := private.accounting_native_choices_problem(p_choices -> 'native_books');

    IF problem IS NOT NULL THEN
      RETURN;
    END IF;
  END IF;

  v_refund_role := CASE p_choices ->> 'refunds'
    WHEN 'separate_reduction_line' THEN 'refund' ELSE 'contribution_income' END;
  v_dispute_role := CASE p_choices ->> 'lost_disputes'
    WHEN 'separate_reduction_line' THEN 'dispute' ELSE 'contribution_income' END;

  content := (pg_catalog.jsonb_build_object(
    'rules_version', CASE WHEN v_native THEN 4 ELSE 2 END,
    'source_family', p_source_family,
    'contract_version', v_contract,
    'choices', p_choices,
    'account_roles', pg_catalog.jsonb_build_object(
      'processor_clearing', 'asset',
      'contribution_income', 'revenue',
      'conditional_gift_liability', 'liability',
      'agent_gift_liability', 'liability',
      'refund', 'reduction_of_contributions',
      'dispute', 'reduction_of_contributions'
    ),
    'events', pg_catalog.jsonb_build_object(
      'gift_posted', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'contribution_income'
      ),
      'conditional_gift', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'conditional_gift_liability'
      ),
      'gift_held_as_agent', pg_catalog.jsonb_build_object(
        'recorded_as', 'posted_gift',
        'source_date', 'gift_date_as_giving_decides',
        'accounting_date', 'source_date',
        'debit', 'processor_clearing',
        'credit', 'agent_gift_liability'
      ),
      'refund', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', CASE WHEN v_native THEN 'correction_rules' ELSE 'not_covered_yet' END,
        'debit', v_refund_role,
        'credit', 'processor_clearing'
      ),
      'refund_returned', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', CASE WHEN v_native THEN 'correction_rules' ELSE 'not_covered_yet' END,
        'undoes', 'refund'
      ),
      'dispute_lost', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reversal',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'debit', v_dispute_role,
        'credit', 'not_covered_yet'
      ),
      'dispute_won_after_loss', pg_catalog.jsonb_build_object(
        'recorded_as', 'dispute_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
        'undoes', 'dispute_lost'
      )
    ),
    'fee_cover', 'contribution_income_on_its_own_line_without_donor_restrictions',
    'reductions', pg_catalog.jsonb_build_object(
      'order', pg_catalog.jsonb_build_array('liability', 'revenue', 'promise_receivable'),
      'covered', CASE WHEN v_native
        THEN pg_catalog.jsonb_build_array('liability', 'revenue', 'promise_receivable')
        ELSE pg_catalog.jsonb_build_array('revenue') END
    ),
    'currency', 'legal_entity_currency_only',
    'kept_apart', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_array('contribution', 'exchange'),
      pg_catalog.jsonb_build_array('conditional', 'unconditional'),
      pg_catalog.jsonb_build_array('donor_restriction', 'internal_designation'),
      pg_catalog.jsonb_build_array('natural_expense', 'functional_expense')
    ),
    'donor_restriction_comes_from', 'terms_the_donor_accepted',
    'gift_with_undecided_terms', 'waits',
    'excluded', pg_catalog.jsonb_build_array('gift_recorded_outside_asym'),
    'not_covered_yet', pg_catalog.jsonb_build_array(
      'open_dispute', 'gift_correction', 'gift_void', 'gift_write_off',
      'gift_toward_missionary', 'gift_in_kind', 'gift_outside_online_processor', 'gift_in_other_currency',
      'gift_dated_before_the_books', 'gift_dated_in_a_closed_period',
      'exchange_payment', 'processor_fee', 'dispute_fee', 'payout'
    ) OPERATOR(pg_catalog.-) CASE WHEN v_native THEN 'gift_toward_missionary' ELSE '' END,
    'acceptance', CASE WHEN v_native
      THEN 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts and for our books in Asym. '
        'Asym applies the rules and does not certify them.'
      ELSE 'Our organization and its accountant decide how our books are kept. '
        'We confirm these rules for our gifts. Asym applies the rules and does not certify them.'
      END
  ) || CASE WHEN v_native
         THEN pg_catalog.jsonb_build_object(
           'gift_toward_missionary', pg_catalog.jsonb_build_object(
             'fund', 'program_fund_of_the_mapping_version',
             'line_names', 'support_assignment',
             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_policy_content(TEXT, INTEGER, JSONB)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_gift_content(
  p_facts JSONB,
  p_lines JSONB,
  OUT intent TEXT,
  OUT effect TEXT,
  OUT coverage TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_facts_known BOOLEAN;
  v_lines_known BOOLEAN;
  v_adds_up BOOLEAN;
  v_rules_agree BOOLEAN;
  v_native BOOLEAN := pg_catalog.jsonb_exists(p_facts, 'destination');
  v_first_credit INTEGER := 1;
  v_source JSONB;
  v_answers JSONB;
  v_debits JSONB;
  v_credits JSONB;
  v_units JSONB;
  v_returned BOOLEAN;
BEGIN
  IF p_facts ->> 'event' IN ('refund', 'refund_returned') THEN
    v_returned := p_facts ->> 'event' = 'refund_returned';

    SELECT pg_catalog.array_agg(f.name ORDER BY f.name COLLATE "C") = ARRAY[
             'accounting_date', 'amount', 'amount_scale', 'contract_version', 'correction_rules',
             'currency', 'destination', 'discovery_date', 'event', 'gift_dating_fact_id',
             'gift_intent_sha256',
             'legal_entity_id', 'month_state', 'not_before_date', 'occurrence_type',
             'policy_sha256', 'policy_version', 'posted_gift_id', 'readiness_revision',
             'readiness_sha256', 'refund_id', 'returns_intent_sha256', 'rules_version',
             'source_effective_date', 'source_family', 'source_revision', 'tenant_id', 'terms',
             'treatment'
           ]
           AND pg_catalog.bool_and(
             f.value <> 'null'::JSONB
             OR f.name IN ('gift_intent_sha256', 'returns_intent_sha256', 'terms'))
      INTO v_facts_known
      FROM pg_catalog.jsonb_each(p_facts) AS f(name, value);

    SELECT pg_catalog.sum((l.line ->> 'amount')::BIGINT) = (p_facts ->> 'amount')::BIGINT
           AND pg_catalog.bool_and((
             (l.line ->> 'amount')::BIGINT > 0
             AND l.line ->> 'posted_gift_line_id' IS NOT NULL
             AND l.line ->> 'fund_id' IS NOT NULL
             AND l.line ->> 'account_role' IN (
               'conditional_gift_liability', 'agent_gift_liability', 'contribution_income',
               'refund', 'promise_receivable')) IS TRUE)
      INTO v_lines_known
      FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);

    IF (v_facts_known
        AND v_lines_known
        AND p_facts ->> 'destination' = 'core_ledger'
        AND p_facts ->> 'source_family' = 'posted_contributions'
        AND v_returned = (p_facts ->> 'returns_intent_sha256' IS NOT NULL)
        AND (p_facts ->> 'gift_intent_sha256' IS NULL OR p_facts ->> 'terms' IS NULL)) IS NOT TRUE THEN
      RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
    END IF;

    SELECT pg_catalog.jsonb_agg(
             (l.line OPERATOR(pg_catalog.-) 'posted_gift_line_id') || pg_catalog.jsonb_build_object(
               'ordinal', l.place,
               'line_key', (p_facts ->> 'event') || ':' || (l.line ->> 'posted_gift_line_id')
                 || ':' || l.place,
               'side', CASE WHEN v_returned THEN 'credit' ELSE 'debit' END)
             ORDER BY l.place),
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'posted_gift_line_id', l.line -> 'posted_gift_line_id',
               'amount', l.line -> 'amount',
               'disposition', 'included',
               'exclusion_reason', NULL,
               'covered_by_ordinal', l.place)
             ORDER BY l.place),
           pg_catalog.count(*)
      INTO v_debits, v_units, v_first_credit
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(line, place);

    SELECT pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'ordinal', v_first_credit + f.place,
               'line_key', (p_facts ->> 'event') || ':' || (p_facts ->> 'posted_gift_id')
                 || ':' || f.fund_id,
               'side', CASE WHEN v_returned THEN 'debit' ELSE 'credit' END,
               'amount', f.amount,
               'account_role', 'processor_clearing',
               'activity', NULL,
               'purpose', NULL,
               'fund_id', f.fund_id,
               'missionary_id', NULL,
               'donor_restriction', NULL,
               'support_condition', NULL)
             ORDER BY f.place)
      INTO v_credits
      FROM (
        SELECT l.line ->> 'fund_id' AS fund_id,
               pg_catalog.sum((l.line ->> 'amount')::BIGINT) AS amount,
               pg_catalog.row_number() OVER (ORDER BY pg_catalog.min(l.place)) AS place
          FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS l(line, place)
         GROUP BY 1
      ) AS f;

    intent := pg_catalog.jsonb_build_object(
      'intent_version', 3,
      'tenant_id', p_facts -> 'tenant_id',
      'legal_entity_id', p_facts -> 'legal_entity_id',
      'source', pg_catalog.jsonb_build_object(
        'family', p_facts -> 'source_family',
        'contract_version', p_facts -> 'contract_version',
        'occurrence_type', p_facts -> 'occurrence_type',
        'event', p_facts -> 'event',
        'refund_id', p_facts -> 'refund_id',
        'posted_gift_id', p_facts -> 'posted_gift_id',
        'revision', p_facts -> 'source_revision',
        'input_order', 'gift_line_number'
      ),
      'cause', 'subsequent_economic_event',
      'follows', pg_catalog.jsonb_build_object(
        'gift_intent_sha256', p_facts -> 'gift_intent_sha256',
        'gift_dating_fact_id', p_facts -> 'gift_dating_fact_id',
        'returns_intent_sha256', p_facts -> 'returns_intent_sha256'
      ),
      'readiness', pg_catalog.jsonb_build_object(
        'revision', p_facts -> 'readiness_revision',
        'evidence_sha256', p_facts -> 'readiness_sha256'
      ),
      'terms', p_facts -> 'terms',
      'currency', p_facts -> 'currency',
      'amount_scale', p_facts -> 'amount_scale',
      'amount', p_facts -> 'amount',
      'dates', pg_catalog.jsonb_build_object(
        'source_effective_date', p_facts -> 'source_effective_date',
        'discovery_date', p_facts -> 'discovery_date',
        'not_before_date', p_facts -> 'not_before_date',
        'accounting_basis', 'correction_rules',
        'treatment', p_facts -> 'treatment',
        'accounting_date', p_facts -> 'accounting_date',
        'month_state', p_facts -> 'month_state',
        'provider_posting_date', NULL
      ),
      'correction_rules', p_facts -> 'correction_rules',
      'policy', pg_catalog.jsonb_build_object(
        'version', p_facts -> 'policy_version',
        'sha256', p_facts -> 'policy_sha256',
        'rules_version', p_facts -> 'rules_version'
      ),
      'corrects', NULL
    )::TEXT;

    effect := pg_catalog.jsonb_build_object(
      'builder_version', 3,
      'intent_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
      'currency', p_facts -> 'currency',
      'amount_scale', p_facts -> 'amount_scale',
      'destination', p_facts -> 'destination',
      'lines', v_debits || v_credits
    )::TEXT;

    coverage := pg_catalog.jsonb_build_object(
      'builder_version', 2,
      'intent_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
      'effect_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex'),
      'currency', p_facts -> 'currency',
      'amount', p_facts -> 'amount',
      'units', v_units
    )::TEXT;
    RETURN;
  END IF;

  SELECT pg_catalog.array_agg(f.name ORDER BY f.name COLLATE "C") = ARRAY[
           'accounting_date', 'accounting_date_basis', 'accounting_period', 'amount', 'amount_scale',
           'contract_version', 'credit_roles', 'currency', 'dating_fact_id', 'dating_fact_revision',
           'dating_fact_sha256', 'debit_role', 'delivery_basis', 'economic_event_date', 'event',
           'legal_entity_id', 'occurrence_type', 'owned_from', 'owned_until', 'policy_sha256',
           'policy_version', 'posted_gift_id', 'posting_owner', 'readiness_revision',
           'readiness_sha256', 'receipt_facts_version', 'rules_version', 'source_date_basis',
           'source_family', 'source_revision', 'tenant_id'
         ]
         AND pg_catalog.bool_and(
           f.value <> 'null'::JSONB OR f.name IN ('owned_until', 'receipt_facts_version'))
    INTO v_facts_known
    FROM pg_catalog.jsonb_each(p_facts OPERATOR(pg_catalog.-) 'destination') AS f(name, value);

  IF (v_facts_known
      AND (NOT v_native OR p_facts ->> 'destination' = 'core_ledger')
      AND p_facts ->> 'source_family' = 'posted_contributions'
      AND p_facts ->> 'occurrence_type' = 'posted_contribution'
      AND p_facts ->> 'event' = 'gift_posted'
      AND p_facts ->> 'debit_role' = 'processor_clearing'
      AND pg_catalog.jsonb_typeof(p_facts -> 'credit_roles') = 'object'
      AND pg_catalog.jsonb_typeof(p_facts -> 'amount') = 'number'
      AND pg_catalog.jsonb_typeof(p_lines) = 'array') IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.bool_and((
           (SELECT pg_catalog.array_agg(k.name ORDER BY k.name COLLATE "C")
              FROM pg_catalog.jsonb_object_keys(l.line) AS k(name)) = ARRAY[
             'amount', 'deductibility_policy', 'deductibility_source', 'donor_restriction', 'fund_id',
             'held_as', 'is_fee_cover', 'line_number', 'missionary_id', 'posted_gift_line_id',
             'support_condition', 'terms_key', 'terms_version']
           AND l.line ->> 'posted_gift_line_id' IS NOT NULL
           AND l.line ->> 'fund_id' IS NOT NULL
           AND pg_catalog.jsonb_typeof(l.line -> 'line_number') = 'number'
           AND CASE l.line -> 'is_fee_cover'
                 WHEN 'true'::JSONB THEN
                   l.line ->> 'donor_restriction' = 'not_applicable'
                   AND l.line ->> 'support_condition' IS NULL
                   AND l.line ->> 'held_as' IS NULL
                   AND l.line ->> 'deductibility_policy' = 'not_applicable'
                   AND l.line ->> 'deductibility_source' = 'fee_cover'
                   AND l.line ->> 'terms_key' IS NULL
                   AND l.line ->> 'terms_version' IS NULL
                   AND l.line ->> 'missionary_id' IS NULL
                 WHEN 'false'::JSONB THEN
                   l.line ->> 'donor_restriction' IN ('with_donor_restrictions', 'without_donor_restrictions')
                   AND l.line ->> 'support_condition' IN ('conditional', 'unconditional')
                   AND l.line ->> 'held_as' IN ('own', 'agent')
                   AND l.line ->> 'deductibility_policy' = 'fully_deductible'
                   AND l.line ->> 'deductibility_source' IN ('line', 'fund', 'legal_entity', 'tenant')
                   AND l.line ->> 'terms_key' ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'
                   AND l.line ->> 'terms_version' ~ '^[1-9][0-9]*$'
                   AND (v_native OR l.line ->> 'missionary_id' IS NULL)
               END
           AND CASE WHEN pg_catalog.jsonb_typeof(l.line -> 'amount') = 'number'
                    THEN (l.line ->> 'amount')::NUMERIC > 0
                         AND (l.line ->> 'amount')::NUMERIC % 1 = 0
               END
         ) IS TRUE)
    INTO v_lines_known
    FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);

  IF v_lines_known IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT pg_catalog.sum((l.line ->> 'amount')::NUMERIC) = (p_facts ->> 'amount')::NUMERIC
         AND pg_catalog.count(DISTINCT l.line ->> 'posted_gift_line_id') = pg_catalog.count(*)
         AND pg_catalog.count(DISTINCT (l.line ->> 'line_number')::NUMERIC) = pg_catalog.count(*)
    INTO v_adds_up
    FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);

  IF v_adds_up IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  v_debits := pg_catalog.jsonb_build_array(
    pg_catalog.jsonb_build_object(
      'ordinal', 1,
      'line_key', 'debit:' || (p_facts ->> 'posted_gift_id'),
      'side', 'debit',
      'amount', p_facts -> 'amount',
      'account_role', 'processor_clearing',
      'activity', NULL,
      'purpose', NULL,
      'fund_id', NULL,
      'donor_restriction', NULL,
      'support_condition', NULL)
  );

  IF v_native THEN
    SELECT pg_catalog.count(*),
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'ordinal', f.ordinal,
               'line_key', 'debit:' || (p_facts ->> 'posted_gift_id') || ':' || f.fund_id,
               'side', 'debit',
               'amount', f.amount,
               'account_role', 'processor_clearing',
               'activity', NULL,
               'purpose', NULL,
               'fund_id', f.fund_id,
               'missionary_id', NULL,
               'donor_restriction', NULL,
               'support_condition', NULL)
             ORDER BY f.ordinal)
      INTO v_first_credit, v_debits
      FROM (
        SELECT l.line ->> 'fund_id' AS fund_id,
               pg_catalog.sum((l.line ->> 'amount')::BIGINT) AS amount,
               pg_catalog.row_number() OVER (
                 ORDER BY pg_catalog.min((l.line ->> 'line_number')::NUMERIC)) AS ordinal
          FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line)
         GROUP BY 1
      ) AS f;
  END IF;

  SELECT pg_catalog.jsonb_agg(o.line ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', o.line -> 'posted_gift_line_id',
             'deductibility_policy', o.line -> 'deductibility_policy',
             'deductibility_source', o.line -> 'deductibility_source',
             'terms_key', o.line -> 'terms_key',
             'terms_version', o.line -> 'terms_version')
           ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', o.ordinal,
             'line_key', 'credit:' || (o.line ->> 'posted_gift_line_id'),
             'side', 'credit',
             'amount', o.line -> 'amount',
             'account_role', o.account_role,
             'activity', o.activity,
             'purpose', CASE WHEN o.is_fee THEN 'fee_cover' ELSE 'gift' END,
             'fund_id', o.line -> 'fund_id',
             'donor_restriction', o.donor_restriction,
             'support_condition', o.support_condition)
           || CASE WHEN v_native
                THEN pg_catalog.jsonb_build_object('missionary_id', o.line -> 'missionary_id')
                ELSE '{}'::JSONB END
           ORDER BY o.ordinal),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', o.line -> 'posted_gift_line_id',
             'amount', o.line -> 'amount',
             'disposition', 'included',
             'exclusion_reason', NULL,
             'covered_by_ordinal', o.ordinal)
           ORDER BY o.ordinal),
         pg_catalog.bool_and((p_facts -> 'credit_roles' ->> o.event = o.account_role) IS TRUE)
    INTO v_source, v_answers, v_credits, v_units, v_rules_agree
    FROM (
      SELECT l.line,
             (l.line ->> 'is_fee_cover')::BOOLEAN AS is_fee,
             c.event, c.account_role, c.activity, c.donor_restriction, c.support_condition,
             v_first_credit + pg_catalog.row_number() OVER (ORDER BY (l.line ->> 'line_number')::NUMERIC) AS ordinal
        FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line),
             LATERAL private.accounting_gift_line_credit(
               (l.line ->> 'is_fee_cover')::BOOLEAN, l.line ->> 'donor_restriction',
               l.line ->> 'support_condition', l.line ->> 'held_as') AS c
    ) AS o;

  IF v_rules_agree IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_gift_content_invalid' USING ERRCODE = '22023';
  END IF;

  intent := pg_catalog.jsonb_build_object(
    'intent_version', 2,
    'tenant_id', p_facts -> 'tenant_id',
    'legal_entity_id', p_facts -> 'legal_entity_id',
    'source', pg_catalog.jsonb_build_object(
      'family', p_facts -> 'source_family',
      'contract_version', p_facts -> 'contract_version',
      'occurrence_type', p_facts -> 'occurrence_type',
      'event', p_facts -> 'event',
      'posted_gift_id', p_facts -> 'posted_gift_id',
      'revision', p_facts -> 'source_revision',
      'lines_sha256', pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(v_source::TEXT, 'UTF8')), 'hex'),
      'input_order', 'gift_line_number'
    ),
    'eligibility', pg_catalog.jsonb_build_object(
      'source', pg_catalog.jsonb_build_object(
        'status', 'ready',
        'readiness_revision', p_facts -> 'readiness_revision',
        'evidence_sha256', p_facts -> 'readiness_sha256'
      ),
      'dating_fact', pg_catalog.jsonb_build_object(
        'id', p_facts -> 'dating_fact_id',
        'revision', p_facts -> 'dating_fact_revision',
        'sha256', p_facts -> 'dating_fact_sha256'
      ),
      'receipt_facts_version', p_facts -> 'receipt_facts_version',
      'lines', v_answers
    ),
    'economic_purpose', 'contribution',
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'amount', p_facts -> 'amount',
    'dates', pg_catalog.jsonb_build_object(
      'source_basis', p_facts -> 'source_date_basis',
      'delivery_basis', p_facts -> 'delivery_basis',
      'economic_event_date', p_facts -> 'economic_event_date',
      'accounting_basis', p_facts -> 'accounting_date_basis',
      'accounting_date', p_facts -> 'accounting_date',
      'accounting_period', p_facts -> 'accounting_period'
    ),
    'policy', pg_catalog.jsonb_build_object(
      'version', p_facts -> 'policy_version',
      'sha256', p_facts -> 'policy_sha256',
      'rules_version', p_facts -> 'rules_version'
    ),
    'posting_owner', pg_catalog.jsonb_build_object(
      'owner', p_facts -> 'posting_owner',
      'from', p_facts -> 'owned_from',
      'until', p_facts -> 'owned_until'
    ),
    'corrects', NULL
  )::TEXT;

  effect := (pg_catalog.jsonb_build_object(
    'builder_version', CASE WHEN v_native THEN 2 ELSE 1 END,
    'intent_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
    'currency', p_facts -> 'currency',
    'amount_scale', p_facts -> 'amount_scale',
    'lines', v_debits || v_credits
  ) || CASE WHEN v_native
         THEN pg_catalog.jsonb_build_object('destination', p_facts -> 'destination')
         ELSE '{}'::JSONB END)::TEXT;

  coverage := pg_catalog.jsonb_build_object(
    'builder_version', 1,
    'intent_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(intent, 'UTF8')), 'hex'),
    'effect_sha256', pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(effect, 'UTF8')), 'hex'),
    'currency', p_facts -> 'currency',
    'amount', p_facts -> 'amount',
    'units', v_units
  )::TEXT;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_gift_content(JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_content(JSONB, JSONB)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_gift_admission(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_id UUID,
  OUT outcome TEXT,
  OUT reason TEXT,
  OUT policy_status TEXT,
  OUT kind TEXT,
  OUT revision INTEGER,
  OUT facts JSONB,
  OUT lines JSONB,
  OUT policy_version BIGINT,
  OUT policy_sha256 TEXT,
  OUT intent TEXT,
  OUT effect TEXT,
  OUT coverage TEXT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_source_status TEXT;
  v_policy RECORD;
  v_evidence RECORD;
  v_rule JSONB;
  v_books_state TEXT;
  v_not_covered TEXT;
  v_agent BOOLEAN;
  v_toward_missionary BOOLEAN;
BEGIN
  v_source_status := private.accounting_source_admission(
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'posted_contribution');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_mapping:' || p_tenant_id::TEXT, 0)
  );

  SELECT k.kind, k.revision, k.facts, k.lines
    INTO kind, revision, facts, lines
    FROM private.accounting_gift_kind(p_tenant_id, p_posted_gift_id) AS k;

  IF kind IS NULL OR facts ->> 'legal_entity_id' <> p_legal_entity_id::TEXT THEN
    outcome := 'not_found';
    kind := NULL;
    revision := NULL;
    facts := NULL;
    lines := NULL;
    RETURN;
  END IF;

  SELECT a.status, a.policy_version, a.content_sha256, a.content
    INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, kind) AS a;

  policy_status := v_policy.status;

  IF v_source_status <> 'ready' THEN
    outcome := 'source_not_ready';
    reason := v_source_status;
    RETURN;
  ELSIF v_policy.status = 'event_excluded' THEN
    outcome := 'excluded';
    reason := kind;
    RETURN;
  ELSIF kind <> 'gift_posted' THEN
    outcome := 'waits';
    reason := kind;
    RETURN;
  ELSIF v_policy.status <> 'confirmed' THEN
    outcome := 'policy_not_ready';
    reason := v_policy.status;
    RETURN;
  END IF;

  v_rule := v_policy.content -> 'events' -> 'gift_posted';

  IF ((v_policy.content ->> 'rules_version') IN ('1', '2', '3', '4')
      AND v_rule ->> 'source_date' = 'gift_date_as_giving_decides'
      AND v_rule ->> 'accounting_date' = 'source_date') IS NOT TRUE THEN
    outcome := 'policy_not_ready';
    reason := 'rules_unsupported';
    RETURN;
  END IF;

  SELECT b.state INTO v_books_state
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;

  SELECT pg_catalog.min(c.event) FILTER (
           WHERE NOT pg_catalog.jsonb_exists(v_policy.content -> 'events', c.event)),
         pg_catalog.bool_or(c.event = 'gift_held_as_agent'),
         pg_catalog.bool_or(l.line ->> 'missionary_id' IS NOT NULL)
    INTO v_not_covered, v_agent, v_toward_missionary
    FROM pg_catalog.jsonb_array_elements(lines) AS l(line),
         LATERAL private.accounting_gift_line_credit(
           (l.line ->> 'is_fee_cover')::BOOLEAN, l.line ->> 'donor_restriction',
           l.line ->> 'support_condition', l.line ->> 'held_as') AS c;

  IF v_not_covered IS NOT NULL THEN
    policy_status := 'event_not_covered';
  ELSIF v_agent AND v_books_state = 'native'
     AND 'gifts_held_as_agent' = ANY (private.native_policy_undecided(v_policy.content)) THEN
    v_not_covered := 'agent_choice_not_decided';
  ELSIF v_toward_missionary
     AND 'donor_preference' = ANY (private.native_policy_undecided(v_policy.content)) THEN
    v_not_covered := 'preference_choice_not_decided';
  END IF;

  IF v_not_covered IS NOT NULL THEN
    outcome := 'waits';
    reason := v_not_covered;
    RETURN;
  END IF;

  SELECT e.revision, e.evidence_sha256
    INTO v_evidence
    FROM private.accounting_source_evidence(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

  SELECT c.intent, c.effect, c.coverage
    INTO intent, effect, coverage
    FROM private.accounting_gift_content(
      facts || pg_catalog.jsonb_build_object(
        'source_family', 'posted_contributions',
        'contract_version', 1,
        'occurrence_type', 'posted_contribution',
        'event', 'gift_posted',
        'source_date_basis', v_rule -> 'source_date',
        'accounting_date_basis', v_rule -> 'accounting_date',
        'policy_version', v_policy.policy_version,
        'policy_sha256', v_policy.content_sha256,
        'rules_version', v_policy.content -> 'rules_version',
        'debit_role', v_rule -> 'debit',
        'credit_roles', (
          SELECT pg_catalog.jsonb_object_agg(r.event, r.rule -> 'credit')
            FROM pg_catalog.jsonb_each(v_policy.content -> 'events') AS r(event, rule)
           WHERE r.event IN ('gift_posted', 'conditional_gift', 'gift_held_as_agent')),
        'readiness_revision', v_evidence.revision,
        'readiness_sha256', v_evidence.evidence_sha256
      ) || CASE WHEN v_books_state = 'native'
             THEN pg_catalog.jsonb_build_object('destination', 'core_ledger')
             ELSE '{}'::JSONB END,
      lines) AS c;

  outcome := 'ready';
  policy_version := v_policy.policy_version;
  policy_sha256 := v_policy.content_sha256;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_admission(UUID, UUID, UUID)
  TO tenant_guard;

CREATE FUNCTION private.accounting_refund_choices_valid(p_refunds JSONB)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN pg_catalog.jsonb_typeof(p_refunds) = 'array' THEN COALESCE((
    SELECT pg_catalog.bool_and((
             pg_catalog.jsonb_typeof(r.refund) = 'object'
             AND pg_catalog.pg_input_is_valid(r.refund ->> 'refund_id', 'uuid')
             AND pg_catalog.jsonb_typeof(COALESCE(r.refund -> 'treatment', 'null'::JSONB))
               IN ('string', 'null')) IS TRUE)
           AND pg_catalog.count(DISTINCT pg_catalog.lower(r.refund ->> 'refund_id'))
             = pg_catalog.count(*)
      FROM pg_catalog.jsonb_array_elements(p_refunds) AS r(refund)), TRUE) ELSE FALSE END;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_choices_valid(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_choices_valid(JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_refund_choices_valid(JSONB) IS
  'Whether a list names each refund once, by its ID, with the treatment a person chose or none (AL-1091).';

CREATE FUNCTION private.accounting_funds_named(p_tenant_id UUID, p_amounts JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE(pg_catalog.jsonb_agg(
           a.amount || pg_catalog.jsonb_build_object('fund_name', (
             SELECT f.name FROM public.funds AS f
              WHERE f.tenant_id = p_tenant_id
                AND f.id = (a.amount ->> 'fund_id')::UUID
                AND f.missionary_id IS NULL
                AND f.fund_kind <> 'missionary'))
           ORDER BY a.place), '[]'::JSONB)
    FROM pg_catalog.jsonb_array_elements(p_amounts) WITH ORDINALITY AS a(amount, place);
$$;
REVOKE ALL ON FUNCTION private.accounting_funds_named(UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_funds_named(UUID, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_funds_named(UUID, JSONB) IS
  'Amounts per Fund with the name of each Fund, without the name of a Fund that serves one worker (AL-1091).';

CREATE FUNCTION private.accounting_refund_totals(p_review JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'refunded', pg_catalog.jsonb_build_object(
             'refunds', pg_catalog.count(*) FILTER (WHERE r.refund ->> 'event' = 'refund'),
             'amount', p_review #> '{totals,refunded}'),
           'returned', pg_catalog.jsonb_build_object(
             'refunds', pg_catalog.count(*) FILTER (WHERE r.refund ->> 'event' = 'refund_returned'),
             'amount', p_review #> '{totals,returned}'))
    FROM pg_catalog.jsonb_array_elements(p_review -> 'refunds') AS r(refund)
  HAVING p_review ->> 'holds' = 'refunds';
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_totals(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_totals(JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_refund_totals(JSONB) IS
  'From the stored review of a release of refunds: how many refunds and how much went out, and how many failed refunds and how much came back. Never one sum of both. NULL for a release of gifts (AL-1091).';
CREATE FUNCTION private.accounting_effect_parts(p_tenant_id UUID, p_posting_intent_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', u.posted_gift_line_id,
             'amount', u.amount,
             'account_role', l.account_role,
             'activity', l.activity,
             'purpose', l.purpose,
             'fund_id', l.fund_id,
             'missionary_id', l.missionary_id,
             'donor_restriction', l.donor_restriction,
             'support_condition', l.support_condition)
           ORDER BY l.ordinal)
    FROM private.accounting_coverage_units AS u
    JOIN private.accounting_effect_lines AS l
      ON l.tenant_id = u.tenant_id
     AND l.posting_intent_id = u.posting_intent_id
     AND l.ordinal = u.covered_by_ordinal
   WHERE u.tenant_id = p_tenant_id
     AND u.posting_intent_id = p_posting_intent_id;
$$;
REVOKE ALL ON FUNCTION private.accounting_effect_parts(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_effect_parts(UUID, UUID)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_effect_parts(UUID, UUID) IS
  'What a stored refund took, line by line and in its order, without the side. Its return gives back exactly this (AL-1091).';

CREATE FUNCTION private.accounting_refund_turns(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_opening_date DATE,
  p_approved_at TIMESTAMPTZ,
  p_posted_gift_id UUID,
  p_refund_role TEXT,
  p_gift_lines JSONB,
  p_undecided BOOLEAN
)
RETURNS TABLE (
  turn INTEGER,
  refund_id UUID,
  parts JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_open JSONB;
  v_change JSONB;
  v_at INTEGER := 0;
  v_given JSONB := '{}';
  v_unposted JSONB := '[]';
BEGIN
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'refund_id', f.refund_id,
             'event', f.event,
             'lines', f.lines,
             'returns_refund_id', f.returns_refund_id,
             'returns_intent_id', i.id)
           ORDER BY f.place), '[]'::JSONB)
    INTO v_open
    FROM private.accounting_refund_facts(
           p_tenant_id, p_legal_entity_id, p_opening_date, p_approved_at, NULL, NULL,
           p_posted_gift_id) AS f
    LEFT JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = p_tenant_id
     AND i.posted_gift_id = f.posted_gift_id
     AND i.source_event = 'refund'
     AND i.source_fact_id = f.returns_refund_id
   WHERE f.happened_on IS NOT NULL
     AND f.lines_known;

  turn := 0;

  WHILE v_at < pg_catalog.jsonb_array_length(v_open) LOOP
    v_change := v_open -> v_at;
    v_at := v_at + 1;
    refund_id := (v_change ->> 'refund_id')::UUID;
    CONTINUE WHEN v_given -> refund_id::TEXT IS NOT NULL;

    parts := CASE
      WHEN v_change ->> 'event' = 'refund' AND p_undecided THEN '[]'::JSONB
      WHEN v_change ->> 'event' = 'refund' THEN private.accounting_refund_parts(
        p_tenant_id, p_posted_gift_id, v_change -> 'lines', p_refund_role, p_gift_lines,
        v_unposted)
      WHEN v_change ->> 'returns_intent_id' IS NOT NULL THEN private.accounting_effect_parts(
        p_tenant_id, (v_change ->> 'returns_intent_id')::UUID)
      ELSE v_given -> (v_change ->> 'returns_refund_id') END;
    CONTINUE WHEN parts IS NULL;

    turn := turn + 1;
    RETURN NEXT;
    v_given := v_given || pg_catalog.jsonb_build_object(refund_id, parts);

    SELECT v_unposted || COALESCE(pg_catalog.jsonb_agg(
             p.part || pg_catalog.jsonb_build_object(
               'posted_gift_id', p_posted_gift_id,
               'net', CASE WHEN v_change ->> 'event' = 'refund' THEN -1 ELSE 1 END
                        * (p.part ->> 'amount')::BIGINT)), '[]'::JSONB)
      INTO v_unposted
      FROM pg_catalog.jsonb_array_elements(parts) AS p(part);

    -- Only a return makes room, so only then can one that was passed over fit after all.
    IF v_change ->> 'event' = 'refund_returned' THEN
      v_at := 0;
    END IF;
  END LOOP;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_turns(UUID, UUID, DATE, TIMESTAMPTZ, UUID, TEXT, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_turns(UUID, UUID, DATE, TIMESTAMPTZ, UUID, TEXT, JSONB, BOOLEAN)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_refund_turns(UUID, UUID, DATE, TIMESTAMPTZ, UUID, TEXT, JSONB, BOOLEAN) IS
  'The order in which the refunds and returns of one gift that no release holds yet go into the books, and what each takes or puts back in its turn. The next is always the earliest in Giving''s order that fits what stands by then, so whatever was released already, the rest of the order is the same. One that never gets a turn is not in the answer: its day or lines are not known, too little of the gift stands, or it returns a refund that is not in the books. p_undecided says that a choice of the accountant is open that decides where refunds go: then each gets its turn without parts (AL-1091).';

CREATE FUNCTION private.accounting_refund_candidate(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_person tenant_guard.command_context,
  p_period_start DATE,
  p_after_refund_id UUID,
  p_refunds JSONB,
  p_only_these BOOLEAN,
  p_reason TEXT,
  OUT blocks JSONB,
  OUT refunds JSONB,
  OUT recorded JSONB,
  OUT shortfalls JSONB,
  OUT content TEXT,
  OUT content_sha256 TEXT,
  OUT policy_version BIGINT,
  OUT policy_sha256 TEXT,
  OUT correction_version BIGINT,
  OUT mapping_version BIGINT,
  OUT native_preparation BIGINT,
  OUT opening_date DATE,
  OUT approved_at TIMESTAMPTZ,
  OUT in_the_opening BIGINT,
  OUT period_start DATE,
  OUT period_state TEXT,
  OUT months JSONB,
  OUT intents JSONB,
  OUT stopped_by TEXT,
  OUT next_after UUID
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_source_status TEXT;
  v_evidence RECORD;
  v_policy RECORD;
  v_rules_problem TEXT;
  v_mapping private.accounting_mapping_versions;
  v_refund_role TEXT;
  v_undecided TEXT[];
  v_fact RECORD;
  v_place INTEGER := 0;
  v_line_total INTEGER := 0;
  v_state TEXT;
  v_reason TEXT;
  v_gift RECORD;
  v_refund RECORD;
  v_kind TEXT;
  v_gift_lines JSONB;
  v_not_before DATE;
  v_answer JSONB;
  v_corrections JSONB;
  v_gifts JSONB := '{}';
  v_known JSONB;
  v_turn JSONB;
  v_first UUID;
  v_first_month DATE;
  v_items JSONB := '[]';
  v_item JSONB;
  v_parts JSONB;
  v_compiled RECORD;
  v_unposted JSONB := '[]';
  v_role TEXT;
  v_account RECORD;
  v_accounts JSONB := '[]';
  v_sides JSONB;
  v_totals JSONB;
BEGIN
  blocks := '[]';
  refunds := '[]';
  intents := '[]';
  recorded := '[]';
  shortfalls := '[]';
  months := '[]';

  v_source_status := private.accounting_source_admission(
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'posted_contribution');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'refund');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_mapping:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_mapping
    FROM private.accounting_mapping_in_force(
      p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions');

  SELECT p.preparation, p.opening_date, d.decided_at
    INTO native_preparation, opening_date, approved_at
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = b.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
     AND d.outcome = 'approved'
   WHERE b.state = 'native';

  policy_version := v_policy.policy_version;
  policy_sha256 := v_policy.content_sha256;
  mapping_version := v_mapping.version;
  v_refund_role := v_policy.content #>> '{events,refund,debit}';
  v_undecided := private.native_policy_undecided(v_policy.content);
  v_rules_problem := CASE
    WHEN v_policy.status <> 'confirmed' THEN v_policy.status
    WHEN (v_policy.content -> 'rules_version' = '4'::JSONB
          AND v_policy.content #>> '{events,refund,accounting_date}' = 'correction_rules'
          AND v_policy.content #>> '{events,refund_returned,accounting_date}' = 'correction_rules'
          AND v_refund_role IN ('contribution_income', 'refund')) IS NOT TRUE THEN 'rules_unsupported'
  END;

  IF v_source_status <> 'ready' THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'source', 'reason', v_source_status);
  END IF;

  IF native_preparation IS NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'period', 'reason', 'books_not_native');
    RETURN;
  END IF;

  IF v_rules_problem IS NOT NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'policy', 'reason', v_rules_problem);
  END IF;

  IF v_mapping.version IS NULL THEN
    blocks := blocks || pg_catalog.jsonb_build_object(
      'cause', 'mapping', 'reason', 'mapping_missing');
  END IF;

  FOR v_fact IN
    SELECT f.*, c.treatment
      FROM private.accounting_refund_facts(
             p_tenant_id, p_legal_entity_id, opening_date, approved_at,
             CASE WHEN p_only_these THEN ARRAY(
               SELECT n.refund_id
                 FROM pg_catalog.jsonb_to_recordset(p_refunds) AS n(refund_id UUID)) END,
             p_after_refund_id, NULL) AS f
      LEFT JOIN pg_catalog.jsonb_to_recordset(p_refunds) AS c(refund_id UUID, treatment TEXT)
        ON c.refund_id = f.refund_id
     ORDER BY f.place
  LOOP
    in_the_opening := v_fact.opening_holds;
    CONTINUE WHEN v_fact.refund_id IS NULL;

    v_place := v_place + 1;
    v_line_total := v_line_total + pg_catalog.jsonb_array_length(v_fact.lines);
    stopped_by := CASE
      WHEN v_place > private.accounting_release_limit() THEN 'refunds'
      WHEN v_place > 1 AND v_line_total > 200 THEN 'lines' END;
    EXIT WHEN stopped_by IS NOT NULL;

    next_after := v_fact.refund_id;
    v_state := NULL;
    v_reason := NULL;
    v_answer := '{}';
    v_known := NULL;
    v_turn := NULL;
    v_first := NULL;
    v_first_month := NULL;

    SELECT i.id, i.intent_sha256, e.id AS entry_id, e.entry_date
      INTO v_gift
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
     WHERE i.tenant_id = p_tenant_id
       AND i.posted_gift_id = v_fact.posted_gift_id
       AND i.source_event = 'gift_posted';

    SELECT i.id, i.intent_sha256, e.entry_date
      INTO v_refund
      FROM private.accounting_posting_intents AS i
      JOIN private.accounting_entries AS e
        ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
     WHERE i.tenant_id = p_tenant_id
       AND i.posted_gift_id = v_fact.posted_gift_id
       AND i.source_event = 'refund'
       AND i.source_fact_id = v_fact.returns_refund_id;

    IF EXISTS (
      SELECT 1 FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = p_tenant_id
         AND i.posted_gift_id = v_fact.posted_gift_id
         AND i.source_fact_id = v_fact.refund_id
    ) THEN
      v_state := 'released';
    ELSIF v_fact.gift_left_out IS NOT NULL THEN
      v_state := 'excluded';
      v_reason := v_fact.gift_left_out;
    ELSIF v_fact.in_the_opening THEN
      v_state := 'excluded';
      v_reason := 'refund_in_the_opening';
    ELSIF v_fact.happened_on IS NULL THEN
      v_reason := 'refund_day_not_known';
    ELSIF v_fact.lines_known IS NOT TRUE THEN
      v_reason := 'refund_lines_not_known';
    ELSIF v_gift.id IS NULL AND v_fact.gift_date >= opening_date THEN
      v_reason := 'gift_not_released';
    ELSIF v_gift.id IS NULL AND NOT private.accounting_opening_covers_gift(
            p_tenant_id, v_fact.posted_gift_id, opening_date, approved_at) THEN
      v_reason := 'gift_not_in_the_books';
    ELSE
      v_known := v_gifts -> v_fact.posted_gift_id::TEXT;
    END IF;

    -- The order of a gift's changes is one for all of them, so it is worked out once.
    IF v_state IS NULL AND v_reason IS NULL AND v_known IS NULL THEN
      v_kind := NULL;
      v_gift_lines := NULL;

      IF v_gift.id IS NULL THEN
        SELECT k.kind, k.lines INTO v_kind, v_gift_lines
          FROM private.accounting_gift_kind(p_tenant_id, v_fact.posted_gift_id) AS k;

        v_kind := CASE
          WHEN v_kind <> 'gift_dated_before_the_books' THEN v_kind
          WHEN 'gifts_held_as_agent' = ANY (v_undecided)
               AND v_gift_lines @> '[{"held_as": "agent"}]' THEN 'agent_choice_not_decided'
          WHEN 'donor_preference' = ANY (v_undecided) AND EXISTS (
            SELECT 1 FROM pg_catalog.jsonb_array_elements(v_gift_lines) AS l(line)
             WHERE l.line ->> 'missionary_id' IS NOT NULL) THEN 'preference_choice_not_decided'
        END;
      END IF;

      SELECT pg_catalog.jsonb_build_object(
               'waits_for', v_kind,
               'lines', v_gift_lines,
               'turns', COALESCE(
                 pg_catalog.jsonb_agg(pg_catalog.to_jsonb(t) ORDER BY t.turn), '[]'::JSONB))
        INTO v_known
        FROM private.accounting_refund_turns(
               p_tenant_id, p_legal_entity_id, opening_date, approved_at, v_fact.posted_gift_id,
               v_refund_role, v_gift_lines, v_kind IS NOT NULL) AS t;

      v_gifts := v_gifts || pg_catalog.jsonb_build_object(v_fact.posted_gift_id, v_known);
    END IF;

    -- What of the gift still stands, and what goes before, is asked before any month is: a
    -- refund that fits nowhere counts in no month and asks nobody for one.
    IF v_state IS NULL AND v_reason IS NULL THEN
      SELECT t.turn INTO v_turn
        FROM pg_catalog.jsonb_array_elements(v_known -> 'turns') AS t(turn)
       WHERE t.turn ->> 'refund_id' = v_fact.refund_id::TEXT;

      SELECT (t.turn ->> 'refund_id')::UUID INTO v_first
        FROM pg_catalog.jsonb_array_elements(v_known -> 'turns') AS t(turn)
       WHERE (t.turn ->> 'turn')::INTEGER = (v_turn ->> 'turn')::INTEGER - 1;

      -- One that is ready has all before it in its own month, so the one before is enough.
      SELECT pg_catalog.date_trunc(
               'month', (i.item #>> '{shown,accounting_date}')::TIMESTAMP)::DATE
        INTO v_first_month
        FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
       WHERE i.item #>> '{shown,refund_id}' = v_first::TEXT
         AND i.item #>> '{shown,state}' = 'ready';

      IF v_fact.event = 'refund_returned' AND v_refund.id IS NULL THEN
        SELECT CASE WHEN r.in_the_opening THEN 'returned_after_the_opening'
                    WHEN r.happened_on IS NOT NULL AND r.lines_known AND v_turn IS NULL
                      THEN 'refund_not_in_the_books'
                    ELSE 'refund_not_released' END
          INTO v_reason
          FROM private.accounting_refund_facts(
            p_tenant_id, p_legal_entity_id, opening_date, approved_at,
            ARRAY[v_fact.returns_refund_id], NULL, v_fact.posted_gift_id) AS r;
        v_reason := COALESCE(v_reason, 'refund_not_released');
      ELSIF v_fact.event = 'refund' AND v_known ->> 'waits_for' IS NOT NULL THEN
        v_reason := v_known ->> 'waits_for';
      ELSIF v_turn IS NULL THEN
        v_reason := 'nothing_left';
      ELSIF v_first IS NOT NULL AND v_first_month IS NULL THEN
        v_reason := 'another_refund_first';
      END IF;
    END IF;

    IF v_state IS NULL AND v_reason IS NULL THEN
      v_not_before := GREATEST(v_fact.happened_on, v_gift.entry_date, v_refund.entry_date);

      -- What the reviewer chose may have stopped being a choice: then it is asked anew.
      FOR v_role IN
        SELECT t.treatment
          FROM (VALUES (1, v_fact.treatment), (2, NULL)) AS t(place, treatment)
         ORDER BY t.place
      LOOP
        v_answer := private.correction_policy_evaluation(
          p_tenant_id, p_legal_entity_id, 'correction', 'subsequent_economic_event',
          v_not_before, GREATEST(v_fact.recorded_on, v_not_before), NULL, NULL, v_role,
          COALESCE(p_reason, 'asked in a review'), p_person);
        EXIT WHEN v_answer ->> 'because' IS DISTINCT FROM 'treatment_not_permitted';
      END LOOP;

      IF v_answer -> 'policy_version' <> 'null'::JSONB THEN
        v_corrections := pg_catalog.jsonb_build_object(
          'version', v_answer -> 'policy_version', 'sha256', v_answer -> 'content_sha256');
      END IF;

      v_state := CASE WHEN v_answer ->> 'status' = 'choose' THEN 'choose' END;
      v_reason := CASE v_answer ->> 'status'
        WHEN 'recommended' THEN NULL
        WHEN 'chosen' THEN NULL
        WHEN 'not_confirmed' THEN 'correction_rules_not_confirmed'
        WHEN 'refused' THEN CASE v_answer ->> 'because'
          WHEN 'permission_needed' THEN 'choice_needs_permission'
          WHEN 'person_needed' THEN 'choice_needs_permission'
          ELSE 'refund_date_not_usable' END
        ELSE v_answer ->> 'because' END;
    END IF;

    IF v_state IS NULL AND v_reason IS NULL AND v_first IS NOT NULL
       AND pg_catalog.date_trunc(
             'month', (v_answer ->> 'accounting_effective_date')::TIMESTAMP)::DATE
           <> v_first_month THEN
      v_reason := 'another_refund_first';
    END IF;

    v_state := COALESCE(v_state, CASE WHEN v_reason IS NULL THEN 'ready' ELSE 'waits' END);

    v_items := v_items || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'shown', pg_catalog.jsonb_build_object(
        'refund_id', v_fact.refund_id,
        'event', v_fact.event,
        'posted_gift_id', v_fact.posted_gift_id,
        'contribution_id', v_fact.contribution_id,
        'gift_date', v_fact.gift_date,
        'gift_entry_id', v_gift.entry_id,
        'amount', v_fact.amount,
        'currency', v_fact.currency,
        'state', v_state,
        'reason', v_reason,
        'happened_on', v_fact.happened_on,
        'recorded_on', v_fact.recorded_on,
        'booked_from', v_not_before,
        'accounting_date', CASE WHEN v_state = 'ready'
          THEN v_answer -> 'accounting_effective_date' END,
        'treatment', CASE WHEN v_state = 'ready' THEN v_answer -> 'treatment' END,
        'treatments', COALESCE(v_answer -> 'treatments', '[]'::JSONB),
        'first_open_month', v_answer -> 'first_open_month',
        'month_state', v_answer -> 'period_state'),
      'revision', v_fact.revision,
      'gift_lines', CASE WHEN v_fact.event = 'refund' THEN v_known -> 'lines' END,
      'parts', v_turn -> 'parts',
      'gift_intent_id', v_gift.id,
      'gift_intent_sha256', v_gift.intent_sha256,
      'gift_dating_fact_id', v_fact.gift_dating_fact_id,
      'returns_intent_id', v_refund.id,
      'returns_intent_sha256', v_refund.intent_sha256));
    v_not_before := NULL;
  END LOOP;

  IF stopped_by IS NULL THEN
    next_after := NULL;
  END IF;

  correction_version := (v_corrections ->> 'version')::BIGINT;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'period_start', m.month,
             'state', private.native_period_state(
               p_tenant_id, p_legal_entity_id, native_preparation, m.month),
             'refunds', m.refunds)
           ORDER BY m.month), '[]'::JSONB),
         COALESCE(
           pg_catalog.min(m.month) FILTER (WHERE m.month = p_period_start),
           pg_catalog.min(m.month))
    INTO months, period_start
    FROM (
      SELECT pg_catalog.date_trunc(
               'month', (i.item #>> '{shown,accounting_date}')::TIMESTAMP)::DATE AS month,
             pg_catalog.count(*) AS refunds
        FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
       WHERE i.item #>> '{shown,state}' = 'ready'
       GROUP BY 1
    ) AS m;

  period_state := CASE WHEN period_start IS NOT NULL THEN private.native_period_state(
    p_tenant_id, p_legal_entity_id, native_preparation, period_start) END;

  SELECT e.revision, e.evidence_sha256
    INTO v_evidence
    FROM private.accounting_source_evidence(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

  FOR v_item IN
    SELECT i.item
      FROM pg_catalog.jsonb_array_elements(v_items) WITH ORDINALITY AS i(item, place)
     ORDER BY i.place
  LOOP
    v_state := v_item #>> '{shown,state}';
    v_reason := v_item #>> '{shown,reason}';
    v_parts := NULL;

    IF v_state = 'ready' AND pg_catalog.date_trunc(
         'month', (v_item #>> '{shown,accounting_date}')::TIMESTAMP)::DATE <> period_start THEN
      v_state := 'waits';
      v_reason := 'refund_in_another_month';
    ELSIF v_state = 'ready' AND (v_rules_problem IS NOT NULL OR v_mapping.version IS NULL
                                 OR v_source_status <> 'ready') THEN
      v_state := 'held';
    ELSIF v_state = 'ready' THEN
      v_state := 'in';
      v_parts := v_item -> 'parts';

      SELECT * INTO v_compiled
        FROM private.accounting_gift_content(
          pg_catalog.jsonb_build_object(
            'tenant_id', p_tenant_id,
            'legal_entity_id', p_legal_entity_id,
            'destination', 'core_ledger',
            'source_family', 'posted_contributions',
            'contract_version', 1,
            'occurrence_type', 'posted_contribution',
            'event', v_item #> '{shown,event}',
            'refund_id', v_item #> '{shown,refund_id}',
            'posted_gift_id', v_item #> '{shown,posted_gift_id}',
            'source_revision', v_item -> 'revision',
            'currency', v_item #> '{shown,currency}',
            'amount_scale', 2,
            'amount', v_item #> '{shown,amount}',
            'gift_intent_sha256', v_item -> 'gift_intent_sha256',
            'gift_dating_fact_id', v_item -> 'gift_dating_fact_id',
            'returns_intent_sha256', v_item -> 'returns_intent_sha256',
            'source_effective_date', v_item #> '{shown,happened_on}',
            'discovery_date', v_item #> '{shown,recorded_on}',
            'not_before_date', v_item #> '{shown,booked_from}',
            'accounting_date', v_item #> '{shown,accounting_date}',
            'treatment', v_item #> '{shown,treatment}',
            'month_state', period_state,
            'correction_rules', v_corrections,
            'terms', (
              SELECT pg_catalog.jsonb_agg(
                       pg_catalog.jsonb_build_object(
                         'posted_gift_line_id', l.line -> 'posted_gift_line_id',
                         'terms_key', l.line -> 'terms_key',
                         'terms_version', l.line -> 'terms_version')
                       ORDER BY l.place)
                FROM pg_catalog.jsonb_array_elements(NULLIF(v_item -> 'gift_lines', 'null'::JSONB))
                       WITH ORDINALITY AS l(line, place)),
            'policy_version', v_policy.policy_version,
            'policy_sha256', v_policy.content_sha256,
            'rules_version', v_policy.content -> 'rules_version',
            'readiness_revision', v_evidence.revision,
            'readiness_sha256', v_evidence.evidence_sha256),
          v_parts);

      intents := intents || pg_catalog.jsonb_build_object(
        'refund_id', v_item #> '{shown,refund_id}',
        'event', v_item #> '{shown,event}',
        'posted_gift_id', v_item #> '{shown,posted_gift_id}',
        'revision', v_item -> 'revision',
        'currency', v_item #> '{shown,currency}',
        'amount', v_item #> '{shown,amount}',
        'accounting_date', v_item #> '{shown,accounting_date}',
        'gift_intent_id', v_item -> 'gift_intent_id',
        'returns_intent_id', v_item -> 'returns_intent_id',
        'intent', v_compiled.intent,
        'effect', v_compiled.effect,
        'coverage', v_compiled.coverage);

      SELECT v_unposted || pg_catalog.jsonb_agg(
               p.part || pg_catalog.jsonb_build_object(
                 'posted_gift_id', v_item #> '{shown,posted_gift_id}',
                 'net', CASE WHEN v_item #>> '{shown,event}' = 'refund' THEN -1 ELSE 1 END
                          * (p.part ->> 'amount')::BIGINT))
        INTO v_unposted
        FROM pg_catalog.jsonb_array_elements(v_parts) AS p(part);
    END IF;

    refunds := refunds || pg_catalog.jsonb_build_array(
      (v_item -> 'shown') || pg_catalog.jsonb_build_object(
        'state', v_state,
        'reason', v_reason,
        'recorded', COALESCE((
          SELECT pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'role', s.account_role, 'fund_id', s.fund_id, 'amount', s.amount)
                   ORDER BY s.place)
            FROM (
              SELECT p.part ->> 'account_role' AS account_role,
                     p.part ->> 'fund_id' AS fund_id,
                     pg_catalog.sum((p.part ->> 'amount')::BIGINT) AS amount,
                     pg_catalog.min(p.place) AS place
                FROM pg_catalog.jsonb_array_elements(v_parts) WITH ORDINALITY AS p(part, place)
               GROUP BY 1, 2
            ) AS s), '[]'::JSONB)));
  END LOOP;

  FOR v_role IN
    SELECT DISTINCT l.account_role COLLATE "C"
      FROM pg_catalog.jsonb_array_elements(intents) AS i(intent),
           LATERAL pg_catalog.jsonb_to_recordset(
             (i.intent ->> 'effect')::JSONB -> 'lines') AS l(account_role TEXT)
     ORDER BY 1
  LOOP
    SELECT * INTO v_account
      FROM private.native_posting_admission(
        p_tenant_id, p_legal_entity_id, v_role, NULL, FALSE, ARRAY[]::TEXT[]);

    IF v_account.status = 'admitted' THEN
      SELECT v_accounts || pg_catalog.jsonb_build_object(
               'role', v_role, 'account_id', a.account_id, 'number', a.number, 'name', a.name)
        INTO v_accounts
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = p_tenant_id
         AND a.account_id = v_account.account_id;
    ELSIF v_account.status = 'policy_choice_not_decided' THEN
      IF NOT blocks @> '[{"cause": "policy_choice"}]' THEN
        blocks := blocks || pg_catalog.jsonb_build_object(
          'cause', 'policy_choice', 'reason', v_account.status);
      END IF;
    ELSE
      blocks := blocks || pg_catalog.jsonb_build_object(
        'cause', 'account', 'reason', v_account.status, 'role', v_role);
    END IF;
  END LOOP;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'side', s.side,
             'role', s.account_role,
             'fund_id', s.fund_id,
             'donor_restriction', s.donor_restriction,
             'purpose', s.purpose,
             'amount', s.amount,
             'gifts', s.refunds)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C"), '[]'::JSONB)
    INTO v_sides
    FROM (
      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction, l.purpose,
             pg_catalog.sum(l.amount)::BIGINT AS amount,
             pg_catalog.jsonb_agg(DISTINCT i.intent -> 'refund_id') AS refunds
        FROM pg_catalog.jsonb_array_elements(intents) AS i(intent),
             LATERAL pg_catalog.jsonb_to_recordset(
               (i.intent ->> 'effect')::JSONB -> 'lines') AS l(
                 side TEXT, amount BIGINT, account_role TEXT, fund_id UUID,
                 donor_restriction TEXT, purpose TEXT)
       GROUP BY 1, 2, 3, 4, 5
    ) AS s;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           s.line || pg_catalog.jsonb_build_object(
             'account', (
               SELECT a.account OPERATOR(pg_catalog.-) 'role'
                 FROM pg_catalog.jsonb_array_elements(v_accounts) AS a(account)
                WHERE a.account ->> 'role' = s.line ->> 'role'),
             'fund_name', (
               SELECT f.name FROM public.funds AS f
                WHERE f.tenant_id = p_tenant_id
                  AND f.id = (s.line ->> 'fund_id')::UUID
                  AND f.missionary_id IS NULL
                  AND f.fund_kind <> 'missionary'))
           ORDER BY s.place), '[]'::JSONB)
    INTO recorded
    FROM pg_catalog.jsonb_array_elements(v_sides) WITH ORDINALITY AS s(line, place);

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fund_id', c.fund_id, 'amount', -(b.balance + c.change))
           ORDER BY c.fund_id), '[]'::JSONB)
    INTO shortfalls
    FROM (
      SELECT u.fund_id, pg_catalog.sum(u.net)::BIGINT AS change
        FROM pg_catalog.jsonb_to_recordset(v_unposted) AS u(
               fund_id UUID, donor_restriction TEXT, net BIGINT)
       WHERE u.donor_restriction = 'with_donor_restrictions'
       GROUP BY 1
      HAVING pg_catalog.sum(u.net) < 0
    ) AS c
    JOIN private.accounting_restricted_balances(
           p_tenant_id, p_legal_entity_id, native_preparation, ARRAY(
             SELECT DISTINCT n.fund_id
               FROM pg_catalog.jsonb_to_recordset(v_unposted) AS n(fund_id UUID))) AS b
      ON b.fund_id = c.fund_id
   WHERE b.balance + c.change < 0;

  IF intents = '[]'::JSONB OR blocks <> '[]'::JSONB THEN
    RETURN;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'refunds', pg_catalog.count(*),
           'amount', pg_catalog.sum((i.intent ->> 'amount')::BIGINT),
           'refunded', COALESCE(pg_catalog.sum((i.intent ->> 'amount')::BIGINT)
             FILTER (WHERE i.intent ->> 'event' = 'refund'), 0),
           'returned', COALESCE(pg_catalog.sum((i.intent ->> 'amount')::BIGINT)
             FILTER (WHERE i.intent ->> 'event' = 'refund_returned'), 0))
    INTO v_totals
    FROM pg_catalog.jsonb_array_elements(intents) AS i(intent);

  content := pg_catalog.jsonb_build_object(
    'review_version', 2,
    'holds', 'refunds',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'destination', pg_catalog.jsonb_build_object(
      'kind', 'core_ledger', 'native_preparation', native_preparation),
    'source', pg_catalog.jsonb_build_object(
      'family', 'posted_contributions',
      'contract_version', 1,
      'readiness_revision', v_evidence.revision,
      'evidence_sha256', v_evidence.evidence_sha256),
    'policy', pg_catalog.jsonb_build_object(
      'version', v_policy.policy_version, 'sha256', v_policy.content_sha256),
    'correction_rules', v_corrections,
    'mapping', pg_catalog.jsonb_build_object(
      'version', v_mapping.version, 'sha256', v_mapping.content_sha256),
    'period', pg_catalog.jsonb_build_object('start', period_start, 'state', period_state),
    'currency', intents #> '{0,currency}',
    'accounts', v_accounts,
    'refunds', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'refund_id', i.intent -> 'refund_id',
                 'event', i.intent -> 'event',
                 'posted_gift_id', i.intent -> 'posted_gift_id',
                 'revision', i.intent -> 'revision',
                 'amount', i.intent -> 'amount',
                 'accounting_date', i.intent -> 'accounting_date',
                 'intent_sha256', pg_catalog.encode(pg_catalog.sha256(
                   pg_catalog.convert_to(i.intent ->> 'intent', 'UTF8')), 'hex'),
                 'effect_sha256', pg_catalog.encode(pg_catalog.sha256(
                   pg_catalog.convert_to(i.intent ->> 'effect', 'UTF8')), 'hex'))
               ORDER BY i.place)
        FROM pg_catalog.jsonb_array_elements(intents) WITH ORDINALITY AS i(intent, place)),
    'lines', (
      SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(v_sides) WITH ORDINALITY AS s(line, place)),
    'shortfalls', shortfalls,
    'totals', v_totals
  )::TEXT;
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, JSONB, BOOLEAN, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, JSONB, BOOLEAN, TEXT)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_refund_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, JSONB, BOOLEAN, TEXT) IS
  'The next refunds and returns, or the ones named, with what a release of one month would record and its text. The review and the command read the same function. A refund that can''t be booked says why. p_refunds carries the choice of a person where the correction rules ask for one (AL-1091).';

CREATE FUNCTION private.accounting_store_refund(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_policy_version BIGINT,
  p_policy_sha256 TEXT,
  p_refund JSONB,
  p_command_id UUID
)
RETURNS UUID
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_stored private.accounting_posting_intents;
BEGIN
  INSERT INTO private.accounting_posting_intents (
    tenant_id, legal_entity_id, source_family, contract_version, source_event, posted_gift_id,
    source_fact_id, gift_intent_id, returns_intent_id, source_revision, currency, amount,
    accounting_date, policy_version, policy_sha256, intent_content, intent_sha256,
    effect_content, effect_sha256, coverage_content, coverage_sha256, command_id
  )
  VALUES (
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, p_refund ->> 'event',
    (p_refund ->> 'posted_gift_id')::UUID, (p_refund ->> 'refund_id')::UUID,
    (p_refund ->> 'gift_intent_id')::UUID, (p_refund ->> 'returns_intent_id')::UUID,
    (p_refund ->> 'revision')::INTEGER, p_refund ->> 'currency', (p_refund ->> 'amount')::BIGINT,
    (p_refund ->> 'accounting_date')::DATE, p_policy_version, p_policy_sha256,
    p_refund ->> 'intent',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_refund ->> 'intent', 'UTF8')), 'hex'),
    p_refund ->> 'effect',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_refund ->> 'effect', 'UTF8')), 'hex'),
    p_refund ->> 'coverage',
    pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_refund ->> 'coverage', 'UTF8')), 'hex'),
    p_command_id
  )
  RETURNING * INTO v_stored;

  INSERT INTO private.accounting_effect_lines (
    tenant_id, posting_intent_id, ordinal, line_key, currency, account_role, debit_amount,
    credit_amount, activity, purpose, fund_id, missionary_id, donor_restriction, support_condition
  )
  SELECT p_tenant_id, v_stored.id, l.ordinal, l.line_key, v_stored.currency, l.account_role,
         CASE WHEN l.side = 'debit' THEN l.amount END,
         CASE WHEN l.side = 'credit' THEN l.amount END,
         l.activity, l.purpose, l.fund_id, l.missionary_id, l.donor_restriction, l.support_condition
    FROM pg_catalog.jsonb_to_recordset(v_stored.effect_content::JSONB -> 'lines') AS l(
      ordinal INTEGER, line_key TEXT, side TEXT, amount BIGINT, account_role TEXT, activity TEXT,
      purpose TEXT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
      support_condition TEXT);

  INSERT INTO private.accounting_coverage_units (
    tenant_id, posting_intent_id, posted_gift_id, legal_entity_id, currency,
    posted_gift_line_id, amount, disposition, exclusion_reason, covered_by_ordinal
  )
  SELECT p_tenant_id, v_stored.id, v_stored.posted_gift_id, p_legal_entity_id, v_stored.currency,
         u.posted_gift_line_id, u.amount, u.disposition, u.exclusion_reason, u.covered_by_ordinal
    FROM pg_catalog.jsonb_to_recordset(v_stored.coverage_content::JSONB -> 'units') AS u(
      posted_gift_line_id UUID, amount BIGINT, disposition TEXT, exclusion_reason TEXT,
      covered_by_ordinal INTEGER);

  RETURN v_stored.id;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_store_refund(UUID, UUID, BIGINT, TEXT, JSONB, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_store_refund(UUID, UUID, BIGINT, TEXT, JSONB, UUID)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_store_refund(UUID, UUID, BIGINT, TEXT, JSONB, UUID) IS
  'Stores the intent of a refund or a return as private.accounting_refund_candidate compiled it in the same transaction, with its lines and what they cover. Only a release calls it, and the database checks at commit that a release holds the intent (AL-1091).';

CREATE FUNCTION private.accounting_refund_complete(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_intent JSONB := (p_intent).intent_content::JSONB;
  v_effect JSONB := (p_intent).effect_content::JSONB;
  v_coverage JSONB := (p_intent).coverage_content::JSONB;
  v_books RECORD;
  v_fact RECORD;
  v_gift RECORD;
  v_returned private.accounting_posting_intents;
  v_returned_on DATE;
BEGIN
  SELECT p.preparation, p.opening_date, d.decided_at
    INTO v_books
    FROM private.accounting_books_state((p_intent).tenant_id, (p_intent).legal_entity_id) AS b
    JOIN private.accounting_native_preparations AS p
      ON p.tenant_id = (p_intent).tenant_id
     AND p.legal_entity_id = (p_intent).legal_entity_id
     AND p.preparation = b.native_preparation
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation;

  SELECT * INTO v_fact
    FROM private.accounting_refund_facts_stored(
      (p_intent).tenant_id, (p_intent).legal_entity_id, v_books.opening_date, v_books.decided_at,
      ARRAY[(p_intent).source_fact_id], NULL, (p_intent).posted_gift_id);

  SELECT i.id, i.intent_sha256, e.entry_date INTO v_gift
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
   WHERE i.tenant_id = (p_intent).tenant_id
     AND i.posted_gift_id = (p_intent).posted_gift_id
     AND i.source_event = 'gift_posted';

  SELECT i.* INTO v_returned
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = (p_intent).tenant_id
     AND i.id = (p_intent).returns_intent_id;

  SELECT e.entry_date INTO v_returned_on
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = (p_intent).tenant_id
     AND e.posting_intent_id = (p_intent).returns_intent_id;

  RETURN (
    (v_fact.event, v_fact.posted_gift_id, v_fact.currency, v_fact.amount, v_fact.revision)
      = ((p_intent).source_event, (p_intent).posted_gift_id, (p_intent).currency,
         (p_intent).amount, (p_intent).source_revision)
    AND v_fact.lines_known
    AND v_fact.gift_left_out IS NULL
    AND NOT v_fact.in_the_opening
    AND (p_intent).gift_intent_id IS NOT DISTINCT FROM v_gift.id
    AND (v_gift.id IS NOT NULL OR private.accounting_opening_covers_gift(
      (p_intent).tenant_id, (p_intent).posted_gift_id, v_books.opening_date,
      v_books.decided_at))
    AND (p_intent).accounting_date >= GREATEST(
      v_fact.happened_on, v_gift.entry_date, v_returned_on)
    AND v_intent @> pg_catalog.jsonb_build_object(
      'intent_version', 3,
      'tenant_id', (p_intent).tenant_id,
      'legal_entity_id', (p_intent).legal_entity_id,
      'currency', (p_intent).currency,
      'amount', (p_intent).amount,
      'cause', 'subsequent_economic_event',
      'source', pg_catalog.jsonb_build_object(
        'family', (p_intent).source_family,
        'contract_version', (p_intent).contract_version,
        'event', (p_intent).source_event,
        'refund_id', (p_intent).source_fact_id,
        'posted_gift_id', (p_intent).posted_gift_id,
        'revision', (p_intent).source_revision),
      'follows', pg_catalog.jsonb_build_object(
        'gift_intent_sha256', v_gift.intent_sha256,
        'gift_dating_fact_id', v_fact.gift_dating_fact_id,
        'returns_intent_sha256', v_returned.intent_sha256),
      'dates', pg_catalog.jsonb_build_object(
        'source_effective_date', v_fact.happened_on,
        'discovery_date', v_fact.recorded_on,
        'accounting_date', (p_intent).accounting_date,
        'provider_posting_date', NULL),
      'policy', pg_catalog.jsonb_build_object(
        'version', (p_intent).policy_version, 'sha256', (p_intent).policy_sha256))
    AND EXISTS (
      SELECT 1 FROM private.accounting_policy_versions AS v
       WHERE v.tenant_id = (p_intent).tenant_id
         AND v.legal_entity_id = (p_intent).legal_entity_id
         AND v.source_family = 'corrections'
         AND v.version = (v_intent #>> '{correction_rules,version}')::BIGINT
         AND v.content_sha256 = v_intent #>> '{correction_rules,sha256}')
    AND v_effect @> pg_catalog.jsonb_build_object(
      'builder_version', 3,
      'destination', 'core_ledger',
      'intent_sha256', (p_intent).intent_sha256,
      'currency', (p_intent).currency)
    AND v_coverage @> pg_catalog.jsonb_build_object(
      'builder_version', 2,
      'intent_sha256', (p_intent).intent_sha256,
      'effect_sha256', (p_intent).effect_sha256,
      'currency', (p_intent).currency,
      'amount', (p_intent).amount)
    AND v_effect -> 'lines' = (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', l.ordinal,
                 'line_key', l.line_key,
                 'side', CASE WHEN l.debit_amount IS NOT NULL THEN 'debit' ELSE 'credit' END,
                 'amount', COALESCE(l.debit_amount, l.credit_amount),
                 'account_role', l.account_role,
                 'activity', l.activity,
                 'purpose', l.purpose,
                 'fund_id', l.fund_id,
                 'missionary_id', l.missionary_id,
                 'donor_restriction', l.donor_restriction,
                 'support_condition', l.support_condition)
               ORDER BY l.ordinal)
        FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id)
    AND v_coverage -> 'units' = (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', u.posted_gift_line_id,
                 'amount', u.amount,
                 'disposition', u.disposition,
                 'exclusion_reason', u.exclusion_reason,
                 'covered_by_ordinal', u.covered_by_ordinal)
               ORDER BY u.covered_by_ordinal)
        FROM private.accounting_coverage_units AS u
       WHERE u.tenant_id = (p_intent).tenant_id AND u.posting_intent_id = (p_intent).id)
    -- Every line but the processor's names one gift line with the same amount, on the side
    -- of a refund or of its return.
    AND NOT EXISTS (
      SELECT 1
        FROM private.accounting_effect_lines AS l
        LEFT JOIN private.accounting_coverage_units AS u
          ON u.tenant_id = l.tenant_id
         AND u.posting_intent_id = l.posting_intent_id
         AND u.covered_by_ordinal = l.ordinal
       WHERE l.tenant_id = (p_intent).tenant_id
         AND l.posting_intent_id = (p_intent).id
         AND (l.fund_id IS NOT NULL
              AND ((l.debit_amount IS NOT NULL) = ((p_intent).source_event = 'refund'))
                = (l.account_role <> 'processor_clearing')
              AND CASE WHEN l.account_role = 'processor_clearing'
                    THEN u.amount IS NULL AND l.missionary_id IS NULL
                    ELSE u.amount = COALESCE(l.debit_amount, l.credit_amount) END) IS NOT TRUE)
    AND NOT EXISTS (
      SELECT 1 FROM private.accounting_effect_lines AS l
       WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = (p_intent).id
       GROUP BY l.fund_id
      HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0)
    -- Per gift line exactly what Giving took or gave back.
    AND NOT EXISTS (
      SELECT 1
        FROM pg_catalog.jsonb_to_recordset(v_fact.lines) AS f(
               posted_gift_line_id UUID, amount BIGINT)
        FULL JOIN (
          SELECT u.posted_gift_line_id, pg_catalog.sum(u.amount) AS amount
            FROM private.accounting_coverage_units AS u
           WHERE u.tenant_id = (p_intent).tenant_id AND u.posting_intent_id = (p_intent).id
           GROUP BY 1
        ) AS u
          ON u.posted_gift_line_id = f.posted_gift_line_id
       WHERE u.amount IS DISTINCT FROM f.amount)
    -- A return gives back the lines of its refund, all of them and no others.
    AND CASE WHEN (p_intent).source_event = 'refund' THEN TRUE
          ELSE v_returned.source_event = 'refund'
               AND v_returned.source_fact_id = v_fact.returns_refund_id
               AND private.accounting_effect_parts((p_intent).tenant_id, v_returned.id)
                 = private.accounting_effect_parts((p_intent).tenant_id, (p_intent).id)
        END
    -- Nothing of the gift is taken twice.
    AND NOT EXISTS (
      SELECT 1
        FROM private.accounting_gift_standing(
               (p_intent).tenant_id, (p_intent).posted_gift_id, '[]') AS s
       WHERE s.amount < 0)
  ) IS TRUE;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_complete(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_complete(private.accounting_posting_intents)
  TO postgres;

COMMENT ON FUNCTION private.accounting_refund_complete(private.accounting_posting_intents) IS
  'Whether the stored intent of a refund or a return is whole: the fact as Giving holds it, its gift, its dates, its lines and what they cover, a return that mirrors its refund, and nothing of the gift taken twice. Asked at commit by private.accounting_posting_intent_complete() (AL-1091).';

CREATE FUNCTION private.accounting_refund_release_complete(p_release private.accounting_releases)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH review AS (
    SELECT (p_release).review_content::JSONB AS content,
           private.accounting_release_lines((p_release).tenant_id, (p_release).id) AS lines
  ), booked AS (
    SELECT g.ordinal, g.posted_gift_id AS gift, i.*, i.intent_content::JSONB AS text
      FROM private.accounting_release_gifts AS g
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
     WHERE g.tenant_id = (p_release).tenant_id
       AND g.release_id = (p_release).id
  ), taken AS (
    SELECT l.fund_id, pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS change
      FROM booked AS b
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = b.tenant_id AND l.posting_intent_id = b.id
     WHERE l.donor_restriction = 'with_donor_restrictions'
     GROUP BY 1
    HAVING pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) < 0
  )
  SELECT (
    (SELECT pg_catalog.count(*) = (p_release).gift_count
            AND pg_catalog.max(b.ordinal) = (p_release).gift_count
            AND pg_catalog.sum(b.amount) = (p_release).amount
            AND pg_catalog.bool_and((
              b.source_event <> 'gift_posted'
              AND (b.legal_entity_id, b.currency, b.posted_gift_id, b.admitted_at,
                   b.source_family, b.policy_version)
                = ((p_release).legal_entity_id, (p_release).currency, b.gift,
                   (p_release).released_at, (p_release).source_family, (p_release).policy_version)
              AND pg_catalog.date_trunc('month', b.accounting_date::TIMESTAMP)::DATE
                = (p_release).period_start
              AND b.text -> 'correction_rules' = r.content -> 'correction_rules'
              AND b.text #> '{dates,month_state}' = r.content #> '{period,state}') IS TRUE)
            AND pg_catalog.jsonb_agg(
              pg_catalog.jsonb_build_object(
                'refund_id', b.source_fact_id,
                'event', b.source_event,
                'posted_gift_id', b.posted_gift_id,
                'revision', b.source_revision,
                'amount', b.amount,
                'accounting_date', b.accounting_date,
                'intent_sha256', b.intent_sha256,
                'effect_sha256', b.effect_sha256)
              ORDER BY b.ordinal) = r.content -> 'refunds'
       FROM booked AS b)
    AND r.content -> 'lines' = (
      SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(r.lines) WITH ORDINALITY AS s(line, place))
    AND r.content -> 'accounts' = (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'role', a.account_role, 'account_id', a.account_id,
                 'number', a.number, 'name', a.name)
               ORDER BY a.account_role COLLATE "C")
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = (p_release).tenant_id
         AND a.legal_entity_id = (p_release).legal_entity_id
         AND a.native_preparation = (p_release).native_preparation
         AND a.retired_at IS NULL
         AND r.lines @> pg_catalog.jsonb_build_array(
           pg_catalog.jsonb_build_object('role', a.account_role)))
    AND r.content @> pg_catalog.jsonb_build_object(
      'review_version', 2,
      'holds', 'refunds',
      'tenant_id', (p_release).tenant_id,
      'legal_entity_id', (p_release).legal_entity_id,
      'destination', pg_catalog.jsonb_build_object(
        'kind', (p_release).destination, 'native_preparation', (p_release).native_preparation),
      'policy', pg_catalog.jsonb_build_object('version', (p_release).policy_version),
      'mapping', pg_catalog.jsonb_build_object('version', (p_release).mapping_version),
      'period', pg_catalog.jsonb_build_object('start', (p_release).period_start),
      'currency', (p_release).currency,
      'totals', pg_catalog.jsonb_build_object(
        'refunds', (p_release).gift_count,
        'amount', (p_release).amount,
        'refunded', (
          SELECT COALESCE(pg_catalog.sum(b.amount), 0) FROM booked AS b
           WHERE b.source_event = 'refund'),
        'returned', (
          SELECT COALESCE(pg_catalog.sum(b.amount), 0) FROM booked AS b
           WHERE b.source_event = 'refund_returned')))
    AND r.content -> 'shortfalls' = COALESCE((
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('fund_id', b.fund_id, 'amount', -b.balance)
               ORDER BY b.fund_id)
        FROM private.accounting_restricted_balances(
               (p_release).tenant_id, (p_release).legal_entity_id,
               (p_release).native_preparation, ARRAY(SELECT t.fund_id FROM taken AS t)) AS b
       WHERE b.balance < 0), '[]'::JSONB)
    -- A gift from before the opening is booked under the donor terms in force.
    AND NOT EXISTS (
      SELECT 1
        FROM booked AS b
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
               NULLIF(b.text -> 'terms', 'null'::JSONB)) AS a(answer)
        LEFT JOIN private.accounting_gift_line_terms(b.tenant_id, b.posted_gift_id) AS t
          ON t.posted_gift_line_id = (a.answer ->> 'posted_gift_line_id')::UUID
       WHERE a.answer ->> 'terms_key' IS DISTINCT FROM t.terms_key
          OR a.answer ->> 'terms_version' IS DISTINCT FROM t.terms_version::TEXT)
    AND (SELECT a.content FROM private.accounting_evidence_artifacts AS a
          WHERE a.tenant_id = (p_release).tenant_id AND a.release_id = (p_release).id)
        = private.accounting_release_evidence((p_release).tenant_id, (p_release).id)
  ) IS TRUE
    FROM review AS r;
$$;
REVOKE ALL ON FUNCTION private.accounting_refund_release_complete(private.accounting_releases)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_release_complete(private.accounting_releases)
  TO postgres;

COMMENT ON FUNCTION private.accounting_refund_release_complete(private.accounting_releases) IS
  'Whether a stored release of refunds holds exactly the refunds, lines, accounts, rules and shortfalls of the review a person confirmed. Asked at commit by private.accounting_release_complete() (AL-1091).';
CREATE OR REPLACE FUNCTION private.accounting_posting_intent_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_balanced BOOLEAN;
  v_lines JSONB;
  v_units JSONB;
  v_intent JSONB := NEW.intent_content::JSONB;
  v_effect JSONB := NEW.effect_content::JSONB;
  v_coverage JSONB := NEW.coverage_content::JSONB;
BEGIN
  IF NEW.source_event <> 'gift_posted' THEN
    IF NOT private.accounting_refund_complete(NEW) THEN
      RAISE EXCEPTION 'accounting_effect_incomplete'
        USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
  END IF;

  SELECT pg_catalog.sum(l.debit_amount) = NEW.amount
         AND pg_catalog.sum(l.credit_amount) = NEW.amount
         AND pg_catalog.max(l.ordinal) = pg_catalog.count(*),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', l.ordinal,
             'line_key', l.line_key,
             'side', CASE WHEN l.debit_amount IS NOT NULL THEN 'debit' ELSE 'credit' END,
             'amount', COALESCE(l.debit_amount, l.credit_amount),
             'account_role', l.account_role,
             'activity', l.activity,
             'purpose', l.purpose,
             'fund_id', l.fund_id,
             'donor_restriction', l.donor_restriction,
             'support_condition', l.support_condition)
           || CASE WHEN pg_catalog.jsonb_exists(v_effect, 'destination')
                THEN pg_catalog.jsonb_build_object('missionary_id', l.missionary_id)
                ELSE '{}'::JSONB END
           ORDER BY l.ordinal)
    INTO v_balanced, v_lines
    FROM private.accounting_effect_lines AS l
   WHERE l.tenant_id = NEW.tenant_id
     AND l.posting_intent_id = NEW.id;

  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', g.id,
             'amount', u.amount,
             'disposition', u.disposition,
             'exclusion_reason', u.exclusion_reason,
             'covered_by_ordinal', u.covered_by_ordinal)
           ORDER BY g.line_number)
    INTO v_units
    FROM public.posted_gift_lines AS g
    LEFT JOIN private.accounting_coverage_units AS u
      ON u.tenant_id = g.tenant_id
     AND u.posting_intent_id = NEW.id
     AND u.posted_gift_line_id = g.id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.posted_gift_id = NEW.posted_gift_id;

  IF (v_balanced
      AND NEW.amount = (
        SELECT g.amount
          FROM public.posted_gifts AS g
         WHERE g.tenant_id = NEW.tenant_id
           AND g.id = NEW.posted_gift_id)
      AND v_lines = v_effect -> 'lines'
      AND v_units = v_coverage -> 'units'
      AND v_effect ->> 'intent_sha256' = NEW.intent_sha256
      AND CASE
            WHEN pg_catalog.jsonb_exists(v_effect, 'destination') THEN
              v_effect ->> 'destination' = 'core_ledger'
              AND v_effect -> 'builder_version' = '2'::JSONB
              AND (SELECT pg_catalog.bool_and(f.fund_id IS NOT NULL AND f.debited = f.credited)
                     FROM (
                       SELECT l.fund_id, pg_catalog.sum(l.debit_amount) AS debited,
                              pg_catalog.sum(l.credit_amount) AS credited
                         FROM private.accounting_effect_lines AS l
                        WHERE l.tenant_id = NEW.tenant_id
                          AND l.posting_intent_id = NEW.id
                        GROUP BY l.fund_id
                     ) AS f)
            ELSE
              v_effect -> 'builder_version' = '1'::JSONB
              AND NOT EXISTS (
                SELECT 1 FROM private.accounting_effect_lines AS l
                 WHERE l.tenant_id = NEW.tenant_id
                   AND l.posting_intent_id = NEW.id
                   AND (l.debit_amount IS NOT NULL AND l.fund_id IS NOT NULL
                        OR l.missionary_id IS NOT NULL))
          END
      AND NOT EXISTS (
        SELECT 1 FROM private.accounting_effect_lines AS l
         WHERE l.tenant_id = NEW.tenant_id
           AND l.posting_intent_id = NEW.id
           AND ((l.debit_amount IS NOT NULL) <> (l.account_role = 'processor_clearing')
                OR l.account_role IN ('refund', 'promise_receivable')))
      AND v_intent -> 'intent_version' = '2'::JSONB
      AND pg_catalog.jsonb_array_length(v_intent #> '{eligibility,lines}')
        = pg_catalog.jsonb_array_length(v_units)
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gift_lines AS g
          LEFT JOIN pg_catalog.jsonb_array_elements(v_intent #> '{eligibility,lines}') AS a(answer)
            ON a.answer ->> 'posted_gift_line_id' = g.id::TEXT
         WHERE g.tenant_id = NEW.tenant_id
           AND g.posted_gift_id = NEW.posted_gift_id
           AND (a.answer IS NOT NULL
                AND CASE WHEN g.is_fee_cover
                      THEN a.answer ->> 'terms_key' IS NULL
                        AND a.answer ->> 'terms_version' IS NULL
                      ELSE a.answer ->> 'terms_key' ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'
                        AND a.answer ->> 'terms_version' ~ '^[1-9][0-9]*$'
                    END) IS NOT TRUE
      )
      AND v_effect ->> 'currency' = NEW.currency
      AND v_coverage ->> 'intent_sha256' = NEW.intent_sha256
      AND v_coverage ->> 'effect_sha256' = NEW.effect_sha256
      AND v_coverage ->> 'currency' = NEW.currency
      AND v_coverage -> 'amount' = pg_catalog.to_jsonb(NEW.amount)
      AND v_intent @> pg_catalog.jsonb_build_object(
        'tenant_id', NEW.tenant_id,
        'legal_entity_id', NEW.legal_entity_id,
        'currency', NEW.currency,
        'amount', NEW.amount,
        'source', pg_catalog.jsonb_build_object(
          'family', NEW.source_family,
          'contract_version', NEW.contract_version,
          'event', NEW.source_event,
          'posted_gift_id', NEW.posted_gift_id,
          'revision', NEW.source_revision),
        'dates', pg_catalog.jsonb_build_object('accounting_date', NEW.accounting_date),
        'policy', pg_catalog.jsonb_build_object(
          'version', NEW.policy_version, 'sha256', NEW.policy_sha256))
      AND NOT EXISTS (
        SELECT 1
          FROM private.accounting_effect_lines AS l
          LEFT JOIN private.accounting_coverage_units AS u
            ON u.tenant_id = l.tenant_id
           AND u.posting_intent_id = l.posting_intent_id
           AND u.covered_by_ordinal = l.ordinal
          LEFT JOIN public.posted_gift_lines AS g
            ON g.tenant_id = u.tenant_id
           AND g.id = u.posted_gift_line_id
         WHERE l.tenant_id = NEW.tenant_id
           AND l.posting_intent_id = NEW.id
           AND l.credit_amount IS NOT NULL
           AND (l.credit_amount = g.amount
                AND private.accounting_fund_is_for(
                  l.fund_id, l.missionary_id, g.tenant_id, g.fund_id, g.missionary_id)
                AND (l.purpose = 'fee_cover') = g.is_fee_cover) IS NOT TRUE
      )
      AND NOT EXISTS (
        SELECT 1
          FROM public.posted_gift_lines AS g
          LEFT JOIN private.accounting_coverage_units AS u
            ON u.tenant_id = g.tenant_id
           AND u.posting_intent_id = NEW.id
           AND u.posted_gift_line_id = g.id
          LEFT JOIN private.accounting_effect_lines AS l
            ON l.tenant_id = u.tenant_id
           AND l.posting_intent_id = u.posting_intent_id
           AND l.ordinal = u.covered_by_ordinal
         WHERE g.tenant_id = NEW.tenant_id
           AND g.posted_gift_id = NEW.posted_gift_id
           AND (u.disposition = 'included'
                AND u.amount = g.amount
                AND l.credit_amount = g.amount
                AND private.accounting_fund_is_for(
                  l.fund_id, l.missionary_id, g.tenant_id, g.fund_id, g.missionary_id)
                AND (l.purpose = 'fee_cover') = g.is_fee_cover) IS NOT TRUE
      )) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_effect_incomplete'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_posting_intent_complete()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_posting_intent_complete()
  TO postgres;

CREATE OR REPLACE FUNCTION private.accounting_release_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_review JSONB := NEW.review_content::JSONB;
  v_mapping JSONB := NEW.mapping_coverage_content::JSONB;
  v_gifts_agree BOOLEAN;
  v_gifts JSONB;
  v_sources JSONB;
  v_funds_agree BOOLEAN;
  v_terms_in_force BOOLEAN;
  v_terms JSONB;
  v_lines JSONB := private.accounting_release_lines(NEW.tenant_id, NEW.id);
  v_accounts JSONB;
  v_posted BIGINT;
BEGIN
  IF NEW.holds = 'refunds' THEN
    IF NOT private.accounting_refund_release_complete(NEW) THEN
      RAISE EXCEPTION 'accounting_release_incomplete'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    SELECT pg_catalog.count(*) = NEW.gift_count
           AND pg_catalog.max(g.ordinal) = NEW.gift_count
           AND pg_catalog.sum(i.amount) = NEW.amount
           AND pg_catalog.bool_and(
             (i.legal_entity_id, i.currency, i.posted_gift_id)
               = (NEW.legal_entity_id, NEW.currency, g.posted_gift_id)
             AND i.source_event = 'gift_posted'
             AND i.admitted_at = NEW.released_at
             AND i.source_family = NEW.source_family
             AND i.policy_version = NEW.policy_version
             AND pg_catalog.date_trunc('month', i.accounting_date::TIMESTAMP)::DATE = NEW.period_start
             AND (i.effect_content::JSONB ->> 'destination' = NEW.destination) IS TRUE),
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'posted_gift_id', i.posted_gift_id,
               'revision', i.source_revision,
               'amount', i.amount,
               'intent_sha256', i.intent_sha256,
               'effect_sha256', i.effect_sha256)
             ORDER BY g.ordinal),
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'posting_intent_id', i.id,
               'currency', i.currency,
               'source_coverage', i.amount,
               'canonical_effect', i.amount,
               'effect_sha256', i.effect_sha256,
               'coverage_sha256', i.coverage_sha256)
             ORDER BY i.id)
      INTO v_gifts_agree, v_gifts, v_sources
      FROM private.accounting_release_gifts AS g
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
     WHERE g.tenant_id = NEW.tenant_id
       AND g.release_id = NEW.id;

    SELECT pg_catalog.count(*) = pg_catalog.jsonb_array_length(v_mapping -> 'units')
           AND pg_catalog.bool_and(
             (m.fund_id = l.fund_id AND m.amount = c.amount
              AND (l.missionary_id IS NULL OR EXISTS (
                SELECT 1 FROM private.accounting_mapping_assignments AS a
                 WHERE a.tenant_id = NEW.tenant_id
                   AND a.legal_entity_id = NEW.legal_entity_id
                   AND a.destination = NEW.destination
                   AND a.source_family = NEW.source_family
                   AND a.version = NEW.mapping_version
                   AND a.missionary_id = l.missionary_id
                   AND a.fund_id = l.fund_id))) IS TRUE)
      INTO v_funds_agree
      FROM private.accounting_release_gifts AS g
      JOIN private.accounting_coverage_units AS c
        ON c.tenant_id = g.tenant_id AND c.posting_intent_id = g.posting_intent_id
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = c.tenant_id
       AND l.posting_intent_id = c.posting_intent_id
       AND l.ordinal = c.covered_by_ordinal
      LEFT JOIN pg_catalog.jsonb_to_recordset(v_mapping -> 'units') AS m(
             posting_intent_id UUID, posted_gift_line_id UUID, fund_id UUID, amount BIGINT)
        ON m.posting_intent_id = c.posting_intent_id
       AND m.posted_gift_line_id = c.posted_gift_line_id
     WHERE g.tenant_id = NEW.tenant_id
       AND g.release_id = NEW.id;

    WITH agreed AS MATERIALIZED (
      SELECT g.posting_intent_id, t.*
        FROM private.accounting_release_gifts AS g
       CROSS JOIN LATERAL private.accounting_gift_line_terms(g.tenant_id, g.posted_gift_id) AS t
       WHERE g.tenant_id = NEW.tenant_id
         AND g.release_id = NEW.id
    )
    SELECT pg_catalog.bool_and(
             (l.credit_amount IS NOT NULL
              AND (l.account_role, l.activity, l.donor_restriction, l.support_condition)
                = (x.account_role, x.activity, x.donor_restriction, x.support_condition)
              AND a.answer ->> 'terms_key' IS NOT DISTINCT FROM t.terms_key
              AND a.answer ->> 'terms_version' IS NOT DISTINCT FROM t.terms_version::TEXT) IS TRUE),
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'posted_gift_line_id', a.answer -> 'posted_gift_line_id',
               'terms_key', a.answer -> 'terms_key',
               'terms_version', a.answer -> 'terms_version')
             ORDER BY g.ordinal, a.place)
      INTO v_terms_in_force, v_terms
      FROM private.accounting_release_gifts AS g
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
             i.intent_content::JSONB #> '{eligibility,lines}') WITH ORDINALITY AS a(answer, place)
      LEFT JOIN private.accounting_coverage_units AS c
        ON c.tenant_id = i.tenant_id
       AND c.posting_intent_id = i.id
       AND c.posted_gift_line_id = (a.answer ->> 'posted_gift_line_id')::UUID
      LEFT JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = c.tenant_id
       AND l.posting_intent_id = c.posting_intent_id
       AND l.ordinal = c.covered_by_ordinal
      LEFT JOIN agreed AS t
        ON t.posting_intent_id = c.posting_intent_id
       AND t.posted_gift_line_id = c.posted_gift_line_id
      LEFT JOIN LATERAL private.accounting_gift_line_credit(
             l.purpose = 'fee_cover', t.donor_restriction, t.support_condition, t.held_as) AS x
        ON true
     WHERE g.tenant_id = NEW.tenant_id
       AND g.release_id = NEW.id;

    IF (v_gifts_agree
        AND v_terms_in_force
        AND v_terms = v_review -> 'terms'
        AND v_gifts = v_review -> 'gifts'
        AND v_review -> 'lines' = (
          SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
            FROM pg_catalog.jsonb_array_elements(v_lines) WITH ORDINALITY AS s(line, place))
        AND v_review -> 'accounts' = (
          SELECT pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'role', a.account_role, 'account_id', a.account_id,
                     'number', a.number, 'name', a.name)
                   ORDER BY a.account_role COLLATE "C" DESC)
            FROM private.accounting_accounts AS a
           WHERE a.tenant_id = NEW.tenant_id
             AND a.legal_entity_id = NEW.legal_entity_id
             AND a.native_preparation = NEW.native_preparation
             AND a.retired_at IS NULL
             AND v_lines @> pg_catalog.jsonb_build_array(
               pg_catalog.jsonb_build_object('role', a.account_role)))
        AND v_review @> pg_catalog.jsonb_build_object(
          'tenant_id', NEW.tenant_id,
          'legal_entity_id', NEW.legal_entity_id,
          'destination', pg_catalog.jsonb_build_object(
            'kind', NEW.destination, 'native_preparation', NEW.native_preparation),
          'policy', pg_catalog.jsonb_build_object('version', NEW.policy_version),
          'mapping', pg_catalog.jsonb_build_object('version', NEW.mapping_version),
          'period', pg_catalog.jsonb_build_object('start', NEW.period_start),
          'currency', NEW.currency,
          'totals', pg_catalog.jsonb_build_object(
            'gifts', NEW.gift_count, 'amount', NEW.amount))
        AND v_mapping ->> 'outcome' = 'covered'
        AND v_mapping ->> 'destination' = NEW.destination
        AND v_mapping #> '{mapping,version}' = pg_catalog.to_jsonb(NEW.mapping_version)
        AND v_mapping #> '{mapping,sha256}' = v_review #> '{mapping,sha256}'
        AND v_mapping -> 'sources' = v_sources
        AND v_funds_agree
        AND (SELECT a.content FROM private.accounting_evidence_artifacts AS a
              WHERE a.tenant_id = NEW.tenant_id AND a.release_id = NEW.id)
            = private.accounting_release_evidence(NEW.tenant_id, NEW.id)) IS NOT TRUE THEN
      RAISE EXCEPTION 'accounting_release_incomplete'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  SELECT pg_catalog.jsonb_object_agg(a.account ->> 'role', a.account ->> 'account_id')
    INTO v_accounts
    FROM pg_catalog.jsonb_array_elements(v_review -> 'accounts') AS a(account);

  SELECT pg_catalog.count(*) INTO v_posted
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
   WHERE g.tenant_id = NEW.tenant_id
     AND g.release_id = NEW.id
     AND (e.legal_entity_id, e.native_preparation, e.origin, e.entry_kind, e.entry_date,
          e.currency, e.amount, e.reason, e.policy_version, e.policy_sha256,
          e.posted_by, e.posted_by_assignment_id)
       = (NEW.legal_entity_id, NEW.native_preparation, 'source_fact', 'release', i.accounting_date,
          i.currency, i.amount, NEW.reason, i.policy_version, i.policy_sha256,
          NEW.released_by, NEW.released_by_assignment_id)
     AND pg_catalog.num_nonnulls(e.reference, e.correction, e.corrects_entry_id) = 0
     AND NOT EXISTS (
       SELECT 1
         FROM (
           SELECT l.ordinal, v_accounts ->> l.account_role AS account_id, l.account_role,
                  l.debit_amount, l.credit_amount, l.fund_id, l.missionary_id,
                  COALESCE(l.donor_restriction, 'not_applicable') AS donor_restriction
             FROM private.accounting_effect_lines AS l
            WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id
         ) AS asked
         FULL JOIN (
           SELECT n.ordinal, n.account_id::TEXT AS account_id, n.account_role,
                  n.debit_amount, n.credit_amount, n.fund_id, n.missionary_id,
                  n.donor_restriction
             FROM private.accounting_entry_lines AS n
            WHERE n.tenant_id = e.tenant_id AND n.entry_id = e.id
         ) AS booked
           ON booked.ordinal = asked.ordinal
        WHERE (asked.*) IS DISTINCT FROM (booked.*)
     );

  IF v_posted <> NEW.gift_count THEN
    RAISE EXCEPTION 'accounting_release_not_posted'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_release_complete()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_complete()
  TO postgres;

CREATE OR REPLACE FUNCTION private.accounting_release_lines(p_tenant_id UUID, p_release_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'side', s.side,
             'role', s.account_role,
             'fund_id', s.fund_id,
             'donor_restriction', s.donor_restriction,
             'purpose', s.purpose,
             'amount', s.amount,
             'gifts', s.gifts)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C")
    FROM (
      SELECT CASE WHEN l.debit_amount IS NULL THEN 'credit' ELSE 'debit' END AS side,
             l.account_role, l.fund_id, l.donor_restriction, l.purpose,
             pg_catalog.sum(COALESCE(l.debit_amount, l.credit_amount))::BIGINT AS amount,
             pg_catalog.jsonb_agg(DISTINCT COALESCE(i.source_fact_id, g.posted_gift_id)) AS gifts
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_effect_lines AS l
          ON l.tenant_id = g.tenant_id AND l.posting_intent_id = g.posting_intent_id
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = p_tenant_id
         AND g.release_id = p_release_id
       GROUP BY 1, 2, 3, 4, 5
    ) AS s;
$$;

REVOKE ALL ON FUNCTION private.accounting_release_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_lines(UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_release_evidence(p_tenant_id UUID, p_release_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT (pg_catalog.jsonb_build_object(
    'manifest_version', 1,
    'release_id', r.id,
    'tenant_id', r.tenant_id,
    'legal_entity_id', r.legal_entity_id,
    'sequence', r.sequence,
    'destination', pg_catalog.jsonb_build_object(
      'kind', r.destination, 'native_preparation', r.native_preparation),
    'source_family', r.source_family,
    'period_start', r.period_start,
    'policy_version', r.policy_version,
    'mapping_version', r.mapping_version,
    'review_sha256', r.review_sha256,
    'mapping_coverage_sha256', r.mapping_coverage_sha256,
    'released_at', pg_catalog.to_char(
      r.released_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'released_by', r.released_by,
    'released_by_assignment_id', r.released_by_assignment_id,
    'command_id', r.command_id,
    'gifts', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posting_intent_id', i.id,
                 'posted_gift_id', i.posted_gift_id,
                 'revision', i.source_revision,
                 'amount', i.amount,
                 'intent_sha256', i.intent_sha256,
                 'effect_sha256', i.effect_sha256,
                 'coverage_sha256', i.coverage_sha256)
               || CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
                    ELSE pg_catalog.jsonb_build_object(
                      'event', i.source_event, 'refund_id', i.source_fact_id) END
               ORDER BY g.ordinal)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = r.tenant_id AND g.release_id = r.id),
    'control_totals', pg_catalog.jsonb_build_object(
      'currency', r.currency,
      'gifts', r.gift_count,
      'amount', r.amount,
      'funds', (
        SELECT pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'fund_id', f.fund_id, 'debits', f.debits, 'credits', f.credits)
                 ORDER BY f.fund_id)
          FROM (
            SELECT l.fund_id,
                   pg_catalog.sum(l.debit_amount) AS debits,
                   pg_catalog.sum(l.credit_amount) AS credits
              FROM private.accounting_release_gifts AS g
              JOIN private.accounting_effect_lines AS l
                ON l.tenant_id = g.tenant_id AND l.posting_intent_id = g.posting_intent_id
             WHERE g.tenant_id = r.tenant_id AND g.release_id = r.id
             GROUP BY l.fund_id
          ) AS f))
  ) || CASE r.holds WHEN 'gifts' THEN '{}'::JSONB
         ELSE pg_catalog.jsonb_build_object('holds', r.holds) END)::TEXT
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.id = p_release_id;
$$;

REVOKE ALL ON FUNCTION private.accounting_release_evidence(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_evidence(UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_source(p_tenant_id UUID, p_posting_intent_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
           'event', i.source_event,
           'contribution_id', p.donation_id,
           'release_id', r.id,
           'release_sequence', r.sequence)
         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
              ELSE pg_catalog.jsonb_build_object(
                'gift_entry_id', (
                  SELECT e.id FROM private.accounting_entries AS e
                   WHERE e.tenant_id = i.tenant_id AND e.posting_intent_id = i.gift_intent_id),
                'returns_entry_id', (
                  SELECT e.id FROM private.accounting_entries AS e
                   WHERE e.tenant_id = i.tenant_id AND e.posting_intent_id = i.returns_intent_id),
                'dates', i.intent_content::JSONB -> 'dates') END
    FROM private.accounting_release_gifts AS g
    JOIN private.accounting_releases AS r
      ON r.tenant_id = g.tenant_id AND r.id = g.release_id
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
    JOIN public.posted_gifts AS p
      ON p.tenant_id = g.tenant_id AND p.id = g.posted_gift_id
   WHERE g.tenant_id = p_tenant_id
     AND g.posting_intent_id = p_posting_intent_id;
$$;

REVOKE ALL ON FUNCTION private.native_entry_source(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_source(UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_posted_gifts_changed(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_before DATE
)
RETURNS BIGINT
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone TEXT;
  v_opening DATE;
  v_approved TIMESTAMPTZ;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT d.tax_time_zone, p.opening_date, d.decided_at
    INTO v_zone, v_opening, v_approved
    FROM private.accounting_native_preparations AS p
    JOIN private.accounting_native_decisions AS d
      ON d.tenant_id = p.tenant_id
     AND d.legal_entity_id = p.legal_entity_id
     AND d.preparation = p.preparation
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation;

  RETURN (
    WITH not_booked AS MATERIALIZED (
      SELECT l.posted_gift_id
        FROM public.posted_gift_entries AS l
       WHERE l.tenant_id = p_tenant_id
         AND l.legal_entity_id = p_legal_entity_id
         AND l.entry_kind IN ('refund_reversal', 'refund_reinstatement')
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS b
            WHERE b.tenant_id = l.tenant_id
              AND b.posted_gift_id = l.posted_gift_id
              AND b.source_fact_id = private.accounting_refund_fact_id(
                l.posted_gift_id, l.source_key, l.entry_kind))
         -- What the opening holds is in the books.
         AND NOT (l.created_at < v_approved
                  AND (private.gift_change_happened_at(l) AT TIME ZONE v_zone)::DATE < v_opening)
       GROUP BY l.posted_gift_id
      HAVING pg_catalog.sum(l.amount_delta_cents) <> 0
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
         HAVING pg_catalog.sum(l.amount_delta_cents) FILTER (
                  WHERE l.entry_kind IN ('dispute_reversal', 'dispute_reinstatement')) < 0
             OR pg_catalog.bool_or(l.entry_kind IN ('void', 'write_off', 'correction_delta'))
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
$$;

REVOKE ALL ON FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_posted_gifts_changed(UUID, UUID, BIGINT, DATE)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_mapping_waiting(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE,
  p_missionary_ids UUID[]
)
RETURNS TABLE (
  missionary_id UUID,
  currency TEXT,
  gifts BIGINT,
  amount BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  SELECT l.missionary_id,
         g.currency,
         pg_catalog.count(DISTINCT l.posted_gift_id),
         pg_catalog.sum(l.amount + c.corrected)::BIGINT
    FROM private.posted_gift_line_targets AS l
    JOIN public.posted_gifts AS g
      ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
   CROSS JOIN LATERAL (
     SELECT COALESCE(pg_catalog.sum(e.amount_delta_cents), 0) AS corrected
       FROM public.posted_gift_entries AS e
      WHERE e.tenant_id = l.tenant_id
        AND e.posted_gift_id = l.posted_gift_id
        AND e.posted_gift_line_id = l.id
        AND e.entry_kind = 'correction_delta'
   ) AS c
    LEFT JOIN public.payment_account_bindings AS b
      ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
   WHERE l.tenant_id = p_tenant_id
     AND g.legal_entity_id = p_legal_entity_id
     AND l.missionary_id = ANY (p_missionary_ids)
     AND l.amount + c.corrected > 0
     AND (g.gift_date >= p_from
          -- A refund of a gift from before the opening asks for its Fund.
          OR ((SELECT s.state = 'native'
                 FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS s)
              AND EXISTS (
                SELECT 1 FROM public.posted_gift_entries AS e
                 WHERE e.tenant_id = g.tenant_id
                   AND e.posted_gift_id = g.id
                   AND e.entry_kind = 'refund_reversal'
                   AND e.created_at >= p_from - INTERVAL '1 day'
                   AND NOT EXISTS (
                     SELECT 1 FROM private.accounting_posting_intents AS r
                      WHERE r.tenant_id = e.tenant_id
                        AND r.posted_gift_id = e.posted_gift_id
                        AND r.source_fact_id = private.accounting_refund_fact_id(
                          e.posted_gift_id, e.source_key, e.entry_kind)))))
     AND NOT g.recorded_outside_asym
     AND (b.livemode IS NOT FALSE
          OR (private.accounting_environment() IN ('disposable', 'shared')) IS TRUE)
     AND NOT EXISTS (
       SELECT 1 FROM public.posted_gift_entries AS e
        WHERE e.tenant_id = g.tenant_id
          AND e.posted_gift_id = g.id
          AND e.entry_kind IN ('void', 'write_off'))
     AND NOT EXISTS (
       SELECT 1 FROM public.posted_gift_successors AS s
        WHERE s.tenant_id = g.tenant_id
          AND s.posted_gift_id = g.id
          AND s.action = 'imported_void')
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = g.tenant_id
          AND i.posted_gift_id = g.id
          AND i.source_event = 'gift_posted')
   GROUP BY 1, 2;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_mapping_waiting(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_waiting(UUID, UUID, DATE, UUID[])
  TO tenant_guard;

-- What the opening page adds up of the gifts before an approved opening goes by its zone too.
DO $patch$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef(
    'private.accounting_gifts_left(uuid,uuid,date,uuid[])'::REGPROCEDURE);
  v_old CONSTANT TEXT := $old$  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');
$old$;
BEGIN
  IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_old, ''))
     <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Unexpected private.accounting_gifts_left text';
  END IF;

  EXECUTE pg_catalog.replace(v_text, v_old, $new$  v_zone := private.accounting_opening_zone(p_tenant_id, p_legal_entity_id, p_before);
$new$);
END;
$patch$;

CREATE OR REPLACE FUNCTION private.accounting_terms_sets(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE
)
RETURNS TABLE (
  fund_id UUID,
  terms_key TEXT,
  words TEXT,
  waiting JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_mapping BIGINT;
  v_native BOOLEAN;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT v.version INTO v_mapping
    FROM private.accounting_mapping_in_force(
      p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions') AS v;

  SELECT b.state = 'native' INTO v_native
    FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b;

  RETURN QUERY
  WITH waiting AS MATERIALIZED (
    SELECT g.id, g.currency
      FROM public.posted_gifts AS g
      LEFT JOIN public.payment_account_bindings AS b
        ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.posting_kind = 'online_intake'
       AND NOT g.recorded_outside_asym
       AND (p_from IS NULL OR g.gift_date >= p_from
            -- A refund of a gift from before the opening asks for its terms.
            OR (v_native AND EXISTS (
              SELECT 1 FROM public.posted_gift_entries AS e
               WHERE e.tenant_id = g.tenant_id
                 AND e.posted_gift_id = g.id
                 AND e.entry_kind = 'refund_reversal'
                 AND e.created_at >= p_from - INTERVAL '1 day'
                 AND NOT EXISTS (
                   SELECT 1 FROM private.accounting_posting_intents AS r
                    WHERE r.tenant_id = e.tenant_id
                      AND r.posted_gift_id = e.posted_gift_id
                      AND r.source_fact_id = private.accounting_refund_fact_id(
                        e.posted_gift_id, e.source_key, e.entry_kind)))))
       AND (b.livemode IS NOT FALSE
            OR ((SELECT private.accounting_environment()) IN ('disposable', 'shared')) IS TRUE)
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS i
          WHERE i.tenant_id = g.tenant_id
            AND i.posted_gift_id = g.id
            AND i.source_event = 'gift_posted')
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_entries AS e
          WHERE e.tenant_id = g.tenant_id
            AND e.posted_gift_id = g.id
            AND e.entry_kind IN ('void', 'write_off'))
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_successors AS s
          WHERE s.tenant_id = g.tenant_id
            AND s.posted_gift_id = g.id
            AND s.action = 'imported_void')
  ), held AS (
    SELECT s.fund_id, CASE WHEN s.fund_id IS NOT NULL THEN t.terms_key END AS terms_key,
           CASE WHEN s.fund_id IS NOT NULL THEN t.words END AS words,
           l.posted_gift_id, g.currency, l.amount + c.corrected AS amount
      FROM waiting AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posted_gift_id = g.id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
     CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
      LEFT JOIN private.accounting_mapping_assignments AS a
        ON a.tenant_id = l.tenant_id
       AND a.legal_entity_id = l.legal_entity_id
       AND a.destination = 'core_ledger'
       AND a.source_family = 'posted_contributions'
       AND a.version = v_mapping
       AND a.missionary_id = COALESCE(l.missionary_id, f.missionary_id)
     CROSS JOIN LATERAL (
       SELECT CASE WHEN t.terms_key IS NULL THEN NULL
                   WHEN pg_catalog.starts_with(t.terms_key, 'missionary:') THEN a.fund_id
                   WHEN f.missionary_id IS NULL THEN l.fund_id END AS fund_id
     ) AS s
     CROSS JOIN LATERAL (
       SELECT COALESCE(pg_catalog.sum(e.amount_delta_cents), 0) AS corrected
         FROM public.posted_gift_entries AS e
        WHERE e.tenant_id = l.tenant_id
          AND e.posted_gift_id = l.posted_gift_id
          AND e.posted_gift_line_id = l.id
          AND e.entry_kind = 'correction_delta'
     ) AS c
     WHERE NOT l.is_fee_cover
       AND CASE WHEN COALESCE(l.missionary_id, f.missionary_id) IS NULL THEN true
                WHEN a.fund_id IS NULL THEN false
                WHEN pg_catalog.starts_with(COALESCE(t.terms_key, 'missionary:'), 'missionary:') THEN true
                ELSE NOT EXISTS (
                  SELECT 1 FROM private.accounting_terms_decisions AS d
                   WHERE d.tenant_id = l.tenant_id
                     AND d.legal_entity_id = l.legal_entity_id
                     AND d.fund_id = l.fund_id
                     AND d.terms_key = t.terms_key) END
       AND l.amount + c.corrected > 0
       AND NOT EXISTS (
         SELECT 1 FROM public.posted_gift_successors AS s
           JOIN private.posted_gift_line_targets AS n
             ON n.tenant_id = s.tenant_id AND n.id = s.posted_gift_line_id
          WHERE s.tenant_id = l.tenant_id
            AND s.posted_gift_id = l.posted_gift_id
            AND s.posted_gift_line_id = l.id
            AND s.action = 'fund_correction'
            AND (n.missionary_id IS NOT NULL OR a.fund_id IS NOT NULL))
  ), summed AS (
    SELECT h.fund_id, h.terms_key, h.currency,
           pg_catalog.count(DISTINCT h.posted_gift_id) AS gifts,
           pg_catalog.sum(h.amount)::BIGINT AS amount,
           CASE WHEN pg_catalog.bool_and(h.words IS NOT NULL) THEN pg_catalog.max(h.words COLLATE "C") END AS words
      FROM held AS h
     GROUP BY h.fund_id, h.terms_key, h.currency
  ), awaited AS (
    SELECT s.fund_id, s.terms_key,
           CASE WHEN pg_catalog.bool_and(s.words IS NOT NULL) THEN pg_catalog.max(s.words COLLATE "C") END AS words,
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'currency', s.currency, 'gifts', s.gifts, 'amount', s.amount)
             ORDER BY s.currency COLLATE "C") AS money
      FROM summed AS s
     GROUP BY s.fund_id, s.terms_key
  ), decided AS (
    SELECT DISTINCT ON (d.fund_id, d.terms_key)
           d.fund_id, d.terms_key,
           CASE WHEN f.missionary_id IS NULL THEN t.words END AS words
      FROM private.accounting_terms_decisions AS d
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = d.tenant_id AND l.id = d.read_from_line_id
      JOIN public.funds AS f
        ON f.tenant_id = d.tenant_id AND f.id = d.fund_id
     CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
     WHERE d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
     ORDER BY d.fund_id, d.terms_key, d.version DESC
  )
  SELECT COALESCE(a.fund_id, d.fund_id),
         COALESCE(a.terms_key, d.terms_key),
         CASE WHEN a.terms_key IS NULL THEN d.words ELSE a.words END,
         COALESCE(a.money, '[]'::JSONB)
    FROM awaited AS a
    FULL JOIN decided AS d
      ON d.fund_id = a.fund_id AND d.terms_key = a.terms_key;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_terms_sets(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_terms_sets(UUID, UUID, DATE)
  TO tenant_guard;

DROP FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  v_text TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.approve_native_books(uuid,uuid,bigint,text,boolean,text,uuid,uuid)'::REGPROCEDURE);
  v_change RECORD;
BEGIN
  FOR v_change IN SELECT c.old_text, c.new_text FROM (VALUES
    ($old$  v_posted JSONB;
BEGIN
$old$,
     $new$  v_posted JSONB;
  v_zone TEXT;
BEGIN
$new$),
    ($old$  v_problem := (private.native_books_waiting_for(
$old$,
     $new$  -- The opening goes by the zone that these checks read, so nobody changes it before the end.
  SELECT COALESCE(le.tax_time_zone, 'UTC') INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
     FOR SHARE;

  -- The approval takes its time before it looks. What Giving records from here on is later, so
  -- the review asks about it.
  v_now := pg_catalog.clock_timestamp();

  -- A refund that Giving is recording right now can have an earlier time, and nobody sees it
  -- before Giving is done. Giving holds its message until then. A message that nobody works on
  -- stops nothing here. The inner block ends with an error on purpose: that lets go of the
  -- messages at once, so Giving never waits for an approval.
  IF pg_catalog.jsonb_exists(v_open.content::JSONB -> 'answers', 'package') THEN
    BEGIN
      PERFORM 1
         FROM public.stripe_connect_events AS e
        WHERE e.tenant_id = v_ctx.tenant_id
          AND e.processing_status = 'deferred'
          AND e.processing_outcome ->> 'outcome' = 'refund_claimed'
          AND COALESCE((
            SELECT d.legal_entity_id FROM public.donations AS d
             WHERE d.tenant_id = e.tenant_id
               AND d.provider_account_ref = e.provider_account_id
               AND d.livemode = e.livemode
               AND d.stripe_payment_intent_id = e.raw_payload #>> '{data,object,payment_intent}'
            ), v_entity) = v_entity
          FOR SHARE OF e NOWAIT;
      RAISE EXCEPTION USING ERRCODE = 'P7001';
    EXCEPTION
      WHEN lock_not_available THEN
        RETURN pg_catalog.jsonb_build_object(
          'outcome', 'refused', 'reason', 'gift_changes_unfinished');
      WHEN SQLSTATE 'P7001' THEN
        NULL;
    END;
  END IF;

  v_problem := (private.native_books_waiting_for(
$new$),
    ($old$  v_now := pg_catalog.clock_timestamp();

  INSERT INTO private.accounting_native_decisions (
$old$,
     $new$  INSERT INTO private.accounting_native_decisions (
$new$),
    ($old$    decided_at, decided_by, decided_by_assignment_id, command_id
  )
$old$,
     $new$    decided_at, decided_by, decided_by_assignment_id, command_id, tax_time_zone
  )
$new$),
    ($old$    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );
$old$,
     $new$    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id, v_zone
  );
$new$)
  ) AS c(old_text, new_text)
  LOOP
    IF pg_catalog.length(v_text) - pg_catalog.length(pg_catalog.replace(v_text, v_change.old_text, ''))
       <> pg_catalog.length(v_change.old_text) THEN
      RAISE EXCEPTION 'Unexpected tenant_guard.approve_native_books text';
    END IF;

    v_text := pg_catalog.replace(v_text, v_change.old_text, v_change.new_text);
  END LOOP;

  EXECUTE v_text;
END;
$patch$;

CREATE FUNCTION tenant_guard.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID,
  p_refunds JSONB DEFAULT NULL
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
  v_refunds BOOLEAN;
  v_ids UUID[];
  v_release private.accounting_releases;
  v_release_id UUID;
  v_periods DATE[];
  v_candidate RECORD;
  v_items JSONB;
  v_gift RECORD;
  v_admitted JSONB;
  v_intents UUID[];
  v_mapped RECORD;
  v_evidence TEXT;
  v_posting RECORD;
  v_posted JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.release');

  v_release_id := pg_catalog.gen_random_uuid();
  v_intents := ARRAY[]::UUID[];
  v_refunds := p_refunds IS NOT NULL;

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT u.id ORDER BY u.id) INTO v_ids
    FROM pg_catalog.unnest(CASE
           WHEN NOT v_refunds THEN p_posted_gift_ids
           WHEN private.accounting_refund_choices_valid(p_refunds) THEN ARRAY(
             SELECT (r.refund ->> 'refund_id')::UUID
               FROM pg_catalog.jsonb_array_elements(p_refunds) AS r(refund)) END) AS u(id);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_review_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR v_ids IS NULL
     OR (v_refunds AND p_posted_gift_ids IS NOT NULL)
     OR pg_catalog.array_position(v_ids, NULL) IS NOT NULL
     OR (NOT v_refunds
         AND pg_catalog.cardinality(v_ids) <> pg_catalog.cardinality(p_posted_gift_ids)) THEN
    RAISE EXCEPTION 'accounting_release_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(pg_catalog.regexp_replace(
      p_reason, '[[:space:][:cntrl:]]+', ' ', 'g')) END;
  v_problem := CASE
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
    WHEN v_refunds THEN
      CASE WHEN pg_catalog.cardinality(v_ids) > private.accounting_release_limit()
        THEN 'too_many_refunds' END
    WHEN (SELECT p.stopped_by FROM private.accounting_release_part(v_ctx.tenant_id, v_ids) AS p)
         IS NOT NULL THEN 'too_many_gifts'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', v_problem);
  END IF;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.release');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_intent:' || v_ctx.tenant_id::TEXT, 0)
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

  SELECT * INTO v_release
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.command_id = p_command_id;

  IF FOUND THEN
    IF (v_release.released_by = v_ctx.actor_id
        AND v_release.legal_entity_id = v_entity
        AND v_release.review_sha256 = p_review_sha256
        AND v_release.reason = v_reason
        AND v_release.holds = CASE WHEN v_refunds THEN 'refunds' ELSE 'gifts' END
        AND v_ids = (
          SELECT pg_catalog.array_agg(
                   COALESCE(i.source_fact_id, i.posted_gift_id)
                   ORDER BY COALESCE(i.source_fact_id, i.posted_gift_id))
            FROM private.accounting_release_gifts AS g
            JOIN private.accounting_posting_intents AS i
              ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.release_id = v_release.id)) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'release_id', v_release.id,
      'sequence', v_release.sequence
    );
  END IF;

  IF NOT v_refunds THEN
    SELECT pg_catalog.array_agg(DISTINCT
             pg_catalog.date_trunc('month', g.gift_date::TIMESTAMP)::DATE)
      INTO v_periods
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = v_ctx.tenant_id
       AND g.legal_entity_id = v_entity
       AND g.id = ANY (v_ids);

    IF v_periods IS NULL THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF pg_catalog.cardinality(v_periods) > 1 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
    END IF;
  END IF;

  PERFORM private.accounting_source_admission(
    v_ctx.tenant_id, v_entity, 'posted_contributions', 1, 'posted_contribution');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  IF v_refunds THEN
    SELECT * INTO v_candidate
      FROM private.accounting_refund_candidate(
        v_ctx.tenant_id, v_entity, v_ctx, NULL, NULL, p_refunds, TRUE, v_reason);

    IF pg_catalog.jsonb_array_length(v_candidate.months) > 1 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
    ELSIF v_candidate.native_preparation IS NOT NULL
          AND v_candidate.refunds = '[]'::JSONB THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF v_candidate.stopped_by = 'lines' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'too_many_refunds');
    END IF;

    v_periods := ARRAY[v_candidate.period_start];
    v_items := v_candidate.refunds;
  ELSE
    SELECT * INTO v_candidate
      FROM private.accounting_release_candidate(
        v_ctx.tenant_id, v_entity, v_ctx, v_periods[1], v_ids);
    v_items := v_candidate.gifts;
  END IF;

  IF v_candidate.blocks <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', v_candidate.blocks -> 0 -> 'reason');
  ELSIF v_candidate.content_sha256 IS DISTINCT FROM p_review_sha256
        OR pg_catalog.jsonb_array_length(v_items) <> pg_catalog.cardinality(v_ids)
        OR EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(v_items) AS g(gift)
           WHERE g.gift ->> 'state' <> 'in') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  BEGIN
    IF v_refunds THEN
      SELECT pg_catalog.array_agg(
               private.accounting_store_refund(
                 v_ctx.tenant_id, v_entity, v_candidate.policy_version, v_candidate.policy_sha256,
                 i.intent, pg_catalog.md5(
                   p_command_id::TEXT || ':' || (i.intent ->> 'refund_id'))::UUID)
               ORDER BY i.place)
        INTO v_intents
        FROM pg_catalog.jsonb_array_elements(v_candidate.intents) WITH ORDINALITY AS i(intent, place);

      SELECT NULL::TEXT AS content, NULL::TEXT AS content_sha256 INTO v_mapped;
    ELSE
      FOR v_gift IN
        SELECT (g.gift ->> 'posted_gift_id')::UUID AS posted_gift_id,
               (g.gift ->> 'revision')::INTEGER AS revision,
               g.gift ->> 'intent_sha256' AS intent_sha256,
               g.gift ->> 'effect_sha256' AS effect_sha256
          FROM pg_catalog.jsonb_array_elements(v_candidate.content::JSONB -> 'gifts')
               WITH ORDINALITY AS g(gift, place)
         ORDER BY g.place
      LOOP
        v_admitted := tenant_guard.admit_posted_gift_to_accounting(
          v_ctx.tenant_id, v_entity, v_gift.posted_gift_id, v_gift.revision,
          pg_catalog.md5(p_command_id::TEXT || ':' || v_gift.posted_gift_id::TEXT)::UUID);

        IF (v_admitted ->> 'outcome' = 'applied'
            AND v_admitted ->> 'intent_sha256' = v_gift.intent_sha256
            AND v_admitted ->> 'effect_sha256' = v_gift.effect_sha256) IS NOT TRUE THEN
          RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
        END IF;

        v_intents := v_intents || (v_admitted ->> 'posting_intent_id')::UUID;
      END LOOP;

      SELECT * INTO v_mapped
        FROM private.accounting_mapping_coverage(
          v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions',
          v_candidate.mapping_version, v_intents);

      IF v_mapped.outcome IS DISTINCT FROM 'covered' THEN
        RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
      END IF;
    END IF;

    INSERT INTO private.accounting_releases (
      id, tenant_id, legal_entity_id, sequence, destination, native_preparation, source_family,
      holds, period_start, currency, gift_count, amount, policy_version, mapping_version,
      review_content, review_sha256, mapping_coverage_content, mapping_coverage_sha256,
      reason, released_by, released_by_assignment_id, command_id
    )
    SELECT v_release_id, v_ctx.tenant_id, v_entity,
           COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                      WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity), 0) + 1,
           'core_ledger', v_candidate.native_preparation, 'posted_contributions',
           CASE WHEN v_refunds THEN 'refunds' ELSE 'gifts' END, v_periods[1],
           c.content ->> 'currency', pg_catalog.cardinality(v_intents),
           (c.content #>> '{totals,amount}')::BIGINT,
           v_candidate.policy_version, v_candidate.mapping_version,
           v_candidate.content, v_candidate.content_sha256, v_mapped.content, v_mapped.content_sha256,
           v_reason, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
      FROM (SELECT v_candidate.content::JSONB AS content) AS c
    RETURNING * INTO v_release;

    INSERT INTO private.accounting_release_gifts (
      tenant_id, release_id, legal_entity_id, currency, ordinal, posting_intent_id, posted_gift_id
    )
    SELECT v_ctx.tenant_id, v_release_id, v_entity, v_release.currency, u.place,
           i.id, i.posted_gift_id
      FROM pg_catalog.unnest(v_intents) WITH ORDINALITY AS u(id, place)
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = v_ctx.tenant_id AND i.id = u.id;

    -- Each gift or refund is an entry of its own. All Funds of the release first, in one order,
    -- or two of them could take theirs the other way round than Giving when it closes a Fund.
    PERFORM 1
       FROM public.funds AS f
      WHERE f.tenant_id = v_ctx.tenant_id
        AND f.id IN (
          SELECT l.fund_id FROM private.accounting_effect_lines AS l
           WHERE l.tenant_id = v_ctx.tenant_id AND l.posting_intent_id = ANY (v_intents))
      ORDER BY f.id
        FOR KEY SHARE;

    FOR v_posting IN
      SELECT i.id, COALESCE(i.source_fact_id, i.posted_gift_id) AS fact_id, i.accounting_date, (
               SELECT pg_catalog.jsonb_agg(
                        pg_catalog.jsonb_build_object(
                          'account_role', l.account_role,
                          'debit_amount', l.debit_amount,
                          'credit_amount', l.credit_amount,
                          'fund_id', l.fund_id,
                          'missionary_id', l.missionary_id,
                          'donor_restriction', l.donor_restriction)
                        ORDER BY l.ordinal)
                 FROM private.accounting_effect_lines AS l
                WHERE l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id) AS lines
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = v_ctx.tenant_id AND g.release_id = v_release_id
       ORDER BY g.ordinal
    LOOP
      v_posted := private.post_native_entry(
        v_ctx.tenant_id, v_entity, 'source_fact', v_ctx,
        pg_catalog.jsonb_build_object(
          'entry_date', v_posting.accounting_date,
          'entry_kind', 'release',
          'reason', v_reason,
          'posting_intent_id', v_posting.id,
          'lines', v_posting.lines),
        NULL,
        pg_catalog.md5(
          p_command_id::TEXT || ':entry:' || v_posting.fact_id::TEXT)::UUID,
        p_correlation_id);

      IF v_posted ->> 'outcome' <> 'applied' THEN
        RAISE EXCEPTION 'accounting_release_changed' USING ERRCODE = 'P1063';
      END IF;
    END LOOP;

    v_evidence := private.accounting_release_evidence(v_ctx.tenant_id, v_release_id);

    INSERT INTO private.accounting_evidence_artifacts (
      tenant_id, release_id, content, content_sha256
    )
    VALUES (
      v_ctx.tenant_id, v_release_id, v_evidence,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_evidence, 'UTF8')), 'hex')
    );
  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END;

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_release_created', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'release_id', v_release.id,
      'sequence', v_release.sequence,
      'period_start', v_release.period_start,
      CASE WHEN v_refunds THEN 'refund_count' ELSE 'gift_count' END, v_release.gift_count,
      'review_sha256', v_release.review_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'release_id', v_release.id,
    'sequence', v_release.sequence
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB)
  TO authenticated;

CREATE FUNCTION tenant_guard.read_accounting_refund_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_after_refund_id UUID,
  p_refunds JSONB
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
  v_candidate RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF NOT private.accounting_refund_choices_valid(COALESCE(p_refunds, '[]'::JSONB)) THEN
    RAISE EXCEPTION 'accounting_release_invalid'
      USING ERRCODE = '22023';
  END IF;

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

  SELECT * INTO v_candidate
    FROM private.accounting_refund_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, p_period_start, p_after_refund_id,
      COALESCE(p_refunds, '[]'::JSONB), FALSE, NULL);

  IF ('accounting.view' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires'
      USING ERRCODE = '42501';
  ELSIF v_candidate.native_preparation IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  ELSIF p_after_refund_id IS NOT NULL AND v_candidate.refunds = '[]'::JSONB AND NOT EXISTS (
    SELECT 1 FROM private.accounting_refund_facts(
      v_ctx.tenant_id, v_entity, v_candidate.opening_date, v_candidate.approved_at,
      ARRAY[p_after_refund_id], NULL, NULL) AS f
     WHERE f.refund_id IS NOT NULL
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'opening_date', v_candidate.opening_date,
    'in_the_opening', v_candidate.in_the_opening,
    'limit', private.accounting_release_limit(),
    'stopped_by', v_candidate.stopped_by,
    'next_after', v_candidate.next_after,
    'may_release', COALESCE(
      'accounting.release' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
    'may_choose', COALESCE(
      'accounting.adjust_closed_periods'
        = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
    'months', v_candidate.months,
    'period_start', v_candidate.period_start,
    'period_state', v_candidate.period_state,
    'policy_version', v_candidate.policy_version,
    'correction_version', v_candidate.correction_version,
    'mapping_version', v_candidate.mapping_version,
    'blocks', v_candidate.blocks,
    'refunds', v_candidate.refunds,
    'recorded', v_candidate.recorded,
    'shortfalls', private.accounting_funds_named(v_ctx.tenant_id, v_candidate.shortfalls),
    'review_sha256', v_candidate.content_sha256
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_refund_review(UUID, UUID, DATE, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_refund_review(UUID, UUID, DATE, UUID, JSONB)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_releases(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before_sequence BIGINT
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
  v_releases JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', r.id,
             'sequence', r.sequence,
             'holds', r.holds,
             'refund_totals', private.accounting_refund_totals(r.review_content::JSONB),
             'period_start', r.period_start,
             'currency', r.currency,
             'gift_count', r.gift_count,
             'amount', r.amount,
             'reason', r.reason,
             'released_at', r.released_at,
             'review_sha256', r.review_sha256,
             'released_by_name', NULLIF(
               private.profile_display_name(r.released_by), r.released_by::TEXT))
           ORDER BY r.sequence DESC), '[]'::JSONB)
    INTO v_releases
    FROM (
      SELECT * FROM private.accounting_releases AS a
       WHERE a.tenant_id = v_ctx.tenant_id
         AND a.legal_entity_id = v_entity
         AND (p_before_sequence IS NULL OR a.sequence < p_before_sequence)
       ORDER BY a.sequence DESC
       LIMIT 20
    ) AS r;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'releases', v_releases,
    'next_before', CASE
      WHEN (v_releases -> -1 ->> 'sequence')::BIGINT > 1 THEN v_releases -> -1 -> 'sequence'
    END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_releases(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_releases(UUID, UUID, BIGINT)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_release_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_after_posted_gift_id UUID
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
  v_opening DATE;
  v_months JSONB;
  v_period DATE;
  v_ids UUID[];
  v_after DATE;
  v_part RECORD;
  v_candidate RECORD;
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

  IF v_books.state <> 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  SELECT p.opening_date INTO v_opening
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = v_books.native_preparation;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'period_start', m.period_start,
             'state', private.native_period_state(
               v_ctx.tenant_id, v_entity, v_books.native_preparation, m.period_start),
             'posted', m.posted,
             'released', m.released)
           ORDER BY m.period_start), '[]'::JSONB)
    INTO v_months
    FROM (
      SELECT p.period_start, p.posted,
             COALESCE((
               SELECT pg_catalog.sum(r.gift_count)
                 FROM private.accounting_releases AS r
                WHERE r.tenant_id = v_ctx.tenant_id
                  AND r.legal_entity_id = v_entity
                  AND r.holds = 'gifts'
                  AND r.period_start = p.period_start), 0) AS released
        FROM (
          SELECT pg_catalog.date_trunc('month', g.gift_date::TIMESTAMP)::DATE AS period_start,
                 pg_catalog.count(*) AS posted
            FROM public.posted_gifts AS g
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.legal_entity_id = v_entity
             AND g.gift_date >= v_opening
           GROUP BY 1
        ) AS p
    ) AS m;

  SELECT (m.month ->> 'period_start')::DATE
    INTO v_period
    FROM pg_catalog.jsonb_array_elements(v_months) AS m(month)
   ORDER BY (m.month ->> 'period_start')::DATE = p_period_start DESC NULLS LAST,
            m.month -> 'posted' = m.month -> 'released',
            m.month ->> 'state' <> 'open',
            m.month ->> 'period_start'
   LIMIT 1;

  IF v_period IS NULL
     OR (p_period_start IS NOT NULL AND v_period <> p_period_start) THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', CASE WHEN v_period IS NULL THEN 'nothing_posted' ELSE 'month_not_found' END,
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'opening_date', v_opening
    );
  END IF;

  SELECT g.gift_date INTO v_after
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = v_ctx.tenant_id
     AND g.legal_entity_id = v_entity
     AND g.id = p_after_posted_gift_id;

  IF p_after_posted_gift_id IS NOT NULL AND v_after IS NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  SELECT COALESCE(pg_catalog.array_agg(n.id ORDER BY n.gift_date, n.id), ARRAY[]::UUID[])
    INTO v_ids
    FROM (
      SELECT g.id, g.gift_date
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.legal_entity_id = v_entity
         AND g.gift_date >= v_period
         AND g.gift_date < (v_period + INTERVAL '1 month')::DATE
         AND (v_after IS NULL OR (g.gift_date, g.id) > (v_after, p_after_posted_gift_id))
         AND NOT EXISTS (
           SELECT 1 FROM private.accounting_posting_intents AS i
            WHERE i.tenant_id = g.tenant_id
              AND i.posted_gift_id = g.id
              AND i.source_event = 'gift_posted')
       ORDER BY g.gift_date, g.id
       LIMIT private.accounting_release_limit() + 1
    ) AS n;

  SELECT * INTO v_part
    FROM private.accounting_release_part(v_ctx.tenant_id, v_ids);

  v_ids := v_ids[1:v_part.gift_count];

  SELECT * INTO v_candidate
    FROM private.accounting_release_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, v_period, v_ids);

  IF ('accounting.view' = ANY (authz.assignment_capabilities(v_ctx.assignment_id))) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: the caller does not hold the authority this command requires'
      USING ERRCODE = '42501';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'opening_date', v_opening,
    'limit', v_part.gift_limit,
    'line_limit', v_part.line_limit,
    'stopped_by', v_part.stopped_by,
    'may_release', COALESCE(
      'accounting.release' = ANY (authz.assignment_capabilities(v_ctx.assignment_id)), FALSE),
    'months', v_months,
    'before_opening', (
      SELECT pg_catalog.count(*)
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.legal_entity_id = v_entity
         AND g.gift_date < v_opening
         AND NOT g.recorded_outside_asym
    ),
    'period_start', v_period,
    'period_state', private.native_period_state(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, v_period),
    'source', (
      SELECT pg_catalog.jsonb_build_object(
               'status', s.status,
               'proved_at', h.proved_at,
               'valid_until', h.valid_until)
        FROM private.accounting_source_readiness(v_ctx.tenant_id, v_entity) AS s
        LEFT JOIN private.accounting_source_readiness_changes AS h
          ON h.tenant_id = v_ctx.tenant_id
         AND h.legal_entity_id = v_entity
         AND h.source_family = s.source_family
         AND h.revision = (
           SELECT e.revision FROM private.accounting_source_evidence(
             v_ctx.tenant_id, v_entity, s.source_family) AS e)
       WHERE s.source_family = 'posted_contributions'
    ),
    'policy_version', v_candidate.policy_version,
    'mapping_version', v_candidate.mapping_version,
    'mapping_policy_version', (
      SELECT v.policy_version
        FROM private.accounting_mapping_in_force(
          v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions') AS v
    ),
    'totals', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'currency', t.currency,
                 'posted', pg_catalog.jsonb_build_object('gifts', t.posted, 'amount', t.posted_amount),
                 'released', pg_catalog.jsonb_build_object('gifts', t.released, 'amount', t.released_amount),
                 'included', pg_catalog.jsonb_build_object('gifts', t.included, 'amount', t.included_amount),
                 'left_out', pg_catalog.jsonb_build_object('gifts', t.left_out, 'amount', t.left_out_amount),
                 'elsewhere', pg_catalog.jsonb_build_object(
                   'gifts', t.posted - t.released - t.included - t.left_out,
                   'amount', t.posted_amount - t.released_amount - t.included_amount - t.left_out_amount))
               ORDER BY t.currency COLLATE "C")
        FROM (
          SELECT g.currency,
                 pg_catalog.count(*) AS posted,
                 pg_catalog.sum(g.amount) AS posted_amount,
                 pg_catalog.max(COALESCE(r.gifts, 0)) AS released,
                 pg_catalog.max(COALESCE(r.amount, 0)) AS released_amount,
                 pg_catalog.count(*) FILTER (WHERE c.gift ->> 'state' = 'in') AS included,
                 COALESCE(pg_catalog.sum(g.amount) FILTER (WHERE c.gift ->> 'state' = 'in'), 0) AS included_amount,
                 pg_catalog.count(*) FILTER (WHERE c.gift ->> 'state' NOT IN ('in', 'released')) AS left_out,
                 COALESCE(pg_catalog.sum(g.amount) FILTER (WHERE c.gift ->> 'state' NOT IN ('in', 'released')), 0) AS left_out_amount
            FROM public.posted_gifts AS g
            LEFT JOIN (
              SELECT a.currency, pg_catalog.sum(a.gift_count) AS gifts,
                     pg_catalog.sum(a.amount) AS amount
                FROM private.accounting_releases AS a
               WHERE a.tenant_id = v_ctx.tenant_id
                 AND a.legal_entity_id = v_entity
                 AND a.holds = 'gifts'
                 AND a.period_start = v_period
               GROUP BY a.currency
            ) AS r
              ON r.currency = g.currency
            LEFT JOIN pg_catalog.jsonb_array_elements(v_candidate.gifts) AS c(gift)
              ON c.gift ->> 'posted_gift_id' = g.id::TEXT
           WHERE g.tenant_id = v_ctx.tenant_id
             AND g.legal_entity_id = v_entity
             AND g.gift_date >= v_period
             AND g.gift_date < (v_period + INTERVAL '1 month')::DATE
           GROUP BY g.currency
        ) AS t
    ),
    'blocks', v_candidate.blocks,
    'gifts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_id', c.gift -> 'posted_gift_id',
                 'contribution_id', g.donation_id,
                 'state', c.gift -> 'state',
                 'reason', c.gift -> 'reason',
                 'date', c.gift -> 'date',
                 'amount', c.gift -> 'amount',
                 'currency', c.gift -> 'currency',
                 'returned', c.gift -> 'returned',
                 'revision', c.gift -> 'revision')
               ORDER BY c.place), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(v_candidate.gifts)
               WITH ORDINALITY AS c(gift, place)
        LEFT JOIN public.posted_gifts AS g
          ON g.tenant_id = v_ctx.tenant_id
         AND g.id = (c.gift ->> 'posted_gift_id')::UUID
    ),
    'recorded', v_candidate.recorded,
    'review_sha256', v_candidate.content_sha256,
    'next_after', CASE WHEN v_part.stopped_by IS NOT NULL THEN v_ids[pg_catalog.cardinality(v_ids)] END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_release_review(UUID, UUID, DATE, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_release_id UUID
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
  v_release private.accounting_releases;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_release
    FROM private.accounting_releases AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_entity
     AND r.id = p_release_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'id', v_release.id,
    'sequence', v_release.sequence,
    'holds', v_release.holds,
    'refund_totals', private.accounting_refund_totals(v_release.review_content::JSONB),
    'period_start', v_release.period_start,
    'currency', v_release.currency,
    'gift_count', v_release.gift_count,
    'amount', v_release.amount,
    'reason', v_release.reason,
    'released_at', v_release.released_at,
    'released_by_name', NULLIF(
      private.profile_display_name(v_release.released_by), v_release.released_by::TEXT),
    'policy_version', v_release.policy_version,
    'mapping_version', v_release.mapping_version,
    'review_sha256', v_release.review_sha256,
    'evidence_sha256', (
      SELECT a.content_sha256 FROM private.accounting_evidence_artifacts AS a
       WHERE a.tenant_id = v_ctx.tenant_id AND a.release_id = v_release.id
    ),
    'shortfalls', private.accounting_funds_named(
      v_ctx.tenant_id,
      COALESCE(v_release.review_content::JSONB -> 'shortfalls', '[]'::JSONB)),
    'refunds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'refund_id', i.source_fact_id,
                 'event', i.source_event,
                 'posted_gift_id', g.posted_gift_id,
                 'contribution_id', p.donation_id,
                 'gift_date', p.gift_date,
                 'amount', i.amount,
                 'entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = g.posting_intent_id),
                 'gift_entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = i.gift_intent_id),
                 'dates', i.intent_content::JSONB -> 'dates')
               ORDER BY g.ordinal), '[]'::JSONB)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
        JOIN public.posted_gifts AS p
          ON p.tenant_id = g.tenant_id AND p.id = g.posted_gift_id
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.release_id = v_release.id
         AND i.source_event <> 'gift_posted'
    ),
    'gifts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_id', g.posted_gift_id,
                 'contribution_id', p.donation_id,
                 'entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = g.posting_intent_id),
                 'date', i.accounting_date,
                 'amount', i.amount,
                 'returned', COALESCE((
                   SELECT (b.back ->> 'amount')::BIGINT
                     FROM pg_catalog.jsonb_array_elements(
                            v_release.review_content::JSONB -> 'returned') AS b(back)
                    WHERE b.back ->> 'posted_gift_id' = g.posted_gift_id::TEXT), 0))
               ORDER BY g.ordinal), '[]'::JSONB)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
        JOIN public.posted_gifts AS p
          ON p.tenant_id = g.tenant_id AND p.id = g.posted_gift_id
       WHERE g.tenant_id = v_ctx.tenant_id AND g.release_id = v_release.id
         AND i.source_event = 'gift_posted'
    ),
    'recorded', (
      SELECT pg_catalog.jsonb_agg(
               s.line OPERATOR(pg_catalog.||) pg_catalog.jsonb_build_object(
                 'account', (
                   SELECT a.account OPERATOR(pg_catalog.-) 'role'
                     FROM pg_catalog.jsonb_array_elements(
                            v_release.review_content::JSONB -> 'accounts') AS a(account)
                    WHERE a.account ->> 'role' = s.line ->> 'role'),
                 'fund_name', (
                   SELECT f.name FROM public.funds AS f
                    WHERE f.tenant_id = v_ctx.tenant_id
                      AND f.id = (s.line ->> 'fund_id')::UUID
                      AND f.missionary_id IS NULL
                      AND f.fund_kind <> 'missionary'))
               ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(
               private.accounting_release_lines(v_ctx.tenant_id, v_release.id))
               WITH ORDINALITY AS s(line, place)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_release(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_release(UUID, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID,
  p_refunds JSONB DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.create_accounting_release(
    p_tenant_id, p_legal_entity_id, p_posted_gift_ids, p_review_sha256, p_reason, p_command_id,
    p_correlation_id, p_refunds
  );
$$;

REVOKE ALL ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB)
  TO authenticated;

COMMENT ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB) IS
  'Releases up to 100 gifts of one month, or up to 100 refunds and returns of one month, exactly as reviewed, and posts their entries. Either p_posted_gift_ids or p_refunds, never both (AL-1063, AL-1091).';

CREATE FUNCTION public.read_accounting_refund_review(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_after_refund_id UUID,
  p_refunds JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_refund_review(
    p_tenant_id, p_legal_entity_id, p_period_start, p_after_refund_id, p_refunds
  );
$$;

REVOKE ALL ON FUNCTION public.read_accounting_refund_review(UUID, UUID, DATE, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_refund_review(UUID, UUID, DATE, UUID, JSONB)
  TO authenticated;

COMMENT ON FUNCTION public.read_accounting_refund_review(UUID, UUID, DATE, UUID, JSONB) IS
  'What the next release of refunds would record: refunds and returns that wait, why one waits, the choice a person has where the correction rules ask for one, and the lines, shortfalls and digest of the month at hand (AL-1091).';

NOTIFY pgrst, 'reload schema';

COMMIT;
