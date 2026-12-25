-- AL-813, third part. A donor starts a stopped monthly gift again.
--
-- 1. A restart is a new monthly gift that begin_recurring_gift begins, as every
--    other. The request names the stopped gift in its contact, where the start
--    day and the shown terms already are, so no signature changes. The new gift
--    keeps it in recurring_groups.pred_group_id, which nothing wrote before. A
--    trigger refuses any later change of that link.
-- 2. private.recurring_restart_state says whether a gift can be started again:
--    only once the provider reports every subscription of it as over and no
--    operation can leave something that collects. The donor's page, the
--    checkout's suggestion and the command all ask it. The command asks under
--    the locks of the binding, the gift and its cohort, in the order every
--    recurring command takes them, so a stop, or an answer that is being
--    recorded, is seen first.
--    Every gift that hangs together with it through pred_group_id is its
--    family, and a stopped one there that is not over holds back all of them.
--    The walk needs no guard against a circle: the link is written once, when a
--    gift begins, and names an older gift.
-- 3. A second gift for a destination to which a gift of the family runs, or for
--    which its first payment is not known yet, needs the donor's word (Phase 25
--    RC17): the request names the gifts the donor was shown. They are no part of
--    the request's digest, so a repeated request still finds the gift it began.
--    A gift whose first payment is known to have failed does not count. The
--    command locks the first gift of the family, so two restarts from different
--    gifts of it wait for each other.
-- 4. public.recurring_restart_terms (service_role, for the checkout) returns
--    the suggestion: each destination with its amount as it was in force when
--    the gift stopped, or none where an amount change of before has no answer.
--    A destination that takes no gift has no ID there. A gift that is not the
--    login's own, is only matched by email or does not exist gives one and the
--    same refusal.
-- 5. The donor's and the staff's lists name the gift directly before and the
--    gifts directly after. Staff see the link only when they may see the giver
--    of both.
-- 6. private.recurring_schedule_facts: a pause that the donor shortened says
--    while its new end is not confirmed, and a skip under a pause without an
--    answer is uncertain, no longer confirmed.
--
-- Each replaced function is built from the newest text before it, and the first
-- block refuses to run on another one.
--
-- The replaced functions keep their signatures, owners, marks and grants, and
-- the lists only gain keys. No row is rewritten. CREATE TRIGGER holds
-- recurring_groups against writers for a moment, not while it reads rows. The
-- index for the way from a gift to its successors is
-- 20270357364210_al813_restarted_gifts_index.sql.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...", P0001) and changes nothing. This file
-- has committed when the read-only check below is true.
-- Check begins
-- SELECT has_function_privilege('service_role', 'public.recurring_restart_terms(uuid,jsonb)', 'EXECUTE')
--   AND NOT has_function_privilege('authenticated', 'public.recurring_restart_terms(uuid,jsonb)', 'EXECUTE')
--   AND has_function_privilege('tenant_guard', 'private.lock_restarted_gift(uuid,uuid,jsonb,jsonb)', 'EXECUTE');
-- Check ends
-- Expected: true.
--
-- Down: roll back the application first, then run
-- rollback_20270357364200_al813_restart_monthly_gift.sql. The links stay: they are facts.

BEGIN;
SET LOCAL lock_timeout = '5s';

DO $check$
DECLARE
  v_expected record;
BEGIN
  FOR v_expected IN
    SELECT *
      FROM (VALUES
        ('tenant_guard.begin_recurring_gift(uuid,text,text,text,jsonb,bigint,text,boolean,text,jsonb,jsonb,uuid,text)', '5fe7991efa26b1e31b2ff72cda7e8fc7'),
        ('tenant_guard.staff_recurring_commitments(uuid,uuid,text,integer)', '3a73ca12540e9992563c8cbbfea0bc52'),
        ('private.recurring_donor_page(uuid,uuid,integer,uuid,boolean)', '4e7a0e14be457f6b6ae4484d8eae4f72'),
        ('private.recurring_schedule_facts(uuid,uuid,date)', 'df204fdb759e3790e4c04d1dd49a19ae')
      ) AS e(signature, digest)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc)
          FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(v_expected.signature)) IS DISTINCT FROM v_expected.digest THEN
      RAISE EXCEPTION 'Unexpected definition of %', v_expected.signature;
    END IF;
  END LOOP;
END
$check$;

CREATE TRIGGER recurring_groups_pred_sealed
  BEFORE UPDATE ON public.recurring_groups
  FOR EACH ROW WHEN (NEW.pred_group_id IS DISTINCT FROM OLD.pred_group_id)
  EXECUTE FUNCTION private.refuse_posted_fact_mutation();
ALTER TABLE public.recurring_groups ENABLE ALWAYS TRIGGER recurring_groups_pred_sealed;

-- Whether the login's own giving record gave this gift. A gift that is only
-- matched by email is not proven to be.
CREATE FUNCTION private.recurring_gift_is_own(p_tenant uuid, p_user_id uuid, p_group uuid)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT FROM public.recurring_groups AS g
      JOIN public.donors AS d ON d.tenant_id = g.tenant_id AND d.id = g.donor_id
      JOIN public.account_links AS a ON a.tenant_id = d.tenant_id AND a.party_id = d.party_id
     WHERE g.tenant_id = p_tenant AND g.id = p_group AND a.user_id = p_user_id AND NOT g.needs_proof);
$$;

-- One gift by itself. ready: the provider reports every subscription of it as
-- over, and no operation can leave something that collects (Phase 25 RC17).
-- unresolved: Core calls the gift stopped, but one of the two is not known. The
-- operations named below only change or read one subscription by its ID, and the
-- provider refuses such a change of one that is over, so in no state can they
-- bring it back. Any other kind counts until it has an answer, a cancellation
-- too. One that was never sent, because the account was lost, does not. Null for
-- a gift that never started.
CREATE FUNCTION private.recurring_gift_restart_state(p_tenant uuid, p_group uuid)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE
      WHEN g.commitment_status IN ('active', 'past_due') THEN 'running'
      WHEN g.commitment_status = 'stop_pending' THEN 'stopping'
      WHEN g.commitment_status = 'cancelled' THEN CASE WHEN EXISTS (
          SELECT FROM public.recurring_cohorts AS c
            LEFT JOIN public.recurring_execution_legs AS l ON l.tenant_id = c.tenant_id AND l.cohort_id = c.id AND l.sub_id IS NOT NULL
           WHERE c.tenant_id = g.tenant_id AND c.group_id = g.id
             AND (c.ctrl_state = 'quarantined'
                  OR (l.id IS NOT NULL AND (l.p_status IN ('canceled', 'incomplete_expired')) IS NOT TRUE)))
        OR EXISTS (
          SELECT FROM public.recurring_cohorts AS c
            JOIN public.recurring_provider_ops AS o ON o.tenant_id = c.tenant_id AND o.cohort_id = c.id
           WHERE c.tenant_id = g.tenant_id AND c.group_id = g.id
             AND (o.unknown_out OR o.status IN ('queued', 'sending', 'retry_wait'))
             AND o.request_kind NOT IN ('update_item_amount', 'set_payment_method',
               'skip_occurrence', 'pause_collection', 'resume_collection', 'check_collection'))
        THEN 'unresolved' ELSE 'ready' END END
    FROM public.recurring_groups AS g
   WHERE g.tenant_id = p_tenant AND g.id = p_group;
$$;

-- The first gift of a family: the one that follows no other.
CREATE FUNCTION private.recurring_restart_root(p_tenant uuid, p_group uuid)
RETURNS uuid LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH RECURSIVE before AS (
    SELECT g.id, g.pred_group_id
      FROM public.recurring_groups AS g
     WHERE g.tenant_id = p_tenant AND g.id = p_group
    UNION ALL
    SELECT b.id, b.pred_group_id
      FROM before AS g
      JOIN public.recurring_groups AS b ON b.tenant_id = p_tenant AND b.id = g.pred_group_id
  )
  SELECT g.id FROM before AS g WHERE g.pred_group_id IS NULL;
$$;

-- Every other gift that hangs together with this one, in whatever state, so
-- that a failed start in between does not end the walk.
CREATE FUNCTION private.recurring_restart_family(p_tenant uuid, p_group uuid)
RETURNS TABLE (group_id uuid)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  WITH RECURSIVE family AS (
    SELECT private.recurring_restart_root(p_tenant, p_group) AS id
    UNION ALL
    SELECT n.id
      FROM family AS f
      JOIN public.recurring_groups AS n ON n.tenant_id = p_tenant AND n.pred_group_id = f.id
  )
  SELECT f.id FROM family AS f WHERE f.id <> p_group;
$$;

-- Whether a gift can be started again. The lists, the checkout's suggestion and
-- the command ask this one. A stopped gift of the family that is not over could
-- still collect beside the new gift, so it holds this one back too.
CREATE FUNCTION private.recurring_restart_state(p_tenant uuid, p_group uuid)
RETURNS text LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT CASE WHEN own.state = 'ready' AND EXISTS (
             SELECT FROM private.recurring_restart_family(p_tenant, p_group) AS f
              WHERE private.recurring_gift_restart_state(p_tenant, f.group_id) = 'unresolved')
           THEN 'unresolved' ELSE own.state END
    FROM (SELECT private.recurring_gift_restart_state(p_tenant, p_group) AS state) AS own;
$$;

CREATE FUNCTION private.recurring_stopped_on(p_tenant uuid, p_group uuid)
RETURNS date LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT (COALESCE(g.ended_at, g.cancel_at) AT TIME ZONE e.giving_tz)::date
    FROM public.recurring_groups AS g
    JOIN public.recurring_cohorts AS c ON c.tenant_id = g.tenant_id AND c.group_id = g.id
    JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
   WHERE g.tenant_id = p_tenant AND g.id = p_group
   ORDER BY c.created_at DESC, c.id DESC, e.epoch_num DESC
   LIMIT 1;
$$;

-- These gifts, without one whose start failed. unconfirmed: no first payment is
-- known yet. The two counts are asked per gift; as EXISTS the planner may answer
-- them for all gifts at once, by reading the whole table.
CREATE FUNCTION private.recurring_begun_gifts(p_tenant uuid, p_groups uuid[])
RETURNS TABLE (group_id uuid, pred_group_id uuid, donor_id uuid, is_anonymous boolean, started_on date, state text, targets uuid[])
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT s.id, s.pred_group_id, s.donor_id, s.is_anonymous,
         (SELECT pg_catalog.min(e.anchor_date)
            FROM public.recurring_cohorts AS c
            JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
           WHERE c.tenant_id = s.tenant_id AND c.group_id = s.id AND e.epoch_num = 1),
         CASE WHEN s.commitment_status = 'cancelled' THEN 'stopped'
              WHEN s.commitment_status <> 'pending' OR (
                SELECT pg_catalog.count(*) FROM public.recurring_invoices AS i
                 WHERE i.tenant_id = s.tenant_id AND i.group_id = s.id AND i.paid_cents > 0) > 0 THEN 'running'
              ELSE 'unconfirmed' END,
         ARRAY(SELECT COALESCE(l.fund_id, l.missionary_id)
                 FROM public.recurring_lines AS l
                WHERE l.tenant_id = s.tenant_id AND l.group_id = s.id AND NOT l.is_fee_cover
                ORDER BY l.line_num)
    FROM public.recurring_groups AS s
   WHERE s.tenant_id = p_tenant AND s.id = ANY (p_groups)
     AND NOT s.needs_proof AND s.commitment_status <> 'not_started'
     AND NOT (s.commitment_status = 'pending' AND (
       SELECT pg_catalog.count(*) FROM public.recurring_cohorts AS c
         JOIN public.recurring_provider_ops AS o ON o.tenant_id = c.tenant_id AND o.cohort_id = c.id
        WHERE c.tenant_id = s.tenant_id AND c.group_id = s.id AND o.request_kind = 'create_subscription'
          AND o.status IN ('refused', 'dead_letter', 'abandoned') AND NOT o.unknown_out) > 0)
   ORDER BY s.created_at, s.id;
$$;

-- The gift before and the gifts after, for a reader who sees p_donor's gifts.
-- p_anonymous: the reader also sees who gave an anonymous one.
CREATE FUNCTION private.recurring_restart_history(p_tenant uuid, p_group uuid, p_donor uuid, p_anonymous boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT pg_catalog.jsonb_build_object(
    'restart_of', (
      SELECT pg_catalog.jsonb_build_object('group_id', b.id, 'stopped_on', private.recurring_stopped_on(p_tenant, b.id))
        FROM public.recurring_groups AS g
        JOIN public.recurring_groups AS b ON b.tenant_id = g.tenant_id AND b.id = g.pred_group_id
       WHERE g.tenant_id = p_tenant AND g.id = p_group
         AND b.donor_id = p_donor AND NOT b.needs_proof AND (p_anonymous OR NOT b.is_anonymous)),
    'restarted_as', (
      SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
               'group_id', s.group_id, 'started_on', s.started_on, 'state', s.state)), '[]'::jsonb)
        FROM private.recurring_begun_gifts(p_tenant, ARRAY(
               SELECT n.id FROM public.recurring_groups AS n
                WHERE n.tenant_id = p_tenant AND n.pred_group_id = p_group)) AS s
       WHERE p_donor IS NOT NULL
         -- The giver is recorded with the first payment.
         AND (s.donor_id = p_donor OR (s.donor_id IS NULL AND s.state <> 'stopped'))
         AND (p_anonymous OR NOT s.is_anonymous)));
$$;

-- The destinations of a stopped gift with the amounts in force when it
-- stopped. An amount change that starts after the stop never took effect,
-- unless a gift was still taken after it. One that was to be in force before
-- and has no answer leaves the amount of its destination unknown: null.
CREATE FUNCTION private.recurring_restart_lines(p_tenant uuid, p_group uuid)
RETURNS TABLE (line_num integer, fund_id uuid, missionary_id uuid, amount_cents bigint)
LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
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
  ), known AS (
    SELECT DISTINCT ON (l.line_num) l.id, l.line_num, t.fund_id, t.missionary_id, t.amount_cents
      FROM revision AS r
      JOIN public.recurring_lines AS l ON l.tenant_id = p_tenant AND l.group_id = p_group AND NOT l.is_fee_cover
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
$$;

-- Lock the stopped gift that a new one names, and prove once more that it is
-- the login's own, that its stop is proven, and that the donor knows of every
-- gift of this family that already runs, or may, for the same destination. The
-- first gift of the family is locked before it, and the family is read after.
CREATE FUNCTION private.lock_restarted_gift(p_tenant uuid, p_user_id uuid, p_restart jsonb, p_lines jsonb)
RETURNS uuid LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_group uuid;
  v_root uuid;
  v_state text;
BEGIN
  IF p_restart ->> 'group_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN
    v_group := (p_restart ->> 'group_id')::uuid;
  END IF;
  IF private.recurring_gift_is_own(p_tenant, p_user_id, v_group) THEN
    v_root := private.recurring_restart_root(p_tenant, v_group);
    PERFORM b.id FROM public.payment_account_bindings AS b
     WHERE b.tenant_id = p_tenant
       AND b.id IN (SELECT g.binding_id FROM public.recurring_groups AS g
                     WHERE g.tenant_id = p_tenant AND g.id IN (v_root, v_group))
     ORDER BY b.id
       FOR SHARE OF b;
    PERFORM g.id FROM public.recurring_groups AS g
     WHERE g.tenant_id = p_tenant AND g.id = v_root
       FOR NO KEY UPDATE OF g;
    PERFORM g.id FROM public.recurring_groups AS g
     WHERE g.tenant_id = p_tenant AND g.id = v_group
       FOR NO KEY UPDATE OF g;
    PERFORM c.id FROM public.recurring_cohorts AS c
     WHERE c.tenant_id = p_tenant AND c.group_id = v_group
     ORDER BY c.id
       FOR NO KEY UPDATE OF c;
    IF private.recurring_gift_is_own(p_tenant, p_user_id, v_group) THEN
      v_state := private.recurring_restart_state(p_tenant, v_group);
    END IF;
  END IF;
  IF v_state IS NULL THEN
    RAISE EXCEPTION 'restart_unavailable' USING ERRCODE = 'P0002';
  END IF;
  IF v_state <> 'ready' THEN
    RAISE EXCEPTION 'restart_not_ready' USING ERRCODE = '55000';
  END IF;
  IF EXISTS (
    SELECT FROM private.recurring_begun_gifts(p_tenant, ARRAY(
             SELECT f.group_id FROM private.recurring_restart_family(p_tenant, v_group) AS f)) AS s
     WHERE s.state IN ('running', 'unconfirmed')
       AND NOT COALESCE(p_restart -> 'known' ? s.group_id::text, false)
       AND EXISTS (
         SELECT FROM pg_catalog.jsonb_array_elements(p_lines) AS l
          WHERE COALESCE(l.value ->> 'fund_id', l.value ->> 'missionary_id')::uuid = ANY (s.targets))) THEN
    RAISE EXCEPTION 'restart_exists' USING ERRCODE = '55000';
  END IF;
  RETURN v_group;
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_schedule_facts(p_tenant uuid, p_cohort uuid, p_next date)
RETURNS jsonb LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  o public.recurring_provider_ops;
  r public.recurring_pause_events;
  v_today date;
  v_tz text;
  v_invoice text;
  v_state text;
  v_next date := p_next;
  v_blocked constant text[] := ARRAY['account_disconnected', 'card_missing', 'card_expired', 'collection_changed', 'subscription_inactive'];
  v_auto boolean;
  v_cut_off boolean;
  v_facts jsonb;
BEGIN
  IF p_next IS NOT NULL THEN
    SELECT (pg_catalog.now() AT TIME ZONE e.giving_tz)::date, e.giving_tz INTO STRICT v_today, v_tz
      FROM public.recurring_schedule_epochs AS e
     WHERE e.tenant_id = p_tenant AND e.cohort_id = p_cohort ORDER BY e.epoch_num DESC LIMIT 1;
    SELECT * INTO o FROM public.recurring_provider_ops AS x
     WHERE x.tenant_id = p_tenant AND x.cohort_id = p_cohort AND x.status <> 'abandoned'
       AND x.request_kind IN ('pause_collection', 'resume_collection')
     ORDER BY x.cohort_seq DESC LIMIT 1;
    r := private.recurring_open_pause(p_tenant, p_cohort, v_today);
    v_auto := o.req_params ? 'pause_op';
    -- The pause is over, but Core lost the account before it could end it.
    v_cut_off := o.request_kind = 'pause_collection' AND o.status = 'linked' AND r.id IS NULL AND EXISTS (
      SELECT FROM public.recurring_cohorts AS c
        JOIN public.payment_account_bindings AS b ON b.tenant_id = c.tenant_id AND b.id = c.binding_id
       WHERE c.tenant_id = p_tenant AND c.id = p_cohort AND (b.status = 'disconnected' OR c.ctrl_state <> 'managed'));
    -- A parked change that was never sent did not happen. The first gift date
    -- after it says what happened instead.
    IF o.status = 'parked' AND NOT o.unknown_out THEN
      SELECT i.invoice_status INTO v_invoice
        FROM public.recurring_invoices AS i
       WHERE i.tenant_id = p_tenant AND i.group_id = o.group_id AND i.reason = 'subscription_cycle'
         AND i.invoice_status NOT IN ('draft', 'open')
         AND (i.period_start AT TIME ZONE v_tz)::date >= COALESCE((o.req_params ->> 'first_date')::date,
               (o.req_params #>> '{change,ends_on}')::date)
       ORDER BY i.period_start, i.created_at, i.id
       LIMIT 1;
    END IF;
    v_state := CASE
      WHEN private.recurring_hold_changed(p_tenant, p_cohort) OR EXISTS (
        SELECT FROM public.recurring_execution_legs AS l
         WHERE l.tenant_id = p_tenant AND l.cohort_id = p_cohort AND l.is_current AND l.p_status = 'paused') THEN 'changed'
      WHEN v_invoice IS NOT NULL THEN CASE
        WHEN o.request_kind = 'resume_collection' THEN CASE WHEN v_invoice = 'void' THEN 'resume_blocked' END
        WHEN v_invoice <> 'void' AND (o.req_params ->> 'first_date')::date >= v_today - 14 THEN 'failed' END
      WHEN o.unknown_out OR o.status = 'parked' THEN
        CASE o.request_kind WHEN 'pause_collection' THEN 'uncertain' ELSE 'resume_uncertain' END
      WHEN o.request_kind = 'pause_collection' THEN CASE
        WHEN o.status IN ('queued', 'sending', 'retry_wait') THEN 'requested'
        WHEN r.id IS NOT NULL THEN 'paused'
        WHEN v_cut_off THEN 'resume_blocked'
        WHEN o.status = 'linked' THEN 'resume_requested'
        WHEN o.updated_at > pg_catalog.now() - INTERVAL '14 days' THEN 'failed' END
      WHEN o.status = 'linked' OR o.id IS NULL OR r.created_at > o.updated_at THEN CASE WHEN r.id IS NOT NULL THEN 'paused' END
      WHEN o.status IN ('refused', 'dead_letter') OR (v_auto AND o.last_error = ANY (v_blocked)) THEN 'resume_blocked'
      WHEN r.id IS NOT NULL THEN 'paused'
      ELSE 'resume_requested' END;
    IF v_state = 'changed' OR (v_state IN ('paused', 'resume_blocked') AND r.resumes_on IS NULL) THEN
      v_next := NULL;
    ELSIF v_state IS NOT NULL AND v_state NOT IN ('requested', 'uncertain', 'failed') THEN
      SELECT pg_catalog.min(d.gift) INTO v_next
        FROM private.recurring_gift_dates(p_tenant, p_cohort, GREATEST(v_today + 1, r.resumes_on),
          GREATEST(v_today + 1, r.resumes_on) + 62) AS d(gift)
       WHERE NOT private.recurring_date_paused(p_tenant, p_cohort, d.gift);
    END IF;
  END IF;

  v_facts := private.recurring_skip_facts(p_tenant, p_cohort, v_next);
  -- Setting a pause first lifts the skip that stands at the provider. While
  -- that pause has no answer, the skip is not certain either.
  IF o.request_kind = 'pause_collection' AND o.unknown_out AND v_facts #>> '{skip,state}' = 'confirmed' THEN
    v_facts := pg_catalog.jsonb_set(v_facts, '{skip,state}', '"uncertain"');
  END IF;

  RETURN v_facts
    || CASE WHEN v_state IN ('uncertain', 'resume_uncertain')
            THEN '{"next_date": null, "following_date": null}'::jsonb ELSE '{}'::jsonb END
    || pg_catalog.jsonb_build_object(
    'pause', CASE WHEN v_state IS NOT NULL THEN pg_catalog.jsonb_build_object(
      'state', v_state,
      -- The donor shortened the pause, and the provider has not confirmed its
      -- end yet. One that Core ends by itself needs no word.
      'confirming', COALESCE(v_state = 'paused' AND o.request_kind = 'resume_collection' AND NOT v_auto
        AND o.status IN ('queued', 'sending', 'retry_wait'), false),
      'starts_on', r.starts_on,
      'resumes_on', r.resumes_on,
      'first_date', CASE WHEN v_state IN ('requested', 'uncertain', 'failed') THEN o.req_params -> 'first_date' END,
      'reason', CASE WHEN v_state = 'failed' OR v_state = 'resume_blocked' THEN
        CASE WHEN v_cut_off THEN 'account_disconnected'
             WHEN v_invoice IS NULL THEN o.last_error
             WHEN o.request_kind = 'pause_collection' THEN 'pause_date_passed' ELSE 'account_disconnected' END END)
      || CASE WHEN v_state = 'changed' THEN pg_catalog.jsonb_build_object(
           'provider_paused', private.recurring_provider_paused(p_tenant, p_cohort)) ELSE '{}'::jsonb END END,
    'can_change', p_next IS NOT NULL AND v_state IS DISTINCT FROM 'changed'
      AND NOT private.recurring_pause_busy(p_tenant, p_cohort));
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_donor_page(p_tenant uuid, p_donor uuid, p_limit integer, p_after uuid, p_after_current boolean)
RETURNS jsonb LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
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
    'currency',g.currency,'cover_fees',g.cover_fees,'amount_cents',lines.total,'lines',lines.items,
    'giving_tz',e.giving_tz,'anchor_date',e.anchor_date,
    'next_date',skips.facts->'next_date','following_date',skips.facts->'following_date',
    'skip',skips.facts->'skip','skipped_dates',skips.facts->'skipped_dates','paused_dates',skips.facts->'paused_dates',
    'pause',skips.facts->'pause',
    'can_pause',b.status='active' AND NOT c.livemode AND c.ctrl_state='managed' AND g.commitment_status IN ('active','past_due')
      AND (skips.facts->'can_change')::boolean AND private.share_lock_tenant(p_tenant)='active',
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
    SELECT giving_tz,anchor_date,anchor_day,final_date FROM public.recurring_schedule_epochs
    WHERE tenant_id=p_tenant AND cohort_id=c.id ORDER BY epoch_num DESC LIMIT 1
  ) e ON true
  CROSS JOIN LATERAL (
    SELECT private.recurring_schedule_facts(p_tenant,c.id,
      CASE WHEN g.commitment_status IN ('active','past_due') THEN private.recurring_next_date(e.giving_tz,e.anchor_day,e.final_date) END) AS facts
  ) skips
  CROSS JOIN LATERAL (SELECT private.recurring_restart_history(p_tenant,g.id,p_donor,true) AS history) links
  JOIN LATERAL (
    SELECT sum(t.amount_cents) AS total,jsonb_agg(jsonb_build_object(
      'line_id',l.id,'amount_cents',t.amount_cents,'is_fee_cover',l.is_fee_cover,
      'label',CASE WHEN l.is_fee_cover THEN 'Processing fees'
                   WHEN f.missionary_id IS NOT NULL THEN coalesce((
                     SELECT nullif(private.worker_public_name_in_tenant(p_tenant,m.id),'')
                     FROM public.missionaries m
                     JOIN public.parties party ON (party.tenant_id,party.id)=(m.tenant_id,m.party_id)
                     WHERE m.tenant_id=p_tenant AND m.id=f.missionary_id AND NOT party.do_not_publish),'Missionary support')
                   WHEN l.fund_id IS NOT NULL THEN coalesce(f.name,'Fund')
                   ELSE coalesce(private.worker_public_name_in_tenant(p_tenant,l.missionary_id),'Missionary support') END
    ) ORDER BY l.line_num) AS items
    FROM public.recurring_lines l
    LEFT JOIN public.funds f ON f.tenant_id=p_tenant AND f.id=l.fund_id
    JOIN LATERAL (
      SELECT coalesce(i.active_cents,v.amount_cents) AS amount_cents
      FROM public.recurring_line_terms v
      LEFT JOIN public.recurring_execution_legs x ON x.tenant_id=v.tenant_id AND x.cohort_id=c.id AND x.is_current
      LEFT JOIN public.recurring_item_bindings i ON i.tenant_id=v.tenant_id AND i.leg_id=x.id AND i.line_id=v.line_id AND i.is_current
      WHERE v.tenant_id=p_tenant AND v.group_id=g.id AND v.line_id=l.id AND v.by_kind='intake'
      ORDER BY v.version_num DESC LIMIT 1
    ) t ON true
    WHERE l.tenant_id=p_tenant AND l.group_id=g.id
  ) lines ON lines.total IS NOT NULL) r;
$$;

REVOKE ALL ON FUNCTION private.recurring_gift_is_own(uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_gift_restart_state(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_restart_root(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_restart_family(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_restart_state(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_stopped_on(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_begun_gifts(uuid, uuid[]) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_restart_history(uuid, uuid, uuid, boolean) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.recurring_restart_lines(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
REVOKE ALL ON FUNCTION private.lock_restarted_gift(uuid, uuid, jsonb, jsonb) FROM PUBLIC, anon, authenticated, service_role, tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_gift_is_own(uuid, uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_gift_restart_state(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_restart_root(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_restart_family(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_restart_state(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_stopped_on(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_begun_gifts(uuid, uuid[]) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_restart_history(uuid, uuid, uuid, boolean) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.recurring_restart_lines(uuid, uuid) TO tenant_guard;
GRANT EXECUTE ON FUNCTION private.lock_restarted_gift(uuid, uuid, jsonb, jsonb) TO tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.begin_recurring_gift(p_tenant_id uuid, p_host text, p_surface text, p_key text, p_lines jsonb, p_fee bigint, p_pm text, p_anon boolean, p_source text, p_contact jsonb, p_actor jsonb, p_site_id uuid, p_cadence text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_host text;
  v_site uuid;
  v_user uuid;
  v_email text;
  v_key text;
  v_digest text;
  v_existing record;
  v_line jsonb;
  v_entity uuid;
  v_target_entity uuid;
  v_binding record;
  v_fee_fund uuid;
  v_code text;
  v_source uuid;
  v_group uuid;
  v_cohort uuid;
  v_leg uuid;
  v_epoch uuid;
  v_op uuid;
  v_total bigint;
  v_anchor date;
  v_params jsonb;
  v_customer text;
  v_items jsonb;
  v_pred uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_host := lower(regexp_replace(p_host COLLATE "C", '\.?(:[0-9]+)?$', ''));
  v_user := (p_actor->>'user_id')::uuid;
  v_email := lower(btrim(p_contact->>'email'));
  v_code := lower(btrim(p_source));
  v_group := gen_random_uuid();
  v_cohort := gen_random_uuid();
  v_leg := gen_random_uuid();
  v_epoch := gen_random_uuid();
  v_op := gen_random_uuid();
  v_total := p_fee;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'read_committed_required' USING ERRCODE='25001';
  END IF;
  IF private.share_lock_tenant(p_tenant_id) IS DISTINCT FROM 'active' THEN
    RAISE EXCEPTION 'organization_inactive' USING ERRCODE='55000';
  END IF;
  IF p_surface = 'website' AND p_actor IS NULL AND p_site_id IS NULL THEN
    PERFORM 1 FROM private.share_lock_site_domain(p_tenant_id,v_host) d
     WHERE d.state='active' AND 'website'=ANY(d.surfaces);
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
    END IF;
    SELECT s.id INTO v_site FROM public.site_domains d
      JOIN public.sites s ON s.tenant_id=d.tenant_id AND s.id=d.site_id
     WHERE d.tenant_id=p_tenant_id AND d.host=v_host AND s.status='active' FOR SHARE OF s;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
    END IF;
  ELSIF p_surface='donor_account' AND v_user IS NOT NULL THEN
    IF private.lock_donor_assignment(p_tenant_id,v_user) IS NOT TRUE
       OR NOT EXISTS (
         SELECT FROM public.account_links al
          WHERE al.tenant_id=p_tenant_id AND al.user_id=v_user AND al.party_id IS NOT NULL
       )
       OR private.own_giving_record(p_tenant_id,v_user,p_actor) IS NOT TRUE
       OR v_email IS DISTINCT FROM lower(btrim(p_actor->>'email')) THEN
      RAISE EXCEPTION 'donor_assignment_required' USING ERRCODE='42501';
    END IF;
    IF p_site_id IS NOT NULL THEN
      SELECT s.id INTO v_site FROM public.sites s WHERE s.tenant_id=p_tenant_id
       AND s.id=p_site_id AND s.status='active' FOR SHARE;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'source_site_not_admitted' USING ERRCODE='22023';
      END IF;
    END IF;
  ELSE
    RAISE EXCEPTION 'host_not_admitted' USING ERRCODE='42501';
  END IF;

  IF (length(p_key) BETWEEN 1 AND 200 AND p_key !~ '[[:cntrl:]]'
      AND (v_user IS NOT NULL OR p_key NOT LIKE 'login:%')) IS NOT TRUE THEN
    RAISE EXCEPTION 'client_key_invalid' USING ERRCODE='22023';
  END IF;
  v_key := encode(sha256(convert_to(coalesce('login:'||v_user::text||':','')||p_key,'UTF8')),'hex');
  v_digest := encode(sha256(convert_to(jsonb_build_array(v_host,p_surface,v_site,p_lines,p_fee,
    p_pm,p_anon,v_code,p_contact - 'shown_terms' #- '{restart,known}',p_actor,p_cadence)::text,'UTF8')),'hex');
  PERFORM pg_advisory_xact_lock(hashtextextended('monthly:'||p_tenant_id::text||':'||v_key,0));

  SELECT g.id,g.req_digest,g.commitment_status,g.provider_account_id,g.currency,c.id AS cohort_id,
         c.ctrl_state,l.sub_id,e.giving_tz,e.anchor_date,o.expected_cents,op.id AS op_id,
         -- Collection can precede allocation. Only the invoice returned by
         -- this checkout's create operation can confirm its first payment.
         EXISTS (
           SELECT FROM public.recurring_invoices i
           JOIN public.recurring_invoice_effects fx
             ON fx.tenant_id=i.tenant_id AND fx.inv_row_id=i.id
            AND (fx.provider_account_id,fx.livemode,fx.invoice_id)=(i.provider_account_id,i.livemode,i.invoice_id)
            AND fx.effect_kind='paid' AND fx.amount_cents=i.paid_cents
           WHERE i.tenant_id=g.tenant_id AND i.group_id=g.id AND i.leg_id=l.id
             AND i.provider_account_id=g.provider_account_id AND i.livemode=g.livemode
             AND op.request_kind='create_subscription' AND i.invoice_id=op.res_payload->>'latest_invoice_id'
             AND i.due_cents>0 AND i.paid_cents>0 AND i.pi_id IS NOT NULL
         ) AS first_invoice_paid,
         (op.request_kind='create_subscription' AND op.status='refused' AND NOT op.unknown_out
          AND g.commitment_status='not_started' AND o.status='not_started' AND l.sub_id IS NULL) AS creation_refused,
         op.res_payload->>'latest_invoice_id' AS invoice
    INTO v_existing
    FROM public.recurring_groups g
    JOIN public.recurring_cohorts c ON c.tenant_id=g.tenant_id AND c.group_id=g.id
    JOIN public.recurring_schedule_epochs e ON e.tenant_id=g.tenant_id AND e.cohort_id=c.id AND e.epoch_num=1
    JOIN public.recurring_execution_legs l ON l.tenant_id=g.tenant_id AND l.cohort_id=c.id AND l.leg_index=1 AND l.binding_epoch=1
    JOIN public.recurring_occurrences o ON o.tenant_id=g.tenant_id AND o.leg_id=l.id AND o.occ_num=1
    JOIN public.recurring_provider_ops op ON op.tenant_id=g.tenant_id AND op.cohort_id=c.id AND op.cohort_seq=1
   WHERE g.tenant_id=p_tenant_id AND g.key_digest=v_key;
  IF FOUND THEN
    IF v_existing.req_digest <> v_digest THEN
      RAISE EXCEPTION 'idempotency_key_reused' USING ERRCODE='23505';
    END IF;
    IF v_existing.ctrl_state <> 'managed'
       AND NOT (v_existing.ctrl_state='control_lost' AND v_existing.creation_refused) THEN
      RAISE EXCEPTION 'binding_unavailable' USING ERRCODE='55000';
    END IF;
    RETURN jsonb_build_object('outcome','replayed','group_id',v_existing.id,'cohort_id',v_existing.cohort_id,
      'op_id',v_existing.op_id,'amount_cents',v_existing.expected_cents,'currency',v_existing.currency,
      'giving_tz',v_existing.giving_tz,'anchor_date',v_existing.anchor_date,'provider_account_id',v_existing.provider_account_id,
      'sub_id',v_existing.sub_id,'latest_invoice_id',v_existing.invoice,'status',v_existing.commitment_status,
      'first_invoice_paid',v_existing.first_invoice_paid);
  END IF;

  IF (p_pm='card' AND p_cadence='monthly' AND p_anon IS NOT NULL
      AND jsonb_typeof(p_lines)='array' AND jsonb_array_length(p_lines) BETWEEN 1 AND 20
      AND jsonb_array_length(p_lines)+(p_fee>0)::int<=20 AND p_fee BETWEEN 0 AND 99999999) IS NOT TRUE THEN
    RAISE EXCEPTION 'lines_invalid' USING ERRCODE='22023';
  END IF;
  IF (v_email ~ '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$'
      AND length(v_email)<=254 AND length(coalesce(p_contact->>'first_name',''))<=200
      AND length(coalesce(p_contact->>'last_name',''))<=200) IS NOT TRUE THEN
    RAISE EXCEPTION 'contact_required' USING ERRCODE='22023';
  END IF;
  IF p_contact ? 'restart' THEN
    v_pred := private.lock_restarted_gift(p_tenant_id,v_user,p_contact->'restart',p_lines);
  END IF;
  -- Match the close command's shortcut lock order without reordering stored lines.
  FOR v_line IN
    SELECT value FROM pg_catalog.jsonb_array_elements(p_lines)
    ORDER BY (value->>'fund_id')::uuid
  LOOP
    IF (jsonb_typeof(v_line->'amount')='number' AND v_line->>'amount' ~ '^[1-9][0-9]{0,7}$'
        AND (v_line ? 'fund_id') <> (v_line ? 'missionary_id')) IS NOT TRUE THEN
      RAISE EXCEPTION 'lines_invalid' USING ERRCODE='22023';
    END IF;
    -- The lock comes first, so that a close that was under way is seen.
    PERFORM f.id FROM public.funds f
     WHERE f.tenant_id=p_tenant_id AND f.id=(v_line->>'fund_id')::uuid FOR SHARE;
    SELECT t.legal_entity_id INTO v_target_entity
      FROM private.new_gift_target(p_tenant_id,(v_line->>'fund_id')::uuid,(v_line->>'missionary_id')::uuid) t
     WHERE t.standing='open';
    IF v_target_entity IS NULL THEN
      RAISE EXCEPTION 'target_not_found' USING ERRCODE='22023';
    END IF;
    IF v_entity <> v_target_entity THEN
      RAISE EXCEPTION 'lines_span_entities' USING ERRCODE='22023';
    END IF;
    v_entity := v_target_entity;
    v_total := v_total+(v_line->>'amount')::bigint;
  END LOOP;
  IF v_total NOT BETWEEN 50 AND 99999999 OR p_fee*100>(v_total-p_fee)*5+10000 THEN
    RAISE EXCEPTION 'amount_out_of_range' USING ERRCODE='22023';
  END IF;
  SELECT b.id,b.provider_account_ref AS account INTO v_binding FROM public.payment_account_bindings b
    JOIN public.legal_entities e ON e.tenant_id=b.tenant_id AND e.id=b.legal_entity_id
   WHERE b.tenant_id=p_tenant_id AND b.legal_entity_id=v_entity AND NOT b.livemode
     AND b.status='active' AND e.currency='usd' FOR SHARE OF b;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'binding_unavailable' USING ERRCODE='55000';
  END IF;
  IF private.shown_terms_changed(p_tenant_id,p_lines,p_contact->'shown_terms') THEN
    RAISE EXCEPTION 'terms_changed' USING ERRCODE='22023',
      DETAIL=private.checkout_terms_for(p_tenant_id,p_lines)::text;
  END IF;
  IF p_fee>0 THEN
    SELECT f.id INTO STRICT v_fee_fund FROM public.funds f WHERE f.tenant_id=p_tenant_id
      AND f.legal_entity_id=v_entity AND f.is_reserved_fee_cover;
    p_lines := p_lines || jsonb_build_object('fund_id',v_fee_fund,'amount',p_fee);
  END IF;
  IF v_code ~ '^[a-z0-9][a-z0-9_-]{0,63}$' THEN
    SELECT id INTO v_source FROM public.giving_source_codes WHERE tenant_id=p_tenant_id AND code=v_code AND is_active;
  ELSE
    v_code := NULL;
  END IF;

  v_anchor := (clock_timestamp() AT TIME ZONE 'UTC')::date;
  IF p_contact->>'anchor_date' IS DISTINCT FROM to_char(v_anchor,'YYYY-MM-DD') THEN
    RAISE EXCEPTION 'schedule_changed' USING ERRCODE='22023', DETAIL=to_char(v_anchor,'YYYY-MM-DD');
  END IF;

  INSERT INTO public.recurring_groups
    (tenant_id,id,legal_entity_id,binding_id,provider_account_id,livemode,currency,cadence,
     cover_fees,pm_class,is_anonymous,site_id,surface,source_code_id,unlisted_code,
     key_digest,req_digest,needs_proof,commitment_status,commitment_revision,pred_group_id)
  VALUES (p_tenant_id,v_group,v_entity,v_binding.id,v_binding.account,false,'usd','monthly',
          p_fee>0,'card',p_anon,v_site,p_surface,v_source,CASE WHEN v_source IS NULL THEN v_code END,
          v_key,v_digest,false,'pending',1,v_pred);
  INSERT INTO public.recurring_intake_contacts
    (tenant_id,group_id,email,first_name,last_name,address,actor_user_id,actor_email,email_confirmed)
  VALUES (p_tenant_id,v_group,v_email,nullif(btrim(p_contact->>'first_name'),''),
          nullif(btrim(p_contact->>'last_name'),''),nullif(p_contact->'address','null'::jsonb),
          v_user,p_actor->>'email',coalesce((p_actor->>'email_confirmed')::boolean,false));

  WITH "added" AS (
    INSERT INTO public.recurring_lines
      (tenant_id,group_id,legal_entity_id,line_num,fund_id,missionary_id,is_fee_cover,status)
    SELECT p_tenant_id,v_group,v_entity,n,(l->>'fund_id')::uuid,(l->>'missionary_id')::uuid,
           p_fee>0 AND n=jsonb_array_length(p_lines),'active'
      FROM pg_catalog.jsonb_array_elements(p_lines) WITH ORDINALITY AS lines(l,n)
    RETURNING *
  ), "terms" AS (
    INSERT INTO public.recurring_line_terms
      (tenant_id,group_id,line_id,term_rev,version_num,fund_id,missionary_id,is_fee_cover,
       amount_cents,effective_date,by_kind,by_user_id,purpose_snapshot)
    SELECT tenant_id,group_id,id,1,1,fund_id,missionary_id,is_fee_cover,
           (p_lines->(line_num-1)->>'amount')::bigint,v_anchor,'intake',v_user,
           pg_catalog.jsonb_build_object('shown_digest',p_contact->'shown_terms'->>fund_id::text) FROM "added"
    RETURNING line_id,amount_cents
  )
  SELECT jsonb_agg(jsonb_build_object('line_id',t.line_id,'amount_cents',t.amount_cents) ORDER BY a.line_num)
    INTO v_items FROM "terms" t JOIN "added" a ON a.id=t.line_id;

  IF v_user IS NOT NULL THEN
    SELECT pc.customer_id INTO v_customer FROM public.account_links al
      JOIN public.donors d ON d.tenant_id=al.tenant_id AND d.party_id=al.party_id
      JOIN public.donor_provider_customers pc ON pc.tenant_id=d.tenant_id AND pc.donor_id=d.id
     WHERE al.tenant_id=p_tenant_id AND al.user_id=v_user AND pc.binding_id=v_binding.id
       AND pc.provider_account_id=v_binding.account AND NOT pc.livemode;
  END IF;
  INSERT INTO public.recurring_cohorts
    (tenant_id,id,group_id,binding_id,provider_account_id,livemode,customer_id,ctrl_state,cohort_rev)
  VALUES (p_tenant_id,v_cohort,v_group,v_binding.id,v_binding.account,false,v_customer,'managed',1);
  INSERT INTO public.recurring_schedule_epochs
    (tenant_id,id,cohort_id,epoch_num,cadence,giving_tz,anchor_date,anchor_day,effective_date)
  VALUES (p_tenant_id,v_epoch,v_cohort,1,'monthly','UTC',v_anchor,extract(day FROM v_anchor),v_anchor);
  INSERT INTO public.recurring_execution_legs
    (tenant_id,id,cohort_id,leg_index,binding_epoch,provider_account_id,livemode,is_current)
  VALUES (p_tenant_id,v_leg,v_cohort,1,1,v_binding.account,false,true);
  INSERT INTO public.recurring_occurrences
    (tenant_id,cohort_id,leg_id,epoch_id,term_rev,occ_num,scheduled_date,expected_cents,status)
  VALUES (p_tenant_id,v_cohort,v_leg,v_epoch,1,1,v_anchor,v_total,'scheduled');

  v_params := jsonb_build_object('group_id',v_group,'currency','usd',
    'customer_id',v_customer,'items',v_items,'anchor_date',v_anchor);
  INSERT INTO public.recurring_provider_ops
    (tenant_id,id,group_id,cohort_id,cohort_seq,binding_id,provider_account_id,livemode,request_kind,
     idem_key,req_params,req_digest,status,attempts,max_attempts,next_at,unknown_out)
  VALUES (p_tenant_id,v_op,v_group,v_cohort,1,v_binding.id,v_binding.account,false,'create_subscription',
          'rec:'||v_group::text||':create_subscription',v_params,
          encode(sha256(convert_to(v_params::text,'UTF8')),'hex'),'queued',0,5,now(),false);
  RETURN jsonb_build_object('outcome','created','group_id',v_group,'cohort_id',v_cohort,
    'op_id',v_op,'amount_cents',v_total,'currency','usd','giving_tz','UTC','anchor_date',v_anchor,
    'provider_account_id',v_binding.account,'sub_id',NULL,'latest_invoice_id',NULL,'status','pending','first_invoice_paid',false);
END;

$function$;

CREATE OR REPLACE FUNCTION tenant_guard.staff_recurring_commitments(p_tenant uuid, p_donor uuid DEFAULT NULL, p_status text DEFAULT NULL, p_limit integer DEFAULT 50)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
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
    SELECT DISTINCT ON (e.cohort_id) e.cohort_id, e.giving_tz, e.anchor_date, e.anchor_day, e.final_date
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
             'currency', k.currency
           ) ORDER BY k.created_at, k.id) AS items
      FROM public.recurring_invoice_cases AS k
      JOIN public.recurring_invoices AS i ON i.tenant_id = k.tenant_id AND i.id = k.inv_row_id
      JOIN "picked" AS p ON p.id = i.group_id
      LEFT JOIN public.stripe_connect_events AS e ON e.tenant_id = k.tenant_id AND e.id = k.event_id
     WHERE k.tenant_id = v_ctx.tenant_id
       AND k.resolved_at IS NULL
     GROUP BY i.group_id
  ), "skips" AS (
    SELECT c.group_id,
           private.recurring_schedule_facts(v_ctx.tenant_id, c.id,
             CASE WHEN p.commitment_status IN ('active', 'past_due')
                  THEN private.recurring_next_date(e.giving_tz, e.anchor_day, e.final_date) END) AS facts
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
           'anchor_date', e.anchor_date,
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
$$;

-- What the checkout suggests for a gift that is started again. The answer
-- comes from the old gift's own records on every reading.
CREATE FUNCTION tenant_guard.recurring_restart_terms(p_tenant_id uuid, p_group uuid, p_actor jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  v_user uuid;
  v_state text;
  v_destinations jsonb;
  v_open uuid[];
  v_answer jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  v_user := (p_actor ->> 'user_id')::uuid;
  IF private.share_lock_tenant(p_tenant_id) = 'active'
     AND private.lock_donor_assignment(p_tenant_id, v_user)
     AND private.recurring_gift_is_own(p_tenant_id, v_user, p_group) THEN
    v_state := private.recurring_restart_state(p_tenant_id, p_group);
  END IF;
  IF v_state IS NULL THEN
    RAISE EXCEPTION 'restart_unavailable' USING ERRCODE = 'P0002';
  END IF;
  IF v_state <> 'ready' THEN
    RETURN pg_catalog.jsonb_build_object('group_id', p_group, 'state', v_state);
  END IF;

  -- Whether a destination is open, and its name, come from the function that
  -- the checkout itself asks. Of one that takes no gift only the amount is said.
  SELECT pg_catalog.jsonb_agg(CASE WHEN c.connected_account_id IS NULL
             THEN pg_catalog.jsonb_build_object('amount_cents', d.amount_cents, 'open', false)
             ELSE d.target || pg_catalog.jsonb_build_object(
               'amount_cents', d.amount_cents, 'open', true, 'label', c.recipient_name) END ORDER BY d.line_num),
         pg_catalog.array_agg(d.id) FILTER (WHERE c.connected_account_id IS NOT NULL)
    INTO v_destinations, v_open
    FROM (SELECT l.line_num, l.amount_cents, COALESCE(l.fund_id, l.missionary_id) AS id,
                 CASE WHEN l.fund_id IS NOT NULL THEN pg_catalog.jsonb_build_object('fund_id', l.fund_id)
                      ELSE pg_catalog.jsonb_build_object('missionary_id', l.missionary_id) END AS target
            FROM private.recurring_restart_lines(p_tenant_id, p_group) AS l) AS d
    LEFT JOIN private.giving_config_for(p_tenant_id, pg_catalog.jsonb_build_array(d.target), NULL, NULL, NULL) AS c ON true;

  SELECT pg_catalog.jsonb_build_object(
      'group_id', g.id,
      'state', v_state,
      'stopped_on', private.recurring_stopped_on(p_tenant_id, g.id),
      'currency', g.currency,
      'cover_fees', g.cover_fees,
      'was_anonymous', g.is_anonymous,
      'had_final_date', EXISTS (
        SELECT FROM public.recurring_cohorts AS c
          JOIN public.recurring_schedule_epochs AS e ON e.tenant_id = c.tenant_id AND e.cohort_id = c.id
         WHERE c.tenant_id = p_tenant_id AND c.group_id = g.id AND e.final_date IS NOT NULL
           AND NOT EXISTS (
             SELECT FROM public.recurring_schedule_epochs AS n
              WHERE n.tenant_id = e.tenant_id AND n.cohort_id = e.cohort_id AND n.epoch_num > e.epoch_num)),
      'destinations', v_destinations,
      -- The gifts that the command asks about.
      'restarted_as', (
        SELECT COALESCE(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
                 'group_id', s.group_id, 'started_from', s.pred_group_id, 'started_on', s.started_on, 'state', s.state,
                 'targets', ARRAY(SELECT x.id FROM pg_catalog.unnest(s.targets) AS x(id) WHERE x.id = ANY (v_open)))), '[]'::jsonb)
          FROM private.recurring_begun_gifts(p_tenant_id, ARRAY(
                 SELECT f.group_id FROM private.recurring_restart_family(p_tenant_id, g.id) AS f)) AS s
         WHERE s.state IN ('running', 'unconfirmed')))
    INTO v_answer
    FROM public.recurring_groups AS g
   WHERE g.tenant_id = p_tenant_id AND g.id = p_group;

  RETURN v_answer;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.recurring_restart_terms(uuid, uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.recurring_restart_terms(uuid, uuid, jsonb) TO service_role;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE FUNCTION public.recurring_restart_terms(p_group uuid, p_actor jsonb)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT g.tenant_id INTO v_tenant FROM public.recurring_groups AS g WHERE g.id = p_group;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'restart_unavailable' USING ERRCODE = 'P0002';
  END IF;
  RETURN tenant_guard.recurring_restart_terms(v_tenant, p_group, p_actor);
END;
$$;
REVOKE ALL ON FUNCTION public.recurring_restart_terms(uuid, jsonb) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION public.recurring_restart_terms(uuid, jsonb) TO service_role;

NOTIFY pgrst, 'reload schema';
COMMIT;
