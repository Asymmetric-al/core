-- EXPAND-EXCEPTION: Replaces ten functions in place, each from its text in force, with the same signature, owner and grants. The running release keeps working: it claims layouts 1 and 2 only, and a receipt with the new layouts 3 and 4 waits in the queue for the new release. ALTER POLICY narrows one new kind of work only. The REVOKE CREATE statement removes only this transaction's temporary CREATE grant on the tenant_guard schema, and the REVOKEs on the new functions only clear default grants. issue=AL-578
-- AL-578, second half: a U.S. receipt says what the donor received, and a gift
-- of 250 US dollars or more that nobody has answered for waits for Finance.
--
-- 1. public.gift_receipt_facts.disclosure says what a version's receipt does:
--      older    the gift had a receipt version before this file: as before;
--      none     nothing to state: a void, or an issuer outside the U.S.;
--      stated   it states the answers its lines keep (AL-575);
--      waiting  the statement is required and nobody has confirmed an answer.
--    private.receipt_disclosure() decides it for every version and writer.
--    The 250 dollars are counted on the eligible part of the one gift, after
--    the value of what the donor received (#938). A line without a confirmed
--    answer counts in full. A gift of any amount waits when staff said what the
--    donor received and no line carries that answer, because lines were changed
--    before posting.
-- 2. A waiting version has no layout, so it has no file, and a receipt mail
--    needs a file. The gift, its posting and its balance never wait.
-- 3. A task tells Finance. When staff answer, private.release_answered_receipt()
--    adds the next version with the answer, and the task closes. An answer
--    given to a fund, a legal entity or the organization is taken up by the
--    next run of the receipt job. A receipt that waited takes a changed answer on
--    the gift line until its document exists. The answer of a fund, a legal
--    entity or the organization is taken only while it waits. Every other receipt
--    keeps the answer it had when it was written, also while it has no document
--    yet.
-- 4. Layouts 3 and 4 are layouts 1 and 2 with the statement. The claim hands
--    out, line by line, the answer that the version keeps. Lines that share one
--    benefit or one item have deductibility.is_shared, so that a value is taken
--    off once and each is named once, in private.receipt_deductibility() and in
--    the claim.
-- 5. Every new version pins the current row of
--    public.contribution_dating_facts (AL-573). NULL means not recorded.
-- 6. tenant_guard.gift_deductibility_inputs() also says that the receipt waits,
--    and sees that a fund's answer was cleared after posting.
--
-- Nothing is backfilled and no issued version changes.
--
-- Locks. No table is rewritten: the new columns are nullable or have a constant
-- default. Validating the three new constraints reads public.gift_receipt_facts,
-- which has one row for each receipt version, while this transaction holds its
-- lock; every present row passes, because it has the default and no pin.
-- lock_timeout = '5s' bounds the wait for each lock.
--
-- Recovery. A run lost between its COMMIT and its ledger row stops on the next
-- run at its first CREATE FUNCTION (42723). This file has committed when this
-- read-only check is true: SELECT
-- to_regprocedure('private.receipt_disclosure(text,text,text,bigint,jsonb,boolean)') IS NOT NULL.
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and this file's version,
-- 20270357210000.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- The rule of 20270311047000, with one more key: lines with is_shared hold one
-- answer between them, so its value is taken off once over their sum. A gift has
-- at most one such group, and each later version keeps the key.
CREATE OR REPLACE FUNCTION private.receipt_deductibility(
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
           CASE
             WHEN x.line #> '{deductibility,is_shared}' = 'true'::JSONB THEN 'shared'
             WHEN x.line -> 'deductibility' ->> 'source' = 'line' THEN 'line:' || x.n
             WHEN x.line -> 'deductibility' ->> 'source' = 'fund' THEN 'fund:' || (x.line ->> 'fund_id')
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
           ) || CASE WHEN a.holder = 'shared' THEN '{"is_shared": true}'::JSONB ELSE '{}'::JSONB END AS facts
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

CREATE FUNCTION private.receipt_disclosure(
  p_country_code TEXT,
  p_currency TEXT,
  p_reason TEXT,
  p_total_cents BIGINT,
  p_lines JSONB,
  p_leaves_out_an_answer BOOLEAN
)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- Core cannot compare another currency with 250 US dollars, so there every
  -- unanswered gift of a U.S. issuer waits. A gift of any amount waits when staff
  -- said what the donor received and that answer has no line.
  SELECT CASE
           WHEN p_reason = 'void' OR p_country_code IS DISTINCT FROM 'US' THEN 'none'
           WHEN d.deductible_cents IS NULL THEN
             CASE WHEN p_currency = 'usd' AND p_total_cents < 25000 THEN 'none' ELSE 'waiting' END
           WHEN a.is_open AND (p_leaves_out_an_answer OR p_currency <> 'usd' OR a.eligible_cents >= 25000) THEN 'waiting'
           ELSE 'stated'
         END
    FROM private.receipt_deductibility(p_lines, p_total_cents) AS d
   CROSS JOIN LATERAL (
     SELECT COALESCE(pg_catalog.bool_or(
              x.line #>> '{deductibility,source}' <> 'fee_cover'
              AND x.line #> '{deductibility,is_confirmed}' = 'false'::JSONB
              AND (x.line ->> 'amount_cents')::BIGINT > 0), false) AS is_open,
            COALESCE(pg_catalog.sum(
              CASE WHEN x.line #> '{deductibility,is_confirmed}' = 'true'::JSONB
                   THEN COALESCE((x.line #>> '{deductibility,deductible_amount}')::BIGINT, 0)
                   ELSE (x.line ->> 'amount_cents')::BIGINT END), 0) AS eligible_cents
       FROM pg_catalog.jsonb_array_elements(COALESCE(d.lines, '[]'::JSONB)) AS x(line)
   ) AS a;
$$;

ALTER TABLE public.gift_receipt_facts
  ADD COLUMN IF NOT EXISTS disclosure TEXT NOT NULL DEFAULT 'older',
  ADD COLUMN IF NOT EXISTS dating_fact_id UUID,
  ADD COLUMN IF NOT EXISTS dating_fact_revision INTEGER,
  ADD COLUMN IF NOT EXISTS dating_fact_source_digest BYTEA;

DO $$
BEGIN
  -- The rollback file keeps the columns and their constraints.
  IF NOT EXISTS (
    SELECT 1 FROM pg_catalog.pg_constraint AS c
     WHERE c.conrelid = 'public.gift_receipt_facts'::pg_catalog.regclass
       AND c.conname = 'gift_receipt_facts_disclosure_check'
  ) THEN
    ALTER TABLE public.gift_receipt_facts
      ADD CONSTRAINT gift_receipt_facts_disclosure_check
        CHECK (disclosure IN ('older', 'none', 'stated', 'waiting')) NOT VALID,
      ADD CONSTRAINT gift_receipt_facts_dating_pin_check
        CHECK (pg_catalog.num_nulls(dating_fact_id, dating_fact_revision, dating_fact_source_digest) IN (0, 3)) NOT VALID,
      ADD CONSTRAINT gift_receipt_facts_dating_fact_fk
        FOREIGN KEY (tenant_id, posted_gift_id, dating_fact_id)
        REFERENCES public.contribution_dating_facts (tenant_id, posted_gift_id, id)
        ON DELETE RESTRICT NOT VALID;
  END IF;
END;
$$;
ALTER TABLE public.gift_receipt_facts VALIDATE CONSTRAINT gift_receipt_facts_disclosure_check;
ALTER TABLE public.gift_receipt_facts VALIDATE CONSTRAINT gift_receipt_facts_dating_pin_check;
ALTER TABLE public.gift_receipt_facts VALIDATE CONSTRAINT gift_receipt_facts_dating_fact_fk;

COMMENT ON COLUMN public.gift_receipt_facts.disclosure IS
  'Whether this version''s receipt states what the donor received (stated), waits for that answer (waiting), has nothing to state (none), or is from before the statement (older) (AL-578).';
COMMENT ON COLUMN public.gift_receipt_facts.dating_fact_id IS
  'The gift''s current dating fact when this version was written; NULL when none was recorded (AL-578).';

INSERT INTO public.field_policies (
  record_type, field_key, surface, visible, editable, exportable, sensitivity_category
)
SELECT 'gift_receipt_facts', f.key, s.surface, false, false, false,
       f.category::public.field_sensitivity_category
  FROM (VALUES
    ('disclosure', 'internal'),
    ('dating_fact_id', 'internal'),
    ('dating_fact_revision', 'internal'),
    ('dating_fact_source_digest', 'security')
  ) AS f(key, category)
 CROSS JOIN pg_catalog.unnest(ARRAY['mission_control', 'donor', 'missionary', 'public', 'export']::TEXT[]) AS s(surface)
ON CONFLICT DO NOTHING;

-- Layouts 1 and 2 as before, 3 and 4 with the statement, and none while a
-- version waits.
CREATE FUNCTION private.receipt_file_template(p_facts public.gift_receipt_facts)
RETURNS INTEGER
LANGUAGE sql
IMMUTABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT CASE p_facts.disclosure
           WHEN 'waiting' THEN NULL
           WHEN 'stated' THEN private.receipt_file_template(p_facts.facts_version) + 2
           ELSE private.receipt_file_template(p_facts.facts_version)
         END;
$$;

-- Whether staff gave an answer other than "nothing in return" that no line of
-- the gift carries as it was given, because lines were changed before posting.
CREATE FUNCTION private.receipt_leaves_out_an_answer(p_tenant_id UUID, p_posted_gift_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.posted_gifts AS g
     CROSS JOIN LATERAL private.gift_line_answers(g.tenant_id, g.staged_gift_id, g.donation_id) AS a
     WHERE g.tenant_id = p_tenant_id
       AND g.id = p_posted_gift_id
       AND NOT a.is_confirmed
       AND a.answer ->> 'deductibility_policy' <> 'fully_deductible'
  );
$$;

-- The lines of a version that has no document yet, with the answers in force
-- now. Staff's own answer for a line comes first, then the answer the version
-- keeps when somebody confirmed it, then the fund's and the defaults.
--
-- When staff save an answer and every line the donor gave has one, the answers
-- of the lines that were changed before posting speak for the changed lines:
--   one answer without a benefit    every changed line takes it, and an item is
--                                   one item over those lines;
--   one benefit, and "nothing in return" for the rest
--                                   the changed lines share that one benefit;
--   anything else                   those lines stay open. Two benefits or two
--                                   items are two, also when they are equal.
-- A new line, which no line the donor gave stands behind, keeps its own fund's
-- answer. Only "nothing in return" from a fund does not keep a line out of a
-- shared benefit. When no line is left to carry what staff said, the lines stay
-- open, unless staff said "nothing in return".
CREATE FUNCTION private.answered_receipt_lines(
  p_facts public.gift_receipt_facts,
  p_by_staff BOOLEAN
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  WITH gift AS (
    SELECT g.staged_gift_id, g.donation_id
      FROM public.posted_gifts AS g
     WHERE g.tenant_id = p_facts.tenant_id
       AND g.id = p_facts.posted_gift_id
  ), own AS (
    SELECT a.line_number, a.answer, a.is_confirmed, a.answer ->> 'deductibility_policy' AS policy
      FROM gift AS g
     CROSS JOIN LATERAL private.gift_line_answers(p_facts.tenant_id, g.staged_gift_id, g.donation_id) AS a
  ), given AS (
    SELECT COALESCE(pg_catalog.bool_and(i.deductibility_policy IS NOT NULL), false) AS is_complete
      FROM gift AS g
      JOIN public.donation_intake_lines AS i
        ON i.tenant_id = p_facts.tenant_id
       AND i.donation_id = g.donation_id
     WHERE NOT i.is_fee_cover
  ), said AS (
    SELECT CASE
             WHEN NOT p_by_staff OR NOT (SELECT g.is_complete FROM given AS g) THEN NULL
             WHEN pg_catalog.count(*) = 1
                  OR (pg_catalog.count(DISTINCT o.policy) = 1
                      AND pg_catalog.bool_and(o.policy IN ('fully_deductible', 'non_deductible'))) THEN
               (pg_catalog.array_agg(o.answer))[1]
             WHEN pg_catalog.count(*) FILTER (WHERE o.policy = 'has_goods_services') = 1
                  AND pg_catalog.bool_and(o.policy IN ('has_goods_services', 'fully_deductible')) THEN
               (pg_catalog.array_agg(o.answer) FILTER (WHERE o.policy = 'has_goods_services'))[1]
           END AS answer
      FROM own AS o
     WHERE o.answer IS NOT NULL
       AND NOT o.is_confirmed
  ), item AS (
    SELECT x.line, x.n, o.answer, o.is_confirmed, f.answer AS fund_answer,
           s.answer AS said,
           s.answer ->> 'deductibility_policy' AS said_policy,
           x.line -> 'is_fee_cover' IS NOT DISTINCT FROM 'true'::JSONB AS is_fee_cover
      FROM pg_catalog.jsonb_array_elements(p_facts.lines_snapshot) WITH ORDINALITY AS x(line, n)
     CROSS JOIN said AS s
      LEFT JOIN own AS o ON o.line_number = (x.line ->> 'line_number')::INTEGER
      LEFT JOIN LATERAL (
        SELECT CASE
                 WHEN x.line #> '{deductibility,is_confirmed}' = 'true'::JSONB
                      AND x.line #>> '{deductibility,source}' = 'fund' THEN x.line #> '{deductibility,answer}'
                 ELSE private.deductibility_answer(
                        d.deductibility_policy, d.goods_services_fmv, d.quid_pro_quo, d.in_kind_description)
               END AS answer
          FROM public.funds AS d
         WHERE d.tenant_id = p_facts.tenant_id
           AND d.id = (x.line ->> 'fund_id')::UUID
      ) AS f ON true
  ), placed AS (
    SELECT i.*,
           CASE
             WHEN i.said IS NULL OR i.is_fee_cover OR i.is_confirmed THEN NULL
             WHEN i.answer IS NULL AND i.fund_answer IS NOT NULL
                  AND NOT (i.said_policy = 'has_goods_services' AND i.fund_answer ->> 'deductibility_policy' = 'fully_deductible') THEN 'fund'
             ELSE 'line'
           END AS takes
      FROM item AS i
  ), ruled AS (
    SELECT p.*,
           -- Only "nothing in return" needs no line that carries it.
           CASE WHEN p.said_policy = 'fully_deductible' OR pg_catalog.bool_or(p.takes = 'line') OVER () THEN p.takes END AS rule
      FROM placed AS p
  )
  SELECT pg_catalog.jsonb_agg(
           r.line || pg_catalog.jsonb_build_object('deductibility',
             CASE
               WHEN r.rule = 'line' THEN
                 pg_catalog.jsonb_build_object('source', 'line', 'answer', r.said, 'is_confirmed', true)
                 || CASE WHEN r.said_policy IN ('has_goods_services', 'in_kind') THEN '{"is_shared": true}'::JSONB ELSE '{}'::JSONB END
               WHEN r.rule = 'fund' THEN
                 pg_catalog.jsonb_build_object('source', 'fund', 'answer', r.fund_answer, 'is_confirmed', true)
               WHEN r.answer IS NOT NULL THEN
                 pg_catalog.jsonb_build_object('source', 'line', 'answer', r.answer, 'is_confirmed', r.is_confirmed)
               WHEN r.is_fee_cover THEN
                 pg_catalog.jsonb_build_object('source', 'fee_cover', 'answer', NULL)
               WHEN r.line #> '{deductibility,is_confirmed}' = 'true'::JSONB
                    AND r.line #>> '{deductibility,source}' <> 'line' THEN
                 r.line -> 'deductibility'
               ELSE private.deductibility_in_force(
                      p_facts.tenant_id, p_facts.legal_entity_id, (r.line ->> 'fund_id')::UUID)
                    || CASE WHEN r.is_confirmed IS FALSE THEN '{"is_confirmed": false}'::JSONB ELSE '{}'::JSONB END
             END)
           ORDER BY r.n)
    FROM ruled AS r;
$$;

-- Adds the next version of a receipt that waited, once its answer is there. It
-- does nothing when a document exists since the wait began. The advisory lock
-- is the one every writer of receipt versions takes, and the row lock on the
-- files orders this against the worker that finishes one.
CREATE FUNCTION private.release_answered_receipt(
  p_tenant_id UUID,
  p_posted_gift_id UUID,
  p_by_staff BOOLEAN
)
RETURNS BOOLEAN
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_head public.gift_receipt_facts%ROWTYPE;
  v_waited_from INTEGER;
  v_stated RECORD;
BEGIN
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended(p_posted_gift_id::TEXT, 2681));

  SELECT f.* INTO v_head
    FROM public.gift_receipt_facts AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.posted_gift_id = p_posted_gift_id
   ORDER BY f.facts_version DESC
   LIMIT 1;
  IF v_head.disclosure IS NULL OR v_head.disclosure NOT IN ('waiting', 'stated') THEN
    RETURN false;
  END IF;

  SELECT pg_catalog.max(f.facts_version) INTO v_waited_from
    FROM public.gift_receipt_facts AS f
   WHERE f.tenant_id = p_tenant_id
     AND f.posted_gift_id = p_posted_gift_id
     AND f.disclosure = 'waiting';
  IF v_waited_from IS NULL THEN
    RETURN false;
  END IF;

  PERFORM r.id
    FROM public.gift_receipt_files AS r
    JOIN public.gift_receipt_facts AS f
      ON f.tenant_id = r.tenant_id
     AND f.id = r.facts_id
   WHERE f.tenant_id = p_tenant_id
     AND f.posted_gift_id = p_posted_gift_id
     AND f.facts_version >= v_waited_from
   ORDER BY r.id
     FOR UPDATE OF r;
  IF EXISTS (
    SELECT 1
      FROM public.gift_receipt_files AS r
      JOIN public.gift_receipt_facts AS f
        ON f.tenant_id = r.tenant_id
       AND f.id = r.facts_id
     WHERE f.tenant_id = p_tenant_id
       AND f.posted_gift_id = p_posted_gift_id
       AND f.facts_version >= v_waited_from
       AND r.status = 'ready'
  ) THEN
    RETURN false;
  END IF;

  SELECT d.lines, d.deductible_cents INTO v_stated
    FROM private.receipt_deductibility(
      private.answered_receipt_lines(v_head, p_by_staff), v_head.total_amount_cents) AS d;
  IF v_stated.deductible_cents IS NULL
     OR v_stated.lines = v_head.lines_snapshot
     OR (v_head.disclosure = 'waiting' AND private.receipt_disclosure(
           v_head.issuer_country_code, v_head.currency, 'correction',
           v_head.total_amount_cents, v_stated.lines,
           private.receipt_leaves_out_an_answer(p_tenant_id, p_posted_gift_id)) = 'waiting') THEN
    RETURN false;
  END IF;

  PERFORM private.append_posted_gift_successor(
    v_head, pg_catalog.gen_random_uuid(), 'correction',
    v_head.total_amount_cents, v_stated.deductible_cents, v_stated.lines);
  RETURN true;
END;
$$;

-- For the command that saves staff's answer for one gift line.
CREATE FUNCTION private.release_receipt_of_answer(p_tenant_id UUID, p_donation_id UUID)
RETURNS VOID
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant_id::TEXT) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch'
      USING ERRCODE = '42501';
  END IF;

  PERFORM private.release_answered_receipt(g.tenant_id, g.id, true)
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = p_tenant_id
     AND g.donation_id = p_donation_id;
END;
$$;

-- For the receipt job: receipts that wait although an answer is there now. It
-- goes through open Finance work one organization at a time, because an
-- organization's own default is readable only for the current tenant. It visits a
-- gift only when its line, a fund, its legal entity or the organization has an
-- answer, and skips a gift that somebody else holds.
CREATE FUNCTION private.release_answered_receipts(p_limit INTEGER)
RETURNS INTEGER
LANGUAGE plpgsql
VOLATILE
SECURITY INVOKER
SET search_path = ''
AS $$
DECLARE
  v_tenant_id UUID;
  v_has_default BOOLEAN;
  v_gift RECORD;
  v_released INTEGER := 0;
  v_tenant TEXT := COALESCE(pg_catalog.current_setting('app.current_tenant_id', true), '');
BEGIN
  FOR v_tenant_id IN
    SELECT a.tenant_id
      FROM public.mission_control_attention_items AS a
     WHERE a.issue_type = 'receipt_answer_missing'
       AND a.status <> 'resolved'
     GROUP BY a.tenant_id
     ORDER BY pg_catalog.min(a.first_seen_at), a.tenant_id
  LOOP
    EXIT WHEN v_released >= p_limit;
    PERFORM pg_catalog.set_config('app.current_tenant_id', v_tenant_id::TEXT, true);
    v_has_default := private.tenant_deductibility_default(v_tenant_id) IS NOT NULL;

    FOR v_gift IN
      SELECT f.posted_gift_id, f.legal_entity_id, f.lines_snapshot, g.donation_id
        FROM public.mission_control_attention_items AS a
        JOIN public.posted_gifts AS g
          ON g.tenant_id = a.tenant_id
         AND g.donation_id = (a.details ->> 'contributionId')::UUID
        JOIN public.gift_receipt_facts AS f
          ON f.tenant_id = g.tenant_id
         AND f.posted_gift_id = g.id
         AND f.disclosure = 'waiting'
       WHERE a.tenant_id = v_tenant_id
         AND a.issue_type = 'receipt_answer_missing'
         AND a.status <> 'resolved'
         AND NOT EXISTS (
               SELECT 1
                 FROM public.gift_receipt_facts AS n
                WHERE n.tenant_id = f.tenant_id
                  AND n.posted_gift_id = f.posted_gift_id
                  AND n.facts_version > f.facts_version
             )
         AND (
               v_has_default
               OR EXISTS (
                    SELECT 1
                      FROM public.legal_entities AS le
                     WHERE le.tenant_id = f.tenant_id
                       AND le.id = f.legal_entity_id
                       AND le.deductibility_policy IS NOT NULL
                  )
               OR EXISTS (
                    SELECT 1
                      FROM public.donation_intake_lines AS i
                     WHERE i.tenant_id = g.tenant_id
                       AND i.donation_id = g.donation_id
                       AND i.deductibility_policy IS NOT NULL
                  )
               OR EXISTS (
                    SELECT 1
                      FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS x(line)
                      JOIN public.funds AS d
                        ON d.tenant_id = f.tenant_id
                       AND d.id = (x.line ->> 'fund_id')::UUID
                     WHERE x.line #> '{deductibility,is_confirmed}' = 'false'::JSONB
                       AND x.line #>> '{deductibility,source}' <> 'fee_cover'
                       AND d.deductibility_policy IS NOT NULL
                  )
             )
       ORDER BY a.first_seen_at, a.id
    LOOP
      EXIT WHEN v_released >= p_limit;
      CONTINUE WHEN NOT EXISTS (
        SELECT 1
          FROM public.donation_intake_lines AS i
         WHERE i.tenant_id = v_tenant_id
           AND i.donation_id = v_gift.donation_id
           AND i.deductibility_policy IS NOT NULL
      ) AND NOT EXISTS (
        SELECT 1
          FROM pg_catalog.jsonb_array_elements(v_gift.lines_snapshot) AS x(line)
         WHERE x.line #> '{deductibility,is_confirmed}' = 'false'::JSONB
           AND x.line #>> '{deductibility,source}' <> 'fee_cover'
           AND private.deductibility_in_force(
                 v_tenant_id, v_gift.legal_entity_id, (x.line ->> 'fund_id')::UUID) ->> 'source' <> 'built_in'
      );
      CONTINUE WHEN NOT pg_catalog.pg_try_advisory_xact_lock(
        pg_catalog.hashtextextended(v_gift.posted_gift_id::TEXT, 2681));
      BEGIN
        IF private.release_answered_receipt(v_tenant_id, v_gift.posted_gift_id, false) THEN
          v_released := v_released + 1;
        END IF;
      EXCEPTION WHEN OTHERS THEN
        RAISE WARNING 'release_answered_receipts skipped gift % (%): the next run tries it again',
          v_gift.posted_gift_id, SQLSTATE;
      END;
    END LOOP;
  END LOOP;
  PERFORM pg_catalog.set_config('app.current_tenant_id', v_tenant, true);

  RETURN v_released;
END;
$$;

-- One piece of Finance work for each gift whose receipt waits. It names no
-- amount and no answer.
CREATE FUNCTION private.receipt_answer_task()
RETURNS TRIGGER
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_key TEXT := 'receipt-answer:' || NEW.posted_gift_id::TEXT;
  v_now TIMESTAMPTZ := pg_catalog.clock_timestamp();
  v_donation UUID;
  v_task UUID;
BEGIN
  IF NEW.facts_version = 1 AND NEW.disclosure <> 'waiting' THEN
    RETURN NULL;
  END IF;

  SELECT t.id INTO v_task
    FROM public.mission_control_attention_items AS a
    JOIN public.mission_control_tasks AS t
      ON t.tenant_id = a.tenant_id
     AND t.id = a.task_id
   WHERE a.tenant_id = NEW.tenant_id
     AND a.dedupe_key = v_key
     AND t.status IN ('open', 'in_progress')
     FOR NO KEY UPDATE OF t;

  IF NEW.disclosure <> 'waiting' THEN
    UPDATE public.mission_control_tasks AS t
       SET status = 'completed', completed_at = v_now, updated_at = v_now
     WHERE t.tenant_id = NEW.tenant_id
       AND t.id = v_task;
    UPDATE public.mission_control_attention_items AS a
       SET status = 'resolved', resolved_at = v_now, updated_at = v_now
     WHERE a.tenant_id = NEW.tenant_id
       AND a.dedupe_key = v_key
       AND a.status <> 'resolved';
    RETURN NULL;
  END IF;

  SELECT g.donation_id INTO v_donation
    FROM public.posted_gifts AS g
   WHERE g.tenant_id = NEW.tenant_id
     AND g.id = NEW.posted_gift_id;

  IF v_task IS NULL THEN
    INSERT INTO public.mission_control_tasks (
      tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind
    )
    VALUES (
      NEW.tenant_id, 'Say what the donor received',
      'This gift is posted, and its receipt waits until staff say what the donor received in return. Open the gift and answer under "What the donor received". The receipt is then made by itself.',
      'open', 'high', 'contribution_operations', 'receipt_answer_missing', 'system'
    )
    RETURNING id INTO v_task;
    INSERT INTO public.mission_control_task_links (tenant_id, task_id, record_type, record_id, relationship)
    VALUES (NEW.tenant_id, v_task, 'contribution', v_donation::TEXT, 'receipt_answer_missing');
  END IF;

  INSERT INTO public.mission_control_attention_items AS a (
    tenant_id, task_id, dedupe_key, issue_type, urgency, summary, details, first_seen_at, last_seen_at
  )
  VALUES (
    NEW.tenant_id, v_task, v_key, 'receipt_answer_missing', 'high',
    'A receipt waits until you say what the donor received.',
    pg_catalog.jsonb_build_object('contributionId', v_donation), v_now, v_now
  )
  ON CONFLICT (tenant_id, dedupe_key) DO UPDATE
    SET status = CASE WHEN a.status = 'resolved' THEN 'open' ELSE a.status END,
        resolved_at = NULL,
        task_id = EXCLUDED.task_id,
        last_seen_at = v_now,
        updated_at = v_now;
  RETURN NULL;
END;
$$;

CREATE TRIGGER gift_receipt_facts_answer_task
  AFTER INSERT ON public.gift_receipt_facts
  FOR EACH ROW
  EXECUTE FUNCTION private.receipt_answer_task();

ALTER FUNCTION private.receipt_disclosure(TEXT, TEXT, TEXT, BIGINT, JSONB, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION private.receipt_file_template(public.gift_receipt_facts) OWNER TO postgres;
ALTER FUNCTION private.receipt_leaves_out_an_answer(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.answered_receipt_lines(public.gift_receipt_facts, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION private.release_answered_receipt(UUID, UUID, BOOLEAN) OWNER TO postgres;
ALTER FUNCTION private.release_receipt_of_answer(UUID, UUID) OWNER TO postgres;
ALTER FUNCTION private.release_answered_receipts(INTEGER) OWNER TO postgres;
ALTER FUNCTION private.receipt_answer_task() OWNER TO postgres;
REVOKE ALL ON FUNCTION private.receipt_disclosure(TEXT, TEXT, TEXT, BIGINT, JSONB, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.receipt_file_template(public.gift_receipt_facts)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.receipt_leaves_out_an_answer(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.answered_receipt_lines(public.gift_receipt_facts, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.release_answered_receipt(UUID, UUID, BOOLEAN)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.release_receipt_of_answer(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.release_answered_receipts(INTEGER)
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.receipt_answer_task()
  FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.release_receipt_of_answer(UUID, UUID) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.answered_receipt_lines(public.gift_receipt_facts, BOOLEAN) TO tenant_guard;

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
  -- A gift that had a receipt before the statement existed keeps its layout. An
  -- answer without a line makes a first version wait, and a later one only when
  -- the gift waited before.
  NEW.disclosure := CASE WHEN prior.disclosure='older' THEN 'older'
    ELSE private.receipt_disclosure(NEW.issuer_country_code,NEW.currency,NEW.fact_reason,NEW.total_amount_cents,NEW.lines_snapshot,
      (prior.id IS NULL OR EXISTS (
        SELECT 1 FROM public.gift_receipt_facts w
         WHERE w.tenant_id=NEW.tenant_id AND w.posted_gift_id=NEW.posted_gift_id AND w.disclosure='waiting'))
      AND private.receipt_leaves_out_an_answer(NEW.tenant_id,NEW.posted_gift_id)) END;
  NEW.dating_fact_id := NULL;
  NEW.dating_fact_revision := NULL;
  NEW.dating_fact_source_digest := NULL;
  SELECT d.id,d.revision,d.source_digest
    INTO NEW.dating_fact_id,NEW.dating_fact_revision,NEW.dating_fact_source_digest
    FROM public.contribution_dating_facts d
   WHERE d.tenant_id=NEW.tenant_id AND d.posted_gift_id=NEW.posted_gift_id
   ORDER BY d.revision DESC LIMIT 1;
  RETURN NEW;
END $function$;

CREATE OR REPLACE FUNCTION private.gift_receipt_files_seed()
RETURNS trigger
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER
SET search_path = ''
SET lock_timeout = '1s'
AS $$
BEGIN
  IF NEW.fact_reason = 'void' OR private.receipt_file_template(NEW) IS NULL THEN
    RETURN NULL;
  END IF;

  BEGIN
    INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version)
    VALUES (NEW.tenant_id, NEW.id, private.receipt_file_template(NEW))
    ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;
  EXCEPTION WHEN OTHERS THEN
    RAISE WARNING 'gift_receipt_files_seed skipped facts row % (%): the next claim seeds it', NEW.id, SQLSTATE;
  END;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION private.receipt_file_admitted(r public.gift_receipt_files)
RETURNS boolean
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_facts public.gift_receipt_facts%ROWTYPE;
  v_source record;
BEGIN
  SELECT f.* INTO v_facts
    FROM public.gift_receipt_facts AS f
   WHERE (f.tenant_id, f.id) = (r.tenant_id, r.facts_id);

  IF NOT FOUND
     OR v_facts.fact_reason = 'void'
     OR r.template_version IS DISTINCT FROM private.receipt_file_template(v_facts) THEN
    RETURN false;
  END IF;

  SELECT s.decision, s.facts_id INTO v_source
    FROM private.current_receipt_source(r.tenant_id, v_facts.posted_gift_id) AS s;

  RETURN (v_source.decision = 'current' AND v_source.facts_id = r.facts_id)
      OR (
           v_source.decision = 'unsafe_projection'
           AND NOT EXISTS (
                 SELECT 1
                   FROM public.gift_receipt_facts AS n
                  WHERE n.tenant_id = r.tenant_id
                    AND n.posted_gift_id = v_facts.posted_gift_id
                    AND n.facts_version > v_facts.facts_version
               )
         );
END;
$$;

CREATE OR REPLACE FUNCTION private.receipt_target_admission(p_tenant uuid, p_facts uuid)
RETURNS TABLE(
  posted_gift_id uuid,
  staged_gift_id uuid,
  donor_id uuid,
  facts_version integer,
  is_head boolean,
  head_void boolean,
  decision text,
  is_current boolean,
  file_id uuid,
  template_version integer,
  sha256 text
)
LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
DECLARE
  fact public.gift_receipt_facts%ROWTYPE;
  head public.gift_receipt_facts%ROWTYPE;
  src record;
BEGIN
  SELECT f.* INTO fact
    FROM public.gift_receipt_facts f
   WHERE (f.tenant_id, f.id) = (p_tenant, p_facts);
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT f.* INTO head
    FROM public.gift_receipt_facts f
   WHERE (f.tenant_id, f.posted_gift_id) = (p_tenant, fact.posted_gift_id)
   ORDER BY f.facts_version DESC
   LIMIT 1;
  SELECT g.staged_gift_id, s.donor_id
    INTO staged_gift_id, donor_id
    FROM public.posted_gifts g
    LEFT JOIN public.staged_gifts s ON (s.tenant_id, s.id) = (g.tenant_id, g.staged_gift_id)
   WHERE (g.tenant_id, g.id) = (p_tenant, fact.posted_gift_id);
  posted_gift_id := fact.posted_gift_id;
  facts_version := fact.facts_version;
  is_head := head.id = fact.id;
  head_void := head.fact_reason = 'void';
  is_current := false;
  IF is_head THEN
    SELECT s.decision::text AS decision, s.facts_id
      INTO src
      FROM private.current_receipt_source(p_tenant, fact.posted_gift_id) s;
    decision := src.decision;
    is_current := src.decision = 'current' AND src.facts_id = fact.id;
  END IF;
  IF is_current THEN
    SELECT r.id, r.template_version, r.sha256
      INTO file_id, template_version, sha256
      FROM public.gift_receipt_files r
     WHERE (r.tenant_id, r.facts_id) = (p_tenant, fact.id)
       AND r.status = 'ready'
       AND r.sha256 IS NOT NULL
       AND r.template_version = private.receipt_file_template(fact)
       AND private.receipt_file_admitted(r)
     ORDER BY r.id
     LIMIT 1;
  END IF;
  RETURN NEXT;
END $$;

CREATE OR REPLACE FUNCTION private.current_receipt_file_projection(
  p_tenant uuid,
  p_gift uuid
)
RETURNS TABLE(
  posted_gift_id uuid,
  donor_id uuid,
  source_decision private.receipt_source_decision,
  file_state text,
  pending_reason text,
  facts_id uuid,
  facts_version integer,
  receipt_number bigint,
  template_version integer,
  file_id uuid,
  file_status text,
  claimed_at timestamptz,
  receipt_file_reissue_pending boolean,
  storage_key text,
  sha256 text,
  byte_size bigint,
  requires_projection_check boolean,
  expected_projection_digests text[]
)
LANGUAGE plpgsql
STABLE
PARALLEL UNSAFE
SECURITY INVOKER
SET search_path = ''
AS $function$
DECLARE
  v_gift public.posted_gifts%ROWTYPE;
  v_head public.gift_receipt_facts%ROWTYPE;
  v_source record;
  v_template integer;
  v_file public.gift_receipt_files%ROWTYPE;
  v_proof record;
  v_obj record;
BEGIN
  SELECT g.*
    INTO v_gift
    FROM public.posted_gifts AS g
   WHERE (g.tenant_id, g.id) = (p_tenant, p_gift);

  IF NOT FOUND THEN
    RETURN;
  END IF;

  SELECT f.*
    INTO v_head
    FROM public.gift_receipt_facts AS f
   WHERE (f.tenant_id, f.posted_gift_id) = (p_tenant, p_gift)
   ORDER BY f.facts_version DESC
   LIMIT 1;

  SELECT s.decision, s.facts_id, s.facts_version
    INTO v_source
    FROM private.current_receipt_source(p_tenant, p_gift) AS s;

  posted_gift_id := v_gift.id;
  donor_id := v_gift.donor_id;
  source_decision := v_source.decision;
  pending_reason := NULL;
  facts_id := NULL;
  facts_version := NULL;
  receipt_number := NULL;
  template_version := NULL;
  file_id := NULL;
  file_status := NULL;
  claimed_at := NULL;
  receipt_file_reissue_pending := false;
  storage_key := NULL;
  sha256 := NULL;
  byte_size := NULL;
  requires_projection_check := true;
  expected_projection_digests := ARRAY[]::text[];

  IF v_source.decision IN (
    'out_of_scope',
    'issuer_not_supported',
    'issuer_tax_id_missing',
    'donor_legal_name_missing',
    'withdrawn'
  ) THEN
    file_state := 'not_due';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_source.decision IS NULL
     OR v_source.decision NOT IN ('current', 'pending_reissue', 'unsafe_projection')
     OR v_head.id IS NULL
     OR (v_source.decision = 'current' AND
         (v_source.facts_id, v_source.facts_version) IS DISTINCT FROM (v_head.id, v_head.facts_version)) THEN
    file_state := 'unavailable';
    pending_reason := CASE WHEN v_source.decision = 'missing_facts' THEN 'missing_facts' ELSE 'inconsistent' END;
    IF v_head.id IS NOT NULL AND v_head.donor_id = v_gift.donor_id THEN
      facts_id := v_head.id;
      facts_version := v_head.facts_version;
      receipt_number := v_head.receipt_number;
    END IF;
    RETURN NEXT;
    RETURN;
  END IF;

  facts_id := v_head.id;
  facts_version := v_head.facts_version;
  receipt_number := v_head.receipt_number;
  v_template := private.receipt_file_template(v_head);
  template_version := v_template;

  SELECT r.*
    INTO v_file
    FROM public.gift_receipt_files AS r
   WHERE (r.tenant_id, r.facts_id, r.template_version) = (p_tenant, v_head.id, v_template);

  IF FOUND THEN
    file_id := v_file.id;
    file_status := v_file.status;
    claimed_at := v_file.claimed_at;
  END IF;

  IF v_source.decision = 'pending_reissue' THEN
    file_state := 'reissuing';
    pending_reason := 'awaiting_safe_reissue';
    receipt_file_reissue_pending := true;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_template IS NULL THEN
    file_state := 'pending';
    pending_reason := 'awaiting_answer';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_file.id IS NULL THEN
    IF v_template > 1 AND EXISTS (
      SELECT 1
        FROM public.gift_receipt_files AS old_r
       WHERE old_r.tenant_id = p_tenant
         AND old_r.facts_id = v_head.id
         AND old_r.template_version < v_template
         AND old_r.status = 'ready'
    ) THEN
      file_state := 'unavailable';
      pending_reason := 'template_unknown';
      RETURN NEXT;
      RETURN;
    END IF;

    file_state := 'pending';
    pending_reason := 'awaiting_render';
    RETURN NEXT;
    RETURN;
  END IF;

  IF public.receipt_file_reissue_pending(v_file) IS TRUE THEN
    file_state := 'reissuing';
    pending_reason := 'awaiting_safe_reissue';
    receipt_file_reissue_pending := true;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_file.status = 'ready'
     AND v_file.storage_key IS NOT NULL
     AND v_file.sha256 IS NOT NULL
     AND v_file.byte_size IS NOT NULL
     AND v_file.byte_size > 0 THEN
    SELECT pr.has_target_ref, pr.missing_fund_ref, pr.expected_digests
      INTO v_proof
      FROM private.receipt_file_projection_proof(p_tenant, v_head.lines_snapshot) AS pr;

    IF v_proof.missing_fund_ref OR pg_catalog.cardinality(v_proof.expected_digests) = 0 THEN
      file_state := 'reissuing';
      pending_reason := 'awaiting_safe_reissue';
      receipt_file_reissue_pending := true;
      RETURN NEXT;
      RETURN;
    END IF;

    SELECT o.id,
           COALESCE(
             pg_catalog.to_jsonb(o)->'user_metadata'->>'receiptProjection',
             o.metadata->>'receiptProjection'
           ) AS printed_projection,
           o.metadata->>'size' AS stored_size
      INTO v_obj
      FROM storage.objects AS o
     WHERE o.bucket_id = 'gift-files'
       AND o.name COLLATE "C" = v_file.storage_key;

    IF NOT FOUND OR v_obj.stored_size IS DISTINCT FROM v_file.byte_size::text THEN
      file_state := 'unavailable';
      pending_reason := 'storage_unavailable';
      RETURN NEXT;
      RETURN;
    END IF;

    IF (v_obj.printed_projection IS NULL AND v_proof.has_target_ref)
       OR (
         v_obj.printed_projection IS NOT NULL
         AND NOT (v_obj.printed_projection = ANY(v_proof.expected_digests))
       ) THEN
      file_state := 'reissuing';
      pending_reason := 'awaiting_safe_reissue';
      receipt_file_reissue_pending := true;
      RETURN NEXT;
      RETURN;
    END IF;

    file_state := 'ready';
    pending_reason := NULL;
    storage_key := v_file.storage_key;
    sha256 := v_file.sha256;
    byte_size := v_file.byte_size;
    requires_projection_check := v_proof.has_target_ref;
    expected_projection_digests := v_proof.expected_digests;
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_file.status = 'rendering' THEN
    file_state := 'pending';
    pending_reason := 'awaiting_render';
    RETURN NEXT;
    RETURN;
  END IF;

  IF v_file.pending_reason IN ('render_failed', 'template_unknown', 'renderer_not_configured') THEN
    file_state := 'unavailable';
    pending_reason := v_file.pending_reason;
    RETURN NEXT;
    RETURN;
  END IF;

  file_state := 'pending';
  pending_reason := COALESCE(v_file.pending_reason, 'awaiting_render');
  RETURN NEXT;
END;
$function$;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_claim(p_limit integer, p_max_template integer, p_claimed uuid[])
RETURNS jsonb
LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_rows JSONB;
  v_next RECORD;
  v_row public.gift_receipt_files%ROWTYPE;
  v_ids UUID[] := '{}';
  v_due BIGINT := 0;
  v_oldest_due_seconds BIGINT;
  v_put_off INTEGER := 0;
  v_examined INTEGER := 0;
BEGIN
  IF p_limit IS NULL OR p_limit < 0 OR p_limit > 25 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_limit must be between 0 and 25'
      USING ERRCODE = '22023';
  END IF;

  IF p_max_template IS NULL OR p_max_template < 1 OR p_max_template > 4 THEN
    RAISE EXCEPTION 'gift_receipt_file_claim: p_max_template must be between 1 and 4'
      USING ERRCODE = '22023';
  END IF;

  IF p_limit > 0 THEN
    PERFORM private.process_receipt_reissues(p_limit);

    IF COALESCE(pg_catalog.cardinality(p_claimed), 0) = 0 THEN
      PERFORM private.release_answered_receipts(200);

      INSERT INTO public.gift_receipt_files (tenant_id, facts_id, template_version)
      SELECT f.tenant_id, f.id, private.receipt_file_template(f)
        FROM public.gift_receipt_facts AS f
       WHERE f.fact_reason <> 'void'
         AND private.receipt_file_template(f) IS NOT NULL
         AND NOT EXISTS (
               SELECT 1
                 FROM public.gift_receipt_files AS r
                WHERE r.tenant_id = f.tenant_id
                  AND r.facts_id = f.id
                  AND (r.status = 'ready'
                       OR r.template_version = private.receipt_file_template(f))
             )
         AND NOT EXISTS (
               SELECT 1
                 FROM public.gift_receipt_facts AS n
                WHERE n.tenant_id = f.tenant_id
                  AND n.posted_gift_id = f.posted_gift_id
                  AND n.facts_version > f.facts_version
             )
       ORDER BY f.created_at, f.id
       LIMIT 200
      ON CONFLICT ON CONSTRAINT gift_receipt_files_facts_template_key DO NOTHING;
    END IF;

    UPDATE public.gift_receipt_files AS r
       SET status = 'pending',
           pending_reason = 'render_failed',
           claim_token = NULL,
           claimed_at = NULL,
           updated_at = pg_catalog.now()
     WHERE r.status = 'rendering'
       AND r.claimed_at < pg_catalog.now() - INTERVAL '10 minutes'
       AND r.attempts >= 3
       AND (
             r.attempts >= 6
             OR NOT EXISTS (
                  SELECT 1
                    FROM storage.objects AS o
                   WHERE o.bucket_id = 'gift-files'
                     AND o.name = r.storage_key
                )
           );
  END IF;

  FOR v_next IN
    SELECT q.id, q.version, q.due, q.oldest_due_seconds
      FROM (
        SELECT r.id,
               r.xmin AS version,
               (r.attempts = 0 AND r.next_attempt_at IS NOT NULL) AS refused,
               COALESCE(r.next_attempt_at, r.created_at) AS claimable_at,
               r.created_at,
               COALESCE(taken.files, 0)
                 + pg_catalog.row_number() OVER (
                     PARTITION BY r.tenant_id
                     ORDER BY (r.attempts = 0 AND r.next_attempt_at IS NOT NULL),
                              COALESCE(r.next_attempt_at, r.created_at),
                              r.created_at,
                              r.id
                   ) AS turn,
               pg_catalog.count(*) OVER () AS due,
               pg_catalog.floor(EXTRACT(EPOCH FROM
                 pg_catalog.statement_timestamp() - pg_catalog.min(r.created_at) OVER ()
               ))::bigint AS oldest_due_seconds
          FROM public.gift_receipt_files AS r
          JOIN public.gift_receipt_facts AS f
            ON f.tenant_id = r.tenant_id
           AND f.id = r.facts_id
          LEFT JOIN (
            SELECT c.tenant_id, pg_catalog.count(*) AS files
              FROM public.gift_receipt_files AS c
             WHERE c.id = ANY (p_claimed)
             GROUP BY c.tenant_id
          ) AS taken
            ON taken.tenant_id = r.tenant_id
         WHERE r.status <> 'ready'
           AND f.fact_reason <> 'void'
           AND r.template_version = private.receipt_file_template(f)
           AND r.template_version <= p_max_template
           AND NOT EXISTS (SELECT 1 FROM private.receipt_reissues q
                            WHERE q.tenant_id=f.tenant_id AND q.previous_facts_id=f.id)
           AND (r.next_attempt_at IS NULL OR r.next_attempt_at <= pg_catalog.clock_timestamp())
           AND (
                 r.status = 'pending'
                 OR r.claimed_at < pg_catalog.now() - INTERVAL '10 minutes'
               )
           AND (
                 (
                   r.attempts < 3
                   AND (
                         r.status = 'rendering'
                         OR r.pending_reason IN ('awaiting_render', 'renderer_not_configured')
                       )
                 )
                 OR (
                      r.status = 'rendering'
                      AND r.attempts < 6
                      AND EXISTS (
                            SELECT 1
                              FROM storage.objects AS o
                             WHERE o.bucket_id = 'gift-files'
                               AND o.name = r.storage_key
                          )
                    )
               )
           AND NOT EXISTS (
                 SELECT 1
                   FROM public.gift_receipt_facts AS n
                  WHERE n.tenant_id = f.tenant_id
                    AND n.posted_gift_id = f.posted_gift_id
                    AND n.facts_version > f.facts_version
               )
      ) AS q
     ORDER BY q.turn, q.refused, q.claimable_at, q.created_at, q.id
  LOOP
    v_due := v_next.due;
    v_oldest_due_seconds := v_next.oldest_due_seconds;

    EXIT WHEN pg_catalog.cardinality(v_ids) >= p_limit
           OR v_examined >= p_limit + 64;

    SELECT r.*
      INTO v_row
      FROM public.gift_receipt_files AS r
     WHERE r.id = v_next.id
       AND r.xmin = v_next.version
       FOR UPDATE SKIP LOCKED;

    CONTINUE WHEN NOT FOUND;

    v_examined := v_examined + 1;

    IF private.receipt_file_admitted(v_row) THEN
      v_ids := v_ids || v_row.id;
    ELSE
      UPDATE public.gift_receipt_files AS r
         SET next_attempt_at = pg_catalog.now() + INTERVAL '30 minutes',
             updated_at = pg_catalog.now()
       WHERE r.id = v_row.id;
      v_put_off := v_put_off + 1;
    END IF;
  END LOOP;

  WITH claimed AS (
    UPDATE public.gift_receipt_files AS r
       SET status = 'rendering',
           pending_reason = NULL,
           claim_token = pg_catalog.gen_random_uuid(),
           claimed_at = pg_catalog.now(),
           attempts = r.attempts + 1,
           updated_at = pg_catalog.now(),
           prior_delivery_event_id = CASE
             WHEN r.template_version >= 2 AND r.prior_delivery_checked_at IS NULL
               THEN private.receipt_prior_delivery_event(r.tenant_id, r.facts_id)
             ELSE r.prior_delivery_event_id
           END,
           prior_delivery_checked_at = CASE
             WHEN r.template_version >= 2 AND r.prior_delivery_checked_at IS NULL
               THEN pg_catalog.clock_timestamp()
             ELSE r.prior_delivery_checked_at
           END
     WHERE r.id = ANY (v_ids)
    RETURNING r.id, r.tenant_id, r.facts_id, r.template_version, r.storage_key,
              r.claim_token, r.attempts, r.created_at, r.prior_delivery_event_id
  )
  SELECT COALESCE(
           pg_catalog.jsonb_agg(
             pg_catalog.jsonb_build_object(
               'id', c.id,
               'tenant_id', c.tenant_id,
               'template_version', c.template_version,
               'storage_key', c.storage_key,
               'claim_token', c.claim_token,
               'attempt', c.attempts,
               'stored', EXISTS (
                 SELECT 1
                   FROM storage.objects AS o
                  WHERE o.bucket_id = 'gift-files'
                    AND o.name = c.storage_key
               ),
               'facts', pg_catalog.jsonb_build_object(
                 'receipt_number', f.receipt_number,
                 'facts_version', f.facts_version,
                 'fact_reason', f.fact_reason,
                 'donor_legal_name', f.donor_legal_name,
                 'donor_address', f.donor_address,
                 'issuer_legal_name', f.issuer_legal_name,
                 'issuer_country_code', f.issuer_country_code,
                 'issuer_tax_id', f.issuer_tax_id,
                 'currency', f.currency,
                 'gift_date', f.gift_date,
                 'total_amount_cents', f.total_amount_cents,
                 'tax_deductible_amount_cents', f.tax_deductible_amount_cents,
                 'issued_at', f.issued_at
               ),
               'lines', (
                 SELECT COALESCE(
                          pg_catalog.jsonb_agg(
                            pg_catalog.jsonb_build_object(
                              'line_number', (e.line ->> 'line_number')::INTEGER,
                              'amount_cents', (e.line ->> 'amount_cents')::BIGINT,
                              'kind', CASE
                                        WHEN e.line ->> 'missionary_id' IS NOT NULL
                                          OR fd.missionary_id IS NOT NULL THEN 'worker'
                                        WHEN COALESCE((e.line ->> 'is_fee_cover')::BOOLEAN, false) THEN 'fee'
                                        ELSE 'organization'
                                      END,
                              'name', CASE
                                        WHEN e.line ->> 'missionary_id' IS NOT NULL
                                          THEN private.receipt_worker_label(c.tenant_id,(e.line ->> 'missionary_id')::uuid,e.line ->> 'label')
                                        WHEN fd.missionary_id IS NOT NULL
                                          THEN private.worker_published_name(c.tenant_id, fd.missionary_id)
                                        ELSE e.line ->> 'label'
                                      END,
                              'restriction_class', CASE
                                                     WHEN e.line ->> 'missionary_id' IS NOT NULL
                                                       OR fd.missionary_id IS NOT NULL
                                                       OR COALESCE((e.line ->> 'is_fee_cover')::BOOLEAN, false) THEN NULL
                                                     WHEN e.line ? 'restriction_class' THEN e.line ->> 'restriction_class'
                                                     WHEN fd.fund_kind = 'organization' THEN fd.restriction_class
                                                     ELSE NULL
                                                   END
                            ) || CASE
                                   WHEN c.template_version >= 3 THEN pg_catalog.jsonb_build_object(
                                     'statement', pg_catalog.jsonb_build_object(
                                       'source', e.line #> '{deductibility,source}',
                                       'holder', CASE
                                                   WHEN e.line #> '{deductibility,is_shared}' = 'true'::JSONB THEN 'shared'
                                                   WHEN e.line #>> '{deductibility,source}' = 'fund'
                                                     THEN 'fund:' || (e.line ->> 'fund_id')
                                                   ELSE 'line:' || (e.line ->> 'line_number')
                                                 END,
                                       'policy', e.line #> '{deductibility,deductibility_policy}',
                                       'value_cents', e.line #> '{deductibility,goods_services_fmv}',
                                       'received', e.line #> '{deductibility,quid_pro_quo}',
                                       'item', e.line #> '{deductibility,in_kind_description}',
                                       'is_confirmed', e.line #> '{deductibility,is_confirmed}'
                                     )
                                   )
                                   ELSE '{}'::JSONB
                                 END
                            ORDER BY (e.line ->> 'line_number')::INTEGER
                          ),
                          '[]'::JSONB
                        )
                   FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS e(line)
                   LEFT JOIN public.funds AS fd
                     ON fd.tenant_id = c.tenant_id
                    AND fd.id = NULLIF(e.line ->> 'fund_id', '')::UUID
               )
             ) || CASE
                    WHEN c.template_version >= 2
                      THEN pg_catalog.jsonb_build_object('replaces_prior', c.prior_delivery_event_id IS NOT NULL)
                    ELSE '{}'::JSONB
                  END || CASE
                    WHEN c.template_version >= 3
                      THEN pg_catalog.jsonb_build_object('follows_a_receipt', EXISTS (
                        SELECT 1
                          FROM public.gift_receipt_facts AS p
                          JOIN public.gift_receipt_files AS r
                            ON r.tenant_id = p.tenant_id
                           AND r.facts_id = p.id
                         WHERE p.tenant_id = f.tenant_id
                           AND p.posted_gift_id = f.posted_gift_id
                           AND p.facts_version < f.facts_version
                           AND r.status = 'ready'
                      ))
                    ELSE '{}'::JSONB
                  END
             ORDER BY c.created_at, c.id
           ),
           '[]'::JSONB
         )
    INTO v_rows
    FROM claimed AS c
    JOIN public.gift_receipt_facts AS f
      ON f.tenant_id = c.tenant_id
     AND f.id = c.facts_id;

  RETURN pg_catalog.jsonb_build_object(
    'rows', v_rows,
    'put_off', v_put_off,
    'due', v_due,
    'oldest_due_seconds', v_oldest_due_seconds
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.gift_receipt_file_hold()
 RETURNS jsonb
 LANGUAGE plpgsql
 VOLATILE PARALLEL UNSAFE
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_held INTEGER;
BEGIN
  PERFORM private.process_receipt_reissues(10);
  PERFORM private.release_answered_receipts(200);
  UPDATE public.gift_receipt_files AS r
     SET pending_reason = 'renderer_not_configured',
         updated_at = pg_catalog.now()
   WHERE r.status = 'pending'
     AND r.pending_reason = 'awaiting_render'
     AND private.receipt_file_admitted(r);
  GET DIAGNOSTICS v_held = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('held', v_held);
END;
$function$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.set_gift_line_deductibility(
  p_tenant_id UUID,
  p_line_id UUID,
  p_answer JSONB,
  p_reason TEXT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_answer JSONB;
  v_reason TEXT;
  v_before JSONB;
  v_donation UUID;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.apply_corrections');
  v_answer := private.read_deductibility_answer(p_answer);
  v_reason := private.read_deductibility_reason(p_reason);

  SELECT l.donation_id,
         private.deductibility_answer(
           l.deductibility_policy, l.goods_services_fmv, l.quid_pro_quo, l.in_kind_description)
    INTO v_donation, v_before
    FROM public.donation_intake_lines AS l
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.id = p_line_id
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'gift_line_not_found' USING ERRCODE = 'P0002';
  END IF;

  UPDATE public.donation_intake_lines AS l
     SET deductibility_policy = v_answer ->> 'deductibility_policy',
         goods_services_fmv = (v_answer ->> 'goods_services_fmv')::BIGINT,
         quid_pro_quo = v_answer ->> 'quid_pro_quo',
         in_kind_description = v_answer ->> 'in_kind_description'
   WHERE l.tenant_id = v_ctx.tenant_id
     AND l.id = p_line_id;

  PERFORM private.log_deductibility(
    v_ctx, 'gift_line_deductibility_set', 'donation_intake_line', p_line_id,
    pg_catalog.jsonb_build_object(
      'donation_id', v_donation, 'before', v_before, 'after', v_answer, 'reason', v_reason));

  PERFORM private.release_receipt_of_answer(v_ctx.tenant_id, v_donation);

  RETURN pg_catalog.jsonb_build_object(
    'tenant_id', v_ctx.tenant_id, 'line_id', p_line_id, 'donation_id', v_donation, 'answer', v_answer);
END;
$$;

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
             'is_waiting', r.disclosure = 'waiting',
             'states_answers', r.disclosure = 'stated',
             'is_before_current_answer', r.uses_answers AND r.differs,
             'leaves_out_an_answer', r.uses_answers AND r.leaves_out
           )
      FROM (
        SELECT f.receipt_number, f.facts_version, f.issued_at, f.disclosure,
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
                          OR (c.frozen ->> 'source' = 'built_in') <> (c.current_answer ->> 'source' = 'built_in')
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
                              -- The answers of the changed lines spoke for this
                              -- one: what they say now.
                              WHEN own.is_confirmed IS FALSE
                                   AND x.line #>> '{deductibility,source}' = 'line'
                                   AND x.line #> '{deductibility,is_confirmed}' = 'true'::JSONB
                                THEN private.answered_receipt_lines(f, true) -> (x.n - 1)::INTEGER -> 'deductibility'
                              WHEN own.answer IS NOT NULL THEN pg_catalog.jsonb_build_object(
                                'source', 'line', 'answer', own.answer)
                              WHEN pl.is_fee_cover THEN '{"source": "fee_cover", "answer": null}'::JSONB
                              ELSE private.deductibility_in_force(
                                g.tenant_id, g.legal_entity_id, (x.line ->> 'fund_id')::UUID)
                            END AS current_answer
                       FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) WITH ORDINALITY AS x(line, n)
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
               ) AND EXISTS (
                 SELECT 1
                   FROM pg_catalog.jsonb_array_elements(f.lines_snapshot) AS x(line)
                  WHERE x.line #>> '{deductibility,is_confirmed}' = 'false'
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

-- Only staff who can give the answer see that a receipt waits for it.
ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred','payment_unmatched','payment_refund_review','payment_dispute',
                            'recurring_request_unconfirmed','receipt_answer_missing')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections')))
    AND (issue_type NOT IN ('payment_account_disconnected','payment_account_restricted')
         OR (SELECT authz.assignment_holds('payments.manage_account'))));

NOTIFY pgrst, 'reload schema';
COMMIT;
