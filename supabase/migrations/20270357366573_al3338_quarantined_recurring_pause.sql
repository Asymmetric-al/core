-- AL-3338. Distinguish quarantined recurring gift cohorts from disconnected
-- Stripe accounts when a paused monthly gift tries to resume.
--
-- 1. private.look_at_recurring_pause(uuid, uuid) gives quarantined cohorts
--    precedence over disconnected bindings, reporting 'cohort_quarantined'
--    rather than 'account_disconnected' to private.recurring_resume_task and
--    on refused automatic resume operations.
-- 2. private.recurring_resume_task(uuid, uuid, uuid, text) preserves
--    20270357364340's follow-up reopen check. A parked request under
--    quarantine does not prove the subscription is still paused.
-- 3. private.recurring_schedule_facts(uuid, uuid, date) preserves
--    20270357364300's restart and pause facts, adds 'cohort_quarantined' to
--    v_blocked, and reports 'cohort_quarantined' when a paused or voided-resume
--    gift belongs to a quarantined cohort.
-- 4. tenant_guard.claim_recurring_op(uuid, uuid, integer) records
--    last_error = 'cohort_quarantined' instead of 'account_disconnected' when
--    refusing an automatic operation on a quarantined cohort.
--
-- 5. tenant_guard.record_recurring_op_result hides the retained result time
--    from an already-linked reply, just as claim_recurring_op does.
-- Grants: docs/security/function-execute-grants/al-3338-quarantined-pause-resume.md.
-- All five functions keep their signatures, return types, marks, owners and
-- EXECUTE grants.
-- Locks: catalog only. No table is changed, and no row is read or written.
--
-- Recovery. This file runs in one transaction and every statement replaces a
-- function in place, so a second run applies again unchanged. It has committed
-- when this read-only check returns true:
-- Check begins
-- SELECT pg_catalog.pg_get_functiondef('private.look_at_recurring_pause(uuid,uuid)'::regprocedure) LIKE '%cohort_quarantined%'
--   AND pg_catalog.pg_get_functiondef('private.recurring_resume_task(uuid,uuid,uuid,text)'::regprocedure) LIKE '%cohort_quarantined%'
--   AND pg_catalog.pg_get_functiondef('private.recurring_schedule_facts(uuid,uuid,date)'::regprocedure) LIKE '%cohort_quarantined%'
--   AND pg_catalog.pg_get_functiondef('tenant_guard.claim_recurring_op(uuid,uuid,integer)'::regprocedure) LIKE '%cohort_quarantined%'
--   AND pg_catalog.pg_get_functiondef('tenant_guard.record_recurring_op_result(uuid,uuid,integer,jsonb)'::regprocedure) LIKE '%prior_result_at%'
--   AND pg_catalog.has_function_privilege('tenant_guard', 'private.look_at_recurring_pause(uuid,uuid)', 'EXECUTE')
--   AND pg_catalog.has_function_privilege('tenant_guard', 'private.recurring_resume_task(uuid,uuid,uuid,text)', 'EXECUTE')
--   AND pg_catalog.has_function_privilege('tenant_guard', 'private.recurring_schedule_facts(uuid,uuid,date)', 'EXECUTE')
--   AND pg_catalog.has_function_privilege('service_role', 'tenant_guard.claim_recurring_op(uuid,uuid,integer)', 'EXECUTE')
--   AND pg_catalog.has_function_privilege('service_role', 'tenant_guard.record_recurring_op_result(uuid,uuid,integer,jsonb)', 'EXECUTE');
-- Check ends
--
-- Down: run rollback_20270357366573_al3338_quarantined_recurring_pause.sql as
-- the migrating postgres role only while no cohort is quarantined; once
-- quarantined cohorts exist, keep this fix and repair forward so paused
-- quarantined gifts are not reported as disconnected Stripe accounts.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

CREATE OR REPLACE FUNCTION private.look_at_recurring_pause(p_tenant uuid, p_op uuid)
RETURNS text LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  op public.recurring_provider_ops;
  r public.recurring_pause_events;
  back public.recurring_provider_ops;
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_tz text;
  v_today date;
  v_leg uuid;
  v_status text;
  v_block_reason text;
  v_last date;
  v_resume uuid;
  v_refusal text;
  v_next timestamptz := 'infinity';
BEGIN
  SELECT * INTO STRICT op FROM public.recurring_provider_ops AS o WHERE o.tenant_id = p_tenant AND o.id = p_op;
  SELECT g.commitment_status,
         CASE
           WHEN c.ctrl_state = 'quarantined' THEN 'cohort_quarantined'
           WHEN b.status = 'disconnected' OR c.ctrl_state <> 'managed' THEN 'account_disconnected'
         END,
         l.id
    INTO STRICT v_status, v_block_reason, v_leg
    FROM public.recurring_cohorts AS c
    JOIN public.recurring_groups AS g ON g.tenant_id = c.tenant_id AND g.id = c.group_id
    JOIN public.payment_account_bindings AS b ON b.tenant_id = c.tenant_id AND b.id = c.binding_id
    JOIN public.recurring_execution_legs AS l ON l.tenant_id = c.tenant_id AND l.cohort_id = c.id AND l.is_current
   WHERE c.tenant_id = p_tenant AND c.id = op.cohort_id;
  SELECT e.giving_tz, (v_now AT TIME ZONE e.giving_tz)::date INTO STRICT v_tz, v_today
    FROM public.recurring_schedule_epochs AS e
   WHERE e.tenant_id = p_tenant AND e.cohort_id = op.cohort_id ORDER BY e.epoch_num DESC LIMIT 1;
  r := private.recurring_open_pause(p_tenant, op.cohort_id, v_today);

  IF v_status IN ('active', 'past_due')
     AND private.recurring_held_pause(p_tenant, op.cohort_id) IS NOT DISTINCT FROM op.id
     AND (r.id IS NULL OR r.resumes_on IS NOT NULL)
     AND EXISTS (SELECT FROM private.recurring_gift_dates(p_tenant, op.cohort_id,
       GREATEST(v_today, r.resumes_on), GREATEST(v_today, r.resumes_on) + 62) AS d(gift)
       WHERE NOT private.recurring_date_paused(p_tenant, op.cohort_id, d.gift)) THEN
    SELECT * INTO back FROM public.recurring_provider_ops AS o
     WHERE o.tenant_id = p_tenant AND o.cohort_id = op.cohort_id AND o.request_kind = 'resume_collection'
       AND o.cohort_seq > op.cohort_seq AND o.status IN ('queued', 'sending', 'retry_wait', 'parked')
     ORDER BY o.cohort_seq DESC LIMIT 1;
    SELECT pg_catalog.max(d.gift) INTO v_last
      FROM private.recurring_gift_dates(p_tenant, op.cohort_id, v_today + 1, COALESCE(r.resumes_on, v_today)) AS d(gift)
     WHERE private.recurring_date_paused(p_tenant, op.cohort_id, d.gift);
    IF back.id IS NOT NULL THEN
      v_next := v_now + INTERVAL '1 day';
      IF back.status = 'retry_wait' AND NOT back.unknown_out AND back.req_params ? 'pause_op'
         AND v_block_reason IS NOT NULL THEN
        PERFORM private.recurring_resume_task(p_tenant, op.group_id, op.id, v_block_reason);
      ELSIF back.status = 'parked' AND v_block_reason = 'cohort_quarantined'
         AND (back.unknown_out OR NOT back.req_params ? 'pause_op') THEN
        PERFORM private.recurring_resume_task(p_tenant, op.group_id, op.id,
          CASE WHEN back.unknown_out THEN 'quarantined_outcome_unknown' ELSE 'quarantined_donor_resume' END);
      ELSIF back.status = 'parked' AND (v_block_reason IS NOT NULL OR NOT back.unknown_out) THEN
        PERFORM private.recurring_resume_task(p_tenant, op.group_id, op.id, COALESCE(v_block_reason, 'account_disconnected'));
        UPDATE public.recurring_provider_ops AS o
           SET status = 'refused', last_error = COALESCE(v_block_reason, 'account_disconnected'), park_reason = NULL, parked_at = NULL,
               updated_at = v_now
         WHERE o.tenant_id = p_tenant AND o.id = back.id AND NOT o.unknown_out AND o.req_params ? 'pause_op';
      ELSIF back.status = 'parked' THEN
        PERFORM private.recurring_resume_task(p_tenant, op.group_id, op.id, 'outcome_unknown');
        PERFORM private.queue_recurring_check(p_tenant, op.cohort_id, v_now);
      END IF;
    ELSIF v_last IS NOT NULL THEN
      v_next := v_last::timestamp AT TIME ZONE v_tz;
    ELSIF private.recurring_invoice_awaited(p_tenant, op.cohort_id, v_leg, v_now, true) THEN
      v_next := v_now + INTERVAL '1 hour';
    ELSE
      -- One operation is asked again each day, so a card that stays missing
      -- does not leave a row for every day.
      v_next := v_now + INTERVAL '1 day';
      -- A retry keeps its original sequence. Compare refusal times when explaining
      -- a block, but only requeue the automatic operation for this pause.
      SELECT o.id, CASE WHEN o.req_params ? 'pause_op' AND o.last_error IN
                        ('account_disconnected', 'cohort_quarantined', 'subscription_unread', 'stripe_authentication', 'lease_budget_spent', 'provider_unreachable')
                        THEN v_block_reason ELSE o.last_error END
        INTO v_resume, v_refusal FROM public.recurring_provider_ops AS o
       WHERE o.tenant_id = p_tenant AND o.cohort_id = op.cohort_id AND o.request_kind = 'resume_collection'
         AND o.cohort_seq > op.cohort_seq
         AND (o.req_params ->> 'pause_op' = op.id::text OR (v_block_reason IS NOT NULL AND NOT o.req_params ? 'pause_op'))
         AND o.status IN ('refused', 'dead_letter')
       ORDER BY CASE WHEN v_block_reason IS NOT NULL THEN o.updated_at END DESC, o.cohort_seq DESC LIMIT 1;
      IF v_block_reason IS NOT NULL THEN
        PERFORM private.recurring_resume_task(p_tenant, op.group_id, op.id, COALESCE(v_refusal, v_block_reason));
      ELSIF v_resume IS NULL THEN
        PERFORM private.queue_recurring_system_op(p_tenant, op.cohort_id, 'resume_collection',
          pg_catalog.jsonb_build_object('pause_op', op.id), v_now);
      ELSE
        UPDATE public.recurring_provider_ops AS o
           SET status = 'queued', next_at = v_now, sent_at = NULL, send_deadline = NULL, lease_at = NULL,
               park_reason = NULL, parked_at = NULL, attempts = 0, updated_at = v_now,
               idem_key = pg_catalog.format('rec:%s:op:%s:resume_collection:%s', o.group_id, o.cohort_seq, pg_catalog.gen_random_uuid()),
               -- A claim changes updated_at again. Remember when the retained
               -- error was observed so a donor's later refusal still wins.
               res_payload = pg_catalog.jsonb_build_object('prior_result_at', o.updated_at, 'prior_attempts',
                 COALESCE((o.res_payload ->> 'prior_attempts')::integer, 0) + o.attempts)
         WHERE o.tenant_id = p_tenant AND o.id = v_resume;
      END IF;
    END IF;
  END IF;

  UPDATE public.recurring_provider_ops AS o SET next_at = v_next WHERE o.tenant_id = p_tenant AND o.id = op.id;
  RETURN CASE WHEN v_next = 'infinity' THEN 'pause_settled' ELSE 'pause_held' END;
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_resume_task(p_tenant uuid, p_group uuid, p_pause uuid, p_reason text)
RETURNS void LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT private.recurring_group_task(p_tenant, p_group, 'recurring_resume_blocked', p_pause::text,
    CASE WHEN p_reason IN ('quarantined_outcome_unknown', 'quarantined_donor_resume')
         THEN 'Check whether this monthly gift restarted' ELSE 'A paused monthly gift could not start again' END,
    -- An automatic claim can lose control before the worker even reads
    -- the subscription. The result preserves the read error for diagnosis.
    CASE (CASE WHEN p_reason IN ('subscription_unread', 'stripe_authentication', 'lease_budget_spent', 'provider_unreachable') AND EXISTS (
                    SELECT FROM public.recurring_provider_ops AS p
                    JOIN public.recurring_cohorts AS c ON c.tenant_id = p.tenant_id AND c.id = p.cohort_id
                    WHERE p.tenant_id = p_tenant AND p.group_id = p_group AND p.id = p_pause
                      AND c.ctrl_state = 'quarantined')
               THEN 'cohort_quarantined' ELSE p_reason END)
      WHEN 'quarantined_outcome_unknown' THEN pg_catalog.format(
        'Monthly gift %s may still be paused at the payment provider. Core asked to start it again and got no answer. This gift is quarantined. Check the subscription in Stripe.', p_group)
      WHEN 'quarantined_donor_resume' THEN pg_catalog.format(
        'Monthly gift %s is quarantined. Core could not carry out the donor''s restart request. Check the subscription in Stripe to see whether collection resumed.', p_group)
      WHEN 'cohort_quarantined' THEN pg_catalog.format(
        'Monthly gift %s is still paused at the payment provider: this gift is quarantined. Core cannot start it again by itself. Review the gift and check the subscription in Stripe.', p_group)
      WHEN 'account_disconnected' THEN pg_catalog.format(
        'Monthly gift %s is still paused at the payment provider: the Stripe account is not connected. Core cannot start this gift again by itself. Check the subscription in Stripe.', p_group)
      WHEN 'outcome_unknown' THEN pg_catalog.format(
        'Monthly gift %s may still be paused at the payment provider: Core asked to start it again and got no answer. Check the subscription in Stripe. Core asks again once a day.', p_group)
      ELSE pg_catalog.format('Monthly gift %s is still paused at the payment provider: %s Core looks again once a day and when the donor changes the card.',
        p_group, CASE p_reason
          WHEN 'card_missing' THEN 'no card is saved for it. Ask the donor to add a card.'
          WHEN 'card_expired' THEN 'its card has expired. Ask the donor to change the card.'
          WHEN 'collection_changed' THEN 'its collection setting was changed in Stripe. Check the subscription there.'
          ELSE 'the provider did not accept the change. Check the subscription in Stripe.' END) END,
    EXISTS (
      SELECT FROM public.recurring_provider_ops AS o
       WHERE o.tenant_id = p_tenant AND o.group_id = p_group AND o.request_kind = 'resume_collection'
         AND NOT o.req_params ? 'pause_op' AND o.status IN ('refused', 'dead_letter', 'parked')
         AND o.updated_at > (
           SELECT pg_catalog.max(t.dismissed_at)
             FROM public.mission_control_task_links AS l
             JOIN public.mission_control_tasks AS t ON t.tenant_id = l.tenant_id AND t.id = l.task_id
            WHERE l.tenant_id = p_tenant AND l.record_type = 'recurring_group' AND l.record_id = p_group::text
              AND l.relationship = 'recurring_resume_blocked' AND l.metadata ->> 'key' = p_pause::text)));

  -- recurring_group_task refreshes the description but keeps an existing title.
  -- Only replace the original system title on an open task for this pause.
  UPDATE public.mission_control_tasks AS t
     SET title = 'Check whether this monthly gift restarted', updated_at = pg_catalog.clock_timestamp()
    FROM public.mission_control_task_links AS l
   WHERE p_reason IN ('quarantined_outcome_unknown', 'quarantined_donor_resume')
     AND l.tenant_id = p_tenant AND l.record_type = 'recurring_group' AND l.record_id = p_group::text
     AND l.relationship = 'recurring_resume_blocked' AND l.metadata ->> 'key' = p_pause::text
     AND t.tenant_id = l.tenant_id AND t.id = l.task_id AND t.status IN ('open', 'in_progress')
     AND t.issue_type = 'recurring_resume_blocked' AND t.created_by_kind = 'system'
     AND t.title = 'A paused monthly gift could not start again';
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
  v_blocked constant text[] := ARRAY['cohort_quarantined', 'account_disconnected', 'card_missing', 'card_expired', 'stripe_card_error', 'collection_changed', 'collection_not_set', 'subscription_inactive'];
  v_auto boolean;
  v_cohort_reason text;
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
    -- A retry keeps its sequence and its old error while queued. Compare new
    -- outcomes for the same pause, including success (which clears the hold).
    IF o.request_kind = 'resume_collection' AND o.status IN ('refused', 'dead_letter')
       AND NOT o.req_params ? 'pause_op' THEN
      SELECT * INTO o FROM public.recurring_provider_ops AS x
       WHERE x.tenant_id = p_tenant AND x.cohort_id = p_cohort AND x.request_kind = 'resume_collection'
         AND (x.status IN ('refused', 'dead_letter', 'linked', 'retry_wait') OR (x.unknown_out AND x.status <> 'abandoned')
              OR (x.status IN ('queued', 'sending') AND x.last_error IS NOT NULL))
         AND (x.id = o.id OR x.req_params ->> 'pause_op' = (
           SELECT p.id::text FROM public.recurring_provider_ops AS p
            WHERE p.tenant_id = p_tenant AND p.cohort_id = p_cohort
              AND p.request_kind = 'pause_collection' AND p.status = 'linked'
            ORDER BY p.cohort_seq DESC LIMIT 1))
       -- A retry_wait is a fresh result. Queueing and claiming keep the
       -- previous answer. Older records without its time sort last.
       ORDER BY CASE WHEN x.status IN ('queued', 'sending') AND NOT x.unknown_out
                     THEN (x.res_payload ->> 'prior_result_at')::timestamptz
                     ELSE x.updated_at END DESC NULLS LAST, x.cohort_seq DESC LIMIT 1;
    END IF;
    r := private.recurring_open_pause(p_tenant, p_cohort, v_today);
    v_auto := o.req_params ? 'pause_op';
    -- The pause is over, but Core lost control of the cohort before it could end it.
    SELECT CASE
             WHEN c.ctrl_state = 'quarantined' THEN 'cohort_quarantined'
             WHEN b.status = 'disconnected' OR c.ctrl_state <> 'managed' THEN 'account_disconnected'
           END
      INTO v_cohort_reason
      FROM public.recurring_cohorts AS c
      JOIN public.payment_account_bindings AS b ON b.tenant_id = c.tenant_id AND b.id = c.binding_id
     WHERE c.tenant_id = p_tenant AND c.id = p_cohort;
    v_cut_off := v_cohort_reason IS NOT NULL AND r.id IS NULL AND (
      (o.request_kind = 'pause_collection' AND o.status = 'linked') OR
      (o.request_kind = 'resume_collection' AND v_auto AND o.status IN ('queued', 'retry_wait')
       AND NOT o.unknown_out AND (o.status = 'retry_wait' OR o.last_error IS NULL OR o.last_error <> ALL (v_blocked))));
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
      WHEN v_cut_off OR o.status IN ('refused', 'dead_letter') OR (v_auto AND o.last_error = ANY (v_blocked)) THEN 'resume_blocked'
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
        CASE WHEN v_cut_off THEN v_cohort_reason
             WHEN o.status = 'dead_letter' AND v_cohort_reason = 'cohort_quarantined'
                  AND o.last_error IN ('subscription_unread', 'stripe_authentication', 'lease_budget_spent')
                  THEN v_cohort_reason
             WHEN v_state = 'resume_blocked' AND v_auto
                  AND o.last_error IN ('account_disconnected', 'cohort_quarantined', 'subscription_unread', 'stripe_authentication', 'lease_budget_spent', 'provider_unreachable')
                  AND v_cohort_reason IS NOT NULL THEN v_cohort_reason
             WHEN v_invoice IS NULL THEN o.last_error
             WHEN o.request_kind = 'pause_collection' THEN 'pause_date_passed'
             ELSE COALESCE(v_cohort_reason, 'account_disconnected') END END)
      || CASE WHEN v_state = 'changed' THEN pg_catalog.jsonb_build_object(
           'provider_paused', private.recurring_provider_paused(p_tenant, p_cohort)) ELSE '{}'::jsonb END END,
    'can_change', p_next IS NOT NULL AND v_state IS DISTINCT FROM 'changed'
      AND NOT private.recurring_pause_busy(p_tenant, p_cohort));
END;
$$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

CREATE OR REPLACE FUNCTION tenant_guard.claim_recurring_op(p_tenant_id uuid, p_op uuid, p_lease integer)
RETURNS jsonb LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY DEFINER SET search_path = ''
AS $$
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
  skip_passed boolean;
  automatic boolean;
  paused jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF (p_lease BETWEEN 5 AND 900) IS NOT TRUE THEN
    RAISE EXCEPTION 'invalid lease' USING ERRCODE='22023';
  END IF;

  tenant_status := private.share_lock_tenant(p_tenant_id);
  -- A pause can queue a further operation, which locks the group's key. Take
  -- the binding and the group before the cohort, as every command does.
  PERFORM 1 FROM public.recurring_provider_ops o
    JOIN public.payment_account_bindings b ON b.tenant_id=o.tenant_id AND b.id=o.binding_id
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND o.request_kind IN ('pause_collection','resume_collection') FOR SHARE OF b;
  PERFORM 1 FROM public.recurring_provider_ops o
    JOIN public.recurring_groups g ON g.tenant_id=o.tenant_id AND g.id=o.group_id
   WHERE o.tenant_id=p_tenant_id AND o.id=p_op AND o.request_kind IN ('pause_collection','resume_collection') FOR KEY SHARE OF g;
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
     AND NOT (op.request_kind IN ('cancel_subscription','disable_invoice_auto_advance')
              AND tenant_status IN ('active','suspended') AND ctx.binding_status IN ('active','restricted')) THEN
    UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
     WHERE tenant_id=p_tenant_id AND id=p_op;
    RETURN jsonb_build_object('outcome','inactive','op_id',p_op);
  END IF;
  supersedes := op.request_kind='cancel_subscription' AND EXISTS (
    SELECT FROM public.recurring_execution_legs l
     WHERE l.tenant_id=p_tenant_id AND l.cohort_id=op.cohort_id AND l.is_current
       AND l.provider_account_id=op.provider_account_id AND l.livemode=op.livemode AND l.sub_id IS NOT NULL);
  IF op.request_kind<>'disable_invoice_auto_advance' AND EXISTS (
    SELECT FROM public.recurring_provider_ops prior
     WHERE prior.tenant_id=p_tenant_id AND prior.cohort_id=op.cohort_id
       AND prior.id<>op.id AND prior.request_kind<>'disable_invoice_auto_advance'
       -- A check only reads. It neither waits for an earlier change nor holds
       -- back a later one, but only one operation is at the provider at a time.
       AND (prior.status='sending'
         OR (prior.cohort_seq<op.cohort_seq AND op.request_kind<>'check_collection' AND prior.request_kind<>'check_collection'
             AND (prior.status IN ('queued','retry_wait','parked') OR prior.unknown_out) AND NOT supersedes))
  ) THEN
    UPDATE public.recurring_provider_ops SET next_at=ts+interval '5 minutes',updated_at=ts
     WHERE tenant_id=p_tenant_id AND id=p_op;
    RETURN jsonb_build_object('outcome','blocked','op_id',p_op);
  END IF;

  IF supersedes THEN
    UPDATE public.recurring_provider_ops SET status='abandoned',updated_at=ts
     WHERE tenant_id=p_tenant_id AND cohort_id=op.cohort_id AND cohort_seq<op.cohort_seq
       AND request_kind IN ('update_item_amount','set_payment_method','skip_occurrence',
         'pause_collection','resume_collection','check_collection')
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
          SELECT e.anchor_date,e.anchor_day,e.giving_tz,(op.created_at AT TIME ZONE e.giving_tz)::date AS accepted
            FROM public.recurring_schedule_epochs e
           WHERE e.tenant_id=p_tenant_id AND e.cohort_id=op.cohort_id
           ORDER BY e.epoch_num DESC LIMIT 1
        ) s
          JOIN public.recurring_line_terms t ON t.tenant_id=p_tenant_id AND t.group_id=op.group_id AND t.term_rev=rev
         WHERE s.accepted>s.anchor_date AND s.accepted<t.effective_date
           AND s.accepted=least(date_trunc('month',s.accepted::timestamp)::date+(s.anchor_day-1),
                                (date_trunc('month',s.accepted::timestamp)+interval '1 month')::date-1)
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
$$;

-- The result replay shares the claim replay's public response. Keep the
-- rest of the provider result handler unchanged, including attempt counting.
DO $replay$
DECLARE
  target CONSTANT regprocedure := 'tenant_guard.record_recurring_op_result(uuid,uuid,integer,jsonb)'::regprocedure;
  original CONSTANT text := $old$(op.res_payload - 'prior_attempts')$old$;
  replacement CONSTANT text := $new$(op.res_payload - 'prior_attempts' - 'prior_result_at')$new$;
  definition text := pg_catalog.pg_get_functiondef(target);
BEGIN
  IF pg_catalog.strpos(definition, original) = 0
     AND pg_catalog.cardinality(pg_catalog.string_to_array(definition, replacement)) = 2 THEN
    RETURN;
  END IF;
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, original)) <> 2
     OR pg_catalog.strpos(definition, replacement) <> 0 THEN
    RAISE EXCEPTION 'Unexpected definition of %', target;
  END IF;
  EXECUTE pg_catalog.replace(definition, original, replacement);
END
$replay$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';

COMMIT;
