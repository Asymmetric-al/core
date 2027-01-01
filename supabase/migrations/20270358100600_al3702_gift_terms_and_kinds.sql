-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted in the same transaction. Two checks, on private.accounting_terms_decisions and private.accounting_entry_lines, are replaced in the same transaction by wider ones: every row that was allowed still is. A third check on private.accounting_terms_decisions is about the new kind of row alone. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 Both tables take ACCESS EXCLUSIVE while their checks are read again. private.accounting_terms_decisions holds a few rows for each Fund that somebody decided. No entity can have books in Asym yet (private.native_books_can_start answers no), so private.accounting_entry_lines is empty.
-- AL-3702 for books in Asym (native fund accounting) and for QuickBooks and Xero: every ordinary
-- gift can reach the books by a person's true answer.
--
-- 1. A line that staff placed gets a decision of its own. The words that a donor accepted no
--    longer describe the money when staff changed the split or the Fund before they approved the
--    gift, took in a payment without a checkout, or took in a monthly payment whose amount
--    differs from its sign-up. Until now no question existed for such a line, so its gift waited
--    for good. private.accounting_line_decision_key gives it the key line:<ID of the line>, or
--    missionary:line:<ID of the line>, and says why the donor's words don't fit it. Every other
--    line keeps the key that private.accounting_line_terms gives it.
-- 2. Everything that asks for the terms of a line finds the same answer, because the key is all
--    they share: private.accounting_gift_line_terms (a gift, its release, a refund afterwards),
--    private.accounting_terms_sets and private.accounting_terms_line (what waits, and what may
--    be decided). The restriction that the line fills has the same key. The key of a line fits
--    that line alone: the content of a release and the decisions refuse another one.
-- 3. A gift toward a missionary keeps its rule (20270357366140): it is decided in the Fund of
--    the program, and nothing tells which worker it was.
-- 4. read_accounting_placed_gifts lists these lines by Fund: the date, the amount that still
--    waits, what the donor gave and with which words, who changed it and when, and the reason
--    where Giving keeps it. A Fund has the name that the donor saw. What a donor signed up for
--    comes under a heading of its own (donor_lines_kind), and a split that staff made is never
--    shown as the donor's. Where any line of the gift, of its payment or of the sign-up is
--    toward a missionary, no reason that a person wrote is shown, because it could name the
--    worker (private.accounting_gift_names_a_worker).
--    decide_accounting_placed_gifts gives up to 100 lines of one Fund the same answer. Each
--    line gets a decision and an audit row of its own from decide_accounting_donor_terms, so the
--    right, the history and what a later change means are the same. All of them or none. The
--    same command with another list of lines is a conflict.
-- 5. The reports count these gifts by themselves (placed_gifts_not_decided).
-- 6. A gift that isn't tax-deductible is still a gift: non_deductible is an answered tax
--    question.
-- 7. A gift in kind is one that came as goods or securities (gift_method). The books take the
--    tax answer of each line from the gift's receipt: private.answered_receipt_lines, with what
--    staff have said since. That counts for the books also when the receipt is written already,
--    and the issued receipt stays as it is. A line without a confirmed answer waits as
--    contribution_not_confirmed, one with something in return as exchange_payment. No gift is
--    booked while the newest version of its receipt waits for an answer. Three things keep a
--    gift waiting longer than its receipt: a Fund or a default that says something else today,
--    until staff answer for every line the donor gave; something in return that staff named and
--    no line of the receipt carries; and answers for another total than was posted.
--    The rule of the receipt changes in one place. Money that staff put into a Fund for gifts
--    in kind takes what staff said about the donor's money, as money never is a gift in kind.
--    While staff said nothing, that receipt says what it said, and the books wait.
-- 8. The restore check finds a booked gift, refund, dispute or correction whose decision is gone
--    or says something else than its entry (terms_decision_differs, from
--    private.native_decisions_hold). It doesn't ask whether an entry suits the terms of today.
--    An entry shows only part of a decision, and none of it where the money is a liability. So
--    the check also compares every version of every decision of the entity with its own audit
--    record (private.accounting_decisions_unproven) and names the Fund and the decision. A
--    change made to the decision and its audit record alike isn't seen. A decision about the
--    words of a donor is also compared with the gift that it was read from, because the page
--    shows the words of that gift.
--
-- The key names the line instead of a random ID. An entry already leads to its gift
-- (read_accounting_release), so it tells nothing new, and two decisions can never meet under one
-- key. In Giving only the rule in point 7 changes, for receipts that wait for an answer or get
-- one later: no line, amount or Fund, and no receipt that was issued.
--
-- Locks. The two tables above, for a moment. The commands take the lock of
-- decide_accounting_donor_terms: accounting_policy of the organization, exclusive.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops with 42723
-- (duplicate_function) and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('public.read_accounting_placed_gifts(uuid,uuid,uuid,boolean,integer)') IS NOT NULL;
-- Down: rollback_20270358100600_al3702_gift_terms_and_kinds.sql, which refuses while a line has a
-- decision of its own or a released gift isn't tax-deductible.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accounting_toward_a_worker(
  p_tenant_id UUID,
  p_missionary_id UUID,
  p_fund_id UUID,
  p_snapshot JSONB
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT p_missionary_id IS NOT NULL
      OR COALESCE(p_snapshot #>> '{identity,kind}' = 'ministry_assignment', false)
      OR COALESCE(p_snapshot #>> '{identity,fund_kind}' = 'missionary', false)
      OR p_snapshot #>> '{identity,missionary_id}' IS NOT NULL
      OR EXISTS (
        SELECT 1 FROM public.funds AS f
         WHERE f.tenant_id = p_tenant_id
           AND f.id = p_fund_id
           AND (f.missionary_id IS NOT NULL OR f.fund_kind = 'missionary'));
$$;

REVOKE ALL ON FUNCTION private.accounting_toward_a_worker(UUID, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_toward_a_worker(UUID, UUID, UUID, JSONB) IS
  'Whether money of one line is or was toward a missionary: by the line, by its Fund today, or by what was saved when it was given (AL-3702).';

CREATE FUNCTION private.accounting_line_decision_key(
  p_tenant_id UUID,
  p_line_id UUID,
  p_snapshot JSONB,
  p_missionary_id UUID,
  p_fund_id UUID,
  OUT terms_key TEXT,
  OUT words TEXT,
  OUT placed TEXT
)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_allocation TEXT := p_snapshot #>> '{allocation,state}';
  v_monthly TEXT := p_snapshot #>> '{monthly_signup_terms,state}';
BEGIN
  SELECT t.terms_key, t.words
    INTO terms_key, words
    FROM private.accounting_line_terms(p_snapshot) AS t;

  IF terms_key IS NOT NULL THEN
    RETURN;
  END IF;

  placed := CASE
    WHEN v_allocation IN ('changed_in_review', 'chosen_by_staff') THEN v_allocation
    WHEN v_monthly IN ('allocated_by_staff', 'line_not_identified', 'terms_version_not_found')
      THEN v_monthly
    ELSE 'not_recorded'
  END;

  terms_key := 'line:' || p_line_id::TEXT;

  IF private.accounting_toward_a_worker(p_tenant_id, p_missionary_id, p_fund_id, p_snapshot) THEN
    terms_key := 'missionary:' || terms_key;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_line_decision_key(UUID, UUID, JSONB, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_line_decision_key(UUID, UUID, JSONB, UUID, UUID) IS
  'The key under which Finance decides the terms of one posted gift line (AL-3702): that of the words the donor accepted, or a key of the line alone when those words don''t describe its money. placed then says why.';

DO $checks$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  FOR change IN
    SELECT v.of_table, v.name
      FROM (VALUES
        ('private.accounting_terms_decisions', 'accounting_terms_decisions_key_check'),
        ('private.accounting_entry_lines', 'accounting_entry_lines_restriction_check')
      ) AS v(of_table, name)
  LOOP
    SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO STRICT v_definition
      FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = change.of_table::REGCLASS
       AND c.conname = change.name;

    IF pg_catalog.array_length(
         pg_catalog.string_to_array(v_definition, '(no_words_saved|[0-9a-f]{64})'), 1) <> 2 THEN
      RAISE EXCEPTION 'Unexpected text of %', change.name;
    END IF;

    EXECUTE pg_catalog.format(
      'ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s',
      change.of_table, change.name, change.name,
      pg_catalog.replace(
        v_definition, '(no_words_saved|[0-9a-f]{64})',
        '(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})'));
  END LOOP;
END;
$checks$;

ALTER TABLE private.accounting_terms_decisions
  ADD CONSTRAINT accounting_terms_decisions_line_check CHECK (
    terms_key !~ '^(missionary:)?line:'
    OR pg_catalog.right(terms_key, 36) = read_from_line_id::TEXT);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

-- The functions below change in the named places only, so whatever else their text says stays.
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
      ('private.accounting_gift_content(jsonb,jsonb)', 1,
       $old$l.line ->> 'deductibility_policy' = 'fully_deductible'$old$,
       $new$l.line ->> 'deductibility_policy' IN ('fully_deductible', 'non_deductible')$new$),
      ('private.accounting_gift_content(jsonb,jsonb)', 2,
       $old$l.line ->> 'terms_key' ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'$old$,
       $new$l.line ->> 'terms_key' ~ (
                     '^(missionary:)?(no_words_saved|[0-9a-f]{64}|line:'
                     || (l.line ->> 'posted_gift_line_id') || ')$')$new$),
      ('private.accounting_gift_kind(uuid,uuid)', 1,
       $old$  v_receipt RECORD;
$old$,
       $new$  v_receipt public.gift_receipt_facts;
  v_said RECORD;
$new$),
      ('private.accounting_gift_kind(uuid,uuid)', 2,
       $old$  SELECT r.facts_version, r.lines_snapshot
    INTO v_receipt
$old$,
       $new$  SELECT r.*
    INTO v_receipt
$new$),
      ('private.accounting_gift_kind(uuid,uuid)', 3,
       $old$  WITH staff AS MATERIALIZED (
    SELECT a.line_number, a.answer ->> 'deductibility_policy' AS policy, a.is_confirmed
      FROM private.gift_line_answers(p_tenant_id, v_gift.staged_gift_id, v_gift.donation_id) AS a
  ), found AS (
    SELECT l.id, l.is_fee_cover,
           s.policy IS NOT NULL OR s.is_confirmed IS FALSE AS by_staff,
           CASE WHEN s.is_confirmed THEN s.policy END AS staff_policy,
           CASE WHEN f.answer -> 'is_confirmed' = 'true'::JSONB
                THEN f.answer #>> '{answer,deductibility_policy}' END AS frozen_policy,
           CASE WHEN n.answer -> 'is_confirmed' = 'true'::JSONB
                THEN n.answer #>> '{answer,deductibility_policy}' END AS current_policy,
           n.answer ->> 'source' AS current_source
      FROM public.posted_gift_lines AS l
      LEFT JOIN staff AS s
        ON s.line_number = l.line_number
      LEFT JOIN LATERAL (
        SELECT r.line -> 'deductibility' AS answer
          FROM pg_catalog.jsonb_array_elements(v_receipt.lines_snapshot) AS r(line)
         WHERE r.line ->> 'line_number' = l.line_number::TEXT
      ) AS f ON true
$old$,
       $new$  -- A gift without a receipt gets the answers that its receipt would have.
  IF v_receipt.id IS NULL THEN
    v_receipt.tenant_id := p_tenant_id;
    v_receipt.posted_gift_id := p_posted_gift_id;
    v_receipt.legal_entity_id := v_gift.legal_entity_id;
    v_receipt.lines_snapshot := private.receipt_fact_lines(p_tenant_id, v_gift.staged_gift_id);
  END IF;

  SELECT pg_catalog.bool_and(i.deductibility_policy IS NOT NULL) FILTER (WHERE NOT i.is_fee_cover)
           AS is_answered,
         pg_catalog.bool_or(i.deductibility_policy = 'has_goods_services') AS got_something,
         pg_catalog.count(i.deductibility_policy) > 0
           AND pg_catalog.sum(i.amount) <> (
             SELECT pg_catalog.sum(a.amount)
               FROM public.staged_gift_allocations AS a
              WHERE a.tenant_id = p_tenant_id
                AND a.staged_gift_id = v_gift.staged_gift_id) AS is_other_amount
    INTO v_said
    FROM public.donation_intake_lines AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.donation_id = v_gift.donation_id;

  WITH receipt AS MATERIALIZED (
    SELECT x.line ->> 'line_number' AS line_number, x.line -> 'deductibility' AS answer
      FROM pg_catalog.jsonb_array_elements(private.answered_receipt_lines(v_receipt, true)) AS x(line)
  ), found AS (
    SELECT l.id, l.is_fee_cover, r.answer ->> 'source' AS source,
           CASE WHEN r.answer -> 'is_confirmed' = 'true'::JSONB
                THEN r.answer #>> '{answer,deductibility_policy}' END AS policy,
           CASE WHEN n.answer -> 'is_confirmed' = 'true'::JSONB
                THEN n.answer #>> '{answer,deductibility_policy}' END AS current_policy
      FROM public.posted_gift_lines AS l
      LEFT JOIN receipt AS r
        ON r.line_number = l.line_number::TEXT
$new$),
      ('private.accounting_gift_kind(uuid,uuid)', 4,
       $old$             WHEN d.is_fee_cover THEN 'not_applicable'
             WHEN d.by_staff THEN d.staff_policy
             WHEN 'in_kind' IN (d.frozen_policy, d.current_policy) THEN 'in_kind'
             WHEN 'has_goods_services' IN (d.frozen_policy, d.current_policy) THEN 'has_goods_services'
             WHEN d.frozen_policy <> d.current_policy THEN NULL
             ELSE d.current_policy
           END AS policy,
           CASE
             WHEN d.is_fee_cover THEN 'fee_cover'
             WHEN d.by_staff THEN 'line'
             WHEN d.current_policy IS NOT NULL THEN d.current_source
           END AS source
      FROM found AS d
  )
  SELECT pg_catalog.array_agg(DISTINCT d.policy) FILTER (WHERE d.policy IS NOT NULL),
         pg_catalog.bool_and((d.policy IN ('fully_deductible', 'not_applicable')) IS TRUE)
           AND NOT EXISTS (SELECT 1 FROM staff AS s WHERE s.line_number IS NULL),
$old$,
       $new$             WHEN d.is_fee_cover THEN 'not_applicable'
             WHEN d.source = 'line' OR v_said.is_answered THEN d.policy
             -- Until staff answer for this gift, it waits when its Fund or a default says
             -- something else today than its receipt.
             WHEN 'has_goods_services' IN (d.policy, d.current_policy) THEN 'has_goods_services'
             WHEN d.policy = d.current_policy THEN d.policy
           END AS policy,
           CASE
             WHEN d.is_fee_cover THEN 'fee_cover'
             WHEN d.policy IS NOT NULL THEN d.source
           END AS source
      FROM found AS d
  )
  SELECT pg_catalog.array_agg(DISTINCT d.policy) FILTER (WHERE d.policy IS NOT NULL)
           -- Staff may have put the money where no line of the receipt can carry this answer.
           || CASE WHEN v_said.got_something THEN ARRAY['has_goods_services'] END,
         pg_catalog.bool_and(
             (d.policy IN ('fully_deductible', 'non_deductible', 'not_applicable')) IS TRUE)
           AND v_said.is_other_amount IS NOT TRUE
           -- The books never go before a receipt that waits for an answer.
           AND v_receipt.disclosure IS DISTINCT FROM 'waiting',
$new$),
      ('private.accounting_gift_kind(uuid,uuid)', 5,
       $old$ELSE l.purpose_snapshot #>> '{allocation,state}' = 'as_intake'
$old$,
       $new$ELSE (l.purpose_snapshot #>> '{allocation,state}' = 'as_intake'
                      OR pg_catalog.right(t.terms_key, 41) = 'line:' || l.id::TEXT)
$new$),
      ('private.accounting_gift_kind(uuid,uuid)', 6,
       $old$    WHEN v_dating.gift_method IN ('in_kind', 'securities') OR 'in_kind' = ANY (v_answers)
      THEN 'gift_in_kind'
$old$,
       $new$    WHEN v_dating.gift_method IN ('in_kind', 'securities') THEN 'gift_in_kind'
$new$),
      ('private.answered_receipt_lines(public.gift_receipt_facts,boolean)', 1,
       $old$    SELECT g.staged_gift_id, g.donation_id
      FROM public.posted_gifts AS g
$old$,
       $new$    SELECT g.staged_gift_id, g.donation_id,
           (SELECT d.gift_method IN ('in_kind', 'securities')
              FROM public.contribution_dating_facts AS d
             WHERE d.tenant_id = g.tenant_id
               AND d.posted_gift_id = g.id
             ORDER BY d.revision DESC
             LIMIT 1) IS NOT TRUE AS is_money
      FROM public.posted_gifts AS g
$new$),
      ('private.answered_receipt_lines(public.gift_receipt_facts,boolean)', 2,
       $old$ AND i.fund_answer ->> 'deductibility_policy' = 'fully_deductible') THEN 'fund'
$old$,
       $new$ AND i.fund_answer ->> 'deductibility_policy' = 'fully_deductible')
                  -- What staff said about money counts for more than that a fund takes items.
                  AND NOT (i.fund_answer ->> 'deductibility_policy' = 'in_kind'
                           AND (SELECT g.is_money FROM gift AS g)) THEN 'fund'
$new$),
      ('private.accounting_gift_line_terms(uuid,uuid)', 1,
       $old$private.accounting_line_terms(l.purpose_snapshot) AS t$old$,
       $new$private.accounting_line_decision_key(
               l.tenant_id, l.id, l.purpose_snapshot, l.missionary_id, l.fund_id) AS t$new$),
      ('private.accounting_posting_intent_complete()', 1,
       $old$a.answer ->> 'terms_key' ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'$old$,
       $new$a.answer ->> 'terms_key' ~ (
                          '^(missionary:)?(no_words_saved|[0-9a-f]{64}|line:' || g.id::TEXT || ')$')$new$),
      ('private.accounting_terms_line(uuid,uuid,uuid,text)', 1,
       $old$  SELECT l.id, p_terms_key ~ '^(missionary:)?no_words_saved$' OR t.words IS NOT NULL
    INTO line_id, can_be_read
    FROM ($old$,
       $new$  -- A line that staff placed is its own evidence, and there are no words to read.
  SELECT l.id, true
    INTO line_id, can_be_read
    FROM public.posted_gift_lines AS l
    JOIN public.posted_gifts AS g
      ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
   CROSS JOIN LATERAL private.accounting_line_decision_key(
           l.tenant_id, l.id, l.purpose_snapshot, l.missionary_id, l.fund_id) AS t
   WHERE p_terms_key ~ '^(missionary:)?line:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
     AND l.tenant_id = p_tenant_id
     AND l.id = CASE WHEN p_terms_key ~ '^(missionary:)?line:' THEN pg_catalog.right(p_terms_key, 36) END::UUID
     AND l.legal_entity_id = p_legal_entity_id
     AND NOT l.is_fee_cover
     AND g.posting_kind = 'online_intake'
     AND NOT g.recorded_outside_asym
     AND t.terms_key = p_terms_key
     AND CASE WHEN v_missionaries IS NULL THEN l.fund_id
              ELSE private.accounting_program_fund(
                l.tenant_id, l.legal_entity_id, l.missionary_id, l.fund_id) END = p_fund_id;

  IF line_id IS NOT NULL THEN
    RETURN;
  END IF;

  SELECT l.id, p_terms_key ~ '^(missionary:)?no_words_saved$' OR t.words IS NOT NULL
    INTO line_id, can_be_read
    FROM ($new$),
      ('private.accounting_terms_line(uuid,uuid,uuid,text)', 2,
       $old$t.words IS NOT NULL OR p_terms_key ~ '^(missionary:)?no_words_saved$'$old$,
       $new$t.words IS NOT NULL OR p_terms_key ~ '^(missionary:)?(no_words_saved$|line:)'$new$),
      ('private.accounting_terms_not_decided(uuid,uuid,date,date)', 1,
       $old$             'terms_not_decided', pg_catalog.count(*) FILTER (WHERE u.terms_key IS NOT NULL),
$old$,
       $new$             'terms_not_decided', pg_catalog.count(*) FILTER (
               WHERE u.terms_key !~ '^(missionary:)?line:'),
             'placed_gifts_not_decided', pg_catalog.count(DISTINCT l.posted_gift_id),
$new$),
      ('private.accounting_terms_not_decided(uuid,uuid,date,date)', 2,
       $old$      ) AS u
$old$,
       $new$      ) AS u
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.id = CASE WHEN u.terms_key ~ '^(missionary:)?line:'
                       THEN pg_catalog.right(u.terms_key, 36) END::UUID
$new$),
      ('private.accounting_terms_sets(uuid,uuid,date)', 1,
       $old$     CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
      LEFT JOIN private.accounting_mapping_assignments AS a
$old$,
       $new$     CROSS JOIN LATERAL private.accounting_line_decision_key(
             l.tenant_id, l.id, l.purpose_snapshot, l.missionary_id, l.fund_id) AS t
      LEFT JOIN private.accounting_mapping_assignments AS a
$new$),
      ('private.native_entry_request_within(jsonb,integer)', 1,
       $old$(no_words_saved|[0-9a-f]{64})$old$,
       $new$(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})$new$),
      ('private.native_book_faults(uuid,uuid,bigint)', 1,
       $old$  faults := faults || v_found;

  WITH named AS (
$old$,
       $new$  faults := faults || v_found;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'terms_decision_differs', 'fund_id', d.fund_id,
             'decision_id', d.decision_id)
           ORDER BY d.decision_id), '[]'::JSONB)
    INTO v_found
    FROM private.accounting_decisions_unproven(p_tenant_id, p_legal_entity_id) AS d;
  faults := faults || v_found;

  WITH named AS (
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$              AND g.posted_gift_id IS NOT DISTINCT FROM i.posted_gift_id) IS TRUE AS holds
$old$,
       $new$              AND g.posted_gift_id IS NOT DISTINCT FROM i.posted_gift_id) IS TRUE AS holds,
             i.posted_gift_id IS NULL OR private.native_decisions_hold(i) AS decisions_hold
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $old$             END AS source_differs,
$old$,
       $new$             END AS source_differs,
             -- What a damaged fact names can't be trusted, so its decisions are asked once it is whole.
             (a.decisions_hold OR NOT a.holds) AS terms_decision_differs,
$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $old$           ('source_differs', j.source_differs),
$old$,
       $new$           ('source_differs', j.source_differs),
           ('terms_decision_differs', j.terms_decision_differs),
$new$),
      ('private.native_release_entry(jsonb)', 1,
       $old$(no_words_saved|[0-9a-f]{64})$old$,
       $new$(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})$new$),
      ('private.native_transfer_entry(jsonb)', 1,
       $old$(no_words_saved|[0-9a-f]{64})$old$,
       $new$(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})$new$),
      ('tenant_guard.decide_accounting_donor_terms(uuid,uuid,uuid,text,bigint,text,text,text,text,uuid,uuid,text,date)', 1,
       $old$(no_words_saved|[0-9a-f]{64})$old$,
       $new$(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})$new$),
      ('tenant_guard.read_accounting_donor_terms(uuid,uuid)', 1,
       $old$          ON f.tenant_id = v_ctx.tenant_id AND f.id = s.fund_id
    ) AS l;
$old$,
       $new$          ON f.tenant_id = v_ctx.tenant_id AND f.id = s.fund_id
       -- read_accounting_placed_gifts lists the lines that staff placed.
       WHERE (s.terms_key ~ '^(missionary:)?line:') IS NOT TRUE
    ) AS l;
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

-- Whether a restored copy still has the decisions that a booked fact of a gift names. It asks
-- for the very version that the fact names and never for the one in force, so a later answer of
-- Finance, another program for a missionary or a correction makes no entry wrong.
CREATE FUNCTION private.native_decisions_hold(p_intent private.accounting_posting_intents)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SET search_path TO ''
AS $$
  WITH said AS (
    SELECT CASE WHEN (p_intent).intent_content IS JSON OBJECT
             THEN (p_intent).intent_content::JSONB END AS intent
  ), part AS (
    SELECT u.posted_gift_line_id::TEXT AS line_id, g.fund_id AS given_to, l.fund_id,
           l.missionary_id, l.account_role, l.activity, l.purpose, l.donor_restriction,
           l.support_condition
      FROM private.accounting_coverage_units AS u
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = u.tenant_id
       AND l.posting_intent_id = u.posting_intent_id
       AND l.ordinal = u.covered_by_ordinal
      JOIN public.posted_gift_lines AS g
        ON g.tenant_id = u.tenant_id AND g.id = u.posted_gift_line_id
     WHERE u.tenant_id = (p_intent).tenant_id
       AND u.posting_intent_id = (p_intent).id
  ), known AS NOT MATERIALIZED (
    SELECT d.fund_id, d.terms_key, d.version::TEXT AS version, d.donor_restriction,
           d.support_condition, d.held_as
      FROM private.accounting_terms_decisions AS d
     WHERE d.tenant_id = (p_intent).tenant_id
       AND d.legal_entity_id = (p_intent).legal_entity_id
  )
  SELECT
    -- A gift: the decision puts each line where its entry has it. The Fund is the entry's own.
    -- When the donor's Fund became a missionary's later, the entry is in the program Fund and
    -- the decision stays with the donor's.
    NOT EXISTS (
      SELECT 1
        FROM said AS s
       CROSS JOIN LATERAL pg_catalog.jsonb_path_query(
               s.intent, '$.eligibility.lines[*] ? (@.terms_key != null)') AS n(line)
        JOIN part AS p ON p.line_id = n.line ->> 'posted_gift_line_id'
       WHERE NOT EXISTS (
         SELECT 1
           FROM known AS d
          CROSS JOIN LATERAL private.accounting_gift_line_credit(
                  FALSE, d.donor_restriction, d.support_condition, d.held_as) AS c
          WHERE d.fund_id = CASE
                  WHEN p.missionary_id IS NOT NULL
                       AND NOT pg_catalog.starts_with(n.line ->> 'terms_key', 'missionary:')
                  THEN p.given_to ELSE p.fund_id END
            AND d.terms_key = n.line ->> 'terms_key'
            AND d.version = n.line ->> 'terms_version'
            AND (c.account_role, c.activity, c.donor_restriction, c.support_condition)
                  = (p.account_role, p.activity, p.donor_restriction, p.support_condition)))
    -- What changes a gift from before the opening names the decisions about its lines without a
    -- Fund. It can be the line's own, one that Giving moved it to, or a program Fund.
    AND NOT EXISTS (
      SELECT 1
        FROM said AS s
       CROSS JOIN LATERAL pg_catalog.jsonb_path_query(
               s.intent, '$.terms[*] ? (@.terms_key != null)') AS n(line)
       WHERE NOT EXISTS (
         SELECT 1 FROM known AS d
          WHERE d.terms_key = n.line ->> 'terms_key'
            AND d.version = n.line ->> 'terms_version'
            AND (pg_catalog.starts_with(d.terms_key, 'missionary:')
                 OR d.fund_id IN (
                   SELECT g.fund_id FROM public.posted_gift_lines AS g
                    WHERE g.tenant_id = (p_intent).tenant_id
                      AND g.posted_gift_id = (p_intent).posted_gift_id
                      AND g.id::TEXT = n.line ->> 'posted_gift_line_id'
                   UNION ALL
                   SELECT m.fund_id FROM public.posted_gift_successors AS m
                    WHERE m.tenant_id = (p_intent).tenant_id
                      AND m.posted_gift_id = (p_intent).posted_gift_id
                      AND m.posted_gift_line_id::TEXT = n.line ->> 'posted_gift_line_id'))
            -- The opening says where a liability stands, whatever was decided. So only what is
            -- booked as income tells: it is the organization's own, with this restriction, and
            -- for a missionary in this Fund, unless the opening holds the dispute in another.
            -- A correction to another Fund takes money from where the opening has it.
            AND ((p_intent).source_event = 'fund_corrected' OR NOT EXISTS (
              SELECT 1 FROM part AS p
               WHERE p.line_id = n.line ->> 'posted_gift_line_id'
                 AND p.account_role IN ('contribution_income', 'refund', 'dispute')
                 AND (d.held_as <> 'own'
                      OR p.donor_restriction <> d.donor_restriction
                      OR (pg_catalog.starts_with(d.terms_key, 'missionary:')
                          AND p.fund_id <> d.fund_id
                          AND s.intent #> '{follows,opening_sha256}' IS NULL))))))
    -- A correction names the Fund it moved the line to, with the decision there.
    AND NOT EXISTS (
      SELECT 1
        FROM said AS s
       CROSS JOIN LATERAL pg_catalog.jsonb_path_query(
               s.intent, '$.correction.lines[*].target ? (@.terms_key != null)') AS n(target)
       WHERE NOT EXISTS (
         SELECT 1 FROM known AS d
          WHERE d.fund_id::TEXT = n.target ->> 'fund_id'
            AND d.terms_key = n.target ->> 'terms_key'
            AND d.version = n.target ->> 'terms_version'
            AND d.donor_restriction = n.target ->> 'donor_restriction'));
$$;
REVOKE ALL ON FUNCTION private.native_decisions_hold(private.accounting_posting_intents)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.native_decisions_hold(private.accounting_posting_intents) IS
  'Whether every decision about the donor''s terms that a booked gift, its refund, dispute or correction names is there and says what the entry says (AL-3702).';

-- The decisions of an entity that differ from the audit record written with them. Nothing in an
-- entry shows such a change when the money stands as a liability, or when no gift is booked by
-- the decision yet. Every version has a record of its own, found by its command. A record that
-- is missing, or that lacks a field, says nothing.
--
-- No record has the line that a decision was read from, and the page shows the donor's words
-- from there. So a key that is the digest of words must be the key of that line. The key of a
-- line names it already, and no_words_saved has no words to show.
--
-- It joins all records at once. With statistics from a day with few decisions the planner would
-- look through every decision for each record, so enable_nestloop is off.
CREATE FUNCTION private.accounting_decisions_unproven(p_tenant_id UUID, p_legal_entity_id UUID)
RETURNS TABLE (fund_id UUID, decision_id UUID)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET enable_nestloop = off
AS $$
  WITH recorded AS MATERIALIZED (
    SELECT g.details ->> 'command_id' AS command_id,
           g.details || CASE WHEN g.user_id IS NULL THEN '{}'::JSONB
             ELSE pg_catalog.jsonb_build_object('decided_by', g.user_id) END AS details
      FROM public.audit_logs AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.resource_id = p_legal_entity_id::TEXT
       AND g.action = 'accounting_donor_terms_decided'
  )
  SELECT d.fund_id, d.command_id
    FROM private.accounting_terms_decisions AS d
    JOIN recorded AS r ON r.command_id = d.command_id::TEXT
   CROSS JOIN LATERAL (
     SELECT pg_catalog.jsonb_build_object(
              'fund_id', d.fund_id,
              'terms_key', d.terms_key,
              'version', d.version,
              'donor_restriction', d.donor_restriction,
              'support_condition', d.support_condition,
              'held_as', d.held_as,
              'ends_by', d.ends_by,
              'ends_on', d.ends_on,
              'decided_by', d.decided_by,
              'assignment_id', d.decided_by_assignment_id) AS content
   ) AS saved
   WHERE d.tenant_id = p_tenant_id
   GROUP BY d.fund_id, d.command_id
  -- Whichever of the two is written last, the fields that both have say the same.
  HAVING pg_catalog.bool_or(
           d.legal_entity_id = p_legal_entity_id
           AND saved.content || r.details = r.details || saved.content) IS NOT TRUE
  UNION
  SELECT d.fund_id, d.command_id
    FROM private.accounting_terms_decisions AS d
   WHERE d.tenant_id = p_tenant_id
     AND d.legal_entity_id = p_legal_entity_id
     AND d.terms_key ~ '^(missionary:)?[0-9a-f]{64}$'
     AND d.terms_key IS DISTINCT FROM (
       -- || unpacks a long snapshot once. The function would do so at each of its steps.
       SELECT (private.accounting_line_terms(l.purpose_snapshot || '{}'::JSONB)).terms_key
         FROM public.posted_gift_lines AS l
        WHERE l.tenant_id = d.tenant_id
          AND l.id = d.read_from_line_id)
   ORDER BY 2;
$$;
REVOKE ALL ON FUNCTION private.accounting_decisions_unproven(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
COMMENT ON FUNCTION private.accounting_decisions_unproven(UUID, UUID) IS
  'The decisions about the donor''s terms that say something else than their own audit record, or that point to a gift with other words, by Fund and command. A change made to a decision and to its audit record alike is not seen (AL-3702).';

CREATE FUNCTION private.accounting_gift_names_a_worker(p_tenant_id UUID, p_posted_gift_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH paid AS (
    SELECT g.donation_id, i.group_id
      FROM public.posted_gifts AS g
      LEFT JOIN public.donations AS d
        ON d.tenant_id = g.tenant_id AND d.id = g.donation_id
      LEFT JOIN public.recurring_invoices AS i
        ON i.tenant_id = d.tenant_id
       AND i.provider_account_id = d.provider_account_ref
       AND i.livemode = d.livemode
       AND i.pi_id = d.stripe_payment_intent_id
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_posted_gift_id
  ), line AS (
    SELECT l.missionary_id, l.fund_id, l.purpose_snapshot
      FROM public.posted_gift_lines AS l
     WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = p_posted_gift_id
    UNION ALL
    SELECT NULL, c.fund_id, NULL
      FROM public.posted_gift_successors AS c
     WHERE c.tenant_id = p_tenant_id
       AND c.posted_gift_id = p_posted_gift_id
       AND c.fund_id IS NOT NULL
    UNION ALL
    -- The payment, and the checkout it belongs to where staff took it in with lines of their own.
    SELECT i.missionary_id, i.fund_id, i.purpose_snapshot
      FROM public.donation_intake_lines AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.donation_id IN (
         SELECT p.donation_id FROM paid AS p
         UNION ALL
         SELECT r.source_donation_id
           FROM paid AS p
           JOIN public.parked_provider_resolutions AS r
             ON r.tenant_id = p_tenant_id
            AND r.donation_id = p.donation_id
            AND r.outcome = 'adopted')
    UNION ALL
    SELECT t.missionary_id, t.fund_id, t.purpose_snapshot
      FROM paid AS p
      JOIN public.recurring_line_terms AS t
        ON t.tenant_id = p_tenant_id AND t.group_id = p.group_id
  )
  SELECT EXISTS (
    SELECT 1 FROM line AS l
     WHERE private.accounting_toward_a_worker(
             p_tenant_id, l.missionary_id, l.fund_id, l.purpose_snapshot));
$$;

REVOKE ALL ON FUNCTION private.accounting_gift_names_a_worker(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_gift_names_a_worker(UUID, UUID) IS
  'Whether a reason that somebody wrote about this gift could name a missionary: any line of the gift, of its payment, of the checkout that belongs to it, or of the monthly sign-up is or was toward one (AL-3702).';

-- What the page shows of the lines that staff placed. It reads as its owner, because the
-- request role sees neither the donor's own lines nor the audit log.
CREATE FUNCTION private.accounting_placed_gifts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_from DATE,
  p_fund_id UUID,
  p_toward_missionaries BOOLEAN,
  p_skip INTEGER
)
RETURNS JSONB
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

  RETURN (
    WITH placed AS MATERIALIZED (
      -- One pass over the lines and the decisions together, however many there are of both.
      SELECT k.fund_id, k.terms_key, pg_catalog.max(k.amount) AS waiting_amount,
             pg_catalog.bool_or(k.decided) AS decided,
             pg_catalog.starts_with(k.terms_key, 'missionary:') AS toward_missionaries,
             pg_catalog.right(k.terms_key, 36)::UUID AS line_id
        FROM (
          SELECT s.fund_id, s.terms_key, (s.waiting #>> '{0,amount}')::BIGINT AS amount,
                 false AS decided
            FROM private.accounting_terms_sets(p_tenant_id, p_legal_entity_id, p_from) AS s
          UNION ALL
          SELECT d.fund_id, d.terms_key, NULL, true
            FROM private.accounting_terms_decisions AS d
           WHERE d.tenant_id = p_tenant_id
             AND d.legal_entity_id = p_legal_entity_id
        ) AS k
       WHERE k.terms_key ~ '^(missionary:)?line:'
       GROUP BY k.fund_id, k.terms_key
    ), listed AS MATERIALIZED (
      -- The question is about the money that waits. A correction can make it another amount than
      -- that of the line.
      SELECT p.*, l.posted_gift_id, l.line_number,
             COALESCE(p.waiting_amount, l.amount) AS amount, g.gift_date, g.currency
        FROM placed AS p
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = p_tenant_id AND l.id = p.line_id
        JOIN public.posted_gifts AS g
          ON g.tenant_id = p_tenant_id AND g.id = l.posted_gift_id
    ), money AS (
      SELECT o.fund_id, o.toward_missionaries, o.currency,
             pg_catalog.count(DISTINCT o.posted_gift_id) AS gifts,
             pg_catalog.sum(o.amount) AS amount
        FROM listed AS o
       WHERE NOT o.decided
       GROUP BY o.fund_id, o.toward_missionaries, o.currency
    ), fund AS (
      SELECT o.fund_id, o.toward_missionaries,
             pg_catalog.count(*) FILTER (WHERE o.decided) AS decided,
             pg_catalog.count(*) FILTER (WHERE NOT o.decided) AS to_decide
        FROM listed AS o
       GROUP BY o.fund_id, o.toward_missionaries
    ), page AS MATERIALIZED (
      SELECT o.*, pg_catalog.row_number() OVER (
               ORDER BY o.decided, o.gift_date, o.posted_gift_id, o.line_number) AS place
        FROM listed AS o
       WHERE o.fund_id = p_fund_id
         AND o.toward_missionaries = p_toward_missionaries
       ORDER BY place
      OFFSET p_skip
       LIMIT 101
    ), shown AS MATERIALIZED (
      SELECT p.*, g.donation_id, g.staged_gift_id, g.amount AS gift_amount, l.purpose_snapshot,
             k.placed, i.group_id, o.term_rev,
             -- Staff wrote the lines of a monthly payment that they took in, so those aren't
             -- what the donor gave.
             CASE WHEN k.placed = 'changed_in_review' AND NOT EXISTS (
                    SELECT 1 FROM public.recurring_invoice_cases AS c
                     WHERE c.tenant_id = p_tenant_id
                       AND c.inv_row_id = i.id
                       AND c.res_outcome = 'adopted')
                  THEN (l.purpose_snapshot #>> '{donor_terms,evidence,reference,donation_id}')::UUID
             END AS given_by,
             EXISTS (
               SELECT 1 FROM private.accounting_posting_intents AS i
                WHERE i.tenant_id = p_tenant_id
                  AND i.posted_gift_id = p.posted_gift_id
                  AND i.source_event = 'gift_posted') AS in_books,
             private.accounting_gift_names_a_worker(p_tenant_id, p.posted_gift_id) AS names_a_worker
        FROM page AS p
        JOIN public.posted_gifts AS g
          ON g.tenant_id = p_tenant_id AND g.id = p.posted_gift_id
        JOIN public.posted_gift_lines AS l
          ON l.tenant_id = p_tenant_id AND l.id = p.line_id
       CROSS JOIN LATERAL private.accounting_line_decision_key(
               l.tenant_id, l.id, l.purpose_snapshot, l.missionary_id, l.fund_id) AS k
        LEFT JOIN public.donations AS d
          ON d.tenant_id = p_tenant_id AND d.id = g.donation_id
        LEFT JOIN public.recurring_invoices AS i
          ON i.tenant_id = d.tenant_id
         AND i.provider_account_id = d.provider_account_ref
         AND i.livemode = d.livemode
         AND i.pi_id = d.stripe_payment_intent_id
        LEFT JOIN public.recurring_occurrences AS o
          ON o.tenant_id = i.tenant_id AND o.id = i.occurrence_id
       WHERE p.place <= p_skip::BIGINT + 100
    )
    SELECT pg_catalog.jsonb_build_object(
      'funds', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'fund_id', o.fund_id,
                   'fund_name', CASE WHEN f.missionary_id IS NULL THEN f.name END,
                   'fund_state', CASE WHEN f.missionary_id IS NOT NULL THEN 'missionary'
                                      WHEN f.is_active IS TRUE THEN 'open'
                                      ELSE 'closed' END,
                   'toward_missionaries', o.toward_missionaries,
                   'to_decide', o.to_decide,
                   'waiting', (
                     SELECT COALESCE(pg_catalog.jsonb_agg(
                              pg_catalog.jsonb_build_object(
                                'currency', m.currency, 'gifts', m.gifts, 'amount', m.amount)
                              ORDER BY m.currency COLLATE "C"), '[]'::JSONB)
                       FROM money AS m
                      WHERE m.fund_id = o.fund_id
                        AND m.toward_missionaries = o.toward_missionaries),
                   'decided', o.decided)
                 -- A hidden name leaves no trace in the order either.
                 ORDER BY o.to_decide = 0,
                          CASE WHEN f.missionary_id IS NULL THEN pg_catalog.lower(f.name) END
                            COLLATE "C" NULLS LAST,
                          o.fund_id, o.toward_missionaries), '[]'::JSONB)
          FROM fund AS o
          JOIN public.funds AS f
            ON f.tenant_id = p_tenant_id AND f.id = o.fund_id),
      'more', (SELECT pg_catalog.count(*) FROM page) > 100,
      'lines', (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object(
                   'terms_key', s.terms_key,
                   'contribution_id', s.donation_id,
                   'gift_date', s.gift_date,
                   'amount', s.amount,
                   'gift_amount', s.gift_amount,
                   'currency', s.currency,
                   'placed', COALESCE(s.placed, 'not_recorded'),
                   'waiting', s.waiting_amount IS NOT NULL,
                   'in_books', s.in_books,
                   'donor_lines_kind', CASE WHEN donor.lines IS NULL THEN NULL
                                            WHEN s.given_by IS NOT NULL THEN 'given'
                                            ELSE 'signed_up' END,
                   'donor_lines', COALESCE(donor.lines, '[]'::JSONB),
                   'steps', COALESCE(step.list, '[]'::JSONB),
                   'decisions', (
                     SELECT COALESCE(pg_catalog.jsonb_agg(
                              pg_catalog.jsonb_build_object(
                                'version', d.version,
                                'donor_restriction', d.donor_restriction,
                                'support_condition', d.support_condition,
                                'held_as', d.held_as,
                                'ends_by', d.ends_by,
                                'ends_on', d.ends_on,
                                -- NULL says that a reason is saved and not shown.
                                'reason', CASE WHEN NOT s.names_a_worker AND NOT mask.kept_back THEN d.reason END,
                                'reason_kept_back', mask.kept_back,
                                'decided_at', d.decided_at,
                                'decided_by_name', NULLIF(
                                  private.profile_display_name(d.decided_by), d.decided_by::TEXT))
                              ORDER BY d.version DESC), '[]'::JSONB)
                       FROM private.accounting_terms_decisions AS d
                      CROSS JOIN LATERAL (
                        SELECT NOT s.names_a_worker AND private.names_withheld_worker(p_tenant_id, d.reason) AS kept_back
                        OFFSET 0
                      ) AS mask
                      WHERE d.tenant_id = p_tenant_id
                        AND d.legal_entity_id = p_legal_entity_id
                        AND d.fund_id = s.fund_id
                        AND d.terms_key = s.terms_key))
                 ORDER BY s.place), '[]'::JSONB)
          FROM shown AS s
          LEFT JOIN LATERAL (
            -- What the donor gave before staff changed it, or else everything the donor had signed
            -- up for when the payment came. A Fund has the name that the donor saw.
            SELECT pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'fund_name', CASE WHEN NOT w.to_a_worker THEN w.fund_name END,
                       'toward_missionary', w.to_a_worker,
                       'is_fee_cover', w.is_fee_cover,
                       'amount', w.amount,
                       'words', CASE WHEN NOT mask.hidden THEN w.terms ->> 'text' END,
                       'words_state', CASE WHEN mask.hidden THEN 'hidden'
                                           WHEN w.terms IS NULL THEN 'none_saved'
                                           WHEN w.terms ->> 'text' IS NULL THEN 'removed'
                                           ELSE 'shown' END)
                     ORDER BY w.line_number) AS lines
              FROM (
                SELECT v.line_number, v.is_fee_cover, v.amount,
                       COALESCE(
                         v.purpose_snapshot #>> '{identity,fund_name}',
                         (SELECT n.line ->> 'fund_name'
                            FROM pg_catalog.jsonb_array_elements(
                                   s.purpose_snapshot #> '{allocation,donor_lines}') AS n(line)
                           WHERE s.given_by IS NOT NULL
                             AND n.line ->> 'line_number' = v.line_number::TEXT),
                         (SELECT f.name FROM public.funds AS f
                           WHERE f.tenant_id = p_tenant_id AND f.id = v.fund_id)) AS fund_name,
                       private.accounting_toward_a_worker(
                         p_tenant_id, v.missionary_id, v.fund_id, v.purpose_snapshot) AS to_a_worker,
                       CASE WHEN v.purpose_snapshot #>> '{donor_terms,state}' = 'captured'
                              THEN v.purpose_snapshot -> 'donor_terms'
                            WHEN v.purpose_snapshot #>> '{monthly_signup_terms,donor_terms,state}' = 'captured'
                              THEN v.purpose_snapshot #> '{monthly_signup_terms,donor_terms}'
                       END AS terms
                  FROM (
                    SELECT i.line_number, i.missionary_id, i.fund_id, i.is_fee_cover, i.amount,
                           i.purpose_snapshot
                      FROM public.donation_intake_lines AS i
                     WHERE i.tenant_id = p_tenant_id
                       AND i.donation_id = s.given_by
                    UNION ALL
                    (SELECT DISTINCT ON (t.line_id)
                            l.line_num, t.missionary_id, t.fund_id, t.is_fee_cover, t.amount_cents,
                            t.purpose_snapshot
                       FROM public.recurring_line_terms AS t
                       JOIN public.recurring_lines AS l
                         ON l.tenant_id = t.tenant_id AND l.id = t.line_id
                      WHERE s.given_by IS NULL
                        AND t.tenant_id = p_tenant_id
                        AND t.group_id = s.group_id
                        AND t.term_rev <= s.term_rev
                      ORDER BY t.line_id, t.term_rev DESC)
                  ) AS v
              ) AS w
             CROSS JOIN LATERAL (
               SELECT w.to_a_worker OR (w.terms ->> 'text' IS NOT NULL AND
                      private.names_withheld_worker(p_tenant_id, w.terms ->> 'text')) AS hidden
               OFFSET 0
             ) AS mask
          ) AS donor ON true
          LEFT JOIN LATERAL (
            -- Who did it. Giving keeps the reason for taking a payment in. Of a changed split
            -- it keeps only a digest.
            SELECT pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'step', n.step,
                       'at', n.at,
                       'by_name', NULLIF(private.profile_display_name(n.by_user), n.by_user::TEXT),
                       'reason', CASE WHEN NOT mask.hidden THEN n.reason END,
                       'reason_state', CASE WHEN n.reason IS NULL THEN 'not_kept'
                                            WHEN mask.hidden THEN 'hidden'
                                            ELSE 'shown' END)
                     ORDER BY n.at) AS list
              FROM (
                SELECT 'taken_in' AS step, r.resolved_at AS at, r.actor_user_id AS by_user, r.reason
                  FROM public.parked_provider_resolutions AS r
                 WHERE r.tenant_id = p_tenant_id
                   AND r.donation_id = s.donation_id
                   AND r.outcome = 'adopted'
                UNION ALL
                SELECT 'taken_in', c.resolved_at, c.res_user_id, c.res_reason
                  FROM public.recurring_invoice_cases AS c
                 WHERE c.tenant_id = p_tenant_id
                   AND c.adopted_id = s.donation_id
                   AND c.res_outcome = 'adopted'
                UNION ALL
                (SELECT 'changed', a.created_at, a.user_id, NULL
                   FROM public.audit_logs AS a
                  WHERE a.tenant_id = p_tenant_id
                    AND a.resource_id = s.staged_gift_id::TEXT
                    AND a.action = 'staged_gift_allocations_reviewed'
                  ORDER BY a.created_at DESC
                  LIMIT 1)
              ) AS n
             CROSS JOIN LATERAL (
               SELECT s.names_a_worker OR (n.reason IS NOT NULL AND
                      private.names_withheld_worker(p_tenant_id, n.reason)) AS hidden
               OFFSET 0
             ) AS mask
          ) AS step ON true))
  );
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_placed_gifts(UUID, UUID, DATE, UUID, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_placed_gifts(UUID, UUID, DATE, UUID, BOOLEAN, INTEGER)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_placed_gifts(UUID, UUID, DATE, UUID, BOOLEAN, INTEGER) IS
  'The posted gift lines whose donor''s words don''t describe their money, by Fund, and 100 lines of one Fund with what the donor gave, who changed it and what Finance decided. Nothing in it names a worker (AL-3702).';

SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_placed_gifts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_toward_missionaries BOOLEAN,
  p_skip INTEGER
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
  v_from DATE;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  IF (p_skip >= 0 AND p_toward_missionaries IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_donor_terms_invalid'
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

  SELECT b.opening_date
    INTO v_from
    FROM private.accounting_mapping_books(v_ctx.tenant_id, v_entity) AS b
   WHERE b.needed;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'waiting_since', v_from
  ) || private.accounting_placed_gifts(
    v_ctx.tenant_id, v_entity, v_from, p_fund_id, p_toward_missionaries, p_skip);
END;
$$;

CREATE FUNCTION tenant_guard.decide_accounting_placed_gifts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_lines JSONB,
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
  v_known BOOLEAN;
  v_asked RECORD;
  v_answer JSONB;
  v_outcome TEXT;
  v_lines JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.confirm_policy');
  PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  v_lines := '[]'::JSONB;

  IF pg_catalog.jsonb_typeof(p_lines) = 'array'
     AND pg_catalog.jsonb_array_length(p_lines) BETWEEN 1 AND 100 THEN
    SELECT pg_catalog.count(DISTINCT l.line -> 'terms_key') = pg_catalog.count(*)
           AND pg_catalog.bool_and((
             pg_catalog.jsonb_typeof(l.line) = 'object'
             AND l.line OPERATOR(pg_catalog.-) ARRAY['terms_key', 'expected_version'] = '{}'::JSONB
             AND l.line ->> 'terms_key'
               ~ '^(missionary:)?line:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
             AND pg_catalog.jsonb_typeof(l.line -> 'expected_version') = 'number'
             AND l.line ->> 'expected_version' ~ '^[0-9]{1,18}$') IS TRUE)
      INTO v_known
      FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line);
  END IF;

  IF (v_known AND p_command_id IS NOT NULL) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_donor_terms_invalid'
      USING ERRCODE = '22023';
  END IF;

  BEGIN
    -- Each line is a decision of its own, so it has a command of its own: the first one the
    -- caller's, every other one made from that and its place in the list. The last row is the
    -- place after the list. So the same command for any other list is a conflict.
    FOR v_asked IN
      SELECT a.terms_key, a.version,
             CASE WHEN a.place = 1 THEN p_command_id
                  ELSE pg_catalog.substr(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
                    p_command_id::TEXT || ':' || a.place, 'UTF8')), 'hex'), 1, 32)::UUID
             END AS command_id
        FROM (
          SELECT l.line ->> 'terms_key' AS terms_key,
                 (l.line ->> 'expected_version')::BIGINT AS version,
                 pg_catalog.row_number() OVER (ORDER BY l.line ->> 'terms_key' COLLATE "C") AS place
            FROM pg_catalog.jsonb_array_elements(p_lines) AS l(line)
          UNION ALL
          SELECT NULL, NULL, pg_catalog.jsonb_array_length(p_lines) + 1
        ) AS a
       ORDER BY a.place
    LOOP
      IF v_asked.terms_key IS NULL THEN
        EXIT WHEN NOT EXISTS (
          SELECT 1 FROM private.accounting_terms_decisions AS d
           WHERE d.tenant_id = v_ctx.tenant_id AND d.command_id = v_asked.command_id);
        v_answer := '{"outcome": "semantic_conflict"}'::JSONB;
      ELSE
        v_answer := tenant_guard.decide_accounting_donor_terms(
          v_ctx.tenant_id, p_legal_entity_id, p_fund_id, v_asked.terms_key, v_asked.version,
          p_donor_restriction, p_support_condition, p_held_as, p_reason, v_asked.command_id,
          p_correlation_id, p_ends_by, p_ends_on);
      END IF;

      -- Saved before means the whole list, line for line. What an extra line would answer by
      -- itself doesn't matter then.
      IF ((v_outcome = 'exact_replay')
            <> (v_answer ->> 'outcome' IS NOT DISTINCT FROM 'exact_replay')) IS TRUE THEN
        v_answer := '{"outcome": "semantic_conflict"}'::JSONB;
      END IF;

      v_outcome := v_answer ->> 'outcome';

      IF (v_outcome IN ('applied', 'exact_replay')) IS NOT TRUE THEN
        RAISE EXCEPTION 'accounting_placed_gifts_not_decided' USING ERRCODE = 'P3702';
      END IF;

      v_lines := v_lines || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'terms_key', v_asked.terms_key,
        'version', v_answer -> 'version',
        'decided_at', v_answer -> 'decided_at'));
    END LOOP;
  EXCEPTION
    -- All of them or none.
    WHEN SQLSTATE 'P3702' THEN
      RETURN v_answer;
  END;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_answer -> 'legal_entity_id',
    'fund_id', p_fund_id,
    'lines', v_lines
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER)
  TO authenticated;
COMMENT ON FUNCTION tenant_guard.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER) IS
  'The gift lines that staff placed, by Fund, and 100 lines of one Fund (AL-3702).';
REVOKE ALL ON FUNCTION tenant_guard.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE
) TO authenticated;
COMMENT ON FUNCTION tenant_guard.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE) IS
  'Gives up to 100 gift lines of one Fund the same answer about the donor''s terms, each as a decision of its own. All of them or none (AL-3702).';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_placed_gifts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_toward_missionaries BOOLEAN,
  p_skip INTEGER
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_placed_gifts(
    p_tenant_id, p_legal_entity_id, p_fund_id, p_toward_missionaries, p_skip);
$$;

ALTER FUNCTION public.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER)
  TO authenticated;
COMMENT ON FUNCTION public.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER) IS
  'The gift lines that staff placed, by Fund, and 100 lines of one Fund (AL-3702).';

CREATE FUNCTION public.decide_accounting_placed_gifts(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID,
  p_lines JSONB,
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
  SELECT tenant_guard.decide_accounting_placed_gifts(
    p_tenant_id, p_legal_entity_id, p_fund_id, p_lines, p_donor_restriction,
    p_support_condition, p_held_as, p_reason, p_command_id, p_correlation_id,
    p_ends_by, p_ends_on);
$$;

ALTER FUNCTION public.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE
) TO authenticated;
COMMENT ON FUNCTION public.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE) IS
  'Gives up to 100 gift lines of one Fund the same answer about the donor''s terms, each as a decision of its own. All of them or none (AL-3702).';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
