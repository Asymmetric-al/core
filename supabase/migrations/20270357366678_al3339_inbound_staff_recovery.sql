-- LOCK-REVIEWED: issue=AL-3339 The dynamic block only replaces function definitions. No statement locks or scans ledger rows at migration time.
-- AL-3339. Staff act on a failed processing dispatch, independently of
-- the latest workflow runs or the number of provider calls.
--
-- Recovery. This transaction is atomic. Check the five new functions and
-- their grants before repairing a missing ledger row. A second run
-- stops at the first CREATE FUNCTION. Drain the new application before the paired
-- rollback. Existing dispatches, claims and audit entries are retained.
-- Check begins
-- SELECT count(*) = 5 AS committed FROM pg_catalog.pg_proc
--  WHERE oid IN (
--    pg_catalog.to_regprocedure('tenant_guard.inbound_processing_dispatch(uuid,uuid,uuid)'),
--    pg_catalog.to_regprocedure('tenant_guard.admin_inbound_processing_issues(uuid,uuid)'),
--    pg_catalog.to_regprocedure('public.admin_inbound_processing_issues(uuid,uuid)'),
--    pg_catalog.to_regprocedure('tenant_guard.support_retry_inbound_body(uuid,uuid,uuid)'),
--    pg_catalog.to_regprocedure('public.support_retry_inbound_body(uuid,uuid,uuid)')
--  );
-- Check ends
-- Grants: docs/security/function-execute-grants/al-3339-inbound-staff-recovery.md.
-- Down: rollback_20270357366678_al3339_inbound_staff_recovery.sql.

BEGIN;
SET LOCAL lock_timeout = '5s';

-- The ownership query from 366666. The worker and both staff operations
-- must agree on the dispatch, including while handoff is unacknowledged.
CREATE FUNCTION tenant_guard.inbound_processing_dispatch(
  p_tenant_id uuid, p_inbound_email_id uuid, p_linked_id uuid
) RETURNS TABLE (dispatch_id uuid, dispatch_status text, dispatch_key text)
LANGUAGE sql STABLE SECURITY INVOKER SET search_path = ''
AS $$
  SELECT r.id, r.status, r.idempotency_key
    FROM public.workflow_dispatch_requests AS r
   WHERE p_linked_id IS NOT NULL
     AND r.tenant_id = p_tenant_id AND r.product_area = 'email'
     AND r.workflow_name = 'email/inbound-email.process.requested'
     AND r.subject_type = 'email_inbound_message' AND r.subject_id = p_inbound_email_id::text
     AND (r.id = p_linked_id
          OR r.idempotency_key LIKE 'inbound-email-retry/' || p_inbound_email_id::text || '/body/%'
          OR r.idempotency_key LIKE 'inbound-email-route-resume/' || p_inbound_email_id::text || '/%')
   ORDER BY r.created_at DESC, r.id DESC LIMIT 1;
$$;
REVOKE ALL ON FUNCTION tenant_guard.inbound_processing_dispatch(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION tenant_guard.inbound_processing_dispatch(uuid, uuid, uuid) TO tenant_guard;

CREATE FUNCTION tenant_guard.admin_inbound_processing_issues(p_tenant_id uuid, p_after_id uuid)
RETURNS TABLE (inbound_email_id uuid, failed_dispatch_id uuid, retry_kind text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ctx tenant_guard.command_context;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  RETURN QUERY
    SELECT m.id, d.dispatch_id,
           CASE WHEN m.body_retrieval_status = 'failed' THEN 'body' ELSE 'routing' END
      FROM public.email_inbound_messages AS m
      CROSS JOIN LATERAL tenant_guard.inbound_processing_dispatch(
        m.tenant_id, m.id, m.initial_dispatch_request_id
      ) AS d
     WHERE m.tenant_id = ctx.tenant_id
       AND (p_after_id IS NULL OR m.id > p_after_id)
       AND m.support_message_id IS NULL
       AND d.dispatch_status <> 'dead_letter'
       AND ((m.body_retrieval_status = 'failed' AND m.routing_failure_dispatch_id IS NULL)
         OR (m.body_retrieval_status = 'available' AND m.routing_failure_dispatch_id = d.dispatch_id))
       AND NOT EXISTS (
         SELECT 1 FROM public.support_inbound_routing_reviews AS rev
          WHERE rev.tenant_id = m.tenant_id AND rev.inbound_email_id = m.id AND rev.status = 'pending'
       )
     ORDER BY m.id
     LIMIT 100;
END;
$$;

CREATE FUNCTION public.admin_inbound_processing_issues(p_tenant_id uuid, p_after_id uuid DEFAULT NULL)
RETURNS TABLE (inbound_email_id uuid, failed_dispatch_id uuid, retry_kind text)
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT * FROM tenant_guard.admin_inbound_processing_issues(p_tenant_id, p_after_id);
$$;

CREATE FUNCTION tenant_guard.support_retry_inbound_body(
  p_tenant_id uuid, p_inbound_email_id uuid, p_expected_dispatch_id uuid
) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = ''
AS $$
DECLARE
  ctx tenant_guard.command_context;
  mail public.email_inbound_messages%ROWTYPE;
  handoff record;
BEGIN
  ctx := tenant_guard.begin_human_command(p_tenant_id, 'admin.dashboard.access');
  PERFORM tenant_guard.lock_live_assignment(ctx, 'admin.dashboard.access');
  SELECT m.* INTO mail FROM public.email_inbound_messages AS m
   WHERE m.tenant_id = ctx.tenant_id AND m.id = p_inbound_email_id
   FOR UPDATE;
  IF NOT FOUND THEN
    RETURN '{"status":"not_found"}'::jsonb;
  END IF;

  -- A competing request can install a new dispatch while we wait for
  -- the message lock. Read it in a fresh statement after taking the lock.
  SELECT * INTO handoff FROM tenant_guard.inbound_processing_dispatch(
    ctx.tenant_id, mail.id, mail.initial_dispatch_request_id
  );
  IF NOT FOUND OR p_expected_dispatch_id IS NULL OR mail.support_message_id IS NOT NULL
     OR mail.routing_failure_dispatch_id IS NOT NULL OR EXISTS (
       SELECT 1 FROM public.support_inbound_routing_reviews AS rev
        WHERE rev.tenant_id = ctx.tenant_id AND rev.inbound_email_id = mail.id AND rev.status = 'pending'
     ) THEN
    RETURN '{"status":"not_needed"}'::jsonb;
  END IF;
  IF mail.body_retrieval_status IN ('pending', 'processing')
     AND handoff.dispatch_key LIKE 'inbound-email-retry/' || mail.id::text || '/body/%'
     AND handoff.dispatch_status <> 'dead_letter' THEN
    RETURN '{"status":"active_retry_in_progress"}'::jsonb;
  END IF;
  IF mail.body_retrieval_status IS DISTINCT FROM 'failed'
     OR handoff.dispatch_id IS DISTINCT FROM p_expected_dispatch_id THEN
    RETURN '{"status":"not_needed"}'::jsonb;
  END IF;

  RETURN tenant_guard.support_request_inbound_retry(ctx.tenant_id, mail.id, 'body');
END;
$$;

CREATE FUNCTION public.support_retry_inbound_body(
  p_tenant_id uuid, p_inbound_email_id uuid, p_expected_dispatch_id uuid
) RETURNS jsonb
LANGUAGE sql SECURITY INVOKER SET search_path = ''
AS $$
  SELECT tenant_guard.support_retry_inbound_body(p_tenant_id, p_inbound_email_id, p_expected_dispatch_id);
$$;

REVOKE ALL ON FUNCTION
  tenant_guard.admin_inbound_processing_issues(uuid, uuid),
  public.admin_inbound_processing_issues(uuid, uuid),
  tenant_guard.support_retry_inbound_body(uuid, uuid, uuid),
  public.support_retry_inbound_body(uuid, uuid, uuid)
  FROM PUBLIC, anon, authenticated, service_role;
GRANT EXECUTE ON FUNCTION
  tenant_guard.admin_inbound_processing_issues(uuid, uuid),
  public.admin_inbound_processing_issues(uuid, uuid),
  tenant_guard.support_retry_inbound_body(uuid, uuid, uuid),
  public.support_retry_inbound_body(uuid, uuid, uuid)
  TO authenticated;

GRANT CREATE ON SCHEMA tenant_guard TO tenant_guard;
ALTER FUNCTION tenant_guard.admin_inbound_processing_issues(uuid, uuid) OWNER TO tenant_guard;
ALTER FUNCTION tenant_guard.support_retry_inbound_body(uuid, uuid, uuid) OWNER TO tenant_guard;
SET LOCAL ROLE tenant_guard;

-- Share the worker's decision. Keep the legacy command and attachment
-- keys, claims and audit records. Decide the key before acquiring a claim:
-- a pending staff handoff already owns the work even after claim release.
-- Only a terminal body failure can start another generation. A dead letter
-- still takes the existing audited refusal path with its own key.
DO $recovery$
DECLARE
  target regprocedure;
  definition text;
  needle text;
  replacement text;
BEGIN
  FOR target, needle, replacement IN
    VALUES
      -- Only a newly inserted route request takes over a failed fetch.
      -- Repeated saves reuse the request in the unique_violation handler.
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$    RETURNING * INTO v_primary_req;$before$,
       $after$    RETURNING * INTO v_primary_req;

    UPDATE public.email_inbound_messages AS m
       SET body_retrieval_status = 'pending', body_retrieval_error = NULL
     WHERE m.tenant_id = v_ctx.tenant_id AND m.id = p_inbound_email_id
       AND m.support_message_id IS NULL AND m.body_retrieval_status = 'failed';$after$),
      ('tenant_guard.support_save_inbound_route_and_resume(uuid,uuid,text,text,text,boolean)'::regprocedure,
       $before$      RETURNING * INTO v_review_req;$before$,
       $after$      RETURNING * INTO v_review_req;

      UPDATE public.email_inbound_messages AS m
         SET body_retrieval_status = 'pending', body_retrieval_error = NULL
       WHERE m.tenant_id = v_ctx.tenant_id AND m.id = v_review.inbound_email_id
         AND m.support_message_id IS NULL AND m.body_retrieval_status = 'failed';$after$),
      -- A route save can supersede a failure without clearing its history.
      -- Recheck the owner after the routing command has locked the message.
      ('tenant_guard.support_retry_inbound_routing(uuid,uuid,uuid)'::regprocedure,
       $before$  IF mail.routing_failure_dispatch_id IS NULL OR mail.routing_failure_dispatch_id IS DISTINCT FROM p_expected_dispatch_id$before$,
       $after$  IF mail.routing_failure_dispatch_id IS NULL OR mail.routing_failure_dispatch_id IS DISTINCT FROM p_expected_dispatch_id
     OR NOT EXISTS (
       SELECT 1 FROM tenant_guard.inbound_processing_dispatch(
         ctx.tenant_id, mail.id, mail.initial_dispatch_request_id
       ) AS d
        WHERE d.dispatch_id = p_expected_dispatch_id AND d.dispatch_status <> 'dead_letter'
     )$after$),
      ('tenant_guard.inbound_email_dispatch_state(uuid,uuid,uuid)'::regprocedure,
       $before$  IF linked IS NOT NULL THEN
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
  END IF;$before$,
       $after$  SELECT d.dispatch_id INTO current_request
    FROM tenant_guard.inbound_processing_dispatch(p_tenant_id, p_inbound_email_id, linked) AS d;$after$),
      ('tenant_guard.support_request_inbound_retry(uuid,uuid,text)'::regprocedure,
       $before$  v_attempts := CASE WHEN p_kind = 'body' THEN v_row.body_retrieval_attempts ELSE v_row.attachment_retrieval_attempts END;
  v_key := 'inbound-email-retry/' || v_row.id::TEXT || '/' || p_kind || '/attempt-' || v_attempts::TEXT;
  v_reused := FALSE;$before$,
       $after$  v_reused := FALSE;$after$),
      ('tenant_guard.support_request_inbound_retry(uuid,uuid,text)'::regprocedure,
       $before$  v_now := pg_catalog.now();$before$,
       $after$  v_attempts := CASE WHEN p_kind = 'body' THEN v_row.body_retrieval_attempts ELSE v_row.attachment_retrieval_attempts END;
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

  v_now := pg_catalog.now();$after$)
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

NOTIFY pgrst, 'reload schema';
COMMIT;
