-- Rollback of 20270357366936_al3702_settle_payouts.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It refuses
-- while an admitted gift exists. From the functions that the migration changed in named places
-- it takes only the lines that the migration added, and stops when it doesn't find them.
-- accounting_payout_candidate gets its older form back, without what a person says.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents) THEN
    RAISE EXCEPTION 'the books hold gifts; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.settle_payout(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.preview_settled_payout(UUID, UUID, JSONB);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.settle_payout(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.preview_settled_payout(UUID, UUID, JSONB);
RESET ROLE;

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
      ('private.native_entry_check(uuid,uuid,text,tenant_guard.command_context,jsonb)', 1,
       $new$      -- Restoring the exact balances by reversal does not restore an earlier approval.
      'previous_postings', (
        SELECT pg_catalog.count(*)
          FROM private.accounting_entries AS prior
         WHERE prior.tenant_id = p_tenant_id
           AND prior.legal_entity_id = p_legal_entity_id
           AND prior.native_preparation = v_gate.native_preparation
           AND prior.entry_date = entry.entry_date
           AND prior.origin = p_origin
           AND prior.request_sha256 = entry.request_sha256
      ),
      'restrictions', (
        SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(n)$new$,
       $old$      'restrictions', (
        SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(n)$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 1,
       $new$  SELECT * INTO v_review
    FROM private.accounting_payout_review(
      p_tenant_id, p_legal_entity_id, intents, blocks, pg_catalog.jsonb_build_object(
        'native_preparation', native_preparation,
        'policy_version', policy_version,
        'policy_sha256', policy_sha256,
        'correction_rules', v_month.corrections,
        'source_month', month_start,
        'treatment', decision -> 'treatment',
        'asked_treatment', CASE WHEN p_by_hand IS NOT NULL THEN p_treatment END,
        'period_start', period_start,
        'period_state', period_state));
  blocks := v_review.blocks;
  recorded := v_review.recorded;
  content := v_review.content;
  content_sha256 := v_review.content_sha256;
$new$,
       $old$  SELECT * INTO v_accounts
    FROM private.accounting_review_accounts(p_tenant_id, p_legal_entity_id, intents);
  blocks := blocks || v_accounts.blocks;
  v_lines := private.accounting_review_lines(intents);
  recorded := private.accounting_review_recorded(p_tenant_id, v_lines, v_accounts.accounts);

  IF intents = '[]'::JSONB OR blocks <> '[]'::JSONB THEN
    RETURN;
  END IF;

  SELECT pg_catalog.jsonb_build_object(
           'review_version', 5,
           'holds', 'payouts',
           'tenant_id', p_tenant_id,
           'legal_entity_id', p_legal_entity_id,
           'destination', pg_catalog.jsonb_build_object(
             'kind', 'core_ledger', 'native_preparation', native_preparation),
           'policy', pg_catalog.jsonb_build_object(
             'version', v_policy.policy_version, 'sha256', v_policy.content_sha256),
           'correction_rules', v_month.corrections,
           'source_month', month_start,
           'treatment', decision -> 'treatment',
           'period', pg_catalog.jsonb_build_object('start', period_start, 'state', period_state),
           'currency', 'usd',
           'accounts', v_accounts.accounts,
           'payouts', pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'fact_id', i.intent -> 'fact_id',
               'settlement_account_id', i.intent -> 'settlement_account_id',
               'payout_id', i.intent -> 'payout_id',
               'revision', i.intent -> 'revision',
               'snapshot_revision', i.intent -> 'snapshot_revision',
               'event', i.intent -> 'event',
               'amount', i.intent -> 'amount',
               'payout_amount', i.intent -> 'payout_amount',
               'accounting_date', i.intent -> 'accounting_date',
               'intent_sha256', pg_catalog.encode(pg_catalog.sha256(
                 pg_catalog.convert_to(i.intent ->> 'intent', 'UTF8')), 'hex'),
               'effect_sha256', pg_catalog.encode(pg_catalog.sha256(
                 pg_catalog.convert_to(i.intent ->> 'effect', 'UTF8')), 'hex'))
             ORDER BY i.place),
           'lines', v_lines,
           'totals', pg_catalog.jsonb_build_object(
             'payouts', pg_catalog.count(*),
             'amount', pg_catalog.sum((i.intent ->> 'amount')::BIGINT),
             'left', COALESCE(pg_catalog.sum((i.intent ->> 'payout_amount')::BIGINT)
               FILTER (WHERE i.intent ->> 'event' = 'payout_left'), 0),
             'arrived', COALESCE(pg_catalog.sum((i.intent ->> 'payout_amount')::BIGINT)
               FILTER (WHERE i.intent ->> 'event' = 'payout_arrived'), 0),
             'returned', COALESCE(pg_catalog.sum((i.intent ->> 'payout_amount')::BIGINT)
               FILTER (WHERE i.intent ->> 'event' = 'payout_returned'), 0)))::TEXT
    INTO content
    FROM pg_catalog.jsonb_array_elements(intents) WITH ORDINALITY AS i(intent, place);
  content_sha256 := pg_catalog.encode(
    pg_catalog.sha256(pg_catalog.convert_to(content, 'UTF8')), 'hex');
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 2,
       $new$        v_used := v_used || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_part);
      END IF;

      IF v_snapshot IS NOT NULL THEN
        v_listed := v_listed || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_snapshot);
      END IF;
$new$,
       $old$        v_used := v_used || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_part);
      END IF;
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 4,
       $new$        'by_balance', v_by_balance,
        'by_hand', v_by_hand IS NOT NULL,
$new$,
       $old$        'by_balance', v_by_balance,
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 5,
       $new$        'rule', v_balance_facts -> 'rule') END,
      'by_hand', v_open,
$new$,
       $old$        'rule', v_balance_facts -> 'rule') END,
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 6,
       $new$      'balance', v_balance_facts,
      'by_hand', v_by_hand,
$new$,
       $old$      'balance', v_balance_facts,
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 7,
       $new$      WHEN pg_catalog.jsonb_array_length(v_shares) > 500 THEN 'too_many_funds' END);

    IF private.accounting_payout_for_a_person(v_step.event, v_reason, v_waits) THEN
      -- No release ends this, so a person may say whose money it is. What Core knows of it comes
      -- along: what is booked of it, and what the opening balances have for the rest.
      IF v_opening_amount IS NOT NULL THEN
        v_part := COALESCE(v_part, v_opening -> v_opening_role);
      END IF;

      v_open := pg_catalog.jsonb_build_object(
        'because', v_reason,
        'known', private.accounting_funds_named(p_tenant_id, private.accounting_shares_joined(
          v_known, COALESCE(v_part, '[]'::JSONB), 1)));

      IF p_by_hand IS NOT NULL THEN
        -- A payout that is shared by what each Fund had stays out of that count, and leaves the
        -- opening balances to the next one.
        v_part := CASE WHEN NOT v_by_balance THEN NULLIF(v_part, '[]'::JSONB) END;
        v_opening_amount := CASE WHEN v_part IS NOT NULL
          THEN private.accounting_shares_total(v_part) END;
        v_opening_role := v_from_role;
        v_by_hand := pg_catalog.jsonb_build_object(
          'because', v_reason,
          'waits', NULLIF(v_waits, '[]'::JSONB),
          'snapshot_revision', v_list,
          'opening', v_part);
        v_shares := p_by_hand;
        v_waits := '[]';
        v_sources := '[]';
        v_counted := '[]';
        v_taken := NULL;
        v_snapshot := NULL;
        v_follows := NULL;
        v_balance_facts := NULL;
        v_after_payout_id := NULL;
        v_by_balance := FALSE;
        v_reason := NULL;

        IF v_step.event = 'payout_returned' THEN
          -- It had reached the bank before the books opened, so it comes back from there.
          SELECT * INTO v_bank
            FROM private.payout_bank_account(
              p_tenant_id, p_legal_entity_id, native_preparation, v_step.settlement_account_id,
              v_step.destination_id);
          v_from_role := 'bank';
          v_bank_facts := pg_catalog.jsonb_build_object(
            'destination_id', v_step.destination_id,
            'link_revision', v_bank.link_revision,
            'bank_account_id', v_bank.bank_account_id,
            'account_id', v_bank.account_id);
          v_reason := CASE
            WHEN v_back.amount IS NULL THEN 'return_not_read'
            WHEN (v_back.amount, v_back.fee) <> (v_step.amount, 0) THEN 'amount_differs'
            ELSE v_bank.problem END;
        END IF;
      END IF;
    END IF;
$new$,
       $old$      WHEN pg_catalog.jsonb_array_length(v_shares) > 500 THEN 'too_many_funds' END);
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 8,
       $new$        v_reason := COALESCE(v_reason, 'opening_holds_less');
$new$,
       $old$        v_reason := 'opening_holds_less';
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 9,
       $new$    IF v_reason = 'payout_crosses_the_opening' THEN
      -- What the processor keeps for the step itself can be released, so it comes first.
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'reason', 'cost_not_released', 'count', 1, 'amount', c.amount)), '[]')
        INTO v_waits
        FROM private.processor_payouts AS p
       CROSS JOIN LATERAL private.accounting_costs_to_release(
         p_tenant_id, p.settlement_account_id, ARRAY[CASE v_step.event
           WHEN 'payout_left' THEN p.balance_transaction_id
           ELSE p.failure_balance_transaction_id END]) AS c
       WHERE p.settlement_account_id = v_step.settlement_account_id
         AND p.payout_id = v_step.payout_id
         AND p.revision = v_step.revision
         AND c.amount <> 0;
    END IF;

    IF v_opening_amount IS NOT NULL AND (
      v_reason IS NULL
      OR private.accounting_payout_for_a_person(v_step.event, v_reason, v_waits)
    ) THEN
$new$,
       $old$    IF v_opening_amount IS NOT NULL AND v_reason IS NULL THEN
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 10,
       $new$          WHEN v_arrived.retired AND NOT private.accounting_account_holds(
            p_tenant_id, (v_bank_facts ->> 'account_id')::UUID, v_shares,
            v_given_back -> (v_bank_facts ->> 'account_id')) THEN 'bank_money_moved' END);
$new$,
       $old$          WHEN v_arrived.retired AND EXISTS (
            SELECT 1
              FROM pg_catalog.jsonb_array_elements(v_shares) AS s(share)
             CROSS JOIN LATERAL (
               SELECT COALESCE(pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount)), 0)
                      - COALESCE((v_given_back #>> ARRAY[
                          v_bank_facts ->> 'account_id', s.share ->> 'fund_id'])::BIGINT, 0) AS cents
                 FROM private.accounting_entry_lines AS l
                WHERE l.tenant_id = p_tenant_id
                  AND l.account_id = (v_bank_facts ->> 'account_id')::UUID
                  AND l.fund_id = (s.share ->> 'fund_id')::UUID
             ) AS held
             WHERE (s.share ->> 'amount')::BIGINT
                     NOT BETWEEN LEAST(held.cents, 0) AND GREATEST(held.cents, 0)
          ) THEN 'bank_money_moved' END);
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 11,
       $new$           AND i.source_event = 'payout_arrived'
           AND NOT private.accounting_payout_undone(i.tenant_id, i.id);
$new$,
       $old$           AND i.source_event = 'payout_arrived';
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 12,
       $new$          v_shares := v_detail.shares;
          v_known := v_detail.shares;
$new$,
       $old$          v_shares := v_detail.shares;
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 13,
       $new$          v_reason := 'payout_' || v_exact.state;

          -- Its list doesn't fit or holds a kind that Core doesn't know. What is booked of it can
          -- still help a person.
          IF v_exact.state IN ('differs', 'unknown_kind') AND v_list IS NOT NULL THEN
            SELECT * INTO v_detail
              FROM private.accounting_payout_detail(
                p_tenant_id, p_legal_entity_id, v_step.settlement_account_id, v_step.payout_id,
                v_list, opening_date, NULL);
            v_known := v_detail.shares;
            v_opening_role := v_from_role;
            v_opening_amount := v_detail.opening;

            -- What the processor keeps for the payout itself is on no list.
            SELECT COALESCE(pg_catalog.jsonb_agg(
                     pg_catalog.jsonb_build_object(
                       'reason', w.reason, 'count', w.count, 'amount', w.amount)
                     ORDER BY w.reason COLLATE "C"), '[]')
              INTO v_waits
              FROM (
                SELECT k.reason, pg_catalog.sum(k.count) AS count, pg_catalog.sum(k.amount) AS amount
                  FROM (
                    SELECT t.reason, t.count, t.amount
                      FROM pg_catalog.jsonb_to_recordset(v_detail.waits)
                             AS t(reason TEXT, count BIGINT, amount BIGINT)
                    UNION ALL
                    SELECT 'cost_not_released', 1, c.amount
                      FROM private.processor_payouts AS p
                     CROSS JOIN LATERAL private.accounting_costs_to_release(
                       p_tenant_id, p.settlement_account_id, ARRAY[p.balance_transaction_id]) AS c
                     WHERE p.settlement_account_id = v_step.settlement_account_id
                       AND p.payout_id = v_step.payout_id
                       AND p.revision = v_step.revision
                       AND c.amount <> 0
                  ) AS k
                 GROUP BY k.reason
              ) AS w;
          END IF;
$new$,
       $old$          v_reason := 'payout_' || v_exact.state;
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 14,
       $new$              v_lefts || pg_catalog.jsonb_build_object(
                'from_the_opening', v_used, 'listed', v_listed),
              v_lasts -> v_step.settlement_account_id::TEXT);
          v_by_balance := TRUE;
          v_after_payout_id := v_balance.after_payout_id;
          v_reason := v_balance.reason;
          v_waits := v_balance.waits;
          v_shares := v_balance.held;
          v_known := v_balance.held;
$new$,
       $old$              v_lefts || pg_catalog.jsonb_build_object('from_the_opening', v_used),
              v_lasts -> v_step.settlement_account_id::TEXT);
          v_by_balance := TRUE;
          v_after_payout_id := v_balance.after_payout_id;
          v_reason := v_balance.reason;
          v_waits := v_balance.waits;
          v_shares := v_balance.held;
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 15,
       $new$          FROM private.settlement_exact_snapshot(v_step.settlement_account_id, v_step.payout_id);
        v_list := v_exact.snapshot_revision;
$new$,
       $old$          FROM private.settlement_exact_snapshot(v_step.settlement_account_id, v_step.payout_id);
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 16,
       $new$          -- What left and arrived before the books opened has no entry whose shares could turn.
          v_reason := CASE WHEN (
            SELECT d.arrived_before
              FROM private.processor_payouts AS o
             CROSS JOIN private.accounting_opening_zone(
                     p_tenant_id, p_legal_entity_id, opening_date) AS z(name)
             CROSS JOIN LATERAL private.accounting_payout_days(
                     o, z.name, z.name, opening_date) AS d
             WHERE o.settlement_account_id = v_step.settlement_account_id
               AND o.payout_id = v_step.original_payout_id
             ORDER BY o.revision DESC LIMIT 1
          ) THEN 'payout_crosses_the_opening' ELSE 'original_not_released' END;
$new$,
       $old$          v_reason := 'original_not_released';
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 17,
       $new$    v_counted := '[]';
    v_part := NULL;
    v_list := NULL;
    v_known := '[]';
    v_open := NULL;
    v_by_hand := NULL;
    v_date := COALESCE($new$,
       $old$    v_counted := '[]';
    v_date := COALESCE($old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 18,
       $new$  v_listed JSONB := '{}';
  v_list INTEGER;
  v_known JSONB;
  v_open JSONB;
  v_by_hand JSONB;
  v_review RECORD;
$new$,
       $old$  v_accounts RECORD;
  v_lines JSONB;
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text,jsonb)', 19,
       $new$p_treatment text, p_reason text, p_by_hand jsonb DEFAULT NULL::jsonb, OUT blocks jsonb$new$,
       $old$p_treatment text, p_reason text, OUT blocks jsonb$old$),
      ('private.accounting_payout_content(jsonb)', 1,
       $new$        'balance', p_facts -> 'balance',
        'by_hand', p_facts -> 'by_hand')),
$new$,
       $old$        'balance', p_facts -> 'balance')),
$old$),
      ('private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid)', 1,
       $new$                AND i.source_fact_id = c.fact_id
                AND NOT private.accounting_payout_undone(i.tenant_id, i.id))), c.component_id
$new$,
       $old$                AND i.source_fact_id = c.fact_id)), c.component_id
$old$),
      ('private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid)', 2,
       $new$    COALESCE((p_step ->> 'undoes_intent_id')::UUID, private.accounting_payout_first_step(
      p_tenant_id, (p_step ->> 'settlement_account_id')::UUID, p_step ->> 'follows_payout_id')),
    COALESCE((p_step ->> 'by_hand')::BOOLEAN, FALSE),
    CASE WHEN p_step ->> 'event' <> 'payout_taken_back' THEN (
      SELECT pg_catalog.count(*) + 1 FROM private.accounting_posting_intents AS i
       WHERE i.tenant_id = p_tenant_id
         AND i.settlement_account_id = (p_step ->> 'settlement_account_id')::UUID
         AND i.payout_id = p_step ->> 'payout_id'
         AND i.source_event = p_step ->> 'event') END,
$new$,
       $old$    private.accounting_payout_first_step(
      p_tenant_id, (p_step ->> 'settlement_account_id')::UUID, p_step ->> 'follows_payout_id'),
$old$),
      ('private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid)', 3,
       $new$    payout_intent_id, payout_by_hand, payout_round, currency, amount,$new$,
       $old$    payout_intent_id, currency, amount,$old$),
      ('private.accounting_payout_first_step(uuid,uuid,text)', 1,
       $new$       OR i.source_event = 'payout_arrived' AND i.payout_intent_id IS NULL)
     AND NOT private.accounting_payout_undone(i.tenant_id, i.id);
$new$,
       $old$       OR i.source_event = 'payout_arrived' AND i.payout_intent_id IS NULL);
$old$),
      ('private.accounting_payout_from_the_opening(private.accounting_posting_intents)', 1,
       $new$      THEN COALESCE(private.accounting_payout_balance_text(p_intent) -> 'opening', '[]'::JSONB)
    WHEN (p_intent).payout_by_hand
      THEN COALESCE(private.accounting_payout_by_hand_text(p_intent) -> 'opening', '[]'::JSONB)
$new$,
       $old$      THEN COALESCE(private.accounting_payout_balance_text(p_intent) -> 'opening', '[]'::JSONB)
$old$),
      ('private.accounting_payout_totals(jsonb)', 1,
       $new$             'amount', p_review #> '{totals,returned}'))
         || CASE WHEN pg_catalog.jsonb_exists(p_review -> 'totals', 'taken_back')
              THEN pg_catalog.jsonb_build_object('taken_back', pg_catalog.jsonb_build_object(
                'payouts', pg_catalog.count(*) FILTER (
                  WHERE s.step ->> 'event' = 'payout_taken_back'),
                'amount', p_review #> '{totals,taken_back}'))
              ELSE '{}'::JSONB END
$new$,
       $old$             'amount', p_review #> '{totals,returned}'))
$old$),
      ('private.accounting_payouts_open(uuid,uuid,date,uuid[],uuid)', 1,
       $new$       AND i.payout_id IS NOT NULL
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS b
          WHERE b.tenant_id = i.tenant_id
            AND b.payout_intent_id = i.id
            AND b.source_event = 'payout_taken_back')
     GROUP BY 1, 2
$new$,
       $old$       AND i.payout_id IS NOT NULL
     GROUP BY 1, 2
$old$),
      ('private.accounting_opening_rest(uuid,uuid,bigint,text,uuid)', 1,
       $new$       AND i.opening_amount IS NOT NULL
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
$new$,
       $old$       AND i.opening_amount IS NOT NULL
$old$),
      ('private.accounting_opening_covers_payouts(private.accounting_posting_intents)', 1,
       $new$       AND pg_catalog.sign(i.opening_amount) = -n.side
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
$new$,
       $old$       AND pg_catalog.sign(i.opening_amount) = -n.side
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 1,
       $new$           WHEN j.class = 'charge' OR j.takes THEN 'gift_not_released'
$new$,
       $old$           WHEN j.class = 'charge' THEN 'gift_not_released'
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 2,
       $new$           WHEN j.class IN ('dispute', 'dispute_reversal') AND NOT j.takes THEN
             COALESCE((
$new$,
       $old$           WHEN j.class IN ('dispute', 'dispute_reversal') THEN
             COALESCE((
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 3,
       $new$     WHERE (m.class = 'charge' OR m.takes) AND NOT m.passes
$new$,
       $old$     WHERE m.class = 'charge' AND NOT m.passes
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 4,
       $new$           n.crosses, r.undone IS TRUE AS undone, r.takes IS TRUE AS takes
      FROM told AS t
      LEFT JOIN gift AS g ON g.contribution_id = t.contribution_id
      LEFT JOIN never AS n ON n.contribution_id = t.contribution_id
      LEFT JOIN turned AS r ON r.id = t.id
$new$,
       $old$           n.crosses
      FROM told AS t
      LEFT JOIN gift AS g ON g.contribution_id = t.contribution_id
      LEFT JOIN never AS n ON n.contribution_id = t.contribution_id
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 5,
       $new$           WHEN j.gift_id IS NULL THEN
             CASE WHEN j.contribution_id IN (SELECT u.contribution_id FROM gone AS u)
               THEN 'gift_given_back' ELSE 'gift_not_posted' END
           WHEN j.undone AND NOT j.takes THEN 'gift_given_back'
$new$,
       $old$           WHEN j.gift_id IS NULL THEN 'gift_not_posted'
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 6,
       $new$         END AS reason
      FROM judged AS j
  ), costed AS MATERIALIZED (
    -- Where nothing but the cost can be released, that comes first, and it is told apart from
    -- what the movement waits for.
    SELECT r.component_id AS id, r.amount
      FROM (
        SELECT pg_catalog.array_agg(n.id) AS ids
          FROM named AS n
         WHERE n.costs_count
           AND (n.reason = 'cost_not_released' OR n.reason IN (
             SELECT o.reason FROM (SELECT DISTINCT k.reason FROM named AS k) AS o
              WHERE private.accounting_payout_for_a_person(
                'payout_left', 'movements_waiting', pg_catalog.jsonb_build_array(
                  pg_catalog.jsonb_build_object('reason', o.reason)))))
      ) AS c
     CROSS JOIN LATERAL private.accounting_costs_to_release(p_tenant_id, p_account_id, c.ids) AS r
     WHERE c.ids IS NOT NULL
  )
  SELECT n.id,
         CASE WHEN n.reason = 'cost_not_released' THEN n.net
              WHEN c.amount IS NOT NULL THEN n.net - n.cost - c.amount
              WHEN p_component_ids IS NOT NULL AND n.cost_agrees AND n.reason IS NOT NULL
                THEN n.net - n.cost
              ELSE n.net END,
         CASE WHEN n.reason = 'cost_not_released' THEN
                -- Once the newest cost is booked, only the list says another one.
                CASE WHEN c.amount IS NULL THEN 'cost_not_ready'
                     WHEN c.amount = 0 THEN 'amount_differs' ELSE n.reason END
              ELSE n.reason END,
         n.intent_ids, n.in_the_opening
    FROM named AS n
    LEFT JOIN costed AS c ON c.id = n.id
   UNION ALL
  SELECT c.id, c.amount, 'cost_not_released', NULL, FALSE
    FROM costed AS c
    JOIN named AS n ON n.id = c.id
   WHERE n.reason <> 'cost_not_released' AND c.amount <> 0;
$new$,
       $old$         END,
         j.intent_ids, j.in_the_opening
    FROM judged AS j;
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 7,
       $new$             ELSE -m.fee END AS cost_agrees,
           COALESCE(b.cost, 0) AS cost
      FROM member AS m
      LEFT JOIN brought AS b ON b.id = m.id
  ), named AS MATERIALIZED (
    SELECT j.id, j.net, j.cost, j.in_the_opening, j.cost_agrees,
           -- What another payout took is booked for that one.
           CASE WHEN j.taken THEN '{}' ELSE j.intent_ids END AS intent_ids,
           -- With ids alone we already read the newest cost. A payout list may be older.
           NOT (j.taken OR j.before) AND j.currency = 'usd'
             AND (p_component_ids IS NULL OR NOT j.cost_agrees) AS costs_count,
         CASE
$new$,
       $old$             ELSE -m.fee END AS cost_agrees
      FROM member AS m
      LEFT JOIN brought AS b ON b.id = m.id
  )
  SELECT j.id, j.net,
         CASE
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 8,
       $new$           (t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                        'dispute_reversal') AND (
              t.source_id IN (SELECT f.source_id FROM failed AS f)
              OR NOT n.crosses OR r.evens)) IS TRUE
$new$,
       $old$           (t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure') AND (
              t.source_id IN (SELECT f.source_id FROM failed AS f)
              OR NOT n.crosses)) IS TRUE
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 9,
       $new$  ), gone AS MATERIALIZED (
    -- Payments that were given back, lost or failed before anyone posted them, so nobody can
    -- post them any more.
    SELECT u.contribution_id
      FROM (SELECT DISTINCT t.contribution_id FROM told AS t) AS u
     WHERE NOT EXISTS (SELECT 1 FROM gift AS g WHERE g.contribution_id = u.contribution_id)
       AND (EXISTS (
              SELECT 1 FROM public.staged_gifts AS s
               WHERE s.tenant_id = p_tenant_id
                 AND s.donation_id = u.contribution_id
                 AND s.status IN ('failed', 'refunded', 'voided'))
            OR EXISTS (
              SELECT 1 FROM public.donations AS d
               WHERE d.tenant_id = p_tenant_id
                 AND d.id = u.contribution_id
                 AND d.status IN ('failed', 'abandoned')))
  ), never AS MATERIALIZED (
    -- What came and went in one payout never was a gift. When the books opened in between,
    -- they hold its money and nothing that takes it out.
    SELECT t.contribution_id, pg_catalog.bool_or(t.before) AS crosses
      FROM told AS t
      JOIN gone AS u ON u.contribution_id = t.contribution_id
     WHERE t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                       'dispute_reversal')
     GROUP BY t.contribution_id
    HAVING pg_catalog.sum(t.amount) = 0
  ), part AS MATERIALIZED (
    SELECT u.component_id AS id, u.undone, u.takes_the_gift
      FROM (
        SELECT pg_catalog.array_agg(t.id) AS ids
          FROM told AS t
          JOIN gift AS g ON g.contribution_id = t.contribution_id
         WHERE t.class IN ('refund', 'refund_failure', 'dispute', 'dispute_reversal')
           AND NOT t.before
      ) AS o
     CROSS JOIN LATERAL private.accounting_movements_undone(
       p_tenant_id, p_legal_entity_id, p_opening_date, ARRAY[p_account_id], o.ids) AS u
     WHERE o.ids IS NOT NULL
  ), turned AS MATERIALIZED (
    -- What was undone before anyone booked it passes with what turned it, or with the payment.
    -- Once a payout went out like that, the gift's money is what came back after it.
    SELECT o.id, o.undone, o.takes,
           NOT o.takes AND (o.undone AND o.apart = 0
             OR COALESCE(o.apart + o.paid = 0, o.apart = o.came_back, FALSE)) AS evens
      FROM (
        SELECT s.*, s.takes_the_gift AND s.paid IS NULL AS takes
          FROM (
            SELECT t.id, p.undone, p.takes_the_gift,
                   pg_catalog.sum(t.amount) FILTER (WHERE p.undone) OVER same AS apart,
                   pg_catalog.sum(t.amount) FILTER (WHERE NOT p.undone) OVER same AS paid,
                   pg_catalog.sum(t.amount) FILTER (WHERE p.takes_the_gift) OVER same AS came_back
              FROM told AS t
              JOIN part AS p ON p.id = t.id
             WHERE NOT t.before
            WINDOW same AS (PARTITION BY t.contribution_id)
          ) AS s
      ) AS o
$new$,
       $old$  ), never AS MATERIALIZED (
    -- A payment that was given back before anyone posted it never was a gift. When the books
    -- opened in between, they hold its money and nothing that takes it out.
    SELECT t.contribution_id, pg_catalog.bool_or(t.before) AS crosses
      FROM told AS t
     WHERE t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure')
       AND t.contribution_id IS NOT NULL
       AND NOT EXISTS (SELECT 1 FROM gift AS g WHERE g.contribution_id = t.contribution_id)
     GROUP BY t.contribution_id
    HAVING pg_catalog.sum(t.amount) = 0
       AND (EXISTS (
              SELECT 1 FROM public.staged_gifts AS s
               WHERE s.tenant_id = p_tenant_id
                 AND s.donation_id = t.contribution_id
                 AND s.status IN ('failed', 'refunded', 'voided'))
            OR EXISTS (
              SELECT 1 FROM public.donations AS d
               WHERE d.tenant_id = p_tenant_id
                 AND d.id = t.contribution_id
                 AND d.status IN ('failed', 'abandoned')))
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 10,
       $new$       AND i.source_revision = p.revision
       AND i.source_event = 'payout_returned'
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
$new$,
       $old$       AND i.source_revision = p.revision
       AND i.source_event = 'payout_returned'
$old$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 3,
       $new$            -- An entry counts once, and for the movement that a list took it for, if one did. That
            -- payout stands only while its list and this name agree.
            (SELECT DISTINCT ON (i.id) j.component_id AS id, i.id AS intent_id
               FROM judged AS j
              CROSS JOIN LATERAL pg_catalog.unnest(j.posting_intent_ids) AS i(id)
              ORDER BY i.id, (j.component_id IN (SELECT l.id FROM listed AS l)) IS TRUE DESC,
                       j.component_id COLLATE "C")
$new$,
       $old$            SELECT j.component_id AS id, i.id AS intent_id
              FROM judged AS j
             CROSS JOIN LATERAL pg_catalog.unnest(j.posting_intent_ids) AS i(id)
$old$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 4,
       $new$         WHERE NOT f.before AND f.class IN ('payout', 'payout_reversal')
           AND (f.id IN (SELECT t.id FROM taken AS t)) IS NOT TRUE
        UNION ALL
$new$,
       $old$         WHERE NOT f.before AND f.class IN ('payout', 'payout_reversal')
        UNION ALL
$old$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 5,
       $new$  ), listed AS MATERIALIZED (
    -- What payouts with a list take in this release.
    SELECT m.component_id AS id
      FROM sent AS o
      LEFT JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.id = o.intent_id AND i.id = ANY (p_release_intents)
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = (p_debit).settlement_account_id
       AND m.payout_id = o.payout_id
       AND m.snapshot_revision = COALESCE(i.snapshot_revision,
             (p_booked #>> ARRAY['listed', o.fact_id::TEXT])::INTEGER)
     WHERE o.event = 'payout_left'
  ), judged AS MATERIALIZED (
    -- That is judged by itself, as for those payouts. Otherwise the rest could undo here what one
    -- of them took whole.
    SELECT m.*
      FROM (
        SELECT pg_catalog.array_agg(f.id) AS ids FROM fresh AS f
         WHERE NOT f.before AND (f.class IN ('payout', 'payout_reversal')) IS NOT TRUE
           AND (f.id IN (SELECT t.id FROM taken AS t)) IS NOT TRUE
         GROUP BY (f.id IN (SELECT l.id FROM listed AS l)) IS TRUE
      ) AS e
$new$,
       $old$  ), judged AS MATERIALIZED (
    SELECT m.*
      FROM (
        SELECT pg_catalog.array_agg(f.id) AS ids FROM fresh AS f
         WHERE NOT f.before AND (f.class IN ('payout', 'payout_reversal')) IS NOT TRUE
           AND (f.id IN (SELECT t.id FROM taken AS t)) IS NOT TRUE
      ) AS e
$old$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 6,
       $new$       AND i.payout_id = o.payout_id
       AND i.source_event = o.event
       AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
$new$,
       $old$       AND i.payout_id = o.payout_id
       AND i.source_event = o.event
$old$),
      ('private.accounting_payout_balance_holds(private.accounting_posting_intents,bigint,boolean)', 1,
       $new$        OR pg_catalog.num_nonnulls(
             (p_intent).snapshot_revision, (p_intent).payout_intent_id,
             NULLIF((p_intent).payout_by_hand, FALSE)) = 1)
$new$,
       $old$        OR pg_catalog.num_nonnulls(
             (p_intent).snapshot_revision, (p_intent).payout_intent_id) = 1)
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 1,
       $new$      (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event
        || CASE WHEN (p_intent).source_event = 'payout_taken_back'
             THEN ':' || (p_intent).payout_intent_id::TEXT ELSE '' END)
    AND private.accounting_payout_rounds_hold(p_intent)
    AND private.accounting_shares_total(v_shares) = v_payout.amount
$new$,
       $old$      (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event)
    AND private.accounting_shares_total(v_shares) = v_payout.amount
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 2,
       $new$      'recorded_on', (CASE WHEN (p_intent).source_event = 'payout_taken_back'
        THEN (p_intent).admitted_at ELSE v_payout.recorded_at END AT TIME ZONE v_books.zone)::DATE,
$new$,
       $old$      'recorded_on', (v_payout.recorded_at AT TIME ZONE v_books.zone)::DATE,
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 3,
       $new$      'balance', v_balance_facts,
      'by_hand', v_by_hand,
$new$,
       $old$      'balance', v_balance_facts,
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 4,
       $new$    v_shares := COALESCE(v_split.shares, '[]'::JSONB);
  END IF;

  IF (p_intent).payout_by_hand THEN
    v_by_hand := v_intent #> '{payout,by_hand}';
    v_step_holds := v_step_holds
      AND private.accounting_payout_for_a_person(
        (p_intent).source_event, v_by_hand ->> 'because',
        COALESCE(v_by_hand -> 'waits', '[]'::JSONB))
      AND (v_by_hand ->> 'snapshot_revision' IS NULL OR EXISTS (
        SELECT 1 FROM private.settlement_snapshots AS n
         WHERE n.settlement_account_id = (p_intent).settlement_account_id
           AND n.payout_id = (p_intent).payout_id
           AND n.revision = (v_by_hand ->> 'snapshot_revision')::INTEGER));
    v_by_hand := pg_catalog.jsonb_build_object(
      'because', v_by_hand -> 'because',
      'waits', v_by_hand -> 'waits',
      'snapshot_revision', v_by_hand -> 'snapshot_revision',
      'opening', v_part);
  END IF;

$new$,
       $old$    v_shares := COALESCE(v_split.shares, '[]'::JSONB);
  END IF;

$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 5,
       $new$    v_step_holds := v_step_holds AND v_part IS NOT NULL;

    -- The shares that a person gave are the whole payout already.
    IF NOT (p_intent).payout_by_hand THEN
      v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
    END IF;
$new$,
       $old$    v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
    v_step_holds := v_step_holds AND v_part IS NOT NULL;
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 6,
       $new$        v_bank_facts := v_arrived.intent_content::JSONB #> '{payout,bank}';
      ELSIF (p_intent).payout_by_hand THEN
        SELECT * INTO v_bank
          FROM private.payout_bank_account(
            (p_intent).tenant_id, (p_intent).legal_entity_id, v_books.preparation,
            (p_intent).settlement_account_id, v_payout.destination_id);
        v_from_role := 'bank';
        v_bank_facts := pg_catalog.jsonb_build_object(
          'destination_id', v_payout.destination_id,
          'link_revision', v_bank.link_revision,
          'bank_account_id', v_bank.bank_account_id,
          'account_id', v_bank.account_id);
        v_step_holds := v_step_holds AND v_bank.problem IS NULL;
      END IF;
$new$,
       $old$        v_bank_facts := v_arrived.intent_content::JSONB #> '{payout,bank}';
      END IF;
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 7,
       $new$        AND v_follows.accounting_date <= (p_intent).accounting_date;
    ELSIF (p_intent).payout_by_hand THEN
      v_shares := private.accounting_payout_shares((p_intent).tenant_id, (p_intent).id);
      v_step_holds := v_days.arrived_before AND NOT v_days.returned_before;
    ELSE
$new$,
       $old$        AND v_follows.accounting_date <= (p_intent).accounting_date;
    ELSE
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 8,
       $new$    IF (p_intent).payout_by_hand THEN
      v_shares := private.accounting_payout_shares((p_intent).tenant_id, (p_intent).id);
      v_opening_role := v_from_role;
      v_opening_amount := (p_intent).opening_amount;
    ELSIF v_payout.original_payout_id IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(
$new$,
       $old$    IF v_payout.original_payout_id IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 9,
       $new$     AND i.source_event = 'payout_arrived'
     AND NOT private.accounting_payout_undone(i.tenant_id, i.id);

  IF (p_intent).source_event = 'payout_taken_back' THEN
    -- The entry of the step once more, the other way round, on the day that it has.
    SELECT pg_catalog.max(l.account_role) FILTER (WHERE l.ordinal = 1),
           pg_catalog.max(l.account_role) FILTER (WHERE l.ordinal = 2)
      INTO v_from_role, v_to_role
      FROM private.accounting_effect_lines AS l
     WHERE l.tenant_id = (p_intent).tenant_id AND l.posting_intent_id = v_follows.id;
    v_shares := private.accounting_payout_shares((p_intent).tenant_id, v_follows.id);
    v_bank_facts := v_follows.intent_content::JSONB #> '{payout,bank}';
    v_own_day := v_follows.accounting_date;
    v_day := v_own_day;
    v_step_holds := (v_follows.settlement_account_id, v_follows.payout_id, v_follows.source_revision)
      = ((p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_revision);
  ELSIF (p_intent).source_event = 'payout_left' THEN
$new$,
       $old$     AND i.source_event = 'payout_arrived';

  IF (p_intent).source_event = 'payout_left' THEN
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 10,
       $new$     AND i.id = (p_intent).payout_intent_id
     AND CASE WHEN (p_intent).source_event = 'payout_taken_back'
           THEN private.accounting_payout_undo_problem(i) IS NULL
           ELSE i.id = private.accounting_payout_first_step(
             (p_intent).tenant_id, (p_intent).settlement_account_id,
             CASE WHEN (p_intent).source_event = 'payout_left'
               THEN v_payout.original_payout_id ELSE v_payout.payout_id END) END;
$new$,
       $old$     AND i.id = (p_intent).payout_intent_id
     AND i.id = private.accounting_payout_first_step(
           (p_intent).tenant_id, (p_intent).settlement_account_id,
           CASE WHEN (p_intent).source_event = 'payout_left'
             THEN v_payout.original_payout_id ELSE v_payout.payout_id END);
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 11,
       $new$  v_by_hand JSONB;
  v_text RECORD;
BEGIN
$new$,
       $old$  v_text RECORD;
BEGIN
$old$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 1,
       $new$           AND CASE
             WHEN (p_intent).payout_intent_id IS NULL THEN TRUE
             WHEN (p_intent).source_event = 'payout_taken_back'
               THEN private.accounting_payout_turned(p_intent)
             -- What was taken back may name a first step that was taken back after it.
             WHEN private.accounting_payout_undone((p_intent).tenant_id, (p_intent).id) THEN EXISTS (
               SELECT 1 FROM private.accounting_posting_intents AS f
                WHERE f.tenant_id = (p_intent).tenant_id
                  AND f.id = (p_intent).payout_intent_id
                  AND f.settlement_account_id = (p_intent).settlement_account_id
                  AND f.payout_id = CASE WHEN (p_intent).source_event = 'payout_left'
                        THEN p.original_payout_id ELSE p.payout_id END
                  AND f.source_event = 'payout_left')
             ELSE (p_intent).payout_intent_id = private.accounting_payout_first_step(
                  (p_intent).tenant_id, (p_intent).settlement_account_id,
                  CASE WHEN (p_intent).source_event = 'payout_left'
                    THEN p.original_payout_id ELSE p.payout_id END) END
$new$,
       $old$           AND ((p_intent).payout_intent_id IS NULL
             OR (p_intent).payout_intent_id = private.accounting_payout_first_step(
                  (p_intent).tenant_id, (p_intent).settlement_account_id,
                  CASE WHEN (p_intent).source_event = 'payout_left'
                    THEN p.original_payout_id ELSE p.payout_id END))
$old$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 2,
       $new$             (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event
               || CASE WHEN (p_intent).source_event = 'payout_taken_back'
                    THEN ':' || (p_intent).payout_intent_id::TEXT ELSE '' END)
           AND private.accounting_payout_rounds_hold(p_intent)
           AND (private.accounting_payout_by_hand_text(p_intent) IS NOT NULL)
                 = (p_intent).payout_by_hand
           AND p.currency = (p_intent).currency
$new$,
       $old$             (p_intent).settlement_account_id, (p_intent).payout_id, (p_intent).source_event)
           AND p.currency = (p_intent).currency
$old$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 3,
       $new$             COALESCE(
               private.accounting_payout_balance_text(p_intent),
               private.accounting_payout_by_hand_text(p_intent)) -> 'opening') AS o(share)
$new$,
       $old$             private.accounting_payout_balance_text(p_intent) -> 'opening') AS o(share)
$old$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 4,
       $new$    -- Of a payout that was shared from a balance, or by a person, its text says what the opening
    -- held.
$new$,
       $old$    -- Of a payout that was shared from a balance, its text says what the opening held.
$old$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 5,
       $new$     WHERE l.ordinal % 2 = 1
       AND ((p_intent).payout_by_hand
         OR private.accounting_payout_balance_text(p_intent) IS NOT NULL)
$new$,
       $old$     WHERE l.ordinal % 2 = 1 AND private.accounting_payout_balance_text(p_intent) IS NOT NULL
$old$),
      ('private.accounting_payout_release_complete(private.accounting_releases)', 1,
       $new$    AND r.content -> 'payout_rounds' = (
      SELECT pg_catalog.jsonb_agg(b.payout_round ORDER BY b.ordinal) FROM booked AS b)
    -- What a person booked or took back stands alone, so its reason is about nothing else.
    AND ((p_release).gift_count = 1 OR NOT EXISTS (
      SELECT 1 FROM booked AS b
       WHERE b.payout_by_hand OR b.source_event = 'payout_taken_back'))
    AND r.content -> 'lines' = (
$new$,
       $old$    AND r.content -> 'lines' = (
$old$),
      ('private.accounting_payout_release_complete(private.accounting_releases)', 2,
       $new$                   FILTER (WHERE b.source_event = 'payout_returned'), 0))
               || pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
                 'taken_back', pg_catalog.sum((b.text #>> '{payout,amount}')::BIGINT)
                   FILTER (WHERE b.source_event = 'payout_taken_back')))
$new$,
       $old$                   FILTER (WHERE b.source_event = 'payout_returned'), 0))
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 1,
       $new$    v_release.id := v_release_id;
    v_release.legal_entity_id := v_entity;
    v_release.native_preparation := v_candidate.native_preparation;
    v_release.holds := v_holds;
    v_release.period_start := v_periods[1];
    v_release.policy_version := v_candidate.policy_version;
    v_release.mapping_version := v_candidate.mapping_version;
    v_release.review_content := v_candidate.content;
    v_release.review_sha256 := v_candidate.content_sha256;
    v_release.mapping_coverage_content := v_mapped.content;
    v_release.mapping_coverage_sha256 := v_mapped.content_sha256;
    v_release.reason := v_reason;
    v_release.command_id := p_command_id;
    v_release := private.accounting_store_release(
      v_ctx, v_release, v_intents, p_correlation_id);
$new$,
       $old$    INSERT INTO private.accounting_releases (
      id, tenant_id, legal_entity_id, sequence, destination, native_preparation, source_family,
      holds, period_start, currency, gift_count, amount, policy_version, mapping_version,
      review_content, review_sha256, mapping_coverage_content, mapping_coverage_sha256,
      reason, released_by, released_by_assignment_id, command_id
    )
    SELECT v_release_id, v_ctx.tenant_id, v_entity,
           COALESCE((SELECT pg_catalog.max(r.sequence) FROM private.accounting_releases AS r
                      WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity), 0) + 1,
           'core_ledger', v_candidate.native_preparation, 'posted_contributions',
           v_holds, v_periods[1],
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

    -- Each gift, refund, cost or step of a payout is an entry of its own. All Funds of the release first, in one order,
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
                        || CASE WHEN l.expense_function IS NULL THEN '{}'::JSONB
                             ELSE pg_catalog.jsonb_build_object(
                               'expense_function', l.expense_function,
                               'activity_region', l.activity_region) END
                        || CASE WHEN l.account_id IS NULL THEN '{}'::JSONB
                             ELSE pg_catalog.jsonb_build_object('account_id', l.account_id) END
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
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 3,
       $new$  v_mapped RECORD;
BEGIN
$new$,
       $old$  v_mapped RECORD;
  v_evidence TEXT;
  v_posting RECORD;
  v_posted JSONB;
BEGIN
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 1,
       $new$                    WHERE c.id IS NULL
                      AND o.currency = 'usd'
                      AND o.class NOT IN ('payout', 'payout_reversal')
                      AND ((o.account_id, o.id) IN (
                        SELECT w.account_id, w.id FROM whole AS w
                         WHERE w.evens AND w.id IS NOT NULL)) IS NOT TRUE)::BIGINT AS unbooked,
                  -- What such an entry and its payment are apart in the month.
                  (SELECT COALESCE(pg_catalog.sum(w.amount), 0) FROM whole AS w
                    WHERE w.evens AND w.day < v_next)::BIGINT AS passed
$new$,
       $old$                    WHERE c.id IS NULL
                      AND o.currency = 'usd'
                      AND o.class NOT IN ('payout', 'payout_reversal'))::BIGINT AS unbooked
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 2,
       $new$             FROM booked AS o
             JOIN counted AS c ON c.intent_id = o.intent_id
            WHERE (o.intent_id IN (
              SELECT w.intent_id FROM whole AS w
               WHERE w.evens AND w.intent_id IS NOT NULL)) IS NOT TRUE
         ) AS e
$new$,
       $old$             FROM booked AS o
             JOIN counted AS c ON c.intent_id = o.intent_id
         ) AS e
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 3,
       $new$               e.amount - h.amount + e.later - e.sooner + m.unbooked + m.passed - m.amount AS difference
$new$,
       $old$               e.amount - h.amount + e.later - e.sooner + m.unbooked - m.amount AS difference
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 4,
       $new$       OFFSET 0
     ) AS x
    UNION ALL
    SELECT 3, 'payout', h.payout_id, h.accounting_date, NULL, h.amount, 'usd', 'payout_left',
           'by_hand_differs', h.off, h.off, h.account_id, NULL, NULL
      FROM by_hand AS h
    UNION ALL
    SELECT 4, 'processor_cost', c.component_id, c.happened_on, c.happened_at, NULL, NULL, NULL,
$new$,
       $old$       OFFSET 0
     ) AS x
    UNION ALL
    SELECT 4, 'processor_cost', c.component_id, c.happened_on, c.happened_at, NULL, NULL, NULL,
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 5,
       $new$  ), by_hand AS MATERIALIZED (
    -- What a person said of a payout whose list has become whole since and says otherwise. It
    -- can be taken back and released, unless another payout stands on it.
    SELECT o.settlement_account_id AS account_id, o.payout_id, o.accounting_date, o.amount, k.off
      FROM (
        SELECT i AS intent, i.settlement_account_id, i.payout_id, i.accounting_date,
               (i.intent_content::JSONB #>> '{payout,amount}')::BIGINT AS amount,
               s.snapshot_revision
          FROM private.accounting_posting_intents AS i
         CROSS JOIN LATERAL private.settlement_exact_snapshot(
                 i.settlement_account_id, i.payout_id) AS s
         WHERE i.tenant_id = p_tenant_id
           AND i.legal_entity_id = p_legal_entity_id
           AND i.source_event = 'payout_left'
           AND i.payout_by_hand
           AND i.accounting_date < v_next
           AND s.state = 'exact'
           AND NOT private.accounting_payout_goes_by_balance(
                 i.settlement_account_id, i.payout_id, s.state, s.snapshot_revision)
           AND NOT private.accounting_payout_undone(i.tenant_id, i.id)
           AND private.accounting_payout_undo_problem(i) IS DISTINCT FROM 'payout_counted'
        OFFSET 0
      ) AS o
     CROSS JOIN LATERAL private.accounting_payout_detail(
             p_tenant_id, p_legal_entity_id, o.settlement_account_id, o.payout_id,
             o.snapshot_revision, v_opening, NULL) AS d
     CROSS JOIN LATERAL (
       -- What Core books for it once it is taken back.
       SELECT private.accounting_shares_joined(
                d.shares, private.accounting_opening_part(
                  private.accounting_shares_joined(
                    private.accounting_opening_rest(
                      p_tenant_id, p_legal_entity_id, p_native_preparation,
                      'processor_clearing', NULL),
                    private.accounting_payout_from_the_opening(o.intent), 1),
                  private.accounting_opening_shares(
                    p_tenant_id, p_legal_entity_id, p_native_preparation, 'processor_clearing'),
                  d.opening), 1) AS shares
     ) AS l
     CROSS JOIN LATERAL (
       SELECT (pg_catalog.sum(pg_catalog.abs((x.share ->> 'amount')::BIGINT)) / 2)::BIGINT AS off
         FROM pg_catalog.jsonb_array_elements(private.accounting_shares_joined(
                l.shares, private.accounting_payout_shares(p_tenant_id, (o.intent).id), -1))
                AS x(share)
     ) AS k
     WHERE d.waits = '[]'::JSONB
       AND private.accounting_shares_total(l.shares) = o.amount
       AND k.off <> 0
  ), finding AS MATERIALIZED (
$new$,
       $old$  ), finding AS MATERIALIZED (
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 6,
       $new$     WHERE (c.agrees AND (NOT c.over OR c.passed OR (e.intent_id IN (
         SELECT w.intent_id FROM whole AS w WHERE w.evens AND w.intent_id IS NOT NULL
       )) IS TRUE)) IS NOT TRUE
$new$,
       $old$     WHERE (c.agrees AND NOT c.over) IS NOT TRUE
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 7,
       $new$               pg_catalog.bool_or(o.over) AS over,
               -- A refund or a dispute that is its movement is right, whichever payout had that:
               -- all that the payout had of the gift came and went before anyone booked it.
               pg_catalog.bool_or(o.agrees AND (
                 o.disputed OR o.source_event = 'refund')) AS passed
          FROM (
            SELECT c.*, c.amount = n.amount AS agrees, n.disputed, n.source_event,
                   (c.intent_id IN (SELECT g.intent_id FROM gone AS g)) IS TRUE AS over
              FROM counted AS c
$new$,
       $old$               pg_catalog.bool_or(o.over) AS over
          FROM (
            SELECT c.*, c.amount = n.amount AS agrees, n.disputed,
                   NOT c.of_the_cost AND EXISTS (
                     SELECT 1 FROM private.settlement_snapshot_members AS m
                      WHERE m.settlement_account_id = c.account_id
                        AND m.component_id = c.id
                        AND (m.settlement_account_id, m.payout_id, m.snapshot_revision) IN (
                          SELECT f.account_id, f.payout_id, f.revision FROM finished AS f)) AS over
              FROM counted AS c
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 8,
       $new$  ), gone AS MATERIALIZED (
    -- An entry that a payout with a list left behind when it took the movement. A cost never
    -- is: the processor's own sum has it, and the end of the month compares that with the books.
    SELECT DISTINCT b.intent_id, b.posted_gift_id AS gift_id
      FROM booked AS b
      JOIN counted AS c ON c.intent_id = b.intent_id AND NOT c.of_the_cost
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = c.account_id AND m.component_id = c.id
      JOIN finished AS f
        ON f.account_id = m.settlement_account_id
       AND f.payout_id = m.payout_id
       AND f.revision = m.snapshot_revision
     WHERE NOT b.after AND NOT b.taken
  ), doubt AS MATERIALIZED (
    SELECT g.id AS gift_id, a.id AS account_id, d.stripe_payment_intent_id AS payment_intent_id
      FROM (SELECT o.gift_id FROM gone AS o UNION SELECT t.gift_id FROM turned AS t) AS x
      JOIN public.posted_gifts AS g ON g.tenant_id = p_tenant_id AND g.id = x.gift_id
      JOIN public.donations AS d ON d.tenant_id = g.tenant_id AND d.id = g.donation_id
      JOIN private.settlement_accounts AS a
        ON a.tenant_id = d.tenant_id
       AND a.legal_entity_id = p_legal_entity_id
       AND a.provider_account_id = d.provider_account_ref
       AND a.livemode = d.livemode
  ), whole AS MATERIALIZED (
    -- The gift's own entry is right when it is what stays of its payment, by now or at the end
    -- of the month, whichever payout has which part: the charge that stands, both sides of every
    -- try that failed, and what was undone before anyone booked it. A refund or a dispute that
    -- has its own entry is judged by itself. So is a second payment, and one side of what was
    -- undone, unless a payout with a list took it.
    SELECT o.*, 0 IN (pg_catalog.sum(o.amount) OVER gift,
                      pg_catalog.sum(o.amount) FILTER (WHERE o.day < v_next) OVER gift) AS evens
      FROM (
        SELECT g.gift_id, i.id AS intent_id, NULL::UUID AS account_id, NULL::TEXT AS id,
               e.entry_date AS day, COALESCE(l.credit_amount, -l.debit_amount) AS amount
          FROM doubt AS g
          JOIN private.accounting_posting_intents AS i
            ON i.tenant_id = p_tenant_id
           AND i.legal_entity_id = p_legal_entity_id
           AND i.posted_gift_id = g.gift_id
           AND i.source_event = 'gift_posted'
          JOIN private.accounting_entries AS e
            ON e.tenant_id = i.tenant_id
           AND e.posting_intent_id = i.id
           AND e.native_preparation = p_native_preparation
          JOIN private.accounting_entry_lines AS l
            ON l.tenant_id = e.tenant_id
           AND l.entry_id = e.id
           AND l.account_role = 'processor_clearing'
        UNION ALL
        SELECT t.gift_id, NULL, t.account_id, t.id, t.day, t.amount
          FROM turned AS t
         WHERE t.counts
           AND (t.evens OR EXISTS (
             SELECT 1 FROM private.settlement_snapshot_members AS m
              WHERE m.settlement_account_id = t.account_id
                AND m.component_id = t.id
                AND (m.settlement_account_id, m.payout_id, m.snapshot_revision) IN (
                  SELECT f.account_id, f.payout_id, f.revision FROM finished AS f
                   WHERE f.in_time)))
        UNION ALL
        SELECT g.gift_id, NULL, n.account_id, n.id, n.day, n.amount
          FROM newest AS n
          -- The failure of a try can name its charge alone.
          LEFT JOIN fell AS f ON f.account_id = n.account_id AND f.source_id = n.source_id
          JOIN doubt AS g
            ON g.account_id = n.account_id
           AND g.payment_intent_id = COALESCE(f.payment_intent_id, n.payment_intent_id)
         WHERE n.class IN ('charge', 'charge_failure')
           AND n.since
           AND n.currency = 'usd'
           AND ((n.account_id, n.id) IN (SELECT d.account_id, d.id FROM doubled AS d)) IS NOT TRUE
      ) AS o
    WINDOW gift AS (PARTITION BY o.gift_id)
  ), left_over AS MATERIALIZED (
$new$,
       $old$  ), left_over AS MATERIALIZED (
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 9,
       $new$       AND (t.source_id IS NULL OR NOT t.again AND NOT t.fallen AND t.last)
       AND ((n.account_id, n.id) IN (SELECT o.account_id, o.id FROM doubled AS o)) IS NOT TRUE
$new$,
       $old$       AND (t.source_id IS NULL OR NOT t.again AND NOT t.fallen AND t.last)
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 10,
       $new$      LEFT JOIN dispute AS v ON v.settlement_account_id = t.account_id AND v.component_id = t.id
      LEFT JOIN turned AS r ON r.account_id = t.account_id AND r.id = t.id
$new$,
       $old$      LEFT JOIN dispute AS v ON v.settlement_account_id = t.account_id AND v.component_id = t.id
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 11,
       $new$             WHEN t.gift_id IS NULL THEN i.problem
             WHEN r.id IS NOT NULL THEN CASE WHEN NOT r.evens THEN 'not_in_giving' END
             WHEN t.class = 'charge' THEN CASE WHEN (t.account_id, t.id) IN (
               SELECT o.account_id, o.id FROM doubled AS o) THEN 'not_in_giving' END
$new$,
       $old$             WHEN t.gift_id IS NULL THEN i.problem
             WHEN t.class = 'charge' THEN NULL
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 12,
       $new$  ), turned AS MATERIALIZED (
    -- What was undone before anyone booked it needs no entry, once it came back.
    SELECT u.settlement_account_id AS account_id, u.component_id AS id,
           u.posted_gift_id AS gift_id, n.day, n.amount,
           n.since AND n.currency = 'usd' AS counts,
           pg_catalog.sum(n.amount) FILTER (WHERE n.since)
             OVER (PARTITION BY n.account_id, n.source_id, n.currency) = 0 AS evens
      FROM private.accounting_movements_undone(
             p_tenant_id, p_legal_entity_id, v_opening, v_accounts, NULL) AS u
      JOIN newest AS n ON n.account_id = u.settlement_account_id AND n.id = u.component_id
     WHERE u.undone
  ), named AS MATERIALIZED (
    -- The payment that a booked payout took a gift for.
    SELECT t.component_id AS id
      FROM (
        SELECT s.posting_intent_id, s.component_id
          FROM private.accounting_payout_sources AS s WHERE s.tenant_id = p_tenant_id
        UNION ALL
        SELECT c.posting_intent_id, c.component_id
          FROM private.accounting_payout_counted AS c WHERE c.tenant_id = p_tenant_id
      ) AS t
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.id = t.posting_intent_id
       AND i.source_event = 'gift_posted'
  ), doubled AS MATERIALIZED (
    -- A payment that went through once more. The gift is the one that a payout took, else the
    -- first, and Giving knows of no other.
    SELECT o.account_id, o.id
      FROM (
        SELECT t.account_id, t.id, pg_catalog.row_number() OVER (
                 PARTITION BY t.account_id, t.payment_intent_id
                 ORDER BY (t.id IN (SELECT k.id FROM named AS k)) IS TRUE DESC, t.created_at,
                          t.id COLLATE "C") AS place
          FROM (
            SELECT n.account_id, n.id, n.payment_intent_id, n.created_at,
                   pg_catalog.count(*) OVER (
                     PARTITION BY n.account_id, n.payment_intent_id) AS tries
              FROM newest AS n
              LEFT JOIN fell AS f ON f.account_id = n.account_id AND f.source_id = n.source_id
             WHERE n.class = 'charge' AND n.payment_intent_id IS NOT NULL AND f.source_id IS NULL
          ) AS t
         WHERE t.tries > 1
      ) AS o
     WHERE o.place > 1
  ), dispute AS MATERIALIZED (
    SELECT v.*
$new$,
       $old$  ), dispute AS MATERIALIZED (
    SELECT v.*
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 13,
       $new$       SELECT CASE COALESCE(u.source_event, b.source_event)
                WHEN 'payout_left' THEN p.balance_transaction_id
                ELSE p.failure_balance_transaction_id END AS id
         FROM private.processor_payouts AS p
         -- A step that was taken back stands for the movement that it had.
         LEFT JOIN private.accounting_posting_intents AS t
           ON t.tenant_id = p_tenant_id
          AND t.id = b.intent_id
          AND t.source_event = 'payout_taken_back'
         LEFT JOIN private.accounting_posting_intents AS u
           ON u.tenant_id = t.tenant_id AND u.id = t.payout_intent_id
$new$,
       $old$       SELECT CASE b.source_event WHEN 'payout_left' THEN p.balance_transaction_id
                ELSE p.failure_balance_transaction_id END AS id
         FROM private.processor_payouts AS p
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 14,
       $new$       AND (e.entry_date >= v_next
         OR i.source_event NOT IN ('payout_left', 'payout_taken_back') AND f.in_time IS NOT TRUE)
$new$,
       $old$       AND (e.entry_date >= v_next OR i.source_event <> 'payout_left' AND f.in_time IS NOT TRUE)
$old$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $new$                  'left_entry_id', CASE WHEN i.source_event <> 'payout_taken_back' THEN (
                    SELECT e.id FROM private.accounting_entries AS e
                     WHERE e.tenant_id = i.tenant_id
                       AND e.posting_intent_id = i.payout_intent_id) END)
                  || private.accounting_payout_undoing(i),
$new$,
       $old$                  'left_entry_id', (
                    SELECT e.id FROM private.accounting_entries AS e
                     WHERE e.tenant_id = i.tenant_id
                       AND e.posting_intent_id = i.payout_intent_id)),
$old$),
      ('tenant_guard.read_accounting_chart(uuid,uuid)', 1,
       $new$         AND f.fund_kind NOT IN ('missionary', 'system')
    ) ELSE '[]'::JSONB END,
    -- Only a payout that a person books may name it.
    'fee_cover_fund', CASE WHEN v_asked THEN (
      SELECT pg_catalog.jsonb_build_object(
               'fund_id', f.id, 'name', f.name, 'is_active', COALESCE(f.is_active, FALSE))
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.is_reserved_fee_cover
    ) END,
$new$,
       $old$         AND f.fund_kind NOT IN ('missionary', 'system')
    ) ELSE '[]'::JSONB END,
$old$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $new$                 'amount', i.intent_content::JSONB #> '{payout,amount}',
                 'by_hand', i.payout_by_hand,
                 'date', i.accounting_date,
$new$,
       $old$                 'amount', i.intent_content::JSONB #> '{payout,amount}',
                 'date', i.accounting_date,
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

DROP FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT, JSONB);
REVOKE ALL ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT) IS
  'The next steps of the processor''s payouts of one month, or the ones named, with what a release would record and its text. The review and the command read the same function. A step that can''t be booked says why (AL-3702).';

DROP FUNCTION private.accounting_payout_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT);
DROP FUNCTION private.accounting_payout_undoing(private.accounting_posting_intents);
DROP FUNCTION private.accounting_payout_turned(private.accounting_posting_intents);
DROP FUNCTION private.accounting_store_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID);
DROP FUNCTION private.accounting_payout_review(UUID, UUID, JSONB, JSONB, JSONB);
DROP FUNCTION private.accounting_account_holds(UUID, UUID, JSONB, JSONB);
DROP FUNCTION private.accounting_payout_undo_problem(private.accounting_posting_intents);
COMMENT ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID, TEXT[]) IS
  'Each movement of a payout''s kept list, or each one that the caller names, with the booked gift, refund, steps of a dispute, cost or returned payout that it is, or the reason why the books can''t let it go yet. from_the_opening: no entry holds it, because the opening balances do. p_own_intent_id is the payout''s own intent once it is stored (AL-3702).';
COMMENT ON FUNCTION private.accounting_payout_window(UUID, UUID, DATE, private.settlement_components, BOOLEAN, private.settlement_components, BOOLEAN, UUID[], UUID[], JSONB, JSONB) IS
  'What the processor''s balance gained and lost between two payouts that name no gifts, by Fund, from the entries of its movements: p_debit is the later payout''s own movement, p_before the earlier one''s. p_everything takes what wasn''t available yet as well. p_booked and p_counted are what the same release has booked and counted and not stored; p_booked also says what the payouts among them took of the opening balances (from_the_opening); p_release_intents is all that the release stored, and p_later_intents what it stored after this payout, with the payout itself. What a payout with a list took whole in an earlier release isn''t judged or named again: it goes with that payout. opening is what no entry holds because the opening balances still do (AL-3702).';
DROP FUNCTION private.accounting_costs_to_release(UUID, UUID, TEXT[]);
DROP FUNCTION private.accounting_movements_undone(UUID, UUID, DATE, UUID[], TEXT[]);
DROP FUNCTION private.accounting_payout_for_a_person(TEXT, TEXT, JSONB);
DROP FUNCTION private.accounting_payout_choice_valid(JSONB);
DROP FUNCTION private.accounting_payout_rounds_hold(private.accounting_posting_intents);
DROP FUNCTION private.accounting_payout_by_hand_text(private.accounting_posting_intents);
DROP FUNCTION private.accounting_payout_undone(UUID, UUID);

DROP INDEX private.accounting_posting_intents_payout_fact_idx;
DROP INDEX private.accounting_posting_intents_payout_intent_idx;

ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_source_key,
  ADD CONSTRAINT accounting_posting_intents_source_key
    UNIQUE NULLS NOT DISTINCT (tenant_id, posted_gift_id, source_event, source_fact_id),
  DROP CONSTRAINT accounting_posting_intents_payout_key,
  ADD CONSTRAINT accounting_posting_intents_payout_key
    UNIQUE (tenant_id, settlement_account_id, payout_id, source_event),
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check
    CHECK ((((gift_dispute_id IS NOT NULL) = (source_event = ANY (ARRAY['dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text]))) AND
CASE
    WHEN (source_event = ANY (ARRAY['payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, payout_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0) AND
    CASE source_event
        WHEN 'payout_left'::text THEN ((num_nonnulls(snapshot_revision, payout_intent_id) <= 1) AND ((opening_amount IS NULL) OR (payout_intent_id IS NULL)))
        ELSE ((snapshot_revision IS NULL) AND (num_nonnulls(payout_intent_id, opening_amount) = 1))
    END)
    ELSE ((num_nonnulls(payout_id, snapshot_revision, payout_intent_id, opening_amount) = 0) AND
    CASE
        WHEN (source_event = ANY (ARRAY['processor_cost'::text, 'processor_cost_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, component_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0))
        ELSE ((posted_gift_id IS NOT NULL) AND (num_nonnulls(settlement_account_id, component_id) = 0) AND
        CASE
            WHEN (source_event = 'gift_posted'::text) THEN (num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0)
            WHEN (source_event = ANY (ARRAY['refund'::text, 'dispute_opened'::text, 'dispute_lost'::text, 'dispute_lost_more'::text])) THEN ((source_fact_id IS NOT NULL) AND (returns_intent_id IS NULL))
            WHEN (source_event = ANY (ARRAY['dispute_won'::text, 'dispute_called_off'::text, 'dispute_won_after_loss'::text])) THEN (source_fact_id IS NOT NULL)
            ELSE (num_nulls(source_fact_id, returns_intent_id) = 0)
        END)
    END)
END)),
  DROP CONSTRAINT accounting_posting_intents_round_check,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check
    CHECK ((source_event = ANY (ARRAY['gift_posted'::text, 'refund'::text, 'refund_returned'::text, 'processor_cost'::text, 'processor_cost_returned'::text, 'dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text, 'payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text]))),
  DROP COLUMN payout_round,
  DROP COLUMN payout_by_hand;

COMMENT ON COLUMN private.accounting_posting_intents.snapshot_revision IS
  'The list of the payout''s movements that the shares by Fund were worked out from. NULL for a payout that reverses another and for one that names no movements, which private.accounting_payout_balances has (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.payout_intent_id IS
  'The first booked step of a payout, whose shares this one moves on: its arrival, its return, or a payout that reverses it. NULL for a first step (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
