-- Rollback of 20270357367003_al3702_fee_fund.sql. Operator use only; the migration runner never
-- applies it. Run it only while that migration is the newest applied. It refuses once the books
-- have an entry by hand or a transfer in the Fund for the fees that donors add, because the
-- older text couldn't take it back, and once somebody confirmed rules without the choice that
-- comes back, because the older release can't read them.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_entries, private.accounting_policy_versions
  IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM private.accounting_entries AS e
      JOIN private.accounting_entry_lines AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
      JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
     WHERE e.origin IN ('by_hand', 'fund_transfer') AND f.is_reserved_fee_cover
  ) THEN
    RAISE EXCEPTION 'the books have an entry by hand in the Fund for added fees; repair forward instead'
      USING ERRCODE = '23514';
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_policy_versions AS v
     WHERE v.content::JSONB #> '{choices,native_books}' IS NOT NULL
       AND v.content::JSONB #> '{choices,native_books,processor_fee_fund}' IS NULL
  ) THEN
    RAISE EXCEPTION 'rules were confirmed without processor_fee_fund; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;

DO $patch$
DECLARE
  change RECORD;
  v_definition TEXT;
  v_place INTEGER;
BEGIN
  FOR change IN
    SELECT v.target,
           pg_catalog.array_agg(v.new_text ORDER BY v.place) AS new_texts,
           pg_catalog.array_agg(v.old_text ORDER BY v.place) AS old_texts
      FROM (VALUES
      ('private.accounting_entry_restrictions_complete()', 1,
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
$new$,
       $old$  IF NEW.corrects_entry_id IS NOT NULL THEN
    SELECT e.origin INTO v_origin
$old$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 1,
       $new$             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
             WHEN c.is_reserved_fee_cover AND c.restricted AND c.balance <> 0
               THEN 'fund_takes_no_restricted_money'
$new$,
       $old$             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
$old$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 2,
       $new$    SELECT 1 AS part, c.line, x.place, x.reason,
           CASE WHEN x.reason = 'fund_takes_no_restricted_money' THEN c.fund_id END AS fund_id,
           x.amount,
$new$,
       $old$    SELECT 1 AS part, c.line, x.place, x.reason, NULL::UUID AS fund_id, x.amount,
$old$),
      ('private.native_package_findings(uuid,uuid,jsonb,jsonb)', 3,
       $new$    SELECT l.*, f.shows, r.evidence, n.fund_kind, n.is_reserved_fee_cover,
$new$,
       $old$    SELECT l.*, f.shows, r.evidence, n.fund_kind,
$old$),
      ('private.native_transfer_problems(private.accounting_entries,jsonb,boolean,tenant_guard.command_context)', 1,
       $new$  IF v_compares AND p_entry.correction IS NULL AND (
    SELECT f.is_reserved_fee_cover FROM public.funds AS f
     WHERE f.tenant_id = p_entry.tenant_id AND f.id = v_moved.to_fund
  ) THEN
    v_found := pg_catalog.array_append(v_found, pg_catalog.jsonb_build_object(
      'reason', 'fund_takes_no_restricted_money', 'fund_id', v_moved.to_fund));
  ELSIF v_compares AND p_entry.correction IS NULL THEN
    SELECT n.restricted, n.ends_by, n.ends_on INTO v_end
$new$,
       $old$  IF v_compares AND p_entry.correction IS NULL THEN
    SELECT n.restricted, n.ends_by, n.ends_on INTO v_end
$old$),
      ('private.native_restriction_problems(private.accounting_entries,jsonb,boolean)', 1,
       $new$        'reason', v_problem, 'line', v_line.ordinal)
        || CASE WHEN v_problem = 'fund_takes_no_restricted_money'
             THEN pg_catalog.jsonb_build_object('fund_id', v_line.fund_id)
             ELSE '{}'::JSONB END);
    END IF;
  END LOOP;

  IF pg_catalog.cardinality$new$,
       $old$        'reason', v_problem, 'line', v_line.ordinal));
    END IF;
  END LOOP;

  IF pg_catalog.cardinality$old$),
      ('private.native_restriction_problems(private.accounting_entries,jsonb,boolean)', 2,
       $new$    v_problem := CASE
      WHEN (SELECT f.is_reserved_fee_cover FROM public.funds AS f
             WHERE f.tenant_id = p_entry.tenant_id AND f.id = v_line.fund_id)
        THEN 'fund_takes_no_restricted_money'
      WHEN v_line.restriction_key IS NULL THEN 'restriction_not_named'
$new$,
       $old$    v_problem := CASE
      WHEN v_line.restriction_key IS NULL THEN 'restriction_not_named'
$old$),
      ('tenant_guard.update_organization_fund(uuid,uuid,text,text,text,boolean)', 1,
       $new$              HINT = 'fund_restriction_class_locked';
    ELSIF v_pays_fees THEN
      RAISE EXCEPTION '% pays your processing fees. Choose another fund for them first.', v_fund.name
        USING ERRCODE = '23514',
              HINT = 'fund_pays_processing_fees';
    END IF;
$new$,
       $old$              HINT = 'fund_restriction_class_locked';
    END IF;
$old$),
      ('tenant_guard.update_organization_fund(uuid,uuid,text,text,text,boolean)', 2,
       $new$      USING ERRCODE = '22023';
  END IF;

  -- The locks of accounting come before the one of the Fund.
  v_pays_fees := p_restriction_class = 'purpose_restricted'
    AND private.fund_pays_processing_fees(v_ctx.tenant_id, p_fund_id);

  SELECT f.id,
$new$,
       $old$      USING ERRCODE = '22023';
  END IF;

  SELECT f.id,
$old$),
      ('tenant_guard.update_organization_fund(uuid,uuid,text,text,text,boolean)', 3,
       $new$  v_digest TEXT;
  v_pays_fees BOOLEAN;
BEGIN
$new$,
       $old$  v_digest TEXT;
BEGIN
$old$),
      ('tenant_guard.close_organization_fund(uuid,uuid,text)', 1,
       $new$            HINT = 'fund_already_closed';
  END IF;

  IF v_pays_fees THEN
    RAISE EXCEPTION '% pays your processing fees. Choose another fund for them first.', v_fund.name
      USING ERRCODE = '23514',
            HINT = 'fund_pays_processing_fees';
  END IF;
$new$,
       $old$            HINT = 'fund_already_closed';
  END IF;
$old$),
      ('tenant_guard.close_organization_fund(uuid,uuid,text)', 2,
       $new$  -- The locks of accounting come before those of the Funds.
  v_pays_fees := private.fund_pays_processing_fees(v_ctx.tenant_id, p_fund_id);

  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:'$new$,
       $old$  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('org_fund_pins:'$old$),
      ('tenant_guard.close_organization_fund(uuid,uuid,text)', 3,
       $new$  v_reason_digest TEXT;
  v_pays_fees BOOLEAN;
BEGIN
$new$,
       $old$  v_reason_digest TEXT;
BEGIN
$old$),
      ('private.close_release_evidence(uuid,uuid,bigint,date)', 1,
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
$new$,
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
$old$),
      ('private.native_release_evidence(uuid,uuid,bigint,uuid[],uuid,jsonb,date)', 1,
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
$new$,
       $old$        UNION ALL
        SELECT f.id FROM pg_catalog.unnest(v_first) AS f(id)
      ) AS f
      JOIN private.accounting_entries AS e
        ON e.tenant_id = p_tenant_id AND e.id = f.id
$old$),
      ('private.native_release_evidence(uuid,uuid,bigint,uuid[],uuid,jsonb,date)', 2,
       $new$  WITH RECURSIVE charge AS MATERIALIZED (
    SELECT c.*
      FROM private.native_charge_entries(
        p_tenant_id, p_legal_entity_id, p_native_preparation) AS c
  ), chain AS (
    SELECT COALESCE(c.first_id, e.id) AS first_id, e.id
      FROM (
$new$,
       $old$  WITH RECURSIVE chain AS (
    SELECT e.id AS first_id, e.id
      FROM (
$old$),
      ('private.close_releases_due(uuid,uuid,bigint,date)', 1,
       $new$       AND x.fund_id IN (SELECT h.fund_id FROM held AS h)
       -- What the payment processor charges makes no release due. A person can still name it.
       AND x.account_id <> ALL (ARRAY(
         SELECT a.account_id FROM private.accounting_accounts AS a
          WHERE a.tenant_id = p_tenant_id
            AND a.legal_entity_id = p_legal_entity_id
            AND a.native_preparation = p_native_preparation
            AND a.account_role IN ('processor_fee', 'dispute_fee')))
$new$,
       $old$       AND x.fund_id IN (SELECT h.fund_id FROM held AS h)
$old$),
      ('private.native_releases_due(uuid,uuid,bigint,date,uuid)', 1,
       $new$       AND x.fund_id = ANY (v_funds)
       -- What the payment processor charges makes no release due. A person can still name it.
       AND x.account_id <> ALL (ARRAY(
         SELECT a.account_id FROM private.accounting_accounts AS a
          WHERE a.tenant_id = p_tenant_id
            AND a.legal_entity_id = p_legal_entity_id
            AND a.native_preparation = p_native_preparation
            AND a.account_role IN ('processor_fee', 'dispute_fee')))
     ORDER BY x.fund_id,$new$,
       $old$       AND x.fund_id = ANY (v_funds)
     ORDER BY x.fund_id,$old$),
      ('private.native_books_waiting_for(uuid,uuid,bigint,uuid)', 1,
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
           CASE WHEN private.native_books_can_start($new$,
       $old$                p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE),
           CASE WHEN private.native_books_can_start($old$),
      ('private.accounting_policy_books_problem(uuid,uuid,text,jsonb)', 1,
       $new$        THEN 'cost_fund_not_usable'
        -- Once the books run, a Fund always pays.
        WHEN p_choices #> '{native_books,processor_costs}' IS NULL
             AND EXISTS (
               SELECT 1 FROM private.accounting_books_state(p_tenant_id, p_legal_entity_id) AS b
                WHERE b.state = 'native')
        THEN 'cost_fund_missing' END)
$new$,
       $old$        THEN 'cost_fund_not_usable' END)
$old$),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', 1,
       $new$  -- Without choices this is the page itself: it opens, so that Finance can name a Fund there.
  IF v_problem IS NOT NULL AND (p_choices IS NOT NULL OR v_problem <> 'cost_fund_missing') THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
$new$,
       $old$  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', v_problem);
$old$),
      ('private.accounting_cost_funds(uuid,uuid)', 1,
       $new$     AND (u.usable OR f.id::TEXT = ANY (ARRAY(
       SELECT v.content::JSONB #>> '{choices,native_books,processor_costs,fund_id}'
         FROM private.accounting_policy_versions AS v
        WHERE v.tenant_id = p_tenant_id
          AND v.legal_entity_id = p_legal_entity_id
          AND v.source_family <> 'corrections')));
$new$,
       $old$     AND (u.usable OR EXISTS (
       SELECT 1 FROM private.accounting_policy_versions AS v
        WHERE v.tenant_id = p_tenant_id
          AND v.legal_entity_id = p_legal_entity_id
          AND v.source_family <> 'corrections'
          AND v.content::JSONB #>> '{choices,native_books,processor_costs,fund_id}' = f.id::TEXT));
$old$),
      ('private.accounting_cost_funds(uuid,uuid)', 2,
       $new$           pg_catalog.jsonb_build_object(
             'fund_id', f.id, 'name', f.name, 'usable', u.usable,
             'holds_added_fees', f.is_reserved_fee_cover)
$new$,
       $old$           pg_catalog.jsonb_build_object('fund_id', f.id, 'name', f.name, 'usable', u.usable)
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 1,
       $new$    WHEN v_policy.content #> '{choices,native_books,processor_costs}' IS NULL$new$,
       $old$    WHEN v_policy.content #>> '{choices,native_books,processor_fee_fund}' = 'fund_of_the_gift'
      THEN 'fees_by_gift_not_ready'
    WHEN v_policy.content #> '{choices,native_books,processor_costs}' IS NULL$old$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $new$    WHEN v_rule IS NULL$new$,
       $old$    WHEN v_policy.content #>> '{choices,native_books,processor_fee_fund}' = 'fund_of_the_gift'
      THEN 'fees_by_gift_not_ready'
    WHEN v_rule IS NULL$old$),
      ('private.accounting_policy_content(text,integer,jsonb)', 1,
       $new$  IF v_costs THEN
$new$,
       $old$  IF v_costs AND p_choices #>> '{native_books,processor_fee_fund}' <> 'fund_of_the_gift' THEN
$old$),
      ('private.accounting_native_policy_choices()', 1,
       $new$    (3, 'shared_cash',
$new$,
       $old$    (2, 'processor_fee_fund',
     ARRAY['fund_of_the_gift', 'general_fund', 'not_decided'], NULL, 'not_decided'),
    (3, 'shared_cash',
$old$),
      ('private.accounting_payout_by_hand(tenant_guard.command_context,uuid,jsonb,text)', 1,
       $new$                   AND f.fund_kind <> 'missionary')), '[]'::JSONB);
$new$,
       $old$                   AND f.fund_kind <> 'missionary'
                   AND (f.fund_kind <> 'system' OR f.is_reserved_fee_cover))), '[]'::JSONB);
$old$),
      ('private.accounting_cost_fund_usable(uuid,uuid,jsonb)', 1,
       $new$       AND f.fund_kind NOT IN ('missionary', 'project', 'campaign')
$new$,
       $old$       AND f.fund_kind <> 'missionary'
       AND (f.fund_kind <> 'system' OR f.is_reserved_fee_cover)
$old$),
      ('private.accounting_cost_fund_usable(uuid,uuid,jsonb)', 2,
       $new$       AND f.id = CASE WHEN pg_catalog.pg_input_is_valid(p_rule ->> 'fund_id', 'uuid')
         THEN (p_rule ->> 'fund_id')::UUID END
$new$,
       $old$       AND f.id::TEXT = p_rule ->> 'fund_id'
$old$),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 1,
       $new$                 'is_active', COALESCE(f.is_active, FALSE),
                 'holds_added_fees', f.is_reserved_fee_cover
               ) ORDER BY f.name, f.id), '[]'::JSONB)
$new$,
       $old$                 'is_active', COALESCE(f.is_active, FALSE)
               ) ORDER BY f.name, f.id), '[]'::JSONB)
$old$),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 2,
       $new$    'policy', CASE$new$,
       $old$    -- Only a payout that a person books may name it.
    'fee_cover_fund', CASE WHEN v_asked THEN (
      SELECT pg_catalog.jsonb_build_object(
               'fund_id', f.id, 'name', f.name, 'is_active', COALESCE(f.is_active, FALSE))
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.is_reserved_fee_cover
    ) END,
    'policy', CASE$old$),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 3,
       $new$         AND f.fund_kind <> 'missionary'
$new$,
       $old$         AND f.fund_kind NOT IN ('missionary', 'system')
$old$),
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 1,
       $new$         AND f.id = v_line.fund_id
         AND f.fund_kind <> 'missionary'
$new$,
       $old$         AND f.id = v_line.fund_id
         AND f.fund_kind <> 'missionary'
         AND (p_origin NOT IN ('by_hand', 'fund_transfer') OR f.fund_kind <> 'system')
$old$),
      ('private.accounting_journal_plan(tenant_guard.command_context,uuid,jsonb,jsonb)', 1,
       $new$       AND f.fund_kind <> 'missionary'
$new$,
       $old$       AND f.fund_kind NOT IN ('missionary','system')
$old$)
      ) AS v(target, place, new_text, old_text)
     GROUP BY v.target
     ORDER BY v.target
  LOOP
    v_definition := pg_catalog.pg_get_functiondef(change.target::REGPROCEDURE);

    FOR v_place IN 1 .. pg_catalog.cardinality(change.new_texts) LOOP
      IF pg_catalog.length(v_definition)
           - pg_catalog.length(pg_catalog.replace(v_definition, change.new_texts[v_place], ''))
         <> pg_catalog.length(change.new_texts[v_place]) THEN
        RAISE EXCEPTION 'Unexpected text of %, change %', change.target, v_place;
      END IF;

      v_definition := pg_catalog.replace(
        v_definition, change.new_texts[v_place], change.old_texts[v_place]);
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
  SELECT CASE WHEN private.accounting_cost_fund_usable(p_tenant_id, p_legal_entity_id, r.rule)
           THEN pg_catalog.jsonb_build_object('processor_costs', r.rule)
           ELSE '{}'::JSONB END
    FROM (SELECT p_content #> '{choices,native_books,processor_costs}' AS rule) AS r;
$$;
COMMENT ON FUNCTION private.accounting_cost_rule_carried(UUID, UUID, JSONB) IS
  'The answer about the costs of the payment processor that the next version of the rules starts from: the one in force, while its Fund can bear them (AL-3702).';
COMMENT ON FUNCTION private.accounting_cost_funds(UUID, UUID) IS
  'The Funds of an entity that can bear the costs of the payment processor now, and those that a version of its rules named. Empty while nobody asks for rules of books in Asym (AL-3702).';
COMMENT ON FUNCTION private.accounting_cost_fund_usable(UUID, UUID, JSONB) IS
  'Whether the Fund that the rules name can bear the costs of the payment processor now: the entity''s own, open, in dollars, without a donor purpose and not a missionary''s (AL-3702).';
COMMENT ON FUNCTION private.native_release_evidence(UUID, UUID, BIGINT, UUID[], UUID, JSONB, DATE) IS
  'The posted expense and asset lines that a release can name, what releases already took of each across all restrictions, and what is left: the lowest amount on p_on or any later day, or at the end when p_on is null. Cost counts from the day of its entry and a release from its own. of_line is what is left of the line alone. When a correction or a credit made the first entry smaller, its lines share what is left (shared), and of_account, of_kind and of_entry say how much that is in its Fund for the account, for all expenses or assets, and for everything: money that only moves, by depreciation, a write-off or another account, is not spent a second time. Below zero: more was released than is left. p_pending adds releases of the day p_on that are not posted yet. Nested loops are off, because the database picks them while it has not counted the rows of an organization yet, and then the page and every release take many seconds (AL-3702).';
COMMENT ON FUNCTION private.close_release_evidence(UUID, UUID, BIGINT, DATE) IS
  'What each expense and asset line dated up to a day still allows to be released, as the books stood that day: releases dated later do not count, later corrections of the expense do. of_account, of_kind and of_entry are below zero when more was released by that day than the corrected amount (AL-3702).';
COMMENT ON FUNCTION private.native_restriction_problems(private.accounting_entries, JSONB, BOOLEAN) IS
  'Everything about donor restrictions that would refuse an entry by hand, a release or a move between Funds: which restriction a line names, whether an entry by hand moves income of a restriction to income without one or under another one, or against an expense of the same Fund (only the correction of the entry that booked it may, up to its amount), whether the restriction has ended, whether the evidence fits and still has room on that day and later, whether the restriction holds the money on that day and later, and the order between restrictions. An entry from a gift or an opening is never refused here: what Giving takes back is booked even when it was spent (AL-3702).';
COMMENT ON FUNCTION private.native_transfer_problems(private.accounting_entries, JSONB, BOOLEAN, tenant_guard.command_context) IS
  'What would refuse a move between two Funds besides the limit of a restriction: terms that differ or that nobody who may decide them compared, restricted money given toward missionaries, a share of the bank account that is too small on that day or a later one, and money that the Fund needs for its other restrictions, holds under a condition or for others, or owes another Fund. Money that a processor still holds counts as money of the Fund. When a restriction moves, promises, disputed gifts that the processor holds back and fees that no money without a restriction has paid count as cover for the others. A reversal has the same limits and no question about terms, so it is refused where it would take restricted money to another Fund again (AL-3702).';
COMMENT ON FUNCTION private.accounting_entry_restrictions_complete() IS
  'Checks that run one after the other before the transaction ends, whoever writes: a restricted line of a gift or an opening names the restriction of its source, a line by hand one that exists, a move between Funds has its shape and takes its restriction along, a release has its shape and its evidence, a release rests on no more than what its evidence has left on its day and later, and none of the last three nor an entry by hand leaves a restriction below zero on its day or later. The posting commands hold accounting_books exclusively, which makes these checks exact between two of them; this function takes that lock shared and cannot see an entry that another transaction has not committed (AL-3702).';

DROP FUNCTION private.native_charge_entries(UUID, UUID, BIGINT);
DROP FUNCTION private.fund_pays_processing_fees(UUID, UUID);

COMMIT;
