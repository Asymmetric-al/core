-- EXPAND-EXCEPTION: The function REVOKEs clear default PUBLIC grants on new functions, whose callers are granted again in the same transaction. The checks on private.accounting_entries.origin and private.accounting_entry_lines.restriction_key are replaced by wider ones in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 Both checks go on tables that are empty: the same transaction refuses to go on when it finds an entry. No entity can have books in Asym yet, so nobody waits for the locks.
-- AL-3702 (native fund accounting, tasks 7.1 and 7.2, second part): move money from one
-- Fund to another without changing what its donors asked.
--
-- 1. A transfer is one entry of one entity, origin fund_transfer: out of a Fund and into
--    another one, on one bank account and on the new account "Moved between Funds"
--    (role fund_transfer, class transfer). Each Fund balances by itself. The account and
--    the bank add up to nothing for the entity, so its totals don't change.
-- 2. Restricted money keeps its restriction. The Fund that gets it holds it under
--    fund:<Fund whose donors wrote the terms>:<their key>, and a line of the opening keeps
--    its own key. private.native_restriction_ends(...) reads how it ends from the decision
--    on those terms, so a new decision counts wherever the money is. Money that comes back
--    has its first key again.
-- 3. Restricted money goes only to a Fund whose own donors restrict money that ends in the
--    same way and on the same day (else fund_terms_differ), and only when a person who may
--    decide donor terms says that both ask for the same (same_terms; else
--    terms_not_compared or terms_need_decider). The entry's reason carries why and the
--    audit log that it was said. Core can't compare the words: they hold the Fund's name,
--    so those of two Funds are never equal. Money that goes back needs none of this.
-- 4. What is refused besides: more than the restriction holds on that day or a later one
--    (restriction_short, the limit of a release), more than the Fund's share of the bank
--    account (fund_share_short), money that the Fund needs for its other restrictions, holds
--    under a condition or for others, or owes another Fund (fund_money_restricted; when a
--    restriction moves, promises, disputed gifts at the processor and fees that no free money
--    paid don't count against it, because no restriction bears a fee),
--    restricted money given toward missionaries (missionary_money_stays), because a line of
--    the books doesn't say whose it is, and a Fund of a missionary or of the system. So no
--    transfer lends money without a word.
-- 5. A transfer is undone by its exact reversal, under the same limits. It can't be
--    adjusted. A reversal that would take restricted money to another Fund again, where
--    nobody compared the terms for it, is refused (transfer_again): that is a new transfer.
-- 6. The rights are those that exist: accounting.manage_setup moves money, and
--    accounting.confirm_policy too when it is restricted. Who says that two Funds ask for
--    the same proves who they are again, as whoever decides donor terms does. Where the
--    organization asks for a second person nobody moves money yet, as for entries by hand.
-- 7. The check after a restore asks a transfer for its shape again, names it by the amount
--    that moved, and lets Finance settle a lost one, as an entry by hand.
--
-- Not in here: loans between Funds, money of other accounts than a bank account, and the
-- balance of a missionary.
--
-- A preparation of books that was saved before this file has no account for the new role.
-- It can't be approved any more (preparation_out_of_date) and the form adds the account.
-- private.native_books_can_start still answers no, so no books have started.
--
-- Functions that change in one place are read, changed where the text is as expected, and
-- written back. A text that differs stops the file.
--
-- Locks. A transfer takes the locks of a release in their order and no new one. This file
-- takes ACCESS EXCLUSIVE on private.accounting_entries and private.accounting_entry_lines.
-- lock_timeout = '5s' stops rather than queue behind traffic.
--
-- The application before this change can't read the chart of accounts with the new role: the
-- accounting page says that the chart couldn't load until the new application is live. All
-- else keeps working.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind
-- and can run again as it is. After a run that committed, a second run stops at the first
-- text that is no longer as expected, or earlier with 23514 when an entry exists, and
-- changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.native_transfer_entry(jsonb)') IS NOT NULL;
-- Down: rollback_20270357366841_al3702_fund_transfers.sql, which refuses while an entry
-- exists. Roll the application back first.

BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_entries, private.accounting_entry_lines IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'books have started; give each chart an account for moves between Funds first'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

ALTER TABLE private.accounting_entries
  DROP CONSTRAINT accounting_entries_origin_check,
  ADD CONSTRAINT accounting_entries_origin_check
    CHECK (origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release', 'fund_transfer'));

ALTER TABLE private.accounting_entry_lines
  DROP CONSTRAINT accounting_entry_lines_restriction_check,
  ADD CONSTRAINT accounting_entry_lines_restriction_check CHECK (
    (donor_restriction = 'with_donor_restrictions') = (restriction_key IS NOT NULL)
    AND (restriction_key IS NULL OR restriction_key
      ~ '^((fund:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:)?(missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'));

COMMENT ON COLUMN private.accounting_entry_lines.restriction_key IS
  'Which donor restriction of the Fund this line belongs to: the set of donor terms of the gift, fund: with the Fund whose donors wrote them and those terms when the money came from another Fund, or opening: with the line of the opening package. Every line with donor restrictions has one, and no other line. The balance of a restriction is the sum of its lines and is stored nowhere (AL-3702).';

CREATE FUNCTION private.native_moved_restriction(
  p_from_fund_id UUID,
  p_restriction_key TEXT,
  p_to_fund_id UUID
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN p_restriction_key LIKE 'opening:%' THEN p_restriction_key
           WHEN p_restriction_key LIKE 'fund:%' THEN
             CASE WHEN p_restriction_key LIKE 'fund:' || p_to_fund_id::TEXT || ':%'
               THEN pg_catalog.substr(p_restriction_key, 43)
               ELSE p_restriction_key END
           ELSE 'fund:' || p_from_fund_id::TEXT || ':' || p_restriction_key
         END;
$$;
ALTER FUNCTION private.native_moved_restriction(UUID, TEXT, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_moved_restriction(UUID, TEXT, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_moved_restriction(UUID, TEXT, UUID) TO tenant_guard;

COMMENT ON FUNCTION private.native_moved_restriction(UUID, TEXT, UUID) IS
  'The key that a donor restriction has in the Fund its money goes to. It names the Fund whose donors wrote the terms, however often the money moves, and is the first key again when the money is back there. A line of the opening keeps its key (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_restriction_ends(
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
  WITH decided AS (
    SELECT DISTINCT ON (d.fund_id, d.terms_key)
           d.fund_id, d.terms_key, d.version,
           d.donor_restriction = 'with_donor_restrictions' AS restricted, d.ends_by, d.ends_on
      FROM private.accounting_terms_decisions AS d
     WHERE d.tenant_id = p_tenant_id
       AND d.legal_entity_id = p_legal_entity_id
     ORDER BY d.fund_id, d.terms_key, d.version DESC
  )
  SELECT k.fund_id, k.restriction_key, d.version, d.restricted, d.ends_by, d.ends_on, NULL::TEXT
    FROM decided AS d
   CROSS JOIN LATERAL (VALUES
     (d.fund_id, d.terms_key),
     (NULL::UUID, private.native_moved_restriction(d.fund_id, d.terms_key, NULL))
   ) AS k(fund_id, restriction_key)
  UNION ALL
  SELECT NULL::UUID, 'opening:' || l.line, NULL::BIGINT, TRUE,
         CASE WHEN l.perpetual THEN 'never'
              WHEN l.ends_on IS NOT NULL AND l.date_alone THEN 'date'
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

COMMENT ON FUNCTION private.native_restriction_ends(UUID, UUID, BIGINT) IS
  'How each donor restriction ends, one reading for all sources: the newest decision on donor terms, for the Fund of those donors and for any Fund that their money moved to, and the restricted lines of the opening package. ends_on is the last day the restriction lasts. A row without a Fund is about a restriction that keeps its key wherever its money is (AL-3702).';

CREATE FUNCTION private.native_transfer_entry(p_transfer JSONB)
RETURNS JSONB
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  c_uuid CONSTANT TEXT := '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';
  v_valid BOOLEAN := pg_catalog.jsonb_typeof(p_transfer) = 'object';
  v_restriction TEXT;
BEGIN
  IF v_valid THEN
    v_valid := p_transfer - ARRAY['entry_date', 'entry_kind', 'reason', 'reference', 'account_id',
                                  'from_fund_id', 'to_fund_id', 'restriction_key', 'amount',
                                  'same_terms'] = '{}'::JSONB
      AND p_transfer ->> 'entry_kind' IN ('ordinary', 'adjusting')
      AND p_transfer ->> 'account_id' ~ c_uuid
      AND p_transfer ->> 'from_fund_id' ~ c_uuid
      AND p_transfer ->> 'to_fund_id' ~ c_uuid
      AND p_transfer ->> 'from_fund_id' <> p_transfer ->> 'to_fund_id'
      AND (p_transfer ->> 'restriction_key'
           ~ '^((fund:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:)?(missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
          ) IS NOT FALSE
      AND p_transfer ->> 'amount' ~ '^[1-9][0-9]{0,12}$'
      AND pg_catalog.jsonb_typeof(p_transfer -> 'same_terms') = 'boolean';
  END IF;

  IF v_valid IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_entry_invalid'
      USING ERRCODE = '22023';
  END IF;

  v_restriction := CASE WHEN p_transfer ->> 'restriction_key' IS NULL
    THEN 'without_donor_restrictions' ELSE 'with_donor_restrictions' END;

  RETURN pg_catalog.jsonb_build_object(
    'entry_date', p_transfer -> 'entry_date',
    'entry_kind', p_transfer -> 'entry_kind',
    'reason', p_transfer -> 'reason',
    'reference', p_transfer -> 'reference',
    'same_terms', p_transfer -> 'same_terms',
    'lines', pg_catalog.jsonb_build_array(
      pg_catalog.jsonb_build_object(
        'account_role', 'fund_transfer',
        'fund_id', p_transfer -> 'from_fund_id',
        'debit_amount', p_transfer -> 'amount',
        'donor_restriction', v_restriction,
        'restriction_key', p_transfer -> 'restriction_key'),
      pg_catalog.jsonb_build_object(
        'account_id', p_transfer -> 'account_id',
        'account_role', 'bank',
        'fund_id', p_transfer -> 'from_fund_id',
        'credit_amount', p_transfer -> 'amount'),
      pg_catalog.jsonb_build_object(
        'account_id', p_transfer -> 'account_id',
        'account_role', 'bank',
        'fund_id', p_transfer -> 'to_fund_id',
        'debit_amount', p_transfer -> 'amount'),
      pg_catalog.jsonb_build_object(
        'account_role', 'fund_transfer',
        'fund_id', p_transfer -> 'to_fund_id',
        'credit_amount', p_transfer -> 'amount',
        'donor_restriction', v_restriction,
        'restriction_key', private.native_moved_restriction(
          (p_transfer ->> 'from_fund_id')::UUID, p_transfer ->> 'restriction_key',
          (p_transfer ->> 'to_fund_id')::UUID))));
END;
$$;
ALTER FUNCTION private.native_transfer_entry(JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_transfer_entry(JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_transfer_entry(JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_transfer_entry(JSONB) IS
  'The entry that a move between two Funds is: four lines, out of one Fund and into the other, on one bank account and on the account for moves between Funds. The restriction goes along (AL-3702).';

CREATE FUNCTION private.native_transfer_entry_holds(p_entry private.accounting_entries)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
    WHEN (p_entry).correction IS NOT NULL THEN
      (p_entry).correction = 'reversal' AND NOT EXISTS (
        SELECT 1 FROM private.accounting_entries AS o
         WHERE o.tenant_id = (p_entry).tenant_id
           AND o.id = (p_entry).corrects_entry_id
           AND o.origin <> 'fund_transfer')
    ELSE (
      SELECT pg_catalog.count(*) = 4
             AND pg_catalog.bool_and(l.donor_restriction = o.donor_restriction)
               FILTER (WHERE l.account_role = 'fund_transfer')
             -- Whose money it is, no line says, so none of it moves.
             AND pg_catalog.bool_and(l.restriction_key IS NULL
                                     OR l.restriction_key !~ '^(fund:[^:]+:)?missionary:')
             AND pg_catalog.count(*) FILTER (
               WHERE l.account_role = 'fund_transfer' AND l.debit_amount IS NOT NULL) = 1
             AND pg_catalog.count(*) FILTER (
               WHERE l.account_role = 'fund_transfer' AND l.credit_amount = o.debit_amount
                 AND l.fund_id <> o.fund_id
                 AND l.restriction_key IS NOT DISTINCT FROM private.native_moved_restriction(
                   o.fund_id, o.restriction_key, l.fund_id)) = 1
             AND pg_catalog.count(DISTINCT l.account_id) FILTER (WHERE l.account_role = 'bank') = 1
             AND pg_catalog.count(*) FILTER (
               WHERE l.account_role = 'bank' AND l.credit_amount = o.debit_amount
                 AND l.fund_id = o.fund_id) = 1
        FROM private.accounting_entry_lines AS o
        JOIN private.accounting_entry_lines AS l
          ON l.tenant_id = o.tenant_id AND l.entry_id = o.entry_id
       WHERE o.tenant_id = (p_entry).tenant_id AND o.entry_id = (p_entry).id
         AND o.account_role = 'fund_transfer' AND o.debit_amount IS NOT NULL)
  END;
$$;
ALTER FUNCTION private.native_transfer_entry_holds(private.accounting_entries) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_transfer_entry_holds(private.accounting_entries)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.native_transfer_entry_holds(private.accounting_entries) IS
  'Whether an entry that moves money between two Funds has the shape of one, with its restriction in the Fund that gets it, or takes such a move back. The database asks it when the entry is stored, and the check after a restore asks it again. What may rightly change later is not asked: the terms of the two Funds, and what they hold (AL-3702).';

CREATE FUNCTION private.native_transfer_compares(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT,
  p_lines JSONB
)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM pg_catalog.jsonb_to_recordset(p_lines) AS o(
             account_role TEXT, debit_amount BIGINT, restriction_key TEXT)
      JOIN pg_catalog.jsonb_to_recordset(p_lines) AS i(
             account_role TEXT, fund_id UUID, credit_amount BIGINT)
        ON i.account_role = 'fund_transfer' AND i.credit_amount IS NOT NULL
     WHERE o.account_role = 'fund_transfer' AND o.debit_amount IS NOT NULL
       AND o.restriction_key NOT LIKE 'fund:' || i.fund_id::TEXT || ':%'
       AND NOT EXISTS (
         SELECT 1
           FROM private.accounting_entry_lines AS l
           JOIN private.accounting_entries AS e
             ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
          WHERE l.tenant_id = p_tenant_id
            AND l.fund_id = i.fund_id
            AND l.restriction_key = o.restriction_key
            AND e.legal_entity_id = p_legal_entity_id
            AND e.native_preparation = p_native_preparation
            AND e.origin = 'opening'));
$$;
ALTER FUNCTION private.native_transfer_compares(UUID, UUID, BIGINT, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_transfer_compares(UUID, UUID, BIGINT, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_transfer_compares(UUID, UUID, BIGINT, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_transfer_compares(UUID, UUID, BIGINT, JSONB) IS
  'Whether a move takes restricted money to a Fund whose donors did not write its terms, so that somebody has to compare them. Money without a restriction and money that goes back where its donors gave it need nothing (AL-3702).';

CREATE FUNCTION private.native_transfer_problems(
  p_entry private.accounting_entries,
  p_lines JSONB,
  p_same_terms BOOLEAN,
  p_person tenant_guard.command_context
)
RETURNS JSONB[]
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_found JSONB[] := ARRAY[]::JSONB[];
  v_moved RECORD;
  v_end RECORD;
  v_compares BOOLEAN;
BEGIN
  IF p_entry.origin <> 'fund_transfer' THEN
    RETURN v_found;
  END IF;

  SELECT o.fund_id AS from_fund, i.fund_id AS to_fund, o.restriction_key AS key,
         o.debit_amount AS amount
    INTO v_moved
    FROM pg_catalog.jsonb_to_recordset(p_lines) AS o(
           account_role TEXT, fund_id UUID, debit_amount BIGINT, restriction_key TEXT)
    JOIN pg_catalog.jsonb_to_recordset(p_lines) AS i(
           account_role TEXT, fund_id UUID, credit_amount BIGINT)
      ON i.account_role = 'fund_transfer' AND i.credit_amount IS NOT NULL
   WHERE o.account_role = 'fund_transfer' AND o.debit_amount IS NOT NULL;

  v_compares := private.native_transfer_compares(
    p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation, p_lines);

  -- Undoing an undo, or a way back, would take the money out again without the question.
  IF v_compares AND p_entry.correction IS NOT NULL AND NOT EXISTS (
    SELECT 1
      FROM private.accounting_entries AS o
     WHERE o.tenant_id = p_entry.tenant_id
       AND o.id = p_entry.corrects_entry_id
       AND o.correction IS NULL
       AND private.native_transfer_compares(
             o.tenant_id, o.legal_entity_id, o.native_preparation, (
             SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l))
               FROM private.accounting_entry_lines AS l
              WHERE l.tenant_id = o.tenant_id AND l.entry_id = o.id))
  ) THEN
    v_found := pg_catalog.array_append(v_found, '{"reason": "transfer_again"}'::JSONB);
  END IF;

  IF v_compares AND p_entry.correction IS NULL THEN
    SELECT n.restricted, n.ends_by, n.ends_on INTO v_end
      FROM private.native_restriction_ends(
        p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation) AS n
     WHERE n.restriction_key = v_moved.key
       AND COALESCE(n.fund_id, v_moved.from_fund) = v_moved.from_fund;

    v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
      'reason', CASE
        WHEN v_moved.key LIKE 'missionary:%' THEN 'missionary_money_stays'
        WHEN v_end.restricted IS FALSE THEN 'terms_do_not_restrict'
        WHEN v_end.ends_by IS NULL THEN 'end_not_decided'
        WHEN NOT EXISTS (
          SELECT 1
            FROM private.native_restriction_ends(
              p_entry.tenant_id, p_entry.legal_entity_id, p_entry.native_preparation) AS n
           WHERE n.restricted
             AND n.ends_by = v_end.ends_by
             AND n.ends_on IS NOT DISTINCT FROM v_end.ends_on
             AND n.restriction_key NOT LIKE 'missionary:%'
             AND (n.fund_id = v_moved.to_fund
                  OR n.restriction_key LIKE 'opening:%'
                     AND EXISTS (
                       SELECT 1
                         FROM private.accounting_entry_lines AS l
                         JOIN private.accounting_entries AS e
                           ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
                        WHERE l.tenant_id = p_entry.tenant_id
                          AND l.fund_id = v_moved.to_fund
                          AND l.restriction_key = n.restriction_key
                          AND e.legal_entity_id = p_entry.legal_entity_id
                          AND e.native_preparation = p_entry.native_preparation
                          AND e.origin = 'opening'))
        ) THEN 'fund_terms_differ'
        WHEN ('accounting.confirm_policy'
              = ANY (authz.assignment_capabilities((p_person).assignment_id))) IS NOT TRUE
          THEN 'terms_need_decider'
        WHEN NOT p_same_terms THEN 'terms_not_compared'
      END));
  END IF;

  v_found := v_found || ARRAY(
    SELECT pg_catalog.jsonb_build_object(
             'reason', 'fund_share_short', 'fund_id', a.fund_id,
             'amount', GREATEST(s.lowest, 0))
      FROM pg_catalog.jsonb_to_recordset(p_lines) AS a(
             account_id UUID, account_role TEXT, fund_id UUID, credit_amount BIGINT)
     CROSS JOIN LATERAL (
       SELECT pg_catalog.min(r.balance) AS lowest
         FROM (
           SELECT d.day, pg_catalog.sum(d.amount) OVER (ORDER BY d.day) AS balance
             FROM (
               SELECT p_entry.entry_date AS day, 0::BIGINT AS amount
               UNION ALL
               SELECT e.entry_date, COALESCE(l.debit_amount, -l.credit_amount)
                 FROM private.accounting_entry_lines AS l
                 JOIN private.accounting_entries AS e
                   ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
                WHERE l.tenant_id = p_entry.tenant_id
                  AND l.account_id = a.account_id
                  AND l.fund_id = a.fund_id
             ) AS d
         ) AS r
        WHERE r.day >= p_entry.entry_date
     ) AS s
     WHERE a.account_role = 'bank' AND a.credit_amount > s.lowest
  );

  -- What is above zero for each need counts, so one that was overdrawn hides no other.
  -- When a restriction moves, promises and what the processor holds back cover the others
  -- too, and so do fees that no money without a restriction has paid: no restriction bears them.
  v_found := v_found || ARRAY(
    WITH changes AS (
      SELECT e.entry_date AS day,
             CASE WHEN l.account_role IN (
                    'bank', 'undeposited_funds', 'processor_clearing', 'payout_in_transit',
                    'promise_receivable', 'processor_dispute_receivable') THEN NULL
                  WHEN l.restriction_key IS NULL AND l.account_role NOT IN (
                    'conditional_gift_liability', 'agent_gift_liability', 'due_to_other_funds')
                    THEN 'fees'
                  ELSE COALESCE(l.restriction_key, l.account_role) END AS need,
             pg_catalog.sum(COALESCE(l.credit_amount, -l.debit_amount)) AS amount
        FROM private.accounting_entry_lines AS l
        JOIN private.accounting_entries AS e
          ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
       WHERE l.tenant_id = p_entry.tenant_id
         AND l.fund_id = v_moved.from_fund
         AND e.legal_entity_id = p_entry.legal_entity_id
         AND e.native_preparation = p_entry.native_preparation
         AND (l.account_role IN ('bank', 'undeposited_funds', 'processor_clearing',
                                 'payout_in_transit', 'conditional_gift_liability',
                                 'agent_gift_liability', 'due_to_other_funds')
              OR l.restriction_key IS NOT NULL
                 AND l.restriction_key IS DISTINCT FROM v_moved.key
              OR v_moved.key IS NOT NULL
                 AND (l.account_role IN ('promise_receivable', 'processor_dispute_receivable')
                      OR l.donor_restriction = 'without_donor_restrictions'
                         AND l.account_role IN (
                           'processor_fee', 'dispute_fee', 'contribution_income', 'refund',
                           'dispute', 'other_income', 'fund_transfer',
                           'net_assets_without_donor_restrictions')))
       GROUP BY 1, 2
    ), needs AS (
      SELECT c.day, c.need,
             GREATEST(CASE WHEN c.need = 'fees' THEN -1 ELSE 1 END
                      * pg_catalog.sum(c.amount) OVER (PARTITION BY c.need ORDER BY c.day), 0)
               AS held
        FROM changes AS c
       WHERE c.need IS NOT NULL
    ), steps AS (
      SELECT p_entry.entry_date AS day, 0::NUMERIC AS cash, 0::NUMERIC AS needed
      UNION ALL
      SELECT c.day, -c.amount, 0 FROM changes AS c WHERE c.need IS NULL
      UNION ALL
      SELECT n.day, CASE WHEN n.need = 'fees' THEN n.change ELSE 0 END,
             CASE WHEN n.need = 'fees' THEN 0 ELSE n.change END
        FROM (SELECT h.day, h.need,
                     h.held - pg_catalog.lag(h.held, 1, 0::NUMERIC)
                                OVER (PARTITION BY h.need ORDER BY h.day) AS change
                FROM needs AS h) AS n
    )
    SELECT pg_catalog.jsonb_build_object(
             'reason', 'fund_money_restricted', 'fund_id', v_moved.from_fund,
             'amount', GREATEST(s.lowest, 0))
      FROM (
        SELECT pg_catalog.min(r.cash - r.needed) AS lowest
          FROM (
            SELECT d.day,
                   pg_catalog.sum(d.cash) OVER (ORDER BY d.day) AS cash,
                   pg_catalog.sum(d.needed) OVER (ORDER BY d.day) AS needed
              FROM steps AS d
          ) AS r
         WHERE r.day >= p_entry.entry_date AND r.needed > 0
      ) AS s
     WHERE v_moved.amount > s.lowest
  );

  RETURN v_found;
END;
$$;
ALTER FUNCTION private.native_transfer_problems(private.accounting_entries, JSONB, BOOLEAN, tenant_guard.command_context) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_transfer_problems(private.accounting_entries, JSONB, BOOLEAN, tenant_guard.command_context)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_transfer_problems(private.accounting_entries, JSONB, BOOLEAN, tenant_guard.command_context) TO tenant_guard;

COMMENT ON FUNCTION private.native_transfer_problems(private.accounting_entries, JSONB, BOOLEAN, tenant_guard.command_context) IS
  'What would refuse a move between two Funds besides the limit of a restriction: terms that differ or that nobody who may decide them compared, restricted money given toward missionaries, a share of the bank account that is too small on that day or a later one, and money that the Fund needs for its other restrictions, holds under a condition or for others, or owes another Fund. Money that a processor still holds counts as money of the Fund. When a restriction moves, promises, disputed gifts that the processor holds back and fees that no money without a restriction has paid count as cover for the others. A reversal has the same limits and no question about terms, so it is refused where it would take restricted money to another Fund again (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

-- Each change names a function, the text it has, the text it gets, and how often it is there.
DO $change$
DECLARE
  change RECORD;
  v_text TEXT;
BEGIN
  FOR change IN SELECT c.*, p.oid AS changed
                  FROM (VALUES
    (1, 'private.accounting_account_roles()',
$old$      (28, 'dispute_fee', 'expense', 'debit', 'without', FALSE, '6010', 'Dispute fees')
$old$,
$new$      (28, 'dispute_fee', 'expense', 'debit', 'without', FALSE, '6010', 'Dispute fees'),
      (29, 'fund_transfer', 'transfer', 'credit', 'either', FALSE, '4950', 'Moved between Funds')
$new$, 1),
    (2, 'private.native_entry_role_problem(text,text)',
$old$           WHEN p_origin <> 'by_hand' THEN NULL
$old$,
$new$           WHEN p_origin = 'fund_transfer' THEN
             CASE WHEN p_account_role NOT IN ('bank', 'fund_transfer') THEN 'not_a_transfer_account' END
           WHEN p_origin <> 'by_hand' THEN NULL
           WHEN p_account_role = 'fund_transfer' THEN 'fund_transfer_account'
$new$, 1),
    (3, 'private.native_origin_of_correction(uuid,uuid,jsonb)',
$old$  SELECT CASE WHEN p_entry ->> 'correction' = 'reversal' AND EXISTS (
           SELECT 1 FROM private.accounting_entries AS e
            WHERE e.tenant_id = p_tenant_id
              AND e.legal_entity_id = p_legal_entity_id
              AND e.id = CASE WHEN p_entry ->> 'corrects_entry_id'
                    ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (p_entry ->> 'corrects_entry_id')::UUID END
              AND e.origin = 'restriction_release')
         THEN 'restriction_release' ELSE 'by_hand' END;
$old$,
$new$  SELECT COALESCE(CASE WHEN p_entry ->> 'correction' = 'reversal' THEN (
           SELECT e.origin FROM private.accounting_entries AS e
            WHERE e.tenant_id = p_tenant_id
              AND e.legal_entity_id = p_legal_entity_id
              AND e.id = CASE WHEN p_entry ->> 'corrects_entry_id'
                    ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (p_entry ->> 'corrects_entry_id')::UUID END
              AND e.origin IN ('restriction_release', 'fund_transfer'))
         END, 'by_hand');
$new$, 1),
    (4, 'private.native_entry_request_within(jsonb,integer)',
$old$                               'lines', 'other_order'] = '{}'::JSONB
$old$,
$new$                               'lines', 'other_order', 'same_terms'] = '{}'::JSONB
      AND COALESCE(pg_catalog.jsonb_typeof(p_entry -> 'same_terms'), 'null') IN ('boolean', 'null')
$new$, 1),
    (5, 'private.native_entry_request_within(jsonb,integer)',
$old$                       ~ '^((missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
$old$,
$new$                       ~ '^((fund:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:)?(missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
$new$, 1),
    (6, 'private.native_entry_request_within(jsonb,integer)',
$old$         THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END;
$old$,
$new$         THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
    || CASE WHEN (p_entry ->> 'same_terms')::BOOLEAN
         THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END;
$new$, 1),
    (7, 'private.native_release_entry(jsonb)',
$old$        ~ '^((missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
$old$,
$new$        ~ '^((fund:[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}:)?(missionary:)?(no_words_saved|[0-9a-f]{64})|opening:[1-9][0-9]{0,8})$'
$new$, 1),
    (8, 'private.native_restriction_problems(private.accounting_entries,jsonb,boolean)',
$old$  IF p_entry.origin NOT IN ('by_hand', 'restriction_release') THEN
$old$,
$new$  IF p_entry.origin NOT IN ('by_hand', 'restriction_release', 'fund_transfer') THEN
$new$, 1),
    (9, 'private.native_restriction_problems(private.accounting_entries,jsonb,boolean)',
$old$             ordinal INTEGER, account_role TEXT, fund_id UUID, donor_restriction TEXT,
             restriction_key TEXT)
     WHERE (l.donor_restriction = 'with_donor_restrictions' OR l.restriction_key IS NOT NULL)
$old$,
$new$             ordinal INTEGER, account_role TEXT, fund_id UUID, donor_restriction TEXT,
             restriction_key TEXT, credit_amount BIGINT)
     WHERE (l.donor_restriction = 'with_donor_restrictions' OR l.restriction_key IS NOT NULL)
       -- A transfer brings the restriction into the Fund that gets the money.
       AND (p_entry.origin <> 'fund_transfer' OR p_entry.correction IS NOT NULL
            OR l.credit_amount IS NULL)
$new$, 1),
    (10, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$p_origin IN ('by_hand', 'restriction_release')$old$,
$new$p_origin IN ('by_hand', 'restriction_release', 'fund_transfer')$new$, 4),
    (11, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$     OR (p_origin = 'restriction_release' AND p_request ->> 'correction' = 'adjustment') THEN
$old$,
$new$     OR (p_origin <> 'fund_transfer' AND pg_catalog.jsonb_exists(p_request, 'same_terms'))
     OR (p_origin IN ('restriction_release', 'fund_transfer')
         AND p_request ->> 'correction' = 'adjustment') THEN
$new$, 1),
    (12, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$        THEN '{"reason": "entry_is_release"}'::JSONB
$old$,
$new$        THEN '{"reason": "entry_is_release"}'::JSONB
      WHEN (p_origin = 'fund_transfer') <> (v_original.origin = 'fund_transfer')
        THEN '{"reason": "entry_is_transfer"}'::JSONB
$new$, 1),
    (13, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$         AND (p_origin <> 'by_hand' OR f.fund_kind <> 'system')
$old$,
$new$         AND (p_origin NOT IN ('by_hand', 'fund_transfer') OR f.fund_kind <> 'system')
$new$, 1),
    (14, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$    entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order'));
$old$,
$new$    entry, lines, pg_catalog.jsonb_exists(p_request, 'other_order'))
    || private.native_transfer_problems(
      entry, lines, pg_catalog.jsonb_exists(p_request, 'same_terms'), p_person);
$new$, 1),
    (15, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$    ) || CASE WHEN p_origin = 'restriction_release' THEN pg_catalog.jsonb_build_object(
$old$,
$new$    ) || CASE WHEN p_origin IN ('restriction_release', 'fund_transfer') THEN pg_catalog.jsonb_build_object(
$new$, 1),
    (16, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$            WHERE l.restriction_key = n.restriction_key
              AND l.fund_id = COALESCE(n.fund_id, l.fund_id))
$old$,
$new$            WHERE (l.restriction_key = n.restriction_key
                   OR p_origin = 'fund_transfer' AND n.fund_id IS NOT NULL)
              AND l.fund_id = COALESCE(n.fund_id, l.fund_id))
$new$, 1),
    (17, 'private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)',
$old$            OR entry.amount > a.second_approver_amount_cents)
$old$,
$new$            OR entry.amount / CASE WHEN p_origin = 'fund_transfer' THEN 2 ELSE 1 END
               > a.second_approver_amount_cents)
$new$, 1),
    (18, 'private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)',
$old$      'amount', v_entry.amount,
$old$,
$new$      'amount', v_entry.amount / CASE WHEN p_origin = 'fund_transfer' THEN 2 ELSE 1 END,
$new$, 1),
    (19, 'private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)',
$old$     OR (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release')) IS NOT TRUE
$old$,
$new$     OR (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release',
                      'fund_transfer')) IS NOT TRUE
$new$, 1),
    (20, 'private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)',
$old$     OR (p_origin IN ('by_hand', 'restriction_release') AND p_basis_sha256 IS NULL)
$old$,
$new$     OR (p_origin IN ('by_hand', 'restriction_release', 'fund_transfer') AND p_basis_sha256 IS NULL)
$new$, 1),
    (21, 'private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)',
$old$           THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
$old$,
$new$           THEN '{"other_order": true}'::JSONB ELSE '{}'::JSONB END
      || CASE WHEN pg_catalog.jsonb_exists(v_request, 'same_terms')
                    AND private.native_transfer_compares(
                      p_tenant_id, p_legal_entity_id, v_entry.native_preparation, v_check.lines)
           THEN '{"same_terms": true}'::JSONB ELSE '{}'::JSONB END
$new$, 1),
    (22, 'private.accounting_entry_restrictions_complete()',
$old$  IF NEW.origin <> 'restriction_release' AND EXISTS (
$old$,
$new$  IF (NEW.origin = 'fund_transfer' OR v_origin = 'fund_transfer')
     AND (NEW.origin IS DISTINCT FROM COALESCE(v_origin, NEW.origin)
          OR NEW.correction = 'adjustment') THEN
    RAISE EXCEPTION 'accounting_entry_is_transfer'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.origin = 'fund_transfer' AND private.native_transfer_entry_holds(NEW) IS NOT TRUE THEN
    RAISE EXCEPTION 'accounting_transfer_malformed'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.origin <> 'restriction_release' AND EXISTS (
$new$, 1),
    (23, 'private.accounting_entry_restrictions_complete()',
$old$           AND l.restriction_key IS NOT NULL
      ) AS r
     WHERE NOT private.native_restriction_is_known(
$old$,
$new$           AND l.restriction_key IS NOT NULL
           AND (NEW.origin <> 'fund_transfer' OR NEW.correction IS NOT NULL
                OR l.credit_amount IS NULL)
      ) AS r
     WHERE NOT private.native_restriction_is_known(
$new$, 1),
    (24, 'private.native_books_waiting_for(uuid,uuid,bigint,uuid)',
$old$           ) THEN 'preparation_out_of_date' END,
$old$,
$new$           ) OR private.accounting_chart_problem(
             p.content::JSONB #> '{answers,chart}') IS NOT NULL
             THEN 'preparation_out_of_date' END,
$new$, 1),
    (25, 'tenant_guard.read_accounting_entries(uuid,uuid,date,uuid,uuid,uuid,text)',
$old$  IF (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release')) IS FALSE THEN
$old$,
$new$  IF (p_origin IN ('by_hand', 'opening', 'source_fact', 'restriction_release',
                   'fund_transfer')) IS FALSE THEN
$new$, 1),
    (26, 'tenant_guard.read_accounting_entries(uuid,uuid,date,uuid,uuid,uuid,text)',
$old$             'amount', s.amount,
$old$,
$new$             'amount', s.amount / CASE WHEN s.origin = 'fund_transfer' THEN 2 ELSE 1 END,
$new$, 1),
    (27, 'tenant_guard.read_accounting_entry(uuid,uuid,uuid)',
$old$    'amount', v_entry.amount,
$old$,
$new$    'amount', v_entry.amount / CASE WHEN v_entry.origin = 'fund_transfer' THEN 2 ELSE 1 END,
$new$, 1),
    (28, 'private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)',
$old$                    AND o.origin IN ('source_fact', 'restriction_release'))
$old$,
$new$                    AND o.origin IN ('source_fact', 'restriction_release', 'fund_transfer'))
               WHEN (a.entry).origin = 'fund_transfer'
                 THEN private.native_transfer_entry_holds(a.entry)
$new$, 1),
    (29, 'private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)',
$old$      SELECT a.id, (a.entry).entry_date AS entry_date, (a.entry).amount AS amount,
$old$,
$new$      SELECT a.id, (a.entry).entry_date AS entry_date,
             (a.entry).amount
               / CASE WHEN (a.entry).origin = 'fund_transfer' THEN 2 ELSE 1 END AS amount,
$new$, 1),
    (30, 'private.native_book_faults(uuid,uuid,bigint)',
$old$              WHEN g.details ->> 'origin' IN ('by_hand', 'restriction_release') THEN 'entry_missing'
$old$,
$new$              WHEN g.details ->> 'origin' IN ('by_hand', 'restriction_release', 'fund_transfer')
                THEN 'entry_missing'
$new$, 1),
    (31, 'private.native_book_faults(uuid,uuid,bigint)',
$old$       SELECT o.id, o.entry_date, o.amount
         FROM private.accounting_entries AS o
$old$,
$new$       SELECT o.id, o.entry_date,
              o.amount / CASE WHEN o.origin = 'fund_transfer' THEN 2 ELSE 1 END AS amount
         FROM private.accounting_entries AS o
$new$, 1),
    (32, 'private.native_book_check_result(uuid,uuid,bigint,jsonb)',
$old$      SELECT e.id, e.entry_date, e.amount, e.posted_at, e.posted_by,
$old$,
$new$      SELECT e.id, e.entry_date,
             e.amount / CASE WHEN e.origin = 'fund_transfer' THEN 2 ELSE 1 END AS amount,
             e.posted_at, e.posted_by,
$new$, 1),
    (33, 'tenant_guard.preview_accounting_entry(uuid,uuid,jsonb)',
$old$    'amount', (v_check.entry).amount,
$old$,
$new$    'amount', (v_check.entry).amount
      / CASE WHEN (v_check.entry).origin = 'fund_transfer' THEN 2 ELSE 1 END,
$new$, 1)
  ) AS c(place, target, old_text, new_text, times)
    JOIN pg_catalog.pg_proc AS p ON p.oid = c.target::REGPROCEDURE
   ORDER BY c.place
  LOOP
    v_text := pg_catalog.pg_get_functiondef(change.changed);

    IF pg_catalog.length(v_text)
         - pg_catalog.length(pg_catalog.replace(v_text, change.old_text, ''))
       <> change.times * pg_catalog.length(change.old_text) THEN
      RAISE EXCEPTION 'Unexpected text of % at change %', change.target, change.place;
    END IF;

    IF starts_with(change.target, 'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;

    EXECUTE pg_catalog.replace(v_text, change.old_text, change.new_text);
    RESET ROLE;
  END LOOP;
END;
$change$;

COMMENT ON FUNCTION private.native_origin_of_correction(UUID, UUID, JSONB) IS
  'The origin of an entry that a person posts: the reversal of a release from a restriction or of a move between Funds is itself of that origin, and everything else is by hand (AL-3702).';
COMMENT ON FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN) IS
  'Everything about donor restrictions that would refuse an entry by hand, a release or a move between Funds: which restriction a line names, whether an entry by hand moves income of a restriction to income without one or under another one, or against an expense of the same Fund (only the correction of the entry that booked it may, up to its amount), whether the restriction has ended, whether the evidence fits and still has room on that day and later, whether the restriction holds the money on that day and later, and the order between restrictions. An entry from a gift or an opening is never refused here: what Giving takes back is booked even when it was spent (AL-3702).';
COMMENT ON FUNCTION private.accounting_entry_restrictions_complete() IS
  'Checks that run one after the other before the transaction ends, whoever writes: a restricted line of a gift or an opening names the restriction of its source, a line by hand one that exists, a move between Funds has its shape and takes its restriction along, a release has its shape and its evidence, a release rests on no more than what its evidence has left on its day and later, and none of the last three nor an entry by hand leaves a restriction below zero on its day or later. The posting commands hold accounting_books exclusively, which makes these checks exact between two of them; this function takes that lock shared and cannot see an entry that another transaction has not committed (AL-3702).';

SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.preview_fund_transfer(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_transfer JSONB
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
      v_ctx.tenant_id, v_entity, 'fund_transfer', v_ctx,
      private.native_entry_request(private.native_transfer_entry(p_transfer)));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preview_sha256', v_check.basis_sha256,
    'amount', (v_check.entry).amount / 2,
    'refusals', v_check.refusals
  ) || private.native_entry_shown(v_check.entry, v_check.lines);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.preview_fund_transfer(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_fund_transfer(UUID, UUID, JSONB) TO authenticated;

COMMENT ON FUNCTION tenant_guard.preview_fund_transfer(UUID, UUID, JSONB) IS
  'What a move of money between two Funds would post and everything that would refuse it. It writes nothing (AL-3702).';

CREATE FUNCTION tenant_guard.post_fund_transfer(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_transfer JSONB,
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

  IF p_transfer -> 'same_terms' = 'true'::JSONB THEN
    PERFORM private.require_fresh_staff_proof(v_ctx.tenant_id, v_ctx.actor_id);
  END IF;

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
    v_ctx.tenant_id, v_entity, 'fund_transfer', v_ctx,
    private.native_transfer_entry(p_transfer), p_preview_sha256, p_command_id, p_correlation_id);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID) TO authenticated;

COMMENT ON FUNCTION tenant_guard.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID) IS
  'Moves money from one Fund to another in one entry, as previewed. It asks for a fresh staff proof when the person says that the donors of both Funds asked for the same. The same command id posts once (AL-3702).';

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.preview_fund_transfer(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_transfer JSONB
)
RETURNS JSONB
LANGUAGE sql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT tenant_guard.preview_fund_transfer(p_tenant_id, p_legal_entity_id, p_transfer);
$$;
ALTER FUNCTION public.preview_fund_transfer(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.preview_fund_transfer(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_fund_transfer(UUID, UUID, JSONB) TO authenticated;

COMMENT ON FUNCTION public.preview_fund_transfer(UUID, UUID, JSONB) IS
  'The doorway to tenant_guard.preview_fund_transfer (AL-3702).';

CREATE FUNCTION public.post_fund_transfer(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_transfer JSONB,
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
  SELECT tenant_guard.post_fund_transfer(
    p_tenant_id, p_legal_entity_id, p_transfer, p_preview_sha256, p_command_id, p_correlation_id);
$$;
ALTER FUNCTION public.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID) OWNER TO postgres;
REVOKE ALL ON FUNCTION public.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID) TO authenticated;

COMMENT ON FUNCTION public.post_fund_transfer(UUID, UUID, JSONB, TEXT, UUID, UUID) IS
  'The doorway to tenant_guard.post_fund_transfer (AL-3702).';

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
