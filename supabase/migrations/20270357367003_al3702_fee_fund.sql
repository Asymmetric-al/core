-- EXPAND-EXCEPTION: The function REVOKE clears default PUBLIC grants on a new function, whose caller is granted in the same transaction. The REVOKE CREATE removes this transaction's temporary CREATE grant on the tenant_guard schema. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 Only the text of functions changes. No table is touched and no row is read by the file itself.
-- AL-3702 for books in Asym (native fund accounting): the fee that a donor adds to a gift has a
-- Fund of its own, and Finance uses it like any other.
--
-- The owner decided on 28 December 2026 that a gift stays whole in its Fund and that the added
-- fee goes into a Fund of its own from the checkout on. Giving does both already
-- (funds.is_reserved_fee_cover, one Fund for each entity), and so do the books.
--
-- 1. In the books that Fund is an ordinary Fund without donor restrictions. An entry by hand, a
--    journal from a file and a transfer may name it, and the chart lists it with the others, so
--    the chart's own field for it (fee_cover_fund) goes. It is the only kind of system Fund that
--    funds_system_purpose_check allows, so nothing takes the place of the conditions that kept
--    it out. A missionary's Fund stays refused. Only money with a donor restriction is refused
--    there (fund_takes_no_restricted_money): in an opening, by hand, in a transfer, and once
--    more at commit, whoever writes.
-- 2. The rules ask one question about the costs of the payment processor: which Fund pays them
--    (processor_costs). No Fund of a missionary, a project or a campaign can. The answer "the
--    Fund of each gift" and its choice (processor_fee_fund) go, and with them the reason that
--    said it wasn't built (fees_by_gift_not_ready). Rules that somebody confirmed before keep
--    their words. If they chose the Fund of each gift, they book no costs, as before, until
--    somebody confirms new ones.
-- 3. The books can't start without that answer (cost_fund_missing), or while the Fund in it
--    can't pay (cost_fund_not_usable). If only one Fund beside the one for added fees can, the
--    question comes with it filled in, as fundraising in the United States. Once the books run,
--    rules without that answer are refused too, so a Fund always pays.
-- 4. The Fund that pays can't be closed and gets no donor purpose while the rules in force of
--    an entity with books in Asym name it (private.fund_pays_processing_fees).
-- 5. What the payment processor charges makes no release from a restriction due, neither in the
--    list nor at the hard close. A person can still name such a cost for a release, as when a
--    sponsor gave for card costs. All entries of one charge then count together, like an entry
--    and its corrections: what the processor gave back is no evidence any more
--    (private.native_charge_entries).
-- 6. Whether a Fund can pay is asked by its ID, so the list of Funds stays fast with thousands.
--
-- A charge that is booked stays with the Fund that paid it, with every later change of it, also
-- when that Fund was closed or got a donor purpose since.
--
-- The entry of a gift, a refund or a dispute doesn't change.
--
-- The running release sends the choice that goes and doesn't know rules without it, so its page
-- with the rules for gifts can't confirm any until the next release runs.
-- private.native_books_can_start still answers no, so no organization has books in Asym that
-- could wait for that.
--
-- Locks. A command that closes a Fund or gives it a donor purpose takes accounting_books and
-- then accounting_policy, both shared, after the tenant and the assignment and before any
-- Fund. tenant_guard.confirm_accounting_policy holds the second one alone,
-- tenant_guard.approve_native_books the first one alone and the second one shared, and
-- each looks at the Fund after that. So whoever comes second sees what the first one did, also
-- when rules without a Fund that pays meet the start of the books.
--
-- Recovery. The whole file is one transaction, so a run that fails leaves nothing behind and
-- can run again as it is. After a run that committed, a second run stops with 42723 (the
-- function exists) and changes nothing. Whether the file has committed:
-- SELECT to_regprocedure('private.fund_pays_processing_fees(uuid,uuid)') IS NOT NULL;
-- Down: rollback_20270357367003_al3702_fee_fund.sql, which refuses once the books have an entry
-- by hand or a transfer in the Fund for added fees, or rules without the choice that went.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.fund_pays_processing_fees(p_tenant_id UUID, p_fund_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_books:' || p_tenant_id::TEXT, 0));
  PERFORM pg_catalog.pg_advisory_xact_lock_shared(
    pg_catalog.hashtextextended('accounting_policy:' || p_tenant_id::TEXT, 0));

  RETURN EXISTS (
    SELECT 1
      FROM public.funds AS f
     CROSS JOIN LATERAL private.accounting_books_state(p_tenant_id, f.legal_entity_id) AS b
     CROSS JOIN LATERAL private.accounting_policy_in_force(
       p_tenant_id, f.legal_entity_id, 'posted_contributions') AS v
     WHERE f.tenant_id = p_tenant_id
       AND f.id = p_fund_id
       AND b.state = 'native'
       AND v.content::JSONB #>> '{choices,native_books,processor_costs,fund_id}' = f.id::TEXT);
END;
$$;
REVOKE ALL ON FUNCTION private.fund_pays_processing_fees(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.fund_pays_processing_fees(UUID, UUID) TO tenant_guard;
COMMENT ON FUNCTION private.fund_pays_processing_fees(UUID, UUID) IS
  'Whether the rules in force of an entity with books in Asym name this Fund to pay what the payment processor charges. The answer holds until the caller''s transaction ends: nobody can confirm rules or start books before that. Call it before locking a Fund (AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_cost_rule_carried(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_content JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN u.usable
             THEN pg_catalog.jsonb_build_object('processor_costs', r.rule)
           WHEN pg_catalog.cardinality(o.funds) = 1
             THEN pg_catalog.jsonb_build_object('processor_costs', pg_catalog.jsonb_build_object(
               'fund_id', o.funds[1],
               'expense_function', COALESCE(r.rule ->> 'expense_function', 'fundraising'),
               'activity_region', COALESCE(r.rule ->> 'activity_region', 'united_states')))
           ELSE '{}'::JSONB
         END
    FROM (SELECT p_content #> '{choices,native_books,processor_costs}' AS rule) AS r
   CROSS JOIN LATERAL (
     SELECT private.accounting_cost_fund_usable(
              p_tenant_id, p_legal_entity_id, r.rule) AS usable) AS u
   CROSS JOIN LATERAL (
     -- Only without a Fund that pays are the others looked at.
     SELECT CASE WHEN NOT u.usable THEN ARRAY(
       SELECT f.id
         FROM public.funds AS f
        WHERE f.tenant_id = p_tenant_id
          AND f.legal_entity_id = p_legal_entity_id
          AND NOT f.is_reserved_fee_cover
          AND private.accounting_cost_fund_usable(
            p_tenant_id, p_legal_entity_id, pg_catalog.jsonb_build_object('fund_id', f.id))
        LIMIT 2) END AS funds
   ) AS o;
$$;
COMMENT ON FUNCTION private.accounting_cost_rule_carried(UUID, UUID, JSONB) IS
  'The answer about the costs of the payment processor that the next version of the rules starts from: the one in force, while its Fund can bear them. Otherwise the only Fund that can, beside the one for the fees that donors add. Nothing when there is a choice to make (AL-3702).';

CREATE FUNCTION private.native_charge_entries(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_native_preparation BIGINT
)
RETURNS TABLE(first_id UUID, id UUID)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET enable_nestloop = 'on'
SET jit = 'off'
AS $$
  WITH returned AS MATERIALIZED (
    SELECT DISTINCT c.settlement_account_id AS account_id, c.component_id, c.source_id,
           CASE WHEN c.source_kind IS DISTINCT FROM 'dispute' THEN c.payment_intent_id END AS payment
      FROM private.accounting_accounts AS a
      JOIN private.accounting_entry_lines AS l
        ON l.tenant_id = a.tenant_id AND l.account_id = a.account_id
      JOIN private.accounting_entries AS e ON e.tenant_id = l.tenant_id AND e.id = l.entry_id
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = e.tenant_id AND i.id = e.posting_intent_id
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = i.settlement_account_id
       AND c.component_id = i.component_id
       AND c.revision = i.source_revision
     WHERE a.tenant_id = p_tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.native_preparation = p_native_preparation
       AND a.account_role IN ('processor_fee', 'dispute_fee')
       AND l.credit_amount IS NOT NULL
  ), named AS (
    SELECT r.account_id, r.component_id, COALESCE(r.payment, r.source_id, r.component_id) AS charge
      FROM returned AS r
    UNION ALL
    SELECT r.account_id, c.component_id, r.payment
      FROM returned AS r
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = r.account_id AND c.payment_intent_id = r.payment
     WHERE c.source_kind IS DISTINCT FROM 'dispute'
    UNION ALL
    SELECT r.account_id, c.component_id, r.source_id
      FROM returned AS r
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = r.account_id AND c.source_id = r.source_id
     WHERE r.payment IS NULL
  )
  SELECT pg_catalog.first_value(e.id) OVER (
           PARTITION BY n.account_id, n.charge
           ORDER BY i.source_event COLLATE "C", e.entry_date, i.source_revision, e.id),
         e.id
    FROM (
      SELECT m.account_id, m.component_id, pg_catalog.min(m.charge) AS charge
        FROM named AS m
       GROUP BY m.account_id, m.component_id
    ) AS n
    JOIN private.accounting_posting_intents AS i
      ON i.tenant_id = p_tenant_id
     AND i.settlement_account_id = n.account_id
     AND i.component_id = n.component_id
    JOIN private.accounting_entries AS e
      ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id;
$$;
REVOKE ALL ON FUNCTION private.native_charge_entries(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_charge_entries(UUID, UUID, BIGINT) TO tenant_guard;
COMMENT ON FUNCTION private.native_charge_entries(UUID, UUID, BIGINT) IS
  'The entries of each charge of the payment processor of which something came back, with the first one that booked it. A later change of the same movement belongs to it, and so does what came back with a refund of the same payment. The fee of a dispute is a charge of its own, with its return (AL-3702).';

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
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 1,
       $old$         AND f.id = v_line.fund_id
         AND f.fund_kind <> 'missionary'
         AND (p_origin NOT IN ('by_hand', 'fund_transfer') OR f.fund_kind <> 'system')
$old$,
       $new$         AND f.id = v_line.fund_id
         AND f.fund_kind <> 'missionary'
$new$),
      ('private.accounting_journal_plan(tenant_guard.command_context,uuid,jsonb,jsonb)', 1,
       $old$       AND f.fund_kind NOT IN ('missionary','system')
$old$,
       $new$       AND f.fund_kind <> 'missionary'
$new$),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 1,
       $old$         AND f.fund_kind NOT IN ('missionary', 'system')
$old$,
       $new$         AND f.fund_kind <> 'missionary'
$new$),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 2,
       $old$    -- Only a payout that a person books may name it.
    'fee_cover_fund', CASE WHEN v_asked THEN (
      SELECT pg_catalog.jsonb_build_object(
               'fund_id', f.id, 'name', f.name, 'is_active', COALESCE(f.is_active, FALSE))
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.is_reserved_fee_cover
    ) END,
    'policy', CASE$old$,
       $new$    'policy', CASE$new$),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 3,
       $old$                 'is_active', COALESCE(f.is_active, FALSE)
               ) ORDER BY f.name, f.id), '[]'::JSONB)
$old$,
       $new$                 'is_active', COALESCE(f.is_active, FALSE),
                 'holds_added_fees', f.is_reserved_fee_cover
               ) ORDER BY f.name, f.id), '[]'::JSONB)
$new$),
      ('private.accounting_cost_fund_usable(uuid,uuid,jsonb)', 1,
       $old$       AND f.id::TEXT = p_rule ->> 'fund_id'
$old$,
       $new$       AND f.id = CASE WHEN pg_catalog.pg_input_is_valid(p_rule ->> 'fund_id', 'uuid')
         THEN (p_rule ->> 'fund_id')::UUID END
$new$),
      ('private.accounting_cost_fund_usable(uuid,uuid,jsonb)', 2,
       $old$       AND f.fund_kind <> 'missionary'
       AND (f.fund_kind <> 'system' OR f.is_reserved_fee_cover)
$old$,
       $new$       AND f.fund_kind NOT IN ('missionary', 'project', 'campaign')
$new$),
      ('private.accounting_payout_by_hand(tenant_guard.command_context,uuid,jsonb,text)', 1,
       $old$                   AND f.fund_kind <> 'missionary'
                   AND (f.fund_kind <> 'system' OR f.is_reserved_fee_cover))), '[]'::JSONB);
$old$,
       $new$                   AND f.fund_kind <> 'missionary')), '[]'::JSONB);
$new$),
      ('private.accounting_native_policy_choices()', 1,
       $old$    (2, 'processor_fee_fund',
     ARRAY['fund_of_the_gift', 'general_fund', 'not_decided'], NULL, 'not_decided'),
    (3, 'shared_cash',
$old$,
       $new$    (3, 'shared_cash',
$new$),
      ('private.accounting_policy_content(text,integer,jsonb)', 1,
       $old$  IF v_costs AND p_choices #>> '{native_books,processor_fee_fund}' <> 'fund_of_the_gift' THEN
$old$,
       $new$  IF v_costs THEN
$new$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $old$    WHEN v_policy.content #>> '{choices,native_books,processor_fee_fund}' = 'fund_of_the_gift'
      THEN 'fees_by_gift_not_ready'
    WHEN v_rule IS NULL$old$,
       $new$    WHEN v_rule IS NULL$new$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 1,
       $old$    WHEN v_policy.content #>> '{choices,native_books,processor_fee_fund}' = 'fund_of_the_gift'
      THEN 'fees_by_gift_not_ready'
    WHEN v_policy.content #> '{choices,native_books,processor_costs}' IS NULL$old$,
       $new$    WHEN v_policy.content #> '{choices,native_books,processor_costs}' IS NULL$new$),
      ('private.accounting_cost_funds(uuid,uuid)', 1,
       $old$           pg_catalog.jsonb_build_object('fund_id', f.id, 'name', f.name, 'usable', u.usable)
$old$,
       $new$           pg_catalog.jsonb_build_object(
             'fund_id', f.id, 'name', f.name, 'usable', u.usable,
             'holds_added_fees', f.is_reserved_fee_cover)
$new$),
      ('private.accounting_cost_funds(uuid,uuid)', 2,
       $old$     AND (u.usable OR EXISTS (
       SELECT 1 FROM private.accounting_policy_versions AS v
        WHERE v.tenant_id = p_tenant_id
          AND v.legal_entity_id = p_legal_entity_id
          AND v.source_family <> 'corrections'
          AND v.content::JSONB #>> '{choices,native_books,processor_costs,fund_id}' = f.id::TEXT));
$old$,
       $new$     AND (u.usable OR f.id::TEXT = ANY (ARRAY(
       SELECT v.content::JSONB #>> '{choices,native_books,processor_costs,fund_id}'
         FROM private.accounting_policy_versions AS v
        WHERE v.tenant_id = p_tenant_id
          AND v.legal_entity_id = p_legal_entity_id
          AND v.source_family <> 'corrections')));
$new$),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', 1,
       $old$  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
$old$,
       $new$  -- Without choices this is the page itself: it opens, so that Finance can name a Fund there.
  IF v_problem IS NOT NULL AND (p_choices IS NOT NULL OR v_problem <> 'cost_fund_missing') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
$new$),
      ('private.accounting_policy_books_problem(uuid,uuid,text,jsonb)', 1,
       $old$        THEN 'cost_fund_not_usable' END)
$old$,
       $new$        THEN 'cost_fund_not_usable'
        -- Once the books run, a Fund always pays.
        WHEN p_choices #> '{native_books,processor_costs}' IS NULL
             AND EXISTS (
               SELECT 1 FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
                WHERE b.state = 'native')
        THEN 'cost_fund_missing' END)
$new$),
      ('private.native_books_waiting_for(uuid,uuid,bigint,uuid)', 1,
       $old$                p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE),
           CASE WHEN private.native_books_can_start($old$,
       $new$                p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE),
           (SELECT CASE
                     WHEN v.content::JSONB #> '{events,processor_cost}' IS NULL
                       THEN 'cost_fund_missing'
                     WHEN NOT private.accounting_cost_fund_usable(
                       p_tenant_id, p_legal_entity_id,
                       v.content::JSONB #> '{choices,native_books,processor_costs}')
                       THEN 'cost_fund_not_usable'
                   END
              FROM private.accounting_policy_in_force(
                p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v
             WHERE pg_catalog.jsonb_exists(v.content::JSONB -> 'choices', 'native_books')),
           CASE WHEN private.native_books_can_start($new$),
      ('private.native_releases_due(uuid,uuid,bigint,date,uuid)', 1,
       $old$       AND x.fund_id = ANY (v_funds)
     ORDER BY x.fund_id,$old$,
       $new$       AND x.fund_id = ANY (v_funds)
       -- What the payment processor charges makes no release due. A person can still name it.
       AND x.account_id <> ALL (ARRAY(
         SELECT a.account_id FROM private.accounting_accounts AS a
          WHERE a.tenant_id = p_tenant_id
            AND a.legal_entity_id = p_legal_entity_id
            AND a.native_preparation = p_native_preparation
            AND a.account_role IN ('processor_fee', 'dispute_fee')))
     ORDER BY x.fund_id,$new$),
      ('private.close_releases_due(uuid,uuid,bigint,date)', 1,
       $old$       AND x.fund_id IN (SELECT h.fund_id FROM held AS h)
$old$,
       $new$       AND x.fund_id IN (SELECT h.fund_id FROM held AS h)
       -- What the payment processor charges makes no release due. A person can still name it.
       AND x.account_id <> ALL (ARRAY(
         SELECT a.account_id FROM private.accounting_accounts AS a
          WHERE a.tenant_id = p_tenant_id
            AND a.legal_entity_id = p_legal_entity_id
            AND a.native_preparation = p_native_preparation
            AND a.account_role IN ('processor_fee', 'dispute_fee')))
$new$),
      ('private.native_release_evidence(uuid,uuid,bigint,uuid[],uuid,jsonb,date)', 1,
       $old$  WITH RECURSIVE chain AS (
    SELECT e.id AS first_id, e.id
      FROM (
$old$,
       $new$  WITH RECURSIVE charge AS MATERIALIZED (
    SELECT c.*
      FROM private.native_charge_entries(
        p_tenant_id, p_legal_entity_id, p_native_preparation) AS c
  ), chain AS (
    SELECT COALESCE(c.first_id, e.id) AS first_id, e.id
      FROM (
$new$),
      ('private.native_release_evidence(uuid,uuid,bigint,uuid[],uuid,jsonb,date)', 2,
       $old$        UNION ALL
        SELECT f.id FROM pg_catalog.unnest(v_first) AS f(id)
      ) AS f
      JOIN private.accounting_entries AS e
        ON e.tenant_id = p_tenant_id AND e.id = f.id
$old$,
       $new$        UNION
        SELECT f.id FROM pg_catalog.unnest(v_first) AS f(id)
        UNION
        SELECT c.id
          FROM charge AS c
         WHERE v_first IS NULL
            OR c.first_id IN (SELECT n.first_id FROM charge AS n WHERE n.id = ANY (v_first))
      ) AS f
      JOIN private.accounting_entries AS e
        ON e.tenant_id = p_tenant_id AND e.id = f.id
      LEFT JOIN charge AS c ON c.id = e.id
$new$),
      ('private.close_release_evidence(uuid,uuid,bigint,date)', 1,
       $old$  WITH RECURSIVE chain AS (
    SELECT DISTINCT f.id AS first_id, f.id
      FROM private.accounting_entries AS n
      JOIN private.accounting_entries AS f
        ON f.tenant_id = n.tenant_id AND f.id = n.corrects_entry_id
     WHERE n.tenant_id = p_tenant_id
       AND n.legal_entity_id = p_legal_entity_id
       AND n.native_preparation = p_native_preparation
       AND n.corrects_entry_id IS NOT NULL
       AND f.corrects_entry_id IS NULL
    UNION ALL
$old$,
       $new$  WITH RECURSIVE charge AS MATERIALIZED (
    SELECT c.*
      FROM private.native_charge_entries(
        p_tenant_id, p_legal_entity_id, p_native_preparation) AS c
  ), chain AS (
    SELECT DISTINCT f.id AS first_id, f.id
      FROM private.accounting_entries AS n
      JOIN private.accounting_entries AS f
        ON f.tenant_id = n.tenant_id AND f.id = n.corrects_entry_id
     WHERE n.tenant_id = p_tenant_id
       AND n.legal_entity_id = p_legal_entity_id
       AND n.native_preparation = p_native_preparation
       AND n.corrects_entry_id IS NOT NULL
       AND f.corrects_entry_id IS NULL
       AND NOT EXISTS (SELECT 1 FROM charge AS c WHERE c.id = f.id)
    UNION ALL
    SELECT c.first_id, c.id FROM charge AS c
    UNION ALL
$new$),
      ('tenant_guard.close_organization_fund(uuid,uuid,text)', 1,
       $old$  v_reason_digest TEXT;
BEGIN
$old$,
       $new$  v_reason_digest TEXT;
  v_pays_fees BOOLEAN;
BEGIN
$new$),
      ('tenant_guard.close_organization_fund(uuid,uuid,text)', 2,
       $old$  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:'$old$,
       $new$  -- The locks of accounting come before those of the Funds.
  v_pays_fees := private.fund_pays_processing_fees(v_ctx.tenant_id, p_fund_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:'$new$),
      ('tenant_guard.close_organization_fund(uuid,uuid,text)', 3,
       $old$            HINT = 'fund_already_closed';
  END IF;
$old$,
       $new$            HINT = 'fund_already_closed';
  END IF;

  IF v_pays_fees THEN
    RAISE EXCEPTION '% pays your processing fees. Choose another fund for them first.', v_fund.name
      USING ERRCODE = '23514',
            HINT = 'fund_pays_processing_fees';
  END IF;
$new$),
      ('tenant_guard.update_organization_fund(uuid,uuid,text,text,text,boolean)', 1,
       $old$  v_digest TEXT;
BEGIN
$old$,
       $new$  v_digest TEXT;
  v_pays_fees BOOLEAN;
BEGIN
$new$),
      ('tenant_guard.update_organization_fund(uuid,uuid,text,text,text,boolean)', 2,
       $old$      USING ERRCODE = '22023';
  END IF;

  SELECT f.id,
$old$,
       $new$      USING ERRCODE = '22023';
  END IF;

  -- The locks of accounting come before the one of the Fund.
  v_pays_fees := p_restriction_class = 'purpose_restricted'
    AND private.fund_pays_processing_fees(v_ctx.tenant_id, p_fund_id);

  SELECT f.id,
$new$),
      ('tenant_guard.update_organization_fund(uuid,uuid,text,text,text,boolean)', 3,
       $old$              HINT = 'fund_restriction_class_locked';
    END IF;
$old$,
       $new$              HINT = 'fund_restriction_class_locked';
    ELSIF v_pays_fees THEN
      RAISE EXCEPTION '% pays your processing fees. Choose another fund for them first.', v_fund.name
        USING ERRCODE = '23514',
              HINT = 'fund_pays_processing_fees';
    END IF;
$new$),
      ('private.native_restriction_problems(private.accounting_entries,jsonb,boolean)', 1,
       $old$    v_problem := CASE
      WHEN v_line.restriction_key IS NULL THEN 'restriction_not_named'
$old$,
       $new$    v_problem := CASE
      WHEN (SELECT f.is_reserved_fee_cover FROM public.funds AS f
             WHERE f.tenant_id = p_entry.tenant_id AND f.id = v_line.fund_id)
        THEN 'fund_takes_no_restricted_money'
      WHEN v_line.restriction_key IS NULL THEN 'restriction_not_named'
$new$),
      ('private.native_restriction_problems(private.accounting_entries,jsonb,boolean)', 2,
       $old$        'reason', v_problem, 'line', v_line.ordinal));
    END IF;
  END LOOP;

  IF pg_catalog.cardinality$old$,
       $new$        'reason', v_problem, 'line', v_line.ordinal)
        || CASE WHEN v_problem = 'fund_takes_no_restricted_money'
             THEN pg_catalog.jsonb_build_object('fund_id', v_line.fund_id)
             ELSE '{}'::JSONB END);
    END IF;
  END LOOP;

  IF pg_catalog.cardinality$new$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 1,
       $old$  IF v_compares AND p_entry.correction IS NULL THEN
    SELECT n.restricted, n.ends_by, n.ends_on INTO v_end
$old$,
       $new$  IF v_compares AND p_entry.correction IS NULL AND (
    SELECT f.is_reserved_fee_cover FROM public.funds AS f
     WHERE f.tenant_id = p_entry.tenant_id AND f.id = v_moved.to_fund
  ) THEN
    v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
      'reason', 'fund_takes_no_restricted_money', 'fund_id', v_moved.to_fund));
  ELSIF v_compares AND p_entry.correction IS NULL THEN
    SELECT n.restricted, n.ends_by, n.ends_on INTO v_end
$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 1,
       $old$    SELECT l.*, f.shows, r.evidence, n.fund_kind,
$old$,
       $new$    SELECT l.*, f.shows, r.evidence, n.fund_kind, n.is_reserved_fee_cover,
$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 2,
       $old$    SELECT 1 AS part, c.line, x.place, x.reason, NULL::UUID AS fund_id, x.amount,
$old$,
       $new$    SELECT 1 AS part, c.line, x.place, x.reason,
           CASE WHEN x.reason = 'fund_takes_no_restricted_money' THEN c.fund_id END AS fund_id,
           x.amount,
$new$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 3,
       $old$             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
$old$,
       $new$             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
             WHEN c.is_reserved_fee_cover AND c.restricted AND c.balance <> 0
               THEN 'fund_takes_no_restricted_money'
$new$),
      ('private.accounting_entry_restrictions_complete()', 1,
       $old$  IF NEW.corrects_entry_id IS NOT NULL THEN
    SELECT e.origin INTO v_origin
$old$,
       $new$  IF EXISTS (
    SELECT 1
      FROM private.accounting_entry_lines AS l
      JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
     WHERE l.tenant_id = NEW.tenant_id AND l.entry_id = NEW.id
       AND l.restriction_key IS NOT NULL
       AND f.is_reserved_fee_cover
  ) THEN
    RAISE EXCEPTION 'accounting_fund_takes_no_restricted_money'
      USING ERRCODE = '23514';
  END IF;

  IF NEW.corrects_entry_id IS NOT NULL THEN
    SELECT e.origin INTO v_origin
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

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMENT ON FUNCTION private.accounting_cost_funds(UUID, UUID) IS
  'The Funds of an entity that can bear the costs of the payment processor now, and those that a version of its rules named. holds_added_fees marks the one Fund that gets the fees that donors add. Empty while nobody asks for rules of books in Asym (AL-3702).';
COMMENT ON FUNCTION private.accounting_cost_fund_usable(UUID, UUID, JSONB) IS
  'Whether the Fund that the rules name can bear the costs of the payment processor now: the entity''s own, open, in dollars, without a donor purpose and not for a missionary, a project or a campaign (AL-3702).';
COMMENT ON FUNCTION private.native_release_evidence(UUID, UUID, BIGINT, UUID[], UUID, JSONB, DATE) IS
  'The posted expense and asset lines that a release can name, what releases already took of each across all restrictions, and what is left: the lowest amount on p_on or any later day, or at the end when p_on is null. Cost counts from the day of its entry and a release from its own. of_line is what is left of the line alone. When a correction or a credit made the first entry smaller, or the payment processor gave back something of what it charged, its lines share what is left (shared), and of_account, of_kind and of_entry say how much that is in its Fund for the account, for all expenses or assets, and for everything: money that only moves, by depreciation, a write-off or another account, is not spent a second time. Below zero: more was released than is left. p_pending adds releases of the day p_on that are not posted yet. Nested loops are off, because the database picks them while it has not counted the rows of an organization yet, and then the page and every release take many seconds (AL-3702).';
COMMENT ON FUNCTION private.close_release_evidence(UUID, UUID, BIGINT, DATE) IS
  'What each expense and asset line dated up to a day still allows to be released, as the books stood that day: releases dated later do not count, later corrections of the expense do, and so does what the payment processor gave back up to that day. of_account, of_kind and of_entry are below zero when more was released by that day than the corrected amount (AL-3702).';
COMMENT ON FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN) IS
  'Everything about donor restrictions that would refuse an entry by hand, a release or a move between Funds: whether its Fund takes restricted money at all (the one for the fees that donors add takes none), which restriction a line names, whether an entry by hand moves income of a restriction to income without one or under another one, or against an expense of the same Fund (only the correction of the entry that booked it may, up to its amount), whether the restriction has ended, whether the evidence fits and still has room on that day and later, whether the restriction holds the money on that day and later, and the order between restrictions. An entry from a gift or an opening is never refused here: what Giving takes back is booked even when it was spent (AL-3702).';
COMMENT ON FUNCTION private.native_transfer_problems(private.accounting_entries, JSONB, BOOLEAN, tenant_guard.command_context) IS
  'What would refuse a move between two Funds besides the limit of a restriction: restricted money for the Fund of the fees that donors add, terms that differ or that nobody who may decide them compared, restricted money given toward missionaries, a share of the bank account that is too small on that day or a later one, and money that the Fund needs for its other restrictions, holds under a condition or for others, or owes another Fund. Money that a processor still holds counts as money of the Fund. When a restriction moves, promises, disputed gifts that the processor holds back and fees that no money without a restriction has paid count as cover for the others. A reversal has the same limits and no question about terms, so it is refused where it would take restricted money to another Fund again (AL-3702).';
COMMENT ON FUNCTION private.accounting_entry_restrictions_complete() IS
  'Checks that run one after the other before the transaction ends, whoever writes: no restricted line is in the Fund for the fees that donors add, a restricted line of a gift or an opening names the restriction of its source, a line by hand one that exists, a move between Funds has its shape and takes its restriction along, a release has its shape and its evidence, a release rests on no more than what its evidence has left on its day and later, and none of the last three nor an entry by hand leaves a restriction below zero on its day or later. The posting commands hold accounting_books exclusively, which makes these checks exact between two of them; this function takes that lock shared and cannot see an entry that another transaction has not committed (AL-3702).';

COMMIT;
