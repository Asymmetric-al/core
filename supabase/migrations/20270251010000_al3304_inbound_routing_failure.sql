-- EXPAND-EXCEPTION: Revoke only the temporary CREATE privilege used to transfer the two new functions to tenant_guard in this transaction. issue=AL-3304
BEGIN;
SET LOCAL lock_timeout = '5s';

ALTER TABLE public.email_inbound_messages
  ADD COLUMN IF NOT EXISTS routing_failure_dispatch_id uuid;
GRANT SELECT (routing_failure_dispatch_id) ON public.email_inbound_messages TO authenticated;

CREATE FUNCTION tenant_guard.inbound_email_record_routing_failure(
  p_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  mail public.email_inbound_messages%ROWTYPE;
  delivery public.support_messages%ROWTYPE;
  request public.workflow_dispatch_requests%ROWTYPE;
  tenant_status text;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  tenant_status := private.share_lock_tenant(p_tenant_id);
  SELECT m.* INTO mail FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;

  SELECT r.* INTO request FROM public.workflow_dispatch_requests AS r
   WHERE r.tenant_id = p_tenant_id AND r.id = p_dispatch_request_id
     AND r.product_area = 'email' AND r.workflow_name = 'email/inbound-email.process.requested'
     AND r.subject_type = 'email_inbound_message' AND r.subject_id = mail.id::text;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;

  IF mail.support_message_id IS NOT NULL OR mail.body_retrieval_status <> 'available' THEN
    RETURN '{"outcome":"unchanged"}'::jsonb;
  END IF;

  IF tenant_status = 'active' THEN
    SELECT m.* INTO delivery FROM public.support_messages AS m
     WHERE m.tenant_id = p_tenant_id AND m.inbound_email_id = mail.id
     ORDER BY m.created_at, m.id LIMIT 1;
    IF FOUND THEN
      UPDATE public.email_inbound_messages
         SET support_message_id = delivery.id, conversation_id = delivery.conversation_id,
             routing_failure_dispatch_id = NULL
       WHERE tenant_id = p_tenant_id AND id = mail.id;
      RETURN '{"outcome":"recovered"}'::jsonb;
    END IF;
  END IF;

  IF mail.initial_dispatch_request_id IS NULL OR mail.routing_failure_dispatch_id = request.id
     OR EXISTS (
       SELECT 1 FROM public.support_inbound_routing_reviews AS r
        WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = mail.id AND r.status = 'pending'
     ) THEN
    RETURN '{"outcome":"unchanged"}'::jsonb;
  END IF;

  IF request.id IS DISTINCT FROM (
    SELECT r.id FROM public.workflow_dispatch_requests AS r
     WHERE r.tenant_id = p_tenant_id AND r.product_area = 'email'
       AND r.workflow_name = 'email/inbound-email.process.requested'
       AND r.subject_type = 'email_inbound_message' AND r.subject_id = mail.id::text
       AND (r.id = mail.initial_dispatch_request_id
            OR r.idempotency_key LIKE 'inbound-email-retry/' || mail.id::text || '/%'
            OR r.idempotency_key LIKE 'inbound-email-route-resume/' || mail.id::text || '/%')
     ORDER BY r.created_at DESC, r.id DESC LIMIT 1
  ) THEN
    RETURN '{"outcome":"unchanged"}'::jsonb;
  END IF;

  IF tenant_status IS DISTINCT FROM 'active' THEN
    UPDATE public.email_inbound_messages
       SET initial_dispatch_request_id = NULL, routing_failure_dispatch_id = NULL
     WHERE tenant_id = p_tenant_id AND id = mail.id
       AND initial_dispatch_request_id = mail.initial_dispatch_request_id;
    IF FOUND THEN
      RETURN '{"outcome":"held"}'::jsonb;
    END IF;
    RETURN '{"outcome":"unchanged"}'::jsonb;
  END IF;

  UPDATE public.email_inbound_messages SET routing_failure_dispatch_id = request.id
   WHERE tenant_id = p_tenant_id AND id = mail.id;
  INSERT INTO public.support_audit_log (tenant_id, verb, body, metadata)
  VALUES (p_tenant_id, 'inbound_routing_failed', 'Inbound email routing exhausted its retries.',
          pg_catalog.jsonb_build_object('inboundEmailId', mail.id, 'dispatchRequestId', request.id));
  RETURN '{"outcome":"recorded"}'::jsonb;
END;
$$;

CREATE FUNCTION public.inbound_email_record_routing_failure(
  p_expected_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  v_tenant uuid;
BEGIN
  SELECT m.tenant_id INTO v_tenant FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_expected_tenant_id AND m.id = p_inbound_email_id;
  IF v_tenant IS NULL THEN
    RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
  END IF;
  RETURN tenant_guard.inbound_email_record_routing_failure(
    v_tenant, p_inbound_email_id, p_dispatch_request_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.support_retry_inbound_routing(
  p_tenant_id uuid, p_inbound_email_id uuid, p_expected_dispatch_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ctx tenant_guard.command_context;
  mail public.email_inbound_messages%ROWTYPE;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(ctx, 'admin.dashboard.access');
  SELECT m.* INTO mail FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = ctx.tenant_id AND m.id = p_inbound_email_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    RETURN '{"status":"not_found"}'::jsonb;
  END IF;

  IF mail.routing_failure_dispatch_id IS NULL OR mail.routing_failure_dispatch_id IS DISTINCT FROM p_expected_dispatch_id
     OR mail.support_message_id IS NOT NULL
     OR mail.body_retrieval_status <> 'available' OR EXISTS (
       SELECT 1 FROM public.support_inbound_routing_reviews AS r
        WHERE r.tenant_id = ctx.tenant_id AND r.inbound_email_id = mail.id AND r.status = 'pending'
     ) THEN
    RETURN '{"status":"not_needed"}'::jsonb;
  END IF;

  UPDATE public.email_inbound_messages
     SET initial_dispatch_request_id = NULL, routing_failure_dispatch_id = NULL
   WHERE tenant_id = ctx.tenant_id AND id = mail.id;
  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, verb, body, metadata)
  VALUES (ctx.tenant_id, private.caller_profile_id(), 'inbound_routing_retry_requested',
          'Queued inbound email routing for recovery.',
          pg_catalog.jsonb_build_object('inboundEmailId', mail.id, 'dispatchRequestId', mail.routing_failure_dispatch_id));
  RETURN '{"status":"queued_for_recovery"}'::jsonb;
END;
$$;

CREATE FUNCTION public.support_retry_inbound_routing(
  p_tenant_id uuid, p_inbound_email_id uuid, p_expected_dispatch_id uuid
) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.support_retry_inbound_routing(p_tenant_id, p_inbound_email_id, p_expected_dispatch_id);
$$;

REVOKE ALL ON FUNCTION
  public.inbound_email_record_routing_failure(uuid, uuid, uuid),
  tenant_guard.inbound_email_record_routing_failure(uuid, uuid, uuid),
  public.support_retry_inbound_routing(uuid, uuid, uuid),
  tenant_guard.support_retry_inbound_routing(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  public.inbound_email_record_routing_failure(uuid, uuid, uuid),
  tenant_guard.inbound_email_record_routing_failure(uuid, uuid, uuid)
  TO service_role;
GRANT EXECUTE ON FUNCTION
  public.support_retry_inbound_routing(uuid, uuid, uuid),
  tenant_guard.support_retry_inbound_routing(uuid, uuid, uuid)
  TO authenticated;
GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_record_routing_failure(uuid, uuid, uuid) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_retry_inbound_routing(uuid, uuid, uuid) OWNER TO tenant_guard;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
