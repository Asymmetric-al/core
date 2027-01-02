-- Rollback of 20270357366939_al3702_gift_terms_and_kinds.sql. Operator use only; the migration
-- runner never applies it. Run it only while that migration is the newest applied. It refuses
-- while a line that staff placed has a decision of its own, because no function would find it
-- again, and while the books hold a gift that isn't tax-deductible, because the older rules
-- call its release wrong. The functions get their older text back in the named places.
BEGIN;
SET LOCAL lock_timeout = '5s';

LOCK TABLE private.accounting_terms_decisions, private.accounting_posting_intents
  IN ACCESS EXCLUSIVE MODE;
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM private.accounting_terms_decisions AS d
     WHERE d.terms_key ~ '^(missionary:)?line:'
  ) THEN
    RAISE EXCEPTION 'a gift line that staff placed has a decision of its own; repair forward instead'
      USING ERRCODE = '23514';
  ELSIF EXISTS (
    SELECT 1 FROM private.accounting_posting_intents AS i
     WHERE i.source_event = 'gift_posted'
       AND i.intent_content::JSONB
             @> '{"eligibility": {"lines": [{"deductibility_policy": "non_deductible"}]}}'
  ) THEN
    RAISE EXCEPTION 'the books hold a gift that isn''t tax-deductible; repair forward instead'
      USING ERRCODE = '23514';
  END IF;
END;
$$;

DROP FUNCTION public.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE);
DROP FUNCTION public.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER);
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.decide_accounting_placed_gifts(
  UUID, UUID, UUID, JSONB, TEXT, TEXT, TEXT, TEXT, UUID, UUID, TEXT, DATE);
DROP FUNCTION tenant_guard.read_accounting_placed_gifts(UUID, UUID, UUID, BOOLEAN, INTEGER);
RESET ROLE;
DROP FUNCTION private.accounting_placed_gifts(UUID, UUID, DATE, UUID, BOOLEAN, INTEGER);
DROP FUNCTION private.accounting_gift_names_a_worker(UUID, UUID);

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
      ('private.accounting_gift_content(jsonb,jsonb)', 1,
       $new$l.line ->> 'deductibility_policy' IN ('fully_deductible', 'non_deductible')$new$,
       $old$l.line ->> 'deductibility_policy' = 'fully_deductible'$old$),
      ('private.accounting_gift_content(jsonb,jsonb)', 2,
       $new$l.line ->> 'terms_key' ~ (
                     '^(missionary:)?(no_words_saved|[0-9a-f]{64}|line:'
                     || (l.line ->> 'posted_gift_line_id') || ')$')$new$,
       $old$l.line ->> 'terms_key' ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'$old$),
      ('private.accounting_gift_kind(uuid,uuid)', 1,
       $new$  v_receipt public.gift_receipt_facts;
  v_said RECORD;
$new$,
       $old$  v_receipt RECORD;
$old$),
      ('private.accounting_gift_kind(uuid,uuid)', 2,
       $new$  SELECT r.*
    INTO v_receipt
$new$,
       $old$  SELECT r.facts_version, r.lines_snapshot
    INTO v_receipt
$old$),
      ('private.accounting_gift_kind(uuid,uuid)', 3,
       $new$  -- A gift without a receipt gets the answers that its receipt would have.
  IF v_receipt.id IS NULL THEN
    v_receipt.tenant_id := p_tenant_id;
    v_receipt.posted_gift_id := p_posted_gift_id;
    v_receipt.legal_entity_id := v_gift.legal_entity_id;
    v_receipt.lines_snapshot := private.receipt_fact_lines(p_tenant_id, v_gift.staged_gift_id);
  END IF;

  SELECT pg_catalog.bool_and(i.deductibility_policy IS NOT NULL) FILTER (WHERE NOT i.is_fee_cover)
           AS is_answered,
         pg_catalog.bool_or(i.deductibility_policy = 'has_goods_services') AS got_something,
         pg_catalog.count(i.deductibility_policy) > 0
           AND pg_catalog.sum(i.amount) <> (
             SELECT pg_catalog.sum(a.amount)
               FROM public.staged_gift_allocations AS a
              WHERE a.tenant_id = p_tenant_id
                AND a.staged_gift_id = v_gift.staged_gift_id) AS is_other_amount
    INTO v_said
    FROM public.donation_intake_lines AS i
   WHERE i.tenant_id = p_tenant_id
     AND i.donation_id = v_gift.donation_id;

  WITH receipt AS MATERIALIZED (
    SELECT x.line ->> 'line_number' AS line_number, x.line -> 'deductibility' AS answer
      FROM pg_catalog.jsonb_array_elements(private.answered_receipt_lines(v_receipt, true)) AS x(line)
  ), found AS (
    SELECT l.id, l.is_fee_cover, r.answer ->> 'source' AS source,
           CASE WHEN r.answer -> 'is_confirmed' = 'true'::JSONB
                THEN r.answer #>> '{answer,deductibility_policy}' END AS policy,
           CASE WHEN n.answer -> 'is_confirmed' = 'true'::JSONB
                THEN n.answer #>> '{answer,deductibility_policy}' END AS current_policy
      FROM public.posted_gift_lines AS l
      LEFT JOIN receipt AS r
        ON r.line_number = l.line_number::TEXT
$new$,
       $old$  WITH staff AS MATERIALIZED (
    SELECT a.line_number, a.answer ->> 'deductibility_policy' AS policy, a.is_confirmed
      FROM private.gift_line_answers(p_tenant_id, v_gift.staged_gift_id, v_gift.donation_id) AS a
  ), found AS (
    SELECT l.id, l.is_fee_cover,
           s.policy IS NOT NULL OR s.is_confirmed IS FALSE AS by_staff,
           CASE WHEN s.is_confirmed THEN s.policy END AS staff_policy,
           CASE WHEN f.answer -> 'is_confirmed' = 'true'::JSONB
                THEN f.answer #>> '{answer,deductibility_policy}' END AS frozen_policy,
           CASE WHEN n.answer -> 'is_confirmed' = 'true'::JSONB
                THEN n.answer #>> '{answer,deductibility_policy}' END AS current_policy,
           n.answer ->> 'source' AS current_source
      FROM public.posted_gift_lines AS l
      LEFT JOIN staff AS s
        ON s.line_number = l.line_number
      LEFT JOIN LATERAL (
        SELECT r.line -> 'deductibility' AS answer
          FROM pg_catalog.jsonb_array_elements(v_receipt.lines_snapshot) AS r(line)
         WHERE r.line ->> 'line_number' = l.line_number::TEXT
      ) AS f ON true
$old$),
      ('private.accounting_gift_kind(uuid,uuid)', 4,
       $new$             WHEN d.is_fee_cover THEN 'not_applicable'
             WHEN d.source = 'line' OR v_said.is_answered THEN d.policy
             -- Until staff answer for this gift, it waits when its Fund or a default says
             -- something else today than its receipt.
             WHEN 'has_goods_services' IN (d.policy, d.current_policy) THEN 'has_goods_services'
             WHEN d.policy = d.current_policy THEN d.policy
           END AS policy,
           CASE
             WHEN d.is_fee_cover THEN 'fee_cover'
             WHEN d.policy IS NOT NULL THEN d.source
           END AS source
      FROM found AS d
  )
  SELECT pg_catalog.array_agg(DISTINCT d.policy) FILTER (WHERE d.policy IS NOT NULL)
           -- Staff may have put the money where no line of the receipt can carry this answer.
           || CASE WHEN v_said.got_something THEN ARRAY['has_goods_services'] END,
         pg_catalog.bool_and(
             (d.policy IN ('fully_deductible', 'non_deductible', 'not_applicable')) IS TRUE)
           AND v_said.is_other_amount IS NOT TRUE
           -- The books never go before a receipt that waits for an answer.
           AND v_receipt.disclosure IS DISTINCT FROM 'waiting',
$new$,
       $old$             WHEN d.is_fee_cover THEN 'not_applicable'
             WHEN d.by_staff THEN d.staff_policy
             WHEN 'in_kind' IN (d.frozen_policy, d.current_policy) THEN 'in_kind'
             WHEN 'has_goods_services' IN (d.frozen_policy, d.current_policy) THEN 'has_goods_services'
             WHEN d.frozen_policy <> d.current_policy THEN NULL
             ELSE d.current_policy
           END AS policy,
           CASE
             WHEN d.is_fee_cover THEN 'fee_cover'
             WHEN d.by_staff THEN 'line'
             WHEN d.current_policy IS NOT NULL THEN d.current_source
           END AS source
      FROM found AS d
  )
  SELECT pg_catalog.array_agg(DISTINCT d.policy) FILTER (WHERE d.policy IS NOT NULL),
         pg_catalog.bool_and((d.policy IN ('fully_deductible', 'not_applicable')) IS TRUE)
           AND NOT EXISTS (SELECT 1 FROM staff AS s WHERE s.line_number IS NULL),
$old$),
      ('private.accounting_gift_kind(uuid,uuid)', 5,
       $new$ELSE (l.purpose_snapshot #>> '{allocation,state}' = 'as_intake'
                      OR pg_catalog.right(t.terms_key, 41) = 'line:' || l.id::TEXT)
$new$,
       $old$ELSE l.purpose_snapshot #>> '{allocation,state}' = 'as_intake'
$old$),
      ('private.accounting_gift_kind(uuid,uuid)', 6,
       $new$    WHEN v_dating.gift_method IN ('in_kind', 'securities') THEN 'gift_in_kind'
$new$,
       $old$    WHEN v_dating.gift_method IN ('in_kind', 'securities') OR 'in_kind' = ANY (v_answers)
      THEN 'gift_in_kind'
$old$),
      ('private.answered_receipt_lines(public.gift_receipt_facts,boolean)', 1,
       $new$    SELECT g.staged_gift_id, g.donation_id,
           (SELECT d.gift_method IN ('in_kind', 'securities')
              FROM public.contribution_dating_facts AS d
             WHERE d.tenant_id = g.tenant_id
               AND d.posted_gift_id = g.id
             ORDER BY d.revision DESC
             LIMIT 1) IS NOT TRUE AS is_money
      FROM public.posted_gifts AS g
$new$,
       $old$    SELECT g.staged_gift_id, g.donation_id
      FROM public.posted_gifts AS g
$old$),
      ('private.answered_receipt_lines(public.gift_receipt_facts,boolean)', 2,
       $new$ AND i.fund_answer ->> 'deductibility_policy' = 'fully_deductible')
                  -- What staff said about money counts for more than that a fund takes items.
                  AND NOT (i.fund_answer ->> 'deductibility_policy' = 'in_kind'
                           AND (SELECT g.is_money FROM gift AS g)) THEN 'fund'
$new$,
       $old$ AND i.fund_answer ->> 'deductibility_policy' = 'fully_deductible') THEN 'fund'
$old$),
      ('private.accounting_posting_intent_complete()', 1,
       $new$a.answer ->> 'terms_key' ~ (
                          '^(missionary:)?(no_words_saved|[0-9a-f]{64}|line:' || g.id::TEXT || ')$')$new$,
       $old$a.answer ->> 'terms_key' ~ '^(missionary:)?(no_words_saved|[0-9a-f]{64})$'$old$),
      ('private.accounting_terms_line(uuid,uuid,uuid,text)', 1,
       $new$  -- A line that staff placed is its own evidence, and there are no words to read.
  SELECT l.id, true
    INTO line_id, can_be_read
    FROM public.posted_gift_lines AS l
    JOIN public.posted_gifts AS g
      ON g.tenant_id = l.tenant_id AND g.id = l.posted_gift_id
   CROSS JOIN LATERAL private.accounting_line_decision_key(
           l.tenant_id, l.id, l.purpose_snapshot, l.missionary_id, l.fund_id) AS t
   WHERE p_terms_key ~ '^(missionary:)?line:[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
     AND l.tenant_id = p_tenant_id
     AND l.id = CASE WHEN p_terms_key ~ '^(missionary:)?line:' THEN pg_catalog.right(p_terms_key, 36) END::UUID
     AND l.legal_entity_id = p_legal_entity_id
     AND NOT l.is_fee_cover
     AND g.posting_kind = 'online_intake'
     AND NOT g.recorded_outside_asym
     AND t.terms_key = p_terms_key
     AND CASE WHEN v_missionaries IS NULL THEN l.fund_id
              ELSE private.accounting_program_fund(
                l.tenant_id, l.legal_entity_id, l.missionary_id, l.fund_id) END = p_fund_id;

  IF line_id IS NOT NULL THEN
    RETURN;
  END IF;

  SELECT l.id, p_terms_key ~ '^(missionary:)?no_words_saved$' OR t.words IS NOT NULL
    INTO line_id, can_be_read
    FROM ($new$,
       $old$  SELECT l.id, p_terms_key ~ '^(missionary:)?no_words_saved$' OR t.words IS NOT NULL
    INTO line_id, can_be_read
    FROM ($old$),
      ('private.accounting_terms_line(uuid,uuid,uuid,text)', 2,
       $new$t.words IS NOT NULL OR p_terms_key ~ '^(missionary:)?(no_words_saved$|line:)'$new$,
       $old$t.words IS NOT NULL OR p_terms_key ~ '^(missionary:)?no_words_saved$'$old$),
      ('private.accounting_terms_not_decided(uuid,uuid,date,date)', 1,
       $new$             'terms_not_decided', pg_catalog.count(*) FILTER (
               WHERE u.terms_key !~ '^(missionary:)?line:'),
             'placed_gifts_not_decided', pg_catalog.count(DISTINCT l.posted_gift_id),
$new$,
       $old$             'terms_not_decided', pg_catalog.count(*) FILTER (WHERE u.terms_key IS NOT NULL),
$old$),
      ('private.accounting_terms_not_decided(uuid,uuid,date,date)', 2,
       $new$      ) AS u
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = p_tenant_id
       AND l.id = CASE WHEN u.terms_key ~ '^(missionary:)?line:'
                       THEN pg_catalog.right(u.terms_key, 36) END::UUID
$new$,
       $old$      ) AS u
$old$),
      ('private.accounting_terms_sets(uuid,uuid,date)', 1,
       $new$     CROSS JOIN LATERAL private.accounting_line_decision_key(
             l.tenant_id, l.id, l.purpose_snapshot, l.missionary_id, l.fund_id) AS t
      LEFT JOIN private.accounting_mapping_assignments AS a
$new$,
       $old$     CROSS JOIN LATERAL private.accounting_line_terms(l.purpose_snapshot) AS t
      LEFT JOIN private.accounting_mapping_assignments AS a
$old$),
      ('private.native_entry_request_within(jsonb,integer)', 1,
       $new$(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})$new$,
       $old$(no_words_saved|[0-9a-f]{64})$old$),
      ('private.native_book_faults(uuid,uuid,bigint)', 1,
       $new$  faults := faults || v_found;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'fault', 'terms_decision_differs', 'fund_id', d.fund_id,
             'decision_id', d.decision_id)
           ORDER BY d.decision_id), '[]'::JSONB)
    INTO v_found
    FROM private.accounting_decisions_unproven(p_tenant_id, p_legal_entity_id) AS d;
  faults := faults || v_found;

  WITH named AS (
$new$,
       $old$  faults := faults || v_found;

  WITH named AS (
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 1,
       $new$              AND g.posted_gift_id IS NOT DISTINCT FROM i.posted_gift_id) IS TRUE AS holds,
             i.posted_gift_id IS NULL OR private.native_decisions_hold(i) AS decisions_hold
$new$,
       $old$              AND g.posted_gift_id IS NOT DISTINCT FROM i.posted_gift_id) IS TRUE AS holds
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 2,
       $new$             END AS source_differs,
             -- What a damaged fact names can't be trusted, so its decisions are asked once it is whole.
             (a.decisions_hold OR NOT a.holds) AS terms_decision_differs,
$new$,
       $old$             END AS source_differs,
$old$),
      ('private.native_entry_faults(uuid,uuid,bigint,uuid,uuid)', 3,
       $new$           ('source_differs', j.source_differs),
           ('terms_decision_differs', j.terms_decision_differs),
$new$,
       $old$           ('source_differs', j.source_differs),
$old$),
      ('private.native_release_entry(jsonb)', 1,
       $new$(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})$new$,
       $old$(no_words_saved|[0-9a-f]{64})$old$),
      ('private.native_transfer_entry(jsonb)', 1,
       $new$(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})$new$,
       $old$(no_words_saved|[0-9a-f]{64})$old$),
      ('tenant_guard.decide_accounting_donor_terms(uuid,uuid,uuid,text,bigint,text,text,text,text,uuid,uuid,text,date)', 1,
       $new$(no_words_saved|[0-9a-f]{64}|line:[0-9a-f-]{36})$new$,
       $old$(no_words_saved|[0-9a-f]{64})$old$),
      ('tenant_guard.read_accounting_donor_terms(uuid,uuid)', 1,
       $new$          ON f.tenant_id = v_ctx.tenant_id AND f.id = s.fund_id
       -- read_accounting_placed_gifts lists the lines that staff placed.
       WHERE (s.terms_key ~ '^(missionary:)?line:') IS NOT TRUE
    ) AS l;
$new$,
       $old$          ON f.tenant_id = v_ctx.tenant_id AND f.id = s.fund_id
    ) AS l;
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

DROP FUNCTION private.accounting_decisions_unproven(UUID, UUID);
DROP FUNCTION private.native_decisions_hold(private.accounting_posting_intents);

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
      SELECT t.terms_key,
             CASE WHEN pg_catalog.starts_with(t.terms_key, 'missionary:')
                  THEN private.accounting_program_fund(
                    l.tenant_id, l.legal_entity_id, l.missionary_id, l.fund_id)
                  ELSE l.fund_id END AS fund_id
        FROM private.accounting_line_terms(l.purpose_snapshot) AS t
       WHERE NOT l.is_fee_cover
    ) AS s ON true
    LEFT JOIN LATERAL (
      SELECT v.donor_restriction, v.support_condition, v.held_as, v.terms_key, v.version
        FROM private.accounting_terms_decisions AS v
       WHERE v.tenant_id = l.tenant_id
         AND v.legal_entity_id = l.legal_entity_id
         AND v.fund_id = s.fund_id
         AND v.terms_key = s.terms_key
       ORDER BY v.version DESC
       LIMIT 1
    ) AS d ON true
   WHERE l.tenant_id = p_tenant_id
     AND l.posted_gift_id = p_posted_gift_id;
$$;

DROP FUNCTION private.accounting_line_decision_key(UUID, UUID, JSONB, UUID, UUID);
DROP FUNCTION private.accounting_toward_a_worker(UUID, UUID, UUID, JSONB);

ALTER TABLE private.accounting_terms_decisions
  DROP CONSTRAINT accounting_terms_decisions_line_check;

DO $checks$
DECLARE
  change RECORD;
  v_definition TEXT;
BEGIN
  FOR change IN
    SELECT v.of_table, v.name
      FROM (VALUES
        ('private.accounting_terms_decisions', 'accounting_terms_decisions_key_check'),
        ('private.accounting_entry_lines', 'accounting_entry_lines_restriction_check')
      ) AS v(of_table, name)
  LOOP
    SELECT pg_catalog.pg_get_constraintdef(c.oid) INTO STRICT v_definition
      FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = change.of_table::REGCLASS
       AND c.conname = change.name;

    IF pg_catalog.array_length(
         pg_catalog.string_to_array(v_definition, '|line:[0-9a-f-]{36})'), 1) <> 2 THEN
      RAISE EXCEPTION 'Unexpected text of %', change.name;
    END IF;

    EXECUTE pg_catalog.format(
      'ALTER TABLE %s DROP CONSTRAINT %I, ADD CONSTRAINT %I %s',
      change.of_table, change.name, change.name,
      pg_catalog.replace(v_definition, '|line:[0-9a-f-]{36})', ')'));
  END LOOP;
END;
$checks$;

COMMIT;

SELECT pg_notify('pgrst', 'reload schema');
