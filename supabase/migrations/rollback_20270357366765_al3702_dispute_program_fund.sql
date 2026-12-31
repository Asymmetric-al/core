-- Rollback of 20270357366765_al3702_dispute_program_fund.sql. Operator use only; the
-- migration runner never applies it. Run it only while that migration is the newest
-- applied. Keep the reader that accepts both dispute fields until this rollback restores
-- of_one_worker. It restores the bodies that 20261202020000, 20270357311000, 20270357366130 and
-- 20270357366674 gave the functions this migration replaced, and drops its four new
-- ones. It touches no row.
-- An opening that was approved with such a share keeps its line and its entry. A package
-- that isn't approved yet is saved as it was and becomes incomplete: the restored code
-- answers fund_of_one_worker for the share, and those books can't open while the dispute
-- is open.

BEGIN;
SET LOCAL lock_timeout = '5s';

DROP FUNCTION private.native_package_disputes(UUID, UUID, JSONB);
DROP FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[]);
DROP FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]);

DO $refund_correction$
DECLARE
  v_body TEXT := pg_catalog.pg_get_functiondef(
    'public.converge_contribution_refund_attempt_locked(uuid,uuid,jsonb,uuid)'::REGPROCEDURE);
  v_old TEXT := $old$failed_at = CASE WHEN v_next_status IN ('failed', 'canceled', 'local_update_failed') THEN v_now ELSE NULL END$old$;
  v_new TEXT := $new$failed_at = CASE WHEN v_next_status IN ('failed', 'canceled') THEN v_now ELSE NULL END$new$;
BEGIN
  IF pg_catalog.length(v_body) - pg_catalog.length(pg_catalog.replace(v_body, v_old, ''))
       <> pg_catalog.length(v_old) THEN
    RAISE EXCEPTION 'Expected one refund failure date in public.converge_contribution_refund_attempt_locked';
  END IF;
  EXECUTE pg_catalog.replace(v_body, v_old, v_new);
END;
$refund_correction$;

DO $staff_date$
DECLARE
  v_body TEXT := pg_catalog.pg_get_functiondef(
    'private.accounting_gift_changes_since(uuid,uuid,date)'::REGPROCEDURE);
  v_change RECORD;
BEGIN
  FOR v_change IN SELECT c.old_text, c.new_text FROM (VALUES
    ('((private.staff_refund_outcome_at(a) AT TIME ZONE v_zone)::DATE >= p_from) IS NOT FALSE',
     '(a.finalized_at AT TIME ZONE v_zone)::DATE >= p_from'),
    ('EXISTS (SELECT 1 FROM private.gift_refund_answers(r) AS q WHERE q.has_left)',
     'private.gift_refund_made_at(r) IS NOT NULL')
  ) AS c(old_text, new_text) LOOP
    IF pg_catalog.length(v_body) - pg_catalog.length(pg_catalog.replace(v_body, v_change.old_text, ''))
         <> pg_catalog.length(v_change.old_text) THEN
      RAISE EXCEPTION 'private.accounting_gift_changes_since must hold this text once: %', v_change.old_text;
    END IF;
    v_body := pg_catalog.replace(v_body, v_change.old_text, v_change.new_text);
  END LOOP;
  EXECUTE v_body;
END;
$staff_date$;

CREATE OR REPLACE FUNCTION private.gift_refund_answers(p_refund private.gift_refunds)
RETURNS TABLE (
  told_at TIMESTAMPTZ,
  made_at TIMESTAMPTZ,
  status TEXT,
  has_left BOOLEAN,
  left_at TIMESTAMPTZ,
  had_waited BOOLEAN
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- The money of a refund has left when the provider says it succeeded or names the
  -- change of the balance, also in the message that it failed after that. A refund found
  -- by asking the provider has no message, only the answer kept with the request of staff.
  -- That one names the day the money left, unless it was kept before Core asked for it. A
  -- message names what it changed as it was before: a refund whose money hadn't left yet
  -- had waited.
  SELECT m.told_at, private.provider_time(m.refund -> 'created'), m.refund ->> 'status',
         (m.refund ->> 'status' = 'succeeded'
           OR m.refund ->> 'balance_transaction' IS NOT NULL
           OR m.refund ->> 'failure_balance_transaction' IS NOT NULL) IS TRUE,
         private.provider_time(m.left_on),
         ((m.refund || m.before) ->> 'balance_transaction' IS NULL
           AND (pg_catalog.jsonb_exists(m.before, 'balance_transaction')
             OR m.before ->> 'status' IN ('pending', 'requires_action'))) IS TRUE
    FROM (
      SELECT e.raw_payload #> '{data,object}' AS refund, e.event_created_at AS told_at,
             e.raw_payload #> '{data,previous_attributes}' AS before, NULL::JSONB AS left_on
        FROM public.stripe_connect_events AS e
       WHERE e.tenant_id = p_refund.tenant_id
         AND e.provider_account_id = p_refund.account
         AND e.livemode = p_refund.livemode
         AND (e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.refund%')
         AND e.raw_payload #>> '{data,object,id}' = p_refund.refund_id
      UNION ALL
      SELECT l.refund, e.event_created_at, NULL, NULL
        FROM public.stripe_connect_events AS e
       CROSS JOIN LATERAL pg_catalog.jsonb_array_elements(
         CASE WHEN pg_catalog.jsonb_typeof(e.raw_payload #> '{data,object,refunds,data}') = 'array'
           THEN e.raw_payload #> '{data,object,refunds,data}'
           ELSE '[]'::JSONB END) AS l(refund)
       WHERE e.tenant_id = p_refund.tenant_id
         AND e.id IN (p_refund.first_event_id, p_refund.last_event_id,
                      p_refund.signed_success_event_id, p_refund.total_success_event_id,
                      p_refund.earliest_failure_event_id)
         AND e.event_type = 'charge.refunded'
         AND l.refund ->> 'id' = p_refund.refund_id
      UNION ALL
      SELECT v.read_answer -> 'refund', (v.read_answer ->> 'observed_at')::TIMESTAMPTZ,
             NULL, v.read_answer #> '{refund,balance_transaction_created}'
        FROM private.posted_refund_reservations AS v
       WHERE v.tenant_id = p_refund.tenant_id
         AND v.donation_id = p_refund.donation_id
         AND v.refund_id = p_refund.refund_id
         AND v.read_answer #>> '{refund,id}' = p_refund.refund_id
    ) AS m;
$$;

ALTER FUNCTION private.gift_refund_answers(private.gift_refunds) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_refund_answers(private.gift_refunds)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.gift_refund_made_at(p_refund private.gift_refunds)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- Until its money has left, a refund can wait for weeks, as when the balance is too
  -- low. The day the provider itself names comes first. One that waited counts from the
  -- first message that says the money had left. Any other counts from the day the provider
  -- made it or, without that, from the first message that spoke of it.
  SELECT CASE
           WHEN pg_catalog.count(a.left_at) > 0 THEN pg_catalog.min(a.left_at)
           WHEN pg_catalog.bool_and(a.has_left AND NOT a.had_waited)
             THEN LEAST(pg_catalog.min(a.made_at), pg_catalog.min(a.told_at))
           ELSE pg_catalog.min(a.told_at) FILTER (WHERE a.has_left)
         END
    FROM private.gift_refund_answers(p_refund) AS a
   WHERE a.has_left OR a.status IN ('pending', 'requires_action');
$$;

ALTER FUNCTION private.gift_refund_made_at(private.gift_refunds) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_refund_made_at(private.gift_refunds)
  FROM PUBLIC, anon, authenticated, service_role;

CREATE OR REPLACE FUNCTION private.gift_change_happened_at(p_entry public.posted_gift_entries)
RETURNS TIMESTAMPTZ
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
AS $$
  -- effective_at is when Core wrote the entry down. That is the day of what staff
  -- corrected. A refund or a dispute happened at the provider, on its day.
  SELECT LEAST(p_entry.effective_at, CASE
    WHEN p_entry.entry_kind IN ('refund_reversal', 'refund_reinstatement') THEN (
      SELECT CASE p_entry.entry_kind
               WHEN 'refund_reversal' THEN private.gift_refund_made_at(r)
               ELSE private.gift_refund_failed_at(r)
             END
        FROM public.posted_gifts AS g
        JOIN private.gift_refunds AS r
          ON r.tenant_id = g.tenant_id AND r.donation_id = g.donation_id
       WHERE g.tenant_id = p_entry.tenant_id
         AND g.id = p_entry.posted_gift_id
         AND r.refund_id = pg_catalog.split_part(p_entry.source_key, '/', 1)
    )
    WHEN p_entry.entry_kind IN ('dispute_reversal', 'dispute_reinstatement') THEN (
      SELECT CASE p_entry.entry_kind WHEN 'dispute_reversal' THEN t.lost_at ELSE t.changed_at END
        FROM public.posted_gifts AS g
        JOIN public.gift_disputes AS c
          ON c.tenant_id = g.tenant_id AND c.donation_id = g.donation_id
       CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
       WHERE g.tenant_id = p_entry.tenant_id
         AND g.id = p_entry.posted_gift_id
         AND c.dispute_id = pg_catalog.split_part(p_entry.source_key, '/', 1)
    )
  END);
$$;

ALTER FUNCTION private.gift_change_happened_at(public.posted_gift_entries) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.gift_change_happened_at(public.posted_gift_entries)
  FROM PUBLIC, anon, authenticated, service_role;

COMMENT ON FUNCTION private.gift_change_happened_at(public.posted_gift_entries) IS
  'When what an entry of a gift records happened: a refund or a dispute at the payment provider, anything else when Core wrote it down. Never later than that (AL-3702).';

CREATE FUNCTION private.accounting_gifts_left(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before DATE,
  p_gift_ids UUID[]
)
RETURNS TABLE (posted_gift_id UUID, line_number INTEGER, fund_id UUID, amount BIGINT)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone TEXT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_gifts_left: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  RETURN QUERY
    WITH gift AS (
      -- NULL asks for every gift. A separate branch lets a cached plan look
      -- up specific IDs by index even when it cannot see the array yet.
      SELECT g.id
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND g.gift_date < p_before
         AND p_gift_ids IS NULL
      UNION ALL
      SELECT g.id
        FROM public.posted_gifts AS g
       WHERE g.tenant_id = p_tenant_id
         AND g.legal_entity_id = p_legal_entity_id
         AND g.gift_date < p_before
         AND g.id = ANY (p_gift_ids)
    ), entry AS (
      SELECT e.id, e.posted_gift_id AS gift_id, e.posted_gift_line_id AS line_id,
             e.amount_delta_cents AS delta,
             CASE WHEN (e.effective_at AT TIME ZONE v_zone)::DATE < p_before THEN TRUE
               ELSE (private.gift_change_happened_at(e) AT TIME ZONE v_zone)::DATE < p_before
             END AS earlier
        FROM gift
        JOIN public.posted_gift_entries AS e
          ON e.tenant_id = p_tenant_id AND e.posted_gift_id = gift.id
    ), change AS (
      SELECT e.line_id, pg_catalog.sum(e.delta) AS delta
        FROM entry AS e
       WHERE e.earlier AND e.line_id IS NOT NULL
       GROUP BY e.line_id
    ), replayed AS (
      -- An old change names no line. Giving's own rule says which lines it took from.
      SELECT h.line_id, h.cents
        FROM (
          SELECT e.gift_id,
                 COALESCE(pg_catalog.array_agg(e.id) FILTER (WHERE NOT e.earlier),
                          ARRAY[]::UUID[]) AS later
            FROM entry AS e
           GROUP BY e.gift_id
          HAVING pg_catalog.bool_or(e.earlier AND e.line_id IS NULL)
        ) AS o
       CROSS JOIN LATERAL private.historic_designated_balances(
         p_tenant_id, o.gift_id, o.later) AS h
    )
    SELECT t.posted_gift_id, t.line_number, t.fund_id,
           GREATEST(0, COALESCE(h.cents, t.amount + COALESCE(c.delta, 0)))::BIGINT
      FROM gift
     -- Keep the lookup per gift even with a generic plan. OFFSET 0 prevents the
     -- planner from joining the entire line history to a short list of gifts.
     CROSS JOIN LATERAL (
       SELECT l.id, l.posted_gift_id, l.line_number, l.fund_id, l.amount
         FROM private.posted_gift_line_targets AS l
        WHERE l.tenant_id = p_tenant_id AND l.posted_gift_id = gift.id
       OFFSET 0
     ) AS t
      LEFT JOIN change AS c ON c.line_id = t.id
      LEFT JOIN replayed AS h ON h.line_id = t.id;
END;
$$;

ALTER FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_gifts_left(UUID, UUID, DATE, UUID[]) IS
  'What each line of a gift of a Legal Entity dated before a day still had when that day began, and its Fund today: its amount minus what went back or was corrected until then. NULL asks for every gift (AL-3702).';

CREATE FUNCTION private.accounting_staged_gifts_left(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_before DATE,
  p_donation_ids UUID[]
)
RETURNS TABLE (
  donation_id UUID,
  line_number INTEGER,
  fund_id UUID,
  amount BIGINT,
  gift_left BIGINT
)
LANGUAGE plpgsql
STABLE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_zone TEXT;
  v_gift RECORD;
  v_lost BIGINT;
  v_cents BIGINT[];
  v_total BIGINT;
BEGIN
  IF p_tenant_id IS NULL OR p_tenant_id::TEXT IS DISTINCT FROM
     pg_catalog.current_setting('app.current_tenant_id', TRUE) THEN
    RAISE EXCEPTION 'accounting_staged_gifts_left: another organization is entered'
      USING ERRCODE = '42501';
  END IF;

  SELECT le.tax_time_zone INTO v_zone
    FROM public.legal_entities AS le
   WHERE le.tenant_id = p_tenant_id AND le.id = p_legal_entity_id;
  v_zone := COALESCE(v_zone, 'UTC');

  FOR v_gift IN
    SELECT s.donation_id AS id, a.funds, a.cents, a.total,
           COALESCE((
             SELECT pg_catalog.sum(r.amount) FROM private.gift_refunds AS r
              WHERE r.tenant_id = p_tenant_id
                AND r.donation_id = s.donation_id
                AND CASE WHEN r.state = 'confirmed' AND NOT r.posted
                      THEN (COALESCE(private.gift_refund_made_at(r), pg_catalog.now())
                             AT TIME ZONE v_zone)::DATE < p_before
                    END), 0)::BIGINT AS refunded
      FROM public.staged_gifts AS s
     CROSS JOIN LATERAL (
       SELECT pg_catalog.array_agg(l.fund_id ORDER BY l.line_number, l.id) AS funds,
              pg_catalog.array_agg(l.amount ORDER BY l.line_number, l.id) AS cents,
              pg_catalog.sum(l.amount)::BIGINT AS total,
              pg_catalog.bool_and(
                pg_catalog.num_nonnulls(l.fund_id, l.missionary_id) > 0) AS complete
         FROM public.staged_gift_allocations AS l
        WHERE l.tenant_id = p_tenant_id AND l.staged_gift_id = s.id
     ) AS a
     WHERE s.tenant_id = p_tenant_id
       AND s.donation_id = ANY (p_donation_ids)
       AND COALESCE(s.legal_entity_id, p_legal_entity_id) = p_legal_entity_id
       AND a.complete
       AND a.total = s.amount
  LOOP
    v_cents := v_gift.cents;
    v_total := v_gift.total;

    -- When Giving posts a gift it books the lost disputes first, in this order, and the
    -- refunds after them (private.finalize_preposted_gift_effects).
    FOR v_lost IN
      SELECT c.amount_cents
        FROM public.gift_disputes AS c
       CROSS JOIN LATERAL private.gift_dispute_days(c) AS t
       WHERE c.tenant_id = p_tenant_id
         AND c.donation_id = v_gift.id
         AND c.status = 'lost'
         AND NOT c.loss_posted
         AND (t.lost_at AT TIME ZONE v_zone)::DATE < p_before
       ORDER BY c.id
    LOOP
      EXIT WHEN v_total = 0;
      v_cents := ARRAY(
        SELECT w.cents - w.taken
          FROM ROWS FROM (
            pg_catalog.unnest(v_cents),
            pg_catalog.unnest(private.split_by_weight(LEAST(v_lost, v_total), v_cents))
          ) WITH ORDINALITY AS w(cents, taken, place)
         ORDER BY w.place);
      v_total := v_total - LEAST(v_lost, v_total);
    END LOOP;

    RETURN QUERY
      SELECT v_gift.id, w.place::INTEGER, w.fund, w.cents,
             GREATEST(0, v_total - v_gift.refunded)
        FROM ROWS FROM (
          pg_catalog.unnest(v_gift.funds), pg_catalog.unnest(v_cents)
        ) WITH ORDINALITY AS w(fund, cents, place);
  END LOOP;
END;
$$;

ALTER FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[]) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[])
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[]) TO tenant_guard;

COMMENT ON FUNCTION private.accounting_staged_gifts_left(UUID, UUID, DATE, UUID[]) IS
  'The planned split of gifts that are not posted, by which Giving will share a loss when it posts them: each line with its Fund (NULL when given directly to a missionary) and its amount after the disputes lost before a day, and what the whole gift still had after its refunds until then. No rows for a gift without a complete split (AL-3702).';

CREATE FUNCTION private.native_package_disputes(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_answers JSONB
)
RETURNS TABLE (
  gift_id UUID,
  reference UUID,
  gift_date DATE,
  disputed BIGINT,
  beyond BIGINT,
  unrecorded BOOLEAN,
  shared_lines INTEGER[],
  fund_id UUID,
  of_one_worker BOOLEAN,
  share BIGINT,
  carried BIGINT,
  missing BIGINT
)
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  -- These books are in US dollars and hold no gift in another currency.
  WITH asked AS MATERIALIZED (
    SELECT (p_answers ->> 'opening_date')::DATE AS opening_date
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
  ), dispute AS MATERIALIZED (
    SELECT c.donation_id, c.posted_gift_id, c.gift_date, a.opening_date,
           pg_catalog.sum(c.amount)::BIGINT AS amount
      FROM asked AS a
     CROSS JOIN private.accounting_gift_disputes(
       p_tenant_id, p_legal_entity_id, 'infinity') AS c
     WHERE c.status = 'open'
       AND c.currency = 'usd'
       AND c.gift_date < a.opening_date
       AND c.opened_on < a.opening_date
     GROUP BY c.donation_id, c.posted_gift_id, c.gift_date, a.opening_date
  ), unrecorded AS MATERIALIZED (
    -- A message since the opening stops the approval by itself. Once Giving gave up
    -- looking for the gift of a dispute, it counts here alone, while the provider held its
    -- money at the opening: the gift can only be older than its dispute.
    SELECT DISTINCT u.donation_id, u.posted_gift_id, u.gift_date, TRUE AS waits
      FROM asked AS a
     CROSS JOIN private.accounting_gift_changes_unfinished(
       p_tenant_id, p_legal_entity_id, 'infinity', NULL) AS u
     WHERE u.kind = 'dispute'
       AND COALESCE(u.currency = 'usd', TRUE)
       AND COALESCE(u.gift_date < a.opening_date, TRUE)
       AND u.told_on < a.opening_date
       AND COALESCE(u.ended_on >= a.opening_date, TRUE)
  ), kept AS MATERIALIZED (
    SELECT d.donation_id, pg_catalog.sum(k.amount)::BIGINT AS total,
           pg_catalog.array_agg(k.fund_id ORDER BY k.line_number) AS funds,
           pg_catalog.array_agg(k.amount ORDER BY k.line_number) AS weights
      FROM (
        SELECT pg_catalog.min(d.opening_date) AS opening_date,
               pg_catalog.array_agg(d.posted_gift_id) AS ids
          FROM dispute AS d
         WHERE d.posted_gift_id IS NOT NULL
        HAVING pg_catalog.count(*) > 0
      ) AS n
     CROSS JOIN private.accounting_gifts_left(
       p_tenant_id, p_legal_entity_id, n.opening_date, n.ids) AS k
      JOIN dispute AS d ON d.posted_gift_id = k.posted_gift_id
     WHERE k.amount > 0
     GROUP BY d.donation_id
    UNION ALL
    SELECT k.donation_id, k.gift_left,
           pg_catalog.array_agg(k.fund_id ORDER BY k.line_number),
           pg_catalog.array_agg(k.amount ORDER BY k.line_number)
      FROM (
        SELECT pg_catalog.min(d.opening_date) AS opening_date,
               pg_catalog.array_agg(d.donation_id) AS ids
          FROM dispute AS d
         WHERE d.posted_gift_id IS NULL
        HAVING pg_catalog.count(*) > 0
      ) AS n
     CROSS JOIN private.accounting_staged_gifts_left(
       p_tenant_id, p_legal_entity_id, n.opening_date, n.ids) AS k
     GROUP BY k.donation_id, k.gift_left
  ), owed AS MATERIALIZED (
    SELECT d.*, COALESCE(k.total, 0) AS total, k.funds, k.weights,
           d.posted_gift_id IS NOT NULL OR k.donation_id IS NOT NULL AS by_fund
      FROM dispute AS d
      LEFT JOIN kept AS k ON k.donation_id = d.donation_id
  ), named AS MATERIALIZED (
    -- A person's own words name a gift when they hold a reference to it.
    SELECT d.donation_id, d.by_fund, l.line, l.fund_id, l.balance,
           pg_catalog.count(*) OVER (PARTITION BY l.line) > 1 AS is_shared
      FROM owed AS d
      JOIN private.native_package_lines(p_answers) AS l
        ON l.gift_id IN (d.posted_gift_id, d.donation_id)
        OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), d.donation_id::TEXT) > 0
        OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), d.posted_gift_id::TEXT) > 0
     WHERE l.account_role = 'processor_dispute_receivable' AND l.balance <> 0
  ), part AS (
    -- Giving shares a lost dispute over what is left of each line of the gift.
    -- A line given directly to a missionary has no Fund.
    SELECT d.donation_id, s.fund_id, s.fund_id IS NULL AS no_fund, s.cents AS share,
           0::BIGINT AS carried
      FROM owed AS d
     CROSS JOIN LATERAL ROWS FROM (
       pg_catalog.unnest(d.funds),
       pg_catalog.unnest(private.split_by_weight(LEAST(d.amount, d.total), d.weights))
     ) AS s(fund_id, cents)
     WHERE d.total > 0
    UNION ALL
    -- Nobody knows the Funds of a gift without a complete split, so its total counts.
    SELECT d.donation_id, NULL, FALSE, d.amount, 0
      FROM owed AS d
     WHERE NOT d.by_fund
    UNION ALL
    -- One amount can't say how much of it is for which gift.
    SELECT n.donation_id, CASE WHEN n.by_fund THEN n.fund_id END, FALSE, 0, n.balance
      FROM named AS n
     WHERE NOT n.is_shared
       AND (n.fund_id IS NOT NULL OR NOT n.by_fund)
  ), summed AS (
    SELECT p.donation_id, CASE WHEN f.id IS NULL THEN p.fund_id END AS fund_id,
           p.no_fund OR f.id IS NOT NULL AS of_one_worker,
           pg_catalog.sum(p.share)::BIGINT AS share,
           pg_catalog.sum(p.carried)::BIGINT AS carried
      FROM part AS p
      LEFT JOIN public.funds AS f
        ON f.tenant_id = p_tenant_id AND f.id = p.fund_id AND f.fund_kind = 'missionary'
     GROUP BY 1, 2, 3
  )
  -- No line may name a Fund that serves one worker, so the share of a worker always misses.
  SELECT COALESCE(d.posted_gift_id, u.posted_gift_id), COALESCE(d.donation_id, u.donation_id),
         COALESCE(d.gift_date, u.gift_date), d.amount,
         CASE WHEN d.by_fund THEN GREATEST(0, d.amount - d.total) ELSE 0 END,
         COALESCE(u.waits, FALSE),
         ARRAY(SELECT n.line FROM named AS n
                WHERE n.donation_id = d.donation_id AND n.is_shared
                ORDER BY n.line),
         s.fund_id, COALESCE(s.of_one_worker, FALSE), COALESCE(s.share, 0),
         COALESCE(s.carried, 0),
         CASE WHEN s.of_one_worker THEN s.share ELSE COALESCE(s.share - s.carried, 0) END
    FROM owed AS d
    FULL JOIN unrecorded AS u ON u.donation_id = d.donation_id
    LEFT JOIN summed AS s ON s.donation_id = d.donation_id;
$$;

ALTER FUNCTION private.native_package_disputes(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_disputes(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_disputes(UUID, UUID, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_package_disputes(UUID, UUID, JSONB) IS
  'What an opening package has to carry of each gift with an open dispute, by Fund: the share as Giving would share the loss, what the lines carry, and what misses (below zero when it is too much). beyond is what the provider took over what was left of the gift; it belongs to no line. unrecorded: the provider told of a dispute of this gift that Giving has not finished recording; without a recorded one there is no amount, and for payments Core has no gift for there is one row without a gift. shared_lines name another such gift too and count for none. No Fund: the gift has no complete split yet, or the share is for one worker, by a Fund or given directly (AL-3702).';

CREATE OR REPLACE FUNCTION private.native_package_findings(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_answers JSONB
)
RETURNS JSONB
LANGUAGE sql
STABLE
SECURITY INVOKER
SET search_path = ''
SET jit = off
AS $$
  WITH line AS MATERIALIZED (
    SELECT l.*, p_answers ->> 'outside_books' = 'exist' AS old_books,
           l.account_role IN ('conditional_gift_liability', 'agent_gift_liability',
                              'processor_dispute_receivable') AS of_gift,
           l.account_role = 'net_assets_with_donor_restrictions' AS restricted,
           (p_answers ->> 'opening_date')::DATE AS opening_date
      FROM private.native_package_lines(p_answers) AS l
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
  ), rule AS (
    SELECT COALESCE(v.content::JSONB #>> '{choices,native_books,opening_restriction_evidence}',
                    'not_decided') AS evidence
      FROM (SELECT 1) AS asked
      LEFT JOIN private.accounting_policy_in_force(
        p_tenant_id, p_legal_entity_id, 'posted_contributions') AS v ON TRUE
  ), named_gift AS MATERIALIZED (
    -- The line may name a posted gift or its donation. Look up each distinct name
    -- once by either key. If both keys name the same gift, it still counts once.
    SELECT n.reference, n.opening_date, g.id, g.donation_id, g.gift_date
      FROM (SELECT DISTINCT gift_id AS reference, opening_date FROM line WHERE gift_id IS NOT NULL) AS n
     CROSS JOIN LATERAL (
       SELECT p.id, p.donation_id, p.gift_date FROM public.posted_gifts AS p
        WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
          AND p.id = n.reference
       UNION
       SELECT p.id, p.donation_id, p.gift_date FROM public.posted_gifts AS p
        WHERE p.tenant_id = p_tenant_id AND p.legal_entity_id = p_legal_entity_id
          AND p.donation_id = n.reference
     ) AS g
  ), gift_part AS MATERIALIZED (
    SELECT k.posted_gift_id, k.fund_id, pg_catalog.sum(k.amount)::BIGINT AS amount
      FROM (
        SELECT pg_catalog.min(g.opening_date) AS opening_date, pg_catalog.array_agg(g.id) AS ids
          FROM named_gift AS g
      ) AS n
     CROSS JOIN private.accounting_gifts_left(
       p_tenant_id, p_legal_entity_id, n.opening_date, n.ids) AS k
     WHERE n.ids IS NOT NULL
     GROUP BY k.posted_gift_id, k.fund_id
  ), mentioned AS MATERIALIZED (
    -- Every ID in a line that is for a gift, also in a person's own words.
    SELECT l.gift_id AS id
      FROM line AS l
     WHERE l.of_gift AND l.balance <> 0 AND l.gift_id IS NOT NULL
    UNION
    SELECT w.word[1]::UUID
      FROM line AS l
     CROSS JOIN LATERAL pg_catalog.regexp_matches(pg_catalog.lower(l.gift_reference),
       '([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})', 'g') AS w(word)
     WHERE l.of_gift AND l.balance <> 0
  ), unfinished AS MATERIALIZED (
    SELECT DISTINCT u.donation_id::TEXT AS donation_id, u.posted_gift_id::TEXT AS posted_gift_id
      FROM (
        SELECT pg_catalog.array_agg(d.id) AS ids
          FROM (SELECT pg_catalog.array_agg(m.id) AS ids FROM mentioned AS m) AS w
         CROSS JOIN LATERAL (
           -- An array, so that each gift is found by its index and not among all of them.
           SELECT w.ids || ARRAY(
             SELECT g.donation_id FROM public.posted_gifts AS g
              WHERE g.tenant_id = p_tenant_id AND g.id = ANY (w.ids)) AS ids
         ) AS k
          JOIN public.donations AS d
            ON d.tenant_id = p_tenant_id AND d.id = ANY (k.ids)
        HAVING pg_catalog.count(*) > 0
      ) AS n
     CROSS JOIN private.accounting_gift_changes_unfinished(
       p_tenant_id, p_legal_entity_id, NULL, n.ids) AS u
  ), checked AS (
    SELECT l.*, f.shows, r.evidence, n.fund_kind,
           g.id AS known_gift, g.gift_date,
           k.amount AS gift_left,
           EXISTS (SELECT 1 FROM unfinished AS u
                    WHERE u.donation_id = g.donation_id::TEXT
                       OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), u.donation_id) > 0
                       OR pg_catalog.strpos(pg_catalog.lower(l.gift_reference), u.posted_gift_id) > 0
                  ) AS change_unfinished,
           pg_catalog.count(*) FILTER (WHERE l.of_gift AND l.balance <> 0) OVER (
             PARTITION BY l.account_role, l.fund_id,
                          COALESCE(g.id::TEXT, pg_catalog.lower(l.gift_reference))
           ) AS same_gift,
           pg_catalog.sum(-l.balance) FILTER (
             WHERE l.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
           ) OVER (PARTITION BY l.fund_id, g.id) AS owed_on_gift
      FROM line AS l
     CROSS JOIN rule AS r
      LEFT JOIN private.accounting_opening_files AS f
        ON f.tenant_id = p_tenant_id
       AND f.legal_entity_id = p_legal_entity_id
       AND f.file_id = l.file_id
      LEFT JOIN public.funds AS n
        ON n.tenant_id = p_tenant_id
       AND n.legal_entity_id = p_legal_entity_id
       AND n.id = l.fund_id
      LEFT JOIN named_gift AS g ON g.reference = l.gift_id
      LEFT JOIN gift_part AS k
        ON k.posted_gift_id = g.id AND k.fund_id = l.fund_id
  ), dispute AS MATERIALIZED (
    SELECT d.* FROM private.native_package_disputes(
      p_tenant_id, p_legal_entity_id, p_answers) AS d
  ), found AS (
    SELECT 1 AS part, c.line, x.place, x.reason, NULL::UUID AS fund_id, x.amount,
           NULL::UUID AS reference
      FROM checked AS c
     CROSS JOIN LATERAL (VALUES
       (1, CASE
             WHEN c.account IS NULL THEN 'account_missing'
             WHEN c.account_role IS NULL THEN 'account_unknown'
             ELSE private.native_entry_role_problem(c.account_role, 'opening')
           END, NULL::BIGINT),
       (2, CASE
             WHEN c.fund_id IS NULL THEN 'fund_missing'
             WHEN c.fund_kind IS NULL THEN 'fund_unknown'
             WHEN c.fund_kind = 'missionary' THEN 'fund_of_one_worker'
           END, NULL),
       (3, CASE
             WHEN c.balance IS NULL
               OR (c.balance = 0 AND COALESCE(c.closing_balance, 0) = 0) THEN 'balance_missing'
             WHEN (c.account_role = 'processor_dispute_receivable' AND c.balance < 0)
               OR (c.account_role IN ('conditional_gift_liability', 'agent_gift_liability')
                   AND c.balance > 0)
               OR (c.restricted AND c.balance > 0 AND c.perpetual IS NOT TRUE)
               THEN 'balance_on_wrong_side'
           END, NULL),
       (4, CASE
             WHEN NOT c.old_books THEN CASE
               WHEN c.closing_balance IS NOT NULL THEN 'closing_not_expected'
               WHEN c.source IS NULL THEN 'source_missing'
             END
             WHEN c.closing_balance IS NULL THEN 'closing_missing'
             WHEN c.balance <> c.closing_balance AND c.reason IS NULL
               THEN 'difference_without_reason'
           END, CASE WHEN c.old_books THEN c.balance - c.closing_balance END),
       (5, CASE WHEN c.restricted AND c.balance <> 0 AND c.purpose IS NULL
             THEN 'purpose_missing' END, NULL),
       (6, CASE WHEN c.restricted AND c.balance <> 0 THEN CASE
             WHEN c.perpetual IS NULL THEN 'duration_missing'
             WHEN c.perpetual AND c.ends_on IS NOT NULL THEN 'perpetual_with_end'
             WHEN c.ends_on < c.opening_date THEN 'restriction_ended'
           END END, NULL),
       (7, CASE
             WHEN c.file_id IS NOT NULL AND c.shows IS NULL THEN 'evidence_unknown'
             WHEN c.balance = 0 THEN NULL
             WHEN c.restricted AND c.evidence = 'not_decided' THEN 'evidence_rule_not_decided'
             WHEN c.restricted AND c.shows IS NULL THEN 'evidence_missing'
             WHEN c.restricted AND c.shows <> c.evidence THEN 'evidence_of_other_kind'
             WHEN c.account_role = 'accrued_expense' AND c.shows IS NULL THEN 'bills_missing'
             WHEN c.account_role = 'accrued_expense'
               AND c.shows NOT IN ('unpaid_bills', 'other_record') THEN 'evidence_of_other_kind'
           END, NULL),
       (8, CASE WHEN c.of_gift AND c.balance <> 0 THEN CASE
             WHEN pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 0 THEN 'gift_missing'
             WHEN pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 2 THEN 'gift_named_twice'
             WHEN c.gift_id IS NOT NULL AND c.known_gift IS NULL THEN 'gift_unknown'
             WHEN c.gift_date >= c.opening_date THEN 'gift_after_opening'
             WHEN c.gift_id IS NOT NULL AND c.gift_left IS NULL THEN 'gift_of_other_fund'
             WHEN c.same_gift > 1 THEN 'gift_repeated'
             WHEN pg_catalog.abs(c.balance) > c.gift_left THEN 'gift_amount_too_large'
             -- What is held under a condition and what is held for someone else are parts
             -- of one gift. What the provider keeps back in a dispute is not.
             WHEN c.account_role <> 'processor_dispute_receivable'
               AND c.owed_on_gift > c.gift_left THEN 'gift_owed_too_much'
           END END, CASE WHEN c.same_gift = 1 AND c.gift_date < c.opening_date
             AND pg_catalog.num_nonnulls(c.gift_id, c.gift_reference) = 1
             THEN NULLIF(GREATEST(0, CASE
               WHEN pg_catalog.abs(c.balance) > c.gift_left
                 OR c.account_role = 'processor_dispute_receivable'
               THEN pg_catalog.abs(c.balance) ELSE c.owed_on_gift END - c.gift_left), 0)::BIGINT
           END),
       -- What is left of this gift isn't known for sure, whatever the day of the change.
       (9, CASE WHEN c.of_gift AND c.balance <> 0 AND c.change_unfinished
             THEN 'gift_change_unfinished' END, NULL)
     ) AS x(place, reason, amount)
    UNION ALL
    SELECT 2, NULL, 1, 'lines_missing', NULL, NULL, NULL
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
       AND NOT EXISTS (SELECT 1 FROM line AS l WHERE l.balance <> 0)
    UNION ALL
    SELECT 2, NULL, 2, 'fund_unbalanced', l.fund_id, pg_catalog.sum(l.balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.fund_id IS NOT NULL
     GROUP BY l.fund_id
    HAVING pg_catalog.sum(l.balance) <> 0
    UNION ALL
    SELECT 2, NULL, 3, 'closing_unbalanced', NULL, pg_catalog.sum(l.closing_balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.old_books
    HAVING pg_catalog.sum(l.closing_balance) <> 0
    UNION ALL
    SELECT 2, NULL, 4, 'fund_loans_unequal', NULL, pg_catalog.sum(l.balance)::BIGINT,
           NULL
      FROM line AS l
     WHERE l.account_role IN ('due_from_other_funds', 'due_to_other_funds')
    HAVING pg_catalog.sum(l.balance) <> 0
    UNION ALL
    SELECT 2, NULL, 5, CASE p_answers #>> '{package,old_books_after_opening}'
             WHEN 'none' THEN NULL
             WHEN 'exist' THEN 'old_books_not_closed'
             ELSE 'old_books_not_answered'
           END, NULL, NULL, NULL
     WHERE pg_catalog.jsonb_exists(p_answers, 'package')
       AND p_answers ->> 'outside_books' = 'exist'
    UNION ALL
    SELECT 2, NULL, 6,
           CASE WHEN d.of_one_worker THEN 'fund_of_one_worker' ELSE 'dispute_not_carried' END,
           d.fund_id, d.missing, d.reference
      FROM dispute AS d
     WHERE d.missing <> 0
    UNION ALL
    SELECT DISTINCT 2, NULL::INTEGER, 6, 'dispute_not_recorded', NULL::UUID, NULL::BIGINT,
           d.reference
      FROM dispute AS d
     WHERE d.unrecorded
    UNION ALL
    SELECT DISTINCT 1, s.line, 10, 'gifts_on_one_line', NULL::UUID, NULL::BIGINT, NULL::UUID
      FROM dispute AS d
     CROSS JOIN LATERAL pg_catalog.unnest(d.shared_lines) AS s(line)
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
             'reason', f.reason, 'line', f.line, 'fund_id', f.fund_id, 'amount', f.amount,
             'reference', f.reference))
           ORDER BY f.part, f.line, f.place, f.reference, f.fund_id), '[]'::JSONB)
    FROM found AS f
   WHERE f.reason IS NOT NULL;
$$;

ALTER FUNCTION private.native_package_findings(UUID, UUID, JSONB) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.native_package_findings(UUID, UUID, JSONB)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.native_package_findings(UUID, UUID, JSONB) TO tenant_guard;

COMMENT ON FUNCTION private.native_package_findings(UUID, UUID, JSONB) IS
  'What an opening package still lacks, by line, by Fund or by gift with an open dispute, or an empty list. Always empty for books that start from nothing. Codes, places, Funds, amounts and IDs only (AL-3702).';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.read_accounting_fund_mapping(
  p_tenant_id UUID,
  p_legal_entity_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_books RECORD;
  v_policy private.accounting_policy_versions;
  v_contract INTEGER;
  v_mapping private.accounting_mapping_versions;
  v_missionaries JSONB;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT b.needed, b.started, b.opening_date
    INTO v_books
    FROM private.accounting_mapping_books(v_ctx.tenant_id, v_entity) AS b;

  IF v_books.needed IS NOT TRUE THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'not_needed');
  END IF;

  SELECT c.contract_version INTO v_contract
    FROM private.accounting_source_contracts() AS c
   WHERE c.source_family = 'posted_contributions';

  SELECT * INTO v_policy
    FROM private.accounting_policy_in_force(v_ctx.tenant_id, v_entity, 'posted_contributions');

  SELECT * INTO v_mapping
    FROM private.accounting_mapping_in_force(
      v_ctx.tenant_id, v_entity, 'core_ledger', 'posted_contributions');

  SELECT COALESCE(pg_catalog.jsonb_agg(
           pg_catalog.jsonb_build_object(
             'id', y.id, 'name', y.name, 'fund_id', y.fund_id, 'needs', y.needs,
             'removed', y.removed)
           ORDER BY pg_catalog.lower(y.name), y.id), '[]'::JSONB)
    INTO v_missionaries
    FROM (
      SELECT m.id, a.fund_id, p.import_archived_at IS NOT NULL AS removed,
             CASE WHEN a.fund_id IS NULL THEN 'not_assigned'
                  WHEN f.is_active IS NOT TRUE THEN 'fund_closed'
             END AS needs,
             CASE WHEN p.security_level IN ('standard', 'sensitive')
                  THEN COALESCE(NULLIF(pg_catalog.btrim(p.display_name), ''), 'Name not set')
                  ELSE COALESCE(
                    private.worker_public_name_in_tenant(v_ctx.tenant_id, m.id), 'Name withheld')
             END AS name
        FROM public.missionaries AS m
        JOIN public.parties AS p
          ON p.tenant_id = m.tenant_id AND p.id = m.party_id
        LEFT JOIN private.accounting_mapping_assignments AS a
          ON a.tenant_id = m.tenant_id
         AND a.legal_entity_id = m.legal_entity_id
         AND a.destination = 'core_ledger'
         AND a.source_family = 'posted_contributions'
         AND a.version = v_mapping.version
         AND a.missionary_id = m.id
        LEFT JOIN public.funds AS f
          ON f.tenant_id = a.tenant_id AND f.id = a.fund_id
       WHERE m.tenant_id = v_ctx.tenant_id
         AND m.legal_entity_id = v_entity
    ) AS y;

  SELECT COALESCE(pg_catalog.jsonb_agg(
           (y.missionary OPERATOR(pg_catalog.-) 'removed') OPERATOR(pg_catalog.||) pg_catalog.jsonb_build_object(
             'waiting', COALESCE(w.money, '[]'::JSONB))
           ORDER BY y.place), '[]'::JSONB)
    INTO v_missionaries
    FROM pg_catalog.jsonb_array_elements(v_missionaries)
           WITH ORDINALITY AS y(missionary, place)
    LEFT JOIN (
      SELECT g.missionary_id,
             pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'currency', g.currency, 'gifts', g.gifts, 'amount', g.amount)
               ORDER BY g.currency COLLATE "C") AS money
        FROM private.accounting_mapping_waiting(
          v_ctx.tenant_id, v_entity, v_books.opening_date,
          ARRAY(
            SELECT (x.missionary ->> 'id')::UUID
              FROM pg_catalog.jsonb_array_elements(v_missionaries) AS x(missionary)
             WHERE x.missionary ->> 'needs' IS NOT NULL)) AS g
       GROUP BY g.missionary_id
    ) AS w ON w.missionary_id = (y.missionary ->> 'id')::UUID
   WHERE w.money IS NOT NULL
      OR y.missionary ->> 'fund_id' IS NOT NULL
      OR (y.missionary ->> 'removed')::BOOLEAN IS NOT TRUE;

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'books', CASE WHEN v_books.started THEN 'started' ELSE 'being_prepared' END,
    'opening_date', v_books.opening_date,
    'policy_confirmed', (v_policy.contract_version = v_contract) IS TRUE,
    'version', COALESCE(v_mapping.version, 0),
    'missionaries', v_missionaries,
    'funds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'id', f.id,
                 'name', f.name,
                 'restriction_class', f.restriction_class,
                 'is_active', f.is_active IS TRUE)
               ORDER BY pg_catalog.lower(f.name), f.id), '[]'::JSONB)
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.missionary_id IS NULL
         AND f.fund_kind NOT IN ('missionary', 'system')
         AND (f.is_active IS TRUE OR EXISTS (
           SELECT 1 FROM private.accounting_mapping_assignments AS a
            WHERE a.tenant_id = v_ctx.tenant_id
              AND a.legal_entity_id = v_entity
              AND a.destination = 'core_ledger'
              AND a.source_family = 'posted_contributions'
              AND a.version = v_mapping.version
              AND a.fund_id = f.id))
    ),
    'versions', (
      SELECT COALESCE(pg_catalog.jsonb_agg(
               pg_catalog.jsonb_build_object(
                 'version', v.version,
                 'content_sha256', v.content_sha256,
                 'reason', v.reason,
                 'effective_from', v.effective_from,
                 'activated_by_name', NULLIF(
                   private.profile_display_name(v.activated_by), v.activated_by::TEXT))
               ORDER BY v.version DESC), '[]'::JSONB)
        FROM private.accounting_mapping_versions AS v
       WHERE v.tenant_id = v_ctx.tenant_id
         AND v.legal_entity_id = v_entity
         AND v.destination = 'core_ledger'
         AND v.source_family = 'posted_contributions'
         AND v.version <= COALESCE(v_mapping.version, 0)
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_accounting_fund_mapping(UUID, UUID)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_accounting_fund_mapping(UUID, UUID) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.read_opening_package(
  p_tenant_id UUID,
  p_legal_entity_id UUID,
  p_preparation BIGINT
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
SET jit = off
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_entity UUID;
  v_problem TEXT;
  v_shown private.accounting_native_preparations;
  v_outcome TEXT;
  v_answers JSONB;
  v_first BIGINT;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'accounting.view');

  SELECT e.legal_entity_id, e.problem
    INTO v_entity, v_problem
    FROM private.accounting_legal_entity(v_ctx.tenant_id, p_legal_entity_id) AS e;

  IF v_problem IS NOT NULL THEN
    RETURN pg_catalog.jsonb_build_object('outcome', v_problem);
  ELSIF NOT EXISTS (
    SELECT 1 FROM public.accounting_roots AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.legal_entity_id = v_entity
  ) THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'setup_not_started');
  END IF;

  SELECT p.* INTO v_shown
    FROM private.accounting_native_preparations AS p
   WHERE p.tenant_id = v_ctx.tenant_id
     AND p.legal_entity_id = v_entity
     AND p.preparation = p_preparation
     AND pg_catalog.jsonb_exists(p.content::JSONB -> 'answers', 'package');

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('outcome', 'refused', 'reason', 'package_unknown');
  END IF;

  v_answers := v_shown.content::JSONB -> 'answers';

  SELECT d.outcome INTO v_outcome
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.preparation = v_shown.preparation;

  SELECT COALESCE(pg_catalog.max(d.preparation), 0) + 1 INTO v_first
    FROM private.accounting_native_decisions AS d
   WHERE d.tenant_id = v_ctx.tenant_id
     AND d.legal_entity_id = v_entity
     AND d.preparation < v_shown.preparation
     AND d.outcome <> 'replaced';

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'found',
    'tenant_id', v_ctx.tenant_id,
    'legal_entity_id', v_entity,
    'preparation', v_shown.preparation,
    'content_sha256', v_shown.content_sha256,
    'state', COALESCE(v_outcome, 'open'),
    'attested', v_shown.attested,
    'saved_at', v_shown.attested_at,
    'saved_by_name', NULLIF(
      private.profile_display_name(v_shown.attested_by), v_shown.attested_by::TEXT),
    'outside_books', v_answers ->> 'outside_books',
    'old_books_after_opening', v_answers #>> '{package,old_books_after_opening}',
    'entry_id', (
      SELECT e.id FROM private.accounting_entries AS e
       WHERE e.tenant_id = v_ctx.tenant_id
         AND e.legal_entity_id = v_entity
         AND e.native_preparation = v_shown.preparation
         AND e.origin = 'opening'
    ),
    'findings', CASE WHEN v_outcome IS NULL
      THEN private.native_package_findings(v_ctx.tenant_id, v_entity, v_answers)
      ELSE '[]'::JSONB END,
    'lines', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(l) ORDER BY l.line), '[]'::JSONB)
        FROM private.native_package_lines(v_answers) AS l
    ),
    'funds', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', t.fund_id,
               'fund_name', (
                 SELECT f.name FROM public.funds AS f
                  WHERE f.tenant_id = v_ctx.tenant_id
                    AND f.legal_entity_id = v_entity
                    AND f.id = t.fund_id
                    AND f.fund_kind <> 'missionary'),
               'debit_amount', t.debits,
               'credit_amount', t.credits,
               'closing_balance', t.closing) ORDER BY t.place), '[]'::JSONB)
        FROM (
          SELECT l.fund_id, pg_catalog.min(l.line) AS place,
                 COALESCE(pg_catalog.sum(l.balance) FILTER (WHERE l.balance > 0), 0) AS debits,
                 COALESCE(-pg_catalog.sum(l.balance) FILTER (WHERE l.balance < 0), 0) AS credits,
                 pg_catalog.sum(l.closing_balance) AS closing
            FROM private.native_package_lines(v_answers) AS l
           WHERE l.fund_id IS NOT NULL
           GROUP BY l.fund_id
        ) AS t
    ),
    'fund_choices', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', f.id, 'fund_name', f.name) ORDER BY f.name, f.id), '[]'::JSONB)
        FROM public.funds AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.fund_kind <> 'missionary'
    ),
    'files', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'file_id', f.file_id,
               'shows', f.shows,
               'label', f.label,
               'kept_at', f.kept_at,
               'kept_by_name', NULLIF(
                 private.profile_display_name(f.kept_by), f.kept_by::TEXT)
             ) ORDER BY f.kept_at, f.file_id), '[]'::JSONB)
        FROM private.accounting_opening_files AS f
       WHERE f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
    ),
    'gifts_before', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'fund_id', t.fund_id,
               'fund_name', f.name,
               'gifts', t.gifts,
               'amount', t.amount) ORDER BY f.name, t.fund_id), '[]'::JSONB)
        FROM (
          SELECT k.fund_id, pg_catalog.count(DISTINCT k.posted_gift_id) AS gifts,
                 pg_catalog.sum(k.amount) AS amount
            FROM private.accounting_gifts_left(
              v_ctx.tenant_id, v_entity, v_shown.opening_date, NULL) AS k
            JOIN public.posted_gifts AS g
              ON g.tenant_id = v_ctx.tenant_id AND g.id = k.posted_gift_id
           WHERE k.amount > 0 AND g.currency = 'usd'
           GROUP BY k.fund_id
        ) AS t
        LEFT JOIN public.funds AS f
          ON f.tenant_id = v_ctx.tenant_id
         AND f.legal_entity_id = v_entity
         AND f.id = t.fund_id
         AND f.fund_kind <> 'missionary'
    ),
    'open_disputes', CASE WHEN v_outcome IS NULL THEN (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'gift_id', t.gift_id,
               'reference', t.reference,
               'gift_date', t.gift_date,
               'amount', t.disputed,
               'beyond', t.beyond,
               'unrecorded', t.unrecorded,
               'parts', t.parts) ORDER BY t.gift_date, t.reference), '[]'::JSONB)
        FROM (
          SELECT c.gift_id, c.reference, c.gift_date, c.disputed, c.beyond, c.unrecorded,
                 COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                   'fund_id', c.fund_id,
                   'fund_name', f.name,
                   'of_one_worker', c.of_one_worker,
                   'amount', c.share,
                   'carried', c.carried) ORDER BY c.of_one_worker, f.name, c.fund_id)
                   FILTER (WHERE c.share <> 0 OR c.carried <> 0), '[]'::JSONB) AS parts
            FROM private.native_package_disputes(v_ctx.tenant_id, v_entity, v_answers) AS c
            LEFT JOIN public.funds AS f
              ON f.tenant_id = v_ctx.tenant_id
             AND f.legal_entity_id = v_entity
             AND f.id = c.fund_id
           GROUP BY c.gift_id, c.reference, c.gift_date, c.disputed, c.beyond, c.unrecorded
          HAVING c.beyond > 0 OR c.unrecorded OR pg_catalog.bool_or(c.missing <> 0)
        ) AS t
    ) ELSE '[]'::JSONB END,
    'version', v_shown.preparation - v_first + 1,
    'versions', (
      SELECT pg_catalog.jsonb_agg(v.version ORDER BY v.preparation DESC)
        FROM (
          SELECT p.preparation, pg_catalog.jsonb_build_object(
                   'preparation', p.preparation,
                   'version', p.preparation - v_first + 1,
                   'saved_at', p.attested_at,
                   'saved_by_name', NULLIF(
                     private.profile_display_name(p.attested_by), p.attested_by::TEXT)
                 ) AS version
            FROM private.accounting_native_preparations AS p
           WHERE p.tenant_id = v_ctx.tenant_id
             AND p.legal_entity_id = v_entity
             AND p.preparation BETWEEN v_first AND v_shown.preparation
           ORDER BY p.preparation DESC
           LIMIT 20
        ) AS v
    )
  );
END;
$$;

REVOKE ALL ON FUNCTION tenant_guard.read_opening_package(UUID, UUID, BIGINT)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.read_opening_package(UUID, UUID, BIGINT)
  TO authenticated;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION private.accounting_missionaries_with_gifts(UUID, UUID, UUID[]);
DROP FUNCTION private.accounting_dispute_cash(UUID, UUID, DATE, UUID);
DROP FUNCTION private.staff_refund_outcome_at(public.contribution_refund_attempts);
DROP FUNCTION private.accounting_open_program_funds(UUID, UUID, UUID[]);

COMMIT;
