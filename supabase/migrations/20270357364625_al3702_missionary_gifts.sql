-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, or restate the exclusions of functions this file replaces, whose callers are granted again in the same transaction. The check on private.accounting_terms_decisions.terms_key is replaced by a wider one in the same transaction, so every key that was allowed still is. SELECT on private.accounting_entries becomes SELECT on each of its twenty-two other columns for tenant_guard, its only reader besides the owner, so only the text and its random value are closed; the same transaction replaces every function of the guard that read the whole row. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The columns with their checks go on private.accounting_effect_lines, private.accounting_entries and private.accounting_entry_lines while all three are empty: the same transaction refuses to go on when it finds an admitted gift or an entry, so nothing is scanned. No entity can have books in Asym yet, so nobody waits for the locks.
-- AL-3702 (native fund accounting, tasks 2.2 and 5.1): a gift toward a missionary's
-- support is reviewed, released and posted like any other gift, in the program Fund
-- that Finance chose for the missionary (#1055), and its line names the missionary's
-- support assignment.
--
-- 1. Which record "the support assignment" is. missionary_id, the key of
--    public.missionaries: the ministry assignment. Giving freezes it on the gift line
--    (ADR-0237), and the mapping of #1055 is written for it, so it is the only record
--    that both the gift and its Fund name. The Support Assignment of Phase 21
--    (private.field_support_assignments, #1136) names no missionary and no gift, and the
--    dated link between the two (ADR-0136) isn't built. Once it is, the ministry
--    assignment on the line and the date of the entry lead to it. A line can't name a
--    record today that nothing connects to its gift.
-- 2. private.accounting_effect_lines.missionary_id and
--    private.accounting_entry_lines.missionary_id. Both tables refuse every change, so a
--    missionary who moves to another Fund later leaves what is posted. The entry's text
--    names it and is now native_entry.v4. No entry can exist yet, so this file refuses to
--    run when it finds one, and there is one version of the text and not two.
-- 3. The Fund of a line comes from private.accounting_mapping_resolution(...) and from
--    nowhere else. private.accounting_gift_kind(...) asks it for a gift toward a
--    missionary. Without a mapping, a choice for the missionary or an open Fund, the gift
--    waits (fund_not_settled). A mapping that changed after the review makes the release
--    stale, as before.
-- 4. What the database proves at commit, for every role: a line that names a missionary
--    is for a gift line given toward exactly that missionary, its Fund is the one that the
--    mapping version of the release gives, the entry has the same missionary on the same
--    line, and an entry that comes from no gift names none. The columns have no foreign
--    key to public.missionaries on purpose: it would hold a lock on the worker's row until
--    the release commits, and a worker command that takes that row FOR UPDATE would wait
--    for the books (ADR-0246, section 4). The row can't disappear either way: the mapping
--    row that the check asks for has that key, and no mapping row is ever removed.
-- 5. How such a gift is booked is never guessed. A gift line toward a missionary belongs
--    to a set of donor terms of its own: the program Fund and missionary:<key>, where
--    the key is the digest of the words the donor was shown, or no_words_saved. Checkout
--    shows a giver to a missionary no words yet (#695). So Finance decides once for each
--    program Fund and set of words, with the command and the page that exist, and until
--    then only these gifts wait (gift_with_undecided_terms). A decision for gifts to the
--    Fund itself never answers for gifts toward its missionaries, and the reverse.
--    A line that was given to a Fund keeps that Fund's set, also when the Fund became a
--    missionary's later: what a donor accepted doesn't change with a setting.
-- 6. The confirmed policy has the choice donor_preference. While it is not_decided, a
--    gift toward a missionary waits (preference_choice_not_decided), as money held as an
--    agent waits for gifts_held_as_agent. Its answer accepted_terms_decide says that a
--    preference restricts only when the accepted terms say so. The decision of point 5
--    says what those terms are.
-- 7. Rules version 3 of the policy, for an organization that settles the choices for books
--    in Asym. Version 2 says in its text that gifts toward a missionary are not covered
--    yet, and people confirmed that text, so posting such a gift under it would contradict
--    it. Under versions 1 and 2 these gifts wait as they did (gift_toward_missionary) and
--    every other gift goes on. A policy without those choices keeps version 2 and its
--    exact text: for other books no mapping gives a Fund, so nothing changes for them and
--    nobody confirms anything again.
-- 8. No answer names the missionary. An entry's line says toward_missionary, yes or no.
--    The identifier is in private tables and in their private texts only, never in an
--    answer, an audit row or an error.
-- 9. No digest may identify the missionary either. So the text of every entry of
--    native_entry.v4, with a missionary or without, holds a random value,
--    accounting_entries.content_seal, that only the owner reads and nobody is ever given.
--    The guard keeps SELECT on each column but that one and the text. The digest of a
--    preview leaves the missionary out: nobody enters one by hand. The audit row of an
--    entry no longer names the posting intent.
--    private.accounting_entry_closed(), a trigger that nobody may call, reads the text and
--    so runs as the owner now.
-- 10. private.accounting_mapping_resolution(...) looks each missionary up by the key of the
--    mapping, as UUID, so that a release takes no longer with a mapping of many missionaries.
--    A text in a purpose snapshot that is no UUID answers missionary_not_assigned or
--    missionary_unclear and never an error. The question what a gift is was asked three
--    times for each gift of a release; the review and the admission ask it once each. The
--    admission asks it under its locks and compares the revision after that, so a gift that
--    changed in between is stale as before.
-- 11. private.accounting_terms_sets(...) first picks the gifts that still wait and reads
--    the donor's words only for them, and asks which environment this is once. It also
--    counts a gift to a Fund that became a missionary's before anybody decided, among those
--    that nobody can decide there.
--
-- A condition, money held as an agent, fee cover, a split that staff changed, refunds and
-- disputes follow the rules they have. Giving reads none of this and waits for nothing.
-- private.native_books_can_start still answers no, so no organization reaches this.
--
-- Locks. private.accounting_gift_admission(...) takes accounting_mapping:<tenant> shared
-- after accounting_policy:<tenant>, at its place in the agreed order. A release already
-- held it. Everything else keeps its locks. A decision on terms needs no new one: it holds
-- accounting_policy exclusively, and a change of the mapping needs that shared.
-- This file takes ACCESS EXCLUSIVE on private.accounting_posting_intents,
-- private.accounting_entries, their line tables and private.accounting_terms_decisions.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- Until the application of this change is live, the page of the application before it can't
-- read version 3 of the rules, nor a set of terms toward missionaries: its sections "How
-- your books record gifts" and "Donor terms" don't load for an organization that has them.
-- Nothing is lost, and they load again with the new application. An application that is
-- rolled back after somebody confirmed version 3 needs the reader of this change
-- (POLICY_RULES_VERSIONS in packages/api/src/admin/accounting/answer.ts and termsKeySchema
-- in terms-answer.ts).
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing
-- behind and can run again as it is. After a run that committed, a second run stops at
-- ADD COLUMN missionary_id with SQLSTATE 42701 (duplicate_column), or earlier with 23514
-- when an admitted gift exists, and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.accounting_program_fund(uuid,uuid,uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270357364625_al3702_missionary_gifts.sql, which refuses while an
-- admitted gift, an entry or a decision on gifts toward missionaries exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents, private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold gifts or entries without this name; add a second version of the text instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_effect_lines
  ADD COLUMN missionary_id UUID,
  ADD CONSTRAINT accounting_effect_lines_missionary_check
    CHECK (missionary_id IS NULL OR (purpose = 'gift' AND credit_amount IS NOT NULL) IS TRUE);

COMMENT ON COLUMN private.accounting_effect_lines.missionary_id IS
  'The support assignment that a gift line was given toward, as Giving froze it: the ministry assignment, public.missionaries. NULL on every other line. Stored and never shown: a reader of the books may not be allowed to know the worker (AL-3702).';

ALTER TABLE private.accounting_entry_lines
  ADD COLUMN missionary_id UUID,
  ADD CONSTRAINT accounting_entry_lines_missionary_check CHECK (
    missionary_id IS NULL
    OR account_role IN ('contribution_income', 'conditional_gift_liability', 'agent_gift_liability'));

COMMENT ON COLUMN private.accounting_entry_lines.missionary_id IS
  'The support assignment that this line books support for, from the stored effect of the gift: the ministry assignment, public.missionaries. NULL on every other line. Stored and never shown: a reader of the books may not be allowed to know the worker (AL-3702).';

ALTER TABLE private.accounting_entries
  ADD COLUMN content_seal UUID,
  ADD CONSTRAINT accounting_entries_seal_check CHECK (
    ((content_seal IS NULL) = (content::JSONB ->> 'format' IN (
      'native_entry.v1', 'native_entry.v2', 'native_entry.v3'))) IS TRUE);

COMMENT ON COLUMN private.accounting_entries.content_seal IS
  'A random value in the text of the entry, so that its digest tells nothing about a value that is not shown, such as the missionary a gift was toward. Every entry from native_entry.v4 on has one. Only the owner reads it: it must never be in an answer, an audit row, a log line or an error (AL-3702).';

REVOKE SELECT ON TABLE private.accounting_entries FROM tenant_guard;
GRANT SELECT (
  tenant_id,
  id,
  legal_entity_id,
  native_preparation,
  origin,
  entry_kind,
  entry_date,
  currency,
  amount,
  reason,
  reference,
  correction,
  corrects_entry_id,
  policy_version,
  policy_sha256,
  request_sha256,
  content_sha256,
  command_id,
  posted_at,
  posted_by,
  posted_by_assignment_id,
  posting_intent_id
) ON TABLE private.accounting_entries TO tenant_guard;

ALTER TABLE private.accounting_terms_decisions
  DROP CONSTRAINT accounting_terms_decisions_key_check,
  ADD CONSTRAINT accounting_terms_decisions_key_check
    CHECK (terms_key ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$');

COMMENT ON COLUMN private.accounting_terms_decisions.terms_key IS
  'The set of terms: the digest of the words the donor was shown, or no_words_saved. With missionary: in front it is the set of the gifts toward the missionaries whose program Fund this is, and never of the gifts to the Fund itself (AL-3702).';

CREATE FUNCTION private.accounting_program_fund(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_missionary_id UUID,
  p_fund_id UUID
)
RETURNS UUID
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT a.fund_id
    FROM private.accounting_mapping_in_force(
           p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions') AS v
   CROSS JOIN LATERAL (
     SELECT m.fund_id
       FROM private.accounting_mapping_assignments AS m
      WHERE m.tenant_id = v.tenant_id
        AND m.legal_entity_id = v.legal_entity_id
        AND m.destination = v.destination
        AND m.source_family = v.source_family
        AND m.version = v.version
        AND m.missionary_id = COALESCE(p_missionary_id, (
              SELECT f.missionary_id FROM public.funds AS f
               WHERE f.tenant_id = p_tenant_id AND f.id = p_fund_id))
     OFFSET 0
   ) AS a;
$$;

ALTER FUNCTION private.accounting_program_fund(UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_program_fund(UUID, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_program_fund(UUID, UUID, UUID, UUID) TO postgres;

COMMENT ON FUNCTION private.accounting_program_fund(UUID, UUID, UUID, UUID) IS
  'The program Fund whose set of donor terms a gift line toward a missionary belongs to: the one the mapping in force gives the missionary, named by the line or by the Fund it was given to. NULL without one. It says nothing about whether a gift can be booked there; private.accounting_mapping_resolution does (AL-3702).';

CREATE FUNCTION private.accounting_fund_is_for(
  p_fund_id UUID,
  p_missionary_id UUID,
  p_tenant_id UUID,
  p_given_fund_id UUID,
  p_given_missionary_id UUID
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_missionary_id IS NULL THEN p_fund_id = p_given_fund_id
           ELSE p_missionary_id = COALESCE(p_given_missionary_id, (
                  SELECT f.missionary_id FROM public.funds AS f
                   WHERE f.tenant_id = p_tenant_id AND f.id = p_given_fund_id))
         END;
$$;

ALTER FUNCTION private.accounting_fund_is_for(UUID, UUID, UUID, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_fund_is_for(UUID, UUID, UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_fund_is_for(UUID, UUID, UUID, UUID, UUID) TO postgres;

COMMENT ON FUNCTION private.accounting_fund_is_for(UUID, UUID, UUID, UUID, UUID) IS
  'Whether the Fund and the missionary of an effect line fit what its gift line was given to: the same Fund, or exactly the missionary the gift line names. Which program Fund a missionary has is proved with the release, which pins the mapping version (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_line_terms(
  p_snapshot JSONB,
  OUT terms_key TEXT,
  OUT words TEXT
)
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_monthly JSONB := p_snapshot -> 'monthly_signup_terms';
  v_terms JSONB := p_snapshot -> 'donor_terms';
  v_kind TEXT := p_snapshot -> 'identity' ->> 'kind';
  v_named_missionary BOOLEAN;
BEGIN
  IF (p_snapshot -> 'allocation' ->> 'state' = 'as_intake'
      AND (v_kind = 'ministry_assignment'
           OR v_kind = 'fund' AND p_snapshot -> 'identity' ->> 'fund_kind' IS NOT NULL)) IS NOT TRUE THEN
    RETURN;
  END IF;

  v_named_missionary := v_kind = 'ministry_assignment'
    OR p_snapshot -> 'identity' ->> 'fund_kind' = 'missionary'
    OR p_snapshot -> 'identity' ->> 'missionary_id' IS NOT NULL;

  IF v_terms ->> 'state' = 'not_captured' THEN
    IF v_monthly ->> 'state' = 'found' THEN
      v_terms := COALESCE(v_monthly -> 'donor_terms', v_terms);
    ELSIF (v_monthly ->> 'state' = 'signup_older_than_record'
           OR v_monthly IN ('"not_applicable"'::JSONB, '"not_recorded"'::JSONB)) IS NOT TRUE THEN
      RETURN;
    END IF;
  END IF;

  IF v_terms ->> 'state' = 'captured' THEN
    terms_key := v_terms ->> 'digest';
    words := v_terms ->> 'text';
  ELSIF v_terms ->> 'state' = 'not_captured' THEN
    terms_key := 'no_words_saved';
  END IF;

  IF v_named_missionary THEN
    terms_key := 'missionary:' || terms_key;
  END IF;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_line_terms(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_line_terms(JSONB)
  TO postgres;

CREATE OR REPLACE FUNCTION private.accounting_gift_line_terms(
  p_tenant_id UUID,
  p_posted_gift_id UUID
)
RETURNS TABLE (
  posted_gift_line_id UUID,
  donor_restriction TEXT,
  support_condition TEXT,
  held_as TEXT,
  terms_key TEXT,
  terms_version BIGINT
)
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
  SELECT l.id,
         CASE WHEN l.is_fee_cover
              THEN CASE WHEN l.purpose_snapshot #>> '{donor_terms,state}' = 'not_applicable'
                        THEN 'not_applicable' END
              ELSE d.donor_restriction END,
         d.support_condition,
         d.held_as,
         d.terms_key,
         d.version
    FROM public.posted_gift_lines AS l
    LEFT JOIN LATERAL (
      SELECT t.terms_key,
             CASE WHEN pg_catalog.starts_with(t.terms_key, 'missionary:')
                  THEN private.accounting_program_fund(
                    l.tenant_id, l.legal_entity_id, l.missionary_id, l.fund_id)
                  ELSE l.fund_id END AS fund_id
        FROM private.accounting_line_terms(l.purpose_snapshot) AS t
       WHERE NOT l.is_fee_cover
    ) AS s ON true
    LEFT JOIN LATERAL (
      SELECT v.donor_restriction, v.support_condition, v.held_as, v.terms_key, v.version
        FROM private.accounting_terms_decisions AS v
       WHERE v.tenant_id = l.tenant_id
         AND v.legal_entity_id = l.legal_entity_id
         AND v.fund_id = s.fund_id
         AND v.terms_key = s.terms_key
       ORDER BY v.version DESC
       LIMIT 1
    ) AS d ON true
   WHERE l.tenant_id = p_tenant_id
     AND l.posted_gift_id = p_posted_gift_id;
$$;

REVOKE ALL ON FUNCTION private.accounting_gift_line_terms(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_line_terms(UUID, UUID)
  TO postgres;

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
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT v.version INTO v_mapping
    FROM private.accounting_mapping_in_force(
      p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions') AS v;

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
       AND (p_from IS NULL OR g.gift_date >= p_from)
       AND (b.livemode IS NOT FALSE
            OR ((SELECT private.accounting_environment()) IN ('disposable', 'shared')) IS TRUE)
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS i
          WHERE i.tenant_id = g.tenant_id
            AND i.posted_gift_id = g.id)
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
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT)
  TO tenant_guard;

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
    'rules_version', CASE WHEN v_native THEN 3 ELSE 2 END,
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
        'accounting_date', 'not_covered_yet',
        'debit', v_refund_role,
        'credit', 'processor_clearing'
      ),
      'refund_returned', pg_catalog.jsonb_build_object(
        'recorded_as', 'refund_reinstatement',
        'source_date', 'source_effective_date',
        'accounting_date', 'not_covered_yet',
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
      'covered', pg_catalog.jsonb_build_array('revenue')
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

CREATE OR REPLACE FUNCTION private.accounting_gift_kind(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  OUT kind TEXT,
  OUT revision INTEGER,
  OUT facts JSONB,
  OUT lines JSONB
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_gift RECORD;
  v_dating RECORD;
  v_books RECORD;
  v_receipt RECORD;
  v_test_payment BOOLEAN;
  v_answers TEXT[];
  v_answered BOOLEAN;
  v_other_change BOOLEAN;
  v_imported_void BOOLEAN;
  v_entry_kinds TEXT[];
  v_toward_missionary BOOLEAN;
  v_missionaries_covered BOOLEAN := true;
  v_mapping BIGINT;
  v_fund_known BOOLEAN := true;
  v_terms_known BOOLEAN;
  v_scale INTEGER;
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT g.legal_entity_id, g.posting_kind, g.recorded_outside_asym, g.amount, g.currency,
         g.staged_gift_id, g.donation_id, e.currency AS entity_currency, s.revision,
         b.livemode
    INTO v_gift
    FROM public.posted_gifts AS g
    JOIN public.legal_entities AS e
      ON e.tenant_id = g.tenant_id AND e.id = g.legal_entity_id
    JOIN private.posted_gift_revision_state AS s
      ON s.tenant_id = g.tenant_id AND s.posted_gift_id = g.id
    LEFT JOIN public.payment_account_bindings AS b
      ON b.tenant_id = g.tenant_id AND b.id = g.payment_account_binding_id
   WHERE g.tenant_id = p_tenant_id
     AND g.id = p_posted_gift_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;

  revision := v_gift.revision;

  v_test_payment := v_gift.livemode IS FALSE
    AND (private.accounting_environment() IN ('disposable', 'shared')) IS NOT TRUE;

  SELECT COALESCE(pg_catalog.array_agg(DISTINCT e.entry_kind), ARRAY[]::TEXT[])
    INTO v_entry_kinds
    FROM public.posted_gift_entries AS e
   WHERE e.tenant_id = p_tenant_id
     AND e.posted_gift_id = p_posted_gift_id;

  SELECT COALESCE(pg_catalog.bool_or(c.action = 'imported_void'), false),
         COALESCE(pg_catalog.bool_or(c.action NOT IN ('imported_void', 'anonymity_correction')), false)
    INTO v_imported_void, v_other_change
    FROM public.posted_gift_successors AS c
   WHERE c.tenant_id = p_tenant_id
     AND c.posted_gift_id = p_posted_gift_id;

  SELECT f.id, f.revision, f.gift_method, f.delivery_basis, f.gift_date, f.source_digest
    INTO v_dating
    FROM public.contribution_dating_facts AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.posted_gift_id = p_posted_gift_id
   ORDER BY f.revision DESC
   LIMIT 1;

  SELECT r.facts_version, r.lines_snapshot
    INTO v_receipt
    FROM public.gift_receipt_facts AS r
   WHERE r.tenant_id = p_tenant_id
     AND r.posted_gift_id = p_posted_gift_id
     AND r.fact_reason <> 'void'
   ORDER BY r.facts_version DESC
   LIMIT 1;

  WITH staff AS MATERIALIZED (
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
     CROSS JOIN LATERAL (
        SELECT private.deductibility_in_force(p_tenant_id, v_gift.legal_entity_id, l.fund_id) AS answer
        OFFSET 0
      ) AS n
     WHERE l.tenant_id = p_tenant_id
       AND l.posted_gift_id = p_posted_gift_id
  ), decided AS (
    SELECT d.id,
           CASE
             WHEN d.is_fee_cover THEN 'not_applicable'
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
         pg_catalog.bool_or(
           l.missionary_id IS NOT NULL
           OR COALESCE(f.missionary_id IS NOT NULL OR f.fund_kind = 'missionary', false)
           OR COALESCE(l.purpose_snapshot #>> '{identity,kind}' = 'ministry_assignment', false)
           OR COALESCE(l.purpose_snapshot #>> '{identity,fund_kind}' = 'missionary', false)
           OR l.purpose_snapshot #>> '{identity,missionary_id}' IS NOT NULL),
         pg_catalog.bool_and(
           CASE WHEN l.is_fee_cover
                THEN t.donor_restriction = 'not_applicable'
                ELSE l.purpose_snapshot #>> '{allocation,state}' = 'as_intake'
                     AND t.donor_restriction IN ('with_donor_restrictions', 'without_donor_restrictions')
                     AND t.support_condition IN ('conditional', 'unconditional')
                     AND t.held_as IN ('own', 'agent')
                     AND t.terms_key IS NOT NULL
                     AND t.terms_version IS NOT NULL
           END IS TRUE),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_line_id', l.id,
             'line_number', l.line_number,
             'amount', l.amount,
             'is_fee_cover', l.is_fee_cover,
             'fund_id', l.fund_id,
             'missionary_id', NULL,
             'donor_restriction', t.donor_restriction,
             'support_condition', t.support_condition,
             'held_as', t.held_as,
             'deductibility_policy', d.policy,
             'deductibility_source', d.source,
             'terms_key', t.terms_key,
             'terms_version', t.terms_version)
           ORDER BY l.line_number)
    INTO v_answers, v_answered, v_toward_missionary, v_terms_known, lines
    FROM public.posted_gift_lines AS l
    JOIN decided AS d
      ON d.id = l.id
    LEFT JOIN public.funds AS f
      ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
    LEFT JOIN private.accounting_gift_line_terms(p_tenant_id, p_posted_gift_id) AS t
      ON t.posted_gift_line_id = l.id
   WHERE l.tenant_id = p_tenant_id
     AND l.posted_gift_id = p_posted_gift_id;

  IF v_toward_missionary THEN
    SELECT b.state = 'native'
           AND (pg_catalog.jsonb_exists(v.content::JSONB -> 'not_covered_yet', 'gift_toward_missionary')) IS FALSE
      INTO v_missionaries_covered
      FROM private.accounting_books_state(p_tenant_id, v_gift.legal_entity_id) AS b
      LEFT JOIN private.accounting_policy_in_force(
        p_tenant_id, v_gift.legal_entity_id, 'posted_contributions') AS v ON true;

    SELECT v.version INTO v_mapping
      FROM private.accounting_mapping_in_force(
        p_tenant_id, v_gift.legal_entity_id, 'core_ledger', 'posted_contributions') AS v;
    v_fund_known := false;

    IF v_missionaries_covered AND v_mapping IS NOT NULL THEN
      SELECT pg_catalog.bool_and(r.outcome = 'resolved'),
             pg_catalog.jsonb_agg(
               n.line || pg_catalog.jsonb_build_object(
                 'fund_id', r.fund_id, 'missionary_id', r.missionary_id)
               ORDER BY n.place)
        INTO v_fund_known, lines
        FROM pg_catalog.jsonb_array_elements(lines) WITH ORDINALITY AS n(line, place)
        LEFT JOIN private.accounting_mapping_resolution(
          p_tenant_id, v_gift.legal_entity_id, 'core_ledger', 'posted_contributions', v_mapping,
          ARRAY(SELECT (o.line ->> 'posted_gift_line_id')::UUID
                  FROM pg_catalog.jsonb_array_elements(lines) AS o(line))) AS r
          ON r.posted_gift_line_id = (n.line ->> 'posted_gift_line_id')::UUID;
    END IF;
  END IF;

  SELECT p.books_state, p.accounting_period, p.posting_owner, p.owned_from, p.owned_until
    INTO v_books
    FROM private.accounting_books_position(
      p_tenant_id, v_gift.legal_entity_id, 'posted_contributions', v_dating.gift_date
    ) AS p;

  v_scale := CASE v_gift.currency WHEN 'usd' THEN 2 END;

  kind := CASE
    WHEN v_gift.recorded_outside_asym THEN 'gift_recorded_outside_asym'
    WHEN v_test_payment THEN 'test_payment'
    WHEN v_imported_void OR 'void' = ANY (v_entry_kinds) THEN 'gift_void'
    WHEN 'write_off' = ANY (v_entry_kinds) THEN 'gift_write_off'
    WHEN v_other_change OR 'correction_delta' = ANY (v_entry_kinds) OR v_dating.revision > 1
      THEN 'gift_correction'
    WHEN v_dating.gift_method IN ('in_kind', 'securities') OR 'in_kind' = ANY (v_answers)
      THEN 'gift_in_kind'
    WHEN 'has_goods_services' = ANY (v_answers) THEN 'exchange_payment'
    WHEN v_toward_missionary AND v_missionaries_covered IS NOT TRUE THEN 'gift_toward_missionary'
    WHEN v_gift.posting_kind <> 'online_intake' THEN 'gift_outside_online_processor'
    WHEN v_gift.currency <> v_gift.entity_currency OR v_scale IS NULL THEN 'gift_in_other_currency'
    WHEN v_answered IS NOT TRUE THEN 'contribution_not_confirmed'
    WHEN v_dating.delivery_basis IS DISTINCT FROM 'settlement' THEN 'gift_date_basis_not_recorded'
    WHEN v_fund_known IS NOT TRUE THEN 'fund_not_settled'
    WHEN v_terms_known IS NOT TRUE THEN 'gift_with_undecided_terms'
    WHEN v_books.books_state = 'before_books' THEN 'gift_dated_before_the_books'
    WHEN v_books.books_state = 'closed' THEN 'gift_dated_in_a_closed_period'
    WHEN (v_books.books_state = 'open'
          AND v_books.accounting_period IS NOT NULL
          AND v_books.posting_owner IS NOT NULL
          AND v_books.owned_from <= v_dating.gift_date
          AND (v_books.owned_until IS NULL OR v_dating.gift_date < v_books.owned_until)) IS NOT TRUE
      THEN 'books_or_owner_not_recorded'
    WHEN v_books.posting_owner <> 'asym' THEN 'posted_by_another_owner'
    ELSE 'gift_posted'
  END;

  facts := pg_catalog.jsonb_build_object(
    'tenant_id', p_tenant_id,
    'legal_entity_id', v_gift.legal_entity_id,
    'posted_gift_id', p_posted_gift_id,
    'source_revision', v_gift.revision,
    'currency', v_gift.currency,
    'amount_scale', v_scale,
    'amount', v_gift.amount,
    'delivery_basis', v_dating.delivery_basis,
    'economic_event_date', v_dating.gift_date,
    'accounting_date', v_dating.gift_date,
    'accounting_period', v_books.accounting_period,
    'posting_owner', v_books.posting_owner,
    'owned_from', v_books.owned_from,
    'owned_until', v_books.owned_until,
    'dating_fact_id', v_dating.id,
    'dating_fact_revision', v_dating.revision,
    'dating_fact_sha256', pg_catalog.encode(v_dating.source_digest, 'hex'),
    'receipt_facts_version', v_receipt.facts_version
  );
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_gift_kind(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_kind(UUID, UUID)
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
BEGIN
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

  IF ((v_policy.content ->> 'rules_version') IN ('1', '2', '3')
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

CREATE OR REPLACE FUNCTION tenant_guard.admit_posted_gift_to_accounting(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_id UUID,
  p_expected_revision INTEGER,
  p_command_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_stored private.accounting_posting_intents;
  v_outcome TEXT := 'applied';
  v_present JSONB := '{}';
  v_revision INTEGER;
  v_content RECORD;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  ELSIF (p_tenant_id = tenant_guard.current_tenant_id()) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  ELSIF pg_catalog.num_nulls(p_legal_entity_id, p_posted_gift_id, p_expected_revision, p_command_id) > 0 THEN
    RAISE EXCEPTION 'accounting_admission_arguments_required'
      USING ERRCODE = '22004';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_intent:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_stored
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.command_id = p_command_id;

  IF FOUND THEN
    IF (v_stored.legal_entity_id, v_stored.posted_gift_id, v_stored.source_revision)
       IS DISTINCT FROM (p_legal_entity_id, p_posted_gift_id, p_expected_revision) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    v_outcome := 'exact_replay';
  ELSE
    IF NOT EXISTS (
      SELECT 1 FROM public.posted_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.id = p_posted_gift_id
         AND g.legal_entity_id = p_legal_entity_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'not_found');
    ELSIF NOT EXISTS (
      SELECT 1 FROM public.accounting_roots AS r
       WHERE r.tenant_id = p_tenant_id
         AND r.legal_entity_id = p_legal_entity_id
    ) THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
    END IF;

    SELECT * INTO v_stored
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.posted_gift_id = p_posted_gift_id
       AND i.source_event = 'gift_posted';

    IF FOUND THEN
      SELECT k.revision INTO v_revision
        FROM private.accounting_gift_kind(p_tenant_id, p_posted_gift_id) AS k;

      IF v_revision <> p_expected_revision THEN
        RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_revision);
      END IF;

      v_outcome := 'already_admitted';
      v_present := pg_catalog.jsonb_build_object('revision', v_revision);
    END IF;
  END IF;

  IF v_outcome = 'applied' THEN
    SELECT * INTO v_content
      FROM private.accounting_gift_admission(p_tenant_id, p_legal_entity_id, p_posted_gift_id);

    IF v_content.revision IS DISTINCT FROM p_expected_revision THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'stale', 'revision', v_content.revision);
    ELSIF v_content.outcome IN ('excluded', 'waits') THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', v_content.outcome, 'reason', v_content.reason,
        'policy_status', v_content.policy_status);
    ELSIF v_content.outcome <> 'ready' THEN
      RETURN pg_catalog.jsonb_build_object(
        'outcome', v_content.outcome, 'reason', v_content.reason);
    END IF;

    INSERT INTO private.accounting_posting_intents (
      tenant_id, legal_entity_id, source_family, contract_version, source_event, posted_gift_id,
      source_revision, currency, amount, accounting_date, policy_version, policy_sha256,
      intent_content, intent_sha256, effect_content, effect_sha256, coverage_content,
      coverage_sha256, command_id
    )
    VALUES (
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'gift_posted', p_posted_gift_id,
      v_content.revision, v_content.facts ->> 'currency', (v_content.facts ->> 'amount')::BIGINT,
      (v_content.facts ->> 'accounting_date')::DATE, v_content.policy_version, v_content.policy_sha256,
      v_content.intent,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content.intent, 'UTF8')), 'hex'),
      v_content.effect,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content.effect, 'UTF8')), 'hex'),
      v_content.coverage,
      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_content.coverage, 'UTF8')), 'hex'),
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
      FROM pg_catalog.jsonb_to_recordset(v_content.effect::JSONB -> 'lines') AS l(
        ordinal INTEGER, line_key TEXT, side TEXT, amount BIGINT, account_role TEXT, activity TEXT,
        purpose TEXT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
        support_condition TEXT);

    INSERT INTO private.accounting_coverage_units (
      tenant_id, posting_intent_id, posted_gift_id, legal_entity_id, currency,
      posted_gift_line_id, amount, disposition, exclusion_reason, covered_by_ordinal
    )
    SELECT p_tenant_id, v_stored.id, p_posted_gift_id, p_legal_entity_id, v_stored.currency,
           u.posted_gift_line_id, u.amount, u.disposition, u.exclusion_reason, u.covered_by_ordinal
      FROM pg_catalog.jsonb_to_recordset(v_content.coverage::JSONB -> 'units') AS u(
        posted_gift_line_id UUID, amount BIGINT, disposition TEXT, exclusion_reason TEXT,
        covered_by_ordinal INTEGER);
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'posting_intent_id', v_stored.id,
    'posted_gift_id', v_stored.posted_gift_id,
    'source_revision', v_stored.source_revision,
    'policy_version', v_stored.policy_version,
    'intent_sha256', v_stored.intent_sha256,
    'effect_sha256', v_stored.effect_sha256,
    'coverage_sha256', v_stored.coverage_sha256
  ) || v_present;
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.admit_posted_gift_to_accounting(UUID, UUID, UUID, INTEGER, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.admit_posted_gift_to_accounting(UUID, UUID, UUID, INTEGER, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_release_candidate(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_person tenant_guard.command_context,
  p_period_start DATE,
  p_posted_gift_ids UUID[],
  OUT blocks JSONB,
  OUT gifts JSONB,
  OUT recorded JSONB,
  OUT content TEXT,
  OUT content_sha256 TEXT,
  OUT policy_version BIGINT,
  OUT mapping_version BIGINT,
  OUT native_preparation BIGINT
)
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_source_status TEXT;
  v_evidence RECORD;
  v_period RECORD;
  v_policy RECORD;
  v_mapping private.accounting_mapping_versions;
  v_role TEXT;
  v_account RECORD;
  v_accounts JSONB := '[]';
  v_blocks JSONB := '[]';
  v_gifts JSONB := '[]';
  v_effects JSONB := '{}';
  v_asked UUID;
  v_gift RECORD;
  v_state TEXT;
  v_reason TEXT;
  v_in_order JSONB;
  v_sides JSONB;
  v_currency TEXT;
  v_count BIGINT;
  v_amount BIGINT;
  v_returned JSONB;
  v_terms JSONB := '[]';
BEGIN
  v_source_status := private.accounting_source_admission(
    p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'posted_contribution');

  SELECT * INTO v_period
    FROM private.native_period_admission(
      p_tenant_id, p_legal_entity_id, p_period_start, 'release', p_person, NULL);

  SELECT * INTO v_policy
    FROM private.accounting_policy_admission(
      p_tenant_id, p_legal_entity_id, 'posted_contributions', 1, 'gift_posted');

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_mapping:' || p_tenant_id::TEXT, 0)
  );

  SELECT * INTO v_mapping
    FROM private.accounting_mapping_in_force(
      p_tenant_id, p_legal_entity_id, 'core_ledger', 'posted_contributions');

  policy_version := v_policy.policy_version;
  mapping_version := v_mapping.version;
  native_preparation := v_period.native_preparation;

  IF v_source_status <> 'ready' THEN
    v_blocks := v_blocks || pg_catalog.jsonb_build_object(
      'cause', 'source', 'reason', v_source_status);
  END IF;

  IF v_period.status <> 'admitted' THEN
    v_blocks := v_blocks || pg_catalog.jsonb_build_object(
      'cause', 'period', 'reason', v_period.status);
  END IF;

  IF v_policy.status <> 'confirmed' THEN
    v_blocks := v_blocks || pg_catalog.jsonb_build_object(
      'cause', 'policy', 'reason', v_policy.status);
  END IF;

  IF v_mapping.version IS NULL THEN
    v_blocks := v_blocks || pg_catalog.jsonb_build_object(
      'cause', 'mapping', 'reason', 'mapping_missing');
  END IF;

  FOREACH v_role IN ARRAY ARRAY[
    'processor_clearing', 'contribution_income', 'conditional_gift_liability', 'agent_gift_liability'
  ] LOOP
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
      IF NOT v_blocks @> '[{"cause": "policy_choice"}]' THEN
        v_blocks := v_blocks || pg_catalog.jsonb_build_object(
          'cause', 'policy_choice', 'reason', v_account.status);
      END IF;
    ELSIF v_account.status NOT IN ('books_not_native', 'policy_not_confirmed') THEN
      v_blocks := v_blocks || pg_catalog.jsonb_build_object(
        'cause', 'account', 'reason', v_account.status, 'role', v_role);
    END IF;
  END LOOP;

  FOR v_asked IN
    SELECT g.id
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.id = ANY (p_posted_gift_ids)
     ORDER BY g.gift_date, g.id
  LOOP
    SELECT * INTO v_gift
      FROM private.accounting_gift_admission(p_tenant_id, p_legal_entity_id, v_asked);

    v_state := CASE v_gift.outcome
      WHEN 'ready' THEN 'in'
      WHEN 'excluded' THEN 'excluded'
      WHEN 'waits' THEN 'waits'
      ELSE CASE WHEN v_gift.kind = 'gift_posted' THEN 'held'
                WHEN v_gift.policy_status = 'event_excluded' THEN 'excluded'
                ELSE 'waits' END
    END;
    v_reason := CASE
      WHEN v_gift.kind <> 'gift_posted' THEN v_gift.kind
      WHEN v_gift.outcome = 'waits' THEN v_gift.reason
    END;

    IF v_gift.outcome = 'policy_not_ready'
       AND NOT v_blocks @> '[{"cause": "policy"}]' THEN
      v_blocks := v_blocks || pg_catalog.jsonb_build_object(
        'cause', 'policy', 'reason', v_gift.reason);
    END IF;

    IF EXISTS (
      SELECT 1 FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = p_tenant_id
         AND i.posted_gift_id = v_asked
         AND i.source_event = 'gift_posted'
    ) THEN
      v_state := 'released';
      v_reason := NULL;
    ELSIF v_state = 'in'
          AND pg_catalog.date_trunc(
                'month', (v_gift.facts ->> 'accounting_date')::TIMESTAMP)::DATE
              IS DISTINCT FROM v_period.period_start THEN
      v_state := 'waits';
      v_reason := 'gift_in_another_period';
    ELSIF v_state = 'in' AND v_mapping.version IS NULL THEN
      v_state := 'held';
    END IF;

    v_gifts := v_gifts || pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'posted_gift_id', v_asked,
        'state', v_state,
        'reason', v_reason,
        'date', v_gift.facts -> 'accounting_date',
        'amount', v_gift.facts -> 'amount',
        'currency', v_gift.facts -> 'currency',
        'returned', (
          SELECT GREATEST(COALESCE(-pg_catalog.sum(e.amount_delta_cents), 0), 0)
            FROM public.posted_gift_entries AS e
           WHERE e.tenant_id = p_tenant_id
             AND e.posted_gift_id = v_asked
             AND e.entry_kind IN ('refund_reversal', 'refund_reinstatement',
                                  'dispute_reversal', 'dispute_reinstatement'))
      ) || CASE WHEN v_state = 'in' THEN pg_catalog.jsonb_build_object(
             'revision', v_gift.revision,
             'intent_sha256', pg_catalog.encode(
               pg_catalog.sha256(pg_catalog.convert_to(v_gift.intent, 'UTF8')), 'hex'),
             'effect_sha256', pg_catalog.encode(
               pg_catalog.sha256(pg_catalog.convert_to(v_gift.effect, 'UTF8')), 'hex'))
           ELSE '{}'::JSONB END);

    IF v_state = 'in' THEN
      v_effects := v_effects || pg_catalog.jsonb_build_object(
        v_asked::TEXT, v_gift.effect::JSONB -> 'lines');

      SELECT v_terms || pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', l.line -> 'posted_gift_line_id',
                 'terms_key', l.line -> 'terms_key',
                 'terms_version', l.line -> 'terms_version')
               ORDER BY (l.line ->> 'line_number')::INTEGER)
        INTO v_terms
        FROM pg_catalog.jsonb_array_elements(v_gift.lines) AS l(line);
    END IF;
  END LOOP;

  blocks := v_blocks;
  gifts := v_gifts;

  SELECT pg_catalog.count(*),
         pg_catalog.sum((g.gift ->> 'amount')::BIGINT),
         pg_catalog.min(g.gift ->> 'currency'),
         pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_id', g.gift -> 'posted_gift_id',
             'revision', g.gift -> 'revision',
             'amount', g.gift -> 'amount',
             'intent_sha256', g.gift -> 'intent_sha256',
             'effect_sha256', g.gift -> 'effect_sha256')
           ORDER BY g.place),
         COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'posted_gift_id', g.gift -> 'posted_gift_id',
             'amount', g.gift -> 'returned')
           ORDER BY g.place) FILTER (WHERE (g.gift ->> 'returned')::BIGINT > 0), '[]'::JSONB)
    INTO v_count, v_amount, v_currency, v_in_order, v_returned
    FROM pg_catalog.jsonb_array_elements(v_gifts) WITH ORDINALITY AS g(gift, place)
   WHERE g.gift ->> 'state' = 'in';

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'side', s.side,
             'role', s.account_role,
             'fund_id', s.fund_id,
             'donor_restriction', s.donor_restriction,
             'purpose', s.purpose,
             'amount', s.amount,
             'gifts', s.gifts)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C"), '[]'::JSONB)
    INTO v_sides
    FROM (
      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction, l.purpose,
             pg_catalog.sum(l.amount)::BIGINT AS amount,
             pg_catalog.jsonb_agg(DISTINCT e.gift) AS gifts
        FROM pg_catalog.jsonb_each(v_effects) AS e(gift, lines),
             LATERAL pg_catalog.jsonb_to_recordset(e.lines) AS l(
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

  IF v_count = 0 OR v_blocks <> '[]'::JSONB THEN
    RETURN;
  END IF;

  SELECT e.revision, e.evidence_sha256
    INTO v_evidence
    FROM private.accounting_source_evidence(
      p_tenant_id, p_legal_entity_id, 'posted_contributions') AS e;

  content := pg_catalog.jsonb_build_object(
    'review_version', 1,
    'tenant_id', p_tenant_id,
    'legal_entity_id', p_legal_entity_id,
    'destination', pg_catalog.jsonb_build_object(
      'kind', 'core_ledger', 'native_preparation', v_period.native_preparation),
    'source', pg_catalog.jsonb_build_object(
      'family', 'posted_contributions',
      'contract_version', 1,
      'readiness_revision', v_evidence.revision,
      'evidence_sha256', v_evidence.evidence_sha256),
    'policy', pg_catalog.jsonb_build_object(
      'version', v_policy.policy_version, 'sha256', v_policy.content_sha256),
    'mapping', pg_catalog.jsonb_build_object(
      'version', v_mapping.version, 'sha256', v_mapping.content_sha256),
    'period', pg_catalog.jsonb_build_object(
      'start', v_period.period_start, 'state', v_period.period_state),
    'currency', v_currency,
    'accounts', (
      SELECT pg_catalog.jsonb_agg(a.account ORDER BY a.place)
        FROM pg_catalog.jsonb_array_elements(v_accounts) WITH ORDINALITY AS a(account, place)
       WHERE v_sides @> pg_catalog.jsonb_build_array(
         pg_catalog.jsonb_build_object('role', a.account -> 'role'))),
    'gifts', v_in_order,
    'returned', v_returned,
    'terms', v_terms,
    'lines', (
      SELECT pg_catalog.jsonb_agg(s.line OPERATOR(pg_catalog.-) 'gifts' ORDER BY s.place)
        FROM pg_catalog.jsonb_array_elements(v_sides) WITH ORDINALITY AS s(line, place)),
    'totals', pg_catalog.jsonb_build_object('gifts', v_count, 'amount', v_amount)
  )::TEXT;
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_release_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID[])
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_mapping_resolution(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_destination TEXT,
  p_source_family TEXT,
  p_version BIGINT,
  p_posted_gift_line_ids UUID[]
)
RETURNS TABLE (
  posted_gift_line_id UUID,
  amount BIGINT,
  currency TEXT,
  outcome TEXT,
  fund_id UUID,
  basis TEXT,
  reason TEXT,
  missionary_id UUID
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
  ELSIF NOT EXISTS (
    SELECT 1 FROM private.accounting_mapping_versions AS v
     WHERE v.tenant_id = p_tenant_id
       AND v.legal_entity_id = p_legal_entity_id
       AND v.destination = p_destination
       AND v.source_family = p_source_family
       AND v.version = p_version
  ) THEN
    RAISE EXCEPTION 'accounting_mapping_version_unknown'
      USING ERRCODE = 'P0002';
  END IF;

  RETURN QUERY
  WITH line AS MATERIALIZED (
    SELECT asked.id AS asked_id, l.id, l.amount, l.currency, l.legal_entity_id, l.fund_id,
           l.missionary_id IS NOT NULL
             OR COALESCE(f.missionary_id IS NOT NULL OR f.fund_kind = 'missionary', false)
             OR COALESCE(l.purpose_snapshot #>> '{identity,kind}' = 'ministry_assignment', false)
             OR COALESCE(l.purpose_snapshot #>> '{identity,fund_kind}' = 'missionary', false)
             OR l.purpose_snapshot #>> '{identity,missionary_id}' IS NOT NULL AS toward_missionary,
           ARRAY(
             SELECT DISTINCT n.id
               FROM pg_catalog.unnest(ARRAY[
                 l.missionary_id::TEXT,
                 f.missionary_id::TEXT,
                 l.purpose_snapshot #>> '{identity,missionary_id}'
               ]) AS n(id)
              WHERE n.id IS NOT NULL
           ) AS missionaries
      FROM (SELECT DISTINCT u.id FROM pg_catalog.unnest(p_posted_gift_line_ids) AS u(id)) AS asked
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id AND l.id = asked.id
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
  ), named AS MATERIALIZED (
    SELECT l.*,
           CASE WHEN pg_catalog.cardinality(l.missionaries) = 1
                     AND pg_catalog.pg_input_is_valid(l.missionaries[1], 'uuid')
                THEN l.missionaries[1]::UUID END AS missionary
      FROM line AS l
  ), answered AS (
    SELECT n.*, a.fund_id AS assigned_fund,
           CASE
             WHEN n.id IS NULL THEN 'line_unknown'
             WHEN n.legal_entity_id <> p_legal_entity_id THEN 'outside_entity'
             WHEN NOT n.toward_missionary THEN NULL
             WHEN pg_catalog.cardinality(n.missionaries) <> 1 THEN 'missionary_unclear'
             WHEN a.fund_id IS NULL THEN 'missionary_not_assigned'
             WHEN t.is_active IS NOT TRUE THEN 'fund_closed'
           END AS problem
      FROM named AS n
      LEFT JOIN LATERAL (
        SELECT m.fund_id
          FROM private.accounting_mapping_assignments AS m
         WHERE n.toward_missionary
           AND m.tenant_id = p_tenant_id
           AND m.legal_entity_id = p_legal_entity_id
           AND m.destination = p_destination
           AND m.source_family = p_source_family
           AND m.version = p_version
           AND m.missionary_id = n.missionary
        OFFSET 0
      ) AS a ON true
      LEFT JOIN public.funds AS t
        ON t.tenant_id = p_tenant_id AND t.id = a.fund_id
  )
  SELECT r.asked_id,
         r.amount,
         r.currency,
         CASE WHEN r.problem IS NULL THEN 'resolved' ELSE 'needs_mapping' END,
         CASE WHEN r.problem IS NOT NULL THEN NULL
              WHEN r.toward_missionary THEN r.assigned_fund
              ELSE r.fund_id END,
         CASE WHEN r.problem IS NOT NULL THEN NULL
              WHEN r.toward_missionary THEN 'assignment'
              ELSE 'fixed_rule' END,
         r.problem,
         CASE WHEN r.problem IS DISTINCT FROM 'outside_entity' THEN r.missionary END
    FROM answered AS r
   ORDER BY r.asked_id;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_mapping_resolution(UUID, UUID, TEXT, TEXT, BIGINT, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_mapping_resolution(UUID, UUID, TEXT, TEXT, BIGINT, UUID[])
  TO tenant_guard;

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
    'format', 'native_entry.v4',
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
               ORDER BY l.ordinal)
        FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
          ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
          credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
          expense_function TEXT, activity_region TEXT)
    )
  )::TEXT;
$$;

REVOKE ALL ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_content(private.accounting_entries, JSONB)
  TO tenant_guard;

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
           ORDER BY l.ordinal)
    FROM private.accounting_entry_lines AS l
   WHERE l.tenant_id = p_tenant_id AND l.entry_id = p_entry_id;
$$;

REVOKE ALL ON FUNCTION private.native_entry_reversed_lines(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_reversed_lines(UUID, UUID)
  TO tenant_guard;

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
                                 'fund_id', 'missionary_id', 'donor_restriction',
                                 'expense_function', 'activity_region'] = '{}'::JSONB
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
               ORDER BY l.ordinal), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(p_entry -> 'lines')
          WITH ORDINALITY AS l(line, ordinal)
    ) END
  );
END;
$$;

REVOKE ALL ON FUNCTION private.native_entry_request_within(JSONB, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_request_within(JSONB, INTEGER)
  TO tenant_guard;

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
     OR (p_origin <> 'source_fact' AND p_request ->> 'posting_intent_id' IS NOT NULL)
     OR (p_origin <> 'source_fact'
         AND pg_catalog.jsonb_path_exists(p_request, '$.lines[*].missionary_id ? (@ != null)')) THEN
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
             credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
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
      'missionary_id', v_line.missionary_id,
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
    )::TEXT, 'UTF8')), 'hex');
END;
$$;

REVOKE ALL ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_entry_check(UUID, UUID, TEXT, tenant_guard.command_context, JSONB)
  TO tenant_guard;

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

  INSERT INTO private.accounting_entries SELECT v_entry.*;

  INSERT INTO private.accounting_entry_lines (
    tenant_id, entry_id, ordinal, account_id, account_role, debit_amount,
    credit_amount, fund_id, missionary_id, donor_restriction, expense_function, activity_region
  )
  SELECT p_tenant_id, v_entry.id, l.ordinal, l.account_id, l.account_role, l.debit_amount,
         l.credit_amount, l.fund_id, l.missionary_id, l.donor_restriction, l.expense_function,
         l.activity_region
    FROM pg_catalog.jsonb_to_recordset(v_check.lines) AS l(
      ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
      credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
      expense_function TEXT, activity_region TEXT);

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

REVOKE ALL ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.post_native_entry(UUID, UUID, TEXT, tenant_guard.command_context, JSONB, TEXT, UUID, UUID)
  TO tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_entry_closed()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_entries AS e
     WHERE e.tenant_id = NEW.tenant_id
       AND e.id = NEW.entry_id
       AND e.posted_at BETWEEN pg_catalog.transaction_timestamp() AND pg_catalog.clock_timestamp()
       AND NEW.ordinal <= pg_catalog.jsonb_array_length(e.content::JSONB -> 'lines')
  ) THEN
    RAISE EXCEPTION 'accounting_entry_closed'
      USING ERRCODE = '23514';
  END IF;

  RETURN NEW;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_entry_closed()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_entry_closed()
  TO postgres;

CREATE OR REPLACE FUNCTION private.accounting_entry_complete()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_books RECORD;
  v_original private.accounting_entries;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || NEW.tenant_id::TEXT, 0)
  );

  IF (SELECT pg_catalog.sum(l.debit_amount) = NEW.amount
             AND pg_catalog.sum(l.credit_amount) = NEW.amount
        FROM private.accounting_entry_lines AS l
       WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_entry_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)) <> 0
  ) THEN
    RAISE EXCEPTION 'accounting_entry_fund_unbalanced'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.content IS DISTINCT FROM (
    SELECT private.native_entry_content(
             NEW, pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l)))
      FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
  ) THEN
    RAISE EXCEPTION 'accounting_entry_differs_from_its_text'
      USING ERRCODE = '23514';
  END IF;

  SELECT * INTO v_books
    FROM private.accounting_books_state(NEW.tenant_id, NEW.legal_entity_id);

  IF v_books.native_preparation IS DISTINCT FROM NEW.native_preparation THEN
    RAISE EXCEPTION 'accounting_entry_books_not_open'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_native_preparations AS p
     WHERE p.tenant_id = NEW.tenant_id
       AND p.legal_entity_id = NEW.legal_entity_id
       AND p.preparation = NEW.native_preparation
       AND p.opening_date <= NEW.entry_date
  ) THEN
    RAISE EXCEPTION 'accounting_entry_before_opening'
      USING ERRCODE = '23514';
  END IF;

  IF private.native_period_state(
       NEW.tenant_id, NEW.legal_entity_id, NEW.native_preparation,
       pg_catalog.date_trunc('month', NEW.entry_date::TIMESTAMP)::DATE) = 'hard_closed' THEN
    RAISE EXCEPTION 'accounting_entry_period_hard_closed'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.accounting_entry_lines AS l
      LEFT JOIN private.accounting_accounts AS a
        ON a.tenant_id = l.tenant_id
       AND a.account_id = l.account_id
       AND a.legal_entity_id = NEW.legal_entity_id
       AND a.native_preparation = NEW.native_preparation
       AND a.account_role = l.account_role
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
       AND a.account_id IS NULL
  ) THEN
    RAISE EXCEPTION 'accounting_entry_account_not_in_books'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.accounting_entry_lines AS l
      LEFT JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id
       AND f.id = l.fund_id
       AND f.legal_entity_id = NEW.legal_entity_id
       AND f.fund_kind <> 'missionary'
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
       AND f.id IS NULL
  ) THEN
    RAISE EXCEPTION 'accounting_entry_fund_not_in_books'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT 1
      FROM private.accounting_entry_lines AS l
      JOIN private.accounting_account_roles() AS r ON r.account_role = l.account_role
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
       AND (private.native_entry_role_problem(l.account_role, NEW.origin) IS NOT NULL
            OR l.donor_restriction <> ALL (r.donor_restrictions)
            OR (l.missionary_id IS NOT NULL AND NEW.origin <> 'source_fact'))
  ) THEN
    RAISE EXCEPTION 'accounting_entry_role_refused'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.corrects_entry_id IS NOT NULL THEN
    SELECT * INTO v_original
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = NEW.tenant_id
       AND e.legal_entity_id = NEW.legal_entity_id
       AND e.native_preparation = NEW.native_preparation
       AND e.id = NEW.corrects_entry_id
       AND e.id <> NEW.id;

    IF NOT FOUND THEN
      RAISE EXCEPTION 'accounting_entry_corrects_unknown'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.origin = 'by_hand' AND v_original.origin = 'source_fact' THEN
      RAISE EXCEPTION 'accounting_entry_from_source'
        USING ERRCODE = '23514';
    END IF;

    IF NEW.correction = 'reversal' AND (
      NEW.entry_date >= v_original.entry_date
      AND private.native_entry_reversed_lines(NEW.tenant_id, v_original.id)
        = NEW.content::JSONB -> 'lines'
    ) IS NOT TRUE THEN
      RAISE EXCEPTION 'accounting_entry_not_an_exact_reversal'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;

REVOKE ALL ON FUNCTION private.accounting_entry_complete()
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_entry_complete()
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
  SELECT pg_catalog.count(*) = NEW.gift_count
         AND pg_catalog.max(g.ordinal) = NEW.gift_count
         AND pg_catalog.sum(i.amount) = NEW.amount
         AND pg_catalog.bool_and(
           (i.legal_entity_id, i.currency, i.posted_gift_id)
             = (NEW.legal_entity_id, NEW.currency, g.posted_gift_id)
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
           a.number AS account_number, a.name AS account_name, f.name AS fund_name
      FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
        ordinal INTEGER, account_id UUID, account_role TEXT, debit_amount BIGINT,
        credit_amount BIGINT, fund_id UUID, missionary_id UUID, donor_restriction TEXT,
        expense_function TEXT, activity_region TEXT)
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
GRANT EXECUTE ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB)
  TO tenant_guard;

COMMENT ON FUNCTION private.accounting_line_terms(JSONB) IS
  'The set of donor terms a posted gift line belongs to: the digest of the words the donor was shown, no_words_saved, or NULL when nobody can say from the line alone. With missionary: in front when the donor gave toward a missionary. The words are NULL once they were taken off the line (AL-3702).';

COMMENT ON FUNCTION private.native_entry_shown(private.accounting_entries, JSONB) IS
  'Lines of an entry with the present number and name of each account and the name of each Fund, and the totals of each Fund. An account or a Fund that is not of the books of the entry has no number and no name. A line given toward a missionary says so and never which one (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.create_accounting_release(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_posted_gift_ids UUID[],
  p_review_sha256 TEXT,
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
  v_ids UUID[];
  v_release private.accounting_releases;
  v_release_id UUID;
  v_periods DATE[];
  v_candidate RECORD;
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

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  SELECT pg_catalog.array_agg(DISTINCT u.id ORDER BY u.id) INTO v_ids
    FROM pg_catalog.unnest(p_posted_gift_ids) AS u(id);

  IF p_command_id IS NULL
     OR p_correlation_id IS NULL
     OR (p_review_sha256 ~ '^[0-9a-f]{64}$') IS NOT TRUE
     OR v_ids IS NULL
     OR pg_catalog.array_position(v_ids, NULL) IS NOT NULL
     OR pg_catalog.cardinality(v_ids) <> pg_catalog.cardinality(p_posted_gift_ids) THEN
    RAISE EXCEPTION 'accounting_release_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_reason := CASE WHEN p_reason ~ '[^[:space:]]'
    THEN pg_catalog.btrim(pg_catalog.regexp_replace(
      p_reason, '[[:space:][:cntrl:]]+', ' ', 'g')) END;
  v_problem := CASE
    WHEN v_reason IS NULL THEN 'reason_missing'
    WHEN pg_catalog.char_length(v_reason) > 500 THEN 'reason_too_long'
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
        AND v_ids = (
          SELECT pg_catalog.array_agg(g.posted_gift_id ORDER BY g.posted_gift_id)
            FROM private.accounting_release_gifts AS g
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

  PERFORM private.accounting_source_admission(
    v_ctx.tenant_id, v_entity, 'posted_contributions', 1, 'posted_contribution');
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('accounting_books:' || v_ctx.tenant_id::TEXT, 0)
  );

  SELECT * INTO v_candidate
    FROM private.accounting_release_candidate(
      v_ctx.tenant_id, v_entity, v_ctx, v_periods[1], v_ids);

  IF v_candidate.blocks <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'blocked', 'reason', v_candidate.blocks -> 0 -> 'reason');
  ELSIF v_candidate.content_sha256 IS DISTINCT FROM p_review_sha256
        OR pg_catalog.jsonb_array_length(v_candidate.gifts) <> pg_catalog.cardinality(v_ids)
        OR EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(v_candidate.gifts) AS g(gift)
           WHERE g.gift ->> 'state' <> 'in') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  BEGIN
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

    INSERT INTO private.accounting_releases (
      id, tenant_id, legal_entity_id, sequence, destination, native_preparation, source_family,
      period_start, currency, gift_count, amount, policy_version, mapping_version,
      review_content, review_sha256, mapping_coverage_content, mapping_coverage_sha256,
      reason, released_by, released_by_assignment_id, command_id
    )
    SELECT v_release_id, v_ctx.tenant_id, v_entity,
           COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                      WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity), 0) + 1,
           'core_ledger', v_candidate.native_preparation, 'posted_contributions', v_periods[1],
           c.content ->> 'currency', (c.content #>> '{totals,gifts}')::INTEGER,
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

    FOR v_posting IN
      SELECT i.id, i.posted_gift_id, i.accounting_date, (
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
          p_command_id::TEXT || ':entry:' || v_posting.posted_gift_id::TEXT)::UUID,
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
      'gift_count', v_release.gift_count,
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

REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_entry(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_entry_id UUID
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
  v_entry private.accounting_entries;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT e.tenant_id, e.id, e.legal_entity_id, e.native_preparation, e.origin, e.entry_kind,
         e.entry_date, e.amount, e.reason, e.reference, e.correction, e.corrects_entry_id,
         e.posting_intent_id, e.content_sha256, e.posted_at, e.posted_by
    INTO v_entry.tenant_id, v_entry.id, v_entry.legal_entity_id, v_entry.native_preparation,
         v_entry.origin, v_entry.entry_kind, v_entry.entry_date, v_entry.amount, v_entry.reason,
         v_entry.reference, v_entry.correction, v_entry.corrects_entry_id,
         v_entry.posting_intent_id, v_entry.content_sha256, v_entry.posted_at, v_entry.posted_by
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = v_ctx.tenant_id
     AND e.legal_entity_id = v_entity
     AND e.id = p_entry_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'entry_unknown');
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'entry_id', v_entry.id,
    'entry_date', v_entry.entry_date,
    'entry_kind', v_entry.entry_kind,
    'origin', v_entry.origin,
    'amount', v_entry.amount,
    'reason', v_entry.reason,
    'reference', v_entry.reference,
    'correction', v_entry.correction,
    'corrects_entry_id', v_entry.corrects_entry_id,
    'corrected_by', (
      SELECT pg_catalog.jsonb_build_object('entry_id', n.id, 'correction', n.correction)
        FROM private.accounting_entries AS n
       WHERE n.tenant_id = v_ctx.tenant_id AND n.corrects_entry_id = v_entry.id
    ),
    'source', private.native_entry_source(v_ctx.tenant_id, v_entry.posting_intent_id),
    'content_sha256', v_entry.content_sha256,
    'posted_at', v_entry.posted_at,
    'posted_by_name', NULLIF(
      private.profile_display_name(v_entry.posted_by), v_entry.posted_by::TEXT)
  ) || private.native_entry_shown(v_entry, (
    SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l))
      FROM private.accounting_entry_lines AS l
     WHERE l.tenant_id = v_ctx.tenant_id AND l.entry_id = v_entry.id
  ));
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_entry(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_entry(UUID, UUID, UUID)
  TO authenticated;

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

  IF (p_origin IN ('by_hand', 'opening', 'source_fact')) IS FALSE THEN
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
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_entries(UUID, UUID, DATE, UUID, UUID, UUID, TEXT)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_donor_terms(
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
  v_from DATE;
  v_sets JSONB;
  v_other JSONB;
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

  SELECT b.opening_date
    INTO v_from
    FROM private.accounting_mapping_books(v_ctx.tenant_id, v_entity) AS b
   WHERE b.needed;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fund_id', l.fund_id,
             'fund_name', l.fund_name,
             'fund_state', l.fund_state,
             'terms_key', l.terms_key,
             'toward_missionaries', pg_catalog.starts_with(l.terms_key, 'missionary:'),
             'words', l.words,
             'words_state', CASE WHEN l.terms_key ~ '^(missionary:)?no_words_saved$' THEN 'none_saved'
                                 WHEN l.words IS NULL THEN 'removed'
                                 ELSE 'shown' END,
             'waiting', l.waiting,
             'decisions', l.decisions)
           ORDER BY l.decisions <> '[]'::JSONB, pg_catalog.lower(l.fund_name) NULLS LAST,
                    l.fund_id, pg_catalog.starts_with(l.terms_key, 'missionary:'),
                    l.terms_key ~ 'no_words_saved$', l.terms_key)
             FILTER (WHERE l.terms_key IS NOT NULL), '[]'::JSONB),
         COALESCE((pg_catalog.jsonb_agg(l.waiting)
             FILTER (WHERE l.terms_key IS NULL)) -> 0, '[]'::JSONB)
    INTO v_sets, v_other
    FROM (
      SELECT s.fund_id, s.terms_key, s.words, s.waiting,
             CASE WHEN f.missionary_id IS NULL THEN f.name END AS fund_name,
             CASE WHEN f.missionary_id IS NOT NULL THEN 'missionary'
                  WHEN f.is_active IS TRUE THEN 'open'
                  ELSE 'closed' END AS fund_state,
             (SELECT COALESCE(pg_catalog.jsonb_agg(
                       pg_catalog.jsonb_build_object(
                         'version', d.version,
                         'donor_restriction', d.donor_restriction,
                         'support_condition', d.support_condition,
                         'held_as', d.held_as,
                         'reason', CASE WHEN f.missionary_id IS NULL THEN d.reason END,
                         'decided_at', d.decided_at,
                         'decided_by_name', NULLIF(
                           private.profile_display_name(d.decided_by), d.decided_by::TEXT))
                       ORDER BY d.version DESC), '[]'::JSONB)
                FROM private.accounting_terms_decisions AS d
               WHERE d.tenant_id = v_ctx.tenant_id
                 AND d.legal_entity_id = v_entity
                 AND d.fund_id = s.fund_id
                 AND d.terms_key = s.terms_key) AS decisions
        FROM private.accounting_terms_sets(v_ctx.tenant_id, v_entity, v_from) AS s
        LEFT JOIN public.funds AS f
          ON f.tenant_id = v_ctx.tenant_id AND f.id = s.fund_id
    ) AS l;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'waiting_since', v_from,
    'sets', v_sets,
    'other_waiting', v_other
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_donor_terms(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_donor_terms(UUID, UUID)
  TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.decide_accounting_donor_terms(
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
     AND v_held.held_as = p_held_as THEN 'nothing_changed'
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
    decided_at, decided_by, decided_by_assignment_id, command_id
  )
  VALUES (
    v_ctx.tenant_id, v_entity, p_fund_id, p_terms_key, v_version + 1, v_version,
    v_line.line_id, p_donor_restriction, p_support_condition, p_held_as, v_reason,
    v_now, v_ctx.actor_id, v_ctx.assignment_id, p_command_id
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

REVOKE ALL ON FUNCTION tenant_guard.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_accounting_donor_terms(UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
