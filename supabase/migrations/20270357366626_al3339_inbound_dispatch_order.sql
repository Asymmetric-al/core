-- LOCK-REVIEWED: issue=AL-3339 The final ALTER POLICY changes only catalog metadata, with one-second waits and no business row scan or rewrite.
-- AL-3339. A delayed inbound job can only write for the current dispatch.
-- Recheck under the same message lock as the write. The old commands remain
-- available to the running release. Release and routing failure now
-- use the same decision as the new commands.
--
-- Recovery. All changes commit together. A second run stops at the first
-- CREATE FUNCTION. Check the thirteen signatures and grants before reconciling
-- a missing migration ledger row. Roll back the app before the paired down SQL.
-- Check begins
-- SELECT count(*) = 13 AS committed
--   FROM pg_catalog.pg_proc AS p
--  WHERE p.oid IN (
--     pg_catalog.to_regprocedure('tenant_guard.inbound_route_resume_key_matches(uuid,text,text,text)'),
--     pg_catalog.to_regprocedure('private.withdrawn_inbound_dispatch_link(uuid,uuid)'),
--     pg_catalog.to_regprocedure('private.stamp_inbound_staff_dispatch()'),
--     pg_catalog.to_regprocedure('private.guard_inbound_resume_link()'),
--     pg_catalog.to_regprocedure('tenant_guard.inbound_route_resume_key(uuid,uuid,uuid,uuid,uuid)'),
--    pg_catalog.to_regprocedure('tenant_guard.inbound_email_dispatch_state(uuid,uuid,uuid)'),
--    pg_catalog.to_regprocedure('public.inbound_email_dispatch_state(uuid,uuid,uuid)'),
--    pg_catalog.to_regprocedure('tenant_guard.inbound_email_record_dispatch_body(uuid,uuid,uuid,text,integer,text,text,text,text,text[],text)'),
--    pg_catalog.to_regprocedure('public.inbound_email_record_dispatch_body(uuid,uuid,uuid,text,integer,text,text,text,text,text[],text)'),
--    pg_catalog.to_regprocedure('tenant_guard.inbound_email_review_dispatch(uuid,uuid,uuid,text,text[])'),
--    pg_catalog.to_regprocedure('public.inbound_email_review_dispatch(uuid,uuid,uuid,text,text[])'),
--    pg_catalog.to_regprocedure('tenant_guard.inbound_email_route_dispatch(uuid,uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz,boolean)'),
--    pg_catalog.to_regprocedure('public.inbound_email_route_dispatch(uuid,uuid,uuid,text,text,text,text[],text[],text[],text,text,text,text[],text,text,timestamptz,boolean)')
--  );
-- Check ends
--
-- Grants: docs/security/function-execute-grants/al-3339-inbound-dispatch-order.md.
-- Down: rollback_20270357366626_al3339_inbound_dispatch_order.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- Keep the existing reader's access checks, grants and handover exclusions.
-- The outcome belongs to the listing even if another worker failed to route.
DO $listing$
DECLARE
  definition text := pg_catalog.pg_get_functiondef('public.admin_workflow_run_summaries()'::regprocedure);
  needle text := $from$                 WHEN r.retry_kind = 'attachments' AND inbound.support_message_id IS NOT NULL THEN$from$;
  replacement text := $to$                 WHEN r.retry_kind = 'attachments' AND (
                   inbound.support_message_id IS NOT NULL OR (
                     inbound.body_retrieval_status = 'available' AND NOT inbound.review_held
                     AND mail.outcome IN ('attachments_retrieved', 'attachments_failed')
                     -- Older workers could also own delivery on this exact request.
                     AND NOT EXISTS (
                       SELECT 1 FROM public.support_audit_log AS a
                        WHERE a.tenant_id = r.tenant_id AND a.verb = 'inbound_routing_failed'
                          AND a.metadata->>'inboundEmailId' = r.subject_id
                          AND a.metadata->>'dispatchRequestId' = r.id::text
                     )
                   )
                 ) THEN$to$;
BEGIN
  IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, needle)) <> 2 THEN
    RAISE EXCEPTION 'Unexpected inbound attachment outcome projection';
  END IF;
  EXECUTE pg_catalog.replace(definition, needle, replacement);
END;
$listing$;

-- After a handover the guard cannot read the withdrawn row. The worker
-- still needs its original dispatch link to finish counting files.
CREATE FUNCTION private.withdrawn_inbound_dispatch_link(
  p_tenant_id uuid, p_inbound_email_id uuid
) RETURNS uuid
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = ''
AS $$
  SELECT m.initial_dispatch_request_id
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id
     AND p_tenant_id = NULLIF(pg_catalog.current_setting('app.current_tenant_id', true), '')::uuid
     AND m.id = p_inbound_email_id
     AND m.withdrawn_at IS NOT NULL;
$$;
ALTER FUNCTION private.withdrawn_inbound_dispatch_link(uuid, uuid) OWNER TO postgres;
REVOKE ALL ON FUNCTION private.withdrawn_inbound_dispatch_link(uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION private.withdrawn_inbound_dispatch_link(uuid, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.inbound_email_dispatch_state(
  p_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  linked uuid;
  current_request uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  -- The handover takes the same locks exclusively in this order.
  PERFORM tenant_guard.lock_support_handover(p_tenant_id, FALSE);
  SELECT m.initial_dispatch_request_id INTO linked
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = p_tenant_id AND m.id = p_inbound_email_id
   FOR NO KEY UPDATE;
  IF NOT FOUND THEN
    IF NOT private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
      RAISE EXCEPTION 'inbound_email_anchor_not_found' USING ERRCODE = '42501';
    END IF;
    linked := private.withdrawn_inbound_dispatch_link(p_tenant_id, p_inbound_email_id);
  END IF;

  -- Initial deliveries and reactivations must own the link.
  -- A staff retry has its own request.
  -- Read the ledger *after* the row lock, including after any wait for
  -- support_request_inbound_retry to commit its new dispatch.
  IF linked IS NOT NULL THEN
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
  END IF;

  IF current_request = p_dispatch_request_id THEN
    RETURN '{"outcome":"current"}'::jsonb;
  END IF;
  RETURN '{"outcome":"superseded"}'::jsonb;
END;
$$;

CREATE FUNCTION public.inbound_email_dispatch_state(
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
  RETURN tenant_guard.inbound_email_dispatch_state(
    v_tenant, p_inbound_email_id, p_dispatch_request_id
  );
END;
$$;

CREATE FUNCTION tenant_guard.inbound_email_record_dispatch_body(
  p_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid, p_status text,
  p_attempts integer, p_parsed_text text, p_parsed_html text, p_message_id_header text,
  p_in_reply_to_header text, p_references_headers text[], p_error text
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.lock_support_handover(
    p_tenant_id,
    p_status IN ('available', 'failed')
      OR p_status ~ '^(human|automatic|delivery_report):available$'
  );
  IF tenant_guard.inbound_email_dispatch_state(
    p_tenant_id, p_inbound_email_id, p_dispatch_request_id
  ) ->> 'outcome' IS DISTINCT FROM 'current' THEN
    RETURN '{"outcome":"superseded"}'::jsonb;
  END IF;
  RETURN tenant_guard.inbound_email_record_body(
    p_tenant_id, p_inbound_email_id, p_status, p_attempts, p_parsed_text, p_parsed_html,
    p_message_id_header, p_in_reply_to_header, p_references_headers, p_error
  );
END;
$$;

CREATE FUNCTION public.inbound_email_record_dispatch_body(
  p_expected_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid, p_status text,
  p_attempts integer, p_parsed_text text, p_parsed_html text, p_message_id_header text,
  p_in_reply_to_header text, p_references_headers text[], p_error text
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
  RETURN tenant_guard.inbound_email_record_dispatch_body(
    v_tenant, p_inbound_email_id, p_dispatch_request_id, p_status, p_attempts, p_parsed_text,
    p_parsed_html, p_message_id_header, p_in_reply_to_header, p_references_headers, p_error
  );
END;
$$;

CREATE FUNCTION tenant_guard.inbound_email_review_dispatch(
  p_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid, p_reason text,
  p_candidate_inbox_ids text[]
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  result jsonb;
  review_id uuid;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  IF tenant_guard.inbound_email_dispatch_state(
    p_tenant_id, p_inbound_email_id, p_dispatch_request_id
  ) ->> 'outcome' IS DISTINCT FROM 'current' THEN
    RETURN '{"outcome":"superseded"}'::jsonb;
  END IF;
  result := tenant_guard.inbound_email_ensure_routing_review(
    p_tenant_id, p_inbound_email_id, p_reason, p_candidate_inbox_ids
  );
  IF result ->> 'created' = 'true' THEN
    SELECT r.id INTO STRICT review_id
      FROM public.support_inbound_routing_reviews AS r
     WHERE r.tenant_id = p_tenant_id AND r.inbound_email_id = p_inbound_email_id
       AND r.status = 'pending';
    INSERT INTO public.support_audit_log (tenant_id, verb, body, metadata)
    VALUES (p_tenant_id, 'inbound_routing_settled', 'Inbound email needs a routing decision.',
            pg_catalog.jsonb_build_object(
              'inboundEmailId', p_inbound_email_id, 'dispatchRequestId', p_dispatch_request_id,
              'outcome', 'action_required', 'routingReviewId', review_id
            ));
  END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION public.inbound_email_review_dispatch(
  p_expected_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid, p_reason text,
  p_candidate_inbox_ids text[]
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
  RETURN tenant_guard.inbound_email_review_dispatch(
    v_tenant, p_inbound_email_id, p_dispatch_request_id, p_reason, p_candidate_inbox_ids
  );
END;
$$;

CREATE FUNCTION tenant_guard.inbound_email_route_dispatch(
  p_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid, p_inbox_id text,
  p_from_address text, p_from_name text, p_to_addresses text[], p_cc_addresses text[],
  p_bcc_addresses text[], p_subject text, p_message_id_header text, p_in_reply_to_header text,
  p_references_headers text[], p_body_text text, p_body_html text, p_received_at timestamptz,
  p_check_saved_route boolean DEFAULT FALSE
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  had_delivery boolean;
  destinations text[];
  result jsonb;
BEGIN
  PERFORM tenant_guard.enter(p_tenant_id);
  PERFORM tenant_guard.lock_support_handover(p_tenant_id, TRUE);
  -- A route that is saved or turned back on during delivery has no row to
  -- lock below. Share the lock that both changes take alone. Take it before
  -- the message lock, as a route save does.
  IF p_check_saved_route THEN
    PERFORM pg_catalog.pg_advisory_xact_lock_shared(
      pg_catalog.hashtextextended('support.inbound-route-save/' || p_tenant_id::text, 0)
    );
  END IF;
  IF tenant_guard.inbound_email_dispatch_state(
    p_tenant_id, p_inbound_email_id, p_dispatch_request_id
  ) ->> 'outcome' IS DISTINCT FROM 'current' THEN
    RETURN '{"outcome":"superseded"}'::jsonb;
  END IF;
  -- A second message can redirect this route without replacing the
  -- first message's dispatch. Lock the matching rules through delivery.
  -- A fresh attempt must resolve again, including any new ambiguity.
  IF p_check_saved_route THEN
    WITH recipients AS MATERIALIZED (
      SELECT pg_catalog.lower(private.mail_bare_address(address)) AS mailbox
        FROM pg_catalog.unnest(p_to_addresses || p_cc_addresses || p_bcc_addresses) AS addresses(address)
    ), matches AS (
      SELECT r.scope, r.inbox_id
        FROM public.support_inbound_routes AS r
       WHERE r.tenant_id = p_tenant_id AND r.is_active
         AND EXISTS (
           SELECT 1 FROM recipients
            WHERE mailbox = pg_catalog.normalize(mailbox, 'NFKC')
              AND pg_catalog.lower(r.match_value) = CASE WHEN r.scope = 'domain_default'
                THEN pg_catalog.split_part(mailbox, '@', 2) ELSE mailbox END
         )
       ORDER BY r.id
       FOR SHARE OF r
    )
    SELECT COALESCE(
      pg_catalog.array_agg(DISTINCT inbox_id) FILTER (WHERE scope <> 'domain_default'),
      pg_catalog.array_agg(DISTINCT inbox_id)
    ) INTO destinations FROM matches;
    IF destinations IS DISTINCT FROM ARRAY[p_inbox_id] THEN
      RAISE EXCEPTION 'inbound_saved_route_changed' USING ERRCODE = '40001';
    END IF;
  END IF;
  -- The command's created flag describes the conversation. A new reply
  -- to an existing thread also owns its delivery. The message lock above
  -- spans this lookup, the insert and its audit entry.
  SELECT EXISTS (
    SELECT 1 FROM public.support_messages AS m
     WHERE m.tenant_id = p_tenant_id AND m.inbound_email_id = p_inbound_email_id
  ) INTO had_delivery;
  result := tenant_guard.inbound_email_route_to_support_hub(
    p_tenant_id, p_inbound_email_id, p_inbox_id, p_from_address, p_from_name, p_to_addresses,
    p_cc_addresses, p_bcc_addresses, p_subject, p_message_id_header, p_in_reply_to_header,
    p_references_headers, p_body_text, p_body_html, p_received_at
  );
  IF NOT had_delivery AND result ->> 'outcome' = 'routed'
     AND result ->> 'message_id' IS NOT NULL
     AND NOT private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
    INSERT INTO public.support_audit_log (tenant_id, verb, body, metadata)
    VALUES (p_tenant_id, 'inbound_routing_settled', 'Delivered inbound email to Support.',
            pg_catalog.jsonb_build_object(
              'inboundEmailId', p_inbound_email_id, 'dispatchRequestId', p_dispatch_request_id,
              'outcome', 'completed', 'supportMessageId', result ->> 'message_id'
            ));
  END IF;
  RETURN result;
END;
$$;

CREATE FUNCTION public.inbound_email_route_dispatch(
  p_expected_tenant_id uuid, p_inbound_email_id uuid, p_dispatch_request_id uuid, p_inbox_id text,
  p_from_address text, p_from_name text, p_to_addresses text[], p_cc_addresses text[],
  p_bcc_addresses text[], p_subject text, p_message_id_header text, p_in_reply_to_header text,
  p_references_headers text[], p_body_text text, p_body_html text, p_received_at timestamptz,
  p_check_saved_route boolean DEFAULT FALSE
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
  RETURN tenant_guard.inbound_email_route_dispatch(
    v_tenant, p_inbound_email_id, p_dispatch_request_id, p_inbox_id, p_from_address,
    p_from_name, p_to_addresses, p_cc_addresses, p_bcc_addresses, p_subject,
    p_message_id_header, p_in_reply_to_header, p_references_headers, p_body_text, p_body_html,
    p_received_at, p_check_saved_route
  );
END;
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.inbound_email_dispatch_state(uuid, uuid, uuid),
  public.inbound_email_dispatch_state(uuid, uuid, uuid),
  tenant_guard.inbound_email_record_dispatch_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text),
  public.inbound_email_record_dispatch_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text),
  tenant_guard.inbound_email_review_dispatch(uuid, uuid, uuid, text, text[]),
  public.inbound_email_review_dispatch(uuid, uuid, uuid, text, text[]),
  tenant_guard.inbound_email_route_dispatch(uuid, uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz, boolean),
  public.inbound_email_route_dispatch(uuid, uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz, boolean)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.inbound_email_dispatch_state(uuid, uuid, uuid),
  public.inbound_email_dispatch_state(uuid, uuid, uuid),
  tenant_guard.inbound_email_record_dispatch_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text),
  public.inbound_email_record_dispatch_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text),
  tenant_guard.inbound_email_review_dispatch(uuid, uuid, uuid, text, text[]),
  public.inbound_email_review_dispatch(uuid, uuid, uuid, text, text[]),
  tenant_guard.inbound_email_route_dispatch(uuid, uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz, boolean),
  public.inbound_email_route_dispatch(uuid, uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz, boolean)
  TO service_role;

-- The staff commands hold the message lock before inserting a dispatch.
-- The ledger default NOW() predates that lock and can even predate a
-- newly matched message. Stamp only these handoffs, without giving staff
-- commands permission to supply timestamps for other ledger entries.
CREATE FUNCTION private.stamp_inbound_staff_dispatch()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  NEW.created_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.stamp_inbound_staff_dispatch() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

-- An unattempted reactivation may outlive a staff request that took
-- the link and then released it during suspension. Suppress the old
-- compare-and-set so the ledger retires that request as superseded.
CREATE FUNCTION private.guard_inbound_resume_link()
RETURNS trigger
LANGUAGE plpgsql SECURITY INVOKER SET search_path = ''
AS $$
BEGIN
  IF EXISTS (
    SELECT 1
      FROM public.workflow_dispatch_requests AS resume
      JOIN public.workflow_dispatch_requests AS staff
        ON staff.tenant_id = resume.tenant_id
       AND staff.product_area = resume.product_area
       AND staff.workflow_name = resume.workflow_name
       AND staff.subject_type = resume.subject_type
       AND staff.subject_id = resume.subject_id
       AND (staff.created_at, staff.id) > (resume.created_at, resume.id)
     WHERE resume.id = NEW.initial_dispatch_request_id AND resume.tenant_id = NEW.tenant_id
       AND resume.product_area = 'email' AND resume.workflow_name = 'email/inbound-email.process.requested'
       AND resume.subject_type = 'email_inbound_message' AND resume.subject_id = NEW.id::text
       AND resume.idempotency_key LIKE 'inbound-email-resume/' || NEW.id::text || '/%'
       AND (staff.idempotency_key LIKE 'inbound-email-retry/' || NEW.id::text || '/body/%'
            OR staff.idempotency_key LIKE 'inbound-email-route-resume/' || NEW.id::text || '/%')
  ) THEN
    RETURN NULL;
  END IF;
  RETURN NEW;
END;
$$;
REVOKE ALL ON FUNCTION private.guard_inbound_resume_link() FROM PUBLIC, anon, authenticated, service_role, tenant_guard;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_dispatch_state(uuid, uuid, uuid) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_record_dispatch_body(uuid, uuid, uuid, text, integer, text, text, text, text, text[], text) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_review_dispatch(uuid, uuid, uuid, text, text[]) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.inbound_email_route_dispatch(uuid, uuid, uuid, text, text, text, text[], text[], text[], text, text, text, text[], text, text, timestamptz, boolean) OWNER TO tenant_guard;

-- An identical save reuses the last request. Resolving a review or
-- redirecting the same route while a worker is running needs a new one.
CREATE FUNCTION tenant_guard.inbound_route_resume_key(
  p_tenant_id uuid, p_message_id uuid, p_route_id uuid, p_review_id uuid,
  p_save_id uuid DEFAULT NULL
) RETURNS text
LANGUAGE plpgsql STABLE SECURITY INVOKER SET search_path = ''
AS $$
DECLARE
  base_key text := 'inbound-email-route-resume/' || p_message_id::text || '/route-' || p_route_id::text;
  previous_key text;
  previous_inbox text;
  requested_inbox text;
  previous_status text;
  previous_at timestamptz;
BEGIN
  SELECT r.idempotency_key, r.status, r.created_at, receipt.metadata->>'savedInboxId'
    INTO previous_key, previous_status, previous_at, previous_inbox
    FROM public.workflow_dispatch_requests AS r
    LEFT JOIN public.support_audit_log AS receipt
      ON receipt.tenant_id = r.tenant_id AND receipt.id = r.id
     AND receipt.verb = 'inbound_route_resume_queued'
     AND receipt.metadata->>'inboundEmailId' = r.subject_id
     AND receipt.metadata->>'routeId' = p_route_id::text
   WHERE r.tenant_id = p_tenant_id AND r.product_area = 'email'
     AND r.workflow_name = 'email/inbound-email.process.requested'
     AND r.subject_type = 'email_inbound_message' AND r.subject_id = p_message_id::text
     AND (r.idempotency_key = base_key
          OR r.idempotency_key LIKE base_key || '/review-%'
          OR r.idempotency_key LIKE base_key || '/save-%')
   ORDER BY r.created_at DESC, r.id DESC LIMIT 1;

  IF previous_key IS NULL THEN
    RETURN base_key;
  ELSIF p_review_id IS NOT NULL THEN
    RETURN base_key || '/review-' || p_review_id::text;
  END IF;

  SELECT a.metadata->>'savedInboxId' INTO STRICT requested_inbox
    FROM public.support_audit_log AS a
   WHERE a.tenant_id = p_tenant_id AND a.id = p_save_id
     AND a.verb = 'inbound_route_saved' AND a.metadata->>'routeId' = p_route_id::text
     AND a.metadata->>'inboundEmailId' = p_message_id::text;

  -- A worker may have read an intervening inbox even when the route
  -- has since returned to its original destination. The tenant lock
  -- orders route saves. Stamp dispatches and all route changes after
  -- acquiring the message or route lock, even for an older transaction.
  -- A stopped dispatch stays stopped on the same save. Only an explicit
  -- change of its recorded destination or a new review can replace it.
  -- Legacy requests have no receipt, so check their whole route history.
  IF (previous_inbox IS NULL OR previous_inbox = requested_inbox)
     AND (previous_status = 'dead_letter' OR NOT EXISTS (
    SELECT 1
      FROM public.support_audit_log AS change
     WHERE change.tenant_id = p_tenant_id AND change.conversation_id IS NULL
       AND change.created_at >= CASE WHEN previous_inbox IS NULL THEN '-infinity'::timestamptz ELSE previous_at END
       AND change.metadata->>'routeId' = p_route_id::text
       AND ((change.verb = 'inbound_route_saved' AND change.metadata->>'savedInboxId' <> requested_inbox)
            OR (change.verb = 'inbound_route_updated' AND change.metadata#>>'{patch,inbox_id}' <> requested_inbox)
            OR change.verb IN ('inbound_route_disabled', 'inbound_route_redirected'))
  )) THEN
    RETURN previous_key;
  END IF;
  RETURN base_key || '/save-' || p_save_id::text;
END;
$$;
REVOKE ALL ON FUNCTION tenant_guard.inbound_route_resume_key(uuid, uuid, uuid, uuid, uuid) FROM PUBLIC, anon, authenticated, service_role;

CREATE FUNCTION tenant_guard.inbound_route_resume_key_matches(
  p_tenant_id uuid, p_message_id text, p_route_id text, p_key text
) RETURNS boolean
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.support_inbound_routing_reviews AS rev
     WHERE rev.id = CASE WHEN pg_catalog.pg_input_is_valid(pg_catalog.split_part(p_key, '/review-', 2), 'uuid')
                       THEN pg_catalog.split_part(p_key, '/review-', 2)::uuid END
       AND rev.tenant_id = p_tenant_id AND rev.status = 'resolved'
       AND rev.inbound_email_id::text = p_message_id AND rev.resolved_route_id::text = p_route_id
       AND p_key = 'inbound-email-route-resume/' || p_message_id || '/route-' || p_route_id || '/review-' || rev.id::text
  ) OR EXISTS (
    SELECT 1 FROM public.support_audit_log AS a
      JOIN public.support_inbound_routes AS r
        ON r.tenant_id = a.tenant_id AND r.id::text = a.metadata->>'routeId'
       AND r.inbox_id = a.metadata->>'savedInboxId' AND r.is_active
     WHERE a.tenant_id = p_tenant_id AND a.verb = 'inbound_route_saved'
       AND a.id = CASE WHEN pg_catalog.pg_input_is_valid(pg_catalog.split_part(p_key, '/save-', 2), 'uuid')
                     THEN pg_catalog.split_part(p_key, '/save-', 2)::uuid END
       AND a.metadata->>'inboundEmailId' = p_message_id AND a.metadata->>'routeId' = p_route_id
       AND p_key = 'inbound-email-route-resume/' || p_message_id || '/route-' || p_route_id || '/save-' || a.id::text
  );
$$;
REVOKE ALL ON FUNCTION tenant_guard.inbound_route_resume_key_matches(uuid, text, text, text) FROM PUBLIC, anon, authenticated, service_role;

GRANT EXECUTE ON FUNCTION
  tenant_guard.inbound_route_resume_key_matches(uuid, text, text, text),
  tenant_guard.inbound_route_resume_key(uuid, uuid, uuid, uuid, uuid)
TO tenant_guard;

SET LOCAL ROLE tenant_guard;

-- Lock each message before a staff route save can resolve its review.
-- A new body retry or saved route on an unlinked message must own the
-- handoff before an older, interrupted reactivation can claim the link.
-- Match the staff and administrator commands from 20270135010000 exactly at each edit.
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
       $before$  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    CASE WHEN p_is_active IS FALSE THEN 'inbound_route_disabled' ELSE 'inbound_route_updated' END,$before$,
       $after$  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, created_at, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    pg_catalog.clock_timestamp(),
    CASE WHEN p_is_active IS FALSE THEN 'inbound_route_disabled' ELSE 'inbound_route_updated' END,$after$),
      ('tenant_guard.support_update_inbound_route(uuid,uuid,text,boolean)'::regprocedure,
       $before$  v_now := pg_catalog.now();
  UPDATE public.support_inbound_routes AS r$before$,
       $after$  -- Wait for deliveries that have already checked the active routes.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support.inbound-route-save/' || v_ctx.tenant_id::text, 0)
  );

  v_now := pg_catalog.now();
  UPDATE public.support_inbound_routes AS r$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$  EXCEPTION WHEN unique_violation THEN
    UPDATE public.support_inbound_routes AS r$before$,
       $after$  EXCEPTION WHEN unique_violation THEN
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

    UPDATE public.support_inbound_routes AS r$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$  v_primary_key TEXT;$before$,
       $after$  v_primary_review UUID;
  v_route_save UUID;
  v_primary_key TEXT;$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, actor_agent_id, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    v_agent.id,
    'inbound_route_saved',$before$,
       $after$  INSERT INTO public.support_audit_log (tenant_id, actor_profile_id, actor_agent_id, created_at, verb, body, metadata)
  VALUES (
    v_ctx.tenant_id,
    v_actor_profile,
    v_agent.id,
    pg_catalog.clock_timestamp(),
    'inbound_route_saved',$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$      'routeId', v_route_id
    )
  );

  UPDATE public.support_inbound_routing_reviews AS rev$before$,
       $after$      'routeId', v_route_id
    )
  ) RETURNING id INTO v_route_save;

  UPDATE public.support_inbound_routing_reviews AS rev$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$     AND rev.inbound_email_id = p_inbound_email_id
     AND rev.status = 'pending';

  v_primary_key := 'inbound-email-route-resume/' || p_inbound_email_id::TEXT || '/route-' || v_route_id::TEXT;$before$,
       $after$     AND rev.inbound_email_id = p_inbound_email_id
     AND rev.status = 'pending'
  RETURNING rev.id INTO v_primary_review;

  v_primary_key := tenant_guard.inbound_route_resume_key(
    v_ctx.tenant_id, p_inbound_email_id, v_route_id, v_primary_review, v_route_save
  );$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$    v_review_key := 'inbound-email-route-resume/' || v_review.inbound_email_id::TEXT || '/route-' || v_route_id::TEXT;$before$,
       $after$    v_review_key := tenant_guard.inbound_route_resume_key(
      v_ctx.tenant_id, v_review.inbound_email_id, v_route_id, v_review.review_id
    );$after$),
      ('tenant_guard.support_request_inbound_retry(uuid,uuid,text)'::regprocedure,
       $before$       SET body_retrieval_status = 'pending',
           body_retrieval_error = NULL$before$,
       $after$       SET body_retrieval_status = 'pending',
           body_retrieval_error = NULL,
           initial_dispatch_request_id = CASE
             WHEN NOT v_reused AND m.initial_dispatch_request_id IS NULL THEN v_req.id
             ELSE m.initial_dispatch_request_id
           END$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id;$before$,
       $after$  -- Two matching reviews may each be the other save's primary. Order the
  -- saves before the first message lock, including saves of different scopes.
  PERFORM pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('support.inbound-route-save/' || v_ctx.tenant_id::text, 0)
  );

  PERFORM 1
    FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = v_ctx.tenant_id
     AND m.id = p_inbound_email_id
     FOR NO KEY UPDATE;$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$    RETURNING * INTO v_primary_req;$before$,
       $after$    RETURNING * INTO v_primary_req;

    INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, actor_agent_id, verb, body, metadata)
    VALUES (v_ctx.tenant_id, v_primary_req.id, v_actor_profile, v_agent.id,
            'inbound_route_resume_queued', 'Queued a saved route for an inbound email.',
            pg_catalog.jsonb_build_object('inboundEmailId', p_inbound_email_id, 'routeId', v_route_id,
                                          'savedInboxId', p_inbox_id, 'routeSaveId', v_route_save));

    UPDATE public.email_inbound_messages AS m
       SET initial_dispatch_request_id = v_primary_req.id
     WHERE m.tenant_id = v_ctx.tenant_id AND m.id = p_inbound_email_id
       AND m.initial_dispatch_request_id IS NULL;$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$     ORDER BY rev.created_at ASC
     LIMIT 50
  LOOP$before$,
       $after$     ORDER BY rev.created_at ASC
     LIMIT 50
     FOR NO KEY UPDATE OF m
  LOOP$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$      RETURNING * INTO v_review_req;$before$,
       $after$      RETURNING * INTO v_review_req;

      INSERT INTO public.support_audit_log (tenant_id, id, actor_profile_id, actor_agent_id, verb, body, metadata)
      VALUES (v_ctx.tenant_id, v_review_req.id, v_actor_profile, v_agent.id,
              'inbound_route_resume_queued', 'Queued a saved route for an inbound email.',
              pg_catalog.jsonb_build_object('inboundEmailId', v_review.inbound_email_id, 'routeId', v_route_id,
                                            'savedInboxId', p_inbox_id, 'routeSaveId', v_route_save));

      UPDATE public.email_inbound_messages AS m
         SET initial_dispatch_request_id = v_review_req.id
       WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_review.inbound_email_id
         AND m.initial_dispatch_request_id IS NULL;$after$)
  LOOP
    definition := pg_catalog.pg_get_functiondef(target);
    IF pg_catalog.cardinality(pg_catalog.string_to_array(definition, needle)) <> 2 THEN
      RAISE EXCEPTION 'Unexpected definition of %', target;
    END IF;
    EXECUTE pg_catalog.replace(definition, needle, replacement);
  END LOOP;
END;
$staff$;

-- Keep the existing failure audit, delivery recovery and release contracts.
-- Use the same ownership decision for both callbacks as for success.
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
  PERFORM tenant_guard.lock_support_handover(p_tenant_id, FALSE);
  IF private.inbound_email_is_withdrawn(p_tenant_id, p_inbound_email_id) THEN
    RETURN '{"outcome":"unchanged"}'::jsonb;
  END IF;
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

  IF tenant_guard.inbound_email_dispatch_state(
    p_tenant_id, p_inbound_email_id, p_dispatch_request_id
  ) ->> 'outcome' IS DISTINCT FROM 'current' THEN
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

  IF tenant_guard.inbound_email_dispatch_state(
    p_tenant_id, p_inbound_email_id, p_dispatch_request_id
  ) ->> 'outcome' IS DISTINCT FROM 'current' THEN
    RETURN '{"released":false}'::jsonb;
  END IF;

  UPDATE public.email_inbound_messages AS m
     SET initial_dispatch_request_id = NULL, routing_failure_dispatch_id = NULL
   WHERE m.tenant_id = p_tenant_id
     AND m.id = p_inbound_email_id;
  GET DIAGNOSTICS v_count = ROW_COUNT;

  RETURN pg_catalog.jsonb_build_object('released', v_count > 0);
END;
$$;

RESET ROLE;
REVOKE CREATE ON SCHEMA tenant_guard FROM tenant_guard;

SET LOCAL lock_timeout = '1s';

CREATE TRIGGER stamp_inbound_staff_dispatch
BEFORE INSERT ON public.workflow_dispatch_requests
FOR EACH ROW WHEN (
  NEW.product_area = 'email' AND NEW.workflow_name = 'email/inbound-email.process.requested'
  AND NEW.subject_type = 'email_inbound_message'
  AND (NEW.idempotency_key LIKE 'inbound-email-retry/' || NEW.subject_id || '/body/%'
       OR NEW.idempotency_key LIKE 'inbound-email-route-resume/' || NEW.subject_id || '/%')
)
EXECUTE FUNCTION private.stamp_inbound_staff_dispatch();

CREATE TRIGGER guard_inbound_resume_link
BEFORE UPDATE OF initial_dispatch_request_id ON public.email_inbound_messages
FOR EACH ROW WHEN (OLD.initial_dispatch_request_id IS NULL AND NEW.initial_dispatch_request_id IS NOT NULL)
EXECUTE FUNCTION private.guard_inbound_resume_link();

-- Preserve the existing event, actor and context checks. The additional
-- key must identify this message and route in a resolved review or saved redirect.
DO $review_key$
DECLARE
  rule text;
  needle text := $from$(idempotency_key = ((('inbound-email-route-resume/'::text || subject_id) || '/route-'::text) || (context ->> 'resumedByRouteId'::text)))$from$;
  replacement text := $to$((idempotency_key = ((('inbound-email-route-resume/'::text || subject_id) || '/route-'::text) || (context ->> 'resumedByRouteId'::text))) OR tenant_guard.inbound_route_resume_key_matches(tenant_id, subject_id, (context ->> 'resumedByRouteId'::text), idempotency_key))$to$;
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

NOTIFY pgrst, 'reload schema';
COMMIT;
