-- Rollback of 20270357366843_al3702_processor_fees.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied and after
-- the application that calls these functions is rolled back. It refuses while an admitted
-- gift or an entry exists, or while rules that name a Fund for the processor's costs are
-- confirmed. From the functions that the migration changed in named places it takes only the
-- lines that the migration added, and stops when it doesn't find them. It restores the bodies
-- of private.settlement_processor_costs, private.accounting_native_choices_problem and
-- private.accounting_policy_books_problem, and the release command with eight arguments.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_posting_intents, private.accounting_entries,
  private.accounting_policy_versions IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF pg_catalog.to_regprocedure('private.accounting_dispute_fact_id(uuid,integer)') IS NOT NULL THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366844 first' USING ERRCODE = '55000';
  END IF;

  IF EXISTS (SELECT 1 FROM private.accounting_posting_intents)
     OR EXISTS (SELECT 1 FROM private.accounting_entries)
     OR EXISTS (
       SELECT 1 FROM private.accounting_policy_versions AS v
        WHERE v.content::JSONB ->> 'rules_version' = '5') THEN
    RAISE EXCEPTION 'the books hold gifts, entries or rules for costs; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.read_accounting_cost_review(UUID, UUID, DATE, UUID, TEXT);
DROP FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.read_accounting_cost_review(UUID, UUID, DATE, UUID, TEXT);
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
       $new$             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;

  IF v_costs AND p_choices #>> '{native_books,processor_fee_fund}' <> 'fund_of_the_gift' THEN
    v_rules := content::JSONB;
    content := (v_rules || pg_catalog.jsonb_build_object(
      'account_roles', v_rules -> 'account_roles' || pg_catalog.jsonb_build_object(
        'processor_fee', 'expense',
        'dispute_fee', 'expense'),
      'events', v_rules -> 'events' || pg_catalog.jsonb_build_object(
        'processor_cost', pg_catalog.jsonb_build_object(
          'recorded_as', 'component_of_the_processor_balance',
          'source_date', 'day_the_processor_made_it',
          'accounting_date', 'own_day_or_correction_rules',
          'debit', 'processor_fee',
          'debit_for_a_dispute', 'dispute_fee',
          'credit', 'processor_clearing'),
        'processor_cost_returned', pg_catalog.jsonb_build_object(
          'recorded_as', 'component_of_the_processor_balance',
          'source_date', 'day_the_processor_made_it',
          'accounting_date', 'own_day_or_correction_rules',
          'undoes', 'processor_cost')),
      'not_covered_yet', v_rules -> 'not_covered_yet'
        OPERATOR(pg_catalog.-) ARRAY['processor_fee', 'dispute_fee']))::TEXT;
  END IF;
$new$,
       $old$             'donor_preference_alone', 'restricts_nothing'))
         ELSE '{}'::JSONB END)::TEXT;
$old$),
      ('private.accounting_policy_content(text,integer,jsonb)', 2,
       $new$'rules_version', CASE WHEN v_costs THEN 5 WHEN v_native THEN 4 ELSE 2 END,$new$,
       $old$'rules_version', CASE WHEN v_native THEN 4 ELSE 2 END,$old$),
      ('private.accounting_policy_content(text,integer,jsonb)', 3,
       $new$  v_native BOOLEAN := pg_catalog.jsonb_exists(p_choices, 'native_books');
  v_costs BOOLEAN := pg_catalog.jsonb_exists(p_choices -> 'native_books', 'processor_costs');
  v_rules JSONB;
$new$,
       $old$  v_native BOOLEAN := pg_catalog.jsonb_exists(p_choices, 'native_books');
$old$),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', 1,
       $new$       ELSE pg_catalog.jsonb_build_object(
         'cost_funds', private.accounting_cost_funds(v_ctx.tenant_id, v_entity)) END;
END;
$new$,
       $old$       ELSE '{}'::JSONB END;
END;
$old$),
      ('tenant_guard.read_accounting_policy(uuid,uuid,text,integer,jsonb)', 2,
       $new$             FROM private.accounting_native_policy_choices() AS k)
           || private.accounting_cost_rule_carried(
             v_ctx.tenant_id, v_entity, v_policy.content::JSONB))
$new$,
       $old$             FROM private.accounting_native_policy_choices() AS k))
$old$),
      ('private.accounting_gift_admission(uuid,uuid,uuid)', 1,
       $new$IN ('1', '2', '3', '4', '5')$new$,
       $old$IN ('1', '2', '3', '4')$old$),
      ('private.accounting_refund_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,jsonb,boolean,text)', 1,
       $new$(v_policy.content ->> 'rules_version' IN ('4', '5')
$new$,
       $old$(v_policy.content -> 'rules_version' = '4'::JSONB
$old$),
      ('private.accounting_posting_intent_complete()', 1,
       $new$    IF (CASE WHEN NEW.component_id IS NOT NULL THEN private.accounting_cost_complete(NEW)
          ELSE private.accounting_refund_complete(NEW) END) IS NOT TRUE THEN
$new$,
       $old$    IF NOT private.accounting_refund_complete(NEW) THEN
$old$),
      ('private.accounting_release_complete()', 1,
       $new$                  n.donor_restriction, n.expense_function, n.activity_region
$new$,
       $old$                  n.donor_restriction
$old$),
      ('private.accounting_release_complete()', 2,
       $new$                  COALESCE(l.donor_restriction, 'not_applicable') AS donor_restriction,
                  l.expense_function, l.activity_region
$new$,
       $old$                  COALESCE(l.donor_restriction, 'not_applicable') AS donor_restriction
$old$),
      ('private.accounting_release_complete()', 3,
       $new$             ((i.legal_entity_id, i.currency, i.posted_gift_id)
               = (NEW.legal_entity_id, NEW.currency, g.posted_gift_id)) IS TRUE
$new$,
       $old$             (i.legal_entity_id, i.currency, i.posted_gift_id)
               = (NEW.legal_entity_id, NEW.currency, g.posted_gift_id)
$old$),
      ('private.accounting_release_complete()', 4,
       $new$  IF NEW.holds <> 'gifts' THEN
    IF (CASE NEW.holds WHEN 'costs' THEN private.accounting_cost_release_complete(NEW)
          ELSE private.accounting_refund_release_complete(NEW) END) IS NOT TRUE THEN
$new$,
       $old$  IF NEW.holds = 'refunds' THEN
    IF NOT private.accounting_refund_release_complete(NEW) THEN
$old$),
      ('private.accounting_release_evidence(uuid,uuid)', 1,
       $new$               || CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
                    WHEN i.component_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                      'event', i.source_event, 'cost_id', i.source_fact_id,
                      'settlement_account_id', i.settlement_account_id,
                      'component_id', i.component_id)
$new$,
       $old$               || CASE WHEN i.source_fact_id IS NULL THEN '{}'::JSONB
$old$),
      ('private.native_entry_source(uuid,uuid)', 1,
       $new$    LEFT JOIN public.posted_gifts AS p
$new$,
       $old$    JOIN public.posted_gifts AS p
$old$),
      ('private.native_entry_source(uuid,uuid)', 2,
       $new$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
              WHEN i.component_id IS NOT NULL THEN pg_catalog.jsonb_build_object(
                'cost', pg_catalog.jsonb_build_object(
                  'component_id', i.component_id,
                  'class', i.intent_content::JSONB #> '{source,class}',
                  'booked_before', i.intent_content::JSONB #> '{cost,booked_before}',
                  'whole', i.intent_content::JSONB #> '{cost,whole}'),
                'dates', i.intent_content::JSONB -> 'dates'
                  || pg_catalog.jsonb_build_object(
                    'treatment', i.intent_content::JSONB -> 'treatment'))
$new$,
       $old$         || CASE WHEN i.source_event = 'gift_posted' THEN '{}'::JSONB
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $new$                      - ARRAY['tenant_id', 'entry_id', 'account_id', 'restriction_key'])
$new$,
       $old$                      - ARRAY['tenant_id', 'entry_id', 'account_id', 'expense_function',
                              'activity_region', 'restriction_key'])
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $new$                    WHEN i.component_id IS NOT NULL THEN private.native_cost_intent_holds(i)
                    ELSE private.native_refund_intent_holds(i) END
              AND g.release_id IS NOT NULL
              AND g.posted_gift_id IS NOT DISTINCT FROM i.posted_gift_id) IS TRUE AS holds
$new$,
       $old$                    ELSE private.native_refund_intent_holds(i) END
              AND g.posted_gift_id = i.posted_gift_id) IS TRUE AS holds
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $new$                        WHERE u.tenant_id = i.tenant_id AND u.posting_intent_id = i.id
                     ))
$new$,
       $old$                        WHERE u.tenant_id = i.tenant_id AND u.posting_intent_id = i.id
                     )
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 4,
       $new$                     AND (i.component_id IS NOT NULL OR (
                       SELECT pg_catalog.jsonb_agg(
                                pg_catalog.jsonb_strip_nulls(w.unit)
$new$,
       $old$                     AND (
                       SELECT pg_catalog.jsonb_agg(
                                pg_catalog.jsonb_strip_nulls(w.unit)
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 5,
       $new$                             'event', i.source_event,
                             'refund_id', CASE WHEN i.component_id IS NULL THEN i.source_fact_id END,
                             'cost_id', CASE WHEN i.component_id IS NOT NULL THEN i.source_fact_id END,
                             'settlement_account_id', i.settlement_account_id,
                             'component_id', i.component_id,
$new$,
       $old$                             'event', i.source_event, 'refund_id', i.source_fact_id,
$old$),
      ('private.native_book_faults(uuid,uuid,bigint)', 1,
       $new$               AND r.holds = CASE WHEN i.component_id IS NOT NULL THEN 'costs'
                                  WHEN i.source_event = 'gift_posted' THEN 'gifts'
                                  ELSE 'refunds' END)) IS NOT TRUE;
$new$,
       $old$               AND (i.source_event = 'gift_posted') = (r.holds = 'gifts'))) IS NOT TRUE;
$old$),
      ('private.native_book_guards()', 1,
       $new$    ('accounting_entries', 'unique_index', 'accounting_entries_one_opening_idx', NULL),
    ('accounting_posting_intents', 'foreign_key', 'accounting_posting_intents_component_fk', NULL),
    ('accounting_posting_intents', 'unique_key', 'accounting_posting_intents_component_key', NULL),
    ('accounting_release_gifts', 'foreign_key', 'accounting_release_gifts_currency_fk', NULL);
$new$,
       $old$    ('accounting_entries', 'unique_index', 'accounting_entries_one_opening_idx', NULL);
$old$),
      ('tenant_guard.read_accounting_releases(uuid,uuid,bigint)', 1,
       $new$             'refund_totals', private.accounting_refund_totals(r.review_content::JSONB),
             'cost_totals', private.accounting_cost_totals(r.review_content::JSONB),
$new$,
       $old$             'refund_totals', private.accounting_refund_totals(r.review_content::JSONB),
$old$),
      ('tenant_guard.read_accounting_release(uuid,uuid,uuid)', 1,
       $new$    'refund_totals', private.accounting_refund_totals(v_release.review_content::JSONB),
    'cost_totals', private.accounting_cost_totals(v_release.review_content::JSONB),
    'costs', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'cost_id', i.source_fact_id,
                 'component_id', i.component_id,
                 'event', i.source_event,
                 'class', i.intent_content::JSONB #> '{source,class}',
                 'role', l.account_role,
                 'amount', i.amount,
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
        JOIN private.accounting_effect_lines AS l
          ON l.tenant_id = i.tenant_id AND l.posting_intent_id = i.id AND l.ordinal = 1
       WHERE g.tenant_id = v_ctx.tenant_id
         AND g.release_id = v_release.id
         AND i.component_id IS NOT NULL
    ),
$new$,
       $old$    'refund_totals', private.accounting_refund_totals(v_release.review_content::JSONB),
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 1,
       $new$      CASE v_holds WHEN 'costs' THEN 'cost_count' WHEN 'refunds' THEN 'refund_count'
        ELSE 'gift_count' END, v_release.gift_count,
$new$,
       $old$      CASE WHEN v_refunds THEN 'refund_count' ELSE 'gift_count' END, v_release.gift_count,
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 2,
       $new$                          'donor_restriction', l.donor_restriction)
                        || CASE WHEN l.expense_function IS NULL THEN '{}'::JSONB
                             ELSE pg_catalog.jsonb_build_object(
                               'expense_function', l.expense_function,
                               'activity_region', l.activity_region) END
                        ORDER BY l.ordinal)
$new$,
       $old$                          'donor_restriction', l.donor_restriction)
                        ORDER BY l.ordinal)
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 3,
       $new$    -- Each gift, refund or cost is an entry of its own.$new$,
       $old$    -- Each gift or refund is an entry of its own.$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 4,
       $new$           v_holds, v_periods[1],
$new$,
       $old$           CASE WHEN v_refunds THEN 'refunds' ELSE 'gifts' END, v_periods[1],
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 5,
       $new$    IF v_holds = 'costs' THEN
      SELECT pg_catalog.array_agg(
               private.accounting_store_cost(
                 v_ctx.tenant_id, v_entity, v_candidate.policy_version, v_candidate.policy_sha256,
                 i.intent, pg_catalog.md5(
                   p_command_id::TEXT || ':' || (i.intent ->> 'cost_id'))::UUID)
               ORDER BY i.place)
        INTO v_intents
        FROM pg_catalog.jsonb_array_elements(v_candidate.intents) WITH ORDINALITY AS i(intent, place);

      SELECT NULL::TEXT AS content, NULL::TEXT AS content_sha256 INTO v_mapped;
    ELSIF v_holds = 'refunds' THEN
      SELECT pg_catalog.array_agg(
$new$,
       $old$    IF v_refunds THEN
      SELECT pg_catalog.array_agg(
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 6,
       $new$  IF v_holds = 'costs' THEN
    SELECT * INTO v_candidate
      FROM private.accounting_cost_candidate(
        v_ctx.tenant_id, v_entity, v_ctx, NULL, NULL, v_ids, p_costs ->> 'treatment', v_reason);

    IF pg_catalog.jsonb_array_length(v_candidate.months) > 1 THEN
      RETURN pg_catalog.jsonb_build_object('outcome', 'invalid', 'reason', 'several_months');
    ELSIF v_candidate.native_preparation IS NOT NULL
          AND v_candidate.costs = '[]'::JSONB THEN
      -- A cost that someone else released, or that changed, was one of the entity's.
      RETURN pg_catalog.jsonb_build_object('outcome', CASE WHEN EXISTS (
        SELECT 1
          FROM private.settlement_accounts AS a
          JOIN private.settlement_components AS c ON c.settlement_account_id = a.id
         WHERE a.tenant_id = v_ctx.tenant_id
           AND a.legal_entity_id = v_entity
           AND private.accounting_cost_fact_id(a.id, c.component_id, c.revision) = ANY (v_ids)
      ) THEN 'stale' ELSE 'not_found' END);
    END IF;

    v_periods := ARRAY[v_candidate.period_start];
    v_items := v_candidate.costs;
  ELSIF v_holds = 'refunds' THEN
    SELECT * INTO v_candidate
$new$,
       $old$  IF v_refunds THEN
    SELECT * INTO v_candidate
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 7,
       $new$  IF v_holds = 'gifts' THEN
    SELECT pg_catalog.array_agg(DISTINCT
$new$,
       $old$  IF NOT v_refunds THEN
    SELECT pg_catalog.array_agg(DISTINCT
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 8,
       $new$        AND v_release.holds = v_holds
$new$,
       $old$        AND v_release.holds = CASE WHEN v_refunds THEN 'refunds' ELSE 'gifts' END
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 9,
       $new$    WHEN v_holds <> 'gifts' THEN
      CASE WHEN pg_catalog.cardinality(v_ids) > private.accounting_release_limit()
        THEN 'too_many_' || v_holds END
$new$,
       $old$    WHEN v_refunds THEN
      CASE WHEN pg_catalog.cardinality(v_ids) > private.accounting_release_limit()
        THEN 'too_many_refunds' END
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 10,
       $new$     OR (v_holds = 'gifts'
$new$,
       $old$     OR (NOT v_refunds
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 11,
       $new$     OR pg_catalog.num_nonnulls(p_posted_gift_ids, p_refunds, p_costs) <> 1
$new$,
       $old$     OR (v_refunds AND p_posted_gift_ids IS NOT NULL)
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 12,
       $new$           WHEN v_holds = 'gifts' THEN p_posted_gift_ids
           WHEN v_holds = 'costs' THEN private.accounting_cost_ids(p_costs)
$new$,
       $old$           WHEN NOT v_refunds THEN p_posted_gift_ids
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 13,
       $new$  v_intents := ARRAY[]::UUID[];
  v_holds := CASE WHEN p_costs IS NOT NULL THEN 'costs'
                  WHEN p_refunds IS NOT NULL THEN 'refunds' ELSE 'gifts' END;
$new$,
       $old$  v_intents := ARRAY[]::UUID[];
  v_refunds := p_refunds IS NOT NULL;
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 14,
       $new$  v_holds TEXT;
$new$,
       $old$  v_refunds BOOLEAN;
$old$),
      ('tenant_guard.create_accounting_release(uuid,uuid,uuid[],text,text,uuid,uuid,jsonb,jsonb)', 15,
       $new$p_refunds jsonb DEFAULT NULL::jsonb, p_costs jsonb DEFAULT NULL::jsonb)
$new$,
       $old$p_refunds jsonb DEFAULT NULL::jsonb)
$old$),
      ('private.accounting_report_gaps(tenant_guard.command_context,uuid,date)', 1,
       $new$    'fees_not_released', (
      SELECT pg_catalog.count(*)
        FROM private.accounting_costs_open(
          p_ctx.tenant_id, v_entity, v_opening, NULL, NULL) AS o
       WHERE o.kept_out IS NULL
         AND o.happened_on < v_before
    ),
    'activity_location', COALESCE((
$new$,
       $old$    'activity_location', COALESCE((
$old$),
      ('private.accounting_books_occurrences(uuid,uuid)', 1,
       $new$  ), later AS MATERIALIZED (
    -- What the processor kept of these before the opening is a cost of the books in Asym, or
    -- waits for them: the opening has neither the payment nor its fee.
    SELECT p.settlement_account_id::TEXT || '/' || p.component_id AS id
      FROM line AS l
     CROSS JOIN LATERAL private.accounting_payments_decided_later(
       p_tenant_id, p_legal_entity_id, l.first_day, l.time_zone, NULL) AS p
     WHERE l.kind = 'core_ledger'
  ), occurrence AS (
$new$,
       $old$  ), occurrence AS (
$old$),
      ('private.accounting_books_occurrences(uuid,uuid)', 2,
       $new$          OR (l.kind = 'core_ledger' AND CASE o.family
                WHEN 'processing_fee' THEN o.id IN (SELECT p.id FROM later AS p)
                ELSE o.follows_the_approval AND o.recorded_at >= l.starts_at END)
$new$,
       $old$          OR (l.kind = 'core_ledger' AND o.follows_the_approval AND o.recorded_at >= l.starts_at)
$old$),
      ('private.accounting_books_occurrences(uuid,uuid)', 3,
       $new$ SET plan_cache_mode TO 'force_custom_plan'
 SET jit TO 'off'
$new$,
       $old$ SET plan_cache_mode TO 'force_custom_plan'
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
DROP FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB, JSONB);
REVOKE ALL ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB)
  TO authenticated;
RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION public.create_accounting_release(p_tenant_id uuid, p_legal_entity_id uuid, p_posted_gift_ids uuid[], p_review_sha256 text, p_reason text, p_command_id uuid, p_correlation_id uuid, p_refunds jsonb DEFAULT NULL::jsonb)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT tenant_guard.create_accounting_release(
    p_tenant_id, p_legal_entity_id, p_posted_gift_ids, p_review_sha256, p_reason, p_command_id,
    p_correlation_id, p_refunds
  );
$function$;
REVOKE ALL ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB)
  TO authenticated;
COMMENT ON FUNCTION public.create_accounting_release(UUID, UUID, UUID[], TEXT, TEXT, UUID, UUID, JSONB) IS
  'Releases up to 100 gifts of one month, or up to 100 refunds and returns of one month, exactly as reviewed, and posts their entries. Either p_posted_gift_ids or p_refunds, never both (AL-1063, AL-1091).';

CREATE OR REPLACE FUNCTION private.settlement_processor_costs(p_account_id uuid, p_component_ids text[])
 RETURNS TABLE(legal_entity_id uuid, provider_account_id text, livemode boolean, component_id text, revision integer, evidence_sha256 text, provider_created_at timestamp with time zone, balance_type text, currency text, source_id text, source_kind text, payment_intent_id text, amount bigint, fee bigint, net bigint, fee_parts jsonb, class text, state text, cost_role text, cost_minor bigint, ordinary_fee_minor bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH account AS MATERIALIZED (
    SELECT a.id, a.legal_entity_id, a.provider_account_id, a.livemode,
           private.settlement_debit_ids(a.id) AS transfers
      FROM private.settlement_accounts AS a
     WHERE a.tenant_id = tenant_guard.current_tenant_id() AND a.id = p_account_id
  ), facts AS (
    SELECT a.legal_entity_id, a.provider_account_id, a.livemode, b.*,
           private.settlement_component_class(b.type, b.reporting_category) AS class,
           a.transfers ->> b.component_id AS transfer_claim
      FROM account AS a
      CROSS JOIN (SELECT DISTINCT i.id FROM pg_catalog.unnest(p_component_ids) AS i(id)) AS wanted
      CROSS JOIN LATERAL (
        SELECT c.*
          FROM private.settlement_components AS c
         WHERE c.settlement_account_id = a.id AND c.component_id = wanted.id
         ORDER BY (c.from_balance IS TRUE) DESC, c.revision DESC LIMIT 1
      ) AS b
  ), checked AS (
    SELECT f.*, parts.ordinary,
           CASE
             WHEN f.from_balance IS NOT TRUE THEN 'not_read'
             WHEN f.class IS NULL THEN 'unknown_kind'
             WHEN f.transfer_claim = 'pending' THEN 'transfer_conflict'
             WHEN f.class IN ('payout', 'payout_reversal') THEN
               CASE WHEN f.fee = 0 AND f.fee_parts = '[]'::JSONB THEN 'transfer'
                    ELSE 'transfer_conflict' END
             WHEN f.transfer_claim IS NOT NULL OR f.source_kind = 'payout' THEN 'transfer_conflict'
             WHEN f.class IN ('provider_fee', 'tax') AND f.fee <> 0 THEN 'two_costs'
             WHEN parts.unknown THEN 'unknown_part'
             WHEN parts.mixed THEN 'other_currency'
             WHEN parts.repeated THEN 'repeated_part'
             WHEN parts.mixed_signs THEN 'mixed_signs'
             WHEN parts.total <> f.fee THEN 'fee_differs'
             WHEN f.class IN ('provider_fee', 'tax') AND f.amount <> 0 THEN 'cost'
             WHEN f.fee = 0 THEN 'no_cost'
             ELSE 'cost'
           END AS state
      FROM facts AS f
      CROSS JOIN LATERAL (
        SELECT COALESCE(pg_catalog.sum((p.item ->> 'amount')::BIGINT), 0) AS total,
               pg_catalog.bool_or(p.item ->> 'currency' <> f.currency) AS mixed,
               pg_catalog.bool_or(p.item ->> 'type' NOT IN
                 ('stripe_fee', 'tax', 'application_fee', 'payment_method_passthrough_fee', 'withheld_tax')) AS unknown,
               pg_catalog.count(*) <> pg_catalog.count(DISTINCT p.item) AS repeated,
               pg_catalog.bool_or((p.item ->> 'amount')::BIGINT < 0)
                 AND pg_catalog.bool_or((p.item ->> 'amount')::BIGINT > 0) AS mixed_signs,
               COALESCE(pg_catalog.sum((p.item ->> 'amount')::BIGINT)
                 FILTER (WHERE p.item ->> 'type' = 'stripe_fee'), 0) AS ordinary
          FROM pg_catalog.jsonb_array_elements(f.fee_parts) AS p(item)
      ) AS parts
  )
  SELECT e.legal_entity_id, e.provider_account_id, e.livemode,
         e.component_id, e.revision, e.evidence_sha256, e.provider_created_at,
         e.balance_type, e.currency, e.source_id, e.source_kind, e.payment_intent_id,
         e.amount, e.fee, e.net, e.fee_parts, e.class, e.state,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class IN ('dispute', 'dispute_reversal') THEN 'dispute_fee' ELSE 'processor_fee' END END,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class IN ('provider_fee', 'tax') THEN -e.amount ELSE e.fee END END,
         CASE WHEN e.state = 'cost' THEN
           CASE WHEN e.class = 'charge' AND e.type IN ('charge', 'payment')
                 AND e.source_kind = 'charge' AND e.source_id IS NOT NULL
                 AND e.ordinary BETWEEN 1 AND e.fee
                THEN e.ordinary::BIGINT ELSE 0 END END
    FROM checked AS e
$function$;

CREATE OR REPLACE FUNCTION private.accounting_native_choices_problem(p_choices jsonb)
 RETURNS text
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN (pg_catalog.jsonb_typeof(p_choices) = 'object') IS NOT TRUE THEN 'choices_malformed'
    WHEN EXISTS (
      SELECT 1 FROM pg_catalog.jsonb_object_keys(p_choices) AS given(choice)
       WHERE NOT EXISTS (
         SELECT 1 FROM private.accounting_native_policy_choices() AS k
          WHERE k.choice = given.choice)
    ) THEN 'choice_unknown'
    WHEN EXISTS (
      SELECT 1 FROM private.accounting_native_policy_choices() AS k
       WHERE NOT pg_catalog.jsonb_exists(p_choices, k.choice)
    ) THEN 'choice_missing'
    WHEN EXISTS (
      SELECT 1 FROM private.accounting_native_policy_choices() AS k
       WHERE (CASE pg_catalog.jsonb_typeof(p_choices -> k.choice)
                WHEN 'string' THEN p_choices ->> k.choice = ANY (k.answers)
                WHEN 'number' THEN CASE k.takes
                  WHEN 'amount' THEN p_choices ->> k.choice ~ '^(0|[1-9][0-9]{0,13})$'
                  WHEN 'rate' THEN p_choices ->> k.choice ~ '^(0|[1-9][0-9]{0,3})$'
                END
              END) IS NOT TRUE
    ) THEN 'choice_answer_unknown'
  END;
$function$;

CREATE OR REPLACE FUNCTION private.accounting_policy_books_problem(p_tenant_id uuid, p_legal_entity_id uuid, p_source_family text, p_choices jsonb)
 RETURNS text
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  SELECT CASE
    WHEN p_source_family <> 'corrections'
      THEN private.native_policy_problem(p_tenant_id, p_legal_entity_id, p_choices)
    WHEN NOT private.native_policy_asked(p_tenant_id, p_legal_entity_id)
      THEN 'books_not_covered'
  END;
$function$;

DROP FUNCTION private.accounting_cost_totals(JSONB);
DROP FUNCTION private.native_cost_intent_holds(private.accounting_posting_intents);
DROP FUNCTION private.accounting_cost_release_complete(private.accounting_releases);
DROP FUNCTION private.accounting_cost_complete(private.accounting_posting_intents);
DROP FUNCTION private.accounting_effect_lines_shown(UUID, UUID);
DROP FUNCTION private.accounting_store_cost(UUID, UUID, BIGINT, TEXT, JSONB, UUID);
DROP FUNCTION private.accounting_cost_candidate(UUID, UUID, tenant_guard.command_context, DATE, UUID, UUID[], TEXT, TEXT);
DROP FUNCTION private.accounting_review_recorded(UUID, JSONB, JSONB);
DROP FUNCTION private.accounting_review_lines(JSONB);
DROP FUNCTION private.accounting_review_accounts(UUID, UUID, JSONB);
DROP FUNCTION private.accounting_month_decision(UUID, UUID, tenant_guard.command_context, BIGINT, DATE, DATE, TEXT, TEXT, TEXT);
DROP FUNCTION private.accounting_cost_first(UUID, UUID, TEXT, INTEGER);
DROP FUNCTION private.accounting_cost_content(JSONB);
DROP FUNCTION private.accounting_cost_ids(JSONB);
DROP FUNCTION private.accounting_cost_funds(UUID, UUID);
DROP FUNCTION private.accounting_cost_rule_carried(UUID, UUID, JSONB);
DROP FUNCTION private.accounting_cost_fund_usable(UUID, UUID, JSONB);
DROP FUNCTION private.accounting_cost_rule_ok(JSONB);
DROP FUNCTION private.accounting_costs_open(UUID, UUID, DATE, UUID[], UUID);
DROP FUNCTION private.accounting_payments_decided_later(UUID, UUID, DATE, TEXT, TEXT[]);
DROP FUNCTION private.settlement_costs_at(UUID, UUID, TEXT[], INTEGER[]);
DROP FUNCTION private.accounting_cost_fact_id(UUID, TEXT, INTEGER);

ALTER TABLE private.accounting_release_gifts
  DROP CONSTRAINT accounting_release_gifts_currency_fk,
  ALTER COLUMN posted_gift_id SET NOT NULL;
COMMENT ON COLUMN private.accounting_release_gifts.posted_gift_id IS NULL;

ALTER TABLE private.accounting_releases
  DROP CONSTRAINT accounting_releases_holds_check,
  ADD CONSTRAINT accounting_releases_holds_check
    CHECK (((holds = ANY (ARRAY['gifts'::text, 'refunds'::text])) AND (num_nonnulls(mapping_coverage_content, mapping_coverage_sha256) =
CASE holds
    WHEN 'gifts'::text THEN 2
    ELSE 0
END))),
  ALTER COLUMN mapping_version SET NOT NULL;
COMMENT ON COLUMN private.accounting_releases.holds IS
  'gifts, or refunds: refunds and their returns, never together with gifts. gift_count then counts the refunds and returns (AL-1091).';
COMMENT ON COLUMN private.accounting_releases.mapping_version IS NULL;

ALTER TABLE private.accounting_effect_lines
  DROP CONSTRAINT accounting_effect_lines_expense_check,
  DROP CONSTRAINT accounting_effect_lines_shape_check,
  ADD CONSTRAINT accounting_effect_lines_shape_check
    CHECK ((((num_nonnulls(debit_amount, credit_amount) = 1) AND (COALESCE(debit_amount, credit_amount) > 0) AND
CASE account_role
    WHEN 'processor_clearing'::text THEN (num_nonnulls(activity, purpose, donor_restriction, support_condition) = 0)
    WHEN 'conditional_gift_liability'::text THEN ((activity = 'contribution'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'conditional'::text))
    WHEN 'agent_gift_liability'::text THEN ((activity = 'held_for_others'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'not_applicable'::text))
    WHEN 'promise_receivable'::text THEN ((activity = 'contribution'::text) AND (purpose = 'gift'::text) AND (fund_id IS NOT NULL) AND (donor_restriction = 'not_applicable'::text) AND (support_condition = 'not_applicable'::text))
    ELSE ((account_role = ANY (ARRAY['contribution_income'::text, 'refund'::text])) AND (activity = 'contribution'::text) AND (fund_id IS NOT NULL) AND
    CASE purpose
        WHEN 'gift'::text THEN ((donor_restriction = ANY (ARRAY['with_donor_restrictions'::text, 'without_donor_restrictions'::text])) AND (support_condition = 'unconditional'::text))
        WHEN 'fee_cover'::text THEN ((donor_restriction = 'without_donor_restrictions'::text) AND (support_condition = 'not_applicable'::text))
        ELSE NULL::boolean
    END)
END) IS TRUE)),
  DROP COLUMN expense_function,
  DROP COLUMN activity_region;

ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_component_fk,
  DROP CONSTRAINT accounting_posting_intents_component_key,
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  DROP CONSTRAINT accounting_posting_intents_event_check,
  ADD CONSTRAINT accounting_posting_intents_event_check
    CHECK ((source_event = ANY (ARRAY['gift_posted'::text, 'refund'::text, 'refund_returned'::text]))),
  ADD CONSTRAINT accounting_posting_intents_fact_check
    CHECK (
CASE source_event
    WHEN 'gift_posted'::text THEN (num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0)
    WHEN 'refund'::text THEN ((source_fact_id IS NOT NULL) AND (returns_intent_id IS NULL))
    ELSE (num_nulls(source_fact_id, returns_intent_id) = 0)
END),
  DROP COLUMN settlement_account_id,
  DROP COLUMN component_id,
  ALTER COLUMN posted_gift_id SET NOT NULL;
COMMENT ON COLUMN private.accounting_posting_intents.source_fact_id IS
  'Which refund, or return of a refund, this intent books: private.accounting_refund_fact_id of the gift, the provider''s refund and the kind of entry in Giving. NULL for a gift, which its posted_gift_id names (AL-1091).';

NOTIFY pgrst, 'reload schema';
COMMIT;
