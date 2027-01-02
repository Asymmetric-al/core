-- Rollback of 20270357367008_al3702_settle_processor_money.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It refuses
-- while an admitted gift or an entry exists. From the functions that the migration changed in
-- named places it takes only the lines that the migration added, and stops when it doesn't find
-- them. The functions that it replaced get their older text back.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents, private.accounting_entries IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries) THEN
    RAISE EXCEPTION 'the books hold gifts or entries; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.settle_processor_money(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID);
DROP FUNCTION public.preview_settled_money(UUID, UUID, JSONB);
DROP FUNCTION public.read_money_to_settle(UUID, UUID);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.settle_processor_money(UUID, UUID, JSONB, TEXT, TEXT, UUID, UUID);
DROP FUNCTION tenant_guard.preview_settled_money(UUID, UUID, JSONB);
DROP FUNCTION tenant_guard.read_money_to_settle(UUID, UUID);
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
      ('private.accounting_posting_intent_complete()', 1,
       $new$    IF (CASE WHEN NEW.money_id IS NOT NULL THEN private.accounting_money_complete(NEW)
          WHEN NEW.component_id IS NOT NULL THEN private.accounting_cost_complete(NEW)
$new$,
       $old$    IF (CASE WHEN NEW.component_id IS NOT NULL THEN private.accounting_cost_complete(NEW)
$old$),
      ('private.accounting_release_complete()', 1,
       $new$    RAISE EXCEPTION 'accounting_release_not_posted'
      USING ERRCODE = '23514';
  END IF;

  -- What stands for a movement of the processor is never more than the movement.
  IF private.accounting_release_exceeds(NEW) THEN
    RAISE EXCEPTION 'accounting_movement_booked_twice'
      USING ERRCODE = '23514';
  END IF;
$new$,
       $old$    RAISE EXCEPTION 'accounting_release_not_posted'
      USING ERRCODE = '23514';
  END IF;
$old$),
      ('private.accounting_release_complete()', 2,
       $new$          WHEN 'payouts' THEN private.accounting_payout_release_complete(NEW)
          WHEN 'money' THEN private.accounting_money_release_complete(NEW)
$new$,
       $old$          WHEN 'payouts' THEN private.accounting_payout_release_complete(NEW)
$old$),
      ('private.accounting_release_evidence(uuid,uuid)', 1,
       $new$|| CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
                    WHEN i.money_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                      'event', i.source_event, 'fact_id', i.source_fact_id, 'money_id', i.money_id)
$new$,
       $old$|| CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $new$CASE WHEN l.account_role IN (
                                'bank', 'expense', 'other_asset', 'other_liability', 'other_income')
                                THEN '' ELSE 'account_id' END$new$,
       $old$CASE WHEN l.account_role = 'bank' THEN '' ELSE 'account_id' END$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $new$                    WHEN i.money_id IS NOT NULL THEN private.native_money_intent_holds(i)
                    WHEN i.component_id IS NOT NULL THEN private.native_cost_intent_holds(i)
$new$,
       $old$                    WHEN i.component_id IS NOT NULL THEN private.native_cost_intent_holds(i)
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $new$'money_fact_id', CASE WHEN i.money_id IS NOT NULL THEN i.source_fact_id END,
                             'money_id', i.money_id,
                             'money_component_id', i.money_component_id,
                             'money_dispute_id', i.money_dispute_id,
                             'refund_id', CASE WHEN i.posted_gift_id IS NOT NULL AND i.gift_dispute_id IS NULL
                                                AND i.money_id IS NULL
$new$,
       $old$'refund_id', CASE WHEN i.posted_gift_id IS NOT NULL AND i.gift_dispute_id IS NULL
$old$),
      ('private.native_book_faults(uuid,uuid,bigint)', 1,
       $new$AND r.holds = CASE WHEN i.money_id IS NOT NULL THEN 'money'
                                  WHEN i.component_id IS NOT NULL THEN 'costs'
$new$,
       $old$AND r.holds = CASE WHEN i.component_id IS NOT NULL THEN 'costs'
$old$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $new$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
              WHEN i.money_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                'money', pg_catalog.jsonb_build_object(
                  'money_id', i.money_id,
                  'kind', i.intent_content::JSONB #> '{money,kind}',
                  'amount', i.intent_content::JSONB #> '{money,amount}',
                  'class', i.intent_content::JSONB #> '{source,class}',
                  'settled_entry_id', (
                    SELECT e.id FROM private.accounting_entries AS e
                     WHERE e.tenant_id = i.tenant_id
                       AND e.posting_intent_id = i.money_intent_id),
                  -- What came back of it can have been taken back, and booked again.
                  'undone_entry_id', (
                    SELECT e.id
                      FROM private.accounting_posting_intents AS u
                      JOIN private.accounting_entries AS e
                        ON e.tenant_id = u.tenant_id AND e.posting_intent_id = u.id
                     WHERE u.tenant_id = i.tenant_id
                       AND u.money_intent_id = i.id
                       AND (u.source_event = 'money_taken_back'
                            OR u.id = private.accounting_money_booked(u.tenant_id, u.money_id))
                     ORDER BY u.source_event = 'money_taken_back' DESC
                     LIMIT 1)),
                'dates', i.intent_content::JSONB -> 'dates'
                  || pg_catalog.jsonb_build_object(
                    'treatment', i.intent_content::JSONB -> 'treatment'))
$new$,
       $old$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
$old$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $new$         AND i.source_event <> 'gift_posted'
         AND i.money_id IS NULL
$new$,
       $old$         AND i.source_event <> 'gift_posted'
$old$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 2,
       $new$         AND i.component_id IS NOT NULL
    ),
    'money', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'money_id', i.money_id,
                 'event', i.source_event,
                 'kind', i.intent_content::JSONB #> '{money,kind}',
                 'class', i.intent_content::JSONB #> '{source,class}',
                 'amount', i.intent_content::JSONB #> '{money,amount}',
                 'date', i.accounting_date,
                 'entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = g.posting_intent_id),
                 'settled_entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = i.money_intent_id),
                 'dates', i.intent_content::JSONB -> 'dates'
                   || pg_catalog.jsonb_build_object(
                     'treatment', i.intent_content::JSONB -> 'treatment'))
               ORDER BY g.ordinal), '[]'::JSONB)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.release_id = v_release.id
         AND i.money_id IS NOT NULL
    ),
$new$,
       $old$         AND i.component_id IS NOT NULL
    ),
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 1,
       $new$
    -- What came back of money that a person had settled goes with its step.
    IF v_holds = 'refunds' THEN
      PERFORM private.accounting_money_returns(v_ctx, v_release, v_intents, p_correlation_id);
    END IF;
  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
$new$,
       $old$  EXCEPTION
    WHEN SQLSTATE 'P1063' THEN
$old$),
      ('private.accounting_refund_facts_stored(uuid,uuid,date,timestamp with time zone,uuid[],uuid,uuid)', 1,
       $new$                       AND i.gift_dispute_id = f.dispute_id
                       AND i.source_revision = f.step)
                  -- Nor what a person settled, because the books had nothing left for it.
                  AND NOT EXISTS (
                    SELECT 1 FROM private.accounting_posting_intents AS i
                     WHERE i.tenant_id = p_tenant_id
                       AND i.source_event IN ('money_settled', 'money_returned')
                       AND i.money_id = CASE WHEN f.step IS NULL THEN f.id
                             ELSE private.accounting_dispute_fact_id(f.dispute_id, f.step) END
                       AND NOT EXISTS (
                       SELECT 1 FROM private.accounting_posting_intents AS k
                        WHERE k.tenant_id = i.tenant_id
                          AND k.money_intent_id = i.id
                          AND k.source_event = 'money_taken_back'))
$new$,
       $old$                       AND i.gift_dispute_id = f.dispute_id
                       AND i.source_revision = f.step)
$old$),
      ('private.close_gift_changes(uuid,uuid,bigint,date)', 1,
       $new$                AND b.source_fact_id = private.accounting_refund_fact_id(
                  l.posted_gift_id, l.source_key, l.entry_kind))
           AND NOT EXISTS (
             SELECT 1 FROM private.accounting_posting_intents AS b
              WHERE b.tenant_id = l.tenant_id
                AND b.source_event IN ('money_settled', 'money_returned')
                AND b.money_id = private.accounting_refund_fact_id(
                  l.posted_gift_id, l.source_key, l.entry_kind)
                AND NOT EXISTS (
                  SELECT 1 FROM private.accounting_posting_intents AS k
                   WHERE k.tenant_id = b.tenant_id
                     AND k.money_intent_id = b.id
                     AND k.source_event = 'money_taken_back'))
$new$,
       $old$                AND b.source_fact_id = private.accounting_refund_fact_id(
                  l.posted_gift_id, l.source_key, l.entry_kind))
$old$),
      ('private.accounting_gift_changes_not_booked(uuid,uuid,bigint)', 1,
       $new$          AND b.source_fact_id = private.accounting_refund_fact_id(
            l.posted_gift_id, l.source_key, l.entry_kind))
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS b
        WHERE b.tenant_id = l.tenant_id
          AND b.source_event IN ('money_settled', 'money_returned')
          AND b.money_id = private.accounting_refund_fact_id(
            l.posted_gift_id, l.source_key, l.entry_kind)
          AND NOT EXISTS (
          SELECT 1 FROM private.accounting_posting_intents AS k
           WHERE k.tenant_id = b.tenant_id
             AND k.money_intent_id = b.id
             AND k.source_event = 'money_taken_back'))
$new$,
       $old$          AND b.source_fact_id = private.accounting_refund_fact_id(
            l.posted_gift_id, l.source_key, l.entry_kind))
$old$),
      ('private.accounting_dispute_steps_not_booked(uuid,uuid,bigint)', 1,
       $new$          AND i.gift_dispute_id = s.gift_dispute_id
          AND i.source_revision = s.step)
     AND NOT EXISTS (
       SELECT 1 FROM private.accounting_posting_intents AS i
        WHERE i.tenant_id = s.tenant_id
          AND (i.money_id = private.accounting_dispute_fact_id(s.gift_dispute_id, s.step)
            -- Of a payment that nobody posted, a loss that was won back before anyone booked
            -- it is no loss. The money's return settles both.
            OR g.id IS NULL AND s.kind = 'lost'
              AND i.money_id = private.accounting_dispute_fact_id(s.gift_dispute_id, s.step + 1))
          AND i.source_event IN ('money_settled', 'money_returned')
          AND NOT EXISTS (
          SELECT 1 FROM private.accounting_posting_intents AS k
           WHERE k.tenant_id = i.tenant_id
             AND k.money_intent_id = i.id
             AND k.source_event = 'money_taken_back'))
$new$,
       $old$          AND i.gift_dispute_id = s.gift_dispute_id
          AND i.source_revision = s.step)
$old$),
      ('private.accounting_mapping_waiting(uuid,uuid,date,uuid[])', 1,
       $new$                        AND r.gift_dispute_id = s.gift_dispute_id
                        AND r.source_revision = s.step)
                   AND NOT EXISTS (
                     SELECT 1 FROM private.accounting_posting_intents AS r
                      WHERE r.tenant_id = s.tenant_id
                        AND r.money_id = private.accounting_dispute_fact_id(
                          s.gift_dispute_id, s.step))))))
$new$,
       $old$                        AND r.gift_dispute_id = s.gift_dispute_id
                        AND r.source_revision = s.step)))))
$old$),
      ('private.accounting_mapping_waiting(uuid,uuid,date,uuid[])', 2,
       $new$                        AND COALESCE(r.money_id, r.source_fact_id)
                          = private.accounting_refund_fact_id(
                            e.posted_gift_id, e.source_key, e.entry_kind))) OR EXISTS (
$new$,
       $old$                        AND r.source_fact_id = private.accounting_refund_fact_id(
                          e.posted_gift_id, e.source_key, e.entry_kind))) OR EXISTS (
$old$),
      ('private.accounting_gifts_not_released(uuid,uuid,date,date)', 1,
       $new$            AND i.posted_gift_id = g.id
            AND i.money_id IS NULL)
$new$,
       $old$            AND i.posted_gift_id = g.id)
$old$),
      ('private.close_gifts(uuid,uuid,bigint,date)', 1,
       $new$            AND i.posted_gift_id = g.id
            AND i.money_id IS NULL)
$new$,
       $old$            AND i.posted_gift_id = g.id)
$old$),
      ('private.accounting_costs_open(uuid,uuid,date,uuid[],uuid)', 1,
       $new$  ), explained AS MATERIALIZED (
    SELECT b.settlement_account_id AS account_id, b.component_id AS component
      FROM (
        SELECT pg_catalog.array_agg(n.component) AS ids
          FROM newest AS n
          JOIN kinds AS k
            ON k.type = n.type AND k.reporting_category = n.reporting_category
         WHERE k.class IS NULL
      ) AS u
     CROSS JOIN LATERAL private.accounting_movements_booked(
       p_tenant_id, p_legal_entity_id, u.ids, '{}') AS b
     WHERE u.ids IS NOT NULL
       AND b.booked = b.amount
       AND (b.by_hand OR b.by_core <> 0)
  ), waiting AS (
    SELECT n.*, COALESCE(h.amount, 0) AS booked,
$new$,
       $old$  ), waiting AS (
    SELECT n.*, COALESCE(h.amount, 0) AS booked,
$old$),
      ('private.accounting_costs_open(uuid,uuid,date,uuid[],uuid)', 2,
       $new$             -- A kind of movement that Core doesn't know waits until a person says what it was,
             -- unless the books have all of it from when Core still knew it.
             WHEN k.class IS NULL THEN ((n.account_id, n.component) IN (
               SELECT e.account_id, e.component FROM explained AS e)) IS NOT TRUE
$new$,
       $old$             WHEN k.class IS NULL THEN TRUE
$old$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $new$      'accounting_date', v_facts -> 'accounting_date')
      || CASE WHEN v_way IS NULL THEN '{}'::JSONB
           ELSE pg_catalog.jsonb_build_object('by_hand', v_way OPERATOR(pg_catalog.-) 'reason') END);

    IF v_state = 'in' THEN
$new$,
       $old$      'accounting_date', v_facts -> 'accounting_date'));

    IF v_state = 'in' THEN
$old$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 2,
       $new$    v_reason := NULL;
    v_way := private.accounting_movement_in_the_way(
      v_by_hand -> (v_cost.settlement_account_id::TEXT || '/' || v_cost.component_id),
      -v_amount, TRUE);

    IF v_whole IS NULL THEN
      v_state := 'waits';
      v_reason := 'cost_' || v_cost.state;
    ELSIF v_way IS NOT NULL THEN
      -- A person booked the movement while it was called something else. That entry goes first.
      v_state := 'waits';
      v_reason := v_way ->> 'reason';
$new$,
       $old$    v_reason := NULL;

    IF v_whole IS NULL THEN
      v_state := 'waits';
      v_reason := 'cost_' || v_cost.state;
$old$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 3,
       $new$  v_by_hand := private.accounting_movements_to_compare(p_tenant_id, p_legal_entity_id);

  FOR v_cost IN
$new$,
       $old$  FOR v_cost IN
$old$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 4,
       $new$  v_accounts RECORD;
  v_lines JSONB;
  v_by_hand JSONB;
  v_way JSONB;
BEGIN
$new$,
       $old$  v_accounts RECORD;
  v_lines JSONB;
BEGIN
$old$),
      ('tenant_guard.read_accounting_release_review(uuid,uuid,date,uuid)', 1,
       $new$                 'revision', c.gift -> 'revision',
                 'by_hand', c.gift -> 'by_hand')
               ORDER BY c.place), '[]'::JSONB)
$new$,
       $old$                 'revision', c.gift -> 'revision')
               ORDER BY c.place), '[]'::JSONB)
$old$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 1,
       $new$      ) || CASE WHEN v_reason = v_way ->> 'reason' THEN pg_catalog.jsonb_build_object(
             'by_hand', v_way OPERATOR(pg_catalog.-) 'reason')
           ELSE '{}'::JSONB END
      || CASE WHEN v_state = 'in' THEN pg_catalog.jsonb_build_object(
$new$,
       $old$      ) || CASE WHEN v_state = 'in' THEN pg_catalog.jsonb_build_object(
$old$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 2,
       $new$    v_way := private.accounting_movement_in_the_way(
      v_by_hand -> v_asked::TEXT, (v_gift.facts ->> 'amount')::BIGINT, FALSE);

    IF v_gift.outcome = 'policy_not_ready'
$new$,
       $old$    IF v_gift.outcome = 'policy_not_ready'
$old$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 3,
       $new$      v_state := 'released';
      v_reason := NULL;
    ELSIF v_state IN ('in', 'held') AND v_way IS NOT NULL THEN
      -- A person booked the payment before Giving knew the gift. That entry goes first.
      v_state := 'waits';
      v_reason := v_way ->> 'reason';
$new$,
       $old$      v_state := 'released';
      v_reason := NULL;
$old$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 4,
       $new$  v_by_hand := private.accounting_movements_to_compare(p_tenant_id, p_legal_entity_id);

  FOR v_asked IN
$new$,
       $old$  FOR v_asked IN
$old$),
      ('private.accounting_release_candidate(uuid,uuid,tenant_guard.command_context,date,uuid[])', 5,
       $new$  v_terms JSONB := '[]';
  v_by_hand JSONB;
  v_way JSONB;
BEGIN
$new$,
       $old$  v_terms JSONB := '[]';
BEGIN
$old$),
      ('private.accounting_dispute_moves(uuid,uuid[],text[])', 1,
       $new$    -- A movement is what its newest evidence says, whatever the provider called it before.
    SELECT n.account_id, n.id, n.source_id, n.reporting_category = 'dispute' AS taken,
           n.created_at
      FROM (
        SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
               c.settlement_account_id AS account_id, c.component_id AS id, c.source_id,
               c.reporting_category, c.provider_created_at AS created_at
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = ANY (p_account_ids)
           AND (c.settlement_account_id, c.component_id) IN (
             SELECT k.settlement_account_id, k.component_id
               FROM private.settlement_components AS k
              WHERE k.settlement_account_id = ANY (p_account_ids)
                AND k.reporting_category IN ('dispute', 'dispute_reversal')
                AND CASE WHEN p_dispute_ids IS NULL
                           OR k.source_id IN (SELECT pg_catalog.unnest(p_dispute_ids)) THEN 1 END = 1)
         ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
                  c.revision DESC
      ) AS n
     WHERE n.reporting_category IN ('dispute', 'dispute_reversal')
       AND CASE WHEN p_dispute_ids IS NULL
                  OR n.source_id IN (SELECT pg_catalog.unnest(p_dispute_ids)) THEN 1 END = 1
$new$,
       $old$    SELECT DISTINCT ON (c.settlement_account_id, c.component_id)
           c.settlement_account_id AS account_id, c.component_id AS id, c.source_id,
           c.reporting_category = 'dispute' AS taken, c.provider_created_at AS created_at
      FROM private.settlement_components AS c
     WHERE c.settlement_account_id = ANY (p_account_ids)
       AND c.reporting_category IN ('dispute', 'dispute_reversal')
       AND CASE WHEN p_dispute_ids IS NULL
                  OR c.source_id IN (SELECT pg_catalog.unnest(p_dispute_ids)) THEN 1 END = 1
     ORDER BY c.settlement_account_id, c.component_id, (c.from_balance IS TRUE) DESC,
              c.revision DESC
$old$),
      ('private.accounting_dispute_moves(uuid,uuid[],text[])', 2,
       $new$       AND (i.gift_dispute_id = s.gift_dispute_id OR i.money_dispute_id = s.gift_dispute_id)
$new$,
       $old$       AND i.gift_dispute_id = s.gift_dispute_id
$old$),
      ('private.accounting_dispute_standing(uuid,uuid)', 1,
       $new$         AND (i.gift_dispute_id = p_gift_dispute_id OR i.money_dispute_id = p_gift_dispute_id)
$new$,
       $old$         AND i.gift_dispute_id = p_gift_dispute_id
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $new$        'month_state', v_answer -> 'period_state')
        || CASE WHEN v_reason = v_way ->> 'reason' THEN pg_catalog.jsonb_build_object(
             'by_hand', v_way OPERATOR(pg_catalog.-) 'reason') ELSE '{}'::JSONB END
$new$,
       $old$        'month_state', v_answer -> 'period_state')
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 2,
       $new$      v_reason := v_fact.dispute ->> 'nothing';
    ELSIF v_way IS NOT NULL THEN
      -- A person booked the movement before Giving knew what it was. That entry goes first.
      v_reason := v_way ->> 'reason';
$new$,
       $old$      v_reason := v_fact.dispute ->> 'nothing';
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 3,
       $new$       AND i.source_fact_id = v_before;

    -- A loss moves only what the dispute hadn't taken before.
    v_way := private.accounting_movement_in_the_way(
      v_by_hand -> v_fact.refund_id::TEXT, CASE
        WHEN v_fact.event IN ('refund', 'dispute_opened') THEN -v_fact.amount
        -- Earlier ready takes in this review draw on the same withdrawal. Released takes
        -- already count in v_by_hand, and a waiting take reserves nothing.
        WHEN v_fact.event = 'dispute_lost_more' THEN -v_fact.amount - COALESCE((
          SELECT pg_catalog.sum((i.item #>> '{shown,amount}')::BIGINT)
            FROM pg_catalog.jsonb_array_elements(v_items) AS i(item)
           WHERE i.item #>> '{shown,event}' = 'dispute_lost_more'
             AND i.item #>> '{shown,state}' = 'ready'
             AND i.item #>> '{shown,dispute,id}' = v_fact.dispute ->> 'id'), 0)
        WHEN v_fact.event <> 'dispute_lost' THEN v_fact.amount
        WHEN v_fact.dispute ->> 'opening' IS NOT NULL THEN 0
        ELSE LEAST(0, -v_fact.amount - COALESCE((
          SELECT pg_catalog.sum(COALESCE(l.debit_amount, -l.credit_amount))
            FROM private.accounting_effect_lines AS l
           WHERE l.tenant_id = p_tenant_id
             AND l.posting_intent_id = v_refund.id
             AND l.account_role = 'processor_clearing'), 0)) END::BIGINT, FALSE);
$new$,
       $old$       AND i.source_fact_id = v_before;
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 4,
       $new$  v_by_hand := private.accounting_movements_to_compare(p_tenant_id, p_legal_entity_id);

  FOR v_fact IN
    SELECT f.*, c.treatment
$new$,
       $old$  FOR v_fact IN
    SELECT f.*, c.treatment
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 5,
       $new$  v_before_on DATE;
  v_by_hand JSONB;
  v_way JSONB;
  v_after UUID[];
$new$,
       $old$  v_before_on DATE;
  v_after UUID[];
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 6,
       $new$  content := (pg_catalog.jsonb_build_object(
    'review_version', CASE WHEN v_has_steps THEN 4 ELSE 2 END,
$new$,
       $old$  content := pg_catalog.jsonb_build_object(
    'review_version', CASE WHEN v_has_steps THEN 4 ELSE 2 END,
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 7,
       $new$    'totals', v_totals
  ) || (
    -- What a person had settled of a dispute and now comes back with its step.
    SELECT CASE WHEN pg_catalog.count(*) = 0 THEN '{}'::JSONB
             ELSE pg_catalog.jsonb_build_object('money_comes_back', pg_catalog.jsonb_agg(
               i.intent #> '{dispute,comes_back}' ORDER BY i.place)) END
      FROM pg_catalog.jsonb_array_elements(intents) WITH ORDINALITY AS i(intent, place)
     WHERE i.intent #>> '{dispute,comes_back}' IS NOT NULL
  ))::TEXT;
$new$,
       $old$    'totals', v_totals
  )::TEXT;
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 8,
       $new$               'above_the_gift', v_fact.dispute -> 'above_the_gift')
               || CASE WHEN v_fact.event = 'dispute_won_after_loss' THEN COALESCE((
                    SELECT pg_catalog.jsonb_build_object('comes_back',
                             pg_catalog.jsonb_build_object(
                               'money_id', b.money_id, 'amount', b.amount,
                               'intent_sha256', s.intent_sha256))
                      FROM private.accounting_money_coming_back(
                        p_tenant_id, opening_date, approved_at, (v_fact.dispute ->> 'id')::UUID,
                        (v_fact.dispute ->> 'step')::INTEGER) AS b
                      JOIN private.accounting_posting_intents AS s
                        ON s.tenant_id = p_tenant_id AND s.id = b.settled_id), '{}'::JSONB)
                    ELSE '{}'::JSONB END
$new$,
       $old$               'above_the_gift', v_fact.dispute -> 'above_the_gift')
$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 9,
       $new$         AND i.source_fact_id = v_fact.refund_id
    ) OR private.accounting_money_booked(p_tenant_id, v_fact.refund_id) IS NOT NULL THEN
      v_state := 'released';
    ELSIF private.accounting_money_booked(p_tenant_id, v_before) IS NOT NULL THEN
      -- What it gives back was settled by a person, so it goes the same way.
      v_state := 'excluded';
      v_reason := 'settled_by_hand';
$new$,
       $old$         AND i.source_fact_id = v_fact.refund_id
    ) THEN
      v_state := 'released';
$old$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 1,
       $new$     -- A pair absent from every payout list cannot take the gift from a listed pair.
     -- Of several listed pairs, the last to come back still carries the gift.
     ORDER BY r.gift_id,
           ((r.account_id, r.source_id) IN (
             SELECT d.account_id, d.source_id
               FROM part AS d
              WHERE d.undone
                AND (d.account_id, d.id) IN (
                  SELECT l.account_id, i.id FROM list AS l
                   CROSS JOIN LATERAL pg_catalog.unnest(l.ids) AS i(id)))) IS TRUE DESC,
           r.created_at DESC, r.id COLLATE "C" DESC
  )
  SELECT p.account_id, p.id, p.gift_id, p.undone,
         (p.account_id, p.id) IN (SELECT t.account_id, t.id FROM taker AS t)
    FROM told AS p;
$new$,
       $old$     ORDER BY r.gift_id, r.created_at DESC, r.id COLLATE "C" DESC
  )
  SELECT p.account_id, p.id, p.gift_id, p.undone,
         (p.account_id, p.id) IN (SELECT t.account_id, t.id FROM taker AS t)
    FROM part AS p;
$old$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 2,
       $new$     END
  ), part AS MATERIALIZED (
    SELECT t.* FROM told AS t WHERE t.undone IS NOT NULL
  ), list AS MATERIALIZED (
$new$,
       $old$     END
  ), list AS MATERIALIZED (
$old$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 3,
       $new$            AND r.refund_id = m.source_id
            AND r.state = 'failed'
       ) AND ((m.account_id, m.id) IN (
         SELECT h.account_id, h.component_id FROM hand AS h WHERE h.stands)) IS NOT TRUE
         AND NOT EXISTS (
$new$,
       $old$            AND r.refund_id = m.source_id
            AND r.state = 'failed'
       ) AND NOT EXISTS (
$old$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 4,
       $new$  ), half AS MATERIALIZED (
    -- What needs an entry of its own, because its other half has one by now.
    SELECT d.account_id, d.id FROM disputed AS d WHERE d.half_booked
     UNION ALL
    SELECT m.account_id, m.id
      FROM movement AS m
     WHERE m.category IN ('refund', 'refund_failure')
       AND (m.account_id, m.source_id) IN (
         SELECT o.account_id, o.source_id
           FROM movement AS o
          WHERE (o.account_id, o.id) IN (
            SELECT h.account_id, h.component_id FROM hand AS h WHERE h.stands OR h.kept))
  ), told AS MATERIALIZED (
    SELECT m.*, CASE WHEN ((m.account_id, m.id) IN (
                       SELECT h.account_id, h.id FROM half AS h)) IS NOT TRUE
                  THEN m.category <> 'charge' END AS undone
      FROM movement AS m
     WHERE CASE
$new$,
       $old$  ), part AS MATERIALIZED (
    SELECT m.*, m.category <> 'charge' AS undone
      FROM movement AS m
     WHERE CASE
$old$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 5,
       $new$  ), hand AS MATERIALIZED (
    -- What a person booked. What they took back stands for nothing, but what a payout had taken
    -- of it with its list needs another entry in its place.
    SELECT i.id, i.settlement_account_id AS account_id, i.money_component_id AS component_id,
           (i.id = private.accounting_money_booked(p_tenant_id, i.money_id)) IS TRUE AS stands,
           private.accounting_money_kept(p_tenant_id, i.id) AS kept
      FROM private.accounting_posting_intents AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.legal_entity_id = p_legal_entity_id
       AND i.money_id IS NOT NULL
  ), disputed AS MATERIALIZED (
    SELECT d.account_id, d.id, d.gift_dispute_id, d.half_booked
      FROM (
        SELECT v.settlement_account_id AS account_id, v.component_id AS id, v.gift_dispute_id,
               v.gift_cents, b.booked, pg_catalog.bool_or(b.booked OR (
                 (v.settlement_account_id, v.component_id) IN (
                   SELECT h.account_id, h.component_id FROM hand AS h WHERE h.kept)) IS TRUE) OVER (
                 PARTITION BY v.gift_dispute_id, v.turn) AS half_booked
          FROM (
            SELECT pg_catalog.array_agg(DISTINCT m.source_id) AS ids
              FROM movement AS m
             WHERE m.category IN ('dispute', 'dispute_reversal')
          ) AS o
         CROSS JOIN LATERAL private.accounting_dispute_moves(
                 p_tenant_id, p_account_ids, o.ids) AS v
         CROSS JOIN LATERAL (
           SELECT NOT v.posting_intent_ids <@ ARRAY(
                    SELECT h.id FROM hand AS h WHERE NOT h.stands)
                  OR ((v.settlement_account_id, v.component_id) IN (
                    SELECT h.account_id, h.component_id FROM hand AS h
                     WHERE h.stands)) IS TRUE AS booked
         ) AS b
         WHERE o.ids IS NOT NULL
      ) AS d
     WHERE d.id IS NOT NULL
       AND d.gift_cents > 0
       AND NOT d.booked
$new$,
       $old$  ), disputed AS MATERIALIZED (
    SELECT v.settlement_account_id AS account_id, v.component_id AS id, v.gift_dispute_id
      FROM (
        SELECT pg_catalog.array_agg(DISTINCT m.source_id) AS ids
          FROM movement AS m
         WHERE m.category IN ('dispute', 'dispute_reversal')
      ) AS o
     CROSS JOIN LATERAL private.accounting_dispute_moves(p_tenant_id, p_account_ids, o.ids) AS v
     WHERE o.ids IS NOT NULL
       AND v.component_id IS NOT NULL
       AND v.gift_cents > 0
       AND v.posting_intent_ids = '{}'
$old$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 6,
       $new$    SELECT DISTINCT ON (o.account_id, o.id)
           o.account_id, o.account_ref, o.livemode, o.gift_id, o.since, o.id, o.category,
           o.source_id, o.amount, o.created_at, o.there_at
      FROM (
        SELECT p.account_id, p.account_ref, p.livemode, p.gift_id, p.since, c.component_id AS id,
               c.reporting_category AS category, c.source_id, c.amount,
               c.provider_created_at AS created_at,
               GREATEST(c.provider_created_at, c.available_on) AS there_at, c.from_balance,
               c.revision
          FROM payment AS p
          JOIN private.settlement_components AS c
            ON c.settlement_account_id = p.account_id
           AND c.payment_intent_id = p.payment_intent_id
        UNION ALL
        SELECT p.account_id, p.account_ref, p.livemode, p.gift_id, p.since, c.component_id,
               c.reporting_category, c.source_id, c.amount, c.provider_created_at,
               GREATEST(c.provider_created_at, c.available_on), c.from_balance, c.revision
          FROM payment AS p
          JOIN named AS h
            ON h.account_id = p.account_id AND h.payment_intent_id = p.payment_intent_id
          JOIN private.settlement_components AS c
            ON c.settlement_account_id = h.account_id
           AND c.source_id = h.source_id
           AND c.payment_intent_id IS NULL
      ) AS o
     ORDER BY o.account_id, o.id, (o.from_balance IS TRUE) DESC, o.revision DESC
$new$,
       $old$    SELECT DISTINCT ON (p.account_id, c.component_id)
           p.account_id, p.account_ref, p.livemode, p.gift_id, p.since, c.component_id AS id,
           c.reporting_category AS category, c.source_id, c.amount,
           c.provider_created_at AS created_at,
           GREATEST(c.provider_created_at, c.available_on) AS there_at
      FROM payment AS p
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = p.account_id
       AND c.payment_intent_id = p.payment_intent_id
     ORDER BY p.account_id, c.component_id, (c.from_balance IS TRUE) DESC, c.revision DESC
$old$),
      ('private.accounting_movements_undone(uuid,uuid,date,uuid[],text[])', 7,
       $new$  WITH named AS MATERIALIZED (
    -- The payment of a refund or a dispute of which one half doesn't say it.
    SELECT h.settlement_account_id AS account_id, h.source_id, h.payment_intent_id
      FROM private.accounting_payments_by_source(p_tenant_id, p_account_ids) AS h
  ), payment AS MATERIALIZED (
    SELECT o.account_id, o.payment_intent_id, a.provider_account_id AS account_ref, a.livemode,
           g.id AS gift_id, g.gift_date >= p_opening_date AS since
      FROM (
        SELECT DISTINCT c.settlement_account_id AS account_id,
               COALESCE(c.payment_intent_id, h.payment_intent_id) AS payment_intent_id
          FROM private.settlement_components AS c
          LEFT JOIN named AS h
            ON h.account_id = c.settlement_account_id
           AND h.source_id = c.source_id
           AND c.payment_intent_id IS NULL
         WHERE c.settlement_account_id = ANY (p_account_ids)
           AND (p_component_ids IS NULL OR c.component_id = ANY (p_component_ids))
           AND c.reporting_category IN (
             'refund', 'refund_failure', 'dispute', 'dispute_reversal')
           AND COALESCE(c.payment_intent_id, h.payment_intent_id) IS NOT NULL
      ) AS o
$new$,
       $old$  WITH payment AS MATERIALIZED (
    SELECT o.account_id, o.payment_intent_id, a.provider_account_id AS account_ref, a.livemode,
           g.id AS gift_id, g.gift_date >= p_opening_date AS since
      FROM (
        SELECT DISTINCT c.settlement_account_id AS account_id, c.payment_intent_id
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = ANY (p_account_ids)
           AND (p_component_ids IS NULL OR c.component_id = ANY (p_component_ids))
           AND c.reporting_category IN (
             'refund', 'refund_failure', 'dispute', 'dispute_reversal')
           AND c.payment_intent_id IS NOT NULL
      ) AS o
$old$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 1,
       $new$            SELECT t.account_id, t.id, t.intent_id, TRUE AS taken FROM settled AS t
            UNION
            -- What a person booked, took back and booked again belongs to one movement.
            SELECT t.account_id, t.id, i.id, TRUE
              FROM settled AS t
              JOIN private.accounting_posting_intents AS i
                ON i.tenant_id = p_tenant_id AND i.money_id = t.money_id
            UNION
$new$,
       $old$            SELECT t.account_id, t.id, t.intent_id, TRUE AS taken FROM settled AS t
            UNION
$old$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 2,
       $new$        ON o.tenant_id = p_tenant_id AND o.id = t.posting_intent_id
     WHERE i.legal_entity_id = p_legal_entity_id
       -- A person can take back what they booked, whoever counted it.
       AND o.source_event <> 'money_taken_back'
       AND NOT EXISTS (
         SELECT 1 FROM private.accounting_posting_intents AS b
          WHERE b.tenant_id = p_tenant_id
            AND b.money_intent_id = o.id
            AND b.source_event = 'money_taken_back')
$new$,
       $old$        ON o.tenant_id = p_tenant_id AND o.id = t.posting_intent_id
     WHERE i.legal_entity_id = p_legal_entity_id
$old$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 3,
       $new$           o.component_id IS NOT NULL AS of_the_cost, o.money_id
$new$,
       $old$           o.component_id IS NOT NULL AS of_the_cost
$old$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 4,
       $new$           (k.class IN ('payout', 'payout_reversal')) IS TRUE AS of_a_payout,
           k.class = 'dispute' AS disputed
$new$,
       $old$           (k.class IN ('payout', 'payout_reversal')) IS TRUE AS of_a_payout
$old$),
      ('private.accounting_processor_money(uuid,uuid,bigint,date)', 5,
       $new$           -- A payout can take a dispute's booked share without taking an entry for
           -- the excess. Compare the withdrawal together with any return of that excess.
           AND (s.disputed OR ((s.account_id, s.id, s.net = s.cost) IN (
             SELECT t.account_id, t.id, t.of_the_cost FROM settled AS t)) IS NOT TRUE)
$new$,
       $old$           AND ((s.account_id, s.id, s.net = s.cost) IN (
             SELECT t.account_id, t.id, t.of_the_cost FROM settled AS t)) IS NOT TRUE
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 11,
       $new$              -- A booked fee is already in the books, with or without a payout list.
              -- Another payout took the whole movement, including its fee.
              WHEN n.cost_agrees AND n.reason <> 'already_taken' THEN n.net - n.cost
$new$,
       $old$              WHEN p_component_ids IS NOT NULL AND n.cost_agrees AND n.reason IS NOT NULL
                THEN n.net - n.cost
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 1,
       $new$     WHERE m.is_the_gift AND NOT m.passes
$new$,
       $old$     WHERE (m.class = 'charge' OR m.takes) AND NOT m.passes
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 2,
       $new$           n.crosses, r.undone IS TRUE AS undone, r.takes IS TRUE AS takes,
           -- Of several tries of one payment, the gift is the one that stands.
           r.takes IS TRUE OR t.class = 'charge' AND (
             t.source_id IN (SELECT f.source_id FROM fallen AS f) AND EXISTS (
               SELECT 1 FROM private.settlement_components AS c
                WHERE c.settlement_account_id = p_account_id
                  AND c.payment_intent_id = t.payment_intent_id
                  AND c.reporting_category = 'charge'
                  AND NOT EXISTS (SELECT 1 FROM fallen AS o WHERE o.source_id = c.source_id))
           ) IS NOT TRUE AS is_the_gift
      FROM told AS t
$new$,
       $old$           n.crosses, r.undone IS TRUE AS undone, r.takes IS TRUE AS takes
      FROM told AS t
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 3,
       $new$     WHERE o.ids IS NOT NULL
       -- One whose other half is booked waits for its own entry.
       AND u.undone IS NOT NULL
  ), turned AS MATERIALIZED (
$new$,
       $old$     WHERE o.ids IS NOT NULL
  ), turned AS MATERIALIZED (
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 4,
       $new$        ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
        LIMIT 1
     ) AS c
      LEFT JOIN (
        -- What names no payment belongs to the one that Giving knows by its ID.
        SELECT h.source_id, d.id AS donation_id
          FROM private.accounting_payments_by_source(p_tenant_id, ARRAY[p_account_id]) AS h
          JOIN private.settlement_accounts AS a ON a.id = h.settlement_account_id
          JOIN public.donations AS d
            ON d.tenant_id = p_tenant_id
           AND d.legal_entity_id = p_legal_entity_id
           AND d.provider_account_ref = a.provider_account_id
           AND d.livemode = a.livemode
           AND d.stripe_payment_intent_id = h.payment_intent_id
      ) AS g
        ON g.source_id = c.source_id
       AND c.payment_intent_id IS NULL
       AND t.contribution_id IS NULL
       AND t.class IN ('refund', 'refund_failure', 'dispute', 'dispute_reversal')
  ), later AS MATERIALIZED (
$new$,
       $old$        ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
        LIMIT 1
     ) AS c
  ), later AS MATERIALIZED (
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 5,
       $new$           t.fee_minor AS fee, t.net_minor AS net,
           COALESCE(t.contribution_id, g.donation_id) AS contribution_id,
           CASE WHEN v.class IS NULL AND (g.donation_id IS NULL OR t.reason <> 'not_in_giving')
                THEN t.reason END AS doubt,
$new$,
       $old$           t.fee_minor AS fee, t.net_minor AS net, t.contribution_id,
           CASE WHEN v.class IS NULL THEN t.reason END AS doubt,
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 6,
       $new$             AND c.source_id <> f.source_id
             AND NOT EXISTS (SELECT 1 FROM fallen AS o WHERE o.source_id = c.source_id))
      -- Once a person booked one half of it, both halves have their own entry.
       AND NOT EXISTS (
         SELECT 1
           FROM told AS o
           JOIN private.accounting_posting_intents AS i
             ON i.tenant_id = p_tenant_id
            AND i.settlement_account_id = p_account_id
            AND i.money_component_id = o.id
          WHERE o.source_id = f.source_id
            AND i.id = private.accounting_money_booked(p_tenant_id, i.money_id))
$new$,
       $old$             AND c.source_id <> f.source_id
             AND NOT EXISTS (SELECT 1 FROM fallen AS o WHERE o.source_id = c.source_id))
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 7,
       $new$           WHEN j.in_the_opening THEN CASE WHEN j.doubt = 'repeated' THEN j.doubt END
           -- Core books no part of a movement whose kind it doesn't know.
           WHEN j.by_hand THEN CASE
             WHEN NOT CASE WHEN j.class IS NULL THEN j.net_agrees ELSE j.amount_agrees END
               THEN 'amount_differs'
             WHEN j.class IS NOT NULL AND NOT j.cost_agrees THEN 'cost_not_released' END
           WHEN j.cost_agrees AND j.id IN (SELECT e.id FROM came_back AS e) THEN NULL
$new$,
       $old$           WHEN j.in_the_opening THEN CASE WHEN j.doubt = 'repeated' THEN j.doubt END
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 8,
       $new$           COALESCE(b.amount, 0) + COALESCE(b.cost, 0) = m.net AS net_agrees,
           EXISTS (
             SELECT 1 FROM private.accounting_posting_intents AS s
              WHERE s.tenant_id = p_tenant_id
                AND s.settlement_account_id = p_account_id
                AND s.money_component_id = m.id
                AND s.id = private.accounting_money_booked(p_tenant_id, s.money_id)) AS by_hand,
           COALESCE(b.cost, 0) = CASE WHEN m.class IN ('provider_fee', 'tax') THEN m.net
             ELSE -m.fee END AS cost_agrees,
$new$,
       $old$           COALESCE(b.cost, 0) = CASE WHEN m.class IN ('provider_fee', 'tax') THEN m.net
             ELSE -m.fee END AS cost_agrees,
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 9,
       $new$  ), pairs AS MATERIALIZED (
    SELECT p.component_id, p.other_component_id, p.crossed, p.undone
      FROM (
        SELECT pg_catalog.array_agg(o.id) AS ids
          FROM (
            SELECT t.id, pg_catalog.count(*) OVER (PARTITION BY t.source_id) > 1
                     OR (t.contribution_id IN (SELECT g.contribution_id FROM gift AS g))
                       IS NOT TRUE AS can
              FROM told AS t
             WHERE t.class IN ('charge', 'charge_failure', 'refund', 'refund_failure', 'dispute',
                               'dispute_reversal', 'topup', 'topup_reversal')
               AND NOT t.before
          ) AS o
         WHERE o.can
      ) AS k
     CROSS JOIN LATERAL private.accounting_money_pairs(
       p_tenant_id, p_legal_entity_id, p_opening_date, k.ids) AS p
     WHERE pg_catalog.cardinality(k.ids) > 1
       AND p.settlement_account_id = p_account_id
  ), came_back AS MATERIALIZED (
    -- Both sides must be present. A payout between them can still need the excess.
    SELECT e.component_id AS id
      FROM (
        SELECT pg_catalog.array_agg(DISTINCT t.source_id) AS ids
          FROM told AS t
         WHERE t.class IN ('dispute', 'dispute_reversal')
      ) AS d
     CROSS JOIN LATERAL private.accounting_excess_came_back(
       p_tenant_id, ARRAY[p_account_id], d.ids) AS e
     WHERE d.ids IS NOT NULL
       AND e.other_component_id IN (SELECT t.id FROM told AS t WHERE NOT t.before)
       AND (e.partial_dispute_id IS NULL OR EXISTS (
         SELECT 1 FROM pairs AS p
          WHERE NOT p.crossed
            AND p.component_id = CASE WHEN e.booked THEN e.other_component_id ELSE e.component_id END
            AND p.other_component_id = CASE WHEN e.booked THEN e.component_id ELSE e.other_component_id END))
     UNION
    -- And what came and went, whatever it was, before anyone booked a part of it.
    SELECT h.id
      FROM pairs AS p
     CROSS JOIN LATERAL (VALUES (p.component_id), (p.other_component_id)) AS h(id)
     WHERE p.undone
  ), booked AS (
$new$,
       $old$  ), booked AS (
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 10,
       $new$       AND i.id = ANY (v.posting_intent_ids)
       AND (i.posted_gift_id = m.gift_id OR i.money_id IS NOT NULL)
    UNION ALL
    -- What a person settled of a movement that no gift explains.
    SELECT m.id, i.id, FALSE
      FROM member AS m
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.settlement_account_id = p_account_id
       AND i.money_component_id = m.id
    UNION ALL
    -- And of a refund that the books had nothing left for.
    SELECT m.id, i.id, FALSE
      FROM member AS m
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id
       AND i.posted_gift_id = m.gift_id
       AND i.money_id = private.accounting_refund_fact_id(
         m.gift_id, m.source_id, CASE m.class WHEN 'refund' THEN 'refund_reversal'
           ELSE 'refund_reinstatement' END)
     WHERE m.class IN ('refund', 'refund_failure') AND NOT m.passes
$new$,
       $old$       AND i.id = ANY (v.posting_intent_ids)
       AND i.posted_gift_id = m.gift_id
$old$),
      ('private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb)', 1,
       $new$     CROSS JOIN LATERAL pg_catalog.unnest(v.posting_intent_ids) AS i(id)
    UNION
    -- And all of one that a person booked: their entry, what took it back, and what replaced it.
    SELECT b.component_id, (e.entry ->> 'posting_intent_id')::UUID
      FROM private.accounting_movements_booked(
             p_tenant_id, p_legal_entity_id, NULL, NULL) AS b
      JOIN settled AS t ON t.id = b.component_id
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(b.entries) AS e(entry)
     WHERE b.settlement_account_id = (p_debit).settlement_account_id
       AND b.entries @> '[{"by_hand": true}]'
  ), fact AS MATERIALIZED (
$new$,
       $old$     CROSS JOIN LATERAL pg_catalog.unnest(v.posting_intent_ids) AS i(id)
  ), fact AS MATERIALIZED (
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 25,
       $new$      LEFT JOIN assigned AS t
        ON t.account_id = n.account_id AND t.source_id = n.source_id AND n.class = 'charge'
     WHERE n.class = CASE p.source_event WHEN 'gift_posted' THEN 'charge'
             WHEN 'refund' THEN 'refund' WHEN 'refund_returned' THEN 'refund_failure' END
       AND (t.source_id IS NULL OR t.for_gift AND NOT t.fallen)
$new$,
       $old$      LEFT JOIN tried AS t
        ON t.account_id = n.account_id AND t.source_id = n.source_id AND n.class = 'charge'
     WHERE n.class = CASE p.source_event WHEN 'gift_posted' THEN 'charge'
             WHEN 'refund' THEN 'refund' WHEN 'refund_returned' THEN 'refund_failure' END
       AND (t.source_id IS NULL OR NOT t.again AND NOT t.fallen AND t.last)
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 1,
       $new$           u.undone AND n.since AND n.currency = 'usd' AS counts,
           u.undone IS NOT NULL AND pg_catalog.sum(n.amount) FILTER (WHERE n.since)
             OVER (PARTITION BY n.account_id, n.source_id, n.currency) = 0 AS evens
      FROM private.accounting_movements_undone(
             p_tenant_id, p_legal_entity_id, v_opening, v_accounts, NULL) AS u
      JOIN newest AS n ON n.account_id = u.settlement_account_id AND n.id = u.component_id
     -- One whose other half is booked needs its own entry, and nothing evens it.
     WHERE u.undone IS NOT FALSE
$new$,
       $old$           n.since AND n.currency = 'usd' AS counts,
           pg_catalog.sum(n.amount) FILTER (WHERE n.since)
             OVER (PARTITION BY n.account_id, n.source_id, n.currency) = 0 AS evens
      FROM private.accounting_movements_undone(
             p_tenant_id, p_legal_entity_id, v_opening, v_accounts, NULL) AS u
      JOIN newest AS n ON n.account_id = u.settlement_account_id AND n.id = u.component_id
     WHERE u.undone
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 2,
       $new$      LEFT JOIN (
        SELECT n.account_id, n.payment_intent_id, pg_catalog.bool_or(n.held) AS held,
$new$,
       $old$      JOIN (
        SELECT n.account_id, n.payment_intent_id, pg_catalog.bool_or(n.held) AS held,
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 3,
       $new$           -- A payout between the charge and its failure leaves the failure to explain.
           t.amount = 0 AND (n.account_id, n.source_id) NOT IN (
             SELECT h.account_id, h.source_id FROM halved AS h)
             AND NOT (n.class = 'charge_failure' AND NOT t.retry_booked AND EXISTS (
               SELECT 1 FROM pairs AS p WHERE p.account_id = n.account_id AND p.crossed
                 AND n.id IN (p.component_id, p.other_component_id))) AS undone,
           -- Then the other half needs one too, unless the gift's own entry is that half.
           (n.account_id, n.source_id) IN (SELECT h.account_id, h.source_id FROM halved AS h)
             AND (n.class = 'charge' AND t.for_gift) IS NOT TRUE AS halved,
           t.fallen AND t.for_gift AS last_try
      FROM newest AS n
      LEFT JOIN assigned AS t
$new$,
       $old$           t.amount = 0 AS undone, t.fallen AND NOT t.again AND NOT t.stood AND t.last AS last_try
      FROM newest AS n
      LEFT JOIN tried AS t
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 4,
       $new$           -- Money of another currency doesn't make up for it.
           CASE WHEN pg_catalog.count(DISTINCT n.currency) = 1
             THEN pg_catalog.sum(n.amount) END AS amount,
           pg_catalog.max(n.created_at) AS ended_at,
$new$,
       $old$           pg_catalog.sum(n.amount) AS amount, pg_catalog.max(n.created_at) AS ended_at,
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 5,
       $new$                       ON c.account_id = o.account_id AND c.id = o.id AND NOT c.of_the_cost
                      -- What was taken back stands for nothing.
                      AND (c.intent_id IN (
                        SELECT s.intent_id FROM stands AS s WHERE NOT s.now)) IS NOT TRUE
                    WHERE c.id IS NULL
$new$,
       $old$                       ON c.account_id = o.account_id AND c.id = o.id AND NOT c.of_the_cost
                    WHERE c.id IS NULL
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 6,
       $new$                WHEN i.status IN ('pending', 'processing') THEN NULL
                ELSE 'gift_not_posted' END AS problem
$new$,
       $old$                WHEN i.status IN ('pending', 'processing') THEN NULL
                WHEN w.amount = 0 AND (i.status IN ('failed', 'abandoned') OR EXISTS (
                  SELECT 1 FROM public.staged_gifts AS s
                   WHERE s.tenant_id = p_tenant_id
                     AND s.donation_id = i.donation_id
                     AND s.status IN ('failed', 'refunded', 'voided'))) THEN NULL
                ELSE 'gift_not_posted' END AS problem
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 7,
       $new$        ON l.settlement_account_id = n.account_id AND l.component_id = n.id
      LEFT JOIN private.accounting_payments_by_source(p_tenant_id, v_accounts) AS h
        ON h.settlement_account_id = n.account_id
       AND h.source_id = n.source_id
       AND n.payment_intent_id IS NULL
  ), behind AS MATERIALIZED (
$new$,
       $old$        ON l.settlement_account_id = n.account_id AND l.component_id = n.id
  ), behind AS MATERIALIZED (
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 8,
       $new$    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.net, n.source_id,
           COALESCE(n.payment_intent_id, h.payment_intent_id) AS payment_intent_id, n.created_at,
           k.class,
$new$,
       $old$    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.net, n.source_id,
           n.payment_intent_id, n.created_at, k.class,
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 9,
       $new$             WHEN t.halved THEN 'not_in_giving'
             WHEN t.class = 'charge' THEN CASE WHEN (t.account_id, t.id) IN (
               SELECT o.account_id, o.id FROM doubled AS o) THEN 'not_in_giving'
               WHEN t.changed THEN 'amount_differs' END
$new$,
       $old$             WHEN t.class = 'charge' THEN CASE WHEN (t.account_id, t.id) IN (
               SELECT o.account_id, o.id FROM doubled AS o) THEN 'not_in_giving' END
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 10,
       $new$                   SELECT p.account_id, p.id, p.snapshot_revision FROM payout AS p
                    WHERE p.event = 'payout_left'))))
$new$,
       $old$                   SELECT p.account_id, p.id, p.snapshot_revision FROM payout AS p
                    WHERE p.event = 'payout_left')))
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 11,
       $new$       -- A payout counted it as it was then. What changed since is a difference of its own, and
       -- so is the other half, which can stand alone now.
       AND ((n.account_id, n.id) IN (SELECT c.account_id, c.id FROM changed AS c)
            OR (n.account_id, n.source_id) IN (
              SELECT c.account_id, c.source_id FROM changed AS c WHERE c.source_id IS NOT NULL)
            OR NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshot_members AS m
          WHERE m.settlement_account_id = n.account_id
            AND m.component_id = n.id
$new$,
       $old$       AND NOT EXISTS (
         SELECT 1 FROM private.settlement_snapshot_members AS m
          WHERE m.settlement_account_id = n.account_id
            AND m.component_id = n.id
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 12,
       $new$    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.source_id,
           n.created_at, n.class, n.day,
           (n.account_id, n.id) IN (SELECT c.account_id, c.id FROM changed AS c) AS changed,
$new$,
       $old$    SELECT n.account_id, n.id, n.reporting_category, n.currency, n.amount, n.source_id,
           n.created_at, n.class, n.day,
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 13,
       $new$         CROSS JOIN LATERAL (
           -- An entry counts once here, also when it stands for more than one movement.
           WITH counted AS (
             SELECT c.intent_id, pg_catalog.min(c.day) AS day FROM counted AS c GROUP BY c.intent_id
           )
           SELECT (SELECT COALESCE(pg_catalog.sum(f.amount), 0) FROM fund AS f)::BIGINT AS amount,
$new$,
       $old$         CROSS JOIN LATERAL (
           SELECT (SELECT COALESCE(pg_catalog.sum(f.amount), 0) FROM fund AS f)::BIGINT AS amount,
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 14,
       $new$    UNION ALL
    -- What stands for a movement is the movement, no more and no less. The entry by hand is the
    -- one to take back, when there is one.
    SELECT 6, 'entry', e.entry ->> 'entry_id', (e.entry ->> 'entry_date')::DATE, NULL, j.booked,
           'usd', e.entry ->> 'event', CASE WHEN EXISTS (
             SELECT 1 FROM pg_catalog.jsonb_array_elements(j.entries) AS o(entry)
              WHERE (o.entry -> 'stands')::BOOLEAN
                AND (o.entry -> 'amount')::BIGINT = j.difference
                AND j.difference <> j.booked)
             THEN 'booked_twice' ELSE 'amount_differs' END,
           j.difference, j.difference, NULL, NULL, NULL
      FROM judged AS j
     CROSS JOIN LATERAL (
       SELECT o.entry FROM pg_catalog.jsonb_array_elements(j.entries) AS o(entry)
        WHERE (o.entry -> 'stands')::BOOLEAN
          AND (j.cost IS NULL OR NOT (o.entry -> 'cost')::BOOLEAN)
        ORDER BY (o.entry -> 'by_hand')::BOOLEAN DESC, o.entry ->> 'entry_date' DESC,
                 o.entry ->> 'entry_id'
        LIMIT 1
     ) AS e
     WHERE j.difference <> 0
       AND ((j.account_id, j.id) IN (SELECT b.account_id, b.id FROM came_back AS b)) IS NOT TRUE
  ), fund AS MATERIALIZED (
$new$,
       $old$  ), fund AS MATERIALIZED (
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 15,
       $new$         WHERE NOT b.after AND NOT b.taken
           -- A movement that is judged by its total isn't judged entry by entry.
           AND (b.intent_id IN (
             SELECT s.intent_id
               FROM stands AS s
               JOIN explained AS x ON x.account_id = s.account_id AND x.id = s.id)) IS NOT TRUE
$new$,
       $old$         WHERE NOT b.after AND NOT b.taken
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 16,
       $new$                    WHERE n.since AND n.day < v_next AND n.currency = 'usd')::BIGINT
                    -- What a dispute took above its gift and gave back has no entry.
                    - (SELECT COALESCE(pg_catalog.sum(b.excess), 0)
                         FROM came_back AS b
                         JOIN newest AS n ON n.account_id = b.account_id AND n.id = b.id
                        WHERE n.day < v_next AND (b.booked OR b.partial_dispute_id IS NOT NULL
                          -- A listed payout took the return as well. While it is unlisted its
                          -- full credit is already in the movements with no entry below.
                          AND NOT EXISTS (
                            SELECT 1 FROM movement AS m
                             WHERE m.account_id = b.account_id AND m.id = b.id)))::BIGINT AS amount,
$new$,
       $old$                    WHERE n.since AND n.day < v_next AND n.currency = 'usd')::BIGINT AS amount,
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 17,
       $new$       -- What a dispute took above its gift and gave back makes no difference.
       AND (NOT c.over AND e.intent_id IN (
         SELECT o.intent_id
           FROM counted AS o
           JOIN came_back AS b ON b.account_id = o.account_id AND b.id = o.id)) IS NOT TRUE
       -- Its account is named, or the failure of its payment.
$new$,
       $old$       -- Its account is named, or the failure of its payment.
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 18,
       $new$          PARTITION BY COALESCE(v.gift_dispute_id, b.money_id, b.intent_id), v.taken, v.turn)
      ) AS o
     WHERE o.place = 1
       -- One that was taken back is gone, and its movement waits again.
       AND NOT (o.by_hand AND o.amount = 0)
$new$,
       $old$          PARTITION BY COALESCE(v.gift_dispute_id, b.intent_id), v.taken, v.turn)
      ) AS o
     WHERE o.place = 1
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 19,
       $new$               pg_catalog.bool_and(b.money_id IS NOT NULL) OVER side AS by_hand,
               pg_catalog.row_number() OVER (
                 side ORDER BY b.source_revision DESC, b.money_id IS NOT NULL, b.entry_date DESC,
                               b.intent_id) AS place
$new$,
       $old$               pg_catalog.row_number() OVER (side ORDER BY b.source_revision DESC) AS place
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 20,
       $new$    UNION
    SELECT b.intent_id, n.account_id, n.id, CASE WHEN n.class IS NULL THEN n.net ELSE n.amount END,
           n.created_at, n.day, FALSE
      FROM stands AS s
      JOIN booked AS b ON b.intent_id = s.intent_id
      JOIN newest AS n ON n.account_id = s.account_id AND n.id = s.id
  ), entry AS MATERIALIZED (
    SELECT o.*
$new$,
       $old$  ), entry AS MATERIALIZED (
    SELECT o.*
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 21,
       $new$           i.source_revision, l.amount, l.moved, e.entry_date >= v_next AS after,
           i.money_id, i.money_component_id,
$new$,
       $old$           i.source_revision, l.amount, l.moved, e.entry_date >= v_next AS after,
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 22,
       $new$           CASE
             WHEN (t.account_id, t.id) IN (SELECT x.account_id, x.id FROM explained AS x) THEN NULL
             WHEN t.class IN ('payout', 'payout_reversal') THEN CASE WHEN NOT EXISTS (
$new$,
       $old$           CASE
             WHEN t.class IN ('payout', 'payout_reversal') THEN CASE WHEN NOT EXISTS (
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 23,
       $new$         WHERE t.donation_id IS NOT NULL AND t.gift_id IS NULL AND t.undone IS NOT TRUE
           -- What a person settled of a payment, or what came back, doesn't stand for the rest.
           AND ((t.account_id, t.id) IN (
             SELECT s.account_id, s.id FROM stood AS s WHERE s.by_hand
              UNION
             SELECT u.account_id, u.id FROM undone AS u)) IS NOT TRUE
$new$,
       $old$         WHERE t.donation_id IS NOT NULL AND t.gift_id IS NULL AND t.undone IS NOT TRUE
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 24,
       $new$  ), pairs AS MATERIALIZED (
    SELECT p.settlement_account_id AS account_id, p.component_id, p.other_component_id,
           p.crossed, p.undone
      FROM private.accounting_money_pairs(p_tenant_id, p_legal_entity_id, v_opening, NULL) AS p
  ), came_back AS MATERIALIZED (
    -- What a dispute took above its gift and gave back needs no entry, unless the opening has
    -- one half of it.
    SELECT e.settlement_account_id AS account_id, e.component_id AS id, e.excess, e.booked,
           e.partial_dispute_id
      FROM private.accounting_excess_came_back(p_tenant_id, v_accounts, NULL) AS e
      JOIN newest AS n
        ON n.account_id = e.settlement_account_id AND n.id = e.component_id AND n.since
      JOIN newest AS o
        ON o.account_id = e.settlement_account_id AND o.id = e.other_component_id AND o.since
     WHERE e.partial_dispute_id IS NULL OR EXISTS (
       SELECT 1 FROM pairs AS p
        WHERE p.account_id = e.settlement_account_id AND NOT p.crossed
          AND p.component_id = CASE WHEN e.booked THEN e.other_component_id ELSE e.component_id END
          AND p.other_component_id = CASE WHEN e.booked THEN e.component_id ELSE e.other_component_id END)
  ), stood AS MATERIALIZED (
    -- What the books have for each movement that a person booked, that changed, or that Giving
    -- tells otherwise.
    SELECT b.settlement_account_id AS account_id, b.component_id AS id, b.by_hand, b.cost, b.booked,
           b.booked - b.amount AS difference, b.entries, b.by_core
      FROM private.accounting_movements_booked(
             p_tenant_id, p_legal_entity_id, NULL, NULL) AS b
  ), undone AS MATERIALIZED (
    -- What came and went before anyone booked a part of it needs none, either.
    SELECT p.account_id, h.id
      FROM pairs AS p
     CROSS JOIN LATERAL (VALUES (p.component_id), (p.other_component_id)) AS h(id)
     WHERE p.undone
  ), changed AS MATERIALIZED (
    SELECT DISTINCT f.account_id, m.component_id AS id, n.source_id
      FROM finished AS f
      JOIN private.settlement_snapshot_members AS m
        ON m.settlement_account_id = f.account_id
       AND m.payout_id = f.payout_id
       AND m.snapshot_revision = f.revision
      JOIN private.settlement_components AS c
        ON c.settlement_account_id = m.settlement_account_id
       AND c.component_id = m.component_id
       AND c.revision = m.component_revision
      JOIN newest AS n ON n.account_id = m.settlement_account_id AND n.id = m.component_id
     WHERE f.in_time AND (c.amount, c.currency) IS DISTINCT FROM (n.amount, n.currency)
  ), stands AS MATERIALIZED (
    SELECT s.account_id, s.id, (e.entry ->> 'posting_intent_id')::UUID AS intent_id,
           (e.entry -> 'stands')::BOOLEAN AS now
      FROM stood AS s
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(s.entries) AS e(entry)
     WHERE s.cost IS NULL OR NOT (e.entry -> 'cost')::BOOLEAN
  ), judged AS MATERIALIZED (
    -- One that an entry stands for is judged by the total of its entries, whoever made them.
    -- Of a fee that Core knows, the list of costs says what is missing.
    SELECT s.*
      FROM stood AS s
      JOIN newest AS n ON n.account_id = s.account_id AND n.id = s.id
     WHERE n.since
       AND n.day < v_next
       AND (s.by_hand OR (n.class IN ('provider_fee', 'tax')) IS NOT TRUE)
       AND (s.account_id, s.id) IN (SELECT o.account_id, o.id FROM stands AS o WHERE o.now)
  ), explained AS MATERIALIZED (
    SELECT j.account_id, j.id FROM judged AS j
     UNION
    SELECT b.account_id, b.id FROM came_back AS b
     UNION
    SELECT u.account_id, u.id FROM undone AS u
  ), booked_try AS MATERIALIZED (
    SELECT n.account_id, n.source_id, n.payment_intent_id, s.by_hand,
           n.class = 'charge' AND s.by_core <> 0 AND n.day < v_next AS for_gift
      FROM stood AS s
      JOIN newest AS n ON n.account_id = s.account_id AND n.id = s.id
     WHERE (s.by_hand OR s.by_core <> 0)
       AND n.class IN ('charge', 'charge_failure')
       AND n.source_id IS NOT NULL
  ), halved AS MATERIALIZED (
    -- The tries of a payment that a person booked one half of, in whichever month.
    SELECT b.account_id, b.source_id FROM booked_try AS b WHERE b.by_hand
  ), try_fund AS MATERIALIZED (
    -- A payout may already have used the Fund of a charge Finance has since taken back.
    -- A split charge or gift is no proof that the payout took the right Fund.
    SELECT n.account_id, n.source_id, n.payment_intent_id, i.source_event,
           pg_catalog.min(l.fund_id::TEXT) AS fund_id,
           pg_catalog.min(i.posted_gift_id::TEXT)::UUID AS gift_id
      FROM stands AS s
      JOIN newest AS n ON n.account_id = s.account_id AND n.id = s.id
      JOIN private.accounting_posting_intents AS i
        ON i.tenant_id = p_tenant_id AND i.legal_entity_id = p_legal_entity_id AND i.id = s.intent_id
      JOIN private.accounting_entries AS e ON e.tenant_id = i.tenant_id AND e.posting_intent_id = i.id
      JOIN private.accounting_entry_lines AS l ON l.tenant_id = e.tenant_id AND l.entry_id = e.id
     WHERE n.class = 'charge' AND l.account_role = 'processor_clearing'
       AND (n.account_id, n.payment_intent_id) IN (
         SELECT f.account_id, f.payment_intent_id FROM fell AS f)
       AND (i.source_event = 'money_settled' AND NOT s.now OR i.source_event = 'gift_posted' AND s.now)
     GROUP BY n.account_id, n.source_id, n.payment_intent_id, i.source_event
    HAVING pg_catalog.count(DISTINCT l.fund_id) = 1
  ), assigned AS MATERIALIZED (
    -- A failure can arrive after the failure of a later try. When the books name the charge
    -- of the gift, name its own failure, even if a person already settled the other try.
    SELECT t.*,
           -- The gift belongs to a different, successful try. Once neither half of this
           -- failed try stands in the books, a payout between them needs no third entry.
           -- The retry proves whose money it was even when it came in a later month.
           EXISTS (
             SELECT 1 FROM try_fund AS c
               JOIN try_fund AS g ON g.account_id = c.account_id AND g.fund_id = c.fund_id
              WHERE c.account_id = t.account_id AND c.source_id = t.source_id
                AND c.source_event = 'money_settled'
                AND g.payment_intent_id = t.payment_intent_id AND g.source_event = 'gift_posted'
                AND NOT EXISTS (
                  SELECT 1 FROM fell AS f WHERE f.account_id = g.account_id AND f.source_id = g.source_id)
                AND (private.accounting_gift_kind(p_tenant_id, g.gift_id)).kind <> 'gift_correction'
           ) AS retry_booked,
           NOT t.again AND COALESCE(b.source_id = t.source_id,
             t.last AND NOT (t.fallen AND t.stood)) AS for_gift
      FROM tried AS t
      LEFT JOIN (
        SELECT k.account_id, k.payment_intent_id, pg_catalog.min(k.source_id) AS source_id
          FROM booked_try AS k
         WHERE k.for_gift
         GROUP BY k.account_id, k.payment_intent_id
        HAVING pg_catalog.count(*) = 1
      ) AS b ON b.account_id = t.account_id AND b.payment_intent_id = t.payment_intent_id
  ), movement AS MATERIALIZED (
$new$,
       $old$  ), movement AS MATERIALIZED (
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 26,
       $new$           pg_catalog.min(n.day) FILTER (WHERE n.class = 'charge_failure') < v_next AS fallen,
           pg_catalog.bool_or(n.class = 'charge' AND n.day < v_next) AS started
$new$,
       $old$           pg_catalog.min(n.day) FILTER (WHERE n.class = 'charge_failure') < v_next AS fallen
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 27,
       $new$           -- A later attempt that also failed cannot settle a shortfall in this month.
           pg_catalog.bool_or(f.started AND NOT f.fallen) OVER (
$new$,
       $old$           pg_catalog.bool_or(NOT f.fallen) OVER (
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 28,
       $new$           AND ((n.account_id, n.id) IN (SELECT d.account_id, d.id FROM doubled AS d)) IS NOT TRUE
           -- A half already booked by hand is matched to its own entry.
           AND NOT EXISTS (
             SELECT 1 FROM stood AS s
              WHERE s.by_hand AND s.account_id = n.account_id AND s.id = n.id)
      ) AS o
    WINDOW gift AS (PARTITION BY o.gift_id)
$new$,
       $old$           AND ((n.account_id, n.id) IN (SELECT d.account_id, d.id FROM doubled AS d)) IS NOT TRUE
      ) AS o
    WINDOW gift AS (PARTITION BY o.gift_id)
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 29,
       $new$             -- A try already standing at month end comes before a later charge.
             ORDER BY (f.started AND NOT f.fallen) DESC, f.ended_at DESC, f.source_id COLLATE "C") = 1 AS last
$new$,
       $old$             ORDER BY f.ended_at DESC, f.source_id COLLATE "C") = 1 AS last
$old$),
      ('private.native_book_guards()', 1,
       $new$    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_dispute_key', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_money_component_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_money_dispute_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_money_intent_fk', NULL),
$new$,
       $old$    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_dispute_key', NULL),
$old$),
      ('private.native_line_restrictions(uuid,uuid,bigint,text,uuid)', 1,
       $old$     AND g.id = CASE
       WHEN i.money_id IS NOT NULL THEN o.id
       WHEN i.gift_intent_id IS NOT NULL THEN i.gift_intent_id
$old$,
       $new$     AND g.id = CASE
       WHEN i.gift_intent_id IS NOT NULL THEN i.gift_intent_id
$new$),
      ('private.native_line_restrictions(uuid,uuid,bigint,text,uuid)', 2,
       $new$    LEFT JOIN private.accounting_posting_intents AS o
      ON i.money_id IS NOT NULL
     AND o.tenant_id = i.tenant_id
     AND o.posted_gift_id = i.posted_gift_id
     AND o.source_event = 'gift_posted'
    JOIN private.accounting_posting_intents AS g
      ON g.tenant_id = i.tenant_id
$new$,
       $old$    JOIN private.accounting_posting_intents AS g
      ON g.tenant_id = i.tenant_id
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

COMMENT ON FUNCTION private.accounting_movements_undone(UUID, UUID, DATE, UUID[], TEXT[]) IS
  'The movements of a posted gift that never get an entry of their own (undone), because its refund failed or its dispute was won before anyone booked them, with the payment itself. When a payout went out with the payment and what undid it, the money of the gift came back with a later movement, and that one takes the gift''s entry (takes_the_gift), unless an earlier payout that doesn''t say what it took can have had the payment. Only for the organization that is entered (AL-3702).';

REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.accounting_refund_parts(p_tenant_id uuid, p_posted_gift_id uuid, p_lines jsonb, p_refund_role text, p_gift_lines jsonb, p_unposted jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE FUNCTION private.accounting_opening_dispute_parts(p_tenant_id uuid, p_posted_gift_id uuid, p_event text, p_lines jsonb, p_gift_lines jsonb, p_held jsonb, p_dispute_role text, p_undecided boolean, p_unposted jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
DECLARE
  v_fund RECORD;
  v_taken JSONB;
  v_parts JSONB := '[]';
BEGIN
  IF p_lines = '[]'::JSONB OR (
       p_undecided AND p_event IN ('dispute_lost', 'dispute_won_after_loss')) THEN
    RETURN '[]';
  END IF;

  -- The opening has no line of a loss that it holds: its net assets are lower. The gift's terms
  -- say where the money that came back belongs.
  IF p_event = 'dispute_won_after_loss' THEN
    RETURN (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', n.line -> 'posted_gift_line_id',
                 'amount', n.line -> 'amount',
                 'account_role', CASE c.account_role
                   WHEN 'contribution_income' THEN p_dispute_role ELSE c.account_role END,
                 'activity', c.activity,
                 'purpose', CASE WHEN (n.line ->> 'is_fee_cover')::BOOLEAN
                   THEN 'fee_cover' ELSE 'gift' END,
                 'fund_id', t.line -> 'fund_id',
                 'missionary_id', CASE WHEN NOT (n.line ->> 'is_fee_cover')::BOOLEAN
                   THEN t.line ->> 'missionary_id' END,
                 'donor_restriction', c.donor_restriction,
                 'support_condition', c.support_condition)
               ORDER BY n.place)
        FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
        JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
          ON t.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id'
       CROSS JOIN LATERAL private.accounting_gift_line_credit(
         (n.line ->> 'is_fee_cover')::BOOLEAN, t.line ->> 'donor_restriction',
         t.line ->> 'support_condition', t.line ->> 'held_as') AS c);
  END IF;

  -- A win gives back what the receivable holds, Fund by Fund. When the gift stands in another
  -- Fund now, its part goes there.
  IF p_event <> 'dispute_lost' THEN
    RETURN (
      SELECT pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'posted_gift_line_id', n.line -> 'posted_gift_line_id',
                 'amount', f.amount,
                 'account_role', 'processor_dispute_receivable',
                 'activity', NULL,
                 'purpose', NULL,
                 'fund_id', f.fund_id,
                 'missionary_id', NULL,
                 'donor_restriction', NULL,
                 'support_condition', NULL)
               || CASE WHEN NOT f.moves THEN '{}'::JSONB
                    ELSE pg_catalog.jsonb_build_object('moves_to', pg_catalog.jsonb_build_object(
                      'fund_id', f.own_fund_id,
                      'missionary_id', CASE WHEN NOT (n.line ->> 'is_fee_cover')::BOOLEAN
                        THEN t.line ->> 'missionary_id' END,
                      'purpose', CASE WHEN (n.line ->> 'is_fee_cover')::BOOLEAN
                        THEN 'fee_cover' ELSE 'gift' END,
                      -- Only money that nobody restricted can go by itself.
                      'free', (
                        NOT EXISTS (
                          SELECT 1 FROM pg_catalog.jsonb_array_elements(p_held) AS h(owed)
                           WHERE (h.owed ->> 'fund_id')::UUID = f.fund_id
                             AND (h.owed ->> 'restricted')::BOOLEAN)
                        AND EXISTS (
                          SELECT 1 FROM private.accounting_gift_line_credit(
                            (n.line ->> 'is_fee_cover')::BOOLEAN, t.line ->> 'donor_restriction',
                            t.line ->> 'support_condition', t.line ->> 'held_as') AS c
                           WHERE c.account_role = 'contribution_income'
                             AND c.donor_restriction = 'without_donor_restrictions')))) END
               ORDER BY f.place, f.moves, f.fund_id)
        FROM private.accounting_opening_dispute_funds(
               p_tenant_id, p_posted_gift_id, p_lines, p_gift_lines, p_held) AS f
        JOIN pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
          ON n.place = f.place
        LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
          ON t.line -> 'posted_gift_line_id' = n.line -> 'posted_gift_line_id');
  END IF;

  -- A loss is taken where the opening has the gift, so what the provider owed is gone to the
  -- cent. Its liability goes first, then revenue, as for every loss.
  FOR v_fund IN
    SELECT f.fund_id,
           pg_catalog.jsonb_agg(
             n.line || pg_catalog.jsonb_build_object('amount', f.amount) ORDER BY f.place) AS lines
      FROM private.accounting_opening_dispute_funds(
             p_tenant_id, p_posted_gift_id, p_lines, p_gift_lines, p_held) AS f
      JOIN pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS n(line, place)
        ON n.place = f.place
     GROUP BY f.fund_id
     ORDER BY pg_catalog.min(f.place), f.fund_id
  LOOP
    v_taken := private.accounting_refund_parts(
      p_tenant_id, p_posted_gift_id, v_fund.lines, p_dispute_role,
      (
        SELECT pg_catalog.jsonb_agg(
                 CASE WHEN v_fund.lines @> pg_catalog.jsonb_build_array(
                             pg_catalog.jsonb_build_object(
                               'posted_gift_line_id', t.line -> 'posted_gift_line_id'))
                   THEN t.line || pg_catalog.jsonb_build_object(
                          'fund_id', v_fund.fund_id, 'missionary_id', NULL)
                   ELSE t.line END
                 ORDER BY t.place)
          FROM pg_catalog.jsonb_array_elements(p_gift_lines) WITH ORDINALITY AS t(line, place)),
      p_unposted || (
        SELECT COALESCE(pg_catalog.jsonb_agg(
                 p.part || pg_catalog.jsonb_build_object(
                   'posted_gift_id', p_posted_gift_id,
                   'net', -(p.part ->> 'amount')::BIGINT)), '[]'::JSONB)
          FROM pg_catalog.jsonb_array_elements(v_parts) AS p(part)));

    IF v_taken IS NULL THEN
      RETURN NULL;
    END IF;

    SELECT v_parts || COALESCE(pg_catalog.jsonb_agg(
             CASE WHEN p.part ->> 'purpose' = 'gift' AND t.line ->> 'missionary_id' IS NOT NULL
               THEN p.part || pg_catalog.jsonb_build_object(
                      'missionary_id', t.line -> 'missionary_id')
               ELSE p.part END
             ORDER BY p.place), '[]'::JSONB)
      INTO v_parts
      FROM pg_catalog.jsonb_array_elements(v_taken) WITH ORDINALITY AS p(part, place)
      LEFT JOIN pg_catalog.jsonb_array_elements(p_gift_lines) AS t(line)
        ON t.line -> 'posted_gift_line_id' = p.part -> 'posted_gift_line_id';
  END LOOP;

  RETURN NULLIF(v_parts, '[]'::JSONB);
END;
$function$;

DROP FUNCTION private.accounting_open_disputes(UUID, UUID);
DROP FUNCTION private.accounting_money_passed_on(UUID, UUID, BIGINT, DATE, TIMESTAMPTZ);
DROP FUNCTION private.accounting_money_returns(tenant_guard.command_context, private.accounting_releases, UUID[], UUID);
DROP FUNCTION private.accounting_money_coming_back(UUID, DATE, TIMESTAMPTZ, UUID, INTEGER);
DROP FUNCTION private.accounting_excess_came_back(UUID, UUID[], TEXT[]);
DROP FUNCTION private.accounting_money_by_hand(tenant_guard.command_context, UUID, JSONB, TEXT);
DROP FUNCTION private.accounting_money_choice_valid(JSONB);
DROP FUNCTION private.native_money_intent_holds(private.accounting_posting_intents);
DROP FUNCTION private.accounting_money_share_of_core(private.accounting_posting_intents);
DROP FUNCTION private.accounting_money_answers(private.accounting_posting_intents);
DROP FUNCTION private.accounting_money_release_complete(private.accounting_releases);
DROP FUNCTION private.accounting_money_complete(private.accounting_posting_intents);
DROP FUNCTION private.accounting_money_text_rows(JSONB);
DROP FUNCTION private.accounting_money_not_before(UUID, DATE, UUID, UUID, INTEGER, UUID, UUID);
DROP FUNCTION private.accounting_money_after(UUID, UUID, UUID);
DROP FUNCTION private.accounting_money_undoing(private.accounting_posting_intents, TEXT);
DROP FUNCTION private.accounting_store_money_release(tenant_guard.command_context, private.accounting_releases, UUID[], UUID);
DROP FUNCTION private.accounting_money_review(UUID, UUID, JSONB, JSONB);
DROP FUNCTION private.accounting_money_review_lines(JSONB);
DROP FUNCTION private.accounting_store_money(UUID, UUID, BIGINT, TEXT, JSONB, UUID);
DROP FUNCTION private.accounting_money_content(JSONB, JSONB);
DROP FUNCTION private.accounting_money_units(JSONB);
DROP FUNCTION private.accounting_money_lines(JSONB);
DROP FUNCTION private.accounting_money_turned_rows(UUID, UUID, BOOLEAN);
DROP FUNCTION private.accounting_money_rows(BIGINT, JSONB, JSONB, JSONB);
DROP FUNCTION private.accounting_money_parts(UUID, UUID, DATE, TIMESTAMPTZ, UUID, UUID, TEXT, TEXT);
DROP FUNCTION private.accounting_money_facts(UUID, UUID, DATE, TIMESTAMPTZ, UUID[]);
DROP FUNCTION private.accounting_money_facts_stored(UUID, UUID, DATE, TIMESTAMPTZ, UUID[]);
DROP FUNCTION private.accounting_dispute_totals(UUID, UUID, TEXT, TEXT);
DROP FUNCTION private.accounting_opening_payment_funds(UUID, UUID, UUID, BIGINT, UUID, BIGINT, TIMESTAMPTZ);
DROP FUNCTION private.accounting_money_roles(TEXT, TEXT, BIGINT);
DROP FUNCTION private.accounting_money_pairs(UUID, UUID, DATE, TEXT[]);
DROP FUNCTION private.accounting_money_pairs_stored(UUID, UUID, DATE, TEXT[]);
DROP FUNCTION private.accounting_release_exceeds(private.accounting_releases);
DROP FUNCTION private.accounting_movements_to_compare(UUID, UUID);
DROP FUNCTION private.accounting_movement_in_the_way(JSONB, BIGINT, BOOLEAN);
DROP FUNCTION private.accounting_movement_exceeded(BIGINT, BIGINT, BIGINT);
DROP FUNCTION private.accounting_movements_booked(UUID, UUID, TEXT[], UUID[]);
DROP FUNCTION private.accounting_movements_booked_stored(UUID, UUID, TEXT[], UUID[]);
DROP FUNCTION private.accounting_money_kept(UUID, UUID);
DROP FUNCTION private.accounting_money_booked(UUID, UUID);
DROP FUNCTION private.accounting_money_fact_id(TEXT, UUID);
DROP FUNCTION private.accounting_money_excess_id(UUID, INTEGER);
DROP FUNCTION private.accounting_money_movement_id(UUID, TEXT);
DROP FUNCTION private.accounting_payments_by_source(UUID, UUID[]);
DROP FUNCTION private.accounting_opening_dispute_parts_found(UUID, UUID, JSONB, JSONB, JSONB, TEXT, JSONB);
DROP FUNCTION private.accounting_refund_parts_found(UUID, UUID, JSONB, TEXT, JSONB, JSONB);

ALTER TABLE private.accounting_releases
  DROP CONSTRAINT accounting_releases_holds_check,
  ADD CONSTRAINT accounting_releases_holds_check
    CHECK (((holds = ANY (ARRAY['gifts'::text, 'refunds'::text, 'costs'::text, 'payouts'::text])) AND ((mapping_version IS NULL) = (holds = ANY (ARRAY['costs'::text, 'payouts'::text]))) AND (num_nonnulls(mapping_coverage_content, mapping_coverage_sha256) =
CASE holds
    WHEN 'gifts'::text THEN 2
    ELSE 0
END)));
ALTER TABLE private.accounting_effect_lines
  DROP CONSTRAINT accounting_effect_lines_account_check,
  ADD CONSTRAINT accounting_effect_lines_account_check
    CHECK (((account_id IS NOT NULL) = (account_role = 'bank'::text))),
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check
    CHECK ((((num_nonnulls(debit_amount, credit_amount) = 1) AND (COALESCE(debit_amount, credit_amount) > 0) AND
CASE
    WHEN (account_role = ANY (ARRAY['processor_fee'::text, 'dispute_fee'::text])) THEN ((num_nonnulls(activity, purpose, support_condition) = 0) AND (fund_id IS NOT NULL) AND (donor_restriction = 'without_donor_restrictions'::text))
    WHEN (account_role = ANY (ARRAY['payout_in_transit'::text, 'bank'::text])) THEN ((num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0) AND (fund_id IS NOT NULL))
    ELSE
    CASE account_role
        WHEN 'processor_clearing'::text THEN (num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0)
        WHEN 'processor_dispute_receivable'::text THEN ((num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0) AND (fund_id IS NOT NULL))
        WHEN 'conditional_gift_liability'::text THEN ((activity = 'contribution'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'conditional'::text))
        WHEN 'agent_gift_liability'::text THEN ((activity = 'held_for_others'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'not_applicable'::text))
        WHEN 'promise_receivable'::text THEN ((activity = 'contribution'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'not_applicable'::text))
        ELSE ((account_role = ANY (ARRAY['contribution_income'::text, 'refund'::text, 'dispute'::text])) AND (activity = 'contribution'::text) AND (fund_id IS NOT NULL) AND
        CASE purpose
            WHEN 'gift'::text THEN ((donor_restriction = ANY (ARRAY['with_donor_restrictions'::text, 'without_donor_restrictions'::text])) AND (support_condition = 'unconditional'::text))
            WHEN 'fee_cover'::text THEN ((donor_restriction = 'without_donor_restrictions'::text) AND (support_condition = 'not_applicable'::text))
            ELSE NULL::boolean
        END)
    END
END) IS TRUE));
ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_money_check,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check
    CHECK ((source_event = ANY (ARRAY['gift_posted'::text, 'refund'::text, 'refund_returned'::text, 'processor_cost'::text, 'processor_cost_returned'::text, 'dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text, 'payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text, 'payout_taken_back'::text]))),
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check
    CHECK ((((gift_dispute_id IS NOT NULL) = (source_event = ANY (ARRAY['dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text]))) AND
CASE
    WHEN (source_event = ANY (ARRAY['payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text, 'payout_taken_back'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, payout_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0) AND
    CASE
        WHEN (source_event = 'payout_taken_back'::text) THEN ((NOT payout_by_hand) AND (payout_intent_id IS NOT NULL) AND (num_nonnulls(snapshot_revision, opening_amount) = 0))
        WHEN payout_by_hand THEN ((source_event <> 'payout_arrived'::text) AND (num_nonnulls(snapshot_revision, payout_intent_id) = 0) AND ((opening_amount IS NULL) OR (source_event = 'payout_left'::text)))
        WHEN (source_event = 'payout_left'::text) THEN ((num_nonnulls(snapshot_revision, payout_intent_id) <= 1) AND ((opening_amount IS NULL) OR (payout_intent_id IS NULL)))
        ELSE ((snapshot_revision IS NULL) AND (num_nonnulls(payout_intent_id, opening_amount) = 1))
    END)
    ELSE ((NOT payout_by_hand) AND (num_nonnulls(payout_id, snapshot_revision, payout_intent_id, opening_amount) = 0) AND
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
  DROP COLUMN money_id,
  DROP COLUMN money_component_id,
  DROP COLUMN money_dispute_id,
  DROP COLUMN money_intent_id;

NOTIFY pgrst, 'reload schema';
COMMIT;
