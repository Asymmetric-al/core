-- EXPAND-EXCEPTION: Replaces four functions in place with the same signature, owner and grants, and adds three private helpers. It revokes SELECT (lines_snapshot) on public.gift_receipt_facts from authenticated: no session client of the running release selects that column, the server and tenant_guard keep it. The REVOKE CREATE statement removes only this transaction's temporary CREATE grant on the tenant_guard schema, and the REVOKEs on the new functions only clear default grants before the intended one. issue=AL-578
-- AL-578: every new receipt version states the right tax-deductible amount and
-- keeps the answer behind it.
--
-- 1. Each line of public.gift_receipt_facts.lines_snapshot gets one more key,
--    deductibility, with the result of Phase 7 PRD A16: deductibility_policy,
--    deductible_amount (null for a gift in kind), goods_services_fmv,
--    quid_pro_quo, in_kind_description, is_deductible, is_confirmed, the source
--    of the answer, and the whole answer. A later version is worked out from the
--    answer, never from an amount that was already cut off at zero.
-- 2. private.receipt_fact_lines() puts in the answer in force at posting: the
--    line, its fund, the issuer's default, the organization's, then fully
--    deductible and not confirmed (AL-575).
--    private.gift_line_answers() finds the line the donor gave behind each
--    posted line, because staff can renumber, redirect and split lines first.
-- 3. private.serialize_receipt_fact_version() is the one place that sets the
--    amount, for every version and every writer. At a fund correction the line's
--    own answer comes first, then the new fund's. A reissue for a restricted
--    worker still changes only names.
-- 4. private.current_receipt_source() checks the same rule.
-- 5. tenant_guard.gift_deductibility_inputs() also returns what the current
--    receipt states.
-- 6. The line snapshot is read by the server only, because it holds staff's
--    answers. Its field policy no longer lets it into an export.
--
-- Nothing is backfilled and no issued version changes. A version whose lines
-- have no answers, and each version after it, keeps the amount its writer gives.
-- A missing or unusable answer never refuses a payment, a posting or a refund.
--
-- Locks. No table is rewritten or scanned. The file replaces functions and
-- changes one column privilege; lock_timeout = '5s' bounds the rest.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first CREATE FUNCTION (42723). This file has committed when this
-- read-only check is true: SELECT
-- to_regprocedure('private.receipt_deductibility(jsonb,bigint)') IS NOT NULL.
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270277070000.

BEGIN;
SET LOCAL lock_timeout = '5s';

CREATE FUNCTION private.deductibility_in_force(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_fund_id UUID
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE
           WHEN a.fund IS NOT NULL THEN
             pg_catalog.jsonb_build_object('source', 'fund', 'answer', a.fund, 'is_confirmed', true)
           WHEN a.legal_entity IS NOT NULL THEN
             pg_catalog.jsonb_build_object('source', 'legal_entity', 'answer', a.legal_entity, 'is_confirmed', true)
           WHEN a.tenant IS NOT NULL THEN
             pg_catalog.jsonb_build_object('source', 'tenant', 'answer', a.tenant, 'is_confirmed', true)
           ELSE pg_catalog.jsonb_build_object(
             'source', 'built_in',
             'answer', private.deductibility_answer('fully_deductible', NULL, NULL, NULL),
             'is_confirmed', false)
         END
    FROM (
      SELECT (
               SELECT private.deductibility_answer(
                        f.deductibility_policy, f.goods_services_fmv, f.quid_pro_quo, f.in_kind_description)
                 FROM public.funds AS f
                WHERE f.tenant_id = p_tenant_id
                  AND f.id = p_fund_id
             ) AS fund,
             (
               SELECT private.deductibility_answer(le.deductibility_policy, NULL, NULL, NULL)
                 FROM public.legal_entities AS le
                WHERE le.tenant_id = p_tenant_id
                  AND le.id = p_legal_entity_id
             ) AS legal_entity,
             private.deductibility_answer(
               private.tenant_deductibility_default(p_tenant_id), NULL, NULL, NULL) AS tenant
    ) AS a;
$$;

-- The line the donor gave behind each line of the staged gift, and staff's own
-- answer for it. Each step looks at the lines still left, and two lines match
-- when only one on each side has the same: 1. number, fund, worker and amount;
-- 2. fund, worker and amount; 3. number, fund and worker; 4. fund and worker;
-- 5. amount. Never by number alone, because a review reuses numbers. A row
-- without a line number is an answer that no line has. is_confirmed is false for
-- an answer given for another amount, and for every changed line once an
-- answered line was changed or lost.
CREATE FUNCTION private.gift_line_answers(
  p_tenant_id UUID,
  p_staged_gift_id UUID,
  p_donation_id UUID
)
RETURNS TABLE(line_number INTEGER, answer JSONB, is_confirmed BOOLEAN)
LANGUAGE plpgsql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
#variable_conflict use_column
DECLARE
  v_staged INTEGER[] := '{}';
  v_given INTEGER[] := '{}';
  v_found RECORD;
  v_step INTEGER;
BEGIN
  FOR v_step IN 1..5 LOOP
    SELECT pg_catalog.array_agg(s.line_number ORDER BY s.line_number) AS staged,
           pg_catalog.array_agg(g.line_number ORDER BY s.line_number) AS given
      INTO v_found
      FROM (
        SELECT k.match_key, pg_catalog.min(a.line_number) AS line_number
          FROM public.staged_gift_allocations AS a
         CROSS JOIN LATERAL (
           SELECT pg_catalog.jsonb_build_array(
                    a.is_fee_cover,
                    CASE WHEN v_step IN (1, 3) THEN a.line_number END,
                    CASE WHEN v_step < 5 THEN a.fund_id END,
                    CASE WHEN v_step < 5 THEN a.missionary_id END,
                    CASE WHEN v_step IN (1, 2, 5) THEN a.amount END) AS match_key
         ) AS k
         WHERE a.tenant_id = p_tenant_id
           AND a.staged_gift_id = p_staged_gift_id
           AND a.line_number <> ALL (v_staged)
         GROUP BY k.match_key
        HAVING pg_catalog.count(*) = 1
      ) AS s
      JOIN (
        SELECT k.match_key, pg_catalog.min(i.line_number) AS line_number
          FROM public.donation_intake_lines AS i
         CROSS JOIN LATERAL (
           SELECT pg_catalog.jsonb_build_array(
                    i.is_fee_cover,
                    CASE WHEN v_step IN (1, 3) THEN i.line_number END,
                    CASE WHEN v_step < 5 THEN i.fund_id END,
                    CASE WHEN v_step < 5 THEN i.missionary_id END,
                    CASE WHEN v_step IN (1, 2, 5) THEN i.amount END) AS match_key
         ) AS k
         WHERE i.tenant_id = p_tenant_id
           AND i.donation_id = p_donation_id
           AND i.line_number <> ALL (v_given)
         GROUP BY k.match_key
        HAVING pg_catalog.count(*) = 1
      ) AS g ON g.match_key = s.match_key;

    v_staged := v_staged || v_found.staged;
    v_given := v_given || v_found.given;
  END LOOP;

  RETURN QUERY
  WITH given AS (
    SELECT i.line_number, i.fund_id, i.missionary_id, i.amount,
           private.deductibility_answer(
             i.deductibility_policy, i.goods_services_fmv, i.quid_pro_quo, i.in_kind_description) AS answer
      FROM public.donation_intake_lines AS i
     WHERE i.tenant_id = p_tenant_id
       AND i.donation_id = p_donation_id
  ), pair AS (
    SELECT a.line_number, g.answer,
           g.amount IS NOT DISTINCT FROM a.amount AS same_amount,
           g.line_number IS NOT NULL
             AND g.fund_id IS NOT DISTINCT FROM a.fund_id
             AND g.missionary_id IS NOT DISTINCT FROM a.missionary_id AS same_target
      FROM public.staged_gift_allocations AS a
      LEFT JOIN given AS g
        ON g.line_number = v_given[pg_catalog.array_position(v_staged, a.line_number)]
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
  ), lost AS (
    SELECT g.answer
      FROM given AS g
     WHERE g.answer IS NOT NULL
       AND g.line_number <> ALL (v_given)
  ), disturbed AS (
    SELECT EXISTS (SELECT 1 FROM lost)
           OR EXISTS (SELECT 1 FROM pair AS p WHERE p.answer IS NOT NULL AND NOT p.same_amount) AS is_true
  )
  SELECT p.line_number, p.answer, (p.same_amount AND p.same_target) OR NOT d.is_true
    FROM pair AS p
   CROSS JOIN disturbed AS d
  UNION ALL
  SELECT NULL::INTEGER, l.answer, false
    FROM lost AS l;
END;
$$;

-- The arithmetic of packages/api/src/receipts/deductibility.ts, from the answers
-- a receipt froze and its current line amounts. Both run one table of cases,
-- tests/unit/packages/api/receipts/deductibility-cases.ts. It returns nothing
-- when a line has no usable answer or the lines do not add up to the receipt,
-- so that the caller keeps its own amount.
CREATE FUNCTION private.receipt_deductibility(
  p_lines JSONB,
  p_total_cents BIGINT,
  OUT lines JSONB,
  OUT deductible_cents BIGINT
)
RETURNS RECORD
LANGUAGE plpgsql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_usable BOOLEAN;
BEGIN
  SELECT pg_catalog.bool_and(COALESCE(
           (x.line ->> 'amount_cents') ~ '^[0-9]{1,15}$'
           AND CASE x.line -> 'deductibility' ->> 'source'
                 WHEN 'fee_cover' THEN true
                 ELSE x.line -> 'deductibility' ->> 'source' IN ('line', 'fund', 'legal_entity', 'tenant', 'built_in')
                      AND CASE x.line #>> '{deductibility,answer,deductibility_policy}'
                            WHEN 'has_goods_services' THEN
                              (x.line #>> '{deductibility,answer,goods_services_fmv}') ~ '^[1-9][0-9]{0,7}$'
                            ELSE x.line #>> '{deductibility,answer,deductibility_policy}'
                                 IN ('fully_deductible', 'non_deductible', 'in_kind')
                          END
               END, false))
    INTO v_usable
    FROM pg_catalog.jsonb_array_elements(p_lines) AS x(line);
  IF v_usable IS NOT TRUE THEN
    RETURN;
  END IF;

  WITH item AS (
    SELECT x.n,
           x.line,
           (x.line ->> 'amount_cents')::BIGINT AS amount,
           x.line -> 'deductibility' AS d,
           x.line #>> '{deductibility,answer,deductibility_policy}' AS policy,
           CASE x.line -> 'deductibility' ->> 'source'
             WHEN 'line' THEN 'line:' || x.n
             WHEN 'fund' THEN 'fund:' || (x.line ->> 'fund_id')
             ELSE x.line -> 'deductibility' ->> 'source'
           END AS holder
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS x(line, n)
  ), shared AS (
    -- What is left of one answer's value once the lines before took theirs.
    SELECT i.*,
           GREATEST(0, (i.d #>> '{answer,goods_services_fmv}')::BIGINT - COALESCE(
             pg_catalog.sum(i.amount) OVER (
               PARTITION BY i.holder ORDER BY i.n ROWS BETWEEN UNBOUNDED PRECEDING AND 1 PRECEDING), 0))::BIGINT AS value_left,
           i.n = pg_catalog.max(i.n) OVER (PARTITION BY i.holder) AS is_last
      FROM item AS i
  ), valued AS (
    SELECT s.*,
           CASE WHEN s.policy = 'has_goods_services' THEN
             CASE WHEN s.is_last THEN s.value_left ELSE LEAST(s.value_left, s.amount) END
           END AS value
      FROM shared AS s
  ), answered AS (
    SELECT v.*,
           CASE v.policy
             WHEN 'fully_deductible' THEN v.amount
             WHEN 'has_goods_services' THEN GREATEST(0, v.amount - v.value)
             WHEN 'non_deductible' THEN 0
           END AS deductible
      FROM valued AS v
  ), gift AS (
    -- A covered fee counts when something else in the gift does, and also when
    -- nothing else is left of a gift that counted in full.
    SELECT COALESCE(pg_catalog.bool_or(a.deductible > 0) FILTER (WHERE a.holder <> 'fee_cover')
                    OR pg_catalog.bool_and(a.policy = 'fully_deductible') FILTER (WHERE a.holder <> 'fee_cover'), false) AS is_deductible,
           COALESCE(pg_catalog.bool_and(a.d -> 'is_confirmed' = 'true'::JSONB) FILTER (WHERE a.holder <> 'fee_cover'), false) AS is_confirmed
      FROM answered AS a
  ), stated AS (
    SELECT a.n,
           a.line,
           a.amount,
           f.deductible,
           pg_catalog.jsonb_build_object(
             'source', a.d -> 'source',
             'answer', a.d -> 'answer',
             'deductibility_policy', f.policy,
             'deductible_amount', f.deductible,
             'goods_services_fmv', a.value,
             'quid_pro_quo', a.d #> '{answer,quid_pro_quo}',
             'in_kind_description', a.d #> '{answer,in_kind_description}',
             'is_deductible', CASE f.policy
                                WHEN 'fully_deductible' THEN true
                                WHEN 'has_goods_services' THEN f.deductible > 0
                                ELSE false
                              END,
             'is_confirmed', CASE WHEN a.holder = 'fee_cover' THEN g.is_confirmed
                                  ELSE COALESCE(a.d -> 'is_confirmed' = 'true'::JSONB, false) END
           ) AS facts
      FROM answered AS a
     CROSS JOIN gift AS g
     CROSS JOIN LATERAL (
       SELECT CASE WHEN a.holder <> 'fee_cover' THEN a.policy
                   WHEN g.is_deductible THEN 'fully_deductible'
                   ELSE 'non_deductible' END AS policy,
              CASE WHEN a.holder <> 'fee_cover' THEN a.deductible
                   WHEN g.is_deductible THEN a.amount
                   ELSE 0 END AS deductible
     ) AS f
  )
  SELECT pg_catalog.jsonb_agg(
           s.line || pg_catalog.jsonb_build_object('deductibility', s.facts) ORDER BY s.n),
         COALESCE(pg_catalog.sum(s.deductible), 0)
    INTO lines, deductible_cents
    FROM stated AS s
  HAVING pg_catalog.sum(s.amount) = p_total_cents;
END;
$$;

ALTER FUNCTION private.deductibility_in_force(UUID, UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.gift_line_answers(UUID, UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.receipt_deductibility(JSONB, BIGINT) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.deductibility_in_force(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.gift_line_answers(UUID, UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.receipt_deductibility(JSONB, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.deductibility_in_force(UUID, UUID, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.gift_line_answers(UUID, UUID, UUID) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.receipt_fact_lines(p_tenant_id uuid, p_staged_gift_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_alloc RECORD;
  v_worker UUID;
  v_fund_kind TEXT;
  v_fund_restriction_class TEXT;
  v_line JSONB;
  v_lines JSONB := '[]'::JSONB;
  v_legal_entity UUID;
  v_donation UUID;
  v_deductibility JSONB;
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  SELECT s.legal_entity_id, s.donation_id
    INTO v_legal_entity, v_donation
    FROM public.staged_gifts AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.id = p_staged_gift_id;

  FOR v_alloc IN
    SELECT a.line_number, a.fund_id, a.missionary_id, a.is_fee_cover, a.amount,
           l.id IS NOT NULL AS is_posted, l.posted_name,
           own.answer AS own_answer, own.is_confirmed
      FROM public.staged_gift_allocations AS a
      LEFT JOIN public.posted_gifts AS g
        ON g.tenant_id = a.tenant_id
       AND g.staged_gift_id = a.staged_gift_id
      LEFT JOIN public.posted_gift_lines AS l
        ON l.tenant_id = g.tenant_id
       AND l.posted_gift_id = g.id
       AND l.line_number = a.line_number
      LEFT JOIN private.gift_line_answers(p_tenant_id, p_staged_gift_id, v_donation) AS own
        ON own.line_number = a.line_number
     WHERE a.tenant_id = p_tenant_id
       AND a.staged_gift_id = p_staged_gift_id
     ORDER BY a.line_number
  LOOP
    v_worker := private.line_worker_id(p_tenant_id, v_alloc.missionary_id, v_alloc.fund_id);
    v_fund_kind := NULL;
    v_fund_restriction_class := NULL;
    IF v_alloc.fund_id IS NOT NULL THEN
      SELECT f.fund_kind, f.restriction_class
        INTO v_fund_kind, v_fund_restriction_class
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id
         AND f.id = v_alloc.fund_id;
    END IF;

    v_line := pg_catalog.jsonb_build_object(
      'line_number', v_alloc.line_number,
      'amount_cents', v_alloc.amount,
      'is_fee_cover', v_alloc.is_fee_cover,
      'fund_id', v_alloc.fund_id,
      'missionary_id', v_worker,
      'label', CASE
                 WHEN v_alloc.is_posted THEN v_alloc.posted_name
                 ELSE private.posted_line_name(p_tenant_id, v_alloc.fund_id, v_alloc.missionary_id)
               END
    );
    IF v_alloc.fund_id IS NOT NULL
       AND NOT v_alloc.is_fee_cover
       AND v_fund_kind = 'organization' THEN
      v_line := v_line || pg_catalog.jsonb_build_object(
        'restriction_class', v_fund_restriction_class
      );
    END IF;

    IF v_alloc.own_answer IS NOT NULL THEN
      v_deductibility := pg_catalog.jsonb_build_object(
        'source', 'line', 'answer', v_alloc.own_answer, 'is_confirmed', v_alloc.is_confirmed);
    ELSIF v_alloc.is_fee_cover THEN
      v_deductibility := pg_catalog.jsonb_build_object('source', 'fee_cover', 'answer', NULL);
    ELSE
      v_deductibility := private.deductibility_in_force(p_tenant_id, v_legal_entity, v_alloc.fund_id);
      IF v_alloc.is_confirmed IS FALSE THEN
        v_deductibility := v_deductibility || '{"is_confirmed": false}'::JSONB;
      END IF;
    END IF;
    v_line := v_line || pg_catalog.jsonb_build_object('deductibility', v_deductibility);

    v_lines := v_lines || pg_catalog.jsonb_build_array(v_line);
  END LOOP;

  RETURN v_lines;
END;
$function$;

CREATE OR REPLACE FUNCTION private.serialize_receipt_fact_version()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  prior public.gift_receipt_facts%ROWTYPE;
  stated record;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(NEW.posted_gift_id::text, 2681));
  SELECT f.* INTO prior FROM public.gift_receipt_facts f
   WHERE f.tenant_id=NEW.tenant_id AND f.posted_gift_id=NEW.posted_gift_id
   ORDER BY f.facts_version DESC LIMIT 1;
  IF NEW.fact_reason='void' AND EXISTS (
    SELECT 1 FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) AS line
     WHERE (line->'amount_cents') IS DISTINCT FROM '0'::jsonb
  ) THEN
    RAISE EXCEPTION 'Every void receipt line must have a zero amount.' USING ERRCODE='23514';
  END IF;
  IF NEW.facts_version=1 AND prior.id IS NOT NULL THEN
    RETURN NEW; -- Existing initial inserts retain their unique/ON CONFLICT behavior.
  END IF;
  IF NEW.facts_version <> COALESCE(prior.facts_version,0)+1 THEN
    RAISE EXCEPTION 'Receipt version changed.' USING ERRCODE='40001';
  END IF;
  IF (prior.fact_reason='void' AND NOT (NEW.fact_reason='dispute' AND EXISTS (
    SELECT 1 FROM public.gift_disputes c JOIN public.posted_gifts g ON g.tenant_id=c.tenant_id AND g.donation_id=c.donation_id
      JOIN public.posted_gift_entries e ON e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
     WHERE g.tenant_id=NEW.tenant_id AND g.id=NEW.posted_gift_id AND c.status='won'
       AND c.loss_posted AND c.reinstates_void_id=prior.id AND c.reinstatement_fact_id=NEW.id
       AND e.entry_kind='dispute_reinstatement' AND e.source_key=c.dispute_id||'/'||e.posted_gift_line_id::text))
    AND NOT (NEW.fact_reason='refund' AND EXISTS (
    SELECT 1 FROM private.gift_refunds r JOIN public.posted_gifts g
     ON g.tenant_id=r.tenant_id AND g.donation_id=r.donation_id WHERE g.tenant_id=NEW.tenant_id
      AND g.id=NEW.posted_gift_id AND r.state='failed' AND r.posted
      AND r.reinstates_void_id=prior.id AND r.reinstatement_fact_id=NEW.id
      AND EXISTS (SELECT 1 FROM public.posted_gift_entries e WHERE e.tenant_id=g.tenant_id AND e.posted_gift_id=g.id
       AND e.entry_kind='refund_reinstatement' AND e.source_key=r.refund_id||'/'||e.posted_gift_line_id::text)))) OR (NEW.fact_reason='void' AND NEW.total_amount_cents<>0) THEN
    RAISE EXCEPTION 'Invalid void receipt revision.' USING ERRCODE='23514';
  END IF;
  IF NEW.fact_reason='worker_restricted' AND (
      prior.id IS NULL OR (NEW.donor_id,NEW.total_amount_cents,NEW.tax_deductible_amount_cents) IS DISTINCT FROM
        (prior.donor_id,prior.total_amount_cents,prior.tax_deductible_amount_cents)
      OR (SELECT pg_catalog.jsonb_agg(l - 'label' ORDER BY n) FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY a(l,n))
          IS DISTINCT FROM (SELECT pg_catalog.jsonb_agg(l - 'label' ORDER BY n) FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY a(l,n))
  ) THEN
    RAISE EXCEPTION 'A restricted reissue preserves the gift and its money.' USING ERRCODE='23514';
  END IF;
  IF prior.id IS NOT NULL AND (NEW.receipt_number<>prior.receipt_number OR NEW.fact_reason='initial') THEN
    RAISE EXCEPTION 'Invalid successor receipt.' USING ERRCODE='23514';
  END IF;
  IF NEW.fact_reason<>'worker_restricted' THEN
    -- A line that moved to another fund takes staff's own answer for the line,
    -- and without one that fund's. Lines of one receipt share one answer of a fund.
    IF prior.id IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(
        CASE WHEN l.line->'deductibility'->>'source' IN ('fund','legal_entity','tenant','built_in')
                  AND l.line->>'fund_id' IS DISTINCT FROM p.line->>'fund_id' THEN
          l.line || pg_catalog.jsonb_build_object('deductibility',CASE WHEN own.answer IS NOT NULL THEN
            pg_catalog.jsonb_build_object('source','line','answer',own.answer,'is_confirmed',own.is_confirmed)
          ELSE COALESCE(
            (SELECT pg_catalog.jsonb_build_object('source','fund','answer',o.line->'deductibility'->'answer','is_confirmed',true)
               FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY o(line,n)
              WHERE o.n<>l.n AND o.line->'deductibility'->>'source'='fund' AND o.line->>'fund_id'=l.line->>'fund_id'
              ORDER BY o.n LIMIT 1),
            private.deductibility_in_force(NEW.tenant_id,NEW.legal_entity_id,(l.line->>'fund_id')::uuid))
            || CASE WHEN own.is_confirmed IS FALSE THEN '{"is_confirmed":false}'::jsonb ELSE '{}'::jsonb END
          END)
        ELSE l.line END ORDER BY l.n)
        INTO NEW.lines_snapshot
        FROM pg_catalog.jsonb_array_elements(NEW.lines_snapshot) WITH ORDINALITY l(line,n)
        LEFT JOIN LATERAL (
          SELECT o.line FROM pg_catalog.jsonb_array_elements(prior.lines_snapshot) o(line)
           WHERE o.line->'line_number'=l.line->'line_number' LIMIT 1
        ) p ON true
        LEFT JOIN (
          SELECT a.line_number,a.answer,a.is_confirmed
            FROM public.posted_gifts g
           CROSS JOIN LATERAL private.gift_line_answers(g.tenant_id,g.staged_gift_id,g.donation_id) a
           WHERE g.tenant_id=NEW.tenant_id AND g.id=NEW.posted_gift_id
        ) own ON pg_catalog.to_jsonb(own.line_number)=l.line->'line_number';
    END IF;
    SELECT d.* INTO stated FROM private.receipt_deductibility(NEW.lines_snapshot,NEW.total_amount_cents) d;
    IF stated.deductible_cents IS NOT NULL THEN
      NEW.lines_snapshot := stated.lines;
      NEW.tax_deductible_amount_cents := stated.deductible_cents;
    END IF;
  END IF;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION private.current_receipt_source(p_tenant uuid, p_gift uuid)
RETURNS TABLE(decision private.receipt_source_decision, facts_id uuid, facts_version integer)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  gift public.posted_gifts%ROWTYPE;
  head public.gift_receipt_facts%ROWTYPE;
  initial public.gift_receipt_facts%ROWTYPE;
  state private.posted_gift_revision_state%ROWTYPE;
  intake record;
  balance numeric;
  refunded numeric;
  disputed numeric;
  reconciled boolean;
BEGIN
  SELECT g.* INTO gift FROM public.posted_gifts g
   WHERE (g.tenant_id,g.id) = (p_tenant,p_gift);
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Posted gift not found.' USING ERRCODE = 'P0002';
  END IF;

  -- No filtering by amount, reason, label, recipient or artifact before choosing the head.
  SELECT f.* INTO head FROM public.gift_receipt_facts f
   WHERE (f.tenant_id,f.posted_gift_id) = (p_tenant,p_gift)
   ORDER BY f.facts_version DESC LIMIT 1;

  IF gift.posting_kind <> 'online_intake' OR gift.recorded_outside_asym
     OR gift.import_batch_id IS NOT NULL OR gift.receipt_eligibility = 'recorded_outside_asym' THEN
    decision := 'out_of_scope';
  ELSIF gift.receipt_eligibility IS DISTINCT FROM 'eligible' THEN
    decision := gift.receipt_ineligibility_reason::private.receipt_source_decision;
  ELSIF head.id IS NULL THEN
    decision := 'missing_facts';
  END IF;
  IF decision IS NOT NULL THEN RETURN NEXT; RETURN; END IF;

  decision := 'inconsistent';
  SELECT d.status, d.provider_account_ref, d.livemode, COALESCE(d.refund_amount,0) AS refund_amount,
         s.status AS stage_status
    INTO intake
    FROM public.donations d JOIN public.staged_gifts s
      ON (s.tenant_id,s.donation_id) = (d.tenant_id,d.id)
   WHERE (d.tenant_id,d.id,s.id) = (p_tenant,gift.donation_id,gift.staged_gift_id)
     AND d.intake_format = 'line_based' AND s.intake_format = 'line_based'
     AND (d.legal_entity_id,d.payment_account_binding_id,d.amount,d.currency) =
         (gift.legal_entity_id,gift.payment_account_binding_id,gift.amount,gift.currency)
     AND (s.legal_entity_id,s.donor_id,s.amount,s.currency) =
         (gift.legal_entity_id,gift.donor_id,gift.amount,gift.currency);
  IF NOT FOUND THEN RETURN NEXT; RETURN; END IF;

  SELECT r.* INTO state FROM private.posted_gift_revision_state r
   WHERE (r.tenant_id,r.posted_gift_id) = (p_tenant,p_gift);
  SELECT f.* INTO initial FROM public.gift_receipt_facts f
   WHERE (f.tenant_id,f.posted_gift_id,f.facts_version) = (p_tenant,p_gift,1);
  IF NOT FOUND OR initial.fact_reason <> 'initial' OR state.current_facts_id IS DISTINCT FROM head.id
     OR (initial.legal_entity_id,initial.donor_id,initial.currency,initial.gift_date) IS DISTINCT FROM
        (gift.legal_entity_id,gift.donor_id,gift.currency,gift.gift_date)
     OR initial.tax_deductible_amount_cents <> (
       SELECT d.deductible_cents FROM private.receipt_deductibility(initial.lines_snapshot,initial.total_amount_cents) d)
  THEN RETURN NEXT; RETURN; END IF;

  -- Check every link, including an intervening version later corrected back.
  -- A version whose lines carry their answers states the amount those give. For
  -- one without, financial effects use the initial nondeductible basis, staff
  -- corrections the prior one, and restricted reissues can change only labels.
  IF EXISTS (
    SELECT 1 FROM public.gift_receipt_facts f
    LEFT JOIN public.gift_receipt_facts prior
      ON (prior.tenant_id,prior.posted_gift_id,prior.facts_version) =
         (f.tenant_id,f.posted_gift_id,f.facts_version-1)
    WHERE (f.tenant_id,f.posted_gift_id) = (p_tenant,p_gift) AND f.facts_version > 1
      AND (prior.id IS NULL OR f.fact_reason = 'initial'
        OR (f.fact_reason = 'void') <> (f.total_amount_cents = 0)
        OR (f.legal_entity_id,f.donor_id,f.currency,f.gift_date,f.receipt_number,
            f.issuer_legal_name,f.issuer_country_code,f.issuer_tax_id,f.donor_legal_name,f.donor_address)
           IS DISTINCT FROM
           (prior.legal_entity_id,prior.donor_id,prior.currency,prior.gift_date,prior.receipt_number,
            prior.issuer_legal_name,prior.issuer_country_code,prior.issuer_tax_id,prior.donor_legal_name,prior.donor_address)
        OR f.tax_deductible_amount_cents <> COALESCE(
           (SELECT d.deductible_cents FROM private.receipt_deductibility(f.lines_snapshot,f.total_amount_cents) d),
           greatest(0,f.total_amount_cents -
             CASE WHEN f.fact_reason IN ('correction','worker_restricted')
                  THEN prior.total_amount_cents - prior.tax_deductible_amount_cents
                  ELSE initial.total_amount_cents - initial.tax_deductible_amount_cents END))
        OR (f.fact_reason = 'worker_restricted' AND (
           f.total_amount_cents <> prior.total_amount_cents OR EXISTS (
             SELECT 1 FROM jsonb_array_elements(f.lines_snapshot) WITH ORDINALITY a(line,n)
             FULL JOIN jsonb_array_elements(prior.lines_snapshot) WITH ORDINALITY b(line,n) USING (n)
             WHERE CASE WHEN jsonb_typeof(a.line) = 'object' AND jsonb_typeof(b.line) = 'object'
                        THEN a.line - 'label' <> b.line - 'label' ELSE true END
           )
        )))
  ) THEN RETURN NEXT; RETURN; END IF;

  -- Corrections affect the ledger, never the captured cash. Only booked
  -- reversals and their signed inverses consume or restore that cash.
  SELECT gift.amount + COALESCE(sum(e.amount_delta_cents),0),
         -COALESCE(sum(e.amount_delta_cents) FILTER (
           WHERE e.entry_kind IN ('refund_reversal','refund_reinstatement')),0),
         -COALESCE(sum(e.amount_delta_cents) FILTER (
           WHERE e.entry_kind IN ('dispute_reversal','dispute_reinstatement')),0)
    INTO balance, refunded, disputed
    FROM public.posted_gift_entries e
   WHERE (e.tenant_id,e.posted_gift_id) = (p_tenant,p_gift);
  IF balance <> head.total_amount_cents OR refunded <> intake.refund_amount
     OR state.is_void IS DISTINCT FROM (balance = 0)
     OR (head.fact_reason = 'void') IS DISTINCT FROM (balance = 0)
     OR intake.status IS DISTINCT FROM 'completed' OR intake.stage_status IS DISTINCT FROM 'posted'
     OR (balance > 0 AND (refunded + disputed >= gift.amount OR (
       SELECT a.effective_values->>'paymentStatus' FROM public.contribution_adjustments a
        WHERE (a.tenant_id,a.donation_id) = (p_tenant,gift.donation_id)
          AND a.status = 'applied' AND a.effective_values->>'paymentStatus' IS NOT NULL
        ORDER BY a.created_at DESC,a.id DESC LIMIT 1
     ) = 'refunded'))
  THEN RETURN NEXT; RETURN; END IF;

  -- Match each ordered allocation, including the fee, to the current target and
  -- balance. Compare JSON values directly so damaged snapshots cannot fail a cast.
  SELECT count(*) = jsonb_array_length(head.lines_snapshot)
     AND sum(l.amount) = gift.amount
     AND COALESCE(sum(l.amount) FILTER (WHERE l.is_fee_cover),0) = gift.fee_cover_amount_cents
     AND sum(b.cents) = balance
     AND bool_and((x.line @> jsonb_build_object('line_number',l.line_number,
            'amount_cents',b.cents,'is_fee_cover',l.is_fee_cover,'fund_id',l.fund_id)
          AND (x.line->>'missionary_id' IS NOT DISTINCT FROM l.missionary_id::text
               OR (x.line->>'missionary_id' IS NULL AND l.fund_id IS NOT NULL))
          AND (jsonb_typeof(x.line->'label') = 'string'
               OR (l.missionary_id IS NOT NULL AND x.line->'label' = 'null'::jsonb))) IS TRUE)
    INTO reconciled
    FROM private.posted_refundable_balances(p_tenant,p_gift) b
    JOIN (
      SELECT t.*, (row_number() OVER (ORDER BY t.line_number) - 1)::integer AS snapshot_index
        FROM private.posted_gift_line_targets t
       WHERE (t.tenant_id,t.posted_gift_id) = (p_tenant,p_gift)
    ) l
      ON (l.tenant_id,l.posted_gift_id,l.id) = (b.tenant_id,b.posted_gift_id,b.posted_gift_line_id)
    CROSS JOIN LATERAL (SELECT head.lines_snapshot->l.snapshot_index AS line) x;
  IF reconciled IS NOT TRUE THEN RETURN NEXT; RETURN; END IF;

  -- A label change or correction cannot bridge a void. Check the immediate
  -- successor of every earlier void, even when the current head is also void.
  IF EXISTS (
    SELECT 1 FROM public.gift_receipt_facts v
    LEFT JOIN public.gift_receipt_facts n
      ON (n.tenant_id,n.posted_gift_id,n.facts_version) = (v.tenant_id,v.posted_gift_id,v.facts_version+1)
    WHERE (v.tenant_id,v.posted_gift_id) = (p_tenant,p_gift)
      AND v.fact_reason = 'void'
      AND v.facts_version < head.facts_version
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT 'dispute' AS reason, d.dispute_id AS reference, d.amount_cents AS amount
            FROM public.gift_disputes d
           WHERE (d.tenant_id,d.donation_id,d.provider_account_ref,d.livemode) =
                 (p_tenant,gift.donation_id,intake.provider_account_ref,intake.livemode)
             -- The insert guard sees loss_posted=true. The reducer clears it
             -- immediately after booking a win. The paired entries persist.
             AND d.status = 'won' AND NOT d.loss_posted
             AND (d.reinstates_void_id,d.reinstatement_fact_id) = (v.id,n.id)
          UNION ALL
          SELECT 'refund', r.refund_id, r.amount FROM private.gift_refunds r
           WHERE (r.tenant_id,r.donation_id,r.account,r.livemode) =
                 (p_tenant,gift.donation_id,intake.provider_account_ref,intake.livemode)
             AND r.state = 'failed' AND r.posted
             AND (r.reinstates_void_id,r.reinstatement_fact_id) = (v.id,n.id)
        ) proof JOIN public.posted_gift_entries e
          ON (e.tenant_id,e.posted_gift_id) = (p_tenant,p_gift)
         AND e.entry_kind = proof.reason || '_reinstatement'
         AND e.source_key = proof.reference || '/' || e.posted_gift_line_id::text
         AND e.amount_delta_cents > 0
        JOIN public.posted_gift_entries reversal
          ON (reversal.tenant_id,reversal.posted_gift_id,reversal.posted_gift_line_id,reversal.source_key) =
             (e.tenant_id,e.posted_gift_id,e.posted_gift_line_id,e.source_key)
         AND reversal.entry_kind = proof.reason || '_reversal'
         AND reversal.amount_delta_cents = -e.amount_delta_cents
        WHERE proof.reason = n.fact_reason AND proof.amount = n.total_amount_cents
        HAVING sum(e.amount_delta_cents) = n.total_amount_cents
      )
  ) THEN RETURN NEXT; RETURN; END IF;

  IF state.is_void THEN
    decision := 'withdrawn';
    RETURN NEXT; RETURN;
  END IF;

  IF EXISTS (SELECT 1 FROM private.receipt_reissues q
              WHERE (q.tenant_id,q.posted_gift_id,q.previous_facts_id) = (p_tenant,p_gift,head.id)
                AND q.completed_at IS NULL) THEN
    decision := 'pending_reissue';
  ELSIF private.publication_safe_receipt_lines(p_tenant,head.lines_snapshot) IS DISTINCT FROM head.lines_snapshot THEN
    decision := 'unsafe_projection';
  ELSE
    decision := 'current';
    facts_id := head.id;
    facts_version := head.facts_version;
  END IF;
  RETURN NEXT;
END $$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.gift_deductibility_inputs(p_tenant_id UUID, p_donation_id UUID)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_result JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');

  SELECT pg_catalog.jsonb_build_object(
           'currency', le.currency,
           'legal_entity_default', le.deductibility_policy,
           'tenant_default', private.tenant_deductibility_default(v_ctx.tenant_id),
           'lines', pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'line_id', l.id,
               'line_number', l.line_number,
               'amount', l.amount,
               'is_fee_cover', l.is_fee_cover,
               'designation_name', COALESCE(
                 f.name, private.worker_public_name_in_tenant(v_ctx.tenant_id, l.missionary_id)),
               'override', private.deductibility_answer(
                 l.deductibility_policy, l.goods_services_fmv, l.quid_pro_quo, l.in_kind_description),
               'fund', CASE WHEN f.id IS NOT NULL THEN
                 pg_catalog.jsonb_build_object(
                   'id', f.id,
                   'answer', private.deductibility_answer(
                     f.deductibility_policy, f.goods_services_fmv, f.quid_pro_quo, f.in_kind_description)
                 )
               END
             )
             ORDER BY l.line_number
           )
         )
    INTO v_result
    FROM public.donation_intake_lines AS l
    JOIN public.legal_entities AS le
      ON le.tenant_id = l.tenant_id
     AND le.id = l.legal_entity_id
    LEFT JOIN public.funds AS f
      ON f.tenant_id = l.tenant_id
     AND f.id = l.fund_id
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.donation_id = p_donation_id
   GROUP BY le.id;

  IF v_result IS NULL THEN
    RAISE EXCEPTION 'gift_lines_not_found' USING ERRCODE = 'P0002';
  END IF;

  RETURN v_result || pg_catalog.jsonb_build_object('receipt', (
    SELECT pg_catalog.jsonb_build_object(
             'receipt_number', r.receipt_number,
             'version', r.facts_version,
             'issued_at', r.issued_at,
             'total_amount', r.total_amount_cents,
             'deductible_amount', r.tax_deductible_amount_cents,
             'uses_answers', r.uses_answers,
             'is_before_current_answer', r.uses_answers AND r.differs,
             'leaves_out_an_answer', r.uses_answers AND r.leaves_out
           )
      FROM (
        SELECT f.receipt_number, f.facts_version, f.issued_at,
               f.total_amount_cents, f.tax_deductible_amount_cents,
               (
                 SELECT COALESCE(
                          pg_catalog.bool_and(COALESCE(x.line -> 'deductibility' ? 'source', false))
                          AND pg_catalog.sum((x.line ->> 'amount_cents')::BIGINT) = f.total_amount_cents, false)
                   FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS x(line)
               ) AS uses_answers,
               (
                 SELECT pg_catalog.bool_or(
                          c.current_answer -> 'answer' IS DISTINCT FROM c.frozen -> 'answer'
                          OR (c.frozen ->> 'source' = 'built_in' AND c.current_answer ->> 'source' <> 'built_in')
                          -- The lines of a fund share one benefit. A line with its
                          -- own answer does not share it.
                          OR (c.shares_fund
                              AND c.frozen #>> '{answer,deductibility_policy}' = 'has_goods_services'
                              AND (c.frozen ->> 'source' = 'line') <> (c.current_answer ->> 'source' = 'line')))
                   FROM (
                     SELECT x.line -> 'deductibility' AS frozen,
                            pg_catalog.count(*) FILTER (WHERE NOT pl.is_fee_cover)
                              OVER (PARTITION BY x.line ->> 'fund_id') > 1 AS shares_fund,
                            CASE
                              WHEN own.answer IS NOT NULL THEN pg_catalog.jsonb_build_object(
                                'source', 'line', 'answer', own.answer)
                              WHEN pl.is_fee_cover THEN '{"source": "fee_cover", "answer": null}'::JSONB
                              ELSE private.deductibility_in_force(
                                g.tenant_id, g.legal_entity_id, (x.line ->> 'fund_id')::UUID)
                            END AS current_answer
                       FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS x(line)
                       LEFT JOIN public.posted_gift_lines AS pl
                         ON pl.tenant_id = g.tenant_id
                        AND pl.posted_gift_id = g.id
                        AND pl.line_number = (x.line ->> 'line_number')::INTEGER
                       LEFT JOIN private.gift_line_answers(g.tenant_id, g.staged_gift_id, g.donation_id) AS own
                         ON own.line_number = pl.line_number
                   ) AS c
               ) AS differs,
               EXISTS (
                 SELECT 1
                   FROM private.gift_line_answers(g.tenant_id, g.staged_gift_id, g.donation_id) AS own
                  WHERE own.answer IS NOT NULL
                    AND NOT own.is_confirmed
               ) AS leaves_out
          FROM public.posted_gifts AS g
          JOIN public.gift_receipt_facts AS f
            ON f.tenant_id = g.tenant_id
           AND f.posted_gift_id = g.id
         WHERE g.tenant_id = v_ctx.tenant_id
           AND g.donation_id = p_donation_id
         ORDER BY f.facts_version DESC
         LIMIT 1
      ) AS r
  ));
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

REVOKE SELECT (lines_snapshot) ON public.gift_receipt_facts FROM authenticated;

UPDATE public.field_policies
   SET visible = (surface = 'mission_control'),
       exportable = false
 WHERE tenant_id IS NULL
   AND record_type = 'gift_receipt_facts'
   AND field_key = 'lines_snapshot'
   AND surface IN ('mission_control', 'export');

NOTIFY pgrst, 'reload schema';
COMMIT;
