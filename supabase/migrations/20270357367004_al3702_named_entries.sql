-- LOCK-REVIEWED: issue=AL-3702 One new empty table references entries, gift lines and files by key.
-- AL-3702: an entry that names its gift.
-- 1. Say beside an entry by hand which gift each of its lines is about: a condition that was
--    met, money for others that was passed on, a gift in kind, gifts from another system.
--    The entry and its text stay as they are, so every older entry proves as before.
-- 2. Core builds the lines. A move never exceeds what the gift still has in its liability,
--    keeps its Fund, terms and support assignment, and a refund finds it afterwards.
-- 3. A gift from another system, dated after the opening, keeps its month from closing for
--    good until an entry names it. It is booked as Giving would have booked it: the terms of
--    its Fund say whether it is income, a liability or a gift in kind.
-- 4. Finance can decide the terms of a Fund for gifts without saved words before the first
--    such gift. So a Fund can get its first restriction from a gift in kind or an opening gift.
--
-- Locks. Brief key locks for the new foreign keys, a short lock on the small table of decided
-- terms, and catalog locks for the functions.
-- Recovery. A failure rolls back the whole file. After commit a second run stops at
-- CREATE TABLE private.accounting_entry_subjects with SQLSTATE 42P07. Check with
-- SELECT to_regclass('private.accounting_entry_subjects') IS NOT NULL;
-- Down: rollback_20270357367004_al3702_named_entries.sql, before the first named entry.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE TABLE private.accounting_entry_subjects (
  tenant_id UUID NOT NULL REFERENCES public.tenants(id) ON DELETE RESTRICT,
  entry_id UUID NOT NULL,
  ordinal INTEGER NOT NULL,
  legal_entity_id UUID NOT NULL,
  currency TEXT NOT NULL DEFAULT 'usd',
  act TEXT NOT NULL,
  gift_id UUID,
  posted_gift_line_id UUID,
  opening_line INTEGER,
  in_kind BOOLEAN NOT NULL DEFAULT FALSE,
  terms_key TEXT,
  terms_version BIGINT,
  given TEXT,
  valued TEXT,
  file_kind TEXT NOT NULL DEFAULT 'opening_evidence',
  file_id UUID,
  content TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  CONSTRAINT accounting_entry_subjects_pkey PRIMARY KEY (tenant_id, entry_id, ordinal),
  CONSTRAINT accounting_entry_subjects_line_fk
    FOREIGN KEY (tenant_id, entry_id, ordinal)
    REFERENCES private.accounting_entry_lines (tenant_id, entry_id, ordinal) ON DELETE RESTRICT,
  -- Only a line of a posted gift is checked here. An opening names a gift or its donation.
  CONSTRAINT accounting_entry_subjects_gift_line_fk
    FOREIGN KEY (tenant_id, posted_gift_line_id, gift_id, legal_entity_id, currency)
    REFERENCES public.posted_gift_lines (tenant_id, id, posted_gift_id, legal_entity_id, currency)
    ON DELETE RESTRICT,
  CONSTRAINT accounting_entry_subjects_file_fk
    FOREIGN KEY (tenant_id, file_kind, file_id)
    REFERENCES private.stored_files (tenant_id, kind, id) ON DELETE RESTRICT,
  CONSTRAINT accounting_entry_subjects_currency_check CHECK (currency = 'usd'),
  CONSTRAINT accounting_entry_subjects_file_kind_check CHECK (file_kind = 'opening_evidence'),
  CONSTRAINT accounting_entry_subjects_names_check CHECK (
    CASE act
      WHEN 'gift_in_kind' THEN
        pg_catalog.num_nonnulls(gift_id, posted_gift_line_id, opening_line) = 0
        AND pg_catalog.num_nonnulls(given, valued) = 2
      WHEN 'gift_from_history' THEN
        pg_catalog.num_nonnulls(gift_id, posted_gift_line_id) = 2
        AND pg_catalog.num_nonnulls(opening_line, given, valued) = 0
      WHEN 'condition_met' THEN
        pg_catalog.num_nonnulls(posted_gift_line_id, opening_line) = 1
        AND (posted_gift_line_id IS NULL OR gift_id IS NOT NULL)
        AND pg_catalog.num_nonnulls(given, valued) = 0
      WHEN 'agent_money_passed_on' THEN
        pg_catalog.num_nonnulls(posted_gift_line_id, opening_line) = 1
        AND (posted_gift_line_id IS NULL OR gift_id IS NOT NULL)
        AND pg_catalog.num_nonnulls(given, valued) = 0
      ELSE FALSE
    END
    -- A gift that no release books keeps here which decision about its terms it was booked under.
    AND pg_catalog.num_nonnulls(terms_key, terms_version)
      = CASE act WHEN 'gift_from_history' THEN 2 ELSE 0 END),
  -- Goods, not money. The opening holds amounts and says nothing about goods.
  CONSTRAINT accounting_entry_subjects_in_kind_check CHECK (
    CASE WHEN act = 'gift_in_kind' THEN in_kind
         ELSE NOT in_kind OR posted_gift_line_id IS NOT NULL END)
);
CREATE INDEX accounting_entry_subjects_gift_idx
  ON private.accounting_entry_subjects (tenant_id, gift_id) WHERE gift_id IS NOT NULL;
CREATE INDEX accounting_entry_subjects_gift_line_idx
  ON private.accounting_entry_subjects (tenant_id, posted_gift_line_id)
  WHERE posted_gift_line_id IS NOT NULL;
CREATE INDEX accounting_entry_subjects_opening_idx
  ON private.accounting_entry_subjects (tenant_id, legal_entity_id, opening_line)
  WHERE opening_line IS NOT NULL;
CREATE INDEX accounting_entry_subjects_file_idx
  ON private.accounting_entry_subjects (tenant_id, file_kind, file_id) WHERE file_id IS NOT NULL;
COMMENT ON TABLE private.accounting_entry_subjects IS
  'What each line of an entry by hand is about: a gift line, a liability of the opening, or a gift in kind on its own evidence. Never says toward whom a gift was (AL-3702).';

ALTER TABLE private.accounting_entry_subjects ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_entry_subjects FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_entry_subjects FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_entry_subjects TO tenant_guard;
CREATE POLICY tenant_guard_isolation ON private.accounting_entry_subjects
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));
CREATE TRIGGER accounting_entry_subjects_no_mutate BEFORE UPDATE OR DELETE ON private.accounting_entry_subjects
  FOR EACH ROW EXECUTE FUNCTION private.refuse_posted_fact_mutation();
CREATE TRIGGER accounting_entry_subjects_no_truncate BEFORE TRUNCATE ON private.accounting_entry_subjects
  FOR EACH STATEMENT EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_entry_subjects
  ENABLE ALWAYS TRIGGER accounting_entry_subjects_no_mutate,
  ENABLE ALWAYS TRIGGER accounting_entry_subjects_no_truncate;

-- Finance can say what a gift to a Fund without saved words means before the first one comes.
ALTER TABLE private.accounting_terms_decisions
  ALTER COLUMN read_from_line_id DROP NOT NULL,
  ADD CONSTRAINT accounting_terms_decisions_read_check
    CHECK (read_from_line_id IS NOT NULL OR terms_key = 'no_words_saved');

CREATE FUNCTION private.accounting_subject_roles()
RETURNS TEXT[] LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT ARRAY['conditional_gift_liability', 'agent_gift_liability', 'contribution_income',
               'gift_in_kind_income'];
$$;
REVOKE ALL ON FUNCTION private.accounting_subject_roles() FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_subject_roles() TO tenant_guard;
COMMENT ON FUNCTION private.accounting_subject_roles() IS
  'The accounts an entry by hand reaches only with a line that says which gift it is about (AL-3702).';

CREATE FUNCTION private.accounting_subject_content(p_subject private.accounting_entry_subjects)
RETURNS TEXT LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  SELECT pg_catalog.jsonb_build_object(
    'format', 'entry_subject.v1',
    'tenant_id', (p_subject).tenant_id,
    'entry_id', (p_subject).entry_id,
    'ordinal', (p_subject).ordinal,
    'legal_entity_id', (p_subject).legal_entity_id,
    'act', (p_subject).act,
    'gift_id', (p_subject).gift_id,
    'posted_gift_line_id', (p_subject).posted_gift_line_id,
    'opening_line', (p_subject).opening_line,
    'in_kind', (p_subject).in_kind,
    'terms_key', (p_subject).terms_key,
    'terms_version', (p_subject).terms_version,
    'given', (p_subject).given,
    'valued', (p_subject).valued,
    'file_id', (p_subject).file_id)::TEXT;
$$;
REVOKE ALL ON FUNCTION private.accounting_subject_content(private.accounting_entry_subjects) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_subject_content(private.accounting_entry_subjects) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_subject_content(private.accounting_entry_subjects) IS
  'The one text of what a line is about, which its digest proves (AL-3702).';

CREATE FUNCTION private.accounting_subjects_digest(p_tenant_id UUID, p_entry_id UUID)
RETURNS TEXT LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
           pg_catalog.string_agg(s.content_sha256, ' ' ORDER BY s.ordinal), 'UTF8')), 'hex')
    FROM private.accounting_entry_subjects AS s
   WHERE s.tenant_id = p_tenant_id AND s.entry_id = p_entry_id;
$$;
REVOKE ALL ON FUNCTION private.accounting_subjects_digest(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_subjects_digest(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_subjects_digest(UUID, UUID) IS
  'One digest over what all lines of an entry are about. The audit row keeps it (AL-3702).';

CREATE FUNCTION private.accounting_opening_standing(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_opening_lines INTEGER[])
RETURNS TABLE (
  opening_line INTEGER, account_role TEXT, fund_id UUID, missionary_id UUID, gift_id UUID,
  gift_reference TEXT, posted_gift_id UUID, gift_date DATE, stands_since DATE, amount BIGINT)
LANGUAGE sql STABLE SET search_path = '' SET jit = off AS $$
  -- The opening names no worker, and its own day is checked for every entry.
  SELECT o.line, o.account_role, o.fund_id, NULL::UUID, o.gift_id, o.gift_reference, g.id,
         g.gift_date, NULL::DATE,
         CASE WHEN g.id IS NULL THEN
           -- Nothing in Giving can reduce it, so only entries that name this line do.
           -o.balance + COALESCE((
             SELECT pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount))
               FROM private.accounting_entry_subjects AS s
               JOIN private.accounting_entry_lines AS l
                 ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
              WHERE s.tenant_id = p_tenant_id
                AND s.legal_entity_id = p_legal_entity_id
                AND s.opening_line = o.line
                AND l.account_role = o.account_role), 0)::BIGINT
         ELSE COALESCE((
           SELECT pg_catalog.sum(t.amount)::BIGINT
             FROM private.accounting_gift_standing(p_tenant_id, g.id, '[]') AS t
            WHERE t.account_role = o.account_role AND t.fund_id = o.fund_id), 0) END
    FROM private.accounting_native_preparations AS p
   CROSS JOIN LATERAL private.native_package_lines(p.content::JSONB -> 'answers') AS o
    LEFT JOIN LATERAL (
      SELECT q.id, q.gift_date FROM public.posted_gifts AS q
       WHERE q.tenant_id = p_tenant_id AND q.legal_entity_id = p_legal_entity_id
         AND q.id = o.gift_id
      UNION
      SELECT q.id, q.gift_date FROM public.posted_gifts AS q
       WHERE q.tenant_id = p_tenant_id AND q.legal_entity_id = p_legal_entity_id
         AND q.donation_id = o.gift_id
    ) AS g ON o.gift_id IS NOT NULL
   WHERE p.tenant_id = p_tenant_id
     AND p.legal_entity_id = p_legal_entity_id
     AND p.preparation = p_native_preparation
     AND o.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
     AND o.balance <> 0
     AND (p_opening_lines IS NULL OR o.line = ANY (p_opening_lines));
$$;
REVOKE ALL ON FUNCTION private.accounting_opening_standing(UUID, UUID, BIGINT, INTEGER[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_opening_standing(UUID, UUID, BIGINT, INTEGER[]) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_opening_standing(UUID, UUID, BIGINT, INTEGER[]) IS
  'What each gift liability of the opening still holds after refunds, disputes and entries that name it (AL-3702).';

CREATE FUNCTION private.accounting_posted_terms(
  p_tenant_id UUID, p_legal_entity_id UUID, p_posted_gift_id UUID, p_posted_at TIMESTAMPTZ)
RETURNS TABLE (
  posted_gift_line_id UUID, booked_on DATE, native_preparation BIGINT, fund_id UUID,
  missionary_id UUID, donor_restriction TEXT, restriction_key TEXT, in_kind BOOLEAN,
  held_account_id UUID)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT c.posted_gift_line_id, e.entry_date, e.native_preparation, l.fund_id, l.missionary_id,
         d.donor_restriction,
         CASE WHEN d.donor_restriction = 'with_donor_restrictions' THEN d.terms_key END, FALSE
         , NULL::UUID
    FROM private.accounting_posting_intents AS i
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
     AND e.legal_entity_id = i.legal_entity_id
    JOIN private.accounting_coverage_units AS c
      ON c.tenant_id = i.tenant_id AND c.posting_intent_id = i.id
     AND c.posted_gift_line_id IS NOT NULL
    JOIN private.accounting_entry_lines AS l
      ON l.tenant_id = e.tenant_id AND l.entry_id = e.id AND l.ordinal = c.covered_by_ordinal
    LEFT JOIN LATERAL pg_catalog.jsonb_to_recordset(
           i.intent_content::JSONB #> '{eligibility,lines}') AS t(
             posted_gift_line_id UUID, terms_key TEXT, terms_version BIGINT)
      ON t.posted_gift_line_id = c.posted_gift_line_id
    -- The version the gift was posted under. A later decision does not move this gift.
    LEFT JOIN private.accounting_terms_decisions AS d
      ON d.tenant_id = i.tenant_id
     AND d.legal_entity_id = i.legal_entity_id
     AND d.fund_id = l.fund_id
     AND d.terms_key = t.terms_key
     AND d.version = t.terms_version
   WHERE i.tenant_id = p_tenant_id
     AND i.legal_entity_id = p_legal_entity_id
     AND i.posted_gift_id = p_posted_gift_id
     AND i.source_event = 'gift_posted'
  UNION ALL
  SELECT s.posted_gift_line_id, e.entry_date, e.native_preparation, l.fund_id, l.missionary_id,
         d.donor_restriction,
         CASE WHEN d.donor_restriction = 'with_donor_restrictions' THEN d.terms_key END, s.in_kind,
         CASE WHEN s.in_kind AND l.account_role = 'agent_gift_liability' THEN (
           SELECT (pg_catalog.array_agg(a.account_id))[1] FROM private.accounting_entry_lines AS a
            WHERE a.tenant_id = s.tenant_id AND a.entry_id = s.entry_id
              AND a.fund_id = l.fund_id AND a.debit_amount IS NOT NULL
              AND a.account_role IN ('other_asset', 'property_and_equipment')
           HAVING pg_catalog.count(DISTINCT a.account_id) = 1
         ) END
    FROM private.accounting_entry_subjects AS s
    JOIN private.accounting_entries AS e
      ON e.tenant_id = s.tenant_id AND e.id = s.entry_id AND e.correction IS NULL
    JOIN private.accounting_entry_lines AS l
      ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
    LEFT JOIN private.accounting_terms_decisions AS d
      ON d.tenant_id = s.tenant_id
     AND d.legal_entity_id = s.legal_entity_id
     AND d.fund_id = l.fund_id
     AND d.terms_key = s.terms_key
     AND d.version = s.terms_version
   WHERE s.tenant_id = p_tenant_id
     AND s.legal_entity_id = p_legal_entity_id
     AND s.gift_id = p_posted_gift_id
     AND s.act = 'gift_from_history'
     AND (p_posted_at IS NULL OR e.posted_at <= p_posted_at)
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_entries AS u
        WHERE u.tenant_id = e.tenant_id AND u.corrects_entry_id = e.id
          AND (p_posted_at IS NULL OR u.posted_at <= p_posted_at));
$$;
REVOKE ALL ON FUNCTION private.accounting_posted_terms(UUID, UUID, UUID, TIMESTAMPTZ) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_posted_terms(UUID, UUID, UUID, TIMESTAMPTZ) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_posted_terms(UUID, UUID, UUID, TIMESTAMPTZ) IS
  'Each line of a gift in the entry that booked it, Giving''s own or one by hand, with the donor terms it was posted under. p_posted_at asks what an entry of that moment found, NULL what stands today (AL-3702).';

CREATE FUNCTION private.accounting_gift_parts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_gift_ids UUID[],
  p_opening_lines INTEGER[], p_opening BOOLEAN)
RETURNS TABLE (
  posted_gift_line_id UUID, opening_line INTEGER, gift_id UUID, gift_reference TEXT,
  posted_gift_id UUID, gift_date DATE, booked_on DATE, account_role TEXT, fund_id UUID,
  missionary_id UUID, amount BIGINT, terms_known BOOLEAN, donor_restriction TEXT,
  restriction_key TEXT, in_kind BOOLEAN, held_account_id UUID)
LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT s.posted_gift_line_id, NULL::INTEGER, g.id, NULL::TEXT, g.id, g.gift_date,
         t.booked_on, s.account_role, s.fund_id, s.missionary_id, s.amount,
         t.donor_restriction IS NOT NULL, t.donor_restriction, t.restriction_key, t.in_kind,
         t.held_account_id
    FROM public.posted_gifts AS g
   CROSS JOIN LATERAL private.accounting_gift_standing(p_tenant_id, g.id, '[]') AS s
    JOIN LATERAL private.accounting_posted_terms(
           p_tenant_id, p_legal_entity_id, g.id, NULL) AS t
      ON t.posted_gift_line_id = s.posted_gift_line_id
     AND t.fund_id = s.fund_id
     AND t.missionary_id IS NOT DISTINCT FROM s.missionary_id
     AND t.native_preparation = p_native_preparation
   WHERE g.tenant_id = p_tenant_id
     AND g.legal_entity_id = p_legal_entity_id
     AND g.id = ANY (p_gift_ids)
     AND s.stands_as = 'liability'
  UNION ALL
  SELECT NULL, o.opening_line, o.gift_id, o.gift_reference, o.posted_gift_id, o.gift_date,
         o.stands_since, o.account_role, o.fund_id, o.missionary_id, o.amount,
         o.account_role = 'agent_gift_liability' OR COALESCE(t.known, FALSE),
         CASE WHEN t.known THEN t.donor_restriction END,
         CASE WHEN t.known AND t.donor_restriction = 'with_donor_restrictions'
           THEN t.terms_key END, FALSE, NULL::UUID
    FROM private.accounting_opening_standing(
           p_tenant_id, p_legal_entity_id, p_native_preparation, p_opening_lines) AS o
    -- The opening holds the amount. Whose words the donor gave, only the gift itself says.
    LEFT JOIN LATERAL (
      SELECT pg_catalog.count(DISTINCT pg_catalog.jsonb_build_array(
               n.donor_restriction, n.terms_key)) = 1
               AND pg_catalog.bool_and(n.donor_restriction IS NOT NULL) AS known,
             pg_catalog.min(n.donor_restriction) AS donor_restriction,
             pg_catalog.min(n.terms_key) AS terms_key
        FROM private.accounting_gift_kind(p_tenant_id, o.posted_gift_id) AS k
       CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(k.lines) AS n(
               fund_id UUID, is_fee_cover BOOLEAN, support_condition TEXT,
               donor_restriction TEXT, terms_key TEXT)
       WHERE n.fund_id = o.fund_id
         AND NOT n.is_fee_cover
         AND n.support_condition = 'conditional'
    ) AS t ON o.posted_gift_id IS NOT NULL AND o.account_role = 'conditional_gift_liability'
   WHERE p_opening;
$$;
REVOKE ALL ON FUNCTION private.accounting_gift_parts(UUID, UUID, BIGINT, UUID[], INTEGER[], BOOLEAN) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gift_parts(UUID, UUID, BIGINT, UUID[], INTEGER[], BOOLEAN) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_gift_parts(UUID, UUID, BIGINT, UUID[], INTEGER[], BOOLEAN) IS
  'What gifts still hold in a liability, with the Fund, terms and support assignment that a move keeps (AL-3702).';

CREATE FUNCTION private.accounting_named_restriction_known(
  p_tenant_id UUID, p_legal_entity_id UUID, p_opening_date DATE, p_approved_at TIMESTAMPTZ,
  p_posted_gift_id UUID, p_turns JSONB, p_refund_id UUID, p_gift_lines JSONB)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH taken AS (
    SELECT t.turn ->> 'refund_id' = p_refund_id::TEXT AS is_this, p.part,
           p.part #>> '{moves_to,free}' = 'false' AS moves,
           -- What came back makes room for the next one.
           CASE WHEN f.event IN ('refund_returned', 'dispute_won_after_loss') THEN -1 ELSE 1 END
             * (p.part ->> 'amount')::BIGINT AS amount
      FROM pg_catalog.jsonb_array_elements(p_turns) AS t(turn)
      LEFT JOIN private.accounting_refund_facts(
             p_tenant_id, p_legal_entity_id, p_opening_date, p_approved_at, NULL, NULL,
             p_posted_gift_id) AS f ON f.refund_id = (t.turn ->> 'refund_id')::UUID
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(t.turn -> 'parts') AS p(part)
     WHERE (t.turn ->> 'turn')::INTEGER <= (
             SELECT (n.turn ->> 'turn')::INTEGER
               FROM pg_catalog.jsonb_array_elements(p_turns) AS n(turn)
              WHERE n.turn ->> 'refund_id' = p_refund_id::TEXT)
       AND (p.part ->> 'donor_restriction' = 'with_donor_restrictions'
            OR p.part #>> '{moves_to,free}' = 'false')
  ), fund AS (
    SELECT (t.part ->> 'fund_id')::UUID AS fund_id,
           pg_catalog.sum(t.amount) AS amount,
           pg_catalog.bool_or(t.moves) AS moves,
           pg_catalog.array_agg(DISTINCT g.line ->> 'terms_key') AS terms_keys
      FROM taken AS t
      LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS g(line)
        ON g.line -> 'posted_gift_line_id' = t.part -> 'posted_gift_line_id'
     GROUP BY 1
    HAVING pg_catalog.bool_or(t.is_this)
  )
  SELECT COALESCE(pg_catalog.bool_and((
           f.moves IS NOT TRUE
           -- What a refund takes beyond that is in the net assets of the opening.
           AND f.amount <= (
             SELECT pg_catalog.sum(s.amount)
               FROM private.accounting_gift_standing(p_tenant_id, p_posted_gift_id, '[]') AS s
              WHERE s.stands_as = 'revenue'
                AND s.donor_restriction = 'with_donor_restrictions'
                AND s.fund_id = f.fund_id)
           -- One restriction for all its income in this Fund, and the same that the gift's own
           -- terms name today. Beside other income, only Finance can say which one a refund takes.
           AND f.terms_keys = ARRAY(
             SELECT l.restriction_key
               FROM public.posted_gifts AS g
               JOIN private.accounting_entry_subjects AS s
                 ON s.tenant_id = g.tenant_id
                AND s.gift_id IN (g.id, g.donation_id)
                AND s.act = 'condition_met'
               JOIN private.accounting_entry_lines AS l
                 ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
              WHERE g.tenant_id = p_tenant_id
                AND g.id = p_posted_gift_id
                AND l.account_role = 'contribution_income'
                AND l.fund_id = f.fund_id
              GROUP BY 1
             HAVING pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) > 0
              ORDER BY 1)
         ) IS TRUE), FALSE)
    FROM fund AS f;
$$;
REVOKE ALL ON FUNCTION private.accounting_named_restriction_known(UUID, UUID, DATE, TIMESTAMPTZ, UUID, JSONB, UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_named_restriction_known(UUID, UUID, DATE, TIMESTAMPTZ, UUID, JSONB, UUID, JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_named_restriction_known(UUID, UUID, DATE, TIMESTAMPTZ, UUID, JSONB, UUID, JSONB) IS
  'Whether an entry by hand says which restriction holds the income of an opening gift that a refund takes (AL-3702).';

CREATE FUNCTION private.accounting_history_gifts(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_gift_ids UUID[],
  p_before DATE)
RETURNS TABLE (
  posted_gift_id UUID, gift_date DATE, amount BIGINT, state TEXT, entry_id UUID, lines JSONB)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = '' SET jit = off AS $$
#variable_conflict use_column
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

  RETURN QUERY
  WITH picked AS MATERIALIZED (
    SELECT g.id, g.gift_date, g.currency, g.recorded_outside_asym AS outside,
           g.payment_account_binding_id
      FROM public.posted_gifts AS g
     WHERE p_gift_ids IS NULL
       AND g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.recorded_outside_asym
       AND g.gift_date >= v_opening
       AND g.gift_date < p_before
    UNION ALL
    SELECT g.id, g.gift_date, g.currency, g.recorded_outside_asym, g.payment_account_binding_id
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.id = ANY (p_gift_ids)
  ), gift AS MATERIALIZED (
    -- What was written off or only a test is no gift for the books, as for Giving's own.
    SELECT p.id, p.gift_date, p.currency, p.outside,
           EXISTS (
             SELECT 1 FROM public.posted_gift_entries AS e
              WHERE e.tenant_id = p_tenant_id
                AND e.posted_gift_id = p.id
                AND e.entry_kind = 'write_off')
             OR EXISTS (
               SELECT 1 FROM public.payment_account_bindings AS b
                WHERE b.tenant_id = p_tenant_id
                  AND b.id = p.payment_account_binding_id
                  AND b.livemode IS FALSE
                  AND ((SELECT private.accounting_environment())
                         IN ('disposable', 'shared')) IS NOT TRUE) AS left_out
      FROM picked AS p
  ), today AS MATERIALIZED (
    SELECT g.id AS gift_id, c.posted_gift_line_id AS line_id, c.line_number, c.fund_id,
           COALESCE(c.missionary_id, f.missionary_id) AS missionary_id,
           c.effective_amount_cents AS cents
      FROM gift AS g
     CROSS JOIN LATERAL (
       SELECT v.posted_gift_line_id, v.line_number, v.fund_id, v.missionary_id,
              v.effective_amount_cents
         FROM private.posted_gift_current_lines AS v
        WHERE v.tenant_id = p_tenant_id AND v.posted_gift_id = g.id
       OFFSET 0
     ) AS c
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id AND f.id = c.fund_id
     WHERE g.outside AND c.effective_amount_cents > 0
  ), worker AS MATERIALIZED (
    SELECT w.missionary_id, private.accounting_program_fund(
             p_tenant_id, p_legal_entity_id, w.missionary_id, NULL) AS fund_id
      FROM (SELECT DISTINCT t.missionary_id FROM today AS t WHERE t.missionary_id IS NOT NULL) AS w
  ), placed AS MATERIALIZED (
    -- The import kept no words of the donor, so these are the terms Giving would ask for.
    SELECT t.gift_id, t.line_id, t.line_number, t.missionary_id, t.cents,
           CASE WHEN t.missionary_id IS NULL THEN t.fund_id ELSE w.fund_id END AS fund_id,
           CASE WHEN t.missionary_id IS NULL THEN '' ELSE 'missionary:' END
             || 'no_words_saved' AS terms_key
      FROM today AS t
      LEFT JOIN worker AS w ON w.missionary_id = t.missionary_id
  ), terms AS MATERIALIZED (
    SELECT n.fund_id, n.terms_key, d.version, c.account_role,
           NULLIF(c.donor_restriction, 'not_applicable') AS donor_restriction
      FROM (SELECT DISTINCT p.fund_id, p.terms_key FROM placed AS p) AS n
     CROSS JOIN LATERAL (
       SELECT v.version, v.donor_restriction, v.support_condition, v.held_as
         FROM private.accounting_terms_decisions AS v
        WHERE v.tenant_id = p_tenant_id
          AND v.legal_entity_id = p_legal_entity_id
          AND v.fund_id = n.fund_id
          AND v.terms_key = n.terms_key
        ORDER BY v.version DESC
        LIMIT 1
     ) AS d
     CROSS JOIN LATERAL private.accounting_gift_line_credit(
       FALSE, d.donor_restriction, d.support_condition, d.held_as) AS c
  ), fund AS MATERIALIZED (
    SELECT DISTINCT t.fund_id FROM today AS t
  ), goods AS MATERIALIZED (
    -- One Fund for gifts in kind makes the whole gift one, as in Giving.
    SELECT DISTINCT t.gift_id
      FROM fund AS f
      JOIN today AS t ON t.fund_id IS NOT DISTINCT FROM f.fund_id
     WHERE private.deductibility_in_force(p_tenant_id, p_legal_entity_id, f.fund_id)
             #>> '{answer,deductibility_policy}' = 'in_kind'
  ), held AS MATERIALIZED (
    SELECT s.gift_id, s.posted_gift_line_id AS line_id, l.fund_id, l.missionary_id,
           pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount))::BIGINT AS cents
      FROM gift AS g
      JOIN private.accounting_entry_subjects AS s
        ON s.tenant_id = p_tenant_id AND s.gift_id = g.id AND s.act = 'gift_from_history'
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
     GROUP BY s.gift_id, s.posted_gift_line_id, l.fund_id, l.missionary_id
    HAVING pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) <> 0
  ), compared AS MATERIALIZED (
    SELECT COALESCE(t.gift_id, h.gift_id) AS gift_id,
           pg_catalog.bool_or(h.gift_id IS NOT NULL) AS booked,
           pg_catalog.bool_and((t.cents = h.cents
             AND t.missionary_id IS NOT DISTINCT FROM h.missionary_id
             AND (t.missionary_id IS NOT NULL OR t.fund_id = h.fund_id)) IS TRUE) AS same,
           pg_catalog.sum(t.cents)::BIGINT AS cents,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'posted_gift_line_id', t.line_id,
             'amount', t.cents,
             'fund_id', t.fund_id,
             'missionary_id', t.missionary_id,
             'terms_key', t.terms_key,
             'terms_version', d.version,
             'account_role', CASE WHEN g.gift_id IS NOT NULL AND d.account_role = 'contribution_income'
               THEN 'gift_in_kind_income' ELSE d.account_role END,
             'donor_restriction', d.donor_restriction,
             'restriction_key', CASE WHEN d.donor_restriction = 'with_donor_restrictions'
               THEN t.terms_key END,
             'in_kind', g.gift_id IS NOT NULL)
             ORDER BY t.line_number) FILTER (WHERE t.gift_id IS NOT NULL) AS lines
      FROM placed AS t
      FULL JOIN held AS h ON h.gift_id = t.gift_id AND h.line_id = t.line_id
      LEFT JOIN terms AS d ON d.fund_id = t.fund_id AND d.terms_key = t.terms_key
      LEFT JOIN goods AS g ON g.gift_id = t.gift_id
     GROUP BY 1
  ), judged AS (
    SELECT g.id, g.gift_date, COALESCE(c.cents, 0) AS cents,
           CASE WHEN NOT g.outside THEN 'gift_has_release'
                WHEN g.gift_date < v_opening THEN 'gift_before_opening'
                WHEN c.booked AND c.same THEN 'gift_already_booked'
                WHEN c.booked THEN 'history_entry_differs'
                WHEN c.cents IS NULL OR g.left_out THEN 'gift_void'
                WHEN g.currency <> 'usd' THEN 'gift_in_other_currency'
                ELSE 'gift_recorded_outside_asym' END AS state,
           COALESCE(c.lines, '[]'::JSONB) AS lines
      FROM gift AS g
      LEFT JOIN compared AS c ON c.gift_id = g.id
  )
  SELECT j.id, j.gift_date, j.cents, j.state,
         CASE WHEN j.state IN ('gift_already_booked', 'history_entry_differs') THEN (
           SELECT s.entry_id
             FROM private.accounting_entry_subjects AS s
             JOIN private.accounting_entries AS e
               ON e.tenant_id = s.tenant_id AND e.id = s.entry_id
            WHERE s.tenant_id = p_tenant_id
              AND s.gift_id = j.id
              AND s.act = 'gift_from_history'
            ORDER BY e.posted_at DESC
            LIMIT 1) END,
         j.lines
    FROM judged AS j
   WHERE p_gift_ids IS NOT NULL
      OR j.state NOT IN ('gift_already_booked', 'gift_void');
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_history_gifts(UUID, UUID, BIGINT, UUID[], DATE) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_history_gifts(UUID, UUID, BIGINT, UUID[], DATE) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_history_gifts(UUID, UUID, BIGINT, UUID[], DATE) IS
  'Gifts another system took, as Giving holds them today beside the entry that names each, with the account and terms that Giving''s own gift would get: the ones asked for, or all since the opening that still need an entry (AL-3702).';

CREATE FUNCTION private.accounting_named_asked(p_act JSONB)
RETURNS JSONB LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  c_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  c_cents CONSTANT TEXT := '^[1-9][0-9]{0,12}$';
  c_key CONSTANT TEXT := '^((fund:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:)?(missionary:)?(no_words_saved|[0-9a-f]{64}|line:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})|opening:[1-9][0-9]{0,8})$';
  c_texts CONSTANT TEXT[] := ARRAY['reason', 'reference', 'given', 'valued'];
  v_act TEXT := p_act ->> 'act';
  v_keys TEXT[] := CASE v_act
    WHEN 'condition_met' THEN ARRAY['parts']
    WHEN 'agent_money_passed_on' THEN ARRAY['parts', 'account_id']
    WHEN 'gift_in_kind' THEN ARRAY[
      'amount', 'fund_id', 'account_id', 'expense_function', 'activity_region',
      'donor_restriction', 'restriction_key', 'given', 'valued']
    WHEN 'gift_from_history' THEN ARRAY[
      'gift_ids', 'account_id', 'fee', 'expense_function', 'activity_region'] END;
  v_valid BOOLEAN := pg_catalog.jsonb_typeof(p_act) = 'object' AND v_keys IS NOT NULL;
BEGIN
  IF v_valid THEN
    v_valid := p_act OPERATOR(pg_catalog.-) (ARRAY[
        'act', 'entry_date', 'entry_kind', 'reason', 'reference', 'file_id'] || v_keys) = '{}'::JSONB
      AND p_act ->> 'entry_date' ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
      AND p_act ->> 'entry_kind' IN ('ordinary', 'adjusting')
      AND (p_act ->> 'file_id' ~ c_uuid) IS NOT FALSE
      AND NOT EXISTS (
        SELECT 1 FROM pg_catalog.unnest(c_texts) AS t(name)
         WHERE COALESCE(pg_catalog.jsonb_typeof(p_act -> t.name), 'null') NOT IN ('string', 'null'))
      AND (v_act = 'condition_met' OR p_act ->> 'account_id' ~ c_uuid);
  END IF;

  IF v_valid AND v_act IN ('condition_met', 'agent_money_passed_on') THEN
    v_valid := pg_catalog.jsonb_typeof(p_act -> 'parts') = 'array';

    IF v_valid THEN
      v_valid := pg_catalog.jsonb_array_length(p_act -> 'parts') BETWEEN 1 AND 100
        AND NOT EXISTS (
          SELECT 1 FROM pg_catalog.jsonb_array_elements(p_act -> 'parts') AS p(part)
           WHERE (CASE WHEN pg_catalog.jsonb_typeof(p.part) = 'object' THEN
                    p.part OPERATOR(pg_catalog.-) ARRAY[
                      'gift_line_id', 'opening_line', 'fund_id', 'amount', 'donor_restriction',
                      'restriction_key'] = '{}'::JSONB
                    AND pg_catalog.num_nonnulls(
                          p.part ->> 'gift_line_id', p.part ->> 'opening_line') = 1
                    AND (p.part ->> 'gift_line_id' ~ c_uuid) IS NOT FALSE
                    AND (p.part ->> 'opening_line' ~ '^[1-9][0-9]{0,8}$') IS NOT FALSE
                    -- A gift line stands in one Fund. What one line of the opening held can
                    -- stand in two since a correction, so the part may say which.
                    AND (p.part ->> 'fund_id' IS NULL
                         OR p.part ->> 'opening_line' IS NOT NULL AND p.part ->> 'fund_id' ~ c_uuid)
                    AND p.part ->> 'amount' ~ c_cents
                    AND (p.part ->> 'donor_restriction' IN (
                          'with_donor_restrictions', 'without_donor_restrictions')) IS NOT FALSE
                    AND (p.part ->> 'restriction_key' ~ c_key) IS NOT FALSE
                    AND (p.part ->> 'restriction_key' IS NULL
                         OR (p.part ->> 'donor_restriction' = 'with_donor_restrictions') IS TRUE)
                    -- Core knows the terms of a line of a gift. Only a liability that the
                    -- opening holds by a reference alone needs a person's answer.
                    AND (p.part ->> 'donor_restriction' IS NULL
                         OR v_act = 'condition_met' AND p.part ->> 'opening_line' IS NOT NULL)
                  END) IS NOT TRUE)
        AND NOT EXISTS (
          -- Named twice only with two Funds: without one, a part means them all.
          SELECT 1 FROM pg_catalog.jsonb_array_elements(p_act -> 'parts') AS p(part)
           GROUP BY p.part ->> 'gift_line_id', p.part ->> 'opening_line'
          HAVING pg_catalog.count(*) > 1
             AND pg_catalog.count(*) > pg_catalog.count(DISTINCT p.part ->> 'fund_id'));
    END IF;
  ELSIF v_valid AND v_act = 'gift_in_kind' THEN
    v_valid := p_act ->> 'amount' ~ c_cents
      AND p_act ->> 'fund_id' ~ c_uuid
      AND p_act ->> 'donor_restriction' IN (
        'with_donor_restrictions', 'without_donor_restrictions')
      AND (p_act ->> 'restriction_key' ~ c_key) IS NOT FALSE
      AND private.accounting_named_expense_valid(p_act);
  ELSIF v_valid THEN
    v_valid := pg_catalog.jsonb_typeof(p_act -> 'gift_ids') = 'array'
      AND COALESCE(pg_catalog.jsonb_typeof(p_act -> 'fee'), 'null') IN ('object', 'null')
      AND private.accounting_named_expense_valid(p_act);

    IF v_valid THEN
      v_valid := pg_catalog.jsonb_array_length(p_act -> 'gift_ids') BETWEEN 1 AND 200
        AND (SELECT pg_catalog.count(DISTINCT g.id) = pg_catalog.count(*)
                    AND pg_catalog.bool_and((g.id ~ c_uuid) IS TRUE)
               FROM pg_catalog.jsonb_array_elements_text(p_act -> 'gift_ids') AS g(id))
        AND (p_act ->> 'fee' IS NULL OR (
          (p_act -> 'fee') OPERATOR(pg_catalog.-) ARRAY[
            'amount', 'fund_id', 'account_id', 'expense_function', 'activity_region'] = '{}'::JSONB
          AND p_act #>> '{fee,amount}' ~ c_cents
          AND p_act #>> '{fee,fund_id}' ~ c_uuid
          AND p_act #>> '{fee,account_id}' ~ c_uuid
          AND private.accounting_named_expense_valid(p_act -> 'fee')));
    END IF;
  END IF;

  IF v_valid IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  RETURN pg_catalog.jsonb_strip_nulls(p_act || (
    SELECT pg_catalog.jsonb_object_agg(t.name, CASE WHEN p_act ->> t.name ~ '[^[:space:]]'
             THEN pg_catalog.btrim(p_act ->> t.name, E' \t\r\n') END)
      FROM pg_catalog.unnest(c_texts) AS t(name)));
END;
$$;

CREATE FUNCTION private.accounting_named_expense_valid(p_answers JSONB)
RETURNS BOOLEAN LANGUAGE sql IMMUTABLE SET search_path = '' AS $$
  -- An answer that is missing is told as a refusal. One that no expense takes is no request.
  SELECT pg_catalog.num_nonnulls(
           p_answers ->> 'expense_function', p_answers ->> 'activity_region') = 0
      OR private.native_expense_problems(
           'expense', COALESCE(p_answers ->> 'expense_function', 'program'),
           COALESCE(p_answers ->> 'activity_region', 'united_states')) = '{}';
$$;
REVOKE ALL ON FUNCTION private.accounting_named_expense_valid(JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_named_expense_valid(JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_named_expense_valid(JSONB) IS
  'Whether the function and region given with an expense are ones the books know (AL-3702).';
REVOKE ALL ON FUNCTION private.accounting_named_asked(JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_named_asked(JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_named_asked(JSONB) IS
  'The one form of what a person asks when an entry names its gift. Lines, Funds and terms that Core knows are no part of it (AL-3702).';

CREATE FUNCTION private.accounting_moved_lines(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_asked JSONB,
  OUT lines JSONB, OUT subjects JSONB, OUT standing JSONB, OUT refusals JSONB, OUT in_kind BOOLEAN,
  OUT wrong_asset BOOLEAN)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH asked AS MATERIALIZED (
    SELECT p.*, CASE p_asked ->> 'act' WHEN 'condition_met' THEN 'conditional_gift_liability'
                  ELSE 'agent_gift_liability' END AS account_role,
           (p_asked ->> 'entry_date')::DATE AS entry_date
      FROM ROWS FROM (pg_catalog.jsonb_to_recordset(p_asked -> 'parts') AS (
             gift_line_id UUID, opening_line INTEGER, fund_id UUID, amount BIGINT,
             donor_restriction TEXT, restriction_key TEXT)) WITH ORDINALITY
        AS p(gift_line_id, opening_line, asked_fund_id, asked, answer, answer_key, place)
  ), named AS MATERIALIZED (
    SELECT DISTINCT a.place, u.posted_gift_id
      FROM asked AS a
      JOIN private.accounting_coverage_units AS u
        ON u.tenant_id = p_tenant_id
       AND u.legal_entity_id = p_legal_entity_id
       AND u.posted_gift_line_id = a.gift_line_id
    UNION
    SELECT a.place, s.gift_id
      FROM asked AS a
      JOIN private.accounting_entry_subjects AS s
        ON s.tenant_id = p_tenant_id
       AND s.legal_entity_id = p_legal_entity_id
       AND s.posted_gift_line_id = a.gift_line_id
       AND s.act = 'gift_from_history'
  ), held AS MATERIALIZED (
    SELECT g.* FROM private.accounting_gift_parts(
      p_tenant_id, p_legal_entity_id, p_native_preparation,
      ARRAY(SELECT DISTINCT n.posted_gift_id FROM named AS n),
      ARRAY(SELECT a.opening_line FROM asked AS a WHERE a.opening_line IS NOT NULL),
      EXISTS (SELECT 1 FROM asked AS a WHERE a.opening_line IS NOT NULL)) AS g
  ), part AS MATERIALIZED (
    SELECT a.place, a.asked, a.answer, a.answer_key, a.entry_date, h.*,
           GREATEST(LEAST(h.amount, a.asked - COALESCE(pg_catalog.sum(h.amount) OVER (
             PARTITION BY a.place ORDER BY h.fund_id
             ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0)), 0)::BIGINT AS moved
      FROM asked AS a
      JOIN held AS h
        ON (h.posted_gift_line_id = a.gift_line_id OR h.opening_line = a.opening_line)
       AND h.account_role = a.account_role
       AND (a.asked_fund_id IS NULL OR h.fund_id = a.asked_fund_id)
       AND h.amount > 0
  ), total AS (
    SELECT a.place, a.asked, COALESCE(pg_catalog.sum(p.amount), 0)::BIGINT AS stands,
           a.gift_line_id IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM named AS n WHERE n.place = a.place)
             OR a.opening_line IS NOT NULL AND NOT EXISTS (
             SELECT 1 FROM held AS h WHERE h.opening_line = a.opening_line) AS unknown,
           pg_catalog.bool_or(p.entry_date < p.booked_on) AS before_the_gift,
           pg_catalog.bool_or(p.terms_known AND p.answer IS NOT NULL) AS terms_known
      FROM asked AS a
      LEFT JOIN part AS p ON p.place = a.place
     GROUP BY a.place, a.asked, a.gift_line_id, a.opening_line
  ), built AS (
    SELECT p.place, p.fund_id, 1 AS side, p.posted_gift_line_id, p.opening_line, p.gift_id,
           p.in_kind,
           pg_catalog.jsonb_build_object(
             'account_id', NULL, 'account_role', p.account_role, 'debit_amount', p.moved,
             'credit_amount', NULL, 'fund_id', p.fund_id, 'missionary_id', p.missionary_id,
             'donor_restriction', NULL, 'expense_function', NULL, 'activity_region', NULL) AS line
      FROM part AS p WHERE p.moved > 0
    UNION ALL
    SELECT p.place, p.fund_id, 2, p.posted_gift_line_id, p.opening_line, p.gift_id, p.in_kind,
           pg_catalog.jsonb_build_object(
             'account_id', NULL, 'account_role', CASE WHEN p.in_kind THEN 'gift_in_kind_income'
               ELSE 'contribution_income' END, 'debit_amount', NULL,
             'credit_amount', p.moved, 'fund_id', p.fund_id, 'missionary_id', p.missionary_id,
             'donor_restriction', COALESCE(p.donor_restriction, p.answer),
             'expense_function', NULL, 'activity_region', NULL)
             || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
               'restriction_key', CASE WHEN p.terms_known THEN p.restriction_key
                 ELSE p.answer_key END))
      FROM part AS p WHERE p.moved > 0 AND p.account_role = 'conditional_gift_liability'
    UNION ALL
    -- The bank pays each Fund's part, so every Fund stays in balance. Goods leave the account
    -- that holds them.
    SELECT NULL, p.fund_id, 3, NULL, NULL, NULL, NULL,
           pg_catalog.jsonb_build_object(
             'account_id', p_asked ->> 'account_id', 'account_role',
             CASE WHEN NOT pg_catalog.bool_or(p.in_kind) THEN 'bank' END, 'debit_amount', NULL,
             'credit_amount', pg_catalog.sum(p.moved), 'fund_id', p.fund_id,
             'missionary_id', NULL, 'donor_restriction', NULL, 'expense_function', NULL,
             'activity_region', NULL)
      FROM part AS p WHERE p.moved > 0 AND p.account_role = 'agent_gift_liability'
     GROUP BY p.fund_id
  ), numbered AS (
    SELECT b.*, pg_catalog.row_number() OVER (ORDER BY b.place, b.fund_id, b.side) AS ordinal
      FROM built AS b
  )
  SELECT COALESCE((
           SELECT pg_catalog.jsonb_agg(
                    n.line || pg_catalog.jsonb_build_object('ordinal', n.ordinal)
                    ORDER BY n.ordinal) FROM numbered AS n), '[]'::JSONB),
         COALESCE((
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'ordinal', n.ordinal, 'gift_id', n.gift_id,
                    'posted_gift_line_id', n.posted_gift_line_id,
                    'opening_line', n.opening_line, 'in_kind', n.in_kind) ORDER BY n.ordinal)
             FROM numbered AS n WHERE n.side < 3), '[]'::JSONB),
         COALESCE((
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'part', p.place, 'account_role', p.account_role, 'fund_id', p.fund_id,
                    'fund_name', f.name, 'now', p.amount, 'after', p.amount - p.moved)
                    ORDER BY p.place, p.fund_id)
             FROM part AS p
             LEFT JOIN public.funds AS f
               ON f.tenant_id = p_tenant_id AND f.id = p.fund_id), '[]'::JSONB),
         COALESCE((
           SELECT pg_catalog.jsonb_agg(
                    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                      'reason', n.reason, 'part', n.place, 'amount', n.amount))
                    ORDER BY n.place, n.reason)
             FROM (
               SELECT t.place, r.reason, r.amount
                 FROM total AS t
                CROSS JOIN LATERAL (VALUES
                  (CASE WHEN t.unknown THEN 'gift_unknown'
                        WHEN t.stands = 0 THEN 'nothing_stands'
                        WHEN t.asked > t.stands THEN 'more_than_stands' END,
                   CASE WHEN t.stands > 0 AND t.asked > t.stands THEN t.stands END),
                  (CASE WHEN t.before_the_gift THEN 'before_the_gift' END, NULL),
                  (CASE WHEN t.terms_known THEN 'terms_known' END, NULL)
                ) AS r(reason, amount)
               UNION ALL
               -- One account gives them all, and goods never leave the bank.
               SELECT NULL, 'gift_in_kind_beside_money', NULL
                 FROM part AS p
                WHERE p.moved > 0 AND p.account_role = 'agent_gift_liability'
               HAVING pg_catalog.bool_or(p.in_kind) AND NOT pg_catalog.bool_and(p.in_kind)
             ) AS n
            WHERE n.reason IS NOT NULL), '[]'::JSONB),
         (SELECT pg_catalog.bool_or(p.in_kind) FROM part AS p WHERE p.moved > 0),
         EXISTS (SELECT 1 FROM part AS p
                  WHERE p.moved > 0 AND p.in_kind AND p.account_role = 'agent_gift_liability'
                    AND p.held_account_id IS DISTINCT FROM (p_asked ->> 'account_id')::UUID);
$$;
REVOKE ALL ON FUNCTION private.accounting_moved_lines(UUID, UUID, BIGINT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_moved_lines(UUID, UUID, BIGINT, JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_moved_lines(UUID, UUID, BIGINT, JSONB) IS
  'The lines that take a met condition to income or pass on what is held for others, money out of the bank and goods out of the account that holds them, never above what still stands (AL-3702).';

CREATE FUNCTION private.accounting_history_lines(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_asked JSONB,
  OUT lines JSONB, OUT subjects JSONB, OUT refusals JSONB, OUT in_kind BOOLEAN)
LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH picked AS MATERIALIZED (
    SELECT g.id::UUID AS id
      FROM pg_catalog.jsonb_array_elements_text(p_asked -> 'gift_ids') AS g(id)
  ), gift AS MATERIALIZED (
    SELECT p.id, h.gift_date, h.state, h.entry_id, h.lines
      FROM picked AS p
      LEFT JOIN private.accounting_history_gifts(
        p_tenant_id, p_legal_entity_id, p_native_preparation,
        ARRAY(SELECT o.id FROM picked AS o), NULL) AS h ON h.posted_gift_id = p.id
  ), line AS MATERIALIZED (
    SELECT g.id AS gift_id, g.gift_date, n.*, n.account_role IS NOT NULL AS decided
      FROM gift AS g
     CROSS JOIN LATERAL ROWS FROM (pg_catalog.jsonb_to_recordset(g.lines) AS (
             posted_gift_line_id UUID, amount BIGINT, fund_id UUID, missionary_id UUID,
             terms_key TEXT, terms_version BIGINT, account_role TEXT, donor_restriction TEXT,
             restriction_key TEXT, in_kind BOOLEAN)) WITH ORDINALITY
        AS n(posted_gift_line_id, amount, fund_id, missionary_id, terms_key, terms_version,
             account_role, donor_restriction, restriction_key, in_kind, place)
     WHERE g.state = 'gift_recorded_outside_asym'
  ), undecided AS MATERIALIZED (
    SELECT private.native_policy_undecided(v.content::JSONB) AS choices
      FROM private.accounting_policy_in_force(
             p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v
  ), fee AS (
    SELECT f.*
      FROM pg_catalog.jsonb_to_record(p_asked -> 'fee') AS f(
             amount BIGINT, fund_id UUID, account_id UUID, expense_function TEXT,
             activity_region TEXT)
     WHERE f.amount IS NOT NULL
  ), fund AS MATERIALIZED (
    SELECT c.fund_id, pg_catalog.sum(c.cash)::BIGINT AS cash
      FROM (
        SELECT l.fund_id, l.amount AS cash FROM line AS l WHERE l.decided
        UNION ALL
        SELECT e.fund_id, -e.amount FROM fee AS e
      ) AS c
     GROUP BY c.fund_id
  ), built AS (
    SELECT f.fund_id, 1 AS side, NULL::DATE AS gift_date, NULL::UUID AS gift_id,
           NULL::BIGINT AS place, NULL::UUID AS posted_gift_line_id, NULL::TEXT AS terms_key,
           NULL::BIGINT AS terms_version, NULL::BOOLEAN AS in_kind,
           pg_catalog.jsonb_build_object(
             'account_id', p_asked ->> 'account_id', 'account_role', NULL,
             'debit_amount', CASE WHEN f.cash > 0 THEN f.cash END,
             'credit_amount', CASE WHEN f.cash < 0 THEN -f.cash END, 'fund_id', f.fund_id,
             'missionary_id', NULL, 'donor_restriction', NULL,
             'expense_function', p_asked ->> 'expense_function',
             'activity_region', p_asked ->> 'activity_region') AS line
      FROM fund AS f WHERE f.cash <> 0
    UNION ALL
    SELECT e.fund_id, 2, NULL, NULL, NULL, NULL, NULL, NULL, NULL,
           pg_catalog.jsonb_build_object(
             'account_id', e.account_id, 'account_role', NULL, 'debit_amount', e.amount,
             'credit_amount', NULL, 'fund_id', e.fund_id, 'missionary_id', NULL,
             'donor_restriction', NULL, 'expense_function', e.expense_function,
             'activity_region', e.activity_region)
      FROM fee AS e
    UNION ALL
    SELECT l.fund_id, 3, l.gift_date, l.gift_id, l.place, l.posted_gift_line_id, l.terms_key,
           l.terms_version, l.in_kind,
           pg_catalog.jsonb_build_object(
             'account_id', NULL, 'account_role', l.account_role, 'debit_amount', NULL,
             'credit_amount', l.amount, 'fund_id', l.fund_id, 'missionary_id', l.missionary_id,
             'donor_restriction', l.donor_restriction, 'expense_function', NULL,
             'activity_region', NULL)
             || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
               'restriction_key', l.restriction_key))
      FROM line AS l WHERE l.decided
  ), numbered AS (
    SELECT b.*, pg_catalog.row_number() OVER (
             ORDER BY b.fund_id, b.side, b.gift_date, b.gift_id, b.place) AS ordinal
      FROM built AS b
  )
  SELECT COALESCE((
           SELECT pg_catalog.jsonb_agg(
                    n.line || pg_catalog.jsonb_build_object('ordinal', n.ordinal)
                    ORDER BY n.ordinal) FROM numbered AS n), '[]'::JSONB),
         COALESCE((
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                    'ordinal', n.ordinal, 'gift_id', n.gift_id,
                    'posted_gift_line_id', n.posted_gift_line_id, 'in_kind', n.in_kind,
                    'terms_key', n.terms_key, 'terms_version', n.terms_version)
                    ORDER BY n.ordinal)
             FROM numbered AS n WHERE n.side = 3), '[]'::JSONB),
         COALESCE((
           SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_strip_nulls(r.refusal)
                    ORDER BY r.place, r.gift_date, r.refusal)
             FROM (
               SELECT 1 AS place, g.gift_date, pg_catalog.jsonb_build_object(
                        'reason', CASE
                          WHEN g.state IS NULL THEN 'gift_unknown'
                          WHEN g.state = 'history_entry_differs' THEN 'gift_already_booked'
                          WHEN g.state <> 'gift_recorded_outside_asym' THEN g.state
                          WHEN (p_asked ->> 'entry_date')::DATE < g.gift_date THEN 'before_the_gift'
                          WHEN pg_catalog.jsonb_path_exists(g.lines, '$[*].fund_id ? (@ == null)')
                            THEN 'gift_fund_not_settled'
                        END, 'gift_id', g.id, 'entry_id', g.entry_id) AS refusal
                 FROM gift AS g
               UNION ALL
               -- Giving's own gifts wait for the same two choices of the policy.
               SELECT DISTINCT 2, l.gift_date, pg_catalog.jsonb_build_object(
                        'reason', w.reason, 'gift_id', l.gift_id)
                 FROM line AS l
                CROSS JOIN undecided AS u
                CROSS JOIN LATERAL (VALUES
                  (CASE WHEN l.account_role = 'agent_gift_liability'
                             AND 'gifts_held_as_agent' = ANY (u.choices)
                        THEN 'agent_choice_not_decided' END),
                  (CASE WHEN l.missionary_id IS NOT NULL AND 'donor_preference' = ANY (u.choices)
                        THEN 'preference_choice_not_decided' END)
                ) AS w(reason)
               UNION ALL
               SELECT DISTINCT 3, NULL::DATE, pg_catalog.jsonb_build_object(
                        'reason', 'fund_terms_missing', 'fund_id', l.fund_id,
                        'terms_key', l.terms_key)
                 FROM line AS l WHERE NOT l.decided AND l.fund_id IS NOT NULL
               UNION ALL
               SELECT 4, NULL, pg_catalog.jsonb_build_object('reason', 'gift_in_kind_beside_money')
                 FROM line AS l
               HAVING pg_catalog.bool_or(l.in_kind)
                  AND (NOT pg_catalog.bool_and(l.in_kind) OR EXISTS (SELECT 1 FROM fee))
               UNION ALL
               SELECT 5, NULL, pg_catalog.jsonb_build_object(
                        'reason', 'fee_above_gifts', 'fund_id', e.fund_id, 'amount', f.amount)
                 FROM fee AS e
                CROSS JOIN LATERAL (
                  SELECT COALESCE(pg_catalog.sum(l.amount), 0)::BIGINT AS amount
                    FROM line AS l WHERE l.decided
                ) AS f
                -- While a gift is refused, nobody knows what the fee can take.
                WHERE e.amount > f.amount AND NOT EXISTS (
                  SELECT 1 FROM gift AS g
                   WHERE g.state IS DISTINCT FROM 'gift_recorded_outside_asym')
               UNION ALL
               SELECT 6, NULL, pg_catalog.jsonb_build_object(
                        'reason', 'fee_fund_unavailable', 'fund_id', e.fund_id)
                 FROM fee AS e
                WHERE NOT EXISTS (SELECT 1 FROM line AS l WHERE l.in_kind)
                  AND (NOT private.accounting_cost_fund_usable(
                         p_tenant_id, p_legal_entity_id, p_asked -> 'fee')
                    OR EXISTS (
                      SELECT 1 FROM line AS l
                       WHERE l.fund_id = e.fund_id AND l.decided
                         AND (l.account_role <> 'contribution_income'
                              OR l.donor_restriction <> 'without_donor_restrictions')))
             ) AS r
            WHERE r.refusal ->> 'reason' IS NOT NULL), '[]'::JSONB),
         (SELECT pg_catalog.bool_or(g.lines @> '[{"in_kind": true}]') FROM gift AS g);
$$;
REVOKE ALL ON FUNCTION private.accounting_history_lines(UUID, UUID, BIGINT, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_history_lines(UUID, UUID, BIGINT, JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_history_lines(UUID, UUID, BIGINT, JSONB) IS
  'The lines that book gifts another system took as Giving would have booked them: the deposit or the goods, what that system kept, and each gift line in its Fund on the account of its terms (AL-3702).';

CREATE FUNCTION private.accounting_named_problems(
  p_entry private.accounting_entries, p_lines JSONB, p_subjects JSONB, p_found JSONB[])
RETURNS JSONB[] LANGUAGE plpgsql STABLE SET search_path = '' AS $$
DECLARE
  v_original RECORD;
BEGIN
  IF p_subjects IS NULL THEN
    RETURN p_found;
  END IF;

  IF p_entry.correction IS DISTINCT FROM 'reversal' THEN
    RETURN p_found || ARRAY(
      SELECT pg_catalog.jsonb_build_object('reason', n.problem, 'line', n.line)
        FROM (
          SELECT pg_catalog.min(l.ordinal) AS line,
                 CASE WHEN l.restriction_key IS NULL THEN 'restriction_not_named'
                      WHEN l.donor_restriction IS DISTINCT FROM 'with_donor_restrictions'
                        OR k.of_another_gift
                        -- No worker stands behind a gift in kind.
                        OR l.restriction_key ~ '(^|:)missionary:'
                          AND l.account_role = 'gift_in_kind_income'
                        OR NOT private.native_restriction_is_known(
                          p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation,
                          l.fund_id, l.restriction_key, NULL)
                        THEN 'restriction_unknown' END AS problem
            FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
                   ordinal INTEGER, account_role TEXT, fund_id UUID, donor_restriction TEXT,
                   restriction_key TEXT)
            JOIN pg_catalog.jsonb_to_recordset(p_subjects) AS s(
                   ordinal INTEGER, gift_id UUID, posted_gift_line_id UUID) ON s.ordinal = l.ordinal
           CROSS JOIN LATERAL (
             -- A condition can take only the words of a conditional line of this gift.
             SELECT l.restriction_key ~ '(^|:)line:' AND NOT EXISTS (
                      SELECT 1
                        FROM public.posted_gifts AS g
                        JOIN public.posted_gift_lines AS o
                          ON o.tenant_id = g.tenant_id AND o.posted_gift_id = g.id
                       WHERE g.tenant_id = p_entry.tenant_id
                         AND g.legal_entity_id = p_entry.legal_entity_id
                         AND s.gift_id IN (g.id, g.donation_id)
                         AND l.restriction_key IN (
                               'line:' || o.id::TEXT, 'missionary:line:' || o.id::TEXT)
                         AND (
                           SELECT d.support_condition = 'conditional'
                              AND d.donor_restriction = 'with_donor_restrictions'
                             FROM private.accounting_terms_decisions AS d
                            WHERE d.tenant_id = g.tenant_id
                              AND d.legal_entity_id = g.legal_entity_id
                              AND d.fund_id = l.fund_id
                              AND d.terms_key = l.restriction_key
                            ORDER BY d.version DESC
                            LIMIT 1))
                    AS of_another_gift
           ) AS k
           -- A gift line brings the terms it was booked with, whatever was decided since.
           WHERE s.posted_gift_line_id IS NULL
             AND l.account_role = ANY (private.accounting_subject_roles())
             AND (l.donor_restriction = 'with_donor_restrictions' OR l.restriction_key IS NOT NULL)
           GROUP BY l.fund_id, l.account_role, l.donor_restriction, l.restriction_key,
                    k.of_another_gift
        ) AS n
       WHERE n.problem IS NOT NULL
       ORDER BY n.line);
  END IF;

  SELECT e.posted_at, e.correction INTO v_original
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = p_entry.tenant_id AND e.id = p_entry.corrects_entry_id;

  -- What was undone comes back only as a new entry, checked against the gift as it is then.
  IF v_original.correction IS NOT NULL THEN
    RETURN ARRAY['{"reason": "entry_undone_for_good"}'::JSONB];
  END IF;

  RETURN ARRAY(
    -- When a release used this income, say which one. It has to be undone first.
    SELECT CASE WHEN f.item ->> 'reason' = 'restriction_short' AND r.entry_id IS NOT NULL
             THEN f.item || pg_catalog.jsonb_build_object(
               'reason', 'released_since', 'entry_id', r.entry_id)
             ELSE f.item END
      FROM pg_catalog.unnest(p_found) WITH ORDINALITY AS f(item, place)
      LEFT JOIN LATERAL (
        SELECT e.id AS entry_id
          FROM pg_catalog.jsonb_to_recordset(p_lines) AS l(
                 fund_id UUID, restriction_key TEXT, debit_amount BIGINT)
          JOIN private.accounting_entry_lines AS o
            ON o.tenant_id = p_entry.tenant_id
           AND o.fund_id = l.fund_id
           AND o.restriction_key = l.restriction_key
          JOIN private.accounting_entries AS e
            ON e.tenant_id = o.tenant_id AND e.id = o.entry_id
         WHERE f.item ->> 'reason' = 'restriction_short'
           AND l.fund_id = (f.item ->> 'fund_id')::UUID
           AND l.debit_amount IS NOT NULL
           AND e.legal_entity_id = p_entry.legal_entity_id
           AND e.origin = 'restriction_release'
           AND e.correction IS NULL
           AND e.posted_at > v_original.posted_at
           AND NOT EXISTS (
             SELECT 1 FROM private.accounting_entries AS n
              WHERE n.tenant_id = e.tenant_id AND n.corrects_entry_id = e.id)
         ORDER BY e.posted_at DESC
         LIMIT 1
      ) AS r ON TRUE
     ORDER BY f.place
  ) || ARRAY(
    -- A gift from another system: what met its condition or passed it on goes first.
    SELECT pg_catalog.jsonb_build_object('reason', 'gift_moved_since', 'entry_id', e.id)
      FROM private.accounting_entries AS e
     WHERE e.tenant_id = p_entry.tenant_id
       AND e.correction IS NULL
       AND e.id = ANY (ARRAY(
         SELECT m.entry_id
           FROM pg_catalog.jsonb_to_recordset(p_subjects) AS s(act TEXT, posted_gift_line_id UUID)
           JOIN private.accounting_entry_subjects AS m
             ON m.tenant_id = p_entry.tenant_id
            AND m.posted_gift_line_id = s.posted_gift_line_id
            AND m.act <> 'gift_from_history'
          WHERE s.act = 'gift_from_history'))
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_entries AS u
          WHERE u.tenant_id = e.tenant_id AND u.corrects_entry_id = e.id)
     ORDER BY e.posted_at DESC
     LIMIT 1
  ) || ARRAY(
    -- A met condition: refunds and lost disputes booked since, less what came back.
    -- What came back of one makes up for that one alone.
    WITH met AS (
      SELECT DISTINCT s.gift_id, s.posted_gift_line_id, l.fund_id
        FROM pg_catalog.jsonb_to_recordset(p_subjects) AS s(
               ordinal INTEGER, act TEXT, gift_id UUID, posted_gift_line_id UUID)
        JOIN pg_catalog.jsonb_to_recordset(p_lines) AS l(
               ordinal INTEGER, account_role TEXT, fund_id UUID) ON l.ordinal = s.ordinal
       WHERE s.act = 'condition_met'
         AND s.gift_id IS NOT NULL
         AND l.account_role IN ('contribution_income', 'gift_in_kind_income')
    ), since AS MATERIALIZED (
      SELECT m.gift_id, m.posted_gift_line_id, m.fund_id,
             COALESCE(i.gift_dispute_id, i.returns_intent_id, i.id)::TEXT AS cause,
             e.id AS entry_id, e.posted_at,
             pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS net
        FROM met AS m
       CROSS JOIN LATERAL (
         SELECT q.id FROM public.posted_gifts AS q
          WHERE q.tenant_id = p_entry.tenant_id AND q.id = m.gift_id
         UNION
         SELECT q.id FROM public.posted_gifts AS q
          WHERE q.tenant_id = p_entry.tenant_id AND q.donation_id = m.gift_id
       ) AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = p_entry.tenant_id AND i.posted_gift_id = g.id
        JOIN private.accounting_entries AS e
          ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
         AND e.posted_at > v_original.posted_at
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
         AND l.fund_id = m.fund_id
         AND l.account_role IN ('contribution_income', 'refund', 'dispute')
       -- The opening holds one amount for the whole gift, so its lines are not told apart.
       WHERE m.posted_gift_line_id IS NULL OR EXISTS (
         SELECT 1 FROM private.accounting_coverage_units AS u
          WHERE u.tenant_id = i.tenant_id
            AND u.posting_intent_id = i.id
            AND u.covered_by_ordinal = l.ordinal
            AND u.posted_gift_line_id = m.posted_gift_line_id)
       GROUP BY 1, 2, 3, 4, 5, 6
    ), taken AS (
      SELECT s.gift_id, s.posted_gift_line_id, s.fund_id, pg_catalog.sum(s.net) AS net,
             (pg_catalog.array_agg(s.entry_id ORDER BY s.net >= 0, s.posted_at))[1] AS entry_id,
             pg_catalog.min(s.posted_at) AS posted_at
        FROM since AS s
       GROUP BY s.gift_id, s.posted_gift_line_id, s.fund_id, s.cause
      HAVING pg_catalog.sum(s.net) < 0
    )
    SELECT DISTINCT pg_catalog.jsonb_build_object('reason', 'income_used_since', 'entry_id',
             (pg_catalog.array_agg(t.entry_id ORDER BY t.posted_at DESC))[1])
      FROM taken AS t
     GROUP BY t.gift_id, t.posted_gift_line_id, t.fund_id);
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_named_problems(private.accounting_entries, JSONB, JSONB, JSONB[]) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_named_problems(private.accounting_entries, JSONB, JSONB, JSONB[]) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_named_problems(private.accounting_entries, JSONB, JSONB, JSONB[]) IS
  'Why an entry that names its gift cannot post: a restriction nobody decided, or an undo of what was undone already, or of what a refund, a lost dispute, another move or a release has used since. Only the books decide it (AL-3702).';

CREATE FUNCTION private.accounting_named_shown(
  p_tenant_id UUID, p_legal_entity_id UUID, p_native_preparation BIGINT, p_subjects JSONB,
  p_lines JSONB)
RETURNS JSONB LANGUAGE sql STABLE SET search_path = '' AS $$
  WITH subject AS MATERIALIZED (
    SELECT s.*, l.account_role, COALESCE(l.debit_amount, l.credit_amount) AS amount
      FROM pg_catalog.jsonb_to_recordset(p_subjects) AS s(
             ordinal INTEGER, act TEXT, gift_id UUID, posted_gift_line_id UUID,
             opening_line INTEGER, given TEXT, valued TEXT, file_id UUID)
      JOIN pg_catalog.jsonb_to_recordset(p_lines) AS l(
             ordinal INTEGER, account_role TEXT, debit_amount BIGINT, credit_amount BIGINT)
        ON l.ordinal = s.ordinal
  ), opening AS (
    SELECT o.line, o.gift_reference
      FROM private.accounting_native_preparations AS p
     CROSS JOIN LATERAL private.native_package_lines(p.content::JSONB -> 'answers') AS o
     WHERE EXISTS (SELECT 1 FROM subject AS s WHERE s.opening_line IS NOT NULL)
       AND p.tenant_id = p_tenant_id
       AND p.legal_entity_id = p_legal_entity_id
       AND p.preparation = p_native_preparation
  ), gift AS (
    SELECT s.gift_id AS named_id, s.opening_line, pg_catalog.sum(s.amount)::BIGINT AS amount
      FROM subject AS s
     WHERE s.act <> 'gift_in_kind'
       -- The two lines of a met condition are one amount of one gift.
       AND (s.act <> 'condition_met' OR s.account_role = 'conditional_gift_liability')
     GROUP BY s.gift_id, s.opening_line
  )
  SELECT pg_catalog.jsonb_build_object(
           'act', s.act,
           'given', s.given,
           'valued', s.valued,
           'file', (
             SELECT pg_catalog.jsonb_build_object('file_id', f.id, 'content_type', f.content_type)
               FROM private.stored_files AS f
              WHERE f.tenant_id = p_tenant_id AND f.id = s.file_id),
           'gifts', COALESCE((
             SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                      'gift_id', g.id, 'date', g.gift_date, 'amount', n.amount,
                      'opening_line', n.opening_line, 'reference', o.gift_reference)
                      ORDER BY g.gift_date, g.id, n.opening_line)
               FROM gift AS n
               LEFT JOIN opening AS o ON o.line = n.opening_line
               LEFT JOIN LATERAL (
                 SELECT q.id, q.gift_date FROM public.posted_gifts AS q
                  WHERE q.tenant_id = p_tenant_id AND q.id = n.named_id
                 UNION
                 SELECT q.id, q.gift_date FROM public.posted_gifts AS q
                  WHERE q.tenant_id = p_tenant_id AND q.donation_id = n.named_id
               ) AS g ON TRUE), '[]'::JSONB))
    FROM subject AS s
   ORDER BY s.ordinal
   LIMIT 1;
$$;
REVOKE ALL ON FUNCTION private.accounting_named_shown(UUID, UUID, BIGINT, JSONB, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_named_shown(UUID, UUID, BIGINT, JSONB, JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_named_shown(UUID, UUID, BIGINT, JSONB, JSONB) IS
  'What an entry names, for its page: the act, its gifts by day and amount, and its evidence. Never toward whom a gift was (AL-3702).';

CREATE FUNCTION private.accounting_store_subjects(p_entry private.accounting_entries, p_request JSONB)
RETURNS TEXT LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_subject private.accounting_entry_subjects;
BEGIN
  IF p_entry.origin <> 'by_hand' THEN
    RETURN NULL;
  END IF;

  FOR v_subject IN
    SELECT p_entry.tenant_id, p_entry.id, s.ordinal, p_entry.legal_entity_id, 'usd', s.act,
           s.gift_id, s.posted_gift_line_id, s.opening_line, COALESCE(s.in_kind, FALSE),
           s.terms_key, s.terms_version, s.given, s.valued, 'opening_evidence', s.file_id, '', ''
      FROM pg_catalog.jsonb_to_recordset(p_request -> 'subjects') AS s(
             ordinal INTEGER, act TEXT, gift_id UUID, posted_gift_line_id UUID,
             opening_line INTEGER, in_kind BOOLEAN, terms_key TEXT, terms_version BIGINT,
             given TEXT, valued TEXT,
             file_id UUID)
     WHERE p_entry.correction IS NULL
    UNION ALL
    -- An undo is about the same gifts as what it undoes.
    SELECT s.tenant_id, p_entry.id, s.ordinal, s.legal_entity_id, s.currency, s.act, s.gift_id,
           s.posted_gift_line_id, s.opening_line, s.in_kind, s.terms_key, s.terms_version, s.given,
           s.valued,
           s.file_kind, s.file_id, '', ''
      FROM private.accounting_entry_subjects AS s
     WHERE p_entry.correction = 'reversal'
       AND s.tenant_id = p_entry.tenant_id
       AND s.entry_id = p_entry.corrects_entry_id
  LOOP
    v_subject.content := private.accounting_subject_content(v_subject);
    v_subject.content_sha256 := pg_catalog.encode(
      pg_catalog.sha256(pg_catalog.convert_to(v_subject.content, 'UTF8')), 'hex');
    INSERT INTO private.accounting_entry_subjects SELECT v_subject.*;
  END LOOP;

  RETURN private.accounting_subjects_digest(p_entry.tenant_id, p_entry.id);
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_store_subjects(private.accounting_entries, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_store_subjects(private.accounting_entries, JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_store_subjects(private.accounting_entries, JSONB) IS
  'Write what the lines of an entry are about, or what the entry it undoes was about, and answer one digest for the audit row (AL-3702).';

CREATE FUNCTION private.accounting_goods_and_days_hold(p_tenant_id UUID, p_entry_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (
    SELECT 1
      FROM private.accounting_entry_subjects AS s
      JOIN private.accounting_entries AS e ON e.tenant_id = s.tenant_id AND e.id = s.entry_id
      JOIN private.accounting_entry_lines AS own
        ON own.tenant_id = s.tenant_id AND own.entry_id = s.entry_id AND own.ordinal = s.ordinal
     WHERE s.tenant_id = p_tenant_id
       AND s.entry_id = p_entry_id
       AND (s.in_kind AND EXISTS (
              SELECT 1 FROM private.accounting_entry_lines AS l
               WHERE l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id
                 AND (l.account_role = 'bank'
                   OR s.act = 'gift_from_history'
                      AND own.account_role IN ('agent_gift_liability', 'conditional_gift_liability')
                      AND (l.debit_amount IS NULL) <> (own.debit_amount IS NULL)
                      AND l.account_role NOT IN ('other_asset', 'property_and_equipment')))
            -- Check each part against the decision it was booked under, even in a mixed gift.
            OR s.in_kind AND s.act = 'gift_from_history' AND NOT EXISTS (
              SELECT 1 FROM private.accounting_terms_decisions AS d
               CROSS JOIN LATERAL private.accounting_gift_line_credit(
                 FALSE, d.donor_restriction, d.support_condition, d.held_as) AS c
               WHERE d.tenant_id = s.tenant_id AND d.legal_entity_id = s.legal_entity_id
                 AND d.fund_id = own.fund_id AND d.terms_key = s.terms_key
                 AND d.version = s.terms_version
                 AND own.account_role = CASE WHEN c.account_role = 'contribution_income'
                   THEN 'gift_in_kind_income' ELSE c.account_role END)
            -- A later undo or rebooking must not change where the goods stood on that day.
            OR s.in_kind AND s.act = 'agent_money_passed_on' AND NOT EXISTS (
              SELECT 1 FROM private.accounting_posted_terms(
                s.tenant_id, s.legal_entity_id, s.gift_id, e.posted_at) AS t
                JOIN private.accounting_entry_lines AS a
                  ON a.tenant_id = s.tenant_id AND a.entry_id = s.entry_id
                 AND a.fund_id = t.fund_id
                 AND (a.debit_amount IS NULL) <> (own.debit_amount IS NULL)
               WHERE t.posted_gift_line_id = s.posted_gift_line_id AND t.fund_id = own.fund_id
               HAVING pg_catalog.bool_and(a.account_id = t.held_account_id
                 AND a.account_role IN ('other_asset', 'property_and_equipment')))
            OR EXISTS (
              SELECT 1 FROM public.posted_gifts AS g
               WHERE g.tenant_id = s.tenant_id AND g.id = s.gift_id
                 AND g.recorded_outside_asym AND g.gift_date > e.entry_date)));
$$;
REVOKE ALL ON FUNCTION private.accounting_goods_and_days_hold(UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_goods_and_days_hold(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_goods_and_days_hold(UUID, UUID) IS
  'Goods never stand against the bank. Goods held on a liability need an asset and leave that asset. No entry predates the imported gift. Checked at commit and after restore (AL-3702).';

CREATE FUNCTION private.accounting_subject_holds()
RETURNS TRIGGER LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_entry RECORD;
  v_line RECORD;
  v_opening RECORD;
  v_entered TEXT;
  v_same BOOLEAN;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || NEW.tenant_id::TEXT, 0)
  );

  IF (NEW.content = private.accounting_subject_content(NEW)
      AND NEW.content_sha256 = pg_catalog.encode(
        pg_catalog.sha256(pg_catalog.convert_to(NEW.content, 'UTF8')), 'hex')) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_subject_differs_from_its_text'
      USING ERRCODE = '23514';
  END IF;

  SELECT e.legal_entity_id, e.native_preparation, e.origin, e.entry_date, e.correction,
         e.corrects_entry_id, e.posted_at,
         e.posted_at BETWEEN pg_catalog.transaction_timestamp()
           AND pg_catalog.clock_timestamp() AS posted_now
    INTO v_entry
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = NEW.tenant_id AND e.id = NEW.entry_id;

  SELECT l.account_role, l.fund_id, l.missionary_id, l.donor_restriction, l.restriction_key,
         l.debit_amount IS NOT NULL AS debit
    INTO v_line
    FROM private.accounting_entry_lines AS l
   WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.entry_id AND l.ordinal = NEW.ordinal;

  IF (v_entry.posted_now AND v_entry.origin = 'by_hand'
      AND v_entry.legal_entity_id = NEW.legal_entity_id
      AND v_entry.correction IS DISTINCT FROM 'adjustment') IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_subject_of_another_entry'
      USING ERRCODE = '23514';
  END IF;

  IF v_entry.correction = 'reversal' THEN
    IF NOT EXISTS (
      SELECT 1 FROM private.accounting_entry_subjects AS o
       WHERE o.tenant_id = NEW.tenant_id
         AND o.entry_id = v_entry.corrects_entry_id
         AND o.ordinal = NEW.ordinal
         AND o.in_kind = NEW.in_kind
         AND (o.act, o.file_id, o.gift_id, o.posted_gift_line_id, o.opening_line, o.terms_key,
              o.terms_version, o.given, o.valued)
           IS NOT DISTINCT FROM
             (NEW.act, NEW.file_id, NEW.gift_id, NEW.posted_gift_line_id, NEW.opening_line,
              NEW.terms_key, NEW.terms_version, NEW.given, NEW.valued)
    ) THEN
      RAISE EXCEPTION 'accounting_subject_not_of_the_undone_entry'
        USING ERRCODE = '23514';
    END IF;
  ELSIF ((NEW.act, v_line.account_role, v_line.debit) IN (
      ('condition_met', 'conditional_gift_liability', TRUE),
      ('condition_met', 'contribution_income', FALSE),
      ('condition_met', 'gift_in_kind_income', FALSE),
      ('agent_money_passed_on', 'agent_gift_liability', TRUE),
      ('gift_in_kind', 'gift_in_kind_income', FALSE),
      ('gift_from_history', 'contribution_income', FALSE),
      ('gift_from_history', 'gift_in_kind_income', FALSE),
      ('gift_from_history', 'conditional_gift_liability', FALSE),
      ('gift_from_history', 'agent_gift_liability', FALSE))) IS NOT TRUE
    OR v_line.account_role = (CASE WHEN NEW.in_kind THEN 'contribution_income'
      ELSE 'gift_in_kind_income' END)
    -- One act for the whole entry, and beside its own lines only the accounts that act uses.
    OR EXISTS (
      SELECT 1
        FROM private.accounting_entry_lines AS l
        LEFT JOIN private.accounting_entry_subjects AS s
          ON s.tenant_id = l.tenant_id AND s.entry_id = l.entry_id AND s.ordinal = l.ordinal
       WHERE l.tenant_id = NEW.tenant_id
         AND l.entry_id = NEW.entry_id
         AND CASE WHEN s.entry_id IS NOT NULL
               THEN (s.act, s.file_id) IS DISTINCT FROM (NEW.act, NEW.file_id)
               ELSE l.account_role <> ALL (CASE NEW.act
                 WHEN 'condition_met' THEN '{}'::TEXT[]
                 WHEN 'agent_money_passed_on' THEN CASE WHEN NEW.in_kind
                   THEN ARRAY['other_asset', 'property_and_equipment'] ELSE ARRAY['bank'] END
                 WHEN 'gift_in_kind' THEN ARRAY['expense', 'other_asset', 'property_and_equipment']
                 ELSE CASE WHEN NEW.in_kind AND v_line.account_role IN (
                     'agent_gift_liability', 'conditional_gift_liability')
                   THEN ARRAY['other_asset', 'property_and_equipment']
                   WHEN NEW.in_kind
                   THEN ARRAY['expense', 'other_asset', 'property_and_equipment']
                   ELSE ARRAY['bank', 'other_asset', 'expense', 'property_and_equipment'] END END) END)
    -- What leaves the liability of a gift line is the income of that same line.
    OR NEW.act = 'condition_met' AND (
      SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
        FROM private.accounting_entry_subjects AS s
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
       WHERE s.tenant_id = NEW.tenant_id
         AND s.entry_id = NEW.entry_id
         AND s.posted_gift_line_id IS NOT DISTINCT FROM NEW.posted_gift_line_id
         AND s.opening_line IS NOT DISTINCT FROM NEW.opening_line) <> 0 THEN
    RAISE EXCEPTION 'accounting_subject_does_not_fit_its_line'
      USING ERRCODE = '23514';
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM private.accounting_entry_subjects AS s
     WHERE s.tenant_id = NEW.tenant_id AND s.entry_id = NEW.entry_id AND s.ordinal < NEW.ordinal
  ) AND private.accounting_goods_and_days_hold(NEW.tenant_id, NEW.entry_id) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_subject_differs_from_its_gift'
      USING ERRCODE = '23514';
  END IF;

  -- What Giving says of the gifts today, line by line, and no gift twice: once for the entry.
  IF NEW.act = 'gift_from_history' AND v_entry.correction IS NULL AND NOT EXISTS (
    SELECT 1 FROM private.accounting_entry_subjects AS s
     WHERE s.tenant_id = NEW.tenant_id AND s.entry_id = NEW.entry_id AND s.ordinal < NEW.ordinal
  ) THEN
    -- Giving answers only for the organization that is entered, and at commit none may be.
    v_entered := pg_catalog.current_setting('app.current_tenant_id', TRUE);
    PERFORM pg_catalog.set_config('app.current_tenant_id', NEW.tenant_id::TEXT, TRUE);
    v_same := NOT EXISTS (
      SELECT 1
        FROM private.accounting_entry_subjects AS s
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
        LEFT JOIN (
          SELECT n.*
            FROM private.accounting_history_gifts(
                   NEW.tenant_id, NEW.legal_entity_id, v_entry.native_preparation, ARRAY(
                     SELECT DISTINCT o.gift_id FROM private.accounting_entry_subjects AS o
                      WHERE o.tenant_id = NEW.tenant_id AND o.entry_id = NEW.entry_id), NULL) AS h
           CROSS JOIN LATERAL pg_catalog.jsonb_to_recordset(h.lines) AS n(
                   posted_gift_line_id UUID, amount BIGINT, fund_id UUID, missionary_id UUID,
                   terms_key TEXT, terms_version BIGINT, account_role TEXT,
                   donor_restriction TEXT, restriction_key TEXT, in_kind BOOLEAN)
           WHERE h.state = 'gift_already_booked'
        ) AS n ON n.posted_gift_line_id = s.posted_gift_line_id
       WHERE s.tenant_id = NEW.tenant_id
         AND s.entry_id = NEW.entry_id
         AND (n.amount, n.fund_id, n.missionary_id, n.account_role, n.terms_key, n.terms_version,
              COALESCE(n.donor_restriction, 'not_applicable'), n.restriction_key, n.in_kind)
           IS DISTINCT FROM
             (l.credit_amount, l.fund_id, l.missionary_id, l.account_role, s.terms_key,
              s.terms_version, l.donor_restriction, l.restriction_key, s.in_kind));
    PERFORM pg_catalog.set_config('app.current_tenant_id', COALESCE(v_entered, ''), TRUE);

    IF NOT v_same THEN
      RAISE EXCEPTION 'accounting_subject_differs_from_its_gift'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  -- A gift from another system is compared above. Its undo asks what later moves left of it.
  IF NEW.posted_gift_line_id IS NOT NULL
     AND (NEW.act <> 'gift_from_history' OR v_entry.correction IS NOT NULL
            AND v_line.account_role IN ('conditional_gift_liability', 'agent_gift_liability'))
     AND ((SELECT pg_catalog.bool_and(s.amount > 0 OR s.stands_as <> 'liability'
                    AND (s.account_role, s.fund_id, s.missionary_id)
                      IS DISTINCT FROM (
                        CASE v_line.account_role WHEN 'gift_in_kind_income' THEN 'contribution_income'
                          ELSE v_line.account_role END, v_line.fund_id, v_line.missionary_id))
             FROM private.accounting_gift_standing(NEW.tenant_id, NEW.gift_id, '[]') AS s
            WHERE s.posted_gift_line_id = NEW.posted_gift_line_id) IS FALSE
          OR NEW.act <> 'gift_from_history' AND NOT EXISTS (
            SELECT 1
              FROM private.accounting_posted_terms(
                     NEW.tenant_id, NEW.legal_entity_id, NEW.gift_id, v_entry.posted_at) AS t
             WHERE t.posted_gift_line_id = NEW.posted_gift_line_id
               AND t.in_kind = NEW.in_kind
               AND t.fund_id = v_line.fund_id
               AND t.missionary_id IS NOT DISTINCT FROM v_line.missionary_id
               AND (v_line.account_role NOT IN ('contribution_income', 'gift_in_kind_income')
                    OR (t.donor_restriction, t.restriction_key)
                      IS NOT DISTINCT FROM (v_line.donor_restriction, v_line.restriction_key)))) THEN
    RAISE EXCEPTION 'accounting_subject_exceeds_its_gift'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.opening_line IS NOT NULL THEN
    SELECT o.missionary_id, o.gift_id, o.account_role, o.amount INTO v_opening
      FROM private.accounting_opening_standing(
             NEW.tenant_id, NEW.legal_entity_id, v_entry.native_preparation,
             ARRAY[NEW.opening_line]) AS o
     WHERE o.fund_id = v_line.fund_id;

    IF (v_opening.amount >= 0
        AND v_opening.missionary_id IS NOT DISTINCT FROM v_line.missionary_id
        AND v_opening.gift_id IS NOT DISTINCT FROM NEW.gift_id
        AND v_opening.account_role = CASE NEW.act WHEN 'condition_met'
          THEN 'conditional_gift_liability' ELSE 'agent_gift_liability' END) IS NOT TRUE THEN
      RAISE EXCEPTION 'accounting_subject_exceeds_its_gift'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NULL;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_subject_holds() FROM PUBLIC, anon, authenticated, service_role;
COMMENT ON FUNCTION private.accounting_subject_holds() IS
  'At commit: each line says truly what it is about, on the right side, and takes no more than its gift has (AL-3702).';
CREATE CONSTRAINT TRIGGER accounting_entry_subjects_hold
  AFTER INSERT ON private.accounting_entry_subjects
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION private.accounting_subject_holds();
ALTER TABLE private.accounting_entry_subjects
  ENABLE ALWAYS TRIGGER accounting_entry_subjects_hold;

CREATE FUNCTION private.accounting_named_lines_hold(
  p_tenant_id UUID, p_entry_id UUID, p_origin TEXT, p_correction TEXT, p_corrects_entry_id UUID)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
  SELECT NOT EXISTS (
           SELECT 1
             FROM private.accounting_entry_lines AS l
             LEFT JOIN private.accounting_entry_subjects AS s
               ON s.tenant_id = l.tenant_id AND s.entry_id = l.entry_id AND s.ordinal = l.ordinal
            WHERE l.tenant_id = p_tenant_id
              AND l.entry_id = p_entry_id
              AND (s.entry_id IS NOT NULL) <> (
                p_origin = 'by_hand'
                AND l.account_role = ANY (private.accounting_subject_roles())))
     AND NOT EXISTS (
           SELECT 1
             FROM private.accounting_entry_subjects AS s
             JOIN private.accounting_entries AS o
               ON o.tenant_id = s.tenant_id AND o.id = s.entry_id
            WHERE s.tenant_id = p_tenant_id
              AND s.entry_id = p_corrects_entry_id
              AND (p_correction IS DISTINCT FROM 'reversal' OR o.correction IS NOT NULL));
$$;
REVOKE ALL ON FUNCTION private.accounting_named_lines_hold(UUID, UUID, TEXT, TEXT, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_named_lines_hold(UUID, UUID, TEXT, TEXT, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_named_lines_hold(UUID, UUID, TEXT, TEXT, UUID) IS
  'Exactly the lines on the gift accounts of an entry by hand say which gift they are about, and only an exact reversal corrects them, once (AL-3702).';

CREATE FUNCTION private.accounting_named_evidence(p_entry private.accounting_entries)
RETURNS BOOLEAN LANGUAGE sql STABLE SET search_path = '' AS $$
  -- Most entries have no row, so ask that first: a restore check reads every entry. A row that
  -- is gone shows from the lines alone, because each line on the gift accounts needs one.
  SELECT CASE WHEN EXISTS (
       SELECT 1 FROM private.accounting_entry_subjects AS s
        WHERE s.tenant_id = (p_entry).tenant_id AND s.entry_id = (p_entry).id)
    THEN (p_entry).origin = 'by_hand'
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_entry_subjects AS s
        WHERE s.tenant_id = (p_entry).tenant_id
          AND s.entry_id = (p_entry).id
          AND (s.legal_entity_id = (p_entry).legal_entity_id
               AND s.content = private.accounting_subject_content(s)
               AND s.content_sha256 = pg_catalog.encode(
                 pg_catalog.sha256(pg_catalog.convert_to(s.content, 'UTF8')), 'hex')) IS NOT TRUE)
     AND NOT EXISTS (
       SELECT 1 FROM public.audit_logs AS a
        WHERE a.tenant_id = (p_entry).tenant_id
          AND a.resource_id = (p_entry).id::TEXT
          AND a.action = 'accounting_entry_posted'
          AND a.details ->> 'subjects_sha256' IS DISTINCT FROM
            private.accounting_subjects_digest((p_entry).tenant_id, (p_entry).id))
     AND private.accounting_goods_and_days_hold((p_entry).tenant_id, (p_entry).id)
    ELSE TRUE END
   AND ((p_entry).origin <> 'by_hand' OR private.accounting_named_lines_hold(
         (p_entry).tenant_id, (p_entry).id, (p_entry).origin, (p_entry).correction,
         (p_entry).corrects_entry_id));
$$;
REVOKE ALL ON FUNCTION private.accounting_named_evidence(private.accounting_entries) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_named_evidence(private.accounting_entries) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_named_evidence(private.accounting_entries) IS
  'During a restore, compare what the lines of an entry are about with their texts and the audit row (AL-3702).';

CREATE FUNCTION private.accounting_named_check(
  p_person tenant_guard.command_context, p_legal_entity_id UUID, p_asked JSONB,
  OUT refusals JSONB, OUT entry private.accounting_entries, OUT lines JSONB, OUT request JSONB,
  OUT preview_sha256 TEXT, OUT standing JSONB)
LANGUAGE plpgsql SET search_path = '' AS $$
DECLARE
  v_tenant_id UUID := (p_person).tenant_id;
  v_act TEXT := p_asked ->> 'act';
  v_books RECORD;
  v_built RECORD;
  v_check RECORD;
  v_role TEXT;
  v_subjects JSONB := '[]'::JSONB;
  v_own JSONB := '[]'::JSONB;
  v_in_kind BOOLEAN;
  v_wrong_asset BOOLEAN := FALSE;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || v_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended(v_tenant_id::TEXT, 2896)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || v_tenant_id::TEXT, 0)
  );
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_mapping:' || v_tenant_id::TEXT, 0)
  );

  lines := '[]'::JSONB;
  standing := '[]'::JSONB;
  SELECT * INTO v_books FROM private.accounting_books_state(v_tenant_id, p_legal_entity_id);

  IF v_books.state = 'native' THEN
    IF v_act IN ('condition_met', 'agent_money_passed_on') THEN
      SELECT * INTO v_built FROM private.accounting_moved_lines(
        v_tenant_id, p_legal_entity_id, v_books.native_preparation, p_asked);
      lines := v_built.lines;
      v_subjects := v_built.subjects;
      standing := v_built.standing;
      v_wrong_asset := v_built.wrong_asset;
      v_own := v_own || v_built.refusals;
      v_in_kind := v_built.in_kind;
    ELSIF v_act = 'gift_from_history' THEN
      SELECT * INTO v_built FROM private.accounting_history_lines(
        v_tenant_id, p_legal_entity_id, v_books.native_preparation, p_asked);
      lines := v_built.lines;
      v_subjects := v_built.subjects;
      v_own := v_own || v_built.refusals;
      v_in_kind := v_built.in_kind;

      IF p_asked #>> '{fee,account_id}' IS NOT NULL AND NOT EXISTS (
        SELECT 1 FROM private.accounting_accounts AS a
         WHERE a.tenant_id = v_tenant_id
           AND a.legal_entity_id = p_legal_entity_id
           AND a.native_preparation = v_books.native_preparation
           AND a.account_id = (p_asked #>> '{fee,account_id}')::UUID
           AND a.account_role = 'expense'
      ) THEN
        v_own := v_own || '[{"reason": "fee_account_does_not_fit"}]'::JSONB;
      END IF;
    ELSE
      lines := pg_catalog.jsonb_build_array(
        pg_catalog.jsonb_build_object(
          'ordinal', 1, 'account_id', p_asked ->> 'account_id', 'account_role', NULL,
          'debit_amount', p_asked -> 'amount', 'credit_amount', NULL,
          'fund_id', p_asked ->> 'fund_id', 'missionary_id', NULL, 'donor_restriction', NULL,
          'expense_function', p_asked ->> 'expense_function',
          'activity_region', p_asked ->> 'activity_region'),
        pg_catalog.jsonb_build_object(
          'ordinal', 2, 'account_id', NULL, 'account_role', 'gift_in_kind_income',
          'debit_amount', NULL, 'credit_amount', p_asked -> 'amount',
          'fund_id', p_asked ->> 'fund_id', 'missionary_id', NULL,
          'donor_restriction', p_asked ->> 'donor_restriction',
          'expense_function', NULL, 'activity_region', NULL)
          || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
            'restriction_key', p_asked ->> 'restriction_key')));
      v_subjects := '[{"ordinal": 2, "in_kind": true}]'::JSONB;
      v_own := v_own || (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 pg_catalog.jsonb_build_object('reason', t.problem) ORDER BY t.problem), '[]'::JSONB)
          FROM (
            SELECT CASE WHEN w.words IS NULL THEN w.name || '_missing'
                        WHEN pg_catalog.char_length(w.words) > 500 THEN w.name || '_too_long'
                        WHEN w.words ~ '[[:cntrl:]]' THEN w.name || '_malformed' END AS problem
              FROM (VALUES ('given', p_asked ->> 'given'), ('valued', p_asked ->> 'valued')
                   ) AS w(name, words)
          ) AS t
         WHERE t.problem IS NOT NULL);
      v_in_kind := TRUE;
    END IF;

    IF p_asked ->> 'account_id' IS NOT NULL THEN
      SELECT a.account_role INTO v_role
        FROM private.accounting_accounts AS a
       WHERE a.tenant_id = v_tenant_id
         AND a.legal_entity_id = p_legal_entity_id
         AND a.native_preparation = v_books.native_preparation
         AND a.account_id = (p_asked ->> 'account_id')::UUID;

      v_own := CASE
        WHEN v_role IS NULL THEN '[{"reason": "account_unknown"}]'::JSONB
        WHEN v_wrong_asset OR v_role <> ALL (CASE
          WHEN v_in_kind AND (v_act = 'agent_money_passed_on'
            OR lines @> '[{"account_role":"agent_gift_liability"}]'
            OR lines @> '[{"account_role":"conditional_gift_liability"}]')
            THEN ARRAY['other_asset', 'property_and_equipment']
          WHEN v_act = 'agent_money_passed_on' THEN ARRAY['bank']
          WHEN v_in_kind THEN ARRAY['expense', 'other_asset', 'property_and_equipment']
          ELSE ARRAY['bank', 'other_asset'] END)
          THEN '[{"reason": "account_does_not_fit"}]'::JSONB
        ELSE '[]'::JSONB END || v_own;
    END IF;
  END IF;

  IF p_asked ->> 'file_id' IS NOT NULL AND NOT EXISTS (
    SELECT 1 FROM private.stored_files AS f
     WHERE f.tenant_id = v_tenant_id
       AND f.kind = 'opening_evidence'
       AND f.id = (p_asked ->> 'file_id')::UUID
       AND (f.status = 'checked' AND f.created_by = (p_person).actor_id
              AND f.upload_ends_at > pg_catalog.clock_timestamp()
            OR f.status = 'ready' AND (
              EXISTS (
                SELECT 1 FROM private.accounting_opening_files AS o
                 WHERE o.tenant_id = v_tenant_id
                   AND o.legal_entity_id = p_legal_entity_id
                   AND o.file_id = f.id)
              OR EXISTS (
                SELECT 1 FROM private.accounting_entry_subjects AS s
                 WHERE s.tenant_id = v_tenant_id
                   AND s.legal_entity_id = p_legal_entity_id
                   AND s.file_kind = f.kind
                   AND s.file_id = f.id)))
  ) THEN
    v_own := v_own || '[{"reason": "file_unknown"}]'::JSONB;
  ELSIF pg_catalog.num_nonnulls(p_asked ->> 'file_id', p_asked ->> 'reference') = 0 THEN
    v_own := v_own || '[{"reason": "evidence_missing"}]'::JSONB;
  END IF;

  request := pg_catalog.jsonb_build_object(
    'entry_date', (p_asked ->> 'entry_date')::DATE,
    'entry_kind', p_asked ->> 'entry_kind',
    'reason', p_asked ->> 'reason',
    'reference', p_asked ->> 'reference',
    'correction', NULL,
    'corrects_entry_id', NULL,
    'posting_intent_id', NULL,
    'lines', lines,
    'subjects', (
      SELECT COALESCE(pg_catalog.jsonb_agg(s.subject || pg_catalog.jsonb_build_object(
               'act', v_act, 'given', p_asked ->> 'given', 'valued', p_asked ->> 'valued',
               'file_id', p_asked ->> 'file_id') ORDER BY s.place), '[]'::JSONB)
        FROM pg_catalog.jsonb_array_elements(v_subjects) WITH ORDINALITY AS s(subject, place)),
    'asked', p_asked);

  SELECT * INTO v_check
    FROM private.native_entry_check(
      v_tenant_id, p_legal_entity_id, 'by_hand', p_person, request);

  entry := v_check.entry;
  lines := v_check.lines;
  -- Core built these lines. When it could not build them all, its own refusal says why.
  refusals := v_own || (
    SELECT COALESCE(pg_catalog.jsonb_agg(r.refusal ORDER BY r.place), '[]'::JSONB)
      FROM pg_catalog.jsonb_array_elements(v_check.refusals) WITH ORDINALITY AS r(refusal, place)
     WHERE r.refusal ->> 'reason' NOT IN ('lines_missing', 'fund_unbalanced')
        OR v_own = '[]'::JSONB);
  preview_sha256 := CASE WHEN v_check.basis_sha256 IS NOT NULL THEN pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_array(
      v_check.basis_sha256, standing)::TEXT, 'UTF8')), 'hex') END;
END;
$$;
REVOKE ALL ON FUNCTION private.accounting_named_check(tenant_guard.command_context, UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_named_check(tenant_guard.command_context, UUID, JSONB) TO tenant_guard;
COMMENT ON FUNCTION private.accounting_named_check(tenant_guard.command_context, UUID, JSONB) IS
  'Build the entry a person asks for by naming its gift, ask everything an entry by hand is asked, and say what stands before and after (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.preview_named_entry(p_tenant_id UUID, p_legal_entity_id UUID, p_act JSONB)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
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
    FROM private.accounting_named_check(v_ctx, v_entity, private.accounting_named_asked(p_act));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preview_sha256', v_check.preview_sha256,
    'amount', (v_check.entry).amount,
    'refusals', v_check.refusals,
    'standing', v_check.standing,
    'named', private.accounting_named_shown(
      v_ctx.tenant_id, v_entity, (v_check.entry).native_preparation,
      v_check.request -> 'subjects', v_check.lines)
  ) || private.native_entry_shown(v_check.entry, v_check.lines);
END;
$$;

CREATE FUNCTION tenant_guard.post_named_entry(
  p_tenant_id UUID, p_legal_entity_id UUID, p_act JSONB, p_preview_sha256 TEXT, p_command_id UUID,
  p_correlation_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_asked JSONB;
  v_held RECORD;
  v_check RECORD;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');

  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required'
      USING ERRCODE = '25001';
  END IF;

  IF pg_catalog.num_nulls(p_preview_sha256, p_command_id, p_correlation_id) > 0 THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_asked := private.accounting_named_asked(p_act);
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

  SELECT e.id, e.legal_entity_id, e.origin, e.posted_by, e.request_sha256
    INTO v_held
    FROM private.accounting_entries AS e
   WHERE e.tenant_id = v_ctx.tenant_id
     AND e.command_id = p_command_id;

  IF FOUND THEN
    IF (v_held.legal_entity_id = v_entity
        AND v_held.origin = 'by_hand'
        AND v_held.posted_by = v_ctx.actor_id
        AND v_held.request_sha256 = pg_catalog.encode(
          pg_catalog.sha256(pg_catalog.convert_to(v_asked::TEXT, 'UTF8')), 'hex')) IS NOT TRUE THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'semantic_conflict');
    END IF;

    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'exact_replay',
      'tenant_id', v_ctx.tenant_id,
      'legal_entity_id', v_entity,
      'entry_id', v_held.id
    );
  END IF;

  SELECT * INTO v_check
    FROM private.accounting_named_check(v_ctx, v_entity, v_asked);

  IF v_check.refusals <> '[]'::JSONB THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'refused',
      'reason', v_check.refusals #>> '{0,reason}',
      'refusals', v_check.refusals
    );
  ELSIF v_check.preview_sha256 <> p_preview_sha256 THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'stale');
  END IF;

  IF EXISTS (
    SELECT 1 FROM private.stored_files AS f
     WHERE f.tenant_id = v_ctx.tenant_id
       AND f.id = (v_asked ->> 'file_id')::UUID
       AND f.status = 'checked'
  ) THEN
    PERFORM tenant_guard.keep_file(v_ctx, 'opening_evidence', (v_asked ->> 'file_id')::UUID);
  END IF;

  RETURN private.accounting_store_entry(
    v_check.entry, v_check.lines, v_ctx, v_check.request, p_command_id, p_correlation_id);
END;
$$;

CREATE FUNCTION tenant_guard.read_named_entry_choices(
  p_tenant_id UUID, p_legal_entity_id UUID, p_entry_id UUID, p_after_gift_id UUID)
RETURNS JSONB LANGUAGE plpgsql SECURITY DEFINER SET search_path = '' AS $$
DECLARE
  v_page INTEGER;
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
  v_entry RECORD;
  v_parts JSONB;
  v_gifts JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.manage_setup');
  v_page := 50;
  v_parts := '[]'::JSONB;
  v_gifts := '[]'::JSONB;

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  END IF;

  SELECT * INTO v_books FROM private.accounting_books_state(v_ctx.tenant_id, v_entity);

  IF v_books.state IS DISTINCT FROM 'native' THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'books_not_started');
  END IF;

  IF p_entry_id IS NOT NULL THEN
    SELECT e.origin, CASE WHEN i.posted_gift_id IS NOT NULL THEN ARRAY[i.posted_gift_id]
             ELSE ARRAY(
               SELECT DISTINCT s.gift_id
                 FROM private.accounting_entry_subjects AS s
                 JOIN private.accounting_entry_lines AS l
                   ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
                WHERE s.tenant_id = e.tenant_id
                  AND s.entry_id = e.id
                  AND s.act = 'gift_from_history'
                  AND l.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
                  AND e.correction IS NULL
                  AND NOT EXISTS (
                    SELECT 1 FROM private.accounting_entries AS u
                     WHERE u.tenant_id = e.tenant_id AND u.corrects_entry_id = e.id))
           END AS gift_ids
      INTO v_entry
      FROM private.accounting_entries AS e
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
       AND i.source_event = 'gift_posted'
     WHERE e.tenant_id = v_ctx.tenant_id
       AND e.legal_entity_id = v_entity
       AND e.native_preparation = v_books.native_preparation
       AND e.id = p_entry_id;

    IF NOT FOUND THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'entry_unknown');
    END IF;

    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'act', CASE p.account_role WHEN 'conditional_gift_liability' THEN 'condition_met'
               ELSE 'agent_money_passed_on' END,
             'gift_line_id', p.posted_gift_line_id,
             'opening_line', p.opening_line,
             'reference', p.gift_reference,
             'gift_date', p.gift_date,
             'fund_id', p.fund_id,
             'fund_name', f.name,
             'stands', p.amount,
             'toward_missionary', p.missionary_id IS NOT NULL,
             'in_kind', p.in_kind,
             'held_account_id', p.held_account_id,
             'terms_known', p.terms_known,
             'donor_restriction', p.donor_restriction,
             'restriction_key', p.restriction_key)
             ORDER BY p.opening_line, p.gift_date, p.posted_gift_id, n.line_number, p.fund_id),
             '[]'::JSONB)
      INTO v_parts
      FROM private.accounting_gift_parts(
             v_ctx.tenant_id, v_entity, v_books.native_preparation,
             v_entry.gift_ids, NULL, v_entry.origin = 'opening') AS p
      LEFT JOIN public.funds AS f
        ON f.tenant_id = v_ctx.tenant_id AND f.id = p.fund_id
      LEFT JOIN LATERAL (
        SELECT pg_catalog.min(o.ordinal) AS line_number
          FROM (
            SELECT u.covered_by_ordinal AS ordinal
              FROM private.accounting_coverage_units AS u
             WHERE u.tenant_id = v_ctx.tenant_id
               AND u.posted_gift_id = p.posted_gift_id
               AND u.posted_gift_line_id = p.posted_gift_line_id
            UNION ALL
            SELECT s.ordinal
              FROM private.accounting_entry_subjects AS s
             WHERE s.tenant_id = v_ctx.tenant_id
               AND s.entry_id = p_entry_id
               AND s.posted_gift_line_id = p.posted_gift_line_id
          ) AS o
      ) AS n ON TRUE
     WHERE p.amount > 0;
  ELSE
    WITH open AS MATERIALIZED (
      SELECT h.*, pg_catalog.row_number() OVER (ORDER BY h.gift_date, h.posted_gift_id) AS place
        FROM private.accounting_history_gifts(
               v_ctx.tenant_id, v_entity, v_books.native_preparation, NULL,
               'infinity'::DATE) AS h
    ), shown AS (
      SELECT o.* FROM open AS o
       WHERE o.place > COALESCE((
         SELECT a.place FROM open AS a WHERE a.posted_gift_id = p_after_gift_id), 0)
       ORDER BY o.place
       LIMIT v_page + 1
    )
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'gift_id', s.posted_gift_id,
             'date', s.gift_date,
             'amount', s.amount,
             'state', s.state,
             'entry_id', s.entry_id,
             'in_kind', s.lines @> '[{"in_kind": true}]',
             'requires_asset', s.lines @> '[{"in_kind": true, "account_role": "agent_gift_liability"}]'
               OR s.lines @> '[{"in_kind": true, "account_role": "conditional_gift_liability"}]',
             'funds', (
               SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                        'fund_id', l.fund_id, 'fund_name', f.name, 'amount', l.amount,
                        'toward_missionary', l.toward, 'terms_key', l.terms_key,
                        'terms_decided', l.decided, 'own_money', l.own_money) ORDER BY f.name, l.fund_id, l.toward),
                        '[]'::JSONB)
                 FROM (
                   SELECT n.fund_id, n.missionary_id IS NOT NULL AS toward, n.terms_key,
                          pg_catalog.bool_and(n.account_role IS NOT NULL) AS decided,
                          pg_catalog.bool_and((n.account_role = 'contribution_income'
                            AND n.donor_restriction = 'without_donor_restrictions') IS TRUE)
                            AS own_money,
                          pg_catalog.sum(n.amount)::BIGINT AS amount
                     FROM pg_catalog.jsonb_to_recordset(s.lines) AS n(
                            fund_id UUID, missionary_id UUID, amount BIGINT, terms_key TEXT,
                            account_role TEXT, donor_restriction TEXT)
                    GROUP BY 1, 2, 3
                 ) AS l
                 LEFT JOIN public.funds AS f
                   ON f.tenant_id = v_ctx.tenant_id AND f.id = l.fund_id))
             ORDER BY s.place), '[]'::JSONB)
      INTO v_gifts
      FROM shown AS s;
  END IF;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'parts', v_parts,
    'fee_funds', CASE WHEN p_entry_id IS NULL THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object('fund_id', f.fund_id, 'name', f.name)
               ORDER BY f.name COLLATE "C", f.fund_id), '[]'::JSONB)
        FROM pg_catalog.jsonb_to_recordset(private.accounting_cost_funds(
               v_ctx.tenant_id, v_entity)) AS f(fund_id UUID, name TEXT, usable BOOLEAN)
       WHERE f.usable) ELSE '[]'::JSONB END,
    'fee_fund_id', (SELECT v.content::JSONB #>> '{choices,native_books,processor_costs,fund_id}'
                      FROM private.accounting_policy_in_force(
                             v_ctx.tenant_id, v_entity, 'posted_contributions') AS v
                     WHERE p_entry_id IS NULL),
    'gifts', CASE WHEN pg_catalog.jsonb_array_length(v_gifts) > v_page
      THEN v_gifts OPERATOR(pg_catalog.-) v_page ELSE v_gifts END,
    'next_gift_id', CASE WHEN pg_catalog.jsonb_array_length(v_gifts) > v_page
      THEN v_gifts #> ARRAY[(v_page - 1)::TEXT, 'gift_id'] END
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.preview_named_entry(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.post_named_entry(UUID, UUID, JSONB, TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION tenant_guard.read_named_entry_choices(UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_named_entry(UUID, UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.post_named_entry(UUID, UUID, JSONB, TEXT, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION tenant_guard.read_named_entry_choices(UUID, UUID, UUID, UUID) TO authenticated;
COMMENT ON FUNCTION tenant_guard.preview_named_entry(UUID, UUID, JSONB) IS
  'Show a person the lines Core will post for a gift, what stands now and what will stand afterwards (AL-3702).';
COMMENT ON FUNCTION tenant_guard.post_named_entry(UUID, UUID, JSONB, TEXT, UUID, UUID) IS
  'Post one entry that names its gift, on the preview a person saw (AL-3702).';
COMMENT ON FUNCTION tenant_guard.read_named_entry_choices(UUID, UUID, UUID, UUID) IS
  'What a gift or the opening still holds in a liability, or which gifts of another system wait for an entry (AL-3702).';
RESET ROLE;

CREATE FUNCTION public.preview_named_entry(p_tenant_id UUID, p_legal_entity_id UUID, p_act JSONB)
RETURNS JSONB LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.preview_named_entry(p_tenant_id, p_legal_entity_id, p_act);
$$;
CREATE FUNCTION public.post_named_entry(
  p_tenant_id UUID, p_legal_entity_id UUID, p_act JSONB, p_preview_sha256 TEXT, p_command_id UUID,
  p_correlation_id UUID)
RETURNS JSONB LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.post_named_entry(
    p_tenant_id, p_legal_entity_id, p_act, p_preview_sha256, p_command_id, p_correlation_id);
$$;
CREATE FUNCTION public.read_named_entry_choices(
  p_tenant_id UUID, p_legal_entity_id UUID, p_entry_id UUID, p_after_gift_id UUID)
RETURNS JSONB LANGUAGE sql SECURITY INVOKER SET search_path = '' AS $$
  SELECT tenant_guard.read_named_entry_choices(
    p_tenant_id, p_legal_entity_id, p_entry_id, p_after_gift_id);
$$;
REVOKE ALL ON FUNCTION public.preview_named_entry(UUID, UUID, JSONB) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.post_named_entry(UUID, UUID, JSONB, TEXT, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
REVOKE ALL ON FUNCTION public.read_named_entry_choices(UUID, UUID, UUID, UUID) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_named_entry(UUID, UUID, JSONB) TO authenticated;
GRANT EXECUTE ON FUNCTION public.post_named_entry(UUID, UUID, JSONB, TEXT, UUID, UUID) TO authenticated;
GRANT EXECUTE ON FUNCTION public.read_named_entry_choices(UUID, UUID, UUID, UUID) TO authenticated;
COMMENT ON FUNCTION public.preview_named_entry(UUID, UUID, JSONB) IS
  'Show a person the lines Core will post for a gift, what stands now and what will stand afterwards (AL-3702).';
COMMENT ON FUNCTION public.post_named_entry(UUID, UUID, JSONB, TEXT, UUID, UUID) IS
  'Post one entry that names its gift, on the preview a person saw (AL-3702).';
COMMENT ON FUNCTION public.read_named_entry_choices(UUID, UUID, UUID, UUID) IS
  'What a gift or the opening still holds in a liability, or which gifts of another system wait for an entry (AL-3702).';

-- The writer, the check at commit, the restore check, what stands of a gift, the month-end list
-- and the entry's own page learn of the new rows. Everything else in them stays word for word.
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
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 1,
       $old$  v_built JSONB[] := '{}';
BEGIN$old$,
       $new$  v_built JSONB[] := '{}';
  v_subjects JSONB;
BEGIN$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 2,
       $old$     OR (p_origin <> 'source_fact'
         AND pg_catalog.jsonb_path_exists(p_request, '$.lines[*].missionary_id ? (@ != null)'))$old$,
       $new$     OR (p_origin <> 'source_fact'
         -- Only Core itself builds subjects. The gift's own entry says toward whom it was.
         AND NOT (p_origin = 'by_hand' AND pg_catalog.jsonb_exists(p_request, 'subjects'))
         AND pg_catalog.jsonb_path_exists(p_request, '$.lines[*].missionary_id ? (@ != null)'))$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 3,
       $old$    pg_catalog.sha256(pg_catalog.convert_to(p_request::TEXT, 'UTF8')), 'hex');$old$,
       $new$    pg_catalog.sha256(pg_catalog.convert_to(
      COALESCE(p_request -> 'asked', p_request)::TEXT, 'UTF8')), 'hex');$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 4,
       $old$      WHEN (p_origin = 'restriction_release') <> (v_original.origin = 'restriction_release')
        THEN '{"reason": "entry_is_release"}'::JSONB$old$,
       $new$      WHEN entry.correction = 'adjustment' AND EXISTS (
        SELECT 1 FROM private.accounting_entry_subjects AS s
         WHERE s.tenant_id = p_tenant_id AND s.entry_id = v_original.id)
        THEN '{"reason": "entry_is_named"}'::JSONB
      WHEN (p_origin = 'restriction_release') <> (v_original.origin = 'restriction_release')
        THEN '{"reason": "entry_is_release"}'::JSONB$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 5,
       $old$    ELSE p_request -> 'lines' END;
$old$,
       $new$    ELSE p_request -> 'lines' END;
  v_subjects := CASE WHEN p_origin <> 'by_hand' THEN NULL
    WHEN entry.correction = 'reversal' THEN (
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s) ORDER BY s.ordinal)
        FROM private.accounting_entry_subjects AS s
       WHERE s.tenant_id = p_tenant_id AND s.entry_id = v_original.id)
    ELSE p_request -> 'subjects' END;
$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 6,
       $old$      v_problem := CASE WHEN v_role IS NULL THEN 'account_unknown'
        ELSE$old$,
       $new$      v_problem := CASE WHEN v_role IS NULL THEN 'account_unknown'
        WHEN v_subjects IS NOT NULL AND v_role = ANY (private.accounting_subject_roles()) THEN NULL
        ELSE$new$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 7,
       $old$  v_found := v_found || private.native_restriction_problems(
    entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order'))$old$,
       $new$  v_found := private.accounting_named_problems(entry, lines, v_subjects,
    v_found || private.native_restriction_problems(
      entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order')))$new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 1,
       $old$  p_origin TEXT := v_entry.origin;
BEGIN$old$,
       $new$  p_origin TEXT := v_entry.origin;
  v_subjects TEXT;
BEGIN$new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 2,
       $old$  INSERT INTO public.audit_logs ($old$,
       $new$  v_subjects := private.accounting_store_subjects(v_entry, v_request);

  INSERT INTO public.audit_logs ($new$),
      ('private.accounting_store_entry(private.accounting_entries,jsonb,tenant_guard.command_context,jsonb,uuid,uuid)', 3,
       $old$           THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END
  );$old$,
       $new$           THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END
      || CASE WHEN v_subjects IS NOT NULL
           THEN pg_catalog.jsonb_build_object('subjects_sha256', v_subjects) ELSE '{}'::JSONB END
  );$new$),
      ('private.accounting_entry_complete()', 1,
       $old$       AND (private.native_entry_role_problem(l.account_role, NEW.origin) IS NOT NULL
            OR l.donor_restriction <> ALL (r.donor_restrictions)
            OR (l.missionary_id IS NOT NULL AND NEW.origin <> 'source_fact'))
  ) THEN$old$,
       $new$       AND (l.donor_restriction <> ALL (r.donor_restrictions)
            OR ((private.native_entry_role_problem(l.account_role, NEW.origin) IS NOT NULL
                 OR (l.missionary_id IS NOT NULL AND NEW.origin <> 'source_fact'))
                AND (NEW.origin <> 'by_hand'
                     OR l.account_role <> ALL (private.accounting_subject_roles()))))
  ) OR NOT private.accounting_named_lines_hold(
         NEW.tenant_id, NEW.id, NEW.origin, NEW.correction, NEW.corrects_entry_id) THEN$new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 1,
       $old$                AND i.source_event = 'gift_posted') AS has_entry$old$,
       $new$                AND i.source_event = 'gift_posted')
           -- For a gift from another system it is the entry by hand that names it.
           OR EXISTS (
             SELECT 1 FROM private.accounting_entry_subjects AS s
              WHERE s.tenant_id = p_tenant_id
                AND s.gift_id = p_posted_gift_id
                AND s.act = 'gift_from_history') AS has_entry$new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 2,
       $old$       AND o.balance <> 0
  ), sorted AS ($old$,
       $new$       AND o.balance <> 0
     UNION ALL
    -- Entries by hand that name the gift, or the liability the opening holds for it.
    SELECT s.posted_gift_line_id,
           CASE WHEN l.account_role IN ('contribution_income', 'gift_in_kind_income')
             THEN 'named_income' ELSE l.account_role END,
           l.fund_id, l.missionary_id, l.donor_restriction,
           COALESCE(l.credit_amount, -l.debit_amount)
      FROM private.accounting_entry_subjects AS s
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = s.tenant_id AND l.entry_id = s.entry_id AND l.ordinal = s.ordinal
     WHERE s.tenant_id = p_tenant_id
       AND s.gift_id = ANY (ARRAY(
         SELECT pg_catalog.unnest(ARRAY[g.id, g.donation_id])
           FROM public.posted_gifts AS g
          WHERE g.tenant_id = p_tenant_id AND g.id = p_posted_gift_id))
  ), sorted AS ($new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 3,
       $old$IN ('contribution_income', 'refund', 'dispute') THEN 'revenue'$old$,
       $new$IN ('contribution_income', 'refund', 'dispute', 'named_income') THEN 'revenue'$new$),
      ('private.accounting_gift_standing(uuid,uuid,jsonb)', 4,
       $old$     -- Revenue of a gift from before the opening is in the net assets of the opening, which
     -- names no gift, so only what the opening holds as a liability can be told.
     AND (s.has_entry OR s.stands_as = 'liability')
   GROUP BY 1, 2, 3, 4, 5, 6
  HAVING pg_catalog.sum(s.net) <> 0;$old$,
       $new$   GROUP BY 1, 2, 3, 4, 5, 6
  HAVING pg_catalog.sum(s.net) <> 0
     -- Revenue of a gift from before the opening is in the net assets of the opening, which
     -- names no gift, so only what the opening holds as a liability can be told. Unless a
     -- condition was met since: that entry says what income it brought. A refund may have
     -- taken more than that, out of the net assets of the opening.
     AND (pg_catalog.bool_and(s.has_entry OR s.stands_as = 'liability')
          OR pg_catalog.bool_or(s.account_role = 'named_income') AND pg_catalog.sum(s.net) > 0);$new$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $old$ p.part #>> '{moves_to,free}' = 'false'
      ) THEN
        v_reason := 'opening_restriction_unknown';$old$,
       $new$ p.part #>> '{moves_to,free}' = 'false'
      -- What comes back goes where its refund or loss took it from, once that one is booked.
      ) AND v_fact.event NOT IN ('refund_returned', 'dispute_won_after_loss')
        AND NOT private.accounting_named_restriction_known(
          p_tenant_id, p_legal_entity_id, opening_date, approved_at, v_fact.posted_gift_id,
          v_known -> 'turns', v_fact.refund_id, v_known -> 'lines') THEN
        v_reason := 'opening_restriction_unknown';$new$),
      ('private.native_line_restrictions(uuid,uuid,bigint,text,uuid)', 1,
       $old$     AND g.id = CASE WHEN i.gift_intent_id IS NULL THEN i.id ELSE i.gift_intent_id END
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
           g.intent_content::JSONB #> '{eligibility,lines}') AS a(answer)$old$,
       $new$     AND g.id = CASE
       WHEN i.gift_intent_id IS NOT NULL THEN i.gift_intent_id
       -- What comes back to a gift of the opening goes where its refund took it from.
       WHEN i.source_event IN ('refund_returned', 'dispute_won_after_loss')
            AND i.returns_intent_id IS NOT NULL THEN i.returns_intent_id
       ELSE i.id END
   -- A gift of the opening has no entry of its own, so its refund carries the terms.
   CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(COALESCE(
           g.intent_content::JSONB #> '{eligibility,lines}',
           NULLIF(g.intent_content::JSONB -> 'terms', 'null'::JSONB))) AS a(answer)$new$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $old$             CASE
               WHEN (a.entry).origin = 'by_hand' THEN $old$,
       $new$             private.accounting_named_evidence(a.entry) AND CASE
               WHEN (a.entry).origin = 'by_hand' THEN $new$),
      ('private.accounting_entry_restrictions_complete()', 1,
       $old$           AND l.restriction_key IS NOT NULL
           AND (NEW.origin <> 'fund_transfer'$old$,
       $new$           AND l.restriction_key IS NOT NULL
           -- A gift line brings the restriction it was booked with, and its own check asks for it.
           AND NOT EXISTS (
             SELECT 1 FROM private.accounting_entry_subjects AS s
              WHERE s.tenant_id = l.tenant_id
                AND s.entry_id = l.entry_id
                AND s.ordinal = l.ordinal
                AND s.posted_gift_line_id IS NOT NULL)
           AND (NEW.origin <> 'fund_transfer'$new$),
      ('private.accounting_line_terms(jsonb)', 1,
       $old$  IF (p_snapshot -> 'allocation' ->> 'state' = 'as_intake'
      AND ($old$,
       $new$  -- A gift from another system had no intake here, and its import kept no words.
  IF ((p_snapshot -> 'allocation' ->> 'state' = 'as_intake'
       OR p_snapshot #>> '{donor_terms,evidence,kind}' = 'import_row')
      AND ($new$),
      ('private.accounting_terms_sets(uuid,uuid,date)', 1,
       $old$      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = d.tenant_id$old$,
       $new$      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = d.tenant_id$new$),
      ('tenant_guard.decide_accounting_donor_terms(uuid,uuid,uuid,text,bigint,text,text,text,text,uuid,uuid,text,date)', 1,
       $old$    WHEN v_line.line_id IS NULL THEN 'terms_not_found'$old$,
       $new$    -- Without a gift there are no words to read, but Finance can say what one will mean.
    -- Nobody records a gift by hand to a Fund that Asym keeps for itself.
    WHEN v_line.line_id IS NULL
         AND (p_terms_key = 'no_words_saved' AND v_fund.id IS NOT NULL AND NOT EXISTS (
           SELECT 1 FROM public.funds AS f
            WHERE f.tenant_id = v_ctx.tenant_id AND f.id = v_fund.id
              AND f.fund_kind = 'system')) IS NOT TRUE
      THEN 'terms_not_found'$new$),
      ('tenant_guard.decide_accounting_donor_terms(uuid,uuid,uuid,text,bigint,text,text,text,text,uuid,uuid,text,date)', 2,
       $old$    WHEN v_line.can_be_read IS NOT TRUE THEN 'words_not_shown'$old$,
       $new$    WHEN v_line.can_be_read IS FALSE THEN 'words_not_shown'$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 1,
       $old$  WITH opening AS ($old$,
       $new$  WITH history AS MATERIALIZED (
    SELECT h.posted_gift_id, h.amount, h.state
      FROM private.accounting_history_gifts(
             p_tenant_id, p_legal_entity_id, p_native_preparation, NULL,
             (p_month + INTERVAL '1 month')::DATE) AS h
  ), opening AS ($new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 2,
       $old$    SELECT g.id, g.gift_date, g.amount, g.currency,
$old$,
       $new$    SELECT g.id, g.gift_date, COALESCE(h.amount, g.amount) AS amount, g.currency, h.state,
$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 3,
       $old$      FROM public.posted_gifts AS g
      LEFT JOIN public.payment_account_bindings AS b$old$,
       $new$      FROM public.posted_gifts AS g
      LEFT JOIN history AS h ON h.posted_gift_id = g.id
      LEFT JOIN public.payment_account_bindings AS b$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 4,
       $old$       AND NOT g.recorded_outside_asym
$old$,
       $new$       AND (h.posted_gift_id IS NOT NULL OR NOT g.recorded_outside_asym
$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 5,
       $old$            AND s.action = 'imported_void')
  )$old$,
       $new$            AND s.action = 'imported_void'))
  )$new$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 6,
       $old$'state', k.kind)$old$,
       $new$'state', COALESCE(f.state, k.kind))$new$),
      ('tenant_guard.read_accounting_entry(uuid,uuid,uuid)', 1,
       $old$    'content_sha256', v_entry.content_sha256,
    'posted_at'$old$,
       $new$    'named', (
      SELECT private.accounting_named_shown(
               v_ctx.tenant_id, v_entity, v_entry.native_preparation,
               pg_catalog.jsonb_agg(pg_catalog.to_jsonb(s)), (
                 SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l))
                   FROM private.accounting_entry_lines AS l
                  WHERE l.tenant_id = v_ctx.tenant_id AND l.entry_id = v_entry.id))
        FROM private.accounting_entry_subjects AS s
       WHERE s.tenant_id = v_ctx.tenant_id AND s.entry_id = v_entry.id
      HAVING pg_catalog.count(*) > 0
    ),
    'content_sha256', v_entry.content_sha256,
    'posted_at'$new$),
      ('tenant_guard.open_opening_file(uuid,uuid)', 1,
       $old$          AND f.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     ) THEN$old$,
       $new$          AND f.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     ) AND NOT EXISTS (
       SELECT 1 FROM private.accounting_entry_subjects AS s
        WHERE s.tenant_id = v_ctx.tenant_id
          AND s.file_kind = 'opening_evidence'
          AND s.file_id = p_file_id
          AND s.legal_entity_id = ANY (authz.assignment_legal_entities(v_ctx.assignment_id))
     ) THEN$new$)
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

    IF starts_with(change.target, 'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
    EXECUTE v_definition;
    RESET ROLE;
  END LOOP;
END;
$patch$;

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;
COMMIT;
NOTIFY pgrst, 'reload schema';
