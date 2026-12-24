-- AL-3702 (group 5, first part: 7.3 and the first half of 7.1): a person
-- decides how gifts under each distinct set of donor terms in a Fund are booked.
--
-- 1. private.accounting_line_terms(snapshot): which set of terms one posted
--    gift line belongs to, read from what Giving froze with it (AL-695). A set
--    is one Fund and the digest of the words the donor was shown, or one Fund
--    and no_words_saved. A monthly payment takes the words of its sign-up.
--    The answer is NULL, so the gift waits and nobody can decide it here, when
--    the line is not the donor's own (staff changed or chose the split), when
--    the payment cannot be matched to one line of the sign-up, for a gift
--    toward a missionary, and for a line from before AL-695.
--    no_words_saved holds what a donor knew by the Fund's name at most: a Fund
--    without a public note, and a page or a sign-up from before checkout showed
--    words. It is a set of its own and never joins a set with words.
-- 2. private.accounting_terms_decisions: the decisions on each set, appended.
--    One says with or without donor restrictions, conditional or unconditional,
--    the organization's own or held as an agent, with who, when and why. The
--    newest version is in force. It keeps no copy of the words: the books hold
--    no second record of a donor's terms (books-of-record). It names them by
--    their digest and by one posted line that carries them, which never changes.
-- 3. private.accounting_gift_line_terms(...), replaced: it answers from the
--    decision in force for exactly that line's set, with the set and the version
--    of the decision, and NULL without one. The
--    answer for a fee-cover line stays. It never reads the class the
--    organization gave its Fund.
-- 4. private.accounting_terms_sets(...): the sets of a Legal Entity with the
--    words, and the number and sum of posted gifts under them that are not in
--    the books. It leaves out what private.accounting_mapping_waiting leaves
--    out (AL-1055): gifts recorded outside Asym, voids, written-off gifts, test
--    payments in production and gifts with a posting intent; and gifts that no
--    online payment brought, which wait for another reason. A gift staff moved
--    to a missionary's Fund counts for that missionary there, and not here. One
--    moved between two other Funds stays under the words its donor saw. The row
--    without a Fund counts the lines that belong to no set.
--    When the Fund is a missionary's now, it returns neither words nor money.
-- 5. tenant_guard.read_accounting_donor_terms (accounting.view) and
--    tenant_guard.decide_accounting_donor_terms (accounting.confirm_policy and
--    a fresh staff proof, as confirming the accounting policy), with their
--    public wrappers. A decision names the set and the version it replaces.
--
-- Who keeps the books is not asked: the terms decide the same effect (AL-1053)
-- for Core's ledger and for a connected one. Only the count of waiting gifts
-- starts at the opening date where Core's ledger has one.
--
-- Nothing posts. A gift that already has a posting intent keeps it, whatever is
-- decided later. A decided conditional gift, and one held as an agent, still
-- wait, because the confirmed policy does not cover them yet.
--
-- Expand only: nothing is backfilled and no existing row changes.
--
-- Locks. A decision locks, in this order: the tenant row FOR SHARE, the
-- caller's assignment FOR SHARE, accounting_policy of the organization
-- (exclusive), the Fund FOR KEY SHARE, then the key-share locks of the foreign
-- keys. An admission and a release read the terms after they hold
-- accounting_policy (shared), so they see all of a decision or nothing of it.
-- Giving takes none of these advisory locks. No gift and no Legal Entity is
-- locked by a command.
-- This file itself takes SHARE ROW EXCLUSIVE on public.tenants,
-- public.accounting_roots, public.funds and public.posted_gift_lines while the
-- empty table is created. lock_timeout = '5s' stops rather than queue behind
-- traffic.
--
-- Recovery. A second run stops at the first CREATE FUNCTION (42723) and changes
-- nothing. This file has committed when this read-only check is true:
--   SELECT to_regclass('private.accounting_terms_decisions') IS NOT NULL;
-- Down: rollback_20270357352000_al3702_donor_terms.sql, which refuses while any
-- decision exists.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.accounting_line_terms(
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
BEGIN
  IF (p_snapshot -> 'allocation' ->> 'state' = 'as_intake'
      AND p_snapshot -> 'identity' ->> 'kind' = 'fund'
      AND p_snapshot -> 'identity' ->> 'fund_kind' <> 'missionary'
      AND p_snapshot -> 'identity' ->> 'missionary_id' IS NULL) IS NOT TRUE THEN
    RETURN;
  END IF;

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
END;
$$;

ALTER FUNCTION private.accounting_line_terms(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_line_terms(JSONB)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.accounting_line_terms(JSONB) TO postgres;

COMMENT ON FUNCTION private.accounting_line_terms(JSONB) IS
  'The set of donor terms a posted gift line belongs to: the digest of the words the donor was shown, no_words_saved, or NULL when nobody can say from the line alone. The words are NULL once they were taken off the line (AL-3702).';

CREATE TABLE private.accounting_terms_decisions (
  tenant_id UUID NOT NULL
    REFERENCES public.tenants (id) ON DELETE RESTRICT,
  legal_entity_id UUID NOT NULL,
  fund_id UUID NOT NULL,
  terms_key TEXT NOT NULL
    CONSTRAINT accounting_terms_decisions_key_check
      CHECK (terms_key = 'no_words_saved' OR terms_key ~ '^[0-9a-f]{64}$'),
  version BIGINT NOT NULL
    CONSTRAINT accounting_terms_decisions_version_check CHECK (version >= 1),
  replaces_version BIGINT NOT NULL
    CONSTRAINT accounting_terms_decisions_lineage_check CHECK (replaces_version = version - 1),
  read_from_line_id UUID NOT NULL,
  donor_restriction TEXT NOT NULL
    CONSTRAINT accounting_terms_decisions_restriction_check
      CHECK (donor_restriction IN ('with_donor_restrictions', 'without_donor_restrictions')),
  support_condition TEXT NOT NULL
    CONSTRAINT accounting_terms_decisions_condition_check
      CHECK (support_condition IN ('conditional', 'unconditional')),
  held_as TEXT NOT NULL
    CONSTRAINT accounting_terms_decisions_held_as_check CHECK (held_as IN ('own', 'agent')),
  reason TEXT NOT NULL
    CONSTRAINT accounting_terms_decisions_reason_check CHECK (
      reason ~ '[^[:space:]]' AND reason !~ '[[:cntrl:]]' AND pg_catalog.char_length(reason) <= 500
    ),
  decided_at TIMESTAMPTZ NOT NULL,
  decided_by UUID NOT NULL,
  decided_by_assignment_id UUID NOT NULL,
  command_id UUID NOT NULL,
  PRIMARY KEY (tenant_id, legal_entity_id, fund_id, terms_key, version),
  CONSTRAINT accounting_terms_decisions_command_key UNIQUE (tenant_id, command_id),
  CONSTRAINT accounting_terms_decisions_root_fk
    FOREIGN KEY (tenant_id, legal_entity_id)
    REFERENCES public.accounting_roots (tenant_id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_terms_decisions_fund_fk
    FOREIGN KEY (tenant_id, fund_id, legal_entity_id)
    REFERENCES public.funds (tenant_id, id, legal_entity_id) ON DELETE RESTRICT,
  CONSTRAINT accounting_terms_decisions_line_fk
    FOREIGN KEY (tenant_id, read_from_line_id)
    REFERENCES public.posted_gift_lines (tenant_id, id) ON DELETE RESTRICT
);

ALTER TABLE private.accounting_terms_decisions OWNER TO postgres;
ALTER TABLE private.accounting_terms_decisions ENABLE ROW LEVEL SECURITY;
ALTER TABLE private.accounting_terms_decisions FORCE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE private.accounting_terms_decisions
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT SELECT, INSERT ON TABLE private.accounting_terms_decisions TO tenant_guard;

CREATE POLICY tenant_guard_isolation ON private.accounting_terms_decisions
  FOR ALL TO tenant_guard
  USING (tenant_id = (SELECT tenant_guard.current_tenant_id()))
  WITH CHECK (tenant_id = (SELECT tenant_guard.current_tenant_id()));

CREATE TRIGGER accounting_terms_decisions_no_mutate
  BEFORE UPDATE OR DELETE ON private.accounting_terms_decisions
  FOR EACH ROW
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_terms_decisions
  ENABLE ALWAYS TRIGGER accounting_terms_decisions_no_mutate;

CREATE TRIGGER accounting_terms_decisions_no_truncate
  BEFORE TRUNCATE ON private.accounting_terms_decisions
  FOR EACH STATEMENT
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE private.accounting_terms_decisions
  ENABLE ALWAYS TRIGGER accounting_terms_decisions_no_truncate;

COMMENT ON TABLE private.accounting_terms_decisions IS
  'How gifts under one set of donor terms in a Fund are booked, one appended row per decision. It holds the digest of the words and one posted line that carries them, never the words, an amount or a donor (AL-3702).';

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
      SELECT v.donor_restriction, v.support_condition, v.held_as, v.terms_key, v.version
        FROM private.accounting_terms_decisions AS v
       WHERE NOT l.is_fee_cover
         AND l.missionary_id IS NULL
         AND v.tenant_id = l.tenant_id
         AND v.legal_entity_id = l.legal_entity_id
         AND v.fund_id = l.fund_id
         AND v.terms_key = (SELECT t.terms_key FROM private.accounting_line_terms(l.purpose_snapshot) AS t)
       ORDER BY v.version DESC
       LIMIT 1
    ) AS d ON true
   WHERE l.tenant_id = p_tenant_id
     AND l.posted_gift_id = p_posted_gift_id;
$$;

CREATE FUNCTION private.accounting_terms_sets(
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
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  RETURN QUERY
  WITH held AS (
    SELECT CASE WHEN t.terms_key IS NOT NULL THEN l.fund_id END AS fund_id,
           t.terms_key, t.words, l.posted_gift_id, g.currency, l.amount + c.corrected AS amount
      FROM public.posted_gifts AS g
      JOIN public.posted_gift_lines AS l
        ON l.tenant_id = g.tenant_id AND l.posted_gift_id = g.id
      JOIN public.funds AS f
        ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
     CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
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
     WHERE g.tenant_id = p_tenant_id
       AND g.legal_entity_id = p_legal_entity_id
       AND g.posting_kind = 'online_intake'
       AND NOT g.recorded_outside_asym
       AND (p_from IS NULL OR g.gift_date >= p_from)
       AND NOT l.is_fee_cover
       AND l.missionary_id IS NULL
       AND f.missionary_id IS NULL
       AND l.amount + c.corrected > 0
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
         SELECT 1 FROM public.posted_gift_successors AS s
           JOIN private.posted_gift_line_targets AS n
             ON n.tenant_id = s.tenant_id AND n.id = s.posted_gift_line_id
          WHERE s.tenant_id = l.tenant_id
            AND s.posted_gift_id = l.posted_gift_id
            AND s.posted_gift_line_id = l.id
            AND s.action = 'fund_correction'
            AND n.missionary_id IS NOT NULL)
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS i
          WHERE i.tenant_id = g.tenant_id
            AND i.posted_gift_id = g.id)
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

ALTER FUNCTION private.accounting_terms_sets(UUID, UUID, DATE) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_terms_sets(UUID, UUID, DATE)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_terms_sets(UUID, UUID, DATE) TO tenant_guard;

CREATE FUNCTION private.accounting_terms_line(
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
BEGIN
  IF (p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::UUID) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_tenant_not_entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT l.id, p_terms_key = 'no_words_saved' OR t.words IS NOT NULL
    INTO line_id, can_be_read
    FROM public.posted_gift_lines AS l
   CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
   WHERE l.tenant_id = p_tenant_id
     AND l.legal_entity_id = p_legal_entity_id
     AND l.fund_id = p_fund_id
     AND NOT l.is_fee_cover
     AND t.terms_key = p_terms_key
   LIMIT 1;
END;
$$;

ALTER FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_terms_line(UUID, UUID, UUID, TEXT) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.read_accounting_donor_terms(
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
             'words', l.words,
             'words_state', CASE WHEN l.terms_key = 'no_words_saved' THEN 'none_saved'
                                 WHEN l.words IS NULL THEN 'removed'
                                 ELSE 'shown' END,
             'waiting', l.waiting,
             'decisions', l.decisions)
           ORDER BY l.decisions <> '[]'::JSONB, pg_catalog.lower(l.fund_name) NULLS LAST,
                    l.fund_id, l.terms_key = 'no_words_saved', l.terms_key)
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
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_donor_terms(UUID, UUID) TO authenticated;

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
      AND (p_terms_key = 'no_words_saved' OR p_terms_key ~ '^[0-9a-f]{64}$')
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

REVOKE ALL ON FUNCTION tenant_guard.decide_accounting_donor_terms(
  UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.decide_accounting_donor_terms(
  UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID
) TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.read_accounting_donor_terms(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.read_accounting_donor_terms(p_tenant_id, p_legal_entity_id);
$$;

ALTER FUNCTION public.read_accounting_donor_terms(UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.read_accounting_donor_terms(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.read_accounting_donor_terms(UUID, UUID) TO authenticated;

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
  p_correlation_id UUID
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
    p_command_id, p_correlation_id
  );
$$;

ALTER FUNCTION public.decide_accounting_donor_terms(
  UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID
) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.decide_accounting_donor_terms(
  UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID
) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.decide_accounting_donor_terms(
  UUID, UUID, UUID, TEXT, BIGINT, TEXT, TEXT, TEXT, TEXT, UUID, UUID
) TO authenticated;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
