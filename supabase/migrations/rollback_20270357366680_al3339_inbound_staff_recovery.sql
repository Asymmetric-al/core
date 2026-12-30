-- Drain the new callers before removing their entry points. Restore the
-- prior worker, retry and route-save commands without changing data.
BEGIN;
SET LOCAL lock_timeout = '5s';
DROP FUNCTION public.support_retry_inbound_body(uuid, uuid, uuid);
DROP FUNCTION public.admin_inbound_processing_issues(uuid, uuid);
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;
DROP FUNCTION tenant_guard.admin_inbound_processing_issues(uuid, uuid);
DROP FUNCTION tenant_guard.support_retry_inbound_body(uuid, uuid, uuid);

DO $recovery$
DECLARE
  target regprocedure;
  definition text;
  needle text;
  replacement text;
BEGIN
  FOR target, needle, replacement IN
    VALUES
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$    RETURNING * INTO v_primary_req;

    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_status = 'pending', body_retrieval_error = NULL
     WHERE m.tenant_id = v_ctx.tenant_id AND m.id = p_inbound_email_id
       AND m.support_message_id IS NULL AND m.body_retrieval_status = 'failed';$before$,
       $after$    RETURNING * INTO v_primary_req;$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$      RETURNING * INTO v_review_req;

      UPDATE public.email_inbound_messages AS m
         SET body_retrieval_status = 'pending', body_retrieval_error = NULL
       WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_review.inbound_email_id
         AND m.support_message_id IS NULL AND m.body_retrieval_status = 'failed';$before$,
       $after$      RETURNING * INTO v_review_req;$after$),
      ('tenant_guard.support_retry_inbound_routing(uuid,uuid,uuid)'::regprocedure,
       $before$  IF mail.routing_failure_dispatch_id IS NULL OR mail.routing_failure_dispatch_id IS DISTINCT FROM p_expected_dispatch_id
     OR NOT EXISTS (
       SELECT 1 FROM tenant_guard.inbound_processing_dispatch(
         ctx.tenant_id, mail.id, mail.initial_dispatch_request_id
       ) AS d
        WHERE d.dispatch_id = p_expected_dispatch_id AND d.dispatch_status <> 'dead_letter'
     )$before$,
       $after$  IF mail.routing_failure_dispatch_id IS NULL OR mail.routing_failure_dispatch_id IS DISTINCT FROM p_expected_dispatch_id$after$),
      ('tenant_guard.support_request_inbound_retry(uuid,uuid,text)'::regprocedure,
       $before$  v_attempts := CASE WHEN p_kind = 'body' THEN v_row.body_retrieval_attempts ELSE v_row.attachment_retrieval_attempts END;
  v_key := 'inbound-email-retry/' || v_row.id::TEXT || '/' || p_kind || '/attempt-' || v_attempts::TEXT;
  IF p_kind = 'body' THEN
    SELECT d.dispatch_id, d.dispatch_status, d.dispatch_key
      INTO v_req.id, v_req.status, v_req.idempotency_key
      FROM tenant_guard.inbound_processing_dispatch(
        v_ctx.tenant_id, v_row.id, v_row.initial_dispatch_request_id
      ) AS d;
    IF FOUND THEN
      IF v_req.status = 'dead_letter' THEN
        IF v_req.idempotency_key NOT LIKE 'inbound-email-retry/' || v_row.id::text || '/body/%' THEN
          RETURN '{"status":"dead_letter"}'::jsonb;
        END IF;
        v_key := v_req.idempotency_key;
      ELSIF v_row.body_retrieval_status = 'failed' THEN
        v_key := v_key || '/dispatch-' || v_req.id::text;
      ELSIF v_req.idempotency_key LIKE 'inbound-email-retry/' || v_row.id::text || '/body/%'
         OR v_req.idempotency_key LIKE 'inbound-email-route-resume/' || v_row.id::text || '/%' THEN
        RETURN '{"status":"active_retry_in_progress"}'::jsonb;
      END IF;
    END IF;
  END IF;

  v_now := pg_catalog.now();$before$,
       $after$  v_now := pg_catalog.now();$after$),
      ('tenant_guard.support_request_inbound_retry(uuid,uuid,text)'::regprocedure,
       $before$  v_reused := FALSE;$before$,
       $after$  v_attempts := CASE WHEN p_kind = 'body' THEN v_row.body_retrieval_attempts ELSE v_row.attachment_retrieval_attempts END;
  v_key := 'inbound-email-retry/' || v_row.id::TEXT || '/' || p_kind || '/attempt-' || v_attempts::TEXT;
  v_reused := FALSE;$after$),
      ('tenant_guard.inbound_email_dispatch_state(uuid,uuid,uuid)'::regprocedure,
       $before$  SELECT d.dispatch_id INTO current_request
    FROM tenant_guard.inbound_processing_dispatch(p_tenant_id, p_inbound_email_id, linked) AS d;$before$,
       $after$  IF linked IS NOT NULL THEN
    -- Staff attachment retries own their listing only.
    SELECT r.id INTO current_request
      FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_tenant_id AND r.product_area = 'email'
       AND r.workflow_name = 'email/inbound-email.process.requested'
       AND r.subject_type = 'email_inbound_message' AND r.subject_id = p_inbound_email_id::text
       AND (r.id = linked
            OR r.idempotency_key LIKE 'inbound-email-retry/' || p_inbound_email_id::text || '/body/%'
            OR r.idempotency_key LIKE 'inbound-email-route-resume/' || p_inbound_email_id::text || '/%')
     ORDER BY r.created_at DESC, r.id DESC LIMIT 1;
  END IF;$after$)
  LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, needle)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, needle, replacement);
  END LOOP;
END;
$recovery$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

DROP FUNCTION tenant_guard.inbound_processing_dispatch(uuid, uuid, uuid);

NOTIFY pgrst, 'reload schema';
COMMIT;
