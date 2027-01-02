-- AL-812 and AL-813, WP12 task 13.3. A donor changes one line of a monthly gift
-- (its destination, its last date, or its end) or moves the date of the gift.
-- EXPAND-EXCEPTION: revoke only the temporary CREATE privilege used to replace tenant_guard functions. issue=AL-2685
--
-- 1. A change to one line adds a version of its terms. Its identity and its
--    subscription item stay. last_date is the last day, included, on which the
--    line gives. A new destination sends nothing to the provider.
-- 2. recurring_terms_due is the one rule for which lines a date charges. The
--    expected amount and the gift of an invoice both ask it. An invoice keeps
--    the destination of its own revision, also when staff settle it later.
-- 3. end_lines takes lines off the subscription after their last gift. It is
--    queued at once and waits without holding back other changes. When no line
--    is left it stops the gift through the ordinary cancel_subscription, also
--    past a request that was never confirmed. Like a stop it only lowers what
--    the donor is charged, so it is sent for a suspended organization and a
--    restricted account too. One that fails, or that an unconfirmed request
--    holds back, is asked again each day. Staff get one follow-up, which closes
--    by itself (recurring_line_not_ended).
-- 4. change_next_date moves the whole gift with a trial end and no proration.
--    The new schedule epoch is written when the provider has confirmed it, so
--    a refused request changes no date. Each epoch holds the dates until a
--    later one takes effect. An invoice for the new date can arrive before the
--    provider's answer. It confirms the date itself, so its gift goes where the
--    donor last chose.
-- 5. Every change has a preview. The preview and the command ask the same plan,
--    and the command also takes the revision and the next date the donor saw.
-- 6. A fund cannot close while the last payment for it, from a line that has
--    moved away or ended, is not settled. A line that the provider confirmed as
--    ended does not hold its fund open for the rest of the gift.
--
-- The replaced functions keep their signatures, owners and grants, and the lists
-- only gain keys. No row is rewritten: the new columns have no default. The
-- widened check scans the operations under a short lock.
--
-- Recovery. A second run stops at ADD COLUMN last_date (42701) and changes
-- nothing. This file has committed when the read-only check below is true.
-- Check begins
-- SELECT has_function_privilege('authenticated', 'public.end_recurring_line(uuid,uuid,uuid,date,integer,text)', 'EXECUTE')
--   AND NOT has_function_privilege('service_role', 'public.end_recurring_line(uuid,uuid,uuid,date,integer,text)', 'EXECUTE')
--   AND has_column_privilege('tenant_guard', 'public.recurring_line_terms', 'last_date', 'SELECT')
--   AND NOT has_column_privilege('service_role', 'public.recurring_line_terms', 'last_date', 'SELECT');
-- Check ends
-- Expected: true.
--
-- Down: roll back the application first, then run
-- rollback_20270357366961_al812_monthly_line_controls.sql as the migrating
-- postgres role while no such change was recorded. Once one exists the rollback
-- stops: keep this migration and repair forward.

BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

ALTER TABLE public.recurring_provider_ops
  DROP CONSTRAINT recurring_provider_ops_request_kind_check,
  ADD CONSTRAINT recurring_provider_ops_request_kind_check CHECK (request_kind IN (
    'create_subscription', 'update_item_amount', 'set_payment_method', 'cancel_subscription',
    'disable_invoice_auto_advance', 'skip_occurrence', 'pause_collection', 'resume_collection',
    'check_collection', 'change_next_date', 'end_lines'));

ALTER TABLE public.recurring_line_terms
  ADD COLUMN last_date date,
  ADD COLUMN key_digest text,
  ADD COLUMN req_digest text;
GRANT SELECT (last_date, key_digest, req_digest) ON public.recurring_line_terms TO tenant_guard;
CREATE UNIQUE INDEX recurring_line_terms_request ON public.recurring_line_terms (tenant_id, group_id, key_digest)
  WHERE key_digest IS NOT NULL;

INSERT INTO public.field_policies (record_type, field_key, surface, visible, editable, exportable, sensitivity_category)
SELECT 'recurring_line_terms', field_key, surface,
       field_key = 'last_date' AND surface IN ('mission_control', 'donor', 'missionary'), false, false,
       category::public.field_sensitivity_category
FROM (VALUES ('last_date', 'financial'), ('key_digest', 'security'), ('req_digest', 'security')) AS fields(field_key, category)
CROSS JOIN unnest(ARRAY['mission_control','donor','missionary','public','export']) AS surface;

CREATE OR REPLACE FUNCTION private.recurring_gift_dates(p_tenant uuid, p_cohort uuid, p_from date, p_to date)
RETURNS SETOF date LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  -- Each schedule holds the dates up to the day a later one takes effect. The
  -- first gift of the first schedule was given at sign-up, so it is no renewal.
  SELECT d.gift
    FROM (SELECT x.epoch_num, x.anchor_day, x.anchor_date, x.final_date,
                 (SELECT pg_catalog.min(n.effective_date) FROM public.recurring_schedule_epochs AS n
                   WHERE n.tenant_id = p_tenant AND n.cohort_id = p_cohort AND n.epoch_num > x.epoch_num) AS until
            FROM public.recurring_schedule_epochs AS x
           WHERE x.tenant_id = p_tenant AND x.cohort_id = p_cohort) AS e
   CROSS JOIN LATERAL pg_catalog.generate_series(
     pg_catalog.date_trunc('month', p_from::timestamp), pg_catalog.date_trunc('month', p_to::timestamp), INTERVAL '1 month') AS m(first_day)
   CROSS JOIN LATERAL (
     SELECT LEAST(m.first_day::date + (e.anchor_day - 1), (m.first_day + INTERVAL '1 month')::date - 1) AS gift) AS d
   WHERE d.gift BETWEEN p_from AND p_to
     AND (d.gift > e.anchor_date OR (e.epoch_num > 1 AND d.gift = e.anchor_date))
     AND (e.until IS NULL OR d.gift < e.until)
     AND (e.final_date IS NULL OR d.gift <= e.final_date)
   ORDER BY d.gift;
$$;

CREATE OR REPLACE FUNCTION private.recurring_next_date(p_tenant uuid, p_cohort uuid)
RETURNS date LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.min(d.gift)
    FROM (SELECT (pg_catalog.now() AT TIME ZONE e.giving_tz)::date AS today
            FROM public.recurring_schedule_epochs AS e
           WHERE e.tenant_id = p_tenant AND e.cohort_id = p_cohort
           ORDER BY e.epoch_num DESC LIMIT 1) AS t
   CROSS JOIN LATERAL private.recurring_gift_dates(p_tenant, p_cohort, t.today + 1, t.today + 93) AS d(gift);
$$;

-- What a line gives on a date, from the revision in force then: the target and
-- the amount of every line whose last date has not passed. The processing fee
-- is charged only while another line is.
CREATE FUNCTION private.recurring_terms_due(p_tenant uuid, p_group uuid, p_rev integer, p_date date)
RETURNS TABLE(line_id uuid, line_num integer, fund_id uuid, missionary_id uuid, is_fee_cover boolean, amount_cents bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH latest AS (
    SELECT DISTINCT ON (t.line_id) t.line_id, r.line_num, t.fund_id, t.missionary_id, t.is_fee_cover, t.amount_cents, t.last_date
      FROM public.recurring_line_terms AS t
      JOIN public.recurring_lines AS r ON r.tenant_id = t.tenant_id AND r.id = t.line_id
     WHERE t.tenant_id = p_tenant AND t.group_id = p_group AND t.term_rev <= p_rev
     ORDER BY t.line_id, t.term_rev DESC
  ), due AS (
    SELECT l.* FROM latest AS l WHERE NOT l.is_fee_cover AND (l.last_date IS NULL OR l.last_date >= p_date)
  )
  SELECT d.line_id, d.line_num, d.fund_id, d.missionary_id, d.is_fee_cover, d.amount_cents FROM due AS d
  UNION ALL
  SELECT l.line_id, l.line_num, l.fund_id, l.missionary_id, l.is_fee_cover, l.amount_cents
    FROM latest AS l WHERE l.is_fee_cover AND EXISTS (SELECT FROM due);
$$;

-- The lines with the target each had in a revision. Without one, today's.
CREATE FUNCTION private.recurring_lines_at(p_tenant uuid, p_group uuid, p_rev integer)
RETURNS TABLE(id uuid, line_num integer, fund_id uuid, missionary_id uuid, is_fee_cover boolean)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT l.id, l.line_num,
         CASE WHEN t.line_id IS NULL THEN l.fund_id ELSE t.fund_id END,
         CASE WHEN t.line_id IS NULL THEN l.missionary_id ELSE t.missionary_id END,
         l.is_fee_cover
    FROM public.recurring_lines AS l
    LEFT JOIN LATERAL (
      SELECT x.line_id, x.fund_id, x.missionary_id
        FROM public.recurring_line_terms AS x
       WHERE x.tenant_id = p_tenant AND x.group_id = p_group AND x.line_id = l.id AND x.term_rev <= p_rev
       ORDER BY x.term_rev DESC LIMIT 1) AS t ON true
   WHERE l.tenant_id = p_tenant AND l.group_id = p_group;
$$;

CREATE FUNCTION private.recurring_line_label(p_tenant uuid, p_fund uuid, p_missionary uuid)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
    WHEN p_fund IS NULL THEN COALESCE(private.worker_public_name_in_tenant(p_tenant, p_missionary), 'Missionary support')
    ELSE COALESCE((
      SELECT CASE WHEN f.missionary_id IS NULL THEN f.name ELSE COALESCE((
               SELECT NULLIF(private.worker_public_name_in_tenant(p_tenant, m.id), '')
                 FROM public.missionaries AS m
                 JOIN public.parties AS p ON p.tenant_id = m.tenant_id AND p.id = m.party_id
                WHERE m.tenant_id = p_tenant AND m.id = f.missionary_id AND NOT p.do_not_publish), 'Missionary support') END
        FROM public.funds AS f WHERE f.tenant_id = p_tenant AND f.id = p_fund), 'Fund') END;
$$;

-- The lines that still run, as the provider last confirmed them, with the last
-- date that the donor set. An amount that was proposed and refused is not here.
CREATE FUNCTION private.recurring_running_lines(p_tenant uuid, p_group uuid)
RETURNS TABLE(line_id uuid, line_num integer, fund_id uuid, missionary_id uuid, is_fee_cover boolean,
  item_id text, active_cents bigint, term_cents bigint, version_num integer, effective_date date, last_date date)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT l.id, l.line_num, l.fund_id, l.missionary_id, l.is_fee_cover,
         b.item_id, b.active_cents, t.amount_cents, t.version_num, t.effective_date, t.last_date
    FROM public.recurring_lines AS l
    JOIN public.recurring_cohorts AS c ON c.tenant_id = l.tenant_id AND c.group_id = l.group_id
    JOIN public.recurring_execution_legs AS x ON x.tenant_id = c.tenant_id AND x.cohort_id = c.id AND x.is_current
    JOIN public.recurring_item_bindings AS b ON b.tenant_id = l.tenant_id AND b.leg_id = x.id AND b.line_id = l.id AND b.is_current
   CROSS JOIN LATERAL (
     SELECT v.amount_cents, v.version_num, v.effective_date, v.last_date
       FROM public.recurring_line_terms AS v
      WHERE v.tenant_id = l.tenant_id AND v.group_id = l.group_id AND v.line_id = l.id
      ORDER BY v.version_num DESC LIMIT 1) AS t
   WHERE l.tenant_id = p_tenant AND l.group_id = p_group AND l.status = 'active';
$$;

-- The processing fee for a smaller gift. It never rises above the one charged.
CREATE FUNCTION private.recurring_fee_for(p_tenant uuid, p_group uuid, p_cents bigint)
RETURNS bigint LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT COALESCE((
    SELECT LEAST(r.active_cents, pg_catalog.round((p_cents + 30) * 10000::numeric
             / (10000 - (private.checkout_card_fee(p_tenant) ->> 'rate_bps')::integer))::bigint - p_cents)
      FROM private.recurring_running_lines(p_tenant, p_group) AS r WHERE r.is_fee_cover), 0);
$$;

-- Add a revision of the terms. p_line names the changed line, whose last date
-- becomes p_last. A sibling gets a row only when its newest one holds an amount
-- that was never confirmed, or is not in force on p_effective yet. p_asked is
-- when the donor asked, if that was earlier: an invoice takes only the terms
-- that were known when it was raised.
CREATE FUNCTION private.add_recurring_terms(
  p_tenant uuid, p_group uuid, p_user_id uuid, p_effective date, p_line uuid, p_last date, p_fee bigint,
  p_key_digest text, p_req_digest text, p_asked timestamptz
)
RETURNS integer LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_rev integer;
BEGIN
  SELECT pg_catalog.max(t.term_rev) + 1 INTO STRICT v_rev
    FROM public.recurring_line_terms AS t WHERE t.tenant_id = p_tenant AND t.group_id = p_group;
  INSERT INTO public.recurring_line_terms
    (tenant_id, group_id, line_id, term_rev, version_num, fund_id, missionary_id, is_fee_cover, amount_cents,
     effective_date, last_date, by_kind, by_user_id, key_digest, req_digest, created_at)
  SELECT p_tenant, p_group, r.line_id, v_rev, r.version_num + 1, r.fund_id, r.missionary_id, r.is_fee_cover,
         CASE WHEN r.is_fee_cover THEN COALESCE(p_fee, r.active_cents) ELSE r.active_cents END,
         p_effective, CASE WHEN r.line_id = p_line THEN p_last ELSE r.last_date END, 'donor', p_user_id,
         CASE WHEN r.line_id = p_line THEN p_key_digest END, CASE WHEN r.line_id = p_line THEN p_req_digest END,
         COALESCE(p_asked, pg_catalog.now())
    FROM private.recurring_running_lines(p_tenant, p_group) AS r
   WHERE r.line_id = p_line OR r.term_cents <> r.active_cents OR r.effective_date > p_effective
      OR (r.is_fee_cover AND p_fee <> r.active_cents);
  RETURN v_rev;
END;
$$;

-- One operation ends lines. It waits, without holding back other changes, until
-- the last gift of the first line to end. Then the claim reads what is due.
CREATE FUNCTION private.schedule_recurring_line_end(p_tenant uuid, p_cohort uuid)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_group uuid;
  v_tz text;
  v_today date;
  v_last date;
  v_at timestamptz;
  v_op uuid;
BEGIN
  SELECT c.group_id, e.giving_tz, (pg_catalog.clock_timestamp() AT TIME ZONE e.giving_tz)::date
    INTO STRICT v_group, v_tz, v_today
    FROM public.recurring_cohorts AS c
    JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
   WHERE c.tenant_id = p_tenant AND c.id = p_cohort
   ORDER BY e.epoch_num DESC LIMIT 1;
  SELECT pg_catalog.min(r.last_date) INTO v_last
    FROM private.recurring_running_lines(p_tenant, v_group) AS r WHERE NOT r.is_fee_cover;
  SELECT o.id INTO v_op FROM public.recurring_provider_ops AS o
   WHERE o.tenant_id = p_tenant AND o.cohort_id = p_cohort AND o.request_kind = 'end_lines'
     AND o.status IN ('queued', 'retry_wait')
   ORDER BY o.cohort_seq DESC LIMIT 1;

  IF v_last IS NULL THEN
    UPDATE public.recurring_provider_ops AS o
       SET status = 'abandoned', last_error = 'last_date_cleared', updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant AND o.id = v_op AND NOT o.unknown_out;
    RETURN NULL;
  END IF;

  SELECT COALESCE(pg_catalog.max(d.gift)::timestamp AT TIME ZONE v_tz, pg_catalog.clock_timestamp()) INTO v_at
    FROM private.recurring_gift_dates(p_tenant, p_cohort, v_today + 1, v_last) AS d(gift);
  IF v_op IS NULL THEN
    RETURN private.queue_recurring_system_op(p_tenant, p_cohort, 'end_lines', '{}'::jsonb, v_at);
  END IF;
  -- Once no line is overdue, a known refusal is over and its follow-up closes.
  UPDATE public.recurring_provider_ops AS o
     SET next_at = v_at, updated_at = pg_catalog.clock_timestamp(),
         last_error = CASE WHEN o.unknown_out OR v_last < COALESCE(private.recurring_next_date(p_tenant, p_cohort), 'infinity'::date)
                           THEN o.last_error END
   WHERE o.tenant_id = p_tenant AND o.id = v_op;
  RETURN v_op;
END;
$$;

-- An end that could not be sent is tried again each day, with one task for
-- staff. The provider is read before anything is sent, so asking again is safe.
CREATE FUNCTION private.postpone_recurring_line_end(p_tenant uuid, p_op uuid, p_reason text, p_unknown boolean)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  op public.recurring_provider_ops;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_runs boolean;
BEGIN
  SELECT o.* INTO STRICT op FROM public.recurring_provider_ops AS o WHERE o.tenant_id = p_tenant AND o.id = p_op;
  SELECT g.commitment_status IN ('active', 'past_due') INTO STRICT v_runs
    FROM public.recurring_groups AS g WHERE g.tenant_id = p_tenant AND g.id = op.group_id;
  UPDATE public.recurring_provider_ops AS o
     SET status = CASE WHEN v_runs THEN 'queued' ELSE 'abandoned' END,
         last_error = CASE WHEN v_runs THEN p_reason ELSE 'gift_ended' END,
         next_at = v_now + INTERVAL '1 day', attempts = 0, sent_at = NULL, send_deadline = NULL, lease_at = NULL,
         park_reason = NULL, parked_at = NULL, unknown_out = v_runs AND p_unknown, updated_at = v_now,
         idem_key = pg_catalog.format('rec:%s:op:%s:end_lines:%s', o.group_id, o.cohort_seq, pg_catalog.gen_random_uuid()),
         res_payload = pg_catalog.jsonb_build_object('prior_attempts',
           COALESCE((o.res_payload ->> 'prior_attempts')::integer, 0) + o.attempts)
   WHERE o.tenant_id = p_tenant AND o.id = p_op;
  IF v_runs THEN
    PERFORM private.recurring_group_task(p_tenant, op.group_id, 'recurring_line_not_ended', p_op::text,
      'Part of a monthly gift could not be ended',
      pg_catalog.format('A donor ended part of monthly gift %s, but the payment provider has not confirmed it (%s). Core asks again each day. Until then the donor may be charged for it. A payment for it is held for review and is not recorded as a gift.',
        op.group_id, p_reason), true);
  END IF;
  RETURN pg_catalog.jsonb_build_object('op_id', p_op,
    'outcome', CASE WHEN v_runs THEN 'postponed' ELSE 'abandoned' END,
    'status', CASE WHEN v_runs THEN 'queued' ELSE 'abandoned' END);
END;
$$;

-- What a change to one line, or to the next date, would do. The preview and the
-- command both ask this, so the command refuses what the preview refuses.
CREATE FUNCTION private.recurring_change_plan(
  p_tenant uuid, p_group uuid, p_cohort uuid, p_action text, p_line uuid, p_fund uuid, p_missionary uuid, p_date date
)
RETURNS jsonb LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  g record;
  l record;
  v_line jsonb;
  t record;
  e public.recurring_schedule_epochs;
  v_today date;
  v_next date;
  v_following date;
  v_facts jsonb;
  v_first date;
  v_last date;
  v_rest bigint;
  v_left integer;
  v_final date;
  v_dates jsonb;
  v_day integer;
BEGIN
  SELECT x.commitment_status, x.legal_entity_id, x.currency, x.cover_fees INTO STRICT g
    FROM public.recurring_groups AS x WHERE x.tenant_id = p_tenant AND x.id = p_group;
  SELECT x.* INTO STRICT e FROM public.recurring_schedule_epochs AS x
   WHERE x.tenant_id = p_tenant AND x.cohort_id = p_cohort ORDER BY x.epoch_num DESC LIMIT 1;
  v_today := (pg_catalog.clock_timestamp() AT TIME ZONE e.giving_tz)::date;
  v_next := private.recurring_next_date(p_tenant, p_cohort);
  IF v_next IS NULL THEN
    RAISE EXCEPTION 'Monthly gift cannot be edited' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    SELECT FROM public.recurring_provider_ops AS o
     WHERE o.tenant_id = p_tenant AND o.cohort_id = p_cohort
       AND o.request_kind IN ('update_item_amount', 'change_next_date', 'end_lines')
       AND (o.status = 'sending' OR o.unknown_out
            OR (o.request_kind <> 'end_lines' AND o.status IN ('queued', 'retry_wait')))) THEN
    RAISE EXCEPTION 'recurring_change_unsendable' USING ERRCODE = '55000';
  END IF;
  v_facts := private.recurring_schedule_facts(p_tenant, p_cohort, v_next);
  v_first := v_next;
  v_final := e.final_date;
  v_day := e.anchor_day;

  IF p_action = 'next_date' THEN
    IF g.commitment_status <> 'active' THEN
      RAISE EXCEPTION 'recurring_date_unavailable' USING ERRCODE = '55000';
    END IF;
    IF COALESCE(v_facts #>> '{pause,state}', 'failed') <> 'failed' THEN
      RAISE EXCEPTION 'recurring_date_paused' USING ERRCODE = '55000';
    END IF;
    IF COALESCE(v_facts #>> '{skip,state}', 'failed') <> 'failed' THEN
      RAISE EXCEPTION 'recurring_date_skipped' USING ERRCODE = '55000';
    END IF;
    v_following := (SELECT LEAST(m.first_day + (e.anchor_day - 1), (m.first_day + INTERVAL '1 month')::date - 1)
      FROM (SELECT (pg_catalog.date_trunc('month', v_next::timestamp) + INTERVAL '1 month')::date AS first_day) AS m);
    -- Two days leave time to tell the provider. Past the gift after next, a
    -- month would go by without a gift: that is a skip or a pause.
    IF (p_date >= v_today + 2 AND p_date < v_following AND p_date <> v_next) IS NOT TRUE THEN
      RAISE EXCEPTION 'recurring_next_date_invalid' USING ERRCODE = '22023';
    END IF;
    IF EXISTS (SELECT FROM private.recurring_running_lines(p_tenant, p_group) AS r
                WHERE NOT r.is_fee_cover AND r.last_date < p_date) THEN
      RAISE EXCEPTION 'recurring_date_after_last' USING ERRCODE = '22023';
    END IF;
    v_first := p_date;
    v_day := EXTRACT(DAY FROM p_date)::integer;
  ELSE
    SELECT r.* INTO l FROM private.recurring_running_lines(p_tenant, p_group) AS r
     WHERE r.line_id = p_line AND NOT r.is_fee_cover;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'Unknown line' USING ERRCODE = 'P0002';
    END IF;
    v_last := l.last_date;
    v_line := pg_catalog.jsonb_build_object(
      'line_id', l.line_id, 'amount_cents', l.active_cents, 'last_date', l.last_date,
      'label', private.recurring_line_label(p_tenant, l.fund_id, l.missionary_id));
    IF p_action = 'destination' THEN
      IF l.last_date < v_next THEN
        RAISE EXCEPTION 'recurring_line_ending' USING ERRCODE = '55000';
      END IF;
      SELECT x.* INTO t FROM private.new_gift_target(p_tenant, p_fund, p_missionary) AS x
       WHERE x.standing = 'open' AND x.legal_entity_id = g.legal_entity_id
         AND pg_catalog.lower(x.currency) = pg_catalog.lower(g.currency);
      IF NOT FOUND THEN
        RAISE EXCEPTION 'recurring_target_unavailable' USING ERRCODE = '22023';
      END IF;
      IF (l.fund_id, l.missionary_id) IS NOT DISTINCT FROM (p_fund, p_missionary) THEN
        RAISE EXCEPTION 'recurring_target_unchanged' USING ERRCODE = '22023';
      END IF;
    ELSIF p_action = 'last_date' THEN
      IF p_date IS NOT DISTINCT FROM l.last_date THEN
        RAISE EXCEPTION 'recurring_last_date_unchanged' USING ERRCODE = '22023';
      END IF;
      IF p_date < GREATEST(v_next, (v_facts ->> 'next_date')::date) OR p_date > v_today + 36600 THEN
        RAISE EXCEPTION 'recurring_last_date_invalid' USING ERRCODE = '22023';
      END IF;
      v_last := p_date;
    ELSIF p_action = 'end' THEN
      IF l.last_date < v_next THEN
        RAISE EXCEPTION 'recurring_line_ending' USING ERRCODE = '55000';
      END IF;
      v_last := v_today;
      IF NOT EXISTS (SELECT FROM private.recurring_running_lines(p_tenant, p_group) AS r
                      WHERE NOT r.is_fee_cover AND r.line_id <> p_line AND (r.last_date IS NULL OR r.last_date >= v_next)) THEN
        RAISE EXCEPTION 'recurring_last_line' USING ERRCODE = '55000';
      END IF;
    ELSE
      RAISE EXCEPTION 'Invalid action' USING ERRCODE = '22023';
    END IF;
    SELECT CASE WHEN pg_catalog.bool_and(x.last_date IS NOT NULL) THEN pg_catalog.max(x.last_date) END,
           COALESCE(pg_catalog.sum(x.active_cents) FILTER (WHERE x.last_date IS NULL OR x.last_date > v_last), 0),
           pg_catalog.count(*) FILTER (WHERE x.last_date IS NULL OR x.last_date > v_last)
      INTO v_final, v_rest, v_left
      FROM (SELECT r.active_cents, CASE WHEN r.line_id = p_line THEN v_last ELSE r.last_date END AS last_date
              FROM private.recurring_running_lines(p_tenant, p_group) AS r WHERE NOT r.is_fee_cover) AS x;
    -- After every last date, of this line or another, what is left is charged.
    -- That also holds when this line's own last date is cleared.
    IF p_action <> 'destination' AND EXISTS (
      WITH ends AS (
        SELECT r.active_cents, CASE WHEN r.line_id = p_line THEN v_last ELSE r.last_date END AS last_date
          FROM private.recurring_running_lines(p_tenant, p_group) AS r WHERE NOT r.is_fee_cover
      )
      SELECT FROM (SELECT DISTINCT n.last_date FROM ends AS n WHERE n.last_date IS NOT NULL) AS b
       CROSS JOIN LATERAL (
         SELECT pg_catalog.sum(n.active_cents)::bigint AS cents
           FROM ends AS n WHERE n.last_date IS NULL OR n.last_date > b.last_date) AS rest
       WHERE rest.cents + private.recurring_fee_for(p_tenant, p_group, rest.cents) < 50) THEN
      RAISE EXCEPTION 'recurring_rest_too_small' USING ERRCODE = '22023';
    END IF;
  END IF;

  -- The dates of the whole gift, or of the one line that gets a last date.
  SELECT COALESCE(pg_catalog.jsonb_agg(d.gift ORDER BY d.gift), '[]'::jsonb) INTO v_dates
    FROM (SELECT x.gift
            FROM pg_catalog.generate_series(0, 15) AS n(step)
           CROSS JOIN LATERAL (
             SELECT LEAST(m.first_day + (v_day - 1), (m.first_day + INTERVAL '1 month')::date - 1) AS gift
               FROM (SELECT (pg_catalog.date_trunc('month', v_first::timestamp) + n.step * INTERVAL '1 month')::date AS first_day) AS m) AS x
           WHERE x.gift >= v_first AND (v_final IS NULL OR x.gift <= v_final)
             AND (p_action <> 'last_date' OR v_last IS NULL OR x.gift <= v_last)
             AND NOT private.recurring_date_paused(p_tenant, p_cohort, x.gift)
             AND (v_facts #>> '{skip,state}' IS DISTINCT FROM 'confirmed' OR x.gift <> (v_facts #>> '{skip,date}')::date)
           ORDER BY x.gift LIMIT 3) AS d;

  RETURN pg_catalog.jsonb_build_object(
    'action', p_action,
    'next_date', v_next,
    'next_dates', v_dates,
    'line', v_line,
    'target_label', CASE WHEN p_action = 'destination' THEN private.recurring_line_label(p_tenant, p_fund, p_missionary) END,
    'last_date', CASE WHEN p_action = 'next_date' THEN NULL ELSE v_last END,
    'final_date', v_final,
    'today_goes_through', EXISTS (SELECT FROM private.recurring_gift_dates(p_tenant, p_cohort, v_today, v_today)),
    'rest_cents', CASE WHEN p_action IN ('last_date', 'end') AND v_last IS NOT NULL AND v_left > 0
      THEN v_rest + private.recurring_fee_for(p_tenant, p_group, v_rest) END);
END;
$$;

-- Move the schedule from the next date on. Earlier dates stay in the schedule
-- that was in force for them.
CREATE FUNCTION private.add_recurring_epoch(p_tenant uuid, p_cohort uuid, p_from date, p_anchor date, p_day integer, p_final date)
RETURNS void LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  INSERT INTO public.recurring_schedule_epochs
    (tenant_id, cohort_id, epoch_num, cadence, giving_tz, anchor_date, anchor_day, effective_date, final_date)
  SELECT p_tenant, p_cohort, e.epoch_num + 1, e.cadence, e.giving_tz, p_anchor, COALESCE(p_day, e.anchor_day), p_from, p_final
    FROM public.recurring_schedule_epochs AS e
   WHERE e.tenant_id = p_tenant AND e.cohort_id = p_cohort
   ORDER BY e.epoch_num DESC LIMIT 1;
$$;

-- The provider has moved the gift: write the schedule and the terms that follow.
-- The caller holds the cohort's lock and marks the operation as linked.
CREATE FUNCTION private.confirm_recurring_next_date(p_tenant uuid, p_op uuid)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  op public.recurring_provider_ops;
  v_old date;
  v_new date;
  v_final date;
BEGIN
  SELECT o.* INTO STRICT op FROM public.recurring_provider_ops AS o WHERE o.tenant_id = p_tenant AND o.id = p_op;
  v_old := (op.req_params #>> '{change,next_date}')::date;
  v_new := (op.req_params #>> '{change,date}')::date;
  SELECT e.final_date INTO STRICT v_final FROM public.recurring_schedule_epochs AS e
   WHERE e.tenant_id = p_tenant AND e.cohort_id = op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1;
  PERFORM private.add_recurring_epoch(p_tenant, op.cohort_id, LEAST(v_old, v_new), v_new,
    EXTRACT(DAY FROM v_new)::integer, v_final);
  -- Terms that were to start on the old date start with the earlier gift.
  IF EXISTS (SELECT FROM private.recurring_running_lines(p_tenant, op.group_id) AS r WHERE r.effective_date > v_new) THEN
    PERFORM private.add_recurring_terms(p_tenant, op.group_id, (op.req_params ->> 'user_id')::uuid, v_new,
      NULL, NULL, NULL, NULL, NULL, op.created_at);
  END IF;
  PERFORM private.schedule_recurring_line_end(p_tenant, op.cohort_id);
END;
$$;

CREATE FUNCTION private.change_recurring_schedule(
  p_tenant uuid, p_user_id uuid, p_donor uuid, p_group uuid, p_action text, p_line uuid, p_fund uuid, p_missionary uuid,
  p_date date, p_next date, p_rev integer, p_key text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  c public.recurring_cohorts;
  op public.recurring_provider_ops;
  v_key text;
  v_change jsonb;
  v_digest text;
  v_seen text;
  v_plan jsonb;
  v_sub text;
  v_old_final date;
  v_op uuid;
  v_request jsonb;
BEGIN
  c := private.lock_recurring_cohort(p_tenant, p_donor, p_group);
  IF p_key IS NULL OR pg_catalog.length(pg_catalog.btrim(p_key)) NOT BETWEEN 1 AND 200 OR p_rev IS NULL THEN
    RAISE EXCEPTION 'Missing request key or revision' USING ERRCODE = '22023';
  END IF;
  v_key := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(p_user_id::text || ':' || p_key, 'UTF8')), 'hex');
  v_change := pg_catalog.jsonb_build_object('action', p_action, 'line_id', p_line, 'fund_id', p_fund,
    'missionary_id', p_missionary, 'date', p_date, 'next_date', p_next);
  v_digest := pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to((v_change || pg_catalog.jsonb_build_object('revision', p_rev))::text, 'UTF8')), 'hex');

  SELECT * INTO op FROM public.recurring_provider_ops AS o
   WHERE o.tenant_id = p_tenant AND o.cohort_id = c.id AND o.key_digest = v_key;
  IF FOUND THEN
    IF op.request_kind <> 'change_next_date' OR op.req_params -> 'change' IS DISTINCT FROM v_change
       OR (op.req_params ->> 'revision')::integer IS DISTINCT FROM p_rev + 1 THEN
      RAISE EXCEPTION 'Request key reused' USING ERRCODE = '40001';
    END IF;
    PERFORM private.recurring_require_sendable(p_tenant, c.id, op.id);
    RETURN pg_catalog.jsonb_build_object('outcome', op.status, 'group_id', p_group, 'revision', p_rev + 1, 'op_id', op.id, 'effective_date', p_date);
  END IF;
  SELECT t.req_digest INTO v_seen FROM public.recurring_line_terms AS t
   WHERE t.tenant_id = p_tenant AND t.group_id = p_group AND t.key_digest = v_key;
  IF FOUND THEN
    IF v_seen IS DISTINCT FROM v_digest THEN
      RAISE EXCEPTION 'Request key reused' USING ERRCODE = '40001';
    END IF;
    RETURN pg_catalog.jsonb_build_object('outcome', 'recorded', 'group_id', p_group, 'revision', p_rev + 1, 'op_id', NULL, 'effective_date', p_next);
  END IF;

  IF NOT EXISTS (SELECT FROM public.recurring_groups AS g
                  WHERE g.tenant_id = p_tenant AND g.id = p_group AND g.commitment_revision = p_rev
                    AND g.commitment_status IN ('active', 'past_due')) THEN
    RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE = '40001';
  END IF;
  PERFORM private.require_recurring_edit(p_tenant, p_group);
  PERFORM private.recurring_require_sendable(p_tenant, c.id, NULL);
  SELECT x.sub_id INTO STRICT v_sub FROM public.recurring_execution_legs AS x
   WHERE x.tenant_id = p_tenant AND x.cohort_id = c.id AND x.is_current AND x.sub_id IS NOT NULL;
  -- The lock comes first, so that a close that was under way is seen.
  PERFORM f.id FROM public.funds AS f WHERE f.tenant_id = p_tenant AND f.id = p_fund FOR SHARE;
  IF p_next IS DISTINCT FROM private.recurring_next_date(p_tenant, c.id) THEN
    RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE = '40001';
  END IF;
  v_plan := private.recurring_change_plan(p_tenant, p_group, c.id, p_action, p_line, p_fund, p_missionary, p_date);

  IF p_action = 'next_date' THEN
    v_request := pg_catalog.jsonb_build_object('revision', p_rev + 1, 'change', v_change, 'sub_id', v_sub,
      'user_id', p_user_id, 'proration_behavior', 'none');
    INSERT INTO public.recurring_provider_ops
      (tenant_id, group_id, cohort_id, cohort_seq, binding_id, provider_account_id, livemode, request_kind, idem_key,
       key_digest, req_params, req_digest, status, attempts, max_attempts, next_at, unknown_out)
    SELECT p_tenant, p_group, c.id, COALESCE(pg_catalog.max(o.cohort_seq), 0) + 1, c.binding_id, c.provider_account_id,
           c.livemode, 'change_next_date', pg_catalog.format('rec:%s:rev:%s:next_date', p_group, p_rev + 1), v_key, v_request,
           pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(v_request::text, 'UTF8')), 'hex'),
           'queued', 0, 8, pg_catalog.now(), false
      FROM public.recurring_provider_ops AS o WHERE o.tenant_id = p_tenant AND o.cohort_id = c.id
    RETURNING id INTO v_op;
  ELSE
    IF p_action = 'destination' THEN
      UPDATE public.recurring_lines AS l SET fund_id = p_fund, missionary_id = p_missionary, updated_at = pg_catalog.now()
       WHERE l.tenant_id = p_tenant AND l.id = p_line;
    END IF;
    PERFORM private.add_recurring_terms(p_tenant, p_group, p_user_id, p_next, p_line, (v_plan ->> 'last_date')::date, NULL, v_key, v_digest, NULL);
    IF p_action <> 'destination' THEN
      SELECT e.final_date INTO STRICT v_old_final FROM public.recurring_schedule_epochs AS e
       WHERE e.tenant_id = p_tenant AND e.cohort_id = c.id ORDER BY e.epoch_num DESC LIMIT 1;
      IF v_old_final IS DISTINCT FROM (v_plan ->> 'final_date')::date THEN
        PERFORM private.add_recurring_epoch(p_tenant, c.id, p_next, p_next, NULL, (v_plan ->> 'final_date')::date);
      END IF;
      v_op := private.schedule_recurring_line_end(p_tenant, c.id);
    END IF;
  END IF;

  UPDATE public.recurring_groups AS g SET commitment_revision = g.commitment_revision + 1, updated_at = pg_catalog.now()
   WHERE g.tenant_id = p_tenant AND g.id = p_group;
  UPDATE public.recurring_cohorts AS x SET cohort_rev = x.cohort_rev + 1, updated_at = pg_catalog.now()
   WHERE x.tenant_id = p_tenant AND x.id = c.id;
  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant, p_user_id, 'recurring_' || CASE p_action WHEN 'end' THEN 'line_ended' ELSE p_action || '_changed' END,
    'recurring_group', p_group::text, v_change || pg_catalog.jsonb_build_object('revision', p_rev + 1, 'op_id', v_op));
  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN p_action IN ('next_date', 'end') THEN 'queued' ELSE 'recorded' END,
    'group_id', p_group, 'revision', p_rev + 1, 'op_id', v_op,
    'effective_date', CASE WHEN p_action = 'next_date' THEN p_date ELSE p_next END);
END;
$$;

-- The last request to move the date, until it holds.
CREATE FUNCTION private.recurring_date_change(p_tenant uuid, p_cohort uuid)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN s.state IS NOT NULL THEN pg_catalog.jsonb_build_object('date', s.date, 'state', s.state) END
    FROM (SELECT o.req_params #> '{change,date}' AS date, CASE
            WHEN o.unknown_out OR o.status = 'parked' THEN 'uncertain'
            WHEN o.status IN ('queued', 'sending', 'retry_wait') THEN 'requested'
            WHEN o.status IN ('refused', 'dead_letter') AND o.updated_at > pg_catalog.now() - INTERVAL '14 days' THEN 'failed' END AS state
            FROM public.recurring_provider_ops AS o
           WHERE o.tenant_id = p_tenant AND o.cohort_id = p_cohort AND o.request_kind = 'change_next_date'
           ORDER BY o.cohort_seq DESC LIMIT 1) AS s;
$$;

CREATE OR REPLACE FUNCTION private.recurring_terms_on(p_tenant uuid, p_group uuid, p_cohort uuid, p_date date, p_at timestamp with time zone, OUT epoch_id uuid, OUT term_rev integer, OUT expected_cents bigint)
 RETURNS record
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
AS $function$
BEGIN
  SELECT e.id
    INTO epoch_id
    FROM public.recurring_schedule_epochs AS e
   WHERE e.tenant_id = p_tenant
     AND e.cohort_id = p_cohort
   ORDER BY (e.effective_date <= p_date) DESC, e.epoch_num DESC
   LIMIT 1;

  SELECT COALESCE(
           pg_catalog.max(t.term_rev) FILTER (WHERE t.effective_date <= p_date AND t.created_at <= p_at),
           pg_catalog.min(t.term_rev))
    INTO term_rev
    FROM public.recurring_line_terms AS t
   WHERE t.tenant_id = p_tenant
     AND t.group_id = p_group
     AND NOT EXISTS (
       SELECT FROM public.recurring_provider_ops AS op
        WHERE op.tenant_id = p_tenant AND op.cohort_id = p_cohort AND op.group_id = p_group
          AND op.request_kind = 'update_item_amount' AND op.req_params ->> 'term_rev' = t.term_rev::text
          AND (op.status <> 'linked' OR op.unknown_out OR op.updated_at > p_at));

  SELECT pg_catalog.sum(d.amount_cents)
    INTO expected_cents
    FROM private.recurring_terms_due(p_tenant, p_group, recurring_terms_on.term_rev, p_date) AS d;

  -- A charge after every line has ended expects nothing. It is kept with what
  -- the gift was, and apply_invoice holds it for review.
  SELECT COALESCE(expected_cents, pg_catalog.sum(x.amount_cents))
    INTO expected_cents
    FROM (
      SELECT DISTINCT ON (t.line_id) t.amount_cents
        FROM public.recurring_line_terms AS t
       WHERE t.tenant_id = p_tenant
         AND t.group_id = p_group
         AND t.term_rev <= recurring_terms_on.term_rev
       ORDER BY t.line_id, t.term_rev DESC
    ) AS x;

  IF epoch_id IS NULL OR term_rev IS NULL OR expected_cents IS NULL THEN
    RAISE EXCEPTION 'monthly_gift_terms_missing'
      USING ERRCODE = '22023', DETAIL = 'The monthly gift has no schedule epoch or term revision.';
  END IF;
END;
$function$;

CREATE OR REPLACE FUNCTION private.recurring_restart_lines(p_tenant uuid, p_group uuid)
 RETURNS TABLE(line_num integer, fund_id uuid, missionary_id uuid, amount_cents bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH stopped AS (
    SELECT c.id AS cohort_id,
           GREATEST((COALESCE(g.cancel_at, g.ended_at) AT TIME ZONE e.giving_tz)::date, (
             SELECT pg_catalog.max(o.scheduled_date)
               FROM public.recurring_occurrences AS o
              WHERE o.tenant_id = p_tenant AND o.cohort_id = c.id
                AND o.status IN ('invoiced', 'paid', 'failed'))) AS day
      FROM public.recurring_groups AS g
      JOIN public.recurring_cohorts AS c ON c.tenant_id = g.tenant_id AND c.group_id = g.id
      JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
     WHERE g.tenant_id = p_tenant AND g.id = p_group
     ORDER BY c.created_at DESC, c.id DESC, e.epoch_num DESC
     LIMIT 1
  ), revision AS (
    -- An answer that was recorded after the stop still says what was in force.
    SELECT t.term_rev
      FROM stopped AS s
     CROSS JOIN LATERAL private.recurring_terms_on(p_tenant, p_group, s.cohort_id, s.day, 'infinity') AS t
  ), ends AS (
    SELECT DISTINCT ON (l.id) l.id, COALESCE(t.last_date, 'infinity'::date) AS last_date
      FROM public.recurring_lines AS l
      JOIN public.recurring_line_terms AS t ON t.tenant_id = l.tenant_id AND t.group_id = l.group_id AND t.line_id = l.id
     WHERE l.tenant_id = p_tenant AND l.group_id = p_group AND NOT l.is_fee_cover AND l.status = 'active'
     ORDER BY l.id, t.version_num DESC
  ), running AS (
    -- A line that the donor ended before the gift stopped does not start again,
    -- also when that end was never sent. The lines that ran longest do: a gift
    -- that reached its own last date can start again.
    SELECT n.id
      FROM ends AS n
     WHERE n.last_date = (SELECT pg_catalog.max(x.last_date) FROM ends AS x)
        OR n.last_date >= (SELECT pg_catalog.min(d.gift)
                             FROM stopped AS s
                            CROSS JOIN LATERAL private.recurring_gift_dates(p_tenant, s.cohort_id, s.day + 1, s.day + 62) AS d(gift))
  ), known AS (
    SELECT DISTINCT ON (l.line_num) l.id, l.line_num, t.fund_id, t.missionary_id, t.amount_cents
      FROM revision AS r
      JOIN public.recurring_lines AS l ON l.tenant_id = p_tenant AND l.group_id = p_group
       AND l.id IN (SELECT n.id FROM running AS n)
      JOIN public.recurring_line_terms AS t ON t.tenant_id = l.tenant_id AND t.group_id = l.group_id
       AND t.line_id = l.id AND t.term_rev <= r.term_rev
     ORDER BY l.line_num, t.term_rev DESC
  )
  SELECT k.line_num, k.fund_id, k.missionary_id,
         CASE WHEN NOT EXISTS (
           SELECT FROM stopped AS s
             JOIN public.recurring_line_terms AS t ON t.tenant_id = p_tenant AND t.group_id = p_group
              AND t.line_id = k.id AND t.effective_date <= s.day AND t.amount_cents <> k.amount_cents
             JOIN public.recurring_provider_ops AS o ON o.tenant_id = p_tenant AND o.cohort_id = s.cohort_id
              AND o.request_kind = 'update_item_amount' AND o.req_params ->> 'term_rev' = t.term_rev::text
              AND (o.unknown_out OR o.status = 'sending')) THEN k.amount_cents END
    FROM known AS k
   ORDER BY k.line_num;
$function$;

CREATE OR REPLACE FUNCTION private.recurring_skip_facts(p_tenant uuid, p_cohort uuid, p_next date)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH epoch AS (
    SELECT (pg_catalog.now() AT TIME ZONE e.giving_tz)::date AS today
      FROM public.recurring_schedule_epochs AS e
     WHERE e.tenant_id = p_tenant AND e.cohort_id = p_cohort
     ORDER BY e.epoch_num DESC
     LIMIT 1
  ), following AS (
    SELECT pg_catalog.min(d.gift) AS gift
      FROM private.recurring_gift_dates(p_tenant, p_cohort, p_next + 1, p_next + 62) AS d(gift)
  ), named AS (
    SELECT o.id, o.status, o.unknown_out, o.last_error, (o.req_params #>> '{change,date}')::date AS gift,
           private.recurring_skip_invoice(p_tenant, o.id) AS invoice_status
      FROM public.recurring_provider_ops AS o
     WHERE o.tenant_id = p_tenant AND o.cohort_id = p_cohort AND o.request_kind = 'skip_occurrence'
     ORDER BY o.cohort_seq DESC
     LIMIT 1
  ), skip AS (
    SELECT n.gift,
           CASE
             WHEN p_next IS NULL THEN NULL
             WHEN n.unknown_out THEN 'uncertain'
             WHEN n.gift < e.today - 14
               OR n.invoice_status IN ('paid', 'payment_failed', 'void', 'zero_due', 'reconciliation_needed') THEN NULL
             WHEN n.status = 'parked' THEN 'uncertain'
             WHEN n.status = 'abandoned' AND n.last_error = 'replaced_by_pause' THEN NULL
             WHEN n.status = 'linked' THEN 'confirmed'
             WHEN n.status = 'sending' OR (n.status IN ('queued', 'retry_wait') AND n.gift > e.today) THEN 'requested'
             WHEN n.gift >= e.today THEN 'failed'
           END AS state
      FROM named AS n
     CROSS JOIN epoch AS e
  ), missed AS (
    SELECT r.status, r.scheduled_date, pg_catalog.row_number() OVER (PARTITION BY r.status ORDER BY r.scheduled_date DESC) AS num
      FROM public.recurring_execution_legs AS l
      JOIN public.recurring_occurrences AS r ON r.tenant_id = l.tenant_id AND r.leg_id = l.id
     WHERE l.tenant_id = p_tenant AND l.cohort_id = p_cohort AND r.status IN ('skipped', 'suppressed')
       AND EXISTS (
         SELECT FROM public.recurring_invoices AS i
          WHERE i.tenant_id = p_tenant AND i.occurrence_id = r.id AND i.invoice_status = 'void')
  )
  SELECT pg_catalog.jsonb_build_object(
    'next_date', CASE WHEN EXISTS (SELECT FROM skip AS s WHERE s.state = 'confirmed' AND s.gift = p_next)
                      THEN (SELECT f.gift FROM following AS f) ELSE p_next END,
    'following_date', (SELECT f.gift FROM following AS f),
    'skip', (SELECT pg_catalog.jsonb_build_object('date', s.gift, 'state', s.state) FROM skip AS s WHERE s.state IS NOT NULL),
    'skipped_dates', (
      SELECT COALESCE(pg_catalog.jsonb_agg(m.scheduled_date ORDER BY m.scheduled_date DESC), '[]'::jsonb)
        FROM missed AS m WHERE m.status = 'skipped' AND m.num <= 12),
    'paused_dates', (
      SELECT COALESCE(pg_catalog.jsonb_agg(m.scheduled_date ORDER BY m.scheduled_date DESC), '[]'::jsonb)
        FROM missed AS m WHERE m.status = 'suppressed' AND m.num <= 12));
$function$;

CREATE OR REPLACE FUNCTION private.recurring_donor_page(p_tenant uuid, p_donor uuid, p_limit integer, p_after uuid, p_after_current boolean)
 RETURNS jsonb
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  WITH visible AS NOT MATERIALIZED (
    SELECT r.*,r.commitment_status IN ('active','past_due','stop_pending') AS current_gift
      FROM public.recurring_groups r
     WHERE r.tenant_id=p_tenant AND r.donor_id=p_donor
  )
  -- A gift awaiting proof answers only these keys: no amount, line, date,
  -- invoice or card, until a mailbox code proves the donor gave it.
  SELECT coalesce(jsonb_agg(CASE WHEN r.needs_proof THEN jsonb_build_object(
      'group_id',r.o->'group_id','status',r.o->'status','revision',r.o->'revision',
      'ctrl_state',r.o->'ctrl_state','unverified',true,
      'can_request_stop',r.o->'can_request_stop','stop_failed',r.o->'stop_failed')
    ELSE r.o END ORDER BY r.current_gift DESC,r.created_at DESC,r.id DESC),'[]'::jsonb)
  FROM (SELECT g.needs_proof,g.current_gift,g.created_at,g.id,jsonb_build_object(
    'group_id',g.id,'status',g.commitment_status,'revision',g.commitment_revision,
    'stop_failed',g.commitment_status='stop_pending' AND EXISTS (
      SELECT FROM public.recurring_provider_ops o
       WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='cancel_subscription'
         AND o.status IN ('dead_letter','refused','abandoned','parked')
         AND NOT (o.status='parked' AND o.park_reason IS NOT DISTINCT FROM 'binding_disconnected'
                  AND (c.ctrl_state<>'managed' OR b.status='disconnected'))),
    'amount_change',(SELECT CASE
      WHEN o.unknown_out OR o.status='parked' THEN 'uncertain'
      WHEN o.status IN ('dead_letter','refused','abandoned') THEN 'failed'
      WHEN o.status<>'linked' THEN 'pending' END
      FROM public.recurring_provider_ops o
      WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='update_item_amount'
      ORDER BY o.cohort_seq DESC LIMIT 1),
    'ctrl_state',CASE WHEN c.ctrl_state='quarantined' THEN 'quarantined'
                      WHEN b.status NOT IN ('active','restricted') OR c.livemode THEN 'control_lost'
                      ELSE c.ctrl_state END,
    'can_request_stop',NOT c.livemode AND g.commitment_status IN ('active','past_due')
      AND c.ctrl_state IN ('managed','control_lost') AND b.status IN ('active','restricted','disconnected')
      AND EXISTS (SELECT 1 FROM public.recurring_execution_legs leg
                   WHERE leg.tenant_id=p_tenant AND leg.cohort_id=c.id AND leg.is_current AND leg.sub_id IS NOT NULL),
    'can_edit',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due'),
    'currency',g.currency,'cover_fees',g.cover_fees,'card_rate_bps',private.checkout_card_fee(p_tenant)->'rate_bps',
    'card_fee_offered',private.checkout_card_fee(p_tenant)->>'choice'<>'off','amount_cents',lines.total,'lines',lines.items,
    'giving_tz',e.giving_tz,'anchor_date',e.started_on,'anchor_day',e.anchor_day,'final_date',e.final_date,
    'date_change',dates.change,
    -- The end of a line that is due: asked now, or put off until the next day.
    'line_end',(SELECT CASE WHEN o.status='queued' AND o.last_error IS NOT NULL AND o.next_at>now() THEN 'postponed' ELSE 'requested' END
      FROM public.recurring_provider_ops o
      WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind='end_lines' AND o.status IN ('queued','sending','retry_wait')
        AND g.commitment_status IN ('active','past_due')
        AND EXISTS (SELECT FROM private.recurring_running_lines(p_tenant,g.id) r
                     WHERE NOT r.is_fee_cover AND r.last_date<coalesce(private.recurring_next_date(p_tenant,c.id),'infinity'::date))
      ORDER BY o.cohort_seq DESC LIMIT 1),
    'next_date',skips.facts->'next_date','following_date',skips.facts->'following_date',
    'skip',skips.facts->'skip','skipped_dates',skips.facts->'skipped_dates','paused_dates',skips.facts->'paused_dates',
    'pause',skips.facts->'pause',
    'can_pause',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND (skips.facts->'can_change')::boolean AND private.share_lock_tenant(p_tenant)='active',
    'can_change_lines',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND private.recurring_next_date(p_tenant,c.id) IS NOT NULL AND dates.change->>'state' IS DISTINCT FROM 'requested'
      AND private.share_lock_tenant(p_tenant)='active',
    'can_change_date',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status='active'
      AND skips.facts->>'next_date' IS NOT NULL
      AND coalesce(skips.facts#>>'{pause,state}','failed')='failed' AND coalesce(skips.facts#>>'{skip,state}','failed')='failed'
      AND dates.change->>'state' IS DISTINCT FROM 'requested'
      AND private.share_lock_tenant(p_tenant)='active',
    'can_resume',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND (skips.facts->'can_change')::boolean
      AND coalesce(skips.facts#>>'{pause,state}','')=ANY(ARRAY['requested','paused','resume_blocked'])
      AND private.share_lock_tenant(p_tenant)='active',
    'can_skip',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND skips.facts->>'next_date' IS NOT NULL
      AND coalesce(skips.facts#>>'{pause,state}','failed')='failed'
      AND coalesce(skips.facts#>>'{skip,state}','failed')='failed'
      AND private.share_lock_tenant(p_tenant)='active',
    'invoice_status',(SELECT i.invoice_status FROM public.recurring_invoices i WHERE i.tenant_id=p_tenant AND i.group_id=g.id
        ORDER BY (i.invoice_status='payment_failed') DESC,i.period_start DESC NULLS LAST,i.created_at DESC,i.id LIMIT 1),
    'restart',private.recurring_restart_state(p_tenant,g.id),
    'restart_of',links.history->'restart_of','restarted_as',links.history->'restarted_as',
    'card_change',card.outcome,
    'pm_brand',c.pm_brand,'pm_last4',c.pm_last4,'pm_exp_month',c.pm_exp_month,'pm_exp_year',c.pm_exp_year
  ) AS o
  FROM (
    SELECT v.* FROM visible v
     WHERE p_after IS NULL OR (v.current_gift,v.created_at,v.id) < (
       SELECT coalesce(p_after_current,a.current_gift),a.created_at,a.id FROM visible a WHERE a.id=p_after
     )
     ORDER BY v.current_gift DESC,v.created_at DESC,v.id DESC
     LIMIT least(greatest(coalesce(p_limit,50),1),100)
  ) g
  JOIN public.recurring_cohorts c ON c.tenant_id=p_tenant AND c.group_id=g.id AND c.binding_id=g.binding_id
    AND c.provider_account_id=g.provider_account_id AND c.livemode=g.livemode
  JOIN public.payment_account_bindings b ON b.tenant_id=p_tenant AND b.id=c.binding_id
  LEFT JOIN LATERAL (
    SELECT CASE
      WHEN o.unknown_out OR o.status='parked' THEN 'uncertain'
      WHEN o.status='linked' THEN 'succeeded'
      WHEN o.status IN ('refused','dead_letter','abandoned') THEN 'failed'
      ELSE 'pending' END AS outcome
      FROM public.recurring_provider_ops o
     WHERE o.tenant_id=p_tenant AND o.group_id=g.id AND o.cohort_id=c.id
       AND o.request_kind='set_payment_method'
     ORDER BY o.cohort_seq DESC LIMIT 1
  ) card ON true
  JOIN LATERAL (
    SELECT giving_tz,anchor_day,final_date,(SELECT f.anchor_date FROM public.recurring_schedule_epochs f
      WHERE f.tenant_id=p_tenant AND f.cohort_id=c.id ORDER BY f.epoch_num LIMIT 1) AS started_on FROM public.recurring_schedule_epochs
    WHERE tenant_id=p_tenant AND cohort_id=c.id ORDER BY epoch_num DESC LIMIT 1
  ) e ON true
  CROSS JOIN LATERAL (
    SELECT private.recurring_schedule_facts(p_tenant,c.id,
      CASE WHEN g.commitment_status IN ('active','past_due') THEN private.recurring_next_date(p_tenant,c.id) END) AS facts
  ) skips
  CROSS JOIN LATERAL (SELECT private.recurring_date_change(p_tenant,c.id) AS change) dates
  CROSS JOIN LATERAL (SELECT private.recurring_restart_history(p_tenant,g.id,p_donor,true) AS history) links
  JOIN LATERAL (
    SELECT sum(t.amount_cents) AS total,jsonb_agg(jsonb_build_object(
      'line_id',l.id,'amount_cents',t.amount_cents,'is_fee_cover',l.is_fee_cover,
      'last_date',(SELECT v.last_date FROM public.recurring_line_terms v
                    WHERE v.tenant_id=p_tenant AND v.group_id=g.id AND v.line_id=l.id ORDER BY v.version_num DESC LIMIT 1),
      'label',CASE WHEN l.is_fee_cover THEN 'Processing fee'
                   ELSE private.recurring_line_label(p_tenant,l.fund_id,l.missionary_id) END
    ) ORDER BY l.line_num) AS items
    FROM public.recurring_lines l
    JOIN LATERAL (
      SELECT coalesce(i.active_cents,v.amount_cents) AS amount_cents
      FROM public.recurring_line_terms v
      LEFT JOIN public.recurring_execution_legs x ON x.tenant_id=v.tenant_id AND x.cohort_id=c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings i ON i.tenant_id=v.tenant_id AND i.leg_id=x.id AND i.line_id=v.line_id AND i.is_current
      WHERE v.tenant_id=p_tenant AND v.group_id=g.id AND v.line_id=l.id AND v.by_kind='intake'
      ORDER BY v.version_num DESC LIMIT 1
    ) t ON true
    WHERE l.tenant_id=p_tenant AND l.group_id=g.id AND l.status='active'
  ) lines ON lines.total IS NOT NULL) r;
$function$;

CREATE OR REPLACE FUNCTION public.staff_gift_commitment(p_donation_id uuid)
 RETURNS jsonb
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_tenant uuid := authz.current_tenant_id();
  v_sees_anonymous boolean;
  v_commitment jsonb;
  g record;
BEGIN
  IF v_tenant IS NULL
     OR authz.staff_read() IS NOT TRUE
     OR authz.assignment_holds('admin.gifts.manage') IS NOT TRUE THEN
    RAISE EXCEPTION 'Active staff assignment is required.' USING ERRCODE = '42501';
  END IF;

  SELECT r.id, r.commitment_status, r.currency,
         r.is_anonymous OR private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous) AS is_anonymous,
         ARRAY(SELECT DISTINCT x.id
                 FROM pg_catalog.unnest(ARRAY[r.donor_id, d.donor_id]) AS x(id)
                WHERE x.id IS NOT NULL) AS donors
    INTO g
    FROM public.donations AS d
    JOIN public.recurring_invoices AS i ON i.tenant_id = d.tenant_id AND i.donation_id = d.id
    JOIN public.recurring_groups AS r ON r.tenant_id = i.tenant_id AND r.id = i.group_id
   WHERE d.tenant_id = v_tenant
     AND d.id = p_donation_id;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object('linked', false, 'commitment', NULL);
  END IF;

  v_sees_anonymous :=
    COALESCE(authz.assignment_is('staff'::authz.membership_role, ARRAY['finance']::authz.staff_role[]), false)
    OR COALESCE(authz.assignment_is_tenant_admin(), false);

  IF (g.is_anonymous AND NOT v_sees_anonymous)
     OR EXISTS (
       SELECT FROM pg_catalog.unnest(g.donors) AS x(id)
        WHERE private.donor_is_restricted_by_id(v_tenant, x.id) IS NOT FALSE
           OR (NOT v_sees_anonymous AND private.donor_chose_anonymity_by_id(v_tenant, x.id) IS NOT FALSE)) THEN
    RETURN pg_catalog.jsonb_build_object('linked', true, 'commitment', NULL);
  END IF;

  WITH "cohort" AS (
    SELECT c.id
      FROM public.recurring_cohorts AS c
     WHERE c.tenant_id = v_tenant AND c.group_id = g.id
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT 1
  ), "epoch" AS (
    SELECT private.recurring_schedule_facts(v_tenant, c.id,
             CASE WHEN g.commitment_status IN ('active', 'past_due')
                  THEN private.recurring_next_date(v_tenant, c.id) END) AS facts
      FROM public.recurring_schedule_epochs AS e
      JOIN "cohort" AS c ON c.id = e.cohort_id
     WHERE e.tenant_id = v_tenant
     ORDER BY e.epoch_num DESC
     LIMIT 1
  ), "terms" AS (
    SELECT DISTINCT ON (t.line_id) t.line_id, COALESCE(b.active_cents, t.amount_cents) AS amount_cents
      FROM public.recurring_line_terms AS t
      CROSS JOIN "cohort" AS c
      LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
     WHERE t.tenant_id = v_tenant AND t.group_id = g.id AND t.by_kind = 'intake'
     ORDER BY t.line_id, t.version_num DESC
  ), "lines" AS (
    SELECT pg_catalog.sum(t.amount_cents)::bigint AS total,
           pg_catalog.jsonb_agg(COALESCE(f.name,
             CASE WHEN wp.security_level IN ('standard', 'sensitive') THEN wp.display_name
                  ELSE wp.public_alias END, 'Monthly gift') ORDER BY l.line_num)
             FILTER (WHERE NOT l.is_fee_cover) AS labels
      FROM public.recurring_lines AS l
      JOIN "terms" AS t ON t.line_id = l.id
      LEFT JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
      LEFT JOIN public.missionaries AS w ON w.tenant_id = l.tenant_id AND w.id = l.missionary_id
      LEFT JOIN public.parties AS wp ON wp.tenant_id = w.tenant_id AND wp.id = w.party_id
     WHERE l.tenant_id = v_tenant AND l.group_id = g.id AND l.status = 'active'
  ), "gifts" AS (
    SELECT pg_catalog.count(*) AS total,
           pg_catalog.max(d.gift_date) FILTER (WHERE NOT EXISTS (
             SELECT FROM public.staged_gifts AS s
              WHERE s.tenant_id = d.tenant_id AND s.donation_id = d.id
                AND s.gift_date IS NULL AND s.status <> 'posted'
                AND NOT EXISTS (SELECT FROM public.posted_gifts AS p
                                 WHERE p.tenant_id = d.tenant_id AND p.donation_id = d.id))) AS last_date
      FROM public.recurring_invoices AS i
      JOIN public.donations AS d ON d.tenant_id = i.tenant_id AND d.id = i.donation_id
     WHERE i.tenant_id = v_tenant AND i.group_id = g.id
       AND (v_sees_anonymous OR NOT private.contribution_is_anonymous(d.tenant_id, d.id, d.is_anonymous))
  )
  SELECT pg_catalog.jsonb_build_object(
           'group_id', g.id,
           'status', CASE WHEN g.commitment_status <> 'active' THEN g.commitment_status
                          WHEN e.facts #>> '{pause,state}' IN ('paused', 'resume_blocked', 'resume_requested')
                            OR e.facts #>> '{pause,provider_paused}' = 'true' THEN 'paused'
                          WHEN e.facts #>> '{pause,state}' IN ('uncertain', 'resume_uncertain', 'changed') THEN 'unconfirmed'
                          ELSE 'active' END,
           'cadence', 'monthly',
           'amount_cents', ln.total,
           'currency', g.currency,
           'labels', COALESCE(ln.labels, '[]'::jsonb),
           'next_date', e.facts -> 'next_date',
           'gift_count', n.total,
           'last_gift_date', n.last_date)
    INTO v_commitment
    FROM "lines" AS ln
   CROSS JOIN "gifts" AS n
    LEFT JOIN "epoch" AS e ON true
   WHERE ln.total IS NOT NULL;

  RETURN pg_catalog.jsonb_build_object('linked', true, 'commitment', v_commitment);
END;
$function$;

CREATE OR REPLACE FUNCTION private.queue_recurring_change(p_tenant uuid, p_user_id uuid, p_donor uuid, p_group uuid, p_rev integer, p_key text, p_kind text, p_change jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  g public.recurring_groups;
  c public.recurring_cohorts;
  op public.recurring_provider_ops;
  v_key text;
  v_request jsonb;
  v_sub text;
  v_leg uuid;
  v_idem text;
  v_term integer;
  v_effective date;
  v_total bigint;
  v_fee bigint;
  v_due bigint;
  v_item jsonb;
  v_line uuid;
  v_setup uuid;
  v_answer jsonb;
  v_rev integer;
  v_stop uuid;
  v_record_only boolean;
  v_today date;
  v_occ uuid;
  v_terms record;
  v_pause jsonb;
  v_op_id uuid;
  v_event public.recurring_pause_events;
BEGIN
  c := private.lock_recurring_cohort(p_tenant,p_donor,p_group,p_kind='cancel_subscription');
  v_record_only := c.ctrl_state='control_lost';
  SELECT * INTO STRICT g FROM public.recurring_groups WHERE tenant_id=p_tenant AND id=p_group;
  IF p_key IS NULL OR length(btrim(p_key)) NOT BETWEEN 1 AND 200 OR p_rev IS NULL THEN
    RAISE EXCEPTION 'Missing request key or revision' USING ERRCODE='22023';
  END IF;
  v_key := encode(sha256(convert_to(p_user_id::text||':'||p_key,'UTF8')),'hex');
  v_request := jsonb_build_object('revision',p_rev+1,'change',p_change);
  IF p_kind IN ('pause_collection','resume_collection') THEN
    -- A pause that needs no provider change leaves only its record.
    SELECT * INTO v_event FROM public.recurring_pause_events
      WHERE tenant_id=p_tenant AND cohort_id=c.id AND key_digest=v_key;
    IF FOUND THEN
      IF v_event.command_rev<>p_rev OR (CASE v_event.kind
           WHEN 'opened' THEN p_kind='pause_collection' AND v_event.starts_on=(p_change->>'starts_on')::date
             AND v_event.resumes_on IS NOT DISTINCT FROM (p_change->>'resumes_on')::date
           ELSE p_kind='resume_collection' AND v_event.ended_on=(p_change->>'ends_on')::date END) IS NOT TRUE THEN
        RAISE EXCEPTION 'Request key reused' USING ERRCODE='40001';
      END IF;
      IF v_event.op_id IS NOT NULL THEN
        PERFORM private.recurring_require_sendable(p_tenant,c.id,v_event.op_id);
        SELECT * INTO STRICT op FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND id=v_event.op_id;
      END IF;
      RETURN jsonb_build_object('outcome',coalesce(op.status,'recorded'),'group_id',p_group,'revision',p_rev+1,'op_id',op.id)||p_change;
    END IF;
  END IF;
  SELECT * INTO op FROM public.recurring_provider_ops
    WHERE tenant_id=p_tenant AND cohort_id=c.id AND key_digest=v_key;
  IF FOUND THEN
    IF op.request_kind<>p_kind OR (op.req_params->'change') IS DISTINCT FROM p_change
       OR (op.req_params->>'revision')::integer IS DISTINCT FROM p_rev+1 THEN
      RAISE EXCEPTION 'Request key reused' USING ERRCODE='40001';
    END IF;
    IF v_record_only THEN
      IF op.status<>'parked' OR op.park_reason IS DISTINCT FROM 'binding_disconnected' THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
      END IF;
    ELSIF p_kind='cancel_subscription' THEN
      PERFORM private.recurring_resend_cancel(p_tenant,c.id);
      SELECT * INTO STRICT op FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND id=op.id;
    ELSE
      PERFORM private.recurring_require_sendable(p_tenant,c.id,op.id);
    END IF;
  ELSIF p_kind='cancel_subscription' AND g.commitment_status='stop_pending' THEN
    IF v_record_only THEN
      SELECT id INTO v_stop FROM public.recurring_provider_ops
       WHERE tenant_id=p_tenant AND cohort_id=c.id AND request_kind='cancel_subscription'
         AND status='parked' AND park_reason='binding_disconnected';
      IF NOT FOUND THEN
        RAISE EXCEPTION 'recurring_cancel_unsendable' USING ERRCODE='55000';
      END IF;
    ELSE
      v_stop := private.recurring_resend_cancel(p_tenant,c.id);
    END IF;
    SELECT * INTO STRICT op FROM public.recurring_provider_ops
      WHERE tenant_id=p_tenant AND id=v_stop;
    v_rev := g.commitment_revision;
  ELSE
    IF g.commitment_revision<>p_rev OR g.commitment_status NOT IN ('active','past_due') THEN
      RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE='40001';
    END IF;
    SELECT id,sub_id INTO STRICT v_leg,v_sub FROM public.recurring_execution_legs
      WHERE tenant_id=p_tenant AND cohort_id=c.id AND is_current AND sub_id IS NOT NULL
        AND provider_account_id=c.provider_account_id AND livemode=c.livemode;
    v_idem := 'rec:'||p_group;
    v_request := v_request || jsonb_build_object('sub_id',v_sub);
    IF p_kind<>'cancel_subscription' THEN
      PERFORM private.require_recurring_edit(p_tenant,p_group);
      PERFORM private.recurring_require_sendable(p_tenant,c.id,NULL);
    END IF;
    -- These name a date, or take effect on one. Wait until a new date holds.
    IF p_kind NOT IN ('cancel_subscription','set_payment_method')
       AND private.recurring_date_change(p_tenant,c.id)->>'state'='requested' THEN
      RAISE EXCEPTION 'recurring_change_unsendable' USING ERRCODE='55000';
    END IF;
    IF p_kind='update_item_amount' THEN
      v_line := (p_change->>'line_id')::uuid;
      IF EXISTS (SELECT FROM public.recurring_provider_ops o
                  WHERE o.tenant_id=p_tenant AND o.cohort_id=c.id AND o.request_kind=p_kind
                    AND (o.status IN ('queued','sending','retry_wait') OR o.unknown_out)) THEN
        RAISE EXCEPTION 'recurring_change_unsendable' USING ERRCODE='55000';
      END IF;
      IF (SELECT b.active_cents FROM public.recurring_item_bindings b
           WHERE b.tenant_id=p_tenant AND b.leg_id=v_leg AND b.line_id=v_line AND b.is_current) = (p_change->>'cents')::bigint THEN
        RAISE EXCEPTION 'Amount unchanged' USING ERRCODE='22023';
      END IF;
      v_fee := (p_change->>'fee')::bigint;
      v_effective := private.recurring_next_date(p_tenant,c.id);
      -- While a line is being ended, the total and its fee are not settled.
      IF EXISTS (SELECT FROM private.recurring_running_lines(p_tenant,p_group) r WHERE r.last_date<v_effective) THEN
        RAISE EXCEPTION 'recurring_line_ending' USING ERRCODE='55000';
      END IF;
      SELECT max(term_rev)+1 INTO v_term FROM public.recurring_line_terms WHERE tenant_id=p_tenant AND group_id=p_group;
      WITH latest AS (
        SELECT DISTINCT ON (l.id) l.id,l.is_fee_cover,l.fund_id,l.missionary_id,t.version_num,t.last_date,
          CASE WHEN l.is_fee_cover THEN v_fee WHEN l.id=v_line THEN (p_change->>'cents')::bigint ELSE b.active_cents END AS amount,
          t.amount_cents <> b.active_cents AS unconfirmed,
          b.item_id
        FROM public.recurring_lines l
        JOIN public.recurring_line_terms t ON t.tenant_id=l.tenant_id AND t.group_id=l.group_id AND t.line_id=l.id
        LEFT JOIN public.recurring_item_bindings b ON b.tenant_id=l.tenant_id AND b.line_id=l.id AND b.leg_id=v_leg AND b.is_current
        WHERE l.tenant_id=p_tenant AND l.group_id=p_group AND l.status='active'
        ORDER BY l.id,t.version_num DESC
      ), changed AS (
        INSERT INTO public.recurring_line_terms
          (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,amount_cents,effective_date,last_date,by_kind,by_user_id)
        SELECT p_tenant,p_group,id,v_term,version_num+1,fund_id,missionary_id,is_fee_cover,amount,v_effective,last_date,'donor',p_user_id
          -- A later revision must not inherit an earlier failed proposal on a sibling.
          -- Carry the confirmed cents forward without sending that item again.
          FROM latest WHERE ((id=v_line OR unconfirmed) AND NOT is_fee_cover OR is_fee_cover AND g.cover_fees)
            AND item_id IS NOT NULL AND amount BETWEEN 1 AND 99999999
        RETURNING line_id,amount_cents,is_fee_cover
      )
      SELECT (SELECT CASE WHEN bool_and(item_id IS NOT NULL) THEN sum(amount) END FROM latest WHERE NOT is_fee_cover),
        jsonb_agg(jsonb_build_object('item_id',l.item_id,'line_id',x.line_id,'amount_cents',x.amount_cents) ORDER BY x.is_fee_cover)
          FILTER (WHERE x.line_id=v_line OR x.is_fee_cover)
        INTO v_total,v_item FROM changed x JOIN latest l ON l.id=x.line_id;
      -- The fee of now, or none. An organization that doesn't ask donors for
      -- the fee never gets a higher one out of a gift that already runs.
      SELECT CASE WHEN NOT g.cover_fees THEN 0
                  WHEN s.fee->>'choice'='off' THEN least(s.due,(
                    SELECT b.active_cents FROM public.recurring_item_bindings b
                      JOIN public.recurring_lines l ON l.tenant_id=b.tenant_id AND l.id=b.line_id AND l.is_fee_cover
                     WHERE b.tenant_id=p_tenant AND b.leg_id=v_leg AND b.is_current))
                  ELSE s.due END
        INTO v_due
        FROM (SELECT f.fee,round((v_total+30)*10000::numeric/(10000-(f.fee->>'rate_bps')::integer))::bigint-v_total AS due
                FROM (SELECT private.checkout_card_fee(p_tenant) AS fee) f) s;
      IF v_effective IS NOT NULL AND g.cover_fees AND v_fee<>v_due THEN
        RAISE EXCEPTION 'recurring_fee_changed' USING ERRCODE='55000';
      END IF;
      IF v_effective IS NULL OR v_total IS NULL OR v_fee IS DISTINCT FROM v_due
         OR v_total+v_fee NOT BETWEEN 50 AND 99999999 OR jsonb_array_length(v_item) IS DISTINCT FROM (CASE WHEN g.cover_fees THEN 2 ELSE 1 END) THEN
        RAISE EXCEPTION 'Invalid monthly amount or line' USING ERRCODE='22023';
      END IF;
      -- After every last date still to come, what is left is charged too. Its fee
      -- never rises above the one this change sets.
      IF EXISTS (
        WITH ends AS (
          SELECT CASE WHEN r.line_id=v_line THEN (p_change->>'cents')::bigint ELSE r.active_cents END AS cents,r.last_date
            FROM private.recurring_running_lines(p_tenant,p_group) r WHERE NOT r.is_fee_cover
        )
        SELECT FROM (SELECT DISTINCT n.last_date FROM ends n WHERE n.last_date IS NOT NULL) b
         CROSS JOIN LATERAL (
           SELECT sum(n.cents)::bigint AS cents FROM ends n WHERE n.last_date IS NULL OR n.last_date>b.last_date) rest
         WHERE rest.cents+least(v_fee,round((rest.cents+30)*10000::numeric
                 /(10000-(private.checkout_card_fee(p_tenant)->>'rate_bps')::integer))::bigint-rest.cents)<50) THEN
        RAISE EXCEPTION 'recurring_rest_too_small' USING ERRCODE='22023';
      END IF;
      v_idem := v_idem||':rev:'||(p_rev+1)||':update_amount';
      v_request := v_request||jsonb_build_object('items',v_item,'currency',g.currency,'term_rev',v_term,
        'effective_date',v_effective,'new_total_cents',v_total+v_fee,'proration_behavior','none');
    ELSIF p_kind='set_payment_method' THEN
      v_setup := (p_change->>'setup_id')::uuid;
      UPDATE public.recurring_pm_setups SET status='applied',updated_at=now()
        WHERE tenant_id=p_tenant AND id=v_setup AND cohort_id=c.id AND binding_id=c.binding_id
          AND provider_account_id=c.provider_account_id AND livemode=c.livemode AND customer_id=c.customer_id
          AND req_user_id=p_user_id AND status='created' AND setup_intent_id=p_change->>'setup_intent_id'
          AND created_at>clock_timestamp()-interval '1 hour';
      IF NOT FOUND OR (p_change->>'pm_id' ~ '^pm_[a-zA-Z0-9]+$') IS NOT TRUE THEN
        RAISE EXCEPTION 'Unknown card setup' USING ERRCODE='P0002';
      END IF;
      v_idem := v_idem||':pm:'||v_setup||':set_pm';
      v_request := v_request||p_change||jsonb_build_object('proration_behavior','none');
    ELSIF p_kind='skip_occurrence' THEN
      v_effective := (p_change->>'date')::date;
      IF v_effective IS NULL THEN
        RAISE EXCEPTION 'Missing gift date' USING ERRCODE='22023';
      END IF;
      SELECT (clock_timestamp() AT TIME ZONE e.giving_tz)::date INTO STRICT v_today
        FROM public.recurring_schedule_epochs e
       WHERE e.tenant_id=p_tenant AND e.cohort_id=c.id ORDER BY e.epoch_num DESC LIMIT 1;
      IF v_effective<=v_today OR EXISTS (
        SELECT FROM public.recurring_invoices i
          JOIN public.recurring_schedule_epochs e ON e.tenant_id=i.tenant_id AND e.cohort_id=c.id
         WHERE i.tenant_id=p_tenant AND i.group_id=p_group AND i.leg_id=v_leg AND i.reason='subscription_cycle'
           AND (i.period_start AT TIME ZONE e.giving_tz)::date=v_effective) THEN
        RAISE EXCEPTION 'recurring_skip_too_late' USING ERRCODE='55000';
      END IF;
      IF v_effective IS DISTINCT FROM private.recurring_next_date(p_tenant,c.id) THEN
        RAISE EXCEPTION 'Monthly gift changed' USING ERRCODE='40001';
      END IF;
      IF coalesce(private.recurring_schedule_facts(p_tenant,c.id,v_effective)#>>'{pause,state}','failed')<>'failed' THEN
        RAISE EXCEPTION 'recurring_gift_paused' USING ERRCODE='55000';
      END IF;
      IF private.recurring_skip_facts(p_tenant,c.id,v_effective)#>>'{skip,state}' IN ('requested','confirmed','uncertain') THEN
        RAISE EXCEPTION 'recurring_skip_open' USING ERRCODE='55000';
      END IF;
      -- A failed earlier request leaves its row planned. Name the same row again.
      SELECT o.id INTO v_occ FROM public.recurring_occurrences o
       WHERE o.tenant_id=p_tenant AND o.leg_id=v_leg AND o.scheduled_date=v_effective
         AND o.period_start IS NULL AND o.status='scheduled'
       ORDER BY o.occ_num LIMIT 1;
      IF v_occ IS NULL THEN
        SELECT * INTO STRICT v_terms FROM private.recurring_terms_on(p_tenant,p_group,c.id,v_effective,clock_timestamp());
        INSERT INTO public.recurring_occurrences
          (tenant_id,cohort_id,leg_id,epoch_id,term_rev,occ_num,scheduled_date,expected_cents,status)
        SELECT p_tenant,c.id,v_leg,v_terms.epoch_id,v_terms.term_rev,coalesce(max(o.occ_num),0)+1,v_effective,v_terms.expected_cents,'scheduled'
          FROM public.recurring_occurrences o WHERE o.tenant_id=p_tenant AND o.leg_id=v_leg
        RETURNING id INTO v_occ;
      END IF;
      v_idem := v_idem||':rev:'||(p_rev+1)||':skip';
      v_request := v_request||jsonb_build_object('occurrence_id',v_occ,'user_id',p_user_id,'proration_behavior','none');
    ELSIF p_kind IN ('pause_collection','resume_collection') THEN
      v_pause := private.record_recurring_pause(p_tenant,p_user_id,p_group,c.id,p_rev,v_key,p_kind,p_change);
      v_op_id := (v_pause->>'op_id')::uuid;
      v_idem := v_idem||':rev:'||(p_rev+1)||':'||p_kind;
      v_request := v_request||jsonb_build_object('first_date',v_pause->'first_date','user_id',p_user_id);
    ELSIF p_kind='cancel_subscription' THEN
      UPDATE public.recurring_groups SET cancel_at=now(),cancel_kind='donor',cancel_user_id=p_user_id,commitment_status='stop_pending'
        WHERE tenant_id=p_tenant AND id=p_group;
      v_idem := v_idem||':cancel';
      v_request := v_request||jsonb_build_object('invoice_now',false,'prorate',false);
    ELSE
      RAISE EXCEPTION 'Invalid operation' USING ERRCODE='22023';
    END IF;
    UPDATE public.recurring_groups SET commitment_revision=commitment_revision+1,updated_at=now() WHERE tenant_id=p_tenant AND id=p_group;
    UPDATE public.recurring_cohorts SET cohort_rev=cohort_rev+1,updated_at=now() WHERE tenant_id=p_tenant AND id=c.id;
    IF v_pause IS NOT NULL AND v_op_id IS NULL THEN
      RETURN jsonb_build_object('outcome','recorded','group_id',p_group,'revision',p_rev+1,'op_id',NULL)||p_change;
    END IF;
    INSERT INTO public.recurring_provider_ops
      (id,tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,idem_key,key_digest,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out,park_reason,parked_at)
    SELECT coalesce(v_op_id,gen_random_uuid()),p_tenant,p_group,c.id,coalesce(max(cohort_seq),0)+1,c.binding_id,c.provider_account_id,c.livemode,
      coalesce(v_pause->>'send',p_kind),v_idem,v_key,v_request,encode(sha256(convert_to(v_request::text,'UTF8')),'hex'),
      CASE WHEN v_record_only THEN 'parked' ELSE 'queued' END,0,8,now(),false,
      CASE WHEN v_record_only THEN 'binding_disconnected' END,
      CASE WHEN v_record_only THEN clock_timestamp() END
    FROM public.recurring_provider_ops WHERE tenant_id=p_tenant AND cohort_id=c.id
    RETURNING * INTO op;
  END IF;
  v_answer := jsonb_build_object('outcome',op.status,'group_id',p_group,'revision',COALESCE(v_rev,p_rev+1),'op_id',op.id);
  IF p_kind='update_item_amount' THEN
    RETURN v_answer||jsonb_build_object('term_rev',op.req_params->'term_rev','effective_date',op.req_params->'effective_date','new_total_cents',op.req_params->'new_total_cents');
  ELSIF p_kind='skip_occurrence' THEN
    RETURN v_answer||jsonb_build_object('effective_date',op.req_params#>'{change,date}');
  ELSIF p_kind IN ('pause_collection','resume_collection') THEN
    RETURN v_answer||p_change;
  ELSIF p_kind='cancel_subscription' THEN
    RETURN v_answer||jsonb_build_object('status',CASE WHEN g.commitment_status='cancelled' THEN 'cancelled' ELSE 'stop_pending' END);
  END IF;
  RETURN v_answer;
END;
$function$;

CREATE OR REPLACE FUNCTION private.refresh_recurring_request_task(p_tenant uuid, p_op uuid, p_ended boolean)
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
DECLARE
  op public.recurring_provider_ops%ROWTYPE;
  item public.mission_control_attention_items%ROWTYPE;
  v_group text;
  v_lost boolean;
  v_waiting boolean;
  v_date text;
  v_title text;
  v_text text;
  v_link jsonb;
  v_task uuid;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT o.* INTO STRICT op
    FROM public.recurring_provider_ops AS o
   WHERE o.tenant_id = p_tenant AND o.id = p_op;
  SELECT g.commitment_status, b.status = 'disconnected'
    INTO STRICT v_group, v_lost
    FROM public.recurring_groups AS g
    JOIN public.payment_account_bindings AS b ON b.tenant_id = g.tenant_id AND b.id = op.binding_id
   WHERE g.tenant_id = p_tenant AND g.id = op.group_id;

  v_waiting := (op.status IN ('parked', 'dead_letter')
                OR (op.status = 'refused' AND op.request_kind = 'cancel_subscription'))
    AND NOT EXISTS (
      SELECT FROM public.recurring_provider_ops AS n
       WHERE n.tenant_id = p_tenant AND n.cohort_id = op.cohort_id
         AND n.request_kind = op.request_kind AND n.cohort_seq > op.cohort_seq
         AND (n.req_params #>> '{change,line_id}', n.req_params #>> '{change,date}', n.req_params ->> 'invoice_id')
             IS NOT DISTINCT FROM
             (op.req_params #>> '{change,line_id}', op.req_params #>> '{change,date}', op.req_params ->> 'invoice_id'))
    AND CASE op.request_kind
      WHEN 'cancel_subscription' THEN v_group = 'stop_pending'
      WHEN 'create_subscription' THEN NOT v_lost AND v_group = 'pending'
      WHEN 'disable_invoice_auto_advance' THEN NOT v_lost AND EXISTS (
        SELECT FROM public.recurring_invoices AS i
         WHERE i.tenant_id = p_tenant AND i.group_id = op.group_id
           AND i.provider_account_id = op.provider_account_id AND i.livemode = op.livemode
           AND i.invoice_id = op.req_params ->> 'invoice_id'
           AND i.invoice_status IN ('draft', 'open', 'payment_failed'))
      WHEN 'skip_occurrence' THEN NOT v_lost AND v_group IN ('active', 'past_due')
        AND COALESCE(private.recurring_skip_invoice(p_tenant, p_op), 'open') IN ('draft', 'open')
      -- A pause that was not made asks for nothing once every date it named has
      -- its invoice. One without an end, or one that may stand, keeps asking.
      WHEN 'pause_collection' THEN NOT v_lost AND v_group IN ('active', 'past_due')
        AND (op.unknown_out OR op.req_params #>> '{change,resumes_on}' IS NULL OR EXISTS (
          SELECT FROM private.recurring_gift_dates(p_tenant, op.cohort_id, (op.req_params ->> 'first_date')::date,
              (op.req_params #>> '{change,resumes_on}')::date - 1) AS d(gift)
           WHERE NOT EXISTS (
             SELECT FROM public.recurring_invoices AS i
               JOIN LATERAL (SELECT s.giving_tz FROM public.recurring_schedule_epochs AS s
                              WHERE s.tenant_id = p_tenant AND s.cohort_id = op.cohort_id
                              ORDER BY s.epoch_num DESC LIMIT 1) AS e ON true
              WHERE i.tenant_id = p_tenant AND i.group_id = op.group_id AND i.reason = 'subscription_cycle'
                AND i.invoice_status NOT IN ('draft', 'open')
                AND (i.period_start AT TIME ZONE e.giving_tz)::date = d.gift)))
      WHEN 'resume_collection' THEN false
      WHEN 'check_collection' THEN false
      WHEN 'end_lines' THEN false
      ELSE NOT v_lost AND v_group IN ('active', 'past_due')
    END;

  SELECT a.* INTO item
    FROM public.mission_control_attention_items AS a
   WHERE a.tenant_id = p_tenant AND a.dedupe_key = 'recurring-request:' || p_op::text
     FOR NO KEY UPDATE;

  IF NOT v_waiting THEN
    IF item.id IS NULL THEN
      RETURN;
    END IF;
    UPDATE public.mission_control_tasks AS t
       SET status = 'completed', completed_at = v_now, updated_at = v_now
     WHERE t.tenant_id = p_tenant AND t.id = item.task_id AND t.status IN ('open', 'in_progress');
    UPDATE public.mission_control_attention_items AS a
       SET status = 'resolved', resolved_at = v_now, updated_at = v_now
     WHERE a.tenant_id = p_tenant AND a.id = item.id AND a.status = 'open';
    RETURN;
  END IF;

  IF item.id IS NOT NULL AND NOT (p_ended AND item.status IN ('resolved', 'dismissed')) THEN
    RETURN;
  END IF;

  v_date := pg_catalog.to_char((op.req_params #>> '{change,date}')::date, 'FMMonth FMDD, YYYY');
  v_title := CASE op.request_kind
    WHEN 'cancel_subscription' THEN 'Stop a monthly gift that may still be charged'
    ELSE 'Check a monthly gift request that was not confirmed' END;
  v_link := pg_catalog.jsonb_build_object('destination', CASE op.request_kind
    WHEN 'cancel_subscription' THEN 'stopping_monthly_gifts' ELSE 'monthly_gifts' END,
    'answers', private.monthly_request_answers(op.request_kind));
  v_text := CASE op.request_kind
    WHEN 'cancel_subscription' THEN
      'A donor or staff member asked to stop a monthly gift, but the payment provider has not confirmed the stop. The donor may still be charged. Retry the stop in Contributions. If it cannot be retried there, cancel the subscription with the payment provider.'
    WHEN 'create_subscription' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed the start of a monthly gift. The donor may be charged for a gift that Core still shows as starting. Check the subscription with the payment provider.'
      ELSE
      'A monthly gift did not start, because the request to the payment provider was not made. Contact the donor, who can start the gift again.'
      END
    WHEN 'update_item_amount' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed an amount change for a monthly gift. The donor may be charged the old or the new amount. Check the subscription with the payment provider.'
      ELSE
      'An amount change for a monthly gift was not made. The donor will be charged the last confirmed amount. Contact the donor, who can make the change again.'
      END
    WHEN 'set_payment_method' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed a card change for a monthly gift. The next payment may use the previous card. Check the subscription with the payment provider.'
      ELSE
      'A card change for a monthly gift was not made. The previous card is still in use. Contact the donor, who can make the change again.'
      END
    WHEN 'skip_occurrence' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed that a monthly gift will be skipped on ' || v_date || '. The donor may still be charged for that date. Check the subscription with the payment provider.'
      ELSE
      'A donor asked to skip a monthly gift on ' || v_date || ', but the skip was not made. The donor may still be charged for that date. Contact the donor, who can ask again before then.'
      END
    WHEN 'change_next_date' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed a new date, ' || v_date || ', for a monthly gift. The donor may be charged on the old or the new date. Check the subscription with the payment provider.'
      ELSE
      'A donor asked to move a monthly gift to ' || v_date || ', but the date was not changed. The donor will be charged on the old date. Contact the donor, who can ask again.'
      END
    WHEN 'pause_collection' THEN CASE WHEN op.unknown_out THEN
      'The payment provider has not confirmed that a monthly gift is paused. The donor may still be charged. Check the subscription with the payment provider.'
      ELSE
      'A donor asked to pause a monthly gift, but the pause was not made. The donor may still be charged. Contact the donor, who can ask again.'
      END
    ELSE
      'A monthly payment failed, and the payment provider has not confirmed that it will not collect it again by itself. The donor may be charged later without notice. Check the invoice with the payment provider.'
    END || ' Commitment ' || op.group_id::text || '.';

  IF item.id IS NOT NULL THEN
    UPDATE public.mission_control_tasks AS t
       SET status = 'open', completed_at = NULL, dismissed_at = NULL, dismissed_reason = NULL,
           title = v_title, description = v_text, updated_at = v_now
     WHERE t.tenant_id = p_tenant AND t.id = item.task_id AND t.status IN ('completed', 'dismissed');
    UPDATE public.mission_control_attention_items AS a
       SET status = 'open', resolved_at = NULL, dismissed_at = NULL, summary = v_text, details = v_link,
           last_seen_at = v_now, updated_at = v_now
     WHERE a.tenant_id = p_tenant AND a.id = item.id;
    RETURN;
  END IF;

  INSERT INTO public.mission_control_tasks
    (tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind)
  VALUES (p_tenant, v_title, v_text, 'open', 'high', 'payments', 'recurring_request_unconfirmed', 'system')
  RETURNING id INTO v_task;
  INSERT INTO public.mission_control_task_links
    (tenant_id, task_id, record_type, record_id, relationship, metadata)
  VALUES (p_tenant, v_task, 'recurring_provider_op', p_op::text, 'recurring_request_unconfirmed',
          pg_catalog.jsonb_build_object('group_id', op.group_id, 'request_kind', op.request_kind));
  INSERT INTO public.mission_control_attention_items
    (tenant_id, task_id, dedupe_key, issue_type, urgency, summary, details, first_seen_at, last_seen_at)
  VALUES (p_tenant, v_task, 'recurring-request:' || p_op::text, 'recurring_request_unconfirmed', 'high',
          v_text, v_link, COALESCE(op.parked_at, op.updated_at), v_now);
END $function$;

CREATE OR REPLACE FUNCTION private.require_settled_fund_commitments()
 RETURNS trigger
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE = '25001';
  END IF;

  -- A confirmed stop ends future charges, not the need to allocate money
  -- already collected. Keep every original destination available for review:
  -- the one each line had in the invoice's own revision, however often it was
  -- changed since. Staff allocate by the same rule (recurring_lines_at).
  IF EXISTS (
    SELECT FROM public.recurring_invoices i
    JOIN public.recurring_invoice_cases c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
    WHERE i.tenant_id = OLD.tenant_id
      AND i.group_id IN (
        SELECT r.group_id FROM public.recurring_lines r WHERE r.tenant_id = OLD.tenant_id AND r.fund_id = OLD.id
        UNION ALL
        SELECT t.group_id FROM public.recurring_line_terms t WHERE t.tenant_id = OLD.tenant_id AND t.fund_id = OLD.id)
      AND i.invoice_status = 'reconciliation_needed' AND i.donation_id IS NULL
      AND c.resolved_at IS NULL AND c.paid_cents > 0
      AND EXISTS (
        SELECT FROM private.recurring_lines_at(i.tenant_id, i.group_id, i.term_rev) AS l WHERE l.fund_id = OLD.id)
  ) THEN
    RAISE EXCEPTION 'Allocate the money collected for this fund in monthly gift review before closing it.'
      USING ERRCODE = '23514';
  END IF;

  IF EXISTS (
    SELECT FROM public.recurring_lines r
    JOIN public.recurring_groups g ON g.tenant_id = r.tenant_id AND g.id = r.group_id
    LEFT JOIN public.recurring_cohorts c ON c.tenant_id = g.tenant_id AND c.group_id = g.id
    LEFT JOIN public.recurring_execution_legs l ON l.tenant_id = c.tenant_id AND l.cohort_id = c.id
    LEFT JOIN public.recurring_provider_ops o
      ON o.tenant_id = c.tenant_id AND o.cohort_id = c.id AND o.group_id = g.id
     AND o.request_kind = 'create_subscription'
    WHERE r.tenant_id = OLD.tenant_id AND r.fund_id = OLD.id
      -- A line that the provider confirmed as ended is settled below.
      AND NOT (r.status = 'ended'
        AND NOT EXISTS (
          SELECT FROM public.recurring_item_bindings b
           WHERE b.tenant_id = r.tenant_id AND b.line_id = r.id AND b.is_current)
        AND NOT EXISTS (
          SELECT FROM public.recurring_provider_ops x
           WHERE x.tenant_id = r.tenant_id AND x.group_id = r.group_id AND x.request_kind = 'end_lines'
             AND (x.unknown_out OR x.status IN ('queued', 'sending', 'retry_wait', 'parked'))
             AND x.req_params -> 'remove' @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('line_id', r.id))))
      AND (
        g.commitment_status NOT IN ('cancelled', 'not_started')
        OR o.unknown_out OR o.status IN ('queued', 'sending', 'retry_wait', 'parked')
        -- A local end can also mean unpaid. Require a terminal subscription
        -- or affirmative evidence that the create had no effect.
        OR (CASE WHEN l.sub_id IS NOT NULL
              THEN l.p_status IN ('canceled', 'incomplete_expired')
              ELSE g.commitment_status = 'not_started' AND l.p_status IS NULL
                   AND o.status IN ('refused', 'dead_letter', 'abandoned')
            END) IS NOT TRUE
        OR EXISTS (
          SELECT FROM public.recurring_invoices i
           WHERE i.tenant_id = g.tenant_id AND i.group_id = g.id
             AND i.invoice_status IN ('draft', 'open', 'payment_failed')
             AND i.due_cents > i.paid_cents
        )
      )
  ) THEN
    RAISE EXCEPTION 'This fund is still open. Contact the donors about their monthly gifts and confirm that future charges have stopped before closing it.'
      USING ERRCODE = '23514';
  END IF;
  -- A line that ended or moved away is charged no more for this fund, whatever
  -- the rest of the gift does. Only an unpaid invoice can still bring money: the
  -- expected one for what its own revision charged on its date, any other one
  -- for every destination that staff could allocate it to.
  IF EXISTS (
    SELECT FROM public.recurring_invoices i
      LEFT JOIN public.recurring_occurrences o ON o.tenant_id = i.tenant_id AND o.id = i.occurrence_id
     WHERE i.tenant_id = OLD.tenant_id
       AND i.group_id IN (
         SELECT r.group_id FROM public.recurring_lines r WHERE r.tenant_id = OLD.tenant_id AND r.fund_id = OLD.id
         UNION ALL
         SELECT t.group_id FROM public.recurring_line_terms t WHERE t.tenant_id = OLD.tenant_id AND t.fund_id = OLD.id)
       AND i.invoice_status IN ('draft', 'open', 'payment_failed') AND i.due_cents > i.paid_cents
       AND CASE WHEN i.due_cents = o.expected_cents
         THEN EXISTS (
           SELECT FROM private.recurring_terms_due(i.tenant_id, i.group_id, o.term_rev, o.scheduled_date) AS d WHERE d.fund_id = OLD.id)
         ELSE EXISTS (
           SELECT FROM private.recurring_lines_at(i.tenant_id, i.group_id, i.term_rev) AS l WHERE l.fund_id = OLD.id)
       END
  ) THEN
    RAISE EXCEPTION 'The last payment of a monthly gift for this fund is not settled. Try again when it is.'
      USING ERRCODE = '23514';
  END IF;
  -- A gift that was due before the change took effect may not have an invoice yet.
  IF EXISTS (
    SELECT FROM public.recurring_line_terms t
      JOIN public.recurring_groups g ON g.tenant_id = t.tenant_id AND g.id = t.group_id
      JOIN public.recurring_line_terms n ON n.tenant_id = t.tenant_id AND n.line_id = t.line_id AND n.version_num = t.version_num + 1
     WHERE t.tenant_id = OLD.tenant_id AND t.fund_id = OLD.id AND n.fund_id IS DISTINCT FROM t.fund_id
       AND n.effective_date > (pg_catalog.clock_timestamp() AT TIME ZONE 'UTC')::date - 4
       AND g.commitment_status NOT IN ('cancelled', 'not_started')
  ) THEN
    RAISE EXCEPTION 'A monthly gift moved away from this fund, but its last payment for this fund is not settled. Try again when it is.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END;
$function$;

REVOKE ALL ON FUNCTION private.recurring_terms_due(uuid, uuid, integer, date) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_lines_at(uuid, uuid, integer) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_line_label(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_running_lines(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_fee_for(uuid, uuid, bigint) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.add_recurring_terms(uuid, uuid, uuid, date, uuid, date, bigint, text, text, timestamptz) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.schedule_recurring_line_end(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.postpone_recurring_line_end(uuid, uuid, text, boolean) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_change_plan(uuid, uuid, uuid, text, uuid, uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.add_recurring_epoch(uuid, uuid, date, date, integer, date) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.confirm_recurring_next_date(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.change_recurring_schedule(uuid, uuid, uuid, uuid, text, uuid, uuid, uuid, date, date, integer, text) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_date_change(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_terms_due(uuid, uuid, integer, date) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_lines_at(uuid, uuid, integer) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_line_label(uuid, uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_running_lines(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_fee_for(uuid, uuid, bigint) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.add_recurring_terms(uuid, uuid, uuid, date, uuid, date, bigint, text, text, timestamptz) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.schedule_recurring_line_end(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.postpone_recurring_line_end(uuid, uuid, text, boolean) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_change_plan(uuid, uuid, uuid, text, uuid, uuid, uuid, date) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.add_recurring_epoch(uuid, uuid, date, date, integer, date) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.confirm_recurring_next_date(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.change_recurring_schedule(uuid, uuid, uuid, uuid, text, uuid, uuid, uuid, date, date, integer, text) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_date_change(uuid, uuid) TO tenant_guard;

CREATE OR REPLACE FUNCTION private.refresh_task_attention(p_tenant uuid, p_task uuid)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER
SET search_path = '' AS $$
DECLARE
  t public.mission_control_tasks%ROWTYPE;
  applies boolean := false;
  instruction text;
  link jsonb := '{}'::jsonb;
  gift uuid;
  commitment uuid;
  restart_reason text;
  readable boolean;
  staged uuid;
  seen timestamptz := pg_catalog.clock_timestamp();
BEGIN
  -- The registry. Every other task kind is left to its own projection.
  SELECT * INTO t FROM public.mission_control_tasks AS task
   WHERE task.tenant_id = p_tenant AND task.id = p_task AND task.created_by_kind = 'system'
     AND ((task.source_module = 'payments'
           AND task.issue_type IN ('payment_account_disconnected','payment_account_restricted',
             'recurring_reconciliation', 'recurring_retry_fired',
             'recurring_skip_paid', 'recurring_pause_paid',
             'recurring_subscription_conflict', 'recurring_resume_blocked',
             'recurring_collection_changed', 'recurring_pause_overran', 'recurring_line_not_ended'))
       OR (task.source_module = 'contribution_operations' AND task.issue_type = 'receipt_failed'))
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  IF t.issue_type = 'receipt_failed' THEN
    SELECT d.id, d.intake_format = 'legacy_header' OR d.status IN ('processing','completed','failed','refunded'),
           CASE WHEN pg_catalog.pg_input_is_valid(l.metadata->>'staged_gift_id', 'uuid')
                THEN (l.metadata->>'staged_gift_id')::uuid END
      INTO gift, readable, staged
      FROM public.mission_control_task_links AS l
      JOIN public.donations AS d ON d.tenant_id = l.tenant_id
       AND d.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
     WHERE l.tenant_id = p_tenant AND l.task_id = p_task
       AND l.record_type = 'contribution' AND l.relationship = 'bulk_action_failure'
     ORDER BY l.created_at, l.id LIMIT 1;
    -- Any receipt resend queued for the gift since the failure did the work.
    applies := gift IS NOT NULL AND NOT EXISTS (
      SELECT 1 FROM public.workflow_dispatch_requests AS w
       WHERE w.tenant_id = p_tenant AND w.subject_type = 'staged_gift' AND w.subject_id = staged::text
         AND w.workflow_name = 'contributions/receipt-resend.requested'
         AND w.context->>'donationId' = gift::text AND w.created_at >= t.created_at
    );
    instruction := 'A bulk resend could not queue this receipt. Staff with permission to manage receipts can retry from the contribution.';
    IF readable THEN link := pg_catalog.jsonb_build_object('contributionId', gift); END IF;
  ELSIF t.issue_type LIKE 'recurring%' THEN
    SELECT g.id,
           CASE t.issue_type
             WHEN 'recurring_reconciliation' THEN c.resolved_at IS NULL
             WHEN 'recurring_resume_blocked' THEN g.commitment_status IN ('active', 'past_due') AND held.id IS NOT NULL
             WHEN 'recurring_line_not_ended' THEN g.commitment_status IN ('active', 'past_due')
             WHEN 'recurring_collection_changed' THEN g.commitment_status NOT IN ('cancelled', 'not_started')
             WHEN 'recurring_subscription_conflict' THEN g.commitment_status NOT IN ('cancelled', 'not_started')
             ELSE true END,
           CASE WHEN held.id IS NOT NULL THEN COALESCE((
             SELECT CASE
                      WHEN o.unknown_out THEN 'outcome_unknown'
                      WHEN held.ctrl_state = 'quarantined' AND (o.status = 'parked'
                        OR (o.status = 'dead_letter' AND o.last_error IN
                            ('subscription_unread', 'stripe_authentication', 'lease_budget_spent'))
                        OR (o.req_params ? 'pause_op' AND (o.status = 'retry_wait'
                          OR o.last_error IN ('account_disconnected', 'cohort_quarantined', 'subscription_unread',
                                              'stripe_authentication', 'lease_budget_spent', 'provider_unreachable',
                                              'invoice_draft', 'invoice_awaited'))))
                        THEN 'cohort_quarantined'
                      ELSE 'provider_refusal'
                    END
               FROM public.recurring_provider_ops AS o
               JOIN public.recurring_provider_ops AS paused ON paused.tenant_id = o.tenant_id
                AND paused.id = private.recurring_held_pause(p_tenant, held.id)
              WHERE o.tenant_id = p_tenant AND o.cohort_id = held.id
                AND o.request_kind = 'resume_collection' AND o.cohort_seq > paused.cohort_seq
                AND (NOT o.req_params ? 'pause_op' OR o.req_params ->> 'pause_op' = l.metadata ->> 'key')
                AND (o.status IN ('refused', 'dead_letter', 'parked')
                     OR (o.status IN ('queued', 'sending', 'retry_wait') AND
                         (o.unknown_out OR (o.req_params ? 'pause_op' AND o.last_error IS NOT NULL))))
              -- Queueing or claiming an operation retains its previous error.
              -- A separate terminal answer wins if the old time is missing.
              ORDER BY o.unknown_out DESC,
                       CASE WHEN o.status IN ('queued', 'sending') AND NOT o.unknown_out
                            THEN (o.res_payload ->> 'prior_result_at')::timestamptz
                            ELSE o.updated_at END DESC NULLS LAST, o.cohort_seq DESC LIMIT 1
           ), CASE WHEN held.ctrl_state = 'quarantined' THEN 'cohort_quarantined' END) END
      INTO commitment, applies, restart_reason
      FROM public.mission_control_task_links AS l
      LEFT JOIN public.recurring_invoice_cases AS c ON c.tenant_id = p_tenant AND l.record_type = 'recurring_invoice_case'
       AND c.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
      LEFT JOIN public.recurring_invoices AS i ON i.tenant_id = p_tenant AND i.id = c.inv_row_id
      JOIN public.recurring_groups AS g ON g.tenant_id = p_tenant
       AND g.id = CASE WHEN l.record_type = 'recurring_invoice_case' THEN i.group_id
                       WHEN l.record_type = 'recurring_group' AND pg_catalog.pg_input_is_valid(l.record_id, 'uuid')
                       THEN l.record_id::uuid END
      LEFT JOIN public.recurring_cohorts AS held ON t.issue_type = 'recurring_resume_blocked'
       AND held.tenant_id = p_tenant AND held.group_id = g.id
       AND private.recurring_held_pause(p_tenant, held.id)::text = l.metadata ->> 'key'
     WHERE l.tenant_id = p_tenant AND l.task_id = p_task
       AND l.relationship IN ('recurring_invoice_case_opened', t.issue_type)
     ORDER BY l.created_at, l.id LIMIT 1;
    applies := COALESCE(applies, false);
    instruction := CASE t.issue_type
      WHEN 'recurring_reconciliation' THEN
        'A payment for a monthly gift does not match that gift, so no gift was recorded for it. Review the payment in Contributions.'
      WHEN 'recurring_retry_fired' THEN
        'The payment provider collected a failed monthly payment again after Core had turned that off. One gift was recorded. Check the retry settings with the payment provider.'
      WHEN 'recurring_skip_paid' THEN
        'A monthly gift was charged on a date the donor asked to skip. One gift was recorded. Ask the donor whether to keep or refund it.'
      WHEN 'recurring_pause_paid' THEN
        'A monthly gift was charged on a date the donor had paused. One gift was recorded. Ask the donor whether to keep or refund it.'
      WHEN 'recurring_subscription_conflict' THEN
        'The payment provider sent two different reports about a monthly gift at the same moment, so Core kept the first one. Check the status of the subscription with the payment provider.'
      WHEN 'recurring_resume_blocked' THEN CASE restart_reason
        WHEN 'outcome_unknown' THEN
          'The payment provider did not confirm whether this monthly gift restarted. Check the subscription with the payment provider before trying again.'
        WHEN 'cohort_quarantined' THEN
          'This monthly gift is quarantined. Core cannot restart it automatically. Review the gift and check the subscription with the payment provider.'
        ELSE 'A paused monthly gift could not start again. Check the card and the subscription with the payment provider.' END
      WHEN 'recurring_line_not_ended' THEN
        'A donor ended part of a monthly gift, but it could not be taken off at the payment provider, so the donor may still be charged for it. Core asks again each day. Check the subscription with the payment provider, and any other follow-up about this gift.'
      WHEN 'recurring_collection_changed' THEN
        'The payment provider reported a change to the collection of a monthly gift that Core did not ask for. Ask who changed it, then check the subscription with the payment provider.'
      ELSE
        'A monthly gift was not taken after its pause had ended, and it will not be collected later. Tell the donor if they expected it.'
    END || ' Commitment ' || commitment::text || '.';
    link := '{"destination":"monthly_gifts","answers":["dismissed"]}'::jsonb;
  ELSE
    applies := EXISTS (
      SELECT 1 FROM public.mission_control_task_links AS l
      JOIN public.payment_account_bindings AS b ON b.tenant_id = l.tenant_id
       AND b.id = CASE WHEN pg_catalog.pg_input_is_valid(l.record_id, 'uuid') THEN l.record_id::uuid END
       WHERE l.tenant_id = p_tenant AND l.task_id = p_task AND l.record_type = 'payment_account_binding'
         AND ((t.issue_type = 'payment_account_disconnected'
               AND l.relationship = 'disconnected_binding' AND b.status = 'disconnected')
           OR (t.issue_type = 'payment_account_restricted'
               AND l.relationship = 'restricted_binding' AND b.status = 'restricted'
               -- apply_account_event links the new task while its event is processing.
               -- It then stamps processed_at with the binding's restricted_at. Earlier
               -- episodes can share task.created_at but cannot own this restriction.
               AND EXISTS (
                 SELECT 1 FROM public.stripe_connect_events AS e
                  WHERE e.tenant_id = b.tenant_id AND e.provider_account_id = b.provider_account_ref
                    AND e.livemode = b.livemode AND e.stripe_event_id = l.metadata->>'stripe_event_id'
                    AND (e.processing_status = 'processing'
                         OR (e.processed_at = b.restricted_at AND e.processing_outcome->>'task_id' = p_task::text))
               )))
    );
    instruction := CASE t.issue_type
      WHEN 'payment_account_disconnected' THEN
        'A payment account was disconnected. Core cannot accept new gifts through that account. The provider may still charge donors for monthly gifts outside Core. Review payment settings.'
      ELSE
        'The provider restricted a payment account. Core cannot accept new gifts through that account. Payments, refunds and disputes are still recorded. Review payment settings.'
    END;
    link := '{"destination":"payment_settings"}'::jsonb;
  END IF;

  applies := applies AND t.status IN ('open','in_progress');
  IF NOT applies THEN
    UPDATE public.mission_control_attention_items AS a
       SET status = 'resolved', resolved_at = seen, updated_at = seen
     WHERE a.tenant_id = p_tenant AND a.dedupe_key = 'task-attention:' || p_task AND a.status = 'open';
    RETURN;
  END IF;

  -- A staff dismissal or suppression is never undone. A source that applies
  -- again reopens its own resolved item.
  INSERT INTO public.mission_control_attention_items AS a
    (tenant_id, task_id, dedupe_key, issue_type, urgency, summary, details, first_seen_at, last_seen_at)
  VALUES (p_tenant, p_task, 'task-attention:' || p_task, t.issue_type, t.urgency, instruction, link, t.created_at, seen)
  ON CONFLICT (tenant_id, dedupe_key) DO UPDATE
     SET status = 'open', resolved_at = NULL, issue_type = EXCLUDED.issue_type, urgency = EXCLUDED.urgency,
         summary = EXCLUDED.summary, details = EXCLUDED.details, last_seen_at = seen, updated_at = seen
   WHERE a.status IN ('open','resolved')
     AND (a.status = 'resolved' OR (a.issue_type, a.urgency, a.summary, a.details)
          IS DISTINCT FROM (EXCLUDED.issue_type, EXCLUDED.urgency, EXCLUDED.summary, EXCLUDED.details));
END $$;

-- Staff see the follow-up of an end that could not be sent in Needs Attention.
-- It closes by itself when that operation is done or given up, when its error is
-- cleared because no line is overdue any more, and when the whole gift ends.
CREATE FUNCTION private.recurring_line_task_changed()
RETURNS trigger LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_group uuid;
  v_key text;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  IF TG_TABLE_NAME = 'mission_control_tasks' THEN
    PERFORM private.refresh_task_attention(NEW.tenant_id, NEW.id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'mission_control_task_links' THEN
    PERFORM private.refresh_task_attention(NEW.tenant_id, NEW.task_id);
    RETURN NEW;
  ELSIF TG_TABLE_NAME = 'recurring_provider_ops' THEN
    v_group := NEW.group_id;
    v_key := NEW.id::text;
  ELSE
    v_group := NEW.id;
  END IF;
  UPDATE public.mission_control_tasks AS t
     SET status = 'completed', completed_at = v_now, updated_at = v_now
    FROM public.mission_control_task_links AS l
   WHERE l.tenant_id = NEW.tenant_id AND l.record_type = 'recurring_group' AND l.record_id = v_group::text
     AND l.relationship = 'recurring_line_not_ended' AND (v_key IS NULL OR l.metadata ->> 'key' = v_key)
     AND t.tenant_id = l.tenant_id AND t.id = l.task_id AND t.status IN ('open', 'in_progress');
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.recurring_line_task_changed() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

CREATE TRIGGER recurring_line_task_op
AFTER UPDATE OF status, last_error ON public.recurring_provider_ops
FOR EACH ROW WHEN (NEW.request_kind = 'end_lines'
  AND ((OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('linked', 'abandoned'))
    OR (NEW.status IN ('queued', 'retry_wait') AND OLD.last_error IS NOT NULL AND NEW.last_error IS NULL)))
EXECUTE FUNCTION private.recurring_line_task_changed();
CREATE TRIGGER recurring_line_task_group
AFTER UPDATE OF commitment_status ON public.recurring_groups
FOR EACH ROW WHEN (OLD.commitment_status IN ('active', 'past_due')
  AND NEW.commitment_status NOT IN ('active', 'past_due'))
EXECUTE FUNCTION private.recurring_line_task_changed();
CREATE TRIGGER recurring_line_task_status
AFTER UPDATE OF status, urgency ON public.mission_control_tasks
FOR EACH ROW WHEN (NEW.issue_type = 'recurring_line_not_ended')
EXECUTE FUNCTION private.recurring_line_task_changed();
CREATE TRIGGER recurring_line_task_link
AFTER INSERT ON public.mission_control_task_links
FOR EACH ROW WHEN (NEW.relationship = 'recurring_line_not_ended')
EXECUTE FUNCTION private.recurring_line_task_changed();

ALTER POLICY "mission control attention items staff select" ON public.mission_control_attention_items
  USING (tenant_id = (SELECT authz.current_tenant_id()) AND (SELECT authz.staff_read())
    AND (issue_type NOT IN ('payment_event_deferred', 'payment_unmatched',
                            'payment_refund_review', 'payment_dispute',
                            'recurring_request_unconfirmed', 'receipt_answer_missing',
                            'recurring_reconciliation', 'recurring_retry_fired',
                            'recurring_skip_paid', 'recurring_pause_paid',
                            'recurring_subscription_conflict', 'recurring_resume_blocked',
                            'recurring_collection_changed', 'recurring_pause_overran', 'recurring_line_not_ended')
         OR (SELECT authz.assignment_holds('contributions.apply_corrections')))
    AND (issue_type NOT IN ('payment_account_disconnected','payment_account_restricted')
         OR (SELECT authz.assignment_holds('payments.manage_account'))));

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE FUNCTION tenant_guard.change_recurring_destination(p_tenant uuid, p_group uuid, p_line uuid, p_fund uuid, p_missionary uuid, p_next date, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE = '42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE = 'P0002';
  END IF;
  RETURN private.change_recurring_schedule(p_tenant, v_ctx.actor_id, v_donor, p_group, 'destination', p_line, p_fund, p_missionary, NULL, p_next, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.change_recurring_destination(uuid, uuid, uuid, uuid, uuid, date, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_recurring_destination(uuid, uuid, uuid, uuid, uuid, date, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.set_recurring_last_date(p_tenant uuid, p_group uuid, p_line uuid, p_last date, p_next date, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE = '42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE = 'P0002';
  END IF;
  RETURN private.change_recurring_schedule(p_tenant, v_ctx.actor_id, v_donor, p_group, 'last_date', p_line, NULL, NULL, p_last, p_next, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.set_recurring_last_date(uuid, uuid, uuid, date, date, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.set_recurring_last_date(uuid, uuid, uuid, date, date, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.end_recurring_line(p_tenant uuid, p_group uuid, p_line uuid, p_next date, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE = '42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE = 'P0002';
  END IF;
  RETURN private.change_recurring_schedule(p_tenant, v_ctx.actor_id, v_donor, p_group, 'end', p_line, NULL, NULL, NULL, p_next, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.end_recurring_line(uuid, uuid, uuid, date, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.end_recurring_line(uuid, uuid, uuid, date, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.change_recurring_next_date(p_tenant uuid, p_group uuid, p_date date, p_next date, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE = '42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE = 'P0002';
  END IF;
  RETURN private.change_recurring_schedule(p_tenant, v_ctx.actor_id, v_donor, p_group, 'next_date', NULL, NULL, NULL, p_date, p_next, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.change_recurring_next_date(uuid, uuid, date, date, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.change_recurring_next_date(uuid, uuid, date, date, integer, text) TO authenticated;

CREATE FUNCTION tenant_guard.preview_recurring_change(p_tenant uuid, p_group uuid, p_action text, p_line uuid, p_fund uuid, p_missionary uuid, p_date date)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
  v_gift record;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE = '42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE = 'P0002';
  END IF;
  SELECT c.id, g.commitment_revision, g.legal_entity_id, g.currency INTO v_gift
    FROM public.recurring_groups AS g
    JOIN public.recurring_cohorts AS c ON c.tenant_id = g.tenant_id AND c.group_id = g.id AND c.binding_id = g.binding_id
     AND c.provider_account_id = g.provider_account_id AND c.livemode = g.livemode
   WHERE g.tenant_id = p_tenant AND g.id = p_group AND g.donor_id = v_donor AND NOT g.needs_proof;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE = 'P0002';
  END IF;
  PERFORM private.require_recurring_edit(p_tenant, p_group);
  PERFORM private.recurring_require_sendable(p_tenant, v_gift.id, NULL);
  RETURN private.recurring_change_plan(p_tenant, p_group, v_gift.id, p_action, p_line, p_fund, p_missionary, p_date)
    || pg_catalog.jsonb_build_object('revision', v_gift.commitment_revision);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.preview_recurring_change(uuid, uuid, text, uuid, uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.preview_recurring_change(uuid, uuid, text, uuid, uuid, uuid, date) TO authenticated;

CREATE FUNCTION tenant_guard.list_recurring_destinations(p_tenant uuid, p_group uuid, p_search text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_donor uuid;
  v_gift record;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, NULL);
  IF v_ctx.role IS DISTINCT FROM 'donor' THEN
    RAISE EXCEPTION 'Donor assignment required' USING ERRCODE = '42501';
  END IF;
  v_donor := private.recurring_donor(p_tenant, v_ctx.actor_id, v_ctx.assignment_id);
  IF v_donor IS NULL THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE = 'P0002';
  END IF;
  SELECT c.id, g.commitment_revision, g.legal_entity_id, g.currency INTO v_gift
    FROM public.recurring_groups AS g
    JOIN public.recurring_cohorts AS c ON c.tenant_id = g.tenant_id AND c.group_id = g.id AND c.binding_id = g.binding_id
     AND c.provider_account_id = g.provider_account_id AND c.livemode = g.livemode
   WHERE g.tenant_id = p_tenant AND g.id = p_group AND g.donor_id = v_donor AND NOT g.needs_proof;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Unknown gift' USING ERRCODE = 'P0002';
  END IF;
  PERFORM private.require_recurring_edit(p_tenant, p_group);
  -- Only what the organization shows in public, and never more than 50 rows.
  RETURN (
    SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'fund_id', d.fund_id, 'missionary_id', d.missionary_id, 'label', d.label)
             ORDER BY pg_catalog.lower(d.label), d.id), '[]'::jsonb)
      FROM (
        SELECT x.* FROM (
          SELECT f.id, f.id AS fund_id, NULL::uuid AS missionary_id,
                 private.recurring_line_label(p_tenant, f.id, NULL) AS label
            FROM public.funds AS f
           WHERE f.tenant_id = p_tenant AND f.legal_entity_id = v_gift.legal_entity_id AND f.public_visibility = 'listed'
          UNION ALL
          SELECT m.id, NULL, m.id, private.recurring_line_label(p_tenant, NULL, m.id)
            FROM public.missionaries AS m
           WHERE m.tenant_id = p_tenant AND m.legal_entity_id = v_gift.legal_entity_id
             AND NOT EXISTS (SELECT FROM public.funds AS f
                              WHERE f.tenant_id = p_tenant AND f.missionary_id = m.id)
        ) AS x
         CROSS JOIN LATERAL private.new_gift_target(p_tenant, x.fund_id, x.missionary_id) AS t
         WHERE t.standing = 'open' AND pg_catalog.lower(t.currency) = pg_catalog.lower(v_gift.currency)
           AND pg_catalog.strpos(pg_catalog.lower(x.label), pg_catalog.lower(pg_catalog.btrim(COALESCE(p_search, '')))) > 0
         ORDER BY pg_catalog.lower(x.label), x.id LIMIT 50) AS d);
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.list_recurring_destinations(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.list_recurring_destinations(uuid, uuid, text) TO authenticated;

CREATE OR REPLACE FUNCTION tenant_guard.apply_invoice(p_tenant_id uuid, p_event uuid, p_attempt integer, p_payments jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ev jsonb;
  v_obj jsonb;
  v_kind text;
  v_effect text;
  v_status text;
  v_leg uuid;
  g record;
  c record;
  leg record;
  inv record;
  occ record;
  v_account text;
  v_live boolean;
  v_at timestamptz;
  v_invoice text;
  v_reason text;
  v_due bigint;
  v_paid bigint;
  v_paid_at timestamptz;
  v_currency text;
  v_ps timestamptz;
  v_pe timestamptz;
  v_effect_id uuid;
  v_occ uuid;
  v_tz text;
  v_date date;
  v_epoch uuid;
  v_rev integer;
  v_expected bigint;
  v_op uuid;
  v_key text;
  v_case uuid;
  v_pi text;
  v_giver jsonb;
  v_giver_holds jsonb;
  v_lines jsonb;
  v_lines_total bigint;
  v_terms_map jsonb;
  v_item_map jsonb;
  v_items jsonb;
  v_line_source text;
  v_item_total numeric;
  v_fee_cover jsonb;
  v_raised timestamptz;
  v_mismatch text;
  v_gift jsonb;
  v_next text;
  v_outcome text;
  v_skip uuid;
  v_paused boolean;
  v_held uuid;
  v_missed date;
  v_moved uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_outcome := 'recorded';

  v_ev := private.recurring_event_open(p_tenant_id, p_event, p_attempt);
  IF v_ev ? 'replayed' THEN
    RETURN v_ev;
  END IF;

  v_kind := CASE v_ev ->> 'event_type'
    WHEN 'invoice.created' THEN 'created'
    WHEN 'invoice.finalized' THEN 'finalized'
    WHEN 'invoice.paid' THEN 'paid'
    WHEN 'invoice.payment_failed' THEN 'payment_failed'
    WHEN 'invoice.voided' THEN 'voided'
  END;
  IF v_kind IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'ignored_type'));
  END IF;

  v_obj := v_ev -> 'object';
  v_account := v_ev ->> 'account';
  v_live := (v_ev ->> 'livemode')::boolean;
  v_at := (v_ev ->> 'created_at')::timestamptz;

  IF ((v_obj ->> 'object') = 'invoice'
      AND (v_obj ->> 'id') ~ '^in_[A-Za-z0-9]+$'
      AND pg_catalog.jsonb_typeof(v_obj -> 'amount_due') = 'number'
      AND (v_obj ->> 'amount_due') ~ '^(0|[1-9][0-9]{0,17})$'
      AND pg_catalog.jsonb_typeof(v_obj -> 'amount_paid') = 'number'
      AND (v_obj ->> 'amount_paid') ~ '^(0|[1-9][0-9]{0,17})$'
      AND (v_obj ->> 'currency') ~ '^[a-z]{3}$'
      AND (v_obj -> 'livemode') = pg_catalog.to_jsonb(v_live)) IS NOT TRUE THEN
    RAISE EXCEPTION 'payment_event_malformed'
      USING ERRCODE = '22023',
            DETAIL = 'The stored event''s invoice is not an invoice of this mode with integer amounts and a currency.';
  END IF;

  v_invoice := v_obj ->> 'id';
  v_due := (v_obj ->> 'amount_due')::bigint;
  v_paid := (v_obj ->> 'amount_paid')::bigint;
  v_currency := v_obj ->> 'currency';
  v_reason := v_obj ->> 'billing_reason';
  v_ps := CASE WHEN (v_obj #>> '{lines,data,0,period,start}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{lines,data,0,period,start}')::double precision) END;
  v_pe := CASE WHEN (v_obj #>> '{lines,data,0,period,end}') ~ '^[0-9]{1,11}$'
            THEN pg_catalog.to_timestamp((v_obj #>> '{lines,data,0,period,end}')::double precision) END;
  v_raised := COALESCE(v_ps,
    CASE WHEN (v_obj ->> 'created') ~ '^[0-9]{1,11}$'
         THEN pg_catalog.to_timestamp((v_obj ->> 'created')::double precision) END,
    v_at);

  v_leg := private.recurring_leg(p_tenant_id, v_account, v_live,
    v_obj #>> '{parent,subscription_details,subscription}');
  IF v_leg IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt,
      pg_catalog.jsonb_build_object('outcome', 'not_recurring', 'invoice_id', v_invoice));
  END IF;

  SELECT x.id, x.commitment_status, x.donor_id, x.currency, x.needs_proof, x.cover_fees, x.legal_entity_id
    INTO STRICT g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant_id
     AND x.id = (
       SELECT y.group_id
         FROM public.recurring_cohorts AS y
         JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
        WHERE z.tenant_id = p_tenant_id
          AND z.id = v_leg)
     FOR NO KEY UPDATE;

  SELECT y.id, y.binding_id
    INTO STRICT c
    FROM public.recurring_cohorts AS y
    JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg
     FOR NO KEY UPDATE OF y;

  SELECT z.last_event_at, z.period_start, z.period_end, z.p_status, z.is_current
    INTO STRICT leg
    FROM public.recurring_execution_legs AS z
   WHERE z.tenant_id = p_tenant_id
     AND z.id = v_leg
     FOR NO KEY UPDATE;

  v_effect := CASE WHEN v_kind = 'paid' AND v_due = 0 THEN 'zero_due' ELSE v_kind END;
  v_status := CASE v_effect
    WHEN 'created' THEN 'draft'
    WHEN 'finalized' THEN 'open'
    WHEN 'payment_failed' THEN 'payment_failed'
    WHEN 'paid' THEN 'paid'
    WHEN 'voided' THEN 'void'
    ELSE 'zero_due'
  END;

  SELECT x.id, x.invoice_status, x.occurrence_id, x.pi_id, x.donation_id
    INTO inv
    FROM public.recurring_invoices AS x
   WHERE x.tenant_id = p_tenant_id
     AND x.provider_account_id = v_account
     AND x.livemode = v_live
     AND x.invoice_id = v_invoice
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    INSERT INTO public.recurring_invoices
      (tenant_id, group_id, leg_id, provider_account_id, livemode, invoice_id, reason,
       period_start, period_end, due_cents, paid_cents, currency, invoice_status)
    VALUES
      (p_tenant_id, g.id, v_leg, v_account, v_live, v_invoice, v_reason,
       v_ps, v_pe, v_due, v_paid, v_currency, v_status)
    ON CONFLICT (provider_account_id, livemode, invoice_id) DO NOTHING;

    SELECT x.id, x.invoice_status, x.occurrence_id, x.pi_id, x.donation_id
      INTO STRICT inv
      FROM public.recurring_invoices AS x
     WHERE x.tenant_id = p_tenant_id
       AND x.provider_account_id = v_account
       AND x.livemode = v_live
       AND x.invoice_id = v_invoice
       FOR NO KEY UPDATE;
  ELSIF (CASE v_status WHEN 'draft' THEN 1 WHEN 'open' THEN 2 WHEN 'payment_failed' THEN 3 ELSE 4 END)
        > (CASE inv.invoice_status WHEN 'draft' THEN 1 WHEN 'open' THEN 2 WHEN 'payment_failed' THEN 3 ELSE 4 END) THEN
    UPDATE public.recurring_invoices AS x
       SET invoice_status = v_status,
           due_cents = v_due,
           paid_cents = v_paid,
           reason = COALESCE(x.reason, v_reason),
           period_start = COALESCE(x.period_start, v_ps),
           period_end = COALESCE(x.period_end, v_pe),
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;
  END IF;

  INSERT INTO public.recurring_invoice_effects
    (tenant_id, inv_row_id, event_id, provider_account_id, livemode, invoice_id, effect_kind, amount_cents, provider_at)
  VALUES
    (p_tenant_id, inv.id, p_event, v_account, v_live, v_invoice, v_effect,
     CASE WHEN v_effect = 'paid' THEN v_paid ELSE v_due END, v_at)
  ON CONFLICT DO NOTHING
  RETURNING id INTO v_effect_id;

  IF v_effect_id IS NULL THEN
    RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
      'outcome', 'already_recorded', 'group_id', g.id, 'occurrence_id', inv.occurrence_id,
      'donation_id', inv.donation_id));
  END IF;

  IF inv.occurrence_id IS NULL AND v_due > 0
     AND v_reason IN ('subscription_create', 'subscription_cycle') THEN
    IF v_reason = 'subscription_create' THEN
      SELECT o.id
        INTO v_occ
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.period_start IS NULL
         AND NOT EXISTS (
           SELECT FROM public.recurring_provider_ops AS s
            WHERE s.tenant_id = p_tenant_id AND s.cohort_id = c.id
              AND s.request_kind = 'skip_occurrence' AND s.req_params ->> 'occurrence_id' = o.id::text)
       ORDER BY o.occ_num
       LIMIT 1
         FOR NO KEY UPDATE;
      IF v_occ IS NOT NULL AND v_ps IS NOT NULL AND v_pe IS NOT NULL THEN
        UPDATE public.recurring_occurrences AS o
           SET period_start = v_ps,
               period_end = v_pe,
               updated_at = pg_catalog.clock_timestamp()
         WHERE o.tenant_id = p_tenant_id
           AND o.id = v_occ;
      END IF;
    ELSIF v_ps IS NOT NULL AND v_pe IS NOT NULL THEN
      SELECT o.id
        INTO v_occ
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
         AND o.period_start = v_ps
         AND o.period_end = v_pe
         FOR NO KEY UPDATE;
    END IF;

    IF v_occ IS NULL THEN
      SELECT e.giving_tz
        INTO v_tz
        FROM public.recurring_schedule_epochs AS e
       WHERE e.tenant_id = p_tenant_id
         AND e.cohort_id = c.id
       ORDER BY e.epoch_num DESC
       LIMIT 1;
      v_date := (COALESCE(v_ps, v_at) AT TIME ZONE COALESCE(v_tz, 'UTC'))::date;

      -- A renewal on the date the donor asked for, which the schedule does not
      -- have yet, is the provider's own proof that the move was made. Confirm
      -- it first: this gift takes the terms that were to start on the old date.
      -- A report that comes later finds the operation linked.
      IF v_reason = 'subscription_cycle' AND leg.is_current THEN
        SELECT m.id
          INTO v_moved
          FROM public.recurring_provider_ops AS m
         WHERE m.tenant_id = p_tenant_id
           AND m.cohort_id = c.id
           AND m.request_kind = 'change_next_date'
           AND m.sent_at IS NOT NULL
           AND m.status IN ('sending', 'retry_wait', 'parked', 'dead_letter')
           AND (m.req_params #>> '{change,date}')::date = v_date
           AND NOT EXISTS (SELECT FROM private.recurring_gift_dates(p_tenant_id, c.id, v_date, v_date))
         ORDER BY m.cohort_seq DESC
         LIMIT 1
           FOR NO KEY UPDATE;
        IF v_moved IS NOT NULL THEN
          PERFORM private.confirm_recurring_next_date(p_tenant_id, v_moved);
          UPDATE public.recurring_provider_ops AS m
             SET status = 'linked', unknown_out = false, lease_at = NULL, park_reason = NULL, parked_at = NULL,
                 last_error = NULL, obj_id = m.req_params ->> 'sub_id', res_payload = '{}'::jsonb,
                 updated_at = pg_catalog.clock_timestamp()
           WHERE m.tenant_id = p_tenant_id AND m.id = v_moved;
        END IF;
      END IF;

      SELECT t.epoch_id, t.term_rev, t.expected_cents
        INTO STRICT v_epoch, v_rev, v_expected
        FROM private.recurring_terms_on(p_tenant_id, g.id, c.id, v_date, v_raised) AS t;

      -- A skip names its date before the invoice exists. Attach the invoice
      -- to that row, with the terms in force when the invoice was raised.
      IF v_reason = 'subscription_cycle' AND v_ps IS NOT NULL AND v_pe IS NOT NULL THEN
        SELECT o.id
          INTO v_occ
          FROM public.recurring_occurrences AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.leg_id = v_leg
           AND o.scheduled_date = v_date
           AND o.period_start IS NULL
           AND o.status IN ('scheduled', 'skipped', 'cancelled')
           AND EXISTS (
             SELECT FROM public.recurring_provider_ops AS s
              WHERE s.tenant_id = p_tenant_id AND s.cohort_id = c.id
                AND s.request_kind = 'skip_occurrence' AND s.req_params ->> 'occurrence_id' = o.id::text)
         ORDER BY o.occ_num
         LIMIT 1
           FOR NO KEY UPDATE;
        UPDATE public.recurring_occurrences AS o
           SET period_start = v_ps,
               period_end = v_pe,
               epoch_id = v_epoch,
               term_rev = v_rev,
               expected_cents = v_expected,
               updated_at = pg_catalog.clock_timestamp()
         WHERE o.tenant_id = p_tenant_id
           AND o.id = v_occ;
      END IF;
    END IF;

    IF v_occ IS NULL THEN
      INSERT INTO public.recurring_occurrences
        (tenant_id, cohort_id, leg_id, epoch_id, term_rev, occ_num, scheduled_date,
         period_start, period_end, expected_cents, status)
      SELECT p_tenant_id, c.id, v_leg, v_epoch, v_rev, COALESCE(pg_catalog.max(o.occ_num), 0) + 1, v_date,
             v_ps, v_pe, v_expected, 'invoiced'
        FROM public.recurring_occurrences AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.leg_id = v_leg
      ON CONFLICT DO NOTHING
      RETURNING id INTO v_occ;

      IF v_occ IS NULL THEN
        SELECT o.id
          INTO STRICT v_occ
          FROM public.recurring_occurrences AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.leg_id = v_leg
           AND o.period_start = v_ps
           AND o.period_end = v_pe;
      END IF;
    END IF;

    UPDATE public.recurring_occurrences AS o
       SET status = 'invoiced',
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = v_occ
       AND o.status = 'scheduled';

    SELECT o.term_rev
      INTO v_rev
      FROM public.recurring_occurrences AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.id = v_occ;

    UPDATE public.recurring_invoices AS x
       SET occurrence_id = v_occ,
           term_rev = v_rev,
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;
    inv.occurrence_id := v_occ;
  END IF;

  -- The skip of this date that reached the provider, or may have.
  SELECT s.id
    INTO v_skip
    FROM public.recurring_provider_ops AS s
   WHERE s.tenant_id = p_tenant_id
     AND s.cohort_id = c.id
     AND s.request_kind = 'skip_occurrence'
     AND s.req_params ->> 'occurrence_id' = inv.occurrence_id::text
     AND (s.status IN ('linked', 'sending') OR s.unknown_out)
   ORDER BY s.cohort_seq DESC
   LIMIT 1;

  -- Covered by the pauses recorded for that date, whatever is in force now.
  SELECT private.recurring_date_paused(p_tenant_id, c.id, o.scheduled_date)
    INTO v_paused
    FROM public.recurring_occurrences AS o
   WHERE o.tenant_id = p_tenant_id
     AND o.id = inv.occurrence_id
     AND v_reason = 'subscription_cycle';
  v_paused := COALESCE(v_paused, false);

  v_key := pg_catalog.format('inv:%s:%s:%s:disable_auto_advance', v_account, v_live::text, v_invoice);

  IF v_effect = 'payment_failed' THEN
    UPDATE public.recurring_occurrences AS o
       SET status = 'failed',
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id
       AND (o.status IN ('scheduled', 'invoiced')
            OR (o.status = 'skipped'
                AND inv.invoice_status NOT IN ('paid', 'void', 'zero_due', 'reconciliation_needed')));

    IF v_due > 0
       AND v_reason IS DISTINCT FROM 'subscription_create'
       AND inv.invoice_status NOT IN ('paid', 'void', 'zero_due', 'reconciliation_needed') THEN
      INSERT INTO public.recurring_provider_ops
        (tenant_id, group_id, cohort_id, cohort_seq, binding_id, provider_account_id, livemode,
         request_kind, idem_key, req_params, req_digest, status, attempts, max_attempts, next_at, unknown_out)
      SELECT p_tenant_id, g.id, c.id, COALESCE(pg_catalog.max(o.cohort_seq), 0) + 1, c.binding_id, v_account, v_live,
             'disable_invoice_auto_advance', v_key,
             pg_catalog.jsonb_build_object('invoice_id', v_invoice),
             pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(
               pg_catalog.jsonb_build_object('invoice_id', v_invoice)::text, 'UTF8')), 'hex'),
             'queued', 0, 8, pg_catalog.clock_timestamp(), false
        FROM public.recurring_provider_ops AS o
       WHERE o.tenant_id = p_tenant_id
         AND o.cohort_id = c.id
      ON CONFLICT (tenant_id, idem_key) DO NOTHING
      RETURNING id INTO v_op;

      IF v_op IS NULL THEN
        SELECT o.id
          INTO STRICT v_op
          FROM public.recurring_provider_ops AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.idem_key = v_key;
      END IF;
    END IF;
  ELSIF v_effect = 'voided' THEN
    -- Core came too late to end the pause before this date. The gift was not
    -- taken and is not collected afterwards. What counts is the pause in force
    -- when the invoice was voided: the resume may be confirmed by now.
    IF v_skip IS NULL AND NOT v_paused AND v_reason = 'subscription_cycle'
       AND g.commitment_status IN ('active', 'past_due') THEN
      SELECT o.scheduled_date
        INTO v_missed
        FROM public.recurring_occurrences AS o, LATERAL (
         SELECT x.request_kind, x.req_params
           FROM public.recurring_provider_ops AS x
          WHERE x.tenant_id = p_tenant_id AND x.cohort_id = c.id AND x.status = 'linked'
            AND x.request_kind IN ('pause_collection', 'resume_collection')
            AND CASE x.request_kind WHEN 'pause_collection' THEN x.sent_at ELSE x.updated_at END <= v_at
          ORDER BY x.cohort_seq DESC LIMIT 1) AS p
       WHERE o.tenant_id = p_tenant_id
         AND o.id = inv.occurrence_id
         AND p.request_kind = 'pause_collection'
         AND o.scheduled_date >= (p.req_params ->> 'first_date')::date;
      IF v_missed IS NOT NULL THEN
        PERFORM private.recurring_group_task(p_tenant_id, g.id, 'recurring_pause_overran', v_missed::text,
          'A monthly gift was not taken after its pause ended',
          pg_catalog.format('The pause of monthly gift %s had ended, but the payment provider still held the gift of %s, so it was not taken. It will not be collected later. Tell the donor if they expected it.',
            g.id, v_missed), false);
      END IF;
    END IF;

    UPDATE public.recurring_occurrences AS o
       SET status = CASE WHEN v_reason = 'subscription_create' THEN 'not_started'
                         WHEN v_skip IS NOT NULL THEN 'skipped'
                         WHEN v_paused OR v_missed IS NOT NULL THEN 'suppressed' ELSE 'cancelled' END,
           updated_at = pg_catalog.clock_timestamp()
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id
       AND (o.status IN ('scheduled', 'invoiced', 'failed') OR ((v_skip IS NOT NULL OR v_paused) AND o.status = 'cancelled'));

    -- The last covered invoice is settled: look whether the pause can end.
    v_held := private.recurring_held_pause(p_tenant_id, c.id);
    UPDATE public.recurring_provider_ops AS p
       SET next_at = pg_catalog.clock_timestamp()
     WHERE p.tenant_id = p_tenant_id
       AND p.id = v_held;
  ELSIF v_effect = 'paid' THEN
    v_paid_at := CASE
      WHEN (v_obj #>> '{status_transitions,paid_at}') ~ '^[0-9]{1,11}$' THEN
        LEAST(v_at, pg_catalog.to_timestamp((v_obj #>> '{status_transitions,paid_at}')::double precision))
      ELSE v_at
    END;

    SELECT CASE pg_catalog.jsonb_typeof(x.value #> '{payment,payment_intent}')
             WHEN 'string' THEN x.value #>> '{payment,payment_intent}'
             WHEN 'object' THEN x.value #>> '{payment,payment_intent,id}'
           END
      INTO v_pi
      FROM pg_catalog.jsonb_array_elements(
             CASE WHEN (p_payments ->> 'id') = v_invoice
                   AND pg_catalog.jsonb_typeof(p_payments #> '{payments,data}') = 'array'
                  THEN p_payments #> '{payments,data}'
                  ELSE '[]'::jsonb END) AS x
     WHERE (x.value ->> 'status') = 'paid'
       AND (x.value #>> '{payment,type}') = 'payment_intent'
     LIMIT 1;

    IF (v_pi ~ '^pi_[A-Za-z0-9]+$') IS NOT TRUE THEN
      RAISE EXCEPTION 'invoice_payment_missing'
        USING ERRCODE = '22023',
              DETAIL = 'A paid invoice is applied with its payments, read from the provider, naming its PaymentIntent.';
    END IF;

    UPDATE public.recurring_invoices AS x
       SET pi_id = v_pi,
           paid_cents = v_paid,
           updated_at = pg_catalog.clock_timestamp()
     WHERE x.tenant_id = p_tenant_id
       AND x.id = inv.id;

    IF leg.is_current THEN
      PERFORM private.record_recurring_card(p_tenant_id, c.id, p_event, v_paid_at, p_payments -> 'payment_method', true);
    END IF;

    IF g.donor_id IS NULL THEN
      v_giver := private.recurring_giver(p_tenant_id, g.id, v_obj ->> 'customer');
      g.donor_id := (v_giver ->> 'donor_id')::uuid;
      g.needs_proof := (v_giver ->> 'needs_proof')::boolean;
      v_giver_holds := v_giver -> 'holds';
    ELSE
      -- Before adoption the case's event holds the evidence. After adoption
      -- only an unresolved gift hold carries forward, once per reason.
      WITH "pending"(reason, details) AS (
        SELECT h.reason, h.details
          FROM public.staged_gift_holds AS h
          JOIN public.recurring_invoices AS i
            ON i.tenant_id = h.tenant_id AND i.donation_id = h.donation_id
         WHERE h.tenant_id = p_tenant_id AND i.group_id = g.id
           AND h.resolved_at IS NULL
        UNION ALL
        SELECT h.value ->> 'reason', h.value -> 'details'
          FROM public.recurring_invoice_cases AS k
          JOIN public.recurring_invoices AS i
            ON i.tenant_id = k.tenant_id AND i.id = k.inv_row_id
          JOIN public.stripe_connect_events AS e
            ON e.tenant_id = k.tenant_id AND e.id = k.event_id
         CROSS JOIN pg_catalog.jsonb_array_elements(e.processing_outcome -> 'giver_holds') AS h
         WHERE k.tenant_id = p_tenant_id AND i.group_id = g.id
           AND k.resolved_at IS NULL
      ), "giver_holds" AS (
        SELECT DISTINCT ON (p.reason) p.reason, p.details
          FROM "pending" AS p
         WHERE p.reason IN ('name_mismatch', 'possible_duplicate')
           AND p.details ->> 'donor_id' = g.donor_id::text
           AND (g.needs_proof OR p.details ->> 'needs_proof' IS DISTINCT FROM 'true')
         ORDER BY p.reason, p.details
      )
      SELECT pg_catalog.jsonb_agg(pg_catalog.to_jsonb(h) ORDER BY h.reason)
        INTO v_giver_holds
        FROM "giver_holds" AS h;
    END IF;

    -- Resolving one gift does not prove the identity behind the commitment.
    IF g.needs_proof AND COALESCE(v_giver_holds, '[]'::jsonb) = '[]'::jsonb THEN
      v_giver_holds := pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
        'reason', CASE WHEN EXISTS (
          SELECT 1
            FROM public.recurring_intake_contacts AS k
            JOIN public.donors AS d ON d.tenant_id = k.tenant_id AND d.id = g.donor_id
           WHERE k.tenant_id = p_tenant_id AND k.group_id = g.id
             AND private.money_entered_name(k.first_name, k.last_name) IS DISTINCT FROM private.money_norm(d.name)
        ) THEN 'name_mismatch' ELSE 'possible_duplicate' END,
        'details', pg_catalog.jsonb_build_object('donor_id', g.donor_id, 'needs_proof', true)));
    END IF;

    SELECT o.term_rev, o.expected_cents, o.period_start, o.period_end, o.scheduled_date
      INTO occ
      FROM public.recurring_occurrences AS o
     WHERE o.tenant_id = p_tenant_id
       AND o.id = inv.occurrence_id;

    IF occ.term_rev IS NOT NULL THEN
      SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'line_id', x.line_id, 'fund_id', x.fund_id, 'missionary_id', x.missionary_id,
               'is_fee_cover', x.is_fee_cover, 'amount', x.amount_cents) ORDER BY x.line_num),
             pg_catalog.sum(x.amount_cents),
             pg_catalog.jsonb_object_agg(x.line_id::text, x.amount_cents)
        INTO v_lines, v_lines_total, v_terms_map
        FROM private.recurring_terms_due(p_tenant_id, g.id, occ.term_rev, occ.scheduled_date) AS x;
    END IF;

    -- The event lists only the provider's first few lines. When it says more
    -- exist, the complete list read with the payments stands in for it and
    -- must pass every check below. Anything less stays incomplete.
    v_items := v_obj -> 'lines';
    v_line_source := 'event';
    IF (v_items -> 'has_more') = 'true'::jsonb
       AND (p_payments ->> 'id') = v_invoice
       AND pg_catalog.jsonb_typeof(p_payments #> '{lines,data}') = 'array'
       AND (p_payments #> '{lines,has_more}') = 'false'::jsonb THEN
      v_items := p_payments -> 'lines';
      v_line_source := 'provider_read';
    END IF;

    IF pg_catalog.jsonb_typeof(v_items -> 'data') = 'array'
       AND (v_items -> 'has_more') = 'false'::jsonb THEN
      SELECT pg_catalog.jsonb_object_agg(b.line_id::text, x.value -> 'amount'),
             pg_catalog.sum((x.value ->> 'amount')::numeric)
        INTO v_item_map, v_item_total
        FROM pg_catalog.jsonb_array_elements(v_items -> 'data') AS x
        JOIN public.recurring_item_bindings AS b
          ON b.tenant_id = p_tenant_id
         AND b.leg_id = v_leg
         AND b.item_id = x.value #>> '{parent,subscription_item_details,subscription_item}'
       WHERE x.value ->> 'currency' = v_currency
         AND pg_catalog.jsonb_typeof(x.value -> 'amount') = 'number'
         AND x.value ->> 'amount' ~ '^(0|[1-9][0-9]{0,17})$'
         AND (NOT g.cover_fees OR
              COALESCE(x.value #> '{parent,subscription_item_details,proration}', 'false'::jsonb) = 'false'::jsonb)
      HAVING pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_items -> 'data');
    END IF;

    -- Bind the fee to this paid event and its frozen revision. Current item
    -- prices can already belong to a later month when staff see the case.
    IF g.cover_fees AND v_currency = pg_catalog.lower(g.currency)
       AND v_item_total = v_paid AND v_due = v_paid THEN
      SELECT pg_catalog.jsonb_build_object(
               'line_id', l.id, 'fund_id', l.fund_id, 'amount_cents', t.value -> 'amount')
        INTO v_fee_cover
        FROM pg_catalog.jsonb_array_elements(v_lines) AS t
        JOIN public.recurring_lines AS l
          ON l.tenant_id = p_tenant_id AND l.group_id = g.id AND l.legal_entity_id = g.legal_entity_id
         AND l.id = (t.value ->> 'line_id')::uuid AND l.is_fee_cover
         AND l.fund_id = (t.value ->> 'fund_id')::uuid
        JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
         AND f.legal_entity_id = g.legal_entity_id AND f.is_reserved_fee_cover AND f.currency = v_currency
       WHERE t.value -> 'is_fee_cover' = 'true'::jsonb
         AND t.value -> 'missionary_id' = 'null'::jsonb
         AND t.value -> 'amount' = v_item_map -> l.id::text
         AND (t.value ->> 'amount')::bigint < v_paid;
    END IF;

    IF v_reason NOT IN ('subscription_create', 'subscription_cycle') OR v_reason IS NULL
       OR inv.occurrence_id IS NULL THEN
      v_mismatch := 'unexpected_period';
    ELSIF v_paid <> occ.expected_cents
       OR (g.cover_fees AND v_fee_cover IS NULL)
       OR v_lines_total IS DISTINCT FROM v_paid
       OR v_currency <> pg_catalog.lower(g.currency)
       OR v_item_map IS DISTINCT FROM v_terms_map THEN
      v_mismatch := 'amount_mismatch';
    END IF;

    IF v_mismatch IS NOT NULL THEN
      -- Close takes FOR UPDATE in fund order. Keep the transition from
      -- payable to collected under the same locks until the case commits.
      PERFORM f.id
        FROM public.funds AS f
       WHERE f.tenant_id = p_tenant_id AND f.legal_entity_id = g.legal_entity_id
         AND EXISTS (
           SELECT FROM (
             SELECT r.fund_id, r.is_fee_cover FROM public.recurring_lines AS r
              WHERE r.tenant_id = p_tenant_id AND r.group_id = g.id
             UNION ALL
             SELECT r.fund_id, r.is_fee_cover FROM private.recurring_lines_at(p_tenant_id, g.id, occ.term_rev) AS r
           ) AS r
            WHERE r.fund_id = f.id AND NOT r.is_fee_cover
         )
       ORDER BY f.id FOR SHARE OF f;

      v_case := private.recurring_case(p_tenant_id, inv.id, p_event, v_mismatch, occ.expected_cents, v_paid, v_currency);
      UPDATE public.recurring_invoices AS x
         SET invoice_status = 'reconciliation_needed',
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = inv.id;
      v_outcome := 'reconciliation';
    ELSE
      v_gift := private.recurring_gift(p_tenant_id, g.id, v_lines, v_paid, v_currency, v_pi, g.donor_id,
        v_ev ->> 'stripe_event_id', v_giver_holds);

      UPDATE public.recurring_invoices AS x
         SET donation_id = (v_gift ->> 'donation_id')::uuid,
             invoice_status = 'paid',
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = inv.id;

      UPDATE public.recurring_occurrences AS o
         SET status = 'paid',
             updated_at = pg_catalog.clock_timestamp()
       WHERE o.tenant_id = p_tenant_id
         AND o.id = inv.occurrence_id;

      IF EXISTS (
        SELECT 1
          FROM public.recurring_provider_ops AS o
         WHERE o.tenant_id = p_tenant_id
           AND o.idem_key = v_key
           AND o.cohort_id = c.id
           AND o.request_kind = 'disable_invoice_auto_advance'
           AND o.status = 'linked' AND NOT o.unknown_out
           AND o.obj_id = v_invoice
           AND o.updated_at < v_paid_at
      ) THEN
        v_case := private.recurring_case(p_tenant_id, inv.id, p_event, 'retry_fired_anyway',
          occ.expected_cents, v_paid, v_currency);
      END IF;
      IF v_skip IS NOT NULL THEN
        v_case := private.recurring_case(p_tenant_id, inv.id, p_event, 'skipped_date_paid',
          occ.expected_cents, v_paid, v_currency);
      ELSIF v_paused THEN
        v_case := private.recurring_case(p_tenant_id, inv.id, p_event, 'paused_date_paid',
          occ.expected_cents, v_paid, v_currency);
      END IF;
      v_outcome := 'applied';
    END IF;

    -- A report can omit billing dates and leave an expired period on the leg.
    -- Record the money, but only a period still current or later can clear debt.
    v_next := g.commitment_status;
    IF g.commitment_status IN ('pending', 'past_due') AND leg.is_current THEN
      IF g.commitment_status = 'pending' AND leg.p_status IS DISTINCT FROM 'past_due' THEN
        v_next := 'active';
      ELSIF v_paid > 0 AND occ.period_start < occ.period_end
         AND (leg.last_event_at IS NULL OR
              (v_paid_at > leg.last_event_at AND occ.period_end > leg.last_event_at))
         AND (leg.period_start IS NULL OR occ.period_start >= leg.period_start)
         AND (leg.period_end IS NULL OR occ.period_end >= leg.period_end)
         AND NOT EXISTS (
           SELECT 1 FROM public.recurring_invoices AS debt
            WHERE debt.tenant_id = p_tenant_id AND debt.leg_id = v_leg
              AND debt.invoice_status = 'payment_failed'
              AND (debt.period_start IS NULL OR debt.period_start >= occ.period_start)
         ) THEN
        v_next := 'active';
      ELSE
        v_next := 'past_due';
      END IF;
    END IF;
    IF v_next <> g.commitment_status THEN
      UPDATE public.recurring_groups AS x
         SET commitment_status = v_next,
             commitment_revision = x.commitment_revision + 1,
             updated_at = pg_catalog.clock_timestamp()
       WHERE x.tenant_id = p_tenant_id
         AND x.id = g.id;
    END IF;
  END IF;

  -- The invoice settles a skip whose answer never came. One that is being
  -- sent is settled by its report or its next claim, behind the cohort's lock.
  PERFORM private.recurring_settle_skip(p_tenant_id, s.id)
     FROM public.recurring_provider_ops AS s
    WHERE s.tenant_id = p_tenant_id AND s.cohort_id = c.id AND s.request_kind = 'skip_occurrence'
      AND s.unknown_out AND s.status <> 'sending';

  RETURN private.recurring_event_close(p_tenant_id, p_event, p_attempt, pg_catalog.jsonb_build_object(
    'outcome', v_outcome,
    'group_id', g.id,
    'occurrence_id', inv.occurrence_id,
    'donation_id', v_gift -> 'donation_id',
    'staged_gift_id', v_gift -> 'staged_gift_id',
    'case_id', v_case,
    'disable_op_id', v_op,
    'fee_cover', v_fee_cover,
    'giver_holds', v_giver_holds,
    'line_source', v_line_source
  ));
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.adopt_recurring_invoice_case(p_tenant uuid, p_case uuid, p_lines jsonb, p_reason text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  ctx tenant_guard.command_context;
  v_reason text;
  g record;
  v_ctrl_state text;
  inv record;
  k record;
  v_line jsonb;
  v_line_id uuid;
  v_seen uuid[];
  v_funds uuid[];
  v_eligible integer;
  v_lines jsonb;
  v_total bigint;
  v_fund uuid;
  v_worker uuid;
  v_fee boolean;
  v_submitted_fee jsonb;
  v_paid_fee jsonb;
  v_cents bigint;
  v_event_name text;
  v_giver_holds jsonb;
  v_gift jsonb;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.use_provider_actions');
  IF tenant_guard.request_assignment_id() IS NULL THEN
    RAISE EXCEPTION 'Select an assignment' USING ERRCODE = '42501';
  END IF;
  PERFORM tenant_guard.lock_live_assignment(ctx, 'contributions.use_provider_actions');
  v_seen := ARRAY[]::uuid[];
  v_funds := ARRAY[]::uuid[];
  v_lines := '[]'::jsonb;
  v_total := 0;

  v_reason := pg_catalog.btrim(p_reason);
  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'A reason of 3 to 500 characters is required' USING ERRCODE = '22023';
  END IF;

  SELECT x.id, x.donor_id, x.legal_entity_id, x.cover_fees
    INTO g
    FROM public.recurring_groups AS x
   WHERE x.tenant_id = p_tenant
     AND x.id = (
       SELECT i.group_id
         FROM public.recurring_invoice_cases AS c
         JOIN public.recurring_invoices AS i ON i.tenant_id = c.tenant_id AND i.id = c.inv_row_id
        WHERE c.tenant_id = p_tenant
          AND c.id = p_case)
     FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Case unavailable' USING ERRCODE = 'P0002';
  END IF;

  SELECT y.ctrl_state
    INTO STRICT v_ctrl_state
    FROM public.recurring_cohorts AS y
    JOIN public.recurring_execution_legs AS z ON z.tenant_id = y.tenant_id AND z.cohort_id = y.id
    JOIN public.recurring_invoices AS i ON i.tenant_id = z.tenant_id AND i.leg_id = z.id
    JOIN public.recurring_invoice_cases AS c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR SHARE OF y;

  SELECT i.id, i.pi_id, i.donation_id, i.occurrence_id, i.term_rev
    INTO STRICT inv
    FROM public.recurring_invoices AS i
    JOIN public.recurring_invoice_cases AS c ON c.tenant_id = i.tenant_id AND c.inv_row_id = i.id
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR NO KEY UPDATE OF i;

  SELECT c.id, c.kind, c.event_id, c.paid_cents, c.currency, c.resolved_at, c.res_outcome, c.adopted_id
    INTO STRICT k
    FROM public.recurring_invoice_cases AS c
   WHERE c.tenant_id = p_tenant
     AND c.id = p_case
     FOR NO KEY UPDATE;

  IF k.res_outcome = 'adopted' THEN
    v_gift := pg_catalog.jsonb_build_object(
      'case_id', k.id,
      'donation_id', k.adopted_id,
      'staged_gift_id', (SELECT s.id FROM public.staged_gifts AS s
                          WHERE s.tenant_id = p_tenant AND s.donation_id = k.adopted_id));

    -- The immutable intake stores destinations and amounts, not recurring
    -- line ids. Compare their multisets, retaining the fee flag and duplicates.
    RETURN (
      SELECT v_gift || CASE
        WHEN pg_catalog.count(*) = pg_catalog.count(DISTINCT s.id)
         AND pg_catalog.jsonb_agg(s.allocation ORDER BY s.allocation) = (
           SELECT pg_catalog.jsonb_agg(r.allocation ORDER BY r.allocation)
             FROM (
               SELECT pg_catalog.jsonb_build_array(d.fund_id, d.missionary_id, d.is_fee_cover, d.amount) AS allocation
                 FROM public.donation_intake_lines AS d
                WHERE d.tenant_id = p_tenant AND d.donation_id = k.adopted_id
             ) AS r)
        THEN pg_catalog.jsonb_build_object('outcome', 'already_adopted')
        ELSE pg_catalog.jsonb_build_object('outcome', 'allocation_conflict', 'recorded_lines', (
          SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
            'line_id', (SELECT l.id FROM private.recurring_lines_at(p_tenant, g.id, inv.term_rev) AS l
                         WHERE l.fund_id IS NOT DISTINCT FROM d.fund_id
                           AND l.missionary_id IS NOT DISTINCT FROM d.missionary_id
                           AND l.is_fee_cover = d.is_fee_cover
                         ORDER BY l.line_num LIMIT 1),
            'amount_cents', d.amount) ORDER BY d.line_number)
            FROM public.donation_intake_lines AS d
           WHERE d.tenant_id = p_tenant AND d.donation_id = k.adopted_id))
      END
      FROM (
        SELECT l.id,
               pg_catalog.jsonb_build_array(l.fund_id, l.missionary_id, l.is_fee_cover, x.value -> 'amount_cents') AS allocation
          FROM pg_catalog.jsonb_array_elements(
            CASE WHEN pg_catalog.jsonb_typeof(p_lines) = 'array' THEN p_lines ELSE '[]'::jsonb END
          ) AS x
          LEFT JOIN private.recurring_lines_at(p_tenant, g.id, inv.term_rev) AS l
            ON l.id::text = pg_catalog.lower(x.value ->> 'line_id')
      ) AS s
    );
  END IF;

  IF k.resolved_at IS NOT NULL
     OR v_ctrl_state NOT IN ('managed', 'control_lost')
     OR k.kind NOT IN ('amount_mismatch', 'unexpected_period')
     OR inv.donation_id IS NOT NULL
     OR inv.pi_id IS NULL
     OR k.paid_cents <= 0 THEN
    RAISE EXCEPTION 'Case is unavailable for adoption' USING ERRCODE = '55000';
  END IF;

  IF pg_catalog.jsonb_typeof(p_lines) IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(p_lines) NOT BETWEEN 1 AND 100 THEN
    RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE = '22023';
  END IF;

  FOR v_line IN SELECT x.value FROM pg_catalog.jsonb_array_elements(p_lines) AS x LOOP
    IF (pg_catalog.jsonb_typeof(v_line) = 'object'
        AND v_line - ARRAY['line_id', 'amount_cents'] = '{}'::jsonb
        AND pg_catalog.jsonb_typeof(v_line -> 'line_id') = 'string'
        AND (v_line ->> 'line_id') ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
        AND pg_catalog.jsonb_typeof(v_line -> 'amount_cents') = 'number'
        AND (v_line ->> 'amount_cents') ~ '^[1-9][0-9]{0,14}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'Invalid staff allocation' USING ERRCODE = '22023';
    END IF;
    v_line_id := (v_line ->> 'line_id')::uuid;
    v_cents := (v_line ->> 'amount_cents')::bigint;
    SELECT l.fund_id, l.missionary_id, l.is_fee_cover
      INTO v_fund, v_worker, v_fee
      FROM public.recurring_lines AS l
     WHERE l.tenant_id = p_tenant
       AND l.group_id = g.id
       AND l.legal_entity_id = g.legal_entity_id
       AND l.id = v_line_id
       FOR SHARE;
    IF NOT FOUND OR v_line_id = ANY(v_seen) THEN
      RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE = '22023';
    END IF;
    v_seen := pg_catalog.array_append(v_seen, v_line_id);
    -- The money was collected for the target of its own revision, not for one
    -- that the donor chose later.
    SELECT l.fund_id, l.missionary_id INTO STRICT v_fund, v_worker
      FROM private.recurring_lines_at(p_tenant, g.id, inv.term_rev) AS l WHERE l.id = v_line_id;
    IF v_fee THEN
      PERFORM f.id FROM public.funds AS f
       WHERE f.tenant_id = p_tenant AND f.legal_entity_id = g.legal_entity_id
         AND f.id = v_fund AND f.is_reserved_fee_cover AND f.currency = k.currency
       FOR SHARE;
      IF NOT FOUND OR NOT g.cover_fees THEN
        RAISE EXCEPTION 'Fee cover target unavailable' USING ERRCODE = '22023';
      END IF;
      v_submitted_fee := pg_catalog.jsonb_build_object(
        'line_id', v_line_id, 'fund_id', v_fund, 'amount_cents', v_cents);
    ELSIF v_fund IS NOT NULL AND v_fund <> ALL(v_funds) THEN
      v_funds := pg_catalog.array_append(v_funds, v_fund);
    END IF;
    v_total := v_total + v_cents;
    v_lines := v_lines || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'line_id', v_line_id, 'fund_id', v_fund, 'missionary_id', v_worker,
      'is_fee_cover', v_fee, 'amount', v_cents));
  END LOOP;

  IF v_total <> k.paid_cents THEN
    RAISE EXCEPTION 'Allocations must equal the collected amount' USING ERRCODE = '22023';
  END IF;

  -- A closed fund is never a new choice. The stop had to precede closure,
  -- so a payment before that stop is historical even if reported later.
  -- The fund's updated_at alone can move when someone edits its details.
  PERFORM f.id FROM public.funds AS f
   WHERE f.tenant_id = p_tenant AND f.legal_entity_id = g.legal_entity_id
     AND f.id = ANY(v_funds) AND f.currency = k.currency
     AND NOT f.is_reserved_fee_cover
     AND ((f.is_active AND f.public_visibility <> 'hidden')
       OR (NOT f.is_active AND f.fund_kind <> 'system' AND k.kind = 'amount_mismatch' AND EXISTS (
       SELECT FROM public.recurring_invoices AS i
       JOIN public.recurring_groups AS stopped ON stopped.tenant_id = i.tenant_id AND stopped.id = i.group_id
       JOIN public.recurring_invoice_effects AS fx ON fx.tenant_id = i.tenant_id AND fx.inv_row_id = i.id
         AND (fx.provider_account_id, fx.livemode, fx.invoice_id) = (i.provider_account_id, i.livemode, i.invoice_id)
       JOIN (
         SELECT e.tenant_id, e.id,
                e.raw_payload #> '{data,object,lines,data}' AS items,
                e.raw_payload #> '{data,object,lines,has_more}' AS has_more,
                e.raw_payload #>> '{data,object,status_transitions,paid_at}' AS paid_at
           FROM public.stripe_connect_events AS e
       ) AS evidence ON evidence.tenant_id = fx.tenant_id AND evidence.id = fx.event_id
       WHERE i.tenant_id = p_tenant AND i.id = inv.id AND i.group_id = g.id AND i.currency = k.currency
         AND fx.event_id = k.event_id AND fx.effect_kind = 'paid' AND fx.amount_cents = k.paid_cents
         AND stopped.ended_at <= f.updated_at
         AND CASE WHEN evidence.paid_at IS NULL THEN fx.provider_at
                  WHEN evidence.paid_at ~ '^[1-9][0-9]{0,10}$'
                  THEN pg_catalog.to_timestamp(evidence.paid_at::double precision)
             END < pg_catalog.date_trunc('second', stopped.ended_at)
         AND evidence.has_more = 'false'::jsonb
         -- Require a bijection between the complete paid items and the
         -- submitted split, using the destinations sealed for this invoice.
         AND CASE WHEN pg_catalog.jsonb_typeof(evidence.items) = 'array' THEN (
           SELECT pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(evidence.items)
              AND pg_catalog.count(DISTINCT b.line_id) = pg_catalog.jsonb_array_length(v_lines)
             FROM pg_catalog.jsonb_array_elements(evidence.items) AS item
             JOIN public.recurring_item_bindings AS b
               ON b.tenant_id = i.tenant_id AND b.leg_id = i.leg_id
              AND b.item_id = item.value #>> '{parent,subscription_item_details,subscription_item}'
             JOIN public.recurring_line_terms AS term
               ON term.tenant_id = i.tenant_id AND term.group_id = i.group_id AND term.line_id = b.line_id
              AND term.term_rev = (
                SELECT pg_catalog.max(t.term_rev)
                  FROM public.recurring_line_terms AS t
                 WHERE t.tenant_id = i.tenant_id AND t.group_id = i.group_id
                   AND t.line_id = b.line_id AND t.term_rev <= i.term_rev
              )
            WHERE item.value ->> 'currency' = k.currency
              AND v_lines @> pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
                'line_id', b.line_id, 'fund_id', term.fund_id, 'missionary_id', term.missionary_id,
                'is_fee_cover', term.is_fee_cover, 'amount', item.value -> 'amount'))
         ) END
     )))
   ORDER BY f.id FOR SHARE;
  GET DIAGNOSTICS v_eligible = ROW_COUNT;
  IF v_eligible <> pg_catalog.cardinality(v_funds) THEN
    RAISE EXCEPTION 'Allocation target unavailable' USING ERRCODE = '22023';
  END IF;

  SELECT e.stripe_event_id, e.processing_outcome -> 'fee_cover',
         CASE WHEN pg_catalog.jsonb_typeof(e.processing_outcome -> 'giver_holds') = 'array'
              THEN e.processing_outcome -> 'giver_holds' ELSE '[]'::jsonb END
    INTO v_event_name, v_paid_fee, v_giver_holds
    FROM public.stripe_connect_events AS e
   WHERE e.tenant_id = p_tenant
     AND e.id = k.event_id;

  IF g.cover_fees AND (v_submitted_fee IS NULL OR v_submitted_fee IS DISTINCT FROM v_paid_fee) THEN
    RAISE EXCEPTION 'Fee cover must match the verified invoice line' USING ERRCODE = '22023';
  END IF;

  v_gift := private.recurring_gift(p_tenant, g.id, v_lines, k.paid_cents, k.currency, inv.pi_id, g.donor_id,
    v_event_name, COALESCE(v_giver_holds, '[]'::jsonb) || pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object(
      'reason', 'provider_adoption_review',
      'details', pg_catalog.jsonb_build_object('case_id', k.id, 'event_id', k.event_id))));

  UPDATE public.recurring_invoice_cases AS c
     SET resolved_at = pg_catalog.clock_timestamp(),
         res_outcome = 'adopted',
         res_user_id = ctx.actor_id,
         res_assignment_id = ctx.assignment_id,
         res_reason = v_reason,
         adopted_id = (v_gift ->> 'donation_id')::uuid,
         updated_at = pg_catalog.clock_timestamp()
   WHERE c.tenant_id = p_tenant
     AND c.id = k.id;

  UPDATE public.recurring_invoices AS i
     SET donation_id = (v_gift ->> 'donation_id')::uuid,
         invoice_status = 'paid',
         updated_at = pg_catalog.clock_timestamp()
   WHERE i.tenant_id = p_tenant
     AND i.id = inv.id;

  UPDATE public.recurring_occurrences AS o
     SET status = 'paid',
         updated_at = pg_catalog.clock_timestamp()
   WHERE o.tenant_id = p_tenant
     AND o.id = inv.occurrence_id;

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (p_tenant, ctx.actor_id, 'recurring_invoice_case_adopted', 'recurring_invoice_case', k.id::text,
    pg_catalog.jsonb_build_object('donation_id', v_gift -> 'donation_id', 'assignment_id', ctx.assignment_id));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', 'adopted',
    'case_id', k.id,
    'donation_id', v_gift -> 'donation_id',
    'staged_gift_id', v_gift -> 'staged_gift_id');
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.staff_recurring_commitments(p_tenant uuid, p_donor uuid DEFAULT NULL::uuid, p_status text DEFAULT NULL::text, p_limit integer DEFAULT 50)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_finance boolean;
  v_limit integer;
  v_rows jsonb;
  v_after uuid;
  v_after_at timestamptz;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.view_detail');
  v_finance := v_ctx.staff_role IS NOT DISTINCT FROM 'finance'
    OR 'contributions.manage_settings' = ANY (authz.assignment_capabilities(v_ctx.assignment_id));

  IF p_status COLLATE "C" ~ '^[a-z_]*@[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$' THEN
    v_after := pg_catalog.split_part(p_status, '@', 2)::uuid;
    p_status := NULLIF(pg_catalog.split_part(p_status, '@', 1), '');
    SELECT g.created_at INTO v_after_at
      FROM public.recurring_groups AS g
     WHERE g.tenant_id = v_ctx.tenant_id AND g.id = v_after;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'recurring_group_not_found' USING ERRCODE = 'P0002';
    END IF;
  END IF;

  IF p_status IS NOT NULL
     AND p_status NOT IN ('pending', 'active', 'past_due', 'stop_pending', 'cancelled', 'not_started') THEN
    RAISE EXCEPTION 'recurring_status_invalid' USING ERRCODE = '22023';
  END IF;

  v_limit := LEAST(GREATEST(COALESCE(p_limit, 50), 1), 200);

  WITH "visible" AS (
    SELECT g.id, g.commitment_status, g.commitment_revision, g.currency, g.needs_proof, g.cover_fees, g.created_at, g.is_anonymous,
           CASE WHEN g.donor_id IS NOT NULL AND NOT g.needs_proof
                 AND private.donor_is_restricted_by_id(g.tenant_id, g.donor_id) IS FALSE
                 AND (v_finance OR (NOT g.is_anonymous
                   AND private.donor_chose_anonymity_by_id(g.tenant_id, g.donor_id) IS FALSE))
                THEN g.donor_id END AS donor_id
      FROM public.recurring_groups AS g
     WHERE g.tenant_id = v_ctx.tenant_id
       AND (p_status IS NULL OR g.commitment_status = p_status)
       AND (p_donor IS NULL OR g.donor_id = p_donor)
       AND (v_after IS NULL OR g.created_at < v_after_at OR (g.created_at = v_after_at AND g.id > v_after))
  ), "picked" AS (
    SELECT v.*
      FROM "visible" AS v
     WHERE p_donor IS NULL OR v.donor_id = p_donor
     ORDER BY v.created_at DESC, v.id
     LIMIT v_limit
  ), "cohort" AS (
    SELECT DISTINCT ON (c.group_id) c.group_id, c.id,
           CASE WHEN c.ctrl_state = 'quarantined' THEN 'quarantined'
                WHEN b.status = 'disconnected' OR c.livemode THEN 'control_lost'
                ELSE c.ctrl_state END AS ctrl_state
      FROM public.recurring_cohorts AS c
      JOIN "picked" AS p ON p.id = c.group_id
      JOIN public.payment_account_bindings AS b ON b.tenant_id = c.tenant_id AND b.id = c.binding_id
     WHERE c.tenant_id = v_ctx.tenant_id
     ORDER BY c.group_id, c.created_at DESC, c.id DESC
  ), "epoch" AS (
    SELECT DISTINCT ON (e.cohort_id) e.cohort_id, e.giving_tz,
           pg_catalog.min(e.anchor_date) FILTER (WHERE e.epoch_num = 1) OVER (PARTITION BY e.cohort_id) AS started_on
      FROM public.recurring_schedule_epochs AS e
      JOIN "cohort" AS c ON c.id = e.cohort_id
     WHERE e.tenant_id = v_ctx.tenant_id
     ORDER BY e.cohort_id, e.epoch_num DESC
  ), "terms" AS (
    SELECT DISTINCT ON (t.line_id) t.line_id, COALESCE(b.active_cents, t.amount_cents) AS amount_cents
      FROM public.recurring_line_terms AS t
      JOIN "cohort" AS c ON c.group_id = t.group_id
      LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
     WHERE t.tenant_id = v_ctx.tenant_id AND t.by_kind = 'intake'
     ORDER BY t.line_id, t.version_num DESC
  ), "lines" AS (
    SELECT l.group_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'line_id', l.id,
             'label', COALESCE(f.name,
               CASE WHEN wp.security_level IN ('standard', 'sensitive') THEN wp.display_name
                    ELSE wp.public_alias END, 'Monthly gift'),
             'amount_cents', t.amount_cents,
             'is_fee_cover', l.is_fee_cover
           ) ORDER BY l.line_num) AS items,
           pg_catalog.sum(t.amount_cents)::bigint AS total
      FROM public.recurring_lines AS l
      JOIN "picked" AS p ON p.id = l.group_id
      JOIN "terms" AS t ON t.line_id = l.id
      LEFT JOIN public.funds AS f ON f.tenant_id = l.tenant_id AND f.id = l.fund_id
      LEFT JOIN public.missionaries AS w ON w.tenant_id = l.tenant_id AND w.id = l.missionary_id
      LEFT JOIN public.parties AS wp ON wp.tenant_id = w.tenant_id AND wp.id = w.party_id
     WHERE l.tenant_id = v_ctx.tenant_id
       AND l.status = 'active'
     GROUP BY l.group_id
  ), "invoice" AS (
    SELECT DISTINCT ON (i.group_id) i.group_id, i.invoice_status,
           pg_catalog.bool_or(i.invoice_status = 'payment_failed') OVER (PARTITION BY i.group_id) AS has_failed_invoice
      FROM public.recurring_invoices AS i
      JOIN "picked" AS p ON p.id = i.group_id
     WHERE i.tenant_id = v_ctx.tenant_id
     ORDER BY i.group_id, i.period_start DESC NULLS LAST, i.period_end DESC NULLS LAST,
              i.created_at DESC, i.id DESC
  ), "open_cases" AS (
    SELECT i.group_id,
           pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'case_id', k.id,
             'kind', k.kind,
             'expected_cents', k.expected_cents,
             'paid_cents', k.paid_cents,
             'fee_cover', CASE WHEN p.cover_fees THEN
               COALESCE((e.processing_outcome -> 'fee_cover') - 'fund_id', '"unverified"'::jsonb) END,
             'currency', k.currency,
             'lines', frozen.items
           ) ORDER BY k.created_at, k.id) AS items
      FROM public.recurring_invoice_cases AS k
      JOIN public.recurring_invoices AS i ON i.tenant_id = k.tenant_id AND i.id = k.inv_row_id
      JOIN "picked" AS p ON p.id = i.group_id
      LEFT JOIN public.stripe_connect_events AS e ON e.tenant_id = k.tenant_id AND e.id = k.event_id
      -- What adoption records: the targets of the invoice's own revision, for
      -- the lines that had not ended when it was raised.
      CROSS JOIN LATERAL (
        SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'line_id', l.id,
                 'label', COALESCE(f.name,
                   CASE WHEN wp.security_level IN ('standard', 'sensitive') THEN wp.display_name
                        ELSE wp.public_alias END, 'Monthly gift'),
                 'amount_cents', t.amount_cents,
                 'is_fee_cover', l.is_fee_cover
               ) ORDER BY l.line_num) AS items
          FROM private.recurring_lines_at(v_ctx.tenant_id, i.group_id, i.term_rev) AS l
          JOIN public.recurring_lines AS r ON r.tenant_id = v_ctx.tenant_id AND r.id = l.id
           AND (r.status <> 'ended' OR r.updated_at > COALESCE(i.period_start, i.created_at))
         CROSS JOIN LATERAL (
           SELECT x.amount_cents
             FROM public.recurring_line_terms AS x
            WHERE x.tenant_id = v_ctx.tenant_id AND x.group_id = i.group_id AND x.line_id = l.id
            ORDER BY (x.term_rev <= i.term_rev) IS TRUE DESC,
                     CASE WHEN x.term_rev <= i.term_rev THEN x.term_rev END DESC NULLS LAST, x.term_rev
            LIMIT 1) AS t
          LEFT JOIN public.funds AS f ON f.tenant_id = v_ctx.tenant_id AND f.id = l.fund_id
          LEFT JOIN public.missionaries AS w ON w.tenant_id = v_ctx.tenant_id AND w.id = l.missionary_id
          LEFT JOIN public.parties AS wp ON wp.tenant_id = w.tenant_id AND wp.id = w.party_id
      ) AS frozen
     WHERE k.tenant_id = v_ctx.tenant_id
       AND k.resolved_at IS NULL
     GROUP BY i.group_id
  ), "skips" AS (
    SELECT c.group_id,
           private.recurring_schedule_facts(v_ctx.tenant_id, c.id,
             CASE WHEN p.commitment_status IN ('active', 'past_due')
                  THEN private.recurring_next_date(v_ctx.tenant_id, c.id) END) AS facts
      FROM "picked" AS p
      JOIN "cohort" AS c ON c.group_id = p.id
      JOIN "epoch" AS e ON e.cohort_id = c.id
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'group_id', p.id,
           'status', p.commitment_status,
           'revision', p.commitment_revision,
           'ctrl_state', c.ctrl_state,
           'has_subscription', EXISTS (
             SELECT 1 FROM public.recurring_execution_legs AS leg
              WHERE leg.tenant_id = v_ctx.tenant_id AND leg.cohort_id = c.id
                AND leg.is_current AND leg.sub_id IS NOT NULL),
           'stop_failed', p.commitment_status = 'stop_pending' AND EXISTS (
             SELECT FROM public.recurring_provider_ops AS o
              WHERE o.tenant_id = v_ctx.tenant_id AND o.cohort_id = c.id AND o.request_kind = 'cancel_subscription'
                AND o.status IN ('dead_letter','refused','abandoned','parked')
                AND NOT (o.status='parked' AND o.park_reason IS NOT DISTINCT FROM 'binding_disconnected'
                         AND c.ctrl_state<>'managed')),
           'amount_change', (SELECT CASE
             WHEN o.unknown_out OR o.status = 'parked' THEN 'uncertain'
             WHEN o.status IN ('dead_letter','refused','abandoned') THEN 'failed'
             WHEN o.status <> 'linked' THEN 'pending' END
             FROM public.recurring_provider_ops AS o
            WHERE o.tenant_id = v_ctx.tenant_id AND o.cohort_id = c.id AND o.request_kind = 'update_item_amount'
            ORDER BY o.cohort_seq DESC LIMIT 1),
           'amount_cents', ln.total,
           'currency', p.currency,
           'lines', ln.items,
           'giving_tz', e.giving_tz,
           'anchor_date', e.started_on,
           'next_date', sk.facts -> 'next_date',
           'skip', sk.facts -> 'skip',
           'skipped_dates', sk.facts -> 'skipped_dates',
           'paused_dates', sk.facts -> 'paused_dates',
           'pause', sk.facts -> 'pause',
           'restart_of', h.history -> 'restart_of',
           'restarted_as', h.history -> 'restarted_as',
           'invoice_status', inv.invoice_status,
           'has_failed_invoice', COALESCE(inv.has_failed_invoice, false),
           'donor_id', p.donor_id,
           'donor_label', NULLIF(pg_catalog.btrim(dp.display_name), ''),
           'needs_proof', p.needs_proof,
           'is_anonymous', CASE WHEN p.donor_id IS NOT NULL THEN p.is_anonymous END,
           'cases', COALESCE(oc.items, '[]'::jsonb)
         ) ORDER BY p.created_at DESC, p.id), '[]'::jsonb)
    INTO v_rows
    FROM "picked" AS p
    JOIN "cohort" AS c ON c.group_id = p.id
    JOIN "epoch" AS e ON e.cohort_id = c.id
    JOIN "lines" AS ln ON ln.group_id = p.id
    JOIN "skips" AS sk ON sk.group_id = p.id
    -- Two gifts are linked only for a reader who may see the giver of both.
    CROSS JOIN private.recurring_restart_history(v_ctx.tenant_id, p.id, p.donor_id, v_finance) AS h(history)
    LEFT JOIN public.donors AS d ON d.tenant_id = v_ctx.tenant_id AND d.id = p.donor_id
    LEFT JOIN public.parties AS dp ON dp.tenant_id = d.tenant_id AND dp.id = d.party_id
    LEFT JOIN "invoice" AS inv ON inv.group_id = p.id
    LEFT JOIN "open_cases" AS oc ON oc.group_id = p.id;

  RETURN v_rows;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.missionary_recurring_support(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
  v_limit integer;
  v_rows jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'partners.add');

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'active missionary assignment required' USING ERRCODE = '42501';
  END IF;

  v_worker := tenant_guard.own_ministry(v_ctx);
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);

  WITH "lines" AS MATERIALIZED (
    SELECT g.tenant_id,
           g.id AS group_id,
           g.donor_id,
           g.is_anonymous,
           g.created_at,
           g.commitment_status,
           g.currency,
           own.id AS line_id,
           own.to_worker
      FROM private.worker_recurring_lines(v_ctx.tenant_id, v_worker) AS own
      JOIN public.recurring_groups AS g ON g.tenant_id = v_ctx.tenant_id AND g.id = own.group_id
     WHERE g.needs_proof IS FALSE
  ), "support" AS (
    SELECT l.group_id,
           l.created_at,
           l.commitment_status,
           l.currency,
           l.line_id,
           l.to_worker,
           CASE
             WHEN l.is_anonymous IS FALSE
              AND private.donor_named_to_worker_by_id(l.tenant_id, l.donor_id, v_worker)
             THEN l.donor_id
           END AS donor_id,
           charge.amount_cents,
           charge.stopped,
           -- The donor can give this line a last date of its own.
           (SELECT v.last_date FROM public.recurring_line_terms AS v
             WHERE v.tenant_id = l.tenant_id AND v.group_id = l.group_id AND v.line_id = l.line_id
             ORDER BY v.version_num DESC LIMIT 1) AS last_date
      FROM "lines" AS l, LATERAL (
       SELECT COALESCE(b.active_cents, t.amount_cents) AS amount_cents,
              COALESCE(x.p_status IN ('unpaid', 'paused'), FALSE) AS stopped
         FROM public.recurring_line_terms AS t
         JOIN public.recurring_cohorts AS c ON c.tenant_id = t.tenant_id AND c.group_id = t.group_id
         LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
         LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
        WHERE t.tenant_id = l.tenant_id AND t.group_id = l.group_id AND t.line_id = l.line_id AND t.by_kind = 'intake'
        ORDER BY t.version_num DESC, c.created_at DESC, c.id DESC, x.leg_index
        LIMIT 1
     ) AS charge
  ), "shown" AS (
    SELECT s.*
      FROM "support" AS s
     WHERE CASE WHEN p_donor_ids IS NULL THEN s.to_worker OR s.donor_id IS NOT NULL
                ELSE s.donor_id = ANY (p_donor_ids) END
     ORDER BY s.created_at DESC, s.line_id
     LIMIT v_limit
  ), "skips" AS (
    SELECT DISTINCT ON (s.group_id) s.group_id,
           s.commitment_status <> 'stop_pending' AND (s.donor_id IS NULL OR NOT s.stopped) AS coming,
           private.recurring_schedule_facts(v_ctx.tenant_id, c.id,
             CASE WHEN s.commitment_status IN ('active', 'past_due')
                    OR (s.commitment_status = 'stop_pending' AND s.donor_id IS NOT NULL)
                  THEN private.recurring_next_date(v_ctx.tenant_id, c.id) END) AS facts
      FROM "shown" AS s
      JOIN public.recurring_cohorts AS c ON c.tenant_id = v_ctx.tenant_id AND c.group_id = s.group_id
      JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
     ORDER BY s.group_id, c.created_at DESC, c.id DESC, e.epoch_num DESC
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'donor_id', s.donor_id,
           'amount_cents', s.amount_cents,
           'currency', s.currency,
           'status', s.commitment_status,
           'next_date', CASE WHEN sk.coming AND sk.facts #>> '{pause,state}' IS DISTINCT FROM 'resume_requested'
                             AND (s.last_date IS NULL OR s.last_date >= (sk.facts ->> 'next_date')::date)
                             THEN sk.facts -> 'next_date' END,
           -- A donor's request is shown once it holds, never while it is open.
           'skipped_next', CASE WHEN sk.coming AND sk.facts #>> '{skip,state}' = 'confirmed' THEN sk.facts #> '{skip,date}' END,
           'pause', CASE WHEN sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')
                         THEN pg_catalog.jsonb_build_object('resumes_on', sk.facts #> '{pause,resumes_on}',
                           'indefinite', sk.facts #>> '{pause,starts_on}' IS NOT NULL AND sk.facts #>> '{pause,resumes_on}' IS NULL) END,
           'skipped_dates', COALESCE(sk.facts -> 'skipped_dates', '[]'::jsonb),
           'invoice_status', (
             SELECT i.invoice_status
               FROM public.recurring_invoices AS i
              WHERE i.tenant_id = v_ctx.tenant_id
                AND i.group_id = s.group_id
              ORDER BY i.period_start DESC NULLS LAST, i.period_end DESC NULLS LAST,
                       i.created_at DESC, i.id DESC
              LIMIT 1)
         ) || CASE WHEN s.donor_id IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object(
           'uncollected', (s.stopped OR sk.facts #>> '{pause,provider_paused}' = 'true') IS TRUE
             AND s.commitment_status IN ('active', 'past_due', 'stop_pending')
             AND (sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')) IS NOT TRUE)
         END ORDER BY s.created_at DESC, s.line_id), '[]'::jsonb)
    INTO v_rows
    FROM "shown" AS s
    LEFT JOIN "skips" AS sk ON sk.group_id = s.group_id;

  RETURN v_rows;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.missionary_supporter_recurring(p_tenant uuid, p_donor_ids uuid[] DEFAULT NULL::uuid[], p_limit integer DEFAULT 100)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_ctx tenant_guard.command_context;
  v_worker uuid;
  v_limit integer;
  v_rows jsonb;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'partners.add');

  IF v_ctx.role IS DISTINCT FROM 'missionary' THEN
    RAISE EXCEPTION 'active missionary assignment required' USING ERRCODE = '42501';
  END IF;

  v_worker := tenant_guard.own_ministry(v_ctx);
  v_limit := LEAST(GREATEST(COALESCE(p_limit, 100), 1), 500);

  WITH "gave" AS MATERIALIZED (
    SELECT given.donor_id
      FROM private.worker_named_givers(v_ctx.tenant_id, v_worker, p_donor_ids) AS given
  ), "lines" AS MATERIALIZED (
    SELECT g.tenant_id,
           g.id AS group_id,
           g.donor_id,
           g.is_anonymous,
           g.created_at,
           g.commitment_status,
           g.currency,
           own.id AS line_id,
           own.to_worker
      FROM private.worker_recurring_lines(v_ctx.tenant_id, v_worker) AS own
      JOIN public.recurring_groups AS g ON g.tenant_id = v_ctx.tenant_id AND g.id = own.group_id
     WHERE g.needs_proof IS FALSE
  ), "support" AS (
    SELECT l.group_id,
           l.created_at,
           l.commitment_status,
           l.currency,
           l.line_id,
           l.to_worker,
           CASE
             WHEN l.is_anonymous IS FALSE
              AND (l.donor_id IN (SELECT gave.donor_id FROM "gave" AS gave)
                   OR private.donor_named_to_worker_by_id(l.tenant_id, l.donor_id, v_worker))
             THEN l.donor_id
           END AS donor_id,
           charge.amount_cents,
           charge.stopped,
           -- The donor can give this line a last date of its own.
           (SELECT v.last_date FROM public.recurring_line_terms AS v
             WHERE v.tenant_id = l.tenant_id AND v.group_id = l.group_id AND v.line_id = l.line_id
             ORDER BY v.version_num DESC LIMIT 1) AS last_date
      FROM "lines" AS l, LATERAL (
       SELECT COALESCE(b.active_cents, t.amount_cents) AS amount_cents,
              COALESCE(x.p_status IN ('unpaid', 'paused'), FALSE) AS stopped
         FROM public.recurring_line_terms AS t
         JOIN public.recurring_cohorts AS c ON c.tenant_id = t.tenant_id AND c.group_id = t.group_id
         LEFT JOIN public.recurring_execution_legs AS x ON x.tenant_id = t.tenant_id AND x.cohort_id = c.id AND x.is_current
         LEFT JOIN public.recurring_item_bindings AS b ON b.tenant_id = t.tenant_id AND b.leg_id = x.id AND b.line_id = t.line_id AND b.is_current
        WHERE t.tenant_id = l.tenant_id AND t.group_id = l.group_id AND t.line_id = l.line_id AND t.by_kind = 'intake'
        ORDER BY t.version_num DESC, c.created_at DESC, c.id DESC, x.leg_index
        LIMIT 1
     ) AS charge
  ), "shown" AS (
    SELECT s.*
      FROM "support" AS s
     WHERE CASE WHEN p_donor_ids IS NULL THEN s.to_worker OR s.donor_id IS NOT NULL
                ELSE s.donor_id = ANY (p_donor_ids) END
     ORDER BY s.created_at DESC, s.line_id
     LIMIT v_limit
  ), "skips" AS (
    SELECT DISTINCT ON (s.group_id) s.group_id,
           s.commitment_status <> 'stop_pending' AND (s.donor_id IS NULL OR NOT s.stopped) AS coming,
           e.final_date,
           private.recurring_schedule_facts(v_ctx.tenant_id, c.id,
             CASE WHEN s.commitment_status IN ('active', 'past_due')
                    OR (s.commitment_status = 'stop_pending' AND s.donor_id IS NOT NULL)
                  THEN private.recurring_next_date(v_ctx.tenant_id, c.id) END) AS facts
      FROM "shown" AS s
      JOIN public.recurring_cohorts AS c ON c.tenant_id = v_ctx.tenant_id AND c.group_id = s.group_id
      JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
     ORDER BY s.group_id, c.created_at DESC, c.id DESC, e.epoch_num DESC
  )
  SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'donor_id', s.donor_id,
           'amount_cents', s.amount_cents,
           'currency', s.currency,
           'status', s.commitment_status,
           'next_date', CASE WHEN sk.coming AND sk.facts #>> '{pause,state}' IS DISTINCT FROM 'resume_requested'
                             AND (s.last_date IS NULL OR s.last_date >= (sk.facts ->> 'next_date')::date)
                             THEN sk.facts -> 'next_date' END,
           -- A donor's request is shown once it holds, never while it is open.
           'skipped_next', CASE WHEN sk.coming AND sk.facts #>> '{skip,state}' = 'confirmed' THEN sk.facts #> '{skip,date}' END,
           'pause', CASE WHEN sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')
                         THEN pg_catalog.jsonb_build_object('resumes_on', sk.facts #> '{pause,resumes_on}',
                           'indefinite', sk.facts #>> '{pause,starts_on}' IS NOT NULL AND sk.facts #>> '{pause,resumes_on}' IS NULL) END,
           'skipped_dates', COALESCE(sk.facts -> 'skipped_dates', '[]'::jsonb),
           'invoice_status', (
             SELECT i.invoice_status
               FROM public.recurring_invoices AS i
              WHERE i.tenant_id = v_ctx.tenant_id
                AND i.group_id = s.group_id
              ORDER BY i.period_start DESC NULLS LAST, i.period_end DESC NULLS LAST,
                       i.created_at DESC, i.id DESC
              LIMIT 1)
         ) || CASE WHEN s.donor_id IS NULL THEN '{}'::jsonb ELSE pg_catalog.jsonb_build_object(
           'end_date', COALESCE(s.last_date, sk.final_date),
           'uncollected', (s.stopped OR sk.facts #>> '{pause,provider_paused}' = 'true') IS TRUE
             AND s.commitment_status IN ('active', 'past_due', 'stop_pending')
             AND (sk.facts #>> '{pause,state}' IN ('paused', 'resume_blocked')) IS NOT TRUE)
         END ORDER BY s.created_at DESC, s.line_id), '[]'::jsonb)
    INTO v_rows
    FROM "shown" AS s
    LEFT JOIN "skips" AS sk ON sk.group_id = s.group_id;

  RETURN v_rows;
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.claim_recurring_op(p_tenant_id uuid, p_op uuid, p_lease integer)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  op public.recurring_provider_ops%ROWTYPE;
  ctx record;
  tenant_status text;
  leg public.recurring_execution_legs%ROWTYPE;
  request jsonb;
  items jsonb;
  agreed_date date;
  rev integer;
  ts timestamptz;
  expiry timestamptz;
  unknown_result boolean;
  terminal text;
  supersedes boolean;
  next_gift date;
  due_lines jsonb;
  rest bigint;
  gift_done boolean;
  held boolean;
  fee record;
  stopped_by uuid;
  skip_passed boolean;
  automatic boolean;
  paused jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF (p_lease BETWEEN 5 AND 900) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid lease' USING ERRCODE='22023';
  END IF;

  gift_done := false;
  tenant_status := private.share_lock_tenant(p_tenant_id);
  -- A pause can queue a further operation, which locks the group's key. Take
  -- the binding and the group before the cohort, as every command does.
  PERFORM 1 FROM public.recurring_provider_ops o
    JOIN public.payment_account_bindings b ON b.tenant_id=o.tenant_id AND b.id=o.binding_id
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND o.request_kind IN ('pause_collection','resume_collection','end_lines') FOR SHARE OF b;
  PERFORM 1 FROM public.recurring_provider_ops o
    JOIN public.recurring_groups g ON g.tenant_id=o.tenant_id AND g.id=o.group_id
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND o.request_kind IN ('pause_collection','resume_collection') FOR KEY SHARE OF g;
  -- The end of the last line stops the gift.
  PERFORM 1 FROM public.recurring_provider_ops o
    JOIN public.recurring_groups g ON g.tenant_id=o.tenant_id AND g.id=o.group_id
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND o.request_kind='end_lines' FOR NO KEY UPDATE OF g;
  SELECT b.status AS binding_status, c.ctrl_state, c.customer_id, g.currency,
         g.commitment_status AS group_status, a.recurring_product_id
    INTO ctx
    FROM public.recurring_provider_ops o
    JOIN public.recurring_cohorts c ON c.tenant_id=o.tenant_id AND c.id=o.cohort_id
      AND (c.group_id,c.binding_id,c.provider_account_id,c.livemode)=(o.group_id,o.binding_id,o.provider_account_id,o.livemode)
    JOIN public.recurring_groups g ON g.tenant_id=o.tenant_id AND g.id=o.group_id
      AND (g.binding_id,g.provider_account_id,g.livemode)=(o.binding_id,o.provider_account_id,o.livemode)
    JOIN public.payment_account_bindings b ON b.tenant_id=o.tenant_id AND b.id=o.binding_id
      AND (b.provider_account_ref,b.livemode)=(o.provider_account_id,o.livemode)
    JOIN public.payment_provider_accounts a ON a.tenant_id=o.tenant_id
      AND (a.provider_account_id,a.livemode)=(o.provider_account_id,o.livemode)
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND NOT o.livemode
   FOR SHARE OF b FOR NO KEY UPDATE OF c;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid recurring anchor' USING ERRCODE='42501';
  END IF;

  SELECT * INTO STRICT op FROM public.recurring_provider_ops
   WHERE tenant_id=p_tenant_id AND id=p_op FOR NO KEY UPDATE;
  ts := clock_timestamp();
  IF op.status='linked' AND op.request_kind='pause_collection' AND op.next_at<=ts THEN
    RETURN jsonb_build_object('outcome',private.look_at_recurring_pause(p_tenant_id,p_op),'op_id',p_op);
  END IF;
  IF op.status='linked' THEN
    RETURN (op.res_payload - 'prior_attempts' - 'prior_result_at') || jsonb_build_object('outcome','already_linked','op_id',op.id,'status','linked');
  END IF;
  IF NOT ((op.status IN ('queued','retry_wait') AND op.next_at<=ts)
       OR (op.status='sending' AND op.lease_at<=ts AND op.next_at<=ts)) THEN
    RETURN jsonb_build_object('outcome','not_due','op_id',p_op);
  END IF;

  expiry := ts + make_interval(secs=>p_lease);
  automatic := op.request_kind='check_collection' OR (op.request_kind='resume_collection' AND op.req_params ? 'pause_op');
  unknown_result := (op.unknown_out OR op.status='sending') AND op.request_kind<>'check_collection';
  IF op.request_kind='end_lines' AND (ctx.ctrl_state<>'managed' OR ctx.binding_status='disconnected'
       OR ctx.group_status NOT IN ('active','past_due') OR op.attempts>=op.max_attempts OR expiry>=op.send_deadline) THEN
    RETURN private.postpone_recurring_line_end(p_tenant_id,p_op,
      CASE WHEN ctx.ctrl_state='quarantined' THEN 'cohort_quarantined'
           WHEN ctx.ctrl_state<>'managed' OR ctx.binding_status='disconnected' THEN 'account_disconnected'
           ELSE 'provider_unreachable' END,unknown_result);
  END IF;
  -- The new date is not sent once it, or the date it replaces, has come.
  IF op.request_kind='change_next_date' THEN
    SELECT (ts AT TIME ZONE e.giving_tz)::date>=least((op.req_params#>>'{change,date}')::date,(op.req_params#>>'{change,next_date}')::date)
      INTO STRICT skip_passed FROM public.recurring_schedule_epochs e
     WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1;
    IF skip_passed AND NOT unknown_result THEN
      UPDATE public.recurring_provider_ops
         SET status='refused',last_error='next_date_passed',lease_at=NULL,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','refused','op_id',p_op,'status','refused');
    END IF;
  END IF;
  -- Never send a skip once its gift date has come. One that may already have
  -- been sent is only read back.
  IF op.request_kind='skip_occurrence' THEN
    IF unknown_result THEN
      terminal := private.recurring_settle_skip(p_tenant_id,p_op);
      IF terminal IS NOT NULL THEN
        RETURN jsonb_build_object('outcome',terminal,'op_id',p_op,'status',terminal);
      END IF;
    END IF;
    SELECT (ts AT TIME ZONE e.giving_tz)::date>=(op.req_params#>>'{change,date}')::date INTO STRICT skip_passed
      FROM public.recurring_schedule_epochs e
     WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1;
    IF skip_passed AND NOT unknown_result THEN
      UPDATE public.recurring_provider_ops
         SET status='refused',last_error='skip_date_passed',lease_at=NULL,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','refused','op_id',p_op,'status','refused');
    END IF;
  END IF;
  -- A pause that missed its first date still protects the later ones. Only one
  -- with no paused date left is given up.
  IF op.request_kind='pause_collection' THEN
    SELECT NOT EXISTS (SELECT FROM private.recurring_gift_dates(p_tenant_id,op.cohort_id,s.today,s.today+62) AS d(gift)
             WHERE private.recurring_date_paused(p_tenant_id,op.cohort_id,d.gift)) INTO STRICT skip_passed
      FROM (SELECT (ts AT TIME ZONE e.giving_tz)::date AS today
              FROM public.recurring_schedule_epochs e
             WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1) s;
    IF skip_passed AND NOT unknown_result THEN
      UPDATE public.recurring_provider_ops
         SET status='refused',last_error='pause_date_passed',lease_at=NULL,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','refused','op_id',p_op,'status','refused');
    END IF;
  END IF;
  -- A resume lifts the pause that protects a stopped gift until the stop is
  -- done, so none is sent once the gift is stopped or ended.
  IF op.request_kind='resume_collection' AND NOT automatic AND NOT unknown_result
     AND ctx.group_status NOT IN ('active','past_due') THEN
    UPDATE public.recurring_provider_ops
       SET status='refused',last_error='gift_ended',lease_at=NULL,updated_at=ts
     WHERE tenant_id=p_tenant_id AND id=p_op;
    RETURN jsonb_build_object('outcome','refused','op_id',p_op,'status','refused');
  END IF;
  -- Nobody waits for an operation that Core queued by itself, and a parked one
  -- would hold back the donor's own changes.
  IF automatic AND NOT unknown_result AND (ctx.ctrl_state<>'managed' OR ctx.binding_status='disconnected'
       OR ctx.group_status NOT IN ('active','past_due') OR op.attempts>=op.max_attempts OR expiry>=op.send_deadline) THEN
    UPDATE public.recurring_provider_ops
       SET status='refused',lease_at=NULL,updated_at=ts,
           last_error=CASE WHEN ctx.ctrl_state='quarantined' THEN 'cohort_quarantined'
                           WHEN ctx.ctrl_state<>'managed' OR ctx.binding_status='disconnected' THEN 'account_disconnected'
                           WHEN ctx.group_status NOT IN ('active','past_due') THEN 'gift_ended' ELSE 'provider_unreachable' END
     WHERE tenant_id=p_tenant_id AND id=p_op;
    RETURN jsonb_build_object('outcome','refused','op_id',p_op,'status','refused');
  END IF;
  IF ctx.ctrl_state<>'managed' OR ctx.binding_status='disconnected' THEN
    terminal := 'binding_disconnected';
  ELSIF op.attempts>=op.max_attempts OR expiry>=op.send_deadline THEN
    terminal := CASE WHEN unknown_result THEN 'outcome_unknown' ELSE 'dead_letter' END;
  END IF;
  -- The provider's own answer can already be here, in an event.
  IF terminal='outcome_unknown' AND op.request_kind IN ('pause_collection','resume_collection') THEN
    SELECT private.recurring_hold_payload(op,l.pause_behavior) INTO paused FROM public.recurring_execution_legs l
     WHERE l.tenant_id=p_tenant_id AND l.cohort_id=op.cohort_id AND l.is_current
       AND l.pause_seen_at>=date_trunc('second',op.sent_at)
       AND private.recurring_hold_reached(op,l.pause_behavior,l.pause_resumes_at);
    IF FOUND THEN
      UPDATE public.recurring_provider_ops
         SET status='linked',unknown_out=false,lease_at=NULL,last_error=NULL,next_at=ts,updated_at=ts,
             res_payload=coalesce(res_payload,'{}'::jsonb)||paused
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','already_linked','op_id',p_op,'status','linked');
    END IF;
  END IF;
  IF terminal IS NOT NULL THEN
    UPDATE public.recurring_provider_ops
       SET status=CASE WHEN terminal='dead_letter' THEN terminal ELSE 'parked' END,
           park_reason=terminal, parked_at=ts, lease_at=NULL, unknown_out=unknown_result, updated_at=ts
     WHERE tenant_id=p_tenant_id AND id=p_op RETURNING * INTO op;
    RETURN jsonb_build_object('outcome',op.status,'op_id',op.id,'status',op.status);
  END IF;

  IF (tenant_status<>'active' OR ctx.binding_status<>'active')
     AND NOT (op.request_kind IN ('cancel_subscription','disable_invoice_auto_advance','end_lines')
              AND tenant_status IN ('active','suspended') AND ctx.binding_status IN ('active','restricted')) THEN
    IF op.request_kind='end_lines' THEN
      RETURN private.postpone_recurring_line_end(p_tenant_id,p_op,'account_inactive',unknown_result);
    END IF;
    UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
     WHERE tenant_id=p_tenant_id AND id=p_op;
    RETURN jsonb_build_object('outcome','inactive','op_id',p_op);
  END IF;
  supersedes := op.request_kind='cancel_subscription' AND EXISTS (
    SELECT FROM public.recurring_execution_legs l
     WHERE l.tenant_id=p_tenant_id AND l.cohort_id=op.cohort_id AND l.is_current
       AND l.provider_account_id=op.provider_account_id AND l.livemode=op.livemode AND l.sub_id IS NOT NULL);
  IF op.request_kind='end_lines' THEN
    next_gift := private.recurring_next_date(p_tenant_id,op.cohort_id);
    SELECT jsonb_agg(jsonb_build_object('line_id',r.line_id,'item_id',r.item_id) ORDER BY r.line_num)
             FILTER (WHERE r.last_date<coalesce(next_gift,'infinity'::date)),
           sum(r.active_cents) FILTER (WHERE (r.last_date<coalesce(next_gift,'infinity'::date)) IS NOT TRUE)
      INTO due_lines,rest
      FROM private.recurring_running_lines(p_tenant_id,op.group_id) r WHERE NOT r.is_fee_cover;
    gift_done := due_lines IS NOT NULL AND rest IS NULL;
    IF due_lines IS NULL AND NOT (unknown_result AND op.req_params ? 'remove') THEN
      PERFORM private.schedule_recurring_line_end(p_tenant_id,op.cohort_id);
      RETURN jsonb_build_object('outcome','not_due','op_id',p_op);
    END IF;
  END IF;
  -- The stop that follows the last line goes past an earlier request, as the
  -- donor's own stop does. held says that the request will not move by itself.
  IF op.request_kind<>'disable_invoice_auto_advance' AND NOT gift_done THEN
    SELECT bool_or(prior.status='parked'
             OR (prior.unknown_out AND prior.status NOT IN ('queued','sending','retry_wait'))
             OR (prior.status IN ('queued','retry_wait') AND (tenant_status<>'active' OR ctx.binding_status<>'active'))) INTO held
      FROM public.recurring_provider_ops prior
     WHERE prior.tenant_id=p_tenant_id AND prior.cohort_id=op.cohort_id
       AND prior.id<>op.id AND prior.request_kind<>'disable_invoice_auto_advance'
       -- A check only reads. It neither waits for an earlier change nor holds
       -- back a later one, but only one operation is at the provider at a time.
       AND (prior.status='sending'
         -- The end of a line waits for a date, so it holds nothing back before
         -- it was sent. It then goes after every change that is under way.
         OR ((prior.cohort_seq<op.cohort_seq OR (op.request_kind='end_lines' AND op.sent_at IS NULL AND NOT op.unknown_out))
             AND NOT (prior.request_kind='end_lines' AND prior.status IN ('queued','retry_wait') AND NOT prior.unknown_out)
             AND op.request_kind<>'check_collection' AND prior.request_kind<>'check_collection'
             AND (prior.status IN ('queued','retry_wait','parked') OR prior.unknown_out) AND NOT supersedes));
    IF held AND op.request_kind='end_lines' THEN
      RETURN private.postpone_recurring_line_end(p_tenant_id,p_op,
        CASE WHEN tenant_status='active' AND ctx.binding_status='active' THEN 'earlier_request_unconfirmed'
             ELSE 'earlier_request_waiting' END,unknown_result);
    ELSIF held IS NOT NULL THEN
      UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
    END IF;
  END IF;

  IF supersedes THEN
    UPDATE public.recurring_provider_ops SET status='abandoned',updated_at=ts
     WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND cohort_seq<op.cohort_seq
       AND request_kind IN ('update_item_amount','set_payment_method','skip_occurrence',
         'pause_collection','resume_collection','check_collection','change_next_date','end_lines')
       AND status IN ('queued','retry_wait') AND NOT unknown_out;
  END IF;

  SELECT * INTO STRICT leg FROM public.recurring_execution_legs
   WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND is_current
     AND provider_account_id=op.provider_account_id AND livemode=op.livemode;
  request := op.req_params;
  IF op.request_kind='create_subscription' THEN
    IF leg.sub_id IS NOT NULL OR ctx.group_status<>'pending' THEN
      UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
    END IF;
    SELECT e.anchor_date INTO STRICT agreed_date
      FROM public.recurring_schedule_epochs e
     WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id AND e.epoch_num=1
       AND e.cadence='monthly' AND e.giving_tz='UTC';
    SELECT jsonb_agg(jsonb_build_object('line_id',l.id,'amount_cents',v.amount_cents) ORDER BY l.line_num)
      INTO items FROM public.recurring_lines l
      JOIN public.recurring_line_terms v ON v.tenant_id=l.tenant_id AND v.group_id=l.group_id AND v.line_id=l.id
     WHERE l.tenant_id=p_tenant_id AND l.group_id=op.group_id AND v.version_num=1;
    request := jsonb_build_object('group_id',op.group_id,'customer_id',ctx.customer_id,
                                 'currency',lower(ctx.currency),'items',items,
                                 'anchor_date',agreed_date,'recovering',unknown_result);
  ELSIF op.request_kind='disable_invoice_auto_advance' THEN
    IF NOT EXISTS (SELECT FROM public.recurring_invoices i WHERE i.tenant_id=p_tenant_id
         AND i.group_id=op.group_id AND i.leg_id=leg.id AND i.provider_account_id=op.provider_account_id
         AND i.livemode=op.livemode AND i.invoice_id=request->>'invoice_id') THEN
      RAISE EXCEPTION 'invoice outside recurring leg' USING ERRCODE='42501';
    END IF;
  ELSE
    IF leg.sub_id IS NULL THEN
      UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=p_op;
      RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
    END IF;
    request := request || jsonb_build_object('sub_id',leg.sub_id);
    IF op.request_kind='update_item_amount' THEN
      rev := coalesce((request->>'term_rev')::integer,substring(op.idem_key FROM ':rev:([0-9]+):')::integer);
      -- A change accepted on the renewal date belongs to the next cycle.
      -- Wait for this leg's old-price invoice, even if delivery crosses midnight.
      IF op.sent_at IS NULL AND EXISTS (
        SELECT FROM (
          SELECT e.giving_tz,(op.created_at AT TIME ZONE e.giving_tz)::date AS accepted
            FROM public.recurring_schedule_epochs e
           WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id
           ORDER BY e.epoch_num DESC LIMIT 1
        ) s
          JOIN public.recurring_line_terms t ON t.tenant_id=p_tenant_id AND t.group_id=op.group_id AND t.term_rev=rev
         WHERE s.accepted<t.effective_date
           AND EXISTS (SELECT FROM private.recurring_gift_dates(p_tenant_id,op.cohort_id,s.accepted,s.accepted))
           AND NOT EXISTS (
             SELECT FROM public.recurring_invoices i
              WHERE i.tenant_id=p_tenant_id AND i.group_id=op.group_id AND i.leg_id=leg.id
                AND i.provider_account_id=op.provider_account_id AND i.livemode=op.livemode
                AND i.reason='subscription_cycle' AND (i.period_start AT TIME ZONE s.giving_tz)::date=s.accepted)
      ) THEN
        UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=p_op;
        RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
      END IF;
      SELECT jsonb_agg(jsonb_build_object('line_id',b.line_id,'item_id',b.item_id,'amount_cents',v.amount_cents) ORDER BY b.line_id)
        INTO items FROM public.recurring_item_bindings b
        JOIN public.recurring_line_terms v ON v.tenant_id=b.tenant_id AND v.line_id=b.line_id
       WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
         AND v.group_id=op.group_id AND v.term_rev=rev AND v.amount_cents<>b.active_cents;
      request := request || jsonb_build_object('items',items,'currency',lower(ctx.currency));
    ELSIF op.request_kind='change_next_date' THEN
      IF NOT unknown_result AND private.recurring_invoice_awaited(p_tenant_id,op.cohort_id,leg.id,ts,NULL) THEN
        UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=p_op;
        RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
      END IF;
      SELECT jsonb_build_object('sub_id',leg.sub_id,'giving_tz',e.giving_tz,'from_date',op.req_params#>'{change,next_date}',
               'to_date',op.req_params#>'{change,date}','confirm_only',skip_passed)
        INTO request FROM public.recurring_schedule_epochs e
       WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1;
    ELSIF op.request_kind='end_lines' THEN
      -- The gift of the last date belongs to the line, so its invoice comes first.
      IF (gift_done OR NOT unknown_result) AND private.recurring_invoice_awaited(p_tenant_id,op.cohort_id,leg.id,ts,NULL) THEN
        UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=p_op;
        RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
      END IF;
      IF gift_done THEN
        -- No line is left: the gift reached its last date, so it is stopped.
        SELECT t.by_user_id INTO stopped_by FROM public.recurring_line_terms t
         WHERE t.tenant_id=p_tenant_id AND t.group_id=op.group_id AND t.last_date IS NOT NULL AND t.by_user_id IS NOT NULL
         ORDER BY t.term_rev DESC LIMIT 1;
        UPDATE public.recurring_provider_ops
           SET status='abandoned',last_error='gift_completed',unknown_out=false,lease_at=NULL,updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=p_op;
        UPDATE public.recurring_groups SET cancel_at=ts,cancel_kind='donor',cancel_user_id=stopped_by,
               commitment_status='stop_pending',commitment_revision=commitment_revision+1,updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=op.group_id;
        request := jsonb_build_object('sub_id',leg.sub_id,'invoice_now',false,'prorate',false,'end_op',p_op);
        INSERT INTO public.recurring_provider_ops
          (tenant_id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,idem_key,key_digest,
           req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
        SELECT p_tenant_id,op.group_id,op.cohort_id,max(o.cohort_seq)+1,op.binding_id,op.provider_account_id,op.livemode,
               'cancel_subscription','rec:'||op.group_id||':cancel',encode(sha256(convert_to(p_op::text,'UTF8')),'hex'),
               request,encode(sha256(convert_to(request::text,'UTF8')),'hex'),'queued',0,8,ts,false
          FROM public.recurring_provider_ops o WHERE o.tenant_id=p_tenant_id AND o.cohort_id=op.cohort_id;
        RETURN jsonb_build_object('outcome','gift_completed','op_id',p_op);
      END IF;
      -- One whose outcome is unknown is asked again exactly as it was sent.
      IF unknown_result AND op.req_params ? 'remove' THEN
        request := op.req_params;
      ELSE
        SELECT r.line_id,r.item_id,r.active_cents,private.recurring_fee_for(p_tenant_id,op.group_id,rest) AS cents INTO fee
          FROM private.recurring_running_lines(p_tenant_id,op.group_id) r WHERE r.is_fee_cover;
        request := jsonb_build_object('currency',lower(ctx.currency),'remove',due_lines,'items',
          CASE WHEN fee.cents<>fee.active_cents THEN jsonb_build_array(jsonb_build_object(
            'line_id',fee.line_id,'item_id',fee.item_id,'amount_cents',fee.cents)) ELSE '[]'::jsonb END);
        -- What was sent is what the result is checked against.
        UPDATE public.recurring_provider_ops
           SET req_params=request,req_digest=encode(sha256(convert_to(request::text,'UTF8')),'hex'),
               idem_key=CASE WHEN op.sent_at IS NULL OR op.req_params=request THEN idem_key
                             ELSE format('rec:%s:op:%s:end_lines:%s',group_id,cohort_seq,gen_random_uuid()) END
         WHERE tenant_id=p_tenant_id AND id=p_op;
      END IF;
      request := request||jsonb_build_object('sub_id',leg.sub_id);
    ELSIF op.request_kind='set_payment_method' THEN
      request := request || jsonb_build_object('customer_id',ctx.customer_id);
    ELSIF op.request_kind='skip_occurrence' THEN
      -- A pause voids every invoice not yet finalized. Within four days of a
      -- gift date, wait until that date's invoice is known and no draft.
      IF NOT unknown_result AND private.recurring_invoice_awaited(p_tenant_id,op.cohort_id,leg.id,ts,NULL) THEN
        UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=p_op;
        RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
      END IF;
      request := request || (
        SELECT jsonb_build_object('gift_date',op.req_params#>'{change,date}','giving_tz',e.giving_tz,'confirm_only',skip_passed)
          FROM public.recurring_schedule_epochs e
         WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1);
    ELSIF op.request_kind IN ('pause_collection','resume_collection') THEN
      -- A pause waits for the invoice of a date it does not cover, a resume for
      -- the invoice of a date the pause covered.
      IF NOT unknown_result AND private.recurring_invoice_awaited(p_tenant_id,op.cohort_id,leg.id,ts,op.request_kind='resume_collection') THEN
        UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
         WHERE tenant_id=p_tenant_id AND id=p_op;
        RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
      END IF;
      SELECT jsonb_build_object('sub_id',leg.sub_id,'giving_tz',s.giving_tz,'automatic',automatic,
               'confirm_only',coalesce(skip_passed,false),
               'hold',private.recurring_invoice_awaited(p_tenant_id,op.cohort_id,leg.id,ts,op.request_kind='resume_collection'),
               'paused_dates',coalesce((SELECT jsonb_agg(d.gift ORDER BY d.gift)
                 FROM private.recurring_gift_dates(p_tenant_id,op.cohort_id,s.today-35,s.today+1) AS d(gift)
                WHERE private.recurring_date_paused(p_tenant_id,op.cohort_id,d.gift)),'[]'::jsonb),
               'skip_date',(SELECT x.gift FROM (SELECT private.recurring_skip_in_force(p_tenant_id,op.cohort_id,s.today) AS gift) x
                 WHERE op.request_kind='pause_collection' OR (x.gift>=s.today-12 AND NOT EXISTS (
                   SELECT FROM public.recurring_invoices i
                    WHERE i.tenant_id=p_tenant_id AND i.leg_id=leg.id AND i.reason='subscription_cycle'
                      AND i.invoice_status NOT IN ('draft','open')
                      AND (i.period_start AT TIME ZONE s.giving_tz)::date=x.gift))))
        INTO request
        FROM (SELECT e.giving_tz,(ts AT TIME ZONE e.giving_tz)::date AS today
                FROM public.recurring_schedule_epochs e
               WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1) s;
    END IF;
  END IF;

  UPDATE public.recurring_provider_ops
     SET status='sending', attempts=attempts+1, sent_at=coalesce(sent_at,ts),
         -- A retry may have received a fresh answer since it was queued.
         res_payload=CASE WHEN automatic AND op.request_kind='resume_collection' AND op.status='retry_wait'
                          THEN coalesce(op.res_payload,'{}'::jsonb)||jsonb_build_object('prior_result_at',op.updated_at)
                          ELSE op.res_payload END,
         send_deadline=coalesce(send_deadline,ts+interval '23 hours'), lease_at=expiry,
         unknown_out=unknown_result, updated_at=ts
   WHERE tenant_id=p_tenant_id AND id=p_op RETURNING * INTO op;
  RETURN jsonb_build_object('outcome','claimed','op_id',p_op,'tenant_id',p_tenant_id,
    'attempt',op.attempts+coalesce((op.res_payload->>'prior_attempts')::integer,0),'lease_at',expiry,'send_deadline',op.send_deadline,
    'request_kind',op.request_kind,'idem_key',op.idem_key,'request',request,
    'req_digest',op.req_digest,'provider_account_id',op.provider_account_id,
    'livemode',op.livemode,'recurring_product_id',ctx.recurring_product_id);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.record_recurring_op_result(p_tenant_id uuid, p_op uuid, p_attempt integer, p_res jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  op public.recurring_provider_ops%ROWTYPE;
  leg public.recurring_execution_legs%ROWTYPE;
  cohort public.recurring_cohorts%ROWTYPE;
  product text;
  ts timestamptz;
  obj text;
  result text;
  payload jsonb;
  uncertain boolean;
  new_status text;
  reason text;
  rev integer;
  touched integer;
  claim_number integer;
  card record;
  hold boolean;
  seen record;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  obj := p_res->>'providerObjectId';
  result := p_res->>'result';
  payload := '{}'::jsonb;
  SELECT a.recurring_product_id INTO product
    FROM public.recurring_provider_ops o
    JOIN public.payment_provider_accounts a ON a.tenant_id=o.tenant_id
     AND a.provider_account_id=o.provider_account_id AND a.livemode=o.livemode
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND NOT o.livemode FOR NO KEY UPDATE OF a;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'invalid recurring anchor' USING ERRCODE='42501';
  END IF;
  IF result='refused' OR (result='succeeded' AND p_res->>'status'='canceled') THEN
    -- Match the group-before-cohort lock order used by subscription events.
    PERFORM 1 FROM public.recurring_groups g
      JOIN public.recurring_provider_ops o ON o.tenant_id=g.tenant_id AND o.group_id=g.id
     WHERE o.tenant_id=p_tenant_id AND o.id=p_op
       AND o.request_kind=CASE WHEN result='refused' THEN 'create_subscription' ELSE 'cancel_subscription' END
       FOR NO KEY UPDATE OF g;
  END IF;
  PERFORM 1 FROM public.recurring_groups g
    JOIN public.recurring_provider_ops o ON o.tenant_id=g.tenant_id AND o.group_id=g.id
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op
     AND o.request_kind IN ('pause_collection','resume_collection','check_collection','change_next_date','end_lines')
     FOR KEY SHARE OF g;
  SELECT c.* INTO STRICT cohort FROM public.recurring_cohorts c
    JOIN public.recurring_provider_ops o ON o.tenant_id=c.tenant_id AND o.cohort_id=c.id
     AND (o.group_id,o.binding_id,o.provider_account_id,o.livemode)=(c.group_id,c.binding_id,c.provider_account_id,c.livemode)
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op FOR NO KEY UPDATE OF c;
  SELECT * INTO STRICT op FROM public.recurring_provider_ops
   WHERE tenant_id=p_tenant_id AND id=p_op FOR NO KEY UPDATE;
  SELECT * INTO STRICT leg FROM public.recurring_execution_legs
   WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND is_current
     AND provider_account_id=op.provider_account_id AND livemode=op.livemode FOR NO KEY UPDATE;
  ts := clock_timestamp();
  claim_number := op.attempts+coalesce((op.res_payload->>'prior_attempts')::integer,0);
  IF op.status='linked' AND claim_number=p_attempt AND op.obj_id=obj THEN
    RETURN (op.res_payload - 'prior_attempts' - 'prior_result_at') || jsonb_build_object('outcome','already_linked','op_id',p_op,'status','linked');
  END IF;
  IF op.status<>'sending' OR claim_number IS DISTINCT FROM p_attempt OR (op.lease_at>ts) IS NOT TRUE THEN
    RETURN jsonb_build_object('outcome','lease_lost','op_id',p_op,'status',op.status);
  END IF;

  IF op.request_kind='cancel_subscription' AND result='succeeded' AND p_res->>'status' IS DISTINCT FROM 'canceled' THEN
    result := 'unknown';
    p_res := jsonb_build_object('errorCode','stripe_unconfirmed');
  END IF;

  hold := op.request_kind IN ('pause_collection','resume_collection');
  -- What the provider answered about the collection pause, whatever came of
  -- the request.
  IF p_res ? 'pauseCollection' THEN
    SELECT nullif(p_res#>>'{pauseCollection,behavior}','') AS behavior,
           to_timestamp((p_res#>>'{pauseCollection,resumesAt}')::double precision) AS resumes_at INTO seen;
    UPDATE public.recurring_execution_legs
       SET pause_behavior=seen.behavior,pause_resumes_at=seen.resumes_at,pause_seen_at=ts
     WHERE tenant_id=p_tenant_id AND id=leg.id;
    IF hold AND result='succeeded' AND NOT private.recurring_hold_reached(op,seen.behavior,seen.resumes_at) THEN
      RAISE EXCEPTION 'wrong collection pause' USING ERRCODE='22023';
    END IF;
    IF op.request_kind='check_collection' AND result='succeeded' THEN
      PERFORM private.settle_recurring_hold(p_tenant_id,op.cohort_id,ts,seen.behavior,seen.resumes_at);
      IF NOT private.recurring_hold_expected(p_tenant_id,op.cohort_id,seen.behavior,seen.resumes_at) THEN
        PERFORM private.recurring_group_task(p_tenant_id,op.group_id,'recurring_collection_changed','collection',
          'The collection of a monthly gift was changed outside Core',
          format('Stripe shows %s for subscription %s on account %s. Core did not ask for that and leaves it as it is. Ask who changed it, then set it right in Stripe. The donor can still stop this gift.',
            CASE WHEN seen.behavior IS NULL THEN 'that collection runs, although the donor paused or skipped it'
                 ELSE format('collection paused (%s%s)',seen.behavior,coalesce(', until '||seen.resumes_at::text,', without an end date')) END,
            leg.sub_id,op.provider_account_id),true);
      END IF;
    END IF;
  ELSIF result='succeeded' AND (hold OR op.request_kind='skip_occurrence') THEN
    UPDATE public.recurring_execution_legs SET pause_seen_at=NULL WHERE tenant_id=p_tenant_id AND id=leg.id;
  END IF;

  IF result='succeeded' THEN
    new_status := 'linked';
    uncertain := false;
    IF op.request_kind='disable_invoice_auto_advance' THEN
      IF (obj=op.req_params->>'invoice_id') IS NOT TRUE THEN
        RAISE EXCEPTION 'wrong invoice' USING ERRCODE='22023';
      END IF;
    ELSIF op.request_kind='create_subscription' THEN
      IF (leg.sub_id IS NULL AND obj=p_res->>'subscriptionId' AND obj ~ '^sub_[A-Za-z0-9]+$'
          AND p_res->>'latestInvoiceId' ~ '^in_[A-Za-z0-9]+$'
          AND (p_res->>'paymentIntentId' IS NULL OR p_res->>'paymentIntentId' ~ '^pi_[A-Za-z0-9]+$')
          AND p_res->>'productId' IS NOT NULL AND (product IS NULL OR product=p_res->>'productId')
          AND p_res->>'customerId' IS NOT NULL AND (cohort.customer_id IS NULL OR cohort.customer_id=p_res->>'customerId')
          AND jsonb_array_length(p_res->'items')>0) IS NOT TRUE THEN
        RAISE EXCEPTION 'invalid recurring subscription' USING ERRCODE='22023';
      END IF;
      UPDATE public.payment_provider_accounts SET recurring_product_id=p_res->>'productId'
       WHERE tenant_id=p_tenant_id AND provider_account_id=op.provider_account_id
         AND livemode=op.livemode AND recurring_product_id IS NULL;
      UPDATE public.recurring_cohorts SET customer_id=p_res->>'customerId',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.cohort_id;
      UPDATE public.recurring_execution_legs SET sub_id=obj,p_status=p_res->>'status',updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=leg.id;
      INSERT INTO public.recurring_item_bindings(tenant_id,leg_id,line_id,item_id,price_id,active_cents,is_current)
      SELECT p_tenant_id,leg.id,l.id,i->>'itemId',i->>'priceId',v.amount_cents,true
        FROM public.recurring_lines l JOIN public.recurring_line_terms v
          ON v.tenant_id=l.tenant_id AND v.line_id=l.id AND v.group_id=l.group_id AND v.version_num=1
        JOIN pg_catalog.jsonb_array_elements(p_res->'items') i ON i->>'lineId'=l.id::text
       WHERE l.tenant_id=p_tenant_id AND l.group_id=op.group_id;
      GET DIAGNOSTICS touched=ROW_COUNT;
      IF touched<>jsonb_array_length(p_res->'items') OR touched<>(
        SELECT count(*) FROM public.recurring_lines WHERE tenant_id=p_tenant_id AND group_id=op.group_id
      ) THEN
        RAISE EXCEPTION 'incomplete item mapping' USING ERRCODE='22023';
      END IF;
      payload := jsonb_build_object('sub_id',obj,'latest_invoice_id',p_res->>'latestInvoiceId','pi_id',p_res->>'paymentIntentId');
    ELSIF (obj=leg.sub_id) IS NOT TRUE THEN
      RAISE EXCEPTION 'wrong subscription' USING ERRCODE='22023';
    ELSIF op.request_kind='cancel_subscription' THEN
      -- The verified reply is stop proof. Older snapshots, including unpaid,
      -- cannot supersede that observation. A webhook may already have won.
      UPDATE public.recurring_execution_legs
         SET p_status='canceled',last_event_at=greatest(last_event_at,ts),updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=leg.id AND p_status IS DISTINCT FROM 'canceled';
      UPDATE public.recurring_groups
         SET commitment_status='cancelled',ended_at=coalesce(ended_at,ts),
             ended_reason=coalesce(ended_reason,CASE cancel_kind
               WHEN 'donor' THEN 'donor_cancelled' WHEN 'staff' THEN 'staff_cancelled' ELSE 'provider_cancelled' END),
             commitment_revision=commitment_revision+1,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.group_id AND commitment_status='stop_pending';
      IF FOUND THEN
        UPDATE public.recurring_occurrences SET status='cancelled',updated_at=ts
         WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND leg_id=leg.id AND status='scheduled';
      END IF;
    ELSIF op.request_kind='update_item_amount' THEN
      rev := coalesce((op.req_params->>'term_rev')::integer,substring(op.idem_key FROM ':rev:([0-9]+):')::integer);
      UPDATE public.recurring_item_bindings b SET active_cents=v.amount_cents,price_id=i->>'priceId',updated_at=ts
        FROM public.recurring_line_terms v, pg_catalog.jsonb_array_elements(p_res->'items') i
       WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
         AND v.tenant_id=b.tenant_id AND v.group_id=op.group_id AND v.line_id=b.line_id AND v.term_rev=rev
         AND b.line_id::text=i->>'lineId' AND b.item_id=i->>'itemId';
      GET DIAGNOSTICS touched=ROW_COUNT;
      IF touched=0 OR touched<>jsonb_array_length(p_res->'items') OR EXISTS (
        SELECT FROM public.recurring_item_bindings b JOIN public.recurring_line_terms v
          ON v.tenant_id=b.tenant_id AND v.line_id=b.line_id
         WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
           AND v.group_id=op.group_id AND v.term_rev=rev AND b.active_cents<>v.amount_cents
      ) THEN
        RAISE EXCEPTION 'wrong recurring revision' USING ERRCODE='22023';
      END IF;
    ELSIF op.request_kind='change_next_date' THEN
      -- The schedule follows the provider, so a refused request changes no date.
      PERFORM private.confirm_recurring_next_date(p_tenant_id,p_op);
    ELSIF op.request_kind='end_lines' THEN
      UPDATE public.recurring_item_bindings b SET is_current=false,updated_at=ts
        FROM pg_catalog.jsonb_array_elements(op.req_params->'remove') x
       WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
         AND b.line_id::text=x->>'line_id' AND b.item_id=x->>'item_id';
      GET DIAGNOSTICS touched=ROW_COUNT;
      IF touched<>jsonb_array_length(op.req_params->'remove')
         OR jsonb_array_length(op.req_params->'items') IS DISTINCT FROM jsonb_array_length(p_res->'items') THEN
        RAISE EXCEPTION 'wrong recurring lines' USING ERRCODE='22023';
      END IF;
      UPDATE public.recurring_lines l SET status='ended',updated_at=ts
        FROM pg_catalog.jsonb_array_elements(op.req_params->'remove') x
       WHERE l.tenant_id=p_tenant_id AND l.group_id=op.group_id AND l.id::text=x->>'line_id';
      UPDATE public.recurring_item_bindings b SET active_cents=(x->>'amount_cents')::bigint,price_id=i->>'priceId',updated_at=ts
        FROM pg_catalog.jsonb_array_elements(op.req_params->'items') x, pg_catalog.jsonb_array_elements(p_res->'items') i
       WHERE b.tenant_id=p_tenant_id AND b.leg_id=leg.id AND b.is_current
         AND b.line_id::text=x->>'line_id' AND i->>'lineId'=x->>'line_id' AND b.item_id=i->>'itemId';
      GET DIAGNOSTICS touched=ROW_COUNT;
      IF touched<>jsonb_array_length(op.req_params->'items') THEN
        RAISE EXCEPTION 'wrong recurring lines' USING ERRCODE='22023';
      END IF;
      IF touched>0 THEN
        PERFORM private.add_recurring_terms(p_tenant_id,op.group_id,NULL,private.recurring_next_date(p_tenant_id,op.cohort_id),
          NULL,NULL,NULL,NULL,NULL,NULL);
      END IF;
      PERFORM private.schedule_recurring_line_end(p_tenant_id,op.cohort_id);
    ELSIF op.request_kind='set_payment_method' THEN
      -- An answer without the new card's details empties the columns, so the
      -- previous card cannot stay beside the new payment method.
      SELECT * INTO card FROM private.recurring_card(p_res->'paymentMethod');
      UPDATE public.recurring_cohorts
         SET default_pm_id=op.req_params->>'pm_id',pm_brand=card.brand,pm_last4=card.last4,
             pm_exp_month=card.exp_month,pm_exp_year=card.exp_year,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.cohort_id
         AND (card.last4 IS NOT NULL OR default_pm_id IS DISTINCT FROM op.req_params->>'pm_id');
    ELSIF hold THEN
      payload := private.recurring_hold_payload(op,p_res#>>'{pauseCollection,behavior}');
    ELSIF op.request_kind='skip_occurrence' THEN
      UPDATE public.recurring_occurrences SET status='skipped',updated_at=ts
       WHERE tenant_id=p_tenant_id AND leg_id=leg.id AND id=(op.req_params->>'occurrence_id')::uuid
         AND status IN ('scheduled','invoiced');
    END IF;
  ELSE
    IF (result IN ('unknown','not_performed','refused') AND p_res->>'errorCode' ~ '^[a-z][a-z0-9_]{0,63}$') IS NOT TRUE THEN
      RAISE EXCEPTION 'invalid recurring result' USING ERRCODE='22023';
    END IF;
    -- The invoice of the date may have answered while this attempt ran.
    IF op.request_kind='skip_occurrence' THEN
      new_status := private.recurring_settle_skip(p_tenant_id,p_op);
      IF new_status IS NOT NULL THEN
        RETURN payload || jsonb_build_object('outcome',new_status,'op_id',p_op,'status',new_status);
      END IF;
    END IF;
    -- A skip is refused only after reading the subscription, so that answer
    -- also settles an earlier attempt whose outcome was unknown.
    uncertain := result='unknown' OR (op.unknown_out AND NOT (op.request_kind IN ('skip_occurrence','change_next_date','end_lines') AND result='refused')
      AND NOT (hold AND (result='refused' OR p_res->>'errorCode' IN ('invoice_draft','invoice_awaited'))));
    IF op.request_kind='check_collection' THEN uncertain := false; END IF;
    IF op.request_kind='end_lines' AND (result='refused' OR cohort.ctrl_state<>'managed' OR op.attempts>=op.max_attempts
         OR ts+interval '2 minutes'>=op.send_deadline) THEN
      RETURN private.postpone_recurring_line_end(p_tenant_id,p_op,p_res->>'errorCode',uncertain);
    END IF;
    IF result='refused' AND NOT uncertain AND op.request_kind='create_subscription' AND leg.sub_id IS NULL THEN
      new_status := 'refused';
      UPDATE public.recurring_groups
         SET commitment_status='not_started',ended_at=ts,commitment_revision=commitment_revision+1,updated_at=ts
       WHERE tenant_id=p_tenant_id AND id=op.group_id AND commitment_status='pending';
      IF FOUND THEN
        UPDATE public.recurring_occurrences SET status='not_started',updated_at=ts
         WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND leg_id=leg.id AND status='scheduled';
      END IF;
    -- Waiting for an invoice is no attempt, and it does not use up the time to send.
    ELSIF hold AND result='not_performed' AND p_res->>'errorCode' IN ('invoice_draft','invoice_awaited') THEN
      new_status := 'retry_wait';
      payload := jsonb_build_object('prior_attempts',coalesce((op.res_payload->>'prior_attempts')::integer,0)+1);
      UPDATE public.recurring_provider_ops SET attempts=attempts-1,sent_at=NULL,send_deadline=NULL
       WHERE tenant_id=p_tenant_id AND id=p_op;
    ELSIF NOT uncertain AND (op.request_kind='check_collection' OR op.req_params ? 'pause_op')
      AND (cohort.ctrl_state<>'managed' OR op.attempts>=op.max_attempts OR ts+interval '2 minutes'>=op.send_deadline) THEN
      new_status := 'refused';
    ELSIF cohort.ctrl_state<>'managed' THEN
      reason := 'binding_disconnected';
    ELSIF result='refused' AND NOT uncertain THEN
      new_status := 'refused';
    ELSIF op.attempts>=op.max_attempts OR ts+interval '2 minutes'>=op.send_deadline THEN
      reason := CASE WHEN uncertain THEN 'outcome_unknown' ELSE 'dead_letter' END;
    ELSE
      new_status := 'retry_wait';
    END IF;
    IF hold AND reason='outcome_unknown' THEN
      SELECT l.pause_behavior AS behavior INTO seen FROM public.recurring_execution_legs l
       WHERE l.tenant_id=p_tenant_id AND l.id=leg.id AND l.pause_seen_at>=date_trunc('second',op.sent_at)
         AND private.recurring_hold_reached(op,l.pause_behavior,l.pause_resumes_at);
      IF FOUND THEN
        reason := NULL;
        new_status := 'linked';
        uncertain := false;
        obj := leg.sub_id;
        payload := private.recurring_hold_payload(op,seen.behavior);
      END IF;
    END IF;
    IF reason IS NOT NULL THEN
      new_status := CASE WHEN reason='dead_letter' THEN reason ELSE 'parked' END;
    END IF;
  END IF;
  UPDATE public.recurring_provider_ops
     SET status=new_status,lease_at=NULL,unknown_out=uncertain,updated_at=ts,
         park_reason=reason,parked_at=CASE WHEN reason IS NOT NULL THEN ts END,
         next_at=CASE WHEN hold AND new_status='linked' THEN ts
           WHEN payload ? 'prior_attempts' THEN ts+interval '5 minutes'
           WHEN new_status='retry_wait' THEN ts+make_interval(secs=>least(3600,30*power(2,least(attempts-1,7)))) ELSE next_at END,
         obj_id=CASE WHEN new_status='linked' THEN obj END,
         res_payload=CASE WHEN hold THEN coalesce(op.res_payload,'{}'::jsonb)||payload
           WHEN op.request_kind IN ('cancel_subscription','end_lines') THEN coalesce(op.res_payload,'{}'::jsonb) ELSE payload END,
         last_error=CASE WHEN new_status<>'linked' THEN p_res->>'errorCode' END
   WHERE tenant_id=p_tenant_id AND id=p_op;
  RETURN payload || jsonb_build_object('outcome',new_status,'op_id',p_op,'status',new_status);
END;
$function$;

CREATE OR REPLACE FUNCTION tenant_guard.close_monthly_follow_up(
  p_tenant uuid, p_item uuid, p_last_seen_at timestamptz, p_outcome text, p_reason text
)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_reason text;
  v_item record;
  v_op record;
  v_seen timestamptz;
  v_now timestamptz;
  v_dismissed boolean;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant, 'contributions.apply_corrections');
  PERFORM tenant_guard.lock_live_assignment(v_ctx, 'contributions.apply_corrections');
  v_reason := pg_catalog.btrim(p_reason);
  v_dismissed := p_outcome = 'dismissed';

  IF p_item IS NULL OR p_last_seen_at IS NULL OR (p_outcome IN ('in_place', 'not_in_place', 'dismissed')) IS NOT TRUE THEN
    RAISE EXCEPTION 'monthly_follow_up_input_invalid' USING ERRCODE = '22023';
  END IF;

  IF (pg_catalog.char_length(v_reason) BETWEEN 3 AND 500) IS NOT TRUE THEN
    RAISE EXCEPTION 'monthly_follow_up_reason_invalid' USING ERRCODE = '22023';
  END IF;

  SELECT a.id, a.task_id, a.dedupe_key, a.issue_type
    INTO v_item
    FROM public.mission_control_attention_items AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = p_item
     AND a.issue_type IN ('recurring_request_unconfirmed',
                          'recurring_reconciliation', 'recurring_retry_fired',
                          'recurring_skip_paid', 'recurring_pause_paid',
                          'recurring_subscription_conflict', 'recurring_resume_blocked',
                          'recurring_collection_changed', 'recurring_pause_overran',
                          'recurring_line_not_ended');

  IF NOT FOUND THEN
    RAISE EXCEPTION 'monthly_follow_up_not_found' USING ERRCODE = 'P0002';
  END IF;

  IF v_item.issue_type = 'recurring_request_unconfirmed' THEN
    PERFORM FROM public.recurring_groups AS g
      WHERE g.tenant_id = v_ctx.tenant_id
        AND g.id = (SELECT x.group_id FROM public.recurring_provider_ops AS x
                     WHERE x.tenant_id = v_ctx.tenant_id
                       AND x.id = pg_catalog.split_part(v_item.dedupe_key, ':', 2)::uuid)
        FOR NO KEY UPDATE;

    SELECT o.id, o.group_id, o.request_kind, o.status
      INTO STRICT v_op
      FROM public.recurring_provider_ops AS o
     WHERE o.tenant_id = v_ctx.tenant_id
       AND o.id = pg_catalog.split_part(v_item.dedupe_key, ':', 2)::uuid
       FOR NO KEY UPDATE;
  ELSIF NOT v_dismissed THEN
    RAISE EXCEPTION 'monthly_follow_up_outcome_invalid' USING ERRCODE = '22023';
  ELSE
    SELECT NULL::uuid AS id, NULL::uuid AS group_id, NULL::text AS request_kind, NULL::text AS status INTO v_op;
    PERFORM FROM public.mission_control_tasks AS t
      WHERE t.tenant_id = v_ctx.tenant_id
        AND t.id = v_item.task_id
        FOR NO KEY UPDATE;
  END IF;

  SELECT a.last_seen_at
    INTO v_seen
    FROM public.mission_control_attention_items AS a
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = p_item
     AND a.status = 'open'
     FOR NO KEY UPDATE;

  IF NOT FOUND THEN
    RETURN pg_catalog.jsonb_build_object(
      'outcome', 'already_closed', 'item_id', v_item.id, 'task_id', v_item.task_id);
  END IF;

  IF v_seen <> p_last_seen_at THEN
    RAISE EXCEPTION 'monthly_follow_up_changed' USING ERRCODE = '40001';
  END IF;

  IF NOT v_dismissed THEN
    IF NOT (v_op.status IN ('parked', 'dead_letter')
            OR (v_op.status = 'refused' AND v_op.request_kind = 'cancel_subscription')) THEN
      RAISE EXCEPTION 'monthly_request_moved' USING ERRCODE = '40001';
    END IF;

    IF NOT p_outcome = ANY (private.monthly_request_answers(v_op.request_kind)) THEN
      RAISE EXCEPTION 'monthly_request_still_collects' USING ERRCODE = '55000';
    END IF;
  END IF;

  v_now := pg_catalog.clock_timestamp();

  UPDATE public.mission_control_attention_items AS a
     SET status = CASE WHEN v_dismissed THEN 'dismissed' ELSE 'resolved' END,
         dismissed_at = CASE WHEN v_dismissed THEN v_now END,
         resolved_at = CASE WHEN v_dismissed THEN NULL ELSE v_now END,
         updated_at = v_now
   WHERE a.tenant_id = v_ctx.tenant_id
     AND a.id = v_item.id;

  UPDATE public.mission_control_tasks AS t
     SET status = CASE WHEN v_dismissed THEN 'dismissed' ELSE 'completed' END,
         dismissed_at = CASE WHEN v_dismissed THEN v_now END,
         dismissed_reason = CASE WHEN v_dismissed THEN v_reason END,
         completed_at = CASE WHEN v_dismissed THEN NULL ELSE v_now END,
         updated_at = v_now
   WHERE t.tenant_id = v_ctx.tenant_id
     AND t.id = v_item.task_id
     AND t.status IN ('open', 'in_progress');

  INSERT INTO public.audit_logs (tenant_id, user_id, action, resource_type, resource_id, details)
  VALUES (v_ctx.tenant_id, v_ctx.actor_id,
    CASE WHEN v_dismissed THEN 'monthly_gift_follow_up_dismissed' ELSE 'monthly_gift_request_settled' END,
    'mission_control_task', v_item.task_id::text,
    pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
      'item_id', v_item.id,
      'issue_type', v_item.issue_type,
      'outcome', p_outcome,
      'reason', v_reason,
      'assignment_id', v_ctx.assignment_id,
      'group_id', v_op.group_id,
      'request_id', v_op.id,
      'request_kind', v_op.request_kind,
      'request_status', v_op.status)));

  RETURN pg_catalog.jsonb_build_object(
    'outcome', CASE WHEN v_dismissed THEN 'dismissed' ELSE 'settled' END,
    'item_id', v_item.id, 'task_id', v_item.task_id);
END;
$$;

CREATE OR REPLACE FUNCTION tenant_guard.crm_task_assignments(p_tenant_id uuid)
RETURNS TABLE (
  task_id uuid,
  attention_id uuid,
  status text,
  due_at timestamptz,
  assigned_to_me boolean,
  is_assigned boolean,
  created_at timestamptz,
  updated_at timestamptz
)
LANGUAGE plpgsql VOLATILE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_ctx tenant_guard.command_context;
  v_caps text[];
  v_caller uuid;
BEGIN
  v_ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.crm.manage');
  v_caps := authz.assignment_capabilities(v_ctx.assignment_id);
  v_caller := private.caller_profile_id();

  RETURN QUERY
    SELECT t.id AS task_id,
           attn.id AS attention_id,
           t.status,
           t.due_at,
           (v_caller IS NOT NULL AND t.assignee_profile_id IS NOT DISTINCT FROM v_caller) AS assigned_to_me,
           (t.assignee_profile_id IS NOT NULL) AS is_assigned,
           t.created_at,
           t.updated_at
      FROM public.mission_control_tasks AS t
      CROSS JOIN LATERAL (
        SELECT a.id
          FROM public.mission_control_attention_items AS a
         WHERE a.tenant_id = t.tenant_id
           AND a.task_id = t.id
           AND a.status = 'open'
           AND a.issue_type <> 'crm_post_failed'
           AND a.issue_type NOT LIKE 'member_care%'
           AND (a.issue_type NOT IN (
                 'payment_event_deferred', 'payment_unmatched',
                 'payment_refund_review', 'payment_dispute',
                 'recurring_request_unconfirmed', 'receipt_answer_missing',
                 'recurring_reconciliation', 'recurring_retry_fired',
                 'recurring_skip_paid', 'recurring_pause_paid',
                 'recurring_subscription_conflict', 'recurring_resume_blocked',
                 'recurring_collection_changed', 'recurring_pause_overran',
                 'recurring_line_not_ended'
                )
                OR 'contributions.apply_corrections' = ANY(v_caps))
           AND (a.issue_type NOT IN ('payment_account_disconnected', 'payment_account_restricted')
                OR 'payments.manage_account' = ANY(v_caps))
         ORDER BY a.last_seen_at DESC, a.id DESC
         LIMIT 1
      ) AS attn
     WHERE t.tenant_id = v_ctx.tenant_id
       AND t.status IN ('open', 'in_progress')
       AND t.source_module NOT LIKE 'member_care%';
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.change_recurring_destination(p_tenant uuid, p_group uuid, p_line uuid, p_fund uuid, p_missionary uuid, p_next date, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.change_recurring_destination(p_tenant, p_group, p_line, p_fund, p_missionary, p_next, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.change_recurring_destination(uuid, uuid, uuid, uuid, uuid, date, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_recurring_destination(uuid, uuid, uuid, uuid, uuid, date, integer, text) TO authenticated;

CREATE FUNCTION public.set_recurring_last_date(p_tenant uuid, p_group uuid, p_line uuid, p_last date, p_next date, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.set_recurring_last_date(p_tenant, p_group, p_line, p_last, p_next, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.set_recurring_last_date(uuid, uuid, uuid, date, date, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.set_recurring_last_date(uuid, uuid, uuid, date, date, integer, text) TO authenticated;

CREATE FUNCTION public.end_recurring_line(p_tenant uuid, p_group uuid, p_line uuid, p_next date, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.end_recurring_line(p_tenant, p_group, p_line, p_next, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.end_recurring_line(uuid, uuid, uuid, date, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.end_recurring_line(uuid, uuid, uuid, date, integer, text) TO authenticated;

CREATE FUNCTION public.change_recurring_next_date(p_tenant uuid, p_group uuid, p_date date, p_next date, p_rev integer, p_key text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.change_recurring_next_date(p_tenant, p_group, p_date, p_next, p_rev, p_key);
END;
$$;
REVOKE ALL ON FUNCTION public.change_recurring_next_date(uuid, uuid, date, date, integer, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.change_recurring_next_date(uuid, uuid, date, date, integer, text) TO authenticated;

CREATE FUNCTION public.preview_recurring_change(p_tenant uuid, p_group uuid, p_action text, p_line uuid, p_fund uuid, p_missionary uuid, p_date date)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.preview_recurring_change(p_tenant, p_group, p_action, p_line, p_fund, p_missionary, p_date);
END;
$$;
REVOKE ALL ON FUNCTION public.preview_recurring_change(uuid, uuid, text, uuid, uuid, uuid, date) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.preview_recurring_change(uuid, uuid, text, uuid, uuid, uuid, date) TO authenticated;

CREATE FUNCTION public.list_recurring_destinations(p_tenant uuid, p_group uuid, p_search text)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  RETURN tenant_guard.list_recurring_destinations(p_tenant, p_group, p_search);
END;
$$;
REVOKE ALL ON FUNCTION public.list_recurring_destinations(uuid, uuid, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.list_recurring_destinations(uuid, uuid, text) TO authenticated;

NOTIFY pgrst, 'reload schema';
COMMIT;
