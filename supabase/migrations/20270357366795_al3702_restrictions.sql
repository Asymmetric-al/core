-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, or restate the exclusions of functions this file replaces, whose callers are granted again in the same transaction. decide_accounting_donor_terms is dropped and created again in the same transaction with two more arguments that have defaults, so a call with the names it had still works. private.accounting_restricted_balances(uuid, uuid, bigint, uuid[]) is replaced in the same transaction by private.accounting_restriction_shortfalls(uuid, uuid, bigint, jsonb, boolean), whose only callers are private functions updated in the same transaction. The check on private.accounting_entries.origin is replaced by a wider one in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The columns, checks and indexes go on private.accounting_entry_lines and private.accounting_entries while both are empty: the same transaction refuses to go on when it finds an entry. private.accounting_terms_decisions has one row for each decision of a person, so its check reads a few rows. No entity can have books in Asym yet, so nobody waits for the locks.
-- AL-3702 (native fund accounting, tasks 7.1 and 7.2, first part): what each donor
-- restriction still holds, how it ends, and the entry that releases it.
--
-- 1. A restriction is one set of donor terms in one Fund, by the key that decisions on
--    donor terms already use (with missionary: before it for gifts toward missionaries),
--    or one line with donor restrictions of the opening package (opening:<line>). Every
--    line with donor restrictions names exactly one in restriction_key, and a constraint
--    trigger proves at commit, for every role, that the key is the one the source froze.
--    What a restriction holds is the sum of its lines and is stored nowhere.
-- 2. No entry can exist yet, so this file refuses to run when it finds one and gives no
--    earlier line a key. An entry with a restriction has the text native_entry.v5. Every
--    other entry keeps native_entry.v4, so texts written before prove byte for byte.
-- 3. How a restriction ends is a person's decision, one more part of the decision on the
--    donor terms: ends_by and ends_on. For an opening line it follows from the answers of
--    the package: a perpetual one never ends, one with a last day ends when its purpose
--    is met and that day has passed, any other when its purpose is met.
--    private.native_restriction_ends(...) is the one reading of both. A restriction that
--    nobody decided holds its money and releases nothing. ends_on is the last day that the
--    restriction lasts; the day after is the first on which money can be released.
-- 4. A release is one entry in the restricted Fund, origin restriction_release, on the
--    account release_from_restriction only: out of with donor restrictions, into without.
--    Each restricted line names its evidence: a posted expense line, a posted asset line
--    with the day it was placed in service, or the last day that has passed. The expense
--    may be in another Fund of the same entity.
-- 5. Two limits, both under accounting_books:<tenant>. Releases that name one line can't
--    exceed what is left of it after its corrections. No restriction goes below zero on
--    the day of the entry or on any later day. Only what Giving takes back may push one
--    below: it always posts, and the page shows the shortfall. A correction that lowers an
--    expense always posts too, and the release that rests on more than is left is listed.
-- 6. What is due is one private function, private.native_releases_due(...). The page
--    shows it as a list of work. The final closing of a month (task 3.2) needs its own
--    question with a date.
--    The restriction that ends first is suggested first; two without a last day are
--    suggested by age. Taking another than one with an earlier last day is refused unless
--    the caller says so (other_order), and then the reason of the entry carries why.
-- 7. Whether an expense from before the gift can be used is the policy choice
--    earlier_expense. While it is not decided such an expense is refused and not suggested.
-- 8. private.accounting_release_reviews holds, append-only, why something that is due is
--    not released: who, when and the reason. The newest one counts, and open_again takes
--    it back.
-- 9. A release is undone by its exact reversal, like every entry. That frees the expense
--    and fills the restriction again. The reversal of a release keeps the origin, so the
--    same limits apply on its day and later. A release can't be adjusted.
-- 10. The rights are those that exist: accounting.view reads, accounting.manage_setup
--    releases and reviews, and accounting.confirm_policy decides how terms end. Where the
--    organization asks for a second person nobody releases yet (second_person_needed), as
--    for entries by hand. No answer holds the donor, the words of a donor or a missionary.
--
-- A new kind of source fact needs its restriction in private.native_line_restrictions(...)
-- and nowhere else. A refund, and the return of a refund that failed, moves the restriction
-- of its gift, read from the eligibility that the gift's own intent froze. A gift in the
-- opening is held under one of the opening's restrictions and nothing says which, so its
-- refund waits (opening_restriction_unknown) and the others of the release post. For that
-- this file replaces private.accounting_refund_candidate(...) and
-- private.accounting_refund_release_complete(...) of AL-1091, and replaces
-- private.accounting_restricted_balances(...) with private.accounting_restriction_shortfalls(...)
-- so both review and commit check flag shortfalls per restriction key instead of summing
-- across unrelated restrictions in the same Fund.
-- private.native_books_can_start still answers no, so no organization reaches this.
--
-- Locks. A release takes the locks of an entry by hand in their agreed order and no new
-- one. A review holds accounting_books:<tenant> exclusively. This file takes ACCESS
-- EXCLUSIVE on private.accounting_entries, private.accounting_entry_lines and
-- private.accounting_terms_decisions. lock_timeout = '5s' stops rather than queue behind
-- traffic.
--
-- The application before this change keeps working: a decision on donor terms without the
-- two new arguments leaves the end undecided. It can't read an entry with the new origin,
-- and nobody can make one before the new application is live.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- ADD COLUMN restriction_key with SQLSTATE 42701 (duplicate_column), or earlier with
-- 23514 when an entry exists, and changes nothing. Whether the file has committed:
-- SELECT to_regclass('private.accounting_release_reviews') IS NOT NULL;
-- Down: rollback_20270357366795_al3702_restrictions.sql, which refuses while an entry, a
-- review or a decision on how a restriction ends exists.


BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_entries, private.accounting_entry_lines IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold entries whose lines name no restriction; give them one first'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_entries
  DROP CONSTRAINT accounting_entries_origin_check,
  ADD CONSTRAINT accounting_entries_origin_check
    CHECK (origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release'));

ALTER TABLE private.accounting_entry_lines
  ADD COLUMN restriction_key TEXT,
  ADD COLUMN evidence_entry_id UUID,
  ADD COLUMN evidence_ordinal INTEGER,
  ADD COLUMN evidence_on DATE,
  ADD CONSTRAINT accounting_entry_lines_restriction_check CHECK (
    (donor_restriction = 'with_donor_restrictions') = (restriction_key IS NOT NULL)
    AND (restriction_key IS NULL OR restriction_key
      ~ '^((missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$')),
  ADD CONSTRAINT accounting_entry_lines_evidence_check CHECK (
    pg_catalog.num_nonnulls(evidence_entry_id, evidence_ordinal) IN (0, 2)
    AND (account_role = 'release_from_restriction' AND restriction_key IS NOT NULL)
      = (pg_catalog.num_nonnulls(evidence_entry_id, evidence_on) > 0)),
  ADD CONSTRAINT accounting_entry_lines_evidence_fk
    FOREIGN KEY (tenant_id, evidence_entry_id, evidence_ordinal)
    REFERENCES private.accounting_entry_lines (tenant_id, entry_id, ordinal) ON DELETE RESTRICT;

CREATE INDEX accounting_entry_lines_restriction_idx
  ON private.accounting_entry_lines (tenant_id, fund_id, restriction_key)
  WHERE restriction_key IS NOT NULL;
CREATE INDEX accounting_entry_lines_evidence_idx
  ON private.accounting_entry_lines (tenant_id, evidence_entry_id, evidence_ordinal)
  WHERE evidence_entry_id IS NOT NULL;

COMMENT ON COLUMN private.accounting_entry_lines.restriction_key IS
  'Which donor restriction of the Fund this line belongs to: the set of donor terms of the gift, or opening: with the line of the opening package. Every line with donor restrictions has one, and no other line. The balance of a restriction is the sum of its lines and is stored nowhere (AL-3702).';
COMMENT ON COLUMN private.accounting_entry_lines.evidence_entry_id IS
  'With evidence_ordinal: the posted expense or asset line that this release from a restriction rests on (AL-3702).';
COMMENT ON COLUMN private.accounting_entry_lines.evidence_ordinal IS
  'See evidence_entry_id (AL-3702).';
COMMENT ON COLUMN private.accounting_entry_lines.evidence_on IS
  'For a release: the day the asset was placed in service, or, without a line, the last day of the restriction, which has passed (AL-3702).';

ALTER TABLE private.accounting_terms_decisions
  ADD COLUMN ends_by TEXT,
  ADD COLUMN ends_on DATE,
  ADD CONSTRAINT accounting_terms_decisions_ends_check CHECK (
    CASE WHEN ends_by IS NULL THEN ends_on IS NULL
         ELSE donor_restriction = 'with_donor_restrictions'
              AND ends_by IN ('purpose', 'date', 'purpose_and_date', 'placed_in_service', 'never')
              AND (ends_by IN ('date', 'purpose_and_date')) = (ends_on IS NOT NULL)
              AND (ends_on IS NULL OR ends_on BETWEEN '1900-01-01' AND '9999-12-31')
    END);

COMMENT ON COLUMN private.accounting_terms_decisions.ends_by IS
  'How the restriction of these terms ends: purpose, date, purpose_and_date (the later of the two), placed_in_service or never. NULL: nobody decided it yet, and nothing can be released (AL-3702).';
COMMENT ON COLUMN private.accounting_terms_decisions.ends_on IS
  'The last day the restriction lasts, for an end by date. Money can be released from the day after (AL-3702).';

CREATE TABLE private.accounting_release_reviews (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  native_preparation BIGINT NOT NULL,
  sequence BIGINT NOT NULL
    CONSTRAINT accounting_release_reviews_sequence_check CHECK (sequence >= 1),
  finding TEXT NOT NULL
    CONSTRAINT accounting_release_reviews_finding_check
      CHECK (finding IN ('other_source', 'not_released', 'open_again')),
  fund_id UUID,
  restriction_key TEXT,
  evidence_entry_id UUID,
  evidence_ordinal INTEGER,
  amount BIGINT,
  reason TEXT NOT NULL
    CONSTRAINT accounting_release_reviews_reason_check CHECK (
      reason ~ '[^[:space:]]' AND reason !~ '[[:cntrl:]]'
      AND pg_catalog.char_length(reason) <= 500),
  reviewed_at TIMESTAMPTZ NOT NULL,
  reviewed_by UUID NOT NULL,
  reviewed_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, native_preparation, sequence),
  CONSTRAINT accounting_release_reviews_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_release_reviews_subject_check CHECK (
    pg_catalog.num_nonnulls(fund_id, restriction_key) IN (0, 2)
    AND pg_catalog.num_nonnulls(evidence_entry_id, evidence_ordinal) IN (0, 2)
    AND pg_catalog.num_nonnulls(fund_id, evidence_entry_id) > 0
    AND CASE finding
          WHEN 'other_source' THEN fund_id IS NULL
          WHEN 'not_released' THEN fund_id IS NOT NULL
          ELSE TRUE END
    AND (amount IS NOT NULL) = (finding = 'not_released' AND evidence_entry_id IS NULL)
    AND (amount IS NULL OR amount > 0)),
  CONSTRAINT accounting_release_reviews_books_fk
    FOREIGN KEY (tenant_id, legal_entity_id, native_preparation)
    REFERENCES private.accounting_destinations
      (tenant_id, legal_entity_id, native_preparation) ON DELETE RESTRICT,
  CONSTRAINT accounting_release_reviews_fund_fk
    FOREIGN KEY (tenant_id, fund_id, legal_entity_id)
    REFERENCES public.funds (tenant_id, id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_release_reviews_evidence_fk
    FOREIGN KEY (tenant_id, evidence_entry_id, evidence_ordinal)
    REFERENCES private.accounting_entry_lines (tenant_id, entry_id, ordinal) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_release_reviews OWNER TO postgres;
ALTER TABLE private.accounting_release_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_release_reviews FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_release_reviews
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_release_reviews TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_release_reviews
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_release_reviews_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_release_reviews
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_release_reviews
  ENABLE ALWAYS TRIGGER accounting_release_reviews_no_mutate;

CREATE TRIGGER accounting_release_reviews_no_truncate
  BEFORE TRUNCATE ON private.accounting_release_reviews
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_release_reviews
  ENABLE ALWAYS TRIGGER accounting_release_reviews_no_truncate;

COMMENT ON TABLE private.accounting_release_reviews IS
  'Why something that could be released from a donor restriction is not, append-only: an expense that another source paid (other_source), or a restriction that a person keeps apart from one expense or from the end of its time (not_released), each with a name and a reason. open_again takes the newest one back. amount is what was due when somebody left a dated restriction alone; an entry posted after reviewed_at that adds money to the restriction makes it due again (AL-3702).';

CREATE FUNCTION private.native_line_restrictions(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_origin TEXT,
  p_posting_intent_id UUID
)
RETURNS TABLE (ordinal INTEGER, restriction_key TEXT)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT c.covered_by_ordinal, a.answer ->> 'terms_key'
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_posting_intents AS g
      ON g.tenant_id = i.tenant_id
     AND g.id = COALESCE(i.gift_intent_id, i.id)
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
           g.intent_content::JSONB #> '{eligibility,lines}') AS a(answer)
    JOIN private.accounting_coverage_units AS c
      ON c.tenant_id = i.tenant_id
     AND c.posting_intent_id = i.id
     AND c.posted_gift_line_id = (a.answer ->> 'posted_gift_line_id')::UUID
   WHERE p_origin = 'source_fact'
     AND i.tenant_id = p_tenant_id
     AND i.legal_entity_id = p_legal_entity_id
     AND i.id = p_posting_intent_id
     AND a.answer ->> 'terms_key' IS NOT NULL
  UNION ALL
  SELECT o.ordinal, 'opening:' || o.line
    FROM private.accounting_native_preparations AS p
   CROSS JOIN LATERAL private.native_opening_lines(p.content::JSONB -> 'answers') AS o
   WHERE p_origin = 'opening'
     AND p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation
     AND o.account_role = 'net_assets_with_donor_restrictions';
$$;
ALTER FUNCTION private.native_line_restrictions(UUID, UUID, BIGINT, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_line_restrictions(UUID, UUID, BIGINT, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_line_restrictions(UUID, UUID, BIGINT, TEXT, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.native_line_restrictions(UUID, UUID, BIGINT, TEXT, UUID) IS
  'Which restriction each line of an entry belongs to when the entry comes from a source and nobody names it: the donor terms that the posting intent of the gift froze for the gift line, also for a refund of that gift and for its return, or the line of the opening package. A new kind of source fact adds its lines here and nowhere else (AL-3702).';

CREATE FUNCTION private.native_restriction_ends(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT
)
RETURNS TABLE (
  fund_id UUID,
  restriction_key TEXT,
  version BIGINT,
  restricted BOOLEAN,
  ends_by TEXT,
  ends_on DATE,
  purpose TEXT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 100
SET search_path = ''
AS $$
  (SELECT DISTINCT ON (d.fund_id, d.terms_key)
          d.fund_id, d.terms_key, d.version,
          d.donor_restriction = 'with_donor_restrictions', d.ends_by, d.ends_on, NULL::TEXT
     FROM private.accounting_terms_decisions AS d
    WHERE d.tenant_id = p_tenant_id
      AND d.legal_entity_id = p_legal_entity_id
    ORDER BY d.fund_id, d.terms_key, d.version DESC)
  UNION ALL
  SELECT NULL::UUID, 'opening:' || l.line, NULL::BIGINT, TRUE,
         CASE WHEN l.perpetual THEN 'never'
              WHEN l.ends_on IS NOT NULL THEN 'purpose_and_date'
              WHEN l.perpetual IS FALSE THEN 'purpose' END,
         l.ends_on, l.purpose
    FROM private.accounting_native_preparations AS p
   CROSS JOIN LATERAL private.native_package_lines(p.content::JSONB -> 'answers') AS l
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation
     AND l.account_role = 'net_assets_with_donor_restrictions';
$$;
ALTER FUNCTION private.native_restriction_ends(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_restriction_ends(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_restriction_ends(UUID, UUID, BIGINT) TO tenant_guard;

COMMENT ON FUNCTION private.native_restriction_ends(UUID, UUID, BIGINT) IS
  'How each donor restriction ends, one reading for both sources: the newest decision on donor terms, and the restricted lines of the opening package. ends_on is the last day the restriction lasts. A line of an opening has no Fund here: its restriction keeps its key wherever its money is (AL-3702).';

CREATE FUNCTION private.native_restriction_is_known(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_fund_id UUID,
  p_restriction_key TEXT,
  p_apart_from UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
           SELECT 1
             FROM private.accounting_entry_lines AS l
             JOIN private.accounting_entries AS e
               ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
            WHERE l.tenant_id = p_tenant_id
              AND l.fund_id = p_fund_id
              AND l.restriction_key = p_restriction_key
              AND e.legal_entity_id = p_legal_entity_id
              AND e.native_preparation = p_native_preparation
              AND e.id IS DISTINCT FROM p_apart_from
         )
      OR COALESCE((
           SELECT d.donor_restriction = 'with_donor_restrictions'
             FROM private.accounting_terms_decisions AS d
            WHERE d.tenant_id = p_tenant_id
              AND d.legal_entity_id = p_legal_entity_id
              AND d.fund_id = p_fund_id
              AND d.terms_key = p_restriction_key
            ORDER BY d.version DESC
            LIMIT 1
         ), FALSE);
$$;
ALTER FUNCTION private.native_restriction_is_known(UUID, UUID, BIGINT, UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_restriction_is_known(UUID, UUID, BIGINT, UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_restriction_is_known(UUID, UUID, BIGINT, UUID, TEXT, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.native_restriction_is_known(UUID, UUID, BIGINT, UUID, TEXT, UUID) IS
  'Whether a Fund has this donor restriction: money was booked under it, or the newest decision on these donor terms says that they restrict (AL-3702).';

CREATE FUNCTION private.native_restriction_balances(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_fund_id UUID,
  p_restriction_key TEXT,
  p_pending JSONB
)
RETURNS TABLE (
  fund_id UUID,
  restriction_key TEXT,
  when_spent BOOLEAN,
  day DATE,
  balance BIGINT,
  lowest BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
ROWS 1000
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET jit = off
AS $$
#variable_conflict use_column
BEGIN
  RETURN QUERY
  WITH change AS (
    SELECT l.fund_id, l.restriction_key, e.entry_date AS booked_on,
           COALESCE(s.entry_date, e.entry_date) AS spent_on,
           COALESCE(l.credit_amount, -l.debit_amount) AS amount
      FROM private.accounting_entry_lines AS l
      JOIN private.accounting_entries AS e
        ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
      LEFT JOIN private.accounting_entries AS s
        ON s.tenant_id = l.tenant_id AND s.id = l.evidence_entry_id
     WHERE l.tenant_id = p_tenant_id
       AND l.restriction_key IS NOT NULL
       AND (p_fund_id IS NULL OR l.fund_id = p_fund_id)
       AND (p_restriction_key IS NULL OR l.restriction_key = p_restriction_key)
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
    UNION ALL
    SELECT n.fund_id, n.restriction_key, n.booked_on, n.spent_on, n.amount
      FROM pg_catalog.jsonb_to_recordset(p_pending) AS n(
             fund_id UUID, restriction_key TEXT, booked_on DATE, spent_on DATE, amount BIGINT)
     WHERE (p_fund_id IS NULL OR n.fund_id = p_fund_id)
       AND (p_restriction_key IS NULL OR n.restriction_key = p_restriction_key)
  ), daily AS (
    SELECT c.fund_id, c.restriction_key, d.when_spent, d.day, pg_catalog.sum(c.amount) AS amount
      FROM change AS c
     CROSS JOIN LATERAL (VALUES (FALSE, c.booked_on), (TRUE, c.spent_on)) AS d(when_spent, day)
     GROUP BY c.fund_id, c.restriction_key, d.when_spent, d.day
  ), running AS (
    SELECT d.fund_id, d.restriction_key, d.when_spent, d.day,
           pg_catalog.sum(d.amount) OVER (
             PARTITION BY d.fund_id, d.restriction_key, d.when_spent ORDER BY d.day)::BIGINT AS balance
      FROM daily AS d
  )
  SELECT r.fund_id, r.restriction_key, r.when_spent, r.day, r.balance,
         pg_catalog.min(r.balance) OVER (
           PARTITION BY r.fund_id, r.restriction_key, r.when_spent
           ORDER BY r.day DESC ROWS UNBOUNDED PRECEDING)
    FROM running AS r;
END;
$$;
ALTER FUNCTION private.native_restriction_balances(UUID, UUID, BIGINT, UUID, TEXT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_restriction_balances(UUID, UUID, BIGINT, UUID, TEXT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_restriction_balances(UUID, UUID, BIGINT, UUID, TEXT, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_restriction_balances(UUID, UUID, BIGINT, UUID, TEXT, JSONB) IS
  'What each donor restriction holds after each day that changed it, worked out from the posted lines, and the lowest it holds on that day or later. when_spent counts a release on the day of the expense it names instead of its own day, which tells whether the money was there when it was spent. p_pending adds lines that are not posted yet (AL-3702).';

CREATE FUNCTION private.accounting_restriction_shortfalls(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_changes JSONB,
  p_already_posted BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH lowered AS (
    SELECT c.fund_id, c.restriction_key, pg_catalog.sum(c.net)::BIGINT AS change
      FROM pg_catalog.jsonb_to_recordset(COALESCE(p_changes, '[]'::JSONB)) AS c(
             fund_id UUID, restriction_key TEXT, net BIGINT)
     WHERE c.restriction_key IS NOT NULL
     GROUP BY c.fund_id, c.restriction_key
    HAVING pg_catalog.sum(c.net) < 0
  ), after_release AS (
    SELECT l.fund_id, l.restriction_key,
           COALESCE((
             SELECT pg_catalog.sum(COALESCE(e_line.credit_amount, -e_line.debit_amount))
               FROM private.accounting_entry_lines AS e_line
               JOIN private.accounting_entries AS e
                 ON e.tenant_id = e_line.tenant_id AND e.id = e_line.entry_id
              WHERE e_line.tenant_id = p_tenant_id
                AND e_line.fund_id = l.fund_id
                AND e_line.restriction_key IS NOT NULL
                AND e_line.restriction_key = l.restriction_key
                AND e.legal_entity_id = p_legal_entity_id
                AND e.native_preparation = p_native_preparation), 0)::BIGINT
           + CASE WHEN p_already_posted THEN 0 ELSE l.change END AS balance
      FROM lowered AS l
  ), per_fund AS (
    SELECT a.fund_id, pg_catalog.sum(-a.balance)::BIGINT AS amount
      FROM after_release AS a
     WHERE a.balance < 0
     GROUP BY a.fund_id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object('fund_id', f.fund_id, 'amount', f.amount)
           ORDER BY f.fund_id), '[]'::JSONB)
    FROM per_fund AS f;
$$;
ALTER FUNCTION private.accounting_restriction_shortfalls(UUID, UUID, BIGINT, JSONB, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_restriction_shortfalls(UUID, UUID, BIGINT, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_restriction_shortfalls(UUID, UUID, BIGINT, JSONB, BOOLEAN)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_restriction_shortfalls(UUID, UUID, BIGINT, JSONB, BOOLEAN) IS
  'For every Fund and restriction key that a release lowers, what that restriction stands at afterwards; if below zero, the whole negative amount counts, summed per Fund. Untouched restrictions neither add to nor hide a shortfall. Used by both private.accounting_refund_candidate (p_already_posted = FALSE) and private.accounting_refund_release_complete (p_already_posted = TRUE) (AL-1091, AL-3702).';

CREATE FUNCTION private.native_release_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_entry_ids UUID[],
  p_fund_id UUID,
  p_pending JSONB,
  p_on DATE
)
RETURNS TABLE (
  entry_id UUID,
  ordinal INTEGER,
  kind TEXT,
  entry_date DATE,
  fund_id UUID,
  account_id UUID,
  amount BIGINT,
  released BIGINT,
  remaining BIGINT,
  first_entry_id UUID,
  shared BOOLEAN,
  of_line BIGINT,
  of_account BIGINT,
  of_kind BIGINT,
  of_entry BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
ROWS 1000
SET search_path = ''
SET plan_cache_mode = force_custom_plan
SET enable_nestloop = off
SET jit = off
AS $$
#variable_conflict use_column
DECLARE
  v_on DATE := COALESCE(p_on, 'infinity');
  v_first UUID[];
  v_roles TEXT[] := ARRAY(
    SELECT r.account_role FROM private.accounting_account_roles() AS r
     WHERE r.account_class = 'expense'
        OR r.account_role IN ('property_and_equipment', 'accumulated_depreciation'));
BEGIN
  IF p_entry_ids IS NOT NULL THEN
    WITH RECURSIVE up AS (
      SELECT e.id, e.corrects_entry_id
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = p_tenant_id AND e.id = ANY (p_entry_ids)
      UNION
      SELECT e.id, e.corrects_entry_id
        FROM up
        JOIN private.accounting_entries AS e
          ON e.tenant_id = p_tenant_id AND e.id = up.corrects_entry_id
    )
    SELECT COALESCE(pg_catalog.array_agg(up.id), '{}') INTO v_first
      FROM up WHERE up.corrects_entry_id IS NULL;
  END IF;

  RETURN QUERY
  WITH RECURSIVE chain AS (
    SELECT e.id AS first_id, e.id
      FROM (
        SELECT n.corrects_entry_id AS id
          FROM private.accounting_entries AS n
         WHERE v_first IS NULL
           AND n.tenant_id = p_tenant_id
           AND n.corrects_entry_id IS NOT NULL
        UNION ALL
        SELECT f.id FROM pg_catalog.unnest(v_first) AS f(id)
      ) AS f
      JOIN private.accounting_entries AS e
        ON e.tenant_id = p_tenant_id AND e.id = f.id
     WHERE e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
       AND e.corrects_entry_id IS NULL
    UNION ALL
    SELECT chain.first_id, n.id
      FROM chain
      JOIN private.accounting_entries AS n
        ON n.tenant_id = p_tenant_id AND n.corrects_entry_id = chain.id
  ), line AS (
    SELECT COALESCE(c.first_id, l.entry_id) AS first_id, l.entry_id, l.ordinal, e.entry_date,
           l.fund_id, l.account_id, l.account_role,
           CASE WHEN l.account_role = 'property_and_equipment' THEN 'asset' ELSE 'expense' END AS kind,
           COALESCE(l.debit_amount, -l.credit_amount) AS cost
      FROM private.accounting_entry_lines AS l
      JOIN private.accounting_entries AS e
        ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
      LEFT JOIN chain AS c ON c.id = l.entry_id
     WHERE l.tenant_id = p_tenant_id
       AND l.account_role = ANY (v_roles)
       AND (p_fund_id IS NULL OR l.fund_id = p_fund_id)
       AND (v_first IS NULL OR l.entry_id IN (SELECT k.id FROM chain AS k))
       AND e.legal_entity_id = p_legal_entity_id
       AND e.native_preparation = p_native_preparation
  ), marked AS (
    SELECT l.*, pg_catalog.bool_or(l.cost < 0) OVER (
             PARTITION BY l.first_id, l.fund_id) AS shared
      FROM line AS l
  ), used AS (
    SELECT u.entry_id, u.ordinal, u.day, pg_catalog.sum(u.amount) AS amount
      FROM (
        SELECT l.evidence_entry_id AS entry_id, l.evidence_ordinal AS ordinal,
               GREATEST(e.entry_date, v_on) AS day,
               COALESCE(l.debit_amount, -l.credit_amount) AS amount
          FROM private.accounting_entry_lines AS l
          JOIN private.accounting_entries AS e
            ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
         WHERE l.tenant_id = p_tenant_id
           AND l.evidence_entry_id IS NOT NULL
           AND (v_first IS NULL OR l.evidence_entry_id IN (SELECT k.id FROM chain AS k))
        UNION ALL
        SELECT n.entry_id, n.ordinal, v_on, n.amount
          FROM pg_catalog.jsonb_to_recordset(p_pending) AS n(
                 entry_id UUID, ordinal INTEGER, amount BIGINT)
      ) AS u
     GROUP BY u.entry_id, u.ordinal, u.day
  ), taken AS (
    SELECT r.entry_id, r.ordinal, pg_catalog.sum(r.amount) AS released,
           GREATEST(pg_catalog.max(r.so_far), 0) AS most
      FROM (
        SELECT u.*, pg_catalog.sum(u.amount) OVER (
                 PARTITION BY u.entry_id, u.ordinal ORDER BY u.day) AS so_far
          FROM used AS u
      ) AS r
     GROUP BY r.entry_id, r.ordinal
  ), moved AS (
    SELECT m.first_id, m.fund_id, m.kind, m.account_id, m.entry_id, m.ordinal, TRUE AS own,
           GREATEST(m.entry_date, v_on) AS day, m.cost AS amount
      FROM marked AS m
     WHERE m.shared
    UNION ALL
    SELECT m.first_id, m.fund_id, m.kind, m.account_id, m.entry_id, m.ordinal, FALSE,
           u.day, -u.amount
      FROM marked AS m
      JOIN used AS u ON u.entry_id = m.entry_id AND u.ordinal = m.ordinal
     WHERE m.shared
  ), running AS (
    SELECT v.*,
           pg_catalog.sum(v.amount) OVER (
             PARTITION BY v.first_id, v.fund_id, v.kind, v.account_id ORDER BY v.day) AS of_account,
           pg_catalog.sum(v.amount) OVER (
             PARTITION BY v.first_id, v.fund_id, v.kind ORDER BY v.day) AS of_kind,
           pg_catalog.sum(v.amount) OVER (
             PARTITION BY v.first_id, v.fund_id ORDER BY v.day) AS of_entry
      FROM moved AS v
  ), lowest AS (
    SELECT r.entry_id, r.ordinal, r.own,
           pg_catalog.min(r.of_account) OVER (
             PARTITION BY r.first_id, r.fund_id, r.kind, r.account_id) AS of_account,
           pg_catalog.min(r.of_kind) OVER (
             PARTITION BY r.first_id, r.fund_id, r.kind) AS of_kind,
           pg_catalog.min(r.of_entry) OVER (
             PARTITION BY r.first_id, r.fund_id) AS of_entry
      FROM running AS r
  )
  SELECT m.entry_id, m.ordinal, m.kind, m.entry_date, m.fund_id, m.account_id,
         m.cost, COALESCE(t.released, 0)::BIGINT,
         LEAST(m.cost - COALESCE(t.most, 0), g.of_account, g.of_kind, g.of_entry)::BIGINT,
         m.first_id, m.shared, (m.cost - COALESCE(t.most, 0))::BIGINT,
         g.of_account::BIGINT, g.of_kind::BIGINT, g.of_entry::BIGINT
    FROM marked AS m
    LEFT JOIN taken AS t ON t.entry_id = m.entry_id AND t.ordinal = m.ordinal
    LEFT JOIN lowest AS g ON g.own AND g.entry_id = m.entry_id AND g.ordinal = m.ordinal
   WHERE m.cost > 0
     AND m.account_role <> 'accumulated_depreciation';
END;
$$;
ALTER FUNCTION private.native_release_evidence(UUID, UUID, BIGINT, UUID[], UUID, JSONB, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_release_evidence(UUID, UUID, BIGINT, UUID[], UUID, JSONB, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_release_evidence(UUID, UUID, BIGINT, UUID[], UUID, JSONB, DATE) TO tenant_guard;

COMMENT ON FUNCTION private.native_release_evidence(UUID, UUID, BIGINT, UUID[], UUID, JSONB, DATE) IS
  'The posted expense and asset lines that a release can name, what releases already took of each across all restrictions, and what is left: the lowest amount on p_on or any later day, or at the end when p_on is null. Cost counts from the day of its entry and a release from its own. of_line is what is left of the line alone. When a correction or a credit made the first entry smaller, its lines share what is left (shared), and of_account, of_kind and of_entry say how much that is in its Fund for the account, for all expenses or assets, and for everything: money that only moves, by depreciation, a write-off or another account, is not spent a second time. Below zero: more was released than is left. p_pending adds releases of the day p_on that are not posted yet. Nested loops are off, because the database picks them while it has not counted the rows of an organization yet, and then the page and every release take many seconds (AL-3702).';

CREATE FUNCTION private.native_release_reviews(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT
)
RETURNS TABLE (
  sequence BIGINT,
  finding TEXT,
  fund_id UUID,
  restriction_key TEXT,
  evidence_entry_id UUID,
  evidence_ordinal INTEGER,
  amount BIGINT,
  reason TEXT,
  reviewed_at TIMESTAMPTZ,
  reviewed_by UUID
)
LANGUAGE sql
STABLE
SECURITY INVOKER
ROWS 100
SET search_path = ''
AS $$
  SELECT n.sequence, n.finding, n.fund_id, n.restriction_key, n.evidence_entry_id,
         n.evidence_ordinal, n.amount, n.reason, n.reviewed_at, n.reviewed_by
    FROM (
      SELECT DISTINCT ON (r.fund_id, r.restriction_key, r.evidence_entry_id, r.evidence_ordinal) r.*
        FROM private.accounting_release_reviews AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.legal_entity_id = p_legal_entity_id
         AND r.native_preparation = p_native_preparation
       ORDER BY r.fund_id, r.restriction_key, r.evidence_entry_id, r.evidence_ordinal,
                r.sequence DESC
    ) AS n
   WHERE n.finding <> 'open_again';
$$;
ALTER FUNCTION private.native_release_reviews(UUID, UUID, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_release_reviews(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_release_reviews(UUID, UUID, BIGINT) TO tenant_guard;

COMMENT ON FUNCTION private.native_release_reviews(UUID, UUID, BIGINT) IS
  'The reviews that hold now: the newest of each expense, and of each restriction with an expense or with its date, without those that were opened again (AL-3702).';

CREATE FUNCTION private.native_earlier_expense(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT v.content::JSONB #>> '{choices,native_books,earlier_expense}'
      FROM private.accounting_policy_in_force(
        p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v
  ), 'not_decided');
$$;
ALTER FUNCTION private.native_earlier_expense(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_earlier_expense(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_earlier_expense(UUID, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.native_earlier_expense(UUID, UUID) IS
  'The confirmed rule on whether an expense from before the gift can release the gift''s restriction (AL-3702).';

CREATE FUNCTION private.native_releases_due(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_on DATE,
  p_fund_id UUID
)
RETURNS TABLE (
  fund_id UUID,
  restriction_key TEXT,
  evidence_entry_id UUID,
  evidence_ordinal INTEGER,
  amount BIGINT,
  since DATE,
  ends_on DATE,
  first_on DATE,
  waits_for TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
ROWS 1000
SET search_path = ''
SET jit = off
AS $$
#variable_conflict use_column
DECLARE
  v_earlier TEXT := private.native_earlier_expense(p_tenant_id, p_legal_entity_id);
  v_row RECORD;
  v_cost RECORD;
  v_funds UUID[] := '{}';
  v_keys TEXT[] := '{}';
  v_ends DATE[] := '{}';
  v_firsts DATE[] := '{}';
  v_left BIGINT[] := '{}';
  v_given BIGINT[] := '{}';
  v_held BIGINT[] := '{}';
  v_days DATE[] := '{}';
  v_lows BIGINT[] := '{}';
  v_at INTEGER[] := '{}';
  v_start INTEGER[] := '{}';
  v_stop INTEGER[] := '{}';
  v_apart JSONB;
  v_fund UUID;
  v_from INTEGER;
  v_to INTEGER;
  v_open INTEGER := 0;
  v_rest BIGINT;
  v_there BIGINT;
  v_take BIGINT;
  v_wait BIGINT;
  v_before BIGINT;
  v_groups INTEGER[];
  v_limits BIGINT[];
  v_used BIGINT[] := '{}';
  v_waited BIGINT[] := '{}';
  v_slot INTEGER;
BEGIN
  SELECT COALESCE(pg_catalog.jsonb_object_agg(
           pg_catalog.concat_ws('/', r.fund_id, r.restriction_key, r.evidence_entry_id, r.evidence_ordinal),
           r.reviewed_at), '{}'::JSONB)
    INTO v_apart
    FROM private.native_release_reviews(p_tenant_id, p_legal_entity_id, p_native_preparation) AS r;

  FOR v_row IN
    SELECT h.*, n.ends_by, n.ends_on
      FROM (
        SELECT b.fund_id, b.restriction_key,
               (pg_catalog.array_agg(b.lowest ORDER BY b.day DESC)
                  FILTER (WHERE NOT b.when_spent AND b.day <= p_on))[1] AS free,
               pg_catalog.min(b.day) FILTER (WHERE NOT b.when_spent) AS first_on,
               pg_catalog.array_agg(b.day ORDER BY b.day) FILTER (WHERE b.when_spent) AS days,
               pg_catalog.array_agg(b.lowest ORDER BY b.day) FILTER (WHERE b.when_spent) AS lows
          FROM private.native_restriction_balances(
            p_tenant_id, p_legal_entity_id, p_native_preparation, p_fund_id, NULL, NULL) AS b
         GROUP BY b.fund_id, b.restriction_key
      ) AS h
      JOIN private.native_restriction_ends(
        p_tenant_id, p_legal_entity_id, p_native_preparation) AS n
        ON n.restriction_key = h.restriction_key
       AND COALESCE(n.fund_id, h.fund_id) = h.fund_id
     WHERE h.free > 0
       AND n.restricted
       AND n.ends_by IN ('purpose', 'date', 'purpose_and_date')
       AND (n.ends_on IS NULL OR n.ends_on < p_on)
     ORDER BY h.fund_id, n.ends_on NULLS LAST, h.first_on, h.restriction_key COLLATE "C"
  LOOP
    IF v_row.ends_by = 'date' THEN
      CONTINUE WHEN pg_catalog.jsonb_exists(
          v_apart, pg_catalog.concat_ws('/', v_row.fund_id, v_row.restriction_key))
        AND NOT EXISTS (
          SELECT 1
            FROM private.accounting_entry_lines AS l
            JOIN private.accounting_entries AS e
              ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
           WHERE l.tenant_id = p_tenant_id
             AND l.fund_id = v_row.fund_id
             AND l.restriction_key = v_row.restriction_key
             AND e.legal_entity_id = p_legal_entity_id
             AND e.native_preparation = p_native_preparation
             AND e.posted_at > (v_apart ->> pg_catalog.concat_ws(
                   '/', v_row.fund_id, v_row.restriction_key))::TIMESTAMPTZ
           GROUP BY e.id
          HAVING pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) > 0
        );

      fund_id := v_row.fund_id;
      restriction_key := v_row.restriction_key;
      evidence_entry_id := NULL;
      evidence_ordinal := NULL;
      amount := v_row.free;
      since := GREATEST(v_row.ends_on + 1, v_row.first_on);
      ends_on := v_row.ends_on;
      first_on := v_row.first_on;
      waits_for := NULL;
      RETURN NEXT;
      CONTINUE;
    END IF;

    v_funds := v_funds || v_row.fund_id;
    v_keys := v_keys || v_row.restriction_key;
    v_ends := pg_catalog.array_append(v_ends, v_row.ends_on);
    v_firsts := v_firsts || v_row.first_on;
    v_left := v_left || v_row.free;
    v_given := v_given || 0::BIGINT;
    v_held := v_held || 0::BIGINT;
    v_at := v_at || pg_catalog.cardinality(v_days);
    v_start := v_start || pg_catalog.cardinality(v_days);
    v_days := v_days || v_row.days;
    v_lows := v_lows || v_row.lows;
    v_stop := v_stop || pg_catalog.cardinality(v_days);
  END LOOP;

  IF pg_catalog.cardinality(v_funds) = 0 THEN
    RETURN;
  END IF;

  FOR v_cost IN
    SELECT x.entry_id, x.ordinal, x.entry_date, x.fund_id, x.remaining, x.shared,
           x.of_account, x.of_kind, x.of_entry,
           3 * pg_catalog.dense_rank() OVER (
             ORDER BY CASE WHEN x.shared THEN x.first_entry_id END, x.fund_id, x.account_id
           ) AS account_group,
           3 * pg_catalog.dense_rank() OVER (
             ORDER BY CASE WHEN x.shared THEN x.first_entry_id END, x.fund_id) AS entry_group
      FROM private.native_release_evidence(
        p_tenant_id, p_legal_entity_id, p_native_preparation, NULL, p_fund_id, NULL, p_on) AS x
     WHERE x.kind = 'expense'
       AND x.remaining > 0
       AND x.entry_date <= p_on
       AND x.fund_id = ANY (v_funds)
     ORDER BY x.fund_id, x.entry_date, x.entry_id, x.ordinal
  LOOP
    IF v_cost.fund_id IS DISTINCT FROM v_fund THEN
      v_fund := v_cost.fund_id;
      v_from := pg_catalog.array_position(v_funds, v_fund);
      v_to := v_from;

      WHILE v_funds[v_to + 1] = v_fund LOOP
        v_to := v_to + 1;
      END LOOP;

      v_open := v_to - v_from + 1;
    END IF;

    CONTINUE WHEN v_open = 0;
    CONTINUE WHEN v_apart <> '{}'::JSONB
      AND pg_catalog.jsonb_exists(
        v_apart, pg_catalog.concat_ws('/', v_cost.entry_id, v_cost.ordinal));

    v_rest := v_cost.remaining;

    IF v_cost.shared THEN
      v_groups := ARRAY[v_cost.account_group, v_cost.entry_group + 1, v_cost.entry_group + 2];
      v_limits := ARRAY[v_cost.of_account, v_cost.of_kind, v_cost.of_entry];

      FOR g IN 1..3 LOOP
        v_limits[g] := v_limits[g] - COALESCE(v_used[v_groups[g]], 0);
        v_rest := LEAST(v_rest, v_limits[g]);
      END LOOP;

      CONTINUE WHEN v_rest <= 0;
    END IF;

    v_before := v_rest;

    FOR i IN v_from..v_to LOOP
      EXIT WHEN v_rest = 0;
      CONTINUE WHEN v_left[i] = 0;
      CONTINUE WHEN v_apart <> '{}'::JSONB
        AND pg_catalog.jsonb_exists(v_apart, pg_catalog.concat_ws(
          '/', v_fund, v_keys[i], v_cost.entry_id, v_cost.ordinal));

      WHILE v_at[i] < v_stop[i] AND v_days[v_at[i] + 1] <= v_cost.entry_date LOOP
        v_at[i] := v_at[i] + 1;
      END LOOP;

      v_there := CASE WHEN v_at[i] = v_start[i] THEN 0
        ELSE GREATEST(v_lows[v_at[i]] - v_given[i], 0) END;
      v_take := LEAST(v_rest, v_left[i],
        CASE WHEN v_earlier = 'can_release' THEN v_left[i] ELSE v_there END);

      IF v_earlier = 'not_decided' THEN
        v_wait := LEAST(v_rest, v_left[i]) - v_take;

        IF v_cost.shared AND v_wait > 0 THEN
          FOR g IN 1..3 LOOP
            v_wait := LEAST(v_wait, v_limits[g] - v_take
              - COALESCE(v_waited[v_groups[g] * pg_catalog.cardinality(v_funds) + i], 0));
          END LOOP;

          v_wait := GREATEST(v_wait, 0);

          FOR g IN 1..3 LOOP
            v_slot := v_groups[g] * pg_catalog.cardinality(v_funds) + i;
            v_waited[v_slot] := v_wait + COALESCE(v_waited[v_slot], 0);
          END LOOP;
        END IF;

        v_held[i] := v_held[i] + v_wait;
      END IF;

      CONTINUE WHEN v_take = 0;

      v_left[i] := v_left[i] - v_take;
      v_given[i] := v_given[i] + v_take;
      v_rest := v_rest - v_take;

      IF v_left[i] = 0 THEN
        v_open := v_open - 1;
      END IF;

      fund_id := v_fund;
      restriction_key := v_keys[i];
      evidence_entry_id := v_cost.entry_id;
      evidence_ordinal := v_cost.ordinal;
      amount := v_take;
      since := GREATEST(v_cost.entry_date, v_firsts[i], v_ends[i] + 1);
      ends_on := v_ends[i];
      first_on := v_firsts[i];
      waits_for := NULL;
      RETURN NEXT;
    END LOOP;

    IF v_cost.shared THEN
      FOR g IN 1..3 LOOP
        v_used[v_groups[g]] := COALESCE(v_used[v_groups[g]], 0) + v_before - v_rest;
      END LOOP;
    END IF;
  END LOOP;

  FOR i IN 1..pg_catalog.cardinality(v_funds) LOOP
    CONTINUE WHEN LEAST(v_held[i], v_left[i]) = 0;

    fund_id := v_funds[i];
    restriction_key := v_keys[i];
    evidence_entry_id := NULL;
    evidence_ordinal := NULL;
    amount := LEAST(v_held[i], v_left[i]);
    since := NULL;
    ends_on := v_ends[i];
    first_on := v_firsts[i];
    waits_for := 'earlier_expense';
    RETURN NEXT;
  END LOOP;
END;
$$;
ALTER FUNCTION private.native_releases_due(UUID, UUID, BIGINT, DATE, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_releases_due(UUID, UUID, BIGINT, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_releases_due(UUID, UUID, BIGINT, DATE, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.native_releases_due(UUID, UUID, BIGINT, DATE, UUID) IS
  'What can still be released on a day: for each restriction which amount, on which expense or because its last day has passed, and since when. It looks at everything posted by now, so for a past month it does not say what was due then: a release that was posted later has already taken its amount away. It lists expenses only. An asset is never in it, and neither is a restriction that ends when an asset is placed in service, because the books do not know that day; whoever closes a month asks for those and for a past month separately. The oldest expense goes first, and of the restrictions in its Fund the one that ends first. Lines that share what a correction left are counted once. A line that was set aside does not use up its share, so another line of the same entry, such as depreciation beside rent, can still be offered. An expense or a restriction that a person set aside is left out; a restriction set aside at the end of its time is back once an entry posted after that adds money to it. A row with waits_for names money that waits for a rule nobody decided; it is not due, and its amount says up to how much, because one expense can be counted for several restrictions (AL-3702).';

CREATE FUNCTION private.native_restriction_problems(
  p_entry private.accounting_entries,
  p_lines JSONB,
  p_other_order BOOLEAN
)
RETURNS JSONB[]
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_found JSONB[] := ARRAY[]::JSONB[];
  v_pending JSONB;
  v_uses JSONB;
  v_line RECORD;
  v_end RECORD;
  v_first DATE;
  v_problem TEXT;
  v_earlier TEXT;
BEGIN
  IF p_entry.origin NOT IN ('by_hand', 'restriction_release') THEN
    RETURN v_found;
  END IF;

  FOR v_line IN
    SELECT l.*
      FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
             ordinal INTEGER, account_role TEXT, fund_id UUID, donor_restriction TEXT,
             restriction_key TEXT)
     WHERE (l.donor_restriction = 'with_donor_restrictions' OR l.restriction_key IS NOT NULL)
       AND private.native_entry_role_problem(l.account_role, p_entry.origin) IS NULL
     ORDER BY l.ordinal
  LOOP
    v_problem := CASE
      WHEN v_line.restriction_key IS NULL THEN 'restriction_not_named'
      WHEN v_line.donor_restriction IS DISTINCT FROM 'with_donor_restrictions'
        OR NOT private.native_restriction_is_known(
          p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation,
          v_line.fund_id, v_line.restriction_key, NULL) THEN 'restriction_unknown'
    END;

    IF v_problem IS NOT NULL THEN
      v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
        'reason', v_problem, 'line', v_line.ordinal));
    END IF;
  END LOOP;

  IF pg_catalog.cardinality(v_found) > 0 THEN
    RETURN v_found;
  END IF;

  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'fund_id', l.fund_id, 'restriction_key', l.restriction_key,
           'booked_on', p_entry.entry_date,
           'spent_on', COALESCE(s.entry_date, p_entry.entry_date),
           'amount', COALESCE(l.credit_amount, -l.debit_amount))),
         pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'entry_id', l.evidence_entry_id, 'ordinal', l.evidence_ordinal,
           'amount', COALESCE(l.debit_amount, -l.credit_amount)))
           FILTER (WHERE l.evidence_entry_id IS NOT NULL),
         pg_catalog.min(COALESCE(s.entry_date, p_entry.entry_date))
    INTO v_pending, v_uses, v_first
    FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
           fund_id UUID, restriction_key TEXT, debit_amount BIGINT, credit_amount BIGINT,
           evidence_entry_id UUID, evidence_ordinal INTEGER)
    LEFT JOIN private.accounting_entries AS s
      ON s.tenant_id = p_entry.tenant_id AND s.id = l.evidence_entry_id
   WHERE l.restriction_key IS NOT NULL;

  IF p_entry.origin = 'by_hand' AND p_entry.correction IS DISTINCT FROM 'reversal' THEN
    v_found := ARRAY(
      WITH RECURSIVE counted AS MATERIALIZED (
        SELECT r.account_role, r.account_class FROM private.accounting_account_roles() AS r
         WHERE r.account_class IN ('revenue', 'expense')
      ), net AS (
        SELECT l.fund_id, l.restriction_key, i.account_class,
               pg_catalog.min(l.ordinal) FILTER (WHERE l.debit_amount IS NOT NULL) AS line,
               pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS amount
          FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
                 ordinal INTEGER, account_role TEXT, fund_id UUID, restriction_key TEXT,
                 debit_amount BIGINT, credit_amount BIGINT)
          JOIN counted AS i ON i.account_role = l.account_role
         GROUP BY l.fund_id, l.restriction_key, i.account_class
      ), corrected AS (
        SELECT e.id, e.corrects_entry_id, e.origin
          FROM private.accounting_entries AS e
         WHERE p_entry.correction = 'adjustment'
           AND e.tenant_id = p_entry.tenant_id AND e.id = p_entry.corrects_entry_id
        UNION ALL
        SELECT e.id, e.corrects_entry_id, e.origin
          FROM corrected AS c
          JOIN private.accounting_entries AS e
            ON e.tenant_id = p_entry.tenant_id AND e.id = c.corrects_entry_id
      )
      SELECT pg_catalog.jsonb_build_object('reason', 'restriction_moved_by_hand', 'line', d.line)
        FROM net AS d
       WHERE d.restriction_key IS NOT NULL
         AND d.amount < 0
         AND LEAST(-d.amount, (
               SELECT pg_catalog.sum(u.amount) FROM net AS u
                WHERE u.fund_id = d.fund_id AND u.amount > 0
             )) > COALESCE((
               SELECT pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount))
                 FROM corrected AS c
                 JOIN private.accounting_entry_lines AS l
                   ON l.tenant_id = p_entry.tenant_id AND l.entry_id = c.id
                 JOIN counted AS i ON i.account_role = l.account_role
                WHERE c.origin = 'by_hand'
                  AND l.fund_id = d.fund_id
                  AND l.restriction_key = d.restriction_key
             ), 0)
         AND EXISTS (
               SELECT 1 FROM net AS u
                WHERE u.fund_id = d.fund_id AND u.amount > 0)
       ORDER BY d.line
    );
  END IF;

  IF p_entry.origin = 'restriction_release' AND EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
             restriction_key TEXT, debit_amount BIGINT)
     WHERE l.restriction_key IS NOT NULL AND l.debit_amount IS NOT NULL
  ) THEN
    SELECT n.* INTO v_end
      FROM pg_catalog.jsonb_to_recordset(v_pending) AS a(fund_id UUID, restriction_key TEXT)
      LEFT JOIN private.native_restriction_ends(
        p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation) AS n
        ON n.restriction_key = a.restriction_key
       AND COALESCE(n.fund_id, a.fund_id) = a.fund_id
     LIMIT 1;

    v_problem := CASE
      WHEN v_end.restricted IS FALSE THEN 'terms_do_not_restrict'
      WHEN v_end.ends_by IS NULL THEN 'end_not_decided'
      WHEN v_end.ends_by = 'never' THEN 'restriction_never_ends'
      WHEN p_entry.entry_date <= v_end.ends_on THEN 'end_not_reached'
    END;

    IF v_problem IS NOT NULL THEN
      RETURN pg_catalog.array_append(
        v_found, pg_catalog.jsonb_build_object('reason', v_problem));
    END IF;

    FOR v_line IN
      SELECT l.ordinal, l.evidence_on, l.evidence_entry_id, x.kind, x.entry_date, x.remaining,
             LEAST(
               CASE WHEN x.of_line < 0 THEN x.of_line + pg_catalog.sum(l.debit_amount) OVER (
                 PARTITION BY l.evidence_entry_id, l.evidence_ordinal) END,
               CASE WHEN x.of_account < 0 THEN x.of_account + pg_catalog.sum(l.debit_amount) OVER (
                 PARTITION BY x.first_entry_id, x.fund_id, x.kind, x.account_id) END,
               CASE WHEN x.of_kind < 0 THEN x.of_kind + pg_catalog.sum(l.debit_amount) OVER (
                 PARTITION BY x.first_entry_id, x.fund_id, x.kind) END,
               CASE WHEN x.of_entry < 0 THEN x.of_entry + pg_catalog.sum(l.debit_amount) OVER (
                 PARTITION BY x.first_entry_id, x.fund_id) END) AS still_left,
             EXISTS (
               SELECT 1 FROM private.native_release_reviews(
                 p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation) AS r
                WHERE (r.evidence_entry_id, r.evidence_ordinal)
                        = (l.evidence_entry_id, l.evidence_ordinal)
                  AND (r.restriction_key IS NULL
                       OR (r.fund_id, r.restriction_key) = (l.fund_id, l.restriction_key))
             ) AS set_aside
        FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
               ordinal INTEGER, fund_id UUID, restriction_key TEXT, debit_amount BIGINT,
               evidence_entry_id UUID, evidence_ordinal INTEGER, evidence_on DATE)
        LEFT JOIN private.native_release_evidence(
          p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation,
          ARRAY(SELECT u.entry_id FROM pg_catalog.jsonb_to_recordset(v_uses) AS u(entry_id UUID)),
          NULL, v_uses, p_entry.entry_date) AS x
          ON x.entry_id = l.evidence_entry_id AND x.ordinal = l.evidence_ordinal
       WHERE l.restriction_key IS NOT NULL
       ORDER BY l.ordinal
    LOOP
      v_problem := CASE
        WHEN v_line.evidence_entry_id IS NULL THEN
          CASE WHEN v_end.ends_by <> 'date' OR v_line.evidence_on <> v_end.ends_on
            THEN 'evidence_does_not_fit' END
        WHEN v_line.kind IS NULL THEN 'evidence_unknown'
        WHEN v_end.ends_by = 'date'
          OR v_line.kind = 'expense' AND v_end.ends_by = 'placed_in_service'
          OR v_line.kind = 'expense' AND v_line.evidence_on IS NOT NULL
          THEN 'evidence_does_not_fit'
        WHEN v_line.kind = 'asset' AND v_line.evidence_on IS NULL THEN 'service_day_missing'
        WHEN GREATEST(v_line.entry_date, v_line.evidence_on) > p_entry.entry_date
          THEN 'evidence_after_release'
        WHEN v_line.set_aside THEN 'evidence_set_aside'
        WHEN v_line.remaining < 0 THEN 'evidence_used_up'
      END;

      IF v_problem IS NOT NULL THEN
        v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
          'reason', v_problem, 'line', v_line.ordinal)
          || CASE WHEN v_problem = 'evidence_used_up' THEN pg_catalog.jsonb_build_object(
               'amount', GREATEST(v_line.still_left, 0)) ELSE '{}'::JSONB END);
      END IF;
    END LOOP;
  END IF;

  v_found := v_found || ARRAY(
    SELECT pg_catalog.jsonb_build_object(
             'reason', 'restriction_short', 'fund_id', a.fund_id,
             'amount', GREATEST(b.lowest - a.amount, 0))
      FROM (
        SELECT n.fund_id, n.restriction_key, pg_catalog.sum(n.amount)::BIGINT AS amount
          FROM pg_catalog.jsonb_to_recordset(v_pending) AS n(
                 fund_id UUID, restriction_key TEXT, amount BIGINT)
         GROUP BY n.fund_id, n.restriction_key
        HAVING pg_catalog.sum(n.amount) < 0
      ) AS a
     CROSS JOIN LATERAL private.native_restriction_balances(
       p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation,
       a.fund_id, a.restriction_key, v_pending) AS b
     WHERE NOT b.when_spent
       AND b.day = p_entry.entry_date
       AND b.lowest < 0
     ORDER BY a.fund_id, a.restriction_key COLLATE "C"
  );

  IF pg_catalog.cardinality(v_found) > 0
     OR p_entry.origin <> 'restriction_release'
     OR p_entry.correction IS NOT NULL THEN
    RETURN v_found;
  END IF;

  v_earlier := private.native_earlier_expense(p_entry.tenant_id, p_entry.legal_entity_id);

  IF v_earlier <> 'can_release' AND EXISTS (
    SELECT 1
      FROM (SELECT DISTINCT n.fund_id, n.restriction_key
              FROM pg_catalog.jsonb_to_recordset(v_pending) AS n(
                     fund_id UUID, restriction_key TEXT)) AS a
     CROSS JOIN LATERAL private.native_restriction_balances(
       p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation,
       a.fund_id, a.restriction_key, v_pending) AS b
     WHERE b.when_spent AND b.day = v_first AND b.lowest < 0
  ) THEN
    v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
      'reason', CASE v_earlier WHEN 'cannot_release' THEN 'expense_before_gift'
        ELSE 'earlier_expense_not_decided' END));
  ELSIF NOT p_other_order AND v_uses IS NOT NULL THEN
    v_found := v_found || ARRAY(
      SELECT pg_catalog.jsonb_build_object('reason', 'other_restriction_ends_first')
       WHERE EXISTS (
         WITH asked AS MATERIALIZED (
           SELECT l.fund_id, l.restriction_key, l.evidence_entry_id, l.evidence_ordinal,
                  pg_catalog.sum(l.debit_amount) AS amount
             FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
                    fund_id UUID, restriction_key TEXT, debit_amount BIGINT,
                    evidence_entry_id UUID, evidence_ordinal INTEGER)
            WHERE l.evidence_entry_id IS NOT NULL
            GROUP BY l.fund_id, l.restriction_key, l.evidence_entry_id, l.evidence_ordinal
         ), sooner AS (
           -- An expense of another Fund may be what a restriction of that Fund waits for.
           SELECT d.evidence_entry_id, d.evidence_ordinal, pg_catalog.sum(d.amount) AS amount
             FROM (
               SELECT a.fund_id FROM asked AS a
                UNION
               SELECT l.fund_id
                 FROM asked AS a
                 JOIN private.accounting_entry_lines AS l
                   ON l.tenant_id = p_entry.tenant_id
                  AND l.entry_id = a.evidence_entry_id
                  AND l.ordinal = a.evidence_ordinal
             ) AS f
            CROSS JOIN LATERAL private.native_releases_due(
              p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation,
              p_entry.entry_date, f.fund_id) AS d
            WHERE d.evidence_entry_id IS NOT NULL
              AND NOT EXISTS (
                SELECT 1 FROM asked AS a
                 WHERE (a.fund_id, a.restriction_key) = (d.fund_id, d.restriction_key))
              AND d.ends_on < COALESCE(v_end.ends_on, 'infinity'::DATE)
            GROUP BY d.evidence_entry_id, d.evidence_ordinal
         )
         SELECT 1
           FROM private.native_release_evidence(
             p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation,
             ARRAY(SELECT u.evidence_entry_id FROM asked AS u), NULL, NULL,
             p_entry.entry_date) AS x
           LEFT JOIN asked AS a
             ON a.evidence_entry_id = x.entry_id AND a.evidence_ordinal = x.ordinal
           LEFT JOIN sooner AS s
             ON s.evidence_entry_id = x.entry_id AND s.evidence_ordinal = x.ordinal
          GROUP BY GROUPING SETS (
            (x.entry_id, x.ordinal),
            (x.first_entry_id, x.fund_id, x.kind, x.account_id),
            (x.first_entry_id, x.fund_id, x.kind),
            (x.first_entry_id, x.fund_id))
         HAVING pg_catalog.sum(a.amount) + pg_catalog.sum(s.amount) > CASE
                  WHEN GROUPING(x.ordinal) = 0 THEN pg_catalog.min(x.remaining)
                  WHEN GROUPING(x.account_id) = 0 THEN pg_catalog.min(x.of_account)
                  WHEN GROUPING(x.kind) = 0 THEN pg_catalog.min(x.of_kind)
                  ELSE pg_catalog.min(x.of_entry) END
       )
    );
  END IF;

  RETURN v_found;
END;
$$;
ALTER FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN) TO tenant_guard;

COMMENT ON FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN) IS
  'Everything about donor restrictions that would refuse an entry by hand or a release: which restriction a line names, whether an entry by hand moves income of a restriction to income without one or under another one, or against an expense of the same Fund (only the correction of the entry that booked it may, up to its amount), whether the restriction has ended, whether the evidence fits and still has room on that day and later, whether the restriction holds the money on that day and later, and the order between restrictions. An entry from a gift or an opening is never refused here: what Giving takes back is booked even when it was spent (AL-3702).';

CREATE FUNCTION private.native_release_entry(p_release JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  c_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_day CONSTANT TEXT := '^[0-9]{4}-[0-9]{2}-[0-9]{2}$';
  v_valid BOOLEAN;
BEGIN
  v_valid := pg_catalog.jsonb_typeof(p_release) = 'object'
    AND pg_catalog.jsonb_typeof(p_release -> 'evidence') = 'array';

  IF v_valid THEN
    v_valid := p_release - ARRAY['entry_date', 'entry_kind', 'reason', 'reference', 'fund_id',
                                 'restriction_key', 'evidence', 'other_order'] = '{}'::JSONB
      AND p_release ->> 'entry_kind' IN ('ordinary', 'adjusting')
      AND p_release ->> 'fund_id' ~ c_uuid
      AND p_release ->> 'restriction_key'
        ~ '^((missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
      AND pg_catalog.jsonb_typeof(p_release -> 'other_order') = 'boolean'
      AND pg_catalog.jsonb_array_length(p_release -> 'evidence') BETWEEN 1 AND 100
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(p_release -> 'evidence') AS v(proof)
         WHERE (CASE WHEN pg_catalog.jsonb_typeof(v.proof) = 'object' THEN
                  v.proof ->> 'amount' ~ '^[1-9][0-9]{0,12}$'
                  AND CASE WHEN pg_catalog.jsonb_exists(v.proof, 'passed_on') THEN
                        v.proof - ARRAY['amount', 'passed_on'] = '{}'::JSONB
                        AND v.proof ->> 'passed_on' ~ c_day
                      ELSE
                        v.proof - ARRAY['amount', 'entry_id', 'ordinal', 'placed_on'] = '{}'::JSONB
                        AND v.proof ->> 'entry_id' ~ c_uuid
                        AND v.proof ->> 'ordinal' ~ '^[1-9][0-9]{0,3}$'
                        AND (v.proof ->> 'placed_on' ~ c_day) IS NOT FALSE
                      END
                END) IS NOT TRUE);
  END IF;

  IF v_valid IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'entry_date', p_release -> 'entry_date',
    'entry_kind', p_release -> 'entry_kind',
    'reason', p_release -> 'reason',
    'reference', p_release -> 'reference',
    'other_order', p_release -> 'other_order',
    'lines', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'account_role', 'release_from_restriction',
                 'fund_id', p_release -> 'fund_id',
                 'debit_amount', v.proof -> 'amount',
                 'donor_restriction', 'with_donor_restrictions',
                 'restriction_key', p_release -> 'restriction_key',
                 'evidence_entry_id', v.proof -> 'entry_id',
                 'evidence_ordinal', v.proof -> 'ordinal',
                 'evidence_on', COALESCE(v.proof -> 'passed_on', v.proof -> 'placed_on'))
               ORDER BY v.place)
             || pg_catalog.jsonb_build_object(
               'account_role', 'release_from_restriction',
               'fund_id', p_release -> 'fund_id',
               'credit_amount', pg_catalog.sum((v.proof ->> 'amount')::BIGINT),
               'donor_restriction', 'without_donor_restrictions')
        FROM pg_catalog.jsonb_array_elements(p_release -> 'evidence')
          WITH ORDINALITY AS v(proof, place)
    ));
END;
$$;
ALTER FUNCTION private.native_release_entry(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_release_entry(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_release_entry(JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_release_entry(JSONB) IS
  'The entry that a release from a donor restriction is: for each piece of evidence less with donor restrictions, and the sum more without, in one Fund and with one role. No cash and no income (AL-3702).';

CREATE FUNCTION private.native_origin_of_correction(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry JSONB
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE WHEN p_entry ->> 'correction' = 'reversal' AND EXISTS (
           SELECT 1 FROM private.accounting_entries AS e
            WHERE e.tenant_id = p_tenant_id
              AND e.legal_entity_id = p_legal_entity_id
              AND e.id = CASE WHEN p_entry ->> 'corrects_entry_id'
                    ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (p_entry ->> 'corrects_entry_id')::UUID END
              AND e.origin = 'restriction_release')
         THEN 'restriction_release' ELSE 'by_hand' END;
$$;
ALTER FUNCTION private.native_origin_of_correction(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_origin_of_correction(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_origin_of_correction(UUID, UUID, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_origin_of_correction(UUID, UUID, JSONB) IS
  'The origin of an entry that a person posts: the reversal of a release from a restriction is itself of that origin, and everything else is by hand (AL-3702).';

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
           WHEN p_origin = 'restriction_release' THEN
             CASE WHEN p_account_role <> 'release_from_restriction' THEN 'not_a_release_account' END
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

REVOKE ALL ON FUNCTION private.native_entry_role_problem(TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_role_problem(TEXT, TEXT) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_content(
  p_entry private.accounting_entries,
  p_lines JSONB
)
RETURNS TEXT
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'format', CASE WHEN pg_catalog.jsonb_path_exists(
      p_lines, '$[*].restriction_key ? (@ != null)') THEN 'native_entry.v5' ELSE 'native_entry.v4' END,
    'content_seal', (p_entry).content_seal,
    'tenant_id', (p_entry).tenant_id,
    'id', (p_entry).id,
    'legal_entity_id', (p_entry).legal_entity_id,
    'native_preparation', (p_entry).native_preparation,
    'origin', (p_entry).origin,
    'entry_kind', (p_entry).entry_kind,
    'entry_date', pg_catalog.to_char((p_entry).entry_date, 'YYYY-MM-DD'),
    'currency', (p_entry).currency,
    'amount', (p_entry).amount,
    'reason', (p_entry).reason,
    'reference', (p_entry).reference,
    'correction', (p_entry).correction,
    'corrects_entry_id', (p_entry).corrects_entry_id,
    'policy_version', (p_entry).policy_version,
    'policy_sha256', (p_entry).policy_sha256,
    'posting_intent_id', (p_entry).posting_intent_id,
    'request_sha256', (p_entry).request_sha256,
    'command_id', (p_entry).command_id,
    'posted_at', pg_catalog.to_char(
      (p_entry).posted_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"'),
    'posted_by', (p_entry).posted_by,
    'posted_by_assignment_id', (p_entry).posted_by_assignment_id,
    'lines', (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'ordinal', l.ordinal,
                 'account_id', l.account_id,
                 'account_role', l.account_role,
                 'debit_amount', l.debit_amount,
                 'credit_amount', l.credit_amount,
                 'fund_id', l.fund_id,
                 'missionary_id', l.missionary_id,
                 'donor_restriction', l.donor_restriction,
                 'expense_function', l.expense_function,
                 'activity_region', l.activity_region)
               || CASE WHEN pg_catalog.jsonb_path_exists(
                    p_lines, '$[*].restriction_key ? (@ != null)')
                  THEN pg_catalog.jsonb_build_object(
                    'restriction_key', l.restriction_key,
                    'evidence_entry_id', l.evidence_entry_id,
                    'evidence_ordinal', l.evidence_ordinal,
                    'evidence_on', l.evidence_on)
                  ELSE '{}'::JSONB END
               ORDER BY l.ordinal)
        FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
          ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
          credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
          expense_function TEXT, activity_region TEXT, restriction_key TEXT,
          evidence_entry_id UUID, evidence_ordinal INTEGER, evidence_on DATE)
    )
  )::TEXT;
$$;

REVOKE ALL ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_reversed_lines(p_tenant_id UUID, p_entry_id UUID)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'ordinal', l.ordinal,
             'account_id', l.account_id,
             'account_role', l.account_role,
             'debit_amount', l.credit_amount,
             'credit_amount', l.debit_amount,
             'fund_id', l.fund_id,
             'missionary_id', l.missionary_id,
             'donor_restriction', l.donor_restriction,
             'expense_function', l.expense_function,
             'activity_region', l.activity_region)
           || CASE WHEN EXISTS (
                SELECT 1 FROM private.accounting_entry_lines AS r
                 WHERE r.tenant_id = p_tenant_id AND r.entry_id = p_entry_id
                   AND r.restriction_key IS NOT NULL)
              THEN pg_catalog.jsonb_build_object(
                'restriction_key', l.restriction_key,
                'evidence_entry_id', l.evidence_entry_id,
                'evidence_ordinal', l.evidence_ordinal,
                'evidence_on', l.evidence_on)
              ELSE '{}'::JSONB END
           ORDER BY l.ordinal)
    FROM private.accounting_entry_lines AS l
   WHERE l.tenant_id = p_tenant_id AND l.entry_id = p_entry_id;
$$;

REVOKE ALL ON FUNCTION private.native_entry_reversed_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_reversed_lines(UUID, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_request_within(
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
                               'lines', 'other_order'] = '{}'::JSONB
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'other_order'), 'null') IN ('boolean', 'null')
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
                                 'fund_id', 'missionary_id', 'donor_restriction',
                                 'expense_function', 'activity_region', 'restriction_key',
                                 'evidence_entry_id', 'evidence_ordinal', 'evidence_on'] = '{}'::JSONB
                  AND (l.line ->> 'account_id' ~ c_uuid) IS NOT FALSE
                  AND COALESCE(l.line ->> 'account_id', l.line ->> 'account_role') IS NOT NULL
                  AND l.line ->> 'fund_id' ~ c_uuid
                  AND (l.line ->> 'missionary_id' ~ c_uuid) IS NOT FALSE
                  AND (l.line ->> 'debit_amount' ~ c_cents) IS NOT FALSE
                  AND (l.line ->> 'credit_amount' ~ c_cents) IS NOT FALSE
                  AND pg_catalog.num_nonnulls(
                        l.line ->> 'debit_amount', l.line ->> 'credit_amount') = 1
                  AND (l.line ->> 'donor_restriction' IN (
                        'with_donor_restrictions', 'without_donor_restrictions',
                        'not_applicable')) IS NOT FALSE
                  AND (l.line ->> 'restriction_key'
                       ~ '^((missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
                      ) IS NOT FALSE
                  AND (l.line ->> 'evidence_entry_id' ~ c_uuid) IS NOT FALSE
                  AND (l.line ->> 'evidence_ordinal' ~ '^[1-9][0-9]{0,3}$') IS NOT FALSE
                  AND (l.line ->> 'evidence_on' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$') IS NOT FALSE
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
                 'missionary_id', l.line ->> 'missionary_id',
                 'donor_restriction', l.line ->> 'donor_restriction',
                 'expense_function', l.line ->> 'expense_function',
                 'activity_region', l.line ->> 'activity_region')
               || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                 'restriction_key', l.line ->> 'restriction_key',
                 'evidence_entry_id', l.line ->> 'evidence_entry_id',
                 'evidence_ordinal', (l.line ->> 'evidence_ordinal')::INTEGER,
                 'evidence_on', (l.line ->> 'evidence_on')::DATE))
               ORDER BY l.ordinal), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines')
          WITH ORDINALITY AS l(line, ordinal)
    ) END
  ) || CASE WHEN (p_entry ->> 'other_order')::BOOLEAN
         THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END;
END;
$$;

REVOKE ALL ON FUNCTION private.native_entry_request_within(JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_request_within(JSONB, INTEGER) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.native_entry_shown(p_entry private.accounting_entries, p_lines JSONB)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH line AS (
    SELECT l.ordinal, l.account_id, l.account_role, l.debit_amount, l.credit_amount, l.fund_id,
           l.donor_restriction, l.expense_function, l.activity_region,
           l.missionary_id IS NOT NULL AS toward_missionary,
           l.restriction_key, l.evidence_entry_id, l.evidence_ordinal, l.evidence_on,
           s.entry_date AS evidence_entry_date,
           a.number AS account_number, a.name AS account_name, f.name AS fund_name
      FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
        ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
        credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
        expense_function TEXT, activity_region TEXT, restriction_key TEXT,
        evidence_entry_id UUID, evidence_ordinal INTEGER, evidence_on DATE)
      LEFT JOIN private.accounting_entries AS s
        ON s.tenant_id = (p_entry).tenant_id
       AND s.legal_entity_id = (p_entry).legal_entity_id
       AND s.native_preparation = (p_entry).native_preparation
       AND s.id = l.evidence_entry_id
      LEFT JOIN private.accounting_accounts AS a
        ON a.tenant_id = (p_entry).tenant_id
       AND a.legal_entity_id = (p_entry).legal_entity_id
       AND a.native_preparation = (p_entry).native_preparation
       AND a.account_id = l.account_id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = (p_entry).tenant_id
       AND f.legal_entity_id = (p_entry).legal_entity_id
       AND f.id = l.fund_id
       AND f.fund_kind <> 'missionary'
  )
  SELECT pg_catalog.jsonb_build_object(
    'lines', (
      SELECT COALESCE(
               pg_catalog.jsonb_agg(pg_catalog.to_jsonb(line) ORDER BY line.ordinal),
               '[]'::JSONB)
        FROM line
    ),
    'funds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(t.total ORDER BY t.place), '[]'::JSONB)
        FROM (
          SELECT pg_catalog.min(line.ordinal) AS place,
                 pg_catalog.jsonb_build_object(
                   'fund_id', line.fund_id,
                   'fund_name', pg_catalog.min(line.fund_name),
                   'debit_amount', COALESCE(pg_catalog.sum(line.debit_amount), 0),
                   'credit_amount', COALESCE(pg_catalog.sum(line.credit_amount), 0)
                 ) AS total
            FROM line
           GROUP BY line.fund_id
        ) AS t
    )
  );
$$;

REVOKE ALL ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_terms_line(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_terms_key TEXT,
  OUT line_id UUID,
  OUT can_be_read BOOLEAN
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_missionaries UUID[];
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  IF pg_catalog.starts_with(p_terms_key, 'missionary:') THEN
    v_missionaries := ARRAY(
      SELECT a.missionary_id
        FROM private.accounting_mapping_in_force(
               p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions') AS v
        JOIN private.accounting_mapping_assignments AS a
          ON a.tenant_id = v.tenant_id
         AND a.legal_entity_id = v.legal_entity_id
         AND a.destination = v.destination
         AND a.source_family = v.source_family
         AND a.version = v.version
       WHERE a.fund_id = p_fund_id);
  END IF;

  SELECT l.id, p_terms_key ~ '^(missionary:)?no_words_saved$' OR t.words IS NOT NULL
    INTO line_id, can_be_read
    FROM (
      SELECT o.* FROM public.posted_gift_lines AS o
       WHERE v_missionaries IS NULL
         AND o.tenant_id = p_tenant_id
         AND o.fund_id = p_fund_id
      UNION ALL
      SELECT o.* FROM public.posted_gift_lines AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.missionary_id = ANY (v_missionaries)
      UNION ALL
      SELECT o.* FROM public.funds AS f
        JOIN public.posted_gift_lines AS o
          ON o.tenant_id = f.tenant_id AND o.fund_id = f.id
       WHERE f.tenant_id = p_tenant_id
         AND f.missionary_id = ANY (v_missionaries)
    ) AS l
   CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
   WHERE l.legal_entity_id = p_legal_entity_id
     AND NOT l.is_fee_cover
     AND t.terms_key = p_terms_key
   LIMIT 1;

  IF line_id IS NULL THEN
    SELECT l.id, t.words IS NOT NULL OR p_terms_key ~ '^(missionary:)?no_words_saved$'
      INTO line_id, can_be_read
      FROM private.accounting_terms_decisions AS d
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = d.tenant_id AND l.id = d.read_from_line_id
     CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
     WHERE d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
       AND d.fund_id = p_fund_id
       AND d.terms_key = p_terms_key
     ORDER BY d.version DESC
     LIMIT 1;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT) TO tenant_guard;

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
  v_named JSONB;
BEGIN
  refusals := '[]'::JSONB;
  lines := '[]'::JSONB;

  IF (p_origin IN ('by_hand', 'restriction_release') AND p_request ->> 'entry_kind' = 'release')
     OR (p_origin <> 'source_fact' AND p_request ->> 'posting_intent_id' IS NOT NULL)
     OR (p_origin <> 'source_fact'
         AND pg_catalog.jsonb_path_exists(p_request, '$.lines[*].missionary_id ? (@ != null)'))
     OR (p_origin IN ('source_fact', 'opening')
         AND pg_catalog.jsonb_path_exists(p_request, '$.lines[*].restriction_key'))
     OR (p_origin <> 'restriction_release'
         AND (pg_catalog.jsonb_exists(p_request, 'other_order')
              OR pg_catalog.jsonb_path_exists(p_request, '$.lines[*].evidence_entry_id')
              OR pg_catalog.jsonb_path_exists(p_request, '$.lines[*].evidence_ordinal')
              OR pg_catalog.jsonb_path_exists(p_request, '$.lines[*].evidence_on')))
     OR (p_origin = 'restriction_release' AND p_request ->> 'correction' = 'adjustment') THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );
  IF p_origin IN ('by_hand', 'restriction_release') THEN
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
    WHEN p_origin IN ('by_hand', 'restriction_release') AND entry.entry_date > (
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
    SELECT e.id, e.origin, e.entry_date
      INTO v_original.id, v_original.origin, v_original.entry_date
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
      WHEN (p_origin = 'restriction_release') <> (v_original.origin = 'restriction_release')
        THEN '{"reason": "entry_is_release"}'::JSONB
      WHEN v_next IS NOT NULL THEN pg_catalog.jsonb_build_object(
        'reason', 'entry_already_corrected', 'entry_id', v_next)
      WHEN entry.correction = 'reversal' AND entry.entry_date < v_original.entry_date
        THEN '{"reason": "reversal_before_original"}'::JSONB
    END);
  END IF;

  v_asked := CASE WHEN entry.correction = 'reversal'
    THEN private.native_entry_reversed_lines(p_tenant_id, v_original.id)
    ELSE p_request -> 'lines' END;

  SELECT pg_catalog.jsonb_object_agg(r.ordinal, r.restriction_key) INTO v_named
    FROM private.native_line_restrictions(
      p_tenant_id, p_legal_entity_id, v_gate.native_preparation, p_origin,
      entry.posting_intent_id) AS r;

  FOR v_line IN
    SELECT l.*
      FROM pg_catalog.jsonb_to_recordset(v_asked) AS l(
             ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
             credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
             expense_function TEXT, activity_region TEXT, restriction_key TEXT,
             evidence_entry_id UUID, evidence_ordinal INTEGER, evidence_on DATE)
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
      'missionary_id', v_line.missionary_id,
      'donor_restriction', v_restriction,
      'expense_function', v_line.expense_function,
      'activity_region', v_line.activity_region,
      'restriction_key', CASE WHEN p_origin NOT IN ('source_fact', 'opening')
        THEN v_line.restriction_key
        WHEN v_restriction = 'with_donor_restrictions'
        THEN v_named ->> v_line.ordinal::TEXT END,
      'evidence_entry_id', v_line.evidence_entry_id,
      'evidence_ordinal', v_line.evidence_ordinal,
      'evidence_on', v_line.evidence_on);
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

  v_found := v_found || private.native_restriction_problems(
    entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order'));

  IF p_origin IN ('by_hand', 'restriction_release') AND EXISTS (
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
    (pg_catalog.jsonb_build_object(
      'content', private.native_entry_content(entry, (
        SELECT pg_catalog.jsonb_agg(l.line OPERATOR(pg_catalog.-) 'missionary_id' ORDER BY l.place)
          FROM pg_catalog.jsonb_array_elements(lines) WITH ORDINALITY AS l(line, place))),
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
    ) || CASE WHEN p_origin = 'restriction_release' THEN pg_catalog.jsonb_build_object(
      'restrictions', (
        SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(n)
                 ORDER BY n.fund_id, n.restriction_key COLLATE "C")
          FROM private.native_restriction_ends(
            p_tenant_id, p_legal_entity_id, v_gate.native_preparation) AS n
         WHERE EXISTS (
           SELECT 1 FROM pg_catalog.jsonb_to_recordset(lines)
                    AS l(fund_id UUID, restriction_key TEXT)
            WHERE l.restriction_key = n.restriction_key
              AND l.fund_id = COALESCE(n.fund_id, l.fund_id))
      )) ELSE '{}'::JSONB END)::TEXT, 'UTF8')), 'hex');
END;
$$;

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
  v_held RECORD;
  v_entry private.accounting_entries;
BEGIN
  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release')) IS NOT TRUE
     OR (p_origin <> 'source_fact' AND (p_person).actor_id IS NULL)
     OR (p_origin IN ('by_hand', 'restriction_release') AND p_basis_sha256 IS NULL)
     OR (p_origin = 'source_fact' AND p_basis_sha256 IS NOT NULL) THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0)
  );

  SELECT e.id, e.legal_entity_id, e.origin, e.posted_by, e.request_sha256
    INTO v_held
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.command_id = p_command_id;

  IF FOUND THEN
    IF v_held.legal_entity_id <> p_legal_entity_id
       OR v_held.origin <> p_origin
       OR v_held.posted_by IS DISTINCT FROM (p_person).actor_id
       OR v_held.request_sha256 <> pg_catalog.encode(
            pg_catalog.sha256(pg_catalog.convert_to(v_request::TEXT, 'UTF8')), 'hex') THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', p_tenant_id,
      'legal_entity_id', p_legal_entity_id,
      'entry_id', v_held.id
    );
  END IF;

  SELECT e.id INTO v_held
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posting_intent_id = (v_request ->> 'posting_intent_id')::UUID;

  IF FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'already_posted', 'entry_id', v_held.id);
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
  v_entry.content_seal := pg_catalog.gen_random_uuid();
  v_entry.command_id := p_command_id;
  v_entry.posted_at := pg_catalog.clock_timestamp();
  v_entry.posted_by := (p_person).actor_id;
  v_entry.posted_by_assignment_id := (p_person).assignment_id;
  v_entry.content := private.native_entry_content(v_entry, v_check.lines);
  v_entry.content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(v_entry.content, 'UTF8')), 'hex');

  -- The lines hold their Funds by a foreign key, one after the other. Giving closes a Fund
  -- together with the pinned ones in the order of their IDs, so the books take that order.
  PERFORM 1
     FROM public.funds AS f
    WHERE f.tenant_id = p_tenant_id
      AND f.id IN (
        SELECT l.fund_id FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(fund_id UUID))
    ORDER BY f.id
      FOR KEY SHARE;

  INSERT INTO private.accounting_entries SELECT v_entry.*;

  INSERT INTO private.accounting_entry_lines (
    tenant_id, entry_id, ordinal, account_id, account_role, debit_amount,
    credit_amount, fund_id, missionary_id, donor_restriction, expense_function, activity_region,
    restriction_key, evidence_entry_id, evidence_ordinal, evidence_on
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.missionary_id, l.donor_restriction, l.expense_function,
         l.activity_region, l.restriction_key, l.evidence_entry_id, l.evidence_ordinal,
         l.evidence_on
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
      expense_function TEXT, activity_region TEXT, restriction_key TEXT,
      evidence_entry_id UUID, evidence_ordinal INTEGER, evidence_on DATE);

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
      'content_sha256', v_entry.content_sha256,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    ) || CASE WHEN pg_catalog.jsonb_exists(v_request, 'other_order')
           THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'entry_id', v_entry.id
  );
END;
$$;

REVOKE ALL ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_refund_candidate(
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
      ELSIF v_gift.id IS NULL AND EXISTS (
        SELECT 1 FROM pg_catalog.jsonb_array_elements(v_turn -> 'parts') AS p(part)
         WHERE p.part ->> 'donor_restriction' = 'with_donor_restrictions'
      ) THEN
        v_reason := 'opening_restriction_unknown';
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
                 'restriction_key', CASE WHEN p.part ->> 'donor_restriction' = 'with_donor_restrictions' THEN (
                   SELECT a.answer ->> 'terms_key'
                     FROM private.accounting_posting_intents AS g
                    CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
                            g.intent_content::JSONB #> '{eligibility,lines}') AS a(answer)
                    WHERE g.tenant_id = p_tenant_id
                      AND g.id = (v_item ->> 'gift_intent_id')::UUID
                      AND a.answer ->> 'posted_gift_line_id' = p.part ->> 'posted_gift_line_id')
                 END,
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

  shortfalls := private.accounting_restriction_shortfalls(
    p_tenant_id, p_legal_entity_id, native_preparation, v_unposted, FALSE);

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

CREATE OR REPLACE FUNCTION private.accounting_refund_release_complete(p_release private.accounting_releases)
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
  ), changes AS (
    SELECT COALESCE(pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'fund_id', l.fund_id,
               'restriction_key', l.restriction_key,
               'net', COALESCE(l.credit_amount, -l.debit_amount))), '[]'::JSONB) AS lines
      FROM booked AS b
      JOIN private.accounting_entries AS e
        ON e.tenant_id = b.tenant_id
       AND e.posting_intent_id = b.id
       AND e.legal_entity_id = (p_release).legal_entity_id
       AND e.native_preparation = (p_release).native_preparation
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
     WHERE l.restriction_key IS NOT NULL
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
    AND r.content -> 'shortfalls' = private.accounting_restriction_shortfalls(
          (p_release).tenant_id, (p_release).legal_entity_id,
          (p_release).native_preparation, (SELECT c.lines FROM changes AS c), TRUE)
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
ALTER FUNCTION private.accounting_refund_release_complete(private.accounting_releases) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_refund_release_complete(private.accounting_releases)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_refund_release_complete(private.accounting_releases)
  TO postgres;

DROP FUNCTION private.accounting_restricted_balances(UUID, UUID, BIGINT, UUID[]);

CREATE FUNCTION private.accounting_entry_restrictions_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_origin TEXT;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || NEW.tenant_id::TEXT, 0)
  );

  IF NEW.corrects_entry_id IS NOT NULL THEN
    SELECT e.origin INTO v_origin
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.corrects_entry_id;

    IF (NEW.origin = 'restriction_release') <> (v_origin = 'restriction_release')
       OR NEW.origin = 'restriction_release' AND NEW.correction <> 'reversal' THEN
      RAISE EXCEPTION 'accounting_entry_is_release'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  IF NEW.origin <> 'restriction_release' AND EXISTS (
    SELECT 1 FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
       AND (l.evidence_entry_id IS NOT NULL OR l.evidence_on IS NOT NULL)
  ) THEN
    RAISE EXCEPTION 'accounting_entry_evidence_without_release'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.origin IN ('source_fact', 'opening') THEN
    IF EXISTS (
      SELECT 1
        FROM private.accounting_entry_lines AS l
        LEFT JOIN private.native_line_restrictions(
          NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation, NEW.origin,
          NEW.posting_intent_id) AS s ON s.ordinal = l.ordinal
       WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
         AND l.restriction_key IS NOT NULL
         AND l.restriction_key IS DISTINCT FROM s.restriction_key
    ) THEN
      RAISE EXCEPTION 'accounting_entry_restriction_not_of_source'
        USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
       AND l.restriction_key IS NOT NULL
  ) THEN
    IF NEW.origin = 'restriction_release' THEN
      RAISE EXCEPTION 'accounting_release_malformed'
        USING ERRCODE = '23514';
    END IF;

    RETURN NULL;
  END IF;

  IF EXISTS (
    SELECT 1
      FROM (
        SELECT DISTINCT l.fund_id, l.restriction_key
          FROM private.accounting_entry_lines AS l
         WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
           AND l.restriction_key IS NOT NULL
      ) AS r
     WHERE NOT private.native_restriction_is_known(
       NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation, r.fund_id,
       r.restriction_key, NEW.id)
  ) THEN
    RAISE EXCEPTION 'accounting_entry_restriction_unknown'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.origin = 'restriction_release' AND NEW.correction IS NULL AND (
    SELECT pg_catalog.count(DISTINCT l.fund_id) = 1
           AND pg_catalog.count(DISTINCT l.restriction_key) = 1
           AND pg_catalog.bool_and((l.restriction_key IS NOT NULL) = (l.debit_amount IS NOT NULL))
      FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
  ) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_release_malformed'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.accounting_entry_lines AS l
      LEFT JOIN private.native_release_evidence(
        NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation, ARRAY(
          SELECT n.evidence_entry_id FROM private.accounting_entry_lines AS n
           WHERE n.tenant_id = NEW.tenant_id AND n.entry_id = NEW.id
             AND n.evidence_entry_id IS NOT NULL), NULL, NULL, NEW.entry_date) AS x
        ON x.entry_id = l.evidence_entry_id AND x.ordinal = l.evidence_ordinal
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
       AND l.debit_amount IS NOT NULL
       AND CASE WHEN l.evidence_entry_id IS NOT NULL
                THEN ((x.kind = 'asset') = (l.evidence_on IS NOT NULL)
                      AND GREATEST(x.entry_date, l.evidence_on) <= NEW.entry_date
                      AND x.remaining >= 0) IS NOT TRUE
                WHEN l.evidence_on IS NOT NULL THEN l.evidence_on >= NEW.entry_date
                ELSE FALSE END
  ) THEN
    RAISE EXCEPTION 'accounting_release_beyond_evidence'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM (
        SELECT l.fund_id, l.restriction_key
          FROM private.accounting_entry_lines AS l
         WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
           AND l.restriction_key IS NOT NULL
         GROUP BY l.fund_id, l.restriction_key
        HAVING pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) < 0
      ) AS r
     CROSS JOIN LATERAL private.native_restriction_balances(
       NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation, r.fund_id,
       r.restriction_key, NULL) AS b
     WHERE NOT b.when_spent AND b.day = NEW.entry_date AND b.lowest < 0
  ) THEN
    RAISE EXCEPTION 'accounting_restriction_overdrawn'
      USING ERRCODE = '23514';
  END IF;

  RETURN NULL;
END;
$$;

ALTER FUNCTION private.accounting_entry_restrictions_complete() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_entry_restrictions_complete()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_entry_restrictions_complete() TO postgres;

COMMENT ON FUNCTION private.accounting_entry_restrictions_complete() IS
  'Checks that run one after the other before the transaction ends, whoever writes: a restricted line of a gift or an opening names the restriction of its source, a line by hand one that exists, a release has its shape and its evidence, a release rests on no more than what its evidence has left on its day and later, and it and an entry by hand leave no restriction below zero on their day or later. The posting commands hold accounting_books exclusively, which makes these checks exact between two of them; this function takes that lock shared and cannot see an entry that another transaction has not committed (AL-3702).';

CREATE CONSTRAINT TRIGGER accounting_entries_restrictions
  AFTER INSERT ON private.accounting_entries
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW
  EXECUTE FUNCTION private.accounting_entry_restrictions_complete();
ALTER TABLE private.accounting_entries
  ENABLE ALWAYS TRIGGER accounting_entries_restrictions;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.preview_accounting_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry JSONB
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
  v_check RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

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

  SELECT * INTO v_check
    FROM private.native_entry_check(
      v_ctx.tenant_id, v_entity,
      private.native_origin_of_correction(v_ctx.tenant_id, v_entity, p_entry), v_ctx,
      private.native_entry_request(p_entry));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preview_sha256', v_check.basis_sha256,
    'amount', (v_check.entry).amount,
    'refusals', v_check.refusals
  ) || private.native_entry_shown(v_check.entry, v_check.lines);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.preview_accounting_entry(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_accounting_entry(UUID, UUID, JSONB) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.post_accounting_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry JSONB,
  p_preview_sha256 TEXT,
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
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

  RETURN private.post_native_entry(
    v_ctx.tenant_id, v_entity,
    private.native_origin_of_correction(v_ctx.tenant_id, v_entity, p_entry), v_ctx, p_entry,
    p_preview_sha256, p_command_id, p_correlation_id);
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.post_accounting_entry(UUID, UUID, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.post_accounting_entry(UUID, UUID, JSONB, TEXT, UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_entries(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_period_start DATE,
  p_fund_id UUID,
  p_chart_entry_id UUID,
  p_after_entry_id UUID,
  p_origin TEXT DEFAULT NULL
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
  v_after private.accounting_entries;
  v_entries JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release')) IS FALSE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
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

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF p_after_entry_id IS NOT NULL THEN
    SELECT e.entry_date, e.posted_at, e.id
      INTO v_after.entry_date, v_after.posted_at, v_after.id
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.legal_entity_id = v_entity
       AND e.native_preparation = v_books.native_preparation
       AND e.id = p_after_entry_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'entry_unknown');
    END IF;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'entry_id', s.id,
             'entry_date', s.entry_date,
             'entry_kind', s.entry_kind,
             'origin', s.origin,
             'amount', s.amount,
             'reason', s.reason,
             'reference', s.reference,
             'correction', s.correction,
             'corrects_entry_id', s.corrects_entry_id,
             'corrected_by_entry_id', (
               SELECT n.id FROM private.accounting_entries AS n
                WHERE n.tenant_id = s.tenant_id AND n.corrects_entry_id = s.id
             ),
             'expenses', (
               SELECT COALESCE(pg_catalog.jsonb_agg(DISTINCT pg_catalog.jsonb_build_object(
                        'expense_function', l.expense_function,
                        'activity_region', l.activity_region)), '[]'::JSONB)
                 FROM private.accounting_entry_lines AS l
                WHERE l.tenant_id = s.tenant_id AND l.entry_id = s.id
                  AND l.expense_function IS NOT NULL
             ),
             'source', private.native_entry_source(s.tenant_id, s.posting_intent_id),
             'posted_at', s.posted_at,
             'posted_by_name', NULLIF(
               private.profile_display_name(s.posted_by), s.posted_by::TEXT)
           ) ORDER BY s.entry_date DESC, s.posted_at DESC, s.id DESC), '[]'::JSONB)
    INTO v_entries
    FROM (
      SELECT e.tenant_id, e.id, e.entry_date, e.entry_kind, e.origin, e.amount, e.reason,
             e.reference, e.correction, e.corrects_entry_id, e.posting_intent_id, e.posted_at,
             e.posted_by
        FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_books.native_preparation
         AND (p_origin IS NULL OR e.origin = p_origin)
         AND (p_period_start IS NULL
              OR e.entry_date >= p_period_start
                 AND e.entry_date < p_period_start + INTERVAL '1 month')
         AND (p_fund_id IS NULL OR EXISTS (
               SELECT 1 FROM private.accounting_entry_lines AS l
                WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id
                  AND l.fund_id = p_fund_id))
         AND (p_chart_entry_id IS NULL OR EXISTS (
               SELECT 1 FROM private.accounting_entry_lines AS l
                WHERE l.tenant_id = e.tenant_id AND l.entry_id = e.id
                  AND l.account_id = p_chart_entry_id))
         AND (p_after_entry_id IS NULL
              OR (e.entry_date, e.posted_at, e.id)
                 < (v_after.entry_date, v_after.posted_at, v_after.id))
       ORDER BY e.entry_date DESC, e.posted_at DESC, e.id DESC
       LIMIT 51
    ) AS s;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'state', v_books.state,
    'today', (
      SELECT (pg_catalog.clock_timestamp()
              AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
        FROM public.legal_entities AS le
       WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity
    ),
    'roles_by_hand', (
      SELECT pg_catalog.jsonb_object_agg(r.account_role, r.donor_restrictions)
        FROM private.accounting_account_roles() AS r
       WHERE private.native_entry_role_problem(r.account_role, 'by_hand') IS NULL
    ),
    'activity_location', COALESCE((
      SELECT v.content::JSONB #>> '{choices,native_books,foreign_activity_location}'
        FROM private.accounting_policy_in_force(
          v_ctx.tenant_id, v_entity, 'posted_contributions') AS v
    ), 'not_decided'),
    'entries', CASE WHEN pg_catalog.jsonb_array_length(v_entries) > 50
      THEN v_entries - 50 ELSE v_entries END,
    'more', pg_catalog.jsonb_array_length(v_entries) > 50
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT) TO authenticated;

-- Change just the decision fields. The rule that withholds words naming a
-- protected missionary can land independently and must survive either direction.
DO $terms$
DECLARE
  v_source TEXT := pg_catalog.pg_get_functiondef(
    'tenant_guard.read_accounting_donor_terms(uuid,uuid)'::REGPROCEDURE
  );
  v_before CONSTANT TEXT := $before$                         'held_as', d.held_as,
                         'reason', CASE WHEN f.missionary_id IS NULL THEN d.reason END,$before$;
  v_after CONSTANT TEXT := $after$                         'held_as', d.held_as,
                         'ends_by', d.ends_by,
                         'ends_on', d.ends_on,
                         'reason', CASE WHEN f.missionary_id IS NULL THEN d.reason END,$after$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(v_source, v_before)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected text of tenant_guard.read_accounting_donor_terms(uuid,uuid)';
  END IF;

  EXECUTE pg_catalog.replace(v_source, v_before, v_after);
END;
$terms$;

RESET ROLE;
DROP FUNCTION public.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID);
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.decide_accounting_donor_terms(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_terms_key TEXT,
  p_expected_version BIGINT,
  p_donor_restriction TEXT,
  p_support_condition TEXT,
  p_held_as TEXT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID,
  p_ends_by TEXT DEFAULT NULL,
  p_ends_on DATE DEFAULT NULL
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
  v_fund RECORD;
  v_line RECORD;
  v_held private.accounting_terms_decisions;
  v_version BIGINT;
  v_now TIMESTAMPTZ;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.confirm_policy');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF (p_fund_id IS NOT NULL
      AND p_terms_key ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'
      AND p_expected_version >= 0
      AND p_donor_restriction IN ('with_donor_restrictions', 'without_donor_restrictions')
      AND p_support_condition IN ('conditional', 'unconditional')
      AND p_held_as IN ('own', 'agent')
      AND CASE WHEN p_ends_by IS NULL THEN p_ends_on IS NULL
               ELSE p_donor_restriction = 'with_donor_restrictions'
                    AND p_ends_by IN ('purpose', 'date', 'purpose_and_date', 'placed_in_service',
                                      'never')
                    AND (p_ends_by IN ('date', 'purpose_and_date')) = (p_ends_on IS NOT NULL)
                    AND (p_ends_on IS NULL OR p_ends_on BETWEEN '1900-01-01' AND '9999-12-31')
          END
      AND p_command_id IS NOT NULL
      AND p_correlation_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_donor_terms_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.confirm_policy');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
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

  SELECT * INTO v_held
    FROM private.accounting_terms_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.command_id = p_command_id;

  IF FOUND THEN
    IF (v_held.decided_by = v_ctx.actor_id
        AND v_held.legal_entity_id = v_entity
        AND v_held.fund_id = p_fund_id
        AND v_held.terms_key = p_terms_key
        AND v_held.replaces_version = p_expected_version
        AND v_held.donor_restriction = p_donor_restriction
        AND v_held.support_condition = p_support_condition
        AND v_held.held_as = p_held_as
        AND v_held.ends_by IS NOT DISTINCT FROM p_ends_by
        AND v_held.ends_on IS NOT DISTINCT FROM p_ends_on
        AND v_held.reason IS NOT DISTINCT FROM v_reason) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'fund_id', v_held.fund_id,
      'terms_key', v_held.terms_key,
      'version', v_held.version,
      'decided_at', v_held.decided_at
    );
  END IF;

  SELECT f.id, f.missionary_id
    INTO v_fund
    FROM public.funds AS f
   WHERE f.tenant_id = v_ctx.tenant_id
     AND f.legal_entity_id = v_entity
     AND f.id = p_fund_id
     FOR KEY SHARE;

  SELECT t.line_id, t.can_be_read
    INTO v_line
    FROM private.accounting_terms_line(
      v_ctx.tenant_id, v_entity, v_fund.id, p_terms_key) AS t;

  SELECT * INTO v_held
    FROM private.accounting_terms_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.fund_id = p_fund_id
     AND d.terms_key = p_terms_key
   ORDER BY d.version DESC
   LIMIT 1;
  v_version := COALESCE(v_held.version, 0);

  v_problem := CASE
    WHEN v_line.line_id IS NULL THEN 'terms_not_found'
    WHEN v_fund.missionary_id IS NOT NULL THEN 'fund_is_a_missionarys'
    WHEN v_line.can_be_read IS NOT TRUE THEN 'words_not_shown'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  ELSIF p_expected_version <> v_version THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'version', v_version);
  END IF;

  v_problem := CASE
    WHEN v_held.donor_restriction = p_donor_restriction
     AND v_held.support_condition = p_support_condition
     AND v_held.held_as = p_held_as
     AND v_held.ends_by IS NOT DISTINCT FROM p_ends_by
     AND v_held.ends_on IS NOT DISTINCT FROM p_ends_on THEN 'nothing_changed'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN v_reason ~ '[[:cntrl:]]' THEN 'reason_not_plain'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  v_now := GREATEST(
    pg_catalog.clock_timestamp(),
    v_held.decided_at + INTERVAL '1 microsecond'
  );

  INSERT INTO private.accounting_terms_decisions (
    tenant_id, legal_entity_id, fund_id, terms_key, version, replaces_version,
    read_from_line_id, donor_restriction, support_condition, held_as, reason,
    decided_at, decided_by, decided_by_assignment_id, command_id, ends_by, ends_on
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_fund_id, p_terms_key, v_version + 1, v_version,
    v_line.line_id, p_donor_restriction, p_support_condition, p_held_as, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id, p_ends_by, p_ends_on
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id,
    v_ctx.actor_id,
    'accounting_donor_terms_decided',
    'legal_entity',
    v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'fund_id', p_fund_id,
      'terms_key', p_terms_key,
      'version', v_version + 1,
      'donor_restriction', p_donor_restriction,
      'support_condition', p_support_condition,
      'held_as', p_held_as,
      'ends_by', p_ends_by,
      'ends_on', p_ends_on,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'fund_id', p_fund_id,
    'terms_key', p_terms_key,
    'version', v_version + 1,
    'decided_at', v_now
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE) TO authenticated;

CREATE FUNCTION tenant_guard.read_accounting_restrictions(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_skip INTEGER,
  p_set_aside_skip INTEGER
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
  v_books RECORD;
  v_today DATE;
  v_answer JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF (p_skip >= 0 AND p_set_aside_skip >= 0) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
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

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
    INTO v_today
    FROM public.legal_entities AS le
   WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity;

  WITH fund AS MATERIALIZED (
    SELECT f.id AS fund_id, CASE WHEN f.missionary_id IS NULL THEN f.name END AS fund_name
      FROM public.funds AS f
     WHERE f.tenant_id = v_ctx.tenant_id AND f.legal_entity_id = v_entity
  ), held AS MATERIALIZED (
    SELECT b.fund_id, b.restriction_key,
           COALESCE((pg_catalog.array_agg(b.balance ORDER BY b.day DESC)
             FILTER (WHERE b.day <= v_today))[1], 0) AS held,
           COALESCE((pg_catalog.array_agg(b.lowest ORDER BY b.day DESC)
             FILTER (WHERE b.day <= v_today))[1], 0) AS lowest,
           pg_catalog.min(b.day) AS first_on
      FROM private.native_restriction_balances(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, p_fund_id, NULL, NULL) AS b
     WHERE NOT b.when_spent
     GROUP BY b.fund_id, b.restriction_key
  ), due AS MATERIALIZED (
    SELECT d.*, pg_catalog.row_number() OVER (
             PARTITION BY d.fund_id, d.restriction_key
             ORDER BY d.waits_for NULLS FIRST, d.since, d.evidence_entry_id, d.evidence_ordinal) AS place
      FROM private.native_releases_due(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, v_today, p_fund_id) AS d
  ), summed AS (
    SELECT d.fund_id, d.restriction_key,
           pg_catalog.count(*) FILTER (WHERE d.waits_for IS NULL) AS count,
           COALESCE(pg_catalog.sum(d.amount) FILTER (WHERE d.waits_for IS NULL), 0) AS amount,
           pg_catalog.min(d.since) FILTER (WHERE d.waits_for IS NULL) AS since,
           COALESCE(pg_catalog.sum(d.amount) FILTER (WHERE d.waits_for IS NOT NULL), 0) AS waiting
      FROM due AS d
     GROUP BY d.fund_id, d.restriction_key
  ), listed AS MATERIALIZED (
    SELECT h.*, f.fund_name, n.version, n.restricted, n.ends_by, n.ends_on,
           CASE WHEN f.fund_name IS NOT NULL THEN n.purpose END AS purpose,
           COALESCE(s.count, 0) AS due_count, COALESCE(s.amount, 0) AS due_amount,
           s.since AS due_since, COALESCE(s.waiting, 0) AS waiting,
           pg_catalog.row_number() OVER (
             ORDER BY COALESCE(s.count, 0) = 0, pg_catalog.lower(f.fund_name) NULLS LAST,
                      h.fund_id, n.ends_on NULLS LAST, h.first_on,
                      h.restriction_key COLLATE "C") AS place
      FROM held AS h
      JOIN fund AS f ON f.fund_id = h.fund_id
      LEFT JOIN private.native_restriction_ends(
        v_ctx.tenant_id, v_entity, v_books.native_preparation) AS n
        ON n.restriction_key = h.restriction_key
       AND COALESCE(n.fund_id, h.fund_id) = h.fund_id
      LEFT JOIN summed AS s
        ON s.fund_id = h.fund_id AND s.restriction_key = h.restriction_key
  ), page AS (
    SELECT l.* FROM listed AS l
     WHERE l.place > p_skip AND l.place <= p_skip::BIGINT + 51
  ), corrected AS MATERIALIZED (
    SELECT x.*
      FROM private.native_release_evidence(
        v_ctx.tenant_id, v_entity, v_books.native_preparation,
        ARRAY(SELECT DISTINCT l.evidence_entry_id
                FROM private.accounting_entries AS c
               CROSS JOIN LATERAL (VALUES (c.id), (c.corrects_entry_id)) AS t(id)
                JOIN private.accounting_entry_lines AS l
                  ON l.tenant_id = c.tenant_id AND l.evidence_entry_id = t.id
               WHERE c.tenant_id = v_ctx.tenant_id
                 AND c.corrects_entry_id IS NOT NULL),
        NULL, NULL, NULL) AS x
     WHERE x.released > 0
  ), of_account AS (
    SELECT c.first_entry_id, c.fund_id, c.kind, c.account_id,
           pg_catalog.sum(c.released) AS released, pg_catalog.min(c.of_kind) AS of_kind,
           pg_catalog.min(c.of_entry) AS of_entry,
           LEAST(pg_catalog.sum(c.released), GREATEST(-pg_catalog.min(c.of_account), 0)) AS excess
      FROM corrected AS c
     GROUP BY c.first_entry_id, c.fund_id, c.kind, c.account_id
  ), of_kind AS (
    SELECT a.first_entry_id, a.fund_id, pg_catalog.sum(a.released) AS released,
           pg_catalog.min(a.of_entry) AS of_entry,
           LEAST(pg_catalog.sum(a.released),
                 GREATEST(pg_catalog.sum(a.excess), -pg_catalog.min(a.of_kind))) AS excess
      FROM of_account AS a
     GROUP BY a.first_entry_id, a.fund_id, a.kind
  ), larger AS MATERIALIZED (
    SELECT o.*, t.entry_id, t.ordinal, t.entry_date, t.account_id,
           pg_catalog.count(*) OVER () AS in_all
      FROM (
        SELECT k.first_entry_id, k.fund_id, pg_catalog.sum(k.released) AS released,
               LEAST(pg_catalog.sum(k.released),
                     GREATEST(pg_catalog.sum(k.excess), -pg_catalog.min(k.of_entry))) AS excess
          FROM of_kind AS k
         GROUP BY k.first_entry_id, k.fund_id
      ) AS o
     CROSS JOIN LATERAL (
       SELECT c.entry_id, c.ordinal, c.entry_date, c.account_id
         FROM corrected AS c
        WHERE c.first_entry_id = o.first_entry_id AND c.fund_id = o.fund_id
        ORDER BY c.remaining, c.entry_date, c.entry_id, c.ordinal
        LIMIT 1
     ) AS t
     WHERE o.excess > 0
     ORDER BY t.entry_date, t.entry_id, t.ordinal
     LIMIT 50
  ), apart AS MATERIALIZED (
    SELECT v.*
      FROM private.native_release_reviews(
        v_ctx.tenant_id, v_entity, v_books.native_preparation) AS v
     WHERE p_fund_id IS NULL OR v.fund_id = p_fund_id OR v.fund_id IS NULL
  )
  SELECT pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'state', v_books.state,
    'today', v_today,
    'earlier_expense', private.native_earlier_expense(v_ctx.tenant_id, v_entity),
    'due_count', (
      SELECT COALESCE(pg_catalog.sum(l.due_count), 0) FROM listed AS l
       WHERE l.fund_name IS NOT NULL),
    'due_amount', (
      SELECT COALESCE(pg_catalog.sum(l.due_amount), 0) FROM listed AS l
       WHERE l.fund_name IS NOT NULL),
    'more', (SELECT pg_catalog.count(*) FROM page) > 50,
    'restrictions', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fund_id', p.fund_id,
                 'fund_name', p.fund_name,
                 'restriction_key', p.restriction_key,
                 'purpose', p.purpose,
                 'version', p.version,
                 'restricted', p.restricted IS NOT FALSE,
                 'ends_by', p.ends_by,
                 'ends_on', p.ends_on,
                 'held', p.held,
                 'lowest', p.lowest,
                 'first_on', p.first_on,
                 'due_count', p.due_count,
                 'due_amount', p.due_amount,
                 'due_since', p.due_since,
                 'waits_for_rule', p.waiting,
                 'due', (
                   SELECT COALESCE(pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'entry_id', d.evidence_entry_id,
                              'ordinal', d.evidence_ordinal,
                              'amount', d.amount,
                              'since', d.since,
                              'entry_date', e.entry_date,
                              'reference', e.reference,
                              'account_number', a.number,
                              'account_name', a.name)
                            ORDER BY d.place), '[]'::JSONB)
                     FROM due AS d
                     LEFT JOIN private.accounting_entries AS e
                       ON e.tenant_id = v_ctx.tenant_id AND e.id = d.evidence_entry_id
                     LEFT JOIN private.accounting_entry_lines AS l
                       ON l.tenant_id = v_ctx.tenant_id
                      AND l.entry_id = d.evidence_entry_id
                      AND l.ordinal = d.evidence_ordinal
                     LEFT JOIN private.accounting_accounts AS a
                       ON a.tenant_id = v_ctx.tenant_id AND a.account_id = l.account_id
                    WHERE d.fund_id = p.fund_id
                      AND d.restriction_key = p.restriction_key
                      AND d.waits_for IS NULL
                      AND d.place <= 10))
               ORDER BY p.place) FILTER (WHERE p.place <= p_skip::BIGINT + 50), '[]'::JSONB)
        FROM page AS p
    ),
    'beyond_evidence_count', COALESCE((SELECT pg_catalog.max(x.in_all) FROM larger AS x), 0),
    'beyond_evidence', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'entry_id', x.entry_id,
                 'ordinal', x.ordinal,
                 'entry_date', x.entry_date,
                 'fund_name', f.fund_name,
                 'account_number', a.number,
                 'account_name', a.name,
                 'released', x.released,
                 'excess', x.excess,
                 'in_missionary_fund', t.hidden,
                 'releases', t.releases)
               ORDER BY x.entry_date, x.entry_id, x.ordinal), '[]'::JSONB)
        FROM larger AS x
        JOIN fund AS f ON f.fund_id = x.fund_id
        LEFT JOIN private.accounting_accounts AS a
          ON a.tenant_id = v_ctx.tenant_id AND a.account_id = x.account_id
       CROSS JOIN LATERAL (
         SELECT pg_catalog.jsonb_agg(r.id ORDER BY r.posted_at DESC, r.id) AS releases,
                COALESCE(pg_catalog.bool_or(EXISTS (
                  SELECT 1 FROM private.accounting_entry_lines AS l
                    JOIN fund AS w ON w.fund_id = l.fund_id
                   WHERE l.tenant_id = v_ctx.tenant_id AND l.entry_id = r.id
                     AND w.fund_name IS NULL)), FALSE) AS hidden
           FROM private.accounting_entries AS r
          WHERE r.tenant_id = v_ctx.tenant_id
            AND r.origin = 'restriction_release'
            AND r.correction IS DISTINCT FROM 'reversal'
            AND NOT EXISTS (
              SELECT 1 FROM private.accounting_entries AS n
               WHERE n.tenant_id = r.tenant_id AND n.corrects_entry_id = r.id)
            AND r.id IN (
              SELECT l.entry_id FROM private.accounting_entry_lines AS l
                JOIN corrected AS c
                  ON c.entry_id = l.evidence_entry_id
                 AND c.ordinal = l.evidence_ordinal
               WHERE l.tenant_id = v_ctx.tenant_id
                 AND c.first_entry_id = x.first_entry_id
                 AND c.fund_id = x.fund_id)
       ) AS t
    ),
    'set_aside_count', (SELECT pg_catalog.count(*) FROM apart),
    'set_aside', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'finding', r.finding,
                 'fund_id', r.fund_id,
                 'fund_name', f.fund_name,
                 'restriction_key', r.restriction_key,
                 'entry_id', r.evidence_entry_id,
                 'ordinal', r.evidence_ordinal,
                 'entry_date', e.entry_date,
                 'account_number', a.number,
                 'account_name', a.name,
                 'evidence_amount', COALESCE(l.debit_amount, r.amount),
                 'reason', CASE WHEN NOT EXISTS (
                     SELECT 1 FROM fund AS w
                      WHERE w.fund_id IN (r.fund_id, l.fund_id) AND w.fund_name IS NULL)
                   THEN r.reason END,
                 'reviewed_at', r.reviewed_at,
                 'reviewed_by_name', NULLIF(
                   private.profile_display_name(r.reviewed_by), r.reviewed_by::TEXT))
               ORDER BY r.sequence DESC), '[]'::JSONB)
        FROM (
          SELECT v.*
            FROM apart AS v
           ORDER BY v.sequence DESC
          OFFSET p_set_aside_skip
           LIMIT 50
        ) AS r
        LEFT JOIN private.accounting_entries AS e
          ON e.tenant_id = v_ctx.tenant_id AND e.id = r.evidence_entry_id
        LEFT JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = v_ctx.tenant_id
         AND l.entry_id = r.evidence_entry_id AND l.ordinal = r.evidence_ordinal
        LEFT JOIN private.accounting_accounts AS a
          ON a.tenant_id = v_ctx.tenant_id AND a.account_id = l.account_id
        LEFT JOIN fund AS f ON f.fund_id = COALESCE(r.fund_id, l.fund_id)
    )
  ) INTO v_answer;

  RETURN v_answer;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_accounting_restrictions(UUID, UUID, UUID, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_restrictions(UUID, UUID, UUID, INTEGER, INTEGER) TO authenticated;

CREATE FUNCTION tenant_guard.read_restriction_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_after_entry_id UUID,
  p_after_ordinal INTEGER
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
  v_books RECORD;
  v_after DATE;
  v_lines JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF p_fund_id IS NULL
     OR pg_catalog.num_nonnulls(p_after_entry_id, p_after_ordinal) = 1 THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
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

  IF NOT EXISTS (
    SELECT 1 FROM public.funds AS f
     WHERE f.tenant_id = v_ctx.tenant_id AND f.legal_entity_id = v_entity AND f.id = p_fund_id
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'fund_unknown');
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF p_after_entry_id IS NOT NULL THEN
    SELECT e.entry_date INTO v_after
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.legal_entity_id = v_entity
       AND e.id = p_after_entry_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'entry_unknown');
    END IF;
  END IF;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'entry_id', s.entry_id,
             'ordinal', s.ordinal,
             'kind', s.kind,
             'entry_date', s.entry_date,
             'reason', e.reason,
             'reference', e.reference,
             'account_number', a.number,
             'account_name', a.name,
             'amount', s.amount,
             'released', s.released,
             'remaining', s.remaining,
             'left_together', s.left_together,
             'other_source', EXISTS (
               SELECT 1 FROM private.native_release_reviews(
                 v_ctx.tenant_id, v_entity, v_books.native_preparation) AS r
                WHERE r.finding = 'other_source'
                  AND r.evidence_entry_id = s.entry_id
                  AND r.evidence_ordinal = s.ordinal))
           ORDER BY s.entry_date DESC, s.entry_id, s.ordinal), '[]'::JSONB)
    INTO v_lines
    FROM (
      SELECT x.*
        FROM (
          SELECT v.*,
                 LEAST(
                   CASE WHEN pg_catalog.sum(v.remaining) OVER (
                          PARTITION BY v.first_entry_id, v.kind, v.account_id) > v.of_account
                     THEN v.of_account END,
                   CASE WHEN pg_catalog.sum(v.remaining) OVER (
                          PARTITION BY v.first_entry_id, v.kind) > v.of_kind
                     THEN v.of_kind END,
                   CASE WHEN pg_catalog.sum(v.remaining) OVER (
                          PARTITION BY v.first_entry_id) > v.of_entry
                     THEN v.of_entry END) AS left_together
            FROM private.native_release_evidence(
              v_ctx.tenant_id, v_entity, v_books.native_preparation, NULL, p_fund_id, NULL,
              NULL) AS v
           WHERE v.remaining > 0
        ) AS x
       WHERE (p_after_entry_id IS NULL
              OR x.entry_date < v_after
              OR x.entry_date = v_after
                 AND (x.entry_id, x.ordinal) > (p_after_entry_id, p_after_ordinal))
       ORDER BY x.entry_date DESC, x.entry_id, x.ordinal
       LIMIT 51
    ) AS s
    JOIN private.accounting_entries AS e
      ON e.tenant_id = v_ctx.tenant_id AND e.id = s.entry_id
    LEFT JOIN private.accounting_accounts AS a
      ON a.tenant_id = v_ctx.tenant_id AND a.account_id = s.account_id;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'fund_id', p_fund_id,
    'lines', CASE WHEN pg_catalog.jsonb_array_length(v_lines) > 50
      THEN v_lines - 50 ELSE v_lines END,
    'more', pg_catalog.jsonb_array_length(v_lines) > 50
  );
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.read_restriction_evidence(UUID, UUID, UUID, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_restriction_evidence(UUID, UUID, UUID, UUID, INTEGER) TO authenticated;

CREATE FUNCTION tenant_guard.preview_restriction_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_release JSONB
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
  v_check RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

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

  SELECT * INTO v_check
    FROM private.native_entry_check(
      v_ctx.tenant_id, v_entity, 'restriction_release', v_ctx,
      private.native_entry_request(private.native_release_entry(p_release)));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preview_sha256', v_check.basis_sha256,
    'amount', (v_check.entry).amount,
    'refusals', v_check.refusals
  ) || private.native_entry_shown(v_check.entry, v_check.lines);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.preview_restriction_release(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_restriction_release(UUID, UUID, JSONB) TO authenticated;

CREATE FUNCTION tenant_guard.post_restriction_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_release JSONB,
  p_preview_sha256 TEXT,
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
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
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

  RETURN private.post_native_entry(
    v_ctx.tenant_id, v_entity, 'restriction_release', v_ctx,
    private.native_release_entry(p_release), p_preview_sha256, p_command_id, p_correlation_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.post_restriction_release(UUID, UUID, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.post_restriction_release(UUID, UUID, JSONB, TEXT, UUID, UUID) TO authenticated;

CREATE FUNCTION tenant_guard.review_restriction_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_finding TEXT,
  p_fund_id UUID,
  p_restriction_key TEXT,
  p_evidence_entry_id UUID,
  p_evidence_ordinal INTEGER,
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
  v_books RECORD;
  v_held private.accounting_release_reviews;
  v_now RECORD;
  v_amount BIGINT;
  v_sequence BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF (p_finding IN ('other_source', 'not_released', 'open_again')
      AND pg_catalog.num_nonnulls(p_fund_id, p_restriction_key) IN (0, 2)
      AND pg_catalog.num_nonnulls(p_evidence_entry_id, p_evidence_ordinal) IN (0, 2)
      AND pg_catalog.num_nonnulls(p_fund_id, p_evidence_entry_id) > 0
      AND (p_finding <> 'other_source' OR p_fund_id IS NULL)
      AND (p_finding <> 'not_released' OR p_fund_id IS NOT NULL)
      AND p_command_id IS NOT NULL
      AND p_correlation_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_release_review_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(p_reason, E' \t\r\n') END;

  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'accounting.manage_setup');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || v_ctx.tenant_id::TEXT, 0)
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

  SELECT * INTO v_held
    FROM private.accounting_release_reviews AS r
   WHERE r.tenant_id = v_ctx.tenant_id AND r.command_id = p_command_id;

  IF FOUND THEN
    IF (v_held.legal_entity_id, v_held.reviewed_by, v_held.finding, v_held.fund_id,
        v_held.restriction_key, v_held.evidence_entry_id, v_held.evidence_ordinal, v_held.reason)
       IS DISTINCT FROM
       (v_entity, v_ctx.actor_id, p_finding, p_fund_id,
        p_restriction_key, p_evidence_entry_id, p_evidence_ordinal, v_reason) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay', 'tenant_id', v_ctx.tenant_id, 'legal_entity_id', v_entity,
      'sequence', v_held.sequence);
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state IS DISTINCT FROM 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'books_not_started');
  END IF;

  SELECT r.* INTO v_now
    FROM private.native_release_reviews(
      v_ctx.tenant_id, v_entity, v_books.native_preparation) AS r
   WHERE (r.fund_id, r.restriction_key, r.evidence_entry_id, r.evidence_ordinal)
         IS NOT DISTINCT FROM
         (p_fund_id, p_restriction_key, p_evidence_entry_id, p_evidence_ordinal);

  IF p_finding = 'not_released' AND p_evidence_entry_id IS NULL THEN
    SELECT d.amount INTO v_amount
      FROM private.native_releases_due(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, (
          SELECT (pg_catalog.clock_timestamp()
                  AT TIME ZONE COALESCE(le.tax_time_zone, 'UTC'))::DATE
            FROM public.legal_entities AS le
           WHERE le.tenant_id = v_ctx.tenant_id AND le.id = v_entity), p_fund_id) AS d
     WHERE d.restriction_key = p_restriction_key
       AND d.evidence_entry_id IS NULL
       AND d.waits_for IS NULL;
  END IF;

  v_problem := CASE
    WHEN p_finding = 'open_again' AND v_now.sequence IS NULL THEN 'nothing_changed'
    WHEN p_finding <> 'open_again' AND v_now.sequence IS NOT NULL
      AND (v_amount IS NULL) THEN 'nothing_changed'
    WHEN p_fund_id IS NOT NULL AND NOT private.native_restriction_is_known(
      v_ctx.tenant_id, v_entity, v_books.native_preparation, p_fund_id, p_restriction_key, NULL)
      THEN 'restriction_unknown'
    WHEN p_evidence_entry_id IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM private.native_release_evidence(
        v_ctx.tenant_id, v_entity, v_books.native_preparation, ARRAY[p_evidence_entry_id],
        NULL, NULL, NULL) AS x
       WHERE x.entry_id = p_evidence_entry_id AND x.ordinal = p_evidence_ordinal)
      THEN 'evidence_unknown'
    WHEN p_finding = 'not_released' AND p_evidence_entry_id IS NULL AND v_amount IS NULL
      THEN 'nothing_due'
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN v_reason ~ '[[:cntrl:]]' THEN 'reason_malformed'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
  END;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
  END IF;

  SELECT COALESCE(pg_catalog.max(r.sequence), 0) + 1 INTO v_sequence
    FROM private.accounting_release_reviews AS r
   WHERE r.tenant_id = v_ctx.tenant_id
     AND r.legal_entity_id = v_entity
     AND r.native_preparation = v_books.native_preparation;

  INSERT INTO private.accounting_release_reviews (
    tenant_id, legal_entity_id, native_preparation, sequence, finding, fund_id,
    restriction_key, evidence_entry_id, evidence_ordinal, amount, reason, reviewed_at,
    reviewed_by, reviewed_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, v_books.native_preparation, v_sequence, p_finding, p_fund_id,
    p_restriction_key, p_evidence_entry_id, p_evidence_ordinal, v_amount, v_reason,
    pg_catalog.clock_timestamp(), v_ctx.actor_id, v_ctx.assignment_id, p_command_id
  );

  INSERT INTO public.audit_logs (
    tenant_id, user_id, action, resource_type, resource_id, details
  )
  VALUES (
    v_ctx.tenant_id, v_ctx.actor_id, 'accounting_release_reviewed', 'legal_entity', v_entity::TEXT,
    pg_catalog.jsonb_build_object(
      'assignment_id', v_ctx.assignment_id,
      'native_preparation', v_books.native_preparation,
      'sequence', v_sequence,
      'finding', p_finding,
      'fund_id', p_fund_id,
      'restriction_key', p_restriction_key,
      'entry_id', p_evidence_entry_id,
      'ordinal', p_evidence_ordinal,
      'amount', v_amount,
      'command_id', p_command_id,
      'correlation_id', p_correlation_id
    )
  );

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'applied', 'tenant_id', v_ctx.tenant_id, 'legal_entity_id', v_entity,
    'sequence', v_sequence);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.review_restriction_evidence(UUID, UUID, TEXT, UUID, TEXT, UUID, INTEGER, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.review_restriction_evidence(UUID, UUID, TEXT, UUID, TEXT, UUID, INTEGER, TEXT, UUID, UUID) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.decide_accounting_donor_terms(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_terms_key TEXT,
  p_expected_version BIGINT,
  p_donor_restriction TEXT,
  p_support_condition TEXT,
  p_held_as TEXT,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID,
  p_ends_by TEXT DEFAULT NULL,
  p_ends_on DATE DEFAULT NULL
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.decide_accounting_donor_terms(
    p_tenant_id, p_legal_entity_id, p_fund_id, p_terms_key, p_expected_version,
    p_donor_restriction, p_support_condition, p_held_as, p_reason,
    p_command_id, p_correlation_id, p_ends_by, p_ends_on
  );
$$;

ALTER FUNCTION public.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE) TO authenticated;

CREATE FUNCTION public.read_accounting_restrictions(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_skip INTEGER,
  p_set_aside_skip INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_restrictions(
    p_tenant_id, p_legal_entity_id, p_fund_id, p_skip, p_set_aside_skip
  );
$$;

ALTER FUNCTION public.read_accounting_restrictions(UUID, UUID, UUID, INTEGER, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_restrictions(UUID, UUID, UUID, INTEGER, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_restrictions(UUID, UUID, UUID, INTEGER, INTEGER) TO authenticated;

CREATE FUNCTION public.read_restriction_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_after_entry_id UUID,
  p_after_ordinal INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_restriction_evidence(
    p_tenant_id, p_legal_entity_id, p_fund_id, p_after_entry_id, p_after_ordinal
  );
$$;

ALTER FUNCTION public.read_restriction_evidence(UUID, UUID, UUID, UUID, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_restriction_evidence(UUID, UUID, UUID, UUID, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_restriction_evidence(UUID, UUID, UUID, UUID, INTEGER) TO authenticated;

CREATE FUNCTION public.preview_restriction_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_release JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.preview_restriction_release(
    p_tenant_id, p_legal_entity_id, p_release
  );
$$;

ALTER FUNCTION public.preview_restriction_release(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.preview_restriction_release(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_restriction_release(UUID, UUID, JSONB) TO authenticated;

CREATE FUNCTION public.post_restriction_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_release JSONB,
  p_preview_sha256 TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.post_restriction_release(
    p_tenant_id, p_legal_entity_id, p_release,
    p_preview_sha256, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.post_restriction_release(UUID, UUID, JSONB, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.post_restriction_release(UUID, UUID, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.post_restriction_release(UUID, UUID, JSONB, TEXT, UUID, UUID) TO authenticated;

CREATE FUNCTION public.review_restriction_evidence(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_finding TEXT,
  p_fund_id UUID,
  p_restriction_key TEXT,
  p_evidence_entry_id UUID,
  p_evidence_ordinal INTEGER,
  p_reason TEXT,
  p_command_id UUID,
  p_correlation_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.review_restriction_evidence(
    p_tenant_id, p_legal_entity_id, p_finding, p_fund_id, p_restriction_key,
    p_evidence_entry_id, p_evidence_ordinal, p_reason, p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.review_restriction_evidence(UUID, UUID, TEXT, UUID, TEXT, UUID, INTEGER, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.review_restriction_evidence(UUID, UUID, TEXT, UUID, TEXT, UUID, INTEGER, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.review_restriction_evidence(UUID, UUID, TEXT, UUID, TEXT, UUID, INTEGER, TEXT, UUID, UUID) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
