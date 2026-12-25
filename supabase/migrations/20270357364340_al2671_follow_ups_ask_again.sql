-- AL-2671 / FR-189, FR-192: a follow-up about a monthly gift asks again when
-- something new has happened since staff answered it.
--
-- 20270357364050 lets staff dismiss a follow-up. A dismissal held for ever: a
-- stop that somebody sent again later, and that ended unconfirmed again, gave no
-- new sign, although the donor may still be charged. And a second, different
-- change at the payment provider left an open follow-up as it was, so an answer
-- about the first change also closed the second.
--
--   * private.refresh_recurring_request_task(uuid, uuid, boolean), replaced: a
--     dismissed follow-up opens again when a new attempt ends unconfirmed. A
--     request that has ended can end again only after it was sent again, because
--     only then does its status leave parked, dead_letter or refused. So the next
--     change to one of these is the end of a new attempt, also when the account
--     was disconnected before anything was sent. A late report of an earlier
--     attempt is refused (lease_lost) and changes no status. A suppressed
--     follow-up stays suppressed.
--     Only a stop and the end of a pause are ever sent again. Every other request
--     is a new row with its own follow-up.
--   * private.recurring_resume_task(uuid, uuid, uuid, text), replaced: "still
--     paused" opens again after a dismissal when the donor asked for the restart
--     again and that ended without one. Core asks by itself once a day; those
--     requests leave the dismissal alone.
--   * private.recurring_group_task(uuid, uuid, text, text, text, text, boolean),
--     replaced: a report that says something else than the open task rewrites the
--     task and moves the last_seen_at of its follow-up, so an answer to what was
--     read before is refused (40001). The same report again changes nothing.
--   * The guard may write the last_seen_at of a follow-up in its own
--     organization, for the last point.
--
-- Signatures, owners, grants and search paths of the three functions stay. The
-- last block opens each dismissed follow-up whose request ended again after the
-- dismissal and still waits.
--
-- Locks: row locks on the follow-ups that the last block opens, and no table.
--
-- Recovery. This file runs in one transaction. A second run fails at its first
-- check ("Unexpected definition of ...") and changes nothing. The check is true
-- only once this file has committed. Then follow docs/ops/release-job.md, "If the
-- migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.has_column_privilege('tenant_guard', 'public.mission_control_attention_items', 'last_seen_at', 'UPDATE') AS committed;
-- Check ends
-- Version: 20270357364340.
--
-- Grants: docs/security/function-execute-grants/al-2671-follow-ups-ask-again.md.
-- Down: rollback_20270357364340_al2671_follow_ups_ask_again.sql.

BEGIN;

SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $check$
DECLARE
  replaced record;
BEGIN
  FOR replaced IN
    SELECT * FROM (VALUES
      ('private.refresh_recurring_request_task(uuid,uuid,boolean)', 'efe111045d0c245ffe1c1ef751beb5de'),
      ('private.recurring_group_task(uuid,uuid,text,text,text,text,boolean)', '678f4f4756fe440ff8dfaf1c168d06b2'),
      ('private.recurring_resume_task(uuid,uuid,uuid,text)', 'b2619f877cbd5f4f6c2cf621863bc58b')) AS f(name, text)
  LOOP
    IF (SELECT pg_catalog.md5(p.prosrc) FROM pg_catalog.pg_proc AS p
         WHERE p.oid = pg_catalog.to_regprocedure(replaced.name)) IS DISTINCT FROM replaced.text THEN
      RAISE EXCEPTION 'Unexpected definition of %', replaced.name;
    END IF;
  END LOOP;
END
$check$;

CREATE OR REPLACE FUNCTION private.refresh_recurring_request_task(p_tenant uuid, p_op uuid, p_ended boolean)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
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
END $$;

CREATE OR REPLACE FUNCTION private.recurring_group_task(
  p_tenant uuid, p_group uuid, p_issue text, p_key text, p_title text, p_text text, p_again boolean
)
RETURNS void LANGUAGE plpgsql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_task uuid;
  v_text text;
  v_now timestamptz := pg_catalog.clock_timestamp();
BEGIN
  SELECT t.id, t.description INTO v_task, v_text
    FROM public.mission_control_task_links AS l
    JOIN public.mission_control_tasks AS t ON t.tenant_id = l.tenant_id AND t.id = l.task_id
   WHERE l.tenant_id = p_tenant AND l.record_type = 'recurring_group' AND l.record_id = p_group::text
     AND l.relationship = p_issue AND l.metadata ->> 'key' = p_key
     AND t.status IN ('open', 'in_progress')
   ORDER BY t.created_at DESC, t.id LIMIT 1
     FOR NO KEY UPDATE OF t;
  IF FOUND THEN
    IF v_text IS DISTINCT FROM p_text THEN
      UPDATE public.mission_control_tasks AS t
         SET description = p_text, updated_at = v_now
       WHERE t.tenant_id = p_tenant AND t.id = v_task;
      UPDATE public.mission_control_attention_items AS a
         SET last_seen_at = v_now, updated_at = v_now
       WHERE a.tenant_id = p_tenant AND a.dedupe_key = 'task-attention:' || v_task::text AND a.status = 'open';
    END IF;
    RETURN;
  END IF;

  IF NOT p_again AND EXISTS (
    SELECT FROM public.mission_control_task_links AS l
     WHERE l.tenant_id = p_tenant AND l.record_type = 'recurring_group' AND l.record_id = p_group::text
       AND l.relationship = p_issue AND l.metadata ->> 'key' = p_key) THEN
    RETURN;
  END IF;
  INSERT INTO public.mission_control_tasks
    (tenant_id, title, description, status, urgency, source_module, issue_type, created_by_kind)
  VALUES (p_tenant, p_title, p_text, 'open', 'high', 'payments', p_issue, 'system')
  RETURNING id INTO v_task;
  INSERT INTO public.mission_control_task_links
    (tenant_id, task_id, record_type, record_id, relationship, metadata)
  VALUES (p_tenant, v_task, 'recurring_group', p_group::text, p_issue, pg_catalog.jsonb_build_object('key', p_key));
END;
$$;

CREATE OR REPLACE FUNCTION private.recurring_resume_task(p_tenant uuid, p_group uuid, p_pause uuid, p_reason text)
RETURNS void LANGUAGE sql VOLATILE PARALLEL UNSAFE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT private.recurring_group_task(p_tenant, p_group, 'recurring_resume_blocked', p_pause::text,
    'A paused monthly gift could not start again',
    CASE p_reason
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
$$;

GRANT UPDATE (last_seen_at) ON public.mission_control_attention_items TO tenant_guard;

DO $backfill$
DECLARE
  work record;
BEGIN
  FOR work IN
    SELECT o.tenant_id, o.id
      FROM public.mission_control_attention_items AS a
      JOIN public.recurring_provider_ops AS o ON o.tenant_id = a.tenant_id
       AND a.dedupe_key = 'recurring-request:' || o.id::text
     WHERE a.issue_type = 'recurring_request_unconfirmed' AND a.status = 'dismissed'
       AND o.status IN ('parked', 'dead_letter', 'refused')
       AND COALESCE(o.parked_at, o.updated_at) > a.dismissed_at
     ORDER BY o.tenant_id, o.id
  LOOP
    PERFORM private.refresh_recurring_request_task(work.tenant_id, work.id, true);
  END LOOP;
END $backfill$;

COMMIT;
