-- Rollback of 20270357366892_al3702_payouts_by_balance.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It refuses
-- while an admitted gift or an entry exists. From the functions that the migration changed in
-- named places it takes only the lines that the migration added, and stops when it doesn't find
-- them. The two readers get their older form back, without the movements that a caller names.
BEGIN;
SET LOCAL lock_timeout = '5s';

DO $$
BEGIN
  IF pg_catalog.pg_get_functiondef(
       'private.settlement_costs_at(uuid,uuid,text[],integer[])'::REGPROCEDURE)
       LIKE '%on the movement of the payout%' THEN
    RAISE EXCEPTION 'al3702: roll back 20270357366893 first' USING ERRCODE = '55000';
  END IF;
END;
$$;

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
      ('private.accounting_opening_rest(uuid,uuid,bigint,text,uuid)', 1,
       $new$    SELECT (o.share ->> 'fund_id')::UUID AS fund_id, (o.share ->> 'amount')::BIGINT AS amount
      FROM taker AS t
     CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
       private.accounting_payout_from_the_opening(t.intent)) AS o(share)
$new$,
       $old$    -- What a step moved on, less what of it other entries had brought.
    SELECT l.fund_id, COALESCE(l.debit_amount, -l.credit_amount) AS amount
      FROM taker AS t
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id AND l.posting_intent_id = t.id AND l.ordinal % 2 = 1
    UNION ALL
    SELECT l.fund_id, COALESCE(l.credit_amount, -l.debit_amount)
      FROM taker AS t
      JOIN private.accounting_payout_sources AS s
        ON s.tenant_id = p_tenant_id AND s.payout_intent_id = t.id
      JOIN private.accounting_effect_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.posting_intent_id = s.posting_intent_id
       AND l.account_role = 'processor_clearing'
$old$),
      ('private.accounting_opening_rest(uuid,uuid,bigint,text,uuid)', 2,
       $new$    SELECT i AS intent
      FROM private.accounting_posting_intents AS i$new$,
       $old$    SELECT i.id
      FROM private.accounting_posting_intents AS i$old$),
      ('private.accounting_payout_content(jsonb)', 1,
       $new$        'from_the_opening', p_facts -> 'from_the_opening',
        'balance', p_facts -> 'balance')),
$new$,
       $old$        'from_the_opening', p_facts -> 'from_the_opening')),
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 1,
       $new$        'sources', v_sources,
        'by_balance', v_by_balance,
        'after_payout_id', v_after_payout_id,
        'counted', v_counted,
        'intent', v_text.intent,$new$,
       $old$        'sources', v_sources,
        'intent', v_text.intent,$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 2,
       $new$      IF v_by_balance THEN
        v_lasts := v_lasts || pg_catalog.jsonb_build_object(
          v_step.settlement_account_id::TEXT, pg_catalog.jsonb_build_object(
            'payout_id', v_step.payout_id,
            'everything', v_balance.everything,
            'held', v_held,
            'deferred', v_balance.deferred,
            -- Those that took money that was still to come, so that none of it counts again.
            'took_all', COALESCE(
                v_lasts #> ARRAY[v_step.settlement_account_id::TEXT, 'took_all'], '[]'::JSONB)
              || CASE WHEN v_balance.everything THEN pg_catalog.to_jsonb(v_step.payout_id)
                   ELSE '[]'::JSONB END,
            'counted', COALESCE(
                v_lasts #> ARRAY[v_step.settlement_account_id::TEXT, 'counted'], '[]'::JSONB)
              || COALESCE((
                SELECT pg_catalog.jsonb_agg(c.fact -> 'fact_id')
                  FROM pg_catalog.jsonb_array_elements(v_counted) AS c(fact)), '[]'::JSONB)));
      ELSIF v_step.event = 'payout_left' AND v_opening_amount IS NOT NULL THEN
        v_used := v_used || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_part);
      END IF;

      IF v_step.event = 'payout_returned' THEN
        v_lefts := v_lefts || pg_catalog.jsonb_build_object(v_step.fact_id::TEXT, v_shares);
      END IF;

      IF v_step.event = 'payout_left' THEN
        v_lefts :=$new$,
       $old$      IF v_step.event = 'payout_left' THEN
        v_lefts :=$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 3,
       $new$      'from_the_opening', v_opening_amount,
      'by_balance', CASE WHEN v_by_balance THEN pg_catalog.jsonb_build_object(
        'held', CASE WHEN v_held IS NOT NULL THEN private.accounting_shares_total(v_held) END,
        'rule', v_balance_facts -> 'rule') END,
      'reverses_payout_id',$new$,
       $old$      'from_the_opening', v_opening_amount,
      'reverses_payout_id',$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 4,
       $new$      'from_the_opening', v_opening_amount,
      'balance', v_balance_facts,
      'bank', v_bank_facts,
$new$,
       $old$      'from_the_opening', v_opening_amount,
      'bank', v_bank_facts,
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 5,
       $new$    SELECT g.*, p.automatic, p.method, p.amount, p.status,$new$,
       $old$    SELECT g.*, p.amount, p.status,$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 6,
       $new$        v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
      END IF;
    END IF;

    IF v_by_balance AND v_reason IS NULL THEN
      v_held := v_shares;
      SELECT * INTO v_split
        FROM private.accounting_balance_shares(
          v_held, v_step.amount, v_step.automatic AND v_step.method = 'standard');
      v_shares := COALESCE(v_split.shares, '[]'::JSONB);
      v_reason := CASE WHEN v_split.rule IS NULL THEN 'balance_differs' END;
      v_balance_facts := pg_catalog.jsonb_build_object(
        'after', CASE WHEN v_after_payout_id IS NOT NULL THEN
          private.accounting_payout_fact_id(
            v_step.settlement_account_id, v_after_payout_id, 'payout_left') END,
        'movements', v_balance.movement_count,
        'facts', pg_catalog.jsonb_array_length(v_counted),
        'sha256', private.accounting_payout_counted_sha256(v_counted),
        'held', v_held,
        'opening', CASE WHEN v_opening_amount IS NOT NULL THEN v_part END,
        'everything', v_balance.everything,
        'rule', v_split.rule) || CASE WHEN v_balance.deferred <> '[]'::JSONB
          THEN pg_catalog.jsonb_build_object('deferred', v_balance.deferred) ELSE '{}'::JSONB END;
    END IF;
$new$,
       $old$        v_shares := private.accounting_shares_joined(v_shares, v_part, 1);
      END IF;
    END IF;
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 7,
       $new$        IF private.accounting_payout_goes_by_balance(
             v_step.settlement_account_id, v_step.payout_id, v_exact.state,
             v_exact.snapshot_revision) THEN
          -- Its list can't say whose money it is, so it is shared by what each Fund had at the
          -- processor.
          SELECT * INTO v_balance
            FROM private.accounting_payout_balance(
              p_tenant_id, p_legal_entity_id, v_step.settlement_account_id, v_step.payout_id,
              opening_date, NULL,
              v_lefts || pg_catalog.jsonb_build_object('from_the_opening', v_used),
              v_lasts -> v_step.settlement_account_id::TEXT);
          v_by_balance := TRUE;
          v_after_payout_id := v_balance.after_payout_id;
          v_reason := v_balance.reason;
          v_waits := v_balance.waits;
          v_shares := v_balance.held;
          v_counted := v_balance.counted;
          v_opening_role := v_from_role;
          v_opening_amount := v_balance.opening;
        ELSIF v_exact.state <> 'exact' THEN
$new$,
       $old$        IF v_exact.state <> 'exact' THEN
$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 8,
       $new$    v_opening_amount := NULL;
    v_by_balance := FALSE;
    v_after_payout_id := NULL;
    v_held := NULL;
    v_balance_facts := NULL;
    v_counted := '[]';
    v_date$new$,
       $old$    v_opening_amount := NULL;
    v_date$old$),
      ('private.accounting_payout_candidate(uuid,uuid,tenant_guard.command_context,date,uuid,uuid[],text,text)', 9,
       $new$  v_detail RECORD;
  v_balance RECORD;
  v_by_balance BOOLEAN;
  v_after_payout_id TEXT;
  v_held JSONB;
  v_split RECORD;
  v_balance_facts JSONB;
  v_counted JSONB;
  v_lasts JSONB := '{}';
  v_used JSONB := '{}';
$new$,
       $old$  v_detail RECORD;
$old$),
      ('private.accounting_store_payout(uuid,uuid,bigint,text,jsonb,uuid)', 1,
       $new$      posting_intent_id UUID, component_id TEXT);

  IF (p_step ->> 'by_balance')::BOOLEAN THEN
    INSERT INTO private.accounting_payout_balances (
      tenant_id, payout_intent_id, settlement_account_id, after_intent_id
    )
    VALUES (
      p_tenant_id, v_stored.id, v_stored.settlement_account_id,
      private.accounting_payout_first_step(
        p_tenant_id, v_stored.settlement_account_id, p_step ->> 'after_payout_id'));

    -- Another payout that the same release booked has its ID only by now.
    INSERT INTO private.accounting_payout_counted (
      tenant_id, payout_intent_id, posting_intent_id, component_id
    )
    SELECT p_tenant_id, v_stored.id, COALESCE(c.posting_intent_id, (
             SELECT i.id FROM private.accounting_posting_intents AS i
              WHERE i.tenant_id = p_tenant_id
                AND i.settlement_account_id = v_stored.settlement_account_id
                AND i.payout_id IS NOT NULL
                AND i.source_fact_id = c.fact_id)), c.component_id
      FROM pg_catalog.jsonb_to_recordset(p_step -> 'counted') AS c(
        posting_intent_id UUID, fact_id UUID, component_id TEXT);
  END IF;

  RETURN$new$,
       $old$      posting_intent_id UUID, component_id TEXT);

  RETURN$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 1,
       $new$      'from_the_opening', v_opening_amount,
      'balance', v_balance_facts,
      'bank', v_bank_facts,
$new$,
       $old$      'from_the_opening', v_opening_amount,
      'bank', v_bank_facts,
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 2,
       $new$    v_step_holds := v_step_holds AND v_part IS NOT NULL;
  END IF;

  IF v_by_balance THEN
    SELECT * INTO v_split
      FROM private.accounting_balance_shares(
        v_shares, v_payout.amount, v_payout.automatic AND v_payout.method = 'standard');
    v_balance_facts := pg_catalog.jsonb_build_object(
      'after', CASE WHEN v_balance.after_payout_id IS NOT NULL THEN
        private.accounting_payout_fact_id(
          (p_intent).settlement_account_id, v_balance.after_payout_id, 'payout_left') END,
      'movements', v_balance.movement_count,
      'facts', pg_catalog.jsonb_array_length(v_balance.counted),
      'sha256', private.accounting_payout_counted_sha256(v_balance.counted),
      'held', v_shares,
      'opening', CASE WHEN v_opening_amount IS NOT NULL THEN v_part END,
      'everything', v_balance.everything,
      'rule', v_split.rule) || CASE WHEN v_balance.deferred <> '[]'::JSONB
          THEN pg_catalog.jsonb_build_object('deferred', v_balance.deferred) ELSE '{}'::JSONB END;
    v_shares := COALESCE(v_split.shares, '[]'::JSONB);
  END IF;
$new$,
       $old$    v_step_holds := v_step_holds AND v_part IS NOT NULL;
  END IF;
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 3,
       $new$      v_step_holds := v_step_holds AND v_follows.id IS NOT NULL;
    ELSIF (p_intent).snapshot_revision IS NULL THEN
      PERFORM pg_catalog.set_config(
        'app.current_tenant_id', (p_intent).tenant_id::TEXT, TRUE);
      SELECT * INTO v_balance
        FROM private.accounting_payout_balance(
          (p_intent).tenant_id, (p_intent).legal_entity_id, (p_intent).settlement_account_id,
          (p_intent).payout_id, v_books.opening_date, (p_intent).id, '{}', NULL);
      PERFORM pg_catalog.set_config('app.current_tenant_id', v_entered, TRUE);
      v_by_balance := TRUE;
      v_shares := v_balance.held;
      v_opening_role := v_from_role;
      v_opening_amount := v_balance.opening;
      v_step_holds := v_step_holds
        AND v_balance.reason IS NULL
        AND (
          SELECT private.accounting_payout_goes_by_balance(
                   (p_intent).settlement_account_id, (p_intent).payout_id, s.state,
                   s.snapshot_revision)
            FROM private.settlement_exact_snapshot(
                   (p_intent).settlement_account_id, (p_intent).payout_id) AS s)
        AND EXISTS (
          SELECT 1 FROM private.accounting_payout_balances AS b
           WHERE b.tenant_id = (p_intent).tenant_id
             AND b.payout_intent_id = (p_intent).id
             AND b.settlement_account_id = (p_intent).settlement_account_id)
        AND v_balance.counted = (
          SELECT COALESCE(pg_catalog.jsonb_agg(
                   pg_catalog.jsonb_build_object(
                     'component_id', c.component_id,
                     'fact_id', COALESCE(i.source_fact_id, i.posted_gift_id),
                     'posting_intent_id', c.posting_intent_id)
                   ORDER BY COALESCE(i.source_fact_id, i.posted_gift_id)), '[]'::JSONB)
            FROM private.accounting_payout_counted AS c
            JOIN private.accounting_posting_intents AS i
              ON i.tenant_id = c.tenant_id AND i.id = c.posting_intent_id
           WHERE c.tenant_id = (p_intent).tenant_id
             AND c.payout_intent_id = (p_intent).id);
    ELSE
$new$,
       $old$      v_step_holds := v_step_holds AND v_follows.id IS NOT NULL;
    ELSE
$old$),
      ('private.accounting_payout_complete(private.accounting_posting_intents)', 4,
       $new$  v_detail RECORD;
  v_balance RECORD;
  v_by_balance BOOLEAN := FALSE;
  v_split RECORD;
  v_balance_facts JSONB;
$new$,
       $old$  v_detail RECORD;
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 1,
       $new$                        SELECT pg_catalog.jsonb_build_object('state', CASE
                                 WHEN private.accounting_payout_goes_by_balance(
                                        s.account_id, s.id, o.state, o.snapshot_revision)
                                   THEN 'not_attributable' ELSE o.state END)
$new$,
       $old$                        SELECT pg_catalog.jsonb_build_object('state', o.state)
$old$),
      ('private.close_payouts(uuid,uuid,bigint,date)', 2,
       $new$                SELECT CASE WHEN s.state = 'differs'
                         AND NOT private.accounting_payout_goes_by_balance(
                               p.account_id, p.id, s.state, s.snapshot_revision)
                         THEN p.amount - p.listed END
$new$,
       $old$                SELECT CASE WHEN s.state = 'differs' THEN p.amount - p.listed END
$old$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 1,
       $new$           AND private.accounting_payout_balance_holds(
                 p_intent, p.amount, p.automatic AND p.method = 'standard')
           AND ((p_intent).payout_intent_id IS NULL
$new$,
       $old$           AND ((p_intent).payout_intent_id IS NULL
$old$),
      ('private.native_payout_intent_holds(private.accounting_posting_intents)', 2,
       $new$             (p_intent).tenant_id, (p_intent).payout_intent_id)) AS s(share)
    UNION ALL
    -- Of a payout that was shared from a balance, its text says what the opening held.
    SELECT l.fund_id, l.amount
      FROM line AS l
     WHERE l.ordinal % 2 = 1 AND private.accounting_payout_balance_text(p_intent) IS NOT NULL
    UNION ALL
    SELECT (o.share ->> 'fund_id')::UUID, -(o.share ->> 'amount')::BIGINT
      FROM pg_catalog.jsonb_array_elements(
             private.accounting_payout_balance_text(p_intent) -> 'opening') AS o(share)
$new$,
       $old$             (p_intent).tenant_id, (p_intent).payout_intent_id)) AS s(share)
$old$),
      ('private.native_book_guards()', 1,
       $new$    ('accounting_payout_sources', 'unique_key', 'accounting_payout_sources_pkey', NULL),
    ('accounting_payout_balances', 'trigger', 'accounting_payout_balances_closed', 'accounting_payout_balance_closed'),
    ('accounting_payout_balances', 'trigger', 'accounting_payout_balances_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_balances', 'trigger', 'accounting_payout_balances_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_balances', 'foreign_key', 'accounting_payout_balances_account_fk', NULL),
    ('accounting_payout_balances', 'foreign_key', 'accounting_payout_balances_after_fk', NULL),
    ('accounting_payout_balances', 'foreign_key', 'accounting_payout_balances_payout_fk', NULL),
    ('accounting_payout_balances', 'foreign_key', 'accounting_payout_balances_tenant_id_fkey', NULL),
    ('accounting_payout_balances', 'unique_key', 'accounting_payout_balances_account_key', NULL),
    ('accounting_payout_balances', 'unique_key', 'accounting_payout_balances_after_key', NULL),
    ('accounting_payout_balances', 'unique_key', 'accounting_payout_balances_pkey', NULL),
    ('accounting_payout_counted', 'trigger', 'accounting_payout_counted_closed', 'accounting_payout_counted_closed'),
    ('accounting_payout_counted', 'trigger', 'accounting_payout_counted_no_mutate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_counted', 'trigger', 'accounting_payout_counted_no_truncate', 'refuse_posted_fact_mutation'),
    ('accounting_payout_counted', 'foreign_key', 'accounting_payout_counted_intent_fk', NULL),
    ('accounting_payout_counted', 'foreign_key', 'accounting_payout_counted_payout_fk', NULL),
    ('accounting_payout_counted', 'foreign_key', 'accounting_payout_counted_tenant_id_fkey', NULL),
    ('accounting_payout_counted', 'unique_key', 'accounting_payout_counted_pkey', NULL),
$new$,
       $old$    ('accounting_payout_sources', 'unique_key', 'accounting_payout_sources_pkey', NULL),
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

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

DROP FUNCTION private.accounting_payout_balance_holds(private.accounting_posting_intents,bigint,boolean);
DROP FUNCTION private.accounting_payout_balance(uuid,uuid,uuid,text,date,uuid,jsonb,jsonb);
DROP FUNCTION private.accounting_payout_window(uuid,uuid,date,private.settlement_components,boolean,private.settlement_components,boolean,uuid[],uuid[],jsonb,jsonb);
DROP FUNCTION private.accounting_payout_from_the_opening(private.accounting_posting_intents);
DROP FUNCTION private.accounting_payout_balance_text(private.accounting_posting_intents);
DROP FUNCTION private.accounting_payout_counted_sha256(jsonb);
DROP FUNCTION private.accounting_balance_shares(jsonb,bigint,boolean);
DROP FUNCTION private.accounting_payout_goes_by_balance(uuid,text,text,integer);
DROP TABLE private.accounting_payout_counted;
DROP TABLE private.accounting_payout_balances;
DROP FUNCTION private.accounting_payout_counted_closed();
DROP FUNCTION private.accounting_payout_balance_closed();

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
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer,text[])', 1,
       $new$ SET search_path TO ''
 SET jit TO 'off'
$new$,
       $old$ SET search_path TO ''
$old$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer,text[])', 2,
       $new$               WHEN p_component_ids IS NULL AND EXISTS (
                 SELECT 1 FROM private.settlement_snapshot_members AS other$new$,
       $old$               WHEN EXISTS (
                 SELECT 1 FROM private.settlement_snapshot_members AS other$old$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer,text[])', 3,
       $new$              private.settlement_component_class(b.type, b.reporting_category) IS DISTINCT FROM 'payout')
      UNION ALL
      -- The movements that the caller names, as the account's own balance has them now.
      SELECT c.component_id, c.provider_created_at, c.type, c.reporting_category, c.currency,
             c.amount, c.fee, c.net, c.source_id, c.source_kind,
             -- The balance has no second amount to compare. Keep transfer claims and
             -- list-only rows out of gift attribution even if they look like charges.
             (v_debit_ids ? c.component_id OR c.from_balance IS NOT TRUE
               OR c.source_kind IS NOT DISTINCT FROM 'payout') AS declared_return,
             FALSE AS money_differs, c.payment_intent_id,
             a.legal_entity_id, a.provider_account_id, a.livemode, TRUE
        FROM private.settlement_accounts AS a
        CROSS JOIN pg_catalog.unnest(p_component_ids) AS i(id)
        CROSS JOIN LATERAL (
          SELECT k.* FROM private.settlement_components AS k
           WHERE k.settlement_account_id = a.id AND k.component_id = i.id
           ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
           LIMIT 1
        ) AS c
       WHERE a.tenant_id = p_tenant_id AND a.id = p_account_id
    ), kind$new$,
       $old$              private.settlement_component_class(b.type, b.reporting_category) IS DISTINCT FROM 'payout')
    ), kind$old$),
      ('private.settlement_payout_composition(uuid,uuid,text,integer,text,integer,text[])', 4,
       $new$p_limit integer, p_component_ids text[] DEFAULT NULL::text[])
$new$,
       $old$p_limit integer)
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 1,
       $new$ SET search_path TO ''
 SET jit TO 'off'
$new$,
       $old$ SET search_path TO ''
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 2,
       $new$              OR NOT n.crosses)) IS TRUE
             OR (NOT t.before AND t.class IN (SELECT e.class FROM evened AS e)) AS passes,
$new$,
       $old$              OR NOT n.crosses)) IS TRUE AS passes,
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 3,
       $new$  ), evened AS MATERIALIZED (
    -- What the processor lent for a payout, or kept back, and has settled again.
    SELECT t.class
      FROM told AS t
     WHERE t.class IN ('advance', 'minimum_balance', 'reserve') AND NOT t.before
     GROUP BY t.class
    HAVING pg_catalog.sum(t.net) = 0
  ), member AS MATERIALIZED (
$new$,
       $old$  ), member AS MATERIALIZED (
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 4,
       $new$           pg_catalog.bool_or(p_component_ids IS NULL AND EXISTS (
             SELECT 1 FROM private.accounting_payout_sources AS s$new$,
       $old$           pg_catalog.bool_or(EXISTS (
             SELECT 1 FROM private.accounting_payout_sources AS s$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 5,
       $new$          AND k.component_id = t.transaction_id
          AND (p_component_ids IS NOT NULL OR k.revision = m.component_revision)
        ORDER BY (k.from_balance IS TRUE) DESC, k.revision DESC
        LIMIT 1
$new$,
       $old$          AND k.component_id = m.component_id
          AND k.revision = m.component_revision
       OFFSET 0
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 6,
       $new$      LEFT JOIN private.settlement_snapshot_members AS m
$new$,
       $old$      JOIN private.settlement_snapshot_members AS m
$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 7,
       $new$p_snapshot_revision, NULL, 1000000,
             p_component_ids)$new$,
       $old$p_snapshot_revision, NULL, 1000000)$old$),
      ('private.accounting_payout_members(uuid,uuid,uuid,text,integer,date,uuid,text[])', 8,
       $new$p_own_intent_id uuid, p_component_ids text[] DEFAULT NULL::text[])
$new$,
       $old$p_own_intent_id uuid)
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

    EXECUTE v_definition;
  END LOOP;
END;
$patch$;

DROP FUNCTION private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER, TEXT[]);
REVOKE ALL ON FUNCTION private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.settlement_payout_composition(UUID, UUID, TEXT, INTEGER, TEXT, INTEGER)
  TO tenant_guard;
DROP FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID, TEXT[]);
REVOKE ALL ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID)
  TO tenant_guard;
COMMENT ON FUNCTION private.accounting_payout_members(UUID, UUID, UUID, TEXT, INTEGER, DATE, UUID) IS
  'Each movement of a payout''s kept list with the booked gift, refund, steps of a dispute, cost or returned payout that it is, or the reason why the books can''t let it go yet. from_the_opening: no entry holds it, because the opening balances do. p_own_intent_id is the payout''s own intent once it is stored (AL-3702).';

ALTER TABLE private.accounting_posting_intents
  DROP CONSTRAINT accounting_posting_intents_fact_check,
  ADD CONSTRAINT accounting_posting_intents_fact_check
    CHECK ((((gift_dispute_id IS NOT NULL) = (source_event = ANY (ARRAY['dispute_opened'::text, 'dispute_won'::text, 'dispute_called_off'::text, 'dispute_lost'::text, 'dispute_lost_more'::text, 'dispute_won_after_loss'::text]))) AND
CASE
    WHEN (source_event = ANY (ARRAY['payout_left'::text, 'payout_arrived'::text, 'payout_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, payout_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id, component_id) = 0) AND
    CASE source_event
        WHEN 'payout_left'::text THEN ((num_nonnulls(snapshot_revision, payout_intent_id) = 1) AND ((opening_amount IS NULL) OR (snapshot_revision IS NOT NULL)))
        ELSE ((snapshot_revision IS NULL) AND (num_nonnulls(payout_intent_id, opening_amount) = 1))
    END)
    ELSE ((num_nonnulls(payout_id, snapshot_revision, payout_intent_id, opening_amount) = 0) AND
    CASE
        WHEN (source_event = ANY (ARRAY['processor_cost'::text, 'processor_cost_returned'::text])) THEN ((num_nulls(source_fact_id, settlement_account_id, component_id) = 0) AND (num_nonnulls(posted_gift_id, gift_intent_id, returns_intent_id) = 0))
        ELSE ((posted_gift_id IS NOT NULL) AND (num_nonnulls(settlement_account_id, component_id) = 0) AND
        CASE
            WHEN (source_event = 'gift_posted'::text) THEN (num_nonnulls(source_fact_id, gift_intent_id, returns_intent_id) = 0)
            WHEN (source_event = ANY (ARRAY['refund'::text, 'dispute_opened'::text, 'dispute_lost'::text, 'dispute_lost_more'::text])) THEN ((source_fact_id IS NOT NULL) AND (returns_intent_id IS NULL))
            ELSE (num_nulls(source_fact_id, returns_intent_id) = 0)
        END)
    END)
END));

COMMENT ON COLUMN private.accounting_posting_intents.snapshot_revision IS
  'The list of the payout''s movements that the shares by Fund were worked out from. Only for a payout that left and is no reversal of another (AL-3702).';

COMMIT;
