-- LOCK-REVIEWED: issue=AL-2671 The DO blocks replace functions whose text reads public.stripe_connect_events when they are called. The blocks themselves read the catalog and lock no table.
-- AL-2671 (FR-222, plan 9.2). One gift, refund or dispute no longer reads every message
-- the payment provider ever sent about the organization's account.
--
-- The payment functions run as tenant_guard, under row security. There PostgreSQL takes a
-- condition into an index search only when its operator is leakproof. Equality on uuid, text
-- and boolean is; the JSON operators and a uuid cast to text are not. So a search by an id
-- inside raw_payload, and a join of a task link (text) with its message (uuid), read the
-- whole table, some of them while the row of the payment account was locked.
--
-- private.payment_messages and private.invoice_was_not_recurring ask the indexes as the
-- table's owner, only for the entered organization. The first returns ids and nothing else,
-- the second yes or no. The callers still read the messages under row security, with every
-- condition they had. private.task_messages runs with the caller's rights and turns the
-- links of one task into message ids, one at a time, so that the join is uuid to uuid.
-- Every answer stays the same; only the way to the rows changes.
--
-- The two indexes here are on tables that grow with monthly gifts and with tasks, not with
-- messages; writes to these two wait until this file has committed. Four on larger tables
-- are built before it without blocking (20270357366587 to 20270357366590), each in a file
-- of its own. Without any of them everything still works, only slower. The two here are
-- hash indexes: they keep a short code of an id, so an id of any length can still be
-- stored. A B-tree entry may not be longer than 2,704 bytes.
-- No row changes. The running release calls the same functions with the same arguments.
-- Recovery. This file runs in one transaction. A second run fails at its first CREATE,
-- private.payment_messages (42723). This file has committed when this read-only check is true:
-- Check begins
-- SELECT pg_catalog.to_regprocedure('private.payment_messages(uuid,text,boolean,text,uuid)') IS NOT NULL AS committed;
-- Check ends
-- Then follow docs/ops/release-job.md, "If the migration committed but its
-- ledger row is missing", with this check and version 20270357366591.
-- Down: rollback_20270357366591_al2671_message_history_reads.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

-- The stored messages about one payment: those that carry its id and, for a payment that
-- Core asked for, those that name the request.
CREATE FUNCTION private.payment_messages(p_tenant uuid, p_account text, p_mode boolean, p_payment text, p_operation uuid)
RETURNS TABLE (id uuid) LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER ROWS 5 SET search_path = '' AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
  SELECT e.id FROM public.stripe_connect_events e
   WHERE e.tenant_id = p_tenant AND e.provider_account_id = p_account AND e.livemode = p_mode
     AND e.event_type IN ('payment_intent.succeeded', 'payment_intent.canceled')
     AND e.raw_payload #>> '{data,object,id}' = p_payment
  UNION
  SELECT e.id FROM public.stripe_connect_events e
   WHERE e.tenant_id = p_tenant AND e.provider_account_id = p_account AND e.livemode = p_mode
     AND e.event_type IN ('payment_intent.succeeded', 'payment_intent.canceled')
     AND e.raw_payload #>> '{data,object,metadata,asym_operation}' = p_operation::text;
END $$;
REVOKE ALL ON FUNCTION private.payment_messages(uuid, text, boolean, text, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.payment_messages(uuid, text, boolean, text, uuid) TO tenant_guard;

-- Whether the invoice reducer has answered that this paid invoice is no Core monthly gift.
CREATE FUNCTION private.invoice_was_not_recurring(p_tenant uuid, p_account text, p_mode boolean, p_invoice text)
RETURNS boolean LANGUAGE plpgsql STABLE PARALLEL UNSAFE SECURITY DEFINER SET search_path = '' AS $$
BEGIN
  IF (pg_catalog.current_setting('app.current_tenant_id', true) = p_tenant::text) IS NOT TRUE THEN
    RAISE EXCEPTION 'tenant_guard: tenant mismatch' USING ERRCODE = '42501';
  END IF;
  RETURN EXISTS (
    SELECT 1 FROM public.stripe_connect_events paid
     WHERE paid.tenant_id = p_tenant AND paid.provider_account_id = p_account AND paid.livemode = p_mode
       AND paid.event_type = 'invoice.paid' AND paid.processing_status = 'processed'
       AND paid.processing_outcome ->> 'outcome' = 'not_recurring'
       AND paid.processing_outcome ->> 'invoice_id' = p_invoice
  );
END $$;
REVOKE ALL ON FUNCTION private.invoice_was_not_recurring(uuid, text, boolean, text) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.invoice_was_not_recurring(uuid, text, boolean, text) TO tenant_guard;

-- The messages one task is about. A link's record_id is free text. Only an id written the
-- way Core writes it names a message, as when the text was compared with the message's id.
CREATE FUNCTION private.task_messages(p_tenant uuid, p_task uuid)
RETURNS TABLE (id uuid) LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER ROWS 5 SET search_path = '' AS $$
  SELECT l.record_id::uuid FROM public.mission_control_task_links l
   WHERE l.tenant_id = p_tenant AND l.task_id = p_task AND l.record_type = 'stripe_connect_event'
     AND l.record_id ~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$'
$$;
REVOKE ALL ON FUNCTION private.task_messages(uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.task_messages(uuid, uuid) TO tenant_guard;

CREATE INDEX recurring_cohorts_customer_idx
  ON public.recurring_cohorts USING hash (customer_id);
CREATE INDEX mission_control_task_links_by_record
  ON public.mission_control_task_links USING hash (record_id);

CREATE OR REPLACE FUNCTION private.payment_awaits_invoice(p_tenant uuid, p_account text, p_mode boolean, p_pi text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.recurring_invoices i
     WHERE i.tenant_id = p_tenant AND i.provider_account_id = p_account AND i.livemode = p_mode AND i.pi_id = p_pi
  ) OR EXISTS (
    SELECT 1 FROM (
      SELECT e.raw_payload #>> '{data,object,payment_details,order_reference}' AS invoice_id
        FROM private.payment_messages(p_tenant, p_account, p_mode, p_pi, NULL) m
        JOIN public.stripe_connect_events e ON e.tenant_id = p_tenant AND e.id = m.id
       WHERE e.provider_account_id = p_account AND e.livemode = p_mode
         AND e.event_type = 'payment_intent.succeeded' AND e.raw_payload #>> '{data,object,id}' = p_pi
      UNION ALL
      SELECT l.invoice_id FROM private.listed_payment_invoices l
        JOIN public.payment_provider_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
       WHERE l.tenant_id = p_tenant AND a.provider_account_id = p_account AND a.livemode = p_mode
         AND l.payment_intent = p_pi
    ) named
    WHERE named.invoice_id ~ '^in_[A-Za-z0-9]+$'
      AND NOT private.invoice_was_not_recurring(p_tenant, p_account, p_mode, named.invoice_id)
  )
$$;

CREATE OR REPLACE FUNCTION private.payment_of_monthly_customer(p_tenant uuid, p_account text, p_mode boolean, p_pi text)
RETURNS boolean LANGUAGE sql STABLE PARALLEL UNSAFE SECURITY INVOKER SET search_path = '' AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.recurring_cohorts k
     WHERE k.tenant_id = p_tenant AND k.provider_account_id = p_account AND k.livemode = p_mode
       AND k.customer_id = ANY (ARRAY(
         SELECT e.raw_payload #>> '{data,object,customer}'
           FROM private.payment_messages(p_tenant, p_account, p_mode, p_pi, NULL) m
           JOIN public.stripe_connect_events e ON e.tenant_id = p_tenant AND e.id = m.id
          WHERE e.provider_account_id = p_account AND e.livemode = p_mode
            AND e.event_type = 'payment_intent.succeeded' AND e.raw_payload #>> '{data,object,id}' = p_pi
            AND (e.raw_payload #>> '{data,object,payment_details,order_reference}' ~ '^in_[A-Za-z0-9]+$') IS NOT TRUE))
  ) AND NOT EXISTS (
    SELECT 1 FROM private.listed_payment_invoices l
      JOIN public.payment_provider_accounts a ON a.tenant_id = l.tenant_id AND a.id = l.account_id
     WHERE l.tenant_id = p_tenant AND a.provider_account_id = p_account AND a.livemode = p_mode
       AND l.payment_intent = p_pi AND l.invoice_id IS NOT NULL
  )
$$;

DO $patch$
DECLARE
  edit record;
  body text;
BEGIN
  FOR edit IN SELECT * FROM (VALUES
    ('private.parked_item_evidence(uuid,text,uuid)'::regprocedure,
$old$   FROM item i
   JOIN public.stripe_connect_events s ON s.tenant_id=p_tenant AND s.provider_account_id=i.provider_account_ref
$old$,
$new$   FROM item i
   CROSS JOIN LATERAL (SELECT i.case_event AS id WHERE i.case_event IS NOT NULL
     UNION ALL SELECT m.id FROM private.payment_messages(p_tenant,i.provider_account_ref,i.livemode,coalesce(i.case_pi,i.cancel_pi,i.bound_pi),
       CASE WHEN i.request_kind='create_payment' THEN p_id END) m WHERE i.case_event IS NULL) told
   JOIN public.stripe_connect_events s ON s.tenant_id=p_tenant AND s.id=told.id AND s.provider_account_id=i.provider_account_ref
$new$),
    ('private.parked_case_snapshot(uuid,uuid,text,boolean)'::regprocedure,
$old$     AND e.event_type='payment_intent.succeeded' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN$old$,
$new$     AND e.id IN (SELECT m.id FROM private.payment_messages(p_tenant,p_account,p_mode,c.payment_object_id,NULL) m)
     AND e.event_type='payment_intent.succeeded' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN$new$),
    ('private.parked_case_snapshot(uuid,uuid,text,boolean)'::regprocedure,
$old$     AND e.event_type='payment_intent.canceled' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN$old$,
$new$     AND e.id IN (SELECT m.id FROM private.payment_messages(p_tenant,p_account,p_mode,c.payment_object_id,NULL) m)
     AND e.event_type='payment_intent.canceled' AND e.raw_payload#>>'{data,object,id}'=c.payment_object_id) THEN$new$),
    ('private.deferred_payment_task(uuid,uuid,uuid,text)'::regprocedure,
$old$      FROM public.mission_control_tasks t
      JOIN public.mission_control_task_links l ON l.tenant_id=t.tenant_id AND l.task_id=t.id AND l.record_type='stripe_connect_event'
      JOIN public.stripe_connect_events prior ON prior.tenant_id=t.tenant_id AND prior.id::text=l.record_id
     WHERE$old$,
$new$      FROM public.mission_control_tasks t
      CROSS JOIN LATERAL private.task_messages(p_tenant_id,t.id) m
      JOIN public.stripe_connect_events prior ON prior.tenant_id=t.tenant_id AND prior.id=m.id
     WHERE$new$),
    ('private.deferred_payment_task(uuid,uuid,uuid,text)'::regprocedure,
$old$       AND (v_intake IS NULL OR EXISTS (
         SELECT 1 FROM public.mission_control_task_links gift
          WHERE gift.tenant_id=t.tenant_id AND gift.task_id=t.id
            AND gift.record_type='donation' AND gift.record_id=v_intake::text))$old$,
$new$       AND (v_intake IS NULL OR t.id=ANY(ARRAY(
         SELECT gift.task_id FROM public.mission_control_task_links gift
          WHERE gift.tenant_id=p_tenant_id
            AND gift.record_type='donation' AND gift.record_id=v_intake::text)))$new$),
    ('private.deferred_payment_task(uuid,uuid,uuid,text)'::regprocedure,
$old$         SELECT 1 FROM public.mission_control_task_links prior_link JOIN public.stripe_connect_events prior
          ON prior.tenant_id=prior_link.tenant_id AND prior.id::text=prior_link.record_id
         WHERE prior_link.tenant_id=t.tenant_id AND prior_link.task_id=t.id
          AND prior_link.record_type='stripe_connect_event' AND prior.event_type LIKE 'charge.dispute.%'))$old$,
$new$         SELECT 1 FROM private.task_messages(t.tenant_id,t.id) m JOIN public.stripe_connect_events prior
          ON prior.tenant_id=p_tenant_id AND prior.id=m.id
         WHERE prior.event_type LIKE 'charge.dispute.%'))$new$)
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
    ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure,
$old$       SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
       WHERE l.tenant_id=p_tenant_id AND l.task_id=task AND l.record_type='stripe_connect_event' AND s.event_type NOT LIKE 'charge.dispute.%');$old$,
$new$       SELECT 1 FROM private.task_messages(p_tenant_id,task) m JOIN public.stripe_connect_events s ON s.tenant_id=p_tenant_id AND s.id=m.id
       WHERE s.event_type NOT LIKE 'charge.dispute.%');$new$),
    ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)'::regprocedure,
$old$      AND NOT EXISTS (SELECT 1 FROM public.mission_control_task_links l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id WHERE l.tenant_id=p_tenant_id AND l.task_id=task
        AND l.record_type='stripe_connect_event' AND s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);$old$,
$new$      AND NOT EXISTS (SELECT 1 FROM private.task_messages(p_tenant_id,task) m JOIN public.stripe_connect_events s
        ON s.tenant_id=p_tenant_id AND s.id=m.id
        WHERE s.raw_payload#>>'{data,object,id}' IS DISTINCT FROM provider_id);$new$),
    ('tenant_guard.resolve_parked_provider_work(uuid,text,uuid,integer,text,text,boolean,uuid,jsonb)'::regprocedure,
$old$     AND e.livemode=v_mode AND e.event_type='payment_intent.succeeded'
     AND ((e.raw_payload#>>$old$,
$new$     AND e.livemode=v_mode AND e.event_type='payment_intent.succeeded'
     AND e.id IN (SELECT m.id FROM private.payment_messages(p_tenant_id,v_account,v_mode,intake.stripe_payment_intent_id,p_id) m)
     AND ((e.raw_payload#>>$new$)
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
COMMIT;
