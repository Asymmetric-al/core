-- Roll back the app before removing the dispatch-aware commands.
-- Existing commands, delivered mail and pending work remain intact.
BEGIN;
SET LOCAL lock_timeout = '5s';

-- Keep the existing reader's access checks, grants and handover exclusions.
-- The outcome belongs to the listing even if another worker failed to route.
DO $listing$
DECLARE
  definition text := pg_catalog.pg_get_functiondef('public.admin_workflow_run_summaries()'::regprocedure);
  needle text := $from$                 WHEN r.retry_kind = 'attachments' AND (
                   inbound.support_message_id IS NOT NULL OR (
                     inbound.body_retrieval_status = 'available' AND NOT inbound.review_held
                     AND mail.outcome IN ('attachments_retrieved', 'attachments_failed')
                     -- An earlier release could also own delivery on this exact request.
                     AND NOT EXISTS (
                       SELECT 1 FROM public.support_audit_log AS a
                        WHERE a.tenant_id = r.tenant_id AND a.verb = 'inbound_routing_failed'
                          AND a.metadata->>'inboundEmailId' = r.subject_id
                          AND a.metadata->>'dispatchRequestId' = r.id::text
                     )
                   )
                 ) THEN$from$;
  replacement text := $to$                 WHEN r.retry_kind = 'attachments' AND inbound.support_message_id IS NOT NULL THEN$to$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, needle)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected inbound attachment outcome projection';
  END IF;
  EXECUTE pg_catalog.replace(definition, needle, replacement);
END;
$listing$;

DO $review_key$
DECLARE
  rule text;
  needle text := $from$((idempotency_key = ((('inbound-email-route-resume/'::text || subject_id) || '/route-'::text) || (context ->> 'resumedByRouteId'::text))) OR tenant_guard.inbound_route_resume_key_matches(tenant_id, subject_id, (context ->> 'resumedByRouteId'::text), idempotency_key))$from$;
  replacement text := $to$(idempotency_key = ((('inbound-email-route-resume/'::text || subject_id) || '/route-'::text) || (context ->> 'resumedByRouteId'::text)))$to$;
BEGIN
  SELECT pg_catalog.pg_get_expr(polwithcheck, polrelid) INTO STRICT rule
    FROM pg_catalog.pg_policy
   WHERE polrelid = 'public.workflow_dispatch_requests'::regclass
     AND polname = 'tenant_guard_dispatch_insert_allowlist';
  IF pg_catalog.cardinality(pg_catalog.string_to_array(rule, needle)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected inbound route key policy';
  END IF;
  EXECUTE 'ALTER POLICY tenant_guard_dispatch_insert_allowlist ON public.workflow_dispatch_requests WITH CHECK (' ||
          pg_catalog.replace(rule, needle, replacement) || ')';
END;
$review_key$;

DROP TRIGGER stamp_inbound_staff_dispatch ON public.workflow_dispatch_requests;
DROP FUNCTION private.stamp_inbound_staff_dispatch();
DROP TRIGGER guard_inbound_resume_link ON public.email_inbound_messages;
DROP FUNCTION private.guard_inbound_resume_link();
DROP FUNCTION private.withdrawn_inbound_dispatch_link(uuid, uuid);
DROP FUNCTION public.inbound_email_route_dispatch(uuid, uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz, boolean);
DROP FUNCTION public.inbound_email_review_dispatch(uuid, uuid, uuid, text, text[]);
DROP FUNCTION public.inbound_email_record_dispatch_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text);
DROP FUNCTION public.inbound_email_dispatch_state(uuid, uuid, uuid);

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Restore the previous staff commands.
DO $staff$
DECLARE
  target regprocedure;
  definition text;
  needle text;
  replacement text;
BEGIN
  FOR target, needle, replacement IN
    VALUES
      ('tenant_guard.support_update_inbound_route(uuid,uuid,text,boolean)'::regprocedure,
       $before$  -- Wait for a delivery that has already checked the active routes.
  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, FALSE);

  v_now := pg_catalog.now();
  UPDATE public.support_inbound_routes AS r$before$,
       $after$  v_now := pg_catalog.now();
  UPDATE public.support_inbound_routes AS r$after$),
      ('tenant_guard.support_update_inbound_route(uuid,uuid,text,boolean)'::regprocedure,
       $before$  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, created_at, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    pg_catalog.clock_timestamp(),
    CASE WHEN p_is_active IS FALSE THEN 'inbound_route_disabled' ELSE 'inbound_route_updated' END,$before$,
       $after$  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    CASE WHEN p_is_active IS FALSE THEN 'inbound_route_disabled' ELSE 'inbound_route_updated' END,$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$  EXCEPTION WHEN unique_violation THEN
    -- Handover erases the withdrawn email's audit. Other messages
    -- sharing this route still need to know it changed in between.
    SELECT r.id INTO v_route_id
      FROM public.support_inbound_routes AS r
     WHERE r.tenant_id = v_ctx.tenant_id AND r.scope = p_scope
       AND r.match_value = v_match_value AND r.is_active IS TRUE
       AND r.inbox_id <> p_inbox_id
       FOR NO KEY UPDATE;
    IF FOUND THEN
      INSERT INTO public.support_audit_log (tenant_id, created_at, verb, body, metadata)
      VALUES (v_ctx.tenant_id, pg_catalog.clock_timestamp(), 'inbound_route_redirected',
              'Changed the destination of a shared inbound route.',
              pg_catalog.jsonb_build_object('routeId', v_route_id));
    END IF;

    UPDATE public.support_inbound_routes AS r$before$,
       $after$  EXCEPTION WHEN unique_violation THEN
    UPDATE public.support_inbound_routes AS r$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, actor_agent_id, created_at, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    v_agent.id,
    pg_catalog.clock_timestamp(),
    'inbound_route_saved',$before$,
       $after$  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, actor_agent_id, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    v_agent.id,
    'inbound_route_saved',$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$      'routeId', v_route_id
    )
  ) RETURNING id INTO v_route_save;

  UPDATE public.support_inbound_routing_reviews AS rev$before$,
       $after$      'routeId', v_route_id
    )
  );

  UPDATE public.support_inbound_routing_reviews AS rev$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$     AND rev.inbound_email_id = p_inbound_email_id
     AND rev.status = 'pending'
  RETURNING rev.id INTO v_primary_review;

  v_primary_key := tenant_guard.inbound_route_resume_key(
    v_ctx.tenant_id, p_inbound_email_id, v_route_id, v_primary_review, v_route_save
  );$before$,
       $after$     AND rev.inbound_email_id = p_inbound_email_id
     AND rev.status = 'pending';

  v_primary_key := 'inbound-email-route-resume/' || p_inbound_email_id::TEXT || '/route-' || v_route_id::TEXT;$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$    v_review_key := tenant_guard.inbound_route_resume_key(
      v_ctx.tenant_id, v_review.inbound_email_id, v_route_id, v_review.review_id
    );$before$,
       $after$    v_review_key := 'inbound-email-route-resume/' || v_review.inbound_email_id::TEXT || '/route-' || v_route_id::TEXT;$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$  v_primary_review UUID;
  v_route_save UUID;
  v_primary_key TEXT;$before$,
       $after$  v_primary_key TEXT;$after$),
      ('tenant_guard.support_request_inbound_retry(uuid,uuid,text)'::regprocedure,
       $before$       SET body_retrieval_status = 'pending',
           body_retrieval_error = NULL,
           initial_dispatch_request_id = CASE
             WHEN NOT v_reused AND m.initial_dispatch_request_id IS NULL THEN v_req.id
             ELSE m.initial_dispatch_request_id
           END$before$,
       $after$       SET body_retrieval_status = 'pending',
           body_retrieval_error = NULL$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$  -- Wait for a delivery that has already checked the active routes, and
  -- for a handover, which locks several of the same messages.
  PERFORM tenant_guard.lock_support_handover(v_ctx.tenant_id, FALSE);
  -- Two matching reviews may each be the other save's primary. Order the
  -- saves before the first message lock, including saves of different scopes.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support.inbound-route-save/' || v_ctx.tenant_id::text, 0)
  );

  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id
     FOR NO KEY UPDATE;$before$,
       $after$  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id;$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$    RETURNING * INTO v_primary_req;

    INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, actor_agent_id, verb, body, metadata)
    VALUES (v_ctx.tenant_id, v_primary_req.id, v_actor_profile, v_agent.id,
            'inbound_route_resume_queued', 'Queued a saved route for an inbound email.',
            pg_catalog.jsonb_build_object('inboundEmailId', p_inbound_email_id, 'routeId', v_route_id,
                                          'savedInboxId', p_inbox_id, 'routeSaveId', v_route_save));

    UPDATE public.email_inbound_messages AS m
       SET initial_dispatch_request_id = v_primary_req.id
     WHERE m.tenant_id = v_ctx.tenant_id AND m.id = p_inbound_email_id
       AND m.initial_dispatch_request_id IS NULL;$before$,
       $after$    RETURNING * INTO v_primary_req;$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$     ORDER BY rev.created_at ASC
     LIMIT 50
     FOR NO KEY UPDATE OF m
  LOOP$before$,
       $after$     ORDER BY rev.created_at ASC
     LIMIT 50
  LOOP$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$      RETURNING * INTO v_review_req;

      INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, actor_agent_id, verb, body, metadata)
      VALUES (v_ctx.tenant_id, v_review_req.id, v_actor_profile, v_agent.id,
              'inbound_route_resume_queued', 'Queued a saved route for an inbound email.',
              pg_catalog.jsonb_build_object('inboundEmailId', v_review.inbound_email_id, 'routeId', v_route_id,
                                            'savedInboxId', p_inbox_id, 'routeSaveId', v_route_save));

      UPDATE public.email_inbound_messages AS m
         SET initial_dispatch_request_id = v_review_req.id
       WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_review.inbound_email_id
         AND m.initial_dispatch_request_id IS NULL;$before$,
       $after$      RETURNING * INTO v_review_req;$after$)
  LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, needle)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, needle, replacement);
  END LOOP;
END;
$staff$;

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_record_routing_failure(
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

CREATE OR REPLACE FUNCTION tenant_guard.inbound_email_release_dispatch(
  p_tenant_id UUID,
  p_inbound_email_id UUID,
  p_dispatch_request_id UUID
)
RETURNS JSONB
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = ''
AS $$
DECLARE
  v_count INTEGER;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);

  UPDATE public.email_inbound_messages AS m
     SET initial_dispatch_request_id = NULL
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_inbound_email_id
     AND m.initial_dispatch_request_id = p_dispatch_request_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('released', v_count > 0);
END;
$$;

DROP FUNCTION tenant_guard.inbound_email_route_dispatch(uuid, uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz, boolean);
DROP FUNCTION tenant_guard.inbound_email_review_dispatch(uuid, uuid, uuid, text, text[]);
DROP FUNCTION tenant_guard.inbound_email_record_dispatch_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text);
DROP FUNCTION tenant_guard.inbound_email_dispatch_state(uuid, uuid, uuid);
RESET ROLE;
DROP FUNCTION tenant_guard.inbound_route_resume_key_matches(uuid, text, text, text);
DROP FUNCTION tenant_guard.inbound_route_resume_key(uuid, uuid, uuid, uuid, uuid);
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

NOTIFY pgrst, 'reload schema';
COMMIT;
