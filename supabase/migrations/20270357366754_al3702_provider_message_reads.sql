-- EXPAND-EXCEPTION: The revoke removes only the temporary schema CREATE grant made in this transaction to replace a function as its owner. Runtime privileges are unchanged. issue=AL-3702
-- LOCK-REVIEWED: issue=AL-3702 The DO block replaces functions that read public.stripe_connect_events. The block itself reads and locks no table.
-- AL-3702. Work on one message of the payment provider no longer reads all of them.
--
-- 20270357366591 (AL-2671) already finds the messages of one payment by an index, and in
-- most places those of a task. Two questions still read every message an organization ever
-- received:
--   the messages of a task      for each refund message, for each dispute message that may end
--                               the wait of its task, and for each decision
--   the open refund messages    of one gift, for each refund of an unposted gift, and of one
--                               payment, for each refund or dispute of a payment without a gift
--                               and for each decision on a stopped message
-- Each now reads them by an index. The answers stay the same: every former condition is
-- still there, and what is new only says where to look.
--
-- No table, right, lock or signature changes. Each function is changed by a checked
-- replacement of its text, and the file stops when a text isn't the expected one. The texts
-- come from these files:
--   20270357366674  reduce_deferred_refund, decide_provider_message
--   20270357366591  reduce_deferred_dispute, deferred_payment_task
--   20270357366510  finish_message_tasks, unposted_refund_cash, payment_known_to_core,
--                   retry_identified_refunds
--
-- Recovery. This file runs in one transaction. A second run fails at its first check
-- ("Unexpected ... text") and changes nothing, because the function is no longer the text it
-- expects. The check is true only once this file has committed. Then follow
-- docs/ops/release-job.md, "If the migration committed but its ledger row is missing".
-- Check begins
-- SELECT pg_catalog.strpos(p.prosrc, 'k.task_id=v_task.id') > 0 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid = pg_catalog.to_regprocedure('private.finish_message_tasks(uuid,uuid,uuid,text)');
-- Check ends
-- Version: 20270357366754.
--
-- Grants: docs/security/function-execute-grants/al-3702-provider-message-reads.md.
-- Down: rollback_20270357366754_al3702_provider_message_reads.sql
BEGIN;
SET LOCAL lock_timeout = '5s';
SET LOCAL search_path = '';

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
DO $patch$
DECLARE change record; definition text;
BEGIN
 FOR change IN SELECT v.target,v.old_text,v.new_text FROM (VALUES
  -- The messages of a task. The link holds a message's ID as text, and comparing the ID as
  -- text can't use an index. The IDs of the task's links are worked out first, and the index
  -- finds them. The comparison as text stays, so that the same links count as before.
  ('tenant_guard.reduce_deferred_refund(uuid,uuid,integer)',
   $old$l JOIN public.stripe_connect_events s ON s.id::text=l.record_id AND$old$,
   $new$l JOIN public.stripe_connect_events s ON s.id=ANY(ARRAY(SELECT CASE WHEN pg_catalog.pg_input_is_valid(k.record_id,'uuid') THEN k.record_id::uuid END
     FROM public.mission_control_task_links k WHERE k.tenant_id=p_tenant_id AND k.task_id=task AND k.record_type='stripe_connect_event'))
   AND s.id::text=l.record_id AND$new$),
  ('tenant_guard.reduce_deferred_dispute(uuid,uuid,integer)',
   $old$l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
$old$,
   $new$l JOIN public.stripe_connect_events s
        ON s.tenant_id=l.tenant_id AND s.id::text=l.record_id
        AND s.id=ANY(ARRAY(SELECT CASE WHEN pg_catalog.pg_input_is_valid(k.record_id,'uuid') THEN k.record_id::uuid END
          FROM public.mission_control_task_links k WHERE k.tenant_id=p_tenant_id AND k.task_id=task AND k.record_type='stripe_connect_event'))
$new$),
  -- The waiting messages of one payment that has no gift yet. The conditions of
  -- stripe_connect_events_open_refund_dispute_idx, as for the open refund messages below.
  ('private.deferred_payment_task(uuid,uuid,uuid,text)',
   $old$       AND prior.livemode=v_event.livemode AND prior.processing_status='deferred'
$old$,
   $new$       AND prior.livemode=v_event.livemode AND prior.processing_status='deferred' AND prior.processing_status NOT IN ('processed','ignored')
       AND (prior.event_type LIKE 'charge.refund%' OR prior.event_type LIKE 'refund.%' OR prior.event_type LIKE 'charge.dispute.%')
$new$),
  ('private.finish_message_tasks(uuid,uuid,uuid,text)',
   $old$     JOIN public.stripe_connect_events v ON v.tenant_id=l.tenant_id AND v.id::text=l.record_id$old$,
   $new$     JOIN public.stripe_connect_events v ON v.tenant_id=l.tenant_id AND v.id::text=l.record_id
       AND v.id=ANY(ARRAY(SELECT CASE WHEN pg_catalog.pg_input_is_valid(k.record_id,'uuid') THEN k.record_id::uuid END
         FROM public.mission_control_task_links k WHERE k.tenant_id=p_tenant_id AND k.task_id=v_task.id AND k.record_type='stripe_connect_event'))$new$),
  -- The conditions of stripe_connect_events_open_refund_dispute_idx. Only a refund or
  -- dispute message is ever deferred (tenant_guard.defer_payment_event refuses any other).
  ('private.unposted_refund_cash(uuid,uuid,text,uuid)',
   $old$e.processing_status='deferred' AND (e.processing_outcome->>'outcome'='needs_review'$old$,
   $new$e.processing_status='deferred' AND e.processing_status NOT IN ('processed','ignored')
     AND (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.dispute.%')
     AND (e.processing_outcome->>'outcome'='needs_review'$new$),
  ('private.retry_identified_refunds()',
   $old$   AND e.processing_status='deferred' AND e.processing_outcome->>'outcome'='needs_review'
$old$,
   $new$   AND e.processing_status='deferred' AND e.processing_status NOT IN ('processed','ignored')
   AND (e.event_type LIKE 'charge.refund%' OR e.event_type LIKE 'refund.%' OR e.event_type LIKE 'charge.dispute.%')
   AND e.processing_outcome->>'outcome'='needs_review'
$new$),
  -- The same conditions, where a decision, or a refund ID added to a gift, looks for waiting messages.
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$AND v.livemode=e.livemode AND v.processing_status='deferred' AND v.processing_outcome ? 'unidentified_refund'
$old$,
   $new$AND v.livemode=e.livemode AND v.processing_status='deferred' AND v.processing_outcome ? 'unidentified_refund'
     AND v.processing_status NOT IN ('processed','ignored')
     AND (v.event_type LIKE 'charge.refund%' OR v.event_type LIKE 'refund.%' OR v.event_type LIKE 'charge.dispute.%')
$new$),
  ('private.decide_provider_message(tenant_guard.command_context,uuid,integer,text,text,jsonb)',
   $old$o.tenant_id=c.tenant_id AND o.processing_status='deferred'
$old$,
   $new$o.tenant_id=c.tenant_id AND o.processing_status='deferred'
        AND o.processing_status NOT IN ('processed','ignored')
        AND (o.event_type LIKE 'charge.refund%' OR o.event_type LIKE 'refund.%' OR o.event_type LIKE 'charge.dispute.%')
$new$),
  -- One question for each index: stripe_connect_events_to_process_idx and _dead_letter_page.
  ('private.payment_known_to_core(uuid,text,boolean,text,text)',
   $old$    AND v.processing_status IN ('received','processing','failed','dead_letter')
    AND v.event_type LIKE 'invoice.%' AND strpos(v.raw_payload::text,p_payment)>0)
$old$,
   $new$    AND v.processing_status IN ('received','processing','failed')
    AND v.event_type LIKE 'invoice.%' AND strpos(v.raw_payload::text,p_payment)>0)
  OR EXISTS (SELECT 1 FROM public.stripe_connect_events v WHERE v.tenant_id=p_tenant_id
    AND v.processing_status='dead_letter'
    AND v.event_type LIKE 'invoice.%' AND strpos(v.raw_payload::text,p_payment)>0)
$new$)
 ) AS v(target,old_text,new_text) LOOP
   definition:=pg_catalog.pg_get_functiondef(change.target::regprocedure);
   IF length(definition)-length(replace(definition,change.old_text,''))<>length(change.old_text) THEN
     RAISE EXCEPTION 'Unexpected % text',change.target;
   END IF;
   -- Only its owner may replace a function, and those of tenant_guard have their own.
   IF starts_with(change.target,'tenant_guard.') THEN SET LOCAL ROLE tenant_guard; END IF;
   EXECUTE replace(definition,change.old_text,change.new_text);
   RESET ROLE;
 END LOOP;
END $patch$;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

COMMIT;
