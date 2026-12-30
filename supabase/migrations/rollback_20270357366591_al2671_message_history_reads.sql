-- Rollback for 20270357366591_al2671_message_history_reads.sql
-- Give the payment functions back their earlier searches, then drop the three helpers and
-- the two small indexes. The answers are the same with or without this migration; only the
-- number of rows read changes. No row changes.
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('private.deferred_payment_task(uuid,uuid,uuid,text)'::regprocedure,
$old$         SELECT 1 FROM private.task_messages(t.tenant_id,t.id) m JOIN public.stripe_connect_events prior
          ON prior.tenant_id=p_tenant_id AND prior.id=m.id
         WHERE prior.event_type LIKE 'charge.dispute.%'))$old$,
$new$         SELECT 1 FROM public.mission_control_task_links prior_link JOIN public.stripe_connect_events prior
          ON prior.tenant_id=prior_link.tenant_id AND prior.id::text=prior_link.record_id
         WHERE prior_link.tenant_id=t.tenant_id AND prior_link.task_id=t.id
          AND prior_link.record_type='stripe_connect_event' AND prior.event_type LIKE 'charge.dispute.%'))$new$),
    ('private.deferred_payment_task(uuid,uuid,uuid,text)'::regprocedure,
$old$       AND (v_intake IS NULL OR t.id=ANY(ARRAY(
         SELECT gift.task_id FROM public.mission_control_task_links gift
          WHERE gift.tenant_id=p_tenant_id
            AND gift.record_type='donation' AND gift.record_id=v_intake::text)))$old$,
$new$       AND (v_intake IS NULL OR EXISTS (
         SELECT 1 FROM public.mission_control_task_links gift
          WHERE gift.tenant_id=t.tenant_id AND gift.task_id=t.id
            AND gift.record_type='donation' AND gift.record_id=v_intake::text))$new$),
    ('private.deferred_payment_task(uuid,uuid,uuid,text)'::regprocedure,
$old$      FROM public.mission_control_tasks t
      CROSS JOIN LATERAL private.task_messages(p_tenant_id,t.id) m
      JOIN public.stripe_connect_events prior ON prior.tenant_id=t.tenant_id AND prior.id=m.id
     WHERE$old$,
$new$      FROM public.mission_control_tasks t
      JOIN public.mission_control_task_links l ON l.tenant_id=t.tenant_id AND l.task_id=t.id AND l.record_type='stripe_connect_event'
      JOIN public.stripe_connect_events prior ON prior.tenant_id=t.tenant_id AND prior.id::text=l.record_id
     WHERE$new$),
    ('private.parked_case_snapshot(uuid,uuid,text,boolean)'::regprocedure,
$old$     AND e.id IN (SELECT m.id FROM private.payment_messages(p_tenant,p_account,p_mode,c.payment_object_id,NULL) m)
     AND e.event_type='payment_intent.canceled' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN$old$,
$new$     AND e.event_type='payment_intent.canceled' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN$new$),
    ('private.parked_case_snapshot(uuid,uuid,text,boolean)'::regprocedure,
$old$     AND e.id IN (SELECT m.id FROM private.payment_messages(p_tenant,p_account,p_mode,c.payment_object_id,NULL) m)
     AND e.event_type='payment_intent.succeeded' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN$old$,
$new$     AND e.event_type='payment_intent.succeeded' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN$new$),
    ('private.parked_item_evidence(uuid,text,uuid)'::regprocedure,
$old$   FROM item i
   CROSS JOIN LATERAL (SELECT i.case_event AS id WHERE i.case_event IS NOT NULL
     UNION ALL SELECT m.id FROM private.payment_messages(p_tenant,i.provider_account_ref,i.livemode,coalesce(i.case_pi,i.cancel_pi,i.bound_pi),
       CASE WHEN i.request_kind='create_payment' THEN p_id END) m WHERE i.case_event IS NULL) told
   JOIN public.stripe_connect_events s ON s.tenant_id=p_tenant AND s.id=told.id AND s.provider_account_id=i.provider_account_ref
$old$,
$new$   FROM item i
   JOIN public.stripe_connect_events s ON s.tenant_id=p_tenant AND s.provider_account_id=i.provider_account_ref
$new$)
  ) AS edits(target, needle, replacement) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$     AND e.livemode=v_mode AND e.event_type='payment_intent.succeeded'
     AND e.id IN (SELECT m.id FROM private.payment_messages(p_tenant_id,v_account,v_mode,intake.stripe_payment_intent_id,p_id) m)
     AND ((e.raw_payload#>>$old$,
$new$     AND e.livemode=v_mode AND e.event_type='payment_intent.succeeded'
     AND ((e.raw_payload#>>$new$),
    ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure,
$old$      AND NOT EXISTS (SELECT 1 FROM private.task_messages(p_tenant_id,task) m JOIN public.stripe_connect_events s
        ON s.tenant_id=p_tenant_id AND s.id=m.id
        WHERE s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);$old$,
$new$      AND NOT EXISTS (SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id WHERE l.tenant_id=p_tenant_id AND l.task_id=task
        AND l.record_type='stripe_connect_event' AND s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);$new$),
    ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure,
$old$       SELECT 1 FROM private.task_messages(p_tenant_id,task) m JOIN public.stripe_connect_events s ON s.tenant_id=p_tenant_id AND s.id=m.id
       WHERE s.event_type NOT LIKE 'charge.dispute.%');$old$,
$new$       SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
       WHERE l.tenant_id=p_tenant_id AND l.task_id=task AND l.record_type='stripe_connect_event' AND s.event_type NOT LIKE 'charge.dispute.%');$new$)
  ) AS edits(target, needle, replacement) LOOP
    body := pg_catalog.pg_get_functiondef(edit.target);
    IF length(body) - length(replace(body, edit.needle, '')) <> length(edit.needle) THEN
      RAISE EXCEPTION 'Unexpected definition of %', edit.target;
    END IF;
    EXECUTE replace(body, edit.needle, edit.replacement);
  END LOOP;
END $patch$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

CREATE OR REPLACE FUNCTION private.payment_awaits_invoice(p_tenant uuid, p_account text, p_mode boolean, p_pi text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.recurring_invoices i
     WHERE i.tenant_id = p_tenant AND i.provider_account_id = p_account AND i.livemode = p_mode AND i.pi_id = p_pi
  ) OR EXISTS (
    SELECT 1 FROM (
      SELECT e.raw_payload #>> '{data,object,payment_details,order_reference}' AS invoice_id
        FROM public.stripe_connect_events e
       WHERE e.tenant_id = p_tenant AND e.provider_account_id = p_account AND e.livemode = p_mode
         AND e.event_type = 'payment_intent.succeeded' AND e.raw_payload #>> '{data,object,id}' = p_pi
      UNION ALL
      SELECT l.invoice_id FROM private.listed_payment_invoices l
        JOIN public.payment_provider_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
       WHERE l.tenant_id = p_tenant AND a.provider_account_id = p_account AND a.livemode = p_mode
         AND l.payment_intent = p_pi
    ) named
    WHERE named.invoice_id ~ '^in_[A-Za-z0-9]+$'
      AND NOT EXISTS (
        SELECT 1 FROM public.stripe_connect_events paid
         WHERE paid.tenant_id = p_tenant AND paid.provider_account_id = p_account AND paid.livemode = p_mode
           AND paid.event_type = 'invoice.paid' AND paid.processing_status = 'processed'
           AND paid.processing_outcome ->> 'outcome' = 'not_recurring'
           AND paid.processing_outcome ->> 'invoice_id' = named.invoice_id
      )
  )
$$;

CREATE OR REPLACE FUNCTION private.payment_of_monthly_customer(p_tenant uuid, p_account text, p_mode boolean, p_pi text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.stripe_connect_events e
      JOIN public.recurring_cohorts k ON k.tenant_id = e.tenant_id AND k.provider_account_id = e.provider_account_id
       AND k.livemode = e.livemode AND k.customer_id = e.raw_payload #>> '{data,object,customer}'
     WHERE e.tenant_id = p_tenant AND e.provider_account_id = p_account AND e.livemode = p_mode
       AND e.event_type = 'payment_intent.succeeded' AND e.raw_payload #>> '{data,object,id}' = p_pi
       AND (e.raw_payload #>> '{data,object,payment_details,order_reference}' ~ '^in_[A-Za-z0-9]+$') IS NOT TRUE
  ) AND NOT EXISTS (
    SELECT 1 FROM private.listed_payment_invoices l
      JOIN public.payment_provider_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
     WHERE l.tenant_id = p_tenant AND a.provider_account_id = p_account AND a.livemode = p_mode
       AND l.payment_intent = p_pi AND l.invoice_id IS NOT NULL
  )
$$;

DROP INDEX public.mission_control_task_links_by_record;
DROP INDEX public.recurring_cohorts_customer_idx;
DROP FUNCTION private.task_messages(uuid, uuid);
DROP FUNCTION private.invoice_was_not_recurring(uuid, text, boolean, text);
DROP FUNCTION private.payment_messages(uuid, text, boolean, text, uuid);
COMMIT;
