-- Rollback of 20270357366890_al3702_payouts.sql. Operator use only; the migration runner never
-- applies it. Run it only while that migration is the newest applied and after the application
-- that calls these functions is rolled back. It refuses while an admitted gift, an entry or a
-- linked destination exists, or while rules that name payouts are confirmed. From the functions
-- that the migration changed in named places it takes only the lines that the migration added,
-- and stops when it doesn't find them. It restores the release command with nine arguments.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.close_payouts(uuid,uuid,bigint,date)') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366891 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

LOCK TABLE private.accounting_posting_intents, private.accounting_entries,
  private.accounting_policy_versions, private.payout_destination_links IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries)
     OR EXISTS (SELECT 1 FROM private.payout_destination_links)
     OR EXISTS (
       SELECT 1 FROM private.accounting_policy_versions AS v
        WHERE v.content::JSONB ->> 'rules_version' = '7') THEN
    RAISE EXCEPTION 'the books hold gifts, entries, linked destinations or rules for payouts; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.link_payout_destination(UUID, UUID, UUID, TEXT, UUID, TEXT, BIGINT, UUID, UUID);
DROP FUNCTION public.read_payout_destinations(UUID, UUID);
DROP FUNCTION public.read_accounting_payout_review(UUID, UUID, DATE, UUID, TEXT);
DROP FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB, JSONB);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.link_payout_destination(UUID, UUID, UUID, TEXT, UUID, TEXT, BIGINT, UUID, UUID);
DROP FUNCTION tenant_guard.read_payout_destinations(UUID, UUID);
DROP FUNCTION tenant_guard.read_accounting_payout_review(UUID, UUID, DATE, UUID, TEXT);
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
      ('private.accounting_policy_content(text,integer,jsonb)', 1,
       $new$ARRAY['processor_fee', 'dispute_fee', 'payout']$new$,
       $old$ARRAY['processor_fee', 'dispute_fee']$old$),
      ('private.accounting_policy_content(text,integer,jsonb)', 2,
       $new$          'undoes', 'processor_cost'),
        'payout_left', pg_catalog.jsonb_build_object(
          'recorded_as', 'payout_of_the_processor',
          'source_date', 'day_it_left_the_processor',
          'accounting_date', 'own_day_or_correction_rules',
          'funds', 'as_the_entries_of_its_movements',
          'without_a_list', 'in_proportion_to_the_balance',
          'debit', 'payout_in_transit',
          'credit', 'processor_clearing'),
        'payout_arrived', pg_catalog.jsonb_build_object(
          'recorded_as', 'payout_of_the_processor',
          'source_date', 'arrival_day_the_processor_names',
          'accounting_date', 'own_day_or_correction_rules',
          'funds', 'as_it_left',
          'debit', 'bank',
          'credit', 'payout_in_transit'),
        'payout_returned', pg_catalog.jsonb_build_object(
          'recorded_as', 'payout_of_the_processor',
          'source_date', 'day_it_came_back_to_the_processor',
          'accounting_date', 'own_day_or_correction_rules',
          'undoes', 'payout_left')),
$new$,
       $old$          'undoes', 'processor_cost')),
$old$),
      ('private.accounting_policy_content(text,integer,jsonb)', 3,
       $new$        'dispute_fee', 'expense',
        'payout_in_transit', 'asset',
        'bank', 'asset'),
$new$,
       $old$        'dispute_fee', 'expense'),
$old$),
      ('private.accounting_policy_content(text,integer,jsonb)', 4,
       $new$CASE WHEN v_costs THEN 7 WHEN v_native THEN 6$new$,
       $old$CASE WHEN v_native THEN 6$old$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer)', 1,
       $new$                         ELSE pg_catalog.bool_or(o.is_its_own AND o.most_of_a_kind > 1)
                           -- A dispute that is lost after its money came back is withdrawn again.
                           AND NOT (m.class IN ('dispute', 'dispute_reversal') AND EXISTS (
                             SELECT 1 FROM private.accounting_dispute_moves(
                               p_tenant_id, ARRAY[p_account_id], ARRAY[m.source_id]) AS v
                              WHERE v.component_id = m.component_id
                                AND v.gift_dispute_id IS NOT NULL)) END
$new$,
       $old$                         ELSE pg_catalog.bool_or(o.is_its_own AND o.most_of_a_kind > 1) END
$old$),
      ('private.accounting_gift_admission(uuid,uuid,uuid)', 1,
       $new$IN ('1', '2', '3', '4', '5', '6', '7')$new$,
       $old$IN ('1', '2', '3', '4', '5', '6')$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $new$'rules_version' IN ('6', '7')$new$,
       $old$'rules_version' = '6'$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 2,
       $new$'rules_version' IN ('4', '5', '6', '7')$new$,
       $old$'rules_version' IN ('4', '5', '6')$old$),
      ('private.accounting_cost_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $new$'rules_version' IN ('4', '5', '6', '7')$new$,
       $old$'rules_version' IN ('4', '5', '6')$old$),
      ('private.accounting_posting_intent_complete()', 1,
       $new$THEN private.accounting_cost_complete(NEW)
          WHEN NEW.payout_id IS NOT NULL THEN private.accounting_payout_complete(NEW)
$new$,
       $old$THEN private.accounting_cost_complete(NEW)
$old$),
      ('private.accounting_release_complete()', 1,
       $new$           SELECT l.ordinal,
                  COALESCE(l.account_id::TEXT, v_accounts ->> l.account_role) AS account_id,
                  l.account_role,
$new$,
       $old$           SELECT l.ordinal, v_accounts ->> l.account_role AS account_id, l.account_role,
$old$),
      ('private.accounting_release_complete()', 2,
       $new$WHEN 'costs' THEN private.accounting_cost_release_complete(NEW)
          WHEN 'payouts' THEN private.accounting_payout_release_complete(NEW)
$new$,
       $old$WHEN 'costs' THEN private.accounting_cost_release_complete(NEW)
$old$),
      ('private.accounting_release_lines(uuid,uuid)', 1,
       $new$GROUP BY 1, 2, 3, 4, 5, 6
$new$,
       $old$GROUP BY 1, 2, 3, 4, 5
$old$),
      ('private.accounting_release_lines(uuid,uuid)', 2,
       $new$             l.account_role, l.fund_id, l.donor_restriction, l.purpose, l.account_id,
$new$,
       $old$             l.account_role, l.fund_id, l.donor_restriction, l.purpose,
$old$),
      ('private.accounting_release_lines(uuid,uuid)', 3,
       $new$             'gifts', s.gifts)
           || CASE WHEN s.account_id IS NULL THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('account_id', s.account_id) END
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C", s.account_id)
$new$,
       $old$             'gifts', s.gifts)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id,
                    s.purpose COLLATE "C" DESC, s.donor_restriction COLLATE "C")
$old$),
      ('private.accounting_review_lines(jsonb)', 1,
       $new$GROUP BY 1, 2, 3, 4, 5
$new$,
       $old$GROUP BY 1, 2, 3, 4
$old$),
      ('private.accounting_review_lines(jsonb)', 2,
       $new$fund_id UUID, donor_restriction TEXT,
                 account_id UUID)
$new$,
       $old$fund_id UUID, donor_restriction TEXT)
$old$),
      ('private.accounting_review_lines(jsonb)', 3,
       $new$      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction, l.account_id,
$new$,
       $old$      SELECT l.side, l.account_role, l.fund_id, l.donor_restriction,
$old$),
      ('private.accounting_review_lines(jsonb)', 4,
       $new$             'amount', s.amount)
           || CASE WHEN s.account_id IS NULL THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('account_id', s.account_id) END
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id, s.account_id), '[]'::JSONB)
$new$,
       $old$             'amount', s.amount)
           ORDER BY s.side DESC, s.account_role COLLATE "C", s.fund_id), '[]'::JSONB)
$old$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 1,
       $new$     ORDER BY r.account_role COLLATE "C", r.account_id
$new$,
       $old$     ORDER BY r.account_role COLLATE "C"
$old$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 2,
       $new$p_legal_entity_id, r.account_role, r.account_id, r.account_id IS NOT NULL,$new$,
       $old$p_legal_entity_id, r.account_role, NULL, FALSE,$old$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 3,
       $new$         GROUP BY l.account_role, l.account_id
$new$,
       $old$         GROUP BY l.account_role
$old$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 4,
       $new$account_role TEXT, account_id UUID, activity_region TEXT)
$new$,
       $old$account_role TEXT, activity_region TEXT)
$old$),
      ('private.accounting_review_accounts(uuid,uuid,jsonb)', 5,
       $new$SELECT l.account_role, l.account_id, pg_catalog.bool_or($new$,
       $old$SELECT l.account_role, pg_catalog.bool_or($old$),
      ('private.accounting_review_recorded(uuid,jsonb,jsonb)', 1,
       $new$f.id = (s.line ->> 'fund_id')::UUID
     AND f.missionary_id IS NULL AND f.fund_kind <> 'missionary';
$new$,
       $old$f.id = (s.line ->> 'fund_id')::UUID;
$old$),
      ('private.accounting_review_recorded(uuid,jsonb,jsonb)', 2,
       $new$                WHERE a.account ->> 'role' = s.line ->> 'role'
                  AND a.account ->> 'account_id'
                    = COALESCE(s.line ->> 'account_id', a.account ->> 'account_id')),
$new$,
       $old$                WHERE a.account ->> 'role' = s.line ->> 'role'),
$old$),
      ('private.accounting_effect_lines_shown(uuid,uuid)', 1,
       $new$             'activity_region', l.activity_region)
           || CASE WHEN l.account_id IS NULL THEN '{}'::JSONB
                ELSE pg_catalog.jsonb_build_object('account_id', l.account_id) END
$new$,
       $old$             'activity_region', l.activity_region)
$old$),
      ('private.accounting_release_evidence(uuid,uuid)', 1,
       $new$                      'component_id', i.component_id)
                    WHEN i.payout_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                      'event', i.source_event, 'fact_id', i.source_fact_id,
                      'settlement_account_id', i.settlement_account_id,
                      'payout_id', i.payout_id)
$new$,
       $old$                      'component_id', i.component_id)
$old$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $new$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
              WHEN i.payout_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                'payout', pg_catalog.jsonb_build_object(
                  'payout_id', i.payout_id,
                  'amount', i.intent_content::JSONB #> '{payout,amount}',
                  'left_entry_id', (
                    SELECT e.id FROM private.accounting_entries AS e
                     WHERE e.tenant_id = i.tenant_id
                       AND e.posting_intent_id = i.payout_intent_id)),
                'dates', i.intent_content::JSONB -> 'dates'
                  || pg_catalog.jsonb_build_object(
                    'treatment', i.intent_content::JSONB -> 'treatment'))
$new$,
       $old$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $new$                      WHERE l.line ->> 'account_role' <> 'bank'
                        AND l.line ->> 'account_id'
$new$,
       $old$                      WHERE l.line ->> 'account_id'
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $new$                      - ARRAY['tenant_id', 'entry_id', 'restriction_key',
                              CASE WHEN l.account_role = 'bank' THEN '' ELSE 'account_id' END])
$new$,
       $old$                      - ARRAY['tenant_id', 'entry_id', 'account_id', 'restriction_key'])
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $new$THEN private.native_cost_intent_holds(i)
                    WHEN i.payout_id IS NOT NULL THEN private.native_payout_intent_holds(i)
$new$,
       $old$THEN private.native_cost_intent_holds(i)
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 4,
       $new$                     AND (i.posted_gift_id IS NULL OR (
$new$,
       $old$                     AND (i.component_id IS NOT NULL OR (
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 5,
       $new$                             'component_id', i.component_id,
                             'fact_id', CASE WHEN i.payout_id IS NOT NULL THEN i.source_fact_id END,
                             'payout_id', i.payout_id,
                             'snapshot_revision', i.snapshot_revision,
$new$,
       $old$                             'component_id', i.component_id,
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 6,
       $new$                             'refund_id', CASE WHEN i.posted_gift_id IS NOT NULL AND i.gift_dispute_id IS NULL
$new$,
       $old$                             'refund_id', CASE WHEN i.component_id IS NULL AND i.gift_dispute_id IS NULL
$old$),
      ('private.native_book_faults(uuid,uuid,bigint)', 1,
       $new$WHEN i.component_id IS NOT NULL THEN 'costs'
                                  WHEN i.payout_id IS NOT NULL THEN 'payouts'
$new$,
       $old$WHEN i.component_id IS NOT NULL THEN 'costs'
$old$),
      ('private.native_book_guards()', 1,
       $new$    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_currency_fk', NULL),
    ('accounting_effect_lines', 'foreign_key', 'accounting_effect_lines_account_fk', NULL),
    ('accounting_payout_sources', 'trigger', 'accounting_payout_sources_closed', 'accounting_payout_source_closed'),
    ('accounting_payout_sources', 'trigger', 'accounting_payout_sources_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_sources', 'trigger', 'accounting_payout_sources_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_sources', 'foreign_key', 'accounting_payout_sources_intent_fk', NULL),
    ('accounting_payout_sources', 'foreign_key', 'accounting_payout_sources_payout_fk', NULL),
    ('accounting_payout_sources', 'foreign_key', 'accounting_payout_sources_tenant_id_fkey', NULL),
    ('accounting_payout_sources', 'unique_key', 'accounting_payout_sources_pkey', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_payout_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_payout_intent_fk', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_snapshot_fk', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_payout_key', NULL);
$new$,
       $old$    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_currency_fk', NULL);
$old$),
      ('private.post_native_entry(uuid,uuid,text,tenant_guard.command_context,jsonb,text,uuid,uuid)', 1,
       $new$CASE p_origin WHEN 'opening' THEN 500 WHEN 'source_fact' THEN 1000 ELSE 200 END$new$,
       $old$CASE WHEN p_origin = 'opening' THEN 500 ELSE 200 END$old$),
      ('tenant_guard.read_opening_package(uuid,uuid,bigint)', 1,
       $new$    'at_the_processor', private.native_opening_at_processor(
      v_ctx.tenant_id, v_entity, v_shown.opening_date),
    'open_disputes', CASE WHEN v_outcome IS NULL THEN ($new$,
       $old$    'open_disputes', CASE WHEN v_outcome IS NULL THEN ($old$),
      ('tenant_guard.read_accounting_releases(uuid,uuid,bigint)', 1,
       $new$             'cost_totals', private.accounting_cost_totals(r.review_content::JSONB),
             'payout_totals', private.accounting_payout_totals(r.review_content::JSONB),
$new$,
       $old$             'cost_totals', private.accounting_cost_totals(r.review_content::JSONB),
$old$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $new$                    WHERE a.account ->> 'role' = s.line ->> 'role'
                      AND a.account ->> 'account_id'
                        = COALESCE(s.line ->> 'account_id', a.account ->> 'account_id')),
$new$,
       $old$                    WHERE a.account ->> 'role' = s.line ->> 'role'),
$old$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 2,
       $new$    'cost_totals', private.accounting_cost_totals(v_release.review_content::JSONB),
    'payout_totals', private.accounting_payout_totals(v_release.review_content::JSONB),
    'payouts', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'fact_id', i.source_fact_id,
                 'payout_id', i.payout_id,
                 'event', i.source_event,
                 'amount', i.intent_content::JSONB #> '{payout,amount}',
                 'date', i.accounting_date,
                 'entry_id', (
                   SELECT e.id FROM private.accounting_entries AS e
                    WHERE e.tenant_id = g.tenant_id
                      AND e.posting_intent_id = g.posting_intent_id),
                 'dates', i.intent_content::JSONB -> 'dates'
                   || pg_catalog.jsonb_build_object(
                     'treatment', i.intent_content::JSONB -> 'treatment'))
               ORDER BY g.ordinal), '[]'::JSONB)
        FROM private.accounting_release_gifts AS g
        JOIN private.accounting_posting_intents AS i
          ON i.tenant_id = g.tenant_id AND i.id = g.posting_intent_id
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.release_id = v_release.id
         AND i.payout_id IS NOT NULL
    ),
$new$,
       $old$    'cost_totals', private.accounting_cost_totals(v_release.review_content::JSONB),
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 1,
       $new$      CASE v_holds WHEN 'payouts' THEN 'payout_count' WHEN 'costs' THEN 'cost_count' WHEN$new$,
       $old$      CASE v_holds WHEN 'costs' THEN 'cost_count' WHEN$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 2,
       $new$                               'activity_region', l.activity_region) END
                        || CASE WHEN l.account_id IS NULL THEN '{}'::JSONB
                             ELSE pg_catalog.jsonb_build_object('account_id', l.account_id) END
$new$,
       $old$                               'activity_region', l.activity_region) END
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 3,
       $new$    -- Each gift, refund, cost or step of a payout is an entry of its own.$new$,
       $old$    -- Each gift, refund or cost is an entry of its own.$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 4,
       $new$    IF v_holds = 'payouts' THEN
      -- One after the other: an arrival names the payout's leaving, which may come just before it.
      FOR v_gift IN
        SELECT i.intent
          FROM pg_catalog.jsonb_array_elements(v_candidate.intents) WITH ORDINALITY AS i(intent, place)
         ORDER BY i.place
      LOOP
        v_intents := v_intents || private.accounting_store_payout(
          v_ctx.tenant_id, v_entity, v_candidate.policy_version, v_candidate.policy_sha256,
          v_gift.intent, pg_catalog.md5(
            p_command_id::TEXT || ':' || (v_gift.intent ->> 'fact_id'))::UUID);
      END LOOP;

      SELECT NULL::TEXT AS content, NULL::TEXT AS content_sha256 INTO v_mapped;
    ELSIF v_holds = 'costs' THEN
      SELECT pg_catalog.array_agg(
$new$,
       $old$    IF v_holds = 'costs' THEN
      SELECT pg_catalog.array_agg(
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 5,
       $new$  IF v_holds = 'payouts' THEN
    -- No record of the processor comes in between what a payout is shared by and its entry. The
    -- next payout takes what is recorded after it as told later.
    PERFORM 1
       FROM private.settlement_accounts AS a
      WHERE a.tenant_id = v_ctx.tenant_id
        AND a.legal_entity_id = v_entity
        AND EXISTS (
          SELECT 1 FROM private.processor_payouts AS p
           WHERE p.settlement_account_id = a.id
             AND private.accounting_payout_fact_id(a.id, p.payout_id, 'payout_left') = ANY (v_ids))
      ORDER BY a.id
        FOR SHARE;

    SELECT * INTO v_candidate
      FROM private.accounting_payout_candidate(
        v_ctx.tenant_id, v_entity, v_ctx, NULL, NULL, v_ids, p_payouts ->> 'treatment', v_reason);

    IF pg_catalog.jsonb_array_length(v_candidate.months) > 1 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
    ELSIF v_candidate.stopped_by = 'lines' THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'too_many_payouts');
    ELSIF v_candidate.native_preparation IS NOT NULL
          AND v_candidate.payouts = '[]'::JSONB THEN
      -- A step that someone else released, or that no longer is one, was one of the entity's.
      RETURN pg_catalog.jsonb_build_object('outcome', CASE WHEN EXISTS (
        SELECT 1
          FROM private.settlement_accounts AS a
          JOIN private.processor_payouts AS p ON p.settlement_account_id = a.id
         CROSS JOIN (VALUES ('payout_left'), ('payout_arrived'), ('payout_returned')) AS s(event)
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.legal_entity_id = v_entity
           AND private.accounting_payout_fact_id(a.id, p.payout_id, s.event) = ANY (v_ids)
      ) THEN 'stale' ELSE 'not_found' END);
    END IF;

    v_periods := ARRAY[v_candidate.period_start];
    v_items := v_candidate.payouts;
  ELSIF v_holds = 'costs' THEN
    SELECT * INTO v_candidate
$new$,
       $old$  IF v_holds = 'costs' THEN
    SELECT * INTO v_candidate
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 6,
       $new$pg_catalog.num_nonnulls(p_posted_gift_ids, p_refunds, p_costs, p_payouts) <> 1$new$,
       $old$pg_catalog.num_nonnulls(p_posted_gift_ids, p_refunds, p_costs) <> 1$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 7,
       $new$           WHEN v_holds = 'costs' THEN private.accounting_cost_ids(p_costs)
           WHEN v_holds = 'payouts' THEN private.accounting_payout_ids(p_payouts)
$new$,
       $old$           WHEN v_holds = 'costs' THEN private.accounting_cost_ids(p_costs)
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 8,
       $new$  v_holds := CASE WHEN p_payouts IS NOT NULL THEN 'payouts'
                  WHEN p_costs IS NOT NULL THEN 'costs'
$new$,
       $old$  v_holds := CASE WHEN p_costs IS NOT NULL THEN 'costs'
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb,jsonb)', 9,
       $new$p_costs jsonb DEFAULT NULL::jsonb, p_payouts jsonb DEFAULT NULL::jsonb)
$new$,
       $old$p_costs jsonb DEFAULT NULL::jsonb)
$old$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 1,
       $new$    'payouts_not_released', (
      SELECT pg_catalog.count(DISTINCT (o.settlement_account_id, o.payout_id))
        FROM private.accounting_payouts_open(
          p_ctx.tenant_id, v_entity, v_opening, NULL, NULL) AS o
       WHERE o.kept_out IS NULL
         AND o.happened_on < v_before
    ),
    'activity_location', COALESCE((
$new$,
       $old$    'activity_location', COALESCE((
$old$),
      ('private.settlement_payout_entries(uuid,uuid,text,timestamptz,text,integer)', 1,
       $new$           private.settlement_payout_state(
             p.settlement_account_id, p.payout_id, p.unread, p.automatic, p.method,
             p.reconciliation_status, n.revision, n.found) AS state
$new$,
       $old$           CASE
             WHEN p.unread ->> 'class' = 'missing' THEN 'gone'
             WHEN NOT (p.automatic AND p.method = 'standard') THEN 'not_attributable'
             WHEN p.unread IS NOT NULL THEN 'not_read'
             WHEN p.reconciliation_status = 'in_progress' THEN 'waiting'
             WHEN NOT private.settlement_payout_listed(p.automatic, p.method, p.reconciliation_status)
               THEN 'not_attributable'
             WHEN n.revision IS NULL
               OR private.settlement_snapshot_stale(p.settlement_account_id, p.payout_id) THEN 'not_read'
             WHEN pg_catalog.cardinality(n.found) > 0 THEN 'differs'
             WHEN EXISTS (
               SELECT 1 FROM (
                 SELECT DISTINCT c.type, c.reporting_category
                   FROM private.settlement_snapshot_members AS m
                   CROSS JOIN LATERAL (
                     SELECT k.type, k.reporting_category FROM private.settlement_components AS k
                      WHERE k.settlement_account_id = m.settlement_account_id
                        AND k.component_id = m.component_id
                        AND k.revision = m.component_revision
                     OFFSET 0
                   ) AS c
                  WHERE m.settlement_account_id = p.settlement_account_id
                    AND m.payout_id = p.payout_id
                    AND m.snapshot_revision = n.revision
               ) AS kind
                WHERE private.settlement_component_class(kind.type, kind.reporting_category) IS NULL
             ) THEN 'unknown_kind'
             ELSE 'exact'
           END AS state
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

SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB, JSONB);
REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB)
  TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.create_accounting_release(p_tenant_id uuid, p_legal_entity_id uuid, p_posted_gift_ids uuid[], p_review_sha256 text, p_reason text, p_command_id uuid, p_correlation_id uuid, p_refunds jsonb DEFAULT NULL::jsonb, p_costs jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.create_accounting_release(
    p_tenant_id, p_legal_entity_id, p_posted_gift_ids, p_review_sha256, p_reason, p_command_id,
    p_correlation_id, p_refunds, p_costs
  );
$function$;
REVOKE ALL ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB)
  TO authenticated;
COMMENT ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB) IS
  'Releases up to 100 gifts of one month, up to 100 refunds and returns of one month, or up to 100 costs of the payment processor of one month, exactly as reviewed, and posts their entries. Exactly one of p_posted_gift_ids, p_refunds and p_costs (AL-1063, AL-1091, AL-3702).';

CREATE OR REPLACE FUNCTION private.accounting_posting_intent_closed()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  v_line_count INTEGER;
BEGIN
  SELECT pg_catalog.jsonb_array_length(i.effect_content::JSONB -> 'lines')
    INTO v_line_count
    FROM private.accounting_posting_intents AS i
   WHERE i.tenant_id = NEW.tenant_id
     AND i.id = NEW.posting_intent_id
     AND i.admitted_at = pg_catalog.transaction_timestamp();

  IF NOT FOUND THEN
    RAISE EXCEPTION 'accounting_posting_intent_closed'
      USING ERRCODE = '23514';
  END IF;

  IF TG_TABLE_NAME = 'accounting_effect_lines' THEN
    IF (NEW.ordinal <= v_line_count) IS NOT TRUE THEN
      RAISE EXCEPTION 'accounting_posting_intent_closed'
        USING ERRCODE = '23514';
    END IF;
  END IF;

  RETURN NEW;
END;
$function$;
CREATE OR REPLACE FUNCTION private.accounting_entry_closed()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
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
$function$;

CREATE OR REPLACE TRIGGER accounting_effect_lines_closed
  BEFORE INSERT ON private.accounting_effect_lines
  FOR EACH ROW
  EXECUTE FUNCTION private.accounting_posting_intent_closed();
ALTER TABLE private.accounting_effect_lines
  ENABLE ALWAYS TRIGGER accounting_effect_lines_closed;
CREATE OR REPLACE TRIGGER accounting_coverage_units_closed
  BEFORE INSERT ON private.accounting_coverage_units
  FOR EACH ROW
  EXECUTE FUNCTION private.accounting_posting_intent_closed();
ALTER TABLE private.accounting_coverage_units
  ENABLE ALWAYS TRIGGER accounting_coverage_units_closed;
CREATE OR REPLACE TRIGGER accounting_entry_lines_closed
  BEFORE INSERT ON private.accounting_entry_lines
  FOR EACH ROW
  EXECUTE FUNCTION private.accounting_entry_closed();
ALTER TABLE private.accounting_entry_lines
  ENABLE ALWAYS TRIGGER accounting_entry_lines_closed;

DROP TABLE private.accounting_payout_sources;
DROP TABLE private.payout_destination_links;
DROP FUNCTION private.accounting_payout_source_closed();
DROP FUNCTION private.guard_payout_destination_link();
DROP FUNCTION private.accounting_payout_totals(jsonb);
DROP FUNCTION private.native_payout_intent_holds(private.accounting_posting_intents);
DROP FUNCTION private.accounting_opening_covers_payouts(private.accounting_posting_intents);
DROP FUNCTION private.accounting_payout_release_complete(private.accounting_releases);
DROP FUNCTION private.accounting_payout_complete(private.accounting_posting_intents);
DROP FUNCTION private.accounting_intent_release(uuid,uuid);
DROP FUNCTION private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid);
DROP FUNCTION private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text);
DROP FUNCTION private.accounting_payout_content(jsonb);
DROP FUNCTION private.accounting_payout_ids(jsonb);
DROP FUNCTION private.accounting_payouts_open(uuid,uuid,date,uuid[],uuid);
DROP FUNCTION private.accounting_payout_days(private.processor_payouts,text,text,date);
DROP FUNCTION private.payout_bank_account(uuid,uuid,bigint,uuid,text);
DROP FUNCTION private.accounting_opening_part(jsonb,jsonb,bigint);
DROP FUNCTION private.accounting_opening_rest(uuid,uuid,bigint,text,uuid);
DROP FUNCTION private.native_opening_at_processor(uuid,uuid,date);
DROP FUNCTION private.accounting_opening_shares(uuid,uuid,bigint,text);
DROP FUNCTION private.accounting_shares_joined(jsonb,jsonb,integer);
DROP FUNCTION private.accounting_shares_total(jsonb);
DROP FUNCTION private.accounting_payout_first_step(uuid,uuid,text);
DROP FUNCTION private.accounting_payout_shares(uuid,uuid);
DROP FUNCTION private.accounting_payout_sources_sha256(jsonb);
DROP FUNCTION private.accounting_payout_detail(uuid,uuid,uuid,text,integer,date,uuid);
DROP FUNCTION private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid);
DROP FUNCTION private.accounting_dispute_moves(uuid,uuid[],text[]);
DROP FUNCTION private.accounting_payout_fact_id(uuid,text,text);
DROP FUNCTION private.settlement_exact_snapshot(uuid,text);
DROP FUNCTION private.settlement_payout_state(uuid,text,jsonb,boolean,text,text,integer,text[]);

ALTER TABLE private.accounting_releases
  DROP CONSTRAINT accounting_releases_holds_check,
  ADD CONSTRAINT accounting_releases_holds_check
    CHECK (((holds = ANY (ARRAY['gifts'::text, 'refunds'::text, 'costs'::text])) AND ((mapping_version IS NULL) = (holds = 'costs'::text)) AND (num_nonnulls(mapping_coverage_content, mapping_coverage_sha256) =
CASE holds
    WHEN 'gifts'::text THEN 2
    ELSE 0
END)));

ALTER TABLE private.accounting_effect_lines
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check
    CHECK ((((num_nonnulls(debit_amount, credit_amount) = 1) AND (COALESCE(debit_amount, credit_amount) > 0) AND
CASE
    WHEN (account_role = ANY (ARRAY['processor_fee'::text, 'dispute_fee'::text])) THEN ((num_nonnulls(activity, purpose, support_condition) = 0) AND (fund_id IS NOT NULL) AND (donor_restriction = 'without_donor_restrictions'::text))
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
END) IS TRUE)),
  DROP COLUMN account_id;

ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_payout_intent_fk,
  DROP CONSTRAINT accounting_posting_intents_snapshot_fk,
  DROP CONSTRAINT accounting_posting_intents_payout_fk,
  DROP CONSTRAINT accounting_posting_intents_payout_key,
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check
    CHECK ((source_event = ANY (ARRAY['gift_posted'::text, 'refund'::text, 'refund_returned'::text, 'processor_cost'::text, 'processor_cost_returned'::text, 'dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text]))),
  ADD CONSTRAINT accounting_posting_intents_fact_check
    CHECK ((((gift_dispute_id IS NOT NULL) = (source_event = ANY (ARRAY['dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text]))) AND
CASE
    WHEN (source_event = ANY (ARRAY['processor_cost'::text, 'processor_cost_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, component_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0))
    ELSE ((posted_gift_id IS NOT NULL) AND (num_nonnulls(settlement_account_id, component_id) = 0) AND
    CASE
        WHEN (source_event = 'gift_posted'::text) THEN (num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0)
        WHEN (source_event = ANY (ARRAY['refund'::text, 'dispute_opened'::text, 'dispute_lost'::text, 'dispute_lost_more'::text])) THEN ((source_fact_id IS NOT NULL) AND (returns_intent_id IS NULL))
        ELSE (num_nulls(source_fact_id, returns_intent_id) = 0)
    END)
END)),
  DROP COLUMN opening_amount,
  DROP COLUMN payout_intent_id,
  DROP COLUMN snapshot_revision,
  DROP COLUMN payout_id;
COMMENT ON COLUMN private.accounting_posting_intents.settlement_account_id IS
  'The account at the payment processor whose balance held a cost. NULL for a gift and a refund (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.component_id IS
  'The component of that balance that the cost is, at the revision source_revision. NULL for a gift and a refund (AL-3702).';
COMMENT ON COLUMN private.accounting_posting_intents.source_fact_id IS
  'Which refund, return of a refund, cost or step of a dispute this intent books: private.accounting_refund_fact_id of the gift, the provider''s refund and the kind of entry in Giving, private.accounting_cost_fact_id of the processor''s component and its revision, or private.accounting_dispute_fact_id of the dispute and its step. NULL for a gift, which its posted_gift_id names (AL-1091, AL-3702).';
COMMENT ON COLUMN private.accounting_releases.holds IS
  'What the release holds: gifts, refunds with their returns and the steps of disputes, or costs of the payment processor. Never two of them (AL-1091, AL-3702).';
COMMENT ON COLUMN private.accounting_releases.mapping_version IS
  'The mapping of missionaries to Funds that the release went by. NULL for costs, which use none (AL-3702).';
COMMENT ON COLUMN private.accounting_release_gifts.posted_gift_id IS
  'The gift that was released, or whose refund was. NULL for a cost of the payment processor (AL-3702).';

NOTIFY pgrst, 'reload schema';
COMMIT;
